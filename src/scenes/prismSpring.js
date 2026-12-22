import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { addTreeRim, firGeometry, pineGeometry, scatterTrees } from '../trees.js';
import { builder } from '../builder.js';
import { createBirds } from '../birds.js';
import { clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A hot spring the size of a stadium, seen from a drone. The pool, the bands of heat-loving bacteria
// round it, the braided runoff and the sinter crust are painted once into two textures when the scene
// loads (colour and wetness; surface slope, shadow and depth). After that the ground costs a few
// texture reads, and all the moving things are laid over it: ripples, glitter, cloud shadows, steam.

const PALETTES = [
  {
    // high noon under fair-weather clouds
    zenith: '#1a56b8', horizon: '#c4def0', ground: '#6a7480', sun: '#fff4e0', sunI: 1.5, az: [18, 34], el: [37, 43],
    sky: ['#a8ccf4', 0.52], bounce: ['#8a7a62', 0.35], glow: [0.1, 12, 30, 0.6], horizonGlow: 0.05, skyCurve: 0.5,
    clouds: { cover: 0.46, lit: ['#ffffff', 1.0], shade: '#8ea4c4', scale: 0.8 }, cloudShade: 0.55, glitter: 1, shine: 1.0,
    fog: 0.00022, fogTint: ['#bcd4ea', 0.5],
    crust: '#d2c8b8', crust2: '#9c8c78', turf: '#6c6a3c', steam: 0.55, steamLit: 0.5, deep: '#0a52b8', wind: 1, snow: 0, wet: 0, exposure: 0.9,
    grade: { contrast: 1.1, saturation: 1.16, lift: '#00040e', gain: '#fffdf8' },
  },
  {
    // cold morning: the sun low behind the steam, everything breathing gold
    zenith: '#3a6cb0', horizon: '#f4d8b8', ground: '#6c6058', sun: '#ffce86', sunI: 2.5, az: [-26, 26], el: [15, 19],
    sky: ['#86b4ea', 0.6], bounce: ['#6a5a50', 0.3], glow: [0.5, 9, 40, 0.7], horizonGlow: 0.5, skyCurve: 0.42,
    clouds: { cover: 0.34, lit: ['#ffe6c4', 1.1], shade: '#9a94a8', scale: 0.7 }, cloudShade: 0, glitter: 0.9, shine: 1.0,
    fog: 0.0011, fogFall: 0.026, fogTint: ['#d2d8e8', 0.6], rim: 0.3, forest: '#1c3038',
    crust: '#e2e2dc', crust2: '#a6a69e', turf: '#a4b0a0', steam: 1.35, steamLit: 1.0, steamSky: 0.5, deep: '#0c4a9c', wind: 0.7, snow: 0, wet: 0, exposure: 0.94,
    grade: { contrast: 1.12, saturation: 1.18, lift: '#00060e', gain: '#fff8e6' },
  },
  {
    // after snowfall: a white basin with the colours burning in it
    zenith: '#2c68b4', horizon: '#d6e4f2', ground: '#8494a8', sun: '#fff0dc', sunI: 1.35, az: [20, 36], el: [26, 31],
    sky: ['#9cc0f0', 0.55], bounce: ['#8898b0', 0.4], glow: [0.14, 12, 30, 0.6], horizonGlow: 0.15, skyCurve: 0.45,
    clouds: { cover: 0.36, lit: ['#ffffff', 1.0], shade: '#a4b4cc', scale: 0.7 }, cloudShade: 0.3, glitter: 0.9, shine: 1.0,
    fog: 0.00026, fogTint: ['#d0dff0', 0.6],
    crust: '#c2b6a8', crust2: '#84786c', turf: '#8a8a72', steam: 1.0, steamLit: 0.7, deep: '#0a4cb4', wind: 0.8, snow: 1, wet: 0, exposure: 0.74,
    grade: { contrast: 1.12, saturation: 1.16, lift: '#000614', gain: '#fbfdff' },
  },
  {
    // silver overcast after rain: dark wet crust, the whole basin shining
    zenith: '#7c8ea2', horizon: '#dbe2e6', ground: '#5c6468', sun: '#f2f4f4', sunI: 0.75, az: [-18, 18], el: [32, 38],
    sky: ['#c4d2de', 0.95], bounce: ['#5c5a58', 0.35], glow: [0.55, 5, 0, 0.8], horizonGlow: 0.35, skyCurve: 0.9,
    clouds: { cover: 0.72, lit: ['#eef2f4', 1.0], shade: '#8896a4', scale: 0.55 }, cloudShade: 0.25, glitter: 0.0, shine: 1.9,
    fog: 0.00042, fogTint: ['#c4ced6', 0.7],
    crust: '#8c8278', crust2: '#4e4844', turf: '#4c5434', steam: 0.8, steamLit: 0.35, deep: '#0a4296', wind: 1.2, snow: 0, wet: 1, exposure: 0.92,
    grade: { contrast: 1.14, saturation: 1.2, lift: '#02060c', gain: '#fafcff' },
  },
];

// From the hottest water a mat can bear to the coolest, then bare crust.
const MATS = ['#4f9a3c', '#a8b82c', '#eec41e', '#f0900e', '#d84c06', '#7e3208', '#43301c'];

const RECT = [-190, -210, 380]; // the painted square: west edge, north edge, size in metres
const DECK = 0.75;

// ---------------------------------------------------------------------------------------------
// Painting the basin

const FIELD_GLSL = /* glsl */ `
  uniform float uR;
  uniform vec4 uRim;
  uniform vec4 uRimPh;
  uniform vec2 uVent;
  uniform vec2 uSeed;
  uniform vec4 uFlow; // two directions the overflow takes

  // roughly how many metres away the nearest channel of one family is
  float channel(vec2 u, float r, float k, float f, float o) {
    float n = dsNoise3(vec3(u * k, r * f) + o) - 0.5;
    vec2 along = vec2(-u.y, u.x) * 1.5 / r;
    float ga = dsNoise3(vec3((u + along) * k, r * f) + o) - 0.5 - n;
    float gr = dsNoise3(vec3(u * k, (r + 1.5) * f) + o) - 0.5 - n;
    return abs(n) * 1.5 / max(length(vec2(ga, gr)), 0.012);
  }

  // r: distance outside the water's edge, g: how far from the heat (metres along the colour bands),
  // b: height of the surface (or of the bed, under water), a: strength of the runoff
  vec4 springField(vec2 p, out float fibre, out float terrace) {
    if (dot(p, p) < 1e-4) p = vec2(0.01);
    float r = length(p);
    vec2 u = p / r;
    float a = atan(p.y, p.x);
    vec2 s = p + uSeed;
    float big = dsFbm(s * 0.03) - 0.48;
    float mid = dsFbm(s * 0.17 + 9.0) - 0.48;
    float rim = uR * (1.0 + dot(uRim, cos(vec4(2.0, 3.0, 4.0, 5.0) * a + uRimPh)));
    float bay = 1.0 - abs(dsNoise(s * 0.11 + 57.0) * 2.0 - 1.0);
    float d = r - rim + big * 10.0 + mid * 2.4 + bay * 2.0 + 0.7 * (1.0 - abs(dsNoise(s * 0.36 + 7.0) * 2.0 - 1.0)) - 1.6;

    // streamers: everything outside the water is combed outwards by the flow
    vec2 uw = u + 0.05 * vec2(dsNoise(s * 0.045) - 0.5, dsNoise(s * 0.045 + 31.0) - 0.5) + 0.012 * vec2(dsNoise(s * 0.2) - 0.5, dsNoise(s * 0.2 + 17.0) - 0.5);
    float f1 = dsNoise3(vec3(uw * 21.0, r * 0.03) + 3.0);
    float f2 = dsNoise3(vec3(uw * 58.0, r * 0.06) + 11.0);
    float f3 = dsNoise3(vec3(uw * 140.0, r * 0.13) + 23.0);
    fibre = f1 * 0.5 + f2 * 0.3 + f3 * 0.2;

    // braided channels: lines where a stretched noise crosses its middle value split and join like
    // water finding its way
    vec2 um = u + 0.11 * vec2(dsNoise(s * 0.02 + 5.0) - 0.5, dsNoise(s * 0.02 + 47.0) - 0.5) + 0.035 * vec2(dsNoise(s * 0.07) - 0.5, dsNoise(s * 0.07 + 13.0) - 0.5);
    float away = max(d, 0.0);
    float c1 = channel(um, r, 5.2, 0.010, 61.0);
    float c2 = channel(um, r, 13.0, 0.021, 83.0);
    float sector = max(smoothstep(0.25, 0.8, dot(u, uFlow.xy)), smoothstep(0.62, 0.95, dot(u, uFlow.zw)));
    float w1 = mix(3.6, 1.7, smoothstep(0.0, 90.0, away)) * (0.5 + dsNoise(s * 0.05 + 21.0)) + 5.0 * (1.0 - smoothstep(0.0, 16.0, away));
    float run = max(1.0 - smoothstep(0.25 * w1, 1.7 * w1, c1), 0.85 * (1.0 - smoothstep(0.1 * w1, 0.8 * w1, c2)) * smoothstep(0.35, 0.55, dsNoise(s * 0.024 + 3.0)));
    run *= sector * smoothstep(-2.0, 6.0, d) * (1.0 - smoothstep(95.0, 175.0, away + 30.0 * big));

    float heat = d + (fibre - 0.5) * mix(3.0, 30.0, smoothstep(0.0, 32.0, d)) + mid * 5.0 * smoothstep(2.0, 20.0, d);
    heat -= (dsNoise3(vec3(uw * 3.4, 2.0)) - 0.5) * 26.0 * smoothstep(6.0, 34.0, d); // some sides run hotter
    heat = min(heat, mix(60.0, 2.0 + away * 0.13 + (fibre - 0.5) * 14.0, smoothstep(0.04, 0.75, run)));

    // rimstone: shallow steps with scalloped lips, in patches
    float b1 = 1.0 - abs(dsNoise(s * 0.13 + 71.0) * 2.0 - 1.0);
    float b2 = 1.0 - abs(dsNoise(s * 0.34 + 29.0) * 2.0 - 1.0);
    float b3 = 1.0 - abs(dsNoise(s * 0.9 + 11.0) * 2.0 - 1.0);
    float st = d * 0.34 + b1 * 1.5 + b2 * 0.7 + b3 * 0.22;
    float fr = fract(st);
    float patchy = smoothstep(0.40, 0.66, dsNoise(s * 0.024 + 91.0)) * smoothstep(3.0, 14.0, d) * (1.0 - smoothstep(70.0, 110.0, d));
    terrace = patchy * smoothstep(0.80, 0.94, fr) * (1.0 - smoothstep(0.97, 1.0, fr));

    float h;
    if (d > 0.0) {
      h = 0.05 * (fibre - 0.5) + patchy * (0.05 * terrace - 0.07 * (floor(st) + smoothstep(0.0, 0.1, fr) - d * 0.34));
      h += 0.12 * mid * smoothstep(20.0, 45.0, heat) - 0.10 * run;
      h += 0.05 * smoothstep(0.0, 1.0, d) * (1.0 - smoothstep(1.0, 3.5, d)); // the lip that holds the pool in
    } else {
      float q = -d + (dsFbm(s * 0.06 + 3.0) - 0.48) * 11.0 + (dsNoise(s * 0.5) - 0.5) * 1.2;
      q *= smoothstep(0.0, 4.0, -d);
      float depth = 0.12 + 0.05 * max(q, 0.0);
      depth += 0.5 * smoothstep(4.0, 5.4, q) + 1.0 * smoothstep(10.0, 12.0, q) + 2.0 * smoothstep(18.0, 21.5, q) + 3.5 * smoothstep(28.0, 33.0, q);
      float v = length(p - uVent) + (dsNoise(s * 0.12) - 0.5) * 7.0;
      depth += 5.0 * (1.0 - smoothstep(12.0, 17.0, v)) + 15.0 * (1.0 - smoothstep(4.0, 11.0, v));
      h = -depth;
    }
    return vec4(d, heat, h, run);
  }`;

const QUAD_VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// Cloud, ripple and steam patterns that repeat without a seam: value in b and a, slope of b in rg.
const TILE_FS = /* glsl */ `
  varying vec2 vUv;
  float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float tn(vec2 p, float n) {
    vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    vec2 a = mod(i, n), b = mod(i + 1.0, n);
    return mix(mix(h12(a), h12(vec2(b.x, a.y)), u.x), mix(h12(vec2(a.x, b.y)), h12(b), u.x), u.y);
  }
  float tf(vec2 p, float n, float off) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * tn(p * n + off * n, n); n *= 2.0; a *= 0.52; off += 7.0; }
    return v;
  }
  void main() {
    float e = 1.0 / 512.0;
    float v = tf(vUv, 6.0, 0.0);
    vec2 g = vec2(tf(vUv + vec2(e, 0.0), 6.0, 0.0) - v, tf(vUv + vec2(0.0, e), 6.0, 0.0) - v) * 14.0;
    vec2 w = vUv + 0.05 * vec2(sin(vUv.y * 12.56637), cos(vUv.x * 12.56637));
    gl_FragColor = vec4(g * 0.5 + 0.5, v, tf(w, 5.0, 3.0));
  }`;

function target(renderer, size, opts = {}) {
  return new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    ...opts,
  });
}

