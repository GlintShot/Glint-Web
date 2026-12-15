import { Device3DScene, phoneLayoutForFrame, webglAvailable, glbUrlForFrame, BAKE_MARGIN } from './Device3DScene.js';
import { getOrbitPreset } from './orbitPresets.js';
import { DEFAULT_SCREENSHOT_STYLE, getFrameMeta } from '../frameMeta.js';
import { buildScreenCanvas } from '../screenBitmap.js';

/**
 * Bake a Live 3D device view to a PNG data URL for Fabric export / swap-in.
 * The canvas frames the device silhouette tightly (body box + BAKE_MARGIN);
 * applyLive3DBakeToDevice maps that box over the flat bezel's body box.
 * @param {{ screenshotUrl: string, frameId?: string, yaw?: number, pitch?: number, roll?: number, presetId?: string, width?: number, height?: number, fitMode?: string, bakedScreen?: boolean }} opts
 * @returns {Promise<string|null>}
 */
export async function bakeDevice3D(opts = {}) {
  if (typeof document === 'undefined' || !webglAvailable()) return null;
  const preset = opts.presetId ? getOrbitPreset(opts.presetId) : null;
  const yaw = opts.yaw ?? preset?.yaw ?? 0;
  const pitch = opts.pitch ?? preset?.pitch ?? 0;
  const roll = opts.roll ?? preset?.roll ?? 0;
  const frameId = opts.frameId || 'pixel9';
  const layout = phoneLayoutForFrame(frameId);
  // Canvas aspect = device silhouette aspect; the mesh is fitted with BAKE_MARGIN.
  const height = Math.max(900, Math.round(opts.height || 1600));
  const width = Math.max(320, Math.round(opts.width || height * (layout.W / layout.H)));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let scene;
  try {
    // ponytail: GLB path reserved — drop files at public/frames/3d/{frameId}.glb when ready;
    // loader hooks via glbUrlForFrame(); procedural mesh is the production path today.
    void glbUrlForFrame(frameId);
    scene = new Device3DScene(canvas, { frameId, fitMode: opts.fitMode || 'contain' });
    scene.setOrbit({ yaw, pitch, roll });
    if (opts.screenshotUrl) {
      await scene.setScreenshot(opts.screenshotUrl, {
        fitMode: opts.fitMode || 'contain',
        bakedScreen: !!opts.bakedScreen,
      });
    }
    return scene.toDataURL('image/png');
  } catch (err) {
    console.warn('Glint: bakeDevice3D failed', err);
    return null;
  } finally {
    scene?.dispose?.();
  }
}

export async function bakeLiveDevicesOnCanvas(fabricCanvas) {
  if (!fabricCanvas?.getObjects) return { baked: 0 };
  const devices = fabricCanvas.getObjects().filter((o) => o.glintDeviceMode === 'live3d');
  let baked = 0;
  for (const device of devices) {
    const ok = await applyLive3DBakeToDevice(device);
    if (ok) baked += 1;
  }
  fabricCanvas.requestRenderAll?.();
  return { baked };
}

/** The image child of a framed-device group (flat frame bitmap or baked 3D view). */
function findDeviceImage(device) {
  const kids = device.getObjects?.() || device._objects || [];
  return kids.find((k) => k.type === 'Image' || k.type === 'image') || kids[0] || null;
}

function localFrameFallback(device, meta) {
  // Fabric keeps group children centered on the group's local origin.
  const baseScale = device.glintBaseScale || 0.55;
  const frameW = meta.width * baseScale;
  const frameH = meta.height * baseScale;
  return { left: -frameW / 2, top: -frameH / 2, width: frameW, height: frameH };
}

