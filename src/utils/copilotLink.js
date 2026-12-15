/**
 * Copilot local link - connects an editor tab to the Glint MCP Copilot bridge.
 *
 * The Glint MCP server opens a WebSocket bridge on 127.0.0.1 (default base port
 * 9233, tries 9233-9240). While Allow agent is on, the tab connects to the first
 * bridge it finds, sends its presence (focus / visibility / activity), and
 * executes editor commands sent by the agent. No Chrome flags, no board code.
 *
 * If the bridge is not running yet the link retries in the background, so the
 * tab becomes reachable as soon as the agent starts Glint MCP.
 */
export const COPILOT_PROTOCOL_VERSION = 2;
export const COPILOT_PORT_COUNT = 8;
export const COPILOT_PATH = '/copilot';

/** Base port; optional build-time override (VITE_COPILOT_PORT). */
export function resolveCopilotBasePort() {
  try {
    const value = Number(import.meta.env?.VITE_COPILOT_PORT);
    if (Number.isInteger(value) && value > 0) return value;
  } catch {
    /* not running under Vite */
  }
  return 9233;
}

export const COPILOT_PORT = resolveCopilotBasePort();

// Call through the global object: extracting window.setTimeout and calling it as
// a plain object method (timers.setTimeout) throws "Illegal invocation" in Chrome,
// which stalled the bridge handshake on every real tab.
const DEFAULT_TIMERS = {
  setTimeout: (...args) => globalThis.setTimeout(...args),
  clearTimeout: (...args) => globalThis.clearTimeout(...args),
};

/**
 * @param {{
 *   getPresence: () => object,
 *   onCommand?: (cmd: { method: string, params?: object }) => Promise<object> | object,
 *   onLinkChange?: (status: 'offline' | 'connecting' | 'connected') => void,
 *   WebSocketImpl?: typeof WebSocket | null,
 *   basePort?: number,
 *   portCount?: number,
 *   connectTimeoutMs?: number,
 *   welcomeTimeoutMs?: number,
 *   reconnectMs?: number,
 *   timers?: { setTimeout: Function, clearTimeout: Function },
 * }} opts
 */
