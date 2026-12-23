import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { limb, paint } from '../natureKit.js';
import { DEG, clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A soda lake a hand deep and forty kilometres long. Metres. The camera looks along -Z.
// Birds come in three weights: modelled ones close by, plainer ones behind them, and beyond fifty
// metres single upright cards whose bird is drawn in the shader, so a crowd of thousands costs little.

const MOODS = {
  rose: {
    sun: [-52, 11], sunCol: ['#ffbc8a', 2.1], amb: ['#a9a6d8', 0.62], bounce: ['#ee8fa4', 0.42],
    air: 1.0, zenith: ['#5488d6', 0.85], horizon: ['#ffc9b4', 1.05], glow: [0.55, 9, 14, 0.7], hglow: 0.55, curve: 0.62,
    clouds: { cover: 0.47, scale: 1.05, lit: ['#ffd8c6', 1.1], shade: ['#c78fb4', 0.75], opacity: 0.85, height: 0.16, wind: [0.0014, 0.0004] },
    fog: { density: 0.00026, falloff: 0.012, base: 0, tint: ['#f2b8bc', 0.35] },
    algae: ['#e0527c', '#ff8f74', '#8e2f62'], pinkness: 0.55, salt: ['#ffeee8', 0.95], snow: 0.55, mist: 0.0,
    post: { exposure: 1.0, bloom: [0.3, 0.6, 0.95], vignette: 0.32, grade: { contrast: 1.07, saturation: 1.12, lift: '#0c0812' } },
  },
  gold: {
    sun: [9, 6.5], sunCol: ['#ffac54', 3.0], amb: ['#b48a88', 0.5], bounce: ['#f0905a', 0.4],
    air: 1.0, zenith: ['#5c74b4', 0.6], horizon: ['#ff9f56', 0.72], glow: [0.75, 10, 26, 0.75], hglow: 0.35, curve: 0.8,
    clouds: { cover: 0.42, scale: 0.9, lit: ['#ffc98a', 1.1], shade: ['#a8707a', 0.7], opacity: 0.8, height: 0.14, wind: [0.0012, 0.0004] },
    fog: { density: 0.0016, falloff: 0.1, base: 0, tint: ['#f09a5c', 0.3] },
    algae: ['#d2544e', '#ff9a4a', '#7a2c3c'], pinkness: 0.45, salt: ['#ffe2bc', 0.85], snow: 0.3, mist: 1,
    post: { exposure: 0.95, bloom: [0.42, 0.65, 0.9], godRays: { strength: 0.28, threshold: 1.4, tint: '#ffbe7c' }, vignette: 0.36, grade: { contrast: 1.07, saturation: 1.1, lift: '#0e0808' } },
  },
  noon: {
    sun: [-74, 47], sunCol: ['#fff0d8', 2.0], amb: ['#9cc4ea', 0.72], bounce: ['#f07ea0', 0.5],
    air: 1.0, zenith: ['#1f6fd0', 0.85], horizon: ['#cfe9f6', 1.05], glow: [0.15, 10, 0, 0.6], hglow: 0.05, curve: 0.55,
    clouds: { cover: 0.5, scale: 1.25, lit: ['#ffffff', 1.25], shade: ['#93a9c8', 0.9], opacity: 1, height: 0.2, wind: [0.0018, 0.0006] },
    fog: { density: 0.0002, falloff: 0.006, base: 0, tint: ['#c2dcec', 0.4] },
    algae: ['#d83a78', '#ff8070', '#8a1f5c'], pinkness: 0.72, salt: ['#fff6f2', 0.72], snow: 1, mist: 0,
    post: { exposure: 0.95, bloom: [0.2, 0.5, 1.0], vignette: 0.28, grade: { contrast: 1.08, saturation: 1.12, lift: '#080a10' } },
  },
  dusk: {
    sun: [34, 2.5], sunCol: ['#ff9a80', 1.2], amb: ['#8a94d8', 0.6], bounce: ['#c06a9c', 0.4],
    air: 0.7, zenith: ['#1c3080', 0.7], horizon: ['#ffa294', 0.85], glow: [0.5, 5, 0, 0.6], hglow: 0.6, curve: 0.6,
    clouds: { cover: 0.38, scale: 0.85, lit: ['#f59ab0', 0.75], shade: ['#4a4488', 0.6], opacity: 0.8, height: 0.13, wind: [0.001, 0.0004] },
    fog: { density: 0.0009, falloff: 0.05, base: 0, tint: ['#9a78b4', 0.4] },
    algae: ['#8c3f8e', '#e07488', '#30307c'], pinkness: 0.4, salt: ['#d8c8ea', 0.6], snow: 0.6, mist: 0.6, night: 1,
    post: { exposure: 1.1, bloom: [0.4, 0.65, 0.9], vignette: 0.36, grade: { contrast: 1.05, saturation: 1.12, lift: '#070716' } },
  },
};

const rgb = ([hex, k]) => new THREE.Color(...lin(hex, k));

// ---------------------------------------------------------------------------------------------
// The bird. It faces +X, stands on y = 0 and is about a metre and a half tall.
// aPart = (how far along the neck, which leg, wing span, plumage)

const NECKS = {
  up: [[0.17, 0.9], [0.3, 0.93], [0.37, 1.04], [0.33, 1.18], [0.26, 1.3], [0.27, 1.43], [0.345, 1.5]],
  tall: [[0.17, 0.9], [0.28, 0.98], [0.32, 1.12], [0.32, 1.3], [0.315, 1.46], [0.33, 1.6], [0.385, 1.645]],
  feed: [[0.17, 0.89], [0.31, 0.93], [0.42, 0.82], [0.44, 0.6], [0.4, 0.38], [0.37, 0.22], [0.33, 0.13]],
  sip: [[0.17, 0.9], [0.33, 0.95], [0.46, 0.86], [0.52, 0.66], [0.53, 0.45], [0.56, 0.3], [0.6, 0.22]],
  preen: [[0.17, 0.9], [0.32, 0.95], [0.39, 1.08], [0.32, 1.22], [0.18, 1.22], [0.08, 1.12], [0.02, 1.03]],
  sleep: [[0.17, 0.9], [0.3, 0.94], [0.32, 1.05], [0.2, 1.1], [0.08, 1.06], [0.0, 1.02], [-0.07, 1.0]],
};
const PALE = lin('#ffc2bc'), PINK = lin('#ff8a88'), CORAL = lin('#ff4a40'), CRIMSON = lin('#e0202c'), INK = lin('#17141a'), LEG = lin('#e88a86');

function part(g, fn, color) {
  const o = g.index ? g.toNonIndexed() : g;
  o.deleteAttribute('uv');
  const p = o.attributes.position;
  const a = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) a.set(fn(p.getX(i), p.getY(i), p.getZ(i)), i * 4);
  o.setAttribute('aPart', new THREE.BufferAttribute(a, 4));
  return paint(o, typeof color === 'function' ? color : () => color);
}

