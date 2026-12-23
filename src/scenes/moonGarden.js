import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, fbm2, lerp, lin, ridged2, smoothstep } from '../util.js';
import { LITE, LIT_GLSL, bakeSunMap, clumpTree, leafClumps, litSolid, litUniforms } from './turtleIsle.js';

// Gardens under glass on a grey moon. Out on the dust there is no air: one hard sun, black shadows and a
// little blue light from the planet. Inside the domes the light is soft, so the two get lights of their own.

const MOODS = {
  // the long lunar morning
  morning: {
    L: [0.78, 0.3, 0.3], sun: '#fff0dc', sunK: 2.5, shine: '#7cacf0', shineK: 0.035, in: ['#ffeccc', 0.66], under: ['#a4c878', 0.3], lamps: 0.75, spill: 0.55, stars: 0.7,
    exposure: 0.8, bloom: [0.28, 0.6, 1.5], grade: { contrast: 1.16, saturation: 1.14, lift: '#04060e', gain: '#fffdf8' },
  },
  // the sun has set; the planet and the domes light the plain
  night: {
    L: [0.5, 0.42, 0.62], sun: '#7cacff', sunK: 0.42, planetL: [0.86, 0.22, 0.12], shine: '#5c8ce0', shineK: 0.05, in: ['#ffc890', 0.92], under: ['#90a860', 0.35], lamps: 1.15, spill: 1.5, stars: 1.1,
    exposure: 1.12, bloom: [0.6, 0.65, 0.85], grade: { contrast: 1.1, saturation: 1.14, lift: '#030610' },
  },
  // the planet slides in front of the sun, and everything turns copper in the light of all its dawns
  eclipse: {
    L: [-0.27, 0.3, -0.9], sun: '#ff7c48', sunK: 1.15, eclipse: 1, shine: '#c0503c', shineK: 0.10, in: ['#ffd0a0', 0.8], under: ['#a09060', 0.32], lamps: 1.1, spill: 1.2, stars: 1,
    exposure: 1.12, bloom: [0.6, 0.65, 0.85], grade: { contrast: 1.1, saturation: 1.1, lift: '#0c0408' },
  },
  // last light, low from the left, gold on every crest
  evening: {
    L: [-0.86, 0.17, 0.26], sun: '#ffd8a0', sunK: 2.4, shine: '#8c9ce0', shineK: 0.04, in: ['#ffdcae', 0.66], under: ['#b0a868', 0.3], lamps: 1.0, spill: 0.9, stars: 0.85,
    exposure: 0.9, bloom: [0.45, 0.6, 1.1], grade: { contrast: 1.1, saturation: 1.12, lift: '#060510', gain: '#fffaf0' },
  },
};

const DOMES = [
  { x: 17, z: -17, r: 25, theme: 'blossom' },
  { x: -25, z: -22, r: 15.5, theme: 'orchard' },
  { x: -10, z: -66, r: 18, theme: 'forest' },
  { x: 62, z: -46, r: 17, theme: 'autumn' },
];
const WALL = 1.7; // the ring each dome stands on
const LOOP = { x: -2, z: 16.5, a: 27, b: 6.5 }; // the rover's round
const PAD = [-60, -44];

