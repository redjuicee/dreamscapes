import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createParticles } from '../particles.js';
import { clamp, fbm2, lerp, lin, makeRng, ridged2, smoothstep, sunDirection } from '../util.js';
import { SHADOW_GLSL, sunShadow, surfaces } from './tulipMills.js';

// The far south, late in the day. A file of penguins comes down from the colony, past the chicks, to the
// edge of the shelf, and drops into the water one by one; others shoot out of it, slide, get up, and
// look as if nothing had happened. Every one of them casts its long shadow, taken afresh each frame.
//
// Units are metres. The snow is about y = 0, the water at SEA. The shelf's edge runs from the right of
// the picture away to the left; penguins face +z before they are turned.

const SEA = -1.25;
const edgeX = (z) => 6.3 + 0.8 * Math.sin(z * 0.27 + 0.6) + 0.35 * Math.sin(z * 0.83 + 1) - 0.0062 * Math.pow(Math.max(-z - 4, 0), 2);
const EDGE_GLSL = /* glsl */ `
float edgeX(float z) { float k = max(-z - 4.0, 0.0); return 6.3 + 0.8 * sin(z * 0.27 + 0.6) + 0.35 * sin(z * 0.83 + 1.0) - 0.0062 * k * k; }
// roughly how far out from the edge, allowing for its slant
float offShore(vec2 p) { float k = max(-p.y - 4.0, 0.0), s = 0.0124 * k; return (p.x - edgeX(p.y)) / sqrt(1.0 + s * s); }
`;

const MOODS = {
  gold: {
    az: -38, el: 10,
    sky: { zenith: '#3f76c0', horizon: '#ffd6a0', ground: '#b0a8b0', skyCurve: 0.7, sunColor: ['#ffb868', 1.7], glow: [0.4, 8, 0, 1], horizonGlow: 0.55 },
    clouds: { cover: 0.4, lit: ['#ffdcb0', 1.2], shade: '#8a96bc', opacity: 0.8 },
    fog: { density: 0.0011, falloff: 0.02, tint: ['#f0c8a8', 0.5] },
    sun: ['#ffbc78', 3.6], skyL: ['#82a4e8', 0.62], bounce: ['#c8b8c8', 0.4],
    water: '#0a5c86', exposure: 0.82, post: [0.26, 0.55, 1.1], drift: 0.5,
    grade: { contrast: 1.12, saturation: 1.12, lift: '#081028', gain: '#fffaf0' },
  },
  rose: {
    az: 30, el: 6,
    sky: { zenith: '#5a7ac0', horizon: '#ffb4a8', ground: '#a8a0b8', skyCurve: 0.85, sunColor: ['#ff9080', 1.5], glow: [0.2, 9, 9, 0.9], horizonGlow: 0.35 },
    clouds: { cover: 0.34, lit: ['#ffb8b0', 1.15], shade: '#8a88c0', opacity: 0.8 },
    fog: { density: 0.0016, falloff: 0.02, tint: ['#f0b4b8', 0.5] },
    sun: ['#ff9c84', 3.2], skyL: ['#8a9ae4', 0.78], bounce: ['#c0a8c8', 0.42],
    water: '#1c4a7a', exposure: 0.84, post: [0.2, 0.55, 1.15], drift: 0.3,
    grade: { contrast: 1.1, saturation: 1.14, lift: '#0c1030', gain: '#fff8f6' },
  },
  snowfall: {
    az: -50, el: 26,
    sky: { zenith: '#8a9cb4', horizon: '#d8dee4', ground: '#b0b8c4', skyCurve: 0.8, sunColor: ['#f0f0f4', 0.4], glow: [0.4, 5, 0, 1], horizonGlow: 0.2 },
    clouds: { cover: 0.7, lit: ['#e4e8ee', 1.0], shade: '#94a4b8', opacity: 0.8 },
    fog: { density: 0.0058, falloff: 0.012, tint: ['#c4ced8', 0.8] },
    sun: ['#f0f0f4', 0.9], skyL: ['#b4c8e4', 0.82], bounce: ['#b8c4d4', 0.5],
    water: '#1a4c60', exposure: 0.92, post: [0.24, 0.6, 1.05], drift: 1.4, flakes: 1,
    grade: { contrast: 1.2, saturation: 1.1, lift: '#0a1424', gain: '#fafcff' },
  },
  aurora: {
    az: -34, el: 24,
    sky: { zenith: '#081230', horizon: '#1c4a68', ground: '#1c2c44', skyCurve: 0.7, sunColor: ['#a0c0f0', 0.2], glow: [0, 9, 0, 1], horizonGlow: 0, stars: 1.0, milkyWay: 0.5, aurora: { strength: 0.85, low: ['#30ff9a', 1], high: ['#7a4cff', 1], distance: 2.5 } },
    clouds: { cover: 0, lit: ['#30405c', 1], shade: '#182440', opacity: 0.5 },
    fog: { density: 0.0012, falloff: 0.02, tint: ['#1c4860', 0.6] },
    sun: ['#b4d0ff', 0.85], skyL: ['#3e8a98', 0.26], bounce: ['#2c5878', 0.14],
    water: '#06263c', exposure: 1.0, post: [0.36, 0.6, 0.95], drift: 0.25, moon: 1,
    grade: { contrast: 1.12, saturation: 1.12, lift: '#040a1c', gain: '#fafffd' },
  },
};

// ---------------------------------------------------------------------------------------------
// The birds

const RINGS = [[0.035, 0.0, 0.1, 0.11], [0.09, 0.0, 0.165, 0.175], [0.2, 0.012, 0.2, 0.212], [0.36, 0.02, 0.207, 0.218], [0.52, 0.018, 0.192, 0.2], [0.67, 0.008, 0.16, 0.166], [0.79, -0.004, 0.118, 0.124], [0.875, -0.004, 0.083, 0.09], [0.935, 0.002, 0.069, 0.079], [0.985, 0.012, 0.07, 0.084], [1.035, 0.02, 0.069, 0.084], [1.085, 0.02, 0.056, 0.069], [1.118, 0.014, 0.033, 0.042], [1.13, 0.01, 0.003, 0.003]];

