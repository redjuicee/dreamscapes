import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createBlooms, createStalks } from '../flora.js';
import { clamp, fbm2, lerp, lin, makeRng, smoothstep, sunDirection } from '../util.js';
import { SHADOW_GLSL, sunShadow, surfaces } from './tulipMills.js';

// Lava that cooled slowly, once, and cracked into six-sided pillars. The swell comes in from the left,
// climbs the steps, and runs off them again in white threads. Puffins hold the ledges; behind the
// headland's arch the open sea goes on.
//
// Units are metres. Mean sea level is y = 0. Every pillar is one instance: a prism, its top and its foot.

const ARCH = { x: -29, half: 9.5, high: 13.5 };
const HEAD = { z: -104, half: 11, tip: -52 };
const FIELD = { x0: -100, x1: 50, z0: -160, z1: 40 }; // the map of how far the rocks are

const MOODS = {
  gold: {
    az: -37, el: 11,
    sky: { zenith: '#3a6cae', horizon: '#ffbe7c', ground: '#4a4a50', skyCurve: 0.75, sunColor: ['#ffb060', 2.2], glow: [0.34, 9, 14, 0.9], horizonGlow: 0.42 },
    clouds: { cover: 0.42, lit: ['#ffd9a8', 1.2], shade: '#7c86ac', opacity: 0.85 },
    fog: { density: 0.0017, falloff: 0.03, tint: ['#d8a88c', 0.5] },
    sun: ['#ffb870', 4.6], skyL: ['#86a6de', 0.6], bounce: ['#6a7a80', 0.22],
    deep: '#062a36', body: '#1a7a78', swell: 1, exposure: 0.92, post: [0.34, 0.55, 1.05], rays: { strength: 0.12, threshold: 2.2, tint: '#ffe0b0' },
    grade: { contrast: 1.12, saturation: 1.1, lift: '#081424', gain: '#fff8ec' },
  },
  clear: {
    az: -96, el: 34,
    sky: { zenith: '#1c66bc', horizon: '#c4e2f0', ground: '#4a5a60', skyCurve: 0.9, sunColor: ['#fff2d8', 1.0], glow: [0.3, 7, 0, 1.0], horizonGlow: 0.15 },
    clouds: { cover: 0.36, lit: ['#ffffff', 1.15], shade: '#9ab0cc', opacity: 0.85 },
    fog: { density: 0.0012, falloff: 0.02, tint: ['#c0dcec', 0.6] },
    sun: ['#fff0d6', 3.4], skyL: ['#98c0f0', 0.74], bounce: ['#6a8a8a', 0.28],
    deep: '#063e5a', body: '#1aa0a0', swell: 0.85, exposure: 0.84, post: [0.2, 0.5, 1.15],
    grade: { contrast: 1.1, saturation: 1.14, lift: '#061220', gain: '#fffef8' },
  },
  storm: {
    az: -30, el: 24,
    sky: { zenith: '#4a5a6c', horizon: '#b8c0c0', ground: '#3a4248', skyCurve: 0.7, sunColor: ['#f0f0e0', 0.9], glow: [0.7, 9, 0, 1.0], horizonGlow: 0.3 },
    clouds: { cover: 0.78, lit: ['#d8dcd8', 0.95], shade: '#4c5866', opacity: 0.95 },
    fog: { density: 0.0062, falloff: 0.03, tint: ['#98a6ac', 0.7] },
    sun: ['#e8ece4', 1.7], skyL: ['#a8b8c8', 0.8], bounce: ['#5a6a70', 0.26],
    deep: '#0a2a30', body: '#2a7a72', swell: 1.6, exposure: 0.95, post: [0.3, 0.55, 1.0],
    grade: { contrast: 1.16, saturation: 1.02, lift: '#081018', gain: '#fafcff' },
  },
  dusk: {
    az: -27, el: 5.5,
    sky: { zenith: '#2a3a78', horizon: '#f0988c', ground: '#38304c', skyCurve: 0.7, sunColor: ['#ff8a5c', 1.5], glow: [0.32, 7, 14, 1.1], horizonGlow: 0.4, stars: 0.25 },
    clouds: { cover: 0.46, lit: ['#ff9c94', 1.15], shade: '#4e4a80', opacity: 0.85 },
    fog: { density: 0.0021, falloff: 0.025, tint: ['#8c78a8', 0.6] },
    sun: ['#ff9468', 3.4], skyL: ['#7488cc', 0.74], bounce: ['#5a5278', 0.3],
    deep: '#0c1a3c', body: '#3a5a8a', swell: 0.75, exposure: 1.0, post: [0.4, 0.6, 1.0],
    grade: { contrast: 1.12, saturation: 1.12, lift: '#0c0c28', gain: '#fff6f4' },
  },
};

const SEA_GLSL = /* glsl */ `
uniform float uSwell;
uniform sampler2D uShore;
float shoreAt(vec2 p) {
  vec2 st = vec2((p.x - (${FIELD.x0.toFixed(1)})) / ${(FIELD.x1 - FIELD.x0).toFixed(1)}, (p.y - (${FIELD.z0.toFixed(1)})) / ${(FIELD.z1 - FIELD.z0).toFixed(1)});
  if (min(st.x, st.y) < 0.0 || max(st.x, st.y) > 1.0) return 40.0;
  return textureLod(uShore, st, 0.0).r * 40.0;
}
// the height the water reaches on the rocks here and now; it comes in fast and goes out slowly
float surge(vec2 p) {
  float ph = uTime * 0.5 + 0.8 * dsNoise(p * 0.045) * 6.283 + p.y * 0.05;
  float s = 0.5 + 0.5 * sin(ph + 0.55 * sin(ph));
  return (0.15 + 1.5 * s * s) * (0.55 + 0.45 * uSwell);
}
`;

