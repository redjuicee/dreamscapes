import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A ship in a bottle on a windowsill. One unit is about a centimetre.
//
// The bottle lies along x with its middle at the origin. What is inside it (a rolling sea, the ship,
// an islet with a lighthouse, clouds) is drawn into a texture first; the glass then looks that
// texture up, bent by its own curve, and lays its reflections of the room on top. The room itself is
// a formula: a soft window behind the sill, so that glass, brass and varnish can all mirror it.

const R = 10; // outside of the bottle
const WALL = 0.62; // thickness of the glass
const TABLE = -12.2;
const LEVEL = -3.4; // the sea, at rest
const BACK = -70; // the wall with the window

// outside of the bottle: [x, radius]
const PROFILE = [
  [-17.9, 0], [-18.0, 5.5], [-17.85, 7.6], [-17.3, 9.0], [-16.3, 9.75], [-15, 10], [-8, 10], [0, 10], [8, 10], [13, 9.98], [15, 9.75], [16.8, 9.1], [18.4, 8.0],
  [19.8, 6.6], [21, 5.35], [22.2, 4.5], [23.6, 4.05], [25.5, 3.9], [28.6, 3.85], [28.9, 4.5], [29.4, 4.85], [30.4, 4.85], [30.9, 4.5], [31, 3.2],
];
function radiusAt(x, inset = 0) {
  if (x <= -18 + inset || x >= 31) return 0;
  let i = 1;
  while (i < PROFILE.length - 2 && x > PROFILE[i + 1][0]) i++;
  const [x0, r0] = PROFILE[i];
  const [x1, r1] = PROFILE[i + 1];
  const t = clamp((x - x0) / Math.max(x1 - x0, 1e-3), 0, 1);
  return Math.max(0, lerp(r0, r1, t) - inset);
}

const MOODS = {
  evening: {
    sun: [17, 23], sunColor: ['#ffa860', 4.6], hemi: [['#a9a0b4', 0.55], ['#8a5c38', 0.42]], lamp: ['#ffb066', 0],
    out: { low: ['#ffb574', 1.15], high: ['#8a86b4', 0.72], sea: ['#7a5a66', 0.75], land: ['#3a2430', 0.35], lights: 0.0 },
    wall: ['#6d4630', 0.2], frame: ['#7a5238', 0.3], curtain: ['#ffcf9c', 0.62], fill: ['#ffd9b0', 1.5], beams: 1,
    sea: { shallow: ['#3aa79c', 0.66], deep: ['#04394a', 0.75], foam: ['#fff0dc', 1.0] }, wave: 1, air: ['#ffc48a', 0.34], cloud: ['#b48f98', 0.62],
    glass: ['#dff2e2', 1], lights: 0.55, beam: 0.14, flash: 0,
    post: { exposure: 0.95, bloom: [0.34, 0.6, 0.95], vignette: 0.42, grade: { contrast: 1.05, saturation: 1.06, lift: '#0a0508', gain: '#fffaf0' } },
  },
  morning: {
    sun: [-34, 30], sunColor: ['#ffecc8', 3.4], hemi: [['#a9cdf0', 0.75], ['#8a7660', 0.42]], lamp: ['#ffb066', 0],
    out: { low: ['#cfe6fa', 0.82], high: ['#4f98dc', 0.8], sea: ['#3f8fb4', 0.85], land: ['#5f8f5a', 0.6], lights: 0.0 },
    wall: ['#cfd6d8', 0.34], frame: ['#f4f4f0', 0.55], curtain: ['#ffffff', 0.9], fill: ['#e2f0ff', 0.9], beams: 0.7,
    sea: { shallow: ['#38c8cf', 0.9], deep: ['#05457a', 0.8], foam: ['#ffffff', 1.05] }, wave: 0.8, air: ['#cfe8ff', 0.3], cloud: ['#c6d4e6', 0.85],
    glass: ['#dcf3ea', 1], lights: 0.0, beam: 0, flash: 0,
    post: { exposure: 0.8, bloom: [0.16, 0.5, 1.0], vignette: 0.3, grade: { contrast: 1.12, saturation: 1.16, lift: '#000204', gain: '#ffffff' } },
  },
  storm: {
    sun: [-24, 34], sunColor: ['#8fb0c8', 1.25], hemi: [['#6f8a9c', 0.42], ['#4a3626', 0.3]], lamp: ['#ff9a48', 1.5],
    out: { low: ['#8398a6', 0.6], high: ['#4a5c6c', 0.42], sea: ['#3a4a54', 0.35], land: ['#141c22', 0.3], lights: 0.35 },
    wall: ['#6a4c38', 0.12], frame: ['#4a3a30', 0.16], curtain: ['#8fa0a8', 0.2], fill: ['#ffb468', 1.5], beams: 0.15,
    sea: { shallow: ['#3f8f86', 0.6], deep: ['#06222c', 0.6], foam: ['#dfeef0', 0.85] }, wave: 2.3, air: ['#6f8894', 0.3], cloud: ['#3d4a56', 0.5],
    glass: ['#d4ebe0', 1], lights: 1, beam: 0.5, flash: 1,
    post: { exposure: 1.2, bloom: [0.42, 0.6, 0.85], vignette: 0.45, grade: { contrast: 1.06, saturation: 1.02, lift: '#050a10', gain: '#fdf8f2' } },
  },
  moonlit: {
    sun: [22, 34], sunColor: ['#a8c6ff', 2.3], hemi: [['#5a74b8', 0.6], ['#3a3a52', 0.5]], lamp: ['#ffb066', 0.4],
    out: { low: ['#38528c', 0.62], high: ['#101c48', 0.5], sea: ['#1c2c58', 0.4], land: ['#070b18', 0.3], lights: 0.6 },
    wall: ['#2a3050', 0.1], frame: ['#20263e', 0.16], curtain: ['#7f98d0', 0.2], fill: ['#7fa0ff', 0.5], beams: 0.35,
    sea: { shallow: ['#2fd0d8', 0.62], deep: ['#03184a', 0.55], foam: ['#a8fff2', 1.15] }, wave: 0.7, air: ['#4f78d0', 0.34], cloud: ['#3c5090', 0.5],
    glass: ['#dcebf6', 1], lights: 1.25, beam: 0.6, flash: 0,
    post: { exposure: 1.25, bloom: [0.55, 0.65, 0.75], vignette: 0.45, grade: { contrast: 1.05, saturation: 1.08, lift: '#03050e', gain: '#ffffff' } },
  },
};

// ---------------------------------------------------------------------------------------------
// Waves: the same sum in JS (to float the ship) and in the shaders

const WAVES = [
  [0.95, 0.31, 9.5, 0.3, 0.2],
  [0.6, 0.8, 6.1, 0.17, 1.7],
  [0.86, -0.51, 4.1, 0.1, 4.0],
  [-0.3, 0.95, 2.7, 0.05, 2.6],
].map(([x, z, len, amp, ph]) => {
  const k = (Math.PI * 2) / len;
  return { x: x * k, z: z * k, amp, w: Math.sqrt(k * 3.2), ph };
});
const waveJs = (x, z, t, amp) => WAVES.reduce((s, w) => s + amp * w.amp * Math.sin(w.x * x + w.z * z - w.w * t + w.ph), LEVEL);
const f = (v) => v.toFixed(5);
const WAVE_GLSL = /* glsl */ `
  uniform float uWave;
  float waveAt(vec2 p, float t) {
    float s = ${f(LEVEL)};
    ${WAVES.map((w) => `s += uWave * ${f(w.amp)} * sin(${f(w.x)} * p.x + ${f(w.z)} * p.y - ${f(w.w)} * t + ${f(w.ph)});`).join('\n    ')}
    return s;
  }
  vec2 waveSlope(vec2 p, float t) {
    vec2 g = vec2(0.0);
    ${WAVES.map((w) => `g += uWave * ${f(w.amp)} * vec2(${f(w.x)}, ${f(w.z)}) * cos(${f(w.x)} * p.x + ${f(w.z)} * p.y - ${f(w.w)} * t + ${f(w.ph)});`).join('\n    ')}
    return g;
  }`;

