import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { createFlutter } from '../flora.js';
import { createParticles } from '../particles.js';
import { bakeLight, limb, paint } from '../natureKit.js';
import { clamp, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// Looking down at a slant into a garden pond. One unit is about ten centimetres, so a big koi is seven
// units long. Nothing is rendered twice: the pebbles, the shadows and the fish each work out for
// themselves how the ripples above them bend the view, and the surface only adds what it reflects.

const FLOOR = -6.2; // where the pebbles appear to lie
const RINGS = 8;
const LAMPS = 3;

const MOODS = {
  autumn: {
    sun: [-108, 47], sunCol: ['#ffe2b4', 3.0], amb: ['#7fa3bd', 0.4], deep: ['#062826', 0.5], sig: [0.23, 0.115, 0.13],
    skyUp: ['#4a90dc', 1.3], skyLow: ['#cfe4f4', 1.5], canopy: ['#c02a0c', 0.9], canopyLit: ['#ff8a2c', 2.2], cover: 0.42, padDim: 0.95, caustic: 1.0, dapple: 0.86,
    leaf: 'maple', leaves: ['#c8230c', '#e4491a', '#f08a22', '#a8160e', '#f2b63a'], floaters: 46, pink: 0.75, wind: 0.7,
    grade: { contrast: 1.07, saturation: 1.1, lift: '#04080a' }, exposure: 1.0, bloom: [0.22, 0.5, 1.0],
  },
  blossom: {
    sun: [104, 42], sunCol: ['#ffd8c0', 2.9], amb: ['#c4c4e0', 0.72], deep: ['#2a7478', 0.62], sig: [0.155, 0.075, 0.08],
    skyUp: ['#8fb0ea', 0.9], skyLow: ['#ffe0e4', 1.15], canopy: ['#e07aa0', 1.0], canopyLit: ['#ffd2dc', 1.9], cover: 0.47, caustic: 1.0, dapple: 0.62,
    leaf: 'blossom', leaves: ['#ffc4d4', '#ffdbe4', '#ffaac2', '#fff0f2'], floaters: 190, pink: 0.15, wind: 0.55,
    grade: { contrast: 1.09, saturation: 1.16, lift: '#06090e' }, exposure: 1.0, bloom: [0.25, 0.6, 1.0],
  },
  rain: {
    sun: [10, 62], sunCol: ['#cfe0dc', 0.75], amb: ['#a9c2bd', 0.95], deep: ['#0f3a30', 0.6], sig: [0.19, 0.075, 0.1],
    skyUp: ['#8ea6a8', 0.95], skyLow: ['#cad8d4', 1.05], canopy: ['#1f4a22', 0.45], canopyLit: ['#5c8a3a', 0.7], cover: 0.52, caustic: 0.0, dapple: 0.25,
    leaf: 'maple', leaves: ['#3f8a2c', '#5aa836', '#2f7430', '#86bc3e'], floaters: 14, pink: 0.95, wind: 0.5, rain: 1,
    grade: { contrast: 1.08, saturation: 1.08, lift: '#04080a' }, exposure: 1.05, bloom: [0.25, 0.5, 0.95],
  },
  moon: {
    sun: [-6, 40], sunCol: ['#a9c4ff', 1.15], amb: ['#5470b4', 0.42], deep: ['#061a38', 0.6], sig: [0.17, 0.095, 0.07],
    skyUp: ['#0b1840', 0.9], skyLow: ['#27407c', 0.9], canopy: ['#0a1026', 0.5], canopyLit: ['#26386a', 0.6], cover: 0.45, caustic: 0.55, dapple: 0.4, padDim: 0.55,
    leaf: 'maple', leaves: ['#5a2a3c', '#6c3440', '#44304c'], floaters: 22, pink: 0.35, wind: 0.42, night: 1,
    grade: { contrast: 1.05, saturation: 1.12, lift: '#03060f' }, exposure: 1.15, bloom: [0.4, 0.6, 0.95],
  },
};

const rgb = ([hex, k]) => new THREE.Color(...lin(hex, k));

// ---------------------------------------------------------------------------------------------
// Shared by everything in and on the water

const POND_GLSL = NOISE_GLSL + /* glsl */ `
#define RINGS ${RINGS}
#define LAMPS ${LAMPS}
uniform float uTime;
uniform vec3 uSun;       // towards the light
uniform vec3 uSunCol;
uniform vec3 uAmb;
uniform vec3 uDeep;      // what the water itself glows with
uniform vec3 uSig;       // how fast it swallows red, green and blue
uniform vec4 uRing[RINGS]; // x, z, age, strength
uniform vec4 uLamp[LAMPS]; // position, brightness
uniform vec4 uLook;      // wind ripples, caustics, dapple, rain

vec2 ringSlope(vec2 p) {
  vec2 s = vec2(0.0);
  for (int i = 0; i < RINGS; i++) {
    vec2 d = p - uRing[i].xy;
    float r = length(d);
    float front = uRing[i].z * 2.6;
    float x = r - front;
    if (uRing[i].w <= 0.0 || x > 2.0) continue;
    float env = exp(-x * x * (x > 0.0 ? 2.4 : 0.22)) * exp(-uRing[i].z * 0.42) * uRing[i].w / (0.7 + r * 0.16);
    s += d / max(r, 1e-3) * cos(x * 4.6) * env * smoothstep(0.0, 0.5, r);
  }
  return s;
}
vec2 windSlope(vec2 p) {
  float t = uTime;
  vec2 s = vec2(0.0);
  s += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 0.62 - t * 0.9) * 0.05;
  s += vec2(-0.5, 0.86) * cos(dot(p, vec2(-0.5, 0.86)) * 0.95 - t * 1.15 + 1.0) * 0.045;
  s += vec2(0.98, -0.2) * cos(dot(p, vec2(0.98, -0.2)) * 1.7 + sin(p.y * 0.4) - t * 1.6 + 2.0) * 0.035;
  s += vec2(0.3, 0.95) * cos(dot(p, vec2(0.3, 0.95)) * 2.6 + sin(p.x * 0.5) - t * 2.0 + 4.0) * 0.028;
  float gust = dsNoise(p * 0.07 + vec2(t * 0.06, -t * 0.04));
  return s * uLook.x * (0.35 + 1.3 * gust);
}
vec2 rainSlope(vec2 p) {
  vec2 s = vec2(0.0);
  for (int k = 0; k < 4; k++) {
    float size = 2.3 + float(k) * 0.55;
    vec2 q = p / size + float(k) * 13.7;
    vec2 id = floor(q);
    float h = dsHash12(id + float(k) * 7.0);
    float cyc = uTime * (0.55 + 0.25 * h) + h * 17.0;
    float age = fract(cyc);
    vec2 o = 0.5 + 0.3 * (vec2(dsHash12(id + floor(cyc)), dsHash12(id * 1.7 + floor(cyc) + 5.0)) - 0.5);
    vec2 d = (fract(q) - o) * size;
    float r = length(d);
    float x = r - age * size * 0.42;
    s += d / max(r, 1e-3) * cos(x * 11.0) * exp(-x * x * 16.0) * (1.0 - age) * (1.0 - age);
  }
  return s * 0.5;
}
vec2 pondSlope(vec2 p) {
  vec2 s = windSlope(p) + ringSlope(p) * 0.62;
  if (uLook.w > 0.0) s += rainSlope(p) * uLook.w;
  return s;
}
// where the line of sight to something under water crosses the surface
vec2 pondAbove(vec3 w) {
  vec3 v = cameraPosition - w;
  return w.xz + v.xz * (-w.y / max(v.y, 0.1));
}
// how far the ripples up there shift what we see down here
vec2 pondBend(vec3 w) { return pondSlope(pondAbove(w)) * (-w.y) * 0.27; }

float pondCell(vec2 p, float t) {
  vec2 i = floor(p), f = fract(p);
  float d = 4.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    float h = dsHash12(i + g);
    vec2 o = 0.5 + 0.42 * sin(t + 6.2831 * vec2(h, fract(h * 57.3)));
    vec2 r = g + o - f;
    d = min(d, dot(r, r));
  }
  return sqrt(max(d, 1e-6));
}
// sunlight gathered into a net by the ripples
float pondCaustic(vec2 p) {
  p += 0.5 * vec2(dsNoise(p * 0.5 + uTime * 0.12), dsNoise(p * 0.5 + 9.0 - uTime * 0.1));
  float a = pondCell(p * 0.5, uTime * 0.9);
  float b = pondCell(p * 0.72 + 4.7, -uTime * 0.75);
  float c = min(a, b) * 1.32;
  c = c * c * c;
  return c * c * 5.5 + c * 0.35;
}
// pools of sun between the shadows of the boughs overhead
float pondDapple(vec2 p) {
  vec2 q = p * 0.085 + vec2(sin(uTime * 0.07) * 0.06, uTime * 0.004);
  float n = dsNoise(q + 3.3) * 0.6 + dsNoise(q * 2.6 + 11.0) * 0.27 + dsNoise(q * 7.0) * 0.13;
  return mix(1.0, smoothstep(0.36, 0.6, n), uLook.z);
}
vec3 pondLamps(vec3 p, vec3 n) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < LAMPS; i++) {
    vec3 d = uLamp[i].xyz - p;
    float q = max(dot(d, d), 0.05);
    s += vec3(1.0, 0.5, 0.17) * uLamp[i].w * (0.35 + 0.65 * max(dot(n, d) / sqrt(q), 0.0)) / (1.0 + q * 0.09);
  }
  return s;
}
// light arriving at a point under water
vec3 pondLight(vec3 w, vec3 n) {
  vec2 up = w.xz - uSun.xz / max(uSun.y, 0.3) * w.y * 0.75;
  float dap = pondDapple(up);
  float ndl = max(dot(n, normalize(vec3(uSun.x * 0.7, uSun.y + 0.25, uSun.z * 0.7))), 0.0);
  float ca = uLook.y > 0.0 ? pondCaustic(up) * uLook.y : 0.5;
  vec3 dim = exp(w.y * uSig * 0.55);
  return (uSunCol * dap * ndl * (0.42 + ca) + uAmb * (0.55 + 0.45 * n.y)) * dim + pondLamps(w, n);
}
vec3 pondWater(vec3 col, vec3 w) {
  float len = -w.y / max(normalize(cameraPosition - w).y, 0.2) * 0.8;
  vec3 tr = exp(-max(len, 0.0) * uSig);
  return col * tr + uDeep * (uAmb + uSunCol * 0.12) * (1.0 - tr);
}
`;

// ---------------------------------------------------------------------------------------------
// Koi. Body and fins are modelled straight, along s from nose (0) to tail (1), and bent in the shader.

const PROFILE = [
  // s, half width, half height, belly drop
  [0.0, 0.018, 0.016, 0.0], [0.012, 0.036, 0.032, 0.0], [0.045, 0.057, 0.05, 0.0], [0.1, 0.075, 0.074, 0.004], [0.17, 0.089, 0.094, 0.008], [0.27, 0.099, 0.112, 0.01],
  [0.38, 0.099, 0.116, 0.01], [0.5, 0.088, 0.104, 0.008], [0.62, 0.069, 0.082, 0.005], [0.73, 0.048, 0.06, 0.002], [0.82, 0.031, 0.044, 0], [0.88, 0.022, 0.042, 0], [0.92, 0.008, 0.044, 0],
];
function profileAt(s) {
  let i = 0;
  while (i < PROFILE.length - 2 && s > PROFILE[i + 1][0]) i++;
  const [a, b] = [PROFILE[i], PROFILE[i + 1]];
  const t = clamp((s - a[0]) / (b[0] - a[0]), 0, 1);
  return [1, 2, 3].map((k) => {
    // Catmull-Rom through the neighbours, so the outline has no corners
    const p0 = PROFILE[Math.max(i - 1, 0)][k], p1 = a[k], p2 = b[k], p3 = PROFILE[Math.min(i + 2, PROFILE.length - 1)][k];
    return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);
  });
}

