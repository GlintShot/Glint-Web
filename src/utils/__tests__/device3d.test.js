import { describe, expect, it } from 'vitest';
import { Canvas, Group, LayoutManager, FixedLayout, Rect } from 'fabric';
import {
  phoneDimsForFrame,
  phoneLayoutForFrame,
  glbUrlForFrame,
  BAKE_MARGIN,
} from '../device3d/Device3DScene.js';
import { bakeDevice3D, computeLive3DPlacement, swapInLive3DImage } from '../device3d/bakeDevice3D.js';
import { getOrbitPreset } from '../device3d/orbitPresets.js';
import { FRAME_INSETS } from '../frameMeta.js';

const BODY_FRAMES = [
  'pixel9',
  'galaxy-s24',
  'iphone16-pro',
  'iphone16-pro-max',
  'iphone13-pro',
  'iphone13-pro-max',
  'ipad-pro-13',
];

function localBoxOf(obj) {
  return {
    left: obj.left || 0,
    top: obj.top || 0,
    width: obj.getScaledWidth?.() || obj.width || 1,
    height: obj.getScaledHeight?.() || obj.height || 1,
  };
}

/** Affine map from a child's group-local box to canvas space via its world quad. */
function mapLocal(obj, box, lx, ly) {
  const c = obj.getCoords();
  const u = (lx - box.left) / box.width;
  const v = (ly - box.top) / box.height;
  return {
    x: c[0].x + u * (c[1].x - c[0].x) + v * (c[3].x - c[0].x),
    y: c[0].y + u * (c[1].y - c[0].y) + v * (c[3].y - c[0].y),
  };
}

/** Mirrors addFramedScreenshot's Fabric group: frame bitmap + border, fixed layout. */
function makeFramedGroup(frameId = 'pixel9', pose = {}) {
  const meta = FRAME_INSETS[frameId];
  const targetScale = 0.5;
  const frameW = meta.width * targetScale;
  const frameH = meta.height * targetScale;
  const canvas = new Canvas(document.createElement('canvas'), { width: 1080, height: 1920 });
  const frameImg = new Rect({
    width: meta.width,
    height: meta.height,
    left: 0,
    top: 0,
    originX: 'left',
    originY: 'top',
    scaleX: targetScale,
    scaleY: targetScale,
    strokeWidth: 0,
  });
  const border = new Rect({
    width: frameW,
    height: frameH,
    left: 0,
    top: 0,
    originX: 'left',
    originY: 'top',
    strokeWidth: 0,
  });
  const group = new Group([frameImg, border], {
    left: 0,
    top: 0,
    originX: 'left',
    originY: 'top',
    layoutManager: new LayoutManager(new FixedLayout()),
    width: frameW,
    height: frameH,
    selectable: true,
    evented: true,
    glintRole: 'framed-screenshot',
    glintFrameId: frameId,
    glintBaseScale: targetScale,
    glintLayoutW: frameW,
    glintLayoutH: frameH,
    glintScreenshotUrl: 'data:image/png;base64,',
  });
  canvas.add(group);
  group.set({
    left: pose.left ?? 300,
    top: pose.top ?? 96,
    angle: pose.angle ?? 0,
    scaleX: pose.scale ?? 1,
    scaleY: pose.scale ?? 1,
  });
  group.setCoords();
  return { canvas, group, meta, frameImg };
}

function makeBakedImage(meta, bakeH = 1600) {
  const box = meta.body || { width: meta.width, height: meta.height };
  const bakeW = Math.round(bakeH * (box.width / box.height));
  return new Rect({
    width: bakeW,
    height: bakeH,
    originX: 'center',
    originY: 'center',
    strokeWidth: 0,
    selectable: false,
    evented: false,
  });
}

/** Where the body silhouette must land on screen, derived from the flat frame. */
function expectedBody(meta, frameImg) {
  const box = localBoxOf(frameImg);
  const body = meta.body;
  const fx = box.width / meta.width;
  const fy = box.height / meta.height;
  const bodyLocal = {
    left: box.left + body.left * fx,
    top: box.top + body.top * fy,
    width: body.width * fx,
    height: body.height * fy,
  };
  const center = mapLocal(frameImg, box, bodyLocal.left + bodyLocal.width / 2, bodyLocal.top + bodyLocal.height / 2);
  const pTL = mapLocal(frameImg, box, bodyLocal.left, bodyLocal.top);
  const pTR = mapLocal(frameImg, box, bodyLocal.left + bodyLocal.width, bodyLocal.top);
  return {
    center,
    worldW: Math.hypot(pTR.x - pTL.x, pTR.y - pTL.y),
    worldH: Math.hypot(
      mapLocal(frameImg, box, bodyLocal.left, bodyLocal.top + bodyLocal.height).x - pTL.x,
      mapLocal(frameImg, box, bodyLocal.left, bodyLocal.top + bodyLocal.height).y - pTL.y,
    ),
  };
}