function neckParts(pts, fine, z = 0) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y], i) => new THREE.Vector3(x, y, z * smoothstep(0.4, 1, i / (pts.length - 1)))));
  const NS = fine ? 26 : 9, NA = fine ? 9 : 4;
  const fr = curve.computeFrenetFrames(NS, false);
  const pos = [], par = [], col = [], idx = [];
  for (let i = 0; i <= NS; i++) {
    const t = i / NS;
    const c = curve.getPointAt(t);
    const r = lerp(0.062, 0.03, smoothstep(0, 0.32, t)) + 0.006 * smoothstep(0.85, 1, t);
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * Math.PI * 2;
      const v = fr.normals[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(fr.binormals[i], Math.sin(a));
      pos.push(c.x + v.x * r, c.y + v.y * r, c.z + v.z * r);
      par.push(t, 0, 0, 0.6);
      col.push(...mix3(PALE, PINK, 0.25 + 0.6 * smoothstep(0.1, 0.8, t)));
    }
  }
  for (let i = 0; i < NS; i++) for (let j = 0; j < NA; j++) {
    const a = i * (NA + 1) + j, b = a + NA + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(par, 4));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { neck: g.toNonIndexed(), end: curve.getPointAt(1), dir: curve.getTangentAt(1) };
}

// Head and the bent bill, looking along +X from the origin, bill hooked downwards.
function headParts(fine) {
  const seg = fine ? [12, 9] : [6, 5];
  const skull = new THREE.SphereGeometry(0.042, ...seg);
  skull.scale(1.35, 1, 0.82);
  const out = [part(skull, () => [1, 0, 0, 0.3], (x) => mix3(PINK, PALE, smoothstep(0.0, 0.05, x)))];
  const bill = [[0.04, 0.0, 0.029], [0.075, -0.004, 0.025], [0.105, -0.022, 0.022], [0.122, -0.05, 0.016], [0.128, -0.075, 0.005]];
  for (let i = 0; i < bill.length - 1; i++) {
    const [a, b] = [bill[i], bill[i + 1]];
    const g = limb(new THREE.Vector3(a[0], a[1], 0), new THREE.Vector3(b[0], b[1], 0), a[2], b[2], fine ? 8 : 4);
    g.scale(1, 1, 0.75);
    out.push(part(g, () => [1, 0, 0, 0], (x) => (x > 0.1 ? INK : mix3(lin('#ffe9dc'), lin('#ff9a90'), smoothstep(0.05, 0.1, x)))));
  }
  if (fine) for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.0085, 7, 5);
    eye.translate(0.024, 0.012, s * 0.031);
    out.push(part(eye, () => [1, 0, 0, 0], lin('#f8d040')));
    const pupil = new THREE.SphereGeometry(0.0055, 6, 4);
    pupil.translate(0.025, 0.012, s * 0.037);
    out.push(part(pupil, () => [1, 0, 0, 0], [0.004, 0.004, 0.006]));
  }
  return out;
}

// A wing hinged at the shoulder, spread along z: coral in front, black flight feathers behind.
function wingParts(fine, y = 0.98) {
  const out = [];
  for (const s of [-1, 1]) {
    const NS = fine ? 14 : 7, NC = fine ? 6 : 3;
    const g = new THREE.PlaneGeometry(1, 1, NC, NS);
    const p = g.attributes.position;
    const tone = [];
    for (let i = 0; i < p.count; i++) {
      const c = 0.5 - p.getX(i); // 0 leading edge, 1 trailing
      const w = p.getY(i) + 0.5; // 0 shoulder, 1 tip
      const lead = 0.13 + 0.07 * Math.sin(w * 3.1) - 0.2 * w * w;
      const chord = (0.3 - 0.06 * w) * Math.pow(Math.max(1 - w ** 5, 0), 0.6) * (1 + 0.035 * Math.cos(w * 62) * c);
      p.setXYZ(i, lead - c * chord, y + 0.018 * Math.sin(c * 3.1), s * (0.05 + w * 0.74));
      tone.push([c, w]);
    }
    g.computeVertexNormals();
    const idx = g.index.array;
    const o = g.toNonIndexed();
    o.deleteAttribute('uv');
    const n = idx.length;
    const col = new Float32Array(n * 3), par = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const [c, w] = tone[idx[i]];
      let k = mix3(CRIMSON, CORAL, smoothstep(0.05, 0.4, c));
      k = mix3(k, PALE, smoothstep(0.35, 0.0, w) * 0.5);
      k = mix3(k, INK, smoothstep(0.44, 0.5, c + smoothstep(0.55, 1, w) * 0.5));
      col.set(k, i * 3);
      par.set([0, 0, s * (0.05 + w * 0.95), 1], i * 4);
    }
    o.setAttribute('color', new THREE.BufferAttribute(col, 3));
    o.setAttribute('aPart', new THREE.BufferAttribute(par, 4));
    out.push(o);
  }
  return out;
}

