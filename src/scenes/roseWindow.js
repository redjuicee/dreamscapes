import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { DEG, clamp, lerp, lin, sunDirection } from '../util.js';

// Inside a great stone nave with the sun coming through stained glass. The glass is painted once at
// load into textures; everything the light touches then looks the glass up along the way back to the
// sun, so the pools on the floor, the shafts in the dust and the window itself are all one pattern.
//
// Metres. The end wall is the plane z = 0 and the nave runs towards the camera (+z). x is across,
// with the sunny side at -x (the whole building is mirrored for the seeds that want it the other way).

const FACE = 6.45; // the nave wall
const PIER = 7; // the line of piers, between nave and aisle
const BACK = 7.55; // the same wall seen from the aisle
const OUTER = 13; // the outer wall of the aisle
const BAY = 6.4;
const B = BAY / 2;
const BAYS = 6;
const SPRING = 7.1; // where the arcade arches start
const VAULT = { y: 13, h: 8.4 };
const AISLE = { y: SPRING, h: 3.2, x: (BACK + OUTER) / 2, a: (OUTER - BACK) / 2 };
const ROSE = { y: 14.2, r: 5.8 };
const HIGH = { half: 1.5, sill: 13.35, top: 18.9 }; // windows of the upper wall
const LOW = { half: 1.35, sill: 2.8, top: 8.4 }; // windows of the aisle
const LANCET = { half: 0.92, sill: 2.9, top: 7.2, step: 2.35 }; // the five below the rose
const END = { x0: -6.5, y0: 1.5, w: 13, h: 19 }; // the part of the end wall that is painted
const POINT = 0.35; // how pointed the arches are: their centres sit this far past the middle
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const PALETTES = [
  {
    // ruby and sapphire, noon
    sun: ['#fff0dc', 17], side: ['#ffe9cc', 7], sky: ['#fff4e6', 2.35], stone: '#c4b196', ambient: ['#8c90b8', 0.5], bounce: ['#d08a80', 0.6], haze: ['#4c4a72', 0.16], air: 0.85,
    glass: { field: '#0a2ccc', petal: '#d40a1c', heart: '#ffb020', edge: '#ffe2a0', round: '#1c62f0', flower: '#e81430', band: '#ff9a18', outer: '#5a10b0', leaf: '#0c9a58' },
    pale: ['#ffe6b8', '#ffc860', '#5a86ff', '#e84050'],
    candle: 1, grade: { contrast: 1.08, saturation: 1.12, lift: '#0a0812' },
  },
  {
    // emerald and gold, late in the day
    sun: ['#ffe0a8', 17], side: ['#ffd488', 9], sky: ['#ffe8c0', 2.0], stone: '#c4b08e', ambient: ['#8aa4b4', 0.5], bounce: ['#c8a050', 0.55], haze: ['#46505a', 0.17], air: 0.75,
    glass: { field: '#04784a', petal: '#ffb01c', heart: '#ff6a18', edge: '#fff0b0', round: '#0aa070', flower: '#ffc83c', band: '#d8480e', outer: '#0c5a78', leaf: '#8ac020' },
    pale: ['#fff0c0', '#ffd050', '#38b878', '#ff9438'],
    candle: 1, grade: { contrast: 1.08, saturation: 1.1, lift: '#0c0c08' },
  },
  {
    // the moon behind indigo glass, and candles
    sun: ['#d8e2ff', 13], side: ['#c4d6ff', 6], sky: ['#dce6ff', 1.7], stone: '#aeaab0', ambient: ['#6478bc', 0.58], bounce: ['#6c74c8', 0.5], haze: ['#222c60', 0.16], air: 0.85,
    glass: { field: '#1822a8', petal: '#8a4cff', heart: '#f4f6ff', edge: '#d4ecff', round: '#0c6cc0', flower: '#58e0ff', band: '#c46cff', outer: '#1440a0', leaf: '#18b8b0' },
    pale: ['#c8dcff', '#8cb4ff', '#9a78ff', '#58d0f0'],
    candle: 3.6, grade: { contrast: 1.08, saturation: 1.08, lift: '#04061a' },
  },
  {
    // the roof long gone: a clear morning, ivy and grass
    ruin: true,
    sun: ['#fff0d8', 15], side: ['#ffe4bc', 13], sky: ['#fff2e0', 2.3], stone: '#c8bca2', ambient: ['#a8c0e0', 1.15], bounce: ['#a8a070', 0.3], haze: ['#9cc0e0', 0.42], air: 0.55,
    glass: { field: '#0a48c8', petal: '#e0301c', heart: '#ffc020', edge: '#fff0b8', round: '#0c8a68', flower: '#ff8a18', band: '#ffc428', outer: '#3a20b0', leaf: '#58b028' },
    pale: ['#fff0c8', '#ffd468', '#4aa0e8', '#f06048'],
    candle: 0, grade: { contrast: 1.07, saturation: 1.08, lift: '#080a10' },
  },
];

// ------------------------------------------------------------------------------------------ shapes

// A pointed arch over |u| <= 1, from 0 at the springing to 1 at the point.
const TIP = Math.sqrt(1 + 2 * POINT);
const arch = (u) => Math.sqrt(Math.max((1 + POINT) ** 2 - (Math.abs(u) + POINT) ** 2, 0)) / TIP;
const rise = (half) => half * TIP; // the height of an arch drawn with true circles
const springOf = (w) => w.top - rise(w.half);
const naveCeil = (x, z) => VAULT.y + VAULT.h * Math.max(arch(x / FACE), arch(z / B));

// Collects surfaces in one indexed mesh. inf = [kind of surface, a number of its own]: sweeps and posts
// give the length round their curve, for surfaces that need laying out flat; the nave puts occlusion there.
export function mesher() {
  const pos = [];
  const nor = [];
  const inf = [];
  const idx = [];
  const tri = (a, b, c) => {
    const [ax, ay, az] = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-14) return;
    // turn every triangle to face the way its normals point
    if (nx * (nor[a * 3] + nor[b * 3]) + ny * (nor[a * 3 + 1] + nor[b * 3 + 1]) + nz * (nor[a * 3 + 2] + nor[b * 3 + 2]) >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };
  const api = {
    pos, nor, inf, idx,
    grid(nu, nv, fn, kind) {
      const b = pos.length / 3;
      for (let i = 0; i <= nu; i++) {
        for (let j = 0; j <= nv; j++) {
          const [x, y, z, nx, ny, nz, own = 1] = fn(i / nu, j / nv);
          const l = Math.hypot(nx, ny, nz) || 1;
          pos.push(x, y, z);
          nor.push(nx / l, ny / l, nz / l);
          inf.push(kind, own);
        }
      }
      for (let i = 0; i < nu; i++) {
        for (let j = 0; j < nv; j++) {
          const a = b + i * (nv + 1) + j;
          const c = a + nv + 1;
          tri(a, c, a + 1);
          tri(a + 1, c, c + 1);
        }
      }
    },
    // Drag a profile along a path. path: [{ p, o, b }] with o and b the two directions of the profile's
    // plane; profile: [[along o, along b]], listed so that the solid is on its left.
    sweep(path, profile, kind) {
      const seg = profile.slice(1).map((q, i) => {
        const da = q[0] - profile[i][0], db = q[1] - profile[i][1];
        const l = Math.hypot(da, db) || 1;
        return [-db / l, da / l];
      });
      const soft = (i, k) => {
        const s = seg[i], t = seg[i + k];
        return t && s[0] * t[0] + s[1] * t[1] > 0.5 ? [s[0] + t[0], s[1] + t[1]] : s;
      };
      const run = [0];
      for (let i = 1; i < path.length; i++) run.push(run[i - 1] + Math.hypot(...path[i].p.map((q, k) => q - path[i - 1].p[k])));
      for (let i = 0; i < seg.length; i++) {
        const n = [soft(i, -1), soft(i, 1)];
        api.grid(path.length - 1, 1, (u, v) => {
          const at = Math.round(u * (path.length - 1));
          const { p, o, b } = path[at];
          const [a, c] = profile[i + v];
          const m = n[v];
          return [p[0] + o[0] * a + b[0] * c, p[1] + o[1] * a + b[1] * c, p[2] + o[2] * a + b[2] * c, o[0] * m[0] + b[0] * m[1], o[1] * m[0] + b[1] * m[1], o[2] * m[0] + b[2] * m[1], run[at]];
        }, kind);
      }
    },
    // A turned or clustered post. outline(a) -> [x, z, nx, nz] about its axis; steps: [height, how much wider].
    post(cx, cz, outline, around, steps, kind, a0 = 0, a1 = Math.PI * 2) {
      const seg = steps.slice(1).map((q, i) => {
        const dy = q[0] - steps[i][0], dr = q[1] - steps[i][1];
        const l = Math.hypot(dy, dr) || 1;
        return [dy / l, -dr / l];
      });
      const soft = (i, k) => {
        const s = seg[i], t = seg[i + k];
        return t && s[0] * t[0] + s[1] * t[1] > 0.6 ? [s[0] + t[0], s[1] + t[1]] : s;
      };
      const rim = Array.from({ length: around + 1 }, (_, i) => outline(a0 + ((a1 - a0) * i) / around));
      rim[0][4] = Math.hypot(rim[0][0], rim[0][1]);
      for (let i = 0; i < seg.length; i++) {
        const n = [soft(i, -1), soft(i, 1)];
        api.grid(around, 1, (u, v) => {
          const [x, z, nx, nz] = rim[Math.round(u * around)];
          const [y, w] = steps[i + v];
          const l = Math.hypot(x, z) || 1;
          return [cx + x + (x / l) * w, y, cz + z + (z / l) * w, nx * n[v][0], n[v][1], nz * n[v][0], u * (a1 - a0) * rim[0][4]];
        }, kind);
      }
    },
    // A flat wall with arched holes. put(s, y) -> position; holes: { c, half, lo(s), hi(s) }.
    wall(s0, s1, y0, y1, holes, put, n, kind, ds = 0.55, dy = 0.9) {
      const cuts = new Set([s0, s1]);
      for (let s = s0; s < s1; s += ds) cuts.add(s);
      for (const h of holes) for (let i = 0; i <= 14; i++) cuts.add(h.c - h.half * Math.cos((i / 14) * Math.PI));
      const ss = [...cuts].filter((s) => s >= s0 && s <= s1).sort((a, b) => a - b).filter((s, i, a) => !i || s - a[i - 1] > 1e-4);
      for (let i = 0; i < ss.length - 1; i++) {
        const [a, b] = [ss[i], ss[i + 1]];
        const mid = (a + b) / 2;
        const here = holes.filter((h) => Math.abs(mid - h.c) < h.half).sort((p, q) => p.lo(mid) - q.lo(mid));
        let from = y0;
        const cut = (g) => (s) => Math.min(g(s), y1(s)); // a broken wall may stop short of the arch
        const strip = (lo, hi) => {
          if (hi(mid) - lo(mid) < 1e-3) return;
          const rows = Math.max(1, Math.round((hi(mid) - lo(mid)) / dy));
          api.grid(1, rows, (u, v) => {
            const s = u ? b : a;
            const l = lo(s);
            return [...put(s, l + (Math.max(hi(s), l) - l) * v), ...n];
          }, kind);
        };
        for (const h of here) {
          strip(from, cut(h.lo));
          from = cut(h.hi);
        }
        strip(from, y1);
      }
    },
  };
  return api;
}

export const circleArc = (cx, cy, r, a0, a1, n) => Array.from({ length: n + 1 }, (_, i) => {
  const a = a0 + ((a1 - a0) * i) / n;
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, Math.cos(a), Math.sin(a)];
});
// The outline of an arched opening: up one side, over the point, down the other. [s, y, outward s, outward y]
function archPath(c, half, y0, spring, n = 10) {
  const R = half * (1 + POINT);
  const e = Math.acos(POINT / (1 + POINT)); // where the two circles meet
  const right = circleArc(c - half * POINT, spring, R, 0, e, n);
  const left = right.map(([s, y, os, oy]) => [2 * c - s, y, -os, oy]);
  const out = [...left, ...right.reverse()];
  if (y0 < spring) {
    out.unshift([c - half, y0, -1, 0]);
    out.push([c + half, y0, 1, 0]);
  }
  return out;
}
const arched = (c, half, spring, grow = 0) => (s) => {
  const q = Math.abs(s - c) + half * POINT;
  const R = half * (1 + POINT) + grow;
  return spring + Math.sqrt(Math.max(R * R - q * q, 0));
};

// A bundle of round shafts seen from above: [distance, angle, radius] each.
function bundle(core, shafts) {
  return (a) => {
    const dx = Math.cos(a), dz = Math.sin(a);
    let best = core, nx = dx, nz = dz;
    for (const [d, at, r] of shafts) {
      const cx = Math.cos(at) * d, cz = Math.sin(at) * d;
      const along = dx * cx + dz * cz;
      const off = cx * cx + cz * cz - along * along;
      if (off > r * r) continue;
      const t = along + Math.sqrt(r * r - off);
      if (t > best) {
        best = t;
        nx = (dx * t - cx) / r;
        nz = (dz * t - cz) / r;
      }
    }
    return [dx * best, dz * best, nx, nz];
  };
}

// The stretches of a path that satisfy a test, as paths of their own.
function runs(path, keep) {
  const out = [[]];
  for (const q of path) {
    if (keep(q)) out[out.length - 1].push(q);
    else if (out[out.length - 1].length) out.push([]);
  }
  return out.filter((r) => r.length > 1);
}

