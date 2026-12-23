import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A countryside made of wool. The hills are one patchwork blanket: every patch is worked in its own
// colours and pattern, and the stitches are drawn in distances measured along the cloth, so they
// climb and turn with the ground. Trees are pom-poms, the river is a skein of blue yarn, and the
// clouds are cotton wool on threads.

const MOODS = {
  spring: {
    sun: [-92, 40], sunColor: ['#ffeec8', 2.8], hemi: [['#b4d4f6', 0.6], ['#c8b88a', 0.34]],
    hills: ['#6fae4a', '#8fc45a', '#4f9552', '#b8d46a', '#5aa67a', '#e2d67c'], accents: ['#fff4d8', '#3f7f4a', '#f4e08a', '#f7b8c4'],
    far: ['#7fb0a0', '#a4c4c8'], snow: '#fbf7ee', sky: ['#ffe6c0', '#a9dcf0', '#4fa6de'], disc: ['#ffc832', 1.6], cloud: ['#ffffff', 1.0],
    river: ['#2f7fc0', '#5aaee0', '#9fd8f0', '#f4fbff'], poms: ['#4f9a48', '#86bc4c', '#f29ab4', '#f4c84a', '#3f8a6a'], cones: ['#3f7f56', '#6faa5a'],
    walls: ['#fff2dc', '#f7d8c0', '#e4ecf2'], roofs: ['#d2553f', '#c8783c', '#4f7fa8'], glow: 0.25, flowers: ['#ff7f9a', '#fff4e4', '#ffcb3c', '#b48ae0', '#ff8f5a'], air: '#cfe6f0', haze: 0.46,
    post: { exposure: 0.86, bloom: [0.12, 0.5, 1.1], vignette: 0.24, grade: { contrast: 1.08, saturation: 1.14, lift: '#040302', gain: '#fffdf8' } },
  },
  sunset: {
    sun: [-84, 21], sunColor: ['#ffa468', 2.9], hemi: [['#a890d0', 0.6], ['#c07a58', 0.38]],
    hills: ['#c86a4a', '#e0a048', '#a84a5a', '#d88a5a', '#8a4a72', '#e8c070'], accents: ['#ffe8c8', '#7a2f4a', '#f4b860', '#f0a0a0'],
    far: ['#8a5a8a', '#b07a9a'], snow: '#ffdcc8', sky: ['#ffd08a', '#f0908a', '#7a62a8'], disc: ['#ff7f3c', 1.7], cloud: ['#ffd8c8', 0.85],
    river: ['#4a4a9a', '#7a6ac0', '#e8a0a8', '#ffe0c0'], poms: ['#d8683a', '#e8a23a', '#a83a4a', '#f0c050', '#7a5a4a'], cones: ['#6a4a5a', '#a85a4a'],
    walls: ['#ffe8cc', '#f4c8a8', '#e8d0d8'], roofs: ['#8a3a4a', '#5a4a7a', '#b8503a'], glow: 0.9, flowers: ['#ffd070', '#fff0dc', '#ff8a70', '#d070a0', '#ffb040'], air: '#f0b0a0', haze: 0.6,
    post: { exposure: 0.92, bloom: [0.2, 0.55, 1.0], vignette: 0.32, grade: { contrast: 1.05, saturation: 1.06, lift: '#0c0608', gain: '#fffaf4' } },
  },
  winter: {
    sun: [-90, 33], sunColor: ['#ffeede', 2.0], hemi: [['#b8ccec', 0.8], ['#c0c4d8', 0.5]],
    hills: ['#f0ece4', '#c8d4e2', '#b8383c', '#e4e4ea', '#5f7fa4', '#f4f0e8'], accents: ['#b8383c', '#f8f4ec', '#2f4a72', '#ffffff'],
    far: ['#9fb4cc', '#c0cede'], snow: '#ffffff', sky: ['#f4e4e0', '#bccce4', '#7f9cc8'], disc: ['#ffd07a', 1.6], cloud: ['#ffffff', 0.95],
    river: ['#6fa0cc', '#a4cce4', '#d8eef8', '#ffffff'], poms: ['#ffffff', '#dfe8f2', '#b8383c', '#5f8a78', '#f4f0e8'], cones: ['#2f6a56', '#4a8a72'],
    walls: ['#f4e8d8', '#c04a44', '#e4ecf4'], roofs: ['#f8f8fa', '#eef2f8', '#f8f4f0'], glow: 0.8, flowers: ['#ffffff', '#d8485a', '#f0f4fa', '#e8c060', '#b8d0e8'], air: '#dde6f2', haze: 0.6, flakes: 1,
    post: { exposure: 0.84, bloom: [0.14, 0.55, 1.1], vignette: 0.24, grade: { contrast: 1.07, saturation: 1.08, lift: '#04060a', gain: '#ffffff' } },
  },
  night: {
    sun: [-82, 40], sunColor: ['#a8c0ff', 1.25], hemi: [['#5a70c0', 0.5], ['#3a3a68', 0.42]],
    hills: ['#2f6a6a', '#3a5a8a', '#4a4a8a', '#2a7a72', '#5a5aa0', '#3f7f8a'], accents: ['#dfe8ff', '#1f3a5a', '#f0d080', '#8fa8e8'],
    far: ['#3a4a86', '#4a5a9a'], snow: '#c8d4f8', sky: ['#4a5aa8', '#26327a', '#141a4a'], disc: ['#f4f0dc', 1.9], cloud: ['#8fa0dc', 0.55],
    river: ['#24409a', '#3f70d0', '#7fb8f0', '#d8ecff'], poms: ['#2f7a6a', '#4a5a9a', '#6a4a8a', '#3f8a8a', '#4a6ab0'], cones: ['#2a5a5a', '#3a4a7a'],
    walls: ['#e0d8d0', '#b8a8c0', '#a8b8d8'], roofs: ['#8a3a5a', '#4a3a7a', '#2f5a7a'], glow: 2.4, flowers: ['#a8b8ff', '#ffffff', '#ffe08a', '#d8a0f0', '#80e0e0'], air: '#4a5a9a', haze: 0.5, stars: 1,
    post: { exposure: 1.12, bloom: [0.34, 0.6, 0.95], vignette: 0.38, grade: { contrast: 1.05, saturation: 1.08, lift: '#04040c', gain: '#ffffff' } },
  },
};

// A mesh collector: everything solid ends up in one buffer per group

function mesher() {
  const pos = [];
  const nor = [];
  const col = [];
  const inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const put = (x, y, z, nx, ny, nz, c, k, e, u, w) => {
    v.set(x, y, z).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(nx, ny, nz).applyMatrix3(NM);
    const l = v.length() || 1;
    nor.push(v.x / l, v.y / l, v.z / l);
    col.push(c[0], c[1], c[2]);
    inf.push(k, e, u, w);
  };
  const api = {
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
      M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    set(matrix) {
      M = matrix;
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    // any three.js geometry; colour is a triple or a function of the local point
    add(geo, color, k = 0, e = 0) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const uv = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        const c = typeof color === 'function' ? color(p.getX(i), p.getY(i), p.getZ(i)) : color;
        put(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), c, k, e, uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      }
      g.dispose();
      geo.dispose();
      return api;
    },
    box: (x, y, z, w, h, d, color, k = 0, e = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      return api.add(g, color, k, e);
    },
    lathe: (profile, seg, color, k = 0, e = 0) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k, e),
    // fn(u, v) gives a point; normals come from neighbouring points
    grid(nu, nv, fn, color, k = 0, e = 0) {
      const P = [];
      const A = new THREE.Vector3();
      const B = new THREE.Vector3();
      for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
          const u = i / nu;
          const w = j / nv;
          const h = 0.004;
          const [cu, cw] = [clamp(u, h, 1 - h), clamp(w, h * 4, 1 - h * 4)];
          A.set(...fn(cu + h, cw)).sub(B.set(...fn(cu - h, cw)));
          const D = new THREE.Vector3(...fn(cu, cw + h)).sub(B.set(...fn(cu, cw - h)));
          A.cross(D);
          const l = A.length() || 1;
          const c = typeof color === 'function' ? color(u, w) : color;
          P.push([...fn(u, w), A.x / l, A.y / l, A.z / l, c, u, w]);
        }
      }
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const a = j * (nu + 1) + i;
          for (const q of [a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1]) {
            const o = P[q];
            put(o[0], o[1], o[2], o[3], o[4], o[5], o[6], k, e, o[7], o[8]);
          }
        }
      }
      return api;
    },
    rod(a, b, r0, r1, color, k = 0, sides = 5) {
      const A = new THREE.Vector3(...a);
      const B = new THREE.Vector3(...b);
      const D = B.clone().sub(A);
      const g = new THREE.CylinderGeometry(r1, r0, D.length(), sides, 1, true);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.clone().normalize()));
      g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
      return api.add(g, color, k);
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 4));
      g.computeBoundingSphere();
      return g;
    },
  };
  return api;
}



const K = { felt: 1, knit: 2, cord: 3, pom: 4, wood: 5, button: 6, glow: 7 };
const STITCH = 0.44; // the width of one stitch on the hills

// The drawing of a stitch. p counts wales across and courses up; the answer is the height of the
// yarn there, and which stitch it belongs to.
const KNIT_GLSL = /* glsl */ `
  float knitLeg(vec2 q, float row, vec2 seedId) {
    // one leg of the V: a fat strand leaning outwards, over the one above it
    vec2 d = vec2((q.x - 0.25) / 0.3, (q.y - row - 0.5) / 0.74);
    return sqrt(max(1.0 - dot(d, d), 0.0));
  }
  vec3 knitAt(vec2 p) {
    float col = floor(p.x);
    vec2 q = vec2(abs(p.x - col - 0.5), 0.0);
    q.y = p.y - q.x * 1.25;
    float row = floor(q.y);
    float a = knitLeg(q, row, vec2(0.0));
    float b = knitLeg(q, row - 1.0, vec2(0.0)) - 0.12;
    float c = knitLeg(q, row + 1.0, vec2(0.0)) - 0.12;
    float h = max(a, max(b, c));
    float r = a >= b && a >= c ? row : (b >= c ? row - 1.0 : row + 1.0);
    // the plies of the yarn, twisted round each other
    float side = p.x - col < 0.5 ? -1.0 : 1.0;
    float ply = sin((q.y - r) * 9.0 + q.x * 26.0 + side);
    return vec3(max(h, 0.0) + 0.07 * ply * step(0.25, h), col, r);
  }`;