// The room as a formula. blur is in units on the wall: large for matt things, small for glass.
const ROOM_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uOutLow;
  uniform vec3 uOutHigh;
  uniform vec3 uOutSea;
  uniform vec3 uOutLand;
  uniform float uOutLights;
  uniform vec3 uWall;
  uniform vec3 uFrame;
  uniform vec3 uCurtain;
  uniform vec3 uFill;
  uniform float uFlash;
  float sq(float x) { return x * x; }
  float band(float a, float b, float s, float x) { return smoothstep(a - s, a + s, x) * (1.0 - smoothstep(b - s, b + s, x)); }

  vec3 outsideAt(vec2 p, float blur) {
    float h = p.y - 6.0;
    vec3 sky = mix(uOutLow, uOutHigh, smoothstep(0.0, 1.0, clamp(h / 74.0, 0.0, 1.0)));
    // where the light stands behind the pane
    vec2 sunAt = uSunDir.xy * (${(-BACK).toFixed(1)} / max(-uSunDir.z, 0.2)) + vec2(0.0, 2.0);
    float d = length((p - sunAt) * vec2(1.0, 1.15));
    sky += uSunColor * (0.34 * exp(-d * d / 340.0) + 0.13 * exp(-d / 34.0));
    // soft banks of cloud
    float c = dsNoise(p * vec2(0.035, 0.09) + vec2(uTime * 0.01, 3.0)) * 0.6 + dsNoise(p * vec2(0.08, 0.2) + 9.0) * 0.4;
    sky = mix(sky, sky * 0.8 + uSunColor * 0.07, smoothstep(0.4, 0.75, c) * smoothstep(2.0, 24.0, h) * 0.75);
    vec3 sea = uOutSea * (0.75 + 0.4 * dsNoise(vec2(p.x * 0.05, p.y * 0.6)));
    sea += uSunColor * 0.32 * exp(-abs(p.x - sunAt.x) / 15.0) * (0.5 + 0.8 * dsNoise(vec2(p.x * 0.2 + uTime * 0.15, p.y * 1.4)));
    vec3 c0 = mix(sea, sky, smoothstep(-blur * 0.7, blur * 0.7, h));
    // two headlands
    float land = 5.5 + 11.0 * smoothstep(-6.0, -70.0, p.x) + 5.0 * dsNoise(vec2(p.x * 0.07, 2.0));
    c0 = mix(c0, mix(uOutLand, uOutLow, 0.28), (1.0 - smoothstep(land - 1.8, land + 1.8, h + 2.0)) * smoothstep(8.0, -14.0, p.x) * smoothstep(-6.0, -1.0, h));
    if (uOutLights > 0.0) {
      // lamps of a harbour, out of focus
      vec2 q = p / 6.2;
      vec2 id = floor(q);
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
        vec2 g = id + vec2(float(i), float(j));
        float r = dsHash12(g + 3.1);
        vec2 at = g + 0.5 + 0.7 * (vec2(dsHash12(g + 11.0), dsHash12(g + 27.0)) - 0.5);
        float keep = step(r, 0.55) * smoothstep(1.7, 0.4, abs(at.y - 1.0));
        float e = length(q - at);
        float rad = 0.27 + 0.16 * dsHash12(g + 5.0);
        float disc = (1.0 - smoothstep(rad - 0.05, rad, e)) * (0.65 + 0.6 * smoothstep(rad * 0.5, rad, e));
        vec3 tint = mix(vec3(1.0, 0.55, 0.2), vec3(0.75, 0.85, 1.0), step(0.72, dsHash12(g + 8.0)));
        c0 += tint * disc * keep * uOutLights * (0.85 + 0.15 * sin(uTime * 1.3 + r * 40.0));
      }
    }
    return c0;
  }

  vec3 windowWall(vec2 p, float blur) {
    float inside = band(-60.0, 46.0, blur, p.x) * band(-13.0, 76.0, blur, p.y);
    vec3 col = uWall * (0.7 + 0.3 * smoothstep(80.0, 0.0, p.y));
    if (inside > 0.001) {
      vec3 v = outsideAt(p, max(blur, 1.0));
      float bars = 0.0;
      bars = max(bars, band(-26.8, -23.2, blur * 0.8, p.x));
      bars = max(bars, band(11.2, 14.8, blur * 0.8, p.x));
      bars = max(bars, band(29.0, 32.2, blur * 0.8, p.y));
      v = mix(v, uFrame * (0.9 + 0.5 * dsNoise(p * 0.1)) + uOutLow * 0.05, bars * 0.94);
      col = mix(col, v, inside);
    }
    // thin curtains, drawn aside, that let the light through
    float sway = 1.6 * sin(uTime * 0.3 + p.y * 0.03);
    float edgeL = -44.0 + 7.0 * smoothstep(70.0, -10.0, p.y) * 0.0 + sway + 9.0 * exp(-sq(max((p.y + 2.0) / 60.0, 0.0)) * 1.5) * -0.8;
    float edgeR = 35.0 + sway * 0.7 + 6.0 * exp(-sq(max((p.y + 2.0) / 60.0, 0.0)) * 1.5);
    float cur = max(1.0 - smoothstep(edgeL - blur, edgeL + blur, p.x), smoothstep(edgeR - blur, edgeR + blur, p.x)) * step(-90.0, p.x);
    if (cur > 0.001) {
      float fold = 0.5 + 0.5 * sin(p.x * 0.85 + 1.4 * sin(p.y * 0.02 + p.x * 0.1) + sway * 0.4);
      float lit = 0.35 + 0.65 * band(-58.0, 44.0, 8.0, p.x);
      vec3 cl = uCurtain * (0.42 + 0.75 * fold * fold) * lit * (uOutLow * 0.45 + uOutHigh * 0.2 + uSunColor * 0.06 * smoothstep(-40.0, 60.0, p.x * sign(uSunDir.x)));
      col = mix(col, cl, cur * 0.93);
    }
    return col;
  }

  vec3 roomAt(vec3 ro, vec3 rd, float blur) {
    vec3 d = vec3(abs(rd.x) < 1e-4 ? 1e-4 : rd.x, abs(rd.y) < 1e-4 ? 1e-4 : rd.y, abs(rd.z) < 1e-4 ? 1e-4 : rd.z);
    vec3 t = (mix(vec3(-130.0, ${TABLE.toFixed(1)}, ${BACK.toFixed(1)}), vec3(130.0, 96.0, 140.0), step(0.0, d)) - ro) / d;
    float k = max(min(t.x, min(t.y, t.z)), 0.0);
    vec3 p = ro + d * k;
    vec3 warm = uWall * 0.8;
    if (t.z <= t.x && t.z <= t.y) {
      if (d.z < 0.0) return windowWall(p.xy, blur);
      // the window behind you, which the glass shows as a bright pane with a cross in it
      float b = max(blur, 1.2);
      float pane = band(-74.0, -18.0, b, p.x) * band(14.0, 84.0, b, p.y);
      pane *= 1.0 - 0.9 * max(band(-48.0, -44.0, b, p.x), band(46.0, 50.0, b, p.y));
      return warm * 0.5 + uFill * pane;
    }
    if (t.y <= t.x) {
      if (d.y > 0.0) return uWall * 1.1 + uOutLow * 0.04 * smoothstep(60.0, -70.0, p.z);
      return mix(vec3(0.05, 0.026, 0.013), uOutLow * 0.13, smoothstep(30.0, -60.0, p.z));
    }
    return warm * (0.6 + 0.4 * smoothstep(60.0, -60.0, p.z));
  }`;

const LIGHT_GLSL = /* glsl */ `
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform vec3 uHemiUp;
  uniform vec3 uHemiDown;
  uniform vec3 uLamp;
  float shadowAt(vec3 P, vec3 N, float spread) {
    vec4 s = uShadowMatrix * vec4(P + N * 0.09, 1.0);
    vec3 q = s.xyz * 0.5 + 0.5;
    if (q.x < 0.01 || q.x > 0.99 || q.y < 0.01 || q.y > 0.99 || q.z > 0.999) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 6; i++) {
      float a = turn + float(i) * 2.4;
      vec2 o = vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * spread;
      lit += step(q.z - 0.0012, texture2D(uShadowMap, q.xy + o).r);
    }
    return lit / 6.0;
  }
  vec3 lampAt(vec3 P, vec3 N) {
    vec3 L = vec3(-46.0, 26.0, 38.0) - P;
    float d2 = max(dot(L, L), 1.0);
    return uLamp * max(dot(N, L * inversesqrt(d2)), 0.0) * 1800.0 / (d2 + 600.0);
  }`;

// ---------------------------------------------------------------------------------------------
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

const K = { paint: 0, wood: 1, cloth: 2, brass: 3, rope: 4, rock: 5, glow: 6, flag: 7, cork: 8, wax: 9 };

// ---------------------------------------------------------------------------------------------
// The ship, bow towards +x, waterline at y = 0

function buildShip(rng, dress) {
  const m = mesher();
  const L = 14.2;
  const beam = 2.05;
  const plank = lin('#5a2f17');
  const dark = lin('#22130c');
  const gold = lin('#e0a43a');
  const deckC = lin('#b98a55');
  const spar = lin('#8a5a30');
  const xs = (s) => (s - 0.46) * L;
  const half = (s) => beam * Math.pow(clamp(1 - Math.pow(Math.max((s - 0.42) / 0.6, 0), 2.6), 0, 1), 0.62) * (0.8 + 0.2 * smoothstep(0, 0.3, s));
  const sheer = (s) => 1.15 + 1.25 * Math.pow(1 - s, 3) + 0.95 * Math.pow(s, 3.2);
  const keel = (s) => -1.7 + 1.5 * Math.pow(s, 7) + 0.7 * Math.pow(1 - s, 6);
  const hull = (side) => (s, v) => {
    const y = lerp(keel(s), sheer(s), v);
    const rake = 1.0 * Math.pow(s, 6) * v - 0.5 * Math.pow(1 - s, 8) * v;
    // full amidships, tucked in towards the keel, and a slight tumblehome above
    const full = Math.pow(Math.sin(Math.min(v * 1.9, 1.571)), 0.6 + 0.9 * Math.pow(Math.abs(s - 0.45) * 1.6, 2));
    return [xs(s) + rake, y, side * half(s) * full * (1 - 0.1 * smoothstep(0.65, 1, v))];
  };
  const hullColour = (s, v) => {
    if (v < 0.42) return mix3(lin('#7c3a20'), lin('#3f7f6c'), 0.55 + 0.3 * Math.sin(s * 40) * Math.sin(v * 50));
    if (v < 0.47) return lin('#efe2c4');
    if (v > 0.93) return gold;
    if (v > 0.66 && v < 0.78) return dress.stripe;
    return plank;
  };
  for (const side of [1, -1]) {
    m.grid(56, 30, side > 0 ? hull(1) : (s, v) => hull(-1)(1 - s, v), side > 0 ? hullColour : (s, v) => hullColour(1 - s, v), K.wood);
    // wales and rail
    for (const v of [0.6, 0.86]) for (let i = 0; i < 24; i++) m.rod(hull(side * 1.015)(i / 24.6, v), hull(side * 1.015)((i + 1) / 24.6, v), 0.05, 0.05, v > 0.8 ? gold : dark, v > 0.8 ? K.brass : K.wood, 4);
    // gun ports, lids open
    for (let i = 0; i < 8; i++) {
      const s = 0.2 + i * 0.082;
      const [x, y, z] = hull(side)(s, 0.72);
      m.box(x, y, z, 0.36, 0.32, 0.1, dark, K.paint);
      m.box(x, y + 0.27, z + side * 0.13, 0.4, 0.05, 0.3, dress.trim, K.paint);
      m.rod([x, y - 0.02, z], [x, y, z + side * 0.42], 0.07, 0.07, lin('#1a1a1c'), K.brass, 6);
    }
  }
  // stern: a flat transom with a row of lit windows and a gilded frame
  m.grid(10, 12, (u, v) => { const p = hull(1)(0, v); return [p[0], p[1], p[2] * (1 - 2 * u)]; }, (u, v) => (v > 0.9 ? gold : v < 0.42 ? lin('#3f7f6c') : plank), K.wood);
  for (const [y, n] of [[1.75, 5], [1.05, 5]]) {
    for (let i = 0; i < n; i++) m.box(xs(0) - 0.42, y, (i - (n - 1) / 2) * 0.55, 0.12, 0.42, 0.34, lin('#ffb45a'), K.glow, 1);
    m.box(xs(0) - 0.42, y - 0.32, 0, 0.16, 0.08, 2.9, gold, K.brass);
  }
  // decks
  m.grid(40, 6, (s, v) => [xs(s) * 0.995, sheer(s) - 0.42, half(s) * 0.93 * (1 - 2 * v)], deckC, K.wood);
  m.box(xs(0.1), sheer(0.1) - 0.05, 0, L * 0.17, 0.5, 2.7, plank, K.wood);
  m.box(xs(0.1), sheer(0.1) + 0.22, 0, L * 0.18, 0.07, 2.95, deckC, K.wood);
  m.box(xs(0.88), sheer(0.88) - 0.22, 0, L * 0.12, 0.36, 1.9, plank, K.wood);
  for (const s of [0.36, 0.52, 0.68]) m.box(xs(s), sheer(s) - 0.28, 0, 0.9, 0.3, 0.9, dark, K.wood);
  // two boats on chocks
  for (const z of [-0.75, 0.75]) m.grid(10, 8, (u, v) => { const a = v * Math.PI; const w = 0.34 * Math.sin(u * Math.PI); return [xs(0.44) + (u - 0.5) * 2.1, sheer(0.5) + 0.18 - 0.36 * Math.sin(a) * Math.sqrt(Math.sin(u * Math.PI) + 0.01), z + Math.cos(a) * w]; }, lin('#f3ead6'), K.paint);
  // rails with posts
  for (const side of [1, -1]) {
    for (let i = 0; i < 30; i++) {
      const s = 0.01 + (i / 30) * 0.95;
      const [x, y, z] = hull(side)(s, 1);
      const [x2, y2, z2] = hull(side)(0.01 + ((i + 1) / 30) * 0.95, 1);
      m.rod([x, y, z], [x, y + 0.34, z], 0.028, 0.028, gold, K.brass, 4);
      m.rod([x, y + 0.34, z], [x2, y2 + 0.34, z2], 0.036, 0.036, dark, K.wood, 4);
    }
  }
  // the wheel, and three lanterns at the stern
  m.at(xs(0.17), sheer(0.17) + 0.55, 0, 0, Math.PI / 2, 0).add(new THREE.TorusGeometry(0.3, 0.04, 5, 14), gold, K.brass).at();
  for (const z of [-0.95, 0, 0.95]) {
    m.rod([xs(0) - 0.5, 2.3, z], [xs(0) - 0.65, 2.95, z], 0.04, 0.04, gold, K.brass);
    m.at(xs(0) - 0.65, 3.12, z).add(new THREE.SphereGeometry(0.17, 8, 6), lin('#ffc070'), K.glow, 1.8).at();
  }
  // bowsprit and a gilded scroll below it
  const tip = [xs(1) + 4.4, 4.25, 0];
  m.rod([xs(0.86), 1.55, 0], tip, 0.17, 0.06, spar, K.wood, 7);
  m.at(xs(1) + 1.05, 1.5, 0, 0, 0, 0.5).add(new THREE.SphereGeometry(0.34, 10, 8).scale(1.7, 1, 0.7), gold, K.brass).at();

  // masts, yards and sails
  const brace = -0.66;
  const yard = [Math.sin(brace), 0, Math.cos(brace)];
  const wind = [Math.cos(brace), 0, -Math.sin(brace)];
  const masts = [
    { s: 0.73, top: 10.6, rake: 0.0, sails: [[2.0, 4.55, 3.5, 3.1], [4.75, 7.0, 3.05, 2.45], [7.15, 8.7, 2.4, 1.85], [8.82, 9.95, 1.8, 1.35]] },
    { s: 0.44, top: 11.5, rake: -0.03, sails: [[2.1, 5.0, 3.8, 3.4], [5.2, 7.65, 3.35, 2.7], [7.8, 9.5, 2.65, 2.0], [9.62, 10.85, 1.95, 1.45]] },
    { s: 0.17, top: 9.4, rake: -0.06, sails: [[4.5, 6.35, 2.6, 2.1], [6.5, 7.9, 2.05, 1.55], [8.0, 8.95, 1.5, 1.15]] },
  ];
  const canvas = (tone) => mix3(dress.sail, mix3(dress.sail, lin('#d8a873'), 0.35), tone);
  const line = lin('#33241a');
  const heads = [];
  masts.forEach((q, k) => {
    const x0 = xs(q.s);
    const deck = sheer(q.s) - 0.4;
    const at = (y) => x0 + q.rake * y;
    m.rod([at(deck), deck, 0], [at(q.top * 0.55), q.top * 0.55, 0], 0.19, 0.14, spar, K.wood, 8);
    m.rod([at(q.top * 0.5), q.top * 0.5, 0], [at(q.top), q.top, 0], 0.12, 0.04, spar, K.wood, 7);
    for (const y of [q.sails[0][1] + 0.12, q.sails[1][1] + 0.08]) m.at(at(y), y, 0).add(new THREE.CylinderGeometry(0.62 - y * 0.02, 0.45 - y * 0.02, 0.14, 12), dark, K.wood).at();
    heads.push([at(q.top), q.top, 0]);
    q.sails.forEach(([y0, y1, w0, w1], i) => {
      const lead = 0.26;
      const tone = rng.next();
      const deep = 0.34 * w0 * rng.range(0.9, 1.1);
      m.grid(16, 10, (u, v) => {
        const c = 1 - 2 * u;
        const w = lerp(w0, w1, v) * (1 - 0.03 * Math.sin(v * Math.PI));
        const arch = 0.34 * (1 - c * c) * Math.pow(1 - v, 2.5);
        const b = lead + deep * (1 - Math.pow(Math.abs(c), 2.4)) * Math.sin(Math.PI * Math.pow(1 - v, 0.8) * 0.82) + 0.12 * (1 - v);
        const y = lerp(y0, y1, v) + arch;
        return [at(y) + yard[0] * c * w + wind[0] * b, y, yard[2] * c * w + wind[2] * b];
      }, canvas(tone), K.cloth, w0);
      const sparAt = (y, w) => m.rod([at(y) - yard[0] * w + wind[0] * lead, y, -yard[2] * w + wind[2] * lead], [at(y) + yard[0] * w + wind[0] * lead, y, yard[2] * w + wind[2] * lead], 0.085, 0.085, spar, K.wood, 6);
      sparAt(y1 + 0.03, w1 + 0.28);
      if (!i) sparAt(y0 - 0.04, w0 * 0.2);
      // sheets from the lower corners
      for (const c of [-1, 1]) {
        const w = w0 * c;
        const corner = [at(y0) + yard[0] * w + wind[0] * (lead + 0.12), y0, yard[2] * w + wind[2] * (lead + 0.12)];
        m.rod(corner, i ? [corner[0] - wind[0] * 0.1, y0 - 0.16, corner[2]] : [x0 - 1.6, deck + 0.7, c * half(q.s) * 0.95], 0.022, 0.022, line, K.rope, 3);
      }
    });
    // shrouds with ratlines
    for (const side of [1, -1]) {
      const ends = [];
      const topY = q.sails[0][1] + 0.1;
      for (let i = 0; i < 6; i++) {
        const s = q.s - 0.085 + i * 0.022;
        const a = hull(side)(s, 0.98);
        const b = [at(topY), topY, side * 0.16];
        ends.push([a, b]);
        m.rod(a, b, 0.026, 0.02, line, K.rope, 3);
      }
      for (let r = 1; r < 14; r++) {
        const p = (e) => e[0].map((c, j) => lerp(c, e[1][j], r / 15));
        m.rod(p(ends[0]), p(ends[5]), 0.014, 0.014, line, K.rope, 3);
      }
      const up = q.sails[1][1];
      for (let i = 0; i < 3; i++) m.rod([at(topY) - 0.4 + i * 0.2, topY + 0.1, side * 0.55], [at(up), up, side * 0.08], 0.02, 0.014, line, K.rope, 3);
      m.rod(hull(side)(q.s - 0.12, 1), [at(q.top * 0.95), q.top * 0.95, 0], 0.018, 0.014, line, K.rope, 3);
    }
    // a pennant that streams away downwind
    const len = k === 1 ? 2.3 : 1.7;
    m.grid(12, 2, (u, v) => [at(q.top) + u * len * wind[0], q.top - 0.12 - (0.5 - v) * 0.42 * (1 - u * 0.8), u * len * wind[2]], dress.flag, K.flag);
  });
  // stays between the masts, and the jibs that hang from the forward ones
  const stay = (a, b) => m.rod(a, b, 0.024, 0.02, line, K.rope, 3);
  const on = (k, y) => [xs(masts[k].s) + masts[k].rake * y, y, 0];
  stay(on(0, 10.2), tip);
  stay(on(0, 7.1), [lerp(xs(0.86), tip[0], 0.78), lerp(1.55, tip[1], 0.78), 0]);
  stay(on(0, 4.7), [lerp(xs(0.86), tip[0], 0.55), lerp(1.55, tip[1], 0.55), 0]);
  stay(on(1, 11), on(0, 7.2));
  stay(on(1, 7.7), on(0, 3.4));
  stay(on(2, 9), on(1, 5.4));
  stay(on(2, 6.4), on(1, 2.4));
  const tri = (A, B, C, belly, tone) => m.grid(8, 12, (u, v) => {
    const e = v * v * 0.15 + v * 0.85;
    const p = A.map((a, i) => a * (1 - e) + (B[i] * (1 - u) + C[i] * u) * e);
    const b = belly * 4 * e * (1 - e) * (0.35 + 0.65 * Math.sin(u * Math.PI));
    return [p[0] + wind[0] * b * 0.3, p[1], p[2] + wind[2] * b];
  }, canvas(tone), K.cloth, 1.6);
  const spritAt = (q) => [lerp(xs(0.86), tip[0], q), lerp(1.55, tip[1], q), 0];
  tri(on(0, 9.6), spritAt(0.97), [xs(0.86) + 1.4, 3.6, -0.7], 0.75, 0.1);
  tri(on(0, 7.0), spritAt(0.76), [xs(0.84) + 0.7, 2.7, -0.75], 0.7, 0.6);
  tri(on(0, 4.9), spritAt(0.53), [xs(0.82) + 0.2, 2.05, -0.7], 0.55, 0.3);
  tri(on(1, 7.4), on(0, 3.7), [xs(0.5), 3.0, -0.8], 0.7, 0.4);
  // the spanker on its gaff and boom
  {
    const x = xs(0.17);
    const [a, b, c, d] = [[x - 0.15, 2.45, 0], [x - 4.1, 2.75, 0.95], [x - 3.1, 6.7, 0.6], [x - 0.35, 5.2, 0]];
    m.grid(12, 10, (u, v) => {
      const p = a.map((_, i) => lerp(lerp(a[i], b[i], u), lerp(d[i], c[i], u), v));
      p[2] += -0.65 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI * 0.9 + 0.15);
      return p;
    }, canvas(0.5), K.cloth, 1.9);
    m.rod([x, 2.4, 0], [x - 4.35, 2.7, 1.0], 0.08, 0.06, spar, K.wood);
    m.rod([x - 0.1, 5.15, 0], [x - 3.3, 6.85, 0.64], 0.07, 0.05, spar, K.wood);
  }
  return m.geometry();
}

// ---------------------------------------------------------------------------------------------

function buildIslet(rng, noise) {
  const m = mesher();
  const rock = lin('#6a5f58');
  const g = new THREE.IcosahedronGeometry(1, 5);
  const p = g.attributes.position;
  const bump = (x, y, z) => 1 + 0.3 * noise.noise3d(x * 1.6 + 4, y * 1.6, z * 1.6) + 0.13 * noise.noise3d(x * 4.1, y * 4.1 + 7, z * 4.1) + 0.05 * noise.noise3d(x * 9, y * 9, z * 9);
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = bump(x, y, z);
    const flat = Math.min(y * k, 0.55 + 0.16 * y);
    p.setXYZ(i, x * k * 3.0, flat * 2.7, z * k * 2.7);
  }
  g.computeVertexNormals();
  const n = g.attributes.normal;
  let at = 0;
  m.add(g, (x, y) => {
    const up = n.getY(at++);
    const c = mix3(rock, lin('#3c3a3c'), smoothstep(0.9, -0.6, y));
    return mix3(c, lin('#6f8f3f'), smoothstep(0.55, 0.85, up) * smoothstep(0.6, 1.2, y));
  }, K.rock);
  // the lighthouse
  const white = lin('#f4ecdf');
  const red = lin('#b8322a');
  m.at(-0.5, 1.35, 0);
  for (let i = 0; i < 5; i++) {
    const r = (q) => 0.82 - 0.3 * Math.pow(q, 0.8);
    m.lathe([[r(i / 5), i * 0.92], [r((i + 1) / 5), (i + 1) * 0.92]], 20, i % 2 ? red : white, K.paint);
  }
  m.lathe([[0.5, 4.6], [0.82, 4.68], [0.84, 4.8], [0.4, 4.82]], 20, lin('#2a2a2e'), K.paint);
  m.lathe([[0.36, 4.82], [0.36, 5.4]], 12, lin('#ffdf9a'), K.glow, 2.6);
  m.lathe([[0.52, 5.38], [0.4, 5.6], [0.12, 5.86], [0.0, 6.1]], 16, red, K.paint);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * 6.283;
    m.rod([Math.cos(a) * 0.8, 4.8, Math.sin(a) * 0.8], [Math.cos(a) * 0.8, 5.05, Math.sin(a) * 0.8], 0.02, 0.02, white, K.paint, 3);
  }
  for (const [a, y] of [[0.9, 0.9], [0.5, 2.6], [1.3, 3.6]]) m.box(Math.sin(a) * 0.72, y, Math.cos(a) * 0.72, 0.18, 0.3, 0.18, lin('#ffb45a'), K.glow, 0.9);
  // the keeper's cottage
  m.at(1.05, 1.5, 0.35, 0, 0.5, 0);
  m.box(0, 0.35, 0, 1.3, 0.8, 0.85, white);
  m.box(0.2, 0.4, 0.43, 0.22, 0.26, 0.04, lin('#ffb45a'), K.glow, 1);
  m.box(-0.3, 0.4, 0.43, 0.22, 0.26, 0.04, lin('#ffb45a'), K.glow, 1);
  m.at(1.05, 2.22, 0.35, 0, 0.5, 0).add(new THREE.CylinderGeometry(0.02, 0.72, 0.52, 4, 1).rotateY(Math.PI / 4).scale(1.28, 1, 0.9), red, K.paint);
  m.box(0.4, 0.15, 0, 0.18, 0.5, 0.18, rock, K.paint);
  m.at();
  for (let i = 0; i < 9; i++) {
    const a = rng.range(0, 6.28);
    const r = rng.range(3.1, 3.9);
    m.at(Math.cos(a) * r, rng.range(-0.25, 0.1), Math.sin(a) * r * 0.86, rng.range(0, 3), rng.range(0, 3), 0, rng.range(0.2, 0.5)).add(new THREE.IcosahedronGeometry(1, 1), rock, K.rock);
  }
  return m.geometry();
}

// everything on the sill: cradle, cork, rope and seal, and a few of the sailor's things
function buildSill(rng, noise) {
  const m = mesher();
  const oak = lin('#6b3a1c');
  const brass = lin('#e2ac4e');
  const board = (x, r, w) => {
    const s = new THREE.Shape();
    const top = -Math.sqrt(Math.max(r * r - (w - 1.6) * (w - 1.6), 1));
    s.moveTo(-w - 1.2, TABLE);
    s.lineTo(-w * 0.62, TABLE);
    s.quadraticCurveTo(-w * 0.5, TABLE + 1.0, -w * 0.3, TABLE + 1.0);
    s.lineTo(w * 0.3, TABLE + 1.0);
    s.quadraticCurveTo(w * 0.5, TABLE + 1.0, w * 0.62, TABLE);
    s.lineTo(w + 1.2, TABLE);
    s.quadraticCurveTo(w + 1.2, TABLE + 2.4, w, TABLE + 3.4);
    s.quadraticCurveTo(w + 0.7, top + 0.2, w - 0.4, top + 0.9);
    const a0 = Math.atan2(top, w - 1.6);
    s.absarc(0, 0, r, a0, -Math.PI - a0, true);
    s.lineTo(-w + 0.4, top + 0.9);
    s.quadraticCurveTo(-w - 0.7, top + 0.2, -w, TABLE + 3.4);
    s.quadraticCurveTo(-w - 1.2, TABLE + 2.4, -w - 1.2, TABLE);
    const g = new THREE.ExtrudeGeometry(s, { depth: 1.2, bevelEnabled: true, bevelThickness: 0.2, bevelSize: 0.18, bevelSegments: 3, curveSegments: 40 });
    g.translate(0, 0, -0.6).rotateY(Math.PI / 2).translate(x, 0, 0);
    m.add(g, oak, K.wood);
  };
  board(-10.5, R + 0.2, 8.6);
  board(10.5, R + 0.2, 8.6);
  for (const z of [-7.4, 7.4]) m.at(0, TABLE + 1.7, z, 0, 0, Math.PI / 2).add(new THREE.CylinderGeometry(0.62, 0.62, 21, 18), oak, K.wood).at();
  for (const x of [-10.5, 10.5]) for (const z of [-7.4, 7.4]) m.at(x + Math.sign(x) * 0.85, TABLE + 1.7, z, 0, 0, -Math.sign(x) * Math.PI / 2).add(new THREE.SphereGeometry(0.5, 14, 8, 0, 6.2832, 0, 1.6), brass, K.brass).at();

  // the cork, the seal of wax that has run down from it, and the rope round the neck
  m.at(0, 0, 0, 0, 0, -Math.PI / 2);
  m.lathe([[0, 25.2], [2.9, 25.3], [3.05, 25.6], [3.15, 31], [3.4, 33.9], [3.2, 34.5], [0, 34.6]], 40, lin('#b98650'), K.cork);
  m.at();
  const turk = (x, r, thick, loops, twist, phase) => {
    const curve = new THREE.Curve();
    curve.getPoint = (t) => {
      const a = t * Math.PI * 2 * loops;
      return new THREE.Vector3(x + twist * Math.sin(a * (3 / loops) + phase) * 1.0, Math.cos(a) * r, Math.sin(a) * r);
    };
    m.add(new THREE.TubeGeometry(curve, 90 * loops, thick, 7, true), lin('#c9a06a'), K.rope, 230);
  };
  for (let i = 0; i < 4; i++) turk(23.3 + i * 0.62, 4.32 - i * 0.04, 0.32, 1, 0.03, i);
  {
    // two loose ends, tied off and hanging down the shoulder
    for (const [z, len, bend] of [[3.9, 5.6, 0.7], [4.2, 4.4, -0.5]]) {
      const pts = [];
      for (let i = 0; i <= 10; i++) pts.push(new THREE.Vector3(24.2 + bend * Math.sin(i * 0.42) + i * 0.05, 1.6 - (i / 10) * len * 1.35, z + 0.75 * Math.sin((i / 10) * 2.0)));
      m.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.27, 7), lin('#c9a06a'), K.rope, 60);
      const e = pts[10];
      m.at(e.x, e.y - 0.25, e.z).add(new THREE.SphereGeometry(0.45, 10, 8).scale(1, 1.2, 1), lin('#c9a06a'), K.rope);
      m.at(e.x, e.y - 1.0, e.z).add(new THREE.ConeGeometry(0.42, 1.3, 9, 1, true), lin('#c9a06a'), K.rope).at();
    }
    // a wax seal pressed on the lip
    const drip = (a) => 0.35 + 0.65 * Math.pow(Math.abs(Math.sin(a * 2.5 + 1.0) * Math.sin(a * 3.7)), 0.7);
    m.grid(72, 12, (u, v) => {
      const a = u * Math.PI * 2;
      const x = lerp(31.3, 31.3 - 3.4 * drip(a), v);
      const r = Math.max(radiusAt(Math.min(x, 30.99)), 3.3) + 0.22 * Math.sqrt(1 - Math.pow(v, 6) * 0.999);
      return [x, Math.cos(a) * r, Math.sin(a) * r];
    }, lin('#8e1a17'), K.wax);
    m.grid(72, 3, (u, v) => { const a = u * Math.PI * 2; const r = lerp(3.1, 4.9, v); return [31.3 + 0.12 * Math.sin(v * 3.1), Math.cos(a) * r, Math.sin(a) * r]; }, lin('#8e1a17'), K.wax);
  }

  // a coil of thin rope, a brass compass, and an old spyglass lying at the edge of the light
  {
    const curve = new THREE.Curve();
    curve.getPoint = (t) => {
      const a = t * Math.PI * 2 * 11;
      const lay = Math.floor(t * 3);
      const r = 2.3 + (((t * 3) % 1) * (lay % 2 ? -1 : 1) + (lay % 2 ? 1 : 0)) * 2.4;
      return new THREE.Vector3(-23.5 + Math.cos(a) * r, TABLE + 0.42 + t * 1.9 + 0.08 * Math.sin(a * 3.1), 11.5 + Math.sin(a) * r);
    };
    m.add(new THREE.TubeGeometry(curve, 620, 0.4, 7), lin('#d2ae80'), K.rope, 2200);
    const loose = [[-20.2, 0.42, 9.6], [-17.0, 0.4, 10.2], [-13.4, 0.4, 13.2], [-9.4, 0.4, 13.0], [-7.4, 0.4, 15.6]].map(([x, y, z]) => new THREE.Vector3(x, TABLE + y, z));
    m.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(loose), 60, 0.4, 7), lin('#d2ae80'), K.rope, 130);
  }
  {
    m.at(23, TABLE, 11.5, 0, 0.5, 0);
    m.lathe([[0, 0], [3.0, 0], [3.35, 0.25], [3.4, 1.3], [3.15, 1.6], [2.75, 1.62], [2.7, 1.35]], 48, brass, K.brass);
    m.lathe([[2.7, 1.3], [0, 1.3]], 48, lin('#efe3c6'), K.paint);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * 6.2832;
      const l = i % 8 === 0 ? 0.8 : i % 4 === 0 ? 0.5 : 0.25;
      m.at(23, TABLE, 11.5, 0, 0.5 + a, 0).box(0, 1.33, 2.6 - l / 2, i % 8 === 0 ? 0.14 : 0.07, 0.02, l, lin('#3a2418'));
    }
    for (const [a, c] of [[0.9, '#b8322a'], [0.9 + Math.PI, '#26303a']]) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-0.26, 1.5, 0, 0.26, 1.5, 0, 0, 1.5, -2.1], 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
      m.at(23, TABLE, 11.5, 0, a, 0).add(g, lin(c));
    }
    m.at(23, TABLE + 1.5, 11.5).add(new THREE.SphereGeometry(0.22, 10, 8), brass, K.brass);
    // its lid, open on a hinge
    m.at(21 + 3.4 * Math.sin(2.1), TABLE + 1.4, 15.5 + 3.4 * Math.cos(2.1), 0, 2.1, 0);
    m.at(26.1, TABLE + 4.4, 9.6, 1.25, 1.05 + Math.PI, 0).lathe([[0, 0.3], [2.6, 0.24], [3.2, 0], [3.35, -0.2], [3.2, -0.25], [2.6, 0.0], [0, 0.06]], 48, brass, K.brass);
    m.at();
  }
  // a few shells
  for (let i = 0; i < 4; i++) {
    const x = [-3.5, 0.6, 3.2, 15][i] + rng.range(-1, 1);
    const z = [15.5, 17, 14.6, 15.5][i];
    const s = rng.range(0.7, 1.15);
    m.at(x, TABLE + 0.25, z, 0.15, rng.range(0, 6), 0.2, s);
    m.grid(26, 6, (u, v) => {
      const a = (u - 0.5) * 2.5;
      const r = v * (1 + 0.05 * Math.cos(u * 26 * 3.1416 * 0.77));
      return [Math.sin(a) * r * 1.15, 0.42 * Math.sin(v * 2.6) + 0.045 * v * Math.cos(u * 62), -Math.cos(a) * r * 1.2 + 0.4];
    }, (u, v) => mix3(lin(['#f3d9c4', '#e8b9a2', '#f6ead8', '#d9a48c'][i]), lin('#a8604a'), 0.35 * Math.pow(Math.sin(v * 14) * 0.5 + 0.5, 2)), K.paint);
  }
  m.at();
  return m.geometry();
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'ship-in-a-bottle',
  title: 'Ship in a Bottle',
  subtitle: 'A tiny ship under full sail, on a tiny sea that never stops rolling',
  swatch: ['#1d4a5c', '#e8b878'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['evening', 'morning', 'storm', 'moonlit']);
    const P = MOODS[name];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = sunDirection(P.sun[0], P.sun[1]);
    atmo.set({ sunDir, sunColor: P.sunColor, fog: { density: 0 } });

    const u = {
      uTime: atmo.uniforms.uTime,
      uSunDir: { value: sunDir },
      uSunColor: { value: colour(P.sunColor) },
      uOutLow: { value: colour(P.out.low) },
      uOutHigh: { value: colour(P.out.high) },
      uOutSea: { value: colour(P.out.sea) },
      uOutLand: { value: colour(P.out.land) },
      uOutLights: { value: P.out.lights },
      uWall: { value: colour(P.wall) },
      uFrame: { value: colour(P.frame) },
      uCurtain: { value: colour(P.curtain) },
      uFill: { value: colour(P.fill) },
      uHemiUp: { value: colour(P.hemi[0]) },
      uHemiDown: { value: colour(P.hemi[1]) },
      uLamp: { value: colour(P.lamp) },
      uFlash: { value: 0 },
      uLights: { value: P.lights },
      uWave: { value: P.wave },
      uShallow: { value: colour(P.sea.shallow) },
      uDeep: { value: colour(P.sea.deep) },
      uFoam: { value: colour(P.sea.foam) },
      uAir: { value: new THREE.Vector4(...lin(P.air[0]), P.air[1]) },
      uCloud: { value: colour(P.cloud) },
      uGlass: { value: colour(P.glass) },
      uShadowMap: { value: null },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uInside: { value: null },
      uProj: { value: new THREE.Matrix4() },
      uShip: { value: new THREE.Vector3(3.4, 0, 0) },
      uCaustic: { value: P.beams },
    };
    const material = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader, fragmentShader: NOISE_GLSL + ROOM_GLSL + fragmentShader, ...extra });

    // --- the room, behind everything ---------------------------------------------------------------
    const room = new THREE.Mesh(
      new THREE.SphereGeometry(1, 24, 12),
      material('BottleRoom', /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 200.0, 1.0);
        }`, /* glsl */ `
        varying vec3 vDir;
        void main() {
          gl_FragColor = vec4(roomAt(cameraPosition, normalize(vDir), 2.4), 1.0);
        }`, { side: THREE.BackSide, depthTest: false, depthWrite: false }),
    );
    room.frustumCulled = false;
    room.renderOrder = -999;
    scene.add(room);

    // --- solid things ------------------------------------------------------------------------------
    const solid = material('BottleSolid', /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      uniform float uTime;
      void main() {
        vec3 p = position;
        if (aInfo.x > 6.5 && aInfo.x < 7.5) {
          float w = uTime * 7.0 - aInfo.z * 9.0;
          p.z += aInfo.z * 0.28 * sin(w);
          p.y += aInfo.z * 0.1 * sin(w * 0.7 + 1.0);
        }
        vLocal = position;
        vColor = color;
        vInfo = aInfo;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, LIGHT_GLSL + /* glsl */ `
      uniform float uLights;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        float kind = floor(vInfo.x + 0.5);
        vec3 c = max(vColor, 0.0);
        if (kind == ${K.glow}.0) {
          gl_FragColor = vec4(c * (0.12 + vInfo.y * uLights * 2.2), 1.0);
          return;
        }
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        if (dot(N, V) < 0.0) N = -N;
        float gloss = 0.0;   // how much of the room it mirrors
        float blur = 14.0;
        float through = 0.0;
        float metal = 0.0;
        if (kind == ${K.wood}.0) {
          float g = dsNoise(vec2(vLocal.x * 0.7 + vLocal.y * 0.6, (vLocal.y + vLocal.z) * 9.0)) * 0.6 + dsNoise(vec2(vLocal.x * 1.9, (vLocal.y - vLocal.z) * 23.0)) * 0.4;
          c *= 0.72 + 0.5 * g;
          gloss = 0.05;
          blur = 7.0;
        } else if (kind == ${K.cloth}.0 || kind == ${K.flag}.0) {
          through = 0.62;
          if (kind == ${K.cloth}.0) {
            float seam = abs(fract(vInfo.z * vInfo.y * 2.6) - 0.5);
            c *= 1.0 - 0.16 * (1.0 - smoothstep(0.02, 0.09, 0.5 - seam));
            float reef = abs(vInfo.w - 0.72);
            c *= 1.0 - 0.14 * (1.0 - smoothstep(0.008, 0.022, reef));
            float hem = min(min(vInfo.z, 1.0 - vInfo.z), min(vInfo.w, 1.0 - vInfo.w));
            c *= 1.0 - 0.18 * (1.0 - smoothstep(0.012, 0.03, hem));
            c *= 0.93 + 0.12 * dsNoise(vInfo.zw * vec2(5.0, 9.0) + vLocal.y);
          }
        } else if (kind == ${K.brass}.0) {
          metal = 1.0;
          gloss = 1.0;
          float worn = dsNoise(vLocal.xz * 1.7 + vLocal.y) * 0.6 + dsNoise(vLocal.xy * 6.0) * 0.4;
          c *= 0.62 + 0.55 * worn;
          blur = 3.0 + 6.0 * worn;
        } else if (kind == ${K.rope}.0) {
          float lay = vInfo.z > 0.0 || vInfo.w > 0.0 ? sin(vInfo.z * vInfo.y + vInfo.w * 12.566) : 0.0;
          c *= 0.78 + 0.3 * lay * 0.6 + 0.2 * dsNoise(vLocal.xy * 7.0 + vLocal.z * 5.0);
        } else if (kind == ${K.rock}.0) {
          c *= 0.65 + 0.7 * dsNoise(vLocal.xz * 3.0 + vLocal.y * 5.0);
          c *= mix(0.45, 1.0, smoothstep(-3.6, -2.4, vWorld.y));
        } else if (kind == ${K.cork}.0) {
          float pore = dsNoise(vec2(vLocal.x * 3.2, atan(vLocal.z, abs(vLocal.y) + 1e-3) * 9.0) + 4.0);
          c *= 0.8 + 0.35 * dsNoise(vLocal.xz * 5.0 + vLocal.y * 4.0);
          c = mix(c, vec3(0.1, 0.045, 0.02), smoothstep(0.72, 0.86, pore) * 0.8);
        } else if (kind == ${K.wax}.0) {
          gloss = 0.05;
          blur = 4.0;
          through = 0.12;
          c *= 0.85 + 0.3 * dsNoise(vLocal.yz * 0.8);
        }
        float nl = dot(N, uSunDir);
        float sh = shadowAt(vWorld, N * sign(nl), 0.0016);
        // cloth with light behind it glows, and the shadows of ropes and sails show on it
        vec3 light = uSunColor * sh * (max(nl, 0.0) + through * max(-nl, 0.0)) * (1.0 - metal);
        light += mix(uHemiDown, uHemiUp, N.y * 0.5 + 0.5) + lampAt(vWorld, N) + uFlash * vec3(0.7, 0.85, 1.0) * (0.4 + 0.6 * max(N.y, 0.0));
        vec3 col = c * light * (1.0 - 0.8 * metal);
        if (gloss > 0.0) {
          vec3 Rv = reflect(-V, N);
          float fr = pow(1.0 - max(dot(N, V), 0.0), 5.0);
          vec3 room = roomAt(vWorld, Rv, blur);
          float hot = pow(max(dot(Rv, uSunDir), 0.0), metal > 0.5 ? 60.0 : 90.0) * sh;
          col += (metal > 0.5 ? c : vec3(1.0)) * (room + uSunColor * hot * 1.2) * mix(gloss, 1.0, fr * (metal > 0.5 ? 0.6 : 0.4));
        }
        gl_FragColor = vec4(col, 1.0);
      }`, { side: THREE.DoubleSide });

    const dress = {
      sail: lin(rng.pick(['#fff3dc', '#fbe9cf', '#fff6e6'])),
      stripe: lin(rng.pick(['#e9d9b0', '#d9a441', '#e6dccb'])),
      trim: lin(rng.pick(['#a8322a', '#2a5a6a', '#a8322a'])),
      flag: lin(rng.pick(['#c0392b', '#2f6f8f', '#c8862a'])),
    };
    const inside = new THREE.Group();
    scene.add(inside);
    const ship = new THREE.Group();
    const shipMesh = new THREE.Mesh(buildShip(rng, dress), solid);
    shipMesh.scale.setScalar(0.96);
    ship.add(shipMesh);
    inside.add(ship);
    const islet = new THREE.Mesh(buildIslet(rng, noise), solid);
    islet.position.set(-11.6, LEVEL - 0.35, -2.4);
    islet.scale.setScalar(0.92);
    inside.add(islet);
    const sill = new THREE.Mesh(buildSill(rng, noise), solid);
    scene.add(sill);

    // --- the sea in the bottle -----------------------------------------------------------------------
    const seaFrag = LIGHT_GLSL + WAVE_GLSL + /* glsl */ `
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uFoam;
      uniform vec4 uAir;
      uniform vec3 uShip;
      uniform float uLights;
      varying vec3 vWorld;
      varying vec3 vNormal;`;
    const NX = coarse ? 90 : 150;
    const NZ = coarse ? 30 : 48;
    {
      const pos = [];
      const index = [];
      for (let i = 0; i <= NX; i++) {
        const x = lerp(-17.2, 23.6, i / NX);
        const r = radiusAt(x, WALL);
        for (let j = 0; j <= NZ; j++) {
          pos.push(x, r, (j / NZ) * 2 - 1);
          if (i && j) {
            const a = i * (NZ + 1) + j;
            index.push(a, a - 1, a - NZ - 1, a - 1, a - NZ - 2, a - NZ - 1);
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(index);
      const sea = new THREE.Mesh(g, material('BottleSea', WAVE_GLSL + /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        varying vec3 vNormal;
        void main() {
          float r = position.y;
          float z = position.z * sqrt(max(r * r - ${f(LEVEL * LEVEL)}, 0.0));
          float y = r > ${f(-LEVEL)} ? waveAt(vec2(position.x, z), uTime) : ${f(LEVEL)};
          vec3 p = vec3(position.x, y, position.z * sqrt(max(r * r - y * y, 0.0)));
          vWorld = p;
          vNormal = vec3(0.0, 1.0, 0.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`, seaFrag + /* glsl */ `
        void main() {
          vec2 p = vWorld.xz;
          vec2 g = waveSlope(p, uTime);
          // small ripples, two sets crossing
          vec2 q1 = p * 1.5 + vec2(uTime * 0.7, uTime * 0.25);
          vec2 q2 = p * 2.9 - vec2(uTime * 0.6, -uTime * 0.5);
          float e = 0.16;
          float a0 = dsNoise(q1), b0 = dsNoise(q2);
          g += 0.55 * vec2(dsNoise(q1 + vec2(e, 0.0)) - a0, dsNoise(q1 + vec2(0.0, e)) - a0) / e * 0.42;
          g += 0.55 * vec2(dsNoise(q2 + vec2(e, 0.0)) - b0, dsNoise(q2 + vec2(0.0, e)) - b0) / e * 0.3;
          vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
          vec3 V = normalize(cameraPosition - vWorld);
          float nv = max(dot(N, V), 0.0);
          float fres = 0.03 + 0.97 * pow(1.0 - nv, 5.0);
          vec3 Rv = reflect(-V, N);
          Rv.y = abs(Rv.y);
          vec3 sky = mix(roomAt(vWorld, Rv, 12.0), uAir.rgb * 0.8, 0.25);
          float sh = shadowAt(vWorld, vec3(0.0, 1.0, 0.0), 0.003);
          // the crests are thin, so the light comes through them green
          float crest = smoothstep(-0.25, 0.75, (vWorld.y - ${f(LEVEL)}) / max(uWave, 0.3));
          vec3 body = mix(uDeep, uShallow, 0.14 + 0.62 * crest);
          vec3 lit = uHemiUp * 0.9 + uSunColor * (0.16 + 0.32 * crest * max(dot(-V, uSunDir), 0.0)) * mix(0.45, 1.0, sh) + lampAt(vWorld, N) * 0.6 + uFlash;
          vec3 col = body * lit;
          // hull and sails, mirrored as a soft dark and light smear beside the ship
          vec2 s = (p - uShip.xz) / vec2(7.4, 2.5);
          float under = exp(-dot(s, s) * 1.1);
          sky = mix(sky, vec3(0.05, 0.03, 0.02) + sky * 0.35, under * 0.7);
          col = mix(col, sky, clamp(fres, 0.0, 1.0) * 0.9);
          float glint = pow(max(dot(Rv, uSunDir), 0.0), 240.0);
          col += uSunColor * glint * 7.0 * sh;
          // foam: along the hull, in the wake, round the islet, on the crests
          float fn = dsNoise(p * 3.1 + vec2(uTime * 0.5, 0.0)) * 0.55 + dsNoise(p * 7.7 - uTime * 0.3) * 0.45;
          vec2 h = p - uShip.xz;
          float bow = clamp((h.x + 6.4) / 14.0, 0.0, 1.0);
          float w = 2.0 * pow(max(1.0 - pow(max((bow - 0.42) / 0.6, 0.0), 2.6), 0.0), 0.62);
          float along = step(-6.6, h.x) * step(h.x, 7.7);
          float off = abs(h.y) - w;
          float foam = along * exp(-max(off, 0.0) * mix(3.4, 1.5, bow)) * 0.95;
          float back = -h.x - 5.8;
          foam = max(foam, smoothstep(0.0, 1.0, back) * exp(-max(back, 0.0) * 0.17) * exp(-pow(abs(h.y) / (1.4 + max(back, 0.0) * 0.16), 4.0)) * 0.95);
          // the two arms of the bow wave
          float arm = 7.4 - h.x;
          foam = max(foam, smoothstep(0.0, 0.5, arm) * exp(-max(arm, 0.0) * 0.16) * exp(-sq(abs(abs(h.y) - 0.35 - arm * 0.36) / 0.42)) * 0.9);
          float isl = length((p - vec2(-11.6, -2.4)) * vec2(1.0, 1.12)) - 2.75 + 0.35 * sin(atan(p.y + 2.4, p.x + 11.6 + 1e-3) * 5.0);
          foam = max(foam, exp(-sq((isl - 0.35 - 0.25 * sin(uTime * 0.9)) / 0.5)));
          foam = max(foam, smoothstep(0.62, 1.0, crest) * smoothstep(0.9, 2.2, uWave) * 0.95);
          foam = smoothstep(0.42, 0.72, foam * (0.45 + 0.85 * fn));
          vec3 fl = uHemiUp * 1.1 + uSunColor * 0.42 * mix(0.4, 1.0, sh) + lampAt(vWorld, N) + uFlash;
          col = mix(col, uFoam * fl, foam * 0.92);
          gl_FragColor = vec4(col, 1.0);
        }`));
      sea.frustumCulled = false;
      inside.add(sea);
    }

    // the inner skin of the bottle: below the waves it shows the depth of the water, above it a breath of haze
    const skin = (() => {
      const pts = [];
      for (let i = 0; i <= 110; i++) {
        const x = lerp(-17.38, 25, i / 110);
        pts.push(new THREE.Vector2(Math.max(radiusAt(x, WALL), 0.01), x));
      }
      pts.unshift(new THREE.Vector2(0.01, -17.38));
      return new THREE.LatheGeometry(pts, 72).rotateZ(-Math.PI / 2);
    })();
    const skinVs = /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      void main() {
        vWorld = position;
        vNormal = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`;
    const depths = new THREE.Mesh(skin, material('BottleDepths', skinVs, seaFrag + /* glsl */ `
      void main() {
        float top = waveAt(vWorld.xz, uTime);
        float d = top - vWorld.y;
        if (d < 0.0) discard;
        vec3 V = normalize(cameraPosition - vWorld);
        float deep = 1.0 - exp(-d * 0.42);
        vec3 c = mix(uShallow, uDeep, deep);
        // light coming down through the waves in soft moving shafts
        float sx = vWorld.x + vWorld.y * uSunDir.x / max(uSunDir.y, 0.2);
        float shaft = dsNoise(vec2(sx * 0.9 + uTime * 0.25, 1.0)) * 0.6 + dsNoise(vec2(sx * 2.3 - uTime * 0.4, 5.0)) * 0.4;
        float facing = pow(max(dot(-V, normalize(vec3(uSunDir.x, 0.12, uSunDir.z))), 0.0), 3.0);
        vec3 light = uHemiUp * 0.8 + uSunColor * exp(-d * 0.3) * (0.1 + 0.5 * smoothstep(0.35, 0.8, shaft)) * (0.45 + 0.75 * facing);
        light += uFlash * 0.7 * exp(-d * 0.3) + uLamp * 0.25;
        vec3 col = c * light;
        // tiny bubbles caught under the surface, and the bright line where the water climbs the glass
        vec2 q = vec2(vWorld.x * 2.4, vWorld.y * 2.4 - uTime * 0.35);
        float h = dsHash12(floor(q) + 2.0);
        float b = length(fract(q) - 0.5 - 0.3 * vec2(sin(h * 40.0), cos(h * 23.0)));
        col += (uShallow * 0.5 + 0.1) * step(0.9, h) * smoothstep(0.13, 0.05, b) * exp(-d * 0.6);
        col += (uShallow + 0.2) * (uSunColor * 0.16 + uHemiUp) * exp(-d * 11.0) * 1.3;
        gl_FragColor = vec4(col, 1.0);
      }`, { side: THREE.FrontSide }));
    depths.frustumCulled = false;
    inside.add(depths);
    const haze = new THREE.Mesh(skin, material('BottleHaze', skinVs, WAVE_GLSL + /* glsl */ `
      uniform vec4 uAir;
      varying vec3 vWorld;
      void main() {
        float h = vWorld.y - ${f(LEVEL)};
        float c = dsNoise(vec2(vWorld.x * 0.22 + uTime * 0.03, vWorld.y * 0.6)) * 0.6 + dsNoise(vec2(vWorld.x * 0.6 - uTime * 0.02, vWorld.y * 1.7)) * 0.4;
        float a = uAir.a * (1.25 * exp(-max(h, 0.0) * 0.34) + 0.32 * smoothstep(0.45, 0.8, c));
        vec3 col = uAir.rgb * (0.85 + uFlash * 2.0) + uSunColor * 0.05;
        gl_FragColor = vec4(col, clamp(a, 0.0, 0.9));
      }`, { side: THREE.BackSide, transparent: true, depthWrite: false }));
    haze.renderOrder = 2;
    haze.frustumCulled = false;
    inside.add(haze);

    // --- clouds the size of a thumb ------------------------------------------------------------------
    {
      const storm = name === 'storm';
      const spots = storm
        ? [[-9.5, 4.8, -3.4, 5.0, 1.9], [-2, 5.7, -4.2, 5.4, 1.7], [6.5, 5.5, -4.0, 5.4, 2.0], [12.4, 4.6, -2.8, 4.2, 1.8], [2.5, 5.0, 4.9, 3.8, 1.2]]
        : [[-10.0, 4.7, -2.6, 3.2, 1.4], [-3.6, 5.4, -4.4, 2.9, 1.05], [12.6, 4.6, -3.0, 3.6, 1.35], [6.6, 2.0, -6.9, 3.4, 0.9]];
      const base = new THREE.PlaneGeometry(2, 2);
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index;
      g.setAttribute('position', base.attributes.position);
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(spots.flatMap((s) => [s[0], s[1], s[2], rng.next() * 40])), 4));
      g.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(spots.flatMap((s) => [s[3], s[4]])), 2));
      g.instanceCount = spots.length;
      const clouds = new THREE.Mesh(g, material('BottleClouds', /* glsl */ `
        attribute vec4 aAt;
        attribute vec2 aSize;
        uniform float uTime;
        varying vec3 vWorld;
        varying vec4 vAt;
        varying vec2 vSize;
        void main() {
          vec3 c = aAt.xyz + vec3(0.7 * sin(uTime * 0.05 + aAt.w), 0.12 * sin(uTime * 0.2 + aAt.w), 0.0);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 p = c + right * position.x * aSize.x * 1.1 + up * position.y * aSize.x * 0.72;
          vWorld = p;
          vAt = vec4(c, aAt.w);
          vSize = aSize;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`, /* glsl */ `
        uniform vec3 uCloud;
        varying vec3 vWorld;
        varying vec4 vAt;
        varying vec2 vSize;
        float puff(vec3 p) {
          vec3 q = p / vec3(vSize.x, vSize.y, vSize.x * 0.6);
          float flatBase = smoothstep(-0.75, -0.35, q.y);
          float d = 1.0 - length(q * vec3(1.0, q.y < 0.0 ? 1.35 : 0.9, 1.0));
          vec3 w = p * 0.75 + vAt.w + vec3(uTime * 0.05, 0.0, 0.0);
          d += (dsNoise3(w) - 0.5) * 0.95 + (dsNoise3(w * 2.6) - 0.5) * 0.5 + (dsNoise3(w * 6.0) - 0.5) * 0.2;
          return clamp(d * 2.2, 0.0, 1.0) * flatBase;
        }
        void main() {
          vec3 rd = normalize(vWorld - cameraPosition);
          vec3 p0 = vWorld - vAt.xyz - rd * vSize.x * 0.62;
          float stepLen = vSize.x * 1.24 / 11.0;
          vec3 p = p0 + rd * stepLen * dsHash12(gl_FragCoord.xy);
          float T = 1.0;
          vec3 acc = vec3(0.0);
          for (int i = 0; i < 11; i++) {
            float d = puff(p);
            if (d > 0.01) {
              float toward = puff(p + uSunDir * 0.55) * 0.9 + puff(p + uSunDir * 1.3) * 0.6;
              vec3 l = uSunColor * 0.5 * exp(-toward * 2.6) + uCloud * (0.75 + 0.35 * clamp(p.y / vSize.y, -1.0, 1.0)) + uFlash * vec3(1.6, 2.0, 2.6) * exp(-length(p) * 0.5);
              float a = 1.0 - exp(-d * stepLen * 2.6);
              acc += l * a * T;
              T *= 1.0 - a;
            }
            p += rd * stepLen;
          }
          gl_FragColor = vec4(acc, 1.0 - T);
        }`, { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
      clouds.frustumCulled = false;
      clouds.renderOrder = 4;
      inside.add(clouds);
    }

    // --- glows, and the lighthouse beam ----------------------------------------------------------------
    const plane = new THREE.PlaneGeometry(1, 1);
    const glow = (parent, x, y, z, size, hex, k) => {
      const m = new THREE.Mesh(plane, new THREE.ShaderMaterial({
        name: 'BottleGlow',
        uniforms: { uColor: { value: new THREE.Color(...lin(hex, k)) }, uSize: { value: size } },
        vertexShader: /* glsl */ `
          uniform float uSize;
          varying vec2 vP;
          void main() {
            vP = position.xy * 2.0;
            gl_Position = projectionMatrix * (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0) + vec4(position.xy * uSize, 0.15, 0.0));
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying vec2 vP;
          void main() {
            float d = dot(vP, vP);
            gl_FragColor = vec4(uColor * (exp(-d * 6.0) * 0.6 + exp(-d * 60.0)) * max(1.0 - d, 0.0), 1.0);
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      m.position.set(x, y, z);
      m.renderOrder = 6;
      m.frustumCulled = false;
      parent.add(m);
      return m;
    };
    const tower = new THREE.Vector3(-0.5 * 0.92 - 11.6, LEVEL - 0.35 + (1.35 + 5.1) * 0.92, -2.4);
    let beam = null;
    if (P.lights > 0) {
      for (const z of [-0.95, 0, 0.95]) glow(shipMesh, (0 - 0.46) * 14.2 - 0.65, 3.12, z, 2.2, '#ffa64a', 0.7 * P.lights);
      glow(shipMesh, (0 - 0.46) * 14.2 - 0.7, 1.4, 0, 4.6, '#ff8a30', 0.28 * P.lights);
      glow(inside, tower.x, tower.y, tower.z + 0.4, 5, '#ffd28a', 1.0 * P.lights);
    }
    if (P.beam > 0) {
      const cone = new THREE.ConeGeometry(1.5, 15, 28, 10, true).translate(0, -7.5, 0).rotateZ(Math.PI / 2);
      const mat = material('BottleBeam', /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying float vFar;
        void main() {
          vFar = position.x / 15.0;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          vNormal = mat3(modelMatrix) * normal;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`, /* glsl */ `
        uniform float uBeam;
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying float vFar;
        void main() {
          vec3 N = vNormal / max(length(vNormal), 1e-4);
          float face = abs(dot(N, normalize(cameraPosition - vWorld)));
          float a = face * face * (1.0 - clamp(vFar, 0.0, 1.0)) * smoothstep(0.0, 0.05, vFar) * smoothstep(9.4, 7.6, length(vWorld.yz));
          gl_FragColor = vec4(vec3(1.0, 0.82, 0.5) * a * uBeam * (0.75 + 0.5 * dsNoise(vWorld.xz * 0.6 + uTime * 0.2)), 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide });
      mat.uniforms = { ...u, uBeam: { value: P.beam } };
      beam = new THREE.Group();
      for (const s of [1, -1]) {
        const m = new THREE.Mesh(cone, mat);
        m.rotation.y = s > 0 ? 0 : Math.PI;
        m.renderOrder = 5;
        beam.add(m);
      }
      beam.position.copy(tower);
      inside.add(beam);
    }

    // --- gulls --------------------------------------------------------------------------------------
    const wing = new THREE.BufferGeometry();
    wing.setAttribute('position', new THREE.Float32BufferAttribute([-0.12, 0, 0, 0.12, 0, 0, 0.02, 0.08, 0.36, 0.12, 0, 0, 0.06, 0.06, 0.36, -0.08, 0.02, 0.72], 3));
    const gulls = new THREE.InstancedMesh(wing, new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin('#fff6ea', name === 'moonlit' ? 0.25 : name === 'storm' ? 0.4 : 1.1)), side: THREE.DoubleSide, fog: false }), 12);
    gulls.frustumCulled = false;
    inside.add(gulls);
    const birds = Array.from({ length: 6 }, (_, i) => ({ r: rng.range(1.6, 3.6), y: rng.range(1.0, 5.4), w: rng.range(0.35, 0.6) * (i % 2 ? 1 : -1), p: rng.range(0, 6.28), cx: i < 3 ? -9 : rng.range(9, 13), cz: rng.range(0, 2.4), b: rng.range(6, 9) }));

    // --- the wood of the sill, with everything the bottle throws on it ---------------------------------
    {
      const g = new THREE.PlaneGeometry(260, 180).rotateX(-Math.PI / 2).translate(0, TABLE, 20);
      const table = new THREE.Mesh(g, material('BottleTable', /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vWorld = position;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`, LIGHT_GLSL + /* glsl */ `
        uniform vec3 uShallow;
        uniform float uCaustic;
        varying vec3 vWorld;
        float radiusOf(float x) {
          float r = ${R.toFixed(1)} * smoothstep(-18.2, -16.0, x);
          r = mix(r, 4.0, smoothstep(14.5, 22.5, x));
          return x > 31.0 ? 3.3 : r;
        }
        void main() {
          vec2 p = vWorld.xz;
          // long boards, each with its own run of grain
          float bw = 13.0;
          float id = floor((p.y + 4.0) / bw);
          float at = (p.y + 4.0) - id * bw;
          vec2 q = vec2(p.x + id * 37.0, p.y);
          float wob = dsNoise(q * vec2(0.03, 0.16)) * 5.0;
          float ring = 0.5 + 0.5 * sin((q.y + wob) * 1.5 + dsNoise(q * vec2(0.06, 0.5)) * 5.0);
          float px = max(fwidth(q.y), 1e-4);
          float f1 = 1.0 - smoothstep(0.03, 0.09, px);
          float f2 = 1.0 - smoothstep(0.012, 0.035, px);
          float fine = mix(0.5, dsNoise(q * vec2(0.4, 6.0)), f1) * 0.55 + mix(0.5, dsNoise(q * vec2(1.0, 15.0)), f2) * 0.45;
          vec3 c = mix(vec3(0.1, 0.05, 0.024), vec3(0.3, 0.17, 0.085), 0.18 + 0.42 * ring + 0.4 * (fine - 0.3));
          c *= 0.82 + 0.3 * dsHash12(vec2(id, 3.0));
          c *= 1.0 - 0.45 * smoothstep(0.66, 0.85, mix(0.5, dsNoise(q * vec2(0.5, 9.0) + 5.0), f1));
          float seam = min(at, bw - at);
          c *= mix(0.16, 1.0, smoothstep(0.03, 0.22, seam));
          vec3 N = normalize(vec3((fine - 0.5) * 0.05, 1.0, (dsNoise(q * vec2(0.3, 6.0)) - 0.5) * 0.09));

          // sunlight: straight on the wood, or gathered by the glass and water into bright lines
          vec2 L2 = uSunDir.yz / max(length(uSunDir.yz), 1e-3);
          vec2 r2 = vWorld.yz;
          float off = r2.x * L2.y - r2.y * L2.x;
          float s = -dot(r2, L2) / max(length(uSunDir.yz), 1e-3);
          float x0 = vWorld.x + s * uSunDir.x;
          float rad = radiusOf(x0);
          float in0 = smoothstep(-18.6, -17.4, x0) * (1.0 - smoothstep(30.8, 31.6, x0));
          float v = off / max(rad, 0.5);
          float a = abs(v);
          float mask = in0 * (1.0 - smoothstep(0.97, 1.03, a));
          float ship = shadowAt(vWorld, vec3(0.0, 1.0, 0.0), 0.004);
          float wav = dsNoise(vec2(x0 * 0.45 + uTime * 0.25, v * 3.0 - uTime * 0.15)) - 0.5;
          float wav2 = dsNoise(vec2(x0 * 1.1 - uTime * 0.35, v * 5.0 + uTime * 0.2)) - 0.5;
          float vv = v + 0.17 * wav + 0.07 * wav2;
          float focus = 5.6 * exp(-sq((vv - 0.42) / 0.075)) + 1.3 * exp(-sq((vv - 0.62) / 0.16));
          float web = 1.0 - abs(wav * 2.0 + wav2 * 1.2);
          focus += 0.95 * pow(max(web, 0.0), 7.0) * smoothstep(0.1, 0.4, vv);
          focus += 1.1 * exp(-sq((a - 0.93) / 0.025));
          vec3 passed = mix(vec3(0.42), mix(vec3(1.0), uShallow * 1.5, 0.45) * 0.3, smoothstep(0.1, 0.35, v)) * mix(0.45, 1.0, ship) + mix(vec3(1.0), uShallow * 1.6, 0.35) * focus * uCaustic * mix(0.6, 1.0, ship);
          passed *= 1.0 - 0.55 * smoothstep(0.9, 1.0, a);
          vec3 sun = uSunColor * uSunDir.y * mix(vec3(ship), passed, mask);
          // the window frame's own shadow lies across the boards
          vec2 wp = vWorld.xy + uSunDir.xy * ((${BACK.toFixed(1)} - vWorld.z) / min(uSunDir.z, -0.1));
          float pane = band(-58.0, 44.0, 2.0, wp.x) * (1.0 - 0.8 * max(band(-27.0, -23.0, 1.2, wp.x), max(band(11.0, 15.0, 1.2, wp.x), band(29.0, 32.0, 1.2, wp.y)))) * step(wp.y, 76.0);
          sun *= mix(0.12, 1.0, pane);
          // contact shade under the bottle and its cradle
          float ao = 1.0 - 0.62 * exp(-sq(max(abs(p.y) - 3.0, 0.0) / 5.0)) * smoothstep(-21.0, -15.0, p.x) * (1.0 - smoothstep(17.0, 27.0, p.x));
          ao *= 1.0 - 0.75 * exp(-sq(max(length(p - vec2(-23.5, 11.5)) - 4.2, 0.0) / 1.3));
          ao *= 1.0 - 0.7 * exp(-sq(max(length(p - vec2(23.0, 11.5)) - 3.0, 0.0) / 1.0));
          vec3 light = sun + (mix(uHemiDown, uHemiUp, 0.8) + lampAt(vWorld, N) + uFlash * 0.5) * ao;
          vec3 col = c * light;
          // varnish: a long soft mirror of the window
          vec3 V = normalize(cameraPosition - vWorld);
          vec3 Rv = reflect(-V, N);
          float fr = 0.035 + 0.6 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
          vec3 mirror = roomAt(vWorld, Rv, 9.0);
          // the bottle stands in the way of part of that mirror
          float tz = (vWorld.z) / max(-Rv.z, 0.05);
          vec2 hit = vec2(vWorld.x + Rv.x * tz, vWorld.y + Rv.y * tz);
          float block = step(0.0, vWorld.z) * (1.0 - smoothstep(0.86, 1.06, abs(hit.y) / max(radiusOf(hit.x), 0.5))) * smoothstep(-19.0, -17.0, hit.x) * (1.0 - smoothstep(33.0, 35.0, hit.x));
          mirror = mix(mirror, mirror * 0.35 + uShallow * uHemiUp * 0.25, block);
          col += mirror * fr * mix(0.6, 1.1, fine) * ao;
          gl_FragColor = vec4(col, 1.0);
        }`));
      table.frustumCulled = false;
      scene.add(table);
      table.userData.noShadow = true;
      room.userData.noShadow = true;
    }

    // --- the glass -------------------------------------------------------------------------------------
    const glassGeo = new THREE.LatheGeometry(PROFILE.flatMap(([x, r], i) => {
      // round the straight runs into a smooth curve
      if (i === 0 || i >= PROFILE.length - 2) return [new THREE.Vector2(Math.max(r, 0.01), x)];
      const [x0, r0] = PROFILE[i];
      const [x1, r1] = PROFILE[i + 1];
      const [xa, ra] = PROFILE[i - 1];
      const [xb, rb] = PROFILE[i + 2];
      return [0, 1 / 3, 2 / 3].map((t) => {
        const h = (a, b, c, d) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
        const smooth = x0 > -17 && x1 < 28;
        return new THREE.Vector2(smooth ? h(ra, r0, r1, rb) : lerp(r0, r1, t), smooth ? h(xa, x0, x1, xb) : lerp(x0, x1, t));
      });
    }), coarse ? 96 : 160).rotateZ(-Math.PI / 2);
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: coarse ? 2 : 4 });
    u.uInside.value = target.texture;
    const glass = new THREE.Mesh(glassGeo, material('BottleGlass', /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      void main() {
        vWorld = position;
        vNormal = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`, /* glsl */ `
      uniform sampler2D uInside;
      uniform mat4 uProj;
      uniform vec3 uGlass;
      uniform vec4 uAir;
      varying vec3 vWorld;
      varying vec3 vNormal;
      vec2 screenOf(vec3 p) {
        vec4 c = uProj * vec4(p, 1.0);
        return clamp(c.xy / max(c.w, 0.1) * 0.5 + 0.5, 0.001, 0.999);
      }
      void main() {
        vec3 N = normalize(vNormal + vec3(1e-5, 0.0, 0.0));
        vec3 V = normalize(cameraPosition - vWorld);
        // old glass: very slightly uneven
        vec3 wob = vec3(dsNoise(vWorld.xy * 0.32 + 3.0), dsNoise(vWorld.yz * 0.36 + 8.0), dsNoise(vWorld.zx * 0.3)) - 0.5;
        vec3 Nw = normalize(N + wob * 0.05);
        float nv = clamp(dot(Nw, V), 0.0, 1.0);
        float edge = 1.0 - nv;
        vec3 bent = refract(-V, Nw, 1.0 / 1.5);
        float reach = 1.0 + 9.0 * pow(edge, 5.0);
        vec3 q = vWorld + (bent + V) * reach;
        vec3 seen;
        // colours part a little at the rim
        vec3 fringe = (bent + V) * 0.55 * pow(edge, 4.0);
        seen.r = texture2D(uInside, screenOf(q - fringe)).r;
        seen.g = texture2D(uInside, screenOf(q)).g;
        seen.b = texture2D(uInside, screenOf(q + fringe)).b;
        float thick = 0.5 + 9.0 * pow(edge, 3.0) + 2.5 * smoothstep(-16.0, -18.0, vWorld.x);
        seen *= pow(max(uGlass, 0.01), vec3(thick));
        // the rim gathers light from behind, with a dark line just inside it
        seen *= 1.0 - 0.6 * exp(-sq((edge - 0.8) / 0.09));
        seen += (uOutLow * 0.5 + uSunColor * 0.05) * uGlass * 0.5 * exp(-sq((edge - 0.95) / 0.035));
        vec3 col = seen;
        // seeds: tiny bubbles in the glass
        vec2 sq = vec2(vWorld.x, atan(vWorld.z, vWorld.y + 1e-3) * 9.0) * 0.42;
        float sh = dsHash12(floor(sq));
        float sd = length((fract(sq) - 0.5 - 0.28 * vec2(cos(sh * 50.0), sin(sh * 70.0))) * vec2(0.6, 1.0));
        float seed = step(0.93, sh);
        col += seed * max(0.0, smoothstep(0.045, 0.03, sd) - 0.9 * smoothstep(0.03, 0.016, sd)) * 0.12 * (uOutLow + uHemiGlow());
        // reflections: outside skin, then the inside of the far wall
        float fr = 0.04 + 0.96 * pow(edge, 5.0);
        vec3 Rv = reflect(-V, Nw);
        vec3 mirror = roomAt(vWorld, Rv, 1.6);
        col += mirror * fr * 0.9;
        vec2 o = vWorld.yz - V.yz * 0.05;
        vec2 dyz = -V.yz;
        float A = max(dot(dyz, dyz), 1e-4);
        float B = dot(o, dyz);
        float C = dot(o, o) - ${f((R - WALL) * (R - WALL))};
        float disc = B * B - A * C;
        if (disc > 0.0) {
          float t = (-B + sqrt(disc)) / A;
          vec3 far = vWorld - V * t;
          if (far.y > ${f(LEVEL)} && abs(far.x) < 14.0) {
            vec3 Nb = vec3(0.0, -far.yz / ${f(R - WALL)}) + wob * 0.04;
            vec3 back = roomAt(far, reflect(-V, normalize(Nb + vec3(1e-5))), 2.0);
            col += back * 0.045;
          }
        }
        float hot = pow(max(dot(Rv, uSunDir), 0.0), 1400.0);
        col += uSunColor * (hot * 16.0 + pow(max(dot(Rv, uSunDir), 0.0), 60.0) * 0.12) * smoothstep(0.0, 0.2, fr + 0.15);
        gl_FragColor = vec4(col, 1.0);
      }`.replace('uHemiGlow()', '0.1')));
    glass.frustumCulled = false;
    glass.userData.noShadow = true;
    scene.add(glass);

    // --- dust in the light ---------------------------------------------------------------------------------
    {
      const n = coarse ? 90 : 220;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-42, 46), rng.range(-11, 26), rng.range(-34, 26)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      const dust = new THREE.Points(g, new THREE.ShaderMaterial({
        name: 'BottleDust',
        uniforms: { uTime: u.uTime, uColor: { value: colour(P.sunColor).multiplyScalar(0.16) }, uPx: { value: 700 } },
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform float uPx;
          varying float vA;
          void main() {
            vec3 p = position + vec3(sin(uTime * 0.11 + aSeed * 40.0), sin(uTime * 0.07 + aSeed * 90.0) * 0.8, cos(uTime * 0.09 + aSeed * 60.0)) * 2.4;
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float z = max(-mv.z, 1.0);
            vA = (0.4 + 0.6 * sin(uTime * (0.4 + aSeed) + aSeed * 80.0)) * smoothstep(8.0, 20.0, z);
            gl_PointSize = clamp(uPx * (0.1 + 0.16 * aSeed) / z * 1.1, 1.0, 9.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying float vA;
          void main() {
            vec2 p = gl_PointCoord * 2.0 - 1.0;
            gl_FragColor = vec4(uColor * max(vA, 0.0) * smoothstep(1.0, 0.2, length(p)), 1.0);
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      dust.frustumCulled = false;
      dust.renderOrder = 8;
      dust.userData.noShadow = true;
      scene.add(dust);
      addUpdater((t, cam, h) => { dust.material.uniforms.uPx.value = h; });
    }

    // --- shadows, and the picture inside the bottle --------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    const sunCam = new THREE.OrthographicCamera(-38, 38, 26, -26, 1, 200);
    sunCam.position.copy(sunDir).multiplyScalar(90).add(new THREE.Vector3(3, -4, 6));
    sunCam.lookAt(3, -4, 6);
    sunCam.updateMatrixWorld();
    sunCam.updateProjectionMatrix();
    u.uShadowMatrix.value.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);
    u.uShadowMap.value = depth;
    const caster = new THREE.Scene();
    const casterShip = new THREE.Mesh(shipMesh.geometry, flat);
    const casterIslet = new THREE.Mesh(islet.geometry, flat);
    const casterSill = new THREE.Mesh(sill.geometry, flat);
    for (const c of [casterShip, casterIslet, casterSill]) {
      c.matrixAutoUpdate = false;
      c.frustumCulled = false;
      caster.add(c);
    }

    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      target.dispose();
      map.dispose();
      depth.dispose();
      flat.dispose();
    };
    scene.add(keeper);

    const M = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    const E = new THREE.Euler();
    const X = new THREE.Vector3();
    const S = new THREE.Vector3();
    const size = new THREE.Vector2();
    const shipX = 3.4;

    function update(t) {
      // the ship rides the waves under her
      const a = P.wave;
      const h = (x, z) => waveJs(x, z, t, a);
      const [b, s, p, q] = [h(shipX + 4.5, 0), h(shipX - 4.5, 0), h(shipX, 1.6), h(shipX, -1.6)];
      ship.position.set(shipX, (b + s + p + q) / 4 + 0.05, 0.15 * Math.sin(t * 0.23));
      ship.rotation.set((q - p) / 3.2 * 0.55 + 0.055 + 0.02 * a * Math.sin(t * 0.9), 0.02 * Math.sin(t * 0.17), Math.atan2(b - s, 9) * 0.9);
      ship.updateMatrixWorld(true);
      u.uShip.value.copy(ship.position);
      if (beam) beam.rotation.y = -t * 0.5;
      if (P.flash) {
        // lightning inside the bottle, never longer than half a second
        const beat = 6.5;
        const k = Math.floor(t / beat);
        const at = (t - k * beat) - 1.5 - 3 * (Math.sin(k * 91.7) * 0.5 + 0.5);
        u.uFlash.value = at > 0 && at < 0.6 ? 0.9 * Math.exp(-at * 9) + 0.6 * Math.exp(-Math.pow((at - 0.24) * 16, 2)) : 0;
      }
      birds.forEach((d, i) => {
        const ang = t * d.w + d.p;
        const flap = Math.sin(t * d.b + d.p) * 0.5 * (0.4 + 0.6 * Math.max(0, Math.sin(t * 0.5 + d.p)));
        X.set(d.cx + Math.cos(ang) * d.r, d.y + 0.4 * Math.sin(t * 0.4 + d.p), d.cz + Math.sin(ang) * d.r * 0.7);
        for (const side of [1, -1]) {
          E.set(-side * flap, -ang - (d.w > 0 ? Math.PI / 2 : -Math.PI / 2), 0, 'YXZ');
          gulls.setMatrixAt(i * 2 + (side > 0 ? 0 : 1), M.compose(X, Q.setFromEuler(E), S.set(0.8, 0.8, 0.8 * side)));
        }
      });
      gulls.instanceMatrix.needsUpdate = true;

      const before = renderer.getRenderTarget();
      shipMesh.updateMatrixWorld(true);
      casterShip.matrix.copy(shipMesh.matrixWorld);
      islet.updateMatrixWorld(true);
      casterIslet.matrix.copy(islet.matrixWorld);
      casterShip.matrixWorldNeedsUpdate = casterIslet.matrixWorldNeedsUpdate = true;
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(caster, sunCam);

      renderer.getDrawingBufferSize(size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      u.uProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      inside.visible = true;
      glass.visible = false;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(before);
      inside.visible = false;
      glass.visible = true;
    }

    const yaw0 = P.sun[0] > 0 ? 0.3 : 0.26;
    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const yaw = yaw0 + 0.17 * Math.sin(t * 0.05) + tall * 0.62;
        const dist = (45 + 2.5 * Math.sin(t * 0.037)) * lerp(1, 1.62, tall) * (camera.aspect > 2 ? 0.95 : 1);
        const up = 9.5 + 2.2 * Math.sin(t * 0.043 + 1) + tall * 6;
        look.set(lerp(4.2, 2.5, tall), lerp(-2.6, -1.6, tall), 0);
        pos.set(look.x + Math.sin(yaw) * dist, up, Math.cos(yaw) * dist);
      },
    };
  },
};