// One side of one bay, x > 0, z from -B to B. A ruined bay has no vault and its wall stops at top(z);
// span says how much is left of the arch that crossed the nave there.
function halfBay({ top = null, span = 1 } = {}) {
  const m = mesher();
  const tall = top ? Math.min(top(-B), top(B)) : 99;
  // --- the pier, a core with eight shafts round it
  const shafts = [];
  for (let i = 0; i < 8; i++) shafts.push([i % 2 ? 0.58 : 0.64, (i * Math.PI) / 4, i % 2 ? 0.17 : 0.25]);
  m.post(PIER, -B, bundle(0.6, shafts), 48, [
    [0, 0.34], [0.26, 0.34], [0.32, 0.28], [0.52, 0.27], [0.6, 0.32], [0.7, 0.3], [0.78, 0.15], [0.86, 0.19], [0.93, 0.05], [0.98, 0],
    [3.5, 0], [3.55, 0.06], [3.63, 0.07], [3.7, 0], [5.95, 0], [6.0, 0.07], [6.08, 0.07], [6.13, 0.01],
    [6.4, 0.06], [6.62, 0.17], [6.78, 0.33], [6.8, 0.38], [7.0, 0.38], [7.04, 0.32], [SPRING, 0.32],
  ], 1);
  // --- the arch between two piers, moulded right round from the nave to the aisle
  const half = B - 0.95;
  const roll = (a, x, r, from, to, n = 4) => Array.from({ length: n + 1 }, (_, i) => {
    const t = (from + ((to - from) * i) / n) * DEG;
    return [a + Math.cos(t) * r, x + Math.sin(t) * r];
  });
  const front = [[0.82, FACE], [0.8, FACE - 0.13], [0.7, FACE - 0.15], [0.62, FACE], ...roll(0.47, FACE + 0.08, 0.12, 330, 150), [0.32, FACE + 0.22], ...roll(0.2, FACE + 0.27, 0.11, 330, 150), [0.04, FACE + 0.42], [0, FACE + 0.46]];
  const profile = [...front, ...front.map(([a, x]) => [a, FACE + BACK - x]).reverse()];
  const lift = (path) => path.map(([z, y, oz, oy]) => ({ p: [0, y, z], o: [0, oy, oz], b: [1, 0, 0] }));
  m.sweep(lift(archPath(0, half, SPRING, SPRING, 9)), profile, 3);
  const over = arched(0, half, SPRING, 0.82);
  const under = (s) => (Math.abs(s) < half + 0.82 ? over(s) : SPRING);
  const flat = (v) => () => v;
  const capped = (y) => (top ? (z) => Math.min(y, top(z)) : flat(y));
  m.wall(-B, B, under, capped(10.4), [], (s, y) => [FACE, y, s], [-1, 0, 0], 0, 0.32);
  m.wall(-B, B, under, (s) => AISLE.y + AISLE.h * arch(s / B) + 0.1, [], (s, y) => [BACK, y, s], [1, 0, 0], 0, 0.5);
  // --- string courses
  const course = (y, x, out) => m.sweep([-B, B].map((z) => ({ p: [x, y, z], o: [0, 1, 0], b: [1, 0, 0] })), [[0.18, 0], [0.12, -out], [0, -out * 1.1], [-0.07, -out * 0.6], [-0.15, -out * 0.5], [-0.2, 0]], 3);
  if (tall > 10.5) course(10.4, FACE, 0.2);
  if (tall > 12.9) course(12.8, FACE, 0.2);
  // --- the little gallery
  const small = [-2.04, -0.68, 0.68, 2.04].map((c) => ({ c, half: 0.5, spring: 11.75, sill: 10.6 }));
  m.wall(-B, B, flat(10.4), capped(12.8), small.map((h) => ({ c: h.c, half: h.half, lo: flat(h.sill), hi: arched(h.c, h.half, h.spring) })), (s, y) => [FACE, y, s], [-1, 0, 0], 0);
  for (const h of small) {
    if (tall < 11) break;
    for (const r of runs(archPath(h.c, h.half, h.sill, h.spring, 5), ([z, y]) => !top || y < top(z))) m.sweep(lift(r), [[0.1, FACE], [0.08, FACE - 0.07], [0, FACE - 0.05], [0, FACE + 0.12], [-0.07, FACE + 0.14], [-0.07, FACE + 0.24], [0, FACE + 0.28], [0, FACE + 0.7]], 3);
    m.grid(1, 1, (u, v) => [FACE + 0.7, h.sill + v * 2, h.c + (u - 0.5) * 1.2, -1, 0, 0], 5);
    m.grid(1, 1, (u, v) => [FACE + v * 0.7, h.sill, h.c + (u - 0.5), 0, 1, 0], 3);
  }
  // --- the upper wall and its window
  const window_ = (w, face, depth, sideN) => {
    const spring = springOf(w);
    const k = depth;
    const stands = ([z, y]) => !top || w === LOW || y < top(z);
    const path = archPath(0, w.half, w.sill, spring, 10);
    path.splice(1, 0, ...[0.3, 0.6, 0.85].map((t) => [-w.half, lerp(w.sill, spring, t), -1, 0]));
    path.splice(-1, 0, ...[0.85, 0.6, 0.3].map((t) => [w.half, lerp(w.sill, spring, t), 1, 0]));
    for (const r of runs(path, stands)) m.sweep(lift(r), [[0.3, face], [0.28, face - 0.1], [0.16, face - 0.1], [0.12, face], ...roll(0.05, face + 0.1, 0.09, 330, 170, 4), [0, face + 0.3], [0, face + k]], 3);
    m.grid(4, 1, (u, v) => [face + v * k, w.sill - 0.35 * (1 - v), (u - 0.5) * 2 * w.half, -0.5, 1, 0], 3);
    if (top && w === HIGH && tall < w.top) return;
    // mullion and tracery
    const bar = [[0.06, 0.1], [0.05, -0.02], [0.025, -0.08], [-0.025, -0.08], [-0.05, -0.02], [-0.06, 0.1]];
    const at = (path) => path.map(([z, y, oz, oy]) => ({ p: [face + k, y, z], o: [0, oy, oz], b: [1, 0, 0] }));
    const lt = lights(w);
    m.sweep(at([[0, w.sill, 1, 0], [0, lt.spring, 1, 0]]), bar, 3);
    for (const s of [-1, 1]) m.sweep(at(archPath(s * lt.c, lt.half, lt.spring, lt.spring, 6)), bar, 3);
    m.sweep(at(circleArc(0, lt.eye, lt.eyeR, 0, Math.PI * 2, 18)), bar, 3);
  };
  const hole = (w) => ({ c: 0, half: w.half, lo: flat(w.sill - 0.35), hi: arched(0, w.half, springOf(w)) });
  m.wall(-B, B, flat(12.8), top ? (s) => Math.max(top(s), 12.8) : (s) => Math.max(VAULT.y + VAULT.h * arch(s / B), 12.8), [hole(HIGH)], (s, y) => [FACE, y, s], [-1, 0, 0], 0, 0.4);
  if (tall > HIGH.sill) window_(HIGH, FACE, 0.55);
  // --- shafts running up the wall to carry the vault
  const up = bundle(0.05, [[0.16, Math.PI, 0.13], [0.2, Math.PI * 0.62, 0.1], [0.2, Math.PI * 1.38, 0.1]]);
  m.post(FACE, -B, up, 20, [[SPRING, 0.1], [7.3, 0.1], [7.4, 0], [8.8, 0], [10.2, 0], [12.4, 0], [12.45, 0.05], [12.55, 0], [12.8, 0.12], [12.85, 0.17], [VAULT.y, 0.17]].filter(([y]) => !top || y < top(-B)), 1, Math.PI * 0.42, Math.PI * 1.58);
  // --- the vault: two pointed tunnels crossing, the higher of the two at every point
  const c1 = 1 + POINT;
  const web = (V, cx, a, sign, n) => {
    for (const sz of [-1, 1]) {
      for (const across of [0, 1]) {
        m.grid(n, Math.ceil(n * 0.6), (i, j) => {
          const u = Math.sin((i * Math.PI) / 2);
          const v = lerp(u, 1, j);
          const y = V.y + V.h * arch(u);
          const run = (V.h * (u + POINT)) / TIP;
          const drop = -Math.sqrt(Math.max(c1 * c1 - (u + POINT) ** 2, 0));
          return across ? [cx + sign * v * a, y, sz * u * B, 0, drop, (-sz * run) / B] : [cx + sign * u * a, y, sz * v * B, (-sign * run) / a, drop, 0];
        }, 2);
      }
    }
  };
  if (!top) web(VAULT, 0, FACE, 1, 12);
  web(AISLE, AISLE.x, AISLE.a, 1, 6);
  web(AISLE, AISLE.x, AISLE.a, -1, 6);
  // --- ribs
  const rib = (w, d) => [[0.05, -w], [-d * 0.45, -w], [-d * 0.55, -w * 0.55], [-d * 0.85, -w * 0.45], [-d, 0], [-d * 0.85, w * 0.45], [-d * 0.55, w * 0.55], [-d * 0.45, w], [0.05, w]];
  const over_ = (V, cx, a, from, to, w, d, n, reach = 1) => {
    const at = (t) => {
      const x = lerp(from[0], to[0], t), z = lerp(from[1], to[1], t);
      const u = Math.min(Math.abs(x - cx) / a, Math.abs(z) / B < 0.999 && from[1] !== to[1] ? Math.abs(z) / B : 9, 1);
      return [x, V.y + V.h * arch(u), z];
    };
    const dx = to[0] - from[0], dz = to[1] - from[1];
    const l = Math.hypot(dx, dz);
    const side = [-dz / l, 0, dx / l];
    const path = [];
    for (let i = 0; i <= n; i++) {
      const t = reach * (1 - Math.cos((i / n) * Math.PI * 0.5)); // close together where the arch starts steeply
      const p = at(t), q0 = at(Math.max(t - 0.004, 0)), q1 = at(Math.min(t + 0.004, 1));
      const g = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]];
      const o = [g[1] * side[2] - g[2] * side[1], g[2] * side[0] - g[0] * side[2], g[0] * side[1] - g[1] * side[0]];
      const k = (Math.hypot(...o) || 1) * (o[1] < 0 ? -1 : 1);
      path.push({ p, o: o.map((q) => q / k), b: side });
    }
    m.sweep(path, rib(w, d), 3);
  };
  if (span) over_(VAULT, 0, FACE, [FACE, -B], [0, -B], 0.2, 0.42, 14, span);
  if (!top) {
  for (const s of [-1, 1]) over_(VAULT, 0, FACE, [FACE, s * B], [0, 0], 0.13, 0.3, 14);
  m.sweep([-B, 0, B].map((z) => ({ p: [0, VAULT.y + VAULT.h, z], o: [0, 1, 0], b: [1, 0, 0] })), [[-0.24, 0], [-0.2, 0.06], [-0.1, 0.12], [0.05, 0.12]], 3);
  m.grid(8, 4, (u, v) => {
    const a = u * Math.PI * 2, e = (v * Math.PI) / 2;
    return [Math.cos(a) * Math.cos(e) * 0.42, VAULT.y + VAULT.h - 0.22 - Math.sin(e) * 0.22, Math.sin(a) * Math.cos(e) * 0.42, Math.cos(a) * Math.cos(e), -Math.sin(e), Math.sin(a) * Math.cos(e)];
  }, 3);
  }
  over_(AISLE, AISLE.x, AISLE.a, [BACK, -B], [AISLE.x, -B], 0.16, 0.3, 6);
  over_(AISLE, AISLE.x, AISLE.a, [OUTER, -B], [AISLE.x, -B], 0.16, 0.3, 6);
  // --- the outer wall of the aisle
  m.wall(-B, B, flat(0), (s) => AISLE.y + AISLE.h * arch(s / B) + 0.1, [hole(LOW)], (s, y) => [OUTER, y, s], [-1, 0, 0], 0);
  window_(LOW, OUTER, 0.5);
  // plain dark sheets behind the walls and over the aisle, so that no gap between stones shows daylight
  m.grid(1, 1, (u, v) => [OUTER + 0.9, v * 10.6, lerp(-B, B, u), -1, 0, 0], 5);
  m.grid(1, 1, (u, v) => [lerp(BACK - 0.6, OUTER + 0.9, u), 10.6, lerp(-B, B, v), 0, -1, 0], 5);
  if (tall > HIGH.top) m.grid(1, 1, (u, v) => [FACE + 1, lerp(10.4, top ? 19.4 : 21.4, v), lerp(-B, B, u), -1, 0, 0], 5);
  course(2.2, OUTER, 0.16);
  m.post(OUTER, -B, bundle(0.1, [[0.2, Math.PI, 0.2], [0.24, Math.PI * 0.62, 0.13], [0.24, Math.PI * 1.38, 0.13]]), 18, [[0, 0.2], [0.5, 0.2], [0.6, 0], [6.5, 0], [6.9, 0.2], [SPRING, 0.2]], 1, Math.PI * 0.4, Math.PI * 1.6);
  return m;
}

// The two lights and the eye inside a side window: the same figures draw the bars and paint the glass.
function lights(w) {
  const half = w.half / 2;
  const spring = springOf(w) - w.half * 0.12;
  const eyeR = w.half * 0.42;
  return { c: half, half, spring, eyeR, eye: w.top - w.half * 0.42 - eyeR * 1.05 };
}