function flamingo(pose, fine) {
  const parts = [];
  const fly = pose === 'fly';
  // body: an egg, fuller in front, drawn out into the tail
  const egg = new THREE.SphereGeometry(1, fine ? 24 : 9, fine ? 16 : 6);
  const p = egg.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const u = x * 0.5 + 0.5; // tail to breast
    const slim = 0.5 + 0.62 * smoothstep(0.0, 0.62, u) - 0.16 * smoothstep(0.72, 1, u);
    const back = u < 0.5 ? (0.5 - u) ** 2 * 0.34 : 0;
    p.setXYZ(i, x * 0.3 - 0.02, (fly ? 0.9 : 0.9 + (u - 0.5) * 0.05) + y * 0.155 * slim * (y < 0 ? 1.08 : 0.94) - back, z * 0.125 * slim);
  }
  egg.computeVertexNormals();
  parts.push(part(egg, () => [0, 0, 0, 1], (x, y, z) => {
    const side = Math.abs(z) / 0.125;
    let c = mix3(PALE, PINK, smoothstep(0.82, 1.0, y) * 0.45 + 0.1);
    c = mix3(c, CORAL, smoothstep(0.12, -0.24, x) * smoothstep(0.78, 0.92, y) * 0.55 * (0.4 + 0.6 * side));
    return c;
  }));
  // folded wing: long overlapping plumes that hang over the back and the tail
  if (pose !== 'wings' && !fly) {
    const rows = fine ? [[7, 0.1, 0.26, 0.05], [7, -0.02, 0.27, 0.075], [6, -0.12, 0.24, 0.09]] : [[3, 0.02, 0.32, 0.07], [3, -0.12, 0.25, 0.1]];
    for (const s of [-1, 1]) rows.forEach(([n, x0, len, drop], r) => {
      for (let i = 0; i < n; i++) {
        const v = i / (n - 1);
        const g = new THREE.PlaneGeometry(1, 1, fine ? 2 : 1, fine ? 5 : 3);
        const q = g.attributes.position;
        const a = lerp(0.95, -0.35, v); // from the ridge of the back down the flank
        for (let k = 0; k < q.count; k++) {
          const t = 0.5 - q.getY(k);
          const w = q.getX(k) * (fine ? 0.062 : 0.13) * Math.pow(Math.max(Math.sin(Math.PI * Math.min(0.12 + t * 0.88, 0.985)), 0.02), 0.6);
          const R = 0.142 + 0.007 * (2 - r) + 0.012 * Math.sin(t * 3);
          const slim = 1 - 0.42 * smoothstep(0.02, -0.34, x0 - t * len);
          const an = a + (w / 0.13) * 1.0;
          q.setXYZ(k, x0 + 0.02 * v - t * len, 0.905 + Math.sin(an) * R * 1.05 * slim - drop * t * t * (0.6 + v), s * Math.cos(an) * R * 0.92 * slim);
        }
        g.computeVertexNormals();
        const nn = g.attributes.normal;
        for (let k = 0; k < nn.count; k++) if (nn.getZ(k) * s + nn.getY(k) * 0.6 < 0) nn.setXYZ(k, -nn.getX(k), -nn.getY(k), -nn.getZ(k));
        parts.push(part(g, () => [0, 0, 0, 1], (x) => {
          const t = clamp((x0 - x) / len, 0, 1);
          let c = mix3(mix3(PALE, PINK, 0.35 + 0.2 * r), CORAL, clamp(0.15 * r + v * 0.55, 0, 1) * (0.35 + 0.65 * t));
          if (r === rows.length - 1 && v > 0.75) c = mix3(c, INK, smoothstep(0.75, 0.95, t));
          return c;
        }));
      }
    });
  }
  // tail
  const tail = new THREE.ConeGeometry(0.06, 0.16, fine ? 8 : 4);
  tail.rotateZ(Math.PI / 2 + (fly ? 0 : 0.5));
  tail.scale(1, 1, 0.7);
  tail.translate(-0.33, fly ? 0.86 : 0.8, 0);
  parts.push(part(tail, () => [0, 0, 0, 1], mix3(PALE, PINK, 0.5)));

  const pts = fly ? [[0.18, 0.92], [0.34, 0.94], [0.5, 0.92], [0.66, 0.9], [0.8, 0.895], [0.92, 0.9]] : NECKS[pose === 'wings' ? 'tall' : pose === 'chick' ? 'up' : pose];
  const { neck, end, dir } = neckParts(pts, fine, pose === 'preen' ? 0.09 : pose === 'sleep' ? 0.05 : 0);
  parts.push(neck);
  // the head carries on from the neck, bent at the nape
  const pitch = { up: -0.35, tall: -0.12, feed: -2.75, sip: -1.75, preen: -2.6, sleep: -2.95, wings: -0.1, fly: -0.16, chick: -0.35 }[pose] ?? Math.atan2(dir.y, dir.x);
  for (const h of headParts(fine)) {
    if (pose === 'sleep' && fine === false) { h.dispose(); continue; }
    h.applyMatrix4(new THREE.Matrix4().makeRotationZ(pitch).setPosition(end.x + 0.012, end.y, end.z));
    parts.push(h);
  }
  // legs: one is drawn up under a sleeping bird
  const seg = fine ? 6 : 3;
  if (fly) {
    for (const s of [-1, 1]) parts.push(part(limb(new THREE.Vector3(-0.2, 0.84, s * 0.03), new THREE.Vector3(-0.95, 0.83, s * 0.025), 0.016, 0.01, seg), () => [0, 0, 0, 0], LEG));
  } else {
    const legs = pose === 'sleep' ? [1] : [-1, 1];
    for (const s of legs) {
      const x = pose === 'sleep' ? 0.0 : s * 0.035;
      const hip = new THREE.Vector3(0.0, 0.8, s * 0.045), knee = new THREE.Vector3(x - 0.05, 0.43, s * 0.04), foot = new THREE.Vector3(x + 0.01, -0.06, s * 0.045);
      const put = (g, c) => parts.push(part(g, (px, py) => [0, s * smoothstep(0.8, 0.0, py), 0, 0], c));
      put(limb(hip, knee, 0.024, 0.0125, seg), mix3(LEG, PINK, 0.4));
      put(limb(knee, foot, 0.0135, 0.0105, seg), LEG);
      if (fine) {
        const k = new THREE.SphereGeometry(0.019, 7, 5);
        k.translate(knee.x, knee.y, knee.z);
        put(k, CORAL);
      }
    }
    if (pose === 'sleep') parts.push(part(limb(new THREE.Vector3(-0.02, 0.78, -0.04), new THREE.Vector3(0.12, 0.72, -0.03), 0.02, 0.013, seg), () => [0, 0, 0, 0], LEG));
  }
  if (fly || pose === 'wings') parts.push(...wingParts(fine, fly ? 0.95 : 0.99));
  const g = mergeGeometries(parts);
  if (pose === 'chick') {
    const c = g.attributes.color;
    for (let i = 0; i < c.count; i++) {
      const k = 0.3 + 0.25 * c.getY(i);
      c.setXYZ(i, k * 1.02, k * 0.98, k * 0.98);
    }
  }
  g.computeBoundingSphere();
  return g;
}

