import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { foliageMaterial, leafyTree } from '../flora.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// The inside of a turning cylinder two and a half kilometres across. Its floor is one long strip of
// country rolled up until its edges meet, so rivers climb the walls and villages hang overhead. A
// small sun rides a rail down the middle, and a round window at the far end looks out on the stars.
//
// The country lives in two small maps (height, water, roads, woods; sun shadow, villages) wrapped
// round the cylinder. The ground shader paints fields and lanes from them, and trees, houses and
// lamps are planted from the same maps. The axis is z, the camera stands near the bottom (y = -R).

const COARSE = window.matchMedia('(pointer: coarse)').matches;
const R = 1200;
const TAU = Math.PI * 2;
const ROUND = TAU * R;
const Z0 = 420; // the land starts behind the camera and ends at the garden terraces of the far wall
const Z1 = -6000;
const ZLEN = Z0 - Z1;
const CAP = -6420;
const RW = 640; // the round window
const MW = 640;
const MH = 880;

const MOODS = {
  gold: {
    sunZ: -3150, sun: lin('#ffd29c', 5.4), disc: lin('#ffdca8', 46), amb: lin('#8fb0d4', 0.7), haze: lin('#b4bccc', 0.6), sigma: 0.00013, glow: 520, lamps: 0.22,
    grass: '#6d8638', deep: '#2f4d23', crops: ['#c2a45a', '#8f9c4c', '#5a7a3a', '#8b6848', '#b8b060', '#9a88a4'], leaf: ['#1f3a18', '#6e8a30', '#b0a83c'],
    cloudLit: lin('#fff0d8', 1.9), cloudShade: lin('#8f9cb8', 0.8), water: '#1d4a55', stars: 0.8,
    post: { exposure: 1.08, bloom: [0.34, 0.6, 1.0], godRays: { strength: 0.42, threshold: 2.2, tint: '#ffd9a8' }, vignette: 0.36, grade: { contrast: 1.16, saturation: 1.24, gain: '#fff2e0' } },
  },
  day: {
    sunZ: -2150, sun: lin('#fff0d8', 4.7), disc: lin('#fff4e0', 46), amb: lin('#a4c0d8', 0.66), haze: lin('#9cc4e0', 0.62), sigma: 0.000115, glow: 210, lamps: 0,
    grass: '#5d8a34', deep: '#23501f', crops: ['#bfae62', '#7f9f4a', '#4a7d38', '#8c7050', '#cdbd5c', '#9484b4'], leaf: ['#173c17', '#4f8a2c', '#8cb040'],
    cloudLit: lin('#ffffff', 1.5), cloudShade: lin('#93aac0', 0.85), water: '#12505f', stars: 0.6,
    post: { exposure: 0.88, bloom: [0.3, 0.6, 1.05], godRays: { strength: 0.3, threshold: 2.4, tint: '#fff2dc' }, vignette: 0.34, grade: { contrast: 1.08, saturation: 1.12 } },
  },
  dusk: {
    sunZ: -4300, sun: lin('#ffa680', 3.5), disc: lin('#ffb890', 34), amb: lin('#7088c0', 0.52), haze: lin('#6c78b0', 0.4), sigma: 0.00015, glow: 800, lamps: 1.0,
    grass: '#5a7440', deep: '#27402a', crops: ['#b89552', '#76904a', '#46703a', '#785244', '#c9a45c', '#a070b0'], leaf: ['#1a2e20', '#54703a', '#8a8848'],
    cloudLit: lin('#ffc0a4', 1.5), cloudShade: lin('#64609a', 0.6), water: '#1c3c5c', stars: 1.3,
    post: { exposure: 1.12, bloom: [0.45, 0.65, 0.9], godRays: { strength: 0.45, threshold: 1.6, tint: '#ffb79a' }, vignette: 0.4, grade: { contrast: 1.07, saturation: 1.1, lift: '#0a0614' } },
  },
  night: {
    sunZ: -2700, sun: lin('#8fb4ff', 0.62), disc: lin('#cfe0ff', 9), amb: lin('#4c70ac', 0.8), haze: lin('#22365e', 0.34), sigma: 0.00014, glow: 420, lamps: 2.0,
    grass: '#4d7048', deep: '#203c2c', crops: ['#8c8a5c', '#5f7f50', '#3d6440', '#5c4c48', '#90885c', '#6f7a86'], leaf: ['#16281f', '#40603c', '#5c7450'],
    cloudLit: lin('#a8c4f4', 0.62), cloudShade: lin('#2a3a64', 0.5), water: '#12304c', stars: 2.2,
    post: { exposure: 1.2, bloom: [0.6, 0.7, 0.72], godRays: { strength: 0.3, threshold: 1.2, tint: '#a8c4ff' }, vignette: 0.42, grade: { contrast: 1.06, saturation: 1.12, lift: '#04081a' } },
  },
};

// ---------------------------------------------------------------------------------------------
// The country, in (angle, z)

const around = (a) => a - TAU * Math.round(a / TAU);

function planCountry(rng, noise) {
  const j = (k) => rng.range(-k, k);
  const p1 = j(0.6), p2 = j(0.8), p3 = j(3);
  // rivers: angle as a function of z, half width
  const rivers = [
    { a: (z) => 0.34 + 0.13 * Math.sin(z / 330 + p1) + 0.00078 * Math.max(0, -z - 700) + 0.07 * Math.sin(z / 150 + 1), w: 24 },
    { a: (z) => -0.16 + 0.14 * Math.sin(z / 420 + 2.4 + p2) + 0.08 * Math.sin(z / 170), w: 19 },
    { a: (z) => -2.3 + 0.26 * Math.sin(z / 560 + p3) + 0.00012 * z + 0.06 * Math.sin(z / 170), w: 27 },
  ];
  const lakes = [
    { a: 0.05, z: -820, s: 235, l: 150 },
    { a: -0.98 + j(0.1), z: -1640, s: 190, l: 260 },
    { a: 1.25 + j(0.1), z: -1980, s: 210, l: 250 },
    { a: 2.75 + j(0.2), z: -3150, s: 330, l: 330 },
    { a: -2.2 + j(0.2), z: -2800, s: 260, l: 380 },
    { a: -0.45 + j(0.1), z: -3000, s: 250, l: 330 },
    { a: 0.9, z: -4400, s: 330, l: 420 },
    { a: -1.6, z: -4700, s: 300, l: 420 },
  ];
  const towns = [
    { a: -0.27, z: -700, r: 105, n: 64 },
    { a: 0.36, z: -1010, r: 85, n: 44 },
    { a: 0.86, z: -1240, r: 100, n: 52 },
    { a: -0.8, z: -1290, r: 105, n: 56 },
    { a: -1.35, z: -1950, r: 130, n: 60 },
    { a: 1.62, z: -2350, r: 130, n: 60 },
    { a: 0.15, z: -1800, r: 110, n: 50 },
    { a: -0.12, z: -2550, r: 120, n: 50 },
    { a: 2.5, z: -2600, r: 150, n: 60 },
    { a: -2.75, z: -2350, r: 150, n: 60 },
    { a: 3.1, z: -3650, r: 170, n: 70 },
    { a: -2.0, z: -3500, r: 150, n: 56 },
    { a: 1.95, z: -3500, r: 150, n: 56 },
    { a: -0.9, z: -3700, r: 160, n: 56 },
    { a: 0.45, z: -3500, r: 150, n: 50 },
    { a: -2.9, z: -4700, r: 190, n: 60 },
    { a: 2.2, z: -4900, r: 190, n: 60 },
    { a: -0.2, z: -4700, r: 190, n: 60 },
  ];
  const rings = [-700, -1290, -1990, -2620, -3560, -4720, -5600].map((z, i) => ({ z, k: rng.range(30, 60), f: 2 + (i % 3), p: rng.range(0, 6) }));
  const lanes = [-0.62, 0.7, 1.75, 2.75, -2.65, -1.55].map((a) => ({ a, p: rng.range(0, 6) }));

  const n3 = (ca, sa, z, f, o) => noise.noise3d(ca * R * f + o, sa * R * f - o, z * f);
  const water = (a, z) => {
    let d = 1e4;
    for (const r of rivers) {
      const c = r.a(z);
      const slope = ((r.a(z + 6) - c) / 6) * R;
      d = Math.min(d, Math.abs(around(a - c)) * R / Math.sqrt(1 + slope * slope) - r.w * (1 + 0.25 * Math.sin(z / 90)));
    }
    return d;
  };
  return { rivers, lakes, towns, rings, lanes, n3, water };
}

