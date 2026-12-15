import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTemplate } from '../templateLoader.js';
import { resolveExtraFrameDesign } from '../templateEngine.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEMPLATES = join(ROOT, 'public/templates');

function templateFixture(...parts) {
  return JSON.parse(readFileSync(join(TEMPLATES, ...parts), 'utf8'));
}

describe('loadTemplate - family packs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps pack device geometry so overflow frames match the pack', async () => {
    const fixtures = {
      '/templates/blink/play.json': templateFixture('blink', 'play.json'),
      '/templates/blink/common.json': templateFixture('blink', 'common.json'),
    };
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true,
      json: async () => fixtures[url],
    })));

    const template = await loadTemplate('blink-play');
    // Merge bookkeeping goes away; device geometry stays for resolveExtraFrameDesign.
    expect(template.extends).toBeUndefined();
    expect(template.layout).toBeUndefined();
    expect(template.style).toBeUndefined();
    expect(template.device).toEqual({
      position: 'top',
      minCoverage: 0.5,
      frame: 'pixel9',
      widthFraction: 0.84,
    });

    // Frame 6+ (overflow) must keep the pack's device size and placement.
    const extra = resolveExtraFrameDesign(template);
    const device = extra.layers.find((l) => l.type === 'device');
    expect(device.frame).toBe('pixel9');
    expect(device.widthFraction).toBe(0.84);
    expect(device.position).toBe('top');
    expect(device.minCoverage).toBe(0.5);
  });
});
