import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { clamp, fbm2, smoothstep } from '../util.js';

// A living ink-wash painting. Nothing here is lit: at load a brush painter fills one big texture with
// rocks, pines, a boat and a pavilion, stroke by stroke; the scene then hangs those paintings in real
// depth along a river and draws them, back to front, as amounts of pigment. A last pass lays the
// pigment on paper: it creeps along the fibres, pools at its edges and grains in the hollows.
const MOODS = [
  {
    // black ink, red sun
    paper: '#f6edda', ink: '#17130f', wash: '#8a7a63', accent: '#c8321d',
    washAmount: 0.25, body: 1, sky: 0.0, sun: 'red', leaf: 0,
  },
  {
    // ink with pale mineral blue and green
    paper: '#f5eedc', ink: '#1b1c1c', wash: '#4f9c8d', wash2: '#3f7fa6', accent: '#c23a22',
    washAmount: 1.9, body: 0.8, sky: 0.015, sun: 'pale', leaf: 0, sail: 1,
  },
  {
    // white ink on indigo, with a moon and one lantern
    paper: '#16264a', ink: '#eef0ea', wash: '#7fa6d6', accent: '#ff8a4a',
    washAmount: 0.5, body: 0.62, sky: 0.0, sun: 'moon', leaf: 0, night: 1,
  },
  {
    // autumn: ochre slopes and red leaves
    paper: '#f7ecd6', ink: '#1d1712', wash: '#c98a3a', accent: '#bf3a1c',
    washAmount: 1.9, body: 0.85, sky: 0.02, sun: 'pale', leaf: 1,
  },
  {
    // snow: the sky is the wash and the peaks are bare paper
    paper: '#f3efe6', ink: '#1a1c20', wash: '#4f6f92', accent: '#c0301f',
    washAmount: 0.6, body: 0.2, sky: 0.55, sun: 'none', leaf: 0, snow: 1, sail: 1,
  },
];

// ---------------------------------------------------------------------------------------------
// The brush. Everything painted is a ribbon or a patch in one mesh, drawn in order into the atlas.
// Red is ink, green the coloured wash, blue the one bright accent; alpha says "nothing behind shows".

const ATLAS_W = 4096;
const ATLAS_H = 2048;
const BODY = 0; // the ground wash of a rock, which also hides what is behind it
const BRUSH = 1; // a bristly stroke
const WASH = 2; // a wash with one firm side
const DAB = 3; // a pressed blot
const BARE = 4; // paper left bare

function createBrush(rng) {
  const data = [];
  const index = [];
  const INK = [1, 0, 0];
  const vert = (x, y, s, t, kind, d, dry, seed, asp, pig) => data.push(x, y, 0, s, t, asp, kind, d, dry, seed, ...pig) / 13 - 1;
  let ox = 0;
  let oy = 0;
  const api = {
    // corner of the tile being painted
    tile(x, y) {
      ox = x;
      oy = y;
    },
    // pts in tile pixels, y up; width = full width in the middle; side = ±1 puts it all to one side
    stroke(pts, width, { d = 1, dry = 0.4, kind = BRUSH, pig = INK, side = 0, head = 0.12, tail = 0.5 } = {}) {
      const n = pts.length - 1;
      let length = 0;
      for (let i = 0; i < n; i++) length += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      const seed = rng.next();
      for (let i = 0; i <= n; i++) {
        const a = pts[Math.max(i - 1, 0)];
        const b = pts[Math.min(i + 1, n)];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const nx = -(b[1] - a[1]) / l;
        const ny = (b[0] - a[0]) / l;
        const s = i / n;
        // pressed down, drawn along, lifted off
        const press = Math.min(1, 0.35 + (0.65 * s) / head) * Math.pow(Math.min(1, (1 - s) / tail), 0.7);
        const h = 0.5 * width * Math.max(press, 0.06);
        for (const t of side ? [0, 1] : [-1, 1]) {
          const k = side ? t * side * 2 : t;
          const q = vert(ox + pts[i][0] + nx * h * k, oy + pts[i][1] + ny * h * k, s, t, kind, d, dry, seed, length / width, pig);
          if (i > 0 && t === 1) index.push(q - 3, q - 2, q - 1, q - 2, q, q - 1);
        }
      }
    },
    dab(x, y, rx, ry, angle, { d = 1, dry = 0.3, kind = DAB, pig = INK } = {}) {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const seed = rng.next();
      let q = 0;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) q = vert(ox + x + (a * rx * c - b * ry * s), oy + y + (a * rx * s + b * ry * c), a, b, kind, d, dry, seed, 1, pig);
      index.push(q - 3, q - 2, q - 1, q - 3, q - 1, q);
    },
    // a solid patch: rows of [left, right, y], top first
    body(rows, across, { d = 1, pig = INK, dry = 0 } = {}) {
      const seed = rng.next();
      rows.forEach(([l, r, y], i) => {
        for (let j = 0; j <= across; j++) {
          const q = vert(ox + l + ((r - l) * j) / across, oy + y, i / (rows.length - 1), (j / across) * 2 - 1, BODY, d, dry, seed, 1, pig);
          if (i > 0 && j > 0) index.push(q - across - 2, q - across - 1, q - 1, q - across - 1, q, q - 1);
        }
      });
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      const buf = new THREE.InterleavedBuffer(new Float32Array(data), 13);
      g.setAttribute('position', new THREE.InterleavedBufferAttribute(buf, 3, 0));
      g.setAttribute('aUv', new THREE.InterleavedBufferAttribute(buf, 3, 3));
      g.setAttribute('aPar', new THREE.InterleavedBufferAttribute(buf, 4, 6));
      g.setAttribute('aPig', new THREE.InterleavedBufferAttribute(buf, 3, 10));
      g.setIndex(index);
      return g;
    },
  };
  return api;
}

const BRUSH_FS = /* glsl */ `
  uniform float uBody;
  varying vec3 vUv3;
  varying vec4 vPar;
  varying vec3 vPig;
  varying vec2 vAt;
  void main() {
    float s = vUv3.x;
    float t = vUv3.y;
    float kind = vPar.x;
    float dry = vPar.z;
    float seed = vPar.w * 97.0;
    float d = 0.0;
    float mask = 0.0;
    if (kind < 0.5) {
      // ground wash: dark crown, darker on the side away from the light, gone at the foot
      float n = dsFbm(vAt * 0.011 + seed);
      float n2 = dsFbm(vAt * vec2(0.035, 0.014) + seed * 1.7);
      float crown = exp(-s * 3.4);
      float side = smoothstep(-0.3, 1.0, t + (n - 0.5) * 0.9);
      d = (0.1 + 0.42 * crown + 0.3 * side) * (0.45 + 1.1 * n) * (0.7 + 0.6 * n2);
      // tide marks where one wash dried before the next
      float tide = abs(fract(n * 3.0 + s * 1.3) - 0.5);
      d *= 1.0 + 0.35 * smoothstep(0.1, 0.0, tide);
      d *= (1.0 - smoothstep(0.4, 0.95, s)) * uBody;
      mask = 1.0;
    } else if (kind < 1.5) {
      float run = s * vUv3.z;
      float tt = t + (dsNoise(vec2(run * 1.3, seed)) - 0.5) * 0.55;
      float bristle = dsNoise(vec2(run * 0.22 + seed, t * 5.0 + seed)) * 0.6 + dsNoise(vec2(run * 0.6, t * 13.0 - seed)) * 0.4;
      float lack = dry * (0.45 + 0.75 * s);
      float ink = smoothstep(lack - 0.22, lack + 0.12, bristle);
      d = ink * (1.0 - smoothstep(0.55, 1.0, abs(tt)));
      d *= 0.8 + 0.45 * exp(-s * 6.0) + 0.3 * (1.0 - dry) * smoothstep(0.3, 0.7, abs(tt));
    } else if (kind < 2.5) {
      float n = dsFbm(vAt * 0.02 + seed);
      float edge = smoothstep(0.0, 0.06, t);
      d = edge * pow(max(1.0 - t, 0.0), 1.6) * (0.35 + 1.3 * n);
      d *= smoothstep(0.0, 0.15, s) * (1.0 - smoothstep(0.55, 1.0, s));
    } else if (kind < 3.5) {
      float r = length(vec2(s, t));
      float n = dsNoise(vAt * 0.16 + seed) * 0.6 + dsNoise(vAt * 0.4 + seed) * 0.4;
      float e = r + (n - 0.5) * 0.75;
      d = 1.0 - smoothstep(0.55, 0.78, e);
      d *= (0.75 + 0.4 * smoothstep(0.2, 0.6, e)) * mix(1.0, smoothstep(0.25, 0.6, n), dry);
    } else {
      float n = dsNoise(vec2(s * vUv3.z * 0.8, seed));
      mask = (1.0 - smoothstep(0.5, 1.0, abs(t) + (n - 0.5) * 0.4)) * vPar.y;
    }
    gl_FragColor = vec4(d * vPar.y * vPig * 0.5, mask);
  }`;

// ---------------------------------------------------------------------------------------------
// What gets painted

