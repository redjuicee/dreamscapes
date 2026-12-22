import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { DEG, clamp, lerp, lin, sunDirection } from '../util.js';
import { mesher } from './roseWindow.js';

// A white-tiled swimming hall that opens into another, and another. What sells a place like this is
// its light, so that is worked out properly, once, at load and on the graphics card: rays are sent
// from every corner of the mesh into an exact copy of the plan (walls with arches, ceilings with round
// holes, pillars, steps), and bounce three times through a coarse grid of light probes. The sun itself
// comes from a shadow map, and the water from a small simulation: a tile of waves, and the light they
// really focus on the floor below.
//
// Metres. The water is y = 0 and the camera looks towards -z. The sunny side is at -x; seeds that want
// it the other way mirror the whole building.

const T = 0.25; // half the thickness of a wall
const POOL = -0.55; // the floor of the shallow water
const TILE = 0.125;
const WAVES = 5.5; // side of the repeating tile of waves
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const PALETTES = [
  {
    // white and aqua, a little after noon
    sun: ['#fff0d8', 2.2], el: 50, az: -58, fill: 3.1, sky: [['#b4dcf4', 1.0], ['#3f92dc', 0.85]], cloud: ['#ffffff', 1.25],
    tile: '#f3f4f0', grout: '#c3cfcf', band: '#2fa6b8', plaster: '#f8f5ee', water: [0.44, 0.05, 0.035], tint: ['#25b4c8', 0.42],
    foliage: { leaf: ['#4a8a34', '#6aa83c', '#357a3a', '#86b84a'], size: 1, fruit: '#ff8a1c' }, ball: ['#e8261c', 0.8], ring: ['#ffb81c', 0.9],
    grade: { contrast: 1.08, saturation: 1.14, lift: '#02090c' },
  },
  {
    // blush tiles, evening
    sun: ['#ffb27c', 3.0], el: 27, az: -62, fill: 2.3, sky: [['#ffc8a4', 1.0], ['#9c98dc', 0.8]], cloud: ['#ffd4c0', 1.15],
    tile: '#f5d3cb', grout: '#dcaea8', band: '#d0646c', plaster: '#fae4da', water: [0.4, 0.05, 0.04], tint: ['#48bcc4', 0.42], poolTile: '#f6efe6',
    foliage: { leaf: ['#ffd0dc', '#ffb0c8', '#fff0f0', '#ff98b8'], size: 0.9 }, ball: ['#ffb81c', 0.9], ring: ['#e8504c', 0.8],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#0c0508' },
  },
  {
    // pale green, and plants
    sun: ['#fff0c8', 2.4], el: 46, az: -52, fill: 2.4, sky: [['#c4e8d8', 1.0], ['#5cacc4', 0.85]], cloud: ['#fffdf0', 1.2],
    tile: '#d3e8da', grout: '#a3c4b2', band: '#23876a', plaster: '#f3f5e9', water: [0.46, 0.045, 0.075], tint: ['#25b498', 0.36], plants: true,
    foliage: { leaf: ['#3f8a3c', '#64a844', '#2c7038', '#8cc058'], size: 1.15 }, ball: ['#ffc21c', 0.9], ring: ['#ff6a3c', 0.8],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#040a06' },
  },
  {
    // night, the pools lit from below
    night: true,
    sun: ['#a8c0ff', 0.45], el: 48, az: -50, fill: 0.72, sky: [['#1a2f6c', 0.35], ['#060d2c', 0.5]], cloud: ['#4a64a8', 0.4],
    tile: '#d8e2f0', grout: '#8c9cbc', band: '#3058d0', plaster: '#dfe6f4', water: [0.5, 0.09, 0.025], tint: ['#0c50d8', 0.5], pool: ['#2f9cff', 0.95],
    foliage: { leaf: ['#e8f0ff', '#c8dcff', '#a8c4ff', '#ffffff'], size: 0.9 }, ball: '#ffffff', ring: '#ffffff',
    grade: { contrast: 1.08, saturation: 1.08, lift: '#02040e' },
  },
];

// ------------------------------------------------------------------------------------------- plan

const HALLS = [
  { x0: -7, x1: 7, z0: -8, z1: 12, h: 6, sky: [[-3.1, -1.0, 2.0], [-1.6, 6.6, 1.25]] },
  { x0: -9, x1: 9, z0: -25, z1: -8, h: 9.5, sky: [[-4.9, -19.2, 2.9]] },
  { x0: -5, x1: 5, z0: -39, z1: -25, h: 5.6, sky: [[0, -29.5, 1.25], [0, -35, 1.25]] },
  { x0: -4, x1: 4, z0: -51, z1: -39, h: 5, sky: [[0, -44, 1.1]] },
  { x0: 7, x1: 17, z0: -8, z1: 12, h: 5.2, sky: [[12, 0.3, 1.9]] },
  { x0: 9, x1: 17, z0: -25, z1: -8, h: 6.5, sky: [[13, -16.5, 2.0]] },
];
const DEEP = -9; // an arch that goes down into the water
const arch = (c, half, spring, sill = DEEP) => ({ c, half, spring, sill });
// walls across the view (at z) and along it (at x), with their arches
const ACROSS = [
  { at: 12, from: -7, to: 17, holes: [] },
  { at: -8, from: -9, to: 17, holes: [arch(0, 3, 2.3), arch(-5.05, 0.9, 2.3), arch(5.05, 0.9, 2.3), arch(12.6, 1.9, 2.1)] },
  { at: -25, from: -9, to: 17, holes: [arch(0, 2.5, 2.3), arch(-3.9, 0.7, 2.3), arch(3.9, 0.7, 2.3)] },
  { at: -39, from: -5, to: 5, holes: [arch(0, 2.0, 2.1)] },
  { at: -51, from: -4, to: 4, holes: [arch(0, 1.25, 2.5, 0.45)] },
];
const ALONG = [
  { at: -7, from: -8, to: 12, holes: [-4.8, 0.2, 5.2].map((c) => arch(c, 1.75, 2.4, 0.3)) },
  { at: 7, from: -8, to: 12, holes: [-4.8, 0.2, 5.2].map((c) => arch(c, 1.75, 2.1)) },
  { at: -9, from: -25, to: -8, holes: [-20.7, -16.5, -12.3].map((c) => arch(c, 1.35, 5.2, 0.3)) },
  { at: 9, from: -25, to: -8, holes: [-20.7, -16.5, -12.3].map((c) => arch(c, 1.35, 2.6)) },
  { at: -5, from: -39, to: -25, holes: [-35, -29.5].map((c) => arch(c, 1.2, 2.3, 0.3)) },
  { at: 5, from: -39, to: -25, holes: [-35, -29.5].map((c) => arch(c, 1.2, 2.3, 0.3)) },
  { at: -4, from: -51, to: -39, holes: [arch(-45, 1.2, 2.2, 0.3)] },
  { at: 4, from: -51, to: -39, holes: [arch(-45, 1.2, 2.2, 0.3)] },
  { at: 17, from: -25, to: 12, holes: [] },
];
const PILLARS = [ // x, z, radius, height
  [-4.4, -5.2, 0.36, 6], [-4.4, 3.4, 0.36, 6], [4.6, -5.2, 0.36, 6], [4.6, -0.6, 0.36, 6], [4.6, 5.2, 0.36, 6],
  [-6.3, -11.6, 0.42, 9.5], [6.3, -11.6, 0.42, 9.5], [6.3, -21.4, 0.42, 9.5],
];
const ISLAND = { x: 0, z: -16.5, r: 2.7, y: 0.4 };
const BASIN = { x0: -3.3, x1: 3.3, z0: -4.4, z1: 5.2, y: -2.0 };
// solid blocks: x0, x1, z0, z1, top, and whether the front edge is picked out in coloured tile (which way it faces)
const DECK = { x0: -6.75, x1: -5.5, z0: -7.75, z1: 11.75, y: 0.3 };
const BLOCKS = [
  [DECK.x0, DECK.x1, DECK.z0, DECK.z1, DECK.y, 'x'],
  ...[0.1, -0.12, -0.34].map((y, i) => [DECK.x1 + i * 0.36, DECK.x1 + (i + 1) * 0.36, -1.6, 1.4, y, 'x']),
  ...[0, 1, 2, 3, 4, 5].map((i) => [BASIN.x0, BASIN.x1, BASIN.z0 + i * 0.4, BASIN.z0 + (i + 1) * 0.4, POOL - (i + 1) * 0.215, 'z']),
  ...[0.3, 0.1, -0.12, -0.34].map((y, i) => [-3.75, 3.75, -50.75 + (i ? 0.7 + i * 0.36 : 0), -50.75 + 1.06 + i * 0.36, y, 'z']),
];
const SQUARES = [[12, -4.6, 0.32, 5.2], [12, 5.2, 0.32, 5.2], [-3.1, -32.2, 0.3, 5.6], [3.1, -32.2, 0.3, 5.6]];

const PALMS = [[-6.15, 0.3, -7.0, 1.5], [-6.15, 0.3, 2.75, 1.25], [6.05, -0.1, -7.1, 1.9], [-6.15, 0.3, 7.8, 1.4], [7.8, -0.1, -23.6, 2.6], [-7.8, -0.1, -9.2, 2.4]]; // x, foot, z, size

const f = (x) => Number(x).toFixed(4);

// ------------------------------------------------------------------------------------------- mesh

// The outline of a round-headed opening, [s, y, outward s, outward y].
function roundPath(c, half, y0, spring, n = 20) {
  const out = [];
  const jamb = Math.max(1, Math.round((spring - y0) / 0.6));
  for (let i = 0; i < jamb; i++) out.push([c - half, lerp(y0, spring, i / jamb), -1, 0]);
  for (let i = 0; i <= n; i++) {
    const a = Math.PI * (1 - i / n);
    out.push([c + Math.cos(a) * half, spring + Math.sin(a) * half, Math.cos(a), Math.sin(a)]);
  }
  for (let i = jamb - 1; i >= 0; i--) out.push([c + half, lerp(y0, spring, i / jamb), 1, 0]);
  return out;
}

