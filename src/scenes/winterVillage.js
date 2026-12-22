import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { pineGeometry, scatterTrees } from '../trees.js';
import { DEG, clamp, fbm2, lerp, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A small village under deep snow, just after dark: warm windows, a lit tree in the square, smoke
// from the chimneys and slow snow. All the lamplight is worked out once at load and baked into the
// snow and the walls, so hundreds of lights cost nothing per frame.
const PALETTES = [
  {
    // the last blue of dusk
    zenith: '#0c2262', horizon: ['#e08c86', 0.62], ground: '#0a1230', glowAt: '#ff9a7a', horizonGlow: 0.5, skyCurve: 0.34, stars: 0.3, milkyWay: 0,
    clouds: { cover: 0.3, lit: ['#e89a9a', 0.5], shade: '#24306a', opacity: 0.6 },
    key: ['#9cb0f0', 0.4], sky: ['#4c6ccc', 0.36], bounce: ['#6a5a90', 0.2], haze: '#5a68a8', exposure: 1.0,
    grade: { contrast: 1.08, saturation: 1.12, lift: '#070c28', gain: '#fff8f0' },
  },
  {
    // a clear, starry night with a moon
    zenith: '#050f34', horizon: ['#2c4c86', 0.62], ground: '#060c20', glowAt: '#5a80c0', horizonGlow: 0.15, skyCurve: 0.5, stars: 0.95, milkyWay: 0.9,
    clouds: { cover: 0 }, moon: true,
    key: ['#a4c0ff', 0.5], sky: ['#3c5cb4', 0.36], bounce: ['#28386c', 0.2], haze: '#2c467c', exposure: 1.08,
    grade: { contrast: 1.1, saturation: 1.1, lift: '#050a22', gain: '#fffaf2' },
  },
  {
    // violet twilight
    zenith: '#22185e', horizon: ['#d274a4', 0.6], ground: '#120e2c', glowAt: '#ff8ab0', horizonGlow: 0.45, skyCurve: 0.4, stars: 0.45, milkyWay: 0.25,
    clouds: { cover: 0.22, lit: ['#f090b8', 0.5], shade: '#3a2a70', opacity: 0.6 },
    key: ['#bcb0f0', 0.4], sky: ['#5c60c4', 0.36], bounce: ['#6a4a86', 0.18], haze: '#6a5aa0', exposure: 1.0,
    grade: { contrast: 1.08, saturation: 1.12, lift: '#0e0828', gain: '#fff6f2' },
  },
];

const WALLS = ['#d8c6a0', '#c89a58', '#a04a38', '#8a9a7c', '#7a5638', '#6e84a0', '#d0b4a0', '#94603c'];
const SHUTTERS = ['#2f5a44', '#8a2c2c', '#2c4470', '#5a3a28'];
const SNOW = [0.82, 0.86, 0.94];
const LAMP = '#ffa850';
const WINDOW = '#ffa445';
const BULBS = ['#ffc06a', '#ff5a4a', '#5ad07a', '#5aa8ff', '#ffd25a'];

// ---------------------------------------------------------------------------------------------
// A little builder: collects coloured parts for one building in its own frame, then stands the
// building on the ground. Lit parts get their light baked later; glowing parts keep their colour.

const flat = (g) => {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  for (const k of Object.keys(out.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') out.deleteAttribute(k);
  return out;
};

function tint(g, colour) {
  const out = flat(g);
  const pos = out.attributes.position;
  const nor = out.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = typeof colour === 'function' ? colour(pos.getX(i), pos.getY(i), pos.getZ(i), nor.getX(i), nor.getY(i), nor.getZ(i)) : colour;
    col.set(c, i * 3);
  }
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

class Village {
  constructor() {
    this.lit = [];
    this.snow = []; // the snow on the roofs, which gets its own wind-blown grain
    this.glow = [];
    this.lights = []; // { p, n (outward, or null for all round), c, reach }
    this.bulbs = [];
    this.chimneys = [];
    this.m = new THREE.Matrix4();
  }
  stand(x, y, z, turn, scale = 1) {
    this.turn = turn;
    this.m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn), new THREE.Vector3(scale, scale, scale));
  }
  add(g, colour) {
    this.lit.push(tint(g, colour).applyMatrix4(this.m));
  }
  cover(g) {
    this.snow.push(tint(g, SNOW).applyMatrix4(this.m));
  }
  shine(g, colour) {
    this.glow.push(tint(g, colour).applyMatrix4(this.m));
  }
  box(w, h, d, x, y, z, colour) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    this.add(g, colour);
  }
  light(x, y, z, n, colour, reach) {
    const p = new THREE.Vector3(x, y, z).applyMatrix4(this.m);
    const out = n ? new THREE.Vector3(...n).transformDirection(this.m) : null;
    this.lights.push({ p, n: out, c: colour, reach });
  }
  bulb(x, y, z, colour, size, twinkle = 0) {
    this.bulbs.push({ p: new THREE.Vector3(x, y, z).applyMatrix4(this.m), c: colour, size, twinkle });
  }
}

// Split long triangles so baked lamplight has corners to land on.
function refine(geometry, maxEdge) {
  const src = [geometry.attributes.position.array, geometry.attributes.normal.array, geometry.attributes.color.array];
  const out = [];
  const limit = maxEdge * maxEdge;
  const len2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const mid = (a, b) => {
    const m = new Array(9);
    for (let i = 0; i < 9; i++) m[i] = (a[i] + b[i]) / 2;
    return m;
  };
  const split = (a, b, c) => {
    const ab = len2(a, b);
    const bc = len2(b, c);
    const ca = len2(c, a);
    if (ab <= limit && bc <= limit && ca <= limit) {
      out.push(a, b, c);
    } else if (ab >= bc && ab >= ca) {
      const m = mid(a, b);
      split(a, m, c);
      split(m, b, c);
    } else if (bc >= ca) {
      const m = mid(b, c);
      split(a, b, m);
      split(a, m, c);
    } else {
      const m = mid(c, a);
      split(a, b, m);
      split(m, b, c);
    }
  };
  const read = (i) => {
    const v = new Array(9);
    for (let k = 0; k < 9; k++) v[k] = src[(k / 3) | 0][i * 3 + (k % 3)];
    return v;
  };
  const n = src[0].length / 3;
  for (let i = 0; i < n; i += 3) split(read(i), read(i + 1), read(i + 2));
  const g = new THREE.BufferGeometry();
  ['position', 'normal', 'color'].forEach((name, part) => {
    const arr = new Float32Array(out.length * 3);
    for (let i = 0; i < out.length; i++) for (let k = 0; k < 3; k++) arr[i * 3 + k] = out[i][part * 3 + k];
    g.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  });
  geometry.dispose();
  return g;
}

// Lamps sorted into squares on the ground, so each point only asks the ones that can reach it.
const CELL = 8;
const cellKey = (i, j) => (i + 512) * 1024 + j + 512;
function sortLights(list) {
  const cells = new Map();
  for (const l of list) {
    const far = l.reach * 5;
    for (let i = Math.floor((l.p.x - far) / CELL); i <= Math.floor((l.p.x + far) / CELL); i++) {
      for (let j = Math.floor((l.p.z - far) / CELL); j <= Math.floor((l.p.z + far) / CELL); j++) {
        const k = cellKey(i, j);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(l);
      }
    }
  }
  return cells;
}

