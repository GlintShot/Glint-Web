/**
 * Device-accurate status bar SVG strips (one per device family + theme).
 *
 * - iOS / iPadOS icons mirror SF status-bar forms (4-bar cellular, Wi-Fi fan,
 *   rounded horizontal battery). Android uses Pixel / AOSP forms and Samsung One UI
 *   forms (4-bar cellular, Wi-Fi fan, vertical AOSP battery).
 * - Clock and date text are vector outlines (`status-bar-glyphs.mjs`), so the art
 *   is identical on every machine - no system-font fallback (SF Pro / Roboto are
 *   not installed for most users / headless export).
 * - Hardware cutouts (Dynamic Island, notch, punch-hole) are NOT drawn here: the
 *   flat frame PNG and the Live 3D shell draw them on top of the screen at the
 *   measured device position, so the strip stays clean in light theme and 3D.
 * - Layouts follow the real devices: Pixel + Samsung clocks on the left (Samsung
 *   used to center the clock under the punch-hole and lost it), iPhones split the
 *   ears around the cutout, iPadOS has time + date left and Wi-Fi / % / battery
 *   right without overlap.
 *
 * Run: node scripts/gen-status-bars.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { STATUS_BAR_GLYPHS as G } from './status-bar-glyphs.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'public/frames/status-bars');

// ── shared SVG helpers ──────────────────────────────────────────────────────
function rrPath(x, y, w, h, r = 0) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!rr) return `M${x},${y}h${w}v${h}h${-w}Z`;
  return `M${x + rr},${y}H${x + w - rr}A${rr},${rr},0,0,1,${x + w},${y + rr}V${y + h - rr}A${rr},${rr},0,0,1,${x + w - rr},${y + h}H${x + rr}A${rr},${rr},0,0,1,${x},${y + h - rr}V${y + rr}A${rr},${rr},0,0,1,${x + rr},${y}Z`;
}

/** Fit icon content box into a target rect; uniform scale, bottom aligned by default. */
function fitIcon(content, targetX, targetY, targetW, targetH, { cx, cy, cw, ch, align = 'bottom' }) {
  const s = Math.min(targetW / cw, targetH / ch);
  const dw = cw * s;
  const dh = ch * s;
  const tx = targetX + (targetW - dw) / 2;
  const ty = align === 'bottom' ? targetY + targetH - dh : targetY + (targetH - dh) / 2;
  const paths = Array.isArray(content)
    ? content.map((d) => `<path d="${d}"/>`).join('\n    ')
    : `<path d="${content}"/>`;
  return `<g transform="translate(${tx.toFixed(2)},${ty.toFixed(2)}) scale(${s.toFixed(5)}) translate(${-cx},${-cy})" fill="currentColor">\n    ${paths}\n  </g>`;
}

function text(glyphKey, x, baselineY, fg) {
  const g = G[glyphKey];
  return `<path d="${g.d}" transform="translate(${x} ${baselineY})" fill="${fg}"/>`;
}

// ── iOS / iPadOS ────────────────────────────────────────────────────────────
// 4-bar cellular: 84-wide bars, 48 gap, content 480×328 (x16..496, y104..432).
const IOS_CELL = [
  { x: 16, y: 320, h: 112 },
  { x: 148, y: 256, h: 176 },
  { x: 280, y: 176, h: 256 },
  { x: 412, y: 104, h: 328 },
].map((b) => rrPath(b.x, b.y, 84, b.h, 22));

const IOS_WIFI = [
  'M256,96c-83,0-166.1,35.8-224,93.7l37.3,39.6c24.3-24.3,52.5-43.3,83.9-56.6C185.8,159,220.3,152,256,152s70.2,7,102.7,20.7c31.4,13.3,59.7,32.3,83.9,56.6l37.3-39.6C422.1,131.8,339,96,256,96z',
  'M256,209c-57.2,0-109,23.1-146.6,60.4L149,309c28.7-28.4,66.6-44,107-44c40.4,0,78.3,15.6,107,44l39.6-39.6C365,232.1,313.2,209,256,209z',
  'M256,321c-25.9,0-48.9,12.3-63.6,31.4L256,416l63.6-63.6C304.9,333.3,281.9,321,256,321z',
];
const IOS_BAT_FRAME = 'M396,144H64c-26.4,0-48,21.6-48,48v128c0,26.4,21.6,48,48,48h332c26.4,0,48-21.6,48-48V192C444,165.6,422.4,144,396,144z M416,320c0,11-9,20-20,20H64c-11,0-20-9-20-20V192c0-11,9-20,20-20h332c11,0,20,9,20,20V320z';
const IOS_BAT_CAP = 'M464,204.6v102.8c16,0,32-27.7,32-51.4C496,232.3,480,204.6,464,204.6z';
const IOS_BAT_FILL = 'M384,192H76c-6.6,0-12,5.4-12,12v104c0,6.6,5.4,12,12,12h308c6.6,0,12-5.4,12-12V204C396,197.4,390.6,192,384,192z';

