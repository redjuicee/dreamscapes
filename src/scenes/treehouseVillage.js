import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { bough, foliageMaterial, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { createParticles } from '../particles.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';
import { LITE, LIT_GLSL, bakeSunMap, leafClumps, litSolid, litUniforms } from './turtleIsle.js';

// A village high in a forest of ancient trees: round houses built about the trunks, rope bridges,
// spiral stairs and lanterns, with the mist lying far below. The lamps do not move, so the light they
// throw on wood, bark and leaves is worked out once for every corner of every mesh.

const MOODS = {
  // the blue hour, a last strip of peach behind the trunks
  dusk: {
    L: [0.35, 0.2, -0.9], zenith: '#16306c', horizon: '#5c84bc', ground: '#143044', skyCurve: 0.5, sun: '#ff9040', sunK: 2.8, sky: '#5c98e0', skyK: 0.66, bounce: '#3c78ac', bounceK: 0.34,
    glow: [1.5, 9, 0, 1], horizonGlow: 0.34, fog: [0.0036, 0.015, '#2c64ac', 0.55], mist: '#5c98dc', mistK: 0.5, lamps: 1, leaf: ['#3c7c58', '#5ca064', '#84a850'], tip: '#c4d468', stars: 0.4, leafGlow: 0.2,
    exposure: 1.1, bloom: [0.5, 0.65, 0.95], god: 0.3, grade: { contrast: 1.2, saturation: 1.14, lift: '#040c20', gain: '#fffaee' },
  },
  // late sun pouring through the wood
  gold: {
    L: [0.42, 0.34, -0.84], zenith: '#4c84cc', horizon: '#f0c8a0', ground: '#4c5a50', skyCurve: 0.5, sun: '#ffbe74', sunK: 6.4, sky: '#88b4e8', skyK: 0.62, bounce: '#a8a080', bounceK: 0.26,
    glow: [0.9, 6, 20, 1.2], horizonGlow: 0.3, fog: [0.0032, 0.012, '#a8b4c0', 0.45], mist: '#f0d8c0', mistK: 0.72, lamps: 0.8, leaf: ['#2c6430', '#4c8434', '#6c9434'], tip: '#b8c850', leafGlow: 0.3,
    exposure: 0.84, bloom: [0.4, 0.65, 1.25], god: 0.55, grade: { contrast: 1.18, saturation: 1.12, lift: '#0c0a10', gain: '#fffaf0' },
  },
  // moonlight down through the branches
  moon: {
    L: [-0.36, 0.52, -0.76], zenith: '#0a1a3c', horizon: '#3c6c94', ground: '#0c1a2c', skyCurve: 0.7, sun: '#b0d0ff', sunK: 2.4, sky: '#4474ac', skyK: 0.46, bounce: '#305878', bounceK: 0.3,
    glow: [0.3, 5, 0, 1], horizonGlow: 0.35, fog: [0.0046, 0.015, '#34608c', 0.55], mist: '#6c9cc8', mistK: 0.55, lamps: 1, leaf: ['#2c6c60', '#408c74', '#58a078'], tip: '#8ccca4', stars: 1, moon: 1,
    exposure: 1.25, bloom: [0.55, 0.65, 0.85], god: 0.4, grade: { contrast: 1.12, saturation: 1.1, lift: '#040a1c' },
  },
  // early, green and pink, everything still half asleep in the haze
  morning: {
    L: [-0.5, 0.36, -0.72], zenith: '#5ca4d8', horizon: '#e8c8c4', ground: '#4c7c74', skyCurve: 0.5, sun: '#ffd0a4', sunK: 5.6, sky: '#8cc8e8', skyK: 0.6, bounce: '#90b0a0', bounceK: 0.3,
    glow: [0.6, 6, 0, 1.2], horizonGlow: 0.25, fog: [0.0036, 0.012, '#7cb8bc', 0.5], mist: '#c4e4e0', mistK: 0.68, lamps: 0.55, leaf: ['#2c6438', '#4c843c', '#74983c'], tip: '#b8cc64', leafGlow: 0.35,
    exposure: 0.8, bloom: [0.35, 0.65, 1.25], god: 0.5, grade: { contrast: 1.2, saturation: 1.18, lift: '#080c14', gain: '#fffcf6' },
  },
};

export default {
  id: 'treehouse-village',
  title: 'Treehouse Village',
  subtitle: 'Round houses, rope bridges and lanterns, high among ancient trees',
  swatch: ['#ffb45c', '#2c4c78'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['dusk', 'gold', 'moon', 'morning'])];
    const L = new THREE.Vector3(...M.L).normalize();
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir: L, sunColor: [M.sun, M.moon ? 0.45 : 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]] }, stars: M.stars ?? 0,
      clouds: { cover: 0.4, scale: 1.4, lit: [M.sun, 0.7], shade: M.zenith, opacity: 0.6, height: 0.2, wind: [0.003, 0.001] },
      ...(M.moon ? { moon: { dir: L, color: ['#f4f2e6', 1.5], sizeDeg: 1.9 } } : {}),
    });

    // ----------------------------------------------------------------------------------- the trees
    const near = [
      { x: 19, z: -15, r: 5.4, h: 128 }, { x: -25, z: -27, r: 6.2, h: 134 }, { x: 1, z: -66, r: 7.0, h: 140 },
      { x: 50, z: -50, r: 5.8, h: 130 }, { x: -58, z: -62, r: 6.6, h: 136 }, { x: 34, z: -96, r: 6.4, h: 138 }, { x: -29, z: -108, r: 6.8, h: 140 },
    ];
    const far = [];
    for (let tries = 0; tries < 400 && far.length < (LITE ? 24 : 34); tries++) {
      const z = rng.range(-340, -118), x = rng.range(-1, 1) * (70 - z * 0.75), r = rng.range(4.5, 8.5);
      if (Math.abs(x - 12) < 9 && z > -240) continue; // leave a lane of light
      if ([...near, ...far].every((t) => Math.hypot(t.x - x, t.z - z) > 24)) far.push({ x, z, r, h: rng.range(125, 165) });
    }
    const wood = [], leaves = [], twigs = [];
    const greens = M.leaf.map((c) => lin(c)), tip = lin(M.tip);
    const trunkR = (T, y) => T.r * (1 + 1.1 * Math.exp(-y / 9)) * (1 - 0.34 * clamp(y / T.h, 0, 1));
    const trunkX = (T, y) => [T.x + T.bend * 5 * Math.sin(y * 0.022 + T.ph), T.z + T.bend * 4 * Math.sin(y * 0.019 + T.ph * 2)];
    const leaf = (p, s, n, ao, k = rng.range(0.8, 1.2)) => { const c = rng.pick(greens), q = n[1] > 0.1 ? rng.next() * 0.6 : 0; leaves.push({ p, s, n, ao, c: c.map((v, i) => lerp(v, tip[i], q) * k) }); };
    [...near, ...far].forEach((T, q) => {
      const close = q < near.length;
      T.bend = rng.range(-1, 1) * (close ? 0.5 : 1); T.ph = rng.range(0, 6);
      const pts = [], rad = [];
      const steps = close ? 54 : 16;
      for (let i = 0; i <= steps; i++) { const y = -4 + (T.h + 4) * Math.pow(i / steps, 1.15); const [x, z] = trunkX(T, y); pts.push([x, y, z]); rad.push(trunkR(T, Math.max(y, 0))); }
      const lobes = rng.range(0, 6);
      wood.push(tube(pts, rad, close ? 40 : 14, (a, t) => 1 + (0.1 + 0.22 * Math.exp(-t * 14)) * (Math.sin(a * 5 + lobes + t * 3) * 0.6 + Math.sin(a * 9 + lobes * 2 - t * 5) * 0.4)));
      // limbs and the leaves they carry
      const n = close ? 9 : 6;
      for (let i = 0; i < n; i++) {
        const y0 = close ? lerp(79, T.h - 14, (i + rng.next() * 0.6) / n) : lerp(72, T.h - 10, (i + rng.next() * 0.6) / n);
        const a = i * 2.4 + lobes, len = rng.range(16, 27) * (1 - 0.3 * (y0 / T.h));
        const [x, z] = trunkX(T, y0), d = [Math.cos(a), Math.sin(a)];
        const at = (t) => [x + d[0] * len * t, y0 + len * (0.55 * t - 0.42 * t * t) + 1.2 * Math.sin(t * 5 + i), z + d[1] * len * t + 1.4 * Math.sin(t * 4 + i * 2)];
        const N = close ? 8 : 4, r0 = T.r * rng.range(0.24, 0.36);
        const lp = [], lr = [];
        for (let k = 0; k <= N; k++) { lp.push(at(k / N)); lr.push(r0 * (1 - 0.86 * (k / N))); }
        wood.push(tube(lp, lr, close ? 9 : 5, () => 1));
        const count = close ? (LITE ? 20 : 34) : 9;
        for (let k = 0; k < count; k++) {
          const t = rng.range(0.32, 1.06), c = at(Math.min(t, 1)), spread = (close ? 5.6 : 8) * (0.6 + 0.5 * t);
          const u = rng.range(0, 6.283), v = rng.range(-0.5, 1), f = Math.sqrt(1 - Math.min(v * v, 1)), e = Math.cbrt(rng.next());
          const nrm = [Math.cos(u) * f, v * 0.9, Math.sin(u) * f];
          leaf([c[0] + nrm[0] * spread * e, c[1] + nrm[1] * spread * e * 0.62, c[2] + nrm[2] * spread * e], (close ? rng.range(1.7, 3.1) : rng.range(4, 7)), nrm, lerp(0.35, 1, smoothstep(-0.6, 0.8, v)) * (0.5 + 0.5 * e));
        }
      }
    });

    [[0, 47.5, -1.9, 15], [0, 67.5, 0.4, 13], [0, 47, 0.7, 12], [1, 71.5, 1.2, 17], [1, 53, -2.3, 14], [1, 54, 0.6, 11], [2, 66, 0.3, 15], [2, 44, 2.6, 15], [2, 67, 2.7, 13], [3, 72, 2.5, 15], [3, 55, 1.4, 13], [4, 59, 0.6, 15], [5, 62, 2.2, 14], [6, 70, 0.5, 14]].forEach(([q, y0, a, len]) => {
      const T = near[q], [x, z] = trunkX(T, y0), d = [Math.cos(a), Math.sin(a)];
      const at = (t) => [x + d[0] * (3 + len * t), y0 + len * (0.5 * t - 0.36 * t * t), z + d[1] * (3 + len * t) + 1.2 * Math.sin(t * 4)];
      wood.push(tube([0, 0.25, 0.5, 0.75, 1].map(at), [1.25, 0.95, 0.65, 0.4, 0.12], 9, () => 1));
      for (let k = 0; k < (LITE ? 26 : 44); k++) {
        const c = at(rng.range(0.35, 0.92)), u = rng.range(0, 6.283), v = rng.range(-0.6, 1), f = Math.sqrt(1 - Math.min(v * v, 1)), e = Math.cbrt(rng.next()), S = 3.4;
        leaf([c[0] + Math.cos(u) * f * S * e, c[1] + v * S * 0.6 * e, c[2] + Math.sin(u) * f * S * e], rng.range(0.8, 1.5), [Math.cos(u) * f, v, Math.sin(u) * f], lerp(0.4, 1, smoothstep(-0.6, 0.8, v)));
      }
      for (let k = 0; k < 5; k++) { const c = at(rng.range(0.3, 1)), l = rng.range(2, 6); for (let i = 0; i < l / 0.55; i++) leaf([c[0] + k * 0.3 - 0.6, c[1] - i * 0.55, c[2]], 0.42 * (1 - 0.06 * i), [0, 0.3, 0.6], 0.8); }
    });

    // --------------------------------------------------------------------------------- the village
    const b = builder();
    const lamps = []; // [x, y, z, strength]
    const P = { wall: ['#b0804c', '#a4703c', '#c09058', '#94643c', '#b88858'].map((c) => lin(c)), roof: ['#7c4a34', '#5c5a48', '#8c5438', '#4c5c58', '#6c4438'].map((c) => lin(c)), dark: lin('#5c3e28'), pale: lin('#c8a474'), rope: lin('#a88c60'), moss: lin('#5c7434') };
    const blooms = [lin('#f08cac'), lin('#ffd4dc'), lin('#f8b860'), lin('#c49cf0')];
    const hang = (x, y, z, len, k = 1) => { // greenery trailing from an edge
      for (let i = 0; i < len / 0.42; i++) leaves.push({ p: [x + rng.range(-0.18, 0.18), y - i * 0.42, z + rng.range(-0.18, 0.18)], s: rng.range(0.3, 0.52) * k * (1 - 0.4 * (i * 0.42) / len), n: [0, 0.4, 0.6], ao: 0.9, c: rng.next() < 0.14 ? rng.pick(blooms) : rng.pick(greens).map((v) => v * 1.25) });
    };
    const lantern = (x, y, z, s = 1, drop = 0.6) => {
      b.home().rod([[x, y, z], [x, y - drop, z]], 0.03, P.rope, 4, 0, 3);
      const c = y - drop;
      b.lathe(x, c - 0.62 * s, z, [[0.03, 0], [0.24 * s, 0.05 * s], [0.34 * s, 0.3 * s], [0.24 * s, 0.56 * s], [0.05, 0.62 * s]], 8, [0.5, 0.5, 0.5], 5, 1);
      b.lathe(x, c - 0.08 * s, z, [[0.3 * s, 0], [0.02, 0.2 * s]], 8, P.dark, 4);
      lamps.push([x, c - 0.3 * s, z, 1.0 * s]);
    };
    const face = (x, y, z, r, a) => b.at(x + Math.cos(a) * r, y, z - Math.sin(a) * r, a + Math.PI / 2);
    // windows carry their own (u, v) in the colour, and draw their arch and bars in the shader
    const pane = (w, h, lit) => {
      b.box(0, h / 2, 0, w * 1.25, h * 1.16, 0.18, P.dark, 4);
      b.quad([-w / 2, 0, 0.12], [w / 2, 0, 0.12], [w / 2, h, 0.12], [-w / 2, h, 0.12], null, 3, lit, [[0, 0, w / h], [1, 0, w / h], [1, 1, w / h], [0, 1, w / h]]);
    };
    // a deck round a trunk, with its braces, rail and lanterns; `open` lists headings left free for bridges
    const deck = (T, y, R, open = [], detail = 1) => {
      const [x, z] = trunkX(T, y), rt = trunkR(T, y);
      b.at(x, y, z).lathe(0, 0, 0, [[rt * 0.7, -0.35], [R, -0.35], [R + 0.08, -0.05], [R, 0], [rt * 0.7, 0.01]], 28, P.pale, 6);
      const n = Math.round(R * 1.5);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.283, c = Math.cos(a), s = -Math.sin(a);
        if (i % 2 === 0) b.home().rod([[x + c * (R - 0.5), y - 0.3, z + s * (R - 0.5)], [x + c * rt * 0.95, y - R * 0.75, z + s * rt * 0.95]], 0.2, P.dark, 4, 0, 5);
        b.home().rod([[x + c * rt, y - 0.45, z + s * rt], [x + c * (R - 0.1), y - 0.45, z + s * (R - 0.1)]], 0.13, P.dark, 4, 0, 4);
      }
      if (!detail) return;
      const m = Math.round(R * 2.6);
      const free = (a) => open.some((o) => Math.abs(Math.atan2(Math.sin(a - o), Math.cos(a - o))) < 1.15 / R + 0.05);
      for (let i = 0; i < m; i++) {
        const a = (i / m) * 6.283, a1 = ((i + 1) / m) * 6.283, p = [x + Math.cos(a) * (R - 0.15), z - Math.sin(a) * (R - 0.15)], q = [x + Math.cos(a1) * (R - 0.15), z - Math.sin(a1) * (R - 0.15)];
        if (!free(a)) b.home().rod([[p[0], y, p[1]], [p[0], y + 1.15, p[1]]], 0.07, P.dark, 4, 0, 5);
        if (!free(a) && !free(a1)) for (const h of [1.1, 0.62]) b.rod([[p[0], y + h, p[1]], [(p[0] + q[0]) / 2, y + h - 0.1, (p[1] + q[1]) / 2], [q[0], y + h, q[1]]], 0.035, P.rope, 4, 0, 3);
        if (!free(a) && rng.next() < 0.34) hang(p[0], y + 0.1, p[1], rng.range(1, 3.6));
        if (i % 6 === 2 && !free(a)) { b.home().rod([[p[0], y + 1.1, p[1]], [p[0], y + 2.3, p[1]], [p[0] + Math.cos(a) * 0.4, y + 2.4, p[1] - Math.sin(a) * 0.4]], 0.05, P.dark, 4, 0, 4); lantern(p[0] + Math.cos(a) * 0.4, y + 2.4, p[1] - Math.sin(a) * 0.4, 0.9, 0.2); }
      }
    };
    const shingled = (x, y, z, R, h, inner, col) => {
      const p = [[R, -0.5], [R + 1.15, -0.5], [R * 0.86 + inner * 0.14, h * 0.17], [R * 0.6 + inner * 0.4, h * 0.42], [R * 0.3 + inner * 0.7, h * 0.72], [inner + 0.25, h * 0.96], [inner, h * 1.05]];
      b.at(x, y, z).lathe(0, 0, 0, p, 26, col, 2);
      b.lathe(0, -0.62, 0, [[R - 0.2, 0], [R + 0.86, 0.08]], 26, P.dark, 4);
    };
    // a round house with the trunk standing up through its roof
    const ringHouse = (T, y, R, { h = 3.9, roof = rng.pick(P.roof), wall = rng.pick(P.wall), door = -1.6, lit = 1, windows = 9 } = {}) => {
      const [x, z] = trunkX(T, y), rt = trunkR(T, y);
      b.at(x, y, z).lathe(0, 0, 0, [[R, 0], [R * 1.015, h * 0.5], [R, h]], 30, wall, 1);
      for (const q of [0.12, h - 0.2]) b.lathe(0, q, 0, [[R, -0.12], [R + 0.13, -0.08], [R + 0.13, 0.12], [R, 0.16]], 30, P.dark, 4);
      for (let i = 0; i < windows; i++) {
        const a = door + ((i + 0.5) / windows) * 6.283;
        if (Math.sin(-a) < -0.75) continue; // nobody can see the back
        face(x, y + 1.15, z, R + 0.03, a); pane(1.15, 1.75, lit * (rng.next() < 0.86 ? rng.range(0.75, 1.1) : 0.08));
        b.box(0, -0.22, 0.32, 1.5, 0.3, 0.5, P.dark, 4);
        const [wx, wz] = [x + Math.cos(a) * (R + 0.4), z - Math.sin(a) * (R + 0.4)];
        for (let k = 0; k < 5; k++) leaves.push({ p: [wx + rng.range(-0.6, 0.6) * Math.sin(a), y + 1.15 + rng.range(-0.1, 0.14), wz + rng.range(-0.6, 0.6) * Math.cos(a)], s: rng.range(0.2, 0.32), n: [Math.cos(a), 0.6, -Math.sin(a)], ao: 1, c: rng.next() < 0.5 ? rng.pick(blooms) : rng.pick(greens) });
        lamps.push([x + Math.cos(a) * (R + 1.0), y + 1.8, z - Math.sin(a) * (R + 1.0), 0.5 * lit]);
      }
      face(x, y, z, R + 0.02, door);
      b.box(0, 1.2, 0, 1.6, 2.55, 0.24, P.dark, 4); b.box(0, 1.1, 0.08, 1.15, 2.2, 0.22, lin('#3c7470'), 1);
      b.lathe(0, 2.6, 0, [[0.95, 0], [0.8, 0.5], [0.4, 0.8], [0.02, 0.9]], 10, P.dark, 4, 0, 3.1416, 0);
      shingled(x, y + h, z, R, R * 0.74, Math.max(rt * 0.96, 0.1), roof);
      for (const k of h > 4.2 ? [-0.5, 0.75] : [0.3]) { // dormers
        const a = door + 0.9 + k, q = R * 0.8;
        face(x, y + h + R * 0.05 + 1.15, z, q, a); b.box(0, 0.7, -1.2, 1.7, 2.2, 3.4, wall, 1); b.at(x + Math.cos(a) * (q + 0.5), y + h + R * 0.05 + 1.15, z - Math.sin(a) * (q + 0.5), a + Math.PI / 2); pane(0.95, 1.35, lit);
        for (const m of [-1, 1]) b.quad(...(m > 0 ? [[1.15, 1.45, 0.35], [1.15, 1.45, -3.6], [0, 2.5, -3.6], [0, 2.5, 0.35]] : [[-1.15, 1.45, -3.6], [-1.15, 1.45, 0.35], [0, 2.5, 0.35], [0, 2.5, -3.6]]), roof, 2);
        b.quad([-0.95, 1.5, 0.2], [0.95, 1.5, 0.2], [0, 2.4, 0.2], [0, 2.4, 0.2], wall, 4);
      }
      { const a = door - 0.75; face(x, y + h, z, R * 0.62, a); b.box(0, R * 0.42, 0, 0.95, R * 0.62, 0.95, lin('#8c8478'), 4); b.box(0, R * 0.74, 0, 1.2, 0.25, 1.2, lin('#6c665c'), 4); }
      b.home();
      for (let i = 0; i < R * 5; i++) { // ivy and flowers creeping over the eaves
        const a = rng.range(0, 6.283), t = Math.pow(rng.next(), 1.6), q = lerp(R + 0.9, R * 0.62 + rt * 0.38, t);
        if (noise.noise(a * 1.7 + y, t * 2) < 0.05) continue;
        leaves.push({ p: [x + Math.cos(a) * q, y + h + lerp(-0.35, R * 0.33, t), z - Math.sin(a) * q], s: rng.range(0.35, 0.75), n: [Math.cos(a) * 0.7, 0.8, -Math.sin(a) * 0.7], ao: 0.95, c: rng.next() < 0.12 ? rng.pick(blooms) : rng.pick(greens) });
      }
      const e = Math.round(R);
      for (let i = 0; i < e; i++) { const a = door + 0.35 + (i / e) * 6.283; if (Math.sin(-a) > -0.6 && rng.next() < 0.75) lantern(x + Math.cos(a) * (R + 0.75), y + h - 0.45, z - Math.sin(a) * (R + 0.75), 0.75, 0.45); }
    };
    // a pod like an acorn, hung on ropes or sitting on a bracket
    const acorn = (x, y, z, R, { roof = rng.pick(P.roof), wall = rng.pick(P.wall), rope = 14, aim = -1.4, lit = 1 } = {}) => {
      b.at(x, y, z).lathe(0, 0, 0, [[0.05, -R * 0.95], [R * 0.42, -R * 0.78], [R * 0.8, -R * 0.32], [R, R * 0.2], [R * 0.97, R * 0.75], [R * 0.9, R * 1.0]], 22, wall, 1);
      b.lathe(0, R * 0.05, 0, [[R * 0.98, 0], [R + 0.12, 0.05], [R + 0.12, 0.25], [R, 0.3]], 22, P.dark, 4);
      shingled(x, y + R * 1.0, z, R * 0.95, R * 1.35, 0.12, roof);
      b.at(x, y, z).rod([[0, R * 2.2, 0], [0, R * 2.3 + rope, 0]], 0.09, P.rope, 4, 0, 5);
      for (const k of [-0.95, 0, 0.95]) { face(x, y + R * 0.28, z, R * 1.0 + 0.02, aim + k); pane(R * 0.42, R * 0.52, lit); }
      b.home();
      lantern(x, y - R * 0.95, z, 0.8, 0.5);
      lamps.push([x + Math.cos(aim) * (R + 1.2), y + 0.6, z - Math.sin(aim) * (R + 1.2), 0.7 * lit]);
    };
    // a stair winding round a trunk
    const spiral = (T, y0, y1, a0, dir = 1) => {
      const n = Math.round((y1 - y0) / 0.42);
      let prev = null;
      for (let i = 0; i < n; i++) {
        const y = lerp(y0, y1, (i + 0.5) / n), [x, z] = trunkX(T, y), r = trunkR(T, y), a = a0 + (dir * i * 1.0) / (r + 1);
        face(x, y, z, r + 0.75, a); b.box(0, 0, 0, 1.05, 0.14, 2.1, P.pale, 6);
        const o = [x + Math.cos(a) * (r + 1.7), y + 1.05, z - Math.sin(a) * (r + 1.7)];
        b.home();
        if (i % 2 === 0) { b.rod([[o[0], y, o[2]], o], 0.05, P.dark, 4, 0, 4); if (prev) b.rod([prev, o], 0.04, P.rope, 4, 0, 3); prev = o; }
        if (i % 11 === 5) lantern(o[0], y + 1.5, o[2], 0.75, 0.1);
      }
    };
    // a rope bridge that sags between two points
    const bridge = (A, B, sag, W = 1.7, lit = 5) => {
      const len = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]), n = Math.round(len / 0.55);
      const dx = B[0] - A[0], dz = B[2] - A[2], l = Math.hypot(dx, dz), s = [-dz / l, dx / l], yaw = Math.atan2(-dz, dx);
      const at = (t) => [lerp(A[0], B[0], t), lerp(A[1], B[1], t) - sag * 4 * t * (1 - t), lerp(A[2], B[2], t)];
      for (let i = 0; i <= n; i++) {
        const p = at(i / n), q = at(Math.min(1, (i + 0.5) / n)), o = at(Math.max(0, (i - 0.5) / n));
        b.at(p[0], p[1], p[2], yaw, 0, Math.atan2(q[1] - o[1], Math.hypot(q[0] - o[0], q[2] - o[2]))).box(0, 0, 0, 0.44, 0.09, W + rng.range(-0.1, 0.1), rng.next() < 0.5 ? P.pale : P.pale.map((v) => v * 0.8), 6);
      }
      b.home();
      const N = Math.round(len / 1.6);
      for (const k of [-1, 1]) {
        const side = (t, h, out = 0) => { const p = at(t); return [p[0] + s[0] * k * (W / 2 + out), p[1] + h, p[2] + s[1] * k * (W / 2 + out)]; };
        const top = (t) => 1.15 + 0.35 * Math.pow(Math.abs(2 * t - 1), 2);
        const rope = [], low = [];
        for (let i = 0; i <= N; i++) { const t = i / N; rope.push(side(t, top(t), 0.12)); low.push(side(t, -0.05)); }
        b.rod(rope, 0.055, P.rope, 4, 0, 4);
        b.rod(low, 0.05, P.rope, 4, 0, 4);
        for (let i = 0; i < N; i++) { b.rod([side(i / N, 0), side((i + 0.5) / N, top((i + 0.5) / N) - 0.03, 0.12), side((i + 1) / N, 0)], 0.022, P.rope, 4, 0, 3); }
      }
      for (let i = 0; i < lit; i++) { const t = (i + 0.5) / lit, p = at(t), k = i % 2 ? 1 : -1; lantern(p[0] + s[0] * k * (W / 2 + 0.12), p[1] + 1.2, p[2] + s[1] * k * (W / 2 + 0.12), 0.7, 0.3); }
      for (let i = 0; i < len / 3; i++) { const t = rng.range(0.04, 0.96), p = at(t), k = rng.sign(); hang(p[0] + s[0] * k * W / 2, p[1], p[2] + s[1] * k * W / 2, rng.range(0.6, 1.9), 0.8); }
    };
    const rim = (T, y, R, to) => { const [x, z] = trunkX(T, y), a = Math.atan2(-(to[1] - z), to[0] - x); return { p: [x + Math.cos(a) * (R - 0.2), y, z - Math.sin(a) * (R - 0.2)], a }; };
    const link = (T, y, R, U, v, S, sag, W, n) => {
      const c = trunkX(U, v), d = trunkX(T, y), A = rim(T, y, R, c), B = rim(U, v, S, d);
      (T.open ??= {})[y] = [...(T.open[y] ?? []), A.a]; (U.open ??= {})[v] = [...(U.open[v] ?? []), B.a];
      bridge(A.p, B.p, sag, W, n);
    };
    const [TA, TB, TC, TD, TE, TF, TG] = near;
    link(TA, 53, 11.6, TB, 58, 12.4, 3.4, 1.9, 6);
    link(TB, 58, 12.4, TC, 50, 12.8, 3.2, 1.8, 6);
    link(TA, 53, 11.6, TD, 60, 10.6, 2.6, 1.8, 5);
    link(TC, 50, 12.8, TD, 60, 10.6, 4, 1.8, 6);
    link(TB, 58, 12.4, TE, 66, 11, 3, 1.8, 5);
    link(TC, 73, 9.4, TF, 70, 10, 3, 1.7, 5);
    link(TC, 50, 12.8, TG, 55, 10.6, 3.6, 1.7, 5);
    link(TA, 71, 8.6, TC, 73, 9.4, 4.6, 1.6, 6);
    // out of the picture past our shoulder, so that we stand among it all
    bridge(rim(TB, 58, 12.4, [-60, 44]).p, [-46, 61, 40], 2.4, 1.9, 4);

    const o = (T, y) => T.open?.[y] ?? [];
    deck(TA, 53, 11.6, o(TA, 53)); ringHouse(TA, 53, 8.8, { door: -2.5, windows: 11, h: 4.3, roof: P.roof[2], wall: P.wall[0] });
    deck(TA, 71, 8.6, o(TA, 71)); ringHouse(TA, 71, 5.7, { door: -2.2, windows: 9, roof: P.roof[3], wall: P.wall[2] });
    deck(TA, 38.5, 9.4); ringHouse(TA, 38.5, 6.4, { door: -1.0, windows: 7, roof: P.roof[1], wall: P.wall[3] });
    spiral(TA, 39, 53, 2.2); spiral(TA, 58, 71, -2.4);
    deck(TB, 58, 12.4, o(TB, 58)); ringHouse(TB, 58, 9.4, { door: -0.7, windows: 12, h: 4.4, roof: P.roof[3], wall: P.wall[4] });
    deck(TB, 42, 10); ringHouse(TB, 42, 6.9, { door: -1.4, windows: 9, roof: P.roof[0], wall: P.wall[1] });
    deck(TB, 76, 9); ringHouse(TB, 76, 6.6, { door: -1.5, windows: 9, roof: P.roof[2], wall: P.wall[0] });
    spiral(TB, 42.5, 58, -2.6); spiral(TB, 63, 76, -0.2);
    deck(TC, 50, 12.8, o(TC, 50)); ringHouse(TC, 50, 9.8, { door: -1.9, windows: 12, h: 4.6, roof: P.roof[4], wall: P.wall[2] });
    deck(TC, 73, 9.4, o(TC, 73)); ringHouse(TC, 73, 7.2, { door: -1.2, roof: P.roof[1], wall: P.wall[1] });
    deck(TC, 31, 10); ringHouse(TC, 31, 7.6, { roof: P.roof[3] });
    spiral(TC, 31.5, 50, -0.4); spiral(TC, 55, 73, -2.6);
    deck(TD, 60, 10.6, o(TD, 60)); ringHouse(TD, 60, 8, { roof: P.roof[0] }); deck(TD, 42, 9); ringHouse(TD, 42, 6.8); deck(TD, 80, 8.4); ringHouse(TD, 80, 6.2);
    deck(TE, 66, 11, o(TE, 66)); ringHouse(TE, 66, 8.4, { roof: P.roof[2] }); deck(TE, 46, 10); ringHouse(TE, 46, 7.6);
    deck(TF, 70, 10, o(TF, 70)); ringHouse(TF, 70, 7.6); deck(TF, 44, 10); ringHouse(TF, 44, 7.8);
    deck(TG, 55, 10.6, o(TG, 55)); ringHouse(TG, 55, 8); deck(TG, 80, 9); ringHouse(TG, 80, 7);
    acorn(-7.5, 73.5, -31, 2.7, { roof: P.roof[2], rope: 16 });
    acorn(35, 47, -28, 2.5, { roof: P.roof[0], rope: 34, aim: -1.9 });
    acorn(-40, 72, -42, 2.8, { roof: P.roof[4], rope: 18, aim: -1.0 });
    acorn(17, 66, -56, 2.6, { roof: P.roof[1], rope: 24 });
    // lights of the houses further off
    for (const T of far) if (T.z > -260) for (let k = 0; k < 2; k++) { const y = rng.range(32, 86), R = rng.range(8, 10.5); deck(T, y, R, [], 0); ringHouse(T, y, R - 2.6, { windows: 7 }); }

    // smoke from a few chimneys is added below; now let the lamps light everything they reach
    const grid = new Map();
    const key = (x, y, z) => `${Math.floor(x / 14)},${Math.floor(y / 14)},${Math.floor(z / 14)}`;
    lamps.forEach((l) => { const k = key(l[0], l[1], l[2]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(l); });
    let cacheKey = '', cache = [];
    const lampAt = (x, y, z, nx, ny, nz) => {
      const k = key(x, y, z);
      if (k !== cacheKey) {
        cacheKey = k; cache = [];
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let q = -1; q <= 1; q++) { const c = grid.get(key(x + i * 14, y + j * 14, z + q * 14)); if (c) cache.push(...c); }
      }
      let s = 0;
      for (const l of cache) {
        const dx = l[0] - x, dy = l[1] - y, dz = l[2] - z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 190) continue;
        const d = Math.sqrt(d2) + 1e-3, f = (dx * nx + dy * ny + dz * nz) / d;
        const w = nx === 0 && ny === 0 && nz === 0 ? 0.6 : Math.max(0, f * 0.8 + 0.2);
        s += (l[3] * w * (1 - d2 / 190)) / (d2 * 0.55 + 0.9);
      }
      return s;
    };
    const lampOn = (g) => {
      const p = g.attributes.position.array, n = g.attributes.normal.array, out = new Float32Array(p.length / 3);
      for (let i = 0; i < out.length; i++) out[i] = lampAt(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
      g.setAttribute('aLamp', new THREE.BufferAttribute(out, 1));
      return g;
    };
    const warm = lin('#ff9a48');
    leaves.forEach((o2) => { const s = lampAt(o2.p[0], o2.p[1], o2.p[2], 0, 0, 0) * M.lamps; o2.lamp = Math.min(s, 1.4); });

    const houses = new THREE.Mesh(lampOn(b.geometry()), new THREE.MeshBasicMaterial());
    const trunkG = lampOn(mergeGeometries(wood));
    wood.forEach((g) => g.dispose());
    const trunks = new THREE.Mesh(trunkG, new THREE.MeshBasicMaterial());
    const stub = { uSunMap: { value: null }, uSunMat: { value: new THREE.Matrix4() }, uSunStep: { value: new THREE.Vector2() } };
    const lights = litUniforms(M, stub);
    // a clump under a lamp simply takes some of its colour
    leaves.forEach((o2) => { if (o2.lamp > 0.02) { const k = o2.lamp / Math.max(M.skyK, 0.3); o2.c = o2.c.map((v, i) => v + (v * 0.7 + 0.02) * warm[i] * k * 1.6); } });
    const crowns = leafClumps(atmo, lights, leaves, { sway: 0.14, glow: M.leafGlow ?? 0.45, ragged: 1.15, fine: 1.9 });
    const map = bakeSunMap(renderer, scene, [houses, trunks, crowns], L, new THREE.Vector3(0, 62, -50), 105);
    for (const k of Object.keys(stub)) lights[k].value = map[k].value;

    const lampCol = { uMistTint: { value: new THREE.Color(...lin(M.mist, M.mistK)) }, uLampCol: { value: new THREE.Color(...lin('#ff9a48', 1.7 * M.lamps)) }, uLamp: { value: new THREE.Color(...lin('#ffae58', 2.6 * Math.max(M.lamps, 0.3))) } };
    houses.material = litSolid(atmo, lights, null, {
      name: 'TreeHouses', uniforms: lampCol,
      vertexPars: 'attribute float aLamp; varying float vLamp;', vertex: 'vLamp = aLamp;',
      pars: 'uniform vec3 uLampCol; uniform vec3 uLamp; varying float vLamp;' + MIST_IN,
      finish: 'col = intoMist(col, vW); gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);',
      surface: /* glsl */ `
        float near = 1.0 - smoothstep(0.05, 0.22, px);
        vec3 e = vec3(N.z, 0.0, -N.x); e /= max(length(e), 1e-3);
        if (kind < 1.5) {
          // upright planks, bent round the wall
          float a = atan(N.z, N.x + 1e-5) * 9.0;
          float id = floor(a), f = abs(fract(a) - 0.5);
          alb *= 0.72 + 0.5 * dsHash12(vec2(id, floor(vO.y * 0.12) + 3.0));
          alb *= 0.78 + 0.4 * dsNoise(vec2(a * 7.0, vO.y * 0.9));
          alb *= 1.0 - 0.5 * near * smoothstep(0.42, 0.5, f);
        } else if (kind < 2.5) {
          // shingles, with moss where it stays damp
          float row = vO.y * 2.6, r = floor(row);
          float a = atan(N.z, N.x + 1e-5) * 13.0 + 0.5 * mod(r, 2.0);
          alb *= 0.62 + 0.7 * dsHash12(vec2(floor(a), r));
          alb *= mix(1.0, 0.62 + 0.5 * smoothstep(0.0, 0.35, fract(row)), near);
          alb *= 1.0 - 0.3 * near * smoothstep(0.42, 0.5, abs(fract(a) - 0.5));
          float m = smoothstep(0.5, 0.68, dsNoise3(vO * 0.5) * 0.65 + dsNoise3(vO * 1.7) * 0.35);
          alb = mix(alb, vec3(0.10, 0.17, 0.05), m * 0.75);
          gloss = 0.15;
        } else if (kind < 3.5) {
          vec2 q = vec2(vCol.x - 0.5, vCol.y);
          float w = vCol.z;
          // an arch: half as wide as it is high at most
          float up = max(q.y - (1.0 - 0.5 * w), 0.0) / w;
          float in1 = 0.5 - length(vec2(q.x, up));
          float bars = min(abs(q.x), abs(q.y - 0.5) * 0.9 / w) ;
          float d = min(in1, min(q.y, 1.0));
          float cut = smoothstep(0.0, 0.03 + px, d) * mix(1.0, smoothstep(0.02, 0.045, bars), near);
          alb = vec3(0.10, 0.06, 0.035);
          vec3 room = uLamp * (0.35 + 0.9 * exp(-3.0 * length(vec2(q.x * 0.9, q.y - 0.42)))) * (0.85 + 0.3 * dsNoise(vW.xy * 1.3));
          glow = room * vInfo.y * cut;
          gloss = 0.5 * cut;
        } else if (kind < 4.5) alb *= 0.8 + 0.4 * dsNoise3(vO * 2.4);
        else if (kind < 5.5) { glow = uLamp * 1.9 * (0.9 + 0.1 * sin(uTime * 3.0 + vW.x * 5.0 + vW.z * 3.0)); alb = vec3(0.4, 0.3, 0.2); }
        else {
          float k = vO.x * 2.6 + 0.4 * dsNoise(vO.xz * 0.2);
          alb *= (0.66 + 0.45 * dsHash12(vec2(floor(k), 1.0))) * (1.0 - 0.4 * near * smoothstep(0.42, 0.5, abs(fract(k) - 0.5))) * (0.8 + 0.4 * dsNoise(vec2(vO.x * 9.0, vO.z * 0.9)));
          alb = mix(alb, vec3(0.12, 0.17, 0.06), 0.5 * smoothstep(0.55, 0.75, dsNoise3(vO * 0.6)));
        }
        ao = N.y < -0.3 ? 0.55 : 1.0;
        glow += alb * uLampCol * vLamp;`,
    }).material;
    trunks.material = barkMaterial(atmo, lights, lampCol);

    // ------------------------------------------------------------------------- haze, glow and life
    scene.add(halos(atmo, lamps, M));
    scene.add(mistSheets(atmo, M));
    scene.add(smoke(atmo, lights, M, [[19, 82, -13, 0], [-25, 72, -26, 1], [1, 65.5, -64, 2], [50, 74, -49, 3]]));
    {
      const flies = createParticles({ rng, count: 34, box: [70, 34, 60], color: ['#d8ff8c', 3.2], size: 0.09, velocity: [0.1, 0.05, 0], sway: 1.6, opacity: 1, twinkle: 1 });
      scene.add(flies.object); addUpdater(flies.update);
      const motes = createParticles({ rng, count: LITE ? 160 : 320, box: [80, 50, 70], color: [M.sun, 0.55], size: 0.06, velocity: [0.15, -0.12, 0.05], sway: 0.6, opacity: 0.5 });
      scene.add(motes.object); addUpdater(motes.update);
    }
    // a branch of our own tree reaches in overhead
    {
      const lightB = { sunDir: L, sun: lin(M.sun, M.sunK * 0.5), sky: lin(M.sky, M.skyK), ground: lin(M.bounce, M.bounceK) };
      const g = bough({ rng, light: lightB, bark: lin('#4a3626'), dark: lin(M.leaf[0], 0.7), leaf: lin(M.leaf[1], 1.0), tip: lin(M.tip, 0.9), twigs: 15, cards: LITE ? 420 : 760, cardSize: 0.05 });
      const mat = foliageMaterial(atmo, { shape: 'leaf', cells: 3, glow: lin(M.sun, 0.9), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.02, speed: 0.7, key: 'treehouse-bough' }) });
      const near2 = plant(g, mat, [{ x: -24, y: 74, z: 29, k: 19, yaw: -0.3, tx: 0.1, tz: -0.35 }, { x: 25, y: 80, z: 30, k: 17, yaw: 3.5, tx: 0, tz: 0.42 }], () => 0);
      scene.add(near2);
      addUpdater(() => { near2.visible = camera.aspect > 0.9; }); // on a phone it would hide the village
    }
    scene.add(houses, trunks, crowns);

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.god ? { strength: M.god, threshold: 1.1, tint: M.sun } : null, vignette: 0.42, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.3 - camera.aspect) / 0.75, 0, 1);
        pos.set(lerp(-4, -2, tall) + Math.sin(t * 0.031) * 6, 65 + Math.sin(t * 0.023 + 1) * 3, lerp(37, 56, tall) + Math.sin(t * 0.019) * 3);
        target.set(lerp(0, 2, tall) + Math.sin(t * 0.017 + 2) * 2.5, lerp(58, 59, tall), -30);
      },
    };
  },
};