export default {
  id: 'moon-garden',
  title: 'Moon Garden',
  subtitle: 'Trees in blossom under glass, on a grey moon beneath a blue world',
  swatch: ['#f4a8c4', '#3c6cc0'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['morning', 'night', 'eclipse', 'evening'])];
    const L = new THREE.Vector3(...M.L).normalize();
    atmo.set({ zenith: '#000000', horizon: '#010206', ground: '#000000', skyCurve: 0.3, sunDir: L, sunColor: [M.sun, 1], glow: [0, 8, 0, 1], horizonGlow: 0, fog: { density: 0, falloff: 0.01, base: 0 }, stars: M.stars, milkyWay: 0.75 });
    const ox = rng.range(0, 40);

    // -------------------------------------------------------------------------------------- the moon
    const pits = [];
    const put = (x, z, r, d = 0.22) => pits.push([x, z, r, d * r]);
    put(-14, 41, 6.5); put(27, 38, 4.6); put(44, 8, 9); put(-46, 6, 11); put(9, 33.5, 1.6); put(-31, 40, 3.2); put(-66, 30, 14); put(76, 26, 16); put(38, 26, 2.4); put(-8, 5, 2.2);
    for (let i = 0; i < 130; i++) { const a = rng.range(-1.5, 1.5), d = 30 + 320 * Math.pow(rng.next(), 1.3), x = Math.sin(a) * d, z = 60 - Math.cos(a) * d, r = 1.2 + 18 * Math.pow(rng.next(), 5) + d * 0.012; if (DOMES.every((q) => Math.hypot(q.x - x, q.z - z) > q.r + r * 1.7 + 2) && Math.hypot(x - PAD[0], z - PAD[1]) > 14 + r * 1.6 && Math.abs(Math.hypot((x - LOOP.x) / LOOP.a, (z - LOOP.z) / LOOP.b) - 1) * 9 > r * 1.5 + 1.5) put(x, z, r, rng.range(0.13, 0.24)); }
    const flat = (x, z) => { // where people have levelled the ground
      let f = 1;
      for (const q of DOMES) f = Math.min(f, smoothstep(q.r + 1.5, q.r + 12, Math.hypot(x - q.x, z - q.z)));
      f = Math.min(f, smoothstep(12, 22, Math.hypot(x - PAD[0], z - PAD[1])));
      return Math.min(f, smoothstep(2.6, 7, Math.abs(Math.hypot((x - LOOP.x) / LOOP.a, (z - LOOP.z) / LOOP.b) - 1) * 12));
    };
    const ground = (x, z, rough = true) => {
      let h = (2.2 * fbm2(noise, x / 44 + ox, z / 44, 4) + 0.35 * fbm2(noise, x / 8, z / 8 + ox, 3)) * flat(x, z);
      if (rough && Math.abs(x) < 380 && z > -360) for (const [px, pz, r, d] of pits) {
        const dx = x - px, dz = z - pz;
        if (Math.abs(dx) > r * 2.4 || Math.abs(dz) > r * 2.4) continue;
        const q = Math.hypot(dx, dz) / r;
        h += q < 1 ? d * (-1 + 1.36 * q * q * q * q) : 0.36 * d * Math.exp(-(q - 1) * 3.6) * (1 - smoothstep(1.8, 2.4, q));
      }
      // the wall of the great crater we stand in, and the mountains past it
      const d = Math.hypot(x, z + 10), a = Math.atan2(x, -(z + 10));
      const rim = 190 + 34 * noise.noise(a * 2.1 + ox, 3);
      h += smoothstep(105, rim, d) * (15 + 15 * fbm2(noise, x / 74 + ox, z / 74, 4) + 17 * ridged2(noise, x / 210 + ox, z / 210, 3)) * (1 - 0.55 * smoothstep(rim, rim + 160, d));
      h += smoothstep(420, 1500, d) * (150 + 170 * fbm2(noise, x / 620 + ox, z / 620, 4));
      return h;
    };
    const flatL = Math.hypot(L.x, L.z), S = LITE ? 230 : 330, N = LITE ? 170 : 240;
    const landG = (() => {
      const pos = new Float32Array((S + 1) * (N + 1) * 3), lit = new Float32Array((S + 1) * (N + 1)), idx = [];
      for (let j = 0; j <= N; j++) for (let i = 0; i <= S; i++) {
        const a = lerp(-1.3, 1.3, i / S), t = j / N, r = t < 0.72 ? 4 + 170 * Math.pow(t / 0.72, 1.5) : 174 * Math.pow(3600 / 174, (t - 0.72) / 0.28), k = j * (S + 1) + i;
        const x = Math.sin(a) * r, z = 66 - Math.cos(a) * r;
        pos.set([x, ground(x, z), z], k * 3);
        if (j < N && i < S) idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1);
      }
      for (let k = 0; k < lit.length; k++) {
        const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2], d = Math.hypot(x, z);
        let s = 1;
        if (d > 90) for (let t = 9; t < 1400 && s > 0; t *= 1.5) s = Math.min(s, 0.5 + ((y + 1 + (t * L.y) / flatL - ground(x + (L.x / flatL) * t, z + (L.z / flatL) * t, false)) * 7) / t);
        lit[k] = Math.max(s, 0);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSun', new THREE.BufferAttribute(lit, 1));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    })();

    // ------------------------------------------------------------------------------ domes and gardens
    const hard = builder(), soft = builder(); // hard stands in vacuum, soft inside the glass
    const white = lin('#e4e6ea'), grey = lin('#9ca4ae'), steel = lin('#c8d0d8'), orange = lin('#e8803c'), pane = lin('#182434'), glowC = lin('#ffe0b0'), wood = lin('#9c6c44'), gold = [0.95, 0.6, 0.2];
    const leaves = [], halo = [], glass = { pos: [], nor: [], mid: [] };
    const blooms = ['#f088ac', '#ffd4e0', '#f8c05c', '#c08cf0', '#ff7c60', '#fff4e0', '#7ca8f8'].map((c) => lin(c));
    DOMES.forEach((D, di) => {
      const { x: cx, z: cz, r: Rr } = D, inner = Rr - 1.1;
      // a ring wall with lit slots
      hard.at(cx, 0, cz).lathe(0, 0, 0, [[Rr + 1.5, -2], [Rr + 1.2, WALL * 0.7], [Rr + 0.7, WALL], [Rr - 0.5, WALL]], 72, white, 1);
      const nw = Math.round(Rr * 1.5);
      for (let i = 0; i < nw; i++) { const a = (i / nw) * 6.28318; hard.at(cx + Math.cos(a) * (Rr + 1.36), 0.62, cz - Math.sin(a) * (Rr + 1.36), a + Math.PI / 2).box(0, 0, 0, 2.1, 0.34, 0.12, glowC, 3, 0.9); }
      hard.home();
      // the glass: flat panes between struts, from a subdivided icosahedron cut off at the wall
      const ico = new THREE.IcosahedronGeometry(1, Rr > 20 ? 5 : 4), p = ico.attributes.position, seen = new Set(), key = (v) => `${Math.round(v.x * 200)},${Math.round(v.y * 200)},${Math.round(v.z * 200)}`;
      const at = (v) => [cx + v.x * Rr, WALL + Math.max(v.y, 0) * Rr * 0.92, cz + v.z * Rr];
      for (let i = 0; i < p.count; i += 3) {
        const v = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k));
        if (v[0].y + v[1].y + v[2].y < 0.02) continue;
        for (const q of v) if (q.y < 0.05) { q.y = 0; const l = Math.hypot(q.x, q.z) || 1; q.x /= l; q.z /= l; }
        const P = v.map(at);
        const u = P[1].map((c, k) => c - P[0][k]), w = P[2].map((c, k) => c - P[0][k]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
        if (l < 1e-3) continue;
        for (let k = 0; k < 3; k++) { glass.pos.push(...P[k]); glass.nor.push(n[0] / l, n[1] / l, n[2] / l); glass.mid.push(v[k].x, v[k].y, v[k].z, di); }
        for (let k = 0; k < 3; k++) { const a = v[k], b = v[(k + 1) % 3], ka = key(a), kb = key(b), id = ka < kb ? ka + kb : kb + ka; if (seen.has(id) || (a.y < 0.01 && b.y < 0.01)) continue; seen.add(id); hard.rod([P[k], P[(k + 1) % 3]], Rr > 20 ? 0.1 : 0.085, steel, 4, 0, 4); }
      }
      ico.dispose();
      // the garden floor: a rolling lawn with a path and, in the big one, a pond
      const pond = di === 0 ? [-6, 7.5, 6.2] : di === 1 ? [3, 5, 3.2] : null;
      const lawn = (x, z) => { let h = WALL - 0.3 + 0.9 * smoothstep(1, 0.4, Math.hypot(x, z) / inner) + 0.5 * noise.noise((x + cx) / 7, (z + cz) / 7); if (pond) { const d = Math.hypot(x - pond[0], (z - pond[1]) * 1.25) - pond[2]; h = lerp(WALL - 0.75, h, smoothstep(-1.4, 1.6, d)); } return h; };
      const pathAt = (x, z) => { const d = Math.hypot(x, z), a = Math.atan2(z, x); return Math.min(Math.abs(d - inner * 0.62 - 1.2 * Math.sin(a * 3 + di)), Math.abs(x * 0.35 - z * 0.94 + 2.4 * Math.sin(d * 0.3)) + (d > inner * 0.62 ? 9 : 0)); };
      const A = 64, B = 22, green = D.theme === 'autumn' ? [lin('#5c6c28'), lin('#98903c')] : [lin('#3c702c'), lin('#7ca444')], sand = lin('#d8bc90');
      const G = (i, j) => { const a = (i / A) * 6.28318, r = (j / B) * inner * 1.02, x = Math.cos(a) * r, z = -Math.sin(a) * r; return [x, lawn(x, z), z]; };
      const Cg = (q) => { const w = smoothstep(1.35, 0.75, pathAt(q[0], q[2])), n = 0.5 + 0.5 * noise.noise((q[0] + cx) / 3.2, (q[2] + cz) / 3.2); return [0, 1, 2].map((k) => lerp(lerp(green[0][k], green[1][k], n), sand[k], w)); };
      soft.at(cx, 0, cz);
      for (let j = 0; j < B; j++) for (let i = 0; i < A; i++) { const q = [G(i, j), G(i, j + 1), G(i + 1, j + 1), G(i + 1, j)]; soft.quad(...q, null, 2, 0, q.map(Cg)); }
      if (pond) { const n = 40; for (let i = 0; i < n; i++) { const a = (i / n) * 6.283, b = ((i + 1) / n) * 6.283, y = WALL - 0.28, c = [pond[0], y, pond[1]], e = (t) => [pond[0] + Math.cos(t) * (pond[2] + 0.6), y, pond[1] - (Math.sin(t) * (pond[2] + 0.6)) / 1.25]; soft.quad(c, e(a), e(b), c, lin('#1c5c64'), 5); } for (let i = 0; i < 26; i++) { const a = rng.range(0, 6.283), q = pond[2] + rng.range(0.4, 1.1), x = pond[0] + Math.cos(a) * q, z = pond[1] - (Math.sin(a) * q) / 1.25, s = rng.range(0.25, 0.6); soft.lathe(x, lawn(x, z) - 0.1, z, [[0.02, -0.1], [s, 0], [s * 0.8, s * 0.6], [0.02, s * 0.8]], 7, lin('#a8a49c'), 1); }
        for (let i = 0; i < 16; i++) { const a = rng.range(0, 6.283), q = rng.range(0.3, 0.85) * pond[2]; leaves.push({ p: [cx + pond[0] + Math.cos(a) * q, WALL - 0.2, cz + pond[1] - (Math.sin(a) * q) / 1.25], s: 0.34, n: [0, 1, 0], ao: 1, c: i % 3 ? lin('#5c9c4c') : blooms[1] }); } }
      soft.home();
      const world = (x, z) => [cx + x, lawn(x, z), cz + z];
      const roomy = (x, z, m = 0.8) => Math.hypot(x, z) < inner - 0.6 && pathAt(x, z) > m && (!pond || Math.hypot(x - pond[0], (z - pond[1]) * 1.25) > pond[2] + 1);
      const tree = (x, z, h, r, c, tip, count = LITE ? 14 : 24) => {
        const [wx, wy, wz] = world(x, z);
        clumpTree(rng, leaves, wx, wy, wz, h, r, c, { count, tall: 0.78, tip });
        for (let i = 0; i < count * 1.2; i++) { const a = rng.range(0, 6.283), v = rng.range(-0.45, 1), f = Math.sqrt(1 - Math.min(1, v * v)), n = [Math.cos(a) * f, v, Math.sin(a) * f]; leaves.push({ p: [wx + n[0] * r * 0.95, wy + h + n[1] * r * 0.76, wz + n[2] * r * 0.95], s: r * rng.range(0.2, 0.34), n, ao: lerp(0.5, 1, v * 0.5 + 0.5), c: (tip && rng.next() < 0.4 ? tip : c).map((q) => q * rng.range(0.85, 1.2)) }); }
        soft.rod([[wx, wy - 0.3, wz], [wx + 0.12 * r, wy + h * 0.45, wz], [wx, wy + h * 0.95, wz]], 0.05 * h + 0.06, lin('#6c4c38'), 1, 0, 7);
        for (let i = 0; i < 4; i++) { const a = i * 1.6 + x; soft.rod([[wx + 0.1 * r, wy + h * 0.5, wz], [wx + Math.cos(a) * r * 0.6, wy + h * 0.95, wz + Math.sin(a) * r * 0.6]], 0.025 * h + 0.03, lin('#6c4c38'), 1, 0, 5); }
      };
      const pal = { blossom: [[lin('#f094b4'), lin('#ffd8e4')], [lin('#4c8c40'), lin('#a4cc58')], [lin('#f4b0c4'), lin('#fff0f0')]], orchard: [[lin('#4c9040'), lin('#b0d060')], [lin('#6ca03c'), lin('#d8d860')]], forest: [[lin('#2c7050'), lin('#6cac5c')], [lin('#3c8048'), lin('#90c058')]], autumn: [[lin('#e07828'), lin('#ffc048')], [lin('#c8482c'), lin('#f09040')], [lin('#e8a830'), lin('#ffe07c')]] }[D.theme];
      if (di === 0) { tree(5, -4, 10.5, 7.2, ...pal[0], LITE ? 30 : 60); tree(-12, -7, 6.4, 4.4, ...pal[1]); tree(15, 5, 5.4, 3.7, ...pal[2]); tree(-15.5, 4, 5, 3.2, ...pal[1]); tree(12, 14, 4, 2.7, ...pal[1]); tree(-3, -17, 7, 4.6, ...pal[1]); tree(18, -8, 5.6, 3.8, ...pal[0]); tree(2.5, 17.5, 3.4, 2.2, ...pal[2]); }
      else for (let i = 0, n = 0; i < 90 && n < (di === 1 ? 7 : 9); i++) { const a = rng.range(0, 6.283), q = Math.sqrt(rng.next()) * inner * 0.82, x = Math.cos(a) * q, z = Math.sin(a) * q; if (!roomy(x, z, 1.4)) continue; const top = (inner - q) * 0.55 + 2.4; tree(x, z, top * rng.range(0.62, 0.8), Math.min(top * 0.42, 3.8), ...rng.pick(pal), LITE ? 9 : 14); n++; }
      // beds of flowers beside the paths, and low shrubs along the glass
      for (let i = 0; i < Rr * (LITE ? 14 : 26); i++) { const a = rng.range(0, 6.283), q = Math.sqrt(rng.next()) * (inner - 0.8), x = Math.cos(a) * q, z = Math.sin(a) * q, m = pathAt(x, z); if (!roomy(x, z, 0.95) || m > 3.4 || noise.noise(x / 2.4 + di * 9, z / 2.4) < -0.1) continue; const [wx, wy, wz] = world(x, z), c = blooms[Math.floor((0.5 + 0.5 * noise.noise(x / 4 + 40, z / 4 + di * 7)) * blooms.length) % blooms.length]; leaves.push({ p: [wx, wy + 0.22, wz], s: rng.range(0.2, 0.42), n: [0, 1, 0.3], ao: 1, c: rng.next() < 0.68 ? c.map((v) => v * rng.range(0.85, 1.15)) : lin('#5c9c3c') }); }
      for (let i = 0; i < Rr * 3.2; i++) { const a = (i / (Rr * 3.2)) * 6.283, q = inner - rng.range(0.3, 1.2), [wx, wy, wz] = world(Math.cos(a) * q, Math.sin(a) * q); leaves.push({ p: [wx, wy + 0.4, wz], s: rng.range(0.6, 1.15), n: [Math.cos(a) * 0.5, 0.8, Math.sin(a) * 0.5], ao: 0.85, c: (rng.next() < 0.2 ? rng.pick(blooms) : lin('#4c8c3c')).map((v) => v * rng.range(0.8, 1.2)) }); }
      // lamps along the path
      const nl = Math.round(inner * 0.55);
      for (let i = 0; i < nl; i++) { const a = (i / nl) * 6.283 + 0.3, q = inner * 0.62 + 1.2 * Math.sin(-a * 3 + di) + 1.5, [wx, wy, wz] = world(Math.cos(a) * q, -Math.sin(a) * q); if (pond && Math.hypot(wx - cx - pond[0], (wz - cz - pond[1]) * 1.25) < pond[2] + 0.4) continue; soft.rod([[wx, wy - 0.2, wz], [wx, wy + 2.3, wz]], 0.05, grey, 4, 0, 5); soft.lathe(wx, wy + 2.25, wz, [[0.03, 0], [0.26, 0.14], [0.26, 0.4], [0.03, 0.54]], 10, glowC, 3, 1); halo.push(wx, wy + 2.52, wz); }
      // somewhere to sit
      if (di === 0) {
        const [wx, wy, wz] = world(-14, -3.5);
        soft.at(wx + 23, wy, wz + 14.5); soft.home();
        const [gx, gy, gz] = world(9.5, 8.5);
        soft.lathe(gx, gy, gz, [[2.9, -0.4], [2.9, 0.3], [0.02, 0.32]], 16, lin('#e8dcc8'), 1); for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283; soft.rod([[gx + Math.cos(a) * 2.5, gy + 0.3, gz + Math.sin(a) * 2.5], [gx + Math.cos(a) * 2.5, gy + 3, gz + Math.sin(a) * 2.5]], 0.09, white, 1, 0, 6); }
        soft.lathe(gx, gy + 3, gz, [[3.2, -0.1], [3.1, 0.1], [2, 1.1], [0.7, 1.9], [0.05, 2.5]], 6, lin('#4c94a0'), 1); halo.push(gx, gy + 2.5, gz); soft.lathe(gx, gy + 2.2, gz, [[0.03, 0], [0.2, 0.15], [0.2, 0.4], [0.03, 0.55]], 8, glowC, 3, 1);
        // a little bridge over the pond's neck, and three people out for a walk
        for (const [px, pz, c] of [[-13.6, 10.6, '#e8c048'], [-14.4, 10.2, '#4c7cc0'], [3.2, 12.6, '#d05c5c']]) { const [qx, qy, qz] = world(px, pz); soft.lathe(qx, qy, qz, [[0.2, 0], [0.24, 0.7], [0.22, 1.15], [0.08, 1.4]], 8, lin(c), 1); soft.lathe(qx, qy + 1.38, qz, [[0.02, 0], [0.14, 0.12], [0.13, 0.24], [0.02, 0.34]], 8, lin('#c89474'), 1); }
      }
    });
    // tunnels: ribbed tubes with a row of round windows
    const tunnel = (A, B) => {
      const dx = B.x - A.x, dz = B.z - A.z, l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l, x0 = A.x + ux * (A.r + 0.6), z0 = A.z + uz * (A.r + 0.6), len = l - A.r - B.r - 1.2, yaw = Math.atan2(-dz, dx), R2 = 2.5;
      hard.at(x0, 0.3, z0, yaw);
      const m = 14, ring = (u, r) => Array.from({ length: m + 1 }, (_, i) => { const a = (i / m) * Math.PI; return [u, Math.sin(a) * r, Math.cos(a) * r]; });
      const seg = Math.max(2, Math.round(len / 2.6));
      for (let s = 0; s < seg; s++) {
        const u0 = (s / seg) * len, u1 = ((s + 1) / seg) * len, a = ring(u0, R2), c = ring(u1, R2);
        for (let i = 0; i < m; i++) hard.quad(a[i], c[i], c[i + 1], a[i + 1], white, 1);
        const w = 0.35, q = ring(u0 - w / 2, R2 + 0.16), v = ring(u0 + w / 2, R2 + 0.16), q0 = ring(u0 - w / 2, R2), v0 = ring(u0 + w / 2, R2);
        for (let i = 0; i < m; i++) { hard.quad(q[i], v[i], v[i + 1], q[i + 1], orange, 1); hard.quad(q0[i], q[i], q[i + 1], q0[i + 1], orange, 1); hard.quad(v[i], v0[i], v0[i + 1], v[i + 1], orange, 1); }
        for (const k of [1, -1]) { const um = (u0 + u1) / 2, el = 0.5, cy = Math.sin(el) * R2, czz = Math.cos(el) * R2 * k; const n = 12; for (let i = 0; i < n; i++) { const a0 = (i / n) * 6.283, a1 = ((i + 1) / n) * 6.283, o = 0.05, P = (t) => [um + Math.cos(t) * 0.62, cy + Math.sin(t) * 0.62 * Math.cos(el) + o * Math.sin(el), czz - Math.sin(t) * 0.62 * Math.sin(el) * k + o * k]; const c0 = [um, cy + o, czz + o * k]; hard.quad(...(k > 0 ? [c0, P(a0), P(a1), c0] : [c0, P(a1), P(a0), c0]), glowC, 3, 0.95); } }
      }
      hard.home();
    };
    tunnel(DOMES[1], DOMES[0]); tunnel(DOMES[0], DOMES[2]); tunnel(DOMES[0], DOMES[3]);
    // an airlock on the near side of the big dome
    {
      const D = DOMES[0], a = -2.12, x = D.x + Math.cos(a) * (D.r + 2.6), z = D.z - Math.sin(a) * (D.r + 2.6);
      hard.at(x, 0, z).lathe(0, 0, 0, [[2.9, -1], [2.8, 1.4], [2.45, 2.5], [1.6, 3.3], [0.5, 3.65], [0.02, 3.68]], 26, white, 1); hard.lathe(0, 1.55, 0, [[2.82, -0.16], [2.86, 0], [2.8, 0.16]], 26, orange, 1);
      hard.at(x, 0, z, a + Math.PI / 2).box(0, 1.2, 2.5, 2.1, 2.5, 0.9, orange, 1); hard.box(0, 1.15, 2.96, 1.6, 2.1, 0.08, grey, 1); hard.box(0, 1.5, 3.01, 0.9, 0.6, 0.05, glowC, 3, 1.1); hard.box(0, 2.62, 2.75, 1.7, 0.16, 0.5, glowC, 3, 1.5); hard.box(0, 0.02, 4.1, 2.6, 0.24, 2.2, grey, 1);
      hard.home(); halo.push(x + Math.cos(a) * 3, 2.7, z - Math.sin(a) * 3);
    }
    // the pad and its lander: a plump copper-bellied thing on four legs
    {
      const [x, z] = PAD, y = ground(x, z);
      hard.at(x, y, z).lathe(0, 0, 0, [[11, -0.4], [11, 0.22], [0.02, 0.24]], 40, grey, 1); hard.lathe(0, 0.25, 0, [[9.4, 0], [8.6, 0.01]], 40, orange, 4);
      for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; hard.lathe(Math.cos(a) * 10.4, 0.2, Math.sin(a) * 10.4, [[0.22, 0], [0.16, 0.35], [0.02, 0.4]], 8, i % 2 ? glowC : lin('#7cc8ff'), 3, 1.5); }
      for (let i = 0; i < 4; i++) { const a = i * 1.5708 + 0.5, c = Math.cos(a), s = Math.sin(a); hard.rod([[c * 2.4, 5, s * 2.4], [c * 5.4, 0.6, s * 5.4]], 0.2, steel, 4, 0, 6); hard.rod([[c * 2.6, 2.6, s * 2.6], [c * 4.4, 2.1, s * 4.4]], 0.13, steel, 4, 0, 5); hard.lathe(c * 5.4, 0.25, s * 5.4, [[1, 0], [0.8, 0.2], [0.2, 0.5]], 10, steel, 4); }
      hard.lathe(0, 0, 0, [[1.0, 1.3], [0.7, 2.2], [2.2, 2.4], [3.3, 3.5], [3.5, 4.7]], 22, gold, 5); hard.lathe(0, 0, 0, [[3.5, 4.7], [3.65, 4.9], [3.5, 5.6], [3.1, 7.6], [2.1, 9.4], [0.9, 10.4], [0.05, 10.7]], 22, white, 1); hard.lathe(0, 5.5, 0, [[3.56, 0], [3.5, 0.5]], 22, orange, 4); hard.rod([[0, 10.6, 0], [0, 12.6, 0]], 0.06, steel, 4, 0, 4); hard.lathe(0, 12.5, 0, [[0.03, 0], [0.16, 0.15], [0.03, 0.32]], 6, lin('#ff6c50'), 3, 2);
      for (const a of [-0.5, -1.4, -2.3]) { hard.at(x + Math.cos(a) * 3.02, y + 7.0, z - Math.sin(a) * 3.02, a + 1.5708, -0.22); const n = 14; for (let i = 0; i < n; i++) { const p = (i / n) * 6.283, q = ((i + 1) / n) * 6.283; hard.quad([0, 0, 0.12], [Math.cos(p) * 0.62, Math.sin(p) * 0.62, 0.12], [Math.cos(q) * 0.62, Math.sin(q) * 0.62, 0.12], [0, 0, 0.12], glowC, 3, 0.9); } hard.lathe(0, 0, 0, [[0.01, 0], [0.01, 0.01]], 3, steel, 4); }
      hard.home();
    }
    // masts with dishes and a field of sun panels
    for (const [x, z, h] of [[-44, -14, 9], [46, -20, 11]]) { const y = ground(x, z); hard.rod([[x, y - 0.5, z], [x, y + h, z]], 0.14, steel, 4, 0, 5); for (let k = 0; k < 3; k++) { const a = k * 2.094; hard.rod([[x, y + h * 0.7, z], [x + Math.cos(a) * 2.6, y, z + Math.sin(a) * 2.6]], 0.03, steel, 4, 0, 3); } hard.at(x, y + h, z, 0.5, -0.9).lathe(0, 0, 0, [[0.1, 0], [0.9, 0.2], [1.6, 0.75]], 18, white, 1); hard.lathe(0, 0, 0, [[1.6, 0.75], [0.9, 0.24], [0.1, 0.05]], 18, grey, 1); hard.home(); hard.lathe(x, y + h + 1, z, [[0.03, 0], [0.13, 0.12], [0.03, 0.25]], 6, lin('#ff5c48'), 3, 1.8); halo.push(x, y + h + 1.1, z); }
    for (let i = 0; i < 5; i++) { const x = 47 + i * 5.4, z = -8 + i * 1.6, y = ground(x, z); hard.rod([[x, y - 0.3, z], [x, y + 1.6, z]], 0.1, steel, 4, 0, 5); hard.at(x, y + 1.9, z, 0.5, 0.75).box(0, 0, 0, 4.6, 0.12, 2.6, steel, 4); hard.box(0, 0.08, 0, 4.4, 0.06, 2.4, lin('#1c2c64'), 6); hard.home(); }
    // someone out in a suit, looking at the view
    { const x = -3.6, z = 18.2, y = ground(x, z) - 0.02; hard.at(x, y, z, 0.5); for (const s of [-1, 1]) { hard.rod([[s * 0.16, 0.05, 0], [s * 0.17, 0.5, 0.03], [s * 0.14, 0.95, 0]], 0.13, white, 1, 0, 8); hard.rod([[s * 0.32, 1.45, 0], [s * 0.46, 1.15, 0.04], [s * 0.4, 0.88, 0.14]], 0.1, white, 1, 0, 8); hard.box(s * 0.16, 0.06, 0.06, 0.24, 0.14, 0.42, grey, 1); } hard.lathe(0, 0.85, 0, [[0.26, 0], [0.34, 0.25], [0.35, 0.6], [0.2, 0.78]], 12, white, 1); hard.box(0, 1.35, 0.33, 0.52, 0.72, 0.24, grey, 1); hard.box(0, 1.6, 0.46, 0.3, 0.08, 0.03, orange, 4); hard.lathe(0, 1.58, 0, [[0.1, 0], [0.26, 0.12], [0.28, 0.3], [0.17, 0.5], [0.02, 0.56]], 14, white, 1); hard.lathe(0, 1.7, -0.07, [[0.1, 0], [0.25, 0.1], [0.22, 0.24], [0.05, 0.34]], 14, gold, 5); hard.home(); }

    const rocks = (() => {
      const raw = new THREE.IcosahedronGeometry(1, 3); raw.deleteAttribute('uv'); raw.deleteAttribute('normal');
      const g = mergeVertices(raw), p = g.attributes.position, m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), list = [], cuts = [[0.8, 0.5, 0.33, 0.8], [-0.6, 0.62, 0.5, 0.78], [0.1, 0.55, -0.83, 0.82], [-0.75, 0.1, -0.65, 0.84], [0.35, 0.93, 0.05, 0.74], [0.2, 0.2, 0.96, 0.85]];
      for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(p, i);
        let k = 1 + 0.2 * noise.noise3d(v.x * 1.3, v.y * 1.3, v.z * 1.3) + 0.07 * noise.noise3d(v.x * 3.4 + 5, v.y * 3.4, v.z * 3.4);
        for (const c of cuts) k = Math.min(k, c[3] / Math.max(v.x * c[0] + v.y * c[1] + v.z * c[2], 0.05)); // broken faces
        p.setXYZ(i, v.x * k, v.y * k * 0.72, v.z * k); }
      g.computeVertexNormals();
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(p.count * 3).fill(0.23), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(p.count * 2).fill(7), 2));
      const n = LITE ? 180 : 300;
      for (let i = 0; i < 4000 && list.length < n; i++) { const a = rng.range(-1.1, 1.1), d = 12 + 130 * Math.pow(rng.next(), 1.6), x = Math.sin(a) * d, z = 62 - Math.cos(a) * d; if (flat(x, z) < 0.85 || d < 26) continue; const s = 0.1 + 1.5 * Math.pow(rng.next(), 7) + 0.0016 * d; list.push(m.compose(new THREE.Vector3(x, ground(x, z) + s * 0.2, z), q.setFromEuler(e.set(rng.range(-0.4, 0.4), rng.range(0, 6), rng.range(-0.4, 0.4))), new THREE.Vector3(s, s * rng.range(0.7, 1.1), s * rng.range(0.7, 1.2))).clone()); }
      const mesh = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial(), list.length);
      list.forEach((q2, i) => mesh.setMatrixAt(i, q2));
      mesh.frustumCulled = false;
      return mesh;
    })();

    // ---------------------------------------------------------------------------------------- lights
    const land = new THREE.Mesh(landG, new THREE.MeshBasicMaterial()), hardM = new THREE.Mesh(hard.geometry(), new THREE.MeshBasicMaterial()), softM = new THREE.Mesh(soft.geometry(), new THREE.MeshBasicMaterial());
    const stub = { uSunMap: { value: null }, uSunMat: { value: new THREE.Matrix4() }, uSunStep: { value: new THREE.Vector2() } };
    const out = litUniforms({ sun: M.sun, sunK: M.sunK, sky: M.shine, skyK: M.shineK, bounce: M.shine, bounceK: M.shineK * 0.4 }, stub);
    const inn = litUniforms({ sun: M.sun, sunK: M.sunK * 0.8, sky: M.in[0], skyK: M.in[1], bounce: M.under[0], bounceK: M.under[1] }, stub);
    const spill = { uDomes: { value: DOMES.map((d) => new THREE.Vector3(d.x, d.z, d.r)) }, uSpill: { value: new THREE.Color(...lin(M.in[0], 0.16 * M.spill)) }, uLamp: { value: new THREE.Color(...lin('#ffc078', 2.2 * M.lamps)) } };
    const trees = leafClumps(atmo, inn, leaves, { sway: 0.05, glow: 0.3, ragged: 1.05, fine: 1.7 });
    const map = bakeSunMap(renderer, scene, [land, hardM, softM, trees, rocks], L, new THREE.Vector3(6, 4, -8), 78, LITE ? 2048 : 3072);
    for (const k of Object.keys(stub)) stub[k].value = map[k].value;
    land.material = dustMaterial(atmo, out, spill);
    const hardMat = litSolid(atmo, out, null, { name: 'MoonWorks', uniforms: spill, pars: SPILL, surface: HARD_SURFACE }).material;
    hardM.material = hardMat;
    rocks.material = hardMat;
    softM.material = litSolid(atmo, inn, null, { name: 'MoonGardenBeds', uniforms: spill, pars: SPILL, surface: SOFT_SURFACE }).material;
    scene.add(land, hardM, softM, trees, rocks);
    const panes = domeGlass(atmo, glass, spill, M);
    scene.add(panes);
    scene.add(halos(atmo, halo, M));

    // --------------------------------------------------------------------------- the rover on its round
    {
      const g = new THREE.Group(), bodyG = roverGeometry(), body = new THREE.Mesh(bodyG, hardMat);
      const dark = new THREE.Mesh(bodyG, new THREE.MeshBasicMaterial({ color: 0x000000 }));
      dark.material.color.setRGB(...lin(M.shine, M.shineK * 0.24));
      dark.matrixAutoUpdate = false; body.matrixAutoUpdate = false;
      dark.frustumCulled = body.frustumCulled = false;
      dark.material.polygonOffset = true; dark.material.polygonOffsetFactor = -2; dark.material.polygonOffsetUnits = -2;
      const m = new THREE.Matrix4(), flatten = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(1, 1, 1), y0 = 0.02;
      // everything slides along the light on to the level track: the black shadow of a world with no air
      flatten.set(1, -L.x / L.y, 0, (y0 * L.x) / L.y, 0, 0, 0, y0, 0, -L.z / L.y, 1, (y0 * L.z) / L.y, 0, 0, 0, 1);
      g.add(body, dark);
      scene.add(g);
      addUpdater((t) => {
        const a = -t * 0.055 + 2.3, x = LOOP.x + Math.cos(a) * LOOP.a, z = LOOP.z + Math.sin(a) * LOOP.b, dx = Math.sin(a) * LOOP.a, dz = -Math.cos(a) * LOOP.b;
        m.compose(new THREE.Vector3(x, 0.015 * Math.sin(t * 5), z), q.setFromEuler(e.set(0.008 * Math.sin(t * 3.1), Math.atan2(-dz, dx), 0.01 * Math.sin(t * 2.3), 'YXZ')), s);
        body.matrix.copy(m); dark.matrix.multiplyMatrices(flatten, m);
        body.matrixWorldNeedsUpdate = dark.matrixWorldNeedsUpdate = true;
      });
    }
    const world = planet(atmo, M, L);
    scene.add(world);
    // on a phone the planet comes in over the big dome
    addUpdater((t, cam) => {
      const tall = clamp((1.3 - cam.aspect) / 0.75, 0, 1);
      planetDir(tall, world.material.uniforms.uDir.value);
      planetDir(tall, panes.material.uniforms.uPlanet.value);
    });
    scene.add(visitor(atmo));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, vignette: 0.36, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.3 - camera.aspect) / 0.75, 0, 1);
        pos.set(lerp(-3, 4, tall) + Math.sin(t * 0.025) * lerp(7, 4, tall), lerp(8.6, 11, tall) + Math.sin(t * 0.019 + 1) * 1.6, lerp(51, 70, tall) + Math.sin(t * 0.016) * 2.5);
        target.set(lerp(-1, 10, tall) + Math.sin(t * 0.021 + 2) * 2, lerp(12.9, 15, tall), -18);
      },
    };
  },
};

