import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { addTreeRim, pineGeometry, scatterTrees } from '../trees.js';
import { createParticles } from '../particles.js';
import { addSnowDetail } from '../snow.js';
import { DEG, clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Standing on a frozen lake. One unit is about forty centimetres. The ice is a single flat sheet: its
// shader bends the line of sight into it and looks for frozen bubbles on a dozen levels and for the
// upright planes of the cracks, so everything inside slides past everything else as you move.

const MOODS = {
  dawn: {
    sun: [146, 9], sunCol: ['#ff9f86', 1.0], light: 2.4, amb: ['#80a6f4', 0.52],
    zenith: ['#1f58b4', 0.72], horizon: ['#f2bccb', 0.9], ground: '#141c34', curve: 0.45, glow: [0.1, 6, 0, 0.6], hglow: 0.05,
    clouds: { cover: 0.4, scale: 0.9, lit: ['#ffc0b4', 1.0], shade: ['#6c74b4', 0.8], opacity: 0.8, height: 0.18, wind: [0.0014, 0.0005] },
    fog: { density: 0.00016, falloff: 0.003, base: 0, tint: ['#98a8e0', 0.6] },
    ice: ['#02101f', '#0c5c8c', '#4cc4dc'], bubble: ['#dcecff', 1.0], stars: 0,
    post: { exposure: 1.05, bloom: [0.22, 0.6, 0.95], vignette: 0.36, grade: { contrast: 1.08, saturation: 1.12, lift: '#04070f' } },
  },
  noon: {
    sun: [-78, 26], sunCol: ['#fff0d8', 1.0], light: 1.75, amb: ['#7fb4ff', 0.5],
    zenith: ['#0d4fb4', 0.8], horizon: ['#bfe0f6', 1.0], ground: '#122438', curve: 0.5, glow: [0.35, 12, 30, 0.6], hglow: 0.1,
    clouds: { cover: 0.34, scale: 1.2, lit: ['#ffffff', 1.2], shade: ['#8fa6cc', 0.9], opacity: 0.9, height: 0.16, wind: [0.002, 0.0008] },
    fog: { density: 0.00009, falloff: 0.003, base: 0, tint: ['#b8d8f4', 0.4] },
    ice: ['#021a2c', '#0a7ca4', '#6ee6e2'], bubble: ['#f2faff', 1.1], stars: 0,
    post: { exposure: 0.95, bloom: [0.2, 0.5, 1.0], vignette: 0.32, grade: { contrast: 1.08, saturation: 1.1, lift: '#04080e' } },
  },
  gold: {
    sun: [-14, 6.5], sunCol: ['#ffa858', 1.0], light: 2.6, amb: ['#8a94c4', 0.52],
    zenith: ['#3c5a9c', 0.65], horizon: ['#ffae68', 0.85], ground: '#1a1a28', curve: 0.6, glow: [0.7, 10, 24, 0.7], hglow: 0.4,
    clouds: { cover: 0.42, scale: 0.9, lit: ['#ffbe88', 1.05], shade: ['#7c6c94', 0.75], opacity: 0.85, height: 0.15, wind: [0.0014, 0.0005] },
    fog: { density: 0.00026, falloff: 0.006, base: 0, tint: ['#f4b088', 0.35] },
    ice: ['#04101c', '#1c5c80', '#5cc0c8'], bubble: ['#fff0e0', 1.0], stars: 0,
    post: { exposure: 0.95, bloom: [0.35, 0.6, 0.95], godRays: { strength: 0.22, threshold: 1.5, tint: '#ffbe84' }, vignette: 0.36, grade: { contrast: 1.07, saturation: 1.1, lift: '#06070e' } },
  },
  aurora: {
    sun: [-70, 34], sunCol: ['#a8c8ff', 0.0], light: 0.6, amb: ['#3c8494', 0.38],
    zenith: ['#050d26', 0.8], horizon: ['#16405a', 0.75], ground: '#040810', curve: 0.6, glow: [0, 8, 0, 0.6], hglow: 0,
    clouds: { cover: 0 }, aurora: { strength: 1.6, low: '#2cff9c', high: '#8a4cff', distance: 4.5 },
    fog: { density: 0.00012, falloff: 0.004, base: 0, tint: ['#1a4a5c', 0.4] },
    ice: ['#010a14', '#0a4c62', '#3ce0b4'], bubble: ['#b8ffe8', 0.95], stars: 1.0, milky: 0.8,
    post: { exposure: 1.25, bloom: [0.45, 0.65, 0.85], vignette: 0.36, grade: { contrast: 1.05, saturation: 1.12, lift: '#02050c' } },
  },
};

const rgb = ([hex, k]) => new THREE.Color(...lin(hex, k));
const CRACKS = 9;
const LEVELS = 11;

const IceShader = {
  name: 'BubbleIce',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTexel: { value: null },
    uLit: { value: null }, uAmb: { value: null }, uIce: { value: null }, uBub: { value: null }, uCrack: { value: null }, uCrack2: { value: null }, uOff: { value: null }, uWind: { value: null }, uSnow: { value: 0 },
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
  fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform vec3 uLit;   // sunlight
    uniform vec3 uAmb;
    uniform vec3 uIce[3];
    uniform vec3 uBub;
    uniform vec4 uCrack[${CRACKS}];  // normal, offset, lean
    uniform vec4 uCrack2[${CRACKS}]; // depth, whiteness, wobble, seed
    uniform vec2 uOff;
    uniform vec2 uWind;
    uniform float uSnow;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    // one level of pancake bubbles: colour strength in x, cover in y
    vec2 pancakes(vec2 q, float size, float turn, float level, float px, float seed) {
      float c = cos(turn), s = sin(turn);
      q = vec2(q.x * c - q.y * s, q.x * s + q.y * c) / size + seed * 17.3;
      vec2 id = floor(q);
      vec2 f = q - id - 0.5;
      float h = dsHash12(id + seed * 31.0);
      // they rise from vents in the lake bed, so they come in fields with clear ice between
      float field = dsNoise(id * size * 0.085 + 7.0 + seed);
      float have = smoothstep(0.38, 0.62, field) * 0.86;
      if (h > have) return vec2(0.0);
      float h2 = fract(h * 57.31), h3 = fract(h * 113.7);
      float first = floor(h2 * h2 * 7.0);
      float many = 3.0 + floor(h3 * 8.0);
      if (level < first || level > first + many) return vec2(0.0);
      float hl = dsHash13(vec3(id, level + seed * 9.0));
      if (hl < 0.12) return vec2(0.0);
      float r = (0.13 + 0.25 * fract(h * 331.0)) * (0.5 + 0.5 * fract(hl * 23.0));
      vec2 o = (0.5 - r) * 0.9 * (vec2(h2, h3) * 2.0 - 1.0) + 0.05 * r * (vec2(hl, fract(hl * 7.0)) - 0.5);
      vec2 d = f - o;
      float a = max(length(d), 1e-4);
      vec2 u = d / a;
      // a few smaller blisters fuse into its edge
      float rr = r * (1.0 + 0.09 * sin(u.x * 4.0 + hl * 40.0) * sin(u.y * 5.0 + hl * 70.0) + 0.035 * sin(u.x * 3.0 - u.y * 9.0 + hl * 20.0));
      float w = px / size;
      float cover = clamp(0.5 + (rr - a) / max(w, 1e-4), 0.0, 1.0);
      if (cover <= 0.0) return vec2(0.0);
      float e = a / max(rr, 1e-4);
      // milky, with a bright bevel towards the light and concentric frost inside
      float rim = smoothstep(0.62, 0.98, e);
      float bevel = 0.5 + 0.5 * dot(u, uSunDir.xz) / max(length(uSunDir.xz), 0.05);
      float frost = 0.5 + 0.5 * sin(e * (9.0 + 14.0 * fract(hl * 91.0)) + hl * 30.0);
      float lum = 0.74 + 0.12 * frost * (1.0 - smoothstep(0.1, 0.5, w / max(r, 1e-3))) + rim * mix(-0.08, 0.6, bevel);
      return vec2(lum, cover * mix(0.8, 0.97, rim));
    }

    float snowField(vec2 p) {
      vec2 w = uWind, s = vec2(-uWind.y, uWind.x);
      vec2 q = vec2(dot(p, w), dot(p, s));
      float broad = dsNoise(q * vec2(0.016, 0.045) + uOff);
      float tongues = dsNoise(q * vec2(0.055, 0.32) + 5.0 + 0.8 * dsNoise(q * 0.13));
      float fine = dsNoise(q * vec2(0.5, 2.1));
      float grain = dsNoise(q * vec2(2.4, 7.0));
      return broad * 0.55 + tongues * 0.33 + fine * 0.09 + grain * 0.05;
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = max(length(vViewPos), 1e-3);
      vec3 rd = normalize(vWorld - cameraPosition);
      vec2 fw2 = max(abs(dFdx(p)), abs(dFdy(p)));
      float px = clamp(max(length(dFdx(p)), length(dFdy(p)) * 0.6), 1e-4, 50.0);
      float near = 1.0 - smoothstep(0.12, 0.7, px);

      // the skin of the ice: faint swells, scratches and frost
      vec2 tilt = 0.02 * (vec2(dsNoise(p * 0.35), dsNoise(p * 0.35 + 9.0)) - 0.5) + 0.02 * near * (vec2(dsNoise(p * 2.7), dsNoise(p * 2.7 + 19.0)) - 0.5);
      vec3 n = normalize(vec3(tilt.x, 1.0, tilt.y));

      // into the ice
      vec3 r = refract(rd, n, 1.0 / 1.31);
      vec2 k = r.xz / max(-r.y, 0.2); // sideways drift per unit of depth
      vec3 deep = uIce[0], mid = uIce[1], pale = uIce[2];
      float murk = dsNoise((p + k * 3.0) * 0.045 + uOff) * 0.65 + dsNoise((p + k * 2.0) * 0.16) * 0.35;
      vec3 light = uLit * (0.18 + 0.82 * max(uSunDir.y, 0.0)) + uAmb;
      vec3 back = mix(deep, mid, smoothstep(0.3, 0.8, murk) * 0.55) * light;

      vec3 acc = vec3(0.0);
      float thr = 1.0;
      float farIce = smoothstep(60.0, 140.0, dist);
      if (farIce < 1.0) for (int i = 0; i < ${LEVELS}; i++) {
        float fi = float(i);
        float d = 0.05 + fi * 0.34 + fi * fi * 0.022;
        vec2 q = p + k * d + uOff * 11.0;
        vec2 a = pancakes(q, 2.5, 0.35, fi, px, 1.0);
        vec2 b = pancakes(q, 1.25, 1.2, fi, px, 2.0);
        vec2 c = a.y > b.y ? a : b;
        // strings of pin-prick bubbles between the big ones
        if (i < 6 && near > 0.0) {
          vec2 g = q * 4.6 + fi * 3.7;
          vec2 id = floor(g);
          float h = dsHash12(id + fi * 13.0);
          float have = step(0.86, h) * smoothstep(0.42, 0.62, dsNoise(q * 0.3 + 30.0));
          vec2 o = fract(g) - 0.5 - 0.28 * vec2(cos(h * 80.0), sin(h * 80.0));
          float rr = 0.05 + 0.12 * fract(h * 77.0);
          float cv = clamp(0.5 + (rr - length(o)) / max(px * 4.6, 1e-3), 0.0, 1.0) * have * near;
          if (cv > c.y) c = vec2(0.95, cv * 0.9);
        }
        if (c.y > 0.0) {
          vec3 dim = exp(-max(d - 0.25, 0.0) * vec3(0.66, 0.27, 0.17));
          vec3 col = uBub * light * c.x * dim + mid * light * 0.35 * (1.0 - dim);
          acc += thr * c.y * col;
          thr *= 1.0 - c.y;
        }
        if (thr < 0.04) break;
      }

      // cracks: thin on the surface, and hanging below it as pale, feathered curtains
      vec3 veil = vec3(0.0);
      float line = 0.0;
      for (int i = 0; i < ${CRACKS}; i++) {
        vec4 A = uCrack[i], B = uCrack2[i];
        vec2 m = A.xy, tn = vec2(-A.y, A.x);
        float al = dot(p, tn);
        float bend = B.z * (dsNoise(vec2(al * 0.045, B.w)) - 0.5) + B.z * 0.2 * (dsNoise(vec2(al * 0.24, B.w + 5.0)) - 0.5) + 0.16 * (abs(fract(al * 0.31 + B.w) - 0.5) + abs(fract(al * 0.83 + B.w * 3.0) - 0.5) * 0.5 - 0.37) + 0.05 * (dsNoise(vec2(al * 3.1, B.w)) - 0.5);
        float s = dot(p, m) - A.z - bend;
        float thick = 0.012 + 0.05 * B.y * smoothstep(0.35, 0.9, dsNoise(vec2(al * 0.9, B.w + 9.0)));
        line = max(line, clamp(0.5 + (thick - abs(s)) / max(px, 1e-3), 0.0, 1.0) * min(thick / max(px * 0.35, 1e-3), 1.0) * (0.55 + 0.45 * B.y));
        float per = dot(k, m) - A.w; // how fast the sight line closes on the plane as it goes down
        float hit = -s / (abs(per) < 1e-3 ? 1e-3 : per);
        float bottom = B.x * (0.7 + 0.6 * dsNoise(vec2(al * 0.12, B.w + 2.0)));
        if (hit > 0.0 && hit < bottom && farIce < 1.0) {
          vec2 q = p + k * hit;
          float u = dot(q, tn);
          float f = hit / bottom;
          // conchoidal fans and vertical feathering across the broken face
          float fan = dsNoise(vec2(u * 0.55 + B.w * 7.0, hit * 0.8)) * 0.6 + dsNoise(vec2(u * 2.6 + hit * 1.6, hit * 0.6 + B.w)) * 0.4;
          float ribs = 0.5 + 0.5 * sin(hit * 7.0 + 5.0 * dsNoise(vec2(u * 0.4, B.w)) + u * 0.8);
          float a = (0.2 + 1.0 * smoothstep(0.35, 0.8, fan) + 0.2 * ribs) * (1.0 - f) * B.y * (1.0 - smoothstep(0.4, 2.5, px));
          vec3 dim = exp(-hit * vec3(0.55, 0.2, 0.13));
          veil += (1.0 - min(veil.b, 1.0)) * mix(pale, vec3(1.0), 0.45) * light * dim * a * 0.75;
        }
      }
      // a web of hairline cracks
      {
        vec2 q = p * 0.13 + uOff + 0.6 * vec2(dsNoise(p * 0.11), dsNoise(p * 0.11 + 7.0));
        vec2 i = floor(q), f = fract(q);
        float d1 = 9.0, d2 = 9.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(float(x), float(y));
          float h = dsHash12(i + g + 3.0);
          float d = length(g + 0.5 + 0.42 * sin(6.2831 * vec2(h, fract(h * 47.0))) - f);
          if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d);
        }
        float e = (d2 - d1) / 0.13;
        float w = 0.02 + 0.045 * smoothstep(0.5, 0.8, dsNoise(p * 0.3));
        line = max(line, clamp(0.5 + (w - e) / max(px * 1.6, 1e-3), 0.0, 1.0) * min(w / max(px, 1e-3), 1.0) * 0.6 * smoothstep(0.35, 0.6, dsNoise(p * 0.05 + 3.0)));
      }
      vec3 col = acc + back * thr + veil * (0.35 + 0.65 * thr);
      col = mix(col, (mix(mid, vec3(0.7, 0.8, 0.9), 0.3)) * light * 0.35, farIce * 0.6);

      // the mirror on top
      vec2 st = vUv.xy / max(vUv.w, 1e-4) + tilt * vec2(0.5, 1.2);
      vec3 refl = texture2D(tDiffuse, st).rgb * 0.28;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.8, 2.0)).rgb * 0.2;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.8, -2.0)).rgb * 0.2;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.6, 5.0)).rgb * 0.16;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.6, -5.0)).rgb * 0.16;
      float ndv = clamp(-rd.y, 0.0, 1.0);
      float F = 0.025 + 0.9 * pow(1.0 - ndv, 4.6);
      col = mix(col, max(refl, 0.0), F);
      vec3 R = reflect(rd, n);
      col += uLit * pow(max(dot(R, uSunDir), 0.0), 1800.0) * 1.2;
      col = mix(col, vec3(0.86, 0.93, 1.0) * light * 0.8, line * 0.85);

      // wind-blown snow: thin tongues, blue in their own shade
      float sn = snowField(p) - 0.17 * exp(-dist * dist / 1100.0);
      float lim = 1.0 - uSnow;
      float cover = smoothstep(lim, lim + 0.045 + 0.02 * min(px, 3.0), sn);
      float film = smoothstep(lim - 0.1, lim + 0.04, sn) * 0.22 * (0.4 + 0.6 * dsNoise(p * 5.0));
      vec2 L2 = uSunDir.xz / max(length(uSunDir.xz), 0.05);
      float rise = (snowField(p) - snowField(p + L2 * 0.35)) * 6.0;
      float lit = clamp(0.35 + rise + uSunDir.y, 0.0, 1.3);
      vec3 snow = vec3(0.88, 0.92, 1.0) * (uLit * lit * 0.62 + uAmb * 1.05) * (0.86 + 0.2 * dsNoise(p * 9.0) * near);
      float g = dsHash12(floor(p * 26.0));
      snow += uLit * step(0.993, g) * near * pow(0.5 + 0.5 * sin(g * 900.0 + cameraPosition.x * 5.0 + uTime), 10.0) * 2.0;
      col = mix(col, snow, max(cover, film));
      // loose snow smoking along the surface
      vec2 q = vec2(dot(p, uWind), dot(p, vec2(-uWind.y, uWind.x)));
      float smoke = dsNoise(q * vec2(0.09, 1.3) - vec2(uTime * 0.55, 0.0)) * (0.35 + 0.65 * dsNoise(q * vec2(0.25, 4.5) - vec2(uTime * 1.2, 3.0))) * 1.15;
      col = mix(col, vec3(0.9, 0.95, 1.0) * (uLit * 0.4 + uAmb), smoothstep(0.36, 0.75, smoke) * (0.05 + 0.2 * smoothstep(18.0, 60.0, dist)));

      gl_FragColor = vec4(atmoFog(max(col, 0.0), vViewPos), 1.0);
    }`,
};

export default {
  id: 'bubble-ice',
  title: 'Bubble Ice',
  subtitle: 'White bubbles frozen in stacks beneath a mountain lake',
  swatch: ['#0c5c8c', '#ffb8c0'],
  seed: 8,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['dawn', 'noon', 'gold', 'aurora']);
    const M = MOODS[name];
    const lite = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const sunDir = sunDirection(...M.sun);
    const ox = rng.range(0, 900);
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.curve, sunDir, sunColor: M.sunCol, glow: M.glow, horizonGlow: M.hglow,
      fog: M.fog, clouds: M.clouds, stars: M.stars, milkyWay: M.milky ?? 0, ...(M.aurora ? { aurora: M.aurora } : {}),
    });

    // ---- the ring of peaks: high on both sides, with a gap where the light comes through
    const gapAt = (name === 'gold' ? -14 : name === 'noon' ? -30 : rng.range(-16, -6)) * DEG;
    const height = (x, z) => {
      const d = Math.hypot(x, z), a = Math.atan2(x, -z);
      const shore = 1080 + 190 * noise.noise(a * 2.1 + ox, 4) + 60 * noise.noise(a * 7, ox);
      const up = smoothstep(shore, shore + 1500, d);
      const gap = 1 - 0.72 * Math.exp(-(((a - gapAt) / 0.17) ** 2));
      const r = ridged2(noise, x / 1150 + ox, z / 1150, 6);
      const mass = 0.62 + 0.38 * fbm2(noise, x / 1700 + 9, z / 1700 + ox, 2);
      const peaks = 860 * up * gap * mass * (0.32 + 0.78 * Math.pow(r, 1.15));
      const foot = 26 * smoothstep(shore - 10, shore + 240, d) + 14 * noise.noise(x / 130, z / 130) * smoothstep(shore, shore + 200, d);
      return peaks + foot - 7 * (1 - smoothstep(shore - 60, shore + 20, d));
    };
    const sun = lin(M.sunCol[0], M.light), sky = lin(M.amb[0], M.amb[1] * 1.05);
    const snow = [0.84, 0.88, 0.95], rock = lin('#3b3f49');
    const terrain = buildTerrain({
      atmo, size: 5600, segments: lite ? 190 : 250, center: [0, -2500], height,
      erode: { passes: 24, talus: 1.5 },
      albedo: (x, z, h, nx, ny) => {
        const j = noise.noise(x / 60, z / 60) * 0.07 + noise.noise(x / 210, z / 210) * 0.05;
        return mix3(rock, snow, smoothstep(0.6, 0.73, ny + j));
      },
      sunDir, sun, sky, ground: lin(M.ground, 0.5), shadowSoftness: 12, shadowReach: 0.4, aoStrength: 0.006, aoRadius: 4,
    });
    addSnowDetail(terrain.mesh.material, { windAngle: 0.6, relief: 1 });
    scene.add(terrain.mesh);

    const treeLight = { sunDir, sun: lin(M.sunCol[0], M.light * 0.7), sky: lin(M.amb[0], M.amb[1] * 1.1), ground: lin(M.ground, 0.5) };
    const pine = pineGeometry({ rng, leafDark: lin('#14281f'), leafLight: lin('#35563f'), trunk: lin('#2a2019'), snow: lin('#e6eefa', 0.75), light: treeLight, layers: 5, segments: 5, slim: 0.72 });
    const woods = scatterTrees({
      atmo, geometry: pine, count: lite ? 520 : 1000, rng, area: [-1900, 1900, -2300, -700], heightAt: terrain.heightAt,
      accept: (x, z) => {
        const h = terrain.heightAt(x, z);
        return h > 3 && h < 190 && terrain.normalAt(x, z)[1] > 0.72 && noise.noise(x / 190 + ox, z / 190) > -0.05 && rng.next() < 1.2 - h / 190;
      },
      minScale: 17, maxScale: 34, shade: (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z),
    });
    scene.add(addTreeRim(woods, lin(M.sunCol[0], M.light * 0.35)));

    // ---- the ice
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const texW = Math.max(256, Math.floor(size.x * 0.4)), texH = Math.max(256, Math.floor(size.y * 0.4));
    const ice = new Reflector(new THREE.PlaneGeometry(4200, 4200), { shader: IceShader, textureWidth: texW, textureHeight: texH, color: 0x000000, clipBias: 0.001, multisample: 0 });
    const u = ice.material.uniforms;
    for (const key in atmo.uniforms) u[key] = atmo.uniforms[key];
    u.uTexel.value = new THREE.Vector2(1 / texW, 1 / texH);
    u.uLit.value = rgb([M.sunCol[0], M.light]);
    u.uAmb.value = rgb(M.amb);
    u.uIce.value = M.ice.map((c) => new THREE.Color(...lin(c)));
    u.uBub.value = rgb(M.bubble);
    u.uOff.value = new THREE.Vector2(rng.range(0, 60), rng.range(0, 60));
    u.uWind.value = new THREE.Vector2(Math.cos(0.32), Math.sin(0.32));
    u.uSnow.value = 0.37;
    // two or three great fractures run away from your feet; the rest cross them
    const plan = [[-0.42, -2.6, 1], [0.2, 5.4, 1], [1.25, -7.5, 0.8], [1.62, -15, 0.9], [-1.0, 9, 0.6], [0.75, -14, 0.7], [1.42, -27, 0.8], [-0.12, 17, 0.7], [-0.7, -19, 0.6]];
    u.uCrack.value = [];
    u.uCrack2.value = [];
    for (const [turn, off, white] of plan) {
      const a = turn + rng.range(-0.12, 0.12); // 0 = straight ahead
      u.uCrack.value.push(new THREE.Vector4(Math.cos(a), Math.sin(a), off + rng.range(-1, 1), rng.sign() * rng.range(0.15, 0.6)));
      u.uCrack2.value.push(new THREE.Vector4(rng.range(2.4, 4.6), white, rng.range(2, 5), rng.range(0, 50)));
    }
    ice.rotation.x = -Math.PI / 2;
    ice.position.z = -1200;
    scene.add(ice);

    // snow grains running before the wind
    const drift = createParticles({ rng, count: lite ? 260 : 520, box: [70, 7, 60], color: [M.stars ? '#9fd8d0' : '#ffffff', M.stars ? 0.5 : 0.9], size: 0.045, velocity: [4.2, -0.12, 1.4], sway: 0.35, additive: false, opacity: 0.75 });
    scene.add(drift.object);
    addUpdater(drift.update);

    return {
      post: M.post,
      cameraAt(t, pos, target) {
        const tall = smoothstep(1.3, 0.6, camera.aspect);
        const x = Math.sin(t * 0.045) * 7;
        const z = Math.sin(t * 0.027 + 0.6) * 5;
        pos.set(x, lerp(4.3, 5.2, tall) + Math.sin(t * 0.05) * 0.4, z);
        target.set(x * 0.7 + Math.sin(t * 0.021) * 2.5 - lerp(1, 2.5, tall), lerp(1.5, 0.6, tall), z - 19);
      },
    };
  },
};
