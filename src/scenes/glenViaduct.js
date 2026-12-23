import * as THREE from 'three';
import { ATMO_GLSL, FOG_LINE, NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { boulder, createStalks, foliageMaterial, frondPlant, leafyTree, plant, withSurface } from '../flora.js';
import { withSway } from '../natureKit.js';
import { clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A long stone viaduct bends across a highland glen, and a small steam train goes over it, trailing
// its smoke. The arches throw their true shadow: every sunlit point on the ground looks back along
// the light to see whether it meets a pier, a parapet or the train.

const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  // August: the heather is out, and the sun comes and goes
  heather: {
    az: [97, 101], el: [25, 28], zenith: '#2f6cb4', horizon: '#dbe6ea', ground: '#4a4a3c', sun: '#ffe2b0', sunK: 3.7, sky: '#93b2de', skyK: 0.62, bounce: '#8a7a58', cloudShade: 0.72,
    skyCurve: 0.55, glow: [0.2, 9, 0, 0.8], horizonGlow: 0.15, fog: [0.00034, 0.004, '#bccde0', 0.55], mist: 0,
    clouds: { cover: 0.56, scale: 1.15, lit: ['#ffffff', 1.4], shade: '#8492ac', opacity: 0.95, height: 0.2 },
    heather: ['#55324c', '#9a6288'], bracken: ['#54601f', '#967430'], grass: ['#55662a', '#98944a'], birch: ['#3a4a1a', '#7c8c30', '#c0b04a'], smoke: '#ffffff', lamps: 0,
    exposure: 0.78, bloom: [0.2, 0.4, 1.8], god: 0, grade: { contrast: 1.12, saturation: 1.08, lift: '#080c18', gain: '#fffaf2' },
  },
  // early, with the glen still full of mist and the sun coming in under the arches
  mist: {
    az: [40, 45], el: [8.5, 10], zenith: '#5a86bc', horizon: '#ffd9a6', ground: '#4a463e', sun: '#ffc680', sunK: 4.2, sky: '#a0b4d4', skyK: 0.62, bounce: '#b09470', cloudShade: 0.25,
    skyCurve: 0.5, glow: [0.6, 7, 40, 0.9], horizonGlow: 0.6, fog: [0.0008, 0.012, '#ccd0dc', 0.6], mist: 1, mistCol: '#ffe6c4', mistK: 1.15,
    clouds: { cover: 0.36, scale: 1.4, lit: ['#ffeacc', 1.2], shade: '#a4acc4', opacity: 0.8, height: 0.18 },
    heather: ['#5c3450', '#9c6088'], bracken: ['#6c5420', '#b47c34'], grass: ['#5c6428', '#a89c50'], birch: ['#4c4a1a', '#a08a30', '#e0b84c'], smoke: '#fff2e0', lamps: 0.3,
    exposure: 0.82, bloom: [0.3, 0.55, 1.6], god: 0.32, grade: { contrast: 1.12, saturation: 1.08, lift: '#0c0c14', gain: '#fffaf0' },
  },
  // the gloaming: last colour in the west, lamps in the carriages, fireglow on the smoke
  gloaming: {
    az: [22, 27], el: [2.8, 3.6], zenith: '#1a3474', horizon: '#ff9c6c', ground: '#262a40', sun: '#ff9460', sunK: 2.2, sky: '#6484c4', skyK: 0.86, bounce: '#6c6484', cloudShade: 0.15,
    skyCurve: 0.36, glow: [0.7, 9, 24, 1.0], horizonGlow: 0.5, fog: [0.0007, 0.009, '#7484b4', 0.65], mist: 0.75, mistCol: '#a8a4cc', mistK: 0.85,
    clouds: { cover: 0.42, scale: 1.2, lit: ['#ffa47c', 1.2], shade: '#46548c', opacity: 0.9, height: 0.14 },
    heather: ['#483454', '#80588a'], bracken: ['#4c4824', '#8c6c38'], grass: ['#3c4c2c', '#7c8450'], birch: ['#2c3a20', '#5c6a34', '#98904c'], smoke: '#c8c4e0', lamps: 1,
    exposure: 1.0, bloom: [0.4, 0.55, 1.2], god: 0.25, grade: { contrast: 1.1, saturation: 1.1, lift: '#0a0c26', gain: '#fff6f0' },
  },
  // deep winter, a clear cold morning
  winter: {
    az: [92, 96], el: [13, 15], zenith: '#3f78c4', horizon: '#ffdcc4', ground: '#6a7894', sun: '#ffd0a0', sunK: 2.6, sky: '#88aee8', skyK: 0.7, bounce: '#9cacc8', cloudShade: 0.3,
    skyCurve: 0.45, glow: [0.3, 8, 0, 0.8], horizonGlow: 0.35, fog: [0.0005, 0.006, '#c4d2ea', 0.6], mist: 0.35, mistCol: '#eaf0ff', mistK: 1,
    clouds: { cover: 0.36, scale: 1.4, lit: ['#ffeadc', 1.2], shade: '#9cacd0', opacity: 0.8, height: 0.18 }, snow: 1,
    heather: ['#403432', '#6e5850'], bracken: ['#6a4a2a', '#9c6c3c'], grass: ['#7c7454', '#b0a47c'], birch: ['#5a4640', '#7c625a', '#a0867c'], smoke: '#ffffff', lamps: 0.35,
    exposure: 0.8, bloom: [0.22, 0.45, 1.8], god: 0, grade: { contrast: 1.12, saturation: 1.1, lift: '#081026' },
  },
};

// The line: straight, then a long bend about C. Angles run anticlockwise from +x (so -z is 90 degrees).
const C = [48, -38], R = 112, DECK = 32;
const TH0 = (42 * Math.PI) / 180, TH1 = (173 * Math.PI) / 180, SPANS = 18, STEP = (TH1 - TH0) / SPANS;
const SPAN = STEP * R, HALF = 5.55, SPRING = DECK - 9.6, WIDE = 2.7;
const polar = (th, r) => [C[0] + Math.cos(th) * r, C[1] - Math.sin(th) * r];
const LEAD = 50, SPEED = 8.4;
const START = TH0 - 0.04;
// position and heading at a distance s along the line
const along = (s) => {
  if (s < LEAD) {
    const [x, z] = polar(START, R), l = LEAD - s;
    return [x + Math.sin(START) * l, z + Math.cos(START) * l, Math.atan2(Math.cos(START), -Math.sin(START))];
  }
  const th = START + (s - LEAD) / R;
  const [x, z] = polar(th, R);
  return [x, z, Math.atan2(Math.cos(th), -Math.sin(th))];
};

const LIGHT_GLSL = /* glsl */ `
  uniform vec3 uSunLight; uniform vec3 uSkyLight; uniform vec3 uBounce;
  uniform float uCloudShade;
  uniform vec2 uTrain; // the angles of the train's two ends
  float cloudShadow(vec2 p) {
    vec2 q = p * 0.0026 + vec2(uTime * 0.011, uTime * 0.004);
    float n = dsNoise(q) * 0.62 + dsNoise(q * 2.2 + 5.0) * 0.38;
    return 1.0 - uCloudShade * smoothstep(0.46, 0.64, n);
  }
  float lineSolid(vec2 d, float y, float soft) {
    float th = atan(-d.y, d.x);
    if (th < -0.5) th += 6.283185;
    float m = 0.0;
    if (th > ${TH0.toFixed(4)} && th < ${TH1.toFixed(4)}) {
      float x = (fract((th - ${TH0.toFixed(4)}) / ${STEP.toFixed(5)}) - 0.5) * ${SPAN.toFixed(3)};
      float up = max(y - ${SPRING.toFixed(2)}, 0.0);
      float open = ${HALF.toFixed(2)} - length(vec2(x, up));
      m = (1.0 - smoothstep(-soft, soft, open)) * (1.0 - smoothstep(-soft, soft, y - ${(DECK + 0.7).toFixed(2)}));
    }
    if (th > uTrain.x && th < uTrain.y) m = max(m, smoothstep(${(DECK - 0.5).toFixed(1)}, ${DECK.toFixed(1)}, y) * (1.0 - smoothstep(${(DECK + 4.4).toFixed(1)}, ${(DECK + 4.9).toFixed(1)}, y)));
    return m;
  }
  float lineShadow(vec3 p, float from) {
    vec2 d = p.xz - vec2(${C[0].toFixed(1)}, ${C[1].toFixed(1)});
    vec2 l = uSunDir.xz;
    float a = max(dot(l, l), 1e-4);
    float b = dot(d, l);
    float m = 0.0;
    for (int i = 0; i < 3; i++) {
      float r = ${R.toFixed(1)} + (float(i) - 1.0) * 2.3;
      float disc = b * b - a * (dot(d, d) - r * r);
      if (disc <= 0.0) continue;
      float q = sqrt(disc);
      for (int k = 0; k < 2; k++) {
        float t = (-b + (k == 0 ? -q : q)) / a;
        if (t < from) continue;
        float y = p.y + uSunDir.y * t;
        if (y < ${(DECK + 6).toFixed(1)}) m = max(m, lineSolid(d + l * t, y, 0.12 + t * 0.008));
      }
    }
    return 1.0 - m;
  }
`;

// the burn: it comes down the glen, slips under the arches and away to the right
const soft = (x) => 0.5 * (x + Math.sqrt(x * x + 900));
const burnX = (z) => 18 + 0.6 * (soft(z + 150) - 13) + 0.1 * soft(-z - 150) + 13 * Math.sin(z * 0.031 + 1) + 5 * Math.sin(z * 0.083);
const BURN_GLSL = /* glsl */ `
  float softPlus(float x) { return 0.5 * (x + sqrt(x * x + 900.0)); }
  float burnX(float z) { return 18.0 + 0.6 * (softPlus(z + 150.0) - 13.0) + 0.1 * softPlus(-z - 150.0) + 13.0 * sin(z * 0.031 + 1.0) + 5.0 * sin(z * 0.083); }
`;

export default {
  id: 'glen-viaduct',
  title: 'Glen Viaduct',
  subtitle: 'A steam train crossing tall stone arches above the heather',
  swatch: ['#a8548c', '#8a9a48'],
  seed: 2,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const M = MOODS[rng.pick(['heather', 'mist', 'gloaming', 'winter'])];
    const L = sunDirection(rng.range(...M.az), rng.range(...M.el));
    const flat = Math.hypot(L.x, L.z);
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir: L, sunColor: [M.sun, 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]], noise: [0.3, 0.003, 0.006, 0.002] },
      clouds: { ...M.clouds, wind: [0.004, 0.0014] }, stars: M.lamps === 1 ? 0.35 : 0,
    });
    const lights = {
      uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(M.sky, M.skyK)) },
      uBounce: { value: new THREE.Color(...lin(M.bounce, 0.2)) },
      uCloudShade: { value: M.cloudShade },
      uTrain: { value: new THREE.Vector2(0, 0) },
    };
    const light = { sunDir: L, sun: lin(M.sun, M.sunK * 0.7), sky: lin(M.sky, M.skyK), ground: lin(M.bounce, 0.16) };

    // ----------------------------------------------------------------------------------- the glen
    const ox = rng.range(0, 50);
    const wild = (x, z) => {
      const d = x - burnX(z), a = Math.abs(d);
      const dist = Math.hypot(x, z);
      const floor = 1.2 * smoothstep(2.5, 9, a) + (4 * fbm2(noise, x / 46, z / 46 + ox, 3) + 1.5) * smoothstep(8, 40, a);
      const near = 1 - smoothstep(230, 420, -z);
      const side = (d < 0 ? 32 * smoothstep(18, 140, a) : 35 * smoothstep(22, 100, a)) * near;
      // great soft hills on both sides, folded where the burns run off them
      const up = smoothstep(90, 760, a) * smoothstep(0, 260, dist - 60);
      const fold = Math.abs(noise.noise(x / 170 + ox, z / 210)) * 26 + 5 * noise.noise(x / 38, z / 38);
      let h = floor + side + up * (105 + 130 * (0.5 + 0.5 * noise.noise(x / 430 + 8, z / 520 + ox)) + fold);
      const far = smoothstep(700, 2600, dist) * smoothstep(120, 1000, a);
      h += far * (90 + 520 * ridged2(noise, x / 2300 + ox, z / 2100, 5));
      // beyond the bend the glen opens on a loch
      h -= 6 * smoothstep(560, 700, -z) * (1 - smoothstep(120, 260, a));
      return h;
    };
    const height = (x, z) => {
      let h = wild(x, z);
      const kx = x / 46, kz = (z - 16) / 34;
      h += (39.5 - h) * Math.exp(-(kx * kx + kz * kz) * 1.1) * smoothstep(-60, 0, z);
      const dx = x - C[0], dz = z - C[1];
      let off = Math.abs(Math.hypot(dx, dz) - R);
      let th = Math.atan2(-dz, dx);
      if (th < -0.5) th += Math.PI * 2;
      let run = th > TH0 && th < TH1 ? 0 : 1;
      if (th <= START) {
        // the straight before the bend
        const [px, pz] = polar(START, R);
        const u = (x - px) * Math.sin(START) + (z - pz) * Math.cos(START);
        if (u > 0) { off = Math.abs((x - px) * Math.cos(START) - (z - pz) * Math.sin(START)); run = 1; }
      }
      if (run && off < 24) h = lerp(DECK - 0.7, h, smoothstep(4, 24, off));
      else if (off < 9) h = lerp(Math.min(h, DECK - 2.5), h, smoothstep(4, 9, off));
      return h;
    };
    const CO = { n: 330, size: 4600, x: -2300, z: -4200 };
    const coarse = new Float32Array(CO.n * CO.n);
    for (let j = 0; j < CO.n; j++) for (let i = 0; i < CO.n; i++) coarse[j * CO.n + i] = wild(CO.x + (i / (CO.n - 1)) * CO.size, CO.z + (j / (CO.n - 1)) * CO.size);
    const rough = (x, z) => {
      const u = clamp(((x - CO.x) / CO.size) * (CO.n - 1), 0, CO.n - 1.001), v = clamp(((z - CO.z) / CO.size) * (CO.n - 1), 0, CO.n - 1.001);
      const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * CO.n + i;
      return (coarse[k] * (1 - a) + coarse[k + 1] * a) * (1 - b) + (coarse[k + CO.n] * (1 - a) + coarse[k + CO.n + 1] * a) * b;
    };
    const sunAt = (x, z, h) => {
      let s = 1;
      for (let t = 30; t < 1500; t *= 1.24) {
        s = Math.min(s, 0.5 + ((h + 4 + (t * L.y) / flat - rough(x + (L.x / flat) * t, z + (L.z / flat) * t)) * 7) / t);
        if (s <= 0) return 0;
      }
      return Math.min(1, s);
    };
    {
      const A = 200, K = LITE ? 175 : 200, n = (A + 1) * (K + 1);
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), lit = new Float32Array(n), idx = new Uint32Array(A * K * 6);
      let q = 0;
      for (let j = 0; j <= K; j++) {
        const r = j / K < 0.62 ? 4 + 330 * Math.pow(j / K / 0.62, 1.7) : 334 * Math.pow(8500 / 334, (j / K - 0.62) / 0.38);
        for (let i = 0; i <= A; i++) {
          const a = lerp(-1.2, 1.2, i / A), k = j * (A + 1) + i, x = Math.sin(a) * r, z = 24 - Math.cos(a) * r;
          pos.set([x, height(x, z), z], k * 3);
          if (j < K && i < A) { idx.set([k, k + 1, k + A + 1, k + 1, k + A + 2, k + A + 1], q); q += 6; }
        }
      }
      const P = (i, j) => (clamp(j, 0, K) * (A + 1) + clamp(i, 0, A)) * 3;
      for (let j = 0; j <= K; j++) for (let i = 0; i <= A; i++) {
        const a = P(i - 1, j), b = P(i + 1, j), c = P(i, j - 1), d = P(i, j + 1), k = j * (A + 1) + i;
        const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], v = [pos[d] - pos[c], pos[d + 1] - pos[c + 1], pos[d + 2] - pos[c + 2]];
        const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...m) || 1;
        nor.set([m[0] / l, m[1] / l, m[2] / l], k * 3);
        lit[k] = sunAt(pos[k * 3], pos[k * 3 + 2], pos[k * 3 + 1]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('aSun', new THREE.BufferAttribute(lit, 1));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      const mesh = new THREE.Mesh(g, glenMaterial(atmo, lights, M));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    scene.add(loch(atmo, lights));

    // -------------------------------------------------------------------------- viaduct and train
    const stone = new THREE.Mesh(viaduct(height), railMaterial(atmo, lights, M, true));
    stone.frustumCulled = false;
    scene.add(stone);
    const rolling = railMaterial(atmo, lights, M, false);
    const engine = new THREE.Mesh(locomotive(), rolling);
    const rods = new THREE.Mesh(couplingRods(), rolling);
    const coachG = coach(rng, M);
    const COACHES = 5, BIG = 1.2, LEN = 13.6 * BIG;
    const cars = Array.from({ length: COACHES }, () => new THREE.Mesh(coachG, rolling));
    for (const m of [engine, rods, ...cars]) { m.scale.setScalar(BIG); m.frustumCulled = false; scene.add(m); }
    const TRAIN = 17.6 * BIG + COACHES * (LEN + 0.8);
    const TOTAL = LEAD + R * 2.36 + TRAIN;
    const FIRST = LEAD + R * 1.42 - 6 * SPEED; // where the engine is as the curtain goes up
    const headAt = (t) => (((FIRST + t * SPEED) % TOTAL) + TOTAL) % TOTAL;
    const place = (mesh, s) => {
      const [x, z, yaw] = along(Math.max(s, 0));
      mesh.position.set(x, DECK + 0.35, z);
      mesh.rotation.y = yaw;
    };

    // --------------------------------------------------------------------------------- the smoke
    const plume = smoke(atmo, lights, M, LITE ? 90 : 150);
    scene.add(plume.mesh);

    addUpdater((t) => {
      const head = headAt(t);
      place(engine, head - 6);
      place(rods, head - 6);
      const w = (head / (0.9 * BIG)) % 6.28318;
      rods.position.y += Math.sin(-w) * 0.4;
      const c = Math.cos(w) * 0.4, yaw = rods.rotation.y;
      rods.position.x += Math.cos(yaw) * c;
      rods.position.z -= Math.sin(yaw) * c;
      cars.forEach((m, i) => place(m, head - 17.6 * BIG - (i + 0.5) * (LEN + 0.8)));
      lights.uTrain.value.set(START + (head - TRAIN - LEAD) / R, START + (head - LEAD) / R);
      plume.update(t, headAt);
    });

    // ---------------------------------------------------------------------------- what grows here
    const dapple = (material) => {
      // plants near the line fall into its shadow, and the clouds' too
      const prev = material.onBeforeCompile, key = material.customProgramCacheKey();
      material.onBeforeCompile = (shader) => {
        prev(shader);
        Object.assign(shader.uniforms, lights);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <specularmap_pars_fragment>', `#include <specularmap_pars_fragment>\n${LIGHT_GLSL}`)
          .replace(FOG_LINE, `gl_FragColor.rgb *= 0.36 + 0.64 * cloudShadow(vWPos.xz) * lineShadow(vWPos, 0.5);\n${FOG_LINE}`);
      };
      material.customProgramCacheKey = () => `${key}-glen`;
      return material;
    };
    const sway = (key, amount, h = 1) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.9, height: h, key });
    const birch = [0, 1].map((i) => leafyTree({ rng, light, bark: lin(M.snow ? '#a89c98' : '#c8c0b4', 0.8), dark: lin(M.birch[0]), leaf: lin(M.birch[1]), tip: lin(M.birch[2]), cards: (i ? 120 : 420) * (M.snow ? 0.4 : 1), cardSize: (i ? 0.2 : 0.12) * (M.snow ? 0.8 : 1), limbs: i ? 3 : 6, puffs: i ? 7 : 12, puffSize: [0.08, 0.14], crown: { y: 0.58, r: 0.24, h: 0.42 }, fork: 0.24, trunk: 0.022, sides: 4, density: M.snow ? 2.5 : 6, droop: 0.5 }));
    const leaves = dapple(foliageMaterial(atmo, { shape: 'leaf', cells: M.snow ? 6 : 4, glow: lin(M.sun, 0.6), base: sway('glen-birch', 0.012) }));
    const trees = [[], []];
    for (let tries = 0; tries < 9000 && trees[1].length < (LITE ? 110 : 190); tries++) {
      const a = rng.range(-0.8, 0.8), r = 60 + 520 * Math.pow(rng.next(), 1.3), x = Math.sin(a) * r, z = 14 - Math.cos(a) * r;
      const d = Math.abs(x - burnX(z)), rail = Math.abs(Math.hypot(x - C[0], z - C[1]) - R);
      if (d < 7 || rail < 9 || (r < 95 && Math.abs(a) < 0.5)) continue;
      if (noise.noise(x / 60 + 3, z / 60) < (d < 26 ? 0.2 : 0.5)) continue;
      const near = r < 190;
      if (near && trees[0].length > 45) continue;
      trees[near ? 0 : 1].push({ x, z, k: rng.range(6, 11.5), w: rng.range(0.9, 1.2), yaw: rng.range(-0.5, 0.5), tint: rng.range(0.75, 1.15) });
    }
    trees.forEach((list, i) => scene.add(plant(birch[i], leaves, list, height, { rng, tilt: 0.05 })));

    const stones = [];
    for (let tries = 0; tries < 3000 && stones.length < 120; tries++) {
      const near = stones.length < 9;
      const z = near ? rng.range(-8, 8) : rng.range(-240, -10);
      const x = near ? rng.range(-1, 1) * (16 - z) * 0.8 : rng.next() < 0.6 ? burnX(z) + rng.range(-7, 7) : rng.range(-110, 170);
      if (Math.abs(Math.hypot(x - C[0], z - C[1]) - R) < 6 || (near && Math.abs(x) < 2.5)) continue;
      stones.push({ x, z, k: near ? rng.range(0.5, 1.4) : rng.range(0.7, 3.2), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.8, 1.15) });
    }
    const rock = boulder({ rng, noise, light, stone: lin('#8c8a86'), stoneDark: lin('#46464a'), moss: M.snow ? lin('#eef3ff') : lin('#7a7c46'), mossFrom: M.snow ? 0.35 : 0.62, detail: 3 });
    scene.add(plant(rock, dapple(withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'glen-stone', code: 'diffuseColor.rgb *= 0.6 + 0.8 * dsNoise3(vWPos * 6.0);' })), stones, height, { rng, sink: 0.14, tilt: 0.25 }));

    // heather in tussocks, bents of grass between them, and bracken turning
    const gust = [0.8, 0.35, 0.16, 1.1];
    const hA = lin(M.heather[0], 1.1), hB = lin(M.heather[1], 1.15), gA = lin(M.grass[0], 1.2), gB = lin(M.grass[1], 1.25);
    const ling = [], bents = [];
    const spots = LITE ? 6500 : 17000;
    for (let tries = 0; tries < 90000 && ling.length + bents.length < spots; tries++) {
      const z = 12.6 - 34 * Math.pow(rng.next(), 1.7), depth = 17 - z, x = rng.range(-1, 1) * (5.5 + depth * 0.95);
      const patch = noise.noise(x / 6 + ox, z / 6) + 0.45 * noise.noise(x / 1.6, z / 1.6 + ox);
      const g = rng.range(0, 6.283), y = height(x, z) - 0.02;
      if (patch > -0.12) {
        // each tussock is a dome of many small sprigs
        for (let k = 0; k < 5; k++) {
          const a = rng.range(0, 6.283), r = 0.26 * Math.sqrt(rng.next());
          ling.push({ x: x + Math.cos(a) * r, y: y + 0.04 * (1 - r * 4), z: z + Math.sin(a) * r, seed: rng.next(), lx: Math.cos(a) * r * 2.4, lz: Math.sin(a) * r * 2.4, h: rng.range(0.16, 0.34), w: 0.011 + depth * 0.0004, c: mix3(M.snow && rng.next() < 0.3 ? lin('#dfe6f4') : hA, hB, rng.next()) });
        }
      } else for (let k = 0; k < 4; k++) bents.push({ x: x + rng.range(-0.2, 0.2), y, z: z + rng.range(-0.2, 0.2), seed: rng.next(), lx: Math.cos(g) * 0.4, lz: Math.sin(g) * 0.4, h: rng.range(0.25, 0.6), w: 0.0085 + depth * 0.0004, c: mix3(gA, gB, rng.next()) });
    }
    const tuss = tussock(rng, light, M);
    const domes = [];
    for (let tries = 0; tries < 9000 && domes.length < (LITE ? 110 : 205); tries++) {
      const z = 12.2 - 34 * Math.pow(rng.next(), 1.3), depth = 17 - z, x = rng.range(-1, 1) * (5 + depth * 0.95);
      if (noise.noise(x / 6 + ox, z / 6) < -0.05 || domes.some((o) => Math.hypot(o.x - x, o.z - z) < 0.75)) continue;
      domes.push({ x, z, k: rng.range(0.75, 1.5), w: rng.range(1, 1.3), yaw: rng.range(-0.5, 0.5), tint: rng.range(0.75, 1.2) });
    }
    scene.add(plant(tuss, dapple(foliageMaterial(atmo, { shape: 'spray', teeth: 7, glow: lin(M.sun, 0.4), base: sway('glen-ling', 0.012, 0.4) })), domes, height, { rng, tilt: 0.1, sink: 0.06 }));
    const near = { atmo, sun: lin(M.sun, M.sunK * 0.62), sky: lin(M.sky, M.skyK * 1.15), gust };
    const sprigs = createStalks({ ...near, spots: ling, kind: 'lavender', foot: lin(M.snow ? '#5a5048' : '#4a5a2c'), segments: 1, glow: 0.9 });
    const grass = createStalks({ ...near, spots: bents, foot: gA.map((v) => v * 0.85), glow: 1, facing: 0.6 });
    scene.add(sprigs.object, grass.object);
    addUpdater(sprigs.update);
    addUpdater(grass.update);
    const fern = frondPlant({ rng, light: { ...light, sun: lin(M.sun, M.sunK * 0.45) }, dark: lin(M.bracken[0]), leaf: lin(M.bracken[1]), fronds: 8, rings: 2, width: 0.15, steps: 4, rise: [0.6, 1.2] });
    const ferns = [];
    for (let tries = 0; tries < 4000 && ferns.length < (LITE ? 60 : 130); tries++) {
      const z = rng.range(-26, 9), x = rng.range(-1, 1) * (6 + (16 - z) * 0.95);
      if (noise.noise(x / 9 + 30, z / 9) < 0.15 || (Math.abs(x) < 3 && z > 4)) continue;
      ferns.push({ x, z, k: rng.range(0.5, 1.0), yaw: rng.range(0, 6.28), tint: rng.range(0.8, 1.2) });
    }
    scene.add(plant(fern, dapple(foliageMaterial(atmo, { shape: 'spray', teeth: 15, glow: lin(M.sun, 0.7), base: sway('glen-fern', 0.03) })), ferns, height, { rng, tilt: 0.15 }));

    if (M.mist) scene.add(glenMist(atmo, M, rough, CO));
    scene.add(createBirds(atmo, { rng, count: 7, center: [30, -150], radius: [30, 80], height: [58, 84], span: [1.4, 2.2], speed: [6, 9], color: lin('#1c2024', 0.7), beat: 0.35 }));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.god ? { strength: M.god, threshold: 3.0, tint: M.sun } : null, vignette: 0.36, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const x = Math.sin(t * 0.032) * 5, z = 15.5 + Math.sin(t * 0.021 + 1) * 1.2;
        pos.set(x, height(x, z) + 2.5 + tall * 1.2 + Math.sin(t * 0.05) * 0.12, z);
        target.set(lerp(10, -14, tall) + Math.sin(t * 0.025) * 5, lerp(27, 25, tall), -120);
      },
    };
  },
};

