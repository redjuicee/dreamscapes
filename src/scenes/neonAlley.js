import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { lerp, lin, sunDirection, makeRng } from '../util.js';

// A narrow lane behind the station after dark: neon signs, a noodle counter, umbrellas, and wet
// ground that hands every light back. The street is one merged mesh, lit per pixel by the signs.
const PALETTES = [
  {
    name: 'magenta rain',
    zenith: '#0b0a24', horizon: '#6a2a72', ambient: ['#4a4a9a', 0.12], haze: ['#7a2c86', 0.75], fog: 0.0125,
    signs: ['#ff2e88', '#22d8ff', '#ff5a2a', '#a25aff', '#ff3fb4', '#38ffd0'], warm: '#ffb060', end: '#ff4fa8', end2: '#35d6ff',
    rain: 1, exposure: 1.0, grade: { contrast: 1.14, saturation: 1.12, lift: '#0a0824', gain: '#fff4fa' },
  },
  {
    name: 'amber and teal',
    zenith: '#071a24', horizon: '#1d5a62', ambient: ['#3a7a8a', 0.12], haze: ['#1f6a70', 0.7], fog: 0.011,
    signs: ['#ff9a2a', '#1fe0c8', '#ff4a2a', '#ffcf4a', '#2ab4ff', '#ff6a4a'], warm: '#ffa850', end: '#ffb040', end2: '#2affd8',
    rain: 0.55, exposure: 1.0, grade: { contrast: 1.14, saturation: 1.12, lift: '#04141c', gain: '#fffaf0' },
  },
  {
    name: 'ultraviolet',
    zenith: '#0a0d3a', horizon: '#3a3ab0', ambient: ['#4a5ad0', 0.15], haze: ['#4038b8', 0.75], fog: 0.012,
    signs: ['#7a5aff', '#ff3a9a', '#2ac4ff', '#ff5a5a', '#5a7aff', '#ff8ad0'], warm: '#ffb878', end: '#7a6aff', end2: '#ff5ab0',
    rain: 0.85, exposure: 1.0, grade: { contrast: 1.14, saturation: 1.1, lift: '#070a2a', gain: '#f8f6ff' },
  },
];

const LIGHTS = 22;
const HALF = 3.1; // half width of the lane

// ---------------------------------------------------------------------------------------------
// Neon lettering, as strokes in a unit square (y up), bent like glass tube.
const arc = (cx, cy, r, a0, a1, n = 10, sy = 1) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r * sy];
  });
const G = {
  ra: [[[0.25, 0.9], [0.75, 0.9]], [[0.18, 0.64], [0.82, 0.64], [0.74, 0.38], [0.56, 0.16], [0.34, 0.05]]],
  long: [[[0.5, 0.92], [0.5, 0.08]]],
  me: [[[0.76, 0.93], [0.6, 0.55], [0.4, 0.25], [0.18, 0.06]], [[0.24, 0.62], [0.5, 0.43], [0.78, 0.18]]],
  n: [[[0.18, 0.82], [0.42, 0.68]], [[0.18, 0.1], [0.5, 0.24], [0.72, 0.5], [0.85, 0.82]]],
  ka: [[[0.15, 0.68], [0.82, 0.68], [0.77, 0.3], [0.68, 0.1], [0.55, 0.16]], [[0.46, 0.95], [0.42, 0.55], [0.32, 0.25], [0.14, 0.06]]],
  fu: [[[0.18, 0.84], [0.82, 0.84], [0.74, 0.5], [0.55, 0.22], [0.3, 0.06]]],
  e: [[[0.26, 0.54], [0.74, 0.54]], [[0.5, 0.54], [0.5, 0.14]], [[0.18, 0.14], [0.82, 0.14]]],
  ba: [[[0.36, 0.7], [0.28, 0.4], [0.12, 0.12]], [[0.58, 0.72], [0.76, 0.42], [0.88, 0.12]], [[0.7, 0.96], [0.76, 0.84]], [[0.85, 0.99], [0.91, 0.87]]],
  su: [[[0.2, 0.84], [0.76, 0.84], [0.62, 0.5], [0.42, 0.25], [0.15, 0.08]], [[0.54, 0.4], [0.72, 0.22], [0.87, 0.06]]],
  shi: [[[0.2, 0.9], [0.4, 0.8]], [[0.14, 0.64], [0.34, 0.54]], [[0.2, 0.1], [0.5, 0.22], [0.72, 0.45], [0.86, 0.76]]],
  tsuki: [[[0.3, 0.93], [0.3, 0.4], [0.24, 0.2], [0.12, 0.05]], [[0.3, 0.93], [0.77, 0.93], [0.77, 0.07], [0.64, 0.12]], [[0.3, 0.67], [0.77, 0.67]], [[0.3, 0.42], [0.77, 0.42]]],
  hikari: [[[0.5, 0.96], [0.5, 0.55]], [[0.24, 0.86], [0.34, 0.66]], [[0.76, 0.86], [0.66, 0.66]], [[0.12, 0.53], [0.88, 0.53]], [[0.38, 0.53], [0.33, 0.25], [0.12, 0.06]], [[0.6, 0.53], [0.6, 0.14], [0.7, 0.07], [0.86, 0.08], [0.89, 0.25]]],
  hoshi: [[[0.3, 0.96], [0.7, 0.96], [0.7, 0.62], [0.3, 0.62], [0.3, 0.96]], [[0.3, 0.79], [0.7, 0.79]], [[0.28, 0.54], [0.16, 0.34]], [[0.25, 0.43], [0.8, 0.43]], [[0.5, 0.57], [0.5, 0.05]], [[0.25, 0.24], [0.75, 0.24]], [[0.12, 0.05], [0.88, 0.05]]],
  hon: [[[0.12, 0.68], [0.88, 0.68]], [[0.5, 0.96], [0.5, 0.04]], [[0.5, 0.66], [0.32, 0.36], [0.1, 0.18]], [[0.5, 0.66], [0.68, 0.36], [0.9, 0.18]], [[0.34, 0.2], [0.66, 0.2]]],
};
const WORDS = [['ra', 'long', 'me', 'n'], ['ka', 'fu', 'e'], ['ba', 'long'], ['su', 'shi'], ['tsuki', 'hikari'], ['hoshi'], ['ka', 'me', 'ra'], ['hoshi', 'tsuki'], ['hon']];
const star = (cx, cy, r) => Array.from({ length: 11 }, (_, i) => {
  const a = (90 + i * 36) * (Math.PI / 180);
  const q = i % 2 ? r * 0.42 : r;
  return [cx + Math.cos(a) * q, cy + Math.sin(a) * q];
});
const ICONS = {
  bowl: [[...arc(0.5, 0.5, 0.42, 180, 360, 14, 0.9), [0.08, 0.5]], [[0.32, 0.08], [0.68, 0.08]], [[0.3, 0.6], [0.36, 0.7], [0.28, 0.8], [0.34, 0.92]], [[0.5, 0.6], [0.56, 0.7], [0.48, 0.8], [0.54, 0.92]], [[0.7, 0.6], [0.76, 0.7], [0.68, 0.8], [0.74, 0.92]]],
  cat: [[[0.14, 0.92], [0.18, 0.5], ...arc(0.5, 0.42, 0.34, 170, 370, 14), [0.86, 0.92], [0.64, 0.76], [0.36, 0.76], [0.14, 0.92]], [[0.34, 0.54], [0.4, 0.48]], [[0.66, 0.54], [0.6, 0.48]], [[0.44, 0.3], [0.5, 0.36], [0.56, 0.3]], [[0.02, 0.42], [0.2, 0.4]], [[0.98, 0.42], [0.8, 0.4]]],
  glass: [[[0.1, 0.92], [0.9, 0.92], [0.5, 0.46], [0.1, 0.92]], [[0.5, 0.46], [0.5, 0.08]], [[0.28, 0.08], [0.72, 0.08]], [[0.42, 0.72], [0.8, 1.04]]],
  moon: [[...arc(0.5, 0.5, 0.42, 60, 300, 18), ...arc(0.72, 0.5, 0.36, 250, 110, 12)], star(0.76, 0.62, 0.14)],
  fish: [[[0.94, 0.78], [0.66, 0.5], [0.4, 0.28], [0.18, 0.34], [0.04, 0.5], [0.18, 0.66], [0.4, 0.72], [0.66, 0.5], [0.94, 0.22], [0.94, 0.78]], arc(0.2, 0.54, 0.03, 0, 360, 6)],
};

// Surface kinds: each picks a pattern in the lane's shader.
const HEAD = Array.from({ length: 9 }, (_, i) => {
  const a = (i / 8) * Math.PI;
  return [Math.sin(a) * 0.105 + 0.001, 0.13 - Math.cos(a) * 0.135];
});
const K = { plain: 0, plaster: 1, tile: 2, shutter: 3, wood: 4, brick: 5, cloth: 6, glass: 7, metal: 8 };

// ---------------------------------------------------------------------------------------------
// Shading. The signs are real lights: a short list of coloured points, evaluated per pixel.