function paintBasin(renderer, uniforms, casters, sun) {
  const size = window.innerWidth < 700 ? 1536 : 2048;
  const before = renderer.getRenderTarget();
  // Painted tile by tile: one huge slow draw can make a phone's graphics driver give up.
  const draw = (rt, fragmentShader, u, glslVersion = null) => {
    const quad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: u, vertexShader: QUAD_VS, fragmentShader, glslVersion, depthTest: false, depthWrite: false }));
    const n = 4;
    const w = rt.width / n;
    const mips = rt.texture.generateMipmaps;
    rt.scissorTest = true;
    for (let i = 0; i < n * n; i++) {
      rt.scissor.set((i % n) * w, Math.floor(i / n) * w, w, w);
      rt.texture.generateMipmaps = mips && i === n * n - 1;
      renderer.setRenderTarget(rt);
      quad.render(renderer);
    }
    rt.scissorTest = false;
    quad.material.dispose();
    quad.dispose();
    return rt;
  };
  const rect = { uRect: { value: new THREE.Vector3(...RECT) } };
  const tile = draw(target(renderer, 512, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping }), TILE_FS, {});

  // shadows of everything that stands still: the shapes themselves, flattened along the sunlight
  const shade = target(renderer, size, { samples: 4, generateMipmaps: false, minFilter: THREE.LinearFilter, format: THREE.RedFormat });
  const flat = new THREE.ShaderMaterial({
    uniforms: { ...rect, uSlide: { value: new THREE.Vector2(sun.x / sun.y, sun.z / sun.y) } },
    vertexShader: /* glsl */ `
      uniform vec3 uRect;
      uniform vec2 uSlide;
      void main() {
        #ifdef USE_INSTANCING
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 w = modelMatrix * vec4(position, 1.0);
        #endif
        vec2 q = (w.xz - uSlide * max(w.y, 0.0) - uRect.xy) / uRect.z;
        gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  const stage = new THREE.Scene();
  for (const m of casters) {
    const c = m.isInstancedMesh ? new THREE.InstancedMesh(m.geometry, flat, m.count) : new THREE.Mesh(m.geometry, flat);
    if (m.isInstancedMesh) c.instanceMatrix = m.instanceMatrix;
    c.frustumCulled = false;
    stage.add(c);
  }
  const clear = renderer.getClearColor(new THREE.Color());
  const clearA = renderer.getClearAlpha();
  renderer.setRenderTarget(shade);
  renderer.setClearColor(0xffffff, 1);
  renderer.clear();
  renderer.render(stage, new THREE.Camera());
  renderer.setClearColor(clear, clearA);
  flat.dispose();

  const field = draw(target(renderer, size, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, anisotropy: 1, count: 2 }),
    NOISE_GLSL + FIELD_GLSL + /* glsl */ `
    varying vec2 vUv;
    uniform vec3 uRect;
    layout(location = 0) out vec4 outField;
    layout(location = 1) out vec4 outExtra;
    void main() {
      float fibre, terrace;
      outField = springField(uRect.xy + vUv * uRect.z, fibre, terrace);
      outExtra = vec4(fibre, terrace, 0.0, 1.0);
    }`, { ...uniforms, ...rect }, THREE.GLSL3);

  const colour = draw(target(renderer, size), NOISE_GLSL + /* glsl */ `
    varying vec2 vUv;
    uniform sampler2D uField;
    uniform sampler2D uExtra;
    uniform vec2 uSeed;
    uniform vec3 uRect;
    uniform vec3 uMats[7];
    uniform vec3 uCrust;
    uniform vec3 uCrust2;
    uniform vec3 uTurf;
    uniform vec3 uDeep;
    uniform float uSnow;
    uniform float uRain;
    // dry mud and old sinter split into plates; returns the distance to the nearest crack
    float plates(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      float a = 9.0, b = 9.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        vec2 o = g + 0.15 + 0.7 * vec2(dsHash12(i + g), dsHash12(i + g + 57.0)) - f;
        float l = dot(o, o);
        if (l < a) { b = a; a = l; } else if (l < b) b = l;
      }
      return sqrt(b) - sqrt(a);
    }
    void main() {
      vec2 p = uRect.xy + vUv * uRect.z;
      vec2 s = p + uSeed;
      vec4 f = texelFetch(uField, ivec2(gl_FragCoord.xy), 0);
      vec2 extra = texelFetch(uExtra, ivec2(gl_FragCoord.xy), 0).rg;
      float fibre = extra.r;
      float terrace = extra.g;
      float grain = dsNoise(s * 1.9) * 0.6 + dsNoise(s * 4.3) * 0.4;
      vec3 col;
      float wet;
      if (f.r <= 0.0) {
        // water: the pale bed seen through more and more blue
        float depth = -f.b;
        vec3 bed = mix(vec3(0.62, 0.62, 0.30), vec3(0.80, 0.78, 0.62), smoothstep(0.3, 1.6, depth));
        // weed and mats reach in over the lip in tongues, thinning as the water gets too hot
        float reach = dsNoise(s * 0.21 + 3.0) * 0.6 + dsNoise(s * 0.8 + 13.0) * 0.4;
        bed = mix(bed, mix(uMats[1], uMats[0] * 0.8, smoothstep(0.35, 0.7, dsNoise(s * 0.6 + 70.0))), 0.9 * (1.0 - smoothstep(0.0, 0.42, depth - 0.10 - 0.55 * max(reach - 0.35, 0.0))));
        bed = mix(bed, vec3(0.86, 0.82, 0.66), 0.55 * smoothstep(0.55, 0.75, dsFbm(s * 0.5 + 90.0)) * smoothstep(0.2, 0.5, depth));
        bed *= 0.58 + 0.8 * dsFbm(s * 0.35) + 0.25 * (grain - 0.5);
        vec3 T = exp(-vec3(0.62, 0.115, 0.062) * depth * 1.9);
        col = bed * T + uDeep * vec3(1.0, 1.15, 1.0) * (1.0 - exp(-depth * 0.32));
        col += vec3(0.0, 0.16, 0.13) * exp(-depth * 0.35) * (1.0 - exp(-depth * 1.4)); // turquoise shelf
        col *= mix(1.0, 0.42, smoothstep(9.0, 24.0, depth)); // the throat of the spring
        wet = 1.0;
      } else {
        float m = f.g + (grain - 0.5) * 2.4;
        col = uMats[0];
        col = mix(col, uMats[1], smoothstep(-0.8, 1.6, m));
        col = mix(col, uMats[2], smoothstep(1.4, 5.0, m));
        col = mix(col, uMats[3], smoothstep(5.5, 10.0, m));
        col = mix(col, uMats[4], smoothstep(10.0, 17.0, m));
        col = mix(col, uMats[5], smoothstep(17.5, 25.0, m));
        col = mix(col, uMats[6], smoothstep(25.0, 31.0, m));
        // hair-fine streamers, dark and light
        col *= 0.62 + 0.85 * fibre;
        col = mix(col, col * col * 1.4, 0.5 * smoothstep(0.55, 0.8, dsNoise(s * 0.7 + 40.0)));
        // the crust: bleached sinter, ochre stains, grey gravel, cracked where it has dried
        float mott = dsFbm(s * 0.09 + 5.0);
        float mott2 = dsFbm(s * 0.45 + 15.0);
        vec3 crust = mix(uCrust, uCrust2, smoothstep(0.42, 0.72, mott * 0.7 + mott2 * 0.3));
        crust = mix(crust, vec3(0.42, 0.24, 0.12), 0.45 * smoothstep(0.52, 0.72, dsFbm(s * 0.05 + 77.0)) * (1.0 - smoothstep(40.0, 80.0, f.g)));
        crust *= 0.80 + 0.32 * mott2 + 0.18 * (grain - 0.5);
        crust *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.10, plates(s * 0.55 + 0.4 * mott2))) * smoothstep(0.45, 0.6, mott);
        // bunch grass and rubble creeping in from the edge of the basin
        float turf = smoothstep(0.50, 0.62, dsFbm(s * 0.05 + 33.0) + 0.0042 * (f.r - 70.0)) * smoothstep(38.0, 52.0, f.g);
        float tuft = smoothstep(0.35, 0.75, dsNoise(s * 1.1 + 8.0) * 0.6 + grain * 0.4);
        crust = mix(crust, uTurf * (0.45 + 0.9 * grain), turf * (0.35 + 0.65 * tuft));
        crust *= mix(vec3(0.50, 0.40, 0.33), vec3(1.0), smoothstep(30.0, 46.0, m + 8.0 * (mott2 - 0.5))); // still damp and stained
        float dry = smoothstep(29.0, 36.0, m);
        col = mix(col, crust, dry);
        // white rims on the terraces
        col = mix(col, uCrust * 1.15, 0.5 * terrace * smoothstep(3.0, 9.0, f.g));
        wet = mix(0.78 - 0.25 * smoothstep(8.0, 30.0, m), 0.05 + 0.5 * uRain * smoothstep(0.62, 0.35, mott), dry);
        wet = max(wet, 0.8 * f.a);
        wet *= 1.0 - 0.7 * terrace;
        if (uSnow > 0.0) {
          // the warm ground stays bare; elsewhere the snow lies in lobes with thin, thawing edges
          float lie = smoothstep(30.0, 37.0, f.g + (dsFbm(s * 0.22) - 0.48) * 18.0);
          lie *= 1.0 - smoothstep(0.02, 0.2, f.a);
          vec3 snow = vec3(0.86, 0.90, 0.96) * (0.90 + 0.14 * mott2);
          snow = mix(snow, uTurf * 0.7, 0.55 * turf * smoothstep(0.62, 0.8, dsNoise(s * 1.4 + 3.0)));
          col = mix(col * mix(1.0, 0.75, dry), snow, lie);
          wet = mix(max(wet, 0.45 * dry), 0.0, lie);
        }
      }
      gl_FragColor = vec4(sqrt(clamp(col, 0.0, 1.0)), wet);
    }`, {
    ...uniforms, ...rect, uField: { value: field.textures[0] }, uExtra: { value: field.textures[1] },
  });

  const relief = draw(target(renderer, size), /* glsl */ `
    varying vec2 vUv;
    uniform sampler2D uField;
    uniform sampler2D uShade;
    uniform vec3 uRect;
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy);
      ivec2 top = textureSize(uField, 0) - 1;
      vec4 f = texelFetch(uField, c, 0);
      #define H(o) texelFetch(uField, clamp(c + o, ivec2(0), top), 0).b
      float step2 = 2.0 * uRect.z / float(top.x + 1);
      vec2 g = vec2(H(ivec2(1, 0)) - H(ivec2(-1, 0)), H(ivec2(0, 1)) - H(ivec2(0, -1))) / step2;
      g = clamp(g, -2.0, 2.0);
      if (f.r <= 0.0) g *= exp(f.b * 0.12) * 0.5; // the ledges fade into the blue
      float sh = texture2D(uShade, vUv).r;
      gl_FragColor = vec4(clamp(-g * 0.5 + 0.5, 0.0, 1.0), sh, clamp(sqrt(max(-f.b, 0.0) / 30.0), 0.0, 1.0));
    }`, { ...rect, uField: { value: field.texture }, uShade: { value: shade.texture } });

  renderer.setRenderTarget(before);
  field.dispose();
  shade.dispose();
  return { tile, colour, relief };
}

// ---------------------------------------------------------------------------------------------
// Moving air, shared by everything: cloud shadows, and steam leaning downwind

const AIR_GLSL = /* glsl */ `
  uniform sampler2D uTile;
  uniform vec3 uRect;
  uniform vec3 uSunCol;
  uniform vec3 uSkyCol;
  uniform vec3 uBounce;
  uniform float uCloudDark;
  uniform vec2 uDrift;     // starts every spring at its own place in the patterns
  uniform vec4 uSteam;     // amount, pool radius, wind x, wind z
  float cloudShade(vec2 p) {
    if (uCloudDark <= 0.0) return 1.0;
    float n = texture2D(uTile, uDrift + p * 0.00062 + uTime * vec2(0.0011, 0.0004)).b;
    return 1.0 - uCloudDark * smoothstep(0.50, 0.62, n);
  }
  float steamHome(vec3 q) {
    return (1.0 - smoothstep(uSteam.y * 0.5, uSteam.y + 14.0, length(q.xz - uSteam.zw * q.y * 0.9))) * (1.0 - smoothstep(0.45, 1.0, q.y / 16.0));
  }
  float steamSoft(vec3 q) {
    vec2 w = uDrift + q.xz * 0.0068 - uSteam.zw * uTime * 0.0085;
    return max(textureLod(uTile, w, 2.0).a - 0.60 + 0.14 * uSteam.x - 0.008 * q.y, 0.0) * steamHome(q) * 7.0;
  }
  // Three flat patterns, one along the ground and two upright ones that rise, make billows
  // that look solid from every side for the price of three texture reads.
  float steamAt(vec3 q) {
    float home = steamHome(q);
    if (home <= 0.0) return 0.0;
    vec4 a = textureLod(uTile, uDrift + q.xz * 0.0068 - uSteam.zw * uTime * 0.0085, 2.0);
    vec3 d = q - vec3(uSteam.z, 0.0, uSteam.w) * uTime * 1.6;
    d.xz += (a.rg - 0.5) * 16.0;
    float up = d.y - uTime * 0.9;
    float b = textureLod(uTile, uDrift + vec2(d.x + 0.6 * d.z, up) * 0.0125, 3.0).b;
    float c = textureLod(uTile, vec2(d.z - 0.5 * d.x, up + 0.35 * d.x) * vec2(0.021, 0.027) + 0.31, 3.0).b;
    float n = a.a * 0.46 + b * 0.34 + c * 0.22;
    return smoothstep(0.0, 0.20, n - 0.62 + 0.115 * uSteam.x - 0.008 * q.y) * home;
  }`;

function createGround(terrain, uniforms, P) {
  terrain.mesh.material.dispose();
  terrain.mesh.material = new THREE.ShaderMaterial({
    name: 'SpringGround',
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      varying vec3 vCol;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vCol = color;
        vWorld = position;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      AIR_GLSL +
      /* glsl */ `
      uniform sampler2D uColour;
      uniform sampler2D uRelief;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform vec2 uShine;     // sun glitter, how strongly the mats mirror the sky
      varying vec3 vCol;
      varying vec3 vWorld;
      varying vec3 vViewPos;

      // the sky as the wet ground sees it
      vec3 mirrorSky(vec3 r) {
        vec3 col = atmoBase(r);
        vec2 uv = r.xz / (r.y + 0.3) * 0.11 + uTime * vec2(0.0007, 0.0003);
        float n = texture2D(uTile, uv).b;
        float c = smoothstep(0.46, 0.58, n);
        return mix(col, mix(uCloudShade, uCloudLit, 0.35 + 0.65 * c), c * 0.8);
      }

      // points of light, one to a cell at most, each a soft dot about a pixel across
      float glints(vec2 p, float cell, float px, float near) {
        vec2 g = p / cell;
        vec2 id = floor(g);
        float h1 = dsHash12(id + 3.0);
        float h2 = dsHash12(id + 91.0);
        vec2 o = (g - id - 0.25 - 0.5 * vec2(h1, fract(h1 * 37.0))) * cell / px;
        float tw = 0.5 + 0.5 * sin(uTime * (0.9 + 2.4 * h1) + h1 * 61.0);
        return step(0.6, h2) * (0.12 + 1.3 * pow(h2, 9.0)) * smoothstep(0.995 - 0.35 * near, 1.0, tw) * exp(-dot(o, o) * 2.4);
      }

      void main() {
        vec2 p = vWorld.xz;
        vec3 V = cameraPosition - vWorld;
        float dist = length(V);
        V /= dist;
        float cloud = cloudShade(p);
        vec2 uv = (p - uRect.xy) / uRect.z;
        vec4 C = texture2D(uColour, uv);
        vec4 R = texture2D(uRelief, uv);
        vec4 T1 = texture2D(uTile, p * 0.11);
        vec4 T2 = texture2D(uTile, p * 0.031 + 0.37);
        float px = max(length(dFdx(p)), length(dFdy(p)));
        // far ground: baked light, broken up a little
        vec3 far = vCol * (0.78 + 0.44 * T2.a) * mix(0.62, 1.0, cloud);
        vec2 e = abs(uv - 0.5) * 2.0;
        e.y = (0.5 - uv.y) * 2.0; // nothing beyond the near edge is ever seen
        float inside = 1.0 - smoothstep(0.76, 0.97, max(length(vec2(uv.x - 0.5, min(uv.y - 0.5, 0.0))) * 2.0 + (T2.b - 0.5) * 0.4, max(e.x, e.y)));
        vec3 col = far;
        if (inside > 0.0) {
          vec3 alb = C.rgb * C.rgb;
          float wet = C.a;
          float water = smoothstep(0.9, 0.99, wet);
          float depth = R.a * R.a * 30.0;
          vec2 slope = (R.rg - 0.5) * 2.0;
          float fine = 1.0 - smoothstep(0.12, 0.7, px);
          alb *= 1.0 + (T1.b - 0.5) * 0.9 * fine * (1.0 - water);

          // hair-fine filaments combed outwards from the pool
          float r = max(length(p), 0.1);
          float turn = atan(p.x, -p.y + 1e-4) * 0.15915494; // its seam lies behind the pool
          float lod = max(log2(px / 0.075), 0.0);
          float hair = textureLod(uTile, vec2(turn * 13.0, r * 0.0055 + 0.03 * T2.b), lod).b * 0.6 + textureLod(uTile, vec2(turn * 29.0, r * 0.013 + 0.02 * T1.b), lod + 1.0).a * 0.4;
          float matty = smoothstep(0.3, 0.55, wet) * (1.0 - water);
          alb *= mix(vec3(1.0), mix(vec3(0.42, 0.34, 0.30), vec3(1.34, 1.28, 1.12), smoothstep(0.34, 0.62, hair)), matty * 0.85);

          // ground light: the painted relief leans towards or away from the sun
          vec3 N = normalize(vec3(slope.x + (T1.r - 0.5) * 0.35 * fine * (1.0 - water), 1.0, slope.y + (T1.g - 0.5) * 0.35 * fine * (1.0 - water)));
          float steamShade = exp(-0.8 * steamSoft(vec3(p + uSunDir.xz / max(uSunDir.y, 0.2) * 5.0, 5.0).xzy));
          float sun = R.b * cloud * steamShade;
          float ndl = max(dot(N, uSunDir), 0.0);
          vec3 light = uSunCol * ndl * sun + uSkyCol * (0.75 + 0.25 * N.y) + uBounce * 0.12;
          col = alb * light;
          if (water > 0.0 && depth < 4.0) {
            // the net of light on the shallow bed
            vec2 q = p * 0.085 + (T1.rg - 0.5) * 0.06;
            float ca = texture2D(uTile, q + uTime * vec2(0.004, 0.002)).a + texture2D(uTile, q * 1.3 - uTime * vec2(0.003, 0.0045) + 0.5).a;
            float net = pow(1.0 - min(abs(ca - 0.98) * 3.2, 1.0), 6.0);
            col += alb * uSunCol * sun * net * 0.7 * water * exp(-depth * 0.8) * (1.0 - smoothstep(0.3, 1.2, px));
          }

          // wet skin: slow ripples on the pool, a quick trickle over the mats
          vec2 out2 = p / r;
          vec2 g1 = texture2D(uTile, p * 0.021 + uSteam.zw * uTime * 0.0035).rg - 0.5;
          vec2 g2 = texture2D(uTile, p * 0.075 - out2 * uTime * 0.012 + 0.2).rg - 0.5;
          vec2 g3 = (texture2D(uTile, p * 0.23 - uSteam.zw * uTime * 0.02).rg - 0.5) * (1.0 - smoothstep(0.2, 0.9, px));
          vec2 rip = water > 0.5 ? g1 * 0.07 + g2 * 0.07 + g3 * 0.09 : slope * 0.55 + g2 * 0.12 + g3 * 0.16;
          vec3 W = normalize(vec3(rip.x, 1.0, rip.y));
          float skin = smoothstep(0.12, 0.6, wet);
          float ndv = max(dot(W, V), 0.0);
          float fres = 0.035 + 0.965 * pow(1.0 - ndv, 5.0);
          vec3 refl = reflect(-V, W);
          refl.y = abs(refl.y) + 0.01;
          refl = normalize(refl);
          vec3 sky = mirrorSky(refl);
          float k = skin * fres * mix(uShine.y, 2.0, water);
          col = mix(col, sky, clamp(k, 0.0, 1.0));
          // glitter: near the mirror image of the sun, the film shines along its streamers and
          // small glints keep catching the light
          vec3 Hh = normalize(uSunDir + V);
          vec2 miss = Hh.xz / max(Hh.y, 0.1) - rip;
          float near = exp(-dot(miss, miss) * mix(22.0, 44.0, water));
          float flash = 0.0;
          if (near * skin > 0.02) {
            // the glints lie still on the ground, in two sizes that hand over as the view draws back
            float size = log2(max(px, 0.08) * 1.9);
            float step0 = floor(size);
            float over = smoothstep(0.2, 0.8, size - step0);
            flash = glints(p, exp2(step0), px, near) * (1.0 - over) + glints(p, exp2(step0 + 1.0), px, near) * over;
          }
          float sheen = exp(-dot(miss, miss) * mix(22.0, 90.0, water));
          float grain = mix(smoothstep(0.42, 0.62, hair) * 1.8 + 0.08, 1.0, water);
          col += uSunCol * sun * skin * uShine.x * (flash * near * mix(grain, 1.0, 0.2) * 1.35 + sheen * mix(0.052 * grain, 0.16, water));
          col = mix(far, col, inside);
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
  });
  terrain.mesh.material.uniforms.uShine = { value: new THREE.Vector2(P.glitter, P.shine) };
  return terrain.mesh;
}

