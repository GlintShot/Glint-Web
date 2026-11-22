import { describe, expect, it } from 'vitest';
import {
  framesForStore,
  getFrameSrc,
  isFrameAllowedForStore,
  resolveDeviceScale,
  resolveFrameForStore,
  scaleToMatchDisplayBox,
  getFrameMeta,
  MIN_DEVICE_COVERAGE,
} from '../frameMeta.js';

describe('frameMeta', () => {
  it('allows phone bezels for play/phone and always includes None', () => {
    const frames = framesForStore('play/phone');
    expect(frames.some((f) => f.id == null)).toBe(true);
    expect(frames.some((f) => f.id === 'pixel9')).toBe(true);
  });

  it('offers iPad bezels only for the App Store iPad slot', () => {
    const ids = framesForStore('ios/ipad').map((f) => f.id);
    expect(ids).toContain(null);
    expect(ids).toContain('ipad-pro-13');
    expect(ids).not.toContain('pixel9');
  });

  it('offers iPhone bezels for the App Store iPhone slot', () => {
    const ids = framesForStore('ios/iphone').map((f) => f.id);
    expect(ids).toContain('iphone16-pro-max');
    expect(ids).not.toContain('ipad-pro-13');
  });

  it('offers only None for a shelved form factor', () => {
    for (const shelved of ['play/tv', 'play/wear', 'play/chromebook', 'play/tablet-7', 'play/tablet-10']) {
      expect(framesForStore(shelved).map((f) => f.id)).toEqual([null]);
    }
  });

  it('validates and resolves frames for a store', () => {
    expect(isFrameAllowedForStore('pixel9', 'play/phone')).toBe(true);
    expect(isFrameAllowedForStore('pixel9', 'play/tv')).toBe(false);
    expect(resolveFrameForStore('pixel9', 'play/tv')).toBeNull();
    expect(resolveFrameForStore('bad', 'play/phone', 'pixel9')).toBe('pixel9');
  });

  it('builds public frame asset URLs', () => {
    expect(getFrameSrc('pixel9')).toMatch(/^\/frames\/pixel9\./);
  });

  it('computes device scale from coverage', () => {
    const scale = resolveDeviceScale('pixel9', 1080, 1920, MIN_DEVICE_COVERAGE);
    expect(scale).toBeGreaterThan(0);
    const tighter = resolveDeviceScale('pixel9', 1080, 1920, 0.9);
    expect(tighter).toBeGreaterThan(scale);
  });

  it('matches display box when swapping bezels so size stays stable', () => {
    const pixel = getFrameMeta('pixel9');
    const displayW = pixel.width * 0.5;
    const displayH = pixel.height * 0.5;
    const nextScale = scaleToMatchDisplayBox('iphone16-pro', displayW, displayH);
    expect(nextScale).toBeGreaterThan(0);
    const iphone = getFrameMeta('iphone16-pro');
    const nextW = iphone.width * nextScale;
    const nextH = iphone.height * nextScale;
    // Contained in previous box; at least one axis touches.
    expect(nextW).toBeLessThanOrEqual(displayW + 0.5);
    expect(nextH).toBeLessThanOrEqual(displayH + 0.5);
    expect(Math.min(displayW - nextW, displayH - nextH)).toBeLessThan(1);
  });
});
