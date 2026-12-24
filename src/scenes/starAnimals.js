import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { clamp, fbm2, lerp, lin, ridged2, smoothstep } from '../util.js';

// A camp fire on a dark hilltop, under a sky where the constellations have got up and are walking about.
//
// Each animal is a set of tapering limbs posed afresh every frame (pose functions below, in units of
// about one body length, facing +x). One card per animal draws them all as a single soft shape filled
// with star dust; the same joints carry its bright stars and the threads between them.

const LITE = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  deep: {
    zenith: '#050a1e', horizon: '#1c3c68', low: '#3c6c94', band: ['#5c7cd0', '#ffd0a0', '#d06c9c'], bandK: 1.0, body: '#1c4c94', rim: '#a8d4ff', star: '#fff0d8', aurora: 0,
    exposure: 1.15, bloom: [0.6, 0.6, 0.72], grade: { contrast: 1.1, saturation: 1.12, lift: '#03061a' },
  },
  // green curtains low in the north
  aurora: {
    zenith: '#040c1c', horizon: '#0c4454', low: '#2c8c84', band: ['#4c8cc0', '#c8e0d8', '#7c6cc8'], bandK: 0.7, body: '#0c6474', rim: '#a0ffe0', star: '#f0fff4', aurora: 0.85,
    exposure: 1.15, bloom: [0.6, 0.6, 0.72], grade: { contrast: 1.1, saturation: 1.1, lift: '#020a16' },
  },
  // a sky of rose and violet dust
  rose: {
    zenith: '#0e0824', horizon: '#54305c', low: '#a86070', band: ['#8c64d4', '#ffb4b0', '#f06c9c'], bandK: 1.15, body: '#54348c', rim: '#ffc8e8', star: '#fff0e8', aurora: 0,
    exposure: 1.1, bloom: [0.6, 0.6, 0.72], grade: { contrast: 1.1, saturation: 1.1, lift: '#0a0418' },
  },
  // the last hour of the night, a warm line along the hills
  ember: {
    zenith: '#081430', horizon: '#3c5c88', low: '#f09860', band: ['#6484c8', '#ffd8b0', '#c87c8c'], bandK: 0.75, body: '#2c4c84', rim: '#ffd89c', star: '#fff0d0', aurora: 0, lowK: 3.4,
    exposure: 1.1, bloom: [0.6, 0.6, 0.76], grade: { contrast: 1.1, saturation: 1.12, lift: '#060818' },
  },
};

// ------------------------------------------------------------------------------------- the animals
const R = Math.PI / 180;
const go = (p, deg, len) => [p[0] + Math.cos(deg * R) * len, p[1] + Math.sin(deg * R) * len];

// A pose is { prims: [[a, b, ra, rb, layer]], nodes: [[x, y, size]], edges: [[i, j]] }; layer 1 is the far side.
function poser() {
  const out = { prims: [], nodes: [], edges: [] };
  const api = {
    out,
    limb(a, b, ra, rb, layer = 0) { out.prims.push([a, b, ra, rb, layer]); return b; },
    chain(pts, rad, layer = 0) { for (let i = 0; i < pts.length - 1; i++) out.prims.push([pts[i], pts[i + 1], rad[i], rad[i + 1], layer]); },
    star(p, size = 1) { out.nodes.push([p[0], p[1], size]); return out.nodes.length - 1; },
    link(...ids) { for (let i = 0; i < ids.length - 1; i++) out.edges.push([ids[i], ids[i + 1]]); },
  };
  return api;
}

// how the joints of a walking leg turn: s swings, f folds while the foot is in the air
const stride = (ph) => [Math.sin(ph), Math.max(0, Math.cos(ph))];

function fox(t) {
  const k = poser(), w = t * 1.9, bob = 0.012 * Math.sin(w * 2);
  const hip = [-0.42, 0.0 + bob], mid = [-0.04, 0.035 + bob * 0.4], sh = [0.36, 0.02 - bob];
  k.chain([hip, mid, sh], [0.148, 0.128, 0.168]);
  k.limb(sh, [0.46, 0.06 - bob], 0.165, 0.14);
  const head = [0.665, 0.225 - bob + 0.012 * Math.sin(w)], nose = [0.975, 0.115 - bob + 0.02 * Math.sin(w)];
  k.limb([0.45, 0.08], [head[0] - 0.04, head[1] - 0.05], 0.142, 0.122);
  k.limb(head, [head[0] + 0.1, head[1] - 0.035], 0.122, 0.082); k.limb([head[0] + 0.09, head[1] - 0.04], nose, 0.072, 0.018);
  k.limb([head[0] - 0.06, head[1] + 0.06], [head[0] - 0.1, head[1] + 0.31], 0.075, 0.004); k.limb([head[0] + 0.035, head[1] + 0.07], [head[0] + 0.05, head[1] + 0.29], 0.058, 0.004, 1);
  // the brush, streaming behind
  const sw = (a) => 0.05 * Math.sin(w - a * 3);
  const tail = [[-0.52, 0.05 + bob], [-0.68, 0.0 + sw(0.3)], [-0.88, 0.01 + sw(0.7) * 1.4], [-1.1, 0.08 + sw(1.1) * 1.8], [-1.38, 0.25 + sw(1.5) * 2.2]];
  k.chain(tail, [0.055, 0.088, 0.135, 0.128, 0.004]);
  const feet = [];
  [[0, 0], [Math.PI, 1]].forEach(([o, l]) => {
    const [s, f] = stride(w + o), a = [0.36 + (l ? 0.05 : 0), -0.05 - bob], e = go(a, -104 + 27 * s, 0.21), h = go(e, -82 + 29 * s - 52 * f, 0.21), p = go(h, -62 + 25 * s - 62 * f, 0.075);
    k.chain([a, e, h, p], [0.082, 0.047, 0.03, 0.026], l);
    const [s2, f2] = stride(w + o + Math.PI * 1.08), b = [-0.4 + (l ? 0.05 : 0), -0.02 + bob], n = go(b, -66 + 24 * s2, 0.23), q = go(n, -122 + 22 * s2 - 20 * f2, 0.205), r = go(q, -80 + 27 * s2 - 40 * f2, 0.15), z = go(r, -28 + 10 * s2 - 50 * f2, 0.06);
    k.chain([b, n, q, r, z], [0.115, 0.066, 0.034, 0.027, 0.024], l);
    feet.push([e, h, p, n, q, r]);
  });
  const S = (p, z) => k.star(p, z);
  const n0 = S(nose, 0.8), eye = S([head[0] + 0.06, head[1] + 0.02], 1.5), ear = S([head[0] - 0.098, head[1] + 0.295], 0.9), ear2 = S([head[0] + 0.049, head[1] + 0.275], 0.6), nk = S([0.52, 0.17], 0.7), s0 = S([0.38, 0.1], 1.3), m0 = S([-0.04, 0.12], 0.7), h0 = S([-0.42, 0.08], 1.2), ch = S([0.5, -0.05], 0.7), be = S([-0.05, -0.06], 0.5);
  const tl = tail.slice(1).map((p, i) => S(p, [0.6, 0.8, 0.8, 1.4][i]));
  k.link(n0, eye, ear, ear2, eye); k.link(eye, nk, s0, m0, h0, ...tl); k.link(nk, ch, be, h0); k.link(s0, ch);
  feet.forEach((f, l) => { const id = f.map((p, i) => S(p, [0.6, 0.5, 1, 0.7, 0.5, 1][i] * (l ? 0.7 : 1))); k.link(l ? ch : s0, id[0], id[1], id[2]); k.link(h0, id[3], id[4], id[5]); });
  return k.out;
}