export function createCopilotLink({
  getPresence,
  onCommand,
  onLinkChange,
  WebSocketImpl = typeof WebSocket !== 'undefined' ? WebSocket : undefined,
  basePort = COPILOT_PORT,
  portCount = COPILOT_PORT_COUNT,
  connectTimeoutMs = 700,
  welcomeTimeoutMs = 1200,
  reconnectMs = 1500,
  timers = DEFAULT_TIMERS,
} = {}) {
  let active = false;
  let status = 'offline';
  let socket = null;
  let ready = false;
  let portIndex = 0;
  let attemptSeq = 0;
  let connectTimer = null;
  let welcomeTimer = null;
  let retryTimer = null;

  const setStatus = (next) => {
    if (status === next) return;
    status = next;
    try {
      onLinkChange?.(next);
    } catch {
      /* ignore listener errors */
    }
  };

  const resetTimers = () => {
    timers.clearTimeout(connectTimer);
    timers.clearTimeout(welcomeTimer);
    timers.clearTimeout(retryTimer);
    connectTimer = null;
    welcomeTimer = null;
    retryTimer = null;
  };

  const detach = (ws) => {
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
  };

  const closeQuietly = (ws) => {
    if (!ws) return;
    detach(ws);
    try {
      if (ws.readyState === 0 || ws.readyState === 1) ws.close();
    } catch {
      /* ignore */
    }
  };

  function scheduleRetry() {
    if (!active || retryTimer) return;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      if (active && !socket) {
        portIndex = 0;
        attemptNextPort();
      }
    }, reconnectMs);
  }

  function failAttempt(seq, ws) {
    if (seq !== attemptSeq) return;
    attemptSeq += 1;
    clearAttemptTimers();
    closeQuietly(ws);
    if (socket === ws) socket = null;
    ready = false;
    if (!active) return;
    attemptNextPort();
  }

  function clearAttemptTimers() {
    timers.clearTimeout(connectTimer);
    timers.clearTimeout(welcomeTimer);
    connectTimer = null;
    welcomeTimer = null;
  }

  function handleDrop(seq, ws) {
    if (seq !== attemptSeq) return;
    attemptSeq += 1;
    resetTimers();
    closeQuietly(ws);
    if (socket === ws) socket = null;
    ready = false;
    if (!active) return;
    setStatus('offline');
    scheduleRetry();
  }

  function dispatchRequest(seq, ws, msg) {
    const id = msg.id;
    Promise.resolve()
      .then(() => onCommand?.({ method: msg.method, params: msg.params || {} }))
      .then((result) => {
        if (seq !== attemptSeq || !ws || ws.readyState !== 1) return;
        try {
          ws.send(JSON.stringify({
            type: 'response',
            id,
            result: result ?? { ok: false, error: 'empty_result' },
          }));
        } catch {
          /* socket closing */
        }
      })
      .catch((err) => {
        if (seq !== attemptSeq || !ws || ws.readyState !== 1) return;
        try {
          ws.send(JSON.stringify({
            type: 'response',
            id,
            result: { ok: false, error: 'op_threw', detail: String(err?.message || err) },
          }));
        } catch {
          /* socket closing */
        }
      });
  }

  function attemptNextPort() {
    if (!active) return;
    if (!WebSocketImpl || portIndex >= portCount) {
      portIndex = 0;
      setStatus('offline');
      scheduleRetry();
      return;
    }
    const port = basePort + portIndex;
    portIndex += 1;
    const seq = ++attemptSeq;
    setStatus('connecting');

    let ws;
    try {
      ws = new WebSocketImpl(`ws://127.0.0.1:${port}${COPILOT_PATH}`);
    } catch {
      attemptNextPort();
      return;
    }
    socket = ws;
    ready = false;

    connectTimer = timers.setTimeout(() => {
      if (seq !== attemptSeq) return;
      failAttempt(seq, ws);
    }, connectTimeoutMs);

    ws.onopen = () => {
      if (seq !== attemptSeq) return;
      timers.clearTimeout(connectTimer);
      connectTimer = null;
      try {
        ws.send(JSON.stringify({ type: 'hello', v: COPILOT_PROTOCOL_VERSION, ...getPresence() }));
      } catch {
        failAttempt(seq, ws);
        return;
      }
      welcomeTimer = timers.setTimeout(() => {
        if (seq === attemptSeq) failAttempt(seq, ws);
      }, welcomeTimeoutMs);
    };

    ws.onmessage = (event) => {
      if (seq !== attemptSeq) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (!ready) {
        if (msg.type === 'welcome') {
          ready = true;
          portIndex = 0;
          clearAttemptTimers();
          setStatus('connected');
        }
        return;
      }
      if (msg.type === 'request') dispatchRequest(seq, ws, msg);
    };

    ws.onerror = () => {
      if (seq === attemptSeq && !ready) failAttempt(seq, ws);
    };

    ws.onclose = () => {
      if (seq !== attemptSeq) return;
      if (ready) handleDrop(seq, ws);
      else failAttempt(seq, ws);
    };
  }

  return {
    start() {
      if (active) return;
      active = true;
      portIndex = 0;
      if (!WebSocketImpl) return;
      attemptNextPort();
    },
    stop() {
      active = false;
      attemptSeq += 1;
      resetTimers();
      closeQuietly(socket);
      socket = null;
      ready = false;
      portIndex = 0;
      setStatus('offline');
    },
    sendPresence(presence) {
      if (!ready || !socket || socket.readyState !== 1) return false;
      try {
        socket.send(JSON.stringify({ type: 'presence', v: COPILOT_PROTOCOL_VERSION, ...presence }));
        return true;
      } catch {
        return false;
      }
    },
    get status() {
      return status;
    },
    get connected() {
      return ready && status === 'connected';
    },
  };
}