// Kinds of surface: 0 tiles laid flat, 1 tiles round a pillar, 2 and 3 tiles inside an arch, 4 plaster,
// 5 coloured edging, 6 turf, 7 steel.
function building(pots) {
  const over = mesher(); // above the water
  const under = mesher(); // below it
  const flat = (v) => () => v;
  const LIP = 0.08; // arches have rounded edges
  const soffit = [[LIP, -T], [0.024, -T + 0.024], [0, -T + LIP], [0, 0], [0, T - LIP], [0.024, T - 0.024], [LIP, T]];

  for (const H of HALLS) {
    for (const [walls, lo, hi, near, far, zed] of [[ACROSS, H.x0, H.x1, H.z0, H.z1, true], [ALONG, H.z0, H.z1, H.x0, H.x1, false]]) {
      for (const [at, dir] of [[near, 1], [far, -1]]) {
        const w = walls.find((q) => q.at === at && q.from <= lo && q.to >= hi);
        const plane = at + dir * T;
        const put = zed ? (s, y) => [s, y, plane] : (s, y) => [plane, y, s];
        const n = zed ? [0, 0, dir] : [dir, 0, 0];
        const holes = w.holes.filter((h) => h.c > lo && h.c < hi);
        const head = (h) => (s) => h.spring + Math.sqrt(Math.max((h.half + LIP) ** 2 - (s - h.c) ** 2, 0));
        over.wall(lo + T, hi - T, flat(0), flat(H.h), holes.map((h) => ({ c: h.c, half: h.half + LIP, lo: flat(h.sill), hi: head(h) })), put, n, 0, 0.6, 0.6);
        const cut = holes.filter((h) => h.sill === DEEP).map((h) => ({ c: h.c, half: h.half + LIP, lo: flat(-9), hi: flat(9) }));
        under.wall(lo + T, hi - T, flat(POOL), flat(0), cut, put, n, 0, 0.6, 0.3);
        // a quarter-round where the wall meets the ceiling
        const R = 0.4;
        const cove = Array.from({ length: 7 }, (_, i) => [-R + R * Math.sin((i * Math.PI) / 12), R - R * Math.cos((i * Math.PI) / 12)]);
        const steps = Math.round((hi - lo) / 0.8);
        over.sweep(Array.from({ length: steps + 1 }, (_, i) => ({ p: put(lerp(lo + T, hi - T, i / steps), H.h), o: [0, 1, 0], b: n })), cove, 4);
      }
    }
    // ceiling, with round holes
    const rim = (c, s) => (x) => c[1] + s * Math.sqrt(Math.max(c[2] ** 2 - (x - c[0]) ** 2, 0));
    over.wall(H.x0 + T, H.x1 - T, flat(H.z0 + T), flat(H.z1 - T), H.sky.map((c) => ({ c: c[0], half: c[2], lo: rim(c, -1), hi: rim(c, 1) })), (x, z) => [x, H.h, z], [0, -1, 0], 4, 0.7, 0.7);
    for (const [x, z, r] of H.sky) over.post(x, z, (a) => [Math.cos(a) * r, Math.sin(a) * r, -Math.cos(a), -Math.sin(a)], 40, [[H.h, 0], [H.h + 0.35, 0], [H.h + 0.8, 0]], 4);
    // the floor of the pool
    const holes = H === HALLS[0] ? [{ c: (BASIN.x0 + BASIN.x1) / 2, half: (BASIN.x1 - BASIN.x0) / 2, lo: flat(BASIN.z0), hi: flat(BASIN.z1) }] : [];
    const fine = H.z1 > -10 && H.x0 < 0 ? 0.4 : 0.7;
    under.wall(H.x0 - T, H.x1 + T, flat(H.z0 - T), flat(H.z1 + T), holes, (x, z) => [x, POOL, z], [0, 1, 0], 0, fine, fine);
  }
  // inside the arches
  for (const [walls, zed] of [[ACROSS, true], [ALONG, false]]) {
    for (const w of walls) {
      for (const h of w.holes) {
        const lift = (path) => path.map(([s, y, os, oy]) => (zed ? { p: [s, y, w.at], o: [os, oy, 0], b: [0, 0, 1] } : { p: [w.at, y, s], o: [0, oy, os], b: [1, 0, 0] }));
        over.sweep(lift(roundPath(h.c, h.half, Math.max(h.sill, 0), h.spring)), soffit, zed ? 2 : 3);
        if (h.sill === DEEP) for (const s of [-1, 1]) under.sweep(lift([[h.c + s * h.half, s < 0 ? POOL : 0, s, 0], [h.c + s * h.half, s < 0 ? 0 : POOL, s, 0]]), soffit, zed ? 2 : 3);
        else over.grid(5, 1, (u, v) => {
          const s = lerp(h.c - h.half - LIP, h.c + h.half + LIP, u), d = (v * 2 - 1) * T;
          return zed ? [s, h.sill, w.at + d, 0, 1, 0] : [w.at + d, h.sill, s, 0, 1, 0];
        }, 0);
      }
    }
  }
  // pillars, flaring out where they meet the ceiling
  const round = (r) => (a) => [Math.cos(a) * r, Math.sin(a) * r, Math.cos(a), Math.sin(a)];
  for (const [x, z, r, h] of PILLARS) {
    const flare = Array.from({ length: 8 }, (_, i) => [h - 0.95 * (1 - Math.sin((i / 7) * Math.PI * 0.5)), 0.95 * (1 - Math.cos((i / 7) * Math.PI * 0.5))]);
    const shaft = Array.from({ length: 6 }, (_, i) => [((h - 0.95) * i) / 5, 0]);
    over.post(x, z, round(r), 28, shaft, 1);
    over.post(x, z, round(r), 28, flare, 4);
    under.post(x, z, round(r), 28, [[POOL, 0], [POOL / 2, 0], [0, 0]], 1);
  }
  // blocks: every face that can be seen, cut at the water line
  const block = (x0, x1, z0, z1, y0, y1, nose) => {
    const m = y1 > 0 ? over : under;
    const nx = Math.max(1, Math.ceil((x1 - x0) / 0.55)), nz = Math.max(1, Math.ceil((z1 - z0) / 0.55));
    m.grid(nx, nz, (u, v) => [lerp(x0, x1, u), y1, lerp(z0, z1, v), 0, 1, 0], 0);
    const sides = (mm, a, b) => {
      const ny = Math.max(1, Math.ceil((b - a) / 0.7));
      for (const s of [0, 1]) {
        mm.grid(nx, ny, (u, v) => [lerp(x0, x1, u), lerp(a, b, v), s ? z1 : z0, 0, 0, s * 2 - 1], 0);
        mm.grid(nz, ny, (u, v) => [s ? x1 : x0, lerp(a, b, v), lerp(z0, z1, u), s * 2 - 1, 0, 0], 0);
      }
    };
    if (y1 > 0) {
      sides(over, Math.max(y0, 0), y1);
      if (y0 < 0) sides(under, y0, 0);
    } else sides(under, y0, y1);
    // the edge you step over
    const w = 0.07;
    if (nose === 'x') {
      m.grid(nz, 1, (u, v) => [x1 - w * (1 - v), y1 + 0.004, lerp(z0, z1, u), 0, 1, 0], 5);
      m.grid(nz, 1, (u, v) => [x1 + 0.004, y1 - w * v, lerp(z0, z1, u), 1, 0, 0], 5);
    } else if (nose === 'z') {
      m.grid(nx, 1, (u, v) => [lerp(x0, x1, u), y1 + 0.004, z1 - w * (1 - v), 0, 1, 0], 5);
      m.grid(nx, 1, (u, v) => [lerp(x0, x1, u), y1 - w * v, z1 + 0.004, 0, 0, 1], 5);
    }
  };
  for (const [x0, x1, z0, z1, y, nose] of BLOCKS) block(x0, x1, z0, z1, y < POOL ? BASIN.y : POOL, y, nose);
  for (const [x, z, r, h] of SQUARES) block(x - r, x + r, z - r, z + r, POOL, h, '');
  // the deep basin
  {
    const b = BASIN;
    under.grid(16, 22, (u, v) => [lerp(b.x0, b.x1, u), b.y, lerp(b.z0, b.z1, v), 0, 1, 0], 0);
    for (const s of [0, 1]) {
      under.grid(16, 4, (u, v) => [lerp(b.x0, b.x1, u), lerp(b.y, POOL, v), s ? b.z1 : b.z0, 0, 0, s ? -1 : 1], 0);
      under.grid(22, 4, (u, v) => [s ? b.x1 : b.x0, lerp(b.y, POOL, v), lerp(b.z0, b.z1, u), s ? -1 : 1, 0, 0], 0);
      // coloured rim
      under.grid(20, 1, (u, v) => [(s ? b.x1 : b.x0) + (s ? 1 : -1) * v * 0.125, POOL + 0.004, lerp(b.z0 - 0.12, b.z1 + 0.12, u), 0, 1, 0], 5);
    }
    under.grid(14, 1, (u, v) => [lerp(b.x0, b.x1, u), POOL + 0.004, b.z1 + v * 0.125, 0, 1, 0], 5);
  }
  // the island: a ring of tile you could sit on, and turf inside it
  {
    const { x, z, r, y } = ISLAND;
    under.post(x, z, round(r + 0.4), 48, [[POOL, 0], [-0.12, 0]], 1);
    under.grid(48, 2, (u, v) => [x + Math.cos(u * 6.28319) * (r + 0.4 * v), -0.12, z + Math.sin(u * 6.28319) * (r + 0.4 * v), 0, 1, 0], 0);
    under.post(x, z, round(r), 48, [[-0.12, 0], [0, 0]], 1);
    over.post(x, z, round(r), 48, [[0, 0], [y - 0.07, 0]], 1);
    over.post(x, z, round(r), 48, [[y - 0.07, 0], [y - 0.02, -0.02], [y, -0.07], [y, -0.14]], 5);
    over.grid(48, 2, (u, v) => {
      const q = lerp(r - 0.14, r - 0.75, v), a = u * Math.PI * 2;
      return [x + Math.cos(a) * q, y, z + Math.sin(a) * q, 0, 1, 0];
    }, 0);
    over.post(x, z, (a) => [Math.cos(a) * (r - 0.75), Math.sin(a) * (r - 0.75), Math.cos(a), Math.sin(a)], 40, [[y, 0], [y + 0.05, 0], [y + 0.06, -0.06]], 5);
    over.grid(32, 6, (u, v) => {
      const q = (r - 0.8) * v, a = u * Math.PI * 2, k = 0.3;
      return [x + Math.cos(a) * q, y + 0.05 + k * (1 - v * v), z + Math.sin(a) * q, Math.cos(a) * v * 0.3, 1, Math.sin(a) * v * 0.3];
    }, 6);
  }
  // steel handrails, bent like walking sticks over the water's edge
  const rail = (x, z, dx, dz) => {
    const pts = [[-0.55, 0.3], [-0.55, 0.85], [-0.52, 0.98], [-0.42, 1.08], [-0.28, 1.12], [0.3, 1.0], [0.75, 0.62], [0.86, 0.5], [0.9, 0.36], [0.9, 0]];
    const low = [[0.9, 0], [0.9, -0.3], [0.9, POOL]];
    const tube = (m, list) => m.sweep(list.map(([s, y], i) => {
      const a = list[Math.max(i - 1, 0)], b = list[Math.min(i + 1, list.length - 1)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [ts, ty] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      return { p: [x + dx * s, y, z + dz * s], o: [-ty * dx, ts, -ty * dz], b: [-dz, 0, dx] };
    }), Array.from({ length: 9 }, (_, i) => [Math.cos((i / 8) * 6.28319) * 0.022, Math.sin((i / 8) * 6.28319) * 0.022]).reverse(), 7);
    tube(over, pts);
    tube(under, low);
  };
  rail(DECK.x1, -1.45, 1, 0);
  rail(DECK.x1, 1.25, 1, 0);
  // glazed pots for the palms
  for (const [x, y, z] of pots) {
    over.post(x, z, round(0.2), 24, [[y, 0], [y + 0.02, 0.03], [y + 0.3, 0.1], [y + 0.42, 0.09], [y + 0.44, 0.13], [y + 0.5, 0.13], [y + 0.5, 0.08], [y + 0.42, 0.06]], 4);
    over.post(x, z, round(0.25), 16, [[y + 0.42, 0.02], [y + 0.45, -0.24]], 6);
  }
  return { over, under };
}

function toGeometry(m, first) {
  const n = m.pos.length / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.nor), 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(new Float32Array(m.inf), 2));
  g.setAttribute('aId', new THREE.BufferAttribute(Float32Array.from({ length: n }, (_, i) => first + i), 1));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(m.idx), 1));
  return g;
}

