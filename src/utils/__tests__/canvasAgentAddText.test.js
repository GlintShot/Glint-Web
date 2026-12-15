import { describe, expect, it, vi } from 'vitest';

vi.mock('../canvasEngine', () => ({
  getDeviceDisplaySize: () => ({ width: 0, height: 0, scale: 1, scalePct: 100 }),
  getGroupGeoCenter: () => ({ x: 0, y: 0 }),
  replaceDeviceScreenshot: async () => true,
  setDeviceAngle: () => true,
  setDeviceUniformScale: () => true,
  setBackground: () => {},
  // Faithful stand-in for addTextOverlay: applies the same defaults, then returns the object.
  addTextOverlay: (canvas, text, opts = {}) => {
    const obj = {
      text,
      left: opts.left != null ? opts.left : canvas.getWidth() / 2,
      top: opts.top != null ? opts.top : 120,
      originX: opts.originX ?? 'center',
      textAlign: opts.textAlign ?? 'center',
      set(patch) {
        Object.assign(this, patch);
      },
      setCoords() {},
    };
    canvas.add(obj);
    return obj;
  },
}));

vi.mock('../graphicLayers', () => ({
  addGraphicLayer: async () => null,
  addShapeLayer: () => null,
}));

import { runCanvasOp } from '../canvasAgent.js';

function makeTextCtx() {
  const added = [];
  const canvas = {
    getWidth: () => 1080,
    add: (obj) => added.push(obj),
    setActiveObject: () => {},
    requestRenderAll: () => {},
    getObjects: () => added,
  };
  const ctx = {
    getFrames: () => [{ id: 'f0', screenshotUrl: null }],
    getCanvas: (id) => (id === 'f0' ? canvas : null),
    getActiveIndex: () => 0,
  };
  return { ctx, added };
}

describe('canvasAgent addText placement', () => {
  it('keeps explicit textAlign instead of forcing center', async () => {
    const { ctx, added } = makeTextCtx();
    const res = await runCanvasOp(ctx, 'addText', { text: 'Hi', textAlign: 'left' });
    expect(res.ok).toBe(true);
    expect(added[0].textAlign).toBe('left');
    expect(added[0].originX).toBe('center');
    expect(added[0].left).toBe(540);
  });

  it('keeps explicit originX while defaulting left to canvas center', async () => {
    const { ctx, added } = makeTextCtx();
    await runCanvasOp(ctx, 'addText', { text: 'Hi', originX: 'left' });
    expect(added[0].originX).toBe('left');
    expect(added[0].textAlign).toBe('center');
    expect(added[0].left).toBe(540);
  });

  it('defaults to centered copy when no placement options are passed', async () => {
    const { ctx, added } = makeTextCtx();
    await runCanvasOp(ctx, 'addText', { text: 'Hi' });
    expect(added[0].originX).toBe('center');
    expect(added[0].textAlign).toBe('center');
    expect(added[0].left).toBe(540);
  });
});
