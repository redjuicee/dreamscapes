import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { boulder, foliageMaterial, leafyTree, plant } from '../flora.js';
import { clamp, fbm2, lerp, lin, makeRng, sunDirection } from '../util.js';
import { SHADOW_GLSL, sunShadow, surfaces } from './tulipMills.js';

// A garden with no water in it. Gravel is raked into a current that parts round the stones; one old
// maple leans over, and its shadow goes slowly to and fro across the lines. We sit indoors, screens
// pushed aside, and see the tree a second time in the boards of the veranda.
//
// Units are metres. The boards are y = 0, the garden lies at BED. The room is behind z = 2.7.

const BED = -0.62;
const WALL = -15.4;
const SIDE = 13;
const COMB = 0.155; // from one raked line to the next
// islands in the gravel: middle, half axes
const ISLES = [[-3.6, -9.0, 1.9, 1.2], [3.9, -11.2, 1.85, 1.05], [1.0, -5.9, 0.82, 0.6], [8.0, -7.4, 1.45, 1.0], [-7.9, -12.3, 2.5, 1.7]];
const TREE = [-7.6, -12.2];
const LAMP = [-5.9, -12.0]; // the stone lantern

const MOODS = {
  autumn: {
    az: -47, el: 31,
    sky: { zenith: '#6a9ad0', horizon: '#ffe8c4', ground: '#8a7a60', skyCurve: 0.8, sunColor: ['#ffd89a', 1.4], glow: [0.5, 6, 0, 1], horizonGlow: 0.5 },
    fog: { density: 0.0045, falloff: 0.06, tint: ['#f2dcb8', 0.6] },
    sun: ['#ffd296', 4.6], skyL: ['#a8bce4', 0.62], bounce: ['#b89a70', 0.34],
    leaf: ['#7a1208', '#d8341a', '#ff9a34'], tint: '#ffb070', glow: 1.0, back: ['#3a4a20', '#8a8a34', '#d09040'],
    gravel: '#b0a695', exposure: 0.92, post: [0.28, 0.55, 1.05], fall: 26,
    grade: { contrast: 1.12, saturation: 1.1, lift: '#0c0c18', gain: '#fffaf0' },
  },
  summer: {
    az: -58, el: 47,
    sky: { zenith: '#5a9ad8', horizon: '#e8f2e8', ground: '#7a8a68', skyCurve: 0.8, sunColor: ['#fff4d4', 1.0], glow: [0.4, 6, 0, 1], horizonGlow: 0.3 },
    fog: { density: 0.0065, falloff: 0.05, tint: ['#dcecd8', 0.65] },
    sun: ['#fff0cc', 2.8], skyL: ['#b0cce8', 0.56], bounce: ['#94a878', 0.36],
    leaf: ['#1e4a14', '#5a9a2a', '#b4d850'], tint: '#e8ff90', glow: 0.9, back: ['#1c3a18', '#4a7a30', '#88a848'],
    gravel: '#b2ae9f', exposure: 0.86, post: [0.14, 0.5, 1.3], fall: 3,
    grade: { contrast: 1.1, saturation: 1.08, lift: '#060e0c', gain: '#fffff6' },
  },
  snow: {
    az: -44, el: 24,
    sky: { zenith: '#8aa4cc', horizon: '#f6dcd4', ground: '#a0a4b4', skyCurve: 0.8, sunColor: ['#ffd8c0', 0.9], glow: [0.5, 5, 0, 1], horizonGlow: 0.4 },
    fog: { density: 0.0095, falloff: 0.045, tint: ['#e4dce4', 0.7] },
    sun: ['#ffd4b4', 2.5], skyL: ['#a8bce8', 0.9], bounce: ['#a8a4b8', 0.42],
    leaf: ['#5a2018', '#a83c2a', '#f4f2f6'], tint: '#ffd0c0', glow: 0.4, back: ['#4a5a58', '#a8b4b8', '#f0f4fa'],
    gravel: '#c8c8cc', exposure: 0.9, post: [0.3, 0.6, 1.0], snow: 1, lamp: 0.7, flakes: 1,
    grade: { contrast: 1.12, saturation: 1.1, lift: '#0a0e20', gain: '#fffaf8' },
  },
  moon: {
    az: 16, el: 38,
    sky: { zenith: '#0c1838', horizon: '#3a5080', ground: '#1c2438', skyCurve: 0.8, sunColor: ['#a8c0f0', 0.35], glow: [0.0, 9, 0, 1], horizonGlow: 0.0, stars: 0.6 },
    fog: { density: 0.0125, falloff: 0.05, tint: ['#3c5080', 0.6] },
    sun: ['#b8ccff', 1.5], skyL: ['#5a78c0', 0.36], bounce: ['#3a4a70', 0.16],
    leaf: ['#2a1420', '#6a2430', '#a04a40'], tint: '#8090d0', glow: 0.3, back: ['#101c28', '#203850', '#3a5470'],
    gravel: '#c4c8d4', exposure: 1.1, post: [0.45, 0.6, 0.9], lamp: 1.5, moon: 1, fall: 6,
    grade: { contrast: 1.14, saturation: 1.1, lift: '#060a1c', gain: '#fbfbff' },
  },
};

