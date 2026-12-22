import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createStalks, foliageMaterial, leafyTree, plant } from '../flora.js';
import { clamp, lerp, lin, makeRng, sunDirection } from '../util.js';

// A travelling fair pitched in a field for the night. A big wheel turns slowly with its spokes of
// bulbs chasing, the carousel goes round with its horses rising and falling, and strings of lamps
// sag across the lane between the stalls. Everything solid is lit per pixel by a dozen pools of
// light (the wheel, the carousel, each stall); every bulb is a soft point that chases or glows.
//
// Units are metres. The camera stands in the field near z = 10 and looks down the lane towards -z.

const LIGHTS = 14;

const MOODS = {
  dusk: {
    sky: { zenith: '#081650', horizon: '#ff9a50', ground: '#07070c', skyCurve: 0.2, sun: ['#ff9a50', 1.0], sunEl: -2.5, glow: [0.7, 6, 0, 1], horizonGlow: 0.9, stars: 0.12 },
    clouds: { cover: 0.24, lit: ['#ffb07a', 0.7], shade: '#1e2a62', opacity: 0.7 },
    fog: { density: 0.0016, falloff: 0.03, tint: ['#4a5a96', 0.3] },
    ambient: ['#6878c0', 0.5], bounce: ['#2a2018', 1],
    grass: ['#2a3a1e', '#46522a'], dirt: '#7a6448',
    bulb: '#ffc070', bulb2: '#ff5a8a', wheel2: '#7ad8ff', festoon: ['#ffc070', '#ff4a3a', '#5aff8a', '#6aa8ff', '#ffd84a'],
    pool: 1.0, halo: 0.2, haze: 0.5, wet: 0, trees: '#0a1010',
    exposure: 1.0, bloom: [0.75, 0.5, 0.82],
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a0a28', gain: '#fff4ea' },
  },
  night: {
    sky: { zenith: '#030820', horizon: '#1e2444', ground: '#040408', skyCurve: 0.42, sun: ['#ffb070', 0.2], sunEl: -20, glow: [0, 4, 0, 1], horizonGlow: 0.15, stars: 0.9, milkyWay: 0.45 },
    clouds: { cover: 0.1, lit: ['#5a6090', 0.4], shade: '#10142a', opacity: 0.5 },
    moon: { color: ['#fff2d8', 2.2], sizeDeg: 1.3, phase: 0.6 },
    fog: { density: 0.0012, falloff: 0.03, tint: ['#2a2a48', 0.4] },
    ambient: ['#3a4c90', 0.32], bounce: ['#2a1e14', 1],
    grass: ['#22301e', '#3a4626'], dirt: '#6a5640',
    bulb: '#ffb860', bulb2: '#ffd890', wheel2: '#ff5a6a', festoon: ['#ffbe66', '#ffbe66', '#ff5a40', '#ffd84a', '#ffbe66'],
    pool: 1.1, halo: 0.25, haze: 0.6, wet: 0, trees: '#05080a',
    exposure: 1.02, bloom: [0.8, 0.5, 0.8],
    grade: { contrast: 1.12, saturation: 1.08, lift: '#04061c', gain: '#fff2e2' },
  },
  fog: {
    sky: { zenith: '#141a34', horizon: '#4a3e5c', ground: '#0c0a10', skyCurve: 0.6, sun: ['#ff9a70', 0.25], sunEl: -8, glow: [0.2, 4, 0, 1], horizonGlow: 0.3, stars: 0 },
    clouds: { cover: 0.7, lit: ['#5c4c6a', 0.6], shade: '#1a1828', opacity: 0.8 },
    fog: { density: 0.0065, falloff: 0.06, tint: ['#4a3e5c', 0.5], noise: [0.35, 0.05, 0.6, 0.2] },
    ambient: ['#6a6488', 0.4], bounce: ['#2a1c16', 1],
    grass: ['#2a3422', '#424a2a'], dirt: '#76624a',
    bulb: '#ffb868', bulb2: '#ff7a9a', wheel2: '#9ae0ff', festoon: ['#ffb868', '#ff6040', '#ffd060', '#7affa0', '#ffb868'],
    pool: 1.15, halo: 0.5, haze: 0.8, wet: 0, trees: '#1a1820',
    exposure: 1.0, bloom: [0.9, 0.62, 0.75],
    grade: { contrast: 1.06, saturation: 1.0, lift: '#141024', gain: '#fff0e4' },
  },
  rain: {
    sky: { zenith: '#0a0f2c', horizon: '#7a4a62', ground: '#05050a', skyCurve: 0.3, sun: ['#ff8a70', 0.6], sunEl: -5, glow: [0.35, 5, 0, 1], horizonGlow: 0.5, stars: 0.1 },
    clouds: { cover: 0.56, lit: ['#d07a88', 0.55], shade: '#1c1c40', opacity: 0.85 },
    fog: { density: 0.003, falloff: 0.04, tint: ['#5a3c64', 0.4] },
    ambient: ['#5a5aa0', 0.38], bounce: ['#20181a', 1],
    grass: ['#22301e', '#3a4626'], dirt: '#5a4a38',
    bulb: '#ffbc6a', bulb2: '#ff4ab0', wheel2: '#4ae8ff', festoon: ['#ffbc6a', '#ff4ab0', '#4ae8ff', '#ffbc6a', '#ffe060'],
    pool: 1.0, halo: 0.35, haze: 0.7, wet: 1, trees: '#06080c',
    exposure: 0.98, bloom: [0.8, 0.5, 0.8],
    grade: { contrast: 1.14, saturation: 1.16, lift: '#0a0824', gain: '#fff0f4' },
  },
};

const col = (hex, k = 1) => lin(hex, k);
const tone = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const Y = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------------------------------------
// Shading. One material lights every solid thing: sky light from above, the field's bounce from
// below, and a falloff from each pool of light. Surface kinds (aInfo.x): 0 paint, 1 metal (a sheen
// from the lamps), 2 canvas (light shows through a little), 4 paint tinted per instance. aInfo.y > 0
// glows by itself.

const LIGHT_GLSL = /* glsl */ `
uniform vec4 uLP[${LIGHTS}];
uniform vec3 uLC[${LIGHTS}];
uniform vec3 uSkyLight;
uniform vec3 uBounce;
vec3 pools(vec3 P, vec3 N, vec3 V, float sheen, float through, out vec3 spec) {
  vec3 sum = vec3(0.0);
  spec = vec3(0.0);
  for (int i = 0; i < ${LIGHTS}; i++) {
    vec3 L = uLP[i].xyz - P;
    float r = uLP[i].w;
    float d2 = dot(L, L);
    if (d2 > r * r * 13.0) continue;
    float d = sqrt(d2 + 1e-4);
    vec3 l = L / d;
    float att = r * r / (r * r + d2) * (1.0 - smoothstep(r * 2.2, r * 3.6, d));
    float nl = dot(N, l);
    float diff = max(nl, 0.0) * 0.85 + 0.15 + through * max(-nl, 0.0);
    sum += uLC[i] * att * diff;
    if (sheen > 0.0) {
      vec3 h = l + V;
      h /= max(length(h), 1e-4);
      spec += uLC[i] * att * pow(max(dot(N, h), 0.0), 40.0) * sheen;
    }
  }
  return sum;
}
`;

function fairMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'Fair',
    side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vAtmoView;
      void main() {
        mat4 m = modelMatrix;
#ifdef USE_INSTANCING
        m = m * instanceMatrix;
#endif
        vec3 pos = position;
        vec3 nrm = normal;
#ifdef USE_INSTANCING
        // walkers (lifted a hair off the ground) swing their legs from the hip as they go
        if (aInfo.x > 4.9) {
          float walk = step(0.001, instanceMatrix[3].y);
          float side = aInfo.x < 6.0 ? -1.0 : 1.0;
          float hip = fract(aInfo.x);
          float a = sin(dot(instanceMatrix[3].xz, vec2(2.4))) * 0.38 * side * walk;
          float dy = pos.y - hip;
          float ca = cos(a), sa = sin(a);
          pos.yz = vec2(hip + dy * ca - pos.z * sa, dy * sa + pos.z * ca);
          nrm.yz = vec2(nrm.y * ca - nrm.z * sa, nrm.y * sa + nrm.z * ca);
        }
#endif
        vec4 w = m * vec4(pos, 1.0);
        vP = w.xyz;
        vN = mat3(m) * nrm;
        vC = color;
#ifdef USE_INSTANCING_COLOR
        if (aInfo.x > 3.5) vC *= instanceColor;
#endif
        vI = aInfo;
        vec4 mv = viewMatrix * w;
        vAtmoView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LIGHT_GLSL +
      /* glsl */ `
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vAtmoView;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vP);
        float kind = vI.x;
        float metal = step(0.5, kind) * step(kind, 1.5);
        float canvas = step(1.5, kind) * step(kind, 2.5);
        vec3 spec;
        vec3 light = pools(vP, N, V, metal * 1.6 + 0.12, canvas * 0.7, spec);
        light += uSkyLight * (0.45 + 0.55 * (N.y * 0.5 + 0.5)) + uBounce * max(-N.y, 0.0);
        vec3 c = vC * light + spec;
        if (vI.y > 0.0) c = vC * vI.y + c * 0.25;
        gl_FragColor = vec4(atmoFog(max(c, 0.0), vAtmoView), 1.0);
      }`,
  });
}

