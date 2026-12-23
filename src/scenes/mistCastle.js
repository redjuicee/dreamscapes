import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { firTree, foliageMaterial, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A castle of many towers on a crag that stands up out of a valley full of mist, with a bridge
// striding over to its gate. Stone and rock are lit per pixel, and the towers throw real shadows:
// the whole castle is also kept as a small height map, and the light is traced across that.

const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  // sun-up: gold on one side of every tower, blue on the other, the valley brimming with light
  dawn: {
    az: [98, 104], el: [14, 16], zenith: '#4678c0', horizon: '#ffdcb4', ground: '#4a5060', sun: '#ffbe78', sunK: 4.0, sky: '#8fa8d8', skyK: 0.62, bounce: '#e8b890', bounceK: 0.22,
    skyCurve: 0.5, glow: [0.6, 7, 40, 0.9], horizonGlow: 0.35, fog: [0.00046, 0.008, '#c4cce0', 0.55], mist: 0.95, mistCol: '#fff0e0', mistK: 1.4,
    clouds: { cover: 0.42, scale: 1.4, lit: ['#ffe2c0', 1.25], shade: '#9aa4c8', opacity: 0.85, height: 0.18 },
    stone: '#d2bfa2', roof: '#4c6478', wood: ['#1f3a22', '#4c6c2e'], lamps: 0.2, exposure: 0.84, bloom: [0.3, 0.5, 1.6], god: 0.3, grade: { contrast: 1.12, saturation: 1.12, lift: '#0a0c1a', gain: '#fffaf0' },
  },
  // the lamps are lit and the last red goes out of the sky behind the towers
  dusk: {
    az: [24, 29], el: [3.2, 4], zenith: '#1e3a80', horizon: '#ffa070', ground: '#2c2a44', sun: '#ff8a58', sunK: 3.0, sky: '#7090d0', skyK: 0.95, bounce: '#9080a8', bounceK: 0.18,
    skyCurve: 0.36, glow: [0.7, 9, 26, 1.0], horizonGlow: 0.45, fog: [0.0005, 0.008, '#7888bc', 0.68], mist: 0.9, mistCol: '#b4a8cc',
    clouds: { cover: 0.4, scale: 1.2, lit: ['#ffa884', 1.2], shade: '#4c5690', opacity: 0.9, height: 0.15 },
    stone: '#c0ae9e', roof: '#465a7c', wood: ['#182c26', '#38543a'], lamps: 1, stars: 0.35, exposure: 1.02, bloom: [0.45, 0.55, 1.15], god: 0.25, grade: { contrast: 1.12, saturation: 1.1, lift: '#0c0c28', gain: '#fff6f0' },
  },
  // full moon
  moon: {
    az: [-9, -7], el: [15.5, 17], zenith: '#0b1738', horizon: '#3e5c8c', ground: '#101a30', sun: '#b4ccff', sunK: 1.35, sky: '#5474b4', skyK: 0.42, bounce: '#5878a8', bounceK: 0.16,
    skyCurve: 0.6, glow: [0.12, 10, 0, 1], horizonGlow: 0.1, fog: [0.0005, 0.008, '#4c6a98', 0.5], mist: 0.8, mistCol: '#8cacd8', mistK: 0.5,
    clouds: { cover: 0.42, scale: 1.3, lit: ['#7c94c4', 0.6], shade: '#1c2a50', opacity: 0.75, height: 0.18 },
    stone: '#b4b4bc', roof: '#465c84', wood: ['#122430', '#2c4a4c'], lamps: 1, stars: 1, moon: 1, exposure: 1.25, bloom: [0.5, 0.6, 0.95], god: 0, grade: { contrast: 1.12, saturation: 1.1, lift: '#060a1e' },
  },
  // an October afternoon: clear air, woods the colour of fire
  autumn: {
    az: [-104, -98], el: [24, 27], zenith: '#2a66b8', horizon: '#d6e4ec', ground: '#4c4438', sun: '#ffe0ac', sunK: 3.7, sky: '#8fb2e4', skyK: 0.62, bounce: '#c89860', bounceK: 0.2,
    skyCurve: 0.6, glow: [0.2, 9, 0, 0.8], horizonGlow: 0.15, fog: [0.0003, 0.007, '#c4d4e4', 0.5], mist: 0.62, mistCol: '#eef0f2', mistK: 1.2,
    clouds: { cover: 0.5, scale: 1.2, lit: ['#ffffff', 1.45], shade: '#8c9cbc', opacity: 0.95, height: 0.2 },
    stone: '#d2c0a4', roof: '#50687c', wood: ['#24381c', '#50642a'], leaves: ['#b8361a', '#dc6a1c', '#eaa42c', '#8a2a1c'], lamps: 0, exposure: 0.76, bloom: [0.2, 0.4, 1.8], god: 0, grade: { contrast: 1.12, saturation: 1.1, lift: '#080c1a', gain: '#fffaf2' },
  },
};

const TOP = [24, 100, -250]; // the crag's flat top: the castle's own origin
const HM = { res: 256, size: 150 };

// The sun as seen through the castle: walk towards it over the height map.
const LIGHT_GLSL = /* glsl */ `
  uniform vec3 uSunLight; uniform vec3 uSkyLight; uniform vec3 uBounce;
  uniform sampler2D uCastle;
  float castleTop(vec2 q) {
    vec2 uv = q / ${HM.size.toFixed(1)} + 0.5;
    vec2 e = abs(uv - 0.5);
    return max(e.x, e.y) > 0.495 ? -200.0 : textureLod(uCastle, uv, 0.0).r;
  }
  float castleSun(vec3 w) {
    vec3 p = w - vec3(${TOP.map((v) => v.toFixed(1)).join(', ')});
    float s = 1.0;
    float t = 1.1;
    for (int i = 0; i < 26; i++) {
      vec3 q = p + uSunDir * t;
      if (q.y > 92.0) break;
      s = min(s, 0.5 + (q.y - castleTop(q.xz)) * 5.0 / (t + 3.0));
      if (s <= 0.0) break;
      t += 1.0 + t * 0.12;
    }
    return clamp(s, 0.0, 1.0);
  }
  // how much of the sky the towers leave open
  float castleOpen(vec3 w, vec3 n) {
    vec3 p = w + n * 1.2 - vec3(${TOP.map((v) => v.toFixed(1)).join(', ')});
    float o = 0.0;
    for (int i = 0; i < 6; i++) {
      float a = float(i) * 1.0472 + 0.4;
      vec2 d = vec2(cos(a), sin(a));
      o += clamp(1.0 - (castleTop(p.xz + d * 2.2) - p.y) / 4.0, 0.0, 1.0) + clamp(1.0 - (castleTop(p.xz + d * 7.0) - p.y) / 13.0, 0.0, 1.0);
    }
    return o / 12.0;
  }
`;

const riverX = (z) => 150 - 95 * smoothstep(420, 1300, -z) + 46 * Math.sin(z * 0.0062) + 14 * Math.sin(z * 0.017);
const RIVER_GLSL = /* glsl */ `
  float riverX(float z) { return 150.0 - 95.0 * smoothstep(420.0, 1300.0, -z) + 46.0 * sin(z * 0.0062) + 14.0 * sin(z * 0.017); }
`;

