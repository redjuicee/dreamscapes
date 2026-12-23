import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { createBlooms, createStalks, foliageMaterial, leafyTree, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { createParticles } from '../particles.js';
import { clamp, fbm2, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// Smooth farmland rolling away from a hilltop meadow: a white road winds between two files of
// cypresses up to a farmhouse, long shadows lie across the ploughing and mist fills the folds.

const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  // an early morning in May: young wheat, poppies, mist in every hollow
  morning: {
    sunAz: [62, 67], sunEl: [9, 10.5], zenith: '#3f7cc4', horizon: '#ffd9a2', ground: '#3c4030', sun: '#ffc274', sunK: 4.1, fill: '#a4bce0', fillK: 0.6, bounce: '#7f8a50',
    skyCurve: 0.5, glow: [0.6, 7, 40, 0.8], horizonGlow: 0.7, fog: [0.0005, 0.014, '#f3dcbc', 0.35], mist: 0.95, mistCol: '#ffe2b8',
    clouds: { cover: 0.44, scale: 1.5, lit: ['#fff2dc', 1.2], shade: '#a5b0c8', opacity: 0.8, height: 0.16 },
    fields: ['#68942e', '#93ac42', '#a07c56', '#c8ae58', '#557a30'], grass: ['#3c5a1e', '#7fa53a'], poppies: 1, cloudShade: 0.35, lamps: 0, bales: 0,
    exposure: 0.82, bloom: [0.28, 0.5, 1.5], grade: { contrast: 1.1, saturation: 1.12, lift: '#0a0c14', gain: '#fffaf0' },
  },
  // high summer near the end of the day: cut corn, bales, tall white clouds
  harvest: {
    sunAz: [68, 76], sunEl: [17, 20], zenith: '#2467b8', horizon: '#cfe0e8', ground: '#4a4028', sun: '#ffdc9c', sunK: 3.3, fill: '#9dbfe6', fillK: 0.62, bounce: '#b09048',
    skyCurve: 0.6, glow: [0.25, 9, 40, 0.7], horizonGlow: 0.2, fog: [0.00022, 0.006, '#cddbe4', 0.4], mist: 0, mistCol: '#ffffff',
    clouds: { cover: 0.5, scale: 1.25, lit: ['#ffffff', 1.5], shade: '#8fa3c0', opacity: 0.95, height: 0.2 },
    fields: ['#dcb14e', '#c89a40', '#a88058', '#e6c670', '#8a9440'], grass: ['#7a6a2c', '#d8b858'], poppies: 0.35, cloudShade: 0.55, lamps: 0, bales: 1,
    exposure: 0.74, bloom: [0.2, 0.4, 1.8], grade: { contrast: 1.12, saturation: 1.1, lift: '#0a0e1a', gain: '#fffaf0' },
  },
  // the sun has just gone behind the hills: rose sky, lilac folds, lamps in the farmhouse
  dusk: {
    sunAz: [34, 40], sunEl: [4.2, 5], zenith: '#28529e', horizon: '#ffa878', ground: '#2a2438', sun: '#ffa468', sunK: 3.0, fill: '#8a94cc', fillK: 0.8, bounce: '#6a5470',
    skyCurve: 0.46, glow: [0.6, 10, 26, 0.9], horizonGlow: 0.6, fog: [0.00042, 0.013, '#c4a0b8', 0.45], mist: 0.75, mistCol: '#f4b8b4',
    clouds: { cover: 0.5, scale: 1.3, lit: ['#ffac80', 1.35], shade: '#5c5a90', opacity: 0.9, height: 0.14 },
    fields: ['#5f7e38', '#7c9444', '#86685a', '#b08e58', '#4a6636'], grass: ['#34502a', '#7aa04a'], poppies: 0.8, cloudShade: 0.2, lamps: 1, bales: 0,
    exposure: 0.92, bloom: [0.35, 0.5, 1.5], grade: { contrast: 1.1, saturation: 1.06, lift: '#0c0e24', gain: '#fff8f0' },
  },
  // after a storm: the sun comes in under slate cloud and sets the wet hills alight
  storm: {
    sunAz: [122, 127], sunEl: [13, 15], zenith: '#3a4a5e', horizon: '#8d9aa6', ground: '#2c3028', sun: '#ffd48a', sunK: 4.4, fill: '#8496ac', fillK: 0.6, bounce: '#7a8040',
    skyCurve: 0.5, glow: [0.15, 9, 0, 0.8], horizonGlow: 0.25, fog: [0.0007, 0.009, '#7f8e9c', 0.6], mist: 0.35, mistCol: '#c4c8c8',
    clouds: { cover: 0.66, scale: 0.8, lit: ['#93a0b0', 0.95], shade: '#36424f', opacity: 0.95, height: 0.32 },
    fields: ['#7cba2e', '#a2cc3c', '#a07850', '#dcc258', '#5c9630'], grass: ['#446a1c', '#9cc040'], poppies: 1, cloudShade: 0.75, lamps: 0.35, bales: 0, rainbow: 1,
    exposure: 0.82, bloom: [0.25, 0.5, 1.6], grade: { contrast: 1.14, saturation: 1.1, lift: '#080c16', gain: '#fffaf0' },
  },
};

// Light for everything in the shaders below that is lit per pixel.
const LIGHT_GLSL = /* glsl */ `
  uniform vec3 uSunLight;
  uniform vec3 uSkyLight;
  uniform vec3 uBounce;
  uniform float uCloudShade;
  // clouds sail over the hills and trail their shadows across them
  float cloudShadow(vec2 p) {
    vec2 q = p * 0.0021 + vec2(uTime * 0.0065, uTime * 0.0022);
    float n = dsNoise(q) * 0.65 + dsNoise(q * 2.3 + 5.0) * 0.35;
    return 1.0 - uCloudShade * smoothstep(0.46, 0.68, n);
  }
`;

const HOUSE = [40, -250];
const ROAD = [[-190, -66], [-128, -80], [-72, -98], [-18, -98], [30, -108], [52, -130], [36, -154], [-2, -168], [-26, -188], [-14, -212], [14, -228], [32, -236]];
const NEAR = { x: -20, z: -150, size: 520, res: 1536 }; // the patch of land that gets shadows and the road

export default {
  id: 'cypress-hills',
  title: 'Cypress Hills',
  subtitle: 'Green hills folding away from a farmhouse at the end of its cypress road',
  swatch: ['#6a8a3a', '#f0c070'],
  seed: 2,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const M = MOODS[rng.pick(['morning', 'harvest', 'dusk', 'storm'])];
    const sunDir = sunDirection(rng.range(...M.sunAz), rng.range(...M.sunEl));
    const flat = Math.hypot(sunDir.x, sunDir.z);
    const toSun = [sunDir.x / flat, sunDir.z / flat];
    const tanE = sunDir.y / flat;

    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir, sunColor: [M.sun, 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]], noise: [0.35, 0.0016, 0.004, 0.0015] },
      clouds: { ...M.clouds, wind: [0.0035, 0.0012] },
    });

    const lights = {
      uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(M.fill, M.fillK)) },
      uBounce: { value: new THREE.Color(...lin(M.bounce, 0.3)) },
      uCloudShade: { value: M.cloudShade },
    };
    const light = { sunDir, sun: lin(M.sun, M.sunK * 0.8), sky: lin(M.fill, M.fillK * 1.05), ground: lin(M.bounce, 0.22) };

    // ---------------------------------------------------------------------------------- the land
    const ox = rng.range(0, 60);
    const base = (x, z) => {
      const d = Math.hypot(x, z + 130);
      const wild = smoothstep(120, 420, d);
      const past = 7 - z - x * 0.05; // how far beyond the brow of our own hill
      const drop = 0.22 * (past + Math.sqrt(past * past + 70));
      const hill = 0.5 * (36 - drop + Math.sqrt((36 - drop) ** 2 + 60)) * (1 - 0.4 * smoothstep(50, 240, Math.abs(x)));
      const hx = (x - HOUSE[0]) / 78;
      const hz = (z - HOUSE[1]) / 66;
      const knoll = 21 * Math.exp(-(hx * hx + hz * hz));
      const n1 = noise.noise(x / 430 + ox, z / 430);
      const n2 = noise.noise(x / 190 - ox, z / 210 + 7);
      let h = hill + knoll + (n1 * 6 + n2 * 2.4) * (0.35 + 0.65 * wild) * (1 - smoothstep(-70, 10, z));
      // further out the swells grow, and finally climb into a blue range
      const far = smoothstep(260, 1300, d);
      h += wild * (n1 * 13 + n2 * 13 - 2) + far * (40 * noise.noise(x / 700 + 3, z / 560 + ox) + 16 * noise.noise(x / 330 + 60, z / 300) + 20);
      const range = smoothstep(1900, 5200, d);
      h += range * (190 + 260 * fbm2(noise, x / 2600 + ox, z / 2600, 5, 0.42));
      return h;
    };
    // The road is cut level across the slope: follow its own smoothed height near the line.
    const curve = new THREE.CatmullRomCurve3(ROAD.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
    const line = curve.getSpacedPoints(260).map((p) => [p.x, base(p.x, p.z), p.z]);
    for (let k = 0; k < 30; k++) for (let i = 1; i < line.length - 1; i++) line[i][1] = (line[i - 1][1] + line[i + 1][1]) / 2;
    const roadAt = (x, z) => {
      let best = 1e9;
      let h = 0;
      for (let i = 0; i < line.length; i += 3) {
        const d = (x - line[i][0]) ** 2 + (z - line[i][2]) ** 2;
        if (d < best) { best = d; h = i; }
      }
      const from = Math.max(0, h - 3);
      const to = Math.min(line.length - 2, h + 3);
      best = 1e9;
      let y = 0;
      for (let i = from; i <= to; i++) {
        const [ax, ay, az] = line[i];
        const [bx, by, bz] = line[i + 1];
        const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 + 1e-6), 0, 1);
        const d = (x - ax - (bx - ax) * t) ** 2 + (z - az - (bz - az) * t) ** 2;
        if (d < best) { best = d; y = ay + (by - ay) * t; }
      }
      return [Math.sqrt(best), y];
    };
    const yardY = base(HOUSE[0], HOUSE[1]) - 0.8;
    const height = (x, z) => {
      let h = base(x, z);
      const yard = Math.hypot((x - HOUSE[0]) / 1.35, z - HOUSE[1]);
      if (yard < 40) h = lerp(yardY, h, smoothstep(17, 40, yard));
      if (z < -50 && z > -250 && x > -210 && x < 80) {
        const [d, y] = roadAt(x, z);
        if (d < 14) h = lerp(y, h, smoothstep(3, 14, d));
      }
      return h;
    };

    // Terrain shadows are marched over a coarse copy of the land.
    const CO = { n: 420, size: 4200, x: -2100, z: -3700 };
    const coarse = new Float32Array(CO.n * CO.n);
    for (let j = 0; j < CO.n; j++) for (let i = 0; i < CO.n; i++) coarse[j * CO.n + i] = base(CO.x + (i / (CO.n - 1)) * CO.size, CO.z + (j / (CO.n - 1)) * CO.size);
    const rough = (x, z) => {
      const u = clamp(((x - CO.x) / CO.size) * (CO.n - 1), 0, CO.n - 1.001);
      const v = clamp(((z - CO.z) / CO.size) * (CO.n - 1), 0, CO.n - 1.001);
      const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * CO.n + i;
      return (coarse[k] * (1 - a) + coarse[k + 1] * a) * (1 - b) + (coarse[k + CO.n] * (1 - a) + coarse[k + CO.n + 1] * a) * b;
    };
    const sunAt = (x, z, h) => {
      let s = 1;
      for (let t = 14; t < 900; t *= 1.22) {
        const gap = h + 0.6 + t * tanE - rough(x + toSun[0] * t, z + toSun[1] * t);
        s = Math.min(s, 0.5 + (gap * 7) / t);
        if (s <= 0) return 0;
      }
      return s * s * (3 - 2 * s);
    };

    // A fan of land spread out before the camera: fine underfoot, coarse at the skyline.
    {
      const A = 200, R = LITE ? 180 : 215;
      const apex = [0, 46];
      const pos = new Float32Array((A + 1) * (R + 1) * 3);
      const nor = new Float32Array(pos.length);
      const lit = new Float32Array((A + 1) * (R + 1));
      let k = 0;
      for (let j = 0; j <= R; j++) {
        const r = 14 * Math.pow(7200 / 14, j / R);
        const e = Math.max(0.6, r * 0.012);
        for (let i = 0; i <= A; i++, k++) {
          const a = lerp(-1.22, 1.22, i / A);
          const x = apex[0] + Math.sin(a) * r;
          const z = apex[1] - Math.cos(a) * r;
          const h = height(x, z);
          pos.set([x, h - (j === R ? 400 : 0), z], k * 3);
          const nx = height(x - e, z) - height(x + e, z);
          const nz = height(x, z - e) - height(x, z + e);
          const l = Math.hypot(nx, 2 * e, nz);
          nor.set([nx / l, (2 * e) / l, nz / l], k * 3);
          lit[k] = sunAt(x, z, h);
        }
      }
      const index = new Uint32Array(A * R * 6);
      let q = 0;
      for (let j = 0; j < R; j++) for (let i = 0; i < A; i++) {
        const a = j * (A + 1) + i, b = a + 1, c = a + A + 1, d = c + 1;
        index.set([a, b, c, b, d, c], q);
        q += 6;
      }
      var land = new THREE.BufferGeometry();
      land.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      land.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      land.setAttribute('aSun', new THREE.BufferAttribute(lit, 1));
      land.setIndex(new THREE.BufferAttribute(index, 1));
      land.computeBoundingSphere();
    }

    // ---------------------------------------------------- shadows of trees and walls, and the road
    const map = new Uint8Array(NEAR.res * NEAR.res * 4);
    const cell = NEAR.size / NEAR.res;
    const nx0 = NEAR.x - NEAR.size / 2;
    const nz0 = NEAR.z - NEAR.size / 2;
    for (let j = 0; j < NEAR.res; j += 2) for (let i = 0; i < NEAR.res; i += 2) {
      // distance to the road, at half resolution (it is filtered anyway)
      const x = nx0 + (i + 1) * cell, z = nz0 + (j + 1) * cell;
      let d = 255;
      if (z < -48 && z > -258 && x < 84) d = Math.min(255, roadAt(x, z)[0] * 12);
      for (const o of [0, 1, NEAR.res, NEAR.res + 1]) map[(j * NEAR.res + i + o) * 4 + 1] = d;
    }
    // throw the shadow of an upright shape of height H whose half width at a height is given by `wide`
    const cast = (x, z, H, wide, strength = 1) => {
      const y = height(x, z);
      const reach = Math.min(170, (H / tanE) * 1.5 + 4);
      const max = wide(0.3) + 1.5;
      for (let s = -1.5; s < reach; s += cell * 0.8) {
        for (let l = -max; l <= max; l += cell * 0.8) {
          const px = x - toSun[0] * s - toSun[1] * l;
          const pz = z - toSun[1] * s + toSun[0] * l;
          const i = Math.floor((px - nx0) / cell), j = Math.floor((pz - nz0) / cell);
          if (i < 0 || j < 0 || i >= NEAR.res || j >= NEAR.res) continue;
          const up = rough(px, pz) + Math.max(s, 0) * tanE - y;
          if (up > H) continue;
          const w = wide(clamp(up / H, 0, 1));
          const v = clamp((w - Math.abs(l)) / (0.3 + Math.max(s, 0) * 0.012) + 0.5, 0, 1) * strength * 255;
          const k = (j * NEAR.res + i) * 4;
          if (v > map[k]) map[k] = v;
        }
      }
    };

    // ------------------------------------------------------------------------------------- trees
    const slim = (t) => 0.105 * Math.pow(Math.max(Math.sin(Math.PI * Math.pow(clamp(t * 0.93 + 0.04, 0, 1), 0.62)), 0), 0.8);
    const cypress = [0, 1, 2].map((i) => cypressGeometry(rng, light, M, slim, i === 2)); // the last one is for far away
    const swayLeaf = (key, o = {}) => foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(M.sun, 0.6), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.007, speed: 0.7, key }), ...o });
    const cypMat = swayLeaf('cypress', { shape: 'spray', teeth: 7, glow: lin(M.sun, 0.5) });
    const files = [[], [], []];
    const shaded = (x, z) => 0.5 + 0.5 * sunAt(x, z, height(x, z) + 5);
    const addCypress = (x, z, k, shadow = true) => {
      files[Math.floor(rng.next() * 2)].push({ x, z, k, w: rng.range(0.82, 1.12), tint: rng.range(0.85, 1.12) * shaded(x, z) });
      if (shadow) cast(x, z, k * 0.98, (t) => slim(t) * k * 1.15);
    };
    const len = curve.getLength();
    for (let s = 6; s < len - 9; s += 8.2) {
      const p = curve.getPointAt(s / len);
      const d = curve.getTangentAt(s / len);
      for (const side of [-1, 1]) {
        if (rng.next() < 0.035) continue; // a gap where one blew down
        addCypress(p.x - d.z * side * 4.6 + rng.range(-0.4, 0.4), p.z + d.x * side * 4.6 + rng.range(-0.4, 0.4), rng.range(11, 15.5));
      }
    }
    for (const [dx, dz, k] of [[-27, -6, 15], [-23, -10, 17.5], [-30, -12, 13], [33, -7, 16], [37, -3, 13], [29, -14, 18], [10, -19, 17], [4, -21, 14]]) addCypress(HOUSE[0] + dx, HOUSE[1] + dz, k);
    // small companies of them on other hills
    const far = [];
    for (let g = 0; g < 26; g++) {
      const a = rng.range(-0.75, 0.75);
      const r = rng.range(520, 1700);
      const cx = Math.sin(a) * r, cz = -Math.cos(a) * r;
      const run = rng.range(-0.6, 0.6);
      const n = Math.floor(rng.range(3, 13));
      for (let i = 0; i < n; i++) far.push([cx + Math.cos(run) * i * 9, cz + Math.sin(run) * i * 9]);
    }
    for (const [x, z] of far) files[2].push({ x, z, k: rng.range(11, 17), w: rng.range(0.85, 1.15), tint: rng.range(0.8, 1.05) * shaded(x, z) });
    files.forEach((list, i) => scene.add(plant(cypress[i], cypMat, list, height, { rng, tilt: 0.015 })));

    const oakLook = { rng, light, bark: lin('#4a3a2e') };
    const olive = leafyTree({ ...oakLook, dark: lin('#3c4a34'), leaf: lin('#8a9a70'), tip: lin('#c0c8a4'), cards: 150, cardSize: 0.25, limbs: 3, puffs: 6, puffSize: [0.13, 0.2], crown: { y: 0.62, r: 0.46, h: 0.3 }, fork: 0.26, trunk: 0.05, sides: 4, density: 5 });
    const oak = leafyTree({ ...oakLook, dark: lin('#22301a'), leaf: lin('#54702e'), tip: lin('#94a850'), cards: 96, cardSize: 0.33, limbs: 3, puffs: 5, puffSize: [0.14, 0.22], crown: { y: 0.58, r: 0.52, h: 0.36 }, fork: 0.2, trunk: 0.045, sides: 3, density: 5 });
    const pine = leafyTree({ ...oakLook, bark: lin('#6a4a38'), dark: lin('#1e2c18'), leaf: lin('#4a6a2e'), tip: lin('#8ca048'), cards: 1100, cardSize: 0.08, limbs: 8, puffs: 22, puffSize: [0.07, 0.11], crown: { y: 0.86, r: 0.4, h: 0.12 }, fork: 0.58, trunk: 0.026, reach: 0.8, density: 7 });
    const leaves = swayLeaf('hills-leaf', { cells: 3 });
    const olives = [];
    for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) {
      const x = 78 + i * 8.6 + j * 2.4 + rng.range(-0.8, 0.8);
      const z = -238 + j * 9.2 - i * 1.2 + rng.range(-0.8, 0.8);
      const k = rng.range(4.6, 6.2);
      olives.push({ x, z, k, w: 1.15, yaw: rng.range(-0.4, 0.4), tint: rng.range(0.85, 1.12) * shaded(x, z) });
      cast(x, z, k, (t) => k * 0.46 * smoothstep(0.1, 0.4, t) * (1.05 - t * 0.6), 0.85);
    }
    scene.add(plant(olive, leaves, olives, height, { rng }));
    const pines = [[-14, 12, 19], [-22, 15, 16], [26, 10, 17]].map(([dx, dz, k]) => ({ x: HOUSE[0] + dx, z: HOUSE[1] + dz - 4, k, w: 1.15 }));
    pines.forEach((o) => cast(o.x, o.z, o.k, (t) => (t < 0.7 ? 0.5 : o.k * 0.42 * (1 - Math.abs(t - 0.85) * 3.2)), 0.9));
    scene.add(plant(pine, swayLeaf('hills-pine', { cells: 5 }), pines, height, { rng, tilt: 0.05 }));
    // hedgerow oaks and little woods down in the folds
    const oaks = [];
    for (let tries = 0; tries < 9000 && oaks.length < (LITE ? 220 : 340); tries++) {
      const a = rng.range(-0.95, 0.95);
      const r = 240 + 2100 * Math.pow(rng.next(), 1.3);
      const x = Math.sin(a) * r, z = 20 - Math.cos(a) * r;
      if (Math.hypot((x - HOUSE[0]) * 0.8, z - HOUSE[1]) < 85 || (x > 60 && x < 190 && z > -260)) continue;
      const wood = noise.noise(x / 150 + 40, z / 150);
      const low = height(x, z) < rough(x + 60, z) && height(x, z) < rough(x - 60, z);
      if (wood < (low ? 0.3 : 0.62)) continue;
      oaks.push({ x, z, k: rng.range(9, 15), w: rng.range(1, 1.3), yaw: rng.range(-0.4, 0.4), tint: rng.range(0.75, 1.1) * shaded(x, z) });
    }
    scene.add(plant(oak, leaves, oaks, height, { rng }));

    // ------------------------------------------------------------------------------- the farmhouse
    const house = farmhouse(rng, M);
    const houseMat = houseMaterial(atmo, lights, M);
    const homes = [[HOUSE[0], yardY, HOUSE[1], -0.16, 1.18]];
    for (const [a, r] of [[-0.42, 760], [0.3, 1020], [-0.12, 1500], [0.52, 640]]) {
      const x = Math.sin(a) * r, z = -Math.cos(a) * r;
      homes.push([x, height(x, z) - 1, z, rng.range(-0.8, 0.8), 1]);
    }
    const homeMesh = new THREE.InstancedMesh(house, houseMat, homes.length);
    homes.forEach(([x, y, z, ry, k], i) => homeMesh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(k, k, k))));
    homeMesh.frustumCulled = false;
    scene.add(homeMesh);
    for (const [dx, dz, w, H] of [[0, 0, 7, 10], [6, -1, 6, 10], [-6, 1, 6, 10], [-15, 1, 5.5, 7], [-20, 1, 4, 6], [10.5, 3, 4, 16.5], [24, 5, 5, 6.5], [29, 6, 4, 6]]) cast(HOUSE[0] + dx * 1.18, HOUSE[1] + dz * 1.18, H * 1.1, () => w);

    if (M.bales) {
      const b = builder();
      b.at(0, 0.75, 0, 0, 0, Math.PI / 2).lathe(0, -0.7, 0, [[0.02, 0], [0.8, 0], [0.8, 1.4], [0.02, 1.4]], 14, lin('#d8ac52'), 4);
      const spots = [];
      for (let tries = 0; tries < 900 && spots.length < 58; tries++) {
        const x = rng.range(-170, 150), z = rng.range(-235, -78);
        if (roadAt(x, z)[0] < 11 || Math.hypot(x - HOUSE[0], z - HOUSE[1]) < 48 || (x > 66 && z < -170)) continue;
        if (spots.some((s) => Math.hypot(s[0] - x, s[1] - z) < 15)) continue;
        spots.push([x, z]);
        cast(x, z, 2.1, () => 1.15);
      }
      const bales = new THREE.InstancedMesh(b.geometry(), houseMat, spots.length);
      spots.forEach(([x, z], i) => bales.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(x, height(x, z), z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, 3)), new THREE.Vector3(1.35, 1.35, 1.35))));
      bales.frustumCulled = false;
      scene.add(bales);
    }

    const near = new THREE.DataTexture(map, NEAR.res, NEAR.res, THREE.RGBAFormat, THREE.UnsignedByteType);
    near.magFilter = THREE.LinearFilter;
    near.minFilter = THREE.LinearMipmapLinearFilter;
    near.generateMipmaps = true;
    near.anisotropy = 4;
    near.needsUpdate = true;
    const col = (h, k = 1) => ({ value: new THREE.Color(...lin(h, k)) });
    const ground = new THREE.ShaderMaterial({
      name: 'HillFields',
      uniforms: {
        ...atmo.uniforms, ...lights,
        uNear: { value: near },
        uArea: { value: new THREE.Vector3(nx0, nz0, NEAR.size) },
        uF0: col(M.fields[0]), uF1: col(M.fields[1]), uF2: col(M.fields[2]), uF3: col(M.fields[3]), uF4: col(M.fields[4]),
        uGrassCol: { value: new THREE.Color(...mix3(lin(M.grass[0]), lin(M.grass[1]), 0.45)) },
        uPoppy: { value: M.poppies },
        uSeed: { value: ox },
      },
      vertexShader: /* glsl */ `
        attribute float aSun;
        varying vec3 vW;
        varying vec3 vN;
        varying vec3 vView;
        varying float vSun;
        void main() {
          vW = position;
          vN = normal;
          vSun = aSun;
          vec4 mv = viewMatrix * vec4(position, 1.0);
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
        uniform sampler2D uNear;
        uniform vec3 uArea;
        uniform vec3 uF0; uniform vec3 uF1; uniform vec3 uF2; uniform vec3 uF3; uniform vec3 uF4;
        uniform vec3 uGrassCol;
        uniform float uPoppy;
        uniform float uSeed;
        varying vec3 vW;
        varying vec3 vN;
        varying vec3 vView;
        varying float vSun;
        void main() {
          vec2 p = vW.xz;
          float px = max(length(fwidth(p)), 1e-4);
          float dist = length(vView);
          vec3 N = normalize(vN);

          // the patchwork: warped cells, each one crop with its own rows
          vec2 w = p + 46.0 * (vec2(dsNoise(p * 0.006 + uSeed), dsNoise(p * 0.006 + 31.0)) - 0.5);
          w += 12.0 * (vec2(dsNoise(p * 0.021), dsNoise(p * 0.021 + 9.0)) - 0.5);
          vec2 c = w / 104.0;
          vec2 id = vec2(0.0);
          float f1 = 9.0;
          float f2 = 9.0;
          for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            vec2 g = floor(c) + vec2(float(i), float(j));
            vec2 o = g + 0.15 + 0.7 * vec2(dsHash12(g + uSeed), dsHash12(g + 17.3));
            float d = length((c - o) * vec2(1.0, 0.8));
            if (d < f1) { f2 = f1; f1 = d; id = g; } else if (d < f2) f2 = d;
          }
          float edge = (f2 - f1) * 52.0; // about metres from the boundary
          float h = dsHash12(id + 4.7 + uSeed);
          float h2 = dsHash12(id + 9.1);
          vec3 crop = h < 0.3 ? uF0 : h < 0.52 ? uF1 : h < 0.7 ? uF2 : h < 0.84 ? uF3 : uF4;
          float plough = h < 0.52 ? 0.6 : h < 0.7 ? 1.0 : h < 0.84 ? 0.6 : 0.12;
          float a = h2 * 3.1416;
          vec2 across = vec2(cos(a), sin(a));
          float r = dot(p, across) + 9.0 * (dsNoise(p * 0.013 + 3.0) - 0.5);
          // furrows, then the drill's wider passes, then the wheel marks: each fades as it shrinks
          float fine = 1.0 - smoothstep(0.35, 1.1, px);
          float furrow = r * 2.6;
          float mid = 1.0 - smoothstep(1.8, 5.0, px);
          float pass = r * 0.698; // nine metres
          float tone = 1.0 + plough * (0.24 * cos(furrow) * fine + 0.2 * cos(pass) * mid);
          tone *= 0.84 + 0.32 * dsNoise(vec2(floor(r / 9.0) * 3.7, h * 40.0));
          float lane = abs(mod(r, 27.0) - 13.5);
          float wheels = (1.0 - smoothstep(0.25, 0.7 + px * 0.5, abs(lane - 1.1))) * (1.0 - smoothstep(0.5, 2.2, px));
          tone *= 1.0 - 0.3 * wheels * step(h, 0.52);
          float blotch = dsNoise(p * 0.016 + 11.0) * 0.6 + dsNoise(p * 0.06) * 0.4;
          vec3 alb = crop * tone * (0.78 + 0.44 * blotch);
          alb = mix(alb, alb * vec3(1.18, 1.0, 0.74), smoothstep(0.55, 0.85, dsNoise(p * 0.01 + 50.0)) * 0.6);
          N = normalize(N + vec3(across.x, 0.0, across.y) * plough * (0.26 * sin(furrow) * fine + 0.1 * sin(pass) * mid));
          // grassy banks between the fields
          float bank = 1.0 - smoothstep(0.8, 2.6 + px, edge);
          alb = mix(alb, uGrassCol * (0.62 + 0.4 * dsNoise(p * 0.5)), bank * 0.75);

          // the meadow we stand in
          float meadow = smoothstep(-82.0, -58.0, p.y + 14.0 * (dsNoise(p * 0.03) - 0.5));
          vec3 turf = uGrassCol * mix(1.0, 0.6, smoothstep(-30.0, -4.0, p.y)) * (0.55 + 0.6 * dsNoise(p * 1.7) * dsNoise(p * 0.4 + 5.0) + 0.3 * dsNoise(p * vec2(9.0, 5.0)) * (1.0 - smoothstep(0.03, 0.15, px)));
          float reds = smoothstep(0.52, 0.8, dsNoise(p * 0.055 + 21.0)) * uPoppy;
          turf = mix(turf, vec3(0.62, 0.035, 0.015), reds * smoothstep(0.5, 0.75, dsNoise(p * 2.1)) * 0.75 * (1.0 - smoothstep(-34.0, -20.0, p.y)));
          alb = mix(alb, turf, meadow);

          vec2 uv = (p - uArea.xy) / uArea.z;
          vec2 rim = abs(uv - 0.5);
          vec4 m = texture2D(uNear, uv);
          if (max(rim.x, rim.y) > 0.498) m = vec4(0.0, 1.0, 0.0, 0.0);
          // the white road, its two worn tracks and grassy crown
          float rd = m.g * 255.0 / 12.0;
          float road = 1.0 - smoothstep(1.9, 2.5, rd + (dsNoise(p * 0.8) - 0.5) * 0.7);
          vec3 gravel = vec3(0.62, 0.53, 0.4) * (0.8 + 0.35 * dsNoise(p * 2.0));
          gravel = mix(gravel, uGrassCol * 0.9, (1.0 - smoothstep(0.25, 0.6, rd)) * 0.45);
          float verge = 1.0 - smoothstep(4.5, 7.5, rd);
          alb = mix(alb, uGrassCol * (0.7 + 0.5 * dsNoise(p * 0.7)), verge * 0.8);
          float yard = 1.0 - smoothstep(20.0, 27.0, length((p - vec2(${HOUSE[0].toFixed(1)}, ${HOUSE[1].toFixed(1)})) / vec2(1.35, 1.0)) + 5.0 * (dsNoise(p * 0.12) - 0.5));
          alb = mix(alb, mix(gravel, uGrassCol, smoothstep(0.35, 0.6, dsNoise(p * 0.13 + 3.0))), yard * 0.85);
          alb = mix(alb, gravel, road);

          float sun = vSun * (1.0 - 0.93 * m.r) * cloudShadow(p);
          float d = max(dot(N, uSunDir), 0.0);
          // young corn is thin: against the light its slopes glow
          vec3 V = vView / max(dist, 1e-3);
          float along = max(dot(normalize((vec4(vView, 0.0) * viewMatrix).xyz + vec3(0.0, 1e-4, 0.0)), uSunDir), 0.0);
          vec3 lightCol = uSunLight * sun * (d + 0.1 * along * along * (1.0 - road)) + uSkyLight * (0.55 + 0.45 * N.y) + uBounce * (1.0 - 0.5 * N.y);
          vec3 colr = alb * lightCol;
          gl_FragColor = vec4(atmoFog(max(colr, 0.0), vView), 1.0);
        }`,
    });
    const landMesh = new THREE.Mesh(land, ground);
    landMesh.frustumCulled = false;
    scene.add(landMesh);

    // ------------------------------------------------------------------- the meadow at your feet
    const gust = [-0.9, 0.3, 0.2, 1.0];
    const seedAt = (x, z, more) => ({ x, y: height(x, z) - 0.02, z, seed: rng.next(), ...more });
    const blades = [];
    const gA = lin(M.grass[0], 1.35), gB = lin(M.grass[1], 1.35), ripe = lin('#d9c07a');
    const N0 = LITE ? 9000 : 22000;
    for (let i = 0; i < N0; i++) {
      const z = 15.4 - 34 * Math.pow(rng.next(), 1.8);
      const depth = 21 - z;
      const x = rng.range(-1, 1) * (3 + depth * 1.05);
      const t = noise.noise(x / 5 + 9, z / 5);
      const tall = rng.next() < 0.06;
      const g = rng.range(0, 6.28);
      blades.push(seedAt(x, z, { lx: Math.cos(g) * (tall ? 0.12 : 0.32), lz: Math.sin(g) * (tall ? 0.12 : 0.32), h: (tall ? rng.range(0.62, 0.86) : rng.range(0.28, 0.6)) * (1 + 0.25 * t), w: (0.0135 + depth * 0.0004) * (tall ? 0.6 : 1), c: mix3(mix3(gA, gB, clamp(rng.next() * 0.8 + t * 0.25 + 0.1, 0, 1)), ripe, tall ? 0.6 : 0.06) }));
    }
    const grass = createStalks({ atmo, spots: blades, foot: mix3(gA, [0, 0, 0], 0.3), sun: lin(M.sun, M.sunK * 0.85), sky: lin(M.fill, M.fillK * 1.15), gust, glow: 1.1, facing: 0.6 });
    scene.add(grass.object);
    addUpdater(grass.update);
    const stems = [], heads = [];
    const F = Math.round((LITE ? 420 : 950) * (0.35 + 0.65 * M.poppies));
    for (let tries = 0; tries < F * 12 && heads.length < F; tries++) {
      const z = 14 - 32 * Math.pow(rng.next(), 1.2);
      const depth = 21 - z;
      const x = rng.range(-1, 1) * (3 + depth * 1.0);
      const drift = noise.noise(x / 9 + 4, z / 9) + 0.5 * noise.noise(x / 3.2, z / 3.2 + 8);
      const kind = rng.next() < 0.78 ? 1 : rng.next() < 0.6 ? 0 : 2;
      if (drift < (kind === 1 ? 0.0 : -0.2)) continue;
      const g = rng.range(0, 6.28);
      const o = seedAt(x, z, { lx: Math.cos(g) * 0.2, lz: Math.sin(g) * 0.2, h: rng.range(0.5, 0.92) });
      stems.push({ ...o, w: 0.007, c: lin('#6c8a3c') });
      const red = rng.next();
      heads.push({ ...o, kind, size: (kind === 1 ? rng.range(0.055, 0.085) : rng.range(0.03, 0.042)) * (1 + depth * 0.008), c: kind === 1 ? mix3([0.8, 0.05, 0.015], [0.95, 0.14, 0.03], red) : kind === 0 ? [0.9, 0.88, 0.8] : [0.12, 0.2, 0.75], face: [Math.cos(g) * 0.55, 0.65, Math.sin(g) * 0.4 + 0.35] });
    }
    const stalks = createStalks({ atmo, spots: stems, foot: lin('#3a4a20'), sun: lin(M.sun, M.sunK * 0.7), sky: lin(M.fill, M.fillK), gust, glow: 0.8 });
    scene.add(stalks.object, createBlooms({ atmo, spots: heads, sun: lin(M.sun, M.sunK * 0.8), sky: lin(M.fill, M.fillK * 1.3), gust, glow: 1.2 }).object);
    addUpdater(stalks.update);

    // --------------------------------------------------------------------------------- the mist
    if (M.mist > 0) scene.add(mistSheets(atmo, { level: foldLevel(rough), rough, opacity: M.mist, tint: lin(M.mistCol), CO }));
    if (M.rainbow) scene.add(rainbow(atmo, sunDir));

    // chimney smoke, birds, and something small and golden adrift over the grass
    scene.add(chimneySmoke(atmo, [HOUSE[0] - 5.2, yardY + 14.8, HOUSE[1] - 1], lin(mixHex(M.fill, M.sun), 0.85)));
    scene.add(createBirds(atmo, { rng, count: 9, center: [30, -190], radius: [26, 60], height: [48, 66], span: [1.3, 1.9], speed: [6, 9], color: lin('#20242c', 0.6), beat: 0.6 }));
    const motes = createParticles({ rng, count: LITE ? 120 : 260, box: [46, 12, 46], color: [M.sun, 1.1], size: 0.026, velocity: [-0.35, 0.05, 0.1], sway: 0.8, twinkle: 0.6, opacity: 0.8 });
    scene.add(motes.object);
    addUpdater(motes.update);

    return {
      post: {
        exposure: M.exposure, bloom: M.bloom, vignette: 0.36, grade: M.grade,
        godRays: { strength: 0.3, threshold: 3.2, tint: '#ffdcae' },
      },
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1); // 1 on an upright phone
        const x = Math.sin(t * 0.035) * 8 + 1;
        const z = 18 + Math.sin(t * 0.023 + 1) * 1.6;
        pos.set(x, base(x, z) + 4.6 + tall * 1.5 + Math.sin(t * 0.05) * 0.15, z);
        const up = lerp(12, 7, tall);
        target.set(lerp(8, 18, tall) + Math.sin(t * 0.027 + 0.6) * 7, up, -190);
      },
    };
  },
};