// A karst tower: domed, steep, with shoulders and folds. Size in tile pixels.
function paintColumn(b, rng, noise, M, { w = 512, h = 1024, trees = 2, flat = false }) {
  const top = h - rng.range(95, 150);
  const wide = w * rng.range(0.3, 0.38);
  const lean = rng.range(-0.12, 0.12) * w;
  const n0 = rng.range(0, 500);
  // each flank has its own curve, from a blunt shoulder to a long slope, broken by ledges
  const flanks = [-1, 1].map(() => ({
    drop: flat ? 0.05 : rng.range(0.1, 0.42),
    round: flat ? 0.45 : rng.range(0.5, 0.95),
    ledges: [0, 1, 2, 3].map((i) => ({ v: 0.08 + 0.17 * i + rng.range(0, 0.13), out: rng.range(0.04, 0.2) * (rng.next() < 0.75 ? 1 : -0.5) })),
  }));
  const half = (v, side) => {
    const f = flanks[side < 0 ? 0 : 1];
    const k = clamp(v / f.drop, 0, 1);
    let r = Math.pow(1 - Math.pow(1 - k, 2), f.round) * (0.6 + 0.2 * v);
    for (const s of f.ledges) r += s.out * smoothstep(s.v - 0.006, s.v + 0.018, v) * (1 - 0.6 * smoothstep(s.v + 0.03, s.v + 0.3, v));
    r += (0.07 * fbm2(noise, v * 9 + n0, side * 9, 3) + 0.035 * noise.noise(v * 46 + n0, side * 5)) * Math.min(1, v * 14);
    return wide * clamp(r, 0, 1.22);
  };
  const mid = (v) => w / 2 + lean * (v - 0.4) + 14 * noise.noise(v * 3 + n0, 77);
  // u = -1..1 across the rock, v = 0..1 down it
  const at = (u, v) => [mid(v) + u * half(v, u), top * (1 - v)];
  const rows = [];
  for (let i = 0; i <= 90; i++) {
    const v = i / 90;
    rows.push([mid(v) - half(v, -1), mid(v) + half(v, 1), top * (1 - v)]);
  }
  b.body(rows, 10, { pig: [1, 0.85, 0] });
  const low = (v) => 1 - smoothstep(0.42, 0.92, v); // ink thins out towards the mist

  // washes of colour lie loosely over the crown
  for (let i = 0; i < 5; i++) {
    const v = rng.range(0.03, 0.42);
    const [x, y] = at(rng.range(-0.6, 0.6), v);
    b.dab(x, y, wide * rng.range(0.3, 0.6), wide * rng.range(0.35, 0.8), rng.range(-0.4, 0.4), { d: 0.3 * low(v), dry: 0, pig: [0.12, 1, 0] });
  }

  // folds run down the rock; each throws a wash to its shaded side and is cut with texture strokes
  const folds = 4 + Math.floor(rng.next() * 3);
  for (let f = 0; f < folds; f++) {
    const u0 = -0.78 + (1.5 * (f + rng.range(0.2, 0.8))) / folds;
    const v0 = rng.range(0.03, 0.3) + (rng.next() < 0.3 ? 0.2 : 0);
    const v1 = Math.min(0.97, v0 + rng.range(0.3, 0.65));
    const nf = rng.range(0, 900);
    // it falls straight, then steps outward where a ledge breaks it, and falls again
    const steps = [0, 1, 2].map((i) => [0.14 + 0.28 * i + rng.range(0, 0.2), rng.range(-0.06, 0.22) * Math.sign(u0 || 1)]);
    const path = (k) => {
      const v = v0 + (v1 - v0) * k;
      let u = u0 + 0.045 * fbm2(noise, k * 6, nf, 2);
      for (const [at0, by] of steps) u += by * smoothstep(at0, at0 + 0.07, k);
      return [clamp(u, -0.95, 0.95), v];
    };
    const pts = [];
    for (let i = 0; i <= 26; i++) pts.push(at(...path(i / 26)));
    b.stroke(pts, wide * rng.range(0.45, 0.8), { kind: WASH, side: 1, d: 0.62 * M.body + 0.12, pig: [1, 0.5, 0] });
    b.stroke(pts, wide * rng.range(0.16, 0.3), { kind: WASH, side: 1, d: 0.75 * M.body + 0.1 });
    // the line itself, lifted and set down again
    let k = 0;
    while (k < 0.9) {
      const e = Math.min(1, k + rng.range(0.14, 0.4));
      const seg = [];
      for (let i = 0; i <= 10; i++) seg.push(at(...path(k + ((e - k) * i) / 10)));
      b.stroke(seg, rng.range(4, 9), { d: 1.15 * low(v0 + (v1 - v0) * k) + 0.05, dry: rng.range(0.3, 0.7) });
      k = e + rng.range(0.0, 0.06);
    }
    const cuts = 15;
    for (let i = 0; i < cuts; i++) {
      const [u, v] = path(rng.next() * 0.92);
      if (low(v) < 0.08) continue;
      const len = rng.range(0.02, 0.07);
      const out = rng.range(0.1, 0.36);
      const seg = [];
      for (let q = 0; q <= 6; q++) seg.push(at(clamp(u + out * (q / 6), -0.97, 0.97), Math.min(v + len * (q / 6), 1)));
      b.stroke(seg, rng.range(5, 15), { d: 0.62 * low(v), dry: rng.range(0.5, 0.78), head: 0.1, tail: 0.9 });
    }
  }

  // long dry strokes that follow the rock, with short cracks across the ledges
  for (let i = 0; i < 46; i++) {
    const u = rng.range(-0.93, 0.93);
    const v = Math.pow(rng.next(), 1.3) * 0.8 + 0.015;
    const len = rng.range(0.03, 0.12);
    const seg = [];
    const bend = rng.range(-0.06, 0.06);
    for (let q = 0; q <= 7; q++) seg.push(at(clamp(u * (1 + 0.05 * q * 0.14) + bend * Math.sin(q * 0.8), -0.97, 0.97), Math.min(v + (len * q) / 7, 1)));
    b.stroke(seg, rng.range(2.5, 9), { d: rng.range(0.25, 0.7) * low(v) * (0.75 + 0.35 * u), dry: rng.range(0.45, 0.8), tail: 0.8 });
  }
  for (let i = 0; i < 12; i++) {
    const v = rng.range(0.12, 0.7);
    const u = rng.range(-0.85, 0.6);
    const [x, y] = at(u, v);
    const l = rng.range(14, 46);
    b.stroke([[x, y], [x + l * 0.4, y - rng.range(0, 5)], [x + l, y - rng.range(2, 12)]], rng.range(3, 7), { d: 0.8 * low(v), dry: 0.45 });
  }

  // the outline, broken, heavier on the shaded side
  for (const side of [-1, 1]) {
    let v = side < 0 ? 0 : 0.004;
    while (v < 0.8) {
      const e = v + rng.range(0.05, 0.17);
      const seg = [];
      for (let i = 0; i <= 14; i++) {
        const q = Math.min(1, v + ((e - v) * i) / 14);
        const p = at(side, q);
        seg.push([p[0] - side * 1.5, p[1]]);
      }
      b.stroke(seg, rng.range(5, 10) * (side > 0 ? 1.35 : 0.9), { d: 1.35 * (1 - smoothstep(0.35, 0.78, v)), dry: rng.range(0.2, 0.62), tail: 0.4 });
      v = e + (rng.next() < 0.35 ? rng.range(0.01, 0.03) : -0.005);
    }
  }

  // moss: pressed dots gather on the crown, the shoulders and along the folds
  for (let i = 0; i < 24; i++) {
    const v = Math.pow(rng.next(), 1.5) * 0.6;
    const u = rng.next() < 0.8 ? rng.sign() * rng.range(0.88, 1) : rng.range(-0.8, 0.8);
    const [x, y] = at(u, v);
    const count = 4 + Math.floor(rng.next() * 7);
    for (let j = 0; j < count; j++) {
      const r = rng.range(2, 5);
      b.dab(x + rng.range(-20, 20), y + rng.range(-5, 8), r * 1.25, r, rng.range(-0.5, 0.5), { d: rng.range(0.7, 1.5) * low(v), dry: 0.1 });
    }
  }
  // scrub and small pines along the top
  for (let i = 0; i < 15; i++) {
    const v = rng.range(0.0, 0.06);
    const u = rng.range(-0.9, 0.9);
    const [x, y0] = at(u, v);
    const y = y0 + rng.range(-3, 5);
    for (let j = 0; j < 4; j++) b.dab(x + rng.range(-9, 9), y + rng.range(-3, 11), rng.range(4, 9), rng.range(3, 6), 0, { d: rng.range(0.6, 1.2), dry: 0.25, pig: M.leaf && rng.next() < 0.5 ? [0.25, 0.4, 0.8] : [1, 0.2, 0] });
  }
  for (let i = 0; i < trees; i++) {
    const side = rng.sign();
    const ledge = i % 2 ? { side, v: flanks[side < 0 ? 0 : 1].ledges[i % 2].v } : null;
    const [x, y] = ledge ? at(side * 0.86, ledge.v + 0.03) : at(rng.range(-0.55, 0.55), rng.range(0.004, 0.03));
    paintPine(b, rng, M, x, y - 4, rng.range(62, 100), ledge ? ledge.side : rng.sign());
  }
  return { top: at(0, 0) };
}

// A wind-bent pine far off: a crooked trunk and a few flat pads of needles.
function paintPine(b, rng, M, x, y, size, lean) {
  const trunk = [];
  let px = x;
  let py = y;
  let a = Math.PI / 2 - lean * rng.range(0.1, 0.4);
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    trunk.push([px, py]);
    a = clamp(a + rng.range(-0.36, 0.36) - lean * 0.03, 0.55, Math.PI - 0.55);
    px += (Math.cos(a) * size) / steps;
    py += (Math.sin(a) * size) / steps;
  }
  b.stroke(trunk, size * 0.07, { d: 1.35, dry: 0.3, head: 0.02, tail: 1.1 });
  const pad = (cx, cy, wide) => {
    for (let i = 0; i < 7; i++) b.dab(cx + rng.range(-0.8, 0.8) * wide, cy + rng.range(-0.12, 0.22) * wide, wide * rng.range(0.22, 0.42), wide * rng.range(0.1, 0.18), rng.range(-0.15, 0.15), { d: rng.range(0.7, 1.25), dry: 0.35, pig: leafPigment(M, rng) });
  };
  for (let i = 0; i < 5; i++) {
    const k = 0.38 + 0.12 * i;
    const [bx, by] = trunk[Math.round(k * steps)];
    const dir = i % 2 ? 1 : -1;
    const len = size * rng.range(0.26, 0.52) * (1.25 - 0.75 * k) * (dir === lean ? 1.25 : 0.85);
    b.stroke([[bx, by], [bx + dir * len * 0.5, by + len * 0.12], [bx + dir * len, by + len * 0.06]], size * 0.035, { d: 1.25, dry: 0.3, head: 0.02, tail: 1 });
    pad(bx + dir * len * 0.55, by + len * 0.16, len * 0.42);
    pad(bx + dir * len, by + len * 0.1, len * 0.36);
  }
  pad(trunk[steps][0], trunk[steps][1] + size * 0.02, size * 0.2);
}