// ------------------------------------------------------------------------------- light, at load

// The plan as lists of numbers for the shader to walk through: the nearest thing a ray meets. Walls count
// as thin sheets at whichever face the ray reaches. (Written out as code, one line per wall, the same
// thing took some graphics drivers ten seconds to compile.)
const PLAN = (() => {
  const walls = [], arches = [], blocks = [], posts = [], roofs = [], lights = [];
  const v4 = (x, y, z, w) => new THREE.Vector4(x, y, z, w);
  const wall = (w, across) => {
    const top = Math.max(...HALLS.filter((H) => (across ? [H.z0, H.z1] : [H.x0, H.x1]).includes(w.at)).map((H) => H.h));
    walls.push(v4(across ? 1 : 0, w.at, w.from, w.to), v4(top, arches.length, arches.length + w.holes.length, 0));
    for (const h of w.holes) arches.push(v4(h.c, h.half, h.spring, h.sill));
  };
  for (const w of ACROSS) wall(w, true);
  for (const w of ALONG) wall(w, false);
  for (const b of BLOCKS) blocks.push(v4(b[0], -2, b[2], 0), v4(b[1], b[4], b[3], 0));
  for (const [x, z, r, h] of SQUARES) blocks.push(v4(x - r, -2, z - r, 0), v4(x + r, h, z + r, 0));
  for (const [x, z, r, h] of [...PILLARS, [ISLAND.x, ISLAND.z, ISLAND.r, ISLAND.y]]) posts.push(v4(x, z, r, h));
  for (const H of HALLS) {
    roofs.push(v4(H.x0, H.x1, H.z0, H.z1), v4(H.h, lights.length, lights.length + H.sky.length, 0));
    for (const c of H.sky) lights.push(v4(c[0], c[1], c[2], 0));
  }
  return { walls, arches, blocks, posts, roofs, lights };
})();

const TRACE_GLSL = /* glsl */ `
uniform vec4 uWalls[${PLAN.walls.length}];    // pairs: across the view or along it, where, from, to; then top, first arch, last arch
uniform vec4 uArches[${PLAN.arches.length}];  // centre, half width, spring, sill
uniform vec4 uBlocks[${PLAN.blocks.length}];  // pairs: low corner, high corner
uniform vec4 uPosts[${PLAN.posts.length}];    // x, z, radius, height
uniform vec4 uRoofs[${PLAN.roofs.length}];    // pairs: x0, x1, z0, z1; then height, first and last skylight
uniform vec4 uLights[${PLAN.lights.length}];  // x, z, radius
uniform ivec4 uCount;       // walls, blocks, posts, roofs: not constants, so that no driver unrolls the loops
float gT; vec3 gN; int gK;     // how far, facing which way; 0 sky, 1 tile, 2 water, 3 turf
bool within(vec2 p, vec4 r) { return p.x > r.x && p.x < r.y && p.y > r.z && p.y < r.w; }
void wallHit(vec3 ro, vec3 rd, vec4 w, vec4 e) {
  vec2 o = w.x > 0.5 ? ro.zx : ro.xz; // square to the wall, then along it
  vec2 d = w.x > 0.5 ? rd.zx : rd.xz;
  float s = abs(o.x - w.y) < ${f(T)} ? sign(d.x) : sign(o.x - w.y);
  float t = (w.y + s * ${f(T)} - o.x) / d.x;
  float a = o.y + d.y * t, y = ro.y + rd.y * t;
  if (t <= 1e-3 || t >= gT || a <= w.z || a >= w.w || y >= e.x) return;
  for (int i = int(e.y); i < int(e.z); i++) {
    vec4 h = uArches[i];
    if (abs(a - h.x) < h.y && y > h.w && (y < h.z || length(vec2(a - h.x, y - h.z)) < h.y)) return;
  }
  gT = t; gK = 1;
  gN = w.x > 0.5 ? vec3(0.0, 0.0, -sign(d.x)) : vec3(-sign(d.x), 0.0, 0.0);
}
void blockHit(vec3 ro, vec3 rd, vec3 lo, vec3 hi) {
  vec3 a = (lo - ro) / rd, b = (hi - ro) / rd;
  vec3 n = min(a, b), x = max(a, b);
  float t = max(n.x, max(n.y, n.z));
  if (t > 1e-3 && t < min(x.x, min(x.y, x.z)) && t < gT) { gT = t; gN = -sign(rd) * step(vec3(t), n); gK = 1; }
}
void postHit(vec3 ro, vec3 rd, vec2 c, float r, float h) {
  vec2 o = ro.xz - c;
  float a = max(dot(rd.xz, rd.xz), 1e-6), b = dot(o, rd.xz), q = dot(o, o) - r * r;
  float d = b * b - a * q;
  if (d < 0.0 || q < 0.0) return;
  float t = (-b - sqrt(d)) / a;
  if (t > 1e-3 && t < gT && ro.y + rd.y * t < h) { gT = t; gN = normalize(vec3(o.x + rd.x * t, 1e-4, o.y + rd.z * t)); gK = 1; }
}
void trace(vec3 ro, vec3 rd) {
  gT = 200.0; gN = vec3(0.0, 1.0, 0.0); gK = 0;
  rd += vec3(1.3e-5, 1.7e-5, 1.1e-5) * (step(vec3(0.0), rd) * 2.0 - 1.0); // never exactly along a wall
  for (int i = 0; i < uCount.x; i++) wallHit(ro, rd, uWalls[i * 2], uWalls[i * 2 + 1]);
  float t;
  const vec4 basin = vec4(${f(BASIN.x0)}, ${f(BASIN.x1)}, ${f(BASIN.z0)}, ${f(BASIN.z1)});
  if (rd.y > 0.0) {
    for (int i = 0; i < uCount.w; i++) {
      vec4 e = uRoofs[i * 2 + 1];
      t = max((e.x - ro.y) / rd.y, 0.0);
      vec2 p = ro.xz + rd.xz * t;
      if (t >= gT || ro.y >= e.x + 0.01 || !within(p, uRoofs[i * 2])) continue;
      bool open = false;
      for (int j = int(e.y); j < int(e.z); j++) if (length(p - uLights[j].xy) <= uLights[j].z) open = true;
      if (!open) { gT = t; gN = vec3(0.0, -1.0, 0.0); gK = 1; }
    }
  } else if (ro.y >= 0.0) {
    t = -ro.y / rd.y;
    vec2 p = ro.xz + rd.xz * t;
    if (t < gT) for (int i = 0; i < uCount.w; i++) if (within(p, uRoofs[i * 2])) { gT = max(t, 0.0); gN = vec3(0.0, 1.0, 0.0); gK = 2; }
  } else {
    vec2 p = ro.xz + rd.xz * (${f(POOL)} - ro.y) / rd.y;
    t = max(((ro.y < ${f(POOL - 0.01)} || within(p, basin) ? ${f(BASIN.y)} : ${f(POOL)}) - ro.y) / rd.y, 0.0);
    if (t < gT) { gT = t; gN = vec3(0.0, 1.0, 0.0); gK = 1; }
  }
  if (ro.y < ${f(POOL - 0.01)}) { // the walls of the basin, from inside it
    vec4 k = (basin - ro.xxzz) / rd.xxzz;
    for (int i = 0; i < 4; i++) {
      if (k[i] > 1e-3 && k[i] < gT && ro.y + rd.y * k[i] < ${f(POOL)}) { gT = k[i]; gN = i < 2 ? vec3(-sign(rd.x), 0.0, 0.0) : vec3(0.0, 0.0, -sign(rd.z)); gK = 1; }
    }
  }
  for (int i = 0; i < uCount.y; i++) blockHit(ro, rd, uBlocks[i * 2].xyz, uBlocks[i * 2 + 1].xyz);
  for (int i = 0; i < uCount.z; i++) postHit(ro, rd, uPosts[i].xy, uPosts[i].z, uPosts[i].w);
  if (rd.y < 0.0) {
    t = (${f(ISLAND.y)} - ro.y) / rd.y;
    if (t > 0.0 && t < gT && length((ro + rd * t).xz - vec2(${f(ISLAND.x)}, ${f(ISLAND.z)})) < ${f(ISLAND.r)}) { gT = t; gN = vec3(0.0, 1.0, 0.0); gK = 3; }
  }
}
`;

// The probes: a coarse grid of points through the building, each holding the light that reaches it
// averaged over every direction.
const PROBE = { x0: -9.5, y0: 0.2, z0: -52, nx: 22, ny: 5, nz: 46, sx: 1.27, sy: 2.1, sz: 1.4 };

