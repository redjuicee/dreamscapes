import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// A wooden marble machine on a table by the window. One unit is about two centimetres.
//
// Every marble follows the same closed path, spaced evenly in time. The path is rolled out once at
// load: slope pulls, friction holds back, and the result is a table of place and spin by the clock,
// so nothing is simulated while it plays. The wheel, the see-saw, the bells and the chimes read the
// same clock and are always there when a marble needs them.

const R = 0.85; // of a marble
const WHEEL = { x: -21, y: 18, z: 0.6, r: 14.2, cups: 16 };
const HELIX = { x: 19, z: -1, r: 5.2, y0: 29.4, y1: 17.2, turns: 3.5 };
const SAW = { x: 14.2, z: 4.2, y: 15.45, half: 3.7 };
const BOWL = { x: 2.5, z: 3, y: 8.5, h: 5.6, rim: 7.2 };
const MOVING = 24;
const LOOSE = 4;
const COUNT = MOVING + LOOSE;
const STEPS = 4096;

const MOODS = {
  afternoon: {
    sun: ['#ffd298', 3.3], L: [-0.6, 0.62, -0.36], up: ['#f0dcc4', 0.42], down: ['#a87850', 0.26], fill: ['#ffe4c8', 0.5],
    wall: ['#e0a878', 0.3], out: ['#ffdc9c', '#8cac48', '#ffc860', 1.25], lamp: 0,
    wood: '#d8a468', table: ['#8a5028', '#d09058'], paint: ['#d8543c', '#e8a838', '#3c8c8c', '#f0e4cc'], glass: '#ffb648',
    post: { exposure: 0.95, bloom: [0.3, 0.55, 1.0], vignette: 0.36, grade: { contrast: 1.08, saturation: 1.08, lift: '#080403', gain: '#fffaf2' } },
  },
  morning: {
    sun: ['#fff0d8', 3.1], L: [-0.62, 0.66, -0.3], up: ['#dce8f4', 0.52], down: ['#b0a090', 0.3], fill: ['#eef4ff', 0.5],
    wall: ['#b8ccc4', 0.42], out: ['#e8f6ff', '#78b868', '#d8f0b0', 1.15], lamp: 0,
    wood: '#e2b984', table: ['#8c6038', '#c89c6c'], paint: ['#e86a5a', '#f0c048', '#4898b8', '#fbf4e4'], glass: '#6cd0c8',
    post: { exposure: 0.9, bloom: [0.24, 0.55, 1.05], vignette: 0.26, grade: { contrast: 1.08, saturation: 1.12, lift: '#030405', gain: '#fdfeff' } },
  },
  dusk: {
    sun: ['#ffbe7c', 2.9], L: [0.34, 0.86, 0.38], up: ['#6c6ca8', 0.3], down: ['#7c4c38', 0.24], fill: ['#8898e0', 0.34],
    wall: ['#54568c', 0.26], out: ['#5a70d0', '#24386c', '#ff9a5c', 0.8], lamp: 1,
    wood: '#d8a068', table: ['#6a3c24', '#b87848'], paint: ['#c84838', '#e0a040', '#3c7c98', '#ecdcc0'], glass: '#ff9048',
    post: { exposure: 1.05, bloom: [0.4, 0.62, 0.95], vignette: 0.44, grade: { contrast: 1.08, saturation: 1.1, lift: '#05050f', gain: '#fffaf4' } },
  },
  nursery: {
    sun: ['#ffe2c8', 2.3], L: [-0.55, 0.7, -0.28], up: ['#fce0ea', 0.36], down: ['#b08c88', 0.24], fill: ['#fff0f0', 0.36],
    wall: ['#e89c9c', 0.32], out: ['#ffeef4', '#f4a8c0', '#fff4d8', 1.15], lamp: 0,
    wood: '#e2b88c', table: ['#9c6448', '#d0a07c'], paint: ['#f08078', '#f8cc70', '#70b8c0', '#fffaf0'], glass: '#ff88a8',
    post: { exposure: 0.88, bloom: [0.18, 0.55, 1.15], vignette: 0.28, grade: { contrast: 1.08, saturation: 1.1, lift: '#050304', gain: '#fffdfc' } },
  },
};

// --- the path -------------------------------------------------------------------------------------------
const bowlY = (r) => BOWL.y + BOWL.h * Math.pow(clamp(r / BOWL.rim, 0, 1), 1.7);
const V3 = (p) => new THREE.Vector3(...p);