// The glow of the gardens on whatever stands near the glass.
const SPILL = /* glsl */ `
  uniform vec3 uDomes[4]; uniform vec3 uSpill; uniform vec3 uLamp;
  vec3 domeGlow(vec3 w, vec3 n) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec3 d = vec3(uDomes[i].x, uDomes[i].z * 0.35, uDomes[i].y) - w;
      float r = max(length(d), 0.1), gap = max(length(d.xz) - uDomes[i].z, 0.0);
      sum += uSpill * clamp(dot(n, d) / r * 0.75 + 0.3, 0.0, 1.0) * exp(-gap / 7.5) * (uDomes[i].z / 15.0);
    }
    return sum;
  }`;

const HARD_SURFACE = /* glsl */ `
  if (kind < 1.5) { alb *= 0.86 + 0.2 * dsNoise3(vW * 0.7) + 0.08 * dsNoise3(vW * 5.0); alb *= mix(vec3(0.62, 0.6, 0.58), vec3(1.0), smoothstep(0.0, 0.9, vW.y)); }
  else if (kind > 2.5 && kind < 3.5) { glow = vCol * uLamp * vInfo.y; }
  else if (kind > 3.5 && kind < 4.5) gloss = 0.9;
  else if (kind > 4.5 && kind < 5.5) { gloss = 2.2; N = safeN(N + (vec3(dsNoise3(vO * 2.7), dsNoise3(vO * 2.7 + 9.0), dsNoise3(vO * 2.7 + 19.0)) - 0.5) * 0.7); }
  else if (kind > 6.5) { alb *= 0.6 + 0.8 * dsNoise3(vW * 3.0); N = safeN(N + (vec3(dsNoise3(vW * 4.0), dsNoise3(vW * 4.0 + 9.0), dsNoise3(vW * 4.0 + 19.0)) - 0.5) * 0.8); }
  else if (kind > 5.5) { vec2 g = abs(fract(vO.xz * 1.6) - 0.5); alb *= 1.0 + 1.4 * smoothstep(0.44, 0.5, max(g.x, g.y)); gloss = 2.0; }
  if (kind < 2.5 || kind > 3.5) glow += alb * domeGlow(vW, N);`;

