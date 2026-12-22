import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL, SKY_GLSL } from '../atmosphere.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { createFlutter } from '../flora.js';
import { DEG, clamp, lerp, lin, smoothstep, sunDirection } from '../util.js';

// Inside a Victorian palm house: white iron ribs, a curved roof of many small panes, palms, ferns and
// a pool of giant lily pads. Everything is one mesh drawn by one shader, and the light is worked out
// exactly rather than baked: for any point the shader follows the line to the sun out to the roof
// (the cross-section is three ellipses and two walls, so this is a handful of square roots), finds
// which pane it leaves by and how close it passes to the ribs, bars and purlins, and then crosses the
// palm crowns on the way. The same test, taken at a few points along each line of sight, lights the
// warm humid air, so the shafts carry the shadow of every bar.
//
// Metres. The floor is y = 0, the hall runs along z (the eye looks towards -z) and is mirrored in x.

const W = 12; // the outer walls
const WALL = 3; // the glass of the outer walls stops here and the aisle roof begins
const COL = 7; // the line of columns, and the clerestory above them
const SILL = 9; // the clerestory
const SPRING = 11; // where the great vault starts
const VAULT = [7, 7.5]; // its half width and rise
const AISLE = [5, 6];
const RIB = 3.6;
const BAR = 0.6; // glazing bars run up the curve, this far apart
const PURLIN = 2.4; // purlins run along the hall, this far apart up the curve
const Z1 = 4 * RIB; // the near end
const Z0 = Z1 - 16 * RIB; // the far end
const GALLERY = { y: 7, x0: 5.4 };
const POOL = { x: 0, z: -4, r: 4.6, rim: 0.5, y: 0.3 };
const STAIR = { x: -4.1, z: -12.2, r: 1.15 };
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
const TAU = Math.PI * 2;

// surface kinds, read by the shader
const IRON = 0, GLASS = 1, STONE = 2, TILE = 3, SOIL = 4, LEAF = 5, TRUNK = 6, FERN = 7, PAD = 8, PETAL = 9, LAMP = 10, WATER = 11, GRATE = 12, BRICK = 13;

const MOODS = {
  morning: {
    sun: ['#fff2dc', 3.4], az: -38, el: 38, sky: { zenith: ['#4f8ad0', 0.85], horizon: ['#cfe2ec', 0.95], ground: ['#7c8a70', 0.6] },
    clouds: { cover: 0.42, scale: 1.4, lit: ['#ffffff', 1.25], shade: ['#9fb4cc', 0.85], opacity: 0.9, height: 0.3, wind: [0.004, 0.0015] },
    amb: ['#d4e4dc', 0.5], bounce: ['#a8a070', 0.2], haze: ['#d4e0cc', 0.45], hazeK: 0.0045, air: 0.075, mist: 0.24, wet: 0.25,
    water: '#16382e', iron: '#f0ede4', leafTint: [1, 1, 1],
    post: { exposure: 0.95, bloom: [0.32, 0.6, 0.95], vignette: 0.38, grade: { contrast: 1.1, saturation: 1.12, lift: '#020604', gain: '#fffdf6' } },
  },
  golden: {
    sun: ['#ffbe74', 4.0], az: -58, el: 17, sky: { zenith: ['#5b7cba', 0.95], horizon: ['#ffd0a0', 1.15], ground: ['#6a5a44', 0.55] },
    clouds: { cover: 0.32, scale: 1.3, lit: ['#ffe0c0', 1.3], shade: ['#8a7c9c', 0.8], opacity: 0.85, height: 0.28, wind: [0.004, 0.001] },
    amb: ['#e8d4b4', 0.42], bounce: ['#b08850', 0.24], haze: ['#f0cc98', 0.55], hazeK: 0.0055, air: 0.12, mist: 0.2, wet: 0.2,
    water: '#1c3428', iron: '#f2e8dc', leafTint: [1.04, 1.0, 0.9],
    post: { exposure: 0.98, bloom: [0.42, 0.62, 0.9], vignette: 0.42, grade: { contrast: 1.08, saturation: 1.12, lift: '#060402', gain: '#fff8ec' } },
  },
  rain: {
    rain: true,
    sun: ['#e0ecea', 0.16], az: -20, el: 62, sky: { zenith: ['#6e7e84', 0.85], horizon: ['#aeb9b6', 0.95], ground: ['#4e5a50', 0.5] },
    clouds: { cover: 0.98, scale: 1.1, lit: ['#bcc6c6', 0.95], shade: ['#5e6a70', 0.65], opacity: 1, height: 0.3, wind: [0.012, 0.004] },
    amb: ['#c4d4cc', 1.05], bounce: ['#7c8a6c', 0.2], haze: ['#a8b8b0', 0.7], hazeK: 0.018, air: 0.03, mist: 0.42, wet: 0.85,
    water: '#142c26', iron: '#e4e6e0', leafTint: [0.9, 1.02, 0.96],
    post: { exposure: 1.06, bloom: [0.3, 0.6, 0.95], vignette: 0.44, grade: { contrast: 1.06, saturation: 0.96, lift: '#030605', gain: '#f6fffa' } },
  },
  night: {
    night: true,
    sun: ['#9cb6ff', 0.28], az: 150, el: 52, sky: { zenith: ['#060c24', 0.5], horizon: ['#1c2848', 0.6], ground: ['#0a0e14', 0.3] },
    clouds: { cover: 0.25, scale: 1.4, lit: ['#5a6c9c', 0.35], shade: ['#1a2238', 0.3], opacity: 0.7, height: 0.3, wind: [0.003, 0.001] },
    amb: ['#3a4c70', 0.07], bounce: ['#6a4a24', 0.03], haze: ['#4a3a24', 0.32], hazeK: 0.014, air: 0.05, mist: 0.18, wet: 0.35,
    water: '#0c1a18', iron: '#e8e2d8', leafTint: [1, 1, 1], lamp: ['#ffb46a', 5.0],
    post: { exposure: 1.12, bloom: [0.6, 0.7, 0.8], vignette: 0.5, grade: { contrast: 1.06, saturation: 1.1, lift: '#020308', gain: '#fffaf0' } },
  },
};

// ------------------------------------------------------------------------------------- the section

// Half the cross-section, from the foot of the outer wall to the ridge: [x, y, arc, part], where arc
// is the distance up that part of the roof the purlins and panes are laid out by (the shader works
// out the same numbers from the shape). Parts: 0 vault, 1 clerestory, 2 aisle roof, 3 wall.
function halfSection() {
  const out = [];
  for (let i = 0; i <= 3; i++) out.push([W, (WALL * i) / 3, (WALL * i) / 3, 3]);
  for (let i = 1; i <= 14; i++) {
    const a = (i / 14) * Math.PI * 0.5;
    out.push([COL + AISLE[0] * Math.cos(a), WALL + AISLE[1] * Math.sin(a), a * 5.5, 2]);
  }
  for (let i = 1; i <= 2; i++) out.push([COL, SILL + i, SILL + i - SPRING, 1]);
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 0.5;
    out.push([VAULT[0] * Math.cos(a), SPRING + VAULT[1] * Math.sin(a), a * 7.25, 0]);
  }
  return out;
}
const SECTION = halfSection();
// height of the roof above |x|, for placing things under it
function roofY(x) {
  x = Math.abs(x);
  if (x <= COL) return SPRING + VAULT[1] * Math.sqrt(Math.max(1 - (x / VAULT[0]) ** 2, 0));
  return WALL + AISLE[1] * Math.sqrt(Math.max(1 - ((x - COL) / AISLE[0]) ** 2, 0));
}

// ------------------------------------------------------------------------------------- geometry

export function makeGeo() {
  const pos = [], nor = [], col = [], inf = [], uv = [];
  const st = { kind: IRON, color: [1, 1, 1], occ: 1, sway: 0, phase: 0 };
  const V = new THREE.Vector3();
  const vert = (p, n, u = 0, v = 0, sw = null) => {
    pos.push(p[0], p[1], p[2]);
    V.set(n[0], n[1], n[2]).normalize();
    nor.push(V.x, V.y, V.z);
    col.push(st.color[0], st.color[1], st.color[2]);
    inf.push(st.kind, st.occ, sw ?? st.sway, st.phase);
    uv.push(u, v);
  };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const api = {
    st,
    pen(o) {
      Object.assign(st, { occ: 1, sway: 0, phase: 0 }, o);
      return api;
    },
    vert,
    tri(a, b, c, n = null) {
      const f = n ?? cross(sub(b, a), sub(c, a));
      if (Math.hypot(...f) < 1e-12) return;
      vert(a, f);
      vert(b, f);
      vert(c, f);
    },
    quad(a, b, c, d, n = null) {
      api.tri(a, b, c, n);
      api.tri(a, c, d, n);
    },
    // fn(u, v) -> [x, y, z, nx, ny, nz, uvx, uvy]
    grid(nu, nv, fn) {
      const at = [];
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) at.push(fn(i / nu, j / nv));
      for (let i = 0; i < nu; i++) {
        for (let j = 0; j < nv; j++) {
          const a = at[i * (nv + 1) + j], b = at[(i + 1) * (nv + 1) + j], c = at[(i + 1) * (nv + 1) + j + 1], d = at[i * (nv + 1) + j + 1];
          for (const q of [a, b, c, a, c, d]) vert([q[0], q[1], q[2]], [q[3], q[4], q[5]], q[6] ?? 0, q[7] ?? 0);
        }
      }
    },
    box(cx, cy, cz, w, h, d) {
      const [x0, x1, y0, y1, z0, z1] = [cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, cz - d / 2, cz + d / 2];
      api.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
      api.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
      api.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
      api.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
      api.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
      api.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    },
    // a round tube through points; r a number or a function of the fraction along
    tube(pts, r, sides = 6, swayAt = null) {
      const L = [0];
      for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
      const total = L[L.length - 1] || 1;
      const T = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3();
      const rings = pts.map((p, i) => {
        const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
        T.set(...sub(b, a)).normalize();
        X.set(0, 1, 0);
        if (Math.abs(T.y) > 0.9) X.set(1, 0, 0);
        X.cross(T).normalize();
        Y.crossVectors(T, X);
        const rr = typeof r === 'function' ? r(L[i] / total) : r;
        const sw = swayAt ? swayAt(L[i] / total) : null;
        return Array.from({ length: sides + 1 }, (_, s) => {
          const a2 = (s / sides) * TAU;
          const c = Math.cos(a2), si = Math.sin(a2);
          const n = [X.x * c + Y.x * si, X.y * c + Y.y * si, X.z * c + Y.z * si];
          return [[p[0] + n[0] * rr, p[1] + n[1] * rr, p[2] + n[2] * rr], n, L[i], s / sides, sw];
        });
      });
      for (let i = 0; i < pts.length - 1; i++) {
        for (let s = 0; s < sides; s++) {
          const q = [rings[i][s], rings[i + 1][s], rings[i + 1][s + 1], rings[i][s + 1]];
          for (const k of [0, 1, 2, 0, 2, 3]) vert(q[k][0], q[k][1], q[k][2], q[k][3], q[k][4]);
        }
      }
    },
    // a surface of revolution: profile [[r, y]]; uv = (r, angle)
    lathe(cx, cy, cz, profile, seg, a0 = 0, a1 = TAU) {
      const norms = profile.map((q, i) => {
        const a = profile[Math.max(i - 1, 0)], b = profile[Math.min(i + 1, profile.length - 1)];
        const dr = b[0] - a[0], dy = b[1] - a[1];
        const l = Math.hypot(dr, dy) || 1;
        return [dy / l, -dr / l];
      });
      for (let j = 0; j < profile.length - 1; j++) {
        for (let i = 0; i < seg; i++) {
          const q = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([ii, jj]) => {
            const a = a0 + ((a1 - a0) * ii) / seg;
            const [r, y] = profile[jj];
            const [nr, ny] = norms[jj];
            return [[cx + Math.cos(a) * r, cy + y, cz - Math.sin(a) * r], [Math.cos(a) * nr, ny, -Math.sin(a) * nr], r, a];
          });
          for (const k of [0, 1, 2, 0, 2, 3]) vert(q[k][0], q[k][1], q[k][2], q[k][3]);
        }
      }
    },
    // eye: draw the triangles nearest it first (default: the nearest +z first); back(kind): how far to
    // push that kind of surface back in the order
    geometry({ eye = null, back = (k) => (k === GLASS ? 1e4 : k === TILE || k === SOIL ? 5e3 : 0) } = {}) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 4));
      g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
      // The eye stays near the +z end looking down the hall, so draw the nearest triangles first and
      // let the depth test skip whatever they hide; the glass and the floor, which lie behind it all,
      // go last.
      const n = pos.length / 9;
      const key = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const k = inf[i * 12];
        const cx = (pos[i * 9] + pos[i * 9 + 3] + pos[i * 9 + 6]) / 3, cy = (pos[i * 9 + 1] + pos[i * 9 + 4] + pos[i * 9 + 7]) / 3, cz = (pos[i * 9 + 2] + pos[i * 9 + 5] + pos[i * 9 + 8]) / 3;
        key[i] = (eye ? -Math.hypot(cx - eye[0], cy - eye[1], cz - eye[2]) : cz) - back(k);
      }
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => key[b] - key[a]);
      const idx = new Uint32Array(n * 3);
      order.forEach((t, i) => idx.set([t * 3, t * 3 + 1, t * 3 + 2], i * 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      return g;
    },
  };
  return api;
}