// The end wall: five lancets, the great round opening, and its stone tracery.
function endWall(D, ruin) {
  const m = mesher();
  const flat = (v) => () => v;
  const lancets = [-2, -1, 0, 1, 2].map((i) => i * LANCET.step);
  const spring = springOf(LANCET);
  const holes = lancets.map((c) => ({ c, half: LANCET.half, lo: flat(LANCET.sill - 0.3), hi: arched(c, LANCET.half, spring) }));
  const round = (s) => (x) => ROSE.y + s * Math.sqrt(Math.max(ROSE.r * ROSE.r - x * x, 0));
  holes.push({ c: 0, half: ROSE.r, lo: round(-1), hi: round(1) });
  m.wall(-FACE, FACE, flat(0), ruin ? (x) => Math.floor((20.7 + 2.6 * (1 - Math.abs(x) / FACE) + 0.35 * Math.sin(x * 3.1)) / 0.46) * 0.46 : (x) => VAULT.y + VAULT.h * arch(x / FACE), holes, (s, y) => [s, y, 0], [0, 0, 1], 0, 0.45);
  for (const s of [-1, 1]) m.wall(BACK, OUTER, flat(0), flat(10.5), [], (x, y) => [s * x, y, 0], [0, 0, 1], 0, 0.7);
  const lift = (path, z) => path.map(([x, y, ox, oy]) => ({ p: [x, y, z], o: [ox, oy, 0], b: [0, 0, -1] }));
  const jamb = [[0.26, 0], [0.24, -0.12], [0.14, -0.12], [0.1, 0], [0.03, 0], [0, 0.08], [0, 0.4]];
  for (const c of lancets) {
    m.sweep(lift(archPath(c, LANCET.half, LANCET.sill, spring, 8), 0), jamb, 3);
    m.grid(4, 1, (u, v) => [c + (u - 0.5) * 2 * LANCET.half, LANCET.sill - 0.3 * (1 - v), -v * 0.4, 0, 1, 0.5], 3);
  }
  // rings of moulding stepping in to the rose
  m.sweep(lift(circleArc(0, ROSE.y, ROSE.r, 0, Math.PI * 2, 96), 0), [[0.52, 0], [0.5, -0.14], [0.4, -0.2], [0.3, -0.14], [0.27, 0], [0.2, 0.02], [0.16, -0.08], [0.08, -0.08], [0.04, 0.03], [0, 0.06], [0, 0.4]], 3);
  // string course under the rose, and one at the sills
  for (const y of [7.95, 2.35]) m.sweep([-FACE, FACE].map((x) => ({ p: [x, y, 0], o: [0, 1, 0], b: [0, 0, -1] })), [[0.16, 0], [0.12, -0.18], [0, -0.2], [-0.07, -0.1], [-0.18, 0]], 3);
  // --- tracery
  const zed = -0.36;
  const bar = (w, d) => [[w, 0.06], [w * 0.85, -d * 0.5], [w * 0.35, -d], [-w * 0.35, -d], [-w * 0.85, -d * 0.5], [-w, 0.06]];
  const turn = (r) => D.swirl * clamp(r, D.hub, D.ring);
  // points given as [radius, angle from the top], in rose units
  const curve = (pts, closed) => pts.map((_, i) => {
    const at = (k) => {
      const [r, a] = pts[closed ? (k + pts.length) % pts.length : clamp(k, 0, pts.length - 1)];
      const t = a + turn(r);
      return [Math.sin(t) * r * ROSE.r, Math.cos(t) * r * ROSE.r];
    };
    const [x, y] = at(i), p = at(i - 1), q = at(i + 1);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [x, ROSE.y + y, (q[1] - p[1]) / l, -(q[0] - p[0]) / l];
  });
  const loop = (pts) => { const c = curve(pts, true); return [...c, c[0]]; };
  const ring = (r, n) => Array.from({ length: n }, (_, i) => [r, (i / n) * Math.PI * 2]);
  m.sweep(lift(loop(ring(D.hub, 36)), zed), bar(0.09, 0.2), 3);
  m.sweep(lift(loop(ring(D.ring, 96)), zed), bar(0.1, 0.22), 3);
  m.sweep(lift(loop(ring(D.rim, 96)), zed), bar(0.08, 0.2), 3);
  const S = (Math.PI * 2) / D.n;
  for (let i = 0; i < D.n; i++) {
    for (const s of [-1, 1]) {
      const side = Array.from({ length: 13 }, (_, j) => {
        const t = j / 12;
        const r = lerp(D.hub + 0.02, D.ring, t);
        return [r, i * S + (s * petalWidth(D, t)) / r];
      });
      m.sweep(lift(curve(side, false), zed), bar(0.075, 0.2), 3);
    }
    const c = D.mid;
    const a0 = i * S + turn(9);
    const eye = circleArc(0, 0, D.round * ROSE.r, 0, Math.PI * 2, 20).map(([x, y, ox, oy]) => {
      const cx = Math.sin(a0) * c * ROSE.r, cy = Math.cos(a0) * c * ROSE.r;
      return [cx + x, ROSE.y + cy + y, ox, oy];
    });
    m.sweep(lift(eye, zed), bar(0.075, 0.2), 3);
  }
  return m;
}

// Half the width of a petal of the rose, t from its foot to its shoulder.
const petalWidth = (D, t) => D.petal * Math.pow(Math.sin(Math.PI * clamp(t, 0.0001, 0.9999) ** 1.25), 0.75);

// A wrought-iron stand with a ring of candles. The flames are drawn apart, as points.
function candleStand(m, [x, , z], flames, rng) {
  const round = (r) => (a) => [Math.cos(a) * r, Math.sin(a) * r, Math.cos(a), Math.sin(a)];
  m.post(x, z, round(0.02), 8, [[0, 0.3], [0.05, 0.3], [0.09, 0.1], [0.3, 0.02], [0.36, 0.05], [0.42, 0.01], [1.0, 0.005], [1.05, 0.04], [1.1, 0.005], [1.72, 0.005], [1.78, 0.09], [1.84, 0.01], [1.95, 0]], 6);
  const candle = (cx, cz, y, h) => {
    m.post(cx, cz, round(0.03), 7, [[y - 0.05, 0.0], [y - 0.02, 0.05], [y, 0.055], [y, 0.0]], 6);
    m.post(cx, cz, round(0.024), 7, [[y, 0], [y + h, 0.001], [y + h + 0.004, -0.02]], 7);
    flames.push([cx, y + h + 0.045, cz, rng.next()]);
  };
  const ring = (r, y, n, a0) => {
    m.sweep(circleArc(x, z, r, 0, Math.PI * 2, 22).map(([px, pz, ox, oz]) => ({ p: [px, y, pz], o: [0, 1, 0], b: [ox, 0, oz] })), [[0.03, 0.012], [0.03, -0.012], [-0.02, -0.012], [-0.02, 0.012], [0.03, 0.012]], 6);
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2;
      const [cx, cz] = [x + Math.cos(a) * r, z + Math.sin(a) * r];
      candle(cx, cz, y + 0.06, rng.range(0.14, 0.3));
      if (i % 2 === 0) m.sweep([[x, z], [cx, cz]].map(([px, pz]) => ({ p: [px, y, pz], o: [0, 1, 0], b: [-Math.sin(a), 0, Math.cos(a)] })), [[0.02, 0.01], [0.02, -0.01], [-0.015, -0.01], [-0.015, 0.01], [0.02, 0.01]], 6);
    }
  };
  ring(0.42, 1.55, 8, rng.next());
  ring(0.22, 1.85, 5, rng.next());
  candle(x, z, 2.0, 0.24);
}

// Blocks that have come down from the walls.
function rubble(m, rng) {
  const e = new THREE.Euler();
  const R = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const block = (x, y, z, w, h, d, turn, tilt, roll) => {
    R.makeRotationFromEuler(e.set(tilt, turn, roll));
    for (let axis = 0; axis < 3; axis++) {
      for (const s of [-1, 1]) {
        m.grid(2, 2, (a, b) => {
          const q = [0, 0, 0];
          q[axis] = s;
          q[(axis + 1) % 3] = a * 2 - 1;
          q[(axis + 2) % 3] = b * 2 - 1;
          // corners knocked off
          const k = 1 - 0.1 * (Math.abs(q[0] * q[1] * q[2]) + 0.4 * (Math.abs(q[0] * q[1]) + Math.abs(q[1] * q[2]) + Math.abs(q[0] * q[2])));
          v.set((q[0] * w * k) / 2, (q[1] * h * k) / 2, (q[2] * d * k) / 2).applyMatrix4(R);
          n.set(q[0] * (axis === 0 ? 1 : 0.35), q[1] * (axis === 1 ? 1 : 0.35), q[2] * (axis === 2 ? 1 : 0.35)).applyMatrix4(R);
          return [x + v.x, y + v.y, z + v.z, n.x, n.y, n.z];
        }, 0);
      }
    }
  };
  for (const [cx, cz, k] of [[-5.2, 19.5, 9], [5.4, 24.5, 6], [-5.6, 9.5, 5], [4.9, 11.5, 5], [-6.2, 26.5, 5]]) {
    for (let i = 0; i < k; i++) {
      const h = rng.range(0.28, 0.5);
      const far = Math.sqrt(rng.next()) * 1.5;
      const a = rng.range(0, 6.28);
      block(cx + Math.cos(a) * far, h * (i < 2 ? 1.15 : 0.4), cz + Math.sin(a) * far * 1.3, rng.range(0.5, 1.05), h, rng.range(0.4, 0.7), rng.range(0, 3), rng.range(-0.25, 0.25), rng.range(-0.3, 0.3));
    }
  }
}

// How open the space above a surface is, from a simplified plan of the bay (all lengths in metres).
function occlusion(x, y, z, end, roof) {
  const ax = Math.abs(x);
  const zz = z - Math.round(z / BAY) * BAY; // distance from the nearest line of piers
  const zm = z - (Math.floor(z / BAY) + 0.5) * BAY;
  let d = Math.min(y, OUTER - ax);
  const pier = Math.hypot(ax - PIER, zz) - 0.82;
  d = Math.min(d, y < SPRING ? pier : 9);
  const half = B - 0.95;
  const hole = y < SPRING ? Math.abs(zm) - half : Math.hypot(Math.abs(zm) + POINT * half, y - SPRING) - half * (1 + POINT);
  d = Math.min(d, Math.max(Math.abs(ax - PIER) - 0.55, -hole));
  if (ax < PIER) d = roof ? Math.min(d, (naveCeil(Math.min(ax, FACE), zm) - y) * 0.6) : d;
  else d = Math.min(d, (AISLE.y + AISLE.h * Math.max(arch((ax - AISLE.x) / AISLE.a), arch(zm / B)) - y) * 0.6);
  return end ? Math.min(d, z) : d;
}
function bakeOcclusion(m, zc, end, roof = true) {
  const { pos, nor, inf } = m;
  for (let i = 0; i < pos.length / 3; i++) {
    const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2] + zc];
    const [a, b, c] = [nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]];
    let open = 0;
    let sum = 0;
    for (const h of [0.25, 0.6, 1.3, 2.6]) {
      const w = 1 / (0.6 + h);
      open += w * clamp((occlusion(x + a * h, y + b * h, z + c * h, end, roof) + 0.06) / h, 0, 1);
      sum += w;
    }
    inf[i * 2 + 1] = inf[i * 2] === 5 ? 0.04 : 0.1 + 0.9 * (open / sum) ** 1.2;
  }
}

// Light that has been round the room changes slowly from place to place, so it is worked out per corner:
// daylight through all the glass, the glowing floor, and (kept apart, since they flicker) the candles.
function bakeLight(pos, nor, inf, L) {
  const out = new Float32Array((pos.length / 3) * 4);
  const facing = (i, dx, dy, dz, d2, wrap) => {
    const c = (nor[i] * dx + nor[i + 1] * dy + nor[i + 2] * dz) / Math.sqrt(Math.max(d2, 1e-3));
    return Math.max(c * (1 - wrap) + wrap, 0);
  };
  for (let v = 0; v < pos.length / 3; v++) {
    const i = v * 3;
    const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
    const ny = nor[i + 1];
    const ao = inf[v * 2 + 1];
    const inNave = clamp((OUTER - Math.abs(x)) / (OUTER - PIER), 0.3, 1);
    let sky;
    if (L.ruin) sky = (0.36 + 0.64 * (0.5 + 0.5 * ny)) * (0.35 + 0.65 * inNave) * lerp(0.62, 1.15, clamp(y / 18, 0, 1));
    else sky = (0.66 + 0.34 * ny) * lerp(1, 0.42, clamp((y - 9) / 13, 0, 1));
    let [dx, dy, dz] = [-x, ROSE.y - 1 - y, -z];
    let d2 = dx * dx + dy * dy + dz * dz;
    const rose = (facing(i, dx, dy, dz, d2, 0.4) * 60) / (90 + d2);
    const across = 0.012 * Math.max(-nor[i] * 0.7 + 0.3, 0) * clamp((x + 9) / 13, 0, 1);
    [dx, dy, dz] = [2.4 - x, -y, (17 - z) * 0.6];
    d2 = dx * dx + dy * dy + dz * dz;
    const pool = (facing(i, dx, dy, dz, d2, 0.35) * 42) / (30 + d2);
    // daylight from the front of the church, somewhere behind you: it models the nearest piers
    [dx, dy, dz] = [-3.5 - x, 11 - y, 40 - z];
    d2 = dx * dx + dy * dy + dz * dz;
    const west = L.ruin ? 0 : (facing(i, dx, dy, dz, d2, 0.08) * 230) / (130 + d2);
    for (let c = 0; c < 3; c++) out[v * 4 + c] = (L.ambient[c] * (sky + west) + L.glow[c] * rose + L.side[c] * across + L.bounce[c] * pool) * ao;
    let fire = 0;
    for (const [cx, cy, cz] of L.candles) {
      [dx, dy, dz] = [cx - x, cy - y, cz - z];
      d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 400) fire += facing(i, dx, dy, dz, d2, 0.3) / (1.2 + d2);
    }
    out[v * 4 + 3] = fire * (0.4 + 0.6 * ao);
  }
  return out;
}

function toGeometry(pos, nor, inf, idx, L) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(new Float32Array(inf), 2));
  g.setAttribute('aLight', new THREE.BufferAttribute(bakeLight(pos, nor, inf, L), 4));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  return g;
}

// Repeat the half bays down both sides of the nave, nearest first so they hide the ones behind.
// plan: for each bay, the kind of half bay on the sunny side and on the other.
function nave(D, kinds, plan, L, extra) {
  const built = {};
  const half = (k) => {
    if (!built[k]) bakeOcclusion((built[k] = halfBay(kinds[k])), B, false, !kinds[k].top);
    return built[k];
  };
  const e = endWall(D, L.ruin);
  extra(e);
  bakeOcclusion(e, 0, true, !L.ruin);
  const list = [];
  for (let bay = BAYS - 1; bay >= 0; bay--) for (const s of [1, -1]) list.push([half(plan[bay][s < 0 ? 0 : 1]), s, bay]);
  const pos = new Float32Array(list.reduce((n, [h]) => n + h.pos.length, e.pos.length));
  const nor = new Float32Array(pos.length);
  const inf = new Float32Array((pos.length / 3) * 2);
  const idx = new Uint32Array(list.reduce((n, [h]) => n + h.idx.length, e.idx.length));
  let v = 0;
  let k = 0;
  for (const [h, s, bay] of list) {
    for (let i = 0; i < h.idx.length; i += 3) {
      idx[k] = h.idx[i] + v;
      idx[k + 1] = h.idx[i + (s > 0 ? 1 : 2)] + v;
      idx[k + 2] = h.idx[i + (s > 0 ? 2 : 1)] + v;
      k += 3;
    }
    pos.set(h.pos, v * 3);
    nor.set(h.nor, v * 3);
    inf.set(h.inf, v * 2);
    const nv = h.pos.length / 3;
    for (let o = v * 3; o < (v + nv) * 3; o += 3) {
      pos[o] *= s;
      pos[o + 2] += (bay + 0.5) * BAY;
      nor[o] *= s;
    }
    v += nv;
  }
  for (const i of e.idx) idx[k++] = i + v;
  pos.set(e.pos, v * 3);
  nor.set(e.nor, v * 3);
  inf.set(e.inf, v * 2);
  return toGeometry(pos, nor, inf, idx, L);
}

