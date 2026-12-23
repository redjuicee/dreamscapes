import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, mix3, smoothstep } from '../util.js';

// A whole world small enough to walk round before supper. The planet turns under a fixed sun, so day
// and night sweep over it and the windows come on along the dark side.
//
// Everything on the ground is placed by direction from the middle of the planet: heightOf(direction)
// gives the lie of the land, and seat() stands a thing upright on it.

const R = 40;

const MOODS = {
  spring: {
    sun: ['#fff0d8', 1.95], sky: ['#8fb8f0', 0.5], night: ['#5a78d0', 0.36], dusk: '#ff7a3c', air: ['#6fb4ff', 0.8],
    space: ['#070a24', '#2a1f66', '#0f5a78', '#ff9ac0'], nebula: 0.62, stars: 1,
    grass: ['#5da83c', '#96c94a'], forest: '#3f8a3e', sand: '#f0d9a0', rock: '#8d7f78', snow: 0.62, polar: 0.84,
    sea: ['#3fd0c8', '#1f86c4', '#0f4c94'], pine: ['#1f6b3f', '#2f8a4a'], round: ['#4fa03a', '#86bf45', '#f2a7c0'], cloud: '#ffffff', aurora: 0.5,
    post: { exposure: 0.92, bloom: [0.2, 0.55, 1.15], vignette: 0.32, grade: { contrast: 1.06, saturation: 1.1, lift: '#03040c', gain: '#fffdf8' } },
  },
  autumn: {
    sun: ['#ffdca8', 2.1], sky: ['#9aa6d8', 0.38], night: ['#6660b0', 0.36], dusk: '#ff9466', air: ['#ffb27a', 0.8],
    space: ['#140a20', '#5a2348', '#8a4a2c', '#ffd08a'], nebula: 0.7, stars: 0.8,
    grass: ['#8a9440', '#c4ac50'], forest: '#7c7436', sand: '#ecc890', rock: '#7d6a62', snow: 0.72, polar: 0.88,
    sea: ['#54b8b0', '#1f5a86', '#122a56'], pine: ['#3f6636', '#5c7a3a'], round: ['#d9622a', '#e89a2e', '#b83a26'], cloud: '#fff0dc', aurora: 0.35,
    post: { exposure: 0.92, bloom: [0.2, 0.55, 1.15], vignette: 0.36, grade: { contrast: 1.06, saturation: 1.08, lift: '#0a0408', gain: '#fffaf0' } },
  },
  winter: {
    sun: ['#ffe6d0', 1.55], sky: ['#8fbcff', 0.4], night: ['#5a80e0', 0.42], dusk: '#ff7a78', air: ['#8fd0ff', 1.0],
    space: ['#04101f', '#0f3a5c', '#1f7a72', '#9ae0ff'], nebula: 0.6, stars: 1.2,
    grass: ['#e6eef6', '#d3e0ee'], forest: '#c3d3e2', sand: '#d8d4c8', rock: '#77808e', snow: 0.12, polar: 0.62,
    sea: ['#7fd0e0', '#2a6fa8', '#123a70'], pine: ['#2f6a5e', '#e8f2fa'], round: ['#dbe8f4', '#f2f7fc', '#a9bfd4'], cloud: '#f4f8ff', aurora: 1.3,
    post: { exposure: 0.88, bloom: [0.26, 0.6, 1.15], vignette: 0.34, grade: { contrast: 1.06, saturation: 1.08, lift: '#02060c', gain: '#ffffff' } },
  },
  blossom: {
    sun: ['#fff2e6', 1.7], sky: ['#ffc8dc', 0.46], night: ['#a894e0', 0.62], dusk: '#ffa0b0', air: ['#ffc0dc', 1.05],
    space: ['#6f6cc0', '#e59ac4', '#ffcfa8', '#fff2e0'], nebula: 1, stars: 0.35, pastel: 1,
    grass: ['#8fc98a', '#bfe09a'], forest: '#8cc090', sand: '#fff0d4', rock: '#a893a6', snow: 0.6, polar: 0.86,
    sea: ['#8ff0e0', '#4ab4d8', '#3a7cc4'], pine: ['#4a9a86', '#7cc0a0'], round: ['#ff9ec2', '#ffc4d8', '#ffe0ea'], cloud: '#fff6fa', aurora: 0,
    post: { exposure: 0.84, bloom: [0.12, 0.6, 1.2], vignette: 0.2, grade: { contrast: 1.05, saturation: 1.1, lift: '#0a0610', gain: '#ffffff' } },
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


const K = { plain: 0, land: 1, leaf: 2, glow: 3, cloud: 4, stone: 5, moon: 6 };

// ---------------------------------------------------------------------------------------------

// a sphere made of six square faces, its corners shared: directions, and the triangles between them
function cubeSphere(n) {
  const dirs = [];
  const index = [];
  const faces = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  const seen = new Map();
  for (const [c, a, b] of faces) {
    const ids = [];
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const u = Math.tan(((i / n) * 2 - 1) * Math.PI * 0.25);
        const v = Math.tan(((j / n) * 2 - 1) * Math.PI * 0.25);
        const p = [0, 1, 2].map((k) => c[k] + a[k] * u + b[k] * v);
        const l = Math.hypot(...p);
        const d = p.map((q) => q / l);
        const edge = i === 0 || j === 0 || i === n || j === n;
        const key = edge ? d.map((q) => Math.round(q * 1e4)).join() : '';
        let id = edge ? seen.get(key) : undefined;
        if (id === undefined) {
          id = dirs.length;
          dirs.push(d);
          if (edge) seen.set(key, id);
        }
        ids.push(id);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const q = j * (n + 1) + i;
        const [A, B, C, D] = [ids[q], ids[q + 1], ids[q + n + 2], ids[q + n + 1]];
        if ((i + j) % 2) index.push(A, B, C, A, C, D);
        else index.push(A, B, D, B, C, D);
      }
    }
  }
  return { dirs, index };
}

