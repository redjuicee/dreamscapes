import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin } from '../util.js';

// The room: the dial is a round window in the wall z = 0, the eye stands back at about z = 17.
const DIAL = [0, 5.7];
const R = 3.9;
const HALF = 9; // half the width of the room
const TOP = 15;
const TAU = Math.PI * 2;

// surface kinds, read by the shader
const METAL = 0, IRON = 1, WOOD = 2, BRICK = 3, STONE = 4, CLOTH = 5, GLOW = 6, GLASS = 7, FLOOR = 8, FUR = 9;
// who throws a shadow into which channel of the light map: how far into the room the thing hangs
const NONE = 0, FAR = 1, MID = 2, NEAR = 3, PANE = 4;

const BRASS = [0.95, 0.66, 0.26];
const GOLD = [1.0, 0.74, 0.34];
const COPPER = [0.93, 0.58, 0.4];
const STEEL = [0.5, 0.52, 0.56];
const CAST = [0.13, 0.145, 0.17];
const OAK = [0.3, 0.2, 0.125];

const MOODS = [
  {
    // cream noon
    dial: lin('#fff0d2', 1.45), beam: lin('#ffe3b0', 3.4), haze: lin('#cdb48c', 0.42), amb: lin('#8ea4c8', 0.3), fill: lin('#c3d2ee', 1.0), lamp: 0.9,
    sun: [0.4, 0.74], glow: [0.35, 0.3, 0.32], frost: 0, rain: 0, patina: 0.22, copper: 0.25, air: 0.3, time: 10.17,
    post: { exposure: 1.0, bloom: [0.35, 0.6, 0.95], vignette: 0.5, grade: { contrast: 1.06, saturation: 1.06, lift: '#04070d', gain: '#fffdf8' } },
  },
  {
    // snow light
    dial: lin('#d3e6ff', 1.3), beam: lin('#cfe4ff', 2.7), haze: lin('#8fa9cc', 0.42), amb: lin('#86a3d6', 0.33), fill: lin('#b9ccf0', 0.85), lamp: 1.7,
    sun: [-0.4, 0.7], glow: [-0.3, 0.2, 0.4], frost: 1, rain: 0, patina: 0.16, copper: 0.3, air: 0.3, time: 8.1,
    post: { exposure: 1.02, bloom: [0.35, 0.6, 0.95], vignette: 0.5, grade: { contrast: 1.06, saturation: 1.08, lift: '#050912', gain: '#fbfdff' } },
  },
  {
    // storm light, green copper
    dial: lin('#c4e6cd', 1.15), beam: lin('#cdeecb', 2.5), haze: lin('#6f9a86', 0.36), amb: lin('#6fa39a', 0.28), fill: lin('#a8d6c8', 0.8), lamp: 1.8,
    sun: [0.36, 0.72], glow: [0.3, 0.45, 0.5], frost: 0, rain: 1, patina: 0.72, copper: 0.7, air: 0.32, time: 4.55,
    post: { exposure: 1.02, bloom: [0.38, 0.6, 0.92], vignette: 0.52, grade: { contrast: 1.08, saturation: 1.05, lift: '#030b0a', gain: '#fdfff8' } },
  },
  {
    // moonlight and a lamp
    dial: lin('#7fa2ea', 0.8), beam: lin('#8fb0ff', 1.9), haze: lin('#38528e', 0.34), amb: lin('#4a66b0', 0.3), fill: lin('#6d8cd8', 0.65), lamp: 3.4,
    sun: [-0.38, 0.74], glow: [-0.42, 0.42, 1.9], frost: 0, rain: 0, patina: 0.25, copper: 0.35, air: 0.34, time: 1.83,
    post: { exposure: 1.12, bloom: [0.5, 0.65, 0.85], vignette: 0.5, grade: { contrast: 1.06, saturation: 1.1, lift: '#04050f', gain: '#ffffff' } },
  },
];

// ---------------------------------------------------------------------------------------------
// Geometry. Everything is one mesh; a part number per vertex says which turning thing it belongs to.

function workshop() {
  const pos = [], nor = [], col = [], inf = [], idx = [];
  const M = new THREE.Matrix4();
  const N = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const pen = { color: BRASS, kind: METAL, part: 0, cast: NONE };
  let cone = 0;
  const put = (p, n, wear) => {
    const s = 1 - cone * p[2];
    v.set(p[0] * s, p[1] * s, p[2]).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(n[0], n[1], n[2] + cone * Math.hypot(p[0], p[1]) * Math.hypot(n[0], n[1])).applyMatrix3(N).normalize();
    nor.push(v.x * 127, v.y * 127, v.z * 127, 0);
    col.push(pen.color[0] * 255, pen.color[1] * 255, pen.color[2] * 255, clamp(wear, 0, 1) * 255);
    inf.push(pen.kind, pen.part, pen.cast, 0);
  };
  const api = {
    pen: (o) => Object.assign(pen, o) && api,
    at(x, y, z, rx = 0, ry = 0, rz = 0) {
      M.makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
      N.getNormalMatrix(M);
      return api;
    },
    cone(k) {
      cone = k;
      return api;
    },
    // four corners in order round the edge, one normal each; the winding follows the normals.
    // wear: 0 a grimy recess, 0.5 plain, 1 an edge rubbed bright
    quad(p, n, wear = 0.5) {
      const base = pos.length / 3;
      const many = Array.isArray(n[0]);
      const w = Array.isArray(wear);
      for (let i = 0; i < 4; i++) put(p[i], many ? n[i] : n, w ? wear[i] : wear);
      const at = (i, o) => o.set(pos[(base + i) * 3], pos[(base + i) * 3 + 1], pos[(base + i) * 3 + 2]);
      at(2, e1).sub(at(0, v));
      at(3, e2).sub(at(1, v));
      e1.cross(e2);
      const k = base * 4;
      if (e1.x * nor[k] + e1.y * nor[k + 1] + e1.z * nor[k + 2] > 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    },
    box(x, y, z, w, h, d, wear = 0.5) {
      const [a, b, c] = [w / 2, h / 2, d / 2];
      for (const s of [-1, 1]) {
        api.quad([[x - a, y - b, z + s * c], [x + a, y - b, z + s * c], [x + a, y + b, z + s * c], [x - a, y + b, z + s * c]], [0, 0, s], wear);
        api.quad([[x + s * a, y - b, z - c], [x + s * a, y - b, z + c], [x + s * a, y + b, z + c], [x + s * a, y + b, z - c]], [s, 0, 0], wear);
        api.quad([[x - a, y + s * b, z - c], [x + a, y + s * b, z - c], [x + a, y + s * b, z + c], [x - a, y + s * b, z + c]], [0, s, 0], wear);
      }
    },
    // turned about the z axis: profile of [radius, z, wear], each step a hard edge unless soft
    turn(profile, seg, { soft = false, a0 = 0, sweep = TAU } = {}) {
      const dirs = profile.slice(1).map(([r1, z1], j) => {
        const l = Math.hypot(r1 - profile[j][0], z1 - profile[j][1]) || 1;
        return [(z1 - profile[j][1]) / l, -(r1 - profile[j][0]) / l];
      });
      for (let j = 0; j < dirs.length; j++) {
        const [r0, z0, w0 = 0.5] = profile[j];
        const [r1, z1, w1 = 0.5] = profile[j + 1];
        const mix = (o) => (soft && o ? [dirs[j][0] + o[0], dirs[j][1] + o[1]] : dirs[j]);
        const n0 = mix(dirs[j - 1]), n1 = mix(dirs[j + 1]);
        for (let i = 0; i < seg; i++) {
          const a = a0 + (sweep * i) / seg, b = a0 + (sweep * (i + 1)) / seg;
          const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
          api.quad(
            [[ca * r0, sa * r0, z0], [cb * r0, sb * r0, z0], [cb * r1, sb * r1, z1], [ca * r1, sa * r1, z1]],
            [[ca * n0[0], sa * n0[0], n0[1]], [cb * n0[0], sb * n0[0], n0[1]], [cb * n1[0], sb * n1[0], n1[1]], [ca * n1[0], sa * n1[0], n1[1]]],
            [w0, w0, w1, w1],
          );
        }
      }
    },
    // a round rod between two points
    rod(a, b, r, sides = 8, wear = 0.5, r2 = r) {
      const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      const x = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      x.cross(d).normalize();
      const y = new THREE.Vector3().crossVectors(d, x);
      const ring = (i) => {
        const [c, s] = [Math.cos((i / sides) * TAU), Math.sin((i / sides) * TAU)];
        return [x.x * c + y.x * s, x.y * c + y.y * s, x.z * c + y.z * s];
      };
      const off = (p, n, k) => [p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k];
      for (let i = 0; i < sides; i++) {
        const [n, m] = [ring(i), ring(i + 1)];
        api.quad([off(a, n, r), off(a, m, r), off(b, m, r2), off(b, n, r2)], [n, m, m, n], wear);
      }
    },
    path(pts, r, sides = 6, wear = 0.5) {
      for (let i = 0; i < pts.length - 1; i++) api.rod(pts[i], pts[i + 1], Array.isArray(r) ? r[i] : r, sides, wear, Array.isArray(r) ? r[i + 1] : r);
    },
    // a round lump, stretched
    ball(x, y, z, rx, ry, rz, seg = 12) {
      const f = (i, j) => {
        const [a, b] = [(i / seg) * TAU, (j / (seg / 2)) * Math.PI];
        const n = [Math.cos(a) * Math.sin(b), Math.cos(b), Math.sin(a) * Math.sin(b)];
        return [[x + n[0] * rx, y + n[1] * ry, z + n[2] * rz], [n[0] / rx, n[1] / ry, n[2] / rz]];
      };
      for (let j = 0; j < seg / 2; j++) for (let i = 0; i < seg; i++) {
        const q = [f(i, j), f(i + 1, j), f(i + 1, j + 1), f(i, j + 1)];
        // the caps are triangles: take the winding from the wide side
        api.quad(q.map((k) => k[0]), q.map((k) => k[1]));
      }
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(nor), 4, true));
      g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(col), 4, true));
      g.setAttribute('aInfo', new THREE.BufferAttribute(new Uint8Array(inf), 4, false));
      g.setIndex(idx);
      return g;
    },
  };
  return api;
}