const STONE = /* glsl */ `
  float px = max(fwidth(vP.y) + 0.5 * (fwidth(vP.x) + fwidth(vP.z)), 1e-4);
  float id = vTint.x, jit = vTint.y;
  float far = smoothstep(0.03, 0.16, px);
  bool top = N.y > 0.7;
  // every pillar has its own grey, some rusty, some blue
  vec3 grey = mix(vec3(0.085, 0.088, 0.1), vec3(0.17, 0.15, 0.135), id);
  vec2 face = top ? vP.xz : vec2(vP.x + vP.z * 1.37 + id * 9.0, vP.y); // one flat pattern a face is plenty
  float n1 = dsNoise(face * 2.1), n3 = dsNoise(face * 3.4 + 9.0);
  c = grey * (0.7 + 0.6 * n1);
  if (far < 1.0) c *= 0.86 + 0.28 * mix(0.5, dsNoise(face * 14.0), 1.0 - far);
  float edge = vI.y;
  if (!top) {
    // cross joints: the pillar is a pile of drums, no two courses level with their neighbours'
    float y = vP.y / (0.55 + 0.5 * jit) + id * 17.0 + 0.1 * n3;
    float j = abs(fract(y) - 0.5) * 2.0;
    float crack = smoothstep(0.93 - far * 0.2, 1.0, j) * (1.0 - far * 0.75);
    c *= 0.86 + 0.3 * dsHash12(vec2(floor(y), id * 91.0));
    c *= 1.0 - 0.72 * crack;
    N.y += (fract(y) - 0.5) * 0.35 * (1.0 - far);
    // the arrises are worn pale, the seams between pillars black
    float w = smoothstep(0.78, 0.97, abs(vC.x));
    c = mix(c, c * 1.5 + 0.012, w * (1.0 - far));
    ao *= 0.4 + 0.6 * smoothstep(0.0, 0.45, vL.y);
  } else {
    // hollowed tops, cracked, with sea salt and small cushions
    float r = clamp(vC.x, 0.0, 1.0);
    c *= 0.95 + 0.35 * smoothstep(0.65, 0.95, r) - 0.35 * smoothstep(0.93, 1.0, r);
    N.xz += (vec2(n1, n3) - 0.5) * 0.5;
  }
  // black lichen by the water, then bare stone, then yellow and white lichen, then turf
  float h = vP.y + (id + n1 - 1.0) * 0.9;
  c *= mix(0.42, 1.0, smoothstep(0.6, 3.2, h));
  c = mix(c, vec3(0.04, 0.075, 0.016) * (0.6 + 0.8 * n3), (1.0 - smoothstep(0.2, 1.3, h)) * 0.75);
  float li = smoothstep(0.55, 0.75, n1 * 0.7 + id * 0.35) * smoothstep(3.0, 5.5, h);
  c = mix(c, vec3(0.42, 0.3, 0.07), li * (top ? 0.55 : 0.34));
  c = mix(c, vec3(0.42, 0.43, 0.4), smoothstep(0.68, 0.82, n3) * smoothstep(3.0, 6.0, h) * 0.4);
  if (vTint.z > 0.0) {
    // turf lies on the pillars like a rug, and hangs over the edge
    float hang = vTint.z - vP.y;
    float fringe = 0.35 + 0.9 * dsNoise(vec2(vP.x + vP.z, id) * 1.3) + 0.35 * dsNoise(vec2((vP.x - vP.z) * 5.0, 1.0));
    float t = top ? 1.0 : 1.0 - smoothstep(fringe - 0.15, fringe, hang);
    vec3 grass = t <= 0.0 ? c : mix(vec3(0.05, 0.1, 0.018), vec3(0.17, 0.24, 0.05), dsNoise(vP.xz * 1.7) * 0.6 + 0.4 * dsNoise(vec2((vP.x + vP.z) * 14.0, vP.y * 2.0)));
    c = mix(c, grass, t);
    thin = 0.3 * t;
    if (!top) ao = mix(ao, 0.8, t);
  }
  // the sea on the rocks: wet up to where it has been, a skin of foam where it is running off
  float sh = vP.y < 5.0 ? shoreAt(vP.xz) : 40.0;
  if (sh < 7.0) {
    float s = surge(vP.xz);
    float reach = s - vP.y - sh * 0.16;
    float high = max(1.75, s) * (0.6 + 0.4 * uSwell) - vP.y - sh * 0.1;
    float wet = smoothstep(-0.7, 0.2, high + 0.5 * n1);
    c *= mix(1.0, 0.42, wet);
    gloss = max(gloss, wet * 0.9); tight = 90.0;
    N = mix(N, top ? vec3(0.0, 1.0, 0.0) : N, wet * 0.6);
    // threads running down the faces, lace on the tops
    float close_ = smoothstep(-1.1, 0.1, reach), thread = 0.0;
    if (close_ > 0.0) thread = top ? 1.0 - smoothstep(0.02, 0.13, abs(dsNoise(vP.xz * 3.1 + vec2(0.0, uTime * 0.3)) - 0.5))
                       : smoothstep(0.52, 0.8, dsNoise(vec2((vP.x + vP.z * 1.3) * 6.0, vP.y * 0.7 + uTime * 1.6)));
    float run = close_ * thread;
    float full = smoothstep(0.0, 0.5, reach);
    float white = clamp(max(run * 0.85, full * (0.65 + 0.35 * n3)), 0.0, 1.0);
    c = mix(c, vec3(0.8, 0.86, 0.87), white);
    gloss *= 1.0 - white * 0.8;
    thin = mix(thin, 0.5, white);
  }`;

const BIRD = /* glsl */ `
  if (kind == 2.0) {
    // coat black, waistcoat white
    float front = vL.z / max(length(vL.xz), 1e-3);
    float white_ = smoothstep(0.02, 0.2, front) * (1.0 - smoothstep(0.235, 0.255, vL.y));
    c = mix(vec3(0.018, 0.019, 0.024), vec3(0.8, 0.78, 0.74), white_);
    thin = 0.15;
  } else if (kind == 3.0 || kind == 10.0) {
    // the pale cheek with its dark comma of an eye
    vec3 q = (kind == 10.0 ? vec3(vL.x, 0.328 - vL.z, vL.y - 0.288) : vL) - vec3(0.0, 0.318, 0.022);
    float side = abs(q.x) / max(length(q), 1e-4);
    float cheek = smoothstep(0.42, 0.58, side) * (1.0 - smoothstep(0.03, 0.045, q.y)) * smoothstep(-0.055, -0.04, q.z);
    c = mix(vec3(0.02, 0.02, 0.026), vec3(0.72, 0.71, 0.7), cheek);
    float eye = length(vec2(q.z - 0.022, q.y - 0.014));
    c = mix(c, vec3(0.75, 0.2, 0.06), (1.0 - smoothstep(0.012, 0.014, eye)) * step(0.4, side));
    c = mix(c, vec3(0.01), (1.0 - smoothstep(0.007, 0.009, eye)) * step(0.4, side));
  } else if (kind == 9.0) { thin = 0.2; }
  gloss = kind == 0.0 ? 0.25 : 0.05;`;