function penguin(low) {
  const b = builder();
  const black = lin('#15171d'), beak = lin('#22242a'), rose = lin('#e07850'), foot = lin('#26262c');
  b.home();
  const seg = low ? 8 : 18, rings = low ? RINGS.filter((_, i) => [0, 1, 3, 5, 7, 9, 11, 13].includes(i)) : RINGS;
  const P = (j, i) => { const [y, z, rx, rz] = rings[j], a = (i / seg) * 6.28319; return [Math.sin(a) * rx, y, z + Math.cos(a) * rz]; };
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < seg; i++) b.quad(P(j, i), P(j, i + 1), P(j + 1, i + 1), P(j + 1, i), black, 1);
  // the bill, fine and a little bent
  const bill = [[0.092, 1.022, 0.021, 0.019], [0.135, 1.022, 0.014, 0.013], [0.18, 1.012, 0.008, 0.008], [0.214, 0.996, 0.002, 0.003]];
  for (let i = 0; i < 3; i++) {
    const [z0, y0, w0, h0] = bill[i], [z1, y1, w1, h1] = bill[i + 1];
    for (const s of [-1, 1]) {
      b.quad([s * w0, y0, z0], [s * w1, y1, z1], [0, y1 + h1, z1], [0, y0 + h0, z0], beak, 0);
      b.quad([s * w0, y0, z0], [s * w1, y1, z1], [0, y1 - h1, z1], [0, y0 - h0, z0], low ? beak : i === 2 ? beak : rose, 0);
    }
  }
  for (const s of [-1, 1]) {
    // flippers: long, thin, held a little away
    const n = low ? 2 : 6;
    const F = (u, v, side) => {
      const y = 0.76 - 0.43 * u, w = 0.055 * Math.pow(Math.max(Math.sin(Math.PI * Math.min(0.24 + u * 0.7, 1)), 0.05), 0.7);
      return [s * (0.128 + 0.115 * Math.pow(u, 0.7) + side * 0.011 * (1 - u)), y, -0.012 - 0.035 * u + v * w];
    };
    for (let i = 0; i < n; i++) for (const side of low ? [1] : [1, -1]) b.quad(F(i / n, -1, side), F(i / n, 1, side), F((i + 1) / n, 1, side), F((i + 1) / n, -1, side), side > 0 ? black : lin('#c8c8cc'), 6);
    // feet
    if (low) b.quad([s * 0.03, 0.02, -0.02], [s * 0.12, 0.02, -0.02], [s * 0.13, 0.015, 0.16], [s * 0.03, 0.015, 0.16], foot, 5);
    else {
      b.box(s * 0.077, 0.025, 0.05, 0.085, 0.05, 0.13, foot, 5);
      for (const t of [-1, 0, 1]) b.rod([[s * 0.077 + t * 0.026, 0.024, 0.1], [s * 0.077 + t * 0.038, 0.012, 0.185 - Math.abs(t) * 0.015]], 0.016, foot, 5, 0, 5);
    }
  }
  if (!low) { b.quad([-0.055, 0.1, -0.15], [0.055, 0.1, -0.15], [0.03, 0.01, -0.25], [-0.03, 0.01, -0.25], black, 0); b.quad([-0.055, 0.06, -0.12], [0.055, 0.06, -0.12], [0.03, 0.01, -0.25], [-0.03, 0.01, -0.25], black, 0); }
  return mergeVertices(b.geometry());
}

// grey down, thick as a coat: the same shape several times over, each layer a little larger and full of holes
function chick(low) {
  const b = builder();
  const R = [[0.03, 0, 0.1, 0.1], [0.08, 0, 0.165, 0.165], [0.19, 0.004, 0.188, 0.188], [0.31, 0.006, 0.168, 0.168], [0.41, 0.004, 0.118, 0.12], [0.47, 0.008, 0.088, 0.092], [0.53, 0.014, 0.09, 0.096], [0.59, 0.014, 0.08, 0.087], [0.635, 0.01, 0.045, 0.05], [0.65, 0.008, 0.003, 0.003]];
  b.home();
  const seg = low ? 8 : 16, shells = low ? 1 : 5;
  for (let k = 0; k < shells; k++) {
    const out = (k / 4) * 0.034;
    const P = (j, i) => { const [y, z, rx, rz] = R[j], a = (i / seg) * 6.28319, o = out * (j > 5 ? 0.45 : 1); return [Math.sin(a) * (rx + o), y + (j > 7 ? o * 0.7 : 0), z + Math.cos(a) * (rz + o)]; };
    for (let j = 0; j < R.length - 1; j++) for (let i = 0; i < seg; i++) b.quad(P(j, i), P(j, i + 1), P(j + 1, i + 1), P(j + 1, i), [k / 4, 1, 1], 2);
  }
  const beak = lin('#1c1c20');
  b.quad([-0.016, 0.535, 0.1], [0.016, 0.535, 0.1], [0, 0.522, 0.152], [0, 0.522, 0.152], beak, 0);
  for (const s of [-1, 1]) b.quad([s * 0.016, 0.535, 0.1], [0, 0.522, 0.152], [0, 0.55, 0.1], [0, 0.55, 0.1], beak, 0);
  for (const s of [-1, 1]) {
    b.box(s * 0.06, 0.02, 0.06, 0.06, 0.04, 0.12, lin('#2a2a30'), 5);
    if (!low) for (const side of [1, 2]) for (let i = 0; i < 3; i++) { const F = (u, v) => [s * (0.17 + 0.05 * u + side * 0.006), 0.36 - 0.2 * u, -0.01 + v * 0.05 * (1 - 0.45 * u)]; b.quad(F(i / 3, -1), F(i / 3, 1), F((i + 1) / 3, 1), F((i + 1) / 3, -1), [0.4, 1, 1], 6); }
  }
  return mergeVertices(b.geometry());
}

const LIVELY = /* glsl */ `
  // instance colour carries the bird: phase, what it is doing (0 stands, 1 walks, 2 lies), its own tone
  #ifdef USE_INSTANCING_COLOR
  {
    float ph = instanceColor.r * 6.28318, mode = instanceColor.g;
    float walk = step(0.5, mode) * step(mode, 1.5), lie = step(1.5, mode), stand = 1.0 - walk - lie;
    float w = uTime * 5.2 + ph * 7.0;
    float s = sign(p.x);
    if (aInfo.x > 4.5 && aInfo.x < 5.5) {
      float up = max(sin(w) * s, 0.0);
      p.y += walk * up * 0.055;
      p.z += walk * cos(w) * s * -0.06;
    } else {
      float roll = walk * 0.13 * sin(w) + stand * 0.018 * sin(uTime * 0.7 + ph);
      float c = cos(roll), q = sin(roll);
      p.xy = vec2(c * p.x + q * p.y, -q * p.x + c * p.y);
      n.xy = vec2(c * n.x + q * n.y, -q * n.x + c * n.y);
      p.z += p.y * (0.03 * walk * sin(w * 2.0) + 0.02 * stand * sin(uTime * 0.5 + ph * 3.0));
      if (aInfo.x > 5.5 && aInfo.x < 6.5) {
        float beat = walk * (0.05 + 0.03 * sin(w)) + lie * (0.05 + 0.05 * sin(uTime * 7.0 + ph)) + stand * 0.12 * smoothstep(0.93, 1.0, sin(uTime * 0.37 + ph * 5.0)) * (1.0 + sin(uTime * 17.0));
        p.x += s * beat * clamp((TOP_ - 0.36 - p.y) * 2.2, 0.0, 1.0);
      }
      // the head turns, stops, turns again
      float h = smoothstep(TOP_ * 0.72, TOP_ * 0.86, p.y);
      float k = uTime * 0.21 + ph * 3.0, a0 = sin(floor(k) * 12.9 + ph * 9.0), a1 = sin((floor(k) + 1.0) * 12.9 + ph * 9.0);
      float look = (stand * 0.85 + walk * 0.25) * mix(a0, a1, smoothstep(0.8, 1.0, fract(k))) * h;
      float cl = cos(look), sl = sin(look);
      p.xz = vec2(cl * p.x + sl * p.z, -sl * p.x + cl * p.z);
      n.xz = vec2(cl * n.x + sl * n.z, -sl * n.x + cl * n.z);
    }
    vTint = vec3(1.0, 1.0, instanceColor.b);
  }
  #endif`;