function bakeMaps(land, sunZ) {
  const { lakes, towns, rings, lanes, n3, water } = land;
  const H = new Float32Array(MW * MH);
  const W = new Float32Array(MW * MH);
  const RD = new Float32Array(MW * MH);
  const F = new Float32Array(MW * MH);
  const T = new Float32Array(MW * MH);
  const S = new Float32Array(MW * MH);
  const dz = ZLEN / MH;
  for (let x = 0; x < MW; x++) {
    const a = ((x + 0.5) / MW - 0.5) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let y = 0; y < MH; y++) {
      const z = Z0 - (y + 0.5) * dz;
      const i = y * MW + x;
      const big = n3(ca, sa, z, 0.0011, 3);
      const mid = n3(ca, sa, z, 0.0034, 40);
      const small = n3(ca, sa, z, 0.011, 90);
      let d = water(a, z);
      for (const l of lakes) {
        const u = (around(a - l.a) * R) / l.s;
        const v = (z - l.z) / l.l;
        if (Math.abs(u) > 3 || Math.abs(v) > 3) continue;
        const e = (Math.sqrt(u * u + v * v) + mid * 0.22 + small * 0.07 - 1) * Math.min(l.s, l.l);
        const k = clamp(0.5 + (0.5 * (d - e)) / 40, 0, 1); // melt river mouths into the lake
        d = lerp(d, e, k) - 40 * k * (1 - k);
      }
      let town = 0;
      let td = 1e3;
      for (const t of towns) {
        const q = Math.hypot(around(a - t.a) * R, z - t.z) / t.r;
        if (q < 2.2) { town = Math.max(town, 1 - smoothstep(0.75, 1.25, q + small * 0.25)); td = Math.min(td, q); }
      }
      let road = 1e3;
      for (const r of rings) road = Math.min(road, Math.abs(z - r.z - r.k * Math.sin(a * r.f + r.p) - 14 * Math.sin(a * 11 + r.p)));
      for (const l of lanes) road = Math.min(road, Math.abs(around(a - l.a - 0.1 * Math.sin(z / 380 + l.p) - 0.03 * Math.sin(z / 130))) * R);
      const crest = Math.max(0, big * 0.7 + mid * 0.45);
      // no crag may ever stand between us and the view: the big hills begin a kilometre off
      const open = 0.16 + 0.84 * smoothstep(420, 1250, Math.hypot(around(a) * R, z - 60));
      let h = 10 + 26 * (mid * 0.5 + 0.5) * (0.4 + 0.6 * open) + 150 * crest * crest * open + 5 * small * open;
      h *= smoothstep(-6, 150, d) * 0.86 + 0.14;
      h = lerp(h, 9 + 5 * mid, 0.8 * (1 - smoothstep(0.8, 1.9, td)));
      h = d < 0 ? -3 : h * smoothstep(-3, 16, d) + 0.6;
      // the hill we stand on, falling away towards the lake
      const hx = around(a) * R;
      const hz = z - 60;
      h += 74 * Math.exp(-(hx * hx) / 90000 - (hz * hz) / (hz < 0 ? 17000 : 90000)) * smoothstep(0, 60, d + 60);
      const wood = n3(ca, sa, z, 0.0042, 170) * 0.75 + small * 0.3 + crest * 0.8;
      let forest = smoothstep(0.1, 0.24, wood) * smoothstep(8, 26, d) * (1 - town) * smoothstep(7, 16, road);
      forest = Math.max(forest, 0.75 * smoothstep(0.22, 0.4, small + mid * 0.3) * smoothstep(5, 9, d) * (1 - smoothstep(16, 34, d))); // trees along the banks
      H[i] = h; W[i] = d; RD[i] = road; F[i] = forest; T[i] = town;
    }
    // shadows only ever fall along z, because the sun is on the axis: one sweep each way per column
    for (const dir of [1, -1]) {
      const y0 = clamp(Math.round((Z0 - sunZ) / dz), 0, MH - 1);
      let top = -1e3;
      for (let y = y0; y >= 0 && y < MH; y -= dir) {
        const z = Z0 - (y + 0.5) * dz;
        const i = y * MW + x;
        top -= (dz * R) / Math.max(Math.abs(z - sunZ), 200);
        S[i] = 1 - smoothstep(-2, 9, top - H[i]);
        top = Math.max(top, H[i] + F[i] * 12);
      }
    }
  }
  const half = THREE.DataUtils.toHalfFloat;
  const pack = (list) => {
    const data = new Uint16Array(MW * MH * 4);
    for (let i = 0; i < MW * MH; i++) for (let k = 0; k < 4; k++) data[i * 4 + k] = half(clamp(list[k][i], -900, 900));
    const tex = new THREE.DataTexture(data, MW, MH, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.wrapS = THREE.RepeatWrapping;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  };
  const read = (A) => (a, z) => {
    const fx = (((around(a) / TAU + 0.5) * MW - 0.5) + MW) % MW;
    const fy = clamp((Z0 - z) / dz - 0.5, 0, MH - 1.001);
    const x0 = Math.floor(fx) % MW, x1 = (x0 + 1) % MW, y0 = Math.floor(fy), tx = fx - Math.floor(fx), ty = fy - y0;
    return lerp(lerp(A[y0 * MW + x0], A[y0 * MW + x1], tx), lerp(A[(y0 + 1) * MW + x0], A[(y0 + 1) * MW + x1], tx), ty);
  };
  return { a: pack([H, W, RD, F]), b: pack([S, T, F, H]), height: read(H), water: read(W), road: read(RD), forest: read(F), town: read(T), shade: read(S) };
}

// ---------------------------------------------------------------------------------------------
// Light shared by everything inside

const STATION = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uMapA;
  uniform sampler2D uMapB;
  uniform vec3 uSunPos;
  uniform vec3 uSunC;
  uniform vec3 uAmb;
  uniform vec3 uHazeC;
  uniform vec3 uLampC;
  uniform float uSigma;
  uniform float uGlow;
  uniform float uLamps;
  const float R = ${R.toFixed(1)};
  const float ROUND = ${ROUND.toFixed(4)};
  vec2 mapAt(vec3 p) { return vec2(atan(p.x, abs(p.y) < 1e-3 ? 1e-3 : -p.y) / 6.2831853 + 0.5, (${Z0.toFixed(1)} - p.z) / ${ZLEN.toFixed(1)}); }
  // the sun is one lamp in a long room: the country near it is the brightest
  vec3 sunAt(vec3 p) { float q = (p.z - uSunPos.z) / 3000.0; return uSunC / (1.0 + q * q); }
  vec3 toSun(vec3 p) { vec3 d = uSunPos - p; return d / max(length(d), 1.0); }
  vec3 hazeIn(vec3 col, vec3 p, float dens) {
    vec3 d = p - cameraPosition;
    float l = max(length(d), 1.0);
    vec3 rd = d / l;
    float k = 1.0 - exp(-l * uSigma * dens);
    // light scattered towards us from the air round the sun: 1 / r^2 along the ray, in closed form
    vec3 s = uSunPos - cameraPosition;
    float b = dot(s, rd);
    float h = sqrt(max(dot(s, s) - b * b, 900.0));
    float glow = (atan((l - b) / h) + atan(b / h)) / h;
    return mix(col, uHazeC, k) + uSunC * glow * uGlow * uSigma * 40.0 * dens;
  }
