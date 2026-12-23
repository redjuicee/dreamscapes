import * as THREE from 'three';
import { ATMO_GLSL, FOG_LINE, NOISE_GLSL } from '../atmosphere.js';
import { boulder, createStalks, firTree, foliageMaterial, frondPlant, plant, withSurface } from '../flora.js';
import { withSway } from '../natureKit.js';
import { createParticles } from '../particles.js';
import { clamp, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// High in a fir forest in winter, where orange butterflies come to sleep by the million. They hang
// in bunches from every bough and cover the trunks like shingles; where the sun gets through to
// them they wake, open and take off.

const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const MOODS = {
  // the sun has found the glade: gold shafts, blue-green shade, the air full of wings
  sunburst: {
    az: [-15, -11], el: [25, 28], zenith: '#8fb6d8', horizon: '#ffe3ae', ground: '#26301e', sun: '#ffd488', sunK: 4.6, sky: '#8fb0b4', skyK: 0.5,
    fog: [0.0105, 0.03, '#a9c2ac', 0.6], beam: 0.055, gap: 0.5, moss: ['#2c3e12', '#7c9a2c'], litter: '#6a4a2a', leaf: ['#1c3018', '#4f7634', '#9ab450'], wing: 1, flying: 1,
    exposure: 0.92, bloom: [0.28, 0.5, 1.7], god: [0.3, 3.0], grade: { contrast: 1.12, saturation: 1.12, lift: '#04100e', gain: '#fffaf0' },
  },
  // cloud among the trees: pale, hushed, only a few on the wing
  cloud: {
    az: [-9, -5], el: [30, 34], zenith: '#c4d6de', horizon: '#dfe8e6', ground: '#2a3634', sun: '#f4f0d8', sunK: 2.6, sky: '#a9c0c8', skyK: 0.72,
    fog: [0.0165, 0.02, '#a4bec6', 0.65], beam: 0.05, gap: 0.46, moss: ['#26402a', '#6f9448'], litter: '#54483c', leaf: ['#1c3430', '#3f6a54', '#7fa684'], wing: 1.25, flying: 0.45,
    exposure: 0.9, bloom: [0.25, 0.6, 1.6], god: [0.2, 2.4], grade: { contrast: 1.2, saturation: 1.2, lift: '#06141a', gain: '#fffef6' },
  },
  // the last hour: copper light straight through the trunks
  amber: {
    az: [-19, -15], el: [11, 13], zenith: '#5a6ca8', horizon: '#ffb878', ground: '#30201a', sun: '#ffa858', sunK: 5.2, sky: '#7a92d0', skyK: 0.62,
    fog: [0.0115, 0.03, '#8c80a4', 0.62], beam: 0.045, gap: 0.47, moss: ['#2a3a12', '#74862a'], litter: '#64432c', leaf: ['#1a2a18', '#46642e', '#98a044'], wing: 0.95, flying: 0.9,
    exposure: 0.88, bloom: [0.3, 0.5, 1.8], god: [0.3, 3.2], grade: { contrast: 1.12, saturation: 1.08, lift: '#0a0c22', gain: '#fffaf2' },
  },
  // a night of snow, then a blue morning: orange against white
  snow: {
    az: [-16, -12], el: [23, 26], zenith: '#5f96d8', horizon: '#eaf0f6', ground: '#6a7c98', sun: '#ffe6bc', sunK: 3.6, sky: '#8fb4ea', skyK: 0.66,
    fog: [0.01, 0.03, '#a8c0e0', 0.65], beam: 0.035, gap: 0.47, moss: ['#c4d2e6', '#f4f8ff'], litter: '#a9b8d0', leaf: ['#1a3230', '#3f665a', '#8fb0a4'], snow: '#eef4ff', wing: 1.1, flying: 0.8,
    exposure: 0.8, bloom: [0.22, 0.5, 2.0], god: [0.28, 3.2], grade: { contrast: 1.12, saturation: 1.14, lift: '#081226' },
  },
};

// Everything in the glade shares one pattern of sun through the canopy: q runs across the beams,
// so a patch of light on the moss lines up with the shaft that lands there.
const LIGHT_GLSL = /* glsl */ `
  uniform vec3 uE1;
  uniform vec3 uE2;
  uniform float uGap;
  uniform vec3 uSunLight;
  uniform vec3 uSkyLight;
  float sunThrough(vec3 p) {
    vec2 q = vec2(dot(p, uE1), dot(p, uE2));
    q += 0.1 * sin(vec2(uTime * 0.31, uTime * 0.23) + q.yx * 1.1);
    float n = dsNoise(q * vec2(0.6, 0.2)) * 0.62 + dsNoise(q * vec2(1.9, 0.75) + 7.0) * 0.38;
    return smoothstep(uGap, uGap + 0.17, n);
  }
`;

// One wing: v.x runs from the body (0) to the tip (1), v.y from the tail edge to the leading edge.
const WING_GLSL = /* glsl */ `
  float oval(vec2 p, vec2 c, vec2 r, float a) {
    vec2 d = p - c;
    d = vec2(cos(a) * d.x + sin(a) * d.y, -sin(a) * d.x + cos(a) * d.y) / r;
    return (1.0 - length(d)) * min(r.x, r.y);
  }
  // returns colour, and how far inside the wing we are
  vec4 wing(vec2 v, float under, float seed) {
    float fore = oval(v, vec2(0.5, 0.4), vec2(0.58, 0.27), 0.62);
    float hind = oval(v, vec2(0.36, -0.36), vec2(0.4, 0.37), -0.5);
    float s = max(fore, hind);
    float px = max(length(fwidth(v)), 1e-4);
    vec2 o = v - vec2(-0.1, 0.06);
    float a = atan(o.y, max(o.x, 1e-3));
    float r = length(o);
    float vein = abs(fract(a * 3.1 + 0.25) - 0.5) * r * 0.62;
    float sharp = 1.0 - smoothstep(0.05, 0.16, px);
    vec3 orange = mix(vec3(0.92, 0.17, 0.004), vec3(0.96, 0.29, 0.012), smoothstep(0.1, 0.8, r) + (seed - 0.5) * 0.5);
    vec3 pale = mix(vec3(0.88, 0.2, 0.012), vec3(0.9, 0.29, 0.035), step(v.y, 0.02));
    vec3 c = mix(orange, pale, under);
    c = mix(c, vec3(0.025, 0.014, 0.01), (1.0 - smoothstep(0.012, 0.03, vein)) * 0.92 * sharp);
    c = mix(c, vec3(0.03, 0.018, 0.012), 0.12 * (1.0 - sharp));
    float rim = 1.0 - smoothstep(0.075, 0.105, s);
    vec3 band = vec3(0.03, 0.018, 0.014);
    float dots = length(vec2((fract(a * 5.6) - 0.5) * r * 0.24, s - 0.045));
    band = mix(band, vec3(0.95, 0.92, 0.85), (1.0 - smoothstep(0.016, 0.03, dots)) * sharp + 0.05 * (1.0 - sharp));
    c = mix(c, band, rim);
    c = mix(c, vec3(0.03, 0.02, 0.015), 1.0 - smoothstep(0.03, 0.06, v.x));
    return vec4(c, s / px);
  }
`;

export default {
  id: 'monarch-grove',
  title: 'Monarch Grove',
  subtitle: 'Orange butterflies waking in the winter sun of a high fir forest',
  swatch: ['#e8791e', '#3c5a3a'],
  seed: 2,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const M = MOODS[rng.pick(['sunburst', 'cloud', 'amber', 'snow'])];
    const L = sunDirection(rng.range(...M.az), rng.range(...M.el));
    const e1 = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), L).normalize();
    const e2 = new THREE.Vector3().crossVectors(L, e1).normalize();
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: 0.9, sunDir: L, sunColor: [M.sun, 1], glow: [0.7, 9, 22, 1.1], horizonGlow: 0.2,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]], noise: [0.25, 0.06, 0.03, 0.01] },
    });
    const shared = {
      uE1: { value: e1 }, uE2: { value: e2 }, uGap: { value: M.gap },
      uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(M.sky, M.skyK)) },
    };
    const soft = { sunDir: L, sun: lin(M.sun, 0.35), sky: lin(M.sky, M.skyK * 1.2), ground: lin(M.ground, 0.4) };

    // ------------------------------------------------------------------------------- the ground
    const rx = rng.range(0, 40);
    const bed = (z) => 0.9 * Math.sin(z * 0.17 + 0.6) - 0.9;
    const height = (x, z) => {
      const d = Math.abs(x - bed(z));
      const bank = 2.6 * smoothstep(1.2, 13, d) + 9 * smoothstep(12, 60, d);
      const lumps = 0.16 * noise.noise(x * 0.35 + rx, z * 0.35) + 0.4 * noise.noise(x * 0.09, z * 0.09 + rx) * smoothstep(1, 6, d);
      return bank + lumps * smoothstep(0.3, 2, d) - 0.3 * (1 - smoothstep(0.35, 1.25, d)) + Math.max(0, -z - 6) * 0.045;
    };
    {
      const A = 150, R = 150;
      const pos = [], nor = [], idx = [];
      for (let j = 0; j <= R; j++) {
        const r = 0.6 + 190 * Math.pow(j / R, 2.6);
        for (let i = 0; i <= A; i++) {
          const a = lerp(-1.35, 1.35, i / A);
          const x = Math.sin(a) * r, z = 4 - Math.cos(a) * r, e = 0.08 + r * 0.01;
          pos.push(x, height(x, z), z);
          const nx = height(x - e, z) - height(x + e, z), nz = height(x, z - e) - height(x, z + e), l = Math.hypot(nx, 2 * e, nz);
          nor.push(nx / l, (2 * e) / l, nz / l);
          if (j < R && i < A) { const k = j * (A + 1) + i; idx.push(k, k + 1, k + A + 1, k + 1, k + A + 2, k + A + 1); }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setIndex(idx);
      const floor = new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'GroveFloor',
        uniforms: { ...atmo.uniforms, ...shared, uMossA: { value: new THREE.Color(...lin(M.moss[0])) }, uMossB: { value: new THREE.Color(...lin(M.moss[1])) }, uLitter: { value: new THREE.Color(...lin(M.litter)) }, uSnow: { value: M.snow ? 1 : 0 } },
        vertexShader: `varying vec3 vW; varying vec3 vN; varying vec3 vView;
          void main() { vW = position; vN = normal; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
          uniform vec3 uMossA; uniform vec3 uMossB; uniform vec3 uLitter; uniform float uSnow;
          varying vec3 vW; varying vec3 vN; varying vec3 vView;
          float bump(vec2 p) { return dsNoise(p * 2.3) * 0.5 + dsNoise(p * 6.1) * 0.3 + dsNoise(p * 17.0) * 0.2; }
          void main() {
            vec2 p = vW.xz;
            float px = max(length(fwidth(p)), 1e-4);
            float near = 1.0 - smoothstep(0.02, 0.12, px);
            float b = bump(p);
            vec2 g = vec2(bump(p + vec2(0.04, 0.0)) - b, bump(p + vec2(0.0, 0.04)) - b) * near;
            vec3 N = normalize(vN - vec3(g.x, 0.0, g.y) * mix(5.0, 2.2, uSnow));
            float cover = smoothstep(0.3, 0.62, dsNoise(p * 0.45 + 3.0) * 0.6 + b * 0.4);
            vec3 moss = mix(uMossA, uMossB, smoothstep(0.25, 0.75, b)) * (0.75 + 0.5 * dsNoise(p * 31.0) * near + 0.25 * (1.0 - near));
            // brown needles: short strokes lying every way
            float ndl = dsNoise(vec2(dot(p, vec2(0.8, 0.6)) * 60.0, dot(p, vec2(-0.6, 0.8)) * 9.0)) * 0.5 + dsNoise(vec2(dot(p, vec2(0.5, -0.86)) * 55.0, dot(p, vec2(0.86, 0.5)) * 8.0)) * 0.5;
            vec3 litter = uLitter * mix(0.8, 0.35 + 0.95 * ndl, near);
            vec3 alb = mix(litter, moss, cover);
            float sun = sunThrough(vW) * (0.45 + 0.75 * smoothstep(0.3, 0.6, dsNoise(vec2(dot(vW, uE1), dot(vW, uE2)) * vec2(3.4, 2.4))));
            float d = max(dot(N, uSunDir), 0.0);
            vec3 col = alb * (uSunLight * sun * (d * 1.15 + 0.12) + uSkyLight * (0.35 + 0.65 * N.y) * (0.55 + 0.6 * b));
            col += uSunLight * uSnow * sun * step(0.985, dsHash12(floor(p * 60.0))) * near * 0.8;
            gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
          }`,
      }));
      floor.frustumCulled = false;
      scene.add(floor);
    }

    // ------------------------------------------------------------------------------- the trunks
    const heroes = [[3.5, -7.6, 0.5, 1], [-4.9, -9.6, 0.46, 0.9], [7.6, -12.6, 0.52, 0.8], [1.3, -17.5, 0.5, 0.8], [-9.6, -13.5, 0.5, 0.6], [-3.9, -20.5, 0.46, 0.7], [6.0, -22, 0.5, 0.6], [-7.0, -4.2, 0.55, 0.5]];
    const trees = heroes.map(([x, z, r, full]) => ({ x, z, r, full, near: true }));
    for (let tries = 0; tries < 6000 && trees.length < 130; tries++) {
      const a = rng.range(-1.0, 1.0), r = 17 + 80 * Math.pow(rng.next(), 1.2);
      const x = Math.sin(a) * r, z = -Math.cos(a) * r;
      if (Math.abs(x - bed(z)) < 2.4 || Math.abs(Math.atan2(x, -z) - Math.atan2(L.x, -L.z)) * r < 1.6) continue;
      if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 3.4)) continue;
      trees.push({ x, z, r: rng.range(0.32, 0.55), full: 0, near: false });
    }
    for (const t of trees) { t.lx = rng.range(-0.018, 0.018); t.lz = rng.range(-0.018, 0.018); t.h = rng.range(26, 36); t.y = height(t.x, t.z); }
    const trunkR = (t, y) => t.r * (1 - 0.7 * clamp(y / t.h, 0, 1)) + t.r * 0.8 * Math.exp(-Math.max(y, 0) * 2.6);
    {
      const pos = [], nor = [], idx = [];
      for (const t of trees) {
        const S = t.near ? 18 : 8;
        const ys = t.near ? [-0.6, 0, 0.18, 0.4, 0.7, 1.2, 2.5, 5, 9, 14, 21] : [-0.6, 0.3, 1, 8, 20];
        const root = rng.range(0, 6);
        const base = pos.length / 3;
        ys.forEach((y, j) => {
          for (let i = 0; i <= S; i++) {
            const a = (i / S) * 6.28318;
            const flare = 1 + 0.32 * Math.exp(-Math.max(y, 0) * 2.2) * Math.sin(a * 5 + root) + 0.03 * Math.sin(a * 3 + y);
            const r = trunkR(t, y) * flare;
            pos.push(t.x + t.lx * y + Math.cos(a) * r, t.y + y, t.z + t.lz * y + Math.sin(a) * r);
            nor.push(Math.cos(a), 0.1 + 0.5 * Math.exp(-Math.max(y, 0) * 3), Math.sin(a));
            if (j < ys.length - 1 && i < S) { const k = base + j * (S + 1) + i; idx.push(k, k + S + 1, k + 1, k + 1, k + S + 1, k + S + 2); }
          }
        });
      }
      // a fallen giant lying across the left foreground
      const [a, b] = [new THREE.Vector3(-7.5, height(-7.5, -4.8) + 0.42, -4.8), new THREE.Vector3(-1.9, height(-1.9, -6.6) + 0.2, -6.6)];
      const dir = b.clone().sub(a).normalize(), s1 = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize(), s2 = new THREE.Vector3().crossVectors(s1, dir);
      var log = { a, b, r: 0.34, s1, s2 };
      const base = pos.length / 3;
      for (let j = 0; j <= 12; j++) for (let i = 0; i <= 14; i++) {
        const q = (i / 14) * 6.28318, end = j === 12 ? 0.02 : 1;
        const r = log.r * (1.1 - 0.02 * j) * (1 + 0.05 * Math.sin(q * 3 + j) + 0.05 * Math.sin(j * 1.7)) * end;
        const n = s1.clone().multiplyScalar(Math.cos(q)).addScaledVector(s2, Math.sin(q));
        const c = a.clone().lerp(b, Math.min(j, 11) / 11);
        pos.push(c.x + n.x * r, c.y + n.y * r, c.z + n.z * r);
        nor.push(...(j === 12 ? dir : n).toArray());
        if (j < 12 && i < 14) { const k = base + j * 15 + i; idx.push(k, k + 15, k + 1, k + 1, k + 15, k + 16); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setIndex(idx);
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'GroveBark',
        uniforms: { ...atmo.uniforms, ...shared, uMossA: { value: new THREE.Color(...lin(M.moss[0])) }, uMossB: { value: new THREE.Color(...lin(M.moss[1])) }, uSnow: { value: M.snow ? 1 : 0 } },
        vertexShader: `varying vec3 vW; varying vec3 vN; varying vec3 vView;
          void main() { vW = position; vN = normal; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
        side: THREE.DoubleSide,
        fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
          uniform vec3 uMossA; uniform vec3 uMossB; uniform float uSnow;
          varying vec3 vW; varying vec3 vN; varying vec3 vView;
          float plates(vec3 p) {
            float w = dsNoise3(p * vec3(1.3, 0.5, 1.3)) * 1.4;
            float f = dsNoise3(vec3(p.x * 9.0 + w, p.y * 1.5 + w, p.z * 9.0));
            return smoothstep(0.26, 0.6, f) * 0.75 + 0.25 * dsNoise3(p * vec3(26.0, 9.0, 26.0));
          }
          void main() {
            vec3 N = normalize(vN);
            float px = max(length(fwidth(vW)), 1e-4);
            float near = 1.0 - smoothstep(0.03, 0.14, px);
            float b = mix(0.55, plates(vW), near);
            vec3 t = normalize(vec3(-N.z, 1e-3, N.x));
            float bx = near > 0.0 ? plates(vW + t * 0.025) - b : 0.0;
            N = normalize(N - t * bx * 2.2 * near);
            vec3 bark = mix(vec3(0.045, 0.032, 0.026), vec3(0.24, 0.17, 0.125), b);
            bark = mix(bark, vec3(0.3, 0.33, 0.27), 0.45 * smoothstep(0.55, 0.75, dsNoise3(vW * 2.2 + 9.0)) * b);
            float up = smoothstep(0.35, 0.8, vN.y);
            float m = clamp(up + smoothstep(0.42, 0.7, dsNoise3(vW * vec3(1.8, 0.9, 1.8)) + 0.25 * exp(-max(vW.y - 0.3, 0.0) * 0.8) - 0.1) * mix(0.8, 0.25, uSnow), 0.0, 1.0);
            vec3 moss = mix(uMossA, uMossB, dsNoise3(vW * 14.0));
            vec3 alb = mix(bark, moss, m * 0.9);
            float sun = sunThrough(vW);
            float d = max(dot(N, uSunDir), 0.0);
            float edge = pow(1.0 - min(abs(dot(N, vView / max(length(vView), 1e-3) * mat3(viewMatrix))), 1.0), 3.0);
            vec3 col = alb * (uSunLight * (0.25 + 0.75 * sun) * d + uSkyLight * (0.5 + 0.5 * N.y) * (0.5 + 0.7 * b));
            col += uSunLight * 0.05 * edge * sun;
            gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
          }`,
      }));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ----------------------------------------------------------------------- boughs and crowns
    const look = { rng, light: soft, bark: lin('#3a2c22'), dark: lin(M.leaf[0]), leaf: lin(M.leaf[1]) };
    const dapple = (material) => {
      // the baked light is only the shade: the shafts are added here
      const prev = material.onBeforeCompile;
      const key = material.customProgramCacheKey();
      material.onBeforeCompile = (shader) => {
        prev(shader);
        Object.assign(shader.uniforms, shared);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <specularmap_pars_fragment>', `#include <specularmap_pars_fragment>\n${LIGHT_GLSL}`)
          .replace(FOG_LINE, `gl_FragColor.rgb *= 0.8 + uSunLight * 0.75 * sunThrough(vWPos);\n${FOG_LINE}`);
      };
      material.customProgramCacheKey = () => `${key}-dapple`;
      return material;
    };
    const glow = lin(M.sun, 0.7);
    const swaying = (key, amount, height = 1) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.8, height, key });
    const crown = firTree({ ...look, snow: M.snow ? lin(M.snow) : null, whorls: 12, perWhorl: 7, width: 0.13, base: 0.36, trunk: 0.004, droop: 0.6 });
    scene.add(plant(crown, dapple(foliageMaterial(atmo, { shape: 'spray', teeth: 31, glow, base: swaying('grove-crown', 0.003) })), trees.filter((t) => !t.near).map((t) => ({ x: t.x, z: t.z, k: t.h, yaw: rng.range(0, 6.28), tint: rng.range(0.8, 1.15), w: rng.range(0.9, 1.2) })), height, { rng, tilt: 0.01 }));

    const boughs = [];
    const strands = [];
    const addBough = (t, y, yaw, len, tilt, load) => {
      const r = trunkR(t, y) * 0.8;
      const at = new THREE.Vector3(t.x + t.lx * y + Math.cos(yaw) * r, t.y + y, t.z + t.lz * y - Math.sin(yaw) * r);
      boughs.push({ at, yaw, tilt, len, tint: rng.range(0.8, 1.15) });
      const point = (s) => {
        const lx = s * len, ly = -0.26 * s * s * len;
        const c = Math.cos(tilt), d = Math.sin(tilt);
        const h = lx * c - ly * d;
        return [at.x + Math.cos(yaw) * h, at.y + lx * d + ly * c, at.z - Math.sin(yaw) * h];
      };
      const n = Math.round(load * len * rng.range(1.5, 2.4));
      for (let i = 0; i < n; i++) {
        const s = rng.range(0.3, 1.0);
        const p = point(s);
        p[0] += rng.range(-0.22, 0.22) * (1.1 - s); p[2] += rng.range(-0.22, 0.22) * (1.1 - s);
        strands.push({ p, len: rng.range(0.35, 1.0) * (0.6 + load * 0.7), r: rng.range(0.1, 0.2) * (0.8 + 0.4 * load), near: t.near });
      }
    };
    for (const t of trees) {
      if (!t.near) continue;
      const N = Math.round(9 + 9 * t.full);
      for (let i = 0; i < N; i++) {
        const y = 2.7 + (i / N) * 8 + rng.range(-0.2, 0.3);
        addBough(t, y, i * 2.4 + rng.range(-0.4, 0.4) + t.x, rng.range(1.7, 3.3), rng.range(-0.42, -0.12), t.full * rng.range(0.55, 1.35));
      }
    }
    // higher up, where nobody sleeps, the boughs close over
    for (const t of trees) {
      if (!t.near) continue;
      for (let y = 11; y < 21; y += 0.62) addBough(t, y, y * 3.9 + t.z, rng.range(2.6, 4.4), rng.range(-0.4, -0.1), 0);
    }
    // two heavy boughs reach in over the glade
    const hero = trees[0];
    addBough(hero, 4.35, 2.75, 3.9, -0.12, 1.7);
    addBough(hero, 5.2, 3.5, 3.6, -0.16, 1.5);
    addBough(hero, 3.3, -2.3, 2.5, -0.2, 1.5);
    addBough(trees[1], 4.3, -0.5, 3.4, -0.14, 1.5);
    {
      const mesh = new THREE.InstancedMesh(boughGeometry(look, M), dapple(foliageMaterial(atmo, { shape: 'spray', teeth: 12, glow, base: swaying('grove-bough', 0.012, 0.6) })), boughs.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YZX'), c = new THREE.Color();
      boughs.forEach((o, i) => {
        e.set(0, o.yaw, o.tilt);
        mesh.setMatrixAt(i, m.compose(o.at, q.setFromEuler(e), new THREE.Vector3(o.len, o.len, o.len)));
        mesh.setColorAt(i, c.setScalar(o.tint));
      });
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ------------------------------------------------------------------- the sleeping butterflies
    const rest = [];
    const sit = (p, n, up, size, fold, wake) => rest.push({ p, n, up, size, fold, wake });
    const V = (...a) => new THREE.Vector3(...a);
    const many = LITE ? 0.6 : 1;
    for (const s of strands) {
      const count = Math.round(s.len * s.r * 630 * many);
      for (let i = 0; i < count; i++) {
        const t = Math.pow(rng.next(), 0.85);
        const a = rng.range(0, 6.28318);
        const r = s.r * Math.pow(Math.max(Math.sin(Math.PI * clamp(0.12 + 0.86 * t, 0, 1)), 0), 0.6) * rng.range(0.55, 1.08);
        const n = V(Math.cos(a), rng.range(-0.25, 0.25), Math.sin(a)).normalize();
        const p = [s.p[0] + n.x * r, s.p[1] - t * s.len, s.p[2] + n.z * r];
        // they overlap like shingles: heads up, wings swung to one side or the other
        const turn = rng.range(-1.25, 1.25);
        const m = V(Math.cos(a + turn), rng.range(-0.2, 0.3), Math.sin(a + turn)).normalize();
        sit(p, m, V(rng.range(-0.35, 0.35), 1, rng.range(-0.35, 0.35)), rng.range(0.07, 0.088), rng.range(0.95, 1.45), rng.next() < 0.3 ? 1 : 0);
      }
    }
    for (const t of trees.slice(0, 7)) {
      const n = Math.round(2100 * t.full * many);
      const off = rng.range(0, 50);
      for (let i = 0; i < n; i++) {
        const y = rng.range(0.7, 7.5), a = rng.range(0, 6.28318);
        if (Math.sin(a) < -0.35) continue; // the far side is never seen
        const patch = noise.noise(a * 1.3 + off, y * 0.55) + 0.45 * noise.noise(a * 4 + off, y * 1.9);
        if (patch < -0.2 + 0.35 * (1 - t.full)) continue;
        const r = trunkR(t, y) + 0.015;
        const turn = rng.range(-1.1, 1.1);
        sit([t.x + t.lx * y + Math.cos(a) * r, t.y + y, t.z + t.lz * y + Math.sin(a) * r], V(Math.cos(a + turn), rng.range(0, 0.35), Math.sin(a + turn)).normalize(), V(rng.range(-0.3, 0.3), 1, rng.range(-0.3, 0.3)), rng.range(0.064, 0.08), rng.range(0.5, 1.4), rng.next() < 0.45 ? 1 : 0);
      }
    }
    // drinkers along the wet moss, and a few on the log
    for (let i = 0; i < 430; i++) {
      const z = rng.range(-13, -1.2);
      const side = rng.sign();
      const x = bed(z) + side * (0.6 + Math.pow(rng.next(), 1.6) * 1.9);
      if (noise.noise(x * 0.8 + 5, z * 0.8) < -0.05) continue;
      const h = rng.range(0, 6.28);
      sit([x, height(x, z) + 0.02, z], V(rng.range(-0.25, 0.25), 1, rng.range(-0.25, 0.25)).normalize(), V(Math.cos(h), 0.15, Math.sin(h)), rng.range(0.066, 0.08), rng.range(0.25, 1.4), 1);
    }
    for (let i = 0; i < 150; i++) {
      const t = rng.next(), q = rng.range(0.5, 2.7), h = rng.range(0, 6.28);
      const n = log.s1.clone().multiplyScalar(Math.cos(q)).addScaledVector(log.s2, Math.sin(q));
      const p = log.a.clone().lerp(log.b, t).addScaledVector(n, log.r * 1.08);
      sit(p.toArray(), n, V(Math.cos(h), 0.2, Math.sin(h)), rng.range(0.066, 0.08), rng.range(0.2, 1.3), 1);
    }
    scene.add(restingWings(atmo, shared, M, rest, rng));
    scene.add(flyingWings(atmo, shared, M, rng, Math.round(3000 * M.flying * many), height));

    // ------------------------------------------------------------------------- ferns, grass, stones
    const near = (n, lo, hi, zr, k, extra = () => ({})) => {
      const out = [];
      for (let tries = 0; tries < n * 20 && out.length < n; tries++) {
        const z = rng.range(...zr), d = rng.range(lo, hi) * rng.sign(), x = bed(z) + d;
        if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < t.r + 0.35)) continue;
        if (noise.noise(x * 0.4 + 30, z * 0.4) < -0.1) continue;
        out.push({ x, z, k: rng.range(...k), yaw: rng.range(0, 6.28), tint: rng.range(0.8, 1.2), ...extra(x, z) });
      }
      return out;
    };
    const fern = frondPlant({ rng, light: soft, dark: lin(M.leaf[0], 1.3), leaf: M.snow ? mix3(lin(M.leaf[1]), lin(M.snow), 0.45) : lin(M.leaf[2]), fronds: 9, rings: 2, width: 0.13, steps: 5 });
    scene.add(plant(fern, dapple(foliageMaterial(atmo, { shape: 'spray', teeth: 15, glow, base: swaying('grove-fern', 0.03) })), near(LITE ? 60 : 105, 1.6, 9, [-24, 0.2], [0.45, 0.9]), height, { rng, tilt: 0.12 }));
    const stone = boulder({ rng, noise, light: soft, stone: lin('#7a7c78'), stoneDark: lin('#33383a'), moss: lin(M.moss[1], 0.9), mossFrom: 0.25, detail: 3 });
    const stoneMat = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'grove-stone', code: 'diffuseColor.rgb *= 0.65 + 0.7 * dsNoise3(vWPos * 9.0);' });
    scene.add(plant(stone, dapple(stoneMat), [...near(22, 0.9, 5, [-22, -2], [0.3, 1.1]), ...near(26, 0.0, 0.8, [-16, -1.5], [0.16, 0.42])], height, { rng, sink: 0.12, tilt: 0.3 }));
    {
      const blades = [];
      for (let tries = 0; tries < 60000 && blades.length < (LITE ? 3500 : 8000); tries++) {
        const z = 1.6 - 15 * Math.pow(rng.next(), 1.4), x = bed(z) + rng.range(-1, 1) * (3 - z * 0.75);
        if (Math.abs(x - bed(z)) < 0.55 || noise.noise(x * 0.7, z * 0.7 + 12) < 0.05) continue;
        const a = rng.range(0, 6.28);
        blades.push({ x, y: height(x, z) - 0.01, z, seed: rng.next(), lx: Math.cos(a) * 0.5, lz: Math.sin(a) * 0.5, h: rng.range(0.06, 0.2), w: 0.0045, c: mix3(lin(M.leaf[1], 1.2), lin(M.leaf[2], 1.1), rng.next()) });
      }
      const g = createStalks({ atmo, spots: blades, foot: lin(M.leaf[0]), sun: lin(M.sun, M.sunK * 0.3), sky: lin(M.sky, M.skyK * 1.3), gust: [0.6, 0.4, 0.1, 0.7], facing: 0.5 });
      scene.add(g.object);
      addUpdater(g.update);
    }

    // ------------------------------------------------------------------ the brook, light and dust
    scene.add(brook(atmo, shared, bed, height));
    if (M.beam) scene.add(shafts(atmo, shared, M));
    const motes = createParticles({ rng, count: 420, box: [16, 8, 16], color: [M.sun, 1.5], size: 0.012, velocity: [0.03, 0.02, 0.05], sway: 0.35, twinkle: 0.7, opacity: 0.8 });
    scene.add(motes.object);
    addUpdater(motes.update);

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: { strength: M.god[0], threshold: M.god[1], tint: M.sun }, vignette: 0.42, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const x = Math.sin(t * 0.045) * 0.75 + lerp(0, 0.5, tall);
        const z = 0.4 + Math.sin(t * 0.031 + 1) * 0.7 + tall * 1.2;
        pos.set(x, 1.95 + Math.sin(t * 0.06) * 0.12, z);
        target.set(lerp(-0.2, 1.1, tall) + Math.sin(t * 0.027) * 0.7, 3.15 + Math.sin(t * 0.021 + 2) * 0.25, -9);
      },
    };
  },
};