const PLUMAGE = /* glsl */ `
  if (!gl_FrontFacing && (kind == 1.0 || kind == 2.0)) discard; // the far side of a closed body
  float own = vTint.b;
  c = vC;
  glow = vec3(0.0);
  gloss = 0.1; tight = 20.0;
  if (kind == 1.0) {
    vec3 q = vL;
    float f = q.z / max(length(q.xz), 1e-3);             // 1 in front, -1 behind
    float y = q.y;
    vec3 back = mix(vec3(0.035, 0.042, 0.058), vec3(0.1, 0.115, 0.145), 0.5 * dsNoise(vec2(atan(q.x, abs(q.z) < 1e-4 ? 1e-4 : q.z) * 14.0, y * 30.0)));
    vec3 white = mix(vec3(0.82, 0.8, 0.77), vec3(0.7, 0.68, 0.64), dsNoise(vec2(q.x * 60.0, y * 24.0)) * 0.5);
    // cream and gold high on the breast
    white = mix(white, vec3(1.0, 0.62, 0.14), smoothstep(0.64, 0.86, y) * 0.95);
    float belly = smoothstep(0.02, 0.14, f - 0.22 * smoothstep(0.55, 0.8, y));
    float throat = 1.0 - smoothstep(0.868, 0.888, y + 0.03 * (1.0 - f));
    c = mix(back, white, belly * throat);
    // the dark band that comes round from the shoulder
    c = mix(c, vec3(0.02, 0.022, 0.03), (1.0 - smoothstep(0.03, 0.075, abs(f - 0.14 - 0.22 * smoothstep(0.55, 0.8, y)))) * throat * smoothstep(0.3, 0.6, y));
    if (y > 0.86) {
      c = mix(c, vec3(0.018, 0.02, 0.028), 1.0 - belly * throat);
      // the bright comma behind the ear
      vec2 e = vec2((f + 0.12) * 0.09, y - 0.965 - 0.03 * f);
      float ear = 1.0 - smoothstep(0.028, 0.048, length(e * vec2(1.0, 0.8)) + 0.012 * dsNoise(q.zy * 90.0));
      float down = (1.0 - smoothstep(0.02, 0.05, abs(f + 0.02 - (0.93 - y) * 2.6) * 0.09)) * smoothstep(0.85, 0.88, y) * (1.0 - smoothstep(0.93, 0.95, y));
      c = mix(c, mix(vec3(1.0, 0.62, 0.1), vec3(1.0, 0.8, 0.42), clamp((0.98 - y) * 9.0, 0.0, 1.0)), max(ear, down));
      // an eye, just caught by the light
      float eye = length(vec2(q.z - 0.062, y - 1.047));
      c = mix(c, vec3(0.12, 0.08, 0.06), 1.0 - smoothstep(0.009, 0.011, eye));
      gloss = mix(gloss, 1.0, 1.0 - smoothstep(0.009, 0.011, eye));
    }
    c *= 0.9 + 0.2 * own;
  } else if (kind == 2.0) {
    vec3 q = vL;
    float a = atan(q.x, abs(q.z) < 1e-4 ? 1e-4 : q.z), lay = vC.x;
    // strands: the further out the layer, the fewer are left
    vec2 cell = vec2(a * 21.0 + 1.5 * dsNoise(vec2(a * 7.0, q.y * 40.0)), q.y * 105.0);
    float hair = dsHash12(floor(cell) + 7.0) * (1.0 - 0.9 * length(fract(cell) - 0.5));
    if (lay > 0.01 && hair < lay * 0.62 + 0.14) discard;
    vec3 down = mix(vec3(0.3, 0.31, 0.34), vec3(0.62, 0.62, 0.64), lay * 0.75 + 0.25 * dsNoise(vec2(a * 4.0, q.y * 11.0)));
    float head = smoothstep(0.415, 0.445, q.y);
    vec3 e = vec3(abs(q.x), q.y - 0.535, q.z - 0.014);
    // black cap, white spectacles
    float mask = smoothstep(0.3, 0.5, e.x / max(length(e), 1e-3) * 0.9 + 0.35 * e.z / max(length(e), 1e-3)) * (1.0 - smoothstep(0.022, 0.04, e.y)) * smoothstep(-0.35, 0.1, e.z / max(length(e), 1e-3));
    c = mix(down, mix(vec3(0.02, 0.021, 0.026), vec3(0.86, 0.86, 0.85), mask), head);
    float eye = length(vec2(q.z - 0.066, q.y - 0.548));
    if (head > 0.5) c = mix(c, vec3(0.008), 1.0 - smoothstep(0.011, 0.014, eye));
    c *= (0.55 + 0.6 * lay) * (0.88 + 0.24 * own);
    gloss = 0.0; thin = 0.45;
  } else if (kind == 6.0) { gloss = 0.16; if (TOP_ < 0.9) { c = vec3(0.4, 0.4, 0.43) * (0.7 + 0.5 * dsNoise(vP.xy * 60.0 + vP.z * 40.0)); gloss = 0.0; } }
  // low light catches the outline
  float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0) * pow(max(dot(-V, uSunDir), 0.0), 2.0);
  glow = uSunC * rim * (kind == 2.0 ? 0.24 : 0.16) * smoothstep(0.05, 0.5, vP.y - SEA_ + 0.2);
  ao = 0.55 + 0.45 * smoothstep(0.0, 0.45, vL.y);`;

const LIT = 'float sunny = sunShadow(vP, N);';

// ---------------------------------------------------------------------------------------------

