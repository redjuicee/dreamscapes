import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { builder } from '../builder.js';
import { buildTerrain } from '../terrain.js';
import { boulder, createStalks, foliageMaterial, frondPlant, leafyTree, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { clamp, fbm2, lerp, lin, makeRng, mix3, smoothstep, sunDirection } from '../util.js';

// A slow stream through a summer wood at night. Thousands of fireflies blink over the water, some
// on their own and some in waves that run down the creek, and the still pools give every one of
// them back. The camera drifts a metre above the water, along the stream and back.
//
// Units are metres. The stream runs along z, wandering either side of x = 0.

const COARSE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  moonlit: {
    atmo: { zenith: '#0a1a40', horizon: '#2c406c', ground: '#04060a', skyCurve: 0.5, stars: 0.6, milkyWay: 0.25, horizonGlow: 0.05, glow: [0, 4, 0, 1] },
    moon: { color: ['#f2f0ff', 2.8], sizeDeg: 1.7, phase: 0, el: 17 },
    clouds: { cover: 0.18, lit: ['#8a9ac8', 0.5], shade: '#141c38', opacity: 0.55 },
    fog: { density: 0.006, falloff: 0.35, tint: ['#4a5a88', 0.5] },
    light: { sun: ['#a8beff', 1.0], sky: ['#3a4c86', 0.55], ground: ['#0a0c12', 0.4] },
    water: '#020610', fly: ['#c8ff4a', '#ffe060'], flies: 1900, flyGain: 1,
    exposure: 1.05, bloom: [0.95, 0.55, 0.55],
    grade: { contrast: 1.1, saturation: 1.05, lift: '#040a1c', gain: '#eef4ff' },
  },
  newmoon: {
    atmo: { zenith: '#060e26', horizon: '#1a2846', ground: '#020304', skyCurve: 0.45, stars: 0.9, milkyWay: 1.2, horizonGlow: 0.0, glow: [0, 4, 0, 1] },
    clouds: { cover: 0.0 },
    fog: { density: 0.004, falloff: 0.3, tint: ['#141c30', 0.5] },
    light: { sun: ['#6a7aa8', 0.32], sky: ['#24345e', 0.6], ground: ['#060708', 0.3] },
    water: '#010306', fly: ['#b8ff3a', '#ffd84a'], flies: 2500, flyGain: 1.15,
    exposure: 1.3, bloom: [1.0, 0.6, 0.5],
    grade: { contrast: 1.12, saturation: 1.12, lift: '#02050e', gain: '#f4fff0' },
  },
  dusk: {
    atmo: { zenith: '#061a32', horizon: '#1f6a70', ground: '#03070a', skyCurve: 0.3, stars: 0.3, milkyWay: 0, horizonGlow: 0.5, glow: [0.3, 5, 0, 1], sun: ['#4ab0b0', 0.5], sunEl: -7 },
    clouds: { cover: 0.28, lit: ['#5aa0a8', 0.45], shade: '#0c1c30', opacity: 0.6 },
    fog: { density: 0.006, falloff: 0.3, tint: ['#2a6a72', 0.45] },
    light: { sun: ['#6ac8c8', 0.45], sky: ['#2a6070', 0.6], ground: ['#081010', 0.4] },
    water: '#020a0e', fly: ['#d0ff50', '#ffd050'], flies: 1600, flyGain: 0.95,
    exposure: 1.0, bloom: [0.9, 0.55, 0.6],
    grade: { contrast: 1.08, saturation: 1.1, lift: '#031018', gain: '#f2fff8' },
  },
  mist: {
    atmo: { zenith: '#0c1428', horizon: '#3a4864', ground: '#05070a', skyCurve: 0.55, stars: 0.35, milkyWay: 0, horizonGlow: 0.05, glow: [0, 4, 0, 1] },
    moon: { color: ['#fff2dc', 2.4], sizeDeg: 1.5, phase: 0.35, el: 13 },
    clouds: { cover: 0.25, lit: ['#8a90a8', 0.45], shade: '#1a2034', opacity: 0.6 },
    fog: { density: 0.022, falloff: 0.8, tint: ['#7a8aa8', 0.6], noise: [0.6, 0.12, 0.25, 0.08] },
    light: { sun: ['#c8d0ff', 0.7], sky: ['#3a4a7a', 0.55], ground: ['#0c0e14', 0.4] },
    water: '#030710', fly: ['#d8ff5a', '#ffe870'], flies: 1900, flyGain: 1.1,
    exposure: 1.02, bloom: [1.0, 0.65, 0.55],
    grade: { contrast: 1.04, saturation: 1.0, lift: '#0a1020', gain: '#f0f4ff' },
  },
};

