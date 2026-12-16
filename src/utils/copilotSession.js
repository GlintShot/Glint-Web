/**
 * Copilot session - generation lock, pause/takeover, telepresence, and presence.
 *
 * Agents no longer pair with a board code. While "Allow agent" is on, the tab:
 *  - reports presence (focused / visible / lastActiveAt / lastEditedAt) so the
 *    Glint MCP bridge can auto-target the tab the user is working in;
 *  - keeps a local WebSocket link to the MCP bridge (primary transport);
 *  - exposes window.__GLINT_COPILOT__ for the Chrome CDP fallback.
 */
import { CANVAS_AGENT_OPS, SCREENSHOT_STYLE_KEYS, runCanvasOp } from './canvasAgent.js';
import { createCopilotLink } from './copilotLink.js';

/** Per-tab: survive reload/HMR until user hits Close on Copilot. */
const PERSIST_KEY = 'glint.copilot.tab.v2';
/** Default telepresence pace - snappy, still readable. */
const DEFAULT_PACE_MS = 90;
const DEFAULT_BOARD_PACE_MS = 100;
/** Presence heartbeat + throttle for user-activity updates. */
const HEARTBEAT_MS = 5_000;
const ACTIVITY_PRESENCE_MS = 300;
/** Tab title markers while Allow agent is on: "● Glint — Blink (agent)". */
const TITLE_MARK = /^(?:●|⏸)\s*/;
const LEGACY_TITLE_MARK = /^\[Glint [A-Z0-9]{4}\]\s*/;
/** The only screenshot-style keys that map to real sidebar controls. */
const STATUS_BAR_STYLE_KEYS = new Set(['statusBarEnabled', 'statusBarTheme']);