const LIGHT_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSun;
uniform highp sampler2DShadow uShadow;
uniform mat4 uShadowM;
uniform vec4 uBall;         // the thing afloat: where, and how big
uniform vec3 uBallGlow;     // at night it is a lantern
float sunTap(vec3 s, vec2 o) { return texture(uShadow, vec3(s.xy + o, s.z)); }
float sunAt(vec3 p) {
  vec3 s = (uShadowM * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  s.z -= 0.0007;
  if (any(lessThan(s, vec3(0.0))) || any(greaterThan(s, vec3(1.0)))) return 1.0;
  const vec2 e = vec2(1.1) / ${LITE ? '1024.0' : '2048.0'};
  float l = 0.25 * (sunTap(s, e * vec2(-0.4, -1.0)) + sunTap(s, e * vec2(1.0, -0.4)) + sunTap(s, e * vec2(0.4, 1.0)) + sunTap(s, e * vec2(-1.0, 0.4)));
  vec3 d = uBall.xyz - p;
  float k = dot(d, uSunDir);
  if (k > 0.0) l *= smoothstep(uBall.w * 0.9, uBall.w * 1.12, length(d - uSunDir * k));
  return l;
}
`;

const BAKE_GLSL = LIGHT_GLSL + TRACE_GLSL + /* glsl */ `
uniform sampler2D uProbes;
uniform int uRays;
uniform float uBounced;     // 0 on the first round, when there is nothing to bounce yet
uniform vec3 uFillLow;
uniform vec3 uFillHigh;
uniform vec3 uTileAlb;
uniform vec3 uWaterAlb;
uniform vec3 uPool;
vec3 probes(vec3 p) {
  vec3 q = clamp((p - vec3(${f(PROBE.x0)}, ${f(PROBE.y0)}, ${f(PROBE.z0)})) / vec3(${f(PROBE.sx)}, ${f(PROBE.sy)}, ${f(PROBE.sz)}), vec3(0.0), vec3(${PROBE.nx - 1}.0, ${PROBE.ny - 1}.0, ${PROBE.nz - 1}.0));
  float y = min(floor(q.y), ${PROBE.ny - 2}.0);
  vec2 k = 1.0 / vec2(${PROBE.nx * PROBE.ny}.0, ${PROBE.nz}.0);
  vec2 a = vec2(q.x + 0.5 + y * ${PROBE.nx}.0, q.z + 0.5) * k;
  return mix(textureLod(uProbes, a, 0.0).rgb, textureLod(uProbes, a + vec2(${PROBE.nx}.0 * k.x, 0.0), 0.0).rgb, clamp(q.y - y, 0.0, 1.0));
}
// Light arriving along a ray; a holds how much of it came up off sunlit water.
vec4 arriving(vec3 ro, vec3 rd) {
  trace(ro, rd);
  if (gK == 0) return vec4(rd.y > 0.0 ? mix(uFillLow, uFillHigh, sqrt(rd.y)) : uFillLow * vec3(0.55, 0.7, 0.75), 0.0);
  vec3 p = ro + rd * gT;
  vec3 e = probes(p + gN * 0.5) * uBounced;
  float d = max(dot(gN, uSunDir), 0.0);
  vec3 s = vec3(0.0);
  int met = gK;
  if (d > 0.0) { // a second ray, to see whether the sun gets here
    trace(p + gN * 0.03, uSunDir);
    if (gK == 0) s = uSun * d;
  }
  vec3 warm = uBallGlow * 0.55 * smoothstep(-34.0, -42.0, p.z); // after dark somebody left a light on at the far end
  if (met == 2) {
    // the lamps are in the deep basin and round the island; the shallows between them only pass it on
    vec2 b = max(abs(p.xz - vec2(${f((BASIN.x0 + BASIN.x1) / 2)}, ${f((BASIN.z0 + BASIN.z1) / 2)})) - vec2(${f((BASIN.x1 - BASIN.x0) / 2)}, ${f((BASIN.z1 - BASIN.z0) / 2)}), 0.0);
    float lamp = 1.7 * exp(-dot(b, b) * 0.6) + 1.2 * exp(-pow(length(p.xz - vec2(${f(ISLAND.x)}, ${f(ISLAND.z)})) * 0.2, 4.0)) + 0.22;
    return vec4(uWaterAlb * (s + e) + uPool * lamp + warm, dot(s, vec3(0.3333)));
  }
  if (met == 3) return vec4(vec3(0.1, 0.17, 0.05) * (s + e), 0.0);
  return vec4(uTileAlb * (s + e) + warm, 0.0);
}
vec2 spiral(int i, float n) { return vec2((float(i) + 0.5) / n, float(i) * 2.39996323); }
`;

const PROBE_FS = BAKE_GLSL + /* glsl */ `
void main() {
  vec2 q = floor(gl_FragCoord.xy);
  float lx = mod(q.x, ${PROBE.nx}.0);
  vec3 p = vec3(${f(PROBE.x0)}, ${f(PROBE.y0)}, ${f(PROBE.z0)}) + vec3(lx, floor(q.x / ${PROBE.nx}.0), q.y) * vec3(${f(PROBE.sx)}, ${f(PROBE.sy)}, ${f(PROBE.sz)});
  vec3 sum = vec3(0.0);
  for (int i = 0; i < uRays; i++) {
    vec2 s = spiral(i, float(uRays));
    float y = 1.0 - 2.0 * s.x;
    float r = sqrt(max(1.0 - y * y, 0.0));
    sum += arriving(p, vec3(cos(s.y) * r, y, sin(s.y) * r)).rgb;
  }
  gl_FragColor = vec4(sum / float(uRays), 1.0);
}`;

const VERTEX_FS = BAKE_GLSL + /* glsl */ `
uniform sampler2D uPos;
uniform sampler2D uNor;
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec3 p = texelFetch(uPos, q, 0).xyz;
  vec3 n = texelFetch(uNor, q, 0).xyz;
  n /= max(length(n), 1e-4);
  p += n * 0.012;
  vec3 a = abs(n.y) < 0.9 ? normalize(cross(n, vec3(0.0, 1.0, 0.0))) : vec3(1.0, 0.0, 0.0);
  vec3 b = cross(n, a);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < uRays; i++) {
    vec2 s = spiral(i, float(uRays));
    float r = sqrt(s.x);
    vec3 d = a * (cos(s.y) * r) + b * (sin(s.y) * r) + n * sqrt(1.0 - s.x);
    sum += arriving(p, d);
  }
  gl_FragColor = sum / float(uRays);
}`;

const QUAD_VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

function draw(renderer, target, material) {
  const quad = new FullScreenQuad(material);
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  quad.dispose();
}

function bakeLight(renderer, meshes, uniforms) {
  const W = 256;
  const n = meshes.reduce((k, m) => k + m.pos.length / 3, 0);
  const H = Math.ceil(n / W);
  const data = (key) => {
    const a = new Float32Array(W * H * 4);
    let i = 0;
    for (const m of meshes) for (let j = 0; j < m[key].length; j += 3, i += 4) a.set([m[key][j], m[key][j + 1], m[key][j + 2]], i);
    const t = new THREE.DataTexture(a, W, H, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    return t;
  };
  const pos = data('pos');
  const nor = data('nor');
  const opts = { type: THREE.HalfFloatType, depthBuffer: false };
  const pw = PROBE.nx * PROBE.ny;
  const ping = [0, 1].map(() => new THREE.WebGLRenderTarget(pw, PROBE.nz, opts));
  const u = { ...uniforms, uProbes: { value: null }, uBounced: { value: 0 }, uPos: { value: pos }, uNor: { value: nor }, uRays: { value: 40 },
    uWalls: { value: PLAN.walls }, uArches: { value: PLAN.arches }, uBlocks: { value: PLAN.blocks }, uPosts: { value: PLAN.posts }, uRoofs: { value: PLAN.roofs }, uLights: { value: PLAN.lights },
    uCount: { value: new THREE.Vector4(PLAN.walls.length / 2, PLAN.blocks.length / 2, PLAN.posts.length, PLAN.roofs.length / 2) } };
  const make = (fragmentShader) => new THREE.ShaderMaterial({ uniforms: u, vertexShader: QUAD_VS, fragmentShader, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
  const probe = make(PROBE_FS);
  for (let i = 0; i < 3; i++) {
    u.uProbes.value = ping[(i + 1) % 2].texture;
    u.uBounced.value = i ? 1 : 0;
    draw(renderer, ping[i % 2], probe);
  }
  const out = new THREE.WebGLRenderTarget(W, H, { ...opts, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  u.uProbes.value = ping[0].texture;
  u.uBounced.value = 1;
  u.uRays.value = 96;
  const last = make(VERTEX_FS);
  draw(renderer, out, last);
  for (const x of [pos, nor, ...ping, probe, last]) x.dispose();
  return out;
}

// ------------------------------------------------------------------------------------------- waves

const WAVE_N = 14;
const WAVE_GLSL = /* glsl */ `
uniform float uTime;
uniform vec4 uWave[${WAVE_N}];   // wave vector, height, phase
uniform float uSpeed[${WAVE_N}];
// height and slope of the water, on a tile that repeats every ${WAVES} metres
vec3 waves(vec2 p) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < ${WAVE_N}; i++) {
    float a = dot(uWave[i].xy, p) + uTime * uSpeed[i] + uWave[i].w;
    float c = cos(a);
    s += vec3(uWave[i].z * sin(a), uWave[i].xy * uWave[i].z * c);
  }
  return s;
}`;

const SLOPE_FS = WAVE_GLSL + /* glsl */ `
varying vec2 vUv;
void main() { vec3 w = waves(vUv * ${f(WAVES)}); gl_FragColor = vec4(w.yz, w.x, 1.0); }`;

// Caustics, the honest way: a sheet of light is pushed about by the slopes of the water, and gets
// brighter wherever it is squeezed.
const CAUSTIC_VS = WAVE_GLSL + /* glsl */ `
varying vec2 vFrom;
void main() {
  vec2 p = position.xy * ${f(WAVES)};
  vec3 w = waves(p);
  vec2 q = p - w.yz * ${f(1.55)};
  vFrom = p / ${f(WAVES)};
  gl_Position = vec4(q / ${f(WAVES)} * 2.0 - 1.0, 0.0, 1.0);
}`;
const CAUSTIC_FS = /* glsl */ `
varying vec2 vFrom;
uniform float uSize;
void main() {
  vec2 a = dFdx(vFrom) * uSize;
  vec2 b = dFdy(vFrom) * uSize;
  gl_FragColor = vec4(vec3(min(abs(a.x * b.y - a.y * b.x), 9.0)), 1.0);
}`;

// ----------------------------------------------------------------------------------------- shading

const SHADE_GLSL = NOISE_GLSL + LIGHT_GLSL + /* glsl */ `
uniform float uTime;
uniform float uFlip;
uniform sampler2D uSlope;
uniform sampler2D uCaustic;
uniform vec3 uTile;
uniform vec3 uPoolTile;
uniform vec3 uGrout;
uniform vec3 uBand;
uniform vec3 uPlaster;
uniform vec3 uAbsorb;
uniform vec3 uTint;
uniform vec3 uPool;
uniform vec4 uHaze;
uniform vec3 uBeam;
varying vec3 vP;
varying vec3 vN;
varying vec2 vI;
varying vec4 vE;

// Bright lines of focused light at q on a level floor. Two tiles of it laid at an angle, swapped by a
// slow noise, so that the eye never finds the repeat.
float caustic(vec2 q, float lod) {
  float m = smoothstep(0.35, 0.65, dsNoise(q * 0.33 + 7.0));
  float a = textureLod(uCaustic, q / ${f(WAVES)}, lod).r;
  float b = textureLod(uCaustic, mat2(0.8, 0.6, -0.6, 0.8) * q / ${f(WAVES * 0.93)} + 0.37, lod).r;
  return mix(a, b, m);
}
vec2 slopeAt(vec2 q, float lod) {
  return textureLod(uSlope, q / ${f(WAVES)}, lod).rg * 0.7 + (mat2(0.8, -0.6, 0.6, 0.8) * textureLod(uSlope, mat2(0.8, 0.6, -0.6, 0.8) * q / ${f(WAVES * 1.37)} + 0.21, lod).rg) * 0.5;
}

vec3 lantern(vec3 p, vec3 n) {
  vec3 d = uBall.xyz + vec3(0.0, 0.2, 0.0) - p;
  float d2 = dot(d, d);
  return uBallGlow * (0.35 + 0.65 * max(dot(n, d) / sqrt(max(d2, 1e-3)), 0.0)) / (0.35 + d2);
}