// Sum of nearby lamps and windows at a point on a surface.
function lamplight(lights, x, y, z, nx, ny, nz, out) {
  out[0] = out[1] = out[2] = 0;
  const here = lights.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!here) return out;
  for (const l of here) {
    const dx = l.p.x - x;
    const dz = l.p.z - z;
    const far = l.reach * 5;
    if (dx * dx + dz * dz > far * far) continue;
    const dy = l.p.y - y;
    const d2 = dx * dx + dy * dy + dz * dz;
    const d = Math.sqrt(d2) + 1e-4;
    let k = 1 / (1 + d2 / (l.reach * l.reach));
    k = Math.max(0, k * k - 0.0015);
    if (l.n) k *= Math.max(0, 0.15 - (l.n.x * dx + l.n.y * dy + l.n.z * dz) / d);
    k *= 0.25 + 0.75 * Math.max(0, (nx * dx + ny * dy + nz * dz) / d);
    out[0] += l.c[0] * k;
    out[1] += l.c[1] * k;
    out[2] += l.c[2] * k;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Parts of buildings

// A pitched blanket of snow with a rounded ridge and soft, overhanging edges.
function snowRoof(half, rise, length, thick, noise, seed) {
  const s = new THREE.Shape();
  const k = rise / half;
  const nx = thick * 0.55;
  s.moveTo(-half, 0);
  s.quadraticCurveTo(-half - nx * 0.9, thick * 0.35, -half + nx * 0.25, thick + nx * 0.25 * k);
  s.lineTo(-half * 0.16, rise + thick * 1.05 - half * 0.16 * k);
  s.quadraticCurveTo(0, rise + thick * 1.12, half * 0.16, rise + thick * 1.05 - half * 0.16 * k);
  s.lineTo(half - nx * 0.25, thick + nx * 0.25 * k);
  s.quadraticCurveTo(half + nx * 0.9, thick * 0.35, half, 0);
  s.lineTo(0, rise);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: length - 0.3, steps: 6, curveSegments: 4, bevelEnabled: true, bevelThickness: 0.15, bevelSize: 0.1, bevelSegments: 2 });
  g.translate(0, 0, -(length - 0.3) / 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, pos.getY(i) + noise.noise(x * 0.55 + seed, z * 0.55) * 0.13);
  }
  const soft = toCreasedNormals(g, 1.1);
  g.dispose();
  return soft;
}

function pane(w, h, bright) {
  const g = new THREE.PlaneGeometry(w, h, 2, 3);
  const c = lin(WINDOW, bright);
  return [g, (x, y) => {
    // brighter low down, where the lamp stands
    const k = 1.15 - 0.55 * (y / h + 0.5) - 0.3 * Math.abs((x / w) * 2);
    return [c[0] * k, c[1] * k * (0.85 + 0.15 * k), c[2] * k * (0.7 + 0.3 * k)];
  }];
}

// A window on a wall that faces (0,0,1) after turning by `face`; u runs along the wall.
function windowAt(v, rng, { face, dist, u, y, w = 0.95, h = 1.2, on, shutter, trim }) {
  const c = Math.cos(face);
  const s = Math.sin(face);
  const at = (lu, ly, out) => [lu * c + (dist + out) * s, ly, -lu * s + (dist + out) * c];
  const put = (g, lu, ly, out) => {
    g.rotateY(face);
    g.translate(...at(u + lu, y + ly, out));
    return g;
  };
  if (on) {
    const bright = rng.range(2.1, 3.3);
    const [g, col] = pane(w, h, bright);
    const painted = tint(g, col);
    const colours = painted.attributes.color;
    put(painted, 0, 0, 0.03);
    painted.setAttribute('color', colours);
    v.glow.push(painted.applyMatrix4(v.m));
    const [lx, ly, lz] = at(u, y, 0.25);
    v.light(lx, ly, lz, [s, -0.25, c], lin(LAMP, 0.8), 2.5);
  } else v.add(put(new THREE.PlaneGeometry(w, h), 0, 0, 0.03), lin('#1c2844'));
  const bar = (bw, bh, lu, ly, depth = 0.08) => v.add(put(new THREE.BoxGeometry(bw, bh, depth), lu, ly, 0.05), trim);
  bar(0.06, h, 0, 0);
  bar(w, 0.06, 0, h * 0.12);
  bar(w + 0.16, 0.1, 0, h / 2 + 0.03, 0.12);
  bar(0.09, h, -w / 2, 0, 0.12);
  bar(0.09, h, w / 2, 0, 0.12);
  v.add(put(new THREE.BoxGeometry(w + 0.3, 0.14, 0.3), 0, -h / 2 - 0.05, 0.12), SNOW);
  if (shutter) for (const k of [-1, 1]) v.add(put(new THREE.BoxGeometry(0.42, h + 0.05, 0.07), k * (w / 2 + 0.28), 0, 0.06), shutter);
}

