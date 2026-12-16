import { describe, expect, it, vi } from 'vitest';
import {
  getEditorState,
  matchDeviceTransform,
  runCanvasOp,
  selectFrame,
  setDeviceAngleDeg,
  setDeviceScalePct,
} from '../canvasAgent.js';
import { createCopilotSession } from '../copilotSession.js';

function makeDevice({ angle = 0, scale = 1, bezel = 'pixel9', chrome = {} } = {}) {
  return {
    glintRole: 'framed-screenshot',
    glintFrameId: bezel,
    glintChrome: chrome,
    glintLayoutW: 400,
    glintLayoutH: 800,
    scaleX: scale,
    scaleY: scale,
    left: 100,
    top: 200,
    angle,
    set(props) {
      Object.assign(this, props);
    },
    setCoords() {},
  };
}

function makeCtx(devicesByIndex) {
  const frames = devicesByIndex.map((_, i) => ({ id: `f${i}`, screenshotUrl: null }));
  let activeIndex = 0;
  const canvases = devicesByIndex.map((device) => ({
    getObjects: () => (device ? [device] : []),
    getActiveObject: () => device,
    setActiveObject() {},
    requestRenderAll() {},
  }));
  return {
    getFrames: () => frames,
    getCanvas: (id) => {
      const i = frames.findIndex((f) => f.id === id);
      return canvases[i] || null;
    },
    getActiveIndex: () => activeIndex,
    setActiveIndex: (i) => {
      activeIndex = i;
    },
    getDeviceFrame: () => 'pixel9',
    getWhiteScreenshot: () => 'data:white',
    updateFrame: vi.fn(),
  };
}

describe('canvasAgent', () => {
  it('reads editor state from framed devices', () => {
    const d0 = makeDevice({ scale: 0.5, angle: 10 });
    const ctx = makeCtx([d0]);
    const state = getEditorState(ctx);
    expect(state.frameCount).toBe(1);
    expect(state.frames[0].device.scalePct).toBe(50);
    expect(state.frames[0].device.angle).toBe(10);
    expect(state.frames[0].device.statusBarEnabled).toBe(false);
    expect(state.frames[0].device.statusBarTheme).toBe('dark');
  });

  it('reports each frame device status bar chrome', () => {
    const d0 = makeDevice();
    const d1 = makeDevice({ chrome: { statusBarEnabled: true, statusBarTheme: 'light' } });
    const state = getEditorState(makeCtx([d0, d1]));
    expect(state.frames[0].device).toMatchObject({ statusBarEnabled: false, statusBarTheme: 'dark' });
    expect(state.frames[1].device).toMatchObject({ statusBarEnabled: true, statusBarTheme: 'light' });
  });

  it('selects frames and sets center-aware angle/scale', () => {
    const d0 = makeDevice();
    const d1 = makeDevice({ scale: 1, angle: 0 });
    const ctx = makeCtx([d0, d1]);
    expect(selectFrame(ctx, 1).ok).toBe(true);
    expect(ctx.getActiveIndex()).toBe(1);
    expect(setDeviceScalePct(ctx, 80, 1).ok).toBe(true);
    expect(d1.scaleX).toBeCloseTo(0.8, 5);
    const beforeLeft = d1.left;
    expect(setDeviceAngleDeg(ctx, 90, 1).ok).toBe(true);
    expect(d1.angle).toBe(90);
    // Center preserved → left/top change when rotating around center
    expect(d1.left).not.toBe(beforeLeft);
  });

  it('reports the rotation-aware center for angled devices', () => {
    const ctx = makeCtx([makeDevice({ angle: 90 })]);
    const state = getEditorState(ctx);
    // 400x800 layout at (100, 200), rotated 90° about its geometric center.
    expect(state.frames[0].device.centerX).toBe(-300);
    expect(state.frames[0].device.centerY).toBe(400);
  });

  it('matches device transform from source to other frames', () => {
    const src = makeDevice({ scale: 0.9, angle: -6 });
    const a = makeDevice({ scale: 1, angle: 0 });
    const b = makeDevice({ scale: 1, angle: 0 });
    const ctx = makeCtx([src, a, b]);
    const res = matchDeviceTransform(ctx, 0);
    expect(res.ok).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(a.scaleX).toBeCloseTo(0.9, 5);
    expect(b.angle).toBe(-6);
  });

  it('runCanvasOp rejects unknown ops', async () => {
    const res = await runCanvasOp(makeCtx([makeDevice()]), 'nope', {});
    expect(res.ok).toBe(false);
    expect(res.error).toBe('unknown_op');
  });

  it('remapColors uses Editor hook when provided', async () => {
    const remapPaletteColors = vi.fn();
    const ctx = { ...makeCtx([makeDevice()]), remapPaletteColors };
    const res = await runCanvasOp(ctx, 'remapColors', {
      pairs: [['#611AB4', '#E85D04'], ['#8030DD', '#F48C06']],
    });
    expect(res.ok).toBe(true);
    expect(remapPaletteColors).toHaveBeenCalledOnce();
    expect(remapPaletteColors.mock.calls[0][0]).toEqual([
      ['#611AB4', '#E85D04'],
      ['#8030DD', '#F48C06'],
    ]);
  });

  it('remapColors accepts a single {from,to} pair object', async () => {
    const remapPaletteColors = vi.fn();
    const ctx = { ...makeCtx([makeDevice()]), remapPaletteColors };
    const res = await runCanvasOp(ctx, 'remapColors', {
      pairs: { from: '#611AB4', to: '#E85D04' },
    });
    expect(res.ok).toBe(true);
    expect(remapPaletteColors).toHaveBeenCalledWith([['#611AB4', '#E85D04']]);
  });
});

