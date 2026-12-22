import * as THREE from 'three';
import { clamp, fbm2, lerp, smoothstep } from '../util.js';

// A valley cut and folded out of paper, standing on a table under one warm lamp. Every sheet is real
// geometry with thickness and a pale cut edge. The lamp's shadow map stores how far each sheet stands
// forward, so shadows can be crisp where two sheets touch and soft where there is a gap.
const PALETTES = [
  {
    // spring morning
    sky: ['#fff6cf', '#ffe9b4', '#ffd9bd', '#ffe8dc', '#d9f3e6', '#aee6d8'],
    sun: ['#ff8f6e', '#ffc45c'], mountains: ['#9bd8d2', '#f9b9a4'], cap: '#fffaf0',
    hills: ['#d8efb0', '#b4e2a0', '#8ed5a0', '#6fcca4', '#53bd9f', '#38a996'], lift: '#f4f7c4',
    river: ['#d4f1f4', '#a5e0ee', '#74cbe6', '#48b1da'], foam: '#ffffff',
    trees: ['#58b98c', '#8fd08a', '#f59a86', '#f7c667', '#2f9f8c', '#ffd7c9'], trunk: '#b98a62',
    walls: ['#fffaf0', '#fff0d2', '#ffe3d6'], roofs: ['#f47c62', '#f6b14c', '#3fa9a0'], window: '#ffd766',
    accent: ['#f2654f', '#ffc857', '#2f9f9a'], cloud: '#ffffff', bird: ['#ffffff', '#ff9d86', '#ffd36b'], flower: ['#ff8f7c', '#ffd15c', '#ffffff'],
    key: ['#fff2de', 0.66], fill: ['#f3e9e6', 0.5], lamp: ['#ffe2a0', 0.25], glow: 0, lit: 0.95, dusk: '#ffe6df',
  },
  {
    // deep sea-blue and white, one spot of gold
    sky: ['#ffffff', '#f0f7fb', '#d8eaf5', '#b5d6ec', '#86bbdf', '#5a9ccd'],
    sun: ['#ffd05a', '#fff0b8'], mountains: ['#7db3da', '#dfeef8'], cap: '#ffffff',
    hills: ['#e6f2fa', '#bcdaee', '#8dbfe2', '#5b9bcd', '#3578b3', '#1d5a96'], lift: '#ffffff',
    river: ['#ffffff', '#deedf8', '#bcdaef', '#97c5e5'], foam: '#ffffff',
    trees: ['#ffffff', '#cfe5f3', '#6fabd6', '#2f74b0', '#e9f4fb', '#1b5590'], trunk: '#e4eef5',
    walls: ['#ffffff', '#eef6fb', '#dcebf6'], roofs: ['#1f5f9d', '#3c86c2', '#154a82'], window: '#ffcf57',
    accent: ['#e9523f', '#ffc94f', '#ffffff'], cloud: '#ffffff', bird: ['#ffffff', '#ffffff', '#ffd05a'], flower: ['#ffffff', '#bfe0f3', '#ffd05a'],
    key: ['#fff3e2', 0.64], fill: ['#d8e8f8', 0.48], lamp: ['#fff0c8', 0.18], glow: 0, lit: 0.95, dusk: '#cfe2fa',
  },
  {
    // autumn in craft paper, orange and teal
    sky: ['#fff1d2', '#fbe2b8', '#f3cf9c', '#e8bb82', '#cfe0d2', '#8fc7bf'],
    sun: ['#f2762e', '#ffb648'], mountains: ['#4fa39f', '#c98d55'], cap: '#fff4e0',
    hills: ['#efcf98', '#e6ae62', '#dd8a3f', '#c76a35', '#a24f30', '#7b3d2c'], lift: '#f8dfae',
    river: ['#a6d8d0', '#66bab4', '#349a9a', '#1f7d82'], foam: '#f3f6e8',
    trees: ['#f08a2f', '#d9572b', '#f6b84a', '#2f8f8c', '#b5442a', '#f3d27e'], trunk: '#7d5236',
    walls: ['#fff2da', '#f4dcb4', '#e9c795'], roofs: ['#1f7f84', '#c14f2c', '#8a4a30'], window: '#ffd769',
    accent: ['#1f8a8c', '#f2a03a', '#d8502b'], cloud: '#fff8ea', bird: ['#fff8ea', '#2f9b98', '#f2a03a'], flower: ['#f6b84a', '#fff2da', '#e4632f'],
    key: ['#ffecd0', 0.67], fill: ['#f0e2d6', 0.47], lamp: ['#ffd896', 0.25], glow: 0, lit: 0.95, dusk: '#ffdcc0',
  },
  {
    // the same box after dark: the room lamp is off and small lights hide behind every sheet
    sky: ['#fff2bd', '#ffd27a', '#ffa75e', '#63b7b4', '#2b85a0', '#175a86'],
    sun: ['#ff9a52', '#ffd884'], mountains: ['#1c6c8c', '#2a8a9e'], cap: '#a6e4dc',
    hills: ['#5cc0b0', '#3aa6a6', '#2288a0', '#176a92', '#114d7c', '#0d3560'], lift: '#9fe0c4',
    river: ['#8fe0da', '#4fc0cc', '#2a98ba', '#1b74a4'], foam: '#dcfaf0',
    trees: ['#49b7a4', '#ffb066', '#2a8ea6', '#ff8a6a', '#1c6f98', '#ffd98c'], trunk: '#2b5f80',
    walls: ['#ffe9c4', '#ffd9a6', '#c8ecdf'], roofs: ['#e8694f', '#1f7c9a', '#f2a24e'], window: '#fff0a8',
    accent: ['#ff7d5a', '#ffd36b', '#58c9c0'], cloud: '#bdeae4', bird: ['#fff4d8', '#ffc27a', '#a8efe0'], flower: ['#ffb27a', '#ffe08a', '#8fe6d6'],
    key: ['#a9c8ff', 0.13], fill: ['#8fb2e4', 0.2], lamp: ['#ffcf7a', 0.6], glow: 2.0, lit: 1.0, dusk: '#ffffff',
  },
];

const colour = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const mixed = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

// ---------------------------------------------------------------------------------------------
// Scissors and glue. A kit collects cut shapes into one mesh.

const FACE = 0;
const EDGE = 1; // the cut through the card, where its pale core shows
const LIT = 2; // tissue with a light behind it
const THREAD = 3; // too fine to throw a shadow