const SOFT_SURFACE = /* glsl */ `
  if (kind < 1.5) alb *= 0.85 + 0.25 * dsNoise3(vO * 1.7);
  else if (kind < 2.5) { float n = dsNoise(vW.xz * 2.2) * 0.5 + dsNoise(vW.xz * 7.0) * 0.5; alb *= 0.6 + 0.8 * n; ao = 0.72 + 0.28 * dsNoise(vW.xz * 0.45); }
  else if (kind < 3.5) glow = vCol * uLamp * vInfo.y * 1.4;
  else if (kind > 4.5) {
    // the pond: dark, still, and full of the sky
    vec2 q = vW.xz * 1.6; float t = uTime * 0.5;
    N = safeN(vec3((dsNoise(q + t) - 0.5) * 0.09, 1.0, (dsNoise(q + 7.0 - t) - 0.5) * 0.09));
    vec3 R = reflect(V, N); float f = 0.04 + 0.96 * pow(clamp(1.0 + dot(N, V), 0.0, 1.0), 4.0);
    glow = uSkyLight * vec3(0.16, 0.34, 0.36) * (0.5 + f) + vec3(0.12, 0.26, 0.55) * f * smoothstep(0.90, 0.97, dot(R, normalize(vec3(-0.27, 0.27, -0.92))));
    alb *= 0.4;
  }
  if (kind < 4.5 && (kind < 2.5 || kind > 3.5)) glow += alb * uLamp * 0.035;`;

