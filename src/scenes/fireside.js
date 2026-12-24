import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// A snowed-in log cabin at night. One unit is five centimetres.
//
// The fire is a small volume of flame, marched through a block of tiling noise; its light really comes
// from the hearth, moves about with it, and throws the shadows of everything in the room. The dog and
// the armchair are modelled as soft distance fields and turned into meshes once at load; the dog's coat
// is drawn in shells. Outside the window it snows.

const FIRE = { x: -14, y: 6.4, z: -36 };
const HEARTH = { x: -14, half: 13, top: 20, front: -30, back: -41 };
const WIN = { x0: 27, x1: 53, y0: 15, y1: 41, z: -40 };
const ROOM = { x: 62, back: -40, front: 90, top: 54 };

const MOODS = {
  night: {
    fire: ['#ff8a34', 1], amb: ['#ffae78', 0.15], cool: ['#5c86e0', 0.2], moon: ['#6c98ff', 0.62],
    sky: ['#0c1a48', '#3a62b0', '#9cc0ff'], aurora: 0, snow: 1, chair: '#1c5448', blanket: ['#e8dcc4', '#b8382c'],
    post: { exposure: 1.06, bloom: [0.42, 0.62, 0.95], vignette: 0.42, grade: { contrast: 1.06, saturation: 1.04, lift: '#06050c', gain: '#fffaf2' } },
  },
  aurora: {
    fire: ['#ff8c38', 1], amb: ['#ffae78', 0.15], cool: ['#48a8a8', 0.2], moon: ['#58e8b8', 0.5],
    sky: ['#04182c', '#14485c', '#48f0a8'], aurora: 1, snow: 0.25, chair: '#7c2430', blanket: ['#d8e0dc', '#2c6470'],
    post: { exposure: 1.06, bloom: [0.44, 0.64, 0.92], vignette: 0.42, grade: { contrast: 1.06, saturation: 1.05, lift: '#04080a', gain: '#fffaf2' } },
  },
  dusk: {
    fire: ['#ff9240', 0.95], amb: ['#ffb088', 0.16], cool: ['#b080c8', 0.17], moon: ['#ff9cb0', 0.6],
    sky: ['#4a3c88', '#e08498', '#ffc49c'], aurora: 0, snow: 0.6, chair: '#2c4a78', blanket: ['#f0dcc8', '#c87040'],
    post: { exposure: 1.02, bloom: [0.38, 0.6, 0.98], vignette: 0.38, grade: { contrast: 1.06, saturation: 1.04, lift: '#080510', gain: '#fffaf4' } },
  },
  morning: {
    fire: ['#ff9848', 0.8], amb: ['#ffc8a0', 0.14], cool: ['#b8d4f8', 0.36], moon: ['#dcecff', 1.05],
    sky: ['#a8c4e8', '#dce8f4', '#ffffff'], aurora: 0, snow: 1, chair: '#a8502c', blanket: ['#f4ead8', '#4c7c60'],
    post: { exposure: 0.94, bloom: [0.3, 0.58, 1.05], vignette: 0.32, grade: { contrast: 1.07, saturation: 1.05, lift: '#040508', gain: '#fffdf8' } },
  },
};

const K = { wood: 0, log: 1, stone: 2, copper: 3, iron: 4, cloth: 5, clay: 6, floor: 7, rug: 8, knit: 9, chair: 10, chink: 11, wax: 12, soot: 13, char: 14, snow: 15, book: 16, wicker: 17 };
const V3 = (p) => new THREE.Vector3(...p);

function mesher() {
  const pos = [], nor = [], col = [], inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const api = {
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
      M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(s, s, s));
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    put(p, n, c, k, u, w) {
      v.set(p[0], p[1], p[2]).applyMatrix4(M);
      pos.push(v.x, v.y, v.z);
      v.set(n[0], n[1], n[2]).applyMatrix3(NM);
      const l = v.length() || 1;
      nor.push(v.x / l, v.y / l, v.z / l);
      col.push(c[0], c[1], c[2]);
      inf.push(k, u, w);
    },
    add(geo, color, k = 0, grain = 'y') {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position, n = g.attributes.normal;
      const seed = (pos.length % 977) * 0.17;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
        const [u, w] = grain === 'x' ? [x, y + z * 0.8] : grain === 'y' ? [y, x + z * 0.8] : [z, x + y * 0.8];
        api.put([x, y, z], [n.getX(i), n.getY(i), n.getZ(i)], typeof color === 'function' ? color(x, y, z) : color, k, u + seed * 3, w + seed);
      }
      g.dispose();
      geo.dispose();
      return api;
    },
    box(x, y, z, w, h, d, color, k = 0, b = 0) {
      const grain = w >= h && w >= d ? 'x' : h >= d ? 'y' : 'z';
      let g;
      if (b > 0) {
        const s = new THREE.Shape();
        const [a, c] = [w / 2 - b, h / 2 - b];
        s.moveTo(-a, -c).lineTo(a, -c).lineTo(a, c).lineTo(-a, c);
        g = new THREE.ExtrudeGeometry(s, { depth: d - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2 }).translate(0, 0, -d / 2 + b);
      } else g = new THREE.BoxGeometry(w, h, d);
      return api.add(g.translate(x, y, z), color, k, grain);
    },
    lathe: (profile, seg, color, k = 0) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k, 'y'),
    tube: (pts, r, color, k = 0, seg = 20, sides = 7) => api.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(V3)), seg, r, sides), color, k),
    rod(a, b, r0, r1, color, k = 0, sides = 10, open = false) {
      const A = V3(a), B = V3(b);
      const D = B.clone().sub(A);
      const g = new THREE.CylinderGeometry(r1, r0, D.length(), sides, 1, open).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.clone().normalize()));
      const grain = Math.abs(D.x) > Math.abs(D.y) ? 'x' : Math.abs(D.y) > Math.abs(D.z) ? 'y' : 'z';
      return api.add(g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), color, k, grain);
    },
    // fn(u, v) gives a point
    sheet(nu, nv, fn, color, k) {
      const P = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(V3(fn(i / nu, j / nv)));
      const at = (i, j) => P[clamp(j, 0, nv) * (nu + 1) + clamp(i, 0, nu)];
      const N = P.map((_, q) => {
        const [i, j] = [q % (nu + 1), Math.floor(q / (nu + 1))];
        const n = at(i + 1, j).clone().sub(at(i - 1, j)).cross(at(i, j + 1).clone().sub(at(i, j - 1)));
        return n.lengthSq() > 1e-12 ? n.normalize() : n.set(0, 1, 0);
      });
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
            const q = (j + b) * (nu + 1) + i + a;
            api.put(P[q].toArray(), N[q].toArray(), color, k, (i + a) / nu, (j + b) / nv);
          }
        }
      }
      return api;
    },
    raw(g, color, k) { return api.add(g, color, k); },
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