// A rectangular section swept along a path in the plane z: w along z, d into the hall.
function ribAlong(G, pts, z, w, d) {
  const n = pts.length;
  const frames = pts.map((p, i) => {
    const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    return [-ty / l, tx / l]; // the path runs anticlockwise, so this points into the hall
  });
  const P = (i, s, k) => [pts[i][0] + frames[i][0] * d * k, pts[i][1] + frames[i][1] * d * k, z + s * w * 0.5];
  for (let i = 0; i < n - 1; i++) {
    const nA = [frames[i][0], frames[i][1], 0], nB = [frames[i + 1][0], frames[i + 1][1], 0];
    G.vert(P(i, -1, 1), nA); G.vert(P(i + 1, -1, 1), nB); G.vert(P(i + 1, 1, 1), nB);
    G.vert(P(i, -1, 1), nA); G.vert(P(i + 1, 1, 1), nB); G.vert(P(i, 1, 1), nA);
    for (const s of [-1, 1]) {
      const f = [0, 0, s];
      G.vert(P(i, s, 0), f); G.vert(P(i + 1, s, 0), f); G.vert(P(i + 1, s, 1), f);
      G.vert(P(i, s, 0), f); G.vert(P(i + 1, s, 1), f); G.vert(P(i, s, 1), f);
    }
  }
}

// the whole section, foot to foot
function fullSection() {
  const right = SECTION.map(([x, y]) => [x, y]);
  const left = SECTION.map(([x, y]) => [-x, y]).reverse();
  return [...right, ...left.slice(1)];
}

// a flat iron hoop standing in the plane x = const (its faces look along x)
function hoop(G, x, y, z, R, w, n) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU, b = ((i + 1) / n) * TAU;
    const P = (q, r) => [x, y + Math.sin(q) * r, z + Math.cos(q) * r];
    G.quad(P(a, R - w), P(b, R - w), P(b, R + w), P(a, R + w), [1, 0, 0]);
  }
}

function hall(G, P) {
  const ironC = lin(P.iron).map((c) => Math.sqrt(c));
  const sec = fullSection();
  // --- glass: the section swept the length of the hall; uv = (arc, part)
  G.pen({ kind: GLASS, color: [1, 1, 1] });
  for (const s of [1, -1]) {
    for (let i = 0; i < SECTION.length - 1; i++) {
      const [x0, y0, a0, k0] = SECTION[i];
      const [x1, y1, a1, k1] = SECTION[i + 1];
      const part = Math.max(k0, k1) === 3 && Math.min(k0, k1) === 2 ? 2 : k1;
      const arcs = part === k0 ? [a0, a1] : [part === 2 ? 0 : a0, a1];
      const nrm = [-(y1 - y0) * s, x1 - x0, 0];
      const q = [[s * x0, y0, Z1, arcs[0]], [s * x1, y1, Z1, arcs[1]], [s * x1, y1, Z0, arcs[1]], [s * x0, y0, Z0, arcs[0]]];
      for (const k of [0, 1, 2, 0, 2, 3]) G.vert(q[k].slice(0, 3), nrm, q[k][3], part);
    }
  }
  // the two ends, fanned from the middle of the floor
  for (const z of [Z0, Z1]) {
    const dir = z === Z0 ? 1 : -1;
    for (let i = 0; i < sec.length - 1; i++) {
      G.vert([0, 0, z], [0, 0, dir], 0, 4);
      G.vert([sec[i][0], sec[i][1], z], [0, 0, dir], 0, 4);
      G.vert([sec[i + 1][0], sec[i + 1][1], z], [0, 0, dir], 0, 4);
    }
  }
  // --- ribs over every bay, heavier at the ends
  G.pen({ kind: IRON, color: ironC });
  for (let k = 0; k <= 16; k++) {
    const end = k === 0 || k === 16;
    ribAlong(G, sec, Z1 - k * RIB, end ? 0.3 : 0.16, end ? 0.24 : 0.3);
  }
  // mullions and transoms on the glass ends, and a fan over the doors
  for (const z of [Z0 + 0.06, Z1 - 0.06]) {
    for (let x = -10.8; x <= 10.81; x += 1.2) {
      const top = roofY(x) - 0.05;
      G.box(x, top / 2, z, 0.07, top, 0.08);
    }
    for (const y of [0.9, 3.4, 5.9, 8.4, 10.9, 13.4, 15.9]) {
      let half = 0;
      for (let x = 0; x < W; x += 0.05) if (roofY(x) > y) half = x;
      G.box(0, y, z, half * 2, 0.08, 0.1);
    }
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * Math.PI;
      G.tube([[0, 3.4, z], [Math.cos(a) * 1.8, 3.4 + Math.sin(a) * 1.8, z]], 0.03, 4);
    }
    G.tube(Array.from({ length: 21 }, (_, i) => [Math.cos((i / 20) * Math.PI) * 1.8, 3.4 + Math.sin((i / 20) * Math.PI) * 1.8, z]), 0.055, 5);
  }
  // purlins along the hall, at the same places up the curve as the shader's
  const runZ = (x, y, w, h) => G.box(x, y, (Z0 + Z1) / 2, w, h, Z1 - Z0);
  for (const s of [1, -1]) {
    for (let k = 1; k * PURLIN < 11.39; k++) {
      const a = (k * PURLIN) / 7.25;
      runZ(s * (VAULT[0] - 0.08) * Math.cos(a), SPRING + (VAULT[1] - 0.08) * Math.sin(a), 0.1, 0.1);
    }
    for (let k = 1; k * PURLIN < 8.6; k++) {
      const a = (k * PURLIN) / 5.5;
      runZ(s * (COL + (AISLE[0] - 0.08) * Math.cos(a)), WALL + (AISLE[1] - 0.08) * Math.sin(a), 0.09, 0.09);
    }
    // lattice girders at the clerestory sill and the springing, and the wall plate
    for (const y of [SILL, SPRING]) {
      runZ(s * (COL - 0.05), y + 0.22, 0.24, 0.08);
      runZ(s * (COL - 0.05), y - 0.22, 0.24, 0.08);
      for (let z = Z0 + RIB * 0.1; z < Z1; z += RIB / 5) hoop(G, s * (COL - 0.05), y, z, 0.17, 0.025, z < -16 ? 6 : 10);
    }
    runZ(s * (W - 0.1), WALL, 0.22, 0.16);
    // brick dwarf wall and its stone cap
    G.pen({ kind: BRICK, color: [0.62, 0.34, 0.24] });
    G.grid(1, 48, (u, v) => [s * (W - 0.16), u * 0.9, lerp(Z1, Z0, v), -s, 0, 0, 0, 0]);
    G.pen({ kind: STONE, color: [0.8, 0.77, 0.7] });
    G.box(s * (W - 0.1), 0.95, (Z0 + Z1) / 2, 0.36, 0.1, Z1 - Z0);
    G.pen({ kind: IRON, color: ironC });
  }
  G.box(0, SPRING + VAULT[1] - 0.1, (Z0 + Z1) / 2, 0.22, 0.14, Z1 - Z0); // ridge

  // --- columns, with knee brackets up into the girders and under the gallery
  for (let k = 1; k <= 15; k++) {
    const z = Z1 - k * RIB;
    for (const s of [1, -1]) {
      const x = s * COL;
      G.pen({ kind: IRON, color: ironC });
      G.lathe(x, 0, z, [[0.001, 0], [0.32, 0], [0.32, 0.25], [0.26, 0.32], [0.2, 0.42], [0.15, 0.6], [0.14, SILL - 1], [0.17, SILL - 0.75], [0.26, SILL - 0.45], [0.3, SILL - 0.4], [0.17, SILL - 0.35], [0.13, SILL - 0.2], [0.13, SPRING - 0.4], [0.22, SPRING - 0.3], [0.13, SPRING - 0.2], [0.13, SPRING]], 12);
      for (const dz of [-1, 1]) {
        G.tube(Array.from({ length: 9 }, (_, i) => {
          const a = (i / 8) * Math.PI * 0.5;
          return [x, SILL - 1.3 + Math.sin(a), z + dz * (1 - Math.cos(a))];
        }), 0.04, 4);
      }
      const gx = s * (GALLERY.x0 + 0.1);
      G.tube(Array.from({ length: 9 }, (_, i) => {
        const a = (i / 8) * Math.PI * 0.5;
        return [lerp(x, gx, 1 - Math.cos(a)), GALLERY.y - 0.12 - (1 - Math.sin(a)) * 1.3, z];
      }), 0.05, 5);
    }
  }

  // --- the gallery: a pierced plate on brackets, with railings
  for (const s of [1, -1]) {
    G.pen({ kind: GRATE, color: ironC });
    G.grid(2, 64, (u, v) => [s * lerp(GALLERY.x0, COL + 0.05, u), GALLERY.y, lerp(Z1, Z0, v), 0, 1, 0]);
    G.pen({ kind: IRON, color: ironC });
    G.grid(1, 64, (u, v) => [s * lerp(COL + 0.05, GALLERY.x0, u), GALLERY.y - 0.36, lerp(Z1, Z0, v), 0, -1, 0]);
    G.grid(1, 64, (u, v) => [s * GALLERY.x0, GALLERY.y - 0.36 * (1 - u), lerp(Z1, Z0, v), -s, 0, 0]);
    for (let z = Z0 + 0.2; z < Z1; z += 0.4) hoop(G, s * (GALLERY.x0 - 0.01), GALLERY.y - 0.18, z, 0.15, 0.016, z < -16 ? 6 : 10);
    const rx = s * (GALLERY.x0 + 0.04);
    const gap = (z) => s < 0 && Math.abs(z - STAIR.z) < 0.6;
    G.box(rx, GALLERY.y + 1.02, (Z0 + Z1) / 2, 0.07, 0.05, Z1 - Z0);
    G.box(rx, GALLERY.y + 0.12, (Z0 + Z1) / 2, 0.04, 0.04, Z1 - Z0);
    G.box(rx, GALLERY.y + 0.62, (Z0 + Z1) / 2, 0.03, 0.03, Z1 - Z0);
    for (let z = Z0 + 0.06; z < Z1; z += 0.13) {
      if (gap(z) || (z < -16 && Math.round((z - Z0) / 0.13) % 2)) continue;
      G.quad([rx, GALLERY.y + 0.12, z - 0.011], [rx, GALLERY.y + 0.12, z + 0.011], [rx, GALLERY.y + 0.62, z + 0.011], [rx, GALLERY.y + 0.62, z - 0.011], [1, 0, 0]);
      G.quad([rx - 0.011, GALLERY.y + 0.12, z], [rx + 0.011, GALLERY.y + 0.12, z], [rx + 0.011, GALLERY.y + 0.62, z], [rx - 0.011, GALLERY.y + 0.62, z], [0, 0, 1]);
    }
    for (let z = Z0 + 0.2; z < Z1; z += 0.4) if (!gap(z)) hoop(G, rx, GALLERY.y + 0.82, z, 0.17, 0.013, z < -16 ? 6 : 12);
  }
  // lamps on posts along the railings
  const lamps = [];
  for (let k = 1; k <= 15; k += 2) {
    const z = Z1 - k * RIB;
    for (const s of [1, -1]) {
      const x = s * (GALLERY.x0 + 0.04);
      G.pen({ kind: IRON, color: [0.22, 0.22, 0.2] });
      G.tube([[x, GALLERY.y + 1.0, z], [x, GALLERY.y + 1.55, z]], 0.03, 5);
      G.lathe(x, GALLERY.y + 1.53, z, [[0.001, 0], [0.07, 0.0], [0.06, 0.05], [0.001, 0.06]], 8);
      G.pen({ kind: LAMP, color: [1, 0.85, 0.6] });
      G.lathe(x, GALLERY.y + 1.58, z, Array.from({ length: 6 }, (_, i) => [Math.sin((i / 5) * Math.PI) * 0.15 + 0.001, 0.15 - Math.cos((i / 5) * Math.PI) * 0.15]), 10);
      lamps.push([x, GALLERY.y + 1.73, z]);
    }
  }

  // --- the spiral stair up to the gallery
  {
    const { x, z, r } = STAIR;
    const steps = 30;
    const turn = TAU * 1.25;
    const a0 = Math.PI * 0.5;
    G.pen({ kind: IRON, color: ironC });
    G.lathe(x, 0, z, [[0.001, 0], [0.2, 0], [0.2, 0.15], [0.08, 0.25], [0.07, GALLERY.y + 1.1], [0.1, GALLERY.y + 1.15], [0.001, GALLERY.y + 1.2]], 10);
    const at = (i) => a0 + (turn * i) / steps;
    const hy = (i) => (GALLERY.y * i) / steps;
    for (let i = 1; i <= steps; i++) {
      const a = at(i - 0.5), b = at(i + 0.5);
      const y = hy(i);
      G.pen({ kind: GRATE, color: ironC });
      const P0 = [x + Math.cos(a) * 0.08, y, z - Math.sin(a) * 0.08];
      const P1 = [x + Math.cos(a) * r, y, z - Math.sin(a) * r];
      const P2 = [x + Math.cos(b) * r, y, z - Math.sin(b) * r];
      const P3 = [x + Math.cos(b) * 0.08, y, z - Math.sin(b) * 0.08];
      G.quad(P0, P1, P2, P3, [0, 1, 0]);
      const dn = (p) => [p[0], p[1] - 0.04, p[2]];
      G.quad(dn(P3), dn(P2), dn(P1), dn(P0), [0, -1, 0]);
      G.quad(P1, dn(P1), dn(P2), P2);
      G.pen({ kind: IRON, color: ironC });
      const bx = x + Math.cos(a) * r * 0.96, bz = z - Math.sin(a) * r * 0.96;
      G.tube([[bx, y, bz], [bx, y + 0.92, bz]], 0.013, 3);
    }
    const helix = (rr, lift, n = 120) => Array.from({ length: n + 1 }, (_, i) => {
      const f = 0.5 + ((steps - 0.2) * i) / n;
      const a = at(f);
      return [x + Math.cos(a) * rr, hy(f) + lift, z - Math.sin(a) * rr];
    });
    G.tube(helix(r * 0.96, 0.92), 0.028, 5);
    G.tube(helix(r, -0.06), 0.03, 4);
    // a short bridge to the gallery
    const tx = Math.min(x + Math.cos(at(steps)) * r, x - 0.4);
    G.pen({ kind: GRATE, color: ironC });
    G.quad([tx, GALLERY.y, z - 0.55], [tx, GALLERY.y, z + 0.55], [-GALLERY.x0, GALLERY.y, z + 0.55], [-GALLERY.x0, GALLERY.y, z - 0.55], [0, 1, 0]);
  }

  // --- floor, beds and the pool
  G.pen({ kind: TILE, color: [1, 1, 1] });
  G.grid(24, 96, (u, v) => [lerp(-W, W, u), 0, lerp(Z1, Z0, v), 0, 1, 0]);
  const bedTop = 0.24;
  const kerb = (pts) => {
    G.pen({ kind: STONE, color: [0.74, 0.72, 0.66] });
    for (let i = 0; i < pts.length - 1; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz) || 1;
      const nx = -dz / l, nz = dx / l;
      const h = 0.07;
      for (const s of [-1, 1]) G.quad([a[0] + nx * h * s, 0, a[1] + nz * h * s], [b[0] + nx * h * s, 0, b[1] + nz * h * s], [b[0] + nx * h * s, bedTop + 0.04, b[1] + nz * h * s], [a[0] + nx * h * s, bedTop + 0.04, a[1] + nz * h * s], [nx * s, 0, nz * s]);
      G.quad([a[0] - nx * h, bedTop + 0.04, a[1] - nz * h], [b[0] - nx * h, bedTop + 0.04, b[1] - nz * h], [b[0] + nx * h, bedTop + 0.04, b[1] + nz * h], [a[0] + nx * h, bedTop + 0.04, a[1] + nz * h], [0, 1, 0]);
    }
  };
  const ringR = POOL.r + POOL.rim + 1.5;
  const inner = (z) => {
    const d = Math.abs(z - POOL.z);
    return d < ringR ? Math.max(1.7, Math.sqrt(ringR * ringR - d * d)) : 1.7;
  };
  for (const s of [1, -1]) {
    G.pen({ kind: SOIL, color: [0.3, 0.22, 0.15], occ: 0.75 });
    G.grid(6, 120, (u, v) => {
      const z = lerp(Z1 - 0.2, Z0 + 0.2, v);
      return [s * lerp(inner(z), COL - 0.4, u), bedTop, z, 0, 1, 0];
    });
    G.grid(4, 96, (u, v) => [s * lerp(COL + 0.4, W - 0.45, u), bedTop, lerp(Z1 - 0.2, Z0 + 0.2, v), 0, 1, 0]);
    kerb(Array.from({ length: 121 }, (_, i) => {
      const z = lerp(Z1 - 0.2, Z0 + 0.2, i / 120);
      return [s * inner(z), z];
    }));
    kerb([[s * (COL - 0.4), Z1 - 0.2], [s * (COL - 0.4), Z0 + 0.2]]);
    kerb([[s * (COL + 0.4), Z1 - 0.2], [s * (COL + 0.4), Z0 + 0.2]]);
  }
  const { x: px, z: pz, r: pr, rim, y: wy } = POOL;
  G.pen({ kind: STONE, color: [0.82, 0.79, 0.72] });
  G.lathe(px, 0, pz, [[pr - 0.02, wy - 0.3], [pr, 0.42], [pr + 0.05, 0.47], [pr + rim, 0.45], [pr + rim + 0.05, 0.38], [pr + rim + 0.05, 0]], 72);
  G.pen({ kind: WATER, color: [1, 1, 1] });
  G.grid(36, 6, (u, v) => {
    const a = u * TAU;
    const r = pr * (1 - v) + 0.001;
    return [px + Math.cos(a) * r, wy, pz + Math.sin(a) * r, 0, 1, 0];
  });
  // a small fountain in the middle: a bowl on a stem
  G.pen({ kind: STONE, color: [0.8, 0.77, 0.7] });
  G.lathe(px, 0, pz, [[0.26, 0.2], [0.24, 0.32], [0.13, 0.6], [0.16, 1.08], [0.35, 1.2], [0.72, 1.4], [0.78, 1.52], [0.7, 1.46], [0.001, 1.5]], 28);
  return { lamps };
}

