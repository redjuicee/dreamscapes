import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { foliageMaterial, leafyTree, plant } from '../flora.js';
import { DEG, clamp, lerp, lin, makeRng, smoothstep, sunDirection } from '../util.js';

// Above the city at first light. Only the tops of the towers stand clear; everything else lies under
// a sea of fog that pours between them like a slow river. The fog is a real surface with billows,
// lit by the low sun and crossed by the long shadows of the towers, and every tower fades into the
// same fog at its foot, so there is no line where the two meet.
//
// Units are metres. The street is at 0, the fog lies near 200, the camera floats near 335.

const BASE = 196; // mean level of the fog
const MAP = 4200; // side of the square the tower shadows are painted on
const MAP_Z = -1500; // its centre

const MOODS = {
  sunrise: {
    sky: { zenith: '#2a56a8', horizon: '#f8a070', ground: '#a87a8a', skyCurve: 0.42, sun: ['#ffa858', 2.0], sunEl: 6.5, sunAz: 31, glow: [0.38, 12, 16, 0.6], horizonGlow: 0.32, stars: 0 },
    clouds: { cover: 0.34, lit: ['#ffc09a', 1.0], shade: '#7a80b0', opacity: 0.65 },
    fog: { density: 0.00036, falloff: 0.0065, tint: ['#c08aa0', 0.35] },
    fogLit: ['#ffae70', 1.75], fogShade: ['#6078cc', 0.46], fogDeep: ['#41529c', 0.36], glow: ['#ffb060', 0], sunK: 3.4, ambient: ['#6c84d8', 0.5],
    lit: 0.1, win: ['#ffc070', 1.7], beacon: 7, exposure: 0.88, bloom: [0.42, 0.5, 1.0], rays: { strength: 0.22, threshold: 2.2, tint: '#ffd8a8' },
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0c1028', gain: '#fff4e6' },
  },
  bluehour: {
    sky: { zenith: '#0e1e5c', horizon: '#ff8a70', ground: '#4a4a80', skyCurve: 0.32, sun: ['#ff9068', 0.95], sunEl: -2, sunAz: 16, glow: [0.45, 5, 0, 1], horizonGlow: 0.8, stars: 0.25 },
    clouds: { cover: 0.3, lit: ['#ff9a90', 0.7], shade: '#3a3a78', opacity: 0.7 },
    fog: { density: 0.0005, falloff: 0.0075, tint: ['#6a6aae', 0.35] },
    fogLit: ['#f0a0b0', 0.62], fogShade: ['#4a62b8', 0.42], fogDeep: ['#2c3c84', 0.36], glow: ['#ffa858', 0.22], sunK: 0.35, ambient: ['#6a80d8', 0.55],
    lit: 0.34, win: ['#ffc070', 2.3], beacon: 9, exposure: 1.0, bloom: [0.5, 0.5, 0.95],
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a0c2c', gain: '#fff4f0' },
  },
  night: {
    sky: { zenith: '#030818', horizon: '#1e2c5a', ground: '#1a1a30', skyCurve: 0.5, sun: ['#8aa0ff', 0.12], sunEl: 30, sunAz: -30, glow: [0, 4, 0, 1], horizonGlow: 0.1, stars: 0.9, milkyWay: 0.55 },
    clouds: { cover: 0.05, lit: ['#5a6aa0', 0.3], shade: '#10142c', opacity: 0.4 },
    moon: { color: ['#fff0d4', 2.4], sizeDeg: 1.25, phase: 0.45 },
    fog: { density: 0.0004, falloff: 0.0075, tint: ['#1e2850', 0.4] },
    fogLit: ['#8aa4f0', 0.2], fogShade: ['#26356c', 0.3], fogDeep: ['#16204a', 0.3], glow: ['#ff9a3a', 1.1], sunK: 0.22, ambient: ['#3a4c94', 0.34],
    lit: 0.42, win: ['#ffc478', 2.6], beacon: 10, exposure: 1.05, bloom: [0.55, 0.55, 0.9],
    grade: { contrast: 1.14, saturation: 1.12, lift: '#060820', gain: '#fff4e8' },
  },
  silver: {
    sky: { zenith: '#3a78c8', horizon: '#b4d4ec', ground: '#90aac8', skyCurve: 0.5, sun: ['#ffe8c0', 1.6], sunEl: 15, sunAz: -36, glow: [0.3, 12, 18, 0.55], horizonGlow: 0.15, stars: 0 },
    clouds: { cover: 0.42, lit: ['#ffffff', 1.0], shade: '#9ab0cc', opacity: 0.8 },
    fog: { density: 0.00048, falloff: 0.0075, tint: ['#cfe0f0', 0.2] },
    fogLit: ['#fff0dc', 1.05], fogShade: ['#6c94d0', 0.6], fogDeep: ['#4a74b8', 0.42], glow: ['#ffffff', 0], sunK: 2.9, ambient: ['#8cacdc', 0.6],
    lit: 0.03, win: ['#ffd8a0', 1.4], beacon: 5, exposure: 0.82, bloom: [0.35, 0.5, 1.05], rays: { strength: 0.14, threshold: 2.2, tint: '#fff4e0' },
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a1424', gain: '#fffaf2' },
  },
};

// ---------------------------------------------------------------------------------------------
// The fog. fogH is its height at a place; everything that touches it asks the same function.

