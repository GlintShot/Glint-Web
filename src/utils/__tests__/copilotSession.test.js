import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_AGENT_OPS } from '../canvasAgent.js';
import { createCopilotSession, installCopilotBridge } from '../copilotSession.js';

let session = null;
let link = null;

function makeFakeLink() {
  return {
    started: 0,
    stopped: 0,
    presences: [],
    opts: null,
    start() {
      this.started += 1;
    },
    stop() {
      this.stopped += 1;
    },
    sendPresence(presence) {
      this.presences.push(presence);
      return true;
    },
    connect() {
      this.opts.onLinkChange('connected');
    },
    disconnect() {
      this.opts.onLinkChange('offline');
    },
    sendCommand(method, params) {
      return this.opts.onCommand({ method, params });
    },
    lastPresence() {
      return this.presences.at(-1);
    },
  };
}

function makeSession({ meta, ctx } = {}) {
  link = makeFakeLink();
  session = createCopilotSession({
    getCtx: () => ctx || { getFrames: () => [], getActiveIndex: () => -1 },
    getMeta: () => meta || { frameCount: 5, templateId: 'mint-tags-play', templateName: 'Mint Tags' },
    createLink: (opts) => {
      link.opts = opts;
      return link;
    },
  });
  return session;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.title = 'Glint Editor';
});

afterEach(() => {
  try {
    session?.disable();
  } catch {
    /* already torn down */
  }
  session = null;
  link = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createCopilotSession - defaults', () => {
  it('starts disarmed without a board code', () => {
    const api = makeSession();
    expect(api.enabled).toBe(false);
    expect(api.paused).toBe(true);
    expect(api.link).toBe('offline');
    expect(api.pairCode).toBeUndefined();
    expect(api.tabId).toMatch(/^tab-[0-9a-f]{8}$/);
    expect(document.title).toBe('Glint Editor');
  });

  it('exposes exactly the canvas agent ops', () => {
    const api = makeSession();
    expect(api.ops).toEqual(CANVAS_AGENT_OPS);
    expect(api.ops.length).toBe(CANVAS_AGENT_OPS.length);
  });
});

describe('createCopilotSession - Allow agent', () => {
  it('arms the tab without a code, publishes presence and marks the title', () => {
    const api = makeSession();
    const result = api.enable();

    expect(api.enabled).toBe(true);
    expect(api.paused).toBe(false);
    expect(result.tabId).toMatch(/^tab-[0-9a-f]{8}$/);
    expect(result.tabId).toBe(api.tabId);
    expect(document.title).toBe('● Glint — Mint Tags (agent)');
    expect(link.started).toBe(1);

    const presence = link.lastPresence();
    expect(presence).toMatchObject({
      tabId: result.tabId,
      enabled: true,
      paused: false,
      templateId: 'mint-tags-play',
      templateName: 'Mint Tags',
      frameCount: 5,
      title: '● Glint — Mint Tags (agent)',
    });
    expect(presence.lastActiveAt).toBeGreaterThan(0);
  });

  it('falls back to the template id when no template name is set', () => {
    const api = makeSession({ meta: { frameCount: 2, templateId: 'blink-play', templateName: null } });
    api.enable();
    expect(document.title).toBe('● Glint — blink-play (agent)');
    api.disable();
    expect(document.title).toBe('Glint Editor');
  });

  it('labels a scratch board without a template as Untitled board', () => {
    const api = makeSession({ meta: { frameCount: 5, templateId: null, templateName: null } });
    api.enable();
    expect(document.title).toBe('● Glint — Untitled board (agent)');
    api.pause();
    expect(document.title).toBe('⏸ Glint — Untitled board (paused)');
    api.disable();
    expect(document.title).toBe('Glint Editor');
  });

  it('strips a legacy [Glint CODE] title marker from the base title', () => {
    document.title = '[Glint K7MP] Glint Editor';
    const api = makeSession();
    api.enable();
    expect(document.title).toBe('● Glint — Mint Tags (agent)');
    api.disable();
    expect(document.title).toBe('Glint Editor');
  });

  it('shows a paused title and restores the base title on close', () => {
    const api = makeSession();
    api.enable();
    api.pause();
    expect(document.title).toBe('⏸ Glint — Mint Tags (paused)');
    api.resume();
    expect(document.title).toBe('● Glint — Mint Tags (agent)');
    api.disable();
    expect(api.enabled).toBe(false);
    expect(api.paused).toBe(true);
    expect(document.title).toBe('Glint Editor');
    expect(link.stopped).toBe(1);
  });

  it('persists Allow agent per tab and restores the same tabId after reload', () => {
    const api = makeSession();
    api.enable();
    api.bump('edit');
    const saved = JSON.parse(sessionStorage.getItem('glint.copilot.tab.v2'));
    expect(saved).toMatchObject({ enabled: true, paused: false, tabId: api.tabId });
    expect(saved.pairCode).toBeUndefined();

    api.hibernate();
    const restored = makeSession();
    expect(restored.enabled).toBe(true);
    expect(restored.paused).toBe(false);
    expect(restored.tabId).toBe(api.tabId);
    expect(restored.link).toBe('offline');
    expect(document.title).toBe('● Glint — Mint Tags (agent)');

    restored.wake();
    expect(link.started).toBe(1);
    expect(link.lastPresence().tabId).toBe(api.tabId);
  });

  it('clears the persisted session and link on close', () => {
    const api = makeSession();
    api.enable();
    link.connect();
    expect(api.link).toBe('connected');

    api.disable();
    expect(sessionStorage.getItem('glint.copilot.tab.v2')).toBeNull();
    expect(api.link).toBe('offline');
    expect(link.stopped).toBe(1);
  });
});