/** iPhone battery: solid outline + fill growing left→right (82%). */
function iosBatteryIcon(fg, x, y, w, h, pct = 0.82) {
  const s = Math.min(w / 480, h / 176);
  const dw = 480 * s;
  const dh = 176 * s;
  const tx = x + (w - dw) / 2;
  const ty = y + h - dh;
  const fillX = (76 * (1 - pct)).toFixed(2);
  return `<g transform="translate(${tx.toFixed(2)},${ty.toFixed(2)}) scale(${s.toFixed(5)}) translate(-16,-144)" fill="${fg}">
    <path d="${IOS_BAT_FRAME}"/>
    <path d="${IOS_BAT_CAP}"/>
    <path d="${IOS_BAT_FILL}" transform="translate(${fillX},0) scale(${pct.toFixed(3)},1)"/>
  </g>`;
}

function iosRightCluster(fg, rightMargin, iconY, iconH) {
  const batW = 25;
  const wifiW = 16;
  const cellW = 17;
  const gap = 5;
  const batX = rightMargin - batW;
  const wifiX = batX - gap - wifiW;
  const cellX = wifiX - gap - cellW;
  return `
  <g color="${fg}">
    ${fitIcon(IOS_CELL, cellX, iconY, cellW, iconH, { cx: 16, cy: 104, cw: 480, ch: 328 })}
    ${fitIcon(IOS_WIFI, wifiX, iconY, wifiW, iconH, { cx: 32, cy: 96, cw: 448, ch: 320 })}
  </g>
  ${iosBatteryIcon(fg, batX, iconY, batW, iconH, 0.82)}`;
}

// ── Android / One UI ────────────────────────────────────────────────────────
const MD_WIFI = 'M12.01 21.49L23.64 7c-.45-.34-4.93-4-11.64-4C5.28 3 .81 6.66.36 7l11.63 14.49.01.01.01-.01z';

/** Signal bars: 4 ascending rounded bars, flat baseline. Pixel = capsule caps, One UI = softer corners. */
function signalBars(fg, x, y, w, h, { heights, gapRatio, rxRatio }) {
  const gap = w * gapRatio;
  const barW = (w - gap * 3) / 4;
  return heights
    .map((ratio, i) => {
      const bh = h * ratio;
      const bx = x + i * (barW + gap);
      const by = y + h - bh;
      const rx = Math.min(barW * rxRatio, barW / 2);
      return `<rect x="${bx.toFixed(2)}" y="${by.toFixed(2)}" width="${barW.toFixed(2)}" height="${bh.toFixed(2)}" rx="${rx.toFixed(2)}" fill="${fg}"/>`;
    })
    .join('\n  ');
}

function pixelSignalBars(fg, x, y, w, h) {
  return signalBars(fg, x, y, w, h, {
    heights: [0.38, 0.55, 0.72, 0.92],
    gapRatio: 0.12,
    rxRatio: 0.5,
  });
}

function samsungSignalBars(fg, x, y, w, h) {
  return signalBars(fg, x, y, w, h, {
    heights: [0.36, 0.54, 0.74, 0.94],
    gapRatio: 0.15,
    rxRatio: 0.4,
  });
}

// AOSP status-bar battery (12×20 viewBox); fill rises from the bottom.
const AOSP_BAT_FRAME = 'M3.5,2 v0 H1.33 C0.6,2 0,2.6 0,3.33 V13v5.67 C0,19.4 0.6,20 1.33,20 h9.33 C11.4,20 12,19.4 12,18.67 V13V3.33 C12,2.6 11.4,2 10.67,2 H8.5 V0 H3.5 z M2,18v-7V4h8v9v5H2L2,18z';
const AOSP_BAT_FILL = 'M2,18 v-14 h8 v14 z';

function aospBatteryIcon(fg, x, y, w, h, pct = 0.78) {
  const s = Math.min(w / 12, h / 20);
  const tx = x + (w - 12 * s) / 2;
  const ty = y + h - 20 * s;
  return `<g transform="translate(${tx.toFixed(2)},${ty.toFixed(2)}) scale(${s.toFixed(5)})" fill="${fg}">
    <path d="${AOSP_BAT_FRAME}"/>
    <path d="${AOSP_BAT_FILL}" transform="translate(0 ${(18 * (1 - pct)).toFixed(2)}) scale(1 ${pct})"/>
  </g>`;
}