const LIGHT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSun;
  uniform vec3 uSunCol;
  uniform vec3 uHemiUp;
  uniform vec3 uHemiDown;
  uniform vec4 uAir;
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  float sq(float x) { return x * x; }
  float shadowAt(vec3 P, vec3 N) {
    vec4 s = uShadowMatrix * vec4(P + N * 0.16, 1.0);
    vec3 q = s.xyz * 0.5 + 0.5;
    if (q.x < 0.01 || q.x > 0.99 || q.y < 0.01 || q.y > 0.99 || q.z > 0.999) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 6; i++) {
      float a = turn + float(i) * 2.4;
      lit += step(q.z - 0.0015, texture2D(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * 0.0021).r);
    }
    return lit / 6.0;
  }
  // wool: light wraps round it, and the loose fibres catch it at the edges
  vec3 woolLight(vec3 c, vec3 N, vec3 base, vec3 V, float sh, float ao) {
    float nl = dot(N, uSun);
    float wrap = clamp((nl + 0.28) / 1.28, 0.0, 1.0);
    float rim = pow(clamp(1.0 - max(dot(base, V), 0.0), 0.0, 1.0), 2.6);
    vec3 amb = mix(uHemiDown, uHemiUp, N.y * 0.5 + 0.5);
    vec3 col = c * (uSunCol * wrap * mix(0.12, 1.0, sh) * 0.62 + amb * ao);
    return col + (c * 0.6 + 0.12) * rim * (uSunCol * 0.24 * mix(0.3, 1.0, sh) * (0.4 + 0.6 * max(dot(-V, uSun) * 0.5 + 0.5, 0.0)) + amb * 0.4);
  }
  vec3 airAt(vec3 c, vec3 P) {
    float d = length(cameraPosition - P);
    float a = uAir.a * (1.0 - exp(-sq(max(d - 26.0, 0.0) / 105.0)));
    return mix(c, uAir.rgb, a);
  }`;

export default {
  id: 'knitted-hills',
  title: 'Knitted Hills',
  subtitle: 'Woollen hills, pom-pom trees, a river of blue yarn and a button for a sun',
  swatch: ['#6fae4a', '#ffc93c'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['spring', 'sunset', 'winter', 'night']);
    const P = MOODS[name];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = (hex, k = 1) => new THREE.Color(...lin(hex, k));
    const sun = sunDirection(P.sun[0], P.sun[1]);
    atmo.set({ sunDir: sun, sunColor: P.sunColor, fog: { density: 0 } });
    const u = {
      uTime: atmo.uniforms.uTime,
      uSun: { value: sun }, uSunCol: { value: colour(...P.sunColor) },
      uHemiUp: { value: colour(...P.hemi[0]) }, uHemiDown: { value: colour(...P.hemi[1]) },
      uAir: { value: new THREE.Vector4(...lin(P.air), P.haze) },
      uShadowMap: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() },
    };
    const shader = (key, vertexShader, fragmentShader, uniforms = {}, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: { ...u, ...uniforms }, vertexShader, fragmentShader: NOISE_GLSL + LIGHT + KNIT_GLSL + fragmentShader, ...extra });

    // --- the lie of the blanket --------------------------------------------------------------------------
    const o = rng.range(0, 60);
    const riverX = (z) => 4.5 + 8.6 * Math.sin(z * 0.062 + 0.35) + 3 * Math.sin(z * 0.023 + 2) - 0.05 * Math.min(z, 0);
    const riverY = (z) => -0.4 + 5.2 * smoothstep(10, -75, z);
    const raw = (x, z) => {
      const back = smoothstep(-34, -104, z);
      let h = 1.6 + 3.4 * noise.noise(x * 0.034 + o, z * 0.042) + 1.5 * noise.noise(x * 0.075, z * 0.08 + o);
      h += 5.5 * smoothstep(10, -40, z) + back * 15 * (0.75 + 0.55 * noise.noise(x * 0.028 + 3, z * 0.02 + o));
      h += 5 * smoothstep(20, 62, Math.abs(x)) * smoothstep(24, -10, z);
      // steep little mountains along the very back
      h += smoothstep(-84, -112, z) * 17 * Math.pow(Math.max(0, 0.5 + 0.62 * noise.noise(x * 0.05 + o * 2, 7)), 1.4);
      return h;
    };
    const heightAt = (x, z) => {
      const d = Math.abs(x - riverX(z));
      return lerp(riverY(z), Math.max(raw(x, z), riverY(z) + 0.3), smoothstep(2.4, 13, d) * 0.999);
    };
    const normalAt = (x, z) => new THREE.Vector3(heightAt(x - 0.3, z) - heightAt(x + 0.3, z), 0.6, heightAt(x, z - 0.3) - heightAt(x, z + 0.3)).normalize();
    const onGround = (x, z, yaw = 0, s = 1, lean = 1, sink = 0) => {
      const n = new THREE.Vector3(0, 1, 0).lerp(normalAt(x, z), lean).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
      return new THREE.Matrix4().compose(new THREE.Vector3(x, heightAt(x, z) - sink, z), q, new THREE.Vector3(s, s, s));
    };

    const blanket = (nx, nz, xa, xb, za, zb, bend) => {
      const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
      const nor = new Float32Array(pos.length);
      const along = new Float32Array((nx + 1) * (nz + 1) * 2);
      const zs = Array.from({ length: nz + 1 }, (_, j) => lerp(za, zb, Math.pow(j / nz, bend)));
      const xs = Array.from({ length: nx + 1 }, (_, i) => { const t = (i / nx) * 2 - 1; return lerp(xa, xb, 0.5 + 0.5 * Math.sign(t) * Math.pow(Math.abs(t), 1.25)); });
      const mid = nx >> 1;
      for (let j = 0; j <= nz; j++) {
        for (let i = 0; i <= nx; i++) {
          const k = j * (nx + 1) + i;
          pos.set([xs[i], heightAt(xs[i], zs[j]), zs[j]], k * 3);
          nor.set(normalAt(xs[i], zs[j]).toArray(), k * 3);
        }
        // how far along the cloth each corner is, both ways
        const len = (a, b) => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1]);
        const row = j * (nx + 1);
        along[(row + mid) * 2] = xs[mid];
        for (let i = mid + 1; i <= nx; i++) along[(row + i) * 2] = along[(row + i - 1) * 2] + len(row + i, row + i - 1);
        for (let i = mid - 1; i >= 0; i--) along[(row + i) * 2] = along[(row + i + 1) * 2] - len(row + i, row + i + 1);
        for (let i = 0; i <= nx; i++) {
          const k = row + i;
          along[k * 2 + 1] = j ? along[(k - nx - 1) * 2 + 1] + Math.hypot(pos[k * 3 + 1] - pos[(k - nx - 1) * 3 + 1], pos[k * 3 + 2] - pos[(k - nx - 1) * 3 + 2]) : -za;
        }
      }
      const index = [];
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i; const b = a + nx + 1; index.push(a, a + 1, b + 1, a, b + 1, b); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('aAlong', new THREE.BufferAttribute(along, 2));
      g.setIndex(index);
      return g;
    };

    // places where people live, and the lane between them
    const homes = [
      { x: -10.5, z: -7, yaw: 0.45, s: 1.25 }, { x: -21, z: -22, yaw: 0.7, s: 1.05 }, { x: 20, z: -17, yaw: -0.5, s: 1.1 },
      { x: 27, z: -36, yaw: -0.6, s: 1.1 }, { x: -7, z: -45, yaw: 0.2, s: 1.15 }, { x: -34, z: -48, yaw: 0.6, s: 1.2 },
    ];
    const lane = [[-14, 30], [-9, 14], [-7.4, 3], [-7, -5], [-3, -12], [6, -17.5], [16, -15], [23, -26], [26, -40]];
    const lanePoints = new THREE.CatmullRomCurve3(lane.map(([x, z]) => new THREE.Vector3(x, 0, z))).getPoints(23).map((p) => new THREE.Vector2(p.x, p.z));

    const groundUniforms = {
      uHills: { value: P.hills.map((h) => colour(h)) }, uAccents: { value: P.accents.map((h) => colour(h)) }, uFar: { value: P.far.map((h) => colour(h)) }, uSnow: { value: colour(P.snow) },
      uLane: { value: lanePoints }, uShell: { value: 0 }, uSeed: { value: rng.range(0, 90) },
    };
    const groundVs = /* glsl */ `
      attribute vec2 aAlong;
      uniform float uShell;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec2 vAlong;
      varying float vShell;
      void main() {
        float s = uShell;
        #ifdef USE_INSTANCING
          s = float(gl_InstanceID + 1);
        #endif
        vShell = s;
        vAlong = aAlong;
        vNormal = normal;
        vWorld = position + normal * s * 0.034;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`;
    // which patch of the blanket a point is in, and its colours
    const PATCH = /* glsl */ `
      uniform vec3 uHills[6];
      uniform vec3 uAccents[4];
      uniform vec3 uFar[2];
      uniform vec3 uSnow;
      uniform vec2 uLane[24];
      uniform float uSeed;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec2 vAlong;
      varying float vShell;
      const float CELL = 15.0;
      // nearest patch, and the seam to its neighbour: xy id, z distance to the seam, w place along it
      vec4 patchAt(vec2 p) {
        vec2 g = p / CELL;
        vec2 i0 = floor(g);
        float d1 = 1e3;
        vec2 best = vec2(0.0);
        vec2 at = vec2(0.0);
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 id = i0 + vec2(float(i), float(j));
          vec2 c = id + 0.5 + 0.62 * (vec2(dsHash12(id + uSeed), dsHash12(id + uSeed + 40.0)) - 0.5);
          float d = dot(g - c, g - c);
          if (d < d1) { d1 = d; best = id; at = c; }
        }
        float edge = 1e3;
        float run = 0.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 id = i0 + vec2(float(i), float(j));
          if (abs(id.x - best.x) + abs(id.y - best.y) < 0.5) continue;
          vec2 c = id + 0.5 + 0.62 * (vec2(dsHash12(id + uSeed), dsHash12(id + uSeed + 40.0)) - 0.5);
          vec2 n = c - at;
          float l = max(length(n), 1e-3);
          n /= l;
          float d = dot(0.5 * (c + at) - g, n);
          if (d < edge) { edge = d; run = dot(g, vec2(-n.y, n.x)); }
        }
        return vec4(best, edge * CELL, run * CELL);
      }
      // the colour of one stitch in a patch
      vec3 stitchColour(vec2 id, vec2 s, float flat_) {
        float a = dsHash12(id + uSeed + 7.0);
        float b = dsHash12(id + uSeed + 23.0);
        float k = floor(dsHash12(id + uSeed + 55.0) * 6.999);
        vec3 A = uHills[int(floor(a * 5.999))];
        vec3 B = b < 0.55 ? uAccents[int(floor(b / 0.55 * 3.999))] : uHills[int(floor((b - 0.55) / 0.45 * 5.999))];
        float on = 0.0;
        float share = 0.0;
        vec2 m = mod(s, 12.0);
        if (k < 1.0) { on = step(6.0, mod(s.y, 12.0)); share = 0.5; }
        else if (k < 2.0) { on = step(mod(s.y, 7.0), 1.5); share = 0.28; }
        else if (k < 3.0) { on = step(mod(s.x + 3.0 * step(3.0, mod(s.y, 6.0)), 6.0), 0.5) * step(abs(mod(s.y, 3.0) - 1.0), 0.5); share = 0.06; }
        else if (k < 4.0) { float z = abs(mod(s.x, 8.0) - 4.0); on = step(abs(mod(s.y - z, 10.0) - 2.0), 1.1); share = 0.24; }
        else if (k < 5.0) { // a band of diamonds, then plain rows
          vec2 q = abs(vec2(mod(s.x, 10.0) - 5.0, mod(s.y, 18.0) - 5.0));
          float d = q.x + q.y;
          on = step(d, 1.2) + step(abs(d - 4.0), 0.6);
          on = max(on, step(abs(mod(s.y, 18.0) - 12.0), 0.6));
          on = min(on, 1.0); share = 0.25;
        }
        else if (k < 6.0) { // little hearts
          vec2 q = vec2(abs(mod(s.x, 11.0) - 5.0), mod(s.y, 13.0) - 5.0);
          on = step(q.x + abs(q.y - 0.5 * min(q.x, 2.0) + 0.5) * 1.05, 3.1) * step(-3.6, q.y) * (1.0 - step(q.x, 0.5) * step(1.6, q.y));
          share = 0.13;
        }
        vec3 c = mix(A, B, mix(on, share, flat_));
        // heather yarn: no two stitches quite alike
        return c * (0.88 + 0.24 * mix(dsHash12(s + 3.7), 0.5, flat_));
      }
      float laneAt(vec2 p) {
        float d = 1e3;
        for (int i = 0; i < 23; i++) {
          vec2 a = uLane[i];
          vec2 b = uLane[i + 1] - a;
          float t = clamp(dot(p - a, b) / max(dot(b, b), 1e-3), 0.0, 1.0);
          d = min(d, length(p - a - b * t));
        }
        return d;
      }
      // everything about the yarn at a point: colour, and the frame its stitches lie in
      vec3 yarnAt(vec4 q, vec2 p, float flat_, out vec2 s, out vec2 dirX) {
        float turn = floor(dsHash12(q.xy + uSeed + 71.0) * 3.999) * 0.35 - 0.5;
        dirX = vec2(cos(turn), sin(turn));
        s = vec2(dot(p, dirX), dot(p, vec2(-dirX.y, dirX.x)) * 1.24) / ${STITCH.toFixed(3)};
        return vec3(0.0);
      }`;
    const ground = blanket(coarse ? 130 : 190, coarse ? 110 : 166, -125, 125, 36, -124, 1.35);
    const hills = new THREE.Mesh(ground, shader('KnitGround', groundVs, PATCH + /* glsl */ `
      void main() {
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        vec3 V = normalize(cameraPosition - vWorld);
        vec4 q = patchAt(vAlong);
        vec2 s, dirX;
        yarnAt(q, vAlong, 0.0, s, dirX);
        float px = max(max(length(dFdx(s)), length(dFdy(s))), 1e-4);
        float near = 1.0 - smoothstep(0.22, 0.62, px); // how well single stitches can be seen
        float flat_ = smoothstep(0.4, 1.3, px);
        vec3 k = knitAt(s);
        vec3 c = stitchColour(q.xy, k.yz, flat_);
        // the lane is worked in cream
        float lane = laneAt(vWorld.xz + 0.35 * (vec2(dsHash12(k.yz), dsHash12(k.yz + 9.0)) - 0.5));
        c = mix(c, uAccents[0] * (0.82 + 0.2 * mix(dsHash12(k.yz + 5.0), 0.5, flat_)), 1.0 - smoothstep(0.85, 1.0, lane));
        // hills far off go blue, and the mountains wear white tops
        float back = smoothstep(-52.0, -92.0, vWorld.z);
        vec3 fc = mix(uFar[0], uFar[1], step(5.0, mod(k.z, 10.0)) * mix(1.0, 0.5, flat_) + 0.0) * (0.92 + 0.16 * mix(dsHash12(k.yz), 0.5, flat_));
        c = mix(c, fc, back * 0.85);
        float cap = 23.5 + 3.0 * dsNoise(vWorld.xz * 0.35) + 1.2 * (dsHash12(k.yz + 2.0) - 0.5);
        c = mix(c, uSnow, smoothstep(cap - 0.4, cap + 0.4, vWorld.y) * smoothstep(-70.0, -90.0, vWorld.z));
        float h = mix(0.72, k.x, near);
        vec2 grad = vec2(0.0);
        if (near > 0.01) {
          float e = 0.05;
          grad = vec2(knitAt(s + vec2(e, 0.0)).x - k.x, knitAt(s + vec2(0.0, e)).x - k.x) / e;
          grad = clamp(grad, -3.5, 3.5) * near;
        }
        // seams: the patches are sewn together with fat stitches
        float seamNear = 1.0 - smoothstep(0.1, 0.35, fwidth(q.w));
        float groove = 1.0 - smoothstep(0.0, 0.55, q.z);
        float puff = 1.0 - smoothstep(0.0, 2.4, q.z);
        float run = abs(fract(q.w * 0.72) - 0.5);
        float sew = (1.0 - smoothstep(0.13, 0.2, run + 0.03 * q.z)) * (1.0 - smoothstep(0.55, 0.72, q.z)) * seamNear;
        vec3 thread = uAccents[0];
        c = mix(c, thread, sew * 0.95);
        float ao = mix(1.0, 0.3 + 0.75 * h, near * 0.9) * (1.0 - 0.5 * groove * (1.0 - sew));
        vec3 T = normalize(vec3(1.0, -N.x / max(N.y, 0.2), 0.0));
        vec3 B = normalize(vec3(0.0, N.z / max(N.y, 0.2), -1.0));
        vec3 X = T * dirX.x + B * dirX.y;
        vec3 Y = -T * dirX.y + B * dirX.x;
        vec3 Nk = normalize(N - (X * grad.x + Y * grad.y * 1.24) * 0.3 * (1.0 - sew) + (run < 0.2 && sew > 0.3 ? N * 0.4 : vec3(0.0)));
        // stray fibres
        float fuzz = dsNoise(s * vec2(9.0, 7.0)) * 0.6 + dsNoise(s * vec2(23.0, 17.0)) * 0.4;
        c *= mix(1.0, 0.8 + 0.4 * fuzz, near);
        float sh = shadowAt(vWorld, N);
        vec3 col = woolLight(c, Nk, N, V, sh, ao * (1.0 - 0.16 * puff));
        gl_FragColor = vec4(airAt(col, vWorld), 1.0);
      }`, groundUniforms));
    hills.frustumCulled = false;
    scene.add(hills);

    // loose fibres standing off the near hills: a few thin shells with most of each cut away
    if (!coarse) {
      const layers = 5;
      const g = blanket(84, 52, -52, 52, 34, -34, 1.1);
      const fuzz = new THREE.InstancedMesh(g, shader('KnitFuzz', groundVs, PATCH + /* glsl */ `
        void main() {
          vec2 p = vAlong * 15.0 + 0.8 * vec2(dsNoise(vAlong * 2.0), dsNoise(vAlong * 2.0 + 30.0)) * vShell;
          vec2 id = floor(p);
          float r = dsHash12(id);
          float level = vShell / ${layers.toFixed(1)};
          float d = length(fract(p) - 0.5);
          float far = length(cameraPosition - vWorld);
          if (r < 0.52 + 0.42 * level || d > 0.42 * (1.15 - level) || far > 52.0) discard;
          vec3 N = vNormal / max(length(vNormal), 1e-4);
          vec3 V = normalize(cameraPosition - vWorld);
          vec4 q = patchAt(vAlong);
          vec2 s, dirX;
          yarnAt(q, vAlong, 0.0, s, dirX);
          vec3 k = knitAt(s);
          vec3 c = stitchColour(q.xy, k.yz, 0.0);
          float lane = laneAt(vWorld.xz);
          c = mix(c, uAccents[0] * 0.9, 1.0 - smoothstep(0.85, 1.0, lane));
          c = mix(c, vec3(1.0), 0.1 * level) * (0.72 + 0.42 * level);
          vec3 col = woolLight(c, N, N, V, shadowAt(vWorld, N), 0.9);
          gl_FragColor = vec4(airAt(col, vWorld), 1.0);
        }`, groundUniforms), layers);
      for (let i = 0; i < layers; i++) fuzz.setMatrixAt(i, new THREE.Matrix4());
      fuzz.frustumCulled = false;
      scene.add(fuzz);
    }

    // --- everything else that is sewn, stuffed or wound -----------------------------------------------------
    const craft = shader('KnitCraft', /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        vColor = color;
        vInfo = aInfo;
        vLocal = position;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
          #ifdef USE_INSTANCING_COLOR
            vColor *= instanceColor;
          #endif
          // a breath of wind in the tops of things
          p.x += 0.035 * position.y * sin(uTime * 0.9 + p.x * 0.3 + p.z * 0.2);
        #endif
        vec4 w = modelMatrix * p;
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * n;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      uniform float uGlow;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        float kind = floor(vInfo.x + 0.5);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        if (dot(N, V) < 0.0 && kind != ${K.pom}.0) N = -N;
        vec3 c = max(vColor, 0.0);
        vec3 Nk = N;
        float ao = 1.0;
        if (kind == ${K.felt}.0 || kind == ${K.glow}.0) {
          // felt: short fibres pressed every way
          float f1 = dsNoise(vec2(dot(vLocal, vec3(9.0, 3.0, 5.0)), dot(vLocal, vec3(-3.0, 9.0, 7.0))) * 1.3);
          float f2 = dsNoise(vec2(dot(vLocal, vec3(29.0, 9.0, -15.0)), dot(vLocal, vec3(11.0, 25.0, 21.0))));
          c *= 0.78 + 0.26 * f1 + 0.2 * f2;
          Nk = normalize(N + (vec3(f1, f2, dsNoise(vLocal.xy * 21.0 + vLocal.z * 13.0)) - 0.5) * 0.35);
        } else if (kind == ${K.knit}.0) {
          vec2 s = vInfo.zw;
          vec3 k = knitAt(s);
          float px = max(max(length(dFdx(s)), length(dFdy(s))), 1e-4);
          float near = 1.0 - smoothstep(0.22, 0.62, px);
          // two-colour rows, if the piece asks for them
          c *= mix(1.0, 0.62, vInfo.y * step(mod(k.z, 6.0), 1.5));
          c *= 0.88 + 0.24 * mix(0.5, dsHash12(k.yz), near);
          float e = 0.05;
          vec2 g = clamp(vec2(knitAt(s + vec2(e, 0.0)).x - k.x, knitAt(s + vec2(0.0, e)).x - k.x) / e, -3.5, 3.5) * near;
          // the frame of the stitches, from how they run across the screen
          vec3 px1 = dFdx(vWorld), py1 = dFdy(vWorld);
          vec2 sx = dFdx(s), sy = dFdy(s);
          float det = sx.x * sy.y - sx.y * sy.x;
          det = abs(det) < 1e-7 ? 1e-7 : det;
          vec3 X = (px1 * sy.y - py1 * sx.y) / det;
          vec3 Y = (py1 * sx.x - px1 * sy.x) / det;
          X /= max(length(X), 1e-4);
          Y /= max(length(Y), 1e-4);
          Nk = normalize(N - (X * g.x + Y * g.y) * 0.3);
          ao = mix(1.0, 0.32 + 0.72 * k.x, near);
        } else if (kind == ${K.cord}.0) {
          // wound yarn: plies running round it at a slant; the river's keep moving
          float flow = vInfo.y > 0.5 ? uTime * 2.2 : 0.0;
          float a = vInfo.z - flow + vInfo.w * 2.0;
          float px = fwidth(a);
          float near = 1.0 - smoothstep(0.25, 0.7, px);
          float ply = abs(fract(a) - 0.5) * 2.0;
          c *= mix(0.86, 0.58 + 0.5 * sqrt(max(1.0 - ply * ply, 0.0)), near);
          c *= 0.9 + 0.2 * dsNoise(vec2(a * 5.0, vInfo.w * 40.0));
          if (vInfo.y > 0.5) c *= 0.8 + 0.42 * dsNoise(vec2((vInfo.z - flow * 1.3) * 0.11, floor(vInfo.y) * 3.0));
        } else if (kind == ${K.pom}.0) {
          N = normalize(vLocal + vec3(0.0, 1e-3, 0.0));
          N = vNormal / max(length(vNormal), 1e-4);
          c *= max(vInfo.y, 0.0);
          ao = 0.5 + 0.5 * vInfo.y;
          Nk = N;
        } else if (kind == ${K.wood}.0) {
          float g = dsNoise(vec2(vLocal.y * 1.4 + vLocal.x * 1.1, (vLocal.x + vLocal.z) * 22.0));
          c *= 0.78 + 0.4 * g;
        }
        float sh = shadowAt(vWorld, N);
        vec3 col;
        if (kind == ${K.wood}.0 || kind == ${K.button}.0) {
          float nl = max(dot(N, uSun), 0.0);
          vec3 H = normalize(uSun + V);
          col = c * (uSunCol * nl * sh * 0.7 + mix(uHemiDown, uHemiUp, N.y * 0.5 + 0.5));
          col += uSunCol * pow(max(dot(N, H), 0.0), kind == ${K.button}.0 ? 90.0 : 24.0) * (kind == ${K.button}.0 ? 0.55 : 0.12) * sh;
          col += uHemiUp * pow(1.0 - max(dot(N, V), 0.0), 4.0) * (kind == ${K.button}.0 ? 0.4 : 0.1);
        } else col = woolLight(c, Nk, N, V, sh, ao);
        if (kind == ${K.glow}.0) col += c * vec3(1.0, 0.72, 0.36) * vInfo.y * uGlow;
        gl_FragColor = vec4(airAt(col, vWorld), 1.0);
      }`, { uGlow: { value: P.glow } }, { side: THREE.DoubleSide });

    const m = mesher();
    const cream = lin('#fff2da');
    const dowel = lin('#d8a468');
    // a stitch of thick thread from a to b, lifted in the middle
    const thread = (a, b, r, color, lift = [0, 0, 0]) => {
      const q = [0, 0.33, 0.67, 1].map((t) => a.map((v, i) => lerp(v, b[i], t) + lift[i] * Math.sin(t * Math.PI)));
      for (let i = 0; i < 3; i++) m.rod(q[i], q[i + 1], r, r, color, K.felt, 5);
    };
    const button = (M, r, color, sew = cream, holes = 4) => {
      m.set(M);
      m.lathe([[0, 0.1], [r * 0.62, 0.1], [r * 0.72, 0.2], [r * 0.9, 0.22], [r, 0.13], [r, 0.02], [r * 0.9, -0.05], [0, -0.05]].map(([a, y]) => [a, y * r]), 40, color, K.button);
      const at = holes === 4 ? [[-1, -1], [1, -1], [1, 1], [-1, 1]] : [[-1, 0], [1, 0]];
      for (const [x, z] of at) m.add(new THREE.CylinderGeometry(r * 0.1, r * 0.1, 0.02, 12).translate(x * r * 0.24, r * 0.105, z * r * 0.24), color.map((v) => v * 0.2), K.felt);
      const n = at.length;
      for (let i = 0; i < n; i += n === 4 ? 1 : 2) { const a = at[i]; const b = at[(i + n / 2) % n]; if (i < n / 2) thread([a[0] * r * 0.24, r * 0.11, a[1] * r * 0.24], [b[0] * r * 0.24, r * 0.11, b[1] * r * 0.24], r * 0.055, sew, [0, r * 0.07, 0]); }
    };
    // a slab with soft edges, knitted or felt; stitches are measured on its face
    const slab = (w, h, d, color, kind, extra = 0) => {
      const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
      const p = g.attributes.position;
      const nn = g.attributes.normal;
      const uv = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        const [nx, ny] = [Math.abs(nn.getX(i)), Math.abs(nn.getY(i))];
        const a = nx > 0.5 ? p.getZ(i) : p.getX(i);
        const b = ny > 0.5 ? p.getZ(i) : p.getY(i);
        uv.setXY(i, a / 0.24, (b / 0.24) * 1.2);
      }
      m.add(g, color, kind, extra);
    };

    homes.forEach((q, i) => {
      const wall = lin(P.walls[i % P.walls.length]);
      const roof = lin(P.roofs[i % P.roofs.length]);
      const [w, h, d] = [4.2, 2.5, 3.2];
      const M = onGround(q.x, q.z, q.yaw, q.s, 0, 0.5);
      const at = (x, y, z, rx = 0, ry = 0, rz = 0) => m.set(M.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(1, 1, 1))));
      at(0, h / 2, 0);
      slab(w, h + 0.6, d, wall, K.felt);
      at(0, 0, 0);
      const top = h + 2.1;
      for (const s of [-1, 1]) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([s * w / 2, h, d / 2, s * w / 2, h, -d / 2, s * w / 2, top - 0.15, 0], 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([s, 0, 0, s, 0, 0, s, 0, 0], 3));
        m.add(g, wall, K.felt);
      }
      // the roof: two knitted squares, with a thick rolled edge and a row of blanket stitch
      const slope = Math.hypot(d / 2 + 0.45, top - h + 0.42);
      const ang = Math.atan2(top - h + 0.1, d / 2 + 0.1);
      for (const s of [-1, 1]) {
        at(0, (h + top) / 2 - 0.02, s * (d / 4 + 0.12), s * ang, 0, 0);
        slab(w + 0.9, 0.26, slope, roof, K.knit, 1);
        for (let k = 0; k < 13; k++) { const x = lerp(-w / 2 - 0.3, w / 2 + 0.3, k / 12); thread([x, 0.15, s * slope / 2 - s * 0.5], [x, 0.0, s * slope / 2 + s * 0.06], 0.035, cream, [0, 0.06, 0]); }
        m.rod([-w / 2 - 0.45, 0.02, s * slope / 2], [w / 2 + 0.45, 0.02, s * slope / 2], 0.13, 0.13, roof, K.felt, 8);
      }
      at(0, top + 0.08, 0);
      m.rod([-w / 2 - 0.5, 0, 0], [w / 2 + 0.5, 0, 0], 0.17, 0.17, cream, K.felt, 8);
      // door, windows with cross-stitch panes, a button for a doorknob
      at(0, 0, d / 2);
      const door = lin(['#c8503c', '#3f7f8a', '#e0a03c'][i % 3]);
      m.add(new THREE.CylinderGeometry(0.55, 0.55, 0.12, 18, 1, false, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).rotateY(Math.PI).rotateZ(Math.PI).translate(-0.9, 1.35, 0.05), door, K.felt);
      m.box(-0.9, 0.62, 0.05, 1.1, 1.46, 0.12, door, K.felt);
      m.add(new THREE.SphereGeometry(0.07, 8, 6).translate(-0.55, 0.85, 0.15), lin('#ffd24a'), K.button);
      const pane = (x, y, z, face) => {
        const [sx, sz] = face ? [0.1, 0.86] : [0.86, 0.1];
        m.box(x, y, z, sx, 0.86, sz, lin('#ffd884'), K.glow, 1);
        const e = 0.44;
        const f = (a, b) => (face ? [x + Math.sign(x) * 0.07, y + b, z + a] : [x + a, y + b, z + 0.07]);
        for (const [a, b] of [[[-e, -e], [e, -e]], [[e, -e], [e, e]], [[e, e], [-e, e]], [[-e, e], [-e, -e]], [[0, -e], [0, e]], [[-e, 0], [e, 0]]]) thread(f(...a), f(...b), 0.055, cream);
      };
      pane(0.95, 1.45, 0.02, false);
      at(0, 0, 0);
      pane(w / 2 + 0.02, 1.4, 0, true);
      pane(-w / 2 - 0.02, 1.4, 0, true);
      // running stitch round the walls
      at(0, 0, d / 2 + 0.03);
      for (let k = 0; k < 12; k++) { const x = lerp(-w / 2 + 0.1, w / 2 - 0.3, k / 11); if (Math.abs(x + 0.9) > 0.7) thread([x, 0.28, 0], [x + 0.2, 0.28, 0], 0.035, door); thread([x, h - 0.12, 0], [x + 0.2, h - 0.12, 0], 0.035, door); }
      at(1.25, top - 0.2, -0.35);
      slab(0.62, 1.6, 0.62, lin('#c0785a'), K.knit);
      m.at();
    });

    // --- the river: strands of yarn side by side, wound at this end into a ball -----------------------------------
    {
      const blues = P.river.map((h) => lin(h));
      const strands = coarse ? 9 : 13;
      const from = 4.6;
      const to = -84;
      for (let i = 0; i < strands; i++) {
        const t = (i / (strands - 1)) * 2 - 1;
        const pts = [];
        const steps = 90;
        for (let k = 0; k <= steps; k++) {
          const z = lerp(from, to, Math.pow(k / steps, 1.25));
          const wide = lerp(2.5, 2.0, k / steps) * smoothstep(from + 0.4, from - 5, z) + 0.45;
          const wave = 0.22 * Math.sin(z * 0.5 + i * 1.7) + 0.1 * Math.sin(z * 1.3 + i * 2.9);
          pts.push(new THREE.Vector3(riverX(z) + t * wide + wave * 0.7, riverY(z) + 0.24 + 0.14 * Math.sin(i * 2.3 + z * 0.4), z));
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const len = curve.getLength();
        const g = new THREE.TubeGeometry(curve, coarse ? 160 : 260, 0.27, 6);
        const uv = g.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, (uv.getX(k) * len) / 0.42, uv.getY(k));
        const edge = Math.abs(t) > 0.8;
        const shade = edge ? blues[3] : mix3(blues[0], blues[i % 3 === 1 ? 2 : 1], 0.25 + 0.6 * rng.next());
        m.add(g, shade, K.cord, 1);
      }
      // the ball
      const c = new THREE.Vector3(riverX(from) + 0.3, 0, from + 1.4);
      const r = 2.35;
      c.y = heightAt(c.x, c.z) + r * 0.86;
      m.at(c.x, c.y, c.z).add(new THREE.SphereGeometry(r * 0.93, 24, 16), blues[0].map((v) => v * 0.55), K.felt);
      const wind = new THREE.Curve();
      const turns = coarse ? 46 : 70;
      wind.getPoint = (t) => {
        const a = t * turns * 6.2832;
        // the hand turns the ball a little after every few rounds
        const lay = Math.floor(t * 7);
        const f = t * 7 - lay;
        const v = new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(Math.sqrt(1 - 0.82 * (f * 1.6 - 0.8) ** 2)).setZ((f * 1.6 - 0.8) * 0.905);
        v.normalize().multiplyScalar(r * (0.97 + 0.05 * (lay % 3)));
        return v.applyEuler(new THREE.Euler(lay * 1.1 + 0.4, lay * 2.3, lay * 0.7));
      };
      wind.getPointAt = wind.getPoint;
      wind.getTangentAt = (t) => wind.getPoint(Math.min(t + 0.0002, 1)).sub(wind.getPoint(Math.max(t - 0.0002, 0))).normalize();
      const tube = [];
      const seg = turns * 14;
      for (let k = 0; k <= seg; k++) tube.push(wind.getPoint(k / seg));
      for (let k = 0; k < seg; k++) {
        const [a, b] = [tube[k], tube[k + 1]];
        if (a.distanceTo(b) > r * 0.8) continue;
        const cyl = new THREE.CylinderGeometry(0.15, 0.15, a.distanceTo(b) * 1.06, 5, 1, true);
        cyl.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        const uv = cyl.attributes.uv;
        for (let q = 0; q < uv.count; q++) uv.setXY(q, k * 2.0 + uv.getY(q) * 2, uv.getX(q));
        m.add(cyl, mix3(blues[0], blues[1], 0.35 + 0.4 * Math.sin(Math.floor((k / seg) * 7) * 2.1)), K.cord, 0);
      }
      // two wooden needles stuck through it
      for (const [rx, rz] of [[0.75, -0.62], [0.6, 0.55]]) {
        m.at(c.x, c.y + 0.2, c.z, rx - 1.2, 0.2, rz);
        m.rod([0, -4.4, 0], [0, 6.6, 0], 0.14, 0.17, dowel, K.wood, 12);
        m.add(new THREE.ConeGeometry(0.14, 0.7, 12).rotateX(Math.PI).translate(0, -4.7, 0), dowel, K.wood);
        m.add(new THREE.SphereGeometry(0.42, 16, 12).translate(0, 6.8, 0), lin(P.roofs[0]), K.button);
      }
      m.at();
    }

    // --- a bridge of ice-lolly sticks where the lane crosses ------------------------------------------------------------
    {
      let zc = -17;
      let best = 1e3;
      for (const p of lanePoints) { const d = Math.abs(p.x - riverX(p.y)); if (d < best) { best = d; zc = p.y; } }
      const x0 = riverX(zc);
      const y0 = riverY(zc);
      const n = 15;
      const at = (t) => [x0 - 5.2 + t * 10.4, y0 + 0.75 + 1.25 * Math.sin(t * Math.PI), zc - (t - 0.5) * 0.8];
      for (let i = 0; i < n; i++) {
        const [x, y, z] = at(i / (n - 1));
        const tilt = Math.cos((i / (n - 1)) * Math.PI) * 0.36;
        m.at(x, y, z, 0, rng.range(-0.04, 0.04), tilt);
        const g = new THREE.CapsuleGeometry(0.33, 2.5, 4, 10).rotateX(Math.PI / 2).scale(1, 0.26, 1);
        m.add(g, mix3(dowel, lin(['#f0a0a0', '#a0d0e0', '#f0d890'][i % 3]), 0.35), K.wood);
      }
      m.at();
      for (const s of [-1, 1]) {
        for (const t of [0.03, 0.35, 0.65, 0.97]) { const [x, y, z] = at(t); m.rod([x, y - 1.2, z + s * 1.35], [x, y + 1.25, z + s * 1.35], 0.11, 0.1, dowel, K.wood, 8); m.at(x, y + 1.32, z + s * 1.35).add(new THREE.SphereGeometry(0.19, 10, 8), lin(P.roofs[0]), K.button).at(); }
        const pts = [];
        for (let i = 0; i <= 30; i++) { const t = 0.03 + (i / 30) * 0.94; const [x, y, z] = at(t); const f = (t - 0.03) / 0.313; pts.push(new THREE.Vector3(x, y + 1.12 - 0.3 * Math.sin((f % 1) * Math.PI), z + s * 1.35)); }
        const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 90, 0.085, 6);
        const uv = g.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 60, uv.getY(k));
        m.add(g, lin(P.roofs[0]), K.cord);
      }
    }

    // clear ground: not in the river, the lane or somebody's kitchen
    const free = (x, z, gap = 1) => Math.abs(x - riverX(z)) > 3.6 + gap && homes.every((q) => Math.hypot(q.x - x, q.z - z) > 3.6 * q.s + gap) && lanePoints.every((p) => Math.hypot(p.x - x, p.y - z) > 1.2 + gap);

    // buttons sewn on here and there
    for (let i = 0, n = 0; i < 200 && n < 16; i++) {
      const z = rng.range(-30, 19);
      const x = rng.range(-1, 1) * (15 + (20 - z) * 0.6);
      if (!free(x, z, 0.4)) continue;
      button(onGround(x, z, rng.range(0, 6), 1, 1, -0.06), rng.range(0.38, 0.62), lin(rng.pick(P.flowers)), cream, rng.next() < 0.6 ? 4 : 2);
      n++;
    }
    m.at();
    const made = new THREE.Mesh(m.geometry(), craft);
    made.frustumCulled = false;
    scene.add(made);

    // --- pom-poms -------------------------------------------------------------------------------------------------------------
    const pomGeometry = (count, trunk) => {
      const g = mesher();
      const cy = trunk ? 1.55 : 0;
      g.add(new THREE.IcosahedronGeometry(0.8, 2).translate(0, cy, 0), [1, 1, 1], K.pom, 0.52);
      const V = new THREE.Vector3();
      const A = new THREE.Vector3();
      const pos = [];
      const nor = [];
      const shade = [];
      for (let i = 0; i < count; i++) {
        const y = 1 - (2 * (i + 0.5)) / count;
        const a = i * 2.39996 + rng.range(-0.2, 0.2);
        const r = Math.sqrt(1 - y * y);
        V.set(Math.cos(a) * r, y, Math.sin(a) * r);
        A.set(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).cross(V).normalize().multiplyScalar(0.05 * 20 / Math.sqrt(count));
        const tip = V.clone().multiplyScalar(rng.range(0.95, 1.1)).add(new THREE.Vector3(rng.range(-0.06, 0.06), rng.range(-0.08, 0.03), rng.range(-0.06, 0.06)));
        const root = V.clone().multiplyScalar(0.66);
        for (const [q, s] of [[root.clone().sub(A), 0.5], [root.clone().add(A), 0.5], [tip.clone().add(A.clone().multiplyScalar(0.9)), 1.12], [root.clone().sub(A), 0.5], [tip.clone().add(A.clone().multiplyScalar(0.9)), 1.12], [tip.clone().sub(A.clone().multiplyScalar(0.9)), 1.12]]) {
          pos.push(q.x, q.y + cy, q.z);
          nor.push(V.x, V.y, V.z);
          shade.push(s * (0.92 + 0.16 * ((i * 0.618) % 1)));
        }
      }
      const body = g.geometry();
      const extra = [];
      if (trunk) {
        const t = mesher();
        t.rod([0, -0.25, 0], [0, 0.95, 0], 0.1, 0.09, dowel, K.wood, 8);
        extra.push(t.geometry());
      }
      const all = new THREE.BufferGeometry();
      const join = (key, size, mine) => {
        const parts = [body.attributes[key].array, mine, ...extra.map((e) => e.attributes[key].array)];
        const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        all.setAttribute(key, new THREE.BufferAttribute(out, size));
      };
      join('position', 3, pos);
      join('normal', 3, nor);
      join('color', 3, new Array(pos.length).fill(1));
      join('aInfo', 4, shade.flatMap((s) => [K.pom, s, 0, 0]));
      return all;
    };
    const instanced = (geometry, list) => {
      const mesh = new THREE.InstancedMesh(geometry, craft, Math.max(1, list.length));
      const c = new THREE.Color();
      list.forEach(([M, tint], i) => { mesh.setMatrixAt(i, M); mesh.setColorAt(i, c.setRGB(...tint)); });
      mesh.count = list.length;
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };
    const nearTrees = [];
    const farTrees = [];
    const cones = [];
    const planted = [];
    const tryTree = (x, z, s) => {
      if (!free(x, z, 0.9 * s) || planted.some(([a, b, r]) => Math.hypot(a - x, b - z) < (r + s) * 0.95)) return;
      planted.push([x, z, s]);
      if (noise.noise(x * 0.06 + 9, z * 0.06) > 0.12) cones.push([onGround(x, z, rng.range(0, 6), s * 1.15, 0.15, 0.1), lin(rng.pick(P.cones)).map((v) => v * rng.range(0.85, 1.2))]);
      else (z > -24 ? nearTrees : farTrees).push([onGround(x, z, rng.range(0, 6), s, 0.15, 0.05), lin(rng.pick(P.poms)).map((v) => v * rng.range(0.88, 1.15))]);
    };
    for (const [x, z, s] of [[-17, 3, 2.3], [-15.2, -2.6, 1.7], [15.6, -3.5, 2.1], [18.6, -0.8, 1.6], [-4.6, -11.5, 1.5], [21, 6, 2.4]]) tryTree(x, z, s);
    for (let i = 0; i < 900 && planted.length < (coarse ? 90 : 130); i++) {
      const z = rng.range(-72, 4);
      const x = rng.range(-1, 1) * (20 + (24 - z) * 0.85);
      if (noise.noise(x * 0.07, z * 0.07 + 30) < 0.02) continue;
      tryTree(x, z, rng.range(1.25, 2.35));
    }
    const treesA = instanced(pomGeometry(coarse ? 420 : 640, true), nearTrees);
    const treesB = instanced(pomGeometry(coarse ? 150 : 220, true), farTrees);
    // knitted cones, with a little pom-pom on top
    const coneGeo = (() => {
      const g = mesher();
      g.rod([0, -0.2, 0], [0, 0.6, 0], 0.11, 0.1, dowel, K.wood, 8);
      const n = 22;
      g.grid(n, 10, (s, t) => { const a = s * 6.2832; const r = 0.86 * Math.pow(1 - t, 0.85) + 0.015; return [Math.cos(a) * r, 0.42 + t * 2.5 - 0.06 * Math.sin(Math.min(t * 8, 1.57)), -Math.sin(a) * r]; }, [1, 1, 1], K.knit, 1);
      const out = g.geometry();
      const inf = out.attributes.aInfo;
      for (let i = 0; i < inf.count; i++) if (inf.getX(i) === K.knit) { inf.setZ(i, inf.getZ(i) * 24); inf.setW(i, inf.getW(i) * 20); }
      return out;
    })();
    const treesC = instanced(coneGeo, cones);
    instanced(pomGeometry(110, false), cones.map(([M, c]) => [M.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(0, 2.95, 0), new THREE.Quaternion(), new THREE.Vector3(0.24, 0.24, 0.24))), mix3(c, cream, 0.75)]));

    // --- embroidery: lazy-daisy flowers with a knot in the middle --------------------------------------------------------------------
    {
      const g = mesher();
      const petals = 6;
      for (let i = 0; i < petals; i++) {
        const a = (i / petals) * 6.2832;
        // each petal is a loop of thread
        const pts = [];
        for (let k = 0; k <= 8; k++) { const t = (k / 8) * 6.2832; const l = 0.3 - 0.24 * Math.cos(t); const w = 0.12 * Math.sin(t) * (0.6 + 0.4 * (1 - Math.cos(t)) * 0.5); pts.push([Math.cos(a) * l - Math.sin(a) * w, 0.07, Math.sin(a) * l + Math.cos(a) * w]); }
        for (let k = 0; k < 8; k++) g.rod(pts[k], pts[k + 1], 0.05, 0.05, [1, 1, 1], K.felt, 3);
      }
      g.add(new THREE.SphereGeometry(0.11, 6, 4).scale(1, 0.75, 1).translate(0, 0.09, 0), [1.25, 1.0, 0.45], K.felt);
      const spots = [];
      for (let i = 0; i < 900 && spots.length < (coarse ? 100 : 200); i++) {
        const z = 21 - 46 * Math.pow(rng.next(), 1.5);
        const x = rng.range(-1, 1) * (10 + (24 - z) * 0.75);
        if (!free(x, z, 0.1) || noise.noise(x * 0.16 + 4, z * 0.16) < -0.12) continue;
        spots.push([onGround(x, z, rng.range(0, 6), rng.range(0.75, 1.35), 1, 0.01), lin(rng.pick(P.flowers))]);
      }
      instanced(g.geometry(), spots);
    }

    // --- sheep ----------------------------------------------------------------------------------------------------------------------------------
    const flock = [];
    {
      const dark = lin(name === 'night' ? '#2a2a44' : '#3a2f2c');
      const g = mesher();
      g.add(new THREE.SphereGeometry(0.34, 14, 10).scale(1.15, 0.95, 0.85).translate(1.12, 0.3, 0), dark, K.felt);
      for (const s of [-1, 1]) {
        g.at(0.98, 0.42, s * 0.34, s * 0.5, 0, -0.2).add(new THREE.SphereGeometry(0.17, 8, 6).scale(0.6, 0.35, 1.2), dark, K.felt).at();
        g.add(new THREE.SphereGeometry(0.055, 8, 6).translate(1.4, 0.42, s * 0.14), [1.4, 1.4, 1.4], K.button);
        for (const x of [-0.42, 0.42]) g.rod([x, -0.5, s * 0.34], [x, -1.25, s * 0.36], 0.1, 0.09, dark, K.felt, 7);
      }
      const bits = g.geometry();
      const spots = [[-3.2, 6.5], [-5.2, 8.6], [-1.2, 9.6], [2.2, 5.4], [-13.5, 9], [12.6, 1.5], [15.4, 3.4], [-2, -3], [-18, -9], [11.8, -9], [25, -9], [-27, -16], [30, -22]];
      for (const [x, z] of spots) if (free(x, z, 0.1)) flock.push({ x, z, yaw: rng.range(-0.8, 3.6), s: rng.range(0.72, 0.95), p: rng.range(0, 9) });
      const body = pomGeometry(coarse ? 260 : 520, false);
      const wool = lin(name === 'sunset' ? '#fff0dc' : '#fffaf0');
      flock.body = instanced(body, flock.map((q) => [onGround(q.x, q.z, q.yaw, q.s), wool]));
      flock.bits = instanced(bits, flock.map((q) => [onGround(q.x, q.z, q.yaw, q.s), [1, 1, 1]]));
    }

    // --- the sky: a knitted backcloth, a button sun, stitched rays and cotton clouds ----------------------------------------------------------------
    const discAt = new THREE.Vector3(-47, 50, -128);
    {
      const g = new THREE.CylinderGeometry(150, 150, 190, 64, 1, true, Math.PI * 0.5, Math.PI).translate(0, 40, 14);
      const cloth = new THREE.Mesh(g, shader('KnitSky', /* glsl */ `
        varying vec3 vWorld;
        varying vec2 vS;
        void main() {
          vWorld = position;
          vS = vec2(uv.x * 471.0, position.y * 1.2) / 1.5;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`, /* glsl */ `
        uniform vec3 uSky[3];
        uniform vec3 uDisc;
        uniform vec3 uDiscAt;
        uniform float uStars;
        varying vec3 vWorld;
        varying vec2 vS;
        void main() {
          vec3 k = knitAt(vS);
          float px = max(max(length(dFdx(vS)), length(dFdy(vS))), 1e-4);
          float near = 1.0 - smoothstep(0.3, 0.8, px);
          // the colours change a few rows at a time, and swap back and forth where they meet
          float y = k.z / 1.2 * 1.5;
          float blend = (y + 5.0 * (dsHash12(k.yz) - 0.5) * near - 4.0) / 62.0;
          blend = floor(blend * 11.0 + 0.5) / 11.0;
          vec3 c = blend < 0.42 ? mix(uSky[0], uSky[1], smoothstep(0.0, 0.42, blend)) : mix(uSky[1], uSky[2], smoothstep(0.42, 1.05, blend));
          c *= 0.96 + 0.08 * mix(0.5, dsHash12(k.yz + 5.0), near);
          vec2 d = vWorld.xy - uDiscAt.xy;
          float r = length(d);
          // rays in running stitch round the button
          float a = atan(d.y, d.x + (d.x < 0.0 ? -1e-3 : 1e-3));
          float ray = abs(fract(a / 6.2832 * 18.0) - 0.5) * 6.2832 / 18.0 * r;
          float odd = mod(floor(a / 6.2832 * 18.0), 2.0);
          float dash = step(0.3, fract(r * 0.24 + 0.1)) * step(13.0, r) * step(r, 21.0 + 7.0 * odd);
          float line = (1.0 - smoothstep(0.42, 0.62, ray)) * dash;
          c += uDisc * 0.1 * exp(-r / 26.0);
          float ao = mix(1.0, 0.62 + 0.42 * k.x, near);
          float e = 0.06;
          vec2 g = near > 0.01 ? clamp(vec2(knitAt(vS + vec2(e, 0.0)).x - k.x, knitAt(vS + vec2(0.0, e)).x - k.x) / e, -3.0, 3.0) * near : vec2(0.0);
          float light = 1.0 - 0.1 * (g.x * -0.6 + g.y * 0.8);
          vec3 col = c * ao * light;
          col = mix(col, uDisc * (0.85 + 0.15 * light), line);
          if (uStars > 0.5) {
            // stars worked into the cloth, eight stitches wide, and a few sequins
            vec2 cell = floor(k.yz / vec2(17.0, 19.0));
            float h = dsHash12(cell + 3.0);
            vec2 q = abs(mod(k.yz, vec2(17.0, 19.0)) - vec2(8.0, 9.0));
            float st = step(min(q.x, q.y), 0.5) * step(max(q.x, q.y), 3.5) + step(abs(q.x - q.y), 0.5) * step(max(q.x, q.y), 2.5);
            float big = step(0.62, h) * step(0.18, blend);
            col = mix(col, vec3(0.8, 0.86, 1.0) * ao, min(st, 1.0) * big * 0.85);
            vec2 s2 = floor(vS / 3.7);
            float h2 = dsHash12(s2 + 11.0);
            float seq = length(fract(vS / 3.7) - 0.5 - 0.25 * vec2(sin(h2 * 40.0), cos(h2 * 60.0))) * 3.7;
            col += vec3(1.0, 0.9, 0.7) * step(0.9, h2) * (1.0 - smoothstep(0.3, 0.42, seq)) * (0.5 + 0.9 * pow(0.5 + 0.5 * sin(uTime * (0.7 + h2) + h2 * 90.0), 4.0)) * step(0.12, blend);
          }
          gl_FragColor = vec4(mix(col, uAir.rgb, uAir.a * 0.7 * exp(-max(vWorld.y - 12.0, 0.0) / 12.0)), 1.0);
        }`, { uSky: { value: P.sky.map((h) => colour(h, name === 'night' ? 1.25 : 0.92)) }, uDisc: { value: colour(...P.disc) }, uDiscAt: { value: discAt }, uStars: { value: P.stars ?? 0 } }, { side: THREE.BackSide }));
      cloth.frustumCulled = false;
      scene.add(cloth);
      // an empty dome, so that the site's own sky is not drawn behind the cloth
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.ShaderMaterial({
        name: 'KnitDome',
        uniforms: { uC: { value: colour(P.sky[2]) } },
        vertexShader: 'void main() {\n gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 3000.0, 1.0);\n}',
        fragmentShader: 'uniform vec3 uC;\nvoid main() { gl_FragColor = vec4(uC, 1.0); }',
        side: THREE.BackSide, depthTest: false, depthWrite: false,
      }));
      dome.frustumCulled = false;
      dome.renderOrder = -999;
      scene.add(dome);
    }
    // the button itself, in its own light
    {
      const b = mesher();
      const r = 10.5;
      const col = lin(P.disc[0]);
      b.at(0, 0, 0, Math.PI / 2, 0, 0);
      b.lathe([[0, 0.1], [0.6, 0.1], [0.68, 0.19], [0.78, 0.24], [0.9, 0.23], [0.99, 0.14], [1, 0.05], [0.95, -0.04], [0, -0.04]].map(([a, y]) => [a * r, y * r]), 96, col, K.button);
      b.at();
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.add(new THREE.CylinderGeometry(r * 0.095, r * 0.095, 0.1, 24).rotateX(Math.PI / 2).translate(x * r * 0.21, y * r * 0.21, r * 0.105), col.map((v) => v * 0.3), K.felt);
      const yarn = lin(P.accents[0]);
      for (const s of [-1, 1]) for (const off of [-0.03, 0.03]) {
        const pts = [];
        for (let i = 0; i <= 12; i++) { const t = (i / 12) * 2 - 1; pts.push(new THREE.Vector3(t * r * 0.215 + off * r, s * t * r * 0.215 - off * r * s, r * (0.115 + 0.055 * (1 - t * t)) + (s > 0 ? 0.35 : 0))); }
        const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, r * 0.034, 8);
        const uv = g.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 9, uv.getY(k));
        b.add(g, yarn, K.cord);
      }
      const mat = shader('KnitDisc', craft.vertexShader, /* glsl */ `
        uniform vec3 uDisc;
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying vec3 vColor;
        varying vec4 vInfo;
        void main() {
          vec3 N = vNormal / max(length(vNormal), 1e-4);
          vec3 V = normalize(cameraPosition - vWorld);
          vec3 L = normalize(vec3(-0.4, 0.65, 0.65));
          float ply = vInfo.x > 2.5 && vInfo.x < 3.5 ? 0.7 + 0.35 * sin(vInfo.z * 6.283 + vInfo.w * 12.0) : 1.0;
          vec3 c = vInfo.x > 5.5 ? uDisc : vColor * 1.1;
          float nl = max(dot(N, L), 0.0);
          vec3 col = c * (0.42 + 0.68 * nl) * ply + vec3(1.0, 0.95, 0.85) * pow(max(dot(N, normalize(L + V)), 0.0), 60.0) * 0.5 * step(5.5, vInfo.x);
          gl_FragColor = vec4(col, 1.0);
        }`, { uDisc: { value: colour(...P.disc) } }, { side: THREE.DoubleSide });
      const disc = new THREE.Mesh(b.geometry(), mat);
      disc.position.copy(discAt);
      disc.lookAt(0, 14, 40);
      disc.frustumCulled = false;
      scene.add(disc);
      addUpdater((t, cam) => {
        // a tall view is narrow, so the button hangs nearer the middle of it
        const tall = clamp((1.5 - cam.aspect) / 0.95, 0, 1);
        discAt.set(lerp(-47, -21, tall), lerp(50, 60, tall), -128);
        disc.position.copy(discAt);
        disc.rotation.z = 0.05 * Math.sin(t * 0.3);
      });
    }
    {
      const spots = [[-7, 31, -60, 8, 3.0], [15, 32, -66, 11, 3.8], [38, 25, -56, 8.5, 3.1], [2, 23, -80, 6, 2.2], [-58, 27, -72, 9, 3.2], [62, 34, -78, 11, 3.8], [28, 39, -90, 8, 2.8]].slice(0, coarse ? 5 : 7);
      const base = new THREE.PlaneGeometry(2, 2);
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index;
      g.setAttribute('position', base.attributes.position);
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(spots.flatMap((s) => [s[0], s[1], s[2], rng.next() * 40])), 4));
      g.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(spots.flatMap((s) => [s[3], s[4]])), 2));
      g.instanceCount = spots.length;
      const cotton = new THREE.Mesh(g, shader('KnitCotton', /* glsl */ `
        attribute vec4 aAt;
        attribute vec2 aSize;
        uniform float uTime;
        varying vec3 vWorld;
        varying vec4 vAt;
        varying vec2 vSize;
        void main() {
          vec3 c = aAt.xyz + vec3(1.3 * sin(uTime * 0.17 + aAt.w), 0.25 * sin(uTime * 0.4 + aAt.w), 0.0);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 p = c + right * position.x * aSize.x * 1.12 + up * position.y * aSize.x * 0.72;
          vWorld = p;
          vAt = vec4(c, aAt.w);
          vSize = aSize;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`, /* glsl */ `
        uniform vec3 uCotton;
        varying vec3 vWorld;
        varying vec4 vAt;
        varying vec2 vSize;
        float puff(vec3 p) {
          vec3 q = p / vec3(vSize.x, vSize.y, vSize.x * 0.5);
          float bumps = 0.34 * sin(q.x * 6.0 + vAt.w) * sin(q.x * 2.3 + vAt.w * 2.0);
          float d = 1.0 - length(q * vec3(1.0, q.y < 0.0 ? 1.3 : 0.95 - 0.4 * bumps, 1.0));
          vec3 w = p * 0.34 + vAt.w;
          d += (dsNoise3(w) - 0.5) * 0.85 + (dsNoise3(w * 2.7) - 0.5) * 0.4;
          // teased-out fibres
          d += (dsNoise3(w * vec3(14.0, 6.0, 9.0)) - 0.5) * 0.3;
          return clamp(d * 2.4, 0.0, 1.0);
        }
        void main() {
          vec3 rd = normalize(vWorld - cameraPosition);
          float stepLen = vSize.x * 1.1 / 11.0;
          vec3 p = vWorld - vAt.xyz - rd * vSize.x * 0.55 + rd * stepLen * dsHash12(gl_FragCoord.xy);
          float T = 1.0;
          vec3 acc = vec3(0.0);
          for (int i = 0; i < 11; i++) {
            float d = puff(p);
            if (d > 0.01) {
              float toward = puff(p + uSun * vSize.y * 0.55) * 0.9 + puff(p + uSun * vSize.y * 1.2) * 0.5;
              vec3 l = uCotton * (uSunCol * 0.42 * exp(-toward * 1.5) + uHemiUp * (0.62 + 0.3 * clamp(p.y / vSize.y, -1.0, 1.0)));
              float a = 1.0 - exp(-d * stepLen * 1.3);
              acc += l * a * T;
              T *= 1.0 - a;
            }
            p += rd * stepLen;
          }
          // the thread each cloud hangs by
          gl_FragColor = vec4(acc, 1.0 - T);
        }`, { uCotton: { value: colour(...P.cloud) } }, { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
      cotton.frustumCulled = false;
      cotton.renderOrder = 3;
      scene.add(cotton);
      // threads
      const line = mesher();
      for (const [i, s] of spots.entries()) for (const k of [-0.32, 0.3]) line.rod([s[0] + k * s[3], s[1] + 0.8, s[2]], [s[0] + k * s[3], 130, s[2]], 0.055, 0.055, name === 'night' ? [0.5, 0.55, 0.8] : [0.95, 0.93, 0.88], K.felt, 4).at(0, 0, 0.0001 * i);
      const hang = new THREE.Mesh(line.geometry(), craft);
      hang.frustumCulled = false;
      hang.userData.noShadow = true;
      scene.add(hang);
    }

    // --- loose bits in the air: lint in the light, or little snow pom-poms ---------------------------------------------------------------------------------
    {
      const flakes = !!P.flakes;
      const n = (flakes ? 420 : 130) * (coarse ? 0.6 : 1);
      const pos = new Float32Array(Math.round(n) * 3);
      const seed = new Float32Array(Math.round(n));
      for (let i = 0; i < seed.length; i++) { pos.set([rng.range(-40, 40), rng.range(0, 30), rng.range(-50, 20)], i * 3); seed[i] = rng.next(); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      const bits = new THREE.Points(g, new THREE.ShaderMaterial({
        name: 'KnitLint',
        uniforms: { uTime: u.uTime, uPx: { value: 700 }, uColor: { value: flakes ? colour('#ffffff', 0.95) : name === 'night' ? colour('#ffe08a', 2.2) : colour(...P.sunColor).multiplyScalar(0.42) }, uFall: { value: flakes ? 1 : 0 } },
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform float uPx;
          uniform float uFall;
          varying float vA;
          void main() {
            vec3 p = position;
            p.y = mix(p.y * 0.5 + 1.2 * sin(uTime * 0.2 + aSeed * 50.0), mod(p.y - uTime * (0.7 + aSeed), 30.0), uFall) + 1.0;
            p.x += 1.4 * sin(uTime * 0.25 + aSeed * 70.0);
            p.z += 1.0 * cos(uTime * 0.2 + aSeed * 30.0);
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float z = max(-mv.z, 1.0);
            vA = mix(0.4 + 0.6 * sin(uTime * (0.5 + aSeed) + aSeed * 80.0), 1.0, uFall) * smoothstep(4.0, 9.0, z);
            gl_PointSize = clamp(uPx * (0.07 + 0.09 * aSeed) * mix(0.8, 2.0, uFall) / z * 1.1, 1.0, 26.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uFall;
          varying float vA;
          void main() {
            vec2 p = gl_PointCoord * 2.0 - 1.0;
            float r = length(p);
            float a = clamp(vA, 0.0, 1.0) * (1.0 - smoothstep(0.35, 1.0, r));
            gl_FragColor = vec4(uColor * a * mix(1.0, 0.8 + 0.25 * (p.y * -0.5 + 0.5), uFall), a * uFall);
          }`,
        transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      }));
      bits.frustumCulled = false;
      bits.renderOrder = 6;
      scene.add(bits);
      addUpdater((t, cam, h) => { bits.material.uniforms.uPx.value = h; });
    }

    // smoke from two chimneys: curls of grey wool
    const smoke = [];
    {
      const geo = pomGeometry(70, false);
      const list = [];
      homes.slice(0, 3).forEach((q, i) => {
        const top = new THREE.Vector3(1.25, 5.3, -0.35).applyMatrix4(onGround(q.x, q.z, q.yaw, q.s, 0, 0.5));
        for (let k = 0; k < 6; k++) { smoke.push({ top, k, i }); list.push([new THREE.Matrix4(), mix3(cream, lin(P.air), 0.4).map((v) => v * 1.5)]); }
      });
      smoke.mesh = instanced(geo, list);
    }

    // --- shadows, worked out once: nothing that matters moves far ----------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    {
      const mid = new THREE.Vector3(0, 4, -22);
      const cam = new THREE.OrthographicCamera(-52, 52, 42, -42, 1, 260);
      cam.position.copy(sun).multiplyScalar(130).add(mid);
      cam.lookAt(mid);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      u.uShadowMatrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
      const casters = new THREE.Scene();
      const copy = (src) => {
        let c;
        if (src.isInstancedMesh) {
          c = new THREE.InstancedMesh(src.geometry, flat, 1);
          c.instanceMatrix = src.instanceMatrix;
          c.count = src.count;
        } else c = new THREE.Mesh(src.geometry, flat);
        c.frustumCulled = false;
        casters.add(c);
      };
      [hills, made, treesA, treesB, treesC, flock.body, flock.bits].forEach(copy);
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(casters, cam);
      renderer.setRenderTarget(before);
      flat.dispose();
    }
    u.uShadowMap.value = depth;
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      map.dispose();
      depth.dispose();
    };
    scene.add(keeper);

    // --- motion -------------------------------------------------------------------------------------------------------------------------------------------------------------
    const M = new THREE.Matrix4();
    const T = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    const E = new THREE.Euler();
    const A = new THREE.Vector3();
    const S = new THREE.Vector3();
    flock.forEach((q) => { q.base = onGround(q.x, q.z, q.yaw, q.s, 0.7).multiply(new THREE.Matrix4().makeTranslation(0, 1.22, 0)); });

    function update(t) {
      flock.forEach((q, i) => {
        // now and then one hops on the spot; the rest nod over the grass
        const beat = (t * 0.22 + q.p) % 3;
        const hop = beat < 0.18 ? Math.sin((beat / 0.18) * Math.PI) : 0;
        E.set(0.02 * Math.sin(t * 1.1 + q.p), 0.12 * Math.sin(t * 0.17 + q.p), -0.1 * (0.5 + 0.5 * Math.sin(t * 0.6 + q.p)) + 0.12 * hop);
        M.copy(q.base).multiply(T.compose(A.set(0, hop * 0.8, 0), Q.setFromEuler(E), S.set(1, 1 + 0.03 * Math.sin(t * 1.4 + q.p), 1)));
        flock.bits.setMatrixAt(i, M);
        M.multiply(T.makeScale(1.12, 0.9, 0.95));
        flock.body.setMatrixAt(i, M);
      });
      flock.bits.instanceMatrix.needsUpdate = flock.body.instanceMatrix.needsUpdate = true;
      smoke.forEach((q, i) => {
        const f = (t * 0.07 + q.k / 6 + q.i * 0.13) % 1;
        const s = 0.2 + 0.75 * f;
        const fade = Math.min(1, f * 8) * smoothstep(1, 0.75, f);
        A.set(q.top.x + 2.6 * f * f + 0.35 * Math.sin(f * 7 + q.i), q.top.y + 5.2 * f, q.top.z + 0.3 * Math.cos(f * 6));
        smoke.mesh.setMatrixAt(i, M.compose(A, Q.setFromEuler(E.set(f * 3, f * 2, q.k)), S.setScalar(Math.max(s * fade, 1e-3))));
      });
      smoke.mesh.instanceMatrix.needsUpdate = true;
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.045);
        const x = lerp(-0.5 + 4.2 * s, 0.5 + 3 * s, tall);
        const z = lerp(25.5, 34, tall) - 1.8 * Math.sin(t * 0.03 + 1);
        const floor = heightAt(x, z) + 3.4;
        pos.set(x, Math.max(floor, lerp(9.4, 14, tall) + 1.1 * Math.sin(t * 0.037)), z);
        look.set(lerp(0.4 + 2.2 * s, 0.5 + 1.4 * s, tall), lerp(7.6, 8.4, tall), -22);
      },
    };
  },
};