// ------------------------------------------------------------------------------------------ plants

const green = (rng, base, spread = 0.12) => base.map((c) => c * (1 + rng.range(-spread, spread)));

// One pinnate frond: a spine that arches up and over, with leaflets down both sides.
// The eye stays near here, so far plants get fewer, wider leaflets: tiny triangles cost a lot to draw.
const EYE = [0, 2.6, 9.6];
const detail = (p) => clamp(13 / Math.hypot(p[0] - EYE[0], p[1] - EYE[1], p[2] - EYE[2]), 0.3, 1);

function frond(G, rng, { base, az, rise, len, droop, stations: full, leaflet, width: thin, color, tip, sway, phase, curl = 0, hang = 0.5 }) {
  const k = detail(base);
  const stations = Math.max(5, Math.round(full * k));
  const width = (thin * full) / stations;
  const dir = [Math.cos(az), 0, Math.sin(az)];
  const across = [-dir[2], 0, dir[0]];
  const pts = [];
  const tang = [];
  let p = base.slice();
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const e = rise - droop * Math.pow(t, 1.4) - curl * Math.pow(t, 6);
    const d = [dir[0] * Math.cos(e), Math.sin(e), dir[2] * Math.cos(e)];
    pts.push(p.slice());
    tang.push(d);
    p = [p[0] + (d[0] * len) / stations, p[1] + (d[1] * len) / stations, p[2] + (d[2] * len) / stations];
  }
  G.pen({ kind: LEAF, color: color.map((c) => c * 0.85), phase, occ: 0.8 });
  for (let i = 0; i < stations; i += 2) {
    const j = Math.min(i + 2, stations);
    const w0 = 0.035 * (1 - i / stations) + 0.01, w1 = 0.035 * (1 - j / stations) + 0.01;
    const A = pts[i], B = pts[j];
    G.st.sway = sway * (i / stations) ** 2;
    const sw1 = sway * (j / stations) ** 2;
    const nrm = [0, 1, 0];
    G.vert([A[0] - across[0] * w0, A[1], A[2] - across[2] * w0], nrm, i / stations, 0);
    G.vert([B[0] - across[0] * w1, B[1], B[2] - across[2] * w1], nrm, j / stations, 0, sw1);
    G.vert([B[0] + across[0] * w1, B[1], B[2] + across[2] * w1], nrm, j / stations, 0, sw1);
    G.vert([A[0] - across[0] * w0, A[1], A[2] - across[2] * w0], nrm, i / stations, 0);
    G.vert([B[0] + across[0] * w1, B[1], B[2] + across[2] * w1], nrm, j / stations, 0, sw1);
    G.vert([A[0] + across[0] * w0, A[1], A[2] + across[2] * w0], nrm, i / stations, 0);
  }
  for (let i = 2; i <= stations; i++) {
    const t = i / stations;
    const T = tang[i];
    const up = [-T[0] * T[1], 1 - T[1] * T[1], -T[2] * T[1]];
    const ln = leaflet * Math.pow(Math.sin(Math.PI * (0.12 + 0.81 * t)), 0.7) * (1 - 0.25 * t);
    const w = width * (0.6 + 0.4 * Math.sin(Math.PI * t));
    const c = [0, 1, 2].map((k) => lerp(color[k], tip[k], t * t) * (1 + rng.range(-0.08, 0.08)));
    for (const s of [-1, 1]) {
      const fan = 0.75 + rng.range(-0.08, 0.08);
      const dd = [0, 1, 2].map((k) => across[k] * s * Math.cos(fan) + T[k] * Math.sin(fan) * 0.8 - up[k] * hang * (0.5 + t));
      const l = Math.hypot(...dd);
      const D = dd.map((q) => q / l);
      const S = pts[i];
      const a = [S[0] - T[0] * w * 0.5, S[1] - T[1] * w * 0.5, S[2] - T[2] * w * 0.5];
      const b = [S[0] + T[0] * w * 0.5, S[1] + T[1] * w * 0.5, S[2] + T[2] * w * 0.5];
      const m = [S[0] + D[0] * ln * 0.45 + T[0] * w * 0.35, S[1] + D[1] * ln * 0.45 - ln * 0.05, S[2] + D[2] * ln * 0.45 + T[2] * w * 0.35];
      const e = [S[0] + D[0] * ln, S[1] + D[1] * ln - ln * 0.18 * hang, S[2] + D[2] * ln];
      const nrm = [0, 1, 2].map((k) => up[k] + across[k] * s * 0.25);
      G.st.color = c;
      G.st.occ = 0.45 + 0.55 * smoothstep(0, 0.6, t);
      G.st.sway = sway * t * t;
      // uv: along the leaflet, and across it (midrib at 0), as on every other leaf
      G.vert(a, nrm, 0, -1); G.vert(b, nrm, 0, 1); G.vert(m, nrm, 0.45, 1);
      G.vert(a, nrm, 0, -1); G.vert(m, nrm, 0.45, 1); G.vert(e, nrm, 1, 0);
    }
  }
}

// A fan palm's leaf: pleated segments in a half circle, their tips split and hanging.
function fanLeaf(G, rng, { base, az, rise, stalk, radius, color, sway, phase }) {
  const dir = [Math.cos(az) * Math.cos(rise), Math.sin(rise), Math.sin(az) * Math.cos(rise)];
  const hub = [base[0] + dir[0] * stalk, base[1] + dir[1] * stalk - stalk * 0.12, base[2] + dir[2] * stalk];
  G.pen({ kind: TRUNK, color: [0.4, 0.42, 0.24], phase });
  G.tube([base, [lerp(base[0], hub[0], 0.5), lerp(base[1], hub[1], 0.5) + 0.1, lerp(base[2], hub[2], 0.5)], hub], 0.035, 3, (q) => sway * q * 0.6);
  const across = [-Math.sin(az), 0, Math.cos(az)];
  const fwd = [Math.cos(az), 0, Math.sin(az)];
  const tilt = rise * 0.9 + 0.25 + rng.range(-0.2, 0.2);
  const plane = [fwd[0] * Math.cos(tilt), Math.sin(tilt), fwd[2] * Math.cos(tilt)];
  const nrm = [-fwd[0] * Math.sin(tilt), Math.cos(tilt), -fwd[2] * Math.sin(tilt)];
  const segs = Math.max(10, Math.round(26 * detail(base)));
  G.pen({ kind: LEAF, color, phase });
  const pt = (kk, r) => {
    const ph = lerp(-1.5, 1.5, kk / segs);
    const dx = Math.cos(ph), dy = Math.sin(ph);
    const fold = (Math.round(kk) % 2 ? 1 : -1) * r * 0.09 * radius;
    const hang = r * r * 0.35 * radius + (r > 0.62 ? (r - 0.62) * (r - 0.62) * 2.6 * radius : 0);
    return [0, 1, 2].map((c) => hub[c] + (plane[c] * dx + across[c] * dy) * r * radius + nrm[c] * (fold - hang));
  };
  for (let k = 0; k < segs; k++) {
    const tone = 0.92 + 0.16 * (k % 2);
    for (let j = 0; j < 4; j++) {
      const r0 = 0.08 + (j / 4) * 0.92, r1 = 0.08 + ((j + 1) / 4) * 0.92;
      const k1 = k + (j >= 2 ? 0.82 : 1);
      G.st.color = color.map((c) => c * tone);
      G.st.occ = 0.55 + 0.45 * r0;
      G.st.sway = sway * (0.6 + 0.4 * r0);
      const a = pt(k, r0), b = pt(k1, r0), c = pt(k1, r1), d = pt(k, r1);
      G.vert(a, nrm, r0, -1); G.vert(b, nrm, r0, 1); G.vert(c, nrm, r1, 1);
      G.vert(a, nrm, r0, -1); G.vert(c, nrm, r1, 1); G.vert(d, nrm, r1, -1);
    }
  }
}

function palm(G, rng, crowns, { x, z, h, lean = 0, kind = 'feather', color, small = false }) {
  const sc = small ? 0.65 : 1;
  const phase = rng.range(0, 60);
  const la = rng.range(0, TAU);
  const bend = rng.range(0.02, 0.06);
  const trunk = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    const k = lean * t * h + bend * Math.sin(t * Math.PI) * h;
    return [x + Math.cos(la) * k, h * t, z + Math.sin(la) * k];
  });
  const top = trunk[12];
  G.pen({ kind: TRUNK, color: kind === 'fan' ? [0.42, 0.36, 0.3] : [0.56, 0.5, 0.42], phase, occ: 0.85 });
  G.tube(trunk, (q) => lerp(kind === 'fan' ? 0.27 : 0.26, kind === 'fan' ? 0.21 : 0.16, q) * (q < 0.04 ? 1.3 : 1) * sc, 10);
  // old leaf bases round the top
  G.pen({ kind: TRUNK, color: kind === 'fan' ? [0.4, 0.34, 0.26] : [0.42, 0.44, 0.26], phase, occ: 0.6 });
  const r0 = kind === 'fan' ? 0.21 : 0.16;
  G.lathe(top[0], top[1] - 0.9 * sc, top[2], [[r0, 0], [r0 * 1.15, 0.35], [r0 * 1.3, 0.75], [r0 * 1.1, 1.0], [0.05, 1.1]].map(([r, y]) => [r * sc, y * sc]), 10);
  const base = [top[0], top[1] + 0.9 * sc, top[2]];
  if (kind === 'fan') {
    const n = 26;
    for (let i = 0; i < n; i++) {
      const ring_ = i / n;
      fanLeaf(G, rng, { base, az: i * 2.39996 + rng.range(-0.2, 0.2), rise: lerp(1.35, -0.5, ring_) + rng.range(-0.12, 0.12), stalk: lerp(0.9, 1.5, ring_) * sc, radius: rng.range(0.95, 1.25) * sc, color: green(rng, color), sway: 0.05, phase: phase + i });
    }
    if (crowns) crowns.push({ c: [base[0], base[1] + 0.6, base[2]], r: 3.4, spokes: 18, density: 0.75, fine: 2 });
  } else {
    const n = 20;
    for (let i = 0; i < n; i++) {
      const ring_ = i / n;
      frond(G, rng, {
        base, az: i * 2.39996 + rng.range(-0.15, 0.15), rise: lerp(1.3, 0.55, ring_) + rng.range(-0.1, 0.1), len: rng.range(3.2, 4.0) * lerp(0.7, 1, ring_), droop: lerp(1.6, 2.6, ring_), stations: 22,
        leaflet: rng.range(0.8, 1.0), width: 0.04, color: green(rng, color), tip: green(rng, color.map((c, k) => c * [1.1, 1.08, 0.75][k])), sway: 0.07, phase: phase + i * 1.7, hang: 1.1,
      });
    }
    if (crowns) crowns.push({ c: [base[0], base[1] + 0.3, base[2]], r: 4.0, spokes: 16, density: 0.8, fine: 1 });
  }
}