function createKit(core) {
  const pos = [];
  const nor = [];
  const col = [];
  const tex = []; // place on the sheet, distance to the cut edge, kind
  const move = []; // sliding: reach, speed, phase; and which wing this is
  let M = new THREE.Matrix4();
  let N = new THREE.Matrix3();
  let shift = [0, 0];
  let slide = [0, 0, 0];
  let wing = 0;
  const v = new THREE.Vector3();
  const vert = (p, n, c, u, w, d, kind) => {
    v.set(p[0], p[1], p[2]).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(n[0], n[1], n[2]).applyMatrix3(N).normalize();
    nor.push(v.x, v.y, v.z);
    col.push(c[0], c[1], c[2]);
    tex.push(u + shift[0], w + shift[1], d, kind);
    move.push(slide[0], slide[1], slide[2], wing);
  };
  const cross = (a, b, c) => {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [wx, wy, wz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    const l = Math.hypot(...n) || 1;
    return n.map((q) => q / l);
  };
  const api = {
    // every piece is cut from a different part of the sheet
    place(m, rng) {
      M = m ?? new THREE.Matrix4();
      N = new THREE.Matrix3().getNormalMatrix(M);
      if (rng) shift = [rng.next() * 40, rng.next() * 40];
      return api;
    },
    at: (x, y, z, ry = 0, rz = 0, s = 1, rng) => api.place(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, rz, 'YXZ')), new THREE.Vector3(s, s, s)), rng),
    sliding(reach, speed, phase) {
      slide = [reach, speed, phase];
    },
    flapping(side) {
      wing = side;
    },
    tri(a, b, c, color, kind = FACE) {
      const n = cross(a, b, c);
      for (const p of [a, b, c]) vert(p, n, color, p[0] + p[2], p[1], 1, kind);
    },
    quad(a, b, c, d, color, kind = FACE) {
      const n = cross(a, b, c);
      for (const p of [a, b, c, a, c, d]) vert(p, n, color, p[0] + p[2], p[1], 1, kind);
    },
    // a flat shape: contour counter-clockwise from the front, z of its face, thickness
    cut(contour, z, th, color, { holes = [], kind = FACE, edge = core } = {}) {
      const toV2 = (l) => l.map(([x, y]) => new THREE.Vector2(x, y));
      const faces = THREE.ShapeUtils.triangulateShape(toV2(contour), holes.map(toV2));
      const all = contour.concat(...holes);
      for (const f of faces) for (const i of f) vert([all[i][0], all[i][1], z], [0, 0, 1], color, all[i][0], all[i][1], 1, kind);
      if (th > 0) for (const loop of [contour, ...holes]) api.wall(loop, z, th, edge, true);
    },
    wall(loop, z, th, color, closed) {
      const n = loop.length;
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const a = loop[i];
        const b = loop[(i + 1) % n];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l < 1e-5) continue;
        const nn = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l, 0.25];
        const c = [[a[0], a[1], z], [a[0], a[1], z - th], [b[0], b[1], z - th], [b[0], b[1], z]];
        for (const q of [0, 1, 2, 0, 2, 3]) vert(c[q], nn, color, c[q][0], c[q][1] + c[q][2], 1, EDGE);
      }
    },
    // a hill or a wave: everything under a profile. It bellies a little, as card does on its own weight.
    strip(x0, x1, n, top, bottom, z, th, color, belly = 0) {
      const rows = 4;
      const grid = [];
      for (let i = 0; i <= n; i++) {
        const x = lerp(x0, x1, i / n);
        const y1 = top(x);
        const column = [];
        for (let j = 0; j <= rows; j++) {
          const y = lerp(y1, bottom, Math.pow(j / rows, 1.6));
          column.push([x, y, z + belly * Math.sin(x * 0.31 + z) * Math.exp(-(y1 - y) * 0.35), y1 - y]);
        }
        grid.push(column);
      }
      const normal = (i, j) => {
        const a = grid[Math.max(i - 1, 0)][j];
        const b = grid[Math.min(i + 1, n)][j];
        const c = grid[i][Math.min(j + 1, rows)];
        const d = grid[i][Math.max(j - 1, 0)];
        return [-(b[2] - a[2]) / (b[0] - a[0]), -(d[2] - c[2]) / Math.max(d[1] - c[1], 0.01), 1];
      };
      const edge = [];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < rows; j++) {
          for (const [a, b] of [[i, j + 1], [i + 1, j + 1], [i + 1, j], [i, j + 1], [i + 1, j], [i, j]]) {
            const p = grid[a][b];
            vert(p, normal(a, b), color, p[0], p[1], p[3], FACE);
          }
        }
      }
      for (let i = n; i >= 0; i--) edge.push(grid[i][0]);
      for (let i = 0; i < n; i++) {
        const [a, b] = [edge[i], edge[i + 1]];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const nn = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l, 0.25];
        const c = [a, [a[0], a[1], a[2] - th], [b[0], b[1], b[2] - th], b];
        for (const q of [0, 1, 2, 0, 2, 3]) vert(c[q], nn, core, c[q][0], c[q][1] + c[q][2], 1, EDGE);
      }
    },
    // a shape creased down its middle: rows of [half width, y] from the bottom up
    creased(rows, angle, color, { th = 0.05, z = 0 } = {}) {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      for (const side of [-1, 1]) {
        const n = [side * s, 0, c];
        const p = ([w, y], out) => [side * w * c * out, y, z - w * s * out];
        for (let i = 0; i < rows.length - 1; i++) {
          const [a, b] = [rows[i], rows[i + 1]];
          const q = [p(a, 0), p(a, 1), p(b, 1), p(b, 0)];
          for (const k of side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) vert(q[k], n, color, q[k][0] * 1.2, q[k][1], k === 0 || k === 3 ? 0.3 : 0.0, FACE);
          const e = [q[1], q[2]].map((o) => [o[0] - n[0] * th, o[1], o[2] - n[2] * th]);
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (l < 1e-5) continue;
          const en = [(side * (b[1] - a[1])) / l, -(b[0] - a[0]) / l, 0.2];
          const w = [q[1], e[0], e[1], q[2]];
          for (const k of [0, 1, 2, 0, 2, 3]) vert(w[k], en, core, w[k][0], w[k][1], 1, EDGE);
        }
      }
    },
    geometry() {
      // front sheets first, so everything they hide is thrown out before it is shaded
      const tris = Array.from({ length: pos.length / 9 }, (_, i) => i);
      const depth = tris.map((i) => pos[i * 9 + 2] + pos[i * 9 + 5] + pos[i * 9 + 8]);
      tris.sort((a, b) => depth[b] - depth[a]);
      const g = new THREE.BufferGeometry();
      const set = (name, list, n) => {
        const out = new Float32Array(list.length);
        const w = n * 3;
        tris.forEach((from, to) => {
          for (let k = 0; k < w; k++) out[to * w + k] = list[from * w + k];
        });
        g.setAttribute(name, new THREE.BufferAttribute(out, n));
      };
      set('position', pos, 3);
      set('normal', nor, 3);
      set('color', col, 3);
      set('aTex', tex, 4);
      set('aMove', move, 4);
      return g;
    },
  };
  return api;
}

// ---------------------------------------------------------------------------------------------
// The lamp. It stands up and to the left, in front of the box. Points on one ray share x - kx z and
// y - ky z, so the map is a plain sheared view from the front, and what it stores is z.

const LAMP = [-0.5, 0.78];
const MAP = 1536;
const BACK = -46; // nothing stands behind this

