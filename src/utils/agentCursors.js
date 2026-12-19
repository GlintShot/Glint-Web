/**
 * Copilot multi-cursor choreography (pure state helpers).
 *
 * One agent action can touch several targets (board-wide edits walk every frame)
 * and every lone leader gets two trailing "wing" cursors for the swarm look.
 * Kept free of DOM so the sequencing is unit-tested; Editor.jsx measures targets.
 */

/** Wing cursors drawn beside a lone leader: (dx, dy) from the leader tip. */
export const CURSOR_ECHO_SPECS = Object.freeze([
  { id: 'echo:1', dx: 30, dy: -26, tone: 'echo-1' },
  { id: 'echo:2', dx: -28, dy: 24, tone: 'echo-2' },
]);

/** Phases after which the next `select` starts a fresh action. */
export const TERMINAL_CURSOR_PHASES = new Set(['done', 'aborted', 'error']);

/** Stable cursor slot for an agent event: sidebar control or frame artboard. */
export function cursorTargetId(ev) {
  if (!ev) return null;
  if (ev.uiTarget) return `ui:${ev.uiTarget}`;
  if (typeof ev.frameIndex === 'number') return `frame:${ev.frameIndex}`;
  return null;
}

/**
 * Only a new action's first `select` clears accumulated cursors. `apply` events
 * belong to the action in progress even when the session labels them with a
 * follow-up op (matchDeviceTransform emits setDeviceScale/setDeviceAngle applies).
 */
export function shouldResetAgentCursors(prevOp, prevPhase, ev) {
  if (!ev || ev.phase !== 'select') return false;
  return !prevOp || prevOp !== ev.op || TERMINAL_CURSOR_PHASES.has(prevPhase);
}

/** Add or move a cursor slot; updated slots stay last so the newest is on top. */
export function upsertAgentCursor(cursors, next) {
  const list = Array.isArray(cursors) ? cursors : [];
  return [...list.filter((cursor) => cursor.id !== next.id), next];
}

/**
 * Wing cursors exist only for a lone leader. Board-wide actions accumulate one
 * cursor per touched frame/control instead - a swarm spread over the work.
 * Echoes are returned first so the gold leader (and its label) paints on top.
 */
export function withEchoCursors(cursors) {
  const list = Array.isArray(cursors) ? cursors : [];
  if (list.length !== 1) return list;
  const lead = list[0];
  if (!lead || typeof lead.x !== 'number' || typeof lead.y !== 'number') return list;
  const echoes = CURSOR_ECHO_SPECS.map((spec) => ({
    ...lead,
    id: spec.id,
    x: lead.x + spec.dx,
    y: lead.y + spec.dy,
    label: '',
    tone: spec.tone,
    echo: true,
  }));
  return [...echoes, lead];
}