function cottage(v, rng, noise, { w, d, wallH, rise, near }) {
  const wall = lin(rng.pick(WALLS), 0.85);
  const beam = lin('#3a2418');
  const trim = lin(rng.pick(['#e8e0d0', '#4a3020', '#e8e0d0']));
  const shutter = rng.next() < 0.7 ? lin(rng.pick(SHUTTERS)) : null;
  const hw = w / 2;
  const hd = d / 2;
  const k = rise / hw;

  // walls and gables in one piece, gable ends facing +z and -z
  const s = new THREE.Shape();
  s.moveTo(-hw, -2.5);
  s.lineTo(hw, -2.5);
  s.lineTo(hw, wallH);
  s.lineTo(0, wallH + rise);
  s.lineTo(-hw, wallH);
  s.closePath();
  const body = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
  body.translate(0, 0, -hd);
  const stone = lin('#6a6670');
  v.add(body, wall);
  v.box(w + 0.16, 3.2, d + 0.16, 0, -1.0, 0, stone);

  // timber frame
  if (rng.next() < 0.65) {
    for (const z of [-hd, hd]) {
      const f = Math.sign(z) * 0.03;
      v.box(w, 0.2, 0.12, 0, wallH, z + f, beam);
      for (const x of [-hw + 0.1, hw - 0.1]) v.box(0.22, wallH, 0.12, x, wallH / 2, z + f, beam);
      v.box(0.18, rise * 0.9, 0.1, 0, wallH + rise * 0.45, z + f, beam);
      for (const sx of [-1, 1]) {
        const g = new THREE.BoxGeometry(0.16, Math.hypot(hw * 0.5, rise * 0.48), 0.1);
        g.rotateZ(sx * Math.atan2(hw * 0.5, rise * 0.48));
        g.translate(sx * hw * 0.27, wallH + rise * 0.26, z + f);
        v.add(g, beam);
      }
      if (wallH > 4) v.box(w, 0.18, 0.12, 0, wallH / 2 + 0.1, z + f, beam);
    }
    for (const x of [-hw, hw]) for (let z = -hd; z <= hd + 0.01; z += d / 3) v.box(0.12, wallH, 0.2, x, wallH / 2, z, beam);
  }

  // dark eaves under a thick blanket of snow
  const over = 0.75;
  const eave = hw + over;
  const drop = over * k;
  for (const sx of [-1, 1]) {
    const run = Math.hypot(eave, rise + drop);
    const g = new THREE.BoxGeometry(run, 0.16, d + 1.3);
    g.rotateZ(-sx * Math.atan2(rise + drop, eave));
    g.translate((sx * eave) / 2, wallH + (rise - drop) / 2 + 0.08, 0);
    v.add(g, beam);
  }
  const thick = rng.range(0.42, 0.62);
  const snow = snowRoof(eave, rise + drop, d + 1.5, thick, noise, rng.range(0, 90));
  snow.translate(0, wallH - drop + 0.16, 0);
  v.cover(snow);

  // icicles along the eaves
  if (near) {
    for (const sx of [-1, 1]) {
      for (let z = -hd - 0.5; z < hd + 0.5; z += rng.range(0.3, 0.75)) {
        const len = rng.range(0.15, 0.6);
        const g = new THREE.ConeGeometry(0.045, len, 4, 1, true);
        g.rotateX(Math.PI);
        g.translate(sx * eave, wallH - drop + 0.12 - len / 2, z);
        v.add(g, [0.6, 0.74, 0.95]);
      }
    }
  }
  // a string of bulbs along the eaves on some houses
  if (rng.next() < 0.5) {
    const many = rng.next() < 0.45;
    for (const sx of [-1, 1]) {
      let i = 0;
      for (let z = -hd - 0.6; z <= hd + 0.6; z += 0.62) {
        v.bulb(sx * (eave + 0.04), wallH - drop + 0.02 + 0.07 * Math.sin(z * 3), z, lin(many ? BULBS[i++ % 5] : BULBS[0], 3), 0.13, 0.3);
      }
    }
    for (const sx of [-1, 1]) {
      for (let q = 0; q <= 1; q += 0.085) {
        v.bulb(sx * eave * (1 - q), wallH - drop + (rise + drop) * q + 0.02, hd + 0.8, lin(many ? BULBS[Math.floor(q * 12) % 5] : BULBS[0], 3), 0.13, 0.3);
      }
    }
  }

  // chimney
  const cx = rng.sign() * hw * 0.42;
  const cz = rng.range(-0.3, 0.3) * d;
  const top = wallH + rise + 0.95;
  v.box(0.85, 2.8, 0.85, cx, top - 1.4, cz, lin('#7a4a3c'));
  v.box(1.0, 0.16, 1.0, cx, top - 0.1, cz, lin('#54362e'));
  const cap = new THREE.SphereGeometry(0.56, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  cap.scale(1, 0.5, 1);
  cap.translate(cx, top - 0.04, cz);
  v.add(cap, SNOW);
  v.chimneys.push(new THREE.Vector3(cx, top + 0.2, cz).applyMatrix4(v.m));

  // windows, floor by floor
  const floors = wallH > 4.4 ? 2 : 1;
  const step = wallH / floors;
  const share = rng.range(0.62, 0.95);
  const opts = { shutter, trim };
  for (let f = 0; f < floors; f++) {
    const y = step * f + step * 0.55;
    const n = Math.max(2, Math.floor(d / 3));
    for (const [face, dist] of [[Math.PI / 2, hw], [-Math.PI / 2, hw]]) {
      for (let i = 0; i < n; i++) windowAt(v, rng, { ...opts, face, dist, u: ((i + 0.5) / n - 0.5) * (d - 1), y, on: rng.next() < share });
    }
    for (const face of [0, Math.PI]) {
      for (const u of [-w * 0.29, w * 0.29]) {
        windowAt(v, rng, { ...opts, face, dist: hd, u, y, on: rng.next() < share + 0.1 });
      }
    }
  }
  for (const face of [0, Math.PI]) windowAt(v, rng, { ...opts, shutter: null, face, dist: hd + 0.06, u: 0, y: wallH + rise * 0.3, w: 0.8, h: 0.95, on: rng.next() < share });

  // front door with a wreath and a lantern
  v.box(1.15, 2.1, 0.1, 0, 1.05, hd + 0.04, lin(rng.pick(['#5a2c20', '#2c4a3a', '#7a2a2a', '#32466a'])));
  v.box(1.4, 0.14, 0.2, 0, 2.17, hd + 0.08, trim);
  const wreath = new THREE.TorusGeometry(0.25, 0.075, 5, 12);
  wreath.translate(0, 1.5, hd + 0.13);
  v.add(wreath, lin('#2c6a3a'));
  v.bulb(0, 1.27, hd + 0.2, lin('#ff3a2a', 1.6), 0.1);
  v.bulb(0.85, 2.0, hd + 0.3, lin(LAMP, 6), 0.26);
  v.light(0.85, 2.0, hd + 0.5, null, lin(LAMP, 1.3), 2.2);
  const step1 = new THREE.BoxGeometry(1.9, 0.3, 1.1);
  step1.translate(0, 0.05, hd + 0.55);
  v.add(step1, SNOW);
}

function arch(w, h) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, -h / 2);
  s.lineTo(w / 2, -h / 2);
  s.lineTo(w / 2, h / 2 - w / 2);
  s.absarc(0, h / 2 - w / 2, w / 2, 0, Math.PI, false);
  s.closePath();
  return new THREE.ShapeGeometry(s, 8);
}

function church(v, rng, noise) {
  const stone = lin('#b8aea0', 0.9);
  const dark = lin('#5a5560');
  const slate = lin('#38405a');
  const [w, d, wallH, rise] = [9.5, 17, 6.4, 6.2];
  const s = new THREE.Shape();
  s.moveTo(-w / 2, -3);
  s.lineTo(w / 2, -3);
  s.lineTo(w / 2, wallH);
  s.lineTo(0, wallH + rise);
  s.lineTo(-w / 2, wallH);
  s.closePath();
  const nave = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
  nave.translate(0, 0, -d);
  v.add(nave, stone);
  const roof = snowRoof(w / 2 + 0.6, rise + 0.75, d + 0.8, 0.55, noise, 7);
  roof.translate(0, wallH - 0.6, -d / 2);
  v.cover(roof);
  for (const face of [Math.PI / 2, -Math.PI / 2]) {
    for (let i = 0; i < 4; i++) {
      const z = -d + 3.4 + i * 3.7;
      const sx = Math.sign(face);
      const g = arch(1.35, 3.6);
      g.rotateY(face);
      g.translate(sx * (w / 2 + 0.05), 3.4, z);
      const stain = [lin('#ff9a3c', 1.9), lin('#ff5a3c', 1.6), lin('#ffc85a', 2.0), lin('#5a9aff', 1.4)];
      v.shine(g, (x, y, zz) => mix3(stain[i % 4], stain[2], clamp((y - 2) / 3, 0, 1) * 0.7 + 0.15 * Math.sin(zz * 9)));
      v.light(sx * (w / 2 + 0.4), 3.2, z, [sx, -0.3, 0], lin(LAMP, 1.0), 3.4);
      v.box(0.5, wallH - 0.6, 0.55, sx * (w / 2 + 0.15), (wallH - 0.6) / 2, z + 1.85, dark);
    }
  }
  // tower
  const tw = 5.4;
  const th = 17;
  v.box(tw, th + 3, tw, 0, (th - 3) / 2, 1.2, stone);
  for (const y of [6.2, 11.4, th]) v.box(tw + 0.4, 0.35, tw + 0.4, 0, y, 1.2, dark);
  for (const y of [6.4, 11.6]) v.box(tw + 0.5, 0.14, tw + 0.5, 0, y, 1.2, SNOW);
  const spire = new THREE.ConeGeometry(tw * 0.78, 12.5, 4, 8);
  spire.rotateY(Math.PI / 4);
  spire.translate(0, th + 6.4, 1.2);
  v.add(spire, (x, y, z, nx) => mix3(slate, SNOW, smoothstep(-0.25, 0.35, noise.noise(x * 0.9 + y * 0.35, z * 0.9 + y * 0.8) + (nx < 0 ? 0.25 : -0.05)) * 0.92));
  const ball = new THREE.SphereGeometry(0.28, 8, 6);
  ball.translate(0, th + 12.8, 1.2);
  v.shine(ball, lin('#ffd890', 0.8));
  v.box(0.1, 1.5, 0.1, 0, th + 13.6, 1.2, lin('#ffd890'));
  v.box(0.8, 0.1, 0.1, 0, th + 13.8, 1.2, lin('#ffd890'));
  for (let f = 0; f < 4; f++) {
    const a = (f * Math.PI) / 2;
    const put = (g, y, out) => {
      g.translate(0, y, tw / 2 + out);
      g.rotateY(a);
      g.translate(0, 0, 1.2);
      return g;
    };
    v.shine(put(arch(1.7, 3.3), 14.0, 0.04), (x, y) => lin('#ffb050', 1.5 - 0.25 * (y - 13)));
    for (let k = -1; k <= 1; k++) v.add(put(new THREE.BoxGeometry(1.8, 0.1, 0.14), 14 + k * 0.8, 0.08), dark);
    v.shine(put(new THREE.CircleGeometry(1.05, 24), 9.2, 0.06), lin('#ffeccc', 1.05));
    v.add(put(new THREE.TorusGeometry(1.08, 0.1, 6, 24), 9.2, 0.08), lin('#4a3a2c'));
    const hour = new THREE.BoxGeometry(0.1, 0.55, 0.05);
    hour.translate(0, 0.25, 0);
    hour.rotateZ(1.9);
    v.add(put(hour, 9.2, 0.1), lin('#20181a'));
    const minute = new THREE.BoxGeometry(0.07, 0.85, 0.05);
    minute.translate(0, 0.4, 0);
    minute.rotateZ(-0.9);
    v.add(put(minute, 9.2, 0.1), lin('#20181a'));
    v.light(...new THREE.Vector3(0, 13.5, tw / 2 + 0.8).applyAxisAngle(new THREE.Vector3(0, 1, 0), a).add(new THREE.Vector3(0, 0, 1.2)), null, lin(LAMP, 0.55), 2.6);
  }
  const door = arch(1.9, 3.1);
  door.translate(0, 1.55, 1.2 + tw / 2 + 0.06);
  v.shine(door, (x, y) => lin('#ff9a40', 1.5 - y * 0.25));
  v.light(0, 1.8, 1.2 + tw / 2 + 0.8, null, lin(LAMP, 2.0), 3.4);
}