// The steam: a short march through the slab of air above the pool, lit from the sun's side and
// tinted from below by whatever colour it hangs over.
function createSteam(uniforms, P) {
  const R = uniforms.uSteam.value;
  const top = 16;
  const geometry = new THREE.BoxGeometry(R.y * 2 + 80, top, R.y * 2 + 80);
  geometry.translate(R.z * 8, top / 2 + 0.05, R.w * 8);
  const material = new THREE.ShaderMaterial({
    name: 'SpringSteam',
    uniforms: { ...uniforms, uLitUp: { value: new THREE.Vector2(P.steamLit, P.steamSky ?? 0.85) } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vWorld = position;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      AIR_GLSL +
      /* glsl */ `
      uniform sampler2D uColour;
      uniform vec2 uLitUp; // glow against the sun, share of skylight
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec3 rd = normalize(vWorld - cameraPosition);
        float down = max(-rd.y, 0.05);
        float len = min(vWorld.y / down, 90.0);
        const int N = 12;
        float dt = len / float(N);
        float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); // an even dither
        vec3 toSun = uSunDir * (4.0 / max(uSunDir.y, 0.35));
        float mu = dot(rd, uSunDir);
        float phase = 0.35 + 1.5 * uLitUp.x * pow(max(mu * 0.5 + 0.5, 0.0), 5.0);
        float T = 1.0;
        vec3 acc = vec3(0.0);
        vec4 heart = vec4(0.0); // where along the ray most of the steam is
        for (int i = 0; i < N; i++) {
          vec3 q = vWorld + rd * (float(i) + 0.25 + 0.5 * jit) * dt;
          float s = steamAt(q);
          if (s <= 0.001) continue;
          float self = exp(-steamSoft(q + toSun) * 1.6);
          vec3 under = textureLod(uColour, (q.xz - uRect.xy) / uRect.z, 6.0).rgb;
          under *= under;
          vec3 lit = uSunCol * phase * (0.25 + 0.75 * self) * 0.78 + uSkyCol * uLitUp.y + under * (uSunCol * 0.4 + uSkyCol * 0.4) * exp(-q.y * 0.16);
          float a = 1.0 - exp(-s * dt * 0.15);
          acc += T * a * lit;
          heart += T * a * vec4(q, 1.0);
          T *= 1.0 - a;
        }
        float alpha = 1.0 - T;
        if (alpha < 0.002) discard;
        // fine wisps, too small for the march, teased out of the thin parts
        vec3 w = heart.xyz / max(heart.w, 1e-3);
        w.xz -= uSteam.zw * uTime * 1.9;
        vec2 bend = texture2D(uTile, w.xz * 0.013 + 0.6).rg - 0.5;
        float wisp = textureLod(uTile, vec2(w.x + 0.5 * w.z, (w.y - uTime * 1.1) * 0.8 - 0.35 * w.z) * 0.031 + bend * 0.16, 1.0).b * 0.6
          + textureLod(uTile, vec2(w.z - 0.4 * w.x, w.y - uTime * 1.3 + 0.4 * w.x) * 0.052 + bend * 0.22, 1.5).a * 0.4;
        wisp = smoothstep(0.34, 0.62, wisp);
        vec3 col = atmoFog(acc / alpha * (0.88 + 0.2 * wisp), vViewPos);
        alpha *= mix(0.35 + 0.85 * wisp, 1.0, alpha * alpha);
        alpha = min(alpha, 1.0);
        gl_FragColor = vec4(col * alpha, alpha);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Things that stand on the basin

// Plain matt surfaces lit by the same sun, sky and cloud shadows as the ground.
function propMaterial(uniforms, { name, vertex = '', pars = '', colour = '' }) {
  return new THREE.ShaderMaterial({
    name,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      ${pars}
      uniform float uTime;
      varying vec3 vCol;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec2 vInfo;
      attribute vec2 aInfo;
      void main() {
        vec3 q = position;
        vec3 n = normal;
        vCol = color;
        vInfo = aInfo;
        ${vertex}
        #ifdef USE_INSTANCING
          q = (instanceMatrix * vec4(q, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
        #endif
        vN = n;
        vWorld = q;
        vec4 mv = viewMatrix * vec4(q, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      AIR_GLSL +
      /* glsl */ `
      varying vec3 vCol;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec2 vInfo;
      void main() {
        vec3 N = normalize(vN + vec3(0.0, 1e-4, 0.0));
        vec3 col = vCol;
        ${colour}
        float ndl = max(dot(N, uSunDir), 0.0);
        col *= uSunCol * ndl * cloudShade(vWorld.xz) + mix(uBounce, uSkyCol, N.y * 0.5 + 0.5);
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
  });
}

// The boardwalk: a ribbon of planks on short posts, following a smooth path.
function createBoardwalk(curve, uniforms, P, rng) {
  const n = 220;
  const B = builder();
  const wood = lin(P.wet ? '#6a5c50' : '#a8957c');
  const dark = lin(P.wet ? '#3a322c' : '#5e5042');
  const snow = lin('#e6edf6');
  const pts = curve.getSpacedPoints(n);
  const width = (i) => 1.25 + 2.4 * Math.exp(-(((i / n - 0.335) / 0.012) ** 2)) + 1.8 * Math.exp(-(((i / n - 0.62) / 0.01) ** 2));
  const side = pts.map((p, i) => {
    const a = pts[Math.max(i - 1, 0)];
    const b = pts[Math.min(i + 1, n)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return [-(b.z - a.z) / l, (b.x - a.x) / l];
  });
  const length = curve.getLength();
  for (let i = 0; i < n; i++) {
    const [p, q] = [pts[i], pts[i + 1]];
    const [w0, w1] = [width(i), width(i + 1)];
    const at = (o, s, w, y) => [o.x + s[0] * w, y, o.z + s[1] * w];
    const [l0, r0, l1, r1] = [at(p, side[i], -w0, DECK), at(p, side[i], w0, DECK), at(q, side[i + 1], -w1, DECK), at(q, side[i + 1], w1, DECK)];
    const low = (v) => [v[0], DECK - 0.3, v[2]];
    // kind 1 = decking; e carries the distance along the path for the gaps between the planks
    B.quad(l0, r0, r1, l1, P.snow ? mix3(wood, snow, 0.45) : wood, 1, (i / n) * length);
    B.quad(low(l0), l0, l1, low(l1), dark);
    B.quad(r0, low(r0), low(r1), r1, dark);
    if (i % 2 === 0) for (const v of [l0, r0]) B.box(v[0], (DECK - 0.2) / 2, v[2], 0.16, DECK, 0.16, dark);
    // rails only where people gather, on the platforms
    if (w0 > 1.6 && w1 > 1.6) {
      for (const [a, b] of [[l0, l1], [r0, r1]]) {
        for (const y of [0.55, 1.05]) B.rod([[a[0], DECK + y, a[2]], [b[0], DECK + y, b[2]]], 0.045, wood, 0, 0, 4);
        B.box(a[0], DECK + 0.55, a[2], 0.1, 1.1, 0.1, wood);
      }
    }
  }
  const material = propMaterial(uniforms, {
    name: 'Boardwalk',
    colour: /* glsl */ `
      if (vInfo.x > 0.5) {
        float s = vInfo.y * 3.4;
        float w = max(fwidth(s), 1e-4);
        float seen = 1.0 - smoothstep(0.25, 0.9, w);
        col *= 1.0 + (dsHash12(vec2(floor(s), 7.0)) - 0.5) * 0.5 * seen;
        col *= 1.0 - 0.5 * seen * (1.0 - smoothstep(0.03, 0.1 + w, abs(fract(s) - 0.5) * -1.0 + 0.5));
        col *= 0.86 + 0.28 * dsNoise(vWorld.xz * 0.6);
      }`,
  });
  // builder keeps emission as is, so the distance along the path survives in aInfo.y
  return new THREE.Mesh(B.geometry(), material);
}

// Lodgepoles killed by the hot water: bleached poles with a few broken stubs.
function deadTree(rng, P) {
  const B = builder();
  const pale = lin(P.wet ? '#a8a29a' : '#e4ddd0');
  const grey = lin(P.wet ? '#6c665f' : '#a39a8c');
  const lean = rng.range(-0.05, 0.05);
  const at = (y) => [lean * y * y, y, 0.03 * Math.sin(y * 5 + lean * 90)];
  let r = 0.019;
  for (let i = 0; i < 6; i++) {
    B.rod([at(i / 6), at((i + 1) / 6)], r, mix3(pale, grey, i / 7), 0, 0, 5);
    r *= 0.8;
  }
  const stubs = 7 + Math.floor(rng.next() * 6);
  for (let i = 0; i < stubs; i++) {
    const y = rng.range(0.32, 0.96);
    const a = rng.range(0, 6.283);
    const l = rng.range(0.03, 0.13) * (1.2 - y * 0.6);
    const [x, , z] = at(y);
    const mid = [x + Math.cos(a) * l * 0.6, y + rng.range(-0.02, 0.02), z + Math.sin(a) * l * 0.6];
    B.rod([[x, y, z], mid, [mid[0] + Math.cos(a) * l * 0.5, mid[1] - rng.range(0, 0.05), mid[2] + Math.sin(a) * l * 0.5]], 0.0045, grey, 0, 0, 3);
  }
  return B.geometry();
}

function personGeometry() {
  const B = builder();
  // kinds: 1 = coat, 2 = trousers, 3 = skin, 4 = hat or bag; e = which leg swings
  const w = [1, 1, 1];
  for (const s of [-1, 1]) {
    B.box(s * 0.1, 0.42, 0, 0.15, 0.84, 0.17, w, 2, s);
    B.box(s * 0.29, 1.12, 0, 0.11, 0.62, 0.13, w, 1, -s * 0.6);
  }
  B.lathe(0, 0.78, 0, [[0.2, 0], [0.23, 0.2], [0.24, 0.5], [0.12, 0.66], [0, 0.68]], 7, w, 1);
  B.lathe(0, 1.47, 0, [[0.05, 0], [0.12, 0.08], [0.125, 0.18], [0.07, 0.27], [0, 0.29]], 6, w, 3);
  B.lathe(0, 1.62, 0, [[0.2, 0], [0.135, 0.02], [0.12, 0.13], [0, 0.17]], 7, w, 4);
  B.box(0, 1.16, 0.24, 0.3, 0.42, 0.16, w, 4);
  return B.geometry();
}

function createPeople(curve, uniforms, sun, P, rng, count) {
  const src = personGeometry();
  const geometry = new THREE.InstancedBufferGeometry();
  for (const k in src.attributes) geometry.setAttribute(k, src.attributes[k]);
  const attr = (name, size) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
    geometry.setAttribute(name, a);
    return a;
  };
  const place = attr('iPlace', 4);
  const step = attr('iStep', 2);
  const coat = attr('iCoat', 3);
  const hat = attr('iHat', 3);
  place.setUsage(THREE.DynamicDrawUsage);
  step.setUsage(THREE.DynamicDrawUsage);
  geometry.instanceCount = count;
  const coats = ['#d8322a', '#f2c230', '#2f6fd0', '#f4f0e8', '#1f8a70', '#e8702a', '#7a3a90', '#20262e', '#e4618c'];
  const hats = ['#f0e6d0', '#2a2e38', '#c23a2c', '#38507a', '#d8b070'];
  const L = curve.getLength();
  const people = [];
  let s = 0.12;
  for (let i = 0; i < count; i++) {
    // families and pairs: small gaps inside a group, long ones between
    s += rng.next() < 0.55 ? rng.range(0.9, 1.6) / L : rng.range(8, 34) / L;
    const stop = rng.next() < 0.45;
    const u = stop && rng.next() < 0.5 ? rng.pick([0.335, 0.62]) + rng.range(-0.008, 0.008) : s;
    people.push({ u, side: rng.range(-0.75, 0.75), speed: stop ? 0 : (rng.sign() * rng.range(0.55, 0.95)) / L, size: rng.next() < 0.18 ? rng.range(0.6, 0.75) : rng.range(0.94, 1.08), turn: rng.range(0, 6.28), phase: rng.range(0, 6) });
    coat.setXYZ(i, ...lin(rng.pick(coats)));
    hat.setXYZ(i, ...lin(rng.pick(hats)));
  }
  const vertex = /* glsl */ `
    float swing = aInfo.y * sin(iStep.x) * iStep.y;
    float hip = aInfo.x > 1.5 ? 0.84 : 1.4;
    q.z += swing * max(hip - q.y, 0.0) * 0.55;
    q *= 1.12; // a touch over life size, so they read as people from up here
    float cs = cos(iPlace.w), sn = sin(iPlace.w);
    q.xz = mat2(cs, -sn, sn, cs) * q.xz;
    n.xz = mat2(cs, -sn, sn, cs) * n.xz;
    float tall = fract(iPlace.y) * 2.0;`;
  const pars = 'attribute vec4 iPlace; attribute vec2 iStep; attribute vec3 iCoat; attribute vec3 iHat;';
  const body = new THREE.Mesh(
    geometry,
    propMaterial(uniforms, {
      name: 'People',
      pars,
      vertex: vertex + /* glsl */ `
        q = q * tall + vec3(iPlace.x, ${DECK.toFixed(2)}, iPlace.z);
        float k = aInfo.x;
        vCol = k < 1.5 ? iCoat : k < 2.5 ? vec3(0.05, 0.06, 0.09) : k < 3.5 ? vec3(0.55, 0.36, 0.26) : iHat;`,
    }),
  );
  body.frustumCulled = false;
  // Their shadows are the same shapes laid flat. Keeping the darker of the two colours, rather than
  // blending, means overlapping limbs don't darken twice.
  const shadow = new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      name: 'PeopleShadow',
      uniforms: { uSlide: { value: new THREE.Vector2(sun.x / sun.y, sun.z / sun.y) }, uInk: { value: new THREE.Color(...lin(P.snow ? '#6c7c98' : '#4a4038', P.wet ? 0.6 : 0.42)) } },
      vertexShader: /* glsl */ `
        ${pars}
        attribute vec2 aInfo;
        uniform vec2 uSlide;
        void main() {
          vec3 q = position;
          vec3 n = normal;
          ${vertex}
          q *= tall;
          q = vec3(iPlace.x + q.x - uSlide.x * q.y, ${(DECK + 0.03).toFixed(2)}, iPlace.z + q.z - uSlide.y * q.y);
          gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
        }`,
      fragmentShader: 'uniform vec3 uInk; void main() { gl_FragColor = vec4(uInk, 1.0); }',
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MinEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    }),
  );
  shadow.frustumCulled = false;
  shadow.renderOrder = 1;
  const p = new THREE.Vector3();
  const d = new THREE.Vector3();
  const update = (t) => {
    people.forEach((o, i) => {
      // walk to the end of the path and back again
      let u = o.u + o.speed * t;
      const span = 0.84;
      const m = (((u - 0.08) % (2 * span)) + 2 * span) % (2 * span);
      const back = m > span;
      u = 0.08 + (back ? 2 * span - m : m);
      curve.getPointAt(u, p);
      curve.getTangentAt(u, d);
      const l = Math.hypot(d.x, d.z) || 1;
      const way = (back ? -1 : 1) * Math.sign(o.speed);
      // a person walks towards -z in their own frame
      const face = way ? Math.atan2(-d.x * way, -d.z * way) : o.turn + 0.3 * Math.sin(t * 0.2 + o.phase);
      place.setXYZW(i, p.x + (-d.z / l) * o.side, o.size / 2, p.z + (d.x / l) * o.side, face);
      step.setXY(i, t * 5.2 + o.phase, way ? 1 : 0.06);
    });
    place.needsUpdate = true;
    step.needsUpdate = true;
  };
  update(0);
  return { body, shadow, update };
}