function mixHex(a, b) {
  return new THREE.Color(a).lerp(new THREE.Color(b), 0.5);
}

// A cypress one unit tall: a dark spindle clothed in upright sprays, so its edge is feathered like a flame.
function cypressGeometry(rng, light, M, slim, simple) {
  const pos = [], nor = [], colr = [], card = [];
  const L = light.sunDir;
  const dark = lin('#1c2a18'), leaf = lin('#48622c'), bark = lin('#4a3a2c');
  const shade = (n, y, j, lift) => {
    const d = n[0] * L.x + n[1] * L.y + n[2] * L.z;
    const direct = Math.max(0, d) * 0.7 + Math.max(0, d * 0.5 + 0.5) * 0.22;
    const alb = mix3(dark, leaf, clamp(lift, 0, 1));
    const ao = 0.55 + 0.45 * smoothstep(0, 0.4, y);
    return [0, 1, 2].map((k) => alb[k] * j * (light.sun[k] * direct + (light.sky[k] * (0.6 + 0.4 * n[1]) + light.ground[k]) * ao));
  };
  const put = (p, n, c, u) => { pos.push(...p); nor.push(...n); colr.push(...c); card.push(...u); };
  const flat = [-1, 0, 0];
  const S = simple ? 6 : 9, H = simple ? 5 : 9;
  const lump = Array.from({ length: S }, () => rng.range(0.82, 1.14));
  const at = (i, j) => {
    const t = j / H, a = (i / S) * 6.28318 + t * 0.5;
    const r = slim(t) * 0.9 * lump[i % S] * (0.94 + 0.1 * Math.sin(t * 17 + i * 2));
    const y = 0.05 + t * 0.94;
    const n = [Math.cos(a), 0.12, Math.sin(a)];
    return [[Math.cos(a) * r, y, Math.sin(a) * r], n, shade(n, y, 0.7 + 0.35 * (lump[i % S] - 0.8), 0.25 + 0.3 * lump[i % S])];
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < S; i++) {
    const q = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)];
    for (const k of [0, 1, 2, 0, 2, 3]) put(...q[k], flat);
  }
  // foot of the trunk
  for (let i = 0; i < 4; i++) {
    const [a, b] = [i * 1.5708, (i + 1) * 1.5708];
    const P = (q, y) => [[Math.cos(q) * 0.016, y, Math.sin(q) * 0.016], [Math.cos(q), 0, Math.sin(q)], bark.map((v, k) => v * (light.sky[k] + light.sun[k] * 0.2)), flat];
    for (const v of [P(a, -0.03), P(a, 0.12), P(b, 0.12), P(a, -0.03), P(b, 0.12), P(b, -0.03)]) put(...v);
  }
  const C = simple ? 16 : 96;
  for (let i = 0; i < C; i++) {
    const t = Math.pow((i + rng.next()) / C, 0.9) * 0.93;
    const a = i * 2.39996 + rng.range(-0.3, 0.3);
    const r = slim(t) * rng.range(0.72, 0.98);
    const y = 0.04 + t * 0.94;
    const l = rng.range(0.085, 0.14) * (simple ? 2 : 1) * (1 - t * 0.35);
    const w = l * rng.range(0.2, 0.28);
    const n = [Math.cos(a) * 0.96, 0.2, Math.sin(a) * 0.96];
    const s = [-Math.sin(a), 0, Math.cos(a)];
    const out = rng.range(0.02, 0.2) * (1 - t);
    const tw = rng.range(-0.5, 0.5); // turned a little about its stem
    const P = (x, e) => [Math.cos(a) * (r + l * x * out) + (s[0] + n[0] * tw) * w * e, y + l * x, Math.sin(a) * (r + l * x * out) + (s[2] + n[2] * tw) * w * e];
    const seed = rng.next(), j = rng.range(0.75, 1.25);
    const c0 = shade(n, y, j * 0.7, 0.3), c1 = shade(n, y + l, j, 0.95);
    for (const [x, e] of [[0, -1], [0, 1], [1, 1], [0, -1], [1, 1], [1, -1]]) put(P(x, e), n, x ? c1 : c0, [x, e * 0.5 + 0.5, seed]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(card, 3));
  return g;
}