function treeFern(G, rng, crowns, { x, z, h, color }) {
  const phase = rng.range(0, 60);
  const lean = [rng.range(-0.25, 0.25), rng.range(-0.25, 0.25)];
  const trunk = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    return [x + lean[0] * t * h * 0.3, h * t, z + lean[1] * t * h * 0.3];
  });
  G.pen({ kind: FERN, color: [0.36, 0.27, 0.19], phase, occ: 0.8 });
  G.tube(trunk, (q) => lerp(0.2, 0.15, q) * (1 + 0.08 * Math.sin(q * 40)), 9);
  const top = trunk[12];
  G.lathe(top[0], top[1], top[2], [[0.15, 0], [0.13, 0.08], [0.08, 0.14], [0.001, 0.16]], 9);
  const n = 16;
  for (let i = 0; i < n; i++) {
    const ring_ = i / n;
    frond(G, rng, {
      base: [top[0], top[1] + 0.05, top[2]], az: i * 2.39996, rise: lerp(1.25, 0.5, ring_) + rng.range(-0.1, 0.1), len: rng.range(2.2, 2.9), droop: lerp(1.2, 2.0, ring_), stations: 24,
      leaflet: rng.range(0.42, 0.55), width: 0.07, color: green(rng, color), tip: green(rng, color.map((c, k) => c * [1.15, 1.15, 0.8][k])), sway: 0.06, phase: phase + i, curl: 0.4, hang: 0.25,
    });
  }
  // young fronds, still curled
  G.pen({ kind: FERN, color: [0.42, 0.36, 0.2], phase });
  for (let i = 0; i < 4; i++) {
    const a = i * 1.7;
    G.tube(Array.from({ length: 12 }, (_, k) => {
      const t = k / 11;
      const r = 0.18 * (1 - t * 0.7);
      const b = t * 4.5;
      return [top[0] + Math.cos(a) * (0.12 + r * Math.sin(b)), top[1] + 0.1 + t * 0.35 + r * (1 - Math.cos(b)) * 0.6, top[2] + Math.sin(a) * (0.12 + r * Math.sin(b))];
    }), (q) => 0.03 * (1 - q * 0.5), 4);
  }
  
}

// Big paddle leaves on soft stems, torn along their veins.
function banana(G, rng, crowns, { x, z, h, color, stems = 3, scale = 1 }) {
  const phase = rng.range(0, 60);
  for (let s = 0; s < stems; s++) {
    const sx = x + rng.range(-0.5, 0.5) * scale, sz = z + rng.range(-0.5, 0.5) * scale;
    const hh = h * rng.range(0.7, 1.05);
    G.pen({ kind: TRUNK, color: [0.46, 0.5, 0.3], phase, occ: 0.8 });
    G.tube([[sx, 0, sz], [sx, hh * 0.5, sz], [sx, hh, sz]], (q) => lerp(0.17, 0.11, q) * scale, 8);
    const leaves = 7;
    for (let i = 0; i < leaves; i++) {
      const az = i * 2.39996 + s;
      const ring_ = i / leaves;
      const len = rng.range(1.9, 2.5) * scale;
      const wide = rng.range(0.32, 0.42) * scale;
      const rise = lerp(1.2, 0.35, ring_);
      const dir = [Math.cos(az), 0, Math.sin(az)];
      const across = [-dir[2], 0, dir[0]];
      const steps = 10;
      const spine = [];
      let p = [sx, hh - 0.1, sz];
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const e = rise - 1.6 * t * t * (0.6 + ring_);
        spine.push({ p: p.slice(), e });
        const d = [dir[0] * Math.cos(e), Math.sin(e), dir[2] * Math.cos(e)];
        const step = k === 0 ? 0.6 * scale : len / steps;
        p = [p[0] + d[0] * step, p[1] + d[1] * step, p[2] + d[2] * step];
      }
      G.pen({ kind: LEAF, color: green(rng, color), phase: phase + i * 2 });
      const tears = Array.from({ length: steps }, () => rng.next() < 0.35);
      const half = (t) => wide * Math.pow(Math.sin(Math.PI * Math.min(t * 1.05, 1)), 0.5);
      for (let k = 1; k < steps; k++) {
        const t0 = k / steps, t1 = (k + 1) / steps;
        for (const side of [-1, 1]) {
          const P = (kk, f) => {
            const sp = spine[kk];
            const up = [-dir[0] * Math.sin(sp.e), Math.cos(sp.e), -dir[2] * Math.sin(sp.e)];
            const w = half(kk / steps) * f;
            return [sp.p[0] + across[0] * side * w - up[0] * 0.18 * f * w, sp.p[1] - 0.18 * f * w * up[1] - f * f * w * 0.25, sp.p[2] + across[2] * side * w - up[2] * 0.18 * f * w];
          };
          const e = spine[k].e;
          const nrm = [-dir[0] * Math.sin(e) + across[0] * side * 0.2, Math.cos(e), -dir[2] * Math.sin(e) + across[2] * side * 0.2];
          for (const [f0, f1] of [[0, 0.5], [0.5, 1]]) {
            const a = P(k, f0), b = P(k + 1, f0), c = P(k + 1, f1), d = P(k, f1);
            if (tears[k] && side > 0 && f0 > 0) {
              c[0] -= dir[0] * 0.04;
              c[2] -= dir[2] * 0.04;
            }
            G.st.sway = 0.08 * t0 * (0.5 + f0);
            G.st.occ = 0.55 + 0.45 * t0;
            G.vert(a, nrm, t0, side * f0); G.vert(b, nrm, t1, side * f0); G.vert(c, nrm, t1, side * f1);
            G.vert(a, nrm, t0, side * f0); G.vert(c, nrm, t1, side * f1); G.vert(d, nrm, t0, side * f1);
          }
        }
      }
    }
  }
  if (crowns) crowns.push({ c: [x, h * 0.95, z], r: 2.4, spokes: 7, density: 0.85, fine: 0 });
}

// A clump of heart-shaped leaves on long stalks, low in the beds.
function aroid(G, rng, { x, z, size, color }) {
  const phase = rng.range(0, 60);
  const n = 5 + Math.floor(rng.next() * 4);
  for (let i = 0; i < n; i++) {
    const az = rng.range(0, TAU);
    const reach = size * rng.range(0.4, 0.9);
    const hgt = size * rng.range(0.5, 1.0) + 0.24;
    const tip = [x + Math.cos(az) * reach, hgt, z + Math.sin(az) * reach];
    G.pen({ kind: LEAF, color: color.map((c) => c * 0.8), phase: phase + i, occ: 0.7 });
    G.tube([[x, 0.24, z], [lerp(x, tip[0], 0.4), hgt * 1.05, lerp(z, tip[2], 0.4)], tip], 0.018, 3, (q) => q * 0.04);
    const L = size * rng.range(0.55, 0.8);
    const fwd = [Math.cos(az), -0.55, Math.sin(az)];
    const fl = Math.hypot(...fwd);
    const F = fwd.map((q) => q / fl);
    const A = [-Math.sin(az), 0, Math.cos(az)];
    const N = [F[1] * A[2] - F[2] * A[1], F[2] * A[0] - F[0] * A[2], F[0] * A[1] - F[1] * A[0]];
    const Nn = N[1] < 0 ? N.map((q) => -q) : N;
    G.pen({ kind: LEAF, color: green(rng, color), phase: phase + i, sway: 0.04, occ: 0.8 });
    const outline = (a) => {
      const t = a / Math.PI;
      const r = L * (0.55 * Math.sin(Math.PI * t) + 0.5 * t * t) * (1 + 0.15 * Math.sin(Math.PI * t * 2));
      return [r * Math.cos(a * 0.98), r * Math.sin(a * 0.98) * 0.75];
    };
    const segs = 10;
    for (const side of [-1, 1]) {
      for (let k = 0; k < segs; k++) {
        const [u0, v0] = outline((k / segs) * Math.PI);
        const [u1, v1] = outline(((k + 1) / segs) * Math.PI);
        const P = (u, v) => [0, 1, 2].map((c) => tip[c] + F[c] * u + A[c] * v * side - (Nn[c] * v * v * 0.25) / L);
        G.vert(tip, Nn, 0, 0);
        G.vert(P(u0, v0), Nn, u0 / L, (side * v0) / L);
        G.vert(P(u1, v1), Nn, u1 / L, (side * v1) / L);
      }
    }
  }
}

// A rosette of strap leaves round a red flower spike.
function bromeliad(G, rng, { x, z, color, bract }) {
  const phase = rng.range(0, 60);
  for (let i = 0; i < 14; i++) {
    const az = i * 2.39996;
    const dir = [Math.cos(az), 0, Math.sin(az)];
    const lift = rng.range(0.6, 1.0);
    const pts = Array.from({ length: 6 }, (_, k) => {
      const t = k / 5;
      return [x + dir[0] * 0.55 * t, 0.26 + lift * 0.45 * t - 0.4 * t * t * t, z + dir[2] * 0.55 * t];
    });
    const A = [-dir[2], 0, dir[0]];
    G.pen({ kind: LEAF, color: green(rng, color), phase, occ: 0.75, sway: 0.01 });
    for (let k = 0; k < 5; k++) {
      const w0 = 0.05 * (1 - (k / 5) * 0.8), w1 = 0.05 * (1 - ((k + 1) / 5) * 0.8);
      const p0 = pts[k], p1 = pts[k + 1];
      G.st.color = green(rng, color.map((c, j) => c * [1, 1, 1][j] * (k === 4 ? 1.2 : 1)));
      G.vert([p0[0] - A[0] * w0, p0[1], p0[2] - A[2] * w0], [0, 1, 0], k / 5, -1);
      G.vert([p0[0] + A[0] * w0, p0[1], p0[2] + A[2] * w0], [0, 1, 0], k / 5, 1);
      G.vert([p1[0] + A[0] * w1, p1[1], p1[2] + A[2] * w1], [0, 1, 0], (k + 1) / 5, 1);
      G.vert([p0[0] - A[0] * w0, p0[1], p0[2] - A[2] * w0], [0, 1, 0], k / 5, -1);
      G.vert([p1[0] + A[0] * w1, p1[1], p1[2] + A[2] * w1], [0, 1, 0], (k + 1) / 5, 1);
      G.vert([p1[0] - A[0] * w1, p1[1], p1[2] - A[2] * w1], [0, 1, 0], (k + 1) / 5, -1);
    }
  }
  G.pen({ kind: PETAL, color: bract, phase });
  for (let i = 0; i < 9; i++) {
    const a = i * 2.39996;
    const y = 0.42 + i * 0.05;
    const p = [x + Math.cos(a) * 0.06, y, z + Math.sin(a) * 0.06];
    const q = [x + Math.cos(a) * 0.16, y + 0.12, z + Math.sin(a) * 0.16];
    const r = [x + Math.cos(a + 0.5) * 0.06, y, z + Math.sin(a + 0.5) * 0.06];
    G.tri(r, p, q);
    G.tri([x, y - 0.06, z], p, r);
  }
}

// A string of small leaves hanging from a rail.
function vine(G, rng, { top, len, color }) {
  const phase = rng.range(0, 60);
  const n = Math.max(4, Math.round(len / 0.12));
  const pts = Array.from({ length: n + 1 }, (_, i) => [top[0] + Math.sin(i * 0.5 + phase) * 0.03, top[1] - (i / n) * len, top[2] + Math.cos(i * 0.4 + phase) * 0.03]);
  G.pen({ kind: LEAF, color: color.map((c) => c * 0.7), phase });
  G.tube(pts, 0.008, 3, (q) => 0.25 * q * q);
  for (let i = 1; i <= n; i++) {
    const p = pts[i];
    const fr = i / n;
    const a = rng.range(0, TAU);
    const s = 0.075 * (1 - fr * 0.4) * rng.range(0.7, 1.2);
    const d = [Math.cos(a) * s, -s * 0.5, Math.sin(a) * s];
    const side = [-Math.sin(a) * s * 0.5, 0, Math.cos(a) * s * 0.5];
    const nrm = [Math.cos(a) * 0.4, 0.5, Math.sin(a) * 0.4];
    G.pen({ kind: LEAF, color: green(rng, color, 0.15), phase, sway: 0.25 * fr * fr, occ: 0.85 });
    G.vert(p, nrm, 0, 0);
    G.vert([p[0] + d[0] * 0.5 + side[0], p[1] + d[1] * 0.5, p[2] + d[2] * 0.5 + side[2]], nrm, 0.5, 1);
    G.vert([p[0] + d[0], p[1] + d[1], p[2] + d[2]], nrm, 1, 0);
    G.vert(p, nrm, 0, 0);
    G.vert([p[0] + d[0], p[1] + d[1], p[2] + d[2]], nrm, 1, 0);
    G.vert([p[0] + d[0] * 0.5 - side[0], p[1] + d[1] * 0.5, p[2] + d[2] * 0.5 - side[2]], nrm, 0.5, -1);
  }
}

