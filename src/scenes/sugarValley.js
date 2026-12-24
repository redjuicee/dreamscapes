import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// A valley by a master pastry cook. One unit is about a centimetre: layer-cake cliffs under dripping
// glaze, piped-cream peaks, a lake of jelly that trembles, macarons for boulders and spun sugar for
// trees. One material knows all the recipes (crumb, cream, glaze, biscuit, fruit); shadows are worked
// out once, and the lake keeps a small mirror image of the shore.

const MOODS = {
  rose: {
    sun: ['#ffdcb0', 1.75], L: [-0.58, 0.6, 0.18], up: ['#f4d0e0', 0.36], down: ['#d8988c', 0.24],
    sky: ['#e87ca8', '#ffc0b8', '#fff0dc'], haze: ['#f8c8cc', 0.0024],
    ground: ['#8cb060', '#c8d890'], jelly: ['#e0203c', '#ff7c74'], cakes: [['#e8b868', '#fff4e4', '#c0203c', '#3c1c10'], ['#5c2c18', '#f8e8d8', '#b02038', '#f4b4bc'], ['#e8a0a0', '#fff8ee', '#b83058', '#fff4e8']],
    floss: ['#ff94bc', '#ffc0d4', '#ffe0c0'], fall: '#ffc0a0', macs: ['#f49cb0', '#a8c878', '#f8d88c', '#b08cd0', '#e87c6c'], cream: '#fff6e8',
    post: { exposure: 0.86, bloom: [0.14, 0.5, 1.1], vignette: 0.22, grade: { contrast: 1.08, saturation: 1.1, lift: '#060304', gain: '#fffdfa' } },
  },
  mint: {
    sun: ['#fff0d0', 1.8], L: [-0.5, 0.72, 0.24], up: ['#c8e4fc', 0.38], down: ['#c8c0a0', 0.24],
    sky: ['#4ca8e4', '#a8dcf0', '#fff4e0'], haze: ['#c0e4f0', 0.0022],
    ground: ['#90c070', '#d8e8a0'], jelly: ['#0c98a8', '#6ce8d0'], cakes: [['#f0cc70', '#fffaf0', '#f0b820', '#fff6e4'], ['#f0d8a0', '#fff8f0', '#48a880', '#8cd4b8'], ['#f0cc80', '#fffaf0', '#e86050', '#fcd85c']],
    floss: ['#94e8cc', '#e4fce8', '#ffdc8c'], fall: '#c0f4f4', macs: ['#8cd8c0', '#fce078', '#f8b0a0', '#a8d0f0', '#fffaf0'], cream: '#fffcf2',
    post: { exposure: 0.84, bloom: [0.12, 0.5, 1.15], vignette: 0.2, grade: { contrast: 1.08, saturation: 1.1, lift: '#030506', gain: '#fdffff' } },
  },
  caramel: {
    sun: ['#ffb868', 2.3], L: [-0.72, 0.4, -0.16], up: ['#c8a0c0', 0.4], down: ['#a86050', 0.24],
    sky: ['#7c5c98', '#ff9c78', '#ffe0a8'], haze: ['#f0a07c', 0.003],
    ground: ['#98843c', '#dcc874'], jelly: ['#b84c08', '#ffb83c'], cakes: [['#d89c50', '#ffecd0', '#7c3410', '#7c3408'], ['#4c2010', '#f4d8b0', '#a04818', '#2c140c'], ['#c88848', '#fff0d8', '#8c3c10', '#e8a040']],
    floss: ['#ffc484', '#ffe8d0', '#f49c94'], fall: '#ffb450', macs: ['#d89850', '#8c5030', '#f8dca8', '#c86c48', '#fff0d8'], cream: '#fff0d8',
    post: { exposure: 0.92, bloom: [0.3, 0.6, 1.0], vignette: 0.32, grade: { contrast: 1.07, saturation: 1.06, lift: '#080403', gain: '#fffaf2' } },
  },
  blueberry: {
    sun: ['#c8ccff', 1.7], L: [0.5, 0.62, -0.3], up: ['#8c90dc', 0.4], down: ['#6c5490', 0.28],
    sky: ['#343484', '#9c78c4', '#f4a8c4'], haze: ['#8c74c0', 0.0034],
    ground: ['#9c98c8', '#e8e4f8'], jelly: ['#4018a0', '#a868f0'], cakes: [['#b890b0', '#f8f0ff', '#5c1c80', '#4c2c90'], ['#6c4884', '#f8f0ff', '#401c70', '#f0e8ff'], ['#d8b0c8', '#fff8ff', '#6c2090', '#8c68d0']],
    floss: ['#b8a8f8', '#e8d8ff', '#a0d8f8'], fall: '#d0c8ff', macs: ['#8c74d8', '#d8a8e8', '#88b8e8', '#f8c8dc', '#f0ecff'], cream: '#f4f0ff',
    post: { exposure: 1.1, bloom: [0.34, 0.62, 0.95], vignette: 0.34, grade: { contrast: 1.07, saturation: 1.08, lift: '#050410', gain: '#fdfbff' } },
  },
};

const K = { ground: 0, cake: 1, glaze: 2, cream: 3, shell: 4, biscuit: 5, choc: 6, straw: 7, berry: 8, leaf: 9, sugar: 10, caramel: 11, stick: 12 };
const V3 = (p) => new THREE.Vector3(...p);

// --- the lie of the land -----------------------------------------------------------------------------------
const RIVER = [[8, -10, 9], [3, -30, 6.5], [12, -54, 5], [4, -84, 4], [8, -130, 4]];
function shore(x, z) { // distance to the edge of the jelly; under 0 is lake
  const a = Math.atan2((z - 12) / 0.62, x - 4);
  const lake = (Math.hypot(x - 4, (z - 12) / 0.62) - 31 * (1 + 0.09 * Math.sin(a * 2 + 1) + 0.06 * Math.sin(a * 3 + 0.4) + 0.03 * Math.sin(a * 5))) * 0.75;
  let river = 1e9;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const [a1, b1] = [RIVER[i], RIVER[i + 1]];
    const [dx, dz] = [b1[0] - a1[0], b1[1] - a1[1]];
    const h = clamp(((x - a1[0]) * dx + (z - a1[1]) * dz) / (dx * dx + dz * dz), 0, 1);
    river = Math.min(river, Math.hypot(x - a1[0] - dx * h, z - a1[1] - dz * h) - lerp(a1[2], b1[2], h));
  }
  const k = 8;
  const q = Math.max(k - Math.abs(lake - river), 0) / k;
  return Math.min(lake, river) - q * q * k * 0.25;
}
const CAKES = [
  { x: -52, z: -10, rx: 27, rz: 25, h: 27, p: 0.4 },
  { x: 55, z: -22, rx: 25, rz: 21, h: 19, p: 2.2 },
  { x: -33, z: -66, rx: 25, rz: 20, h: 37, p: 4.0 },
];
const rim = (c, a) => {
  const k = 1 + 0.07 * Math.sin(a * 2 + c.p) + 0.05 * Math.sin(a * 3 + c.p * 2.3) + 0.025 * Math.sin(a * 5 + c.p * 1.7);
  return [c.x + Math.cos(a) * c.rx * k, c.z + Math.sin(a) * c.rz * k];
};
const cakeAt = (x, z, pad = 0) => CAKES.find((c) => Math.hypot((x - c.x) / (c.rx * 1.08 + pad), (z - c.z) / (c.rz * 1.08 + pad)) < 1);

