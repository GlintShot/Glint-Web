#!/usr/bin/env node
/**
 * Copilot live-link end-to-end check: Glint Web + Glint MCP.
 *
 * Unit tests can't catch browser-only handshake bugs (e.g. "Illegal invocation"
 * from detached timers) or prove MCP tools really reach a live editor tab. This
 * check starts a production preview, a real stdio MCP server (which opens the
 * local WebSocket bridge), and a Chromium tab, then walks the Mode 3 flow:
 * Allow agent → Live → list/state/dispatch → board pass → Pause/Play → Close →
 * reconnect after an MCP bridge restart.
 *
 * Requirements:
 *   - `npx playwright install chromium`
 *   - sibling Glint-MCP checkout with dependencies installed (or GLINT_MCP_DIR)
 *
 * Usage:
 *   npm run check:copilot
 *   npm run check:copilot -- --headed --skip-build --out ./tmp/copilot-e2e
 *
 * Defaults to headless Chromium (CI-friendly); `--headed` opens a real window
 * for debugging. Port 9233 must be free - stop any running Glint MCP bridge.
 * Exit code 0 = every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MCP_DIR = path.resolve(process.env.GLINT_MCP_DIR || path.join(WEB_DIR, '..', 'Glint-MCP'));
const BRIDGE_PORT = 9233;
const rawArgs = process.argv.slice(2);
const HEADED = rawArgs.includes('--headed');
const SKIP_BUILD = rawArgs.includes('--skip-build');
const outArgIndex = rawArgs.indexOf('--out');
const OUT_DIR = path.resolve(
  outArgIndex >= 0 && rawArgs[outArgIndex + 1]
    ? rawArgs[outArgIndex + 1]
    : process.env.GLINT_E2E_OUT || path.join(os.tmpdir(), 'glint-copilot-e2e'),
);

const results = { checks: [], calls: [], boards: {}, errors: [], outDir: OUT_DIR };
const startedAt = Date.now();
let preview = null;
let previewLog = '';
let browser = null;
let ctx = null;
let mcp = null;
let mcpStderr = '';
let APP = '';
let chromium = null;
let ClientCtor = null;
let TransportCtor = null;
let createCanvas = null;

function check(name, ok, detail) {
  const row = { name, ok: !!ok, ...(detail !== undefined ? { detail } : {}) };
  results.checks.push(row);
  const suffix = !ok && detail !== undefined ? `: ${JSON.stringify(detail).slice(0, 900)}` : '';
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${suffix}`);
  return row;
}

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([, value]) => typeof value === 'string'));
}

async function canListen(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function pickPort(start) {
  for (let port = start; port < start + 20; port += 1) {
    if (await canListen(port)) return port;
  }
  throw new Error(`No free port in ${start}..${start + 19}`);
}

async function waitHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  return false;
}

async function waitPortFree(port, timeoutMs = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await canListen(port)) return true;
    await sleep(250);
  }
  return false;
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    /* already gone */
  }
}