const MOVE_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec4 uFlap; // wing angle at the shoulder, and how it grows towards the tip
  attribute vec4 aMove;
  vec3 moved(vec3 p, inout vec3 n) {
    p.x += aMove.x * sin(uTime * aMove.y + aMove.z);
    p.y += aMove.x * 0.1 * sin(uTime * aMove.y * 1.7 + aMove.z * 2.0);
    if (aMove.w != 0.0) {
      float o = abs(p.z);
      float a = uFlap.x + uFlap.y * o;
      p = vec3(p.x, p.y + o * sin(a), sign(p.z) * o * cos(a));
      n = normalize(vec3(n.x, n.y * cos(a) + 1e-4, n.z * cos(a) - aMove.w * n.y * sin(a)));
    }
    return p;
  }`;

function createLamp(renderer, halfWidth, size) {
  const target = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.HalfFloatType,
    format: THREE.RedFormat,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapNearestFilter,
  });
  const box = { value: new THREE.Vector4(-0.34 * halfWidth, 30, halfWidth, 41) };
  const casters = new THREE.Scene();
  const materials = [];
  const camera = new THREE.Camera();
  const keep = new THREE.Color();
  return {
    target,
    box,
    // one stand-in per mesh, sharing its geometry and its place
    add(mesh) {
      const u = mesh.material.uniforms;
      const material = new THREE.ShaderMaterial({
        name: 'PaperShadow',
        uniforms: { uTime: u.uTime, uFlap: u.uFlap, uBox: box },
        vertexShader: MOVE_GLSL + /* glsl */ `
          uniform vec4 uBox;
          attribute vec4 aTex;
          varying float vZ;
          void main() {
            vec3 n = vec3(0.0, 0.0, 1.0);
            vec3 p = (modelMatrix * vec4(moved(position, n), 1.0)).xyz;
            vZ = p.z;
            vec2 q = (p.xy - vec2(${LAMP.map((k) => k.toFixed(3)).join(', ')}) * p.z - uBox.xy) / uBox.zw;
            gl_Position = vec4(q, aTex.w > 2.5 ? 9.0 : -(p.z + 18.0) / 40.0, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying float vZ;
          void main() { gl_FragColor = vec4(vZ, 0.0, 0.0, 1.0); }`,
        side: THREE.DoubleSide,
      });
      materials.push(material);
      const c = new THREE.Mesh(mesh.geometry, material);
      c.frustumCulled = false;
      c.matrixAutoUpdate = false;
      c.matrixWorldAutoUpdate = false;
      c.matrixWorld = mesh.matrixWorld;
      casters.add(c);
      return c;
    },
    render() {
      const before = renderer.getRenderTarget();
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(keep);
      renderer.setRenderTarget(target);
      renderer.setClearColor(new THREE.Color(BACK, 0, 0), 1);
      renderer.clear();
      renderer.render(casters, camera);
      renderer.setClearColor(keep, alpha);
      renderer.setRenderTarget(before);
    },
    dispose() {
      target.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

// Card: r = fibres and tooth, g and b = its slope, a = cloudy unevenness. Tiles.
function createCard(rng) {
  const N = 512;
  const h = new Float32Array(N * N);
  const layer = (cells, gain, into) => {
    const g = Float32Array.from({ length: cells * cells }, () => rng.next());
    const step = cells / N;
    for (let y = 0; y < N; y++) {
      const j = Math.floor(y * step);
      const v = smoothstep(0, 1, y * step - j);
      const r0 = (j % cells) * cells;
      const r1 = ((j + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const i = Math.floor(x * step);
        const u = smoothstep(0, 1, x * step - i);
        const k = (i + 1) % cells;
        into[y * N + x] += gain * (lerp(lerp(g[r0 + i], g[r0 + k], u), lerp(g[r1 + i], g[r1 + k], u), v) - 0.5);
      }
    }
  };
  layer(256, 0.34, h);
  layer(128, 0.26, h);
  layer(48, 0.2, h);
  const cloud = new Float32Array(N * N);
  layer(5, 0.6, cloud);
  layer(12, 0.4, cloud);
  for (let i = 0; i < 1300; i++) {
    let x = rng.next() * N;
    let y = rng.next() * N;
    let a = rng.next() * Math.PI * 2;
    const bend = rng.range(-0.05, 0.05);
    const k = rng.range(-0.2, 0.3);
    const l = rng.range(14, 60);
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
      const dx = h[y * N + ((x + 1) & (N - 1))] - h[i];
      const dy = h[((y + 1) & (N - 1)) * N + x] - h[i];
      data[i * 4] = 255 * clamp(h[i] + 0.5, 0, 1);
      data[i * 4 + 1] = 255 * clamp(dx + 0.5, 0, 1);
      data[i * 4 + 2] = 255 * clamp(dy + 0.5, 0, 1);
      data[i * 4 + 3] = 255 * clamp(cloud[i] + 0.5, 0, 1);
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

// Colours are worked out as you will see them and then put through the tone curve backwards, so pastel
// card stays pastel.
const UNTONE_GLSL = /* glsl */ `
  vec3 untone(vec3 c) {
    const mat3 outInv = mat3(0.643038, 0.059269, 0.005962, 0.311187, 0.931436, 0.063929, 0.045775, 0.009295, 0.930118);
    const mat3 inInv = mat3(1.764741, -0.147028, -0.036337, -0.675778, 1.160252, -0.162436, -0.088963, -0.013224, 1.198773);
    vec3 y = clamp(outInv * c, 0.0, 0.94);
    vec3 a = 1.0 - 0.983729 * y;
    vec3 b = 0.0245786 - 0.432951 * y;
    vec3 v = (-b + sqrt(b * b + 4.0 * a * (0.000090537 + 0.238081 * y))) / (2.0 * a);
    return max(inInv * v, 0.0) * 0.6;
  }`;

const PAPER_VS = MOVE_GLSL + /* glsl */ `
  attribute vec4 aTex;
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec3 vCol;
  varying vec4 vTex;
  void main() {
    vec3 n = normal;
    vec3 p = moved(position, n);
    vec4 w = modelMatrix * vec4(p, 1.0);
    vWorld = w.xyz;
    vN = mat3(modelMatrix) * n;
    vCol = color;
    vTex = aTex;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const PAPER_FS = UNTONE_GLSL + /* glsl */ `
  uniform sampler2D uMap;
  uniform sampler2D uCard;
  uniform vec4 uBox;
  uniform float uTexel;    // one map texel, in scene units
  uniform vec3 uKey;
  uniform vec3 uFill;
  uniform vec3 uLamp;      // the light behind the sun
  uniform vec3 uLampAt;    // where it is, and how far it reaches
  uniform vec3 uDusk;     // what colour the shadows lean to
  uniform float uGlow;
  uniform float uLit;
  varying vec3 vWorld;
  varying vec3 vN;
  varying vec3 vCol;
  varying vec4 vTex;
  const vec2 LAMP = vec2(${LAMP.map((k) => k.toFixed(3)).join(', ')});

  // five places spread over a disc; the last four ring its centre
  const vec2 SPOT[5] = vec2[5](vec2(0.05, 0.02), vec2(-0.55, 0.42), vec2(-0.12, -0.72), vec2(0.62, 0.24), vec2(0.18, 0.8));
  // how far forward the nearest sheet stands, averaged over a patch: lodOf(patch size) picks the level
  float standing(vec2 at, float lod) { return textureLod(uMap, at, lod).r; }
  float lodOf(float r) { return max(log2(r / uTexel) + 0.3, 0.0); }

  void main() {
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    float kind = vTex.w;
    vec4 card = texture2D(uCard, vTex.xy * 0.13);
    vec4 broad = texture2D(uCard, vTex.xy * 0.021 + 0.4);
    float fine = 1.0 - smoothstep(26.0, 66.0, length(cameraPosition - vWorld)); // tooth melts away with distance
    n.xy -= (card.gb - 0.5) * (0.35 + 0.35 * fine) + (broad.gb - 0.5) * 0.3;
    n = normalize(n);

    // --- shadows: look for what stands in front, then blur by how far in front it stands
    vec2 units = 0.5 / uBox.zw;
    vec2 q = (vWorld.xy - LAMP * vWorld.z - uBox.xy) * units + 0.5;
    float z = vWorld.z + 0.1;
    float gap = 0.0;
    float least = 99.0;
    // nothing but this same flat sheet for some way round: no shadow to look for
    bool open = abs(standing(q, lodOf(1.4)) + 0.1 - z) < 0.025;
    float lod = lodOf(0.45);
    for (int i = 0; i < 4 && !open; i++) {
      float s = standing(q + SPOT[i + 1] * 1.05 * units, lod) - z;
      gap = max(gap, s);
      least = min(least, s);
    }
    float shade = 0.0;
    if (gap > 0.06) {
      gap = max(gap, 0.12);
      bool deep = least > 0.93 * gap; // the same sheet all round: full shadow, nothing to blur
      if (deep) shade = 1.0;
      float r = clamp(gap * 0.17, uTexel * 1.2, 0.7);
      lod = lodOf(r * 0.8);
      for (int i = 0; i < 5 && !deep; i++) shade += 0.2 * clamp((standing(q + SPOT[i] * r * units, lod) - z) / gap, 0.0, 1.0);
      shade = smoothstep(0.02, 0.98, shade);
      shade *= 0.9 - 0.72 * smoothstep(1.8, 8.5, gap); // the lamp is wide: far shadows thin out
    }
    // --- a sheet close in front also shuts out the light of the room
    float near = 0.0;
    if (!open) {
      float d = standing(q + LAMP * 0.35 * units, lodOf(2.0)) - z;
      near = clamp(d * 0.5, 0.0, 1.0) * (1.0 - smoothstep(3.0, 6.5, d));
    }

    vec3 L = normalize(vec3(LAMP, 1.0));
    float face = clamp(dot(n, L) / L.z, 0.0, 1.35);
    vec3 paper = vCol * (1.0 + (card.r - 0.5) * (0.1 + 0.12 * fine) + (broad.a - 0.5) * 0.1);
    vec3 light = uKey * face * (1.0 - shade) + uFill * (1.0 - 0.55 * near) * (0.82 + 0.18 * n.y);
    if (kind > 0.5) light = max(light, vec3(0.58) * uFill / max(max(uFill.r, uFill.g), uFill.b) * min(uFill.g * 3.0, 1.0)); // the core is white all through
    vec3 col = paper * light;
    // light bounces between coloured sheets, so their shadows are richer, not greyer
    col = mix(col, col * (0.5 + 0.72 * paper / max(max(paper.r, paper.g), max(paper.b, 0.05))), 0.8 * shade);
    col *= mix(vec3(1.0), uDusk, shade);

    if (kind < 0.5) {
      // the lip of the cut catches the light
      col *= 1.0 + 0.16 * (1.0 - smoothstep(0.0, 0.09, vTex.z)) * (1.0 - 0.7 * shade);
      // the sun's own lamp shines through the thin sheets round it
      float away = length((vWorld.xy - uLampAt.xy) * vec2(1.0, 1.1)) / uLampAt.z;
      float through = exp(-away * away) * smoothstep(-24.0, -31.0, vWorld.z);
      col += paper * uLamp * through * (0.75 + 0.5 * card.r);
      // after dark: strips of light hidden behind the sheet in front wash up this one
      col += paper * uGlow * (0.11 + 0.62 * near * (0.35 + 0.65 * near) + 0.17 * smoothstep(0.1, 1.4, vTex.z)) * (0.8 + 0.4 * card.r);
    } else if (kind > 1.5 && kind < 2.5) {
      col = mix(col, vCol * (0.8 + 0.4 * card.r), uLit);
    }
    // ease into white, so a lit sheet never clips flat
    vec3 over = max(col - 0.72, 0.0);
    col = min(col, 0.72) + 0.24 * (1.0 - exp(-over / 0.24));
    gl_FragColor = vec4(untone(max(col, 0.0)), 1.0);
  }`;

// ---------------------------------------------------------------------------------------------
// Shapes

const circle = (cx, cy, r, n, from = 0, sweep = Math.PI * 2) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos(from + (sweep * i) / n), cy + r * Math.sin(from + (sweep * i) / n)]);

// A cloud: the outline of a row of discs on a flat base.
function cloudShape(rng, wide) {
  const discs = [];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1);
    const r = wide * (0.13 + 0.13 * Math.sin(Math.PI * (0.12 + 0.76 * k)) * rng.range(0.8, 1.25));
    discs.push([lerp(-0.5, 0.5, k) * wide * 0.82, r * 0.35, r]);
  }
  const top = [];
  const left = discs[0][0] - discs[0][2];
  const right = discs[n - 1][0] + discs[n - 1][2];
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const x = lerp(right, left, 0.5 - 0.5 * Math.cos((Math.PI * i) / steps));
    let y = 0;
    for (const [cx, cy, r] of discs) if (Math.abs(x - cx) < r) y = Math.max(y, cy + Math.sqrt(r * r - (x - cx) * (x - cx)));
    top.push([x, y]);
  }
  const under = [];
  for (let i = 1; i < 14; i++) under.push([lerp(left, right, i / 14), -0.05 * wide * Math.sin((Math.PI * i) / 14)]);
  return top.concat(under);
}