// Moon dust: rough grey ground that throws light straight back, pocked by thousands of small craters.
function dustMaterial(atmo, lights, spill) {
  return new THREE.ShaderMaterial({
    name: 'MoonDust',
    uniforms: { ...atmo.uniforms, ...lights, ...spill },
    vertexShader: 'attribute float aSun; varying float vSun; varying vec3 vN; varying vec3 vW; void main() { vSun = aSun; vN = normal; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + SPILL + /* glsl */ `
      varying float vSun; varying vec3 vN; varying vec3 vW;
      // small craters by the cell: xy the slope, z how bright the fresh rim is
      vec3 pocks(vec2 p, float keep) {
        vec2 i = floor(p); vec3 sum = vec3(0.0);
        for (int k = 0; k < 9; k++) {
          vec2 c = i + vec2(float(k % 3) - 1.0, float(k / 3) - 1.0); vec3 h = dsHash33(vec3(c, 5.0));
          if (h.z > keep) continue;
          float r = 0.12 + 0.30 * h.z / keep; vec2 d = p - c - 0.5 - (h.xy - 0.5) * 0.6; float q = length(d) / r;
          if (q > 1.7) continue;
          float s = q < 1.0 ? 2.0 * q * q * q : -1.6 * exp(-(q - 1.0) * 4.0) * (1.0 - smoothstep(1.2, 1.7, q));
          sum += vec3(d / max(length(d), 1e-3) * s * 0.42, exp(-(q - 1.0) * (q - 1.0) * 30.0));
        }
        return sum;
      }
      void main() {
        vec3 N = safeN(vN);
        vec3 V = cameraPosition - vW; float dist = max(length(V), 0.1); V /= dist;
        vec2 p = vW.xz; float px = max(length(fwidth(p)), 1e-4);
        vec2 g = vec2(0.0); float rim = 0.0;
        vec3 a = pocks(p / 7.0, 0.2) * (1.0 - smoothstep(1.0, 3.5, px)); g += a.xy; rim += a.z;
        a = pocks(p / 2.6 + 11.0, 0.2) * (1.0 - smoothstep(0.35, 1.2, px)); g += a.xy * 0.8; rim += a.z * 0.7;
        a = pocks(p / 0.8 + 5.0, 0.24) * (1.0 - smoothstep(0.1, 0.4, px)); g += a.xy * 0.6; rim += a.z * 0.4;
        float n = dsNoise(p * 0.12) * 0.5 + dsNoise(p * 0.5) * 0.3 + dsNoise(p * 3.0) * 0.2;
        float grit = dsNoise(p * 11.0) * 0.6 + dsNoise(p * 27.0) * 0.4;
        g += (vec2(dsNoise(p * 2.6), dsNoise(p * 2.6 + 19.0)) - 0.5) * 0.36 * (1.0 - smoothstep(0.2, 0.8, px)) + (vec2(dsNoise(p * 9.0), dsNoise(p * 9.0 + 19.0)) - 0.5) * 0.3 * (1.0 - smoothstep(0.05, 0.25, px));
        // the tracks of the rover, lap after lap
        vec2 e = (p - vec2(${LOOP.x.toFixed(1)}, ${LOOP.z.toFixed(1)})) / vec2(${LOOP.a.toFixed(1)}, ${LOOP.b.toFixed(1)});
        float el = length(e), off = (el - 1.0) * el / max(length(e / vec2(${LOOP.a.toFixed(1)}, ${LOOP.b.toFixed(1)})), 1e-4);
        off += 0.22 * sin(p.x * 0.31);
        float lane = abs(abs(off) - 1.12), track = 1.0 - smoothstep(0.24, 0.34 + px, lane), th = atan(e.y, e.x + 1e-5);
        float tread = sin(th * 260.0 + abs(abs(off) - 1.12) * 14.0) * (1.0 - smoothstep(0.03, 0.12, px));
        g = mix(g, vec2(-e.y, e.x) / max(el, 1e-3) * tread * 0.55, track * 0.85);
        N = safeN(N + vec3(-g.x, 0.0, -g.y));
        vec3 alb = mix(vec3(0.115, 0.112, 0.112), vec3(0.215, 0.205, 0.195), n) * (0.86 + 0.28 * grit) * (1.0 + 0.12 * rim) * (1.0 - 0.18 * track);
        alb = mix(alb, vec3(0.25, 0.235, 0.22), 0.5 * smoothstep(0.0, 60.0, vW.y));
        float sun = dist < 200.0 ? min(sunMap(vW, safeN(vN)), smoothstep(0.0, 0.3, vSun)) : vSun;
        float mu0 = max(dot(N, uSunDir), 0.0), mu = max(dot(N, V), 0.05);
        float back = max(dot(V, uSunDir), 0.0);
        vec3 col = alb * uSunLight * sun * (2.0 * mu0 / (mu0 + mu)) * (0.62 + 0.38 * pow(max(mu0, 1e-3), 0.4)) * (0.85 + 0.35 * back * back);
        col += alb * uSkyLight * (0.6 + 0.4 * N.y) * 3.0 + alb * domeGlow(vW, N) * 3.4;
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  });
}

// Flat panes. Most of what they do is catch the sun, the planet and the damp near the ground.
function domeGlass(atmo, glass, spill, M) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(glass.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(glass.nor, 3));
  g.setAttribute('aBall', new THREE.Float32BufferAttribute(glass.mid, 4));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'DomeGlass',
    uniforms: { ...atmo.uniforms, ...spill, uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) }, uPlanet: { value: planetDir() }, uShine: { value: M.eclipse ? 0.25 : 1 }, uIn: { value: new THREE.Color(...lin(M.in[0], 0.05 * M.spill)) } },
    side: THREE.DoubleSide,
    vertexShader: 'attribute vec4 aBall; varying vec4 vB; varying vec3 vN; varying vec3 vW; void main() { vB = aBall; vN = normal; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uSunDir; uniform vec3 uSunLight; uniform vec3 uPlanet; uniform vec3 uIn; uniform float uShine; uniform float uTime;
      varying vec4 vB; varying vec3 vN; varying vec3 vW;
      void main() {
        vec3 V = normalize(vW - cameraPosition);
        vec3 ball = vB.xyz / max(length(vB.xyz), 1e-3), N = normalize(vN * 0.78 + ball * 0.22);
        bool outside = dot(V, N) < 0.0;
        if (!outside) N = -N;
        float f = 0.035 + 0.75 * pow(clamp(1.0 + dot(N, V), 0.0, 1.0), 4.0);
        vec3 R = reflect(V, N);
        float pd = dot(R, uPlanet);
        vec3 refl = vec3(0.006, 0.009, 0.016) + vec3(0.22, 0.42, 0.95) * smoothstep(0.93, 0.985, pd) * uShine + vec3(0.03, 0.06, 0.14) * smoothstep(0.4, 1.0, pd) * uShine;
        // the grey plain, seen upside down in the lower panes
        refl += uSunLight * 0.035 * smoothstep(0.02, -0.25, R.y);
        float sd = max(dot(R, uSunDir), 0.0);
        vec3 glint = uSunLight * (pow(sd, 700.0) * 2.2 + pow(sd, 50.0) * 0.06);
        float damp = smoothstep(0.42, 0.0, vB.y) * (0.5 + 0.5 * dsNoise(vec2(atan(vB.z, vB.x + 1e-5) * 14.0, vB.y * 9.0)));
        float rim = pow(clamp(1.0 - abs(dot(ball, V)), 0.0, 1.0), 3.0);
        vec3 col = refl * f * 2.2 + glint * (outside ? 1.0 : 0.25) + uIn * (0.35 + 1.6 * rim + 0.9 * damp);
        float a = clamp(0.02 + f * 0.35 + 0.16 * rim + 0.07 * damp, 0.0, 0.6);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1008;
  return mesh;
}