function lilies(G, rng) {
  const { x: px, z: pz, r: pr, y: wy } = POOL;
  const placed = [];
  const fits = (x, z, r) => Math.hypot(x - px, z - pz) + r < pr - 0.05 && Math.hypot(x - px, z - pz) - r > 0.85 && placed.every((q) => Math.hypot(x - q[0], z - q[1]) > r + q[2] + 0.04);
  const pads = [];
  // the giant ones, rims turned up
  for (let tries = 0; tries < 400 && pads.length < 6; tries++) {
    const r = rng.range(0.75, 1.15);
    const a = rng.range(0, TAU), d = rng.range(1, pr);
    const x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
    if (!fits(x, z, r)) continue;
    placed.push([x, z, r]);
    pads.push([x, z, r, 1]);
  }
  for (let tries = 0; tries < 800 && pads.length < 26; tries++) {
    const r = rng.range(0.22, 0.42);
    const a = rng.range(0, TAU), d = rng.range(1, pr);
    const x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
    if (!fits(x, z, r)) continue;
    placed.push([x, z, r]);
    pads.push([x, z, r, 0]);
  }
  for (const [x, z, r, big] of pads) {
    G.pen({ kind: PAD, color: green(rng, big ? [0.36, 0.5, 0.2] : [0.3, 0.46, 0.2], 0.1), phase: rng.range(0, 60) });
    const y = wy + 0.012;
    const a0 = rng.range(0, TAU);
    if (big) G.lathe(x, y, z, [[0.001, 0], [r * 0.97, 0.005], [r, 0.03], [r + 0.012, 0.08], [r + 0.02, 0.1]], 40, a0, a0 + TAU);
    else G.lathe(x, y, z, [[0.001, 0], [r, 0.004]], 18, a0 + 0.25, a0 + TAU - 0.25);
  }
  // a few flowers
  for (const [x0, z0, r] of pads.filter((p) => !p[3]).slice(0, 5)) {
    const x = x0 + r * 0.4, z = z0 - r * 0.3;
    G.pen({ kind: PETAL, color: rng.pick([[1, 0.62, 0.78], [1, 0.72, 0.84], [1, 0.9, 0.94]]) });
    for (let k = 0; k < 3; k++) {
      const open = [1.15, 0.75, 0.4][k];
      const len = [0.2, 0.17, 0.13][k];
      for (let i = 0; i < 8; i++) {
        const a = ((i + k * 0.5) / 8) * TAU;
        const d = [Math.cos(a) * Math.sin(open), Math.cos(open), Math.sin(a) * Math.sin(open)];
        const s = [-Math.sin(a) * 0.045, 0, Math.cos(a) * 0.045];
        const b = [x, wy + 0.04 + k * 0.015, z];
        const m = [b[0] + d[0] * len * 0.5, b[1] + d[1] * len * 0.5, b[2] + d[2] * len * 0.5];
        const t = [b[0] + d[0] * len, b[1] + d[1] * len, b[2] + d[2] * len];
        const nrm = [-d[0] * d[1], 1.2 - d[1] * d[1], -d[2] * d[1]];
        G.vert(b, nrm, 0, 0); G.vert([m[0] + s[0], m[1], m[2] + s[2]], nrm, 0.5, 1); G.vert(t, nrm, 1, 0);
        G.vert(b, nrm, 0, 0); G.vert(t, nrm, 1, 0); G.vert([m[0] - s[0], m[1], m[2] - s[2]], nrm, 0.5, -1);
      }
    }
    G.pen({ kind: PETAL, color: [1, 0.82, 0.2] });
    G.lathe(x, wy + 0.06, z, [[0.04, 0.0], [0.04, 0.04], [0.001, 0.05]], 8);
  }
}

function garden(G, rng, P) {
  const crowns = [];
  const C = (c) => c.map((q, i) => q * P.leafTint[i]);
  const palmGreen = C([0.3, 0.46, 0.16]);
  const fanGreen = C([0.26, 0.44, 0.22]);
  const fernGreen = C([0.36, 0.56, 0.18]);
  const banGreen = C([0.42, 0.6, 0.2]);
  const aroidGreen = C([0.2, 0.38, 0.14]);
  const flip = rng.sign();
  const palms = [
    [-5.4, -0.2, 10.5, 0.03, 'feather'], [5.3, -8.2, 12.3, 0.02, 'feather'], [-4.8, -9.0, 7.0, 0.02, 'fan'], [4.9, 1.8, 6.5, 0.03, 'fan'],
    [-4.5, -20.5, 13.0, 0.015, 'feather'], [4.2, -25.5, 11.0, 0.03, 'feather'], [-3.6, -32.5, 7.5, 0.02, 'fan'], [4.4, -37.5, 13.5, 0.02, 'feather'],
    [-4.6, 9.5, 8.5, 0.03, 'feather'], [3.8, -16.5, 6.0, 0.02, 'fan'], [-0.2, -41.0, 15.0, 0.01, 'feather'],
  ];
  for (const [x, z, h, lean, kind] of palms) palm(G, rng, crowns, { x: x * flip, z, h: h * rng.range(0.94, 1.04), lean, kind, color: kind === 'fan' ? fanGreen : palmGreen });
  const ferns = [[9.6, -2.5, 3.4], [-9.4, 3.5, 2.8], [9.2, -13, 3.8], [-9.8, -15.5, 3.2], [2.8, 5.2, 2.6], [-2.9, -15.5, 2.4], [9.5, 8.5, 3.0], [-9.2, -27, 3.6], [9.4, -31, 3.0], [2.6, -28.5, 2.2], [-9.6, 11, 3.4]];
  for (const [x, z, h] of ferns) treeFern(G, rng, crowns, { x: x * flip, z, h: h * rng.range(0.9, 1.1), color: fernGreen });
  for (const [x, z, h] of [[-9.2, -6.5, 3.6], [9.0, -21.5, 3.9], [-9.4, -38, 3.4], [9.3, 4.6, 3.2]]) banana(G, rng, crowns, { x: x * flip, z, h, color: banGreen });
  // more tree ferns and young palms filling the beds
  const more = [[3.2, -21.5], [-3.0, -26.0], [5.6, -30.5], [-5.6, -36.5], [3.0, -34.5], [-2.8, 4.2], [5.8, 6.8], [-6.0, -16.5], [5.9, -12.5], [-9.0, -21.0], [9.8, -26.5], [-9.6, -32.0], [9.7, -36.5], [-9.9, 7.8], [9.6, 12.0], [-3.2, -39.5]];
  more.forEach(([x, z], i) => {
    if (i % 3 === 2) palm(G, rng, null, { x: x * flip, z, h: rng.range(3.2, 4.6), lean: 0.04, kind: 'fan', color: fanGreen, small: true });
    else treeFern(G, rng, crowns, { x: x * flip, z, h: rng.range(1.8, 3.6), color: fernGreen });
  });
  // the beds' undergrowth
  const inBed = (x, z) => {
    const ax = Math.abs(x);
    const ring_ = POOL.r + POOL.rim + 1.7;
    const innerBed = ax > 2.0 && ax < COL - 0.6 && Math.hypot(x - POOL.x, z - POOL.z) > ring_;
    const outerBed = ax > COL + 0.6 && ax < W - 0.6;
    return (innerBed || outerBed) && z < Z1 - 0.6 && z > Z0 + 0.6 && Math.hypot(x - STAIR.x, z - STAIR.z) > STAIR.r + 0.4;
  };
  let n = 0;
  for (let tries = 0; tries < 3000 && n < (LITE ? 110 : 170); tries++) {
    const x = rng.range(-W, W), z = rng.range(Z0, Z1);
    if (!inBed(x, z)) continue;
    n++;
    const pick = rng.next();
    if (pick < 0.08) banana(G, rng, null, { x, z, h: rng.range(1.1, 1.7), color: C([0.3, 0.5, 0.2]), stems: 2, scale: 0.5 });
    else if (pick < 0.42) aroid(G, rng, { x, z, size: rng.range(0.7, 1.4), color: aroidGreen });
    else if (pick < 0.88) {
      const ph = rng.range(0, 60);
      const k = 5 + Math.floor(rng.next() * 3);
      for (let i = 0; i < k; i++) frond(G, rng, { base: [x, 0.25, z], az: i * 2.39996 + ph, rise: rng.range(0.9, 1.3), len: rng.range(0.8, 1.3), droop: 2.0, stations: 9, leaflet: 0.18, width: 0.04, color: green(rng, fernGreen), tip: green(rng, C([0.5, 0.66, 0.2])), sway: 0.03, phase: ph + i, hang: 0.3 });
    } else bromeliad(G, rng, { x, z, color: C([0.3, 0.42, 0.2]), bract: rng.pick([[1, 0.16, 0.1], [1, 0.35, 0.08], [0.95, 0.12, 0.35]]) });
  }
  // vines from the gallery and the purlins
  const vineGreen = C([0.28, 0.48, 0.16]);
  for (let i = 0; i < (LITE ? 40 : 70); i++) {
    const s = rng.sign();
    const z = rng.range(Z0 + 1, Z1 - 1);
    if (s < 0 && Math.abs(z - STAIR.z) < 1) continue;
    if (rng.next() < 0.6) vine(G, rng, { top: [s * (GALLERY.x0 - 0.02), GALLERY.y - 0.05, z], len: rng.range(0.8, 3.6), color: vineGreen });
    else {
      const a = (rng.pick([1, 2, 3]) * PURLIN) / 5.5;
      vine(G, rng, { top: [s * (COL + (AISLE[0] - 0.2) * Math.cos(a)), WALL + (AISLE[1] - 0.2) * Math.sin(a), z], len: rng.range(1, 3.5), color: vineGreen });
    }
  }
  return crowns;
}

// ------------------------------------------------------------------------------------------ shaders

const f = (x) => Number(x).toFixed(4);

const VERT = /* glsl */ `
attribute vec3 aCol;
attribute vec4 aInfo;
attribute vec2 aUv;
uniform float uTime;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec4 vI;
varying vec2 vU;
void main() {
  vec3 p = position;
  float sw = aInfo.z;
  if (sw > 0.0) {
    float ph = aInfo.w;
    p.x += (sin(uTime * 0.53 + ph) + 0.45 * sin(uTime * 1.31 + ph * 2.3)) * sw;
    p.z += (cos(uTime * 0.47 + ph * 1.3) + 0.45 * sin(uTime * 1.17 + ph)) * sw;
    p.y += sin(uTime * 0.71 + ph * 0.7) * sw * 0.35;
  }
  vP = p;
  vN = normal;
  vC = aCol;
  vI = aInfo;
  vU = aUv;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const LIGHT_GLSL = /* glsl */ `
uniform vec3 uL;           // towards the sun (or the moon)
uniform vec3 uSun;
uniform vec4 uCrown[NC];   // centre, radius
uniform vec4 uCrownS[NC];  // spokes, phase, density, fineness
uniform float uMist;
uniform float uRainy;
uniform ivec2 uN;          // crowns, lamps: not constants, so that no driver unrolls the loops

// the far root of a line and an ellipse of the cross-section
float farRoot(vec2 o, vec2 d, vec2 c, vec2 r) {
  vec2 q = (o - c) / r;
  vec2 e = d / r;
  float A = max(dot(e, e), 1e-8);
  float B = dot(q, e);
  float D = B * B - A * (dot(q, q) - 1.0);
  if (D < 0.0) return -1.0;
  return (-B + sqrt(D)) / A;
}

// Where a line from inside the hall leaves it. h = (along the hall, or across on the ends; up the roof;
// which part: 0 vault, 1 clerestory, 2 aisle roof, 3 wall, 4 end).
float roofHit(vec3 o, vec3 d, out vec3 h) {
  float best = 1e5;
  h = vec3(0.0, 0.0, 4.0);
  float t = farRoot(o.xy, d.xy, vec2(0.0, ${f(SPRING)}), vec2(${f(VAULT[0])}, ${f(VAULT[1])}));
  vec2 q = o.xy + d.xy * t;
  if (t > 0.0 && q.y >= ${f(SPRING)}) { best = t; h = vec3(o.z + d.z * t, atan((q.y - ${f(SPRING)}) / ${f(VAULT[1])}, abs(q.x) / ${f(VAULT[0])} + 1e-5) * 7.25, 0.0); }
  for (int k = 0; k < 2; k++) {
    float s = k == 0 ? 1.0 : -1.0;
    t = farRoot(o.xy, d.xy, vec2(${f(COL)} * s, ${f(WALL)}), vec2(${f(AISLE[0])}, ${f(AISLE[1])}));
    q = o.xy + d.xy * t;
    if (t > 0.0 && t < best && q.y >= ${f(WALL)} && q.x * s >= ${f(COL)}) { best = t; h = vec3(o.z + d.z * t, atan((q.y - ${f(WALL)}) / ${f(AISLE[1])}, (abs(q.x) - ${f(COL)}) / ${f(AISLE[0])} + 1e-5) * 5.5, 2.0); }
  }
  if (abs(d.x) > 1e-5) {
    float s = d.x > 0.0 ? 1.0 : -1.0;
    t = (${f(COL)} * s - o.x) / d.x;
    float y = o.y + d.y * t;
    if (t > 0.0 && t < best && abs(o.x) < ${f(COL)} && y > ${f(SILL)} && y < ${f(SPRING)}) { best = t; h = vec3(o.z + d.z * t, y - ${f(SPRING)}, 1.0); }
    t = (${f(W)} * s - o.x) / d.x;
    y = o.y + d.y * t;
    if (t > 0.0 && t < best && y < ${f(WALL)}) { best = t; h = vec3(o.z + d.z * t, y, 3.0); }
  }
  if (abs(d.z) > 1e-5) {
    t = ((d.z > 0.0 ? ${f(Z1)} : ${f(Z0)}) - o.z) / d.z;
    if (t > 0.0 && t < best) { best = t; h = vec3(o.x + d.x * t, o.y + d.y * t, 4.0); }
  }
  return best;
}

// light let past bars of half width w every 'every', blurred by b
float bars(float x, float every, float w, float b) {
  float d = abs(fract(x / every + 0.5) - 0.5) * every;
  return smoothstep(w - b, w + b, d);
}

