import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { builder } from '../builder.js';
import { buildTerrain } from '../terrain.js';
import { boulder, createStalks, foliageMaterial, frondPlant, plant } from '../flora.js';
import { limb, paint, withSway } from '../natureKit.js';
import { clamp, fbm2, lerp, lin, makeRng, mix3, smoothstep, sunDirection } from '../util.js';

// A slow stream through a summer wood at night. Thousands of fireflies blink over the water, some
// on their own and some in waves that run down the creek, and the still pools give every one of
// them back. The camera drifts a metre above the water, along the stream and back.
//
// Units are metres. The stream runs along z, wandering either side of x = 0.

const COARSE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  moonlit: {
    atmo: { zenith: '#0a1a40', horizon: '#2c406c', ground: '#04060a', skyCurve: 0.5, stars: 0.6, milkyWay: 0.25, horizonGlow: 0.05, glow: [0, 4, 0, 1] },
    moon: { color: ['#f2f0ff', 2.8], sizeDeg: 1.7, phase: 0, el: 17 },
    clouds: { cover: 0.18, lit: ['#8a9ac8', 0.5], shade: '#141c38', opacity: 0.55 },
    fog: { density: 0.006, falloff: 0.35, tint: ['#4a5a88', 0.5] },
    light: { sun: ['#a8beff', 1.0], sky: ['#3a4c86', 0.55], ground: ['#0a0c12', 0.4] },
    water: '#020610', fly: ['#c8ff4a', '#ffe060'], flies: 1900, flyGain: 1,
    exposure: 1.05, bloom: [0.95, 0.55, 0.55],
    grade: { contrast: 1.1, saturation: 1.05, lift: '#040a1c', gain: '#eef4ff' },
  },
  newmoon: {
    atmo: { zenith: '#071030', horizon: '#26385e', ground: '#020304', skyCurve: 0.45, stars: 0.9, milkyWay: 1.3, horizonGlow: 0.12, glow: [0, 4, 0, 1] },
    clouds: { cover: 0.0 },
    fog: { density: 0.007, falloff: 0.3, tint: ['#1e2c4c', 0.6] },
    light: { sun: ['#6a7aa8', 0.45], sky: ['#2c3e70', 0.85], ground: ['#060708', 0.3] },
    water: '#010306', sheen: ['#18284a', 0.5], fly: ['#b8ff3a', '#ffd84a'], flies: 2500, flyGain: 1.15,
    exposure: 1.35, bloom: [1.0, 0.6, 0.5],
    grade: { contrast: 1.1, saturation: 1.12, lift: '#03071a', gain: '#f4fff0' },
  },
  dusk: {
    atmo: { zenith: '#061a32', horizon: '#1f6a70', ground: '#03070a', skyCurve: 0.3, stars: 0.3, milkyWay: 0, horizonGlow: 0.5, glow: [0.3, 5, 0, 1], sun: ['#4ab0b0', 0.5], sunEl: -7 },
    clouds: { cover: 0.28, lit: ['#5aa0a8', 0.45], shade: '#0c1c30', opacity: 0.6 },
    fog: { density: 0.006, falloff: 0.3, tint: ['#2a6a72', 0.45] },
    light: { sun: ['#6ac8c8', 0.45], sky: ['#2a6070', 0.6], ground: ['#081010', 0.4] },
    water: '#020a0e', fly: ['#d0ff50', '#ffd050'], flies: 1600, flyGain: 0.95,
    exposure: 1.0, bloom: [0.9, 0.55, 0.6],
    grade: { contrast: 1.08, saturation: 1.1, lift: '#031018', gain: '#f2fff8' },
  },
  mist: {
    atmo: { zenith: '#0c1428', horizon: '#3a4864', ground: '#05070a', skyCurve: 0.55, stars: 0.35, milkyWay: 0, horizonGlow: 0.05, glow: [0, 4, 0, 1] },
    moon: { color: ['#fff2dc', 2.4], sizeDeg: 1.5, phase: 0.35, el: 13 },
    clouds: { cover: 0.25, lit: ['#8a90a8', 0.45], shade: '#1a2034', opacity: 0.6 },
    fog: { density: 0.022, falloff: 0.8, tint: ['#7a8aa8', 0.6], noise: [0.6, 0.12, 0.25, 0.08] },
    light: { sun: ['#c8d0ff', 0.7], sky: ['#3a4a7a', 0.55], ground: ['#0c0e14', 0.4] },
    water: '#030710', fly: ['#d8ff5a', '#ffe870'], flies: 1900, flyGain: 1.1,
    exposure: 1.02, bloom: [1.0, 0.65, 0.55],
    grade: { contrast: 1.04, saturation: 1.0, lift: '#0a1020', gain: '#f0f4ff' },
  },
};

// ---------------------------------------------------------------------------------------------
// Trees of the creek. A real trunk that leans a little over the water, a few big limbs that climb
// and then sag, side branches, and the leaves gathered in loose sprays at the branch ends, so the
// canopy is ragged with sky between the sprays instead of a few round balls. Light is baked by
// looking from each leaf through the other sprays towards the moon and the sky. One unit tall;
// `side` is the way it leans (+1 = +x).

const UP = new THREE.Vector3(0, 1, 0);

function through(p, d, balls, k) {
  let tau = 0;
  for (const b of balls) {
    const ox = p.x - b.c.x;
    const oy = p.y - b.c.y;
    const oz = p.z - b.c.z;
    const bb = ox * d.x + oy * d.y + oz * d.z;
    const cc = ox * ox + oy * oy + oz * oz - b.r * b.r;
    const disc = bb * bb - cc;
    if (disc <= 0) continue;
    const s = Math.sqrt(disc);
    const t1 = -bb + s;
    if (t1 <= 0) continue;
    tau += t1 - Math.max(0, -bb - s);
  }
  return Math.exp(-tau * k);
}