// Kinds: 1 stone and plaster, 2 roof tiles, 3 window, 4 plain, 5 shutters.
function farmhouse(rng, M) {
  const b = builder();
  const stone = lin('#c9a273'), warm = lin('#d8b184'), pale = lin('#b89268'), tile = lin('#a8552f'), wood = lin('#5c4030'), green = lin('#4c6450'), glass = lin('#1c2026'), trim = lin('#dcc6a2');
  const hip = (cx, y, cz, w, d, h, over = 0.7) => {
    const X = w / 2 + over, Z = d / 2 + over;
    const wide = X >= Z;
    const r = wide ? X - Z : Z - X;
    const A = wide ? [cx - r, y + h, cz] : [cx, y + h, cz - r];
    const B = wide ? [cx + r, y + h, cz] : [cx, y + h, cz + r];
    const p = [[cx - X, y, cz + Z], [cx + X, y, cz + Z], [cx + X, y, cz - Z], [cx - X, y, cz - Z]];
    if (wide) { b.quad(p[0], p[1], B, A, tile, 2); b.quad(p[2], p[3], A, B, tile, 2); b.quad(p[1], p[2], B, B, tile, 2); b.quad(p[3], p[0], A, A, tile, 2); }
    else { b.quad(p[1], p[2], A, B, tile, 2); b.quad(p[3], p[0], B, A, tile, 2); b.quad(p[0], p[1], B, B, tile, 2); b.quad(p[2], p[3], A, A, tile, 2); }
    b.box(cx, y - 0.12, cz, w + over * 1.7, 0.24, d + over * 1.7, wood, 4);
  };
  const gable = (cx, y, cz, w, d, h, over = 0.6) => {
    const X = w / 2 + over, Z = d / 2 + over;
    b.quad([cx - X, y - 0.2, cz + Z], [cx + X, y - 0.2, cz + Z], [cx + X, y + h, cz], [cx - X, y + h, cz], tile, 2);
    b.quad([cx + X, y - 0.2, cz - Z], [cx - X, y - 0.2, cz - Z], [cx - X, y + h, cz], [cx + X, y + h, cz], tile, 2);
    for (const s of [-1, 1]) {
      const x = cx + (s * w) / 2;
      const q = [[x, y, cz + (s * d) / 2], [x, y, cz - (s * d) / 2], [x, y + h - 0.25, cz], [x, y + h - 0.25, cz]];
      b.quad(...q, stone, 1);
    }
  };
  // a window on the +z (front) wall, or on a side wall
  const win = (x, y, z, w, h, side = 0, shut = true) => {
    const e = rng.next() < 0.62 ? M.lamps : 0;
    const f = (u, v, o) => (side === 0 ? [x + u, y + v, z + o] : side > 0 ? [x + o, y + v, z - u] : [x - o, y + v, z + u]);
    const q = (u0, u1, v0, v1, o, c, k, g = 0) => b.quad(f(u0, v0, o), f(u1, v0, o), f(u1, v1, o), f(u0, v1, o), c, k, g);
    q(-w / 2 - 0.16, w / 2 + 0.16, -0.16, h + 0.16, 0.03, trim, 4);
    q(-w / 2, w / 2, 0, h, 0.06, glass, 3, e);
    if (shut) for (const s of [-1, 1]) q(Math.min(s * w * 0.5, s * w * 1.02), Math.max(s * w * 0.5, s * w * 1.02), 0, h, 0.12, green, 5);
  };
  // main house
  b.box(0, 3.9, 0, 17, 9.8, 10.5, warm, 1);
  hip(0, 8.8, 0, 17, 10.5, 3.1);
  for (const x of [-6, -2, 2]) win(x, 5.9, 5.25, 1.15, 1.7);
  for (const x of [-6, 2]) win(x, 2.2, 5.25, 1.15, 1.8);
  // door with its arch
  b.box(-2, 1.4, 5.3, 2.1, 2.8, 0.25, trim, 4);
  b.box(-2, 1.2, 5.38, 1.4, 2.4, 0.2, wood, 5);
  for (const z of [-2.6, 1.8]) win(-8.5, 5.9, z, 1.1, 1.6, -1);
  for (const z of [-2.6, 1.8]) win(8.5, 5.9, z, 1.1, 1.6, 1);
  b.box(-4.2, 11.4, -1, 1.1, 2.8, 1.1, stone, 1);
  b.box(-4.2, 12.9, -1, 1.5, 0.3, 1.5, tile, 4);
  // tower with a dovecote
  b.box(10.4, 6.6, 2.2, 6, 15.2, 6, stone, 1);
  hip(10.4, 14.2, 2.2, 6, 6, 1.9, 0.75);
  b.box(10.4, 11.2, 2.2, 6.3, 0.28, 6.3, trim, 4);
  for (const x of [9.2, 11.6]) win(x, 12, 5.2, 0.8, 1.2, 0, false);
  win(10.4, 7.6, 5.2, 1.1, 1.7);
  win(10.4, 3, 5.2, 1.1, 1.7);
  win(13.4, 9, 2.2, 1.0, 1.5, 1);
  // long low wing with a loggia of arches
  b.box(-15.4, 2.2, 0.6, 14, 6.6, 8.4, stone, 1);
  gable(-15.4, 5.5, 0.6, 14, 8.4, 2.5);
  for (const x of [-20, -16.9, -13.8, -10.7]) {
    b.box(x, 1.3, 4.82, 2.0, 2.6, 0.14, glass, 3, M.lamps * 0.8);
    b.at(x, 2.6, 4.75, 0, Math.PI / 2, 0).lathe(0, 0, 0, [[0.01, 0.14], [1.0, 0.14]], 14, glass, 3, M.lamps * 0.8, Math.PI, Math.PI);
    b.home();
  }
  // barn across the yard, a wall, a well
  b.box(25.5, 1.9, 6, 12, 5.2, 7.4, pale, 1);
  gable(25.5, 4.4, 6, 12, 7.4, 2.3);
  b.box(25.5, 1.5, 9.75, 2.8, 3.0, 0.14, wood, 5);
  b.box(4, 0.2, 13.5, 30, 1.5, 0.6, pale, 1);
  b.box(-16, 0.2, 13.5, 6, 1.5, 0.6, pale, 1);
  b.lathe(-6, -0.4, 10.5, [[0.9, 0], [0.9, 1.1], [0.7, 1.1], [0.7, 0.2]], 12, pale, 1);
  return b.geometry();
}