// A smooth line through a few hand-placed points.
function through(points, n) {
  return new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0))).getPoints(n).map((p) => [p.x, p.y]);
}

// The old pine up close: a trunk that has been blown about for a century, reaching out over the water.
function paintOldPine(b, rng, M) {
  const j = (p, r = 14) => [p[0] + rng.range(-r, r), p[1] + rng.range(-r, r)];
  const spine = [[232, 205], [266, 292], [236, 378], [284, 462], [388, 506], [452, 578], [505, 684], [592, 752]].map((p) => j(p, 9));
  const trunk = through(spine, 40);
  const boughs = [
    [[284, 462], [205, 500], [150, 482], [78, 506]],
    [[388, 506], [500, 512], [596, 468], [700, 470], [792, 432]],
    [[596, 468], [650, 520], [738, 530]],
    [[452, 578], [380, 640], [300, 640], [232, 676]],
    [[505, 684], [610, 660], [700, 676], [790, 650]],
    [[505, 684], [470, 770], [400, 800]],
    [[592, 752], [660, 800], [735, 806]],
  ].map((l) => through(l.map((p, i) => (i ? j(p) : p)), 16));
  // needles behind, wood, needles in front
  const pads = [];
  const pad = (l, k, wide) => pads.push([l[Math.round(k * 16)][0], l[Math.round(k * 16)][1] + wide * 0.2, wide]);
  for (const [i, ks] of [[0, [0.62, 1]], [1, [0.55, 0.78, 1]], [2, [1]], [3, [0.6, 1]], [4, [0.45, 0.75, 1]], [5, [0.6, 1]], [6, [0.4, 0.9]]]) for (const k of ks) pad(boughs[i], k, rng.range(58, 84) * (k > 0.9 ? 0.85 : 1));
  pads.forEach((p, i) => i % 2 && paintNeedles(b, rng, M, ...p, 0.7));
  b.stroke(trunk, 50, { d: 0.9, dry: 0, head: 0.02, tail: 0.85 });
  b.stroke(trunk, 46, { d: 0.95, dry: 0.56, head: 0.02, tail: 1.1 });
  b.stroke(trunk.map(([x, y], i) => [x + 13 * (1 - i / 44), y - 6]), 20, { d: 1, dry: 0.42, head: 0.02, tail: 1 });
  // scales of bark
  for (let i = 0; i < 44; i++) {
    const k = Math.floor(rng.next() * 28);
    const [x, y] = trunk[k];
    const r = 17 * (1 - k / 44);
    const cx = x + rng.range(-1, 1) * r;
    b.stroke([[cx - 6, y + 5], [cx + 1, y - 3], [cx + 7, y + 6]], 4, { d: 1.3, dry: 0.25 });
  }
  for (const l of boughs) b.stroke(l, 23, { d: 1.35, dry: 0.12, head: 0.02, tail: 1.1 });
  for (const l of boughs) {
    for (let i = 0; i < 4; i++) {
      const [x, y] = l[4 + i * 3];
      const s = rng.sign();
      b.stroke([[x, y], [x + 16, y + s * 12], [x + rng.range(24, 44), y + s * rng.range(16, 30)]], 6, { d: 1.2, dry: 0.3, head: 0.02, tail: 1 });
    }
  }
  pads.forEach((p, i) => i % 2 || paintNeedles(b, rng, M, ...p, 1));
}

const leafPigment = (M, rng) => (M.leaf ? (rng.next() < 0.7 ? [0.12, 0.35, 0.95] : [0.55, 0.8, 0.2]) : [1, 0.25, 0]);

// Close up, needles are drawn one by one: half wheels of fine strokes over a pale wash.
function paintNeedles(b, rng, M, cx, cy, wide, dark) {
  const wheels = Math.max(5, Math.round(wide / 11));
  b.dab(cx, cy + wide * 0.05, wide * 1.15, wide * 0.36, 0, { d: 0.36, dry: 0, pig: M.leaf ? [0.1, 0.5, 0.35] : [0.7, 0.7, 0] });
  for (let i = 0; i < wheels; i++) {
    const x = cx + ((i + rng.next()) / wheels - 0.5) * 2.1 * wide;
    const y = cy + rng.range(-0.1, 0.22) * wide;
    const r = rng.range(20, 31);
    const pig = leafPigment(M, rng);
    const n = 13;
    for (let j = 0; j < n; j++) {
      const a = Math.PI * (-0.08 + (1.16 * (j + rng.range(-0.3, 0.3))) / (n - 1));
      const l = r * rng.range(0.75, 1.1);
      b.stroke([[x, y], [x + Math.cos(a) * l * 0.5, y + Math.sin(a) * l * 0.44], [x + Math.cos(a) * l, y + Math.sin(a) * l * 0.8]], 3.4, { d: rng.range(0.9, 1.4) * dark, dry: 0.12, pig, head: 0.05, tail: 1 });
    }
  }
}

// The near bank: wet black boulders with an old pine leaning out over the water. 1024 square.
function paintNearBank(b, rng, noise, M) {
  const boulder = (cx, base, rx, ry, dark) => {
    const n0 = rng.range(0, 500);
    const rows = [];
    const edge = (v, s) => rx * Math.pow(Math.max(1 - Math.pow(1 - v, 2.6), 0), 0.5) * (1 + 0.13 * fbm2(noise, v * 4 + n0, s * 7, 3) + 0.05 * noise.noise(v * 21, n0 + s));
    for (let i = 0; i <= 40; i++) {
      const v = i / 40;
      rows.push([cx - edge(v, -1), cx + edge(v, 1), base + ry * (1 - v)]);
    }
    b.body(rows, 8, { d: 1.5 * dark, pig: [1, 0.5, 0] });
    const at = (u, v) => [cx + u * edge(v, u), base + ry * (1 - v)];
    for (let f = 0; f < 5; f++) {
      const u0 = -0.7 + 0.34 * f + rng.range(-0.08, 0.08);
      const step1 = rng.range(0.03, 0.2) * Math.sign(u0);
      const step2 = rng.range(0.03, 0.2) * Math.sign(u0);
      const pts = [];
      for (let i = 0; i <= 14; i++) pts.push(at(clamp(u0 + step1 * smoothstep(3, 5, i) + step2 * smoothstep(8, 10, i), -0.95, 0.95), 0.05 + 0.03 * f + (0.8 * i) / 14));
      b.stroke(pts, rx * 0.42, { kind: WASH, side: 1, d: 1.0 * M.body + 0.16 });
      b.stroke(pts, rng.range(8, 14), { d: 1.4 * dark, dry: rng.range(0.4, 0.66) });
    }
    for (let i = 0; i < 34; i++) {
      const u = rng.range(-0.9, 0.85);
      const v = rng.range(0.04, 0.75);
      const pts = [];
      for (let q = 0; q <= 6; q++) pts.push(at(clamp(u + 0.05 * q * rng.range(0.4, 1), -0.96, 0.96), Math.min(v + 0.03 * q, 0.98)));
      b.stroke(pts, rng.range(7, 24), { d: rng.range(0.35, 0.95) * dark, dry: rng.range(0.52, 0.78), tail: 0.9 });
    }
    for (const s of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 26; i++) pts.push(at(s, i / 26));
      b.stroke(pts, s > 0 ? 19 : 11, { d: 1.6 * dark, dry: 0.38, tail: 0.5 });
    }
    for (let i = 0; i < 60; i++) {
      const [x, y] = at(rng.range(-1, 1), Math.pow(rng.next(), 2) * 0.6);
      const r = rng.range(4, 9);
      b.dab(x + rng.range(-8, 8), y + rng.range(-3, 8), r * 1.3, r, rng.range(-0.4, 0.4), { d: rng.range(0.8, 1.6), dry: 0.15 });
    }
  };
  boulder(330, 40, 190, 190, 0.7);
  paintOldPine(b, rng, M);
  boulder(205, 0, 215, 262, 1);
  boulder(520, 0, 120, 84, 0.9);
  boulder(395, -8, 95, 70, 1);
  // grass spears against the paper
  for (let i = 0; i < 70; i++) {
    const x = rng.range(300, 690);
    const y = rng.range(6, 44);
    const l = rng.range(26, 78) * (1 - Math.abs(x - 490) / 420);
    const a = rng.range(0.9, 2.2);
    b.stroke([[x, y], [x + Math.cos(a) * l * 0.5, y + Math.sin(a) * l * 0.6], [x + Math.cos(a) * l * 1.25, y + Math.sin(a) * l * 0.95]], rng.range(3, 5.5), { d: rng.range(0.6, 1.3), dry: 0.2, head: 0.1, tail: 1 });
  }
}

