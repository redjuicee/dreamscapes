import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { foliageMaterial, leafyShrub, plant } from '../flora.js';
import { createParticles } from '../particles.js';
import { clamp, lerp, lin, makeRng } from '../util.js';

// A narrow back canal, early. Tall old houses rise straight out of the water on the left; on the
// right a stone walk runs along the doors. Plaster has come away in places, shutters stand open,
// the boats still have their covers on. The sun comes over the right-hand roofs: the shader follows
// each ray back past that roofline, so the shadow on the left wall steps up and down with the
// chimneys opposite, and where sun does reach the water it is thrown back up the walls in ripples.
//
// Units are metres. The water is y = 0, the canal runs along -z.

const L = -3.6; // the left wall
const Q = 3.5; // edge of the walk
const W = 5.3; // the right-hand houses
const WALK = 0.72; // height of the walk
const BRIDGE = -21;
const FAR = -56;

const MOODS = {
  gold: {
    sky: { zenith: '#3f86d0', horizon: '#ffe4bc', ground: '#8a7a68', skyCurve: 0.7, sun: ['#ffdca0', 2.0], glow: [0.35, 8, 0, 1], horizonGlow: 0.3, stars: 0 },
    clouds: { cover: 0.3, lit: ['#fff4e2', 1.0], shade: '#a8b4cc', opacity: 0.8 },
    sun: [0.44, 0.5, -0.5], sunC: ['#ffcc88', 3.7], sky2: ['#8cb4ee', 0.6], bounce: ['#d89a68', 0.32], fog: { density: 0.0032, tint: ['#f6d8b0', 0.75] },
    walls: ['#d8923a', '#c4604a', '#e8c890', '#d87a5c', '#e0a860', '#b85a48', '#ecd8b4', '#cc7c40'], shutter: ['#2a6a48', '#1e5a50', '#3a7a58', '#28566a'],
    water: '#0f5a4c', caustic: 1.0, exposure: 0.9, bloom: [0.3, 0.5, 1.05], rays: { strength: 0.2, threshold: 1.7, tint: '#ffe8c0' },
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a1420', gain: '#fff8ec' },
  },
  mist: {
    sky: { zenith: '#a8bcd8', horizon: '#f6d8cc', ground: '#a8a0a4', skyCurve: 0.8, sun: ['#ffc8b0', 0.9], glow: [0.4, 5, 0, 1], horizonGlow: 0.4, stars: 0 },
    clouds: { cover: 0.2, lit: ['#ffeae0', 0.9], shade: '#c0c4d8', opacity: 0.5 },
    sun: [0.44, 0.5, -0.6], sunC: ['#ffc0a0', 0.55], sky2: ['#ccd4e8', 0.86], bounce: ['#d8a898', 0.2], fog: { density: 0.024, tint: ['#efd6d2', 0.8] },
    walls: ['#d8a868', '#c88078', '#e8d4b0', '#d89a88', '#dcb888', '#b8746c', '#ecdcc8', '#c89470'], shutter: ['#4a7a68', '#4a7078', '#5a8470', '#58707c'],
    water: '#2c4a50', caustic: 0.15, exposure: 0.92, bloom: [0.4, 0.6, 0.95],
    grade: { contrast: 1.06, saturation: 1.06, lift: '#1c1c30', gain: '#fff6f2' }, wisp: 1,
  },
  rain: {
    sky: { zenith: '#6a7c92', horizon: '#a8b4ba', ground: '#6a7072', skyCurve: 0.8, sun: ['#d8e0e8', 0.4], glow: [0.2, 4, 0, 1], horizonGlow: 0.1, stars: 0 },
    clouds: { cover: 0.75, lit: ['#c8d0d8', 0.85], shade: '#7a8694', opacity: 0.9 },
    sun: [0.44, 0.7, -0.5], sunC: ['#d8e0e8', 0.12], sky2: ['#b4c4d4', 0.72], bounce: ['#a88a78', 0.18], fog: { density: 0.012, tint: ['#9caab4', 0.8] },
    walls: ['#c07a2c', '#a84a3c', '#d0b07c', '#b86048', '#c48c48', '#9a4438', '#d4bc98', '#b06634'], shutter: ['#1e5a3c', '#184a44', '#2a6448', '#1e4456'],
    water: '#143430', caustic: 0, exposure: 0.95, bloom: [0.4, 0.55, 0.85], windows: 0.42, wet: 1,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0c1622', gain: '#f8faff' },
  },
  snow: {
    sky: { zenith: '#5a92d0', horizon: '#ffe0d0', ground: '#a0a8b8', skyCurve: 0.65, sun: ['#ffd8b0', 1.8], glow: [0.35, 8, 0, 1], horizonGlow: 0.3, stars: 0 },
    clouds: { cover: 0.18, lit: ['#ffeede', 1.0], shade: '#a8b8d8', opacity: 0.7 },
    sun: [0.46, 0.48, -0.5], sunC: ['#ffc890', 3.3], sky2: ['#a4c4f4', 0.72], bounce: ['#d0a490', 0.26], fog: { density: 0.0055, tint: ['#f4e0e0', 0.7] },
    walls: ['#cc8438', '#b85444', '#e0c08c', '#cc6e54', '#d49c58', '#aa5040', '#e4d0b0', '#c07038'], shutter: ['#2a6a48', '#1e5a50', '#3a7a58', '#28566a'],
    water: '#103640', caustic: 0.8, exposure: 0.86, bloom: [0.32, 0.5, 1.05], windows: 0.2, snow: 1,
    grade: { contrast: 1.1, saturation: 1.1, lift: '#0a1428', gain: '#fffaf4' },
  },
};

const tone = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

// ---------------------------------------------------------------------------------------------
// Light: open sky above, sun past the opposite roofs, warm light off the sunlit side, and the
// moving net of light that the water throws up.

const LIGHT_GLSL = /* glsl */ `
uniform sampler2D uRoof;      // height of the right-hand roofline along the canal
uniform vec3 uSunV;           // towards the sun
uniform vec3 uSunC;
uniform vec3 uSkyC;
uniform vec3 uBounce;
uniform float uCaustic;
float sunlit(vec3 P) {
  float t = (${(W + 0.4).toFixed(1)} - P.x) / uSunV.x;
  if (t < 0.0) return 1.0;
  vec3 e = P + uSunV * t;
  float u = (e.z + 72.0) / 88.0;
  if (u < 0.0 || u > 1.0) return 1.0;
  float h = texture2D(uRoof, vec2(u, 0.5)).r;
  float s = 0.06 + 0.012 * t;
  return smoothstep(h - s, h + s, e.y);
}
float net(vec2 p) {
  // bright threads where two slow noises cross: the pattern under rippled water
  float t = uTime * 0.35;
  vec2 q = p + 0.35 * vec2(dsNoise(p * 1.3 + t), dsNoise(p * 1.3 + 9.0 - t));
  float a = abs(dsNoise(q * 1.7 + vec2(t, -t * 0.6)) - 0.5);
  float b = abs(dsNoise(q * 2.3 + vec2(-t * 0.8, t) + 13.0) - 0.5);
  return pow(clamp(1.0 - min(a, b) * 4.2, 0.0, 1.0), 3.0);
}
vec3 canalLight(vec3 P, vec3 N) {
  float nl = max(dot(N, uSunV), 0.0);
  vec3 l = uSunC * nl * (nl > 0.0 ? sunlit(P + N * 0.02) : 0.0);
  // the canal is a slot: less sky reaches the lower walls
  float open = 0.42 + 0.58 * smoothstep(-1.0, 11.0, P.y);
  float up = N.y * 0.5 + 0.5;
  l += uSkyC * open * (0.45 + 0.55 * up);
  l += uBounce * (0.35 + 0.65 * smoothstep(-0.3, 0.8, -N.x)) * (1.0 - 0.4 * up);
  // light off the water: find the place this ray came up from, and ask whether sun falls there
  if (uCaustic > 0.0 && P.y > 0.0 && N.y < 0.6) {
    float k = P.y / uSunV.y;
    vec3 w = vec3(P.x + uSunV.x * k, 0.0, P.z + uSunV.z * k);
    float on = step(${L.toFixed(1)}, w.x) * step(w.x, ${Q.toFixed(1)}) * sunlit(w);
    float fade = exp(-P.y * 0.3);
    vec2 uv = abs(N.x) > 0.5 ? P.zy * vec2(1.0, 0.7) : P.xy * vec2(1.0, 0.7);
    l += uSunC * uCaustic * net(uv) * fade * (0.6 * on + 0.09) * (0.5 + 0.5 * step(0.2, abs(N.x)));
  }
  return l;
}
`;

function houseMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'CanalHouses',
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
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vC = color;
        vI = aInfo;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform float uWet;
      uniform float uSnow;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      vec3 bricks(vec2 u, float aa) {
        vec2 g = vec2(u.x / 0.26, u.y / 0.078);
        g.x += 0.5 * mod(floor(g.y), 2.0);
        vec2 f = abs(fract(g) - 0.5);
        float joint = smoothstep(0.4, 0.48, max(f.x + 0.035, f.y - 0.02));
        vec3 b = mix(vec3(0.36, 0.13, 0.07), vec3(0.5, 0.23, 0.13), dsHash12(floor(g)));
        return mix(b * (0.7 + 0.5 * dsHash12(floor(g) + 3.0)), vec3(0.42, 0.36, 0.3), mix(joint, 0.3, aa));
      }
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vP;
        float dist = max(length(V), 1e-3);
        V /= dist;
        float kind = floor(vI.x + 0.5);
        float near = 1.0 - smoothstep(7.0, 26.0, dist);
        vec2 u = abs(N.x) > 0.6 ? vP.zy : (abs(N.y) > 0.6 ? vP.xz : vP.xy);
        vec3 c = vC;
        float gloss = 0.0;
        if (kind == 1.0) {
          // plaster over brick: washes of old paint, rain streaks, losses that spread up from the damp
          float a = dsFbm(u * 0.55 + vC.r * 40.0), b = dsFbm(u * 2.3 + 11.0);
          c *= 0.66 + 0.66 * a;
          c = mix(c, c * vec3(1.12, 0.94, 0.8), smoothstep(0.35, 0.7, b) * 0.5);
          float streak = dsNoise(vec2(u.x * 5.5, u.y * 0.34)) * dsNoise(vec2(u.x * 17.0, u.y * 0.7 + 5.0));
          c *= 1.0 - 0.55 * smoothstep(0.28, 0.62, streak);
          c *= 0.9 + 0.2 * mix(0.5, dsNoise(u * 38.0), near);
          float low = 1.0 - smoothstep(0.2, 3.4, vP.y);
          float l0 = dsFbm(u * vec2(0.8, 0.9) + 31.0) + 0.17 * low;
          float aa = smoothstep(9.0, 24.0, dist);
          float lost = smoothstep(0.605, 0.625 + aa * 0.03, l0);
          float lip = smoothstep(0.585, 0.605, l0) * (1.0 - lost);
          c = mix(c, vec3(0.62, 0.55, 0.46), lip * 0.6);
          c = mix(c, bricks(u, aa), lost);
          c = mix(c, vec3(0.36, 0.33, 0.29) * (0.7 + 0.6 * b), smoothstep(0.35, 0.75, low * 0.75 + (b - 0.5) * 0.7) * 0.6);
          if (abs(N.y) < 0.5) {
            N += (vec3(dsNoise(u * 7.0), dsNoise(u * 7.0 + 5.0), dsNoise(u * 7.0 + 9.0)) - 0.5) * 0.16 * near;
            N /= max(length(N), 1e-3);
          }
        } else if (kind == 2.0) {
          // pale stone, rounded and grimed
          c *= 0.66 + 0.4 * dsFbm(u * 2.6) + 0.3 * dsNoise(u * 0.7 + 3.0);
          c *= 0.94 + 0.14 * dsNoise(u * 46.0) * near;
        } else if (kind == 3.0) {
          // louvred shutters, paint worn by the weather
          float s = fract(vP.y / 0.055);
          float slat = mix(0.62 + 0.5 * smoothstep(0.0, 0.7, s) - 0.45 * smoothstep(0.8, 1.0, s), 0.82, smoothstep(8.0, 20.0, dist));
          c *= slat * (0.75 + 0.5 * dsNoise(u * vec2(3.0, 1.2)));
          c = mix(c, c * 1.5 + 0.03, smoothstep(0.6, 0.85, dsNoise(u * vec2(9.0, 4.0))) * 0.5);
        } else if (kind == 5.0) {
          // curved clay tiles: rows down the slope, each a little different
          vec2 g = abs(N.x) > abs(N.z) ? vec2(vP.z, vP.x) : vec2(vP.x, vP.z);
          float w = g.x / 0.2;
          float r = sin(w * 6.28318);
          float blur = smoothstep(16.0, 40.0, dist);
          c *= (0.72 + 0.4 * r * (1.0 - blur)) * (0.65 + 0.7 * mix(0.5, dsHash12(vec2(floor(w), floor(g.y / 0.36))), 1.0 - blur));
          c = mix(c, vec3(0.32, 0.31, 0.24), smoothstep(0.55, 0.75, dsNoise(g * 1.7)) * 0.4);
        } else if (kind == 6.0) {
          c = bricks(u, smoothstep(9.0, 24.0, dist)) * (0.75 + 0.5 * dsFbm(u * 0.9));
        } else if (kind == 7.0) {
          // canvas covers
          c *= 0.78 + 0.34 * dsNoise(vP.xz * 3.0 + vP.y * 5.0) + 0.08 * dsNoise(vP.xz * 60.0) * near;
          gloss = 0.05 + 0.3 * uWet;
        } else if (kind == 8.0) {
          gloss = 0.5;
        } else if (kind == 9.0) {
          float g = dsNoise(vec2(u.x * 14.0, u.y * 1.2)) * 0.6 + dsNoise(vec2(u.x * 44.0, u.y * 3.0)) * 0.4;
          c *= 0.6 + 0.75 * g;
        } else if (kind == 11.0) {
          // varnished hulls
          gloss = 0.35;
          c *= 0.8 + 0.3 * dsNoise(vec2(vP.y * 24.0, vP.z * 0.8 + vP.x));
        }
        // where walls stand in the canal: a dark band the tide keeps wet, and weed under it
        if (kind != 11.0 && kind != 7.0 && kind != 4.0) {
          float tide = vP.y + (dsNoise(u * vec2(2.0, 0.4)) - 0.5) * 0.16;
          c *= mix(0.42, 1.0, smoothstep(0.24, 0.62, tide));
          c = mix(vec3(0.05, 0.085, 0.03) * (0.6 + 0.9 * dsNoise(u * 21.0)), c, smoothstep(0.1, 0.27, tide));
          gloss = max(gloss, 0.4 * (1.0 - smoothstep(0.2, 0.5, tide)));
        }
        if (uSnow > 0.5 && kind != 4.0) {
          float lie = smoothstep(0.45, 0.72, N.y + (dsNoise(vP.xz * 5.0) - 0.5) * 0.25);
          c = mix(c, vec3(0.82, 0.86, 0.94), lie * (kind == 11.0 ? 0.0 : 0.96));
        }
        if (uWet > 0.5) { c *= 0.78; gloss = max(gloss, 0.16 + 0.5 * step(0.7, N.y)); }
        vec3 col = c * canalLight(vP, N);
        if (kind == 4.0) {
          // window panes: a dim room, the sky and the bright wall across the way
          vec3 Ng = N + (vec3(dsNoise(u * 1.9), dsNoise(u * 1.9 + 4.0), dsNoise(u * 1.9 + 8.0)) - 0.5) * 0.1;
          Ng /= max(length(Ng), 1e-3);
          vec3 R = reflect(-V, Ng);
          float f = 0.1 + 0.9 * pow(1.0 - clamp(dot(Ng, V), 0.0, 1.0), 4.0);
          vec3 sky = atmoBase(vec3(R.x, abs(R.y) + 0.12, R.z));
          vec3 across = uSunC * vec3(0.13, 0.08, 0.05) + uSkyC * vec3(0.18, 0.15, 0.13);
          float above = smoothstep(0.0, 0.35, R.y - 0.55 * abs(R.x) * (1.0 - vP.y / 14.0));
          col = vec3(0.012, 0.014, 0.016) + mix(across, sky, above) * f * 1.15;
          col += vC * vI.y;
        } else if (gloss > 0.0) {
          vec3 R = reflect(-V, N);
          float f = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          col += atmoBase(vec3(R.x, abs(R.y) + 0.05, R.z)) * f * gloss;
          col += uSunC * pow(max(dot(R, uSunV), 0.0), 90.0) * gloss * sunlit(vP) * 0.6;
        }
        if (vI.y > 0.0 && kind != 4.0) col = vC * vI.y;
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

