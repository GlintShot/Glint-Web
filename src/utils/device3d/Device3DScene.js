/**
 * Procedural Live 3D device renderer (WebGL, no Three.js required).
 *
 * Geometry is measured from the flat frame PNGs in `public/frames/*`:
 * - `FRAME_INSETS[id].body` = opaque silhouette (frame px) for proportions.
 * - `FRAME_INSETS[id]` insets / rx = the real screen hole + corner radius.
 * - DEVICE_DETAILS below = cutout (island / notch / punch hole) and side
 *   buttons measured from the same PNG alpha, so swapping Flat ↔ Live 3D
 *   keeps the device in exactly the same place and at the same size.
 *
 * The bake canvas covers the body box expanded by BAKE_MARGIN on every side;
 * `bakeDevice3D` maps that box back over the body box inside the Fabric group.
 * Optional GLB at /frames/3d/{frameId}.glb is reserved for a future loader.
 */

import { FRAME_INSETS, getFrameMeta } from '../frameMeta.js';

/** Padding around the device silhouette in the bake canvas (fraction per side). */
export const BAKE_MARGIN = 0.05;
const FOV_DEG = 28;

const VERT = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
attribute float aKind;
uniform mat4 uMVP;
uniform mat4 uModel;
varying vec3 vN;
varying vec3 vW;
varying vec2 vUv;
varying float vKind;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(uModel) * aNormal);
  vUv = aUv;
  vKind = aKind;
  gl_Position = uMVP * vec4(aPos, 1.0);
}
`;

const FRAG = `
precision mediump float;
varying vec3 vN;
varying vec3 vW;
varying vec2 vUv;
varying float vKind;
uniform sampler2D uTex;
uniform float uHasTex;
uniform vec3 uBody;
uniform vec3 uAccent;
uniform vec3 uRim;
uniform vec3 uGlass;
uniform vec3 uLightDir;
uniform vec3 uCamPos;
uniform vec2 uScreenSize;
uniform float uScreenRx;
uniform vec4 uUvRect;
uniform float uLetterbox;