// A gear about the z axis at the pen's place. r is the pitch radius, n the tooth count, w the width.
function gear(k, { r, n, w = 0.22, style = 'straight', arms = 6, hub = 0.17, phase = 0, bolts = true, color = BRASS, plate = null }) {
  k.pen({ color });
  const m = (2 * r) / n;
  const [tip, root] = [r + m * 0.92, r - m * 1.1];
  const h = w / 2;
  const T = clamp(r * 0.14, m * 1.1, m * 2.4);
  const ri = root - T;
  const c = Math.min(0.035, T * 0.12);
  const seg = Math.round(clamp(r * 34, 28, 112));
  // the rim: lips polished bright, a sunk track between them holding the grime
  k.turn([[ri, h - c, 0.35], [ri, -h, 0.35]], seg);
  k.turn([[root, h, 0.6], [ri + T * 0.8, h, 0.62], [ri + T * 0.76, h - c, 0.05], [ri + T * 0.3, h - c, 0.12], [ri + T * 0.26, h, 0.62], [ri + c, h, 0.6], [ri, h - c, 1]], seg);
  k.turn([[ri, -h, 0.5], [root, -h, 0.5]], seg);
  // teeth
  const s = Math.PI / n;
  for (let i = 0; i < n; i++) {
    const a = phase + (i / n) * TAU;
    const P = (rad, da, z) => [Math.cos(a + da) * rad, Math.sin(a + da) * rad, z];
    const row = [[root - 0.002, s * 0.74], [r - m * 0.1, s * 0.52], [tip - m * 0.12, s * 0.27], [tip, s * 0.18]];
    const q = Math.min(c, m * 0.12);
    // floor of the gap, so the rim is closed between two teeth
    k.quad([P(root, s * 0.7, h), P(root, s * 1.3, h), P(root, s * 1.3, -h), P(root, s * 0.7, -h)], [Math.cos(a + s), Math.sin(a + s), 0], 0.1);
    for (const e of [-1, 1]) {
      for (let j = 0; j < 3; j++) {
        const [[r0, a0], [r1, a1]] = [row[j], row[j + 1]];
        const [x0, y0] = P(r0, e * a0, 0), [x1, y1] = P(r1, e * a1, 0);
        const l = Math.hypot(x1 - x0, y1 - y0);
        const nn = [(e * (y0 - y1)) / l, (e * (x1 - x0)) / l, 0];
        const wear = [0.25 + j * 0.25, 0.25 + j * 0.25, 0.5 + j * 0.25, 0.5 + j * 0.25];
        k.quad([P(r0, e * a0, h - q), P(r0, e * a0, -h), P(r1, e * a1, -h), P(r1, e * a1, h - q)], nn, [wear[0], wear[0], wear[2], wear[2]]);
        const i0 = a0 - q / r0, i1 = a1 - q / r1;
        k.quad([P(r0, e * a0, h - q), P(r1, e * a1, h - q), P(r1, e * i1, h), P(r0, e * i0, h)], [nn[0] * 0.7, nn[1] * 0.7, 0.7], 1);
        k.quad([P(r0, 0, h), P(r0, e * i0, h), P(r1, e * i1, h), P(r1, 0, h)], [0, 0, 1], [0.4, 0.4, 0.6, 0.6]);
        k.quad([P(r0, 0, -h), P(r0, e * a0, -h), P(r1, e * a1, -h), P(r1, 0, -h)], [0, 0, -1], 0.5);
      }
    }
    k.quad([P(tip, -s * 0.18, h), P(tip, s * 0.18, h), P(tip, s * 0.18, -h), P(tip, -s * 0.18, -h)], [Math.cos(a), Math.sin(a), 0], 1);
  }
  // the hub: a stepped boss with a ring of bolts
  const rh = Math.max(r * hub, 0.07);
  const H = h * 1.35;
  k.turn([[0.001, H + 0.05, 0.7], [rh * 0.4, H + 0.05, 0.9], [rh * 0.42, H, 0.05], [rh * 0.86, H, 0.5], [rh, H - 0.025, 1], [rh, -H, 0.4], [0.001, -H, 0.4]].reverse(), 28);
  if (bolts && rh > 0.16) {
    for (let i = 0; i < 6; i++) {
      const a = phase + ((i + 0.5) / 6) * TAU;
      stud(k, Math.cos(a) * rh * 0.66, Math.sin(a) * rh * 0.66, H, rh * 0.1, 6);
    }
  }
  if (r > 1.4) {
    // rivets round the sunk track
    const count = arms * 4;
    for (let i = 0; i < count; i++) {
      const a = phase + ((i + 0.5) / count) * TAU;
      stud(k, Math.cos(a) * (ri + T * 0.53), Math.sin(a) * (ri + T * 0.53), h - c, T * 0.1, 8);
    }
  }
  // the arms
  if (plate) k.pen({ color: plate });
  const span = ri - rh;
  if (style === 'plate') {
    const t = h * 0.45;
    const shape = new THREE.Shape().absarc(0, 0, ri + 0.01, 0, TAU);
    const hr = Math.min((ri + rh) * 0.5 * Math.sin(Math.PI / arms) * 0.8, span * 0.38);
    for (let i = 0; i < arms; i++) {
      const a = phase + (i / arms) * TAU;
      const [x, y] = [Math.cos(a) * (rh + span * 0.52), Math.sin(a) * (rh + span * 0.52)];
      shape.holes.push(new THREE.Path().absarc(x, y, hr, 0, TAU, true));
      const n = 26;
      for (let j = 0; j < n; j++) {
        const [u, w1] = [(j / n) * TAU, ((j + 1) / n) * TAU];
        const E = (g, rad, z) => [x + Math.cos(g) * rad, y + Math.sin(g) * rad, z];
        const inn = (g) => [-Math.cos(g), -Math.sin(g), 0];
        k.quad([E(u, hr, -t), E(w1, hr, -t), E(w1, hr, t), E(u, hr, t)], [inn(u), inn(w1), inn(w1), inn(u)], 0.4);
        // a raised bead round each hole
        k.quad([E(u, hr, t), E(w1, hr, t), E(w1, hr + 0.03, t + 0.022), E(u, hr + 0.03, t + 0.022)], [0, 0, 1], 1);
        k.quad([E(u, hr + 0.03, t + 0.022), E(w1, hr + 0.03, t + 0.022), E(w1, hr + 0.07, t), E(u, hr + 0.07, t)], [[Math.cos(u) * 0.5, Math.sin(u) * 0.5, 0.86], [Math.cos(w1) * 0.5, Math.sin(w1) * 0.5, 0.86], [Math.cos(w1) * 0.5, Math.sin(w1) * 0.5, 0.86], [Math.cos(u) * 0.5, Math.sin(u) * 0.5, 0.86]], [0.8, 0.8, 0.1, 0.1]);
      }
    }
    const flat = new THREE.ShapeGeometry(shape, 26);
    const p = flat.attributes.position;
    const ix = flat.index;
    for (const side of [1, -1]) {
      for (let i = 0; i < ix.count; i += 3) {
        const q = [0, 1, 2].map((j) => [p.getX(ix.getX(i + j)), p.getY(ix.getX(i + j)), side * t]);
        k.quad([q[0], q[1], q[2], q[2]], [0, 0, side], 0.45);
      }
    }
    flat.dispose();
    return;
  }
  const steps = style === 'curve' || style === 'crook' ? 9 : 5;
  for (let i = 0; i < arms; i++) {
    const base = phase + (i / arms) * TAU;
    const wide = clamp(r * 0.065, 0.035, 0.17);
    const lane = style === 'twin' ? [-0.34, 0.34] : [0];
    for (const side of lane) {
      const at = (u) => {
        const rad = rh * 0.9 + (span + rh * 0.1 + c) * u;
        let bend = 0;
        if (style === 'curve') bend = 0.62 * Math.sin(u * Math.PI * 0.5) ** 2;
        if (style === 'crook') bend = 0.17 * Math.sin(u * TAU);
        const off = side * lerp(rh * 1.2, r * 0.2, u);
        return [Math.cos(base + bend) * rad - Math.sin(base + bend) * off, Math.sin(base + bend) * rad + Math.cos(base + bend) * off];
      };
      const width = (u) => wide * (style === 'twin' ? 0.55 : 1) * (1.25 - 0.45 * u + 1.5 * Math.abs(2 * u - 1) ** 5);
      const cut = (u) => {
        const [x, y] = at(u);
        const [xa, ya] = at(Math.max(u - 0.01, 0)), [xb, yb] = at(Math.min(u + 0.01, 1));
        const l = Math.hypot(xb - xa, yb - ya);
        const t = [-(yb - ya) / l, (xb - xa) / l];
        const b = width(u);
        const f = h * 0.55;
        const g = Math.min(b * 0.35, 0.03);
        const p = (o, z) => [x + t[0] * o, y + t[1] * o, z];
        return { t, p: [p(-b, -f), p(-b, f - g), p(-b + g, f), p(-g, f + g * 1.2), p(g, f + g * 1.2), p(b - g, f), p(b, f - g), p(b, -f)] };
      };
      let last = cut(0);
      for (let j = 1; j <= steps; j++) {
        const now = cut(j / steps);
        const N = (o) => [[-1, 0], [-0.7, 0.7], [-0.45, 0.9], [0, 1], [0.45, 0.9], [0.7, 0.7], [1, 0]].map(([a, z]) => [o.t[0] * a, o.t[1] * a, z]);
        const [n0, n1] = [N(last), N(now)];
        for (let e = 0; e < 7; e++) k.quad([last.p[e], last.p[e + 1], now.p[e + 1], now.p[e]], [n0[e], n0[e], n1[e], n1[e]], [0.4, 0.95, 0.4, 0.75, 0.4, 0.95, 0.4][e]);
        last = now;
      }
    }
  }
  if (style === 'twin' || style === 'ringed') {
    const [a, f] = [rh + span * 0.5, h * 0.62];
    k.turn([[a - 0.06, -f, 0.4], [a - 0.06, f, 0.9], [a + 0.06, f, 0.9], [a + 0.06, -f, 0.4]].map(([x, y, z], i) => [x, y, i === 1 || i === 2 ? 0.8 : z]).reverse(), Math.round(seg * 0.7));
  }
}

// a domed rivet or, with six sides, a bolt head
function stud(k, x, y, z, r, seg) {
  const P = (a, rad, up) => [x + Math.cos(a) * rad, y + Math.sin(a) * rad, z + up];
  const tall = r * (seg === 6 ? 0.8 : 0.55);
  for (let i = 0; i < seg; i++) {
    const [a, b] = [(i / seg) * TAU, ((i + 1) / seg) * TAU];
    const mid = seg === 6 ? [(a + b) / 2, (a + b) / 2] : [a, b];
    const n = mid.map((g) => [Math.cos(g), Math.sin(g), seg === 6 ? 0.05 : 0.9]);
    k.quad([P(a, r, 0), P(b, r, 0), P(b, r * 0.7, tall), P(a, r * 0.7, tall)], [n[0], n[1], n[1], n[0]], [0.1, 0.1, 0.9, 0.9]);
    k.quad([P(a, r * 0.7, tall), P(b, r * 0.7, tall), P(0, 0, tall * 1.15), P(0, 0, tall * 1.15)], [0, 0, 1], 0.9);
  }
}

// ---------------------------------------------------------------------------------------------
// Shaders

const PARTS = 48;

const VERT = /* glsl */ `
attribute vec4 aInfo;
uniform vec4 uPart[PARTS]; // pivot, angle
uniform vec3 uAxis[PARTS];
vec3 spin(vec3 v, vec3 k, float a) {
  float c = cos(a);
  return v * c + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - c);
}
`;

const LIGHT_GLSL = /* glsl */ `
uniform sampler2D uMask;
uniform vec2 uSlant;   // how far the light shifts sideways and down for each step into the room
uniform vec3 uBeam;
uniform vec3 uDial;
uniform vec3 uHaze;
uniform float uAir;
uniform float uTime;
const vec2 DC = vec2(${DIAL[0].toFixed(1)}, ${DIAL[1].toFixed(1)});
const float DR = ${R.toFixed(1)};

// where the light at p came through the plane of the dial, from its centre
vec2 through(vec3 p) { return p.xy + uSlant * p.z - DC; }

// The light map holds what hangs in the way, by depth: a point is only shaded by what is nearer the dial.
float lit(vec2 q, float z, float lod) {
  float r = length(q);
  float w = 0.03 + z * 0.012;
  if (r > DR + w) return 0.0;
  vec4 m = textureLod(uMask, q / (DR * 2.1) + 0.5, lod);
  float a = m.a;
  a *= mix(1.0, m.r, smoothstep(1.9, 2.5, z));
  a *= mix(1.0, m.g, smoothstep(4.3, 4.9, z));
  a *= mix(1.0, m.b, smoothstep(5.7, 6.4, z));
  return a * (1.0 - smoothstep(DR - 0.12 - w, DR - 0.12 + w, r));
}
`;