describe('createCopilotSession - transport link', () => {
  it('emits transport events and exposes link state', () => {
    const api = makeSession();
    const events = [];
    api.subscribe((e) => events.push(e));

    api.enable();
    link.connect();
    expect(api.link).toBe('connected');
    expect(events.some((e) => e.phase === 'transport' && e.link === 'connected')).toBe(true);
    expect(api.getState().link).toBe('connected');

    link.disconnect();
    expect(api.link).toBe('offline');
    expect(api.getState().link).toBe('offline');
  });

  it('re-arms presence and the link after hibernate + wake', () => {
    const api = makeSession();
    api.enable();
    link.connect();
    api.hibernate();
    expect(api.link).toBe('offline');
    expect(link.stopped).toBe(1);

    api.wake();
    expect(link.started).toBe(2);
    expect(link.lastPresence().enabled).toBe(true);
  });
});

describe('createCopilotSession - pause and generation lock', () => {
  it('blocks agent commands while paused and resumes them after Play', async () => {
    const api = makeSession({
      ctx: {
        getFrames: () => [{ id: 'f0' }, { id: 'f1' }],
        setActiveIndex: vi.fn(),
        getActiveIndex: () => 0,
      },
    });
    api.enable();
    api.pause();

    const blocked = await link.sendCommand('dispatch', {
      op: 'selectFrame',
      args: { frameIndex: 1 },
      paceMs: 0,
    });
    expect(blocked).toEqual({ ok: false, error: 'paused' });

    api.resume();
    const resumed = await link.sendCommand('dispatch', {
      op: 'selectFrame',
      args: { frameIndex: 1 },
      paceMs: 0,
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.frameIndex).toBe(1);
  });

  it('bumps the generation on human edits and rejects stale agent writes', async () => {
    const api = makeSession();
    api.enable();
    const before = api.generation;

    api.bump('edit');
    expect(api.generation).toBe(before + 1);
    expect(api.getState().lastEditedAt).toBeGreaterThan(0);

    const stale = await api.dispatch('selectFrame', { frameIndex: 0 }, {
      expectedGeneration: before,
      paceMs: 0,
    });
    expect(stale).toMatchObject({ ok: false, error: 'stale_generation' });
  });

  it('notifies subscribers and stops after unsubscribe', () => {
    const api = makeSession();
    const events = [];
    const off = api.subscribe((e) => events.push(e));

    api.enable();
    api.bump('edit');
    expect(events.some((e) => e.phase === 'session' && e.enabled)).toBe(true);
    expect(events.some((e) => e.phase === 'generation' && e.reason === 'edit')).toBe(true);

    const before = events.length;
    off();
    api.bump('edit');
    expect(events.length).toBe(before);
    expect(api.status.phase).toBe('generation');
  });
});

describe('createCopilotSession - presence signals', () => {
  it('tracks focus / blur and publishes presence', () => {
    const api = makeSession();
    api.enable();
    link.connect();
    link.presences.length = 0;

    window.dispatchEvent(new Event('focus'));
    expect(link.lastPresence().focused).toBe(true);

    window.dispatchEvent(new Event('blur'));
    expect(link.lastPresence().focused).toBe(false);
  });

  it('tracks visibility changes', () => {
    const api = makeSession();
    api.enable();
    link.connect();
    link.presences.length = 0;

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(link.lastPresence()).toMatchObject({ visible: false, focused: false });
    } finally {
      delete document.visibilityState;
    }

    document.dispatchEvent(new Event('visibilitychange'));
    expect(link.lastPresence().visible).toBe(true);
  });

  it('updates lastActiveAt on user pointer activity (throttled)', async () => {
    const api = makeSession();
    api.enable();
    link.connect();
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    link.presences.length = 0;

    document.dispatchEvent(new Event('pointerdown'));
    await new Promise((r) => setTimeout(r, 360));
    expect(link.presences.length).toBe(1);
    expect(link.lastPresence().lastActiveAt).toBe(10_000);

    now.mockReturnValue(12_000);
    document.dispatchEvent(new Event('pointerdown'));
    await new Promise((r) => setTimeout(r, 360));
    expect(link.lastPresence().lastActiveAt).toBe(12_000);
  });

  it('sends a heartbeat presence and stops it on hibernate', () => {
    vi.useFakeTimers();
    const api = makeSession();
    api.enable();
    link.connect();
    link.presences.length = 0;

    vi.advanceTimersByTime(5_000);
    expect(link.presences.length).toBeGreaterThan(0);

    api.hibernate();
    const afterHibernate = link.presences.length;
    vi.advanceTimersByTime(10_000);
    expect(link.presences.length).toBe(afterHibernate);
  });
});