// How far a line of sight runs through the slanting columns of sun under the roof lights.
float beams(vec3 ro, vec3 rd, float dist) {
  float sum = 0.0;
  vec2 lean = uSunDir.xz / uSunDir.y;
  vec3 c[3];
  c[0] = vec3(${HALLS[0].sky[0].map(f).join(', ')});
  c[1] = vec3(${HALLS[1].sky[0].map(f).join(', ')});
  c[2] = vec3(${HALLS[0].sky[1].map(f).join(', ')});
  for (int i = 0; i < 3; i++) {
    float h = i == 1 ? ${f(HALLS[1].h)} : ${f(HALLS[0].h)};
    vec2 o = ro.xz - lean * (ro.y - h) - c[i].xy;
    vec2 d = rd.xz - lean * rd.y;
    float a = max(dot(d, d), 1e-6), b = dot(o, d), q = b * b - a * (dot(o, o) - c[i].z * c[i].z);
    if (q <= 0.0) continue;
    q = sqrt(q);
    float lo = max((-b - q) / a, 0.5), hi = min((-b + q) / a, dist);
    if (rd.y > 0.0) hi = min(hi, (h - ro.y) / rd.y);
    sum += max(hi - lo, 0.0);
  }
  return sum;
}
vec3 roomAir(vec3 col, vec3 p) {
  vec3 ro = cameraPosition * vec3(uFlip, 1.0, 1.0);
  vec3 rd = p - ro;
  float dist = max(length(rd), 1e-3);
  rd /= dist;
  col = mix(uHaze.rgb, col, exp(-dist * uHaze.w));
  return col + uBeam * beams(ro, rd, dist);
}

// Small square tiles. rgb colour, a how glossy; tilt comes back in n.
vec4 tiles(vec2 q, vec2 px, float band, inout vec2 tilt) {
  vec2 b = q / ${f(TILE)};
  vec2 id = floor(b);
  vec2 e = (0.5 - abs(fract(b) - 0.5)) * ${f(TILE)};
  vec2 k = 1.0 - smoothstep(vec2(0.0035), vec2(0.0055) + px, e);
  // once a tile is only a few pixels across, let the grid settle into its average
  vec2 near = 1.0 - smoothstep(vec2(0.022), vec2(0.06), px);
  float line = max(k.x * near.x, k.y * near.y);
  float far = 1.0 - near.x * near.y;
  float h = dsHash12(id + 3.0);
  #ifdef UNDER
  vec3 c = mix(uPoolTile, uBand * (0.75 + 0.5 * h), band);
  vec3 grout = mix(uGrout, uPoolTile, 0.25);
  #else
  vec3 grout = uGrout;
  vec3 c = mix(uTile, uBand * (0.75 + 0.5 * h), band);
  #endif
  c *= 1.0 + (h - 0.5) * 0.09 * (1.0 - far);
  c = mix(c, grout, max(line, far * 0.09));
  // pillow edges and small differences in setting catch the light
  vec2 s = (fract(b) - 0.5) * 2.0;
  tilt = ((vec2(h, dsHash12(id + 11.0)) - 0.5) * 0.035 + s * s * s * s * s * 0.16) * (1.0 - far);
  return vec4(c, 1.0 - line);
}
`;

const HALL_VS = /* glsl */ `
attribute vec2 aInfo;
attribute float aId;
uniform sampler2D uBaked;
uniform float uFill;
uniform float uFlip;
varying vec3 vP;
varying vec3 vN;
varying vec2 vI;
varying vec4 vE;
#ifdef UNDER
varying vec3 vSeen;
// Where a point under still water seems to be: find where its light leaves the surface (Snell's law,
// by Newton's method), then put it on that line of sight, as far behind the surface as it really is.
vec3 refracted(vec3 p, vec3 eye) {
  float d = -p.y;
  if (d < 1e-4 || eye.y < 0.01) return p;
  vec2 way = p.xz - eye.xz;
  float D = max(length(way), 1e-4);
  way /= D;
  float s = D * eye.y / (eye.y + d * 0.75);
  for (int i = 0; i < 4; i++) {
    float r = D - s;
    float a = sqrt(s * s + eye.y * eye.y), b = sqrt(r * r + d * d);
    float g = s / a - 1.333 * r / b;
    float dg = eye.y * eye.y / (a * a * a) + 1.333 * d * d / (b * b * b);
    s = clamp(s - g / dg, 0.0, D);
  }
  vec3 at = vec3(eye.x + way.x * s, 0.0, eye.z + way.y * s);
  vec3 ray = at - eye;
  return at + ray / max(length(ray), 1e-4) * length(p - at);
}
#endif
void main() {
  vP = position;
  vN = normal;
  vI = aInfo;
  int id = int(aId + 0.5);
  vE = texelFetch(uBaked, ivec2(id % 256, id / 256), 0) * uFill;
  vec3 p = position;
  #ifdef UNDER
  p = refracted(position, cameraPosition * vec3(uFlip, 1.0, 1.0));
  vSeen = p;
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(p * vec3(uFlip, 1.0, 1.0), 1.0);
}`;

const HALL_FS = SHADE_GLSL + /* glsl */ `
#ifdef UNDER
varying vec3 vSeen;
uniform vec3 uLamps[8];
#endif
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  float kind = floor(vI.x + 0.5);
  vec3 eye = cameraPosition * vec3(uFlip, 1.0, 1.0);
  vec3 p = vP;
  #ifdef UNDER
  // ripples bend the line of sight, more the deeper it goes
  vec3 ray = vSeen - eye;
  vec3 top = eye + ray * clamp(eye.y / max(eye.y - vSeen.y, 1e-3), 0.0, 1.0);
  float gone = length(p - top);
  float far_ = length(top - eye);
  vec2 sl = slopeAt(top.xz, log2(1.0 + far_ * 0.12));
  float bend = min(gone, 3.0) * 0.55 / (1.0 + far_ * 0.05);
  p += (vec3(sl.x, dot(sl, vec2(0.6)), sl.y) - n * dot(vec3(sl.x, dot(sl, vec2(0.6)), sl.y), n)) * bend;
  #endif
  // which way the tiles run
  vec3 an = abs(n);
  vec2 q;
  vec3 tu, tv;
  if (kind > 0.5 && kind < 3.5) {
    q = vec2(vI.y, kind < 1.5 ? p.y : kind < 2.5 ? p.z : p.x);
    tv = kind < 1.5 ? vec3(0.0, 1.0, 0.0) : kind < 2.5 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    tu = cross(tv, n);
  } else if (an.y > 0.7) { q = p.xz; tu = vec3(1.0, 0.0, 0.0); tv = vec3(0.0, 0.0, 1.0); }
  else if (an.x > an.z) { q = p.zy; tu = vec3(0.0, 0.0, 1.0); tv = vec3(0.0, 1.0, 0.0); }
  else { q = p.xy; tu = vec3(1.0, 0.0, 0.0); tv = vec3(0.0, 1.0, 0.0); }
  vec2 px = max(fwidth(q), vec2(1e-5));

  // a double line of coloured tile runs round every hall, just above the water
  float row = floor(q.y / ${f(TILE)});
  float band = kind < 1.5 && an.y < 0.5 && (row == 4.0 || row == 6.0) ? 1.0 : 0.0;
  vec2 tilt = vec2(0.0);
  vec4 c = vec4(uPlaster, 0.0);
  if (kind < 3.5) c = tiles(q, px, band, tilt);
  else if (kind > 4.5 && kind < 5.5) c = tiles(q, px, 1.0, tilt);
  else if (kind > 5.5 && kind < 6.5) c = vec4(mix(vec3(0.07, 0.13, 0.025), vec3(0.16, 0.24, 0.05), dsFbm(p.xz * 5.0)), 0.0);
  #ifndef UNDER
  if (kind > 3.5 && kind < 4.5 && n.y < -0.9) {
    // the ceiling is cast in broad panels with a groove between them, trowelled by hand
    vec2 g = (0.5 - abs(fract(p.xz / vec2(2.3, 1.95) + vec2(0.5, 0.2)) - 0.5)) * vec2(2.3, 1.95);
    vec2 gk = (1.0 - smoothstep(vec2(0.012), vec2(0.022) + px, g)) * (1.0 - smoothstep(vec2(0.02), vec2(0.09), px));
    c.rgb *= (1.0 - 0.34 * max(gk.x, gk.y)) * (0.95 + 0.1 * dsNoise(p.xz * 1.7) * dsNoise(p.xz * vec2(5.0, 9.0)) * 2.0);
    // and every round opening wears a collar of coloured tile
    float edge = 9.0;
    vec2 to = vec2(1.0, 0.0);
    float R = 1.0;
    ${HALLS.flatMap((H) => H.sky).map((o) => `{ vec2 o = p.xz - vec2(${f(o[0])}, ${f(o[1])}); float e = length(o) - ${f(o[2])}; if (e < edge) { edge = e; to = o; R = ${f(o[2])}; } }`).join('\n    ')}
    if (edge < 0.375) {
      float turns = floor(R * 6.28319 / ${f(TILE)} + 0.5) / 6.28319;
      vec2 ring = vec2(atan(to.y, to.x + 1e-5) * turns * ${f(TILE)}, edge);
      vec2 unused;
      float mid = edge > 0.125 && edge < 0.25 ? 0.0 : 1.0;
      c = tiles(ring, px, mid, unused);
    }
  }
  #endif
  vec3 nn = normalize(n + tu * tilt.x + tv * tilt.y);
  vec3 alb = c.rgb;

  float d = max(dot(nn, uSunDir), 0.0);
  vec3 sun = vec3(0.0);
  vec3 soft = vE.rgb;
  #ifdef UNDER
  // the sun comes in through the ripples: straighter down, and gathered into lines
  float deep = max(-p.y, 0.0);
  vec3 L = refract(-uSunDir, vec3(0.0, 1.0, 0.0), 0.75);
  vec3 up = p - L * (deep / max(-L.y, 0.2));
  float dn = max(dot(n, -L), 0.0);
  float lit = sunAt(vec3(up.x, 0.02, up.z));
  float w = max(px.x, px.y) * ${LITE ? '256.0' : '512.0'} / ${f(WAVES)};
  float cl = max(log2(max(w, 1.0)), deep * 0.5);
  float ca = caustic(up.xz, cl);
  sun = uSun * dn * lit * (0.3 + 0.75 * ca) * 0.95;
  // what lies in shade still gets a little of the dance
  soft *= 0.86 + 0.14 * ca;
  vec3 col = alb * (sun + soft);
  #ifdef POOLS
  col += alb * lantern(p, n);
  for (int i = 0; i < 8; i++) {
    vec3 o = uLamps[i] - p;
    float o2 = dot(o, o);
    col += alb * uPool * (0.5 + 0.5 * max(dot(n, o) / sqrt(max(o2, 1e-3)), 0.0)) * 5.0 / (1.5 + o2) * (0.75 + 0.35 * ca);
  }
  col += alb * uPool * 0.25;
  #endif
  // water drinks the red out of the light on its way down and back up again
  float path = min(gone, 9.0) + deep;
  vec3 keep = exp(-uAbsorb * path * 1.25);
  col = col * keep + uTint * (soft * 0.75 + uSun * lit * 0.1 + uPool * 0.5) * (1.0 - keep) ;
  #else
  if (d > 0.0) sun = uSun * d * sunAt(p + n * 0.02);
  vec3 col = alb * (sun + soft);
  #ifdef POOLS
  col += alb * lantern(p, n);
  #endif
  // light thrown up off sunlit water: look back down the reflected ray to where it left the surface
  vec3 R = vec3(uSunDir.x, -uSunDir.y, uSunDir.z);
  float rn = dot(n, R);
  if (rn > 0.0 && p.y > 0.0) {
    vec2 from = p.xz + uSunDir.xz / uSunDir.y * p.y;
    float inside = step(-9.0, from.x) * step(from.x, 17.0) * step(from.y, 12.0) * step(-51.0, from.y);
    if (from.y > -8.0) inside *= step(-7.0, from.x);
    if (inside > 0.0) {
      float ca = caustic(from * 0.6, 1.2 + p.y * 0.35);
      col += alb * uSun * rn * 0.2 * ca * ca * sunAt(vec3(from.x, 0.02, from.y));
    }
  }
  // and the glimmer that finds its way everywhere near bright water
  col += alb * vE.a * 0.32 * (caustic(q * 0.5 + n.xz * 3.0, 2.2) - 0.9);
  // glaze: a faint mirror of the bright room, and a spark of sun
  vec3 v = normalize(eye - p);
  float fr = 0.04 + 0.96 * pow(1.0 - clamp(dot(nn, v), 0.0, 1.0), 5.0);
  vec3 r = reflect(-v, nn);
  if (kind > 6.5) {
    float s = 0.5 + 0.5 * r.y;
    col = vE.rgb * mix(0.35, 1.25, smoothstep(0.25, 0.7, s)) * vec3(0.92, 0.96, 1.0) + uSun * pow(max(dot(r, uSunDir), 0.0), 90.0) * sunAt(p + n * 0.05);
  } else {
    float glint = pow(max(dot(r, uSunDir), 0.0), 260.0) * 6.0;
    float room = 0.7 + 0.6 * smoothstep(-0.2, 0.7, r.y) * dsNoise(r.xz * 5.0 + p.xz * 0.2);
    col = mix(col, vE.rgb * room, fr * c.a * 0.6);
    if (glint > 0.01 && d > 0.0) col += uSun * glint * c.a * fr * sunAt(p + n * 0.02);
  }
  #endif
  gl_FragColor = vec4(roomAir(col, p), 1.0);
}`;

// Leaves, petals and grass: small cupped blades placed one by one. Light falls through them.
const LEAF_VS = LIGHT_GLSL + /* glsl */ `
uniform float uTime;
uniform float uFlip;
uniform vec3 uAmb;
uniform vec3 uPool;
attribute vec4 aTint;       // colour, how much it stirs
varying vec3 vP;
varying vec3 vC;
void main() {
  vec4 q = instanceMatrix * vec4(position, 1.0);
  float a = uTime * 0.8 + q.x * 1.7 + q.z * 1.3;
  q.xyz += vec3(sin(a), 0.4 * sin(a * 1.3 + 1.0), cos(a * 0.8)) * 0.025 * aTint.a;
  vP = q.xyz;
  vec3 n = mat3(instanceMatrix) * normal;
  n /= max(length(n), 1e-4);
  float d = dot(n, uSunDir);
  vec3 l = uAmb * (0.8 + 0.3 * n.y) + uPool * 0.35 * max(0.5 - 0.5 * n.y, 0.0);
  l += uSun * sunAt(vP) * (max(d, 0.0) + max(-d, 0.0) * 0.6 + 0.1);
  vC = aTint.rgb * l;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP * vec3(uFlip, 1.0, 1.0), 1.0);
}`;
const LEAF_FS = SHADE_GLSL.replace('varying vec3 vN;\nvarying vec2 vI;\nvarying vec4 vE;', 'varying vec3 vC;') + /* glsl */ `
void main() { gl_FragColor = vec4(roomAir(vC, vP), 1.0); }`;

// Bark, and the thing afloat.
const PROP_VS = /* glsl */ `
uniform float uFlip;
varying vec3 vP;
varying vec3 vN;
varying vec3 vO;
void main() {
  vP = (modelMatrix * vec4(position, 1.0)).xyz;
  vN = mat3(modelMatrix) * normal;
  vO = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP * vec3(uFlip, 1.0, 1.0), 1.0);
}`;
const PROP_FS = SHADE_GLSL.replace('varying vec2 vI;\nvarying vec4 vE;', 'varying vec3 vO;') + /* glsl */ `
uniform vec3 uAmb;
uniform vec3 uColor;
uniform float uWhat;        // 0 bark, 1 ball, 2 ring, 3 lantern
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  vec3 v = normalize(cameraPosition * vec3(uFlip, 1.0, 1.0) - vP);
  vec3 alb = uColor;
  if (uWhat < 0.5) alb *= 0.6 + 0.8 * dsNoise(vec2(vP.x * 9.0 + vP.z * 7.0, vP.y * 3.0));
  if (uWhat > 1.5 && uWhat < 2.5) alb = mix(alb, vec3(0.92), step(0.5, fract(atan(vO.y, vO.x + 1e-5) * 1.2732395 + 0.25)));
  float lit = dot(n, uSunDir) > 0.0 && uWhat < 0.5 ? sunAt(vP + n * 0.05) : 1.0;
  if (uWhat > 0.5) lit = sunAt(uBall.xyz + uSunDir * (uBall.w * 1.6));
  vec3 up = uAmb * (0.62 + 0.42 * n.y) + (uTint * 0.5 + uSun * 0.05 * lit) * max(-n.y, 0.0) + uPool * 0.6 * max(0.4 - 0.6 * n.y, 0.0);
  // the water's glitter plays on its underside
  up += uSun * lit * 0.22 * max(0.3 - n.y, 0.0) * caustic(vP.xz * 0.7 + vP.y, 1.5);
  vec3 col = alb * (uSun * max(dot(n, uSunDir), 0.0) * lit + up);
  if (uWhat > 0.5) {
    vec3 r = reflect(-v, n);
    float fr = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
    col += uAmb * fr * (0.5 + 0.6 * smoothstep(0.0, 0.8, r.y)) + uSun * lit * pow(max(dot(r, uSunDir), 0.0), 220.0) * 1.5;
  }
  if (uWhat > 2.5) col = uBallGlow * (0.75 + 1.1 * pow(max(dot(n, v), 0.0), 2.0));
  if (vP.y < 0.0) col = col * exp(uAbsorb * vP.y * 5.0) * 0.7;
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