const LEAF_GLSL = SHADOW_GLSL.replaceAll('uShadow', 'uLeafMap_').replaceAll('sunShadow', 'leafShadow');
const GARDEN_GLSL = /* glsl */ `
${SHADOW_GLSL}
${LEAF_GLSL}
uniform vec4 uLamp;   // the lantern and how bright it burns
uniform float uSnow;
// stones and walls stand still; the shadow of the tree sways, each bough in its own time
float shade(vec3 p, vec3 n) {
  float s = sunShadow(p, n);
  if (s > 0.0) {
    float t = uTime * 0.55;
    vec2 w = vec2(sin(t + p.x * 0.33 + p.z * 0.2), cos(t * 0.83 + p.z * 0.41)) * 0.075 + vec2(sin(t * 2.7 + p.x * 1.3), cos(t * 2.3 + p.z * 1.7)) * 0.022;
    s *= leafShadow(p + vec3(w.x, 0.0, w.y), n);
  }
  return s;
}
vec3 lampLight(vec3 P, vec3 N) {
  if (uLamp.w <= 0.0) return vec3(0.0);
  vec3 d = uLamp.xyz - P;
  float r2 = dot(d, d);
  d /= max(sqrt(r2), 0.05);
  return vec3(1.0, 0.56, 0.24) * uLamp.w * (max(dot(N, d), 0.0) * 0.8 + 0.2) * 2.4 / (1.0 + r2 * 0.9);
}
`;
const LIGHT = /* glsl */ `
  float sunny = kind == 2.0 ? 0.22 : shade(vP, N); // the paper is under the eaves
  glow += c * lampLight(vP, N);`;

const CODE = /* glsl */ `
  vec2 u = abs(N.x) > 0.6 ? vP.zy : (abs(N.y) > 0.6 ? vP.xz : vP.xy);
  if (kind == 1.0) {
    // old timber: grain along the longer way of the piece (told by the emission slot being negative for x)
    vec3 q = vL * 1.0;
    float g = dsNoise(vec2(u.x * 46.0, u.y * 2.2)) * 0.55 + dsNoise(vec2(u.x * 120.0, u.y * 5.0)) * 0.25 + dsNoise(vec2(u.x * 9.0, u.y * 0.8)) * 0.35;
    c *= 0.5 + 0.85 * g;
    gloss = 0.0;
  } else if (kind == 2.0) {
    // paper on the lattice: fibres, and whatever light is on the other side
    c *= 0.9 + 0.12 * dsNoise(u * vec2(60.0, 9.0)) + 0.06 * dsNoise(u * 14.0);
    thin = 1.0;
    glow = c * vec3(1.0, 0.72, 0.42) * max(uLamp.w - 0.4, 0.0) * 0.22;
  } else if (kind == 3.0) {
    // earthen wall: straw in the clay, rain stains under the tiles, damp climbing from below
    float a = dsFbm(u * 0.7), k = dsNoise(vec2(u.x * 3.3, u.y * 0.5)) * dsNoise(vec2(u.x * 11.0, u.y * 0.9 + 3.0));
    c *= 0.74 + 0.5 * a;
    c *= 1.0 - 0.55 * smoothstep(0.22, 0.6, k) * smoothstep(-0.4, 1.4, vP.y);
    c = mix(c * vec3(0.52, 0.5, 0.46), c, smoothstep(${(BED + 0.05).toFixed(2)}, ${(BED + 0.85).toFixed(2)}, vP.y + (a - 0.5) * 0.9));
    c *= 0.92 + 0.16 * mix(0.5, dsNoise(u * vec2(26.0, 60.0)), near);
  } else if (kind == 4.0) {
    // roof tiles, smoked grey, a few with lichen
    float id = dsHash12(floor(vec2(vP.x / 0.27, vP.z / 0.3)));
    c *= 0.65 + 0.7 * id;
    c = mix(c, vec3(0.2, 0.22, 0.13), smoothstep(0.6, 0.8, dsNoise(vP.xz * 2.2)) * 0.5);
    gloss = 0.3; tight = 26.0;
  } else if (kind == 5.0) {
    // tatami: rush woven over cord
    float w = sin(vP.z * 420.0) * 0.5 + 0.5, r = dsNoise(vec2(vP.x * 5.0, floor(vP.z * 66.0)));
    float f = 1.0 - smoothstep(0.004, 0.012, fwidth(vP.z));
    c *= 0.8 + 0.3 * r + 0.0 * w * f;
    c *= 0.9 + 0.16 * smoothstep(0.1, 0.5, abs(fract(vP.x / 0.012) - 0.5)) * f;
    gloss = 0.05; tight = 12.0;
  } else if (kind == 6.0) {
    // granite
    float g = dsNoise3(vP * 60.0) * 0.5 + dsNoise3(vP * 23.0) * 0.5;
    c *= 0.6 + 0.8 * mix(0.5, g, near) * (0.7 + 0.6 * dsNoise3(vP * 5.0));
    c = mix(c, vec3(0.13, 0.17, 0.05), smoothstep(0.45, 0.75, N.y * 0.5 + dsNoise3(vP * 7.0) * 0.6 - 0.1) * 0.7);
  } else if (kind == 7.0) {
    // garden stones: bedded, weathered pale on the edges, moss in the hollows and on the shoulders
    float g = dsFbm3(vP * vec3(1.7, 4.2, 1.7) + vTint.x * 31.0), f = dsNoise3(vP * 19.0);
    c = mix(vec3(0.075, 0.08, 0.088), vec3(0.3, 0.29, 0.275), smoothstep(0.25, 0.75, g)) * (0.72 + 0.56 * f);
    float crack = 1.0 - smoothstep(0.0, 0.045, abs(dsNoise3(vP * vec3(1.3, 2.4, 1.3) + 7.0) - 0.5));
    c *= 1.0 - 0.45 * crack;
    N += (vec3(dsNoise3(vP * 8.0), dsNoise3(vP * 8.0 + 9.0), dsNoise3(vP * 8.0 + 17.0)) - 0.5) * 0.7 * (0.4 + 0.6 * near);
    float m = smoothstep(0.42, 0.68, N.y * 0.42 + g * 0.5 + 0.3 * (1.0 - smoothstep(0.0, 0.7, vP.y - (${BED.toFixed(2)}))));
    c = mix(c, mix(vec3(0.045, 0.085, 0.012), vec3(0.17, 0.24, 0.04), dsNoise3(vP * 34.0)), m);
    gloss = 0.22 * (1.0 - m); tight = 22.0;
    ao = 0.35 + 0.65 * smoothstep(${BED.toFixed(2)}, ${(BED + 0.6).toFixed(2)}, vP.y);
  } else if (kind == 8.0) {
    // cushions of moss
    float g = dsNoise(vP.xz * 38.0) * 0.55 + dsNoise(vP.xz * 95.0) * 0.45, b = dsNoise(vP.xz * 4.5);
    c = mix(vec3(0.03, 0.07, 0.01), vec3(0.2, 0.29, 0.045), clamp(g * 0.75 + b * 0.35, 0.0, 1.0)) * (0.7 + 0.5 * b);
    c = mix(c, vec3(0.3, 0.25, 0.08), smoothstep(0.62, 0.8, dsNoise(vP.xz * 1.9 + 5.0)) * 0.4);
    N += vec3(dsNoise(vP.xz * 30.0) - 0.5, 0.0, dsNoise(vP.xz * 30.0 + 7.0) - 0.5) * 1.1 * near;
    thin = 0.35;
    ao = 0.8;
  }
  if (uSnow > 0.0 && vP.z < -0.2 && kind != 2.0) {
    float s = smoothstep(0.42, 0.66, N.y + (dsNoise(vP.xz * 7.0) - 0.5) * 0.35 + (kind == 8.0 ? -0.08 : 0.0));
    c = mix(c, vec3(0.86, 0.89, 0.95), s);
    gloss *= 1.0 - s;
  }`;