// Reeds standing in shallow water, 512 square: the waterline is a wide soft oval, and below it
// everything comes back once more, broken and pale.
const WATERLINE = 128;
function paintReeds(b, rng, M) {
  const plume = M.leaf ? [0.3, 0.8, 0.3] : [1, 0.3, 0];
  // the mud they stand in: a wet wash laid flat, darker at its heart
  b.dab(256, WATERLINE - 4, 205, 24, 0, { d: 0.34, dry: 0, pig: [0.8, 0.8, 0] });
  b.dab(262, WATERLINE - 2, 135, 15, 0, { d: 0.5, dry: 0.2, pig: [1, 0.6, 0] });
  // stems fan out of three tufts; back ones paler and higher up the sheet
  const tufts = [[170, 11, 0.62], [338, 9, 0.7], [252, 21, 1]];
  for (const [cx, count, tall] of tufts) {
    for (let i = 0; i < count; i++) {
      const u = ((i + rng.next()) / count) * 2 - 1;
      const x = cx + u * 46 * tall + rng.range(-6, 6);
      const foot = WATERLINE + rng.range(-9, 9);
      const l = tall * rng.range(190, 355) * (1 - 0.35 * u * u);
      const lean = 0.42 * u + rng.range(-0.08, 0.2);
      const d = rng.range(0.55, 1.35);
      const at = (k) => [x + lean * l * Math.pow(k, 1.9), foot + l * k * (1 - 0.2 * Math.abs(lean) * k)];
      const pts = [];
      for (let j = 0; j <= 9; j++) pts.push(at(j / 9));
      b.stroke(pts, rng.range(5, 9), { d, dry: rng.range(0.1, 0.4), head: 0.05, tail: 0.95 });
      // a long leaf or two, pressed down in the middle, whose tip bows over
      for (let j = rng.next() < 0.75 ? 0 : 1; j < 2; j++) {
        const from = rng.range(0.08, 0.5);
        const s = rng.next() < 0.5 + 0.4 * u ? 1 : -1;
        const r = l * rng.range(0.28, 0.46);
        const [x0, y0] = at(from);
        const droop = rng.range(0.5, 1.15);
        const blade = [];
        for (let q = 0; q <= 8; q++) {
          const k = q / 8;
          blade.push([x0 + s * r * (0.2 * k + 0.75 * k * k), y0 + r * (1.15 * k - droop * k * k * k)]);
        }
        b.stroke(blade, rng.range(8, 14), { d: d * rng.range(0.6, 1), dry: rng.range(0.2, 0.5), head: 0.45, tail: 0.75, pig: [1, 0.25, 0] });
      }
      if (l > 200 && rng.next() < 0.6) {
        // seed heads, all blown the same way
        const [hx, hy] = pts[9];
        for (let j = 0; j < 9; j++) b.dab(hx + 3 + j * 1.6 + rng.range(-3, 4), hy + 8 - j * 7, 10 - j * 0.4, 3.2, -1.0 + rng.range(-0.35, 0.35), { d: 0.8, dry: 0.35, pig: plume });
      }
      // its broken reflection
      const back = [];
      const deep = Math.min(l * 0.36, foot - 10);
      for (let j = 0; j <= 9; j++) back.push([x - lean * 14 + lean * l * 0.25 * Math.pow(j / 9, 1.6) + 3.5 * Math.sin(j * 2.1 + i), foot - 3 - (deep * j) / 9]);
      b.stroke(back, rng.range(5, 9), { d: 0.36 * d, dry: rng.range(0.55, 0.75), head: 0.1, tail: 1 });
    }
  }
  // rings and flat strokes of water round the feet
  for (let i = 0; i < 15; i++) {
    const y = WATERLINE - 4 - 100 * Math.pow(rng.next(), 1.6);
    const w = rng.range(50, 150);
    const x = 256 + rng.range(-1, 1) * (190 - w * 0.6);
    const pts = [];
    for (let j = 0; j <= 8; j++) pts.push([x - w + (2 * w * j) / 8, y + 3 * Math.sin(j * 1.2 + i) + 5 * Math.pow((j / 8) * 2 - 1, 2)]);
    b.stroke(pts, rng.range(4, 9), { d: rng.range(0.3, 0.75), dry: rng.range(0.4, 0.7), head: 0.3, tail: 0.5 });
  }
}

// A six-post pavilion with upturned eaves on a rock ledge, 512 square.
function paintPavilion(b, rng, M) {
  const line = (pts, w, o) => b.stroke(pts, w, { d: 1.35, dry: 0.18, head: 0.05, tail: 0.25, ...o });
  // the space inside is bare paper, so the mountain behind does not show between the posts
  b.stroke([[150, 150], [150, 300]], 250, { kind: BARE, head: 0.01, tail: 0.01, side: -1, d: 0.85 });
  for (const x of [168, 212, 300, 344]) line([[x, 128], [x + 1, 200], [x, 276]], x === 212 || x === 300 ? 7 : 10);
  line([[150, 162], [256, 159], [362, 162]], 5);
  line([[150, 146], [256, 143], [362, 146]], 6);
  for (let x = 160; x < 356; x += 13) line([[x, 146], [x, 161]], 3.4, { d: 0.9 });
  const roof = (y, w, h, d) => {
    const rows = [];
    for (let i = 0; i <= 10; i++) {
      const v = i / 10;
      const r = w * (0.1 + 0.9 * Math.pow(v, 1.7));
      rows.push([256 - r, 256 + r, y + h * (1 - v) + (v > 0.8 ? (v - 0.8) * 26 : 0)]);
    }
    b.body(rows, 6, { d: 0.25, pig: [1, 0.4, 0] });
    for (let i = -6; i <= 6; i++) {
      const u = i / 6.4;
      line([[256 + u * w * 0.12, y + h * 0.98], [256 + u * w * 0.45, y + h * 0.42], [256 + u * w * 0.98, y + 4]], 7, { d: 0.95 * d, dry: 0.4 });
    }
    // the eaves sweep up at the corners
    line([[256 - w * 1.16, y + 22], [256 - w * 0.95, y + 3], [256 - w * 0.4, y - 5], [256, y - 7], [256 + w * 0.4, y - 5], [256 + w * 0.95, y + 3], [256 + w * 1.16, y + 22]], 12, { d: 1.5, tail: 0.1 });
    line([[256 - w * 0.12, y + h], [256 - w * 0.5, y + h * 0.4], [256 - w * 1.12, y + 16]], 9);
    line([[256 + w * 0.12, y + h], [256 + w * 0.5, y + h * 0.4], [256 + w * 1.12, y + 16]], 11);
  };
  roof(278, 130, 74, 1);
  line([[256, 346], [257, 372], [256, 392]], 11, { tail: 0.8 });
  b.dab(256, 372, 11, 9, 0, { d: 1.4 });
  // ledge
  for (let i = 0; i < 16; i++) {
    const x = rng.range(110, 330);
    b.stroke([[x, 128 - rng.range(0, 26)], [x + rng.range(20, 60), 118 - rng.range(0, 26)], [x + rng.range(60, 110), 112 - rng.range(0, 40)]], rng.range(6, 15), { d: rng.range(0.6, 1.3), dry: 0.5 });
  }
  for (let i = 0; i < 26; i++) b.dab(rng.range(100, 420), rng.range(84, 132), rng.range(8, 20), rng.range(5, 10), 0, { d: rng.range(0.6, 1.3), dry: 0.3, pig: leafPigment(M, rng) });
}

// A sampan and its fisherman, 512 by 256 with the waterline at y = 60.
function paintBoat(b, rng, M) {
  const o = { d: 1.5, dry: 0.15, head: 0.1, tail: 0.3 };
  const rows = [];
  for (let i = 0; i <= 8; i++) {
    const v = i / 8;
    rows.push([72 + 58 * v * v, 418 - 66 * v * v, 92 - 34 * v]);
  }
  b.body(rows, 8, { d: 1.2 });
  b.stroke([[56, 116], [92, 88], [170, 72], [260, 68], [350, 74], [410, 92], [440, 118]], 13, o);
  b.stroke([[78, 84], [140, 60], [260, 54], [360, 62], [412, 88]], 12, { ...o, dry: 0.4 });
  for (let i = 0; i < 6; i++) b.stroke([[110 + i * 48, 78], [140 + i * 48, 70], [172 + i * 46, 70]], 8, { ...o, d: 1 });
  // the mat cover amidships
  b.body([[214, 318, 126], [202, 330, 118], [196, 336, 100], [194, 338, 76]], 6, { d: 0.9, pig: [1, 0.5, 0] });
  for (let i = 0; i < 5; i++) b.stroke([[196 + i * 31, 76], [200 + i * 30, 104], [216 + i * 24, 126]], 5, { ...o, d: 0.9 });
  b.stroke([[192, 74], [200, 112], [232, 130], [300, 130], [332, 112], [340, 74]], 8, o);
  if (M.sail) {
    // one battened sail, the only bright thing in the picture
    const sail = [];
    for (let i = 0; i <= 12; i++) {
      const v = i / 12;
      sail.push([172 - 8 * v - 10 * Math.sin(v * 3), 232 + 38 * v + 10 * Math.sin(v * 3.1), 250 - 118 * v]);
    }
    b.body(sail, 6, { d: 0.1 });
    for (let i = 0; i < 9; i++) b.stroke([[164 - i * 0.9, 246 - i * 13.4], [200, 243 - i * 13.4], [236 + i * 3.6, 246 - i * 13.6]], 19, { d: 1.3, dry: 0.12, pig: [0.03, 0, 1], head: 0.05, tail: 0.1 });
    for (let i = 0; i < 5; i++) b.stroke([[162 - i * 1.6, 240 - i * 25], [200, 237 - i * 25], [240 + i * 6, 241 - i * 25]], 3.6, { d: 0.9, dry: 0.3 });
    b.stroke([[176, 74], [175, 160], [174, 254]], 6, o);
  }
  // hat, cloak and a rod
  const fx = 384;
  b.stroke([[fx - 20, 86], [fx - 15, 116], [fx - 2, 138]], 26, { ...o, d: 1.1, tail: 0.9 });
  b.stroke([[fx + 12, 86], [fx + 8, 114], [fx - 2, 138]], 24, { ...o, d: 1.3, tail: 0.9 });
  b.dab(fx - 1, 140, 9, 8, 0, { d: 0.5 });
  b.stroke([[fx - 28, 143], [fx - 1, 162], [fx + 27, 142]], 9, { ...o, tail: 0.1 });
  b.stroke([[fx - 26, 144], [fx, 147], [fx + 26, 143]], 7, { ...o, tail: 0.1 });
  b.stroke([[fx + 4, 112], [fx + 50, 156], [fx + 104, 190]], 4, { ...o, dry: 0.05 });
  if (M.night) {
    b.stroke([[108, 90], [106, 128], [122, 146]], 5, o);
    b.dab(125, 126, 20, 25, 0, { d: 1.9, dry: 0, pig: [0, 0, 1] });
  }
}