function streetLamp(v) {
  const iron = lin('#1c2028');
  const post = new THREE.CylinderGeometry(0.055, 0.09, 3.6, 6);
  post.translate(0, 1.7, 0);
  v.add(post, iron);
  const glass = new THREE.CylinderGeometry(0.2, 0.13, 0.42, 6);
  glass.translate(0, 3.7, 0);
  v.shine(glass, lin('#ffc070', 5));
  const cap = new THREE.SphereGeometry(0.31, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  cap.scale(1, 0.75, 1);
  cap.translate(0, 3.92, 0);
  v.add(cap, SNOW);
  v.light(0, 3.5, 0, null, lin(LAMP, 2.6), 4.2);
  v.bulb(0, 3.7, 0, lin(LAMP, 0.32), 3.4);
}

// A fuller fir for close up: ragged, drooping tiers with snow lying in clumps along the boughs.
function snowFir(rng, noise, light, { tiers = 8, teeth = 11, wide = 0.36 } = {}) {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.02, 0.04, 0.2, 6, 1, true);
  trunk.translate(0, 0.07, 0);
  parts.push(tint(trunk, lin('#2a1c16')));
  const dark = lin('#12291f');
  const green = lin('#2c5a40');
  const seg = teeth * 2;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const R = lerp(wide, 0.055, Math.pow(t, 0.92));
    const h = lerp(0.2, 0.13, t);
    const y = 0.1 + t * 0.78;
    const g = new THREE.ConeGeometry(R, h, seg, 3, true);
    const pos = g.attributes.position;
    const turn = rng.range(0, 6);
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k);
      const z = pos.getZ(k);
      const down = 0.5 - pos.getY(k) / h; // 0 at the tip, 1 at the hem
      const j = Math.round((Math.atan2(z, x) / (Math.PI * 2)) * seg);
      const tooth = (j & 1 ? 0.76 : 1.06) + 0.13 * noise.noise(Math.cos((j / seg) * 6.283) * 3 + i * 5, Math.sin((j / seg) * 6.283) * 3 + turn);
      const f = lerp(1, tooth, down);
      pos.setXYZ(k, x * f, y + h * (1 - down) - down * down * 0.035 * (j & 1 ? 0 : 1), z * f);
    }
    g.rotateY(turn);
    g.computeVertexNormals();
    parts.push(
      tint(g, (x, yy, z, nx, ny) => {
        const down = clamp((y + h - yy) / h, 0, 1);
        const clump = smoothstep(-0.25, 0.25, noise.noise(x * 13 + i * 3, z * 13 + yy * 9));
        const c = mix3(dark, green, down * 0.8);
        return mix3(c, SNOW, clump * smoothstep(0.02, 0.45, down) * (1 - 0.55 * smoothstep(0.85, 1, down)) * 0.92);
      }),
    );
  }
  const g = mergeGeometries(parts);
  parts.forEach((q) => q.dispose());
  const n = g.attributes.normal.array;
  const c = g.attributes.color.array;
  const L = light.sunDir;
  for (let i = 0; i < n.length; i += 3) {
    const ndl = Math.max(0, n[i] * L.x + n[i + 1] * L.y + n[i + 2] * L.z);
    const up = n[i + 1] * 0.5 + 0.5;
    for (let k = 0; k < 3; k++) c[i + k] *= light.sun[k] * ndl + lerp(light.ground[k], light.sky[k], up);
  }
  return g;
}

function snowman(v) {
  for (const [r, y] of [[0.62, 0.45], [0.45, 1.25], [0.31, 1.85]]) {
    const g = new THREE.SphereGeometry(r, 14, 10);
    g.translate(0, y, 0);
    v.add(g, SNOW);
  }
  const nose = new THREE.ConeGeometry(0.05, 0.36, 6);
  nose.rotateX(Math.PI / 2);
  nose.translate(0, 1.85, 0.44);
  v.add(nose, lin('#ff7a20'));
  for (const [x, y, z] of [[-0.11, 1.96, 0.27], [0.11, 1.96, 0.27], [0, 1.4, 0.43], [0, 1.15, 0.45]]) v.box(0.06, 0.06, 0.06, x, y, z, lin('#101014'));
  const scarf = new THREE.TorusGeometry(0.31, 0.08, 6, 14);
  scarf.rotateX(Math.PI / 2);
  scarf.translate(0, 1.6, 0);
  v.add(scarf, lin('#c02a2a'));
  const hat = new THREE.CylinderGeometry(0.21, 0.21, 0.36, 10);
  hat.translate(0, 2.27, 0);
  v.add(hat, lin('#18181e'));
  const brim = new THREE.CylinderGeometry(0.35, 0.35, 0.05, 12);
  brim.translate(0, 2.1, 0);
  v.add(brim, lin('#18181e'));
}

// A rail fence following the ground from post to post, snow lying along its top.
function fence(v, points, small) {
  const wood = lin('#5a4030');
  const up = new THREE.Vector3(0, 1, 0);
  const rail = (a, b, y, r, colour, flat = 1) => {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const g = new THREE.CylinderGeometry(r, r, d.length() + 0.1, 6);
    g.scale(1, 1, flat);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.clone().normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + y, (a[2] + b[2]) / 2);
    v.add(g, colour);
  };
  points.forEach((p, i) => {
    const h = small.range(1.05, 1.2);
    const post = new THREE.CylinderGeometry(0.09, 0.11, h + 0.6, 6);
    post.translate(p[0], p[1] + h / 2 - 0.3, p[2]);
    v.add(post, wood);
    const cap = new THREE.SphereGeometry(0.17, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
    cap.translate(p[0], p[1] + h - 0.02, p[2]);
    v.add(cap, SNOW);
    if (!i) return;
    const q = points[i - 1];
    rail(q, p, 0.42 + small.range(-0.04, 0.04), 0.05, wood);
    rail(q, p, 0.85, 0.05, wood);
    rail(q, p, 0.92, 0.075, SNOW);
  });
}