// a puffin about 0.36 tall, feet at the origin, looking along +z
function puffin(flying) {
  const b = builder();
  const black = lin('#141418'), orange = lin('#f0641c'), red = lin('#e03a1a'), slate = lin('#4a5a70'), straw = lin('#f0c060');
  b.home();
  const blob = (rings, kind, seg = 14) => {
    const P = (j, i) => { const [y, z, rx, rz] = rings[j], a = (i / seg) * 6.28319; return [Math.sin(a) * rx, y, z + Math.cos(a) * rz]; };
    for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < seg; i++) b.quad(P(j, i), P(j, i + 1), P(j + 1, i + 1), P(j + 1, i), black, kind);
  };
  blob([[0.03, -0.055, 0.01, 0.01], [0.045, -0.04, 0.055, 0.05], [0.09, -0.012, 0.083, 0.082], [0.15, 0.004, 0.088, 0.09], [0.21, 0.008, 0.074, 0.076], [0.255, 0.008, 0.052, 0.054], [0.28, 0.01, 0.044, 0.046]], 2);
  if (flying) b.at(0, 0.288, 0.328, 0, -Math.PI / 2); // in the air the head looks the way it flies
  blob([[0.262, 0.012, 0.044, 0.046], [0.285, 0.018, 0.053, 0.055], [0.318, 0.022, 0.057, 0.059], [0.348, 0.018, 0.048, 0.05], [0.368, 0.01, 0.028, 0.03], [0.374, 0.006, 0.002, 0.002]], flying ? 10 : 3, 16);
  // the bill: tall, flat at the sides, banded slate, straw and red
  const bill = [[0.066, 0.031, 0.02, 0.32], [0.088, 0.032, 0.017, 0.322], [0.093, 0.032, 0.0165, 0.322], [0.115, 0.026, 0.012, 0.318], [0.142, 0.01, 0.005, 0.307], [0.15, 0.002, 0.001, 0.302]];
  const cols = [slate, straw, red, red, orange];
  for (let i = 0; i < 5; i++) {
    const [z0, h0, w0, y0] = bill[i], [z1, h1, w1, y1] = bill[i + 1];
    for (const s of [-1, 1]) {
      b.quad([s * w0, y0 - h0, z0], [s * w1, y1 - h1, z1], [s * w1, y1, z1], [s * w0, y0, z0], cols[i], 0);
      b.quad([s * w0, y0, z0], [s * w1, y1, z1], [0, y1 + h1, z1], [0, y0 + h0, z0], cols[i], 0);
    }
    b.quad([-w0, y0 - h0, z0], [w0, y0 - h0, z0], [w1, y1 - h1, z1], [-w1, y1 - h1, z1], cols[i], 0);
  }
  b.home();
  if (flying) {
    for (const s of [-1, 1]) {
      const p = [[0.06, 0.2, -0.03], [0.17, 0.215, -0.035], [0.31, 0.17, -0.03]], q = [[0.06, 0.1, -0.03], [0.16, 0.12, -0.03], [0.27, 0.12, -0.03]];
      for (let i = 0; i < 2; i++) b.quad([s * q[i][0], q[i][1], q[i][2]], [s * q[i + 1][0], q[i + 1][1], q[i + 1][2]], [s * p[i + 1][0], p[i + 1][1], p[i + 1][2]], [s * p[i][0], p[i][1], p[i][2]], black, 9);
      b.quad([s * 0.02, 0.03, -0.06], [s * 0.06, 0.02, -0.06], [s * 0.05, -0.035, -0.07], [s * 0.02, -0.03, -0.07], orange, 0);
    }
  } else {
    for (const s of [-1, 1]) {
      // folded wing, leg and webbed foot
      const P = (u, v) => { const y = lerp(0.225, 0.055, u), w = Math.sin(Math.PI * Math.min(0.12 + u * 0.83, 1)) * 0.05; return [s * (0.079 + 0.014 * Math.sin(Math.PI * v) - 0.018 * u * u), y, -0.012 - 0.055 * u + (v - 0.5) * 2 * w]; };
      for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) b.quad(P(i / 5, j / 3), P(i / 5, (j + 1) / 3), P((i + 1) / 5, (j + 1) / 3), P((i + 1) / 5, j / 3), black, 9);
      b.rod([[s * 0.034, 0.055, 0.0], [s * 0.036, 0.008, 0.006]], 0.007, orange, 0, 0, 5);
      for (const [a0, a1] of [[-0.5, 0], [0, 0.5]]) b.quad([s * 0.036, 0.008, 0.0], [s * 0.036 + Math.sin(a0) * 0.052, 0.004, Math.cos(a0) * 0.052], [s * 0.036 + Math.sin(a1) * 0.052, 0.004, Math.cos(a1) * 0.052], [s * 0.036, 0.008, 0.0], orange, 0);
    }
    b.quad([-0.03, 0.05, -0.05], [0.03, 0.05, -0.05], [0.02, 0.022, -0.1], [-0.02, 0.022, -0.1], black, 9);
  }
  return b.geometry();
}