const FOG_GLSL = /* glsl */ `
uniform sampler2D uShadow;
uniform vec3 uFogLit;
uniform vec3 uFogShade;
uniform vec3 uFogDeep;
uniform vec3 uCityGlow;
// rounded heads of cloud with soft creases between them (a smoothed cell pattern), 0..1
float puffs(vec2 p) {
  vec2 id = floor(p), f = fract(p);
  float s = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    float h = dsHash12(id + g);
    vec2 o = g + 0.18 + 0.64 * vec2(h, fract(h * 57.31)) - f;
    s += exp(-5.5 * dot(o, o)) * (0.65 + 0.7 * fract(h * 131.7));
  }
  return clamp(1.0 + log(max(s, 1e-3)) / 5.5, 0.0, 1.2);
}
float fogH(vec2 p, int oct) {
  // the whole sheet slides past; great swells, then heads riding on them a little faster
  vec2 flow = vec2(uTime * 5.0, uTime * 2.2);
  vec2 q = (p + flow) * 0.00125;
  float low = dsNoise(q) * 0.6 + dsNoise(q * 2.4 + 5.0) * 0.4;
  float h = ${BASE}.0 - 22.0 + (low - 0.5) * 112.0;
  if (oct < 1) return h + 24.0;
  vec2 w = vec2(dsNoise(p * 0.006 + 3.0 + uTime * 0.012), dsNoise(p * 0.006 + 17.0 - uTime * 0.01)) - 0.5;
  vec2 b = p + flow * 1.3 + w * 60.0;
  float lump = 0.45 + 1.1 * low;
  h += 40.0 * lump * puffs(b / vec2(150.0, 112.0));
  if (oct > 1) h += 18.0 * lump * puffs(b / 52.0 + 7.0 + uTime * 0.02);
  if (oct > 2) h += 5.0 * puffs((b + w * 30.0) / 21.0 + 3.0 - uTime * 0.03);
  if (oct > 3) h += 1.3 * puffs((b + w * 30.0) / 8.7 + uTime * 0.05);
  return h;
}
float towerShade(vec2 p) {
  vec2 uv = (p - vec2(0.0, ${MAP_Z}.0)) / ${MAP}.0 + 0.5;
  vec2 e = smoothstep(vec2(0.0), vec2(0.06), uv) * (1.0 - smoothstep(vec2(0.94), vec2(1.0), uv));
  return 1.0 - texture2D(uShadow, clamp(uv, 0.0, 1.0)).r * e.x * e.y;
}
// lit: how much sun this bit of fog catches; relief: how far it stands above its surroundings
vec3 fogColour(vec2 p, float lit, float relief) {
  vec3 c = mix(uFogDeep, uFogShade, smoothstep(-0.7, 0.35, relief));
  c += uFogLit * lit * (0.35 + 0.65 * smoothstep(-0.8, 0.5, relief));
  // the lights of the streets, welling up brightest where the fog is thin
  float blocks = dsNoise(p * 0.0042 + 9.0) * dsNoise(p * 0.0016 + 2.0) * 2.0;
  float thin = 1.0 - smoothstep(-0.9, 0.7, relief);
  vec3 lamp = mix(uCityGlow, uCityGlow.bgr * vec3(0.7, 0.75, 1.0), smoothstep(0.55, 0.8, dsNoise(p * 0.0021 + 31.0)) * 0.75);
  c += lamp * (0.1 + 1.25 * blocks * blocks) * (0.3 + thin);
  return c;
}
`;

// The colour of the fog's surface at p. The feet of the towers ask for it too, so they end in exactly
// the fog that laps against them.
const SEA_GLSL = /* glsl */ `
vec3 seaColour(vec2 p, vec3 V, float dist, float h, int oct) {
  float e = 5.0 + dist * 0.007;
  vec3 N = vec3(h - fogH(p + vec2(e, 0.0), oct), e, h - fogH(p + vec2(0.0, e), oct));
  N /= max(length(N), 1e-3);
  vec2 sd = uSunDir.xz / max(length(uSunDir.xz), 1e-3);
  float up = max(uSunDir.y, 0.05) / max(length(uSunDir.xz), 0.05);
  // is something between here and the sun? two looks along the way
  float block = max(fogH(p + sd * 34.0, 2) - h - 34.0 * up, fogH(p + sd * 105.0, 1) - h - 105.0 * up + 6.0);
  float open = 1.0 - smoothstep(-8.0, 26.0, block);
  // fog scatters: light wraps round the billows and soaks in at their edges
  float nl = dot(N, uSunDir);
  float lit = (0.25 * smoothstep(-0.3, 0.3, nl) + 1.15 * smoothstep(0.06, 0.62, nl)) * (0.25 + 0.75 * open);
  float edge = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.5);
  float ahead = pow(max(dot(-V, uSunDir), 0.0), 4.0);
  lit += edge * ahead * 0.55 * open;
  lit *= 0.12 + 0.88 * towerShade(p);
  float relief = (h - ${BASE}.0) / 46.0 + (N.y - 0.75) * 0.8;
  // vapour is never smooth: soft mottling that drifts across the heads and thins with distance
  float mot = dsFbm((p + vec2(uTime * 7.0, uTime * 3.0)) * 0.021 + 1.5 * vec2(dsNoise(p * 0.011), dsNoise(p * 0.011 + 9.0))) - 0.48;
  mot *= 1.0 - smoothstep(500.0, 1800.0, dist);
  lit *= 1.0 + 1.1 * mot;
  relief += mot * 1.5;
  return fogColour(p, lit, relief);
}
`;