function addTree(kit, rng, P, kind, h, color) {
  const fold = rng.range(0.42, 0.58);
  const trunk = colour(P.trunk);
  kit.creased([[h * 0.035, -0.2 * h], [h * 0.035, h * 0.3]], fold, trunk, { th: 0.04, z: -0.03 });
  const rows = [];
  if (kind === 0) {
    // fir: three tiers
    for (let i = 0; i < 3; i++) {
      const y = h * (0.16 + 0.25 * i);
      const w = h * (0.27 - 0.065 * i);
      rows.push([w * (i ? 0.52 : 0.02), y], [w, y + 0.012 * h], [w * 0.34, y + h * 0.28]);
    }
    rows.push([0.0, h]);
  } else {
    // round, drop or poplar
    const [w, y0, power] = [null, [0.3, 0.24, 1], [0.24, 0.18, 0.7], [0.13, 0.12, 0.8]][kind];
    for (let i = 0; i <= 18; i++) {
      const a = (Math.PI * i) / 18;
      const s = Math.sin(a);
      rows.push([h * w * (kind === 1 ? s : s * Math.pow(Math.cos(a * 0.5) + 0.02, 1 - power) * 1.12), h * (y0 + (1 - y0) * (0.5 - 0.5 * Math.cos(a)))]);
    }
  }
  kit.creased(rows, fold, color);
}

// A folded house: gabled front, one side wall and a roof that overhangs.
function addHouse(kit, rng, P, w, h) {
  const wall = colour(rng.pick(P.walls));
  const roof = colour(rng.pick(P.roofs));
  const lit = colour(P.window);
  const d = w * rng.range(1.1, 1.5);
  const g = h + w * 0.48;
  const front = [[-w / 2, 0], [w / 2, 0], [w / 2, h], [0, g], [-w / 2, h]];
  const pane = (x, y, a, b) => [[x, y], [x, y + b], [x + a, y + b], [x + a, y]]; // clockwise: a hole
  const holes = [pane(-w * 0.3, h * 0.42, w * 0.2, h * 0.32), pane(w * 0.1, h * 0.42, w * 0.2, h * 0.32), pane(-w * 0.09, h * 0.98, w * 0.18, w * 0.17)];
  kit.cut(front, 0, 0.05, wall, { holes });
  for (const o of holes) kit.quad([o[0][0], o[0][1], -0.05], [o[3][0], o[3][1], -0.05], [o[2][0], o[2][1], -0.05], [o[1][0], o[1][1], -0.05], lit, LIT);
  kit.cut([[-w * 0.08, 0], [w * 0.1, 0], [w * 0.1, h * 0.36], [w * 0.01, h * 0.43], [-w * 0.08, h * 0.36]], 0.03, 0.03, roof);
  for (const s of [-1, 1]) {
    const x = (s * w) / 2;
    const q = [[x, 0, 0], [x, 0, -d], [x, h, -d], [x, h, 0]];
    kit.quad(...(s > 0 ? q : q.reverse()), wall);
    for (const k of [0.3, 0.68]) {
      const e = x + s * 0.01;
      const r = [[e, h * 0.4, -d * (k - 0.1)], [e, h * 0.4, -d * (k + 0.1)], [e, h * 0.76, -d * (k + 0.1)], [e, h * 0.76, -d * (k - 0.1)]];
      kit.quad(...(s > 0 ? r : r.reverse()), lit, LIT);
    }
    // roof leaf with its thickness
    const over = 0.16 * w;
    const slope = (g - h) / (w / 2);
    const ex = x + s * over;
    const ey = h - over * slope;
    const t = 0.06;
    const top = [[0, g + t, over], [ex, ey + t, over], [ex, ey + t, -d - over], [0, g + t, -d - over]];
    kit.quad(...(s > 0 ? top : top.reverse()), roof);
    const lip = [[0, g, over], [ex, ey, over], [ex, ey + t, over], [0, g + t, over]];
    kit.quad(...(s > 0 ? lip : lip.reverse()), colour(P.cap), EDGE);
  }
  const c = w * 0.09;
  kit.cut([[w * 0.2 - c, h], [w * 0.2 + c, h], [w * 0.2 + c, g + 0.12 * w], [w * 0.2 - c, g + 0.12 * w]], -d * 0.4, 0.12, wall);
}