// A mound of heather about one unit across: hundreds of upright sprigs, green at the foot and in flower at the tip.
function tussock(rng, light, M) {
  const pos = [], nor = [], col = [], card = [];
  const foot = mix3(lin(M.heather[0], 0.4), lin('#2a3418'), 0.6), bloom = lin(M.heather[1], 1.05), pale = M.snow ? lin('#f0f4ff') : mix3(lin(M.heather[1], 1.7), [0.55, 0.45, 0.48], 0.35);
  for (let i = 0; i < 200; i++) {
    const a = rng.range(0, 6.283), f = Math.sqrt(rng.next()), y0 = 0.3 * Math.sqrt(Math.max(1 - f * f, 0)) * rng.range(0.75, 1.05);
    const c = Math.cos(a), s = Math.sin(a), at = [c * f * 0.42, y0 - 0.05, s * f * 0.42];
    const d = new THREE.Vector3(c * f * 0.9 + rng.range(-0.3, 0.3), 1 - 0.35 * f, s * f * 0.9 + rng.range(-0.3, 0.3)).normalize();
    const w = new THREE.Vector3(rng.range(-1, 1), 0.05, rng.range(-1, 1)).cross(d);
    if (w.lengthSq() < 1e-4) w.set(1, 0, 0);
    const l = rng.range(0.13, 0.22), h = rng.range(0.022, 0.034);
    w.normalize().multiplyScalar(h);
    const n = [c * f * 0.8, 0.75, s * f * 0.8], sun = Math.max(0, n[0] * light.sunDir.x + n[1] * light.sunDir.y + n[2] * light.sunDir.z) * 0.75 + 0.12;
    const seed = rng.next(), j = rng.range(0.7, 1.25), tip = mix3(bloom, pale, rng.next() * 0.55);
    for (const [x, e] of [[0, -1], [0, 1], [1, 1], [0, -1], [1, 1], [1, -1]]) {
      const alb = x ? tip : mix3(foot, bloom, 0.25);
      pos.push(at[0] + d.x * l * x + w.x * e, at[1] + d.y * l * x + w.y * e, at[2] + d.z * l * x + w.z * e);
      nor.push(...n);
      col.push(...alb.map((v, k) => v * j * (x ? 1 : 0.45) * (light.sun[k] * sun + light.sky[k] * 0.85)));
      card.push(x * 0.82, e * 0.5 + 0.5, seed);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(card, 3));
  return g;
}

function glenMaterial(atmo, lights, M) {
  const col = (h, k = 1) => ({ value: new THREE.Color(...lin(h, k)) });
  return new THREE.ShaderMaterial({
    name: 'GlenGround',
    uniforms: { ...atmo.uniforms, ...lights, uHa: col(M.heather[0]), uHb: col(M.heather[1]), uBa: col(M.bracken[0]), uBb: col(M.bracken[1]), uGa: col(M.grass[0]), uGb: col(M.grass[1]), uSnow: { value: M.snow ?? 0 } },
    vertexShader: /* glsl */ `
      attribute float aSun;
      varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSun;
      void main() { vW = position; vN = normal; vSun = aSun; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + BURN_GLSL + /* glsl */ `
      uniform vec3 uHa; uniform vec3 uHb; uniform vec3 uBa; uniform vec3 uBb; uniform vec3 uGa; uniform vec3 uGb; uniform float uSnow;
      varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSun;
      float turf(vec2 p) { return dsNoise(p * 0.55) * 0.5 + dsNoise(p * 1.5) * 0.3 + dsNoise(p * 4.1) * 0.2; }
      void main() {
        vec2 p = vW.xz;
        vec3 N = normalize(vN);
        float px = max(length(fwidth(p)), 1e-4);
        float dist = length(vView);
        // tussocks: they stand up in the low light, and melt together with distance
        float fine = 1.0 - smoothstep(0.35, 1.6, px);
        float h = mix(0.5, turf(p), 1.0 - smoothstep(0.8, 3.5, px));
        vec2 g = fine > 0.0 ? vec2(turf(p + vec2(0.25, 0.0)) - h, turf(p + vec2(0.0, 0.25)) - h) * 4.0 : vec2(0.0);
        float hills = dsNoise(p * 0.03) * 0.6 + dsNoise(p * 0.085) * 0.4;
        vec2 g2 = vec2(dsNoise(p * 0.06 + vec2(0.12, 0.0)) - dsNoise(p * 0.06), dsNoise(p * 0.06 + vec2(0.0, 0.12)) - dsNoise(p * 0.06)) * 2.2;
        g2 += vec2(dsNoise(p * 0.016 + vec2(0.15, 0.0)) - dsNoise(p * 0.016), dsNoise(p * 0.016 + vec2(0.0, 0.15)) - dsNoise(p * 0.016)) * 2.6 * smoothstep(200.0, 700.0, dist);
        vec3 B = normalize(N - vec3(g.x + g2.x, 0.0, g.y + g2.y) * vec3(0.42) * mix(0.5, 1.0, fine));
        float up = vW.y;
        // who grows where: grass by the water, bracken on the lower slopes, heather above
        float w1 = dsNoise(p * 0.011 + 4.0) * 0.55 + dsNoise(p * 0.037) * 0.3 + h * 0.15;
        float w2 = dsNoise(p * 0.017 + 40.0) * 0.6 + dsNoise(p * 0.06 + 9.0) * 0.4;
        vec3 grass = mix(uGa, uGb, 0.2 + 0.8 * dsNoise(p * 0.09 + 2.0)) * (0.62 + 0.7 * h);
        vec3 ling = mix(uHa, uHb, smoothstep(0.3, 0.75, h * 0.6 + hills * 0.4)) * (0.5 + 0.85 * h);
        vec3 brack = mix(uBa, uBb, smoothstep(0.3, 0.7, w2 * 0.5 + h * 0.5)) * (0.5 + 0.9 * h);
        vec3 alb = mix(grass, ling, smoothstep(0.44, 0.56, w1 + 0.05 * smoothstep(5.0, 30.0, up)));
        alb = mix(alb, brack, smoothstep(0.55, 0.66, w2) * 0.9);
        float steep = 1.0 - smoothstep(0.62, 0.8, N.y + (hills - 0.5) * 0.35);
        float crag = max(steep, smoothstep(0.7, 0.78, dsNoise(p * 0.05 + 70.0) * 0.6 + dsNoise(p * 0.21) * 0.4) * smoothstep(20.0, 60.0, up));
        vec3 rock = vec3(0.23, 0.22, 0.21) * (0.55 + 0.9 * dsNoise3(vW * vec3(0.3, 0.6, 0.3)));
        alb = mix(alb, rock, crag);
        // under your feet: moss, old stems and peat between the tussocks
        float close = 1.0 - smoothstep(18.0, 46.0, dist);
        alb = mix(alb, uGa * 0.8, close * 0.6);
        alb *= mix(1.0, 0.2 + 0.75 * dsNoise(p * vec2(9.0, 7.0)) * dsNoise(p * 2.7 + 5.0) + 0.3 * h, close);
        float high = smoothstep(250.0, 520.0, up);
        alb = mix(alb, mix(vec3(0.25, 0.24, 0.17), rock, 0.5), high * 0.7);
        // snow lies thin on the tussocks, thick in the hollows
        float snow = uSnow * (1.0 - smoothstep(0.3, 0.62, h * 0.75 + 0.25 * w2 - 0.12 * smoothstep(40.0, 200.0, up))) * smoothstep(0.45, 0.72, N.y);
        snow = max(snow, uSnow * smoothstep(0.2, 0.9, px) * 0.85 * (1.0 - steep * 0.85) * smoothstep(0.1, 0.45, hills));
        alb = mix(alb, vec3(0.82, 0.86, 0.93), snow);
        float sun = vSun * cloudShadow(p);
        if (dist < 420.0) sun *= lineShadow(vW, 0.2);
        // the trackbed
        float off = abs(length(p - vec2(${C[0].toFixed(1)}, ${C[1].toFixed(1)})) - ${R.toFixed(1)});
        float bed = (1.0 - smoothstep(2.0, 3.2, off)) * smoothstep(${(DECK - 1.6).toFixed(1)}, ${(DECK - 0.9).toFixed(1)}, up) * (1.0 - smoothstep(${(DECK + 0.4).toFixed(1)}, ${(DECK + 1).toFixed(1)}, up));
        alb = mix(alb, vec3(0.2, 0.18, 0.165) * (0.6 + 0.8 * dsNoise(p * 7.0)), bed);
        float d = max(dot(B, uSunDir), 0.0);
        vec3 V = vView / max(dist, 1e-3);
        vec3 col = alb * (uSunLight * d * sun + uSkyLight * (0.55 + 0.45 * B.y) * (0.6 + 0.55 * h) + uBounce * (1.0 - 0.6 * B.y));
        // the burn, peat-brown and broken over its stones
        float b = abs(p.x - burnX(p.y)) + 1.6 * (dsNoise(p * 0.3) - 0.5);
        float water = (1.0 - smoothstep(2.6, 3.0 + px, b)) * step(p.y, 30.0);
        if (water > 0.0 && dist < 900.0) {
          vec3 rd = normalize(vW - cameraPosition);
          float r1 = dsNoise(p * vec2(1.4, 0.7) + vec2(0.0, -uTime * 1.3));
          float r2 = dsNoise(p * vec2(1.4, 0.7) + vec2(0.4, -uTime * 1.3));
          vec3 W = normalize(vec3((r2 - r1) * 0.5, 1.0, (r1 - 0.5) * 0.16));
          vec3 Q = reflect(rd, W);
          vec3 sky = atmoBase(normalize(vec3(Q.x, abs(Q.y) + 0.03, Q.z)));
          vec3 wc = mix(vec3(0.05, 0.032, 0.016) * (uSkyLight + uSunLight * sun * 0.4), sky, 0.25 + 0.5 * pow(1.0 - max(-rd.y, 0.0), 3.0));
          float foam = smoothstep(0.62, 0.8, dsNoise(p * vec2(1.1, 0.5) + vec2(0.0, -uTime * 1.6)) * 0.6 + dsNoise(p * 0.5) * 0.4);
          wc = mix(wc, (uSkyLight + uSunLight * sun * 0.5) * 0.75, foam * 0.75);
          col = mix(col, wc, water);
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

function loch(atmo, lights) {
  const g = new THREE.PlaneGeometry(1400, 2600);
  g.rotateX(-Math.PI / 2);
  g.translate(200, -0.6, -1900);
  return new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Loch',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: `varying vec3 vW; varying vec3 vView; void main() { vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + `uniform vec3 uSunLight;` + /* glsl */ `
      varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 rd = normalize(vW - cameraPosition);
        float w = dsNoise(vW.xz * vec2(0.02, 0.09) + uTime * 0.05);
        vec3 R = normalize(vec3(rd.x + (w - 0.5) * 0.05, abs(rd.y) + 0.03 + 0.1 * w, rd.z));
        vec3 col = atmoBase(R) * (0.62 + 0.3 * dsNoise(vW.xz * vec2(0.004, 0.02))) + uSunLight * 0.35 * pow(max(dot(R, uSunDir), 0.0), 40.0);
        gl_FragColor = vec4(atmoFog(col, vView), 1.0);
      }`,
  }));
}

// ------------------------------------------------------------------------------------------ masonry
// Kinds: 1 stone, 2 paint, 3 glass, 4 plain, 5 metal.
function viaduct(height) {
  const b = builder();
  const stone = lin('#a89a88'), pale = lin('#c2b49e'), dark = lin('#8a7c6c');
  const at = (th, r, y) => { const [x, z] = polar(th, r); return [x, y, z]; };
  // a panel on the inner (s = -1) or outer (s = 1) face between two angles
  const face = (a, c, ya0, ya1, yc0, yc1, s, out, color, k = 1) => {
    const r = R + s * (WIDE + out);
    const q = [at(a, r, ya0), at(c, r, yc0), at(c, r, yc1), at(a, r, ya1)];
    b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), color, k);
  };
  const N = 14;
  for (let i = 0; i < SPANS; i++) {
    const mid = TH0 + (i + 0.5) * STEP;
    const yOf = (u) => SPRING + Math.sqrt(Math.max(HALF * HALF - u * u, 0));
    for (let j = 0; j < N; j++) {
      const p0 = Math.PI * (1 - j / N), p1 = Math.PI * (1 - (j + 1) / N);
      const u0 = Math.cos(p0) * HALF, u1 = Math.cos(p1) * HALF, a = mid + u0 / R, c = mid + u1 / R, y0 = yOf(u0), y1 = yOf(u1);
      for (const s of [-1, 1]) {
        face(a, c, y0, DECK - 0.9, y1, DECK - 0.9, s, 0, stone);
        // the ring of voussoirs
        const k = 1 + 0.75 / HALF, v0 = mid + (u0 * k) / R, v1 = mid + (u1 * k) / R, r = R + s * (WIDE + 0.1);
        const q = [at(a, r, y0), at(c, r, y1), at(v1, r, SPRING + (y1 - SPRING) * k), at(v0, r, SPRING + (y0 - SPRING) * k)];
        b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), pale, 1);
      }
      b.quad(at(a, R + WIDE, y0), at(a, R - WIDE, y0), at(c, R - WIDE, y1), at(c, R + WIDE, y1), dark, 1);
    }
  }
  for (let i = 0; i <= SPANS; i++) {
    const th = TH0 + i * STEP, half = (SPAN / 2 - HALF) / R;
    const [gx, gz] = polar(th, R);
    const foot = Math.min(height(gx, gz), height(...polar(th, R + 3)), height(...polar(th, R - 3))) - 2;
    const thick = i % 6 === 3 ? 1 : 0; // every sixth pier is a stout one
    for (const s of [-1, 1]) face(th - half, th + half, SPRING, DECK - 0.9, SPRING, DECK - 0.9, s, thick * 0.5, stone);
    // the pier: battered, so it is wider at the foot
    const w = (y) => half * R + thick * 0.7 + (SPRING - y) * 0.022, dOut = (y) => WIDE + thick * 0.5 + (SPRING - y) * 0.022;
    const ring = (y, e = 0) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([p, q]) => at(th + (p * (w(y) + e)) / R, R + q * (dOut(y) + e), y));
    const wrap = (lo, hi, color) => {
      for (let k = 0; k < 4; k++) { const m = (k + 1) % 4; b.quad(lo[m], lo[k], hi[k], hi[m], color, 1); }
    };
    if (foot < SPRING) {
      wrap(ring(foot), ring(SPRING), stone);
      wrap(ring(SPRING - 0.45, 0.28), ring(SPRING + 0.1, 0.28), pale);
      const top = ring(SPRING + 0.1, 0.28), under = ring(SPRING - 0.45, 0.28);
      b.quad(top[1], top[0], top[3], top[2], pale, 1);
      b.quad(under[0], under[1], under[2], under[3], dark, 1);
      if (foot < 10) wrap(ring(foot, 0.7), ring(foot + 4.4, 0.55), dark);
    }
    if (thick) for (const s of [-1, 1]) {
      const [x, z] = polar(th, R + s * (WIDE + 0.55));
      b.at(x, 0, z, th).box(0, DECK - 0.1, 0, 1.6, 2.6, 3.4, stone, 1);
      b.box(0, DECK + 1.3, 0, 2.0, 0.35, 3.8, pale, 4);
      b.home();
    }
  }
  // string course, parapet and coping run on past the last arch on to the banks
  const M = 170, a0 = TH0 - 0.12, a1 = TH1 + 0.14;
  for (let i = 0; i < M; i++) {
    const a = lerp(a0, a1, i / M), c = lerp(a0, a1, (i + 1) / M);
    for (const s of [-1, 1]) {
      face(a, c, DECK - 0.95, DECK - 0.4, DECK - 0.95, DECK - 0.4, s, 0.32, pale);
      face(a, c, DECK - 0.4, DECK + 0.55, DECK - 0.4, DECK + 0.55, s, 0.05, stone);
      face(a, c, DECK + 0.55, DECK + 0.78, DECK + 0.55, DECK + 0.78, s, 0.2, pale);
      const cap = (r0, r1, y, color, up) => { const q = [at(a, r0, y), at(c, r0, y), at(c, r1, y), at(a, r1, y)]; b.quad(...(up ? [q[0], q[3], q[2], q[1]].reverse() : q), color, 1); };
      const o = R + s * (WIDE + 0.2), n = R + s * (WIDE - 0.4);
      cap(Math.max(o, n), Math.min(o, n), DECK + 0.78, pale, true);
      cap(Math.max(R + s * WIDE, R + s * (WIDE + 0.32)), Math.min(R + s * WIDE, R + s * (WIDE + 0.32)), DECK - 0.95, dark, false);
      const q = [at(a, n, DECK - 0.2), at(c, n, DECK - 0.2), at(c, n, DECK + 0.78), at(a, n, DECK + 0.78)];
      b.quad(...(s > 0 ? [q[1], q[0], q[3], q[2]] : q), stone, 1);
      // rails
      const rail = R + s * 0.72;
      const e = [at(a, rail + 0.05, DECK + 0.34), at(c, rail + 0.05, DECK + 0.34), at(c, rail - 0.05, DECK + 0.34), at(a, rail - 0.05, DECK + 0.34)];
      b.quad(...e, [0.45, 0.42, 0.4], 5);
      b.quad(at(c, rail - 0.05, DECK), at(a, rail - 0.05, DECK), at(a, rail - 0.05, DECK + 0.34), at(c, rail - 0.05, DECK + 0.34), [0.12, 0.08, 0.06], 4);
    }
    b.quad(at(a, R + WIDE, DECK), at(c, R + WIDE, DECK), at(c, R - WIDE, DECK), at(a, R - WIDE, DECK), lin('#5a524a'), 4);
  }
  return b.geometry();
}

// The engine: a small ten-wheeler of our own, running towards +x, with its tender. Length about 18 m.
function locomotive() {
  const b = builder();
  const green = lin('#1d5a4e'), deep = lin('#123c36'), black = lin('#1c1c20'), cream = lin('#e8d8a8'), brass = [0.9, 0.58, 0.2], red = lin('#b4342a'), steel = [0.5, 0.5, 0.52], coal = lin('#101012'), glass = lin('#20262c');
  const drum = (x0, x1, r, y, color, k) => { b.at(x0, y, 0, 0, 0, -Math.PI / 2).lathe(0, 0, 0, [[0.01, 0], [r, 0], [r, x1 - x0], [0.01, x1 - x0]], 18, color, k); b.home(); };
  // boiler, smokebox and its door
  drum(-1.6, 3.7, 0.86, 2.35, green, 2);
  drum(3.7, 5.3, 0.9, 2.35, black, 2);
  drum(5.3, 5.42, 0.72, 2.35, black, 5);
  drum(5.42, 5.5, 0.12, 2.35, brass, 5);
  for (const x of [-0.3, 1.2, 2.6, 3.62]) drum(x, x + 0.09, 0.885, 2.35, cream, 2);
  // chimney, dome, safety valves, whistle
  b.lathe(4.55, 3.15, 0, [[0.36, 0], [0.27, 0.18], [0.25, 0.75], [0.36, 0.88], [0.36, 1.0], [0.2, 1.0]], 14, black, 2);
  b.lathe(4.55, 4.02, 0, [[0.37, 0], [0.37, 0.09]], 14, brass, 5);
  b.lathe(1.9, 3.05, 0, [[0.42, 0], [0.37, 0.28], [0.3, 0.5], [0.12, 0.62], [0.01, 0.64]], 14, brass, 5);
  b.lathe(-0.6, 3.1, 0, [[0.22, 0], [0.16, 0.2], [0.16, 0.42], [0.01, 0.44]], 10, brass, 5);
  // firebox and cab
  b.box(-2.2, 2.1, 0, 1.6, 2.0, 1.9, green, 2);
  b.box(-3.55, 2.0, 0, 1.6, 1.9, 2.55, green, 2);
  for (const s of [-1, 1]) {
    b.box(-3.0, 3.25, s * 1.22, 0.14, 0.95, 0.1, green, 2);
    b.box(-4.25, 3.25, s * 1.22, 0.14, 0.95, 0.1, green, 2);
    b.box(-3.55, 2.88, s * 1.29, 1.5, 0.06, 0.03, cream, 4);
    b.box(-3.55, 1.25, s * 1.29, 1.5, 0.06, 0.03, cream, 4);
    b.box(-2.72, 3.2, s * 0.68, 0.06, 0.62, 0.66, glass, 3, 0.7);
  }
  b.box(-2.78, 3.2, 0, 0.1, 1.0, 2.5, green, 2);
  b.at(-3.65, 3.62, 0, 0, 0, 0);
  b.box(0, 0.1, 0, 2.1, 0.12, 2.75, black, 2);
  b.box(0, 0.24, 0, 2.0, 0.16, 1.9, black, 2);
  b.home();
  // running plate, splashers, valance, buffer beam
  b.box(0.7, 1.32, 0, 9.4, 0.1, 2.55, black, 2);
  for (const s of [-1, 1]) {
    b.box(0.7, 1.2, s * 1.26, 9.4, 0.18, 0.05, green, 2);
    b.box(0.7, 1.11, s * 1.28, 9.4, 0.04, 0.03, cream, 4);
    for (const x of [-1.9, 0.1, 2.1]) {
      b.at(x, 1.35, s * 1.0, 0, 0, 0);
      for (let i = 0; i < 6; i++) { const [p, q] = [(i / 6) * Math.PI, ((i + 1) / 6) * Math.PI]; b.box(((Math.cos(p) + Math.cos(q)) / 2) * 0.86, ((Math.sin(p) + Math.sin(q)) / 2) * 0.52 * 0.5, 0, 0.48, Math.max(0.1, (Math.sin(p) + Math.sin(q)) * 0.27), 0.34, green, 2); }
      b.home();
    }
    // cylinders
    b.at(3.9, 0.85, s * 1.14, 0, 0, -Math.PI / 2).lathe(0, 0, 0, [[0.01, -0.62], [0.34, -0.62], [0.34, 0.62], [0.01, 0.62]], 12, green, 2);
    b.home();
    b.box(2.1, 0.92, s * 1.12, 2.4, 0.07, 0.07, steel, 5);
    // buffers and lamps
    b.at(5.6, 1.12, s * 0.72, 0, 0, -Math.PI / 2).lathe(0, 0, 0, [[0.09, 0], [0.09, 0.4], [0.24, 0.42], [0.22, 0.52], [0.01, 0.54]], 10, steel, 5);
    b.home();
    b.box(5.52, 1.62, s * 0.62, 0.22, 0.36, 0.24, black, 2);
    b.box(5.65, 1.64, s * 0.62, 0.05, 0.2, 0.18, cream, 3, 1);
  }
  b.box(5.48, 1.12, 0, 0.16, 0.5, 2.4, red, 2);
  const wheel = (x, y, r, z, spokes) => {
    b.at(x, y, z, 0, Math.PI / 2, 0).lathe(0, -0.07, 0, [[r * 0.82, 0], [r, 0], [r, 0.14], [r * 0.82, 0.14], [r * 0.82, 0]], 18, steel, 5);
    for (let i = 0; i < spokes; i++) { const a = (i / spokes) * 3.14159; b.at(x, y, z, 0, 0, a).box(0, 0, 0, r * 1.7, 0.09, 0.07, red, 2); }
    b.at(x, y, z).box(0, 0, 0, 0.3, 0.3, 0.12, red, 2);
    b.home();
  };
  for (const s of [-1, 1]) {
    for (const x of [-1.9, 0.1, 2.1]) wheel(x, 0.9, 0.9, s * 0.86, 6);
    for (const x of [3.35, 4.65]) wheel(x, 0.46, 0.46, s * 0.86, 4);
    for (const x of [-6.4, -8.3, -10.2]) wheel(x, 0.56, 0.56, s * 0.9, 5);
  }
  b.box(0.5, 0.85, 0, 8.6, 0.5, 1.3, black, 4);
  // tender
  b.box(-8.3, 1.05, 0, 6.2, 0.22, 2.4, black, 2);
  b.box(-8.3, 1.95, 0, 6.0, 1.65, 2.5, green, 2);
  b.box(-8.3, 2.78, 0, 6.1, 0.12, 2.62, black, 2);
  for (const s of [-1, 1]) { for (const y of [1.35, 2.55]) b.box(-8.3, y, s * 1.262, 5.5, 0.06, 0.03, cream, 4); for (const x of [-11.02, -5.58]) b.box(x, 1.95, s * 1.262, 0.06, 1.2, 0.03, cream, 4); }
  for (let i = 0; i < 40; i++) { const a = Math.sin(i * 91.7) * 43758.5, c = Math.sin(i * 37.3) * 24634.6; b.box(-8.1 + ((a - Math.floor(a)) - 0.5) * 4.6, 2.85 + 0.26 * (c - Math.floor(c)), ((i % 7) / 6 - 0.5) * 1.8, 0.5, 0.4, 0.45, coal, 4); }
  b.box(-4.9, 0.95, 0, 1.0, 0.2, 1.6, black, 4);
  b.box(-8.3, 0.75, 0, 5.8, 0.4, 1.3, deep, 4);
  return b.geometry();
}

function couplingRods() {
  const b = builder();
  for (const s of [-1, 1]) {
    b.box(0.1, 0.9, s * 1.02, 4.3, 0.13, 0.07, [0.62, 0.62, 0.64], 5);
    for (const x of [-1.9, 0.1, 2.1]) b.box(x, 0.9, s * 1.05, 0.26, 0.26, 0.08, [0.62, 0.62, 0.64], 5);
  }
  return b.geometry();
}

function coach(rng, M) {
  const b = builder();
  const low = lin('#1d5a4e'), high = lin('#eadcb8'), roof = lin(M.snow ? '#c8d0de' : '#5c5a5c'), black = lin('#1a1a1e'), glass = lin('#2a3036'), brass = [0.8, 0.55, 0.22];
  const l = 13.6;
  b.box(0, 1.75, 0, l, 1.2, 2.6, low, 2);
  b.box(0, 2.85, 0, l, 1.0, 2.6, high, 2);
  b.box(0, 2.35, 0, l + 0.02, 0.05, 2.64, brass, 5);
  b.box(0, 1.05, 0, l, 0.24, 2.3, black, 4);
  // a shallow curved roof
  const P = 8;
  for (let i = 0; i < P; i++) {
    const a = -1 + (2 * i) / P, c = -1 + (2 * (i + 1)) / P, y = (q) => 3.33 + 0.62 * Math.sqrt(Math.max(1 - q * q * 0.98, 0));
    b.quad([-l / 2 - 0.1, y(a), a * 1.38], [-l / 2 - 0.1, y(c), c * 1.38], [l / 2 + 0.1, y(c), c * 1.38], [l / 2 + 0.1, y(a), a * 1.38], roof, 2);
    for (const s of [-1, 1]) { const q = [[(s * l) / 2, 3.3, a * 1.3], [(s * l) / 2, 3.3, c * 1.3], [(s * l) / 2, y(c), c * 1.3], [(s * l) / 2, y(a), a * 1.3]]; b.quad(...(s > 0 ? [q[1], q[0], q[3], q[2]] : q), high, 2); }
  }
  for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
    const x = -5.8 + i * 1.66;
    b.box(x, 2.86, s * 1.31, 1.12, 0.74, 0.03, low, 4);
    b.box(x, 2.86, s * 1.325, 1.0, 0.62, 0.03, glass, 3, M.lamps);
    if (i % 3 === 1) b.box(x - 0.83, 2.2, s * 1.315, 0.05, 2.1, 0.03, black, 4);
  }
  for (const x of [-4.2, 4.2]) {
    b.box(x, 0.62, 0, 2.6, 0.36, 1.9, black, 4);
    for (const w of [-0.9, 0.9]) for (const s of [-1, 1]) { b.at(x + w, 0.46, s * 0.86, 0, Math.PI / 2, 0).lathe(0, -0.06, 0, [[0.01, 0], [0.46, 0], [0.46, 0.12], [0.01, 0.12]], 12, [0.3, 0.29, 0.29], 5); b.home(); }
  }
  for (const x of [-l / 2 - 0.35, l / 2 + 0.35]) b.box(x, 2.1, 0, 0.72, 2.0, 1.1, black, 4);
  for (const x of [-4, 0, 4]) b.box(x, 3.98, 0, 0.5, 0.16, 0.3, black, 4);
  return b.geometry();
}

function railMaterial(atmo, lights, M, still) {
  return new THREE.ShaderMaterial({
    name: still ? 'ViaductStone' : 'TrainPaint',
    uniforms: { ...atmo.uniforms, ...lights, uLamp: { value: new THREE.Color(...lin('#ffbc64', 2.6)) }, uSnow: { value: M.snow ?? 0 } },
    vertexShader: /* glsl */ `
      attribute vec3 color; attribute vec2 aInfo;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vCol = color; vInfo = aInfo; vO = position;
        vN = mat3(modelMatrix) * normal;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform vec3 uLamp; uniform float uSnow;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0));
        vec3 alb = vCol;
        vec3 V = normalize(vW - cameraPosition);
        float px = max(length(fwidth(vO)), 1e-4);
        float ao = 1.0;
        if (vInfo.x < 1.5) {
          vec2 d = vW.xz - vec2(${C[0].toFixed(1)}, ${C[1].toFixed(1)});
          float th = atan(-d.y, d.x);
          if (th < -0.5) th += 6.283185;
          float radial = abs(dot(N.xz, d) / max(length(d), 1e-3));
          float u = mix(length(d), th * ${R.toFixed(1)}, step(0.6, radial));
          // rock-faced courses: every block bulges, and catches the light on its own edge
          float row = floor(vW.y / 0.62);
          vec2 q = vec2(u / 1.25 + 0.5 * mod(row, 2.0) + dsHash12(vec2(row, 3.0)) * 0.3, vW.y / 0.62);
          vec2 f = fract(q) - 0.5;
          float near = 1.0 - smoothstep(0.12, 0.42, px);
          float id = dsHash12(floor(q));
          alb *= mix(1.0, 0.72 + 0.56 * id, 0.35 + 0.65 * near);
          alb *= 1.0 - 0.42 * near * smoothstep(0.38, 0.5, max(abs(f.x) * 1.04, abs(f.y)));
          alb *= 1.0 + near * 0.3 * (f.y + 0.4 * (dsNoise(vec2(u, vW.y) * 5.0) - 0.5));
          // a century of rain: dark streaks from the string course, lichen, damp at the foot
          float streak = dsNoise(vec2(u * 0.9, vW.y * 0.05)) * 0.6 + dsNoise(vec2(u * 2.7, vW.y * 0.12)) * 0.4;
          alb *= mix(0.52, 1.14, smoothstep(0.25, 0.7, streak + 0.012 * (${DECK.toFixed(1)} - vW.y)));
          alb = mix(alb, vec3(0.4, 0.4, 0.3), 0.4 * smoothstep(0.6, 0.78, dsNoise3(vW * 0.8)));
          alb = mix(alb, vec3(0.12, 0.14, 0.07), 0.6 * (1.0 - smoothstep(0.0, 9.0, vW.y)) * smoothstep(0.3, 0.6, streak));
          if (N.y < -0.2) ao = 0.6;
        } else if (vInfo.x < 2.5) {
          alb *= 0.9 + 0.2 * dsNoise3(vO * 1.7);
        }
        alb = mix(alb, vec3(0.82, 0.86, 0.93), uSnow * smoothstep(0.75, 0.95, N.y) * step(vInfo.x, ${still ? '4.5' : '0.5'}) * 0.85);
        float sun = cloudShadow(vW.xz) * ${still ? 'lineShadow(vW + N * 0.12, 1.3)' : '1.0'};
        float d = max(dot(N, uSunDir), 0.0);
        vec3 col = alb * (uSunLight * d * sun + uSkyLight * (0.6 + 0.4 * N.y) * ao + uBounce * (1.0 - 0.7 * N.y) * 1.3);
        vec3 H = reflect(V, N);
        float spec = pow(max(dot(H, uSunDir), 0.0), 40.0);
        vec3 sky = atmoBase(normalize(vec3(H.x, abs(H.y) * 0.8 + 0.05, H.z)));
        float fres = 0.04 + 0.5 * pow(1.0 - max(dot(-V, N), 0.0), 4.0);
        if (vInfo.x > 1.5 && vInfo.x < 2.5) col += sky * fres * 0.6 + uSunLight * spec * sun * 0.5;
        if (vInfo.x > 4.5) col = vCol * (sky * 0.8 + uSunLight * sun * (0.25 * d + 1.5 * spec) + uSkyLight * 0.25);
        if (vInfo.x > 2.5 && vInfo.x < 3.5) {
          col = vCol * uSkyLight * 0.4 + sky * (0.2 + fres);
          col = mix(col, uLamp * (0.7 + 0.5 * dsHash12(floor(vO.xy * vec2(0.6, 0.2) + vW.xz * 0.0))), clamp(vInfo.y, 0.0, 1.0));
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// The plume: each puff stays where the chimney left it, then swells, climbs and drifts off down the wind.
function smoke(atmo, lights, M, n) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  const at = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
  const look = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
  at.setUsage(THREE.DynamicDrawUsage);
  look.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aAt', at);
  g.setAttribute('aLook', look);
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Plume',
    uniforms: { ...atmo.uniforms, ...lights, uCol: { value: new THREE.Color(...lin(M.smoke)) }, uFire: { value: M.lamps } },
    vertexShader: /* glsl */ `
      attribute vec4 aAt; attribute vec2 aLook; // where and how wide; age 0..1 and seed
      varying vec2 vQ; varying vec2 vL; varying vec3 vW; varying vec3 vView; varying vec3 vR; varying vec3 vU;
      void main() {
        vec4 mv = viewMatrix * vec4(aAt.xyz, 1.0);
        float a = aLook.y * 6.283;
        mv.xy += position.xy * aAt.w;
        vQ = position.xy * 2.0; vL = aLook; vW = aAt.xyz; vView = mv.xyz;
        vR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform vec3 uCol; uniform float uFire;
      varying vec2 vQ; varying vec2 vL; varying vec3 vW; varying vec3 vView; varying vec3 vR; varying vec3 vU;
      float billow(vec2 p) { return dsNoise(p) * 0.55 + dsNoise(p * 2.3 + 4.0) * 0.3 + dsNoise(p * 5.1 + 9.0) * 0.15; }
      void main() {
        float age = vL.x;
        vec2 p = vQ * 1.5 + vL.y * 70.0 + vec2(0.0, -uTime * 0.12);
        float n = billow(p);
        float r = length(vQ) + (n - 0.5) * 0.62;
        float a = (1.0 - smoothstep(0.35, 0.95, r)) * smoothstep(0.0, 0.015, age) * pow(max(1.0 - age, 0.0), 1.2) * 0.9;
        if (a < 0.004) discard;
        // light it as a ball of cotton: the noise gives the lumps
        vec2 g = vec2(billow(p + vec2(0.12, 0.0)) - n, billow(p + vec2(0.0, 0.12)) - n) * 4.0;
        vec2 q = vQ * 0.75 - g * 0.8;
        vec3 N = vR * q.x + vU * q.y - normalize(vW - cameraPosition) * sqrt(max(1.0 - min(dot(q, q), 0.98), 0.02));
        N /= max(length(N), 1e-3);
        vec3 V = normalize(vW - cameraPosition);
        float through = pow(max(dot(V, uSunDir), 0.0), 6.0);
        float sun = cloudShadow(vW.xz);
        vec3 col = uCol * (uSunLight * sun * (0.36 * max(dot(N, uSunDir) * 0.7 + 0.3, 0.0) + 0.35 * through) + uSkyLight * (0.62 + 0.34 * N.y));
        col *= mix(0.8, 1.0, smoothstep(0.0, 0.2, age));
        col += vec3(1.0, 0.34, 0.08) * uFire * 1.4 * exp(-age * 34.0);
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true,
    depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1006;
  const RATE = 8.5, LIFE = n / RATE;
  const hash = (k) => { const s = Math.sin(k * 127.1) * 43758.5453; return s - Math.floor(s); };
  return {
    mesh,
    update(t, headAt) {
      const newest = Math.floor(t * RATE);
      for (let i = 0; i < n; i++) {
        // the oldest are drawn first, so fresh smoke lies over them
        const k = newest - (n - 1 - i);
        const age = t - k / RATE, h = hash(k), h2 = hash(k + 0.37);
        const [x, z, yaw] = along(Math.max(headAt(k / RATE) - 6 + 5.4, 0));
        const f = 1 - Math.exp(-age * 1.1);
        at.setXYZW(i,
          x + Math.cos(yaw) * 2.2 * f + age * (0.75 + 0.35 * h) + (h2 - 0.5) * age * 0.35,
          DECK + 5.6 + 3.8 * f + age * (0.42 + 0.3 * h2),
          z - Math.sin(yaw) * 2.2 * f + age * (0.5 + 0.3 * h2),
          (1.5 + 4.6 * f + age * 0.8) * (0.8 + 0.5 * h));
        look.setXY(i, clamp(age / LIFE, 0, 1), h);
      }
      at.needsUpdate = true;
      look.needsUpdate = true;
    },
  };
}

// Mist on the floor of the glen, up to the knees of the arches.
function glenMist(atmo, M, ground, CO) {
  const res = 256, size = 1900, x0 = -900, z0 = -1880, range = 64;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) data[j * res + i] = Math.round((clamp(ground(x0 + ((i + 0.5) / res) * size, z0 + ((j + 0.5) / res) * size), 0, range) / range) * 255);
  const map = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const pos = [], lay = [];
  [3, 5.5, 8, 10.5, 13, 15.5].forEach((y, k) => {
    for (const [x, z] of [[x0 + 10, 10], [x0 + size - 10, 10], [x0 + size - 10, z0 + 10], [x0 + 10, 10], [x0 + size - 10, z0 + 10], [x0 + 10, z0 + 10]]) { pos.push(x, y, z); lay.push(k); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'GlenMist',
    uniforms: { ...atmo.uniforms, uMap: { value: map }, uArea: { value: new THREE.Vector4(x0, z0, size, range) }, uOpacity: { value: M.mist }, uTint: { value: new THREE.Color(...lin(M.mistCol, M.mistK)) } },
    vertexShader: `attribute float aLayer; varying vec3 vW; varying vec3 vView; varying float vK;
      void main() { vW = position; vK = aLayer; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform sampler2D uMap; uniform vec4 uArea; uniform float uOpacity; uniform vec3 uTint;
      varying vec3 vW; varying vec3 vView; varying float vK;
      void main() {
        float ground = texture2D(uMap, (vW.xz - uArea.xy) / uArea.z).r * uArea.w;
        float depth = smoothstep(0.0, 9.0, vW.y - ground);
        vec2 drift = vec2(0.03, 0.012) * uTime;
        vec2 p = vW.xz * 0.013 + vK * 0.31 + drift;
        p += 0.45 * vec2(dsNoise(p * 1.3 + 9.0), dsNoise(p * 1.3 + 31.0));
        float n = dsNoise(p) * 0.52 + dsNoise(p * 2.7 + drift) * 0.28 + dsNoise(p * 6.3 + drift * 2.0) * 0.14 + dsNoise(p * 15.0) * 0.06;
        float lo = 0.33 + 0.05 * vK;
        float a = smoothstep(lo, lo + 0.26, n) * depth * uOpacity * 0.5;
        float dist = length(vView);
        a *= smoothstep(45.0, 100.0, dist) * (1.0 - smoothstep(900.0, 1700.0, dist));
        if (a < 0.004) discard;
        vec3 rd = (vW - cameraPosition) / max(dist, 1e-3);
        float sd = max(dot(rd, uSunDir), 0.0);
        vec3 col = mix(atmoBase(normalize(vec3(rd.x, 0.05, rd.z))), uTint, 0.6) * (0.5 + 0.8 * n + 0.04 * vK) + uSunColor * 0.4 * pow(sd, 4.0);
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