// ------------------------------------------------------------------------------------------- glass

// Shared by both painters: coloured regions with lead between them, then broken into small panes.
const PANES_GLSL = NOISE_GLSL + /* glsl */ `
varying vec2 vUv;
uniform vec3 uG[9];    // field, petal, heart, edge, round, flower, band, outer, leaf
uniform vec3 uPale[4];
uniform float uSeed;
vec3 gC;               // the glass so far
float gL;              // distance to the nearest lead, in metres
void region(float d, vec3 c) {
  if (d < 0.0) { gC = c; gL = -d; } else gL = min(gL, d);
}
// irregular panes: x distance to the nearest seam, yz random numbers of this pane
vec3 panes(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  float a = 9.0;
  float b = 9.0;
  vec2 id = i;
  vec2 na = vec2(0.0);
  vec2 nb = vec2(1.0, 0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = g + 0.15 + 0.7 * vec2(dsHash12(i + g + uSeed), dsHash12(i + g + uSeed + 57.3)) - f;
    float d = dot(o, o);
    if (d < a) { b = a; nb = na; a = d; na = o; id = i + g; } else if (d < b) { b = d; nb = o; }
  }
  vec2 e = nb - na;
  return vec3(dot((na + nb) * 0.5, e) / max(length(e), 1e-3), dsHash12(id + 3.1), dsHash12(id + 11.7));
}
vec4 leaded(vec2 p, float size, float lead) {
  vec3 v = panes(p / size + 0.12 * vec2(dsNoise(p * 3.0), dsNoise(p * 3.0 + 9.0)));
  float seam = v.x * size;
  float line = min(gL, seam + 0.004);
  float open = smoothstep(lead * 0.5, lead * 0.5 + 0.02, gL) * smoothstep(lead * 0.3, lead * 0.3 + 0.016, seam);
  // no two panes were poured alike
  vec3 c = pow(max(gC, vec3(1e-4)), vec3(0.8 + 0.5 * v.y)) * (0.62 + 0.62 * v.z);
  c = mix(c, c.brg * 0.5 + c * 0.5, step(0.86, v.y) * 0.45);
  // streaks and seeds in the glass, and grime gathered along the lead
  float streak = dsNoise(p * vec2(9.0, 2.4) + v.yz * 40.0) * 0.6 + dsNoise(p * 26.0) * 0.4;
  c *= 0.78 + 0.42 * streak;
  c *= 0.62 + 0.38 * smoothstep(0.0, 0.09, line);
  return vec4(clamp(c * open, 0.0, 1.0), open * (0.3 + 0.7 * streak));
}
float lancetShape(vec2 q, float half_, float spring) {
  float R = half_ * ${(1 + POINT).toFixed(3)};
  return q.y > spring ? length(vec2(abs(q.x) + half_ * ${POINT.toFixed(3)}, q.y - spring)) - R : abs(q.x) - half_;
}
`;

const QUAD_VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const f = (x) => Number(x).toFixed(5);

const ROSE_FS = (D) => PANES_GLSL + /* glsl */ `
const float N = ${f(D.n)};
const float S = ${f((Math.PI * 2) / D.n)};
float petalWidth(float t) { return ${f(D.petal)} * pow(max(sin(3.14159 * pow(clamp(t, 0.0001, 0.9999), 1.25)), 1e-4), 0.75); }
vec4 rose(vec2 p) {
  const float R = ${f(ROSE.r)};
  float r = max(length(p), 1e-3);
  float q = r / R;
  float a = atan(p.x, p.y) - ${f(D.swirl)} * clamp(q, ${f(D.hub)}, ${f(D.ring)});
  float sec = floor(a / S + 0.5);
  float fa = a - sec * S;                       // angle from the middle of this petal
  float ga = a - (floor(a / S) + 0.5) * S;      // angle from the middle of the gap beside it
  float odd = mod(sec + 100.0, 2.0);
  vec2 e = r * vec2(sin(fa), cos(fa));          // x across the petal, y outwards, metres
  vec2 g = r * vec2(sin(ga), cos(ga));
  gC = uG[0]; gL = 9.0;
  if (q < ${f(D.ring)}) {
    // the wheel of petals
    float t = (q - ${f(D.hub + 0.02)}) / ${f(D.ring - D.hub - 0.02)};
    float w = petalWidth(t);
    float d = (abs(fa) * q - w) * R;
    if (t > 0.0) {
      // the field between them: a drop of gold hanging in blue
      region(length((g - vec2(0.0, ${f(D.ring - 0.075)} * R)) * vec2(1.0, 0.8)) - 0.21, uG[2]);
      region(length((g - vec2(0.0, ${f(D.ring - 0.075)} * R)) * vec2(1.0, 0.8)) - 0.1, uG[5]);
      if (d < 0.0) { gC = mix(uG[1], uG[6], odd * ${f(D.alternate)}); gL = -d; } else gL = min(gL, d);
      // border, then an inner petal and a stem with leaves
      if (d < -0.09) region(d + 0.09 < -0.075 ? 1.0 : -0.04, uG[3]);
      float inner = d + 0.24;
      region(inner, mix(uG[1], uG[7], 0.25 + 0.5 * odd));
      vec2 h = vec2(abs(e.x), e.y - 0.42 * R);
      region(length(h * vec2(1.0, 0.5)) - 0.23, uG[2]);
      region(length(h * vec2(1.0, 0.5)) - 0.12, uG[1]);
      vec2 l = vec2(abs(e.x) - 0.12, e.y - 0.3 * R);
      region(max(length(l + vec2(0.14, 0.0)), length(l - vec2(0.14, 0.0))) - 0.22, uG[8]);
    }
    // the heart
    float hr = ${f(D.hub)} * R;
    if (r < hr) {
      float k = S * 2.0;
      float ha = atan(p.x, p.y);
      ha -= floor(ha / k + 0.5) * k;
      vec2 s = r * vec2(sin(ha), cos(ha));
      gC = uG[4]; gL = hr - r;
      region(length((s - vec2(0.0, hr * 0.62)) * vec2(1.5, 1.0)) - hr * 0.3, uG[3]);
      region(r - hr * 0.34, uG[1]);
      region(r - hr * 0.17, uG[2]);
    }
  } else {
    // roundels, each with a six-leaved flower
    gC = uG[7];
    float band = q - ${f(D.ring)};
    if (band < 0.03) {
      float b = (a / S) * 4.0;
      float bf = abs(fract(b) - 0.5) * S * 0.25 * r;
      gC = mix(uG[3], uG[6], step(0.5, fract(b * 0.5)));
      gL = min(S * 0.125 * r - bf, min(band, 0.03 - band) * R + 0.02);
    }
    vec2 c = e - vec2(0.0, ${f(D.mid)} * R);
    float cr = max(length(c), 1e-3);
    float d = cr - ${f(D.round)} * R;
    region(d, uG[6]);
    region(d + 0.13, uG[4]);
    float ca = atan(c.x, c.y);
    float k = 1.0471976;
    ca -= floor(ca / k + 0.5) * k;
    vec2 s = cr * vec2(sin(ca), cos(ca));
    region(length((s - vec2(0.0, ${f(D.round * ROSE.r * 0.46)})) * vec2(1.7, 1.0)) - ${f(D.round * ROSE.r * 0.27)}, odd > 0.5 ? uG[5] : uG[3]);
    region(cr - ${f(D.round * ROSE.r * 0.2)}, uG[2]);
    if (d > 0.0) {
      // spandrels between the roundels
      vec2 t = g - vec2(0.0, ${f(D.mid + 0.06)} * R);
      region(length(t * vec2(1.0, 0.8)) - 0.2, uG[5]);
      region(length((g - vec2(0.0, ${f(D.mid - 0.075)} * R)) * vec2(1.0, 0.7)) - 0.14, uG[8]);
    }
    if (q > ${f(D.rim)}) {
      // a border of small lights
      float n = N * 3.0;
      float b = a * n / 6.2831853;
      float bf = (fract(b) - 0.5) * 6.2831853 / n * r;
      gC = uG[0]; gL = r * 3.14159 / n - abs(bf);
      region(length(vec2(bf, r - ${f((D.rim + 1) / 2)} * R)) - ${f((1 - D.rim) * 0.36 * ROSE.r)}, mod(floor(b) + 300.0, 3.0) < 1.0 ? uG[5] : uG[3]);
    }
  }
  vec4 o = leaded(p, 0.33, 0.045);
  // stone bars, a little inside the ones built in front so no light leaks round them
  float t = clamp((q - ${f(D.hub + 0.02)}) / ${f(D.ring - D.hub - 0.02)}, 0.0, 1.0);
  float bar = min(abs(q - ${f(D.hub)}) * R - 0.05, min(abs(q - ${f(D.ring)}) * R - 0.06, abs(q - ${f(D.rim)}) * R - 0.04));
  if (q > ${f(D.hub)} && q < ${f(D.ring)}) bar = min(bar, abs(abs(fa) * q - petalWidth(t)) * R - 0.04);
  if (q > ${f(D.ring)}) bar = min(bar, abs(length(e - vec2(0.0, ${f(D.mid)} * R)) - ${f(D.round)} * R) - 0.04);
  o *= smoothstep(0.0, 0.02, bar) * (1.0 - smoothstep(R - 0.03, R, r));
  return o;
}
// The lancets below: a vine climbing through a chain of medallions.
vec4 lancet(vec2 p, float id) {
  const float H = ${f(LANCET.half)};
  float edge = -lancetShape(p, H, ${f(springOf(LANCET) - LANCET.sill)});
  edge = min(edge, p.y);
  if (edge < 0.0) return vec4(0.0);
  gC = mod(id, 2.0) < 1.0 ? uG[0] : uG[1]; gL = edge;
  float k = 1.18;
  float y = p.y - 0.62;
  float row = floor(y / k + 0.5);
  vec2 q = vec2(p.x, y - row * k);
  float odd = mod(row + id + 40.0, 2.0);
  vec2 m = vec2(abs(q.x), q.y);
  float al = max(length(q + vec2(0.0, 0.34)), length(q - vec2(0.0, 0.34))) - 0.72; // almond lying across
  region(al, uG[6]);
  region(al + 0.09, odd > 0.5 ? uG[4] : uG[7]);
  float cr = max(length(q), 1e-3);
  float ca = atan(q.x, q.y);
  ca -= floor(ca / 1.2566 + 0.5) * 1.2566;
  vec2 s = cr * vec2(sin(ca), cos(ca));
  region(length((s - vec2(0.0, 0.17)) * vec2(1.4, 1.0)) - 0.11, odd > 0.5 ? uG[1] : uG[3]);
  region(cr - 0.075, uG[2]);
  vec2 l = vec2(abs(p.x) - 0.42, abs(q.y) - k * 0.5 + 0.02);
  region(max(length(l + vec2(0.12, 0.1)), length(l - vec2(0.12, 0.1))) - 0.22, uG[8]);
  if (edge < 0.13) { gC = mod(floor(p.y / 0.3) + id, 2.0) < 1.0 ? uG[3] : uG[6]; gL = min(edge, min(0.13 - edge, abs(fract(p.y / 0.3 + 0.0) - 0.5) < 0.5 ? (0.5 - abs(fract(p.y / 0.3) - 0.5)) * 0.3 : 9.0)); }
  return leaded(p + id * 7.0, 0.27, 0.035);
}
void main() {
  vec2 w = vec2(${f(END.x0)}, ${f(END.y0)}) + vUv * vec2(${f(END.w)}, ${f(END.h)});
  vec4 o = vec4(0.0);
  vec2 p = w - vec2(0.0, ${f(ROSE.y)});
  if (dot(p, p) < ${f(ROSE.r ** 2)}) o = rose(p);
  else {
    float i = floor(w.x / ${f(LANCET.step)} + 0.5);
    if (abs(i) < 2.5) o = lancet(vec2(w.x - i * ${f(LANCET.step)}, w.y - ${f(LANCET.sill)}), i + 10.0);
  }
  gl_FragColor = o;
}`;