function rollOut() {
  const rails = []; // stretches of track to build: { pts, look }
  const P = []; // samples of the whole run
  const mark = {};
  const lay = (pts, look, drag = 1.5) => {
    if (look) rails.push({ pts, look });
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = P[P.length - 1];
      if (q && q.p.distanceTo(p) < 1e-3) continue;
      P.push({ p, drag });
    }
  };
  const curve = (pts, gap = 0.2) => {
    const c = new THREE.CatmullRomCurve3(pts.map(V3), false, 'centripetal');
    c.arcLengthDivisions = 400;
    return c.getSpacedPoints(Math.ceil(c.getLength() / gap));
  };
  // over the top, past the bells
  const top = WHEEL.y + WHEEL.r;
  lay(curve([[WHEEL.x, top, 0.6], [-15, top - 0.35, 0.5], [-7, top - 0.95, -0.6], [2, top - 1.7, -2.6], [10, top - 2.3, -5], [15, top - 2.6, -6.1], [HELIX.x, HELIX.y0, HELIX.z - HELIX.r]]), 'wood');
  {
    const pts = [];
    const n = 560;
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI / 2 + (i / n) * HELIX.turns * Math.PI * 2;
      pts.push(new THREE.Vector3(HELIX.x + Math.cos(a) * HELIX.r, lerp(HELIX.y0, HELIX.y1, i / n), HELIX.z + Math.sin(a) * HELIX.r));
    }
    lay(pts, 'brass', 2.1);
  }
  lay(curve([[HELIX.x, HELIX.y1, SAW.z], [18.6, HELIX.y1 - 0.12, SAW.z], [SAW.x + SAW.half, HELIX.y1 - 0.4, SAW.z]]), 'brass');
  mark.sawIn = P.length;
  {
    const pts = []; // across the see-saw; its height is worked out later, from the tilt
    for (let i = 1; i <= 40; i++) {
      const x = lerp(SAW.half, -SAW.half, i / 40);
      pts.push(new THREE.Vector3(SAW.x + x, HELIX.y1 - 0.4 - (i / 40) * 1.5, SAW.z));
    }
    lay(pts, null, 2.2);
  }
  mark.sawOut = P.length;
  const a0 = 0.36;
  const r0 = 6.1;
  const onBowl = (a, r) => {
    const slope = (BOWL.h * 1.7 * Math.pow(r / BOWL.rim, 0.7)) / BOWL.rim;
    const l = Math.hypot(slope, 1);
    return new THREE.Vector3(BOWL.x + Math.cos(a) * (r - (slope / l) * R), bowlY(r) + R / l, BOWL.z + Math.sin(a) * (r - (slope / l) * R));
  };
  const lip = onBowl(a0, r0);
  lay(curve([[SAW.x - SAW.half, HELIX.y1 - 1.95, SAW.z], [9.5, lip.y + 0.7, SAW.z + 0.05], [8.3, lip.y + 0.25, SAW.z + 0.3], [lip.x + 0.1, lip.y + 0.04, lip.z - 0.25], [lip.x, lip.y, lip.z]]), 'brass');
  {
    const pts = [];
    const turns = 3.55;
    for (let i = 0; i <= 700; i++) {
      const q = i / 700;
      const r = lerp(r0, 1.05, Math.pow(q, 1.35));
      pts.push(onBowl(a0 + turns * Math.PI * 2 * (0.62 * q + 0.38 * q * q * q), r));
    }
    lay(pts, null, 0.75);
    const e = pts[pts.length - 1];
    lay(curve([[e.x, e.y, e.z], [BOWL.x + 0.1, BOWL.y + 0.1, BOWL.z], [BOWL.x + 0.1, 7.75, BOWL.z], [BOWL.x + 0.5, 7.35, BOWL.z - 0.1]]), null, 3);
  }
  lay(curve([[BOWL.x + 0.5, 7.35, BOWL.z - 0.1], [6, 7.05, 1.7], [11, 6.65, 1], [15, 6.35, 1.2], [18, 6.1, 3.2], [18, 5.9, 5.6], [15.5, 5.7, 7.3], [12, 5.5, 7.6], [4, 5.05, 7.6], [-4, 4.65, 7.6], [-10, 4.3, 7.2], [-14.5, 4.05, 4.2], [-17.5, 3.9, 1.4], [WHEEL.x, WHEEL.y - WHEEL.r, WHEEL.z]]), 'wood', 1.25);

  // let one go
  const G = 330;
  let v = 6;
  let t = 0;
  P[0].t = 0;
  for (let i = 1; i < P.length; i++) {
    const d = P[i].p.distanceTo(P[i - 1].p);
    const sink = (P[i - 1].p.y - P[i].p.y) / d;
    const dt = d / v;
    v = clamp(v + (G * sink - P[i].drag * v) * dt, 4.2, 21);
    t += dt;
    P[i].t = t;
  }
  // the wheel lifts half a turn; it must bring exactly one cup for every marble
  const run = t;
  const lift = WHEEL.cups / 2;
  const T = run / (1 - lift / MOVING);
  const gap = T / MOVING;
  const omega = (Math.PI * 2) / WHEEL.cups / gap;

  const place = new Float32Array((STEPS + 1) * 3);
  const spin = new Float32Array((STEPS + 1) * 4);
  const p = new THREE.Vector3();
  const last = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const dq = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  const sawAt = [P[mark.sawIn - 1].t, P[mark.sawOut - 1].t];
  const tilt = (s) => sawTilt(s, sawAt[1] - sawAt[0], gap);
  let k = 1;
  let liftFrom = STEPS;
  for (let i = 0; i <= STEPS; i++) {
    const at = (i / STEPS) * T;
    if (at <= run) {
      while (k < P.length - 1 && P[k].t < at) k++;
      const [a, b] = [P[k - 1], P[k]];
      p.lerpVectors(a.p, b.p, clamp((at - a.t) / Math.max(b.t - a.t, 1e-6), 0, 1));
      if (at > sawAt[0] && at < sawAt[1]) {
        const x = p.x - SAW.x;
        const a1 = tilt(at - sawAt[0]);
        const u = clamp((at - sawAt[0]) / 0.08, 0, 1) * clamp((sawAt[1] - at) / 0.08, 0, 1);
        p.y = lerp(p.y, SAW.y + x * Math.tan(a1) + R / Math.cos(a1) + 0.12, u);
      }
      if (i) {
        axis.subVectors(p, last);
        const d = axis.length();
        axis.set(axis.z, 0, -axis.x);
        if (axis.lengthSq() > 1e-9) q.premultiply(dq.setFromAxisAngle(axis.normalize(), d / R));
      }
    } else {
      if (liftFrom === STEPS) liftFrom = i;
      const a = -Math.PI / 2 - (at - run) * omega;
      p.set(WHEEL.x + Math.cos(a) * WHEEL.r, WHEEL.y + Math.sin(a) * WHEEL.r, WHEEL.z);
      if (i > liftFrom) q.premultiply(dq.setFromAxisAngle(axis.set(0, 0, 1), -omega * (T / STEPS) * 2.2));
    }
    last.copy(p);
    p.toArray(place, i * 3);
    q.toArray(spin, i * 4);
  }
  // come back to where it started, by a slow extra turn while the wheel carries it
  const start = new THREE.Quaternion().fromArray(spin, 0);
  const end = new THREE.Quaternion().fromArray(spin, STEPS * 4);
  const fix = start.clone().multiply(end.invert());
  for (let i = liftFrom; i <= STEPS; i++) {
    dq.identity().slerp(fix, smoothstep(0, 1, (i - liftFrom) / (STEPS - liftFrom)));
    q.fromArray(spin, i * 4).premultiply(dq).toArray(spin, i * 4);
  }
  const when = (test) => P.find((s) => test(s.p)).t;
  return { rails, place, spin, T, gap, omega, run, sawAt, when };
}

// how the see-saw leans, by the time since a marble rolled on
function sawTilt(s, cross, gap) {
  const rest = 0.13;
  const low = 0.33;
  if (s < 0) s += gap;
  const tip = cross * 0.5;
  if (s < tip) return rest;
  if (s < cross) return lerp(rest, low, smoothstep(0, 1, (s - tip) / (cross - tip)));
  const q = s - cross;
  return rest + (low - rest) * Math.exp(-q * 4.2) * Math.cos(q * 13);
}

// --- a mesh collector ---------------------------------------------------------------------------------------
const K = { wood: 0, paint: 1, brass: 2, table: 3, chime: 4, rope: 5 };
function mesher() {
  const pos = [], nor = [], col = [], inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const api = {
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
      M = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    put(p, n, c, k, u, w) {
      v.set(...p).applyMatrix4(M);
      pos.push(v.x, v.y, v.z);
      v.set(...n).applyMatrix3(NM);
      const l = v.length() || 1;
      nor.push(v.x / l, v.y / l, v.z / l);
      col.push(c[0], c[1], c[2]);
      inf.push(k, u, w);
    },
    // grain runs along the named axis
    add(geo, color, k = 0, grain = 'y') {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position, n = g.attributes.normal;
      const seed = (pos.length % 977) * 0.13;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
        const [u, w] = grain === 'x' ? [x, y + z * 0.8] : grain === 'y' ? [y, x + z * 0.8] : [z, x + y * 0.8];
        api.put([x, y, z], [n.getX(i), n.getY(i), n.getZ(i)], color, k, u + seed * 3, w + seed);
      }
      g.dispose();
      geo.dispose();
      return api;
    },
    // a box with softened edges
    box(x, y, z, w, h, d, color, k = 0, b = 0.12) {
      const grain = w >= h && w >= d ? 'x' : h >= d ? 'y' : 'z';
      const s = new THREE.Shape();
      const [a, c] = [w / 2 - b, h / 2 - b];
      s.moveTo(-a, -c).lineTo(a, -c).lineTo(a, c).lineTo(-a, c);
      const g = b > 0 ? new THREE.ExtrudeGeometry(s, { depth: d - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2 }).translate(0, 0, -d / 2 + b) : new THREE.BoxGeometry(w, h, d);
      return api.add(g.translate(x, y, z), color, k, grain);
    },
    lathe: (profile, seg, color, k = 0, grain = 'y') => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k, grain),
    rod(a, b, r, color, k = 0, sides = 10) {
      const A = V3(a), B = V3(b);
      const D = B.clone().sub(A);
      const g = new THREE.CylinderGeometry(r, r, D.length(), sides, 1).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.clone().normalize()));
      const grain = Math.abs(D.x) > Math.abs(D.y) ? 'x' : Math.abs(D.y) > Math.abs(D.z) ? 'y' : 'z';
      return api.add(g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), color, k, grain);
    },
    // a bar swept along points, always upright
    sweep(pts, r, color, k, sides = 6, side = 0, drop = 0) {
      const ring = [];
      let run = 0;
      const F = new THREE.Vector3(), S = new THREE.Vector3(), U = new THREE.Vector3(), C = new THREE.Vector3();
      for (let i = 0; i < pts.length; i++) {
        F.subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]).normalize();
        S.set(-F.z, 0, F.x).normalize();
        U.crossVectors(S, F);
        C.copy(pts[i]).addScaledVector(S, side).addScaledVector(U, drop);
        if (i) run += pts[i].distanceTo(pts[i - 1]);
        const o = [];
        for (let j = 0; j <= sides; j++) {
          const a = (j / sides) * Math.PI * 2;
          const n = [S.x * Math.cos(a) + U.x * Math.sin(a), S.y * Math.cos(a) + U.y * Math.sin(a), S.z * Math.cos(a) + U.z * Math.sin(a)];
          o.push([[C.x + n[0] * r, C.y + n[1] * r, C.z + n[2] * r], n, run, j * 0.3]);
        }
        ring.push(o);
      }
      for (let i = 0; i < ring.length - 1; i++) {
        for (let j = 0; j < sides; j++) {
          for (const e of [ring[i][j], ring[i][j + 1], ring[i + 1][j + 1], ring[i][j], ring[i + 1][j + 1], ring[i + 1][j]]) api.put(e[0], e[1], color, k, e[2], e[3] + side);
        }
      }
      return api;
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 3));
      return g;
    },
  };
  return api;
}