const LANE_GLSL = /* glsl */ `
uniform vec4 uLightPos[${LIGHTS}];  // xyz, reach
uniform vec3 uLightCol[${LIGHTS}];
uniform vec3 uAmbient;
// diffuse light in rgb; the wet highlight goes to spec
vec3 laneLight(vec3 P, vec3 N, vec3 V, float gloss, float through, out vec3 spec) {
  vec3 sum = vec3(0.0);
  spec = vec3(0.0);
  for (int i = 0; i < ${LIGHTS}; i++) {
    vec3 L = uLightPos[i].xyz - P;
    float d2 = dot(L, L);
    float w = clamp(1.0 - d2 / (uLightPos[i].w * uLightPos[i].w), 0.0, 1.0);
    if (w <= 0.0) continue;
    L /= sqrt(d2 + 1e-4);
    float nl = dot(N, L);
    float dif = mix(max(nl, 0.0) * 0.85 + max(nl * 0.5 + 0.5, 0.0) * 0.15, abs(nl) * 0.7 + 0.25, through);
    vec3 c = uLightCol[i] * (w * w / (d2 + 0.35));
    sum += c * dif;
    vec3 H = L + V;
    H /= max(length(H), 1e-4);
    spec += c * pow(max(dot(N, H), 0.0), gloss) * step(0.0, nl);
  }
  return sum;
}
`;