// The light let through the roof where the line leaves it: the iron in the way, and the pane.
vec3 glassAt(vec3 h, float t, float blur) {
  float b = 0.0095 * t + blur;
  float m = 1.0;
  if (h.z < 3.5) {
    m *= bars(h.x, ${f(RIB)}, 0.09, b);
    m *= bars(h.x, ${f(BAR)}, 0.024, b);
    m *= h.z == 1.0 ? bars(h.y + 1.0, 1.0, 0.05, b) : bars(h.y, ${f(PURLIN)}, 0.06, b);
  } else {
    m *= bars(h.x, 1.2, 0.04, b) * bars(h.y - 0.9, 2.5, 0.05, b);
  }
  vec2 cell = h.z < 3.5 ? vec2(floor(h.x / ${f(BAR)}), floor(h.y / 0.6) + h.z * 37.0) : vec2(floor(h.x / 1.2), floor((h.y - 0.9) / 2.5));
  float k = dsHash12(cell);
  vec3 tint = vec3(0.93);
  if (k < uMist) tint = vec3(0.58, 0.62, 0.58);        // misted panes scatter much of the light away
  else if (k > 0.92) tint = vec3(0.6, 0.86, 0.64);     // old green glass
  return tint * m;
}

// Palm crowns between p and the light: each is a disc of fronds, spokes radiating from its heart.
float canopy(vec3 p, vec3 L) {
  float vis = 1.0;
  if (L.y < 0.05) return vis;
  for (int i = 0; i < uN.x; i++) {
    vec4 c = uCrown[i];
    float dy = c.y - p.y;
    if (dy < 0.1) continue;
    vec2 h = p.xz + L.xz * (dy / L.y) - c.xz;
    float r = length(h) / c.w;
    if (r >= 1.0) continue;
    vec4 s = uCrownS[i];
    float a = r < 0.02 ? 0.0 : atan(h.y, h.x);
    float frond = smoothstep(0.25, 0.85, abs(cos(a * s.x * 0.5 + s.y + r * 1.6)));
    float bits = dsNoise(h * (3.0 + s.w * 2.5) + c.xz);
    float cover = mix(frond, 1.0, 1.0 - smoothstep(0.05, 0.3, r)) * smoothstep(0.25, 0.65, bits + 0.35 * (1.0 - r));
    cover *= 1.0 - smoothstep(0.7, 1.0, r);
    vis *= 1.0 - s.z * cover * smoothstep(0.1, 0.8, dy);
  }
  return vis;
}

// The same crowns, painted once at load as seen from the sun onto the floor plane: how much light
// gets through (r), and how high the highest crown in the way is (g).
uniform sampler2D uShade;
uniform vec4 uShadeBox;    // corner, and one over the size
float canopySun(vec3 p) {
  vec2 uv = (p.xz - uL.xz * (p.y / uL.y) - uShadeBox.xy) * uShadeBox.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  vec4 s = texture2D(uShade, uv);
  return mix(1.0, s.r, smoothstep(0.1, 0.8, s.g - p.y));
}

vec3 sunVis(vec3 p, float blur) {
  vec3 h;
  float t = roofHit(p, uL, h);
  return glassAt(h, t, blur) * canopySun(p);
}
`;

const FRAG = (P) => /* glsl */ `
uniform vec3 uAmb;
uniform vec3 uBounce;
uniform vec4 uHaze;      // colour, thickness
uniform float uAir;
uniform vec3 uIron;
uniform vec3 uWater;
uniform float uWet;
uniform vec4 uDrip[6];   // x, z, period, phase
uniform sampler2D uAirTex;
uniform vec2 uRes;
uniform vec3 uLampPos[NL];
uniform vec3 uLamp;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec4 vI;
varying vec2 vU;

float sq(float x) { return x * x; }

vec3 lamps(vec3 p, vec3 n, float wrap) {
  vec3 e = vec3(0.0);
#ifdef NIGHT
  // the lamps stand in pairs every ${f(2 * RIB)} along the hall: only the three pairs nearest count
  int j0 = int(clamp(floor(((${f(Z1)} - p.z) / ${f(RIB)} - 1.0) * 0.5 + 0.5) - 1.0, 0.0, float(uN.y / 2 - 3)));
  for (int i = j0 * 2; i < j0 * 2 + 6; i++) {
    vec3 d = uLampPos[i] - p;
    float d2 = dot(d, d);
    vec3 l = d * inversesqrt(d2 + 1e-4);
    e += uLamp * clamp(dot(n, l) * (1.0 - wrap) + wrap, 0.0, 1.0) / (0.4 + d2);
  }
#endif
  return e;
}

// The sky without the parts this scene never shows (aurora), so the shader stays small.
vec3 skyView(vec3 rd, float fine, float disc) {
  vec3 col = atmoBase(rd);
#ifdef NIGHT
  col += skyStars(rd) * uStars * smoothstep(-0.01, 0.06, rd.y);
  col += skyMoon(rd);
#else
  col += uSunColor * uSunGlow.z * smoothstep(uSunGlow.w, uSunGlow.w + 0.00004, dot(rd, uSunDir)) * disc;
#endif
  return skyCloudsAt(rd, col, fine);
}

// What the roof looks like from inside, along d: sky through the panes, the iron dark against it,
// and the palm crowns in the way.
vec3 skyThrough(vec3 p, vec3 d) {
  vec3 h;
  float t = roofHit(p, d, h);
  vec3 g = glassAt(h, t, 0.006 * t);
  float open = dot(g, vec3(0.333)) / 0.93;
  vec3 sky = skyView(d, 0.0, 0.0);
  vec3 c = mix(uIron * (uAmb * 0.5 + uBounce), sky * g / 0.93, smoothstep(0.0, 0.6, open));
  c = mix(c, uAmb * 1.3 + uSun * 0.2, step(g.r, 0.59) * step(0.57, g.r) * 0.7);
  float cv = canopy(p, d);
  return c * cv + (uAmb * 0.08 + vec3(0.01, 0.03, 0.01)) * (1.0 - cv);
}

vec3 hazeColor(vec3 rd) {
  float fwd = max(dot(rd, uL), 0.0);
  return uHaze.rgb * (0.85 + 0.3 * rd.y) + uSun * (0.02 + 0.12 * pow(fwd, 6.0)) * ${P.night ? '0.2' : '1.0'};
}

void main() {
  int kind = int(vI.x + 0.5);
  vec3 toEye = cameraPosition - vP;
  float dist = length(toEye);
  vec3 v = toEye / dist;
  vec3 rd = -v;
  vec3 n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  vec3 base = vC * vC;
  float occ = vI.y;
  float rough = 0.7;
  float spec = 0.04;
  float trans = 0.0;
  vec3 col = vec3(0.0);
  vec3 L = uL;

#if defined(G_GLASS)
  {
    // ---- the glass itself: sky beyond, glazing bars, misted and old panes, beads of water
    bool end = vU.y > 3.5;
    vec2 g = end ? vP.xy : vec2(vP.z, vU.x);
    float part = end ? 4.0 : floor(vU.y + 0.5);
    vec3 sky = skyView(rd, 0.0, 1.0); // old glass softens the sky's finest detail anyway
    // the garden outside, through the low glass and the ends
    float az = atan(rd.x, rd.z);
    float tree = 0.03 + 0.09 * dsNoise(vec2(az * 9.0, 1.0)) + 0.05 * dsNoise(vec2(az * 31.0, 2.0));
    float outside = 1.0 - smoothstep(tree - 0.01, tree + 0.01, rd.y);
    sky = mix(sky, mix(uHaze.rgb * 0.55, vec3(0.05, 0.09, 0.04) + uAmb * 0.25, 0.55), outside * 0.85);
    vec2 cell = end ? vec2(floor(g.x / 0.6), floor((g.y - 0.9) / 0.625) + 900.0) : vec2(floor(g.x / ${f(BAR)}), floor(g.y / 0.6) + part * 37.0);
    float k = dsHash12(cell);
    float k2 = dsHash12(cell + 17.0);
    vec3 c = sky;
    float toward = max(dot(rd, L), 0.0);
    vec3 milk = uAmb * 1.0 + uSun * (0.08 + 1.0 * pow(toward, 6.0)) * (1.0 - uRainy * 0.6);
    float fogged = 0.65 * dsNoise(g * vec2(1.4, 2.2) + cell * 3.0) + 0.35 * dsNoise(g * vec2(4.1, 6.3) - cell);
    if (uRainy > 0.5) c = mix(sky, milk, 0.35 + 0.15 * fogged + 0.08 * step(k, uMist));
    else if (k < uMist) c = mix(sky, milk, 0.22 + 0.2 * fogged);
    else if (k > 0.92) c *= vec3(0.6, 0.86, 0.64);
    else c = mix(c, milk, 0.05 + 0.12 * fogged * fogged);
    // condensation beads
    float bead = smoothstep(0.72, 0.9, dsNoise(g * vec2(9.0, 5.0) + cell * 7.0)) * (0.4 + 0.6 * uWet);
    c = mix(c, milk * 1.1, bead * 0.35);
    // a crack, here and there
    vec2 pf = end ? fract(vec2(g.x / 0.6, (g.y - 0.9) / 0.625)) : fract(vec2(g.x / ${f(BAR)}, g.y / 0.6));
    if (k2 > 0.965) {
      vec2 cf = pf - 0.5;
      float line = abs(cf.y - cf.x * (k2 - 0.98) * 30.0 - 0.1 * sin(cf.x * 13.0));
      c *= 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.012 + fwidth(cf.y), line));
    }
    if (uRainy > 0.5) {
      // rain running down the outside
      float x = g.x * 18.0 + dsNoise(vec2(g.x * 6.0, g.y * 1.6)) * 2.0;
      float run = dsNoise(vec2(floor(x) * 3.7, g.y * 2.0 + uTime * (0.6 + dsHash12(vec2(floor(x), 2.0)))));
      float rope = (1.0 - smoothstep(0.0, 0.5, abs(fract(x) - 0.5))) * smoothstep(0.45, 0.85, run);
      c *= 1.0 + rope * 0.45;
      c *= 1.0 - 0.18 * smoothstep(0.75, 0.95, dsNoise(g * vec2(14.0, 9.0) + vec2(0.0, uTime * 0.2)));
    }
    // grime in the corners of the panes
    float edge = min(min(pf.x, 1.0 - pf.x), min(pf.y, 1.0 - pf.y));
    c *= 0.86 + 0.14 * smoothstep(0.0, 0.18, edge);
    // the glazing bars, and the laps where one pane overlaps the next
    float pxz = fwidth(g.x) + 1e-4, pxy = fwidth(g.y) + 1e-4;
    float bz = ${f(BAR)};
    float by = end ? 0.625 : 0.6;
    float dz = abs(fract(g.x / bz + 0.5) - 0.5) * bz;
    float dy = abs(fract((g.y - (end ? 0.9 : 0.0)) / by + 0.5) - 0.5) * by;
    float bar = (1.0 - smoothstep(0.022 - pxz, 0.022 + pxz, dz)) * min(1.0, 0.03 / pxz);
    float lap = (1.0 - smoothstep(0.004, 0.004 + pxy * 1.5, dy)) * 0.4 * min(1.0, 0.01 / pxy);
    vec3 ironCol = uIron * (uAmb * 0.3 + uBounce * 0.9 + lamps(vP, n, 0.5) * 0.4);
    c = mix(c, ironCol, bar);
    c = mix(c, c * 0.7 + milk * 0.15, lap);
    col = c;
  }
#elif defined(G_WATER)
  {
    // ---- the pool: ripples from the drips, the roof and the palms mirrored in it
    vec2 g = vP.xz;
    vec2 slope = vec2(dsNoise(g * 1.3 + uTime * 0.05) - 0.5, dsNoise(g * 1.3 + 9.0 - uTime * 0.04) - 0.5) * 0.04;
    for (int i = 0; i < 6; i++) {
      vec4 dp = uDrip[i];
      vec2 o = g - dp.xy;
      float r = length(o);
      float age = mod(uTime + dp.w, dp.z);
      float front = age * 0.45;
      float w = exp(-sq((r - front) * 9.0)) * exp(-age * 0.9) * smoothstep(0.0, 0.05, r);
      slope += o / max(r, 1e-3) * w * cos((r - front) * 40.0) * 0.35;
    }
    vec3 wn = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 r = reflect(rd, wn);
    r.y = max(r.y, 0.02);
    r = normalize(r);
    float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(wn, v), 0.0, 1.0), 5.0);
    vec3 deep = uWater * uWater * (uAmb * 0.6 + uSun * 0.25 * sunVis(vP, 0.05).g * max(L.y, 0.0));
    col = mix(deep, skyThrough(vP, r), fres);
    vec3 hv = normalize(L + v);
    col += uSun * pow(max(dot(wn, hv), 0.0), 900.0) * 60.0 * sunVis(vP, 0.0);
#ifdef NIGHT
    for (int i = 0; i < uN.y; i++) col += uLamp * 0.25 * pow(max(dot(r, normalize(uLampPos[i] - vP)), 0.0), 2500.0);
#endif
  }