export default {
  id: 'mist-castle',
  title: 'Mist Castle',
  subtitle: 'A castle of many towers above a valley full of mist',
  swatch: ['#f0a078', '#3c4a88'],
  seed: 5,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const M = MOODS[rng.pick(['dawn', 'dusk', 'moon', 'autumn'])];
    const L = sunDirection(rng.range(...M.az), rng.range(...M.el));
    const flat = Math.hypot(L.x, L.z);
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir: L, sunColor: [M.sun, M.moon ? 0.5 : 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]], noise: [0.3, 0.0018, 0.006, 0.002] },
      clouds: { ...M.clouds, wind: [0.003, 0.001] }, stars: M.stars ?? 0, milkyWay: M.moon ? 0.6 : 0,
      ...(M.moon ? { moon: { dir: L, color: ['#f4f2e6', 1.5], sizeDeg: 2.0 } } : {}),
    });

    // --------------------------------------------------------------------------------- the castle
    const tops = new Float32Array(HM.res * HM.res).fill(-60);
    const mark = (x, z, r, fn) => {
      const c = HM.size / HM.res;
      const lo = (v) => Math.max(0, Math.floor((v - r + HM.size / 2) / c)), hi = (v) => Math.min(HM.res - 1, Math.ceil((v + r + HM.size / 2) / c));
      for (let j = lo(z); j <= hi(z); j++) for (let i = lo(x); i <= hi(x); i++) {
        const h = fn((i + 0.5) * c - HM.size / 2 - x, (j + 0.5) * c - HM.size / 2 - z);
        if (h > tops[j * HM.res + i]) tops[j * HM.res + i] = h;
      }
    };
    mark(0, 0, 60, (x, z) => (Math.hypot(x / 1.12, z) < 37 ? 0 : 0 - (Math.hypot(x / 1.12, z) - 37) * 5));
    const flags = [];
    const stoneG = castle(rng, M, mark, flags);
    const texels = new Uint16Array(tops.length);
    for (let i = 0; i < tops.length; i++) texels[i] = THREE.DataUtils.toHalfFloat(tops[i]);
    const topMap = new THREE.DataTexture(texels, HM.res, HM.res, THREE.RedFormat, THREE.HalfFloatType);
    topMap.magFilter = topMap.minFilter = THREE.LinearFilter;
    topMap.needsUpdate = true;
    const lights = {
      uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(M.sky, M.skyK)) },
      uBounce: { value: new THREE.Color(...lin(M.bounce, M.bounceK)) },
      uCastle: { value: topMap },
    };
    const stone = new THREE.Mesh(stoneG, stoneMaterial(atmo, lights, M));
    stone.position.set(...TOP);
    scene.add(stone);
    scene.add(banners(atmo, lights, flags, M));

    // ----------------------------------------------------------------------------------- the land
    const ox = rng.range(0, 50);
    const cragAt = (x, z) => {
      const d = Math.hypot((x - TOP[0]) / 1.12, z - TOP[2]);
      return 99 - 99 * smoothstep(42, 78, d + 7 * noise.noise(x / 26, z / 26 + ox));
    };
    const height = (x, z) => {
      const dist = Math.hypot(x, z);
      const d = Math.abs(x - riverX(z));
      const wall = smoothstep(130, 1000, d);
      const rough = ridged2(noise, x / 520 + ox, z / 520, 5);
      let h = 1 + 22 * smoothstep(14, 120, d) + 9 * fbm2(noise, x / 70, z / 70 + ox, 3) * smoothstep(20, 90, d);
      h += wall * (90 + 260 * rough);
      const far = smoothstep(700, 3800, dist);
      h += far * smoothstep(120, 1300, d) * (260 + 1050 * Math.pow(ridged2(noise, x / 2300 + ox, z / 2300 + 4, 6), 1.35));
      // the shoulder of the hill that the bridge springs from
      const sx = smoothstep(58, 96, -x + 6 * noise.noise(z / 14, x / 20));
      const sz = (z + 226) / (46 + 0.16 * Math.max(0, -x - 80));
      const shoulder = (99 + 9 * noise.noise(x / 17, z / 15) * smoothstep(96, 118, -x)) * sx * Math.exp(-(sz ** 4)) + smoothstep(120, 420, -x) * 70 * Math.exp(-sz * sz * 0.3);
      h = Math.max(h, shoulder);
      // our own hillside
      const own = 117 * smoothstep(-150, 14, z + 8 * noise.noise(x / 40, 3)) + 0.1 * Math.abs(x) * smoothstep(-90, 0, z);
      return Math.max(h, own + 3 * noise.noise(x / 22, z / 22) * smoothstep(-150, -110, z));
    };
    const CO = { n: 330, size: 5200, x: -2600, z: -4700 };
    const coarse = new Float32Array(CO.n * CO.n);
    for (let j = 0; j < CO.n; j++) for (let i = 0; i < CO.n; i++) coarse[j * CO.n + i] = height(CO.x + (i / (CO.n - 1)) * CO.size, CO.z + (j / (CO.n - 1)) * CO.size);
    const rough = (x, z) => {
      const u = clamp(((x - CO.x) / CO.size) * (CO.n - 1), 0, CO.n - 1.001), v = clamp(((z - CO.z) / CO.size) * (CO.n - 1), 0, CO.n - 1.001);
      const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * CO.n + i;
      return (coarse[k] * (1 - a) + coarse[k + 1] * a) * (1 - b) + (coarse[k + CO.n] * (1 - a) + coarse[k + CO.n + 1] * a) * b;
    };
    const sunAt = (x, z, h) => {
      let s = 1;
      for (let t = 26; t < 1500; t *= 1.24) {
        s = Math.min(s, 0.5 + ((h + 3 + (t * L.y) / flat - rough(x + (L.x / flat) * t, z + (L.z / flat) * t)) * 6) / t);
        if (s <= 0) return 0;
      }
      return Math.min(1, s);
    };
    {
      const A = 230, R = LITE ? 180 : 215;
      const n = (A + 1) * (R + 1);
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), lit = new Float32Array(n), idx = [];
      const P = (i, j) => { const k = (clamp(j, 0, R) * (A + 1) + clamp(i, 0, A)) * 3; return [pos[k], pos[k + 1], pos[k + 2]]; };
      for (let j = 0; j <= R; j++) {
        const r = j / R < 0.62 ? 12 + 440 * Math.pow(j / R / 0.62, 1.35) : 452 * Math.pow(9500 / 452, (j / R - 0.62) / 0.38);
        for (let i = 0; i <= A; i++) {
          const a = lerp(-1.15, 1.15, i / A), k = j * (A + 1) + i;
          const x = Math.sin(a) * r, z = 34 - Math.cos(a) * r;
          pos.set([x, height(x, z), z], k * 3);
          if (j < R && i < A) idx.push(k, k + 1, k + A + 1, k + 1, k + A + 2, k + A + 1);
        }
      }
      for (let j = 0; j <= R; j++) for (let i = 0; i <= A; i++) {
        const a = P(i - 1, j), b = P(i + 1, j), c = P(i, j - 1), d = P(i, j + 1), k = j * (A + 1) + i;
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
        const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(...m) || 1;
        nor.set([m[0] / l, m[1] / l, m[2] / l], k * 3);
        lit[k] = sunAt(pos[k * 3], pos[k * 3 + 2], pos[k * 3 + 1]);
      }
      // and the crag itself: a stump of rock, buttressed and ledged
      const S = 200, H = 64, base = n;
      const cp = [], cn = [];
      const crag = (i, j) => {
        const t = j / H, a = (i / S) * 6.28318, ca = Math.cos(a), sa = Math.sin(a);
        const y = lerp(101.5, -14, t);
        const rib = ridged2(noise, a * 2.4 + 9, 3 + y * 0.004, 4) - 0.45;
        const rib2 = noise.noise3d(ca * 5, y * 0.05, sa * 5) * 0.6 + noise.noise3d(ca * 11, y * 0.11, sa * 11) * 0.4;
        const step = Math.sin(y * 0.24 + 3 * noise.noise(a * 1.3, 2)) * 1.5;
        const skirt = 44 * Math.pow(smoothstep(0.08, 1, t), 1.25);
        const r = 42 + skirt + (rib * 17 + rib2 * 5 + step) * smoothstep(0.015, 0.2, t);
        return [TOP[0] + ca * r * 1.12, y, TOP[2] + sa * r];
      };
      for (let j = 0; j <= H; j++) for (let i = 0; i <= S; i++) {
        cp.push(...crag(i % S, j));
        if (j < H && i < S) { const k = base + j * (S + 1) + i; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
      }
      const at = (i, j) => { const k = (clamp(j, 0, H) * (S + 1) + ((i + S) % S)) * 3; return [cp[k], cp[k + 1], cp[k + 2]]; };
      for (let j = 0; j <= H; j++) for (let i = 0; i <= S; i++) {
        const a = at(i - 1, j), b = at(i + 1, j), c = at(i, j - 1), d = at(i, j + 1);
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
        const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...m) || 1;
        cn.push(m[0] / l, m[1] / l, m[2] / l);
      }
      // its flat top
      const lid = base + cp.length / 3;
      cp.push(TOP[0], 100.4, TOP[2]);
      cn.push(0, 1, 0);
      for (let i = 0; i < S; i++) idx.push(lid, base + i + 1, base + i);
      var cragPoint = { at, cn, S, H };
      const all = new Float32Array(n * 3 + cp.length), alln = new Float32Array(all.length), alll = new Float32Array(all.length / 3).fill(1);
      all.set(pos); all.set(cp, n * 3);
      alln.set(nor); alln.set(cn, n * 3);
      alll.set(lit);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(all, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(alln, 3));
      g.setAttribute('aSun', new THREE.BufferAttribute(alll, 1));
      g.setIndex(idx);
      const mesh = new THREE.Mesh(g, landMaterial(atmo, lights, M));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ---------------------------------------------------------------------------------- the woods
    const wood = [];
    const leaf = [lin(M.wood[0]), lin(M.wood[1])];
    const add = (x, y, z, k, broad = 0.72) => {
      const autumn = M.leaves && rng.next() < broad;
      const c = autumn ? lin(rng.pick(M.leaves), rng.range(0.7, 1.1)) : mix3(leaf[0], leaf[1], rng.next()).map((v) => v * rng.range(0.8, 1.25));
      wood.push({ p: [x, y - 0.6, z, autumn ? k * 0.6 : k], c: [...c, (autumn ? 1 : 0) + rng.next() * 0.98], s: 0.25 + 0.75 * sunAt(x, z, y + 8) });
    };
    const want = LITE ? 4500 : 8500;
    for (let tries = 0; tries < 60000 && wood.length < want; tries++) {
      const a = rng.range(-0.95, 0.95), r = 95 + 1750 * Math.pow(rng.next(), 1.55);
      const x = Math.sin(a) * r, z = 30 - Math.cos(a) * r;
      if (Math.abs(x - riverX(z)) < 20 || cragAt(x, z) > 4) continue;
      const y = height(x, z);
      const e = 5;
      const steep = Math.hypot(height(x + e, z) - y, height(x, z + e) - y) / e;
      if (steep > 1.5 || y > 420 || noise.noise(x / 90, z / 90 + 7) < -0.45) continue;
      if (x > -104 && x < -60 && z > -262 && z < -226 && y > 80) continue; // the road's end
      add(x, y, z, rng.range(11, 21));
    }
    // small firs clinging to the ledges of the crag
    for (let tries = 0; tries < 5000; tries++) {
      const i = Math.floor(rng.next() * cragPoint.S), j = 3 + Math.floor(Math.pow(rng.next(), 0.7) * (cragPoint.H - 4));
      const ny = cragPoint.cn[(j * (cragPoint.S + 1) + i) * 3 + 1];
      if (ny < 0.42 - 0.12 * (j / cragPoint.H) || rng.next() < 0.55) continue;
      const p = cragPoint.at(i, j);
      add(p[0], p[1], p[2], rng.range(5, 9) + 7 * (j / cragPoint.H), 0.3);
    }
    // and a few in the castle's gardens
    for (const [x, z, k] of [[-31, 12, 8], [-27, 16, 9.5], [36, 13, 9], [31, 19, 7.5], [-34, 5, 7], [6, 27, 6.5], [11, 27.5, 7.5], [-5, 27, 6]]) add(TOP[0] + x, TOP[1], TOP[2] + z, k, 0.5);
    scene.add(treeCards(atmo, lights, wood));

    // tall firs close by, framing the view
    const light = { sunDir: L, sun: lin(M.sun, M.sunK * 0.62), sky: lin(M.sky, M.skyK), ground: lin(M.bounce, M.bounceK * 0.6) };
    const fir = [0, 1].map(() => firTree({ rng, light, bark: lin('#3e3026'), dark: lin(M.wood[0], 0.8), leaf: lin(M.wood[1], 0.95), whorls: 34, perWhorl: 9, width: 0.17, trunk: 0.011, droop: 0.42, base: 0.06 }));
    const firMat = foliageMaterial(atmo, { shape: 'spray', teeth: 13, glow: lin(M.sun, 0.8), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.006, speed: 0.6, key: 'castle-fir' }) });
    const close = [[-30, -38, 26], [-37, -47, 33], [-25, -52, 22], [-46, -42, 30], [-33, -64, 27], [-20, -70, 17], [-44, -66, 30], [28, -36, 21], [36, -44, 30], [26, -56, 20], [44, -54, 33], [34, -66, 25], [18, -74, 15], [48, -40, 34], [-54, -58, 34], [-7, -78, 13], [6, -80, 12]];
    fir.forEach((g, q) => scene.add(plant(g, firMat, close.filter((_, i) => i % 2 === q).map(([x, z, k]) => ({ x, z, k: k * 1.32, yaw: rng.range(-0.3, 0.3), tint: rng.range(0.85, 1.1), w: rng.range(1, 1.2) })), height, { rng, tilt: 0.02 })));

    // ---------------------------------------------------------------- mist, falling water, birds
    scene.add(mistSheets(atmo, M, (x, z) => Math.max(rough(x, z), cragAt(x, z)), CO));
    scene.add(wisps(atmo, M, rng));
    scene.add(cascade(atmo, lights, height));
    scene.add(createBirds(atmo, { rng, count: 26, center: [TOP[0] + 2, TOP[2] + 6], radius: [24, 62], height: [136, 190], span: [1.7, 2.6], speed: [7, 11], color: lin(M.moon ? '#141c30' : '#1c2028', 0.7), beat: 0.7 }));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.god ? { strength: M.god, threshold: 3.0, tint: M.sun } : null, vignette: 0.38, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        pos.set(Math.sin(t * 0.03) * 24 + lerp(-6, 4, tall), 131 + Math.sin(t * 0.021 + 1) * 5, 6 + Math.sin(t * 0.017) * 6 + tall * 22);
        target.set(lerp(-6, 17, tall) + Math.sin(t * 0.023 + 2) * 5, lerp(129, 131, tall), TOP[2]);
      },
    };
  },
};