function laneMaterial(atmo, shared, { doubleSide = false } = {}) {
  return new THREE.ShaderMaterial({
    name: 'Lane',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      flat varying vec2 vInfo;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vLocal = position;
        vN = mat3(modelMatrix) * normal;
        vCol = color;
        vInfo = aInfo;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LANE_GLSL +
      /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying vec3 vLocal;
      flat varying vec2 vInfo;
      // a soft-edged groove, faded out before it can shimmer
      float groove(float x, float w) {
        float f = abs(fract(x) - 0.5) * 2.0;
        float px = fwidth(x) * 2.0;
        return mix(smoothstep(1.0 - w - px, 1.0 - w + px + 1e-4, f), w, smoothstep(0.3, 1.0, px));
      }
      void main() {
        vec3 N = vN / max(length(vN), 1e-5);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec3 col;
        if (vInfo.y > 0.0) {
          col = vCol * vInfo.y;
          // things lit from inside or by a lamp of their own still have a grain, ribs and a round side
          float k = vInfo.x;
          vec3 P = vLocal;
          float u = abs(N.x) > 0.5 ? P.z : P.x;
          float nv = abs(dot(N, V));
          if (k > 0.5 && k < 1.5) { // painted walls and window panes
            col *= 0.6 + 0.62 * dsNoise(vec2(u * 1.7 + 3.0, P.y * 1.4)) + 0.1 * dsNoise(vec2(u * 9.0, P.y * 9.0));
          } else if (k > 3.5 && k < 4.5) { // boards, and the long grain of a counter
            if (abs(N.y) > 0.5) col *= 0.62 + 0.6 * dsNoise(vec2(P.x * 26.0, P.z * 1.3)) + 0.12 * dsNoise(vec2(P.x * 90.0, P.z * 4.0));
            else col *= (0.6 + 0.62 * dsNoise(vec2(floor(u * 6.0 + 0.5) * 7.3, P.y * 1.7))) * mix(1.0, 0.42, groove(u * 6.0, 0.07));
          } else if (k > 5.5 && k < 6.5) { // paper round a lamp, on its hoops
            col *= (0.38 + 0.85 * nv * nv) * (1.0 - 0.38 * groove(P.y * 21.0, 0.16));
          } else if (k > 6.5 && k < 7.5) { // bottles and bowls
            col = col * (0.32 + 0.85 * nv) + vec3(1.0, 0.8, 0.55) * 0.75 * pow(max(dot(N, normalize(vec3(0.25 * sign(V.x), 0.55, 0.8))), 0.0), 26.0);
          } else if (k > 7.5) { // people and pots under the lamps
            col *= 0.35 + 0.8 * smoothstep(-0.6, 1.0, N.y + 0.35 * nv);
          }
        } else {
          float k = vInfo.x;
          vec3 alb = vCol;
          vec3 P = vLocal;
          // across the wall and up it
          float u = abs(N.x) > 0.5 ? P.z : P.x;
          float y = P.y;
          float detail = 1.0 - smoothstep(18.0, 60.0, dist);
          float gloss = 24.0, wet = 0.1, through = 0.0;
          float grime = dsNoise(vec2(u * 1.3, y * 0.28)) * 0.6 + dsNoise(vec2(u * 5.1, y * 0.8)) * 0.4;
          if (k < 0.5) {
            grime = 0.6; wet = 0.16;
          } else if (k < 1.5) { // plaster and concrete: stains running down
            alb *= 0.55 + 0.75 * grime;
            alb *= mix(1.0, 0.85 + 0.3 * dsNoise(P.zy * 9.0 + P.xx * 9.0), detail);
            alb *= 1.0 - 0.45 * groove(y / 3.05, 0.02);
          } else if (k < 2.5) { // glazed tile
            float g = max(groove(u * 6.0, 0.1), groove(y * 12.0 , 0.1));
            alb *= mix(1.0, 0.4, g) * (0.8 + 0.35 * dsHash12(floor(vec2(u * 6.0 + 0.5, y * 12.0 + 0.5))) * detail);
            gloss = 60.0; wet = 0.5 * (1.0 - g);
          } else if (k < 3.5) { // roller shutter
            float s = sin(y * 6.28318 * 11.0);
            float f = 1.0 - smoothstep(0.15, 0.6, fwidth(y * 11.0));
            N.y += s * 0.55 * f;
            N /= max(length(N), 1e-4);
            alb *= 0.7 + 0.4 * grime;
            gloss = 30.0; wet = 0.35;
          } else if (k < 4.5) { // planks
            float g = groove(u * 7.0, 0.08);
            alb *= (0.65 + 0.6 * dsNoise(vec2(floor(u * 7.0 + 0.5) * 7.3, y * 1.2)) * detail) * mix(1.0, 0.35, g);
          } else if (k < 5.5) { // brick
            float row = floor(y * 13.0);
            float bu = u * 4.4 + mod(row, 2.0) * 0.5;
            float g = max(groove(bu + 0.5, 0.05), groove(y * 13.0 + 0.5, 0.14));
            alb *= mix(0.65 + 0.7 * dsHash12(vec2(floor(bu), row)) * detail + 0.2 * (1.0 - detail), 0.45, g);
          } else if (k < 6.5) { // cloth, paper and umbrellas let light through
            through = 1.0; wet = 0.12;
          } else if (k < 7.5) { // dark glass
            gloss = 160.0; wet = 1.4;
          } else { // painted metal
            gloss = 40.0; wet = 0.45; alb *= 0.75 + 0.4 * grime;
          }
          vec3 spec;
          vec3 light = laneLight(vWorld, N, V, gloss, through, spec);
          float up = N.y * 0.5 + 0.5;
          light += uAmbient * (0.35 + 0.65 * up) * (0.4 + 0.6 * smoothstep(0.0, 9.0, vWorld.y));
          col = alb * light + spec * wet * (0.4 + 0.6 * grime) * 0.5;
          if (k > 6.5 && k < 7.5) {
            // a hint of the lane's glow lying on the glass
            float fr = 0.04 + 0.6 * pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 4.0);
            col += atmoBase(reflect(-V, N)) * fr * 0.4;
          }
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
}

// The wet ground: a mirror broken up by asphalt grain, sharp in the puddles and smeared elsewhere.
const GroundShader = {
  name: 'WetLane',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uRain: { value: 1 } },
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
    LANE_GLSL +
    /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform float uRain;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    // rings where drops land: returns a slope
    vec2 rings(vec2 p, float seed) {
      vec2 id = floor(p);
      vec2 f = fract(p) - 0.5;
      float h = dsHash12(id + seed);
      float t = fract(uTime * (0.7 + h * 0.6) + h * 9.0);
      vec2 o = (vec2(dsHash12(id + seed + 3.1), dsHash12(id + seed + 7.7)) - 0.5) * 0.5;
      vec2 q = f - o;
      float d = length(q);
      float w = sin(clamp((d - t * 0.42) * 60.0, -6.28, 6.28)) * (1.0 - t) * (1.0 - t) * (1.0 - smoothstep(0.3, 0.45, d));
      return q / max(d, 1e-3) * w;
    }
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      float near = exp(-dist / 26.0);
      // stone setts along the sides, asphalt down the middle, a drain between them
      float side = smoothstep(1.62, 1.66, abs(p.x));
      float px = max(fwidth(p.x), fwidth(p.y));
      float seams = 0.0;
      if (side > 0.0) {
        vec2 s = vec2(p.x * 2.6, p.y * 1.5);
        s.y += mod(floor(s.x), 2.0) * 0.5;
        vec2 e = abs(fract(s) - 0.5) * 2.0;
        seams = max(smoothstep(0.9, 0.97, e.x), smoothstep(0.93, 0.98, e.y)) * side * (1.0 - smoothstep(0.02, 0.1, px));
      }
      float grain = dsNoise(p * 38.0) * (1.0 - smoothstep(0.008, 0.03, px)) + 0.5 * smoothstep(0.008, 0.03, px);
      float pool = dsNoise(p * vec2(0.9, 0.42) + 3.0) * 0.65 + dsNoise(p * vec2(2.6, 1.5) + 9.0) * 0.35;
      pool = smoothstep(0.47, 0.6, pool + 0.05 * (1.0 - abs(p.x) / 3.0)) * (1.0 - seams);
      vec2 slope = vec2(grain - 0.5, dsNoise(p * 38.0 + 17.0) - 0.5) * (1.0 - pool) * 0.3 * near;
      slope += vec2(dsNoise(p * 2.2 + uTime * 0.25) - 0.5, dsNoise(p * 2.2 + 31.0 - uTime * 0.2) - 0.5) * 0.06 * pool;
      vec2 r = rings(p * 2.6, 0.0) + rings(p * 3.7 + 5.3, 11.0);
      slope += r * uRain * (0.1 + 0.25 * pool) * exp(-dist / 12.0);

      vec4 uv = vUv;
      uv.xy += slope * uv.w * vec2(0.055, 0.09);
      float len = mix(0.11, 0.014, pool);
      vec3 acc = vec3(0.0);
      float ws = 0.0;
      float j = dsHash12(gl_FragCoord.xy);
      for (int i = 0; i < 12; i++) {
        float k = (float(i) + j) / 12.0 * 2.0 - 1.0;
        float w = exp(-k * k * 2.2);
        vec4 u2 = uv;
        u2.y += k * len * uv.w;
        u2.x += (dsHash12(gl_FragCoord.yx + float(i) * 5.1) - 0.5) * len * 0.12 * uv.w;
        acc += min(texture2DProj(tDiffuse, u2).rgb, vec3(6.0)) * w;
        ws += w;
      }
      vec3 refl = acc / ws;
      vec3 V = cameraPosition - vWorld;
      V /= max(length(V), 1e-3);
      vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
      float fres = 0.045 + 0.955 * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);
      float shine = mix(0.3 + 0.5 * fres, 0.62 + 0.38 * fres, pool) * (0.72 + 0.4 * grain) * (1.0 - seams * 0.75);
      vec3 spec;
      vec3 light = laneLight(vWorld, N, V, 30.0, 0.0, spec) + uAmbient * 0.5;
      vec3 alb = color * mix(1.0, 1.7, side) * (0.6 + 0.8 * grain) * (1.0 - 0.6 * pool) * (1.0 - seams * 0.6);
      vec3 col = alb * light + refl * shine + spec * 0.012 * (1.0 - pool);
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// Falling rain: thin streaks in a box around the camera, brightest where the signs are.
function rainStreaks(atmo, shared, rng, amount) {
  const n = Math.floor(2600 * amount);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  const a = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) a[i] = rng.next();
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'LaneRain',
      uniforms: { ...atmo.uniforms, ...shared },
      vertexShader:
        /* glsl */ `
        uniform float uTime;
        ` + LANE_GLSL + /* glsl */ `
        attribute vec4 aA;
        varying vec3 vCol;
        varying vec2 vQ;
        void main() {
          vec3 box = vec3(7.0, 11.0, 34.0);
          vec3 c = vec3(0.0, 5.4, cameraPosition.z - 16.5);
          float speed = 8.0 + 3.0 * aA.w;
          vec3 p = aA.xyz * box;
          p.y -= uTime * speed;
          p.z -= c.z;
          p.y = mod(p.y, box.y);
          p.z = mod(p.z, box.z);
          p += c - box * 0.5;
          vec3 toCam = cameraPosition - p;
          float d = max(length(toCam), 0.05);
          vec3 up = normalize(vec3(0.05, 1.0, 0.02));
          vec3 sideways = cross(up, toCam);
          sideways /= max(length(sideways), 1e-3);
          float w = max(0.0035, d * 0.00075);
          vec3 q = p + sideways * position.x * w + up * position.y * (0.32 + 0.2 * aA.w);
          vec3 s;
          vec3 light = laneLight(p, vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), 8.0, 1.0, s);
          vCol = (light * 0.22 + uAmbient * 0.35) * smoothstep(0.7, 3.0, d) * (0.0035 / w);
          vQ = vec2(position.x * 2.0, position.y);
          gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol;
        varying vec2 vQ;
        void main() {
          // streaks thinner than a pixel can be sampled just outside their edge, so clamp
          float a = max(1.0 - vQ.x * vQ.x, 0.0) * smoothstep(0.0, 0.25, vQ.y) * (1.0 - smoothstep(0.6, 1.0, vQ.y));
          gl_FragColor = vec4(vCol * a, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 12;
  return mesh;
}

// Steam from kitchen vents and drains: soft puffs that rise, widen and catch the nearest light.
function steam(atmo, shared, rng, vents) {
  const per = 16;
  const n = vents.length * per;
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  const a = new Float32Array(n * 4);
  const b = new Float32Array(n * 4);
  vents.forEach((v, i) => {
    for (let k = 0; k < per; k++) {
      a.set([v.p[0], v.p[1], v.p[2], (k + rng.next() * 0.7) / per], (i * per + k) * 4);
      b.set([v.dir[0], v.dir[1], v.size, rng.next()], (i * per + k) * 4);
    }
  });
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'Steam',
      uniforms: { ...atmo.uniforms, ...shared },
      vertexShader:
        /* glsl */ `
        uniform float uTime;
        ` + LANE_GLSL + /* glsl */ `
        attribute vec4 aA;
        attribute vec4 aB;
        varying vec3 vCol;
        varying vec2 vQ;
        varying float vSeed;
        varying float vFade;
        void main() {
          float life = fract(aA.w + uTime * 0.11);
          vec3 p = aA.xyz;
          p.x += aB.x * (1.0 - exp(-life * 3.0)) + sin(uTime * 0.6 + aB.w * 30.0 + life * 5.0) * 0.14 * life;
          p.y += aB.y * life * 3.2;
          p.z += (aB.w - 0.5) * 0.9 * life;
          float size = aB.z * (0.25 + 1.1 * life);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = -mv.z;
          mv.xy += position.xy * size;
          vec3 s;
          vCol = laneLight(p, vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, 1.0), 8.0, 1.0, s) * 0.5 + uAmbient;
          vFade = smoothstep(0.0, 0.12, life) * pow(1.0 - life, 1.5) * smoothstep(0.8, 2.5, d) * 0.34;
          vQ = position.xy;
          vSeed = aB.w;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform float uTime;
        varying vec3 vCol;
        varying vec2 vQ;
        varying float vSeed;
        varying float vFade;
        void main() {
          float r = dot(vQ, vQ);
          if (r > 1.0) discard;
          float n = dsFbm(vQ * 1.7 + vSeed * 40.0 + vec2(0.0, -uTime * 0.15));
          float a = (1.0 - r) * (1.0 - r) * smoothstep(0.25, 0.75, n) * vFade;
          gl_FragColor = vec4(vCol, a);
        }`,
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 11;
  return mesh;
}

// Someone under an umbrella, seen from the back or the front. The feet are at the origin.
function walker(rng, coat, brolly) {
  const b = builder();
  const dark = [0.03, 0.03, 0.04];
  const skirt = rng.next() < 0.5;
  b.lathe(0, 0, 0, skirt ? [[0.24, 0.5], [0.21, 0.8], [0.17, 1.05], [0.21, 1.3], [0.19, 1.42], [0.06, 1.5]] : [[0.19, 0.78], [0.2, 0.95], [0.19, 1.1], [0.23, 1.32], [0.2, 1.43], [0.06, 1.5]], 12, coat, K.cloth);
  b.lathe(0, 1.49, 0, HEAD, 10, [0.05, 0.035, 0.03]);
  // the hand and the shaft
  b.rod([[0.2, 1.34, 0], [0.27, 1.12, 0.08], [0.16, 1.24, 0.2]], 0.045, coat);
  b.rod([[0.15, 1.12, 0.2], [0.06, 2.12, 0.08]], 0.011, [0.25, 0.25, 0.28]);
  b.at(0.06, 1.72, 0.08, 0, 0.12, 0.09);
  const dome = [];
  for (let i = 0; i <= 5; i++) {
    const a = (i / 5) * 1.12;
    dome.push([Math.sin(1.12 - a) * 0.62, (Math.cos(1.12 - a) - Math.cos(1.12)) * 0.62 * 0.75]);
  }
  dome[5][0] = 0.001;
  b.lathe(0, 0.03, 0, dome, 8, brolly, K.cloth);
  b.rod([[0, 0.28, 0], [0, 0.4, 0]], 0.012, [0.2, 0.2, 0.22]);
  b.home();
  const legs = [-1, 1].map((s) => {
    const l = builder();
    l.lathe(s * 0.085, -0.8, 0, [[0.06, 0.0], [0.055, 0.35], [0.085, 0.82]], 7, skirt ? [0.1, 0.07, 0.06] : dark, K.cloth);
    l.box(s * 0.085, -0.765, 0.04, 0.09, 0.07, 0.24, dark);
    return l.geometry();
  });
  return { body: b.geometry(), legs };
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'neon-alley',
  title: 'Neon Alley',
  subtitle: 'Neon and umbrellas in a narrow lane, all of it twice in the wet ground',
  swatch: ['#ff3f9a', '#1c2a66'],
  seed: 2,

  build({ scene, atmo, rng, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    atmo.set({
      zenith: P.zenith,
      horizon: [P.horizon, 0.55],
      ground: '#040308',
      skyCurve: 0.9,
      sunDir: sunDirection(0, -20),
      sunColor: [P.end, 0.2],
      glow: [0, 4, 0, 1],
      horizonGlow: 0.6,
      fog: { density: P.fog, falloff: 0.045, base: 0, tint: [[P.haze[0], 0.3], P.haze[1]], noise: [0.3, 0.09, 0.5, 0.6] },
      clouds: { cover: 0.7, scale: 1.4, lit: [P.horizon, 0.5], shade: P.zenith, opacity: 0.7, height: 0.2, wind: [0.004, 0.002] },
    });

    const lights = []; // { p, c, reach, near, flicker }
    const vents = [];
    const b = builder();
    const steel = lin('#5a5f6a');
    const darkSteel = lin('#23252c');
    const warm = lin(P.warm);
    const hot = (hex, k = 3.2, white = 0.22) => lin(hex).map((v) => (v + white) * k);
    const addLight = (p, c, power, reach = 9, flicker = 0) => lights.push({ p, c: c.map((v) => v * power), reach, flicker });

    // --- signs -------------------------------------------------------------------------------
    // Draw strokes on a plane: (x, y) of a unit square mapped by `map` to 3D.
    const tubes = (strokes, map, r, color) => {
      for (const s of strokes) b.rod(s.map(map), r, color, 0, 1);
    };
    const colour = () => rng.pick(P.signs);
    // `side` is -1 for the left wall, 1 for the right
    const taken = [];
    const blade = (side, x, y, z, word, size, style) => {
      const w = size * 1.25;
      const h = word.length * size * 1.08 + size * 0.35;
      const cx = x - side * (w / 2 + 0.28);
      const top = y + h / 2;
      if (taken.some((q) => q[0] === side && Math.abs(q[1] - z) < 1.5 && Math.abs(q[2] - y) < q[3] + h / 2 + 0.15)) return;
      taken.push([side, z, y, h / 2]);
      const hex = colour();
      let hex2 = colour();
      if (hex2 === hex) hex2 = P.signs[(P.signs.indexOf(hex) + 2) % P.signs.length];
      const c = lin(hex);
      const place = (i, face) => ([u, v]) => [cx + face * (u - 0.5) * size * 0.92, top - size * 0.22 - (i + 1) * size * 1.08 + size * 0.06 + v * size * 0.96, z + face * 0.13];
      // brackets
      for (const k of [-0.35, 0.35]) b.box(x - side * 0.14, y + h * k, z, 0.34, 0.05, 0.05, darkSteel, K.metal);
      if (style === 'box') {
        // a backlit box with dark lettering, brighter in the middle where the lamps are
        const pale = c.map((v) => lerp(v, 1, 0.24));
        b.box(cx, y, z, w + 0.06, h + 0.06, 0.18, darkSteel, K.metal);
        for (const face of [1, -1]) {
          const rows = 6;
          for (let i = 0; i < rows; i++) {
            const at = (k) => y - h / 2 + 0.05 + ((h - 0.1) * k) / rows;
            const lum = (k) => pale.map((v) => v * (0.62 + 0.38 * Math.sin((k / rows) * Math.PI)));
            const q = [[cx - (face * w) / 2.15, at(i)], [cx + (face * w) / 2.15, at(i)], [cx + (face * w) / 2.15, at(i + 1)], [cx - (face * w) / 2.15, at(i + 1)]].map((e) => [...e, z + face * 0.097]);
            b.quad(...q, null, 0, 0.95, [lum(i), lum(i), lum(i + 1), lum(i + 1)]);
          }
          word.forEach((g, i) => { for (const s of G[g]) b.rod(s.map(place(i, face)).map((p) => [p[0], p[1], z + face * 0.1]), size * 0.045, c.map((v) => v * 0.08 + 0.004), 0, 1, 4); });
        }
        addLight([cx - side * 0.1, y, z + 0.9], pale, 1.5 + h * 0.55, 8.5);
      } else {
        b.box(cx, y, z, w, h, 0.16, lin('#0c0b14'), K.metal);
        for (const face of [1, -1]) {
          word.forEach((g, i) => tubes(G[g], place(i, face), size * 0.036, hot(hex)));
          const [bx, by] = [w / 2 - 0.05, h / 2 - 0.05];
          b.rod([[-bx, -by], [bx, -by], [bx, by], [-bx, by], [-bx, -by]].map(([u, v]) => [cx + u, y + v, z + face * 0.12]), 0.018, hot(hex2, 2.6), 0, 1);
        }
        addLight([cx - side * 0.1, y, z + 0.9], c, 2.2 + h * 0.75, 9.5, rng.next() < 0.14 ? 1 : 0);
      }
    };
    const icon = (side, x, y, z, name, size) => {
      if (taken.some((q) => q[0] === side && Math.abs(q[1] - z) < 1.8 && Math.abs(q[2] - y) < q[3] + size / 2 + 0.1)) return;
      taken.push([side, z, y, size / 2]);
      const hex = colour();
      const cx = x - side * (size / 2 + 0.3);
      b.box(x - side * 0.14, y, z, 0.34, 0.05, 0.05, darkSteel, K.metal);
      ICONS[name].forEach((s, i) => tubes([s], ([u, v]) => [cx + (u - 0.5) * size, y + (v - 0.5) * size, z + 0.05], size * 0.021, hot(i ? P.signs[(P.signs.indexOf(hex) + 1) % P.signs.length] : hex, 3.2)));
      b.rod([[cx - size / 2 - 0.05, y + size / 2 + 0.1, z], [cx + size / 2 + 0.05, y + size / 2 + 0.1, z]], 0.02, darkSteel, K.metal);
      addLight([cx, y, z + 0.8], lin(hex), 4.2, 9);
    };

    // --- shop fronts -------------------------------------------------------------------------
    // Everything below works in a frame where x runs into the wall: s = side.
    const lampGlow = warm.map((v) => v * 1);
    const glowPanel = (side, x, y0, y1, z0, z1, c, e, topDim = 0.55, k = K.plaster) => {
      // a wall-parallel panel facing the lane
      const lo = c;
      const hi = c.map((v) => v * topDim);
      const q = side > 0 ? [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]] : [[x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1]];
      b.quad(...q, null, k, e, [lo, lo, hi, hi]);
    };
    const curtain = (side, x, y, z, w, hex) => {
      // a split shop curtain: four strips, each hanging with its own small swing
      const n = 4;
      for (let i = 0; i < n; i++) {
        const zz = z - w / 2 + (w * (i + 0.5)) / n;
        const lean = rng.range(-0.05, 0.05);
        const c = lin(hex).map((v) => v * rng.range(0.85, 1.1));
        const hw = (w / n) * 0.47;
        const q = [[x + lean, y - 0.62, zz - hw], [x + lean * 0.6, y - 0.62, zz + hw], [x, y, zz + hw], [x, y, zz - hw]];
        b.quad(...(side > 0 ? q : [q[1], q[0], q[3], q[2]]), c, K.cloth, 0);
        const cr = 0.09;
        b.rod(arc(zz, y - 0.32, cr, 0, 360, 10).map(([a, v]) => [x - side * 0.012 + lean * 0.4, v, a]), 0.012, lin('#f4ead8').map((v) => v * 0.8), K.cloth);
      }
      b.rod([[x, y + 0.02, z - w / 2 - 0.1], [x, y + 0.02, z + w / 2 + 0.1]], 0.018, lin('#6a4a2a'), K.wood);
    };
    const paperLantern = (x, y, z, r, hex) => {
      const c = lin(hex);
      const prof = [];
      const cols = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI;
        prof.push([Math.pow(Math.sin(a), 0.6) * r * (i % 2 ? 0.97 : 1.02) + 0.02, -Math.cos(a) * r * 1.35]);
        const m = 0.35 + 0.65 * Math.sin(a);
        cols.push([c[0] * m + 0.28 * m * m, c[1] * m + 0.09 * m * m, c[2] * m]);
      }
      b.lathe(x, y, z, prof, 18, cols, K.cloth, 1.75);
      b.lathe(x, y, z, [[r * 0.5, r * 1.25], [r * 0.5, r * 1.45]], 10, darkSteel, K.metal);
      b.lathe(x, y, z, [[r * 0.5, -r * 1.45], [r * 0.5, -r * 1.25]], 10, darkSteel, K.metal);
      b.rod([[x, y + r * 1.4, z], [x, y + r * 1.4 + 0.35, z]], 0.008, darkSteel);
    };
    const vending = (side, x, z) => {
      const cx = x - side * 0.4;
      const body = lin(rng.pick(['#e8ecf0', '#c8202a', '#1c62c8']));
      const cold = lin('#d8f0ff');
      b.box(cx, 0.95, z, 0.72, 1.86, 1.0, body, K.metal);
      const fx = cx - side * 0.365;
      glowPanel(side, fx, 0.98, 1.72, z - 0.44, z + 0.44, cold, 1.15, 1);
      // rows of cans
      for (let r = 0; r < 3; r++) {
        for (let i = 0; i < 8; i++) {
          const zz = z - 0.38 + i * 0.108;
          const can = lin(rng.pick(['#ff3a2a', '#1c8a4a', '#1c3a9a', '#e8b020', '#5a2a1a', '#f0f0f0']));
          b.box(fx - side * 0.012, 1.08 + r * 0.23, zz, 0.03, 0.13, 0.062, can, 0, 0.75);
        }
        b.box(fx - side * 0.012, 0.99 + r * 0.23, z, 0.035, 0.018, 0.86, lin('#ff4030'), 0, 0.6);
      }
      b.box(fx - side * 0.01, 0.42, z, 0.03, 0.2, 0.66, [0.01, 0.01, 0.012], K.glass);
      addLight([fx - side * 0.7, 1.35, z], cold, 1.7, 5.5);
    };

    // a leafy pot plant: arching blades, each a bent strip of two quads, seen from both sides
    const leaves = (x, y, z, n, size) => {
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, 6.283);
        const l = size * rng.range(0.5, 1);
        const lean = rng.range(0.15, 0.75);
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const w = l * rng.range(0.05, 0.09);
        const at = (r, h, k) => [x + c * r - s * k, y + h, z + s * r + c * k];
        const green = lin(rng.pick(['#2f6a3a', '#3f7a3a', '#28583a', '#5a8a3a']));
        const [r1, h1, r2, h2] = [l * lean * 0.45, l * 0.62, l * lean, l * (1 - lean * 0.45)];
        const m = [at(r1, h1, -w), at(r1, h1, w)];
        for (const q of [[at(0.02, 0, -w * 0.3), at(0.02, 0, w * 0.3), m[1], m[0]], [m[0], m[1], at(r2, h2, 0.004), at(r2, h2, -0.004)]]) {
          b.quad(...q, green, K.cloth);
          b.quad(q[1], q[0], q[3], q[2], green, K.cloth);
        }
      }
    };

    const awning = (side, x, y, z, w, hex) => {
      const c0 = lin(hex);
      const c1 = lin('#e8dcc8').map((v) => v * 0.8);
      const n = Math.max(4, Math.round(w / 0.32));
      const D = 0.95;
      for (let i = 0; i < n; i++) {
        const [a, d] = [z - w / 2 + (w * i) / n, z - w / 2 + (w * (i + 1)) / n];
        const c = i % 2 ? c1 : c0;
        const q = [[x - side * D, y - 0.42, a], [x - side * D, y - 0.42, d], [x, y, d], [x, y, a]];
        b.quad(...(side > 0 ? q : [q[1], q[0], q[3], q[2]]), c, K.cloth);
        b.quad(...(side > 0 ? [q[1], q[0], q[3], q[2]] : q).map((p) => [p[0], p[1] - 0.012, p[2]]), c.map((v) => v * 0.8), K.cloth);
        const f = [[x - side * D, y - 0.6, a], [x - side * D, y - 0.6, d], q[1], q[0]];
        b.quad(...(side > 0 ? f : [f[1], f[0], f[3], f[2]]), c, K.cloth);
      }
    };

    // An open counter with a lit kitchen behind it, stools and pendant lamps.
    const small = makeRng(7); // little things draw from here, so they never reshuffle the lane
    const noodleBar = (side, x, z, w) => {
      const D = 2.4;
      const X = (d) => x + side * d; // d metres into the building
      const wood = lin('#8a5228');
      const back = lin('#d89a5a');
      const e = (k) => warm.map((v, i) => v * back[i] * k * 2.2);
      const y1 = 2.55;
      const room = (q, c) => b.quad(...(side > 0 ? q : [q[1], q[0], q[3], q[2]]), null, K.wood, 1, c);
      // back wall, brightest under the lamps
      const m = [e(0.5), e(0.5), e(0.95), e(0.95)];
      for (const [z0, z1] of [[z - w / 2, z], [z, z + w / 2]]) room([[X(D), 0, z0], [X(D), 0, z1], [X(D), y1, z1], [X(D), y1, z0]], m);
      b.quad([X(0), y1, z - w / 2], [X(0), y1, z + w / 2], [X(D), y1, z + w / 2], [X(D), y1, z - w / 2], e(0.35), K.wood, 1);
      b.quad([X(D), y1, z - w / 2], [X(D), y1, z + w / 2], [X(0), y1, z + w / 2], [X(0), y1, z - w / 2], e(0.35), K.wood, 1);
      for (const s of [-1, 1]) {
        const zz = z + (s * w) / 2;
        const q = [[X(0), 0, zz], [X(D), 0, zz], [X(D), y1, zz], [X(0), y1, zz]];
        b.quad(...q, null, K.wood, 1, [e(0.22), e(0.4), e(0.7), e(0.4)]);
        b.quad(q[1], q[0], q[3], q[2], null, K.wood, 1, [e(0.4), e(0.22), e(0.4), e(0.7)]);
      }
      // the end wall is what you see most of from down the lane: panelling, shelves and menu slips
      {
        const zz = z - w / 2 + 0.02;
        const px = (u) => X(u * D);
        for (let i = 0; i < 9; i++) b.box(px((i + 0.5) / 9), 0.62, zz, D / 9 - 0.02, 1.24, 0.03, wood.map((v, k) => v * warm[k] * rng.range(0.75, 1.1)), K.wood, 1);
        b.box(px(0.5), 1.27, zz + 0.03, D, 0.05, 0.08, e(0.16), 0, 1);
        for (let i = 0; i < 9; i++) {
          const u = 0.14 + i * 0.09;
          b.box(px(u), 2.18, zz + 0.02, 0.13, 0.42, 0.01, lin('#fff0d0').map((v, k) => v * warm[k] * 1.5 * rng.range(0.8, 1)), 0, 1);
          for (let q = 0; q < 4; q++) b.box(px(u) + rng.range(-0.01, 0.01), 2.32 - q * 0.09, zz + 0.03, rng.range(0.04, 0.08), 0.045, 0.006, i % 3 ? [0.03, 0.015, 0.01] : lin('#c02018'), 0, 1);
        }
        for (const y of [1.42, 1.72]) {
          b.box(px(0.55), y, zz + 0.1, D * 0.8, 0.03, 0.2, e(0.14), 0, 1);
          for (let u = 0.18; u < 0.93; u += rng.range(0.03, 0.055)) {
            const h = rng.range(0.1, 0.24);
            const c = lin(rng.pick(['#7a2a12', '#24502a', '#d8c8a8', '#8a5a1a', '#e8e0d0', '#2a3a5a', '#a8281c'])).map((v) => v * rng.range(0.5, 1.1));
            b.lathe(px(u), y + 0.015, zz + 0.1, [[0.036, 0], [0.036, h * 0.65], [0.013, h * 0.8], [0.013, h]], zz > -13 ? 8 : 5, c, K.glass, 1);
          }
        }
      }
      // shelves with bottles and bowls against the back wall
      for (const y of [1.35, 1.8, 2.2]) {
        b.box(X(D - 0.12), y, z, 0.22, 0.03, w * 0.9, e(0.22), 0, 1);
        for (let zz = z - w * 0.42; zz < z + w * 0.42; zz += rng.range(0.1, 0.2)) {
          const h = rng.range(0.1, 0.28);
          const c = lin(rng.pick(['#7a2a12', '#24502a', '#d8c8a8', '#8a5a1a', '#e8e0d0', '#2a3a5a'])).map((v) => v * rng.range(0.5, 1.1));
          const r = rng.range(0.028, 0.045);
          b.lathe(X(D - 0.14), y + 0.02, zz, [[r, 0], [r, h * 0.62], [r * 0.4, h * 0.78], [r * 0.4, h]], zz > -13 ? 7 : 4, c, K.glass, 1);
        }
      }
      // the cook, leaning over a pot
      const cz = z - rng.range(0.05, 0.3) * w;
      b.lathe(X(1.45), 0.9, cz, [[0.22, 0], [0.24, 0.3], [0.2, 0.52], [0.06, 0.62]], 14, lin('#e8e4dc').map((v) => v * 0.8), K.metal, 1);
      b.lathe(X(1.4), 1.5, cz, HEAD, 14, lin('#c08458').map((v) => v * 0.8), K.metal, 1);
      b.lathe(X(1.41), 1.66, cz, [[0.112, 0], [0.114, 0.05], [0.09, 0.09], [0.001, 0.1]], 14, lin('#c03020').map((v) => v * 0.9), K.metal, 1);
      for (const q of [-1, 1]) b.rod([[X(1.42), 1.34, cz + q * 0.2], [X(1.22), 1.16, cz + q * 0.25], [X(0.98), 1.2, cz + q * 0.12]], 0.05, lin('#e8e4dc').map((v) => v * 0.75), K.metal, 1, 7);
      // the pot, its steam lamp-lit
      b.lathe(X(0.86), 1.06, cz, [[0.17, 0], [0.18, 0.2], [0.19, 0.21], [0.15, 0.2], [0.001, 0.18]], 16, lin('#8a9098').map((v) => v * 0.7), K.glass, 1);
      // counter
      b.box(X(0.45), 0.52, z, 0.1, 1.04, w - 0.05, wood, K.wood);
      b.box(X(0.3), 1.07, z, 0.62, 0.06, w - 0.02, e(0.45), K.wood, 1);
      for (let i = 0; i < 3; i++) {
        const zz = z + ((i + 0.5) / 3 - 0.5) * w * 0.8;
        b.lathe(X(0.28), 1.1, zz, [[0.045, 0], [0.05, 0.015], [0.1, 0.05], [0.125, 0.1], [0.118, 0.1], [0.09, 0.06], [0.001, 0.045]], 16, lin(['#c83a28', '#e8dcc8', '#2c4a7a'][i]).map((v) => v * 0.9), K.glass, 1);
        for (const q of [0, 0.022]) b.rod([[X(0.16), 1.215, zz + 0.05 + q], [X(0.4), 1.2, zz - 0.02 + q]], 0.005, lin('#3a1c10'), 0, 0.6, 4);
        // sauce bottles and a box of chopsticks between the bowls
        b.lathe(X(0.42), 1.1, zz + w * 0.12, [[0.026, 0], [0.026, 0.09], [0.012, 0.12], [0.012, 0.14]], 9, lin(i % 2 ? '#7a1c10' : '#2a1408').map((v) => v * 1.4), K.glass, 1);
        b.lathe(X(0.42), 1.1, zz + w * 0.12 + 0.09, [[0.034, 0], [0.036, 0.11]], 9, lin('#a8743c').map((v) => v * 0.8), K.glass, 1);
        for (let q = 0; q < 5; q++) b.rod([[X(0.42 + small.range(-0.012, 0.012)), 1.12, zz + w * 0.12 + 0.09], [X(0.42 + small.range(-0.03, 0.03)), 1.3, zz + w * 0.12 + 0.09 + small.range(-0.03, 0.03)]], 0.004, lin('#d8b078').map((v) => v * 0.9), 0, 1, 3);
      }
      const stools = Math.max(2, Math.round(w / 0.85));
      for (let i = 0; i < stools; i++) {
        const zz = z + ((i + 0.5) / stools - 0.5) * w * 0.9;
        b.lathe(X(-0.42), 0, zz, [[0.16, 0], [0.16, 0.02], [0.03, 0.05], [0.03, 0.66]], 8, steel, K.metal);
        b.lathe(X(-0.42), 0.66, zz, [[0.17, 0], [0.18, 0.06], [0.15, 0.09], [0.001, 0.095]], 12, lin('#b0281c'), K.metal);
      }
      // a customer on one of the stools
      if (stools > 2 && z < -9) {
        const zz = z + ((1.5) / stools - 0.5) * w * 0.9;
        const coat = lin(rng.pick(['#2c4468', '#34584e', '#6a2a34']));
        b.lathe(X(-0.38), 0.72, zz, [[0.17, -0.06], [0.19, 0.05], [0.16, 0.2], [0.185, 0.4], [0.15, 0.52], [0.06, 0.58], [0.05, 0.62]], 16, coat, K.cloth);
        const skin = lin('#d09468');
        b.lathe(X(-0.31), 1.3, zz, HEAD, 16, skin, K.plain);
        b.at(X(-0.345), 1.325, zz, 0, 0, side * 0.35);
        b.lathe(0, 0, 0, HEAD.map(([r, y]) => [r * 1.12, y * 1.1]).slice(3), 16, lin('#2a1a14'), K.cloth);
        b.home();
        b.lathe(X(-0.36), 1.26, zz, [[0.1, 0], [0.085, 0.05]], 14, lin('#d8d0c0'), K.cloth);
        for (const q of [-1, 1]) b.lathe(X(0.06), 1.08, zz + q * 0.13, HEAD.map(([r, y]) => [r * 0.42, y * 0.36]), 9, skin, K.plain);
        for (const q of [-1, 1]) {
          b.rod([[X(-0.37), 1.16, zz + q * 0.19], [X(-0.22), 0.95, zz + q * 0.27], [X(0.05), 1.12, zz + q * 0.14]], 0.056, coat, K.cloth, 0, 9);
          b.rod([[X(-0.36), 0.74, zz + q * 0.09], [X(0.0), 0.72, zz + q * 0.12], [X(-0.02), 0.34, zz + q * 0.12]], 0.072, lin('#2a3040'), K.cloth, 0, 9);
        }
      }
      // pendant lamps
      const lamps = Math.max(2, Math.round(w / 1.2));
      for (let i = 0; i < lamps; i++) {
        const zz = z + ((i + 0.5) / lamps - 0.5) * w * 0.85;
        b.rod([[X(0.3), y1, zz], [X(0.3), 2.12, zz]], 0.008, darkSteel);
        b.lathe(X(0.3), 1.98, zz, [[0.13, 0], [0.1, 0.09], [0.03, 0.15]], 10, darkSteel, K.metal);
        b.lathe(X(0.3), 1.94, zz, [[0.001, 0], [0.05, 0.02], [0.05, 0.05]], 8, lampGlow, 0, 5);
      }
      curtain(side, X(-0.12), 2.5, z, w * 0.94, rng.pick(['#1c3a8a', '#a81c20', '#1c5a4a']));
      for (const s of [-1, 1]) paperLantern(X(-0.42), 2.12, z + s * (w / 2 + 0.05), 0.2, '#ff2a12');
      vents.push({ p: [X(-0.05), 2.75, z + w * 0.25], dir: [-side * 0.7, 1], size: 0.75 });
      addLight([X(-0.5), 1.9, z], warm, 6.5, 8);
      addLight([X(-0.9), 0.7, z], warm, 1.6, 4.5);
    };
    const barDoor = (side, x, z) => {
      const X = (d) => x + side * d;
      const door = lin(rng.pick(['#6a2a1c', '#1c4a4a', '#3a2a5a']));
      b.box(X(0.02), 1.08, z, 0.08, 2.16, 1.0, door, K.wood);
      glowPanel(side, X(-0.03), 1.25, 1.85, z - 0.25, z + 0.25, warm, 1.3, 0.8);
      b.box(X(-0.035), 1.55, z, 0.02, 0.6, 0.025, door, 0);
      b.box(X(-0.035), 1.55, z, 0.02, 0.025, 0.5, door, 0);
      b.rod([[X(-0.07), 0.9, z + 0.38], [X(-0.07), 1.2, z + 0.38]], 0.015, lin('#c89a4a'), K.metal);
      b.box(X(-0.1), 0.06, z, 0.4, 0.12, 1.3, lin('#5a5a62'), K.plaster);
      // a globe lamp over it
      b.rod([[X(0), 2.4, z], [X(-0.28), 2.45, z]], 0.015, darkSteel);
      b.lathe(X(-0.3), 2.27, z, [[0.001, 0], [0.09, 0.04], [0.11, 0.12], [0.07, 0.2], [0.03, 0.22]], 10, warm, 0, 2.6);
      addLight([X(-0.5), 2.1, z], warm, 1.8, 5);
    };
    const shopWindow = (side, x, z, w) => {
      const X = (d) => x + side * d;
      const tint = rng.next() < 0.5 ? warm : lin(rng.pick(['#ffd8b0', '#bfe8ff', '#ffc0d8']));
      glowPanel(side, X(0.5), 0.55, 2.35, z - w / 2, z + w / 2, tint, 0.42, 1.5);
      for (const y of [1.12, 1.62]) b.box(X(0.36), y, z, 0.24, 0.03, w, tint.map((v) => v * 0.12), 0, 1);
      // sill, frame and goods in silhouette
      b.box(X(0.12), 0.3, z, 0.24, 0.6, w + 0.1, lin('#3a3440'), K.tile);
      for (let i = 0; i <= 3; i++) b.box(X(0.02), 1.45, z - w / 2 + (w * i) / 3, 0.07, 1.8, 0.05, darkSteel, K.metal);
      b.box(X(0.02), 1.9, z, 0.07, 0.04, w, darkSteel, K.metal);
      for (let zz = z - w * 0.45; zz < z + w * 0.45; zz += rng.range(0.18, 0.4)) {
        const h = rng.range(0.15, 0.65);
        const good = lin(rng.pick(['#c04a3a', '#3a6a9a', '#d8b060', '#4a7a5a', '#e8e0d0', '#5a3a6a']));
        for (const y of [0.6, 1.14, 1.64]) if (rng.next() < 0.75) b.lathe(X(0.34), y, zz + rng.range(-0.05, 0.05), [[rng.range(0.04, 0.09), 0], [rng.range(0.05, 0.11), h * 0.35], [rng.range(0.02, 0.08), h * 0.6]], 8, good.map((v, i) => v * tint[i] * rng.range(0.25, 0.7)), 0, 1);
      }
      awning(side, X(-0.02), 2.75, z, w + 0.3, rng.pick(['#b02430', '#1c5a8a', '#1c6a4a', '#c88a20']));
      addLight([X(-0.6), 1.5, z], tint, 3.0, 6.5);
    };

    // --- buildings ---------------------------------------------------------------------------
    const walls = ['#8a8078', '#6a6e7a', '#9a8a80', '#5a4a52', '#7a5a4a', '#77808a', '#a89a8a'];
    const words = [...WORDS];
    const nextWord = () => {
      if (!words.length) words.push(...WORDS.slice(1));
      return words.splice(Math.floor(rng.next() * words.length), 1)[0];
    };
    const icons = Object.keys(ICONS);
    const facadeX = { [-1]: [], 1: [] };
    const heroSide = rng.sign();
    for (const side of [-1, 1]) {
      let v = -5; // metres ahead of the start; world z is -v
      let i = 0;
      while (v < 92) {
        const w = side === heroSide && i === 1 ? 6.2 : rng.range(4.2, 7.2);
        const z = -(v + w / 2);
        const x = side * (HALF + rng.range(0, 0.45));
        const floors = 2 + Math.floor(rng.next() * 4);
        const H = 3.05 + floors * 2.9 + 0.6;
        const X = (d) => x + side * d;
        facadeX[side].push([v, v + w, x, H]);
        const alb = lin(rng.pick(walls)).map((q) => q * rng.range(0.75, 1.0));
        const kind = rng.pick([K.plaster, K.plaster, K.tile, K.brick]);
        const near = v < 46;

        // ground floor
        const hero = side === heroSide && i === 1;
        const roll = rng.next();
        let open = null; // [z0, z1] gap in the wall
        if (hero || (near && roll < 0.2)) {
          const bw = Math.min(w - 1.1, 4.6);
          noodleBar(side, x, z, bw);
          open = [z - bw / 2, z + bw / 2, 0, 2.55];
        } else if (roll < 0.55) {
          const sw = Math.min(w - 2.2, 3.2);
          shopWindow(side, x, z + 0.6, sw);
          open = [z + 0.6 - sw / 2, z + 0.6 + sw / 2, 0.6, 2.35];
          if (near) barDoor(side, x, z - w / 2 + 0.85);
        } else {
          b.box(X(0.0), 1.3, z + 0.5, 0.1, 2.5, w * 0.5, lin(rng.pick(['#7a8088', '#5a6a72', '#8a7a62'])), K.shutter);
          b.box(X(-0.08), 2.68, z + 0.5, 0.3, 0.3, w * 0.52, steel, K.metal);
          if (near) barDoor(side, x, z - w / 2 + 0.85);
        }
        if (near && roll >= 0.62) vending(side, x, z + w / 2 - 0.75);

        // walls, leaving the shop open
        const wall = (y0, y1, z0, z1, k = kind, c = alb) => {
          const q = side > 0 ? [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]] : [[x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1]];
          b.quad(...q, c, k);
        };
        const [zA, zB] = [z - w / 2, z + w / 2];
        const base = alb.map((q) => q * 0.8);
        if (open) {
          wall(0, 3.05, zA, open[0], K.tile, base);
          wall(0, 3.05, open[1], zB, K.tile, base);
          wall(open[3], 3.05, open[0], open[1], K.wood, lin('#5a3a26'));
        } else wall(0, 3.05, zA, zB, K.tile, base);
        wall(3.05, H, zA, zB);
        // the flanks, seen where neighbours are lower or set back, and the roof edge
        for (const zz of [zA, zB]) {
          const q = [[X(0), 0, zz], [X(6), 0, zz], [X(6), H, zz], [X(0), H, zz]];
          b.quad(...((zz === zB) === (side > 0) ? q : [q[1], q[0], q[3], q[2]]), alb.map((q2) => q2 * 0.8), K.plaster);
        }
        b.box(X(-0.04), H, z, 0.35, 0.22, w, alb.map((q) => q * 0.7), K.plaster);
        b.box(X(-0.12), 3.05, z, 0.3, 0.14, w, alb.map((q) => q * 0.6), K.plaster);

        // upper windows
        const bays = Math.max(2, Math.round(w / 1.9));
        for (let f = 0; f < floors; f++) {
          const y = 3.05 + f * 2.9 + 1.55;
          const balcony = near && rng.next() < 0.34;
          for (let q = 0; q < bays; q++) {
            const zz = zA + ((q + 0.5) * w) / bays;
            const ww = (w / bays) * 0.62;
            const hh = 1.35;
            const lit = rng.next() < 0.42;
            if (lit) {
              const c = rng.next() < 0.7 ? warm : lin(rng.pick(['#bfe0ff', '#ffd0e4', '#d8ffe8']));
              glowPanel(side, X(-0.015), y - hh / 2, y + hh / 2, zz - ww / 2, zz + ww / 2, c, rng.range(0.3, 0.75), 1.15);
              // curtains or a blind
              if (rng.next() < 0.6) glowPanel(side, X(-0.022), y - hh / 2, y + hh / 2, zz - ww / 2, zz - ww * 0.2, c, 0.18);
              else glowPanel(side, X(-0.022), y + hh * 0.05, y + hh / 2, zz - ww / 2, zz + ww / 2, c, 0.24);
            } else b.box(X(0.0), y, zz, 0.03, hh, ww, [0.012, 0.013, 0.02], K.glass);
            if (v < 60) {
              const fr = 0.05;
              for (const s of [-1, 1]) {
                b.box(X(-0.04), y, zz + (s * ww) / 2, 0.1, hh + 0.1, fr, darkSteel, K.metal);
                b.box(X(-0.05), y + (s * hh) / 2, zz, 0.12, fr, ww + 0.1, darkSteel, K.metal);
              }
              b.box(X(-0.03), y, zz, 0.07, hh, 0.035, darkSteel, K.metal);
            }
            if (near && !balcony && rng.next() < 0.3) {
              // air conditioner under the window
              b.box(X(-0.22), y - hh / 2 - 0.36, zz, 0.36, 0.52, 0.78, lin('#b8b8b0'), K.metal);
              const fy = y - hh / 2 - 0.36;
              const disc = arc(zz + 0.1, fy, 0.2, 0, 360, 16);
              for (let i = 0; i < 16; i++) {
                const f = [[X(-0.403), fy, zz + 0.1], [X(-0.403), disc[i][1], disc[i][0]], [X(-0.403), disc[i + 1][1], disc[i + 1][0]]];
                if (side > 0) b.quad(f[0], f[2], f[1], f[1], [0.02, 0.022, 0.028], K.metal);
                else b.quad(f[0], f[1], f[2], f[2], [0.02, 0.022, 0.028], K.metal);
              }
              for (const r of zz > -16 ? [0.2, 0.145, 0.09, 0.04] : [0.2]) b.rod(arc(zz + 0.1, fy, r, 0, 360, 12).map(([a, h]) => [X(-0.41), h, a]), r > 0.19 ? 0.012 : 0.005, r > 0.19 ? darkSteel : steel, K.metal, 0, 4);
              for (let i = 0; i < (zz > -16 ? 6 : 0); i++) b.rod([[X(-0.41), fy, zz + 0.1], [X(-0.41), fy + Math.sin(i * 1.047) * 0.2, zz + 0.1 + Math.cos(i * 1.047) * 0.2]], 0.005, steel, K.metal, 0, 3);
              for (let i = 0; i < 5; i++) b.box(X(-0.405), fy + 0.16 - i * 0.08, zz - 0.25, 0.012, 0.014, 0.2, darkSteel, K.metal);
              b.box(X(-0.2), fy - 0.28, zz, 0.42, 0.04, 0.6, darkSteel, K.metal);
              b.rod([[X(-0.1), y - hh / 2 - 0.5, zz - 0.36], [X(-0.06), y - hh / 2 - 1.6, zz - 0.4]], 0.02, lin('#a8a8a0'));
            }
          }
          if (balcony) {
            const yy = y - 1.05;
            b.box(X(-0.42), yy, z, 0.84, 0.1, w * 0.86, alb.map((q) => q * 0.7), K.plaster);
            const n = Math.round(w * 5);
            for (let q = 0; q <= n; q++) b.box(X(-0.8), yy + 0.5, z + (q / n - 0.5) * w * 0.86, 0.02, 0.95, 0.02, darkSteel, K.metal);
            b.box(X(-0.8), yy + 1.0, z, 0.05, 0.05, w * 0.88, darkSteel, K.metal);
            // washing left out, or potted plants
            if (rng.next() < 0.6) {
              for (let q = 0; q < 4; q++) leaves(X(-0.62), yy + 0.3, z + rng.range(-0.38, 0.38) * w, 24, rng.range(0.4, 0.8));
            }
          }
        }
        // drain pipes and conduits
        if (near) {
          b.rod([[X(-0.08), 0, zA + 0.12], [X(-0.08), H, zA + 0.12]], 0.05, steel, K.metal);
          if (rng.next() < 0.6) b.rod([[X(-0.05), 3.3, zB - 0.3], [X(-0.05), H * 0.8, zB - 0.3], [X(-0.05), H * 0.8, zA + 0.4]], 0.025, darkSteel, K.metal);
        }

        // signs: one or two per building, thick near the camera
        if (v > 1.5) {
          const count = v < 60 ? 1 + (rng.next() < 0.7 ? 1 : 0) + (rng.next() < 0.3 ? 1 : 0) : 1;
          for (let q = 0; q < count; q++) {
            const word = nextWord();
            const size = rng.range(0.5, 0.78) * (word.length === 1 ? 1.35 : 1);
            const h = word.length * size * 1.1 + 0.4;
            const y = q === 0 ? 3.2 + h / 2 + rng.range(0, 0.5) : rng.range(5.5, Math.max(6, H - h / 2 - 0.4));
            blade(side, x, y, zB - 0.4 - ((q + rng.range(0, 0.35)) * (w - 0.8)) / count, word, size, rng.next() < 0.42 ? 'box' : 'neon');
          }
          if (near && v > 5 && rng.next() < 0.45) icon(side, x, rng.range(3.6, 5.2), z + rng.range(-0.3, 0.1) * w, icons[Math.floor(rng.next() * icons.length)], rng.range(0.95, 1.3));
          if (near && rng.next() < 0.6) {
            // a long signboard over the shop, facing across the lane
            const c = lin(colour()).map((q) => lerp(q, 1, 0.3));
            b.box(X(-0.1), 2.92, z, 0.16, 0.34, w * 0.6, darkSteel, K.metal);
            glowPanel(side, X(-0.19), 2.78, 3.06, z - w * 0.29, z + w * 0.29, c, 0.8, 0.9);
            const word = nextWord();
            const ink = c.map((q) => q * 0.05);
            word.forEach((g, i) => { for (const s of G[g]) b.rod(s.map(([u, q]) => [X(-0.195), 2.8 + (g === 'long' ? 0.12 + (u - 0.5) * 0.02 : q * 0.23), z + side * ((i - word.length / 2) * 0.32 + (g === 'long' ? q : u) * 0.24)]), 0.013, ink, 0, 1, 4); });
            b.rod([[X(-0.195), 2.92, z - w * 0.27], [X(-0.195), 2.92, z - w * 0.2]], 0.02, lin(P.signs[0]), 0, 1, 4);
            b.rod([[X(-0.195), 2.92, z + w * 0.2], [X(-0.195), 2.92, z + w * 0.27]], 0.02, lin(P.signs[0]), 0, 1, 4);
          }
        }
        // a drain or a kitchen fan breathing steam
        if (near && v > 4 && rng.next() < 0.4) vents.push({ p: [X(-0.35), rng.next() < 0.5 ? 0.05 : 2.9, zA + 0.5], dir: [-side * 0.5, 1], size: rng.range(0.55, 0.8) });
        // clutter along the wall
        if (near && v > 0) {
          for (let q = 0; q < 3; q++) {
            const zz = zA + rng.range(0.1, 0.35) * w;
            const r2 = rng.next();
            if (r2 < 0.4) {
              const s = rng.range(0.3, 0.42);
              const c = lin(rng.pick(['#c8a020', '#2a5aa0', '#a83a2a', '#3a7a4a']));
              for (let n = 0; n < 1 + Math.floor(rng.next() * 3); n++) b.box(X(-0.32), s * 0.36 + n * s * 0.74, zz + rng.range(-0.03, 0.03), s, s * 0.7, s * 1.3, c.map((k) => k * (0.8 + 0.1 * n)), K.metal);
            } else if (r2 < 0.75) {
              b.lathe(X(-0.3), 0, zz, [[0.13, 0], [0.18, 0.3], [0.2, 0.32]], 9, lin('#8a4a32'), K.plaster);
              leaves(X(-0.3), 0.3, zz, 46, rng.range(0.45, 0.8));
            }
          }
        }
        v += w + (rng.next() < 0.18 ? 0.5 : 0);
        i++;
      }
    }

    // --- overhead: wires, a string of lanterns, a leaning pole --------------------------------
    const wire = (a, c, sag, r = 0.012, col = [0.006, 0.006, 0.009]) => {
      const pts = [];
      for (let i = 0; i <= 12; i++) {
        const k = i / 12;
        pts.push([lerp(a[0], c[0], k), lerp(a[1], c[1], k) - sag * 4 * k * (1 - k), lerp(a[2], c[2], k)]);
      }
      b.rod(pts, r, col, 0, 0, 3);
      return pts;
    };
    const poleX = -heroSide * (HALF - 0.45);
    const poles = [-13, -38, -64];
    for (const z of poles) {
      b.lathe(poleX, 0, z, [[0.16, 0], [0.12, 10.5]], 10, lin('#6a6a70'), K.plaster);
      for (const y of [8.4, 9.3]) b.box(poleX, y, z, 1.5, 0.09, 0.09, darkSteel, K.metal);
      b.lathe(poleX - 0.42, 7.3, z, [[0.001, 0], [0.24, 0.02], [0.24, 0.8], [0.001, 0.86]], 10, lin('#8a8e90'), K.metal);
      b.box(poleX, 2.2, z + 0.15, 0.24, 0.6, 0.03, lin('#d8b030'), K.metal);
    }
    for (let i = 0; i < poles.length; i++) {
      const z0 = i ? poles[i - 1] : 8;
      for (const [dx, y] of [[-0.7, 9.35], [-0.25, 9.35], [0.25, 9.35], [0.7, 9.35], [-0.6, 8.45], [0.6, 8.45]]) wire([poleX + dx, y, z0], [poleX + dx, y, poles[i]], rng.range(0.3, 0.6), 0.016);
      for (let q = 0; q < 6; q++) {
        const z = poles[i] + rng.range(-1, 1);
        wire([poleX, rng.range(7, 9), poles[i]], [heroSide * (HALF + 0.1), rng.range(5.5, 9), z + rng.range(-9, 11)], rng.range(0.3, 0.9), 0.01);
      }
    }
    // paper lanterns strung across
    for (const v of [rng.range(13, 16), rng.range(22, 26), rng.range(33, 38)]) {
      const y = rng.range(4.8, 5.6);
      const pts = wire([-HALF - 0.2, y, -v], [HALF + 0.2, y + rng.range(-0.4, 0.4), -v - rng.range(-1.5, 1.5)], 0.4);
      const hex = rng.pick(['#ff3418', '#ff7a28']);
      for (let i = 2; i <= 10; i += 2) paperLantern(pts[i][0], pts[i][1] - 0.55, pts[i][2], 0.21, hex);
      addLight([0, y - 0.9, -v], lin(hex), 3.4, 7);
    }

    // --- the far end: a cross street and a wall of screens ------------------------------------
    {
      const z = -98;
      const c1 = lin(P.end);
      const c2 = lin(P.end2);
      for (let i = 0; i < 9; i++) {
        const w = rng.range(5, 9);
        const x = -30 + i * 7.5;
        const H = i === 4 || i === 3 ? rng.range(34, 42) : rng.range(18, 34);
        b.box(x, H / 2, z - 14, w, H, 6, lin('#3a3a4a'), K.plaster);
        for (let y = 3; y < H - 1; y += 2.6) {
          for (let q = -4; q <= 4; q++) if (rng.next() < 0.45) b.box(x + (q * w) / 10, y, z - 10.9, w / 16, 1.1, 0.2, rng.next() < 0.6 ? warm : c2, 0, rng.range(0.25, 0.9));
        }
      }
      // a tall sign standing over the junction
      const word = rng.pick([WORDS[4], WORDS[7], WORDS[3]]);
      const s = 4.2;
      const sx = rng.range(-1.2, 1.2);
      b.box(sx, 15, z - 7, 5.4, 11, 0.5, [0.02, 0.02, 0.03], K.metal);
      word.forEach((g, i) => tubes(G[g], ([u, q]) => [sx + (u - 0.5) * s, 20.2 - (i + 1) * s * 1.15 + q * s, z - 6.6], 0.17, hot(P.end, 5)));
      b.rod([[-2.5, -5.2], [2.5, -5.2], [2.5, 5.2], [-2.5, 5.2], [-2.5, -5.2]].map(([u, q]) => [sx + u, 15 + q, z - 6.6]), 0.09, hot(P.end2, 4), 0, 1);
      // shop light along the cross street
      b.box(0, 2.2, z - 8, 60, 3.2, 0.4, c1.map((q, i) => lerp(q, warm[i], 0.5)), 0, 1.6);
      addLight([0, 5, z + 4], c1, 60, 34);
    }

    // --- light list ---------------------------------------------------------------------------
    // Keep the ones that matter: those near the walk, strongest first.
    const score = (l) => (l.c[0] + l.c[1] + l.c[2]) / Math.pow(6 + Math.max(0, -l.p[2] - 4), 0.9) * (l.p[2] > 1.5 ? 0.2 : 1);
    lights.sort((p, q) => score(q) - score(p));
    lights.length = Math.min(lights.length, LIGHTS);
    while (lights.length < LIGHTS) lights.push({ p: [0, -50, 0], c: [0, 0, 0], reach: 1, flicker: 0 });
    const lightCol = lights.map((l) => new THREE.Vector3(...l.c));
    const shared = {
      uLightPos: { value: lights.map((l) => new THREE.Vector4(...l.p, l.reach)) },
      uLightCol: { value: lightCol },
      uAmbient: { value: new THREE.Color(...lin(P.ambient[0], P.ambient[1])) },
    };
    // one tired tube that never quite settles
    addUpdater((t) => {
      lights.forEach((l, i) => {
        if (!l.flicker) return;
        const k = Math.sin(t * 31) * Math.sin(t * 17.3 + 1) * Math.sin(t * 2.1 + i) > 0.35 ? 0.45 : 1;
        lightCol[i].set(l.c[0] * k, l.c[1] * k, l.c[2] * k);
      });
    });

    const material = laneMaterial(atmo, shared);
    scene.add(new THREE.Mesh(b.geometry(), material));

    // --- people --------------------------------------------------------------------------------
    const folk = laneMaterial(atmo, shared, { doubleSide: true });
    const brollies = ['#d81c2a', '#e8f0f8', '#f0b020', '#2a8ac8', '#e85a9a', '#cfe8e0'];
    const count = 6;
    for (let i = 0; i < count; i++) {
      const w = walker(rng, lin(rng.pick(['#2a3044', '#4a3a34', '#5a2a34', '#2a4040', '#6a6050'])), lin(brollies.splice(Math.floor(rng.next() * brollies.length), 1)[0]));
      const body = new THREE.Mesh(w.body, folk);
      const legs = w.legs.map((g) => new THREE.Mesh(g, folk));
      const who = new THREE.Group();
      who.add(body, ...legs);
      legs.forEach((l) => (l.position.y = 0.8));
      const dir = i % 2 ? 1 : -1; // -1 walks away from the camera
      const lane = (i % 3 - 1) * 0.95 + rng.range(-0.25, 0.25);
      const start = 9 + i * 7.5 + rng.range(0, 4);
      const pace = rng.range(0.55, 0.8);
      const k = rng.range(0.93, 1.05);
      who.scale.setScalar(k);
      who.rotation.y = dir > 0 ? 0 : Math.PI;
      scene.add(who);
      addUpdater((t) => {
        // round and round between eight and sixty metres, so nobody walks through the camera
        const span = 54;
        const s = (((start - dir * pace * t - 8) % span) + span) % span;
        const z = -(8 + s);
        const edge = Math.min(s, span - s);
        const step = t * pace * 4.1 + i * 2;
        // slip in and out through the shop side near the ends of the walk
        const slip = 1 - Math.min(edge / 5, 1);
        who.position.set(lane + Math.sign(lane + 0.01) * slip * slip * 5, Math.abs(Math.sin(step)) * 0.025, z);
        legs[0].rotation.x = Math.sin(step) * 0.42;
        legs[1].rotation.x = -Math.sin(step) * 0.42;
        body.rotation.z = Math.sin(step) * 0.012;
      });
    }

    // --- ground, rain, steam --------------------------------------------------------------------
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const ground = new Reflector(new THREE.PlaneGeometry(60, 150), {
      shader: GroundShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    const gu = ground.material.uniforms;
    for (const key in atmo.uniforms) gu[key] = atmo.uniforms[key];
    for (const key in shared) gu[key] = shared[key];
    gu.color.value = new THREE.Color(0.035, 0.036, 0.042);
    gu.uRain.value = P.rain;
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, 0, -60);
    scene.add(ground);
    scene.add(rainStreaks(atmo, shared, rng, P.rain));
    if (vents.length) scene.add(steam(atmo, shared, rng, vents.slice(0, 7)));

    return {
      post: { exposure: P.exposure, bloom: [0.5, 0.6, 0.95], vignette: 0.45, grade: P.grade },
      cameraAt(t, pos, target) {
        const v = 1.2 + 2.6 * (0.5 - 0.5 * Math.cos(t * 0.022));
        pos.set(Math.sin(t * 0.031) * 0.55 - heroSide * 0.35, 1.62 + Math.sin(t * 0.4) * 0.012, -v);
        target.set(pos.x * 0.3 + heroSide * 0.7 + Math.sin(t * 0.019) * 0.9, 3.05 + Math.sin(t * 0.015) * 0.25, pos.z - 14);
      },
    };
  },
};
