import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createParticles } from '../particles.js';
import { clamp, fbm2, lerp, lin, makeRng, smoothstep, sunDirection } from '../util.js';

// A summer (or midwinter) firework show over a small bay. Shells climb from three barges, burst and
// fall: every spark is a ribbon laid along its own path through the air, with drag and gravity, so
// willows droop and peonies slow and fade as real stars do. The whole show is worked out from the
// clock alone, one shell every second or less, and every burst lights the smoke, the hills, the
// roofs, the boats and the water.
//
// Units are metres. The camera stands by a jetty near z = 40 and looks out along -z; the barges lie
// at z = -360 and the little town on the shore behind them.

const SLOTS = 14; // shells that can be in the air (or still smoking) at once
const LIGHTS = 6; // the brightest of them light the land
const STEP = 0.8; // seconds between shells
const BARGE_Z = -360;

// type: drag, gravity, tail (seconds of path drawn), life, share of the sparks used, sparkle, radius
const TYPES = {
  peony: { id: 0, drag: 2.1, g: 9, tail: 0.16, life: 2.7, use: 0.8, glitter: 0, r: [54, 82] },
  mum: { id: 0, drag: 1.55, g: 10, tail: 0.6, life: 3.3, use: 0.75, glitter: 0.35, r: [64, 94] },
  willow: { id: 0, drag: 1.25, g: 15, tail: 1.25, life: 5.4, use: 0.55, glitter: 0.75, r: [70, 96] },
  ring: { id: 1, drag: 2.1, g: 8, tail: 0.2, life: 2.7, use: 0.6, glitter: 0, r: [54, 76] },
  palm: { id: 2, drag: 1.3, g: 13, tail: 0.95, life: 3.9, use: 0.8, glitter: 0.5, r: [74, 98] },
  crackle: { id: 3, drag: 1.8, g: 9, tail: 0.24, life: 3.6, use: 1, glitter: 0, r: [60, 82] },
  fan: { id: 4, drag: 0.85, g: 24, tail: 0.75, life: 3.4, use: 0.5, glitter: 0.5, r: [175, 215] },
};

const MOODS = {
  summer: {
    sky: { zenith: '#03092c', horizon: '#26286a', ground: '#04050c', skyCurve: 0.5, sun: ['#ff8a5a', 0.75], sunEl: -5, glow: [0.35, 5, 0, 1], horizonGlow: 0.5, stars: 0.6, milkyWay: 0.25 },
    clouds: { cover: 0.16, lit: ['#8a6aa8', 0.35], shade: '#141a40', opacity: 0.5 },
    fog: { density: 0.0005, falloff: 0.008, tint: ['#2c2a5c', 0.4] },
    ambient: ['#4a5cae', 0.36], snow: 0,
    land: ['#2e4230', '#54603a'], tree: '#24402e', roof: ['#8a3a2a', '#6a3026', '#9a5232'], wall: ['#e6d2b0', '#d8b89a', '#c8c4b8'],
    window: ['#ffbe6a', 3.2], lamp: '#ffb45a', smoke: '#6a6a8c',
    show: { peony: 4, mum: 4, willow: 3, ring: 2, palm: 2, crackle: 2, fan: 1.6 },
    cols: [['#ff1a2c', '#ffa030'], ['#2a62ff', '#58d0ff'], ['#ff2aa0', '#7a4aff'], ['#18ff78', '#d8ff50'], ['#ffa42a', '#ff2a18'], ['#8a3aff', '#ff5ac8'], ['#1ac8ff', '#ff4a8a']],
    golden: 0.25, gold: '#ffa040', water: '#020614', exposure: 1.0, bloom: [0.5, 0.5, 0.95],
    grade: { contrast: 1.1, saturation: 1.12, lift: '#080a26', gain: '#fff6ee' },
  },
  snow: {
    sky: { zenith: '#030a26', horizon: '#26386e', ground: '#060810', skyCurve: 0.45, sun: ['#8aa0ff', 0.3], sunEl: -12, glow: [0.1, 5, 0, 1], horizonGlow: 0.2, stars: 0.9, milkyWay: 0.5 },
    clouds: { cover: 0.08, lit: ['#5a6aa0', 0.35], shade: '#10183a', opacity: 0.4 },
    fog: { density: 0.0004, falloff: 0.008, tint: ['#24346a', 0.4] },
    ambient: ['#5a78d0', 0.3], snow: 1,
    land: ['#c8d4ee', '#e8eefc'], tree: '#1c3438', roof: ['#dce6fa', '#e8f0ff', '#d0dcf4'], wall: ['#8a5a42', '#a87a58', '#7a4a3c'],
    window: ['#ffb45a', 3.6], lamp: '#ffaa4a', smoke: '#6a7498',
    show: { peony: 4, mum: 4, willow: 2, ring: 3, palm: 1.5, crackle: 3, fan: 1.6 },
    cols: [['#1a6aff', '#8ad0ff'], ['#ff1a4a', '#ff8a9a'], ['#6a2aff', '#2ac8ff'], ['#c8e4ff', '#3a80ff'], ['#ff2ab8', '#a05aff'], ['#10e0b8', '#a0ffe0'], ['#ff3a2a', '#ffd060']],
    golden: 0.3, gold: '#ffcf8a', water: '#020816', exposure: 1.0, bloom: [0.5, 0.5, 0.95],
    grade: { contrast: 1.1, saturation: 1.1, lift: '#060c2a', gain: '#f4f8ff' },
  },
  dusk: {
    sky: { zenith: '#14267e', horizon: '#f07a72', ground: '#0c0c1a', skyCurve: 0.42, sun: ['#ff9a60', 0.95], sunEl: -2.5, glow: [0.4, 5, 0, 1], horizonGlow: 0.7, stars: 0.12, milkyWay: 0 },
    clouds: { cover: 0.34, lit: ['#ff9a9a', 0.75], shade: '#4a3a80', opacity: 0.75 },
    fog: { density: 0.0007, falloff: 0.008, tint: ['#7a5a9a', 0.35] },
    ambient: ['#9a88d8', 0.6], snow: 0,
    land: ['#3c4a3a', '#6a6a48'], tree: '#2e4238', roof: ['#a84a34', '#84402e', '#b8663e'], wall: ['#b88a68', '#a87258', '#9a8c82'],
    window: ['#ffc878', 3.0], lamp: '#ffc070', smoke: '#a08ab8',
    show: { peony: 5, mum: 3, willow: 3, ring: 3, palm: 2, crackle: 2, fan: 1.6 },
    cols: [['#ffd070', '#ff4a2a'], ['#ff2a80', '#ff9ac0'], ['#d8f0ff', '#4aa0ff'], ['#ff6ae0', '#8a4aff'], ['#ffcc20', '#ff7a30'], ['#ff2a3a', '#ffc040'], ['#30f0c0', '#e0ff80']],
    golden: 0.3, gold: '#ffb850', water: '#0a0c2a', exposure: 0.88, bloom: [0.5, 0.5, 1.0],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#0c0a24', gain: '#fff4ee' },
  },
  gold: {
    sky: { zenith: '#050a1e', horizon: '#22243e', ground: '#060508', skyCurve: 0.5, sun: ['#ffb070', 0.3], sunEl: -14, glow: [0, 5, 0, 1], horizonGlow: 0.25, stars: 0.5, milkyWay: 0.1 },
    clouds: { cover: 0.3, lit: ['#8a6a5a', 0.4], shade: '#181424', opacity: 0.6 },
    moon: { color: ['#ffe2b8', 1.9], sizeDeg: 1.2, phase: 0.5 },
    fog: { density: 0.0007, falloff: 0.008, tint: ['#20243a', 0.45] },
    ambient: ['#4e5c8a', 0.36], snow: 0,
    land: ['#3a3a28', '#5c5434'], tree: '#2c3426', roof: ['#6a3426', '#54302a', '#7a4630'], wall: ['#e0c8a0', '#d0ae88', '#c0b8a8'],
    window: ['#ffb050', 3.2], lamp: '#ffa648', smoke: '#66605e',
    show: { peony: 1.2, mum: 4, willow: 6, ring: 0.8, palm: 4, crackle: 2, fan: 2 },
    cols: [['#ffb04a', '#ff7a2a'], ['#ffd890', '#ffb050'], ['#ff9a3a', '#ffe0a0'], ['#fff0d0', '#ffc060'], ['#ff6a3a', '#ffc050']],
    golden: 0.8, gold: '#ff9a34', water: '#080608', exposure: 1.02, bloom: [0.55, 0.5, 0.95],
    grade: { contrast: 1.12, saturation: 1.08, lift: '#100a14', gain: '#fff2e0' },
  },
};

