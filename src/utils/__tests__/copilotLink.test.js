import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPILOT_PROTOCOL_VERSION, createCopilotLink } from '../copilotLink.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FakeWS {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closeCalls = 0;
    FakeWS.instances.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.closeCalls += 1;
    if (this.readyState !== 3) {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  message(msg) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  fail() {
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }

  static reset() {
    FakeWS.instances = [];
  }
}

const PRESENCE = {
  tabId: 'tab-1a2b3c4d',
  enabled: true,
  paused: false,
  focused: true,
  visible: true,
  lastActiveAt: 1000,
  lastEditedAt: 0,
  href: 'http://127.0.0.1:4173/editor',
  title: '● Glint — Blink (agent)',
  templateId: 'blink-play',
  templateName: 'Blink',
  frameCount: 5,
  generation: 0,
};

let current = null;
const statuses = [];

function makeLink(overrides = {}) {
  FakeWS.reset();
  statuses.length = 0;
  current = createCopilotLink({
    getPresence: () => ({ ...PRESENCE }),
    onLinkChange: (status) => statuses.push(status),
    WebSocketImpl: FakeWS,
    basePort: 9233,
    portCount: 2,
    connectTimeoutMs: 40,
    welcomeTimeoutMs: 40,
    reconnectMs: 20,
    ...overrides,
  });
  return current;
}

afterEach(() => {
  try {
    current?.stop();
  } catch {
    /* ignore */
  }
  current = null;
  FakeWS.reset();
  vi.restoreAllMocks();
});

describe('createCopilotLink - handshake', () => {
  it('binds default timers to the global scope (Chrome Illegal invocation)', () => {
    const original = globalThis.setTimeout;
    let calls = 0;
    let receiverOk = true;
    globalThis.setTimeout = function patched(...args) {
      calls += 1;
      if (this !== globalThis) receiverOk = false;
      return original.apply(globalThis, args);
    };
    try {
      const link = makeLink({ timers: undefined });
      link.start();
      expect(FakeWS.instances.length).toBe(1);
      expect(calls).toBeGreaterThan(0);
      expect(receiverOk).toBe(true);
    } finally {
      globalThis.setTimeout = original;
      current?.stop();
    }
  });

  it('connects to 9233, sends hello and waits for welcome', () => {
    const link = makeLink();
    link.start();
    expect(FakeWS.instances.length).toBe(1);
    const ws = FakeWS.instances[0];
    expect(ws.url).toBe('ws://127.0.0.1:9233/copilot');
    expect(link.status).toBe('connecting');

    ws.open();
    expect(ws.sent[0]).toMatchObject({
      type: 'hello',
      v: COPILOT_PROTOCOL_VERSION,
      tabId: PRESENCE.tabId,
      enabled: true,
      title: PRESENCE.title,
      templateName: 'Blink',
    });
    expect(link.connected).toBe(false);

    ws.message({ type: 'welcome', v: COPILOT_PROTOCOL_VERSION, server: 'glint-mcp' });
    expect(link.status).toBe('connected');
    expect(link.connected).toBe(true);
    expect(statuses).toEqual(['connecting', 'connected']);
  });

  it('falls back to the next port when the first attempt fails', async () => {
    const link = makeLink();
    link.start();
    FakeWS.instances[0].fail();
    await sleep(5);
    expect(FakeWS.instances.length).toBe(2);
    const second = FakeWS.instances[1];
    expect(second.url).toBe('ws://127.0.0.1:9234/copilot');
    second.open();
    second.message({ type: 'welcome' });
    expect(link.connected).toBe(true);
  });

  it('moves on when a bridge never answers welcome', async () => {
    const link = makeLink();
    link.start();
    FakeWS.instances[0].open();
    await sleep(70);
    expect(FakeWS.instances.length).toBe(2);
    expect(FakeWS.instances[1].url).toBe('ws://127.0.0.1:9234/copilot');
  });

  it('stays offline when no WebSocket implementation is available', () => {
    const link = makeLink({ WebSocketImpl: null });
    link.start();
    expect(FakeWS.instances.length).toBe(0);
    expect(link.status).toBe('offline');
    expect(link.sendPresence({ ...PRESENCE })).toBe(false);
    link.stop();
  });
});

describe('createCopilotLink - presence and commands', () => {
  function connected(overrides = {}) {
    const link = makeLink(overrides);
    link.start();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.message({ type: 'welcome' });
    return { link, ws };
  }

  it('sends presence only after the bridge is ready', () => {
    const { link, ws } = connected();
    ws.sent.length = 0;
    expect(link.sendPresence({ ...PRESENCE, focused: false })).toBe(true);
    expect(ws.sent[0]).toMatchObject({ type: 'presence', v: 2, tabId: PRESENCE.tabId, focused: false });
  });

  it('routes bridge requests to onCommand and answers by id', async () => {
    const onCommand = vi.fn(async ({ method, params }) => ({ ok: true, method, params }));
    const { ws } = connected({ onCommand });
    ws.message({ type: 'request', id: 7, method: 'getState', params: { a: 1 } });
    await sleep(5);
    expect(onCommand).toHaveBeenCalledWith({ method: 'getState', params: { a: 1 } });
    expect(ws.sent).toContainEqual({
      type: 'response',
      id: 7,
      result: { ok: true, method: 'getState', params: { a: 1 } },
    });
  });

  it('answers with op_threw when a command handler rejects', async () => {
    const { ws } = connected({
      onCommand: async () => {
        throw new Error('boom');
      },
    });
    ws.message({ type: 'request', id: 9, method: 'dispatch', params: {} });
    await sleep(5);
    const response = ws.sent.find((m) => m.type === 'response');
    expect(response).toMatchObject({ type: 'response', id: 9 });
    expect(response.result).toMatchObject({ ok: false, error: 'op_threw', detail: 'boom' });
  });

  it('stops and does not reconnect after stop()', async () => {
    const { link, ws } = connected();
    link.stop();
    expect(ws.closeCalls).toBeGreaterThanOrEqual(1);
    expect(link.status).toBe('offline');
    await sleep(40);
    expect(FakeWS.instances.length).toBe(1);
  });

  it('reconnects after the bridge drops while Allow agent is on', async () => {
    const { link, ws } = connected();
    ws.close();
    expect(link.status).toBe('offline');
    await sleep(40);
    expect(FakeWS.instances.length).toBe(2);
    const second = FakeWS.instances[1];
    second.open();
    second.message({ type: 'welcome' });
    expect(link.connected).toBe(true);
  });
});
