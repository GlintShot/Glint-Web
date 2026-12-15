/**
 * Screen bitmap pipeline shared by flat bezel frames and Live 3D bakes.
 *
 * Produces the exact screen content: white fill + screenshot fitted below the
 * optional device-matched status bar, clipped to the screen corner radius.
 * Live 3D renders the same bitmap as its screen texture, so status bar / theme /
 * fit mode / custom offsets look identical in Flat and Live 3D.
 */
import {
  coverFitRect,
  containFitRect,
  paintStatusBar,
  screenContentRect,
} from './statusBar';

function pathRoundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rr);
  } else {
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}

function loadScreenshot(url, { crossOrigin = 'anonymous' } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Screenshot failed to load: ${String(url).slice(0, 120)}`));
    img.src = url;
  });
}

/**
 * Cover/contain/custom-fit a screenshot into a screen-sized canvas, with the
 * optional device status bar on top. `rx` rounds the bitmap corners (flat
 * frames); pass 0 for Live 3D, where the WebGL shader masks the corners.
 *
 * @param {string} screenshotUrl
 * @param {number} screenW
 * @param {number} screenH
 * @param {number} [rx]
 * @param {object} [chrome] - merged screenshot style (status bar / fit / radius)
 * @param {string|null} [frameId] - device frame id → status-bar profile
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function buildScreenCanvas(
  screenshotUrl,
  screenW,
  screenH,
  rx = 0,
  chrome = {},
  frameId = null,
) {
  const w = Math.max(1, Math.round(screenW));
  const h = Math.max(1, Math.round(screenH));
  const r = Math.max(0, Math.min(rx || 0, w / 2, h / 2));
  const content = screenContentRect(w, h, chrome, frameId);
  const fitMode = chrome.fitMode || 'contain';

  const src = await loadScreenshot(screenshotUrl);
  const iw = Math.max(1, src?.naturalWidth || src?.width || 1);
  const ih = Math.max(1, src?.naturalHeight || src?.height || 1);

  let fit;
  if (fitMode === 'contain') {
    fit = containFitRect(iw, ih, content.w, content.h, content.x, content.y);
  } else if (fitMode === 'custom') {
    const cover = Math.max(content.w / iw, content.h / ih);
    const dw = iw * cover;
    const dh = ih * cover;
    const offX = (chrome.fitOffsetX ?? 0) * (dw - content.w) * 0.5;
    const offY = (chrome.fitOffsetY ?? 0) * (dh - content.h) * 0.5;
    fit = {
      dx: content.x + (content.w - dw) / 2 + offX,
      dy: content.y + (content.h - dh) / 2 + offY,
      dw,
      dh,
    };
  } else {
    fit = coverFitRect(iw, ih, content.w, content.h, content.x, content.y);
  }

  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Default device fill - white everywhere the shot doesn't cover.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  pathRoundRect(ctx, 0, 0, w, h, r);
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  // Clip to content rect so cover-crop never paints into the status-bar band.
  ctx.beginPath();
  ctx.rect(content.x, content.y, content.w, content.h);
  ctx.clip();
  ctx.drawImage(src, fit.dx, fit.dy, fit.dw, fit.dh);
  ctx.restore();

  if (chrome.statusBarEnabled) {
    ctx.save();
    pathRoundRect(ctx, 0, 0, w, h, r);
    ctx.clip();
    await paintStatusBar(ctx, w, chrome.statusBarTheme || 'dark', frameId, h);
    ctx.restore();
  }

  // Soft outer mask so corners stay transparent outside the round rect (for bare frames).
  if (r > 0) {
    ctx.globalCompositeOperation = 'destination-in';
    pathRoundRect(ctx, 0, 0, w, h, r);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }

  return off;
}