function bodyGeometry() {
  const pos = [], idx = [], info = [];
  const NS = 40, NA = 18;
  for (let i = 0; i <= NS; i++) {
    const u = i / NS;
    const s = 0.92 * (u < 0.3 ? u * u * 1.6667 + u * 0.35 * (1 - u / 0.3) * 0.6 : 0.15 + (u - 0.3) * (0.85 / 0.7) * 1.0);
    const [w, h, drop] = profileAt(Math.min(s, 0.92));
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * Math.PI * 2;
      const c = Math.cos(a), q = Math.sin(a);
      // a little squarer than an ellipse, flatter on the back
      const k = 1 + 0.06 * Math.sin(2 * a) ** 2;
      pos.push(c * w * k, q * h * k * (q > 0 ? 0.92 : 1) - drop, Math.min(s, 0.92));
      info.push(a, 0);
    }
  }
  for (let i = 0; i < NS; i++) for (let j = 0; j < NA; j++) {
    const a = i * (NA + 1) + j, b = a + NA + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // weld the seam's normals
  const n = g.attributes.normal;
  for (let i = 0; i <= NS; i++) {
    const a = i * (NA + 1), b = a + NA;
    const v = new THREE.Vector3(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  const eyes = [-1, 1].map((s) => {
    const e = new THREE.SphereGeometry(0.0125, 9, 7);
    e.scale(0.75, 1, 1);
    e.translate(s * 0.057, 0.014, 0.062);
    e.deleteAttribute('uv');
    e.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Array(e.attributes.position.count * 2).fill(0).map((_, i) => (i % 2 ? 1 : 0)), 2));
    return e;
  });
  // two pairs of short whiskers at the corners of the mouth
  const whiskers = [-1, 1].map((s) => {
    const e = limb(new THREE.Vector3(s * 0.026, -0.012, 0.012), new THREE.Vector3(s * 0.052, -0.03, -0.004), 0.004, 0.0012, 4);
    e.deleteAttribute('uv');
    e.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Array(e.attributes.position.count * 2).fill(0).map((_, i) => (i % 2 ? 2 : 0)), 2));
    return e;
  });
  return mergeGeometries([g, ...eyes, ...whiskers]);
}