// A sheep: a scalloped fleece on four strips, with its head down in the grass.
function addSheep(kit, s, turn) {
  const dark = colour('#4b4650');
  for (const x of [-0.42, -0.2, 0.22, 0.42]) kit.cut([[x - 0.05, -0.35], [x + 0.05, -0.35], [x + 0.05, 0.3], [x - 0.05, 0.3]].map(([a, b]) => [a * s, b * s]), -0.02, 0.03, dark);
  const fleece = circle(0, 0, 1, 72).map(([x, y], i) => {
    const k = 0.86 + 0.14 * Math.abs(Math.sin((i / 72) * Math.PI * 9));
    return [x * k * 0.66 * s, (y * k * 0.44 + 0.46) * s];
  });
  kit.cut(fleece, 0.05, 0.08, colour('#ffffff'));
  kit.cut(circle(0, 0, 1, 20).map(([x, y]) => [(turn * 0.68 + x * 0.17) * s, (0.5 + y * 0.23) * s]), 0.14, 0.05, dark);
}

// A tuft: a few pointed blades cut from one scrap.
function addTuft(kit, rng, s, color) {
  const n = 5;
  const pts = [[-0.5 * s, -0.3 * s], [0.5 * s, -0.3 * s]];
  for (let i = n - 1; i >= 0; i--) {
    const x = ((i + 0.5) / n - 0.5) * s;
    pts.push([x + 0.1 * s, 0], [x * 1.5, s * rng.range(0.55, 1) * (1 - Math.abs(x / s))], [x - 0.1 * s, 0]);
  }
  kit.cut(pts, 0, 0.04, color);
}

// A crane folded from one square: pointed body, neck, tail and two creased wings (z = out).
function birdGeometry(core, color, shade) {
  const kit = createKit(core);
  const dark = mixed(color, shade, 0.22);
  for (const s of [-1, 1]) {
    const f = (...p) => kit.tri(...(s > 0 ? p : [p[0], p[2], p[1]]), color);
    f([0.34, 0, 0], [-0.34, 0, 0], [0, -0.26, s * 0.1]);
    f([0.34, 0, 0], [0.02, -0.24, s * 0.05], [0.86, 0.34, 0]);
    f([-0.34, 0, 0], [-0.98, 0.3, 0], [-0.02, -0.24, s * 0.05]);
    f([0.86, 0.34, 0], [0.78, 0.24, s * 0.03], [1.08, 0.2, 0]);
    kit.flapping(s);
    const w = (a, b, c, k) => kit.tri(...(s > 0 ? [a, b, c] : [a, c, b]), k);
    w([0.33, 0.0, s * 0.03], [-0.05, 0.03, s * 1.35], [0.02, 0.02, s * 0.03], color);
    w([0.02, 0.02, s * 0.03], [-0.05, 0.03, s * 1.35], [-0.33, 0.0, s * 0.03], dark);
    kit.flapping(0);
  }
  return kit.geometry();
}