`;

function stationUniforms(P, maps, atmo) {
  return {
    uTime: atmo.uniforms.uTime,
    uMapA: { value: maps.a },
    uMapB: { value: maps.b },
    uSunPos: { value: new THREE.Vector3(0, 0, P.sunZ) },
    uSunC: { value: new THREE.Color(...P.sun) },
    uAmb: { value: new THREE.Color(...P.amb) },
    uHazeC: { value: new THREE.Color(...P.haze) },
    uLampC: { value: new THREE.Color(...lin('#ffb765', 1)) },
    uSigma: { value: P.sigma },
    uGlow: { value: P.glow / 1000 },
    uLamps: { value: P.lamps },
  };
}

// ---------------------------------------------------------------------------------------------
// The ground

function createLand(P, U, maps) {
  const NA = 250;
  const NZ = 250;
  const pos = new Float32Array((NA + 1) * (NZ + 1) * 3);
  let o = 0;
  for (let j = 0; j <= NZ; j++) {
    const v = j / NZ;
    const z = Z0 - ZLEN * (0.3 * v + 0.7 * v * v); // finer near the camera
    for (let i = 0; i <= NA; i++) {
      const u = (i / NA) * 2 - 1;
      const a = Math.PI * (0.45 * u + 0.55 * u * u * u); // finer underfoot
      const r = R - maps.height(a, z);
      pos[o++] = Math.sin(a) * r;
      pos[o++] = -Math.cos(a) * r;
      pos[o++] = z;
    }
  }
  const index = [];
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NA; i++) {
    const a = j * (NA + 1) + i, b = a + 1, c = a + NA + 1, d = c + 1;
    index.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(index);
  const cells = 54;
  const m = new THREE.ShaderMaterial({
    name: 'StationLand',
    uniforms: {
      ...U,
      uGrass: { value: new THREE.Color(P.grass) },
      uDeep: { value: new THREE.Color(P.deep) },
      uWaterC: { value: new THREE.Color(P.water) },
      uCrop: { value: P.crops.map((c) => new THREE.Color(c)) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vP;
      void main() { vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      uniform vec3 uGrass;
      uniform vec3 uDeep;
      uniform vec3 uWaterC;
      uniform vec3 uCrop[6];
      varying vec3 vP;
      const float CELL = ROUND / ${cells.toFixed(1)};
      vec2 cellHash(vec2 c) { c.x = mod(c.x, ${cells.toFixed(1)}); vec3 h = dsHash33(vec3(c, 7.0)); return h.xy; }

      // which field we are in, and how far its hedge is
      vec3 fieldAt(vec2 q, out vec2 id) {
        vec2 g = q / CELL;
        vec2 b = floor(g);
        vec2 f = g - b;
        vec2 mr = vec2(0.0);
        vec2 mg = vec2(0.0);
        float md = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 c = vec2(float(i), float(j));
          vec2 r = c + 0.12 + 0.76 * cellHash(b + c) - f;
          float d = max(abs(r.x), abs(r.y)) + 0.35 * min(abs(r.x), abs(r.y)); // squarish plots
          if (d < md) { md = d; mr = r; mg = c; }
        }
        id = b + mg;
        float e = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 c = mg + vec2(float(i), float(j));
          vec2 r = c + 0.12 + 0.76 * cellHash(b + c) - f;
          float d = max(abs(r.x), abs(r.y)) + 0.35 * min(abs(r.x), abs(r.y));
          if (abs(float(i)) + abs(float(j)) > 0.0) e = min(e, d - md);
        }
        return vec3(e * CELL * 0.6, mr);
      }

      vec3 countryside(vec2 q, vec4 A, vec4 B, float px, float dist, out float lumps) {
        lumps = 0.0;
        float n1 = dsNoise(q * 0.013);
        float n2 = dsNoise(q * 0.06 + 9.0);
        float n3 = dsNoise(q * 0.31 + 3.0);
        vec3 grass = mix(uGrass, uDeep, 0.15 + 0.5 * n1 * n2) * (0.8 + 0.3 * n2 + 0.22 * n3);
        // plough land on the gentle ground
        vec2 id;
        vec3 f = fieldAt(q + 9.0 * vec2(dsNoise(q * 0.012), dsNoise(q * 0.012 + 31.0)), id);
        vec3 h = dsHash33(vec3(mod(id.x, ${cells.toFixed(1)}), id.y, 3.0));
        float farm = smoothstep(0.30, 0.42, dsNoise(q * 0.0023 + 5.0) + h.z * 0.34 - 0.16) * (1.0 - smoothstep(52.0, 70.0, A.r));
        int k = int(h.x * 5.999);
        vec3 crop = k == 0 ? uCrop[0] : k == 1 ? uCrop[1] : k == 2 ? uCrop[2] : k == 3 ? uCrop[3] : k == 4 ? uCrop[4] : (h.y > 0.72 ? uCrop[5] : uCrop[2]);
        float an = floor(h.y * 4.0) * 0.7854 + h.z * 0.4;
        float row = dot(q, vec2(cos(an), sin(an)));
        float fine = 1.0 - smoothstep(0.6, 2.4, px);
        float wide = 1.0 - smoothstep(4.0, 14.0, px);
        crop *= 1.0 + 0.24 * sin(row * 1.35) * fine + 0.12 * sin(row * 0.31) * wide;
        crop *= 0.82 + 0.36 * n2 * n3 + 0.12 * h.y;
        crop = mix(crop, uGrass, 0.28 + 0.3 * n1); // neighbours share the same soil
        vec3 c = mix(grass, crop, farm);
        float hedge = (1.0 - smoothstep(1.2, 2.8 + px * 0.9, f.x)) * farm * min(1.0, 3.4 / (1.4 + px)) * smoothstep(0.25, 0.5, dsNoise(q * 0.03 + 60.0));
        c = mix(c, uDeep * (0.6 + 0.6 * n3), hedge * 0.75);
        // flowers in the near meadows
        if (px < 0.7) {
          vec2 fq = q * 0.9;
          float spot = dsHash12(floor(fq));
          float d = length(fract(fq) - 0.5);
          float on = step(0.86, spot) * smoothstep(0.45, 0.62, dsNoise(q * 0.035 + 70.0)) * (1.0 - farm) * (1.0 - smoothstep(0.2, 0.42, d)) * (1.0 - smoothstep(0.35, 0.7, px));
          c = mix(c, spot > 0.955 ? vec3(0.95, 0.82, 0.3) : spot > 0.91 ? vec3(0.86, 0.35, 0.42) : vec3(0.9, 0.88, 0.95), on * 0.8);
        }
        // woods: crowns packed together, seen from above
        float wood = smoothstep(0.3, 0.62, A.a + (n2 - 0.5) * 0.35 + (n3 - 0.5) * 0.2);
        if (wood > 0.0) {
          float cr = dsNoise(q * 0.115) * 0.62 + dsNoise(q * 0.26 + 4.0) * 0.38;
          float cx = dsNoise((q + vec2(0.0, 3.4)) * 0.115) * 0.62 + dsNoise((q + vec2(0.0, 3.4)) * 0.26 + 4.0) * 0.38;
          float show = 1.0 - smoothstep(6.0, 22.0, px);
          vec3 w = mix(uDeep, uGrass, 0.12 + 0.3 * dsNoise(q * 0.0065 + 20.0)) * mix(1.12, 0.5 + 1.25 * cr, show) * (0.85 + 0.45 * n1);
          w = mix(w, uGrass * 0.8, 0.22 * dsNoise(q * 0.02 + 50.0));
          lumps = (cx - cr) * 2.4 * show * wood;
          c = mix(c, w, wood);
        }
        // village greens and yards
        c = mix(c, vec3(0.42, 0.37, 0.28) * (0.7 + 0.5 * n3), B.g * 0.45 * smoothstep(0.35, 0.65, n2));
        // sand and reeds at the water's edge
        c = mix(c, vec3(0.62, 0.54, 0.38) * (0.8 + 0.3 * n3), (1.0 - smoothstep(2.0, 7.0, A.g)) * 0.85);
        // roads
        float rw = 2.6;
        float road = (1.0 - smoothstep(rw, rw + 1.0 + px * 0.8, A.b)) * min(1.0, 3.0 / (1.0 + px));
        c = mix(c, vec3(0.66, 0.6, 0.5), road * 0.85);
        return c;
      }

      void main() {
        float dist = max(length(vP - cameraPosition), 1.0);
        vec2 uv = mapAt(vP);
        vec4 A = texture2D(uMapA, uv, 0.0);
        A = textureLod(uMapA, uv, 0.0);
        vec4 B = textureLod(uMapB, uv, 0.0);
        vec2 q = vec2(uv.x * ROUND, vP.z);
        float px = max(max(length(dFdx(vP)), length(dFdy(vP))), 1e-3);
        float rad = max(length(vP.xy), 1.0);
        vec3 up = vec3(-vP.xy / rad, 0.0);
        vec3 side = vec3(-up.y, up.x, 0.0) * -1.0; // the way the angle grows
        float e = 9.0;
        float hs = textureLod(uMapA, uv + vec2(e / ROUND, 0.0), 0.0).r - textureLod(uMapA, uv - vec2(e / ROUND, 0.0), 0.0).r;
        float hz = textureLod(uMapA, uv + vec2(0.0, e / ${ZLEN.toFixed(1)}), 0.0).r - textureLod(uMapA, uv - vec2(0.0, e / ${ZLEN.toFixed(1)}), 0.0).r;
        vec3 n = normalize(up - side * hs / (2.0 * e) + vec3(0.0, 0.0, 1.0) * hz / (2.0 * e));
        vec3 L = toSun(vP);
        vec3 S = sunAt(vP);
        vec3 rd = (vP - cameraPosition) / dist;
        float shade = B.r;
        // slow cloud shadows
        float cs = dsNoise(vec2(q.x * 0.0021 + uTime * 0.004, q.y * 0.0016));
        shade *= 0.45 + 0.55 * smoothstep(0.28, 0.5, cs);
        float lumps;
        float bank = smoothstep(-px * 0.7 - 0.4, px * 0.7 + 0.4, A.g);
        vec3 col = vec3(0.0);
        if (bank > 0.0) {
          vec3 alb = countryside(q, A, B, px, dist, lumps);
          alb = alb * alb * 0.35 + alb * 0.65; // a little deeper
          vec3 nn = normalize(n + vec3(0.0, 0.0, lumps));
          float d = max(dot(nn, L), 0.0);
          col = alb * (S * d * shade * 0.5 + uAmb * (0.55 + 0.45 * dot(n, up)) * (1.0 - 0.3 * smoothstep(0.35, 0.6, A.a)));
          // leaves and grass glow when the sun is behind them
          col += alb * S * 0.09 * shade * pow(max(dot(rd, L), 0.0), 2.0);
        }
        if (bank < 1.0) {
          vec2 w = q * 0.11;
          float t = uTime * 0.5;
          float amp = 0.055 / (1.0 + px * 0.6);
          vec2 rip = vec2(dsNoise(w + vec2(t, 0.3 * t)) - dsNoise(w * 1.7 - vec2(0.4 * t, t)), dsNoise(w * vec2(1.0, 1.6) + 7.0 + t) - dsNoise(w * 2.1 + 3.0 - t)) * amp;
          vec3 nw = normalize(up + side * rip.x + vec3(0.0, 0.0, 1.0) * rip.y);
          vec3 r = reflect(rd, nw);
          float cosi = max(-dot(rd, nw), 0.0);
          float fres = 0.03 + 0.97 * pow(max(1.0 - cosi, 1e-4), 5.0);
          // what the water sees: the country on the far side of the sky
          float a2 = max(dot(r.xy, r.xy), 1e-5);
          float b2 = dot(vP.xy, r.xy);
          float th = max(-2.0 * b2 / a2, 0.0);
          vec3 hit = vP + r * min(th, 9000.0);
          hit.z = max(hit.z, ${(Z1 + 5).toFixed(1)});
          vec4 A2 = textureLod(uMapA, mapAt(hit), 0.0);
          vec3 land = mix(uGrass, uDeep, smoothstep(0.2, 0.7, A2.a)) * 0.8;
          land = mix(land, uWaterC, 1.0 - smoothstep(-3.0, 3.0, A2.g));
          vec3 env = land * (sunAt(hit) * 0.3 + uAmb);
          float el = min(th, 9000.0);
          env = mix(env, uHazeC, 1.0 - exp(-el * uSigma));
          float sg = max(dot(r, L), 0.0);
          env += S * (pow(sg, 24.0) * 0.12 + pow(sg, 900.0) * 9.0 + pow(sg, 220.0) * 0.7);
          float deep = smoothstep(0.0, -14.0, A.g);
          vec3 body = mix(vec3(0.3, 0.42, 0.34), uWaterC, deep) * (S * 0.16 * shade + uAmb * 0.55);
          vec3 wc = mix(body, env, clamp(fres * 1.6 + 0.1, 0.0, 1.0));
          // bridges carry the lanes over
          float br = 1.0 - smoothstep(2.4, 3.2 + px, A.b);
          wc = mix(wc, vec3(0.5, 0.45, 0.38) * (S * 0.4 * shade + uAmb), br * min(1.0, 3.0 / (1.0 + px)));
          col = mix(wc, col, bank);
        }
        // lamps along the lanes, and the glow of villages on the ground
        if (uLamps > 0.0) {
          float along = q.x + q.y;
          float beads = 1.0 - smoothstep(0.03, 0.16, abs(fract(along / 44.0) - 0.5));
          float lit = (1.0 - smoothstep(3.0, 7.0 + px * 1.2, A.b)) * mix(beads, 0.2, smoothstep(3.0, 14.0, px));
          col += uLampC * uLamps * (lit * 0.42 * smoothstep(0.25, 0.8, uLamps) * min(1.0, 5.0 / (1.0 + px)) + B.g * (0.05 + 0.09 * dsNoise(q * 0.09)));
        }
        gl_FragColor = vec4(hazeIn(col, vP, 1.0), 1.0);
      }`,
  });
  m.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The far wall: hanging gardens in terraces, waterfalls, and the round window

