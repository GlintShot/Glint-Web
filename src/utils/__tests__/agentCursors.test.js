import { describe, expect, it } from 'vitest';
import {
  CURSOR_ECHO_SPECS,
  cursorTargetId,
  shouldResetAgentCursors,
  upsertAgentCursor,
  withEchoCursors,
} from '../agentCursors.js';

describe('agentCursors', () => {
  it('keys cursor slots by sidebar control or frame', () => {
    expect(cursorTargetId({ uiTarget: 'status-bar-toggle' })).toBe('ui:status-bar-toggle');
    expect(cursorTargetId({ frameIndex: 2 })).toBe('frame:2');
    expect(cursorTargetId({ frameIndex: 0, uiTarget: 'tab-device' })).toBe('ui:tab-device');
    expect(cursorTargetId({ label: 'no target' })).toBeNull();
    expect(cursorTargetId(null)).toBeNull();
  });

  it('resets only when a new action selects, not during its own board walk', () => {
    // First select of an action.
    expect(shouldResetAgentCursors(null, null, { phase: 'select', op: 'matchDeviceTransform' })).toBe(true);
    // Same action: frame 1 select after frame 0 apply, or follow-up selects.
    expect(shouldResetAgentCursors('matchDeviceTransform', 'apply', { phase: 'select', op: 'matchDeviceTransform' })).toBe(false);
    // Apply events never reset, even when the session names a different op.
    expect(shouldResetAgentCursors('matchDeviceTransform', 'select', { phase: 'apply', op: 'setDeviceScale' })).toBe(false);
    // A different op, or a select after the previous action ended, starts clean.
    expect(shouldResetAgentCursors('setScreenshotStyle', 'apply', { phase: 'select', op: 'selectFrame' })).toBe(true);
    for (const phase of ['done', 'aborted', 'error']) {
      expect(shouldResetAgentCursors('selectFrame', phase, { phase: 'select', op: 'selectFrame' })).toBe(true);
    }
  });

  it('accumulates board-walk targets and moves a revisited slot to the top', () => {
    let cursors = [];
    cursors = upsertAgentCursor(cursors, { id: 'ui:tab-colors', x: 10, y: 20, label: 'Colors' });
    cursors = upsertAgentCursor(cursors, { id: 'frame:0', x: 100, y: 200, label: 'Frame 1' });
    cursors = upsertAgentCursor(cursors, { id: 'frame:1', x: 400, y: 200, label: 'Frame 2' });
    expect(cursors.map((c) => c.id)).toEqual(['ui:tab-colors', 'frame:0', 'frame:1']);

    cursors = upsertAgentCursor(cursors, { id: 'frame:0', x: 104, y: 200, label: 'Frame 1', clicking: true });
    expect(cursors.map((c) => c.id)).toEqual(['ui:tab-colors', 'frame:1', 'frame:0']);
    expect(cursors.at(-1).clicking).toBe(true);
    expect(cursors.at(-1).x).toBe(104);
    expect(cursors).toHaveLength(3);
    expect(upsertAgentCursor(undefined, { id: 'frame:0', x: 1, y: 2 })).toHaveLength(1);
  });

  it('draws two wing cursors beside a lone leader, with the leader on top', () => {
    const lead = { id: 'frame:2', x: 300, y: 180, label: 'Frame 3 scale 60%', busy: true, clicking: false, tone: 'lead' };
    const rendered = withEchoCursors([lead]);

    expect(rendered).toHaveLength(1 + CURSOR_ECHO_SPECS.length);
    expect(rendered.at(-1)).toBe(lead);
    const echoes = rendered.slice(0, -1);
    expect(echoes.map((c) => c.id)).toEqual(['echo:1', 'echo:2']);
    expect(echoes.map((c) => c.tone)).toEqual(['echo-1', 'echo-2']);
    expect(echoes.map((c) => [c.x, c.y, c.label, c.echo])).toEqual([
      [330, 154, '', true],
      [272, 204, '', true],
    ]);
    for (const echo of echoes) {
      expect(echo.busy).toBe(true);
      expect(echo.clicking).toBe(false);
    }
  });

  it('drops wing cursors once the action fans out across several targets', () => {
    const one = { id: 'frame:0', x: 100, y: 100, label: 'Frame 1' };
    const two = { id: 'frame:1', x: 420, y: 100, label: 'Frame 2' };
    const spread = [one, two];
    expect(withEchoCursors(spread)).toBe(spread);
    expect(withEchoCursors([])).toEqual([]);
    expect(withEchoCursors(null)).toEqual([]);
    expect(withEchoCursors([{ id: 'ui:x', x: null, y: 10 }])).toHaveLength(1);
  });
});