export default {
  id: 'penguin-shore',
  title: 'Penguin Shore',
  subtitle: 'In single file to the edge of the ice, and in',
  swatch: ['#8ac0e8', '#ffb868'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['gold', 'rose', 'snowfall', 'aurora'])];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    const L = sunDirection(M.az + rng.range(-2, 2), M.el);
    atmo.set({ ...M.sky, sunDir: L, fog: { base: 0, ...M.fog }, clouds: { ...M.clouds, scale: 1.1, height: 0.15, wind: [0.004, 0.0012] }, ...(M.moon ? { moon: { dir: sunDirection(-31, 15), color: ['#f0f4ff', 1.3], sizeDeg: 0.8 } } : {}) });
    const v3 = (c) => new THREE.Vector3(...c);
    const n2 = (x, z) => noise.noise(x, z);

    const ground = (x, z) => {
      const d = edgeX(z) - x; // how far in from the edge
      const up = smoothstep(13, 62, d) * 6.5 + 0.07 * Math.max(d - 62, 0);
      return 0.26 * n2(x * 0.075, z * 0.075) * smoothstep(0, 6, d) + 0.09 * n2(x * 0.24, z * 0.24 + 5) + up * (0.85 + 0.3 * n2(x * 0.02, z * 0.02 + 9)) - 0.1 * (1 - smoothstep(0, 0.7, d));
    };

    // the way down from the colony: past us, and off the edge
    const line = new THREE.CatmullRomCurve3([[-33, -66], [-25, -47], [-13.5, -33], [-8.2, -20], [-5.4, -11.8], [-0.9, -7.8], [2.9, -6.6], [edgeX(-6.2) - 0.2, -6.2]].map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
    const LEN = line.getLength();
    const N_ = 400, way = Array.from({ length: N_ + 1 }, (_, i) => { const p = line.getPointAt(i / N_); return [p.x, p.z]; });
    const along = (s) => { const f = clamp(s / LEN, 0, 1) * N_, i = Math.min(Math.floor(f), N_ - 1), k = f - i, a = way[i], b = way[i + 1]; return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), Math.atan2(b[0] - a[0], b[1] - a[1])]; };
    const offWay = (x, z) => { let d = 1e9; for (let i = 0; i <= N_; i += 4) d = Math.min(d, (x - way[i][0]) ** 2 + (z - way[i][1]) ** 2); return Math.sqrt(d); };

    const shadow = sunShadow(renderer, { sunDir: L, center: [-3, 0, -8], half: [21, 19], depth: 160, size: COARSE ? 1024 : 2048, soft: 2.2, bias: 0.035 });
    const shared = { ...shadow.uniforms, uSunC: { value: v3(lin(...M.sun)) }, uSkyC: { value: v3(lin(...M.skyL)) }, uBounceC: { value: v3(lin(...M.bounce)) } };

    // -------------------------------------------------------------------------------------- the snow
    {
      const U = 110, V = 130, pos = [], nor = [], col = [], idx = [];
      for (let j = 0; j <= V; j++) {
        const z = 12 - 5.5 * (j / V) * 12 - 330 * Math.pow(j / V, 4);
        for (let i = 0; i <= U; i++) {
          const x = edgeX(z) - (i === 0 ? 0 : 0.25 * i + 210 * Math.pow(i / U, 3.4)), y = ground(x, z), e = 0.3;
          const nx = ground(x - e, z) - ground(Math.min(x + e, edgeX(z)), z), nz = ground(x, z - e) - ground(x, z + e), l = Math.hypot(nx, 2 * e, nz);
          pos.push(x, y, z); nor.push(nx / l, (2 * e) / l, nz / l);
          col.push(z > -75 && x > -45 ? 1 - smoothstep(0.25, 1.1, offWay(x, z)) : 0, 1, 1);
          if (i < U && j < V) { const k = j * (U + 1) + i; idx.push(k, k + U + 1, k + 1, k + 1, k + U + 1, k + U + 2); }
        }
      }
      const g = new THREE.BufferGeometry(), n = pos.length / 3;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      g.setIndex(idx);
      const m = new THREE.Mesh(g, surfaces(atmo, {
        name: 'Snow', uniforms: shared, light: LIT,
        pars: SHADOW_GLSL + EDGE_GLSL + /* glsl */ `
          // sastrugi: the wind has cut the crust into long tongues, steep on one side
          float carve(vec2 p) {
            vec2 q = vec2(dot(p, vec2(0.83, 0.56)), dot(p, vec2(-0.56, 0.83)));
            q.y += 0.5 * dsNoise(q * vec2(0.22, 0.5));
            float a = dsNoise(q * vec2(0.34, 1.5)), b = dsNoise(q * vec2(0.9, 3.7) + 5.0);
            float r = smoothstep(0.42, 0.7, a) * 0.6 + smoothstep(0.45, 0.8, b) * 0.26 * (0.4 + a);
            return r + 0.1 * dsNoise(q * vec2(3.0, 9.0));
          }`,
        code: /* glsl */ `
          vec2 p = vP.xz;
          float px = max(length(fwidth(p)), 1e-4), fine = 1.0 - smoothstep(0.08, 0.5, px);
          float e = 0.05 + px * 0.6, trod = clamp(vC.r * (0.7 + 0.8 * dsNoise(p * 2.6)), 0.0, 1.0);
          float h = carve(p);
          vec2 g = vec2(carve(p + vec2(e, 0.0)) - h, carve(p + vec2(0.0, e)) - h) / e;
          N += vec3(-g.x, 0.0, -g.y) * 0.2 * (1.0 - 0.8 * trod) * (0.25 + 0.75 * fine);
          // trampled where they walk: a groove full of prints
          if (trod > 0.0) {
            vec2 q = p * 5.6;
            vec2 id = floor(q), f = fract(q) - 0.5 - (vec2(dsHash12(id), dsHash12(id + 3.0)) - 0.5) * 0.5;
            float d = length(f * vec2(1.0, 0.75));
            float dent = 1.0 - smoothstep(0.16, 0.34, d);
            N.xz += f * dent * 2.2 * trod * fine;
            c *= 1.0 - 0.2 * dent * trod * fine;
          }
          N += vec3(dsNoise(p * 21.0) - 0.5, 0.0, dsNoise(p * 21.0 + 7.0) - 0.5) * 0.2 * fine + vec3(dsNoise(p * 70.0) - 0.5, 0.0, dsNoise(p * 70.0 + 7.0) - 0.5) * 0.3 * (1.0 - smoothstep(0.004, 0.016, px));
          c = vec3(0.86, 0.885, 0.92) * (0.88 + 0.16 * h + 0.05 * dsNoise(p * 9.0));
          c = mix(c, c * vec3(0.86, 0.85, 0.84), trod * 0.7);
          c = mix(c, vec3(0.7, 0.68, 0.62), 0.35 * smoothstep(18.0, 40.0, edgeX(vP.z) - vP.x) * smoothstep(0.5, 0.7, dsNoise(p * 0.7)) * step(-90.0, vP.z)); // the colony's ground is not so clean
          thin = 0.22;
          ao = 0.92 + 0.12 * h;
          // glints: single crystals that happen to face you
          vec2 k = floor(p * 60.0);
          float tw = dsHash12(k + floor(dot(V.xz, vec2(40.0, 23.0))));
          glow = uSunC * step(0.9965, tw) * (1.0 - smoothstep(0.006, 0.02, px)) * 0.8 * max(dot(vec3(0.0, 1.0, 0.0), uSunDir) + 0.1, 0.0) * 4.0;`,
      }));
      m.frustumCulled = false;
      m.renderOrder = -1;
      scene.add(m);
      shadow.keep(m);
    }

    // ------------------------------------------------------------------ the edge of the shelf, and floes
    const ice = surfaces(atmo, {
      name: 'Ice', uniforms: shared, light: LIT, pars: SHADOW_GLSL,
      code: /* glsl */ `
        // snow on top, then old blue ice in bands, green where the sea has been at it
        float y = vP.y - (${SEA.toFixed(2)}), tall = max(vC.x * 100.0, 0.5);
        vec2 u = vec2(vP.x * 0.8 + vP.z * 0.6, vP.y);
        float s = 3.0 / tall;
        float band = dsNoise(vec2(u.x * 0.25 * s, u.y * 3.0 * s)) * 0.6 + dsNoise(vec2(u.x * 0.8 * s, u.y * 9.0 * s)) * 0.4;
        float flute = dsNoise(vec2(u.x * 5.0 * s, u.y * 0.7 * s)) * 0.6 + dsNoise(vec2(u.x * 13.0 * s, u.y * 1.6 * s)) * 0.4;
        float crack = 1.0 - smoothstep(0.0, 0.035, abs(dsNoise(vec2(u.x * 1.1 * s + band, u.y * 0.35 * s)) - 0.5));
        vec3 snow = vec3(0.86, 0.885, 0.92);
        vec3 blue = mix(vec3(0.16, 0.44, 0.68), vec3(0.62, 0.8, 0.9), smoothstep(0.25, 0.8, band * 0.6 + 0.4 * flute));
        blue = mix(blue, vec3(0.06, 0.32, 0.52), crack * 0.75);
        blue = mix(vec3(0.05, 0.36, 0.42), blue, smoothstep(0.0, 0.35 + 0.03 * tall, y));
        float cap = smoothstep(0.62, 0.8, N.y + (flute - 0.5) * 0.2);
        cap = max(cap, smoothstep(0.78, 0.9, y / tall + (flute - 0.5) * 0.18) * 0.85);
        c = mix(blue, snow, cap);
        N += vec3(flute - 0.5, 0.0, band - 0.5) * 1.0 * (1.0 - cap);
        // light goes in and comes out again bluer
        glow = blue * vec3(0.4, 0.8, 1.0) * (uSkyC * 0.22 + uSunC * 0.035) * (1.0 - cap);
        thin = 0.35; gloss = 0.32 * (1.0 - cap); tight = 40.0;`,
    });
    {
      const b = builder();
      b.home();
      const Z = [], n = 190;
      for (let i = 0; i <= n; i++) Z.push(12 - 26 * (i / n) - 330 * Math.pow(i / n, 3));
      const cs = [0.0125, 1, 1], rows = 5;
      const p = (i, j) => {
        const z = Z[i], v = j / rows, top = ground(edgeX(z), z);
        const out = 0.06 + 0.1 * Math.sin(v * 2.6) - 0.42 * smoothstep(0.55, 0.85, v) + (0.16 * n2(z * 0.9, v * 2) + 0.07 * n2(z * 3.1, v * 4)) * smoothstep(0, 0.3, v);
        return [edgeX(z) + out, lerp(top + 0.004, SEA - 0.35, v), z + 0.1 * n2(z * 1.7, v * 3 + 8) * smoothstep(0, 0.3, v)];
      };
      for (let i = 0; i < n; i++) for (let j = 0; j < rows; j++) b.quad(p(i, j), p(i, j + 1), p(i + 1, j + 1), p(i + 1, j), cs, 0);
      // icicles under the lip
      for (let i = 0; i < 90; i++) { const z = 3 - 30 * Math.pow(small.next(), 1.3), x = edgeX(z) + 0.09, y = ground(x, z) - 0.12, l = small.range(0.08, 0.34); b.at(x, y - l, z); b.lathe(0, 0, 0, [[0.002, 0], [0.02, l * 0.8], [0.03, l]], 5, cs, 0); }
      b.home();
      const slab = (cx, cz, rx, rz, h, turn) => {
        const K = 11, ring = (k, y, f) => { const a = (k / K) * 6.28319, e = f * (0.82 + 0.3 * n2(Math.cos(a) * 1.3 + cx, Math.sin(a) * 1.3 + cz)), X = Math.cos(a) * rx * e, W = Math.sin(a) * rz * e; return [cx + X * Math.cos(turn) - W * Math.sin(turn), y, cz + X * Math.sin(turn) + W * Math.cos(turn)]; };
        for (let k = 0; k < K; k++) {
          b.quad(ring(k + 1, SEA - 0.2, 0.93), ring(k, SEA - 0.2, 0.93), ring(k, SEA + h, 1), ring(k + 1, SEA + h, 1), [h / 100, 1, 1], 0);
          b.quad(ring(k + 1, SEA + h, 1), ring(k, SEA + h, 1), [cx, SEA + h + 0.04, cz], [cx, SEA + h + 0.04, cz], [h / 100, 1, 1], 0);
        }
      };
      for (let i = 0; i < 46; i++) {
        const z = 2 - 130 * Math.pow(small.next(), 1.2), off = 3.4 + (4 + -z * 0.45) * small.next(), k = small.range(0.35, 1.5) * (1 + -z * 0.018);
        if (z > -20 && off < 5) continue;
        slab(edgeX(z) + off, z, k, k * small.range(0.6, 1), small.range(0.1, 0.26) * (1 + -z * 0.01), small.next() * 3);
      }
      // the tabular bergs: broken off some great shelf, flat as tables
      const berg = (cx, cz, w, d, h, turn, seed) => {
        const K = 72, R = 6, C = Math.cos(turn), S = Math.sin(turn);
        const pt = (k, j) => {
          const a = (k / K) * 6.28319, c = Math.cos(a), s2 = Math.sin(a), e = 0.32, v = j / R;
          const f = 1 + 0.2 * n2(c * 1.7 + seed, s2 * 1.7) + 0.09 * n2(c * 5 + seed, s2 * 5) + 0.04 * n2(c * 14 + seed, s2 * 14 + v) + 0.05 * (1 - v) - 0.05 * smoothstep(0.75, 1, 1 - v) * 0.6;
          const X = Math.sign(c) * Math.pow(Math.abs(c), e) * w * f, W = Math.sign(s2) * Math.pow(Math.abs(s2), e) * d * f;
          return [cx + X * C - W * S, SEA - 1 + (h + 1 + h * (0.12 * n2(c * 2 + seed, s2 * 2 + 4) + 0.05 * n2(c * 11 + seed, s2 * 11))) * v, cz + X * S + W * C];
        };
        const cc = [h / 100, 1, 1];
        for (let k = 0; k < K; k++) {
          for (let j = 0; j < R; j++) b.quad(pt(k + 1, j), pt(k, j), pt(k, j + 1), pt(k + 1, j + 1), cc, 0);
          b.quad(pt(k + 1, R), pt(k, R), [cx, SEA + h * 1.04, cz], [cx, SEA + h * 1.04, cz], cc, 0);
        }
      };
      for (const [x, z, w, d, h, t] of [[46, -168, 21, 15, 21, 0.5], [18, -250, 11, 9, 15, 1.1], [150, -300, 40, 26, 30, -0.35], [-22, -470, 46, 26, 36, 0.5], [62, -640, 60, 34, 46, -0.3], [330, -620, 60, 40, 44, 0.3], [185, -900, 95, 50, 58, 0.35], [-170, -900, 80, 60, 52, 0.4]]) berg(x, z, w, d, h, t, small.range(0, 90));
      const m = new THREE.Mesh(b.geometry(), ice);
      m.frustumCulled = false;
      scene.add(m);
    }
    scene.add(mountains(atmo, noise, M, L));

    // ------------------------------------------------------------------------------------- the birds
    const hide = [];
    {
      const coat = (top) => surfaces(atmo, { name: 'Plumage', uniforms: shared, pars: SHADOW_GLSL, light: LIT, vert: LIVELY.replaceAll('TOP_', top.toFixed(3)), code: PLUMAGE.replaceAll('TOP_', top.toFixed(3)).replaceAll('SEA_', '0.0') });
      const adultMat = coat(1.13), chickMat = coat(0.65);
      const fine = penguin(false), rough = penguin(true), down = chick(false), downRough = chick(true);
      const o = new THREE.Object3D(), col = new THREE.Color();
      // a flock, and its stand-in for the shadow camera
      const flock = (geo, low, mat, n, cast = true) => {
        const m = new THREE.InstancedMesh(geo, mat, n);
        m.frustumCulled = false;
        m.renderOrder = -2; // birds first, then what they hide
        m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
        scene.add(m);
        hide.push(m);
        if (cast) {
          const s = new THREE.InstancedMesh(low, mat, n);
          s.instanceMatrix = m.instanceMatrix;
          s.instanceColor = m.instanceColor;
          s.frustumCulled = false;
          shadow.stage.add(s);
        }
        return m;
      };
      const put = (m, i, x, y, z, yaw, k, pitch = 0, rollY = 0) => {
        o.position.set(x, y, z);
        o.rotation.set(pitch, yaw, rollY, 'YXZ');
        o.scale.setScalar(k);
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
      };
      const mode = (m, i, phase, what, own) => m.instanceColor.setXYZ(i, phase, what, own);

      // the colony on the hillside
      const far = [];
      for (let tries = 0; tries < 9000 && far.length < (COARSE ? 220 : 400); tries++) {
        const a = small.next() * 6.28, r = Math.sqrt(small.next()), x = -31 + Math.cos(a) * r * 27, z = -50 + Math.sin(a) * r * 27;
        if (offWay(x, z) < 1.3 || z > -24 || n2(x * 0.1, z * 0.1 + 40) < -0.25 || far.some((q) => (q[0] - x) ** 2 + (q[1] - z) ** 2 < 0.7)) continue;
        far.push([x, z]);
      }
      const crowd = flock(rough, rough, adultMat, far.length, false);
      far.forEach(([x, z], i) => { put(crowd, i, x, ground(x, z) - 0.02, z, small.next() * 6.28, small.range(0.92, 1.08)); mode(crowd, i, small.next(), 0, small.next()); });

      // those who stand about near by, and the chicks
      const still = [[-1.75, -0.35, 2.7], [-5.0, -4.3, 0.4], [-5.9, -1.6, 1.2], [-2.6, -5.0, -0.5], [4.7, -10.6, 1.3], [5.5, -12.0, 0.8], [3.7, -12.6, 2.0], [5.2, -14.2, 1.7], [1.2, -14.5, -0.4], [0.2, -15.3, 0.7], [6.1, -3.2, 0.9], [5.2, -2.4, -0.7]];
      for (let tries = 0; tries < 2000 && still.length < (COARSE ? 26 : 46); tries++) { const x = small.range(-21, 1), z = small.range(-34, -12); if (offWay(x, z) > 1.4 && n2(x * 0.16, z * 0.16 + 20) > 0.12 && Math.hypot(x + 11.5, z + 14) > 2.4 && !still.some((q) => Math.hypot(q[0] - x, q[1] - z) < 1)) still.push([x, z, small.next() * 6.28]); }
      const near = flock(fine, rough, adultMat, still.length);
      still.forEach(([x, z, yaw], i) => { put(near, i, x, ground(x, z) - 0.015, z, yaw, small.range(0.95, 1.07), i === 0 ? 0.1 : 0); mode(near, i, small.next(), 0, small.next()); });
      const babes = [[-1.35, 0.3, -2.4], [-1.0, -0.5, 0.6]];
      for (const [cx, cz, R, n] of [[-3.75, -2.2, 1.0, COARSE ? 9 : 15], [-11.5, -14, 1.5, COARSE ? 8 : 16]]) for (let k = 0, tries = 0; k < n && tries < 900; tries++) {
        const a = small.next() * 6.28, r = R * Math.sqrt(small.next()), x = cx + Math.cos(a) * r * 1.15, z = cz + Math.sin(a) * r;
        if (babes.some((q) => Math.hypot(q[0] - x, q[1] - z) < 0.37)) continue;
        babes.push([x, z, small.next() < 0.75 ? Math.atan2(cx - x, cz - z) + small.range(-0.7, 0.7) : small.next() * 6.28]);
        k++;
      }
      const chicks = flock(down, downRough, chickMat, babes.length);
      babes.forEach(([x, z, yaw], i) => { put(chicks, i, x, ground(x, z) - 0.015, z, yaw, small.range(0.85, 1.18)); mode(chicks, i, small.next(), 0, small.next()); });

      // the file, one behind the other; the tobogganers; the ones who come out of the sea
      const PACE = 0.42, GAP = 1.22, walkers = Math.ceil((LEN + 0.5) / GAP), slides = 6, leaps = 7;
      const LOOP = walkers * GAP, moving = flock(fine, rough, adultMat, walkers + slides + leaps);
      const odd = Array.from({ length: walkers + slides + leaps }, () => ({ p: small.next(), k: small.range(0.95, 1.06), side: small.range(-0.13, 0.13), j: small.range(-0.2, 0.2), own: small.next() }));
      const track = new THREE.CatmullRomCurve3([[-24, -42], [-15, -34.5], [-6, -25], [0, -19.5], [edgeX(-17.5), -17.5]].map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal'), TLEN = track.getLength(), tp = new THREE.Vector3(), tq = new THREE.Vector3();
      const LEAP = 25, spots = Array.from({ length: leaps }, (_, i) => -9.4 - i * 1.18 + small.range(-0.25, 0.25));
      const splashes = [];
      // seconds after leaving the edge: out, over, and in
      const dive = (k) => [1.25 * k, 1.15 * k - 4.9 * k * k, lerp(0.1, 2.5, smoothstep(0, 0.7, k))];
      const IN = 0.63; // it takes this long to reach the water
      splashes.push([edgeX(-6.2) + 0.75, -6.2, GAP / PACE, LEN / PACE + IN, 1]);
      splashes.push([edgeX(-17.5) + 1.4, -17.5, 5.6, 0, 1.1]); // set right below
      spots.forEach((z, i) => { const t0 = -((i * 0.618) % 1) * LEAP; splashes.push([edgeX(z) + 2.2, z, LEAP, t0 + 0.06, 1.15], [edgeX(z) + 0.8, z, LEAP, t0 + 18.1 + IN, 1]); });
      const SL = slides * 5.6; // the round of a tobogganer
      splashes[1][3] = TLEN / 2.6 + 0.55;
      addUpdater((t) => {
        for (let i = 0; i < walkers; i++) {
          const q = odd[i], s = (((t * PACE + i * GAP) % LOOP) + LOOP) % LOOP;
          const born = smoothstep(0, 1.5, s);
          if (s <= LEN) {
            const [x, z, yaw] = along(s), sw = q.side * Math.min(1, (LEN - s) * 0.5);
            const X = x + Math.cos(yaw) * sw, Z = z - Math.sin(yaw) * sw;
            const lean = 0.07 + 0.25 * (1 - smoothstep(0, 0.5, LEN - s));
            put(moving, i, X, ground(X, Z) - 0.012, Z, yaw + 0.06 * Math.sin(t * 0.8 + q.p * 30), q.k * Math.max(born, 0.01), lean);
            mode(moving, i, q.p, 1, q.own);
          } else {
            const k = (s - LEN) / PACE, [dx, dy, tilt] = dive(k);
            const gone = k > 0.95;
            put(moving, i, edgeX(-6.2) - 0.2 + dx, ground(edgeX(-6.2) - 0.2, -6.2) + dy, -6.2, Math.PI / 2, gone ? 0.0001 : q.k, tilt);
            mode(moving, i, q.p, 2, q.own);
          }
        }
        for (let i = 0; i < slides; i++) {
          const n = walkers + i, q = odd[n], a = (((t - i * 5.6) % SL) + SL) % SL, s = a * 2.6;
          mode(moving, n, q.p, 2, q.own);
          if (s < TLEN) {
            track.getPointAt(s / TLEN, tp); track.getPointAt(Math.min(1, s / TLEN + 0.01), tq);
            const yaw = Math.atan2(tq.x - tp.x || 1e-3, tq.z - tp.z), y = ground(tp.x, tp.z), y2 = ground(tp.x + Math.sin(yaw), tp.z + Math.cos(yaw));
            put(moving, n, tp.x - Math.sin(yaw) * 0.5, y + 0.2 + (y - y2) * 0.5, tp.z - Math.cos(yaw) * 0.5, yaw + 0.05 * Math.sin(t * 3 + i), q.k * Math.max(smoothstep(0, 0.8, a), 0.01), 1.5 + Math.atan(y - y2) + 0.04 * Math.sin(t * 7 + i));
          } else {
            const k = (s - TLEN) / 2.6, x = edgeX(-17.5) + 2.4 * k;
            put(moving, n, x - 0.4, 0.15 - 4.9 * k * k, -17.5, Math.PI / 2, k > 0.75 ? 0.0001 : q.k, 1.5 + 1.5 * k);
          }
        }
        for (let i = 0; i < leaps; i++) {
          const n = walkers + slides + i, q = odd[n], z = spots[i], E = edgeX(z), u = (((t + ((i * 0.618) % 1) * LEAP) % LEAP) + LEAP) % LEAP;
          const inn = E - 3.6 - 1.4 * q.p, g0 = ground(E - 0.9, z);
          if (u < 0.78) {
            const k = u / 0.78, x = lerp(E + 2.3, E - 0.9, k), y = lerp(SEA - 0.45, g0 + 0.2, k) + 4 * 0.95 * k * (1 - k), vy = (g0 + 0.2 - SEA + 0.45) + 3.8 * (1 - 2 * k), tilt = Math.PI / 2 - Math.atan2(vy, 3.2);
            put(moving, n, x + Math.sin(tilt) * 0.5, y - Math.cos(tilt) * 0.5, z, -Math.PI / 2, q.k, tilt);
            mode(moving, n, q.p, 2, q.own);
          } else if (u < 2.7) {
            const k = 1 - Math.pow(1 - (u - 0.78) / 1.92, 2), x = lerp(E - 0.9, inn, k);
            put(moving, n, x + 0.5, ground(x, z) + 0.2, z, -Math.PI / 2 + 0.25 * Math.sin(k * 5 + i), q.k, 1.52);
            mode(moving, n, q.p, 2, q.own);
          } else if (u < 3.5) {
            const k = smoothstep(2.7, 3.5, u);
            put(moving, n, inn + 0.5 * (1 - k), ground(inn, z) + 0.2 * (1 - k) - 0.012, z, -Math.PI / 2, q.k, 1.52 * (1 - k));
            mode(moving, n, q.p, k > 0.9 ? 0 : 2, q.own);
          } else {
            const go = smoothstep(9.4, 17.6, u), back = clamp((u - 9.4) / 8.4, 0, 1), x = lerp(inn, E - 0.2, back), yaw = lerp(-Math.PI / 2, Math.PI / 2, smoothstep(5 + 3 * q.p, 6.5 + 2.6 * q.p, u));
            const k = u - 18.1;
            if (k > 0) { const [dx, dy, tilt] = dive(k); put(moving, n, E - 0.2 + dx, ground(E - 0.2, z) + dy, z, Math.PI / 2, k > 0.95 ? 0.0001 : q.k, tilt); mode(moving, n, q.p, 2, q.own); }
            else { put(moving, n, x, ground(x, z) - 0.012, z, yaw, q.k, 0.05 * go); mode(moving, n, q.p, back > 0 && back < 1 ? 1 : 0, q.own); }
          }
        }
        moving.instanceMatrix.needsUpdate = true;
        moving.instanceColor.needsUpdate = true;
        shadow.again();
      });
      const s = splash(atmo, shared, small, splashes, COARSE ? 26 : 54);
      scene.add(s.object);
      hide.push(s.object);
      addUpdater(s.update);
    }

    // -------------------------------------------------------------------------- the sea, and the wind
    {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2()), k = COARSE ? 0.35 : 0.5;
      const water = new Reflector(new THREE.PlaneGeometry(9000, 6000), { shader: ColdSea, textureWidth: Math.max(256, Math.floor(size.x * k)), textureHeight: Math.max(256, Math.floor(size.y * k)), clipBias: 0.001 });
      const U = water.material.uniforms;
      for (const src of [atmo.uniforms, shared]) for (const key in src) U[key] = src[key];
      U.uDeep = { value: v3(lin(M.water)) };
      water.rotation.x = -Math.PI / 2;
      water.position.set(0, SEA, -2900);
      water.frustumCulled = false;
      water.renderOrder = 1;
      const draw = water.onBeforeRender;
      water.onBeforeRender = (...a) => { for (const o of hide) o.visible = false; draw.apply(water, a); for (const o of hide) o.visible = true; };
      scene.add(water);
    }
    {
      const k = M.sun[1] * 0.1 + M.skyL[1] * 0.5;
      const blow = createParticles({ rng: small, count: Math.round((COARSE ? 260 : 700) * M.drift), box: [26, 1.1, 24], color: [M.sun[0], k], size: 0.03, velocity: [2.1, -0.05, 1.3], sway: 0.25, additive: false, opacity: 0.55 });
      scene.add(blow.object);
      addUpdater((t, cam, h) => { blow.update(t, { ...cam, position: new THREE.Vector3(cam.position.x, 0.5, cam.position.z - 9), fov: cam.fov }, h); });
      if (M.flakes) {
        const fall = createParticles({ rng: small, count: COARSE ? 500 : 1300, box: [26, 13, 26], color: ['#ffffff', 0.85], size: 0.085, velocity: [1.3, -0.95, 0.7], sway: 0.5, additive: false, opacity: 0.85 });
        scene.add(fall.object);
        addUpdater(fall.update);
      }
    }

    return {
      post: { exposure: M.exposure, bloom: M.post, vignette: 0.3, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.2 - camera.aspect) / 0.65, 0, 1);
        const s = Math.sin(t * 0.044), c = Math.cos(t * 0.033);
        pos.set(0.9 + 0.7 * s - 0.4 * tall, 1.95 + 0.18 * c + 0.2 * tall, 5.6 - 0.7 * (1 - Math.cos(t * 0.025)));
        target.set(lerp(-0.6, -2.2, tall) + 1.0 * s, 0.55 - 0.25 * tall + 0.12 * c, -10);
      },
    };
  },
};