/** Same key extraction as canvasAgent's setScreenshotStyle op. */
function screenshotStylePatch(args = {}) {
  const patch = { ...(args.patch || {}) };
  for (const key of SCREENSHOT_STYLE_KEYS) {
    if (args[key] !== undefined) patch[key] = args[key];
  }
  return patch;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function newTabId() {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return `tab-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function tabStorage() {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function readPersistedSession() {
  const store = tabStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(PERSIST_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data?.enabled || !data?.tabId) return null;
    return data;
  } catch {
    return null;
  }
}

function writePersistedSession(snapshot) {
  const store = tabStorage();
  if (!store) return;
  try {
    if (!snapshot?.enabled) {
      store.removeItem(PERSIST_KEY);
      return;
    }
    store.setItem(PERSIST_KEY, JSON.stringify(snapshot));
  } catch {
    /* quota / private mode */
  }
}

/**
 * @param {{
 *   getCtx: () => object,
 *   onDirty?: () => void,
 *   getMeta?: () => object,
 *   createLink?: (opts: object) => object,
 *   WebSocketImpl?: typeof WebSocket | null,
 * }} opts
 */
export function createCopilotSession({
  getCtx,
  onDirty,
  getMeta,
  createLink,
  WebSocketImpl,
} = {}) {
  const restored = readPersistedSession();
  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : null;
  let enabled = !!restored?.enabled;
  let paused = restored ? !!restored.paused : true;
  let tabId = restored?.tabId || newTabId();
  let generation = Number.isFinite(restored?.generation) ? restored.generation : 0;
  let applying = false;
  let status = null;
  let baseTitle = doc
    ? String(doc.title || '').replace(TITLE_MARK, '').replace(LEGACY_TITLE_MARK, '')
    : '';
  const listeners = new Set();

  // --- presence: what the agent uses to pick the tab the user is working in ---
  let focused = false;
  let visible = doc ? doc.visibilityState !== 'hidden' : true;
  let lastActiveAt = Date.now();
  let lastEditedAt = 0;
  let linkState = 'offline';
  let link = null;
  let heartbeat = null;
  let activityTimer = null;
  let presenceInstalled = false;

  const persist = () => {
    writePersistedSession(enabled ? { enabled: true, paused, tabId, generation } : null);
  };

  const emit = (event) => {
    status = event;
    for (const fn of listeners) {
      try {
        fn(event);
      } catch {
        /* ignore listener errors */
      }
    }
  };

  const syncTitle = () => {
    if (!doc) return;
    if (!enabled) {
      doc.title = baseTitle || doc.title;
      return;
    }
    const meta = getMeta?.() || {};
    const name = meta.templateName || meta.templateId || 'Untitled board';
    doc.title = `${paused ? '⏸' : '●'} Glint — ${name} (${paused ? 'paused' : 'agent'})`;
  };

  function getPresence() {
    syncTitle();
    const meta = getMeta?.() || {};
    return {
      tabId,
      enabled,
      paused,
      focused: enabled ? focused : false,
      visible: enabled ? visible : true,
      lastActiveAt,
      lastEditedAt,
      href: typeof location !== 'undefined' ? location.href : '',
      title: doc ? doc.title : '',
      templateId: meta.templateId ?? null,
      templateName: meta.templateName ?? null,
      frameCount: meta.frameCount ?? null,
      generation,
    };
  }

  function publishPresence() {
    if (!enabled) return;
    syncTitle();
    link?.sendPresence?.(getPresence());
  }

  // --- presence listeners (focus / visibility / user activity) ---
  const onFocus = () => {
    if (!enabled) return;
    focused = true;
    lastActiveAt = Date.now();
    publishPresence();
  };
  const onBlur = () => {
    if (!enabled) return;
    focused = false;
    publishPresence();
  };
  const onVisibility = () => {
    if (!enabled) return;
    visible = doc ? doc.visibilityState !== 'hidden' : true;
    focused = visible && doc ? !!doc.hasFocus?.() : false;
    if (visible) lastActiveAt = Date.now();
    publishPresence();
  };
  const onActivity = () => {
    if (!enabled) return;
    lastActiveAt = Date.now();
    if (activityTimer) return;
    activityTimer = setTimeout(() => {
      activityTimer = null;
      publishPresence();
    }, ACTIVITY_PRESENCE_MS);
  };

  function installPresenceListeners() {
    if (presenceInstalled) return;
    presenceInstalled = true;
    try {
      win?.addEventListener?.('focus', onFocus);
      win?.addEventListener?.('blur', onBlur);
      doc?.addEventListener?.('visibilitychange', onVisibility);
      doc?.addEventListener?.('pointerdown', onActivity, { passive: true });
      doc?.addEventListener?.('keydown', onActivity, { passive: true });
    } catch {
      /* restricted */
    }
  }

  function removePresenceListeners() {
    if (!presenceInstalled) return;
    presenceInstalled = false;
    try {
      win?.removeEventListener?.('focus', onFocus);
      win?.removeEventListener?.('blur', onBlur);
      doc?.removeEventListener?.('visibilitychange', onVisibility);
      doc?.removeEventListener?.('pointerdown', onActivity);
      doc?.removeEventListener?.('keydown', onActivity);
    } catch {
      /* restricted */
    }
  }

  function refreshFocus() {
    focused = doc ? !!doc.hasFocus?.() : false;
    visible = doc ? doc.visibilityState !== 'hidden' : true;
    if (!visible) focused = false;
  }

  // --- local WebSocket link to the Glint MCP bridge ---
  function setLinkState(next) {
    if (linkState === next) return;
    linkState = next;
    emit({
      phase: 'transport',
      link: linkState,
      connected: linkState === 'connected',
      tabId,
      at: Date.now(),
    });
  }

  function linkOptions() {
    const opts = {
      getPresence,
      onCommand: ({ method, params }) => handleCommand(method, params),
      onLinkChange: (next) => setLinkState(next),
    };
    if (WebSocketImpl !== undefined) opts.WebSocketImpl = WebSocketImpl;
    return opts;
  }

  function startLink() {
    if (!enabled || link) return;
    try {
      link = createLink ? createLink(linkOptions()) : createCopilotLink(linkOptions());
    } catch {
      link = null;
      return;
    }
    link?.start?.();
  }

  function stopLink() {
    const current = link;
    link = null;
    linkState = 'offline';
    try {
      current?.stop?.();
    } catch {
      /* ignore */
    }
  }

  function startHeartbeat() {
    if (heartbeat) clearInterval(heartbeat);
    if (!enabled) return;
    heartbeat = setInterval(() => {
      if (!enabled) return;
      syncTitle();
      link?.sendPresence?.(getPresence());
    }, HEARTBEAT_MS);
  }

  function stopHeartbeat() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  }

  function startRuntime() {
    if (!enabled) return;
    refreshFocus();
    installPresenceListeners();
    startHeartbeat();
    syncTitle();
    startLink();
    publishPresence();
  }

  function stopRuntime() {
    stopHeartbeat();
    if (activityTimer) {
      clearTimeout(activityTimer);
      activityTimer = null;
    }
    removePresenceListeners();
    stopLink();
  }

  function handleCommand(method, params = {}) {
    switch (method) {
      case 'getState':
        return api.getState();
      case 'getEditorState':
        return api.getEditorState();
      case 'dispatch':
        return api.dispatch(params.op, params.args || {}, {
          present: params.present !== false,
          paceMs: params.paceMs,
        });
      case 'boardPass':
        return api.boardPass({
          sourceIndex: params.sourceIndex,
          targetIndexes: params.targetIndexes,
          paceMs: params.paceMs,
        });
      default:
        return { ok: false, error: 'unknown_method', method };
    }
  }

  if (enabled) {
    syncTitle();
    emit({
      phase: 'session',
      enabled: true,
      paused,
      tabId,
      generation,
      restored: true,
      at: Date.now(),
    });
  }

  const api = {
    get enabled() {
      return enabled;
    },
    get paused() {
      return paused;
    },
    get tabId() {
      return tabId;
    },
    get generation() {
      return generation;
    },
    get applying() {
      return applying;
    },
    get status() {
      return status;
    },
    get link() {
      return linkState;
    },
    get ops() {
      return [...CANVAS_AGENT_OPS];
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /** Human edit: bumps generation and marks the tab as recently edited. */
    bump(reason = 'edit') {
      generation += 1;
      lastEditedAt = Date.now();
      persist();
      publishPresence();
      emit({ phase: 'generation', generation, reason, at: Date.now() });
      return generation;
    },

    enable() {
      enabled = true;
      paused = false;
      if (!tabId) tabId = newTabId();
      if (doc) {
        baseTitle = String(doc.title || '').replace(TITLE_MARK, '').replace(LEGACY_TITLE_MARK, '');
      }
      refreshFocus();
      lastActiveAt = Date.now();
      persist();
      syncTitle();
      startRuntime();
      emit({ phase: 'session', enabled: true, paused: false, tabId, generation, at: Date.now() });
      return { tabId, generation };
    },

    /** User Close - stop agent access for this tab. */
    disable() {
      enabled = false;
      paused = true;
      stopRuntime();
      writePersistedSession(null);
      syncTitle();
      emit({ phase: 'session', enabled: false, paused: true, tabId, generation, at: Date.now() });
    },

    /**
     * React unmount / HMR - keep Allow-agent intent in sessionStorage.
     * The bridge link and presence listeners stop; wake() re-arms on remount.
     */
    hibernate() {
      stopRuntime();
      persist();
    },

    /** Re-arm presence + bridge link after HMR / StrictMode remount. */
    wake() {
      if (!enabled) return;
      startRuntime();
    },

    pause() {
      paused = true;
      persist();
      syncTitle();
      publishPresence();
      emit({ phase: 'session', enabled, paused: true, tabId, generation, at: Date.now() });
    },

    resume() {
      if (!enabled) return false;
      paused = false;
      lastActiveAt = Date.now();
      persist();
      syncTitle();
      publishPresence();
      emit({ phase: 'session', enabled: true, paused: false, tabId, generation, at: Date.now() });
      return true;
    },

    getState() {
      return {
        ok: true,
        ...getPresence(),
        link: linkState,
        ops: [...CANVAS_AGENT_OPS],
      };
    },

    async getEditorState() {
      const ctx = getCtx?.();
      if (!ctx) return { ok: false, error: 'no_ctx', generation };
      const res = await runCanvasOp(ctx, 'getEditorState', {});
      return { ...res, ...getPresence(), link: linkState };
    },

    /**
     * @param {string} op
     * @param {object} args
     * @param {{ present?: boolean, paceMs?: number, expectedGeneration?: number }} opts
     */
    async dispatch(op, args = {}, opts = {}) {
      const {
        present = true,
        paceMs = DEFAULT_PACE_MS,
        expectedGeneration = null,
      } = opts;

      if (!enabled) return { ok: false, error: 'session_disabled' };
      if (paused) return { ok: false, error: 'paused' };
      if (expectedGeneration != null && expectedGeneration !== generation) {
        return {
          ok: false,
          error: 'stale_generation',
          generation,
          expectedGeneration,
        };
      }

      const ctx = getCtx?.();
      if (!ctx) return { ok: false, error: 'no_ctx' };

      // Present match across frames with the agent cursor (not a silent bulk apply).
      if (op === 'matchDeviceTransform' && present) {
        return runBoardMatch(ctx, args, { paceMs });
      }
      // Board-wide bezel / chrome: real sidebar click, then zip across artboards under the cursor.
      if (op === 'setDeviceBezel' && present && args.frameIndex == null) {
        const bezelKey = args.bezelId ?? args.frameId ?? args.id ?? 'none';
        return runPresentedBoardWalk(ctx, {
          op,
          args,
          paceMs,
          uiSteps: [{ uiTarget: `device-frame:${bezelKey}`, uiClick: true }],
          uiLabel: describeOp(op, args),
          // Sidebar FrameSelector click applies the bezel for real; frames are a fast visual pass.
          applyViaUi: true,
          perFrame: async (frameIndex) => {
            await runCanvasOp(ctx, 'selectFrame', { frameIndex });
            return { ok: true, frameIndex };
          },
        });
      }
      if (op === 'setScreenshotStyle' && present && args.frameIndex == null) {
        const patch = screenshotStylePatch(args);
        const styleKeys = Object.keys(patch);
        // Only the status-bar toggle/theme have real sidebar controls. Any other chrome
        // key (fitMode, cornerRadius, shadow, stroke, offsets) must go through the editor
        // ctx - a cursor walk with no matching control would silently no-op.
        if (!styleKeys.length || styleKeys.some((key) => !STATUS_BAR_STYLE_KEYS.has(key))) {
          return runPresentedOp(ctx, op, args, { present, paceMs });
        }
        const theme = patch.statusBarTheme;
        const statusBarEnabled = patch.statusBarEnabled;
        const uiSteps = [];
        if (statusBarEnabled === true) {
          uiSteps.push({
            uiTarget: 'status-bar-toggle',
            uiClick: true,
            onlyIfAriaChecked: 'false',
          });
        } else if (statusBarEnabled === false) {
          uiSteps.push({
            uiTarget: 'status-bar-toggle',
            uiClick: true,
            onlyIfAriaChecked: 'true',
          });
        }
        if (theme) {
          uiSteps.push({ uiTarget: `status-bar-theme:${theme}`, uiClick: true });
        }
        if (!uiSteps.length) {
          uiSteps.push({ uiTarget: 'tab-device', uiClick: true });
        }
        return runPresentedBoardWalk(ctx, {
          op,
          args,
          paceMs,
          uiSteps,
          uiLabel: describeOp(op, args),
          applyViaUi: true,
          perFrame: async (frameIndex) => {
            await runCanvasOp(ctx, 'selectFrame', { frameIndex });
            return { ok: true, frameIndex };
          },
        });
      }
      if (op === 'remapColors' && present && args.frameIndex == null) {
        return runPresentedBoardWalk(ctx, {
          op,
          args,
          paceMs,
          uiSteps: [{ uiTarget: 'tab-colors', uiClick: true }],
          uiLabel: describeOp(op, args),
          beforeWalk: () => runCanvasOp(ctx, 'remapColors', args),
          perFrame: async (frameIndex) => {
            await runCanvasOp(ctx, 'selectFrame', { frameIndex });
            return { ok: true, frameIndex };
          },
        });
      }

      return runPresentedOp(ctx, op, args, { present, paceMs });
    },

    /**
     * Match active (or source) frame transform across the board with cursor travel.
     * Shared knowledge: one source → all other frames, left to right.
     */
    async boardPass(opts = {}) {
      const state = await api.getEditorState();
      if (!state.ok) return state;
      const sourceIndex =
        opts.sourceIndex != null
          ? opts.sourceIndex
          : state.state?.activeIndex >= 0
            ? state.state.activeIndex
            : 0;
      return api.dispatch(
        'matchDeviceTransform',
        {
          sourceIndex,
          targetIndexes: opts.targetIndexes ?? null,
        },
        {
          present: true,
          paceMs: opts.paceMs ?? DEFAULT_BOARD_PACE_MS,
          expectedGeneration: opts.expectedGeneration ?? generation,
        },
      );
    },
  };

  async function runPresentedBoardWalk(ctx, {
    op,
    args,
    paceMs,
    uiTarget,
    uiSteps,
    uiLabel,
    beforeWalk,
    perFrame,
    applyViaUi = false,
  }) {
    applying = true;
    const frames = ctx.getFrames?.() || [];
    const count = frames.length;
    const steps = Array.isArray(uiSteps) && uiSteps.length
      ? uiSteps
      : uiTarget
        ? [{ uiTarget, uiClick: !!applyViaUi }]
        : [];

    for (const step of steps) {
      emit({
        phase: 'select',
        op,
        args,
        label: uiLabel || describeOp(op, args),
        uiTarget: step.uiTarget,
        present: true,
        generation,
        at: Date.now(),
      });
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.55));
      if (paused) {
        applying = false;
        emit({ phase: 'aborted', op, reason: 'paused', at: Date.now() });
        return { ok: false, error: 'paused' };
      }
      emit({
        phase: 'apply',
        op,
        args,
        label: uiLabel || describeOp(op, args),
        uiTarget: step.uiTarget,
        uiClick: step.uiClick !== false,
        onlyIfAriaChecked: step.onlyIfAriaChecked,
        present: true,
        generation,
        at: Date.now(),
      });
      // Let React handle the real control click before moving on.
      if (paceMs > 0) await sleep(Math.max(40, Math.round(paceMs * 0.5)));
    }

    let prelude = { ok: true };
    if (beforeWalk) {
      try {
        prelude = await beforeWalk();
      } catch (err) {
        applying = false;
        emit({ phase: 'error', op, error: String(err?.message || err), at: Date.now() });
        return { ok: false, error: 'op_threw', detail: String(err?.message || err) };
      }
      if (!prelude?.ok) {
        applying = false;
        emit({ phase: 'error', op, error: prelude?.error || 'failed', at: Date.now() });
        return { ...prelude, generation };
      }
    }

    const applied = [];
    for (let frameIndex = 0; frameIndex < count; frameIndex++) {
      if (paused) {
        applying = false;
        emit({ phase: 'aborted', op, reason: 'paused', applied, at: Date.now() });
        return { ok: false, error: 'paused', applied, generation };
      }

      emit({
        phase: 'select',
        op,
        args: { ...args, frameIndex },
        label: `Frame ${frameIndex + 1}`,
        frameIndex,
        present: true,
        generation,
        at: Date.now(),
      });
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.35));

      emit({
        phase: 'apply',
        op,
        args: { ...args, frameIndex },
        label: `${uiLabel || describeOp(op, args)} · Frame ${frameIndex + 1}`,
        frameIndex,
        present: true,
        generation,
        at: Date.now(),
      });

      let result;
      try {
        result = await perFrame(frameIndex);
      } catch (err) {
        applying = false;
        emit({ phase: 'error', op, error: String(err?.message || err), frameIndex, at: Date.now() });
        return { ok: false, error: 'op_threw', detail: String(err?.message || err), applied };
      }
      if (result?.ok) applied.push({ frameIndex, ...result });
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.25));
    }

    if (!applyViaUi) {
      generation += 1;
      onDirty?.();
    } else {
      // UI click already mutated; still advance generation so agents re-read state.
      generation += 1;
      persist();
    }
    publishPresence();
    applying = false;
    const result = { ok: true, applied, applyViaUi, ...(prelude?.ok ? {} : { prelude }) };
    emit({
      phase: 'done',
      op,
      args,
      label: uiLabel || describeOp(op, args),
      result,
      generation,
      at: Date.now(),
    });
    return { ...result, generation };
  }

  async function runPresentedOp(ctx, op, args, { present, paceMs }) {
    const label = describeOp(op, args);
    const frameIndex = args.frameIndex ?? args.index ?? args.sourceIndex;
    applying = true;
    emit({
      phase: 'select',
      op,
      args,
      label,
      frameIndex,
      present,
      generation,
      at: Date.now(),
    });

    if (present && paceMs > 0) await sleep(paceMs);

    if (paused) {
      applying = false;
      emit({ phase: 'aborted', op, reason: 'paused', at: Date.now() });
      return { ok: false, error: 'paused' };
    }

    emit({
      phase: 'apply',
      op,
      args,
      label,
      frameIndex,
      present,
      generation,
      at: Date.now(),
    });

    let result;
    try {
      result = await runCanvasOp(ctx, op, args);
    } catch (err) {
      applying = false;
      emit({ phase: 'error', op, error: String(err?.message || err), at: Date.now() });
      return { ok: false, error: 'op_threw', detail: String(err?.message || err) };
    }

    if (result?.ok && op !== 'getEditorState' && op !== 'selectFrame' && op !== 'selectDevice') {
      generation += 1;
      onDirty?.();
      publishPresence();
    }

    applying = false;
    emit({
      phase: 'done',
      op,
      args,
      label,
      result,
      frameIndex,
      generation,
      at: Date.now(),
    });

    return { ...result, generation };
  }

  async function runBoardMatch(ctx, args, { paceMs }) {
    const sourceIndex = Math.max(0, Math.round(args.sourceIndex ?? 0));
    applying = true;
    emit({
      phase: 'select',
      op: 'matchDeviceTransform',
      label: `Read Frame ${sourceIndex + 1} as source`,
      frameIndex: sourceIndex,
      present: true,
      generation,
      at: Date.now(),
    });

    const srcSel = await runCanvasOp(ctx, 'selectDevice', { frameIndex: sourceIndex });
    if (!srcSel.ok) {
      applying = false;
      emit({ phase: 'error', op: 'matchDeviceTransform', error: srcSel.error, at: Date.now() });
      return { ...srcSel, generation };
    }
    if (paceMs > 0) await sleep(paceMs);
    if (paused) {
      applying = false;
      emit({ phase: 'aborted', op: 'matchDeviceTransform', reason: 'paused', at: Date.now() });
      return { ok: false, error: 'paused' };
    }

    const scalePct = srcSel.scalePct;
    const angle = srcSel.angle;
    const frames = ctx.getFrames?.() || [];
    const targets = (args.targetIndexes == null
      ? frames.map((_, i) => i).filter((i) => i !== sourceIndex)
      : args.targetIndexes
    ).map((i) => Math.round(i)).filter((i) => i !== sourceIndex && i >= 0 && i < frames.length);

    // Left-to-right board order so the cursor walks each frame in sequence.
    targets.sort((a, b) => a - b);

    const applied = [];
    for (const ti of targets) {
      if (paused) {
        applying = false;
        emit({ phase: 'aborted', op: 'matchDeviceTransform', reason: 'paused', at: Date.now() });
        return { ok: false, error: 'paused', applied, generation };
      }

      emit({
        phase: 'select',
        op: 'matchDeviceTransform',
        label: `Frame ${ti + 1} ← match`,
        frameIndex: ti,
        present: true,
        generation,
        at: Date.now(),
      });
      await runCanvasOp(ctx, 'selectFrame', { frameIndex: ti });
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.55));

      emit({
        phase: 'apply',
        op: 'setDeviceScale',
        label: `Frame ${ti + 1} scale ${scalePct}%`,
        frameIndex: ti,
        present: true,
        generation,
        at: Date.now(),
      });
      const scaleRes = await runCanvasOp(ctx, 'setDeviceScale', { frameIndex: ti, pct: scalePct });
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.45));

      emit({
        phase: 'apply',
        op: 'setDeviceAngle',
        label: `Frame ${ti + 1} rotate ${angle}°`,
        frameIndex: ti,
        present: true,
        generation,
        at: Date.now(),
      });
      const angleRes = await runCanvasOp(ctx, 'setDeviceAngle', { frameIndex: ti, degrees: angle });
      if (scaleRes.ok && angleRes.ok) {
        applied.push({ frameIndex: ti, scalePct, angle });
      }
      if (paceMs > 0) await sleep(Math.round(paceMs * 0.35));
    }

    generation += 1;
    onDirty?.();
    publishPresence();
    applying = false;
    const result = {
      ok: true,
      sourceIndex,
      scalePct,
      angle,
      applied,
    };
    emit({
      phase: 'done',
      op: 'matchDeviceTransform',
      label: `Matched ${applied.length} frames from Frame ${sourceIndex + 1}`,
      result,
      frameIndex: sourceIndex,
      generation,
      at: Date.now(),
    });
    return { ...result, generation };
  }

  return api;
}

function describeOp(op, args) {
  switch (op) {
    case 'selectFrame':
      return `Select Frame ${(args.frameIndex ?? args.index ?? 0) + 1}`;
    case 'selectDevice':
      return `Select device on Frame ${(args.frameIndex ?? args.index ?? 0) + 1}`;
    case 'setDeviceScale':
      return `Scale → ${args.pct ?? args.scalePct}%`;
    case 'setDeviceAngle':
      return `Rotation → ${args.degrees ?? args.angle}°`;
    case 'setScreenshot':
      return args.url ? 'Replace screenshot' : 'Clear screenshot';
    case 'matchDeviceTransform':
      return `Match transform from Frame ${(args.sourceIndex ?? 0) + 1}`;
    case 'remapColors':
      return `Remap ${Array.isArray(args.pairs) ? args.pairs.length : 1} theme color(s)`;
    case 'setBackground':
      return `Background → ${args.value ?? args.color ?? args.type}`;
    case 'setDeviceBezel':
      return `Device → ${args.bezelId ?? args.frameId ?? 'none'}`;
    case 'setScreenshotStyle':
      return args.statusBarTheme
        ? `Status bar → ${args.statusBarTheme}`
        : 'Update screenshot chrome';
    case 'setText':
      return `Edit text on Frame ${(args.frameIndex ?? 0) + 1}`;
    case 'addText':
      return 'Add text';
    case 'extractTheme':
      return 'Extract theme from screenshots';
    case 'getEditorState':
      return 'Read editor state';
    default:
      return op;
  }
}

/** Attach a stable bridge on window for the Chrome CDP fallback / local tools. */
export function installCopilotBridge(session) {
  if (typeof window === 'undefined') return () => {};

  const bridge = {
    version: 2,
    channel: 'glint-copilot',
    getState: () => session.getState(),
    getEditorState: () => session.getEditorState(),
    dispatch: (op, args, opts) => session.dispatch(op, args, opts),
    boardPass: (opts) => session.boardPass(opts),
    get ops() {
      return session.ops;
    },
    get enabled() {
      return session.enabled;
    },
    get paused() {
      return session.paused;
    },
    get tabId() {
      return session.tabId;
    },
    get link() {
      return session.link;
    },
  };

  window.__GLINT_COPILOT__ = bridge;

  // Re-arm presence listeners + local bridge link after mount / HMR. Allow
  // agent intent survives remounts and is only cleared by Close.
  session.wake?.();

  return () => {
    if (window.__GLINT_COPILOT__ === bridge) delete window.__GLINT_COPILOT__;
    session.hibernate?.();
  };
}