export default {
  id: 'basalt-coast',
  title: 'Basalt Coast',
  subtitle: 'Ten thousand stone pillars, the Atlantic, and a few puffins',
  swatch: ['#2a5a68', '#ffb870'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['gold', 'clear', 'storm', 'dusk'])];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    const L = sunDirection(M.az + rng.range(-1.5, 1.5), M.el);
    atmo.set({ ...M.sky, sunDir: L, fog: { base: 0, ...M.fog }, clouds: { ...M.clouds, scale: 1.15, height: 0.16, wind: [0.006, 0.002] } });
    const v3 = (c) => new THREE.Vector3(...c);
    const n2 = (x, z) => noise.noise(x, z);

    // ------------------------------------------------------------------- where the land is, and how high
    const shore = (z) => -5.5 + 4.2 * Math.sin(z * 0.05 + 0.9) + 2.4 * Math.sin(z * 0.13 + 2) + 9 * smoothstep(-20, -75, z);
    const cliffTop = (z) => 13.5 + 3 * n2(z * 0.03, 4) + 7 * smoothstep(-20, -80, z);
    const cliffAt = (x, z) => 17.5 + 3.2 * n2(z * 0.07, 1.5) + 1.4 * n2(x * 0.3, z * 0.3);
    // returns [top, foot, turf] or null where there is only sea
    const pillar = (x, z, r1, r2) => {
      // the headland with its arch, and a stack that used to be part of it
      const sx = (x + 64) / 6.5, sz = (z + 101) / 6;
      const stack = 1 - Math.hypot(sx, sz) - 0.15 * n2(x * 0.3, z * 0.3);
      if (stack > 0) return [stack > 0.28 ? 15 + (r1 - 0.5) * 1.6 : lerp(-1, 11, stack / 0.28) + (r1 - 0.5) * 2, -3, stack > 0.28];
      const hz = (z - HEAD.z - 5 * Math.sin(x * 0.06)) / HEAD.half;
      if (x < 14 && x > HEAD.tip - 5 && Math.abs(hz) < 1.25) {
        const taper = smoothstep(HEAD.tip - 3, HEAD.tip + 12, x);
        const edge = 1 - Math.abs(hz) - 0.12 * n2(x * 0.2, z * 0.2) - (1 - taper) * 0.8;
        if (edge > -0.2) {
          const high = lerp(17.5, 22, smoothstep(HEAD.tip, 10, x)) + 1.6 * n2(x * 0.09, 7);
          const steps = smoothstep(-0.2, 0.2, edge + 0.12 * (r1 - 0.5));
          const top = steps > 0.75 ? high + (r1 - 0.5) * 0.4 : lerp(-1.5, high * 0.75, Math.pow(steps, 1.6)) + (r1 - 0.5) * 2;
          const u = (x - ARCH.x) / ARCH.half;
          if (Math.abs(u) < 1 && steps > 0.3) {
            const roof = ARCH.high * Math.sqrt(1 - u * u) * 0.98 + (r2 - 0.5) * 2.2 - 0.4;
            if (roof > 1.4) return top > roof + 0.6 ? [top, roof, steps > 0.75] : null;
          }
          return top < -1.2 ? null : [top, -3, steps > 0.75];
        }
      }
      const d = x - shore(z);
      if (d < -4.5) return null;
      const cl = cliffAt(x, z);
      if (d > cl) return d < cl + 3.4 ? [cliffTop(z) + (r1 - 0.5) * 0.35, -1, true] : null;
      const broken = smoothstep(cl - 4.5, cl, d);
      const clump = n2(x * 0.13 + 3, z * 0.13) * 1.35 + n2(x * 0.31, z * 0.31 + 8) * 0.6;
      // two outcrops where the birds like to stand
      const perch = Math.max(3.5 * Math.exp(-((x - 5.6) ** 2 + (z - 5.4) ** 2) / 14), 2.6 * Math.exp(-((x - 1.4) ** 2 + (z + 9) ** 2) / 12));
      let h = -1.9 + 4.3 * Math.pow(Math.max(d + 3, 0) / 18, 1.05) + clump;
      if (perch > 0.5) h = Math.max(h, perch * 1.25 - 0.8 + 0.3 * clump * smoothstep(1, 2.4, perch));
      h = Math.round(h / 0.42) * 0.42 + (r1 - 0.5) * 0.3;
      if (broken > 0) h += Math.pow(broken, 1.7) * (cliffTop(z) - 3) * (0.45 + 0.55 * clamp(0.5 + n2(x * 0.45, z * 0.45) * 0.9 + (r2 - 0.5) * 0.5, 0, 1));
      return h < -1.7 ? null : [h, -3, false];
    };

    // ------------------------------------------------------------------------------------- the pillars
    const cells = [];
    const grid = (pitch, z0, z1) => {
      const dz = pitch * 0.866, rows = Math.round((z1 - z0) / dz), list = new Map();
      for (let j = 0; j <= rows; j++) {
        const z = z0 + j * dz;
        for (let i = Math.floor(FIELD.x0 / pitch); i < 34 / pitch; i++) {
          const x = (i + (j % 2 ? 0.5 : 0)) * pitch;
          if (x < shore(z) - 6 && (z > HEAD.z + 16)) continue;
          const r1 = small.next(), r2 = small.next();
          const p = pillar(x, z, r1, r2);
          if (p) list.set(j * 4096 + i + 2048, { x, z, top: p[0], foot: p[1], turf: p[2], r1, r2, pitch, i, j });
        }
      }
      for (const c of list.values()) {
        // only as deep as it can be seen
        const o = c.j % 2 ? 1 : 0;
        let low = Infinity, hidden = true;
        for (const [di, dj] of [[-1, 0], [1, 0], [o - 1, -1], [o, -1], [o - 1, 1], [o, 1]]) {
          const q = list.get((c.j + dj) * 4096 + c.i + di + 2048);
          if (!q || q.foot > c.foot + 1) { low = -3; hidden = false; } else low = Math.min(low, q.top);
        }
        c.base = c.foot > 0 ? c.foot : Math.max(-3, Math.min(low, c.top) - 0.6);
        c.open = c.foot > 0;
        c.lowest = low;
        cells.push(c);
      }
      return list;
    };
    const split = -44;
    const nearCells = grid(COARSE ? 0.86 : 0.72, split, 23);
    grid(1.25, -128, split - 0.6);
    const tex = shoreMap(cells);
    const shadow = sunShadow(renderer, { sunDir: L, center: [0, 5, -34], half: [48, 62], depth: 320, size: COARSE ? 1024 : 2048, soft: 1.8, bias: 0.12 });
    const shared = {
      ...shadow.uniforms,
      uSunC: { value: v3(lin(...M.sun)) }, uSkyC: { value: v3(lin(...M.skyL)) }, uBounceC: { value: v3(lin(...M.bounce)) },
      uSwell: { value: M.swell }, uShore: { value: tex },
    };
    const casts = [];
    {
      // the prism: colour x is how near an arris (sides) or the rim (top)
      const b = builder();
      b.home();
      const R = 0.56, P = (i, r, y) => [Math.sin((i / 6) * 6.28319) * R * r, y, Math.cos((i / 6) * 6.28319) * R * r];
      for (let i = 0; i < 6; i++) {
        b.quad(P(i, 1, 0), P(i + 1, 1, 0), P(i + 1, 1, 1), P(i, 1, 1), null, 0, 0, [[-1, 1, 1], [1, 1, 1], [1, 1, 1], [-1, 1, 1]]);
        b.quad(P(i, 1, 1), P(i + 1, 1, 1), [0, 1, 0], [0, 1, 0], null, 0, 0, [[1, 1, 1], [1, 1, 1], [0, 1, 1], [0, 1, 1]]);
      }
      const stone = surfaces(atmo, { name: 'Basalt', side: THREE.FrontSide, uniforms: shared, pars: SHADOW_GLSL + SEA_GLSL, code: STONE, light: 'float sunny = dot(N, uSunDir) > 0.0 || thin > 0.0 ? sunShadow(vP, N) : 0.0; ao *= 0.55 + 0.45 * smoothstep(-1.0, 3.0, vP.y); glow = vec3(0.0);' });
      const plain = mergeVertices(b.geometry());
      // over the arch one looks up at their feet
      b.quad(P(0, 1, 0), P(5, 1, 0), P(4, 1, 0), P(3, 1, 0), [1, 1, 1]);
      b.quad(P(0, 1, 0), P(3, 1, 0), P(2, 1, 0), P(1, 1, 0), [1, 1, 1]);
      const o = new THREE.Object3D(), col = new THREE.Color();
      cells.sort((p, q) => q.z - p.z); // near ones first: they hide the rest
      for (const [g, list] of [[plain, cells.filter((c) => !c.open)], [mergeVertices(b.geometry()), cells.filter((c) => c.open)]]) {
      const m = new THREE.InstancedMesh(g, stone, list.length);
      list.forEach((c, i) => {
        o.position.set(c.x, c.base, c.z);
        o.rotation.set((c.r1 - 0.5) * 0.03, Math.PI / 6 + (c.r2 - 0.5) * 0.16, (c.r2 - 0.5) * 0.03);
        const w = c.pitch * (0.985 + 0.05 * c.r1);
        o.scale.set(w, Math.max(c.top - c.base, 0.05), w);
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
        m.setColorAt(i, col.setRGB(c.r1, c.r2, c.turf ? c.top : 0));
      });
      m.frustumCulled = false;
      scene.add(m);
      if (g === plain) shadow.keep(m);
      casts.push(m);
      }
    }

    // ------------------------------------------------------------------------- green hills on the cliff
    {
      const U = 26, V = 90, pos = [], nor = [], idx = [];
      const at = (u, v) => {
        const z = lerp(30, -150, v), d = cliffAt(shore(z) + 17, z) + 1.5 + 130 * u * u, x = shore(z) + d, k = d - 19;
        const y = cliffTop(z) + 0.1 + 0.62 * k * smoothstep(0, 9, k) * (1 - 0.0028 * k) + 1.7 * fbm2(noise, x / 13, z / 15, 4) * smoothstep(0, 6, k);
        return [x, y, z];
      };
      for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
        const p = at(i / U, j / V), a = at(i / U + 0.012, j / V), c = at(i / U, j / V + 0.006);
        const A = [a[0] - p[0], a[1] - p[1], a[2] - p[2]], C = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
        let n = [A[1] * C[2] - A[2] * C[1], A[2] * C[0] - A[0] * C[2], A[0] * C[1] - A[1] * C[0]];
        const l = (Math.hypot(...n) || 1) * (n[1] < 0 ? -1 : 1);
        pos.push(...p); nor.push(...n.map((q) => q / l));
        if (i < U && j < V) { const k = j * (U + 1) + i; idx.push(k, k + 1, k + U + 1, k + 1, k + U + 2, k + U + 1); }
      }
      const g = new THREE.BufferGeometry(), n = pos.length / 3;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      g.setIndex(idx);
      const turf = new THREE.Mesh(g, surfaces(atmo, {
        name: 'Turf', uniforms: shared, pars: SHADOW_GLSL, light: 'float sunny = sunShadow(vP, N);',
        code: /* glsl */ `
          float a = dsFbm(vP.xz * 0.16), f = dsNoise(vP.xz * vec2(4.0, 4.0)) * 0.5 + dsNoise(vP.xz * 11.0) * 0.5;
          c = mix(vec3(0.055, 0.11, 0.02), vec3(0.19, 0.25, 0.055), a * 0.7 + f * 0.4);
          c = mix(c, vec3(0.3, 0.27, 0.12), smoothstep(0.55, 0.75, dsNoise(vP.xz * 0.35 + 5.0)) * 0.4);
          // little terraces trodden by sheep
          float t = fract(vP.y * 0.7 + dsNoise(vP.xz * 0.3) * 1.4);
          c *= 0.82 + 0.3 * smoothstep(0.0, 0.5, t) * (1.0 - smoothstep(0.7, 1.0, t));
          N += vec3(f - 0.5, 0.0, dsNoise(vP.xz * 5.0 + 9.0) - 0.5) * 0.5;
          thin = 0.25;`,
      }));
      turf.frustumCulled = false;
      scene.add(turf);
      casts.push(turf);
    }
    shadow.shoot(casts);

    // ------------------------------------------------------------------------------------- the sea
    scene.add(sea(atmo, shared, M, COARSE));
    {
      const hits = [];
      for (const z of [10.5, 3.5, -4, -12, -21, -31, -43, -58, -76]) {
        // the outermost pillar that stands clear of the water there
        let x = Infinity;
        for (const c of cells) if (Math.abs(c.z - z) < 1.6 && c.top > 0.45 && c.x < x) x = c.x;
        if (x < 20) hits.push([x - 0.9, 0.2, z, 0.75 + 0.35 * small.next()]);
      }
      hits.push([ARCH.x - 11, 0.2, HEAD.z + 12, 1.5], [HEAD.tip - 2, 0.2, HEAD.z + 9, 1.6], [-65, 0.2, -93, 1.2], [ARCH.x + 12, 0.2, HEAD.z + 13, 1.2]);
      const s = spray(atmo, shared, M, small, hits, COARSE ? 120 : 300);
      scene.add(s.object);
      addUpdater(s.update);
    }

    // ---------------------------------------------------------------- thrift in the cracks, and the birds
    const near = [...nearCells.values()];
    const topAt = (x, z) => { let best = null, bd = 1e9; for (const c of near) { const d = (c.x - x) ** 2 + (c.z - z) ** 2; if (d < bd) { bd = d; best = c; } } return best; };
    {
      const blades = [], pinks = [];
      const homes = near.filter((c) => c.top > 1.75 && c.top < 9 && c.z > -30 && c.z < 11 && c.lowest > c.top - 1.6 && n2(c.x * 0.4, c.z * 0.4 + 30) > -0.05);
      for (const c of homes) {
        if (blades.length > (COARSE ? 2500 : 6500)) break;
        if (small.next() < 0.45) continue;
        const cx = c.x + small.range(-0.12, 0.12), cz = c.z + small.range(-0.12, 0.12), R = small.range(0.14, 0.3);
        for (let i = 0; i < 46; i++) {
          const a = small.next() * 6.28, r = R * Math.sqrt(small.next()), lx = (Math.cos(a) * r) / R, lz = (Math.sin(a) * r) / R;
          const g = small.next();
          blades.push({ x: cx + Math.cos(a) * r, y: c.top - 0.02, z: cz + Math.sin(a) * r, seed: small.next(), lx: lx * 0.7, lz: lz * 0.7, h: small.range(0.09, 0.19), w: 0.009, c: [lerp(0.1, 0.26, g), lerp(0.2, 0.33, g), 0.05] });
          if (i % 5 === 0) pinks.push({ x: cx + Math.cos(a) * r, y: c.top, z: cz + Math.sin(a) * r, seed: small.next(), lx: lx * 0.3, lz: lz * 0.3, h: small.range(0.2, 0.32), size: small.range(0.034, 0.052), kind: 2, c: [small.range(0.75, 1), small.range(0.24, 0.42), small.range(0.5, 0.68)], face: [lx * 0.5, 1, lz * 0.5 + 0.35] });
        }
      }
      const gust = [0.9, -0.3, 0.35, 2.2], k = (q, m) => q.map((v) => v * m);
      const st = createStalks({ atmo, spots: blades, foot: lin('#26301a'), sun: k(lin(...M.sun), 0.42), sky: k(lin(...M.skyL), 0.9), gust });
      scene.add(st.object);
      addUpdater(st.update);
      const bl = createBlooms({ atmo, spots: pinks, sun: k(lin(...M.sun), 0.4), sky: k(lin(...M.skyL), 0.9), gust });
      scene.add(bl.object ?? bl);
      if (bl.update) addUpdater(bl.update);
    }
    {
      const coat = surfaces(atmo, {
        name: 'Puffins', uniforms: shared, pars: SHADOW_GLSL, code: BIRD, light: 'float sunny = sunShadow(vP, N);',
        vert: `
          #ifdef USE_INSTANCING_COLOR
          if (instanceColor.g > 0.5 && aInfo.x > 8.5 && aInfo.x < 9.5) p.z += max(abs(p.x) - 0.05, 0.0) * (0.15 + 1.1 * sin(uTime * 24.0 + instanceColor.r * 40.0));
          vTint = vec3(1.0);
          #endif`,
      });
      const o = new THREE.Object3D(), col = new THREE.Color();
      const stand = [];
      // [x, z, turn]
      for (const [x, z, turn] of [[4.6, 6.0, -1.0], [5.3, 5.2, -0.25], [6.0, 5.9, -0.75], [5.9, 4.2, 0.5], [4.7, 4.3, -1.9], [0.6, -8.4, 0.6], [1.4, -9.2, -0.6], [2.1, -8.4, 1.0], [0.9, -10, -1.4], [-1.2, 0.4, -1.2], [7.6, -4.5, -0.9], [8.6, -3.6, -0.2], [9.6, -12, -1.1], [8.4, -13, -0.3]]) {
        const c = topAt(x, z);
        if (c && c.top > 1.2 && !stand.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < 0.4)) stand.push({ x: c.x, y: c.top, z: c.z, turn, s: small.range(1.25, 1.42), q: small.next() });
      }
      const sit = new THREE.InstancedMesh(puffin(false), coat, stand.length);
      stand.forEach((_, i) => sit.setColorAt(i, col.setRGB(0, 0, 0)));
      sit.frustumCulled = false;
      scene.add(sit);
      const N = COARSE ? 8 : 16;
      const fly = new THREE.InstancedMesh(puffin(true), coat, N);
      const paths = Array.from({ length: N }, (_, i) => ({ cx: small.range(-26, -10), cz: small.range(-48, -16), rx: small.range(13, 24), rz: small.range(14, 34), y: small.range(5, 13), p: small.next() * 6.28, v: small.range(0.32, 0.45) * (i % 3 ? 1 : -1), s: small.range(1.7, 2.3), q: small.next() }));
      paths.forEach((f, i) => fly.setColorAt(i, col.setRGB(f.q, 1, 0)));
      fly.frustumCulled = false;
      scene.add(fly);
      addUpdater((t) => {
        stand.forEach((b, i) => {
          // stand still, look round, shuffle, stand still
          const k = t * 0.22 + b.q * 9, look = Math.sin(Math.floor(k) * 12.9 + b.q * 50) * 0.7, next = Math.sin((Math.floor(k) + 1) * 12.9 + b.q * 50) * 0.7;
          const e = smoothstep(0.86, 1, k % 1), hop = Math.sin(e * Math.PI) * 0.03;
          o.position.set(b.x, b.y - 0.004 + hop, b.z);
          o.rotation.set(0.05 + 0.04 * Math.sin(t * 0.7 + b.q * 20), b.turn + lerp(look, next, e), 0.05 * Math.sin(e * 6.28), 'YXZ');
          o.scale.setScalar(b.s);
          o.updateMatrix();
          sit.setMatrixAt(i, o.matrix);
        });
        sit.instanceMatrix.needsUpdate = true;
        paths.forEach((f, i) => {
          const a = f.p + t * f.v, dir = Math.sign(f.v), dx = -Math.sin(a) * f.rx * dir, dz = Math.cos(a) * f.rz * dir;
          o.position.set(f.cx + Math.cos(a) * f.rx, f.y + 1.6 * Math.sin(a * 2 + f.q * 6), f.cz + Math.sin(a) * f.rz);
          o.rotation.set(1.42, Math.atan2(dx, dz), 0, 'YXZ');
          o.rotateY(dir * 0.35);
          o.scale.setScalar(f.s);
          o.updateMatrix();
          fly.setMatrixAt(i, o.matrix);
        });
        fly.instanceMatrix.needsUpdate = true;
      });
    }
    scene.add(farIsles(atmo, noise, M));

    return {
      post: { exposure: M.exposure, bloom: M.post, godRays: M.rays, vignette: 0.32, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.2 - camera.aspect) / 0.65, 0, 1);
        const s = Math.sin(t * 0.043), c = Math.cos(t * 0.031);
        pos.set(lerp(2.6, 6.6, tall) + 0.9 * (1 - 0.5 * tall) * s, 4.55 + 0.35 * c, 13.2 + 2.6 * tall - 1.6 * (1 - Math.cos(t * 0.022)));
        target.set(pos.x - lerp(9, 8, tall) - 1.5 * s, 5.2 + 0.6 * tall + 0.3 * c, pos.z - 42);
      },
    };
  },
};