// --- a mesh collector ---------------------------------------------------------------------------------------
function mesher() {
  const pos = [], nor = [], col = [], inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const api = {
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
      M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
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
    add(geo, color, k = 0, u = 0, w = null) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) api.put([p.getX(i), p.getY(i), p.getZ(i)], [n.getX(i), n.getY(i), n.getZ(i)], typeof color === 'function' ? color(p.getX(i), p.getY(i), p.getZ(i)) : color, k, u, w ?? p.getY(i));
      g.dispose();
      geo.dispose();
      return api;
    },
    lathe: (profile, seg, color, k, u = 0) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k, u),
    tube: (pts, r, color, k, seg = 20, sides = 7) => api.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(V3)), seg, r, sides), color, k),
    // fn(u, v) gives a point; wrap closes it along u
    sheet(nu, nv, fn, color, k, info = null, wrap = false) {
      const P = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(V3(fn(i / nu, j / nv)));
      const at = (i, j) => P[clamp(j, 0, nv) * (nu + 1) + (wrap ? ((i % nu) + nu) % nu : clamp(i, 0, nu))];
      const N = P.map((_, q) => {
        const [i, j] = [q % (nu + 1), Math.floor(q / (nu + 1))];
        const n = at(i, j + 1).clone().sub(at(i, j - 1)).cross(at(i + 1, j).clone().sub(at(i - 1, j)));
        return n.lengthSq() > 1e-12 ? n.normalize().toArray() : [0, 1, 0];
      });
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          for (const [a, b] of [[0, 0], [1, 1], [1, 0], [0, 0], [0, 1], [1, 1]]) {
            const q = (j + b) * (nu + 1) + i + a;
            const e = info ? info((i + a) / nu, (j + b) / nv) : [(i + a) / nu, (j + b) / nv];
            api.put(P[q].toArray(), N[q], typeof color === 'function' ? color((i + a) / nu, (j + b) / nv) : color, k, e[0], e[1]);
          }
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

// cream from a star nozzle: a ribbed rope wound up to a point, 1 high and 1 across
function piped(m, coils, ribs, nu, nv, color, bend = 0.12) {
  return m.sheet(nu, nv, (u, v) => {
    const a = u * Math.PI * 2;
    const t = Math.min(v, 1);
    const turn = coils * t - u;
    const f = turn - Math.floor(turn);
    const bulge = Math.sqrt(Math.max(1 - (f * 2 - 1) ** 2, 0));
    const body = Math.pow(1 - t, 0.82) * (0.8 + 0.2 * bulge) + 0.012 * (1 - t);
    const rib = 1 + 0.085 * Math.abs(Math.cos(a * ribs * 0.5 + t * coils * 2.6)) * (1 - t * 0.5);
    const r = 0.5 * body * rib;
    const lean = bend * Math.pow(t, 4);
    return [Math.cos(a) * r + lean, t * (1 - 0.02 * Math.sin(a) * (1 - t)), Math.sin(a) * r];
  }, color, K.cream, (u, v) => [v, v], true);
}

const COMMON = /* glsl */ `
  precision highp sampler3D;
  uniform sampler3D uGrain;
  vec4 n4(vec3 p) { return textureLod(uGrain, p / 32.0, 0.0); } // four smooth noises at once
  float n3(vec3 p) { return textureLod(uGrain, p / 32.0, 0.0).r; }
  uniform float uTime;
  uniform vec3 uL;
  uniform vec3 uSun;
  uniform vec3 uUp;
  uniform vec3 uDown;
  uniform vec3 uSky[3];
  uniform vec4 uHaze;
  uniform float uMirrored;
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  // the sky, and what every shiny thing sees: a soft white window hung on the sun's side
  vec3 skyAt(vec3 rd, float blur) {
    float y = rd.y;
    vec3 c = mix(uSky[1], uSky[0], smoothstep(0.02, 0.6 + blur * 0.4, y));
    c = mix(c, uSky[2], exp(-max(y, 0.0) * 9.0) * 0.8);
    c = mix(c, uDown * 0.9, 1.0 - smoothstep(-0.3 - blur, 0.0 + blur * 0.3, y));
    return c;
  }
  vec3 envAt(vec3 rd, float blur) {
    vec3 c = skyAt(rd, blur) * 0.8;
    vec3 X = normalize(vec3(uL.z, 0.0, -uL.x));
    vec3 Y = cross(uL, X);
    float f = dot(rd, uL);
    if (f > 0.05) {
      vec2 p = vec2(dot(rd, X), dot(rd, Y)) / f;
      float s = 0.03 + blur * 0.8;
      float pane = smoothstep(-0.3 - s, -0.3 + s, p.x) * (1.0 - smoothstep(0.3 - s, 0.3 + s, p.x)) * smoothstep(-0.22 - s, -0.22 + s, p.y) * (1.0 - smoothstep(0.22 - s, 0.22 + s, p.y));
      c += uSun * pane * 1.5 / (1.0 + blur * 6.0);
    }
    return c;
  }
  vec3 hazed(vec3 c, vec3 P) {
    float d = distance(cameraPosition, P);
    float k = 1.0 - exp(-max(d - 45.0, 0.0) * uHaze.w * exp(-max(P.y, 0.0) * 0.012));
    return mix(c, uHaze.rgb, k);
  }
  float shadowAt(vec3 P, vec3 N) {
    vec4 q4 = uShadowMatrix * vec4(P + N * 0.35, 1.0);
    vec3 q = q4.xyz * 0.5 + 0.5;
    if (q.x < 0.004 || q.x > 0.996 || q.y < 0.004 || q.y > 0.996 || q.z > 0.999) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 7; i++) {
      float a = turn + float(i) * 2.4;
      lit += step(q.z - 0.0016, textureLod(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 7.0) * 0.0026, 0.0).r);
    }
    return lit / 7.0;
  }`;

const SWEET_VS = /* glsl */ `
  attribute vec3 color;
  attribute vec3 aInfo;
  #ifdef USE_INSTANCING
    attribute vec3 aTint;
  #endif
  varying vec3 vWorld;
  varying vec3 vLocal;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  void main() {
    vec4 p = vec4(position, 1.0);
    vec3 n = normal;
    vColor = color;
    vLocal = position;
    #ifdef USE_INSTANCING
      p = instanceMatrix * p;
      mat3 m = mat3(instanceMatrix);
      n = m * (n / max(vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])), 1e-5));
      vColor *= aTint;
      vLocal = position * length(m[0]) + instanceMatrix[3].xyz * 0.37;
    #endif
    vec4 w = modelMatrix * p;
    vWorld = w.xyz;
    vNormal = mat3(modelMatrix) * n;
    vInfo = aInfo;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const SWEET_FS = /* glsl */ `
  uniform vec3 uGroundA;
  uniform vec3 uGroundB;
  uniform vec3 uCake[12];
  varying vec3 vWorld;
  varying vec3 vLocal;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  // crumb: a sponge full of little holes. x how high the surface stands, y a finer grain
  vec2 crumb(vec3 p) {
    float a = n3(p * 0.95);
    float b = n3(p * 2.3 + 7.0);
    float c = n3(p * 5.6 + 3.0);
    float holes = smoothstep(0.62, 0.8, a) * 0.6 + smoothstep(0.6, 0.78, b) * 0.6;
    return vec2(1.0 - holes - 0.35 * c, c);
  }
  void main() {
    if (uMirrored > 0.5 && vWorld.y < 0.0) discard;
    float kind = floor(vInfo.x + 0.5);
    vec3 P = vWorld;
    vec3 toEye = cameraPosition - P;
    float dist = max(length(toEye), 1e-3);
    vec3 V = toEye / dist;
    vec3 N = vNormal / max(length(vNormal), 1e-4);
    if (gl_FrontFacing == (uMirrored > 0.5)) N = -N; // the mirror turns every face about
    N = normalize(N + V * max(0.02 - dot(N, V), 0.0));
    vec3 c = vColor;
    vec3 inner = vec3(0.0); // the colour light takes on inside
    float soft = 0.25; // how far it creeps round the edge
    float gloss = 0.0;
    float blur = 0.3;
    float ao = 1.0;
    float near = 1.0 - smoothstep(60.0, 150.0, dist);
    if (kind == ${K.ground}.0 || kind == ${K.cake}.0) {
      vec3 q = P;
      vec3 sp;
      bool sponge = true;
      if (kind == ${K.ground}.0) {
        float patchy = dsNoise(P.xz * 0.07) * 0.6 + dsNoise(P.xz * 0.23) * 0.4;
        sp = mix(uGroundA, uGroundB, clamp(patchy * 1.3 - 0.15, 0.0, 1.0));
        // a rim of white icing where the crumb meets the jelly
        float bank = 1.0 - smoothstep(0.9, 1.6, P.y + 0.5 * dsNoise(P.xz * 0.5));
        if (bank > 0.02) { sp = mix(sp, vec3(0.94, 0.86, 0.76), bank); }
        soft = 0.3;
        // icing sugar, drifted by a sieve
        float dust = smoothstep(0.55, 0.85, dsNoise(P.xz * 0.11 + 9.0)) * smoothstep(0.35, 0.65, dsNoise(P.xz * 3.1));
        sp = mix(sp, vec3(0.97, 0.95, 0.93), dust * 0.55);
      } else {
        int id = int(vInfo.y + 0.5) * 4;
        float h = vInfo.z; // from the top down
        float wav = 0.5 * (dsNoise(vec2(P.x * 0.16 + P.z * 0.13, h * 0.1)) - 0.5) + 0.22 * (dsNoise(vec2((P.x + P.z) * 0.9, h * 0.4)) - 0.5);
        float y = h + wav * 1.5;
        float layer = y / 7.2;
        float f = fract(layer) * 7.2;
        float edge = 0.14;
        // sponge, then cream, a thread of jam, and cream again
        float creamy = smoothstep(4.7 - edge, 4.7 + edge, f);
        float jam = smoothstep(5.5 - edge, 5.5 + edge, f) * (1.0 - smoothstep(6.2 - edge, 6.2 + edge, f));
        float bake = (1.0 - smoothstep(0.0, 0.5, f)) + smoothstep(4.2, 4.7, f) * (1.0 - creamy); // darker crust either side
        sp = uCake[id] * (1.0 - 0.32 * bake);
        sp *= 0.9 + 0.22 * dsNoise(vec2(floor(layer) * 7.0, P.x * 0.05));
        if (creamy > 0.5) {
          sponge = false;
          c = mix(uCake[id + 1], uCake[id + 2], jam);
          inner = mix(uCake[id + 1] * vec3(1.0, 0.8, 0.6), uCake[id + 2], jam);
          soft = 0.45;
          gloss = mix(0.12, 0.9, jam);
          blur = mix(0.35, 0.08, jam);
          N = normalize(N + vec3(0.0, (jam > 0.5 ? 0.0 : (5.7 - f) * 0.25), 0.0) + 0.24 * (n4(P * 1.2).gba - 0.5));
        }
        ao = 0.45 + 0.55 * smoothstep(-1.0, 9.0, P.y);
      }
      if (sponge) {
        vec2 k = crumb(q);
        if (near > 0.02) {
          float e = 0.16;
          vec3 g = vec3(crumb(q + vec3(e, 0.0, 0.0)).x, crumb(q + vec3(0.0, e, 0.0)).x, crumb(q + vec3(0.0, 0.0, e)).x) - k.x;
          N = normalize(N - g * 0.85 * near);
        }
        c = sp * mix(0.95, 0.64 + 0.5 * clamp(k.x, 0.0, 1.0) + 0.16 * k.y, near);
        inner = sp * vec3(1.0, 0.72, 0.42);
        ao *= mix(1.0, 0.6 + 0.4 * clamp(k.x + 0.2, 0.0, 1.0), near);
      }
    } else if (kind == ${K.glaze}.0) {
      N = normalize(N + 0.05 * (vec3(dsNoise(P.xz * 0.35), 0.0, dsNoise(P.xz * 0.35 + 7.0)) - vec3(0.5, 0.0, 0.5)));
      c *= 0.92 + 0.12 * dsNoise(P.xz * 0.2);
      inner = c * vec3(1.0, 0.55, 0.4);
      soft = 0.12;
      gloss = 1.0;
      blur = 0.035;
    } else if (kind == ${K.cream}.0) {
      float fine = n3(vLocal * 2.2) * 0.6 + n3(vLocal * 6.0) * 0.4;
      N = normalize(N + 0.16 * near * (n4(vLocal * 1.7).gba - 0.5));
      c *= 0.95 + 0.06 * fine;
      inner = c * vec3(1.0, 0.78, 0.58);
      soft = 0.5;
      gloss = 0.16;
      blur = 0.28;
      ao = 0.62 + 0.38 * smoothstep(0.0, 0.25, vInfo.y);
    } else if (kind == ${K.shell}.0) {
      // smooth lid; the foot is a frill of bubbles
      float foot = vInfo.y;
      float r = n3(vLocal * 3.4);
      float pock = n3(vLocal * 8.0);
      N = normalize(N + mix(0.05, 0.95, foot) * (n4(vLocal * 3.4).gba - 0.5));
      c *= mix(0.95 + 0.07 * pock, 0.62 + 0.75 * r, foot);
      c = mix(c, c * vec3(1.0, 0.82, 0.62), 0.25 * smoothstep(0.55, 0.8, n3(vLocal * 0.5)));
      inner = c * vec3(1.0, 0.7, 0.6);
      soft = 0.34;
      gloss = 0.22 * (1.0 - foot);
      blur = 0.32;
    } else if (kind == ${K.biscuit}.0) {
      float a = n3(vLocal * 1.3) * 0.5 + n3(vLocal * 4.1) * 0.5;
      float e = clamp(vInfo.y, 0.0, 1.0); // 1 towards the browned edge
      c = mix(c, c * vec3(0.72, 0.42, 0.22), clamp(e * 0.85 + (a - 0.5) * 0.7, 0.0, 1.0));
      c *= 0.8 + 0.35 * n3(vLocal * 7.0);
      N = normalize(N + 0.6 * near * (n4(vLocal * 3.1).gba - 0.5));
      // grains of sugar
      float gr = step(0.86, n3(vLocal * 9.0)) * smoothstep(0.1, 0.6, N.y);
      c = mix(c, vec3(1.0, 0.95, 0.88), gr * 0.8);
      gloss = 0.1 + gr * 0.8;
      blur = mix(0.3, 0.05, gr);
      inner = c * vec3(1.0, 0.7, 0.4);
    } else if (kind == ${K.choc}.0) {
      float curl = dsNoise(vec2(vLocal.y * 5.0, vLocal.x * 1.2 + vLocal.z * 1.2));
      c *= 0.8 + 0.4 * curl;
      N = normalize(N + 0.12 * vec3(0.0, curl - 0.5, 0.0));
      inner = c * vec3(1.0, 0.5, 0.3);
      gloss = 0.5;
      blur = 0.14;
      soft = 0.1;
    } else if (kind == ${K.straw}.0) {
      // seeds in their dimples, set in crossing spirals
      vec2 g = vec2(vInfo.y * 15.0, vInfo.z * 8.5);
      g.x += 0.5 * mod(floor(g.y), 2.0);
      vec2 o = fract(g) - 0.5;
      float seed = 1.0 - smoothstep(0.13, 0.2, length(o * vec2(1.7, 0.95)));
      float dim = 1.0 - smoothstep(0.12, 0.48, length(o * vec2(1.3, 1.0)));
      c = mix(c, vec3(0.9, 0.62, 0.42), smoothstep(0.86, 1.0, vInfo.z) * 0.7);
      c = mix(c * (1.0 - 0.25 * dim), vec3(0.92, 0.7, 0.26), seed);
      N = normalize(N + vec3(o.x, o.y, o.x) * dim * 0.9);
      inner = vec3(1.0, 0.12, 0.06);
      gloss = 0.8;
      blur = 0.08;
    } else if (kind == ${K.berry}.0) {
      inner = c * vec3(1.4, 0.7, 0.7);
      c *= 0.85 + 0.3 * n3(vLocal * 3.0);
      gloss = 0.7;
      blur = 0.09;
      soft = 0.3;
      ao = 0.6 + 0.4 * smoothstep(-0.4, 0.8, N.y);
    } else if (kind == ${K.leaf}.0) {
      float v = abs(vInfo.y - 0.5) * 2.0;
      float rib = abs(fract(vInfo.z * 7.0 - v * 1.6) - 0.5);
      c *= 0.75 + 0.5 * smoothstep(0.03, 0.2, rib) * smoothstep(0.02, 0.09, v);
      N = normalize(N + vec3(0.0, 0.0, (rib - 0.25) * 0.9));
      inner = c * vec3(1.1, 1.4, 0.5);
      soft = 0.5;
      gloss = 0.3;
      blur = 0.2;
    } else if (kind == ${K.sugar}.0) {
      inner = c;
      gloss = 0.7;
      blur = 0.1;
      soft = 0.3;
    } else if (kind == ${K.stick}.0) { // cinnamon and barley sugar
      float s = sin(vInfo.z * 9.0 + vInfo.y * 6.283);
      c = mix(c, vec3(0.97, 0.93, 0.86), smoothstep(-0.15, 0.15, s));
      inner = c * vec3(1.0, 0.7, 0.6);
      gloss = 0.8;
      blur = 0.06;
    } else {
      inner = vec3(1.0, 0.5, 0.1);
      gloss = 1.2;
      blur = 0.05;
      soft = 0.6;
    }
    float nl = dot(N, uL);
    vec3 Nf = vNormal / max(length(vNormal), 1e-4);
    float sh = shadowAt(P, dot(Nf, uL) < 0.0 ? -Nf : Nf);
    float lit = max(nl, 0.0);
    // light that went in and came out again beside the edge of the shadow
    float bleed = max((nl + soft) / (1.0 + soft), 0.0) - lit;
    vec3 sun = uSun * (lit * sh * c + max(bleed, 0.0) * inner * (0.35 + 0.65 * sh) * 0.85 + inner * (1.0 - abs(sh * 2.0 - 1.0)) * 0.07 * soft);
    vec3 amb = mix(uDown, uUp, N.y * 0.5 + 0.5) * ao;
    vec3 col = sun + amb * mix(c, c * 0.6 + inner * 0.45, 0.3);
    // and light coming right through thin things
    if (kind == ${K.caramel}.0 || kind == ${K.leaf}.0) col += uSun * inner * pow(max(dot(-V, uL), 0.0), 3.0) * 0.6;
    if (gloss > 0.0) {
      float fres = 0.045 + 0.955 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
      vec3 R = reflect(-V, N);
      float occ = kind == ${K.glaze}.0 ? 1.0 : ao;
      col += envAt(R, blur) * fres * gloss * occ * mix(0.45, 1.0, sh);
      col += uSun * pow(max(dot(R, uL), 0.0), mix(500.0, 14.0, clamp(blur * 3.0, 0.0, 1.0))) * mix(4.0, 0.16, clamp(blur * 4.0, 0.0, 1.0)) * gloss * sh;
    }
    gl_FragColor = vec4(max(hazed(col, P), 0.0), 1.0);
  }`;

export default {
  id: 'sugar-valley',
  title: 'Sugar Valley',
  subtitle: 'Sponge cliffs, cream peaks and a jelly lake that will not sit still',
  swatch: ['#e0203c', '#ffd8e0'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera }) {
    const P = MOODS[rng.pick(['rose', 'mint', 'caramel', 'blueberry'])];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k = 1]) => new THREE.Color(...lin(hex, k));
    const L = V3(P.L).normalize();
    atmo.set({ sunDir: L, sunColor: P.sun, fog: { density: 0 } });

    const swell = (x, z) => {
      const d = shore(x, z);
      const hills = 3.0 * noise.noise(x * 0.025, z * 0.025) + 1.2 * noise.noise(x * 0.07 + 9, z * 0.07);
      const far = smoothstep(30, 120, -z) * 15 + smoothstep(38, 110, Math.abs(x)) * 13 - smoothstep(30, 62, z) * 1.5;
      if (d < 0) return -4.6 * smoothstep(0, -9, d) - 0.25 + 0.0;
      return lerp(-0.25, 2.1 + 0.6 * hills + far * smoothstep(3, 30, d) + Math.max(hills, 0) * smoothstep(6, 26, d) * 1.4, Math.pow(smoothstep(0, 7.5, d), 0.62));
    };

    // a block of noise that repeats: the crumb of the cakes, the grain of everything else
    const grain = (() => {
      const S = 32;
      const raw = Float32Array.from({ length: S ** 3 * 4 }, () => rng.next());
      const g = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) g[i] = raw[i] * 255;
      const t = new THREE.Data3DTexture(g, S, S, S);
      t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    })();
    const u = {
      uGrain: { value: grain }, uTime: atmo.uniforms.uTime, uL: { value: L }, uSun: { value: colour(P.sun) }, uUp: { value: colour(P.up) }, uDown: { value: colour(P.down) },
      uSky: { value: P.sky.map((h) => colour([h])) }, uHaze: { value: new THREE.Vector4(...lin(P.haze[0]), P.haze[1]) }, uMirrored: { value: 0 },
      uShadowMap: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() },
      uGroundA: { value: colour([P.ground[0]]) }, uGroundB: { value: colour([P.ground[1]]) }, uCake: { value: P.cakes.flat().map((h) => colour([h])) },
    };
    const sweet = new THREE.ShaderMaterial({ name: 'SweetStuff', uniforms: u, vertexShader: SWEET_VS, fragmentShader: NOISE_GLSL + COMMON + SWEET_FS, side: THREE.DoubleSide });
    const world = new THREE.Group(); // what the lake reflects and what throws shadows
    const bits = new THREE.Group(); // too small for either
    scene.add(world, bits);
    const place = (geo, parent = world) => {
      const o = new THREE.Mesh(geo, sweet);
      o.frustumCulled = false;
      parent.add(o);
      return o;
    };
    const cream = lin(P.cream);
    const one = [1, 1, 1];

    let soil;
    // --- ground -----------------------------------------------------------------------------------------------
    {
      const [nx, nz] = coarse ? [84, 72] : [104, 92];
      const pos = [], nor = [], inf = [], idx = [];
      const X = (i) => { const q = (i / nx) * 2 - 1; return q * 70 + Math.sign(q) * Math.pow(Math.abs(q), 3) * 90; };
      const Z = (j) => { const q = j / nz; return 74 - q * 120 - Math.pow(q, 3) * 110; };
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
        const [x, z] = [X(i), Z(j)];
        const e = 0.5;
        const h = swell(x, z);
        const g = [swell(x + e, z) - swell(x - e, z), swell(x, z + e) - swell(x, z - e)];
        const l = Math.hypot(g[0], 2 * e, g[1]);
        pos.push(x, h, z);
        nor.push(-g[0] / l, (2 * e) / l, -g[1] / l);
        inf.push(K.ground, 0, 0);
      }
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i;
        idx.push(a, a + 1, a + nx + 2, a, a + nx + 2, a + nx + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 3));
      g.setIndex(idx);
      soil = place(g);
    }

    // --- cakes and their glaze -----------------------------------------------------------------------------------
    const m = mesher();
    CAKES.forEach((c, ci) => {
      const nu = coarse ? 80 : 104;
      const nv = 20;
      m.at().sheet(nu, nv, (a, b) => {
        const t = a * Math.PI * 2;
        const [x, z] = rim(c, t);
        const y = lerp(c.h, -4, b);
        const f = (((c.h - y) / 7.2) % 1) * 7.2;
        const k = (f > 4.7 ? 0.28 : -0.1) + 0.7 * noise.noise(t * 6 + ci * 5, y * 0.22) + 0.35 * noise.noise(t * 17, y * 0.6);
        return [x + Math.cos(t) * k, y, z + Math.sin(t) * k];
      }, one, K.cake, (a, b) => [ci, lerp(0, c.h + 4, b)], true);
      // glaze: poured on top, run over the edge and set in drips
      const drips = [];
      const round = Math.PI * (c.rx + c.rz);
      for (let s = 0; s < round; ) {
        const w = rng.range(1.0, 1.9);
        drips.push([((s + w) / round) * Math.PI * 2, (w / round) * Math.PI * 2, rng.next() < 0.3 ? rng.range(6, 11) : rng.range(2.4, 5.5)]);
        s += w * 2 + rng.range(0.1, 1.2);
      }
      const len = (t) => {
        let q = 1.3 + 0.3 * Math.sin(t * 9 + ci);
        for (const [a, w, l] of drips) {
          const d = Math.abs(Math.atan2(Math.sin(t - a), Math.cos(t - a))) / w;
          if (d < 1) q = Math.max(q, 1.3 + l * Math.pow(1 - d * d, 0.42));
        }
        return q;
      };
      const N = coarse ? 160 : 236;
      const lens = Array.from({ length: N + 1 }, (_, i) => len(((i % N) / N) * Math.PI * 2));
      const gl = lin(P.cakes[ci][3]);
      const prof = [[0, 1.15, 0], [0.5, 1.1, 0], [0.86, 0.95, 0], [0.965, 0.8, 0], [1, 0.45, 0.55], [1, 0, 0.85], [1, -0.55, 0.72], [1, -0.86, 0.95], [1, -0.97, 0.7], [1, -1, 0.05]];
      m.sheet(N, prof.length - 1, (a, b) => {
        const i = Math.round(a * N);
        const [k, y, off] = prof[Math.round(b * (prof.length - 1))];
        const t = a * Math.PI * 2;
        const [x, z] = rim(c, t);
        return [c.x + (x - c.x) * k + Math.cos(t) * off, c.h + (y > 0 ? y + (k < 1 ? 0.35 * noise.noise(x * k * 0.1, z * k * 0.1) : 0) : y * lens[i]), c.z + (z - c.z) * k + Math.sin(t) * off];
      }, gl, K.glaze, null, true);
    });
    const topAt = (x, z) => { const c = cakeAt(x, z, -4); return c ? c.h + 1.0 : swell(x, z); };

    // --- the bridge: shortbread, with sponge fingers for a deck and barley-sugar rails ------------------------------
    {
      const [x0, x1, zb] = [-8, 23, -15.5];
      const mid = (x0 + x1) / 2;
      const half = (x1 - x0) / 2;
      const ey = 2.2;
      const archY = (x) => ey + 6.6 * Math.sqrt(Math.max(1 - ((x - mid) / half) ** 2, 0));
      const dough = lin('#f0bc70');
      const block = (w, h, d, b) => {
        const s = new THREE.Shape();
        const [p, q] = [w / 2 - b, h / 2 - b];
        s.moveTo(-p, -q).lineTo(p, -q).lineTo(p, q).lineTo(-p, q);
        return new THREE.ExtrudeGeometry(s, { depth: d - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2 }).translate(0, 0, -d / 2 + b);
      };
      // the ring of the arch
      const n = 15;
      for (let i = 0; i < n; i++) {
        const a = Math.PI * (1 - (i + 0.5) / n);
        const [cx, cy] = [Math.cos(a) * (half - 2.4), Math.sin(a) * 6.6];
        const tilt = Math.atan2(Math.sin(a) / 6.6, Math.cos(a) / (half - 2.4)) - Math.PI / 2;
        m.at(mid + cx, ey - 2.0 + cy, zb, 0, 0, tilt + rng.range(-0.03, 0.03));
        m.add(block(3.05, 2.2, 8.6, 0.32), dough, K.biscuit, 0.42);
        for (const s of [-1, 1]) for (const q of [-0.7, 0, 0.7]) { // pricked with a fork
          m.add(new THREE.CylinderGeometry(0.15, 0.15, 0.06, 8).rotateX(Math.PI / 2).translate(q, 0, s * 4.3), lin('#5c2c10'), K.biscuit, 1);
        }
      }
      // walls between the arch and the deck, then the deck of sponge fingers
      const deckY = (x) => 2.4 + 7.3 * Math.pow(Math.max(Math.cos(((x - mid) / (half + 9)) * Math.PI * 0.5), 0), 1.3);
      for (const s of [-1, 1]) {
        m.at().sheet(46, 5, (a, b) => {
          const x = lerp(x0 - 6, x1 + 6, a);
          const inside = Math.abs(x - mid) < half - 2.4 ? ey - 1.0 + 6.6 * Math.sqrt(1 - ((x - mid) / (half - 2.4)) ** 2) : -1;
          return [x, lerp(Math.min(inside, deckY(x) - 0.2), deckY(x), b), zb + s * 3.6];
        }, dough, K.biscuit, () => [0.2, 0]);
      }
      const fingers = 25;
      for (let i = 0; i < fingers; i++) {
        const x = lerp(x0 - 6.5, x1 + 6.5, (i + 0.5) / fingers);
        const slope = Math.atan2(deckY(x + 0.3) - deckY(x - 0.3), 0.6);
        const g = new THREE.CapsuleGeometry(0.98, 8.2, 3, 10).rotateX(Math.PI / 2).scale(0.93, 0.62, 1);
        m.at(x, deckY(x) + 0.45, zb, 0, rng.range(-0.03, 0.03), slope);
        m.add(g, lin('#f8d490'), K.biscuit, 0.28);
      }
      const cane = lin(P.jelly[0]);
      for (const s of [-1, 1]) {
        for (let i = 0; i < 9; i++) {
          const x = lerp(x0 - 5, x1 + 5, i / 8);
          m.at(x, deckY(x) + 0.6, zb + s * 4.0);
          const g = new THREE.CylinderGeometry(0.34, 0.34, 4.2, 8, 1).translate(0, 2.1, 0).toNonIndexed();
          const [A, B, U] = [g.attributes.position, g.attributes.normal, g.attributes.uv];
          for (let q = 0; q < A.count; q++) m.put([A.getX(q), A.getY(q), A.getZ(q)], [B.getX(q), B.getY(q), B.getZ(q)], cane, K.stick, U.getX(q), A.getY(q) * 0.42);
          m.add(new THREE.SphereGeometry(0.66, 10, 8).translate(0, 4.5, 0), lin(P.macs[2]), K.sugar);
        }
        const rail = [];
        for (let i = 0; i <= 32; i++) {
          const x = lerp(x0 - 5, x1 + 5, i / 32);
          const f = (i / 4) % 1;
          rail.push([x, deckY(x) + 4.0 - 1.15 * Math.sin(Math.PI * f), zb + s * 4.0]);
        }
        m.at().tube(rail, 0.2, lin('#d87818'), K.caramel, 128, 6);
      }
      m.at();
    }

    // --- macarons -----------------------------------------------------------------------------------------------------
    const macaron = (() => {
      const g = mesher();
      const lid = [];
      for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI * 0.5; lid.push([Math.sin(a) * 1.0, 0.3 + Math.cos(a) * 0.36]); }
      for (const s of [1, -1]) {
        g.at(0, 0, 0, s > 0 ? 0 : Math.PI, 0, 0);
        g.lathe(lid, coarse ? 26 : 40, one, K.shell, 0);
        g.sheet(coarse ? 36 : 54, 2, (a, b) => {
          const t = a * Math.PI * 2;
          const r = 1.0 + 0.045 * Math.sin(b * Math.PI) + (0.035 * Math.sin(t * 27) + 0.03 * Math.sin(t * 43 + 1)) * Math.sin(b * Math.PI);
          return [Math.cos(t) * r, lerp(0.31, 0.16, b), Math.sin(t) * r];
        }, one, K.shell, () => [1, 0], true);
      }
      g.at().lathe([[0.9, 0.17], [0.985, 0.07], [0.985, -0.07], [0.9, -0.17]], 28, one, K.cream, 1);
      return g.geometry();
    })();
    const instanced = (geo, list, parent = world) => { // list of [matrix, tint]
      const o = new THREE.InstancedMesh(geo, sweet, list.length);
      const tint = new Float32Array(list.length * 3);
      list.forEach(([M, c], i) => { o.setMatrixAt(i, M); tint.set(c, i * 3); });
      geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
      o.frustumCulled = false;
      parent.add(o);
      return o;
    };
    const Mx = (x, y, z, rx, ry, rz, s, sy = s) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(s, sy, s));
    const macC = P.macs.map((h) => lin(h));
    {
      const list = [];
      const mac = (x, z, s, c, y = null, tilt = null) => list.push([Mx(x, (y ?? swell(x, z)) + 0.6 * s, z, tilt ?? rng.range(-0.12, 0.12), rng.range(0, 6), tilt ? tilt * 0.4 : rng.range(-0.12, 0.12), s), macC[c % 5]]);
      // the pile in front
      mac(37, 33, 5.6, 0);
      mac(37.8, 32.4, 5.2, 1, swell(37, 33) + 6.9);
      mac(37.2, 33, 4.9, 2, swell(37, 33) + 13.3);
      mac(46, 27, 5.6, 4);
      list.push([Mx(30.5, swell(30.5, 37) + 3.4, 37, 1.25, -1.0, 0, 3.7), macC[3]]);
      // stepping stones and boulders about the shore
      for (const [x, z, s, c] of [[-33, 14, 4.2, 4], [-37.5, 19, 3.0, 2], [-30, 23, 2.4, 1], [36, 4, 3.6, 3], [41, 8, 2.6, 0], [-14, -14, 2.4, 3], [29, -9, 2.6, 1], [-20, 39, 2.6, 3], [30, -34, 3.6, 0], [22, -48, 3.2, 2], [-12, -36, 3.4, 4], [-8, -42, 2.4, 1]]) mac(x, z, s, c);
      mac(-33.4, 14.2, 3.4, 0, swell(-33, 14) + 5.0);
      for (const [x, z, s, c] of [[62, -26, 4.4, 2], [48, -18, 3.4, 0], [-26, -62, 4.6, 1]]) mac(x, z, s, c, topAt(x, z) - 0.2);
      instanced(macaron, list);
    }

    // --- cream: the mountains, and rosettes on the cakes ------------------------------------------------------------------
    {
      const big = piped(mesher(), 5.2, 12, coarse ? 48 : 60, coarse ? 28 : 36, one).geometry();
      const list = [];
      for (const [x, z, w, h, r] of [[34, -128, 74, 72, 0.4], [-18, -146, 84, 84, 2.2], [84, -118, 62, 56, 1.2], [-78, -122, 70, 62, 3.4], [128, -140, 72, 66, 0.1], [-128, -120, 66, 52, 5], [10, -112, 40, 34, 4]]) {
        list.push([new THREE.Matrix4().compose(new THREE.Vector3(x, 4, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r, 0)), new THREE.Vector3(w, h, w)), cream]);
      }
      instanced(big, list);
      const small = piped(mesher(), 3.3, 6, coarse ? 18 : 24, coarse ? 10 : 13, one, 0.08).geometry();
      const dots = [];
      for (const c of CAKES) {
        const n = Math.round((c.rx + c.rz) * 0.36);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + 0.2;
          const [x, z] = rim(c, a);
          const [px, pz] = [c.x + (x - c.x) * 0.83, c.z + (z - c.z) * 0.83];
          if (pz < c.z - c.rz * 0.35) continue; // nobody sees the back
          dots.push([Mx(px, c.h + 0.7, pz, 0, rng.range(0, 6), 0, 5.4, 4.6 * rng.range(0.9, 1.1)), cream]);
        }
      }
      for (const [x, z, s] of [[-24, 33, 5], [-29, 30, 6.4], [46, 16, 5.6], [-26, -24, 7], [36, -52, 8], [44, -58, 10], [20, -70, 9], [-6, -62, 8], [68, 6, 8]]) dots.push([Mx(x, swell(x, z) - 0.4, z, 0, rng.range(0, 6), 0, s, s * 1.0), cream]);
      instanced(small, dots);
    }

    // --- fruit, mint and chocolate ----------------------------------------------------------------------------------------------
    {
      const strawberry = (x, y, z, s, rx, ry, rz) => {
        m.at(x, y, z, rx, ry, rz, s);
        m.sheet(28, 15, (a, b) => {
          const t = a * Math.PI * 2;
          const r = 0.8 * Math.pow(Math.sin(Math.PI * Math.pow(b, 0.62)), 0.72) * (1 + 0.03 * Math.sin(t * 3 + 1));
          return [Math.cos(t) * r, (b - 0.5) * 2.0, Math.sin(t) * r];
        }, lin('#d01018'), K.straw, (a, b) => [a, b], true);
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * 6.283 + rng.range(-0.15, 0.15);
          m.sheet(4, 6, (p, q) => {
            const w = 0.17 * Math.sin(Math.PI * Math.min(q * 0.86 + 0.12, 1)) * (p * 2 - 1);
            const r = 0.06 + q * 0.62;
            const y1 = 1.0 + 0.12 * Math.sin(q * 3.1) - 0.32 * q * q + (i % 2) * 0.05;
            return [Math.cos(a) * r - Math.sin(a) * w, y1, Math.sin(a) * r + Math.cos(a) * w];
          }, lin('#4c9828'), K.leaf);
        }
        m.tube([[0, 0.98, 0], [0.04, 1.2, 0.02], [0.16, 1.36, 0.05]], 0.05, lin('#6ca83c'), K.leaf, 6, 6);
      };
      strawberry(-31, swell(-31, 40) + 4.1, 40, 5.4, 1.05, 0.75, 0.3);
      strawberry(-41, swell(-41, 34) + 4.4, 34, 5.0, 0.1, 0.4, 0.42);
      strawberry(CAKES[0].x + 12, CAKES[0].h + 5.0, CAKES[0].z + 7, 4.6, 0.05, 0.4, -0.12);
      strawberry(CAKES[1].x - 4, CAKES[1].h + 5.2, CAKES[1].z + 2, 4.8, 0.0, 1.4, 0.1);
      strawberry(CAKES[1].x + 6, CAKES[1].h + 3.8, CAKES[1].z + 9, 4.0, 1.25, 0.6, 0.2);
      const drop = new THREE.SphereGeometry(1, 7, 5);
      const raspberry = (x, y, z, s, rx, rz, hex) => {
        const c = lin(hex);
        for (let row = 0; row < 7; row++) {
          const q = row / 6;
          const r = 0.8 * Math.pow(Math.sin(Math.PI * (0.16 + q * 0.72)), 0.8);
          const n = Math.max(3, Math.round(r * 15));
          for (let i = 0; i < n; i++) {
            const a = ((i + (row % 2) * 0.5) / n) * 6.283;
            const local = new THREE.Vector3(Math.cos(a) * r, 0.95 - q * 1.75, Math.sin(a) * r).applyEuler(new THREE.Euler(rx, 0, rz)).multiplyScalar(s);
            m.at(x + local.x, y + local.y, z + local.z, 0, 0, 0, s * 0.215 * (1 + 0.12 * Math.sin(i * 7 + row)));
            m.add(drop.clone(), c, K.berry);
          }
        }
      };
      raspberry(-23, swell(-23, 43) + 2.2, 43, 2.7, 0.9, 0.7, '#c01440');
      raspberry(-37, swell(-37, 44) + 2.1, 44, 2.5, -0.5, 1.2, '#b01038');
      raspberry(CAKES[0].x + 4, CAKES[0].h + 3.2, CAKES[0].z + 13, 2.8, 0.3, 0.2, '#c01440');
      const blue = (x, z, s, y = null) => {
        m.at(x, (y ?? swell(x, z)) + s * 0.9, z, rng.range(-0.5, 0.6), rng.range(0, 6), rng.range(-0.5, 0.5), s);
        m.lathe([[0, -0.95], [0.32, -0.9], [0.6, -0.76], [0.84, -0.48], [0.96, -0.2], [1, 0.05], [0.95, 0.34], [0.8, 0.6], [0.58, 0.79], [0.36, 0.9], [0.44, 1.06], [0.3, 0.9], [0, 0.82]], 32, lin('#2c3c88'), K.berry);
      };
      for (const [x, z, s] of [[-17.5, 41, 1.7], [-15, 43.5, 1.5], [44, 36, 2.0], [47.5, 34, 1.7], [21, 44, 1.6]]) blue(x, z, s);
      for (const [dx, dz, s] of [[15, 14, 1.9], [18.4, 11.4, 1.7], [-2, 17, 1.8]]) blue(CAKES[0].x + dx, CAKES[0].z + dz, s, CAKES[0].h + 0.8);
      const mint = (x, y, z, s, ry) => {
        for (const [a, l, up] of [[0, 1, 0.35], [2.2, 0.9, 0.3], [4.1, 1.05, 0.32], [1.1, 0.6, 0.9], [3.2, 0.6, 1.0]]) {
          m.at(x, y, z, 0, ry + a, up, s * l);
          m.sheet(8, 12, (p, q) => {
            const w = 0.42 * Math.pow(Math.sin(Math.PI * Math.pow(q, 0.8) * 0.97 + 0.03), 0.8) * (1 + 0.08 * Math.sin(q * 46)) * (p * 2 - 1);
            return [q * 1.9, 0.28 * Math.sin(q * 2.8) + 0.5 * w * w - 0.05 * Math.cos(q * 40) * Math.abs(p * 2 - 1), w];
          }, lin('#3c9c4c'), K.leaf);
        }
      };
      mint(-35.5, swell(-36, 37) + 0.8, 38, 4.4, 0.5);
      mint(CAKES[0].x + 9, CAKES[0].h + 1.4, CAKES[0].z + 11, 3.6, 2.2);
      mint(CAKES[1].x - 1, CAKES[1].h + 1.4, CAKES[1].z + 8, 3.4, 0.9);
      // chocolate: rolled cigars and broken shards, stuck in like standing stones
      const dark = lin('#48200f');
      for (const [x, z, h, a] of [[50, 6, 15, 0.12], [53.5, 4, 11, -0.16], [-17, -30, 13, 0.1], [-20.5, -28, 9, -0.2], [26, -40, 12, 0.14]]) {
        m.at(x, swell(x, z) - 1, z, 0.08, 0.4, a);
        m.lathe([[0.55, h], [1.0, h], [1.05, h - 0.1], [1.05, 0]], 20, dark, K.choc);
        m.lathe([[0.55, h], [0.5, h - 2.5]], 14, lin('#241008'), K.choc);
      }
      for (const [x, y, z, s, ry, rz] of [[CAKES[1].x + 11, CAKES[1].h, CAKES[1].z - 2, 9, 0.4, 0.2], [CAKES[1].x + 14, CAKES[1].h, CAKES[1].z + 1, 7, 0.8, -0.1], [CAKES[2].x + 6, CAKES[2].h, CAKES[2].z + 8, 9, 0.1, 0.14]]) {
        const sh = new THREE.Shape();
        sh.moveTo(-0.5, -0.1).lineTo(0.42, -0.1).lineTo(0.5, 0.5).lineTo(0.16, 1.05).lineTo(-0.34, 0.82);
        m.at(x, y, z, 0, ry, rz, s).add(new THREE.ExtrudeGeometry(sh, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 1 }), dark, K.choc);
      }
      m.at();
    }

    // --- spun-sugar trees ---------------------------------------------------------------------------------------------------------
    const trees = [];
    let flossMesh;
    {
      const spots = [[-23, -2, 1.0], [-27, 4, 0.72], [45, 13, 0.8], [38, -7, 1.15], [30, -20, 1.0], [-15, -24, 0.95], [-24, -36, 1.1], [34, -44, 1.15], [22, -62, 1.2], [44, -48, 1.3], [-10, -54, 1.1], [58, -50, 1.4], [-66, 22, 1.1], [70, 10, 1.2], [76, -8, 1.4], [-4, -76, 1.3], [32, -80, 1.4]];
      for (const [x, z, s] of spots) if (!cakeAt(x, z, 2) && shore(x, z) > 3.5) trees.push([x, swell(x, z) - 0.3, z, s * rng.range(0.92, 1.1), rng.range(0, 6.28), Math.floor(rng.range(0, 3))]);
      for (const [x, z, s] of [[-60, -8, 0.9], [-66, -2, 0.7], [-50, -20, 1.0], [-40, -70, 1.1], [-30, -74, 0.9], [64, -16, 0.8]]) trees.push([x, topAt(x, z) - 0.2, z, s, rng.range(0, 6.28), Math.floor(rng.range(0, 3))]);
      for (const [x, y, z, s, a] of trees) {
        // the stem: a bent stick of chocolate, with a twist of caramel drawn round it
        const lean = [Math.cos(a) * 0.8 * s, Math.sin(a) * 0.5 * s];
        m.at().tube([[x, y - 0.5, z], [x + lean[0] * 0.2, y + 3.4 * s, z + lean[1] * 0.2], [x + lean[0], y + 7.6 * s, z + lean[1]], [x + lean[0] * 1.3, y + 11 * s, z + lean[1] * 1.3]], 0.52 * s, lin('#5c2c16'), K.choc, 10, 8);
      }
    }
    place(m.geometry());

    // the floss, in shells of fine threads
    {
      const base = new THREE.IcosahedronGeometry(1, 3);
      const p = base.attributes.position;
      const v = new THREE.Vector3();
      const lobes = [[0, 0.15, 0, 0.82], [0.55, -0.12, 0.2, 0.56], [-0.52, -0.05, 0.12, 0.58], [0.05, -0.2, 0.52, 0.52], [0.1, 0.62, 0.05, 0.5], [-0.1, -0.1, -0.5, 0.55]];
      const nor = new Float32Array(p.count * 3);
      const hit = (d) => { // how far out the lobes reach this way
        let r = 0;
        for (const [x, y, z, q] of lobes) {
          const b = d.x * x + d.y * y + d.z * z;
          const e = b * b - (x * x + y * y + z * z) + q * q;
          if (e > 0) r = Math.max(r, b + Math.sqrt(e));
        }
        return r;
      };
      const d1 = new THREE.Vector3(), d2 = new THREE.Vector3(), T = new THREE.Vector3(), B = new THREE.Vector3(), Q = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).normalize();
        T.set(0, 1, 0).cross(v);
        if (T.lengthSq() < 1e-3) T.set(1, 0, 0);
        T.normalize();
        B.crossVectors(v, T);
        const at = (o, a, b) => { o.copy(v).addScaledVector(T, a).addScaledVector(B, b).normalize(); return o.multiplyScalar(hit(o)); };
        at(Q, 0, 0);
        const e = 0.12;
        at(d1, e, 0).sub(at(d2, -e, 0));
        const n1 = d1.clone();
        at(d1, 0, e).sub(at(d2, 0, -e));
        const n = n1.cross(d1).normalize();
        if (n.dot(v) < 0) n.negate();
        p.setXYZ(i, Q.x, Q.y, Q.z);
        n.toArray(nor, i * 3);
      }
      const shells = coarse ? 5 : 6;
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', p);
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      const n = trees.length * shells;
      const at = new Float32Array(n * 4), more = new Float32Array(n * 4), tint = new Float32Array(n * 3);
      const fl = P.floss.map((h) => lin(h));
      trees.forEach(([x, y, z, s, a, c], i) => {
        for (let k = 0; k < shells; k++) {
          const q = k * trees.length + i;
          at.set([x + Math.cos(a) * 1.0 * s, y + 12.6 * s, z + Math.sin(a) * 0.6 * s, 5.4 * s], q * 4);
          more.set([k / (shells - 1), a, i * 1.7, 0], q * 4);
          tint.set(fl[c], q * 3);
        }
      });
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 4));
      g.setAttribute('aMore', new THREE.InstancedBufferAttribute(more, 4));
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
      g.instanceCount = n;
      const floss = new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'SweetFloss', uniforms: u,
        vertexShader: /* glsl */ `
          attribute vec4 aAt;
          attribute vec4 aMore;
          attribute vec3 aTint;
          uniform float uTime;
          varying vec3 vWorld;
          varying vec3 vNormal;
          varying vec3 vRest;
          varying vec3 vTint;
          varying float vShell;
          void main() {
            float c = cos(aMore.y), s = sin(aMore.y);
            mat3 m = mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
            vec3 p = position * (0.84 + 0.26 * aMore.x);
            p.y *= 0.92;
            vec3 w = m * p * aAt.w + aAt.xyz;
            float sway = 0.035 * aAt.w * (position.y + 1.4);
            w.x += sway * sin(uTime * 0.9 + aMore.z) + 0.02 * aAt.w * aMore.x * sin(uTime * 2.1 + position.y * 5.0 + aMore.z);
            w.z += sway * 0.7 * cos(uTime * 0.7 + aMore.z * 1.3);
            vRest = position * 3.0 + aMore.z;
            vShell = aMore.x;
            vTint = aTint;
            vNormal = m * normal;
            vWorld = w;
            gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
          }`,
        fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
          varying vec3 vWorld;
          varying vec3 vNormal;
          varying vec3 vRest;
          varying vec3 vTint;
          varying float vShell;
          void main() {
            if (uMirrored > 0.5 && vWorld.y < 0.0) discard;
            // threads wound every way round: stretched noise along three slants
            vec3 q = vRest;
            float w = n3(q * 0.8) * 2.2;
            float a = dsNoise(vec2(q.x * 1.1 + q.z * 0.8 + w, q.y * 8.0 + w * 3.0));
            float b = dsNoise(vec2(q.y * 1.4 + q.x * 0.6 - w, (q.z - q.x) * 6.5 + w * 2.0));
            float th = max(a, b);
            float tuft = n3(q * 1.5 + 4.0);
            if (vShell > 0.01 && th * 0.72 + tuft * 0.5 < 0.4 + 0.42 * vShell) discard;
            vec3 N = vNormal / max(length(vNormal), 1e-4);
            vec3 V = normalize(cameraPosition - vWorld);
            float nl = dot(N, uL);
            float sh = mix(shadowAt(vWorld + N * 1.2, N), 1.0, 0.25);
            float deep = 0.6 + 0.4 * vShell;
            vec3 c = vTint * (0.72 + 0.5 * th) * deep;
            vec3 col = c * (uSun * (max(nl * 0.62 + 0.38, 0.0) * sh * 0.92) + mix(uDown, uUp, N.y * 0.5 + 0.5) * 1.05);
            float rim = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.0);
            col += vTint * uSun * rim * (0.16 + 0.5 * pow(max(dot(-V, uL), 0.0), 2.0)) * sh;
            // here and there a thread flashes
            col += uSun * smoothstep(0.86, 0.95, th) * pow(max(dot(reflect(-V, normalize(N + vec3(a, b, th) - 0.5)), uL), 0.0), 8.0) * 0.8 * sh;
            gl_FragColor = vec4(max(hazed(col, vWorld), 0.0), 1.0);
          }`,
      }));
      floss.frustumCulled = false;
      world.add(floss);
      floss.userData.few = [n, trees.length * 2];
      flossMesh = floss;
    }

    // --- sprinkles, pearls and sugar flowers --------------------------------------------------------------------------------------------
    {
      const hues = [...P.macs, '#ffffff', P.jelly[1]].map((h) => lin(h));
      const rod = mesher().add(new THREE.CapsuleGeometry(0.16, 0.72, 1, 5), one, K.sugar).geometry();
      const pearl = mesher().add(new THREE.SphereGeometry(0.3, 6, 5), one, K.sugar).geometry();
      const flower = mesher();
      for (let i = 0; i < 5; i++) {
        flower.at(0, 0, 0, 0, (i / 5) * 6.283, 0);
        flower.add(new THREE.CircleGeometry(0.36, 7).rotateX(-Math.PI / 2).rotateZ(0.22).translate(0.43, 0.12, 0), one, K.sugar);
      }
      flower.at(0, 0.17, 0).add(new THREE.SphereGeometry(0.17, 5, 4), [1.3, 1.0, 0.35], K.sugar);
      const lists = [[], [], []];
      // drifts of them, thickest near us
      const drift = Array.from({ length: 26 }, () => [rng.range(-62, 62), 58 - Math.pow(rng.next(), 1.4) * 110, rng.range(3, 9)]);
      const want = coarse ? 600 : 1200;
      for (let i = 0; i < want * 4 && lists[0].length + lists[1].length + lists[2].length < want; i++) {
        let [x, z] = [rng.range(-60, 60), rng.range(-40, 60)];
        if (rng.next() < 0.78) { const d = rng.pick(drift); const r = d[2] * Math.sqrt(rng.next()); const a = rng.range(0, 6.283); x = d[0] + Math.cos(a) * r; z = d[1] + Math.sin(a) * r; }
        if (z > 56 || shore(x, z) < 2.2 || cakeAt(x, z, 1.5)) continue;
        const y = swell(x, z);
        const k = rng.next();
        const c = rng.pick(hues);
        const s = rng.range(0.85, 1.3);
        if (k < 0.42) lists[0].push([Mx(x, y + 0.16, z, Math.PI / 2 + rng.range(-0.25, 0.25), rng.range(0, 6.28), 0, s * 1.15), c]);
        else if (k < 0.66) lists[1].push([Mx(x, y + 0.22, z, 0, 0, 0, s), c]);
        else lists[2].push([Mx(x, y + 0.1, z, rng.range(-0.3, 0.3), rng.range(0, 6), rng.range(-0.3, 0.3), s * 1.35), rng.next() < 0.5 ? c : [1, 0.97, 0.94]]);
      }
      instanced(rod, lists[0], bits);
      instanced(pearl, lists[1], bits);
      instanced(flower.geometry(), lists[2], bits);
    }

    // --- the jelly -------------------------------------------------------------------------------------------------------------------------
    const mirror = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: coarse ? 0 : 2 });
    const uMirror = { value: mirror.texture };
    const uMirrorMatrix = { value: new THREE.Matrix4() };
    const MAP = { x0: -60, x1: 70, z0: -140, z1: 60, w: 128, h: 192 };
    const bed = new Uint16Array(MAP.w * MAP.h);
    for (let j = 0; j < MAP.h; j++) for (let i = 0; i < MAP.w; i++) bed[j * MAP.w + i] = THREE.DataUtils.toHalfFloat(-Math.min(shore(lerp(MAP.x0, MAP.x1, (i + 0.5) / MAP.w), lerp(MAP.z0, MAP.z1, (j + 0.5) / MAP.h)), 20));
    const bedMap = new THREE.DataTexture(bed, MAP.w, MAP.h, THREE.RedFormat, THREE.HalfFloatType);
    bedMap.minFilter = bedMap.magFilter = THREE.LinearFilter;
    bedMap.needsUpdate = true;
    // where the sugar falls in, the jelly never quite settles
    const fallA = 0.27;
    const lip = rim(CAKES[0], fallA);
    const foot = [lip[0] + 6.5, lip[1] + 2.4];
    const jelly = new THREE.Mesh(new THREE.PlaneGeometry(130, 200, coarse ? 44 : 64, coarse ? 62 : 90).rotateX(-Math.PI / 2).translate(5, 0, -40), new THREE.ShaderMaterial({
      name: 'SweetJelly',
      uniforms: { ...u, uMirror, uMirrorMatrix, uBed: { value: bedMap }, uJellyA: { value: colour([P.jelly[0]]) }, uJellyB: { value: colour([P.jelly[1]]) }, uFoot: { value: new THREE.Vector2(...foot) } },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uFoot;
        uniform mat4 uMirrorMatrix;
        varying vec3 vWorld;
        varying vec4 vMirror;
        varying vec3 vSlope;
        // a set thing trembles in standing waves, all at once
        float wob(vec2 p) {
          float t = uTime;
          float a = sin(p.x * 0.19 + 0.6) * sin(p.y * 0.23 + 0.3) * sin(t * 2.3) * 0.26;
          a += sin(p.x * 0.33 - p.y * 0.21) * sin(t * 3.4 + 1.0) * 0.13;
          a += sin(p.x * 0.52 + 1.0) * sin(p.y * 0.47) * sin(t * 5.1 + 2.0) * 0.06;
          float r = length(p - uFoot);
          a += sin(r * 0.9 - t * 4.2) * 0.34 * exp(-r * 0.11);
          return a * (0.72 + 0.28 * sin(t * 0.37));
        }
        void main() {
          vec3 w = position;
          vec2 p = w.xz;
          float h = wob(p);
          w.y += h;
          vSlope = vec3(wob(p + vec2(0.3, 0.0)) - h, wob(p + vec2(0.0, 0.3)) - h, h) / vec3(0.3, 0.3, 1.0);
          vWorld = w;
          vMirror = uMirrorMatrix * vec4(p.x, 0.0, p.y, 1.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
        uniform sampler2D uMirror;
        uniform sampler2D uBed;
        uniform vec3 uJellyA;
        uniform vec3 uJellyB;
        varying vec3 vWorld;
        varying vec4 vMirror;
        varying vec3 vSlope;
        float inshore(vec2 p) { return textureLod(uBed, vec2((p.x - ${MAP.x0.toFixed(1)}) / ${(MAP.x1 - MAP.x0).toFixed(1)}, (p.y - ${MAP.z0.toFixed(1)}) / ${(MAP.z1 - MAP.z0).toFixed(1)}), 0.0).r; }
        // things set in it: bubbles at three depths
        vec2 bubbles(vec2 p, vec3 rd, float depth, float size) {
          vec2 q = (p + rd.xz / max(-rd.y, 0.12) * depth) / size;
          vec2 id = floor(q);
          float h = dsHash12(id + depth * 13.0);
          vec2 o = q - id - 0.5 - 0.28 * vec2(sin(h * 40.0), cos(h * 90.0));
          float r = 0.07 + 0.13 * fract(h * 17.0);
          float d = length(o) / r;
          float on = step(h, 0.42) * (1.0 - smoothstep(0.85, 1.0, d));
          float glint = 1.0 - smoothstep(0.1, 0.35, length(o / r - vec2(uL.x, uL.z) * 0.5));
          return vec2(on * smoothstep(0.45, 1.0, d), on * glint);
        }
        void main() {
          vec3 V = normalize(cameraPosition - vWorld);
          vec3 N = normalize(vec3(-vSlope.x, 1.0, -vSlope.y));
          float in0 = inshore(vWorld.xz);
          // it climbs a little where it touches the bank
          float e = 0.5;
          vec2 gr = vec2(inshore(vWorld.xz + vec2(e, 0.0)) - in0, inshore(vWorld.xz + vec2(0.0, e)) - in0) / e;
          float lip = 1.0 - smoothstep(0.0, 1.5, in0);
          N = normalize(N + vec3(gr.x, 0.0, gr.y) * lip * 0.3);
          N = normalize(N + V * max(0.12 - dot(N, V), 0.0));
          vec3 I = refract(-V, N, 0.74);
          float deep = 4.6 * smoothstep(0.0, 9.0, in0) + 0.25;
          float path = deep / max(-I.y, 0.3);
          vec2 at = vWorld.xz + I.xz / max(-I.y, 0.3) * deep;
          float sh = shadowAt(vWorld, vec3(0.0, 1.0, 0.0));
          float shBed = shadowAt(vec3(at.x, 0.0, at.y), vec3(0.0, 1.0, 0.0));
          vec3 absorb = -log(clamp(uJellyA, 0.02, 0.97));
          vec3 through = exp(-absorb * path * 0.3);
          // light wobbling over the bottom
          vec2 cq = at * 0.33 + vSlope.xy * 1.2;
          float net = abs(dsNoise(cq + uTime * 0.11) - dsNoise(cq * 1.1 + 5.0 - uTime * 0.09));
          float ca = pow(max(1.0 - net * 3.0, 0.0), 4.0);
          vec3 floor1 = vec3(1.0, 0.92, 0.84) * (uSun * uL.y * shBed * (0.55 + 1.1 * ca) + uUp * 0.6);
          vec3 body = uJellyB * (uSun * (0.13 + 0.14 * sh) + uUp * 0.3) * (1.0 - exp(-path * 0.16));
          vec3 col = floor1 * through * exp(-path * 0.05) + body * mix(vec3(1.0), uJellyA, 0.55);
          for (int i = 0; i < 3; i++) {
            vec2 b = bubbles(vWorld.xz, I, 0.5 + 1.1 * float(i), 1.9 + 0.7 * float(i));
            col += (uJellyB * 0.4 * b.x + uSun * 0.55 * b.y) * exp(-float(i) * 0.6) * smoothstep(1.0, 4.0, in0) * (0.35 + 0.65 * sh);
          }
          // the sun gathers in the thin edge, away from where it comes
          col += uJellyB * uSun * lip * 0.4 * (0.5 + 0.5 * dot(normalize(vec2(gr) + vec2(1e-4)), normalize(uL.xz + vec2(1e-4)))) * sh;
          vec3 R = reflect(-V, N);
          float fres = 0.05 + 0.95 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
          vec2 m = vMirror.xy / max(vMirror.w, 1e-3) * 0.5 + 0.5;
          m += vec2(N.x, N.z * 0.8) * 0.11;
          vec3 seen = textureLod(uMirror, clamp(m, 0.002, 0.998), 0.0).rgb;
          col = mix(col, seen, clamp(fres * 1.15, 0.0, 0.9));
          col += uSun * (pow(max(dot(R, uL), 0.0), 700.0) * 9.0 + pow(max(dot(R, uL), 0.0), 60.0) * 0.12) * sh;
          gl_FragColor = vec4(max(hazed(col, vWorld), 0.0), 1.0);
        }`,
    }));
    jelly.frustumCulled = false;
    scene.add(jelly);

    // --- the fall: sugar glass, poured and pulled ----------------------------------------------------------------------------------------------
    {
      const c = CAKES[0];
      const dir = [Math.cos(fallA), Math.sin(fallA)];
      const side = [-dir[1], dir[0]];
      const line = new THREE.CatmullRomCurve3([[lip[0] - dir[0] * 9, c.h + 1.35, lip[1] - dir[1] * 9], [lip[0] - dir[0] * 3, c.h + 1.3, lip[1] - dir[1] * 3], [lip[0] + dir[0] * 1.1, c.h + 0.5, lip[1] + dir[1] * 1.1], [lip[0] + dir[0] * 2.6, c.h - 4, lip[1] + dir[1] * 2.6], [lip[0] + dir[0] * 3.6, 10, lip[1] + dir[1] * 3.6], [foot[0] - 0.8, 1.8, foot[1]], [foot[0] + 1.2, 0.0, foot[1] + 0.4], [foot[0] + 4.2, -0.6, foot[1] + 1.0]].map(V3));
      const nv = 60;
      const nu = 30;
      const fm = mesher();
      fm.sheet(nu, nv, (a, b) => {
        const p = line.getPoint(b);
        const w = (4.4 + 1.6 * Math.sin(b * 2.6 + 0.4) + smoothstep(0.75, 1, b) * 4) * (a * 2 - 1);
        const fold = 0.55 * Math.sin(a * 13 + 1) + 0.35 * Math.sin(a * 29 + b * 2);
        const round = -1.3 * Math.pow(Math.abs(a * 2 - 1), 2.4);
        const out1 = (fold + round) * smoothstep(0.1, 0.35, b);
        return [p.x + side[0] * w + dir[0] * out1, p.y + (1 - smoothstep(0.1, 0.3, b)) * (0.35 * round + 0.12 * fold), p.z + side[1] * w + dir[1] * out1];
      }, one, 0);
      const falls = new THREE.Mesh(fm.geometry(), new THREE.ShaderMaterial({
        name: 'SweetFall', uniforms: { ...u, uFall: { value: colour([P.fall]) }, uJellyB: { value: colour([P.jelly[1]]) } },
        vertexShader: 'attribute vec3 aInfo; varying vec3 vWorld; varying vec3 vNormal; varying vec2 vP; void main() { vP = aInfo.yz; vWorld = position; vNormal = normal; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
        fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
          uniform vec3 uFall;
          uniform vec3 uJellyB;
          varying vec3 vWorld;
          varying vec3 vNormal;
          varying vec2 vP;
          float relief(vec2 p) {
            // long pulled threads that slide down, slowly
            float t = uTime * 0.16;
            float bend = dsNoise(vec2(p.x * 3.0, p.y * 3.0 - t)) * 0.5;
            return dsNoise(vec2(p.x * 16.0 + bend * 3.0, p.y * 3.2 - t * 2.0)) * 0.6 + dsNoise(vec2(p.x * 41.0 + bend * 4.0, p.y * 6.0 - t * 4.0)) * 0.4;
          }
          void main() {
            if (uMirrored > 0.5 && vWorld.y < 0.0) discard;
            vec3 V = normalize(cameraPosition - vWorld);
            vec3 N = vNormal / max(length(vNormal), 1e-4);
            if (dot(N, V) < 0.0) N = -N;
            float r = relief(vP);
            float dx = relief(vP + vec2(0.008, 0.0)) - r;
            float dy = relief(vP + vec2(0.0, 0.01)) - r;
            vec3 X = normalize(vec3(${side[0].toFixed(4)}, 0.0, ${side[1].toFixed(4)}));
            N = normalize(N - X * dx * 3.4 + vec3(0.0, dy * 1.6, 0.0));
            float nv = clamp(dot(N, V), 0.0, 1.0);
            float fres = 0.05 + 0.95 * pow(1.0 - nv, 4.0);
            float sh = shadowAt(vWorld + N * 1.5, N);
            vec3 R = reflect(-V, N);
            float thick = 0.45 + 0.55 * r;
            vec3 glow = uFall * (uSun * (0.24 + 0.34 * pow(max(dot(-V, uL) * 0.5 + 0.5, 0.0), 2.0) + 0.2 * max(dot(N, uL), 0.0)) * (0.4 + 0.6 * sh) + uUp * 0.42) * (0.7 + 0.6 * r);
            vec3 col = glow + envAt(R, 0.05) * fres * 1.1 + uSun * pow(max(dot(R, uL), 0.0), 240.0) * 6.0 * sh;
            float edge = smoothstep(0.0, 0.05, vP.x) * (1.0 - smoothstep(0.95, 1.0, vP.x));
            float a = clamp(0.4 + 0.35 * thick + 0.6 * fres, 0.0, 0.96) * edge * smoothstep(0.0, 0.08, vP.y) * (1.0 - smoothstep(0.93, 1.0, vP.y));
            gl_FragColor = vec4(max(hazed(col, vWorld), 0.0) , a);
          }`,
        transparent: true, side: THREE.DoubleSide, depthWrite: false,
      }));
      falls.frustumCulled = false;
      falls.renderOrder = 3;
      world.add(falls);
      falls.userData.noShadow = true;
      // blown-sugar bubbles heaped at the foot
      const bub = mesher().add(new THREE.SphereGeometry(1, 12, 9), one, K.sugar).geometry();
      const list = [];
      const fc = lin(P.fall);
      for (let i = 0; i < 46; i++) {
        const a = rng.range(-1.7, 1.7);
        const r = rng.range(2.5, 6.8);
        const s = rng.range(0.25, 0.95) * (1.15 - r * 0.09);
        list.push([Mx(foot[0] - 1 + Math.cos(a) * r * 0.8, s * 0.45, foot[1] + Math.sin(a) * r, 0, 0, 0, s), fc.map((q) => q * rng.range(0.85, 1.1))]);
      }
      instanced(bub, list, bits);
    }

    // --- sky ---------------------------------------------------------------------------------------------------------------------------------------
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 14), new THREE.ShaderMaterial({
      name: 'SweetSky', uniforms: u,
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 4000.0, 1.0); }',
      fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
        varying vec3 vDir;
        float puff(vec2 p) {
          float a = dsNoise(p) * 0.55 + dsNoise(p * 2.1 + 3.0) * 0.27 + dsNoise(p * 4.3 + 7.0) * 0.12 + dsNoise(p * 9.0) * 0.06;
          return a;
        }
        void main() {
          vec3 rd = normalize(vDir);
          vec3 c = skyAt(rd, 0.0) * 1.2;
          float g = max(dot(rd, uL), 0.0);
          c += uSun * (0.05 * pow(g, 6.0) + 0.3 * pow(g, 90.0));
          if (rd.y > 0.0) {
            // whipped clouds, lit from the side
            vec2 p = rd.xz / (rd.y + 0.16) * 1.15 + vec2(uTime * 0.008, 3.0);
            float d = puff(p);
            float lit = puff(p + vec2(uL.x, uL.z) * 0.13);
            float body = smoothstep(0.52, 0.64, d);
            vec3 cl = mix(mix(uSky[0], uSky[1], 0.6) * 1.05, uSky[2] * 1.4, clamp(0.62 + (d - lit) * 6.0, 0.0, 1.0));
            c = mix(c, cl, body * smoothstep(0.02, 0.16, rd.y) * 0.9);
          }
          c = mix(c, uHaze.rgb, exp(-abs(rd.y) * 16.0) * 0.8);
          gl_FragColor = vec4(max(c, 0.0), 1.0);
        }`,
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }));
    sky.frustumCulled = false;
    sky.renderOrder = -999;
    scene.add(sky);

    // --- shadows, once ---------------------------------------------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    {
      const cam = new THREE.OrthographicCamera(-92, 92, 78, -78, 1, 420);
      cam.position.set(0, 4, -12).addScaledVector(L, 200);
      cam.lookAt(0, 4, -12);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      u.uShadowMatrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const dark = new THREE.Scene();
      const lent = [];
      for (const o of [...world.children]) {
        if (o.userData.noShadow || o.material.name === 'SweetFloss') continue;
        lent.push([o, o.material]);
        o.material = flat;
        dark.add(o);
      }
      const puffs = trees.map(([x, y, z, s, a]) => {
        const o = new THREE.Mesh(new THREE.SphereGeometry(5.0 * s, 14, 10), flat);
        o.position.set(x + Math.cos(a) * s, y + 12.6 * s, z + Math.sin(a) * 0.6 * s);
        dark.add(o);
        return o;
      });
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(dark, cam);
      renderer.setRenderTarget(before);
      for (const [o, mt] of lent) { o.material = mt; world.add(o); }
      for (const o of puffs) o.geometry.dispose();
      flat.dispose();
      u.uShadowMap.value = depth;
    }
    const keeper = new THREE.Object3D();
    keeper.dispose = () => { map.dispose(); depth.dispose(); mirror.dispose(); grain.dispose(); };
    scene.add(keeper);

    // --- the mirror in the lake ---------------------------------------------------------------------------------------------------------------------------
    const ghost = new THREE.PerspectiveCamera();
    ghost.matrixAutoUpdate = false;
    ghost.matrixWorldAutoUpdate = false;
    const flip = new THREE.Matrix4().makeScale(1, -1, 1);
    const size = new THREE.Vector2();
    function update() {
      renderer.getDrawingBufferSize(size);
      const [w, h] = [Math.max(2, Math.round(size.x * 0.4)), Math.max(2, Math.round(size.y * 0.4))];
      if (mirror.width !== w || mirror.height !== h) mirror.setSize(w, h);
      ghost.projectionMatrix.copy(camera.projectionMatrix);
      ghost.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
      ghost.matrixWorld.multiplyMatrices(flip, camera.matrixWorld);
      ghost.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, flip);
      uMirrorMatrix.value.multiplyMatrices(ghost.projectionMatrix, ghost.matrixWorldInverse);
      const before = renderer.getRenderTarget();
      jelly.visible = bits.visible = soil.visible = false;
      flossMesh.geometry.instanceCount = flossMesh.userData.few[1];
      u.uMirrored.value = 1;
      renderer.setRenderTarget(mirror);
      renderer.clear();
      renderer.render(scene, ghost);
      renderer.setRenderTarget(before);
      u.uMirrored.value = 0;
      jelly.visible = bits.visible = soil.visible = true;
      flossMesh.geometry.instanceCount = flossMesh.userData.few[0];
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.045);
        const c = Math.cos(t * 0.033 + 0.3);
        pos.set(lerp(2 + 13 * s, -2 + 11 * s, tall), lerp(18.5 + 3.5 * c, 24 + 4 * c, tall), lerp(70 - 4 * c, 84, tall));
        look.set(lerp(-1 + 4 * s, 0 + 6 * s, tall), lerp(10.5, 13, tall), -16);
      },
    };
  },
};