void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  vec3 L = normalize(uLightDir);
  float ndl = max(dot(N, L), 0.0);
  float wrap = ndl * 0.68 + 0.32;
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0);
  float spec = pow(nh, 72.0);
  float sheen = pow(nh, 10.0);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 col;
  float alpha = 1.0;

  if (vKind > 4.5) {
    /* camera lens */
    col = vec3(0.015, 0.02, 0.035) + vec3(0.18, 0.28, 0.52) * fres + vec3(0.9, 0.96, 1.0) * spec * 1.1;
  } else if (vKind > 3.5) {
    /* polished metal rail + side buttons */
    col = uRim * (0.30 + 0.78 * wrap) + vec3(1.0) * spec * 0.65 + uRim * sheen * 0.18 + uRim * fres * 0.30;
  } else if (vKind > 2.5) {
    /* front glass (bezel around the screen) */
    col = uGlass * (0.55 + 0.60 * wrap) + vec3(0.55, 0.64, 0.80) * fres * 0.16 + vec3(1.0) * spec * 0.28;
  } else if (vKind > 1.5) {
    /* cutout: dynamic island / notch / punch hole */
    col = vec3(0.012, 0.013, 0.017) * (0.70 + 0.50 * wrap) + vec3(0.45, 0.55, 0.75) * fres * 0.22 + vec3(1.0) * spec * 0.5;
  } else if (vKind > 0.5) {
    /* screen: rounded-corner mask + exact flat fit (contain with white pad, or cover) */
    vec2 p = (vUv - 0.5) * uScreenSize;
    float rad = min(uScreenRx, min(uScreenSize.x, uScreenSize.y) * 0.5);
    vec2 q = abs(p) - (uScreenSize * 0.5 - rad);
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
    float aa = 0.0035;
    float mask = 1.0 - smoothstep(-aa, aa, sd);
    if (mask < 0.015) discard;
    vec2 tuv = (vUv - uUvRect.xy) / max(uUvRect.zw, vec2(0.0001, 0.0001));
    vec3 base = vec3(0.035, 0.038, 0.046);
    if (tuv.x < 0.0 || tuv.x > 1.0 || tuv.y < 0.0 || tuv.y > 1.0) {
      if (uLetterbox > 0.5) base = vec3(0.96, 0.96, 0.96);
    } else if (uHasTex > 0.5) {
      vec4 t = texture2D(uTex, tuv);
      base = mix(base, t.rgb, t.a);
    }
    /* keep app pixels intact; only a whisper of glass over the UI */
    vec2 c = vUv - 0.5;
    base *= 1.0 - dot(c, c) * 0.07;
    base += vec3(0.55, 0.62, 0.75) * fres * 0.045 + vec3(1.0) * sheen * 0.035;
    col = base;
    alpha = mask;
  } else {
    /* metal frame (sides + back) */
    col = uBody * (0.26 + 0.80 * wrap) + uRim * spec * 0.85 + uRim * sheen * 0.14 + uAccent * fres * 0.32;
  }
  gl_FragColor = vec4(col, alpha);
}
`;

function mat4() {
  return new Float32Array(16);
}
function identity(out) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}
function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}
function multiply(out, a, b) {
  const r = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      r[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  out.set(r);
  return out;
}
function translate(out, x, y, z) {
  identity(out);
  out[12] = x;
  out[13] = y;
  out[14] = z;
  return out;
}
function rotateY(out, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  identity(out);
  out[0] = c;
  out[2] = s;
  out[8] = -s;
  out[10] = c;
  return out;
}
function rotateX(out, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  identity(out);
  out[5] = c;
  out[6] = s;
  out[9] = -s;
  out[10] = c;
  return out;
}
function rotateZ(out, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  identity(out);
  out[0] = c;
  out[1] = s;
  out[4] = -s;
  out[5] = c;
  return out;
}

function deg(n) {
  return (n * Math.PI) / 180;
}

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s) || 'shader');
  }
  return s;
}

function makeProgram(gl) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) || 'link');
  }
  return p;
}

/**
 * Measured frame details (frame pixels, from public/frames/*.png alpha).
 * `buttons`: rows relative to the body silhouette top; `protrude*` = how far
 * the buttons stick out of the main body. `cutout`: opaque camera cutout inside
 * the screen hole (island = pill, notch = pill attached to the top edge, punch = circle).
 */
const DEVICE_DETAILS = {
  pixel9: {
    protrudeR: 8,
    cutout: { type: 'punch', x: 765, y: 196, w: 94, h: 94 },
    buttons: [
      { side: 'right', y0: 812, y1: 1037 },
      { side: 'right', y0: 1179, y1: 1596 },
    ],
  },
  'galaxy-s24': {
    protrudeR: 12,
    cutout: { type: 'punch', x: 712, y: 223, w: 56, h: 55 },
    buttons: [
      { side: 'right', y0: 407, y1: 716 },
      { side: 'right', y0: 932, y1: 1094 },
    ],
  },
  'galaxy-s21': {
    protrudeR: 12,
    cutout: { type: 'punch', x: 712, y: 223, w: 56, h: 55 },
    buttons: [
      { side: 'right', y0: 407, y1: 716 },
      { side: 'right', y0: 932, y1: 1094 },
    ],
  },
  'galaxy-s21-ultra': {
    protrudeR: 12,
    cutout: { type: 'punch', x: 882, y: 218, w: 76, h: 76 },
    buttons: [
      { side: 'right', y0: 685, y1: 1065 },
      { side: 'right', y0: 1334, y1: 1536 },
    ],
  },
  'iphone16-pro-max': {
    protrudeL: 9,
    protrudeR: 8,
    cutout: { type: 'island', x: 573, y: 143, w: 374, h: 110 },
    buttons: [
      { side: 'right', y0: 844, y1: 1163 },
      { side: 'left', y0: 557, y1: 680 },
      { side: 'left', y0: 774, y1: 975 },
      { side: 'left', y0: 1031, y1: 1233 },
    ],
  },
  'iphone16-pro': {
    protrudeL: 8,
    protrudeR: 8,
    cutout: { type: 'island', x: 518, y: 143, w: 374, h: 109 },
    buttons: [
      { side: 'right', y0: 843, y1: 1162 },
      { side: 'left', y0: 556, y1: 679 },
      { side: 'left', y0: 773, y1: 974 },
      { side: 'left', y0: 1030, y1: 1231 },
    ],
  },
  'iphone13-pro-max': {
    protrudeL: 8,
    protrudeR: 11,
    cutout: { type: 'notch', x: 573, y: 202, w: 538, h: 115, radius: 80 },
    buttons: [
      { side: 'right', y0: 791, y1: 1110 },
      { side: 'left', y0: 533, y1: 635 },
      { side: 'left', y0: 724, y1: 923 },
      { side: 'left', y0: 981, y1: 1180 },
    ],
  },
  'iphone13-pro': {
    protrudeL: 9,
    protrudeR: 10,
    cutout: { type: 'notch', x: 542, y: 200, w: 486, h: 105, radius: 70 },
    buttons: [
      { side: 'right', y0: 798, y1: 1117 },
      { side: 'left', y0: 538, y1: 640 },
      { side: 'left', y0: 731, y1: 931 },
      { side: 'left', y0: 984, y1: 1175 },
    ],
  },
  'ipad-pro-13': {
    protrudeR: 5,
    cutout: null,
    buttons: [
      { side: 'right', y0: 210, y1: 312 },
      { side: 'right', y0: 335, y1: 437 },
    ],
  },
  'ipad-pro': {
    protrudeR: 5,
    cutout: null,
    buttons: [
      { side: 'right', y0: 210, y1: 312 },
      { side: 'right', y0: 335, y1: 437 },
    ],
  },
  'ipad-air-2020': {
    protrudeR: 4,
    cutout: null,
    buttons: [],
  },
};

const FINISHES = {
  iphone: {
    body: [0.46, 0.47, 0.5],
    accent: [0.72, 0.74, 0.78],
    rim: [0.84, 0.85, 0.87],
    glass: [0.018, 0.019, 0.023],
  },
  tablet: {
    body: [0.22, 0.23, 0.25],
    accent: [0.62, 0.64, 0.68],
    rim: [0.76, 0.78, 0.81],
    glass: [0.014, 0.015, 0.018],
  },
  android: {
    body: [0.21, 0.22, 0.24],
    accent: [0.62, 0.65, 0.69],
    rim: [0.76, 0.78, 0.82],
    glass: [0.015, 0.016, 0.019],
  },
};

function familyFor(frameId) {
  if (frameId?.includes('ipad')) return 'tablet';
  if (frameId?.includes('iphone')) return 'iphone';
  return 'android';
}

/**
 * Scene layout in device-space units (height = 2.0). Derived from the measured
 * silhouette + screen hole so 3D proportions match the flat bezel 1:1.
 */
export function phoneLayoutForFrame(frameId) {
  const meta = getFrameMeta(frameId) || FRAME_INSETS.pixel9;
  const body = meta.body || {
    left: 0,
    top: 0,
    width: meta.width,
    height: meta.height,
    radius: Math.min(meta.width, meta.height) * 0.12,
  };
  const det = DEVICE_DETAILS[frameId] || {};
  const family = familyFor(frameId);
  const H = 2.0;
  const scale = H / body.height;
  const sceneX = (x) => (x - (body.left + body.width / 2)) * scale;
  const sceneY = (y) => H / 2 - (y - body.top) * scale;

  const protrudeL = det.protrudeL || 0;
  const protrudeR = det.protrudeR || 0;
  const bboxW = body.width * scale;
  const bodyX0 = sceneX(body.left + protrudeL);
  const bodyX1 = sceneX(body.left + body.width - protrudeR);
  const bodyW = Math.max(0.05, bodyX1 - bodyX0);
  const bodyCx = (bodyX0 + bodyX1) / 2;
  const D = family === 'tablet' ? 0.055 : 0.078;
  const rxBody = Math.min(body.radius * scale, bodyW * 0.49, H * 0.49);
  const rimW = Math.min(0.016, Math.max(0.006, bboxW * 0.014));

  const x0 = sceneX(meta.left);
  const x1 = sceneX(meta.width - meta.right);
  const y0 = sceneY(meta.height - meta.bottom);
  const y1 = sceneY(meta.top);
  const screenW = Math.max(0.05, x1 - x0);
  const screenH = Math.max(0.05, y1 - y0);
  const rxScreen = Math.min(Math.max(0, meta.rx * scale), screenW * 0.49, screenH * 0.49);

  let cutout = null;
  if (det.cutout) {
    const c = det.cutout;
    const cx = sceneX(c.x + c.w / 2);
    const w = c.w * scale;
    const top = sceneY(c.y);
    const bottom = sceneY(c.y + c.h);
    cutout = {
      type: c.type,
      cx,
      w,
      h: Math.abs(top - bottom),
      topY: c.type === 'notch' ? H / 2 - rimW - 0.0015 : Math.max(top, bottom),
      bottomY: Math.min(top, bottom),
      radius: c.type === 'notch' ? (c.radius || 70) * scale : Math.min(w, Math.abs(top - bottom)) / 2,
    };
    cutout.cy = (cutout.topY + cutout.bottomY) / 2;
    if (c.type === 'notch') cutout.h = cutout.topY - cutout.bottomY;
  }

  const buttons = (det.buttons || []).map((b) => {
    const yTop = sceneY(body.top + b.y0);
    const yBot = sceneY(body.top + b.y1);
    const by0 = Math.min(yTop, yBot);
    const by1 = Math.max(yTop, yBot);
    const z0 = -D * 0.3;
    const z1 = D * 0.28;
    if (b.side === 'left') {
      return { x0: -bboxW / 2, x1: bodyX0 + 0.004, y0: by0, y1: by1, z0, z1 };
    }
    return { x0: bodyX1 - 0.004, x1: bboxW / 2, y0: by0, y1: by1, z0, z1 };
  });

  return {
    // Fit box in scene units (opaque silhouette bbox, buttons included).
    W: bboxW,
    H,
    D,
    bboxW,
    bboxH: H,
    bodyW,
    bodyCx,
    bodyX0,
    bodyX1,
    rxBody,
    rimW,
    insetL: Math.max(0, sceneX(meta.left) + bboxW / 2),
    insetR: Math.max(0, bboxW / 2 - sceneX(meta.width - meta.right)),
    insetT: Math.max(0, H / 2 - y1),
    insetB: Math.max(0, y0 + H / 2),
    screen: { x0, y0, x1, y1, w: screenW, h: screenH, rx: rxScreen },
    screenW,
    screenH,
    rxScreen,
    cutout,
    buttons,
    family,
    finish: FINISHES[family],
    frame: { width: meta.width, height: meta.height },
    bodyPx: body,
    protrudeL,
    protrudeR,
  };
}

/* ------------------------------------------------------------------ mesh -- */

function pushV(buf, x, y, z, nx, ny, nz, u, v, kind) {
  buf.pos.push(x, y, z);
  buf.nor.push(nx, ny, nz);
  buf.uv.push(u, v);
  buf.kind.push(kind);
}

function pushTri(buf, i0, i1, i2) {
  buf.idx.push(i0, i1, i2);
}

function pushQuad(buf, a, b, c, d) {
  pushTri(buf, a, b, c);
  pushTri(buf, a, c, d);
}

/** Rounded-rect outline (counter-clockwise), centered on (cx, cy). */
function roundedOutline(w, h, r, segments, cx = 0, cy = 0) {
  const hw = w / 2;
  const hh = h / 2;
  const rad = Math.max(0.0001, Math.min(r, hw * 0.999, hh * 0.999));
  const corners = [
    { cx: hw - rad, cy: hh - rad, a0: 0, a1: Math.PI / 2 },
    { cx: -hw + rad, cy: hh - rad, a0: Math.PI / 2, a1: Math.PI },
    { cx: -hw + rad, cy: -hh + rad, a0: Math.PI, a1: (3 * Math.PI) / 2 },
    { cx: hw - rad, cy: -hh + rad, a0: (3 * Math.PI) / 2, a1: 2 * Math.PI },
  ];
  const pts = [];
  for (const c of corners) {
    for (let i = 0; i <= segments; i++) {
      const t = c.a0 + ((c.a1 - c.a0) * i) / segments;
      pts.push({ x: cx + c.cx + Math.cos(t) * rad, y: cy + c.cy + Math.sin(t) * rad });
    }
  }
  return pts;
}

/** Triangle fan over a convex polygon (normal +z when nz=+1, -z when nz=-1). */
function addFan(buf, pts, z, kind, nz) {
  const n = pts.length;
  if (!n) return;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  const center = buf.pos.length / 3;
  pushV(buf, cx, cy, z, 0, 0, nz, 0.5, 0.5, kind);
  const start = buf.pos.length / 3;
  for (const p of pts) pushV(buf, p.x, p.y, z, 0, 0, nz, 0, 0, kind);
  for (let i = 0; i < n; i++) {
    const a = start + i;
    const b = start + ((i + 1) % n);
    if (nz > 0) pushTri(buf, center, a, b);
    else pushTri(buf, center, b, a);
  }
}

function addSideBand(buf, ring, z0, z1, kind) {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % n];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = dy / len;
    const ny = -dx / len;
    const i0 = buf.pos.length / 3;
    pushV(buf, p0.x, p0.y, z1, nx, ny, 0, 0, 0, kind);
    pushV(buf, p1.x, p1.y, z1, nx, ny, 0, 1, 0, kind);
    pushV(buf, p1.x, p1.y, z0, nx, ny, 0, 1, 1, kind);
    pushV(buf, p0.x, p0.y, z0, nx, ny, 0, 0, 1, kind);
    pushQuad(buf, i0, i0 + 1, i0 + 2, i0 + 3);
  }
}

/** Ring between two outlines with the same point count at height z. */
function addRing(buf, outer, inner, z, kind) {
  const n = Math.min(outer.length, inner.length);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const i0 = buf.pos.length / 3;
    pushV(buf, outer[i].x, outer[i].y, z, 0, 0, 1, 0, 0, kind);
    pushV(buf, outer[j].x, outer[j].y, z, 0, 0, 1, 1, 0, kind);
    pushV(buf, inner[j].x, inner[j].y, z, 0, 0, 1, 1, 1, kind);
    pushV(buf, inner[i].x, inner[i].y, z, 0, 0, 1, 0, 1, kind);
    pushQuad(buf, i0, i0 + 1, i0 + 2, i0 + 3);
  }
}

/* Layer heights above the front glass. The gaps are deliberately large
 * (0.008 / 0.012) so overlays never z-fight on 16-bit depth buffers
 * (software WebGL / older mobile GPUs). */
const Z_RIM = 0.003;
const Z_SCREEN = 0.008;
const Z_CUTOUT = 0.012;

function addScreen(buf, layout) {
  const s = layout.screen;
  const z = layout.D / 2 + Z_SCREEN;
  const i0 = buf.pos.length / 3;
  pushV(buf, s.x0, s.y0, z, 0, 0, 1, 0, 1, 1);
  pushV(buf, s.x1, s.y0, z, 0, 0, 1, 1, 1, 1);
  pushV(buf, s.x1, s.y1, z, 0, 0, 1, 1, 0, 1);
  pushV(buf, s.x0, s.y1, z, 0, 0, 1, 0, 0, 1);
  pushQuad(buf, i0, i0 + 1, i0 + 2, i0 + 3);
}

function addCircle(buf, cx, cy, r, z, kind, nz = 1) {
  const segs = 28;
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  addFan(buf, pts, z, kind, nz);
}

function addCutout(buf, layout) {
  const c = layout.cutout;
  if (!c) return;
  const z = layout.D / 2 + Z_CUTOUT;
  if (c.type === 'punch') {
    const r = Math.min(c.w, c.h) / 2;
    addCircle(buf, c.cx, c.cy, r, z, 2);
    addCircle(buf, c.cx, c.cy - r * 0.06, r * 0.46, z + 0.0008, 5);
    return;
  }
  if (c.type === 'island') {
    const pts = roundedOutline(c.w, c.h, Math.min(c.w, c.h) / 2, 16, c.cx, c.cy);
    addFan(buf, pts, z, 2, 1);
    addCircle(buf, c.cx + c.w * 0.27, c.cy, Math.min(c.h * 0.24, c.w * 0.11), z + 0.0008, 5);
    return;
  }
  /* notch: straight sides attached to the top edge, rounded bottom corners
   * (a full pill would narrow the top, unlike the flat frame PNG). */
  const top = c.topY;
  const bottom = c.bottomY;
  const hw = c.w / 2;
  const rad = Math.min(c.radius || 0.008, hw * 0.95, Math.max(0.001, top - bottom) * 0.95);
  const pts = [{ x: c.cx - hw, y: top }, { x: c.cx + hw, y: top }];
  const segs = 14;
  const rc = { x: c.cx + hw - rad, y: bottom + rad };
  for (let i = 0; i <= segs; i++) {
    const t = -((Math.PI / 2) * i) / segs;
    pts.push({ x: rc.x + Math.cos(t) * rad, y: rc.y + Math.sin(t) * rad });
  }
  const lc = { x: c.cx - hw + rad, y: bottom + rad };
  for (let i = 0; i <= segs; i++) {
    const t = -Math.PI / 2 - ((Math.PI / 2) * i) / segs;
    pts.push({ x: lc.x + Math.cos(t) * rad, y: lc.y + Math.sin(t) * rad });
  }
  addFan(buf, pts, z, 2, 1);
}

function addBox(buf, x0, x1, y0, y1, z0, z1, kind) {
  const face = (a, b, c, d, nx, ny, nz) => {
    const i0 = buf.pos.length / 3;
    pushV(buf, a[0], a[1], a[2], nx, ny, nz, 0, 0, kind);
    pushV(buf, b[0], b[1], b[2], nx, ny, nz, 1, 0, kind);
    pushV(buf, c[0], c[1], c[2], nx, ny, nz, 1, 1, kind);
    pushV(buf, d[0], d[1], d[2], nx, ny, nz, 0, 1, kind);
    pushQuad(buf, i0, i0 + 1, i0 + 2, i0 + 3);
  };
  face([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1);
  face([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1);
  face([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0);
  face([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0);
  face([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0);
  face([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0);
}

function buildMesh(frameId) {
  const layout = phoneLayoutForFrame(frameId);
  const buf = { pos: [], nor: [], uv: [], kind: [], idx: [] };
  const { D, H, bodyW, bodyCx, rxBody, rimW } = layout;
  const z0 = -D / 2;
  const z1 = D / 2;

  const outer = roundedOutline(bodyW, H, rxBody, 22, bodyCx, 0);
  addSideBand(buf, outer, z0, z1, 0);
  addFan(buf, outer, z0, 0, -1);
  addFan(buf, outer, z1, 3, 1);
  const inner = roundedOutline(
    Math.max(0.01, bodyW - rimW * 2),
    Math.max(0.01, H - rimW * 2),
    Math.max(0.001, rxBody - rimW),
    22,
    bodyCx,
    0,
  );
  addRing(buf, outer, inner, z1 + Z_RIM, 4);

  addScreen(buf, layout);
  addCutout(buf, layout);
  for (const b of layout.buttons) addBox(buf, b.x0, b.x1, b.y0, b.y1, b.z0, b.z1, 4);
  return { buf, layout };
}

export function glbUrlForFrame(frameId) {
  if (!frameId) return null;
  return `/frames/3d/${frameId}.glb`;
}

export class Device3DScene {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', {
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: true,
      premultipliedAlpha: false,
    });
    if (!this.gl) throw new Error('WebGL unavailable');
    this.frameId = opts.frameId || 'pixel9';
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.fitMode = opts.fitMode || 'contain';
    this._tex = null;
    this._img = null;
    this._uvRect = [0, 0, 1, 1];
    this._letterbox = 0;
    /** True when the texture is already the full baked screen (status bar + fit). */
    this.bakedScreen = false;
    this._prog = makeProgram(this.gl);
    this._loc = {
      aPos: this.gl.getAttribLocation(this._prog, 'aPos'),
      aNormal: this.gl.getAttribLocation(this._prog, 'aNormal'),
      aUv: this.gl.getAttribLocation(this._prog, 'aUv'),
      aKind: this.gl.getAttribLocation(this._prog, 'aKind'),
      uMVP: this.gl.getUniformLocation(this._prog, 'uMVP'),
      uModel: this.gl.getUniformLocation(this._prog, 'uModel'),
      uTex: this.gl.getUniformLocation(this._prog, 'uTex'),
      uHasTex: this.gl.getUniformLocation(this._prog, 'uHasTex'),
      uBody: this.gl.getUniformLocation(this._prog, 'uBody'),
      uAccent: this.gl.getUniformLocation(this._prog, 'uAccent'),
      uRim: this.gl.getUniformLocation(this._prog, 'uRim'),
      uGlass: this.gl.getUniformLocation(this._prog, 'uGlass'),
      uLightDir: this.gl.getUniformLocation(this._prog, 'uLightDir'),
      uCamPos: this.gl.getUniformLocation(this._prog, 'uCamPos'),
      uScreenSize: this.gl.getUniformLocation(this._prog, 'uScreenSize'),
      uScreenRx: this.gl.getUniformLocation(this._prog, 'uScreenRx'),
      uUvRect: this.gl.getUniformLocation(this._prog, 'uUvRect'),
      uLetterbox: this.gl.getUniformLocation(this._prog, 'uLetterbox'),
    };
    this._rebuildMesh();
  }

  setOrbit({ yaw = this.yaw, pitch = this.pitch, roll = this.roll } = {}) {
    this.yaw = yaw;
    this.pitch = pitch;
    this.roll = roll;
  }

  setFrameId(frameId) {
    this.frameId = frameId || this.frameId;
    this._rebuildMesh();
    this._computeUvRect();
  }

  async setScreenshot(url, opts = {}) {
    if (opts.bakedScreen !== undefined) this.bakedScreen = !!opts.bakedScreen;
    if (!this.bakedScreen && opts.fitMode) this.fitMode = opts.fitMode;
    if (!url) {
      this._clearTex();
      return;
    }
    const img = await loadImage(url);
    const gl = this.gl;
    if (!this._tex) this._tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._img = img;
    this._computeUvRect();
  }

  /** Match the flat compositor's fit mode (contain = white pad, cover = crop). */
  _computeUvRect() {
    if (this.bakedScreen) {
      this._uvRect = [0, 0, 1, 1];
      this._letterbox = 0;
      return;
    }
    const s = this.layout?.screen || { w: 1, h: 1 };
    const scrAspect = s.w / Math.max(0.0001, s.h);
    const iw = this._img?.naturalWidth || this._img?.width || 0;
    const ih = this._img?.naturalHeight || this._img?.height || 0;
    this._letterbox = 0;
    if (!iw || !ih) {
      this._uvRect = [0, 0, 1, 1];
      return;
    }
    const imgAspect = iw / ih;
    const cover = this.fitMode === 'cover' || this.fitMode === 'custom';
    let r;
    if (!cover) {
      this._letterbox = 1;
      if (imgAspect > scrAspect) {
        const h = scrAspect / imgAspect;
        r = [0, (1 - h) / 2, 1, h];
      } else {
        const w = imgAspect / scrAspect;
        r = [(1 - w) / 2, 0, w, 1];
      }
    } else if (imgAspect > scrAspect) {
      const w = imgAspect / scrAspect;
      r = [(1 - w) / 2, 0, w, 1];
    } else {
      const h = scrAspect / imgAspect;
      r = [0, (1 - h) / 2, 1, h];
    }
    this._uvRect = r;
  }

  _clearTex() {
    if (this._tex) {
      this.gl.deleteTexture(this._tex);
      this._tex = null;
    }
    this._img = null;
  }

  _rebuildMesh() {
    const { buf, layout } = buildMesh(this.frameId);
    this.layout = layout;
    this._posData = new Float32Array(buf.pos);
    const gl = this.gl;
    this._count = buf.idx.length;
    this._pos = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._pos);
    gl.bufferData(gl.ARRAY_BUFFER, this._posData, gl.STATIC_DRAW);
    this._nor = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._nor);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(buf.nor), gl.STATIC_DRAW);
    this._uv = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._uv);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(buf.uv), gl.STATIC_DRAW);
    this._kind = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._kind);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(buf.kind), gl.STATIC_DRAW);
    this._ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(buf.idx), gl.STATIC_DRAW);
  }

  /**
   * Build MVP so the rotated device silhouette fills the canvas minus
   * BAKE_MARGIN on every side, regardless of orbit or frame aspect.
   */
  _matrices() {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const f = 1 / Math.tan(deg(FOV_DEG) / 2);
    const fill = 1 / (1 + 2 * BAKE_MARGIN);
    const ry = rotateY(mat4(), deg(this.yaw));
    const rx = rotateX(mat4(), deg(this.pitch));
    const rz = rotateZ(mat4(), deg(this.roll));
    // Roll in the screen plane, then yaw about the vertical axis, then pitch
    // about the camera-horizontal axis — keeps a turntable look without the
    // in-plane "lean" that pitch-before-yaw produces.
    const rot = multiply(mat4(), multiply(mat4(), rx, ry), rz);
    const R = [rot[0], rot[1], rot[2], rot[4], rot[5], rot[6], rot[8], rot[9], rot[10]];

    // Rotated silhouette bbox (mesh includes buttons, cutouts, everything).
    const p = this._posData;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i];
      const y = p[i + 1];
      const z = p[i + 2];
      const rx2 = R[0] * x + R[3] * y + R[6] * z;
      const ry2 = R[1] * x + R[4] * y + R[7] * z;
      const rz2 = R[2] * x + R[5] * y + R[8] * z;
      if (rx2 < minX) minX = rx2;
      if (rx2 > maxX) maxX = rx2;
      if (ry2 < minY) minY = ry2;
      if (ry2 > maxY) maxY = ry2;
      if (rz2 < minZ) minZ = rz2;
      if (rz2 > maxZ) maxZ = rz2;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    // Exact perspective fit: for each vertex, solve dist so |ndc| <= fill.
    let dist = 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i];
      const y = p[i + 1];
      const z = p[i + 2];
      const dx = R[0] * x + R[3] * y + R[6] * z - cx;
      const dy = R[1] * x + R[4] * y + R[7] * z - cy;
      const dz = R[2] * x + R[5] * y + R[8] * z - cz;
      dist = Math.max(
        dist,
        dz + (Math.abs(dx) * f) / (aspect * fill),
        dz + (Math.abs(dy) * f) / fill,
      );
    }
    dist += 0.02;

    // Near 0.5 keeps 16-bit depth buffers precise enough for the overlay layers.
    const proj = perspective(mat4(), deg(FOV_DEG), aspect, 0.5, 50);
    const view = translate(mat4(), 0, 0, -dist);
    const model = multiply(mat4(), translate(mat4(), -cx, -cy, -cz), rot);
    const mvp = multiply(mat4(), multiply(mat4(), proj, view), model);
    return { mvp, model, camPos: [0, 0, dist], dist };
  }

  render() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this._prog);

    const { mvp, model, camPos } = this._matrices();
    gl.uniformMatrix4fv(this._loc.uMVP, false, mvp);
    gl.uniformMatrix4fv(this._loc.uModel, false, model);
    const fin = this.layout.finish;
    gl.uniform3fv(this._loc.uBody, fin.body);
    gl.uniform3fv(this._loc.uAccent, fin.accent);
    gl.uniform3fv(this._loc.uRim, fin.rim);
    gl.uniform3fv(this._loc.uGlass, fin.glass);
    gl.uniform3fv(this._loc.uLightDir, [-0.42, 0.72, 0.78]);
    gl.uniform3fv(this._loc.uCamPos, camPos);
    const s = this.layout.screen;
    gl.uniform2f(this._loc.uScreenSize, s.w, s.h);
    gl.uniform1f(this._loc.uScreenRx, s.rx);
    gl.uniform4fv(this._loc.uUvRect, this._uvRect);
    gl.uniform1f(this._loc.uLetterbox, this._letterbox);

    const bind = (loc, buf, size) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    bind(this._loc.aPos, this._pos, 3);
    bind(this._loc.aNormal, this._nor, 3);
    bind(this._loc.aUv, this._uv, 2);
    bind(this._loc.aKind, this._kind, 1);

    gl.uniform1f(this._loc.uHasTex, this._tex ? 1 : 0);
    if (this._tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._tex);
      gl.uniform1i(this._loc.uTex, 0);
    }

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._ibo);
    gl.drawElements(gl.TRIANGLES, this._count, gl.UNSIGNED_SHORT, 0);
  }

  toDataURL(mime = 'image/png') {
    this.render();
    return this.canvas.toDataURL(mime);
  }

  dispose() {
    this._clearTex();
    const gl = this.gl;
    for (const b of [this._pos, this._nor, this._uv, this._kind, this._ibo]) {
      if (b) gl.deleteBuffer(b);
    }
    if (this._prog) gl.deleteProgram(this._prog);
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`screenshot load failed: ${url}`));
    img.src = url;
  });
}

export { webglAvailable } from './webglProbe.js';

/** @deprecated use phoneLayoutForFrame */
export function phoneDimsForFrame(frameId) {
  const L = phoneLayoutForFrame(frameId);
  return { w: L.W, h: L.H, d: L.D, rx: L.rxBody };
}