// Every bulb: a hot core and a soft halo, kept a couple of pixels wide far off. aInfo: x size in
// metres, y pattern (0 steady, 1 wheel spoke, 2 wheel rim, 3 marquee, 4 slide, 9 haze), z and w
// where the bulb sits in its pattern.
function bulbMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'FairBulbs',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      uniform float uHalo;
      attribute vec3 color;
      attribute vec4 aInfo;
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vSoft;

      float wheelSpokes(int k, float a, float b) {
        if (k == 0) return smoothstep(0.55, 1.0, fract(a * 1.2 - uTime * 0.7));           // rings running outwards
        if (k == 1) return step(0.5, fract(b * 8.0 + floor(uTime * 1.6) * 0.5));          // every other spoke
        return smoothstep(0.35, 1.0, 0.5 + 0.5 * sin((b - a * 0.12) * 12.566 - uTime * 1.6)); // a sweep around
      }
      float wheelRim(int k, float a) {
        if (k == 0) return step(0.5, fract(a * 32.0 - uTime * 2.0));
        if (k == 1) return smoothstep(0.6, 1.0, fract(a * 4.0 + uTime * 0.35));
        return 0.6 + 0.4 * step(0.5, fract(a * 64.0 + floor(uTime * 2.0) * 0.5));
      }
      float lit(float pat, float a, float b) {
        if (pat < 0.5) return 0.88 + 0.12 * sin(uTime * (1.5 + b * 4.0) + b * 60.0);
        float m = uTime / 11.0;
        int k0 = int(mod(floor(m), 3.0));
        int k1 = int(mod(floor(m) + 1.0, 3.0));
        float f = smoothstep(0.82, 1.0, fract(m));
        if (pat < 1.5) return mix(wheelSpokes(k0, a, b), wheelSpokes(k1, a, b), f);
        if (pat < 2.5) return mix(wheelRim(k0, a), wheelRim(k1, a), f);
        if (pat < 3.5) return 0.35 + 0.65 * step(0.5, fract(a * 0.5 + floor(uTime * 1.3) * 0.5));
        if (pat < 4.5) return 0.4 + 0.6 * smoothstep(0.6, 1.0, fract(a * 0.08 + uTime * 0.5));
        return 1.0;
      }
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        float haze = step(8.5, aInfo.y);
        float size = aInfo.x * (1.0 + uHalo * (1.0 - haze) * 1.6);
        float px = size * uScale / max(-mv.z, 0.5);
        float minPx = 3.2 * uScale / 700.0;
        float sz = clamp(px, minPx, 150.0 * uScale / 700.0 * (1.0 + haze * 6.0));
        float k = clamp(px / sz, 0.0, 1.0);
        float on = lit(aInfo.y, aInfo.z, aInfo.w);
        vColor = color * mix(0.12, 1.0, on) * mix(0.3, 1.0, k);
        vSoft = haze;
        gl_PointSize = sz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform float uHalo;
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vSoft;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        float core = exp(-r * 22.0) * 1.6;
        float halo = exp(-r * 4.5) * (0.22 + 0.4 * uHalo);
        float a = vSoft > 0.5 ? exp(-r * 3.0) * (1.0 - r) : (core + halo) * (1.0 - r * r);
        vec3 c = vColor * a;
        vec3 fogged = atmoFog(c, vViewPos);
        float keep = clamp(1.0 - length(fogged - c) / max(length(c) + 0.25, 0.25), 0.2, 1.0);
        gl_FragColor = vec4(c * keep, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

function bulbPoints(items, material) {
  const n = items.length;
  const pos = new Float32Array(n * 3);
  const colr = new Float32Array(n * 3);
  const info = new Float32Array(n * 4);
  items.forEach((it, i) => {
    pos.set(it.p, i * 3);
    colr.set(it.c, i * 3);
    info.set([it.s, it.pat ?? 0, it.a ?? 0, it.b ?? (i * 0.618034) % 1], i * 4);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 5;
  return points;
}

// ---------------------------------------------------------------------------------------------
// The field: grass, a trodden lane of earth through the fair, the pools of light on it, and after
// rain a mirror in the puddles.

const GROUND_GLSL = /* glsl */ `
uniform vec3 uGrassA;
uniform vec3 uGrassB;
uniform vec3 uDirt;
uniform vec4 uCarousel;   // xz centre, radius
uniform vec4 uWheelBase;  // xz centre, radius
float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
float laneMask(vec2 p) {
  float w = dsNoise(p * 0.35) * 1.6 + dsNoise(p * 1.3) * 0.6;
  float d = segDist(p, vec2(0.5, 12.0), vec2(-1.5, -60.0)) - 3.2;
  d = min(d, length(p - uCarousel.xy) - uCarousel.z);
  d = min(d, length(p - uWheelBase.xy) - uWheelBase.z);
  d = min(d, segDist(p, uCarousel.xy, vec2(-1.0, -26.0)) - 2.0);
  d = min(d, segDist(p, uWheelBase.xy, vec2(-1.0, -44.0)) - 2.4);
  return 1.0 - smoothstep(-1.5, 2.2, d - w);
}
`;

function groundShader(atmo, shared, P, wet) {
  return {
    name: 'FairGround',
    defines: wet ? { WET: 1 } : {},
    uniforms: {
      ...atmo.uniforms,
      ...shared,
      color: { value: new THREE.Color(0, 0, 0) },
      tDiffuse: { value: null },
      textureMatrix: { value: new THREE.Matrix4() },
      uGrassA: { value: new THREE.Color(...col(P.grass[0])) },
      uGrassB: { value: new THREE.Color(...col(P.grass[1])) },
      uDirt: { value: new THREE.Color(...col(P.dirt)) },
    },
    vertexShader: /* glsl */ `
      uniform mat4 textureMatrix;
      varying vec4 vUv;
      varying vec3 vP;
      varying vec3 vAtmoView;
      void main() {
        vUv = textureMatrix * vec4(position, 1.0);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vec4 mv = viewMatrix * w;
        vAtmoView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LIGHT_GLSL +
      GROUND_GLSL +
      /* glsl */ `
      uniform sampler2D tDiffuse;
      varying vec4 vUv;
      varying vec3 vP;
      varying vec3 vAtmoView;
      void main() {
        vec2 p = vP.xz;
        float dist = length(vAtmoView);
        // grass: clumps and tufts, which fade to their average far off
        float fine = 1.0 - smoothstep(20.0, 70.0, dist);
        float n = dsNoise(p * 0.12) * 0.55 + dsNoise(p * 0.7) * 0.3 + (dsNoise(p * 4.0) * 0.6 + dsNoise(p * 13.0) * 0.4 - 0.5) * 0.3 * fine + 0.075 * (1.0 - fine);
        vec3 grass = mix(uGrassA, uGrassB, clamp(n, 0.0, 1.0));
        float lane = laneMask(p);
        float mud = dsNoise(p * 0.9 + 7.0) * 0.6 + dsNoise(p * 3.1) * 0.4;
        vec3 dirt = uDirt * (0.7 + 0.6 * mud);
        vec3 albedo = mix(grass, dirt, lane);
        vec3 N = vec3(0.0, 1.0, 0.0);
        vec3 V = normalize(cameraPosition - vP);
        vec3 spec;
        float wet = 0.0;
#ifdef WET
        // puddles lie in the ruts of the lane and in hollows of the field
        float hollow = dsNoise(p * 0.22 + 3.0) * 0.65 + dsNoise(p * 0.8) * 0.35;
        float puddle = smoothstep(0.52, 0.6, hollow * (0.55 + 0.6 * lane) + lane * 0.12);
        wet = max(puddle, lane * 0.45 + 0.12);
#endif
        vec3 light = pools(vP, N, V, wet * 1.2, 0.0, spec);
        light += uSkyLight * 0.7;
        vec3 c = albedo * light * (1.0 - wet * 0.35) + spec * (0.1 + 0.4 * wet);
#ifdef WET
        float rip = dsNoise(p * 3.0 + uTime * vec2(0.3, -0.2)) - 0.5;
        vec4 uv = vUv;
        uv.x += rip * 0.25 * (1.0 - puddle * 0.8);
        uv.y += (dsNoise(p * 1.4) - 0.5) * 0.6 * (1.0 - puddle);
        vec3 refl = texture2DProj(tDiffuse, uv).rgb;
        float fres = 0.08 + 0.92 * pow(1.0 - max(V.y, 0.0), 5.0);
        c = mix(c, refl * (0.25 + 0.75 * fres), puddle * 0.92);
        c += refl * 0.18 * (1.0 - puddle) * wet * fres;
#endif
        gl_FragColor = vec4(atmoFog(max(c, 0.0), vAtmoView), 1.0);
      }`,
  };
}

// ---------------------------------------------------------------------------------------------
// Pieces

// Gondola, hanging from its pivot at the origin; it swings in the plane of the wheel.
function gondolaGeometry() {
  const b = builder();
  const steel = col('#d8d4cc');
  const white = [1, 1, 1];
  b.home();
  for (const s of [-1, 1]) b.rod([[0, 0.05, s * 0.55], [0, -0.9, s * 0.62], [0, -1.55, s * 0.95]], 0.05, steel, 1);
  b.rod([[0, 0.02, -0.62], [0, 0.02, 0.62]], 0.07, steel, 1);
  // tub: tinted per gondola
  b.lathe(0, 0, 0, [[0.0, -2.75], [0.62, -2.75], [0.86, -2.55], [0.98, -2.05], [1.02, -1.55], [0.96, -1.48]], 14, white, 4);
  b.lathe(0, 0, 0, [[0.9, -1.5], [0.9, -2.2], [0.0, -2.2]], 14, tone(white, 0.35), 4);
  // canopy with a lamp under it
  b.lathe(0, 0, 0, [[1.12, -0.82], [0.92, -0.68], [0.25, -0.38], [0.0, -0.33]], 14, white, 4);
  b.lathe(0, 0, 0, [[0.0, -0.85], [1.1, -0.86]], 14, tone(white, 0.5), 4);
  b.rod([[0, -0.35, 0], [0, -2.2, 0]], 0.05, steel, 1);
  b.box(0, -0.95, 0, 0.22, 0.12, 0.22, col('#ffd8a0'), 0, 3.0);
  return b.geometry();
}

// A carousel horse with its pole running through the saddle, facing +z.
function horseGeometry() {
  const b = builder();
  const body = [1, 1, 1];
  b.at(0, 0, 0, 0, Math.PI / 2, 0);
  b.lathe(0, 0, 0, [[0, -0.74], [0.16, -0.7], [0.27, -0.46], [0.3, -0.05], [0.28, 0.35], [0.19, 0.6], [0, 0.66]], 9, body, 4);
  b.home();
  const leg = (pts) => b.rod(pts, 0.055, body, 4, 0, 5);
  b.rod([[0, 0.12, 0.45], [0, 0.55, 0.7], [0, 0.72, 0.82]], 0.12, body, 4, 0, 6); // neck
  b.rod([[0, 0.76, 0.78], [0, 0.62, 1.12]], 0.095, body, 4, 0, 6); // head
  for (const s of [-1, 1]) b.rod([[s * 0.05, 0.84, 0.82], [s * 0.06, 0.96, 0.78]], 0.025, body, 4, 0, 3); // ears
  b.rod([[0, 0.3, 0.42], [0, 0.72, 0.66], [0, 0.88, 0.76]], 0.06, col('#c89a3a'), 1, 0, 4); // gilt mane
  for (const s of [-1, 1]) {
    leg([[s * 0.13, -0.12, 0.42], [s * 0.13, -0.38, 0.68], [s * 0.13, -0.58, 0.52]]);
    leg([[s * 0.13, -0.12, -0.48], [s * 0.13, -0.55, -0.68], [s * 0.13, -0.8, -0.55]]);
  }
  b.rod([[0, 0.12, -0.7], [0, -0.1, -0.86], [0, -0.42, -0.94]], 0.065, col('#d8c8a8'), 0, 0, 5);
  b.box(0, 0.3, -0.06, 0.64, 0.09, 0.5, col('#b01a2a'), 0);
  b.box(0, 0.24, -0.06, 0.68, 0.05, 0.6, col('#d8a838'), 1);
  b.rod([[0, 0.62, 1.0], [0, 0.32, 0.25]], 0.018, col('#d8a838'), 1, 0, 3); // reins
  return b.geometry();
}

// People, about 1.75 m tall: legs and shoes, a coat or a jacket or a dress, arms, a neck, a round
// head with hair or a hat. Parts of kind 4 take each person's coat colour. Bodies are built round
// and then pressed a little flatter front to back; heads stay round.
function figure(body, head, { x = 0, z = 0, s = 1, coat = 'long', hat = null, hair = '#2a1e18', skin = '#a87a60', left = null, right = null, balloon = null, scarf = null, cloth = [1, 1, 1] }) {
  const P = (px, py, pz) => [x + px * s, py * s, z + pz * s];
  const turn = (bb, profile, seg, color, k = 0, e = 0, cx = 0, cy = 0, cz = 0, sweep, a0) =>
    bb.lathe(x + cx * s, cy * s, z + cz * s, profile.map(([r, h]) => [r * s, h * s]), seg, color, k, e, sweep, a0);
  const legs = coat === 'dress' ? col('#4a3c40') : tone(cloth, 0.42);
  for (const sd of [-1, 1]) {
    // legs and shoes carry kind 5 (left) or 6 (right) plus the hip height, so walkers can swing them
    const leg = (sd < 0 ? 5 : 6) + 0.86 * s;
    body.rod([P(sd * 0.085, 0.86, 0), P(sd * 0.09, 0.47, 0.015), P(sd * 0.092, 0.09, 0)], 0.056 * s, legs, leg, 0, 6);
    body.rod([P(sd * 0.093, 0.045, -0.035), P(sd * 0.098, 0.04, 0.11)], 0.042 * s, col('#30282a'), leg, 0, 5);
  }
  const top = [[0.2, 1.32], [0.205, 1.39], [0.15, 1.455], [0.06, 1.485], [0, 1.49]];
  const torso = {
    long: [[0, 0.44], [0.205, 0.46], [0.19, 0.7], [0.165, 0.95], [0.168, 1.15], ...top],
    jacket: [[0, 0.74], [0.18, 0.75], [0.17, 0.95], [0.17, 1.15], ...top],
    dress: [[0, 0.5], [0.26, 0.52], [0.21, 0.74], [0.145, 0.98], [0.15, 1.15], [0.185, 1.32], [0.19, 1.39], [0.14, 1.45], [0.06, 1.48], [0, 1.485]],
  }[coat];
  turn(body, torso, 11, cloth, 4);
  if (coat === 'jacket') turn(body, [[0, 0.76], [0.155, 0.765], [0.155, 0.9], [0, 0.9]], 10, legs, 4);
  if (scarf) turn(body, [[0.075, 1.43], [0.115, 1.45], [0.105, 1.53], [0.07, 1.545]], 10, col(scarf), 0);
  // arms: hanging loose unless a hand reaches for something
  for (const sd of [-1, 1]) {
    const want = sd < 0 ? left : right;
    const hand = want ?? [sd * 0.235, 0.86, 0.05];
    const elbow = want ? [lerp(sd * 0.22, want[0], 0.35), lerp(1.36, want[1], 0.55) - 0.06, lerp(0, want[2], 0.5) + 0.03] : [sd * 0.25, 1.12, 0.0];
    body.rod([P(sd * 0.19, 1.39, 0), P(...elbow), P(...hand)], 0.05 * s, cloth, 4, 0, 5);
    turn(head, [[0, -0.045], [0.032, -0.03], [0.036, 0.0], [0.026, 0.03], [0, 0.04]], 6, col(skin), 0, 0, hand[0], hand[1], hand[2]);
  }
  // neck, head, hair
  head.rod([P(0, 1.45, 0), P(0, 1.55, 0)], 0.042 * s, col(skin), 0, 0, 6);
  turn(head, [[0, 1.525], [0.06, 1.54], [0.093, 1.585], [0.1, 1.645], [0.09, 1.705], [0.055, 1.75], [0, 1.765]], 11, col(skin));
  const hc = col(hair);
  turn(head, [[0.096, 1.6], [0.106, 1.65], [0.1, 1.71], [0.065, 1.765], [0, 1.782]], 11, hc, 0, 0, 0, 0, -0.012, Math.PI * 1.3, Math.PI * 0.5 - Math.PI * 0.65);
  turn(head, [[0.092, 1.69], [0.08, 1.735], [0.05, 1.772], [0, 1.785]], 11, hc);
  if (hat === 'beanie') turn(head, [[0, 1.655], [0.109, 1.66], [0.104, 1.73], [0.07, 1.79], [0.03, 1.81], [0, 1.812]], 11, col('#7a2a2a'), 0);
  if (hat === 'brim') {
    turn(head, [[0, 1.69], [0.19, 1.69], [0.19, 1.703], [0.11, 1.71], [0, 1.71]], 12, col('#2a2420'), 0);
    turn(head, [[0.105, 1.705], [0.1, 1.79], [0.09, 1.82], [0, 1.83]], 11, col('#2a2420'), 0);
  }
  if (balloon) {
    const h = balloon.at;
    const top = [h[0] + 0.12, h[1] + 0.75, h[2] + 0.05];
    head.rod([P(...h), P(top[0], top[1] - 0.02, top[2])], 0.004, col('#d8d8d8'), 0, 0, 3);
    turn(head, [[0, -0.02], [0.08, 0.04], [0.15, 0.16], [0.155, 0.28], [0.09, 0.38], [0, 0.4]].map(([r, y]) => [r / s, y / s]), 10, col(balloon.color), 2, 0.2, top[0], top[1], top[2]);
  }
}

// One geometry per kind of person (or group), so each can be placed as an instance.
function peopleGeometries() {
  const make = (...figs) => {
    const body = builder();
    const head = builder();
    for (const f of figs) figure(body, head, f);
    const g = body.geometry();
    g.scale(1, 1, 0.74);
    const out = mergeGeometries([g, head.geometry()]);
    g.dispose();
    return out;
  };
  return [
    make({ coat: 'long', hair: '#3a2a1e' }),
    make({ coat: 'jacket', scarf: '#c8a040', hat: 'beanie', hair: '#1a1412', skin: '#8a5e44' }),
    make({ coat: 'long', hat: 'brim', hair: '#5a4a3a', skin: '#c09478' }),
    // a couple, hand in hand
    make({ x: -0.27, coat: 'jacket', hair: '#2a1a14', right: [0.2, 0.95, 0.08] }, { x: 0.27, s: 0.95, coat: 'dress', hair: '#6a3a22', skin: '#c49a7e', left: [-0.2, 1.0, 0.08] }),
    // a child holding a balloon
    make({ s: 0.62, coat: 'jacket', hair: '#4a3020', skin: '#c49a7e', right: [0.22, 1.5, 0.1], balloon: { at: [0.22, 1.5, 0.1], color: '#ff3a5a' } }),
    // a grown-up and a child, hand in hand
    make({ x: -0.18, coat: 'long', hair: '#1a1412', skin: '#8a5e44', right: [0.16, 0.86, 0.06] }, { x: 0.3, s: 0.6, coat: 'dress', hair: '#2a1a14', skin: '#8a5e44', left: [-0.35, 1.25, 0.06], right: [0.26, 1.48, 0.12], balloon: { at: [0.26, 1.48, 0.12], color: '#ffd23a' } }),
  ];
}

const around = (x, y, z, ry, ox, oz) => new THREE.Vector3(x, y, z).applyAxisAngle(Y, ry).add(new THREE.Vector3(ox, 0, oz)).toArray();

// ---------------------------------------------------------------------------------------------

export default {
  id: 'night-fair',
  title: 'Night Fair',
  subtitle: 'The wheel turns slowly over a field full of lights',
  swatch: ['#1a2060', '#ffb048'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const mood = rng.pick(['dusk', 'night', 'fog', 'rain']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6)); // details draw from here
    const unseen = []; // left out of the wet field's mirror
    const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);

    // -------------------------------------------------------------- sky
    const sunAz = rng.range(-25, 15);
    const sunDir = sunDirection(sunAz, P.sky.sunEl);
    atmo.set({
      ...P.sky,
      sunDir,
      sunColor: P.sky.sun,
      milkyWay: P.sky.milkyWay ?? 0,
      fog: { density: P.fog.density, falloff: P.fog.falloff, base: 0, tint: P.fog.tint, noise: P.fog.noise ?? [0, 0.01, 0, 0] },
      clouds: { ...P.clouds, scale: rng.range(1.0, 1.5), height: 0.16, wind: [0.003, 0.001] },
    });
    if (P.moon) atmo.set({ sunDir, moon: { dir: sunDirection(sunAz + rng.sign() * rng.range(25, 40), rng.range(20, 30)), ...P.moon } });

    // -------------------------------------------------------------- layout
    const hub = new THREE.Vector3(-14 + rng.range(-1.5, 1.5), 17.2, -48 + rng.range(-3, 3));
    const R = 14;
    const wheelYaw = 0.42 + rng.range(-0.08, 0.1);
    const carC = new THREE.Vector3(10.5 + rng.range(-1, 1), 0, -24 + rng.range(-2, 2));
    const towerC = new THREE.Vector3(24 + rng.range(-2, 2), 0, -58);

    const warm = col(P.bulb);
    const lightPos = Array.from({ length: LIGHTS }, () => new THREE.Vector4(0, -100, 0, 1));
    const lightCol = Array.from({ length: LIGHTS }, () => new THREE.Color(0, 0, 0));
    const setLight = (i, p, r, c, k) => {
      lightPos[i].set(p[0], p[1], p[2], r);
      lightCol[i].setRGB(c[0] * k * P.pool, c[1] * k * P.pool, c[2] * k * P.pool);
    };
    const shared = {
      uLP: { value: lightPos },
      uLC: { value: lightCol },
      uSkyLight: { value: new THREE.Color(...col(P.ambient[0], P.ambient[1])) },
      uBounce: { value: new THREE.Color(...col(P.bounce[0], 0.02)) },
      uScale: { value: 700 },
      uHalo: { value: P.halo },
      uCarousel: { value: new THREE.Vector4(carC.x, carC.z, 8.5, 0) },
      uWheelBase: { value: new THREE.Vector4(hub.x, hub.z, 8, 0) },
    };
    addUpdater((t, cam, height) => (shared.uScale.value = height / (2 * Math.tan((cam.fov * Math.PI) / 360))));
    const mat = fairMaterial(atmo, shared);
    const bulbMat = bulbMaterial(atmo, shared);
    const statics = builder();
    const bulbs = [];
    const festoonCols = P.festoon.map((h) => col(h, 6));

    // -------------------------------------------------------------- the big wheel
    const wheelFrame = new THREE.Group();
    wheelFrame.position.copy(hub);
    wheelFrame.rotation.y = wheelYaw;
    scene.add(wheelFrame);
    const wheel = new THREE.Group();
    wheelFrame.add(wheel);
    const SPOKES = 16;
    {
      const b = builder();
      const white = col('#e8e4dc');
      const red = col('#c42a2a');
      const ring = (r, z, rad, c) => b.rod(Array.from({ length: 97 }, (_, i) => [Math.cos((i / 96) * Math.PI * 2) * r, Math.sin((i / 96) * Math.PI * 2) * r, z]), rad, c, 1, 0, 5);
      for (const z of [-1.3, 1.3]) {
        ring(R, z, 0.2, white);
        ring(R * 0.82, z, 0.11, white);
        for (let i = 0; i < SPOKES; i++) {
          const a = (i / SPOKES) * Math.PI * 2;
          const a2 = ((i + 0.5) / SPOKES) * Math.PI * 2;
          const a3 = ((i + 1) / SPOKES) * Math.PI * 2;
          b.rod([[Math.cos(a) * 1.4, Math.sin(a) * 1.4, z * 0.6], [Math.cos(a) * R, Math.sin(a) * R, z]], 0.09, white, 1, 0, 4);
          // lattice between the two rings
          b.rod([[Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82, z], [Math.cos(a2) * R, Math.sin(a2) * R, z], [Math.cos(a3) * R * 0.82, Math.sin(a3) * R * 0.82, z]], 0.06, red, 1, 0, 4);
        }
      }
      for (let i = 0; i < SPOKES; i++) {
        const a = (i / SPOKES) * Math.PI * 2;
        b.rod([[Math.cos(a) * R, Math.sin(a) * R, -1.35], [Math.cos(a) * R, Math.sin(a) * R, 1.35]], 0.09, white, 1, 0, 4);
      }
      b.at(0, 0, 0, 0, Math.PI / 2, 0);
      b.lathe(0, 0, 0, [[0, -1.4], [1.0, -1.4], [1.5, -0.9], [1.5, 0.9], [1.0, 1.4], [0, 1.4]], 16, red, 1);
      b.lathe(0, 0, 0, [[0.35, -2.4], [0.35, 2.4]], 10, col('#8a8a90'), 1);
      const m = new THREE.Mesh(b.geometry(), mat);
      m.frustumCulled = false;
      wheel.add(m);

      // bulbs: spokes on both faces, both rims, and a ring round the hub
      const spokeCol = col(P.bulb, 7);
      const rimCol = col(P.wheel2, 6);
      const items = [];
      for (const z of [-1.36, 1.36]) {
        for (let i = 0; i < SPOKES; i++) {
          const a = (i / SPOKES) * Math.PI * 2;
          for (let j = 1; j <= 11; j++) {
            const r = lerp(2.0, R - 0.4, j / 11);
            items.push({ p: [Math.cos(a) * r, Math.sin(a) * r, z * lerp(0.6, 1, j / 11)], c: spokeCol, s: 0.32, pat: 1, a: j / 11, b: i / SPOKES });
          }
        }
        for (let i = 0; i < 128; i++) {
          const a = (i / 128) * Math.PI * 2;
          items.push({ p: [Math.cos(a) * (R + 0.25), Math.sin(a) * (R + 0.25), z], c: i % 2 ? rimCol : spokeCol, s: 0.34, pat: 2, a: i / 128, b: 0 });
        }
      }
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        items.push({ p: [Math.cos(a) * 1.65, Math.sin(a) * 1.65, 1.45], c: col(P.bulb2, 7), s: 0.3, pat: 3, a: i, b: 0 });
      }
      wheel.add(bulbPoints(items, bulbMat));
    }
    // the A-frame legs, a boarding platform and a little ticket booth at the foot
    {
      const steel = col('#d0ccc4');
      const b = statics;
      b.at(hub.x, 0, hub.z, wheelYaw);
      for (const z of [-2.3, 2.3]) {
        for (const s of [-1, 1]) b.rod([[0, hub.y, z], [s * 7.2, 0, z * 1.9]], 0.32, steel, 1, 0, 6);
        b.rod([[-3.6, hub.y / 2, z * 1.45], [3.6, hub.y / 2, z * 1.45]], 0.16, steel, 1, 0, 5);
        b.rod([[-5.4, hub.y / 4, z * 1.7], [5.4, hub.y / 4, z * 1.7]], 0.14, steel, 1, 0, 5);
      }
      b.box(0, 0.25, 0, 18, 0.5, 11, col('#3a3634'), 0);
      b.box(0, 0.7, 2.8, 5.6, 1.4, 3.0, col('#5a3424'), 0);
      for (let i = 0; i < 3; i++) b.box(0, 0.22 + i * 0.4, 4.6 - i * 0.25, 3.2, 0.44, 0.5, col('#6a4030'), 0);
      b.box(5.4, 1.3, 4.5, 2.2, 2.6, 2.0, col('#7a1e26'), 0);
      b.box(5.4, 1.5, 5.52, 1.5, 0.9, 0.05, col('#ffc888'), 0, 1.6);
      b.lathe(5.4, 2.6, 4.5, [[1.55, 0], [1.0, 0.7], [0, 1.0]], 8, col('#e8d8b0'), 2);
      b.home();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        bulbs.push({ p: around(5.4 + Math.cos(a) * 1.5, 2.62, 4.5 + Math.sin(a) * 1.5, wheelYaw, hub.x, hub.z), c: col(P.bulb, 6), s: 0.26, pat: 3, a: i, b: 0 });
      }
    }
    // gondolas
    const GONDOLAS = 16;
    const gondolas = new THREE.InstancedMesh(gondolaGeometry(), mat, GONDOLAS);
    const gondolaTints = ['#d83a3a', '#f0c040', '#3a8ad8', '#3ab86a', '#e86ab0', '#f08a3a'];
    for (let i = 0; i < GONDOLAS; i++) gondolas.setColorAt(i, new THREE.Color(...col(gondolaTints[i % gondolaTints.length])));
    gondolas.frustumCulled = false;
    wheelFrame.add(gondolas);
    const wheelSpeed = (Math.PI * 2) / rng.range(80, 110);
    const wheel0 = rng.range(0, Math.PI * 2);
    {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const z = new THREE.Vector3(0, 0, 1);
      const one = new THREE.Vector3(1, 1, 1);
      const p = new THREE.Vector3();
      addUpdater((t) => {
        const th = wheel0 + t * wheelSpeed;
        wheel.rotation.z = th;
        for (let i = 0; i < GONDOLAS; i++) {
          const a = th + (i / GONDOLAS) * Math.PI * 2;
          p.set(Math.cos(a) * R, Math.sin(a) * R, 0);
          q.setFromAxisAngle(z, 0.035 * Math.sin(t * 0.9 + i * 1.7) + 0.02 * Math.cos(a));
          m.compose(p, q, one);
          gondolas.setMatrixAt(i, m);
        }
        gondolas.instanceMatrix.needsUpdate = true;
      });
    }

    // -------------------------------------------------------------- the carousel
    const carousel = new THREE.Group();
    carousel.position.copy(carC);
    scene.add(carousel);
    const turning = new THREE.Group();
    carousel.add(turning);
    const CR = 6.8;
    const stripeA = col(rng.pick(['#c41e2e', '#1e4ab4', '#1e7a4a']));
    const stripeB = col('#f2e8d2');
    const gold = col('#d8a840');
    statics.lathe(carC.x, 0, carC.z, [[0, 0.02], [CR + 0.6, 0.02], [CR + 0.6, 0.25], [0, 0.25]], 40, col('#3a3030'), 0);
    {
      const b = builder();
      const maroon = col('#6a1420');
      b.lathe(0, 0, 0, [[0, 0.25], [CR, 0.25], [CR, 0.7], [CR - 0.1, 0.72], [0, 0.72]], 48, maroon, 0);
      b.lathe(0, 0, 0, [[CR + 0.02, 0.42], [CR + 0.02, 0.56]], 48, gold, 1);
      // centre column: mirrored panels and gilt
      b.lathe(0, 0, 0, [[1.55, 0.72], [1.55, 1.0], [1.35, 1.1], [1.35, 3.9], [1.6, 4.1], [1.6, 4.5]], 16, col('#b88838'), 1);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        b.at(Math.cos(a) * 1.37, 2.45, -Math.sin(a) * 1.37, a + Math.PI / 2);
        b.box(0, 0, 0, 0.8, 2.3, 0.04, col('#8aa8c8'), 1, 0.25);
      }
      b.home();
      // canopy: stripes, then a scalloped valance, and an underside
      const STR = 24;
      for (let i = 0; i < STR; i++) {
        const c = i % 2 ? stripeA : stripeB;
        b.lathe(0, 0, 0, [[CR + 0.55, 4.55], [CR * 0.6, 5.6], [1.2, 6.45], [0.5, 6.6]], 2, c, 2, 0, (Math.PI * 2) / STR, (i / STR) * Math.PI * 2);
      }
      b.lathe(0, 0, 0, [[0, 4.5], [CR + 0.55, 4.5]], 48, col('#2a1a20'), 0);
      for (let i = 0; i < 48; i++) {
        const a0 = (i / 48) * Math.PI * 2;
        const a1 = ((i + 1) / 48) * Math.PI * 2;
        const am = (a0 + a1) / 2;
        const r = CR + 0.58;
        const P0 = [Math.cos(a0) * r, 4.55, -Math.sin(a0) * r];
        const P1 = [Math.cos(a1) * r, 4.55, -Math.sin(a1) * r];
        const c = i % 2 ? stripeA : gold;
        b.quad([P0[0], 3.95, P0[2]], [P1[0], 3.95, P1[2]], P1, P0, c, i % 2 ? 2 : 1);
        b.quad([P0[0], 3.95, P0[2]], [Math.cos(am) * r, 3.62, -Math.sin(am) * r], [P1[0], 3.95, P1[2]], [P1[0], 3.95, P1[2]], c, i % 2 ? 2 : 1);
      }
      b.lathe(0, 0, 0, [[0.62, 6.5], [0.7, 6.75], [0.45, 7.0], [0.1, 7.35], [0.04, 7.9], [0, 8.0]], 12, gold, 1);
      const poles = [];
      for (const [r, n] of [[5.2, 12], [3.4, 10]]) {
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + (r < 4 ? 0.3 : 0);
          poles.push([Math.cos(a) * r, -Math.sin(a) * r, a]);
          b.rod([[Math.cos(a) * r, 0.72, -Math.sin(a) * r], [Math.cos(a) * r, 4.5, -Math.sin(a) * r]], 0.045, gold, 1, 0, 6);
        }
      }
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        b.rod([[Math.cos(a) * 1.6, 4.45, -Math.sin(a) * 1.6], [Math.cos(a) * (CR + 0.4), 4.45, -Math.sin(a) * (CR + 0.4)]], 0.06, gold, 1, 0, 4);
      }
      const m = new THREE.Mesh(b.geometry(), mat);
      m.frustumCulled = false;
      turning.add(m);

      // horses
      const horses = new THREE.InstancedMesh(horseGeometry(), mat, poles.length);
      const coats = ['#f4ece0', '#f4ece0', '#e8d8b8', '#8a8a90', '#2a2422', '#f4ece0', '#c89060'];
      poles.forEach((_, i) => horses.setColorAt(i, new THREE.Color(...col(small.pick(coats)))));
      horses.frustumCulled = false;
      turning.add(horses);
      const hm = new THREE.Matrix4();
      const hq = new THREE.Quaternion();
      const hp = new THREE.Vector3();
      const one = new THREE.Vector3(1, 1, 1);
      const carSpeed = rng.range(0.22, 0.3);
      addUpdater((t) => {
        turning.rotation.y = t * carSpeed;
        poles.forEach(([x, z, a], i) => {
          hp.set(x, 1.85 + 0.32 * Math.sin(t * 2.2 + i * 2.4), z);
          // the platform turns anticlockwise seen from above: noses point along the way it goes
          hq.setFromAxisAngle(Y, a + Math.PI);
          hm.compose(hp, hq, one);
          horses.setMatrixAt(i, hm);
        });
        horses.instanceMatrix.needsUpdate = true;
      });

      // bulbs: along the rafters of the canopy, round the valance, the skirt and the crown
      const items = [];
      const cb = col(P.bulb, 6.5);
      const cb2 = col(P.bulb2, 6.5);
      for (let i = 0; i < STR; i++) {
        const a = (i / STR) * Math.PI * 2;
        for (let j = 0; j < 7; j++) {
          const f = j / 6;
          const r = lerp(CR + 0.6, 1.3, f);
          items.push({ p: [Math.cos(a) * r, lerp(4.6, 6.42, f) + 0.06, -Math.sin(a) * r], c: cb, s: 0.24, pat: 3, a: j + i, b: 0 });
        }
      }
      for (let i = 0; i < 48; i++) {
        const a = ((i + 0.5) / 48) * Math.PI * 2;
        items.push({ p: [Math.cos(a) * (CR + 0.68), 4.2, -Math.sin(a) * (CR + 0.68)], c: i % 2 ? cb2 : cb, s: 0.24, pat: 3, a: i, b: 0 });
        items.push({ p: [Math.cos(a) * (CR + 0.06), 0.62, -Math.sin(a) * (CR + 0.06)], c: cb, s: 0.18, pat: 0, b: small.next() });
      }
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        items.push({ p: [Math.cos(a) * 1.65, 4.3, -Math.sin(a) * 1.65], c: cb, s: 0.2, pat: 0, b: small.next() });
        items.push({ p: [Math.cos(a) * 0.72, 6.78, -Math.sin(a) * 0.72], c: cb2, s: 0.2, pat: 3, a: i, b: 0 });
      }
      turning.add(bulbPoints(items, bulbMat));
    }

    // -------------------------------------------------------------- stalls along the lane
    const stallLights = [];
    {
      const b = statics;
      const awnings = [['#c41e2e', '#f2e8d2'], ['#1e4ab4', '#f2e8d2'], ['#1e7a4a', '#f2e0b0'], ['#d86a1a', '#f6e6c8'], ['#8a2a8a', '#f2e8d2']];
      const first = Math.floor(small.next() * 5);
      const spots = [[-7.2, -4, 0.5], [-7.6, -11.5, 0.55], [-8.0, -19, 0.55], [7.4, -2, -0.6], [5.4, -40, -0.45], [6.4, -47, -0.4]];
      for (let i = 0; i < spots.length; i++) {
        const [x, z, turn] = spots[i];
        const side = Math.sign(x);
        const ry = side < 0 ? Math.PI / 2 - turn : -Math.PI / 2 - turn; // faces the lane, turned towards the camera
        const w = 4.2;
        const d = 2.6;
        const [ca, cbb] = awnings[(first + i) % awnings.length].map((h) => col(h));
        b.at(x, 0, z, ry);
        const wood = col('#4a2e22');
        b.box(0, 1.35, -d, w, 2.7, 0.12, wood, 0);
        b.box(0, 1.5, -d + 0.08, w - 0.3, 1.8, 0.04, col('#ffc890'), 0, 0.55);
        for (const s of [-1, 1]) {
          b.box((s * w) / 2, 1.35, -d / 2, 0.12, 2.7, d, col('#3a2418'), 0);
          for (let j = 0; j < 7; j++) b.box((s * (w + 0.13)) / 2, 1.55, -d + 0.25 + (j + 0.5) * ((d - 0.3) / 7), 0.02, 2.1, (d - 0.3) / 7, j % 2 ? tone(cbb, 0.85) : ca, 2);
        }
        b.box(0, 0.5, 0, w, 1.0, 0.5, col('#7a2a22'), 0);
        b.box(0, 1.03, 0, w + 0.1, 0.06, 0.62, col('#c8a060'), 0);
        b.box(0, 2.75, -d / 2, w + 0.2, 0.1, d + 0.2, cbb, 2);
        const n = 10;
        for (let j = 0; j < n; j++) {
          const x0 = -w / 2 - 0.1 + ((w + 0.2) * j) / n;
          const x1 = -w / 2 - 0.1 + ((w + 0.2) * (j + 1)) / n;
          const c = j % 2 ? ca : cbb;
          b.quad([x0, 2.35, 1.25], [x1, 2.35, 1.25], [x1, 2.8, 0.05], [x0, 2.8, 0.05], c, 2);
          b.quad([x0, 2.35, 1.25], [(x0 + x1) / 2, 2.05, 1.27], [x1, 2.35, 1.25], [x1, 2.35, 1.25], c, 2);
        }
        for (const s of [-1, 1]) b.rod([[(s * w) / 2, 0, 1.2], [(s * w) / 2, 2.35, 1.2]], 0.05, col('#c8c0b0'), 1, 0, 4);
        for (const y of [1.45, 2.05]) {
          b.box(0, y - 0.05, -d + 0.35, w - 0.4, 0.05, 0.4, wood, 0);
          for (let p = 0; p < 7; p++) {
            const s = small.range(0.18, 0.32);
            const hue = small.pick(['#ff4a6a', '#ffd04a', '#4ac8ff', '#8aff6a', '#c86aff', '#ff8a3a', '#f4f4f4']);
            b.box(-w / 2 + 0.45 + p * ((w - 0.9) / 6), y + s / 2, -d + 0.35, s, s, s * 0.8, col(hue), 0, 0.12);
          }
        }
        stallLights.push(around(0, 1.8, 0.6, ry, x, z));
        for (let j = 0; j <= 9; j++) bulbs.push({ p: around(-w / 2 + (w * j) / 9, 2.33, 1.3, ry, x, z), c: col(P.bulb, 6), s: 0.2, pat: 3, a: j, b: 0 });
        for (const lx of [-w / 4, w / 4]) bulbs.push({ p: around(lx, 2.45, -0.6, ry, x, z), c: col('#fff0d0', 9), s: 0.3, pat: 0, b: small.next() });
      }
      b.home();
    }

    // -------------------------------------------------------------- helter-skelter
    {
      const b = statics;
      const H = 13.5;
      const [c1, c2] = [col('#e8d8b8'), col(rng.pick(['#c42a2a', '#2a5ac4']))];
      for (let i = 0; i < 8; i++) {
        b.lathe(towerC.x, 0, towerC.z, [[2.3, 0], [2.3, 0.6], [1.8, H]], 1, i % 2 ? c1 : c2, 2, 0, Math.PI / 4, (i / 8) * Math.PI * 2);
        b.lathe(towerC.x, 0, towerC.z, [[2.5, H], [1.2, H + 2.2], [0.1, H + 3.6]], 1, i % 2 ? c2 : c1, 2, 0, Math.PI / 4, (i / 8) * Math.PI * 2);
      }
      b.lathe(towerC.x, 0, towerC.z, [[0, H], [2.5, H]], 8, col('#2a1a1a'), 0);
      b.rod([[towerC.x, H + 3.5, towerC.z], [towerC.x, H + 5.0, towerC.z]], 0.04, col('#c8c0b0'), 1);
      b.at(towerC.x, H + 4.7, towerC.z, 0.3);
      b.quad([0, 0, 0], [1.0, -0.2, 0], [1.0, 0.05, 0], [0, 0.3, 0], c2, 2);
      b.home();
      // the slide: three turns from the top to the ground
      const turns = 3.2;
      const steps = 150;
      const slideCol = [col('#f0c040'), col('#d83a3a')];
      let prev = null;
      for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        const a = f * turns * Math.PI * 2 + 0.6;
        const y = lerp(H - 1.2, 0.6, f);
        const rIn = lerp(1.85, 2.3, f) + 0.05;
        const rOut = rIn + 1.25;
        const pin = [towerC.x + Math.cos(a) * rIn, y, towerC.z - Math.sin(a) * rIn];
        const pout = [towerC.x + Math.cos(a) * rOut, y, towerC.z - Math.sin(a) * rOut];
        const lip = [towerC.x + Math.cos(a) * (rOut + 0.05), y + 0.32, towerC.z - Math.sin(a) * (rOut + 0.05)];
        if (prev) {
          const c = slideCol[Math.floor(i / 6) % 2];
          b.quad(prev[0], pin, pout, prev[1], c, 0);
          b.quad(prev[1], pout, lip, prev[2], c, 0);
          b.quad(pout, prev[1], [prev[1][0], prev[1][1] - 0.18, prev[1][2]], [pout[0], pout[1] - 0.18, pout[2]], tone(c, 0.6), 0);
        }
        prev = [pin, pout, lip];
        if (i % 3 === 0) bulbs.push({ p: [lip[0], lip[1] + 0.05, lip[2]], c: col(i % 6 ? P.bulb : P.bulb2, 6), s: 0.22, pat: 4, a: i, b: 0 });
      }
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        for (let j = 0; j < 6; j++) {
          const f = j / 5;
          bulbs.push({ p: [towerC.x + Math.cos(a) * lerp(2.55, 1.25, f), H + 0.05 + 2.2 * f, towerC.z - Math.sin(a) * lerp(2.55, 1.25, f)], c: col(P.bulb, 6), s: 0.22, pat: 3, a: i + j, b: 0 });
        }
      }
    }

    // -------------------------------------------------------------- festoons over the lane
    {
      const b = statics;
      const posts = [];
      const postCol = col('#2a2420');
      for (let i = 0; i < 6; i++) {
        const z = -6 - i * 8;
        const x = (i % 2 ? 1 : -1) * (i < 3 ? 5.0 : 5.2) + (i < 3 ? 0 : -0.8);
        posts.push([x, 6.2 + small.range(-0.3, 0.3), z]);
      }
      for (const [x, h, z] of posts) {
        // a striped pole with a lamp on top
        for (let k = 0; k < 6; k++) b.rod([[x, (h * k) / 6, z], [x, (h * (k + 1)) / 6, z]], 0.075 - k * 0.006, k % 2 ? col('#c8c0b0') : col('#8a2a22'), 0, 0, 5);
        bulbs.push({ p: [x, h + 0.35, z], c: col(P.bulb, 8), s: 0.3, pat: 0, b: small.next() });
      }
      const strings = [];
      for (let i = 0; i < posts.length - 1; i++) strings.push([posts[i], posts[i + 1], 1.3]);
      for (let i = 0; i < posts.length - 2; i += 2) strings.push([posts[i], posts[i + 2], 0.9]);
      strings.push([posts[3], [hub.x + 4, 8.5, hub.z + 6], 2.2]);
      strings.push([posts[2], [carC.x - 2, 4.6, carC.z + 3], 1.4]);
      strings.push([posts[4], [towerC.x - 3, 9, towerC.z + 2], 2.6]);
      strings.push([posts[5], [hub.x + 6, 6, hub.z + 3], 1.8]);
      strings.forEach(([a, c, sag], n) => {
        const len = Math.hypot(c[0] - a[0], c[2] - a[2]);
        const pts = [];
        const steps = Math.max(8, Math.round(len / 0.75));
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          pts.push([lerp(a[0], c[0], f), lerp(a[1], c[1], f) - sag * 4 * f * (1 - f), lerp(a[2], c[2], f)]);
        }
        b.rod(pts, 0.012, postCol, 0, 0, 3);
        pts.forEach((p, i) => {
          if (i === 0 || i === pts.length - 1) return;
          bulbs.push({ p: [p[0], p[1] - 0.12, p[2]], c: festoonCols[(i + n) % festoonCols.length], s: 0.22, pat: 0, b: small.next() });
        });
      });
    }

    // -------------------------------------------------------------- people, and a balloon seller
    {
      const spots = [];
      for (let i = 0; i < 26; i++) {
        const z = small.range(-50, -6);
        const x = small.range(-3.2, 2.6) + (z < -40 ? -1 : 0);
        spots.push({ x, z, walk: small.next() < 0.5 ? small.range(0.8, 1.3) : 0, h: small.range(0.92, 1.06), seed: small.next(), at: small.next() });
      }
      for (let i = 0; i < 5; i++) spots.push({ x: hub.x + 4 + i * 0.7, z: hub.z + 9 + i * 0.5, walk: 0, h: small.range(0.92, 1.05), seed: small.next() });
      for (let i = 0; i < 4; i++) spots.push({ x: carC.x - 7.6 - i * 0.4, z: carC.z + 2.5 + i * 0.8, walk: 0, h: small.range(0.9, 1.04), seed: small.next() });
      // which kind of person each one is: mostly singles, some couples, children with balloons
      const kinds = peopleGeometries();
      const weights = [0.24, 0.24, 0.16, 0.16, 0.1, 0.1];
      const meshes = kinds.map((g) => ({ g, list: [] }));
      spots.forEach((s) => {
        let u = small.next();
        let k = 0;
        while (k < weights.length - 1 && u > weights[k]) u -= weights[k++];
        s.mesh = meshes[k];
        s.idx = meshes[k].list.length;
        meshes[k].list.push(s);
      });
      const coats = ['#3a3a4a', '#4a2a2a', '#2a3a4a', '#5a4a3a', '#6a5a4a', '#2a2a2a', '#7a3a3a', '#3a4a3a', '#5a3a5a', '#2a4a4a'];
      for (const m of meshes) {
        m.mesh = new THREE.InstancedMesh(m.g, mat, Math.max(1, m.list.length));
        m.mesh.count = m.list.length;
        for (let i = 0; i < m.list.length; i++) m.mesh.setColorAt(i, new THREE.Color(...col(small.pick(coats))));
        m.mesh.frustumCulled = false;
        if (m.list.length) scene.add(m.mesh);
      }
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const p = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const near = -7; // where strollers turn back, well short of the camera
      const place = (t) => {
        spots.forEach((s) => {
          let x = s.x;
          let z = s.z;
          let face = s.seed * 6.28;
          if (s.walk) {
            // strolling round the lane: up one side, round the far end, back down the other
            const run = 48 + near;
            const L = 2 * run + Math.PI * 2.2;
            const u = (((s.at * L + s.walk * t) % L) + L) % L;
            const lane = (s.seed - 0.5) * 1.2;
            if (u < run) [x, z, face] = [-2.2 + lane, near - u, Math.PI];
            else if (u < run + Math.PI * 2.2) {
              const a = (u - run) / 2.2;
              [x, z, face] = [-Math.cos(a) * (2.2 - lane), -48 - Math.sin(a) * 2.2, Math.PI - a];
            } else [x, z, face] = [2.2 - lane, -48 + (u - run - Math.PI * 2.2), 0];
          }
          // the step follows the ground covered, like the legs in the shader; walkers ride a hair high
          const bob = s.walk ? 0.002 + Math.abs(Math.cos((x + z) * 2.4)) * 0.03 : 0;
          p.set(x, bob, z);
          q.setFromAxisAngle(Y, face);
          sc.set(s.h, s.h, s.h);
          m.compose(p, q, sc);
          s.mesh.mesh.setMatrixAt(s.idx, m);
        });
        for (const k of meshes) k.mesh.instanceMatrix.needsUpdate = true;
      };
      place(0);
      addUpdater(place);

      // the balloon seller stands by the lane with a bunch of balloons on strings
      const bx = 2.6;
      const bz = -19;
      const bal = statics;
      figure(bal, bal, { x: bx, z: bz, coat: 'long', hat: 'brim', cloth: col('#4a3a30'), hair: '#5a5a5a', skin: '#b08068', right: [0.28, 1.25, 0.06], scarf: '#a83a2a' });
      const hues = ['#ff3a5a', '#ffd23a', '#3ab0ff', '#7aff5a', '#ff7ae0', '#ff8a2a', '#b07aff'];
      for (let i = 0; i < 11; i++) {
        const a = small.range(0, Math.PI * 2);
        const r = small.range(0.1, 0.65);
        const top = [bx + 0.28 + Math.cos(a) * r, small.range(2.7, 3.5), bz + Math.sin(a) * r];
        bal.rod([[bx + 0.28, 1.25, bz], top], 0.006, col('#d8d8d8'), 0, 0, 3);
        bal.lathe(top[0], top[1], top[2], [[0, -0.02], [0.13, 0.06], [0.2, 0.22], [0.19, 0.38], [0.1, 0.48], [0, 0.5]], 8, col(hues[i % hues.length]), 2, 0.15);
      }
    }

    // -------------------------------------------------------------- caravans behind, a gate, trees
    {
      const b = statics;
      for (let i = 0; i < 4; i++) {
        const x = -40 + i * 22 + small.range(-4, 4);
        const z = -92 + small.range(-4, 4);
        b.at(x, 0, z, small.range(-0.3, 0.3));
        const body = col(small.pick(['#d8d0c0', '#c8a878', '#8aa0a8']));
        b.box(0, 1.7, 0, 6.5, 2.4, 2.3, body, 0);
        b.box(0, 0.4, 0, 5.8, 0.2, 2.0, col('#1a1a1a'), 0);
        for (const wx of [-1.6, 0.4, 2.0]) b.box(wx, 2.0, 1.16, 0.9, 0.6, 0.04, col('#ffc070'), 0, small.next() < 0.6 ? 1.2 : 0.05);
        b.box(-2.9, 1.4, 1.16, 0.7, 1.7, 0.04, col('#5a3a2a'), 0);
      }
      b.at(hub.x - 13, 0, hub.z + 6, 0.8);
      b.box(0, 1.5, 0, 6, 2.6, 2.4, col('#2a4a3a'), 0);
      b.box(3.8, 1.2, 0, 1.8, 2.0, 2.3, col('#2a4a3a'), 0);
      b.home();
      const fence = col('#4a3a2a');
      for (const s of [-1, 1]) b.rod([[s * 6.5, 0, 6], [s * 6.5, 1.35, 6]], 0.11, fence, 0, 0, 5);
      for (const y of [0.55, 1.1]) for (const s of [-1, 1]) b.rod([[s * 6.5, y, 6], [s * 26, y + 0.05, 4.6]], 0.05, fence, 0, 0, 4);
      for (const s of [-1, 1]) for (const x of [11, 16, 21, 26]) b.rod([[s * x, 0, 6 - (x - 6.5) * 0.072], [s * x, 1.25, 6 - (x - 6.5) * 0.072]], 0.07, fence, 0, 0, 4);
    }
    {
      // trees with trunks, limbs and ragged leafy crowns, dark against the sky
      const tc = col(P.trees);
      const look = { rng: small, light: { sunDir: sunDir.clone().setY(Math.max(sunDir.y, 0.3)).normalize(), sun: [0.5, 0.45, 0.4], sky: [1, 1, 1], ground: [0.35, 0.35, 0.35] }, bark: tone(tc, 0.9), dark: tone(tc, 0.55), leaf: tone(tc, 1.7) };
      const kinds = [
        leafyTree({ ...look, cards: 420, cardSize: 0.12, puffs: 8, puffSize: [0.08, 0.13], limbs: 6, reach: 0.82, sides: 4, crown: { y: 0.66, r: 0.46, h: 0.26 }, droop: 0.3 }),
        leafyTree({ ...look, cards: 360, cardSize: 0.12, puffs: 7, puffSize: [0.07, 0.12], limbs: 5, reach: 0.7, sides: 4, fork: 0.42, crown: { y: 0.74, r: 0.32, h: 0.3 } }),
      ];
      const spots = [[], []];
      // a hedgerow of copses round the field, thicker in clumps, with a few tall ones standing out
      for (let c = 0; c < 26; c++) {
        const a = lerp(-1.5, 1.5, c / 25) + small.range(-0.04, 0.04);
        const r = small.range(115, 165);
        const n = 2 + Math.floor(small.next() * 5);
        for (let i = 0; i < n; i++) {
          const aa = a + small.range(-0.035, 0.035);
          const rr = r + small.range(-8, 12);
          const h = small.range(9, 17) * (small.next() < 0.12 ? 1.35 : 1);
          spots[i % 2].push({ x: Math.sin(aa) * rr, z: -Math.cos(aa) * rr - 10, y: -0.5, k: h * 1.15, w: small.range(0.8, 1.1), yaw: small.range(0, 6.3), tint: small.range(0.8, 1.3) });
        }
      }
      for (let i = 0; i < 30; i++) {
        const a = small.range(-1.2, 1.2);
        const r = small.range(230, 320);
        spots[i % 2].push({ x: Math.sin(a) * r, z: -Math.cos(a) * r, y: -0.5, k: small.range(18, 30) * 1.15, w: small.range(0.8, 1.1), yaw: small.range(0, 6.3), tint: small.range(0.8, 1.3) });
      }
      const leafMat = foliageMaterial(atmo, { shape: 'leaf', cells: 3 });
      kinds.forEach((g, i) => {
        const trees = plant(g, leafMat, spots[i], () => 0, { sink: 0 });
        trees.frustumCulled = false;
        scene.add(trees);
        unseen.push(trees);
      });
    }

    const staticMesh = new THREE.Mesh(statics.geometry(), mat);
    staticMesh.frustumCulled = false;
    scene.add(staticMesh);

    // haze over the brightest places: light scattered in the damp air
    const hazeCol = (k) => tone(warm, k * P.haze);
    bulbs.push({ p: [hub.x, hub.y, hub.z], c: hazeCol(0.16), s: 26, pat: 9 });
    bulbs.push({ p: [carC.x, 4.5, carC.z], c: hazeCol(0.2), s: 14, pat: 9 });
    bulbs.push({ p: [0, 4, -24], c: hazeCol(0.06), s: 16, pat: 9 });
    bulbs.push({ p: [towerC.x, 8, towerC.z], c: hazeCol(0.1), s: 12, pat: 9 });
    scene.add(bulbPoints(bulbs, bulbMat));

    // -------------------------------------------------------------- the pools of light
    setLight(0, [hub.x, hub.y, hub.z], 14, warm, 0.9);
    setLight(1, around(0, 3, 4, wheelYaw, hub.x, hub.z), 7, warm, 0.8);
    setLight(2, [carC.x, 3.2, carC.z], 7.5, warm, 1.5);
    stallLights.forEach((v, i) => setLight(3 + i, v, 3.8, col('#ffc888'), 2.2));
    setLight(9, [towerC.x, 7, towerC.z], 7, warm, 0.8);
    setLight(10, [0, 5, -8], 6.5, col(P.festoon[0]), 0.8);
    setLight(11, [0, 5, -24], 6.5, col(P.festoon[0]), 0.8);
    setLight(12, [-1, 5, -40], 6.5, col(P.festoon[0]), 0.7);
    setLight(13, [carC.x - 1.5, 0.8, carC.z], 7.8, warm, 0.5);

    // -------------------------------------------------------------- tufts of grass in the field near by, off the trodden lane
    {
      const blades = [];
      const green = col(P.grass[1], 1.3);
      const straw = col('#6a6a3a');
      for (let tries = 0; tries < 30000 && blades.length < 5200; tries++) {
        const z = 9 - Math.pow(small.next(), 1.6) * 34;
        const x = small.range(-22, 22);
        const laneD = Math.abs(x - lerp(0.5, -1.5, (12 - z) / 72)) - 3.2;
        if (laneD < 1.2 + small.next() * 2) continue;
        if (Math.hypot(x - carC.x, z - carC.z) < 9.5) continue;
        if (Math.abs(z - 6) < 0.4) continue;
        const an = small.range(0, 6.283);
        blades.push({ x, y: -0.02, z, seed: small.next(), lx: Math.cos(an) * 0.3, lz: Math.sin(an) * 0.3, h: small.range(0.18, 0.5), w: 0.014, c: green.map((v, k) => lerp(v, straw[k], small.next() * 0.5)) });
      }
      const amb = col(P.ambient[0], P.ambient[1] * 0.9);
      const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: col(P.grass[0], 0.5), sun: tone(warm, 0.35 * P.pool), sky: amb, segments: 2, gust: [1, 0.3, 0.08, 0.6], glow: 1.5, facing: 0.6 });
      scene.add(grass.object);
      addUpdater(grass.update);
      unseen.push(grass.object);
    }

    // -------------------------------------------------------------- the field
    if (P.wet) {
      const size = new THREE.Vector2();
      renderer.getDrawingBufferSize(size);
      const ground = new Reflector(new THREE.PlaneGeometry(1600, 1600), {
        shader: groundShader(atmo, shared, P, true),
        textureWidth: Math.floor(size.x * Math.max(0.4, 420 / Math.max(size.x, size.y, 1))),
        textureHeight: Math.floor(size.y * Math.max(0.4, 420 / Math.max(size.x, size.y, 1))),
        clipBias: 0.003,
      });
      const g = groundShader(atmo, shared, P, true);
      for (const key in g.uniforms) if (key !== 'tDiffuse' && key !== 'textureMatrix') ground.material.uniforms[key] = g.uniforms[key];
      ground.material.defines = { WET: 1 }; // Reflector copies the shader but not its defines
      // the far hedgerow and the grass would cost a lot in the puddles and hardly show there
      const mirror = ground.onBeforeRender;
      ground.onBeforeRender = function (...args) {
        for (const o of unseen) o.visible = false;
        mirror.apply(this, args);
        for (const o of unseen) o.visible = true;
      };
      ground.rotation.x = -Math.PI / 2;
      scene.add(ground);
    } else {
      const geo = new THREE.PlaneGeometry(1600, 1600);
      geo.rotateX(-Math.PI / 2);
      scene.add(new THREE.Mesh(geo, new THREE.ShaderMaterial(groundShader(atmo, shared, P, false))));
    }

    // -------------------------------------------------------------- camera
    const drift = rng.range(0, 100);
    return {
      post: {
        exposure: P.exposure,
        bloom: P.bloom,
        vignette: 0.4,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const s = t * 0.018 + drift;
        const x = Math.sin(s) * lerp(5, 1.5, narrow) + lerp(0, 1, narrow);
        const z = lerp(10, 13, narrow) + Math.sin(s * 0.7) * 2.5;
        pos.set(x, 1.7 + Math.sin(t * 0.4) * 0.03, z);
        target.set(x * 0.4 + lerp(-1, -7.5, narrow), lerp(7.5, 11, narrow), -50);
      },
    };
  },
};