function makeShots(count = 5) {
  const colors = ['#eef2ff', '#fdf2f8', '#ecfdf5', '#fff7ed', '#f5f3ff'];
  if (createCanvas) {
    return Array.from({ length: count }, (_, index) => {
      const canvas = createCanvas(540, 960);
      const g = canvas.getContext('2d');
      g.fillStyle = colors[index % colors.length];
      g.fillRect(0, 0, 540, 960);
      g.fillStyle = '#111827';
      g.font = 'bold 46px sans-serif';
      g.fillText(`Shot ${index + 1}`, 40, 100);
      g.fillStyle = '#6366f1';
      g.beginPath();
      g.arc(270, 470, 132, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = 'bold 28px sans-serif';
      g.fillText('Glint', 225, 480);
      return { name: `shot-${index + 1}.png`, mimeType: 'image/png', buffer: canvas.toBuffer('image/png') };
    });
  }
  // 1×1 fallback if @napi-rs/canvas isn't installed.
  const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
  return Array.from({ length: count }, (_, index) => ({
    name: `shot-${index + 1}.png`,
    mimeType: 'image/png',
    buffer: tiny,
  }));
}

async function startMcp() {
  const stderrChunks = [];
  const transport = new TransportCtor({
    command: process.execPath,
    args: ['src/index.js'],
    cwd: MCP_DIR,
    env: {
      ...cleanEnv(),
      GLINT_COPILOT_PORT: String(BRIDGE_PORT),
      GLINT_CDP_URL: 'http://127.0.0.1:1',
      GLINT_WEB_BASE: APP,
    },
    stderr: 'pipe',
  });
  transport.stderr?.on?.('data', (chunk) => {
    const text = String(chunk);
    stderrChunks.push(text);
    mcpStderr += text;
  });
  const client = new ClientCtor({ name: 'glint-copilot-e2e', version: '0.1.0' });
  await client.connect(transport);
  await client.listTools();
  mcp = { client, transport, stderrChunks };
  return mcp;
}

async function stopMcp() {
  const current = mcp;
  mcp = null;
  if (!current) return;
  try {
    await current.client?.close?.();
  } catch {
    /* already closed */
  }
}

async function callTool(name, args = {}) {
  const res = await mcp.client.callTool({ name, arguments: args });
  const text = (res.content || []).map((item) => item.text || '').join('');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  results.calls.push({ name, args, isError: !!res.isError, data });
  return { isError: !!res.isError, data };
}

async function shot(page, name) {
  const file = path.join(OUT_DIR, `${name}.png`);
  try {
    await page.screenshot({ path: file });
  } catch {
    /* best effort */
  }
  return file;
}

function anglesOf(editorState) {
  return (editorState?.state?.frames || []).map((frame) => frame.device?.angle ?? frame.angle ?? null);
}

async function pageSnapshot(page) {
  return page.evaluate(async () => {
    const g = window.__GLINT_COPILOT__;
    if (!g) return null;
    const state = await g.getState();
    let editor = null;
    try {
      editor = await g.getEditorState();
    } catch {
      /* ignore */
    }
    return {
      title: document.title,
      live: document.querySelector('[aria-live="polite"]')?.textContent?.trim() ?? null,
      state,
      editor,
    };
  });
}

async function anglesNow(page) {
  const snap = await pageSnapshot(page);
  return anglesOf(snap?.editor);
}

async function waitBar(page, label, timeoutMs = 25000) {
  await page.waitForFunction(
    (expected) => {
      const el = document.querySelector('[aria-live="polite"]');
      return !!el && el.textContent.trim() === expected;
    },
    label,
    { timeout: timeoutMs },
  );
}

async function barsNow(page) {
  const snap = await pageSnapshot(page);
  return (snap?.editor?.state?.frames || []).map((frame) => ({
    enabled: !!frame.device?.statusBarEnabled,
    theme: frame.device?.statusBarTheme || 'dark',
  }));
}

async function waitBars(page, predicate, label, timeoutMs = 25000) {
  const started = Date.now();
  let bars = await barsNow(page);
  while (Date.now() - started < timeoutMs) {
    if (predicate(bars)) return bars;
    await sleep(200);
    bars = await barsNow(page);
  }
  throw new Error(`${label}: status bars did not settle: ${JSON.stringify(bars)}`);
}

async function waitActiveIndex(page, index, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const snap = await pageSnapshot(page);
    if (snap?.editor?.state?.activeIndex === index) return true;
    await sleep(200);
  }
  throw new Error(`active frame did not move to ${index}`);
}

const pageErrors = [];
const boards = {};

async function openBoard(label, templateId, shots) {
  console.log(`Opening board ${label} (${templateId})...`);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => {
    const message = String(error?.stack || error).split('\n')[0];
    errors.push(message);
    pageErrors.push({ board: label, message });
  });
  boards[label] = { page, errors, tabId: null };

  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('input[type=file][accept*="image"]', { state: 'attached', timeout: 30000 });
  await page.locator('input[type=file][accept*="image"]').first().setInputFiles(shots);
  await page.waitForURL('**/editor', { timeout: 45000 });
  await page.waitForFunction(() => !!window.__GLINT_COPILOT__, null, { timeout: 20000 });

  await page.getByRole('button', { name: 'Templates', exact: true }).first().click().catch(() => {});
  await page.waitForSelector(`[data-template-id="${templateId}"]`, { timeout: 20000 });
  await page.locator(`[data-template-id="${templateId}"]`).first().click();
  let ready = false;
  for (let i = 0; i < 30; i += 1) {
    const snap = await pageSnapshot(page);
    if ((snap?.editor?.state?.frames || []).some((frame) => frame.device)) {
      ready = true;
      break;
    }
    await sleep(300);
  }
  if (!ready) throw new Error(`${label}: template ${templateId} did not apply devices`);
  await sleep(400);

  await page.getByRole('button', { name: /Allow agent/i }).first().click();
  await page.waitForFunction(() => /^● Glint — .+ \(agent\)$/.test(document.title), null, { timeout: 20000 });
  await waitBar(page, 'Live', 25000);
  await sleep(250);

  const snap = await pageSnapshot(page);
  const tabId = snap?.state?.tabId || null;
  const board = {
    label,
    tabId,
    title: snap?.title || (await page.title()),
    templateName: snap?.state?.templateName || null,
    angles: anglesOf(snap?.editor),
    frames: snap?.editor?.state?.frames?.length ?? null,
  };
  boards[label].tabId = tabId;
  boards[label].info = board;
  results.boards[label] = board;
  await shot(page, `${String(Object.keys(results.boards).length).padStart(2, '0')}-${label}-live`);
  return { page, ...board };
}