describe('copilotSession', () => {
  it('blocks dispatch when disabled or paused', async () => {
    const ctx = makeCtx([makeDevice()]);
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    expect((await session.dispatch('selectFrame', { frameIndex: 0 })).error).toBe('session_disabled');
    session.enable();
    session.pause();
    expect((await session.dispatch('selectFrame', { frameIndex: 0 })).error).toBe('paused');
  });

  it('rejects stale generation and advances on mutate', async () => {
    const ctx = makeCtx([makeDevice()]);
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    session.enable();
    const g = session.generation;
    const bad = await session.dispatch(
      'setDeviceAngle',
      { frameIndex: 0, degrees: 5 },
      { present: false, expectedGeneration: g - 1 },
    );
    expect(bad.error).toBe('stale_generation');
    const ok = await session.dispatch(
      'setDeviceAngle',
      { frameIndex: 0, degrees: 5 },
      { present: false, expectedGeneration: g },
    );
    expect(ok.ok).toBe(true);
    expect(session.generation).toBe(g + 1);
  });

  it('human bump invalidates prior expectedGeneration', async () => {
    const ctx = makeCtx([makeDevice()]);
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    session.enable();
    const g = session.generation;
    session.bump('human');
    const res = await session.dispatch(
      'setDeviceScale',
      { frameIndex: 0, pct: 90 },
      { present: false, expectedGeneration: g },
    );
    expect(res.error).toBe('stale_generation');
  });

  function makeStyleCtx() {
    const patchScreenshotStyle = vi.fn();
    const patchScreenshotStyleOnFrame = vi.fn(async () => ({ ok: true, frameIndex: 0 }));
    return {
      patchScreenshotStyle,
      patchScreenshotStyleOnFrame,
      ctx: {
        ...makeCtx([makeDevice()]),
        patchScreenshotStyle,
        patchScreenshotStyleOnFrame,
      },
    };
  }

  it('applies non-status screenshot style keys board-wide through the ctx patch', async () => {
    const { ctx, patchScreenshotStyle } = makeStyleCtx();
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    session.enable();
    const g = session.generation;
    const res = await session.dispatch('setScreenshotStyle', { fitMode: 'cover' }, { paceMs: 0 });
    session.disable();
    expect(res.ok).toBe(true);
    expect(patchScreenshotStyle).toHaveBeenCalledWith({ fitMode: 'cover' });
    expect(session.generation).toBe(g + 1);
  });

  it('forwards mixed status-bar + chrome patches through the ctx patch', async () => {
    const { ctx, patchScreenshotStyle } = makeStyleCtx();
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    session.enable();
    const res = await session.dispatch(
      'setScreenshotStyle',
      { patch: { fitMode: 'cover', statusBarTheme: 'light' } },
      { paceMs: 0 },
    );
    session.disable();
    expect(res.ok).toBe(true);
    expect(patchScreenshotStyle).toHaveBeenCalledWith({ fitMode: 'cover', statusBarTheme: 'light' });
  });

  it('keeps the real sidebar click for status-bar-only style updates', async () => {
    const { ctx, patchScreenshotStyle } = makeStyleCtx();
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    const events = [];
    session.subscribe((e) => events.push(e));
    session.enable();
    const res = await session.dispatch(
      'setScreenshotStyle',
      { statusBarTheme: 'light' },
      { paceMs: 0 },
    );
    session.disable();
    expect(res.ok).toBe(true);
    expect(patchScreenshotStyle).not.toHaveBeenCalled();
    expect(events.some((e) => e.phase === 'apply' && e.uiTarget === 'status-bar-theme:light')).toBe(true);
  });

  it('rejects an empty screenshot style patch', async () => {
    const { ctx, patchScreenshotStyle } = makeStyleCtx();
    const session = createCopilotSession({ getCtx: () => ctx, WebSocketImpl: null });
    session.enable();
    const res = await session.dispatch('setScreenshotStyle', {}, { paceMs: 0 });
    session.disable();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no_style_patch');
    expect(patchScreenshotStyle).not.toHaveBeenCalled();
  });
});
