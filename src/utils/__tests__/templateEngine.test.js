import { describe, expect, it } from 'vitest';
import {
  SLIDE_GAP,
  getScreenshotSlotCount,
  getTemplateCanvasSize,
  getTemplateSlides,
  resolveExtraFrameDesign,
  resolveFrameDesign,
} from '../templateEngine.js';

/** Minimal template shaped like a real pack (play.json / ios.json / tablet.json). */
function makeTemplate(overrides = {}) {
  return {
    id: 'test-pack',
    store: 'play/phone',
    canvas: { width: 1080, height: 1920 },
    layers: [
      { type: 'background', color: '#101828' },
      { type: 'device', slot: 0, frame: 'pixel9' },
    ],
    palette: [{ id: 'background', color: '#101828' }],
    ...overrides,
  };
}

describe('getTemplateSlides', () => {
  it('returns [] for a missing template', () => {
    expect(getTemplateSlides(null)).toEqual([]);
    expect(getTemplateSlides(undefined)).toEqual([]);
  });

  it('expands an authored single-design pack into five slides', () => {
    const slides = getTemplateSlides(makeTemplate());
    expect(slides).toHaveLength(5);
  });

  it('gives every slide an id, a name and a layers array', () => {
    const slides = getTemplateSlides(makeTemplate());
    for (const slide of slides) {
      expect(typeof slide.id).toBe('string');
      expect(slide.id.length).toBeGreaterThan(0);
      expect(typeof slide.name).toBe('string');
      expect(Array.isArray(slide.layers)).toBe(true);
    }
    const ids = slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('leaves every slide with something to hold a screenshot', () => {
    const slides = getTemplateSlides(makeTemplate());
    for (const slide of slides) {
      const carriers = slide.layers.filter(
        (l) => l.type === 'device' || l.type === 'screenshot',
      );
      expect(carriers.length).toBeGreaterThan(0);
    }
  });

  it('uses authored slides verbatim when the pack defines them', () => {
    const template = makeTemplate({
      slides: [
        { id: 'one', name: 'First', layers: [{ type: 'device', slot: 0 }] },
        { id: 'two', name: 'Second', layers: [{ type: 'device', slot: 0 }] },
      ],
    });
    const slides = getTemplateSlides(template);
    expect(slides).toHaveLength(2);
    expect(slides.map((s) => s.id)).toEqual(['one', 'two']);
    expect(slides.map((s) => s.name)).toEqual(['First', 'Second']);
  });
});

describe('resolveFrameDesign', () => {
  it('rejects a missing template or a negative/missing index', () => {
    expect(resolveFrameDesign(null, 0)).toBeNull();
    expect(resolveFrameDesign(makeTemplate(), null)).toBeNull();
    expect(resolveFrameDesign(makeTemplate(), -1)).toBeNull();
  });

  it('resolves an in-range frame from the pack', () => {
    const template = makeTemplate();
    for (let i = 0; i < getTemplateSlides(template).length; i += 1) {
      const design = resolveFrameDesign(template, i);
      expect(design).toBeTruthy();
      expect(Array.isArray(design.layers)).toBe(true);
      expect(design.layers.length).toBeGreaterThan(0);
    }
  });

  it('falls back to the extra design past the last authored frame', () => {
    const template = makeTemplate();
    const count = getTemplateSlides(template).length;
    const overflow = resolveFrameDesign(template, count);
    expect(overflow).toBeTruthy();
    expect(overflow.id).toBe(`${template.id}-extra`);
    expect(overflow.name).toBe('Extra');
  });
});

describe('resolveExtraFrameDesign', () => {
  it('returns null without a template', () => {
    expect(resolveExtraFrameDesign(null)).toBeNull();
  });

  it('synthesises background + device when the pack authors no extraSlide', () => {
    const design = resolveExtraFrameDesign(makeTemplate());
    const types = design.layers.map((l) => l.type);
    expect(types).toContain('background');
    expect(types.some((t) => t === 'device' || t === 'screenshot')).toBe(true);
    expect(design.layers.find((l) => l.type === 'background').color).toBe('#101828');
  });

  it('prefers an authored extraSlide', () => {
    const template = makeTemplate({
      extraSlide: {
        id: 'custom-extra',
        name: 'Closing',
        layers: [{ type: 'device', slot: 0 }],
      },
    });
    const design = resolveExtraFrameDesign(template);
    expect(design.id).toBe('custom-extra');
    expect(design.name).toBe('Closing');
  });

  it('carries the pack device geometry onto the overflow device layer', () => {
    const template = makeTemplate({
      device: { frame: 'iphone16-pro', widthFraction: 0.62, minCoverage: 0.8 },
    });
    const device = resolveExtraFrameDesign(template).layers.find((l) => l.type === 'device');
    expect(device.frame).toBe('iphone16-pro');
    expect(device.widthFraction).toBe(0.62);
    expect(device.minCoverage).toBe(0.8);
  });
});

describe('getScreenshotSlotCount', () => {
  it('counts at least one slot per slide', () => {
    const template = makeTemplate();
    const slides = getTemplateSlides(template);
    expect(getScreenshotSlotCount(template)).toBeGreaterThanOrEqual(slides.length);
  });

  it('counts one slot per single-device slide', () => {
    const template = makeTemplate({
      slides: [
        { id: 'a', layers: [{ type: 'device', slot: 0 }] },
        { id: 'b', layers: [{ type: 'device', slot: 0 }] },
        { id: 'c', layers: [{ type: 'device', slot: 0 }] },
      ],
    });
    expect(getScreenshotSlotCount(template)).toBe(3);
  });

  it('still expands a template with no layers into the default slide set', () => {
    const empty = { layers: [] };

    // No authored layers/slides => the engine falls back to its 5-slide expansion.
    const slides = getTemplateSlides(empty);
    const slots = getScreenshotSlotCount(empty);

    expect(slides).toHaveLength(5);
    expect(slots).toBeGreaterThanOrEqual(slides.length);
    expect(slots % slides.length).toBe(0);
  });

  it('counts one slot per slide for the default expansion', () => {
    expect(getScreenshotSlotCount(makeTemplate())).toBe(5);
  });

  it('counts multiple devices on one slide as separate slots', () => {
    const multi = makeTemplate({
      slides: [
        {
          id: 'pair',
          layers: [
            { type: 'device', slot: 0 },
            { type: 'device', slot: 1 },
          ],
        },
        { id: 'single', layers: [{ type: 'device', slot: 2 }] },
      ],
    });
    expect(getScreenshotSlotCount(multi)).toBe(3);
  });
});

describe('getTemplateCanvasSize', () => {
  it('lays slides out horizontally with one gap between each', () => {
    const template = makeTemplate();
    const size = getTemplateCanvasSize(template);
    const n = size.slideCount;

    expect(size.width).toBe(n * 1080 + (n - 1) * SLIDE_GAP);
    expect(size.height).toBe(1920 + size.labelHeight);
    expect(size.slideWidth).toBe(1080);
    expect(size.slideHeight).toBe(1920);
  });

  it('applies default slide dimensions when the canvas size is missing', () => {
    const template = {};
    const size = getTemplateCanvasSize(template);
    const n = getTemplateSlides(template).length;

    expect(size.slideWidth).toBeGreaterThan(0);
    expect(size.slideHeight).toBeGreaterThan(0);
    expect(size.slideCount).toBe(n);
    expect(size.width).toBe(n * size.slideWidth + (n - 1) * SLIDE_GAP);
    expect(size.height).toBe(size.slideHeight + size.labelHeight);
  });
});