export default {
  id: 'prism-spring',
  title: 'Prism Spring',
  subtitle: 'A vast hot spring ringed in every colour of heat',
  swatch: ['#f0900e', '#0a52b8'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const sunDir = sunDirection(rng.range(...P.az), rng.range(...P.el));
    const R = rng.range(56, 62);
    const amp = () => rng.range(0.4, 1) * rng.sign();
    const rimA = [0.055 * amp(), 0.04 * amp(), 0.024 * amp(), 0.016 * amp()];
    const rimP = [0, 1, 2, 3].map(() => rng.range(0, 6.28));
    const windA = rng.range(-0.5, 0.5) + (rng.next() < 0.5 ? 0 : Math.PI);
    const wind = [Math.cos(windA) * P.wind, -0.35 * P.wind];
    const flowA = rng.range(1.35, 1.95);
    const flowB = rng.range(3.5, 4.1);
    const ox = rng.range(0, 500);

    atmo.set({
      zenith: P.zenith, horizon: P.horizon, ground: P.ground, skyCurve: P.skyCurve,
      sunDir, sunColor: P.sun, glow: P.glow, horizonGlow: P.horizonGlow,
      fog: { density: P.fog, falloff: P.fogFall ?? 0.0035, base: 0, tint: P.fogTint },
      clouds: { ...P.clouds, height: 0.22, wind: [0.004, 0.001] },
    });

    const sun = lin(P.sun, P.sunI);
    const sky = lin(...P.sky);
    const bounce = lin(...P.bounce);
    const light = { sunDir, sun, sky, ground: bounce };

    // The land round the basin: level where the spring is, then wooded hills.
    const height = (x, z) => {
      const r = Math.hypot(x, (z + 35) * 0.95);
      const out = smoothstep(190, 460, r);
      const back = smoothstep(-150, -700, z);
      const roll = fbm2(noise, x / 340 + ox, z / 340, 4) * 0.5 + 0.5;
      const ridge = ridged2(noise, x / 1500 + ox, z / 1100 + 7, 4);
      return out * (roll * 26 + 3) * (z > 60 ? 0.4 : 1) + smoothstep(420, 1500, r) * back * (20 + ridge * 150);
    };
    const turf = lin(P.turf);
    const forest = lin(P.forest ?? (P.snow ? '#5c6a66' : '#22341f'));
    const snowC = lin('#dfe8f4');
    const wooded = (x, z) => smoothstep(-0.25, 0.25, fbm2(noise, x / 210 + ox, z / 210 + 40, 3) + smoothstep(170, 420, Math.hypot(x, z)) * 0.55 - 0.2);
    const terrain = buildTerrain({
      atmo, size: 3600, segments: 190, center: [0, -900], height, sunDir, sun, sky, ground: bounce, aoStrength: 0.012,
      albedo: (x, z) => {
        const w = wooded(x, z) * smoothstep(150, 260, Math.hypot(x, z));
        const open = P.snow ? mix3(snowC, turf, 0.12) : mix3(turf, lin(P.crust2), 0.35 + 0.3 * noise.noise(x / 60, z / 60));
        return mix3(open, forest, w * 0.85);
      },
    });

    // The path sweeps round the far side of the pool and comes out towards the viewer.
    const flip = rng.sign();
    const path = [[205, 118], [150, 74], [104, 34], [92, -8], [88, -48], [58, -80], [8, -92], [-46, -92], [-96, -112], [-150, -160], [-230, -215]];
    const curve = new THREE.CatmullRomCurve3(path.map(([x, z]) => new THREE.Vector3(x * flip, DECK, z)), false, 'centripetal');
    const pathPts = curve.getSpacedPoints(120);
    const offPath = (x, z) => pathPts.reduce((m, q) => Math.min(m, Math.hypot(q.x - x, q.z - z)), 1e9);

    const steamU = new THREE.Vector4(P.steam, R, wind[0], wind[1]);
    const uniforms = {
      ...atmo.uniforms,
      uTile: { value: null }, uColour: { value: null }, uRelief: { value: null },
      uRect: { value: new THREE.Vector3(...RECT) },
      uSunCol: { value: new THREE.Color(...sun) }, uSkyCol: { value: new THREE.Color(...sky) }, uBounce: { value: new THREE.Color(...bounce) },
      uCloudDark: { value: P.cloudShade },
      uDrift: { value: new THREE.Vector2(rng.next(), rng.next()) },
      uSteam: { value: steamU },
    };

    const boardwalk = createBoardwalk(curve, uniforms, P, rng);
    scene.add(boardwalk);

    // dead trees stand in the crust at the edge of the hot ground, some already fallen
    const deadMat = propMaterial(uniforms, { name: 'DeadTrees' });
    const groups = [];
    const spots = [];
    for (let tries = 0; tries < 900 && spots.length < 62; tries++) {
      const grove = [[-122, 26], [-138, -40], [118, 74], [126, -92], [-70, -138], [62, -150], [-96, 78], [150, -20]][Math.floor(rng.next() * 8)];
      const x = grove[0] + rng.range(-26, 26);
      const z = grove[1] + rng.range(-22, 22);
      if (Math.hypot(x, z) < R + 34 || offPath(x, z) < 6) continue;
      if (spots.some((q) => Math.hypot(q[0] - x, q[1] - z) < 3.2)) continue;
      spots.push([x, z]);
    }
    for (let v = 0; v < 3; v++) {
      const mine = spots.filter((_, i) => i % 3 === v);
      const mesh = new THREE.InstancedMesh(deadTree(rng, P), deadMat, mine.length);
      const o = new THREE.Object3D();
      mine.forEach(([x, z], i) => {
        const h = rng.range(8, 16);
        const down = rng.next() < 0.24;
        o.position.set(x, down ? h * 0.02 : -0.1, z);
        o.rotation.set(down ? Math.PI / 2 - 0.02 : rng.range(-0.05, 0.05), rng.range(0, 6.28), down ? 0 : rng.range(-0.05, 0.05), 'YXZ');
        o.scale.set(h * 1.25, h, h * 1.25);
        o.updateMatrix();
        mesh.setMatrixAt(i, o.matrix);
      });
      mesh.frustumCulled = false;
      groups.push(mesh);
      scene.add(mesh);
    }

    // living forest: feathered firs along the basin, simpler trees up the hills
    const leaf = P.snow
      ? { leafDark: lin('#1a2a22'), leafLight: lin('#3c5444'), snow: lin('#e8eff8') }
      : { leafDark: lin('#14241a'), leafLight: lin(P.wet ? '#3a5230' : '#4c6a34') };
    const trunk = lin('#4a3a2c');
    const view = (x, z) => z < 130 && Math.abs(x) < 190 + (130 - z) * 0.85;
    const near = scatterTrees({
      atmo, geometry: firGeometry({ rng, ...leaf, trunk, light, tiers: 11, boughs: 8, slim: 0.62 }), count: 330, rng, area: [-330, 330, -330, 110], heightAt: terrain.heightAt,
      accept: (x, z) => {
        const r = Math.hypot(x, z * 1.02);
        return r > 142 && r < 330 && view(x, z) && offPath(x, z) > 7 && rng.next() < smoothstep(138, 215, r + 34 * noise.noise(x / 45 + ox, z / 45));
      },
      minScale: 11, maxScale: 23,
    });
    const farTrees = scatterTrees({
      atmo, geometry: pineGeometry({ rng, ...leaf, trunk, light, layers: 4, segments: 5, slim: 0.46 }), count: 5200, rng, area: [-1300, 1300, -1500, 60], heightAt: terrain.heightAt,
      accept: (x, z) => {
        const r = Math.hypot(x, z);
        return r > 290 && view(x, z) && rng.next() < 460 / r && rng.next() < 0.04 + wooded(x, z) * (0.35 + 0.65 * smoothstep(-0.3, 0.3, noise.noise(x / 60, z / 60 + ox)));
      },
      minScale: 11, maxScale: 24, shade: (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z),
    });
    if (P.rim) for (const m of [near, farTrees]) addTreeRim(m, sun, P.rim);
    scene.add(near, farTrees);

    const painted = paintBasin(
      renderer,
      {
        uR: { value: R }, uRim: { value: new THREE.Vector4(...rimA) }, uRimPh: { value: new THREE.Vector4(...rimP) },
        uVent: { value: new THREE.Vector2(rng.range(-14, 14), rng.range(-12, 6)) },
        uSeed: { value: new THREE.Vector2(rng.range(0, 400), rng.range(0, 400)) },
        uFlow: { value: new THREE.Vector4(Math.cos(flowA), Math.sin(flowA), Math.cos(flowB), Math.sin(flowB)) },
        uMats: { value: MATS.map((h) => new THREE.Color(h)) },
        uCrust: { value: new THREE.Color(P.crust) }, uCrust2: { value: new THREE.Color(P.crust2) }, uTurf: { value: new THREE.Color(P.turf) }, uDeep: { value: new THREE.Color(P.deep) },
        uSnow: { value: P.snow }, uRain: { value: P.wet },
      },
      [boardwalk, ...groups, near],
      sunDir,
    );
    uniforms.uTile.value = painted.tile.texture;
    uniforms.uColour.value = painted.colour.texture;
    uniforms.uRelief.value = painted.relief.texture;
    const ground = createGround(terrain, uniforms, P);
    ground.dispose = () => Object.values(painted).forEach((rt) => rt.dispose());
    scene.add(ground);

    const people = createPeople(curve, uniforms, sunDir, P, rng, 34);
    scene.add(people.shadow, people.body);
    scene.add(createSteam(uniforms, P));
    scene.add(createBirds(atmo, { rng, count: 5, center: [0, -40], radius: [50, 90], height: [26, 44], span: [1.8, 2.3], color: P.snow ? [0.05, 0.05, 0.06] : [0.75, 0.75, 0.74] }));

    addUpdater((t) => people.update(t));

    return {
      post: { exposure: P.exposure, bloom: [0.16, 0.4, 1.6], vignette: 0.3, grade: P.grade },
      cameraAt(t, pos, target) {
        // a drone that rises to look down into the pool, then sinks until the hills and sky come in;
        // tall screens stand further back, so the pool fits across
        const tall = clamp((1.5 - camera.aspect) / 1.0, 0, 1);
        const a = flip * 0.05 + Math.sin(t * 0.013) * 0.26;
        const rise = 0.5 - 0.5 * Math.cos(t * 0.019 + 0.9);
        const dist = lerp(158, 250, tall) - rise * 8;
        const up = lerp(64, 104, tall) + rise * lerp(34, 40, tall);
        pos.set(Math.sin(a) * dist, up, Math.cos(a) * dist);
        const pitch = lerp(lerp(0.335, 0.33, tall), lerp(0.5, 0.47, tall), rise);
        target.set(Math.sin(t * 0.009) * 8, up - Math.tan(pitch) * dist, 0);
      },
    };
  },
};
