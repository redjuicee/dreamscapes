import * as THREE from 'three';
import { FOG_LINE } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createFlutter, foliageMaterial, leafyShrub, leafyTree, plant } from '../flora.js';
import { clamp, lerp, lin, makeRng, sunDirection } from '../util.js';
import { SHADOW_GLSL, sunShadow, surfaces } from './tulipMills.js';

// An old avenue in the one month when its trees are blue. The crowns meet over the rails; sun comes
// down in coins; fallen blossom has drifted along the kerbs, and the little yellow tram takes its time.
//
// Units are metres. The street is y = 0 and runs along -z; its rails are left of the middle.

const KERB = 4.7;
const FRONT = 11.4; // the house fronts
const TREE = 6.5;
const RAIL = -1.9; // middle of the track
const END = -150;

const MOODS = {
  morning: {
    az: [25, 31], el: [43, 47],
    sky: { zenith: '#4a86d8', horizon: '#ffeccc', ground: '#9a8aa0', skyCurve: 0.8, sunColor: ['#fff0cc', 1.3], glow: [0.5, 6, 0, 1], horizonGlow: 0.4 },
    fog: { density: 0.0024, falloff: 0.03, tint: ['#e8e0f4', 0.5] },
    sun: ['#ffe2ae', 3.7], skyL: ['#b4b4d8', 0.52], bounce: ['#c4a89c', 0.36],
    bloom: ['#46389c', '#8674e4', '#cabcff'], tint: '#ffe8e0', glow: 1.0, exposure: 0.92, post: [0.32, 0.55, 1.05], rays: { strength: 0.2, threshold: 1.5, tint: '#ffeed0' },
    grade: { contrast: 1.1, saturation: 1.14, lift: '#0c0a24', gain: '#fffaf0' },
  },
  evening: {
    az: [15, 19], el: [15, 17],
    sky: { zenith: '#6a78c4', horizon: '#ffb870', ground: '#a08088', skyCurve: 0.8, sunColor: ['#ffa050', 2.2], glow: [0.7, 6, 0, 1], horizonGlow: 0.7 },
    fog: { density: 0.0044, falloff: 0.03, tint: ['#ffc494', 0.4] },
    sun: ['#ffb060', 5.2], skyL: ['#9298e0', 0.5], bounce: ['#b08c90', 0.32],
    bloom: ['#3c3096', '#7a68e0', '#c8b0ff'], tint: '#ffd8d0', glow: 1.0, exposure: 0.9, post: [0.36, 0.6, 1.0], rays: { strength: 0.26, threshold: 1.5, tint: '#ffd8a0' }, lamps: 0.7,
    grade: { contrast: 1.12, saturation: 1.12, lift: '#140a28', gain: '#fff6ea' },
  },
  rain: {
    az: [30, 34], el: [50, 54],
    sky: { zenith: '#8a94ac', horizon: '#d4d2da', ground: '#8c8896', skyCurve: 0.8, sunColor: ['#e8e8f0', 0.4], glow: [0.3, 4, 0, 1], horizonGlow: 0.2 },
    fog: { density: 0.0115, falloff: 0.02, tint: ['#bcbacc', 0.75] },
    sun: ['#e4e2ee', 0.5], skyL: ['#b8bce0', 1.05], bounce: ['#9a8cb0', 0.45],
    bloom: ['#46389c', '#7e6ce0', '#b4a8fa'], tint: '#ffffff', glow: 0.25, exposure: 0.98, post: [0.42, 0.6, 0.9], lamps: 1, wet: 1,
    grade: { contrast: 1.14, saturation: 1.16, lift: '#0a0c20', gain: '#fbfaff' },
  },
  dusk: {
    az: [-20, -14], el: [24, 28],
    sky: { zenith: '#1c2c66', horizon: '#8a6cb0', ground: '#30284c', skyCurve: 0.8, sunColor: ['#a090e0', 0.3], glow: [0.2, 4, 0, 1], horizonGlow: 0.2, stars: 0.5 },
    fog: { density: 0.0085, falloff: 0.025, tint: ['#5a4c8c', 0.7] },
    sun: ['#8890e0', 0.55], skyL: ['#6a72c8', 0.62], bounce: ['#5a4a84', 0.36],
    bloom: ['#382c80', '#6a5cc0', '#a496ea'], tint: '#ffffff', glow: 0.15, exposure: 1.12, post: [0.6, 0.65, 0.85], lamps: 1.7, windows: 1, wet: 0.45,
    grade: { contrast: 1.12, saturation: 1.12, lift: '#08081e', gain: '#fffaff' },
  },
};

const STREET_GLSL = /* glsl */ `
uniform float uLamps;
uniform float uWet;
uniform vec3 uBlue;
uniform float uTram;   // where the front of the tram is
uniform vec4 uLampAt[8];
// what a wet stone or a window sees: blossom overhead, painted fronts at the sides, the sky down the street
vec3 streetEnv(vec3 P, vec3 R) {
  R.y = abs(R.y) + 0.02;
  vec3 sky = atmoBase(R);
  float tx = (R.x > 0.0 ? ${FRONT.toFixed(1)} - P.x : ${(-FRONT).toFixed(1)} - P.x) / (abs(R.x) < 1e-3 ? 1e-3 : R.x);
  tx = max(tx, 0.0);
  vec3 h = P + R * tx;
  vec3 wall = mix(vec3(0.75, 0.5, 0.42), vec3(0.8, 0.74, 0.6), dsNoise(vec2(h.z * 0.13, R.x > 0.0 ? 3.0 : 9.0)));
  wall *= (uSkyC * 0.5 + uBounceC * 0.6 + uSunC * 0.05);
  vec3 col = mix(sky, wall, (1.0 - smoothstep(9.0, 11.0, h.y)) * (1.0 - smoothstep(60.0, 110.0, tx)));
  float tc = max(8.5 - P.y, 0.1) / R.y;
  vec3 c = P + R * tc;
  float roof = (1.0 - smoothstep(7.0, 11.0, abs(c.x))) * (1.0 - smoothstep(60.0, 120.0, tc)) * smoothstep(0.32, 0.52, dsNoise(c.xz * 0.8) * 0.6 + dsNoise(c.xz * 2.7) * 0.4);
  return mix(col, uBlue * (uSkyC * 0.7 + uSunC * 0.22), roof);
}
vec3 lampLight(vec3 P, vec3 N) {
  vec3 s = vec3(0.0);
  if (uLamps <= 0.0) return s;
  for (int i = 0; i < 8; i++) {
    vec3 d = uLampAt[i].xyz - P;
    float r2 = dot(d, d);
    if (r2 > 260.0) continue;
    d /= max(sqrt(r2), 0.05);
    s += (max(dot(N, d), 0.0) * 0.85 + 0.15) / (1.0 + r2 * 0.16) * smoothstep(260.0, 120.0 + 1.0, r2 + 0.0);
  }
  return s * uLamps * vec3(1.0, 0.62, 0.3) * 1.5;
}
// fallen blossom, close by as single petals, further off as a drift of colour
float drift(vec2 p) {
  float k = 0.12 + 0.95 * (dsNoise(p * 0.34) - 0.42) + 0.4 * (dsNoise(p * 1.1 + 7.0) - 0.5);
  float kerb = 1.0 - smoothstep(0.0, 0.8, abs(abs(p.x) - ${(KERB - 0.25).toFixed(2)}));
  k += kerb * 0.5 + 0.1 * smoothstep(3.0, 4.4, abs(p.x)) - 0.24 * smoothstep(${(KERB + 0.4).toFixed(1)}, ${(KERB + 1.4).toFixed(1)}, abs(p.x));
  // the tram keeps its own way clear
  float t = abs(abs(p.x - ${RAIL.toFixed(2)}) - 0.72);
  k -= 0.6 * (1.0 - smoothstep(0.05, 0.28, t));
  k -= 0.16 * (1.0 - smoothstep(1.0, 1.5, abs(p.x - ${RAIL.toFixed(2)})));
  return clamp(k, 0.0, 1.0);
}
vec2 petals(vec2 p, float px, float k) {
  // x how much of it is covered, y brightness of the petal
  float cover = 0.0, tone = 1.0;
  float fine = 1.0 - smoothstep(0.012, 0.04, px);
  if (fine > 0.0) for (int l = 0; l < 2; l++) {
    vec2 q = p * (11.0 + float(l) * 3.3) + float(l) * 17.0;
    vec2 id = floor(q);
    float h = dsHash12(id), a = dsHash12(id + 5.0) * 6.283;
    vec2 f = fract(q) - 0.5 - (vec2(dsHash12(id + 9.0), dsHash12(id + 13.0)) - 0.5) * 0.4;
    f = mat2(cos(a), sin(a), -sin(a), cos(a)) * f;
    float d = 0.34 - length(f * vec2(1.0, 1.9));
    float on = step(h, k * 1.15) * smoothstep(-0.02, 0.05, d);
    if (on > 0.0) { cover = max(cover, on); tone = 0.7 + 0.7 * dsHash12(id + 21.0) + 0.25 * f.x; }
  }
  return vec2(mix(k * 0.8, cover, fine), mix(1.0, tone, fine));
}
`.replace('smoothstep(260.0, 120.0 + 1.0, r2 + 0.0)', '(1.0 - smoothstep(120.0, 260.0, r2))');