// A sledge left out for the night, with a sack and a parcel or two on it.
function sledge(v) {
  const wood = lin('#8a4a2a');
  for (const x of [-0.42, 0.42]) {
    v.box(0.07, 0.07, 2.2, x, 0.08, 0, wood);
    const curl = new THREE.TorusGeometry(0.26, 0.035, 5, 10, Math.PI);
    curl.rotateY(Math.PI / 2);
    curl.rotateX(Math.PI / 2);
    curl.translate(x, 0.34, 1.1);
    v.add(curl, wood);
    for (const z of [-0.8, 0, 0.8]) v.box(0.06, 0.34, 0.06, x, 0.25, z, wood);
  }
  for (let i = 0; i < 5; i++) v.box(1.0, 0.05, 0.34, 0, 0.44, -0.86 + i * 0.43, wood);
  const sack = new THREE.SphereGeometry(0.42, 10, 8);
  sack.scale(1, 0.9, 0.9);
  sack.translate(0.02, 0.8, -0.5);
  v.add(sack, lin('#a8845a'));
  v.box(0.5, 0.36, 0.5, -0.12, 0.65, 0.3, lin('#b02c30'));
  v.box(0.52, 0.38, 0.09, -0.12, 0.65, 0.3, lin('#f0d890'));
  v.box(0.36, 0.26, 0.36, 0.26, 0.6, 0.78, lin('#2c6a4a'));
}