const BIRD_LIGHT = /* glsl */ `
uniform vec3 uSunCol;
uniform vec3 uAmb;
uniform vec3 uBounce;
vec3 birdLight(vec3 c, vec3 n, vec3 V, float plume, float high) {
  float nl = dot(n, uSunDir);
  float wrap = max((nl + 0.35 * plume) / (1.0 + 0.35 * plume), 0.0);
  float toSun = max(dot(-V, uSunDir), 0.0);
  float rim = pow(1.0 - clamp(abs(dot(n, V)), 0.0, 1.0), 3.0);
  vec3 L = uSunCol * wrap + mix(uBounce, uAmb, n.y * 0.5 + 0.5) * mix(0.75, 1.0, high);
  vec3 col = c * L;
  // light through the feathers, and a bright hem when the sun is behind
  col += c * uSunCol * plume * (0.16 + 0.8 * toSun * toSun) * max(-nl, 0.0) * 0.6;
  col += mix(c, vec3(1.0, 0.8, 0.7), 0.5) * uSunCol * rim * (0.08 + 0.75 * toSun * toSun * toSun);
  return col;
}
`;

const BIRD_VERT = NOISE_GLSL + /* glsl */ `
attribute vec4 aPart;
attribute vec3 color;
attribute vec4 aI; // x, z, turn, size
attribute vec4 aJ; // seed, tone, depth it stands in, stride
uniform float uTime;
uniform float uFeed;
uniform float uWing; // 0 none, 1 held open, 2 flying
attribute vec3 aK;   // flying: height, speed, row width
varying vec3 vC;
varying vec3 vN;
varying vec3 vView;
varying vec3 vW;
varying vec3 vRest;
varying float vPlume;
varying float vTone;
void main() {
  vec3 p = position;
  vec3 n = normal;
  float sd = aJ.x;
  float t = uTime;
  vRest = p;
  if (uWing > 0.5) {
    float w = abs(aPart.z), s = sign(aPart.z);
    if (w > 0.0) {
      float a = uWing > 1.5
        ? 0.18 + 0.62 * sin(t * (6.0 + 1.2 * sd) + sd * 40.0 - w * 1.3) * (0.45 + 0.55 * w)
        : 0.36 + 0.2 * sin(t * 3.4 + sd * 9.0 - w) + 0.12 * w;
      float c = cos(a), q = sin(a);
      float z = abs(p.z) - 0.05;
      p.y += z * q;
      p.z = s * (0.05 + z * c);
      n = vec3(n.x, n.y * c, n.z * c - s * n.y * q);
      n.y = abs(n.y) + 0.05;
    }
  }
  // necks are never quite still; feeding birds sweep their bills from side to side
  float k = aPart.x * aPart.x;
  if (uWing < 1.5) {
    float sway = sin(t * (0.5 + 0.3 * sd) + sd * 50.0) * 0.05 + uFeed * sin(t * (1.5 + sd) + sd * 30.0) * 0.09;
    p.z += k * sway;
    p.x += k * (0.03 * sin(t * (0.37 + 0.2 * sd) + sd * 23.0) + uFeed * 0.03 * sin(t * 0.9 + sd * 12.0));
    p.y += k * 0.012 * sin(t * 0.8 + sd * 71.0) * (1.0 - uFeed);
    // walkers swing their legs
    float walk = aJ.w * t * 1.9 + sd * 6.28;
    float step_ = sin(walk + (aPart.y < 0.0 ? 3.1416 : 0.0)) * abs(aPart.y) * step(0.001, abs(aJ.w));
    p.x += step_ * 0.17;
    p.y += max(cos(walk + (aPart.y < 0.0 ? 3.1416 : 0.0)), 0.0) * abs(aPart.y) * step(0.001, abs(aJ.w)) * 0.06;
  }
  float c = cos(aI.z), q = sin(aI.z);
  p *= aI.w;
  vec3 w = vec3(p.x * c + p.z * q, p.y - aJ.z, p.z * c - p.x * q);
  vN = vec3(n.x * c + n.z * q, n.y, n.z * c - n.x * q);
  w.x += aI.x; w.z += aI.y;
  if (uWing > 1.5) {
    float go = mod(aI.x + t * aK.y, aK.z) - aK.z * 0.5;
    w.x += go - aI.x;
    w.y += aK.x + 0.5 * sin(t * 0.6 + sd * 20.0) + 1.2 * sin(go * 0.03 + aI.y) - 0.9;
  } else {
    float go = (abs(fract(t * aJ.w * 0.012 + sd) * 2.0 - 1.0) - 0.5) * step(0.001, abs(aJ.w));
    w.xz += vec2(c, -q) * 0.0 * go;
  }
  vC = color;
  vPlume = aPart.w;
  vTone = aJ.y;
  vW = w;
  vec4 mv = viewMatrix * vec4(w, 1.0);
  vView = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const BIRD_FRAG = NOISE_GLSL + ATMO_GLSL + BIRD_LIGHT + /* glsl */ `