// Every fin is a fan of rays: aFin = (along the ray 0..1, across the fan 0..1, which fin).
function finGeometry() {
  const pos = [], fin = [], idx = [];
  const fan = (kind, nR, nL, at) => {
    const o = pos.length / 3;
    for (let j = 0; j <= nR; j++) for (let i = 0; i <= nL; i++) {
      pos.push(...at(j / nR, i / nL));
      fin.push(i / nL, j / nR, kind);
    }
    for (let j = 0; j < nR; j++) for (let i = 0; i < nL; i++) {
      const a = o + j * (nL + 1) + i, b = a + nL + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  };
  for (const s of [-1, 1]) {
    // pectorals: round paddles held out from behind the gills
    fan(0, 10, 5, (v, u) => {
      const a = lerp(0.95, 2.35, v);
      const L = 0.165 * Math.pow(Math.sin(Math.PI * clamp(0.14 + v * 0.8, 0, 1)), 0.55) * (1 - 0.18 * v);
      return [s * (0.074 + Math.sin(a) * L * u), -0.045 - 0.012 * u, 0.185 + v * 0.035 - Math.cos(a) * L * u];
    });
    // pelvics
    fan(1, 6, 4, (v, u) => {
      const a = lerp(1.35, 2.5, v);
      const L = 0.09 * Math.pow(Math.sin(Math.PI * clamp(0.16 + v * 0.75, 0, 1)), 0.6);
      return [s * (0.05 + Math.sin(a) * L * u), -0.075 - 0.02 * u, 0.5 + v * 0.03 - Math.cos(a) * L * u];
    });
  }
  // dorsal: a long sail, tall in front
  fan(2, 14, 4, (v, u) => {
    const s0 = lerp(0.33, 0.66, v);
    const h = 0.078 * Math.pow(Math.min(1, v * 6 + 0.12), 0.7) * (1 - 0.62 * v);
    return [0, profileAt(s0)[1] * 0.9 + h * u, s0 + (0.03 + 0.055 * v) * u];
  });
  // anal fin
  fan(4, 5, 3, (v, u) => [0, -profileAt(0.72)[1] - 0.055 * u * (1 - 0.4 * v), 0.7 + v * 0.05 + 0.05 * u]);
  // tail: two soft lobes with a notch between
  fan(3, 20, 7, (v, u) => {
    const a = (v - 0.5) * 2;
    const L = 0.115 + 0.105 * Math.pow(Math.abs(a), 1.25) - 0.03 * smoothstep(0.86, 1, Math.abs(a));
    const ang = a * 0.72;
    return [0, a * 0.036 + Math.sin(ang) * L * u, 0.885 + Math.cos(ang) * L * u];
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFin', new THREE.Float32BufferAttribute(fin, 3));
  g.setIndex(idx);
  return g;
}

const KOI_VERT = /* glsl */ `
  attribute vec4 aPos;  // where it is, and how long
  attribute vec4 aDir;  // heading (x, z), bend, stroke
  attribute vec4 aBase; // body colour, seed
  attribute vec4 aMark; // patch colour, how much of it
  attribute vec4 aKind; // black, head spot, metal, fin length
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vRest;
  varying vec4 vBase;
  varying vec4 vMark;
  varying vec4 vKind;

  float koiSide(float s) {
    float q = s - 0.36;
    return aDir.z * q * q * 0.5 + (0.006 + 0.075 * s * s) * sin(aDir.w - s * 5.4);
  }
  // rest pose (across, up, along) to the world
  vec3 koiBend(vec3 p, inout vec3 n) {
    float s = p.z;
    float slope = (koiSide(s + 0.02) - koiSide(s - 0.02)) / 0.04;
    vec2 tn = normalize(vec2(slope, 1.0)); // across, along
    vec3 q = vec3(koiSide(s) + p.x * tn.y, p.y, s - p.x * tn.x);
    n = vec3(n.x * tn.y + n.z * tn.x, n.y, n.z * tn.y - n.x * tn.x);
    vec2 h = aDir.xy;
    vec2 r = vec2(-h.y, h.x);
    vec3 w = vec3(r.x * q.x - h.x * (q.z - 0.36), q.y, r.y * q.x - h.y * (q.z - 0.36));
    n = vec3(r.x * n.x - h.x * n.z, n.y, r.y * n.x - h.y * n.z);
    n /= max(length(n), 1e-4);
    return aPos.xyz + w * aPos.w;
  }
  void koiOut(vec3 w, vec3 n) {
    vN = n;
    vW = w;
    vBase = aBase; vMark = aMark; vKind = aKind;
    w.y = min(w.y, -0.03);
    w.xz += pondBend(w);
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }
`;

const KOI_SKIN = /* glsl */ `
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vRest;
  varying vec4 vBase;
  varying vec4 vMark;
  varying vec4 vKind;
  // which pigment is where: big islands of colour along the back, smaller ink blots over them
  vec3 koiSkin(vec3 p, float soft) {
    float sd = vBase.w * 61.7;
    vec3 q = vec3(p.x * 6.5, p.y * 4.0, p.z * 6.2) + sd;
    float n = dsNoise3(q) * 0.78 + dsNoise3(q * 2.7 + 3.0) * 0.17 + dsNoise3(q * 7.0) * 0.05;
    float back = smoothstep(-0.075, 0.0, p.y);
    vec3 c = vBase.rgb;
    float e = 0.012 + soft;
    float red = smoothstep(-e, e, n - (1.0 - vMark.w)) * back * smoothstep(0.018, 0.034, p.z);
    c = mix(c, vMark.rgb * (0.86 + 0.28 * n), red);
    if (vKind.y > 0.0) {
      float d = length(vec2(p.x, (p.z - 0.105) * 0.92)) - 0.041 - 0.006 * dsNoise(p.xz * 60.0);
      c = mix(c, vMark.rgb, (1.0 - smoothstep(-0.004, 0.004 + soft * 0.1, d)) * step(0.0, p.y));
    }
    if (vKind.x > 0.0) {
      vec3 k = vec3(p.x * 9.0, p.y * 6.0, p.z * 9.5) + sd * 1.7 + 20.0;
      float m = dsNoise3(k) * 0.7 + dsNoise3(k * 2.4) * 0.24 + dsNoise3(k * 6.0) * 0.06;
      c = mix(c, vec3(0.012, 0.014, 0.02), smoothstep(-e, e, m - (1.0 - vKind.x)) * smoothstep(-0.095, -0.04, p.y));
    }
    return c;
  }
`;

const BODY_FRAG = /* glsl */ `
  varying vec2 vInfo;
  void main() {
    vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
    vec3 p = vRest;
    vec3 c = koiSkin(p, 0.0);
    float gloss = 1.0;
    if (vInfo.y > 1.5) c = vBase.rgb * 0.8;
    else if (vInfo.y > 0.5) { c = vec3(0.01); gloss = 3.0; }
    else {
      // rows of overlapping scales from the gills back
      float onBody = smoothstep(0.185, 0.23, p.z + 0.25 * abs(p.x)) * smoothstep(-0.09, -0.03, p.y);
      vec2 g = vec2(vInfo.x * 6.0, p.z * 46.0);
      float fw = max(fwidth(g.y), 1e-4);
      float row = floor(g.y);
      vec2 f = vec2(fract(g.x + 0.5 * mod(row, 2.0)) - 0.5, fract(g.y));
      float arc = length(vec2(f.x * 1.15, f.y - 0.12)) ;
      float rim = smoothstep(0.42, 0.78, arc);
      float show = onBody * (1.0 - smoothstep(0.25, 0.7, fw));
      float net = 1.0 - (0.06 + 0.4 * vKind.z) * rim * show * (0.5 + 0.5 * smoothstep(0.0, 0.05, p.y));
      c *= net;
      // gill cover and the line of the mouth
      float gill = abs(p.z - 0.172 - 1.2 * p.x * p.x * 9.0 * 0.12 + p.y * 0.18);
      c *= 1.0 - 0.32 * (1.0 - smoothstep(0.002, 0.012, gill)) * smoothstep(0.045, 0.07, abs(p.x));
      n = normalize(n + vec3(f.x, 0.0, 0.0) * (0.1 + 0.2 * vKind.z) * show + 1e-4);
    }
    vec3 L = pondLight(vW, n);
    vec3 V = normalize(cameraPosition - vW);
    vec3 H = normalize(uSun + V + vec3(0.0, 1e-3, 0.0));
    float sheen = pow(max(dot(n, H), 0.0), mix(26.0, 12.0, vKind.z)) * (0.16 + 0.55 * vKind.z) * gloss;
    float under = smoothstep(-1.0, 0.35, n.y); // the belly turns into shade
    vec3 col = c * L * (0.35 + 0.65 * under) + (uSunCol * 0.6 + uAmb * 0.3) * mix(vec3(1.0), c * 2.0, vKind.z) * sheen * pondDapple(vW.xz) * exp(vW.y * uSig.y);
    col /= 1.0 + 0.32 * max(col.r, max(col.g, col.b)); // white backs in full sun keep their shape
    gl_FragColor = vec4(pondWater(col, vW), 1.0);
  }
`;

const FIN_VERT = /* glsl */ `
  attribute vec3 aFin;
  varying vec3 vFin;
  void main() {
    vFin = aFin;
    vec3 p = position;
    float u = aFin.x, k = aFin.z, sd = aBase.w * 40.0;
    float sg = p.x < 0.0 ? -1.0 : 1.0;
    float t = uTime;
    vec3 n = vec3(0.0, 1.0, 0.0);
    float grow = aKind.w;
    if (k < 1.5) {
      // paddles row slowly, out of step with each other
      vec3 root = k < 0.5 ? vec3(sg * 0.074, -0.045, 0.2) : vec3(sg * 0.05, -0.075, 0.515);
      vec3 d = (p - root) * mix(1.0, grow, k < 0.5 ? 1.0 : 0.8);
      float a = sin(t * (1.5 + 0.4 * sin(sd)) + sd + (sg > 0.0 ? 0.0 : 0.7) - k * 1.1 - u * 0.9) * (k < 0.5 ? 0.34 : 0.22) - 0.12;
      float c = cos(a), s = sin(a);
      d = vec3(d.x * c - sg * d.y * s * 0.0, d.y + abs(d.x) * s, d.z + abs(d.x) * 0.25 * (0.5 - 0.5 * c));
      p = root + d;
      n = normalize(vec3(-sg * s, c, 0.12));
    } else if (k < 2.5) {
      p.x += u * u * (0.022 * sin(aDir.w - p.z * 5.4 - 1.2) - aDir.z * 0.006);
      n = vec3(0.8, 0.6, 0.0);
    } else {
      p.z = 0.885 + (p.z - 0.885) * (k > 3.5 ? 1.0 : grow);
      p.y *= k > 3.5 ? 1.0 : mix(1.0, grow, 0.55);
      // the lobes trail behind the stroke and curl over, so the tail opens towards you
      float lag = (p.z - 0.86);
      p.x += lag * (0.34 * sin(aDir.w - 6.6) + (p.y) * 2.2 * sin(aDir.w * 0.5 + sd) ) + p.y * 0.55 * sign(sin(sd) + 0.01) * u;
      p.x += 0.012 * u * sin(aFin.y * 17.0 + t * 2.0 + sd);
      n = normalize(vec3(0.75, 0.62, 0.0));
    }
    vRest = position;
    vec3 w = koiBend(p, n);
    koiOut(w, n.y < 0.0 ? -n : n);
  }
`;

const FIN_FRAG = /* glsl */ `
  varying vec3 vFin;
  void main() {
    float u = vFin.x, v = vFin.y, k = vFin.z;
    float rays = k < 0.5 ? 13.0 : k < 1.5 ? 8.0 : k < 2.5 ? 17.0 : k < 3.5 ? 24.0 : 7.0;
    float r = abs(fract(v * rays + 0.5) - 0.5) * 2.0; // 0 on a ray
    float fw = clamp(fwidth(v * rays), 1e-4, 4.0);
    float ray = mix(1.0 - smoothstep(0.1, 0.45, r), 0.32, smoothstep(0.35, 1.0, fw));
    // rays fork towards the hem
    float r2 = abs(fract(v * rays * 2.0) - 0.5) * 2.0;
    ray = max(ray, (1.0 - smoothstep(0.1, 0.5, r2)) * smoothstep(0.45, 0.9, u) * 0.6 * (1.0 - smoothstep(0.2, 0.6, fw)));
    vec3 tint = koiSkin(vec3(0.02, 0.05, k > 2.5 && k < 3.5 ? 0.86 : k > 1.5 && k < 2.5 ? mix(0.33, 0.66, v) : 0.2), 0.03);
    vec3 pale = mix(vec3(0.94, 0.93, 0.9), vBase.rgb, 0.45);
    vec3 c = mix(mix(tint, pale, 0.35), pale, smoothstep(0.05, 0.6, u));
    c = mix(c, tint, ray * 0.4 * (1.0 - u));
    float hem = 1.0 - smoothstep(0.8, 1.0, u + 0.05 * sin(v * rays * 6.28));
    float side = smoothstep(0.0, 0.05, v) * (1.0 - smoothstep(0.95, 1.0, v));
    float a = (0.3 + 0.5 * ray + 0.35 * (1.0 - smoothstep(0.0, 0.35, u))) * mix(0.55, 1.0, hem) * mix(0.6, 1.0, side);
    a *= 1.0 - smoothstep(0.97, 1.0, u);
    vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
    vec3 L = pondLight(vW, vec3(0.0, 1.0, 0.0)) * (0.55 + 0.45 * n.y);
    gl_FragColor = vec4(pondWater(c * L * (0.75 + 0.45 * ray), vW), clamp(a, 0.0, 0.92));
  }
`;

// Kinds of koi: body, patches (colour, share), black share, spot on the head, metal
const WHITE = '#f3ede0', RED = '#e33a12', ORANGE = '#f2701a';
const KOI = {
  kohaku: { base: WHITE, mark: RED, share: 0.5, black: 0, spot: 0, metal: 0.05 },
  sanke: { base: WHITE, mark: '#dc3410', share: 0.46, black: 0.36, spot: 0, metal: 0.05 },
  showa: { base: '#f0e8da', mark: '#e2380e', share: 0.5, black: 0.53, spot: 0, metal: 0.08 },
  tancho: { base: '#f8f4ec', mark: '#e02a10', share: 0, black: 0, spot: 1, metal: 0.1 },
  ogon: { base: '#f0a62a', mark: '#ffcf62', share: 0.4, black: 0, spot: 0, metal: 0.9 },
  platinum: { base: '#e4e6e6', mark: '#ffffff', share: 0.3, black: 0, spot: 0, metal: 0.8 },
  hiutsuri: { base: '#f0641a', mark: '#ff8a2a', share: 0.4, black: 0.5, spot: 0, metal: 0.1 },
  shiro: { base: '#eee9dd', mark: WHITE, share: 0, black: 0.52, spot: 0, metal: 0.08 },
  orange: { base: '#f0560e', mark: ORANGE, share: 0.45, black: 0, spot: 0, metal: 0.25 },
  asagi: { base: '#7d9ab4', mark: '#b8c8d4', share: 0.42, black: 0, spot: 0, metal: 0.45 },
};
const SCHOOL = ['kohaku', 'ogon', 'showa', 'tancho', 'sanke', 'orange', 'shiro', 'kohaku', 'asagi', 'platinum', 'hiutsuri', 'sanke', 'ogon', 'kohaku'];

// ---------------------------------------------------------------------------------------------
// Water lilies

// A floating leaf of radius 1 with its slit, slightly dished, the rim lifting here and there.
function padGeometry(rng) {
  const pos = [], idx = [], nor = [];
  const NR = 7, NA = 56;
  const ph = [rng.range(0, 6), rng.range(0, 6)];
  const cut = 0.13;
  for (let i = 0; i <= NR; i++) for (let j = 0; j <= NA; j++) {
    const r = i / NR;
    const a = lerp(cut * (0.35 + 0.65 * r), Math.PI * 2 - cut * (0.35 + 0.65 * r), j / NA);
    const edge = 1 + 0.018 * Math.sin(a * 7 + ph[0]) + 0.02 * Math.sin(a * 3 + ph[1]) - 0.12 * Math.exp(-(Math.min(a, 6.283 - a) ** 2) * 18);
    const lift = 0.035 * r ** 5 * (1 + Math.sin(a * 3 + ph[1]) + 0.5 * Math.sin(a * 5 + ph[0])) - 0.012 * (1 - r);
    pos.push(Math.cos(a) * r * edge, lift, Math.sin(a) * r * edge);
    nor.push(-Math.cos(a) * r ** 3 * 0.2, 1, -Math.sin(a) * r ** 3 * 0.2);
  }
  for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) {
    const a = i * (NA + 1) + j, b = a + NA + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

// A lily of pointed petals in four whorls round a golden heart, about one unit across.
function lilyGeometry(rng, light, tip, open = 1) {
  const parts = [];
  const petal = (az, tilt, len, wide, k) => {
    const g = new THREE.PlaneGeometry(1, 1, 4, 7);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const v = p.getY(i) + 0.5;
      const x = p.getX(i) * 2;
      const w = wide * Math.pow(Math.max(Math.sin(Math.PI * Math.pow(v, 0.72)), 0), 0.8) * (1 - 0.15 * v);
      const cup = x * x * w * 0.42;
      const el = tilt + v * v * 0.35 * (1 - tilt / 1.6); // tips curl up
      const r = 0.05 + v * len;
      p.setXYZ(i, x * w, Math.sin(el) * r + cup * Math.cos(el), Math.cos(el) * r - cup * Math.sin(el));
    }
    g.rotateY(az);
    g.computeVertexNormals();
    // look at every petal from its inner face
    const n = g.attributes.normal;
    for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
    const o = g.toNonIndexed();
    o.deleteAttribute('uv');
    paint(o, (x, y, z) => {
      const r = Math.hypot(x, z, y) / (len + 0.05);
      const vein = 0.93 + 0.07 * Math.sin(Math.atan2(x, z || 1e-5) * 60);
      return mix3([0.95, 0.9, 0.82], tip, smoothstep(0.25, 1.02, r) * k).map((c) => c * vein * (0.55 + 0.45 * smoothstep(0.08, 0.6, r)));
    });
    parts.push(o);
  };
  const whorls = [
    [9, 0.12, 0.5, 0.115, 1.0], [9, 0.42, 0.48, 0.11, 0.85], [8, 0.78, 0.42, 0.095, 0.62], [6, 1.1, 0.32, 0.075, 0.4],
  ];
  whorls.forEach(([n, tilt, len, wide, k], w) => {
    for (let i = 0; i < n; i++) petal(((i + (w % 2) * 0.5) / n) * Math.PI * 2 + rng.range(-0.06, 0.06), lerp(1.35, tilt, open) + rng.range(-0.05, 0.05), len * rng.range(0.94, 1.05), wide, k);
  });
  for (let i = 0; i < 34; i++) {
    const a = i * 2.39996;
    const r = 0.02 + 0.1 * Math.sqrt(i / 34);
    const o = limb(new THREE.Vector3(Math.cos(a) * r * 0.7, 0.03, Math.sin(a) * r * 0.7), new THREE.Vector3(Math.cos(a) * r * 1.25, 0.17 - r * 0.35, Math.sin(a) * r * 1.25), 0.008, 0.011, 4).toNonIndexed();
    o.deleteAttribute('uv');
    parts.push(paint(o, (x, y) => mix3(lin('#c86a08'), lin('#ffd23a', 1.1), smoothstep(0.04, 0.15, y))));
  }
  const g = mergeGeometries(parts);
  return bakeLight(g, light, { translucency: 0.55 });
}

// ---------------------------------------------------------------------------------------------
// Leaves: a seven-pointed maple leaf or a five-petalled blossom, lying in the xz plane, unit size

function leafGeometry(kind) {
  const pts = [];
  if (kind === 'maple') {
    const lobes = [[0, 1], [0.72, 0.86], [1.38, 0.6], [2.1, 0.34]];
    const right = [];
    lobes.forEach(([a, r], i) => {
      right.push([a, r]);
      const next = lobes[i + 1];
      // shoulders of the lobe, then the bay before the next one
      right.push([a + 0.13, r * 0.66]);
      if (next) right.push([(a + next[0]) / 2 + 0.02, 0.3 * Math.min(1, next[1] + 0.35)], [next[0] - 0.14, next[1] * 0.64]);
    });
    right.push([2.75, 0.1]);
    for (const [a, r] of right) pts.push([Math.sin(a) * r, Math.cos(a) * r]);
    for (let i = right.length - 1; i > 0; i--) pts.push([-Math.sin(right[i][0]) * right[i][1], Math.cos(right[i][0]) * right[i][1]]);
  } else {
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2;
      const c = Math.abs(Math.cos(a * 2.5));
      pts.push([Math.sin(a) * (0.42 + 0.58 * Math.pow(c, 0.5) - (c > 0.97 ? 0.1 : 0)), Math.cos(a) * (0.42 + 0.58 * Math.pow(c, 0.5) - (c > 0.97 ? 0.1 : 0))]);
    }
  }
  const pos = [], tone = [];
  const push = ([x, z], t) => {
    const r = Math.hypot(x, z);
    pos.push(x, (kind === 'maple' ? -0.22 : 0.25) * r * r + 0.05 * Math.sin(x * 5), -z);
    tone.push(t);
  };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    push([0, 0], 0); push(b, 1); push(a, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aTone', new THREE.Float32BufferAttribute(tone, 1));
  g.computeVertexNormals();
  return g;
}

export default {
  id: 'koi-pond',
  title: 'Koi Pond',
  subtitle: 'Koi gliding under lily pads, seen from just above the water',
  swatch: ['#14504c', '#f0683a'],
  seed: 7,

  build({ scene, atmo, rng, camera, addUpdater }) {
    const moodName = rng.pick(['autumn', 'blossom', 'rain', 'moon']);
    const M = MOODS[moodName];
    const lite = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const sunDir = sunDirection(...M.sun);
    atmo.set({ zenith: M.skyUp, horizon: M.skyLow, ground: '#0a1412', sunDir, sunColor: M.sunCol, glow: [0, 8, 0, 1], horizonGlow: 0, fog: { density: 0 } });

    const rings = Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, 0, 0));
    const lamps = Array.from({ length: LAMPS }, () => new THREE.Vector4(0, -50, 0, 0));
    const shared = {
      uTime: atmo.uniforms.uTime,
      uSun: { value: sunDir },
      uSunCol: { value: rgb(M.sunCol) },
      uAmb: { value: rgb(M.amb) },
      uDeep: { value: rgb(M.deep) },
      uSig: { value: new THREE.Vector3(...M.sig) },
      uRing: { value: rings },
      uLamp: { value: lamps },
      uLook: { value: new THREE.Vector4(M.wind, M.caustic, M.dapple, M.rain ?? 0) },
    };
    const make = (name, vertexShader, fragmentShader, opts = {}, uniforms = {}) =>
      new THREE.ShaderMaterial({ name, uniforms: { ...shared, ...uniforms }, vertexShader: POND_GLSL + vertexShader, fragmentShader: POND_GLSL + fragmentShader, ...opts });

    // ---- the bed: rounded pebbles in every size, silted over between
    const bed = new THREE.Mesh(
      new THREE.PlaneGeometry(150, 110).rotateX(-Math.PI / 2).translate(0, FLOOR, -24),
      make(
        'PondBed',
        /* glsl */ `
        varying vec3 vW;
        void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
        /* glsl */ `
        varying vec3 vW;
        // nearest stone: offset to its middle, how far inside its rounded edge, its number
        vec4 stones(vec2 p) {
          p += 0.16 * vec2(dsNoise(p * 1.7), dsNoise(p * 1.7 + 9.0));
          vec2 i = floor(p), f = fract(p);
          float d1 = 9.0, d2 = 9.0, id = 0.0;
          vec2 o = vec2(0.0);
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(float(x), float(y));
            float h = dsHash12(i + g + 17.0);
            vec2 r = g + 0.5 + 0.34 * sin(6.2831 * vec2(h, fract(h * 91.7))) - f;
            float an = h * 40.0;
            vec2 e = vec2(r.x * cos(an) + r.y * sin(an), r.y * cos(an) - r.x * sin(an)) * vec2(1.0, 1.0 + 0.55 * fract(h * 7.7));
            float d = length(e) / (0.36 + 0.24 * fract(h * 37.0));
            if (d < d1) { d2 = d1; d1 = d; id = h; o = r; } else d2 = min(d2, d);
          }
          float gap = d2 - d1;
          float in_ = 1.0 - d1;
          float k = clamp(0.5 + 0.5 * (gap * 0.7 - in_) / 0.35, 0.0, 1.0);
          return vec4(o, mix(gap * 0.7, in_, k) - 0.35 * k * (1.0 - k), id);
        }
        vec3 stoneTint(float h) {
          vec3 c = mix(vec3(0.16, 0.17, 0.17), vec3(0.46, 0.42, 0.35), fract(h * 13.7));
          c = mix(c, vec3(0.42, 0.24, 0.15), step(0.82, fract(h * 5.3)));
          c = mix(c, vec3(0.62, 0.6, 0.55), step(0.9, fract(h * 29.1)));
          return mix(c, vec3(0.1, 0.14, 0.15), step(0.8, fract(h * 71.9)));
        }
        void main() {
          vec3 w = vW;
          w.xz += pondBend(vW);
          vec2 p = w.xz;
          float big = smoothstep(0.4, 0.55, dsNoise(p * 0.13 + 5.0));
          vec4 g = stones(p * 2.6 + 80.0);
          vec4 b = stones(p * 1.15 + 40.0);
          vec4 a = stones(p * 0.5);
          float tb = smoothstep(0.02, 0.1, b.z);
          float ta = smoothstep(0.02, 0.07, a.z) * step(0.45, fract(a.w * 53.0)) * big;
          float rb = smoothstep(-0.02, 0.42, b.z), ra = smoothstep(-0.02, 0.4, a.z);
          // light rolls round each stone; dark gravel shows between
          vec3 c = stoneTint(g.w) * 0.75 * smoothstep(-0.05, 0.3, g.z) + 0.012;
          vec3 n = normalize(vec3(-g.x * 0.8, 0.8, -g.y * 0.8));
          c *= mix(1.0, 0.35, tb < 0.5 ? smoothstep(-0.25, 0.0, b.z) : 0.0);
          c = mix(c, stoneTint(b.w) * (0.35 + 0.65 * rb), tb);
          n = normalize(mix(n, vec3(-b.x * 1.5 * (1.0 - 0.5 * rb), 0.8, -b.y * 1.5 * (1.0 - 0.5 * rb)), tb));
          c = mix(c, stoneTint(a.w) * 1.1 * (0.35 + 0.65 * ra), ta);
          n = normalize(mix(n, vec3(-a.x * 1.5 * (1.0 - 0.5 * ra), 0.8, -a.y * 1.5 * (1.0 - 0.5 * ra)), ta));
          float dome = ta;
          float grain = dsNoise(p * 6.0) * 0.6 + dsNoise(p * 17.0) * 0.4;
          c *= 0.72 + 0.55 * grain;
          // silt and a skin of green in the still corners
          float silt = smoothstep(0.45, 0.8, dsNoise(p * 0.19 + 21.0)) * (1.0 - 0.6 * dome);
          c = mix(c, vec3(0.17, 0.17, 0.09), silt * 0.55);
          gl_FragColor = vec4(pondWater(c * pondLight(w, n), vW), 1.0);
        }`,
      ),
    );
    scene.add(bed);

    // ---- lily pads, in two rafts that leave a clear channel for the fish
    const light = { sunDir, sun: lin(M.sunCol[0], M.sunCol[1] * 0.62), sky: lin(M.amb[0], M.amb[1] * 1.5), ground: lin(M.amb[0], M.amb[1] * 0.6) };
    const padGeo = [padGeometry(rng), padGeometry(rng)];
    const pads = [];
    const tryPad = (x, z, r, squeeze = 0.9) => {
      for (const p of pads) if (Math.hypot(p.x - x, p.z - z) < (p.r + r) * squeeze) return false;
      pads.push({ x, z, r, y: 0.05 + 0.03 * (pads.length % 4), a: rng.range(0, 6.283), h: rng.next() });
      return true;
    };
    const rafts = [
      { x: -13.5, z: 2.5, rx: 7.5, rz: 6, n: 11, r: [1.5, 2.7] },
      { x: 13.5, z: -9.5, rx: 9, rz: 7, n: 15, r: [1.3, 2.6] },
      { x: -13, z: -23, rx: 14, rz: 6, n: 15, r: [1.2, 2.3] },
      { x: 15, z: 6.5, rx: 5, rz: 3.5, n: 4, r: [1.4, 2.4] },
      { x: 4, z: -33, rx: 26, rz: 6, n: 16, r: [1.3, 2.4] },
    ];
    for (const f of rafts) {
      let left = f.n;
      for (let k = 0; k < 260 && left > 0; k++) {
        const a = rng.range(0, 6.283), q = Math.sqrt(rng.next());
        if (tryPad(f.x + Math.cos(a) * q * f.rx, f.z + Math.sin(a) * q * f.rz, rng.range(...f.r))) left--;
      }
    }
    tryPad(3.2, 4.2, 1.35);
    tryPad(-4.6, -13.5, 1.5);
    const padMat = make(
      'LilyPads',
      /* glsl */ `
      attribute vec4 aPad;  // x, z, radius, turn
      attribute vec2 aSkin; // height, seed
      varying vec3 vW;
      varying vec3 vN;
      varying vec2 vP;
      varying float vSeed;
      void main() {
        vP = position.xz;
        vSeed = aSkin.y;
        float c = cos(aPad.w), s = sin(aPad.w);
        vec3 q = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c) * aPad.z;
        vec2 sl = pondSlope(aPad.xy) * 0.35;
        q.y += dot(q.xz, sl) * 0.6;
        vN = normalize(vec3(normal.x * c - normal.z * s - sl.x, 1.0, normal.x * s + normal.z * c - sl.y));
        vW = q + vec3(aPad.x, aSkin.x, aPad.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
      }`,
      /* glsl */ `
      uniform vec3 uSkyUp;
      uniform vec3 uSkyLow;
      uniform float uDim;
      varying vec3 vW;
      varying vec3 vN;
      varying vec2 vP;
      varying float vSeed;
      void main() {
        float r = length(vP);
        float a = atan(vP.y, abs(vP.x) < 1e-5 ? 1e-5 : vP.x);
        // veins run out from the stalk and fork twice
        float fw = max(fwidth(r) * 1.5, 1e-3);
        float veins = 0.0;
        float n1 = 9.0;
        float wob = 0.12 * (dsNoise(vP * 5.0 + vSeed * 30.0) - 0.5);
        for (int i = 0; i < 3; i++) {
          float d = abs(fract((a / 6.2831 + wob * 0.12) * n1 + 0.5) - 0.5) * 6.2831 / n1 * r;
          float from = i == 0 ? 0.0 : i == 1 ? 0.34 : 0.66;
          veins = max(veins, (1.0 - smoothstep(0.006, 0.02 + fw, d)) * smoothstep(from, from + 0.12, r) * (1.0 - 0.25 * float(i)));
          n1 *= 2.0;
        }
        float mott = dsNoise(vP * 3.2 + vSeed * 50.0) * 0.6 + dsNoise(vP * 11.0 + vSeed * 20.0) * 0.4;
        vec3 leaf = mix(vec3(0.035, 0.13, 0.03), vec3(0.13, 0.3, 0.05), mott * 0.7 + 0.35 * vSeed);
        // some turn yellow or bronze from the rim inwards
        float age = smoothstep(0.62, 1.0, vSeed);
        leaf = mix(leaf, vec3(0.42, 0.33, 0.04), age * smoothstep(0.2, 1.0, r + mott * 0.4) * 0.75);
        leaf = mix(leaf, vec3(0.32, 0.09, 0.05), smoothstep(0.86, 1.0, r) * (0.35 + 0.4 * age));
        leaf = mix(leaf, vec3(0.26, 0.15, 0.05), smoothstep(0.7, 0.78, dsNoise(vP * 6.0 + vSeed * 90.0)) * 0.6 * age);
        leaf = mix(leaf, leaf * 1.7 + vec3(0.03, 0.05, 0.01), veins * 0.6);
        vec3 n = normalize(vN + vec3(0.0, 1e-3, 0.0));
        n = normalize(n + vec3(dsNoise(vP * 7.0 + 3.0) - 0.5, 0.0, dsNoise(vP * 7.0 + 13.0) - 0.5) * 0.22 + 1e-4);
        vec3 V = normalize(cameraPosition - vW);
        float dap = pondDapple(vW.xz);
        vec3 light = uSunCol * dap * max(dot(n, uSun), 0.0) * 0.72 + uAmb * 1.0 + pondLamps(vW, n) * 0.6;
        // beads of water sitting on the wax
        float wet = 0.0;
        vec2 bq = vP * 5.2 + vSeed * 11.0;
        vec2 bi = floor(bq);
        float bh = dsHash12(bi + floor(vSeed * 100.0));
        float br = 0.09 + 0.16 * fract(bh * 9.0);
        vec2 bd = fract(bq) - 0.5 - 0.2 * vec2(cos(bh * 40.0), sin(bh * 40.0));
        float bl = length(bd);
        float want = 0.78 - 0.45 * uLook.w;
        float bead = step(want, bh) * (1.0 - smoothstep(br * 0.85, br, bl)) * step(r, 0.9) * (1.0 - smoothstep(0.1, 0.3, fwidth(bq.x)));
        vec3 H = normalize(uSun + V + vec3(0.0, 1e-3, 0.0));
        if (bead > 0.0) {
          vec3 bn = normalize(vec3(bd.x / br, 0.75, bd.y / br));
          leaf *= mix(1.0, 0.72 + 0.9 * clamp(dot(bd / br, -uSun.xz) * 0.5 + 0.5, 0.0, 1.0), bead);
          wet = pow(max(dot(bn, H), 0.0), 90.0) * 5.0 * bead * dap + 0.08 * bead;
        }
        float fr = 0.035 + 0.6 * pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 5.0);
        vec3 col = leaf * uDim * light + mix(uSkyLow, uSkyUp, 0.4) * fr * (0.35 + 0.65 * mott);
        col += uSunCol * (pow(max(dot(n, H), 0.0), 42.0) * 0.17 * dap + wet);
        gl_FragColor = vec4(col, 1.0);
      }`,
      { side: THREE.DoubleSide },
      { uDim: { value: M.padDim ?? 1 }, uSkyUp: { value: rgb(M.skyUp) }, uSkyLow: { value: rgb(M.skyLow) } },
    );
    padGeo.forEach((geo, k) => {
      const mine = pads.filter((_, i) => i % 2 === k);
      const g = new THREE.InstancedBufferGeometry().copy(geo);
      g.setAttribute('aPad', new THREE.InstancedBufferAttribute(new Float32Array(mine.flatMap((p) => [p.x, p.z, p.r, p.a])), 4));
      g.setAttribute('aSkin', new THREE.InstancedBufferAttribute(new Float32Array(mine.flatMap((p) => [p.y, p.h])), 2));
      g.instanceCount = mine.length;
      const mesh = new THREE.Mesh(g, padMat);
      mesh.frustumCulled = false;
      scene.add(mesh);
    });

    // stalks rising from the bed to each leaf
    const stalks = [];
    for (const p of pads.slice(0, 46)) {
      const c = new THREE.CatmullRomCurve3([
        new THREE.Vector3(p.x, 0, p.z),
        new THREE.Vector3(p.x + rng.range(-0.5, 0.5), -1.8, p.z + rng.range(-0.5, 0.5)),
        new THREE.Vector3(p.x + rng.range(-1.6, 1.6), FLOOR * 0.65, p.z + rng.range(-1.6, 1.6)),
        new THREE.Vector3(p.x + rng.range(-2.4, 2.4), FLOOR, p.z + rng.range(-2.4, 2.4)),
      ]);
      const g = new THREE.TubeGeometry(c, 12, 0.085, 5);
      g.deleteAttribute('uv');
      stalks.push(g);
    }
    scene.add(
      new THREE.Mesh(
        mergeGeometries(stalks),
        make(
          'LilyStalks',
          /* glsl */ `
          varying vec3 vW;
          varying vec3 vN;
          void main() {
            vN = normal;
            vec3 w = position;
            w.x += sin(uTime * 0.6 + position.z) * 0.12 * smoothstep(0.0, -2.0, w.y);
            vW = w;
            if (w.y < 0.0) w.xz += pondBend(w);
            gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
          }`.replace('smoothstep(0.0, -2.0, w.y)', '(1.0 - smoothstep(-2.0, 0.0, w.y))'),
          /* glsl */ `
          varying vec3 vW;
          varying vec3 vN;
          void main() {
            vec3 n = normalize(vN + vec3(0.0, 1e-3, 0.0));
            gl_FragColor = vec4(pondWater(vec3(0.24, 0.2, 0.08) * pondLight(vW, n), vW), 1.0);
          }`,
        ),
      ),
    );

    // ---- blossoms
    const tip = mix3(lin('#ffb4cc'), lin('#e8327c'), M.pink);
    const flowers = [];
    const spots = [
      [-8.2, 0.4, 2.7, 0], [-15.2, -3.4, 2.4, 1], [8.8, -6.0, 2.8, 0], [16.5, -8.5, 2.5, 1], [-9.5, -18.5, 2.4, 0], [14.8, 3.6, 2.4, 1], [3, -29.5, 2.4, 0], [-20, -22, 2.5, 1], [20, -29, 2.6, 0], [11.6, -13.8, 1.7, 2], [-11.6, 5.3, 1.7, 2],
    ];
    const lilyGeo = [lilyGeometry(rng, light, tip), lilyGeometry(rng, light, mix3(tip, [1, 0.93, 0.9], 0.75)), lilyGeometry(rng, light, tip, 0.12)];
    const lilyMat = make(
      'Lilies',
      /* glsl */ `
      attribute vec3 color;
      varying vec3 vC;
      varying vec3 vW;
      varying float vGlow;
      attribute vec4 aAt;
      attribute vec2 aTurn;
      void main() {
        vC = color;
        vGlow = aTurn.y;
        float c = cos(aTurn.x), s = sin(aTurn.x);
        vec3 q = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c) * aAt.w;
        vec2 sl = pondSlope(aAt.xz) * 0.3;
        q.xz += sl * q.y * 0.6;
        vW = q + aAt.xyz;
        vW.y += sin(uTime * 0.8 + aAt.x) * 0.04;
        gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
      }`,
      /* glsl */ `
      varying vec3 vC;
      varying vec3 vW;
      varying float vGlow;
      void main() {
        vec3 c = vC * mix(0.62, 1.0, pondDapple(vW.xz));
        float heart = exp(-max(vW.y, 0.0) * 0.6);
        c += vC * pondLamps(vW, vec3(0.0, 1.0, 0.0)) * 0.7;
        c += vec3(1.0, 0.42, 0.1) * vGlow * (0.5 + 1.8 * heart * heart) * (0.9 + 0.1 * sin(uTime * 7.0 + vW.x * 0.01) * sin(uTime * 4.3));
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
      { side: THREE.DoubleSide },
    );
    if (M.night) {
      [[-3.4, 1.6], [5.6, -11.5], [-8.5, -13.2]].forEach(([x, z], i) => {
        lamps[i].set(x, 1.3, z, 2.1);
        flowers.push({ x, z, y: 0.02, k: 2.3, kind: 0, glow: 0.75 });
      });
    }
    for (const [x, z, k, kind] of spots) {
      if (M.night && flowers.some((f) => Math.hypot(f.x - x, f.z - z) < 5)) continue;
      flowers.push({ x, z, y: kind === 2 ? 0.35 : 0.12, k, kind, glow: 0 });
    }
    for (let kind = 0; kind < 3; kind++) {
      const mine = flowers.filter((f) => f.kind === kind);
      if (!mine.length) continue;
      const g = new THREE.InstancedBufferGeometry().copy(lilyGeo[kind]);
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(mine.flatMap((f) => [f.x, f.y, f.z, f.k])), 4));
      g.setAttribute('aTurn', new THREE.InstancedBufferAttribute(new Float32Array(mine.flatMap((f) => [rng.range(-0.3, 0.3), f.glow])), 2));
      g.instanceCount = mine.length;
      const mesh = new THREE.Mesh(g, lilyMat);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ---- the fish: each one keeps to a wandering loop of its own, and now and then rises to the surface
    const count = lite ? 11 : 14;
    const fish = [];
    for (let i = 0; i < count; i++) {
      const K = KOI[SCHOOL[i]];
      const L = i < 4 ? rng.range(6.6, 7.8) : rng.range(4.2, 6.4);
      const big = i % 3;
      fish.push({
        K, L,
        cx: rng.range(-3, 3), cz: rng.range(-10, -3),
        rx: [8, 13, 17][big] * rng.range(0.85, 1.15), rz: [5.5, 9, 12.5][big] * rng.range(0.85, 1.15),
        w2: rng.range(1.2, 3.2), p2: rng.range(0, 6.28), p3: rng.range(0, 6.28),
        dir: i % 4 === 3 ? -1 : 1,
        a0: (i / count) * 6.283 * 3 + rng.range(-0.3, 0.3),
        v: rng.range(1.25, 1.9),
        y: lerp(-0.95, -3.4, ((i * 5) % count) / (count - 1)),
        ph: rng.range(0, 6.28),
        seed: rng.next(),
      });
    }
    const where = (f, t, out) => {
      const u = f.a0 + (f.dir * f.v * t) / ((f.rx + f.rz) * 0.5);
      out.x = f.cx + Math.cos(u) * f.rx + Math.cos(u * 2 + f.p2) * f.w2 * 0.6;
      out.z = f.cz + Math.sin(u) * f.rz + Math.sin(u * 3 + f.p3) * f.w2 * 0.42;
      return out;
    };
    const A = {}, B = {}, C = {};
    const PERIOD = 11;
    const kiss = (slot, k) => ({ at: (k + slot / RINGS) * PERIOD, who: fish[Math.floor(Math.abs(Math.sin(slot * 12.9 + k * 78.2) * 43758.5) % 1 * fish.length)] });
    const live = {
      aPos: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage),
      aDir: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage),
      aBase: new THREE.InstancedBufferAttribute(new Float32Array(fish.flatMap((f) => [...lin(f.K.base), f.seed])), 4),
      aMark: new THREE.InstancedBufferAttribute(new Float32Array(fish.flatMap((f) => [...lin(f.K.mark), f.K.share])), 4),
      aKind: new THREE.InstancedBufferAttribute(new Float32Array(fish.flatMap((f, i) => [f.K.black, f.K.spot, f.K.metal, i % 4 === 1 ? 1.55 : 1.12])), 4),
    };
    const school = (geometry, material, order) => {
      const g = new THREE.InstancedBufferGeometry().copy(geometry);
      for (const k in live) g.setAttribute(k, live[k]);
      g.instanceCount = count;
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      scene.add(mesh);
    };
    school(
      bodyGeometry(),
      make('KoiBody', KOI_VERT + /* glsl */ `
        attribute vec2 aInfo;
        varying vec2 vInfo;
        void main() {
          vInfo = aInfo;
          vRest = position;
          vec3 n = normal;
          vec3 w = koiBend(position, n);
          koiOut(w, n);
        }`, KOI_SKIN + BODY_FRAG, { side: THREE.DoubleSide }),
      0,
    );
    school(finGeometry(), make('KoiFins', KOI_VERT + FIN_VERT, KOI_SKIN + FIN_FRAG, { side: THREE.DoubleSide, transparent: true, depthWrite: false }), 2);

    // ---- shadows on the bed: of every fish and every leaf, soft because the light comes a long way down
    const shades = count + pads.length;
    const shadeA = new THREE.InstancedBufferAttribute(new Float32Array(shades * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const shadeB = new THREE.InstancedBufferAttribute(new Float32Array(shades * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const off = new THREE.Vector2(-sunDir.x, -sunDir.z).multiplyScalar(0.75 / Math.max(sunDir.y, 0.3));
    pads.forEach((p, i) => {
      shadeA.setXYZW(count + i, p.x - off.x * FLOOR, p.z - off.y * FLOOR, p.r, 0);
      shadeB.setXYZW(count + i, 1, 0, 0, 1);
    });
    {
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2));
      g.setAttribute('aA', shadeA);
      g.setAttribute('aB', shadeB);
      g.instanceCount = shades;
      const mesh = new THREE.Mesh(
        g,
        make(
          'PondShadows',
          /* glsl */ `
          attribute vec4 aA; // x, z, size, height above the bed (fish) or 0 (leaf)
          attribute vec4 aB; // heading, bend, leaf?
          varying vec3 vW;
          varying vec4 vA;
          varying vec4 vB;
          void main() {
            vA = aA; vB = aB;
            vW = vec3(aA.x + position.x * (aA.z * 0.75 + 2.2), ${FLOOR.toFixed(2)} + 0.03, aA.y + position.z * (aA.z * 0.75 + 2.2));
            gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
          }`,
          /* glsl */ `
          varying vec3 vW;
          varying vec4 vA;
          varying vec4 vB;
          void main() {
            vec2 p = vW.xz + pondBend(vW) - vA.xy;
            float soft, d;
            if (vB.w > 0.5) { d = length(p) - vA.z; soft = 0.9; }
            else {
              vec2 h = vB.xy;
              float s = 0.36 - dot(p, h) / vA.z;            // along the body
              float x = dot(p, vec2(-h.y, h.x)) / vA.z - vB.z * (s - 0.36) * (s - 0.36) * 0.5;
              float sc = clamp(s, 0.0, 1.05);
              float w = 0.1 * sqrt(max(1.0 - pow(abs(sc - 0.33) / (sc < 0.33 ? 0.36 : 0.62), 2.0), 0.0)) + 0.025 * smoothstep(0.88, 1.05, sc);
              float fins = 0.13 * exp(-pow((sc - 0.27) / 0.05, 2.0));
              d = (max(abs(x) - w - fins, 0.0) + abs(s - sc) + min(abs(x) - w, 0.0)) * vA.z;
              soft = 0.25 + vA.w * 0.16;
            }
            float k = 1.0 - smoothstep(-soft, soft, d);
            gl_FragColor = vec4(uDeep * 0.12, k * (vB.w > 0.5 ? 0.62 : 0.66) * (0.35 + 0.65 * pondDapple(vW.xz)));
          }`,
          { transparent: true, depthWrite: false },
        ),
      );
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      scene.add(mesh);
    }

    // ---- the surface: only what it mirrors, laid over what is below
    const moonDir = sunDirection(-3, 33);
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(170, 130).rotateX(-Math.PI / 2).translate(0, 0, -26),
      make(
        'PondSurface',
        /* glsl */ `
        varying vec3 vW;
        void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
        /* glsl */ `
        uniform vec3 uSkyUp;
        uniform vec3 uSkyLow;
        uniform vec3 uCanopy;
        uniform vec3 uCanopyLit;
        uniform vec3 uMoonAt;
        uniform vec2 uCover; // how much canopy, night
        varying vec3 vW;
        // the boughs overhead: ragged clumps of leaves with sky between, brightest where light comes through
        vec4 boughs(vec2 q, float fw) {
          float mass = dsNoise(q * 0.055 + 2.0) * 0.62 + dsNoise(q * 0.15 + 7.0) * 0.38;
          float open = smoothstep(-6.0, 26.0, length((q - vec2(6.0, -46.0)) * vec2(0.8, 1.0)) - 12.0); // a gap in the trees
          float keep = 1.0 - smoothstep(0.1, 0.4, fw);
          float fine = 0.5 + (dsNoise(q * 0.75) * 0.6 + dsNoise(q * 1.9 + 3.0) * 0.4 - 0.5) * keep;
          float m = mass + (fine - 0.5) * 0.5 - (1.0 - uCover.x) * 1.0 - (1.0 - open) * 0.3 + 0.04;
          float a = smoothstep(-0.02 - fw, 0.05 + fw, m);
          float lit = clamp(mix(0.5, dsNoise(q * 0.5 + 40.0), keep) * 1.1 - m * 1.6 + 0.12, 0.0, 1.0);
          return vec4(mix(uCanopy, uCanopyLit, lit * lit), a);
        }
        void main() {
          vec3 V = cameraPosition - vW;
          float dist = max(length(V), 1e-3);
          V /= dist;
          vec2 sl = pondSlope(vW.xz) * (1.0 - 0.45 * smoothstep(20.0, 60.0, dist));
          vec3 N = normalize(vec3(-sl.x, 1.0, -sl.y));
          float ndv = clamp(dot(N, V), 0.0, 1.0);
          float F = 0.03 + 0.97 * pow(1.0 - ndv, 4.0);
          vec3 R = reflect(-V, N);
          R.y = max(abs(R.y), 0.04);
          R = normalize(R);
          vec3 sky = mix(uSkyLow, uSkyUp, smoothstep(0.05, 0.85, R.y));
          vec2 q = vW.xz + R.xz / R.y * 30.0;
          // fast-changing ripples smear the leaves together
          vec2 qw = fwidth(q);
          float smear = max(qw.x, qw.y);
          vec4 b = boughs(q, 0.1 + 0.03 * min(smear, 12.0));
          vec3 col = mix(sky, b.rgb, b.a);
          // a mirrored sun or moon, broken up by the ripples
          float sd = max(dot(R, uSun), 0.0);
          vec3 glint = uSunCol * (pow(sd, 900.0) * 26.0 + pow(sd, 90.0) * 0.12) * (1.0 - b.a * 0.85) * (1.0 - uCover.y);
          if (uCover.y > 0.0) {
            float md = max(dot(R, uMoonAt), 0.0);
            glint += vec3(1.0, 0.95, 0.82) * (smoothstep(0.99925, 0.9995, md) * 7.0 + pow(md, 300.0) * 0.6 + pow(md, 40.0) * 0.1) * uCover.y;
            // stars between the leaves
            vec2 sq = R.xz / R.y * 26.0;
            float sh = dsHash12(floor(sq));
            col += vec3(0.8, 0.9, 1.0) * step(0.955, sh) * (1.0 - smoothstep(0.02, 0.16, length(fract(sq) - 0.5))) * (1.0 - b.a) * 3.0;
          }
          for (int i = 0; i < LAMPS; i++) {
            if (uLamp[i].w <= 0.0) continue;
            vec3 d = uLamp[i].xyz + vec3(0.0, 0.3, 0.0) - vW;
            float along = max(dot(d, R), 0.0);
            float miss = length(d - R * along);
            col += vec3(1.0, 0.46, 0.14) * uLamp[i].w * (exp(-miss * miss * 1.1) * 3.4 + exp(-miss * 0.7) * 0.25) * step(0.01, along);
          }
          gl_FragColor = vec4(col * F + glint * min(F * 1.2 + 0.02, 1.0), F);
        }`,
        { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation },
        {
          uSkyUp: { value: rgb(M.skyUp) }, uSkyLow: { value: rgb(M.skyLow) }, uCanopy: { value: rgb(M.canopy) }, uCanopyLit: { value: rgb(M.canopyLit) },
          uMoonAt: { value: moonDir }, uCover: { value: new THREE.Vector2(M.cover, M.night ?? 0) },
        },
      ),
    );
    water.frustumCulled = false;
    water.renderOrder = 3;
    scene.add(water);

    // ---- leaves: some afloat, some still on the bough that leans into the picture
    const leafGeo = leafGeometry(M.leaf);
    const leafCols = M.leaves.map((c) => lin(c, M.leaf === 'blossom' ? 0.72 : 1));
    const leafMat = make(
      'PondLeaves',
      /* glsl */ `
      attribute float aTone;
      varying float vTone;
      varying vec3 vC;
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vP;
      uniform float uSway;
      void main() {
        vTone = aTone;
        vC = instanceColor;
        vP = position;
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        vec3 root = instanceMatrix[3].xyz;
        if (uSway > 0.0) w.xyz += vec3(sin(uTime * 1.3 + root.x * 1.7 + root.y), sin(uTime * 1.7 + root.z * 2.0) * 0.7, cos(uTime * 1.1 + root.x)) * uSway * (0.4 + length(position));
        else w.y += dot(w.xz - root.xz, pondSlope(root.xz)) * 0.5;
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
      /* glsl */ `
      varying float vTone;
      varying vec3 vC;
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vP;
      uniform float uSway;
      uniform float uHeart;
      void main() {
        vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
        vec3 V = normalize(cameraPosition - vW);
        if (dot(n, V) < 0.0) n = -n;
        float nl = dot(n, uSun);
        float thru = max(-nl, 0.0);
        // midrib and side veins of the lobes
        float a = atan(vP.x, abs(vP.z) < 1e-5 ? -1e-5 : -vP.z);
        float rib = abs(fract(a / 0.7 + 0.5) - 0.5) * 0.7 * length(vP);
        float vein = (1.0 - smoothstep(0.008, 0.03, rib)) * (1.0 - uHeart);
        vec3 c = vC * (0.8 + 0.3 * dsNoise(vP.xz * 5.0 + vC.xy * 30.0)) * (1.0 + 0.45 * vein);
        c = mix(c, vec3(0.75, 0.12, 0.2), uHeart * (1.0 - smoothstep(0.05, 0.4, length(vP))) * 0.7);
        float dap = uSway > 0.0 ? 0.85 : pondDapple(vW.xz);
        vec3 L = uSunCol * dap * (max(nl, 0.0) * 0.8 + thru * 0.75) + uAmb * (0.8 + 0.3 * n.y) + pondLamps(vW, n);
        vec3 H = normalize(uSun + V + vec3(0.0, 1e-3, 0.0));
        gl_FragColor = vec4(c * L + uSunCol * pow(max(dot(n, H), 0.0), 30.0) * 0.08 * dap, 1.0);
      }`,
      { side: THREE.DoubleSide },
      { uSway: { value: 0 }, uHeart: { value: M.leaf === 'blossom' ? 1 : 0 } },
    );
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e3 = new THREE.Euler(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3(), col = new THREE.Color();
    const leafMesh = (n, material) => {
      const mesh = new THREE.InstancedMesh(leafGeo, material, n);
      for (let i = 0; i < n; i++) mesh.setColorAt(i, col.setRGB(...rng.pick(leafCols).map((c) => c * rng.range(0.8, 1.15))));
      mesh.frustumCulled = false;
      return mesh;
    };
    const setLeaf = (mesh, i, x, y, z, ax, ay, az, k) => mesh.setMatrixAt(i, m4.compose(p3.set(x, y, z), q4.setFromEuler(e3.set(ax, ay, az)), s3.setScalar(k)));
    const petal = M.leaf === 'blossom';
    const afloat = [];
    for (let i = 0; i < M.floaters; i++) {
      // gathered in drifts against the lily rafts, a few out in the open
      const lone = i % 4 === 0;
      const r = rng.pick(rafts);
      const x = lone ? rng.range(-18, 18) : r.x + rng.range(-1.35, 1.35) * r.rx;
      const z = lone ? rng.range(-30, 7) : r.z + rng.range(-1.35, 1.35) * r.rz;
      let y = 0.045;
      for (const p of pads) if (Math.hypot(p.x - x, p.z - z) < p.r * 0.98) y = Math.max(y, p.y + 0.09);
      afloat.push({ x, y, z, a: rng.range(0, 6.28), k: petal ? rng.range(0.24, 0.42) : rng.range(0.55, 0.95), h: rng.next() });
    }
    const floaters = leafMesh(M.floaters, leafMat);
    afloat.forEach((f, i) => setLeaf(floaters, i, f.x, f.y, f.z, 0, f.a, 0, f.k));
    scene.add(floaters);

    const swayMat = leafMat.clone();
    swayMat.uniforms = { ...leafMat.uniforms, uSway: { value: 0.05 } };
    const bough = new THREE.Group();
    const wood = [];
    const hung = [];
    const grow = (a, dir, len, r, depth) => {
      const mid = a.clone().addScaledVector(dir, len * 0.5).add(new THREE.Vector3(0, rng.range(-0.05, 0.12) * len, 0));
      const b = a.clone().addScaledVector(dir, len).add(new THREE.Vector3(rng.range(-0.08, 0.08), -0.08, rng.range(-0.08, 0.08)).multiplyScalar(len));
      wood.push(limb(a, mid, r, r * 0.82, 6), limb(mid, b, r * 0.82, r * 0.64, 6));
      if (depth <= 1) {
        const n = petal ? 9 : 5;
        for (let i = 0; i < n; i++) hung.push(a.clone().lerp(b, (i + 0.6) / n).add(new THREE.Vector3(rng.range(-0.3, 0.3), rng.range(-0.35, 0.05), rng.range(-0.3, 0.3))));
      }
      if (depth === 0) return;
      const n = depth > 1 ? 3 : 3;
      for (let i = 0; i < n; i++) {
        const d = dir.clone().add(new THREE.Vector3(rng.range(-0.6, 0.6), rng.range(-0.45, 0.2), rng.range(-0.65, 0.65))).normalize();
        grow(i === 0 ? b : a.clone().lerp(b, 0.35 + 0.3 * i), d, len * rng.range(0.62, 0.8), r * 0.62, depth - 1);
      }
    };
    grow(new THREE.Vector3(0, 0, 0), new THREE.Vector3(-0.93, -0.2, 0.25).normalize(), 2.7, 0.13, 3);
    const woodGeo = mergeGeometries(wood.map((g) => (g.deleteAttribute('uv'), g)));
    bough.add(
      new THREE.Mesh(
        woodGeo,
        make(
          'PondBough',
          /* glsl */ `
          varying vec3 vN; varying vec3 vW;
          void main() { vN = normal; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
          /* glsl */ `
          varying vec3 vN; varying vec3 vW;
          void main() {
            vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
            vec3 c = mix(vec3(0.05, 0.035, 0.03), vec3(0.13, 0.1, 0.085), dsNoise3(vW * vec3(9.0, 9.0, 9.0)));
            gl_FragColor = vec4(c * (uSunCol * max(dot(n, uSun), 0.0) * 0.8 + uAmb * (0.7 + 0.5 * n.y)), 1.0);
          }`,
        ),
      ),
    );
    const hanging = leafMesh(hung.length, swayMat);
    hung.forEach((h, i) => setLeaf(hanging, i, h.x, h.y, h.z, rng.range(-0.5, 0.9), rng.range(0, 6.28), rng.range(-0.6, 0.6), petal ? rng.range(0.16, 0.24) : rng.range(0.32, 0.5)));
    bough.add(hanging);
    scene.add(bough);

    // a leaf or two always on its way down
    const falling = leafMesh(petal ? 1 : 5, swayMat);
    if (!petal && !M.rain) scene.add(falling);
    const drops = [];
    for (let i = 0; i < 5; i++) drops.push({ x: rng.range(-11, 11), z: rng.range(-20, 3), h: rng.next(), p: rng.range(13, 21) });
    if (petal) {
      const f = createFlutter({ rng, count: 70, box: [40, 22, 40], colors: leafCols, size: 0.34, velocity: [0.5, -0.75, 0.2], sway: 0.8, spin: 1, atmo, light: lin(M.sunCol[0], 1.1) });
      scene.add(f.object);
      addUpdater(f.update);
    }
    if (M.night) {
      const f = createParticles({ rng, count: 42, box: [44, 14, 44], color: ['#d8ff7a', 5], size: 0.13, velocity: [0.12, 0.02, 0.06], sway: 1.6, twinkle: 1 });
      f.object.position.y = 0;
      scene.add(f.object);
      addUpdater(f.update);
    }
    if (M.rain) {
      const n = lite ? 260 : 520;
      const p = new Float32Array(n * 6), k = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const x = rng.range(-26, 26), z = rng.range(-36, 12), h = rng.next();
        p.set([x, h, z, x, h, z], i * 6);
        k.set([0, 1], i * 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setAttribute('aEnd', new THREE.BufferAttribute(k, 1));
      const mesh = new THREE.LineSegments(
        g,
        new THREE.ShaderMaterial({
          name: 'PondRain',
          uniforms: { uTime: shared.uTime },
          vertexShader: /* glsl */ `
            attribute float aEnd;
            uniform float uTime;
            varying float vA;
            void main() {
              float y = 20.0 * (1.0 - fract(position.y + uTime * (1.7 + 0.5 * fract(position.y * 31.0))));
              vec3 w = vec3(position.x + y * 0.05, y + aEnd * 1.3, position.z);
              vA = aEnd;
              gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
            }`,
          fragmentShader: /* glsl */ `
            varying float vA;
            void main() { gl_FragColor = vec4(vec3(0.75, 0.85, 0.85), 0.3 * vA); }`,
          transparent: true,
          depthWrite: false,
        }),
      );
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      scene.add(mesh);
    }

    const update = (t) => {
      // who is coming up, and the rings they leave
      for (const f of fish) f.up = 0;
      for (let s = 0; s < RINGS; s++) {
        const k = Math.floor(t / PERIOD - s / RINGS);
        for (const j of [k, k + 1]) {
          const e = kiss(s, j);
          const d = (t - e.at) / (t < e.at ? 2.6 : 2.2);
          e.who.up = Math.max(e.who.up, Math.exp(-d * d * 1.6));
        }
        const e = kiss(s, k);
        where(e.who, e.at, A);
        where(e.who, e.at + 0.2, B);
        const l = Math.hypot(B.x - A.x, B.z - A.z) || 1;
        const n = 0.35 * e.who.L;
        rings[s].set(A.x + ((B.x - A.x) / l) * n, A.z + ((B.z - A.z) / l) * n, Math.max(t - e.at, 0), smoothstep(0, 0.4, t - e.at) * (1 - smoothstep(6.5, 9.5, t - e.at)));
      }
      fish.forEach((f, i) => {
        where(f, t - 0.45, A);
        where(f, t, B);
        where(f, t + 0.45, C);
        const h0 = Math.atan2(B.z - A.z, B.x - A.x), h1 = Math.atan2(C.z - B.z, C.x - B.x);
        let dh = h1 - h0;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        const h = h0 + dh * 0.5;
        const sp = Math.hypot(C.x - A.x, C.z - A.z) / 0.9;
        const bend = clamp((dh / 0.45 / Math.max(sp, 0.4)) * f.L * 1.15, -1.5, 1.5);
        const y = lerp(f.y + 0.25 * Math.sin(t * 0.31 + f.ph), -0.092 * f.L - 0.12, f.up);
        live.aPos.setXYZW(i, B.x, y, B.z, f.L);
        live.aDir.setXYZW(i, Math.cos(h), Math.sin(h), bend, t * (2.1 + f.v * 0.9) + f.ph);
        shadeA.setXYZW(i, B.x + off.x * (y - FLOOR), B.z + off.y * (y - FLOOR), f.L, y - FLOOR);
        shadeB.setXYZW(i, Math.cos(h), Math.sin(h), bend, 0);
      });
      live.aPos.needsUpdate = live.aDir.needsUpdate = shadeA.needsUpdate = shadeB.needsUpdate = true;
      drops.forEach((d, i) => {
        if (i >= falling.count) return;
        const u = ((t / d.p + d.h) % 1) * 1.25;
        const y = Math.max(16 * (1 - u), 0.05);
        const air = Math.min(y / 2, 1);
        setLeaf(falling, i, d.x + Math.sin(t * 1.1 + d.h * 30) * 1.1 * air, y, d.z + Math.cos(t * 0.8 + d.h * 20) * 0.8 * air, Math.sin(t * 1.7 + d.h * 9) * 0.9 * air, d.h * 6 + t * 0.7 * air, Math.cos(t * 1.3 + d.h * 5) * 0.9 * air, u > 1.18 ? 0.7 * (1.25 - u) / 0.07 : 0.7);
      });
      falling.instanceMatrix.needsUpdate = true;
    };
    update(0);

    return {
      post: { exposure: M.exposure, bloom: M.bloom, vignette: 0.42, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = smoothstep(1.35, 0.6, camera.aspect);
        const a = Math.sin(t * 0.045) * 0.13;
        const y = lerp(13.2, 18.5, tall) + Math.sin(t * 0.06 + 1) * 0.5;
        const r = lerp(13.5, 13, tall);
        const cx = Math.sin(t * 0.032 + 0.4) * 1.6 * (1 - 0.4 * tall);
        const cz = lerp(-3.6, -5, tall);
        pos.set(cx + Math.sin(a) * r, y, cz + Math.cos(a) * r);
        target.set(cx * 0.8, -1.2, cz);
        // the bough leans in from the top right corner, whatever the shape of the window
        const half = Math.tan((camera.fov * Math.PI) / 360) * 9;
        bough.position.set(pos.x + half * camera.aspect * 0.98 + lerp(0.6, 3.1, tall), pos.y - lerp(1.7, 2.6, tall), pos.z - lerp(8.6, 7.4, tall));
        bough.rotation.set(0, 0, Math.sin(t * 0.5) * 0.02);
      },
      update,
    };
  },
};