function houseMaterial(atmo, lights, M) {
  return new THREE.ShaderMaterial({
    name: 'HillFarm',
    uniforms: { ...atmo.uniforms, ...lights, uLamp: { value: new THREE.Color(...lin('#ffb050', 3.2)) } },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vNo; varying vec3 vW; varying vec3 vView;
      void main() {
        vCol = color; vInfo = aInfo; vO = position; vNo = normal;
        mat4 m = modelMatrix * instanceMatrix;
        vec4 w = m * vec4(position, 1.0);
        vW = w.xyz;
        vN = mat3(m) * normal;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform vec3 uLamp;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vNo; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0));
        vec3 alb = vCol;
        float px = max(length(fwidth(vO)), 1e-4);
        if (vInfo.x > 0.5 && vInfo.x < 1.5) {
          float u = abs(vNo.x) > 0.5 ? vO.z : vO.x;
          vec2 q = vec2(u * 1.5 + 0.5 * floor(vO.y * 2.6), vO.y * 2.6);
          vec2 f = abs(fract(q) - 0.5);
          float joint = smoothstep(0.38, 0.5, max(f.x, f.y)) * (1.0 - smoothstep(0.1, 0.35, px));
          float bare = smoothstep(0.42, 0.62, dsNoise(vec2(u, vO.y) * 0.33 + 4.0));
          alb *= mix(1.0, (0.72 + 0.5 * dsHash12(floor(q))) * (1.0 - 0.35 * joint), 0.25 + 0.6 * bare);
          alb *= 0.8 + 0.4 * dsNoise(vec2(u * 0.5, vO.y * 0.16) + 9.0);
          alb *= 0.72 + 0.28 * smoothstep(-0.5, 2.5, vO.y);
        } else if (vInfo.x < 2.5 && vInfo.x > 1.5) {
          vec3 e = cross(vNo, vec3(0.0, 1.0, 0.0));
          e /= max(length(e), 1e-3);
          float c = dot(vO, e) * 3.4;
          float near = 1.0 - smoothstep(0.12, 0.4, px);
          alb *= 1.0 + 0.32 * near * cos(c * 6.2832);
          alb *= 0.7 + 0.6 * dsHash12(vec2(floor(c), floor(vO.y * 4.0)));
          alb = mix(alb, vec3(0.42, 0.33, 0.2), 0.4 * smoothstep(0.5, 0.8, dsNoise(vO.xz * 0.6)));
        } else if (vInfo.x > 4.5) {
          alb *= 0.8 + 0.3 * step(0.4, fract(vO.y * 5.0));
        }
        float d = max(dot(N, uSunDir), 0.0);
        vec3 col = alb * (uSunLight * d * cloudShadow(vW.xz) + uSkyLight * (0.6 + 0.4 * N.y) + uBounce * (1.0 - N.y) * 1.4);
        if (vInfo.x > 2.5 && vInfo.x < 3.5) {
          vec3 rd = normalize(vW - cameraPosition);
          col += atmoBase(reflect(rd, N)) * 0.12;
          col = mix(col, uLamp * (0.7 + 0.5 * dsNoise(vO.xy * 1.3)), clamp(vInfo.y, 0.0, 1.0));
        }
        gl_FragColor = vec4(atmoFog(col, vView), 1.0);
      }`,
  });
}

// Mist lying in the folds: level sheets that thin out wherever the ground comes up through them.
function foldLevel(rough) {
  // the height that a third of the middle distance lies below
  const h = [];
  for (let z = -330; z > -1300; z -= 40) for (let x = -700; x <= 700; x += 50) h.push(rough(x, z));
  return h.sort((a, b) => a - b)[Math.floor(h.length * 0.34)];
}

function mistSheets(atmo, { level, rough, opacity, tint, CO }) {
  const res = 256, lo = -40, range = 100;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) data[j * res + i] = Math.round(clamp((rough(CO.x + ((i + 0.5) / res) * CO.size, CO.z + ((j + 0.5) / res) * CO.size) - lo) / range, 0, 1) * 255);
  const ground = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  ground.magFilter = ground.minFilter = THREE.LinearFilter;
  ground.needsUpdate = true;
  const pos = [], lay = [];
  [-7, -3.5, 0, 3.5, 7].forEach((dy, k) => {
    const y = level + dy;
    const [x0, x1, z0, z1] = [CO.x + 40, CO.x + CO.size - 40, CO.z + 40, -60];
    for (const [x, z] of [[x0, z1], [x1, z1], [x1, z0], [x0, z1], [x1, z0], [x0, z0]]) { pos.push(x, y, z); lay.push(k); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
  const material = new THREE.ShaderMaterial({
    name: 'HillMist',
    uniforms: { ...atmo.uniforms, uGroundMap: { value: ground }, uArea: { value: new THREE.Vector4(CO.x, CO.z, CO.size, range) }, uOpacity: { value: opacity }, uTint: { value: new THREE.Color(...tint) } },
    vertexShader: /* glsl */ `
      attribute float aLayer;
      varying vec3 vW; varying vec3 vView; varying float vLayer;
      void main() {
        vW = position; vLayer = aLayer;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform sampler2D uGroundMap; uniform vec4 uArea; uniform float uOpacity; uniform vec3 uTint;
      varying vec3 vW; varying vec3 vView; varying float vLayer;
      void main() {
        float ground = texture2D(uGroundMap, (vW.xz - uArea.xy) / uArea.z).r * uArea.w - 40.0;
        float depth = smoothstep(0.0, 11.0, vW.y - ground);
        vec2 p = vW.xz * vec2(0.0058, 0.0075) + vLayer * 3.7;
        vec2 drift = vec2(-0.022, 0.006) * uTime;
        float n = dsNoise(p + drift) * 0.55 + dsNoise(p * 2.7 + drift * 1.6) * 0.3 + dsNoise(p * 7.0 + drift * 2.4) * 0.15;
        float dist = length(vView);
        float a = smoothstep(0.22, 0.75, n) * depth * uOpacity * 0.62;
        a *= smoothstep(300.0, 520.0, dist) * (1.0 - smoothstep(1800.0, 3400.0, dist));
        if (a < 0.003) discard;
        vec3 rd = (vW - cameraPosition) / max(dist, 1e-3);
        float sd = max(dot(rd, uSunDir), 0.0);
        vec3 col = mix(atmoBase(normalize(vec3(rd.x, 0.05, rd.z))), uTint, 0.55) * (0.8 + 0.35 * n) + uSunColor * 0.4 * pow(sd, 5.0);
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1005;
  return mesh;
}

// A thin thread of smoke leaning away on the breeze.
function chimneySmoke(atmo, at, color) {
  const n = 26;
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('aK', new THREE.InstancedBufferAttribute(new Float32Array(Array.from({ length: n }, (_, i) => i / n)), 1));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'ChimneySmoke',
    uniforms: { ...atmo.uniforms, uAt: { value: new THREE.Vector3(...at) }, uCol: { value: new THREE.Color(...color) } },
    vertexShader: /* glsl */ `
      attribute float aK;
      uniform float uTime; uniform vec3 uAt;
      varying vec2 vQ; varying float vA; varying float vS; varying vec3 vView;
      void main() {
        float k = fract(aK + uTime * 0.028);
        vec3 p = uAt + vec3(-16.0 * k * k - 5.0 * k + sin(k * 9.0 + uTime * 0.3) * 1.6 * k, 13.0 * k, 3.0 * k);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        mv.xy += position.xy * (0.9 + 7.0 * k);
        vQ = position.xy * 2.0; vS = aK * 37.0; vView = mv.xyz;
        vA = 0.4 * smoothstep(0.0, 0.06, k) * pow(max(1.0 - k, 0.0), 1.6);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uCol;
      varying vec2 vQ; varying float vA; varying float vS; varying vec3 vView;
      void main() {
        float n = dsNoise(vQ * 1.7 + vS);
        float a = vA * (1.0 - smoothstep(0.1, 1.0, length(vQ) + (n - 0.5) * 0.5));
        if (a < 0.004) discard;
        gl_FragColor = vec4(atmoFog(uCol * (0.8 + 0.35 * n), vView), a);
      }`,
    transparent: true,
    depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1006;
  return mesh;
}

// The bow stands opposite the sun, 42 degrees from the point the shadows run to.
function rainbow(atmo, sunDir) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    name: 'Rainbow',
    uniforms: { uSun: { value: sunDir.clone() }, uInv: { value: new THREE.Matrix4() } },
    vertexShader: /* glsl */ `
      varying vec2 vQ;
      void main() { vQ = position.xy; gl_Position = vec4(position.xy, 0.999995, 1.0); }`,
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uSun; uniform mat4 uInv;
      varying vec2 vQ;
      void main() {
        vec4 v = uInv * vec4(vQ, 1.0, 1.0);
        vec3 rd = normalize(v.xyz / max(abs(v.w), 1e-6) * sign(v.w));
        float ang = acos(clamp(dot(rd, -uSun), -0.9999, 0.9999)) * 57.29578;
        float k = (ang - 40.3) / 2.2; // violet inside, red outside
        vec3 c = vec3(smoothstep(0.35, 0.8, k) + 0.35 * (1.0 - smoothstep(0.02, 0.22, abs(k - 0.06))), 1.0 - smoothstep(0.0, 0.36, abs(k - 0.5)), 1.0 - smoothstep(0.0, 0.34, abs(k - 0.2)));
        float band = smoothstep(-0.05, 0.12, k) * (1.0 - smoothstep(0.86, 1.05, k));
        vec3 inside = vec3(0.05) * (1.0 - smoothstep(-0.3, 0.1, k)) * smoothstep(-16.0, 0.0, k);
        gl_FragColor = vec4((c * band * 0.17 + inside) * smoothstep(-0.02, 0.1, rd.y + 0.05), 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1002;
  mesh.onBeforeRender = (r, s, cam) => {
    // direction only: undo the projection and the camera's turn
    const m = cam.matrixWorld.clone().setPosition(0, 0, 0);
    mesh.material.uniforms.uInv.value.multiplyMatrices(m, cam.projectionMatrixInverse);
  };
  return mesh;
}