const LIGHT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSun;
  uniform vec3 uSunCol;
  uniform vec3 uSky;
  uniform vec3 uNight;
  uniform vec3 uDusk;
  uniform vec3 uAir;
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  float sq(float x) { return x * x; }
  float shadowAt(vec3 P, vec3 N) {
    vec4 s = uShadowMatrix * vec4(P + N * (0.18 + 0.5 * sq(1.0 - clamp(dot(N, uSun), 0.0, 1.0))), 1.0);
    vec3 q = s.xyz * 0.5 + 0.5;
    if (q.x < 0.01 || q.x > 0.99 || q.y < 0.01 || q.y > 0.99 || q.z > 0.999) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 5; i++) {
      float a = turn + float(i) * 2.4;
      lit += step(q.z - 0.0012, texture2D(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 5.0) * 0.0011).r);
    }
    return lit / 5.0;
  }
  // daylight at a place: 1 by day, 0 at night
  float dayAt(vec3 up) { return smoothstep(-0.12, 0.28, dot(up, uSun)); }
  vec3 sunAt(vec3 up) { return uSunCol * mix(uDusk, vec3(1.0), smoothstep(0.0, 0.34, dot(up, uSun))) * smoothstep(-0.14, 0.05, dot(up, uSun)); }
  vec3 ambient(vec3 N, vec3 up, float day) {
    float sky = 0.6 + 0.4 * dot(N, up);
    return uSky * sky * day + uNight * sky + uDusk * 0.13 * exp(-sq(dot(up, uSun) / 0.16));
  }
  // the air between you and the edge of the world
  vec3 throughAir(vec3 c, vec3 P, vec3 V, vec3 up, float day) {
    float limb = pow(clamp(1.0 - dot(up, V), 0.0, 1.0), 3.2);
    vec3 air = uAir * day * 0.62 + uDusk * 0.32 * exp(-sq((dot(up, uSun) - 0.06) / 0.17)) + uNight * 0.24;
    return mix(c, air, limb * 0.62);
  }`;

export default {
  id: 'pocket-planet',
  title: 'Pocket Planet',
  subtitle: 'One small round world, with its own seas, snow, villages and night',
  swatch: ['#58c4a0', '#2a2a72'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['spring', 'autumn', 'winter', 'blossom']);
    const P = MOODS[name];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = (hex, k = 1) => new THREE.Color(...lin(hex, k));
    const sun = new THREE.Vector3(-0.78, 0.42, 0.46).normalize();
    atmo.set({ sunDir: sun, sunColor: P.sun, fog: { density: 0 } });

    const u = {
      uTime: atmo.uniforms.uTime,
      uSun: { value: sun },
      uSunCol: { value: colour(...P.sun) },
      uSky: { value: colour(...P.sky) },
      uNight: { value: colour(...P.night) },
      uDusk: { value: colour(P.dusk) },
      uAir: { value: colour(...P.air) },
      uShadowMap: { value: null },
      uShadowMatrix: { value: new THREE.Matrix4() },
    };

    // --- the lie of the land ------------------------------------------------------------------------
    const o = [rng.range(0, 50), rng.range(0, 50), rng.range(0, 50)];
    const n3 = (d, s, k) => noise.noise3d(d[0] * s + o[0] + k, d[1] * s + o[1] - k, d[2] * s + o[2] + k * 0.7);
    const sites = [];
    const rawHeight = (d) => {
      const c = n3(d, 1.15, 0) * 0.62 + n3(d, 2.3, 9) * 0.27 + n3(d, 5.1, 21) * 0.1 + 0.07;
      if (c < 0) return -0.25 - 4.2 * smoothstep(0, 0.3, -c);
      let h = 0.45 + 2.1 * smoothstep(0.0, 0.3, c) + 0.5 * n3(d, 6.3, 4) * smoothstep(0.03, 0.15, c);
      const m = smoothstep(0.02, 0.42, n3(d, 1.55, 40)) * smoothstep(0.06, 0.24, c);
      if (m > 0) {
        const r1 = 1 - Math.abs(n3(d, 2.7, 55));
        const r2 = 1 - Math.abs(n3(d, 5.6, 60));
        h += m * (r1 * r1 * r1 * 5.4 + r2 * r2 * 1.5 * r1);
      }
      // rivers: sea water let in along a winding line
      const river = Math.abs(n3(d, 1.9, 80) + 0.12 * n3(d, 6, 81));
      const cut = (1 - smoothstep(0.022, 0.062, river)) * (1 - smoothstep(2.6, 4.6, h));
      return lerp(h, -0.42, cut);
    };
    const heightOf = (d) => {
      let h = rawHeight(d);
      for (const s of sites) {
        const a = Math.acos(clamp(d[0] * s.d[0] + d[1] * s.d[1] + d[2] * s.d[2], -1, 1));
        if (a < s.r * 1.7) h = lerp(s.h, h, smoothstep(s.r * 0.85, s.r * 1.7, a));
      }
      return h;
    };
    const anyDir = () => {
      const y = rng.range(-1, 1);
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(1 - y * y);
      return [Math.cos(a) * r, y, Math.sin(a) * r];
    };
    const frameAt = (d, yaw = 0) => {
      const up = new THREE.Vector3(...d);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
      return q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
    };
    const around = (d, x, z) => {
      // a direction a little way off, x and z units over the ground
      const v = new THREE.Vector3(x / R, 1, z / R).applyQuaternion(frameAt(d)).normalize();
      return [v.x, v.y, v.z];
    };
    const seat = (d, yaw = 0, s = 1, sink = 0.08, h = heightOf(d)) => new THREE.Matrix4().compose(new THREE.Vector3(...d).multiplyScalar(R + h - sink), frameAt(d, yaw), new THREE.Vector3(s, s, s));
    const between = (a, b) => Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));

    // villages want gentle ground with water in sight
    const wanted = 8;
    {
      const picks = [];
      for (let i = 0; i < 700; i++) {
        const d = anyDir();
        if (Math.abs(d[1]) > 0.72) continue;
        const h = rawHeight(d);
        if (h < 0.6 || h > 2.4) continue;
        let wet = 0;
        let steep = 0;
        for (let k = 0; k < 8; k++) {
          const e = rawHeight(around(d, Math.cos(k * 0.785) * 6.5, Math.sin(k * 0.785) * 6.5));
          const e2 = rawHeight(around(d, Math.cos(k * 0.785) * 3, Math.sin(k * 0.785) * 3));
          if (e < 0) wet++;
          steep += Math.abs(e2 - h);
        }
        picks.push({ d, h: clamp(h, 0.9, 1.7), score: -steep * 0.6 - Math.abs(wet - 2.5) + rng.range(0, 1), r: 0.115 });
      }
      picks.sort((a, b) => b.score - a.score);
      for (const p of picks) if (sites.length < wanted && sites.every((s) => between(s.d, p.d) > 0.55)) sites.push(p);
    }

    // --- ground and sea, on one grid --------------------------------------------------------------------
    const grid = cubeSphere(coarse ? 64 : 88);
    const count = grid.dirs.length;
    const heights = new Float32Array(count);
    const pos = new Float32Array(count * 3);
    grid.dirs.forEach((d, i) => {
      const h = heightOf(d);
      heights[i] = h;
      pos.set(d.map((q) => q * (R + h)), i * 3);
    });
    const ground = new THREE.BufferGeometry();
    ground.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    ground.setAttribute('aH', new THREE.BufferAttribute(heights, 1));
    ground.setIndex(grid.index);
    ground.computeVertexNormals();
    const seaIndex = [];
    for (let i = 0; i < grid.index.length; i += 3) {
      const t = [grid.index[i], grid.index[i + 1], grid.index[i + 2]];
      if (t.some((k) => heights[k] < 0.12)) seaIndex.push(...t);
    }
    const water = new THREE.BufferGeometry();
    water.setAttribute('position', new THREE.BufferAttribute(new Float32Array(grid.dirs.flatMap((d) => d.map((q) => q * R))), 3));
    water.setAttribute('aH', ground.attributes.aH);
    water.setIndex(seaIndex);

    const vs = (extra = '', move = '') => /* glsl */ `
      ${extra}
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      void main() {
        vec3 p = position;
        ${move}
        vLocal = p;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`;
    const shader = (key, vertexShader, fragmentShader, uniforms = {}, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: { ...u, ...uniforms }, vertexShader, fragmentShader: NOISE_GLSL + LIGHT + fragmentShader, ...extra });

    const world = new THREE.Group();
    scene.add(world);
    const centres = Array.from({ length: wanted }, (_, i) => new THREE.Vector3(...(sites[i]?.d ?? [0, 0, 0])));
    const land = new THREE.Mesh(ground, shader('PlanetLand', vs('attribute float aH; varying float vH;', 'vH = aH;'), /* glsl */ `
      uniform vec3 uGrassA;
      uniform vec3 uGrassB;
      uniform vec3 uForest;
      uniform vec3 uSand;
      uniform vec3 uRock;
      uniform float uSnowLine;
      uniform float uPolar;
      uniform vec3 uSites[${wanted}];
      uniform vec3 uCrop[4];
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying float vH;
      void main() {
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        vec3 up = normalize(vWorld);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 d = normalize(vLocal);
        float slope = 1.0 - clamp(dot(N, up), 0.0, 1.0);
        float n1 = dsNoise3(vLocal * 0.35);
        float n2 = dsNoise3(vLocal * 1.3 + 7.0);
        float n3 = dsNoise3(vLocal * 4.2 + 3.0);
        vec3 c = mix(uGrassA, uGrassB, smoothstep(0.25, 0.75, n1 * 0.7 + n2 * 0.3));
        c = mix(c, uForest, smoothstep(0.52, 0.66, dsNoise3(vLocal * 0.16 + 20.0) * 0.8 + n2 * 0.2) * 0.75);
        c *= 0.84 + 0.32 * n3;
        // fields round the villages: a patchwork of strips
        for (int i = 0; i < ${wanted}; i++) {
          vec3 s = uSites[i];
          float cs = dot(d, s);
          if (cs > 0.9) {
            vec3 t1 = normalize(cross(vec3(0.13, 0.97, 0.21), s) + vec3(1e-5));
            vec3 t2 = cross(s, t1);
            vec2 q = vec2(dot(d, t1), dot(d, t2)) * ${R.toFixed(1)};
            float r = length(q);
            float ring = smoothstep(4.0, 4.5, r) * (1.0 - smoothstep(9.0, 9.8, r + 2.2 * n2));
            vec2 g = vec2(q.x * 0.36 + q.y * 0.1, q.y * 0.5 - q.x * 0.14);
            vec2 id = floor(g);
            vec2 f = fract(g);
            float h = dsHash12(id + float(i) * 13.0);
            vec3 crop = h < 0.3 ? uCrop[0] : (h < 0.55 ? uCrop[1] : (h < 0.78 ? uCrop[2] : uCrop[3]));
            float rows = h > 0.5 ? sin(g.x * 34.0) : sin(g.y * 30.0);
            crop *= 0.9 + 0.13 * rows;
            float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
            crop = mix(uForest * 0.8, crop, smoothstep(0.03, 0.08, edge));
            c = mix(c, crop, ring * smoothstep(0.35, 0.6, vH) * (1.0 - smoothstep(2.2, 2.8, vH)) * (1.0 - smoothstep(0.06, 0.12, slope)));
            // lanes and the trodden green in the middle
            float lane = min(abs(q.x + 0.5 * sin(q.y * 0.5)), abs(q.y - 0.4 * sin(q.x * 0.6)));
            c = mix(c, uSand * 0.86, (1.0 - smoothstep(0.16, 0.3, lane)) * (1.0 - smoothstep(9.0, 11.0, r)) * smoothstep(0.3, 0.5, vH));
            c = mix(c, uSand * 0.8, (1.0 - smoothstep(1.0, 1.6, r)) * 0.8);
          }
        }
        c = mix(uSand * (0.92 + 0.14 * n3), c, smoothstep(0.34, 0.62, vH + 0.22 * (n2 - 0.5)));
        // bare rock on the steep sides, with a band or two in it
        float bare = smoothstep(0.12, 0.26, slope + 0.1 * (n2 - 0.5)) * smoothstep(1.0, 2.4, vH);
        bare = max(bare, smoothstep(4.2, 6.2, vH + n2));
        vec3 rock = uRock * (0.7 + 0.42 * n3) * (0.95 + 0.07 * sin(vH * 4.0 + n1 * 9.0));
        c = mix(c, rock, bare);
        float cold = smoothstep(uPolar, uPolar + 0.07, abs(d.y) + 0.05 * (n2 - 0.5));
        float snow = max(cold, smoothstep(mix(3.0, 8.5, uSnowLine), mix(3.8, 9.6, uSnowLine), vH + 1.4 * (n2 - 0.5) + 2.0 * abs(d.y)) * (1.0 - smoothstep(0.3, 0.5, slope)));
        c = mix(c, vec3(0.86, 0.91, 0.97) * (0.93 + 0.1 * n3), snow);
        float day = dayAt(up);
        float sh = shadowAt(vWorld, N);
        float nl = max(dot(N, uSun), 0.0);
        vec3 col = c * (sunAt(up) * nl * sh + ambient(N, up, day));
        // lamplight spilled on the streets at night
        for (int i = 0; i < ${wanted}; i++) {
          float r = acos(clamp(dot(d, uSites[i]), -0.9999, 0.9999)) * ${R.toFixed(1)};
          col += c * vec3(1.0, 0.55, 0.2) * exp(-r * r * 0.16) * (1.0 - day) * 1.1;
        }
        col = throughAir(col, vWorld, V, up, day);
        gl_FragColor = vec4(col, 1.0);
      }`, {
      uGrassA: { value: colour(P.grass[0]) }, uGrassB: { value: colour(P.grass[1]) }, uForest: { value: colour(P.forest) }, uSand: { value: colour(P.sand) }, uRock: { value: colour(P.rock) },
      uSnowLine: { value: P.snow }, uPolar: { value: P.polar }, uSites: { value: centres },
      uCrop: { value: (name === 'winter' ? ['#dfe8f0', '#cfdce8', '#e8eef4', '#bccbd8'] : name === 'autumn' ? ['#d9a840', '#b8803a', '#8a9a40', '#c86a3a'] : name === 'blossom' ? ['#ffe08a', '#c8a8f0', '#a8dc8a', '#ffb4c4'] : ['#f0cc4a', '#a8c84a', '#6fae3e', '#c89a5a']).map((h) => colour(h)) },
    }));
    world.add(land);

    const sea = new THREE.Mesh(water, shader('PlanetSea', vs('attribute float aH; varying float vH;', 'vH = aH;').replace('* normal', '* position'), /* glsl */ `
      uniform vec3 uSea[3];
      uniform float uPolar;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying float vH;
      void main() {
        vec3 up = normalize(vWorld);
        vec3 V = normalize(cameraPosition - vWorld);
        float depth = max(-vH, 0.0);
        vec3 q = vLocal * 0.9 + vec3(uTime * 0.12, uTime * 0.05, -uTime * 0.09);
        vec3 q2 = vLocal * 2.4 - vec3(uTime * 0.16, -uTime * 0.12, uTime * 0.1);
        vec3 w = vec3(dsNoise3(q), dsNoise3(q + 31.0), dsNoise3(q + 57.0)) - 0.5 + 0.55 * (vec3(dsNoise3(q2), dsNoise3(q2 + 13.0), dsNoise3(q2 + 71.0)) - 0.5);
        vec3 N = normalize(up + w * 0.26);
        float n = dsNoise3(vLocal * 0.5 + 4.0);
        vec3 c = mix(uSea[0], uSea[1], smoothstep(0.15, 1.7, depth + 0.7 * (n - 0.5)));
        c = mix(c, uSea[2], smoothstep(1.6, 4.4, depth + 0.6 * (n - 0.5)));
        c *= 0.86 + 0.3 * dsNoise3(vLocal * 0.17 + 60.0);
        float day = dayAt(up);
        float sh = shadowAt(vWorld, up);
        vec3 S = sunAt(up);
        vec3 col = c * (S * max(dot(N, uSun), 0.0) * mix(0.35, 1.0, sh) * 0.85 + ambient(N, up, day));
        // the sky lies on the water where you look along it
        float fr = 0.03 + 0.7 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 4.0);
        col = mix(col, uAir * day * 0.8 + uNight * 0.3, clamp(fr, 0.0, 1.0) * 0.7);
        vec3 H = normalize(uSun + V);
        float spec = max(dot(N, H), 0.0);
        col += S * (pow(spec, 260.0) * 3.2 + pow(spec, 28.0) * 0.16) * sh;
        // little waves coming in round every shore
        float shore = 1.0 - smoothstep(0.0, 0.62, depth);
        float roll = sin(depth * 17.0 + uTime * 1.3 + 3.0 * dsNoise3(vLocal * 0.8));
        float foam = smoothstep(0.35, 0.9, roll + (dsNoise3(vLocal * 5.0) - 0.5) * 1.1) * shore;
        foam = max(foam, 1.0 - smoothstep(0.0, 0.13, depth));
        // ice round the poles, in floes
        vec3 d = normalize(vLocal);
        float ice = smoothstep(uPolar - 0.08, uPolar + 0.02, abs(d.y) + 0.1 * (dsNoise3(vLocal * 0.7 + 9.0) - 0.5));
        float crack = smoothstep(0.03, 0.09, abs(dsNoise3(vLocal * 0.75) - 0.5)) * smoothstep(0.02, 0.07, abs(dsNoise3(vLocal * 1.1 + 40.0) - 0.5));
        vec3 white = S * max(dot(up, uSun), 0.0) * mix(0.35, 1.0, sh) + ambient(up, up, day);
        col = mix(col, vec3(0.92, 0.96, 1.0) * white, max(foam * 0.8, ice * crack * 0.95));
        col = throughAir(col, vWorld, V, up, day);
        gl_FragColor = vec4(col, 1.0);
      }`, { uSea: { value: P.sea.map((h) => colour(h)) }, uPolar: { value: P.polar } }));
    world.add(sea);

    // --- things on the ground ---------------------------------------------------------------------------
    const thing = shader('PlanetThing', /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      uniform float uTime;
      void main() {
        vLocal = position;
        vColor = color;
        vInfo = aInfo;
        vec3 n = normal;
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
          #ifdef USE_INSTANCING_COLOR
            vColor *= instanceColor;
          #endif
        #endif
        vec4 w = modelMatrix * p;
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * n;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        float kind = floor(vInfo.x + 0.5);
        vec3 up = normalize(vWorld);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        if (dot(N, V) < 0.0) N = -N;
        float away = step(${(R * 1.4).toFixed(1)}, length(vWorld)); // moon and rocks stand in full sun
        float day = max(dayAt(up), away);
        vec3 c = max(vColor, 0.0);
        vec3 col;
        if (kind == ${K.glow}.0) {
          // window glass: dark by day, lit when the sun has gone
          col = mix(vec3(1.0, 0.56, 0.2) * 3.0 * vInfo.y, c * (uSky * 0.6 + sunAt(up) * 0.15), smoothstep(0.1, 0.55, day));
        } else {
          float soft = 0.0;
          if (kind == ${K.leaf}.0) { N = normalize(mix(N, up, 0.25)); soft = 0.3; c *= 0.8 + 0.4 * dsNoise3(vWorld * 2.1); }
          if (kind == ${K.stone}.0 || kind == ${K.moon}.0) c *= 0.75 + 0.5 * dsNoise3(vLocal * 2.4);
          float nl = dot(N, uSun);
          float sh = shadowAt(vWorld, N);
          vec3 S = mix(sunAt(up), uSunCol * 0.75, away);
          col = c * (S * max(nl * (1.0 - soft) + soft, 0.0) * mix(sh, 1.0, soft * 0.4) + ambient(N, up, day));
          col += c * vec3(1.0, 0.5, 0.18) * vInfo.y * (1.0 - day);
        }
        if (length(vWorld) < ${(R * 1.4).toFixed(1)}) col = throughAir(col, vWorld, V, up, day);
        gl_FragColor = vec4(col, 1.0);
      }`, {}, { side: THREE.DoubleSide });

    const m = mesher();
    const lamps = [];
    const Y = new THREE.Vector3(0, 1, 0);
    const walls = (name === 'blossom' ? ['#fff4ea', '#ffe4ec', '#eaf4ff'] : ['#f6ead2', '#fff6e4', '#e9d8c0', '#e8c9a4']).map((h) => lin(h));
    const roofs = (name === 'winter' ? ['#eef4fa', '#e4edf6'] : name === 'blossom' ? ['#e8708a', '#6fa8d8', '#a07fd0'] : ['#c4482e', '#a83c30', '#d8703a', '#3f6f9a']).map((h) => lin(h));
    const timber = lin('#5a3a26');
    const stone = lin('#b5a898');
    const lampAt = (M, x, y, z, s) => lamps.push([new THREE.Vector3(x, y, z).applyMatrix4(M), s]);
    const house = (M, w, h, d, wall, roof) => {
      m.set(M);
      m.box(0, h / 2, 0, w, h, d, wall, K.plain, 0.1);
      const g = new THREE.CylinderGeometry(0.02, 0.707, 1, 4, 1).rotateY(Math.PI / 4);
      // a pitched roof: a squashed prism
      const prism = new THREE.BufferGeometry();
      const [a, b, t] = [w / 2 + 0.1, d / 2 + 0.12, h + d * 0.62];
      const e = h - 0.06;
      const v = [
        [-a, e, b], [a, e, b], [a, t, 0], [-a, e, b], [a, t, 0], [-a, t, 0],
        [a, e, -b], [-a, e, -b], [-a, t, 0], [a, e, -b], [-a, t, 0], [a, t, 0],
      ];
      prism.setAttribute('position', new THREE.Float32BufferAttribute(v.flat(), 3));
      prism.computeVertexNormals();
      m.add(prism, roof);
      const gable = new THREE.BufferGeometry();
      gable.setAttribute('position', new THREE.Float32BufferAttribute([[w / 2, h, d / 2], [w / 2, h, -d / 2], [w / 2, t - 0.07, 0], [-w / 2, h, -d / 2], [-w / 2, h, d / 2], [-w / 2, t - 0.07, 0]].flat(), 3));
      gable.computeVertexNormals();
      m.add(gable, wall, K.plain, 0.1);
      g.dispose();
      m.box(w * 0.28, t - 0.02, d * 0.12, 0.13, 0.42, 0.13, stone);
      const pane = lin('#33506a');
      for (const s of [-1, 1]) {
        for (const x of w > 1 ? [-0.3, 0.3] : [0.18]) m.box(x * w, h * 0.58, s * (d / 2 + 0.005), 0.2, 0.24, 0.03, pane, K.glow, 1);
        m.box(s * (w / 2 + 0.005), h * 0.62, 0, 0.03, 0.24, 0.2, pane, K.glow, 1);
      }
      m.box(w > 1 ? 0 : -0.2, 0.2, d / 2 + 0.01, 0.18, 0.38, 0.03, timber);
    };
    const taken = []; // where trees may not stand
    sites.forEach((site, si) => {
      const D = site.d;
      taken.push([D, 0.092]);
      // the church, or for the first village a small castle on the green
      const yaw = rng.range(0, 6.28);
      let M = seat(D, yaw, 1.1);
      if (si === 0) {
        const wall = lin('#e8dcc8');
        const cap = roofs[0];
        m.set(M);
        m.box(0, 0.7, 0, 2.6, 1.5, 2.1, wall, K.stone, 0.12);
        m.box(0, 1.7, 0, 1.5, 1.2, 1.3, wall, K.stone, 0.12);
        const towers = [[-1.3, -1.05, 2.5, 0.42], [1.3, -1.05, 2.9, 0.42], [-1.3, 1.05, 2.2, 0.42], [1.3, 1.05, 2.3, 0.42], [0.1, -0.1, 4.3, 0.5]];
        for (const [x, z, h, r] of towers) {
          m.set(M.clone().multiply(new THREE.Matrix4().makeTranslation(x, 0, z)));
          m.lathe([[r, 0], [r, h], [r * 1.28, h + 0.1], [r * 1.28, h + 0.3]], 12, wall, K.stone, 0.12);
          m.lathe([[r * 1.4, h + 0.28], [r * 0.6, h + 1.0], [0, h + 1.75]], 12, cap);
          for (let k = 0; k < 4; k++) m.box(Math.cos(k * 1.57 + 0.4) * r, h * 0.72, Math.sin(k * 1.57 + 0.4) * r, 0.16, 0.3, 0.16, lin('#33506a'), K.glow, 1);
          m.rod([0, h + 1.7, 0], [0, h + 2.3, 0], 0.02, 0.02, timber);
          m.box(0.2, h + 2.18, 0, 0.4, 0.2, 0.02, lin('#e8b83a'));
          lampAt(M, x, h * 0.75, z, 1.5);
        }
        m.set(M);
        m.box(0, 0.42, 1.08, 0.5, 0.8, 0.06, timber);
        for (const x of [-0.8, 0.8]) m.box(x, 0.85, 1.07, 0.2, 0.34, 0.04, lin('#33506a'), K.glow, 1);
      } else {
        house(M, 1.9, 1.0, 1.05, walls[0], roofs[0]);
        M = M.clone().multiply(new THREE.Matrix4().makeTranslation(-1.2, 0, 0));
        m.set(M);
        m.box(0, 1.1, 0, 0.72, 2.2, 0.72, walls[0], K.plain, 0.1);
        m.add(new THREE.CylinderGeometry(0.01, 0.62, 1.7, 4).rotateY(Math.PI / 4).translate(0, 3.05, 0), roofs[roofs.length - 1]);
        for (const [x, z] of [[0.37, 0], [-0.37, 0], [0, 0.37], [0, -0.37]]) m.box(x, 1.7, z, x ? 0.03 : 0.22, 0.4, z ? 0.03 : 0.22, lin('#33506a'), K.glow, 1);
        lampAt(M, 0, 1.7, 0, 1.8);
      }
      const homes = si === 0 ? 17 : 10 + Math.floor(rng.next() * 5);
      for (let i = 0; i < homes; i++) {
        const inner = i < homes * 0.45;
        const a = (i / (inner ? homes * 0.45 : homes * 0.55)) * 6.283 + rng.range(-0.2, 0.2) + (inner ? 0 : 0.4);
        const r = (inner ? 2.7 : 4.4) + rng.range(-0.25, 0.4) + (si === 0 ? 0.5 : 0);
        const d = around(D, Math.cos(a) * r, Math.sin(a) * r);
        if (heightOf(d) < 0.55) continue;
        const H = seat(d, -a + Math.PI / 2 + rng.range(-0.3, 0.3), rng.range(0.85, 1.12));
        house(H, rng.range(0.95, 1.45), rng.range(0.62, 1.0), rng.range(0.8, 0.95), rng.pick(walls), rng.pick(roofs));
        lampAt(H, 0, 0.55, 0.7, 1.15);
      }
    });

    // two windmills, on the edge of their villages
    const mills = [];
    for (const site of sites.slice(0, 5)) {
      if (mills.length > 2) break;
      const a = rng.range(0, 6.28);
      const d = [0, 1, 2, 3, 4, 5, 6].map((k) => around(site.d, Math.cos(a + k) * 6.6, Math.sin(a + k) * 6.6)).find((q) => heightOf(q) > 0.7 && heightOf(q) < 3);
      if (!d) continue;
      const M = seat(d, rng.range(-0.6, 0.6), 1.35);
      m.set(M);
      m.lathe([[0.72, 0], [0.46, 2.0], [0.5, 2.05]], 12, walls[1], K.plain, 0.1);
      m.lathe([[0.56, 2.0], [0.4, 2.45], [0, 2.75]], 12, roofs[0]);
      m.box(0, 0.35, 0.68, 0.3, 0.6, 0.06, timber);
      m.box(0, 1.3, 0.56, 0.2, 0.26, 0.06, lin('#33506a'), K.glow, 1);
      lampAt(M, 0, 1.3, 0.7, 1);
      taken.push([d, 0.045]);
      const b = mesher();
      b.rod([0, 0, -0.35], [0, 0, 0.12], 0.07, 0.07, timber);
      for (let k = 0; k < 4; k++) {
        b.at(0, 0, 0.05, 0, 0, (k * Math.PI) / 2);
        b.box(0.0, 0.95, 0, 0.07, 1.9, 0.05, timber);
        b.box(0.2, 1.15, 0, 0.36, 1.35, 0.03, lin('#fff4dc'));
      }
      const sails = new THREE.Mesh(b.geometry(), thing);
      const hold = new THREE.Group();
      hold.applyMatrix4(M.clone().multiply(new THREE.Matrix4().makeTranslation(0, 2.2, 0.62)));
      hold.add(sails);
      world.add(hold);
      mills.push(sails);
    }

    // a lighthouse on the shore nearest a village
    let light = null;
    outer: for (const site of [sites[0], sites[1], sites[2]].filter(Boolean)) {
      for (let r = 5; r < 14; r += 1) {
        for (let k = 0; k < 12; k++) {
          const d = around(site.d, Math.cos(k * 0.523) * r, Math.sin(k * 0.523) * r);
          const h = heightOf(d);
          if (h < 0.35 || h > 1.1) continue;
          if (rawHeight(around(d, Math.cos(k * 0.523) * 2.2, Math.sin(k * 0.523) * 2.2)) > -0.4) continue;
          const M = seat(d, 0, 1.25);
          m.set(M);
          for (let i = 0; i < 5; i++) m.lathe([[0.42 - i * 0.045, i * 0.55], [0.42 - (i + 1) * 0.045, (i + 1) * 0.55]], 12, i % 2 ? lin('#d2402e') : lin('#fff8ee'), K.plain, 0.12);
          m.lathe([[0.36, 2.75], [0.36, 2.85], [0.2, 2.86]], 12, timber);
          m.lathe([[0.17, 2.85], [0.17, 3.15]], 10, lin('#ffe9b0'), K.glow, 2.4);
          m.lathe([[0.28, 3.14], [0, 3.5]], 12, lin('#d2402e'));
          light = new THREE.Vector3(0, 3.0, 0).applyMatrix4(M);
          light.dir = d;
          lamps.push([light, 4.2]);
          taken.push([d, 0.035]);
          break outer;
        }
      }
    }
    // jetties with a rowing boat
    for (const site of sites) {
      for (let k = 0; k < 14; k++) {
        const a = k * 0.449;
        const [r0, r1] = [5.4, 7.6];
        const far = around(site.d, Math.cos(a) * r1, Math.sin(a) * r1);
        if (heightOf(around(site.d, Math.cos(a) * r0, Math.sin(a) * r0)) < 0.3 || heightOf(far) > -0.4) continue;
        const M = new THREE.Matrix4().compose(new THREE.Vector3(...far).multiplyScalar(R + 0.28), frameAt(far, -a), new THREE.Vector3(1, 1, 1));
        m.set(M);
        m.box(-0.8, 0, 0, 3.4, 0.08, 0.42, timber);
        for (const x of [-1.6, -0.6, 0.4, 0.85]) for (const z of [-0.2, 0.2]) m.box(x, -0.1, z, 0.08, 0.7, 0.08, timber);
        m.set(M.clone().multiply(new THREE.Matrix4().makeRotationY(0.3).setPosition(0.3, -0.2, 0.62))).add(new THREE.SphereGeometry(0.5, 10, 6, 0, 6.2832, 1.57, 1.57).scale(1.1, 0.5, 0.45), roofs[1]);
        lampAt(M, 0.85, 0.5, 0, 0.9);
        break;
      }
    }
    m.at();
    const built = new THREE.Mesh(m.geometry(), thing);
    world.add(built);

    // --- woods ----------------------------------------------------------------------------------------------
    const leaf = new THREE.Color();
    const forests = (geometry, wantedTrees, tints, accept, size, step) => {
      const mesh = new THREE.InstancedMesh(geometry, thing, wantedTrees);
      let n = 0;
      for (let i = 0; i < wantedTrees * 14 && n < wantedTrees; i++) {
        const d = anyDir();
        // woods grow in patches
        const thick = n3(d, 3.4, 120) + 0.35 * n3(d, 9, 130);
        if (thick < step) continue;
        const h = heightOf(d);
        if (!accept(d, h)) continue;
        if (taken.some(([c, r]) => between(c, d) < r)) continue;
        const s = rng.range(...size) * (0.85 + 0.25 * smoothstep(step, step + 0.4, thick));
        const M = seat(d, rng.range(0, 6.28), s, 0.06, h);
        mesh.setMatrixAt(n, M);
        leaf.setRGB(...mix3(tints[Math.floor(rng.next() * tints.length)], tints[0], rng.next() * 0.5)).multiplyScalar(rng.range(0.82, 1.15));
        mesh.setColorAt(n, leaf);
        n++;
      }
      mesh.count = n;
      mesh.frustumCulled = false;
      world.add(mesh);
      return mesh;
    };
    const cap = name === 'winter' ? lin('#f2f8ff') : null;
    const bark = lin('#5b3d28');
    // tints are per tree, so the shape itself is nearly white
    const pine = (() => {
      const g = mesher();
      g.add(new THREE.CylinderGeometry(0.05, 0.08, 0.4, 5, 1, true).translate(0, 0.15, 0), bark.map((q) => q * 2.2), K.plain);
      for (const [y, r, h] of [[0.3, 0.52, 0.85], [0.72, 0.42, 0.78], [1.12, 0.3, 0.8]]) g.add(new THREE.ConeGeometry(r, h, 7, 1, true).translate(0, y + h / 2, 0).rotateY(y * 3), (x, yy) => { const t = (yy - y) / h; return cap ? mix3([0.7, 0.85, 0.9], [2.6, 2.4, 2.2], smoothstep(0.25, 0.6, t)) : mix3([0.62, 0.62, 0.62], [1.35, 1.3, 1.1], t); }, K.leaf);
      return g.geometry();
    })();
    const broad = (() => {
      const g = mesher();
      g.add(new THREE.CylinderGeometry(0.05, 0.09, 0.6, 5, 1, true).translate(0, 0.25, 0), bark.map((q) => q * 1.6), K.plain);
      for (const [x, y, z, r] of [[0, 0.95, 0, 0.5], [0.3, 0.78, 0.12, 0.32], [-0.26, 0.8, -0.18, 0.34]]) {
        const s = new THREE.IcosahedronGeometry(r, r > 0.4 ? 1 : 0);
        g.add(s.translate(x, y, z), (px, py) => mix3([0.6, 0.62, 0.66], [1.25, 1.2, 1.1], smoothstep(0.45, 1.4, py)), K.leaf);
      }
      return g.geometry();
    })();
    const many = coarse ? 0.55 : 1;
    const pineTints = name === 'winter' ? [lin('#3a7a68'), lin('#4a8a76')] : P.pine.map((h) => lin(h));
    const steepAt = (d, h) => Math.abs(heightOf(around(d, 0.8, 0.3)) - h);
    const pines = forests(pine, Math.round(1250 * many), pineTints, (d, h) => h > 0.75 && h < 5.2 - 2.5 * Math.abs(d[1]) && Math.abs(d[1]) < P.polar + 0.05 && (h > 2.1 || Math.abs(d[1]) > 0.42 || rng.next() < 0.25) && steepAt(d, h) < 0.9, [0.95, 1.55], -0.02);
    const broads = forests(broad, Math.round(800 * many), P.round.map((h) => lin(h)), (d, h) => h > 0.62 && h < 3 && Math.abs(d[1]) < 0.62 && steepAt(d, h) < 0.6, [0.95, 1.6], 0.06);
    // palms along the warm beaches
    const palm = (() => {
      const g = mesher();
      const at = (t) => [0.35 * t * t, t * 1.5, 0];
      for (let i = 0; i < 4; i++) g.rod(at(i / 4), at((i + 1) / 4), 0.07 - i * 0.008, 0.062 - i * 0.008, bark.map((q) => q * 1.5), K.plain, 5);
      for (let k = 0; k < 7; k++) {
        const a = k * 0.898;
        g.grid(2, 4, (s, t) => { const l = t * 0.95; const w = 0.17 * Math.sin(Math.min(t * 3.4, 3.1)) * (s * 2 - 1); return [0.35 + Math.cos(a) * l - Math.sin(a) * w, 1.52 + 0.42 * t - 0.85 * t * t - Math.abs(s - 0.5) * 0.1, Math.sin(a) * l + Math.cos(a) * w]; }, [1, 1, 1], K.leaf);
      }
      return g.geometry();
    })();
    if (name !== 'winter') forests(palm, Math.round(150 * many), [lin('#4a9a40'), lin('#7ab84a')], (d, h) => h > 0.3 && h < 0.75 && Math.abs(d[1]) < 0.35, [1.1, 1.6], -0.4);

    // --- clouds ---------------------------------------------------------------------------------------------------
    const puffs = [];
    const cloudCount = coarse ? 16 : 26;
    for (let c = 0; c < cloudCount; c++) {
      const d = anyDir();
      if (Math.abs(d[1]) > 0.85) continue;
      const s = rng.range(0.8, 1.5);
      const parts = 6 + Math.floor(rng.next() * 5);
      const base = R + rng.range(7.6, 9.6);
      const yaw = rng.range(0, 6.28);
      const F = frameAt(d, yaw);
      for (let i = 0; i < parts; i++) {
        const t = parts > 1 ? (i / (parts - 1)) * 2 - 1 : 0;
        const r = s * (1.45 - 0.85 * t * t) * rng.range(0.8, 1.15);
        const off = new THREE.Vector3(t * s * 3.9, r * 0.32, rng.range(-1, 1) * s * 1.1).applyQuaternion(F);
        const p = new THREE.Vector3(...d).multiplyScalar(base).add(off);
        puffs.push(new THREE.Matrix4().compose(p, frameAt(p.clone().normalize().toArray(), yaw), new THREE.Vector3(r * 1.25, r * 0.86, r)));
      }
    }
    const cloudMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 3), shader('PlanetCloud', /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vUp;
      void main() {
        vec3 n = normal;
        vec3 p = position;
        // flat underneath, lumpy on top
        p.y = p.y < 0.0 ? p.y * 0.45 : p.y;
        vUp = p.y;
        vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * mat3(instanceMatrix) * n;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      uniform vec3 uCloud;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vUp;
      void main() {
        vec3 up = normalize(vWorld);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 b = vec3(dsNoise3(vWorld * 1.7), dsNoise3(vWorld * 1.7 + 20.0), dsNoise3(vWorld * 1.7 + 43.0)) - 0.5;
        vec3 N = normalize(vNormal / max(length(vNormal), 1e-4) + b * 0.75);
        float day = dayAt(up);
        float nl = dot(N, uSun) * 0.5 + 0.5;
        float edge = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.0);
        vec3 col = uCloud * (sunAt(up) * nl * nl * 0.72 + ambient(N, up, day) * 1.25 + uNight * 0.35);
        col += sunAt(up) * edge * 0.12;
        col = throughAir(col, vWorld, V, up, day);
        gl_FragColor = vec4(col, 1.0);
      }`, { uCloud: { value: colour(P.cloud) } }), puffs.length);
    puffs.forEach((q, i) => cloudMesh.setMatrixAt(i, q));
    cloudMesh.frustumCulled = false;
    const weather = new THREE.Group();
    weather.add(cloudMesh);
    scene.add(weather);

    // --- boats, a whale and balloons ------------------------------------------------------------------------------------
    const seas = [];
    for (let i = 0; i < 500; i++) {
      const d = anyDir();
      if (Math.abs(d[1]) > P.polar - 0.14 || rawHeight(d) > -1.6) continue;
      let room = 0;
      for (let r = 2; r < 13; r += 1.4) {
        let ok = true;
        for (let k = 0; k < 9 && ok; k++) if (rawHeight(around(d, Math.cos(k * 0.698) * r, Math.sin(k * 0.698) * r)) > -0.5) ok = false;
        if (!ok) break;
        room = r;
      }
      seas.push({ d, room });
    }
    seas.sort((a, b) => b.room - a.room);
    const ponds = [];
    for (const s of seas) if (ponds.length < 6 && s.room > 2.9 && ponds.every((q) => between(q.d, s.d) > 0.42)) ponds.push(s);
    const boatGeo = (() => {
      const g = mesher();
      const red = lin(name === 'blossom' ? '#e8708a' : '#b8432e');
      g.grid(14, 8, (s, v) => { const a = (v - 0.5) * Math.PI; const w = 0.55 * Math.pow(Math.sin(Math.PI * (0.1 + s * 0.9)), 0.7); return [(s - 0.5) * 3.2, 0.36 + 0.22 * Math.pow(Math.abs(s - 0.4) * 1.7, 2) - Math.cos(a) * 0.62, Math.sin(a) * w]; }, (s, v) => (Math.abs(v - 0.5) > 0.4 ? lin('#fff4e0') : red));
      g.box(0, 0.3, 0, 2.3, 0.06, 0.7, lin('#c89a62'));
      g.box(-0.75, 0.52, 0, 0.7, 0.4, 0.5, lin('#fff4e0'), K.plain, 0.1);
      g.box(-0.75, 0.56, 0.26, 0.2, 0.16, 0.02, lin('#33506a'), K.glow, 1.4);
      g.rod([0.2, 0.3, 0], [0.2, 3.5, 0], 0.045, 0.03, timber);
      const sheet = lin('#fffaf0');
      g.grid(6, 8, (s, v) => { const y = 0.7 + v * 2.6; const l = (1 - v) * 1.6 * s; return [0.14 - l, y, 0.32 * Math.sin(s * 3.14) * (1 - v * 0.6)]; }, sheet, K.leaf, 0.12);
      g.grid(6, 8, (s, v) => { const y = 0.62 + v * 2.3; const l = (1 - v) * 1.25 * s; return [0.3 + l, y, 0.26 * Math.sin(s * 3.14) * (1 - v * 0.6)]; }, sheet, K.leaf, 0.12);
      g.box(0.38, 3.45, 0, 0.36, 0.16, 0.02, lin('#e8b83a'));
      return g.geometry();
    })();
    const wakeMat = shader('PlanetWake', vs('varying vec2 vUv;', 'vUv = uv;'), /* glsl */ `
      varying vec3 vWorld;
      varying vec2 vUv;
      void main() {
        float y = abs(vUv.y - 0.5) * 2.0;
        float arm = exp(-sq((y - 0.15 - 0.75 * vUv.x) / 0.13)) + 0.7 * exp(-sq(y / max(0.12 + 0.3 * vUv.x, 0.01)));
        float a = arm * (1.0 - vUv.x) * smoothstep(0.3, 0.6, dsNoise(vUv * vec2(16.0, 9.0) + vec2(-uTime * 1.5, 0.0)) + 0.2) * 0.8;
        vec3 up = normalize(vWorld);
        gl_FragColor = vec4(sunAt(up) * 0.6 + uSky * dayAt(up) + uNight, clamp(a, 0.0, 1.0));
      }`, {}, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
    const wakeGeo = new THREE.PlaneGeometry(5.4, 2.6, 6, 1).rotateX(-Math.PI / 2);
    { // u runs backwards from the stern
      const uv = wakeGeo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
      wakeGeo.translate(-2.6, 0.12, 0);
    }
    const movers = [];
    ponds.slice(0, 5).forEach((s, i) => {
      const g = new THREE.Group();
      const boat = new THREE.Mesh(boatGeo, thing);
      const wake = new THREE.Mesh(wakeGeo, wakeMat);
      wake.renderOrder = 1;
      g.add(boat, wake);
      const k = i === 0 ? 1.25 : rng.range(0.8, 1.1);
      g.scale.setScalar(k);
      world.add(g);
      movers.push({ g, d: s.d, r: Math.min(s.room - 1.6, 5.5), w: rng.range(0.05, 0.08) * (i % 2 ? -1 : 1), p: rng.range(0, 6.28), rock: boat });
    });
    const whale = ponds[5] ?? null;
    let whaleMesh = null;
    if (whale) {
      const g = mesher();
      const back = lin('#3f5f86');
      g.grid(20, 14, (s, v) => { const a = v * 6.2832; const r = 0.85 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.62)), 0.75) * (1 - 0.3 * s) + 0.02; return [1.9 - s * 5.2, Math.sin(a) * r * 0.86 + 0.5 * s * s, Math.cos(a) * r]; }, (s, v) => mix3(back, lin('#dfe8f0'), smoothstep(-0.2, -0.7, Math.sin(v * 6.2832))));
      for (const z of [-1, 1]) g.grid(5, 4, (s, t) => [-3.1 - s * 0.55 - t * 0.55, 0.52 + 0.5 * t, z * (t * 1.1 + 0.02)], back);
      whaleMesh = new THREE.Mesh(g.geometry(), thing);
      world.add(whaleMesh);
    }
    const balloonGeo = (() => {
      const g = mesher();
      const prof = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI;
        prof.push([Math.sin(a) * 1.25 * (a < 1.9 ? 1 : 1 - 0.35 * (a - 1.9)) + 0.005, 2.7 + Math.cos(a) * 1.45]);
      }
      g.lathe(prof.map(([r, y]) => [Math.max(r, 0.01), y]), 20, (x, y, z) => (Math.floor(((Math.atan2(z, x) + 3.1416) / 6.2832) * 10 + 0.001) % 2 ? [1, 1, 1] : lin('#fff2dc')), K.leaf, 0.55);
      g.box(0, 0.12, 0, 0.42, 0.34, 0.42, lin('#9a6a3a'));
      for (const [x, z] of [[-0.18, -0.18], [0.18, 0.18], [-0.18, 0.18], [0.18, -0.18]]) g.rod([x, 0.25, z], [x * 2, 1.35, z * 2], 0.015, 0.015, timber, K.plain, 3);
      return g.geometry();
    })();
    const balloonTints = ['#e8542e', '#f0b030', '#3f8fd0', '#d8588a'];
    const balloons = new THREE.InstancedMesh(balloonGeo, thing, 4);
    for (let i = 0; i < 4; i++) balloons.setColorAt(i, leaf.setRGB(...lin(balloonTints[i])));
    balloons.frustumCulled = false;
    scene.add(balloons);
    const flights = Array.from({ length: 4 }, (_, i) => ({ d: around(sites[i % Math.max(sites.length, 1)]?.d ?? [0, 0, 1], rng.range(-7, 7), rng.range(-7, 7)), h: rng.range(6.2, 8.4), p: rng.range(0, 6) }));

    // --- lamps: a small glow on each, once it is dark -----------------------------------------------------------------------
    {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(lamps.flatMap(([p]) => [p.x, p.y, p.z]), 3));
      g.setAttribute('aSize', new THREE.Float32BufferAttribute(lamps.map((q) => q[1]), 1));
      const glow = new THREE.Points(g, shader('PlanetLamps', /* glsl */ `
        attribute float aSize;
        uniform vec3 uSun;
        uniform float uPx;
        varying float vA;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vec3 up = normalize(w.xyz);
          vec3 to = normalize(cameraPosition - w.xyz);
          vA = (1.0 - smoothstep(-0.08, 0.22, dot(up, uSun))) * smoothstep(-0.05, 0.2, dot(up, to));
          vec4 mv = viewMatrix * (w + vec4(to * 0.8, 0.0));
          gl_Position = projectionMatrix * mv;
          gl_PointSize = vA > 0.01 ? uPx * aSize * 2.3 / max(-mv.z, 1.0) : 0.0;
        }`, /* glsl */ `
        varying float vA;
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float d = dot(p, p);
          gl_FragColor = vec4(vec3(1.0, 0.55, 0.2) * (exp(-d * 5.0) * 0.4 + exp(-d * 40.0) * 0.9) * max(1.0 - d, 0.0) * vA, 1.0);
        }`, { uPx: { value: 700 } }, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.frustumCulled = false;
      glow.renderOrder = 4;
      world.add(glow);
      addUpdater((t, cam, h) => { glow.material.uniforms.uPx.value = h; });
    }
    let beam = null;
    if (light) {
      const cone = new THREE.ConeGeometry(1.5, 13, 20, 6, true).translate(0, -6.5, 0).rotateZ(Math.PI / 2);
      const mat = shader('PlanetBeam', vs('varying float vFar;', 'vFar = position.x / 13.0;'), /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying float vFar;
        void main() {
          vec3 N = vNormal / max(length(vNormal), 1e-4);
          float face = abs(dot(N, normalize(cameraPosition - vWorld)));
          float f = clamp(1.0 - vFar, 0.0, 1.0);
          gl_FragColor = vec4(vec3(1.0, 0.78, 0.45) * face * f * f * 0.5 * (1.0 - dayAt(normalize(vWorld))), 1.0);
        }`, {}, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
      beam = new THREE.Group();
      for (const y of [0, Math.PI]) {
        const b = new THREE.Mesh(cone, mat);
        b.rotation.y = y;
        b.renderOrder = 5;
        beam.add(b);
      }
      const hold = new THREE.Group();
      hold.position.copy(light);
      hold.quaternion.copy(frameAt(light.dir));
      hold.add(beam);
      world.add(hold);
    }

    // northern lights in a ring round the pole
    if (P.aurora > 0) {
      const g = new THREE.CylinderGeometry(1, 1, 1, 160, 1, true);
      const ring = new THREE.Mesh(g, shader('PlanetAurora', /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          float a = uv.x * 6.2832;
          float wob = 0.05 * sin(a * 3.0 + uTime * 0.13) + 0.035 * sin(a * 7.0 - uTime * 0.21) + 0.015 * sin(a * 17.0 + uTime * 0.4);
          float th = 0.36 + wob;
          vec3 d = vec3(cos(a) * sin(th), cos(th), sin(a) * sin(th));
          vec4 w = modelMatrix * vec4(d * (${(R + 5).toFixed(1)} + uv.y * (7.5 + 2.0 * sin(a * 5.0 + uTime * 0.3))), 1.0);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`, /* glsl */ `
        uniform float uAurora;
        varying vec3 vWorld;
        varying vec2 vUv;
        void main() {
          float a = vUv.x * 6.2832;
          vec2 c = vec2(cos(a), sin(a));
          float rays = dsNoise(c * 34.0 + uTime * 0.25) * 0.6 + dsNoise(c * 90.0 - uTime * 0.4) * 0.4;
          float fade = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.15, 1.0, vUv.y));
          vec3 col = mix(vec3(0.15, 1.0, 0.55), vec3(0.55, 0.25, 1.0), smoothstep(0.2, 0.85, vUv.y));
          float dark = 1.0 - 0.86 * dayAt(normalize(vWorld));
          gl_FragColor = vec4(col * fade * (0.25 + rays * rays * 1.4) * uAurora * 0.55 * dark, 1.0);
        }`, { uAurora: { value: P.aurora } }, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
      ring.frustumCulled = false;
      ring.renderOrder = 6;
      world.add(ring);
    }

    // a ball whose corners are shared, so that it can be pushed about and still shade smoothly
    const round = (detail) => {
      const g = new THREE.IcosahedronGeometry(1, detail);
      g.deleteAttribute('uv');
      g.deleteAttribute('normal');
      return mergeVertices(g, 1e-4);
    };

    // --- the moon, with craters --------------------------------------------------------------------------------------------------
    const moon = (() => {
      const g = round(24);
      const p = g.attributes.position;
      const pits = Array.from({ length: 34 }, () => ({ d: anyDir(), r: 0.07 + 0.26 * Math.pow(rng.next(), 2.4) }));
      const c = new Float32Array(p.count * 3);
      const info = new Float32Array(p.count * 4);
      const base = lin(name === 'blossom' ? '#ffe9d8' : '#d8d2c8');
      for (let i = 0; i < p.count; i++) {
        const d = [p.getX(i), p.getY(i), p.getZ(i)];
        let h = 1 + 0.03 * n3(d, 2.2, 200);
        let shade = 0.9 + 0.12 * n3(d, 1.4, 210);
        for (const q of pits) {
          const a = between(d, q.d) / q.r;
          if (a < 1.5) {
            h += q.r * (a < 1 ? 0.24 * (a * a - 1) * 0.9 + 0.07 : 0.07 * Math.pow(1 - (a - 1) / 0.5, 2));
            if (a < 0.9) shade *= 0.9;
          }
        }
        p.setXYZ(i, d[0] * h, d[1] * h, d[2] * h);
        c.set(base.map((b) => b * shade), i * 3);
        info[i * 4] = K.moon;
      }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
      // smooth normals: the same point always has the same height, so slopes can be taken from neighbours
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, thing);
      mesh.scale.setScalar(7);
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    })();

    // small rocks adrift nearby, each with its own bit of meadow
    const rocks = [];
    for (let i = 0; i < 3; i++) {
      const g = mesher();
      const r = [3.1, 1.9, 1.2][i];
      const ico = round(12);
      const p = ico.attributes.position;
      const shape = (d) => {
        const h = 1 + 0.32 * n3(d, 1.5, 300 + i * 9) + 0.14 * n3(d, 3.9, 310 + i * 9);
        const y = d[1] * h;
        return [d[0] * h * r, (y > 0.42 ? 0.42 + (y - 0.42) * 0.35 : y * 1.15) * r, d[2] * h * r];
      };
      for (let k = 0; k < p.count; k++) p.setXYZ(k, ...shape([p.getX(k), p.getY(k), p.getZ(k)]));
      ico.computeVertexNormals();
      const stoneC = lin(P.rock);
      const green = lin(P.grass[1]);
      g.add(ico, (x, y) => mix3(stoneC, green, smoothstep(0.3, 0.42, y / r)), K.stone);
      if (i < 2) {
        const trees = i === 0 ? 5 : 2;
        for (let k = 0; k < trees; k++) {
          const a = k * 2.4 + 1;
          const d = [Math.cos(a) * 0.45 * (k ? 1 : 0.2), 0.85, Math.sin(a) * 0.45 * (k ? 1 : 0.2)];
          const l = Math.hypot(...d);
          const q = shape(d.map((v) => v / l));
          const s = rng.range(0.9, 1.5);
          const src = k % 2 ? pine : broad;
          const tint = lin(k % 2 ? P.pine[0] : P.round[k % 3]);
          const clone = src.clone();
          const cc = clone.attributes.color;
          const kinds = clone.attributes.aInfo;
          let v = 0;
          g.at(q[0], q[1] - 0.12, q[2], 0, a, 0, s);
          g.add(clone, () => { const t = kinds.getX(v) === K.leaf ? tint : [1, 1, 1]; const out = [cc.getX(v) * t[0], cc.getY(v) * t[1], cc.getZ(v) * t[2]]; v++; return out; }, K.leaf);
        }
      }
      g.at();
      const mesh = new THREE.Mesh(g.geometry(), thing);
      mesh.frustumCulled = false;
      scene.add(mesh);
      rocks.push(mesh);
    }

    // --- air round the planet ----------------------------------------------------------------------------------------------------------
    const halo = new THREE.Mesh(new THREE.SphereGeometry(R * 1.42, 64, 32), shader('PlanetHalo', vs(), /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec3 rd = normalize(vWorld - cameraPosition);
        float along = -dot(cameraPosition, rd);
        vec3 near = cameraPosition + rd * along;
        float b = length(near);
        vec3 up = near / max(b, 1e-3);
        float h = max(b - ${(R * 0.99).toFixed(2)}, 0.0);
        float edge = clamp((${(R * 1.42).toFixed(2)} - b) / 6.0, 0.0, 1.0);
        float s = dot(up, uSun);
        float day = smoothstep(-0.35, 0.45, s);
        float a = exp(-h * 0.36) * 0.95 + exp(-h * 0.13) * 0.17;
        vec3 c = uAir * day + uDusk * 0.85 * exp(-sq((s + 0.08) / 0.26)) * exp(-h * 0.2) + uNight * 0.35;
        gl_FragColor = vec4(c * a * edge, a * edge * 0.55);
      }`, {}, { side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
    halo.frustumCulled = false;
    halo.renderOrder = 3;
    scene.add(halo);

    // --- space -------------------------------------------------------------------------------------------------------------------------
    const space = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader('PlanetSpace', /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 2000.0, 1.0);
      }`, /* glsl */ `
      uniform vec3 uSpace[4];
      uniform float uNebula;
      uniform float uStarK;
      uniform float uPastel;
      varying vec3 vDir;
      vec3 stars(vec3 rd, float scale, float cut, float size) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < cut) return vec3(0.0);
        vec3 d = fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15);
        float b = (h - cut) / (1.0 - cut);
        float r = size * (0.6 + b);
        vec3 tint = mix(vec3(0.65, 0.78, 1.0), vec3(1.0, 0.85, 0.68), dsHash13(id + 7.7));
        return tint * exp(-dot(d, d) / (r * r)) * (0.75 + 0.25 * sin(uTime * (1.0 + h * 4.0) + h * 91.0)) * (0.5 + 7.0 * b * b);
      }
      void main() {
        vec3 rd = normalize(vDir);
        vec3 w = vec3(dsNoise3(rd * 2.0 + 3.0), dsNoise3(rd * 2.0 + 17.0), dsNoise3(rd * 2.0 + 31.0)) - 0.5;
        float a = dsFbm3(rd * 2.6 + w * 1.4);
        float b = dsFbm3(rd * 4.4 - w * 2.0 + 8.0);
        vec3 col = uSpace[0] * mix(0.8, 1.25, rd.y * 0.5 + 0.5);
        float veil = smoothstep(0.38, 0.72, a);
        col = mix(col, uSpace[1], veil * 0.62 * uNebula);
        col = mix(col, uSpace[2], smoothstep(0.45, 0.75, b) * veil * 0.75 * uNebula);
        col += uSpace[3] * pow(veil * smoothstep(0.42, 0.72, b), 2.0) * 0.34 * uNebula;
        if (uPastel > 0.5) {
          // a morning sky instead of the dark: rose and apricot banks with soft edges
          float y = rd.y + 0.25 * (a - 0.45);
          col = mix(uSpace[2], uSpace[1], smoothstep(-0.38, 0.0, y));
          col = mix(col, uSpace[0], smoothstep(0.02, 0.62, y));
          col = mix(col, uSpace[3], smoothstep(0.42, 0.66, b) * 0.65);
          col = mix(col, uSpace[1] * 1.05, smoothstep(0.5, 0.7, a) * 0.5);
          col *= 0.8;
        }
        vec3 s = stars(rd, 150.0, 0.958, 0.1) * 1.4 + stars(rd, 330.0, 0.93, 0.13) * 0.5 + stars(rd, 60.0, 0.985, 0.05) * 1.6;
        col += s * uStarK * (0.5 + 0.8 * veil);
        gl_FragColor = vec4(col, 1.0);
      }`, { uSpace: { value: P.space.map((h) => colour(h)) }, uNebula: { value: P.nebula }, uStarK: { value: P.stars }, uPastel: { value: P.pastel ?? 0 } }, { side: THREE.BackSide, depthTest: false, depthWrite: false }));
    space.frustumCulled = false;
    space.renderOrder = -999;
    scene.add(space);

    // a ringed neighbour, a long way off
    {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.SphereGeometry(46, 48, 24), shader('PlanetFar', vs(), /* glsl */ `
        uniform vec3 uBody[2];
        uniform float uPastel2;
        varying vec3 vLocal;
        varying vec3 vNormal;
        void main() {
          vec3 N = vNormal / max(length(vNormal), 1e-4);
          float y = vLocal.y / 46.0;
          float b = dsNoise(vec2(y * 9.0, 2.0)) * 0.6 + dsNoise(vec2(y * 24.0 + 0.6 * dsNoise(vLocal.xz * 0.05), 7.0)) * 0.4;
          vec3 c = mix(uBody[0], uBody[1], smoothstep(0.3, 0.7, b));
          gl_FragColor = vec4(c * (uSunCol * 0.4 * max(dot(N, uSun), 0.0) + uSky * uPastel2) + uNight * 0.08, 1.0);
        }`, { uBody: { value: (name === 'autumn' ? ['#6a4a8a', '#c88ab0'] : name === 'winter' ? ['#4a7ac0', '#b8dcf4'] : name === 'blossom' ? ['#f4b48a', '#ffe6c8'] : ['#d08a58', '#f4d4a0']).map((h) => colour(h)) }, uPastel2: { value: P.pastel ? 1.3 : 0.05 } }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(60, 104, 128, 1).rotateX(-Math.PI / 2), shader('PlanetRing', vs(), /* glsl */ `
        uniform vec3 uTint;
        varying vec3 vLocal;
        void main() {
          float r = length(vLocal.xz);
          float a = 0.25 + 0.75 * dsNoise(vec2(r * 0.55, 3.0));
          a *= smoothstep(60.0, 64.0, r) * (1.0 - smoothstep(98.0, 104.0, r)) * (1.0 - 0.85 * exp(-sq((r - 84.0) / 1.6)));
          gl_FragColor = vec4(uTint * uSunCol * 0.3, a * 0.75);
        }`, { uTint: { value: colour(name === 'winter' ? '#c4dcf0' : '#f0d0a8') } }, { transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      ring.renderOrder = 2;
      g.add(body, ring);
      g.rotation.set(0.42, 0, 0.36);
      g.position.set(-640, 268, -900);
      g.userData.far = true;
      scene.add(g);
      addUpdater((t, cam) => {
        // keep it in the corner of a wide view, and above the planet in a tall one
        const tall = clamp((1.5 - cam.aspect) / 0.95, 0, 1);
        g.position.set(lerp(-660, -190, tall), lerp(265, 640, tall), -900);
      });
    }

    // --- shadows ----------------------------------------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    const sunCam = new THREE.OrthographicCamera(-54, 54, 54, -54, 1, 240);
    sunCam.position.copy(sun).multiplyScalar(120);
    sunCam.lookAt(0, 0, 0);
    sunCam.updateMatrixWorld();
    sunCam.updateProjectionMatrix();
    u.uShadowMatrix.value.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);
    u.uShadowMap.value = depth;
    const caster = new THREE.Scene();
    const turning = new THREE.Group();
    turning.matrixAutoUpdate = false;
    const twin = (src) => {
      let c;
      if (src.isInstancedMesh) {
        c = new THREE.InstancedMesh(src.geometry, flat, 1);
        c.instanceMatrix = src.instanceMatrix;
        c.count = src.count;
      } else c = new THREE.Mesh(src.geometry, flat);
      c.frustumCulled = false;
      return c;
    };
    turning.add(twin(land), twin(built), twin(pines), twin(broads));
    const drifting = new THREE.Group();
    drifting.matrixAutoUpdate = false;
    drifting.add(twin(cloudMesh));
    caster.add(turning, drifting);
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      map.dispose();
      depth.dispose();
      flat.dispose();
    };
    scene.add(keeper);

    // --- motion ----------------------------------------------------------------------------------------------------------------------------------
    // the first village starts in the light, a little left of the middle
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.32).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3));
    const hero = sites[0]?.d ?? [0, 0, 1];
    const heroLon = Math.atan2(hero[0], hero[2]);
    const spin = new THREE.Quaternion();
    const V1 = new THREE.Vector3();
    const V2 = new THREE.Vector3();
    const M4 = new THREE.Matrix4();
    const Q1 = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const turnAt = (t) => -heroLon - 0.42 + t * 0.034;
    let frames = 0;
    const along = (s, ang, r, out) => out.set(Math.cos(ang) * r / R, 1, Math.sin(ang) * r / R).applyQuaternion(s.f ??= frameAt(s.d)).normalize();
    const B = new THREE.Matrix4();
    const X = new THREE.Vector3();
    const Z = new THREE.Vector3();

    function update(t) {
      world.quaternion.copy(tilt).multiply(spin.setFromAxisAngle(Y, turnAt(t)));
      weather.quaternion.copy(tilt).multiply(spin.setFromAxisAngle(Y, turnAt(t) + t * 0.008));
      for (const s of mills) s.rotation.z = t * 0.9;
      if (beam) beam.rotation.y = t * 0.7;
      for (const b of movers) {
        const ang = b.p + t * b.w;
        along(b, ang, b.r, V1);
        along(b, ang + 0.05 * Math.sign(b.w), b.r, V2);
        X.copy(V2).sub(V1).normalize();
        Z.crossVectors(X, V1).normalize();
        B.makeBasis(X, V1, Z);
        b.g.quaternion.setFromRotationMatrix(B);
        b.g.position.copy(V1).multiplyScalar(R);
        b.rock.rotation.set(0.1 * Math.sin(t * 1.1 + b.p) + 0.08, 0, 0.07 * Math.sin(t * 0.8 + b.p));
      }
      if (whaleMesh) {
        const ang = t * 0.07;
        along(whale, ang, 2.4, V1);
        along(whale, ang + 0.05, 2.4, V2);
        X.copy(V2).sub(V1).normalize();
        Z.crossVectors(X, V1).normalize();
        B.makeBasis(X, V1, Z);
        whaleMesh.quaternion.setFromRotationMatrix(B).multiply(Q1.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.24 * Math.cos(t * 0.5)));
        whaleMesh.position.copy(V1).multiplyScalar(R - 0.55 + 0.75 * Math.sin(t * 0.5));
      }
      flights.forEach((b, i) => {
        V1.set(...b.d).applyQuaternion(world.quaternion);
        Q1.setFromUnitVectors(Y, V1);
        balloons.setMatrixAt(i, M4.compose(V1.multiplyScalar(R + b.h + 0.4 * Math.sin(t * 0.3 + b.p)), Q1, V2.copy(one).multiplyScalar(0.95)));
      });
      balloons.instanceMatrix.needsUpdate = true;
      const a = 0.72 + t * 0.03;
      const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
      moon.position.set(Math.cos(a) * lerp(78, 60, tall), lerp(17, 44, tall) + 8 * Math.sin(a * 0.7), Math.sin(a) * 58);
      moon.rotation.set(0.2, t * 0.03, 0.1);
      rocks.forEach((r, i) => {
        const w = [[-51, -21, 34], [47, -29, 20], [-38, 34, 30]][i];
        const s = [[-17, -46, 34], [21, -39, 26], [-22, 46, 20]][i];
        r.position.set(lerp(w[0], s[0], tall) + Math.sin(t * 0.05 + i) * 1.5, lerp(w[1], s[1], tall) + Math.sin(t * 0.13 + i * 2) * 0.9, lerp(w[2], s[2], tall));
        r.rotation.set(0.16 * Math.sin(t * 0.07 + i), t * 0.04 * (i % 2 ? -1 : 1), 0.12 * Math.sin(t * 0.09 + i * 3) - 0.1);
      });
      // the planet turns slowly, so every other frame is enough for the shadows
      if (frames++ % 2 === 0) {
        turning.matrix.makeRotationFromQuaternion(world.quaternion);
        drifting.matrix.makeRotationFromQuaternion(weather.quaternion);
        turning.matrixWorldNeedsUpdate = drifting.matrixWorldNeedsUpdate = true;
        const before = renderer.getRenderTarget();
        renderer.setRenderTarget(map);
        renderer.clear();
        renderer.render(caster, sunCam);
        renderer.setRenderTarget(before);
      }
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const d = lerp(119, 204, tall) + 6 * Math.sin(t * 0.04);
        const yaw = 0.12 * Math.sin(t * 0.031);
        const lift = 0.1 + 0.07 * Math.sin(t * 0.023 + 1);
        pos.set(Math.sin(yaw) * Math.cos(lift) * d, Math.sin(lift) * d, Math.cos(yaw) * Math.cos(lift) * d);
        look.set(0, 0.5, 0);
      },
    };
  },
};