export default {
  id: 'raked-garden',
  title: 'Raked Garden',
  subtitle: 'Gravel combed into a river, and the shadow of one maple crossing it',
  swatch: ['#d8d0c0', '#d8401e'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['autumn', 'summer', 'snow', 'moon'])];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    const L = sunDirection(M.az + rng.range(-2, 2), M.el);
    atmo.set({
      ...M.sky, sunDir: L, fog: { base: BED, ...M.fog },
      clouds: { cover: M.moon ? 0.3 : 0.4, scale: 0.9, lit: [M.sky.horizon, 1.1], shade: [M.sky.zenith, 1.2], opacity: 0.6, height: 0.2, wind: [0.003, 0.001] },
      ...(M.moon ? { moon: { dir: sunDirection(13, 9.6), color: ['#f4f0e0', 1.5], sizeDeg: 1.7 } } : {}),
    });
    const v3 = (c) => new THREE.Vector3(...c);

    const box = { sunDir: L, center: [0, 1, -7], half: [15.5, 13.5], depth: 120, size: COARSE ? 1024 : 2048 };
    const still = sunShadow(renderer, { ...box, soft: 2.2, bias: 0.05 });
    const leafy = sunShadow(renderer, { ...box, soft: 3.4, bias: 0.05 });
    const shared = {
      ...still.uniforms,
      ...Object.fromEntries(Object.entries(leafy.uniforms).map(([k, v]) => [k.replace('uShadow', 'uLeafMap_'), v])),
      uSunC: { value: v3(lin(...M.sun)) }, uSkyC: { value: v3(lin(...M.skyL)) }, uBounceC: { value: v3(lin(...M.bounce)) },
      uLamp: { value: new THREE.Vector4(LAMP[0], BED + 1.16, LAMP[1], M.lamp ?? 0) }, uSnow: { value: M.snow ?? 0 },
    };
    const mat = surfaces(atmo, { name: 'Garden', uniforms: shared, pars: GARDEN_GLSL, code: CODE, light: LIGHT });
    const solid = [], leaves = [];
    const add = (o, list) => { o.frustumCulled = false; scene.add(o); list?.push(o); return o; };

    // ------------------------------------------------------------------------------- the gravel
    {
      const g = builder();
      g.quad([-SIDE, BED, -0.2], [SIDE, BED, -0.2], [SIDE, BED, WALL], [-SIDE, BED, WALL], lin(M.gravel));
      const m = add(new THREE.Mesh(g.geometry(), surfaces(atmo, {
        name: 'Gravel',
        uniforms: { ...shared, uIsle: { value: ISLES.map((i) => new THREE.Vector4(...i)) } },
        pars: GARDEN_GLSL + /* glsl */ `
          uniform vec4 uIsle[5];
          // the rake's own count: whole numbers are crests. Near an island it goes round, elsewhere it flows by
          vec2 rake(vec2 p) {
            float best = 1e3, near_ = 1e3;
            for (int i = 0; i < 5; i++) {
              vec2 q = (p - uIsle[i].xy) / uIsle[i].zw;
              float d = (length(q) - 1.0) * min(uIsle[i].z, uIsle[i].w) * 1.12;
              float w = i == 2 ? 6.0 : 8.0;
              near_ = min(near_, d - w * ${COMB.toFixed(3)});
              if (d < w * ${COMB.toFixed(3)}) best = min(best, d);
            }
            if (best < 1e2) return vec2(best / ${COMB.toFixed(3)}, near_);
            float x = p.x + 0.55 * sin(p.y * 0.42 + 0.8) + 0.16 * sin(p.y * 0.93 + 2.0);
            return vec2(x / ${COMB.toFixed(3)}, near_);
          }`,
        light: LIGHT,
        code: /* glsl */ `
          vec2 p = vP.xz;
          float px = max(length(fwidth(p)), 1e-4);
          float e = 0.012;
          vec2 r = rake(p);
          vec2 g = vec2(rake(p + vec2(e, 0.0)).x - r.x, rake(p + vec2(0.0, e)).x - r.x) * ${COMB.toFixed(3)} / e;
          g = clamp(g, -1.5, 1.5);
          float wob = (dsNoise(p * 7.0) - 0.5) * 0.16;
          float f = fract(r.x + wob);
          // rounded crests and narrow furrows, as a wooden rake leaves them
          float slope = sin(f * 6.28318) * (0.75 + 0.45 * cos(f * 6.28318));
          float keep = 1.0 - smoothstep(0.35, 1.0, px / ${COMB.toFixed(3)} * 0.55);
          float amp = 0.85 * keep * (uSnow > 0.5 ? 0.6 : 1.0);
          vec2 seam = vec2(0.0);
          N = vec3(-g.x * slope * amp * -1.0, 1.0, -g.y * slope * amp * -1.0);
          // the stones themselves
          float grain = dsNoise(p * 52.0) * 0.5 + dsNoise(p * 118.0) * 0.5;
          float fine = 1.0 - smoothstep(0.006, 0.022, px);
          vec2 id = floor(p * 74.0 + 0.4 * vec2(dsNoise(p * 30.0), dsNoise(p * 30.0 + 5.0)));
          float h = dsHash12(id);
          vec3 stone = mix(vec3(0.72, 0.7, 0.68), vec3(1.16, 1.12, 1.05), h);
          stone = mix(stone, vec3(0.62, 0.5, 0.4), step(0.93, h) * 0.6);
          c *= mix(vec3(0.95), stone, fine) * (0.9 + 0.2 * dsNoise(p * 0.7));
          c *= mix(1.0, 0.72 + 0.42 * smoothstep(0.0, 0.5, 0.5 - 0.5 * cos(f * 6.28318)), keep); // less sky gets down into the furrows
          N += vec3(grain - 0.5, 0.0, dsNoise(p * 60.0 + 9.0) - 0.5) * 0.7 * fine;
          if (uSnow > 0.0) {
            // the snow is thin: it fills the furrows and leaves the crests showing
            float s = smoothstep(0.05, 0.75, 0.5 + 0.5 * cos(f * 6.28318) + (dsNoise(p * 2.3) - 0.5) * 0.9 + 0.35);
            c = mix(c * 0.8, vec3(0.86, 0.89, 0.95), s);
          }
          // round the foot of each island and of the wall it is darker
          ao = 1.0;
          for (int i = 0; i < 5; i++) { vec2 q = (p - uIsle[i].xy) / uIsle[i].zw; ao *= 0.6 + 0.4 * smoothstep(0.9, 1.35, length(q)); }
          ao *= 0.55 + 0.45 * smoothstep(0.0, 1.2, p.y - (${WALL.toFixed(1)}));
          ao *= 0.5 + 0.5 * smoothstep(0.0, 1.6, -0.2 - p.y);`,
      })));
      still.keep(m);
      const mm = m.dispose;
      const dummy = {};
      leafy.keep(dummy);
      m.dispose = () => { mm(); dummy.dispose(); };
    }

    // ------------------------------------------------------------------------- moss, and the stones
    {
      const pos = [], nor = [], idx = [];
      ISLES.forEach(([cx, cz, rx, rz], k) => {
        const A = 44, R = 9, base = pos.length / 3;
        const high = k === 4 ? 0.42 : k === 2 ? 0.1 : 0.2;
        const at = (r, a) => {
          const edge = 1 + 0.07 * Math.sin(a * 3 + k * 2) + 0.04 * Math.sin(a * 7 + k);
          const x = cx + Math.cos(a) * rx * r * edge, z = cz + Math.sin(a) * rz * r * edge;
          return [x, BED - 0.02 + high * Math.pow(Math.max(1 - r * r, 0), 0.6) * (0.85 + 0.45 * noise.noise(x * 1.7, z * 1.7)) + 0.035 * (1 - r) * noise.noise(x * 6, z * 6), z];
        };
        for (let j = 0; j <= R; j++) for (let i = 0; i < A; i++) {
          const r = j / R, a = (i / A) * 6.28319, p = at(r, a), q = at(Math.min(r + 0.04, 1), a), s = at(Math.max(r, 0.05), a + 0.05), p2 = at(Math.max(r, 0.05), a);
          const U = [q[0] - p[0] || 0.001, q[1] - p[1], q[2] - p[2] || 0.001], V = [s[0] - p2[0], s[1] - p2[1], s[2] - p2[2]];
          let n = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
          const l = Math.hypot(...n) || 1, sg = n[1] < 0 ? -1 : 1;
          n = r < 0.99 && l > 1e-9 ? n.map((v) => (v * sg) / l) : [Math.cos(a), 0.4, Math.sin(a)];
          pos.push(...p); nor.push(...n);
          if (j < R) { const i1 = (i + 1) % A, o = base + j * A; idx.push(o + i, o + i1, o + A + i, o + i1, o + A + i1, o + A + i); }
        }
      });
      const g = new THREE.BufferGeometry();
      const n = pos.length / 3;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? 0 : 8)), 2));
      g.setIndex(idx);
      add(new THREE.Mesh(g, mat), solid);

      const light = { sunDir: L, sun: [1, 1, 1], sky: [1, 1, 1], ground: [1, 1, 1] };
      // x, z, half width, height, turn, lean
      const stones = [
        [[-4.0, -9.3, 0.62, 1.75, 0.3, 0.1], [-2.8, -8.8, 0.62, 0.85, 1.4, -0.08], [-4.9, -8.7, 0.5, 0.55, 2.2, 0.05]],
        [[3.4, -11.2, 1.05, 0.8, 0.2, 0.03], [4.7, -11.4, 0.5, 1.3, 0.9, -0.1], [4.2, -10.6, 0.36, 0.4, 2, 0]],
        [[0.95, -5.95, 0.52, 0.52, 0.5, 0.04]],
        [[8.3, -7.6, 0.72, 1.15, 1.1, 0.07], [7.3, -7.1, 0.5, 0.5, 0.3, -0.05]],
        [[-9.4, -12.4, 0.7, 0.95, 0.7, 0.05], [-6.7, -11.2, 0.42, 0.42, 1.9, 0]],
      ].flat();
      const shapes = [0, 1, 2].map(() => { const b = boulder({ rng: small, noise, light, stone: [1, 1, 1], stoneDark: [1, 1, 1], detail: 9, squash: 1, rough: 0.2, cuts: 9 }); b.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(b.attributes.position.count * 2).map((_, i) => (i % 2 ? 0 : 7)), 2)); b.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(b.attributes.position.count * 3).fill(1), 3)); return b; });
      shapes.forEach((shape, k) => {
        const mine = stones.filter((_, i) => i % 3 === k);
        const m = new THREE.InstancedMesh(shape, mat, mine.length), o = new THREE.Object3D();
        mine.forEach(([x, z, w, h, turn, lean], i) => {
          o.position.set(x, BED + h * 0.34, z);
          o.rotation.set(lean, turn, lean * 0.7);
          o.scale.set(w * 2, h * 1.5, w * 1.75);
          o.updateMatrix();
          m.setMatrixAt(i, o.matrix);
          m.setColorAt(i, new THREE.Color(0.85 + 0.3 * ((i * 0.37 + k * 0.21) % 1), 1, 1));
        });
        add(m, solid);
      });
    }

    // ------------------------------------------------------------------ wall, lantern, house, room
    const b = builder();
    const clay = lin('#c89a62'), tile = lin('#4a4e54'), post = lin('#3a2a20'), dark = lin('#2a1e18'), rush = lin('#b4aa6c'), rushDark = lin('#1c2430'), paper = lin('#f2e8d6'), granite = lin('#9a958c');
    {
      const T = BED + 1.95;
      const run = (len, at) => { // a stretch of wall along local x, facing local +z
        at();
        b.box(0, BED + 0.12, 0, len, 0.3, 0.62, granite, 6);
        b.box(0, (BED + 0.2 + T) / 2, 0, len, T - BED - 0.2, 0.44, clay, 3);
        for (let i = 0; i <= Math.round(len / 3.7); i++) b.box(-len / 2 + (i * len) / Math.round(len / 3.7), (BED + T) / 2, 0.02, 0.16, T - BED, 0.5, post, 1);
        b.box(0, T + 0.02, 0, len, 0.14, 0.6, post, 1);
        for (const s of [-1, 1]) b.quad([-len / 2, T + 0.08, s * 0.72], [len / 2, T + 0.08, s * 0.72], [len / 2, T + 0.5, 0], [-len / 2, T + 0.5, 0], tile, 4);
        const n = Math.round(len / 0.27);
        const S = 6;
        for (let i = 0; i < n; i++) {
          const x = -len / 2 + (i + 0.5) * 0.27;
          for (let k = 0; k < S; k++) {
            const a0 = (k / S) * Math.PI, a1 = ((k + 1) / S) * Math.PI, R = 0.07;
            const p = (a, e) => [x + Math.cos(a) * R, (e ? T + 0.49 : T + 0.1) + Math.sin(a) * R, e ? 0.02 : 0.76];
            b.quad(p(a0, 0), p(a0, 1), p(a1, 1), p(a1, 0), tile, 4);
            b.quad([x, T + 0.1, 0.765], p(a0, 0), p(a1, 0), [x, T + 0.1, 0.765], tile.map((v) => v * 1.5), 4);
          }
        }
        b.box(0, T + 0.58, 0, len, 0.16, 0.3, tile, 4);
        b.box(0, T + 0.68, 0, len + 0.1, 0.07, 0.2, tile.map((v) => v * 1.3), 4);
      };
      run(SIDE * 2 + 1, () => b.at(0, 0, WALL));
      run(16, () => b.at(SIDE, 0, WALL + 8, -Math.PI / 2));
      run(16, () => b.at(-SIDE, 0, WALL + 8, Math.PI / 2));
      // the lantern: a post, a tray, a small house for the flame, and a hat turned up at the corners
      b.at(LAMP[0], BED + 0.1, LAMP[1], 0.35);
      const six = Math.PI / 6;
      b.lathe(0, 0, 0, [[0.34, 0], [0.36, 0.14], [0.2, 0.22]], 6, granite, 6);
      b.lathe(0, 0.2, 0, [[0.15, 0], [0.13, 0.32], [0.14, 0.6]], 14, granite, 6);
      b.lathe(0, 0.78, 0, [[0.14, 0], [0.33, 0.1], [0.33, 0.18], [0.2, 0.2]], 6, granite, 6);
      for (let i = 0; i < 6; i++) { const a = i * 2 * six; b.box(Math.cos(a) * 0.2, 1.12, -Math.sin(a) * 0.2, 0.075, 0.32, 0.075, granite, 6); }
      b.lathe(0, 0.98, 0, [[0.13, 0], [0.13, 0.28]], 6, M.lamp ? lin('#ffb060') : dark, 0, M.lamp ? 1.6 + 2 * M.lamp : 0);
      b.lathe(0, 1.27, 0, [[0.3, 0.0], [0.47, 0.03], [0.5, 0.1], [0.28, 0.2], [0.12, 0.33], [0.08, 0.36]], 6, granite, 6);
      b.lathe(0, 1.62, 0, [[0.07, 0], [0.11, 0.06], [0.09, 0.14], [0.02, 0.22], [0, 0.23]], 10, granite, 6);
      // a stepping stone up to the boards
      b.at(-1.6, BED, -0.75, 0.05);
      b.lathe(0, 0, 0, [[0.72, 0], [0.74, 0.16], [0.68, 0.23], [0, 0.25]], 9, granite, 6);
    }
    {
      // veranda front, posts and eaves
      b.home();
      b.box(0, -0.1, -0.02, 18, 0.18, 0.12, dark, 1);
      b.box(0, -0.36, 0.3, 18, 0.5, 0.06, dark.map((v) => v * 0.4), 1);
      for (const x of [-7.4, 7.1]) b.box(x, 1.9, 0.06, 0.17, 4.2, 0.17, post, 1);
      for (const x of [-5.6, 5.8]) b.box(x, 1.6, 2.7, 0.14, 3.6, 0.14, post, 1);
      b.box(0, 3.86, 0.06, 18, 0.22, 0.2, post, 1);
      b.box(0, 3.64, -1.3, 18, 0.2, 0.07, post, 1);
      for (let i = 0; i < 38; i++) { const x = -8.8 + i * 0.475; b.quad([x - 0.035, 3.6, -1.34], [x + 0.035, 3.6, -1.34], [x + 0.035, 4.5, 2.8], [x - 0.035, 4.5, 2.8], post, 1); b.box(x, 3.65, -1.33, 0.07, 0.09, 0.03, post, 1); for (const s of [-1, 1]) b.quad([x + s * 0.035, 3.6, -1.34], [x + s * 0.035, 4.5, 2.8], [x + s * 0.035, 4.6, 2.8], [x + s * 0.035, 3.7, -1.34], post, 1); }
      b.quad([-9, 3.71, -1.4], [9, 3.71, -1.4], [9, 4.62, 2.8], [-9, 4.62, 2.8], lin('#5a4030'), 1);
      b.quad([-9, 3.74, -1.44], [9, 3.74, -1.44], [9, 4.8, 2.8], [-9, 4.8, 2.8], tile, 4);
      // lintel and grooves the screens slide in, and the wall over them
      b.box(0, 2.78, 2.7, 15, 0.14, 0.16, post, 1);
      b.box(0, 0.02, 2.7, 15, 0.05, 0.18, post, 1);
      b.box(0, 3.5, 2.72, 15, 1.66, 0.05, lin('#b8a888'), 3);
      b.box(0, 3.9, 6, 15, 0.05, 6.6, lin('#5a4030'), 1);
      // tatami with their cloth borders
      for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) {
        const x = -7.6 + i * 1.9, z = 2.82 + j * 0.95;
        b.box(x + 0.95, 0.0, z + 0.475, 1.88, 0.06, 0.945, rush.map((v) => v * (0.92 + 0.16 * ((i * 3 + j * 5) % 4) / 3)), 5);
        for (const e of [0.03, 0.915]) b.box(x + 0.95, 0.032, z + e, 1.88, 0.006, 0.055, rushDark, 0);
      }
      // the screens: paper on a lattice, a plain board at the foot
      const screen = (x, z, w) => {
        b.at(x, 0.05, z);
        const H = 2.66;
        for (const s of [-1, 1]) b.box(s * (w / 2 - 0.025), H / 2, 0, 0.05, H, 0.04, post, 1);
        b.box(0, H - 0.03, 0, w, 0.06, 0.04, post, 1); b.box(0, 0.03, 0, w, 0.06, 0.04, post, 1);
        b.box(0, 0.25, 0, w - 0.08, 0.42, 0.02, lin('#6a4a32'), 1); b.box(0, 0.48, 0, w, 0.05, 0.036, post, 1);
        b.quad([-w / 2 + 0.03, 0.48, -0.008], [w / 2 - 0.03, 0.48, -0.008], [w / 2 - 0.03, H - 0.04, -0.008], [-w / 2 + 0.03, H - 0.04, -0.008], paper, 2);
        for (let i = 1; i < 4; i++) b.box((i / 4 - 0.5) * (w - 0.06), 1.56, 0.008, 0.013, 2.14, 0.018, post, 1);
        for (let i = 1; i < 8; i++) b.box(0, 0.5 + (i * 2.12) / 8, 0.006, w - 0.08, 0.012, 0.016, post, 1);
      };
      for (const [x, z] of [[-3.22, 2.67], [-4.6, 2.73], [3.3, 2.67], [4.8, 2.73]]) screen(x, z, 0.96 * 1.75);
    }
    add(new THREE.Mesh(b.geometry(), mat), solid);

    // ------------------------------------------------------------------------------- the maple
    const light = { sunDir: L, sun: lin(M.sun[0], M.sun[1] * 0.8), sky: lin(M.skyL[0], M.skyL[1] * 1.3), ground: lin(M.bounce[0], M.bounce[1] * 1.3) };
    const crownMat = foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(M.tint, M.glow) });
    {
      const bark = surfaces(atmo, {
        name: 'Bark', uniforms: shared, pars: GARDEN_GLSL, light: LIGHT,
        code: /* glsl */ `
          float ba = atan(N.x, abs(N.z) < 1e-4 ? 1e-4 : N.z);
          float rr = dsNoise(vec2(ba * 4.0 + vP.z, vP.y * 2.6)) * 0.5 + dsNoise(vec2(ba * 13.0, vP.y * 7.0)) * 0.5;
          c = mix(vec3(0.1, 0.085, 0.075), vec3(0.3, 0.28, 0.25), rr);
          c = mix(c, vec3(0.11, 0.16, 0.04), smoothstep(0.55, 0.75, dsNoise(vP.xy * 2.6 + vP.z) + 0.25 * N.y) * 0.8);
          N += vec3(cos(ba), 0.0, -sin(ba)) * (rr - 0.5) * 1.1;
          if (uSnow > 0.0) c = mix(c, vec3(0.86, 0.89, 0.95), smoothstep(0.3, 0.6, N.y));`,
      });
      const make = (cards, y, r, h, puffs) => leafyTree({
        rng: small, light, bark: [0.1, 0.1, 0.1], dark: lin(M.leaf[0]), leaf: lin(M.leaf[1]), tip: lin(M.leaf[2]),
        crown: { y, r, h }, fork: 0.24, lean: 0.12, trunk: 0.03, limbs: 7, sides: 10, puffs, puffSize: [0.055, 0.1], cards, cardSize: 0.05, density: 6, translucency: 0.7, droop: 0.7, reach: 0.95, up: 0.5,
      });
      const hero = make(COARSE ? 2000 : 3900, 0.66, 0.62, 0.22, 44);
      const card = hero.attributes.aCard;
      let w = 0;
      while (card.getX(w) < -0.5) w++;
      hero.addGroup(0, w, 0);
      hero.addGroup(w, card.count - w, 1);
      const spot = [{ x: TREE[0], z: TREE[1], y: BED + 0.3, k: 8.8, yaw: 0, tz: -0.13, tx: 0.07 }];
      const t = plant(hero, [bark, crownMat], spot, () => 0, {});
      add(t);
      leaves.push(t);
      // others look over the wall
      const over = leafyTree({ rng: small, light, bark: [0.08, 0.07, 0.06], dark: lin(M.back[0]), leaf: lin(M.back[1]), tip: lin(M.back[2]), puffs: 16, cards: COARSE ? 420 : 700, cardSize: 0.1, crown: { y: 0.6, r: 0.4, h: 0.36 }, limbs: 4, sides: 4, density: 5 });
      const list = [];
      for (let i = 0; i < 26; i++) list.push({ x: lerp(-30, 30, (i + small.next()) / 26), z: -18.5 - small.next() * 14, y: BED - 0.5, k: small.range(5.5, 9.5), w: small.range(0.9, 1.3), yaw: small.range(-0.5, 0.5), tint: small.range(0.75, 1.15) });
      add(plant(over, foliageMaterial(atmo, { shape: 'leaf', cells: 5, glow: lin(M.tint, M.glow * 0.5) }), list, () => 0, { rng: small }));
      const red = plant(hero.clone(), [bark, crownMat], [{ x: 9.5, z: -20, y: BED - 0.4, k: 7.5, yaw: 0.5 }, { x: 19, z: -26, y: BED, k: 9, yaw: -0.4 }], () => 0, {});
      add(red);
    }

    // ------------------------------------------------------------------------------- the hills
    for (const [dist, high, seed, k] of [[95, 13, 3, 0.75], [170, 30, 11, 1], [300, 62, 23, 1.2]]) {
      const N = 90, pos = [], idx = [];
      for (let i = 0; i <= N; i++) {
        const a = lerp(-0.85, 0.85, i / N), x = Math.sin(a) * dist, z = -Math.cos(a) * dist;
        const h = high * (0.62 + 0.5 * fbm2(noise, a * 3.1 + seed, seed, 5)) + (dist < 100 ? 0.9 * Math.abs(noise.noise(a * 60, seed)) : 0);
        pos.push(x, -4, z, x, Math.max(h, 0), z);
        if (i < N) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 2, i * 2 + 3, i * 2 + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      add(new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'Hills', side: THREE.DoubleSide, uniforms: { ...atmo.uniforms, uInk: { value: v3(lin(M.back[1], 0.55 * k).map((v, i) => v * (M.sun[1] * 0.16 + M.skyL[1] * 0.4) + lin(M.sky.zenith)[i] * 0.12)) } },
        vertexShader: 'varying vec3 vView; varying vec3 vP; void main() { vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
        fragmentShader: `${NOISE_GLSL}${ATMO_GLSL} uniform vec3 uInk; varying vec3 vView; varying vec3 vP;
          void main() { float n = dsFbm(vP.xy * ${(6 / high).toFixed(3)} + vP.z * 0.1); gl_FragColor = vec4(atmoFog(uInk * (0.6 + 0.8 * n), vView), 1.0); }`,
      })));
    }

    // -------------------------------------------------------------------- leaves let go by the tree
    if (M.fall) {
      const lobes = [[0, 1], [0.8, 0.86], [1.65, 0.62], [2.5, 0.34], [-2.5, 0.34], [-1.65, 0.62], [-0.8, 0.86]].sort((p, q) => p[0] - q[0]);
      const pos = [];
      lobes.forEach(([a, r]) => { const P = (t, k) => [Math.sin(t) * k * 0.5, 0.03 * k, -Math.cos(t) * k * 0.5]; pos.push(0, 0, 0, ...P(a - 0.34, r * 0.42), ...P(a, r), 0, 0, 0, ...P(a, r), ...P(a + 0.34, r * 0.42)); });
      const n = pos.length / 3, g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      const paintLeaf = surfaces(atmo, { name: 'Leaves', uniforms: shared, pars: GARDEN_GLSL, code: 'thin = 0.6; c *= 0.8 + 0.4 * dsNoise(vL.xz * 9.0);', light: LIGHT });
      const lying = M.fall * 4, air = Math.ceil(M.fall / 3);
      const m = new THREE.InstancedMesh(g, paintLeaf, lying + air), o = new THREE.Object3D(), col = new THREE.Color();
      for (let i = 0; i < lying; i++) {
        const boards = i % 9 === 0;
        const a = small.next() * 6.28, r = 6.5 * Math.sqrt(small.next());
        const x = boards ? small.range(-3, 3.2) : TREE[0] + 2.4 + Math.cos(a) * r * 1.5, z = boards ? small.range(0.1, 1.9) : clamp(TREE[1] + 3 + Math.sin(a) * r, WALL + 0.5, -1.2);
        const isle = ISLES.some(([cx, cz, rx, rz]) => Math.hypot((x - cx) / rx, (z - cz) / rz) < 1);
        o.position.set(x, boards ? 0.012 : BED + (isle ? 0.22 : 0.035), z);
        o.rotation.set(small.range(-0.35, 0.35), small.next() * 6.28, small.range(-0.35, 0.35));
        o.scale.setScalar(small.range(0.1, 0.16));
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
        m.setColorAt(i, col.set(small.pick([M.leaf[1], M.leaf[1], M.leaf[2]])).multiplyScalar(small.range(0.7, 1.1)));
      }
      const fly = Array.from({ length: air }, (_, i) => ({ p: small.next(), q: small.next(), x: small.range(-7.5, 1.5), z: small.range(-11, -2), s: small.range(0.12, 0.17) }));
      fly.forEach((_, i) => m.setColorAt(lying + i, col.set(small.pick([M.leaf[1], M.leaf[2]]))));
      add(m);
      addUpdater((t) => {
        fly.forEach((f, i) => {
          const k = (t * (0.055 + 0.02 * f.q) + f.p) % 1, a = t * (0.9 + f.q);
          o.position.set(f.x + k * 3.4 + 0.5 * Math.sin(a), lerp(5.6, BED + 0.03, k), f.z + k * 1.6 + 0.4 * Math.cos(a * 0.8));
          o.rotation.set(0.9 * Math.sin(a * 1.3), a * 0.7, 0.8 * Math.cos(a * 1.1));
          o.scale.setScalar(f.s * Math.min(1, k * 12, (1 - k) * 30));
          o.updateMatrix();
          m.setMatrixAt(lying + i, o.matrix);
        });
        m.instanceMatrix.needsUpdate = true;
      });
    }
    if (M.flakes) scene.add(snowfall(atmo, small, COARSE ? 350 : 800, addUpdater));

    still.shoot(solid);
    leafy.shoot(leaves);

    // ------------------------------------------------------------------- the boards, polished by feet
    {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2()), k = COARSE ? 0.35 : 0.5;
      const floor = new Reflector(new THREE.PlaneGeometry(18, 2.64), { shader: FloorShader, textureWidth: Math.max(256, Math.floor(size.x * k)), textureHeight: Math.max(256, Math.floor(size.y * k)), clipBias: 0.001 });
      for (const src of [atmo.uniforms, shared]) for (const key in src) floor.material.uniforms[key] = src[key];
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(0, 0, 1.3);
      floor.frustumCulled = false;
      scene.add(floor);
    }

    return {
      post: { exposure: M.exposure, bloom: M.post, vignette: 0.34, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.2 - camera.aspect) / 0.65, 0, 1);
        const s = Math.sin(t * 0.042), c = Math.cos(t * 0.029);
        pos.set(0.2 + 0.5 * s, 1.5 + 0.08 * c, 6.1 - 0.4 * (1 - Math.cos(t * 0.023)));
        target.set(lerp(-0.12, -3.2, tall) + 0.3 * s, 0.55 + 0.4 * tall + 0.12 * c, -9);
      },
    };
  },
};