function halos(atmo, list, M) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(list, 3));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'GardenLamps',
    uniforms: { uCol: { value: new THREE.Color(...lin('#ffb468', 0.32 * M.lamps)) }, uH: { value: 720 } },
    vertexShader: 'uniform float uH; void main() { vec4 mv = viewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = min(uH * projectionMatrix[1][1] * 0.5 * 3.6 / max(-mv.z, 1.0), 160.0); }',
    fragmentShader: 'uniform vec3 uCol; void main() { float a = max(1.0 - length(gl_PointCoord - 0.5) * 2.0, 0.0); gl_FragColor = vec4(uCol * a * a * (0.5 + 1.5 * a * a), 1.0); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.onBeforeRender = (r) => { mesh.material.uniforms.uH.value = r.getRenderTarget()?.height ?? r.domElement.height; };
  mesh.frustumCulled = false;
  mesh.renderOrder = 1007;
  return mesh;
}

function planetDir(tall = 0, out = new THREE.Vector3()) { const a = lerp(-0.29, -0.09, tall), e = lerp(0.244, 0.33, tall); return out.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)); }

// The blue world: seas, land, ice and wheeling cloud, worked out per pixel on a card far away.
function planet(atmo, M, L) {
  const g = new THREE.PlaneGeometry(2, 2), D = 9000, RAD = Math.tan(0.168) * D, dir = planetDir();
  const pl = M.planetL ? new THREE.Vector3(...M.planetL).normalize() : L;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'BlueWorld',
    uniforms: { ...atmo.uniforms, uDir: { value: dir }, uL: { value: pl }, uEclipse: { value: M.eclipse ?? 0 }, uK: { value: M.eclipse ? 0.0 : M.planetL ? 0.55 : 1.0 } },
    vertexShader: /* glsl */ `
      uniform vec3 uDir; varying vec2 vP; varying vec3 vR; varying vec3 vU;
      void main() {
        vR = normalize(cross(uDir, vec3(0.0, 1.0, 0.0))); vU = cross(vR, uDir);
        vP = position.xy * 1.6;
        vec4 mv = vec4(mat3(viewMatrix) * (uDir * ${D.toFixed(1)} + (vR * vP.x + vU * vP.y) * ${RAD.toFixed(1)}), 1.0);
        gl_Position = projectionMatrix * mv; gl_Position.z = gl_Position.w * 0.99995;
      }`,
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uDir; uniform vec3 uL; uniform float uTime; uniform float uEclipse; uniform float uK; varying vec2 vP; varying vec3 vR; varying vec3 vU;
      float fb(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * dsNoise3(p); p = p * 2.05 + 3.1; a *= 0.52; } return v; }
      vec3 turn(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c); }
      void main() {
        float r = length(vP), px = max(fwidth(r), 1e-4);
        vec3 col = vec3(0.0); float a = 0.0;
        float disc = clamp((1.0 - r) / px + 0.5, 0.0, 1.0);
        if (disc > 0.0) {
          float z = sqrt(max(1.0 - r * r, 0.0));
          vec3 n = normalize(vR * vP.x + vU * vP.y - uDir * z);
          // tilt the axis, and let it turn
          vec3 q = vec3(n.x * 0.94 - n.y * 0.34, n.x * 0.34 + n.y * 0.94, n.z);
          vec3 s = turn(q, uTime * 0.006 + 0.9);
          vec3 w = vec3(fb(s * 1.7), fb(s * 1.7 + 11.0), fb(s * 1.7 + 23.0)) - 0.5;
          float h = fb(s * 1.55 + w * 0.9 + 4.0);
          float land = smoothstep(0.515, 0.535, h);
          float shelf = smoothstep(0.44, 0.53, h);
          vec3 seaC = mix(vec3(0.006, 0.035, 0.14), vec3(0.02, 0.22, 0.34), shelf * shelf);
          float dry = fb(s * 3.1 + 31.0) + 0.25 * (0.4 - abs(abs(q.y) - 0.35));
          vec3 landC = mix(vec3(0.05, 0.13, 0.045), vec3(0.38, 0.27, 0.14), smoothstep(0.46, 0.62, dry));
          landC = mix(landC, vec3(0.75), smoothstep(0.64, 0.72, h + 0.08 * (dry - 0.5)));
          vec3 c = mix(seaC, landC, land);
          c = mix(c, vec3(0.85, 0.9, 0.95), smoothstep(0.80, 0.86, abs(q.y) + 0.10 * (h - 0.5)));
          // cloud in combed bands and wheels, drifting faster than the ground
          vec3 k = turn(q, uTime * 0.0095);
          float lat = k.y;
          k = turn(k, 0.5 * sin(lat * 7.0));
          vec3 cw = vec3(fb(k * 2.6 + 50.0), fb(k * 2.6 + 61.0), 0.0) - vec3(0.5, 0.5, 0.0);
          float cl = fb(k * vec3(2.4, 4.2, 2.4) + cw * 2.3 + vec3(0.0, uTime * 0.004, 0.0));
          float cloud = smoothstep(0.47, 0.68, cl + 0.07 * (fb(k * 13.0) - 0.5));
          float d = dot(n, uL), day = smoothstep(-0.10, 0.26, d), bright = max(d, 0.0);
          float shade = 1.0 - 0.5 * smoothstep(0.47, 0.66, fb((k + turn(uL, 0.0) * 0.02) * vec3(2.4, 4.2, 2.4) + cw * 2.3)) * (1.0 - cloud);
          vec3 lit = c * (0.12 + 1.5 * bright) * shade;
          vec3 R = reflect(uDir, n); float gl = pow(max(dot(R, uL), 0.0), 26.0) * (1.0 - land) * (1.0 - cloud);
          lit += vec3(1.0, 0.85, 0.6) * gl * 0.8;
          lit = mix(lit, vec3(0.96, 0.97, 1.0) * (0.10 + 1.35 * bright), cloud * 0.94);
          // the air: blue over the day side, red along the line of dusk
          float air = pow(1.0 - z, 2.4);
          lit = mix(lit, vec3(0.16, 0.42, 1.0) * (0.25 + 1.1 * bright), clamp(0.10 + air * 0.85, 0.0, 1.0));
          lit += vec3(1.0, 0.32, 0.10) * exp(-(d - 0.10) * (d - 0.10) * 160.0) * 0.09;
          col = lit * day * 1.15;
          // towns on the dark side
          float town = smoothstep(0.60, 0.72, fb(s * 9.0 + 70.0)) * land * step(0.62, dsNoise3(s * 90.0));
          col += vec3(1.0, 0.62, 0.28) * town * (1.0 - smoothstep(-0.25, 0.02, d)) * 0.5 * (1.0 - cloud);
          col = col * uK + uEclipse * (vec3(0.010, 0.004, 0.005) + vec3(1.0, 0.24, 0.06) * exp(-(1.0 - r) * 42.0) * 1.6);
          a = disc;
        }
        vec2 l2 = vec2(dot(uL, vR), dot(uL, vU)); l2 /= max(length(l2), 1e-3);
        float side = 0.5 + 0.5 * dot(vP / max(r, 1e-3), l2), outR = max(r - 1.0, 0.0);
        vec3 halo = vec3(0.12, 0.36, 1.0) * (exp(-outR * 26.0) * 0.75 + exp(-outR * 6.0) * 0.06) * smoothstep(0.18, 0.9, side) * uK;
        halo += uEclipse * (vec3(1.0, 0.30, 0.08) * exp(-outR * 34.0) * 3.4 + vec3(1.0, 0.62, 0.34) * exp(-outR * 5.0) * 0.24 + vec3(0.9, 0.7, 0.6) * exp(-outR * 2.4) * 0.10 * (0.6 + 0.8 * dsNoise(vec2(atan(vP.y, vP.x + 1e-5) * 7.0, outR * 1.5))));
        col = col * disc + halo * (1.0 - disc) * (1.0 - smoothstep(1.3, 1.58, r));
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001;
  return mesh;
}