const FRAG = /* glsl */ `
uniform vec3 uAmb;
uniform vec3 uFill;
uniform vec3 uLampPos;
uniform vec3 uLamp;
uniform vec3 uGlow;     // the brightest spot behind the milky glass, and how strong
uniform float uFrost;
uniform float uRain;
uniform float uFlash;
uniform float uPatina;
varying vec3 vP;
varying vec3 vL;        // position before the part turned, for patterns that turn with it
varying vec3 vN;
varying vec3 vT;        // direction of the lathe marks
varying vec4 vC;
flat varying float vKind;

float sq(float x) { return x * x; }

// What a polished thing sees: the dial, the lit floor, dim walls, a high cool window behind the eye.
vec3 room(vec3 p, vec3 d, float rough) {
  float up = d.y * 0.5 + 0.5;
  vec3 c = mix(vec3(0.05, 0.038, 0.03), uAmb * 0.55, smoothstep(0.3, 0.9, up)) + uHaze * 0.12;
  // tall things standing about in the dark
  c *= 0.55 + 0.9 * smoothstep(-0.2, 0.9, sin(d.x * 9.0 + d.z * 5.0) * 0.5 + 0.4 + 0.3 * sin(d.x * 23.0 - 1.0));
  float t = 0.0;
  if (d.z < -0.03) {
    vec2 q = p.xy + d.xy * (p.z / -d.z) - DC;
    float w = 0.25 + rough * (2.0 + p.z * 0.9);
    c += uDial * 1.15 * (1.0 - smoothstep(DR - w, DR + w, length(q)));
  }
  if (d.y < -0.03) {
    vec3 f = p + d * (p.y / -d.y);
    float w = 0.4 + rough * 3.0;
    c += uBeam * 0.13 * (1.0 - smoothstep(DR - w, DR + w * 2.0, length(through(f)))) * step(0.0, f.z) * smoothstep(-0.03, -0.25, -abs(d.y));
  }
  vec3 k = normalize(vec3(-0.45, 0.62, 0.64));
  float s = dot(d, k);
  float w = 0.05 + rough * 0.4;
  c += uFill * smoothstep(0.88 - w, 0.88 + w, s) * 1.3;
  return c;
}

float wood(vec2 g, float seed) {
  // g runs across and along the grain
  float a = dsNoise(vec2(g.x * 9.0 + seed * 17.0, g.y * 0.7 + seed * 5.0));
  float b = dsNoise(vec2(g.x * 46.0 + a * 5.0, g.y * 1.7 + seed * 9.0));
  float fade = 1.0 - smoothstep(0.012, 0.05, fwidth(g.x));
  return 0.62 + 0.36 * a + 0.36 * (b - 0.5) * fade;
}

vec3 dialGlass(vec2 d) {
  float r = length(d);
  float a = atan(d.y, d.x + 1e-5);
  vec2 cell = vec2(floor((a / 6.28319 + 0.5) * 24.0), r < 0.3 ? 0.0 : r < 0.66 ? 1.0 : r < 0.92 ? 2.0 : 3.0);
  float pane = dsHash12(cell + 3.0);
  float milk = dsFbm(d * 3.1 + vec2(0.0, 4.0)) * 0.6 + dsNoise(d * vec2(21.0, 9.0) + pane * 30.0) * 0.12;
  float drift = dsFbm(d * 0.9 + vec2(uTime * 0.018, 1.0));
  float glow = exp(-dot(d - uGlow.xy, d - uGlow.xy) * 3.2);
  vec3 c = uDial * 0.62 * (0.7 + 0.14 * pane + 0.4 * (milk - 0.3) + 0.4 * (drift - 0.45) + glow * uGlow.z);
  if (uGlow.z > 1.0) c += vec3(0.75, 0.85, 1.0) * 1.7 * (1.0 - smoothstep(0.085, 0.15, length(d - uGlow.xy))); // the moon itself
  // grime gathers towards the rim and under the bars
  c *= mix(vec3(0.62, 0.58, 0.5), vec3(1.0), 1.0 - smoothstep(0.72, 1.02, r + (milk - 0.35) * 0.3));
  c *= 0.93 + 0.14 * smoothstep(-0.8, 0.8, d.y);
  if (uFrost > 0.0) {
    float f = dsFbm(d * 5.0 + dsNoise(d * 13.0) * 0.8);
    float fern = abs(sin((d.x * 0.8 + d.y) * 34.0 + f * 9.0)) * 0.5 + abs(sin((d.x - d.y * 0.6) * 41.0 - f * 11.0)) * 0.5;
    float edge = smoothstep(0.42, 1.0, r + (f - 0.45) * 0.9 - 0.12 * d.y);
    c = mix(c, uDial * vec3(0.92, 1.0, 1.06) * (0.66 + 0.55 * fern), edge * 0.7);
    // flakes falling past outside
    for (int i = 0; i < 3; i++) {
      float s = 9.0 + float(i) * 6.0;
      vec2 g = d * s + vec2(sin(uTime * 0.4 + float(i)) * 0.6, uTime * (1.5 + float(i) * 0.5));
      vec2 id = floor(g);
      vec2 o = vec2(dsHash12(id + 7.0), dsHash12(id + 19.0)) * 0.6 + 0.2;
      c *= 1.0 - 0.17 * (1.0 - smoothstep(0.04, 0.24, length(fract(g) - o))) * step(0.45, dsHash12(id));
    }
  }
  if (uRain > 0.0) {
    // water running down in ropes
    float x = d.x * 24.0 + dsNoise(vec2(d.x * 9.0, d.y * 2.6 + 3.0)) * 2.4;
    float run = dsNoise(vec2(floor(x) * 3.7, d.y * 3.0 + uTime * (0.5 + dsHash12(vec2(floor(x), 2.0)))));
    float rope = smoothstep(0.5, 0.0, abs(fract(x) - 0.5)) * smoothstep(0.42, 0.8, run);
    c *= 1.0 + rope * 0.55 - 0.16 * smoothstep(0.25, 0.75, dsNoise(vec2(x * 0.7, d.y * 5.0 + uTime * 1.3)));
    c *= 1.0 + uFlash;
  }
  return c;
}

void main() {
  int kind = int(vKind + 0.5);
  vec3 n = normalize(vN);
  vec3 toEye = cameraPosition - vP;
  float dist = length(toEye);
  vec3 v = toEye / dist;
  vec3 base = vC.rgb * vC.rgb;
  float wear = vC.a;
  float rough = 0.85;
  float metal = 0.0;
  float occ = 1.0;
  float sheen = 0.0;
  vec3 col = vec3(0.0);

  if (kind == ${GLASS}) {
    col = dialGlass((vP.xy - DC) / DR);
  } else if (kind == ${GLOW}) {
    col = base * uLamp * 3.0;
  } else {
    if (kind == ${METAL}) {
      float g = dsNoise3(vL * vec3(2.3, 2.3, 2.3)) * 0.5 + dsNoise3(vL * vec3(6.1, 2.6, 6.1) + 2.0) * 0.3 + dsNoise3(vL * 13.0) * 0.2;
      float f = dsNoise3(vL * vec3(11.0, 11.0, 7.0) + 5.0);
      float green = clamp(uPatina * (0.35 + g * 0.9) + (0.5 - wear) * 1.1 - 0.12 + (f - 0.5) * 0.7, 0.0, 1.0);
      green *= 1.0 - smoothstep(0.6, 0.9, wear);
      vec3 verd = mix(vec3(0.05, 0.035, 0.022), vec3(0.16, 0.36, 0.29), smoothstep(0.2, 0.8, uPatina));
      base = mix(base, base * vec3(0.72, 0.6, 0.5), (1.0 - g) * 0.55);
      base = mix(base, verd, green * 0.85);
      metal = 1.0 - green * 0.75;
      rough = mix(0.26, 0.13, smoothstep(0.55, 1.0, wear)) + f * 0.14 + green * 0.35;
      occ = mix(0.35, 1.0, smoothstep(0.0, 0.45, wear));
    } else if (kind == ${IRON}) {
      float f = dsNoise3(vL * 9.0);
      base *= 0.7 + 0.6 * f;
      base = mix(base, vec3(0.16, 0.075, 0.04), smoothstep(0.55, 0.85, dsNoise3(vL * 2.1 + 9.0)) * 0.5);
      metal = 0.55;
      rough = 0.42 + 0.25 * f;
      occ = mix(0.45, 1.0, smoothstep(0.0, 0.5, wear));
    } else if (kind == ${WOOD}) {
      vec3 an = abs(n);
      // grain follows the long way of each timber, told by the wear value: under a half, it stands
      float up = step(wear, 0.45);
      vec2 g = up > 0.5 ? vec2(an.x > 0.5 ? vL.z : vL.x, vL.y) : an.y > 0.5 ? vL.zx : an.x > 0.6 ? vL.yz : vL.yx;
      base *= wood(g, floor(vC.a * 31.0)) * 1.15;
      rough = 0.62;
      base = mix(base, base * vec3(0.8, 0.9, 1.05), 0.4);
    } else if (kind == ${BRICK}) {
      vec2 g = (abs(n.z) > 0.5 ? vP.xy : vP.zy) / vec2(0.62, 0.21);
      float line = floor(g.y);
      g.x += 0.5 * mod(line, 2.0) + 40.0;
      vec2 id = vec2(floor(g.x), line);
      vec2 f = fract(g) - 0.5;
      float h = dsHash12(id);
      vec2 e = vec2(0.5 - abs(f.x), (0.5 - abs(f.y)) * 0.34) * 0.62;
      float rag = (dsNoise(vP.xy * 17.0 + vP.z * 13.0) - 0.5) * 0.016;
      float px = fwidth(vP.y) + fwidth(vP.x) * 0.3 + fwidth(vP.z) * 0.3;
      float gap = 1.0 - smoothstep(0.006 - px * 0.5, 0.02 + px, min(e.x, e.y) + rag);
      float far = 1.0 - smoothstep(0.03, 0.12, px);
      gap *= 0.35 + 0.65 * far;
      h = mix(0.5, h, 0.4 + 0.6 * far);
      float blot = dsFbm(vP.xy * 0.5 + vP.z * 0.37);
      base *= (0.62 + 0.62 * h) * mix(vec3(1.0), h > 0.7 ? vec3(0.8, 0.92, 1.06) : vec3(1.08, 0.94, 0.86), 0.7);
      base *= 0.72 + 0.4 * dsNoise(vP.xy * 31.0 + vP.z * 23.0);
      base = mix(base, vec3(0.2, 0.19, 0.18), gap * 0.75);
      base *= 0.5 + 0.95 * blot;
      vec2 tilt = sign(f) * (1.0 - smoothstep(0.0, 0.05, e)) * 0.6;
      n = normalize(n + (abs(n.z) > 0.5 ? vec3(tilt, 0.0) : vec3(0.0, tilt.y, tilt.x)));
      occ = wear * 2.0 * (1.0 - gap * 0.4);
      rough = 0.9;
    } else if (kind == ${STONE}) {
      base *= 0.7 + 0.5 * dsFbm(vP.xy * 2.2 + vP.z * 1.7) + 0.16 * dsNoise(vP.xy * 40.0 + vP.z * 31.0);
      occ = mix(0.4, 1.0, wear);
    } else if (kind == ${FLOOR}) {
      float w = 0.44;
      float b = floor(vP.x / w);
      float h = dsHash12(vec2(b, 3.0));
      float len = 3.4 + h * 1.6;
      float along = vP.z / len + h * 7.0;
      float id = floor(along) * 13.0 + b;
      float k = dsHash12(vec2(id, 9.0));
      vec2 e = vec2((0.5 - abs(fract(vP.x / w) - 0.5)) * w, (0.5 - abs(fract(along) - 0.5)) * len);
      vec2 px = vec2(fwidth(vP.x), fwidth(vP.z)) + 1e-4;
      float gap = max((1.0 - smoothstep(0.004, 0.012 + px.x, e.x)) * min(1.0, 0.016 / px.x), (1.0 - smoothstep(0.004, 0.012 + px.y, e.y)) * min(1.0, 0.016 / px.y));
      float grain = wood(vec2(vP.x, vP.z), k * 9.0);
      base *= grain * (0.66 + 0.6 * k);
      base = mix(base, base * vec3(1.25, 1.2, 1.12), smoothstep(0.45, 0.75, dsNoise(vP.xz * 0.6 + 7.0))); // scuffed pale where feet go
      base *= 1.0 - gap * 0.85;
      vec2 nail = vec2(e.x - 0.07, e.y - 0.09);
      base *= 1.0 - 0.7 * (1.0 - smoothstep(0.012, 0.022 + px.y, length(nail)));
      occ = wear * wear;
      rough = 0.36 + 0.3 * grain * k;
      n = normalize(n + vec3((dsNoise(vec2(vP.x * 9.0, vP.z * 1.1)) - 0.5) * 0.07, 0.0, (dsNoise(vP.xz * 1.7) - 0.5) * 0.05));
      sheen = 0.6;
    } else if (kind == ${CLOTH}) {
      // rope: strands winding round
      float s = sin((vL.y * 34.0 + atan(vN.z, vN.x + 1e-4) * 2.0));
      base *= 0.72 + 0.35 * s;
      n = normalize(n + vec3(0.0, cos(vL.y * 34.0) * 0.3, 0.0));
    } else if (kind == ${FUR}) {
      base *= 0.7 + 0.6 * dsNoise3(vL * vec3(60.0, 22.0, 60.0));
    }

    // 1. sun through the dial, cut by the wheels
    vec3 L = normalize(vec3(uSlant.x, uSlant.y, -1.0));
    vec2 q = through(vP);
    float ndl = max(dot(n, L), 0.0);
    float mask = lit(q, vP.z, clamp(log2(1.0 + vP.z * 0.42), 0.0, 3.0));
    vec3 key = uBeam * mask;
    // 2. the dial as a big soft lamp
    vec3 dc = vec3(DC, 0.0) - vP;
    float d2 = dot(dc, dc);
    vec3 dn = dc / sqrt(d2 + 1e-4);
    float soft = clamp(dot(n, dn) * 0.75 + 0.25, 0.0, 1.0) * DR * DR / (d2 + DR * DR) * (0.15 + 0.85 * clamp(-dn.z * 1.5, 0.0, 1.0));
    vec3 E = key * ndl * (kind == ${FLOOR} ? 1.7 : 1.15) + uDial * soft * 1.25 * occ;
    // 3. bounce off the sunlit boards, sky from high behind the eye, and the lamp
    E += uAmb * (0.5 + 0.5 * n.y) * occ;
    E += uBeam * 0.05 * (0.6 - 0.4 * n.y) * occ * exp(-vP.y * 0.16);
    vec3 F = normalize(vec3(-0.45, 0.62, 0.64));
    float fill = max(dot(n, F), 0.0) * (1.0 - smoothstep(6.5, 11.0, vP.z) * 0.8);
    E += uFill * 0.34 * fill * occ;
    vec3 ll = uLampPos - vP;
    float l2 = dot(ll, ll);
    vec3 ln = ll / sqrt(l2 + 1e-4);
    vec3 lamp = uLamp / (0.35 + l2 * 0.55);
    E += lamp * clamp(dot(n, ln) * 0.8 + 0.2, 0.0, 1.0) * occ;

    col = base * E * (1.0 - metal);

    // reflections
    vec3 r = reflect(-v, n);
    float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
    vec3 F0 = mix(vec3(0.04), base, metal);
    vec3 spec = F0 + (1.0 - F0) * fres * (1.0 - rough) * (metal > 0.3 ? 1.0 : 0.8);
    vec3 seen = vec3(0.0);
    if (metal > 0.3 || sheen > 0.0) seen = room(vP, r, rough) * mix(occ, 1.0, 0.25);
    float dimFront = 1.0 - smoothstep(6.5, 11.0, vP.z) * 0.6;
    if (kind == ${METAL}) {
      // lathe marks: the highlight spreads across them into a fan that the arms cut as they pass
      vec3 T = normalize(vT + vec3(0.0, 0.0, 1e-4));
      vec3 h1 = normalize(F + v);
      vec3 h2 = normalize(ln + v);
      float ring = 0.6 + 0.7 * dsNoise(vec2(length(vT) * 48.0, wear * 9.0)) * (1.0 - smoothstep(0.01, 0.03, fwidth(length(vT))));
      float s1 = pow(max(1.0 - sq(dot(T, h1)), 0.0), 130.0) * smoothstep(0.35, 0.95, dot(n, h1));
      float s2 = pow(max(1.0 - sq(dot(T, h2)), 0.0), 50.0) * smoothstep(0.2, 0.95, dot(n, h2));
      seen += (uFill * 3.4 * s1 * dimFront + lamp * 1.3 * s2) * ring * occ;
      seen += uFill * 0.16 * fill * occ;
    }
    vec3 hv = normalize(L + v);
    float a2 = sq(max(rough * rough, 0.03));
    float ndh = max(dot(n, hv), 0.0);
    float ggx = a2 / (3.14159 * sq(ndh * ndh * (a2 - 1.0) + 1.0));
    seen += key * ndl * min(ggx, 14.0) * 0.22;
    vec3 hl = normalize(ln + v);
    float ndl2 = max(dot(n, ln), 0.0);
    float nh2 = max(dot(n, hl), 0.0);
    seen += lamp * ndl2 * min(a2 / (3.14159 * sq(nh2 * nh2 * (a2 - 1.0) + 1.0)), 14.0) * 0.25;
    col += spec * seen;
    if (kind == ${FUR}) col += uDial * 0.6 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.2) * clamp(dot(n, dn) * 0.8 + 0.6, 0.0, 1.0);
  }

  // wheels right by the eye stay a dark frame for the rest
  col *= 1.0 - 0.62 * smoothstep(7.8, 9.0, vP.z) * (1.0 - smoothstep(11.0, 11.6, vP.z));

  // Haze: paler with distance and towards the dial, so the layers of wheels stand apart.
  vec3 rd = -v;
  vec2 da = (cameraPosition.xy + rd.xy * (cameraPosition.z / max(-rd.z, 0.05)) - DC) / DR;
  float near = rd.z < 0.0 ? exp(-max(length(da) - 0.75, 0.0) * 1.15) : 0.0;
  float hz = 1.0 - exp(-max(dist - 4.0, 0.0) * 0.021);
  float face = 1.0 - smoothstep(0.8, 1.2, length(da)); // keep the dial itself crisp behind its own glare
  hz *= 1.0 - 0.72 * face;
  col = mix(col, uHaze * (0.34 + 1.25 * near), hz);

  // Shafts: march the slanted cylinder of light and look up what cuts it.
  vec2 a = through(cameraPosition);
  vec2 b = rd.xy + uSlant * rd.z;
  float A = max(dot(b, b), 1e-5);
  float B = dot(a, b);
  float D = B * B - A * (dot(a, a) - DR * DR);
  if (D > 0.0) {
    float s = sqrt(D);
    float t0 = max((-B - s) / A, 0.5);
    float t1 = min((-B + s) / A, dist);
    if (rd.z < 0.0) t1 = min(t1, cameraPosition.z / -rd.z);
    if (t1 > t0) {
      const int STEPS = 16;
      float dt = (t1 - t0) / float(STEPS);
      float j = 0.15 + 0.7 * dsHash12(gl_FragCoord.xy);
      float sum = 0.0;
      // read the map as blurred as the steps are long, so the steps don't show
      float lod = clamp(log2(dt * sqrt(A) * 62.0) - 0.3, 1.0, 4.0);
      for (int i = 0; i < STEPS; i++) {
        float t = t0 + dt * (float(i) + j);
        vec3 p = cameraPosition + rd * t;
        vec2 q = a + b * t;
        sum += lit(q, p.z, lod) * exp(-p.z * 0.1) * (0.8 + 0.35 * sin(q.x * 1.7 + uTime * 0.13) * sin(q.y * 1.3 + p.z * 0.4 - uTime * 0.1));
      }
      float veil = 1.0 - exp(-sum * dt * 0.2);
      col += uBeam * uAir * veil * (0.35 + veil) * (1.0 - 0.78 * face);
    }
  }
  // and the glow in the air round the lamp
  vec3 w = uLampPos - cameraPosition;
  float along = clamp(dot(w, rd), 0.0, dist);
  col += uLamp * 0.012 / (0.12 + dot(w - rd * along, w - rd * along) * 1.6);
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

// ---------------------------------------------------------------------------------------------

export default {
  id: 'clockwork-hall',
  title: 'Clockwork Hall',
  subtitle: 'Daylight through a tower clock, turning with the wheels',
  swatch: ['#f4dfb0', '#8a5a22'],
  seed: 8,
  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = MOODS[Math.floor(rng.next() * MOODS.length) % MOODS.length];
    const narrow = 1 - clamp(camera.aspect / 1.4, 0.35, 1);
    const k = workshop();
    const parts = [{ pivot: [0, 0, 0], axis: [0, 0, 1], angle: () => 0 }];
    const part = (pivot, axis, angle) => parts.push({ pivot, axis, angle }) - 1;
    const metals = P.copper > 0.5 ? [COPPER, COPPER, BRASS] : [BRASS, GOLD, BRASS, COPPER];
    const styles = ['curve', 'plate', 'ringed', 'crook', 'twin', 'straight'];

    // ---- gear trains: each wheel is placed against the one that drives it, so teeth fall in gaps
    const wheel = (o, drive = null) => {
      const g = { n: 30, w: 0.22, arms: rng.pick([5, 6, 6, 7]), ...o };
      if (drive) {
        const dir = (o.dir * Math.PI) / 180;
        g.m = drive.m;
        g.r = (g.n * g.m) / 2;
        g.x = drive.x + Math.cos(dir) * (drive.r + g.r);
        g.y = drive.y + Math.sin(dir) * (drive.r + g.r);
        g.z = drive.z;
        g.speed = (-drive.speed * drive.n) / g.n;
        const p1 = ((dir - drive.phase) * drive.n) / TAU;
        g.phase = dir + Math.PI - ((0.5 - p1) * TAU) / g.n;
      } else {
        g.r = (g.n * g.m) / 2;
        g.phase = o.phase ?? rng.range(0, 6);
      }
      g.clock ??= drive?.clock ?? ((t) => t);
      g.color ??= rng.pick(metals);
      g.style ??= rng.pick(styles);
      g.part = part([g.x, g.y, g.z], [0, 0, 1], (t) => g.speed * g.clock(t));
      k.pen({ kind: METAL, part: g.part, cast: g.cast ?? drive?.cast ?? MID }).at(g.x, g.y, g.z);
      g.cast ??= drive?.cast ?? MID;
      gear(k, g);
      // its axle, and the iron arm that carries it
      k.pen({ kind: IRON, color: STEEL });
      k.rod([0, 0, -g.w * 2.4], [0, 0, g.w * 2.4], Math.max(g.r * 0.055, 0.035), 10, 0.8);
      return g;
    };
    // an iron strap from a bearing at (x, y) to somewhere solid
    const strap = (x, y, z, x2, y2, wide = 0.13) => {
      const a = Math.atan2(y2 - y, x2 - x);
      const l = Math.hypot(x2 - x, y2 - y);
      k.pen({ kind: IRON, color: CAST, part: 0 }).at(x, y, z, 0, 0, a);
      k.box(l / 2, 0, 0, l, wide, 0.09, 0.5);
      k.box(l / 2, 0, 0.06, l, wide * 0.3, 0.05, 0.8);
      k.turn([[0.001, 0.12], [wide * 0.8, 0.12, 0.9], [wide * 1.05, 0.08, 1], [wide * 1.05, -0.06], [0.001, -0.06]].reverse(), 18);
      for (let i = 0.6; i < l - 0.2; i += 0.7) stud(k, i, 0, 0.085, 0.03, 6);
    };

    // The beat: two seconds a tick, and the whole ticking train moves in one quick, slightly springy step.
    const BEAT = 2;
    const swing = (t) => Math.cos((t / BEAT) * Math.PI);
    const ticks = (t) => {
      const b = t / BEAT + 0.42;
      const f = b - Math.floor(b);
      const s = clamp(f / 0.16, 0, 1);
      return Math.floor(b) + s * s * (3 - 2 * s) + (f < 0.4 ? Math.sin(f * 40) * 0.05 * Math.exp(-f * 14) * s : 0);
    };

    // behind the dial
    const a0 = wheel({ x: -2.95, y: 3.15, z: 1.75, m: 0.1, n: 44, speed: 0.052, style: 'curve', color: BRASS, cast: FAR, w: 0.2 });
    const a1 = wheel({ n: 15, dir: 6, style: 'plate', arms: 5, color: COPPER, w: 0.24 }, a0);
    const a2 = wheel({ n: 33, dir: -9, style: 'crook', color: GOLD, w: 0.2 }, a1);
    const a3 = wheel({ n: 20, dir: 48, style: 'straight', color: BRASS, arms: 5, w: 0.2 }, a2);
    const hub = wheel({ x: 0, y: DIAL[1], z: 1.2, m: 0.06, n: 30, speed: 0.12, style: 'ringed', arms: 5, color: GOLD, cast: FAR, w: 0.12 });
    const h1 = wheel({ n: 14, dir: 118, style: 'plate', arms: 4, color: COPPER, w: 0.16 }, hub);
    strap(a0.x, a0.y, 1.5, -5.2, 1.2);
    strap(a1.x, a1.y, 1.5, a1.x + 0.1, 0.1);
    strap(a2.x, a2.y, 1.5, 4.6, 1.4);
    strap(a3.x, a3.y, 1.5, 5.2, 5.5);
    strap(h1.x, h1.y, 0.95, 0, DIAL[1], 0.1);

    // middle of the room
    const b0 = wheel({ x: -6.0, y: 6.7, z: 4.5, m: 0.13, n: 44, speed: 0.04, style: 'ringed', arms: 6, color: metals[0], w: 0.3 });
    const b1 = wheel({ n: 17, dir: -63, style: 'plate', arms: 5, color: metals[1], w: 0.36 }, b0);
    wheel({ n: 27, dir: 196, style: 'curve', arms: 5, color: BRASS, w: 0.3 }, b1);
    const c0 = wheel({ x: 6.3, y: 3.05, z: 4.3, m: 0.13, n: 36, speed: 0.045, style: 'twin', arms: 5, color: metals[2], w: 0.3 });
    const c1 = wheel({ n: 14, dir: 112, style: 'plate', arms: 4, color: COPPER, w: 0.36 }, c0);
    const c2 = wheel({ n: 30, dir: 58, style: 'crook', arms: 6, color: metals[1], w: 0.3 }, c1);
    strap(b0.x, b0.y, 4.1, -HALF, 6.7, 0.2);
    strap(b1.x, b1.y, 4.1, -5.6, 0.2, 0.17);
    strap(c0.x, c0.y, 3.9, HALF, 3.05, 0.2);
    strap(c1.x, c1.y, 3.9, c2.x, c2.y, 0.15);
    strap(c2.x, c2.y, 3.9, HALF, 8.6, 0.2);

    // close to the eye, cropped by the frame and nearly dark
    const inx = 1.9 * narrow;
    wheel({ x: -6.55 + inx, y: 0.75, z: 9.6, m: 0.2, n: 40, speed: -0.03, style: 'ringed', arms: 7, color: BRASS, cast: NONE, w: 0.5 });
    wheel({ x: 6.5 - inx, y: 9.7, z: 10.2, m: 0.2, n: 35, speed: 0.036, style: 'curve', arms: 6, color: GOLD, cast: NONE, w: 0.5 });

    // ---- escapement and pendulum
    const [px, py, pz] = [2.75, 8.05, 5.25];
    const esc = wheel({ x: px, y: py, z: pz, m: 0.075, n: 30, speed: TAU / 60, clock: ticks, style: 'crook', arms: 5, color: GOLD, cast: NEAR, w: 0.1, phase: 0 });
    wheel({ n: 12, dir: 200, style: 'plate', arms: 4, color: BRASS, w: 0.14 }, esc);
    const hang = [px, py + 1.75, pz + 0.2];
    const rock = part(hang, [0, 0, 1], (t) => 0.1 * swing(t));
    k.pen({ kind: METAL, part: rock, cast: NEAR, color: STEEL }).at(...hang);
    const arc = [];
    for (let i = 0; i <= 14; i++) {
      const a = -Math.PI / 2 + ((i / 14) * 2 - 1) * 0.95;
      arc.push([Math.cos(a) * 1.05 * (0.96 + 0.1 * Math.abs(i / 7 - 1)), Math.sin(a) * 0.62 + 0.02, -0.18]);
    }
    k.pen({ color: BRASS }).path(arc, 0.085, 8, 0.75);
    k.path([arc[0], [arc[0][0] * 0.86, arc[0][1] - 0.36, -0.18]], [0.07, 0.02], 6, 1);
    k.path([arc[14], [arc[14][0] * 0.86, arc[14][1] - 0.36, -0.18]], [0.07, 0.02], 6, 1);
    k.rod([0, 0, -0.18], [0, -0.62, -0.18], 0.07, 8, 0.7);
    k.pen({ color: BRASS }).turn([[0.001, 0.16], [0.16, 0.16, 0.9], [0.2, 0.1, 1], [0.2, -0.3], [0.001, -0.3]].reverse(), 20);
    const bob = part(hang, [0, 0, 1], (t) => 0.105 * swing(t));
    const drop = 7.15;
    k.pen({ part: bob, color: STEEL }).at(...hang);
    for (const e of [-1, 1]) k.rod([e * 0.085, -0.2, 0.12], [e * 0.085, -drop + 0.5, 0.12], 0.026, 7, 0.85);
    k.pen({ color: COPPER }).rod([0, 0, 0.12], [0, -drop, 0.12], 0.034, 8, 0.7);
    for (let i = 0; i < 5; i++) k.pen({ color: BRASS }).box(0, -0.25 - (i * (drop - 0.75)) / 4, 0.12, 0.28, 0.1, 0.09, 0.8);
    k.at(hang[0], hang[1] - drop, hang[2] + 0.12);
    k.turn([[0.001, 0.24, 0.7], [0.12, 0.24, 0.8], [0.14, 0.19, 0.2], [0.4, 0.17, 0.5], [0.66, 0.1, 0.55], [0.69, 0.12, 1], [0.78, 0.07, 1], [0.8, 0, 1], [0.78, -0.07], [0.001, -0.18]].reverse(), 56, { soft: true });
    k.pen({ color: STEEL }).rod([0, -0.75, 0], [0, -1.05, 0], 0.04, 6, 0.8);
    // the cock that holds it all
    k.pen({ kind: IRON, color: CAST, part: 0 }).at(0, 0, 0);
    k.box(hang[0], hang[1] + 0.22, hang[2] - 0.05, 0.75, 0.3, 0.34);

    // ---- worm on a standing shaft, driving the big right-hand wheel, with bevel wheels on top
    const wx = c0.x - c0.r - 0.2;
    const lead = c0.m * Math.PI;
    const shaft = part([wx, 0, c0.z], [0, 1, 0], (t) => c0.speed * c0.n * t);
    k.pen({ kind: METAL, color: STEEL, part: shaft, cast: MID }).at(wx, 0, c0.z);
    k.rod([0, 0.1, 0], [0, 7.05, 0], 0.07, 12, 0.7);
    k.pen({ color: GOLD });
    const turns = 5, fine = 20;
    for (let i = 0; i < turns * fine; i++) {
      const g = (u, r, o) => [Math.cos((u / fine) * TAU) * r, c0.y + (u / fine - turns / 2) * lead + o * lead, -Math.sin((u / fine) * TAU) * r];
      const n = (u, a, b) => [Math.cos((u / fine) * TAU) * a, b, -Math.sin((u / fine) * TAU) * a];
      const prof = [[0.1, -0.5], [0.1, -0.3], [0.24, -0.12], [0.24, 0.12], [0.1, 0.3], [0.1, 0.5]];
      const nn = [[1, 0], [0.4, -0.9], [1, 0], [0.4, 0.9], [1, 0]];
      for (let e = 0; e < 5; e++) k.quad([g(i, ...prof[e]), g(i + 1, ...prof[e]), g(i + 1, ...prof[e + 1]), g(i, ...prof[e + 1])], [n(i, ...nn[e]), n(i + 1, ...nn[e]), n(i + 1, ...nn[e]), n(i, ...nn[e])], [0.1, 0.5, 1, 0.5, 0.1][e]);
    }
    const bev = { r: 0.5, n: 20, w: 0.2, style: 'plate', arms: 4, bolts: false, color: COPPER };
    k.pen({ part: shaft }).at(wx, 7.05, c0.z, -Math.PI / 2).cone(1.9);
    gear(k, { ...bev, phase: 0 });
    const cross = part([wx, 7.05 + 0.5, c0.z], [1, 0, 0], (t) => c0.speed * c0.n * t);
    k.pen({ part: cross, kind: METAL }).at(wx + 0.5, 7.55, c0.z, 0, -Math.PI / 2);
    gear(k, { ...bev, color: BRASS, phase: Math.PI / 20 });
    k.cone(0).pen({ color: STEEL }).at(0, 0, 0);
    k.rod([wx + 0.4, 7.55, c0.z], [HALF, 7.55, c0.z], 0.06, 10, 0.7);
    k.pen({ kind: IRON, color: CAST, part: 0 }).box(wx, 0.12, c0.z, 0.5, 0.24, 0.5);
    k.box(wx, 6.55, c0.z - 0.15, 0.34, 0.2, 0.5);

    // ---- drums, ropes and weights
    const drum = (w, side, low, slow) => {
      k.pen({ kind: WOOD, color: OAK, part: w.part, cast: NEAR }).at(w.x, w.y, w.z + 0.95);
      k.turn([[0.001, 0.62], [0.92, 0.62], [0.92, 0.5], [0.72, 0.48], [0.72, -0.48], [0.92, -0.5], [0.92, -0.62], [0.001, -0.62]].reverse(), 32);
      // its end: a turned brass cap with a ratchet
      k.pen({ kind: METAL, color: GOLD }).turn([[0.88, 0.63, 0.9], [0.84, 0.66, 1], [0.62, 0.66, 0.55], [0.6, 0.635, 0.1], [0.36, 0.635, 0.3], [0.34, 0.7, 1], [0.16, 0.7, 0.6], [0.14, 0.78, 1], [0.001, 0.78, 0.7]], 36);
      for (let i = 0; i < 8; i++) stud(k, Math.cos((i / 8) * TAU) * 0.73, Math.sin((i / 8) * TAU) * 0.73, 0.66, 0.045, 6);
      k.pen({ kind: METAL, color: BRASS }).turn([[0.93, 0.6, 0.8], [0.95, 0.6, 1], [0.95, 0.52, 1], [0.93, 0.52, 0.8]].reverse(), 32);
      k.pen({ kind: CLOTH, color: [0.72, 0.6, 0.42] });
      for (let i = 0; i < 9; i++) k.turn([[0.72, i * 0.1 - 0.45], [0.77, i * 0.1 - 0.43], [0.79, i * 0.1 - 0.4], [0.77, i * 0.1 - 0.37], [0.72, i * 0.1 - 0.35]], 24, { soft: true });
      const x = w.x + side * 0.79;
      const z = w.z + 0.95 + slow;
      k.pen({ part: 0 }).at(0, 0, 0);
      k.rod([x, w.y, z], [x, low + 1.2, z], 0.045, 7);
      k.pen({ kind: IRON, color: CAST }).at(x, low, z, -Math.PI / 2);
      k.turn([[0.001, 1.22, 0.8], [0.05, 1.2, 0.8], [0.06, 1.06], [0.3, 1.02, 0.8], [0.36, 0.95, 0.9], [0.36, 0.08, 0.6], [0.3, 0, 0.9], [0.001, 0]].reverse(), 26, { soft: true });
      k.pen({ kind: METAL, color: BRASS });
      for (const y of [0.2, 0.78]) k.turn([[0.36, y - 0.04, 0.5], [0.385, y - 0.03, 1], [0.385, y + 0.03, 1], [0.36, y + 0.04, 0.5]], 26);
    };
    drum(b0, 1, 1.5, 0.2);
    drum(c2, 1, 4.1, -0.1);

    // ---- bells in the dark above
    for (const [x, y, z, r] of [[-3.3, 8.75, 6.3, 0.95], [-0.75, 9.3, 5.6, 0.72], [0.95, 9.15, 6.8, 0.55]]) {
      k.pen({ kind: METAL, color: [0.86, 0.56, 0.27], part: 0, cast: NEAR }).at(x, y, z, -Math.PI / 2);
      k.turn([[0.9, 0.06, 0.2], [0.97, -0.02, 0.9], [1, 0.03, 1], [0.95, 0.13, 0.9], [0.83, 0.32, 0.5], [0.72, 0.6, 0.5], [0.66, 0.95, 0.5], [0.62, 1.2, 0.85], [0.6, 1.25, 0.3], [0.5, 1.38, 0.6], [0.26, 1.46, 0.6], [0.001, 1.48, 0.6]].map(([a, b, w]) => [a * r, b * r, w]), 40, { soft: true });
      k.turn([[0.88, 0.08, 0.1], [0.62, 0.7, 0.0], [0.001, 1.2, 0.0]].map(([a, b, w]) => [a * r, b * r, w]).reverse(), 32, { soft: true });
      k.pen({ kind: IRON, color: CAST }).at(x, y, z);
      k.rod([0, 1 * r, 0], [0, -0.02, 0], 0.03, 6);
      k.ball(0, -0.05, 0, 0.13 * r + 0.03, 0.15 * r + 0.03, 0.13 * r + 0.03, 10);
      k.box(0, 1.6 * r, 0, 0.16, 0.4, 0.3);
    }

    // ---- the dial: glass, bars, numerals, hands
    k.pen({ kind: GLASS, color: [1, 1, 1], part: 0, cast: NONE }).at(DIAL[0], DIAL[1], 0);
    k.turn([[R, 0], [0.001, 0]], 64);
    k.pen({ kind: IRON, color: CAST, cast: PANE });
    const hoop = (r, w, d) => k.turn([[r - w, 0, 0.3], [r - w, d, 0.8], [r + w, d, 0.8], [r + w, 0, 0.3]].reverse(), 96);
    hoop(R * 0.985, 0.07, 0.22);
    hoop(R * 0.92, 0.022, 0.1);
    hoop(R * 0.66, 0.03, 0.12);
    hoop(R * 0.3, 0.022, 0.1);
    const bar = (a, r0, r1, w, d = 0.1) => {
      const [c, q] = [Math.cos(a), Math.sin(a)];
      const E = (r, o, z) => [c * r - q * o, q * r + c * o, z];
      k.quad([E(r0, -w, d), E(r1, -w, d), E(r1, w, d), E(r0, w, d)], [0, 0, 1], 0.6);
      for (const e of [-1, 1]) k.quad([E(r0, e * w, 0), E(r1, e * w, 0), E(r1, e * w, d), E(r0, e * w, d)], [-q * e, c * e, 0], 0.5);
    };
    for (let i = 0; i < 12; i++) bar(((i + 0.5) / 12) * TAU, R * 0.3, R * 0.98, 0.018);
    for (let i = 0; i < 60; i++) bar(Math.PI / 2 + (i / 60) * TAU, R * 0.925, R * 0.965, i % 5 ? 0.012 : 0.035, 0.05);
    // numerals from plain strokes, read from the street and so mirrored in here
    const glyphs = { I: [[0, 0, 0, 1, 1]], V: [[-0.32, 1, 0, 0, 1], [0.32, 1, 0, 0, 0.5]], X: [[-0.32, 1, 0.32, 0, 1], [0.32, 1, -0.32, 0, 0.5]] };
    const wide = { I: 0.34, V: 0.82, X: 0.84 };
    const HOURS = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
    HOURS.forEach((word, hour) => {
      const a = (hour / 12) * TAU;
      const out = [-Math.sin(a), Math.cos(a)];
      const right = [-Math.cos(a), -Math.sin(a)];
      const tall = 0.62;
      let x = -[...word].reduce((q, c) => q + wide[c], 0) / 2;
      const at = (u, w, z) => [out[0] * (R * 0.71 + w * tall) + right[0] * u * tall * 0.8, out[1] * (R * 0.71 + w * tall) + right[1] * u * tall * 0.8, z];
      const slab = (u0, v0, u1, v1, w) => {
        const l = Math.hypot(u1 - u0, v1 - v0) || 1;
        const [nx, ny] = [((v1 - v0) / l) * w, (-(u1 - u0) / l) * w];
        const c = [[u0 - nx, v0 - ny], [u0 + nx, v0 + ny], [u1 + nx, v1 + ny], [u1 - nx, v1 - ny]];
        k.quad(c.map(([p, q]) => at(p, q, 0.12)), [0, 0, 1], 0.6);
        for (let i = 0; i < 4; i++) {
          const [p, q] = [c[i], c[(i + 1) % 4]];
          const [A, B] = [at(...p, 0), at(...q, 0)];
          const mid = at((c[0][0] + c[2][0]) / 2, (c[0][1] + c[2][1]) / 2, 0);
          k.quad([A, B, at(...q, 0.12), at(...p, 0.12)], [(A[0] + B[0]) / 2 - mid[0], (A[1] + B[1]) / 2 - mid[1], 0], 0.4);
        }
      };
      for (const c of word) {
        const mid = x + wide[c] / 2;
        for (const [u0, v0, u1, v1, w] of glyphs[c]) slab(mid + u0, v0, mid + u1, v1, 0.075 * w + 0.015);
        x += wide[c];
      }
      const half = -x;
      for (const v0 of [0, 1]) slab(half, v0, -half, v0, 0.025); // serif lines
    });
    const hand = (len, w, z, ring, angle) => {
      k.pen({ part: part([...DIAL, z], [0, 0, 1], angle), cast: PANE, color: [0.1, 0.1, 0.12] }).at(...DIAL, z);
      const prof = [[-0.24, 0.5], [-0.2, 0.9], [-0.08, 0.35], [0, 1.1], [0.1, 0.4], [0.5, 0.75], [0.66, 0.35]];
      const strip = (list) => {
        for (let i = 0; i < list.length - 1; i++) {
          const [[y0, w0], [y1, w1]] = [list[i], list[i + 1]];
          k.quad([[-w0 * w, y0 * len, 0.05], [w0 * w, y0 * len, 0.05], [w1 * w, y1 * len, 0.05], [-w1 * w, y1 * len, 0.05]], [0, 0, 1], 0.6);
          for (const e of [-1, 1]) k.quad([[e * w0 * w, y0 * len, 0], [e * w1 * w, y1 * len, 0], [e * w1 * w, y1 * len, 0.05], [e * w0 * w, y0 * len, 0.05]], [e, 0, 0], 0.9);
        }
      };
      strip(prof);
      const o = ring * w;
      const y = 0.66 * len + o;
      for (let i = 0; i < 24; i++) {
        const E = (u, r) => [Math.cos((u / 24) * TAU) * r, y + Math.sin((u / 24) * TAU) * r, 0.05];
        k.quad([E(i, o * 0.55), E(i + 1, o * 0.55), E(i + 1, o * 1.1), E(i, o * 1.1)], [0, 0, 1], 0.6);
      }
      strip([[0.66 + (o * 1.9) / len, 0.5], [0.72 + (o * 2.1) / len, 1.3], [1, 0.05]]);
    };
    const start = P.time;
    const minute = (t) => ((start % 1) + ticks(t) / 420) * TAU;
    hand(R * 0.62, 0.13, 0.26, 1.7, (t) => ((start + ticks(t) / 420) / 12) * TAU);
    hand(R * 0.9, 0.1, 0.36, 1.7, minute);
    k.pen({ kind: METAL, color: BRASS, part: 0, cast: PANE }).at(...DIAL, 0.3);
    k.turn([[0.001, 0.2], [0.13, 0.18, 0.9], [0.2, 0.1, 1], [0.2, -0.1], [0.001, -0.1]].reverse(), 24);
    k.pen({ kind: IRON, color: STEEL }).rod([0, 0, 0], [0, 0, 1], 0.06, 10, 0.7);

    // ---- the room itself
    k.pen({ kind: BRICK, color: [0.56, 0.45, 0.4], part: 0, cast: NONE }).at(0, 0, 0);
    const sh = (x, y, z) => 0.5 * clamp(0.35 + y * 0.22, 0, 1) * clamp(0.4 + z * 0.35, 0.3, 1) * clamp(1.25 - y * 0.045, 0.4, 1);
    // back wall as rings round the dial, out to the corners
    const edge = (a) => {
      const [c, q] = [Math.cos(a), Math.sin(a)];
      const tx = HALF / Math.max(Math.abs(c), 1e-4);
      const ty = (q > 0 ? TOP - DIAL[1] : DIAL[1]) / Math.max(Math.abs(q), 1e-4);
      return Math.min(tx, ty);
    };
    const angles = [];
    for (let i = 0; i < 64; i++) angles.push((i / 64) * TAU);
    for (const [cx, cy] of [[HALF, TOP - DIAL[1]], [-HALF, TOP - DIAL[1]], [-HALF, -DIAL[1]], [HALF, -DIAL[1]]]) angles.push((Math.atan2(cy, cx) + TAU) % TAU);
    angles.sort((x, y) => x - y);
    angles.forEach((a, i) => {
      const b = angles[(i + 1) % angles.length] + (i === angles.length - 1 ? TAU : 0);
      for (let j = 0; j < 5; j++) {
        const W = (g, u) => {
          const r = lerp(R + 0.03, edge(g), u);
          return [DIAL[0] + Math.cos(g) * r, Math.max(DIAL[1] + Math.sin(g) * r, 0), 0.12];
        };
        const q = [W(a, j / 5), W(b, j / 5), W(b, (j + 1) / 5), W(a, (j + 1) / 5)];
        k.quad(q, [0, 0, 1], q.map((p) => 0.5 * clamp(0.4 + p[1] * 0.2, 0, 1) * clamp((HALF - Math.abs(p[0])) * 0.4 + 0.5, 0, 1)));
      }
    });
    for (const e of [-1, 1]) {
      for (let i = 0; i < 10; i++) for (let j = 0; j < 8; j++) {
        const W = (a, b) => [e * HALF, (b / 8) * TOP, 0.12 + a * 1.6];
        const q = [W(i, j), W(i + 1, j), W(i + 1, j + 1), W(i, j + 1)];
        k.quad(q, [-e, 0, 0], q.map((p) => sh(...p)));
      }
    }
    // the stone ring the dial sits in
    k.pen({ kind: STONE, color: [0.62, 0.58, 0.52], cast: NONE }).at(...DIAL, 0.1);
    for (let i = 0; i < 28; i++) {
      const gap = 0.012;
      const tone = rng.range(0.84, 1.06);
      k.pen({ color: [0.62 * tone, 0.58 * tone, 0.52 * tone] });
      const sweep = TAU / 28 - gap;
      k.turn([[R + 0.02, -0.1, 0.1], [R + 0.02, 0.34, 0.5], [R + 0.08, 0.4, 1], [R + 0.52, 0.4, 0.9], [R + 0.58, 0.34, 1], [R + 0.58, 0, 0.2]].reverse(), 4, { a0: (i / 28) * TAU, sweep });
    }

    // floor, darkened where things stand on it
    const feet = [[-HALF, 4, 0.01, 30, 1.3], [HALF, 4, 0.01, 30, 1.3], [0, 0, 30, 0.01, 1.2]];
    const stand = (x, z, w, d, soft = 0.55) => feet.push([x, z, w / 2, d / 2, soft]);
    k.pen({ kind: WOOD, color: OAK, cast: MID }).at(0, 0, 0);
    // timber frame: posts, braces, tie beams
    for (const [x, z, w] of [[-7.9, 1.6, 0.5], [7.9, 1.6, 0.5], [-7.7, 6.6, 0.56], [7.9, 6.2, 0.56]]) {
      k.pen({ kind: WOOD, color: OAK, cast: z < 3 ? FAR : NEAR }).at(0, 0, 0);
      k.box(x, 6, z, w, 12.4, w, 0.4);
      stand(x, z, w, w, 0.8);
      k.at(x - Math.sign(x) * 0.95, 9.75, z, 0, 0, Math.sign(x) * 0.78).box(0, 0, 0, 0.3, 2.9, 0.3, 0.37);
      k.pen({ kind: IRON, color: CAST }).at(0, 0, 0).box(x, 10.7, z, w + 0.05, 0.2, w + 0.05, 0.6);
      k.box(x, 0.3, z, w + 0.08, 0.6, w + 0.08, 0.6);
    }
    k.pen({ kind: WOOD, color: OAK, cast: NONE }).at(0, 0, 0);
    k.box(0, 11, 1.6, HALF * 2, 0.6, 0.5, 0.6);
    k.box(0, 10.9, 6.3, HALF * 2, 0.62, 0.55, 0.62);
    for (let i = -3; i <= 3; i++) k.box(i * 2.7, 11.5, 6, 0.34, 0.4, 13, 0.64);

    // workbench and lamp
    const bx = 6.15 - 3.7 * narrow, bz = 6.75;
    k.pen({ kind: WOOD, color: [0.4, 0.3, 0.2], cast: NONE }).at(bx, 0, bz);
    k.box(0, 1.28, 0, 3.3, 0.13, 1.15, 0.55);
    k.box(0, 1.1, 0.48, 3.0, 0.2, 0.08, 0.58);
    k.box(0, 0.4, 0, 2.9, 0.08, 0.9, 0.6);
    for (const e of [-1, 1]) for (const f of [-1, 1]) k.box(e * 1.45, 0.62, f * 0.42, 0.14, 1.24, 0.14, 0.4);
    stand(bx, bz, 3.1, 1.1, 1.1);
    const lampX = bx - 0.85;
    k.pen({ kind: METAL, color: BRASS }).at(lampX, 1.345, bz + 0.1, -Math.PI / 2);
    k.turn([[0.17, 0, 0.6], [0.17, 0.03, 1], [0.06, 0.07, 0.3], [0.05, 0.13, 0.6], [0.15, 0.2, 0.8], [0.16, 0.27, 0.6], [0.09, 0.34, 0.9], [0.08, 0.38, 1], [0.001, 0.38, 0.5]], 28, { soft: true });
    k.turn([[0.1, 0.4, 1], [0.105, 0.42, 1], [0.1, 0.44, 1]], 24);
    k.pen({ kind: GLOW, color: [1, 0.62, 0.28] });
    k.turn([[0.03, 0.4], [0.055, 0.46], [0.045, 0.54], [0.001, 0.66]], 10, { soft: true });
    const lampPos = [lampX, 1.345 + 0.55, bz + 0.1];
    // clutter: a clock movement in pieces, a vice, oil can, rolled drawings, books
    k.pen({ kind: METAL, color: GOLD }).at(bx + 0.05, 1.36, bz + 0.15, -Math.PI / 2 + 0.12);
    gear(k, { r: 0.24, n: 28, w: 0.04, style: 'crook', arms: 5, color: GOLD, bolts: false });
    k.pen({ kind: METAL }).at(bx + 0.42, 1.52, bz - 0.12, -0.35, 0.5);
    gear(k, { r: 0.19, n: 24, w: 0.04, style: 'straight', arms: 4, color: COPPER, bolts: false });
    k.pen({ kind: METAL, color: COPPER }).at(bx - 0.35, 1.345, bz + 0.3, -Math.PI / 2);
    k.turn([[0.1, 0, 0.8], [0.1, 0.1, 0.6], [0.03, 0.17, 0.9], [0.02, 0.2, 0.9], [0.006, 0.36, 0.9], [0.001, 0.36]], 16);
    k.pen({ kind: STONE, color: [0.74, 0.68, 0.56] }).at(0, 0, 0);
    for (let i = 0; i < 4; i++) k.rod([bx + 0.75 + i * 0.09, 1.39 + (i % 2) * 0.07, bz - 0.4], [bx + 1.2 + i * 0.05, 1.39 + (i % 2) * 0.07, bz + 0.38], 0.042, 8, 0.7);
    [[0.42, 0.28, 0.2], [0.2, 0.3, 0.36], [0.5, 0.42, 0.3]].forEach((c, i) => k.pen({ color: c }).at(bx + 1.32, 1.39 + i * 0.09, bz - 0.2, 0, rng.range(-0.3, 0.3)).box(0, 0, 0, 0.42, 0.085, 0.3, 0.7));

    // ladder against the back wall
    k.pen({ kind: WOOD, color: [0.42, 0.31, 0.2], cast: FAR }).at(6.35, 0, 1.35, -0.13);
    for (const e of [-1, 1]) k.box(e * 0.28, 4.6, 0, 0.09, 9.2, 0.12, 0.4);
    for (let i = 0; i < 20; i++) k.rod([-0.28, 0.35 + i * 0.45, 0], [0.28, 0.35 + i * 0.45, 0], 0.03, 6, 0.6);
    stand(6.35, 1.35, 0.7, 0.2);
    // crates and spare wheels on the floor by the left wall
    for (const [x, z, w, h, a] of [[-7.6, 3.4, 1.0, 0.8, 0.2], [-6.5, 2.6, 0.75, 0.6, -0.3], [-7.5, 3.3, 0.62, 0.5, 0.5]]) {
      const y = w === 0.62 ? 0.8 : 0;
      k.pen({ kind: WOOD, color: [0.4, 0.29, 0.18], cast: NONE }).at(x, y, z, 0, a);
      for (let i = 0; i < 4; i++) k.box(0, h * (0.125 + i * 0.25), 0, w, h * 0.22, w, 0.56 + i * 0.03);
      for (const e of [-1, 1]) for (const f of [-1, 1]) k.box((e * w) / 2, h / 2, (f * w) / 2, 0.08, h, 0.08, 0.3);
      if (!y) stand(x, z, w, w);
    }
    k.pen({ kind: METAL, part: 0 }).at(-5.35, 0.78, 1.0, -0.22, 0.25);
    gear(k, { r: 0.74, n: 30, w: 0.12, style: 'twin', arms: 5, color: COPPER });
    stand(-5.35, 1.1, 1.2, 0.25);
    k.pen({ kind: METAL, part: 0 }).at(3.4, 0.09, 2.2, -Math.PI / 2);
    gear(k, { r: 0.62, n: 26, w: 0.16, style: 'straight', arms: 5, color: BRASS });
    stand(3.4, 2.2, 1.1, 1.1);

    // the rail in front of us, and the cat
    const cx = 1.35 - 0.7 * narrow, ry = 3.42, rz = 12;
    k.pen({ kind: WOOD, color: [0.55, 0.42, 0.31], cast: NONE }).at(0, 0, 0);
    k.box(0, ry - 0.09, rz, HALF * 2, 0.18, 0.26, 0.6);
    k.box(0, ry - 1.0, rz, HALF * 2, 0.12, 0.1, 0.63);
    for (let i = -5; i <= 5; i++) k.box(i * 1.7 + 0.5, ry - 1.5, rz, 0.13, 2.9, 0.13, 0.3);
    cat(k, part, [cx, ry, rz]);

    const nx = 54, nz = 44, x0 = -HALF, zl = 22;
    const dark = (x, z) => feet.reduce((q, [fx, fz, hw, hd, soft]) => q * (0.42 + 0.58 * clamp(Math.hypot(Math.max(Math.abs(x - fx) - hw, 0), Math.max(Math.abs(z - fz) - hd, 0)) / soft, 0, 1)), 1);
    k.pen({ kind: FLOOR, color: [0.56, 0.45, 0.35], cast: NONE, part: 0 }).at(0, 0, 0);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const W = (a, b) => [x0 + (a / nx) * HALF * 2, 0, (b / nz) ** 1.4 * zl];
      const q = [W(i, j), W(i + 1, j), W(i + 1, j + 1), W(i, j + 1)];
      k.quad(q, [0, 1, 0], q.map((p) => dark(p[0], p[2])));
    }
    k.pen({ kind: WOOD, color: [0.2, 0.15, 0.1] }).quad([[-HALF, TOP, 0], [HALF, TOP, 0], [HALF, TOP, zl], [-HALF, TOP, zl]], [0, -1, 0], 0.6);

    // ---- materials
    const partU = [], axisU = [];
    for (let i = 0; i < PARTS; i++) {
      const p = parts[i] ?? parts[0];
      partU.push(new THREE.Vector4(...p.pivot, 0));
      axisU.push(new THREE.Vector3(...p.axis));
    }
    const mask = new THREE.WebGLRenderTarget(512, 512, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uPart: { value: partU },
      uAxis: { value: axisU },
      uMask: { value: mask.texture },
      uSlant: { value: new THREE.Vector2(...P.sun) },
      uBeam: { value: new THREE.Vector3(...P.beam) },
      uDial: { value: new THREE.Vector3(...P.dial) },
      uHaze: { value: new THREE.Vector3(...P.haze) },
      uAmb: { value: new THREE.Vector3(...P.amb) },
      uFill: { value: new THREE.Vector3(...P.fill) },
      uLampPos: { value: new THREE.Vector3(...lampPos) },
      uLamp: { value: new THREE.Vector3() },
      uGlow: { value: new THREE.Vector3(...P.glow) },
      uFrost: { value: P.frost },
      uRain: { value: P.rain },
      uFlash: { value: 0 },
      uPatina: { value: P.patina },
      uAir: { value: P.air },
    };
    const defines = { PARTS };
    const geometry = k.geometry();
    const material = new THREE.ShaderMaterial({
      name: 'Clockwork',
      defines,
      uniforms,
      vertexShader: VERT + /* glsl */ `
        attribute vec4 color;
        varying vec3 vP; varying vec3 vL; varying vec3 vN; varying vec3 vT; varying vec4 vC;
        flat varying float vKind;
        invariant gl_Position;
        void main() {
          int i = int(aInfo.y + 0.5);
          vec3 l = position - uPart[i].xyz;
          vec3 p = uPart[i].xyz + spin(l, uAxis[i], uPart[i].w);
          vL = position;
          vP = p;
          vN = spin(normal, uAxis[i], uPart[i].w);
          // things that stand still were turned about an upright axis: bells, lamp, bolts
          vT = i == 0 ? cross(vec3(0.0, 1.0, 0.0), normal) * 0.4 : cross(uAxis[i], p - uPart[i].xyz);
          vC = color;
          vKind = aInfo.x;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + LIGHT_GLSL + FRAG,
    });
    const hall = new THREE.Mesh(geometry, material);
    hall.frustumCulled = false;
    scene.add(hall);
    // Depth first: the wheels overlap many times over, and this way only what shows is shaded.
    const depth = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        name: 'ClockworkDepth',
        defines,
        uniforms,
        vertexShader: VERT + /* glsl */ `
          invariant gl_Position;
          void main() {
            int i = int(aInfo.y + 0.5);
            vec3 l = position - uPart[i].xyz;
            vec3 p = uPart[i].xyz + spin(l, uAxis[i], uPart[i].w);
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
        colorWrite: false,
      }),
    );
    depth.frustumCulled = false;
    depth.renderOrder = -1;
    scene.add(depth);

    // The light map: everything that hangs in the light, flattened along the sunbeams onto the dial.
    const flat = new THREE.ShaderMaterial({
      name: 'ClockworkLight',
      defines,
      uniforms,
      vertexShader: VERT + /* glsl */ `
        uniform vec2 uSlant;
        flat varying vec4 vKeep;
        void main() {
          int i = int(aInfo.y + 0.5);
          vec3 p = uPart[i].xyz + spin(position - uPart[i].xyz, uAxis[i], uPart[i].w);
          vec2 q = (p.xy + uSlant * p.z - vec2(${DIAL[0].toFixed(1)}, ${DIAL[1].toFixed(1)})) / ${(R * 1.05).toFixed(4)};
          float c = aInfo.z;
          vKeep = 1.0 - vec4(equal(vec4(c), vec4(1.0, 2.0, 3.0, 4.0)));
          gl_Position = c < 0.5 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(q, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        flat varying vec4 vKeep;
        void main() { gl_FragColor = vKeep; }`,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.SrcAlphaFactor,
    });
    const shades = new THREE.Scene();
    const shadeMesh = new THREE.Mesh(geometry, flat);
    shadeMesh.frustumCulled = false;
    shades.add(shadeMesh);
    hall.dispose = () => {
      mask.dispose();
      flat.dispose();
    };

    // Dust, only seen where the light catches it.
    const DUST = 1500;
    const dp = new Float32Array(DUST * 4);
    for (let i = 0; i < DUST; i++) dp.set([rng.range(-7, 7), rng.range(0, 10), rng.range(0.6, 13.5), rng.next()], i * 4);
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DUST * 3), 3));
    dg.setAttribute('aDust', new THREE.BufferAttribute(dp, 4));
    const dustU = { ...uniforms, uScale: { value: 500 } };
    const dust = new THREE.Points(
      dg,
      new THREE.ShaderMaterial({
        name: 'ClockworkDust',
        uniforms: dustU,
        vertexShader: LIGHT_GLSL + /* glsl */ `
          attribute vec4 aDust;
          uniform float uScale;
          varying vec3 vLit;
          void main() {
            float s = aDust.w;
            vec3 p = aDust.xyz + vec3(sin(uTime * 0.11 + s * 40.0) * 0.6, 0.0, cos(uTime * 0.09 + s * 70.0) * 0.6);
            p.y = mod(p.y - uTime * (0.03 + 0.03 * s) + sin(uTime * 0.2 + s * 90.0) * 0.2, 10.0);
            float l = lit(through(p), p.z, 1.0);
            vec4 mv = viewMatrix * vec4(p, 1.0);
            float size = (0.009 + 0.014 * fract(s * 7.0)) * uScale / max(-mv.z, 0.5);
            float tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.5 + s) + s * 60.0), 3.0);
            vLit = uBeam * l * tw * 0.62 * min(size * size / 2.6, 1.0) * smoothstep(1.5, 4.0, -mv.z);
            gl_PointSize = max(size, 1.6);
            gl_Position = projectionMatrix * mv;
            if (l < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vLit;
          void main() {
            float a = 1.0 - smoothstep(0.15, 0.5, length(gl_PointCoord - 0.5));
            gl_FragColor = vec4(vLit * a, 1.0);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    dust.frustumCulled = false;
    dust.renderOrder = 2000;
    scene.add(dust);

    const clear = new THREE.Color();
    const lampCol = lin('#ff9a3c', P.lamp * 1.25);
    addUpdater((t, cam, high) => {
      parts.forEach((p, i) => {
        partU[i].w = p.angle(t) % TAU;
      });
      const flick = 1 + 0.06 * Math.sin(t * 7.3) * Math.sin(t * 2.9) + 0.04 * Math.sin(t * 13.1 + 2);
      uniforms.uLamp.value.set(...lampCol).multiplyScalar(flick);
      if (P.rain) {
        // far lightning now and then, soft through the milk of the glass
        const c = (t + 9) % 23;
        const f = c < 1.2 ? Math.exp(-c * 5) + 0.6 * Math.exp(-Math.abs(c - 0.35) * 16) : 0;
        uniforms.uFlash.value = f * 0.5;
        uniforms.uBeam.value.set(...P.beam).multiplyScalar(1 + f * 0.5);
      }
      dustU.uScale.value = high / (2 * Math.tan((cam.fov * Math.PI) / 360));
      const before = renderer.getRenderTarget();
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      renderer.setRenderTarget(mask);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear();
      renderer.render(shades, cam);
      renderer.setRenderTarget(before);
      renderer.setClearColor(clear, alpha);
    });

    const back = 16.9 + 6.2 * narrow;
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        pos.set(Math.sin(t * 0.031) * 1.25, 5.95 + Math.sin(t * 0.023 + 0.6) * 0.26, back + Math.sin(t * 0.019) * 0.55);
        target.set(Math.sin(t * 0.017 + 0.4) * 0.5, 4.35 + 0.35 * narrow + Math.sin(t * 0.021) * 0.12, 0);
      },
    };
  },
};