#else
  if (kind == ${LAMP}) {
#ifdef NIGHT
    col = uLamp * 1.6 * (0.8 + 0.4 * max(dot(n, v), 0.0));
#else
    col = base * (uAmb * 0.9 + uSun * 0.2);
#endif
  } else {
    vec2 uv = vU;
    float veins = 0.0;
#if defined(G_BUILT)
    if (kind == ${IRON}) {
      base = uIron * uIron * (0.94 + 0.06 * dsNoise(vP.xz * 3.0 + vP.y * 2.0));
      // paint has flaked where the drips run
      float flake = smoothstep(0.78, 0.86, dsNoise(vP.xy * 7.0 + vP.z * 5.0)) * smoothstep(0.5, 0.9, dsNoise(vP.zy * 0.7));
      base = mix(base, vec3(0.16, 0.1, 0.07), flake * 0.6);
      base *= vC.r < 0.5 ? 0.06 : 1.0; // the lamp posts are black
      rough = 0.4;
      spec = 0.06;
    } else if (kind == ${GRATE}) {
      vec2 g = vP.xz * 9.0;
      float hole = 1.0 - smoothstep(0.24, 0.3 + fwidth(g.x) * 0.6, length(fract(g) - 0.5));
      base = uIron * uIron * (1.0 - hole * 0.8) * 0.9;
      rough = 0.5;
    } else if (kind == ${TILE}) {
      // a path of red and buff squares set on the diagonal, black edging, cream borders round the pool
      float ax = abs(vP.x);
      float dp = length(vP.xz - vec2(${f(POOL.x)}, ${f(POOL.z)}));
      vec2 g = vP.xz / 0.3;
      vec2 dg = vec2(g.x + g.y, g.x - g.y) * 0.7071;
      vec2 id = floor(dg);
      vec2 fr = fract(dg) - 0.5;
      float chk = mod(id.x + id.y, 2.0);
      vec3 red = vec3(0.62, 0.24, 0.14), buff = vec3(0.86, 0.74, 0.55), black = vec3(0.1, 0.09, 0.08), cream = vec3(0.9, 0.86, 0.76);
      vec3 t = mix(red, buff, chk);
      t = mix(t, black, step(max(abs(fr.x), abs(fr.y)), 0.16) * (1.0 - chk));
      float px = fwidth(dg.x) + 1e-4;
      float grout = 1.0 - smoothstep(0.47 - px, 0.47 + px, max(abs(fr.x), abs(fr.y)));
      float r0 = ${f(POOL.r + POOL.rim)};
      float bandX = smoothstep(1.45, 1.47, ax) * (1.0 - smoothstep(1.67, 1.69, ax));
      float ringB = smoothstep(r0 + 1.25, r0 + 1.27, dp) * (1.0 - smoothstep(r0 + 1.47, r0 + 1.49, dp));
      t = mix(t, black, max(bandX, ringB));
      t = mix(t, cream, smoothstep(1.69, 1.72, ax) * smoothstep(r0 + 1.49, r0 + 1.52, dp));
      t = mix(t, cream, (1.0 - smoothstep(r0 + 0.1, r0 + 0.12, dp)));
      base = t * (0.78 + 0.22 * grout) * (0.85 + 0.3 * dsNoise(vP.xz * 2.3)) * (0.9 + 0.2 * dsHash12(id));
      base *= 0.85 + 0.15 * smoothstep(0.2, 0.8, dsNoise(vP.xz * 0.4));
      rough = mix(0.3, 0.08, uWet * smoothstep(0.35, 0.75, dsNoise(vP.xz * 0.55 + 3.0)));
      spec = 0.05;
    } else if (kind == ${STONE}) {
      base *= 0.75 + 0.35 * dsNoise3(vP * 2.5) + 0.12 * dsNoise3(vP * 23.0);
      float damp = 1.0 - smoothstep(0.0, 0.25, vP.y - ${f(POOL.y)});
      float near = 1.0 - smoothstep(0.0, 0.3, abs(length(vP.xz - vec2(${f(POOL.x)}, ${f(POOL.z)})) - ${f(POOL.r)}));
      base *= 1.0 - 0.35 * damp * near;
      base = mix(base, vec3(0.12, 0.2, 0.06), smoothstep(0.62, 0.8, dsNoise3(vP * 3.0 + 7.0)) * 0.5);
      rough = 0.6;
    } else if (kind == ${BRICK}) {
      vec2 g = vec2(vP.z, vP.y) / vec2(0.23, 0.075);
      float line = floor(g.y);
      g.x += 0.5 * mod(line, 2.0);
      vec2 fr = fract(g) - 0.5;
      float h = dsHash12(vec2(floor(g.x), line));
      float gap = 1.0 - smoothstep(0.4, 0.46, max(abs(fr.x), abs(fr.y) * 0.8));
      base *= (0.75 + 0.45 * h) * (0.55 + 0.45 * gap);
      base = mix(base, vec3(0.1, 0.18, 0.06), smoothstep(0.55, 0.9, dsNoise(vP.zy * 1.3)) * 0.6);
    } else if (kind == ${SOIL}) {
      float m = dsFbm(vP.xz * 2.0);
      base = mix(vec3(0.06, 0.04, 0.025), vec3(0.14, 0.1, 0.06), m);
      base = mix(base, vec3(0.08, 0.16, 0.04), smoothstep(0.5, 0.75, dsNoise(vP.xz * 1.1)) * 0.8); // moss
      base *= 0.7 + 0.5 * dsNoise(vP.xz * 25.0);
      rough = 0.9;
    }
#else
    if (kind == ${TRUNK}) {
      // ringed palm trunks: the scars of old leaves
      float y = vP.y * 4.5 + dsNoise(vP.xz * 9.0) * 0.4;
      float ringed = smoothstep(0.75, 0.95, fract(y));
      base *= (0.72 + 0.28 * dsNoise(vec2(uv.y * 24.0, vP.y * 2.0))) * (1.0 - ringed * 0.35);
      base *= 0.85 + 0.25 * dsNoise(vP.xz * 3.0 + vP.y * 0.5);
      rough = 0.85;
    } else if (kind == ${FERN}) {
      // a tree fern's trunk is a mat of brown root hairs
      float hair = dsNoise(vec2(uv.y * 70.0, vP.y * 9.0)) * dsNoise(vec2(uv.y * 23.0 + 5.0, vP.y * 1.5));
      float scar = smoothstep(0.55, 0.8, dsNoise(vec2(uv.y * 12.0, vP.y * 5.0) + 3.0));
      base *= (0.45 + 1.2 * hair) * (1.0 - 0.35 * scar);
      rough = 1.0;
    } else if (kind == ${LEAF}) {
      // a midrib, side veins running out from it towards the tip (faded out where they would shimmer),
      // mottling, paler edges and, on some old leaves, a dry brown tip
      float ay = abs(uv.y);
      float rib = 1.0 - smoothstep(0.04, 0.04 + (fwidth(uv.y) + 1e-4) * 1.5, ay);
      float vx = uv.x * 24.0 - ay * 6.0;
      float vw = fwidth(vx) + 1e-4;
      float vd = abs(fract(vx) - 0.5);
      float vein = smoothstep(0.44 - vw, 0.44 + vw, vd) * (1.0 - smoothstep(0.12, 0.4, vw)) * (1.0 - rib) * smoothstep(0.02, 0.2, ay);
      float mott = dsNoise(vP.xz * 3.1 + vP.y * 2.3 + vI.w) * 0.6 + dsNoise(vec2(uv.x * 9.0, uv.y * 2.0) + vI.w * 3.0) * 0.4;
      base *= 0.78 + 0.38 * mott;
      base *= (1.0 + 0.45 * rib + 0.16 * vein) * (0.95 + 0.1 * vd);
      base = mix(base, base * vec3(1.25, 1.15, 0.6), smoothstep(0.7, 1.0, ay) * 0.35);
      float dry = smoothstep(0.9, 1.0, uv.x + 0.1 * dsNoise(vP.xz * 9.0 + vP.y * 4.0)) * step(0.8, dsHash12(floor(vP.xz * 1.7) + vI.w));
      base = mix(base, vec3(0.3, 0.19, 0.06), dry * 0.6);
      veins = max(rib, vein * 0.7);
      trans = 0.8 * (1.0 - dry * 0.7);
      rough = 0.45;
      spec = 0.05;
    } else if (kind == ${PAD}) {
      float veins = abs(sin(uv.y * 14.0));
      float web = abs(sin(uv.x * 22.0));
      base *= 0.86 + 0.18 * smoothstep(0.7, 1.0, veins) + 0.08 * smoothstep(0.9, 1.0, web);
      if (abs(vN.y) < 0.6) base = mix(base, vec3(0.42, 0.06, 0.05), 0.7);    // the red rim, turned up
      base *= 0.85 + 0.25 * dsNoise(vP.xz * 6.0);
      rough = 0.35;
      spec = 0.06;
      trans = 0.3;
    } else if (kind == ${PETAL}) {
      base = mix(base, vec3(1.0), (1.0 - abs(uv.y)) * 0.3 * (1.0 - uv.x));
      trans = 0.8;
      rough = 0.6;
    }
#endif

    vec3 sv = sunVis(vP + n * 0.02, 0.0);
    float ndl = dot(n, L);
    vec3 E = uSun * sv * max(ndl, 0.0);
    // sky through the glass all round, and bounce from the floor and the greenery
    float up = n.y * 0.5 + 0.5;
    E += uAmb * mix(0.35, 1.0, up) * occ;
    E += uBounce * (1.0 - up) * occ;
    // under the gallery it is darker
    float ax = abs(vP.x);
    float gal = step(${f(GALLERY.x0)}, ax) * step(ax, ${f(COL + 0.3)}) * step(vP.y, ${f(GALLERY.y - 0.1)});
    E *= 1.0 - 0.3 * gal;
    E += lamps(vP, n, trans > 0.0 ? 0.4 : 0.1) * occ;
    col = base * E;
#ifndef G_BUILT
    // light coming through a leaf from behind
    if (trans > 0.0) {
      float back = max(-ndl, 0.0);
      float look = pow(max(dot(rd, L), 0.0), 2.0);
      // the veins stand dark in the glow, the blade between them lights up yellow-green
      col += base * vec3(1.2, 1.3, 0.5) * uSun * sv * back * trans * (0.35 + 1.8 * look) * (1.0 - 0.6 * veins);
    }
#endif
    vec3 hv = normalize(L + v);
    float a2 = sq(max(rough * rough, 0.02));
    float ndh = max(dot(n, hv), 0.0);
    float ggx = a2 / (3.14159 * sq(ndh * ndh * (a2 - 1.0) + 1.0));
    float fres = spec + (1.0 - spec) * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
    col += uSun * sv * max(ndl, 0.0) * min(ggx, 30.0) * fres * 0.25;
#if defined(G_BUILT) && defined(WET)
    if (kind == ${TILE} && rough < 0.25) {
      // polished, wet tiles mirror the roof
      vec3 r = reflect(rd, normalize(n + vec3(dsNoise(vP.xz * 8.0) - 0.5, 0.0, dsNoise(vP.xz * 8.0 + 5.0) - 0.5) * 0.03));
      col = mix(col, skyThrough(vP, r), fres * (1.0 - rough * 3.0));
    }
#endif
  }
#endif

  // ---- the humid air: haze with distance, and shafts where the sun crosses it
  float hz = 1.0 - exp(-max(dist - 1.0, 0.0) * uHaze.a);
  col = mix(col, hazeColor(rd), hz);
  {
    // the shafts, from the small picture of the air; it was marched to the glass, so only take the
    // part of it in front of whatever is here
    vec4 a = texture2D(uAirTex, gl_FragCoord.xy / uRes);
    // (less of it looking straight up, and the brightest beams eased off, so the vault keeps its panes)
    vec3 sh = a.rgb * clamp(dist / max(a.a * 100.0, 0.5), 0.0, 1.0) * (1.0 - 0.45 * smoothstep(0.25, 0.8, rd.y));
    col += sh / (1.0 + dot(sh, vec3(0.3, 0.55, 0.15)) * 2.5);
  }
#ifdef NIGHT
  // a glow in the air round each lamp
  for (int i = 0; i < uN.y; i++) {
    vec3 w = uLampPos[i] - cameraPosition;
    float along = clamp(dot(w, rd), 0.0, dist);
    vec3 o = w - rd * along;
    col += uLamp * 0.006 / (0.05 + dot(o, o) * 1.2);
  }
#endif
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

// Light scattered by the warm air, for every pixel of a small picture: march to the glass and ask the
// same question as the surfaces do at every step, so the shafts carry the bars and the fronds.
const AIR_VS = /* glsl */ `
varying vec3 vP;
void main() {
  vP = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const AIR_FS = /* glsl */ `