const V3 = (c) => new THREE.Vector3(...c);
const hash = (a, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

// ---------------------------------------------------------------------------------------------
// Everything solid. Lit by the sky, by the shells in the air and by the lantern on the jetty.
// aInfo.x: 0 plain, 1 land (grained), 2 town wall (street light washes up it), 3 snow-able; aInfo.y > 0 glows.

const SHELL_LIGHT = /* glsl */ `
uniform vec4 uLP[${LIGHTS}];
uniform vec3 uLC[${LIGHTS}];
vec3 shellLight(vec3 P, vec3 N) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${LIGHTS}; i++) {
    vec3 L = uLP[i].xyz - P;
    float d2 = dot(L, L);
    float nl = dot(N, L) / sqrt(d2 + 1.0);
    sum += uLC[i] * (max(nl, 0.0) * 0.85 + 0.12) * uLP[i].w / (uLP[i].w + d2);
  }
  return sum;
}
`;

function bayMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'Bay',
    side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        mat4 m = modelMatrix;
#ifdef USE_INSTANCING
        m = m * instanceMatrix;
#endif
        vec4 w = m * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(m) * normal;
        vC = color;
#ifdef USE_INSTANCING_COLOR
        vC *= instanceColor;
#endif
        vI = aInfo;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + SHELL_LIGHT + /* glsl */ `
      uniform vec3 uSky;
      uniform vec3 uTown;
      uniform vec3 uLantern;
      uniform vec3 uLanternCol;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 c = vC;
        if (vI.x > 0.5 && vI.x < 1.5) c *= 0.55 + 0.9 * (dsNoise(vP.xz * 0.09) * 0.6 + dsNoise(vP.xz * 0.45) * 0.4);
        vec3 l = uSky * (0.55 + 0.45 * N.y) + shellLight(vP, N);
        if (vI.x > 1.5 && vI.x < 2.5) l += uTown * (0.35 + 0.3 * abs(N.z));
        vec3 D = uLantern - vP;
        float d2 = dot(D, D);
        l += uLanternCol * (max(dot(N, D) / sqrt(d2 + 1e-3), 0.0) * 0.9 + 0.1) / (0.6 + d2);
        c = vI.y > 0.0 ? vC * vI.y : c * l;
        gl_FragColor = vec4(atmoFog(max(c, 0.0), vView), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// The sparks. One long instanced ribbon mesh serves every shell; what a ribbon does comes from the
// uniforms of its slot.

const SHELL_VARS = /* glsl */ `
uniform vec4 uBurst[${SLOTS}];  // where it opens, seconds since (negative while climbing)
uniform vec4 uKind[${SLOTS}];   // type, radius, life, seed
uniform vec4 uAir[${SLOTS}];    // drag, gravity, tail, share of sparks
uniform vec4 uFrom[${SLOTS}];   // launched from, seconds of climb
uniform vec4 uColA[${SLOTS}];   // colour, glitter
uniform vec3 uColB[${SLOTS}];
`;

function sparksMesh(atmo, shared, rng, per, segs) {
  const pos = [];
  const idx = [];
  for (let i = 0; i <= segs; i++) {
    pos.push(-1, i / segs, 0, 1, i / segs, 0);
    if (i < segs) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const n = SLOTS * per;
  g.instanceCount = n;
  const dir = new Float32Array(n * 4);
  const info = new Float32Array(n * 4);
  for (let s = 0; s < SLOTS; s++) {
    for (let i = 0; i < per; i++) {
      const k = s * per + i;
      // evenly over the sphere (a golden spiral), shuffled a little; the order is mixed so that
      // using fewer sparks still covers the ball
      const j = (i * 97) % per;
      const y = clamp(1 - (2 * (j + 0.5)) / per + rng.range(-0.05, 0.05), -1, 1);
      const a = j * 2.39996 + rng.range(-0.12, 0.12);
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      dir.set([Math.cos(a) * r, y, Math.sin(a) * r, rng.range(0.9, 1.04)], k * 4);
      info.set([s, i / per, rng.next(), i < 4 ? 1 : 0], k * 4);
    }
  }
  g.setAttribute('aDir', new THREE.InstancedBufferAttribute(dir, 4));
  g.setAttribute('aS', new THREE.InstancedBufferAttribute(info, 4));
  const m = new THREE.ShaderMaterial({
    name: 'Sparks',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader:
      NOISE_GLSL + SHELL_VARS + /* glsl */ `
      uniform float uTime;
      uniform float uAspect;
      uniform float uPx;
      attribute vec4 aDir;
      attribute vec4 aS;
      varying vec4 vCol;
      varying vec4 vQ;

      vec3 safeDir(vec3 h) { h = h * 2.0 - 1.0; return h / max(length(h), 0.05); }

      void main() {
        int i = int(aS.x + 0.5);
        vec4 B = uBurst[i], K = uKind[i], A = uAir[i], F = uFrom[i];
        float age = B.w, type = K.x, R = K.y, life = K.z, seed = K.w;
        float side = position.x, s = position.y;
        float rnd = aS.z;
        vQ = vec4(side, s, rnd, uColA[i].w);
        gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // out of sight unless it is alight
        vCol = vec4(0.0);

        vec3 P, Q;
        float wide = 0.55, bright = 0.0;
        vec3 col = uColA[i].rgb;
        if (aS.w > 0.5 && age < 0.25) {
          // the climb: a wavering gold comet
          if (F.w < 0.1 || age < -F.w || (aS.y > 0.003 && rnd < 0.4)) return;
          float t0 = clamp(1.0 + (age - s * (0.3 + 0.35 * rnd)) / F.w, 0.0, 1.0);
          float t1 = clamp(t0 - 0.02, 0.0, 1.0);
          float e0 = 1.0 - (1.0 - t0) * (1.0 - t0), e1 = 1.0 - (1.0 - t1) * (1.0 - t1);
          vec3 wob = vec3(sin(t0 * 22.0 + seed * 40.0 + rnd * 6.0), 0.0, 0.0) * 1.6 * s;
          P = mix(F.xyz, B.xyz, e0) + wob;
          Q = mix(F.xyz, B.xyz, e1) + wob;
          if (t0 <= 0.0) Q = P - vec3(0.0, 0.5, 0.0);
          col = vec3(1.0, 0.62, 0.28);
          wide = 0.4;
          bright = pow(1.0 - s, 2.6) * 0.75 * (1.0 - smoothstep(0.0, 0.25, age));
          vQ.w = 0.6;
        } else {
          if (age < 0.0 || age > life * 1.12) return;
          // rank, not index, picks who burns: a shell that needs fewer sparks drops the rest
          if (aS.y > A.w) return;
          vec3 d = aDir.xyz;
          float sp = aDir.w;
          vec3 kid = vec3(0.0);
          float split = 0.0;
          if (type > 0.5 && type < 1.5) {
            // a tilted ring with a small ball inside it
            if (aS.y < A.w * 0.62) {
              float a = aS.y / (A.w * 0.62) * 6.28318;
              float tilt = 0.5 + seed * 1.6, tw = seed * 37.0;
              vec3 u = vec3(cos(tw), 0.25 * sin(tilt), sin(tw) * 0.8);
              u /= max(length(u), 0.1);
              vec3 w = cross(u, normalize(vec3(0.2, 1.0, 0.35 + tilt)));
              w /= max(length(w), 0.1);
              vec3 v = cross(w, u);
              d = u * cos(a) + v * sin(a);
              sp = 1.0;
            } else { sp *= 0.42; col = uColB[i]; }
          } else if (type > 1.5 && type < 2.5) {
            // palm: a dozen thick arms
            float arm = floor(aS.y / max(A.w, 0.01) * 13.0);
            float ya = 1.0 - (2.0 * arm + 1.0) / 13.0;
            float aa = arm * 2.39996 + seed * 6.28;
            vec3 ad = vec3(cos(aa) * sqrt(max(1.0 - ya * ya, 0.0)), ya * 0.8 + 0.22, sin(aa) * sqrt(max(1.0 - ya * ya, 0.0)));
            d = ad + (dsHash33(vec3(rnd * 91.0, arm, seed * 9.0)) - 0.5) * 0.13;
            sp = 0.55 + 0.45 * fract(rnd * 7.7);
          } else if (type > 2.5 && type < 3.5) {
            // crackle: fifty stars, each of which breaks into a handful of white flashes
            float par = floor(aS.y * 48.0);
            float yp = 1.0 - (2.0 * par + 1.0) / 48.0;
            float ap = par * 2.39996 + seed * 6.28;
            d = vec3(cos(ap) * sqrt(max(1.0 - yp * yp, 0.0)), yp, sin(ap) * sqrt(max(1.0 - yp * yp, 0.0)));
            sp = 0.92 + 0.12 * dsHash12(vec2(par, seed * 50.0));
            split = life * (0.42 + 0.14 * dsHash12(vec2(par + 7.0, seed * 30.0)));
            kid = safeDir(dsHash33(vec3(rnd * 77.0, par * 1.7, seed * 13.0)));
          } else if (type > 3.5) {
            // a fan of comets straight off the barge
            float spoke = floor(aS.y / max(A.w, 0.01) * 9.0);
            float a = (spoke - 4.0) * 0.2 + (rnd - 0.5) * 0.035;
            d = vec3(sin(a), cos(a), (fract(rnd * 13.7) - 0.5) * 0.06);
            sp = (0.62 + 0.38 * pow(fract(rnd * 5.3), 0.5)) * (1.0 - 0.1 * abs(spoke - 4.0) * 0.5);
          }
          float tail = A.z * (0.75 + 0.5 * rnd);
          float t0 = max(age - s * tail, 0.0);
          float t1 = max(t0 - 0.03, 0.0);
          if (t0 <= 0.001) t1 = -0.02;
          float k = A.x;
          float e0 = 1.0 - exp(-k * t0), e1 = 1.0 - exp(-k * t1);
          P = B.xyz + d * (R * sp * e0);
          Q = B.xyz + d * (R * sp * e1);
          P.y -= A.y * (t0 - e0 / k) / k;
          Q.y -= A.y * (t1 - e1 / k) / k;
          float x = clamp(age / life * (0.86 + 0.28 * rnd), 0.0, 1.0);
          bright = (1.0 - smoothstep(0.5, 1.0, x)) * (0.75 + 0.5 * exp(-age * 2.5)) * (0.3 + 0.7 * smoothstep(0.0, 0.45, age));
          if (type > 2.5 && type < 3.5 && age > split) {
            float ts = age - split;
            vec3 off = kid * 15.0 * (1.0 - exp(-3.0 * max(ts - s * 0.12, 0.0)));
            P += off;
            Q += off * 0.9;
            // each flash snaps on and off by itself
            float on = step(0.62, dsHash12(vec2(floor(uTime * 15.0 + rnd * 9.0), rnd * 311.0)));
            bright = on * 1.9 * (1.0 - smoothstep(0.55, 1.0, x));
            col = vec3(1.0, 0.93, 0.8);
            wide = 0.8;
          } else if (type < 1.5 || type > 2.5) {
            col = mix(col, uColB[i], smoothstep(0.34, 0.55, x));
          }
          // white-hot for an instant, embers at the end
          col = mix(col, vec3(1.0, 0.95, 0.86), 0.7 * exp(-age * 7.0));
          col *= mix(vec3(1.0), vec3(1.0, 0.55, 0.3), smoothstep(0.75, 1.0, x) * 0.7);
          bright *= mix(1.0, pow(1.0 - s, 1.6), 0.97);
          bright *= (type > 1.5 && type < 2.5) ? 1.25 : 1.0;
        }
        if (bright <= 0.001) return;
        vec4 ca = projectionMatrix * viewMatrix * vec4(P, 1.0);
        vec4 cb = projectionMatrix * viewMatrix * vec4(Q, 1.0);
        vec2 asp = vec2(uAspect, 1.0);
        vec2 t = (ca.xy / ca.w - cb.xy / cb.w) * asp;
        float tl = length(t);
        t = tl > 1e-6 ? t / tl : vec2(0.0, 1.0);
        float w = max(wide * projectionMatrix[1][1] / ca.w, uPx * 2.1) * (1.0 - 0.45 * s);
        vec2 off = vec2(-t.y, t.x) * side * w + t * w * (s < 0.01 ? 1.0 : 0.0);
        ca.xy += off / asp * ca.w;
        gl_Position = ca;
        vCol = vec4(col, bright);
      }`,
    fragmentShader:
      NOISE_GLSL + /* glsl */ `
      uniform float uTime;
      uniform float uSpark;
      varying vec4 vCol;
      varying vec4 vQ;
      void main() {
        float a = exp(-vQ.x * vQ.x * 3.2) * vCol.a;
        // long gold tails are made of glitter, not of paint
        float gl = dsHash12(vec2(floor(vQ.y * 34.0) + floor(uTime * 12.0), floor(vQ.z * 997.0)));
        a *= mix(1.0, 0.25 + 1.9 * gl * gl, vQ.w * smoothstep(0.04, 0.2, vQ.y));
        gl_FragColor = vec4(max(vCol.rgb * a * uSpark, 0.0), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1020;
  return mesh;
}

// Smoke: soft grainy puffs that hang where a shell opened and drift off downwind, lit by whatever
// is burning now; plus a glow round each burst, which is the haze catching its light.
function smokeMesh(atmo, shared, rng, puffs) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const LOW = 22;
  const n = SLOTS * puffs + LOW;
  const a = new Float32Array(n * 4);
  const b = new Float32Array(n * 4);
  for (let i = 0; i < SLOTS * puffs; i++) {
    a.set([Math.floor(i / puffs), rng.range(-1, 1), rng.range(-0.8, 0.8), rng.range(-0.6, 0.6)], i * 4);
    b.set([rng.range(0.5, 0.95), rng.next() * 90, rng.range(0.8, 1.2), 0], i * 4);
  }
  for (let i = SLOTS * puffs; i < n; i++) {
    // the bank that lies along the water round the barges
    a.set([-1, rng.range(-230, 230), rng.range(8, 34), rng.range(-60, 20)], i * 4);
    b.set([rng.range(26, 52), rng.next() * 90, rng.range(0.5, 1), rng.next()], i * 4);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
  g.instanceCount = n;
  const m = new THREE.ShaderMaterial({
    name: 'Smoke',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader:
      SHELL_LIGHT + SHELL_VARS + /* glsl */ `
      uniform float uTime;
      uniform vec3 uSky;
      uniform vec3 uSmoke;
      uniform vec3 uWindV;
      attribute vec4 aA;
      attribute vec4 aB;
      varying vec2 vQ;
      varying vec3 vC;
      varying vec2 vI;
      void main() {
        vQ = position.xy;
        vec3 P;
        float size, alpha;
        if (aA.x > -0.5) {
          int i = int(aA.x + 0.5);
          float age = uBurst[i].w;
          float R = uKind[i].x > 3.5 ? 40.0 : uKind[i].y;
          float grow = 1.0 - exp(-max(age, 0.0) * 0.9);
          P = uBurst[i].xyz + aA.yzw * R * 0.62 * (0.35 + 0.65 * grow) + uWindV * max(age, 0.0) * aB.z;
          if (uKind[i].x > 3.5) P.y += 30.0 * abs(aA.z) + 14.0;
          size = R * aB.x * (0.35 + 0.65 * grow) * (1.0 + 0.05 * max(age, 0.0));
          alpha = smoothstep(0.0, 0.5, age) * (1.0 - smoothstep(4.0, 8.6, age)) * 0.42;
        } else {
          float x = mod(aA.y + uWindV.x * uTime * 0.6 * aB.z + 260.0, 520.0) - 260.0;
          P = vec3(x, aA.z, ${BARGE_Z}.0 + aA.w);
          size = aB.x;
          alpha = 0.3 * (1.0 - smoothstep(180.0, 258.0, abs(x)));
        }
        vI = vec2(alpha, aB.y);
        if (alpha <= 0.002) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
        vec4 mv = viewMatrix * vec4(P, 1.0);
        mv.xy += position.xy * size;
        vec3 corner = P + vec3(position.xy * size * 0.5, 0.0);
        vC = uSmoke * (uSky * 0.55 + shellLight(corner, vec3(0.0, 0.0, 0.0)) * 2.1);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + /* glsl */ `
      varying vec2 vQ;
      varying vec3 vC;
      varying vec2 vI;
      uniform float uTime;
      void main() {
        float r = dot(vQ, vQ);
        if (r > 1.0) discard;
        vec2 q = vQ * 1.5 + vI.y;
        float n = dsNoise(q * 1.3 + uTime * 0.03) * 0.5 + dsNoise(q * 3.1 - uTime * 0.04) * 0.3 + dsNoise(q * 7.0) * 0.2;
        float a = smoothstep(0.28, 0.85, n + 0.42 * (1.0 - r) - 0.16) * (1.0 - r) * vI.x * 1.5;
        gl_FragColor = vec4(max(vC * (0.6 + 0.8 * n), 0.0), clamp(a, 0.0, 0.8));
      }`,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1010;
  return mesh;
}

function glowMesh(shared) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aSlot', new THREE.InstancedBufferAttribute(Float32Array.from({ length: SLOTS }, (_, i) => i), 1));
  g.instanceCount = SLOTS;
  const m = new THREE.ShaderMaterial({
    name: 'ShellGlow',
    uniforms: shared,
    vertexShader:
      SHELL_VARS + /* glsl */ `
      uniform vec4 uGlow[${SLOTS}];
      attribute float aSlot;
      varying vec2 vQ;
      varying vec3 vC;
      varying float vF;
      void main() {
        int i = int(aSlot + 0.5);
        vQ = position.xy;
        vC = uGlow[i].rgb;
        float age = uBurst[i].w;
        vF = age < 0.0 ? 0.0 : exp(-age * 7.0);
        if (dot(vC, vec3(1.0)) < 0.003) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
        vec4 mv = viewMatrix * vec4(uBurst[i].xyz, 1.0);
        mv.xy += position.xy * uGlow[i].w;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vQ;
      varying vec3 vC;
      varying float vF;
      void main() {
        float r = dot(vQ, vQ);
        if (r > 1.0) discard;
        float a = 0.02 * exp(-r * 5.0) * (1.0 - r) + vF * 0.55 * exp(-r * 130.0);
        gl_FragColor = vec4(vC * a, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1015;
  return mesh;
}

// Lamps: soft dots that keep a little size far away.
function lampPoints(atmo, shared, items) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(items.flatMap((i) => i.p), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(items.flatMap((i) => i.c), 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(items.map((i) => i.s), 1));
  const m = new THREE.ShaderMaterial({
    name: 'BayLamps',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      uniform float uPx;
      attribute vec3 color;
      attribute float aSize;
      varying vec3 vC;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float px = aSize * projectionMatrix[1][1] / max(-mv.z, 0.5) / uPx;
        float sz = max(px, 4.0);
        vC = color * clamp(px / sz, 0.25, 1.0);
        gl_PointSize = sz;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        gl_FragColor = vec4(vC * (exp(-r * 14.0) * 1.5 + exp(-r * 4.0) * 0.18) * (1.0 - r), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 1005;
  return p;
}

// The bay: a mirror broken by slow ripples, so each burst opens a second time in the water, drawn
// out towards you.
const WaterShader = {
  name: 'BayWater',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uDeep: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vP = w.xyz;
      vec4 mv = viewMatrix * w;
      vView = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader:
    NOISE_GLSL + ATMO_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform vec3 uDeep;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vec2 p = vP.xz;
      float dist = length(vView);
      float px = dist * 0.0016;
      float f1 = 1.0 - smoothstep(0.3, 1.2, px * 0.45);
      float f2 = 1.0 - smoothstep(0.3, 1.2, px * 1.5);
      float a = dsNoise(p * vec2(0.06, 0.16) + uTime * vec2(0.1, 0.16)) - 0.5;
      float b = dsNoise(p * vec2(0.2, 0.45) + uTime * vec2(-0.16, 0.3)) - 0.5;
      float c = (dsNoise(p * vec2(0.8, 1.5) + uTime * vec2(0.5, -0.4)) - 0.5) * f1;
      float d = (dsNoise(p * vec2(2.4, 4.4) + uTime * vec2(-0.7, 0.9)) - 0.5) * f2;
      vec2 rip = vec2(a * 0.7 + b * 0.6 + c * 0.5 + d * 0.3, a * 0.6 + b * 0.9 + c * 0.9 + d * 0.6);
      float near = smoothstep(700.0, 30.0, dist);
      vec4 uv = vUv;
      uv.x += rip.x * uv.w * (0.01 + 0.016 * near);
      uv.y += rip.y * uv.w * (0.02 + 0.05 * near);
      float len = 0.018 + 0.05 * near;
      vec3 acc = vec3(0.0), peak = vec3(0.0);
      float ws = 0.0;
      float j = dsHash12(gl_FragCoord.xy);
      for (int i = 0; i < 9; i++) {
        float k = (float(i) + j) / 9.0 * 2.0 - 1.0;
        float w = exp(-k * k * 2.0);
        vec4 u2 = uv;
        u2.y += k * len * uv.w;
        vec2 st = clamp(u2.xy / max(u2.w, 1e-3), 0.002, 0.998);
        vec3 s = min(texture2D(tDiffuse, st).rgb, 6.0);
        acc += s * w;
        peak = max(peak, s * w);
        ws += w;
      }
      vec3 refl = mix(acc / ws, peak, 0.4);
      refl *= 0.72 + 0.75 * smoothstep(-0.3, 0.35, rip.y);
      vec3 V = cameraPosition - vP;
      float vy = max(V.y, 0.0) / max(length(V), 1e-3);
      float fres = 0.05 + 0.95 * pow(1.0 - min(vy, 1.0), 4.0);
      vec3 col = uDeep + refl * mix(0.42, 0.92, fres) + color;
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`,
};

// ---------------------------------------------------------------------------------------------

export default {
  id: 'fireworks-bay',
  title: 'Fireworks Bay',
  subtitle: 'Fireworks opening over a dark bay, and again in the water',
  swatch: ['#101c6a', '#ff7ab0'],
  seed: 5,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const mood = rng.pick(['summer', 'snow', 'dusk', 'gold']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

    const sunAz = rng.range(-20, 25);
    const sunDir = sunDirection(sunAz, P.sky.sunEl);
    atmo.set({
      ...P.sky, sunDir, sunColor: P.sky.sun,
      fog: { density: P.fog.density, falloff: P.fog.falloff, base: 0, tint: P.fog.tint },
      clouds: { ...P.clouds, scale: rng.range(1.0, 1.5), height: 0.16, wind: [0.003, 0.001] },
    });
    if (P.moon) atmo.set({ sunDir, moon: { dir: sunDirection(rng.pick([-26, 27]), 27), ...P.moon } });

    // -------------------------------------------------------------- the show
    const vec4s = () => Array.from({ length: SLOTS }, () => new THREE.Vector4());
    const shared = {
      uBurst: { value: vec4s() }, uKind: { value: vec4s() }, uAir: { value: vec4s() }, uFrom: { value: vec4s() }, uColA: { value: vec4s() },
      uColB: { value: Array.from({ length: SLOTS }, () => new THREE.Vector3()) },
      uGlow: { value: vec4s() },
      uLP: { value: Array.from({ length: LIGHTS }, () => new THREE.Vector4(0, 100, BARGE_Z, 9000)) },
      uLC: { value: Array.from({ length: LIGHTS }, () => new THREE.Vector3()) },
      uAspect: { value: 1.7 }, uPx: { value: 2 / 720 }, uSpark: { value: 2.5 },
      uSky: { value: V3(lin(...P.ambient)) },
      uSmoke: { value: V3(lin(P.smoke)) },
      uTown: { value: V3(lin(P.lamp, 0.36)) },
      uWindV: { value: new THREE.Vector3(rng.sign() * 3.6, 0.7, 0) },
      uLantern: { value: new THREE.Vector3(0, -50, 0) },
      uLanternCol: { value: V3(lin('#ff9a48', 2.6)) },
    };
    const salt = small.range(1, 900);
    const bag = Object.entries(P.show);
    const total = bag.reduce((s, [, w]) => s + w, 0);
    const pickType = (h) => {
      let x = h * total;
      for (const [k, w] of bag) if ((x -= w) <= 0) return k;
      return 'peony';
    };
    const goldC = lin(P.gold);
    const cols = P.cols.map(([a, b]) => [lin(a), lin(b)]);
    // shell number k: everything about it follows from k alone, so the show needs no memory
    const cache = new Map();
    const shell = (k) => {
      let s = cache.get(k);
      if (s) return s;
      const h = (j) => hash(k + salt, j);
      const beat = ((k % 11) + 11) % 11;
      const pair = beat === 5 || beat === 6; // twins open side by side
      const finale = ((Math.floor(k / 11) % 4) + 4) % 4 === 3;
      const key = pair ? k - (beat - 5) : k;
      const hk = (j) => hash(key + salt, j);
      let type = pickType(hk(1));
      if (pair && type === 'fan') type = 'mum';
      if (beat === 10) type = finale ? 'fan' : 'willow';
      const T = TYPES[type];
      const c = cols[Math.floor(hk(2) * cols.length) % cols.length];
      const golden = type === 'willow' || (type === 'palm' && hk(3) < P.golden + 0.3) || (type === 'mum' && hk(3) < P.golden) || (type === 'fan' && hk(3) < 0.5);
      const side = pair ? (beat === 5 ? -1 : 1) : 0;
      s = {
        at: (k + (pair ? (beat === 5 ? 0.45 : -0.45) : (h(4) - 0.5) * 0.6)) * STEP,
        T, type,
        x: pair ? side * (0.5 + 0.2 * hk(5)) : (((k * 0.618034) % 1) + 1) % 1 * 2 - 1,
        y: lerp(0.18, 1, pair ? 0.55 + 0.3 * hk(6) : hash(k * 3.7 + salt, 6)),
        z: (h(7) - 0.5) * 60,
        r: lerp(...T.r, pair ? hk(8) : h(8)),
        seed: h(9),
        climb: type === 'fan' ? 0 : 1.9,
        a: golden ? goldC : c[0],
        b: golden && type !== 'fan' ? (hk(10) < 0.5 ? goldC : c[1]) : c[1],
        barge: Math.floor(h(11) * 3) - 1,
      };
      if (cache.size > 200) cache.clear();
      cache.set(k, s);
      return s;
    };
    const lights = Array.from({ length: SLOTS }, () => ({ e: 0, p: new THREE.Vector4(), c: [0, 0, 0] }));
    const show = (time) => {
      const t = time + 40;
      const wide = clamp((camera.aspect - 0.5) / 1.2, 0, 1);
      const spread = lerp(44, 205, wide);
      const newest = Math.floor(t / STEP + 0.6); // newest shell that may have opened, plus those still climbing
      for (let j = 0; j < SLOTS; j++) {
        const k0 = newest + 3 - j;
        const i = ((k0 % SLOTS) + SLOTS) % SLOTS;
        const s = shell(k0);
        const age = t - s.at;
        const big = lerp(0.72, 1, wide);
        const R = s.r * big;
        const bx = (s.type === 'fan' ? s.barge : Math.round(clamp(s.x * 1.4, -1, 1))) * spread * 0.55;
        const fan = s.type === 'fan';
        const x = fan ? bx : s.x * spread;
        const y = fan ? 3 : Math.max(84 + (206 - 84) * s.y - (s.type === 'willow' || s.type === 'palm' ? -14 : 0), R + 16);
        shared.uBurst.value[i].set(x, y, BARGE_Z + s.z * (fan ? 0.1 : 1), age);
        shared.uKind.value[i].set(s.T.id, R, s.T.life, s.seed);
        shared.uAir.value[i].set(s.T.drag, s.T.g, s.T.tail, s.T.use);
        shared.uFrom.value[i].set(bx + (x - bx) * 0.05, 3, BARGE_Z, s.climb);
        shared.uColA.value[i].set(...s.a, s.T.glitter);
        shared.uColB.value[i].set(...s.b);
        const x01 = clamp(age / s.T.life, 0, 1);
        const e = age < 0 ? 0 : (2.6 * Math.exp(-age * 5) + (1 - smoothstep(0.25, 1, x01)) * (0.85 + 0.15 * Math.sin(t * 23 + i * 5))) * smoothstep(0, 0.05, age) * (fan ? 0.42 : 1);
        const f = smoothstep(0.3, 0.6, x01);
        const c = [0, 1, 2].map((q) => lerp(s.a[q], s.b[q], f) * 0.9 + 0.04);
        shared.uGlow.value[i].set(c[0] * e, c[1] * e, c[2] * e, R * 3.1);
        const L = lights[i];
        L.e = e;
        L.p.set(x, fan ? 50 : y - 6 * Math.max(age, 0), BARGE_Z + s.z, 22000);
        L.c = c;
      }
      const order = [...lights].sort((a, b) => b.e - a.e);
      for (let q = 0; q < LIGHTS; q++) {
        shared.uLP.value[q].copy(order[q].p);
        // the last one fades in as it overtakes the next, so nothing pops
        const k = q === LIGHTS - 1 ? Math.max(0, order[q].e - order[q + 1].e) : order[q].e;
        shared.uLC.value[q].set(...order[q].c).multiplyScalar(k * 2.1);
      }
    };
    addUpdater((t, cam, height) => {
      shared.uAspect.value = cam.aspect;
      shared.uPx.value = 2 / Math.max(height, 100);
      show(t);
    });

    // -------------------------------------------------------------- land
    const mat = bayMaterial(atmo, shared);
    const gap = rng.range(20, 90);
    const cx = rng.range(-150, -95); // the middle of the town
    const zShore = (x) => -505 + Math.pow(Math.abs(x) / 300, 2) * 150 + fbm2(noise, x * 0.006, 3.1, 3) * 26;
    const heightAt = (x, z) => {
      const d = zShore(x) - z;
      if (d < 0) return -Math.min(6, -d * 0.2);
      const m = 0.3 + 0.7 * smoothstep(40, 330, Math.abs(x - gap));
      const ridge = 0.55 + 0.45 * fbm2(noise, x * 0.0035 + 9, z * 0.0035, 5) + 0.12 * fbm2(noise, x * 0.02, z * 0.02, 3);
      return 1.6 + Math.min(d, 26) * 0.12 + 175 * m * Math.max(ridge, 0.1) * smoothstep(18, 420, d) + 2 * fbm2(noise, x * 0.05, z * 0.05, 2) * smoothstep(20, 90, d) + 36 * smoothstep(6, 130, d) * Math.exp(-(((x - cx) / 165) ** 2));
    };
    {
      const [nx, nz] = COARSE ? [130, 80] : [190, 110];
      const pos = [];
      const colr = [];
      const inf = [];
      const idx = [];
      const [ca, cb] = P.land.map((c) => lin(c));
      const rockC = lin(P.snow ? '#4a5468' : '#4c4a48');
      for (let j = 0; j <= nz; j++) {
        for (let i = 0; i <= nx; i++) {
          const x = -950 + (1900 * i) / nx;
          const z = zShore(x) + 14 - 720 * Math.pow(j / nz, 1.35);
          const y = heightAt(x, z);
          pos.push(x, y, z);
          const slope = Math.hypot(heightAt(x + 6, z) - y, heightAt(x, z - 6) - y) / 6;
          const n = 0.5 + 0.5 * fbm2(noise, x * 0.02, z * 0.02, 3);
          let c = [0, 1, 2].map((q) => lerp(ca[q], cb[q], n));
          const r = smoothstep(0.55, 0.95, slope) * 0.8 + (y < 2.2 ? 0.7 : 0);
          c = c.map((v, q) => lerp(v, rockC[q], clamp(r, 0, 1)));
          colr.push(...c);
          inf.push(1, 0);
          if (i < nx && j < nz) {
            const a = j * (nx + 1) + i;
            idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const land = new THREE.Mesh(g, mat);
      land.frustumCulled = false;
      scene.add(land);
    }

    // -------------------------------------------------------------- the town along the far shore
    const lamps = [];
    const lampC = lin(P.lamp, 5);
    const town = builder();
    const taken = [];
    const free = (x, z, r) => taken.every(([a, b, s]) => (a - x) ** 2 + (b - z) ** 2 > (r + s) ** 2);
    {
      const b = town;
      const winC = lin(P.window[0]);
      const pickC = (l) => lin(small.pick(l), small.range(0.8, 1.05));
      const house = (x, z, w, d, h, ry) => {
        const y = heightAt(x, z) - 1.5;
        const wall = pickC(P.wall);
        const roof = pickC(P.roof);
        b.at(x, y, z, ry);
        b.box(0, h / 2, 0, w, h, d, wall, 2);
        const rh = w * small.range(0.34, 0.5);
        const [e, o] = [w / 2 + 0.6, d / 2 + 0.6];
        // gable end towards the water, or the long side
        b.quad([-e, h - 0.4, o], [0, h + rh, o], [0, h + rh, -o], [-e, h - 0.4, -o], roof);
        b.quad([0, h + rh, o], [e, h - 0.4, o], [e, h - 0.4, -o], [0, h + rh, -o], roof);
        b.quad([-w / 2, h, d / 2], [w / 2, h, d / 2], [0, h + rh - 0.3, d / 2], [0, h + rh - 0.3, d / 2], wall, 2);
        if (small.next() < 0.6) b.box(w * 0.22, h + rh * 0.85, -d * 0.2, 1, 2.6, 1, wall, 2);
        const rows = Math.max(1, Math.floor((h - 1.5) / 3));
        const n = Math.max(2, Math.floor(w / 2.7));
        for (let r = 0; r < rows; r++) {
          for (let i = 0; i < n; i++) {
            const on = small.next() < 0.5;
            const wx = ((i + 0.5) / n - 0.5) * w * 0.88;
            const wy = 2.9 + r * 3;
            b.quad([wx - 0.5, wy - 0.75, d / 2 + 0.05], [wx + 0.5, wy - 0.75, d / 2 + 0.05], [wx + 0.5, wy + 0.75, d / 2 + 0.05], [wx - 0.5, wy + 0.75, d / 2 + 0.05], on ? winC : [0.01, 0.012, 0.02], 0, on ? P.window[1] * small.range(0.5, 1.1) : 0);
          }
        }
        b.home();
      };
      const slope = (x) => (zShore(x + 5) - zShore(x - 5)) / 10;
      const yawAt = (x) => -Math.atan(slope(x)) * 0.9;
      // the church on its knoll
      {
        const [x, z] = [cx - 38, zShore(cx - 38) - 74];
        const y = heightAt(x, z) - 1;
        taken.push([x, z, 17]);
        const wall = lin(P.wall[0]);
        const roof = lin(P.roof[1]);
        b.at(x, y, z, 0.35);
        b.box(0, 5, -8, 11, 10, 20, wall, 2);
        b.quad([-6.2, 9.6, 2.4], [0, 16.5, 2.4], [0, 16.5, -18.6], [-6.2, 9.6, -18.6], roof);
        b.quad([0, 16.5, 2.4], [6.2, 9.6, 2.4], [6.2, 9.6, -18.6], [0, 16.5, -18.6], roof);
        b.box(0, 11, 5, 6.4, 22, 6.4, wall, 2);
        b.box(0, 22.4, 5, 7.2, 0.8, 7.2, wall, 2);
        for (const s of [-1.4, 1.4]) b.box(s, 18.6, 8.25, 1.2, 3.4, 0.1, winC, 0, 2.6);
        b.lathe(0, 0, 5, [[4.3, 22.8], [3.2, 26], [1.5, 34], [0, 42]], 8, roof);
        b.rod([[0, 41, 5], [0, 45, 5]], 0.18, lin('#d8b060'));
        for (const zz of [-3, -8, -13]) for (const s of [-1, 1]) b.box(s * 5.55, 5.4, zz, 0.1, 4.4, 1.5, winC, 0, 1.9);
        b.home();
      }
      for (let row = 0; row < 7; row++) {
        const reach = [240, 220, 190, 150, 110, 70, 45][row];
        let x = cx - reach * (1.15 - row * 0.05);
        while (x < cx + reach) {
          const w = small.range(7, 11);
          x += w + small.range(0.8, row < 2 ? 3.5 : 10);
          const z = zShore(x) - 13 - row * 17 - small.range(-3, 3);
          if (x > 190 || !free(x, z, w * 0.45)) continue;
          taken.push([x, z, w * 0.5]);
          house(x, z, w, small.range(8, 11), small.range(row < 2 ? 6.5 : 5, row < 2 ? 12 : 8.5), yawAt(x) + small.range(-0.12, 0.12));
        }
      }
      // a few farms out on the hills
      for (let i = 0; i < 16; i++) {
        const x = small.range(-420, 420);
        const z = zShore(x) - small.range(40, 220);
        if (!free(x, z, 14)) continue;
        taken.push([x, z, 9]);
        house(x, z, small.range(7, 10), 9, small.range(4.5, 6.5), small.range(-0.4, 0.4));
      }
      // the quay with its lamps
      const wallC = lin(P.snow ? '#8a94a8' : '#7a7068');
      for (let x = cx - 260; x < cx + 260; x += 13) {
        const z0 = zShore(x) + 2;
        const z1 = zShore(x + 13) + 2;
        b.quad([x, -1, z0], [x + 13, -1, z1], [x + 13, 3, z1], [x, 3, z0], wallC, 2);
        b.quad([x, 3, z0], [x + 13, 3, z1], [x + 13, 3, z1 - 12], [x, 3, z0 - 12], wallC, 2);
        lamps.push({ p: [x, 7.4, z0 - 1.2], c: lampC, s: 2.4 });
        b.rod([[x, 3, z0 - 1.2], [x, 7.2, z0 - 1.2]], 0.12, lin('#20242c'), 0, 0, 4);
      }
      // the breakwater and its little light
      const lx = cx + 285;
      const lz = zShore(cx + 250) + 34;
      b.rod([[cx + 240, 0.6, zShore(cx + 240) - 4], [lx, 0.6, lz]], 3.4, lin(P.snow ? '#aab4c8' : '#5a5650'), 0, 0, 7);
      b.lathe(lx, 2, lz, [[2.4, 0], [1.9, 9], [2.6, 9.2], [2.6, 9.9], [1.4, 9.9]], 12, lin('#e8e4dc'));
      b.lathe(lx, 2, lz, [[1.3, 9.9], [1.3, 12]], 10, lin('#ff5a3a'), 0, 3.5);
      b.lathe(lx, 2, lz, [[1.9, 12], [0, 14]], 10, lin('#a83028'));
      lamps.push({ p: [lx, 13, lz], c: lin('#ff4a30', 7), s: 4.5 });
      // the barges
      for (const s of [-1, 0, 1]) {
        const x = s * 112;
        b.box(x, 0.8, BARGE_Z, 26, 2.2, 9, lin('#2a2a30'));
        b.box(x, 2.2, BARGE_Z, 20, 1.2, 5, lin('#1c1c20'));
        for (const q of [-12, 12]) lamps.push({ p: [x + q, 3.4, BARGE_Z + 4], c: lin('#ff3a2a', 4), s: 1.2 });
      }
      const mesh = new THREE.Mesh(b.geometry(), mat);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // -------------------------------------------------------------- trees on the hills
    {
      const b = builder();
      const leaf = lin(P.tree);
      const cap = P.snow ? lin('#c4d2ee') : leaf.map((v) => v * 1.7);
      for (const [y0, y1, r] of [[0.12, 0.55, 0.25], [0.34, 0.78, 0.19], [0.58, 1, 0.12]]) {
        b.lathe(0, 0, 0, [[r, y0], [r * 0.45, lerp(y0, y1, 0.6)], [0, y1]], 5, [leaf, P.snow ? cap : leaf.map((v) => v * 1.3), cap]);
      }
      const n = COARSE ? 1200 : 2300;
      const mesh = new THREE.InstancedMesh(b.geometry(), mat, n);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const c = new THREE.Color();
      let placed = 0;
      for (let i = 0; i < n * 6 && placed < n; i++) {
        const x = small.range(-560, 560);
        const d = 12 + 460 * Math.pow(small.next(), 1.3);
        const z = zShore(x) - d;
        const wood = fbm2(noise, x * 0.011 + 40, z * 0.011, 3) + smoothstep(120, 420, d) * 0.45;
        if (wood < 0.12 + small.next() * 0.25) continue;
        if (!free(x, z, 4)) continue;
        const h = small.range(9, 17);
        m.compose(new THREE.Vector3(x, heightAt(x, z) - h * 0.08, z), q.setFromAxisAngle(up, small.next() * 6.3), new THREE.Vector3(h * 0.9, h, h * 0.9));
        mesh.setMatrixAt(placed, m);
        mesh.setColorAt(placed, c.setScalar(small.range(0.7, 1.25)));
        placed++;
      }
      mesh.count = placed;
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // -------------------------------------------------------------- the jetty and two people on it
    const J = { x: -4.6, z: 25.5, yaw: 0.42, y: 1.25 };
    {
      const b = builder();
      const at = (x = 0, y = 0, z = 0, ry = 0) => {
        const c = Math.cos(J.yaw), s = Math.sin(J.yaw);
        b.at(J.x + x * c + z * s, J.y + y, J.z - x * s + z * c, J.yaw + ry);
      };
      const snowC = lin('#dfe8fa');
      for (let i = 0; i < 74; i++) {
        at(small.range(-0.03, 0.03), small.range(-0.012, 0.012), i * 0.245 + 0.1);
        const k = small.range(0.6, 1.1);
        b.box(0, 0, 0, 2.5, 0.07, 0.215, lin('#7a6048', k));
        if (P.snow) for (const s of [-1, 1]) b.box(s * small.range(0.78, 0.9), 0.05, 0, small.range(0.5, 0.75), small.range(0.04, 0.08), 0.25, snowC);
      }
      for (let i = 0; i < 7; i++) {
        for (const s of [-1, 1]) {
          at(s * 1.22, 0, 0.35 + i * 2.9);
          const h = i === 0 ? 0.95 : 0.55 + small.range(-0.08, 0.1);
          b.lathe(0, 0, 0, [[0.13, -2.4], [0.12, h], [0.08, h + 0.05], [0, h + 0.05]], 9, lin('#5a4636'));
          if (P.snow) b.lathe(0, 0, 0, [[0.14, h], [0.13, h + 0.08], [0, h + 0.14]], 9, snowC);
        }
      }
      // rope between the posts of the far side
      for (const s of [-1, 1]) {
        for (let i = 1; i < 6; i++) {
          at(0, 0, 0);
          const z0 = 0.35 + i * 2.9;
          b.rod(Array.from({ length: 8 }, (_, q) => [s * 1.22, 0.5 - 0.28 * Math.sin((q / 7) * Math.PI), z0 + (q / 7) * 2.9]), 0.022, lin('#9a8258'), 0, 0, 4);
        }
      }
      // the lantern
      at(0.95, 0.04, 0.55);
      b.box(0, 0.02, 0, 0.2, 0.04, 0.2, lin('#2a2420'));
      b.box(0, 0.17, 0, 0.13, 0.24, 0.13, lin('#ffb060'), 0, 6);
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.rod([[x * 0.085, 0.03, z * 0.085], [x * 0.085, 0.31, z * 0.085]], 0.011, lin('#2a2420'), 0, 0, 4);
      b.lathe(0, 0, 0, [[0.14, 0.31], [0.05, 0.4], [0, 0.4]], 4, lin('#2a2420'));
      b.rod([[-0.05, 0.38, 0], [0, 0.5, 0], [0.05, 0.38, 0]], 0.009, lin('#2a2420'), 0, 0, 4);

      // two people sitting on the end, backs to us, legs over the water; one leans on the other
      const sit = (x, coat, hair, lean, tall, long) => {
        at(x, 0.05, 0.26, 0);
        const c = Math.cos(J.yaw), s = Math.sin(J.yaw);
        const wx = J.x + x * c + 0.26 * s;
        const wz = J.z - x * s + 0.26 * c;
        b.at(wx, J.y + 0.05, wz, J.yaw, 0.06, lean);
        const C = lin(coat);
        b.lathe(0, 0, 0, [[0, -0.02], [0.2, 0.0], [0.205, 0.1], [0.165, 0.28], [0.19 , 0.46 * tall], [0.15, 0.55 * tall], [0.06, 0.6 * tall], [0, 0.61 * tall]], 14, C);
        for (const q of [-1, 1]) {
          b.rod([[q * 0.17, 0.5 * tall, 0], [q * 0.25, 0.28, 0.02], [q * 0.2, 0.06, q * lean > 0 ? -0.12 : 0.1]], 0.052, C, 0, 0, 7);
          b.rod([[q * 0.09, 0.05, -0.05], [q * 0.1, 0.07, -0.42], [q * 0.1, -0.34, -0.47]], 0.075, lin('#20242e'), 0, 0, 7);
        }
        b.at(wx, J.y + 0.05, wz, J.yaw, -0.12, lean * 2.1);
        const o = 0.6 * tall;
        const skin = lin('#b98a6c');
        b.rod([[0, o - 0.05, 0.02], [0, o + 0.08, 0.03]], 0.045, skin, 0, 0, 7);
        b.lathe(0, o + 0.02, 0.02, [[0, 0.02], [0.07, 0.05], [0.1, 0.13], [0.092, 0.2], [0.05, 0.25], [0, 0.26]], 12, skin);
        const H = lin(hair);
        b.lathe(0, o + 0.02, 0.035, [[0.085, 0.05], [0.112, 0.13], [0.104, 0.21], [0.06, 0.27], [0, 0.285]], 12, H, 0, 0, Math.PI * 1.4, Math.PI * 1.5 - Math.PI * 0.7);
        if (long) b.lathe(0, o - 0.2, 0.06, [[0, 0.02], [0.07, 0.06], [0.1, 0.2], [0.1, 0.32], [0.06, 0.4]], 10, H);
        else if (P.snow) {
          b.lathe(0, o + 0.02, 0.03, [[0.118, 0.13], [0.115, 0.21], [0.06, 0.29], [0, 0.31]], 12, lin('#b83a3a'));
          b.lathe(0, o + 0.02, 0.03, [[0, 0.3], [0.035, 0.32], [0, 0.36]], 8, lin('#f0e8e0'));
        }
        if (P.snow) b.lathe(0, o - 0.06, 0.02, [[0.1, 0], [0.115, 0.05], [0.09, 0.1]], 10, lin(long ? '#e0b048' : '#c8d0e0'));
      };
      sit(-0.33, '#38507a', '#1c1614', -0.07, 1.06, false);
      sit(0.12, '#a84a42', '#3a2218', 0.13, 0.98, true);
      const mesh = new THREE.Mesh(b.geometry(), mat);
      mesh.frustumCulled = false;
      scene.add(mesh);
      const c = Math.cos(J.yaw), s = Math.sin(J.yaw);
      const L = [J.x + 0.95 * c + 0.55 * s, J.y + 0.3, J.z - 0.95 * s + 0.55 * c];
      shared.uLantern.value.set(...L);
      lamps.push({ p: L, c: lin('#ff9a40', 2.2), s: 1.0 });
    }

    // -------------------------------------------------------------- boats out to watch
    {
      const b = builder();
      const boat = (L, hull, mast) => {
        const ribs = 11;
        const wide = (q) => 0.21 * L * Math.pow(Math.sin(Math.PI * Math.min(0.5, 0.2 + q * 0.4)), 0.7) * (q > 0.4 ? Math.sqrt(Math.max(0, 1 - ((q - 0.4) / 0.6) ** 2)) : 1);
        const top = (q) => (0.13 + 0.07 * (q * 2 - 0.8) ** 2) * L;
        const z = (q) => (0.5 - q) * L;
        for (let i = 0; i < ribs; i++) {
          const [q0, q1] = [i / ribs, (i + 1) / ribs];
          for (const s of [-1, 1]) {
            const p = (q, u) => [s * wide(q) * (u ? 1 : 0.66), u ? top(q) : -0.05 * L, z(q)];
            const f = [p(q0, 0), p(q1, 0), p(q1, 1), p(q0, 1)];
            b.quad(...(s > 0 ? f : [f[1], f[0], f[3], f[2]]), hull);
            b.rod([p(q0, 1), p(q1, 1)], 0.012 * L, lin('#e0c8a0'), 0, 0, 4);
          }
          b.quad([-wide(q0) * 0.9, top(q0) * 0.55, z(q0)], [wide(q0) * 0.9, top(q0) * 0.55, z(q0)], [wide(q1) * 0.9, top(q1) * 0.55, z(q1)], [-wide(q1) * 0.9, top(q1) * 0.55, z(q1)], lin('#6a5038'));
        }
        b.quad([-wide(0) * 0.66, -0.05 * L, z(0)], [wide(0) * 0.66, -0.05 * L, z(0)], [wide(0), top(0), z(0)], [-wide(0), top(0), z(0)], hull);
        const who = (x, zz, c) => {
          b.lathe(x, top(0.4) * 0.6, zz, [[0, 0], [0.24, 0.02], [0.2, 0.3], [0.21, 0.62], [0.08, 0.78], [0, 0.8]], 9, lin(c));
          b.lathe(x, top(0.4) * 0.6 + 0.76, zz, [[0, 0], [0.1, 0.05], [0.12, 0.15], [0.08, 0.26], [0, 0.28]], 8, lin('#4a3024'));
        };
        if (mast) {
          b.rod([[0, 0.1 * L, -0.08 * L], [0, 1.15 * L, -0.08 * L]], 0.009 * L, lin('#c8a878'), 0, 0, 5);
          b.rod([[0, 0.27 * L, -0.07 * L], [0, 0.25 * L, 0.42 * L]], 0.024 * L, lin('#e8dcc8'), 0, 0, 6);
          for (const e of [[0, top(1), z(0.99)], [0, top(0), z(0)], [0.2 * L, top(0.5), 0], [-0.2 * L, top(0.5), 0]]) b.rod([[0, 1.13 * L, -0.08 * L], e], 0.0025 * L, lin('#b8b0a0'), 0, 0, 3);
          b.box(0, 0.17 * L, 0.1 * L, 0.2 * L, 0.12 * L, 0.3 * L, lin('#e8e0d0'));
          for (const s of [-1, 1]) for (const q of [0.02, 0.16]) b.box(s * 0.101 * L, 0.185 * L, q * L, 0.01, 0.045 * L, 0.07 * L, lin(P.window[0]), 0, 3);
          who(0.05 * L, 0.33 * L, '#3a4a6a');
        } else {
          who(-0.2, 0.05 * L, '#7a3a3a');
          who(0.24, 0.1 * L, '#3a5a6a');
          who(0, -0.2 * L, '#6a6a4a');
          b.box(0, top(0.9) + 0.18, z(0.94), 0.14, 0.24, 0.14, lin('#ffb060'), 0, 6);
        }
      };
      const berths = [
        // x, z, length, mast, hull
        [8.5, -4, 4.6, 0, '#b8443a'], [17, -34, 8.5, 1, '#e8e8ec'], [-13, -52, 4.8, 0, '#3a6a8a'], [36, -78, 9.5, 1, '#2a4a78'],
        [1.5, -96, 5, 0, '#d8b868'], [-44, -110, 9.5, 1, '#e8e8ec'], [58, -140, 5, 0, '#4a7a5a'], [-22, -170, 10, 1, '#8a3038'], [22, -200, 5, 0, '#e8e0d0'], [-80, -190, 10, 1, '#e8e8ec'], [96, -210, 10, 1, '#3a4a68'],
      ];
      for (const [x, z, L, mast, hull] of berths) {
        const one = builder();
        Object.assign(b, one);
        boat(L, lin(hull), mast);
        const g = b.geometry();
        const mesh = new THREE.Mesh(g, mat);
        const lamp = mast ? { p: [0, 1.18 * L, -0.08 * L], c: lin('#fff0d8', 4), s: 0.9 } : { p: [0, 0.19 * L + 0.2, -0.44 * L], c: lin('#ffa04a', 4), s: 1.5 };
        mesh.add(lampPoints(atmo, shared, [lamp]));
        mesh.position.set(x + small.range(-2, 2), 0, z);
        mesh.rotation.order = 'YXZ';
        const yaw = small.range(-1.1, 1.1) + (small.next() < 0.5 ? Math.PI : 0) * 0;
        const s = small.next() * 6;
        scene.add(mesh);
        addUpdater((t) => {
          mesh.position.y = Math.sin(t * 0.7 + s) * 0.05;
          mesh.rotation.set(Math.sin(t * 0.6 + s * 2) * 0.014, yaw + Math.sin(t * 0.08 + s) * 0.08, Math.sin(t * 0.8 + s) * 0.03);
        });
      }
    }
    scene.add(lampPoints(atmo, shared, lamps));

    scene.add(sparksMesh(atmo, shared, small, COARSE ? 150 : 250, COARSE ? 6 : 8));
    scene.add(smokeMesh(atmo, shared, small, COARSE ? 5 : 8));
    scene.add(glowMesh(shared));

    if (P.snow) {
      const flakes = createParticles({ rng: small, count: COARSE ? 400 : 800, box: [40, 22, 40], color: ['#dfe8ff', 0.5], size: 0.05, velocity: [0.3, -0.7, 0.1], sway: 0.4, opacity: 0.6 });
      scene.add(flakes.object);
      addUpdater(flakes.update);
    }

    // -------------------------------------------------------------- water
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const water = new Reflector(new THREE.PlaneGeometry(6000, 6000), {
      shader: WaterShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.003,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.uDeep = { value: V3(lin(P.water)) };
    water.rotation.x = -Math.PI / 2;
    scene.add(water);

    show(0);
    const drift = rng.range(0, 6);
    return {
      post: { exposure: P.exposure, bloom: P.bloom, vignette: 0.36, grade: P.grade },
      cameraAt(t, pos, target) {
        const wide = clamp((camera.aspect - 0.5) / 1.2, 0, 1);
        const sway = Math.sin(t * 0.045 + drift);
        pos.set(lerp(-2.6, 0.6, wide) + sway * lerp(0.5, 1.6, wide), 3.7 + Math.sin(t * 0.031 + drift) * 0.35, lerp(41.5, 41.5, wide) + Math.cos(t * 0.037) * 0.8);
        target.set(lerp(-4, 0, wide) + sway * 9, lerp(76, 79, wide), BARGE_Z);
      },
    };
  },
};