function creekTree({
  rng, light, bark, dark, leaf, tip, side = 1,
  fork = [0.34, 0.48], mains = [4, 6], reach = 0.46, rise = [0.3, 0.8], droop = 0.55,
  trunk = 0.026, sides = 7, cardsPer = 15, cardSize = 0.058, sprayR = [0.045, 0.075],
  density = 10, translucency = 0.55, rim = 0.5, twigs = true, segs = 4,
}) {
  const L = light.sunDir.clone().normalize();
  const wood = []; // [a, b, r0, r1, sides]
  const sprays = []; // { c, r, out }
  const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const lean = side * rng.range(0.05, 0.13);
  const forkY = rng.range(...fork);
  const ph = rng.range(0, 6);
  // the trunk: a gentle bend, a flared foot
  const trunkAt = (t) => v3(lean * t * t + 0.012 * Math.sin(t * 5 + ph), -0.05 + (forkY + 0.05) * t, 0.012 * Math.sin(t * 4 + ph * 1.7));
  const trunkR = (t) => trunk * (1.55 - 0.55 * smoothstep(0, 0.18, t)) * (1 - 0.3 * t);
  const N = segs + 2;
  for (let i = 0; i < N; i++) wood.push([trunkAt(i / N), trunkAt((i + 1) / N), trunkR(i / N), trunkR((i + 1) / N), sides]);
  for (let i = 0; i < (segs > 2 ? 4 : 0); i++) {
    const a = (i / 4) * Math.PI * 2 + rng.range(-0.5, 0.5);
    wood.push([v3(0, 0.05, 0), v3(Math.cos(a) * trunk * 2.6, -0.03, Math.sin(a) * trunk * 2.6), trunk * 0.75, trunk * 0.25, 4]);
  }
  const top = trunkAt(1);
  // a limb: climbs at `e` then sags; returns a point function
  const bend = (from, az, e, len, sag) => {
    const hd = v3(Math.cos(az), 0, Math.sin(az));
    return (t) => from.clone().addScaledVector(hd, Math.cos(e) * len * t).addScaledVector(UP, Math.sin(e) * len * t - sag * len * t * t);
  };
  const addSpray = (c, r, out) => sprays.push({ c, r, out });
  const branchOut = (pt, az, len, r0, levels) => {
    const K = segs;
    for (let k = 0; k < K; k++) wood.push([pt(k / K), pt((k + 1) / K), r0 * (1 - 0.8 * (k / K)), r0 * (1 - 0.8 * ((k + 1) / K)), Math.max(3, sides - 3)]);
    const endDir = pt(1).sub(pt(0.9)).normalize();
    addSpray(pt(1).addScaledVector(endDir, sprayR[1] * 0.4), rng.range(...sprayR) * 1.1, endDir);
    if (levels <= 0) return;
    const m = 2 + Math.floor(rng.next() * 2);
    for (let j = 0; j < m; j++) {
      const t = rng.range(0.35, 0.85);
      const s = pt(t);
      const az2 = az + (j % 2 ? 1 : -1) * rng.range(0.5, 1.2);
      const len2 = len * rng.range(0.32, 0.5);
      const p2 = bend(s, az2, rng.range(0.05, 0.6), len2, droop * rng.range(0.4, 0.9));
      const r2 = r0 * (1 - 0.8 * t) * 0.7;
      wood.push([p2(0), p2(0.5), r2, r2 * 0.55, 3], [p2(0.5), p2(1), r2 * 0.55, r2 * 0.2, 3]);
      const d2 = p2(1).sub(p2(0.8)).normalize();
      addSpray(p2(1).addScaledVector(d2, sprayR[1] * 0.3), rng.range(...sprayR), d2);
      if (twigs && rng.next() < 0.6) addSpray(p2(0.55).add(v3(0, -sprayR[0] * 0.4, 0)), rng.range(...sprayR) * 0.8, d2);
    }
  };
  const n = mains[0] + Math.floor(rng.next() * (mains[1] - mains[0] + 1));
  const turn = rng.range(0, 6.283);
  for (let i = 0; i < n; i++) {
    let az = turn + (i / n) * Math.PI * 2 + rng.range(-0.35, 0.35);
    // limbs on the water side reach further: the tree leans out over the stream
    const toward = Math.cos(az) * side;
    const len = reach * rng.range(0.75, 1.1) * (1 + 0.35 * Math.max(0, toward));
    const from = trunkAt(rng.range(0.72, 1));
    const pt = bend(from, az, rng.range(...rise), len, droop * rng.range(0.6, 1.1));
    branchOut(pt, az, len, trunkR(0.85) * rng.range(0.55, 0.7), 1);
  }
  // the leader carries on upwards and makes the crown's top
  const lead = (t) => top.clone().add(v3(lean * 0.6 * t + 0.03 * Math.sin(t * 3 + ph), (0.3 + 0.1 * rng.next()) * t, 0.03 * Math.cos(t * 3 + ph)));
  const leadR = trunkR(1) * 0.75;
  for (let k = 0; k < segs; k++) wood.push([lead(k / segs), lead((k + 1) / segs), leadR * (1 - 0.8 * (k / segs)), leadR * (1 - 0.8 * ((k + 1) / segs)), Math.max(3, sides - 2)]);
  addSpray(lead(1).add(v3(0, sprayR[1] * 0.5, 0)), sprayR[1] * 1.15, UP.clone());
  for (let j = 0; j < 3; j++) {
    const az = turn + j * 2.1 + rng.range(-0.4, 0.4);
    const t = rng.range(0.3, 0.8);
    const len = reach * rng.range(0.4, 0.6);
    branchOut(bend(lead(t), az, rng.range(0.4, 0.9), len, droop * 0.7), az, len, leadR * (1 - 0.8 * t) * 0.8, 0);
  }

  // leaves: cards on the outside of each spray, facing up and out, the lower ones hanging
  const out = { pos: [], nor: [], col: [], card: [] };
  const balls = sprays.map((s) => ({ c: s.c, r: s.r * 0.9 }));
  const tmp = new THREE.Vector3();
  for (const s of sprays) {
    const count = Math.max(4, Math.round(cardsPer * (s.r / 0.06) ** 2));
    for (let i = 0; i < count; i++) {
      const y = clamp(rng.range(-1, 1) + 0.3, -1, 1);
      const a = rng.range(0, Math.PI * 2);
      const q = Math.sqrt(1 - y * y);
      const dir = v3(Math.cos(a) * q, y, Math.sin(a) * q);
      const rr = s.r * Math.cbrt(rng.range(0.3, 1));
      const p = s.c.clone().add(v3(dir.x * rr * 1.15, dir.y * rr * 0.6, dir.z * rr * 1.15));
      if (dir.y < 0) p.y -= s.r * 0.35 * -dir.y * rng.next(); // ragged hanging edge
      p.addScaledVector(s.out, rr * 0.3);
      const nrm = dir.clone().multiplyScalar(0.6).addScaledVector(UP, 0.55).normalize();
      const size = cardSize * rng.range(0.75, 1.25);
      const jit = rng.range(0.85, 1.15);
      const edge = rng.next();
      // card corners
      const f = nrm.clone().add(v3(rng.range(-0.6, 0.6), rng.range(-0.6, 0.6), rng.range(-0.6, 0.6))).normalize();
      const t0 = Math.abs(f.y) > 0.95 ? v3(1, 0, 0) : UP;
      const ax = new THREE.Vector3().crossVectors(t0, f).normalize();
      const bx = new THREE.Vector3().crossVectors(f, ax);
      const th = rng.range(0, Math.PI * 2);
      const u = ax.clone().multiplyScalar(Math.cos(th)).addScaledVector(bx, Math.sin(th)).multiplyScalar(size / 2);
      const w = ax.clone().multiplyScalar(-Math.sin(th)).addScaledVector(bx, Math.cos(th)).multiplyScalar(size / 2);
      const seed = rng.next();
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ci, cj]) => {
        const cp = p.clone().addScaledVector(u, ci).addScaledVector(w, cj);
        const sun = through(cp, L, balls, density);
        const sky = through(cp, UP, balls, density * 0.5);
        const d = nrm.dot(L);
        const direct = (Math.max(0, d) * (1 - translucency) + (d * 0.5 + 0.5) * translucency) * (0.05 + 0.95 * sun);
        const amb = 0.2 + 0.8 * sky;
        const open = clamp(0.55 * sun + 0.45 * sky, 0, 1);
        let alb = mix3(dark, leaf, smoothstep(0.05, 0.7, open));
        // moonlight catching the outermost leaves
        const lit = smoothstep(0.55, 0.95, sun) * smoothstep(0.1, 0.6, d) * edge;
        alb = mix3(alb, tip, lit * rim);
        const hemi = nrm.y * 0.5 + 0.5;
        return { cp, uv: [ci * 0.5 + 0.5, cj * 0.5 + 0.5], col: [0, 1, 2].map((k) => jit * alb[k] * (light.sun[k] * direct * (1 + lit * rim) + (light.ground[k] + (light.sky[k] - light.ground[k]) * hemi) * amb)) };
      });
      for (const ci of [0, 1, 2, 0, 2, 3]) {
        const c = corners[ci];
        out.pos.push(c.cp.x, c.cp.y, c.cp.z);
        out.nor.push(nrm.x, nrm.y, nrm.z);
        out.col.push(...c.col);
        out.card.push(c.uv[0], c.uv[1], seed);
      }
    }
  }
  const leaves = new THREE.BufferGeometry();
  leaves.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  leaves.setAttribute('normal', new THREE.Float32BufferAttribute(out.nor, 3));
  leaves.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
  leaves.setAttribute('aCard', new THREE.Float32BufferAttribute(out.card, 3));

  const parts = wood.map(([a, b, r0, r1, sd]) => {
    const g0 = limb(a, b, r0, r1, sd);
    const g = g0.toNonIndexed();
    g0.dispose();
    g.deleteAttribute('uv');
    paint(g, (x, y, z, nx, ny, nz) => {
      tmp.set(x, y, z);
      const sun = through(tmp, L, balls, density * 0.6) * Math.max(0, nx * L.x + ny * L.y + nz * L.z);
      const sky = 0.35 + 0.65 * through(tmp, UP, balls, density * 0.35);
      const hemi = ny * 0.5 + 0.5;
      const moss = smoothstep(0.25, -0.05, y) * 0.5; // greener, darker foot
      return [0, 1, 2].map((k) => (bark[k] * (1 - moss) + dark[k] * moss) * (light.sun[k] * sun * 1.3 + (light.ground[k] + (light.sky[k] - light.ground[k]) * hemi) * sky));
    });
    g.setAttribute('aCard', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(-1), 3));
    return g;
  });
  parts.push(leaves);
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// Reeds and a few bulrushes in a clump at the water's edge: tapering blades and stems, one unit tall.
function reedClump({ rng, light, leaf, dark, head, blades = 16, rushes = 3 }) {
  const pos = [];
  const col = [];
  const nor = [];
  const shade = (c, t, n) => {
    const hemi = n.y * 0.5 + 0.5;
    const d = Math.max(0, n.dot(light.sunDir)) * 0.6 + 0.4;
    return [0, 1, 2].map((k) => c[k] * (0.35 + 0.65 * t) * (light.sun[k] * d + light.ground[k] + (light.sky[k] - light.ground[k]) * hemi));
  };
  const strip = (pts, w0, w1, color, fixed = null) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const d = b.clone().sub(a).normalize();
      const across = fixed ? fixed.clone() : new THREE.Vector3().crossVectors(d, UP).normalize();
      if (across.lengthSq() < 0.5) across.set(1, 0, 0);
      const nrm = new THREE.Vector3().crossVectors(across, d).normalize();
      const wa = lerp(w0, w1, i / (pts.length - 1));
      const wb = lerp(w0, w1, (i + 1) / (pts.length - 1));
      const q = [a.clone().addScaledVector(across, -wa), a.clone().addScaledVector(across, wa), b.clone().addScaledVector(across, wb), b.clone().addScaledVector(across, -wb)];
      const ca = shade(color, i / (pts.length - 1), nrm);
      const cb = shade(color, (i + 1) / (pts.length - 1), nrm);
      for (const k of [0, 1, 2, 0, 2, 3]) {
        pos.push(q[k].x, q[k].y, q[k].z);
        nor.push(nrm.x, nrm.y, nrm.z);
        col.push(...(k < 2 ? ca : cb));
      }
    }
  };
  for (let i = 0; i < blades; i++) {
    const a = rng.range(0, 6.283);
    const r0 = rng.range(0, 0.08);
    const h = rng.range(0.55, 1);
    const tilt = rng.range(0.1, 0.45);
    const base = new THREE.Vector3(Math.cos(a) * r0, 0, Math.sin(a) * r0);
    const pts = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      // stand up, then the tip arches over
      pts.push(base.clone().add(new THREE.Vector3(Math.cos(a) * (tilt * h * t + 0.35 * h * t ** 3 * tilt * 2), h * (t - 0.18 * t ** 3 * tilt * 2), Math.sin(a) * (tilt * h * t + 0.35 * h * t ** 3 * tilt * 2))));
    }
    strip(pts, 0.012, 0.0015, mix3(dark, leaf, rng.range(0.4, 1)));
  }
  for (let i = 0; i < rushes; i++) {
    const a = rng.range(0, 6.283);
    const h = rng.range(0.95, 1.25);
    const lx = Math.cos(a) * rng.range(0.02, 0.1);
    const lz = Math.sin(a) * rng.range(0.02, 0.1);
    const at = (t) => new THREE.Vector3(lx * t * t, h * t, lz * t * t);
    strip([at(0), at(0.4), at(0.72)], 0.005, 0.004, dark);
    // the brown head, a fat strip turned twice, and a thin spike above it
    for (const turn of [0, Math.PI / 2]) strip([at(0.72), at(0.8), at(0.88)], 0.016, 0.015, head, new THREE.Vector3(Math.cos(turn + a), 0, Math.sin(turn + a)));
    strip([at(0.88), at(1)], 0.003, 0.001, dark);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(-1), 3));
  return g;
}