const FloorShader = {
  name: 'Veranda',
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
  fragmentShader: NOISE_GLSL + ATMO_GLSL + GARDEN_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uSunC;
    uniform vec3 uSkyC;
    uniform vec3 uBounceC;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      // long boards side by side, each a little hollowed
      float k = vP.z / 0.222, id = floor(k), f = fract(k) - 0.5;
      float h = dsHash12(vec2(id, 3.0));
      float g = dsNoise(vec2(vP.x * 1.4 + h * 40.0, vP.z * 60.0)) * 0.6 + dsNoise(vec2(vP.x * 4.0 + h * 9.0, vP.z * 170.0)) * 0.4;
      float ring = dsNoise(vec2(vP.x * 0.5 + h * 20.0, f * 5.0 + h * 7.0));
      vec3 wood = mix(vec3(0.035, 0.016, 0.009), vec3(0.13, 0.062, 0.03), g * 0.6 + ring * 0.4) * (0.8 + 0.4 * h);
      float gw = clamp(fwidth(k), 0.004, 0.5);
      float gap = smoothstep(0.482 - gw * 1.3, 0.49, abs(f)) * clamp(0.03 / gw, 0.35, 1.0);
      float s = shade(vP, vec3(0.0, 1.0, 0.0));
      vec3 col = wood * (uSunC * s * max(uSunDir.y, 0.0) + uSkyC * 0.5 + uBounceC * 0.5);
      float worn = dsNoise(vP.xz * vec2(0.9, 2.6));
      vec2 bend = vec2((dsNoise(vec2(vP.x * 3.0, vP.z * 26.0)) - 0.5) * 0.006, f * 0.016 + (g - 0.5) * 0.007);
      vec2 st = vUv.xy / max(vUv.w, 1e-3) + bend;
      vec3 refl = vec3(0.0);
      for (int i = 0; i < 5; i++) refl += min(textureLod(tDiffuse, clamp(st + vec2(0.0, (float(i) - 2.0) * (0.003 + 0.005 * worn)), 0.002, 0.998), 0.0).rgb, 2.5) * 0.2;
      vec3 V = cameraPosition - vP;
      V /= max(length(V), 1e-3);
      float fres = 0.16 + 0.84 * pow(1.0 - clamp(V.y, 0.0, 1.0), 2.6);
      col = mix(col, refl * mix(vec3(1.0), vec3(1.0, 0.86, 0.72), 0.5), fres * (0.55 + 0.25 * worn) * (1.0 - 0.8 * gap));
      col *= 1.0 - 0.75 * gap;
      if (uSnow > 0.0) col = mix(col, vec3(0.86, 0.89, 0.95) * (uSkyC + uSunC * s * 0.4), smoothstep(0.42, 0.1, vP.z + dsNoise(vP.xz * 5.0) * 0.35) * 0.9);
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`.replace('smoothstep(0.42, 0.1, vP.z + dsNoise(vP.xz * 5.0) * 0.35)', '(1.0 - smoothstep(0.1, 0.42, vP.z + dsNoise(vP.xz * 5.0) * 0.35))'),
};

// big slow flakes over the garden, never under the roof
function snowfall(atmo, rng, count, addUpdater) {
  const p = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) p.set([rng.range(-14, 14), rng.next(), rng.range(-17, -1.6), rng.next()], i * 4);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  g.setAttribute('aP', new THREE.BufferAttribute(p, 4));
  const uPx = { value: 700 };
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'Flakes', uniforms: { uTime: atmo.uniforms.uTime, uPx }, transparent: true, depthWrite: false,
    vertexShader: `attribute vec4 aP; uniform float uTime; uniform float uPx; varying float vA;
      void main() { float y = 8.0 - mod(aP.y * 9.0 + uTime * (0.45 + 0.3 * aP.w), 9.0); float t = uTime * (0.5 + aP.w);
        vec4 mv = viewMatrix * vec4(aP.x + 0.35 * sin(t + aP.w * 40.0), y, aP.z + 0.3 * cos(t * 0.8 + aP.w * 20.0), 1.0);
        gl_Position = projectionMatrix * mv; gl_PointSize = max((0.035 + 0.03 * aP.w) * uPx / max(-mv.z, 0.5), 1.0); vA = 0.85; }`,
    fragmentShader: 'varying float vA; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float a = 1.0 - smoothstep(0.3, 1.0, r); if (a < 0.02) discard; gl_FragColor = vec4(vec3(0.95, 0.96, 1.0), a * vA); }',
  }));
  m.frustumCulled = false;
  m.renderOrder = 9;
  addUpdater((t, camera, h) => { uPx.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360)); });
  return m;
}