// A cat sitting on the rail with its back to us, watching the pendulum.
function cat(k, part, [x, y, z]) {
  const fur = [0.42, 0.36, 0.33];
  k.pen({ kind: FUR, color: fur, part: 0, cast: NONE }).at(x, y, z, -Math.PI / 2);
  // body: haunches narrowing to the neck
  k.turn([[0.001, 0], [0.17, 0.005], [0.205, 0.06], [0.2, 0.14], [0.16, 0.25], [0.118, 0.35], [0.09, 0.42], [0.07, 0.47], [0.001, 0.5]].map(([r, h]) => [r, h]), 24, { soft: true });
  k.at(x, y, z);
  k.ball(-0.14, 0.09, 0.04, 0.09, 0.1, 0.13, 12);
  k.ball(0.14, 0.09, 0.04, 0.09, 0.1, 0.13, 12);
  k.pen({ part: part([x, y + 0.46, z], [0, 1, 0], (t) => 0.32 * Math.cos((t / 2) * Math.PI - 0.5) * (0.5 + 0.5 * Math.sin(t * 0.13)) - 0.25) });
  k.ball(0, 0.53, -0.03, 0.112, 0.097, 0.115, 16);
  k.ball(0, 0.505, -0.12, 0.05, 0.04, 0.05, 10);
  for (const e of [-1, 1]) {
    const [a, b, c, d] = [[e * 0.022, 0.6, -0.02], [e * 0.108, 0.555, -0.02], [e * 0.088, 0.715, -0.035], [e * 0.066, 0.58, 0.028]];
    k.quad([a, d, c, c], [-e * 0.4, 0.2, 0.9]);
    k.quad([d, b, c, c], [e * 0.6, 0.2, 0.75]);
    k.quad([a, b, c, c], [0, 0.2, -1]);
  }
  // the tail lies along the rail, its tip flicking
  const pts = [], rad = [];
  for (let i = 0; i <= 14; i++) {
    const u = i / 14;
    pts.push([0.1 + 0.52 * u - 0.08 * u * u, 0.045 + 0.13 * Math.max(u - 0.55, 0) ** 1.4 * 4, 0.1 + 0.05 * Math.sin(u * 5)]);
    rad.push(0.046 - 0.016 * u);
  }
  k.pen({ part: 0 });
  k.path(pts.slice(0, 9), rad, 8);
  const tip = pts[8];
  k.pen({ part: part([x + tip[0], y + tip[1], z + tip[2]], [0, 0, 1], (t) => 0.3 * Math.max(Math.sin(t * 0.9) + 0.5 * Math.sin(t * 2.3), 0) * (0.5 + 0.5 * Math.sin(t * 0.21))) });
  k.path(pts.slice(8), rad.slice(8), 8);
  k.ball(...pts[14], 0.026, 0.026, 0.026, 8);
}