// A ship high overhead, a spark with a winking lamp.
function visitor(atmo) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 2, 0, 0], 3));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'Visitor',
    uniforms: { ...atmo.uniforms },
    vertexShader: 'uniform float uTime; varying vec3 vC; void main() { float t = fract(uTime / 95.0 + 0.45) * 2.4 - 1.2; vec3 d = vec3(sin(t), 0.30 + 0.07 * cos(t * 2.0), -cos(t)); d += vec3(0.0016, 0.0004, 0.0) * position.x; vec4 mv = vec4(mat3(viewMatrix) * d * 4000.0, 1.0); gl_Position = projectionMatrix * mv; float w = position.x < 0.5 ? 1.0 : (position.x < 1.5 ? step(0.8, fract(uTime * 0.7)) : 0.5); vC = (position.x < 0.5 ? vec3(1.0, 0.95, 0.85) : position.x < 1.5 ? vec3(1.0, 0.3, 0.2) : vec3(0.6, 0.8, 1.0)) * w; gl_PointSize = 5.0; }',
    fragmentShader: 'varying vec3 vC; void main() { float e = max(1.0 - length(gl_PointCoord - 0.5) * 2.0, 0.0); gl_FragColor = vec4(vC * e * 1.6, 1.0); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1002;
  return mesh;
}