function ringShape(r1, r0, teeth = 0, depth = 0) {
  const s = new THREE.Shape();
  if (!teeth) s.absarc(0, 0, r1, 0, Math.PI * 2, false);
  else {
    for (let i = 0; i < teeth; i++) {
      for (const [q, k] of [[0, 0], [0.2, 1], [0.42, 1], [0.62, 0]]) {
        const a = ((i + q) / teeth) * Math.PI * 2;
        const rr = r1 - depth + k * depth;
        if (!i && !q) s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
    }
  }
  const h = new THREE.Path();
  h.absarc(0, 0, r0, 0, Math.PI * 2, true);
  s.holes.push(h);
  return s;
}
const slab = (shape, thick, bevel = 0.12, seg = 48) => new THREE.ExtrudeGeometry(shape, { depth: thick - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: seg }).translate(0, 0, -thick / 2 + bevel);

// --- the room, always out of focus ---------------------------------------------------------------------------
const ROOM = /* glsl */ `
  uniform float uTime;
  uniform vec3 uL;
  uniform vec3 uSun;
  uniform vec3 uWall;
  uniform vec3 uOut[3];
  uniform float uOutK;
  uniform float uLamp;
  uniform vec3 uPaint[4];
  float bar(float a, float b, float s, float x) { return smoothstep(a - s, a + s, x) * (1.0 - smoothstep(b - s, b + s, x)); }
  vec3 garden(vec2 q, float s) {
    vec3 c = mix(uOut[1] * 0.42, uOut[0], smoothstep(16.0, 52.0, q.y + 6.0 * dsNoise(q * 0.12)));
    c = mix(c, uOut[1] * (0.5 + 0.7 * dsNoise(q * 0.2 + 3.0)), (1.0 - smoothstep(20.0, 44.0, q.y + 14.0 * dsNoise(q * 0.09 + 9.0))) * 0.85);
    for (int k = 0; k < 2; k++) {
      vec2 g = q * (k == 0 ? 0.2 : 0.31) + float(k) * 7.3 + vec2(sin(uTime * 0.11 + q.y * 0.08) * 0.12, 0.0);
      vec2 id = floor(g);
      float h = dsHash12(id + 5.0);
      vec2 o = g - id - 0.5 - 0.22 * vec2(sin(h * 60.0), cos(h * 37.0));
      float r = 0.2 + 0.14 * dsHash12(id + 11.0);
      float d = length(o);
      c += mix(uOut[2], uOut[0], h) * step(h, 0.55) * (1.0 - smoothstep(r - 0.05 - s * 0.04, r + 0.02 + s * 0.04, d)) * (0.6 + 0.4 * smoothstep(0.0, r, d)) * (0.28 + 0.12 * sin(uTime * (0.6 + h) + h * 40.0));
    }
    return c * uOutK;
  }
  // the wall behind, by place on it; s is how blurred
  vec3 wallAt(vec2 q, float s) {
    vec3 c = uWall * (0.62 + 0.5 * exp(-abs(q.x + 27.0) * 0.02)) * (0.82 + 0.3 * smoothstep(-10.0, 60.0, q.y));
    // light from the window rakes across the plaster
    c *= 0.9 + 0.2 * dsNoise(q * 0.09);
    // shelves with jars, books and boxes nobody can quite make out
    float sx = bar(4.0, 74.0, s, q.x);
    for (int k = 0; k < 2; k++) {
      float y0 = k == 0 ? 17.0 : 37.0;
      float cell = floor((q.x + float(k) * 2.1) / 5.4);
      float h = dsHash12(vec2(cell, float(k) + 2.0));
      float h2 = dsHash12(vec2(cell, float(k) + 7.0));
      float x = q.x + float(k) * 2.1 - (cell + 0.5) * 5.4;
      float w = 1.5 + 1.0 * h2;
      float tall = 5.0 + 9.0 * h;
      vec3 col = h < 0.25 ? uPaint[0] : (h < 0.5 ? uPaint[1] : (h < 0.75 ? uPaint[2] : uPaint[3]));
      col = mix(col, uWall * 1.6, 0.35) * (0.34 + 0.3 * h2) * (1.0 + 0.45 * (1.0 - smoothstep(0.0, w, abs(x + w * 0.5))));
      float on = bar(-w, w, s, x) * bar(y0, y0 + tall, s, q.y) * step(h2, 0.86);
      c = mix(c, col * (0.55 + 0.55 * length(uWall)), on * sx);
      c = mix(c, uWall * vec3(0.5, 0.4, 0.3), bar(y0 - 1.6, y0, s, q.y) * sx);
      c *= 1.0 - 0.3 * bar(y0 - 6.0, y0 - 1.6, s + 1.5, q.y) * sx;
    }
    // the window
    vec2 w = q - vec2(-27.0, 36.0);
    float frame = bar(-22.0, 22.0, s, w.x) * bar(-23.0, 27.0, s, w.y);
    float pane = bar(-20.0, 20.0, s, w.x) * bar(-21.0, 25.0, s, w.y);
    float mull = max(bar(-0.7, 0.7, s, w.x), max(bar(-6.6, -5.4, s, w.y), bar(9.4, 10.6, s, w.y)));
    c = mix(c, vec3(0.75, 0.72, 0.68) * (0.35 + 0.65 * uOutK * 0.3), frame);
    c = mix(c, garden(q, s), pane * (1.0 - mull * 0.92));
    // a sill with a pot plant's shape on it
    c = mix(c, vec3(0.62, 0.58, 0.52) * (0.3 + 0.3 * uOutK), bar(-24.5, 24.5, s, w.x) * bar(-25.5, -23.0, s, w.y));
    if (uLamp > 0.5) {
      vec2 l = q - vec2(33.0, 57.0);
      c += vec3(1.0, 0.62, 0.3) * (1.7 * (1.0 - smoothstep(3.0, 5.0 + s, length(l))) + 0.6 * exp(-length(l) * 0.055));
    }
    return c;
  }
  vec3 roomAt(vec3 P, vec3 rd, float s) {
    vec3 side = uWall * mix(vec3(0.5, 0.42, 0.36), vec3(1.15), smoothstep(-0.4, 0.9, rd.y));
    if (rd.z > -0.12) {
      // behind the eye: another, larger brightness, so that round things have two lights in them
      float w = bar(-0.25, 0.35, 0.06 + s * 0.02, rd.x + 0.35) * bar(0.12, 0.62, 0.05 + s * 0.02, rd.y);
      return side + uOut[0] * w * uOutK * 0.4 * smoothstep(0.2, 0.5, rd.z);
    }
    float t = (58.0 + P.z) / -rd.z;
    vec2 q = P.xy + rd.xy * t;
    vec3 c = wallAt(clamp(q, vec2(-140.0, -30.0), vec2(140.0, 120.0)), s);
    return mix(side, c, smoothstep(0.12, 0.3, -rd.z));
  }`;

const LIT = /* glsl */ `
  uniform vec3 uUp;
  uniform vec3 uDown;
  uniform vec3 uFill;
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform vec4 uMarble[${COUNT}];
  uniform vec3 uTint[${COUNT}];
  float shadowAt(vec3 P, vec3 N) {
    vec4 q4 = uShadowMatrix * vec4(P + N * 0.14, 1.0);
    vec3 q = q4.xyz * 0.5 + 0.5;
    if (q.x < 0.005 || q.x > 0.995 || q.y < 0.005 || q.y > 0.995) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 6; i++) {
      float a = turn + float(i) * 2.4;
      lit += step(q.z - 0.0012, textureLod(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * 0.0016, 0.0).r);
    }
    return lit / 6.0;
  }
  // the pattern of the panes, thrown into the room
  float panes(vec3 P) {
    if (uLamp > 0.5) {
      vec2 l = P.xz - uL.xz * (P.y / uL.y) - vec2(-4.0, 6.0);
      return 0.12 + 0.88 * (1.0 - smoothstep(26.0, 58.0, length(l * vec2(0.8, 1.15))));
    }
    vec2 g = P.xz - uL.xz * (P.y / uL.y);
    vec2 w = vec2(g.x - g.y * 0.42, g.y);
    float s = 0.7;
    float p = bar(-64.0, 41.0, s, w.x) * bar(-26.0, 24.5, s, w.y);
    float m = max(max(bar(-34.0, -31.4, s, w.x), bar(-1.5, 1.1, s, w.x)), bar(9.8, 11.6, s, w.y));
    return p * (1.0 - 0.82 * m);
  }
  // glass balls in the light: a soft shadow with a bright coloured heart
  vec3 marbleLight(vec3 P, vec3 N) {
    vec3 dim = vec3(1.0);
    vec3 glow = vec3(0.0);
    for (int i = 0; i < ${COUNT}; i++) {
      vec3 d = uMarble[i].xyz - P;
      float h = dot(d, uL);
      if (h < 0.05 || h > 26.0) continue;
      float r2 = dot(d, d) - h * h;
      if (r2 > 3.4) continue;
      float r = sqrt(max(r2, 0.0));
      float soft = 0.06 + h * 0.035;
      float sh = (1.0 - smoothstep(${R.toFixed(2)} - soft, ${R.toFixed(2)} + soft, r)) / (1.0 + h * 0.05);
      dim *= 1.0 - 0.88 * sh;
      // the rays cross a little way behind the ball, then spread again
      float f = 0.12 + 0.34 * abs(h - 1.7) / (1.0 + 0.12 * h);
      float core = exp(-r2 / max(f * f, 1e-3)) * min(0.34 / (f * f + 0.05), 4.5);
      float ring = exp(-pow(abs(r - f * 1.7) / (0.1 + f * 0.25), 2.0)) * 0.35;
      glow += uTint[i] * 2.0 * (core + ring) / (1.0 + h * 0.05);
    }
    return dim + glow;
  }`;

const STUFF_VS = /* glsl */ `
  attribute vec3 color;
  attribute vec3 aInfo;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormal = mat3(modelMatrix) * normal;
    vColor = color;
    vInfo = aInfo;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
const STUFF_FS = /* glsl */ `
  uniform vec3 uTableA;
  uniform vec3 uTableB;
  uniform float uHit;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  void main() {
    float kind = floor(vInfo.x + 0.5);
    vec3 P = vWorld;
    vec3 V = normalize(cameraPosition - P);
    vec3 N = vNormal / max(length(vNormal), 1e-4);
    if (dot(N, V) < 0.0) N = -N;
    vec3 c = vColor;
    float gloss = 0.16;
    float rough = 2.4;
    bool metal = kind == ${K.brass}.0;
    if (kind == ${K.wood}.0) {
      vec2 g = vInfo.yz;
      float wob = dsNoise(vec2(g.x * 0.12, g.y * 0.5)) * 2.6;
      float ring = 0.5 + 0.5 * sin((g.y + wob) * 5.0);
      float fine = dsNoise(vec2(g.x * 0.9, g.y * 11.0)) * 0.6 + dsNoise(vec2(g.x * 2.6, g.y * 31.0)) * 0.4;
      // beech has little dashes in it
      float dash = smoothstep(0.78, 0.9, dsNoise(vec2(g.x * 1.6, g.y * 9.0 + 40.0)));
      c *= vec3(0.8, 0.74, 0.66) + vec3(0.3, 0.36, 0.42) * clamp(0.35 * ring + 0.75 * fine, 0.0, 1.0);
      c *= 1.0 - 0.2 * dash;
    } else if (kind == ${K.table}.0) {
      float w = 7.6;
      float id = floor((P.z + 300.0) / w);
      float z = fract((P.z + 300.0) / w) * w;
      float h = dsHash12(vec2(id, 3.0));
      vec2 g = vec2(P.x + h * 90.0, z + h * 40.0);
      float wob = dsNoise(vec2(g.x * 0.045, g.y * 0.32)) * 5.0;
      float ring = 0.5 + 0.5 * sin((g.y + wob) * 2.7 + dsNoise(g * vec2(0.1, 1.0)) * 3.0);
      float fine = dsNoise(vec2(g.x * 0.5, g.y * 9.0)) * 0.55 + dsNoise(vec2(g.x * 1.4, g.y * 27.0)) * 0.45;
      c = mix(uTableA, uTableB, clamp(0.1 + 0.5 * ring + 0.7 * (fine - 0.3), 0.0, 1.0)) * (0.82 + 0.3 * h);
      float gapD = min(z, w - z);
      c *= 0.35 + 0.65 * smoothstep(0.02, 0.14, gapD);
      gloss = 0.3;
      rough = 1.6 + 2.0 * fine;
    } else if (kind == ${K.paint}.0) {
      float wear = dsNoise(vInfo.yz * 2.3) * 0.6 + dsNoise(vInfo.yz * 7.0) * 0.4;
      c *= 0.88 + 0.2 * wear;
      gloss = 0.3;
      rough = 1.4;
    } else if (kind == ${K.chime}.0) {
      c *= 0.8 + 0.4 * dsNoise(vec2(vInfo.y * 0.6, vInfo.z * 24.0));
      gloss = 0.6;
      rough = 1.0;
    }
    float nl = max(dot(N, uL), 0.0);
    float sh = nl > 0.0 ? shadowAt(P, N) * panes(P) : 0.0;
    vec3 sun = uSun * sh * marbleLight(P, N);
    // close to the table and the base there is less room to see
    float ao = kind == ${K.table}.0 ? 1.0 : 0.62 + 0.38 * smoothstep(0.0, 7.0, P.y);
    if (kind == ${K.table}.0) {
      vec2 b = max(abs(P.xz - vec2(-4.0, 1.5)) - vec2(33.0, 9.6), 0.0);
      ao = 0.4 + 0.6 * smoothstep(0.0, 6.0, length(b));
    }
    vec3 amb = (mix(uDown, uUp, N.y * 0.5 + 0.5) + uFill * max(dot(N, normalize(vec3(0.35, 0.3, 0.9))), 0.0) * 0.8) * ao;
    vec3 Rv = reflect(-V, N);
    float fres = pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
    vec3 col;
    vec3 H = normalize(uL + V);
    if (metal) {
      vec3 e = roomAt(P, Rv, 3.0);
      col = c * (e * 1.5 + amb * 0.5 + sun * (nl * 0.25 + 2.2 * pow(max(dot(N, H), 0.0), 60.0)));
    } else {
      vec3 e = roomAt(P, Rv, rough * 1.6);
      col = c * (sun * nl + amb) + e * (0.04 + 0.96 * fres) * gloss * (0.55 + 0.45 * ao);
      col += sun * step(0.001, nl) * pow(max(dot(N, H), 0.0), 46.0) * gloss * 0.9;
      if (kind == ${K.chime}.0) col += c * uHit * 0.9;
    }
    gl_FragColor = vec4(max(col, 0.0), 1.0);
  }`;

export default {
  id: 'marble-run',
  title: 'Marble Run',
  subtitle: 'Twenty-four glass marbles, one patient wheel, and an afternoon to spare',
  swatch: ['#e0a860', '#3c8c8c'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera }) {
    const P = MOODS[rng.pick(['afternoon', 'morning', 'dusk', 'nursery'])];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k = 1]) => new THREE.Color(...lin(hex, k));
    const L = V3(P.L).normalize();
    atmo.set({ sunDir: L, sunColor: P.sun, fog: { density: 0 } });
    const path = rollOut();

    const spots = Array.from({ length: COUNT }, () => new THREE.Vector4());
    const glassy = ['#ff3c30', '#2c74ff', '#ffb410', '#1cb870', '#ff6cb0', '#18c0d8', '#ff7a18', '#8a50ff', '#b8e020', '#ffffff'];
    const order = Array.from({ length: COUNT }, (_, i) => glassy[(i * 3 + (i >> 3)) % glassy.length]);
    const u = {
      uTime: atmo.uniforms.uTime, uL: { value: L }, uSun: { value: colour(P.sun) }, uWall: { value: colour(P.wall) },
      uOut: { value: P.out.slice(0, 3).map((h) => colour([h])) }, uOutK: { value: P.out[3] }, uLamp: { value: P.lamp }, uPaint: { value: P.paint.map((h) => colour([h])) },
      uUp: { value: colour(P.up) }, uDown: { value: colour(P.down) }, uFill: { value: colour(P.fill) },
      uShadowMap: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() },
      uMarble: { value: spots }, uTint: { value: order.map((h) => colour([h])) },
      uTableA: { value: colour([P.table[0]]) }, uTableB: { value: colour([P.table[1]]) }, uHit: { value: 0 },
    };
    const stuff = new THREE.ShaderMaterial({ name: 'RunStuff', uniforms: u, vertexShader: STUFF_VS, fragmentShader: NOISE_GLSL + ROOM + LIT + STUFF_FS, side: THREE.DoubleSide });

    const wood = lin(P.wood);
    const pale = lin(P.wood).map((x) => Math.min(x * 1.12, 1));
    const darkWood = lin(P.wood).map((x, i) => x * [0.62, 0.5, 0.4][i]);
    const [red, yellow, teal, cream] = P.paint.map((h) => lin(h));
    const brass = [0.92, 0.66, 0.3];

    const casts = new THREE.Group(); // everything that throws a shadow
    scene.add(casts);
    const mesh = (m, parent = casts, mat = stuff) => {
      const o = new THREE.Mesh(m.geometry(), mat);
      o.frustumCulled = false;
      parent.add(o);
      return o;
    };

    // --- the still parts ----------------------------------------------------------------------------------
    const m = mesher();
    m.box(-5, 0.6, 1.5, 62, 1.2, 19, darkWood.map((x, i) => (x + wood[i]) / 2), K.wood, 0.25);
    for (const [x, z] of [[-34, -6], [-34, 9], [24.5, -6], [24.5, 9]]) m.lathe([[0, -0.2], [1.1, -0.2], [1.3, 0.1], [1.0, 0.5]], 14, darkWood, K.wood);
    // rails: two bars on ties
    for (const { pts, look } of path.rails) {
      const isWood = look === 'wood';
      const thin = pts.filter((_, i) => i % (coarse ? 5 : 3) === 0 || i === pts.length - 1);
      const r = isWood ? 0.24 : 0.15;
      const w = 0.62;
      const h = Math.sqrt((R + r) ** 2 - w * w);
      for (const s of [-1, 1]) m.at().sweep(thin, r, isWood ? pale : brass, isWood ? K.wood : K.brass, isWood ? 8 : 6, s * w, -h);
      const every = Math.round((isWood ? 2.6 : 2.2) / Math.max(pts[0].distanceTo(pts[1]), 0.05));
      for (let i = Math.floor(every / 2); i < pts.length - 2; i += every) {
        const F = new THREE.Vector3().subVectors(pts[i + 1], pts[i]).normalize();
        const p = pts[i];
        const [sx, sz] = [-F.z * 0.95, F.x * 0.95];
        const y = p.y - h - r * 0.9;
        m.rod([p.x - sx, y, p.z - sz], [p.x + sx, y, p.z + sz], isWood ? 0.16 : 0.09, isWood ? darkWood : brass, isWood ? K.wood : K.brass, 6);
      }
    }
    // posts under the lower rails
    const low = path.rails[path.rails.length - 1].pts;
    for (const x of [9.5, 1, -7]) {
      const p = low.filter((q) => q.z > 7).reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
      m.rod([p.x, 1, p.z], [p.x, p.y - 1.1, p.z], 0.3, darkWood, K.wood);
    }
    for (const [x, z] of [[10.5, 1], [18.2, 4.4], [-15.2, 3.6]]) {
      const p = low.reduce((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot(a.x - x, a.z - z) ? b : a));
      m.rod([p.x, 1, p.z], [p.x, p.y - 1.1, p.z], 0.3, darkWood, K.wood);
    }
    // the frame: uprights, a top beam, braces
    const zb = -4.6;
    for (const s of [-1, 1]) {
      m.at(WHEEL.x, 1, zb, 0, 0, s * 0.19);
      m.box(0, 9.2, 0, 1.4, 19.6, 1.3, wood);
    }
    m.at();
    m.box(WHEEL.x, 27.4, zb, 1.5, 21, 1.3, wood);
    m.box(-1, 37.2, zb, 44, 1.5, 1.5, wood);
    for (const [x, c] of [[-22.9, red], [20.9, red]]) m.at(x, 37.2, zb, 0, 0, Math.PI / 2).lathe([[0, -0.9], [0.9, -0.75], [1.15, 0], [0.9, 0.75], [0, 0.9]], 20, c, K.paint);
    m.at();
    // the axle and its painted cap
    m.rod([WHEEL.x, WHEEL.y, zb - 1.4], [WHEEL.x, WHEEL.y, 1.9], 0.55, brass, K.brass, 16);
    // hangers for the upper rail
    const upper = path.rails[0].pts;
    for (const x of [-13.5, -3.5, 6.5]) {
      const p = upper.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
      m.sweep([new THREE.Vector3(p.x, 36.6, zb), new THREE.Vector3(p.x, 33.2, (zb + p.z) / 2 - 1.6), new THREE.Vector3(p.x, p.y - 1.1, p.z - 1.2), new THREE.Vector3(p.x, p.y - 1.25, p.z + 0.9)], 0.13, brass, K.brass, 6);
    }
    // the post in the spiral, turned like a chess piece
    {
      const prof = [[2.6, 1.2], [2.6, 1.8], [1.9, 2.2], [1.2, 2.9], [0.95, 4.2], [1.35, 5], [0.95, 5.8], [0.85, 15], [1.25, 15.7], [0.85, 16.4], [0.8, 29], [1.2, 29.8], [0.8, 30.6], [0.8, 36.6]];
      m.at(HELIX.x, 0, HELIX.z).lathe(prof, 24, wood, K.wood);
      m.lathe([[1.42, 15.5], [1.5, 15.7], [1.42, 15.9]], 24, teal, K.paint);
      m.lathe([[1.0, 4.8], [1.5, 5], [1.0, 5.2]], 24, yellow, K.paint);
      m.box(0, 36.9, zb / 2 - HELIX.z / 2, 1.2, 1.1, 5.4, wood);
      m.at();
      const pts = path.rails[1].pts;
      for (let i = 20; i < pts.length; i += 62) {
        const p = pts[i];
        m.rod([HELIX.x, p.y - 1.5, HELIX.z], [p.x, p.y - 1.1, p.z], 0.17, darkWood, K.wood, 7);
      }
    }
    // the see-saw's stand
    for (const s of [-1, 1]) m.at(SAW.x, 0, SAW.z + s * 1.25).box(0, 8.3, 0, 0.7, 14.8, 0.45, wood);
    m.at().rod([SAW.x, SAW.y - 0.55, SAW.z - 1.7], [SAW.x, SAW.y - 0.55, SAW.z + 1.7], 0.2, brass, K.brass, 10);
    // the ring and legs that hold the funnel, and the neck below it
    m.at(BOWL.x, 0, BOWL.z);
    m.add(new THREE.TorusGeometry(BOWL.rim + 0.15, 0.42, 10, 56).rotateX(Math.PI / 2).translate(0, BOWL.y + BOWL.h + 0.05, 0), wood, K.wood, 'y');
    for (const a of [0.95, 2.5, 4.0, 5.4]) m.rod([Math.cos(a) * 8.0, 1, Math.sin(a) * 6.3], [Math.cos(a) * 7.4, BOWL.y + BOWL.h, Math.sin(a) * 7.4], 0.32, wood, K.wood, 9);
    m.lathe([[1.25, BOWL.y - 0.5], [1.55, BOWL.y - 0.3], [1.5, BOWL.y + 0.35], [1.2, BOWL.y + 0.5]], 22, brass, K.brass);
    // outer guide that keeps the marbles on the wheel
    {
      const guide = [];
      for (let i = 0; i <= 70; i++) {
        const a = -Math.PI / 2 - 0.02 - (i / 70) * (Math.PI - 0.14);
        guide.push(new THREE.Vector3(WHEEL.x + Math.cos(a) * (WHEEL.r + 1.02), WHEEL.y + Math.sin(a) * (WHEEL.r + 1.02), 0));
      }
      const ringAt = (z) => guide.map((p) => new THREE.Vector3(p.x, p.y, WHEEL.z + z));
      m.at();
      for (const z of [-0.45, 0.45]) {
        const g = ringAt(z);
        const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(g), 90, 0.13, 6);
        m.add(tube, brass, K.brass);
      }
      for (const i of [8, 24, 40, 56]) {
        const p = guide[i];
        const d = new THREE.Vector3(p.x - WHEEL.x, p.y - WHEEL.y, 0).normalize();
        m.sweep([new THREE.Vector3(p.x, p.y, 1.2), new THREE.Vector3(p.x + d.x * 0.7, p.y + d.y * 0.7, 0), new THREE.Vector3(p.x + d.x * 0.8, p.y + d.y * 0.8, zb)], 0.13, brass, K.brass, 6);
      }
      // two stays from the uprights
      m.box(WHEEL.x, 10, zb - 0.9, 28.6, 0.9, 0.7, wood);
      m.box(WHEEL.x, 27, zb - 0.9, 27, 0.9, 0.7, wood);
    }
    // bits and pieces on the table: blocks, a pencil, a curl of shaving
    for (const [x, z, s, ry, c, k] of [[33.5, -13, 4.4, 0.4, red, 1], [38.6, -11.5, 4.4, 0.05, yellow, 1], [36, -12.4, 4.2, 0.75, teal, 2], [-45, 6, 4.2, 0.5, cream, 1], [-47, -4, 4.4, 0.2, teal, 1]]) {
      m.at(x, k === 2 ? 4.4 + s / 2 : s / 2, z, 0, ry, 0).box(0, 0, 0, s, s, s, c, K.paint, 0.35);
    }
    m.at(-33, 0.42, 17.5, 0, 0.5, 0);
    m.add(new THREE.CylinderGeometry(0.42, 0.42, 13, 6).rotateZ(Math.PI / 2), yellow, K.paint, 'x');
    m.add(new THREE.ConeGeometry(0.42, 1.5, 6).rotateZ(-Math.PI / 2).translate(7.25, 0, 0), pale, K.wood, 'x');
    m.add(new THREE.ConeGeometry(0.14, 0.5, 6).rotateZ(-Math.PI / 2).translate(7.78, 0, 0), [0.03, 0.03, 0.04], K.paint, 'x');
    m.add(new THREE.CylinderGeometry(0.46, 0.46, 0.9, 12).rotateZ(Math.PI / 2).translate(-6.8, 0, 0), brass, K.brass);
    m.add(new THREE.CylinderGeometry(0.42, 0.42, 0.8, 12).rotateZ(Math.PI / 2).translate(-7.5, 0, 0), lin('#e88a90'), K.paint);
    for (let i = 0; i < 5; i++) { // shavings
      const pts = [];
      const r = 0.7 + 0.25 * (i % 3);
      for (let j = 0; j < 30; j++) pts.push(new THREE.Vector3(Math.cos(j * 0.42) * r * (1 - j * 0.012), r + Math.sin(j * 0.42) * r * (1 - j * 0.012), j * 0.05));
      m.at([-39, -24, 18, 29.5, -30][i], 0.02, [13, 20, 17.5, 12, 24][i], 0, i * 1.7, 0);
      for (let j = 0; j < 29; j++) {
        const [a, b] = [pts[j], pts[j + 1]];
        const n = [Math.cos(j * 0.42), Math.sin(j * 0.42), 0];
        for (const [p, z] of [[a, 0], [b, 0], [b, 1], [a, 0], [b, 1], [a, 1]]) m.put([p.x, p.y, p.z + z], n, pale, K.wood, j * 0.3, z);
      }
    }
    m.at();
    mesh(m);

    // --- the wheel ------------------------------------------------------------------------------------------
    const w = mesher();
    {
      const zr = -1.0;
      w.at(0, 0, zr).add(slab(ringShape(WHEEL.r + 0.3, WHEEL.r - 1.9), 0.8), wood, K.wood, 'x');
      w.at(0, 0, zr + 0.42).add(slab(ringShape(WHEEL.r - 0.55, WHEEL.r - 1.15), 0.14, 0.03), red, K.paint);
      w.at(0, 0, zr).add(slab(ringShape(5.0, 0.5), 1.1), wood, K.wood, 'x');
      w.at(0, 0, zr + 0.6).add(slab(ringShape(4.4, 3.5), 0.14, 0.03), teal, K.paint);
      w.at(0, 0, zr + 0.6).add(slab(ringShape(2.2, 0.4), 0.6, 0.1), yellow, K.paint);
      for (let i = 0; i < 8; i++) {
        w.at(0, 0, zr, 0, 0, (i / 8) * Math.PI * 2);
        // spokes, turned: thick in the middle
        const prof = [[0.42, 4.4], [0.3, 5.2], [0.5, 5.7], [0.3, 6.2], [0.55, 8.2], [0.3, 10.4], [0.48, 10.9], [0.3, 11.4], [0.42, 12.6]];
        w.lathe(prof, 12, i % 2 ? wood : cream, i % 2 ? K.wood : K.paint);
      }
      for (let i = 0; i < WHEEL.cups; i++) {
        // the paddle that pushes a marble along: a tray just behind it
        w.at(0, 0, 0, 0, 0, (i / WHEEL.cups) * Math.PI * 2);
        w.box(WHEEL.r - 0.1, -1.08, 0.4, 2.1, 0.32, 2.3, [red, yellow, teal, cream][i % 4], K.paint, 0.08);
        w.box(WHEEL.r - 1.1, -0.55, 0.4, 0.26, 1.2, 2.3, [red, yellow, teal, cream][i % 4], K.paint, 0.06);
      }
    }
    const wheel = mesh(w);
    wheel.position.set(WHEEL.x, WHEEL.y, WHEEL.z);

    // a train of cogs behind, turned by a crank
    const g1 = mesher();
    g1.add(slab(ringShape(6.4, 0.5, 26, 0.75), 0.9, 0.08, 24), darkWood, K.wood, 'x');
    g1.at(0, 0, 0.5).add(slab(ringShape(4.6, 4.0), 0.14, 0.03), yellow, K.paint);
    const cog1 = mesh(g1);
    cog1.position.set(WHEEL.x, WHEEL.y, zb - 1.9);
    const g2 = mesher();
    g2.add(slab(ringShape(3.35, 0.3, 13, 0.75), 0.9, 0.08, 20), wood, K.wood, 'x');
    g2.at(0, 0, 0.5).add(slab(ringShape(2.0, 1.5), 0.14, 0.03), red, K.paint);
    g2.at().rod([0, 0, -0.4], [0, 0, 2.2], 0.3, brass, K.brass);
    const cog2 = mesh(g2);
    cog2.position.set(WHEEL.x + 6.55, WHEEL.y + 6.25, zb - 1.9);

    // --- the see-saw --------------------------------------------------------------------------------------------
    const s1 = mesher();
    for (const s of [-1, 1]) s1.box(0, 0, s * 0.72, SAW.half * 2 + 0.4, 0.62, 0.22, teal, K.paint, 0.06);
    s1.box(0, -0.22, 0, SAW.half * 2 + 0.4, 0.2, 1.4, pale, K.wood, 0.04);
    s1.at(SAW.half - 0.4, -0.75, 0).add(new THREE.SphereGeometry(0.62, 16, 12), brass, K.brass);
    const saw = mesh(s1);
    saw.position.set(SAW.x, SAW.y, SAW.z);

    // --- bells over the upper rail --------------------------------------------------------------------------------
    const bells = [-10, 0, 10].map((x, i) => {
      const size = [1.25, 1.05, 0.88][i];
      const b = mesher();
      const p = upper.reduce((a, q) => (Math.abs(q.x - x) < Math.abs(a.x - x) ? q : a));
      const from = 36.5;
      const mouth = p.y + 1.35;
      const h = 1.9 * size;
      const y = mouth - from;
      b.lathe([[1.15 * size, y], [1.02 * size, y + 0.12 * h], [0.72 * size, y + 0.42 * h], [0.6 * size, y + 0.75 * h], [0.4 * size, y + 0.94 * h], [0, y + h]], 26, brass, K.brass);
      b.rod([0, y + h - 0.05, 0], [0, 0, 0], 0.07, darkWood, K.wood, 5);
      b.add(new THREE.SphereGeometry(0.2 * size, 10, 8).translate(0, y + 0.05, 0), brass, K.brass);
      const o = mesh(b);
      o.position.set(p.x, from, p.z);
      return { o, t: path.when((q) => q.x >= x), i };
    });

    // --- chimes under the front rail -------------------------------------------------------------------------------
    const hues = [red, lin('#f08a3c'), yellow, lin('#a8c048'), teal, lin('#5078c0'), lin('#a868b0'), cream];
    const chimes = [];
    for (let i = 0; i < 8; i++) {
      const x = 7.6 - i * 2.05;
      const p = low.filter((q) => q.z > 7).reduce((a, q) => (Math.abs(q.x - x) < Math.abs(a.x - x) ? q : a));
      const c = mesher();
      const h = p.y - 1.25 - 1.7;
      c.box(0, -h / 2, 0, 1.6, h, 0.34, hues[i], K.chime, 0.1);
      for (const s of [-1, 1]) c.at(s * 0.5, -0.32, 0.18, Math.PI / 2).lathe([[0, 0.12], [0.14, 0.08], [0.17, 0]], 10, brass, K.brass);
      const o = mesh(c, casts, stuff.clone());
      for (const key in u) o.material.uniforms[key] = key === 'uHit' ? { value: 0 } : u[key];
      o.position.set(x, p.y - 1.22, p.z + 0.1);
      const t1 = path.when((q) => q.z > 7 && q.x <= x && q.y < 5.6);
      chimes.push({ o, t: t1, y: p.y - 1.22 });
    }

    // --- the table ---------------------------------------------------------------------------------------------------
    const tb = mesher();
    tb.box(0, -1, 10, 220, 2, 76, [1, 1, 1], K.table, 0.3);
    const table = mesh(tb, scene);
    table.receiveShadow = false;

    // --- marbles --------------------------------------------------------------------------------------------------------
    const jar = { x: 31.5, z: 8, r: 5.4, h: 13 };
    const inJar = coarse ? 34 : 58;
    const total = COUNT + inJar;
    const balls = new THREE.InstancedMesh(new THREE.SphereGeometry(R, coarse ? 20 : 28, coarse ? 14 : 20), new THREE.ShaderMaterial({
      name: 'RunGlass',
      uniforms: u,
      vertexShader: /* glsl */ `
        attribute vec4 aTint;
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying vec4 vTint;
        varying mat3 vTurn;
        void main() {
          mat3 m = mat3(instanceMatrix);
          vec4 w = instanceMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          vNormal = m * normal;
          vTurn = m;
          vTint = aTint;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: NOISE_GLSL + ROOM + LIT + /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying vec4 vTint;
        varying mat3 vTurn;
        void main() {
          vec3 V = normalize(cameraPosition - vWorld);
          vec3 N = normalize(vNormal + vec3(0.0, 1e-5, 0.0));
          float nv = clamp(dot(N, V), 0.0, 1.0);
          vec3 I = refract(-V, N, 0.66);
          // through the ball: along the chord, past the twisted ribbon of colour
          float chord = 2.0 * max(-dot(I, N), 0.02);
          vec3 a = N;
          vec3 along = vec3(0.0);
          float cover = 0.0;
          vec3 tint = vTint.rgb;
          vec3 other = mix(vec3(1.0, 0.96, 0.88), tint.brg, vTint.w);
          for (int i = 0; i < 9; i++) {
            float t = (float(i) + 0.5) / 9.0 * chord;
            vec3 q = (a + I * t) * vTurn; // into the ball's own frame
            float ang = q.y * 1.5;
            vec2 r = mat2(cos(ang), sin(ang), -sin(ang), cos(ang)) * q.xz;
            float rad = length(q.xz);
            float vane = (1.0 - smoothstep(0.11, 0.2, abs(r.x))) + (1.0 - smoothstep(0.11, 0.2, abs(r.x * 0.5 + r.y * 0.866))) + (1.0 - smoothstep(0.11, 0.2, abs(r.x * 0.5 - r.y * 0.866)));
            vane = min(vane, 1.0) * (1.0 - smoothstep(0.52, 0.66, rad)) * (1.0 - smoothstep(0.6, 0.84, abs(q.y)));
            float threads = (1.0 - smoothstep(0.03, 0.07, abs(rad - 0.76))) * smoothstep(0.55, 0.8, sin(atan(r.y, r.x + (r.x < 0.0 ? -1e-4 : 1e-4)) * 3.0)) * 0.55;
            float d = clamp(vane + threads, 0.0, 1.0) * (1.0 - cover);
            vec3 c = mix(tint, other, threads > vane ? 1.0 : smoothstep(0.25, 0.6, rad) * 0.3);
            along += c * d * (0.7 + 0.5 * t);
            cover += d;
          }
          vec3 out1 = a + I * chord;
          vec3 T = refract(I, -normalize(out1 + vec3(1e-5)), 1.5);
          if (dot(T, T) < 0.01) T = I;
          vec3 seen = roomAt(vWorld, normalize(T), 1.2);
          // what lies below is the table
          if (T.y < 0.0 && T.z > -0.9) seen = mix(seen, uDown * 1.2, smoothstep(0.0, -0.4, T.y) * 0.7);
          float sh = panes(vWorld) * shadowAt(vWorld, uL);
          vec3 light = uUp * 1.3 + uFill * 0.4 + uSun * sh * 0.62;
          seen = min(seen, vec3(3.0));
          vec3 col = seen * (tint * 1.1 + 0.05) * (1.0 - cover * 0.94) + along * light;
          // light gathered on the side away from the sun
          float focus = pow(max(dot(normalize(out1 + vec3(1e-5)), -uL), 0.0), 9.0) + 0.5 * pow(max(dot(N, -uL), 0.0), 3.0);
          col += (tint * 0.95 + 0.05) * uSun * sh * focus * 0.7;
          float fres = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
          vec3 Rv = reflect(-V, N);
          col = mix(col, roomAt(vWorld, Rv, 0.6), fres * 0.85);
          col += uSun * (0.15 + 0.85 * sh) * pow(max(dot(Rv, uL), 0.0), 340.0) * 9.0;
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
    }), total);
    balls.frustumCulled = false;
    scene.add(balls);
    {
      const tint = new Float32Array(total * 4);
      for (let i = 0; i < total; i++) {
        const c = lin(i < COUNT ? order[i] : rng.pick(glassy));
        tint.set([...c, rng.next() < 0.4 ? 1 : 0], i * 4);
      }
      balls.geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
      const M = new THREE.Matrix4();
      const Q = new THREE.Quaternion();
      const one = new THREE.Vector3(1, 1, 1);
      const spinAny = () => Q.setFromEuler(new THREE.Euler(rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)));
      const rest = [[21, 15], [25.5, 17.2], [-23, 15.5], [7, 13.6]];
      rest.forEach(([x, z], i) => {
        spots[MOVING + i].set(x, R, z, 1);
        balls.setMatrixAt(MOVING + i, M.compose(new THREE.Vector3(x, R, z), spinAny(), one));
      });
      // the jar, filled in rings
      let n = 0;
      for (let layer = 0; n < inJar; layer++) {
        const y = 0.75 + R + layer * R * 1.62;
        const turn = layer * 0.9;
        for (const [ring, count] of [[jar.r - 0.55 - R, 14], [jar.r - 0.55 - R * 3, 8], [0.75, 2]]) {
          for (let i = 0; i < count && n < inJar; i++, n++) {
            const a = turn + ((i + rng.range(-0.12, 0.12)) / count) * 6.283;
            balls.setMatrixAt(COUNT + n, M.compose(new THREE.Vector3(jar.x + Math.cos(a) * ring, y + rng.range(-0.15, 0.2), jar.z + Math.sin(a) * ring), spinAny(), one));
          }
        }
      }
    }

    // --- clear glass: the funnel and the jar ------------------------------------------------------------------------------
    const clear = (geo, tint, k, name) => {
      const o = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        name,
        uniforms: { ...u, uGlassTint: { value: colour([tint]) }, uBody: { value: k } },
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          varying vec3 vNormal;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            vNormal = mat3(modelMatrix) * normal;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: NOISE_GLSL + ROOM + /* glsl */ `
          uniform vec3 uGlassTint;
          uniform float uBody;
          varying vec3 vWorld;
          varying vec3 vNormal;
          void main() {
            vec3 V = normalize(cameraPosition - vWorld);
            vec3 N = vNormal / max(length(vNormal), 1e-4);
            if (dot(N, V) < 0.0) N = -N;
            float nv = clamp(dot(N, V), 0.0, 1.0);
            float rim = pow(1.0 - nv, 3.0);
            vec3 Rv = reflect(-V, N);
            vec3 e = roomAt(vWorld, Rv, 1.0) * (0.05 + 0.75 * rim) + uSun * pow(max(dot(Rv, uL), 0.0), 220.0) * 5.0;
            float a = uBody + 0.45 * rim;
            vec3 body = uGlassTint * (uWall + uOut[0] * uOutK * 0.4) * (0.8 + 0.9 * rim);
            gl_FragColor = vec4(body * a + e, a);
          }`,
        transparent: true, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, depthWrite: false, side: THREE.DoubleSide,
      }));
      o.frustumCulled = false;
      o.renderOrder = 4;
      scene.add(o);
      return o;
    };
    const bowlProfile = [];
    for (let i = 0; i <= 22; i++) {
      const r = lerp(1.25, BOWL.rim, i / 22);
      bowlProfile.push(new THREE.Vector2(r, bowlY(r) - 0.04));
    }
    clear(new THREE.LatheGeometry(bowlProfile, 64).translate(BOWL.x, 0, BOWL.z), P.glass, 0.42, 'RunFunnel');
    const J = jar;
    clear(new THREE.LatheGeometry([[0, 0.1], [J.r - 0.5, 0.1], [J.r, 0.7], [J.r, J.h - 3], [J.r - 0.4, J.h - 1.8], [J.r - 1.3, J.h - 0.9], [J.r - 1.3, J.h], [J.r - 1.0, J.h + 0.2], [J.r - 1.0, J.h + 0.5], [J.r - 1.5, J.h + 0.5]].map(([a, b]) => new THREE.Vector2(a, b)), 48).translate(J.x, 0, J.z), '#d8f0ec', 0.07, 'RunJar');

    // --- the wall ------------------------------------------------------------------------------------------------------------
    const room = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.ShaderMaterial({
      name: 'RunRoom', uniforms: u,
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 400.0, 1.0); }',
      fragmentShader: NOISE_GLSL + ROOM + `varying vec3 vDir; void main() { gl_FragColor = vec4(max(roomAt(cameraPosition, normalize(vDir), 1.5), 0.0), 1.0); }`,
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }));
    room.frustumCulled = false;
    room.renderOrder = -999;
    scene.add(room);

    // --- sunbeams' dust ---------------------------------------------------------------------------------------------------------
    {
      const n = coarse ? 160 : 340;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-45, 40), rng.range(2, 42), rng.range(-24, 26)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      const res = { value: 720 };
      const dust = new THREE.Points(g, new THREE.ShaderMaterial({
        name: 'RunDust', uniforms: { ...u, uRes: res },
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform float uRes;
          varying float vA;
          void main() {
            vec3 p = position + 2.4 * vec3(sin(uTime * 0.1 + aSeed * 40.0), sin(uTime * 0.07 + aSeed * 90.0), cos(uTime * 0.08 + aSeed * 60.0));
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            vA = 0.4 + 0.6 * sin(uTime * (0.4 + aSeed) + aSeed * 80.0);
            gl_PointSize = clamp(uRes * (0.1 + 0.12 * aSeed) / max(-mv.z, 1.0), 1.0, 6.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uSun;
          varying float vA;
          void main() { gl_FragColor = vec4(uSun * 0.05 * max(vA, 0.0) * (1.0 - smoothstep(0.1, 1.0, length(gl_PointCoord * 2.0 - 1.0))), 1.0); }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      dust.frustumCulled = false;
      dust.renderOrder = 5;
      dust.onBeforeRender = (r) => { res.value = r.getDrawingBufferSize(new THREE.Vector2()).y; };
      scene.add(dust);
    }

    // --- shadows, redrawn as things turn --------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const sunCam = new THREE.OrthographicCamera(-44, 44, 34, -30, 1, 160);
    sunCam.position.set(-2, 14, 4).addScaledVector(L, 80);
    sunCam.lookAt(-2, 14, 4);
    sunCam.updateMatrixWorld();
    sunCam.updateProjectionMatrix();
    u.uShadowMatrix.value.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);
    u.uShadowMap.value = depth;
    const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const dark = new THREE.Scene();
    dark.overrideMaterial = flat;
    const keeper = new THREE.Object3D();
    keeper.dispose = () => { map.dispose(); depth.dispose(); flat.dispose(); };
    scene.add(keeper);

    const place = new THREE.Vector3();
    const spin = new THREE.Quaternion();
    const spin2 = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const M = new THREE.Matrix4();
    const mod = (a, b) => ((a % b) + b) % b;
    let last = -1;

    function update(t) {
      for (let i = 0; i < MOVING; i++) {
        const q = (mod(t + i * path.gap, path.T) / path.T) * STEPS;
        const k = Math.min(Math.floor(q), STEPS - 1);
        const f = q - k;
        place.fromArray(path.place, k * 3);
        for (const [a, key] of ['x', 'y', 'z'].entries()) place[key] += (path.place[k * 3 + 3 + a] - place[key]) * f;
        spin.fromArray(path.spin, k * 4).slerp(spin2.fromArray(path.spin, k * 4 + 4), f);
        balls.setMatrixAt(i, M.compose(place, spin, one));
        spots[i].set(place.x, place.y, place.z, 1);
      }
      balls.instanceMatrix.needsUpdate = true;
      // a paddle is just behind the marble that has been riding for (t - run) seconds
      const a = -Math.PI / 2 - (t - path.run) * path.omega;
      wheel.rotation.z = a;
      cog1.rotation.z = a;
      cog2.rotation.z = -a * 2 + 0.12;
      saw.rotation.z = sawTilt(mod(t - path.sawAt[0], path.gap), path.sawAt[1] - path.sawAt[0], path.gap);
      for (const b of bells) {
        const s = mod(t - b.t, path.gap);
        const e = Math.exp(-s * 1.5) * (1 - Math.exp(-s * 26));
        b.o.rotation.z = 0.2 * e * Math.sin(s * (8.5 + b.i * 1.2));
        b.o.rotation.x = 0.07 * e * Math.sin(s * 7.1);
      }
      for (const c of chimes) {
        const s = mod(t - c.t, path.gap);
        const e = Math.exp(-s * 4.5) * (1 - Math.exp(-s * 40));
        c.o.material.uniforms.uHit.value = e;
        c.o.position.y = c.y - 0.14 * e;
        c.o.rotation.x = 0.1 * Math.exp(-s * 3) * Math.sin(s * 22);
      }
      if (last === t) return;
      last = t;
      const before = renderer.getRenderTarget();
      dark.add(casts);
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(dark, sunCam);
      renderer.setRenderTarget(before);
      scene.add(casts);
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.05);
        const c = Math.cos(t * 0.037 + 0.5);
        pos.set(lerp(6 + 17 * s, -2 + 14 * s, tall), lerp(26 + 5 * c, 34 + 5 * c, tall), lerp(54 - 4 * Math.abs(s), 84, tall));
        look.set(lerp(-2.5 + 2.5 * s, -4 + 11 * s, tall), lerp(16.2, 17, tall), 0);
      },
    };
  },
};