describe('device3d layout matches the flat frames', () => {
  it('uses the measured body silhouette for proportions, not the frame canvas', () => {
    for (const id of BODY_FRAMES) {
      const meta = FRAME_INSETS[id];
      const L = phoneLayoutForFrame(id);
      expect(meta.body).toBeTruthy();
      expect(L.W / L.H).toBeCloseTo(meta.body.width / meta.body.height, 3);
    }
  });

  it('maps the real screen hole inside the body (insets + hole == body)', () => {
    for (const id of BODY_FRAMES) {
      const meta = FRAME_INSETS[id];
      const L = phoneLayoutForFrame(id);
      const holeW = meta.width - meta.left - meta.right;
      const holeH = meta.height - meta.top - meta.bottom;
      expect(L.screenW / L.screenH).toBeCloseTo(holeW / holeH, 3);
      expect(L.insetL + L.screenW + L.insetR).toBeCloseTo(L.W, 3);
      expect(L.insetT + L.screenH + L.insetB).toBeCloseTo(L.H, 3);
      expect(L.rxScreen).toBeGreaterThan(0);
    }
  });

  it('keeps the measured cutouts and side buttons', () => {
    const L = phoneLayoutForFrame('pixel9');
    expect(L.cutout?.type).toBe('punch');
    expect(L.cutout.w).toBeCloseTo((94 * 2) / FRAME_INSETS.pixel9.body.height, 3);
    expect(L.buttons).toHaveLength(2);
    expect(L.buttons.every((b) => b.x1 <= L.W / 2 + 1e-9)).toBe(true);

    const ip = phoneLayoutForFrame('iphone16-pro-max');
    expect(ip.cutout?.type).toBe('island');
    expect(ip.buttons).toHaveLength(4);

    const old = phoneLayoutForFrame('iphone13-pro-max');
    expect(old.cutout?.type).toBe('notch');
    expect(phoneLayoutForFrame('ipad-pro-13').cutout).toBeNull();
  });

  it('maps family finishes', () => {
    expect(phoneLayoutForFrame('iphone16-pro').family).toBe('iphone');
    expect(phoneLayoutForFrame('pixel9').family).toBe('android');
    expect(phoneLayoutForFrame('ipad-pro-13').family).toBe('tablet');
  });

  it('reserves glb urls per frame id', () => {
    expect(glbUrlForFrame('pixel9')).toBe('/frames/3d/pixel9.glb');
  });

  it('legacy phoneDims still works', () => {
    expect(phoneDimsForFrame('iphone16-pro').h).toBeGreaterThan(phoneDimsForFrame('iphone16-pro').w);
  });

  it('front-34 preset is a strong yaw', () => {
    expect(Math.abs(getOrbitPreset('front-34').yaw)).toBeGreaterThan(20);
  });

  it('bake returns null without DOM WebGL (node/jsdom)', async () => {
    const url = await bakeDevice3D({
      screenshotUrl: '',
      frameId: 'pixel9',
      presetId: 'front-34',
      width: 200,
      height: 400,
    });
    expect(url === null || (typeof url === 'string' && url.startsWith('data:image'))).toBe(true);
  });
});