function stag(t) {
  const k = poser(), w = t * 1.15, bob = 0.01 * Math.sin(w * 2);
  const hip = [-0.44, 0.05 + bob], mid = [-0.04, 0.02], sh = [0.36, 0.03 - bob];
  k.chain([hip, mid, sh], [0.162, 0.15, 0.186]); k.limb(sh, [0.45, 0.04], 0.182, 0.15);
  const nod = 0.02 * Math.sin(w), head = [0.7, 0.56 + nod], nose = [0.93, 0.425 + nod];
  k.limb([0.44, 0.1], [0.58, 0.36], 0.158, 0.104); k.limb([0.58, 0.36], [head[0] - 0.02, head[1] - 0.01], 0.104, 0.078);
  k.limb(head, nose, 0.076, 0.034);
  k.limb([head[0] - 0.05, head[1] + 0.03], [head[0] - 0.2, head[1] + 0.055], 0.034, 0.006);
  k.limb([-0.57, 0.12], [-0.655, 0.0], 0.04, 0.012);
  // antlers: a sweeping beam with tines on its forward side
  const tips = [], beam = [];
  for (const [dx, l] of [[0, 0], [-0.085, 1]]) {
    const o = [head[0] - 0.03 + dx * 0.4, head[1] + 0.06], P = (x, y) => [o[0] + x + dx, o[1] + y];
    const b = [o, P(-0.09, 0.14), P(-0.17, 0.31), P(-0.15, 0.49), P(-0.04, 0.64)], r = [0.024, 0.021, 0.018, 0.015, 0.004];
    k.chain(b, r, l);
    const t1 = [[P(-0.045, 0.07), P(0.05, 0.1), P(0.115, 0.185)], [P(-0.12, 0.2), P(0.0, 0.245), P(0.065, 0.335)], [P(-0.17, 0.35), P(-0.05, 0.4), P(0.01, 0.5)]];
    for (const q of t1) k.chain(q, [0.017, 0.013, 0.003], l);
    const t2 = [[b[3], P(-0.225, 0.68)], [b[3], P(-0.13, 0.71)], [b[2], P(-0.3, 0.44)]];
    for (const q of t2) k.chain(q, [0.015, 0.003], l);
    beam.push(b); tips.push([...t1.map((q) => q[2]), ...t2.map((q) => q[1])]);
  }
  const feet = [];
  [[0, 0], [Math.PI, 1]].forEach(([o, l]) => {
    const [s, f] = stride(w + o), a = [0.37 + (l ? 0.04 : 0), -0.05], e = go(a, -102 + 19 * s, 0.27), h = go(e, -86 + 21 * s - 50 * f, 0.27), p = go(h, -80 + 19 * s - 56 * f, 0.1), z = go(p, -62 + 10 * s - 40 * f, 0.05);
    k.chain([a, e, h, p, z], [0.098, 0.05, 0.027, 0.022, 0.026], l);
    const [s2, f2] = stride(w + o + Math.PI * 0.55), b = [-0.42 + (l ? 0.04 : 0), 0.0], n = go(b, -72 + 17 * s2, 0.27), q = go(n, -116 + 16 * s2 - 18 * f2, 0.25), r = go(q, -86 + 19 * s2 - 36 * f2, 0.24), y = go(r, -62 + 8 * s2 - 40 * f2, 0.05);
    k.chain([b, n, q, r, y], [0.148, 0.074, 0.034, 0.024, 0.026], l);
    feet.push([e, h, p, n, q, r]);
  });
  const S = (p, z) => k.star(p, z);
  const n0 = S(nose, 0.8), eye = S([head[0] + 0.03, head[1] + 0.012], 1.4), ear = S([head[0] - 0.18, head[1] + 0.055], 0.5), nk = S([0.56, 0.36], 0.8), s0 = S([0.4, 0.14], 1.3), m0 = S([-0.04, 0.14], 0.7), h0 = S([-0.46, 0.14], 1.3), tl = S([-0.65, 0.01], 0.6), ch = S([0.54, 0.04], 0.9), be = S([-0.02, -0.1], 0.6);
  k.link(n0, eye, nk, s0, m0, h0, tl); k.link(eye, ear, nk, ch, be, h0); k.link(s0, ch);
  tips.forEach((q, l) => {
    const b = beam[l].map((p, i) => (i ? S(p, i === 4 ? 1.2 : 0.55) : eye)), e = q.map((p) => S(p, l ? 0.6 : 0.95));
    k.link(...b); k.link(b[1], e[0]); k.link(b[2], e[1]); k.link(b[2], e[5]); k.link(b[2], e[2]); k.link(b[3], e[3]); k.link(b[3], e[4]);
  });
  feet.forEach((f, l) => { const id = f.map((p, i) => S(p, [0.6, 0.5, 1, 0.7, 0.5, 1][i] * (l ? 0.7 : 1))); k.link(l ? ch : s0, id[0], id[1], id[2]); k.link(h0, id[3], id[4], id[5]); });
  return k.out;
}

function whale(t) {
  const k = poser(), w = t * 0.62;
  const amp = (x) => 0.018 + 0.13 * Math.pow(clamp((0.55 - x) / 1.6, 0, 1), 1.7);
  const y = (x) => 0.02 + 0.22 * Math.pow(clamp((-0.35 - x) / 0.75, 0, 1.4), 1.6) + amp(x) * Math.sin(w + x * 2.1);
  const xs = [0.98, 0.8, 0.55, 0.25, -0.08, -0.4, -0.7, -0.96], rad = [0.05, 0.125, 0.185, 0.212, 0.196, 0.142, 0.078, 0.036];
  const sp = xs.map((x) => [x, y(x)]);
  k.chain(sp, rad);
  k.limb([0.9, y(0.9) - 0.07], [0.42, y(0.42) - 0.09], 0.06, 0.155); k.limb([0.42, y(0.42) - 0.09], [-0.05, y(-0.05) - 0.03], 0.155, 0.17);
  k.limb([-0.27, y(-0.27) + 0.13], [-0.41, y(-0.41) + 0.205], 0.05, 0.008);
  // flukes, held a little open to us
  const T = sp[7], fl = 0.12 * Math.sin(w - 2.6);
  const f1 = [T[0] - 0.13, T[1] + 0.12 + fl], f2 = [T[0] - 0.1, T[1] + 0.31 + fl], f3 = [T[0] - 0.2, T[1] + 0.03 + fl], f4 = [T[0] - 0.42, T[1] + 0.09 + fl * 1.2];
  k.chain([T, f1, f2], [0.036, 0.05, 0.004]); k.chain([T, f3, f4], [0.036, 0.052, 0.004]); k.limb(f1, f3, 0.04, 0.04);
  // the long fore fins, rowing slowly
  const fins = [];
  for (const [o, l] of [[0, 0], [-0.5, 1]]) {
    const a = [0.4 + (l ? 0.09 : 0), y(0.4) - 0.13], d = -118 + 20 * Math.sin(w * 0.8 + o), e = go(a, d, 0.24), z = go(e, d - 16 - 12 * Math.cos(w * 0.8 + o), 0.24), q = go(z, d - 34 - 16 * Math.cos(w * 0.8 + o), 0.17);
    k.chain([a, e, z, q], [0.07, 0.062, 0.05, 0.006], l);
    fins.push([a, e, z, q]);
  }
  const S = (p, z) => k.star(p, z);
  const off = (i, r) => [sp[i][0], sp[i][1] + r * rad[i]];
  const top = [1, 2, 3, 4, 5, 6].map((i) => S(off(i, 0.72), [0.8, 0.8, 1.2, 0.8, 0.8, 0.7][i - 1])), nose = S(sp[0], 1), tail = S(T, 1.1), jaw = S([0.72, y(0.72) - 0.13], 0.7), bel = [S([0.4, y(0.4) - 0.2], 0.8), S([0.05, y(0.05) - 0.17], 0.8), S([-0.35, y(-0.35) - 0.1], 0.6)], eye = S([0.68, y(0.68) - 0.035], 1.6);
  k.link(nose, ...top, tail); k.link(nose, jaw, ...bel, top[5]); k.link(nose, eye, jaw); k.link(eye, top[1]); k.link(top[2], bel[0]); k.link(top[3], bel[1]); k.link(top[4], bel[2]);
  const d0 = S([-0.4, y(-0.4) + 0.195], 0.7); k.link(top[3], d0, top[4]);
  const F = [f2, f1, f3, f4].map((p, i) => S(p, [1.3, 0.5, 0.5, 1.3][i])); k.link(tail, F[1], F[0]); k.link(tail, F[2], F[3]);
  fins.forEach((f, l) => { const id = f.map((p, i) => S(p, [0.6, 0.6, 0.6, 1.2][i] * (l ? 0.7 : 1))); k.link(...id); });
  // the pleats of the throat, as fainter threads
  for (let i = 0; i < 3; i++) { const a = S([0.84 - i * 0.03, y(0.84) - 0.08 - i * 0.03], 0.25), b = S([0.24 - i * 0.04, y(0.24) - 0.12 - i * 0.055], 0.25); k.link(a, b); }
  return k.out;
}