varying vec3 vC;
varying vec3 vN;
varying vec3 vView;
varying vec3 vW;
varying vec3 vRest;
varying float vPlume;
varying float vTone;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  vec3 V = normalize(cameraPosition - vW);
  if (dot(n, V) < 0.0 && vPlume > 0.9) n = normalize(n - 2.0 * dot(n, V) * V + 1e-4);
  vec3 c = max(vC, 0.0);
  // some birds are nearly white, some deep coral
  float g = min(c.r, min(c.g, c.b));
  if (vC.r > 0.12 && vC.r - vC.g > 0.02) c = mix(mix(c, vec3(1.0, 0.7, 0.66), 0.4), c * vec3(1.0, 0.66, 0.66), vTone);
  float fw = length(fwidth(vRest));
  float near = 1.0 - smoothstep(0.004, 0.016, fw);
  if (near > 0.0) {
    // barbs of the plumage, combed towards the tail
    float f = dsNoise(vec2(vRest.x * 34.0, (vRest.y + abs(vRest.z)) * 130.0)) * 0.6 + dsNoise(vec2(vRest.x * 90.0, (vRest.y - vRest.z) * 260.0)) * 0.4;
    c *= mix(1.0, 0.78 + 0.44 * f, near * step(0.5, vPlume));
  }
  vec3 col = birdLight(c, n, V, vPlume, smoothstep(0.5, 1.1, vW.y));
  gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
}`;

// Upright cards for the crowd: the bird is a handful of rounded strokes.
const CROWD_VERT = /* glsl */ `
attribute vec4 aI; // x, z, size, seed
uniform float uTime;
varying vec2 vQ;
varying float vSeed;
varying vec3 vView;
varying vec3 vW;
void main() {
  vSeed = aI.w;
  vec3 foot = vec3(aI.x + sin(uTime * 0.05 + aI.w * 40.0) * 0.6, 0.0, aI.y);
  vec2 d = cameraPosition.xz - foot.xz;
  d /= max(length(d), 1e-3);
  float face = fract(aI.w * 7.31) < 0.5 ? -1.0 : 1.0;
  vQ = vec2(position.x * face, position.y);
  vec3 w = foot + vec3(d.y * position.x, position.y - 0.1, -d.x * position.x) * aI.z;
  vW = w;
  vec4 mv = viewMatrix * vec4(w, 1.0);
  vView = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const CROWD_FRAG = NOISE_GLSL + ATMO_GLSL + BIRD_LIGHT + /* glsl */ `
varying vec2 vQ;
varying float vSeed;
varying vec3 vView;
varying vec3 vW;
float seg(vec2 p, vec2 a, vec2 b, float r0, float r1) {
  vec2 d = b - a, q = p - a;
  float h = clamp(dot(q, d) / max(dot(d, d), 1e-5), 0.0, 1.0);
  return length(q - d * h) - mix(r0, r1, h);
}
void main() {
  vec2 p = vQ;
  float px = clamp(max(fwidth(p.x), fwidth(p.y)), 1e-4, 0.5);
  float t = uTime * 0.6 + vSeed * 60.0;
  float slim = 0.13 + 0.05 * p.x;
  float body = (length((p - vec2(-0.02, 0.9 + p.x * 0.06)) / vec2(0.32, max(slim, 0.05))) - 1.0) * 0.13;
  float legs = min(seg(p, vec2(0.0, 0.82), vec2(-0.05, 0.0), 0.02, 0.013), seg(p, vec2(0.02, 0.82), vec2(0.05, 0.0), 0.02, 0.013));
  float kind = fract(vSeed * 13.7);
  float neck, head, tip;
  if (kind < 0.55) {
    float s = 0.02 * sin(t);
    neck = min(seg(p, vec2(0.2, 0.92), vec2(0.35, 1.04), 0.05, 0.032), min(seg(p, vec2(0.35, 1.04), vec2(0.27 + s, 1.28), 0.032, 0.03), seg(p, vec2(0.27 + s, 1.28), vec2(0.32 + s, 1.47), 0.03, 0.034)));
    head = seg(p, vec2(0.32 + s, 1.47), vec2(0.43 + s, 1.45), 0.04, 0.026);
    tip = seg(p, vec2(0.44 + s, 1.44), vec2(0.455 + s, 1.38), 0.022, 0.01);
  } else if (kind < 0.88) {
    float s = 0.04 * sin(t * 1.6);
    neck = min(seg(p, vec2(0.2, 0.92), vec2(0.41, 0.86), 0.05, 0.034), seg(p, vec2(0.41, 0.86), vec2(0.38 + s, 0.2), 0.034, 0.03));
    head = seg(p, vec2(0.38 + s, 0.2), vec2(0.3 + s, 0.12), 0.036, 0.024);
    tip = 1.0;
  } else {
    neck = min(seg(p, vec2(0.2, 0.92), vec2(0.34, 1.08), 0.05, 0.034), seg(p, vec2(0.34, 1.08), vec2(0.02, 1.05), 0.034, 0.03));
    head = 1.0;
    tip = 1.0;
  }
  float d = min(min(body, legs), min(neck, min(head, tip)));
  float a = clamp(0.5 - d / px, 0.0, 1.0);
  // far off, a bird is smaller than its pixels: let it thin out instead of sparkling
  a *= mix(1.0, 0.75, smoothstep(0.06, 0.25, px));
  if (a < 0.05) discard;
  vec3 pale = mix(vec3(1.0, 0.72, 0.66), vec3(1.0, 0.36, 0.32), fract(vSeed * 31.7));
  vec3 c = pale;
  float wing = smoothstep(0.05, -0.2, p.x + (p.y - 0.9)) * step(body, px);
  c = mix(c, vec3(1.0, 0.16, 0.12), wing * 0.55);
  if (legs < min(body, min(neck, head))) c = vec3(0.75, 0.24, 0.22);
  if (tip < min(head, neck)) c = vec3(0.02);
  // rounded shading from the outline
  float up = clamp((p.y - 0.9) / 0.13, -1.0, 1.0) * step(body, 0.0) + (1.0 - step(body, 0.0)) * 0.1;
  vec3 V = normalize(cameraPosition - vW);
  vec3 side = vec3(V.z, 0.0, -V.x);
  vec3 n = normalize(vec3(0.0, up, 0.0) + V * 0.7 + side * clamp(p.x * 1.6, -0.6, 0.6) * (fract(vSeed * 7.31) < 0.5 ? -1.0 : 1.0));
  vec3 col = birdLight(c, n, V, 1.0, smoothstep(0.5, 1.1, vW.y));
  gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), a);
}`;

// ---------------------------------------------------------------------------------------------

const RINGS = 10;
const LakeShader = {
  name: 'SodaLake',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTexel: { value: null },
    uSunCol: { value: null }, uAmb: { value: null }, uAlgaeA: { value: null }, uAlgaeB: { value: null }, uAlgaeC: { value: null }, uSalt: { value: null }, uPink: { value: 0.5 }, uOff: { value: null },
    uRing: { value: null },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vec4 mv = viewMatrix * w;
      vViewPos = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform vec3 uSunCol;
    uniform vec3 uAmb;
    uniform vec3 uAlgaeA;
    uniform vec3 uAlgaeB;
    uniform vec3 uAlgaeC;
    uniform vec3 uSalt;
    uniform float uPink;
    uniform vec2 uOff;
    uniform vec4 uRing[${RINGS}];
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    // slow swirls: noise stirred by noise, drawn out along the shore
    vec2 stir(vec2 p) {
      vec2 q = p * vec2(0.021, 0.05) + uOff;
      q += 1.5 * (vec2(dsNoise(q * 0.8 + 3.1), dsNoise(q * 0.8 + 17.7)) - 0.5);
      q += 0.6 * (vec2(dsNoise(q * 2.3 + 9.0), dsNoise(q * 2.3 + 31.0)) - 0.5);
      return q;
    }
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 fwp = fwidth(p);
      float fw = max(fwp.x, fwp.y * 0.5);
      vec2 q = stir(p);
      float n1 = dsNoise(q * 1.6);
      float n2 = dsNoise(q * 3.7 + 5.0);
      float detail = 1.0 - smoothstep(0.3, 2.5, fw);
      // salt lies in curling ribbons, thick in places and only a film in others
      float line = abs(n1 * 0.75 + n2 * 0.25 - 0.5);
      float line2 = abs(dsNoise(q * 2.6 + 40.0) - 0.5);
      float grit = dsNoise(p * 2.3) * 0.5 + dsNoise(p * 7.1) * 0.3 + dsNoise(p * 19.0) * 0.2;
      float ribbon = 0.055 * smoothstep(0.35, 0.75, dsNoise(q * 0.7 + 60.0));
      float s1 = 1.0 - smoothstep(ribbon * 0.35, ribbon + 0.02, line + (grit - 0.5) * 0.045 * detail);
      float s2 = (1.0 - smoothstep(0.0, 0.028, line2 + (grit - 0.5) * 0.03 * detail)) * 0.5 * smoothstep(0.4, 0.7, dsNoise(q * 0.9 + 80.0));
      float crust = clamp(max(s1 * smoothstep(0.004, 0.03, ribbon), s2), 0.0, 1.0);
      // algae: rose, coral and wine, following the same currents
      float a = dsNoise(q * 1.1 + 22.0) * 0.6 + dsNoise(q * 2.9 + 11.0) * 0.4;
      vec3 algae = mix(uAlgaeC, uAlgaeA, smoothstep(0.25, 0.55, a));
      algae = mix(algae, uAlgaeB, smoothstep(0.52, 0.78, a));
      // threads of thicker and thinner bloom combed out by the current
      float comb = dsNoise(vec2(n1 * 9.0 + n2 * 2.0, 3.0)) * 0.6 + dsNoise(vec2(n1 * 21.0 + n2 * 5.0, 9.0)) * 0.4;
      algae *= mix(1.0, 0.55 + 0.9 * comb, 0.3 + 0.7 * detail);
      // breath of wind, and rings round the legs of the nearest birds
      float calm = smoothstep(0.35, 0.7, dsNoise(p * vec2(0.012, 0.035) + uTime * 0.012));
      vec2 rip = (vec2(dsNoise(p * vec2(0.5, 1.6) + vec2(uTime * 0.25, 0.0)), dsNoise(p * vec2(0.45, 1.8) + vec2(4.0, uTime * 0.3))) - 0.5) * (0.25 + 0.75 * calm);
      rip += (vec2(dsNoise(p * vec2(1.9, 5.0) - uTime * 0.4), dsNoise(p * vec2(1.7, 5.4) + 7.0 + uTime * 0.35)) - 0.5) * 0.5 * calm;
      if (dist < 45.0) for (int i = 0; i < ${RINGS}; i++) {
        vec2 d = p - uRing[i].xy;
        float r = length(d);
        float x = r * 9.0 - uTime * 3.0 + uRing[i].z;
        rip += d / max(r, 1e-3) * sin(x) * exp(-r * 1.25) * uRing[i].w * (0.6 + 0.4 * sin(uTime * 0.7 + uRing[i].z));
      }
      float fade = 1.0 / (1.0 + dist * 0.02);
      vec2 st = vUv.xy / max(vUv.w, 1e-4) + rip * vec2(0.014, 0.05) * fade;
      vec3 refl = texture2D(tDiffuse, st).rgb * 0.5;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.3, 1.6)).rgb * 0.25;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.3, -1.6)).rgb * 0.25;
      refl = max(refl, 0.0);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.03 + 0.97 * pow(clamp(1.0 - V.y, 0.0, 1.0), 4.0);
      vec3 light = uSunCol * (0.25 + 0.75 * uSunDir.y) + uAmb;
      vec3 body = algae * light * (0.42 + 0.3 * n2);
      // thick algae dulls the mirror and stains what it shows
      float thick = uPink * (0.55 + 0.45 * smoothstep(0.3, 0.7, a));
      vec3 stain = mix(vec3(1.0), algae * 1.25 + 0.16, thick * 0.75);
      vec3 col = body * (1.0 - fres * (1.0 - 0.45 * thick)) + refl * stain * mix(0.35, 1.0, fres) * (1.0 - 0.25 * thick);
      // crust: matte, granular, wet and dark round its edge
      col *= 1.0 - 0.28 * smoothstep(0.0, 0.35, crust) * (1.0 - smoothstep(0.35, 0.7, crust));
      vec2 e = vec2(0.05, 0.0);
      float relief = 0.0;
      if (detail > 0.01) relief = ((dsNoise((p + uSunDir.xz * 0.06) * 7.1) - dsNoise((p - uSunDir.xz * 0.06) * 7.1)) * 0.9 + (dsNoise((p + uSunDir.xz * 0.02) * 19.0) - dsNoise((p - uSunDir.xz * 0.02) * 19.0)) * 0.6) * detail;
      vec3 salt = uSalt * mix(vec3(1.0), algae + 0.45, 0.22) * (uSunCol * (0.22 + 0.7 * uSunDir.y) * clamp(1.0 - relief, 0.2, 2.2) + uAmb * 0.95) * (0.72 + 0.4 * grit);
      float glintH = dsHash12(floor(p * 38.0));
      salt += uSunCol * step(0.992, glintH) * 1.6 * detail * pow(0.5 + 0.5 * sin(glintH * 900.0 + uTime * 1.4 + cameraPosition.x * 6.0), 8.0);
      col = mix(col, salt, smoothstep(0.3, 0.75, crust) * mix(0.62, 0.92, detail));
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vViewPos), 1.0);
    }`,
};

export default {
  id: 'flamingo-lake',
  title: 'Flamingo Lake',
  subtitle: 'Thousands of flamingos on a mirror of rose and salt',
  swatch: ['#ff9fae', '#6a86c8'],
  seed: 16,

  build({ scene, atmo, rng, noise, renderer, camera }) {
    const M = MOODS[rng.pick(['rose', 'gold', 'noon', 'dusk'])];
    const lite = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const sunDir = sunDirection(...M.sun);
    const ox = rng.range(0, 900);
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.horizon, skyCurve: M.curve, sunDir, sunColor: [M.sunCol[0], M.air], glow: M.glow, horizonGlow: M.hglow,
      fog: { ...M.fog, noise: M.mist ? [0.6, 0.008, 0.25, 0.1] : [0, 0.01, 0, 0] }, clouds: M.clouds, stars: M.night ? 0.28 : 0,
      ...(M.night ? { moon: { dir: sunDirection(-17, 15), color: ['#ffeedd', 2.6], sizeDeg: 1.15, phase: 0.62 } } : {}),
    });
    const lightU = { uSunCol: { value: rgb(M.sunCol) }, uAmb: { value: rgb(M.amb) }, uBounce: { value: rgb(M.bounce) } };

    // ---- far mountains: an old volcano and the long broken wall of a rift
    {
      const NA = 300, NR = 26, A0 = -62 * DEG, A1 = 62 * DEG;
      const peakA = (M.sun[0] > 0 && M.sun[0] < 40 ? -15 : 13) * DEG * (0.8 + 0.4 * rng.next());
      const height = (x, z) => {
        const d = Math.hypot(x, z), a = Math.atan2(x, -z);
        const wall = smoothstep(2500, 4300, d) * (1 - 0.6 * smoothstep(4700, 6200, d));
        let h = wall * (90 + 430 * Math.pow(ridged2(noise, x / 2100 + ox, z / 2100, 6), 1.25)) * (0.55 + 0.45 * fbm2(noise, a * 2.2 + ox, 3.3, 3));
        const px = Math.sin(peakA) * 5000, pz = -Math.cos(peakA) * 5000;
        const r = Math.hypot(x - px, z - pz);
        const g = (noise.noise(x / 420, z / 420 + ox) * 0.6 + noise.noise(x / 170, z / 170) * 0.3) * smoothstep(60, 700, r);
        const az = Math.atan2(z - pz, x - px);
        const gully = (Math.abs(noise.noise(Math.cos(az) * 3.2 + ox, Math.sin(az) * 3.2)) + 0.5 * Math.abs(noise.noise(Math.cos(az) * 7, Math.sin(az) * 7 + ox)) - 0.4) * smoothstep(120, 800, r);
        const cone = 1010 * Math.exp(-Math.pow(r / 1120, 0.92)) * (1 + 0.1 * g + 0.2 * gully) - 270 * Math.exp(-((r / 260) ** 2)) + 16 * noise.noise(x / 150, 4);
        return (Math.max(h, cone) + 20 * noise.noise(x / 260, z / 260) * wall) * smoothstep(2470, 3500, d) - 14;
      };
      const pos = [], col = [], idx = [];
      const rock = lin('#6d5a5e'), scrub = lin('#7a7458'), snow = lin('#f4f2f6');
      const sun = lin(M.sunCol[0], M.sunCol[1] * 0.75), sky = lin(M.amb[0], M.amb[1]);
      for (let j = 0; j <= NR; j++) for (let i = 0; i <= NA; i++) {
        const a = lerp(A0, A1, i / NA), d = lerp(2450, 5900, (j / NR) ** 0.9);
        const x = Math.sin(a) * d, z = -Math.cos(a) * d;
        const h = height(x, z), e = 26;
        const n = new THREE.Vector3(h - height(x + e, z), e, h - height(x, z + e)).normalize();
        pos.push(x, h, z);
        const jag = 60 * noise.noise(x / 300 + 7, z / 300);
        let c = mix3(scrub, rock, smoothstep(60, 260, h + jag));
        c = mix3(c, snow, smoothstep(440, 560, h + jag * 1.3) * smoothstep(0.45, 0.75, n.y) * M.snow);
        const l = Math.max(0, n.dot(sunDir));
        col.push(...[0, 1, 2].map((k) => c[k] * (sun[k] * l + sky[k] * (0.55 + 0.45 * n.y))));
      }
      for (let j = 0; j < NR; j++) for (let i = 0; i < NA; i++) {
        const a = j * (NA + 1) + i, b = a + NA + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      scene.add(new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'RiftWall',
        uniforms: atmo.uniforms,
        vertexShader: `attribute vec3 color; varying vec3 vC; varying vec3 vW; varying vec3 vView;
          void main() { vC = color; vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: NOISE_GLSL + ATMO_GLSL + `varying vec3 vC; varying vec3 vW; varying vec3 vView;
          void main() {
            float g = dsNoise3(vW * vec3(0.011, 0.02, 0.011)) * 0.6 + dsNoise3(vW * vec3(0.03, 0.045, 0.03)) * 0.4;
            gl_FragColor = vec4(atmoFog(max(vC, 0.0) * (0.62 + 0.76 * g), vView), 1.0);
          }`,
        side: THREE.DoubleSide,
      })));
    }

    // ---- the flock
    // an open lane of water winds away from the camera; the birds gather in long rafts on either side
    const lane = (z) => Math.sin(z * 0.03 + 0.6) * 5 * smoothstep(0, -40, z) + z * -0.06;
    const crowdAt = (x, z) => {
      const d = -z;
      const gap = Math.abs(x - lane(z)) / (3.5 + d * 0.07);
      return noise.noise(x * 0.03 + ox, z * 0.075) * 0.55 + noise.noise(x * 0.09, z * 0.2 + ox) * 0.3 + 0.12 - 0.8 * Math.max(0, 1 - gap);
    };
    const groups = { up: [], tall: [], feed: [], sip: [], preen: [], sleep: [], wings: [], chick: [] };
    const taken = [];
    const settle = (x, z, pose, k = 1, yaw = null, room = 0.95) => {
      if (taken.some((o) => Math.hypot(o[0] - x, o[1] - z) < room)) return false;
      taken.push([x, z]);
      groups[pose].push({ x, z, yaw: yaw ?? (rng.next() < 0.5 ? 0 : Math.PI) + rng.range(-0.75, 0.75), k: k * rng.range(0.93, 1.07), seed: rng.next(), tone: rng.next(), sink: rng.range(0.05, 0.16), walk: 0 });
      return true;
    };
    // the few you are standing next to, placed by hand
    const hero = [
      [-4.4, -8.2, 'up', 0.1], [-3.1, -9.6, 'feed', 0.3], [-5.9, -9.8, 'preen', 3.0], [-6.9, -7.6, 'sleep', 0.5], [-2.3, -12.4, 'tall', -0.2], [-10.6, -15.5, 'wings', -1.9], [-7.8, -11.4, 'feed', 2.8],
      [4.6, -9.4, 'sip', 3.3], [6.1, -10.8, 'up', 3.0], [4.7, -12.4, 'wings', -1.25], [7.9, -9.2, 'preen', 0.2], [8.6, -12.2, 'feed', 3.4], [3.5, -14.6, 'up', 2.9],
      [-4.9, -12.9, 'up', 0.35], [-9.6, -9.6, 'tall', 0.2], [10.4, -11.2, 'tall', 3.2], [-6.4, -13.8, 'sip', 0.2], [-8.4, -14.4, 'up', 2.7], [-3.6, -14.9, 'preen', 3.2], [6.7, -14.4, 'feed', 0.3], [8.2, -15.2, 'sleep', 2.9], [2.2, -17.5, 'feed', 2.9], [7.0, -7.0, 'up', 2.85],
    ];
    for (const [x, z, pose, yaw] of hero) settle(x, z, pose, 1, yaw, 0.5);
    settle(5.35, -9.75, 'chick', 0.42, 3.2, 0.3);
    settle(-5.15, -8.35, 'chick', 0.38, 0.2, 0.3);
    const nearCount = taken.length;
    const split = {};
    for (const k in groups) split[k] = groups[k].length;
    const mids = lite ? 120 : 210;
    const poses = ['up', 'up', 'feed', 'feed', 'feed', 'preen', 'sleep', 'tall', 'sip', 'up', 'preen', 'feed'];
    for (let i = 0, n = 0; i < 9000 && n < mids; i++) {
      const d = 15 + 42 * Math.sqrt(rng.next());
      const x = rng.range(-1, 1) * (d * 0.95 + 5);
      if (crowdAt(x, -d) < rng.range(0.0, 0.3)) continue;
      if (settle(x, -d, rng.next() < 0.018 ? 'wings' : rng.pick(poses), 1, null, 0.8)) n++;
    }
    const birdMat = {};
    const mat = (wing, feed) => (birdMat[`${wing}${feed}`] ??= new THREE.ShaderMaterial({
      name: 'Flamingo', uniforms: { ...atmo.uniforms, ...lightU, uWing: { value: wing }, uFeed: { value: feed } }, vertexShader: BIRD_VERT, fragmentShader: BIRD_FRAG, side: THREE.DoubleSide,
    }));
    const addBirds = (geo, list, material, extra = null) => {
      if (!list.length) return;
      const g = new THREE.InstancedBufferGeometry().copy(geo);
      g.setAttribute('aI', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => [b.x, b.z, b.yaw, b.k])), 4));
      g.setAttribute('aJ', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => [b.seed, b.tone, b.sink, b.walk])), 4));
      g.setAttribute('aK', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => extra?.(b) ?? [0, 0, 0])), 3));
      g.instanceCount = list.length;
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
    };
    for (const pose in groups) {
      const m = mat(pose === 'wings' ? 1 : 0, pose === 'feed' || pose === 'sip' ? 1 : 0);
      addBirds(flamingo(pose, true), groups[pose].slice(0, split[pose]), m);
      if (groups[pose].length > split[pose]) addBirds(flamingo(pose, false), groups[pose].slice(split[pose]), m);
    }
    // the thousands
    {
      const n = lite ? 1700 : 3000;
      const a = new Float32Array(n * 4);
      let k = 0;
      for (let i = 0; i < 80000 && k < n; i++) {
        const d = 56 * Math.exp(rng.next() * 2.5);
        const x = rng.range(-1, 1) * (d * 0.95 + 10);
        if (crowdAt(x * 0.6, -d * 0.55) < rng.range(0.0, 0.25)) continue;
        a.set([x, -d, rng.range(0.9, 1.08), rng.next()], k++ * 4);
      }
      const quad = new THREE.PlaneGeometry(1.05, 1.62);
      quad.translate(0.03, 0.79, 0);
      const g = new THREE.InstancedBufferGeometry().copy(quad);
      g.setAttribute('aI', new THREE.InstancedBufferAttribute(a, 4));
      g.instanceCount = k;
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ name: 'FlamingoCrowd', uniforms: { ...atmo.uniforms, ...lightU }, vertexShader: CROWD_VERT, fragmentShader: CROWD_FRAG, side: THREE.DoubleSide, alphaToCoverage: true }));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    // skeins flying low over the rest
    {
      const list = [];
      [[-34, 5.2, 1, 9], [-62, 8.5, -1, 13], [-95, 12, 1, 15], [-140, 9, -1, 14], [-58, 4.4, 1, 8]].forEach(([z, y, dir, n], f) => {
        const start = rng.range(0, 1) * 20 + f * 57;
        const span = 150 + -z * 1.4;
        for (let i = 0; i < n; i++) {
          const arm = i % 2 ? 1 : -1;
          const back = Math.ceil(i / 2) * 1.9 + rng.range(-0.4, 0.4);
          list.push({ x: start - dir * back, z: z + arm * Math.ceil(i / 2) * 1.3, yaw: dir > 0 ? 0 : Math.PI, k: 1.05, seed: rng.next(), tone: rng.range(0.5, 1), sink: 0, walk: 0, y: y + rng.range(-0.3, 0.3), v: dir * (8.2 + f * 0.35), span });
        }
      });
      addBirds(flamingo('fly', true), list.slice(0, 9), mat(2, 0), (b) => [b.y, b.v, b.span]);
      addBirds(flamingo('fly', false), list.slice(9), mat(2, 0), (b) => [b.y, b.v, b.span]);
    }

    // ---- the lake
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const texW = Math.max(256, Math.floor(size.x * 0.6)), texH = Math.max(256, Math.floor(size.y * 0.6));
    const water = new Reflector(new THREE.PlaneGeometry(12000, 9000), { shader: LakeShader, textureWidth: texW, textureHeight: texH, color: 0x000000, clipBias: 0.001, multisample: lite ? 0 : 2 });
    const u = water.material.uniforms;
    for (const key in atmo.uniforms) u[key] = atmo.uniforms[key];
    u.uTexel.value = new THREE.Vector2(1 / texW, 1 / texH);
    u.uSunCol = lightU.uSunCol;
    u.uAmb = lightU.uAmb;
    [u.uAlgaeA.value, u.uAlgaeB.value, u.uAlgaeC.value] = M.algae.map((c) => new THREE.Color(...lin(c)));
    u.uSalt.value = rgb(M.salt);
    u.uPink.value = M.pinkness;
    u.uOff.value = new THREE.Vector2(rng.range(0, 40), rng.range(0, 40));
    u.uRing.value = Array.from({ length: RINGS }, (_, i) => {
      const b = hero[i % hero.length];
      const feeding = b[2] === 'feed' || b[2] === 'sip';
      return new THREE.Vector4(b[0] + (feeding ? Math.cos(b[3]) * 0.38 : 0), b[1] - (feeding ? Math.sin(b[3]) * 0.38 : 0), rng.range(0, 6.28), feeding ? 1.1 : 0.4);
    });
    water.rotation.x = -Math.PI / 2;
    water.position.z = -3500;
    scene.add(water);

    return {
      post: M.post,
      cameraAt(t, pos, target) {
        const tall = smoothstep(1.3, 0.6, camera.aspect);
        const x = Math.sin(t * 0.022) * 2.4 + lerp(0, -1.2, tall);
        pos.set(x, 2.5 + Math.sin(t * 0.031 + 1) * 0.35, -2.0 + Math.sin(t * 0.017) * 1.0);
        target.set(x * 0.45 + lerp(0, -1.0, tall) + Math.sin(t * 0.013 + 0.5) * 1.6, 1.9, -20);
      },
    };
  },
};