function sea(atmo, shared, M, coarse) {
  const n = coarse ? 120 : 170;
  const g = new THREE.PlaneGeometry(2, 2, n, n).rotateX(-Math.PI / 2);
  const swell = /* glsl */ `
    // three trains of swell rolling in from the left, steepening, and lost among the rocks
    float heave(vec2 p, float D) {
      float t = uTime;
      float a = 0.5 + 0.5 * sin(dot(p, vec2(0.193, 0.145)) - t * 0.92);
      float b = 0.5 + 0.5 * sin(dot(p, vec2(0.398, 0.126)) - t * 1.21 + 1.3);
      float c = 0.5 + 0.5 * sin(dot(p, vec2(0.28, 0.628)) - t * 1.5 + 4.0);
      float open = (a * a * 1.5 + b * b * 0.62 + c * c * 0.3 - 0.85) * uSwell;
      return mix(surge(p) - 0.55, open, smoothstep(0.5, 9.0, D));
    }`;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Swell',
    uniforms: { ...atmo.uniforms, ...shared, uDeep: { value: new THREE.Vector3(...lin(M.deep)) }, uBody: { value: new THREE.Vector3(...lin(M.body)) } },
    vertexShader: NOISE_GLSL + /* glsl */ `
      uniform float uTime;
      ${SEA_GLSL}
      ${swell}
      varying vec3 vP;
      varying vec3 vView;
      varying float vH;
      void main() {
        vec2 q = sign(position.xz) * (exp(abs(position.xz) * 5.0) - 1.0) / (exp(5.0) - 1.0) * 5000.0 + vec2(-12.0, -14.0);
        float far = exp(-length(q) / 420.0);
        vH = heave(q, shoreAt(q)) * far;
        vP = vec3(q.x, vH, q.y);
        vec4 mv = viewMatrix * vec4(vP, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + SKY_GLSL + SHADOW_GLSL + SEA_GLSL + swell + /* glsl */ `
      uniform vec3 uDeep;
      uniform vec3 uBody;
      uniform vec3 uSunC;
      uniform vec3 uSkyC;
      varying vec3 vP;
      varying vec3 vView;
      varying float vH;
      void main() {
        vec2 p = vP.xz;
        float dist = max(length(vView), 1e-3);
        vec3 V = (cameraPosition - vP) / dist;
        float D = shoreAt(p);
        float near = exp(-dist / 420.0);
        float e = 0.25;
        float h = heave(p, D);
        vec2 g = vec2(heave(p + vec2(e, 0.0), D) - h, heave(p + vec2(0.0, e), D) - h) / e * near;
        // wind ripples over the swell
        float px = dist * 0.0012;
        vec2 w = vec2(uTime * 0.7, uTime * 0.3);
        for (int i = 0; i < 3; i++) {
          float f = i == 0 ? 0.55 : i == 1 ? 1.5 : 4.2, a = (i == 0 ? 0.5 : i == 1 ? 0.22 : 0.08) * (1.0 - smoothstep(0.12, 0.5, px * f));
          if (a <= 0.0) continue;
          float n0 = dsNoise(p * f + w * f * 0.8);
          g += vec2(dsNoise((p + vec2(0.2 / f, 0.0)) * f + w * f * 0.8) - n0, dsNoise((p + vec2(0.0, 0.2 / f)) * f + w * f * 0.8) - n0) * 5.0 * f * a * 0.55;
        }
        g += (vec2(dsNoise(p * 0.05 + w * 0.1), dsNoise(p * 0.05 + 7.0 + w * 0.1)) - 0.5) * 0.12;
        vec3 N = vec3(-g.x, 1.0, -g.y);
        N /= length(N);
        float NV = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y) + 0.03 + 0.08 * smoothstep(20.0, 400.0, dist);
        R /= length(R);
        vec3 refl = atmoSky(R, 0.0) * 0.88;
        // the cliffs stand in the water too, dark
        float rock = 1.0 - smoothstep(0.0, 9.0, shoreAt(p + R.xz * 11.0) + 26.0 * R.y);
        refl = mix(refl, vec3(0.07, 0.075, 0.085) * (uSkyC + 0.25 * uSunC), rock * 0.85);
        float s = sunShadow(vP, vec3(0.0, 1.0, 0.0));
        float back = pow(max(dot(-V, normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-4)), 0.0), 2.0);
        float crest = smoothstep(0.1, 1.3, vH) * near;
        vec3 body = uDeep * (uSkyC + 0.25 * uSunC * s) + uBody * (uSkyC * 0.35 + uSunC * 0.28 * s * (0.3 + back)) * (0.2 + crest * 0.95 + 0.35 * (1.0 - smoothstep(0.0, 11.0, D)));
        vec3 col = mix(body, refl, fres);
        vec3 H = uSunDir + V;
        H /= max(length(H), 1e-3);
        col += uSunColor * s * pow(max(dot(N, H), 0.0), mix(420.0, 160.0, smoothstep(30.0, 600.0, dist))) * 5.0 * fres * 6.0;
        // foam: lace on the backs of the swells, lines that run ashore, and a churn at the foot of the rocks
        vec2 q = p + w * 0.5 + 1.3 * vec2(dsNoise(p * 0.4), dsNoise(p * 0.4 + 9.0));
        // suds: a torn sheet full of round holes, finer than that with distance only a paleness
        float fine = 1.0 - smoothstep(0.25, 1.2, px * 3.0);
        float web = 1.0 - min(abs(dsNoise(q * 0.8) - 0.5), abs(dsNoise(q * 1.9 + 5.0) - 0.5)) * 4.4;
        float suds = mix(0.5, dsNoise(q * 4.3 + 3.0) * 0.55 + dsNoise(q * 9.7) * 0.45, fine);
        float lace = smoothstep(0.62, 1.02, web * 0.72 + suds * 0.62 - 0.08);
        float patchy = dsNoise(p * 0.07 + w * 0.1);
        float caps = smoothstep(0.75, 1.35, vH + (patchy - 0.5) * 1.3) * near * min(uSwell, 1.4);
        float roll = 0.5 + 0.5 * sin(D * 0.62 + uTime * 0.85 + dsNoise(p * 0.08) * 5.0);
        float line = smoothstep(0.8, 1.0, roll) * (1.0 - smoothstep(6.0, 15.0, D)) * smoothstep(0.3, 0.6, dsNoise(p * 0.16 + 3.0) + 0.2 * uSwell);
        float churn = 1.0 - smoothstep(0.4, 2.2 + 1.2 * uSwell, D + (dsNoise(p * 0.7 - w * 0.4) - 0.5) * 3.0);
        float trail = (1.0 - smoothstep(4.0, 15.0, D)) * smoothstep(0.35, 0.7, dsNoise(p * 0.2 + 11.0)) * 0.55;
        float foam = clamp(max(max(caps * lace * 0.8, trail * lace), max(line * (0.25 + 0.75 * lace), churn * (0.3 + 0.7 * lace + 0.25 * dsNoise(p * 5.0)))), 0.0, 1.0);
        vec3 white = vec3(0.86, 0.9, 0.92) * (uSkyC * 0.95 + uSunC * s * (0.12 + 0.55 * max(dot(N, uSunDir), 0.0)));
        col = mix(col, white, foam * 0.94);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  }));
  m.frustumCulled = false;
  return m;
}