function heron(t) {
  const k = poser(), w = t * 1.5, bob = -0.035 * Math.sin(w - 0.5);
  const Y = (v) => v + bob;
  k.limb([-0.24, Y(-0.005)], [0.16, Y(0.03)], 0.055, 0.085); k.limb([0.16, Y(0.03)], [0.25, Y(0.07)], 0.082, 0.05);
  k.limb([-0.2, Y(0)], [-0.42, Y(0.012)], 0.05, 0.022);
  // the neck folded back in an S, then the dagger of the bill
  const neck = [[0.25, Y(0.075)], [0.37, Y(0.075)], [0.41, Y(0.15)], [0.33, Y(0.2)], [0.4, Y(0.265)], [0.5, Y(0.272)]];
  k.chain(neck, [0.05, 0.04, 0.034, 0.032, 0.034, 0.042]);
  k.limb(neck[5], [0.86, Y(0.232)], 0.032, 0.004); k.limb([0.48, Y(0.3)], [0.27, Y(0.335)], 0.014, 0.002);
  const legs = [[-0.3, Y(-0.02)], [-0.66, Y(-0.055)], [-0.98, Y(-0.05)], [-1.06, Y(-0.075)]];
  k.chain(legs, [0.02, 0.014, 0.011, 0.004]);
  const wings = [];
  for (const [o, l] of [[0, 0], [-0.35, 1]]) {
    // up and down: the outer half lags behind the inner
    const a1 = 40 + 47 * Math.sin(w + o) + (l ? 10 : 0), a2 = 48 + 62 * Math.sin(w + o - 0.7) + (l ? 10 : 0);
    const s = [0.12 + (l ? 0.05 : 0), Y(0.075)], u1 = Math.sin(a1 * R), u2 = Math.sin(a2 * R);
    const e = [s[0] + (l ? 0.24 : 0.02), s[1] + 0.34 * u1], v = [e[0] + (l ? 0.14 : -0.14), e[1] + 0.34 * u2 + 0.02];
    k.chain([s, e, v], [0.052, 0.038, 0.026], l);
    // the wing is broadest at the elbow and runs out into long fingers that sweep back
    const tips = [], put = (p, z, ra, rb) => { k.limb(p, z, ra, rb, l); tips.push(z); };
    for (let i = 0; i < 4; i++) { const q = i / 4, p = [lerp(s[0], e[0], q), lerp(s[1], e[1], q)]; put(p, [p[0] - 0.3 - 0.13 * q, p[1] - 0.05 - 0.03 * u1], 0.054, 0.02); }
    for (let i = 0; i < 3; i++) { const q = i / 3, p = [lerp(e[0], v[0], q), lerp(e[1], v[1], q)]; put(p, [p[0] - 0.44 + 0.03 * i, p[1] - 0.05 + 0.13 * u2 * q], 0.052, 0.016); }
    for (let i = 0; i < 5; i++) { const q = i / 4, len = lerp(0.44, 0.4, q), g = lerp(0.3, l ? 1.45 : 1.05, q); put(v, [v[0] - Math.cos(g) * len, v[1] + Math.sin(g) * len * (0.25 + 0.75 * Math.abs(u2)) * (u2 < 0 ? -1 : 1)], 0.032, 0.006); }
    wings.push([s, e, v, ...tips]);
  }
  const S = (p, z) => k.star(p, z);
  const bill = S([0.85, Y(0.232)], 0.9), eye = S([0.515, Y(0.283)], 1.4), n = neck.slice(1, 5).map((p) => S(p, 0.5)), br = S([0.2, Y(0.03)], 1.1), tl = S([-0.4, Y(0.012)], 0.8), kn = S(legs[1], 0.6), ft = S(legs[2], 0.9), cr = S([0.28, Y(0.333)], 0.6);
  k.link(bill, eye, n[3], n[2], n[1], n[0], br, tl); k.link(eye, cr); k.link(br, kn, ft);
  wings.forEach((q, l) => {
    const z = l ? 0.6 : 1, id = [br, S(q[1], z), S(q[2], 1.1 * z)], tp = [3, 5, 7, 9, 10, 12, 14].map((i) => S(q[i], 0.75 * z));
    k.link(...id); k.link(tl, tp[0], tp[1], tp[2], tp[3], tp[4], tp[5], tp[6], id[2]); k.link(id[1], tp[2]); k.link(id[2], tp[4]); k.link(id[2], tp[5]); k.link(id[0], tp[1]);
  });
  return k.out;
}

// where each one is: a0 heading and el height in degrees, k size in degrees per unit, dir which way it goes
const CAST = [
  { pose: whale, a0: 13, el: 28.6, k: 11.4, dir: -1, box: [-1.6, -0.95, 1.2, 0.95], lane: 0, melt: 0.05 },
  { pose: stag, a0: -20, el: 10.4, k: 10.8, dir: 1, box: [-0.95, -1.05, 1.15, 1.5], lane: 1, melt: 0.03 },
  { pose: fox, a0: 17.5, el: 9.4, k: 10.4, dir: 1, box: [-1.55, -0.85, 1.15, 0.75], lane: 1, melt: 0.035 },
  { pose: heron, a0: -26, el: 26.4, k: 7.8, dir: -1, box: [-1.25, -1.05, 1.05, 1.25], lane: 0, melt: 0.022 },
];

const FIRE = [1.7, 0.42, -4.2];

export default {
  id: 'star-animals',
  title: 'Star Animals',
  subtitle: 'Over a small camp fire, the constellations get up and walk',
  swatch: ['#8cc4ff', '#1c1c4c'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['deep', 'aurora', 'rose', 'ember'])];
    atmo.set({ zenith: M.zenith, horizon: M.horizon, ground: M.zenith, skyCurve: 0.5, sunDir: new THREE.Vector3(0.2, -0.3, -1), sunColor: [M.low, 0.3], glow: [0, 8, 0, 1], horizonGlow: 0.0, fog: { density: 0.0004, falloff: 0.002, base: 0, tint: [M.horizon, 0.3] } });
    const fire = { uFire: { value: new THREE.Vector3(...FIRE) }, uFlick: { value: 1 }, uWarm: { value: new THREE.Color(...lin('#ff8c3c', 5.2)) }, uNight: { value: new THREE.Color(...lin(M.rim, 0.055)) }, uLow: { value: new THREE.Color(...lin(M.low)) } };
    addUpdater((t) => { fire.uFlick.value = 1 + 0.11 * Math.sin(t * 7.3) + 0.08 * Math.sin(t * 12.7 + 1) + 0.06 * Math.sin(t * 19.1 + 2); });

    // ----------------------------------------------------------------------------------------- sky
    scene.add(skyDome(atmo, renderer, scene, M, rng));
    scene.add(starField(atmo, rng));
    if (M.aurora) scene.add(auroraCurtain(atmo, M));

    const col = { uBody: { value: new THREE.Color(...lin(M.body)) }, uRim: { value: new THREE.Color(...lin(M.rim)) }, uStarC: { value: new THREE.Color(...lin(M.star)) } };
    const D = 900;
    for (const c of CAST) {
      const p0 = c.pose(0), np = p0.prims.length, nn = p0.nodes.length;
      const P = Array.from({ length: np }, () => new THREE.Vector4()), Q = Array.from({ length: np }, () => new THREE.Vector4()), N = Array.from({ length: nn }, () => new THREE.Vector3());
      const own = { ...atmo.uniforms, ...col, uP: { value: P }, uQ: { value: Q }, uN: { value: N }, uShow: { value: 1 }, uScale: { value: 1 }, uMelt: { value: c.melt }, uSeed: { value: c.el * 3.7 }, uPx: { value: 0.01 } };
      const g = new THREE.Group();
      g.add(bodyCard(own, c.box, np), threads(own, p0.edges, nn), jointStars(own, p0.nodes, nn, rng));
      scene.add(g);
      const ph = c.a0 * 0.7;
      addUpdater((t, cam, h) => {
        const pose = c.pose(t + ph);
        pose.prims.forEach(([a, b, ra, rb, l], i) => { P[i].set(a[0], a[1], b[0] - a[0], b[1] - a[1]); Q[i].set(ra, rb, l, 0); });
        pose.nodes.forEach((n, i) => N[i].set(n[0], n[1], n[2]));
        // the lanes are 104 degrees long; a figure melts away at one end and comes back at the other
        const tall = clamp((1.3 - cam.aspect) / 0.75, 0, 1), span = 52;
        let a = c.a0 + c.dir * t * 0.16;
        a = ((((a + span) % (2 * span)) + 2 * span) % (2 * span)) - span;
        own.uShow.value = 1 - smoothstep(span - 7, span - 0.5, Math.abs(a));
        const az = a * lerp(1, 0.44, tall) * R, el = c.el + 0.7 * Math.sin(t * 0.09 + ph), k = c.k * lerp(1, 0.66, tall);
        const e = el * R, s = D * k * R;
        g.position.set(cam.position.x + Math.sin(az) * Math.cos(e) * D, cam.position.y + Math.sin(e) * D, cam.position.z - Math.cos(az) * Math.cos(e) * D);
        g.lookAt(cam.position);
        g.rotateZ(0.05 * Math.sin(t * 0.11 + ph) * (c.lane ? 0.3 : 1));
        g.scale.set(s * c.dir, s, s);
        own.uPx.value = (2 * Math.tan((cam.fov * R) / 2) * D) / (h * s); // one pixel, in body lengths
        own.uScale.value = h / 720;
      });
    }
    scene.add(meteors(atmo, M));

    // ------------------------------------------------------------------------------------- the land
    const ground = (x, z) => {
      const d = Math.hypot(x * 0.8, z + 1);
      return 0.35 * fbm2(noise, x / 9, z / 9, 3) - 0.0035 * d * d * smoothstep(5, 30, d) - 0.05 * d * smoothstep(9, 26, d);
    };
    scene.add(hill(atmo, fire, ground), ridges(atmo, fire, noise, rng, M), grass(atmo, fire, ground, rng));
    scene.add(camp(atmo, fire, ground, M));
    scene.add(flames(atmo, fire), sparks(atmo, fire, rng), smoke(atmo, fire));
    scene.add(pines(atmo, fire, ground, rng));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, vignette: 0.4, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.3 - camera.aspect) / 0.75, 0, 1);
        pos.set(Math.sin(t * 0.023) * 0.9, 1.95 + 0.12 * Math.sin(t * 0.03), lerp(12.2, 14.5, tall) + Math.sin(t * 0.017) * 0.5);
        const a = Math.sin(t * 0.019) * 0.045, e = lerp(15.2, 14.4, tall) * R + Math.sin(t * 0.013) * 0.012;
        target.set(pos.x + Math.sin(a) * 100, pos.y + Math.tan(e) * 100, pos.z - Math.cos(a) * 100);
      },
    };
  },
};