function pixelRightCluster(fg, rightMargin, iconY, iconH) {
  const batW = 22;
  const wifiW = 17;
  const cellW = 17;
  const gap = 4;
  const batX = rightMargin - batW;
  const wifiX = batX - gap - wifiW;
  const cellX = wifiX - gap - cellW;
  return `
  ${pixelSignalBars(fg, cellX, iconY, cellW, iconH)}
  <g color="${fg}">
    ${fitIcon(MD_WIFI, wifiX, iconY, wifiW, iconH, { cx: 0.36, cy: 3, cw: 23.28, ch: 18.49 })}
  </g>
  ${aospBatteryIcon(fg, batX, iconY, batW, iconH, 0.78)}`;
}

function samsungRightCluster(fg, rightMargin, iconY, iconH) {
  const batW = 22;
  const wifiW = 17;
  const cellW = 17;
  const gap = 4;
  const batX = rightMargin - batW;
  const wifiX = batX - gap - wifiW;
  const cellX = wifiX - gap - cellW;
  return `
  ${samsungSignalBars(fg, cellX, iconY, cellW, iconH)}
  <g color="${fg}">
    ${fitIcon(MD_WIFI, wifiX, iconY, wifiW, iconH, { cx: 0.36, cy: 3, cw: 23.28, ch: 18.49 })}
  </g>
  ${aospBatteryIcon(fg, batX, iconY, batW, iconH, 0.78)}`;
}

// ── profiles ────────────────────────────────────────────────────────────────
function wrap(vbW, vbH, bg, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" fill="none">
  <rect width="${vbW}" height="${vbH}" fill="${bg}"/>
  ${body}
</svg>
`;
}

function iosIsland(theme) {
  const dark = theme === 'dark';
  const fg = dark ? '#FFFFFF' : '#000000';
  const bg = dark ? '#000000' : '#FFFFFF';
  const W = 393;
  const H = 59;
  return wrap(W, H, bg, `
  ${text('iosTime', 27, 38.2, fg)}
  ${iosRightCluster(fg, W - 16, 24, 13)}`);
}

function iosNotch(theme) {
  const dark = theme === 'dark';
  const fg = dark ? '#FFFFFF' : '#000000';
  const bg = dark ? '#000000' : '#FFFFFF';
  const W = 390;
  const H = 47;
  return wrap(W, H, bg, `
  ${text('iosNotchTime', 24, 31.8, fg)}
  ${iosRightCluster(fg, W - 16, 19, 12)}`);
}

function ipados(theme) {
  const dark = theme === 'dark';
  const fg = dark ? '#FFFFFF' : '#000000';
  const bg = dark ? '#000000' : '#FFFFFF';
  const W = 1024;
  const H = 24;
  const iconY = 6;
  const iconH = 12;
  const batW = 26;
  const batX = W - 16 - batW;
  const pctX = batX - 8 - G.ipadPct.w;
  const wifiW = 15;
  const wifiX = pctX - 8 - wifiW;
  return wrap(W, H, bg, `
  ${text('ipadTime', 16, 16.7, fg)}
  ${text('ipadDate', 16 + G.ipadTime.w + 8, 16.7, fg)}
  ${text('ipadPct', pctX, 16.7, fg)}
  <g color="${fg}">
    ${fitIcon(IOS_WIFI, wifiX, iconY, wifiW, iconH, { cx: 32, cy: 96, cw: 448, ch: 320 })}
  </g>
  ${iosBatteryIcon(fg, batX, iconY, batW, iconH, 1)}`);
}

function androidPixel(theme) {
  const dark = theme === 'dark';
  const fg = dark ? '#FFFFFF' : '#1C1B1F';
  const bg = dark ? '#000000' : '#FFFFFF';
  const W = 412;
  const H = 36;
  // Pixel 9's 57pt screen corners clip status-bar content closer than 24dp:
  // keep the clock and icons inside the rounded corners.
  const inset = 24;
  return wrap(W, H, bg, `
  ${text('pixelTime', inset, 23.5, fg)}
  ${pixelRightCluster(fg, W - inset, 12, 14)}`);
}

function androidSamsung(theme) {
  const dark = theme === 'dark';
  const fg = dark ? '#FFFFFF' : '#000000';
  const bg = dark ? '#000000' : '#FFFFFF';
  const W = 412;
  const H = 36;
  const inset = 16;
  return wrap(W, H, bg, `
  ${text('samsungTime', inset, 23.5, fg)}
  ${samsungRightCluster(fg, W - inset, 12, 14)}`);
}

const profiles = {
  'ios-island': iosIsland,
  'ios-notch': iosNotch,
  ipados,
  'android-pixel': androidPixel,
  'android-samsung': androidSamsung,
};

fs.mkdirSync(outDir, { recursive: true });
for (const [name, fn] of Object.entries(profiles)) {
  for (const theme of ['dark', 'light']) {
    const file = path.join(outDir, `${name}-${theme}.svg`);
    fs.writeFileSync(file, fn(theme));
    console.log('wrote', path.relative(root, file));
  }
}
