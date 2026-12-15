import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ framed: [] }));

vi.mock('../canvasEngine', () => {
  const makeCanvas = () => ({
    backgroundColor: '#fff',
    getWidth: () => 1080,
    getHeight: () => 1920,
    setDimensions() {},
    add() {},
    getObjects: () => [],
    requestRenderAll() {},
    toDataURL: () => 'data:image/png;base64,QUJD',
    dispose() {},
  });
  return {
    GLINT_CLONE_PROPS: [],
    createCanvas: () => makeCanvas(),
    setBackground: () => {},
    addFramedScreenshot: async (canvas, screenshotUrl, frameId) => {
      const group = {
        glintRole: 'framed-screenshot',
        canvas,
        set(patch) {
          Object.assign(this, patch);
        },
        setCoords() {},
        dispose() {},
      };
      h.framed.push({ screenshotUrl, frameId });
      return group;
    },
    applyDeviceTransformLocks: (group) => group,
    applySelectionStyle: (group) => group,
    copyGlintProps: () => {},
    loadFrameBezel: async () => null,
  };
});

vi.mock('../templateLoader', () => ({ getTheme: () => null }));

import { renderBatch } from '../templateEngine.js';

function slide(name, slots) {
  return {
    id: name,
    name,
    layers: [
      { type: 'background', color: '#111111' },
      ...slots.map((slot) => ({ type: 'device', frame: 'pixel9', slot })),
    ],
  };
}

function makeTemplate(slides) {
  return {
    id: 'batch-probe',
    store: 'play/phone',
    canvas: { width: 1080, height: 1920 },
    slides,
  };
}

describe('renderBatch', () => {
  it('paints each slide with its own screenshot (pack-wide slots 0..4)', async () => {
    h.framed.length = 0;
    const shots = ['shot-A', 'shot-B', 'shot-C', 'shot-D', 'shot-E'];
    const template = makeTemplate([
      slide('A', [0]),
      slide('B', [1]),
      slide('C', [2]),
      slide('D', [3]),
      slide('E', [4]),
    ]);

    const results = await renderBatch(shots, template, {}, {});

    expect(results).toHaveLength(5);
    expect(h.framed.map((c) => c.screenshotUrl)).toEqual(shots);
  });

  it('binds non-contiguous and multi-device slots to one chunk per slide', async () => {
    h.framed.length = 0;
    const shots = ['shot-A', 'shot-B', 'shot-C'];
    const template = makeTemplate([
      slide('Pair', [0, 1]),
      slide('Solo', [3]),
    ]);

    await renderBatch(shots, template, {}, {});

    expect(h.framed.map((c) => c.screenshotUrl)).toEqual(['shot-A', 'shot-B', 'shot-C']);
  });
});