// The side windows are paler, so that the rose stays the richest thing in the room: a lattice of
// honey-coloured quarries with a few jewels.
const SIDE_FS = (w) => {
  const l = lights(w);
  return PANES_GLSL + /* glsl */ `
  void main() {
    vec2 p = vec2((vUv.x - 0.5) * ${f(2 * w.half)}, vUv.y * ${f(w.top - w.sill)});
    float outer = -lancetShape(p, ${f(w.half)}, ${f(springOf(w) - w.sill)});
    vec2 q = vec2(abs(p.x) - ${f(l.c)}, p.y);
    float light = -lancetShape(q, ${f(l.half)}, ${f(l.spring - w.sill)}) - 0.03;
    vec2 c = p - vec2(0.0, ${f(l.eye - w.sill)});
    float cr = max(length(c), 1e-3);
    float eye = ${f(l.eyeR - 0.04)} - cr;
    float side = p.x < 0.0 ? 0.0 : 1.0;
    float inside = max(light, eye);
    if (inside < 0.0 && light < 0.0) inside = p.y > ${f(l.spring - w.sill)} ? min(min(-light, -eye) - 0.05, outer) : -1.0;
    gL = 9.0;
    if (eye > 0.0) {
      gC = uPale[2]; gL = eye;
      float ca = atan(c.x, c.y);
      ca -= floor(ca / 1.2566 + 0.5) * 1.2566;
      region(length((cr * vec2(sin(ca), cos(ca)) - vec2(0.0, 0.3)) * vec2(1.3, 1.0)) - 0.2, uPale[3]);
      region(cr - 0.13, uPale[1]);
    } else {
      // diamonds
      vec2 d = vec2(q.x / 0.3 + p.y / 0.44, q.x / 0.3 - p.y / 0.44);
      vec2 di = floor(d);
      vec2 df = abs(fract(d) - 0.5);
      float h = dsHash12(di + uSeed + side * 9.0);
      gC = mix(uPale[0], uPale[1], h * h);
      if (h > 0.93) gC = uPale[2]; else if (h < 0.04) gC = uPale[3];
      gL = (0.5 - max(df.x, df.y)) * 0.28;
      float k = 1.45;
      float y = p.y - 0.8;
      vec2 m = vec2(q.x, y - floor(y / k + 0.5) * k);
      float md = abs(m.x) * 1.25 + abs(m.y) - 0.42;
      region(md, uPale[3]);
      region(md + 0.11, uPale[2]);
      region(md + 0.27, uPale[1]);
      if (light < 0.1) { gC = mix(uPale[2], uPale[1], step(0.5, fract(p.y / 0.5))); gL = min(light, 0.1 - light); }
    }
    vec4 o = leaded(p + side * 5.0, 0.42, 0.03);
    gl_FragColor = inside > 0.0 ? o * smoothstep(0.0, 0.03, inside) : vec4(0.0);
  }`;
};

function paint(renderer, w, h, fragmentShader, uniforms, anisotropy = 8) {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    colorSpace: THREE.SRGBColorSpace, // so the dark glass keeps its steps and the smaller copies average light, not code values
    anisotropy: Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy()),
  });
  const quad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VS, fragmentShader, depthTest: false, depthWrite: false, blending: THREE.NoBlending }));
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  quad.material.dispose();
  quad.dispose();
  return rt;
}

// ------------------------------------------------------------------------------------------- light

const TEXEL = LITE ? 72 : 104; // of the end wall's painting, per metre

const LIGHT_GLSL = NOISE_GLSL + /* glsl */ `
uniform float uTime;
uniform sampler2D uEnd;
uniform sampler2D uSideMap;
uniform float uFlip;        // -1 when the building is mirrored
uniform vec3 uToEnd;        // towards the sun, for the light through the end wall
uniform vec3 uToSide;       // and for the light through the side windows
uniform vec3 uSun;
uniform vec3 uSunSide;
uniform vec3 uAmbient;
uniform vec3 uBounce;
uniform vec3 uGlow;         // the rose as a big soft lamp
uniform vec4 uHaze;
uniform float uFire;        // candlelight, flickering
#ifdef RUIN
uniform float uTop[${BAYS}];        // how high the sunny wall still stands, bay by bay
#endif
uniform sampler2D uAir;     // the lit dust, worked out at low resolution
uniform vec2 uRes;

const float BAY = ${f(BAY)};

// 0 in the stone of the arcade, 1 through its arches; soft is the width of the shadow's edge
float arcade(float z, float y, float soft) {
  float h = ${f(B - 0.95)};
  float q = abs(z - (floor(z / BAY) + 0.5) * BAY);
  float d = y < ${f(SPRING)} ? q - h : length(vec2(q + h * ${f(POINT)}, y - ${f(SPRING)})) - h * ${f(1 + POINT)};
  return 1.0 - smoothstep(-soft, soft, d);
}

vec3 endGlass(vec2 q, float lod) {
  vec2 uv = (q - vec2(${f(END.x0)}, ${f(END.y0)})) / vec2(${f(END.w)}, ${f(END.h)});
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
  return textureLod(uEnd, uv, lod).rgb;
}

vec3 sideGlass(float z, float y, vec3 w, float lod) { // w: half width, sill, height
  float q = z - (floor(z / BAY) + 0.5) * BAY;
  vec2 uv = vec2(q / w.x * 0.5 + 0.5, (y - w.y) / w.z);
  if (z < 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
  vec2 k = smoothstep(vec2(0.0), vec2(0.03), uv) * (1.0 - smoothstep(vec2(0.97), vec2(1.0), uv));
  return textureLod(uSideMap, uv, lod).rgb * k.x * k.y;
}
const vec3 WHIGH = vec3(${f(HIGH.half)}, ${f(HIGH.sill)}, ${f(HIGH.top - HIGH.sill)});
const vec3 WLOW = vec3(${f(LOW.half)}, ${f(LOW.sill)}, ${f(LOW.top - LOW.sill)});

// Sunlight through the end wall at p: walk back towards the sun to the plane of the glass.
vec3 throughEnd(vec3 p, float blur) {
  float t = (p.z + 0.36) / -uToEnd.z;
  if (t < 0.0) return vec3(0.0);
  vec3 c = endGlass(p.xy + uToEnd.xy * t, log2(1.0 + (blur + t * 0.0032) * ${f(TEXEL)}));
  if (p.x > ${f(PIER)}) {
    float s = (p.x - ${f(PIER)}) / -uToEnd.x;
    c *= arcade(p.z + uToEnd.z * s, p.y + uToEnd.y * s, 0.04 + s * 0.02);
  }
  return c;
}

vec3 throughSide(vec3 p, float blur) {
  float x = p.x > ${f(-PIER)} ? ${f(-FACE - 0.55)} : ${f(-OUTER - 0.5)};
  float t = (p.x - x) / -uToSide.x;
  if (t < 0.0) return vec3(0.0);
  vec3 q = p + uToSide * t;
  float lod = log2(1.0 + (blur + t * 0.004) * 150.0);
  vec3 c = p.x > ${f(-PIER)} ? sideGlass(q.z, q.y, WHIGH, lod) : sideGlass(q.z, q.y, WLOW, lod);
  if (p.x > ${f(PIER)}) {
    float s = (p.x - ${f(PIER)}) / -uToSide.x;
    c *= arcade(p.z + uToSide.z * s, p.y + uToSide.y * s, 0.04 + s * 0.02);
  }
  return c;
}

vec3 direct(vec3 p, vec3 n, float blur) {
  vec3 l = vec3(0.0);
  float a = dot(n, uToEnd);
  if (a > 0.0) l += uSun * a * throughEnd(p, blur);
  a = dot(n, uToSide);
  if (a > 0.0) {
    l += uSunSide * a * throughSide(p, blur);
    #ifdef RUIN
    // plain sun, over the top of the broken wall
    if (p.x > ${f(-PIER)}) {
      float t = (p.x + ${f(PIER)}) / -uToSide.x;
      vec3 q = p + uToSide * t;
      float top = 21.0;
      if (q.z > 0.0) top = uTop[int(min(q.z / BAY, ${f(BAYS - 1)}))] + 0.7 * sin(q.z * 2.3) + 0.4 * sin(q.z * 5.1);
      else q = p + uToSide * (p.z / -uToSide.z);
      float open = smoothstep(top - 0.25, top + 0.25, q.y);
      if (p.x > ${f(PIER)}) open *= arcade(p.z, p.y, 0.3) * 0.5;
      l += uSunSide * a * open * 0.62;
    }
    #endif
  }
  return l;
}

`;

// What only pixels can do.
const ROOM_GLSL = LIGHT_GLSL + /* glsl */ `
// Haze with distance, then the shafts. Neighbouring samples of the small picture that lie at a very
// different depth belong to something else, so they count for less.
vec3 roomAir(vec3 col, vec3 p) {
  float dist = length(p - cameraPosition);
  col = mix(uHaze.rgb, col, exp(-dist * uHaze.w));
  vec2 px = 1.0 / vec2(textureSize(uAir, 0));
  vec2 uv = gl_FragCoord.xy / uRes;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 s = texture2D(uAir, uv + px * vec2(i < 2 ? -0.5 : 0.5, i == 0 || i == 2 ? -0.5 : 0.5));
    float w = 1.0 / (0.02 + abs(s.a * 100.0 - dist) / (1.0 + dist));
    sum += vec4(s.rgb, 1.0) * w;
  }
  return col + sum.rgb / sum.a;
}
`;

const STONE_VS = /* glsl */ `
attribute vec2 aInfo;
attribute vec4 aLight;
uniform float uFlip;
varying vec3 vP;     // in the building's own frame: the sun is always at -x
varying vec3 vN;
varying vec2 vI;
varying vec4 vL;
invariant gl_Position;  // drawn twice, and both must land on the same depth
void main() {
  vP = position;
  vN = normal;
  vI = aInfo;
  vL = aLight;
  gl_Position = projectionMatrix * viewMatrix * vec4(position * vec3(uFlip, 1.0, 1.0), 1.0);
}`;

// Stone: worn relief painted once into a tile. rg slope, b height, a stains.
const GRAIN_FS = NOISE_GLSL + /* glsl */ `
varying vec2 vUv;
float tile(vec2 p, float n) {
  vec2 i = floor(p);
  vec2 q = fract(p);
  q = q * q * (3.0 - 2.0 * q);
  vec2 a = mod(i, n);
  vec2 b = mod(i + 1.0, n);
  return mix(mix(dsHash12(a), dsHash12(vec2(b.x, a.y)), q.x), mix(dsHash12(vec2(a.x, b.y)), dsHash12(b), q.x), q.y);
}
float height(vec2 u) {
  float h = 0.0;
  float a = 0.5;
  float n = 6.0;
  for (int i = 0; i < 6; i++) { h += a * tile(u * n + float(i) * 0.0, n); a *= 0.56; n *= 2.0; }
  float pits = tile(u * 64.0, 64.0) * tile(u * 128.0, 128.0);
  return h - 0.5 * smoothstep(0.55, 0.8, pits);
}
void main() {
  float e = 1.0 / 512.0;
  float h = height(vUv);
  float stain = tile(vUv * 5.0, 5.0) * 0.6 + tile(vUv * 13.0, 13.0) * 0.4;
  // (the texture is sRGB on the way in and out, which only the first three notice, and both ways)
  gl_FragColor = vec4(0.5 + (h - height(fract(vUv + vec2(e, 0.0)))) * 3.0, 0.5 + (h - height(fract(vUv + vec2(0.0, e)))) * 3.0, h * 0.8, stain);
}`;

const STONE_FS = ROOM_GLSL + /* glsl */ `
uniform sampler2D uGrain;
uniform vec3 uStone;
varying vec3 vP;
varying vec3 vN;
varying vec2 vI;
varying vec4 vL;

void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  float kind = floor(vI.x + 0.5);
  // the two directions in the surface: u along the courses, v up
  vec3 an = abs(n);
  vec2 q = an.x > an.z ? vP.zy : vP.xy;
  vec3 px3 = dFdx(vP); // q jumps where the wall turns, so its own derivatives would pick the wrong detail there
  vec3 py3 = dFdy(vP);
  vec2 qx = an.x > an.z ? px3.zy : px3.xy;
  vec2 qy = an.x > an.z ? py3.zy : py3.xy;
  vec3 tu = an.x > an.z ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tv = vec3(0.0, 1.0, 0.0);
  if (kind > 1.5 && kind < 2.5) q = an.x > an.z ? vP.zx * vec2(1.0, 1.3) : vP.xz * vec2(1.0, 1.3);
  if (kind > 1.5 && kind < 2.5) { qx = px3.xz; qy = py3.xz; }

  // courses of blocks: joints fade before they get finer than a pixel
  vec2 cell = kind < 0.5 ? vec2(0.92, 0.46) : kind < 1.5 ? vec2(3.0, 0.62) : kind < 2.5 ? vec2(0.8, 0.26) : vec2(0.7, 0.7);
  vec2 b = q / cell;
  float row = floor(b.y);
  float shift = dsHash12(vec2(row, kind + 3.0));
  b.x += shift + 0.5 * mod(row, 2.0);
  vec2 id = vec2(floor(b.x), row);
  vec2 fb = (0.5 - abs(fract(b) - 0.5)) * cell;
  float px = max(max(abs(qx.x) + abs(qy.x), abs(qx.y) + abs(qy.y)), 1e-4);
  float joint = kind < 1.5 && kind > 0.5 ? fb.y : min(fb.x, fb.y);
  float wide = 0.011 + 0.004 * shift;
  float seam = (1.0 - smoothstep(wide, wide + 0.012 + px, joint)) * (1.0 - smoothstep(0.02, 0.09, px));
  if (kind > 2.5) seam = 0.0; else if (kind > 0.5) seam *= 0.32;
  vec2 h2 = vec2(dsHash12(id + kind * 17.0), dsHash12(id + 41.0));

  vec4 g1 = textureGrad(uGrain, q * 0.31 + h2 * 0.37 * step(kind, 0.5), qx * 0.31, qy * 0.31);
  vec4 g2 = textureLod(uGrain, q.yx * 1.13 + 0.3, log2(max(px * 578.0, 1.0)));
  vec2 slope = (g1.rg - 0.5) * 0.9 + (g2.rg - 0.5) * 0.7;
  // blocks bulge a little and lose their edges
  vec2 edge = smoothstep(vec2(0.05), vec2(0.0), fb) * sign(fract(b) - 0.5) * (1.0 - smoothstep(0.01, 0.05, px));
  if (kind < 0.5) slope += edge * 0.35 + (h2 - 0.5) * 0.05;
  vec3 nn = normalize(n + tu * slope.x * 0.55 + tv * slope.y * 0.55);

  float tone = 0.72 + 0.36 * h2.x * step(kind, 2.5) + 0.12 * step(2.5, kind);
  vec3 alb = uStone * tone * (0.72 + 0.62 * g1.b) * (0.82 + 0.3 * g2.b);
  // warm and cool blocks, damp stains, soot high up and wear at hand height
  alb *= mix(vec3(1.06, 1.0, 0.9), vec3(0.93, 1.0, 1.08), h2.y);
  float stain = textureLod(uGrain, q * vec2(0.07, 0.035) + 0.7, 1.0).a;
  alb *= mix(vec3(0.62, 0.6, 0.58), vec3(1.05), smoothstep(0.25, 0.62, stain));
  alb *= 1.0 - 0.45 * seam;
  float ao = 1.0;
  // carved leaves on the capitals
  if (kind > 0.5 && kind < 1.5 && vP.y > 6.12 && vP.y < 6.8 && abs(vP.x) < 9.0) {
    vec2 c = vec2(abs(vP.x) - ${f(PIER)}, vP.z - floor(vP.z / BAY + 0.5) * BAY);
    float tier = step(6.42, vP.y);
    float a = atan(c.y, c.x + 1e-4) * 2.546479 + 0.5 * tier;   // sixteen leaves to a tier
    float up = tier > 0.5 ? (vP.y - 6.42) / 0.38 : (vP.y - 6.12) / 0.3;
    float w = abs(fract(a) - 0.5) * 2.0;
    float edge_ = w - (1.0 - up * up * 0.75);
    ao *= mix(1.12 - 0.35 * smoothstep(0.12, 0.0, w), 0.3, smoothstep(-0.05, 0.12, edge_)) * (0.65 + 0.45 * up);
  }
  #ifdef RUIN
  // moss where rain lies, and creeping up from the ground
  float damp = smoothstep(0.5, 0.95, stain + 0.55 * smoothstep(0.35, 0.9, n.y) + 0.35 * exp(-vP.y * 0.9) + 0.25 * g1.b - 0.1);
  alb = mix(alb, vec3(0.10, 0.15, 0.035) * (0.5 + g2.b), damp * 0.85);
  #endif
  // the relief tips the soft light as well as the sun
  float relief = clamp(1.0 + slope.y * 1.5 + slope.x * 0.7, 0.3, 1.8) * ao * (1.0 - 0.35 * seam);
  if (kind > 5.5) {
    vec3 v = normalize(cameraPosition * vec3(uFlip, 1.0, 1.0) - vP);
    float rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
    vec3 c = kind < 6.5 ? vec3(0.012) * (1.0 + 30.0 * vL.rgb) + (vL.rgb * 0.25 + vec3(0.12, 0.05, 0.015) * uFire) * rim + vec3(0.02, 0.009, 0.003) * uFire
                        : vec3(0.9, 0.42, 0.14) * uFire * (0.12 + 0.7 * smoothstep(2.0, 2.3, vP.y)) + vL.rgb * 0.5;
    gl_FragColor = vec4(roomAir(c, vP), 1.0);
    return;
  }
  vec3 l = (vL.rgb + vec3(1.0, 0.5, 0.18) * vL.a * uFire) * relief + direct(vP, nn, 0.0) * mix(0.6, 1.0, ao);
  gl_FragColor = vec4(roomAir(alb * l, vP), 1.0);
}`;