describe('createCopilotSession - bridge commands and window bridge', () => {
  it('auto-answers bridge commands through session methods', async () => {
    const api = makeSession({
      ctx: {
        getFrames: () => [{ id: 'f0' }],
        setActiveIndex: vi.fn(),
        getActiveIndex: () => 0,
      },
    });
    api.enable();

    const state = await link.sendCommand('getState', {});
    expect(state.ok).toBe(true);
    expect(state.tabId).toBe(api.tabId);
    expect(state.enabled).toBe(true);

    const editorState = await link.sendCommand('getEditorState', {});
    expect(editorState.ok).toBe(true);
    expect(editorState.state.frameCount).toBe(1);

    const unknown = await link.sendCommand('nope', {});
    expect(unknown).toEqual({ ok: false, error: 'unknown_method', method: 'nope' });
  });

  it('installs window.__GLINT_COPILOT__ for the CDP fallback and cleans up', async () => {
    const api = makeSession({
      ctx: {
        getFrames: () => [{ id: 'f0' }],
        setActiveIndex: vi.fn(),
        getActiveIndex: () => 0,
      },
    });
    api.enable();
    link.connect();
    const uninstall = installCopilotBridge(api);

    const g = window.__GLINT_COPILOT__;
    expect(g).toBeTruthy();
    expect(g.version).toBe(2);
    expect(g.pairCode).toBeUndefined();
    expect(g.isThisBoard).toBeUndefined();

    const state = await g.getState();
    expect(state).toMatchObject({ ok: true, tabId: api.tabId, enabled: true, link: 'connected' });
    const editorState = await g.getEditorState();
    expect(editorState.ok).toBe(true);
    const selected = await g.dispatch('selectFrame', { frameIndex: 0 }, { paceMs: 0 });
    expect(selected.ok).toBe(true);

    uninstall();
    expect(window.__GLINT_COPILOT__).toBeUndefined();
    expect(api.link).toBe('offline');
  });
});