// A tube through points, its radius shaped by lobe(angle, t). aBark = (distance round, distance along, size, 0).
function tube(pts, rad, seg, lobe) {
  const pos = [], nor = [], bark = [], idx = [];
  const n = pts.length;
  const D = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3();
  let along = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(i - 1, 0)], c = pts[Math.min(i + 1, n - 1)];
    D.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]).normalize();
    if (i) along += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    X.set(1, 0, 0.001).addScaledVector(D, -D.x).normalize();
    Y.crossVectors(D, X);
    const slope = (rad[Math.min(i + 1, n - 1)] - rad[Math.max(i - 1, 0)]) / Math.max(Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), 1e-3);
    for (let s = 0; s <= seg; s++) {
      const an = ((s % seg) / seg) * 6.28318, r = rad[i] * lobe(an, i / (n - 1));
      const dr = rad[i] * (lobe(an + 0.05, i / (n - 1)) - lobe(an - 0.05, i / (n - 1))) / 0.1 / Math.max(r, 1e-3);
      const c1 = Math.cos(an), s1 = Math.sin(an);
      const e = [c1 + s1 * dr, s1 - c1 * dr];
      pos.push(pts[i][0] + (X.x * c1 + Y.x * s1) * r, pts[i][1] + (X.y * c1 + Y.y * s1) * r, pts[i][2] + (X.z * c1 + Y.z * s1) * r);
      const v = [X.x * e[0] + Y.x * e[1] - D.x * slope, X.y * e[0] + Y.y * e[1] - D.y * slope, X.z * e[0] + Y.z * e[1] - D.z * slope], l = Math.hypot(...v) || 1;
      nor.push(v[0] / l, v[1] / l, v[2] / l);
      bark.push((s / seg) * 6.28318 * rad[Math.floor(n / 2)], along, rad[i], 0);
      if (i < n - 1 && s < seg) { const k = i * (seg + 1) + s; idx.push(k, k + 1, k + seg + 1, k + 1, k + seg + 2, k + seg + 1); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aBark', new THREE.Float32BufferAttribute(bark, 4));
  g.setIndex(idx);
  return g;
}

// whatever stands in the mist fades into it from below
const MIST_IN = /* glsl */ `
  uniform vec3 uMistTint;
  vec3 intoMist(vec3 col, vec3 w) {
    float n = dsNoise(w.xz * 0.05 + uTime * 0.03) * 7.0;
    vec3 rd = w - cameraPosition;
    vec3 m = mix(atmoBase(normalize(vec3(rd.x, 0.06 * length(rd), rd.z))), uMistTint, 0.55) * 0.66;
    return mix(col, m, 1.0 - smoothstep(22.0, 46.0, w.y + n));
  }`;

function barkMaterial(atmo, lights, lampCol) {
  return new THREE.ShaderMaterial({
    name: 'AncientBark',
    uniforms: { ...atmo.uniforms, ...lights, ...lampCol },
    vertexShader: /* glsl */ `
      attribute vec4 aBark; attribute float aLamp;
      varying vec4 vB; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying float vLamp;
      void main() { vB = aBark; vN = normal; vW = position; vLamp = aLamp; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      uniform vec3 uLampCol; ${MIST_IN}
      varying vec4 vB; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying float vLamp;
      // long plates of bark parted by deep furrows that wander and join
      float furrow(vec2 p) {
        p.x += 0.9 * dsNoise(p * vec2(0.35, 0.11)) + 0.25 * dsNoise(p * vec2(1.4, 0.5));
        float a = abs(dsNoise(p * vec2(1.05, 0.13)) - 0.5) * 2.0;
        float b = abs(dsNoise(p * vec2(2.3, 0.34) + 7.0) - 0.5) * 2.0;
        return smoothstep(0.0, 0.42, a) * 0.72 + smoothstep(0.0, 0.5, b) * 0.28;
      }
      void main() {
        vec3 N = safeN(vN);
        vec3 T = vec3(N.z, 0.0, -N.x); T /= max(length(T), 1e-3);
        vec3 U = cross(N, T);
        float px = max(length(fwidth(vW)), 1e-4);
        float fine = 1.0 - smoothstep(0.12, 0.7, px);
        vec2 p = vB.xy;
        float h = furrow(p);
        if (fine > 0.02) {
          float e = 0.06 + px;
          float hx = furrow(p + vec2(e, 0.0)), hy = furrow(p + vec2(0.0, e * 2.0));
          N = safeN(N + (T * (hx - h) / e - U * (hy - h) / (e * 2.0)) * 0.34 * fine);
        }
        vec3 alb = mix(vec3(0.045, 0.030, 0.022), vec3(0.30, 0.205, 0.135), h);
        alb *= 0.72 + 0.55 * dsNoise(p * vec2(4.0, 1.1));
        float m = dsNoise3(vW * 0.16) * 0.6 + dsNoise3(vW * 0.7) * 0.3 + dsNoise3(vW * 2.6) * 0.14;
        float moss = smoothstep(0.5, 0.66, m + 0.13 * N.z + 0.22 * max(N.y, 0.0));
        alb = mix(alb, mix(vec3(0.05, 0.095, 0.03), vec3(0.19, 0.26, 0.075), h * 0.6 + 0.4 * dsNoise3(vW * 5.0)), moss * 0.85);
        float sun = sunMap(vW, N);
        float ao = 0.45 + 0.55 * h;
        vec3 col = litBy(alb, N, sun, ao) + alb * uLampCol * vLamp * (0.5 + 0.5 * h);
        // the edge of a trunk against the light
        vec3 V = safeN(vW - cameraPosition);
        float rim = pow(clamp(1.0 + dot(V, safeN(vN)), 0.0, 1.0), 3.0) * max(dot(V, uSunDir), 0.0);
        col += alb * uSunLight * rim * 0.9 * mix(0.35, 1.0, sun);
        col = intoMist(col, vW);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// A soft ring of light in the damp air round every lamp.
function halos(atmo, lamps, M) {
  const g = new THREE.BufferGeometry();
  const list = lamps.filter((l) => l[3] > 0.6);
  g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((l) => [l[0], l[1], l[2]]), 3));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'LampHalos',
    uniforms: { ...atmo.uniforms, uCol: { value: new THREE.Color(...lin('#ff9840', 0.36 * M.lamps)) }, uH: { value: 800 } },
    vertexShader: `uniform float uH; varying vec3 vView; void main() { vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; gl_PointSize = min(uH * projectionMatrix[1][1] * 0.5 * 3.4 / max(-mv.z, 1.0), 220.0); }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + `uniform vec3 uCol; varying vec3 vView; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = max(1.0 - d, 0.0); gl_FragColor = vec4(uCol * a * a * (0.6 + 1.6 * a * a) * exp(-length(vView) * 0.0035), 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.onBeforeRender = (r) => { mesh.material.uniforms.uH.value = r.getRenderTarget()?.height ?? r.domElement.height; };
  mesh.frustumCulled = false;
  mesh.renderOrder = 1005;
  return mesh;
}

// The mist far below, in level sheets.
function mistSheets(atmo, M) {
  const pos = [], lay = [];
  [6, 11, 16, 21, 26].forEach((y, k) => { for (const [x, z] of [[-420, 60], [420, 60], [420, -520], [-420, 60], [420, -520], [-420, -520]]) { pos.push(x, y, z); lay.push(k); } });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'ForestMist',
    uniforms: { ...atmo.uniforms, uTint: { value: new THREE.Color(...lin(M.mist, M.mistK)) } },
    vertexShader: 'attribute float aLayer; varying vec3 vW; varying vec3 vView; varying float vK; void main() { vW = position; vK = aLayer; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uTint; varying vec3 vW; varying vec3 vView; varying float vK;
      void main() {
        vec2 drift = vec2(0.03, 0.012) * uTime;
        vec2 p = vW.xz * 0.02 + vK * 3.7 + drift;
        p += 0.5 * vec2(dsNoise(p * 1.3 + 9.0), dsNoise(p * 1.3 + 31.0));
        float n = dsNoise(p) * 0.55 + dsNoise(p * 2.6 + drift) * 0.29 + dsNoise(p * 6.0) * 0.16;
        float lo = 0.12 + 0.085 * vK;
        float a = smoothstep(lo, lo + 0.34, n) * 0.62;
        float dist = max(length(vView), 1.0);
        a *= 1.0 - smoothstep(260.0, 460.0, dist);
        if (a < 0.004) discard;
        vec3 rd = (vW - cameraPosition) / dist;
        vec3 col = mix(atmoBase(normalize(vec3(rd.x, 0.06, rd.z))), uTint, 0.55) * (0.1 + 1.25 * n * n + 0.35 * dsNoise(p * 3.1 + 5.0) + 0.045 * vK);
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1003;
  return mesh;
}

// Thin smoke from the hearths.
function smoke(atmo, lights, M, from) {
  const per = 9, n = from.length * per, quad = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  const A = new Float32Array(n * 4);
  from.forEach((f, i) => { for (let k = 0; k < per; k++) A.set([f[0] + 2.4, f[1] - 6, f[2] + 2.6, k / per + i * 0.137], (i * per + k) * 4); });
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'HearthSmoke',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: /* glsl */ `
      attribute vec4 aA; uniform float uTime; varying vec2 vQ; varying float vT; varying float vS; varying vec3 vView;
      void main() {
        float t = fract(uTime * 0.045 + aA.w);
        vec3 c = aA.xyz + vec3(3.0 * t * t + 0.4 * sin(t * 9.0 + aA.w * 30.0), 11.0 * t, 1.5 * t);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += position.xy * (0.7 + 4.6 * t);
        vQ = position.xy * 2.0; vT = t; vS = aA.w * 40.0; vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      varying vec2 vQ; varying float vT; varying float vS; varying vec3 vView;
      void main() {
        float a = max(1.0 - length(vQ), 0.0) * smoothstep(0.2, 0.7, dsNoise(vQ * 1.6 + vS)) * smoothstep(0.0, 0.12, vT) * (1.0 - vT) * 0.34;
        if (a < 0.004) discard;
        gl_FragColor = vec4(atmoFog(uSkyLight * 0.75 + uSunLight * 0.08, vView), a);
      }`,
    transparent: true, depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1004;
  return mesh;
}