// A drooping fir bough one unit long, growing along +x: a stem with a comb of needle sprays.
function boughGeometry({ rng, light, bark, dark, leaf }, M) {
  const pos = [], nor = [], col = [], card = [];
  const put = (p, n, c, u) => { pos.push(...p); nor.push(...n); col.push(...c); card.push(...u); };
  const stem = (s) => [s, -0.26 * s * s, 0];
  const lit = (alb, k) => alb.map((v, i) => v * k * (light.sky[i] + light.sun[i]));
  const flat = [-1, 0, 0];
  for (let i = 0; i < 6; i++) {
    const [a, b] = [stem(i / 6), stem((i + 1) / 6)], [r0, r1] = [0.014 * (1 - i / 7), 0.014 * (1 - (i + 1) / 7)];
    for (let k = 0; k < 4; k++) {
      const q = (j, c, r) => { const w = (j / 4) * 6.283; return [c[0], c[1] + Math.cos(w) * r, c[2] + Math.sin(w) * r]; };
      const P = [q(k, a, r0), q(k + 1, a, r0), q(k + 1, b, r1), q(k, b, r1)];
      for (const v of [0, 2, 1, 0, 3, 2]) put(P[v], [0, 1, 0], lit(bark, 0.7), flat);
    }
  }
  const N = 26;
  for (let i = 0; i < N; i++) {
    const s = 0.08 + 0.9 * (i / (N - 1));
    const side = i === N - 1 ? 0 : i % 2 ? 1 : -1;
    const o = stem(s);
    const l = (0.36 - 0.2 * s) * rng.range(0.85, 1.15) + (side === 0 ? 0.05 : 0);
    const yaw = side * rng.range(0.75, 1.05);
    const dir = [Math.cos(yaw), -0.42 - 0.3 * rng.next(), Math.sin(yaw)];
    const across = [-Math.sin(yaw), 0, Math.cos(yaw)];
    const w = l * 0.27;
    const seed = rng.next(), j = rng.range(0.8, 1.2);
    for (const e of [-1, 1]) for (const [x, y] of [[0, 0], [1, 0], [1, e], [0, 0], [1, e], [0, e]]) {
      const p = [0, 1, 2].map((k) => o[k] + dir[k] * l * x + across[k] * w * y);
      p[1] -= Math.abs(y) * w * 0.35;
      let alb = mix3(dark, leaf, 0.3 + 0.7 * x);
      if (M.snow) alb = mix3(alb, lin(M.snow), 0.62 * (1 - 0.5 * x));
      put(p, [0, 1, 0], lit(alb, j * (0.55 + 0.55 * x)), [x, y * 0.5 + 0.5, seed]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(card, 3));
  return g;
}

// Two wings hinged on the body: x is signed (which wing), y runs along the body.
function wingPair() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, -0.8, 0, 1, -0.8, 0, 1, 1, 0, 0, 1, 0, 0, -0.8, 0, -1, -0.8, 0, -1, 1, 0, 0, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
  return g;
}

const WING_FRAGMENT = NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + WING_GLSL + /* glsl */ `
  uniform float uWing;
  varying vec2 vQ; varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSeed; varying float vOut; varying float vSun;
  void main() {
    // the upper side is the one that faces away from the folded pair
    bool top = gl_FrontFacing == (vOut > 0.0);
    vec4 c = wing(vec2(abs(vQ.x), vQ.y), top ? 0.0 : 1.0, vSeed);
    float cover = clamp(c.a + 0.5, 0.0, 1.0);
    if (cover < 0.1) discard;
    vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0));
    float sun = vSun;
    vec3 ray = (vW - cameraPosition) / max(length(vW - cameraPosition), 1e-3);
    float along = max(dot(ray, uSunDir), 0.0);
    float d = abs(dot(N, uSunDir));
    // light comes through a wing nearly as well as it bounces off one
    vec3 lit = uSunLight * sun * (0.1 + 0.3 * d + 0.38 * d * along * along * along) + uSkyLight * 1.15 * (0.75 + 0.25 * N.y) + uSunLight * 0.045;
    vec3 col = c.rgb * lit * uWing * (0.82 + 0.36 * vSeed);
    gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), cover);
  }`;

function restingWings(atmo, shared, M, rest, rng) {
  const g = wingPair();
  const n = rest.length;
  const A = new Float32Array(n * 4), B = new Float32Array(n * 4), C = new Float32Array(n * 4);
  // nearest first, so the wings hidden behind others are never shaded; a wing is small enough to take one
  // reading of the sun, in its vertex shader
  rest.sort((a, b) => Math.hypot(...a.p) - Math.hypot(...b.p));
  rest.forEach((o, i) => {
    A.set([...o.p, o.size], i * 4);
    B.set([o.n.x, o.n.y, o.n.z, o.fold], i * 4);
    C.set([o.up.x, o.up.y, o.up.z, (o.wake ? 1 : 0) + rng.next() * 0.98], i * 4);
  });
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(B, 4));
  g.setAttribute('aC', new THREE.InstancedBufferAttribute(C, 4));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'RestingWings',
    uniforms: { ...atmo.uniforms, ...shared, uWing: { value: M.wing } },
    vertexShader: NOISE_GLSL + `uniform float uTime;\n${LIGHT_GLSL}` + /* glsl */ `
      attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
      varying vec2 vQ; varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSeed; varying float vOut; varying float vSun;
      void main() {
        float seed = fract(aC.w);
        float wake = step(1.0, aC.w);
        vec3 n = aB.xyz;
        vec3 u = aC.xyz - n * dot(aC.xyz, n);
        u /= max(length(u), 1e-3);
        vec3 r = cross(u, n);
        // in the sun they fan their wings, slowly, each in its own time
        vSun = sunThrough(aA.xyz);
        float warm = wake * vSun;
        float beat = smoothstep(0.35, 1.0, sin(uTime * (0.7 + seed) + seed * 60.0));
        float fold = mix(aB.w, 0.15 + 0.5 * seed, warm * (0.35 + 0.65 * beat));
        vec3 d = r * sign(position.x + (gl_VertexID < 4 ? 1e-3 : -1e-3)) * cos(fold) + n * sin(fold);
        vec3 p = aA.xyz + n * 0.012 + (d * abs(position.x) * 1.15 + u * (position.y - 0.1)) * aA.w;
        // the whole bunch stirs a little in the air
        p.xz += vec2(sin(uTime * 0.8 + p.x * 0.7 + p.y), cos(uTime * 0.7 + p.z * 0.6)) * 0.008;
        vQ = position.xy; vW = p; vSeed = seed;
        vOut = gl_VertexID < 4 ? 1.0 : -1.0;
        vN = cross(d, u);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: WING_FRAGMENT,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

function flyingWings(atmo, shared, M, rng, n, height) {
  const g = wingPair();
  const A = new Float32Array(n * 4), B = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const depth = 1.5 + 34 * Math.pow(rng.next(), 1.35);
    const z = 1 - depth;
    const x = rng.range(-1, 1) * (1.5 + depth * 0.85);
    const y = height(x, z) + 0.5 + Math.pow(rng.next(), 1.1) * (3.2 + depth * 0.5);
    A.set([x, y, z, rng.range(0.062, 0.08)], i * 4);
    B.set([rng.next(), rng.next(), rng.next(), rng.next()], i * 4);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(B, 4));
  g.instanceCount = n;
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'FlyingWings',
    uniforms: { ...atmo.uniforms, ...shared, uWing: { value: M.wing * 1.12 } },
    vertexShader: NOISE_GLSL + `uniform float uTime;\n${LIGHT_GLSL}` + /* glsl */ `
      attribute vec4 aA; attribute vec4 aB;
      varying vec2 vQ; varying vec3 vW; varying vec3 vN; varying vec3 vView; varying float vSeed; varying float vOut; varying float vSun;
      void main() {
        // each wanders its own endless loop: three slow waves, with the heading taken from their slope
        float t = uTime * (0.75 + 0.5 * aB.x);
        vec3 w1 = vec3(0.31, 0.43, 0.27) * (0.7 + 0.6 * aB.yzw);
        vec3 w2 = vec3(1.13, 1.37, 0.97) * (0.7 + 0.6 * aB.zwy);
        vec3 f1 = aB.yzw * 6.283;
        vec3 f2 = aB.wxz * 17.0;
        vec3 a1 = vec3(1.5, 0.6, 1.5);
        vec3 a2 = vec3(0.32, 0.17, 0.32);
        vec3 p = aA.xyz + a1 * sin(w1 * t + f1) + a2 * sin(w2 * t + f2);
        vec3 vel = a1 * w1 * cos(w1 * t + f1) + a2 * w2 * cos(w2 * t + f2);
        vec3 f = vec3(vel.x, vel.y * 0.5, vel.z);
        f = f / max(length(f), 1e-3) + vec3(1e-4, 0.0, 0.0);
        f /= max(length(f), 1e-3);
        vec3 r = cross(f, vec3(0.0, 1.0, 0.0));
        r /= max(length(r), 1e-3);
        vec3 n = cross(r, f);
        // a few quick beats, then a glide with the wings held in a shallow V
        float ph = uTime * (15.0 + 7.0 * aB.y) + aB.z * 40.0;
        float glide = smoothstep(0.1, 0.5, sin(uTime * (0.9 + aB.w) + aB.x * 30.0));
        float fold = mix(0.45 + 0.85 * sin(ph), 0.35, glide);
        p.y += 0.03 * cos(ph) * (1.0 - glide);
        vec3 d = r * (gl_VertexID < 4 ? 1.0 : -1.0) * cos(fold) + n * sin(fold);
        float size = aA.w * smoothstep(0.7, 1.5, length(p - cameraPosition));
        p += (d * abs(position.x) * 1.15 + f * (position.y - 0.1)) * size;
        vQ = position.xy; vW = p; vSeed = aB.x; vSun = sunThrough(p);
        vOut = gl_VertexID < 4 ? 1.0 : -1.0;
        vN = cross(d, f);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: WING_FRAGMENT,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// The brook in the bottom of the glade: dark, clear, wrinkled over its stones.
function brook(atmo, shared, bed, height) {
  const pos = [], uv = [], idx = [];
  const N = 90;
  for (let i = 0; i <= N; i++) {
    const z = 3.5 - i * 0.42;
    const y = height(bed(z), z) + 0.13;
    for (const s of [-1, 1]) { pos.push(bed(z) + s * 0.88 + 0.16 * Math.sin(z * 1.9 + s), y, z); uv.push(s, z); }
    if (i < N) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Brook',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: `varying vec3 vW; varying vec3 vView; varying vec2 vUv;
      void main() { vW = position; vUv = uv; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      varying vec3 vW; varying vec3 vView; varying vec2 vUv;
      float wave(vec2 p) { return dsNoise(p * vec2(5.0, 2.6) + vec2(0.0, -uTime * 0.9)) * 0.6 + dsNoise(p * vec2(11.0, 7.0) + vec2(uTime * 0.3, -uTime * 1.7)) * 0.4; }
      void main() {
        vec2 p = vW.xz;
        float h = wave(p);
        vec2 g = vec2(wave(p + vec2(0.03, 0.0)) - h, wave(p + vec2(0.0, 0.03)) - h);
        float far = exp(-length(vView) * 0.06);
        vec3 N = normalize(vec3(-g.x * 0.8 * far, 1.0, -g.y * 0.8 * far));
        vec3 V = normalize(vW - cameraPosition);
        vec3 R = reflect(V, N);
        R.y = abs(R.y) + 0.02;
        R = normalize(R);
        float fres = 0.05 + 0.95 * pow(1.0 - max(dot(-V, N), 0.0), 4.0);
        // the wood upside down: bright gaps between dark trunks
        float az = R.x / max(-R.z, 0.15);
        float trunks = smoothstep(0.5, 0.66, dsNoise(vec2(az * 15.0, 2.0)) * 0.65 + dsNoise(vec2(az * 42.0, R.y * 2.0)) * 0.35);
        vec3 sky = atmoBase(R) * mix(0.05, 0.6, trunks * smoothstep(0.0, 0.5, R.y + 0.2));
        vec3 bed = vec3(0.02, 0.024, 0.014) * (0.4 + 1.2 * dsNoise(p * 7.0)) * (uSkyLight + uSunLight * sunThrough(vW) * 0.5);
        vec3 col = mix(bed, sky, fres);
        float s = max(dot(R, uSunDir), 0.0);
        col += uSunLight * pow(s, 500.0) * 1.2 * sunThrough(vW);
        float edge = 1.0 - smoothstep(0.62, 0.98, abs(vUv.x) + (dsNoise(p * 2.4) - 0.5) * 0.4);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), edge * 0.94);
      }`,
    transparent: true,
    depthWrite: false,
  }));
  mesh.renderOrder = 2;
  return mesh;
}

// Shafts of sun: the glade is cut into slices one behind another, and each shows where the light
// passes through it. Together they read as solid beams that trunks and boughs stand in front of.
function shafts(atmo, shared, M) {
  const pos = [], lay = [];
  const zs = [-3, -4.6, -6.4, -8.4, -10.6, -13, -15.8, -19, -23, -28, -34];
  [...zs].reverse().forEach((z, i, all) => {
    const w = 6 - z * 1.25, top = 5 - z * 0.75;
    const thick = i === all.length - 1 ? 1.6 : Math.abs((all[i + 1] ?? 0) - z);
    for (const [x, y] of [[-w, -2], [w, -2], [w, top], [-w, -2], [w, top], [-w, top]]) { pos.push(x, y, z); lay.push(thick); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aThick', new THREE.Float32BufferAttribute(lay, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'GroveShafts',
    uniforms: { ...atmo.uniforms, ...shared, uBeam: { value: M.beam } },
    vertexShader: `attribute float aThick; varying vec3 vW; varying float vT;
      void main() { vW = position; vT = aThick; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIGHT_GLSL + /* glsl */ `
      uniform float uBeam;
      varying vec3 vW; varying float vT;
      void main() {
        float dist = length(vW - cameraPosition);
        vec3 ray = (vW - cameraPosition) / max(dist, 1e-3);
        float look = max(dot(ray, uSunDir), 0.0);
        float haze = 0.6 + 0.8 * dsNoise3(vW * 0.35 + vec3(uTime * 0.05, -uTime * 0.02, 0.0));
        float a = sunThrough(vW) * uBeam * vT * haze * (0.1 + 0.9 * look * look * look) * exp(-dist * 0.05) * 0.24;
        a *= smoothstep(-0.4, 1.4, vW.y);
        gl_FragColor = vec4(uSunLight * a, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1003;
  return mesh;
}