const FLOOR_FS = ROOM_GLSL + /* glsl */ `
uniform sampler2D uGrain;
uniform vec3 uStone;
varying vec3 vP;
varying vec3 vN;
varying vec2 vI;
varying vec4 vL;

void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  vec3 v = cameraPosition * vec3(uFlip, 1.0, 1.0) - vP;
  float dist = max(length(v), 1e-3);
  v /= dist;
  float flat_ = step(0.5, n.y);
  vec2 q = flat_ > 0.5 ? vP.xz : vec2(vP.x, vP.y + 40.0);

  // flagstones in rows of different depth, each cut to its own length
  float rw = 1.25;
  float ry = q.y / rw;
  float row = floor(ry);
  float len = 1.0 + 1.1 * dsHash12(vec2(row, 7.0));
  float cx = q.x / len + dsHash12(vec2(row, 2.0));
  vec2 id = vec2(floor(cx), row);
  vec2 fb = (0.5 - abs(fract(vec2(cx, ry)) - 0.5)) * vec2(len, rw);
  vec2 h2 = vec2(dsHash12(id + 5.0), dsHash12(id + 23.0));
  if (h2.x > 0.72) { // some are split in two
    float s = fract(cx) - (0.35 + 0.3 * h2.y);
    fb.x = min(fb.x, abs(s) * len);
    h2 = fract(h2 * (s > 0.0 ? 7.31 : 3.77));
  }
  float pz = max(fwidth(q.y), 1e-4);
  float px = max(fwidth(q.x), 1e-4);
  vec4 g1 = textureGrad(uGrain, q * 0.23 + h2, dFdx(q) * 0.23, dFdy(q) * 0.23);
  vec4 g2 = texture2D(uGrain, q * 0.9);
  float wob = (g2.b - 0.4) * 0.016;
  float gap = max(1.0 - smoothstep(0.004, 0.014 + px, fb.x + wob), 1.0 - smoothstep(0.004, 0.014 + pz, fb.y + wob));
  gap *= 1.0 - smoothstep(0.05, 0.22, pz);
  float worn = smoothstep(0.34, 0.6, texture2D(uGrain, q * 0.045).a); // paths polished by feet
  worn = mix(worn, 1.0, 0.5 * exp(-vP.x * vP.x * 0.12));

  vec2 slope = ((g1.rg - 0.5) * 0.35 + (g2.rg - 0.5) * 0.3) * (1.0 - 0.6 * worn);
  // every stone has settled its own way, and dips towards its worn middle
  vec2 tip = (h2 - 0.5) * 0.028 + (fract(vec2(cx, ry)) - 0.5) * 0.02;
  vec3 nn = normalize(n + (vec3(slope.x, 0.0, slope.y) * 0.5 + vec3(tip.x, 0.0, tip.y)) * flat_);

  vec3 alb = uStone * mix(vec3(0.46, 0.44, 0.43), vec3(0.92, 0.9, 0.86), h2.x * 0.6 + g1.b * 0.5) * (0.85 + 0.25 * g2.b);
  alb *= mix(vec3(1.05, 1.0, 0.92), vec3(0.92, 1.0, 1.06), h2.y);
  alb *= 1.0 - 0.58 * gap;
  float polish = 1.0;
  #ifdef RUIN
  float turf = smoothstep(0.42, 0.62, texture2D(uGrain, q * 0.06 + 0.37).a * 0.75 + 0.3 * g1.b - 0.12 * worn);
  turf = max(turf, gap * 0.9);
  alb = mix(alb, mix(vec3(0.07, 0.12, 0.022), vec3(0.16, 0.2, 0.05), g2.b) * (0.6 + 0.8 * g1.b), turf);
  polish = 0.25 * (1.0 - turf);
  #endif
  float relief = clamp(1.0 + (slope.y + slope.x) * 0.8 + (h2.x - 0.5) * 0.12, 0.3, 1.7);
  vec3 col = alb * ((vL.rgb + vec3(1.0, 0.5, 0.18) * vL.a * uFire) * relief * (1.0 - 0.4 * gap) + direct(vP, nn, 0.0));

  // The polish: follow the mirrored line of sight to the windows. Roughness smears them along the way.
  if (flat_ > 0.5) {
    float rough = mix(0.16, 0.05, worn) + 0.05 * g2.b;
    vec3 nr = normalize(n + vec3(slope.x, 0.0, slope.y) * 0.05 + vec3(tip.x, 0.0, tip.y) * 0.8);
    vec3 r = reflect(-v, nr);
    r.y = max(r.y, 0.01);
    float fres = 0.045 + 0.955 * pow(1.0 - clamp(dot(v, nr), 0.0, 1.0), 5.0);
    fres *= mix(0.4, 0.95, worn) * (1.0 - gap) * polish;
    float t = (vP.z + 0.36) / max(-r.z, 0.05);
    vec3 e = vP + r * t;
    vec3 sum = vec3(0.0);
    float tw = 0.0;
    for (int i = -1; i <= 1; i++) {
      float k = float(i) * 0.8;
      vec2 at = e.xy + vec2(0.0, k * t * rough * 1.7);
      float w = exp(-k * k * 1.6);
      sum += endGlass(at, log2(1.0 + t * rough * 0.34 * ${f(TEXEL)})) * w * step(0.0, at.y);
      tw += w;
    }
    vec3 mirror = sum / tw * uGlow * 15.0;
    // rays that leave the nave before they reach the end meet the arcade instead
    float s = (${f(FACE)} - abs(vP.x)) / max(abs(r.x), 1e-3);
    float side = abs(vP.x) < ${f(FACE)} ? smoothstep(-2.0, 2.0, s * max(-r.z, 0.0) - vP.z) : 0.0;
    mirror = mix(uStone * uAmbient * 0.5, mirror + uStone * (uAmbient * 0.35 + uGlow * 0.05), side);
    col += mirror * fres * mix(vI.y, 1.0, 0.3);
  }
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

const GLASS_FS = ROOM_GLSL + /* glsl */ `
uniform vec3 uSky;
uniform sampler2D uPane;
uniform float uWhich;
varying vec3 vP;
varying vec3 vN;
varying vec2 vT;
void main() {
  vec4 g = texture2D(uPane, vT);
  vec3 rd = normalize(vP - cameraPosition * vec3(uFlip, 1.0, 1.0));
  // the sky behind: brighter towards the sun, with cloud drifting over
  float sun = uWhich < 0.5 ? max(dot(rd, uToEnd), 0.0) : 0.6;
  float cloud = dsNoise(vP.xy * 0.22 + vec2(uTime * 0.05, 0.0)) * 0.6 + dsNoise(vP.xy * 0.6 - uTime * 0.03) * 0.4;
  float k = (0.62 + 0.5 * cloud) * (0.7 + 0.9 * pow(sun, 6.0));
  k *= uWhich < 0.5 ? 1.0 : vP.x < 0.0 ? 1.15 : 0.42;
  // glass blown by hand: each pane leans, so its brightness turns over from edge to edge
  k *= 0.8 + 0.45 * g.a;
  vec3 col = g.rgb * uSky * k;
  col += uAmbient * 0.05;
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

// Light scattered to the eye by the dust, for every pixel of a small picture: march to the surface
// and look up the same glass from every step.
const AIR_FS = ROOM_GLSL + /* glsl */ `
uniform float uAirK;
uniform sampler2D uGrain;
varying vec3 vP;
void main() {
  vec3 ro = cameraPosition * vec3(uFlip, 1.0, 1.0);
  vec3 rd = vP - ro;
  float dist = max(length(rd), 1e-3);
  rd /= dist;
  const int STEPS = 24;
  float t0 = 1.5;
  float dt = max(dist - t0, 0.0) / float(STEPS);
  float fe = pow(max(dot(rd, uToEnd), 0.0), 3.0);
  float fs = pow(max(dot(rd, uToSide), 0.0), 3.0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + 0.5) * dt);
    float dust = 0.35 + 1.5 * textureLod(uGrain, p.xy * 0.028 + p.z * vec2(0.017, 0.011) + uTime * vec2(0.0012, -0.0009), 1.0).a;
    vec3 l = uSun * (0.35 + 1.5 * fe) * throughEnd(p, 0.16) * smoothstep(0.0, 3.0, p.z);
    if (p.x < ${f(PIER)}) l += uSunSide * (0.5 + 1.3 * fs) * throughSide(p, 0.25);
    sum += l * dust;
  }
  gl_FragColor = vec4(sum * dt * uAirK * 0.0042, dist / 100.0);
}`;

const FLAME_VS = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform float uFlip;
uniform float uSize;
attribute float aSeed;
varying float vA;
varying float vS;
void main() {
  vec4 mv = viewMatrix * vec4(position * vec3(uFlip, 1.0, 1.0), 1.0);
  gl_PointSize = clamp(uSize * uScale / max(-mv.z, 0.5), 2.0, 200.0);
  vA = 0.86 + 0.14 * sin(uTime * 7.0 + aSeed * 90.0) * sin(uTime * 4.3 + aSeed * 31.0);
  vS = sin(uTime * 2.1 + aSeed * 50.0) * 0.5 + sin(uTime * 3.7 + aSeed * 20.0) * 0.5;
  gl_Position = projectionMatrix * mv;
}`;
const FLAME_FS = /* glsl */ `
varying float vA;
varying float vS;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float halo = max(1.0 - length(q), 0.0);
  vec2 k = vec2((q.x + vS * 0.05 * max(-q.y, 0.0)) * 11.0, (q.y + 0.03) * 5.0);
  k.x *= 1.0 + 0.9 * smoothstep(0.3, -1.0, k.y);
  float body = smoothstep(1.0, 0.45, length(k));
  gl_FragColor = vec4((vec3(1.0, 0.5, 0.16) * halo * halo * halo * 0.35 + vec3(3.2, 1.9, 0.75) * body) * vA, 1.0);
}`;

// Dust close enough to see: each mote takes the colour of the light it is drifting through.
const MOTE_VS = LIGHT_GLSL + /* glsl */ `
uniform float uScale;
attribute float aSeed;
varying vec3 vC;
void main() {
  vec3 box = vec3(12.0, 13.0, 26.0);
  vec3 p = position * box;
  p += vec3(sin(uTime * 0.23 + aSeed * 40.0) * 0.5, -uTime * (0.03 + 0.04 * aSeed), cos(uTime * 0.19 + aSeed * 23.0) * 0.5 + uTime * 0.02);
  p = mod(p, box) + vec3(-6.0, 0.1, 4.0);
  vC = (uSun * throughEnd(p, 0.15) + uSunSide * throughSide(p, 0.15)) * 0.16 * (0.6 + 0.4 * sin(uTime * (0.7 + aSeed) + aSeed * 60.0));
  vec4 mv = viewMatrix * vec4(p * vec3(uFlip, 1.0, 1.0), 1.0);
  float px = (0.018 + 0.03 * aSeed * aSeed) * uScale / max(-mv.z, 0.5);
  vC *= min(px / 1.8, 1.0) * smoothstep(1.0, 4.0, -mv.z);
  gl_PointSize = max(px, 1.8);
  gl_Position = projectionMatrix * mv;
}`;
const MOTE_FS = `
varying vec3 vC;
void main() {
  float d = max(1.0 - length(gl_PointCoord - 0.5) * 2.0, 0.0);
  gl_FragColor = vec4(vC * d * d * 2.0, 1.0);
}`;

// White doves. aWing: signed distance out along the wing.
const DOVE_VS = LIGHT_GLSL + /* glsl */ `
attribute float aWing;
attribute float aPhase;
varying vec3 vP;
varying vec3 vC;
void main() {
  vec3 p = position;
  vec3 n = normal;
  // a few beats, then a glide
  float beat = sin(uTime * 11.0 + aPhase * 6.0);
  float glide = smoothstep(-0.2, 0.5, sin(uTime * 0.7 + aPhase * 9.0));
  float a = mix(0.16, 0.1 + 0.75 * beat, glide);
  float w = abs(aWing);
  float s = aWing < 0.0 ? -1.0 : 1.0;
  if (w > 0.0) {
    float lag = mix(0.0, 0.5 * sin(uTime * 11.0 + aPhase * 6.0 - 1.1), glide) * smoothstep(0.35, 1.0, w);
    float t = a + lag;
    p = vec3(position.x * cos(t), position.y + w * sin(t), position.z);
    n = vec3(-s * sin(t), cos(t), 0.0);
  }
  vec4 q = instanceMatrix * vec4(p, 1.0);
  vP = q.xyz;
  n = mat3(instanceMatrix) * n;
  n /= max(length(n), 1e-4);
  vec3 e = uSun * throughEnd(vP, 0.1);
  vec3 sd = uSunSide * throughSide(vP, 0.1);
  float thin = w > 0.0 ? 0.45 : 0.1;       // light comes through the spread feathers
  vC = e * (abs(dot(n, uToEnd)) * mix(1.0, thin, step(dot(n, uToEnd), 0.0)) + 0.12);
  vC += sd * (abs(dot(n, uToSide)) * mix(1.0, thin, step(dot(n, uToSide), 0.0)) + 0.12);
  vC += uAmbient * (0.9 + 0.3 * n.y) + uGlow * 1.2;
  vC = vC * 0.7 / (1.0 + 0.28 * max(vC.r, max(vC.g, vC.b)));
  gl_Position = projectionMatrix * viewMatrix * vec4(vP * vec3(uFlip, 1.0, 1.0), 1.0);
}`;
const PLAIN_FS = ROOM_GLSL + /* glsl */ `
varying vec3 vP;
varying vec3 vC;
void main() { gl_FragColor = vec4(roomAir(vC, vP), 1.0); }`;

function doveGeometry() {
  const m = mesher();
  const wing = [];
  const tag = (fn) => {
    const from = m.pos.length / 3;
    fn();
    for (let i = from; i < m.pos.length / 3; i++) wing.push(0);
  };
  // body, from the beak (-z) to the root of the tail
  const spine = [[-0.31, 0, 0.012], [-0.28, 0.004, 0.012], [-0.265, 0.01, 0.034], [-0.235, 0.014, 0.045], [-0.2, 0.01, 0.04], [-0.15, 0, 0.058], [-0.06, -0.01, 0.082], [0.04, -0.008, 0.07], [0.13, 0.002, 0.04], [0.18, 0.006, 0.02]];
  tag(() => m.grid(spine.length - 1, 9, (u, v) => {
    const [z, y, r] = spine[Math.round(u * (spine.length - 1))];
    const a = v * Math.PI * 2;
    return [Math.cos(a) * r, y + Math.sin(a) * r, z, Math.cos(a), Math.sin(a), 0];
  }, 0));
  tag(() => m.grid(6, 1, (u, v) => {
    const a = (u - 0.5) * 1.1;
    return [Math.sin(a) * v * 0.19, 0.008 - v * 0.01, 0.13 + Math.cos(a) * v * 0.19 - 0.02, 0, 1, 0];
  }, 0));
  for (const s of [-1, 1]) {
    const from = m.pos.length / 3;
    m.grid(12, 3, (u, v) => {
      const lead = -0.12 - 0.07 * Math.sin(Math.min(u * 2.4, 1.57)) + 0.2 * u * u;
      const scallop = 0.02 * Math.abs(Math.sin(u * 22)) * u;
      const chord = 0.2 * Math.sqrt(Math.max(1 - u ** 3.2, 0)) * (1 - 0.28 * u) + 0.012 - scallop;
      return [s * (0.03 + u * 0.47), 0.03 - v * 0.012, lead + v * chord, 0, 1, 0];
    }, 0);
    for (let i = from; i < m.pos.length / 3; i++) wing.push(s * Math.max(Math.abs(m.pos[i * 3]), 0.001));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(m.nor, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  g.setIndex(m.idx);
  return g;
}

// Ivy and grass: aTip is 0 at the root and 1 at the tip that sways.
const PLANT_VS = LIGHT_GLSL + /* glsl */ `
attribute float aTip;
attribute vec4 aTint;       // rgb, how open to the sky
varying vec3 vP;
varying vec3 vC;
void main() {
  vec4 q = instanceMatrix * vec4(position, 1.0);
  float sway = sin(uTime * 1.1 + q.x * 1.3 + q.z * 0.9) + 0.5 * sin(uTime * 2.3 + q.z * 3.1);
  q.x += sway * 0.02 * aTip;
  q.z += sway * 0.012 * aTip;
  vP = q.xyz;
  vec3 n = mat3(instanceMatrix) * normal;
  n /= max(length(n), 1e-4);
  vec3 l = uAmbient * aTint.a * (0.75 + 0.25 * n.y) * (0.5 + 0.6 * aTip) + uBounce * 0.25;
  vec3 d = direct(vP, n, 0.05) + 0.55 * direct(vP, -n, 0.05); // leaves let light through
  vC = aTint.rgb * (l + d * vec3(1.05, 1.1, 0.7));
  gl_Position = projectionMatrix * viewMatrix * vec4(vP * vec3(uFlip, 1.0, 1.0), 1.0);
}`;

function plantGeometry(verts, tris) { // verts: [x, y, z, tip]
  const g = new THREE.BufferGeometry();
  const pos = [];
  const tip = [];
  for (const t of tris) for (const i of t) {
    pos.push(...verts[i].slice(0, 3));
    tip.push(verts[i][3]);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  return g;
}

export default {
  id: 'rose-window',
  title: 'Rose Window',
  subtitle: 'Sun through a wall of stained glass, crossing a silent nave',
  swatch: ['#e0364a', '#2a2f9c'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const flip = rng.sign();
    const D = { n: rng.pick([10, 12, 12]), swirl: rng.pick([0, 0, 0.9, -0.9]), alternate: rng.pick([0, 0.85]), hub: 0.15, ring: 0.62, mid: 0.765, rim: 0.92 };
    D.petal = (0.4 * Math.PI) / D.n - 0.012;
    D.round = Math.min((D.mid * Math.PI) / D.n - 0.02, 0.125);

    const glassU = {
      uG: { value: ['field', 'petal', 'heart', 'edge', 'round', 'flower', 'band', 'outer', 'leaf'].map((k) => new THREE.Color(P.glass[k])) },
      uPale: { value: P.pale.map((c) => new THREE.Color(c)) },
      uSeed: { value: rng.range(0, 90) },
    };
    const end = paint(renderer, Math.round(END.w * TEXEL), Math.round(END.h * TEXEL), ROSE_FS(D), glassU);
    const side = paint(renderer, 512, 1024, SIDE_FS(HIGH), glassU);
    const grain = paint(renderer, 512, 512, GRAIN_FS, {}, 2);
    grain.texture.wrapS = grain.texture.wrapT = THREE.RepeatWrapping;
    const air = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });

    const noise2 = (x, z) => 0.5 + 0.5 * noise.noise(x, z);
    const sky = lin(...P.sky);
    if (!P.ruin) atmo.set({ zenith: P.haze, horizon: P.haze, ground: P.haze, horizonGlow: 0, glow: [0, 8, 0, 0.1], sunColor: '#000000' }); // never seen, but a hairline gap may show it
    else {
      atmo.set({
        zenith: ['#2f6cc4', 0.75], horizon: ['#bcd8ee', 0.95], ground: ['#8fa0a0', 0.6], skyCurve: 0.9, sunDir: sunDirection(-9, 40), sunColor: ['#ffe8c8', 1], glow: [0.5, 9, 0, 0.3], horizonGlow: 0.2,
        clouds: { cover: 0.52, scale: 1.5, lit: ['#ffffff', 1.15], shade: ['#9fb4cc', 0.8], opacity: 0.85, height: 0.3, wind: [0.006, 0.002] },
      });
    }
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uEnd: { value: end.texture },
      uSideMap: { value: side.texture },
      uGrain: { value: grain.texture },
      uFlip: { value: flip },
      uToEnd: { value: new THREE.Vector3() },
      uToSide: { value: new THREE.Vector3() },
      uSun: { value: new THREE.Color(...lin(...P.sun)) },
      uSunSide: { value: new THREE.Color(...lin(...P.side)) },
      uSky: { value: new THREE.Color(...sky) },
      uAmbient: { value: new THREE.Color(...lin(...P.ambient)) },
      uBounce: { value: new THREE.Color(...lin(...P.bounce)) },
      uGlow: { value: new THREE.Color(...sky.map((c) => c * 0.12)) },
      uHaze: { value: new THREE.Vector4(...lin(...P.haze), P.ruin ? 0.0045 : 0.01) },
      uFire: { value: P.candle },
      uStone: { value: new THREE.Color(P.stone) },
      uAir: { value: air.texture },
      uAirK: { value: P.air },
      uRes: { value: new THREE.Vector2(1, 1) },
    };
    const shader = (name, vertexShader, fragmentShader, extra = {}, opts = {}) => new THREE.ShaderMaterial({ name, uniforms: { ...uniforms, ...extra }, vertexShader, fragmentShader, defines: P.ruin ? { RUIN: 1 } : {}, ...opts });
    const facing = flip > 0 ? THREE.FrontSide : THREE.BackSide; // mirroring turns every triangle over
    const add = (geometry, material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };

    // The sun creeps. The side windows look a little further round than the rose does: with one true
    // heading either the rose would miss the floor or the side windows would let in only slivers.
    addUpdater((t) => {
      const creep = Math.sin(t * 0.011 + 0.6);
      uniforms.uToEnd.value.copy(sunDirection(-9 - 3.5 * creep, 40 + 2 * Math.sin(t * 0.008)));
      uniforms.uToSide.value.copy(sunDirection(-34 - 5 * creep, 41 + 2 * Math.sin(t * 0.008)));
      uniforms.uFire.value = P.candle * (0.9 + 0.1 * Math.sin(t * 5.1) * Math.sin(t * 3.3 + 1) + 0.05 * Math.sin(t * 9.7));
    });

    // --- candle stands: by the steps, and one nearer the eye
    const stands = P.ruin ? [] : [[-4.7, 0, 7.2], [4.7, 0, 7.2], [-5.0, 0, 17.4], [5.3, 0, 22.8]];
    const L = {
      ruin: P.ruin, ambient: lin(...P.ambient), bounce: lin(...P.bounce), glow: sky.map((c) => c * 0.12), side: lin(...P.side),
      candles: stands.map(([x, , z]) => [x, 2.0, z]),
    };

    // --- stone. In the ruin some bays still stand to their full height and others have come down.
    const step = (y) => Math.floor(y / 0.46) * 0.46;
    const jag = rng.range(0, 9);
    const kinds = {
      roofed: {},
      whole: { top: (z) => step(20.3 + 0.8 * Math.sin(z * 1.7 + jag) + 0.5 * Math.sin(z * 4.3)), span: 0.3 },
      spanned: { top: (z) => step(20.6 + 0.6 * Math.sin(z * 1.9 + jag)), span: 1 },
      broken: { top: (z) => step(15.6 + 1.7 * Math.sin(z * 0.6 + 2.2) + 0.35 * Math.sin(Math.round(z / 0.8) * 2.7 + jag)), span: 0 },
      low: { top: (z) => step(11.9 + 0.7 * Math.sin(z * 1.1 + jag) + 0.3 * Math.sin(Math.round(z / 0.8) * 3.1)), span: 0 },
    };
    const order = rng.pick([
      [['whole', 'whole'], ['spanned', 'spanned'], ['broken', 'whole'], ['whole', 'low'], ['spanned', 'spanned'], ['low', 'whole']],
      [['whole', 'whole'], ['whole', 'broken'], ['spanned', 'spanned'], ['low', 'whole'], ['whole', 'broken'], ['broken', 'whole']],
    ]);
    const plan = P.ruin ? order : order.map(() => ['roofed', 'roofed']);
    const heights = { roofed: 99, whole: 20.3, spanned: 20.6, broken: 15.6, low: 11.9 };
    uniforms.uTop = { value: plan.map(([k]) => heights[k]) };
    const lights_ = [];
    const stoneGeo = nave(D, kinds, plan, L, (m) => {
      if (P.ruin) rubble(m, rng);
      for (const c of stands) candleStand(m, c, lights_, rng);
    });
    const stone = add(stoneGeo, shader('NaveStone', STONE_VS, STONE_FS, {}, { side: facing }));

    // --- floor and the steps up to the end wall
    const fl = mesher();
    const steps = 4;
    const tread = 1.1;
    const front = steps * tread + 1.2;
    const near = BAYS * BAY + 6;
    fl.grid(26, 48, (u, v) => [lerp(-OUTER, OUTER, u), 0, lerp(near, front, v), 0, 1, 0], 4);
    for (let i = 0; i < steps; i++) {
      const y = 0.17 * i;
      const z = front - i * tread;
      fl.grid(26, 1, (u, v) => [lerp(-OUTER, OUTER, u), y + 0.17 * v, z, 0, 0, 1], 4);
      fl.grid(26, 2, (u, v) => [lerp(-OUTER, OUTER, u), y + 0.17, lerp(z, i === steps - 1 ? 0 : z - tread, v), 0, 1, 0], 4);
    }
    bakeOcclusion(fl, 0, true, !P.ruin);
    const floorGeo = toGeometry(fl.pos, fl.nor, fl.inf, fl.idx, L);
    const floor = add(floorGeo, shader('NaveFloor', STONE_VS, FLOOR_FS, {}, { side: facing }));

    // --- the glass itself
    const PANE_VS = STONE_VS.replace('attribute vec2 aInfo;\nattribute vec4 aLight;', 'varying vec2 vT;').replace('varying vec2 vI;\nvarying vec4 vL;', '').replace('vI = aInfo;\n  vL = aLight;', 'vT = uv;');
    const endGeo = new THREE.PlaneGeometry(END.w, END.h).translate(END.x0 + END.w / 2, END.y0 + END.h / 2, -0.38);
    add(endGeo, shader('EndGlass', PANE_VS, GLASS_FS, { uWhich: { value: 0 }, uPane: { value: end.texture } }, { side: THREE.DoubleSide }));
    const panes = [];
    for (let k = 0; k < BAYS; k++) {
      for (const s of [-1, 1]) {
        for (const [w, x] of [[HIGH, FACE + 0.53], [LOW, OUTER + 0.48]]) {
          if (w === HIGH && heights[plan[k][s < 0 ? 0 : 1]] < w.top) continue;
          const g = new THREE.PlaneGeometry(2 * w.half, w.top - w.sill);
          if (k % 2) for (let i = 0; i < 4; i++) g.attributes.uv.setX(i, 1 - g.attributes.uv.getX(i));
          panes.push(g.rotateY(Math.PI / 2).translate(s * x, (w.top + w.sill) / 2, (k + 0.5) * BAY));
        }
      }
    }
    const paneGeo = joined(panes);
    add(paneGeo, shader('SideGlass', PANE_VS, GLASS_FS, { uWhich: { value: 1 }, uPane: { value: side.texture } }, { side: THREE.DoubleSide }));

    // --- the small picture of lit dust, drawn just before the room
    // The big plain surfaces on their own, without mouldings and tracery.
    const bulk = new THREE.BufferGeometry();
    for (const k in stoneGeo.attributes) bulk.setAttribute(k, stoneGeo.attributes[k]);
    {
      const all = stoneGeo.index.array;
      const kind = stoneGeo.attributes.aInfo.array;
      const some = new Uint32Array(all.length);
      let n = 0;
      for (let i = 0; i < all.length; i += 3) {
        if (kind[all[i] * 2] === 3 || kind[all[i] * 2] > 5) continue;
        some.set(all.subarray(i, i + 3), n);
        n += 3;
      }
      bulk.setIndex(new THREE.BufferAttribute(some.slice(0, n), 1));
    }
    // Piers hide aisles hide windows: lay down their depth first, so that most pixels are only lit once.
    const depth = shader('NaveDepth', STONE_VS, 'void main() { gl_FragColor = vec4(0.0); }', {}, { side: facing, colorWrite: false });
    const veil = add(bulk, depth);
    const airScene = new THREE.Scene();
    const airMat = shader('NaveAir', STONE_VS, AIR_FS, {}, { side: facing });
    const airWide = shader('NaveAirGlass', PANE_VS, AIR_FS, {}, { side: THREE.DoubleSide });
    // behind everything, a plain shell: where the bulk has a gap, the march still has somewhere to end
    const shell = new THREE.BoxGeometry(28.5, 24, 48).translate(0, 11.5, 23.2);
    for (const [g, m, order] of [[bulk, depth, -3], [floorGeo, airMat, 0], [bulk, airMat, 0], [endGeo, airWide, 0], [paneGeo, airWide, 0], [shell, airWide, 1]]) {
      const mesh = new THREE.Mesh(g, m);
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      airScene.add(mesh);
    }
    veil.renderOrder = -3;
    floor.renderOrder = -2;
    stone.renderOrder = -1;
    const size = new THREE.Vector2();
    veil.onBeforeRender = (r, _, cam) => {
      const into = r.getRenderTarget();
      if (into) size.set(into.width, into.height);
      else r.getDrawingBufferSize(size);
      uniforms.uRes.value.copy(size);
      const w = Math.max(Math.ceil(size.x / 3.5), 1);
      const h = Math.max(Math.ceil(size.y / 3.5), 1);
      if (air.width !== w || air.height !== h) air.setSize(w, h);
      const autoClear = r.autoClear;
      r.autoClear = true;
      r.setRenderTarget(air);
      r.render(airScene, cam);
      r.setRenderTarget(into);
      r.autoClear = autoClear;
    };
    // hand everything back when the scene closes
    veil.dispose = () => {
      for (const x of [end, side, grain, air, airMat, airWide, bulk, shell]) x.dispose();
    };

    const scale = { value: 800 };
    addUpdater((t, cam, height) => {
      scale.value = height / (2 * Math.tan((cam.fov * DEG) / 2));
    });
    const glow = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    const points = (list, name, vs, fs, extra = {}) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((q) => q.slice(0, 3)), 3));
      g.setAttribute('aSeed', new THREE.Float32BufferAttribute(list.map((q) => q[3]), 1));
      const o = new THREE.Points(g, shader(name, vs, fs, { uScale: scale, ...extra }, glow));
      o.frustumCulled = false;
      o.renderOrder = 6;
      scene.add(o);
    };
    if (lights_.length) points(lights_, 'Flames', FLAME_VS, FLAME_FS, { uSize: { value: 0.62 } });
    points(Array.from({ length: 520 }, () => [rng.next(), rng.next(), rng.next(), rng.next()]), 'Motes', MOTE_VS, MOTE_FS);

    // --- doves, crossing the light in wide loops
    const doves = Array.from({ length: P.ruin ? 5 : 3 }, (_, i) => ({ ph: rng.range(0, 6.28), sp: rng.range(0.13, 0.17) * (i % 2 ? -1 : 1), y: rng.range(8, 12), rx: rng.range(3, 4.4), rz: rng.range(6, 8.5), z: rng.range(13, 17) }));
    const doveGeo = doveGeometry();
    doveGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(doves.map((d) => d.ph)), 1));
    const flock = new THREE.InstancedMesh(doveGeo, shader('Doves', DOVE_VS, PLAIN_FS, {}, { side: THREE.DoubleSide }), doves.length);
    flock.frustumCulled = false;
    scene.add(flock);
    {
      const o = new THREE.Object3D();
      const at = (d, t, v) => {
        const a = d.ph + t * d.sp;
        return v.set(0.4 + Math.sin(a) * d.rx, d.y + Math.sin(a * 1.7 + d.ph) * 1.8, d.z + Math.cos(a) * d.rz);
      };
      const ahead = new THREE.Vector3();
      addUpdater((t) => {
        doves.forEach((d, i) => {
          at(d, t, o.position);
          at(d, t - 0.1, ahead); // lookAt points +z forwards, and the birds fly along -z
          o.lookAt(ahead);
          o.rotateZ(Math.sign(d.sp) * 0.35);
          o.scale.setScalar(1.15);
          o.updateMatrix();
          flock.setMatrixAt(i, o.matrix);
        });
        flock.instanceMatrix.needsUpdate = true;
      });
    }

    if (P.ruin) plants();
    function plants() {
      const o = new THREE.Object3D();
      const grow = (geometry, list) => {
        const mesh = new THREE.InstancedMesh(geometry, shader('Plants', PLANT_VS, PLAIN_FS, {}, { side: THREE.DoubleSide }), list.length);
        const tint = new Float32Array(list.length * 4);
        list.forEach((l, i) => {
          mesh.setMatrixAt(i, l.m);
          tint.set(l.c, i * 4);
        });
        geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
        mesh.frustumCulled = false;
        scene.add(mesh);
      };
      const put = (x, y, z, rx, ry, rz, s) => {
        o.position.set(x, y, z);
        o.rotation.set(rx, ry, rz, 'YXZ');
        o.scale.setScalar(s);
        o.updateMatrix();
        return o.matrix.clone();
      };
      const greens = ['#3f6b1e', '#56862a', '#2f5a24', '#6d9434'].map((c) => lin(c));
      // ivy: strands that wander down the walls from the broken tops, and up the piers from the ground
      const leaf = plantGeometry([[0, 0, 0, 0], [0.5, 0.28, 0.06, 0.6], [0.3, 0.62, 0.1, 0.8], [0, 1, 0, 1], [-0.3, 0.62, 0.1, 0.8], [-0.5, 0.28, 0.06, 0.6], [0, 0.4, 0.16, 0.5]], [[0, 1, 6], [1, 2, 6], [2, 3, 6], [3, 4, 6], [4, 5, 6], [5, 0, 6]]);
      const ivy = [];
      const add_ = (x, y, z, face, s, open) => {
        const c = rng.pick(greens);
        const k = rng.range(0.7, 1.3);
        ivy.push({ m: put(x, y, z, rng.range(2.3, 3.1), face + rng.range(-0.7, 0.7), rng.range(-0.8, 0.8), s), c: [c[0] * k, c[1] * k, c[2] * k, open] });
      };
      for (let bay = 0; bay < BAYS; bay++) {
        for (const s of [-1, 1]) {
          const kind = plan[bay][s < 0 ? 0 : 1];
          const top = kinds[kind].top;
          const strands = kind === 'broken' || kind === 'low' ? 9 : 4;
          for (let i = 0; i < strands; i++) {
            let z = rng.range(-B, B);
            let y = top(z) + 0.1;
            const end = y - rng.range(1.5, 6) * (kind === 'whole' || kind === 'spanned' ? 0.8 : 1);
            let drift = rng.range(-0.3, 0.3);
            while (y > end && Math.abs(z) < B) {
              const wide = 0.12 + 0.3 * clamp((y - end) / 4, 0, 1);
              // nothing to hold on to inside the arches and windows
              const inArch = y < arched(0, B - 0.95, SPRING, 0.5)(z);
              const inWindow = y > HIGH.sill - 0.4 && y < arched(0, HIGH.half, springOf(HIGH), 0.1)(z) && Math.abs(z) < HIGH.half + 0.15;
              if (!inArch && !inWindow) for (let j = 0; j < 3; j++) add_(s * (FACE - rng.range(0.02, 0.14)), y + rng.range(-0.1, 0.1), (bay + 0.5) * BAY + z + rng.range(-wide, wide), s < 0 ? Math.PI / 2 : -Math.PI / 2, rng.range(0.16, 0.3), 0.8);
              y -= 0.085;
              z += drift * 0.1;
              drift = clamp(drift + rng.range(-0.25, 0.25), -0.8, 0.8);
            }
          }
          // climbing the pier
          if (rng.next() < 0.75) {
            const tall = rng.range(2.5, 8);
            let a = rng.range(-1.4, 1.4);
            for (let y = 0.1; y < tall; y += 0.05) {
              const wide = 0.75 * (1 - y / tall) + 0.12;
              const b = a + rng.range(-wide, wide);
              const r = 0.88 + (y < 0.8 ? 0.2 : 0) + (y > 6.4 ? 0.25 : 0);
              // angle 0 faces the nave
              add_(s * (PIER - Math.cos(b) * r), y, bay * BAY + Math.sin(b) * r, (s < 0 ? 1 : -1) * (Math.PI / 2 - b), rng.range(0.15, 0.28), 0.62);
              a += rng.range(-0.06, 0.06);
            }
          }
        }
      }
      grow(leaf, ivy);
      // grass in the joints, thicker away from the middle, with a few daisies
      const blades = [];
      const tris = [];
      for (let i = 0; i < 6; i++) {
        const a = i * 1.05;
        const r = 0.05 + 0.05 * (i % 3);
        const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
        const h = 0.7 + 0.3 * ((i * 7) % 4) * 0.33;
        const b = blades.length;
        blades.push([x - Math.sin(a) * 0.035, 0, z + Math.cos(a) * 0.035, 0], [x + Math.sin(a) * 0.035, 0, z - Math.cos(a) * 0.035, 0], [x * 2.4 + Math.cos(a) * 0.05, h * 0.62, z * 2.4, 0.6], [x * 5, h, z * 5, 1]);
        tris.push([b, b + 1, b + 2], [b + 1, b + 3, b + 2]);
      }
      const grass = [];
      const daisies = [];
      for (let i = 0; i < 3000; i++) {
        const edge = rng.next() < 0.6;
        const x = edge ? rng.sign() * (6.4 - Math.abs(rng.range(-1, 1) * rng.next()) * 3) : rng.range(-6.4, 6.4);
        const z = rng.range(6, 31);
        if (noise2(x * 0.5, z * 0.5) < (edge ? 0.3 : 0.56)) continue;
        const near = Math.hypot(Math.abs(x) - PIER, z - Math.round(z / BAY) * BAY);
        if (near < 1.1) continue;
        const c = rng.pick(greens);
        const k = rng.range(0.9, 1.7);
        const size_ = rng.range(0.14, 0.4) * (near < 1.8 || edge ? 1.2 : 0.7);
        grass.push({ m: put(x, 0, z, 0, rng.range(0, 6), 0, size_), c: [c[0] * k * 1.2, c[1] * k, c[2] * k, 0.9] });
        if (rng.next() < 0.13) daisies.push({ m: put(x + 0.1, size_ * rng.range(0.7, 1), z, rng.range(-0.3, 0.6), rng.range(0, 6), 0, rng.range(0.05, 0.08)), c: rng.next() < 0.7 ? [0.85, 0.85, 0.8, 1] : [0.9, 0.6, 0.06, 1] });
      }
      grow(plantGeometry(blades, tris), grass);
      const petals = [[0, 0.15, 0, 1]];
      const fan = [];
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        petals.push([Math.cos(a), 0, Math.sin(a), 1]);
        fan.push([0, ((i + 1) % 8) + 1, i + 1]);
      }
      grow(plantGeometry(petals, fan), daisies);
    }

    const ph = rng.range(0, 6);
    return {
      post: { exposure: 1.0, bloom: [0.35, 0.6, 0.95], vignette: 0.4, grade: P.grade },
      cameraAt(t, pos, target) {
        const narrow = clamp((1 - camera.aspect) / 0.5, 0, 1);
        const x = -1.2 + Math.sin(t * 0.017 + ph) * 1.5 * (1 - narrow * 0.6);
        pos.set(flip * x, 2.7 + Math.sin(t * 0.021 + 1) * 0.6, 33.5 + narrow * 2 + Math.sin(t * 0.013 + ph) * 2.2);
        target.set(flip * (0.9 * (1 - narrow) + Math.sin(t * 0.015) * 0.5), 8.6 + Math.sin(t * 0.011 + 2) * 0.5, 0);
      },
    };
  },
};

function joined(list) {
  const pos = [];
  const nor = [];
  const uv = [];
  const idx = [];
  for (const g of list) {
    const b = pos.length / 3;
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    uv.push(...g.attributes.uv.array);
    for (const i of g.index.array) idx.push(i + b);
    g.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