uniform vec4 uHaze;
uniform float uAir;
varying vec3 vP;
void main() {
  vec3 rd = vP - cameraPosition;
  float dist = max(length(rd), 1e-3);
  rd /= dist;
  const int STEPS = ${LITE ? 14 : 22};
  float far = min(dist, 60.0);
  float dt = far / float(STEPS);
  float j = dsHash12(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    float t = dt * (float(i) + j);
    vec3 p = cameraPosition + rd * t;
    vec3 lit = sunVis(p, 0.02 + dt * 0.006);
    float drift = 0.65 + 0.7 * dsNoise(vec2(p.x * 0.35 + uTime * 0.02, p.y * 0.3 + p.z * 0.2 - uTime * 0.015));
    sum += lit * drift * exp(-t * uHaze.a * 0.8);
  }
  float fwd = max(dot(rd, uL), 0.0);
  float phase = 0.4 + 1.1 * pow(fwd, 5.0) + 0.5 * fwd * fwd;
  gl_FragColor = vec4(uSun * uAir * sum * dt * phase * 0.025, far / 100.0);
}`;

const SHADE_FS = /* glsl */ `
uniform vec3 uL;
uniform vec4 uCrown[NC];
uniform vec4 uCrownS[NC];
uniform ivec2 uN;
uniform vec4 uShadeBox;
varying vec2 vUv;
void main() {
  vec2 q = uShadeBox.xy + vUv / uShadeBox.zw;
  float vis = 1.0;
  float top = -10.0;
  for (int i = 0; i < uN.x; i++) {
    vec4 c = uCrown[i];
    vec2 h = q + uL.xz * (c.y / uL.y) - c.xz;
    float r = length(h) / c.w;
    if (r >= 1.0) continue;
    vec4 s = uCrownS[i];
    float a = r < 0.02 ? 0.0 : atan(h.y, h.x);
    float frond = smoothstep(0.25, 0.85, abs(cos(a * s.x * 0.5 + s.y + r * 1.6)));
    float bits = dsNoise(h * (3.0 + s.w * 2.5) + c.xz);
    float cover = mix(frond, 1.0, 1.0 - smoothstep(0.05, 0.3, r)) * smoothstep(0.25, 0.65, bits + 0.35 * (1.0 - r));
    cover *= (1.0 - smoothstep(0.7, 1.0, r)) * s.z;
    vis *= 1.0 - cover;
    if (cover > 0.02) top = max(top, c.y);
  }
  gl_FragColor = vec4(vis, top, 0.0, 1.0);
}`;

// The hall without anything in it, for the air to be marched through.
function hullGeometry() {
  const pos = [];
  const sec = fullSection();
  for (let i = 0; i < sec.length - 1; i++) {
    const [a, b] = [sec[i], sec[i + 1]];
    pos.push(a[0], a[1], Z1, b[0], b[1], Z1, b[0], b[1], Z0, a[0], a[1], Z1, b[0], b[1], Z0, a[0], a[1], Z0);
    for (const z of [Z0, Z1]) pos.push(0, 0, z, a[0], a[1], z, b[0], b[1], z);
  }
  pos.push(-W, 0, Z1, W, 0, Z1, W, 0, Z0, -W, 0, Z1, W, 0, Z0, -W, 0, Z0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

// Dust and pollen drifting through the warm air, seen only where the sun catches it.
const MOTE_VS = /* glsl */ `
attribute vec4 aSeed;
uniform float uScale;
uniform vec3 uBox0;
uniform vec3 uBoxSize;
varying vec3 vCol;
void main() {
  float h = aSeed.w;
  vec3 p = uBox0 + aSeed.xyz * uBoxSize;
  p += vec3(sin(uTime * 0.05 + h * 40.0), 0.5 * sin(uTime * 0.03 + h * 17.0), cos(uTime * 0.04 + h * 23.0)) * 0.8;
  p.y = uBox0.y + mod(p.y - uBox0.y + uTime * 0.02, uBoxSize.y);
  vec3 lit = sunVis(p, 0.05);
  vec3 d = p - cameraPosition;
  float fwd = max(dot(d, uL) / max(length(d), 1e-3), 0.0);
  float tw = 0.6 + 0.4 * sin(uTime * (0.7 + h) + h * 60.0);
  vCol = uSun * lit * (0.25 + 2.0 * fwd * fwd * fwd * fwd) * 0.5 * tw;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uScale * 0.014 / -mv.z, 1.0, 4.0);
}`;
const MOTE_FS = /* glsl */ `
varying vec3 vCol;
void main() {
  float a = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - 0.5));
  if (a < 0.01 || dot(vCol, vCol) < 1e-6) discard;
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

// ------------------------------------------------------------------------------------------ drops

const DROP_VS = /* glsl */ `
attribute vec4 aDrop;   // x, z, period, phase
uniform float uTime;
uniform float uScale;
varying float vA;
void main() {
  float age = mod(uTime + aDrop.w, aDrop.z);
  float y = position.y - 4.9 * age * age;
  vA = step(${f(POOL.y)}, y) * smoothstep(0.0, 0.3, age);
  vec4 mv = viewMatrix * vec4(aDrop.x, max(y, ${f(POOL.y)}), aDrop.y, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uScale * 0.035 / -mv.z, 1.5, 6.0);
}`;

export default {
  id: 'palm-house',
  title: 'Palm House',
  subtitle: 'Warm air, white iron and a thousand panes over the palms',
  swatch: ['#e8f0d8', '#2f6b3a'],
  seed: 3,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const name = rng.pick(['morning', 'golden', 'rain', 'night']);
    const P = MOODS[name];
    const tall = smoothstep(1.3, 0.6, camera.aspect);
    const toSun = sunDirection(P.az, P.el);
    atmo.set({
      ...P.sky, skyCurve: 0.6, sunDir: toSun, sunColor: P.sun, glow: P.night ? [0, 8, 0, 0.5] : [0.6, 10, 40, 0.55], horizonGlow: P.night ? 0 : 0.25,
      clouds: P.clouds, stars: P.night ? 0.9 : 0, ...(P.night ? { moon: { dir: toSun, color: ['#dfe6ff', 3], sizeDeg: 1.1 } } : {}),
    });
    if (P.night) atmo.uniforms.uSunColor.value.setRGB(0, 0, 0);

    const G = makeGeo();
    const { lamps } = hall(G, P);
    lilies(G, rng);
    const crowns = garden(G, rng, P);
    const geometry = G.geometry();
    geometry.computeBoundingSphere();

    const drips = Array.from({ length: 6 }, () => {
      const a = rng.range(0, TAU), d = rng.range(1.2, POOL.r - 0.4);
      return new THREE.Vector4(POOL.x + Math.cos(a) * d, POOL.z + Math.sin(a) * d, P.rain ? rng.range(1.6, 3.2) : rng.range(3.5, 8), rng.range(0, 10));
    });
    // the rings start when the drop lands, not when it lets go
    const fall = drips.map((d) => Math.sqrt((2 * (roofY(d.x) - 0.3 - POOL.y)) / 9.8));
    const rings = drips.map((d, i) => new THREE.Vector4(d.x, d.y, d.z, d.w - fall[i]));
    let shadeRT = null;
    const uniforms = {
      ...atmo.uniforms,
      uL: { value: toSun.clone() },
      uSun: { value: new THREE.Color(...lin(...P.sun)) },
      uCrown: { value: crowns.map((c) => new THREE.Vector4(...c.c, c.r)) },
      uCrownS: { value: crowns.map((c, i) => new THREE.Vector4(c.spokes, i * 1.7, c.density, c.fine)) },
      uMist: { value: P.mist },
      uRainy: { value: P.rain ? 1 : 0 },
      uAmb: { value: new THREE.Color(...lin(...P.amb)) },
      uBounce: { value: new THREE.Color(...lin(...P.bounce)) },
      uHaze: { value: new THREE.Vector4(...lin(...P.haze), P.hazeK) },
      uAir: { value: P.air },
      uIron: { value: new THREE.Color(...lin(P.iron)) },
      uWater: { value: new THREE.Color(...lin(P.water).map(Math.sqrt)) },
      uWet: { value: P.wet },
      uDrip: { value: rings },
      uLampPos: { value: lamps.map((p) => new THREE.Vector3(...p)) },
      uLamp: { value: new THREE.Color(...lin(...(P.lamp ?? ['#000000', 0]))) },
      uN: { value: new THREE.Vector2(crowns.length, lamps.length) },
    };
    const defines = { NC: crowns.length, NL: lamps.length };
    // paint the crowns' shadow once
    {
      const Lh = Math.max(toSun.y, 0.05);
      let [x0, z0, x1, z1] = [1e9, 1e9, -1e9, -1e9];
      for (const c of crowns) {
        const x = c.c[0] - (toSun.x * c.c[1]) / Lh, z = c.c[2] - (toSun.z * c.c[1]) / Lh;
        [x0, z0, x1, z1] = [Math.min(x0, x - c.r), Math.min(z0, z - c.r), Math.max(x1, x + c.r), Math.max(z1, z + c.r)];
      }
      const box = new THREE.Vector4(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0));
      // the longer side gets 1024 texels (512 on a phone), about 5 cm each; the shade is soft anyway
      const n = LITE ? 512 : 1024;
      const aspect = (z1 - z0) / (x1 - x0);
      const rt = new THREE.WebGLRenderTarget(Math.round(n * Math.min(1, 1 / aspect)), Math.round(n * Math.min(1, aspect)), { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      const quad = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { uL: uniforms.uL, uCrown: uniforms.uCrown, uCrownS: uniforms.uCrownS, uN: uniforms.uN, uShadeBox: { value: box } },
        defines,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: NOISE_GLSL + SHADE_FS,
        depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      }));
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      quad.render(renderer);
      renderer.setRenderTarget(before);
      quad.material.dispose();
      quad.dispose();
      uniforms.uShade = { value: rt.texture };
      uniforms.uShadeBox = { value: box };
      shadeRT = rt;
    }
    if (P.night) defines.NIGHT = 1;
    if (P.wet > 0.5) defines.WET = 1;
    // One shader per family of surfaces, each holding only its own code: the plants first (they stand
    // nearest and hide the most), then the iron, stone and floor, the pool, and the glass last.
    const frag = NOISE_GLSL + ATMO_GLSL + SKY_GLSL + LIGHT_GLSL + FRAG(P);
    const families = [
      ['G_FOLIAGE', [LEAF, PAD, PETAL, FERN, TRUNK]],
      ['G_BUILT', [IRON, GRATE, TILE, STONE, BRICK, SOIL, LAMP]],
      ['G_WATER', [WATER]],
      ['G_GLASS', [GLASS]],
    ];
    const kindOf = geometry.attributes.aInfo.array;
    const all = geometry.index.array;
    const parts = families.map(([def, kinds], i) => {
      const want = new Set(kinds);
      const idx = [];
      for (let t = 0; t < all.length; t += 3) if (want.has(kindOf[all[t] * 4])) idx.push(all[t], all[t + 1], all[t + 2]);
      const g = new THREE.BufferGeometry();
      for (const k of ['position', 'normal', 'aCol', 'aInfo', 'aUv']) g.setAttribute(k, geometry.attributes[k]);
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(idx), 1));
      const m = new THREE.ShaderMaterial({ name: 'PalmHouse' + def.slice(1).toLowerCase(), uniforms, defines: { ...defines, [def]: 1 }, vertexShader: VERT, fragmentShader: frag, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = -4 + i * 0.01;
      scene.add(mesh);
      return mesh;
    });
    const house = parts[0];
    // the air, a quarter the size each way, drawn just before the hall
    const air = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    uniforms.uAirTex = { value: air.texture };
    uniforms.uRes = { value: new THREE.Vector2(1, 1) };
    const airScene = new THREE.Scene();
    const hull = hullGeometry();
    const airMat = new THREE.ShaderMaterial({ name: 'PalmAir', uniforms, defines, vertexShader: AIR_VS, fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + AIR_FS, side: THREE.DoubleSide });
    const airMesh = new THREE.Mesh(hull, airMat);
    airMesh.frustumCulled = false;
    airScene.add(airMesh);
    const size = new THREE.Vector2();
    house.onBeforeRender = (r, _, cam) => {
      const into = r.getRenderTarget();
      if (into) size.set(into.width, into.height);
      else r.getDrawingBufferSize(size);
      uniforms.uRes.value.copy(size);
      const w = Math.max(Math.ceil(size.x / 4), 1);
      const h = Math.max(Math.ceil(size.y / 4), 1);
      if (air.width !== w || air.height !== h) air.setSize(w, h);
      const autoClear = r.autoClear;
      r.autoClear = true;
      r.setRenderTarget(air);
      r.render(airScene, cam);
      r.setRenderTarget(into);
      r.autoClear = autoClear;
    };
    house.dispose = () => {
      for (const x of [air, airMat, hull, shadeRT, geometry]) x.dispose();
    };

    // drops falling from the roof into the pool
    {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(drips.flatMap((d) => [0, roofY(d.x) - 0.3, 0]), 3));
      g.setAttribute('aDrop', new THREE.Float32BufferAttribute(drips.flatMap((d) => [d.x, d.y, d.z, d.w]), 4));
      const m = new THREE.ShaderMaterial({
        name: 'PalmDrops',
        uniforms: { uTime: atmo.uniforms.uTime, uScale: { value: 600 }, uCol: { value: new THREE.Color(...lin(...P.amb)).multiplyScalar(2.5) } },
        vertexShader: DROP_VS,
        fragmentShader: 'uniform vec3 uCol; varying float vA; void main() { vec2 q = gl_PointCoord - 0.5; float a = vA * (1.0 - smoothstep(0.2, 0.5, length(q))); if (a < 0.01) discard; gl_FragColor = vec4(uCol * a, a); }',
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pts = new THREE.Points(g, m);
      pts.frustumCulled = false;
      pts.renderOrder = 5;
      scene.add(pts);
      addUpdater((t, cam, h) => (m.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * DEG) / 2))));
    }

    // motes in the sunbeams
    if (!P.night && !P.rain) {
      const count = LITE ? 900 : 2200;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
      g.setAttribute('aSeed', new THREE.Float32BufferAttribute(Float32Array.from({ length: count * 4 }, () => rng.next()), 4));
      const scale = { value: 600 };
      const m = new THREE.ShaderMaterial({
        name: 'PalmMotes',
        uniforms: { ...uniforms, uScale: scale, uBox0: { value: new THREE.Vector3(-9, 0.3, -26) }, uBoxSize: { value: new THREE.Vector3(18, 13, 38) } },
        defines,
        vertexShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + MOTE_VS,
        fragmentShader: MOTE_FS,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pts = new THREE.Points(g, m);
      pts.frustumCulled = false;
      pts.renderOrder = 6;
      scene.add(pts);
      addUpdater((t, cam, h) => (scale.value = h / (2 * Math.tan((cam.fov * DEG) / 2))));
    }

    // butterflies over the pool, on fine days
    if (!P.night && !P.rain) {
      const fl = createFlutter({ rng, count: 7, box: [12, 4, 16], colors: [[1, 0.55, 0.1], [0.95, 0.85, 0.3], [0.3, 0.5, 1], [1, 0.95, 0.9]], size: 0.11, velocity: [0, 0, 0], sway: 1.6, spin: 0.4, atmo, shape: 'butterfly', light: lin(...P.sun).map((c) => c * 0.35 + 0.25), center: () => new THREE.Vector3(POOL.x, 2.6, POOL.z) });
      scene.add(fl.object);
      addUpdater((t, cam) => fl.update(t, cam));
    }


    return {
      post: P.post,
      cameraAt(t, pos, target) {
        const s = t * 0.018;
        pos.set(0.55 * Math.sin(s * 1.3) + 0.3 * Math.sin(s * 0.7 + 1), 2.55 + 0.18 * Math.sin(s * 0.9) + tall * 0.6, 9.6 + 1.6 * Math.sin(s) - tall * 1.2);
        target.set(0.9 * Math.sin(s * 0.8 + 0.5), 4.6 + 0.5 * Math.sin(s * 0.6) + tall * 1.6, -18);
      },
    };
  },
};