// ---------------------------------------------------------------------------------------------
// Fireflies. Each one wanders round its own spot. Two kinds: loners that flash on their own beat,
// and a kind that flashes together in a wave that runs down the stream.

function fireflies(atmo, rng, list, P) {
  const n = list.length;
  const pos = new Float32Array(n * 3);
  const info = new Float32Array(n * 4);
  const tint = new Float32Array(n * 3);
  const a = new THREE.Color(...lin(P.fly[0]));
  const b = new THREE.Color(...lin(P.fly[1]));
  const c = new THREE.Color();
  list.forEach((f, i) => {
    pos.set(f, i * 3);
    info.set([rng.next(), rng.range(2.5, 7), rng.next() < 0.3 ? 1 : 0, rng.range(0.7, 1.3)], i * 4);
    c.copy(a).lerp(b, Math.pow(rng.next(), 1.5));
    tint.set([c.r, c.g, c.b], i * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
  const uniforms = { ...atmo.uniforms, uScale: { value: 700 }, uGain: { value: P.flyGain } };
  const material = new THREE.ShaderMaterial({
    name: 'Fireflies',
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      uniform float uGain;
      attribute vec4 aInfo;   // x phase, y period (s), z kind (1 = in the wave), w size
      attribute vec3 aTint;
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vCore;
      void main() {
        float s = aInfo.x * 40.0;
        float t = uTime;
        vec3 p = position;
        // slow looping wander and a lazy rise and fall
        p.x += sin(t * 0.21 + s) * 0.7 + sin(t * 0.53 + s * 1.7) * 0.25;
        p.z += cos(t * 0.17 + s * 1.3) * 0.7 + sin(t * 0.47 + s * 0.6) * 0.25;
        p.y += sin(t * 0.29 + s * 2.1) * 0.35 + sin(t * 0.83 + s) * 0.08;
        // the flash: a quick swell and a slower fade, then dark for the rest of the beat
        float since;
        float join = 1.0;
        if (aInfo.z > 0.5) {
          // the wave runs down the creek; each fly joins in only some of the waves
          float wave = 4.6;
          float tw = t - position.z * 0.11 + position.x * 0.02 + aInfo.x * 0.25;
          since = mod(tw, wave);
          join = step(0.45, fract(sin(floor(tw / wave) * 12.9898 + aInfo.x * 78.233) * 43758.5453));
        } else {
          since = mod(t + aInfo.x * aInfo.y, aInfo.y);
        }
        float flash = join * smoothstep(0.0, 0.1, since) * exp(-max(since - 0.1, 0.0) * 4.5);
        // a few just glow faintly as they drift between flashes
        float ember = 0.05 * step(0.94, fract(aInfo.x * 7.3));
        float on = max(flash, ember);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        float px = 0.15 * aInfo.w * uScale / max(-mv.z, 0.3);
        float minPx = 2.2 * uScale / 700.0;
        float sz = clamp(px, minPx, 30.0 * uScale / 700.0);
        float k = clamp(px / sz, 0.0, 1.0);
        vColor = aTint * on * 7.0 * uGain * mix(0.35, 1.0, k);
        vCore = clamp(px / 6.0, 0.15, 1.0);
        gl_PointSize = sz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      varying vec3 vColor;
      varying vec3 vViewPos;
      varying float vCore;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        float a = exp(-r * mix(4.0, 28.0, vCore)) * 1.4 + exp(-r * 4.0) * 0.16;
        a *= 1.0 - r;
        vec3 c = vColor * a;
        vec3 fogged = atmoFog(c, vViewPos);
        float keep = clamp(1.0 - length(fogged - c) / max(length(c) + 0.2, 0.2), 0.12, 1.0);
        gl_FragColor = vec4(c * keep, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 6;
  return {
    object: points,
    update(t, camera, height) {
      uniforms.uScale.value = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The water: still, nearly black, a true mirror with the faintest stir. Now and then a ring
// spreads where something touched the surface.

const CreekShader = {
  name: 'Creek',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
  },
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
    /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    float rings(vec2 p) {
      vec2 q = p * 0.22;
      vec2 id = floor(q);
      vec2 f = fract(q) - 0.5;
      float h = dsHash12(id);
      float t = fract(uTime * (0.05 + h * 0.06) + h * 9.0);
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) - 0.5;
      float d = length(f - o * 0.5);
      float live = step(0.55, h);
      return live * sin(clamp((d - t * 0.45) * 70.0, -3.14, 3.14)) * (1.0 - t) * smoothstep(0.45, 0.0, d);
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      // the stream creeps along: a slow drift of very fine ripples
      float n1 = dsNoise(p * vec2(0.6, 0.25) + vec2(0.0, uTime * 0.12)) - 0.5;
      float n2 = dsNoise(p * vec2(1.7, 0.9) + vec2(uTime * 0.05, uTime * 0.2)) - 0.5;
      vec2 rip = vec2(n1 + 0.5 * n2, n2) * 0.7 + rings(p) * 0.35;
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.006 * exp(-dist / 60.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.05 + 0.95 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.55, 0.95, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// A grey heron standing in the shallows, about a metre tall, facing +z.
function heronGeometry() {
  const b = builder();
  const grey = lin('#4a5058');
  const dark = lin('#1c2026');
  b.at(0, 0.82, 0, 0, Math.PI / 2 - 0.35, 0);
  b.lathe(0, 0, 0, [[0, -0.36], [0.07, -0.3], [0.12, -0.12], [0.13, 0.06], [0.1, 0.2], [0.04, 0.3], [0, 0.32]], 8, grey);
  b.home();
  b.rod([[0, 0.92, 0.22], [0, 1.08, 0.24], [0, 1.2, 0.18], [0, 1.3, 0.22]], 0.035, grey, 0, 0, 5);
  b.rod([[0, 1.3, 0.2], [0, 1.33, 0.3]], 0.045, grey, 0, 0, 5);
  b.rod([[0, 1.33, 0.3], [0, 1.31, 0.46]], 0.014, lin('#8a7a40'), 0, 0, 4);
  b.rod([[0, 1.36, 0.22], [0, 1.37, 0.12]], 0.01, dark, 0, 0, 3);
  for (const s of [-1, 1]) b.rod([[s * 0.04, 0.74, 0.0], [s * 0.05, 0.4, 0.02], [s * 0.05, -0.1, 0.03]], 0.012, dark, 0, 0, 4);
  return b.geometry();
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'firefly-creek',
  title: 'Firefly Creek',
  subtitle: 'A summer stream at night, alight with fireflies',
  swatch: ['#0a2420', '#d8f060'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const mood = rng.pick(['moonlit', 'newmoon', 'dusk', 'mist']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
    const ox = rng.range(0, 100);

    // -------------------------------------------------------------- sky and light
    const look = rng.range(-12, 12);
    const moonDir = sunDirection(look + rng.sign() * rng.range(6, 16), P.moon?.el ?? 30);
    const sunDir = P.atmo.sunEl !== undefined ? sunDirection(look + rng.range(-20, 20), P.atmo.sunEl) : moonDir.clone();
    atmo.set({
      ...P.atmo,
      sunDir,
      sunColor: P.atmo.sun ?? ['#8aa0ff', 0.1],
      fog: { density: P.fog.density, falloff: P.fog.falloff, base: -0.2, tint: P.fog.tint, noise: P.fog.noise ?? [0, 0.01, 0, 0] },
      clouds: { cover: 0, ...P.clouds, scale: rng.range(1.1, 1.6), height: 0.2, wind: [0.002, 0.0008] },
    });
    if (P.moon) atmo.set({ sunDir, moon: { dir: moonDir, color: P.moon.color, sizeDeg: P.moon.sizeDeg, phase: P.moon.phase } });
    const lightDir = P.moon ? moonDir : sunDirection(look + 30, 35);
    const light = { sunDir: lightDir, sun: lin(...P.light.sun), sky: lin(...P.light.sky), ground: lin(...P.light.ground) };

    // -------------------------------------------------------------- the stream and its banks
    const ph = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)];
    const mid = (z) => 2.6 * Math.sin(z * 0.045 + ph[0]) + 1.2 * Math.sin(z * 0.11 + ph[1]);
    const half = (z) => 2.7 + 0.9 * Math.sin(z * 0.07 + ph[2]) + 0.8 * Math.max(0, Math.sin(z * 0.031 + ph[1]));
    const height = (x, z) => {
      const ragged = 0.5 * fbm2(noise, x / 4 + ox, z / 4, 3);
      const d = Math.abs(x - mid(z)) - half(z) - ragged;
      if (d < 0) return -0.12 - 0.55 * smoothstep(0, 2.4, -d) + 0.08 * fbm2(noise, x / 2, z / 2 + ox, 2);
      const bank = 0.65 * smoothstep(0, 1.8, d) + 0.035 * d;
      const floor = (0.9 * fbm2(noise, x / 18 + ox, z / 18, 4) + 0.15 * fbm2(noise, x / 3, z / 3 - ox, 2)) * smoothstep(1, 8, d);
      return -0.12 + bank + floor + 0.6 * smoothstep(10, 40, d);
    };
    const span = 230;
    const terrain = buildTerrain({
      atmo,
      size: span,
      segments: COARSE ? 160 : 200,
      center: [0, -10],
      height,
      albedo: (x, z, h) => {
        const n = fbm2(noise, x / 5 + ox, z / 5, 3) * 0.5 + 0.5;
        const mud = lin('#3a3022');
        const moss = lin('#3c5426');
        const litter = lin('#4a3c28');
        let c = mix3(litter, moss, smoothstep(0.35, 0.65, n));
        c = mix3(mud, c, smoothstep(-0.1, 0.25, h)); // wet earth and stones at the waterline
        return c;
      },
      sunDir: lightDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      shadowReach: 0.5,
      aoStrength: 0.05,
      aoRadius: 4,
    });
    scene.add(terrain.mesh);
    const groundAt = terrain.heightAt;
    const sideOf = (x, z) => Math.abs(x - mid(z)) - half(z);

    const unseen = []; // left out of the water's mirror: too small to matter there, and costly
    // -------------------------------------------------------------- trees leaning over the water
    const swayMat = (amount, h, key) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.5, height: h, key });
    const leafLook = { rng: small, light, bark: lin('#3a3228'), dark: lin('#0c1a0e'), leaf: lin('#2e4a1e'), tip: lin('#4a6a2a') };
    {
      const near = leafyTree({ ...leafLook, cards: 700, cardSize: 0.12, puffs: 12, puffSize: [0.1, 0.16], crown: { y: 0.68, r: 0.5, h: 0.28 }, droop: 0.4, sides: 5, density: 6 });
      const near2 = leafyTree({ ...leafLook, cards: 600, cardSize: 0.13, puffs: 10, puffSize: [0.11, 0.17], crown: { y: 0.72, r: 0.42, h: 0.3 }, droop: 0.2, sides: 5, density: 6 });
      const far = leafyTree({ ...leafLook, cards: 90, cardSize: 0.28, limbs: 4, puffs: 8, puffSize: [0.13, 0.19], sides: 3, density: 5 });
      const spotsA = [];
      const spotsB = [];
      const spotsF = [];
      for (let tries = 0; tries < 20000 && spotsA.length + spotsB.length < 70; tries++) {
        const z = small.range(-110, 95);
        const s = small.sign();
        // most stand back from the water and leave a strip of sky over the stream; a few lean out
        const d = small.next() < 0.25 ? small.range(2.2, 4.5) : small.range(5.5, 18);
        const x = mid(z) + s * (half(z) + d);
        if (spotsA.concat(spotsB).some((o) => Math.hypot(o.x - x, o.z - z) < 5.5)) continue;
        const lean = (0.08 + 0.18 * smoothstep(8, 2, d)) * s;
        const o = { x, z, k: small.range(10, 16), yaw: small.range(-0.5, 0.5), tz: lean * 0.9, tx: small.range(-0.08, 0.08), w: small.range(0.9, 1.2) };
        (small.next() < 0.5 ? spotsA : spotsB).push(o);
      }
      for (let tries = 0; tries < 30000 && spotsF.length < 170; tries++) {
        const z = small.range(-120, 105);
        const s = small.sign();
        const d = small.range(14, 60);
        const x = mid(z) + s * (half(z) + d);
        spotsF.push({ x, z, k: small.range(12, 19), yaw: small.range(-0.5, 0.5), w: small.range(0.8, 1.15) });
      }
      // a dark wall of wood at the far end of the reach, where the stream bends out of sight
      for (let i = 0; i < 40; i++) {
        const z = small.range(-112, -100);
        spotsF.push({ x: mid(z) + small.range(-14, 14), z, k: small.range(13, 18), yaw: small.range(-0.5, 0.5) });
      }
      const leaves = (k) => foliageMaterial(atmo, { shape: 'leaf', cells: 3, base: swayMat(0.012, 1, `creek-tree-${k}`) });
      const leafMat = leaves('near');
      scene.add(plant(near, leafMat, spotsA, groundAt, { rng: small, sink: 0.01 }));
      scene.add(plant(near2, leafMat, spotsB, groundAt, { rng: small, sink: 0.01 }));
      scene.add(plant(far, foliageMaterial(atmo, { shape: 'leaf', cells: 3 }), spotsF, groundAt, { rng: small, sink: 0.01 }));
    }

    // -------------------------------------------------------------- ferns, grass and mossy stones
    {
      const fern = frondPlant({ rng: small, light, dark: lin('#0a160a'), leaf: lin('#2c4a1c'), fronds: 14, rings: 2, width: 0.14, steps: 5, rise: [0.3, 0.8], arch: 1.6 });
      const spots = [];
      for (let tries = 0; tries < 20000 && spots.length < (COARSE ? 170 : 260); tries++) {
        const z = small.range(-90, 75);
        const s = small.sign();
        const d = small.range(0.2, 7);
        const x = mid(z) + s * (half(z) + d);
        if (groundAt(x, z) < 0.02) continue;
        spots.push({ x, z, k: small.range(0.6, 1.25), yaw: small.range(0, 6.28) });
      }
      const ferns = plant(fern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 15, base: swayMat(0.03, 0.8, 'creek-fern') }), spots, groundAt, { rng: small, tilt: 0.15, sink: 0.04 });
      scene.add(ferns);
      unseen.push(ferns);

      const blades = [];
      const green = lin('#3a5a22');
      const dry = lin('#5a5a2e');
      for (let tries = 0; tries < 40000 && blades.length < (COARSE ? 2800 : 4500); tries++) {
        const z = small.range(-70, 60);
        const s = small.sign();
        const d = Math.pow(small.next(), 1.6) * 3.5 - 0.3;
        const x = mid(z) + s * (half(z) + d);
        const y = groundAt(x, z);
        if (y < -0.08) continue;
        const an = small.range(0, 6.283);
        const lean = -s * small.range(0.1, 0.45);
        blades.push({ x, y: y - 0.02, z, seed: small.next(), lx: lean + Math.cos(an) * 0.15, lz: Math.sin(an) * 0.15, h: small.range(0.35, 0.95), w: small.range(0.012, 0.02), c: mix3(green, dry, small.next() * 0.5) });
      }
      const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin('#1a2010', 0.6), sun: light.sun.map((v) => v * 1.4), sky: light.sky.map((v) => v * 1.6), segments: 2, gust: [1, 0.2, 0.06, 0.5], glow: 0.6, facing: 0.6 });
      scene.add(grass.object);
      addUpdater(grass.update);
      unseen.push(grass.object);

      const mossy = { rng: small, noise, light, stone: lin('#5a5a54'), stoneDark: lin('#24241f'), moss: lin('#36522a'), detail: 2, squash: 0.62 };
      const rockA = boulder({ ...mossy, mossFrom: 0.3 });
      const rockB = boulder({ ...mossy, mossFrom: 0.55, squash: 0.5 });
      const rocks = [[], []];
      for (let tries = 0; tries < 8000 && rocks[0].length + rocks[1].length < 110; tries++) {
        const z = small.range(-90, 70);
        const s = small.sign();
        const d = small.range(-1.6, 1.4);
        const x = mid(z) + s * (half(z) + d);
        const k = small.range(0.4, 1.4) * (d < 0 ? 1 : 1.3);
        rocks[small.next() < 0.5 ? 0 : 1].push({ x, z, k, yaw: small.range(0, 6.28), y: groundAt(x, z) - k * 0.12 });
      }
      // stepping stones across the stream somewhere ahead
      const crossZ = small.range(-40, -20);
      for (let i = -3; i <= 3; i++) {
        const x = mid(crossZ) + i * 1.05 + small.range(-0.15, 0.15);
        rocks[0].push({ x, z: crossZ + small.range(-0.3, 0.3), k: small.range(0.75, 0.95), yaw: small.range(0, 6.28), y: -0.18 });
      }
      const rockMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      scene.add(plant(rockA, rockMat, rocks[0], groundAt, { rng: small, tilt: 0.2 }));
      scene.add(plant(rockB, rockMat, rocks[1], groundAt, { rng: small, tilt: 0.2 }));

      // a heron fishing in the shallows, still as a post
      if (small.next() < 0.7) {
        const hz = small.range(-34, -14);
        const hs = small.sign();
        const heron = new THREE.Mesh(heronGeometry(), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo));
        const hx = mid(hz) + hs * (half(hz) - 0.8);
        heron.position.set(hx, Math.max(-0.12, groundAt(hx, hz)) - 0.05, hz);
        heron.rotation.y = hs * 1.2 + small.range(-0.3, 0.3);
        heron.scale.setScalar(1.05);
        heron.material.color.setScalar(lerp(1, 2.2, light.sky[2] * 2));
        scene.add(heron);
      }
    }

    // -------------------------------------------------------------- fireflies
    {
      const list = [];
      const count = Math.round(P.flies * (COARSE ? 0.65 : 1));
      for (let i = 0; i < count; i++) {
        const z = small.range(-95, 75);
        const u = small.next();
        const spread = (small.next() + small.next() + small.next() - 1.5) * 1.4; // gathered over the water
        const x = mid(z) + spread * (half(z) + 2.5);
        const ground = Math.max(groundAt(x, z), 0);
        const y = u < 0.62 ? ground + small.range(0.15, 1.9) : u < 0.9 ? ground + small.range(1.9, 4.5) : ground + small.range(4.5, 11);
        list.push([x, y, z]);
      }
      const flies = fireflies(atmo, small, list, P);
      scene.add(flies.object);
      addUpdater(flies.update);
    }

    // -------------------------------------------------------------- the water
    {
      const size = new THREE.Vector2();
      renderer.getDrawingBufferSize(size);
      const water = new Reflector(new THREE.PlaneGeometry(span, span), {
        shader: CreekShader,
        textureWidth: Math.max(256, Math.floor(size.x * 0.42)),
        textureHeight: Math.max(256, Math.floor(size.y * 0.42)),
        color: 0x000000,
        clipBias: 0.002,
      });
      const mirror = water.onBeforeRender;
      water.onBeforeRender = function (...args) {
        for (const o of unseen) o.visible = false;
        mirror.apply(this, args);
        for (const o of unseen) o.visible = true;
      };
      for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
      water.material.uniforms.color.value = new THREE.Color(...lin(P.water, 0.6));
      water.rotation.x = -Math.PI / 2;
      water.position.set(0, 0, -10);
      scene.add(water);
    }

    // -------------------------------------------------------------- camera: a slow glide along the stream
    const reach = rng.range(28, 40);
    const phase = rng.range(0, Math.PI * 2);
    return {
      post: {
        exposure: P.exposure,
        bloom: P.bloom,
        vignette: 0.48,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const z = 15 + Math.sin(t * 0.0055 + phase) * reach - reach * 0.3;
        const x = mid(z) + 0.35 * Math.sin(t * 0.031);
        pos.set(x, lerp(0.95, 1.1, narrow) + 0.05 * Math.sin(t * 0.23), z);
        const ahead = z - 22;
        target.set(lerp(mid(ahead), x, 0.35) + Math.sin(t * 0.017) * 1.5, lerp(1.9, 3.2, narrow), ahead);
      },
    };
  },
};