/** Geometric centre + pose of a device group (children coords are centred on it). */
function groupGeoCenter(group) {
  const sx = Math.abs(group.scaleX || 1);
  const sy = Math.abs(group.scaleY || 1);
  const w = (group.glintLayoutW ?? group.width ?? 0) * sx;
  const h = (group.glintLayoutH ?? group.height ?? 0) * sy;
  const rad = ((group.angle || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const left = group.left || 0;
  const top = group.top || 0;
  return {
    x: left + (w / 2) * cos - (h / 2) * sin,
    y: top + (w / 2) * sin + (h / 2) * cos,
    scale: sx,
    angle: rad,
  };
}

/**
 * Compute where a baked Live 3D image belongs inside a framed-device group.
 *
 * Fabric's Group.enterGroup() re-expresses a newly added child from canvas
 * space into group space (inverse group transform). The image must therefore
 * be given canvas-space geometry; expressing it in group-local coordinates
 * transforms it twice and throws the frame to the top-left of the artboard
 * while the group's selection box stays put.
 *
 * Pure geometry (no WebGL) so the placement can be unit-tested.
 * @returns {null | { current: object, localBox: object, frameBox: object, targetLocal: object, center: {x:number,y:number}, angle: number, scale: number }}
 */
export function computeLive3DPlacement(device, meta, imgWidth, imgHeight) {
  if (!device || !meta?.width || !meta?.height) return null;
  const current = findDeviceImage(device);
  if (!current) return null;
  // A baked group remembers its own group-local box; a flat group's image is the frame box.
  const isBaked = device.glintDeviceMode === 'live3d' && !!device.glintBakeBox;
  // Projects saved before the placement fix carry no bake box and may hold a
  // mis-placed 3D child. Rebuild the map from the group's own pose instead.
  const legacyBaked = device.glintDeviceMode === 'live3d' && !device.glintBakeBox;

  let localBox;
  let frameBox;
  let mapLocal;
  if (legacyBaked) {
    frameBox = localFrameFallback(device, meta);
    localBox = frameBox;
    const gc = groupGeoCenter(device);
    const cos = Math.cos(gc.angle);
    const sin = Math.sin(gc.angle);
    mapLocal = (lx, ly) => ({
      x: gc.x + gc.scale * (lx * cos - ly * sin),
      y: gc.y + gc.scale * (lx * sin + ly * cos),
    });
  } else {
    if (isBaked) {
      localBox = device.glintBakeBox;
    } else {
      const sw = current.getScaledWidth?.() || current.width || 1;
      const sh = current.getScaledHeight?.() || current.height || 1;
      localBox = { left: current.left || 0, top: current.top || 0, width: sw, height: sh };
    }
    // Flat: the frame bitmap's actual group-local box. Baked: the box saved when
    // the flat bitmap was swapped out (so the body box never drifts).
    frameBox = isBaked
      ? (device.glintFrameBox || localFrameFallback(device, meta))
      : localBox;
    if (!frameBox) return null;
    // World quad (TL, TR, BR, BL) of the current content; affine map local -> canvas.
    const c = current.getCoords?.();
    if (!c || c.length < 4) return null;
    const c0 = c[0];
    const c1 = c[1];
    const c3 = c[3];
    mapLocal = (lx, ly) => {
      const u = (lx - localBox.left) / Math.max(1e-6, localBox.width);
      const v = (ly - localBox.top) / Math.max(1e-6, localBox.height);
      return {
        x: c0.x + u * (c1.x - c0.x) + v * (c3.x - c0.x),
        y: c0.y + u * (c1.y - c0.y) + v * (c3.y - c0.y),
      };
    };
  }

  // Body silhouette box (frame px -> group-local px) and the bake footprint around it.
  const metaBody = meta.body || { left: 0, top: 0, width: meta.width, height: meta.height };
  const fx = frameBox.width / meta.width;
  const fy = frameBox.height / meta.height;
  const bodyLocal = {
    left: frameBox.left + metaBody.left * fx,
    top: frameBox.top + metaBody.top * fy,
    width: metaBody.width * fx,
    height: metaBody.height * fy,
  };
  const m = BAKE_MARGIN;
  const targetLocal = {
    left: bodyLocal.left - bodyLocal.width * m,
    top: bodyLocal.top - bodyLocal.height * m,
    width: bodyLocal.width * (1 + 2 * m),
    height: bodyLocal.height * (1 + 2 * m),
  };

  const pTL = mapLocal(targetLocal.left, targetLocal.top);
  const pTR = mapLocal(targetLocal.left + targetLocal.width, targetLocal.top);
  const pBL = mapLocal(targetLocal.left, targetLocal.top + targetLocal.height);
  const center = mapLocal(
    targetLocal.left + targetLocal.width / 2,
    targetLocal.top + targetLocal.height / 2,
  );
  const worldW = Math.hypot(pTR.x - pTL.x, pTR.y - pTL.y);
  const worldH = Math.hypot(pBL.x - pTL.x, pBL.y - pTL.y);
  const angle = (Math.atan2(pTR.y - pTL.y, pTR.x - pTL.x) * 180) / Math.PI;
  const scale = Math.min(worldW / Math.max(1, imgWidth), worldH / Math.max(1, imgHeight));
  return { current, localBox, frameBox, targetLocal, center, angle, scale, worldW, worldH };
}

/**
 * Swap a baked 3D image into the device group in canvas space (keeps the group
 * box, angle, scale and selection exactly where they were).
 * @returns {boolean}
 */
export function swapInLive3DImage(device, img, meta = null) {
  if (!device || !img) return false;
  const frameMeta = meta || getFrameMeta(device.glintFrameId || 'pixel9');
  const placement = computeLive3DPlacement(device, frameMeta, img.width, img.height);
  if (!placement) return false;
  img.set({
    originX: 'center',
    originY: 'center',
    left: placement.center.x,
    top: placement.center.y,
    angle: placement.angle,
    scaleX: placement.scale,
    scaleY: placement.scale,
    selectable: false,
    evented: false,
    hasControls: false,
    hasBorders: false,
  });
  if (typeof device.remove === 'function') device.remove(placement.current);
  if (typeof device.insertAt === 'function') device.insertAt(0, img);
  else if (typeof device.add === 'function') device.add(img);

  img.glintLive3D = true;
  device.glintDeviceMode = 'live3d';
  device.set({
    glintDeviceMode: 'live3d',
    glintFrameBox: placement.frameBox,
    glintBakeBox: placement.targetLocal,
  });
  device.setCoords?.();
  device.canvas?.requestRenderAll?.();
  return true;
}

/** Bake and swap visuals on one framed-screenshot group. */
export async function applyLive3DBakeToDevice(device) {
  if (!device || device.glintRole !== 'framed-screenshot') return false;
  const { FabricImage } = await import('fabric');
  const frameId = device.glintFrameId || 'pixel9';
  const meta = getFrameMeta(frameId);
  const layout = phoneLayoutForFrame(frameId);
  const orbit = device.glintOrbit || { yaw: 0, pitch: 0, roll: 0 };
  const layoutH = device.glintLayoutH || device.height || 800;
  const bakeH = Math.min(2600, Math.max(1400, Math.round(layoutH * 2.2)));
  const bakeW = Math.round(bakeH * (layout.W / layout.H));
  const chrome = { ...DEFAULT_SCREENSHOT_STYLE, ...(device.glintChrome || {}) };
  const shot = device.glintScreenshotUrl;

  // Bake the same screen bitmap as flat frames (device status bar, fit mode,
  // custom offsets, white pad) and hand it to the 3D scene as its screen texture.
  // Flat frame PNGs / 3D shells draw the hardware cutout on top, so the strip
  // itself carries no island/notch. Corners are masked by the 3D shader (rx=0).
  let screenUrl = shot;
  let bakedScreen = false;
  if (shot) {
    try {
      const screenW = meta.width - meta.left - meta.right;
      const screenH = meta.height - meta.top - meta.bottom;
      const texH = Math.min(2200, screenH);
      const texW = Math.max(1, Math.round(texH * (screenW / Math.max(1, screenH))));
      const canvas = await buildScreenCanvas(shot, texW, texH, 0, chrome, frameId);
      screenUrl = canvas.toDataURL('image/png');
      bakedScreen = true;
    } catch (err) {
      console.warn('Glint: 3D screen bake failed, using raw screenshot', err);
    }
  }

  const url = await bakeDevice3D({
    screenshotUrl: screenUrl,
    frameId,
    yaw: orbit.yaw,
    pitch: orbit.pitch,
    roll: orbit.roll,
    width: bakeW,
    height: bakeH,
    fitMode: 'contain',
    bakedScreen,
  });
  if (!url) return false;
  try {
    const img = await FabricImage.fromURL(url, { crossOrigin: 'anonymous' });
    if (!img) return false;
    device.glintBakedUrl = url;
    return swapInLive3DImage(device, img, meta);
  } catch (err) {
    console.warn('Glint: failed to apply bake to device', err);
    return false;
  }
}

export function setDeviceLiveMode(device, enabled, orbit = null) {
  if (!device) return false;
  if (enabled) {
    device.glintDeviceMode = 'live3d';
    device.glintOrbit = orbit || device.glintOrbit || { yaw: -42, pitch: -12, roll: 0 };
  } else {
    device.glintDeviceMode = 'flat';
    device.glintBakedUrl = null;
  }
  return true;
}