const KINDS = /* glsl */ `
  vec2 u = abs(N.x) > 0.6 ? vP.zy : (abs(N.y) > 0.6 ? vP.xz : vP.xy);
  if (kind == 1.0) {
    // limewash, streaked under the ledges, worn at the foot
    float a = dsFbm(u * 0.6 + vC.r * 30.0);
    c *= 0.72 + 0.52 * a;
    float streak = dsNoise(vec2(u.x * 6.0, u.y * 0.4)) * dsNoise(vec2(u.x * 15.0, u.y * 0.7 + 4.0));
    c *= 1.0 - 0.4 * smoothstep(0.3, 0.6, streak);
    c = mix(c * vec3(0.62, 0.58, 0.6), c, smoothstep(0.1, 1.5, vP.y + (a - 0.5) * 1.6));
    c *= 0.94 + 0.12 * mix(0.5, dsNoise(u * 40.0), near);
  } else if (kind == 2.0) {
    c *= 0.74 + 0.4 * dsFbm(u * 2.4) + 0.08 * dsNoise(u * 30.0) * near;
  } else if (kind == 3.0) {
    // louvred shutters
    float s = fract(vP.y / 0.07);
    c *= mix(0.62 + 0.55 * smoothstep(0.0, 0.7, s) - 0.45 * smoothstep(0.82, 1.0, s), 0.84, smoothstep(9.0, 24.0, dist));
  } else if (kind == 4.0) {
    // window glass: dark rooms, the street, some with a lamp on
    c = vec3(0.015, 0.016, 0.022);
    gloss = 1.0; tight = 300.0;
    N += (vec3(dsNoise(u * 2.1), dsNoise(u * 2.1 + 4.0), dsNoise(u * 2.1 + 8.0)) - 0.5) * 0.06;
    glow *= 0.65 + 0.5 * dsNoise(u * vec2(3.0, 1.2));
  } else if (kind == 5.0) {
    // ironwork, cut from the panel: bars, rings and pairs of scrolls (the panel's own metres are in the colour)
    vec2 q = vC.xy;
    float w = 0.011 + 0.0011 * dist * 0.6;
    float bar = abs(fract(q.x / 0.24) - 0.5) * 0.24;
    float s = 0.12 - bar;
    s = min(s, min(abs(q.y - 0.03), min(abs(q.y - 0.22), min(abs(q.y - 0.74), abs(q.y - 0.94) - 0.012))));
    vec2 cell = vec2((fract(q.x / 0.24) - 0.5) * 0.24, q.y);
    if (q.y > 0.22 && q.y < 0.74) {
      float cx = abs(cell.x) - 0.055;
      s = min(s, abs(length(vec2(cx, cell.y - 0.36)) - 0.05));
      s = min(s, abs(length(vec2(cx, cell.y - 0.6)) - 0.05));
      s = min(s, abs(length(vec2(cell.x, (cell.y - 0.48) * 0.8)) - 0.062));
    } else if (q.y > 0.74) s = min(s, abs(length(cell - vec2(0.0, 0.84)) - 0.075));
    else s = min(s, abs(length(cell - vec2(0.0, 0.125)) - 0.075));
    if (s > w) discard;
    c = vec3(0.022, 0.024, 0.03);
    gloss = 0.35;
  } else if (kind == 6.0) {
    gloss = 0.4; tight = 80.0; // painted iron and brass
  } else if (kind == 7.0) {
    // coach paint
    gloss = 0.6; tight = 260.0;
    c *= 0.92 + 0.12 * dsNoise(u * 1.4);
    glow += c * (uSkyC * 0.55 + uSunC * 0.05);
    if (N.y > 0.45) { vec2 pt = petals(vL.xz * 1.0, fwidth(vL.x), 0.38); c = mix(c, uBlue * pt.y, pt.x); gloss *= 1.0 - pt.x; }
  } else if (kind == 8.0) {
    float g = dsNoise(vec2(vL.x * 4.0 + vL.z, vL.y * 30.0));
    c *= 0.7 + 0.5 * g;
    if (N.y > 0.8) { vec2 pt = petals(vP.xz, fwidth(vP.x) + fwidth(vP.z), 0.24); c = mix(c, uBlue * pt.y, pt.x); }
  } else if (kind == 9.0) {
    // clay roof
    float r = sin((abs(N.x) > abs(N.z) ? vP.z : vP.x) * 30.0);
    c *= (0.8 + 0.3 * r * (1.0 - smoothstep(16.0, 44.0, dist))) * (0.7 + 0.6 * dsNoise(vP.xz * 1.6));
  }`;