function createFarWall(P, U) {
  const group = new THREE.Group();
  const steps = 18;
  const profile = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const r = lerp(R + 10, RW + 34, t);
    const z = lerp(Z1 + 30, CAP + 30, Math.pow(t, 1.5));
    profile.push([r, z]);
  }
  const seg = 128;
  const pos = [];
  const index = [];
  for (const [r, z] of profile) for (let i = 0; i <= seg; i++) pos.push(Math.sin((i / seg) * TAU) * r, -Math.cos((i / seg) * TAU) * r, z);
  for (let j = 0; j < steps; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i;
    index.push(a, a + 1, a + seg + 1, a + 1, a + seg + 2, a + seg + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  const wall = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'StationWall',
    side: THREE.DoubleSide,
    uniforms: { ...U, uGrass: { value: new THREE.Color(P.grass) }, uDeep: { value: new THREE.Color(P.deep) } },
    vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      uniform vec3 uGrass;
      uniform vec3 uDeep;
      varying vec3 vP;
      void main() {
        float r = max(length(vP.xy), 1.0);
        float a = atan(vP.x, abs(vP.y) < 1e-3 ? 1e-3 : -vP.y);
        float t = (R - r) / ${(R - RW - 34).toFixed(1)};
        float ter = t * 6.0 + 0.25 * sin(a * 7.0) + 0.12 * sin(a * 19.0);
        float f = fract(ter);
        vec2 q = vec2(a * R, r);
        float n = dsNoise(q * vec2(0.03, 0.05));
        vec3 green = mix(uDeep, uGrass, n) * (0.7 + 0.6 * dsNoise(q * 0.09));
        vec3 stone = vec3(0.62, 0.58, 0.52) * (0.8 + 0.3 * dsNoise(q * vec2(0.12, 0.02)));
        float face = smoothstep(0.62, 0.7, f) * (1.0 - smoothstep(0.96, 1.0, f));
        vec3 alb = mix(green, stone, face * 0.4);
        vec3 col = alb * (sunAt(vP) * (0.22 + 0.2 * (1.0 - face)) + uAmb);
        // three waterfalls down to the river mouths
        float k = a * 1.5 + 0.6;
        float w = abs(fract(k / 3.14159) - 0.5) * 3.14159 / 1.5 * r;
        float fall = 1.0 - smoothstep(9.0, 20.0, w + 5.0 * sin(r * 0.03));
        fall *= 0.6 + 0.5 * dsNoise(vec2(a * 160.0, r * 0.02 - uTime * 0.6));
        col = mix(col, vec3(0.8, 0.88, 0.92) * (sunAt(vP) * 0.4 + uAmb), clamp(fall, 0.0, 1.0));
        float lampRow = (1.0 - smoothstep(0.0, 0.09, abs(f - 0.62))) * step(0.72, dsHash12(vec2(floor(a * 46.0), floor(ter))));
        col += uLampC * uLamps * lampRow * 0.8;
        gl_FragColor = vec4(hazeIn(col, vP, 1.0), 1.0);
      }`,
  }));
  wall.frustumCulled = false;

  const glass = new THREE.Mesh(new THREE.CircleGeometry(RW + 60, 96), new THREE.ShaderMaterial({
    name: 'StationWindow',
    uniforms: { ...U, uStars: { value: P.stars }, uPlanetSun: { value: new THREE.Vector3(-0.72, 0.42, 0.42).normalize() } },
    vertexShader: 'varying vec2 vQ; varying vec3 vP; void main() { vQ = position.xy; vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      uniform float uStars;
      uniform vec3 uPlanetSun;
      varying vec2 vQ;
      varying vec3 vP;
      vec3 field(vec2 p, float s, float cut) {
        vec2 g = p * s;
        vec2 id = floor(g);
        vec3 h = dsHash33(vec3(id, s));
        if (h.x < cut) return vec3(0.0);
        vec2 d = fract(g) - 0.2 - 0.6 * h.yz;
        float px = max(fwidth(g.x), 1e-4) + max(fwidth(g.y), 1e-4);
        float r = max(0.05, px * 0.42);
        return mix(vec3(0.7, 0.82, 1.0), vec3(1.0, 0.85, 0.7), h.y) * exp(-dot(d, d) / (r * r)) * (0.2 + 2.6 * h.z * h.z) * min(1.0, 0.02 / (r * r) + 0.25);
      }
      void main() {
        vec2 q = vQ / ${RW.toFixed(1)};
        float r = length(q);
        float an = uTime * 0.02;
        mat2 m = mat2(cos(an), -sin(an), sin(an), cos(an));
        vec2 s = m * q; // the stars wheel past as the station turns
        vec3 col = vec3(0.004, 0.006, 0.016);
        float band = exp(-pow(abs(s.y + 0.35 * s.x - 0.25) * 2.4, 2.0));
        float cl = dsFbm(s * 3.0 + 4.0);
        col += mix(vec3(0.16, 0.2, 0.42), vec3(0.6, 0.42, 0.4), cl) * band * cl * cl * 0.55 * uStars;
        col += (field(s, 13.0, 0.6) * 1.3 + field(s + 3.0, 30.0, 0.72) * 0.6) * uStars * (0.6 + band);
        // a blue world with a lit limb
        vec2 c = s - vec2(0.24, -0.3);
        float pr = 0.56;
        float d = length(c) / pr;
        if (d < 1.0) {
          vec3 n = vec3(c / pr, sqrt(max(1.0 - d * d, 1e-4)));
          vec3 ps = vec3(uPlanetSun.xy, uPlanetSun.z);
          float l = max(dot(n, ps), 0.0);
          vec2 pm = n.xy / (0.45 + n.z) * 1.6 + vec2(uTime * 0.002, 0.0);
          float cloud = smoothstep(0.46, 0.72, dsFbm(pm * vec2(2.2, 4.0) + 2.0 * dsNoise(pm * 2.0)));
          float landm = smoothstep(0.5, 0.56, dsFbm(pm * 1.7 + 8.0));
          vec3 pc = mix(vec3(0.03, 0.13, 0.32), vec3(0.24, 0.26, 0.13), landm);
          pc = mix(pc, vec3(0.9), cloud * 0.85);
          col = pc * l * 1.9 + vec3(0.25, 0.5, 1.0) * pow(max(1.0 - n.z, 1e-4), 3.0) * (0.1 + 1.6 * l);
        } else {
          col += vec3(0.22, 0.45, 1.0) * exp(-(d - 1.0) * 16.0) * max(dot(c / max(length(c), 1e-4), uPlanetSun.xy) + 0.25, 0.0) * 0.8;
        }
        // the frame: ribs, two rings and the hub the rail runs into
        float a = atan(q.x, abs(q.y) < 1e-4 ? 1e-4 : q.y);
        float px = fwidth(r) + 1e-4;
        float rib = abs(fract(a / 6.2831853 * 12.0 + 0.5) - 0.5) / 12.0 * 6.2831853 * r;
        float frame = 1.0 - smoothstep(0.008, 0.008 + px * 1.4, rib);
        frame = max(frame, 1.0 - smoothstep(0.009, 0.009 + px * 1.4, abs(r - 0.62)));
        frame = max(frame, smoothstep(0.975, 0.985, r));
        frame = max(frame, 1.0 - smoothstep(0.12, 0.12 + px, r));
        vec3 metal = vec3(0.5, 0.47, 0.43) * (sunAt(vP) * (0.22 + 0.1 * dsNoise(q * 40.0)) + uAmb);
        metal += uLampC * uLamps * 0.5 * (1.0 - smoothstep(0.004, 0.02, abs(r - 0.1)));
        col = mix(col, metal, frame);
        // a faint gleam of the bright country on the glass, and only half the haze, so the dark stays dark
        col += uAmb * 0.03 * (1.0 - frame);
        gl_FragColor = vec4(hazeIn(col, vP, 0.42), 1.0);
      }`,
  }));
  glass.position.z = CAP;
  // the deep ring the glass is set in
  const b = builder();
  b.at(0, 0, 0, 0, Math.PI / 2, 0);
  const st = [0.5, 0.47, 0.42];
  b.lathe(0, 0, 0, [[RW + 40, -30], [RW + 40, 46], [RW - 12, 46], [RW - 24, 22], [RW - 24, -6]], 96, st);
  const ring = new THREE.Mesh(b.geometry(), solidMaterial(U));
  ring.position.z = CAP;
  ring.frustumCulled = false;
  group.add(wall, glass, ring);
  return group;
}