const ColdSea = {
  name: 'ColdSea',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vP = w.xyz;
      vec4 mv = viewMatrix * w;
      vView = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: NOISE_GLSL + ATMO_GLSL + SHADOW_GLSL + EDGE_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uDeep;
    uniform vec3 uSunC;
    uniform vec3 uSkyC;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    float chop(vec2 p) {
      float t = uTime;
      return 0.6 * dsNoise(p * vec2(0.35, 0.6) + vec2(t * 0.25, t * 0.1)) + 0.3 * dsNoise(p * vec2(1.1, 1.7) + vec2(-t * 0.3, t * 0.35)) + 0.1 * dsNoise(p * vec2(3.4, 4.6) + vec2(t * 0.6, t * 0.5));
    }
    void main() {
      vec2 p = vP.xz;
      float dist = max(length(vView), 1e-3), e = 0.05 + dist * 0.004, h = chop(p);
      vec2 g = vec2(chop(p + vec2(e, 0.0)) - h, chop(p + vec2(0.0, e)) - h) / e;
      g *= 0.1 / (1.0 + dist * 0.012);
      vec3 N = vec3(-g.x, 1.0, -g.y);
      N /= length(N);
      vec3 V = (cameraPosition - vP) / dist;
      vec4 uv = vUv;
      uv.x += g.x * uv.w * 0.8;
      uv.y += g.y * uv.w * 1.3;
      vec2 st = uv.xy / max(uv.w, 1e-3);
      vec3 refl = vec3(0.0);
      for (int i = 0; i < 3; i++) refl += min(textureLod(tDiffuse, clamp(st + vec2(0.0, (float(i) - 1.0) * 0.004), 0.002, 0.998), 0.0).rgb, 4.0) / 3.0;
      float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
      float off = offShore(p), s = sunShadow(vP, vec3(0.0, 1.0, 0.0));
      // the shelf goes on under water, and shines through it
      float shelf = (1.0 - smoothstep(0.0, 4.5, off + (h - 0.5) * 1.5)) * step(-120.0, p.y);
      vec3 body = uDeep * (uSkyC * 1.1 + uSunC * 0.16 * s) + vec3(0.03, 0.36, 0.42) * (uSkyC * 0.6 + uSunC * 0.12 * s) * shelf;
      vec3 col = mix(body, refl * vec3(0.78, 0.9, 1.04), min(fres, 0.95) * 0.76); // cold water keeps its own blue
      vec3 R = reflect(-V, N);
      col += uSunC * s * pow(max(dot(R, uSunDir), 0.0), 420.0) * 2.5;
      // slush lying along the foot of the ice
      float slush = smoothstep(0.5, 0.72, dsNoise(p * 2.3 + vec2(0.0, uTime * 0.05)) * 0.6 + dsNoise(p * 7.0) * 0.4 + 0.35 * (1.0 - smoothstep(0.0, 1.1, off))) * (1.0 - smoothstep(0.5, 1.8, off)) * step(-60.0, p.y);
      col = mix(col, vec3(0.82, 0.88, 0.92) * (uSkyC + uSunC * 0.3 * s), slush * 0.85);
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`,
};

// drops thrown up where something goes in or comes out: [x, z, how often, when, how big]
function splash(atmo, shared, rng, list, each) {
  const n = list.length * each, a = new Float32Array(n * 4), v = new Float32Array(n * 4);
  list.forEach(([x, z, every, when, k], i) => {
    for (let j = 0; j < each; j++) {
      const q = i * each + j, th = rng.next() * 6.283, out = rng.range(0.15, 1.1) * k;
      a.set([x + Math.cos(th) * 0.16, z + Math.sin(th) * 0.16, every, when], q * 4);
      v.set([Math.cos(th) * out, rng.range(1.2, 3.6) * k * (1.15 - 0.5 * out), Math.sin(th) * out, rng.next()], q * 4);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aA', new THREE.BufferAttribute(a, 4));
  g.setAttribute('aV', new THREE.BufferAttribute(v, 4));
  const uPx = { value: 700 };
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'Splash', uniforms: { ...atmo.uniforms, ...shared, uPx }, transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 aA;
      attribute vec4 aV;
      uniform float uTime;
      uniform float uPx;
      varying float vA;
      varying vec3 vView;
      void main() {
        float t = mod(uTime - aA.w, aA.z) - aV.w * 0.12;
        vec3 p = vec3(aA.x, ${SEA.toFixed(2)}, aA.y) + aV.xyz * t - vec3(0.0, 4.9 * t * t, 0.0);
        float on = step(0.0, t) * step(${(SEA - 0.05).toFixed(2)}, p.y) * step(t, 1.3);
        vA = on * (1.0 - smoothstep(0.7, 1.3, t));
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_PointSize = clamp((0.035 + 0.09 * fract(aV.w * 5.7) * fract(aV.w * 5.7) + 0.05 * t) * uPx / max(-mv.z, 0.5), 1.0, 60.0);
        gl_Position = on > 0.5 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uSunC;
      uniform vec3 uSkyC;
      varying float vA;
      varying vec3 vView;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = (1.0 - smoothstep(0.4, 1.0, r)) * vA * 0.9;
        if (a < 0.01) discard;
        gl_FragColor = vec4(atmoFog(vec3(0.9, 0.95, 0.98) * (uSkyC + uSunC * 0.4), vView), a);
      }`,
  }));
  m.frustumCulled = false;
  m.renderOrder = 8;
  return { object: m, update(t, camera, h) { uPx.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360)); } };
}