// ---------------------------------------------------------------------------------------------
// Fireflies. Each one wanders round its own spot. Two kinds: loners that flash on their own beat,
// and a kind that flashes together in a wave that runs down the stream.

function fireflies(atmo, rng, list, P) {
  const n = list.length;
  const pos = new Float32Array(n * 3);
  const info = new Float32Array(n * 4);
  const tint = new Float32Array(n * 3);
  const a = new THREE.Color(...lin(P.fly[0]));
  const b = new THREE.Color(...lin(P.fly[1]));
  const c = new THREE.Color();
  list.forEach((f, i) => {
    pos.set(f, i * 3);
    info.set([rng.next(), rng.range(2.5, 7), rng.next() < 0.3 ? 1 : 0, rng.range(0.7, 1.3)], i * 4);
    c.copy(a).lerp(b, Math.pow(rng.next(), 1.5));
    tint.set([c.r, c.g, c.b], i * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
  const uniforms = { ...atmo.uniforms, uScale: { value: 700 }, uGain: { value: P.flyGain } };
  const make = (mirrored) => new THREE.ShaderMaterial({
    name: mirrored ? 'FirefliesInWater' : 'Fireflies',
    defines: mirrored ? { MIRRORED: 1 } : {},
    uniforms: mirrored ? { ...uniforms, uGain: { value: P.flyGain * 0.85 } } : uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      uniform float uGain;
      attribute vec4 aInfo;   // x phase, y period (s), z kind (1 = in the wave), w size
      attribute vec3 aTint;
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vCore;
      void main() {
        float s = aInfo.x * 40.0;
        float t = uTime;
        vec3 p = position;
        // slow looping wander and a lazy rise and fall
        p.x += sin(t * 0.21 + s) * 0.7 + sin(t * 0.53 + s * 1.7) * 0.25;
        p.z += cos(t * 0.17 + s * 1.3) * 0.7 + sin(t * 0.47 + s * 0.6) * 0.25;
        p.y += sin(t * 0.29 + s * 2.1) * 0.35 + sin(t * 0.83 + s) * 0.08;
        // the flash: a quick swell and a slower fade, then dark for the rest of the beat
        float since;
        float join = 1.0;
        if (aInfo.z > 0.5) {
          // the wave runs down the creek; each fly joins in only some of the waves
          float wave = 4.6;
          float tw = t - position.z * 0.11 + position.x * 0.02 + aInfo.x * 0.25;
          since = mod(tw, wave);
          join = step(0.45, fract(sin(floor(tw / wave) * 12.9898 + aInfo.x * 78.233) * 43758.5453));
        } else {
          since = mod(t + aInfo.x * aInfo.y, aInfo.y);
        }
        float flash = join * smoothstep(0.0, 0.1, since) * exp(-max(since - 0.1, 0.0) * 4.5);
        // a few just glow faintly as they drift between flashes
        float ember = 0.05 * step(0.94, fract(aInfo.x * 7.3));
        float on = max(flash, ember);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
#ifdef MIRRORED
        // the reflection lies on the water: give it the depth of the place where its ray meets the
        // surface, so the banks hide the reflections that would be under them
        vec3 w = (modelMatrix * vec4(p, 1.0)).xyz;
        float kw = cameraPosition.y / max(cameraPosition.y - w.y, 1e-3);
        vec4 onWater = projectionMatrix * viewMatrix * vec4(mix(cameraPosition, w, kw), 1.0);
        gl_Position.z = (onWater.z / onWater.w - 2e-4) * gl_Position.w;
#endif
        float px = 0.15 * aInfo.w * uScale / max(-mv.z, 0.3);
#ifdef MIRRORED
        px *= 1.3; // the faint stir of the water spreads each reflection a little
#endif
        float minPx = 2.2 * uScale / 700.0;
        float sz = clamp(px, minPx, 30.0 * uScale / 700.0);
        float k = clamp(px / sz, 0.0, 1.0);
        vColor = aTint * on * 7.0 * uGain * mix(0.35, 1.0, k);
        vCore = clamp(px / 6.0, 0.15, 1.0);
        gl_PointSize = sz;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vCore;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        float a = exp(-r * mix(4.0, 28.0, vCore)) * 1.4 + exp(-r * 4.0) * 0.16;
        a *= 1.0 - r;
        vec3 c = vColor * a;
        vec3 fogged = atmoFog(c, vViewPos);
        float keep = clamp(1.0 - length(fogged - c) / max(length(c) + 0.2, 0.2), 0.12, 1.0);
        gl_FragColor = vec4(c * keep, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, make(false));
  points.frustumCulled = false;
  points.renderOrder = 6;
  // their reflections, drawn sharp on the screen rather than through the soft mirror
  const below = new THREE.Points(g, make(true));
  below.scale.y = -1;
  below.frustumCulled = false;
  below.renderOrder = 7;
  return {
    object: points,
    below,
    update(t, camera, height) {
      uniforms.uScale.value = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The water: still, nearly black, a true mirror with the faintest stir. Now and then a ring
// spreads where something touched the surface.

const CreekShader = {
  name: 'Creek',
  uniforms: {
    color: { value: null },
    uSheen: { value: new THREE.Color(0, 0, 0) },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vec4 mv = viewMatrix * w;
      vViewPos = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader:
    NOISE_GLSL +
    ATMO_GLSL +
    /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform vec3 uSheen;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    float rings(vec2 p) {
      vec2 q = p * 0.22;
      vec2 id = floor(q);
      vec2 f = fract(q) - 0.5;
      float h = dsHash12(id);
      float t = fract(uTime * (0.05 + h * 0.06) + h * 9.0);
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) - 0.5;
      float d = length(f - o * 0.5);
      float live = step(0.55, h);
      return live * sin(clamp((d - t * 0.45) * 70.0, -3.14, 3.14)) * (1.0 - t) * smoothstep(0.45, 0.0, d);
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      // the stream creeps along: a slow drift of very fine ripples
      float n1 = dsNoise(p * vec2(0.6, 0.25) + vec2(0.0, uTime * 0.12)) - 0.5;
      float n2 = dsNoise(p * vec2(1.7, 0.9) + vec2(uTime * 0.05, uTime * 0.2)) - 0.5;
      vec2 rip = vec2(n1 + 0.5 * n2, n2) * 0.7 + rings(p) * 0.35;
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.006 * exp(-dist / 60.0);
      // a small soft tap pattern: the mirror is drawn at a third of the screen, and the moon and the
      // fireflies seen through leaves would otherwise break up into blocky speckles
      vec2 st = uv.xy / uv.w;
      vec2 px = 1.0 / vec2(textureSize(tDiffuse, 0));
      // four bilinear taps half a texel apart: a smooth 3x3 tent
      vec3 refl = (texture2D(tDiffuse, st + px * vec2(0.5, 0.5)).rgb + texture2D(tDiffuse, st + px * vec2(-0.5, 0.5)).rgb
        + texture2D(tDiffuse, st + px * vec2(0.5, -0.5)).rgb + texture2D(tDiffuse, st + px * vec2(-0.5, -0.5)).rgb) * 0.25;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.05 + 0.95 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.55, 0.95, fres) + color + uSheen * fres * (0.75 + 0.5 * (n1 + 0.5));
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// A grey heron standing in the shallows, about a metre tall, facing +z.
function heronGeometry() {
  const b = builder();
  const grey = lin('#4a5058');
  const dark = lin('#1c2026');
  b.at(0, 0.82, 0, 0, Math.PI / 2 - 0.35, 0);
  b.lathe(0, 0, 0, [[0, -0.36], [0.07, -0.3], [0.12, -0.12], [0.13, 0.06], [0.1, 0.2], [0.04, 0.3], [0, 0.32]], 8, grey);
  b.home();
  b.rod([[0, 0.92, 0.22], [0, 1.08, 0.24], [0, 1.2, 0.18], [0, 1.3, 0.22]], 0.035, grey, 0, 0, 5);
  b.rod([[0, 1.3, 0.2], [0, 1.33, 0.3]], 0.045, grey, 0, 0, 5);
  b.rod([[0, 1.33, 0.3], [0, 1.31, 0.46]], 0.014, lin('#8a7a40'), 0, 0, 4);
  b.rod([[0, 1.36, 0.22], [0, 1.37, 0.12]], 0.01, dark, 0, 0, 3);
  for (const s of [-1, 1]) b.rod([[s * 0.04, 0.74, 0.0], [s * 0.05, 0.4, 0.02], [s * 0.05, -0.1, 0.03]], 0.012, dark, 0, 0, 4);
  return b.geometry();
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'firefly-creek',
  title: 'Firefly Creek',
  subtitle: 'A summer stream at night, alight with fireflies',
  swatch: ['#0a2420', '#d8f060'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const mood = rng.pick(['moonlit', 'newmoon', 'dusk', 'mist']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
    const ox = rng.range(0, 100);

    // -------------------------------------------------------------- sky and light
    const look = rng.range(-12, 12);
    const moonDir = sunDirection(look + rng.sign() * rng.range(6, 16), P.moon?.el ?? 30);
    const sunDir = P.atmo.sunEl !== undefined ? sunDirection(look + rng.range(-20, 20), P.atmo.sunEl) : moonDir.clone();
    atmo.set({
      ...P.atmo,
      sunDir,
      sunColor: P.atmo.sun ?? ['#8aa0ff', 0.1],
      fog: { density: P.fog.density, falloff: P.fog.falloff, base: -0.2, tint: P.fog.tint, noise: P.fog.noise ?? [0, 0.01, 0, 0] },
      clouds: { cover: 0, ...P.clouds, scale: rng.range(1.1, 1.6), height: 0.2, wind: [0.002, 0.0008] },
    });
    if (P.moon) atmo.set({ sunDir, moon: { dir: moonDir, color: P.moon.color, sizeDeg: P.moon.sizeDeg, phase: P.moon.phase } });
    const lightDir = P.moon ? moonDir : sunDirection(look + 30, 35);
    const light = { sunDir: lightDir, sun: lin(...P.light.sun), sky: lin(...P.light.sky), ground: lin(...P.light.ground) };

    // -------------------------------------------------------------- the stream and its banks
    const ph = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)];
    const mid = (z) => 2.6 * Math.sin(z * 0.045 + ph[0]) + 1.2 * Math.sin(z * 0.11 + ph[1]);
    const half = (z) => 2.7 + 0.9 * Math.sin(z * 0.07 + ph[2]) + 0.8 * Math.max(0, Math.sin(z * 0.031 + ph[1]));
    const height = (x, z) => {
      const ragged = 0.5 * fbm2(noise, x / 4 + ox, z / 4, 3);
      const d = Math.abs(x - mid(z)) - half(z) - ragged;
      if (d < 0) return -0.12 - 0.55 * smoothstep(0, 2.4, -d) + 0.08 * fbm2(noise, x / 2, z / 2 + ox, 2);
      const bank = 0.65 * smoothstep(0, 1.8, d) + 0.035 * d;
      const floor = (0.9 * fbm2(noise, x / 18 + ox, z / 18, 4) + 0.15 * fbm2(noise, x / 3, z / 3 - ox, 2)) * smoothstep(1, 8, d);
      return -0.12 + bank + floor + 0.6 * smoothstep(10, 40, d);
    };
    const span = 230;
    const terrain = buildTerrain({
      atmo,
      size: span,
      segments: COARSE ? 150 : 170,
      center: [0, -10],
      height,
      albedo: (x, z, h) => {
        const n = fbm2(noise, x / 5 + ox, z / 5, 3) * 0.5 + 0.5;
        const mud = lin('#3a3022');
        const moss = lin('#3c5426');
        const litter = lin('#4a3c28');
        let c = mix3(litter, moss, smoothstep(0.35, 0.65, n));
        c = mix3(mud, c, smoothstep(-0.1, 0.25, h)); // wet earth and stones at the waterline
        return c;
      },
      sunDir: lightDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      shadowReach: 0.5,
      aoStrength: 0.05,
      aoRadius: 4,
    });
    scene.add(terrain.mesh);
    const groundAt = terrain.heightAt;
    const sideOf = (x, z) => Math.abs(x - mid(z)) - half(z);

    const unseen = []; // left out of the water's mirror: too small to matter there, and costly
    const far = []; // the far wood: in the mirror it would only show as a thin dark band
    // -------------------------------------------------------------- trees leaning over the water
    const swayMat = (amount, h, key) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.5, height: h, key });
    const leafLook = { light, bark: lin('#4a4034'), dark: lin('#0a170c'), leaf: lin('#2c4a1e'), tip: lin('#7c9c6c') };
    {
      // two kinds near the water, each made leaning both ways, and a lighter kind for the far wood
      const kinds = [
        { reach: 0.5, droop: 0.6, fork: [0.36, 0.46], mains: [4, 5] },
        { reach: 0.4, droop: 0.35, fork: [0.42, 0.52], mains: [5, 6], rise: [0.5, 0.95] },
      ];
      const near = [];
      for (const kind of kinds) for (const side of [-1, 1]) near.push({ geo: creekTree({ ...leafLook, ...kind, rng: small, side }), spots: [] });
      const farKinds = [1, -1].map((side) => ({
        geo: creekTree({ ...leafLook, rng: small, side, sides: 4, segs: 2, cardsPer: 7, cardSize: 0.085, sprayR: [0.05, 0.08], twigs: false, mains: [4, 5], rim: 0.3 }),
        spots: [],
      }));
      const taken = [];
      for (let tries = 0; tries < 20000 && taken.length < (COARSE ? 52 : 64); tries++) {
        const z = small.range(-110, 95);
        const s = small.sign();
        // most stand back from the water and leave a strip of sky over the stream; some lean right out
        const d = small.next() < 0.3 ? small.range(1.6, 4.5) : small.range(5.5, 18);
        const x = mid(z) + s * (half(z) + d);
        if (taken.some((o) => Math.hypot(o.x - x, o.z - z) < 6)) continue;
        const o = { x, z, k: small.range(10, 15.5) * (d < 5 ? 1.1 : 1), yaw: small.range(-0.3, 0.3), tz: s * small.range(0.02, 0.1) * smoothstep(9, 2, d), tx: small.range(-0.06, 0.06), w: small.range(0.95, 1.25) };
        taken.push(o);
        // a tree leans away from its bank, out over the water
        near[(small.next() < 0.5 ? 0 : 2) + (s > 0 ? 0 : 1)].spots.push(o);
      }
      for (let tries = 0; tries < 30000 && farKinds[0].spots.length + farKinds[1].spots.length < (COARSE ? 50 : 70); tries++) {
        const z = small.range(-120, 105);
        const s = small.sign();
        const d = small.range(14, 45);
        const x = mid(z) + s * (half(z) + d);
        farKinds[small.next() < 0.5 ? 0 : 1].spots.push({ x, z, k: small.range(12, 19), yaw: small.range(-0.4, 0.4), w: small.range(0.9, 1.2) });
      }
      // a dark wall of wood at the far end of the reach, where the stream bends out of sight
      for (let i = 0; i < 22; i++) {
        const z = small.range(-114, -100);
        farKinds[i % 2].spots.push({ x: mid(z) + small.range(-16, 16), z, k: small.range(13, 18), yaw: small.range(-0.4, 0.4) });
      }
      const leafMat = foliageMaterial(atmo, { shape: 'leaf', cells: 3, base: swayMat(0.01, 1, 'creek-tree') });
      for (const t of near) if (t.spots.length) scene.add(plant(t.geo, leafMat, t.spots, groundAt, { rng: small, sink: 0.01 }));
      const farMat = foliageMaterial(atmo, { shape: 'leaf', cells: 3 });
      for (const t of farKinds) {
        const mesh = plant(t.geo, farMat, t.spots, groundAt, { rng: small, sink: 0.01 });
        scene.add(mesh);
        far.push(mesh);
      }
    }

    // -------------------------------------------------------------- ferns, grass and mossy stones
    {
      const fern = frondPlant({ rng: small, light, dark: lin('#0a160a'), leaf: lin('#3e6426'), fronds: 12, rings: 2, width: 0.14, steps: 4, rise: [0.3, 0.8], arch: 1.6 });
      const spots = [];
      for (let tries = 0; tries < 20000 && spots.length < (COARSE ? 150 : 210); tries++) {
        const z = small.range(-90, 75);
        const s = small.sign();
        const d = 0.15 + Math.pow(small.next(), 1.7) * 6.5; // most crowd the bank and lean over the water
        const x = mid(z) + s * (half(z) + d);
        if (groundAt(x, z) < 0.02) continue;
        spots.push({ x, z, k: small.range(0.7, 1.5), yaw: small.range(0, 6.28) });
      }
      const ferns = plant(fern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 15, base: swayMat(0.03, 0.8, 'creek-fern') }), spots, groundAt, { rng: small, tilt: 0.15, sink: 0.04 });
      scene.add(ferns);
      unseen.push(ferns);

      // reeds and bulrushes standing in the shallows, sharp against the glow on the water
      const reeds = reedClump({ rng: small, light, leaf: lin('#3e5a24'), dark: lin('#141c0c'), head: lin('#3a2614'), blades: 18, rushes: 3 });
      const reedSpots = [];
      for (let tries = 0; tries < 20000 && reedSpots.length < (COARSE ? 50 : 80); tries++) {
        const z = small.range(-80, 40);
        const s = small.sign();
        const d = small.range(-0.9, 0.4);
        const x = mid(z) + s * (half(z) + d);
        if (Math.abs(x - mid(z)) < 1.4) continue;
        const k = small.range(0.9, 1.7);
        // in clumps: most next to another clump
        if (reedSpots.length && small.next() < 0.6) {
          const o = reedSpots[Math.floor(small.next() * reedSpots.length)];
          const nz = o.z + small.range(-1.6, 1.6);
          const ns = Math.sign(o.x - mid(o.z)) || 1;
          const nx = mid(nz) + ns * (half(nz) + small.range(-0.9, 0.4));
          reedSpots.push({ x: nx, z: nz, k, yaw: small.range(0, 6.28), y: Math.max(groundAt(nx, nz), -0.25) - 0.05 });
          continue;
        }
        reedSpots.push({ x, z, k, yaw: small.range(0, 6.28), y: Math.max(groundAt(x, z), -0.25) - 0.05 });
      }
      const reedMesh = plant(reeds, foliageMaterial(atmo, { shape: 'leaf', cells: 3, base: swayMat(0.04, 1, 'creek-reed') }), reedSpots, groundAt, { rng: small, tilt: 0.08 });
      scene.add(reedMesh);

      const blades = [];
      const green = lin('#3a5a22');
      const dry = lin('#5a5a2e');
      for (let tries = 0; tries < 40000 && blades.length < (COARSE ? 2800 : 4500); tries++) {
        const z = small.range(-70, 60);
        const s = small.sign();
        const d = Math.pow(small.next(), 1.6) * 3.5 - 0.3;
        const x = mid(z) + s * (half(z) + d);
        const y = groundAt(x, z);
        if (y < -0.08) continue;
        const an = small.range(0, 6.283);
        const lean = -s * small.range(0.1, 0.45);
        blades.push({ x, y: y - 0.02, z, seed: small.next(), lx: lean + Math.cos(an) * 0.15, lz: Math.sin(an) * 0.15, h: small.range(0.35, 0.95), w: small.range(0.012, 0.02), c: mix3(green, dry, small.next() * 0.5) });
      }
      const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin('#1a2010', 0.6), sun: light.sun.map((v) => v * 1.4), sky: light.sky.map((v) => v * 1.6), segments: 2, gust: [1, 0.2, 0.06, 0.5], glow: 0.6, facing: 0.6 });
      scene.add(grass.object);
      addUpdater(grass.update);
      unseen.push(grass.object);

      const mossy = { rng: small, noise, light, stone: lin('#5a5a54'), stoneDark: lin('#24241f'), moss: lin('#36522a'), detail: 2, squash: 0.62 };
      const rockA = boulder({ ...mossy, mossFrom: 0.3 });
      const rockB = boulder({ ...mossy, mossFrom: 0.55, squash: 0.5 });
      const rocks = [[], []];
      for (let tries = 0; tries < 8000 && rocks[0].length + rocks[1].length < 110; tries++) {
        const z = small.range(-90, 70);
        const s = small.sign();
        const d = small.range(-1.6, 1.4);
        const x = mid(z) + s * (half(z) + d);
        const k = small.range(0.4, 1.4) * (d < 0 ? 1 : 1.3);
        rocks[small.next() < 0.5 ? 0 : 1].push({ x, z, k, yaw: small.range(0, 6.28), y: groundAt(x, z) - k * 0.12 });
      }
      // stepping stones across the stream somewhere ahead
      const crossZ = small.range(-40, -20);
      for (let i = -3; i <= 3; i++) {
        const x = mid(crossZ) + i * 1.05 + small.range(-0.15, 0.15);
        rocks[0].push({ x, z: crossZ + small.range(-0.3, 0.3), k: small.range(0.75, 0.95), yaw: small.range(0, 6.28), y: -0.18 });
      }
      const rockMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      scene.add(plant(rockA, rockMat, rocks[0], groundAt, { rng: small, tilt: 0.2 }));
      scene.add(plant(rockB, rockMat, rocks[1], groundAt, { rng: small, tilt: 0.2 }));

      // a heron fishing in the shallows, still as a post
      if (small.next() < 0.7) {
        const hz = small.range(-62, -46); // beyond the end of the camera's glide, so it is never passed close
        const hs = small.sign();
        const heron = new THREE.Mesh(heronGeometry(), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo));
        const hx = mid(hz) + hs * (half(hz) - 0.8);
        heron.position.set(hx, Math.max(-0.12, groundAt(hx, hz)) - 0.05, hz);
        heron.rotation.y = hs * 1.2 + small.range(-0.3, 0.3);
        heron.scale.setScalar(1.05);
        heron.material.color.setScalar(lerp(0.8, 1.6, light.sky[2] * 2));
        scene.add(heron);
      }
    }

    // -------------------------------------------------------------- fireflies
    {
      const list = [];
      const count = Math.round(P.flies * (COARSE ? 0.65 : 1));
      for (let i = 0; i < count; i++) {
        const z = small.range(-95, 75);
        const u = small.next();
        const spread = (small.next() + small.next() + small.next() - 1.5) * 1.4; // gathered over the water
        const x = mid(z) + spread * (half(z) + 2.5);
        const ground = Math.max(groundAt(x, z), 0);
        const y = u < 0.62 ? ground + small.range(0.15, 1.9) : u < 0.9 ? ground + small.range(1.9, 4.5) : ground + small.range(4.5, 11);
        list.push([x, y, z]);
      }
      const flies = fireflies(atmo, small, list, P);
      scene.add(flies.object, flies.below);
      unseen.push(flies.object, flies.below);
      addUpdater(flies.update);
    }

    // -------------------------------------------------------------- the water
    {
      const size = new THREE.Vector2();
      renderer.getDrawingBufferSize(size);
      const water = new Reflector(new THREE.PlaneGeometry(span, span), {
        shader: CreekShader,
        // a third of the screen is plenty for a still, dark mirror; small screens keep a few hundred pixels
        textureWidth: Math.floor(size.x * Math.max(0.32, 400 / Math.max(size.x, size.y, 1))),
        textureHeight: Math.floor(size.y * Math.max(0.32, 400 / Math.max(size.x, size.y, 1))),
        color: 0x000000,
        clipBias: 0.002,
      });
      const mirror = water.onBeforeRender;
      water.onBeforeRender = function (...args) {
        for (const o of unseen) o.visible = false;
        for (const o of far) o.visible = false;
        mirror.apply(this, args);
        for (const o of unseen) o.visible = true;
        for (const o of far) o.visible = true;
      };
      for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
      water.material.uniforms.color.value = new THREE.Color(...lin(P.water, 0.6));
      if (P.sheen) water.material.uniforms.uSheen.value = new THREE.Color(...lin(...P.sheen));
      water.rotation.x = -Math.PI / 2;
      water.position.set(0, 0, -10);
      scene.add(water);
    }

    // -------------------------------------------------------------- camera: a slow glide along the stream
    const reach = rng.range(28, 40);
    const phase = rng.range(0, Math.PI * 2);
    return {
      post: {
        exposure: P.exposure,
        bloom: P.bloom,
        vignette: 0.48,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const z = 15 + Math.sin(t * 0.0055 + phase) * reach - reach * 0.3;
        const x = mid(z) + 0.35 * Math.sin(t * 0.031);
        pos.set(x, lerp(0.95, 1.1, narrow) + 0.05 * Math.sin(t * 0.23), z);
        const ahead = z - 22;
        target.set(lerp(mid(ahead), x, 0.35) + Math.sin(t * 0.017) * 1.5, lerp(1.9, 3.2, narrow), ahead);
      },
    };
  },
};