describe('Live 3D swap keeps the frame where the selection is', () => {
  it('replaces the flat bitmap with the 3D image over the body box, not the top-left', () => {
    const { canvas, group, meta, frameImg } = makeFramedGroup('pixel9');
    const drag = group.getCoords().map((p) => ({ x: p.x, y: p.y }));
    const expected = expectedBody(meta, frameImg);
    const baked = makeBakedImage(meta);

    expect(swapInLive3DImage(group, baked, meta)).toBe(true);

    // Selection/group geometry is untouched.
    expect(group.getCoords().map((p) => ({ x: p.x, y: p.y }))).toEqual(drag);
    expect(group.glintDeviceMode).toBe('live3d');
    expect(group.glintBakeBox).toBeTruthy();
    expect(group.glintFrameBox).toBeTruthy();

    // Baked image centre lands on the flat body's centre in canvas space.
    const center = baked.getCenterPoint();
    expect(center.x).toBeCloseTo(expected.center.x, 1);
    expect(center.y).toBeCloseTo(expected.center.y, 1);
    // It is nowhere near the old buggy top-left position.
    expect(Math.abs(center.x - expected.center.x)).toBeLessThan(40);
    expect(Math.abs(center.y - expected.center.y)).toBeLessThan(40);

    // Image world box = body box expanded by BAKE_MARGIN, so the rendered body matches flat.
    const q = baked.getCoords();
    const worldW = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y);
    expect(worldW).toBeCloseTo(expected.worldW * (1 + 2 * BAKE_MARGIN), 1);
    expect(baked.scaleX).toBeCloseTo(baked.scaleY, 6);
    canvas.dispose();
  });

  it('keeps position on repeated orbit re-bakes', () => {
    const { canvas, group, meta, frameImg } = makeFramedGroup('pixel9');
    const expected = expectedBody(meta, frameImg);
    const drag = group.getCoords().map((p) => ({ x: p.x, y: p.y }));

    const first = makeBakedImage(meta, 1400);
    expect(swapInLive3DImage(group, first, meta)).toBe(true);
    const second = makeBakedImage(meta, 1600);
    expect(swapInLive3DImage(group, second, meta)).toBe(true);

    const center = second.getCenterPoint();
    expect(center.x).toBeCloseTo(expected.center.x, 1);
    expect(center.y).toBeCloseTo(expected.center.y, 1);
    expect(group.getCoords().map((p) => ({ x: p.x, y: p.y }))).toEqual(drag);
    expect(group.getObjects()).toHaveLength(2);
    expect(second.glintLive3D).toBe(true);
    canvas.dispose();
  });

  it('recovers legacy Live 3D groups saved without a bake box', () => {
    // Old projects stored glintDeviceMode=live3d but no placement boxes, and may
    // hold a misplaced 3D child. Mapping must come from the group's own pose.
    const meta = FRAME_INSETS.pixel9;
    const metaW = meta.width * 0.5;
    const metaH = meta.height * 0.5;
    const legacy = {
      glintRole: 'framed-screenshot',
      glintFrameId: 'pixel9',
      glintDeviceMode: 'live3d',
      glintBaseScale: 0.5,
      glintLayoutW: metaW,
      glintLayoutH: metaH,
      left: 300,
      top: 96,
      angle: 0,
      scaleX: 1,
      scaleY: 1,
      width: metaW,
      height: metaH,
      getObjects: () => [
        { type: 'Image', left: -1312, top: -1363, getScaledWidth: () => 810, getScaledHeight: () => 1307 },
      ],
    };
    const placement = computeLive3DPlacement(legacy, meta, 758, 1600);
    expect(placement).toBeTruthy();
    // Body centre = frame centre + (body centre - frame centre)*0.5.
    expect(placement.center.x).toBeCloseTo(300 + 405 + (814 - 810) * 0.5, 1);
    expect(placement.center.y).toBeCloseTo(96 + 784, 1);
    expect(placement.targetLocal.width).toBeCloseTo(1408 * 0.5 * (1 + 2 * BAKE_MARGIN), 1);
    // A flat group flagged live3d (e.g. after a frame swap) uses the same map.
    const { canvas, group, frameImg } = makeFramedGroup('pixel9');
    group.glintDeviceMode = 'live3d';
    const expected = expectedBody(meta, frameImg);
    const baked = makeBakedImage(meta);
    expect(swapInLive3DImage(group, baked, meta)).toBe(true);
    expect(baked.getCenterPoint().x).toBeCloseTo(expected.center.x, 0);
    expect(baked.getCenterPoint().y).toBeCloseTo(expected.center.y, 0);
    canvas.dispose();
  });

  it('preserves device rotation/scale and follows the rotated body box', () => {
    const { canvas, group, meta, frameImg } = makeFramedGroup('iphone16-pro-max', {
      left: 320,
      top: 140,
      angle: 8,
      scale: 1.1,
    });
    const expected = expectedBody(meta, frameImg);
    const boxBefore = {
      left: group.left,
      top: group.top,
      angle: group.angle,
      sx: group.scaleX,
      sy: group.scaleY,
    };
    const baked = makeBakedImage(meta);

    expect(swapInLive3DImage(group, baked, meta)).toBe(true);

    expect(group.left).toBeCloseTo(boxBefore.left, 6);
    expect(group.top).toBeCloseTo(boxBefore.top, 6);
    expect(group.angle).toBeCloseTo(8, 6);
    expect(group.scaleX).toBeCloseTo(1.1, 6);
    expect(group.scaleY).toBeCloseTo(1.1, 6);
    const center = baked.getCenterPoint();
    expect(center.x).toBeCloseTo(expected.center.x, 1);
    expect(center.y).toBeCloseTo(expected.center.y, 1);
    // Baked image is rotated with the device (world quad edge angle = group angle).
    const q = baked.getCoords();
    const worldAngle = (Math.atan2(q[1].y - q[0].y, q[1].x - q[0].x) * 180) / Math.PI;
    expect(worldAngle).toBeCloseTo(8, 1);
    canvas.dispose();
  });
});
