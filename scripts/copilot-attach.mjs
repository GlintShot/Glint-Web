#!/usr/bin/env node
/**
 * Power-user attach CLI for Copilot boards through Chrome CDP.
 *
 * The normal flow does not need this: click Allow agent in Glint Web and your
 * agent's Glint MCP tools auto-target the tab you are working in (the tab
 * connects to the MCP local bridge on 127.0.0.1:9233). This script is for the
 * Chrome/CDP fallback when the local bridge is not available.
 *
 * Prerequisites:
 *   1. Glint Web open with your project loaded and Allow agent on
 *   2. Chrome/Chromium started with remote debugging:
 *        google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/glint-chrome-debug
 *
 * Usage:
 *   node scripts/copilot-attach.mjs
 *   node scripts/copilot-attach.mjs --tab <tabId>
 *   node scripts/copilot-attach.mjs --cdp http://127.0.0.1:9222 --state-only
 *
 * Targets the focused/visible tab with Allow agent on. If two boards tie it
 * lists them and asks for --tab. Never opens a new Glint editor.
 */
import { chromium } from 'playwright';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return process.argv[i + 1] ?? fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

const tabArg = String(arg('tab', '') || '').trim();
const cdp = arg('cdp', 'http://127.0.0.1:9222');
const stateOnly = hasFlag('state-only');
const TIE_MS = 1500;

function rankOf(board) {
  const tier = board.focused && board.visible ? 3 : board.visible || board.focused ? 2 : 0;
  return [tier, board.lastActiveAt || 0, board.lastEditedAt || 0, board.generation || 0];
}

function describe(board) {
  const flags = [
    board.focused ? 'focused' : null,
    board.visible ? 'visible' : null,
    board.paused ? 'paused' : 'live',
  ].filter(Boolean).join(', ');
  return `${board.tabId}  ${board.title || 'Glint Editor'}  (${flags}, ${board.frameCount ?? '?'} frames)`;
}

function selectBoard(boards, tabId) {
  const enabled = boards.filter((b) => b.enabled !== false);
  if (tabId) {
    const match = enabled.find((b) => String(b.tabId).toLowerCase() === tabId.toLowerCase());
    if (match) return { ok: true, board: match };
    return { ok: false, error: 'not_found', boards: enabled };
  }
  if (!enabled.length) return { ok: false, error: 'no_board', boards: [] };
  if (enabled.length === 1) return { ok: true, board: enabled[0] };

  const ranked = [...enabled].sort((a, b) => {
    const ra = rankOf(a);
    const rb = rankOf(b);
    for (let i = 0; i < ra.length; i += 1) {
      if (ra[i] !== rb[i]) return rb[i] - ra[i];
    }
    return 0;
  });
  const [top, second] = ranked;
  const topAt = Math.max(top.lastActiveAt || 0, top.lastEditedAt || 0);
  const secondAt = Math.max(second.lastActiveAt || 0, second.lastEditedAt || 0);
  if (rankOf(top)[0] === rankOf(second)[0] && Math.abs(topAt - secondAt) < TIE_MS) {
    return { ok: false, error: 'ambiguous', boards: ranked };
  }
  return { ok: true, board: top };
}

let browser;
try {
  browser = await chromium.connectOverCDP(cdp);
} catch (err) {
  console.error(`Cannot connect to CDP at ${cdp}`);
  console.error('Normal Copilot use needs no CDP: just use Glint MCP (Allow agent on the tab).');
  console.error('For this fallback, start Chrome with: google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/glint-chrome-debug');
  console.error(String(err?.message || err));
  process.exit(1);
}

const pages = browser.contexts().flatMap((c) => c.pages());
const entries = [];
for (const page of pages) {
  try {
    const state = await page.evaluate(() => {
      const g = window.__GLINT_COPILOT__;
      return g && typeof g.getState === 'function' ? g.getState() : null;
    });
    if (state?.ok && state.enabled) entries.push({ page, state });
  } catch {
    /* closed / not a Glint tab */
  }
}

const picked = selectBoard(entries.map((e) => e.state), tabArg);
if (!picked.ok) {
  if (picked.error === 'no_board') {
    console.error('No open Glint board with Allow agent on (CDP fallback).');
    console.error('Open Glint Web → Allow agent, or use MCP tools (local bridge, no CDP needed).');
  } else if (picked.error === 'not_found') {
    console.error(`No enabled board with tabId ${tabArg}.`);
  } else {
    console.error('Two boards are equally active - pass --tab <tabId>:');
  }
  for (const board of picked.boards) console.error(`  ${describe(board)}`);
  await browser.close().catch(() => {});
  process.exit(2);
}

const target = entries.find((e) => e.state.tabId === picked.board.tabId).page;
const board = picked.board;
console.log(`Attached to ${board.tabId} ${board.title || 'Glint Editor'} (gen ${board.generation ?? 0})`);
if (board.paused) console.log('Note: board is paused - agent ops will be blocked until Play.');

if (!stateOnly) await target.bringToFront().catch(() => {});

let result;
try {
  if (stateOnly) {
    result = await target.evaluate(async () => window.__GLINT_COPILOT__.getEditorState());
    console.log('Editor state frames:', result?.state?.frameCount, 'active', result?.state?.activeIndex);
  } else {
    result = await target.evaluate(async () => window.__GLINT_COPILOT__.boardPass({ paceMs: 420 }));
    console.log('Board pass:', JSON.stringify(result, null, 2));
  }
} catch (err) {
  console.error('Attach failed:', String(err?.message || err));
  await browser.close().catch(() => {});
  process.exit(3);
}

await browser.close().catch(() => {});
process.exit(result?.ok === false ? 1 : 0);