// the range behind the colony: snow, with rock where it is too steep to lie
function mountains(atmo, noise, M, L) {
  const U = 130, V = 46, pos = [], nor = [], idx = [];
  const at = (u, v) => {
    const a = lerp(-1.45, -0.13, u), d = lerp(700, 2900, v), x = Math.sin(a) * d, z = -Math.cos(a) * d;
    const mask = smoothstep(0, 0.35, v) * (1 - smoothstep(0.8, 1, u)) * (1 - smoothstep(0.75, 1, v * 0.9));
    return [x, -12 + mask * (560 * ridged2(noise, x / 1150 + 3, z / 1150, 5) + 60 * fbm2(noise, x / 160, z / 160, 3) - 60), z];
  };
  for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
    const p = at(i / U, j / V), a = at(i / U + 0.004, j / V), c = at(i / U, j / V + 0.01);
    const A = [a[0] - p[0], a[1] - p[1], a[2] - p[2]], C = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
    const n = [A[1] * C[2] - A[2] * C[1], A[2] * C[0] - A[0] * C[2], A[0] * C[1] - A[1] * C[0]], l = (Math.hypot(...n) || 1) * (n[1] < 0 ? -1 : 1);
    pos.push(...p); nor.push(...n.map((q) => q / l));
    if (i < U && j < V) { const k = j * (U + 1) + i; idx.push(k, k + 1, k + U + 1, k + 1, k + U + 2, k + U + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Range', side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, uSunC: { value: new THREE.Vector3(...lin(...M.sun)) }, uSkyC: { value: new THREE.Vector3(...lin(...M.skyL)) } },
    vertexShader: 'varying vec3 vView; varying vec3 vP; varying vec3 vN; void main() { vP = position; vN = normal; vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: `${NOISE_GLSL}${ATMO_GLSL} uniform vec3 uSunC; uniform vec3 uSkyC; varying vec3 vView; varying vec3 vP; varying vec3 vN;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        float n = dsFbm(vP.xz * 0.011 + vP.y * 0.012);
        N += vec3(n - 0.5, 0.0, dsNoise(vP.xz * 0.03) - 0.5) * 0.55; N /= max(length(N), 1e-3);
        float rock = 1.0 - smoothstep(0.52, 0.68, vN.y / max(length(vN), 1e-4) + (n - 0.5) * 0.7);
        vec3 c = mix(vec3(0.86, 0.885, 0.92), vec3(0.12, 0.12, 0.14) * (0.6 + 0.8 * n), rock);
        gl_FragColor = vec4(atmoFog(c * (uSunC * max(dot(N, uSunDir), 0.0) + uSkyC * (0.6 + 0.4 * N.y)), vView), 1.0);
      }`,
  }));
  m.frustumCulled = false;
  return m;
}