// A six-wheeled buggy with a glass nose, pointing along +x.
function roverGeometry() {
  const b = builder(), white = lin('#eceef0'), orange = lin('#f08c3c'), dark = lin('#2c3038'), steel = lin('#b8c0c8'), gold = [0.95, 0.6, 0.2], glow = lin('#fff0c8');
  for (const s of [-1, 1]) for (const x of [-1.7, 0, 1.7]) { b.at(x, 0.52, s * 1.12, 0, Math.PI / 2, 0).lathe(0, 0, 0, [[0.18, -0.2], [0.44, -0.2], [0.52, -0.12], [0.52, 0.12], [0.44, 0.2], [0.18, 0.2]], 16, dark, 1); b.lathe(0, 0, 0, [[0.02, -0.21], [0.2, -0.21], [0.2, 0.21], [0.02, 0.21]], 10, orange, 1); b.home().rod([[x, 0.52, s * 0.95], [x * 0.75, 1.0, s * 0.6]], 0.07, steel, 4, 0, 5); }
  b.home().box(-0.2, 1.12, 0, 4.2, 0.32, 1.7, steel, 4); b.box(-0.75, 1.75, 0, 2.7, 1.1, 1.62, white, 1); b.box(-0.75, 1.62, 0, 2.74, 0.22, 1.66, orange, 1); b.box(-0.75, 2.34, 0, 2.4, 0.12, 1.4, steel, 4);
  b.at(1.15, 1.3, 0).lathe(0, 0, 0, [[0.92, 0], [0.98, 0.35], [0.85, 0.75], [0.5, 1.05], [0.02, 1.16]], 18, gold, 5); b.lathe(0, 0, 0, [[0.98, -0.06], [1.0, 0.08]], 18, white, 1);
  b.home(); for (const s of [-1, 1]) { b.at(1.95, 1.2, s * 0.62, 0, 0, -Math.PI / 2).lathe(0, 0, 0, [[0.02, 0], [0.17, 0.01], [0.17, 0.12], [0.02, 0.14]], 10, glow, 3, 2.2); b.home(); b.box(-2.13, 1.9, s * 0.55, 0.06, 0.16, 0.22, lin('#ff5c40'), 3, 1.4); b.box(-0.75, 1.95, s * 0.83, 1.4, 0.34, 0.05, glow, 3, 0.7); }
  b.rod([[-1.7, 2.3, 0.4], [-1.7, 3.5, 0.4]], 0.035, steel, 4, 0, 4); b.at(-1.7, 3.5, 0.4, 0.4, -0.7).lathe(0, 0, 0, [[0.05, 0], [0.32, 0.08], [0.5, 0.26]], 14, white, 1); b.lathe(0, 0, 0, [[0.5, 0.26], [0.32, 0.1], [0.05, 0.02]], 14, steel, 1);
  b.home().box(-1.55, 2.55, -0.35, 0.7, 0.35, 0.6, orange, 1); b.lathe(-0.6, 2.4, -0.2, [[0.3, 0], [0.3, 0.25], [0.02, 0.27]], 10, lin('#5c8c4c'), 1);
  return b.geometry();
}
