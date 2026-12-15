import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_AGENT_OPS } from '../canvasAgent.js';
import { REGISTRY_KEY, findBoard } from '../copilotRegistry.js';
import { createCopilotSession, installCopilotBridge } from '../copilotSession.js';

let session = null;

function makeSession(opts = {}) {
  session = createCopilotSession({
    getCtx: () => ({}),
    getMeta: () => ({ frameCount: 5, templateId: 'mint-tags-play' }),
    ...opts,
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
  vi.restoreAllMocks();
});

describe('createCopilotSession - defaults', () => {
  it('starts disarmed with no pair code', () => {
    const api = makeSession();
    expect(api.enabled).toBe(false);
    expect(api.paused).toBe(true);
    expect(api.pairCode).toBeNull();
    expect(api.token).toBeNull();
  });

  it('exposes exactly the canvas agent ops', () => {
    const api = makeSession();
    expect(api.ops).toEqual(CANVAS_AGENT_OPS);
    expect(api.ops.length).toBe(CANVAS_AGENT_OPS.length);
  });
});

describe('createCopilotSession - pairing', () => {
  it('arms the board with a 4-character human code', () => {
    const api = makeSession();
    const result = api.enable();

    expect(result.pairCode).toMatch(/^[A-Z0-9]{4}$/);
    expect(result.token).toBeTruthy();
    expect(api.enabled).toBe(true);
    expect(api.paused).toBe(false);
    expect(api.pairCode).toBe(result.pairCode);
  });

  it('stamps the pair code into the tab title', () => {
    const api = makeSession();
    const { pairCode } = api.enable();
    expect(document.title).toBe(`[Glint ${pairCode}] Glint Editor`);
  });

  it('publishes the board for agents to discover', () => {
    const api = makeSession();
    const { pairCode } = api.enable();
    api.bump('edit');

    const board = findBoard(localStorage, pairCode);
    expect(board).toBeTruthy();
    expect(board.pairCode).toBe(pairCode);
    expect(board.tabId).toBe(api.tabId);
    expect(board.frameCount).toBe(5);
    expect(board.templateId).toBe('mint-tags-play');
  });

  it('survives a reload by restoring the same board', () => {
    const first = makeSession();
    const { pairCode } = first.enable();
    first.bump('edit');

    const restored = makeSession();
    expect(restored.enabled).toBe(true);
    expect(restored.pairCode).toBe(pairCode);
  });
});

describe('createCopilotSession - pause and close', () => {
  it('pauses without clearing the pair code', () => {
    const api = makeSession();
    const { pairCode } = api.enable();

    api.pause();
    expect(api.paused).toBe(true);
    expect(api.enabled).toBe(true);
    expect(api.pairCode).toBe(pairCode);
  });

  it('resumes back to armed', () => {
    const api = makeSession();
    api.enable();
    api.pause();
    api.resume();

    expect(api.paused).toBe(false);
    expect(api.enabled).toBe(true);
  });

  it('closing clears the code, the title marker and the persisted session', () => {
    const api = makeSession();
    api.enable();
    api.disable();

    expect(api.enabled).toBe(false);
    expect(api.pairCode).toBeNull();
    expect(api.token).toBeNull();
    expect(document.title).toBe('Glint Editor');
    expect(sessionStorage.getItem('glint.copilot.tab.v1')).toBeNull();
  });

  it('closing removes the board from the agent registry', () => {
    const api = makeSession();
    const { pairCode } = api.enable();
    api.bump('edit');
    expect(findBoard(localStorage, pairCode)).toBeTruthy();

    api.disable();
    expect(findBoard(localStorage, pairCode)).toBeNull();
  });
});

describe('createCopilotSession - generation lock', () => {
  it('bumps the generation on every mutate', () => {
    const api = makeSession();
    api.enable();

    const start = api.generation;
    api.bump('edit');
    api.bump('edit');

    expect(api.generation).toBe(start + 2);
  });

  it('notifies subscribers of session and generation events', () => {
    const api = makeSession();
    const events = [];
    api.subscribe((e) => events.push(e));

    const { pairCode } = api.enable();
    api.bump('edit');

    const sessionEvent = events.find((e) => e.phase === 'session' && e.enabled);
    expect(sessionEvent).toBeTruthy();
    expect(sessionEvent.pairCode).toBe(pairCode);

    const generationEvent = events.find((e) => e.phase === 'generation');
    expect(generationEvent).toBeTruthy();
    expect(generationEvent.reason).toBe('edit');
    expect(typeof generationEvent.generation).toBe('number');
  });

  it('stops notifying after unsubscribe', () => {
    const api = makeSession();
    const events = [];
    const off = api.subscribe((e) => events.push(e));

    api.enable();
    const before = events.length;
    off();
    api.bump('edit');

    expect(events.length).toBe(before);
  });

  it('keeps the last event on status', () => {
    const api = makeSession();
    api.enable();
    api.bump('edit');

    expect(api.status).toBeTruthy();
    expect(api.status.phase).toBe('generation');
  });
});

describe('createCopilotSession - heartbeat', () => {
  it('re-arms the registry heartbeat after hibernate + remount', () => {
    vi.useFakeTimers();
    const api = makeSession();
    let uninstall = () => {};
    try {
      const { pairCode } = api.enable();
      // Effect cleanup (HMR / StrictMode) hibernates without closing the session.
      api.hibernate();
      const before = findBoard(localStorage, pairCode).updatedAt;
      uninstall = installCopilotBridge(api);
      vi.advanceTimersByTime(8000);
      const after = findBoard(localStorage, pairCode).updatedAt;
      expect(after).toBeGreaterThan(before);
    } finally {
      uninstall();
      api.disable();
      vi.useRealTimers();
    }
  });
});

describe('copilot registry contract', () => {
  it('drops stale or unfinished boards when listing', async () => {
    const { listBoards, upsertBoard, BOARD_MAX_AGE_MS } = await import('../copilotRegistry.js');

    upsertBoard(localStorage, { tabId: 'fresh', pairCode: 'AB2C', enabled: true });
    upsertBoard(localStorage, {
      tabId: 'stale',
      pairCode: 'ZZ99',
      enabled: true,
      updatedAt: Date.now() - BOARD_MAX_AGE_MS - 1,
    });
    upsertBoard(localStorage, { tabId: 'off', pairCode: null, enabled: false });

    const boards = listBoards(localStorage);
    expect(boards.map((b) => b.tabId)).toEqual(['fresh']);

    const raw = JSON.parse(localStorage.getItem(REGISTRY_KEY));
    expect(Object.keys(raw)).toEqual(['fresh']);
  });
});