const WATER = {
  name: 'BathWater',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    uniform float uFlip;
    varying vec4 vUvR;
    varying vec3 vW;
    void main() {
      vUvR = textureMatrix * vec4(position, 1.0);
      vW = (modelMatrix * vec4(position, 1.0)).xyz * vec3(uFlip, 1.0, 1.0);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: SHADE_GLSL.replace(/varying [^;]+;\n/g, '').replaceAll('vP', 'vW') + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    varying vec4 vUvR;
    varying vec3 vW;
    void main() {
      vec3 eye = cameraPosition * vec3(uFlip, 1.0, 1.0);
      vec3 v = eye - vW;
      float dist = max(length(v), 1e-3);
      v /= dist;
      // ripples finer than a pixel melt away with distance
      vec2 s = slopeAt(vW.xz, log2(1.0 + dist * dist * 0.012));
      vec3 n = normalize(vec3(-s.x, 1.0, -s.y));
      float c = clamp(dot(n, v), 0.0, 1.0);
      float fr = 0.02 + 0.98 * pow(1.0 - c, 5.0);
      vec2 uv = vUvR.xy / max(vUvR.w, 1e-4);
      uv += vec2(-s.x * uFlip, abs(s.y) * 0.4 - s.y) * vec2(0.55, 1.1) / (1.0 + dist * 0.09);
      vec3 mirror = texture2D(tDiffuse, clamp(uv, 0.002, 0.998)).rgb;
      vec3 r = reflect(-v, n);
      float spark = pow(max(dot(r, uSunDir), 0.0), 500.0) * 30.0;
      if (spark > 0.01) mirror += uSun * min(spark, 9.0) * sunAt(vec3(vW.x, 0.02, vW.z));
      gl_FragColor = vec4(roomAir(mirror, vW) * fr, fr);
    }`,
};

// Outside there is only sky, above and mirrored below, with soft heaps of cloud.
const SKY_FS = NOISE_GLSL + /* glsl */ `
uniform float uTime;
uniform float uFlip;
uniform float uStars;
uniform vec3 uSkyLow;
uniform vec3 uSkyHigh;
uniform vec3 uCloud;
uniform vec3 uSunDir;
uniform vec3 uSun;
varying vec3 vDir;
void main() {
  vec3 rd = normalize(vDir) * vec3(uFlip, 1.0, 1.0);
  float y = abs(rd.y);
  vec3 col = mix(uSkyLow, uSkyHigh, smoothstep(0.0, 0.75, sqrt(y)));
  vec2 q = rd.xz / (y + 0.22) * 1.3 + vec2(uTime * 0.006, 0.0);
  float n = dsFbm(q + dsFbm(q * 2.0) * 0.4);
  float c = smoothstep(0.5, 0.8, n);
  float lit = clamp(0.55 + (n - dsFbm(q + uSunDir.xz * 0.12)) * 4.0, 0.0, 1.0);
  col = mix(col, uCloud * mix(0.8, 1.05, lit), c * 0.9);
  if (rd.y < 0.0) col = mix(col, uSkyLow * vec3(0.6, 0.82, 0.88), 0.45 * smoothstep(0.0, -0.05, rd.y));
  else if (uStars > 0.0) {
    vec3 p = rd * 130.0;
    float h = dsHash13(floor(p));
    vec3 o = fract(p) - 0.5;
    col += (1.0 - c) * uStars * step(0.985, h) * exp(-dot(o, o) * 40.0) * (0.6 + 0.4 * sin(uTime * (1.0 + h * 3.0) + h * 900.0));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

// A small tree: a trunk that forks and forks again. Returns the wood, and the tips where leaves go.
function growTree(rng, base, tall) {
  const m = mesher();
  const tips = [];
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const limb = (a, dir, len, r0, r1, bend) => {
    const pts = [];
    const n = 7;
    const d = dir.clone().normalize();
    const p = a.clone();
    for (let i = 0; i <= n; i++) {
      pts.push(p.clone());
      d.addScaledVector(bend, 1 / n).add(V(rng.range(-0.07, 0.07), 0, rng.range(-0.07, 0.07))).normalize();
      p.addScaledVector(d, len / n);
    }
    const X = V(0, 0, 0), Y = V(0, 0, 0), D = V(0, 0, 0);
    m.grid(n, 8, (u, v) => {
      const i = Math.round(u * n);
      D.subVectors(pts[Math.min(i + 1, n)], pts[Math.max(i - 1, 0)]).normalize();
      X.set(0.31, 0.12, 0.94).cross(D).normalize();
      Y.crossVectors(D, X);
      const c = Math.cos(v * 6.28319), s = Math.sin(v * 6.28319);
      const q = X.clone().multiplyScalar(c).addScaledVector(Y, s);
      const r = lerp(r0, r1, u);
      return [pts[i].x + q.x * r, pts[i].y + q.y * r, pts[i].z + q.z * r, q.x, q.y, q.z];
    }, 0);
    return { end: pts[n], dir: d.clone(), pts };
  };
  const trunk = limb(base, V(0.12, 1, 0.05), tall * 0.42, 0.17, 0.11, V(-0.1, 0.1, 0));
  const forks = 5;
  for (let i = 0; i < forks; i++) {
    const a = (i / forks) * 6.28 + rng.range(-0.4, 0.4);
    const from = trunk.pts[i < 2 ? 5 : 7];
    const b = limb(from, V(Math.cos(a) * 0.9, rng.range(0.7, 1.2), Math.sin(a) * 0.9), tall * rng.range(0.26, 0.36), 0.075, 0.04, V(0, 0.35, 0));
    tips.push(b.pts[5]);
    for (let j = 0; j < 3; j++) {
      const c = a + (j - 1) * 0.8 + rng.range(-0.3, 0.3);
      const t = limb(b.pts[4 + j], V(Math.cos(c), rng.range(0.3, 1.1), Math.sin(c)), tall * rng.range(0.14, 0.24), 0.035, 0.012, V(0, 0.1, 0));
      tips.push(t.end, t.pts[4]);
    }
  }
  const top = limb(trunk.end, V(0.05, 1, 0.1), tall * 0.4, 0.08, 0.02, V(0, 0, 0));
  tips.push(top.end, top.pts[5], top.pts[3]);
  return { wood: m, tips };
}

export default {
  id: 'still-baths',
  title: 'Still Baths',
  subtitle: 'Warm water, cool tile and nobody there, hall after hall',
  swatch: ['#d3efe0', '#3fae8c'],
  seed: 1,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const flip = rng.sign();
    const facing = flip > 0 ? THREE.FrontSide : THREE.BackSide; // mirroring turns every triangle over
    const sunDir = sunDirection(P.az, P.el);
    const grey = (c, k) => c.lerp(new THREE.Color().setScalar(c.r * 0.3 + c.g * 0.55 + c.b * 0.15), k);
    const color = (c) => new THREE.Color(...lin(...(Array.isArray(c) ? c : [c])));

    // --- the building
    const { over, under } = building(P.plants ? PALMS : []);
    const overGeo = toGeometry(over, 0);
    const underGeo = toGeometry(under, over.pos.length / 3);

    // --- the sun's own view of it, once
    const S = LITE ? 1024 : 2048;
    const shadow = new THREE.WebGLRenderTarget(S, S, { depthTexture: new THREE.DepthTexture(S, S, THREE.UnsignedIntType) });
    shadow.depthTexture.compareFunction = THREE.LessEqualCompare;
    shadow.depthTexture.minFilter = shadow.depthTexture.magFilter = THREE.LinearFilter;
    const sunCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 140);
    sunCam.position.set(4, 0, -19).addScaledVector(sunDir, 70);
    sunCam.lookAt(4, 0, -19);
    sunCam.updateMatrixWorld();
    {
      const v = new THREE.Vector3();
      const box = new THREE.Box3();
      for (const H of HALLS) for (const x of [H.x0 - 1, H.x1 + 1]) for (const z of [H.z0 - 1, H.z1 + 1]) for (const y of [-0.6, H.h + 1]) box.expandByPoint(v.set(x, y, z).applyMatrix4(sunCam.matrixWorldInverse));
      Object.assign(sunCam, { left: box.min.x, right: box.max.x, bottom: box.min.y, top: box.max.y, near: -box.max.z, far: -box.min.z });
      sunCam.updateProjectionMatrix();
    }
    const shadowM = new THREE.Matrix4().multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);

    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uFlip: { value: flip },
      uSunDir: { value: sunDir },
      uSun: { value: color(P.sun) },
      uShadow: { value: shadow.depthTexture },
      uShadowM: { value: shadowM },
      uBall: { value: new THREE.Vector4(0, -50, 0, 0.1) },
      uBallGlow: { value: P.night ? new THREE.Color(1.5, 0.66, 0.22) : new THREE.Color(0, 0, 0) },
      uAmb: { value: color(P.sky[0]).lerp(color(P.plaster), 0.5).multiplyScalar(P.fill * 0.36) },
      uSkyLow: { value: color(P.sky[0]) },
      uSkyHigh: { value: color(P.sky[1]) },
      uCloud: { value: color(P.cloud) },
      uStars: { value: P.night ? 1.5 : 0 },
      uBaked: { value: null },
      uSlope: { value: null },
      uCaustic: { value: null },
      uTile: { value: color(P.tile) },
      uPoolTile: { value: color(P.poolTile ?? P.tile) },
      uGrout: { value: color(P.grout) },
      uBand: { value: color(P.band) },
      uPlaster: { value: color(P.plaster) },
      uAbsorb: { value: new THREE.Vector3(...P.water) },
      uTint: { value: color(P.tint) },
      uPool: { value: P.pool ? color(P.pool) : new THREE.Color(0, 0, 0) },
      // colour builds up with every bounce, so the bounced light sees greyer tiles than the eye does
      uTileAlb: { value: grey(new THREE.Color(P.tile), 0.7).multiplyScalar(0.92) },
      uWaterAlb: { value: grey(new THREE.Color(P.poolTile ?? P.tile).multiply(new THREE.Color(...P.water.map((a) => Math.exp(-a * 2)))), 0.35).multiplyScalar(0.85) },
      // and the eye gets used to a blue sky, so what it lends the white walls is paler than itself
      uFillLow: { value: grey(color(P.sky[0]), P.night ? 0 : 0.45) },
      uFillHigh: { value: grey(color(P.sky[1]), P.night ? 0 : 0.45) },
      uFill: { value: P.fill },
      uHaze: { value: new THREE.Vector4(...color(P.sky[0]).multiplyScalar(0.8), P.night ? 0.003 : 0.0035) },
      uBeam: { value: color(P.sun).multiplyScalar(0.0045) },
      uLamps: { value: [[-3.1, -1.1, -2], [3.1, -1.1, -2], [-3.1, -1.1, 3], [3.1, -1.1, 3], [-6, -0.3, -13], [6, -0.3, -13], [-6, -0.3, -20], [6, -0.3, -20]].map((p) => new THREE.Vector3(...p)) },
    };
    const shader = (name, vertexShader, fragmentShader, defines = {}, extra = {}, opts = {}) => new THREE.ShaderMaterial({ name, uniforms: { ...uniforms, ...extra }, vertexShader, fragmentShader, defines, ...opts });
    const casters = new THREE.Scene();
    const caster = new THREE.ShaderMaterial({
      uniforms: { uShadowM: { value: shadowM } },
      vertexShader: `uniform mat4 uShadowM;
        void main() {
          vec4 p = vec4(position, 1.0);
          #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          #endif
          gl_Position = uShadowM * p;
        }`,
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
      side: THREE.DoubleSide,
    });
    const cast = (mesh) => {
      mesh.frustumCulled = false;
      casters.add(mesh);
    };
    cast(new THREE.Mesh(overGeo, caster));

    // --- the tree on its island, and anything else that grows
    const leaves = [];
    {
      const o = new THREE.Object3D();
      const pick = (list, k = 0.25) => {
        const c = lin(rng.pick(list));
        const q = 1 + rng.range(-k, k);
        return c.map((v) => v * q);
      };
      const leaf = (x, y, z, rx, ry, rz, w, l, c, stir = 1) => {
        o.position.set(x, y, z);
        o.rotation.set(rx, ry, rz, 'YXZ');
        o.scale.set(w, l, l);
        o.updateMatrix();
        leaves.push([o.matrix.clone(), c, stir]);
      };
      const tree = growTree(rng, new THREE.Vector3(ISLAND.x, ISLAND.y + 0.3, ISLAND.z), P.plants ? 6.2 : 5.8);
      const F = P.foliage;
      for (const t of tree.tips) {
        const puff = rng.range(0.55, 0.85);
        for (let i = 0; i < 105; i++) {
          const a = rng.range(0, 6.28), e = Math.asin(rng.range(-0.75, 1)), r = puff * Math.cbrt(rng.range(0.25, 1));
          const [dx, dy, dz] = [Math.cos(a) * Math.cos(e), Math.sin(e) * 0.75, Math.sin(a) * Math.cos(e)];
          const size = rng.range(0.1, 0.19) * F.size;
          // darker towards the heart of each puff
          const c = pick(F.leaf).map((v) => v * (0.45 + 0.55 * (r / puff) ** 2) * (0.8 + 0.25 * dy));
          leaf(t.x + dx * r, t.y + dy * r, t.z + dz * r, rng.range(0.3, 1.7) + e, Math.atan2(dx, dz) + rng.range(-0.6, 0.6), rng.range(-0.8, 0.8), size * 0.8, size, c);
        }
        if (F.fruit && rng.next() < 0.6) for (let k = 0; k < 2; k++) {
          const a = rng.range(0, 6.28);
          const [x, y, z] = [t.x + Math.cos(a) * puff * 0.75, t.y - rng.range(0, 0.4), t.z + Math.sin(a) * puff * 0.75];
          for (let j = 0; j < 5; j++) leaf(x, y - 0.07, z, 0, j * 1.2566, 0, 0.13, 0.15, lin(F.fruit), 0.4); // a few blades back to back make a round fruit
        }
      }
      // tufts round its foot
      for (let i = 0; i < 260; i++) {
        const a = rng.range(0, 6.28), r = 1.85 * Math.sqrt(rng.next());
        leaf(ISLAND.x + Math.cos(a) * r, ISLAND.y + 0.05 + 0.3 * (1 - (r / 1.9) ** 2), ISLAND.z + Math.sin(a) * r, rng.range(-0.5, 0.5), rng.range(0, 6), rng.range(-0.4, 0.4), 0.05, rng.range(0.14, 0.34), pick(['#4c7a28', '#6a9a38', '#3c6a2c']));
      }
      // what the tree has let fall
      for (let i = 0; i < 70; i++) {
        const near = i < 45;
        const a = rng.range(0, 6.28), r = near ? 2.9 + 3.6 * rng.next() ** 1.5 : 0;
        const [x, z] = near ? [ISLAND.x + Math.cos(a) * r, ISLAND.z + Math.sin(a) * r] : [rng.range(-3, 4), rng.range(-7, 6)];
        if (Math.abs(z + 8) < 0.5) continue;
        leaf(x, 0.006, z, -Math.PI / 2 + rng.range(-0.08, 0.08), rng.range(0, 6), 0, 0.075 * F.size, 0.09 * F.size, pick(F.leaf), 1.5);
      }
      if (P.plants) {
        const greens = ['#2f7a3c', '#4c9a44', '#68b04c', '#1f6238'];
        // palms in the corners: long arching ribs with leaflets on both sides
        for (const [x, y0, z, h] of PALMS) {
          const y = y0 + 0.45;
          for (let i = 0; i < 11; i++) {
            const a = i * 2.4 + rng.range(-0.2, 0.2);
            const lift = rng.range(0.5, 1.25);
            const reach = h * rng.range(0.75, 1.1);
            for (let j = 2; j < 17; j++) {
              const t = j / 16;
              const out = Math.sin(t * 1.35) * reach * Math.cos(lift * 0.6);
              const up = (t * 1.5 * lift - t * t * 1.15) * reach;
              const c = pick(greens, 0.15);
              for (const s of [-1, 1]) leaf(x + Math.cos(a) * out, y + up, z + Math.sin(a) * out, 1.15 + t * 0.7, -a + Math.PI / 2 - s * (1.05 - t * 0.6), 0, 0.05 + 0.05 * Math.sin(t * 3.1), h * 0.3 * Math.sin(0.35 + t * 2.4), c, t);
            }
          }
        }
        // creepers hanging from the rims of the roof lights and over the arches
        const strand = (x, y, z, n) => {
          let [px, pz] = [x, z];
          for (let i = 0; i < n; i++) {
            const c = pick(greens);
            for (let k = 0; k < 2; k++) leaf(px, y - i * 0.075, pz, rng.range(2.2, 3), rng.range(0, 6.28), rng.range(-0.5, 0.5), 0.1, 0.13, c, 0.4 + i * 0.05);
            px += rng.range(-0.02, 0.02);
            pz += rng.range(-0.02, 0.02);
          }
        };
        for (const [hall, k] of [[0, 0], [1, 0], [0, 1]]) {
          const [x, z, r] = HALLS[hall].sky[k];
          const from = rng.range(0, 6);
          for (let i = 0; i < 26; i++) {
            const a = from + rng.range(-1, 1) * rng.next() * 2.4;
            strand(x + Math.cos(a) * (r - 0.03), HALLS[hall].h + 0.5, z + Math.sin(a) * (r - 0.03), Math.round(rng.range(8, 26) * (hall ? 1.6 : 1)));
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.5, 0.42, 0.1, 0, 0.5, 0, 0.5, 0.42, 0.1, 0, 1, 0.12, 0, 0.5, 0, 0, 1, 0.12, -0.5, 0.42, 0.1, 0, 0.5, 0, -0.5, 0.42, 0.1, 0, 0, 0, 0, 0.5, 0], 3));
      g.computeVertexNormals();
      const tint = new Float32Array(leaves.length * 4);
      leaves.forEach(([, c, stir], i) => tint.set([...c, stir], i * 4));
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
      const plant = (material) => {
        const mesh = new THREE.InstancedMesh(g, material, leaves.length);
        leaves.forEach(([m], i) => mesh.setMatrixAt(i, m));
        mesh.frustumCulled = false;
        return mesh;
      };
      cast(plant(caster));
      scene.add(plant(shader('BathLeaves', LEAF_VS, LEAF_FS, {}, {}, { side: THREE.DoubleSide })));
      const wood = new THREE.BufferGeometry();
      wood.setAttribute('position', new THREE.Float32BufferAttribute(tree.wood.pos, 3));
      wood.setAttribute('normal', new THREE.Float32BufferAttribute(tree.wood.nor, 3));
      wood.setIndex(tree.wood.idx);
      cast(new THREE.Mesh(wood, caster));
      const bark = new THREE.Mesh(wood, shader('BathBark', PROP_VS, PROP_FS, {}, { uColor: { value: new THREE.Color('#8a7460') }, uWhat: { value: 0 } }, { side: THREE.DoubleSide }));
      bark.frustumCulled = false;
      scene.add(bark);
    }
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(shadow);
    renderer.clear();
    renderer.render(casters, sunCam);
    renderer.setRenderTarget(before);

    const baked = bakeLight(renderer, [over, under], uniforms);

    // --- waves: a handful of slow swells that fit the tile exactly, so it repeats without a seam
    const waveU = { uTime: atmo.uniforms.uTime, uWave: { value: [] }, uSpeed: { value: [] } };
    for (let i = 0; i < WAVE_N; i++) {
      const k = [1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 11][i];
      const a = (i * 2.4 + rng.range(-0.5, 0.5));
      const kx = Math.round(Math.cos(a) * k), kz = Math.round(Math.sin(a) * k);
      const K = (Math.hypot(kx, kz) * Math.PI * 2) / WAVES;
      waveU.uWave.value.push(new THREE.Vector4((kx * Math.PI * 2) / WAVES, (kz * Math.PI * 2) / WAVES, 0.034 / Math.pow(K, 1.25), rng.range(0, 6.28)));
      waveU.uSpeed.value.push(Math.sqrt(9.8 * K) * 0.36);
    }
    const tileable = { type: THREE.HalfFloatType, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, depthBuffer: false };
    const slope = new THREE.WebGLRenderTarget(256, 256, tileable);
    const C = LITE ? 256 : 512;
    const caustics = new THREE.WebGLRenderTarget(C, C, tileable);
    const slopeQuad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: waveU, vertexShader: QUAD_VS, fragmentShader: SLOPE_FS, depthTest: false, depthWrite: false, blending: THREE.NoBlending }));
    const causticScene = new THREE.Scene();
    const sheetGeo = new THREE.PlaneGeometry(1.24, 1.24, LITE ? 88 : 124, LITE ? 88 : 124).translate(0.5, 0.5, 0);
    const sheet = new THREE.Mesh(sheetGeo, new THREE.ShaderMaterial({ uniforms: { ...waveU, uSize: { value: C } }, vertexShader: CAUSTIC_VS, fragmentShader: CAUSTIC_FS, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }));
    sheet.frustumCulled = false;
    causticScene.add(sheet);

    uniforms.uBaked.value = baked.texture;
    uniforms.uSlope.value = slope.texture;
    uniforms.uCaustic.value = caustics.texture;

    // --- the halls
    const pools = P.pool ? { POOLS: 1 } : {};
    const add = (geometry, material, order = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      scene.add(mesh);
      return mesh;
    };
    const hall = add(overGeo, shader('Halls', HALL_VS, HALL_FS, pools, {}, { side: facing }), -2);
    const floor = add(underGeo, shader('Pools', HALL_VS, HALL_FS, { UNDER: 1, ...pools }, {}, { side: facing }), -1);
    hall.onBeforeRender = (r, _, cam) => {
      if (cam !== camera) return; // the mirror image can use the same waves
      const into = r.getRenderTarget();
      const autoClear = r.autoClear;
      r.autoClear = true;
      r.setRenderTarget(slope);
      slopeQuad.render(r);
      r.setRenderTarget(caustics);
      r.render(causticScene, cam);
      r.setRenderTarget(into);
      r.autoClear = autoClear;
    };
    hall.dispose = () => {
      for (const x of [shadow, shadow.depthTexture, baked, slope, caustics, slopeQuad.material, slopeQuad, sheet.material, sheetGeo, caster]) x.dispose();
    };

    // --- sky
    const sky = add(new THREE.SphereGeometry(1, 32, 24), shader('BathSky', `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`, SKY_FS, {}, {}, { side: THREE.BackSide, depthTest: false, depthWrite: false }), -999);
    addUpdater((t, cam) => {
      sky.position.copy(cam.position);
      sky.scale.setScalar(cam.far * 0.5);
      sky.updateMatrixWorld();
    });

    // --- the one thing that is out of place: a ball or a swimming ring, adrift; at night, a lantern
    {
      const what = P.night ? 3 : rng.pick([1, 1, 2]);
      const r = what === 2 ? 0.42 : what === 3 ? 0.24 : 0.3;
      const g = what === 2 ? new THREE.TorusGeometry(r, 0.13, 18, 48) : new THREE.SphereGeometry(r, 40, 28);
      const thing = new THREE.Mesh(g, shader('Adrift', PROP_VS, PROP_FS, {}, { uColor: { value: color(what === 2 ? P.ring : P.ball) }, uWhat: { value: what } }, { side: facing }));
      thing.frustumCulled = false;
      scene.add(thing);
      const a = rng.range(0, 6);
      addUpdater((t) => {
        const narrow = clamp((1 - camera.aspect) / 0.5, 0, 1);
        const x = 0.9 * (1 - narrow) + Math.sin(t * 0.031 + a) * (1.7 - narrow * 0.9);
        const z = 1.6 + Math.sin(t * 0.023 + a * 2) * 2.4;
        const y = (what === 2 ? 0.03 : r * 0.42) + Math.sin(t * 0.9) * 0.012;
        thing.position.set(x, y, z);
        thing.rotation.set((what === 2 ? Math.PI / 2 : 0) + Math.sin(t * 0.8) * 0.05, what === 2 ? Math.sin(t * 0.7 + 1) * 0.05 : t * 0.04, what === 2 ? t * 0.05 : Math.sin(t * 0.6) * 0.06);
        uniforms.uBall.value.set(x, y, z, r);
      });
    }

    // --- the surface of the water: only its reflections, laid over what is already drawn below
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(600, 600), {
      shader: WATER, color: 0x000000, clipBias: 0.001, multisample: 0,
      textureWidth: Math.max(256, Math.floor(size.x * 0.55)), textureHeight: Math.max(256, Math.floor(size.y * 0.55)),
    });
    for (const k in uniforms) water.material.uniforms[k] = uniforms[k];
    water.material.transparent = true;
    water.material.depthWrite = false;
    water.material.blending = THREE.CustomBlending;
    water.material.blendSrc = THREE.OneFactor;
    water.material.blendDst = THREE.OneMinusSrcAlphaFactor;
    water.rotation.x = -Math.PI / 2;
    water.renderOrder = 2;
    scene.add(water);

    const ph = rng.range(0, 6);
    return {
      post: { exposure: 1.0, bloom: [0.2, 0.6, 1.1], vignette: 0.22, grade: P.grade },
      cameraAt(t, pos, target) {
        const narrow = clamp((1 - camera.aspect) / 0.5, 0, 1);
        const x = Math.sin(t * 0.019 + ph) * 1.3 * (1 - narrow * 0.5) + 0.3;
        pos.set(flip * x, 1.75 + Math.sin(t * 0.023) * 0.22, 9.6 + Math.sin(t * 0.014 + ph) * 1.2);
        target.set(flip * (Math.sin(t * 0.016 + 1) * 0.5), 1.75 + Math.sin(t * 0.012) * 0.15, -16);
      },
    };
  },
};