const LIGHT = /* glsl */ `
  float sunny = sunShadow(vP, N);
  ao = 0.5 + 0.5 * smoothstep(-0.5, 5.0, vP.y);
  vec3 lamp = lampLight(vP, N);
  if (kind != 4.0) glow += c * lamp;
  // wet stones hold a long shaking picture of every lamp
  if (uWet > 0.0 && N.y > 0.7) {
    vec3 r = reflect(-V, N);
    for (int i = 0; i < 9; i++) {
      vec3 at = i < 8 ? uLampAt[min(i, 7)].xyz : vec3(${RAIL.toFixed(2)}, 1.1, uTram);
      vec3 d = at - vP;
      d /= max(length(d), 0.05);
      float side = dot(r, vec3(d.z, 0.0, -d.x)), lift = r.y - d.y;
      glow += vec3(1.0, 0.66, 0.34) * exp(-side * side * 900.0 - lift * lift * 40.0) * step(0.0, dot(r, d)) * uWet * uLamps * 0.75 * clamp(gloss, 0.0, 1.0);
    }
  }`;

export default {
  id: 'jacaranda-avenue',
  title: 'Jacaranda Avenue',
  subtitle: 'A blue tunnel of blossom, and the yellow tram in no hurry at all',
  swatch: ['#7a66e0', '#f4c030'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['morning', 'evening', 'rain', 'dusk'])];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    const L = sunDirection(rng.range(...M.az), rng.range(...M.el));
    atmo.set({ ...M.sky, sunDir: L, fog: { base: 0, ...M.fog }, clouds: { cover: 0.42, scale: 1.1, lit: [M.sky.horizon, 1.1], shade: [M.sky.zenith, 1.1], opacity: 0.7, height: 0.2, wind: [0.004, 0.001] } });
    const v3 = (c) => new THREE.Vector3(...c);

    const shadow = sunShadow(renderer, { sunDir: L, center: [0, 3, -30], half: [22, 46], depth: 260, size: COARSE ? 1024 : 2048, soft: 3.2, bias: 0.09 });
    const lampSpots = [[-1, -3], [1, -12], [-1, -24], [1, -34], [-1, -46], [1, -58], [-1, -72], [1, -86]];
    const LAMP = 5.05; // lamps stand at the kerb
    const shared = {
      ...shadow.uniforms,
      uSunC: { value: v3(lin(...M.sun)) }, uSkyC: { value: v3(lin(...M.skyL)) }, uBounceC: { value: v3(lin(...M.bounce)) },
      uLamps: { value: M.lamps ?? 0 }, uWet: { value: M.wet ?? 0 }, uBlue: { value: v3(new THREE.Color(M.bloom[1]).lerp(new THREE.Color(M.bloom[2]), 0.2).toArray()) }, uTram: { value: 0 },
      uLampAt: { value: lampSpots.map(([s, z]) => new THREE.Vector4(s * LAMP, 3.75, z, 0)) },
    };
    const mat = surfaces(atmo, { name: 'Avenue', uniforms: shared, pars: SHADOW_GLSL + STREET_GLSL, code: KINDS, light: LIGHT, env: 'streetEnv(vP, R)' });
    const casts = [], crowns = [];
    const add = (g, material = mat, cast = true) => { const m = new THREE.Mesh(g, material); m.frustumCulled = false; scene.add(m); if (cast) casts.push(m); return m; };

    // ------------------------------------------------------------------------------- the ground
    {
      const xs = [-FRONT - 1, -KERB - 0.32, -KERB - 0.3, -KERB, -KERB + 0.01, 0, KERB - 0.01, KERB, KERB + 0.3, KERB + 0.32, FRONT + 1];
      const ys = [0.15, 0.15, 0.17, 0.17, 0.0, 0.05, 0.0, 0.17, 0.17, 0.15, 0.15];
      const b = builder();
      const zs = [12, 0, -14, -34, -70, END - 30];
      for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
        const kerb = i === 2 || i === 7 || i === 3 || i === 6 ? 1 : 0, walk = i < 2 || i > 7 ? 2 : 0;
        b.quad([xs[i], ys[i], zs[j]], [xs[i + 1], ys[i + 1], zs[j]], [xs[i + 1], ys[i + 1], zs[j + 1]], [xs[i], ys[i], zs[j + 1]], [1, 1, 1], kerb || walk);
      }
      const ground = add(b.geometry(), surfaces(atmo, {
        name: 'AvenueGround', uniforms: shared, pars: SHADOW_GLSL + STREET_GLSL, env: 'streetEnv(vP, R)', light: LIGHT + 'ao = 0.75;',
        code: /* glsl */ `
          vec2 p = vP.xz;
          float px = max(fwidth(p.x), 1e-4) + 0.25 * fwidth(p.y);
          float fine = 1.0 - smoothstep(0.02, 0.07, px);
          float puddle = smoothstep(0.5, 0.62, dsNoise(p * vec2(0.5, 0.33) + 3.0) * 0.7 + dsNoise(p * 1.7) * 0.3);
          float stone = 0.0;
          float dx = p.x - ${RAIL.toFixed(2)};
          float rail = 1.0 - smoothstep(0.03, 0.036 + px, abs(abs(dx) - 0.72));
          float slot = 1.0 - smoothstep(0.012, 0.016 + px, abs(abs(dx) - 0.665));
          if (kind == 0.0) {
            // setts laid in arcs, straight between the rails
            vec2 g;
            if (abs(dx) < 1.05) g = vec2(p.x / 0.2, p.y / 0.13);
            else {
              float bay = 2.1, k = floor(p.x / bay);
              float m = (fract(p.x / bay) - 0.5) * bay;
              g = vec2(m / 0.125, (p.y + 0.34 * m * m - 0.0 * k) / 0.125);
            }
            g.x += 0.5 * mod(floor(g.y), 2.0);
            vec2 f = abs(fract(g) - 0.5);
            stone = dsHash12(floor(g));
            float joint = smoothstep(0.36, 0.47, max(f.x, f.y));
            c = mix(vec3(0.15, 0.14, 0.15), vec3(0.34, 0.3, 0.29), mix(0.5, stone, fine));
            c *= 0.8 + 0.4 * dsNoise(p * 0.8);
            c = mix(c, vec3(0.07, 0.065, 0.07), joint * fine * 0.85);
            vec2 b2 = (fract(g) - 0.5);
            N = normalize(vec3(b2.x * 0.5, 1.0, b2.y * 0.5) * vec3(fine, 1.0, fine) + vec3((dsNoise(p * 9.0) - 0.5) * 0.12, 0.0, 0.0));
            gloss = 0.06 + 0.06 * stone;
          } else if (kind == 1.0) {
            float j = smoothstep(0.47, 0.49, abs(fract(p.y / 0.9) - 0.5)) * step(0.5, N.y);
            c = vec3(0.42, 0.4, 0.4) * (0.75 + 0.4 * dsNoise(p * 5.0)) * (1.0 - 0.6 * j * fine);
            gloss = 0.05;
          } else {
            // the pavement: small black and white stones in waves
            float w = abs(fract((p.y + 0.34 * sin(p.x * 3.4)) / 1.5) - 0.5) * 1.5;
            float ink = smoothstep(-0.03 - px * 2.0, 0.03 + px * 2.0, w - 0.24);
            float band = smoothstep(${(KERB + 0.42).toFixed(2)}, ${(KERB + 0.46).toFixed(2)}, abs(p.x)) * (1.0 - smoothstep(${(FRONT - 1.1).toFixed(2)}, ${(FRONT - 1.05).toFixed(2)}, abs(p.x)));
            vec2 g = p / 0.075 + 0.3 * vec2(dsNoise(p * 9.0), dsNoise(p * 9.0 + 5.0));
            vec2 f = abs(fract(g) - 0.5);
            stone = dsHash12(floor(g));
            c = mix(vec3(0.07, 0.07, 0.08), vec3(0.6, 0.55, 0.49), max(ink, 1.0 - band));
            c *= 0.76 + 0.4 * mix(0.5, stone, fine);
            c = mix(c, c * 0.45, smoothstep(0.38, 0.48, max(f.x, f.y)) * fine * 0.7);
            gloss = 0.1;
            // a square of earth round each tree
            vec2 t = vec2(abs(p.x) - ${TREE.toFixed(1)}, abs(fract(p.y / 8.6 + 0.5) - 0.5) * 8.6);
            float pit = smoothstep(0.6, 0.57, max(abs(t.x), abs(t.y)) + 0.0);
            c = mix(c, vec3(0.1, 0.075, 0.07) * (0.6 + 0.8 * dsNoise(p * 14.0)), pit);
          }
          float wet = uWet * mix(0.35, 1.0, puddle);
          c *= 1.0 - 0.45 * uWet;
          N = normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.75 * wet) + vec3(0.0, 1e-3, 0.0));
          gloss = uWet > 0.0 ? mix(gloss, 1.0, wet * 0.85) : 0.0;
          tight = mix(60.0, 400.0, wet);
          if (kind == 0.0) { c = mix(c, vec3(0.38, 0.36, 0.36), rail * 0.9); gloss = mix(gloss, 0.75, rail); c = mix(c, vec3(0.02), slot * 0.9); }
          float k = vN.y > 0.5 ? drift(p) * (1.0 - 0.35 * uWet) : 0.0;
          vec2 pt = petals(p, px, k);
          c = mix(c, uBlue * mix(pt.y, 0.95, 0.2) * (0.8 + 0.4 * dsNoise(p * 2.0)), pt.x * (1.0 - rail));
          gloss *= 1.0 - 0.75 * pt.x;
          N = normalize(mix(N, vec3(0.0, 1.0, 0.0), pt.x * 0.6));
          // the tram's lamp runs ahead of it on the stones
          float ahead = vP.z - uTram;
          if (ahead > 0.0) glow += vec3(1.0, 0.7, 0.38) * c * (0.35 + uLamps) * 2.2 * exp(-ahead * 0.22) * exp(-dx * dx * 0.5 / (0.4 + ahead * 0.12));`.replace('smoothstep(0.6, 0.57, max(abs(t.x), abs(t.y)) + 0.0)', '1.0 - smoothstep(0.57, 0.6, max(abs(t.x), abs(t.y)))'),
      }), false);
      shadow.keep(ground);
    }

    // ------------------------------------------------------------------------------- the houses
    const b = builder();
    const stone = lin('#e6ddd0'), iron = lin('#1a1c22'), brass = lin('#c89a48'), clay = lin('#a8553c'), dark = lin('#20242c');
    const paints = ['#e8b8a0', '#f0dcb0', '#d88a78', '#b8ccc4', '#f0e6d8', '#e0a868', '#c4b4d0', '#a8c0d4'];
    const shutters = ['#2c5a54', '#3a5a7a', '#6a4a3a', '#56704a', '#7a3a3a'];
    const pots = [], vines = [];
    const front = (side, zc) => ({ at: (x, y, z, r = 0, rx = 0) => b.at(side * (FRONT - z), y, zc + (side < 0 ? -x : x), (side < 0 ? Math.PI / 2 : -Math.PI / 2) + r, rx), M: (x, y, z) => [side * (FRONT - z), y, zc + (side < 0 ? -x : x)] });
    const balcony = (F, x, y, w, d = 0.75) => {
      F.at(x, y, 0);
      b.box(0, -0.07, d / 2, w + 0.12, 0.14, d + 0.08, stone, 2);
      for (const s of [-1, 1]) b.box(s * (w / 2 - 0.2), -0.28, d * 0.3, 0.14, 0.3, d * 0.6, stone, 2);
      const H = 0.95;
      const pane = (a, c, len) => b.quad(a, c, [c[0], H, c[2]], [a[0], H, a[2]], null, 5, 0, [[0, 0, 0], [len, 0, 0], [len, H, 0], [0, H, 0]]);
      pane([-w / 2, 0, d], [w / 2, 0, d], w);
      pane([-w / 2, 0, 0], [-w / 2, 0, d], d);
      pane([w / 2, 0, d], [w / 2, 0, 0], d);
      b.rod([[-w / 2, H, 0], [-w / 2, H, d], [w / 2, H, d], [w / 2, H, 0]], 0.03, iron, 6, 0, 4);
      if (small.next() < 0.75) for (let i = 0; i < Math.round(w / 0.55); i++) { const [px, py, pz] = F.M(x - w / 2 + 0.3 + i * 0.55, y + 0.12, d - 0.16); pots.push({ x: px, y: py, z: pz, k: small.range(0.5, 0.85), yaw: small.next() * 6, tint: small.pick([[1, 0.3, 0.36], [1, 0.55, 0.7], [0.75, 1, 0.5], [0.6, 0.95, 0.45], [1, 0.8, 0.4]]) }); }
    };
    const window_ = (F, x, y, w, h, arch, shut, lit, door) => {
      F.at(x, y, 0);
      b.quad([-w / 2, 0, 0.02], [w / 2, 0, 0.02], [w / 2, h, 0.02], [-w / 2, h, 0.02], lin('#ffb860'), 4, lit);
      for (const s of [-1, 1]) b.box(s * (w / 2 + 0.07), h / 2, 0.06, 0.16, h + 0.1, 0.16, stone, 2);
      if (arch) {
        for (let i = 0; i < 8; i++) {
          const p = (a, r) => [Math.cos(a) * r, h + Math.sin(a) * r * 0.55, 0.0];
          const a0 = (i / 8) * Math.PI, a1 = ((i + 1) / 8) * Math.PI, q = (v, z) => [v[0], v[1], z];
          b.quad(q(p(a0, w / 2 + 0.15), 0.14), q(p(a1, w / 2 + 0.15), 0.14), q(p(a1, w / 2 - 0.01), 0.14), q(p(a0, w / 2 - 0.01), 0.14), stone, 2);
          b.quad([0, h, 0.03], q(p(a0, w / 2), 0.03), q(p(a1, w / 2), 0.03), [0, h, 0.03], lin('#ffb860'), 4, lit);
        }
        for (const a of [0.8, 1.57, 2.34]) b.rod([[0, h, 0.05], [Math.cos(a) * w * 0.5, h + Math.sin(a) * w * 0.27, 0.05]], 0.02, stone, 2, 0, 4);
        b.box(0, h, 0.05, w, 0.06, 0.06, stone, 2);
      } else { b.box(0, h + 0.1, 0.09, w + 0.5, 0.2, 0.24, stone, 2); b.box(0, h + 0.26, 0.12, w + 0.66, 0.1, 0.34, stone, 2); }
      if (!door) b.box(0, -0.06, 0.1, w + 0.4, 0.12, 0.26, stone, 2);
      b.box(0, h / 2, 0.05, 0.07, h, 0.05, stone, 2);
      for (const e of door ? [0.4, 0.75] : [0.33, 0.67]) b.box(0, h * e, 0.045, w, 0.045, 0.04, stone, 2);
      if (shut) for (const s of [-1, 1]) { F.at(x + s * (w / 2 + 0.15), y, 0.06, -s * small.range(0.04, 0.22)); b.box((s * w) / 4, h / 2, 0.03, w / 2, h, 0.05, shut, 3); }
    };
    for (const side of [-1, 1]) {
      let z = 9;
      let last = -1;
      while (z > END + 14) {
        const w = small.range(9, 13), zc = z - w / 2, F = front(side, zc);
        let p = Math.floor(small.next() * paints.length);
        if (p === last) p = (p + 1) % paints.length;
        last = p;
        const wall = lin(paints[p]), shut = small.next() < 0.75 ? lin(small.pick(shutters)) : null;
        const floors = small.next() < 0.55 ? 3 : 2, G = 4.1, S = 3.5, h = G + (floors - 1) * S + 0.5, far = z < -80;
        F.at(0, 0, 0);
        b.quad([-w / 2, -0.2, 0], [w / 2, -0.2, 0], [w / 2, h, 0], [-w / 2, h, 0], wall, 1);
        for (const s of [-1, 1]) b.quad([(s * w) / 2, 0, 0], [(s * w) / 2, 0, -9], [(s * w) / 2, h + 1.8, -5], [(s * w) / 2, h, 0], wall, 1);
        b.box(0, 0.4, 0.05, w, 1.0, 0.12, wall.map((v) => v * 0.66), 2);
        b.box(0, G - 0.12, 0.08, w, 0.2, 0.22, stone, 2);
        b.box(0, h - 0.1, 0.2, w + 0.1, 0.34, 0.6, stone, 2);
        b.box(0, h - 0.4, 0.1, w, 0.2, 0.3, stone, 2);
        if (!far) for (let i = 0; i < w / 0.6; i++) b.box(-w / 2 + 0.3 + i * 0.6, h - 0.36, 0.26, 0.16, 0.22, 0.34, stone, 2);
        for (const s of [-1, 1]) b.box(s * (w / 2 - 0.22), h / 2, 0.06, 0.44, h, 0.14, stone, 2);
        if (small.next() < 0.5) { // a parapet with urns, or a roof of clay
          b.box(0, h + 0.45, 0.1, w, 0.75, 0.2, wall, 1);
          b.box(0, h + 0.87, 0.1, w + 0.1, 0.12, 0.34, stone, 2);
          if (!far) for (const e of [-0.46, -0.15, 0.15, 0.46]) b.lathe(e * w, h + 0.93, 0.1, [[0.14, 0], [0.08, 0.14], [0.22, 0.42], [0.24, 0.5], [0.12, 0.54], [0.05, 0.7], [0, 0.75]], 8, stone, 2);
        }
        b.quad([-w / 2, h, 0.4], [w / 2, h, 0.4], [w / 2, h + 2, -5], [-w / 2, h + 2, -5], clay, 9);
        const cols = Math.max(3, Math.round(w / 3.1)), step = (w - 1) / cols, doorAt = Math.floor(small.next() * cols);
        const lit = () => (small.next() < (M.windows ? 0.62 : M.lamps ? 0.3 : 0.05) ? small.range(0.5, 1.3) : 0);
        for (let i = 0; i < cols; i++) {
          const x = (i + 0.5 - cols / 2) * step;
          if (i === doorAt) {
            F.at(x, 0.15, 0);
            const leaf = lin(small.pick(['#3a5a4a', '#5a3428', '#2c4a6a', '#7a3030']));
            for (const s of [-1, 1]) { b.box(s * 0.37, 1.25, 0.05, 0.72, 2.5, 0.1, leaf, 6); for (const [yy, hh] of [[0.6, 0.8], [1.75, 1.1]]) b.box(s * 0.37, yy, 0.11, 0.48, hh, 0.05, leaf.map((v) => v * 0.75), 6); }
            window_(F, x, 2.75, 1.4, 0.35, true, null, M.lamps ? 1.2 : 0.1, true);
            F.at(x, 0.15, 0);
            for (const s of [-1, 1]) b.box(s * 0.85, 1.35, 0.1, 0.26, 2.9, 0.2, stone, 2);
            b.box(0, -0.03, 0.4, 2.0, 0.16, 0.8, stone, 2);
            b.lathe(0.1, 1.2, 0.14, [[0, 0], [0.04, 0.02], [0.04, 0.06], [0, 0.08]], 6, brass, 6);
          } else window_(F, x, 1.1, 1.25, 2.0, true, null, lit(), false);
          for (let f = 1; f < floors; f++) {
            const y = G + (f - 1) * S;
            const bal = !far && f === 1 && i !== doorAt && small.next() < 0.5;
            window_(F, x, y + (f === 1 ? 0.12 : 0.7), 1.15, f === 1 ? 2.45 : 1.8, f === 1 && w > 11, shut, lit(), f === 1);
            if (f === 1 && !bal && !far && i !== doorAt) balcony(F, x, y + 0.1, 1.7, 0.42);
            if (bal) balcony(F, x, y + 0.1, 1.9);
          }
          if (i === doorAt && !far) balcony(F, x, G + 0.1, 2.6, 1.0);
        }
        if (!far && small.next() < 0.35) vines.push([side, zc + small.sign() * (w / 2 - 0.4)]);
        z -= w + 0.02;
      }
    }
    // the avenue ends at a small domed market hall
    {
      const wall = lin('#f0e2c8'), copper = lin('#7ab0a0');
      b.at(0, 0, END);
      b.box(0, 6, 0, 24, 12, 8, wall, 1);
      b.box(0, 12.2, 0, 25, 0.8, 9.4, stone, 2);
      b.box(0, 8, 2, 10, 16, 8, wall, 1);
      b.box(0, 16.2, 2, 11, 0.8, 9, stone, 2);
      b.lathe(0, 16.6, 2, [[4.4, 0], [4.4, 3.2], [4.8, 3.3], [4.8, 3.8], [4.5, 4.2], [4.1, 6.4], [2.7, 8.6], [0.9, 9.8], [0.8, 11.6], [1.1, 11.8], [0.2, 13.6], [0, 15]], 20, [...Array(4).fill(wall), ...Array(8).fill(copper)], 2);
      for (const x of [-9, -6.4, 0, 6.4, 9]) { b.at(x, 0, END + (x ? 4.05 : 6.05)); b.box(0, 3.4, 0, x ? 1.6 : 4.4, 6.8, 0.1, dark, 4); b.lathe(0, 6.8, 0, [[x ? 0.8 : 2.2, -0.05], [x ? 0.8 : 2.2, 0.05], [0, 0.06]], 16, dark, 4); }
    }
    // ----------------------------------------------------------------- lamps, benches, café, wires
    for (const [s, z] of lampSpots) {
      b.at(s * LAMP, 0.15, z);
      b.lathe(0, 0, 0, [[0.2, 0], [0.18, 0.12], [0.11, 0.2], [0.12, 0.5], [0.07, 0.62], [0.05, 1.8], [0.075, 1.86], [0.05, 1.94], [0.04, 3.2], [0.1, 3.28], [0.04, 3.36], [0.13, 3.44]], 10, iron, 6);
      b.lathe(0, 3.44, 0, [[0.12, 0], [0.2, 0.36]], 6, lin(M.lamps ? '#ffb868' : '#e8e8ea'), M.lamps ? 0 : 6, M.lamps ? 2.2 + 2 * M.lamps : 0);
      b.lathe(0, 3.8, 0, [[0.25, 0], [0.21, 0.06], [0.08, 0.2], [0.03, 0.3], [0, 0.36]], 6, iron, 6);
    }
    const bench = (x, z, ry) => {
      b.at(x, 0.15, z, ry);
      const wood = lin('#8a5a38');
      for (let i = 0; i < 4; i++) b.box(0, 0.45, -0.16 + i * 0.115, 1.7, 0.035, 0.09, wood, 8);
      for (let i = 0; i < 3; i++) b.box(0, 0.6 + i * 0.13, -0.27 - i * 0.03, 1.7, 0.09, 0.03, wood, 8);
      for (const s of [-1, 1]) { b.rod([[s * 0.7, 0, 0.2], [s * 0.7, 0.43, 0.18], [s * 0.7, 0.43, -0.2], [s * 0.7, 0.92, -0.35]], 0.025, iron, 6, 0, 5); b.rod([[s * 0.7, 0, -0.3], [s * 0.7, 0.43, -0.2]], 0.025, iron, 6, 0, 5); }
    };
    bench(5.6, -7.6, -Math.PI / 2); bench(-5.6, -11.4, Math.PI / 2); bench(5.6, -24.6, -Math.PI / 2); bench(-5.6, -28.4, Math.PI / 2);
    for (const [x, z, r] of [[8.3, -9.2, 0.2], [9.0, -12.2, 1.4], [8.2, -15.4, 0.7]]) {
      b.at(x, 0.15, z);
      b.lathe(0, 0, 0, [[0.24, 0], [0.03, 0.05], [0.025, 0.71], [0.34, 0.72], [0.34, 0.745], [0, 0.75]], 16, lin('#e8e4dc'), 6);
      b.lathe(0.1, 0.75, 0.05, [[0.09, 0], [0.1, 0.012], [0.035, 0.014], [0.05, 0.07], [0, 0.06]], 10, lin('#ffffff'), 6);
      for (const s of [0, 1, 2]) {
        const a = r + s * 2.1;
        b.at(x + Math.sin(a) * 0.72, 0.15, z + Math.cos(a) * 0.72, a);
        const g = lin('#3a7a68');
        b.lathe(0, 0.44, 0, [[0.2, 0], [0.2, 0.03], [0, 0.035]], 12, lin('#c8a070'), 8);
        for (const [X, Z] of [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]]) b.rod([[X * 1.3, 0, Z * 1.3], [X, 0.45, Z]], 0.013, g, 6, 0, 4);
        b.rod([[-0.17, 0.45, 0.13], [-0.15, 0.8, 0.2], [0, 0.9, 0.22], [0.15, 0.8, 0.2], [0.17, 0.45, 0.13]], 0.014, g, 6, 0, 5);
      }
    }
    for (const [x, z] of [[10.3, -7.2], [10.3, -17.2], [-10.3, -5.5], [-10.3, -15.5]]) { b.at(x, 0.15, z); b.lathe(0, 0, 0, [[0.26, 0], [0.36, 0.5], [0.4, 0.52], [0.4, 0.6], [0.3, 0.58]], 14, lin('#b8644a'), 2); pots.push({ x, y: 0.7, z, k: 1.7, yaw: small.next() * 6, tint: [0.7, 1, 0.55] }); }
    // the wire, hung from side to side
    b.home();
    b.rod([[RAIL, 5.6, 12], [RAIL, 5.6, END]], 0.012, iron, 6, 0, 3);
    for (let z = -6; z > END; z -= 17) b.rod([[-FRONT, 6.6, z], [-5, 6.0, z], [RAIL, 5.68, z], [5, 6.0, z], [FRONT, 6.6, z]], 0.01, iron, 6, 0, 3);
    add(b.geometry());

    const light = { sunDir: L, sun: lin(M.sun[0], M.sun[1] * 0.75), sky: lin(M.skyL[0], M.skyL[1] * 1.4), ground: lin(M.bounce[0], M.bounce[1] * 1.6) };
    const lampK = M.lamps ? 0.5 * M.lamps : 0;
    {
      const bush = leafyShrub({ rng: small, light, dark: lin('#1c3a1a'), leaf: lin('#5a8a40'), tip: lin('#f0d0d0'), cards: 90, cardSize: 0.24, puffs: 4 });
      const m = plant(bush, foliageMaterial(atmo, { shape: 'leaf', cells: 3 }), pots, () => 0, { rng: small });
      m.frustumCulled = false;
      scene.add(m);
    }

    // ------------------------------------------------------------------------------- the trees
    {
      const kinds = [0, 1, 2, 3].map((i) => {
        const far = i === 3;
        return leafyTree({
          rng: small, light, bark: lin('#5c5058'), dark: lin(M.bloom[0]), leaf: lin(M.bloom[1]), tip: lin(M.bloom[2]),
          crown: { y: 0.7, r: 0.56, h: 0.24 }, fork: 0.27, lean: 0, trunk: 0.027, limbs: far ? 4 : 6, sides: far ? 4 : 8,
          puffs: far ? 14 : 24, puffSize: far ? [0.1, 0.16] : [0.07, 0.13], cards: far ? 380 : COARSE ? 800 : 1350, cardSize: far ? 0.12 : 0.066, density: 3.4, translucency: 0.65, droop: 0.35, reach: 0.8,
        });
      });
      const mat2 = foliageMaterial(atmo, { shape: 'blossom', cells: 4, glow: lin(M.tint, M.glow) });
      const prev = mat2.onBeforeCompile, key = mat2.customProgramCacheKey();
      mat2.onBeforeCompile = (shader) => {
        prev(shader);
        Object.assign(shader.uniforms, shared);
        if (lampK > 0) shader.fragmentShader = shader.fragmentShader
          .replace('#include <specularmap_pars_fragment>', `#include <specularmap_pars_fragment>\nuniform float uLamps; uniform vec4 uLampAt[8]; uniform vec3 uBlue;`)
          .replace(FOG_LINE, /* glsl */ `
            {
              // lamplight on the undersides, nearest lamps only
              float glim = 0.0;
              for (int i = 0; i < 8; i++) { vec3 d = uLampAt[i].xyz - vWPos; glim += 1.0 / (1.0 + dot(d, d) * 0.16); }
              gl_FragColor.rgb += (gl_FragColor.rgb + uBlue * 0.22) * glim * uLamps * vec3(1.0, 0.62, 0.3) * 1.2;
            }
            ${FOG_LINE}`);
      };
      mat2.customProgramCacheKey = () => `${key}-avenue-${lampK > 0 ? 1 : 0}`;
      // the wood is drawn apart from the blossom: furrowed bark, with the coins of sun on it
      const bark = surfaces(atmo, {
        name: 'Bark', uniforms: shared, pars: SHADOW_GLSL + STREET_GLSL, light: LIGHT + 'ao = 0.9;',
        code: /* glsl */ `
          float ba = atan(N.x, abs(N.z) < 1e-4 ? 1e-4 : N.z);
          float rr = dsNoise(vec2(ba * 6.0 + dsNoise(vP.yy * 1.3) * 2.0 + vP.z, vP.y * 1.6)) * 0.6 + dsNoise(vec2(ba * 15.0, vP.y * 5.0)) * 0.4;
          c = vec3(0.2, 0.155, 0.16) * mix(0.8, 0.3 + 1.1 * rr, near);
          N += vec3(cos(ba), 0.0, -sin(ba)) * (rr - 0.5) * 0.9 * near;`,
      });
      const split = (g) => {
        const card = g.attributes.aCard, n = card.count;
        let w = 0;
        while (w < n && card.getX(w) < -0.5) w++;
        g.addGroup(0, w, 0);
        g.addGroup(w, n - w, 1);
      };
      kinds.forEach(split);
      const rows = [[], [], [], []];
      for (let i = -1; i < 17; i++) for (const s of [-1, 1]) {
        const z = -i * 8.6;
        if (z < END + 12) continue;
        rows[z < -46 ? 3 : (i + 1 + (s > 0 ? 1 : 0)) % 3].push({ x: s * TREE + small.range(-0.12, 0.12), z, k: small.range(13, 15), w: small.range(0.95, 1.08), yaw: small.range(-0.5, 0.5), tz: s * 0.05, tx: small.range(-0.03, 0.03), tint: small.range(0.88, 1.1) });
      }
      rows.forEach((list, i) => {
        const all = kinds[i].attributes.position.count; const m = plant(kinds[i], [bark, mat2], list, () => 0.15, { sink: 0 }); m.frustumCulled = false; scene.add(m); casts.push(m); crowns.push([kinds[i], all]); });
    }

    // ------------------------------------------------------------------------------- the tram
    const LEN = 7.6;
    {
      const t = builder();
      const yellow = lin('#ffae08'), cream = lin('#f6e8c4'), roof = lin('#8c9490'), wood = lin('#7a4826'), black = lin('#16181c');
      const W = 1.16;
      // a plan with round ends; the front is at z = 0 and it runs back to -LEN
      const plan = (k) => {
        const N = 40, a = ((k + 0.5) / N) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 0.34;
        return [Math.sign(c) * Math.pow(Math.abs(c), e) * W, -LEN / 2 + Math.sign(s) * Math.pow(Math.abs(s), e) * (LEN / 2)];
      };
      const N = 40;
      const pts = Array.from({ length: N }, (_, k) => plan(k));
      // even out the spacing so the windows come in a row
      const per = [0];
      for (let k = 0; k < N; k++) per.push(per[k] + Math.hypot(pts[(k + 1) % N][0] - pts[k][0], pts[(k + 1) % N][1] - pts[k][1]));
      const total = per[N];
      const on = (d) => { d = ((d % total) + total) % total; let k = 0; while (per[k + 1] < d) k++; const f = (d - per[k]) / Math.max(per[k + 1] - per[k], 1e-6), p = pts[k], q = pts[(k + 1) % N]; return [lerp(p[0], q[0], f), lerp(p[1], q[1], f)]; };
      const wrap = (y0, y1, s0, s1, colour, kind, e = 0, from = 0, to = total, step = 0.2) => {
        const n = Math.max(1, Math.round((to - from) / step));
        for (let i = 0; i < n; i++) {
          const p = on(from + ((to - from) * i) / n), q = on(from + ((to - from) * (i + 1)) / n);
          const S = (v, s) => [v[0] * s, (v[1] + LEN / 2) * (1 + (s - 1) * 0.3) - LEN / 2];
          const [a, c, g, h] = [S(p, s0), S(q, s0), S(q, s1), S(p, s1)];
          t.quad([a[0], y0, a[1]], [c[0], y0, c[1]], [g[0], y1, g[1]], [h[0], y1, h[1]], colour, kind, e);
        }
      };
      t.home();
      wrap(0.42, 0.55, 0.98, 1.0, black, 6);
      wrap(0.55, 1.42, 1.0, 1.0, yellow, 7);
      wrap(1.42, 1.48, 1.03, 1.03, wood, 6); wrap(0.62, 0.66, 1.012, 1.012, cream, 7); wrap(1.3, 1.34, 1.012, 1.012, cream, 7);
      wrap(1.48, 2.36, 0.985, 0.985, lin('#ffcf8a'), 4, M.lamps ? 0.55 * Math.min(M.lamps, 1.3) : 0.06);
      const posts = 26;
      for (let i = 0; i < posts; i++) { const d = ((i + 0.5) / posts) * total; wrap(1.48, 2.36, 1.004, 1.004, i % 2 ? yellow : wood, 7, 0, d - 0.045, d + 0.045, 0.09); }
      wrap(2.1, 2.14, 1.0, 1.0, wood, 6);
      wrap(2.36, 2.66, 1.0, 1.0, cream, 7);
      wrap(2.66, 2.72, 1.05, 1.05, wood, 6); wrap(2.66, 2.66, 1.0, 1.05, wood, 6); wrap(2.72, 2.88, 1.05, 0.9, roof, 7); wrap(2.88, 2.98, 0.9, 0.55, roof, 7); wrap(2.98, 3.0, 0.55, 0.0, roof, 7);
      t.box(0, 3.08, -LEN / 2, 1.0, 0.22, LEN * 0.6, cream, 7); t.box(0, 3.22, -LEN / 2, 1.2, 0.07, LEN * 0.64, roof, 7);
      // the face: a lamp, a badge of our own, steps, the fender
      t.at(0, 0, 0.0);
      t.lathe(0, 0, 0, [[0, 0], [0, 0.01]], 3, black, 6);
      t.at(0, 1.02, 0.0, 0, Math.PI / 2);
      t.lathe(0, 0, 0, [[0.19, -0.05], [0.2, 0.12], [0.17, 0.14]], 18, brass, 6);
      t.lathe(0, 0.1, 0, [[0.17, 0], [0.12, 0.035], [0, 0.05]], 16, lin('#fff0cc'), 0, M.lamps ? 7 : 2.2);
      t.home();
      t.rod([[-0.95, 0.34, 0.12], [-0.6, 0.32, 0.3], [0.6, 0.32, 0.3], [0.95, 0.34, 0.12]], 0.05, black, 6, 0, 6);
      t.rod([[-0.8, 1.2, 0.03], [-0.45, 1.24, 0.06]], 0.018, brass, 6, 0, 5); t.rod([[0.45, 1.24, 0.06], [0.8, 1.2, 0.03]], 0.018, brass, 6, 0, 5);
      for (const s of [-1, 1]) for (const z of [-0.6, -LEN + 0.6]) { t.box(s * 1.12, 0.3, z, 0.26, 0.05, 0.7, wood, 6); t.rod([[s * 1.22, 0.6, z + 0.4], [s * 1.22, 2.2, z + 0.4]], 0.02, brass, 6, 0, 5); }
      t.box(0, 0.36, -LEN / 2, 1.5, 0.3, LEN * 0.8, black, 6);
      for (const z of [-2.4, -5.2]) for (const s of [-1, 1]) { t.at(s * 0.72, 0.34, z, 0, 0, Math.PI / 2); t.lathe(0, -0.06, 0, [[0.34, 0], [0.34, 0.12], [0.1, 0.13], [0, 0.13]], 16, black, 6); }
      // the driver, and people behind the glass
      const folk = [[0.25, -0.62, '#26364e', 1.0], [-0.7, -2.4, '#8a3a3a', 0.8], [0.65, -3.1, '#3a5a4a', 0.8], [-0.65, -4.4, '#d8c090', 0.8], [0.6, -5.4, '#4a3a6a', 0.8]];
      for (const [x, z, c, k] of folk) { t.at(x, 0.62 + 0.55 * k, z); t.lathe(0, 0, 0, [[0.2, 0], [0.23, 0.4], [0.17, 0.62], [0.06, 0.68], [0.06, 0.74]], 8, lin(c), 2); t.lathe(0, 0.72, 0, [[0.05, 0], [0.11, 0.08], [0.12, 0.17], [0.07, 0.27], [0, 0.29]], 8, lin('#b07a58'), 2); }
      t.home();
      // the bow that takes the current
      t.rod([[-0.35, 3.25, -LEN / 2 + 0.5], [-0.5, 5.4, -LEN / 2 - 0.6], [-0.35, 5.56, -LEN / 2 - 0.7], [0.35, 5.56, -LEN / 2 - 0.7], [0.5, 5.4, -LEN / 2 - 0.6], [0.35, 3.25, -LEN / 2 + 0.5]], 0.022, black, 6, 0, 5);
      const tram = add(t.geometry(), mat, false);
      tram.position.x = RAIL;
      const SPAN = 176, V = 1.35, FIRST = 113; // one tram after another, a minute or two apart
      const zAt = (time) => -138 + ((((time * V + FIRST) % SPAN) + SPAN) % SPAN);
      addUpdater((time) => {
        const z = zAt(time);
        tram.visible = z < 24;
        tram.position.set(RAIL + 0.008 * Math.sin(time * 3.1), 0.008 * Math.sin(time * 5.3), z);
        tram.rotation.set(0.0016 * Math.sin(time * 2.3), 0, 0.004 * Math.sin(time * 1.7));
        shared.uTram.value = z;
      });
    }

    // ------------------------------------------------------------------- blossom, lying and falling
    {
      const g = new THREE.BufferGeometry();
      // a trumpet flower, flattened: two folded petals
      g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0.28, -0.3, 0, 0, -0.42, 0, 0.04, 0.5, 0.5, 0.24, -0.26, 0, 0.04, 0.5, 0, 0, -0.42, -0.2, 0.34, 0.3, -0.5, 0.28, -0.3, 0, 0.04, 0.5], 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute([0.3, 1, 0, 0.3, 1, 0, 0.3, 1, 0, -0.3, 1, 0, -0.3, 1, 0, -0.3, 1, 0, 0.6, 1, 0, 0.6, 1, 0, 0.6, 1, 0], 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(27).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(18), 2));
      const n = COARSE ? 1500 : 4200;
      const mesh = new THREE.InstancedMesh(g, surfaces(atmo, { name: 'Fallen', uniforms: shared, pars: SHADOW_GLSL + STREET_GLSL, code: 'thin = 0.4;', light: LIGHT }), n);
      const o = new THREE.Object3D(), col = new THREE.Color(), A = new THREE.Color(M.bloom[1]), B = new THREE.Color(M.bloom[2]);
      let i = 0;
      while (i < n) {
        const d = 1.5 + 22 * Math.pow(small.next(), 1.5), x = 1.4 + small.range(-0.9, 0.9) * d, z = 5 - d;
        if (Math.abs(x) > FRONT - 0.4 || Math.abs(Math.abs(x - RAIL) - 0.72) < 0.12) continue;
        if (small.next() > 0.35 + 0.65 * Math.max(0, 1 - Math.abs(Math.abs(x) - KERB) / 2.2)) continue;
        o.position.set(x, Math.abs(x) > KERB ? 0.16 : 0.05 * (1 - Math.abs(x) / KERB) + 0.012, z);
        o.rotation.set(small.range(-0.4, 0.4), small.next() * 6.28, small.range(-0.4, 0.4));
        o.scale.setScalar(small.range(0.055, 0.1));
        o.updateMatrix();
        mesh.setMatrixAt(i, o.matrix);
        mesh.setColorAt(i, col.copy(A).lerp(B, small.next()).multiplyScalar(small.range(0.8, 1.15)));
        i++;
      }
      mesh.frustumCulled = false;
      scene.add(mesh);
      const k = M.sun[1] * 0.12 + M.skyL[1] * 0.75;
      const fall = createFlutter({ rng: small, count: COARSE ? 90 : 210, box: [18, 9, 26], colors: [lin(M.bloom[1]), lin(M.bloom[2])], size: 0.075, velocity: [0.12, -0.42, 0.1], sway: 0.35, atmo, light: [k, k, k * 1.05], center: (cam) => new THREE.Vector3(cam.position.x, 4.4, cam.position.z - 12) });
      scene.add(fall.object);
      addUpdater(fall.update);
    }

    // blossom lets a good deal of sun through: only some of the bunches throw a shadow
    for (const [g, n] of crowns) g.setDrawRange(0, Math.floor((n * 0.5) / 6) * 6);
    shadow.shoot(casts);
    for (const [g] of crowns) g.setDrawRange(0, Infinity);

    return {
      post: { exposure: M.exposure, bloom: M.post, godRays: M.rays, vignette: 0.32, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.2 - camera.aspect) / 0.65, 0, 1);
        const s = Math.sin(t * 0.045), c = Math.cos(t * 0.031);
        pos.set(1.7 + 0.55 * s, 1.75 + 0.25 * c, 5.2 - 2.2 * (1 - Math.cos(t * 0.024)));
        target.set(pos.x - 1.9 - 0.9 * s - 0.8 * tall, pos.y + 2.5 + 0.5 * tall + 0.3 * s, pos.z - 24);
      },
    };
  },
};