export default {
  id: 'paper-valley',
  title: 'Paper Valley',
  subtitle: 'A whole valley cut and folded from paper, under one warm lamp',
  swatch: ['#ffd9bd', '#48b1da'],
  seed: 3,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const narrow = clamp((1.5 - camera.aspect) / 1.0, 0, 1);
    const sx = 1 - 0.42 * narrow; // tall screens see a slice, so the valley closes up
    const core = colour('#fffaf0');
    const n0 = rng.range(0, 900);
    const side = rng.sign();
    const uTime = atmo.uniforms.uTime;
    const lamp = createLamp(renderer, 54 * clamp(camera.aspect / 1.78, 0.62, 1.4), MAP);
    const sunAt = [side * -6.5 * sx, 15.5 + 1.5 * narrow];
    const shared = {
      uTime,
      uMap: { value: lamp.target.texture },
      uCard: { value: createCard(rng) },
      uBox: lamp.box,
      uTexel: { value: (2 * lamp.box.value.z) / MAP },
      uKey: { value: new THREE.Color(P.key[0]).multiplyScalar(P.key[1]) },
      uFill: { value: new THREE.Color(P.fill[0]).multiplyScalar(P.fill[1]) },
      uLamp: { value: new THREE.Color(P.lamp[0]).multiplyScalar(P.lamp[1]) },
      uLampAt: { value: new THREE.Vector3(sunAt[0], sunAt[1], 15) },
      uDusk: { value: new THREE.Color(P.dusk) },
      uGlow: { value: P.glow },
      uLit: { value: P.lit },
    };
    const still = { value: new THREE.Vector4() };
    const add = (geometry, uFlap = still) => {
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.ShaderMaterial({ name: 'Paper', uniforms: { ...shared, uFlap }, vertexShader: PAPER_VS, fragmentShader: PAPER_FS, vertexColors: true, side: THREE.DoubleSide }),
      );
      mesh.frustumCulled = false;
      scene.add(mesh);
      mesh.userData.caster = lamp.add(mesh);
      return mesh;
    };

    const kit = createKit(core);

    // --- the sky: sheets with a ragged round window, one inside the other, down to the sun
    const rings = P.sky.length;
    for (let k = 0; k < rings; k++) {
      const z = -40 + k * 2.1;
      const frame = [[-75, -30], [75, -30], [75, 60], [-75, 60]];
      const holes = [];
      if (k > 0) {
        const R = 5.6 + 5.2 * (k - 1) + 1.1 * k;
        const f = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)];
        const hole = [];
        for (let i = 0; i < 150; i++) {
          const a = (-i / 150) * Math.PI * 2;
          const r = R * (1 + 0.075 * Math.sin(3 * a + f[0]) + 0.055 * Math.sin(5 * a + f[1]) + 0.03 * Math.sin(9 * a + f[2]));
          hole.push([sunAt[0] + r * 1.12 * Math.cos(a), sunAt[1] + r * Math.sin(a)]);
        }
        holes.push(hole);
      }
      kit.at(0, 0, 0, 0, 0, 1, rng).cut(frame, z, 0.3, colour(P.sky[k]), { holes });
    }

    // --- origami mountains, each creased from its summit to the ground
    for (const [row, z, count] of [[0, -27.4, 6], [1, -25.2, 5]]) {
      const base = colour(P.mountains[row]);
      const cap = colour(P.cap);
      for (let i = 0; i < count; i++) {
        const x = (lerp(-34, 34, (i + 0.5) / count) + rng.range(-3, 3)) * lerp(1, 0.8, narrow);
        const h = rng.range(9.5, 14.5) * (row ? 0.78 : 1) * (Math.abs(x - sunAt[0]) < 7 ? 0.72 : 1);
        const w = h * rng.range(0.62, 0.8);
        const lean = rng.range(-0.25, 0.25) * w;
        kit.at(x, 0, z, 0, 0, 1, rng);
        const top = [lean, h, 0];
        const foot = [lean * 0.2 + rng.range(-0.4, 0.4), 0, 2.4];
        const pl = [-w, 0, 0];
        const pr = [w, 0, 0];
        const to = (a, b, t) => a.map((v, q) => lerp(v, b[q], t));
        const t = rng.range(0.3, 0.38);
        const [l1, m1, r1] = [to(top, pl, t), to(top, foot, t * 1.25), to(top, pr, t)];
        const [l2, r2] = [to(to(top, pl, t * 1.35), to(top, foot, t * 1.35), 0.5), to(to(top, pr, t * 0.8), to(top, foot, t * 0.8), 0.5)];
        const up = (p) => [p[0], p[1], p[2] + 0.07];
        kit.tri(pl, foot, top, base);
        kit.tri(foot, pr, top, base);
        kit.tri(...[l1, l2, top].map(up), cap);
        kit.tri(...[l2, m1, top].map(up), cap);
        kit.tri(...[m1, r2, top].map(up), cap);
        kit.tri(...[r2, r1, top].map(up), cap);
      }
    }

    // --- the valley: banks on either side, each hill three sheets deep, with the river between
    const depths = [-21.5, -18, -14.5, -10.5, -6.6, -2.8, 1.6];
    const ground = (z) => -0.6 - z * 0.075;
    const bend = (z) => side * 4.2 * sx * Math.sin(z * 0.17 + 1.2);
    const half = (z) => (2.6 + (z + 24) * 0.17) * sx;
    const hills = [];
    depths.forEach((z, k) => {
      const last = k === depths.length - 1;
      for (const s of [-1, 1]) {
        const high = (last ? 3.2 : lerp(7.4, 4.6, k / 6)) * rng.range(0.85, 1.12) * (s === side && k < 3 ? 1.25 : 1);
        const reach = rng.range(5, 8) * sx;
        const far = 14 + (24 - z) * 0.95;
        const bank = bend(z) + s * half(z);
        const profile = (x) => {
          const d = s * (x - bank);
          const rise = d > 0 ? 1 - Math.exp(-d / reach) : d / reach;
          return ground(z) - 0.7 + (high + 0.7) * rise + (0.75 * fbm2(noise, x * 0.13 + n0, z * 3 + s, 3) + 0.16 * Math.sin(x * 1.1 + z)) * smoothstep(0, 3, d);
        };
        const a = colour(P.hills[Math.min(k, 5)]);
        const lighter = mixed(colour(P.hills[Math.max(Math.min(k, 5) - 2, 0)]), colour(P.lift), k < 2 ? 0.6 : 0.12);
        const plies = [];
        for (let p = 0; p < 3; p++) {
          const off = p * rng.range(0.7, 0.95);
          const f = rng.range(0, 99);
          const top = (x) => profile(x + s * off * 0.6) - off * (1 + 0.45 * noise.noise(x * 0.21 + f, k)) - 0.05;
          plies.push(top);
          const x0 = bank - s * 1.6;
          const x1 = s * far;
          kit.at(0, 0, 0, 0, 0, 1, rng).strip(Math.min(x0, x1), Math.max(x0, x1), 90, top, -9, z + p * 0.55, 0.14, p === 1 ? lighter : p === 2 ? mixed(a, colour(P.hills[Math.min(k + 1, 5)]), 0.35) : a, 0.1);
        }
        hills.push({ z, s, k, bank, far, plies });
      }
    });

    // --- the river: strips of waves, sliding against each other
    const crest = (x, w, f) => {
      const u = x / w + f;
      const q = u - Math.floor(u) - 0.5;
      return 0.36 * (1 - 4 * q * q) + 0.05 * Math.sin(u * 2.1); // scallops, humps up
    };
    const strips = 17;
    for (let i = 0; i < strips; i++) {
      const z = lerp(-23, 2.6, i / (strips - 1));
      const c = i % 4 === 3 ? mixed(colour(P.river[1]), colour(P.foam), 0.55) : mixed(colour(P.river[Math.floor((i / strips) * 3.99)]), colour(P.river[i % 4]), 0.3);
      const wide = rng.range(1.5, 2.3);
      const f = rng.next();
      const y = ground(z) - 0.25;
      const reach = half(z) + 7;
      kit.sliding(rng.range(0.55, 0.95), rng.range(0.28, 0.4) * (i % 2 ? 1 : -1), rng.range(0, 6));
      kit.at(0, 0, 0, 0, 0, 1, rng).strip(bend(z) - reach, bend(z) + reach, 90, (x) => y + crest(x, wide, f), y - 5, z, 0.1, c, 0.04);
    }
    kit.sliding(0, 0, 0);

    // --- trees stand between the sheets of a hill, houses among them
    const onHill = (h, x, ply = 1) => h.plies[ply](x);
    for (const h of hills) {
      const open = h.k === depths.length - 1;
      const size = lerp(1.9, 2.7, h.k / 6);
      const seen = (24 - h.z) * 0.86 * lerp(1, 0.42, narrow);
      const clump = rng.range(0, 40);
      const count = open ? 5 : 17;
      for (let i = 0; i < count; i++) {
        const x = h.bank + h.s * (0.9 + (seen - 0.5) * Math.pow((i + rng.next()) / count, 0.85));
        if (noise.noise(x * 0.35 + clump, h.z) < -0.25) continue;
        const ply = rng.next() < 0.68 ? 1 : 2;
        const kind = Math.floor(rng.next() * 4);
        const tall = size * rng.range(0.7, 1.25) * (kind === 3 ? 1.2 : 1);
        kit.at(x, onHill(h, x, ply) - 0.12 * tall, h.z + (ply - 1) * 0.55 + 0.42, rng.range(-0.25, 0.25), rng.range(-0.05, 0.05), 1, rng);
        addTree(kit, rng, P, kind, tall, colour(rng.pick(P.trees)));
      }
    }
    // small things on the near slopes: tufts, single blossoms, a few sheep
    for (const h of hills) {
      if (h.k < 3) continue;
      const seen = (24 - h.z) * 0.84 * lerp(1, 0.4, narrow);
      for (let i = 0; i < 15; i++) {
        const x = h.bank + h.s * rng.range(0.3, seen);
        const ply = rng.next() < 0.5 ? 1 : 2;
        const s = rng.range(0.4, 0.75);
        kit.at(x, onHill(h, x, ply) - 0.02, h.z + (ply - 1) * 0.55 + 0.3, 0, rng.range(-0.15, 0.15), 1, rng);
        if (i % 5 === 4) {
          kit.cut([[-0.02, -0.3], [0.02, -0.3], [0.02, 0.5], [-0.02, 0.5]], 0, 0.02, colour(P.hills[4]));
          kit.cut(circle(0, 0.55, 0.2, 40).map(([a, b], q) => [a * (0.75 + 0.25 * Math.abs(Math.sin((q / 40) * Math.PI * 5))), 0.55 + (b - 0.55) * (0.75 + 0.25 * Math.abs(Math.sin((q / 40) * Math.PI * 5)))]), 0.06, 0.03, colour(rng.pick(P.flower)));
        } else addTuft(kit, rng, s, colour(rng.pick([P.hills[1], P.hills[2], P.hills[4]])));
      }
    }
    const flock = hills.find((h) => h.k === 5 && h.s === -side);
    for (let i = 0; i < 4; i++) {
      const x = flock.bank + flock.s * (1.6 + i * 1.75 + rng.range(-0.3, 0.3)) * lerp(1, 0.8, narrow);
      kit.at(x, onHill(flock, x, 2) + 0.12, flock.z + 1.0, 0, rng.range(-0.08, 0.08), 1, rng);
      addSheep(kit, rng.range(0.8, 1.05), rng.sign());
    }
    const village = (h, from, count, big) => {
      for (let i = 0; i < count; i++) {
        const w = big * rng.range(0.85, 1.15);
        const x = h.bank + h.s * (from + i * big * 1.75 + rng.range(-0.2, 0.2));
        kit.at(x, onHill(h, x, 2) - 0.25, h.z + 1.06, -h.s * rng.range(0.25, 0.6), 0, 1, rng);
        addHouse(kit, rng, P, w, w * rng.range(0.7, 1.0));
      }
    };
    const hill = (k, s) => hills.find((h) => h.k === k && h.s === s);
    village(hill(4, side), 1.4, 3, 1.35);
    village(hill(2, -side), 1.2, 4, 1.2);
    village(hill(1, side), 1.6, 3, 1.05);

    // --- a viaduct across the valley
    const railZ = -12.4;
    const deck = ground(railZ) + 4.6;
    {
      const w = 40;
      const piers = [];
      const gapw = 2.5;
      for (let x = -w + 1; x < w - 2; x += 3.1) {
        const base = ground(railZ) - 4;
        const arch = [[x, base], ...circle(x + gapw / 2, deck - 1.9, gapw / 2, 16, Math.PI, -Math.PI), [x + gapw, deck - 1.9], [x + gapw, base]];
        piers.push(arch);
      }
      const c = colour(P.walls[1]);
      kit.at(0, 0, 0, 0, 0, 1, rng).cut([[-w, ground(railZ) - 4.5], [w, ground(railZ) - 4.5], [w, deck], [-w, deck]], railZ, 0.7, c, { holes: piers, edge: mixed(c, colour(P.roofs[0]), 0.18) });
      kit.at(0, 0, 0, 0, 0, 1, rng).cut([[-w, deck - 0.34], [w, deck - 0.34], [w, deck + 0.12], [-w, deck + 0.12]], railZ + 0.2, 0.18, colour(P.roofs[0]));
    }

    // --- close to the eye: leaves and flowers
    const leaf = (x, y, z, l, turn, color) => {
      kit.at(x, y, z, rng.range(-0.3, 0.3), turn, 1, rng);
      const rows = [];
      for (let i = 0; i <= 14; i++) rows.push([l * 0.2 * Math.pow(Math.sin((Math.PI * i) / 14), 0.8) * (1.15 - 0.4 * (i / 14)), (l * i) / 14]);
      kit.creased(rows, 0.5, color, { th: 0.04 });
    };
    const flower = (x, y, z, r, color) => {
      kit.at(x, y, z, rng.range(-0.3, 0.3), rng.range(0, 1), 1, rng);
      for (const [q, back, c] of [[1, 0, color], [0.62, 0.22, mixed(color, core, 0.45)]]) {
        const ring = [];
        for (let i = 0; i < 80; i++) {
          const a = (i / 80) * Math.PI * 2;
          const k = r * q * (0.66 + 0.34 * Math.pow(Math.abs(Math.sin(a * 3)), 0.6));
          ring.push([k * Math.cos(a), k * Math.sin(a)]);
        }
        kit.cut(ring, back, 0.05, c);
      }
      kit.cut(circle(0, 0, r * 0.2, 20), 0.34, 0.08, colour(P.window));
    };
    for (const s of [-1, 1]) {
      const cx = s * lerp(12.6, 5.0, narrow);
      const greens = [P.hills[4], P.hills[5], P.trees[4], P.hills[3]];
      for (let i = 0; i < 9; i++) leaf(cx + s * rng.range(-2.2, 2.6), -4.2, 4 + rng.range(-0.6, 1.4), rng.range(3.4, 6.2), -s * rng.range(-0.55, 0.75), colour(rng.pick(greens)));
      for (let i = 0; i < 4; i++) {
        const x = cx + s * rng.range(-2.4, 1.6);
        const y = rng.range(-0.9, 1.7);
        const z = 5.2 + 0.4 * i;
        kit.at(0, 0, 0, 0, 0, 1, rng).cut([[x - 0.05, -5], [x + 0.05, -5], [x + 0.05, y], [x - 0.05, y]], z - 0.1, 0.05, colour(P.hills[4]));
        flower(x, y, z, rng.range(0.55, 0.95), colour(P.flower[i % 3]));
      }
    }
    const stage = add(kit.geometry());
    stage.renderOrder = -5;
    stage.onBeforeRender = () => lamp.render();

    // --- the sun: a pleated rosette that turns very slowly
    const rosette = createKit(core);
    {
      const [a, b] = P.sun.map(colour);
      const pleats = 44;
      const fan = (r0, r1, z, high, c) => {
        for (let i = 0; i < pleats * 2; i++) {
          const p = (j, r, up) => [r * Math.cos((j / pleats) * Math.PI), r * Math.sin((j / pleats) * Math.PI), z + (up ? high : 0)];
          const u = i % 2 === 1;
          rosette.quad(p(i, r0, u), p(i, r1, u), p(i + 1, r1, !u), p(i + 1, r0, !u), c);
        }
      };
      fan(1.7, 3.9, 0, 0.42, a);
      fan(0.7, 2.35, 0.55, 0.3, b);
      rosette.cut(circle(0, 0, 0.95, 40), 1.0, 0.12, a);
    }
    const sun = add(rosette.geometry());
    sun.position.set(sunAt[0], sunAt[1], -39.2);

    // --- clouds on threads
    const clouds = [];
    const spots = [[-0.74, 15.6, -25, 7.5], [0.2, 19.2, -29, 8.5], [0.66, 14.4, -20, 7], [-0.3, 13.2, -15, 4.6], [0.92, 17.5, -13, 6], [-1.0, 13.8, -10, 5], [0.42, 12.9, -8, 3.4]];
    for (const [u, y, z, wide] of spots) {
      const c = createKit(core);
      const w = wide * lerp(1, 0.66, narrow);
      const hang = 26 - y;
      c.at(0, -hang, 0, 0, 0, 1, rng).cut(cloudShape(rng, w), 0, 0.12, mixed(colour(P.cloud), colour(P.sky[4]), 0.24));
      c.at(w * 0.06, -hang - 0.02 * w, 0, 0, 0, 1, rng).cut(cloudShape(rng, w * 0.7), 0.4, 0.12, colour(P.cloud));
      for (const q of [-0.28, 0.3]) c.at(0, 0, 0).cut([[q * w - 0.014, -hang + 0.1 * w], [q * w + 0.014, -hang + 0.1 * w], [q * w + 0.014, 8], [q * w - 0.014, 8]], 0.06, 0, colour(P.trunk), { kind: THREAD });
      const mesh = add(c.geometry());
      // so far in front of the sky, a shadow would be a smudge with no cloud near it
      mesh.userData.caster.visible = false;
      const seen = (24 - z) * 0.79 * lerp(1, 0.3, narrow);
      mesh.position.set((u === -0.3 ? lerp(u, -0.85, narrow) : u) * side * seen, 26, z); // on a tall screen that one would cover the sun
      clouds.push({ mesh, a: rng.range(0, 6), s: rng.range(0.24, 0.36), x: mesh.position.x });
    }

    // --- the train and its smoke
    const box = (k, x0, x1, y0, y1, d, c) => {
      k.quad([x0, y0, d], [x1, y0, d], [x1, y1, d], [x0, y1, d], c);
      k.quad([x0, y1, d], [x1, y1, d], [x1, y1, -d], [x0, y1, -d], mixed(c, core, 0.3));
      k.quad([x1, y0, d], [x1, y0, -d], [x1, y1, -d], [x1, y1, d], c);
      k.quad([x0, y0, -d], [x0, y0, d], [x0, y1, d], [x0, y1, -d], c);
    };
    const t0 = createKit(core);
    {
      const [red, yellow, teal] = P.accent.map(colour);
      const lit = colour(P.window);
      const dark = colour(P.hills[5]);
      const wheel = (x, r) => t0.cut(circle(x, r, r, 18), 0.5, 0.1, dark);
      t0.at(0, 0, 0, 0, 0, 1, rng);
      box(t0, -0.2, 1.5, 0.3, 1.0, 0.36, red);
      box(t0, -1.0, -0.2, 0.3, 1.5, 0.42, red);
      box(t0, -1.12, -0.08, 1.5, 1.62, 0.5, yellow);
      t0.quad([-0.82, 0.95, 0.44], [-0.4, 0.95, 0.44], [-0.4, 1.34, 0.44], [-0.82, 1.34, 0.44], lit, LIT);
      box(t0, 1.0, 1.26, 1.0, 1.5, 0.14, dark);
      box(t0, 0.93, 1.33, 1.5, 1.6, 0.2, yellow);
      box(t0, 0.35, 0.6, 1.0, 1.18, 0.14, yellow);
      for (const [x, r] of [[-0.62, 0.3], [0.2, 0.24], [0.7, 0.24], [1.2, 0.24]]) wheel(x, r);
      for (let i = 0; i < 4; i++) {
        const x = -3.4 - i * 2.45;
        const c = [teal, yellow, red, teal][i];
        t0.at(0, 0, 0, 0, 0, 1, rng);
        box(t0, x, x + 2.1, 0.3, 1.25, 0.4, c);
        box(t0, x - 0.08, x + 2.18, 1.25, 1.37, 0.47, core);
        for (let j = 0; j < 4; j++) t0.quad([x + 0.18 + j * 0.47, 0.72, 0.42], [x + 0.5 + j * 0.47, 0.72, 0.42], [x + 0.5 + j * 0.47, 1.08, 0.42], [x + 0.18 + j * 0.47, 1.08, 0.42], lit, LIT);
        for (const q of [0.45, 1.65]) wheel(x + q, 0.24);
      }
    }
    const train = add(t0.geometry());
    train.rotation.y = side > 0 ? 0 : Math.PI;
    const puffShape = createKit(core);
    puffShape.at(0, 0, 0, 0, 0, 1, rng).cut(circle(0, 0, 1, 70).map(([x, y]) => {
      const k = 0.8 + 0.2 * Math.abs(Math.sin(Math.atan2(y, x + 1e-6) * 3.5));
      return [x * k, y * k];
    }), 0, 0.1, colour(P.cloud));
    const puffGeometry = puffShape.geometry();
    const puffs = Array.from({ length: 7 }, () => add(puffGeometry));

    // --- a folded boat on the river
    const hull = createKit(core);
    {
      const [red, yellow] = P.accent.map(colour);
      hull.at(0, 0, 0, 0, 0, 1, rng);
      hull.quad([-0.95, 0, 0.34], [0.95, 0, 0.34], [1.6, 0.78, 0], [-1.6, 0.78, 0], core);
      hull.quad([-0.95, 0, 0.34], [0.95, 0, 0.34], [0.7, 0.5, 0.42], [-0.7, 0.5, 0.42], red);
      hull.tri([-0.72, 0.42, 0.02], [0, 0.42, 0.3], [0, 1.75, 0.05], core);
      hull.tri([0, 0.42, 0.3], [0.72, 0.42, 0.02], [0, 1.75, 0.05], mixed(core, colour(P.sky[4]), 0.25));
      hull.tri([0, 1.7, 0.06], [0.55, 1.92, 0.06], [0, 2.12, 0.06], yellow);
    }
    const boat = add(hull.geometry());

    // --- birds
    const birds = Array.from({ length: 7 }, (_, i) => {
      const uFlap = { value: new THREE.Vector4() };
      const mesh = add(birdGeometry(core, colour(P.bird[i % 3]), colour(P.sky[5])), uFlap);
      const rank = Math.ceil(i / 2);
      return { mesh, uFlap, a: rng.range(0, 6), dx: -rank * 3.0 + rng.range(-0.5, 0.5), dy: (i % 2 ? 0.8 : -0.5) * rank + rng.range(-0.3, 0.3), dz: (i % 2 ? 1 : -1) * rank * 1.3, size: rng.range(0.95, 1.25) };
    });

    const keeper = new THREE.Object3D();
    keeper.dispose = () => lamp.dispose();
    scene.add(keeper);

    const span = 34;
    const trainAt = (t) => ((t * 1.55 + 36) % 96) - span; // runs across, then a pause out of sight
    addUpdater((t) => {
      sun.rotation.z = t * 0.02;
      for (const c of clouds) {
        c.mesh.rotation.z = 0.035 * Math.sin(t * c.s + c.a);
        c.mesh.rotation.y = 0.14 * Math.sin(t * c.s * 0.7 + c.a * 2);
        c.mesh.position.x = c.x + 0.6 * Math.sin(t * 0.045 + c.a);
      }
      const x = trainAt(t);
      const on = x < span + 14;
      train.visible = on;
      train.userData.caster.visible = on;
      train.position.set(side * x, deck + 0.1 + 0.02 * Math.sin(t * 9), railZ - 0.42);
      puffs.forEach((p, i) => {
        const life = 6.5;
        const age = (t + (i * life) / puffs.length) % life;
        const born = trainAt(t - age);
        const k = age / life;
        const ok = born < span + 12 && born <= x + 0.01;
        p.visible = p.userData.caster.visible = ok;
        const s = 0.62 * smoothstep(0, 0.25, k) * (1 - smoothstep(0.6, 1, k)) + 0.001;
        p.position.set(side * (born + 1.13 - age * 0.25), deck + 1.95 + 3.0 * Math.pow(k, 0.75), railZ - 0.3 - 0.12 * (i % 3));
        p.scale.setScalar(s);
        p.rotation.z = age * 0.3 + i;
      });
      const bz = -4.9;
      boat.position.set(bend(bz) + half(bz) * 0.42 * Math.sin(t * 0.05 + 1), ground(bz) + 0.02 + 0.07 * Math.sin(t * 0.9), bz);
      boat.rotation.set(0, 0.2 * Math.sin(t * 0.05), 0.05 * Math.sin(t * 0.8));
      const f = ((t * 1.35 + 14) % 80) - 37;
      for (const b of birds) {
        const flap = Math.sin(t * 4.2 + b.a);
        b.uFlap.value.set(0.3 + 0.55 * flap, 0.22 + 0.25 * Math.sin(t * 4.2 + b.a - 1.2), 0, 0);
        const px = f + b.dx;
        b.mesh.position.set(side * px * lerp(1, 0.8, narrow), 11.4 + b.dy + 1.4 * Math.sin(px * 0.09 + 1) + 0.12 * -flap, -9 + b.dz);
        b.mesh.rotation.set(0.35, side > 0 ? -0.25 : Math.PI + 0.25, 0.1);
        b.mesh.scale.setScalar(b.size);
      }
    });

    const back = 24 * (1 + 0.16 * narrow);
    const phase = rng.range(0, 6);
    return {
      post: { exposure: 1, bloom: P.glow ? [0.06, 0.6, 1.0] : [0, 0.1, 10], vignette: 0.12, grade: {} },
      cameraAt(t, pos, target) {
        const x = 4.4 * Math.sin(t * 0.024 + phase) * (1 - 0.45 * narrow);
        pos.set(x, 8.4 + 0.9 * Math.sin(t * 0.019), back + 1.4 * Math.sin(t * 0.015 + 2));
        target.set(x * 0.22, 7.6 + 1.2 * narrow + 0.5 * Math.sin(t * 0.013), -17);
      },
    };
  },
};