async function cleanup() {
  await stopMcp();
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  browser = null;
  ctx = null;
  killTree(preview?.pid);
  preview = null;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  if (!existsSync(path.join(MCP_DIR, 'src', 'index.js'))) {
    throw new Error(`Glint MCP not found at ${MCP_DIR}. Set GLINT_MCP_DIR to your Glint-MCP checkout.`);
  }
  const sdkRoot = path.join(MCP_DIR, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
  if (!existsSync(path.join(sdkRoot, 'client', 'index.js'))) {
    throw new Error(`MCP SDK missing in ${MCP_DIR}. Run \`npm install\` there first.`);
  }
  check('sibling Glint MCP found', true, MCP_DIR);

  ({ Client: ClientCtor } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'index.js')).href));
  ({ StdioClientTransport: TransportCtor } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'stdio.js')).href));
  ({ chromium } = await import('playwright'));
  try {
    ({ createCanvas } = await import('@napi-rs/canvas'));
  } catch {
    createCanvas = null;
  }
  const shots = makeShots(5);

  const viteBin = path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!SKIP_BUILD) {
    console.log('Building Web bundle...');
    const built = spawnSync(process.execPath, [viteBin, 'build'], { cwd: WEB_DIR, encoding: 'utf8' });
    if (built.status !== 0) {
      process.stderr.write(`${built.stdout || ''}${built.stderr || ''}`);
      throw new Error('Web build failed');
    }
  } else if (!existsSync(path.join(WEB_DIR, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing - run without --skip-build first.');
  }

  const bridgeFree = await canListen(BRIDGE_PORT);
  check(`Copilot bridge port ${BRIDGE_PORT} is free`, bridgeFree);
  if (!bridgeFree) {
    throw new Error(`Port ${BRIDGE_PORT} is already in use. Stop the running Glint MCP server (or other bridge) and retry.`);
  }

  const previewPort = await pickPort(Number(process.env.GLINT_E2E_PORT) || 4173);
  APP = `http://127.0.0.1:${previewPort}`;
  preview = spawn(
    process.execPath,
    [viteBin, 'preview', '--port', String(previewPort), '--strictPort', '--host', '127.0.0.1'],
    { cwd: WEB_DIR, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  preview.stdout?.on?.('data', (chunk) => { previewLog += String(chunk); });
  preview.stderr?.on?.('data', (chunk) => { previewLog += String(chunk); });
  const up = await waitHttp(APP, 30000);
  check(`preview server up on ${previewPort}`, up);
  if (!up) throw new Error(`Preview did not start:\n${previewLog.slice(-800)}`);

  await startMcp();
  check('MCP server connected over stdio', true);
  const initial = await callTool('glint_editor_list_boards');
  check(
    'list_boards initially empty',
    initial.data.ok === true && Array.isArray(initial.data.boards) && initial.data.boards.length === 0,
    { transport: initial.data.transport, bridge: initial.data.bridge },
  );

  browser = await chromium.launch({ headless: !HEADED });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  // 1. Board A: Allow agent → Live, single-board auto-target + auto dispatch.
  const A = await openBoard('A', 'blink-play', shots);
  check('A reaches Live with template title', /^● Glint — Blink \(agent\)$/.test(A.title), { title: A.title });
  check('A exposes frames and devices', A.frames >= 2 && A.angles.length >= 2, { frames: A.frames, angles: A.angles });

  const listA = await callTool('glint_editor_list_boards');
  check(
    'list_boards sees A over the WebSocket bridge',
    listA.data.ok === true
      && listA.data.transport === 'ws'
      && (listA.data.boards || []).length === 1
      && listA.data.boards[0].tabId === A.tabId
      && listA.data.boards[0].templateName === 'Blink',
    { transport: listA.data.transport, boards: listA.data.boards, target: listA.data.target },
  );

  const stateAuto = await callTool('glint_editor_state');
  check('auto-target picks the only board', stateAuto.data.ok === true && stateAuto.data.tabId === A.tabId, {
    ok: stateAuto.data.ok, tabId: stateAuto.data.tabId, error: stateAuto.data.error, target: stateAuto.data.target,
  });

  const dispAuto = await callTool('glint_editor_dispatch', {
    op: 'setDeviceAngle',
    args: { frameIndex: 0, degrees: 7 },
    paceMs: 300,
  });
  await sleep(400);
  const A1 = await anglesNow(A.page);
  check(
    'auto dispatch changes frame 0 angle to 7',
    dispAuto.data.ok === true && dispAuto.data.tabId === A.tabId && A1[0] === 7,
    { dispatch: { ok: dispAuto.data.ok, tabId: dispAuto.data.tabId, error: dispAuto.data.error }, angles: A1 },
  );

  // 2. Second tab B: two boards listed, explicit tabId targets only B.
  const B = await openBoard('B', 'glint-gold-play', shots);
  check('B reaches Live with template title', /^● Glint — Glint Gold \(agent\)$/.test(B.title), { title: B.title });
  check('A and B have distinct tabs and templates', A.tabId !== B.tabId && A.templateName === 'Blink' && B.templateName === 'Glint Gold', {
    A: { tabId: A.tabId, templateName: A.templateName },
    B: { tabId: B.tabId, templateName: B.templateName },
  });

  const listBoth = await callTool('glint_editor_list_boards');
  check(
    'list_boards sees both tabs over WS',
    listBoth.data.ok === true
      && listBoth.data.transport === 'ws'
      && (listBoth.data.boards || []).length === 2
      && listBoth.data.boards.some((board) => board.tabId === A.tabId)
      && listBoth.data.boards.some((board) => board.tabId === B.tabId),
    { transport: listBoth.data.transport, boards: (listBoth.data.boards || []).map((b) => ({ tabId: b.tabId, templateName: b.templateName })) },
  );

  const stateB = await callTool('glint_editor_state', { tabId: B.tabId });
  check('explicit tabId reads B', stateB.data.ok === true && stateB.data.tabId === B.tabId, {
    ok: stateB.data.ok, tabId: stateB.data.tabId, error: stateB.data.error,
  });
  const dispB = await callTool('glint_editor_dispatch', {
    tabId: B.tabId,
    op: 'setDeviceAngle',
    args: { frameIndex: 0, degrees: 4 },
    paceMs: 300,
  });
  await sleep(400);
  const A2 = await anglesNow(A.page);
  const B2 = await anglesNow(B.page);
  check(
    'explicit dispatch reaches B only',
    dispB.data.ok === true && dispB.data.tabId === B.tabId && B2[0] === 4 && A2[0] === 7,
    { dispatch: { ok: dispB.data.ok, tabId: dispB.data.tabId, error: dispB.data.error }, Aangles: A2, Bangles: B2 },
  );

  // 3. Board pass copies the source frame pose across all frames of A.
  // The agent's multi-cursor presence: a lone leader carries two wing cursors, then
  // fans out one cursor per frame as the pass walks the board.
  const passPromise = callTool('glint_editor_board_pass', { tabId: A.tabId, sourceIndex: 0, paceMs: 320 });
  let wingSeen = false;
  try {
    await A.page.waitForFunction(
      () => document.querySelectorAll('.glint-agent-cursor--lead').length === 1
        && document.querySelectorAll('.glint-agent-cursor--echo-1').length === 1
        && document.querySelectorAll('.glint-agent-cursor--echo-2').length === 1,
      null,
      { timeout: 2500 },
    );
    wingSeen = true;
  } catch {
    /* reported by the check below */
  }
  if (wingSeen) await shot(A.page, '03-multicursor-wings-A');
  try {
    await A.page.waitForFunction(
      () => document.querySelectorAll('.glint-agent-cursor--lead').length >= 2,
      null,
      { timeout: 3500 },
    );
  } catch {
    /* reported by the check below */
  }
  const fanout = await A.page.evaluate(() => ({
    leads: document.querySelectorAll('.glint-agent-cursor--lead').length,
    echoes: document.querySelectorAll('.glint-agent-cursor--echo-1, .glint-agent-cursor--echo-2').length,
    labels: [...document.querySelectorAll('.glint-agent-cursor-label')].map((el) => el.textContent),
  }));
  await shot(A.page, '03-multicursor-board-pass-A');
  check('agent shows two wing cursors beside a lone leader', wingSeen, fanout);
  check('agent fans out one cursor per frame during board pass', fanout.leads >= 2 && fanout.echoes === 0, fanout);
  const pass = await passPromise;
  await sleep(450);
  const A3 = await anglesNow(A.page);
  const B3 = await anglesNow(B.page);
  check(
    'board pass walks all A frames from source',
    pass.data.ok === true
      && A3.length >= 2
      && A3.every((angle) => angle === A3[0])
      && A3[0] === 7
      && B3[0] === B2[0],
    { pass: { ok: pass.data.ok, tabId: pass.data.tabId, error: pass.data.error }, Aangles: A3, Bangles: B3 },
  );
  await shot(A.page, '03-after-board-pass-A');

  // 3b. Per-frame status bar overrides: agent frameIndex path + Device-tab controls.
  const bars0 = await waitBars(A.page, (bars) => bars.length >= 3 && bars.every((bar) => !bar.enabled), 'initial status bars off');
  check('frames start without status bars', bars0.every((bar) => !bar.enabled), { bars: bars0 });

  const frameBarDispatch = await callTool('glint_editor_dispatch', {
    tabId: A.tabId,
    op: 'setScreenshotStyle',
    args: { frameIndex: 2, statusBarEnabled: true, statusBarTheme: 'light' },
    paceMs: 0,
  });
  const bars1 = await waitBars(
    A.page,
    (bars) => bars[2]?.enabled === true && bars[2]?.theme === 'light' && bars.every((bar, i) => i === 2 || !bar.enabled),
    'agent Frame 3 status bar',
  );
  check(
    'agent per-frame status bar applies to Frame 3 only',
    frameBarDispatch.data.ok === true
      && frameBarDispatch.data.frameIndex === 2
      && bars1[2].enabled
      && bars1[2].theme === 'light'
      && bars1.filter((bar) => bar.enabled).length === 1,
    { dispatch: { ok: frameBarDispatch.data.ok, error: frameBarDispatch.data.error, frameIndex: frameBarDispatch.data.frameIndex }, bars: bars1 },
  );

  const select3 = await callTool('glint_editor_dispatch', {
    tabId: A.tabId,
    op: 'selectFrame',
    args: { frameIndex: 2 },
    paceMs: 0,
  });
  await waitActiveIndex(A.page, 2);
  await A.page.locator('[data-glint-agent="tab-device"]').first().click();
  await A.page.waitForFunction(
    () => document.querySelector('[data-glint-agent="frame-status-bar-toggle"]')?.getAttribute('aria-checked') === 'true',
    null,
    { timeout: 12000 },
  );
  const frame3Ui = {
    selected: select3.data.ok === true,
    label: await A.page.getByText('Frame 3 only', { exact: true }).count(),
    lightPressed: await A.page.locator('[data-glint-agent="frame-status-bar-theme:light"]').getAttribute('aria-pressed').catch(() => null),
    boardChecked: await A.page.locator('[data-glint-agent="status-bar-toggle"]').getAttribute('aria-checked'),
  };
  check(
    'Device tab shows Frame 3 override while the board switch stays off',
    frame3Ui.selected && frame3Ui.label > 0 && frame3Ui.lightPressed === 'true' && frame3Ui.boardChecked === 'false',
    frame3Ui,
  );

  // Board-wide switch restyles every frame and resets the active frame's optimistic value.
  await A.page.locator('[data-glint-agent="status-bar-toggle"]').first().click();
  const bars2 = await waitBars(A.page, (bars) => bars.every((bar) => bar.enabled), 'board status bar on');
  const frame3AfterBoard = await A.page.locator('[data-glint-agent="frame-status-bar-toggle"]').getAttribute('aria-checked');
  check(
    'board switch enables the status bar on every frame',
    bars2.every((bar) => bar.enabled && bar.theme === 'dark') && frame3AfterBoard === 'true',
    { bars: bars2, frame3AfterBoard },
  );

  // Select Frame 2, turn its per-frame switch off; the board switch stays on.
  await callTool('glint_editor_dispatch', {
    tabId: A.tabId,
    op: 'selectFrame',
    args: { frameIndex: 1 },
    paceMs: 0,
  });
  await waitActiveIndex(A.page, 1);
  await A.page.locator('[data-glint-agent="tab-device"]').first().click();
  await A.page.waitForFunction(
    () => document.querySelector('[data-glint-agent="frame-status-bar-toggle"]')?.getAttribute('aria-checked') === 'true',
    null,
    { timeout: 12000 },
  );
  await A.page.locator('[data-glint-agent="frame-status-bar-toggle"]').first().click();
  const bars3 = await waitBars(
    A.page,
    (bars) => bars[1] && !bars[1].enabled && bars.every((bar, i) => i === 1 || bar.enabled),
    'Frame 2 status bar off',
  );
  const boardStillOn = await A.page.locator('[data-glint-agent="status-bar-toggle"]').getAttribute('aria-checked');
  check(
    'per-frame switch turns Frame 2 off while the board stays on',
    bars3[1].enabled === false
      && bars3.filter((bar) => bar.enabled).length === bars3.length - 1
      && boardStillOn === 'true',
    { bars: bars3, boardStillOn },
  );

  // Turn Frame 2 back on and switch only its theme to Light; the board theme stays Dark.
  await A.page.locator('[data-glint-agent="frame-status-bar-toggle"]').first().click();
  await waitBars(A.page, (bars) => bars.every((bar) => bar.enabled), 'Frame 2 status bar back on');
  await A.page.locator('[data-glint-agent="frame-status-bar-theme:light"]').first().click();
  const bars4 = await waitBars(
    A.page,
    (bars) => bars[1]?.theme === 'light' && bars[0]?.theme === 'dark' && bars[2]?.theme === 'dark',
    'Frame 2 light status bar',
  );
  const boardDark = await A.page.locator('[data-glint-agent="status-bar-theme:dark"]').first().getAttribute('aria-pressed');
  check(
    'per-frame Light theme overrides Frame 2 only; the board theme stays Dark',
    bars4[1].enabled
      && bars4[1].theme === 'light'
      && bars4.filter((bar) => bar.theme === 'light').length === 1
      && boardDark === 'true',
    { bars: bars4, boardDark },
  );
  await A.page.waitForFunction(
    () => document.querySelector('[data-glint-agent="frame-status-bar-theme:light"]')?.getAttribute('aria-pressed') === 'true'
      && document.querySelector('[data-glint-agent="frame-status-bar-theme:dark"]')?.getAttribute('aria-pressed') === 'false'
      && document.querySelector('[data-glint-agent="status-bar-theme:dark"]')?.getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 10000 },
  );
  const uiAfterLight = await A.page.evaluate(() => ({
    frameLight: document.querySelector('[data-glint-agent="frame-status-bar-theme:light"]')?.getAttribute('aria-pressed'),
    frameDark: document.querySelector('[data-glint-agent="frame-status-bar-theme:dark"]')?.getAttribute('aria-pressed'),
    boardDark: document.querySelector('[data-glint-agent="status-bar-theme:dark"]')?.getAttribute('aria-pressed'),
  }));
  check(
    'per-frame controls show Frame 2 Light while board controls stay Dark',
    uiAfterLight.frameLight === 'true' && uiAfterLight.frameDark === 'false' && uiAfterLight.boardDark === 'true',
    uiAfterLight,
  );
  // Let the button color transitions settle before capturing evidence.
  await sleep(250);
  await shot(A.page, '03b-statusbar-overrides');

  // 4. Pause blocks the agent and retitles the tab; Play resumes.
  await A.page.locator('[aria-label="Pause"]').first().click();
  await waitBar(A.page, 'Paused', 10000);
  const pausedTitle = await A.page.title();
  const blocked = await callTool('glint_editor_dispatch', {
    tabId: A.tabId,
    op: 'setDeviceAngle',
    args: { frameIndex: 0, degrees: 0 },
    paceMs: 100,
  });
  await sleep(250);
  const A4 = await anglesNow(A.page);
  check(
    'Pause blocks agent dispatch and updates title',
    blocked.isError === true && blocked.data.error === 'paused' && /^⏸ Glint — Blink \(paused\)$/.test(pausedTitle) && A4.every((angle) => angle === 7),
    { error: blocked.data.error, pausedTitle, angles: A4 },
  );
  await shot(A.page, '04-paused-A');

  await A.page.locator('[aria-label="Play"]').first().click();
  await waitBar(A.page, 'Live', 10000);
  const resumed = await callTool('glint_editor_dispatch', {
    tabId: A.tabId,
    op: 'setDeviceAngle',
    args: { frameIndex: 0, degrees: -5 },
    paceMs: 300,
  });
  await sleep(400);
  const A5 = await anglesNow(A.page);
  check(
    'Play resumes agent dispatch',
    resumed.data.ok === true && A5[0] === -5,
    { ok: resumed.data.ok, error: resumed.data.error, angles: A5 },
  );

  // 5. Close B: removed from boards, old tabId rejected, A remains auto-targetable.
  await B.page.locator('[aria-label="Close"]').first().click();
  await B.page.waitForFunction(() => !/^[●⏸] Glint —/.test(document.title), null, { timeout: 10000 });
  const closedTitle = await B.page.title();
  await sleep(500);
  const listClosed = await callTool('glint_editor_list_boards');
  const closedState = await callTool('glint_editor_state', { tabId: B.tabId });
  check(
    'Close removes B from boards and blocks old tabId',
    listClosed.data.ok === true
      && (listClosed.data.boards || []).length === 1
      && listClosed.data.boards[0].tabId === A.tabId
      && closedState.isError === true
      && closedState.data.ok === false,
    {
      boards: (listClosed.data.boards || []).map((b) => b.tabId),
      closed: { isError: closedState.isError, error: closedState.data.error, ok: closedState.data.ok },
      closedTitle,
    },
  );
  const stateAfterClose = await callTool('glint_editor_state');
  check(
    'auto-target returns A after B closes',
    stateAfterClose.data.ok === true && stateAfterClose.data.tabId === A.tabId,
    { ok: stateAfterClose.data.ok, tabId: stateAfterClose.data.tabId, error: stateAfterClose.data.error, target: stateAfterClose.data.target },
  );
  await shot(B.page, '05-closed-B');

  // 6. MCP bridge restart: tab drops to Waiting for agent, then reconnects on its own.
  await stopMcp();
  await waitBar(A.page, 'Waiting for agent', 15000);
  const waitingTitle = await A.page.title();
  const freed = await waitPortFree(BRIDGE_PORT, 12000);
  check('bridge port released after MCP stop', freed, { port: BRIDGE_PORT });
  await startMcp();
  await waitBar(A.page, 'Live', 30000);
  await sleep(700);
  const listAfterRestart = await callTool('glint_editor_list_boards');
  const stateAfterRestart = await callTool('glint_editor_state');
  check(
    'tab reconnects after MCP bridge restart',
    listAfterRestart.data.ok === true
      && (listAfterRestart.data.boards || []).some((board) => board.tabId === A.tabId)
      && stateAfterRestart.data.ok === true
      && stateAfterRestart.data.tabId === A.tabId,
    {
      waitingTitle,
      boards: (listAfterRestart.data.boards || []).map((b) => ({ tabId: b.tabId, title: b.title })),
      state: { ok: stateAfterRestart.data.ok, tabId: stateAfterRestart.data.tabId, error: stateAfterRestart.data.error },
    },
  );
  await shot(A.page, '06-reconnected-A');

  check('no uncaught page errors in editor tabs', pageErrors.length === 0, { pageErrors });
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  results.errors.push(String(error?.stack || error));
  console.error('ERROR:', String(error?.stack || error));
  for (const [label, entry] of Object.entries(boards)) {
    if (entry?.page) await shot(entry.page, `99-error-${label}`);
  }
  exitCode = 1;
} finally {
  await cleanup();
  const failed = results.checks.filter((row) => !row.ok);
  results.summary = {
    passed: results.checks.length - failed.length,
    failed: failed.length,
    failedNames: failed.map((row) => row.name),
    durationMs: Date.now() - startedAt,
    outDir: OUT_DIR,
    mcpStderr: mcpStderr.trim().split('\n').filter(Boolean).slice(-5),
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(results, null, 2));
  console.log('SUMMARY', JSON.stringify({ passed: results.summary.passed, failed: results.summary.failed, failedNames: results.summary.failedNames, outDir: OUT_DIR }));
  if (results.errors.length) console.log('ERRORS', JSON.stringify(results.errors));
  if (failed.length || results.errors.length || exitCode) process.exitCode = 1;
}