// A crane in two pieces, both 512 by 256: the body with neck and legs, and one spread wing.
function paintCrane(b, rng, start) {
  const o = { d: 1.5, dry: 0.12, head: 0.05, tail: 0.5 };
  start('craneBody');
  b.stroke([[196, 122], [240, 134], [290, 134], [330, 126]], 52, { d: 0.3, dry: 0.1, head: 0.4, tail: 0.6 });
  b.stroke([[186, 118], [240, 108], [300, 112], [338, 124]], 7, { ...o, d: 0.9 });
  b.stroke([[196, 130], [246, 156], [300, 152], [340, 136]], 6, { ...o, d: 0.6 });
  b.stroke([[322, 130], [366, 142], [412, 140], [446, 148]], 15, { ...o, tail: 0.3 });
  b.dab(449, 150, 13, 9, 0.1, { d: 1.2 });
  b.dab(450, 157, 9, 5, 0.1, { d: 1.6, dry: 0, pig: [0.1, 0, 1] });
  b.stroke([[456, 150], [480, 146], [506, 142]], 6, { ...o, tail: 1 });
  b.stroke([[206, 122], [130, 112], [58, 112], [14, 106]], 6, { ...o, tail: 0.3 });
  b.stroke([[206, 116], [130, 104], [58, 102], [20, 94]], 5, { ...o, tail: 0.3 });
  for (let i = 0; i < 6; i++) b.stroke([[232, 126 + i * 2], [198, 122 + i * 4], [166, 112 + i * 7]], 9, { ...o, d: 1.2, tail: 0.8 });
  start('craneWing');
  // root on the left, tip on the right, leading edge on top
  b.stroke([[20, 150], [120, 176], [230, 178], [330, 160]], 86, { d: 0.24, dry: 0.15, head: 0.1, tail: 0.7 });
  for (let i = 0; i < 17; i++) {
    const k = i / 16;
    const x = 30 + 300 * k;
    const y = 176 + 26 * Math.sin(k * 2.6);
    const l = 86 + 62 * k;
    const a = -1.75 + 1.5 * Math.pow(k, 1.6);
    const dark = k < 0.36 || k > 0.62 ? 1.35 : 0.42; // black at the shoulder and in the fingers
    b.stroke([[x + Math.cos(a) * l * 0.25, y + Math.sin(a) * l * 0.25], [x + Math.cos(a) * l * 0.65, y + Math.sin(a) * l * 0.65], [x + Math.cos(a + 0.1) * l, y + Math.sin(a + 0.1) * l]], 21, { d: dark, dry: rng.range(0.2, 0.45), head: 0.25, tail: 0.6 });
  }
  b.stroke([[10, 156], [90, 194], [200, 206], [300, 196], [390, 164], [470, 130]], 12, { ...o, d: 1.2, tail: 0.6 });
}

// Ripples: loose level strokes, 512 by 128, a different few in each.
function paintRipples(b, rng) {
  for (let i = 0; i < 7; i++) {
    const y = 16 + i * 15 + rng.range(-4, 4);
    const x = rng.range(20, 190);
    const l = rng.range(90, 290);
    const pts = [];
    for (let j = 0; j <= 12; j++) pts.push([x + (l * j) / 12, y + 2.6 * Math.sin(j * 1.1 + i)]);
    b.stroke(pts, rng.range(4, 9), { d: rng.range(0.4, 0.85), dry: rng.range(0.4, 0.75), head: 0.2, tail: 0.5 });
  }
}

// A low spit with far-off trees, 1024 by 256.
function paintSpit(b, rng, M) {
  for (let i = 0; i < 26; i++) {
    const x = rng.range(60, 620);
    const l = rng.range(120, 340);
    const y = 44 + rng.range(-20, 14);
    b.stroke([[x, y], [x + l * 0.35, y + rng.range(-3, 5)], [x + l * 0.7, y + rng.range(-3, 4)], [x + l, y - 3]], rng.range(8, 22), { d: rng.range(0.3, 0.75), dry: rng.range(0.4, 0.74), pig: [1, 0.6, 0] });
  }
  for (let i = 0; i < 30; i++) {
    const x = 150 + 700 * Math.pow(rng.next(), 1.4);
    const s = rng.range(26, 84) * (1.1 - x / 1300);
    b.stroke([[x, 48], [x + rng.range(-4, 4), 48 + s * 0.6], [x + rng.range(-6, 6), 48 + s]], 5, { d: 1, dry: 0.2, tail: 1 });
    for (let j = 0; j < 9; j++) b.dab(x + rng.range(-0.38, 0.38) * s, 50 + s * rng.range(0.45, 1.12), rng.range(6, 15), rng.range(4, 8), 0, { d: rng.range(0.45, 1), dry: 0.35, pig: leafPigment(M, rng) });
  }
}

const COLUMNS = 8;
const LEDGE = 7; // the flat-topped one, which carries the pavilion
const TILES = {
  bank: [2048, 1024, 1024, 1024],
  spit: [3072, 1792, 1024, 256],
  spit2: [3072, 1536, 1024, 256],
  reeds: [3072, 1024, 512, 512],
  pavilion: [3584, 1024, 512, 512],
  boat: [2048, 768, 512, 256],
  craneBody: [2560, 0, 512, 256],
  craneWing: [2560, 256, 512, 256],
  ripple0: [2048, 0, 512, 128],
  ripple1: [2048, 128, 512, 128],
  ripple2: [2048, 256, 512, 128],
};
for (let i = 0; i < COLUMNS; i++) TILES['col' + i] = [(i % 4) * 512, i < 4 ? 0 : 1024, 512, 1024];