// Where a swell meets a wall it goes straight up, hangs, and comes down as rain. Everything is worked out
// from the clock and the same surge that wets the stones.
function spray(atmo, shared, M, rng, hits, each) {
  const n = hits.length * each, a = new Float32Array(n * 4), v = new Float32Array(n * 4);
  hits.forEach(([x, y, z, k], i) => {
    for (let j = 0; j < each; j++) {
      const q = i * each + j, up = Math.pow(rng.next(), 0.7);
      a.set([x + rng.range(-1.8, 1.8), y, z + rng.range(-2.4, 2.4), rng.next()], q * 4);
      v.set([rng.range(-2.4, 1.0) * k, lerp(2.5, 10.5, up) * Math.sqrt(k * M.swell), rng.range(-1.8, 1.8) * k, k], q * 4);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aA', new THREE.BufferAttribute(a, 4));
  g.setAttribute('aV', new THREE.BufferAttribute(v, 4));
  const uPx = { value: 700 };
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'Spray', uniforms: { ...atmo.uniforms, ...shared, uPx }, transparent: true, depthWrite: false,
    vertexShader: NOISE_GLSL + /* glsl */ `
      attribute vec4 aA;
      attribute vec4 aV;
      uniform float uTime;
      uniform float uPx;
      uniform vec3 uSunDir;
      varying float vA;
      varying vec3 vView;
      varying float vSeed;
      varying float vBack;
      void main() {
        vec2 o = vec2(aA.x, aA.z);
        float ph = uTime * 0.5 + 0.8 * dsNoise(o * 0.045) * 6.283 + o.y * 0.05;
        float t = fract((ph + 0.75) / 6.28318) * 12.566 - aA.w * 0.7; // seconds since it struck
        float life = 2.9;
        float on = step(0.0, t) * step(t, life);
        float k = (1.0 - exp(-0.9 * max(t, 0.0))) / 0.9;
        vec3 p = aA.xyz + aV.xyz * k;
        p.y -= 3.6 * t * t * on;
        p.x += 0.5 * t * on;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        vSeed = aA.w;
        float u = clamp(t / life, 0.0, 1.0);
        vA = on * smoothstep(0.0, 0.05, u) * pow(1.0 - u, 1.8) * (1.0 - 0.45 * pow(fract(aA.w * 7.3), 2.0)) * smoothstep(-0.6, 0.3, p.y);
        float size = (0.16 + 0.95 * u) * (0.26 + 0.8 * pow(fract(aA.w * 7.3), 2.0)) * aV.w;
        vec3 d = p - cameraPosition;
        vBack = pow(max(dot(d / max(length(d), 1e-3), uSunDir), 0.0), 6.0);
        gl_PointSize = clamp(size * uPx / max(-mv.z, 0.5), 1.0, 160.0);
        gl_Position = vA > 0.001 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uSunC;
      uniform vec3 uSkyC;
      varying float vA;
      varying vec3 vView;
      varying float vSeed;
      varying float vBack;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = length(q) * 2.0;
        float n = dsNoise(q * 7.0 + vSeed * 90.0) * 0.6 + dsNoise(q * 19.0 + vSeed * 40.0) * 0.4;
        float a = (1.0 - smoothstep(0.25, 1.0, r + (n - 0.5) * 0.9)) * vA * 0.7;
        if (a < 0.01) discard;
        vec3 col = vec3(0.88, 0.92, 0.94) * (uSkyC + uSunC * (0.2 + 0.7 * vBack));
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
  }));
  m.frustumCulled = false;
  m.renderOrder = 8;
  return { object: m, update(t, camera, h) { uPx.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360)); } };
}

// more headlands, far out to the left, each fainter
function farIsles(atmo, noise, M) {
  const pos = [], idx = [];
  for (const [a0, a1, dist, high, s] of [[-0.98, -0.5, 1500, 95, 1], [-0.62, -0.3, 2600, 150, 9], [-0.36, -0.1, 3600, 130, 21]]) {
    const N = 60, base = pos.length / 3;
    for (let i = 0; i <= N; i++) {
      const u = i / N, a = lerp(a0, a1, u), x = Math.sin(a) * dist, z = -Math.cos(a) * dist;
      const cliff = smoothstep(0, 0.05, u) * smoothstep(0, 0.12, 1 - u);
      pos.push(x, -5, z, x, high * cliff * (0.55 + 0.45 * fbm2(noise, u * 4 + s, s, 5)), z);
      if (i < N) idx.push(base + i * 2, base + i * 2 + 2, base + i * 2 + 1, base + i * 2 + 2, base + i * 2 + 3, base + i * 2 + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'FarIsles', side: THREE.DoubleSide, uniforms: { ...atmo.uniforms, uInk: { value: new THREE.Vector3(...lin(M.sky.zenith, 0.32)) } },
    vertexShader: 'varying vec3 vView; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: `${NOISE_GLSL}${ATMO_GLSL} uniform vec3 uInk; varying vec3 vView; void main() { gl_FragColor = vec4(atmoFog(uInk, vView * 0.42), 1.0); }`,
  }));
  m.frustumCulled = false;
  return m;
}

// how far it is to the nearest rock, for every spot of water: a rough map is enough
function shoreMap(cells) {
  const W = 256, H = 256, d = new Float32Array(W * H).fill(1e3);
  const sx = (FIELD.x1 - FIELD.x0) / W, sz = (FIELD.z1 - FIELD.z0) / H;
  for (const c of cells) {
    if (c.foot > 0 || c.top < -0.5) continue;
    const i = Math.floor((c.x - FIELD.x0) / sx), j = Math.floor((c.z - FIELD.z0) / sz);
    if (i >= 0 && j >= 0 && i < W && j < H) { d[j * W + i] = 0; if (c.pitch > 1 && i + 1 < W && j + 1 < H) { d[j * W + i + 1] = 0; d[(j + 1) * W + i] = 0; } }
  }
  const D = Math.hypot(sx, sz);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (i) d[k] = Math.min(d[k], d[k - 1] + sx); if (j) { d[k] = Math.min(d[k], d[k - W] + sz); if (i) d[k] = Math.min(d[k], d[k - W - 1] + D); if (i < W - 1) d[k] = Math.min(d[k], d[k - W + 1] + D); } }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) { const k = j * W + i; if (i < W - 1) d[k] = Math.min(d[k], d[k + 1] + sx); if (j < H - 1) { d[k] = Math.min(d[k], d[k + W] + sz); if (i) d[k] = Math.min(d[k], d[k + W - 1] + D); if (i < W - 1) d[k] = Math.min(d[k], d[k + W + 1] + D); } }
  const out = new Uint8Array(W * H * 4);
  for (let k = 0; k < W * H; k++) out[k * 4] = Math.min(255, (d[k] / 40) * 255);
  const t = new THREE.DataTexture(out, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