// The castle, drawn about its own origin on the crag, gate to the west (-x), front to the south (+z).
// Kinds: 1 stone, 2 slate, 3 window, 4 plain, 5 gold.
function castle(rng, M, mark, flags) {
  const b = builder();
  const stone = lin(M.stone), pale = lin(M.stone, 1.16), dark = lin(M.stone, 0.74), slate = lin(M.roof), copper = lin('#5c9084', 0.9), gold = [1.0, 0.62, 0.2], wood = lin('#4a3426'), pane = lin('#141a24');
  const glow = () => (rng.next() < 0.7 ? M.lamps : 0);
  const facing = (x, z, r, a) => b.at(x + Math.cos(a) * r, 0, z - Math.sin(a) * r, a + Math.PI / 2);
  // a pointed window with a pale surround, on whatever surface b.at() has been set to face
  const lancet = (u, y, w, h, o = 0.05) => {
    const e = glow();
    b.box(u, y + h * 0.45, o * 0.5, w * 1.7, h * 1.12, o, pale, 4);
    b.quad([u - w / 2, y, o + 0.04], [u + w / 2, y, o + 0.04], [u + w / 2, y + h * 0.7, o + 0.04], [u - w / 2, y + h * 0.7, o + 0.04], pane, 3, e);
    b.quad([u - w / 2, y + h * 0.7, o + 0.04], [u + w / 2, y + h * 0.7, o + 0.04], [u, y + h, o + 0.04], [u, y + h, o + 0.04], pane, 3, e);
  };
  const merlons = (x, z, r, y, n, w = 1.1, h = 1.5) => {
    for (let i = 0; i < n; i++) { facing(x, z, r, (i / n) * 6.28318); b.box(0, y + h / 2, 0, w, h, 0.7, stone, 1); }
    b.home();
  };
  const spire = (x, y, z, r, h, col = slate, flag = 0) => {
    // slate roofs flare a little at the eaves
    b.at(x, y, z).lathe(0, 0, 0, [[r * 1.02, -0.3], [r * 1.36, -0.2], [r * 1.02, h * 0.1], [r * 0.62, h * 0.38], [r * 0.27, h * 0.72], [0.05, h]], 18, col, 2);
    b.lathe(0, h - 0.3, 0, [[0.1, 0], [0.42, 0.45], [0.1, 0.95], [0.06, 2.6]], 6, gold, 5);
    b.home();
    mark(x, z, r * 1.3, (dx, dz) => { const q = Math.hypot(dx, dz) / (r * 1.3); return q > 1 ? -99 : y + h * Math.pow(1 - q, 1.25); });
    if (flag) flags.push([x, y + h + 2.2, z, flag]);
  };
  // a round tower: battered foot, string courses, a corbelled head, then either a spire or battlements
  const tower = (x, z, y0, r, h, o = {}) => {
    const { roof = 0, col = slate, head = 1.2, flag = 0, rows = Math.max(1, Math.floor(h / 9)), foot = 9 } = o;
    const top = y0 + h;
    const H = o.headH ?? 4.6;
    b.at(x, 0, z).lathe(0, 0, 0, [[r * 1.22, y0 - foot], [r * 1.05, y0 + 1.5], [r, y0 + 4], [r * 0.97, top - H - 1.6], [r * 0.97 + head, top - H], [r * 0.97 + head, top]], 20, stone, 1);
    for (const y of [y0 + h * 0.36, y0 + h * 0.68]) if (h > 20) b.lathe(0, y, 0, [[r * 0.98, 0], [r + 0.35, 0.15], [r + 0.35, 0.6], [r * 0.98, 0.75]], 20, pale, 4);
    b.lathe(0, top - H - 0.1, 0, [[r * 0.97 + head, 0], [r * 0.97 + head + 0.3, 0.1], [r * 0.97 + head + 0.3, 0.55], [r * 0.97 + head, 0.65]], 20, pale, 4);
    b.home();
    mark(x, z, r + head, (dx, dz) => (Math.hypot(dx, dz) < r + head ? top : -99));
    const R = r * 0.97 + head;
    if (roof) spire(x, top, z, R, roof, col, flag);
    else {
      b.at(x, top - 0.6, z).lathe(0, 0, 0, [[R, 0], [0.01, 0.02]], 16, dark, 4);
      merlons(x, z, R - 0.35, top, Math.round(R * 2.6));
      if (flag) flags.push([x, top + 4.5, z, flag]);
    }
    // windows on the sides that can be seen
    const n = Math.max(3, Math.round(r * 1.1));
    for (let j = 0; j < rows; j++) for (let i = 0; i < n; i++) {
      if (rng.next() < 0.4) continue;
      facing(x, z, r * 0.985, -0.35 - ((i + (j % 2) * 0.5) / n) * 2.5 + 0.0);
      lancet(0, y0 + 5 + (j + 0.4) * ((h - H - 7) / rows), 0.75, 2.3);
    }
    const g = Math.round(R * 1.7);
    for (let i = 0; i < g; i++) { facing(x, z, R, -0.1 - (i / g) * 3.0); lancet(0, top - H + 1.2, 0.72, 2.2); }
    b.home();
  };
  const gable = (x, y, z, w, d, h, ry = 0, col = slate) => {
    const X = w / 2 + 0.6, Z = d / 2 + 0.7;
    b.at(x, y, z, ry);
    b.quad([-X, -0.4, Z], [X, -0.4, Z], [X, h, 0], [-X, h, 0], col, 2);
    b.quad([X, -0.4, -Z], [-X, -0.4, -Z], [-X, h, 0], [X, h, 0], col, 2);
    for (const s of [-1, 1]) b.quad([(s * w) / 2, 0, (s * d) / 2], [(s * w) / 2, 0, (-s * d) / 2], [(s * w) / 2, h - 0.4, 0], [(s * w) / 2, h - 0.4, 0], stone, 1);
    b.box(0, h, 0, w + 1.2, 0.35, 0.35, gold, 5);
    b.home();
    const c = Math.cos(ry), s = Math.sin(ry);
    mark(x, z, Math.hypot(w, d) / 2 + 1, (dx, dz) => { const u = dx * c - dz * s, v = dx * s + dz * c; return Math.abs(u) > w / 2 || Math.abs(v) > d / 2 ? -99 : y + h * (1 - Math.abs(v) / (d / 2)); });
  };
  const block = (x, z, w, d, y0, y1, col = stone, ry = 0) => {
    b.at(x, 0, z, ry).box(0, (y0 + y1) / 2, 0, w, y1 - y0, d, col, 1);
    b.home();
    const c = Math.cos(ry), s = Math.sin(ry);
    mark(x, z, Math.hypot(w, d) / 2, (dx, dz) => (Math.abs(dx * c - dz * s) > w / 2 || Math.abs(dx * s + dz * c) > d / 2 ? -99 : y1));
  };
  // a curtain wall with its battlements
  const wall = (x0, z0, x1, z1, y0, y1) => {
    const l = Math.hypot(x1 - x0, z1 - z0), ry = Math.atan2(-(z1 - z0), x1 - x0);
    block((x0 + x1) / 2, (z0 + z1) / 2, l, 2.4, y0, y1, stone, ry);
    b.at((x0 + x1) / 2, 0, (z0 + z1) / 2, ry);
    const n = Math.floor(l / 2.3);
    for (const s of [-1, 1]) {
      b.box(0, y1 - 0.7, s * 1.35, l, 0.5, 0.5, pale, 4);
      for (let i = 0; i < n; i++) b.box(-l / 2 + ((i + 0.5) * l) / n, y1 + 0.7, s * 1.1, 1.25, 1.4, 0.55, stone, 1);
    }
    for (let i = 0; i < n / 3; i++) if (rng.next() < 0.6) lancet(-l / 2 + (i + 0.5) * 6.9, y1 - 5.4, 0.5, 1.9, 1.26);
    b.home();
  };

  // outer ward: walls round the rim of the crag
  const ring = [[-39, 6], [-29, 23], [-9, 32], [14, 32.5], [33, 22], [43, 4], [36, -18], [12, -31], [-16, -30], [-37, -14]];
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; if (i !== 9) wall(p[0], p[1], q[0], q[1], -9, i < 5 ? 9 : 11); });
  tower(-29, 23, 0, 3.7, 17, { roof: 11, rows: 1 });
  tower(-9, 32, 0, 3.1, 13.5, { rows: 1 });
  tower(14, 32.5, 0, 3.9, 18, { roof: 12.5, rows: 1, flag: 1 });
  tower(33, 22, 0, 3.3, 14.5, { rows: 1 });
  tower(43, 4, 0, 3.8, 21, { roof: 13, rows: 1 });
  tower(36, -18, 0, 3.4, 23, { roof: 11 });
  tower(-37, -14, 0, 3.6, 22, { roof: 12 });

  // the gatehouse, looking out along the bridge
  block(-39.5, -3.5, 9, 13, -9, 17);
  tower(-43, 3.2, 0, 3.2, 21, { roof: 11, flag: 1, rows: 1 });
  tower(-43, -10.2, 0, 3.2, 21, { roof: 11, rows: 1 });
  gable(-39.5, 17, -3.5, 9, 12, 6.5, 0);
  b.at(-44.1, 0, -3.5, -Math.PI / 2);
  b.box(0, 3.6, 0, 5.4, 7.2, 0.3, pale, 4);
  b.box(0, 3.2, 0.14, 4.2, 6.4, 0.3, pane, 3, M.lamps * 0.9);
  b.home();

  // inner ward: a raised court on tall arches, then hall, chapel, keep and the great tower
  block(6, -3, 52, 34, -4, 13.5, dark);
  b.at(6, 0, 14.05);
  for (let i = 0; i < 9; i++) { const u = -22.5 + i * 5.6; b.box(u + 2.8, 5, 0.5, 1.3, 17, 1.4, stone, 1); lancet(u, 3, 2.6, 8.2, 0.1); }
  b.box(0, 13.6, 0.4, 53, 0.8, 1.6, pale, 4);
  for (let i = 0; i < 26; i++) b.box(-25.5 + i * 2.04, 14.6, 0.6, 0.5, 1.4, 0.5, pale, 4);
  b.box(0, 15.4, 0.6, 52, 0.3, 0.8, pale, 4);
  b.home();
  // great hall
  block(-7.5, 1.5, 25, 13, 12, 28);
  gable(-7.5, 28, 1.5, 25, 13, 12.5);
  b.at(-7.5, 0, 8.05);
  for (let i = 0; i < 5; i++) { lancet(-9.6 + i * 4.8, 15.5, 2.0, 9.6, 0.12); b.box(-12 + i * 4.8, 20.5, 0.7, 1.0, 17, 1.6, pale, 1); }
  b.box(12, 20.5, 0.7, 1.0, 17, 1.6, pale, 1);
  b.home();
  for (let i = 0; i < 6; i++) spire(-19.5 + i * 4.8, 29, 8.8, 0.62, 4.6, pale);
  // a little turret stair on the hall's corner
  tower(-20.5, 6.5, 12, 2.1, 27, { roof: 11, head: 0.7, headH: 3.6, rows: 3, foot: 2, col: copper, flag: 1 });
  // keep
  block(15, -8, 17, 17, 12, 50);
  b.at(15, 0, 0.55);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 3; i++) if (rng.next() < 0.85) lancet(-5 + i * 5, 17 + j * 7.8, 1.25, 3.6, 0.1);
  for (const y of [31, 47.4]) b.box(0, y, 0.15, 17.4, 0.6, 0.6, pale, 4);
  b.home();
  b.at(6.45, 0, -8, -Math.PI / 2);
  for (let j = 0; j < 2; j++) for (let i = 0; i < 3; i++) lancet(-5 + i * 5, 33 + j * 7.4, 1.2, 3.4, 0.1);
  b.home();
  for (const [x, z] of [[6.5, 0.5], [23.5, 0.5], [6.5, -16.5], [23.5, -16.5]]) {
    // bartizans: turrets corbelled out from the keep's corners
    b.at(x, 0, z).lathe(0, 0, 0, [[0.2, 39], [2.1, 43.5], [2.1, 53]], 14, stone, 1);
    b.lathe(0, 43.4, 0, [[2.1, 0], [2.4, 0.1], [2.4, 0.5], [2.1, 0.6]], 14, pale, 4);
    b.home();
    mark(x, z, 2.2, (dx, dz) => (Math.hypot(dx, dz) < 2.1 ? 53 : -99));
    for (const a of [-0.9, -1.6, -2.3]) { facing(x, z, 2.08, a); lancet(0, 48.2, 0.6, 2.2); }
    b.home();
    spire(x, 53, z, 2.2, 8.6);
  }
  gable(15, 50, -8, 17, 15, 13);
  for (const s of [-4, 4]) { block(15 + s, -1.4, 2.6, 3, 50, 55.4); gable(15 + s, 55.4, -1.4, 3, 2.6, 2.6, Math.PI / 2); b.at(15 + s, 0, 0.12); lancet(0, 51.4, 1.1, 2.8); b.home(); }
  // the great tower
  tower(28.5, 1.5, 12, 6.0, 46, { head: 1.7, headH: 6, rows: 4 });
  tower(28.5, 1.5, 57, 4.1, 13, { roof: 20, head: 0.9, headH: 4.4, rows: 1, foot: 0, flag: 2 });
  for (const a of [-0.5, -2.4]) {
    const x = 28.5 + Math.cos(a) * 6.4, z = 1.5 - Math.sin(a) * 6.4;
    b.at(x, 0, z).lathe(0, 0, 0, [[0.2, 34], [1.8, 38], [1.8, 47]], 12, stone, 1);
    b.home();
    facing(x, z, 1.8, a - 0.3); lancet(0, 42, 0.6, 2.2);
    facing(x, z, 1.8, a + 0.5); lancet(0, 42, 0.6, 2.2);
    b.home();
    spire(x, 47, z, 1.95, 8, copper);
  }
  // slim towers behind
  tower(-1, -15.5, 12, 4.0, 45, { roof: 17, rows: 4, flag: 1 });
  tower(-22, -11, 0, 4.4, 41, { roof: 15, rows: 3 });
  tower(30, -15, 8, 3.3, 36, { roof: 14, rows: 3, col: copper });
  tower(6.5, -19, 12, 2.5, 60, { roof: 15, head: 0.8, headH: 4, rows: 4, flag: 1 });
  // the covered bridge high between two towers
  b.at(2.6, 0, -9.6, 0.42);
  b.home();
  // chapel in the outer ward
  block(24, 17.5, 14, 7, -2, 12.5, pale);
  gable(24, 12.5, 17.5, 14, 7, 8, 0, copper);
  b.at(24, 0, 21.05);
  for (let i = 0; i < 4; i++) lancet(-5 + i * 3.35, 4.2, 1.2, 6.2, 0.1);
  b.home();
  tower(16.2, 18.5, 0, 1.7, 21, { roof: 10, head: 0.5, headH: 3, rows: 1, foot: 2, col: copper });
  // lodgings against the west wall
  block(-24, 10, 11, 7, -2, 10.5, pale, 0.5);
  gable(-24, 10.5, 10, 11, 7, 6, 0.5);

  // ------------------------------------------------------------- the bridge, striding off westward
  const RY = 0.27; // it comes towards us a little as it goes
  const len = 74, spans = 5, W = 7, deck = -0.2;
  const O = [-44, -3.5];
  b.at(O[0], 0, O[1], Math.PI + RY);
  for (let k = 0; k < spans; k++) {
    const u0 = (k * len) / spans, u1 = ((k + 1) * len) / spans, mid = (u0 + u1) / 2, half = (u1 - u0) / 2 - 1.9;
    const spring = -17, rise = 11.5, N = 12;
    const arch = (u) => { const q = clamp(Math.abs(u) / half, 0, 1); return spring + rise * Math.pow(Math.max(1 - Math.pow(q, 1.75), 0), 0.62); };
    for (let i = 0; i < N; i++) {
      const a = -half + (2 * half * i) / N, c = -half + (2 * half * (i + 1)) / N;
      const [ya, yc] = [arch(a), arch(c)];
      for (const s of [1, -1]) {
        const z = (s * W) / 2;
        const q = [[mid + a, ya, z], [mid + c, yc, z], [mid + c, deck, z], [mid + a, deck, z]];
        b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), stone, 1);
        const t = 0.85; // voussoirs: a pale rim round each arch
        const r = [[mid + a, ya, z + s * 0.12], [mid + c, yc, z + s * 0.12], [mid + c, yc + t, z + s * 0.12], [mid + a, ya + t, z + s * 0.12]];
        b.quad(...(s > 0 ? r : [r[1], r[0], r[3], r[2]]), pale, 4);
      }
      b.quad([mid + a, ya, -W / 2], [mid + c, yc, -W / 2], [mid + c, yc, W / 2], [mid + a, ya, W / 2], dark, 1);
    }
    // piers go down into the mist, with cutwaters and set-offs
    if (k > 0) {
      for (const [y0, y1, w] of [[-95, -52, 6.2], [-52, spring, 4.6], [spring, deck, 3.8]]) b.box(u0, (y0 + y1) / 2, 0, w, y1 - y0, W + (w - 3.8) * 1.1, stone, 1);
      b.box(u0, spring, 0, 5.2, 0.8, W + 1.2, pale, 4);
      b.box(u0, -52, 0, 7, 0.9, W + 3.4, pale, 4);
    }
  }
  b.box(len / 2, deck - 0.4, 0, len, 0.7, W + 1.1, pale, 4);
  for (const s of [-1, 1]) {
    b.box(len / 2, deck + 0.6, (s * (W + 0.3)) / 2, len, 1.3, 0.6, stone, 1);
    for (let k = 0; k <= spans; k++) {
      const u = (k * len) / spans;
      b.box(u, deck + 1.4, (s * (W + 0.4)) / 2, 1.3, 3, 1.3, pale, 1);
      b.box(u, deck + 3.4, (s * (W + 0.4)) / 2, 0.75, 1.1, 0.75, pane, 3, M.lamps);
      b.lathe(u, deck + 3.9, (s * (W + 0.4)) / 2, [[0.8, 0], [0.02, 1.1]], 4, slate, 2);
    }
  }
  // the far gate, a small tower on the shoulder
  b.box(len + 3, 1, 0, 8, 26, 11, stone, 1);
  b.box(len + 3, 14.2, 0, 8.8, 0.6, 11.8, pale, 4);
  b.box(len - 1.1, 3.2, 0, 0.3, 6.4, 4.4, pane, 3, M.lamps * 0.8);
  b.home();
  const far = [O[0] - Math.cos(RY) * (len + 3), O[1] + Math.sin(RY) * (len + 3)];
  spire(far[0], 14.4, far[1], 5.0, 11);
  flags.push([far[0], 27.6, far[1], 1]);
  b.at(far[0], 0, far[1], RY);
  for (const u of [-2, 2]) lancet(u, 5, 0.8, 3, 5.6);
  return b.geometry();
}

