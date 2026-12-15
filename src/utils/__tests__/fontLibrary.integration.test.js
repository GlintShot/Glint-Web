/**
 * Google Fonts catalog checks. The bundled-catalog tests always run; the two live
 * network checks are opt-in so `npm test` stays deterministic offline:
 *
 *   GLINT_LIVE_NETWORK=1 npx vitest run src/utils/__tests__/fontLibrary.integration.test.js
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseGoogleMetadata,
  searchGoogleFonts,
} from '../fontLibrary.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const CATALOG_PATH = join(ROOT, 'public/fonts/google-fonts-catalog.json');
const METADATA_URL = 'https://fonts.google.com/metadata/fonts';
const CSS_URL = (family) =>
  `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@400;700&display=swap`;
/** Live Google Fonts requests only run when explicitly requested. */
const LIVE_NETWORK = process.env.GLINT_LIVE_NETWORK === '1';

describe('fontLibrary (live Google Fonts)', () => {
  it('bundled catalog lists 1000+ google font families', () => {
    const list = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));
    expect(list.length).toBeGreaterThan(1000);
    expect(list.some((f) => f.name === 'Roboto')).toBe(true);
    expect(list.some((f) => f.name === 'Space Grotesk')).toBe(true);
  });

  it.skipIf(!LIVE_NETWORK)('fetches and parses the metadata catalog', async () => {
    const res = await fetch(METADATA_URL);
    expect(res.ok).toBe(true);
    const list = parseGoogleMetadata(await res.text());
    expect(list.length).toBeGreaterThan(1000);
    expect(list.some((f) => f.name === 'Roboto')).toBe(true);
  });

  it('search finds partial names in bundled catalog', () => {
    const list = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));
    const hits = searchGoogleFonts(list, 'playfair');
    expect(hits.some((f) => f.name === 'Playfair Display')).toBe(true);
  });

  it.skipIf(!LIVE_NETWORK)('loads CSS for a google font family', async () => {
    const res = await fetch(CSS_URL('Roboto'));
    expect(res.ok).toBe(true);
    const css = await res.text();
    expect(css).toMatch(/Roboto/i);
    expect(css).toMatch(/url\(/);
  });
});