// Someone walking home wrapped up warm, a lantern in one hand.
function walkerGeometry(coat, hat, light) {
  const parts = [];
  const add = (g, c) => parts.push(tint(g, c));
  const cloak = new THREE.CylinderGeometry(0.15, 0.33, 1.05, 10, 3);
  cloak.translate(0, 0.82, 0);
  add(cloak, (x, y) => coat.map((k) => k * (0.7 + 0.35 * y)));
  for (const x of [-0.1, 0.1]) {
    const leg = new THREE.CylinderGeometry(0.06, 0.07, 0.36, 6);
    leg.translate(x, 0.16, 0);
    add(leg, lin('#241c1c'));
  }
  const head = new THREE.SphereGeometry(0.13, 10, 8);
  head.translate(0, 1.5, 0);
  add(head, lin('#d8a080'));
  const cap = new THREE.SphereGeometry(0.15, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
  cap.translate(0, 1.53, -0.02);
  add(cap, hat);
  const bob = new THREE.SphereGeometry(0.05, 6, 5);
  bob.translate(0, 1.7, -0.02);
  add(bob, SNOW);
  const scarf = new THREE.TorusGeometry(0.13, 0.05, 5, 10);
  scarf.rotateX(Math.PI / 2);
  scarf.translate(0, 1.36, 0);
  add(scarf, hat);
  const arm = new THREE.CylinderGeometry(0.05, 0.06, 0.5, 6);
  arm.rotateZ(0.5);
  arm.translate(0.3, 1.02, 0.05);
  add(arm, coat);
  const g = mergeGeometries(parts);
  parts.forEach((q) => q.dispose());
  const p = g.attributes.position.array;
  const n = g.attributes.normal.array;
  const c = g.attributes.color.array;
  const lamp = lin(LAMP, 1.6);
  for (let i = 0; i < p.length; i += 3) {
    const ndl = Math.max(0, n[i] * light.sunDir.x + n[i + 1] * light.sunDir.y + n[i + 2] * light.sunDir.z);
    const dx = 0.46 - p[i];
    const dy = 0.7 - p[i + 1];
    const dz = 0.12 - p[i + 2];
    const d = Math.hypot(dx, dy, dz) + 1e-3;
    const near = Math.max(0, 0.25 + (0.75 * (n[i] * dx + n[i + 1] * dy + n[i + 2] * dz)) / d) / (1 + d * d * 3);
    for (let k = 0; k < 3; k++) c[i + k] *= light.sun[k] * ndl + lerp(light.ground[k], light.sky[k], n[i + 1] * 0.5 + 0.5) + lamp[k] * near;
  }
  return g;
}

// Every small light in one draw: a hot core with a soft edge that never shrinks below a pixel or so.
function lightPoints(atmo, bulbs) {
  const n = bulbs.length;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const info = new Float32Array(n * 3);
  bulbs.forEach((b, i) => {
    pos.set([b.p.x, b.p.y, b.p.z], i * 3);
    col.set(b.c, i * 3);
    info.set([b.size, b.twinkle, (i * 0.618) % 1], i * 3);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geometry.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  const uScale = { value: 800 };
  const material = new THREE.ShaderMaterial({
    name: 'VillageLights',
    uniforms: { uTime: atmo.uniforms.uTime, uScale },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec3 aInfo;
      uniform float uTime;
      uniform float uScale;
      varying vec3 vColor;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float px = aInfo.x * uScale / max(-mv.z, 0.5);
        float sz = max(px, 1.8);
        float tw = 1.0 - aInfo.y * (0.5 + 0.5 * sin(uTime * (0.8 + 1.7 * aInfo.z) + aInfo.z * 60.0));
        vColor = color * tw * mix(0.3, 1.0, px / sz);
        gl_PointSize = sz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = exp(-r * r * 4.0) * (1.0 - smoothstep(0.7, 1.0, r));
        gl_FragColor = vec4(vColor * a, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 6;
  return { object: points, uScale };
}

// Chimney smoke: soft puffs that rise, spread and lean with the breeze.
function createSmoke(atmo, chimneys, rng, colour, uScale) {
  const per = 26;
  const n = chimneys.length * per;
  const pos = new Float32Array(n * 3);
  const info = new Float32Array(n * 2);
  chimneys.forEach((c, i) => {
    const offset = rng.next();
    for (let k = 0; k < per; k++) {
      pos.set([c.x, c.y, c.z], (i * per + k) * 3);
      info.set([k / per + offset, rng.next()], (i * per + k) * 2);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('aInfo', new THREE.BufferAttribute(info, 2));
  const material = new THREE.ShaderMaterial({
    name: 'ChimneySmoke',
    uniforms: { uTime: atmo.uniforms.uTime, uScale, uSmoke: { value: new THREE.Color(...colour) } },
    vertexShader: /* glsl */ `
      attribute vec2 aInfo;
      uniform float uTime;
      uniform float uScale;
      varying float vA;
      varying float vSeed;
      varying float vWarm;
      void main() {
        float age = fract(uTime * 0.035 + aInfo.x);
        vec3 p = position;
        p.y += age * 13.0;
        p.x += age * age * 7.0 + sin(uTime * 0.3 + age * 5.0 + position.z) * age * 1.1;
        p.z += sin(uTime * 0.23 + age * 4.0 + position.x) * age * 0.9 + (aInfo.y - 0.5) * age * 1.6;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vA = smoothstep(0.0, 0.06, age) * pow(max(1.0 - age, 0.0), 1.5);
        vSeed = aInfo.y;
        vWarm = exp(-age * 14.0);
        gl_PointSize = (0.8 + age * 5.0) * uScale / max(-mv.z, 1.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSmoke;
      varying float vA;
      varying float vSeed;
      varying float vWarm;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        q += 0.18 * sin(q.yx * 4.0 + vSeed * 40.0);
        float a = 1.0 - smoothstep(0.0, 1.0, length(q));
        gl_FragColor = vec4(uSmoke * (1.35 - 0.7 * gl_PointCoord.y) + vec3(0.30, 0.13, 0.05) * vWarm, a * a * vA * 0.85);
      }`,
    transparent: true,
    depthWrite: false,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 5;
  return points;
}

// Fine wind-blown texture and a few cold glints on the snow close by.
//
// With a `lane` (how far the street bends) it also draws what the day has left behind: the twin
// grooves of sledges up the street, and footprints wandering across the open snow.
function addSnowGrain(material, { lane = null, roof = false } = {}) {
  const tracks = lane === null ? '' : /* glsl */ `
          float near = 1.0 - smoothstep(45.0, 110.0, length(vAtmoView));
          if (near > 0.0 && p.y > -45.0) {
            float mid = p.x - ${lane.toFixed(4)} * sin((p.y - 6.0) / 34.0);
            float wob = (dsNoise(vec2(p.y * 0.12, 3.0)) - 0.5) * 1.6;
            float groove = 0.0;
            float ridge = 0.0;
            for (int i = 0; i < 3; i++) {
              float o = float(i);
              float c = mid - (o - 1.0) * 1.15 - wob * (0.5 + 0.5 * o);
              float g = abs(abs(c) - 0.5);
              groove = max(groove, (1.0 - smoothstep(0.07, 0.17, g)) * (0.65 + 0.35 * dsNoise(vec2(p.y * 0.5, o * 9.0))));
              ridge = max(ridge, smoothstep(0.12, 0.2, g) * (1.0 - smoothstep(0.2, 0.38, g)));
            }
            // steps: a left and a right foot by turns, along paths that cross the open snow
            float feet = 0.0;
            for (int i = 0; i < 3; i++) {
              float o = float(i);
              float path = mid + (o - 1.0) * 9.0 + sin(p.y * (0.05 + 0.02 * o) + o * 2.0) * (5.0 - o);
              float stepAt = p.y / 0.62 + o * 0.37;
              float foot = mod(floor(stepAt), 2.0) * 2.0 - 1.0;
              vec2 q = vec2(path - foot * 0.17, (fract(stepAt) - 0.5) * 0.62);
              feet = max(feet, 1.0 - smoothstep(0.55, 1.1, length(q / vec2(0.13, 0.22))));
            }
            gl_FragColor.rgb *= 1.0 - near * max(groove * 0.42, feet * 0.5) + near * ridge * 0.1;
          }`;
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vSnow;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSnow = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vSnow;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec2 p = vSnow.xz;
          float k = 1.0 - smoothstep(60.0, 260.0, length(vAtmoView));
          float drift = dsNoise(p * vec2(0.22, 0.5)) * 0.6 + dsNoise(p * vec2(0.7, 1.5) + 4.0) * 0.4;
          // small sharp-backed ripples where the wind has worked the surface
          vec2 rp = vec2(p.x * 0.35 + p.y * 0.12, p.y * 1.5 - p.x * 0.5) ${roof ? '* 0.8 + vSnow.y * 0.7' : ''};
          float ripple = dsNoise(rp + dsNoise(p * 0.3) * 2.0);
          ripple = smoothstep(0.2, 0.62, ripple) - smoothstep(0.62, 0.8, ripple);
          gl_FragColor.rgb *= 1.0 + (drift - 0.5) * 0.42 * k + (ripple - 0.5) * ${roof ? '0.2' : '0.16'} * k * smoothstep(0.35, 0.6, dsNoise(p * 0.09 + 3.0));${tracks}
          vec2 cell = floor(p * 5.0);
          float seed = dsHash12(cell);
          vec3 v = normalize(cameraPosition - vSnow);
          float facet = fract(seed * 173.0 + dot(v, vec3(41.0, 23.0, 37.0)) * 1.5);
          gl_FragColor.rgb += gl_FragColor.rgb * step(0.985, seed) * smoothstep(0.86, 1.0, facet) * 7.0 * k * k;
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => `dreamscapes-village-snow-${lane === null ? 0 : lane.toFixed(4)}-${roof}`;
}

export default {
  id: 'winter-village',
  title: 'Winter Village',
  subtitle: 'Warm windows and slow snow in a quiet mountain village',
  swatch: ['#ffb45a', '#1c3478'],
  seed: 5,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign();
    const ox = rng.range(0, 1000);
    const keyDir = sunDirection(180 - side * rng.range(50, 75), rng.range(28, 38)); // moonlight over the shoulder
    const lightOf = ([hex, k]) => lin(hex, k);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir: sunDirection(side * rng.range(10, 30), -3),
      sunColor: [P.glowAt, 0.8],
      glow: [0.3, 5, 0, 1],
      horizonGlow: P.horizonGlow,
      fog: { density: 0.0011, falloff: 0.012, base: 0, tint: [P.haze, 0.6] },
      clouds: { scale: 0.8, height: 0.3, ...P.clouds },
      stars: P.stars,
      milkyWay: P.milkyWay,
      ...(P.moon ? { moon: { dir: sunDirection(-side * rng.range(9, 15), rng.range(19, 21)), color: ['#fff2d8', 2.6], sizeDeg: 1.0 } } : {}),
    });

    // The lie of the land: a bowl with a street winding up from the viewer to the church on its knoll.
    const bend = rng.range(11, 17) * side;
    const street = (z) => bend * Math.sin((z - 6) / 34);
    const churchAt = { x: street(-52) - side * 3, z: -58 };
    const rough = (x, z) => {
      const r = Math.hypot(x * 0.9, z + 10);
      const dist = Math.hypot(x, z);
      let h = fbm2(noise, x / 60 + ox, z / 60, 3) * 1.6;
      h += 9 * Math.exp(-(((x - churchAt.x) / 24) ** 2) - ((z - churchAt.z) / 22) ** 2);
      h += 4.5 * smoothstep(40, -60, z);
      const open = z > 0 ? 1 - smoothstep(20, 130, z) * (1 - smoothstep(40, 120, Math.abs(x))) : 1;
      h += (62 + 30 * noise.noise(x / 260 + ox, z / 260)) * smoothstep(75, 520, r) * open;
      h += 20 * smoothstep(62, 165, z);
      const massif = Math.pow(fbm2(noise, x / 2300 + ox, z / 2300, 3) * 0.5 + 0.55, 1.3);
      h += massif * (0.4 + 0.6 * ridged2(noise, x / 1200 + ox, z / 1200, 5)) * 1050 * smoothstep(450, 3000, dist) * smoothstep(200, -500, z);
      return h;
    };
    const streetMask = (x, z) => (z > -50 && z < 96 ? 1 - smoothstep(2.2, 4.2, Math.abs(x - street(z)) + noise.noise(x / 4, z / 4) * 0.5) : 0);
    const squareAt = { x: street(12) - side * 11.5, z: 12 };
    const squareMask = (x, z) => 1 - smoothstep(8.5, 12, Math.hypot(x - squareAt.x, z - squareAt.z));

    // Lay out the houses along both sides of the street, then a scatter of outliers behind them.
    const v = new Village();
    const lots = [];
    const clear = (x, z, r) =>
      Math.hypot(x - churchAt.x, z - churchAt.z + 5) > 16 + r &&
      Math.hypot(x - squareAt.x, z - squareAt.z) > 9.5 + r &&
      Math.abs(x - street(z)) > r + 2.6 &&
      lots.every((l) => Math.hypot(l.x - x, l.z - z) > l.r + r);
    const tryLot = (x, z, turn) => {
      const w = rng.range(6.6, 8.6);
      const d = rng.range(7.8, 10.8);
      const r = Math.hypot(w, d) * 0.5 + 0.6;
      if (!clear(x, z, r)) return;
      lots.push({ x, z, r, w, d, turn, wallH: rng.next() < 0.45 ? rng.range(5.2, 5.8) : rng.range(3.0, 3.5), rise: w * rng.range(0.52, 0.66) });
    };
    for (const row of [10.5, 25, 41]) {
      for (const sx of [-1, 1]) {
        for (let z = 74; z > -84; z -= rng.range(3, 6)) {
          const slope = Math.atan((street(z + 1) - street(z - 1)) / 2);
          const x = street(z) + sx * (row + rng.range(-1, 2.5));
          if (row > 20 && rng.next() < 0.35) continue;
          if (z > 40 && Math.abs(x) < 15) continue; // keep the view up the street open
          tryLot(x, z, -sx * 90 * DEG + slope + rng.range(-0.22, 0.22) + (rng.next() < 0.3 ? 90 * DEG : 0));
        }
      }
    }
    const height = (x, z) => rough(x, z) - 0.25 * streetMask(x, z);
    for (const l of lots) {
      l.y = Math.min(height(l.x, l.z), height(l.x + l.w / 2, l.z + l.d / 2), height(l.x - l.w / 2, l.z - l.d / 2)) + 0.15;
      v.stand(l.x, l.y, l.z, l.turn);
      cottage(v, rng, noise, { ...l, near: l.z > -30 });
    }
    v.stand(churchAt.x, height(churchAt.x, churchAt.z) + 0.1, churchAt.z, Math.atan2(street(-30) - churchAt.x, 28) * 0.7);
    church(v, rng, noise);
    let flip = 1;
    for (let z = 88; z > -44; z -= 14) {
      flip = -flip;
      const x = street(z) + flip * 3.9;
      if (squareMask(x, z) > 0) continue;
      v.stand(x, height(x, z), z, 0);
      streetLamp(v);
    }
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.5;
      const x = squareAt.x + Math.cos(a) * 9;
      const z = squareAt.z + Math.sin(a) * 9;
      if (Math.abs(x - street(z)) < 2.5) continue;
      v.stand(x, height(x, z), z, 0);
      streetLamp(v);
    }

    // The tree in the square.
    const treeH = 15.5;
    const treeY = height(squareAt.x, squareAt.z);
    v.stand(squareAt.x, treeY, squareAt.z, 0);
    for (let i = 0; i < 520; i++) {
      const q = 1 - Math.sqrt(1 - (i + 0.5) / 520);
      const a = i * 2.39996;
      const y = 0.1 + 0.86 * q;
      const r = lerp(0.385, 0.03, Math.pow(q, 0.95));
      v.bulb(Math.cos(a) * r * treeH, y * treeH, Math.sin(a) * r * treeH, lin(BULBS[i % 7 < 3 ? 0 : i % 5], 4), i % 9 === 0 ? 0.55 : 0.32, 0.5);
    }
    v.bulb(0, treeH * 1.0, 0, lin('#ffe6a0', 9), 0.9, 0.15);
    v.bulb(0, treeH * 1.0, 0, lin('#ffc860', 0.5), 4.5, 0.15);
    const star = new THREE.OctahedronGeometry(0.42);
    star.scale(1, 1.5, 0.5);
    star.translate(0, treeH, 0);
    v.shine(star, lin('#ffe6a0', 4));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      v.light(Math.cos(a) * 5.4, 2.6, Math.sin(a) * 5.4, null, lin('#ffb060', 1.1), 3.6);
      v.light(Math.cos(a) * 3.6, 7.5, Math.sin(a) * 3.6, null, lin('#ffa050', 0.5), 3.5);
    }
    const manAt = { x: squareAt.x + side * 2.5, z: squareAt.z + 8.6 };
    v.stand(manAt.x, height(manAt.x, manAt.z) - 0.05, manAt.z, side * 0.3);
    snowman(v);

    // Strings of bulbs swagged across the street.
    v.m.identity();
    for (let z = 66; z > -34; z -= 13) {
      const cx = street(z);
      const y = height(cx, z) + 5.6;
      for (let i = 0; i <= 22; i++) {
        const q = i / 22;
        v.bulb(cx + lerp(-7.5, 7.5, q), y - 1.5 * (1 - (2 * q - 1) ** 2) + 0.3, z + lerp(-1.2, 1.2, q), lin(BULBS[0], 4.5), 0.24, 0.25);
      }
    }

    // Between us and the first houses: a rail fence along the lane, and a sledge left beside it.
    const small = makeRng(Math.floor(ox * 1000));
    for (const sx of [-1, 1]) {
      const line = [];
      for (let z = 92; z > 47; z -= 2.6) {
        const x = street(z) + sx * (5.6 + 0.5 * Math.sin(z * 0.2 + sx));
        if (lots.some((l) => Math.hypot(l.x - x, l.z - z) < l.r + 0.4)) break;
        line.push([x, height(x, z), z]);
      }
      fence(v, line, small);
    }
    {
      const z = 72;
      const x = street(z) - side * 2.9;
      v.stand(x, height(x, z) + 0.02, z, side * 0.7);
      sledge(v);
      v.stand(street(80) + side * 4.6, height(street(80) + side * 4.6, 80), 80, 0);
      streetLamp(v);
      v.m.identity();
    }

    // -----------------------------------------------------------------------------------------
    // Bake the light: moon and sky on everything, then every lamp and window on top.
    const key = lightOf(P.key);
    const sky = lightOf(P.sky);
    const bounce = lightOf(P.bounce);
    const lamps = sortLights(v.lights);
    const glow = [0, 0, 0];
    const roofs = refine(mergeGeometries(v.snow), 2);
    const solid = refine(mergeGeometries(v.lit), 2);
    [...v.snow, ...v.lit].forEach((g) => g.dispose());
    for (const built of [roofs, solid]) {
      const p = built.attributes.position.array;
      const n = built.attributes.normal.array;
      const c = built.attributes.color.array;
      for (let i = 0; i < p.length; i += 3) {
        const ndl = Math.max(0, n[i] * keyDir.x + n[i + 1] * keyDir.y + n[i + 2] * keyDir.z);
        const up = n[i + 1] * 0.5 + 0.5;
        lamplight(lamps, p[i], p[i + 1], p[i + 2], n[i], n[i + 1], n[i + 2], glow);
        for (let k = 0; k < 3; k++) c[i + k] *= key[k] * ndl + lerp(bounce[k], sky[k], up) + glow[k] * 1.5;
      }
    }
    const shiny = mergeGeometries(v.glow);
    v.glow.forEach((g) => g.dispose());
    const paintMat = () => withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
    const roofMat = paintMat();
    addSnowGrain(roofMat, { roof: true });
    scene.add(new THREE.Mesh(solid, paintMat()), new THREE.Mesh(roofs, roofMat), new THREE.Mesh(shiny, paintMat()));

    // The ground: a fine patch for the village and a broad sheet of hills and mountains around it.
    const contact = (x, z) => {
      let k = 1;
      for (const l of lots) {
        const dx = x - l.x;
        const dz = z - l.z;
        if (dx * dx + dz * dz > 200) continue;
        const c = Math.cos(l.turn);
        const s = Math.sin(l.turn);
        const qx = Math.max(0, Math.abs(dx * c - dz * s) - l.w / 2);
        const qz = Math.max(0, Math.abs(dx * s + dz * c) - l.d / 2);
        k = Math.min(k, 0.55 + 0.45 * smoothstep(0, 3.2, Math.hypot(qx, qz)));
      }
      return k;
    };
    const NEAR = { size: 300, cx: 0, cz: 22 };
    const snowAt = (x, z, h, nx, ny) => {
      const worn = Math.max(streetMask(x, z) * 0.8, squareMask(x, z) * 0.6);
      const c = mix3(SNOW, [0.6, 0.6, 0.66], worn * (0.7 + 0.3 * noise.noise(x / 1.6, z / 1.6)));
      return mix3([0.09, 0.1, 0.14], c, smoothstep(0.42, 0.62, ny + 0.05 * noise.noise(x / 40, z / 40)));
    };
    const land = { atmo, sunDir: keyDir, sun: key.map((k) => k * 1.15), sky, ground: bounce, height };
    const near = buildTerrain({
      ...land,
      size: NEAR.size,
      segments: 300,
      center: [NEAR.cx, NEAR.cz],
      albedo: (x, z, h, nx, ny) => snowAt(x, z, h, nx, ny).map((k) => k * contact(x, z)),
      shadowSoftness: 8,
      shadowReach: 0.2,
      aoStrength: 0.12,
      aoRadius: 3,
    });
    {
      const p = near.mesh.geometry.attributes.position.array;
      const c = near.mesh.geometry.attributes.color.array;
      for (let i = 0; i < p.length; i += 3) {
        lamplight(lamps, p[i], p[i + 1], p[i + 2], 0, 1, 0, glow);
        for (let k = 0; k < 3; k++) c[i + k] += SNOW[k] * glow[k] * 1.5;
      }
    }
    addSnowGrain(near.mesh.material, { lane: bend });
    const half = NEAR.size / 2;
    const far = buildTerrain({
      ...land,
      size: 7600,
      segments: 330,
      center: [0, -3000],
      height: (x, z) => {
        const inside = half - Math.max(Math.abs(x - NEAR.cx), Math.abs(z - NEAR.cz));
        return height(x, z) - 14 * smoothstep(0, 34, inside);
      },
      albedo: snowAt,
      shadowSoftness: 12,
      shadowReach: 0.2,
      aoStrength: 0.006,
      aoRadius: 3,
    });
    scene.add(near.mesh, far.mesh);
    const groundAt = (x, z) => (Math.max(Math.abs(x - NEAR.cx), Math.abs(z - NEAR.cz)) < half - 1 ? near.heightAt(x, z) : far.heightAt(x, z));

    // Firs, heavy with snow.
    const treeLight = { sunDir: keyDir, sun: key.map((k) => k * 1.1), sky, ground: bounce };
    const fir = (layers, segments, slim) =>
      pineGeometry({ rng, leafDark: lin('#16302a'), leafLight: lin('#2f5a48'), trunk: lin('#2a1c16'), snow: SNOW, light: treeLight, layers, segments, slim });
    const camZ = 150;
    const inVillage = (x, z) => Math.hypot(x - street(z) * 0.5, z - 5) < 92 || (z > 0 && z < camZ + 30 && Math.abs(x) < 30 + (camZ - z) * 0.55);
    const shade = (x, z) => rng.range(0.9, 1.1) * (0.6 + 0.4 * (Math.abs(x) < half - 2 && Math.abs(z - NEAR.cz) < half - 2 ? near.shadowAt(x, z) : far.shadowAt(x, z)));
    scene.add(
      scatterTrees({
        atmo, geometry: snowFir(rng, noise, treeLight, { tiers: 6, teeth: 7, wide: 0.27 }), count: 900, rng, area: [-240, 240, -260, 190], heightAt: groundAt, shade, minScale: 9, maxScale: 19,
        accept: (x, z) => !inVillage(x, z) && noise.noise(x / 60 + ox, z / 60) > -0.25,
      }),
      scatterTrees({
        atmo, geometry: fir(4, 5, 0.9), count: 5200, rng, area: [-1100, 1100, -1700, 60], heightAt: groundAt, shade, minScale: 10, maxScale: 22,
        accept: (x, z) => {
          if (Math.max(Math.abs(x), Math.abs(z)) < 235) return false;
          const h = far.heightAt(x, z);
          return h < 330 && far.normalAt(x, z)[1] > 0.78 && noise.noise(x / 210 + ox, z / 210) > -0.05 + h / 900;
        },
      }),
      // garden firs between the houses, lit by whatever stands near them
      scatterTrees({
        atmo, geometry: snowFir(rng, noise, treeLight, { tiers: 8, teeth: 11, wide: 0.31 }), count: 46, rng, area: [-70, 70, -80, 84], heightAt: groundAt, minScale: 4, maxScale: 9.5,
        accept: (x, z) => clear(x, z, 1.6) && streetMask(x, z) === 0 && Math.abs(x - street(z)) > 7,
        shade: (x, z) => 1 + 1.1 * Math.min(1.4, lamplight(lamps, x, groundAt(x, z) + 2.5, z, 0, 0.5, 0.5, glow)[0]),
      }),
    );
    const hero = new THREE.Mesh(snowFir(rng, noise, treeLight, { tiers: 12, teeth: 17, wide: 0.36 }), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, color: new THREE.Color(2.5, 1.75, 1.25) }), atmo));
    hero.position.set(squareAt.x, treeY - 0.3, squareAt.z);
    hero.scale.setScalar(treeH);
    scene.add(hero);

    // A few villagers on their way home, each in a small pool of lantern light.
    const walkers = [];
    const poolMat = new THREE.ShaderMaterial({
      name: 'LanternPool',
      uniforms: { uC: { value: new THREE.Color(...lin(LAMP, 0.55)) } },
      vertexShader: 'varying vec2 vP;\nvoid main() { vP = position.xz / 2.6; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 uC;\nvarying vec2 vP;\nvoid main() { float k = max(1.0 - length(vP), 0.0); gl_FragColor = vec4(uC * k * k, 1.0); }',
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    [['#8a2c34', '#e8d8b0', 62, 1, 1.3], ['#2c4a78', '#c03a34', 60.6, 1, 0.2], ['#4a3a5c', '#5a9a7a', 26, -1, -1.2]].forEach(([coat, hat, z0, way, off]) => {
      const who = new THREE.Mesh(walkerGeometry(lin(coat), lin(hat), treeLight), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo));
      const lantern = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.06, 0.2, 6), withAtmosphere(new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin('#ffc070', 7)) }), atmo));
      lantern.position.set(0.46, 0.68, 0.12);
      who.add(lantern);
      const pool = new THREE.Mesh(new THREE.CircleGeometry(2.6, 24).rotateX(-Math.PI / 2), poolMat);
      pool.position.set(0.3, 0.12, 0.1);
      pool.renderOrder = 3;
      who.add(pool);
      scene.add(who);
      walkers.push({ who, z0, way, off });
    });
    addUpdater((t) => {
      for (const w of walkers) {
        // up the lane and out of sight behind the houses, then round again
        const q = (t * 0.62 + 40) % 90;
        const z = w.z0 - w.way * (q - 40);
        const x = street(z) + w.off;
        const step = t * 5.2 + w.z0;
        w.who.position.set(x, groundAt(x, z) + 0.03 + Math.abs(Math.sin(step)) * 0.045, z);
        w.who.scale.setScalar(1.08 * smoothstep(0, 2, q) * smoothstep(90, 87, q) + 0.001);
        w.who.rotation.set(0, Math.atan2(-w.way * (street(z + 0.5) - street(z - 0.5)), -w.way), Math.sin(step) * 0.03);
      }
    });

    const lights = lightPoints(atmo, v.bulbs);
    scene.add(lights.object);
    const smokeCol = mix3(sky, [0.2, 0.19, 0.2], 0.5).map((k) => k * 1.5);
    scene.add(createSmoke(atmo, v.chimneys.filter((_, i) => i % 5 !== 3), rng, smokeCol, lights.uScale));

    const flakes = createParticles({
      rng, count: 3600, box: [90, 60, 90], color: ['#dfe8ff', 0.75], size: 0.13, velocity: [0.5, -1.25, 0.2], sway: 0.8, additive: false, opacity: 0.85,
    });
    flakes.object.material.vertexShader = flakes.object.material.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(3.0, 9.0, dist)');
    scene.add(flakes.object);
    addUpdater(flakes.update);
    addUpdater((t, camera, h) => {
      lights.uScale.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
    });

    return {
      post: {
        exposure: P.exposure,
        bloom: [0.42, 0.6, 1.0],
        vignette: 0.42,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.017) * 13 + side * 2;
        const z = 98 + Math.sin(t * 0.011) * 8;
        pos.set(x, near.heightAt(x, z) + 9.5, z);
        target.set(street(0) * 0.3 + Math.sin(t * 0.013) * 5, 15, -10);
      },
    };
  },
};