function stoneMaterial(atmo, lights, M) {
  return new THREE.ShaderMaterial({
    name: 'CastleStone',
    uniforms: { ...atmo.uniforms, ...lights, uLamp: { value: new THREE.Color(...lin('#ffb45a', 3.6)) } },
    vertexShader: /* glsl */ `
      attribute vec3 color; attribute vec2 aInfo;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vCol = color; vInfo = aInfo; vN = normal; vO = position;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform vec3 uLamp;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0));
        vec3 alb = vCol;
        float px = max(length(fwidth(vO)), 1e-4);
        vec3 e = vec3(N.z, 0.0, -N.x);
        e /= max(length(e), 1e-3);
        float u = dot(vO, e);
        if (vInfo.x < 1.5) {
          // courses of ashlar, each block its own shade, stained by rain from above
          float row = floor(vO.y / 0.85);
          vec2 q = vec2(u / 1.7 + 0.5 * mod(row, 2.0), vO.y / 0.85);
          vec2 f = abs(fract(q) - 0.5);
          float near = 1.0 - smoothstep(0.25, 0.8, px);
          alb *= mix(1.0, 0.82 + 0.34 * dsHash12(floor(q)), near);
          alb *= 1.0 - 0.3 * near * smoothstep(0.4, 0.5, max(f.x * 1.02, f.y));
          float stain = dsNoise(vec2(u * 0.55 + vO.z * 0.1, vO.y * 0.07)) * 0.6 + dsNoise(vec2(u * 1.9, vO.y * 0.16)) * 0.4;
          alb *= 0.66 + 0.6 * stain;
          alb = mix(alb, vec3(0.13, 0.17, 0.09), 0.5 * smoothstep(0.5, 0.75, dsNoise3(vO * 0.22) + 0.25 * (1.0 - smoothstep(-20.0, 4.0, vO.y))));
        } else if (vInfo.x < 2.5) {
          float row = vO.y * 1.5;
          float n = dsHash12(vec2(floor(row), floor(u * 1.6 + 0.5 * mod(floor(row), 2.0))));
          alb *= (0.72 + 0.5 * n) * (0.8 + 0.4 * dsNoise(vec2(u, vO.y) * 0.4));
          alb *= 1.0 - 0.28 * (1.0 - smoothstep(0.0, 0.25, fract(row))) * (1.0 - smoothstep(0.2, 0.5, px));
        }
        float sun = castleSun(vW + N * 0.5);
        float open = castleOpen(vW, N);
        float d = max(dot(N, uSunDir), 0.0);
        vec3 V = normalize(vW - cameraPosition);
        vec3 col = alb * (uSunLight * d * sun + uSkyLight * (0.62 + 0.38 * N.y) * (0.25 + 0.75 * open) + uBounce * (1.0 - 0.6 * N.y));
        if (vInfo.x > 1.5 && vInfo.x < 2.5) col += uSunLight * 0.05 * sun * pow(max(dot(reflect(V, N), uSunDir), 0.0), 14.0) + atmoBase(reflect(V, N)) * 0.05;
        if (vInfo.x > 4.5) col += vCol * (uSunLight * sun * pow(max(dot(reflect(V, N), uSunDir), 0.0), 8.0) + uSkyLight * 0.4);
        if (vInfo.x > 2.5 && vInfo.x < 3.5) {
          col += atmoBase(reflect(V, N)) * 0.16;
          float bars = 1.0 - 0.45 * smoothstep(0.38, 0.46, abs(fract(vO.y * 1.1) - 0.5)) * (1.0 - smoothstep(0.1, 0.4, px));
          col = mix(col, uLamp * bars * (0.55 + 0.7 * dsHash12(floor(vO.xy * 0.4))), clamp(vInfo.y, 0.0, 1.0));
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

function landMaterial(atmo, lights, M) {
  return new THREE.ShaderMaterial({
    name: 'CastleLand',
    uniforms: { ...atmo.uniforms, ...lights, uWoodA: { value: new THREE.Color(...lin(M.wood[0])) }, uWoodB: { value: new THREE.Color(...(M.leaves ? mix3(lin(M.leaves[1]), lin(M.wood[1]), 0.45) : lin(M.wood[1]))) } },
    vertexShader: /* glsl */ `
      attribute float aSun;
      varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSun;
      void main() { vW = position; vN = normal; vSun = aSun; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + RIVER_GLSL + /* glsl */ `
      uniform vec3 uWoodA; uniform vec3 uWoodB;
      varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSun;
      float rockH(vec3 p) {
        vec3 w = p + 5.0 * dsNoise3(p * 0.05);
        return dsNoise3(w * vec3(0.16, 0.07, 0.16)) * 0.5 + dsNoise3(w * vec3(0.42, 0.22, 0.42)) * 0.3 + dsNoise3(w * vec3(1.1, 0.7, 1.1)) * 0.2;
      }
      float bumpH(vec3 p) { return dsNoise3(p * vec3(0.15, 0.05, 0.15)) * 1.5 + dsNoise3(p * vec3(0.5, 0.42, 0.5)) * 0.75 + dsNoise3(p * vec3(1.3, 1.5, 1.3)) * 0.28; }
      void main() {
        vec3 N = normalize(vN);
        float dist = length(vView);
        float px = max(length(fwidth(vW)), 1e-4);
        float fine = 1.0 - smoothstep(1.2, 6.0, px);
        float h = rockH(vW);
        // relief from the slope of the noise
        vec3 B = N;
        if (fine > 0.01) {
          vec3 T = vec3(N.z, 0.0, -N.x);
          T /= max(length(T), 1e-3);
          vec3 U = cross(N, T);
          float e = max(0.7, px);
          float h0 = bumpH(vW);
          B -= (T * (bumpH(vW + T * e) - h0) + U * (bumpH(vW + U * e) - h0)) / e * 2.6 * fine;
        }
        B /= max(length(B), 1e-3);
        float steep = 1.0 - smoothstep(0.52, 0.74, N.y + (h - 0.5) * 0.3);
        float beds = dsNoise(vec2(vW.y * 0.33 + 4.0 * dsNoise3(vW * 0.03), 2.0));
        vec3 rock = mix(vec3(0.15, 0.135, 0.13), vec3(0.44, 0.39, 0.34), smoothstep(0.25, 0.75, h)) * (0.68 + 0.6 * beds);
        // clefts: the dark valleys of a folded noise, running down the face
        vec3 cw = vW + 6.0 * (dsNoise3(vW * 0.07) - 0.5);
        float cleft = abs(dsNoise3(cw * vec3(0.13, 0.03, 0.13) + 3.0) - 0.5) * 2.0;
        cleft = min(cleft, abs(dsNoise3(cw * vec3(0.34, 0.09, 0.34) + 8.0) - 0.5) * 3.2);
        rock *= mix(1.0, 0.62 + 0.46 * smoothstep(0.02, 0.3, cleft), fine);
        rock = mix(rock, vec3(0.16, 0.2, 0.09), 0.55 * smoothstep(0.35, 0.62, N.y) * smoothstep(0.4, 0.6, h));
        float tuft = dsNoise(vW.xz * 0.13) * 0.55 + dsNoise(vW.xz * 0.6) * 0.45;
        vec3 wood = mix(uWoodA, uWoodB, tuft * 0.8) * (0.4 + 0.8 * tuft);
        vec3 alb = mix(wood, rock, steep);
        float snow = smoothstep(560.0, 760.0, vW.y + 160.0 * (dsNoise(vW.xz * 0.006) - 0.5)) * smoothstep(0.4, 0.65, N.y);
        alb = mix(alb, vec3(0.8, 0.84, 0.9), snow);
        float sun = vSun;
        vec3 rel = vW - vec3(${TOP.map((v) => v.toFixed(1)).join(', ')});
        float open = 1.0;
        if (length(rel.xz) < 150.0) { sun *= castleSun(vW + N * 0.8); open = 0.45 + 0.55 * castleOpen(vW, N); }
        float d = max(dot(B, uSunDir), 0.0);
        vec3 col = alb * (uSunLight * d * sun + uSkyLight * (0.55 + 0.45 * B.y) * open + uBounce * (1.0 - 0.6 * B.y) * 0.8);
        // the river, seen through gaps in the mist
        float bank = abs(vW.x - riverX(vW.z)) + 5.0 * (dsNoise(vW.xz * 0.05) - 0.5);
        float water = (1.0 - smoothstep(11.0, 13.0 + px, bank)) * step(vW.z, -120.0) * step(vW.y, 24.0);
        if (water > 0.0) {
          vec3 V = normalize(vW - cameraPosition);
          vec3 W = vec3((dsNoise(vW.xz * 0.35 + vec2(0.0, uTime * 0.5)) - 0.5) * 0.12, 1.0, (dsNoise(vW.xz * 0.35 + vec2(7.0, uTime * 0.4)) - 0.5) * 0.12);
          vec3 R = reflect(V, normalize(W));
          vec3 wc = atmoBase(normalize(vec3(R.x, abs(R.y) + 0.02, R.z))) * 0.8 + uSunLight * 0.25 * pow(max(dot(R, uSunDir), 0.0), 60.0);
          col = mix(col, wc, water);
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// Thousands of trees too far off to need more than one card each, turned to face us and shaded as if round.
function treeCards(atmo, lights, list) {
  const n = list.length;
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const P = new Float32Array(n * 4), C = new Float32Array(n * 4), S = new Float32Array(n);
  list.forEach((o, i) => { P.set(o.p, i * 4); C.set(o.c, i * 4); S[i] = o.s; });
  g.setAttribute('aP', new THREE.InstancedBufferAttribute(P, 4));
  g.setAttribute('aC', new THREE.InstancedBufferAttribute(C, 4));
  g.setAttribute('aS', new THREE.InstancedBufferAttribute(S, 1));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'TreeCards',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: /* glsl */ `
      attribute vec4 aP; attribute vec4 aC; attribute float aS;
      varying vec2 vQ; varying vec4 vC; varying float vS; varying vec3 vRight; varying vec3 vBack; varying vec3 vView;
      void main() {
        vec3 back = vec3(cameraPosition.x - aP.x, 0.0, cameraPosition.z - aP.z);
        back /= max(length(back), 1e-3);
        vec3 right = vec3(back.z, 0.0, -back.x);
        float w = aC.a < 1.0 ? 0.24 : 0.5;
        vec3 p = aP.xyz + (right * position.x * w + vec3(0.0, position.y, 0.0)) * aP.w;
        vQ = position.xy; vC = aC; vS = aS; vRight = right; vBack = back;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uSunLight; uniform vec3 uSkyLight; uniform vec3 uBounce;
      varying vec2 vQ; varying vec4 vC; varying float vS; varying vec3 vRight; varying vec3 vBack; varying vec3 vView;
      void main() {
        float seed = fract(vC.a);
        float s, tone, nx, ny;
        float px = max(fwidth(vQ.y), 1e-4);
        if (vC.a < 1.0) {
          float tiers = 6.0 + 4.0 * seed;
          float y = vQ.y + 0.05 * (dsNoise(vec2(vQ.x * 5.0 + seed * 40.0, vQ.y * 9.0)) - 0.5) + abs(vQ.x) * 0.07;
          float f = fract(y * tiers);
          float w = (1.0 - vQ.y) * (0.74 + 0.5 * (1.0 - f)) * 0.92;
          s = min(w - abs(vQ.x), vQ.y * 3.0 - 0.06);
          tone = mix(0.55, 1.15, 1.0 - f) * (0.7 + 0.45 * vQ.y);
          nx = clamp(vQ.x / max(w, 0.05), -0.96, 0.96);
          ny = 0.45;
        } else {
          vec2 q = vec2(vQ.x, (vQ.y - 0.55) * 2.1);
          float n = dsNoise(vQ * vec2(5.0, 7.0) + seed * 50.0) * 0.6 + dsNoise(vQ * vec2(11.0, 15.0) + seed * 90.0) * 0.4;
          s = 0.84 + (n - 0.5) * 0.8 - length(q);
          tone = 0.3 + 1.15 * n + 0.25 * q.y;
          nx = clamp(q.x, -0.96, 0.96);
          ny = clamp(q.y, -0.5, 1.0);
        }
        float cover = clamp(s / (px * 1.6) + 0.5, 0.0, 1.0);
        if (cover < 0.1) discard;
        vec3 N = vRight * nx + vBack * sqrt(max(1.0 - nx * nx, 0.0)) * 0.7 + vec3(0.0, ny, 0.0);
        N /= max(length(N), 1e-3);
        float d = max(dot(N, uSunDir), 0.0) * 0.85 + 0.1;
        vec3 col = vC.rgb * tone * (uSunLight * d * vS + uSkyLight * (0.6 + 0.4 * N.y) + uBounce * 0.3);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), cover);
      }`,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

function banners(atmo, lights, flags, M) {
  const N = 9;
  const pos = [], at = [];
  const cols = [lin('#c8302c', M.lamps > 0.5 ? 0.55 : 1), lin('#e0b03c', M.lamps > 0.5 ? 0.55 : 1)];
  const col = [];
  flags.forEach(([x, y, z, size], k) => {
    const L = 5.2 * (size > 1 ? 1.7 : 1), H = 1.9 * (size > 1 ? 1.6 : 1);
    const v = (i, e) => { pos.push((i / N) * L, e * H * (1 - 0.45 * (i / N)), i / N); at.push(TOP[0] + x, TOP[1] + y - H * 0.5, TOP[2] + z, k * 1.7); col.push(...(e === 0.5 ? cols[1] : cols[0])); };
    for (let i = 0; i < N; i++) for (const [e0, e1] of [[-0.5, 0.0], [0.0, 0.5]]) { v(i, e0); v(i + 1, e0); v(i + 1, e1); v(i, e0); v(i + 1, e1); v(i, e1); }
    // the staff
    const w = 0.09;
    const p = (dx, dy) => { pos.push(dx, dy, -1); at.push(TOP[0] + x, TOP[1] + y, TOP[2] + z, k); col.push(0.3, 0.22, 0.12); };
    p(-w, -3.2); p(w, -3.2); p(w, 0.5); p(-w, -3.2); p(w, 0.5); p(-w, 0.5);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aAt', new THREE.Float32BufferAttribute(at, 4));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Banners',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: /* glsl */ `
      attribute vec4 aAt; attribute vec3 color;
      uniform float uTime;
      varying vec3 vC; varying float vL; varying vec3 vView;
      void main() {
        vec3 p = aAt.xyz;
        vC = color; vL = 1.0;
        if (position.z >= 0.0) {
          float s = position.z;
          float w = s * 5.5 - uTime * 4.2 + aAt.w;
          p += vec3(position.x * 0.94, position.y + sin(w * 0.7) * 0.25 * s - s * s * 0.7, sin(w) * 0.75 * s + position.x * 0.22);
          vL = 0.85 + 0.35 * cos(w) * s;
        } else p += vec3(position.xy, 0.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + `uniform vec3 uSunLight; uniform vec3 uSkyLight; varying vec3 vC; varying float vL; varying vec3 vView;
      void main() { gl_FragColor = vec4(atmoFog(vC * (uSunLight * 0.55 + uSkyLight) * vL, vView), 1.0); }`,
    side: THREE.DoubleSide,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// The mist: level sheets, thinned wherever the ground rises through them.
function mistSheets(atmo, M, ground, CO) {
  const res = 320, size = 3600, x0 = -1700, z0 = -3500, range = 128;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) data[j * res + i] = Math.round((clamp(ground(x0 + ((i + 0.5) / res) * size, z0 + ((j + 0.5) / res) * size), 0, range) / range) * 255);
  const map = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const pos = [], lay = [];
  [10, 16, 22, 28, 34, 40, 46].forEach((y, k) => {
    for (const [x, z] of [[x0 + 20, 20], [x0 + size - 20, 20], [x0 + size - 20, z0 + 20], [x0 + 20, 20], [x0 + size - 20, z0 + 20], [x0 + 20, z0 + 20]]) { pos.push(x, y, z); lay.push(k); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'CastleMist',
    uniforms: { ...atmo.uniforms, uMap: { value: map }, uArea: { value: new THREE.Vector4(x0, z0, size, range) }, uOpacity: { value: M.mist }, uTint: { value: new THREE.Color(...lin(M.mistCol, M.mistK ?? 1)) } },
    vertexShader: `attribute float aLayer; varying vec3 vW; varying vec3 vView; varying float vK;
      void main() { vW = position; vK = aLayer; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform sampler2D uMap; uniform vec4 uArea; uniform float uOpacity; uniform vec3 uTint;
      varying vec3 vW; varying vec3 vView; varying float vK;
      void main() {
        float ground = texture2D(uMap, (vW.xz - uArea.xy) / uArea.z).r * uArea.w;
        float depth = smoothstep(0.0, 16.0, vW.y - ground);
        vec2 drift = vec2(0.016, 0.007) * uTime;
        vec2 p = vW.xz * 0.0062 + vK * 0.37 + drift;
        p += 0.5 * vec2(dsNoise(p * 1.3 + 9.0), dsNoise(p * 1.3 + 31.0));
        float n = dsNoise(p) * 0.52 + dsNoise(p * 2.7 + drift) * 0.28 + dsNoise(p * 6.3 + drift * 2.0) * 0.14 + dsNoise(p * 15.0) * 0.06;
        // the higher the sheet, the more broken: it ends in slow billows, not a lid
        float lo = 0.27 + 0.05 * vK;
        float a = smoothstep(lo, lo + 0.3, n) * depth * uOpacity * 0.62;
        float dist = length(vView);
        a *= smoothstep(90.0, 190.0, dist) * (1.0 - smoothstep(1700.0, 3000.0, dist));
        if (a < 0.004) discard;
        vec3 rd = (vW - cameraPosition) / max(dist, 1e-3);
        float sd = max(dot(rd, uSunDir), 0.0);
        vec3 col = mix(atmoBase(normalize(vec3(rd.x, 0.05, rd.z))), uTint, 0.6) * (0.42 + 0.85 * n + 0.05 * vK) + uSunColor * 0.45 * pow(sd, 4.0);
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1003;
  return mesh;
}

// Loose rags of mist that drift past the crag and under the arches.
function wisps(atmo, M, rng) {
  const n = 22;
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  const A = new Float32Array(n * 4), B = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    A.set([rng.range(-190, 230), rng.range(26, 66), rng.range(-330, -165), rng.range(50, 105)], i * 4);
    B.set([rng.next(), rng.range(0.26, 0.4)], i * 2);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(B, 2));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Wisps',
    uniforms: { ...atmo.uniforms, uOpacity: { value: M.mist }, uTint: { value: new THREE.Color(...lin(M.mistCol, M.mistK ?? 1)) } },
    vertexShader: /* glsl */ `
      attribute vec4 aA; attribute vec2 aB; uniform float uTime;
      varying vec2 vQ; varying float vS; varying vec3 vView; varying vec3 vW; varying float vE;
      void main() {
        float x = mod(aA.x + uTime * (1.4 + aB.x) + 230.0, 460.0) - 230.0;
        vec3 c = vec3(x, aA.y + sin(uTime * 0.05 + aB.x * 20.0) * 3.0, aA.z);
        vE = 1.0 - smoothstep(160.0, 230.0, abs(x));
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += position.xy * vec2(aA.w, aA.w * aB.y);
        vQ = position.xy * 2.0; vS = aB.x * 60.0; vView = mv.xyz; vW = c;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform float uOpacity; uniform vec3 uTint;
      varying vec2 vQ; varying float vS; varying vec3 vView; varying vec3 vW; varying float vE;
      void main() {
        float n = dsFbm(vQ * vec2(1.6, 0.8) + vS + vec2(-uTime * 0.02, 0.0));
        float a = max(1.0 - length(vQ), 0.0);
        a = a * smoothstep(0.3, 0.75, n) * uOpacity * vE * 0.8;
        if (a < 0.004) discard;
        vec3 rd = normalize(vW - cameraPosition);
        float sd = max(dot(rd, uSunDir), 0.0);
        vec3 col = mix(atmoBase(normalize(vec3(rd.x, 0.05, rd.z))), uTint, 0.6) * (0.75 + 0.5 * n) + uSunColor * 0.4 * pow(sd, 4.0);
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true,
    depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1004;
  return mesh;
}

// A stream that finds its own way down the far wall of the valley.
function cascade(atmo, lights, height) {
  let p = [330, -560], best = -1;
  for (let x = 230; x < 420; x += 12) for (let z = -640; z < -430; z += 14) { const h = height(x, z); if (h > best && h < 210) { best = h; p = [x, z]; } }
  const path = [];
  for (let i = 0; i < 90; i++) {
    const h = height(...p), e = 4;
    path.push([p[0], h, p[1]]);
    if (h < 12) break;
    let gx = height(p[0] + e, p[1]) - height(p[0] - e, p[1]), gz = height(p[0], p[1] + e) - height(p[0], p[1] - e);
    const l = Math.hypot(gx, gz) || 1;
    p = [p[0] - (gx / l) * 4, p[1] - (gz / l) * 4];
  }
  const pos = [], uv = [], idx = [];
  path.forEach((q, i) => {
    const w = 1.7 + i * 0.025;
    for (const s of [-1, 1]) { pos.push(q[0] + s * w, q[1] + 2.4, q[2] + 1.5); uv.push(s, i); }
    if (i < path.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Cascade',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: `varying vec2 vUv; varying vec3 vView; void main() { vUv = uv; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uSunLight; uniform vec3 uSkyLight; varying vec2 vUv; varying vec3 vView;
      void main() {
        float n = dsNoise(vec2(vUv.x * 3.0, vUv.y * 0.6 - uTime * 2.6)) * 0.6 + dsNoise(vec2(vUv.x * 7.0, vUv.y * 1.6 - uTime * 4.0)) * 0.4;
        float a = (1.0 - smoothstep(0.35, 1.0, abs(vUv.x) + (n - 0.5) * 0.6)) * (0.5 + 0.5 * n) * smoothstep(0.0, 3.0, vUv.y);
        gl_FragColor = vec4(atmoFog((uSkyLight * 1.1 + uSunLight * 0.18) * (0.7 + 0.5 * n), vView), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  }));
  mesh.renderOrder = 1002;
  return mesh;
}