// The body: every limb at once, melted together, filled with drifting star dust and lit along its edge.
function bodyCard(own, box, count) {
  const [x0, y0, x1, y1] = box, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'StarBody',
    defines: { LIMBS: count },
    uniforms: own,
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec4 uP[LIMBS]; uniform vec4 uQ[LIMBS]; uniform vec3 uBody; uniform vec3 uRim; uniform vec3 uStarC;
      uniform float uShow; uniform float uMelt; uniform float uSeed; uniform float uTime; uniform float uPx;
      varying vec2 vP;
      void main() {
        float near = 1e3, far = 1e3;
        for (int i = 0; i < LIMBS; i++) {
          vec2 q = vP - uP[i].xy, d = uP[i].zw;
          float h = clamp(dot(q, d) / max(dot(d, d), 1e-6), 0.0, 1.0);
          float s = length(q - d * h) - mix(uQ[i].x, uQ[i].y, h);
          if (uQ[i].z > 0.5) far = min(far, s);
          else { float m = max(uMelt - abs(near - s), 0.0) / uMelt; near = min(near, s) - m * m * uMelt * 0.25; }
        }
        float aa = max(uPx, 1e-4);
        float inA = clamp(0.5 - near / aa, 0.0, 1.0), inB = clamp(0.5 - far / aa, 0.0, 1.0) * (1.0 - inA);
        float d = min(near, far);
        // glow outside the edge, a bright rim just inside it, dust within
        float halo = exp(-max(d, 0.0) * 30.0) * 0.12 + exp(-max(d, 0.0) * 8.0) * 0.03;
        float rimA = exp(-max(-near, 0.0) / (0.006 + aa * 1.1)), rimB = exp(-max(-far, 0.0) / (0.005 + aa * 1.1));
        float soft = exp(-max(-near, 0.0) * 17.0);
        vec2 u = vP * 3.0 + uSeed + vec2(-uTime * 0.012, uTime * 0.006);
        float n = dsNoise(u) * 0.5 + dsNoise(u * 2.3 + 4.0) * 0.3 + dsNoise(u * 5.1) * 0.2;
        float lanes = abs(dsNoise(u * 1.6 + n * 1.5) - 0.5) * 2.0;
        // tiny stars inside the body
        vec2 c = vP * 34.0; vec2 id = floor(c); vec2 f = fract(c) - 0.5;
        float r = dsHash12(id + uSeed);
        vec2 o = (vec2(dsHash12(id + 7.0), dsHash12(id + 19.0)) - 0.5) * 0.7;
        float tiny = step(0.72, r) * exp(-dot(f - o, f - o) * 90.0) * (0.4 + 2.2 * (r - 0.72) / 0.28) * (0.6 + 0.4 * sin(uTime * (1.0 + r * 3.0) + r * 80.0));
        float up = clamp(0.5 + vP.y * 0.9, 0.0, 1.0);
        vec3 dust = uBody * (0.16 + 1.5 * n * n * n * 1.6) + uRim * (0.012 + 0.22 * smoothstep(0.5, 0.88, n) + 0.05 * (1.0 - smoothstep(0.0, 0.25, lanes)));
        dust *= 0.8 + 0.45 * up;
        vec3 col = inA * (dust + uRim * (rimA * 0.8 + soft * 0.17) + uStarC * tiny * 1.3)
                 + inB * (dust * 0.42 + uRim * rimB * 0.42)
                 + uRim * halo * (1.0 - inA) * (1.0 - inB * 0.6);
        float edge = 1.0 - inA - inB;
        float a = (inA * 0.86 + inB * 0.62) * uShow;
        gl_FragColor = vec4(col * uShow, a);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1010;
  return mesh;
}

// Threads of light between the stars of a figure.
function threads(own, edges, nn) {
  const pos = [], ids = [], idx = [];
  edges.forEach(([a, b], i) => { for (const [u, v] of [[0, -1], [1, -1], [1, 1], [0, 1]]) { pos.push(u, v, 0); ids.push(a, b); } const k = i * 4; idx.push(k, k + 1, k + 2, k, k + 2, k + 3); });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEnds', new THREE.Float32BufferAttribute(ids, 2));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'StarThreads',
    defines: { NODES: nn },
    uniforms: own,
    vertexShader: /* glsl */ `
      attribute vec2 aEnds; uniform vec3 uN[NODES]; uniform float uPx; varying vec2 vQ; varying float vK;
      void main() {
        vec3 a = uN[int(aEnds.x + 0.5)], b = uN[int(aEnds.y + 0.5)];
        vec2 d = b.xy - a.xy; float l = max(length(d), 1e-4); d /= l;
        float gap = min(0.018, l * 0.2); // stop short of the stars themselves
        vec2 p = mix(a.xy + d * gap, b.xy - d * gap, position.x) + vec2(-d.y, d.x) * position.y * max(0.0032, uPx * 1.5);
        vQ = vec2(position.x, position.y); vK = min(a.z, b.z);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.001, 1.0);
      }`,
    fragmentShader: 'uniform vec3 uRim; uniform float uShow; uniform float uTime; varying vec2 vQ; varying float vK; void main() { float e = max(1.0 - abs(vQ.y), 0.0); float run = 0.75 + 0.25 * sin(vQ.x * 6.0 - uTime * 1.3); gl_FragColor = vec4(uRim * e * (0.30 + 0.35 * min(vK, 1.0)) * run * uShow, 1.0); }',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1011;
  return mesh;
}

// The bright stars at the joints, and the sparks they shed.
function jointStars(own, nodes, nn, rng) {
  const id = [], fall = [];
  nodes.forEach((n, i) => { id.push(i, 0); fall.push(rng.next(), rng.next(), rng.next()); });
  for (let i = 0; i < (LITE ? 26 : 46); i++) { id.push(Math.floor(rng.next() * nn), 1); fall.push(rng.next(), rng.next(), rng.next()); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(fall, 3));
  g.setAttribute('aId', new THREE.Float32BufferAttribute(id, 2));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'JointStars',
    defines: { NODES: nn },
    uniforms: own,
    vertexShader: /* glsl */ `
      attribute vec2 aId; uniform vec3 uN[NODES]; uniform float uTime; uniform float uScale; varying float vA; varying float vBig;
      void main() {
        vec3 n = uN[int(aId.x + 0.5)];
        vec2 p = n.xy; float s;
        if (aId.y < 0.5) {
          s = (7.0 + 15.0 * n.z) * (0.86 + 0.14 * sin(uTime * (1.2 + position.x * 2.0) + position.y * 40.0));
          vA = min(0.45 + 0.8 * n.z, 1.7); vBig = 1.0;
        } else {
          float t = fract(uTime * (0.035 + 0.04 * position.x) + position.y);
          p += vec2(-0.12 - 0.35 * position.z, 0.0) * t + vec2(0.0, -0.75) * t * t + 0.03 * vec2(sin(t * 9.0 + position.x * 30.0), 0.0);
          s = (3.0 + 4.0 * position.z) * (1.0 - 0.5 * t); vA = smoothstep(0.0, 0.06, t) * (1.0 - t) * (1.0 - t) * 0.9; vBig = 0.0;
        }
        gl_PointSize = max(s * uScale, 1.5);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.002, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uStarC; uniform vec3 uRim; uniform float uShow; varying float vA; varying float vBig;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q), e = max(1.0 - r, 0.0);
        float core = exp(-r * r * 38.0) * 2.6 + e * e * e * 0.34;
        float ray = max(exp(-abs(q.x) * 26.0), exp(-abs(q.y) * 26.0)) * e * e * 0.8 * vBig;
        gl_FragColor = vec4((mix(uRim, uStarC, exp(-r * 4.0)) * (core + ray)) * vA * uShow, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1012;
  return mesh;
}

// The Milky Way is worked out once into a wide picture (heading across, height up).
function skyDome(atmo, renderer, scene, M, rng) {
  const W = LITE ? 1536 : 2560, H = W / 4;
  const rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const axis = new THREE.Vector3(0.62, 0.6, 0.5).normalize();
  const bake = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { uAxis: { value: axis }, uSeed: { value: rng.range(0, 40) }, uA: { value: new THREE.Color(...lin(M.band[0])) }, uB: { value: new THREE.Color(...lin(M.band[1])) }, uC: { value: new THREE.Color(...lin(M.band[2])) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uAxis; uniform float uSeed; uniform vec3 uA; uniform vec3 uB; uniform vec3 uC; varying vec2 vUv;
      float fb(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 7; i++) { v += a * dsNoise3(p); p = p * 2.07 + 1.7; a *= 0.52; } return v; }
      void main() {
        float az = (vUv.x - 0.5) * 3.4907, el = vUv.y * 1.5708 - 0.0873; // 200 degrees wide
        vec3 rd = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
        vec3 q = rd * 3.0 + uSeed;
        vec3 w = vec3(fb(q), fb(q + 9.0), fb(q + 21.0)) - 0.5;
        float across = dot(rd, uAxis) + 0.16 * w.x;
        float along = dot(rd, normalize(cross(uAxis, vec3(0.0, 1.0, 0.0))));
        float bulge = exp(-(along - 0.12) * (along - 0.12) * 4.4);
        float band = exp(-across * across * mix(22.0, 11.0, bulge));
        float cloud = fb(rd * 6.0 + w * 1.4 + uSeed);
        float fine = fb(rd * 17.0 + w * 3.0 + uSeed + 5.0);
        // dark lanes, thickest along the middle
        float dustn = fb(rd * 5.0 + w * 2.6 + uSeed + 13.0) * 0.65 + fb(rd * 14.0 + w * 3.0 + 40.0) * 0.35;
        float mid = across + 0.02;
        float dust = smoothstep(0.44, 0.60, dustn + 0.13 * exp(-mid * mid * 120.0)) * exp(-mid * mid * 34.0);
        float glow = band * (0.18 + 1.6 * smoothstep(0.3, 0.75, cloud * 0.6 + fine * 0.4)) * (0.6 + 1.0 * bulge);
        vec3 c = mix(uA, uB, clamp(bulge * 0.75 + (cloud - 0.5) * 1.3 + 0.15, 0.0, 1.0)) * glow;
        // rose clouds of hydrogen strung along it
        float h2 = smoothstep(0.55, 0.8, fb(rd * 11.0 + w * 1.5 + uSeed + 77.0)) * band * (0.4 + fine);
        c += uC * h2 * 0.6;
        c *= 1.0 - 0.88 * dust;
        // grains too fine to be stars of their own
        float gr = dsHash12(floor(gl_FragCoord.xy)); c += glow * vec3(0.9, 0.95, 1.0) * pow(gr, 26.0) * 0.9 * (1.0 - 0.8 * dust);
        c += uA * 0.05 * fb(rd * 2.4 + 60.0);
        gl_FragColor = vec4(sqrt(clamp(c * 0.42, 0.0, 1.0)), 1.0);
      }`,
    depthTest: false,
  }));
  const before = renderer.getRenderTarget(), tone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(rt);
  bake.render(renderer);
  renderer.setRenderTarget(before);
  renderer.toneMapping = tone;
  bake.material.dispose();
  bake.dispose();
  const keep = new THREE.Object3D();
  keep.dispose = () => rt.dispose();
  scene.add(keep);
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(6000, 48, 24), new THREE.ShaderMaterial({
    name: 'StorySky',
    uniforms: { ...atmo.uniforms, uSky: { value: rt.texture }, uLow: { value: new THREE.Color(...lin(M.low)) }, uBand: { value: M.bandK }, uLowK: { value: M.lowK ?? 1 } },
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    vertexShader: 'varying vec3 vD; void main() { vD = position; vec4 mv = vec4(mat3(viewMatrix) * position, 1.0); gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform sampler2D uSky; uniform vec3 uLow; uniform float uLowK; uniform float uBand; varying vec3 vD;
      void main() {
        vec3 rd = normalize(vD);
        float el = asin(clamp(rd.y, -0.9999, 0.9999)), az = atan(rd.x, -rd.z + 1e-6);
        vec3 col = mix(uZenith, uHorizon, exp(-max(rd.y, 0.0) * 4.2));
        col += uLow * exp(-max(rd.y, 0.0) * 13.0) * uLowK * (0.16 + 0.22 * exp(-(az - 0.35) * (az - 0.35) * 1.6));
        vec2 uv = vec2(az / 3.4907 + 0.5, (el + 0.0873) / 1.5708);
        vec3 m = textureLod(uSky, clamp(uv, 0.001, 0.999), 0.0).rgb;
        col += m * m * uBand * 1.7 * smoothstep(0.0, 0.2, rd.y);
        col += (dsHash12(gl_FragCoord.xy) - 0.5) * 0.004;
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  return mesh;
}

function starField(atmo, rng) {
  const n = LITE ? 2600 : 4600, pos = [], info = [], axis = new THREE.Vector3(0.62, 0.6, 0.5).normalize(), v = new THREE.Vector3();
  while (pos.length < n * 3) {
    const az = rng.range(-1.6, 1.6), y = rng.range(-0.02, 0.98), c = Math.sqrt(1 - y * y);
    v.set(Math.sin(az) * c, y, -Math.cos(az) * c);
    const a = v.dot(axis);
    if (rng.next() > 0.3 + 0.7 * Math.exp(-a * a * 10)) continue;
    pos.push(v.x * 5000, v.y * 5000, v.z * 5000);
    info.push(Math.pow(rng.next(), 9), rng.next(), rng.next());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aS', new THREE.Float32BufferAttribute(info, 3));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'StoryStars',
    uniforms: { ...atmo.uniforms, uH: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 aS; uniform float uTime; uniform float uH; varying vec3 vC; varying float vR;
      void main() {
        vec4 mv = vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = projectionMatrix * mv; gl_Position.z = gl_Position.w * 0.99998;
        float tw = 0.72 + 0.28 * sin(uTime * (1.0 + aS.y * 4.0) + aS.z * 60.0);
        gl_PointSize = (1.9 + 7.5 * aS.x) * uH; vR = step(0.25, aS.x);
        vC = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.82, 0.62), aS.z) * (0.34 + 2.1 * aS.x + 0.35 * aS.y * aS.y) * tw * smoothstep(0.0, 700.0, position.y);
      }`,
    fragmentShader: 'varying vec3 vC; varying float vR; void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); float e = max(1.0 - sqrt(r), 0.0); gl_FragColor = vec4(vC * (exp(-r * mix(3.0, 16.0, vR)) + vR * 0.25 * e * e), 1.0); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.onBeforeRender = (r) => { mesh.material.uniforms.uH.value = Math.max(1, (r.getRenderTarget()?.height ?? r.domElement.height) / 720); };
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001;
  return mesh;
}

function auroraCurtain(atmo, M) {
  const g = new THREE.PlaneGeometry(1, 1, 160, 1), group = new THREE.Group();
  for (const [k, r, h, y] of [[0, 3600, 1500, 120], [1, 4300, 2100, 200]]) {
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      name: 'Curtain',
      uniforms: { ...atmo.uniforms, uK: { value: new THREE.Vector4(k, r, h, y) }, uGain: { value: M.aurora } },
      vertexShader: /* glsl */ `
        uniform vec4 uK; uniform float uTime; varying vec2 vQ; varying float vA;
        void main() {
          float a = position.x * 2.6 + (uK.x > 0.5 ? 0.35 : -0.2);
          float r = uK.y * (1.0 + 0.16 * sin(a * 3.1 + uTime * 0.05 + uK.x * 2.0) + 0.06 * sin(a * 9.0 - uTime * 0.09));
          a += 0.05 * sin(a * 7.0 + uTime * 0.07);
          vQ = vec2(a, position.y + 0.5); vA = 1.0 - smoothstep(0.7, 1.25, abs(a));
          vec3 p = vec3(sin(a) * r, uK.w + (position.y + 0.5) * uK.z + 160.0 * sin(a * 2.3 + uTime * 0.04), -cos(a) * r);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + /* glsl */ `
        uniform float uTime; uniform vec4 uK; uniform float uGain; varying vec2 vQ; varying float vA;
        void main() {
          float rays = 0.25 + 0.75 * pow(max(dsNoise(vec2(vQ.x * 30.0 + uTime * 0.12, uK.x * 7.0)) * 0.6 + dsNoise(vec2(vQ.x * 85.0 - uTime * 0.2, 3.0)) * 0.4, 1e-3), 1.6);
          float body = smoothstep(0.0, 0.07, vQ.y) * pow(max(1.0 - vQ.y, 0.0), 1.7) * (0.4 + 0.9 * dsNoise(vec2(vQ.x * 3.0 - uTime * 0.05, 9.0 + uK.x)));
          vec3 c = mix(vec3(0.10, 1.0, 0.55), vec3(0.42, 0.28, 1.0), smoothstep(0.12, 0.75, vQ.y));
          gl_FragColor = vec4(c * rays * body * vA * uGain * (uK.x > 0.5 ? 0.35 : 0.55), 1.0);
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }));
    mesh.frustumCulled = false;
    mesh.renderOrder = 1002;
    group.add(mesh);
  }
  return group;
}

// Now and then one lets a star fall.
function meteors(atmo, M) {
  const pos = [], k = [], idx = [];
  for (let i = 0; i < 3; i++) { for (const [u, v] of [[0, -1], [1, -1], [1, 1], [0, 1]]) { pos.push(u, v, 0); k.push(i); } idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aK', new THREE.Float32BufferAttribute(k, 1));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'FallingStars',
    uniforms: { ...atmo.uniforms, uC: { value: new THREE.Color(...lin(M.star, 2.2)) } },
    vertexShader: NOISE_GLSL + /* glsl */ `
      attribute float aK; uniform float uTime; varying vec2 vQ; varying float vA;
      vec3 at(vec2 e) { return vec3(sin(e.x) * cos(e.y), sin(e.y), -cos(e.x) * cos(e.y)) * 4000.0; }
      void main() {
        float per = 9.0 + aK * 4.3, c = (uTime + aK * 3.7 + 4.0) / per, n = floor(c), t = fract(c) * per / 1.5; // each falls for a second and a half
        float h1 = dsHash12(vec2(n, aK + 1.0)), h2 = dsHash12(vec2(n, aK + 5.0)), h3 = dsHash12(vec2(n, aK + 9.0));
        vec2 from = vec2((h1 - 0.5) * 1.3, 0.42 + 0.26 * h2), dir = vec2((h3 - 0.5) * 0.9, -0.28);
        float a = clamp(t, 0.0, 1.0), b = clamp(t - 0.35, 0.0, 1.0);
        vec3 p = at(from + dir * a), q = at(from + dir * b), P = mix(q, p, position.x);
        vec4 vp = vec4(mat3(viewMatrix) * p, 1.0), vq = vec4(mat3(viewMatrix) * q, 1.0), mv = vec4(mat3(viewMatrix) * P, 1.0);
        vec2 d = vp.xy - vq.xy; d /= max(length(d), 1e-3);
        mv.xy += vec2(-d.y, d.x) * position.y * 7.0 * position.x;
        vQ = position.xy; vA = step(t, 1.35) * sin(3.14159 * clamp(t / 1.35, 0.0, 1.0));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: 'uniform vec3 uC; varying vec2 vQ; varying float vA; void main() { float e = max(1.0 - abs(vQ.y), 0.0); gl_FragColor = vec4(uC * e * vQ.x * vQ.x * vA, 1.0); }',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1003;
  return mesh;
}

// -------------------------------------------------------------------------------------- the hilltop
const FIRELIT = /* glsl */ `
  uniform vec3 uFire; uniform float uFlick; uniform vec3 uWarm; uniform vec3 uNight; uniform vec3 uLow;
  vec3 firelight(vec3 p, vec3 n, float wrap) {
    vec3 d = uFire + vec3(0.0, 0.35, 0.0) - p; float r = max(length(d), 0.05);
    return uWarm * uFlick * clamp(dot(n, d) / r * (1.0 - wrap) + wrap, 0.0, 1.0) / (1.0 + 0.55 * r * r);
  }`;

function hill(atmo, fire, ground) {
  const S = 120, N = 90, pos = [], idx = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= S; i++) {
    const a = lerp(-1.5, 1.5, i / S), r = 0.4 + 60 * Math.pow(j / N, 1.8), x = Math.sin(a) * r, z = 14 - Math.cos(a) * r;
    pos.push(x, ground(x, z), z);
    if (j < N && i < S) { const k = j * (S + 1) + i; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'CampHill',
    uniforms: { ...atmo.uniforms, ...fire },
    vertexShader: 'varying vec3 vW; varying vec3 vN; void main() { vW = position; vN = normal; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + 'uniform float uTime;' + FIRELIT + /* glsl */ `
      varying vec3 vW; varying vec3 vN;
      void main() {
        vec3 N = normalize(vN);
        float n = dsNoise(vW.xz * 1.7) * 0.5 + dsNoise(vW.xz * 6.0) * 0.3 + dsNoise(vW.xz * 22.0) * 0.2;
        float hearth = 1.0 - smoothstep(0.7, 1.6, length(vW.xz - uFire.xz) + 0.5 * (n - 0.5));
        vec3 alb = mix(mix(vec3(0.035, 0.05, 0.02), vec3(0.13, 0.14, 0.05), n), vec3(0.06, 0.045, 0.035), hearth);
        vec3 b = normalize(N + vec3(dsNoise(vW.xz * 9.0) - 0.5, 0.0, dsNoise(vW.xz * 9.0 + 9.0) - 0.5) * 0.9);
        vec3 col = alb * (firelight(vW, b, 0.12) + uNight * (0.6 + 0.6 * n) * 2.2);
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// Hills beyond the valley, one behind the other, each a little bluer, with mist lying between them.
function ridges(atmo, fire, noise, rng, M) {
  const pos = [], info = [], idx = [], L = 5, S = 260;
  for (let l = 0; l < L; l++) {
    const r = [120, 260, 560, 1200, 2600][l], o = rng.range(0, 60), base = pos.length / 3;
    for (let i = 0; i <= S; i++) {
      const a = lerp(-1.4, 1.4, i / S), x = Math.sin(a) * r, z = -Math.cos(a) * r;
      const h = r * ([-0.095, -0.052, -0.02, 0.006, 0.022][l] + [0.05, 0.05, 0.05, 0.055, 0.07][l] * (0.5 + 0.62 * fbm2(noise, a * (5 + l * 1.6) + o, l * 9, 6, 0.46) + (l > 2 ? 0.35 * ridged2(noise, a * 3.1 + o, l * 7, 6) : 0)));
      pos.push(x, h, z, x, -r * 0.4, z); info.push(l / (L - 1), 0, h, l / (L - 1), 1, h);
      if (i < S) { const k = base + i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aL', new THREE.Float32BufferAttribute(info, 3));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'NightRidges',
    uniforms: { ...atmo.uniforms, ...fire, uLowK: { value: M.lowK ?? 1 } },
    side: THREE.DoubleSide,
    vertexShader: 'attribute vec3 aL; varying vec3 vL; varying vec3 vW; void main() { vL = aL; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uLow; uniform float uLowK; uniform float uTime; varying vec3 vL; varying vec3 vW;
      void main() {
        float far = vL.x, r = length(vW.xz);
        float drop = (vL.z - vW.y) / r;
        vec3 col = mix(uZenith * 0.35, uHorizon * 0.42, far * 0.8);
        float mist = smoothstep(0.004, 0.07, drop) * (0.35 + 0.65 * dsNoise(vec2(atan(vW.x, -vW.z + 1e-4) * 9.0 + uTime * 0.01, vL.x * 9.0)));
        col = mix(col, uHorizon * 0.62 + uLow * 0.08 * uLowK, mist * (0.35 + 0.5 * far));
        // a hamlet far below, a few lights still on
        if (vL.x > 0.2 && vL.x < 0.6) {
          vec2 q = vec2(atan(vW.x, -vW.z + 1e-4) * 420.0, vW.y / r * 420.0), id = floor(q), f = fract(q) - 0.5;
          float h = dsHash12(id + vL.x * 50.0), z = dsNoise(id * 0.07 + 3.0);
          col += vec3(1.0, 0.62, 0.28) * step(0.95, h) * smoothstep(0.76, 0.84, z) * exp(-dot(f, f) * 26.0) * 1.3 * smoothstep(0.006, 0.014, drop);
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

function grass(atmo, fire, ground, rng) {
  const n = LITE ? 5000 : 11000, g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -0.7, 0.45, 0, 0.7, 0.45, 0, 0, 1, 0], 3));
  g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
  const A = new Float32Array(n * 4), B = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = rng.range(-1.15, 1.15), r = 3.2 + 30 * Math.pow(rng.next(), 1.35), x = Math.sin(a) * r, z = 14 - Math.cos(a) * r, d = Math.hypot(x - FIRE[0], z - FIRE[2]);
    const h = rng.range(0.14, 0.42) * smoothstep(0.9, 2.6, d) * (1 + 0.6 * Math.max(0, Math.sin(x * 1.3 + z)));
    A.set([x, ground(x, z) - 0.02, z, h], i * 4); B.set([rng.range(-0.5, 0.5), rng.next(), rng.range(-0.4, 0.4)], i * 3);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(B, 3));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'NightGrass',
    uniforms: { ...atmo.uniforms, ...fire },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aA; attribute vec3 aB; uniform float uTime; varying vec3 vW; varying float vT; varying float vS;
      void main() {
        float y = position.y, h = aA.w;
        vec3 p = aA.xyz + vec3(position.x * 0.011 * (1.0 - 0.6 * y), y * h, 0.0);
        float gust = sin(uTime * 1.1 + aA.x * 0.7 + aA.z * 0.4) * 0.6 + sin(uTime * 2.3 + aA.x * 2.0) * 0.25;
        p.xz += (aB.xz * 0.9 + vec2(0.24, 0.08) * gust) * h * y * y;
        vW = p; vT = y; vS = aB.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'uniform float uTime;' + FIRELIT + /* glsl */ `
      varying vec3 vW; varying float vT; varying float vS;
      void main() {
        vec3 alb = mix(vec3(0.05, 0.065, 0.022), vec3(0.22, 0.21, 0.08), vS) * (0.25 + 0.9 * vT);
        gl_FragColor = vec4(max(alb, 0.0) * (firelight(vW, vec3(0.0, 1.0, 0.0), 0.75) * 0.9 + uNight * 2.4), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// The tent, the logs, two friends and a dog, all looking up.
function camp(atmo, fire, ground, M) {
  const b = builder();
  const wool = lin('#a8482c'), wool2 = lin('#3c5c84'), hair = lin('#2c1c14'), hair2 = lin('#6c4424'), skin = lin('#c88c64'), bark = lin('#4c3424'), cut = lin('#c49c68'), stone = lin('#6c665e'), cloth = lin('#d8a868'), coat = lin('#b47c44');
  const y = (x, z) => ground(x, z);
  const [fx, , fz] = FIRE, fy = y(fx, fz);
  for (let i = 0; i < 11; i++) { const a = (i / 11) * 6.283, x = fx + Math.cos(a) * 0.72, z = fz + Math.sin(a) * 0.72, s = 0.13 + 0.05 * Math.sin(i * 5); b.at(x, fy + 0.04, z, i).lathe(0, 0, 0, [[0.02, -0.08], [s, 0], [s * 0.8, s * 0.7], [0.02, s]], 7, stone, 1); }
  b.home();
  for (let i = 0; i < 6; i++) { const a = i * 1.05 + 0.3; b.rod([[fx + Math.cos(a) * 0.5, fy + 0.05, fz + Math.sin(a) * 0.5], [fx - Math.cos(a) * 0.05, fy + 0.52, fz - Math.sin(a) * 0.05]], 0.05, bark, 1, 0, 6); }
  // a log to sit on
  b.rod([[-1.95, y(-1.9, -1.6) + 0.2, -1.75], [0.55, y(0.5, -1.6) + 0.2, -1.35]], 0.2, bark, 1, 0, 10); b.rod([[-1.99, y(-1.9, -1.6) + 0.2, -1.757], [-1.95, y(-1.9, -1.6) + 0.2, -1.75]], 0.185, cut, 1, 0, 10);
  // someone seated: back to us, knees up, face lifted to the sky
  const sit = (x, z, k, coatC, hairC, lean) => {
    const g0 = y(x, z) + 0.36;
    b.at(x, g0, z, 0, -0.08, lean).lathe(0, 0, 0, [[0.02, -0.06], [0.25 * k, -0.02], [0.27 * k, 0.12 * k], [0.215 * k, 0.36 * k], [0.225 * k, 0.5 * k], [0.13 * k, 0.6 * k], [0.06 * k, 0.65 * k]], 14, coatC, 1);
    for (const s of [-1, 1]) { b.rod([[s * 0.2 * k, 0.5 * k, 0], [s * 0.27 * k, 0.25 * k, -0.06], [s * 0.12 * k, 0.12 * k, -0.3 * k]], 0.062 * k, coatC, 1, 0, 8); b.rod([[s * 0.11 * k, 0.05, -0.05], [s * 0.13 * k, 0.12 * k, -0.42 * k], [s * 0.13 * k, -0.3 * k, -0.48 * k]], 0.075 * k, lin('#2c3444'), 1, 0, 8); }
    b.at(x + Math.sin(-lean) * 0.75 * k, g0 + 0.76 * k, z + 0.03, 0, 0.42, lean).lathe(0, 0, 0, [[0.01, -0.13 * k], [0.09 * k, -0.1 * k], [0.125 * k, 0], [0.105 * k, 0.08 * k], [0.01, 0.13 * k]], 14, hairC, 1);
    b.lathe(0, -0.02, -0.035 * k, [[0.01, -0.12 * k], [0.09 * k, -0.07 * k], [0.105 * k, 0.0], [0.01, 0.09 * k]], 12, skin, 1);
    b.home();
  };
  sit(-1.25, -1.55, 1.05, wool, hair, -0.05); sit(-0.55, -1.42, 0.8, wool2, hair2, 0.1);
  // the dog, sitting beside them
  { const x = 3.0, z = -2.3, g0 = y(x, z); b.at(x, g0, z, 0.55).lathe(0, 0, 0.05, [[0.02, 0], [0.18, 0.05], [0.17, 0.2], [0.1, 0.44], [0.075, 0.56]], 12, coat, 1); b.rod([[0, 0.4, -0.05], [0, 0.08, -0.18]], 0.045, coat, 1, 0, 6); b.lathe(0, 0.64, -0.03, [[0.01, -0.09], [0.085, -0.04], [0.09, 0.03], [0.01, 0.1]], 10, coat, 1); b.rod([[0, 0.65, -0.08], [0, 0.72, -0.24]], 0.04, coat, 1, 0, 6); for (const s of [-1, 1]) b.rod([[s * 0.05, 0.7, 0], [s * 0.085, 0.82, 0.02]], 0.028, coat, 1, 0, 5); b.rod([[0, 0.08, 0.2], [0.18, 0.06, 0.36], [0.34, 0.12, 0.36]], 0.035, coat, 1, 0, 6); b.home(); }
  // the tent, a lantern alight inside it
  {
    const x = 6.2, z = -5.4, g0 = y(x, z) - 0.05; b.at(x, g0, z, -0.55);
    const W = 1.35, H = 1.75, L2 = 1.6, F = [[-W, 0, L2], [W, 0, L2], [0, H, L2 * 0.92], [-W, 0, -L2], [W, 0, -L2], [0, H * 0.94, -L2 * 0.92]], n = 8;
    const side = (s) => { for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const p = (u, v) => { const a = F[s > 0 ? 1 : 0], c = F[s > 0 ? 4 : 3], t0 = F[2], t1 = F[5]; const B = [lerp(a[0], c[0], u), 0, lerp(a[2], c[2], u)], T = [0, lerp(t0[1], t1[1], u) - 0.12 * Math.sin(u * 3.14159), lerp(t0[2], t1[2], u)]; const sag = -0.13 * Math.sin(v * 3.14159) * Math.sin(u * 3.14159) * s; return [lerp(B[0], T[0], v) + sag, lerp(B[1], T[1], v), lerp(B[2], T[2], v)]; }; const q = [p(i / n, j / n), p((i + 1) / n, j / n), p((i + 1) / n, (j + 1) / n), p(i / n, (j + 1) / n)]; b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), cloth, 2); } };
    side(1); side(-1);
    b.quad(F[0], [-0.1, 0, L2 + 0.05], F[2], F[2], cloth, 2); b.quad([0.55, 0, L2 + 0.25], F[1], F[2], F[2], cloth, 2); b.quad([-0.1, 0, L2 - 0.02], [0.55, 0, L2 - 0.02], F[2], F[2], lin('#ffc470'), 3, 1); b.quad(F[4], F[3], F[5], F[5], cloth, 2);
    b.rod([[0, H, L2 * 0.92], [0.2, 0, L2 + 1.3]], 0.012, bark, 1, 0, 3); b.rod([[0, H, L2 * 0.92], [0, H + 0.14, L2 * 0.92]], 0.03, bark, 1, 0, 4);
    b.home();
  }
  const mesh = new THREE.Mesh(b.geometry(), new THREE.ShaderMaterial({
    name: 'Camp',
    uniforms: { ...atmo.uniforms, ...fire },
    side: THREE.DoubleSide,
    vertexShader: 'attribute vec3 color; attribute vec2 aInfo; varying vec3 vC; varying vec2 vI; varying vec3 vN; varying vec3 vW; void main() { vC = color; vI = aInfo; vN = normal; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + 'uniform float uTime;' + FIRELIT + /* glsl */ `
      varying vec3 vC; varying vec2 vI; varying vec3 vN; varying vec3 vW;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(vW - cameraPosition);
        vec3 alb = max(vC, 0.0) * (0.75 + 0.5 * dsNoise3(vW * 14.0));
        vec3 col = alb * (firelight(vW, N, 0.03) * 1.5 + uNight * (2.0 + 1.6 * N.y));
        float rim = pow(clamp(1.0 + dot(V, N), 0.0, 1.0), 2.5);
        col += (alb + 0.02) * firelight(vW, normalize(N + vec3(0.0, 0.3, 0.0)), 0.35) * rim * 1.6 + alb * uNight * rim * 6.0;
        if (vI.x > 1.5 && vI.x < 2.5) { vec3 lamp = vec3(6.2, vW.y * 0.35 + 0.1, -5.4); float r = length(vW - lamp); col += vC * vec3(1.0, 0.5, 0.18) * (0.95 / (0.35 + r * r)) * (0.8 + 0.3 * dsNoise3(vW * 5.0)); }
        if (vI.x > 2.5) col = vec3(1.0, 0.56, 0.2) * 1.7;
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

function flames(atmo, fire) {
  const g = new THREE.BufferGeometry(), pos = [], k = [], idx = [];
  for (let i = 0; i < 3; i++) { for (const [u, v] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { pos.push(u, v, 0); k.push(i); } idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aK', new THREE.Float32BufferAttribute(k, 1));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'CampFire',
    uniforms: { ...atmo.uniforms, ...fire },
    vertexShader: /* glsl */ `
      attribute float aK; uniform vec3 uFire; varying vec2 vQ; varying float vK;
      void main() {
        vec3 r = vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]); r /= max(length(r), 1e-3);
        vec3 p = uFire + vec3((aK - 1.0) * 0.16, -0.42, (aK - 1.0) * 0.12) + r * position.x * 0.62 + vec3(0.0, position.y * (1.75 - 0.25 * abs(aK - 1.0)), 0.0);
        vQ = position.xy; vK = aK; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform float uTime; varying vec2 vQ; varying float vK;
      void main() {
        float t = uTime * 1.5 + vK * 11.0;
        vec2 q = vQ; q.x += (dsNoise(vec2(q.y * 2.4 - t * 1.3, vK * 5.0)) - 0.5) * 0.9 * q.y;
        float n = dsNoise(vec2(q.x * 3.2 + vK * 9.0, q.y * 2.6 - t * 1.7)) * 0.62 + dsNoise(vec2(q.x * 7.0, q.y * 5.5 - t * 2.7)) * 0.38;
        float w = 0.62 * pow(max(1.0 - q.y, 0.0), 0.75) * smoothstep(-0.05, 0.16, q.y);
        float f = w - abs(q.x) + (n - 0.52) * 0.75 * (0.25 + q.y);
        float a = smoothstep(0.0, 0.24, f) * smoothstep(1.0, 0.75, q.y);
        vec3 c = mix(vec3(1.0, 0.16, 0.02), vec3(1.0, 0.62, 0.16), smoothstep(0.05, 0.4, f));
        c = mix(c, vec3(1.0, 0.9, 0.55), smoothstep(0.34, 0.62, f));
        gl_FragColor = vec4(c * a * 1.25, 1.0);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1020;
  return mesh;
}

function sparks(atmo, fire, rng) {
  const n = 70, p = [];
  for (let i = 0; i < n; i++) p.push(rng.next(), rng.next(), rng.next());
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'FireSparks',
    uniforms: { ...atmo.uniforms, ...fire, uH: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform vec3 uFire; uniform float uTime; uniform float uH; varying float vA;
      void main() {
        float t = fract(uTime * (0.07 + 0.09 * position.x) + position.y), h = 6.5 * t;
        vec3 p = uFire + vec3(sin(h * 1.4 + position.z * 30.0 + uTime * 0.4) * (0.1 + 0.16 * h) + (position.z - 0.5) * 0.5 + 0.1 * h, 0.1 + h * (0.6 + 0.6 * position.x), cos(h * 1.1 + position.x * 20.0) * (0.1 + 0.12 * h));
        vA = smoothstep(0.0, 0.05, t) * (1.0 - t) * (0.6 + 0.4 * sin(uTime * 17.0 * position.z + position.x * 50.0));
        vec4 mv = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = max(uH * 40.0 * (0.5 + position.z) / max(-mv.z, 1.0), 1.5);
      }`,
    fragmentShader: 'varying float vA; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float e = max(1.0 - d, 0.0); gl_FragColor = vec4(vec3(1.0, 0.42, 0.10) * e * e * vA * 3.2, 1.0); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.onBeforeRender = (r) => { mesh.material.uniforms.uH.value = (r.getRenderTarget()?.height ?? r.domElement.height) / 720; };
  mesh.frustumCulled = false;
  mesh.renderOrder = 1021;
  return mesh;
}

function smoke(atmo, fire) {
  const n = 12, quad = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry(), a = new Float32Array(n);
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  for (let i = 0; i < n; i++) a[i] = i / n;
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 1));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'FireSmoke',
    uniforms: { ...atmo.uniforms, ...fire },
    vertexShader: 'attribute float aA; uniform vec3 uFire; uniform float uTime; varying vec2 vQ; varying float vT; varying float vS; void main() { float t = fract(uTime * 0.035 + aA); vec3 c = uFire + vec3(1.6 * t * t + 0.25 * sin(t * 8.0), 1.1 + 7.0 * t, 0.0); vec4 mv = viewMatrix * vec4(c, 1.0); mv.xy += position.xy * (0.6 + 3.6 * t); vQ = position.xy * 2.0; vT = t; vS = aA * 40.0; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + 'uniform vec3 uHorizon; uniform vec3 uWarm; varying vec2 vQ; varying float vT; varying float vS; void main() { float a = max(1.0 - length(vQ), 0.0) * smoothstep(0.2, 0.75, dsNoise(vQ * 1.7 + vS)) * smoothstep(0.0, 0.1, vT) * (1.0 - vT) * 0.20; if (a < 0.003) discard; gl_FragColor = vec4(uHorizon * 0.7 + uWarm * 0.05 * exp(-vT * 6.0), a); }',
    transparent: true, depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1019;
  return mesh;
}

// Black firs at the edge of the picture, just touched by the fire.
function pines(atmo, fire, ground, rng) {
  const pos = [], idx = [], info = [];
  for (const [x, z, h] of [[-11.5, -5, 7.6], [-14.4, -8, 9.4], [-9.4, -10, 5.6], [15.4, -8, 8.2], [18, -7, 9.8], [12.6, -14, 5.2], [-19, -12, 9]]) {
    const y0 = ground(x, z) - 0.2, tiers = 15;
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers, y = y0 + h * (0.12 + 0.88 * t), r = h * 0.2 * Math.pow(1 - t, 0.85) + 0.06, m = 13, base = pos.length / 3;
      pos.push(x, y + h * 0.11, z); info.push(0, t);
      for (let k = 0; k < m * 2; k++) { const a = (k / (m * 2)) * 6.283 + i, q = k % 2 ? r * 0.55 : r * rng.range(0.8, 1.15); pos.push(x + Math.cos(a) * q, y - q * 0.38 - (k % 2 ? 0 : 0.05), z + Math.sin(a) * q); info.push(k % 2 ? 0.4 : 1, t); idx.push(base, base + 1 + ((k + 1) % (m * 2)), base + 1 + k); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(info, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'NightFirs',
    uniforms: { ...atmo.uniforms, ...fire },
    side: THREE.DoubleSide,
    vertexShader: 'attribute vec2 aT; uniform float uTime; varying vec2 vT; varying vec3 vN; varying vec3 vW; void main() { vec3 p = position; p.x += sin(uTime * 0.7 + p.z) * 0.05 * aT.y; vT = aT; vN = normal; vW = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }',
    fragmentShader: NOISE_GLSL + FIRELIT + 'varying vec2 vT; varying vec3 vN; varying vec3 vW; void main() { vec3 N = vN / max(length(vN), 1e-4); float n = dsNoise3(vW * 5.0); vec3 alb = mix(vec3(0.02, 0.035, 0.025), vec3(0.07, 0.11, 0.06), vT.x * n * 1.5); gl_FragColor = vec4(max(alb, 0.0) * (firelight(vW, N, 0.3) * 2.6 + uNight * 2.6), 1.0); }',
  }));
  mesh.frustumCulled = false;
  return mesh;
}