// --- soft shapes ----------------------------------------------------------------------------------------
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const ball = (c, r) => (x, y, z) => {
  const [a, b, d] = [(x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2]];
  const k0 = Math.sqrt(a * a + b * b + d * d);
  const k1 = Math.hypot(a / r[0], b / r[1], d / r[2]);
  return k1 < 1e-6 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
};
const limb = (a, b, r0, r1, flat = 1) => (x, y, z) => {
  const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const h = clamp(((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
  return Math.hypot(x - a[0] - dx * h, y - a[1] - dy * h, (z - a[2] - dz * h) / flat) - lerp(r0, r1, h);
};
// tilt is about x, then the box is measured in its own frame
const pad = (c, h, r, rx = 0) => {
  const [co, si] = [Math.cos(rx), Math.sin(rx)];
  return (x, y, z) => {
    const [px, py0, pz0] = [x - c[0], y - c[1], z - c[2]];
    const [py, pz] = [py0 * co + pz0 * si, -py0 * si + pz0 * co];
    const [qx, qy, qz] = [Math.abs(px) - h[0] + r, Math.abs(py) - h[1] + r, Math.abs(pz) - h[2] + r];
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
};
// surface nets: one vertex in every cell the surface passes through
function meshOf(f, lo, hi, step) {
  const n = lo.map((a, i) => Math.ceil((hi[i] - a) / step) + 1);
  const F = new Float32Array(n[0] * n[1] * n[2]);
  const id = (i, j, k) => (k * n[1] + j) * n[0] + i;
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) F[id(i, j, k)] = f(lo[0] + i * step, lo[1] + j * step, lo[2] + k * step);
  const at = new Int32Array(F.length).fill(-1);
  const pos = [], nor = [], idx = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < n[2] - 1; k++) {
    for (let j = 0; j < n[1] - 1; j++) {
      for (let i = 0; i < n[0] - 1; i++) {
        const v = corners.map(([a, b, c]) => F[id(i + a, j + b, k + c)]);
        const inside = v.reduce((s, x) => s + (x < 0 ? 1 : 0), 0);
        if (inside === 0 || inside === 8) continue;
        let [x, y, z, m] = [0, 0, 0, 0];
        for (const [a, b] of edges) {
          if (v[a] < 0 === v[b] < 0) continue;
          const t = v[a] / (v[a] - v[b]);
          x += lerp(corners[a][0], corners[b][0], t);
          y += lerp(corners[a][1], corners[b][1], t);
          z += lerp(corners[a][2], corners[b][2], t);
          m++;
        }
        const p = [lo[0] + (i + x / m) * step, lo[1] + (j + y / m) * step, lo[2] + (k + z / m) * step];
        at[id(i, j, k)] = pos.length / 3;
        pos.push(...p);
        const e = step * 0.35;
        const g = [f(p[0] + e, p[1], p[2]) - f(p[0] - e, p[1], p[2]), f(p[0], p[1] + e, p[2]) - f(p[0], p[1] - e, p[2]), f(p[0], p[1], p[2] + e) - f(p[0], p[1], p[2] - e)];
        const l = Math.hypot(...g) || 1;
        nor.push(g[0] / l, g[1] / l, g[2] / l);
      }
    }
  }
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < n[2] - 1; k++) {
    for (let j = 1; j < n[1] - 1; j++) {
      for (let i = 1; i < n[0] - 1; i++) {
        const s = F[id(i, j, k)] < 0;
        if (s !== F[id(i + 1, j, k)] < 0) quad(at[id(i, j - 1, k - 1)], at[id(i, j, k - 1)], at[id(i, j, k)], at[id(i, j - 1, k)], !s);
        if (s !== F[id(i, j + 1, k)] < 0) quad(at[id(i - 1, j, k - 1)], at[id(i - 1, j, k)], at[id(i, j, k)], at[id(i, j, k - 1)], !s);
        if (s !== F[id(i, j, k + 1)] < 0) quad(at[id(i - 1, j - 1, k)], at[id(i, j - 1, k)], at[id(i, j, k)], at[id(i - 1, j, k)], !s);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

const LIGHT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uFireAt;
  uniform vec3 uFire;
  uniform vec3 uAmb;
  uniform vec3 uCool;
  uniform vec3 uMoon;
  uniform mat4 uShadowMatrix;
  uniform sampler2D uShadowMap;
  float shadowAt(vec3 P, vec3 N) {
    vec4 q4 = uShadowMatrix * vec4(P + N * 0.35, 1.0);
    if (q4.w < 0.5) return 0.0;
    vec3 q = q4.xyz / q4.w * 0.5 + 0.5;
    if (q.x < 0.004 || q.x > 0.996 || q.y < 0.004 || q.y > 0.996) return 0.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    float wide = 0.0035 + 0.16 / q4.w * 0.12;
    for (int i = 0; i < 9; i++) {
      float a = turn + float(i) * 2.4;
      vec2 o = vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 9.0) * wide;
      lit += step(q.z - 0.0006 - 0.0002 * length(o) / wide, textureLod(uShadowMap, q.xy + o, 0.0).r);
    }
    return lit / 9.0;
  }
  // light from the hearth, from the window and from everything they fall on
  vec3 fireLight(vec3 P, vec3 N, float wrap) {
    vec3 d = uFireAt - P;
    float d2 = max(dot(d, d), 9.0);
    d *= inversesqrt(d2);
    float nl = max(mix(dot(N, d), 1.0, wrap), 0.0);
    if (nl <= 0.0) return vec3(0.0);
    return uFire * nl * 900.0 / (d2 + 260.0) * shadowAt(P, N);
  }
  vec3 windowLight(vec3 P, vec3 N) {
    vec3 d = vec3(${((WIN.x0 + WIN.x1) / 2).toFixed(1)}, ${((WIN.y0 + WIN.y1) / 2).toFixed(1)}, ${WIN.z.toFixed(1)}) - P;
    float d2 = dot(d, d) + 60.0;
    d *= inversesqrt(d2);
    return uMoon * max(dot(N, d) * 0.85 + 0.15, 0.0) * max(-d.z, 0.0) * 560.0 / d2;
  }
  vec3 softLight(vec3 P, vec3 N) {
    float glow = 0.5 + 0.5 * dot(N, normalize(vec3(uFireAt.x - P.x, 10.0, uFireAt.z + 14.0 - P.z) + vec3(1e-3)));
    float near = 1.0 / (1.0 + 0.00032 * dot(P - uFireAt, P - uFireAt));
    vec3 c = uAmb * (0.35 + 1.1 * glow) * (0.3 + 1.6 * near);
    return c + uCool * (0.5 + 0.5 * N.y) * (0.45 + 0.55 * smoothstep(-50.0, 50.0, P.x)) + uCool * 0.35 * max(N.z, 0.0);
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
  uniform vec3 uBlankA;
  uniform vec3 uBlankB;
  uniform vec4 uBlobs[6];
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  // stones: x distance to the nearest joint, yz which way it lies, w which stone
  vec4 stones(vec2 p) {
    vec2 i = floor(p);
    vec2 f = p - i;
    float d1 = 9.0, d2 = 9.0;
    vec2 r1 = vec2(0.0), r2 = vec2(0.0);
    float id = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        float h = dsHash12(i + g + 7.0);
        vec2 r = g + vec2(0.5) + 0.38 * vec2(sin(h * 47.0), cos(h * 71.0)) - f;
        float d = dot(r, r);
        if (d < d1) { d2 = d1; r2 = r1; d1 = d; r1 = r; id = h; }
        else if (d < d2) { d2 = d; r2 = r; }
      }
    }
    vec2 w = r2 - r1;
    float l = max(length(w), 1e-3);
    return vec4(dot(0.5 * (r1 + r2), w / l), w / l, id);
  }
  vec3 rugAt(vec2 q) { // q from -1 to 1
    vec2 a = abs(q);
    vec2 s = q * vec2(30.0, 18.0);
    float e = min((1.0 - a.x) * 30.0, (1.0 - a.y) * 18.0);
    vec3 red = vec3(0.32, 0.035, 0.03), blue = vec3(0.03, 0.06, 0.15), sand = vec3(0.62, 0.42, 0.2), ink = vec3(0.045, 0.025, 0.025);
    vec3 c = red;
    float d = abs(s.x) * 0.55 + abs(s.y);
    float steps = floor(d * 1.1) / 1.1;
    c = mix(c, blue, step(steps, 9.6));
    c = mix(c, sand, step(abs(d - 9.8), 0.34));
    c = mix(c, red, step(steps, 6.0));
    c = mix(c, sand, step(abs(d - 6.2), 0.26));
    c = mix(c, ink, step(steps, 2.4));
    c = mix(c, sand, step(abs(d - 2.5), 0.22));
    vec2 g = abs(fract(s * 0.4) - 0.5);
    float lozenge = g.x + g.y;
    c = mix(c, sand * 0.85, step(lozenge, 0.16) * step(2.9, d));
    c = mix(c, blue, step(e, 5.0));
    vec2 b = abs(fract(vec2(s.x, s.y) * 0.32) - 0.5);
    c = mix(c, sand, step(b.x + b.y, 0.3) * step(e, 4.4) * step(1.2, e));
    c = mix(c, red * 1.3, step(b.x + b.y, 0.17) * step(e, 4.4) * step(1.2, e));
    c = mix(c, sand, step(abs(e - 5.0), 0.2) + step(abs(e - 0.9), 0.2));
    c = mix(c, ink, step(e, 0.6));
    return c;
  }
  void main() {
    float kind = floor(vInfo.x + 0.5);
    vec3 P = vWorld;
    vec3 toEye = cameraPosition - P;
    vec3 V = toEye / max(length(toEye), 1e-3);
    vec3 N = vNormal / max(length(vNormal), 1e-4);
    if (dot(N, V) < 0.0) N = -N;
    vec3 c = vColor;
    vec3 emit = vec3(0.0);
    float gloss = 0.05;
    float tight = 14.0;
    float ao = 1.0;
    float wrap = 0.0;
    float fuzz = 0.0;
    vec2 g = vInfo.yz;
    if (kind == ${K.wood}.0 || kind == ${K.log}.0) {
      float scale = kind == ${K.log}.0 ? 0.6 : 1.0;
      float wob = dsNoise(vec2(g.x * 0.07, g.y * 0.45)) * 3.0;
      float ring = 0.5 + 0.5 * sin((g.y + wob) * 3.6 * scale);
      float fine = dsNoise(vec2(g.x * 0.5, g.y * 7.0)) * 0.6 + dsNoise(vec2(g.x * 1.7, g.y * 21.0)) * 0.4;
      c *= 0.5 + 0.34 * ring + 0.55 * fine;
      if (kind == ${K.log}.0) {
        // checks: long dry cracks
        float ck = dsNoise(vec2(g.x * 0.09, g.y * 2.1 + 9.0));
        c *= 1.0 - 0.6 * (1.0 - smoothstep(0.0, 0.05, abs(ck - 0.5))) * smoothstep(0.4, 0.7, dsNoise(vec2(g.x * 0.05, g.y + 3.0)));
        c *= 0.75 + 0.5 * dsNoise(vec2(g.x * 0.03, floor(P.y / 5.2) * 3.0));
        gloss = 0.07;
      } else gloss = 0.12;
      ao = 0.65 + 0.35 * smoothstep(0.0, 8.0, P.y);
    } else if (kind == ${K.stone}.0) {
      vec2 q = abs(N.x) > 0.7 ? vec2(P.z, P.y) : (abs(N.y) > 0.7 ? P.xz : P.xy);
      vec4 s = stones(q * vec2(0.19, 0.25) + 0.12 * vec2(dsNoise(q * 0.4), dsNoise(q * 0.4 + 9.0)));
      float up = smoothstep(0.03, 0.2, s.x);
      float rough = dsNoise(q * 1.3 + s.w * 40.0) * 0.6 + dsNoise(q * 4.1) * 0.4;
      vec3 stone = mix(mix(vec3(0.3, 0.25, 0.21), vec3(0.42, 0.34, 0.26), fract(s.w * 7.0)), vec3(0.2, 0.2, 0.22), step(0.72, fract(s.w * 13.0)));
      c = mix(vec3(0.2, 0.16, 0.13), stone * (0.6 + 0.75 * rough), up) * vColor;
      float bend = (1.0 - smoothstep(0.02, 0.24, s.x)) * 0.95;
      vec3 X = abs(N.x) > 0.7 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
      vec3 Y = abs(N.y) > 0.7 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
      N = normalize(N + (X * s.y + Y * s.z) * bend * up + (X * (dsNoise(q * 1.7) - 0.5) + Y * (dsNoise(q * 1.7 + 5.0) - 0.5)) * 0.5);
      ao = 0.45 + 0.55 * up;
      gloss = 0.06;
      // smoke has been at it over the opening
      float soot = exp(-max(P.y - ${HEARTH.top.toFixed(1)}, 0.0) * 0.2) * (1.0 - smoothstep(6.0, 16.0, abs(P.x - ${HEARTH.x.toFixed(1)}))) * step(${(HEARTH.top - 3).toFixed(1)}, P.y);
      c *= 1.0 - 0.6 * soot;
    } else if (kind == ${K.soot}.0) {
      vec2 q = abs(N.x) > 0.7 ? vec2(P.z, P.y) : P.xy;
      float row = floor(q.y / 1.6);
      vec2 b = vec2(fract(q.x / 3.6 + 0.5 * mod(row, 2.0)), fract(q.y / 1.6));
      float e = min(min(b.x, 1.0 - b.x) * 3.6, min(b.y, 1.0 - b.y) * 1.6);
      c = vec3(0.1, 0.055, 0.04) * (0.55 + 0.7 * dsNoise(q * 1.1 + row)) * (0.4 + 0.6 * smoothstep(0.04, 0.2, e));
      c *= 0.35 + 0.65 * smoothstep(0.0, 14.0, P.y) ;
    } else if (kind == ${K.char}.0) {
      // burning logs: black scales with the heat showing between them
      float s = dsNoise(vec2(g.x * 1.1, g.y * 1.7)) * 0.6 + dsNoise(vec2(g.x * 2.7, g.y * 4.0)) * 0.4;
      float crack = 1.0 - smoothstep(0.0, 0.13, abs(s - 0.5));
      float hot = smoothstep(0.25, 0.75, dsNoise(vec2(g.x * 0.35 - uTime * 0.05, g.y * 0.4 + uTime * 0.13)));
      hot = hot * 0.75 + 0.25 * smoothstep(-0.3, 1.0, -N.y);
      c = mix(vec3(0.02, 0.016, 0.014), vec3(0.22, 0.2, 0.19), smoothstep(0.55, 0.9, s) * 0.7);
      emit = vec3(1.0, 0.24, 0.035) * (crack * 6.0 + 0.7 * smoothstep(0.35, 0.8, s)) * hot * hot * 2.2 + vec3(1.0, 0.5, 0.12) * pow(crack, 4.0) * hot * 5.0;
    } else if (kind == ${K.copper}.0) {
      c = mix(vec3(0.9, 0.42, 0.22), vec3(0.62, 0.24, 0.12), dsNoise(P.xy * 0.5) * 0.7) * vColor;
      gloss = 1.0;
      tight = 26.0;
    } else if (kind == ${K.iron}.0) {
      c = vec3(0.045, 0.042, 0.045) * vColor;
      gloss = 0.35;
    } else if (kind == ${K.floor}.0) {
      float w = 6.2;
      float id = floor((P.x + 300.0) / w);
      float x = fract((P.x + 300.0) / w) * w;
      float h = dsHash12(vec2(id, 5.0));
      float z = P.z + h * 90.0;
      float end = abs(fract(z / 70.0) - 0.5) * 70.0;
      vec2 q = vec2(z, x + h * 40.0 + floor(z / 70.0) * 3.0);
      float wob = dsNoise(vec2(q.x * 0.05, q.y * 0.4)) * 3.4;
      float ring = 0.5 + 0.5 * sin((q.y + wob) * 3.4);
      float fine = dsNoise(vec2(q.x * 0.45, q.y * 8.0)) * 0.6 + dsNoise(vec2(q.x * 1.3, q.y * 23.0)) * 0.4;
      c = mix(vec3(0.12, 0.052, 0.022), vec3(0.44, 0.23, 0.1), clamp(0.1 + 0.42 * ring + 0.7 * (fine - 0.3), 0.0, 1.0)) * (0.75 + 0.45 * h);
      float gapD = min(min(x, w - x), 35.0 - end + 0.0);
      gapD = min(x, w - x);
      c *= 0.25 + 0.75 * smoothstep(0.02, 0.16, gapD);
      c *= 0.3 + 0.7 * smoothstep(0.02, 0.16, 35.0 - end);
      gloss = 0.3;
      N = normalize(N + vec3(0.05 * (x / w - 0.5) + 0.03 * (fine - 0.5), 0.0, 0.02 * (ring - 0.5)));
      for (int i = 0; i < 6; i++) ao *= 1.0 - 0.72 * exp(-dot((P.xz - uBlobs[i].xy) / uBlobs[i].zw, (P.xz - uBlobs[i].xy) / uBlobs[i].zw) * 1.6);
    } else if (kind == ${K.rug}.0) {
      vec2 q = g * 2.0 - 1.0;
      vec2 knots = q * vec2(30.0, 18.0) * 5.0;
      c = rugAt((floor(knots) + 0.5) / 5.0 / vec2(30.0, 18.0));
      c *= 0.78 + 0.45 * dsNoise(q * vec2(300.0, 60.0)) + 0.2 * (dsNoise(q * 6.0) - 0.5);
      fuzz = 0.5;
      wrap = 0.12;
      for (int i = 0; i < 6; i++) ao *= 1.0 - 0.72 * exp(-dot((P.xz - uBlobs[i].xy) / uBlobs[i].zw, (P.xz - uBlobs[i].xy) / uBlobs[i].zw) * 1.6);
    } else if (kind == ${K.knit}.0) {
      // cables and stripes
      vec2 q = g * vec2(26.0, 70.0);
      float col = floor(q.x);
      float side = fract(q.x) - 0.5;
      float st = fract(q.y + abs(side) * 1.4);
      float loops = smoothstep(0.0, 0.3, st) * (1.0 - smoothstep(0.7, 1.0, st)) * (1.0 - smoothstep(0.3, 0.5, abs(side)));
      float band = floor(g.y * 11.0);
      vec3 yarn = mod(band, 4.0) == 1.0 ? uBlankB : (mod(band, 4.0) == 3.0 ? mix(uBlankA, uBlankB, step(abs(abs(mod(col, 6.0) - 3.0) - abs(mod(floor(q.y), 6.0) - 3.0)), 0.6)) : uBlankA);
      c = yarn * (0.35 + 0.75 * loops);
      N = normalize(N + vec3(side * 0.7, (st - 0.5) * 0.5, 0.0));
      fuzz = 0.8;
      wrap = 0.2;
    } else if (kind == ${K.chair}.0) {
      float nap = dsNoise3(P * 0.9) * 0.6 + dsNoise3(P * 3.7) * 0.4;
      c *= 0.6 + 0.7 * nap;
      fuzz = 1.0;
      wrap = 0.08;
      ao = 0.4 + 0.6 * smoothstep(0.0, 9.0, P.y);
    } else if (kind == ${K.cloth}.0) {
      c *= 0.8 + 0.4 * dsNoise(P.xy * 5.0 + P.z * 3.0);
      fuzz = 0.5;
      wrap = 0.15;
    } else if (kind == ${K.clay}.0) {
      gloss = 0.4;
      tight = 40.0;
      c *= 0.92 + 0.16 * dsNoise(P.xy * 2.0);
    } else if (kind == ${K.chink}.0) {
      c *= 0.7 + 0.5 * dsNoise(vec2(P.x + P.z, P.y * 2.0) * 0.8);
    } else if (kind == ${K.wax}.0) {
      emit = vec3(1.0, 0.46, 0.14) * smoothstep(0.35, 1.0, vInfo.z) * 1.1;
      wrap = 0.5;
    } else if (kind == ${K.snow}.0) {
      wrap = 0.5;
      emit = uMoon * 0.16;
    } else if (kind == ${K.book}.0) {
      c *= 0.85 + 0.3 * dsNoise(P.xy * 3.0 + P.z);
      gloss = 0.14;
    } else if (kind == ${K.wicker}.0) {
      vec2 q = vec2(vInfo.y * 26.0, vInfo.z * 11.0);
      float over = mod(floor(q.x) + floor(q.y), 2.0);
      float b = over > 0.5 ? abs(fract(q.y) - 0.5) : abs(fract(q.x) - 0.5);
      c *= 1.1 - 1.7 * b * b * 2.0;
      c *= 0.7 + 0.5 * dsNoise(q * vec2(1.0, 3.0));
    }
    float nv = clamp(dot(N, V), 0.0, 1.0);
    vec3 fire = fireLight(P, N, wrap);
    vec3 soft = softLight(P, N) * ao;
    vec3 win = windowLight(P, N) * ao;
    if (kind == ${K.soot}.0 || kind == ${K.char}.0) {
      // in the firebox the flames are all round
      vec3 d = uFireAt + vec3(0.0, 0.0, 1.0) - P;
      float d2 = dot(d, d);
      fire = uFire * (0.35 + 0.65 * max(dot(N, d * inversesqrt(max(d2, 1e-3))), 0.0)) * 60.0 / (d2 + 26.0);
      soft *= 0.3;
      win *= 0.0;
    }
    vec3 col = c * (fire + soft + win) + emit;
    // what a polished thing sees: the hearth, the window, warm walls
    vec3 R = reflect(-V, N);
    vec3 f0 = kind == ${K.copper}.0 ? c : vec3(1.0);
    float fres = 0.05 + 0.95 * pow(1.0 - nv, 5.0);
    float k = kind == ${K.copper}.0 ? 1.0 : fres * gloss;
    vec3 toFire = uFireAt + vec3(0.0, 1.0, 3.0) - P;
    float df = max(length(toFire), 1e-3);
    float fl = max(dot(R, toFire / df), 0.0);
    float size = clamp(7.0 / df, 0.0, 0.5);
    vec3 see = uFire * (pow(fl, tight / (1.0 + size * 8.0)) * 1.6 + pow(fl, 5.0) * 0.25);
    vec3 toWin = vec3(40.0, 28.0, -40.0) - P;
    float wl = max(dot(R, toWin / max(length(toWin), 1e-3)), 0.0);
    see += uMoon * pow(wl, tight * 1.6) * 1.2;
    see += uAmb * 1.6 * (0.6 + 0.4 * R.y);
    if (kind == ${K.floor}.0) {
      // the bright mouth of the hearth, drawn out along the boards
      float t = (${HEARTH.front.toFixed(1)} - P.z) / min(R.z, -1e-3);
      vec2 h = vec2(P.x + R.x * t - ${HEARTH.x.toFixed(1)}, P.y + R.y * t);
      float on = (1.0 - smoothstep(6.0, 15.0, abs(h.x))) * (1.0 - smoothstep(6.0, 22.0, h.y)) * step(P.z, 200.0) * smoothstep(0.0, 8.0, P.z - ${HEARTH.front.toFixed(1)});
      vec2 w = vec2(P.x + R.x * t - 40.0, P.y + R.y * t - 28.0);
      float pane = (1.0 - smoothstep(9.0, 16.0, abs(w.x))) * (1.0 - smoothstep(9.0, 17.0, abs(w.y)));
      col += (uFire * on * 1.5 + uMoon * pane * 0.9) * fres * 1.1 * ao;
    }
    col += see * f0 * k * mix(0.5, 1.0, ao);
    if (fuzz > 0.0) { // velvet and wool catch the light at their edges
      float rim = pow(1.0 - nv, 3.0);
      col += c * fuzz * rim * (soft * 2.2 + win * 1.2 + uFire * 0.16 * max(dot(normalize(vec3(uFireAt.x - P.x, 8.0, uFireAt.z - P.z)), N) + 0.5, 0.0));
    }
    gl_FragColor = vec4(max(col, 0.0), 1.0);
  }`;

export default {
  id: 'fireside',
  title: 'Fireside',
  subtitle: 'Snowed in, with a good fire, a good chair and a good dog',
  swatch: ['#1a2c5c', '#ff8a34'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera }) {
    const P = MOODS[rng.pick(['night', 'aurora', 'dusk', 'morning'])];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k = 1]) => new THREE.Color(...lin(hex, k));
    atmo.set({ sunDir: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), sunColor: P.moon, fog: { density: 0 } });
    const fireColour = colour(P.fire);

    // a block of noise that repeats, for the flames, the steam and the northern lights
    const NS = 32;
    const block = new Uint8Array(NS ** 3 * 4);
    {
      const rnd = Float32Array.from({ length: NS ** 3 * 4 }, () => rng.next());
      const at = (x, y, z, c) => rnd[((((z & 31) * NS + (y & 31)) * NS + (x & 31)) * 4) + c];
      for (let z = 0, o = 0; z < NS; z++) for (let y = 0; y < NS; y++) for (let x = 0; x < NS; x++, o += 4) {
        for (let c = 0; c < 4; c++) { // blur a little, so that it is smooth
          let s = at(x, y, z, c) * 2;
          s += at(x + 1, y, z, c) + at(x - 1, y, z, c) + at(x, y + 1, z, c) + at(x, y - 1, z, c) + at(x, y, z + 1, c) + at(x, y, z - 1, c);
          block[o + c] = clamp((s / 8 - 0.5) * 2.3 + 0.5, 0, 1) * 255;
        }
      }
    }
    const fog = new THREE.Data3DTexture(block, NS, NS, NS);
    fog.wrapS = fog.wrapT = fog.wrapR = THREE.RepeatWrapping;
    fog.minFilter = fog.magFilter = THREE.LinearFilter;
    fog.needsUpdate = true;

    const DOG = { x: -13, z: 1.5, ry: -0.22, s: 0.98 };
    const CHAIR = { x: 32, z: -6, ry: -0.8, s: 0.84 };
    const TABLE = { x: 14.5, z: -9 };
    const u = {
      uTime: atmo.uniforms.uTime, uFireAt: { value: new THREE.Vector3(FIRE.x, FIRE.y, FIRE.z) }, uFire: { value: fireColour.clone() },
      uAmb: { value: colour(P.amb) }, uCool: { value: colour(P.cool) }, uMoon: { value: colour(P.moon) },
      uShadowMatrix: { value: new THREE.Matrix4() }, uShadowMap: { value: null }, uFog: { value: fog },
      uBlankA: { value: colour([P.blanket[0]]) }, uBlankB: { value: colour([P.blanket[1]]) },
      uBlobs: { value: [[DOG.x, DOG.z, 13, 5.5], [CHAIR.x, CHAIR.z, 13, 12], [TABLE.x, TABLE.z, 6, 6], [-46, -22, 8, 8], [HEARTH.x, -27, 30, 7], [58, -20, 6, 40]].map((a) => new THREE.Vector4(...a)) },
      uSky: { value: P.sky.map((h) => colour([h])) }, uAurora: { value: P.aurora }, uSnow: { value: P.snow },
    };
    const mat = new THREE.ShaderMaterial({ name: 'FireStuff', uniforms: u, vertexShader: STUFF_VS, fragmentShader: NOISE_GLSL + LIGHT + STUFF_FS, side: THREE.DoubleSide });

    const m = mesher();
    const one = [1, 1, 1];
    const oak = lin('#7c4a26');
    const pine = lin('#b87c48');
    const darkOak = lin('#4c2a16');

    // --- the shell of the room -----------------------------------------------------------------------------
    m.box(0, -0.5, (ROOM.back + ROOM.front) / 2, ROOM.x * 2, 1, ROOM.front - ROOM.back, one, K.floor);
    {
      const r = 2.75;
      const chinkC = lin('#b8a68c');
      m.box(0, ROOM.top / 2, ROOM.back - 1.6, ROOM.x * 2, ROOM.top, 1, chinkC, K.chink);
      m.box(-ROOM.x - 1.6, ROOM.top / 2, 25, 1, ROOM.top, 130, chinkC, K.chink);
      m.box(ROOM.x + 1.6, ROOM.top / 2, 25, 1, ROOM.top, 130, chinkC, K.chink);
      const half = (a, b) => m.rod(a, b, r * rng.range(0.96, 1.04), r * rng.range(0.94, 1.02), pine.map((x) => x * rng.range(0.75, 1.1)), K.log, 14, true);
      for (let i = 0; i < 11; i++) {
        const y = 2.4 + i * 5.05;
        const z = ROOM.back - 1.2;
        if (y > WIN.y0 - 3 && y < WIN.y1 + 3) {
          half([-ROOM.x, y, z], [WIN.x0 - 1.4, y, z]);
          half([WIN.x1 + 1.4, y, z], [ROOM.x, y, z]);
        } else half([-ROOM.x, y, z], [ROOM.x, y, z]);
        half([-ROOM.x - 1.2, y + 2.5, ROOM.back - 4], [-ROOM.x - 1.2, y + 2.5, 80]);
        half([ROOM.x + 1.2, y + 2.5, ROOM.back - 4], [ROOM.x + 1.2, y + 2.5, 80]);
      }
      // ceiling: boards on beams
      for (let i = 0; i < 20; i++) m.box(-59 + i * 6.2, ROOM.top + 1.4, 20, 6.05, 0.8, 130, oak.map((x) => x * rng.range(0.7, 1.05)), K.wood);
      for (const z of [-33, -12, 9, 30]) m.box(0, ROOM.top - 1.2, z, ROOM.x * 2 + 4, 4.6, 4.2, oak, K.wood, 0.35);
    }

    // --- the chimney ------------------------------------------------------------------------------------------
    {
      const [x0, x1] = [HEARTH.x - 25, HEARTH.x + 25];
      const { half, top, front } = HEARTH;
      const s = new THREE.Shape();
      s.moveTo(x0, 0).lineTo(HEARTH.x - half, 0).lineTo(HEARTH.x - half, top - 5);
      s.quadraticCurveTo(HEARTH.x - half, top - 1.2, HEARTH.x - half + 5, top - 0.6);
      s.quadraticCurveTo(HEARTH.x, top + 1.2, HEARTH.x + half - 5, top - 0.6);
      s.quadraticCurveTo(HEARTH.x + half, top - 1.2, HEARTH.x + half, top - 5);
      s.lineTo(HEARTH.x + half, 0).lineTo(x1, 0).lineTo(x1, ROOM.top + 1).lineTo(x0, ROOM.top + 1).lineTo(x0, 0);
      m.add(new THREE.ExtrudeGeometry(s, { depth: 3.4, bevelEnabled: false, curveSegments: 10 }).translate(0, 0, front - 3.4), one, K.stone);
      for (const x of [x0 + 0.1, x1 - 0.1]) m.box(x, ROOM.top / 2, front - 6.6, 0.2, ROOM.top, 6.6, one, K.stone);
      // firebox
      const [a, b] = [HEARTH.x - half - 0.6, HEARTH.x + half + 0.6];
      m.box((a + b) / 2, 11, HEARTH.back, b - a, 24, 0.4, one, K.soot);
      m.box(a, 11, front - 7.2, 0.4, 24, 8, one, K.soot);
      m.box(b, 11, front - 7.2, 0.4, 24, 8, one, K.soot);
      // hearth stone, mantel beam and its corbels
      m.box(HEARTH.x, 1.0, front + 2.2, 46, 2.0, 12.5, lin('#a49a90'), K.stone);
      m.box(HEARTH.x, 0.9, front - 6, half * 2, 1.9, 11, lin('#8c8078'), K.stone);
      m.box(HEARTH.x, 26.2, front + 1.4, 54, 3.8, 7.4, oak, K.wood, 0.5);
      for (const q of [-19, 19]) m.box(HEARTH.x + q, 22.8, front + 0.8, 3.2, 3.6, 4.4, darkOak, K.wood, 0.4);
      // fire dogs and logs
      for (const q of [-5.4, 5.4]) {
        m.at(HEARTH.x + q, 2, FIRE.z + 1.5);
        m.box(0, 1.0, 0, 0.7, 0.6, 8, one, K.iron);
        m.lathe([[0.35, 0], [0.3, 4], [0.7, 4.4], [0.7, 5], [0, 5.5]], 10, one, K.iron);
        m.at(HEARTH.x + q, 2, FIRE.z + 5.2).lathe([[0.35, 0], [0.3, 4.4], [0.75, 4.9], [0.75, 5.5], [0, 6]], 10, one, K.iron);
      }
      m.at();
      const burn = (p, q, r) => m.rod(p, q, r, r * 0.9, one, K.char, 12);
      burn([-22.5, 4.3, -37], [-5.6, 4.1, -36.4], 1.55);
      burn([-21, 4.2, -34], [-7, 4.4, -34.6], 1.35);
      burn([-20, 7.0, -35.4], [-8.5, 5.9, -35.0], 1.2);
      burn([-15.5, 8.2, -38], [-11, 5.2, -33.0], 0.95);
      for (let i = 0; i < 26; i++) { // embers under them
        const r = rng.range(0.4, 1.0);
        m.at(HEARTH.x + rng.range(-8, 8), 2.1, FIRE.z + rng.range(-3, 3), rng.range(0, 3), rng.range(0, 3), 0);
        m.add(new THREE.IcosahedronGeometry(r, 0), one, K.char);
      }
      m.at();
    }

    // --- on the mantel, and what hangs beside it ------------------------------------------------------------------
    const flames = []; // candle flames: [x, y, z, size]
    const candle = (x, y, z, h, r = 0.75) => {
      m.at(x, y, z);
      m.lathe([[0, 0.05], [1.7, 0.05], [1.9, 0.4], [1.5, 0.45], [r, 0.5]], 18, one, K.copper);
      const g = new THREE.CylinderGeometry(r * 0.96, r, h, 14, 4).translate(0, h / 2 + 0.4, 0);
      const n = g.toNonIndexed();
      for (let i = 0; i < n.attributes.position.count; i++) {
        const A = n.attributes.position, B = n.attributes.normal;
        m.put([A.getX(i), A.getY(i), A.getZ(i)], [B.getX(i), B.getY(i), B.getZ(i)], lin('#f4e4c4'), K.wax, 0, A.getY(i) / (h + 0.4));
      }
      m.rod([0, h + 0.3, 0], [0.05, h + 0.95, 0], 0.07, 0.05, [0.03, 0.02, 0.02], K.iron, 5);
      flames.push([x + 0.05, y + h + 1.0, z, 1]);
      m.at();
    };
    {
      const y = 28.1;
      const z = -28.4;
      candle(-35.5, y, z, 5.4);
      candle(-32, y, z + 0.8, 3.6);
      candle(6.5, y, z, 4.4);
      // a clock
      m.at(-14, y, z - 0.6);
      const s = new THREE.Shape();
      s.moveTo(-5, 0).lineTo(5, 0).lineTo(5, 1).lineTo(4.2, 1.2).lineTo(4.2, 5.4);
      s.absarc(0, 5.4, 4.2, 0, Math.PI, false);
      s.lineTo(-4.2, 1.2).lineTo(-5, 1);
      m.add(new THREE.ExtrudeGeometry(s, { depth: 2.4, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.25, bevelSegments: 2, curveSegments: 20 }).translate(0, 0.25, -1.2), darkOak, K.wood);
      m.add(new THREE.CircleGeometry(2.9, 36).translate(0, 5.4, 1.5), lin('#f0e2c0'), K.clay);
      m.add(new THREE.TorusGeometry(3.0, 0.28, 8, 40).translate(0, 5.4, 1.5), one, K.copper);
      for (let i = 0; i < 12; i++) m.at(-14, y + 5.4, z + 0.96, 0, 0, (i / 12) * Math.PI * 2).box(0, 2.35, 0, i % 3 ? 0.12 : 0.24, i % 3 ? 0.4 : 0.6, 0.06, [0.04, 0.03, 0.03], K.iron);
      m.at(-14, y + 5.4, z + 1.02, 0, 0, 0.95).box(0, 0.65, 0, 0.3, 1.5, 0.06, [0.5, 0.4, 0.4], K.iron);
      m.at(-14, y + 5.4, z + 1.06, 0, 0, -1.35).box(0, 0.95, 0, 0.2, 2.2, 0.06, [0.5, 0.4, 0.4], K.iron);
      // a kettle, a jug of holly, a carved bird
      m.at(-26.6, y, z + 0.6, 0, 0.5, 0);
      m.lathe([[0, 0.05], [2.3, 0.05], [2.6, 0.6], [2.7, 1.8], [2.2, 3.4], [1.3, 4.1], [1.35, 4.3], [0.4, 4.7], [0.3, 5.0], [0.5, 5.3], [0, 5.6]], 28, one, K.copper);
      m.tube([[2.3, 1.6, 0], [3.4, 2.4, 0], [3.9, 3.9, 0]], 0.36, one, K.copper, 10);
      m.tube([[-2.0, 3.6, 0], [-1.8, 5.8, 0], [0, 6.9, 0], [1.8, 5.8, 0], [2.0, 3.6, 0]], 0.2, one, K.iron, 20);
      m.at(0.2, y, z + 0.4).lathe([[0, 0.05], [1.4, 0.05], [1.9, 1.3], [1.7, 2.8], [1.05, 3.7], [1.3, 4.4]], 24, lin('#d8d0c0'), K.clay);
      for (let i = 0; i < 16; i++) {
        const a = rng.range(0, 6.28);
        const l = rng.range(3, 6.2);
        const lean = rng.range(0.2, 0.75);
        const tip = [Math.cos(a) * l * lean, 4.2 + l * 0.85, Math.sin(a) * l * lean * 0.6];
        m.tube([[0, 3.6, 0], [tip[0] * 0.4, 4.2 + l * 0.5, tip[2] * 0.4], tip], 0.08, lin('#4a3820'), K.wood, 5, 4);
        for (let j = 0; j < 5; j++) {
          const q = 0.45 + j * 0.13;
          m.at(0.2 + tip[0] * q, y + lerp(3.8, tip[1], q), z + 0.4 + tip[2] * q, rng.range(-0.6, 0.6), rng.range(0, 6), rng.range(-0.7, 0.7));
          m.add(new THREE.SphereGeometry(0.62, 6, 4).scale(1.35, 0.13, 0.55), lin('#2c5c34').map((c) => c * rng.range(0.7, 1.4)), K.clay);
          if (j === 3) m.add(new THREE.SphereGeometry(0.27, 7, 5).translate(0.3, 0.25, 0.2), lin('#c81c18'), K.clay);
        }
        m.at(0.2, y, z + 0.4);
      }
      m.at();
    }
    {
      // copper pans on a rail
      const y = 33;
      m.rod([12.8, y, -36.4], [25.4, y, -36.4], 0.24, 0.24, one, K.iron);
      for (const x of [13.2, 25]) m.rod([x, y, -36.4], [x, y, -39], 0.2, 0.2, one, K.iron);
      for (const [x, r, len, d] of [[15.2, 2.7, 5.2, 1.7], [20, 2.1, 4.4, 1.5], [23.9, 1.55, 3.7, 1.3]]) {
        m.at(x, y - len - r - 0.4, -36.6 - d * 0.3, Math.PI / 2 + 0.06, 0, 0);
        m.lathe([[0, 0], [r - 0.25, 0], [r, 0.3], [r + 0.1, d], [r - 0.1, d], [r - 0.2, 0.4], [0, 0.35]], 30, one, K.copper);
        m.at(x, y - len - 0.6, -36.3);
        m.box(0, len / 2 + 0.2, 0, 0.55, len, 0.18, one, K.iron);
        m.add(new THREE.TorusGeometry(0.42, 0.12, 5, 14).translate(0, len + 0.55, 0), one, K.iron);
      }
      m.at();
      // tools by the hearth
      for (const [q, h] of [[0, 15], [1.8, 13.6]]) {
        m.rod([15.6 + q, 1.2, -28.6], [15.2 + q, h, -29.8], 0.2, 0.2, one, K.iron);
        m.at(15.2 + q, h, -29.8).lathe([[0.2, 0], [0.55, 0.5], [0.5, 1.4], [0, 1.8]], 10, one, K.copper);
        m.at();
      }
    }
    // a basket of logs, and more stacked against the wall
    {
      m.at(-46, 0, -22);
      const g = new THREE.CylinderGeometry(6.6, 5.6, 8.5, 32, 8, true).translate(0, 4.3, 0).toNonIndexed();
      const [A, B, U] = [g.attributes.position, g.attributes.normal, g.attributes.uv];
      for (let i = 0; i < A.count; i++) m.put([A.getX(i), A.getY(i), A.getZ(i)], [B.getX(i), B.getY(i), B.getZ(i)], lin('#a8743c'), K.wicker, U.getX(i), U.getY(i));
      m.add(new THREE.TorusGeometry(6.6, 0.45, 8, 36).rotateX(Math.PI / 2).translate(0, 8.6, 0), lin('#8c5c2c'), K.wood);
      m.tube([[-6.4, 8, 0], [-5.6, 13.5, 0], [0, 16, 0], [5.6, 13.5, 0], [6.4, 8, 0]], 0.42, lin('#8c5c2c'), K.wood, 24);
      const bark = lin('#5c4430');
      const cut = lin('#d8a868');
      const log = (p, q, r) => {
        m.rod(p, q, r, r, bark, K.log, 11, true);
        const D = V3(q).sub(V3(p)).normalize();
        for (const [e, s] of [[p, -1], [q, 1]]) {
          const c = new THREE.CircleGeometry(r, 11).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), D.clone().multiplyScalar(s))).translate(...e);
          m.add(c, cut, K.wood);
        }
      };
      for (const [x, z, a, h] of [[-2.6, 1.2, 0.18, 15], [1.8, 2.6, -0.12, 13.6], [0.4, -2.4, 0.05, 16.4], [3.6, -1.2, -0.22, 14.4], [-3.4, -2.6, 0.25, 13], [-0.4, 3.9, 0.02, 12.4]]) log([x, 1.4, z], [x + a * 8, h, z + rng.range(-0.8, 0.8)], rng.range(1.25, 1.75));
      m.at();
      for (let row = 0; row < 6; row++) for (let i = 0; i < 5 - (row % 2); i++) {
        const r = rng.range(1.5, 1.85);
        log([-58.6 + i * 3.7 + (row % 2) * 1.85, 1.8 + row * 3.25, -37.6], [-58.6 + i * 3.7 + (row % 2) * 1.85, 1.8 + row * 3.25, -28.5 + rng.range(-0.8, 0.8)], r);
      }
    }
    // --- shelves on the left wall -----------------------------------------------------------------------------------
    const covers = ['#8c2c24', '#2c4c6c', '#3c5c3c', '#c08c3c', '#5c3454', '#d8c8a4', '#a8542c', '#24343c'].map((h) => lin(h));
    const book = (x, y, z, w, h, d, c, ry = 0, rz = 0) => {
      m.at(x, y, z, 0, ry, rz);
      m.box(0, h / 2, 0, w, h, d, c, K.book, Math.min(w * 0.2, 0.12));
    };
    for (const y of [17, 29]) {
      m.at().box(-57.6, y - 0.5, 2, 6.4, 1, 44, oak, K.wood, 0.15);
      for (const z of [-17, 2, 21]) m.box(-58.6, y - 2.6, z, 4.4, 3.4, 0.9, darkOak, K.wood);
      for (let z = -18; z < 22; ) {
        const w = rng.range(0.8, 1.9);
        if (rng.next() < 0.09) { z += rng.range(2, 4); continue; }
        const h = rng.range(5.2, 8.2);
        book(-57.4, y, z + w / 2, rng.range(4, 5), h, w, rng.pick(covers));
        z += w + 0.06;
      }
    }
    m.at();

    // --- the window ---------------------------------------------------------------------------------------------------
    {
      const { x0, x1, y0, y1, z } = WIN;
      const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const paint = lin('#c89868');
      for (const y of [y0 - 0.9, y1 + 0.9]) m.box(cx, y, z + 1.2, x1 - x0 + 5.6, 2.2, 3.4, paint, K.wood, 0.25);
      for (const x of [x0 - 1, x1 + 1]) m.box(x, cy, z + 1.2, 2.2, y1 - y0 + 1, 3.4, paint, K.wood, 0.25);
      m.box(cx, y0 - 1.6, z + 3.4, x1 - x0 + 8, 1.2, 7, paint, K.wood, 0.3);
      m.box(cx, cy, z + 0.2, 1.0, y1 - y0, 1.1, paint, K.wood);
      for (const y of [y0 + 8.7, y0 + 17.4]) m.box(cx, y, z + 0.2, x1 - x0, 0.7, 0.9, paint, K.wood);
      for (const x of [x0 + 6.4, x1 - 6.4]) m.box(x, cy, z + 0.2, 0.6, y1 - y0, 0.8, paint, K.wood);
      // snow piled against the panes
      for (const [y, hh] of [[y0, 3.0], [y0 + 9.05, 1.1], [y0 + 17.75, 0.9]]) {
        m.sheet(60, 4, (a, b) => {
          const x = lerp(x0, x1, a);
          const pane = Math.abs(((a * 4.06) % 1) - 0.5) * 2;
          const h = hh * (0.45 + 0.55 * pane * pane) * (0.8 + 0.2 * Math.sin(a * 23 + y));
          return [x, y + h * Math.sin((b * Math.PI) / 2), z - 0.35 - 1.6 * Math.cos((b * Math.PI) / 2) * -0.2 - b * 1.2];
        }, lin('#e8f0ff'), K.snow);
      }
      // curtains, tied back
      const cloth = lin(P.blanket[1]).map((c) => c * 0.75);
      m.rod([x0 - 5, y1 + 5, z + 4], [x1 + 5, y1 + 5, z + 4], 0.35, 0.35, one, K.iron);
      for (const s of [-1, 1]) {
        const xe = s < 0 ? x0 - 3.4 : x1 + 3.4;
        m.sheet(34, 26, (a, b) => {
          const tie = 1 - 0.62 * Math.exp(-(((b - 0.62) / 0.16) ** 2));
          const w = 7.2 * tie * lerp(1, 0.86, b);
          const x = xe - s * (a * w) + s * 1.4;
          return [x, lerp(y1 + 5, y0 - 9, b), z + 4 + Math.sin(a * 21 + b * 1.2) * 0.75 * (0.6 + 0.4 * tie)];
        }, cloth, K.cloth);
        m.add(new THREE.TorusGeometry(1.75, 0.34, 6, 18).rotateX(Math.PI / 2).scale(1, 1.4, 1).translate(xe - s * 0.15, lerp(y1 + 5, y0 - 9, 0.62), z + 4), lin('#d8a848'), K.cloth);
      }
      candle(cx + 6.5, y0 - 1.0, z + 4.2, 4.2, 0.85);
      // a pot on the sill
      m.at(cx - 7.6, y0 - 1.0, z + 4).lathe([[0, 0], [1.5, 0], [2.0, 2.8], [2.25, 2.8], [2.25, 3.5], [1.9, 3.5]], 20, lin('#b85c34'), K.clay);
      for (let i = 0; i < 22; i++) {
        const a = i * 2.4;
        const q = 0.3 + 0.7 * ((i % 7) / 7);
        m.at(cx - 7.6 + Math.cos(a) * 1.1 * q, y0 + 2.4 + (1 - q) * 1.6, z + 4 + Math.sin(a) * 1.1 * q, 0, -a, 0.95 * q);
        m.add(new THREE.SphereGeometry(1.0, 6, 5).scale(1.6, 0.2, 0.6).translate(1.2, 0.4, 0), lin('#3c7c48').map((c) => c * rng.range(0.7, 1.3)), K.clay);
      }
      m.at();
    }

    // --- rug, side table, mug, books ------------------------------------------------------------------------------------
    m.at(-3, 0, 2, 0, -0.06, 0);
    m.sheet(30, 18, (a, b) => [lerp(-30, 30, a), 0.32 + 0.12 * Math.sin(a * 9 + b * 4) * Math.sin(b * 7), lerp(-18, 18, b)], one, K.rug);
    for (let i = 0; i < 90; i++) for (const s of [-1, 1]) {
      const z = lerp(-17.8, 17.8, i / 89);
      m.rod([s * 30, 0.28, z], [s * (31.6 + rng.range(-0.2, 0.5)), 0.08, z + rng.range(-0.3, 0.3)], 0.09, 0.05, lin('#d8c49c'), K.cloth, 4, true);
    }
    const top = 11;
    m.at(TABLE.x, 0, TABLE.z);
    m.lathe([[0, top], [6.2, top], [6.5, top - 0.3], [6.4, top - 0.8], [5.8, top - 1.0], [0, top - 1.0]], 40, oak, K.wood);
    m.lathe([[1.7, top - 1], [0.75, top - 2.2], [0.7, 7], [1.3, 6], [0.8, 5], [1.0, 2.6], [1.5, 2.0]], 18, darkOak, K.wood);
    for (let i = 0; i < 3; i++) {
      const a = i * 2.094 + 0.5;
      m.tube([[0, 2.6, 0], [Math.cos(a) * 2.8, 2.3, Math.sin(a) * 2.8], [Math.cos(a) * 5, 0.35, Math.sin(a) * 5]], 0.55, darkOak, K.wood, 10);
    }
    const mug = [TABLE.x - 2.6, top, TABLE.z + 1.6];
    m.at(...mug, 0, 2.6, 0);
    m.lathe([[0, 0], [1.25, 0], [1.45, 0.25], [1.5, 2.9], [1.36, 3.0], [1.28, 2.6], [0, 2.55]], 26, lin('#d8402c'), K.clay);
    m.lathe([[1.27, 2.5], [0, 2.5]], 20, lin('#5c2c14'), K.clay);
    m.lathe([[1.51, 1.1], [1.54, 1.5], [1.52, 1.9]], 26, lin('#f4e8d4'), K.clay);
    m.tube([[1.4, 2.4, 0], [2.4, 2.3, 0], [2.5, 1.2, 0], [1.4, 0.8, 0]], 0.25, lin('#d8402c'), K.clay, 14);
    // an open book, face down
    m.at(TABLE.x + 2.4, top, TABLE.z - 0.6, 0, 0.5, 0);
    for (const s of [-1, 1]) {
      m.sheet(8, 1, (a, b) => [s * a * 2.5, 1.0 * (1 - a) ** 1.4 + 0.12, lerp(-2, 2, b)], lin('#2c4c6c'), K.book);
      m.sheet(8, 1, (a, b) => [s * a * 2.35, 0.86 * (1 - a) ** 1.4 + 0.06, lerp(-1.85, 1.85, b)], lin('#f0e4c8'), K.book);
    }
    // a pile by the chair
    for (const [i, c] of [0, 3, 1, 4, 2].entries()) book(37, i * 1.25 + 0.4, 13.5, 6.4 - i * 0.35, 1.2, 4.6 - i * 0.25, covers[c], [0.2, 0.5, 0.05, 0.42, 0.75][i]);
    m.at();

    // --- the armchair --------------------------------------------------------------------------------------------------------
    {
      const parts = [
        [pad([0, 6.0, 0.6], [8.2, 3.2, 8.0], 1.6), 1.2], // base
        [pad([0, 10.1, 1.4], [6.5, 1.9, 7.0], 1.8), 0.5], // cushion
        [pad([0, 17.6, -7.4], [7.6, 11.4, 2.4], 2.2, 0.17), 1.0], // back
        [ball([0, 27.6, -9.2], [7.4, 2.6, 2.4]), 2.0],
      ];
      for (const s of [-1, 1]) {
        parts.push([pad([s * 8.5, 9.2, 0.6], [1.9, 6.0, 8.0], 1.6), 1.0]);
        parts.push([limb([s * 8.7, 14.8, -7], [s * 8.7, 14.5, 7.8], 2.5, 2.5), 0.8]);
        parts.push([pad([s * 8.2, 21.4, -5.6], [1.4, 6.6, 3.4], 1.4, 0.17), 1.4]); // wings
      }
      const f = (x, y, z) => {
        let d = 1e9;
        for (const [q, k] of parts) d = smin(d, q(x, y, z), k);
        // buttons draw the back into diamonds
        if (z < 0 && y > 11 && y < 27 && Math.abs(x) < 7) {
          const row = Math.round((y - 13.4) / 3.6);
          const bx = x - (Math.round(x / 4.4 - (row % 2) * 0.5) + (row % 2) * 0.5) * 4.4;
          const by = y - 13.4 - row * 3.6;
          d += 0.75 * Math.exp(-(bx * bx + by * by) * 0.9);
        }
        return d;
      };
      const g = meshOf(f, [-13, 1.8, -13.5], [13, 32, 11.5], coarse ? 0.8 : 0.62);
      m.at(CHAIR.x, 0, CHAIR.z, 0, CHAIR.ry, 0, CHAIR.s);
      m.add(g, lin(P.chair), K.chair);
      for (const [x, z] of [[-7, 7.4], [7, 7.4], [-7, -7], [7, -7]]) m.at(CHAIR.x, 0, CHAIR.z, 0, CHAIR.ry, 0, CHAIR.s).rod([x * 1.06, 0, z * 1.06], [x, 3.4, z], 0.5, 1.0, darkOak, K.wood, 10);
      // a cushion
      const cu = pad([0, 0, 0], [4.4, 4.0, 1.6], 1.6);
      const cg = meshOf((x, y, z) => cu(x, y, z * (1 + 0.045 * (x * x + y * y) * 0.5)) , [-5.4, -5, -3.2], [5.4, 5, 3.2], 0.6);
      cg.rotateZ(0.5).rotateX(-0.28).translate(-1.6, 15.6, -3.6);
      m.add(cg, lin(P.blanket[1]), K.cloth);
      // the blanket over the near arm, down to the floor
      const side = 1;
      m.sheet(40, 64, (a, b) => {
        const run = b * 27;
        const z = lerp(-5.4, 5.6, a) + Math.sin(b * 5 + a * 2) * 0.5 + 1.2;
        const fold = Math.sin(a * 17 + b * 1.5) * 0.4 * smoothstep(0.42, 0.9, b) + Math.sin(a * 9) * 0.25;
        let x, y;
        const r = 2.95;
        if (run < 6) { x = 8.7 - r * 0.9 - (6 - run) * 0.92; y = 12.55 + 0.35 * Math.sin(a * 8); }
        else if (run < 6 + r * Math.PI) {
          const q = (run - 6) / r;
          x = 8.7 - Math.cos(q) * r;
          y = 14.6 + Math.sin(q) * r - 1.4 * (1 - smoothstep(0, 0.8, q));
        } else { x = 8.7 + r + 0.2; y = 14.6 - (run - 6 - r * Math.PI); }
        return [side * (x + fold), Math.max(y, 0.4), z];
      }, one, K.knit);
      for (let i = 0; i < 34; i++) {
        const a = i / 33;
        const z = lerp(-5.4, 5.6, a) + Math.sin(5 + a * 2) * 0.5 + 1.2;
        const x = 8.7 + 2.95 + 0.2 + Math.sin(a * 17 + 1.5) * 0.4 + Math.sin(a * 9) * 0.25;
        m.rod([x, 3.0, z], [x + rng.range(-0.1, 0.3), 1.2, z + rng.range(-0.2, 0.2)], 0.16, 0.1, lin(P.blanket[0]), K.cloth, 5, true);
      }
      m.at();
    }
    const house = new THREE.Mesh(m.geometry(), mat);
    house.frustumCulled = false;
    scene.add(house);

    // --- the dog ---------------------------------------------------------------------------------------------------------------
    // Lying down, chin on its paws, fast asleep. It looks along +x.
    let dogGeo;
    {
      const body = [
        [ball([3.4, 3.5, 0], [4.6, 3.3, 2.9]), 1], [ball([-1.6, 3.1, 0], [5.2, 2.85, 2.7]), 1.6], [ball([-6.2, 3.3, 0.1], [3.9, 3.2, 3.1]), 1.8],
        [ball([-5.8, 2.8, 2.5], [3.3, 2.8, 1.5]), 0.7], [limb([-7.6, 1.0, 3.6], [-3.0, 0.72, 4.3], 0.95, 0.72), 0.7], [limb([-3.4, 0.72, 4.3], [-1.6, 0.66, 4.5], 0.8, 0.72), 0.5],
        [ball([-5.8, 2.6, -2.5], [3.2, 2.6, 1.5]), 0.8],
        [ball([5.4, 2.7, 2.1], [2.0, 2.5, 1.3]), 1.0], [limb([5.0, 1.0, 2.9], [9.6, 0.8, 3.0], 1.0, 0.82), 0.8], [ball([10.9, 0.78, 3.05], [1.5, 0.78, 0.95]), 0.6],
        [limb([5.0, 1.0, -1.8], [10.6, 0.8, -1.3], 1.0, 0.8), 0.8], [ball([12.0, 0.75, -1.3], [1.5, 0.75, 0.95]), 0.6],
        [limb([6.0, 4.6, 0], [10.6, 4.1, 0.9], 2.3, 1.7), 1.2],
        [ball([11.9, 4.0, 1.0], [2.25, 1.95, 1.95]), 0.5], // skull
        [limb([13.0, 2.9, 1.0], [15.4, 2.25, 1.2], 1.15, 0.86), 0.9], // muzzle
        [ball([13.6, 2.1, 1.05], [1.7, 0.6, 0.85]), 0.6], // jaw
        [limb([-9.4, 2.4, 0.4], [-12.2, 1.1, 2.0], 1.0, 1.15), 1.0], [limb([-12.2, 1.1, 2.0], [-11.2, 0.95, 5.4], 1.15, 1.0), 0.7], [limb([-11.2, 0.95, 5.4], [-8.4, 0.7, 6.8], 1.0, 0.35), 0.6],
      ];
      const ears = [
        [limb([11.3, 5.3, 2.35], [10.3, 2.5, 3.5], 0.8, 1.25, 0.5), 0.2],
        [limb([11.3, 5.3, -0.5], [10.4, 2.6, -1.7], 0.8, 1.2, 0.5), 0.2],
      ];
      const earD = (x, y, z) => Math.min(ears[0][0](x, y, z), ears[1][0](x, y, z));
      const f = (x, y, z) => {
        let d = 1e9;
        for (const [q, k] of body) d = smin(d, q(x, y, z), k);
        for (const [q, k] of ears) d = smin(d, q(x, y, z), k);
        return Math.max(d, 0.05 - y);
      };
      const g = meshOf(f, [-14.5, -0.5, -5], [17.2, 8.2, 8.4], coarse ? 0.42 : 0.33);
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const len = new Float32Array(n);
      const [gold, cream, deep] = [lin('#c07c34'), lin('#eac890'), lin('#8c4c1c')];
      const p = g.attributes.position;
      for (let i = 0; i < n; i++) {
        const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
        const mix = (a, b, t) => a.map((v, q) => lerp(v, b[q], clamp(t, 0, 1)));
        let c = mix(gold, deep, smoothstep(4.5, 7.5, y) * 0.45);
        c = mix(c, cream, (1 - smoothstep(0.6, 2.6, y)) * 0.75);
        const face = smoothstep(12.4, 14.6, x) * (z > -0.6 && z < 3 ? 1 : 0) * (y > 1.3 ? 1 : 0);
        c = mix(c, cream, face * 0.55);
        const ear = 1 - smoothstep(0.02, 0.4, earD(x, y, z));
        c = mix(c, deep, ear * 0.8);
        let l = 0.62;
        l = lerp(l, 0.3, smoothstep(11.6, 13.2, x) * (y > 1.2 ? 1 : 0.9)); // short on the face
        l = lerp(l, 0.35, smoothstep(9, 10.5, x) * (y < 1.7 ? 1 : 0)); // and on the paws
        l = lerp(l, 1.7, smoothstep(-9.4, -11, x)); // a plume of a tail
        l = lerp(l, 1.1, ear * 0.7);
        // the shut eye: a dark curve; the nose
        for (const s of [-1, 1]) {
          const [ex, ey, ez] = [13.0, 4.15 - 0.0, 1.0 + s * 1.38];
          const d = Math.abs(y - (ey - 0.24 * (1 - ((x - ex) / 0.62) ** 2)));
          if (Math.abs(x - ex) < 0.72 && Math.abs(z - ez) < 0.95 && d < 0.27) { c = [0.018, 0.01, 0.008]; l = 0.02; }
        }
        col.set(c, i * 3);
        len[i] = l;
      }
      g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aLen', new THREE.BufferAttribute(len, 1));
      dogGeo = g;
      const shells = coarse ? 8 : 14;
      const ig = new THREE.InstancedBufferGeometry();
      ig.index = g.index;
      for (const k of ['position', 'normal', 'aColor', 'aLen']) ig.setAttribute(k, g.attributes[k]);
      ig.setAttribute('aShell', new THREE.InstancedBufferAttribute(Float32Array.from({ length: shells }, (_, i) => i / (shells - 1)), 1));
      ig.instanceCount = shells;
      const dog = new THREE.Mesh(ig, new THREE.ShaderMaterial({
        name: 'FireDog', uniforms: u,
        vertexShader: /* glsl */ `
          attribute vec3 aColor;
          attribute float aLen;
          attribute float aShell;
          uniform float uTime;
          varying vec3 vWorld;
          varying vec3 vNormal;
          varying vec3 vColor;
          varying vec3 vRest;
          varying vec3 vHair;
          varying vec2 vShell;
          void main() {
            vec3 n = normal;
            // breathing in, and out, and in
            float b = sin(uTime * 1.35) + 0.25 * sin(uTime * 2.7 - 0.8);
            float chest = exp(-dot((position - vec3(1.5, 4.0, 0.0)) / vec3(7.0, 5.0, 6.0), (position - vec3(1.5, 4.0, 0.0)) / vec3(7.0, 5.0, 6.0))) * smoothstep(1.0, 4.0, position.y);
            vec3 p = position + n * chest * 0.2 * b;
            p.y += 0.05 * b * smoothstep(9.0, 12.0, position.x) * smoothstep(1.5, 4.0, position.y);
            // the coat lies back towards the tail and down
            vec3 comb = normalize(vec3(-1.0, -0.62, 0.25 * sign(position.z)) - n * dot(vec3(-1.0, -0.62, 0.25 * sign(position.z)), n) + vec3(1e-4));
            vHair = normalize(n * 0.55 + comb * (0.5 + 1.2 * aShell));
            p += (n * (0.75 - 0.3 * aShell) + comb * 0.85 * aShell) * aLen * aShell;
            p.y = max(p.y, 0.05);
            vRest = position;
            vShell = vec2(aShell, aLen);
            vColor = aColor;
            vec4 w = modelMatrix * vec4(p, 1.0);
            vWorld = w.xyz;
            vNormal = mat3(modelMatrix) * n;
            vHair = mat3(modelMatrix) * vHair;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: NOISE_GLSL + LIGHT + /* glsl */ `
          varying vec3 vWorld;
          varying vec3 vNormal;
          varying vec3 vColor;
          varying vec3 vRest;
          varying vec3 vHair;
          varying vec2 vShell;
          void main() {
            float h = vShell.x;
            float lock = dsNoise3(vRest * vec3(1.1, 1.5, 1.5) + 3.0);
            float hair = dsNoise3(vRest * vec3(4.4, 5.6, 5.6)) * 0.62 + dsNoise3(vRest * vec3(9.0, 12.0, 12.0) + 7.0) * 0.38;
            if (h > 0.0 && (vShell.y < 0.1 || hair + 0.25 * (lock - 0.5) < 0.24 + h * 0.46)) discard;
            vec3 N = vNormal / max(length(vNormal), 1e-4);
            vec3 T = vHair / max(length(vHair), 1e-4);
            vec3 V = normalize(cameraPosition - vWorld);
            vec3 c = vColor * (0.8 + 0.5 * lock) * mix(0.4, 1.18, h) * (0.8 + 0.4 * hair);
            float ao = 0.45 + 0.55 * smoothstep(0.0, 4.0, vRest.y);
            vec3 d = normalize(uFireAt - vWorld);
            vec3 fire = fireLight(vWorld + N * 0.6, N, 0.3);
            float tl = dot(T, d);
            float tv = dot(T, V);
            float shine = pow(max(sqrt(max(1.0 - tl * tl, 0.0)) * sqrt(max(1.0 - tv * tv, 0.0)) - tl * tv, 0.0), 14.0);
            // light coming through the ends of the hair, all along the edge
            float rim = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.4) * h;
            vec3 col = c * (fire * 0.95 + softLight(vWorld, N) * ao * 1.7 + uFire * 0.035 * ao * (0.4 + 0.6 * max(N.x, 0.0) + 0.4 * max(N.y, 0.0)) + windowLight(vWorld, N) * ao);
            col += fire * (shine * 0.22 + rim * 0.9) * mix(c, vec3(1.0, 0.8, 0.5), 0.35);
            gl_FragColor = vec4(max(col, 0.0), 1.0);
          }`,
      }));
      dog.position.set(DOG.x, 0.35, DOG.z);
      dog.rotation.y = DOG.ry;
      dog.scale.setScalar(DOG.s);
      dog.frustumCulled = false;
      scene.add(dog);
      // the nose
      const nm = mesher();
      nm.at(DOG.x, 0.35, DOG.z, 0, DOG.ry, 0, DOG.s);
      nm.add(new THREE.SphereGeometry(0.52, 14, 10).scale(0.85, 0.75, 1.0).translate(16.2, 2.62, 1.25), [0.022, 0.016, 0.016], K.clay);
      const nose = new THREE.Mesh(nm.geometry(), mat);
      nose.frustumCulled = false;
      scene.add(nose);
      addShadowDog(dog);
    }
    function addShadowDog(dog) {
      const o = new THREE.Mesh(dogGeo);
      o.position.copy(dog.position);
      o.quaternion.copy(dog.quaternion);
      o.scale.copy(dog.scale);
      o.frustumCulled = false;
      o.updateMatrixWorld();
      dogGeo.userData.shadow = o;
    }

    // --- outside -------------------------------------------------------------------------------------------------------------------
    const view = new THREE.Mesh(new THREE.PlaneGeometry(WIN.x1 - WIN.x0 + 1, WIN.y1 - WIN.y0 + 1), new THREE.ShaderMaterial({
      name: 'FireWindow', uniforms: u,
      vertexShader: 'varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: NOISE_GLSL + /* glsl */ `
        uniform float uTime;
        uniform vec3 uSky[3];
        uniform vec3 uFire;
        uniform float uAurora;
        uniform float uSnow;
        precision highp sampler3D;
        uniform sampler3D uFog;
        varying vec3 vWorld;
        // a row of firs, loaded with snow: x how much is tree, y how much of that is snow
        vec2 firs(vec2 p, float cell, float tall, float seed) {
          vec2 o = vec2(0.0);
          float id0 = floor(p.x / cell);
          for (int k = -1; k <= 1; k++) {
            float id = id0 + float(k);
            float h = dsHash12(vec2(id, seed));
            float x = p.x - (id + 0.5 + 0.35 * (h - 0.5)) * cell;
            float H = tall * (0.62 + 0.6 * h);
            float y = p.y / H;
            if (y > 1.0) continue;
            float tier = fract(y * 7.0 + 0.1 * sin(x * 3.0 / cell));
            float w = cell * 0.42 * (1.0 - y) * (0.62 + 0.5 * (1.0 - tier)) + 0.012 * cell;
            w += cell * 0.03 * sin(x * 26.0 / cell + y * 60.0) * (1.0 - y);
            float on = 1.0 - smoothstep(w - 0.03 * cell, w + 0.01 * cell, abs(x));
            if (on > o.x) o = vec2(on, smoothstep(0.32, 0.8, tier) * (0.55 + 0.45 * dsNoise(vec2(x * 9.0 / cell, y * 24.0 + h * 9.0))));
          }
          return o;
        }
        void main() {
          vec3 rd = normalize(vWorld - cameraPosition);
          vec2 q = vec2(rd.x / max(-rd.z, 0.05), rd.y / max(-rd.z, 0.05));
          float sky = q.y;
          vec3 c = mix(uSky[1], uSky[0], smoothstep(0.02, 0.24, sky));
          c += uSky[2] * 0.4 * exp(-dot(q - vec2(0.33, 0.12), q - vec2(0.33, 0.12)) * 90.0) * (1.0 - uAurora);
          float moon = length(q - vec2(0.42, 0.125));
          if (uAurora < 0.5) c += uSky[2] * 1.6 * (1.0 - smoothstep(0.0135, 0.0155, moon)) * (0.8 + 0.2 * dsNoise(q * 170.0));
          if (uAurora > 0.5) {
            float w = textureLod(uFog, vec3(q.x * 0.35, uTime * 0.008, 0.3), 0.0).r - 0.5;
            for (int i = 0; i < 2; i++) {
              float yy = sky - 0.055 - 0.04 * float(i) - w * 0.12 - 0.025 * sin(q.x * 11.0 + uTime * 0.07 + float(i) * 2.0);
              float ray = textureLod(uFog, vec3(q.x * 3.0 + w * 0.6, uTime * 0.02 + float(i) * 0.4, 0.7), 0.0).g;
              float band = smoothstep(0.0, 0.03, yy) * exp(-max(yy, 0.0) * (11.0 + 14.0 * (1.0 - ray)));
              c += mix(uSky[2], vec3(0.55, 0.3, 0.9), smoothstep(0.03, 0.14, yy)) * band * (0.35 + 1.1 * ray) * 1.3;
            }
            vec2 st = q * 90.0;
            float h = dsHash12(floor(st));
            c += step(0.965, h) * (1.0 - smoothstep(0.1, 0.4, length(fract(st) - 0.5))) * 0.8 * smoothstep(0.03, 0.09, sky);
          }
          float lum = dot(uSky[1], vec3(0.33));
          vec3 snowC = mix(uSky[1], uSky[2], 0.55) * 0.75;
          // far hill, three rows of trees, near drift
          float hill = 0.045 + 0.025 * sin(q.x * 9.0 + 1.0) + 0.02 * dsNoise(vec2(q.x * 20.0, 1.0));
          c = mix(c, mix(uSky[1], snowC, 0.5) * 0.85, 1.0 - smoothstep(hill - 0.004, hill + 0.004, sky));
          for (int i = 0; i < 3; i++) {
            float f = float(i);
            float cell = 0.021 + 0.017 * f * (1.0 + 0.3 * f);
            float base = 0.012 - 0.03 * f + 0.008 * sin(q.x * (9.0 - f) + f * 2.0);
            vec2 t = firs(vec2(q.x + f * 0.37 + cameraPosition.x * 0.0004 * f, sky - base), cell, 0.05 + 0.038 * f, f + 2.0);
            vec3 dark = mix(uSky[0] * 0.35, uSky[1] * 0.3, 0.3) * (1.1 - 0.25 * f) + uSky[1] * (0.16 - 0.06 * f);
            c = mix(c, mix(dark, snowC * (0.75 - 0.1 * f), t.y), t.x * smoothstep(-0.002, 0.002, sky - base));
            c = mix(c, snowC * (0.8 - 0.06 * f), 1.0 - smoothstep(base - 0.004, base + 0.004, sky));
          }
          // light from the window lies on the drift outside
          c += uFire * vec3(1.0, 0.8, 0.6) * 0.12 * (1.0 - smoothstep(-0.2, -0.05, sky));
          // falling snow, near and far
          for (int i = 0; i < 4; i++) {
            float f = float(i);
            float s = 46.0 - 9.5 * f;
            vec2 g = q * s + vec2(sin(uTime * 0.25 + f + q.y * 3.0) * 0.6 + f * 3.7 + uTime * 0.25, uTime * (1.15 + 0.3 * f));
            vec2 id = floor(g);
            float h = dsHash12(id + f * 17.0);
            vec2 o = g - id - 0.5 - 0.32 * vec2(sin(h * 60.0 + uTime * 0.8), cos(h * 90.0));
            float r = 0.09 + 0.09 * fract(h * 7.0);
            c += (snowC * 0.9 + 0.1) * step(h, 0.55 * uSnow + 0.05) * (1.0 - smoothstep(r * 0.3, r, length(o))) * (0.45 + 0.15 * f);
          }
          // frost creeping in from the corners of every pane, and a breath of the fire in the glass
          vec2 w = vec2((vWorld.x - ${WIN.x0.toFixed(1)}) / ${((WIN.x1 - WIN.x0) / 4).toFixed(2)}, (vWorld.y - ${WIN.y0.toFixed(1)}) / ${((WIN.y1 - WIN.y0) / 3).toFixed(2)});
          vec2 e = min(fract(w), 1.0 - fract(w));
          float corner = 1.0 - smoothstep(0.0, 0.42, length(e * vec2(1.0, 1.1)) + 0.25 * dsNoise(vWorld.xy * 1.7) - 0.12);
          float fern = dsNoise(vWorld.xy * vec2(3.0, 3.6) + dsNoise(vWorld.xy * 2.0) * 3.0) * 0.6 + dsNoise(vWorld.xy * 11.0) * 0.4;
          c = mix(c, snowC * 0.95, clamp(corner * (0.35 + 0.9 * fern), 0.0, 0.85));
          c += uFire * 0.03 * exp(-dot(vWorld.xy - vec2(30.0, 20.0), vWorld.xy - vec2(30.0, 20.0)) * 0.012);
          gl_FragColor = vec4(max(c, 0.0), 1.0);
        }`,
    }));
    view.position.set((WIN.x0 + WIN.x1) / 2, (WIN.y0 + WIN.y1) / 2, WIN.z - 0.9);
    view.frustumCulled = false;
    scene.add(view);

    // --- the fire --------------------------------------------------------------------------------------------------------------------
    const box = { w: 21, h: 21, d: 7 };
    const flame = new THREE.Mesh(new THREE.BoxGeometry(box.w, box.h, box.d), new THREE.ShaderMaterial({
      name: 'FireFlames', uniforms: { ...u, uSeed: { value: rng.range(0, 1) } }, defines: { STEPS: coarse ? 16 : 26 },
      vertexShader: 'varying vec3 vLocal; varying vec3 vEye; void main() { vLocal = position; vEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        precision highp sampler3D;
        uniform sampler3D uFog;
        uniform float uTime;
        varying vec3 vLocal;
        varying vec3 vEye;
        const vec3 B = vec3(${(box.w / 2).toFixed(2)}, ${(box.h / 2).toFixed(2)}, ${(box.d / 2).toFixed(2)});
        // how hot it is here: over 0 inside the flame
        float heat(vec3 p) {
          float y = (p.y + B.y) / (2.0 * B.y);
          float up = uTime * 0.62;
          // slow leaning, then curls that stretch as they rise
          vec3 a = textureLod(uFog, vec3(p.x * 0.028, y * 0.3 - up * 0.5, p.z * 0.05 + uTime * 0.02), 0.0).rgb - 0.5;
          p.x += a.x * 7.5 * y;
          p.z += a.y * 3.0 * y;
          vec3 b = textureLod(uFog, vec3(p.x * 0.075, p.y * 0.034 - up, p.z * 0.1 + 0.3), 0.0).rgb - 0.5;
          p.x += b.x * 3.4 * (0.25 + y);
          float c = textureLod(uFog, vec3(p.x * 0.17, p.y * 0.07 - up * 1.7, p.z * 0.2), 0.0).a - 0.5;
          // tongues: one tall, others that come and go
          float t = -1.0;
          for (int i = 0; i < 5; i++) {
            float f = float(i);
            float x = (f - 2.0) * 3.1 + 0.8 * sin(uTime * 0.7 + f * 2.1);
            float H = (i == 2 ? 1.0 : 0.66 - 0.1 * abs(f - 2.0) + 0.1 * sin(f * 4.0)) * (0.86 + 0.14 * sin(uTime * (1.9 + 0.4 * f) + f * 1.7) + 0.6 * a.z);
            float q = clamp(y / max(H, 0.1), 0.0, 1.6);
            float w = (1.0 - q) * 1.0;
            float r = length(vec2((p.x - x) / 3.0, (p.z - 0.6 * sin(f * 2.4)) / 2.2)) / (0.34 + 0.7 * sqrt(clamp(q * 2.4, 0.0, 1.0)) * (1.0 - 0.55 * q));
            t = max(t, w - r * r * 0.62 - 0.12 * q);
          }
          return t + c * 0.8 * (0.3 + y) + 0.1;
        }
        void main() {
          vec3 rd = normalize(vLocal - vEye);
          vec3 inv = 1.0 / (abs(rd) + 1e-4) * vec3(rd.x < 0.0 ? -1.0 : 1.0, rd.y < 0.0 ? -1.0 : 1.0, rd.z < 0.0 ? -1.0 : 1.0);
          vec3 t0 = (-B - vEye) * inv, t1 = (B - vEye) * inv;
          vec3 lo3 = min(t0, t1), hi3 = max(t0, t1);
          float lo = max(max(lo3.x, lo3.y), max(lo3.z, 0.0));
          float hi = min(hi3.x, min(hi3.y, hi3.z));
          if (hi <= lo) discard;
          float dt = (hi - lo) / float(STEPS);
          float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          vec3 sum = vec3(0.0);
          for (int i = 0; i < STEPS; i++) {
            vec3 p = vEye + rd * (lo + (float(i) + j) * dt);
            float h = heat(p);
            if (h <= 0.0) continue;
            float y = (p.y + B.y) / (2.0 * B.y);
            // bright skin, clearer heart; white-gold low down, orange and red at the tips
            float skin = smoothstep(0.0, 0.05, h) * (0.3 + 0.7 * exp(-h * 5.0)) * (0.3 + 1.4 * textureLod(uFog, vec3(p.x * 0.24, p.y * 0.06 - uTime * 1.25, p.z * 0.2 + 0.5), 0.0).b);
            vec3 c = mix(vec3(1.0, 0.13, 0.012), vec3(1.0, 0.42, 0.06), smoothstep(0.02, 0.22, h));
            c = mix(c, vec3(1.0, 0.7, 0.24), smoothstep(0.2, 0.6, h) * (1.0 - 0.7 * y));
            c = mix(c, vec3(0.2, 0.32, 1.0) * 0.7, (1.0 - smoothstep(0.0, 0.1, y)) * 0.5);
            sum += c * skin * smoothstep(0.0, 0.07, y);
          }
          sum *= dt * 0.46;
          gl_FragColor = vec4(min(sum, vec3(9.0)), 1.0);
        }`,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    flame.position.set(FIRE.x, 3.4 + box.h / 2, FIRE.z + 0.8);
    flame.frustumCulled = false;
    flame.renderOrder = 3;
    scene.add(flame);

    // --- small lights: candle flames, sparks, the glow in the air, steam --------------------------------------------------------------------
    {
      const n = flames.length;
      const sparks = coarse ? 26 : 48;
      const total = n + sparks + 1 + 3;
      const pos = new Float32Array(total * 3);
      const data = new Float32Array(total * 4); // kind, size, seed, -
      flames.forEach(([x, y, z], i) => { pos.set([x, y + 0.35, z], i * 3); data.set([0, 1.7, rng.next(), 0], i * 4); });
      for (let i = 0; i < sparks; i++) { pos.set([FIRE.x + rng.range(-6, 6), 5, FIRE.z + rng.range(-1, 3.5)], (n + i) * 3); data.set([1, 0.22, rng.next(), rng.next()], (n + i) * 4); }
      pos.set([FIRE.x, 11, HEARTH.front + 1.5], (n + sparks) * 3);
      data.set([2, 46, 0, 0], (n + sparks) * 4);
      for (let i = 0; i < 3; i++) { pos.set([mug[0], mug[1] + 6.8, mug[2]], (n + sparks + 1 + i) * 3); data.set([3, 4.6, i / 3, 0], (n + sparks + 1 + i) * 4); }
      const quad = new THREE.InstancedBufferGeometry();
      quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      quad.setAttribute('aAt', new THREE.InstancedBufferAttribute(pos, 3));
      quad.setAttribute('aData', new THREE.InstancedBufferAttribute(data, 4));
      quad.instanceCount = total - 2;
      const glow = new THREE.Mesh(quad, new THREE.ShaderMaterial({
        name: 'FireGlow', uniforms: u,
        vertexShader: /* glsl */ `
          attribute vec3 aAt;
          attribute vec4 aData;
          uniform float uTime;
          varying vec2 vP;
          varying vec4 vData;
          varying float vA;
          void main() {
            vec3 at = aAt;
            vA = 1.0;
            vec2 size = vec2(aData.y);
            if (aData.x == 1.0) { // a spark: up, wavering, and gone
              float life = fract(uTime * (0.24 + 0.2 * aData.z) + aData.w);
              float round1 = floor(uTime * (0.24 + 0.2 * aData.z) + aData.w);
              float h = fract(sin(round1 * 12.9 + aData.z * 78.0) * 43758.5);
              at += vec3((h - 0.5) * 7.0 + sin(life * 9.0 + h * 20.0) * 1.6 * life, life * (10.0 + 14.0 * aData.z), (h - 0.5) * 2.0 + life * 2.5);
              vA = (1.0 - life) * step(h, 0.7) * smoothstep(0.0, 0.08, life);
            }
            if (aData.x == 3.0) size = vec2(3.2, 6.2);
            vP = position.xy;
            vData = aData;
            vec4 mv = viewMatrix * vec4(at, 1.0);
            mv.xy += position.xy * size;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: NOISE_GLSL + /* glsl */ `
          uniform float uTime;
          uniform vec3 uFire;
          uniform vec3 uMoon;
          varying vec2 vP;
          varying vec4 vData;
          varying float vA;
          void main() {
            vec3 c = vec3(0.0);
            float r = length(vP);
            if (vData.x == 0.0) {
              float t = uTime * 3.0 + vData.z * 40.0;
              vec2 p = vP * vec2(1.0, 1.0);
              p.x += 0.07 * sin(t) * smoothstep(-0.4, 1.0, p.y);
              float y = clamp((p.y + 0.34) / (0.95 + 0.06 * sin(t * 1.7)), 0.0, 1.0);
              float w = 0.21 * sqrt(max(y * 3.4, 0.0)) * (1.0 - y);
              float on = (1.0 - smoothstep(w * 0.45, w + 0.03, abs(p.x))) * step(-0.34, p.y) * step(y, 0.999);
              c = mix(vec3(1.0, 0.72, 0.32), vec3(1.0, 0.42, 0.1), y) * on * 5.0;
              c += vec3(1.0, 0.5, 0.18) * 0.32 * pow(max(1.0 - r, 0.0), 2.5);
            } else if (vData.x == 1.0) c = vec3(1.0, 0.45, 0.1) * 7.0 * vA * (1.0 - smoothstep(0.2, 1.0, r));
            else if (vData.x == 2.0) c = uFire * 0.05 * pow(max(1.0 - r, 0.0), 2.0);
            else {
              float y = vP.y * 0.5 + 0.5;
              float t = uTime * 0.16;
              float sway = (dsNoise(vec2(y * 1.7 - t * 1.4, 4.0)) - 0.5) * 1.5 * y + (dsNoise(vec2(y * 4.0 - t * 2.6, 9.0)) - 0.5) * 0.6 * y;
              float d = abs(vP.x - sway * 0.8);
              float body = dsNoise(vec2(vP.x * 3.0 + sway, y * 4.0 - t * 4.0)) * 0.6 + 0.5 * dsNoise(vec2(vP.x * 7.0, y * 8.0 - t * 7.0));
              float w = 0.1 + 0.42 * y;
              c = (vec3(0.16, 0.13, 0.12) + uMoon * 0.12 + uFire * 0.025) * smoothstep(0.34, 0.95, body) * (1.0 - smoothstep(0.1, w + 0.12, d)) * smoothstep(0.0, 0.12, y) * (1.0 - smoothstep(0.35, 1.0, y)) * 0.75;
            }
            gl_FragColor = vec4(max(c, 0.0), 1.0);
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      glow.frustumCulled = false;
      glow.renderOrder = 5;
      scene.add(glow);
    }

    // --- shadows thrown by the fire -------------------------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const eye = new THREE.PerspectiveCamera(138, 1, 4.5, 190);
    u.uShadowMap.value = depth;
    const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const dark = new THREE.Scene();
    const casts = new THREE.Mesh(house.geometry, flat);
    casts.frustumCulled = false;
    const dogShade = dogGeo.userData.shadow;
    dogShade.material = flat;
    dark.add(casts, dogShade);
    const keeper = new THREE.Object3D();
    keeper.dispose = () => { map.dispose(); depth.dispose(); flat.dispose(); fog.dispose(); dogGeo.dispose(); };
    scene.add(keeper);

    const room = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.ShaderMaterial({
      name: 'FireDark',
      vertexShader: 'void main() { gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 400.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.004, 0.003, 0.004, 1.0); }',
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }));
    room.frustumCulled = false;
    room.renderOrder = -999;
    scene.add(room);

    const amb0 = u.uAmb.value.clone();
    let turn = 0;
    function update(t) {
      const n = Math.sin(t * 7.3) * 0.32 + Math.sin(t * 11.9 + 1.3) * 0.26 + Math.sin(t * 17.7 + 4) * 0.16 + Math.sin(t * 2.7) * 0.4 + Math.sin(t * 1.13 + 2) * 0.4;
      const k = 1.02 + 0.115 * n;
      u.uFire.value.copy(fireColour).multiplyScalar(2.7 * k);
      u.uAmb.value.copy(amb0).multiplyScalar(0.55 + 0.45 * k);
      u.uFireAt.value.set(FIRE.x + 0.7 * Math.sin(t * 3.1) + 0.45 * Math.sin(t * 7.7 + 1), FIRE.y + 2.0 + 0.55 * n, FIRE.z + 0.4 * Math.sin(t * 4.3));
      if (turn++ % 2) return; // every other frame is plenty
      eye.position.copy(u.uFireAt.value);
      eye.lookAt(eye.position.x, eye.position.y - 0.5, 100);
      eye.updateMatrixWorld();
      u.uShadowMatrix.value.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse);
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(dark, eye);
      renderer.setRenderTarget(before);
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.042);
        const c = Math.cos(t * 0.031 + 0.4);
        pos.set(lerp(4 + 15 * s, 2 + 9 * s, tall), lerp(25 + 4 * c, 29 + 4 * c, tall), lerp(56 - 4 * c, 70, tall));
        look.set(lerp(3 + 5 * s, -1 + 7 * s, tall), lerp(14.5, 15, tall), -22);
      },
    };
  },
};