const WaterShader = {
  name: 'CanalWater',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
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
    NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform vec3 uDeep;
    uniform float uWet;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    float swell(vec2 p) {
      float t = uTime;
      float h = 0.50 * dsNoise(p * vec2(0.55, 0.9) + vec2(t * 0.10, t * 0.22));
      h += 0.26 * dsNoise(p * vec2(1.3, 2.1) + vec2(-t * 0.20, t * 0.26));
      h += 0.10 * dsNoise(p * vec2(3.4, 4.9) + vec2(t * 0.42, -t * 0.30));
      h += 0.034 * dsNoise(p * vec2(8.0, 11.0) + vec2(-t * 0.7, t * 0.8));
      return h;
    }
    float ringAt(vec2 p) {
      vec2 id = floor(p), f = fract(p) - 0.5;
      float h = dsHash12(id);
      float t = fract(uTime * (0.7 + h * 0.5) + h * 7.0);
      vec2 o = (vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) - 0.5) * 0.55;
      float d = length(f - o);
      return sin(clamp((d - t * 0.42) * 44.0, -3.1416, 3.1416)) * (1.0 - t) * smoothstep(0.48, 0.1, d);
    }
    void main() {
      vec2 p = vP.xz;
      float dist = length(vView);
      float e = 0.03 + dist * 0.004;
      float h = swell(p);
      vec2 g = vec2(swell(p + vec2(e, 0.0)) - h, swell(p + vec2(0.0, e)) - h) / e;
      g *= 0.04 / (1.0 + dist * 0.02);
      if (uWet > 0.5) g += vec2(ringAt(p * 2.6), ringAt(p * 2.6 + 41.0)) * 0.05 * exp(-dist * 0.06) + vec2(ringAt(p * 1.7 + 9.0), 0.0) * 0.04 * exp(-dist * 0.05);
      vec3 N = vec3(-g.x, 1.0, -g.y);
      N /= length(N);
      vec3 V = cameraPosition - vP;
      V /= max(length(V), 1e-3);
      vec4 uv = vUv;
      // a tilt of the surface moves the picture by twice the angle; up and down more than across
      uv.x += g.x * uv.w * 1.0;
      uv.y += g.y * uv.w * 1.7;
      vec2 st = uv.xy / max(uv.w, 1e-3);
      vec3 refl = vec3(0.0);
      for (int i = 0; i < 4; i++) {
        float k = (float(i) - 1.5) * (0.0022 + 0.004 * smoothstep(4.0, 30.0, dist));
        refl += min(texture2D(tDiffuse, clamp(st + vec2(0.0, k), 0.002, 0.998)).rgb, 6.0) * 0.25;
      }
      float fres = 0.06 + 0.94 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.6);
      float s = sunlit(vP);
      vec3 body = uDeep * (uSkyC * 0.55 + uSunC * 0.22 * s + 0.05);
      // looking down close by, the sun lights the green water itself
      body += uDeep * uSunC * 0.35 * s * net(p * 1.2);
      vec3 col = mix(body, refl, fres * 0.94);
      vec3 R = reflect(-V, N);
      col += uSunC * s * (pow(max(dot(R, uSunV), 0.0), 900.0) * 5.0 + pow(max(dot(R, uSunV), 0.0), 120.0) * 0.12) * (1.0 - uWet) + color;
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`,
};

// ---------------------------------------------------------------------------------------------

export default {
  id: 'canal-morning',
  title: 'Canal Morning',
  subtitle: 'Old painted houses and their reflections, before the boats are out',
  swatch: ['#d8823a', '#3a8a84'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const mood = rng.pick(['gold', 'mist', 'rain', 'snow']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

    const sunV = new THREE.Vector3(...P.sun).normalize();
    atmo.set({
      ...P.sky, sunDir: sunV, sunColor: P.sky.sun,
      fog: { density: P.fog.density, falloff: 0.05, base: 0, tint: P.fog.tint },
      clouds: { ...P.clouds, scale: rng.range(0.9, 1.4), height: 0.2, wind: [0.004, 0.0015] },
    });

    const b = builder();
    const stone = lin('#d8cfc0');
    const stone2 = lin('#b8aea0');
    const tile = lin('#b0583a');
    const frame = lin('#ece4d4');
    const iron = lin('#1c2024');
    const wood = lin('#6a4a34');
    const pick = (l) => l[Math.floor(small.next() * l.length)];
    const greens = []; // window boxes and pots: { x, y, z, k }
    const blooms = [];
    const roofs = new Float32Array(1024).fill(0); // the right-hand skyline, for the shadows
    const roofAt = (z0, z1, h) => {
      for (let i = 0; i < 1024; i++) {
        const z = -72 + (88 * (i + 0.5)) / 1024;
        if (z >= Math.min(z0, z1) && z <= Math.max(z0, z1)) roofs[i] = Math.max(roofs[i], h);
      }
    };

    // a frame for each front: local x along it, y up, z out over the canal
    const front = (side, plane, z0) => {
      const ry = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      return { M: (x, y, z) => [plane - side * z, y, z0 + (side < 0 ? -x : x)], at: (x, y, z, r = 0, rx = 0, rz = 0) => b.at(plane - side * z, y, z0 + (side < 0 ? -x : x), ry + r, rx, rz) };
    };
    const endFront = (zPlane, x0) => ({ M: (x, y, z) => [x0 + x, y, zPlane + z], at: (x, y, z, r = 0, rx = 0, rz = 0) => b.at(x0 + x, y, zPlane + z, r, rx, rz) });

    const flowerTints = [[1.0, 0.16, 0.2], [1.0, 0.3, 0.55], [1.0, 0.92, 0.9], [1.0, 0.5, 0.2], [0.85, 0.3, 0.9]];
    const box = (F, x, y, w, k = 1) => {
      F.at(x, y, 0.2);
      b.box(0, 0, 0, w, 0.18, 0.22, lin('#a8583a'), 10);
      const n = Math.max(2, Math.round(w / 0.3));
      const t = pick(flowerTints);
      for (let i = 0; i < n; i++) {
        const [px, py, pz] = F.M(x + ((i + 0.5) / n - 0.5) * w * 0.95, y + 0.05, 0.24);
        greens.push({ x: px, y: py, z: pz, k: small.range(0.42, 0.56) * k, yaw: small.next() * 6, tint: small.range(0.8, 1.2) });
        blooms.push({ x: px, y: py + 0.03, z: pz, k: small.range(0.46, 0.6) * k, yaw: small.next() * 6, tint: t.map((v) => v * small.range(0.85, 1.1)) });
      }
    };

    // one house front, w wide, with openings cut through the plaster
    const house = (F, w, h, floors, o = {}) => {
      const wall = lin(o.wall ?? pick(P.walls), small.range(0.92, 1.04));
      const shut = lin(pick(P.shutter), small.range(0.85, 1.1));
      const base = o.base ?? 0;
      const holes = [];
      const cols = o.cols ?? Math.max(2, Math.round(w / 2.1));
      const ground = o.ground ?? 3.3;
      const each = (h - ground - 0.7) / (floors - 1);
      // upper floors: tall windows in line, smaller at the top
      for (let f = 1; f < floors; f++) {
        const top = f === floors - 1;
        for (let i = 0; i < cols; i++) {
          if (small.next() < 0.06) continue;
          const x = ((i + 0.5) / cols - 0.5) * (w - 0.6);
          const wh = top ? Math.min(1.15, each * 0.5) : Math.min(1.75, each * 0.62);
          const y = base + ground + (f - 1) * each + each * 0.2;
          holes.push({ x, y, w: 0.92, h: wh, kind: 'window', f, arch: o.arch && f === 1 });
        }
      }
      // at the waterline or on the walk: a door, and barred windows
      const door = small.next() < 0.5 ? 0 : cols - 1;
      for (let i = 0; i < cols; i++) {
        const x = ((i + 0.5) / cols - 0.5) * (w - 0.6);
        if (i === (o.door ?? door)) holes.push({ x, y: base + 0.12, w: 1.16, h: 2.25, kind: 'door', arch: true });
        else if (small.next() < 0.75) holes.push({ x, y: base + 1.45, w: 0.8, h: 0.95, kind: 'low' });
      }
      const xs = [...new Set([-w / 2, w / 2, ...holes.flatMap((q) => [q.x - q.w / 2, q.x + q.w / 2])])].sort((p, q) => p - q);
      const ys = [...new Set([base - 0.8, base + h, ...holes.flatMap((q) => [q.y, q.y + q.h])])].sort((p, q) => p - q);
      b.home();
      for (let i = 0; i < xs.length - 1; i++) {
        let run = null;
        const cx = (xs[i] + xs[i + 1]) / 2;
        const flush = () => {
          if (run) b.quad(F.M(xs[i], run[0], 0), F.M(xs[i + 1], run[0], 0), F.M(xs[i + 1], run[1], 0), F.M(xs[i], run[1], 0), wall, 1);
          run = null;
        };
        for (let j = 0; j < ys.length - 1; j++) {
          const cy = (ys[j] + ys[j + 1]) / 2;
          if (holes.some((q) => Math.abs(cx - q.x) < q.w / 2 && cy > q.y && cy < q.y + q.h)) flush();
          else run = run ? [run[0], ys[j + 1]] : [ys[j], ys[j + 1]];
        }
        flush();
      }
      const deep = 0.2;
      for (const q of holes) {
        const [x0, x1, y0, y1] = [q.x - q.w / 2, q.x + q.w / 2, q.y, q.y + q.h];
        b.home();
        const rev = tone(wall, 0.9);
        b.quad(F.M(x0, y0, 0), F.M(x0, y1, 0), F.M(x0, y1, -deep), F.M(x0, y0, -deep), rev, 1);
        b.quad(F.M(x1, y1, 0), F.M(x1, y0, 0), F.M(x1, y0, -deep), F.M(x1, y1, -deep), rev, 1);
        b.quad(F.M(x0, y1, 0), F.M(x1, y1, 0), F.M(x1, y1, -deep), F.M(x0, y1, -deep), rev, 1);
        b.quad(F.M(x1, y0, 0), F.M(x0, y0, 0), F.M(x0, y0, -deep), F.M(x1, y0, -deep), stone, 2);
        const cy = (y0 + y1) / 2;
        // stone surround
        F.at(q.x, 0, 0);
        const bw = q.kind === 'door' ? 0.17 : 0.11;
        for (const s of [-1, 1]) b.box(s * (q.w / 2 + bw / 2 - 0.01), cy, 0.025, bw, q.h, 0.09, stone, 2);
        if (q.arch) {
          // a round head over the opening: stones set in a half ring, and the corners filled
          const N = 9, r0 = q.w / 2, r1 = r0 + bw;
          const yc = y1 - r0;
          for (let i = 0; i < N; i++) {
            const [a0, a1] = [(i / N) * Math.PI, ((i + 1) / N) * Math.PI];
            const p = (a, r, z) => [Math.cos(a) * r, yc + Math.sin(a) * r, z];
            b.quad(p(a0, r0, 0.07), p(a0, r1 + 0.06, 0.07), p(a1, r1 + 0.06, 0.07), p(a1, r0, 0.07), tone(stone, i % 2 ? 1 : 0.88), 2);
            b.quad(p(a1, r0, -deep), p(a1, r0, 0.07), p(a0, r0, 0.07), p(a0, r0, -deep), stone, 2);
            const c0 = [Math.sign(Math.cos((a0 + a1) / 2)) * r0, y1, 0.012];
            b.quad(p(a0, r0, 0.012), p(a1, r0, 0.012), c0, c0, wall, 1);
          }
        } else b.box(q.x * 0, y1 + 0.07, 0.035, q.w + bw * 2 + 0.06, 0.15, 0.13, stone, 2);
        if (q.kind !== 'door') b.box(0, y0 - 0.05, 0.07, q.w + bw * 2 + 0.1, 0.1, 0.22, stone, 2);
        if (q.kind === 'door') {
          const leaf = lin(pick(['#5a3a26', '#2a5a48', '#7a4a2c', '#3a4a5a']));
          for (const s of [-1, 1]) {
            b.box(s * q.w * 0.25, cy, -deep + 0.03, q.w * 0.48, q.h, 0.06, leaf, 9);
            for (const yy of [0.28, 0.72]) b.box(s * q.w * 0.25, y0 + q.h * yy, -deep + 0.07, q.w * 0.3, q.h * 0.3, 0.03, tone(leaf, 0.8), 9);
          }
          b.lathe(q.w * 0.06, y0 + 1.05, -deep + 0.1, [[0, 0], [0.03, 0.02], [0.03, 0.05], [0, 0.07]], 8, lin('#c8a050'), 8);
          for (let i = 0; i < (base > 0 ? 1 : 3); i++) b.box(0, base + 0.06 - i * 0.2, 0.2 + i * 0.26, q.w + 0.5 + i * 0.12, 0.2, 0.42 + i * 0.1, stone2, 2);
          continue;
        }
        const on = small.next() < (P.windows ?? 0.06);
        b.quad([-q.w / 2, y0, -deep + 0.02], [q.w / 2, y0, -deep + 0.02], [q.w / 2, y1, -deep + 0.02], [-q.w / 2, y1, -deep + 0.02], lin('#ffb868'), 4, on ? small.range(0.7, 1.3) : 0);
        if (q.kind === 'low') {
          for (let i = 1; i < 6; i++) b.rod([[(i / 6 - 0.5) * q.w, y0, 0.0], [(i / 6 - 0.5) * q.w, y1, 0.0]], 0.012, iron, 8, 0, 5);
          for (const yy of [0.33, 0.67]) b.rod([[-q.w / 2, lerp(y0, y1, yy), 0], [q.w / 2, lerp(y0, y1, yy), 0]], 0.012, iron, 8, 0, 5);
          continue;
        }
        // sashes
        for (const [x, y, ww, hh] of [[0, cy, 0.07, q.h], [-q.w / 2 + 0.035, cy, 0.07, q.h], [q.w / 2 - 0.035, cy, 0.07, q.h], [0, y1 - 0.035, q.w, 0.07], [0, y0 + 0.035, q.w, 0.07], [0, lerp(y0, y1, 0.36), q.w, 0.035], [0, lerp(y0, y1, 0.68), q.w, 0.035]]) b.box(x, y, -deep + 0.05, ww, hh, 0.05, frame, 0);
        // shutters: open flat, ajar, or pulled to
        const mode = small.next();
        const sw = q.w / 2;
        for (const s of [-1, 1]) {
          const a = mode < 0.62 ? small.range(0.02, 0.14) : mode < 0.86 ? small.range(0.3, 1.1) : 2.98;
          const [px, py, pz] = F.M(q.x + s * (q.w / 2 + 0.03), cy, 0.09);
          const ry = Math.atan2(F.M(1, 0, 0)[2] - F.M(0, 0, 0)[2], F.M(1, 0, 0)[0] - F.M(0, 0, 0)[0]);
          b.at(px, py, pz, -ry + (s > 0 ? -a : Math.PI + a));
          const flipZ = s > 0 ? 1 : -1;
          b.box(sw / 2, 0, 0.0, sw * 0.96, q.h + 0.04, 0.035, shut, 3);
          for (const e of [0.03, sw - 0.05]) b.box(e, 0, 0.012 * flipZ, 0.06, q.h + 0.05, 0.045, tone(shut, 0.92), 0);
          for (const e of [-0.5, 0, 0.5]) b.box(sw / 2, e * (q.h - 0.02), 0.012 * flipZ, sw * 0.96, 0.07, 0.045, tone(shut, 0.92), 0);
        }
        if ((q.f <= 2 && small.next() < 0.5) || (q.f > 2 && small.next() < 0.2)) box(F, q.x, y0 + 0.08, q.w + 0.1);
      }
      // a string course, and the cornice under the eaves
      F.at(0, 0, 0);
      if (small.next() < 0.7) b.box(0, base + ground - 0.05, 0.04, w, 0.14, 0.14, stone, 2);
      b.box(0, base + h - 0.12, 0.1, w, 0.24, 0.34, stone, 2);
      const teeth = Math.round(w / 0.42);
      for (let i = 0; i < teeth; i++) b.box(((i + 0.5) / teeth - 0.5) * w, base + h - 0.34, 0.12, 0.13, 0.2, 0.3, stone, 2);
      // tiled roof: a slope back from the eaves, the round ends of the tiles showing along the edge
      const [ey, rise, run] = [base + h, 1.5, 3.4];
      b.home();
      b.quad(F.M(-w / 2 - 0.05, ey, 0.46), F.M(w / 2 + 0.05, ey, 0.46), F.M(w / 2 + 0.05, ey + rise, 0.46 - run), F.M(-w / 2 - 0.05, ey + rise, 0.46 - run), tile, 5);
      for (const s of [-1, 1]) b.quad(F.M((s * w) / 2, ey - 0.3, 0), F.M((s * w) / 2, ey - 0.3, -run), F.M((s * w) / 2, ey + rise, 0.46 - run), F.M((s * w) / 2, ey, 0), tone(wall, 0.9), 1);
      const n = Math.round(w / 0.2);
      for (let i = 0; i < n; i++) {
        F.at(((i + 0.5) / n - 0.5) * w, ey + 0.015, 0.34, 0, Math.PI / 2 - 0.0);
        b.lathe(0, 0, 0, [[0.085, 0], [0.085, 0.16], [0, 0.162]], 7, tone(tile, small.range(0.75, 1.25)), 10, 0, Math.PI, 0);
      }
      // gutter pipe
      if (small.next() < 0.7) {
        F.at(0, 0, 0);
        const x = (small.sign() * w) / 2 * 0.985;
        b.rod([[x, ey - 0.4, 0.09], [x, base + 0.7, 0.09]], 0.045, lin('#7a6a58'), 8, 0, 7);
      }
      // chimneys that flare like upturned bells
      const chimneys = 1 + Math.floor(small.next() * 2);
      const peaks = [];
      for (let i = 0; i < chimneys; i++) {
        const x = small.range(-0.38, 0.38) * w;
        const ch = small.range(1.5, 2.4);
        F.at(x, ey + 0.55, -1.15);
        b.box(0, ch / 2, 0, 0.55, ch, 0.55, tone(wall, 0.95), 1);
        b.lathe(0, ch, 0, [[0.3, 0], [0.34, 0.08], [0.32, 0.16], [0.62, 0.75], [0.64, 0.84], [0.5, 0.86], [0.28, 0.4]], 14, tone(wall, 0.85), 1);
        const c = F.M(x, 0, 0);
        peaks.push([c, 0.32, ey + 0.55 + ch], [c, 0.6, 0]);
        peaks.push([c, 0.5, ey + 0.55 + ch + 0.8]);
      }
      return { top: ey, peaks };
    };

    const lantern = (F, x, y, reach = 0.7) => {
      F.at(x, y, 0);
      b.rod([[0, -0.35, 0.02], [0, 0.1, 0.05], [0, 0.32, reach * 0.55], [0, 0.26, reach]], 0.018, iron, 8, 0, 6);
      b.rod([[0, 0.26, reach], [0, 0.12, reach]], 0.01, iron, 8, 0, 5);
      b.lathe(0, -0.36, reach, [[0.07, 0], [0.12, 0.34]], 6, lin(P.windows ? '#ffb45a' : '#e8ecec'), P.windows ? 0 : 4, P.windows ? 3.2 : 0.12);
      b.lathe(0, -0.02, reach, [[0.15, 0], [0.13, 0.05], [0.05, 0.14], [0.02, 0.18]], 6, iron, 8);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        b.rod([[Math.cos(a) * 0.072, -0.36, reach - Math.sin(a) * 0.072], [Math.cos(a) * 0.125, -0.02, reach - Math.sin(a) * 0.125]], 0.008, iron, 8, 0, 4);
      }
      b.lathe(0, -0.4, reach, [[0, -0.04], [0.04, 0], [0.08, 0.04]], 6, iron, 8);
    };

    // -------------------------------------------------------------- the two rows
    const walls = [...P.walls];
    const row = (side, plane, base, z, widths, heights, colours) => {
      widths.forEach((w, i) => {
        const zc = z - w / 2;
        const F = front(side, plane, zc);
        const h = heights[i];
        const floors = h > 11.5 ? 4 : h > 8.4 ? 3 : 2;
        const r = house(F, w, h, floors, { base, wall: walls[colours[i]], arch: small.next() < 0.4 });
        if (side > 0) {
          roofAt(zc - w / 2, zc + w / 2, r.top + 0.5);
          for (const [c, hw, y] of r.peaks) if (y) roofAt(c[2] - hw, c[2] + hw, y);
        }
        if (small.next() < 0.6) lantern(F, w * 0.5 - 0.35, base + 3.1);
        // wood behind the seams, so no light leaks between houses
        b.home();
        const back = plane + side * 3.6;
        b.quad([back, 0, zc - w / 2], [back, 0, zc + w / 2], [back, r.top + 1.4, zc + w / 2], [back, r.top + 1.4, zc - w / 2], lin(P.walls[2]), 1);
        z -= w;
      });
      return z;
    };
    row(-1, L, 0, 7.5, [6.2, 5.4, 4.4, 6.4, 5.0, 4.6, 5.8, 5.2, 6.4, 5.4, 6.6], [11.6, 9.4, 12.6, 10.2, 13.4, 9.0, 11.8, 10.0, 12.6, 9.6, 11.0], [2, 0, 1, 6, 3, 4, 5, 2, 0, 3, 6]);
    row(1, W, WALK, 8.5, [6.0, 4.8, 5.6, 4.4, 6.2, 4.6, 5.4, 6.0, 5.0, 6.2, 6.2], [9.4, 11.4, 8.0, 12.2, 9.2, 7.4, 11.6, 9.0, 12.4, 9.8, 11.2], [3, 6, 4, 5, 2, 7, 1, 0, 6, 3, 4]);
    // houses that close the view where the canal bends away to the right, and a bell tower behind
    {
      const F0 = endFront(FAR, -5.2);
      house(F0, 7.4, 12.2, 4, { wall: walls[0] });
      house(endFront(FAR - 0.6, 1.6), 6.2, 10.4, 3, { wall: walls[6] });
      house(endFront(FAR + 0.2, 7.6), 5.8, 12.8, 4, { wall: walls[1] });
      const [tx, tz] = [-2.4, FAR - 26];
      const br = lin('#d8a878');
      b.at(tx, 0, tz);
      b.box(0, 12, 0, 5.2, 24, 5.2, br, 1);
      for (const s of [-1, 1]) b.box(s * 2.35, 12, 2.45, 0.7, 24, 0.7, stone, 2);
      for (const y of [8, 16]) b.box(0, y, 0, 5.6, 0.4, 5.6, stone, 2);
      b.box(0, 19.5, 2.62, 0.9, 2.2, 0.1, lin('#3a302a'), 0);
      b.box(0, 24.2, 0, 6.0, 0.6, 6.0, stone, 2);
      // an open eight-sided belfry under a round dome
      for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) / 8) * Math.PI * 2;
        b.lathe(Math.cos(a) * 2.3, 24.5, Math.sin(a) * 2.3, [[0.42, 0], [0.3, 0.3], [0.28, 3.5], [0.44, 3.9]], 8, stone, 2);
      }
      b.lathe(0, 24.5, 0, [[1.1, 0], [1.1, 4]], 8, lin('#4a3c34'), 0);
      b.lathe(0, 28.3, 0, [[2.9, 0], [3.1, 0.2], [3.1, 0.7], [2.8, 0.9]], 24, stone, 2);
      b.lathe(0, 29.2, 0, [[2.7, 0], [2.62, 0.9], [2.2, 2.0], [1.4, 2.9], [0.5, 3.35], [0.4, 3.4]], 24, tone(tile, 0.95), 0);
      b.lathe(0, 32.5, 0, [[0.55, 0], [0.5, 1.2], [0.7, 1.3], [0.1, 2.3], [0, 2.4]], 10, stone, 2);
    }

    // -------------------------------------------------------------- the walk along the right
    {
      const zEnd = FAR - 1;
      b.home();
      const slab = 1.15;
      for (let z = 9; z > zEnd; z -= slab) {
        const t = small.range(0.86, 1.06);
        b.quad([Q, WALK, z], [W, WALK, z], [W, WALK, z - slab], [Q, WALK, z - slab], tone(stone2, t * 0.86), 2);
        b.box(Q + 0.02, WALK - 0.03 + small.range(-0.008, 0.008), z - slab / 2, 0.42, 0.24, slab - 0.025, tone(stone, t), 2); // the kerb, one long stone at a time
      }
      b.quad([Q + 0.02, -0.8, zEnd], [Q + 0.02, -0.8, 9], [Q + 0.02, WALK - 0.1, 9], [Q + 0.02, WALK - 0.1, zEnd], lin('#9a6a52'), 6);
      // steps down to the water
      for (const z of [-10.6, -31]) for (let i = 0; i < 4; i++) b.box(Q - 0.16 - i * 0.24, WALK - 0.16 - i * 0.2, z, 0.34, 0.2, 1.7, tone(stone, 0.9), 2);
      // flowerpots by the doors
      const potAt = (x, z, s, y = WALK) => {
        b.at(x, y, z);
        b.lathe(0, 0, 0, [[0.13 * s, 0], [0.19 * s, 0.3 * s], [0.215 * s, 0.31 * s], [0.215 * s, 0.36 * s], [0.18 * s, 0.36 * s], [0, 0.33 * s]], 14, lin(pick(['#b05a3a', '#a04a30', '#c07050'])), 10);
        const k = s * small.range(0.75, 1.05);
        greens.push({ x, y: y + 0.32 * s, z, k, yaw: small.next() * 6, tint: small.range(0.8, 1.2) });
        if (small.next() < 0.75) blooms.push({ x, y: y + 0.36 * s, z, k: k * 1.04, yaw: small.next() * 6, tint: pick(flowerTints) });
      };
      for (const [x, z, s] of [[3.86, -3.1, 1.0], [3.92, -3.75, 0.75], [3.84, -7.4, 1.1], [5.0, -4.7, 1.0], [5.0, -8.8, 0.9], [4.95, -13.2, 1.2], [3.9, -14.6, 0.85], [3.86, -15.2, 1.05], [4.95, -17.5, 1], [3.9, -27, 1.1], [5.0, -33, 1.2]]) potAt(x, z, s);
      // a bench, and a small table with two chairs outside a door
      b.at(4.98, WALK, -6.6, -Math.PI / 2);
      for (const z of [-0.12, 0, 0.12]) b.box(0, 0.44, z, 1.5, 0.04, 0.1, lin('#7a5638'), 9);
      for (const y of [0.62, 0.78]) b.box(0, y, -0.2, 1.5, 0.1, 0.035, lin('#7a5638'), 9);
      for (const x of [-0.65, 0.65]) {
        b.rod([[x, 0, 0.14], [x, 0.44, 0.14]], 0.022, iron, 8);
        b.rod([[x, 0, -0.16], [x, 0.44, -0.16], [x, 0.86, -0.24]], 0.022, iron, 8);
      }
      b.at(4.5, WALK, -11.9);
      b.lathe(0, 0, 0, [[0.24, 0], [0.03, 0.04], [0.025, 0.7], [0.32, 0.71], [0.33, 0.735], [0, 0.74]], 18, lin('#e8e0d0'), 0);
      b.lathe(0.08, 0.74, 0.05, [[0.03, 0], [0.045, 0.02], [0.05, 0.07], [0, 0.06]], 10, lin('#ffffff'), 0);
      for (const s of [-1, 1]) {
        b.at(4.5 + 0.1 * s, WALK, -11.9 + s * 0.62, s > 0 ? 0 : Math.PI);
        const g = lin('#2a6a58');
        b.lathe(0, 0.44, 0, [[0, 0], [0.19, 0], [0.19, 0.03], [0, 0.035]], 14, g, 0);
        for (const [x, z] of [[-0.13, -0.13], [0.13, -0.13], [-0.13, 0.13], [0.13, 0.13]]) b.rod([[x * 1.25, 0, z * 1.25], [x, 0.45, z]], 0.012, g, 0, 0, 5);
        b.rod([[-0.16, 0.45, 0.13], [-0.15, 0.82, 0.2], [0, 0.92, 0.21], [0.15, 0.82, 0.2], [0.16, 0.45, 0.13]], 0.013, g, 0, 0, 5);
        b.rod([[0, 0.46, 0.17], [0, 0.92, 0.21]], 0.01, g, 0, 0, 5);
      }
    }

    // -------------------------------------------------------------- the bridge
    {
      const br = lin('#b87a5c');
      const half = 1.15; // half its width
      const R = 3.3, H = 2.05;
      const low = (x) => (Math.abs(x) < R ? H * Math.sqrt(1 - (x / R) ** 2) : 0) - 0.05;
      const high = (x) => 1.0 + 1.85 * Math.pow(Math.max(0, 1 - (Math.abs(x) / 5.2) ** 2), 1.15);
      const [xa, xb] = [L, W];
      const N = 40;
      b.home();
      for (const s of [-1, 1]) {
        const z = BRIDGE + s * half;
        for (let i = 0; i < N; i++) {
          const [x0, x1] = [lerp(xa, xb, i / N), lerp(xa, xb, (i + 1) / N)];
          const c0 = Math.abs(x0) < R ? low(x0) : -0.8, c1 = Math.abs(x1) < R ? low(x1) : -0.8;
          b.quad([x0, c0, z], [x1, c1, z], [x1, high(x1) + 0.12, z], [x0, high(x0) + 0.12, z], br, 6);
          // parapet with its stone cap
          b.quad([x0, high(x0) + 0.12, z], [x1, high(x1) + 0.12, z], [x1, high(x1) + 0.86, z], [x0, high(x0) + 0.86, z], br, 6);
          b.quad([x0, high(x0) + 0.05, z - s * 0.26], [x1, high(x1) + 0.05, z - s * 0.26], [x1, high(x1) + 0.86, z - s * 0.26], [x0, high(x0) + 0.86, z - s * 0.26], br, 6);
          const yy = (x, e) => high(x) + e;
          b.quad([x0, yy(x0, 0.86), z + s * 0.06], [x1, yy(x1, 0.86), z + s * 0.06], [x1, yy(x1, 1.0), z + s * 0.06], [x0, yy(x0, 1.0), z + s * 0.06], stone, 2);
          b.quad([x0, yy(x0, 1.0), z + s * 0.06], [x1, yy(x1, 1.0), z + s * 0.06], [x1, yy(x1, 1.0), z - s * 0.32], [x0, yy(x0, 1.0), z - s * 0.32], stone, 2);
          // a thin stone line at the foot of the parapet
          b.quad([x0, yy(x0, 0.04), z + s * 0.05], [x1, yy(x1, 0.04), z + s * 0.05], [x1, yy(x1, 0.14), z + s * 0.05], [x0, yy(x0, 0.14), z + s * 0.05], stone, 2);
        }
        const A = 23;
        for (let i = 0; i < A; i++) {
          const p = (t, e) => {
            const a = Math.PI * t;
            return [Math.cos(a) * (R + e), Math.sin(a) * (H + e) - 0.05, z + s * 0.05];
          };
          const [t0, t1] = [i / A, (i + 1) / A];
          b.quad(p(t0, 0), p(t0, i === 11 ? 0.46 : 0.34), p(t1, i === 11 ? 0.46 : 0.34), p(t1, 0), tone(stone, i % 2 ? 1 : 0.86), 2);
        }
      }
      for (let i = 0; i < 28; i++) {
        const [a0, a1] = [(i / 28) * Math.PI, ((i + 1) / 28) * Math.PI];
        const p = (a, z) => [Math.cos(a) * R, Math.sin(a) * H - 0.05, z];
        b.quad(p(a0, BRIDGE - half - 0.05), p(a1, BRIDGE - half - 0.05), p(a1, BRIDGE + half + 0.05), p(a0, BRIDGE + half + 0.05), tone(br, 0.9), 6);
      }
      for (let i = 0; i < N; i++) {
        const [x0, x1] = [lerp(xa, xb, i / N), lerp(xa, xb, (i + 1) / N)];
        b.quad([x0, high(x0), BRIDGE + half], [x1, high(x1), BRIDGE + half], [x1, high(x1), BRIDGE - half], [x0, high(x0), BRIDGE - half], stone2, 2);
      }
      // iron lamp on the crown of it
      b.at(0.2, high(0) + 1.0, BRIDGE + half - 0.12);
      b.lathe(0, 0, 0, [[0.11, 0], [0.08, 0.08], [0.035, 0.18], [0.028, 1.5], [0.05, 1.54], [0.02, 1.6]], 8, iron, 8);
      b.lathe(0, 1.62, 0, [[0.08, 0], [0.14, 0.36]], 6, lin(P.windows ? '#ffb45a' : '#eef0ee'), P.windows ? 0 : 4, P.windows ? 3.2 : 0.14);
      b.lathe(0, 1.98, 0, [[0.18, 0], [0.15, 0.05], [0.05, 0.16], [0, 0.24]], 6, iron, 8);
      const F = endFront(BRIDGE + half + 0.02, 0);
      box(F, -1.25, high(-1.25) + 0.72, 1.3, 1.05);
      box(F, 1.6, high(1.6) + 0.72, 1.3, 1.05);
    }

    // -------------------------------------------------------------- mooring poles
    const pole = (x, z, h, c1, c2, lean = 0) => {
      b.at(x, 0, z, 0, small.range(-0.03, 0.03), lean + small.range(-0.03, 0.03));
      const n = 40;
      if (!c2) {
        b.lathe(0, 0, 0, [[0.1, -1], [0.085, h], [0.05, h + 0.06], [0, h + 0.07]], 9, c1, 9);
        return;
      }
      // painted in a spiral
      const seg = 16;
      for (let j = 0; j < n; j++) for (let i = 0; i < seg; i++) {
        const [y0, y1] = [-0.6 + ((h + 0.6) * j) / n, -0.6 + ((h + 0.6) * (j + 1)) / n];
        const [a0, a1] = [(i / seg) * 6.28319, ((i + 1) / seg) * 6.28319];
        const p = (a, y) => [Math.cos(a) * 0.075, y, -Math.sin(a) * 0.075];
        const c = (Math.floor((i / seg) * 2 + (y0 / 0.75) * 2 + 40) % 2 ? c1 : c2);
        b.quad(p(a0, y0), p(a1, y0), p(a1, y1), p(a0, y1), c, 0);
      }
      b.lathe(0, h, 0, [[0.09, 0], [0.1, 0.05], [0.06, 0.12], [0.08, 0.2], [0, 0.3]], 12, lin('#e0b050'), 8);
    };
    const white = lin('#ece6da');
    pole(-2.55, -3.9, 2.7, lin('#2a5a9a'), white);
    pole(-2.6, -9.6, 2.5, lin('#2a5a9a'), white, 0.03);
    pole(2.75, -5.4, 1.9, wood, null, -0.04);
    pole(2.7, -12.4, 2.0, wood, null, 0.03);
    pole(-2.6, -15.2, 2.2, lin('#a83a34'), white);
    pole(2.7, -18.2, 1.8, wood, null);
    pole(-2.7, -27, 2.3, lin('#a83a34'), white);

    const mat = (() => {
      const tex = new THREE.DataTexture(roofs, 1024, 1, THREE.RedFormat, THREE.FloatType);
      tex.needsUpdate = true; // looked up per texel: roofs and chimneys have square edges
      const v3 = (c) => new THREE.Vector3(...c);
      const shared = {
        uRoof: { value: tex }, uSunV: { value: sunV }, uSunC: { value: v3(lin(...P.sunC)) }, uSkyC: { value: v3(lin(...P.sky2)) },
        uBounce: { value: v3(lin(...P.bounce)) }, uCaustic: { value: P.caustic }, uWet: { value: P.wet ?? 0 }, uSnow: { value: P.snow ?? 0 }, uDeep: { value: v3(lin(P.water)) },
      };
      return { solid: houseMaterial(atmo, shared), shared };
    })();
    const solid = new THREE.Mesh(b.geometry(), mat.solid);
    solid.frustumCulled = false;
    scene.add(solid);

    // -------------------------------------------------------------- the boats
    {
      const boat = (len, hull, trim, cover) => {
        const g = builder();
        const ribs = 16;
        const wide = (q) => len * 0.135 * Math.pow(Math.sin(Math.PI * Math.min(0.5, 0.17 + q * 0.42)), 0.75) * (q > 0.42 ? Math.sqrt(Math.max(0, 1 - ((q - 0.42) / 0.58) ** 2.2)) : 1);
        const sheer = (q) => 0.36 + 0.03 * len * Math.pow(Math.max(0, q - 0.25) / 0.75, 2.4) + 0.05 * (1 - q);
        const z = (q) => (0.46 - q) * len;
        const at = (q, s, lvl) => [[s * wide(q) * 0.62, -0.18, z(q)], [s * wide(q) * 0.9, 0.12, z(q)], [s * wide(q), sheer(q), z(q)]][lvl];
        for (let i = 0; i < ribs; i++) {
          const [q0, q1] = [i / ribs, (i + 1) / ribs];
          for (const s of [-1, 1]) {
            for (const l of [0, 1]) {
              const f = [at(q0, s, l), at(q1, s, l), at(q1, s, l + 1), at(q0, s, l + 1)];
              g.quad(...(s > 0 ? f : [f[1], f[0], f[3], f[2]]), l ? hull : tone(hull, 0.75), 11);
            }
            g.rod([at(q0, s, 2), at(q1, s, 2)], 0.028, trim, 9, 0, 6);
          }
          if (cover) {
            // a canvas drawn over hoops, sagging a little between them
            const K = 8;
            const ridge = (q) => (0.13 * (1 - q) + 0.3 * Math.pow(Math.sin(Math.PI * clamp(q / 0.86, 0, 1)), 0.5)) * (1 - 0.12 * Math.abs(Math.sin(q * ribs * 0.9)));
            const c = (q, k) => {
              const a = (k / K) * Math.PI;
              const w = wide(q) + 0.035;
              return [Math.cos(a) * w, sheer(q) - 0.06 * Math.abs(Math.cos(a)) ** 6 + 0.02 + Math.sin(a) * ridge(q), z(q)];
            };
            for (let k = 0; k < K; k++) g.quad(c(q0, k), c(q1, k), c(q1, k + 1), c(q0, k + 1), cover, 7);
          } else {
            g.quad([-wide(q0) * 0.85, 0.1, z(q0)], [wide(q0) * 0.85, 0.1, z(q0)], [wide(q1) * 0.85, 0.1, z(q1)], [-wide(q1) * 0.85, 0.1, z(q1)], lin('#8a6a4a'), 9);
          }
        }
        const f = [at(0, -1, 0), at(0, 1, 0), at(0, 1, 2), at(0, -1, 2)];
        g.quad(...f, tone(hull, 0.9), 11);
        if (cover) for (const q of [0.12, 0.3, 0.48, 0.66]) g.rod([[wide(q) + 0.045, sheer(q) - 0.05, z(q)], [wide(q) + 0.03, sheer(q) - 0.2, z(q)]], 0.008, white, 0, 0, 4);
        else {
          for (const q of [0.2, 0.45, 0.7]) g.box(0, sheer(q) - 0.1, z(q), wide(q) * 1.92, 0.04, 0.26, lin('#a07a50'), 9);
          for (const s of [-1, 1]) {
            g.rod([[s * 0.16, sheer(0.4) + 0.03, z(0.02)], [s * 0.2, sheer(0.4) + 0.05, z(0.7)]], 0.022, lin('#c8a070'), 9, 0, 6);
            g.box(s * 0.21, sheer(0.4) + 0.05, z(0.77), 0.13, 0.025, 0.6, lin('#c8a070'), 9);
          }
        }
        g.rod([[0, sheer(0.98) + 0.02, z(0.985)], [0, sheer(1) + 0.16, z(1.0)]], 0.035, trim, 9, 0, 6);
        return g.geometry();
      };
      const fleet = [
        // x, z, length, turn, hull, trim, cover
        [-2.45, -6.7, 5.0, 0.03, '#1e4a6a', '#e0c890', '#e4d8bc'],
        [2.42, -8.3, 4.6, 3.1, '#8a3428', '#e8d8b0', '#2a5a7a'],
        [2.45, -3.0, 3.6, 0.08, '#e8e0cc', '#7a4a2a', null],
        [-2.5, -12.6, 5.2, 3.18, '#2a5a48', '#e0c890', '#b8502e'],
        [2.45, -15.4, 5.0, 0.02, '#e0d4b8', '#7a4a2a', '#4a7a5a'],
        [-2.5, -30, 5.2, 0.0, '#8a3428', '#e8d8b0', '#e4d8bc'],
        [2.4, -36, 5.0, 3.14, '#1e4a6a', '#e0c890', '#c88a3a'],
      ];
      fleet.forEach(([x, z, len, turn, hull, trim, cover], i) => {
        const m = new THREE.Mesh(boat(len, lin(hull), lin(trim), cover ? lin(cover) : null), mat.solid);
        m.position.set(x, 0, z);
        m.rotation.order = 'YXZ';
        m.frustumCulled = false;
        scene.add(m);
        const s = i * 1.9;
        addUpdater((t) => {
          m.position.set(x + 0.04 * Math.sin(t * 0.23 + s), 0.012 * Math.sin(t * 0.9 + s), z + 0.05 * Math.sin(t * 0.17 + s * 2));
          m.rotation.set(0.006 * Math.sin(t * 0.7 + s), turn + 0.015 * Math.sin(t * 0.21 + s), 0.018 * Math.sin(t * 0.83 + s * 1.3));
        });
      });
    }

    // -------------------------------------------------------------- flowers and leaves
    {
      const skyC = lin(...P.sky2);
      const light = { sunDir: sunV, sun: lin(P.sunC[0], P.sunC[1] * 0.34), sky: tone(skyC, 0.95), ground: tone(lin(...P.bounce), 0.9) };
      const cards = COARSE ? 60 : 110;
      const leafC = P.snow ? ['#28422c', '#567058', '#dfe8f4'] : ['#1c4020', '#4c8a34', '#94b84c'];
      const g = leafyShrub({ rng: small, light, dark: lin(leafC[0]), leaf: lin(leafC[1]), tip: lin(leafC[2]), puffs: 6, spread: 0.34, size: [0.18, 0.28], cards, cardSize: 0.24, density: 3.5, tall: 0.2 });
      const leaves = plant(g, foliageMaterial(atmo, { shape: 'leaf', cells: 3 }), greens, () => 0, { sink: 0 });
      leaves.frustumCulled = false;
      scene.add(leaves);
      const fl = [0.9, 0.9, 0.9];
      const g2 = leafyShrub({ rng: small, light, dark: tone(fl, 0.6), leaf: fl, puffs: 6, spread: 0.36, size: [0.19, 0.29], cards: Math.round(cards * 0.5), cardSize: 0.2, density: 1.6, tall: 0.22, translucency: 0.7 });
      const petals = plant(g2, foliageMaterial(atmo, { shape: 'blossom', cells: 3 }), blooms.filter(() => !P.snow || small.next() < 0.4), () => 0, { sink: 0 });
      petals.frustumCulled = false;
      scene.add(petals);
    }

    // pigeons high over the roofs
    scene.add(createBirds(atmo, { rng: small, count: 9, center: [2, -48], radius: [9, 22], height: [17, 25], span: [0.7, 0.9], speed: [6, 8], color: [0.12, 0.12, 0.15], beat: 0.7 }));

    // -------------------------------------------------------------- water
    {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const water = new Reflector(new THREE.PlaneGeometry(26, 100), {
        shader: WaterShader,
        textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
        textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
        color: 0x000000,
        clipBias: 0.001,
      });
      for (const src of [atmo.uniforms, mat.shared]) for (const key in src) water.material.uniforms[key] = src[key];
      water.rotation.x = -Math.PI / 2;
      water.position.z = -40;
      scene.add(water);
    }

    if (P.wet || P.snow) {
      const fall = P.wet
        ? createParticles({ rng: small, count: COARSE ? 500 : 1100, box: [16, 12, 22], color: ['#c8d8e8', 0.6], size: 0.026, velocity: [0.3, -7.5, 0.2], sway: 0.03, opacity: 0.5 })
        : createParticles({ rng: small, count: COARSE ? 260 : 520, box: [16, 10, 22], color: ['#ffffff', 0.9], size: 0.04, velocity: [0.12, -0.55, 0.08], sway: 0.35, opacity: 0.8 });
      scene.add(fall.object);
      addUpdater(fall.update);
    } else {
      const motes = createParticles({ rng: small, count: COARSE ? 120 : 260, box: [9, 7, 18], color: ['#ffe8b8', 0.7], size: 0.02, velocity: [0.05, 0.02, -0.04], sway: 0.3, opacity: 0.5, twinkle: 0.6 });
      scene.add(motes.object);
      addUpdater(motes.update);
    }

    const ph = rng.range(0, 6);
    return {
      post: { exposure: P.exposure, bloom: P.bloom, godRays: P.rays, vignette: 0.32, grade: P.grade },
      cameraAt(t, pos, target) {
        const wide = clamp((camera.aspect - 0.5) / 1.2, 0, 1);
        const s = Math.sin(t * 0.045 + ph);
        pos.set(s * lerp(0.35, 0.7, wide) + 0.2, 1.85 + 0.12 * Math.sin(t * 0.06), 2.6 - 1.6 * (0.5 - 0.5 * Math.cos(t * 0.033)));
        target.set(lerp(-0.2, -0.35, wide) - s * 0.3, lerp(3.4, 2.95, wide), -16);
      },
    };
  },
};