function paintAtlas(renderer, rng, noise, M, scale) {
  const b = createBrush(rng);
  const start = (name) => b.tile(TILES[name][0], TILES[name][1]);
  const tops = {};
  for (let i = 0; i < COLUMNS; i++) {
    start('col' + i);
    tops['col' + i] = paintColumn(b, rng, noise, M, { trees: i === LEDGE ? 0 : 1 + (i % 3), flat: i === LEDGE }).top;
  }
  paintCrane(b, rng, start);
  start('bank');
  paintNearBank(b, rng, noise, M);
  start('spit');
  paintSpit(b, rng, M);
  start('spit2');
  paintSpit(b, rng, M);
  start('reeds');
  paintReeds(b, rng, M);
  start('pavilion');
  paintPavilion(b, rng, M);
  start('boat');
  paintBoat(b, rng, M);
  for (let i = 0; i < 3; i++) {
    start('ripple' + i);
    paintRipples(b, rng);
  }

  const material = new THREE.ShaderMaterial({
    name: 'InkBrush',
    uniforms: { uBody: { value: M.body } },
    vertexShader: /* glsl */ `
      attribute vec3 aUv;
      attribute vec4 aPar;
      attribute vec3 aPig;
      varying vec3 vUv3;
      varying vec4 vPar;
      varying vec3 vPig;
      varying vec2 vAt;
      void main() {
        vUv3 = aUv;
        vPar = aPar;
        vPig = aPig;
        vAt = position.xy;
        gl_Position = vec4(position.x / ${ATLAS_W / 2}.0 - 1.0, position.y / ${ATLAS_H / 2}.0 - 1.0, 0.0, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + BRUSH_FS,
    transparent: true,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(b.geometry(), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const target = new THREE.WebGLRenderTarget(ATLAS_W * scale, ATLAS_H * scale, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    depthBuffer: false,
  });
  target.texture.anisotropy = 4;
  renderInto(renderer, target, scene, new THREE.Camera());
  mesh.geometry.dispose();
  material.dispose();
  return { target, tops };
}

const CLEAR = new THREE.Color();
function renderInto(renderer, target, scene, camera) {
  const before = renderer.getRenderTarget();
  const alpha = renderer.getClearAlpha();
  renderer.getClearColor(CLEAR);
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setClearColor(CLEAR, alpha);
  renderer.setRenderTarget(before);
}

// Paper, tiling: r = fibres and tooth, g and b = two soft noises that push edges about, a = blotches.
function createPaper(rng) {
  const N = 512;
  const layer = (cells, gain) => {
    const g = Float32Array.from({ length: cells * cells }, () => rng.next());
    return (x, y) => {
      const fx = (x / N) * cells;
      const fy = (y / N) * cells;
      const i = Math.floor(fx);
      const j = Math.floor(fy);
      const u = smoothstep(0, 1, fx - i);
      const v = smoothstep(0, 1, fy - j);
      const at = (a, c) => g[(c % cells) * cells + (a % cells)];
      return gain * ((at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v);
    };
  };
  const tooth = [layer(256, 0.5), layer(128, 0.3), layer(40, 0.2)];
  const push = [layer(96, 0.6), layer(40, 0.4)];
  const push2 = [layer(96, 0.6), layer(40, 0.4)];
  const blotch = [layer(5, 0.6), layer(13, 0.4)];
  const sum = (list, x, y) => list.reduce((s, f) => s + f(x, y), 0);
  const h = new Float32Array(N * N);
  // long fibres lying every way, a little lighter or darker than the sheet
  for (let i = 0; i < 1500; i++) {
    let x = rng.next() * N;
    let y = rng.next() * N;
    let a = rng.next() * Math.PI * 2;
    const bend = rng.range(-0.035, 0.035);
    const k = rng.range(-0.16, 0.2);
    const l = rng.range(12, 70);
    for (let j = 0; j < l; j++) {
      h[(Math.floor(y) & (N - 1)) * N + (Math.floor(x) & (N - 1))] += k * Math.sin((Math.PI * (j + 0.5)) / l);
      x += Math.cos(a);
      y += Math.sin(a);
      a += bend;
    }
  }
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      data[i * 4] = 255 * clamp(sum(tooth, x, y) + h[i], 0, 1);
      data[i * 4 + 1] = 255 * sum(push, x, y);
      data[i * 4 + 2] = 255 * sum(push2, x, y);
      data[i * 4 + 3] = 255 * sum(blotch, x, y);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------------------------
// Hanging the paintings. Cards are laid into one mesh per depth band, already sorted back to front.

const PIGMENT = { transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide };

function cardMesh(cards, uniforms, order) {
  cards.sort((a, b) => a.z - b.z);
  const pos = [];
  const uv = [];
  const info = [];
  const mist = [];
  const index = [];
  for (const c of cards) {
    const [tx, ty, tw, th] = TILES[c.tile];
    const high = c.size;
    const wide = (c.size * tw) / th;
    const nx = c.bulge ? 8 : 1;
    const ny = c.sway ? 6 : 1;
    const base = pos.length / 3;
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        const u = i / nx;
        const v = j / ny;
        // rocks bulge towards the eye, so they turn a little as you pass
        const out = c.bulge ? c.bulge * wide * Math.cos((u - 0.5) * Math.PI) : 0;
        pos.push(c.x + (u - 0.5) * wide, c.y + v * high, c.z + out);
        const fu = c.flip ? 1 - u : u;
        uv.push((tx + 2 + fu * (tw - 4)) / ATLAS_W, (ty + 2 + v * (th - 4)) / ATLAS_H);
        info.push(c.dens ?? 1, c.soft ?? 0, (c.sway ?? 0) * v * v, c.x * 0.37 + c.z);
        mist.push(c.mist ?? -100, c.deep ?? 1);
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = base + j * (nx + 1) + i;
        index.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 4));
  g.setAttribute('aMist', new THREE.Float32BufferAttribute(mist, 2));
  g.setIndex(index);
  const material = new THREE.ShaderMaterial({
    name: 'InkCard',
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute vec4 aInfo;  // ink, softness, sway, phase
      attribute vec2 aMist;  // height of the mist at its foot, how deep it lies
      varying vec2 vUv;
      varying vec4 vInfo;
      varying vec2 vMist;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vInfo = aInfo;
        vMist = aMist;
        vec4 w = modelMatrix * vec4(position, 1.0);
        w.x += aInfo.z * (sin(uTime * 0.7 + aInfo.w) + 0.5 * sin(uTime * 1.63 + aInfo.w * 2.0));
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform sampler2D uAtlas;
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vInfo;
      varying vec2 vMist;
      varying vec3 vWorld;
      void main() {
        vec4 a = texture2D(uAtlas, vUv, vInfo.y);
        // the mist is only paper left bare: ink thins out towards the foot, and slowly comes and goes
        float n = dsNoise(vec2(vWorld.x * 0.055 / vMist.y + uTime * 0.02, vWorld.y * 0.13 / vMist.y - uTime * 0.012) + vInfo.w) * 0.65
                + dsNoise(vec2(vWorld.x * 0.16 / vMist.y - uTime * 0.03, vWorld.y * 0.3 / vMist.y) + vInfo.w) * 0.35;
        float up = (vWorld.y - vMist.x) / (9.0 * vMist.y) + (n - 0.5) * 1.5;
        float ink = smoothstep(0.0, 1.0, up);
        float hide = smoothstep(-0.55, 0.2, up);
        gl_FragColor = vec4(a.rgb * 2.0 * vInfo.x * ink, a.a * hide);
      }`,
    ...PIGMENT,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  return mesh;
}

// One quad with its own little painting shader: the sun, the mist banks, a waterfall, a blot of ink.
function patch(name, uniforms, fragment, order) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      name,
      uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + 'uniform float uTime;\nvarying vec2 vP;\n' + fragment,
      ...PIGMENT,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  return mesh;
}

const DISC_FS = /* glsl */ `
  uniform vec3 uPig;
  uniform float uHalo;
  void main() {
    float r = length(vP) * 1.12;
    float n = dsFbm(vP * 2.2 + 3.0);
    float e = r + (dsFbm(vP * 14.0) - 0.47) * 0.035 + (n - 0.5) * 0.02;
    float disc = 1.0 - smoothstep(0.975, 1.0, e);
    // brushed on in one loaded sweep: thinner where the brush ran dry, pooled along the lower rim
    float tone = 0.72 + 0.55 * n + 0.35 * smoothstep(0.8, 0.98, e) - 0.25 * smoothstep(-0.2, 0.9, vP.y + vP.x * 0.4);
    float halo = uHalo * (1.0 - smoothstep(0.9, 1.12, r)) * (1.0 - disc);
    gl_FragColor = vec4(uPig * tone * disc + uPig * halo, 0.0);
  }`;

const MIST_FS = /* glsl */ `
  uniform float uSeed;
  uniform float uAmount;
  void main() {
    vec2 q = vP * vec2(3.2, 0.9) + vec2(uSeed + uTime * 0.014, 0.0);
    float n = dsFbm(q + 0.8 * vec2(dsNoise(q * 1.7 + uTime * 0.02), dsNoise(q * 1.7 + 9.0)));
    float a = smoothstep(0.28, 0.66, n + 0.32 * (1.0 - abs(vP.y)) - 0.12);
    a *= smoothstep(1.0, 0.35, abs(vP.y)) * smoothstep(1.0, 0.7, abs(vP.x));
    gl_FragColor = vec4(0.0, 0.0, 0.0, a * uAmount);
  }`;

const FALL_FS = /* glsl */ `
  uniform float uSeed;
  void main() {
    float v = 0.5 - 0.5 * vP.y; // 0 at the lip
    float wide = mix(0.36, 0.8, v) + 0.1 * (dsNoise(vec2(v * 7.0, uSeed)) - 0.5);
    float x = vP.x + 0.14 * sin(v * 5.0 + uSeed);
    float body = 1.0 - smoothstep(wide - 0.16, wide, abs(x));
    float fall = v * 3.2 - uTime * 0.36 + 0.35 * v * v;
    float line = dsNoise(vec2(x * 11.0 + uSeed, fall)) * 0.6 + dsNoise(vec2(x * 23.0, fall * 1.6)) * 0.4;
    float ink = smoothstep(0.56, 0.78, line) * 0.42 * (1.0 - v * 0.75);
    float a = body * smoothstep(0.0, 0.03, v) * (1.0 - smoothstep(0.8, 1.0, v));
    gl_FragColor = vec4(ink * a, 0.0, 0.0, a);
  }`;

// Lantern light soaking into the paper round it.
const GLOW_FS = /* glsl */ `
  void main() {
    float r = length(vP);
    float d = (1.0 - smoothstep(0.0, 1.0, r)) * (0.5 + 0.06 * sin(uTime * 2.3) + 0.05 * sin(uTime * 5.1));
    gl_FragColor = vec4(0.0, 0.0, d * d * 1.6, 0.0);
  }`;

const SKY_FS = /* glsl */ `
  uniform float uSky;
  uniform float uNight;
  void main() {
    // broad wet washes laid sideways across the top of the sheet
    vec2 p = vP * vec2(1.0, 1.9); // the sheet runs on well above a tall screen
    vec2 q = p * vec2(1.7, 2.6);
    float n = dsFbm(q + vec2(uTime * 0.004, 4.0));
    float m = dsFbm(q * vec2(0.8, 2.2) + 7.0 + n * 1.4);
    float d = uSky * smoothstep(-0.35, 0.75, p.y + (n - 0.5) * 0.7) * (0.45 + 1.1 * m);
    float cloud = (0.05 + 0.2 * uNight) * smoothstep(0.5, 0.72, m) * smoothstep(0.0, 0.6, p.y);
    float speck = 0.0;
    if (uNight > 0.0) {
      // stars flicked off a brush: few, uneven, some large
      vec2 g = p * vec2(64.0, 30.0);
      float h = dsHash12(floor(g));
      vec2 o = vec2(fract(h * 71.3), fract(h * 317.7)) * 0.7 + 0.15;
      speck = step(0.9, h) * smoothstep(-0.3, -0.05, p.y) * (1.0 - smoothstep(0.02 + 0.07 * fract(h * 911.0), 0.05 + 0.09 * fract(h * 911.0), length((fract(g) - o) * vec2(1.0, 1.0))));
    }
    gl_FragColor = vec4(d * 0.85 + cloud * 0.7 + speck * 0.9, d * 1.3 + cloud, 0.0, 0.0);
  }`;

// Cranes in a loose skein. Each is a painted body between two painted wings, and the wings bend as
// they beat, slowly, a little out of step.
function createCranes(rng, uniforms, count) {
  const pos = []; // x along the bird or the wing's chord, y up the tile, z how far out along the wing
  const uv = [];
  const part = [];
  const index = [];
  const grid = (tile, which, nx) => {
    const [tx, ty, tw, th] = TILES[tile];
    const base = part.length;
    for (let i = 0; i <= nx; i++) {
      for (const v of [0, 1]) {
        pos.push(i / nx, v, 0);
        uv.push((tx + 2 + (i / nx) * (tw - 4)) / ATLAS_W, (ty + 2 + v * (th - 4)) / ATLAS_H);
        part.push(which);
      }
      if (i < nx) index.push(base + i * 2, base + i * 2 + 2, base + i * 2 + 1, base + i * 2 + 1, base + i * 2 + 2, base + i * 2 + 3);
    }
  };
  grid('craneWing', -1, 7);
  grid('craneBody', 0, 1);
  grid('craneWing', 1, 7);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(index);
  const at = [];
  for (let i = 0; i < count; i++) {
    const rank = Math.ceil(i / 2);
    const side = i % 2 ? 1 : -0.62;
    at.push(-rank * 1.75 + rng.range(-0.3, 0.3), side * rank * 0.82 + rng.range(-0.22, 0.22), rng.next(), 1 - rank * 0.05);
  }
  g.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(at), 4));
  g.instanceCount = count;
  const material = new THREE.ShaderMaterial({
    name: 'InkCranes',
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aPart;
      attribute vec4 aAt;
      varying vec2 vUv;
      varying float vShade;
      void main() {
        vUv = uv;
        vShade = aPart < -0.5 ? 0.62 : 1.0;
        float ph = uTime * (1.9 + 0.25 * aAt.z) + aAt.z * 5.0;
        // runs of slow beats, then a glide
        float power = 0.25 + 0.75 * smoothstep(-0.4, 0.4, sin(uTime * 0.21 + aAt.z * 4.0));
        vec2 p;
        if (abs(aPart) < 0.5) {
          p = (position.xy - vec2(0.52, 0.47)) * vec2(1.5, 0.75);
        } else {
          float o = position.x;
          // the tip trails the shoulder through the beat
          float a1 = 0.35 + 0.62 * power * sin(ph);
          float a2 = a1 + o * (0.1 + 0.75 * power * sin(ph - 1.1));
          float lift = o * sin(mix(a1, a2, 0.6));
          float reach = o * cos(a1) * 0.42;
          // the two wings are seen a little from below: one leans back, the other forward
          float chord = (position.y - 0.62) * 0.78;
          p = vec2(chord * 0.55 + 0.06 - reach * (aPart > 0.0 ? 1.0 : -0.35), lift * 1.05 + chord * 0.42 + 0.03);
        }
        p.y += 0.04 * cos(ph) * power;
        vec2 c = aAt.xy + vec2(0.16, 0.2) * sin(uTime * 0.3 + aAt.z * 30.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(c + p * aAt.w, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      varying vec2 vUv;
      varying float vShade;
      void main() { gl_FragColor = vec4(texture2D(uAtlas, vUv, -0.5).rgb * 2.2 * vShade, 0.0); }`,
    ...PIGMENT,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The sheet of paper. It works in the colours you finally see, so its last step runs the tone curve
// backwards: paper then comes out of ACES as exactly the paper that was picked.

const UNTONE_GLSL = /* glsl */ `
  vec3 untone(vec3 display) {
    vec3 c = pow(max(display, 0.0) * 0.9479 + 0.0521, vec3(2.4)); // sRGB to linear, near enough for paint
    const mat3 outInv = mat3(0.643038, 0.059269, 0.005962, 0.311187, 0.931436, 0.063929, 0.045775, 0.009295, 0.930118);
    const mat3 inInv = mat3(1.764740, -0.147028, -0.036337, -0.675778, 1.160251, -0.162436, -0.088963, -0.013223, 1.198773);
    vec3 y = clamp(outInv * c, 0.0, 0.985);
    vec3 a = 1.0 - 0.983729 * y;
    vec3 b = 0.0245786 - 0.432951 * y;
    vec3 v = (-b + sqrt(b * b + 4.0 * a * (0.000090537 + 0.238081 * y))) / (2.0 * a);
    return max(inInv * v, 0.0) * 0.6;
  }`;

function createSheet(renderer, inkScene, paper, M) {
  const target = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    depthBuffer: false,
  });
  const show = (hex) => ({ value: new THREE.Color(hex).convertLinearToSRGB() });
  const u = {
    uInk: { value: target.texture },
    uPaper: { value: paper },
    uRes: { value: new THREE.Vector2(4, 4) },
    uPaperCol: show(M.paper),
    uInkCol: show(M.ink),
    uWashCol: show(M.wash),
    uWash2Col: show(M.wash2 ?? M.wash),
    uAccentCol: show(M.accent),
    uWashAmount: { value: M.washAmount },
    uNight: { value: M.night ?? 0 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'InkPaper',
    uniforms: u,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader:
      UNTONE_GLSL +
      /* glsl */ `
      uniform sampler2D uInk;
      uniform sampler2D uPaper;
      uniform vec2 uRes;
      uniform vec3 uPaperCol;
      uniform vec3 uInkCol;
      uniform vec3 uWashCol;
      uniform vec3 uWash2Col;
      uniform vec3 uAccentCol;
      uniform float uWashAmount;
      uniform float uNight;
      varying vec2 vUv;
      void main() {
        float px = uRes.y / 1080.0; // everything here is sized for a 1080-line sheet
        vec2 q = gl_FragCoord.xy / uRes.y;
        vec4 sheet = texture2D(uPaper, q * 2.0);
        vec4 loose = texture2D(uPaper, q * 0.61 + 0.37);
        // ink creeps along the fibres, so no edge is ever quite clean
        vec2 creep = (sheet.gb - 0.5) * 4.0 + (loose.gb - 0.5) * 6.0;
        vec2 uv = vUv + creep * px / uRes;
        float lod = log2(max(px, 0.2));
        vec3 d = textureLod(uInk, uv, 0.0).rgb;
        vec3 near = textureLod(uInk, uv, max(lod + 3.0, 0.0)).rgb;
        vec3 wide = textureLod(uInk, uv, max(lod + 5.0, 0.0)).rgb;
        // pigment is carried to the rim of a wet patch and dries there; a little bleeds out beyond it
        vec3 rim = max(d - near, 0.0);
        d = max(mix(d, wide, vec3(0.1, 0.25, 0.06)), 0.0) + rim * vec3(0.55, 0.9, 0.35);
        // it settles in the hollows of the paper, most visibly in thin washes
        float tooth = sheet.r - 0.5;
        d *= 1.0 + vec3(1.5, 1.2, 0.6) * tooth * exp(-d * 1.3) + (loose.a - 0.5) * 0.5;
        d = max(d, 0.0);

        vec3 col = uPaperCol * (1.0 + 0.07 * tooth + 0.05 * (loose.a - 0.5));
        float away = length((vUv - 0.5) * vec2(0.8, 1.0));
        col *= mix(vec3(1.0), mix(vec3(0.96, 0.94, 0.89), vec3(0.72, 0.74, 0.8), uNight), smoothstep(0.3, 0.75, away));
        vec3 wash = mix(uWashCol, uWash2Col, smoothstep(0.35, 0.65, texture2D(uPaper, q * 0.11 + 0.2).a));
        col = mix(col, wash, 1.0 - exp(-d.g * uWashAmount));
        col = mix(col, uAccentCol, 1.0 - exp(-d.b * 2.4));
        col = mix(col, uInkCol, 1.0 - exp(-d.r * 1.75));
        gl_FragColor = vec4(untone(col), 1.0);
      }`,
    depthFunc: THREE.AlwaysDepth, // it still writes depth, which hides the sky dome for free
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.onBeforeRender = (r, scene, camera) => {
    renderer.getDrawingBufferSize(u.uRes.value);
    target.setSize(u.uRes.value.x, u.uRes.value.y);
    renderInto(renderer, target, inkScene, camera);
  };
  return { mesh, target };
}

export default {
  id: 'ink-mountains',
  title: 'Ink Mountains',
  subtitle: 'A river painted in ink, still wet on the paper',
  swatch: ['#f3e9d5', '#c8321d'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = rng.pick(MOODS);
    const narrow = clamp((1.5 - camera.aspect) / 1.0, 0, 1);
    const { target: atlas, tops } = paintAtlas(renderer, rng, noise, M, narrow > 0.5 ? 0.75 : 1);
    const ink = new THREE.Scene();
    const uTime = atmo.uniforms.uTime;
    const shared = { uAtlas: { value: atlas.texture }, uTime };

    // the tall mass stands on one side, the open water and the far peaks on the other
    const side = rng.sign();
    const squeeze = 1 - 0.52 * narrow;
    const X = (x) => side * x * squeeze;
    let next = Math.floor(rng.next() * COLUMNS);
    const col = () => 'col' + (next = (next + 1 + Math.floor(rng.next() * 3)) % COLUMNS);

    // A mountain is a huddle of towers: the tallest at the back, shorter ones standing in front of it.
    const huddle = (list, { x, z, high, count, spread, dens, soft = 0, mist, deep }) => {
      for (let i = 0; i < count; i++) {
        const k = i / Math.max(count - 1, 1);
        const off = i === 0 ? 0 : (i % 2 ? 1 : -1) * (0.35 + 0.65 * k) * spread * rng.range(0.75, 1.15);
        const size = high * (i === 0 ? 1 : (1 - 0.62 * Math.pow(k, 0.8)) * rng.range(0.82, 1.04));
        list.push({
          tile: col(), x: x + off, y: -size * 0.05, z: z + k * spread * 0.7, size, flip: rng.next() < 0.5,
          dens: dens * (0.82 + 0.3 * k), soft, bulge: 0.16, mist: mist * (1 - 0.35 * k), deep,
        });
      }
    };

    const farthest = [];
    for (let i = 0; i < 13; i++) {
      const x = -330 + 55 * i + rng.range(-18, 18);
      farthest.push({ tile: col(), x, y: -14, z: -470 + rng.range(-30, 30), size: rng.range(125, 215), flip: rng.next() < 0.5, dens: 0.2, soft: 2.4, mist: 40, deep: 5 });
    }
    const far = [];
    for (let i = 0; i < 6; i++) huddle(far, { x: -200 + 80 * i + rng.range(-16, 16), z: -265 + rng.range(-20, 20), high: rng.range(44, 82), count: 3, spread: 24, dens: 0.36, soft: 1.3, mist: 11, deep: 2.4 });
    const middle = [];
    huddle(middle, { x: X(rng.range(-70, -54)), z: -150, high: rng.range(60, 78), count: 4, spread: 20, dens: 0.52, soft: 0.5, mist: 9, deep: 1.5 });
    huddle(middle, { x: X(-104), z: -138, high: 58, count: 4, spread: 18, dens: 0.55, soft: 0.5, mist: 8, deep: 1.5 });
    huddle(middle, { x: X(rng.range(6, 18)), z: -165, high: rng.range(44, 60), count: 3, spread: 15, dens: 0.44, soft: 0.6, mist: 9, deep: 1.6 });
    huddle(middle, { x: X(92), z: -150, high: 88, count: 4, spread: 22, dens: 0.5, soft: 0.5, mist: 10, deep: 1.5 });
    middle.push({ tile: 'spit', x: X(-34), y: -2.2, z: -112, size: 10, flip: side > 0, dens: 0.55, soft: 0.3 });
    // The great rock is set by hand, so its waterfall always has a clear drop between the towers in front.
    const heroX = X(33);
    const heroSize = rng.range(58, 68);
    const summit = [];
    const cliff = [];
    const tower = (list, tile, dx, dz, size, dens = 1, flip = rng.next() < 0.5) =>
      list.push({ tile, x: heroX + side * dx * (1 - 0.15 * narrow), y: -size * 0.05, z: -90 + dz, size, flip, dens, bulge: 0.16, mist: 5 - dz * 0.15, deep: 1 });
    tower(summit, col(), 15, -8, heroSize * 0.84, 0.8);
    tower(summit, col(), -15, -5, heroSize * 0.72, 0.85);
    tower(summit, 'col' + Math.floor(rng.next() * LEDGE), 0, 0, heroSize);
    tower(cliff, col(), 22, 5, heroSize * 0.62);
    tower(cliff, col(), 10.5, 8, heroSize * 0.52, 1.05);
    tower(cliff, 'col' + LEDGE, -10.5, 9, heroSize * 0.46, 1.05, false);
    tower(cliff, col(), -19, 7, heroSize * 0.3, 1);
    tower(cliff, col(), 1, 14, heroSize * 0.19, 1.05);
    huddle(cliff, { x: heroX + side * 40, z: -78, high: 47, count: 4, spread: 12, dens: 1.05, mist: 4, deep: 1 });
    {
      const c = cliff.find((q) => q.tile === 'col' + LEDGE && q.flip === false);
      const [tx, ty] = tops['col' + LEDGE];
      cliff.push({ tile: 'pavilion', x: c.x + (tx / 1024 - 0.25) * c.size, y: c.y + (ty / 1024) * c.size - 2.9, z: c.z + 0.1, size: 12.5, dens: 1.15 });
    }
    cliff.push({ tile: 'spit2', x: X(17), y: -1.6, z: -62, size: 7, flip: side < 0, dens: 0.9 });
    // sometimes a second great rock stands across the water, and the river runs out between the two
    const gate = rng.next() < 0.5;
    if (gate) {
      huddle(cliff, { x: X(-47), z: -84, high: rng.range(50, 60), count: 6, spread: 15, dens: 1, mist: 5, deep: 1 });
      huddle(middle, { x: X(-14), z: -170, high: 50, count: 3, spread: 14, dens: 0.42, soft: 0.6, mist: 9, deep: 1.6 });
    }
    const front = [
      { tile: 'bank', x: X(gate ? -15.5 : -17.5), y: gate ? -3.3 : -2.4, z: -27, size: gate ? 14 : 17.5, flip: side < 0, dens: 1.1, sway: 0.05 },
      { tile: 'reeds', x: X(17), y: -1.9, z: -25, size: 7.0, flip: side > 0, dens: 1.0, sway: 0.14 },
      { tile: 'reeds', x: X(21.5), y: -2.4, z: -23, size: 8.6, flip: side < 0, dens: 1.15, sway: 0.16 },
    ];

    const add = (mesh) => (ink.add(mesh), mesh);
    const back = add(patch('InkSky', { uTime, uSky: { value: M.sky }, uNight: { value: M.night ?? 0 } }, SKY_FS, 0));
    back.position.set(0, 160, -900);
    back.scale.set(900, 800, 1);

    if (M.sun !== 'none') {
      const pig = { red: [0, 0, 0.85], pale: [0.03, 0.16, 0], moon: [1.5, 0, 0] }[M.sun];
      const sun = add(patch('InkSun', { uTime, uPig: { value: new THREE.Vector3(...pig) }, uHalo: { value: M.sun === 'moon' ? 0.05 : 0 } }, DISC_FS, 1));
      sun.position.set(X(-40), 232 + 30 * narrow, -600);
      sun.scale.setScalar(M.sun === 'red' ? 42 : 37);
    }
    add(cardMesh(farthest, shared, 2));
    const bank = (order, x, y, z, w, h, amount) => {
      const m = add(patch('InkMist', { uTime, uSeed: { value: rng.range(0, 90) }, uAmount: { value: amount } }, MIST_FS, order));
      m.position.set(x, y, z);
      m.scale.set(w, h, 1);
    };
    bank(3, 0, 34, -380, 420, 26, 0.8);
    add(cardMesh(far, shared, 4));
    bank(5, 0, 17, -205, 240, 13, 0.75);
    add(cardMesh(middle, shared, 6));
    bank(8, X(-10), 11, -108, 130, 8, 0.85);
    add(cardMesh(summit, shared, 9));
    const fall = add(patch('InkFall', { uTime, uSeed: { value: rng.range(0, 9) } }, FALL_FS, 9));
    fall.position.set(heroX - side * 1.2, 23, -88);
    fall.scale.set(4.2, 21, 1);
    add(cardMesh(cliff, shared, 10));

    const cranes = add(createCranes(rng, shared, 7));
    cranes.renderOrder = 7;

    // ripples: loose strokes on the open water, each breathing in and out on its own
    const ripples = [];
    for (let i = 0; i < 16; i++) {
      const z = -30 - 62 * Math.pow((i + rng.next()) / 16, 1.3);
      ripples.push({ tile: 'ripple' + (i % 3), x: X(-8) + rng.range(-0.5, 0.5) * (20 - z * 0.55), y: -0.2, z, size: rng.range(1.0, 1.9) * (0.7 - z * 0.008), dens: 0.42, flip: rng.next() < 0.5, sway: rng.range(0.3, 0.7) });
    }
    add(cardMesh(ripples, shared, 11));

    const boat = add(cardMesh([{ tile: 'boat', x: 0, y: -0.9, z: 0, size: 3.7, flip: side > 0, dens: 1.15 }], shared, 12));
    const wake = add(cardMesh([{ tile: 'ripple1', x: 0, y: -1.5, z: 0, size: 1.7, dens: 0.8 }], shared, 12));
    if (M.night) {
      const glow = patch('InkGlow', { uTime }, GLOW_FS, 12);
      glow.position.set(side * 1.9, 0.92, 0);
      glow.scale.setScalar(2.1);
      boat.add(glow);
    }
    add(cardMesh(front, shared, 13));

    if (M.snow) {
      // flakes are flecks of bare paper, which show against the washed sky and the rocks
      const flakes = createParticles({ rng, count: 1700, box: [110, 60, 90], color: ['#000000', 1], size: 0.3, velocity: [0.5, -1.5, 0.2], sway: 1.2, additive: false });
      flakes.object.material.fragmentShader = /* glsl */ `
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - smoothstep(0.25, 0.5, d)) * 0.9 * vAlpha);
        }`;
      Object.assign(flakes.object.material, PIGMENT);
      flakes.object.renderOrder = 14;
      ink.add(flakes.object);
      addUpdater(flakes.update);
    }

    const sheet = createSheet(renderer, ink, createPaper(rng), M);
    scene.add(sheet.mesh);
    // the scene is thrown away object by object: hand it the things it cannot see
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      atlas.dispose();
      sheet.target.dispose();
      ink.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
    };
    scene.add(keeper);

    const drift = rng.range(0, 6);
    addUpdater((t) => {
      const bx = X(-7) + 5 * Math.sin(t * 0.017 + drift);
      const bob = 0.1 * Math.sin(t * 0.9) + 0.06 * Math.sin(t * 1.43);
      boat.position.set(bx, bob, -43);
      boat.rotation.z = 0.016 * Math.sin(t * 0.8);
      wake.position.set(bx, 0, -42.8);
      // the skein crosses the open sky, leaves the sheet, and after a while comes back
      const s = (t * 1.5 + 74) % 230;
      cranes.position.set(side * (-95 + s) * (0.6 + 0.4 * squeeze), 38 + 9 * Math.sin(s * 0.02) + 6 * narrow, -115);
      cranes.scale.set(side * 5.2, 5.2, 5.2);
    });

    return {
      post: { exposure: 1, bloom: [0, 0.1, 10], vignette: 0.06, grade: {} },
      cameraAt(t, pos, target) {
        const x = 8 * Math.sin(t * 0.021 + drift) * (1 - 0.35 * narrow);
        const z = 4 * Math.sin(t * 0.013 + 1);
        pos.set(x, 7.4 + 0.9 * Math.sin(t * 0.017), z);
        target.set(x * 0.42, 17.5 + 6 * narrow + 0.8 * Math.sin(t * 0.011), -80);
      },
    };
  },
};