function fogSea(atmo, shared, light) {
  const n = light ? 170 : 250;
  const g = new THREE.PlaneGeometry(2, 2, n, n);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.ShaderMaterial({
    name: 'FogSea',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader:
      NOISE_GLSL + 'uniform float uTime;\n' + FOG_GLSL + /* glsl */ `
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        vec2 g = position.xz;
        vec2 m = sign(g) * (exp(abs(g) * 4.6) - 1.0) / (exp(4.6) - 1.0) * 9000.0;
        m.y -= 260.0;
        float d = length(m);
        vP = vec3(m.x, mix(fogH(m, 2), ${BASE}.0, smoothstep(3500.0, 8000.0, d)), m.y);
        vec4 mv = viewMatrix * vec4(vP, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FOG_GLSL + SEA_GLSL + /* glsl */ `
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        float dist = length(vView);
        vec2 p = vP.xz;
        int oct = dist < 380.0 ? 4 : (dist < 1000.0 ? 3 : (dist < 2200.0 ? 2 : 1));
        vec3 V = -normalize((vec4(vView, 0.0) * viewMatrix).xyz);
        vec3 c = seaColour(p, V, dist, fogH(p, oct), oct);
        gl_FragColor = vec4(atmoFog(max(c, 0.0), vView), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  return mesh;
}

// Loose scarves of fog that ride above the sheet and drift past the towers.
function wisps(atmo, shared, rng, count) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const a = new Float32Array(count * 4);
  const b = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    a.set([rng.range(-900, 900), rng.range(4, 34), -rng.range(230, 1700), rng.range(70, 170)], i * 4);
    b.set([rng.next() * 60, rng.range(0.16, 0.34), rng.range(0.34, 0.6), rng.range(3, 7)], i * 4);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
  g.instanceCount = count;
  const m = new THREE.ShaderMaterial({
    name: 'Wisps',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader:
      NOISE_GLSL + 'uniform float uTime;\n' + FOG_GLSL + /* glsl */ `
      attribute vec4 aA;
      attribute vec4 aB;
      varying vec2 vQ;
      varying vec3 vI;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        vQ = position.xy;
        float x = mod(aA.x - uTime * aB.w + 900.0, 1800.0) - 900.0;
        vec3 c = vec3(x, 0.0, aA.z);
        c.y = fogH(c.xz, 1) + aA.y;
        vI = vec3(aB.x, aB.z * (1.0 - smoothstep(700.0, 890.0, abs(x))), aA.w);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += position.xy * aA.w * vec2(1.0, aB.y);
        vP = c + vec3(0.0, position.y * aA.w * aB.y, 0.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FOG_GLSL + /* glsl */ `
      varying vec2 vQ;
      varying vec3 vI;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        float r = dot(vQ, vQ);
        if (r > 1.0) discard;
        vec2 q = vQ * vec2(2.2, 0.8) + vI.x;
        float n = dsNoise(q + uTime * 0.03) * 0.55 + dsNoise(q * 2.6 - uTime * 0.05) * 0.3 + dsNoise(q * 6.0) * 0.15;
        float a = smoothstep(0.34, 0.8, n + 0.3 * (1.0 - r) - 0.08) * (1.0 - r) * (1.0 - r) * vI.y * 1.5;
        vec3 c = fogColour(vP.xz, 0.42 + 0.4 * vQ.y * 0.5, 0.5);
        gl_FragColor = vec4(atmoFog(max(c, 0.0), vView), clamp(a, 0.0, 0.7));
      }`,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1010;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Towers. Everything is lofted: a stack of outlines (rounded squares of any width, turn and
// roundness), skinned. aFac: metres round the outline, height, style, seed.
// styles: 0 stone with set-in windows, 1 curtain wall, 2 plain, 3 garden, 4 lamp, 5 fins

function towerKit() {
  const pos = [];
  const nor = [];
  const col = [];
  const fac = [];
  const outline = (s, n) => {
    // superellipse: e = 1 square with small chamfers ... 0 circle
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * Math.PI * 2;
      const c = Math.cos(a), d = Math.sin(a);
      const k = s.round ?? 0;
      const m = Math.max(Math.abs(c), Math.abs(d));
      const r = lerp(1 / m, 1, k);
      const [x, z] = [c * r * s.w * 0.5, d * r * (s.d ?? s.w) * 0.5];
      const t = s.turn ?? 0;
      out.push([x * Math.cos(t) - z * Math.sin(t) + (s.x ?? 0), x * Math.sin(t) + z * Math.cos(t) + (s.z ?? 0)]);
    }
    return out;
  };
  const kit = {
    ox: 0, oz: 0, yaw: 0, seed: 0,
    at(x, z, yaw = 0, seed = 0) {
      Object.assign(kit, { ox: x, oz: z, yaw, seed });
      return kit;
    },
    tri(a, b, c, n, colour, f) {
      const cs = Math.cos(kit.yaw), sn = Math.sin(kit.yaw);
      [a, b, c].forEach((p, i) => {
        pos.push(kit.ox + p[0] * cs + p[2] * sn, p[1], kit.oz - p[0] * sn + p[2] * cs);
        nor.push(n[0] * cs + n[2] * sn, n[1], -n[0] * sn + n[2] * cs);
        col.push(...colour);
        fac.push(f[i][0], f[i][1], f[i][2], kit.seed);
      });
    },
    // sections: [{ y, w, d?, round?, turn?, x?, z? }], bottom to top; style and colour of the skin; cap true to close it
    loft(sections, colour, style, { n = 24, cap = true, capStyle = 2, capColour = null } = {}) {
      const rings = sections.map((s) => outline(s, n));
      for (let j = 0; j < sections.length - 1; j++) {
        const [A, B] = [rings[j], rings[j + 1]];
        const [y0, y1] = [sections[j].y, sections[j + 1].y];
        let u = 0;
        for (let i = 0; i < n; i++) {
          const k = (i + 1) % n;
          const [a, b, c, d] = [[A[i][0], y0, A[i][1]], [A[k][0], y0, A[k][1]], [B[k][0], y1, B[k][1]], [B[i][0], y1, B[i][1]]];
          const ex = [b[0] - a[0], 0, b[2] - a[2]];
          const ey = [d[0] - a[0], y1 - y0, d[2] - a[2]];
          let N = [ey[1] * ex[2] - 0, ey[2] * ex[0] - ey[0] * ex[2], -ey[1] * ex[0]];
          const l = Math.hypot(...N);
          if (l < 1e-6) N = [0, 1, 0];
          else N = N.map((v) => v / l);
          const w = Math.hypot(ex[0], ex[2]);
          const f = [[u, y0, style], [u + w, y0, style], [u + w, y1, style], [u, y1, style]];
          kit.tri(a, c, b, N, colour, [f[0], f[2], f[1]]);
          kit.tri(a, d, c, N, colour, [f[0], f[3], f[2]]);
          u += w;
        }
      }
      if (cap) {
        const s = sections[sections.length - 1];
        const T = rings[rings.length - 1];
        const mid = [s.x ?? 0, s.y, s.z ?? 0];
        for (let i = 0; i < n; i++) {
          const k = (i + 1) % n;
          kit.tri(mid, [T[k][0], s.y, T[k][1]], [T[i][0], s.y, T[i][1]], [0, 1, 0], capColour ?? colour, [[0, s.y, capStyle], [0, s.y, capStyle], [0, s.y, capStyle]]);
        }
      }
    },
    box(x, y0, z, w, h, d, colour, style = 2) {
      kit.loft([{ y: y0, w, d, x, z }, { y: y0 + h, w, d, x, z }], colour, style, { n: 4 });
    },
    mast(x, y0, z, h, r = 0.7) {
      kit.loft([{ y: y0, w: r * 2, x, z, round: 1 }, { y: y0 + h * 0.6, w: r * 1.2, x, z, round: 1 }, { y: y0 + h, w: r * 0.4, x, z, round: 1 }], [0.35, 0.36, 0.4], 2, { n: 5 });
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aFac', new THREE.Float32BufferAttribute(fac, 4));
      return g;
    },
  };
  return kit;
}

function towerMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'FogTowers',
    side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec4 aFac;
      varying vec3 vC;
      varying vec4 vF;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vC = color;
        vF = aFac;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FOG_GLSL + SEA_GLSL + /* glsl */ `
      uniform vec3 uAmb;
      uniform float uSunK;
      uniform vec4 uWin;      // colour, share of windows lit
      varying vec3 vC;
      varying vec4 vF;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      // what the glass sees: sky above, the lit fog below
      vec3 mirror(vec3 R) {
        vec3 s = atmoBase(vec3(R.x, max(R.y, 0.0) + 0.02, R.z));
        float away = 0.5 - 0.5 * dot(R.xz, uSunDir.xz) / max(length(R.xz) * length(uSunDir.xz), 1e-3);
        s = mix(s, uZenith * 1.5 + uHorizon * vec3(0.10, 0.14, 0.26), away * 0.72);
        vec3 f = uFogShade * 0.8 + uFogLit * 0.3 + uCityGlow * 0.12;
        return mix(f, s, smoothstep(-0.12, 0.05, R.y));
      }
      float bar(float x, float w, float aa) { return smoothstep(w - aa, w + aa, abs(fract(x) - 0.5) * 2.0); }
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vP;
        float dist = max(length(V), 1e-3);
        V /= dist;
        float style = floor(vF.z + 0.5), seed = vF.w;
        float h = vP.y > 335.0 ? 230.0 : fogH(vP.xz, 2); // high up the fog can't reach: spare the work
        float over = vP.y - h;
        float sun = max(dot(N, uSunDir), 0.0) * uSunK * (0.3 + 0.7 * smoothstep(0.0, 90.0, over)) * step(0.0, uSunDir.y + 0.06);
        vec3 fill = uAmb * (0.6 + 0.4 * N.y) + (uFogLit * 0.16 + uFogShade * 0.1) * (0.6 - 0.4 * N.y) + uCityGlow * 0.12 * exp(-max(over, 0.0) / 70.0);
        vec3 col = vC * (fill + uSunColor * sun * 0.36);
        if (style < 1.5 && abs(N.y) < 0.75) {
          float glassy = style;
          float fl = mix(3.9, 4.1, glassy);
          float cw = mix(3.0, 1.7, glassy) * (0.85 + 0.4 * fract(seed * 7.3));
          vec2 g = vec2(vF.x / cw, vF.y / fl);
          vec2 fw = clamp(fwidth(g), 0.002, 2.0);
          float blur = smoothstep(0.45, 1.1, max(fw.x, fw.y));
          vec2 id = floor(g);
          float mx = bar(g.x, mix(0.52, 0.87, glassy), fw.x), my = bar(g.y, mix(0.56, 0.78, glassy), fw.y);
          float pane = (1.0 - mx) * (1.0 - my);
          pane = mix(pane, mix(0.3, 0.68, glassy), blur);
          // each pane leans a hair its own way, which is what makes a glass wall flash in pieces
          vec3 j = (dsHash33(vec3(id, seed * 91.0)) - 0.5) * (0.035 + 0.03 * glassy) * (1.0 - blur * 0.7);
          vec3 Ng = N + j;
          Ng /= max(length(Ng), 1e-3);
          vec3 R = reflect(-V, Ng);
          float fr = 0.12 + 0.88 * pow(1.0 - clamp(dot(Ng, V), 0.0, 1.0), 4.0);
          vec3 glass = mirror(R) * (0.22 + 0.68 * fr) * mix(vec3(0.75, 0.85, 1.0), vec3(1.0), 0.5);
          float sr = max(dot(R, uSunDir), 0.0);
          glass += uSunColor * uSunK * (pow(sr, 420.0) * 1.6 + pow(sr, 40.0) * 0.4) * smoothstep(5.0, 60.0, over);
          // offices keep whole floors on; homes a room here and there
          float fOn = step(dsHash12(vec2(id.y, seed * 53.0)), uWin.w * 0.55);
          float rOn = step(dsHash12(id + seed * 17.0), uWin.w * mix(0.8, 0.45, glassy));
          float on = mix(max(rOn, fOn * step(0.25, dsHash12(id + 3.0 + seed))), uWin.w * 0.8, blur);
          vec3 lamp = uWin.rgb * mix(vec3(1.0), vec3(0.75, 0.95, 1.25), step(0.72, dsHash12(id * vec2(0.0, 1.0) + seed * 5.0)) * 0.8) * (0.45 + 0.8 * dsHash12(id + 9.0));
          col = mix(col, glass + lamp * on, pane);
          // spandrels and piers catch the light in the seams between
          col *= 1.0 - 0.25 * (1.0 - blur) * smoothstep(0.86, 0.95, abs(fract(g.x / 5.0) - 0.5) * 2.0) * (1.0 - glassy);
        } else if (style > 3.5 && style < 4.5) {
          col = vC;
        } else if (style > 2.5 && style < 3.5) {
          col *= 0.7 + 0.7 * dsNoise(vP.xz * 0.6 + vP.y);
        } else if (abs(N.y) < 0.75) {
          col *= 0.86 + 0.2 * smoothstep(0.1, 0.25, abs(fract(vF.y / 4.0) - 0.5));
        }
        // the foot of it goes down into the fog
        float puff = (dsNoise(vec2(vF.x * 0.045 + uTime * 0.05, vP.y * 0.05 + seed * 9.0)) - 0.5) * 34.0;
        float sink = 1.0 - smoothstep(0.0, 64.0, over + puff * smoothstep(0.0, 30.0, over));
        if (sink > 0.0) {
          vec3 f = seaColour(vP.xz, V, dist, h, 2);
          col = mix(col, f, sink);
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

function beacons(atmo, shared, items) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(items.flatMap((i) => i.p), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(items.flatMap((i) => i.c), 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(items.flatMap((i) => [i.s, i.blink]), 2));
  const m = new THREE.ShaderMaterial({
    name: 'Beacons',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vC;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float sz = max(aInfo.x * uScale / max(-mv.z, 1.0), 5.0 * uScale / 800.0);
        float f = fract(uTime * 0.42 + aInfo.y);
        float on = aInfo.y < 0.0 ? 1.0 : smoothstep(0.0, 0.08, f) * (1.0 - smoothstep(0.3, 0.6, f)) * 0.95 + 0.05;
        vC = color * on * clamp(1.4 - (-mv.z) / 2600.0, 0.15, 1.0);
        gl_PointSize = sz;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        gl_FragColor = vec4(vC * (exp(-r * 16.0) + 0.16 * exp(-r * 4.0)) * (1.0 - r), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 1015;
  return p;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'fog-towers',
  title: 'Towers in the Fog',
  subtitle: 'The tops of a great city standing out of a sea of morning fog',
  swatch: ['#ffb27a', '#5a78c0'],
  seed: 2,

  build({ scene, atmo, rng, camera, addUpdater }) {
    const mood = rng.pick(['sunrise', 'bluehour', 'night', 'silver']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

    const flip = rng.sign(); // which side the light comes from; the city is laid out to suit
    const sunDir = sunDirection(P.sky.sunAz * flip, P.sky.sunEl);
    atmo.set({
      ...P.sky, sunDir, sunColor: P.sky.sun, milkyWay: P.sky.milkyWay ?? 0,
      fog: { density: P.fog.density, falloff: P.fog.falloff, base: BASE, tint: P.fog.tint },
      clouds: { ...P.clouds, scale: rng.range(0.9, 1.3), height: 0.16, wind: [0.002, 0.0008] },
    });
    if (P.moon) atmo.set({ sunDir, moon: { dir: sunDirection(P.sky.sunAz * flip * -0.45, 19), ...P.moon } });

    // -------------------------------------------------------------- the city
    const kit = towerKit();
    const tops = [];
    const trees = [];
    const footprints = []; // for the shadows: x, z, half width, top
    const red = lin('#ff2a18', P.beacon);
    const beacon = (x, y, z, s = 5) => tops.push({ p: [x, y, z], c: red, s, blink: small.next() });
    const stoneC = ['#c8b49a', '#b89c84', '#d0c4b0', '#a89a90', '#b4a89c', '#9a7e6c'].map((h) => lin(h));
    const metalC = ['#6a7684', '#7a7a80', '#8a8478', '#5c6c7c'].map((h) => lin(h));
    const goldC = lin('#d8a45a');
    const copperC = lin('#5a9a8a');
    const lampC = lin(P.win[0], P.win[1] * (mood === 'silver' ? 0.5 : 1.0));
    const pick = (l) => l[Math.floor(small.next() * l.length)];
    const turned = (x, z, lx, lz, yaw) => [x + lx * Math.cos(yaw) + lz * Math.sin(yaw), z - lx * Math.sin(yaw) + lz * Math.cos(yaw)];

    const KINDS = {
      // a stepped stone tower with fins, a lit lantern and a needle
      deco(x, z, h, w, yaw) {
        const c = pick(stoneC);
        const steps = [[0, 0.62, 1], [0.62, 0.78, 0.8], [0.78, 0.9, 0.6], [0.9, 0.96, 0.42]];
        for (const [a, b, k] of steps) {
          const s = w * k;
          kit.loft([{ y: h * a, w: s, round: 0.04 }, { y: h * b, w: s, round: 0.04 }], c, 0, { n: 20 });
          kit.box(0, h * b - 0.2, 0, s + 1.6, 1.8, s + 1.6, c);
          for (const q of [-0.3, 0, 0.3]) for (const sd of [-1, 1]) {
            kit.box(q * s, h * a, (sd * s) / 2, 1.3, h * (b - a) + 5, 1.6, c);
            kit.box((sd * s) / 2, h * a, q * s, 1.6, h * (b - a) + 5, 1.3, c);
          }
          for (const p of [-1, 1]) for (const q of [-1, 1]) kit.loft([{ y: h * b, w: 3.2, x: p * s * 0.46, z: q * s * 0.46 }, { y: h * b + 6, w: 2.6, x: p * s * 0.46, z: q * s * 0.46 }, { y: h * b + 11, w: 0.2, x: p * s * 0.46, z: q * s * 0.46 }], c, 2, { n: 4 });
        }
        kit.loft([{ y: h * 0.96, w: w * 0.3, round: 0.5 }, { y: h * 0.99, w: w * 0.3, round: 0.5 }], lampC, 4, { n: 12 });
        kit.loft([{ y: h * 0.99, w: w * 0.36, round: 0.5 }, { y: h * 1.035, w: w * 0.2, round: 0.5 }, { y: h * 1.09, w: w * 0.05, round: 0.6 }, { y: h * 1.2, w: 0.5, round: 1 }], goldC, 2, { n: 12 });
        beacon(x, h * 1.2, z, 5);
        return h * 1.1;
      },
      // glass that turns as it climbs
      twist(x, z, h, w) {
        const S = [];
        const n = 22;
        const t = small.sign() * small.range(1.1, 1.7);
        for (let i = 0; i <= n; i++) {
          const f = i / n;
          S.push({ y: h * f, w: w * (1 - 0.34 * f * f), round: 0.3, turn: t * f });
        }
        kit.loft(S, pick(metalC), 1, { n: 24 });
        // an open crown: the corners run on past the roof
        const top = S[n];
        for (let q = 0; q < 24; q++) {
          const a = (q / 24) * Math.PI * 2 + t;
          const r = top.w * 0.52;
          kit.box(Math.cos(a) * r, h, Math.sin(a) * r, 0.9, 8 + 9 * Math.pow(Math.abs(Math.cos(a * 2)), 2), 0.9, lin('#b8c4d0'));
        }
        kit.loft([{ y: h, w: top.w * 0.6, round: 1 }, { y: h + 4, w: top.w * 0.6, round: 1 }], lampC, 4, { n: 14 });
        kit.mast(0, h + 4, 0, 34, 0.9);
        beacon(x, h + 38, z);
        return h + 10;
      },
      // a round tower with planted terraces winding up it
      garden(x, z, h, w) {
        const c = lin('#d8d0c4');
        const leafC = lin(mood === 'night' ? '#1c3424' : '#3a6a34');
        const floors = 9;
        const y0 = h * 0.52;
        kit.loft([{ y: 0, w, round: 1 }, { y: y0, w, round: 1 }], c, 1, { n: 30 });
        for (let i = 0; i < floors; i++) {
          const f = i / (floors - 1);
          const y = lerp(y0, h, i / floors);
          const y2 = lerp(y0, h, (i + 1) / floors);
          const r = w * lerp(1, 0.4, f);
          const rn = w * lerp(1, 0.4, Math.min(1, (i + 1) / (floors - 1)));
          const a = i * 1.1;
          const off = w * 0.045 * f;
          const [cx, cz] = [Math.cos(a) * off, Math.sin(a) * off];
          kit.loft([{ y, w: r * 0.94, round: 1, x: cx, z: cz }, { y: y2, w: r * 0.94, round: 1, x: cx, z: cz }], c, 1, { n: 30 });
          kit.loft([{ y: y2 - 0.8, w: r * 1.05, round: 1, x: cx, z: cz }, { y: y2 + 0.7, w: r * 1.07, round: 1, x: cx, z: cz }], c, 2, { n: 30, capStyle: 3, capColour: leafC });
          if (i < floors - 1) {
            const m = Math.round(r * 0.55);
            for (let q = 0; q < m; q++) {
              const b = (q / m) * Math.PI * 2 + small.range(-0.1, 0.1);
              const rr = lerp(rn * 0.5, r * 0.52, small.range(0.45, 0.85));
              trees.push({ x: x + cx + Math.cos(b) * rr, y: y2 + 0.6, z: z + cz + Math.sin(b) * rr, k: small.range(3.6, 6.6), yaw: small.next() * 6, tint: small.range(0.8, 1.15) });
            }
          } else {
            for (let q = 0; q < 14; q++) {
              const b = small.next() * 6.28, rr = r * 0.45 * Math.sqrt(small.next());
              trees.push({ x: x + cx + Math.cos(b) * rr, y: y2 + 0.6, z: z + cz + Math.sin(b) * rr, k: small.range(5, 8.5), yaw: small.next() * 6, tint: small.range(0.8, 1.15) });
            }
          }
        }
        beacon(x, h + 9, z, 4);
        return h;
      },
      // two leaning leaves of glass, one taller, with a lit seam between them
      blade(x, z, h, w, yaw) {
        const c = pick(metalC);
        const d = w * 0.23;
        for (const [zz, hh, dir] of [[-d * 0.72, h, 1], [d * 0.72, h * 0.86, -1]]) {
          const a = w * 0.44, b = d / 2;
          const y0 = hh * 0.86;
          const S = [];
          for (let i = 0; i <= 8; i++) S.push({ y: (y0 * i) / 8, w: w * (0.8 + 0.08 * Math.sin((i / 8) * 2.6)), d, z: zz });
          kit.loft(S, c, 1, { n: 12, cap: false });
          // the top is cut on a curve
          const M = 9;
          const ww = S[8].w / 2;
          const yy = (q) => y0 + (hh - y0) * Math.pow(q, 1.7);
          for (let i = 0; i < M; i++) {
            const [q0, q1] = [i / M, (i + 1) / M];
            const [x0, x1] = [dir * lerp(-ww, ww, q0), dir * lerp(-ww, ww, q1)];
            for (const s of [-1, 1]) {
              const f = [[x0 + a, y0, 1], [x1 + a, y0, 1], [x1 + a, yy(q1), 1], [x0 + a, yy(q0), 1]];
              const v = [[x0, y0, zz + s * b], [x1, y0, zz + s * b], [x1, yy(q1), zz + s * b], [x0, yy(q0), zz + s * b]];
              kit.tri(v[0], v[1], v[2], [0, 0, s], c, [f[0], f[1], f[2]]);
              kit.tri(v[0], v[2], v[3], [0, 0, s], c, [f[0], f[2], f[3]]);
            }
            const e = yy(q1) - yy(q0), l = Math.hypot(e, x1 - x0);
            const n = [(-e * dir) / l, Math.abs(x1 - x0) / l, 0];
            const v = [[x0, yy(q0), zz - b], [x0, yy(q0), zz + b], [x1, yy(q1), zz + b], [x1, yy(q1), zz - b]];
            const f = [0, y0, 2];
            kit.tri(v[0], v[1], v[2], n, lin('#c8d0d8'), [f, f, f]);
            kit.tri(v[0], v[2], v[3], n, lin('#c8d0d8'), [f, f, f]);
          }
          const E = dir * ww;
          kit.tri([E, y0, zz - b], [E, y0, zz + b], [E, hh, zz + b], [dir, 0, 0], c, [[0, y0, 1], [d, y0, 1], [d, hh, 1]]);
          kit.tri([E, y0, zz - b], [E, hh, zz + b], [E, hh, zz - b], [dir, 0, 0], c, [[0, y0, 1], [d, hh, 1], [0, hh, 1]]);
          const [bx, bz] = turned(x, z, E, zz, yaw);
          beacon(bx, hh + 2, bz, 4);
        }
        kit.box(0, 0, 0, w * 0.7, h * 0.8, d * 0.5, pick(stoneC), 1);
        return h * 0.96;
      },
      // two towers holding a bridge and a garden between them
      twins(x, z, h, w, yaw) {
        const c = pick(stoneC);
        const s = w * 0.62;
        for (const q of [-1, 1]) {
          const hh = h * (q < 0 ? 1 : 0.94);
          const X = q * w * 0.62;
          kit.loft([{ y: 0, w: s, x: X, round: 0.35 }, { y: hh * 0.93, w: s, x: X, round: 0.35 }], c, 1, { n: 20 });
          kit.loft([{ y: hh * 0.93, w: s * 0.8, x: X, round: 0.4 }, { y: hh * 0.985, w: s * 0.74, x: X, round: 0.4 }], lampC.map((v) => v * 0.55), 4, { n: 16 });
          kit.loft([{ y: hh * 0.985, w: s * 1.02, x: X, round: 0.35 }, { y: hh, w: s * 0.9, x: X, round: 0.35 }], c, 2, { n: 20 });
          for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2;
            kit.box(X + Math.cos(a) * s * 0.44, hh * 0.93, Math.sin(a) * s * 0.44, 0.9, hh * 0.06, 0.9, c);
          }
          const [mx, mz] = turned(x, z, X, 0, yaw);
          kit.mast(X, hh, 0, 22, 0.7);
          beacon(mx, hh + 22, mz, 4);
        }
        for (const y of [h * 0.74, h * 0.85]) {
          kit.box(0, y, 0, w * 0.75, 7, s * 0.42, lin('#c8d0d8'), 1);
          kit.box(0, y - 1, 0, w * 0.78, 1.4, s * 0.5, c);
        }
        return h;
      },
      // eight leaves of glass opening like a flower round a lamp
      flower(x, z, h, w) {
        const c = lin('#8a9cb0');
        kit.loft([{ y: 0, w: w * 0.96, round: 0.75 }, { y: h * 0.5, w: w * 0.86, round: 0.75 }, { y: h * 0.8, w: w * 0.78, round: 0.8 }], c, 1, { n: 32 });
        kit.loft([{ y: h * 0.8, w: w * 0.42, round: 1 }, { y: h * 0.885, w: w * 0.3, round: 1 }, { y: h * 0.93, w: w * 0.1, round: 1 }], lampC, 4, { n: 18 });
        const P8 = 10;
        for (let i = 0; i < P8; i++) {
          const a = (i / P8) * Math.PI * 2;
          const prof = [];
          const M = 9;
          for (let j = 0; j <= M; j++) {
            const f = j / M;
            prof.push({ r: w * (0.375 + 0.13 * f - 0.17 * f * f * f), y: h * (0.78 + 0.22 * f), s: w * 0.155 * Math.pow(Math.cos(f * 1.45), 0.8) });
          }
          const p = (q, e, o) => {
            const r = q.r + o;
            return [Math.cos(a) * r - Math.sin(a) * e * q.s, q.y, Math.sin(a) * r + Math.cos(a) * e * q.s];
          };
          for (let j = 0; j < M; j++) {
            const [A, B] = [prof[j], prof[j + 1]];
            for (const [o, sg] of [[0.6, 1], [-0.6, -1]]) {
              const v = [p(A, -1, o), p(A, 1, o), p(B, 1, o), p(B, -1, o)];
              const n = [Math.cos(a) * sg, -0.1 * sg, Math.sin(a) * sg];
              const f = [[-A.s, A.y, 1], [A.s, A.y, 1], [B.s, B.y, 1], [-B.s, B.y, 1]];
              const cc = sg > 0 ? c : goldC;
              const st = sg > 0 ? 1 : 2;
              f.forEach((q) => (q[2] = st));
              kit.tri(v[0], v[2], v[1], n, cc, [f[0], f[2], f[1]]);
              kit.tri(v[0], v[3], v[2], n, cc, [f[0], f[3], f[2]]);
            }
          }
        }
        kit.mast(0, h * 0.93, 0, h * 0.14, 0.9);
        beacon(x, h * 1.07, z, 5);
        return h;
      },
      // a slim shaft carrying a lit gallery, with a long needle
      needle(x, z, h, w) {
        const c = lin('#d8d8dc');
        kit.loft([{ y: 0, w: w * 0.62, round: 1 }, { y: h * 0.55, w: w * 0.34, round: 1 }, { y: h * 0.8, w: w * 0.26, round: 1 }], c, 5, { n: 16 });
        const D = w * 1.05;
        kit.loft([{ y: h * 0.765, w: w * 0.28, round: 1 }, { y: h * 0.8, w: D * 0.94, round: 1 }, { y: h * 0.812, w: D, round: 1 }], c, 2, { n: 30 });
        kit.loft([{ y: h * 0.812, w: D * 0.95, round: 1 }, { y: h * 0.832, w: D * 0.92, round: 1 }], lampC.map((v) => v * 0.8), 4, { n: 30 });
        kit.loft([{ y: h * 0.832, w: D * 1.02, round: 1 }, { y: h * 0.84, w: D, round: 1 }, { y: h * 0.875, w: w * 0.4, round: 1 }, { y: h * 0.9, w: w * 0.16, round: 1 }, { y: h * 1.1, w: 0.7, round: 1 }], c, 2, { n: 30 });
        kit.loft([{ y: h * 0.9, w: w * 0.3, round: 1 }, { y: h * 0.905, w: w * 0.3, round: 1 }], c, 2, { n: 16 });
        beacon(x, h * 1.1, z, 5);
        return h * 0.86;
      },
      // stacked blocks, each shifted from the one below, with green on the shelves
      stack(x, z, h, w, yaw) {
        const n = 6;
        const c = pick(['#e0dcd4', '#b8a898', '#a8b0b8'].map((q) => lin(q)));
        for (let i = 0; i < n; i++) {
          const s = w * small.range(0.78, 1);
          const [dx, dz] = [small.range(-0.13, 0.13) * w, small.range(-0.13, 0.13) * w];
          const [y0, y1] = [(h * i) / n, (h * (i + 1)) / n];
          kit.loft([{ y: y0 + 2.4, w: s, d: s * 0.8, x: dx, z: dz }, { y: y1, w: s, d: s * 0.8, x: dx, z: dz }], c, i % 2, { n: 4, capStyle: 3, capColour: lin('#3c5c38') });
          kit.loft([{ y: y0, w: s * 0.74, d: s * 0.6, x: dx, z: dz }, { y: y0 + 2.5, w: s * 0.74, d: s * 0.6, x: dx, z: dz }], lin('#2a2c34'), 2, { n: 4 });
          if (y1 > 200) for (let q = 0; q < 7; q++) {
            const e = small.sign();
            const [tx, tz] = turned(x, z, dx + e * s * small.range(0.38, 0.46), dz + small.range(-0.36, 0.36) * s, yaw);
            trees.push({ x: tx, y: y1, z: tz, k: small.range(3.5, 6), yaw: small.next() * 6, tint: small.range(0.8, 1.15) });
          }
        }
        beacon(x, h + 3, z, 3.5);
        return h;
      },
      // a green copper roof on old stone
      copper(x, z, h, w) {
        const c = pick(stoneC);
        kit.loft([{ y: 0, w, d: w * 0.8, round: 0.03 }, { y: h * 0.86, w, d: w * 0.8, round: 0.03 }], c, 0, { n: 20 });
        kit.box(0, h * 0.86, 0, w * 1.05, 2.4, w * 0.85, c);
        kit.loft([{ y: h * 0.866, w: w * 0.86, d: w * 0.66, round: 0.03 }, { y: h * 0.92, w: w * 0.86, d: w * 0.66, round: 0.03 }], c, 0, { n: 20 });
        kit.loft([{ y: h * 0.92, w: w * 0.92, d: w * 0.72 }, { y: h * 0.95, w: w * 0.8, d: w * 0.6 }, { y: h * 1.04, w: w * 0.34, d: w * 0.14 }], copperC, 2, { n: 4 });
        for (const s of [-1, 1]) kit.mast(s * w * 0.15, h * 1.04, 0, 9, 0.35);
        beacon(x, h * 1.04 + 10, z, 3.5);
        return h * 0.98;
      },
    };

    const F = -flip; // the open side of the picture lies towards the sun
    const heroes = [
      // kind, x, z, height, width
      ['garden', F * -112, -215, 304, 66],
      ['flower', F * -58, -560, 520, 62],
      ['deco', F * 118, -470, 452, 62],
      ['twist', F * 205, -760, 500, 58],
      ['blade', F * 262, -395, 386, 60],
      ['needle', F * 28, -880, 520, 46],
      ['copper', F * -196, -470, 372, 56],
      ['stack', F * 38, -365, 306, 50],
      ['twins', F * -285, -800, 474, 60],
      ['deco', F * -420, -1010, 520, 70],
      ['twist', F * -120, -1180, 540, 66],
      ['copper', F * 330, -980, 430, 62],
      ['garden', F * 470, -720, 400, 64],
      ['blade', F * 120, -1320, 560, 70],
      ['stack', F * -335, -520, 330, 54],
      ['deco', F * 560, -1300, 560, 74],
      ['needle', F * -640, -1350, 560, 50],
      ['twins', F * 330, -1600, 540, 66],
      ['copper', F * -20, -1700, 480, 66],
      ['twist', F * -430, -1750, 600, 70],
    ];
    for (const [kind, x, z, h, w] of heroes) {
      const yaw = kind === 'garden' || kind === 'needle' ? 0 : small.range(-0.5, 0.5);
      kit.at(x, z, yaw, small.next());
      const top = KINDS[kind](x, z, h * small.range(0.97, 1.03), w, yaw);
      footprints.push([x, z, w * 0.5, top]);
    }
    // the rest of the city: plainer towers in between and far off, most of them only just showing
    const far = COARSE ? 170 : 300;
    for (let i = 0; i < far; i++) {
      const z = -lerp(420, 3400, Math.pow(small.next(), 0.75));
      const x = small.range(-1, 1) * (260 - z * 0.75);
      const w = small.range(30, 56);
      if (footprints.some(([a, b, r]) => Math.hypot(a - x, b - z) < r + w * 0.62 + 12)) continue;
      const core = Math.exp(-(((x + F * 60) / 700) ** 2) - (((z + 1100) / 1100) ** 2));
      const h = small.range(180, 262) + 190 * core * Math.pow(small.next(), 2.2);
      footprints.push([x, z, w * 0.5, h]);
      const style = small.next() < 0.5 ? 1 : 0;
      const c = style ? pick(metalC) : pick(stoneC);
      kit.at(x, z, small.range(-0.6, 0.6), small.next());
      const round = small.next() < 0.2 ? 0.9 : 0.04;
      const n = round > 0.5 ? 14 : 4;
      const cut = small.range(0.8, 0.93);
      kit.loft([{ y: 60, w, d: w * small.range(0.65, 1), round }, { y: h * cut, w, d: w * 0.8, round }], c, style, { n });
      kit.loft([{ y: h * cut, w: w * 0.72, d: w * 0.6, round }, { y: h, w: w * 0.7, d: w * 0.56, round }], c, style, { n });
      kit.box(w * 0.08, h, 0, w * 0.3, 5, w * 0.26, tone(c, 0.7));
      if (h > 290 && small.next() < 0.6) {
        kit.mast(0, h + 5, 0, small.range(12, 34), 0.6);
        beacon(x, h + 26, z, 3);
      }
    }

    // -------------------------------------------------------------- long shadows on the fog
    const R = COARSE ? 384 : 640;
    const shade = new Float32Array(R * R);
    if (sunDir.y > 0.02) {
      const flat = Math.hypot(sunDir.x, sunDir.z);
      const [dx, dz] = [-sunDir.x / flat, -sunDir.z / flat];
      const px = MAP / R;
      for (const [x, z, r, top] of footprints) {
        const L = Math.min(2400, ((top - BASE) * flat) / sunDir.y);
        if (L < 10) continue;
        for (let s = -r; s < L; s += px * 0.7) {
          const f = Math.max(0, s / L);
          const soft = px * 1.2 + Math.max(s, 0) * 0.02; // the edge blurs with distance
          const w = r * (1 - 0.35 * f);
          const a = 0.9 * (1 - smoothstep(0.55, 1, f)) * (1 - f * 0.35);
          const reach = w + soft;
          const cx = x + dx * s, cz = z + dz * s;
          for (let q = -reach; q <= reach; q += px * 0.7) {
            const i = Math.round((cx - dz * q) / px + R / 2);
            const j = Math.round((cz + dx * q - MAP_Z) / px + R / 2);
            if (i < 0 || j < 0 || i >= R || j >= R) continue;
            const v = a * (1 - smoothstep(w - soft, w + soft, Math.abs(q)));
            const k = j * R + i;
            if (v > shade[k]) shade[k] = v;
          }
        }
      }
    }
    const shadeTex = new THREE.DataTexture(Uint8Array.from(shade, (v) => Math.round(clamp(v, 0, 1) * 255)), R, R, THREE.RedFormat);
    shadeTex.magFilter = shadeTex.minFilter = THREE.LinearFilter;
    shadeTex.needsUpdate = true;

    const v3 = (c) => new THREE.Vector3(...c);
    const shared = {
      uShadow: { value: shadeTex },
      uFogLit: { value: v3(lin(...P.fogLit)) }, uFogShade: { value: v3(lin(...P.fogShade)) }, uFogDeep: { value: v3(lin(...P.fogDeep)) },
      uCityGlow: { value: v3(lin(...P.glow)) },
      uAmb: { value: v3(lin(...P.ambient)) }, uSunK: { value: P.sunK },
      uWin: { value: new THREE.Vector4(...lin(...P.win), P.lit) },
      uScale: { value: 800 },
    };
    addUpdater((t, cam, height) => (shared.uScale.value = height / (2 * Math.tan((cam.fov * DEG) / 2))));

    const city = new THREE.Mesh(kit.geometry(), towerMaterial(atmo, shared));
    city.frustumCulled = false;
    scene.add(city);
    scene.add(fogSea(atmo, shared, COARSE));
    scene.add(wisps(atmo, shared, small, COARSE ? 16 : 30));
    scene.add(beacons(atmo, shared, tops));

    // trees on the terraces
    {
      const amb = lin(...P.ambient);
      const sunC = lin(P.sky.sun[0], P.sunK * 0.5);
      const look = {
        rng: small, light: { sunDir: sunDir.y > 0 ? sunDir : new THREE.Vector3(sunDir.x, 0.2, sunDir.z).normalize(), sun: sunC, sky: amb.map((v) => v * 1.1), ground: amb.map((v) => v * 0.5) },
        bark: lin('#4a3a30'), dark: lin('#1c3a1c'), leaf: lin('#4c7a34'), tip: lin('#8aa848'),
      };
      const g = leafyTree({ ...look, cards: COARSE ? 90 : 150, cardSize: 0.2, puffs: 6, puffSize: [0.12, 0.18], limbs: 4, sides: 3, crown: { y: 0.62, r: 0.4, h: 0.3 } });
      const near = plant(g, foliageMaterial(atmo, { shape: 'leaf', cells: 3 }), trees, () => 0, { sink: 0 });
      near.frustumCulled = false;
      scene.add(near);
    }

    // birds round the garden tower and out over the fog
    const ink = mood === 'night' ? [0.01, 0.012, 0.03] : mood === 'silver' ? [0.12, 0.14, 0.18] : [0.05, 0.04, 0.08];
    scene.add(createBirds(atmo, { rng: small, count: 16, center: [F * -70, -190], radius: [34, 90], height: [305, 345], span: [1.6, 2.2], speed: [7, 11], color: ink }));
    scene.add(createBirds(atmo, { rng: small, count: 14, center: [F * 90, -330], radius: [40, 130], height: [300, 390], span: [2, 2.8], speed: [8, 12], color: ink }));

    const ph = rng.range(0, 6);
    return {
      post: { exposure: P.exposure, bloom: P.bloom, godRays: P.rays, vignette: 0.32, grade: P.grade },
      cameraAt(t, pos, target) {
        const wide = clamp((camera.aspect - 0.5) / 1.2, 0, 1);
        const s = Math.sin(t * 0.022 + ph);
        pos.set(s * lerp(26, 46, wide), 334 + 9 * Math.sin(t * 0.031 + ph), 18 + 16 * Math.cos(t * 0.017));
        target.set(F * lerp(-34, 12, wide) + s * 12, lerp(322, 318, wide), -560);
      },
    };
  },
};

function tone(c, k) {
  return [c[0] * k, c[1] * k, c[2] * k];
}