// Plain painted things in the station's light. aInfo.y above zero glows.
function solidMaterial(U) {
  return new THREE.ShaderMaterial({
    name: 'StationSolid',
    side: THREE.DoubleSide,
    uniforms: U,
    vertexShader: /* glsl */ `
      attribute vec3 color; attribute vec2 aInfo;
      varying vec3 vP; varying vec3 vN; varying vec3 vC; varying float vE;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; vN = mat3(modelMatrix) * normal; vC = color; vE = aInfo.y; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      varying vec3 vP; varying vec3 vN; varying vec3 vC; varying float vE;
      void main() {
        vec3 n = vN / max(length(vN), 1e-4);
        if (dot(n, cameraPosition - vP) < 0.0) n = -n;
        vec3 L = toSun(vP);
        vec3 col = vC * (sunAt(vP) * 0.42 * max(dot(n, L) * 0.85 + 0.15, 0.0) + uAmb) + vC * vE;
        gl_FragColor = vec4(hazeIn(col, vP, 1.0), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// Planting: a frame standing on the ground at (angle, z)

const X = new THREE.Vector3();
const Y = new THREE.Vector3();
const ZA = new THREE.Vector3(0, 0, 1);
const Q = new THREE.Quaternion();
const SPIN = new THREE.Quaternion();
const POS = new THREE.Vector3();
const SCL = new THREE.Vector3();
const M4 = new THREE.Matrix4();

function stand(a, z, h, yaw, sx, sy = sx, sz = sx) {
  const s = Math.sin(a), c = Math.cos(a);
  X.set(c, s, 0);
  Y.set(-s, c, 0);
  Q.setFromRotationMatrix(M4.makeBasis(X, Y, ZA));
  if (yaw) Q.multiply(SPIN.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
  const r = R - h;
  return new THREE.Matrix4().compose(POS.set(s * r, -c * r, z), Q, SCL.set(sx, sy, sz));
}

function instances(geometry, material, list) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, list.length));
  const c = new THREE.Color();
  list.forEach((o, i) => {
    mesh.setMatrixAt(i, o.m);
    mesh.setColorAt(i, c.setRGB(...o.c));
  });
  mesh.count = list.length;
  mesh.frustumCulled = false;
  return mesh;
}

function createTrees(P, atmo, maps, rng, cam) {
  const el = Math.atan2(R - 60, -P.sunZ);
  const light = {
    sunDir: new THREE.Vector3(0, Math.sin(el), -Math.cos(el)),
    sun: P.sun.map((v) => v * 0.33),
    sky: P.amb.map((v) => v * 1.05),
    ground: P.amb.map((v, i) => v * [0.5, 0.55, 0.4][i]),
  };
  const [dark, leaf, tip] = P.leaf.map((h) => lin(h));
  const kit = { rng, light, bark: lin('#5a4636'), dark, leaf, tip };
  const glow = P.sun.map((v) => v * 0.16);
  const nearGeo = [0, 1].map((i) => leafyTree({ ...kit, crown: { y: 0.64, r: i ? 0.36 : 0.44, h: i ? 0.33 : 0.28 }, cards: COARSE ? 380 : 620, cardSize: 0.11, puffs: 16, puffSize: [0.1, 0.16] }));
  const farGeo = [0, 1].map((i) => leafyTree({ ...kit, crown: { y: 0.6, r: i ? 0.32 : 0.42, h: i ? 0.38 : 0.32 }, cards: 44, cardSize: 0.36, limbs: 2, puffs: 6, puffSize: [0.15, 0.22], sides: 3, density: 5, trunk: 0.03 }));
  const near = [[], []];
  const far = [[], []];
  const spots = [];
  const put = (a, z, k, forceNear) => {
    const h = maps.height(a, z);
    const d = Math.hypot(a * R - cam.x, z - cam.z);
    const s = 0.3 + 0.7 * maps.shade(a, z);
    const j = rng.range(0.82, 1.16);
    const w = rng.range(0.94, 1.08);
    const o = { m: stand(a, z, h - 0.4, rng.range(-0.5, 0.5), k * rng.range(0.9, 1.15), k, k), c: [j * s * w, j * s, j * s / w] };
    (d < 230 || forceNear ? near : far)[rng.next() < 0.5 ? 0 : 1].push(o);
    if (d < 900) spots.push([a, z, h, k]);
  };
  // chosen trees that frame the view
  for (const [s, z, k] of [[-88, 10, 48], [-112, -44, 44], [-66, -62, 30], [98, -8, 42], [128, -60, 45], [86, -84, 29], [-140, -84, 36], [160, -100, 36], [-92, -120, 24], [-20, -190, 13], [30, -214, 14]]) put(s / R, z, k, true);
  const want = COARSE ? 520 : 820;
  let n = 0;
  for (let tries = 0; n < want && tries < 60000; tries++) {
    const z = 40 - 1750 * Math.pow(rng.next(), 0.8);
    const reach = Math.min(1.15, 0.25 - z * 0.0009);
    const a = rng.range(-reach, reach);
    const f = maps.forest(a, z);
    const lone = rng.next() < 0.05 && maps.water(a, z) > 8 && maps.road(a, z) > 7;
    if (!(rng.next() < f - 0.3 || lone)) continue;
    const s = a * R;
    if (z > -330 && Math.abs(s - 4) < 40 + (60 - z) * 0.32) continue; // keep the view down to the lake open
    put(a, z, rng.range(11, 17));
    n++;
  }
  const mat = (cells) => foliageMaterial(atmo, { shape: 'leaf', cells, glow });
  const m1 = mat(3);
  const m2 = mat(4);
  const out = [];
  near.forEach((l, i) => l.length && out.push(instances(nearGeo[i], m1, l)));
  far.forEach((l, i) => l.length && out.push(instances(farGeo[i], m2, l)));
  return { meshes: out, spots };
}

// Long soft shadows on the grass, one per nearby tree, stretched away from the sun.
function createTreeShadows(P, U, maps, spots) {
  const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const m = new THREE.ShaderMaterial({
    name: 'StationTreeShadow',
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    uniforms: { uDark: { value: clamp(P.sun[1] * 0.17, 0.05, 0.55) } },
    vertexShader: 'varying vec2 vQ; void main() { vQ = uv * 2.0 - 1.0; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uDark; varying vec2 vQ; void main() { float d = length(vQ); gl_FragColor = vec4(0.01, 0.02, 0.02, uDark * (1.0 - smoothstep(0.35, 1.0, d))); }',
  });
  const list = [];
  for (const [a, z, h, k] of spots) {
    const tan = R / Math.max(z - P.sunZ, 200);
    const len = k / tan;
    const zc = z + len * 0.6;
    const m = stand(a, zc, (h + maps.height(a, z + len)) / 2 + 0.7, 0, k * 0.85, 1, len * 1.15 + k * 0.3);
    // lean with the ground
    const slope = Math.atan2(maps.height(a, z + len) - h, len);
    m.multiply(new THREE.Matrix4().makeRotationX(-slope));
    list.push({ m, c: [1, 1, 1] });
  }
  const mesh = instances(g, m, list);
  mesh.renderOrder = 1;
  return mesh;
}

function createTowns(P, U, land, maps, rng) {
  const b = builder();
  const wall = [1, 1, 1];
  const roof = [0.5, 0.21, 0.13];
  const gable = (w, h, d, r, eave) => {
    b.box(0, h / 2, 0, w, h, d, wall, 1);
    const x = w / 2 + eave, z = d / 2 + eave * 0.5;
    b.quad([-x, h - 0.05, z], [0, r, z], [0, r, -z], [-x, h - 0.05, -z], roof, 2);
    b.quad([0, r, z], [x, h - 0.05, z], [x, h - 0.05, -z], [0, r, -z], roof, 2);
    for (const s of [1, -1]) b.quad([-w / 2, h, (s * d) / 2], [w / 2, h, (s * d) / 2], [0, r - 0.08, (s * d) / 2], [0, r - 0.08, (s * d) / 2], wall, 0);
  };
  gable(0.78, 0.5, 1.1, 0.92, 0.07);
  b.box(0.2, 0.85, 0.25, 0.1, 0.3, 0.1, [0.5, 0.4, 0.35], 0);
  const house = b.geometry();
  const t = builder();
  t.box(0, 1.1, 0, 0.7, 2.2, 0.7, wall, 1);
  t.lathe(0, 0, 0, [[0.58, 2.18], [0.3, 2.7], [0.04, 3.9]], 4, [0.22, 0.34, 0.36], 2, 0, TAU, Math.PI / 4);
  t.at(0, 0, 1.0);
  t.box(0, 0.5, 0, 0.95, 1.0, 1.5, wall, 1);
  t.quad([-0.54, 0.98, 0.8], [0, 1.6, 0.8], [0, 1.6, -0.8], [-0.54, 0.98, -0.8], [0.22, 0.34, 0.36], 2);
  t.quad([0, 1.6, 0.8], [0.54, 0.98, 0.8], [0.54, 0.98, -0.8], [0, 1.6, -0.8], [0.22, 0.34, 0.36], 2);
  const tower = t.geometry();
  const material = new THREE.ShaderMaterial({
    name: 'StationHouses',
    side: THREE.DoubleSide,
    uniforms: U,
    vertexShader: /* glsl */ `
      attribute vec3 color; attribute vec2 aInfo;
      varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vO; varying vec3 vON; varying vec2 vK;
      void main() {
        vec4 w = instanceMatrix * vec4(position, 1.0);
        vP = w.xyz; vN = mat3(instanceMatrix) * normal; vO = position; vON = normal;
        vC = aInfo.x > 1.5 ? color * (0.7 + 0.6 * instanceColor.b) : color * instanceColor;
        vK = vec2(aInfo.x, fract(instanceMatrix[3].z * 0.137 + instanceMatrix[3].x * 0.071));
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vO; varying vec3 vON; varying vec2 vK;
      void main() {
        vec3 n = vN / max(length(vN), 1e-4);
        vec3 L = toSun(vP);
        vec3 S = sunAt(vP);
        vec3 alb = vC;
        float glow = 0.0;
        if (vK.x > 0.5 && vK.x < 1.5) {
          float u = abs(vON.x) > 0.5 ? vO.z : vO.x;
          vec2 g = vec2(u * 3.6 + 0.5, vO.y * 3.4);
          vec2 f = abs(fract(g) - 0.5);
          float win = (1.0 - smoothstep(0.17, 0.23, f.x)) * (1.0 - smoothstep(0.24, 0.3, f.y)) * step(0.15, vO.y);
          float on = step(0.35, dsHash12(floor(g) + vK.y * 91.0));
          alb = mix(alb, vec3(0.06, 0.08, 0.1), win);
          glow = win * on;
        }
        float fr = 0.75 + 0.25 * smoothstep(0.0, 0.25, vO.y);
        vec3 col = alb * fr * (S * 0.46 * max(dot(n, L), 0.0) + uAmb * 1.05);
        col += uLampC * glow * uLamps * 2.2;
        gl_FragColor = vec4(hazeIn(col, vP, 1.0), 1.0);
      }`,
  });
  const houses = [];
  const towers = [];
  const lamps = [];
  const walls = ['#f0e2c8', '#e8cfa8', '#f3ece0', '#d8b894', '#e6d2c4', '#cfd4cc'].map((h) => lin(h));
  for (const tn of land.towns) {
    const placed = [];
    const far = tn.z < -2200 ? 1.35 : 1; // distant roofs are drawn a touch larger so they still read
    for (let i = 0, tries = 0; i < tn.n && tries < tn.n * 9; tries++) {
      const rr = tn.r * Math.sqrt(rng.next());
      const an = rng.range(0, TAU);
      const a = tn.a + (Math.cos(an) * rr) / R;
      const z = tn.z + Math.sin(an) * rr * 0.8;
      if (maps.water(a, z) < 6 || maps.road(a, z) < 6.5) continue;
      if (placed.some((p) => Math.hypot((p[0] - a) * R, p[1] - z) < 13 * far)) continue;
      placed.push([a, z]);
      const k = rng.range(8.5, 12) * far;
      const h = maps.height(a, z);
      houses.push({ m: stand(a, z, h - 0.5, rng.pick([0, 0, 1.57, 1.57, 0.4, -0.35]) + rng.range(-0.12, 0.12), k, k * rng.range(0.85, 1.25), k), c: rng.pick(walls) });
      lamps.push([a, z + 6, h + 4, rng.range(0.6, 1.4)]);
      i++;
    }
    const a = tn.a + 0.004;
    const h = maps.height(a, tn.z);
    if (maps.water(a, tn.z) > 6) {
      towers.push({ m: stand(a, tn.z, h - 1, rng.range(-0.4, 0.4), 11 * far), c: walls[2] });
      lamps.push([a, tn.z + 6, h + 24, 2.2]);
    }
  }
  return { meshes: [instances(house, material, houses), instances(tower, material, towers)], lamps };
}

function createLamps(P, U, lamps, land, maps, rng) {
  // farms scattered over the open country
  for (let i = 0; i < 1500; i++) {
    const a = rng.range(-Math.PI, Math.PI);
    const z = rng.range(-500, Z1 + 80);
    if (maps.water(a, z) > 12 && maps.forest(a, z) < 0.4) lamps.push([a, z, maps.height(a, z) + 4, rng.range(0.25, 0.8)]);
  }
  const pos = [];
  const k = [];
  for (const [a, z, h, w] of lamps) {
    pos.push(Math.sin(a) * (R - h), -Math.cos(a) * (R - h), z);
    k.push(w, rng.next());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aK', new THREE.Float32BufferAttribute(k, 2));
  const uniforms = { ...U, uScale: { value: 800 } };
  const m = new THREE.ShaderMaterial({
    name: 'StationLamps',
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec2 aK; uniform float uScale; uniform float uLamps; uniform float uTime; uniform float uSigma; varying vec3 vC;
      void main() {
        vec4 mv = viewMatrix * vec4(position, 1.0);
        float d = max(-mv.z, 1.0);
        float s = 13.0 * aK.x * uScale / d;
        gl_PointSize = max(s, 2.4);
        vec3 tint = mix(vec3(1.0, 0.62, 0.28), aK.y > 0.86 ? vec3(0.6, 0.85, 1.0) : vec3(1.0, 0.82, 0.55), aK.y);
        vC = tint * uLamps * aK.x * min(1.0, (s * s) / 5.76 + 0.3) * (0.9 + 0.1 * sin(uTime * (1.0 + aK.y) + aK.y * 60.0)) * exp(-d * uSigma);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: 'varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = max(1.0 - d, 0.0); gl_FragColor = vec4(vC * (a * a * 0.7 + 1.6 * smoothstep(0.35, 0.0, d)), 1.0); }',
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 5;
  return { object: p, uniforms };
}

// ---------------------------------------------------------------------------------------------
// Clouds float weightless round the axis: heaps of soft cards, eaten away by noise

function createClouds(P, U, rng) {
  const cards = [];
  const heaps = COARSE ? 16 : 24;
  for (let i = 0; i < heaps; i++) {
    const z = -900 - 4700 * ((i + rng.range(0.1, 0.9)) / heaps);
    const a = rng.sign() * rng.range(1.45, z > -1900 ? 2.5 : 3.1); // off the view of the window and the sun
    const r = rng.range(380, 760);
    const size = rng.range(90, 190);
    const n = 9;
    for (let k = 0; k < n; k++) {
      const u = (k / (n - 1)) * 2 - 1;
      cards.push([a + (u * size * 1.15 + rng.range(-20, 20)) / r, r + rng.range(-0.35, 0.35) * size * (1 - u * u), z + rng.range(-0.8, 0.8) * size, size * rng.range(0.62, 0.95) * (1 - 0.45 * u * u), rng.next(), a, r, z, size]);
    }
  }
  cards.sort((p, q) => p[2] - q[2]);
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setAttribute('aCard', new THREE.InstancedBufferAttribute(new Float32Array(cards.flatMap((c) => c.slice(0, 4))), 4));
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(cards.map((c) => c[4])), 1));
  g.setAttribute('aHeap', new THREE.InstancedBufferAttribute(new Float32Array(cards.flatMap((c) => c.slice(5, 9))), 4));
  g.instanceCount = cards.length;
  const m = new THREE.ShaderMaterial({
    name: 'StationClouds',
    transparent: true, depthWrite: false,
    uniforms: { ...U, uLit: { value: new THREE.Color(...P.cloudLit) }, uShade: { value: new THREE.Color(...P.cloudShade) } },
    vertexShader: /* glsl */ `
      attribute vec4 aCard; attribute float aSeed; attribute vec4 aHeap; varying vec3 vH;
      uniform float uTime;
      varying vec2 vQ; varying float vS; varying vec3 vP; varying vec3 vR; varying vec3 vU;
      void main() {
        float a = aCard.x + 0.16 * sin(uTime * 0.02 + aCard.z * 0.001);
        vec3 c = vec3(sin(a) * aCard.y, -cos(a) * aCard.y, aCard.z);
        float ah = aHeap.x + a - aCard.x;
        vec3 hc = vec3(sin(ah) * aHeap.y, -cos(ah) * aHeap.y, aHeap.z);
        vR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vP = c + (vR * position.x * 1.25 + vU * position.y * 0.85) * aCard.w;
        vH = (vP - hc) / aHeap.w;
        vQ = position.xy; vS = aSeed;
        gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + STATION + /* glsl */ `
      uniform vec3 uLit; uniform vec3 uShade;
      varying vec2 vQ; varying float vS; varying vec3 vP; varying vec3 vR; varying vec3 vU; varying vec3 vH;
      void main() {
        float r = length(vQ);
        if (r > 1.0) discard;
        vec2 q = vQ * vec2(1.9, 1.3) + vS * 57.0;
        float n = dsFbm(q + vec2(uTime * 0.012, 0.0));
        float body = (1.0 - r * r) * 0.9 + (n - 0.5) * 1.7 - 0.3;
        float al = smoothstep(0.0, 0.85, body);
        if (al < 0.004) discard;
        vec3 L = toSun(vP);
        vec2 l2 = vec2(dot(L, vR), dot(L, vU));
        float n2 = dsFbm(q + l2 * 0.22 + vec2(uTime * 0.012, 0.0));
        float lit = clamp(0.42 + dot(vH, L) * 0.5 + dot(vQ, l2) * 0.22 + (n - n2) * 1.7, 0.0, 1.0);
        vec3 rd = normalize(vP - cameraPosition);
        float back = pow(max(dot(rd, L), 0.0), 4.0) * (1.0 - al * 0.75);
        vec3 col = mix(uShade, uLit, lit) + uSunC * back * 0.25;
        gl_FragColor = vec4(hazeIn(col, vP, 0.8), al * 0.72);
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}

// The rail down the middle and the small sun that rides it
function createSun(P, U) {
  const group = new THREE.Group();
  const b = builder();
  const steel = [0.4, 0.38, 0.36];
  for (const [x, y] of [[0, 9], [7.8, -4.5], [-7.8, -4.5]]) b.rod([[x, y, -300], [x, y, CAP]], 1.9, steel, 0, 0, 5);
  for (let z = -400; z > CAP; z -= 200) b.rod([[0, 11, z], [9.5, -5.5, z], [-9.5, -5.5, z], [0, 11, z]], 1.6, steel, 0, 0, 4);
  b.at(0, 0, P.sunZ, 0, Math.PI / 2, 0);
  for (const s of [-62, 62]) b.lathe(0, s, 0, [[16, -7], [30, -7], [30, 7], [16, 7], [16, -7]], 24, steel);
  const rail = new THREE.Mesh(b.geometry(), solidMaterial(U));
  rail.frustumCulled = false;
  const orb = new THREE.Mesh(new THREE.SphereGeometry(34, 32, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(...P.disc), fog: false }));
  orb.position.z = P.sunZ;
  group.add(rail, orb);
  return group;
}

// Little boats with white sails on the near lake
function createBoats(P, U, maps, rng) {
  const b = builder();
  const hull = [0.42, 0.25, 0.16];
  b.quad([-0.5, 0, 0.16], [0.5, 0, 0.16], [0.68, 0.24, 0.2], [-0.6, 0.24, 0.22], hull);
  b.quad([-0.5, 0, -0.16], [0.5, 0, -0.16], [0.68, 0.24, -0.2], [-0.6, 0.24, -0.22], hull);
  b.quad([-0.6, 0.2, 0.22], [0.68, 0.2, 0.2], [0.68, 0.2, -0.2], [-0.6, 0.2, -0.22], [0.6, 0.46, 0.3]);
  b.rod([[0.1, 0.2, 0], [0.1, 1.7, 0]], 0.02, hull, 0, 0, 4);
  const sail = [0.95, 0.9, 0.82];
  b.quad([0.08, 0.36, 0], [0.08, 1.62, 0], [0.08, 1.62, 0], [-0.62, 0.4, 0.16], sail, 0, 0.12);
  b.quad([0.14, 0.36, 0], [0.62, 0.34, 0.1], [0.14, 1.4, 0], [0.14, 1.4, 0], sail, 0, 0.12);
  const g = b.geometry();
  const m = solidMaterial(U);
  const boats = [];
  const home = [[0.0, -760], [0.09, -800], [-0.06, -860], [0.14, -880]];
  for (const [a, z] of home) {
    const mesh = new THREE.Mesh(g, m);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    boats.push({ mesh, a, z, p: rng.range(0, 6), k: rng.range(9, 12) });
  }
  return {
    meshes: boats.map((o) => o.mesh),
    update(t) {
      for (const o of boats) {
        const s = t * 0.02 + o.p;
        const a = o.a + 0.03 * Math.sin(s);
        const z = o.z + 26 * Math.sin(s * 0.8 + 1);
        const yaw = Math.atan2(-26 * 0.8 * Math.cos(s * 0.8 + 1), 0.03 * R * Math.cos(s));
        o.mesh.matrix.copy(stand(a, z, 0.2, yaw, o.k));
        o.mesh.matrixWorldNeedsUpdate = true;
      }
    },
  };
}

export default {
  id: 'garden-station',
  title: 'Garden Station',
  subtitle: 'Rivers and woods curving right over your head, inside a turning world',
  swatch: ['#4f8a4a', '#a8d8f0'],
  seed: 1,
  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const mood = rng.pick(['gold', 'dusk', 'day', 'night']);
    const P = MOODS[mood];
    atmo.set({ zenith: '#000000', horizon: '#000000', ground: '#000000', glow: [0, 8, 0, 0.1], horizonGlow: 0, fog: { density: P.sigma, falloff: 0.00001, base: -R, tint: [new THREE.Color(...P.haze), 1] } });

    const land = planCountry(rng, noise);
    const maps = bakeMaps(land, P.sunZ);
    const U = stationUniforms(P, maps, atmo);
    const eye = { x: 0, z: 96 };
    const floor = maps.height(0, eye.z);

    scene.add(createLand(P, U, maps), createFarWall(P, U), createSun(P, U));
    const trees = createTrees(P, atmo, maps, rng, eye);
    trees.meshes.forEach((m) => scene.add(m));
    scene.add(createTreeShadows(P, U, maps, trees.spots));
    const towns = createTowns(P, U, land, maps, rng);
    towns.meshes.forEach((m) => scene.add(m));
    if (P.lamps > 0) {
      const lamps = createLamps(P, U, towns.lamps, land, maps, rng);
      scene.add(lamps.object);
      addUpdater((t, cam, h) => (lamps.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360))));
    }
    scene.add(createClouds(P, U, rng));
    const boats = createBoats(P, U, maps, rng);
    boats.meshes.forEach((m) => scene.add(m));

    const birds = createBirds(atmo, { rng, count: 16, center: new THREE.Vector3(20, -R + 150, -330), radius: [50, 130], height: [-20, 50], span: [3.2, 4.6], speed: [9, 13], color: mood === 'night' ? [0.03, 0.04, 0.07] : [0.75, 0.72, 0.68] });
    if (birds?.object) {
      scene.add(birds.object);
      if (birds.update) addUpdater(birds.update);
    } else if (birds?.isObject3D) scene.add(birds);

    const sunPos = new THREE.Vector3(0, 0, P.sunZ);
    const dir = atmo.uniforms.uSunDir.value;
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const s = t * 0.02;
        pos.set(26 * Math.sin(s), -R + floor + 24 + 4 * Math.sin(s * 0.7 + 1), eye.z - 24 + 24 * Math.cos(s * 0.8));
        target.set(60 * Math.sin(s * 0.6 + 0.4), pos.y + 272 + tall * 40 + 22 * Math.sin(s * 0.5), pos.z - 1000);
        dir.copy(sunPos).sub(pos).normalize();
      },
      update(t) {
        boats.update(t);
      },
    };
  },
};
