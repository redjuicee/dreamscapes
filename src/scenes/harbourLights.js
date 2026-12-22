import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createParticles } from '../particles.js';
import { DEG, heading, lin, sunDirection, makeRng } from '../util.js';

// A city across the water after dark: thousands of lit windows, a bridge strung with lights, and a
// harbour that stretches every light into a long shimmering streak. Three moods: the last blue of
// dusk, a clear moonlit night, and a wet neon night with drizzle.
const PALETTES = [
  {
    name: 'blue hour',
    zenith: '#0a1a4e', horizon: '#e9876a', ground: '#06070c', sunEl: -3.5, sun: ['#ff9a72', 0.9],
    glow: [0.6, 6, 0, 1], horizonGlow: 0.6, skyCurve: 0.26, stars: 0.2,
    clouds: { cover: 0.3, lit: ['#ff9c8c', 0.7], shade: '#1e2452', opacity: 0.7 },
    fog: { density: 0.00024, tint: ['#5e5a8a', 0.3] },
    facade: '#1a2034', ambient: ['#5e6fae', 0.55], rim: ['#ff9a7a', 0.35],
    warm: ['#ffc98a', 1.7], cool: ['#cfe4ff', 1.3], neon: ['#ff5fa8', 3.0], neon2: ['#4fe3ff', 2.6],
    lit: [0.16, 0.3], neonShare: 0.12, water: '#03050c', streak: 0.05, rain: false,
    exposure: 0.95,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a0a26', gain: '#fff4ea' },
  },
  {
    name: 'moonlit night',
    zenith: '#040a1f', horizon: '#33304e', ground: '#030409', sunEl: -18, sun: ['#ffb88a', 0.2],
    glow: [0.0, 4, 0, 1], horizonGlow: 0.25, skyCurve: 0.4, stars: 0.5,
    clouds: { cover: 0.2, lit: ['#6a6f98', 0.45], shade: '#14162c', opacity: 0.55 },
    moon: { color: ['#fff4dc', 2.4], sizeDeg: 1.4, phase: 0.55 },
    fog: { density: 0.00022, tint: ['#3a3450', 0.35] },
    facade: '#141826', ambient: ['#3a4a86', 0.35], rim: ['#c8d4ff', 0.15],
    warm: ['#ffbd78', 1.8], cool: ['#d6e6ff', 1.3], neon: ['#ff4f86', 3.0], neon2: ['#58ffd6', 2.6],
    lit: [0.14, 0.26], neonShare: 0.1, water: '#020309', streak: 0.045, rain: false,
    exposure: 1.05,
    grade: { contrast: 1.12, saturation: 1.08, lift: '#060820', gain: '#fff6ec' },
  },
  {
    name: 'neon rain',
    zenith: '#07071a', horizon: '#3a1d44', ground: '#05040a', sunEl: -20, sun: ['#ff7ab0', 0.2],
    glow: [0.0, 4, 0, 1], horizonGlow: 0.2, skyCurve: 0.35, stars: 0.0,
    clouds: { cover: 0.66, lit: ['#5e2c5c', 0.6], shade: '#0e0b1e', opacity: 0.8 },
    fog: { density: 0.0006, tint: ['#4a2a5c', 0.45] },
    facade: '#151425', ambient: ['#5a3c8a', 0.45], rim: ['#ff6ab4', 0.25],
    warm: ['#ffb27a', 1.7], cool: ['#b8d8ff', 1.3], neon: ['#ff3fa0', 3.6], neon2: ['#2ff0ff', 3.2],
    lit: [0.2, 0.36], neonShare: 0.3, water: '#04030a', streak: 0.07, rain: true,
    exposure: 1.0,
    grade: { contrast: 1.14, saturation: 1.18, lift: '#120a26', gain: '#fff0f8' },
  },
];

// ---------------------------------------------------------------------------------------------
// Towers: one shader draws the facade, a grid of windows (some lit, some dark, whole office floors
// on or off), glass that mirrors the sky, and glowing crowns on a few of the tall ones.

function towerMaterial(atmo, P, round) {
  const c = (v) => new THREE.Color(...lin(v[0] ?? v, v[1] ?? 1));
  return new THREE.ShaderMaterial({
    name: round ? 'TowerRound' : 'Tower',
    defines: round ? { ROUND: 1 } : {},
    uniforms: {
      ...atmo.uniforms,
      uFacade: { value: c([P.facade, 1]) },
      uAmbient: { value: c(P.ambient) },
      uRim: { value: c(P.rim) },
      uWarm: { value: c(P.warm) },
      uCool: { value: c(P.cool) },
      uNeon: { value: c(P.neon) },
      uNeon2: { value: c(P.neon2) },
      uFlash: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aInfo;   // x seed, y lit share, z warmth, w style (glass / crown)
      attribute vec2 aSize;   // footprint radius (round) and height
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vViewPos;
      varying vec4 vInfo;
      varying vec3 vBase;     // instance origin (base centre)
      varying float vH;
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vec4 w = m * vec4(position, 1.0);
        vWorld = w.xyz;
        vN = normalize(mat3(m) * normal);
        vBase = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vH = aSize.y;
        vInfo = aInfo;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      /* glsl */ `
      uniform vec3 uFacade;
      uniform vec3 uAmbient;
      uniform vec3 uRim;
      uniform vec3 uWarm;
      uniform vec3 uCool;
      uniform vec3 uNeon;
      uniform vec3 uNeon2;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vViewPos;
      varying vec4 vInfo;
      varying vec3 vBase;
      varying float vH;

      void main() {
        vec3 N = normalize(vN);
        float seed = vInfo.x;
        float y = vWorld.y - vBase.y;
        float rel = y / max(vH, 1.0);
        vec3 V = normalize(cameraPosition - vWorld);

        // facade: dark, lifted a little by the sky above and the glow on the horizon
        float up = N.y * 0.5 + 0.5;
        vec3 col = uFacade * (uAmbient * (0.35 + 0.65 * up) + 0.04);
        vec3 sunFlat = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-4);
        col += uFacade * uRim * pow(max(dot(N, sunFlat), 0.0), 2.0) * (0.4 + 0.6 * rel);

        // walls only: roofs and undersides have no across-the-face direction, and normalising a zero
        // vector gives NaN on a real GPU, which the mirror and the bloom then spread over the whole frame
        if (abs(N.y) < 0.5) {
          // facade coordinates: across the face and up
#ifdef ROUND
          vec2 d = vWorld.xz - vBase.xz;
          float u = atan(d.y, d.x) * length(d);
          float face = 0.0;
#else
          vec2 tng = normalize(vec2(-N.z, N.x));
          float u = dot(vWorld.xz, tng);
          float face = floor(atan(N.z, N.x) * 0.6366 + 4.5);
#endif
          float style = vInfo.w;
          float floorH = style > 0.5 ? 3.9 : 3.3;
          float colW = mix(2.4, 4.2, fract(seed * 7.13));
          vec2 g = vec2(u / colW, y / floorH);
          vec2 cell = floor(g);
          vec2 f = fract(g);

          // a pixel footprint so far-off windows fade to their average instead of shimmering
          vec2 fw = fwidth(g);
          float blur = smoothstep(0.35, 0.9, max(fw.x, fw.y));

          float winX = style > 0.5 ? 0.86 : 0.5;
          float winY = style > 0.5 ? 0.62 : 0.46;
          vec2 e = (1.0 - vec2(winX, winY)) * 0.5;
          vec2 aa = max(fw * 1.2, vec2(0.02));
          float win = smoothstep(e.x - aa.x, e.x + aa.x, f.x) * (1.0 - smoothstep(1.0 - e.x - aa.x, 1.0 - e.x + aa.x, f.x));
          win *= smoothstep(e.y - aa.y, e.y + aa.y, f.y) * (1.0 - smoothstep(1.0 - e.y - aa.y, 1.0 - e.y + aa.y, f.y));
          win = mix(win, winX * winY, blur);

          // which windows are on: whole floors cluster together, plus scattered single rooms
          float floorOn = dsHash12(vec2(cell.y, seed * 91.0 + face));
          float roomOn = dsHash12(cell + vec2(seed * 53.0, face * 17.0));
          float share = vInfo.y;
          float on = step(roomOn, share * mix(0.45, 1.5, step(0.62, floorOn)));
          on *= step(2.0, y);                       // no lit windows at the waterline plinth
          on *= 1.0 - step(0.985, rel);
          float avgOn = share * 0.9;
          on = mix(on, avgOn, blur);

          float tint = dsHash12(cell + vec2(face * 3.1, seed * 11.0));
          vec3 lamp = mix(uCool, uWarm, smoothstep(0.25, 0.75, mix(tint, vInfo.z, 0.55)));
          lamp *= 0.55 + 0.6 * dsHash12(cell + 5.3 + seed);
          // a soft flicker on a very few rooms (a TV, a party)
          float flick = step(0.995, dsHash12(cell + 9.1 + seed));
          lamp *= 1.0 - flick * 0.5 * (0.5 + 0.5 * sin(uTime * (3.0 + tint * 6.0) + seed * 40.0));

          // unlit glass mirrors the sky; lit glass glows
          vec3 R = reflect(-V, N);
          R.y = abs(R.y) * 0.6 + 0.02;
          float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          vec3 glass = atmoBase(normalize(R)) * (style > 0.5 ? 0.55 : 0.25) * (0.3 + fres);
          col = mix(col, glass + lamp * on, win);
          col += glass * (style > 0.5 ? 0.25 : 0.0) * (1.0 - win);

          // glowing crowns and vertical neon strips on a few towers
          float crown = step(0.7, fract(seed * 3.71)) * step(150.0, vH);
          vec3 crownCol = mix(uNeon, uNeon2, step(0.5, fract(seed * 13.3)));
          // thin lit lines around the crown, a few metres apart
          float topY = vH - y;
          float lines = 1.0 - smoothstep(0.0, max(fwidth(topY) * 1.2, 0.25), abs(fract(topY / 5.0) - 0.5) * 5.0 - 0.15);
          float band = step(1.5, topY) * (1.0 - smoothstep(14.0, 18.0, topY));
          col += crownCol * 0.45 * band * lines * crown * (0.75 + 0.25 * sin(uTime * 0.6 + seed * 20.0));
          // warm street glow washing up the lowest floors
          col += uWarm * (0.075 * exp(-y / 9.0) + 0.012 * exp(-y / 55.0));
          float strip = step(0.93, fract(seed * 5.17)) * (1.0 - smoothstep(0.0, max(fwidth(u) * 1.5, 0.35), abs(fract(u / 18.0 + seed) - 0.5) * 18.0));
          col += crownCol * strip * 0.35 * smoothstep(0.05, 0.2, rel);
        } else {
          // roofs and undersides: dark
          col *= 0.7;
        }

        // aviation light on the tallest
        col = atmoFog(col, vViewPos);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// Point lights: street lamps, bridge cables, aviation beacons and boats. Each is a soft dot that
// keeps at least a pixel or two of size far away, dimming instead of vanishing.

function lightPoints(atmo, items, scale) {
  const n = items.length;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const info = new Float32Array(n * 2);
  items.forEach((it, i) => {
    pos.set(it.p, i * 3);
    col.set(it.c, i * 3);
    info[i * 2] = it.size;
    info[i * 2 + 1] = it.blink ?? -1;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geometry.setAttribute('aInfo', new THREE.BufferAttribute(info, 2));
  const material = new THREE.ShaderMaterial({
    name: 'CityLights',
    uniforms: { ...atmo.uniforms, uScale: scale },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vColor;
      varying vec3 vViewPos;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        float px = aInfo.x * uScale / max(-mv.z, 1.0);
        float sz = max(px, 4.2 * uScale / 800.0); // sized to the picture, or a sharp screen would lose them
        // energy kept roughly constant once the dot hits its minimum size
        float k = clamp(px / sz, 0.0, 1.0);
        float blink = aInfo.y < 0.0 ? 1.0 : step(0.82, fract(uTime * 0.55 + aInfo.y));
        vColor = color * mix(0.18, 1.0, k) * blink;
        gl_PointSize = sz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      varying vec3 vColor;
      varying vec3 vViewPos;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        float a = exp(-r * 2.6) * (1.0 - r * r);
        if (a < 0.02) discard;
        vec3 c = vColor * a;
        // fog dims the light rather than painting fog colour over it
        vec3 fogged = atmoFog(c, vViewPos);
        float keep = clamp(1.0 - length(fogged - c) / max(length(c) + 0.2, 0.2), 0.15, 1.0);
        gl_FragColor = vec4(c * keep, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

// ---------------------------------------------------------------------------------------------
// The harbour: a real mirror, rippled and smeared vertically so every light becomes a streak.

const HarbourShader = {
  name: 'Harbour',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uStreak: { value: 0.06 },
    uRain: { value: 0 },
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
    uniform float uStreak;
    uniform float uRain;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    float rainRings(vec2 p) {
      vec2 q = p * 1.2;
      vec2 id = floor(q);
      vec2 f = fract(q) - 0.5;
      float h = dsHash12(id);
      float t = fract(uTime * (0.6 + h * 0.5) + h * 7.0);
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) - 0.5;
      float d = length(f - o * 0.6);
      return sin(clamp((d - t * 0.5) * 40.0, -3.14, 3.14)) * (1.0 - t) * smoothstep(0.5, 0.0, d);
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      // long low swells, crossed with fine chop, stretched across the view
      float n1 = dsNoise(p * vec2(0.035, 0.09) + vec2(uTime * 0.05, uTime * 0.11)) - 0.5;
      float n2 = dsNoise(p * vec2(0.12, 0.3) + vec2(-uTime * 0.13, uTime * 0.21)) - 0.5;
      float n3 = dsNoise(p * vec2(0.5, 1.1) + vec2(uTime * 0.4, -uTime * 0.3)) - 0.5;
      vec2 rip = vec2(n1 + 0.6 * n2 + 0.3 * n3, n2 + 0.5 * n3);
      float near = exp(-dist / 900.0);
      if (uRain > 0.0) rip += uRain * vec2(rainRings(p), rainRings(p + 13.7)) * 0.35 * exp(-dist / 120.0);

      vec4 uv = vUv;
      uv.x += rip.x * uv.w * 0.012 * near;
      // smear the mirror image vertically (in the mirror's screen space): lights become streaks
      float len = uStreak * (0.35 + 0.65 * smoothstep(40.0, 900.0, dist)) * (0.8 + rip.y * 0.8);
      vec3 acc = vec3(0.0);
      vec3 peak = vec3(0.0);
      float ws = 0.0;
      float j = dsHash12(gl_FragCoord.xy) - 0.5;
      for (int i = 0; i < 16; i++) {
        float k = (float(i) + j + dsHash12(gl_FragCoord.xy + float(i) * 7.3) - 0.5) / 15.0 * 2.0 - 1.0;
        float w = exp(-k * k * 1.6);
        vec4 u2 = uv;
        u2.y += k * len * uv.w;
        vec3 s = texture2DProj(tDiffuse, u2).rgb;
        acc += s * w;
        peak = max(peak, s * w);
        ws += w;
      }
      vec3 refl = mix(acc / ws, peak, 0.45);
      // break the streaks into dashes where the water turns away
      refl *= 0.55 + 0.9 * smoothstep(-0.25, 0.3, rip.y + n3 * 0.6);

      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.3, 0.85, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// ---------------------------------------------------------------------------------------------

export default {
  id: 'harbour-lights',
  title: 'Harbour Lights',
  subtitle: 'A city across the water after dark, every light stretched into a streak',
  swatch: ['#ffb27a', '#141c48'],
  seed: 2,

  build({ scene, atmo, rng, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    const sunAz = look + rng.sign() * rng.range(20, 55);
    const sunDir = sunDirection(sunAz, P.sunEl);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: P.sun,
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      stars: P.stars,
      milkyWay: 0,
      fog: { density: P.fog.density, falloff: 0.006, base: 0, tint: P.fog.tint },
      clouds: {
        cover: P.clouds.cover,
        scale: rng.range(1.1, 1.6),
        lit: P.clouds.lit,
        shade: P.clouds.shade,
        opacity: P.clouds.opacity,
        height: 0.14,
        wind: [0.003, 0.001],
      },
    });
    if (P.moon) {
      atmo.set({
        sunDir,
        moon: { dir: sunDirection(look - (sunAz - look) * 0.6, rng.range(16, 28)), color: P.moon.color, sizeDeg: P.moon.sizeDeg, phase: P.moon.phase },
      });
    }

    // local frame: u to the right, v away from the camera
    const fwd = heading(look);
    const right = heading(look + 90);
    const W = (u, v, y = 0) => [right.x * u + fwd.x * v, y, right.z * u + fwd.z * v];
    const yaw = -look * DEG;

    // -------------------------------------------------------------------- the skyline
    const shoreV = rng.range(620, 760);
    const small = makeRng(Math.floor(shoreV * 1000)); // details draw from here, so they never reshuffle the city
    const shore = (u) => shoreV + Math.sin(u * 0.0031 + rng.range(0, 6)) * 60 + Math.sin(u * 0.011) * 18;
    // a downtown peak somewhere left of centre or right of centre
    const coreU = rng.range(-500, 500);
    const coreR = rng.range(500, 800);

    const boxes = [];
    const rounds = [];
    const tops = []; // aviation lights
    const place = (u, v, w, d, h, style, round = false) => {
      const [x, , z] = W(u, v);
      const item = { x, z, w, d, h, rot: yaw + (rng.next() < 0.75 ? 0 : rng.range(-0.6, 0.6)), style, seed: rng.next(), lit: rng.range(P.lit[0], P.lit[1]), warm: rng.next() };
      (round ? rounds : boxes).push(item);
      return item;
    };

    const rows = [
      // [v offset from shore, spacing, height scale, count reach]
      [35, 34, 1.0, 1600],
      [140, 42, 1.1, 2000],
      [300, 50, 0.95, 2600],
      [560, 64, 0.8, 3400],
      [950, 80, 0.65, 4200],
    ];
    rows.forEach(([dv, step, hs, reach], row) => {
      for (let u = -reach; u <= reach; u += step * rng.range(0.75, 1.3)) {
        const v = shore(u) + dv + rng.range(-12, 12) * (row + 1);
        const core = Math.exp(-Math.pow((u - coreU) / coreR, 2));
        let h = (18 + 50 * Math.pow(rng.next(), 2.2) + 210 * core * Math.pow(rng.next(), 1.4)) * hs;
        if (row === 0) h *= 0.75;
        const w = step * rng.range(0.55, 0.9);
        const d = rng.range(18, 40);
        const style = core > 0.35 && h > 90 && rng.next() < 0.55 ? 1 : 0;
        const round = style === 1 && rng.next() < 0.18;
        const b = place(u, v, round ? w * 0.42 : w, round ? w * 0.42 : d, h, style, round);
        // setbacks: a narrower block stacked on top of some tall towers
        if (!round && h > 80 && rng.next() < 0.55) {
          const k = rng.range(0.55, 0.78);
          const extra = h * rng.range(0.18, 0.4);
          const top = { ...b, w: b.w * k, d: b.d * k, base: h, h: extra, seed: b.seed + 0.37 };
          boxes.push(top);
          h += extra;
        }
        // plant rooms and masts, so the tops aren't all cut off flat
        if (!round && h > 45 && row < 4 && small.next() < 0.75) {
          const last = boxes[boxes.length - 1];
          boxes.push({ ...last, w: last.w * small.range(0.3, 0.6), d: last.d * small.range(0.35, 0.6), base: h, h: small.range(4, 9), lit: 0, style: 0, seed: b.seed + 0.71 });
          if (h > 95 && small.next() < 0.5) boxes.push({ ...last, w: 1.3, d: 1.3, base: h, h: h * small.range(0.12, 0.24), lit: 0, style: 0, seed: b.seed + 0.83 });
        }
        if (h > 150) {
          const [x, , z] = W(u, v);
          tops.push([x, h + (rng.next() < 0.4 ? rng.range(8, 22) : 1), z]);
        }
      }
    });
    // a few landmark spires
    for (let i = 0; i < 2; i++) {
      const u = coreU + rng.range(-coreR * 0.5, coreR * 0.5);
      const v = shore(u) + rng.range(160, 360);
      const h = rng.range(260, 340);
      const b = place(u, v, rng.range(34, 44), rng.range(34, 44), h, 1);
      b.rot = yaw;
      boxes.push({ ...b, w: b.w * 0.6, d: b.d * 0.6, base: h, h: h * 0.16, seed: b.seed + 0.5 });
      const [x, , z] = W(u, v);
      tops.push([x, h * 1.16 + 30, z]);
    }

    const buildInstances = (list, geometry, round) => {
      const mesh = new THREE.InstancedMesh(geometry, towerMaterial(atmo, P, round), list.length);
      const info = new Float32Array(list.length * 4);
      const size = new Float32Array(list.length * 2);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const axis = new THREE.Vector3(0, 1, 0);
      list.forEach((b, i) => {
        q.setFromAxisAngle(axis, b.rot);
        m.compose(new THREE.Vector3(b.x, (b.base ?? 0) + 1.5, b.z), q, new THREE.Vector3(b.w, b.h, b.d));
        mesh.setMatrixAt(i, m);
        info.set([b.seed * 10, b.lit, b.warm, b.style], i * 4);
        size.set([b.w, (b.base ?? 0) + b.h], i * 2);
      });
      geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
      geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 2));
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      return mesh;
    };
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    boxGeo.translate(0, 0.5, 0);
    const roundGeo = new THREE.CylinderGeometry(1, 1, 1, 24, 1);
    roundGeo.translate(0, 0.5, 0);
    scene.add(buildInstances(boxes, boxGeo, false));
    if (rounds.length) scene.add(buildInstances(rounds, roundGeo, true));

    // the quay the city stands on: a dark band just above the water
    {
      const quay = new THREE.Mesh(
        new THREE.BoxGeometry(12000, 3, 4000),
        new THREE.ShaderMaterial({
          uniforms: { ...atmo.uniforms },
          vertexShader: /* glsl */ `
            varying vec3 vViewPos;
            void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = mv.xyz; gl_Position = projectionMatrix * mv; }`,
          fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
            varying vec3 vViewPos;
            void main() { gl_FragColor = vec4(atmoFog(vec3(0.004, 0.005, 0.009), vViewPos), 1.0); }`,
        }),
      );
      const [x, , z] = W(0, shoreV + 2000 - 70);
      quay.position.set(x, 0, z);
      quay.rotation.y = yaw;
      scene.add(quay);
    }

    // -------------------------------------------------------------------- lights
    const lights = [];
    const dots = { value: 800 };
    addUpdater((t, camera, height) => (dots.value = height / (2 * Math.tan((camera.fov * DEG) / 2))));
    const warmLamp = lin(P.warm[0], 5);
    const sodium = lin('#ffae5a', 5);
    const useSodium = rng.next() < 0.5;
    // promenade lamps along the shore
    for (let u = -2600; u <= 2600; u += 16) {
      const v = shore(u) - 6;
      lights.push({ p: W(u, v, 5), c: useSodium ? sodium : warmLamp, size: 3.0 });
    }
    // aviation beacons
    for (const [x, y, z] of tops) lights.push({ p: [x, y, z], c: lin('#ff2a1a', 9), size: 2.2, blink: rng.next() });

    // a suspension bridge reaching out across the water on one side
    const bridgeSide = rng.sign();
    const bA = [bridgeSide * rng.range(560, 640), rng.range(290, 330)];
    const bBu = bridgeSide * rng.range(70, 130);
    const bB = [bBu, shore(bBu) - 10];
    const bridgeLen = Math.hypot(bB[0] - bA[0], bB[1] - bA[1]);
    const deckY = 22;
    const towerT = [0.28, 0.72];
    const towerH = 118;
    const at = (t) => [bA[0] + (bB[0] - bA[0]) * t, bA[1] + (bB[1] - bA[1]) * t];
    const cableY = (t) => {
      // two towers, a main span sagging between them and side spans falling to the ends
      if (t < towerT[0]) return deckY + 4 + (towerH - deckY - 4) * Math.pow(t / towerT[0], 1.6);
      if (t > towerT[1]) return deckY + 4 + (towerH - deckY - 4) * Math.pow((1 - t) / (1 - towerT[1]), 1.6);
      const s = (t - towerT[0]) / (towerT[1] - towerT[0]);
      return deckY + 6 + (towerH - deckY - 6) * Math.pow(2 * s - 1, 2);
    };
    const bridgeCol = rng.pick([lin('#ffd9a0', 4), lin('#a8d8ff', 4), lin('#ffffff', 3.5)]);
    const ang = Math.atan2(bB[0] - bA[0], bB[1] - bA[1]);
    const beside = (t, s) => {
      const [u, v] = at(t);
      return [u + Math.cos(ang) * s, v - Math.sin(ang) * s];
    };
    for (let t = 0; t <= 1.0001; t += 8 / bridgeLen) {
      for (const s of [-9.4, 9.4]) lights.push({ p: W(...beside(t, s), deckY + 4), c: warmLamp, size: 2.0 });
    }
    for (let t = 0; t <= 1.0001; t += 11 / bridgeLen) for (const s of [-8, 8]) lights.push({ p: W(...beside(t, s), cableY(t) + 0.6), c: bridgeCol, size: 2.1 });
    // deck, piers, towers and cables in one mesh; floodlights wash up the towers from the deck
    const night = (geometry, wash) =>
      new THREE.Mesh(
        geometry,
        new THREE.ShaderMaterial({
          name: 'HarbourShapes',
          uniforms: { ...atmo.uniforms, uSkyLight: { value: new THREE.Color(...lin(P.ambient[0], P.ambient[1])) }, uShoreLight: { value: new THREE.Color(...lin(P.warm[0], 0.5)) }, uWash: { value: wash }, uShoreDir: { value: new THREE.Vector3(...W(0, 1)) } },
          vertexShader: /* glsl */ `
            attribute vec3 color;
            attribute vec2 aInfo;
            varying vec3 vN;
            varying vec3 vC;
            varying vec3 vP;
            varying vec3 vViewPos;
            varying float vGlow;
            void main() {
              vec4 w = modelMatrix * vec4(position, 1.0);
              vP = w.xyz;
              vN = mat3(modelMatrix) * normal;
              vC = color;
              vGlow = aInfo.y;
              vec4 mv = viewMatrix * w;
              vViewPos = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
            uniform vec3 uSkyLight;
            uniform vec3 uShoreLight;
            uniform vec3 uShoreDir;
            uniform float uWash;
            varying vec3 vN;
            varying vec3 vC;
            varying vec3 vP;
            varying vec3 vViewPos;
            varying float vGlow;
            void main() {
              vec3 n = vN / max(length(vN), 1e-4);
              vec3 l = uSkyLight * (0.35 + 0.65 * (n.y * 0.5 + 0.5));
              l += uShoreLight * (0.12 + 0.5 * max(dot(n, uShoreDir), 0.0));
              l += uShoreLight * uWash * exp(-abs(vP.y - ${deckY}.0) / 34.0) * step(${deckY}.0, vP.y) * (0.5 + 0.5 * abs(n.x));
              gl_FragColor = vec4(atmoFog(vC * mix(l, vec3(1.0), step(0.01, vGlow)) * max(vGlow, 1.0), vViewPos), 1.0);
            }`,
        }),
      );
    {
      const b = builder();
      const steel = lin('#5a6478');
      b.at(...W(...at(0.5), deckY), yaw - ang);
      b.box(0, 0, 0, 18, 2.4, bridgeLen, steel);
      b.box(0, -2.4, 0, 12, 2.4, bridgeLen, steel.map((v) => v * 0.6));
      for (const t of towerT) {
        b.at(...W(...at(t), 0), yaw - ang);
        for (const s of [-1, 1]) b.box(s * 8.4, towerH / 2, 0, 3.4, towerH, 4.6, steel);
        for (const y of [deckY + 12, deckY + 46, towerH - 4]) b.box(0, y, 0, 14, y > 100 ? 6 : 3.4, 3.2, steel);
        b.box(0, 3, 0, 28, 7, 13, steel.map((v) => v * 0.6));
        for (const s of [-8.4, 8.4]) lights.push({ p: W(...beside(t, s), towerH + 2), c: lin('#ff2a1a', 8), size: 2.0, blink: rng.next() });
      }
      for (const t of [0.05, 0.15, 0.85, 0.95]) {
        b.at(...W(...at(t), 0), yaw - ang);
        b.box(0, deckY / 2 - 2, 0, 12, deckY, 4, steel.map((v) => v * 0.6));
      }
      b.home();
      const n = 60;
      for (const s of [-8, 8]) {
        b.rod(Array.from({ length: n + 1 }, (_, i) => W(...beside(i / n, s), cableY(i / n))), 0.5, steel, 0, 0, 4);
        for (let i = 1; i < n; i++) b.rod([W(...beside(i / n, s), deckY), W(...beside(i / n, s), cableY(i / n))], 0.17, steel, 0, 0, 3);
      }
      const mesh = night(b.geometry(), 1.5);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // yachts at their moorings close by, masts against the lights, a lamp left on in the cabin
    {
      const b = builder();
      const cabinLight = lin(P.warm[0], 1);
      const yacht = (k, hull) => {
        const L = 5.2 * k;
        const ribs = 12;
        // half breadth and sheer along the hull, bow at +z
        const wide = (q) => 1.45 * k * Math.pow(Math.sin(Math.PI * Math.min(0.5, 0.16 + q * 0.42)), 0.8) * (q > 0.45 ? Math.pow(1 - (q - 0.45) / 0.55, 0.62) : 1);
        const top = (q) => (0.95 + 0.5 * q * q) * k;
        const z = (q) => (q - 0.46) * 2 * L;
        for (let i = 0; i < ribs; i++) {
          const [q0, q1] = [i / ribs, (i + 1) / ribs];
          for (const s of [-1, 1]) {
            const p = (q, up) => [s * wide(q) * (up ? 1 : 0.72), up ? top(q) : -0.4, z(q) - (up ? 0 : q * 0.5)];
            const f = [p(q0, 0), p(q1, 0), p(q1, 1), p(q0, 1)];
            b.quad(...(s < 0 ? f : [f[1], f[0], f[3], f[2]]), hull);
          }
          b.quad([-wide(q0), top(q0), z(q0)], [wide(q0), top(q0), z(q0)], [wide(q1), top(q1), z(q1)], [-wide(q1), top(q1), z(q1)], lin('#8a6a48'));
        }
        b.quad([wide(0) * 0.72, -0.4, z(0)], [-wide(0) * 0.72, -0.4, z(0)], [-wide(0), top(0), z(0)], [wide(0), top(0), z(0)], hull);
        // coachroof with lit ports
        b.box(0, 1.35 * k, 0.4 * k, 1.5 * k, 0.6 * k, 4.2 * k, lin('#c8ccd4'));
        for (const s of [-1, 1]) for (const w of [-1.2, 0, 1.2]) b.box(s * 0.77 * k, 1.4 * k, (0.4 + w) * k, 0.03, 0.2 * k, 0.62 * k, cabinLight, 0, 2.2);
        const mast = 12.5 * k;
        b.rod([[0, 1, 1.2 * k], [0, mast, 1.2 * k]], 0.075 * k, lin('#aab2c0'), 0, 0, 5);
        b.rod([[0, 2.5 * k, 1.1 * k], [0, 2.35 * k, -3.7 * k]], 0.17 * k, lin('#30406a'), 0, 0, 6); // furled sail
        for (const y of [0.45, 0.72]) b.rod([[-1.1 * k, mast * y, 1.2 * k], [1.1 * k, mast * y, 1.2 * k]], 0.03 * k, lin('#aab2c0'), 0, 0, 3);
        const stay = (x, y, zz) => b.rod([[0, mast * 0.98, 1.2 * k], [x, y, zz]], 0.012 * k, lin('#aab2c0'), 0, 0, 3);
        stay(0, top(1), z(1));
        stay(0, top(0), z(0));
        stay(1.3 * k, 1.1 * k, 1.2 * k);
        stay(-1.3 * k, 1.1 * k, 1.2 * k);
      };
      const berths = [[17, 47, 1.05, 0.9], [27, 60, 1.2, 1.2], [9.5, 74, 1.0, 0.7], [36, 82, 1.15, 1.0]];
      const hulls = ['#e4e8f0', '#28406c', '#e4e8f0', '#7a2c34'];
      berths.forEach(([u, v, k, turn], i) => {
        const one = builder();
        Object.assign(b, one); // each boat rocks by itself, so each is a mesh of its own
        yacht(k * small.range(0.94, 1.08), lin(hulls[i]));
        const mesh = night(b.geometry(), 0);
        const [x, , z] = W(-bridgeSide * (u + small.range(-1.5, 1.5)), v + small.range(-2, 2));
        mesh.position.set(x, 0, z);
        mesh.rotation.order = 'YXZ';
        const heading0 = yaw + bridgeSide * (turn + small.range(-0.15, 0.15));
        scene.add(mesh);
        const mastLight = lightPoints(atmo, [{ p: [0, 12.9 * k, 1.2 * k], c: lin('#fff0d8', 5), size: 0.5 }], dots);
        mesh.add(mastLight);
        const s = small.range(0, 6);
        addUpdater((t) => {
          mesh.position.y = Math.sin(t * 0.55 + s) * 0.07;
          mesh.rotation.set(Math.sin(t * 0.43 + s * 2) * 0.012, heading0 + Math.sin(t * 0.09 + s) * 0.05, Math.sin(t * 0.62 + s) * 0.026);
        });
      });
    }

    // boats drifting across the harbour, each a few lights
    const boats = [];
    const boatCount = 3 + Math.floor(rng.next() * 3);
    for (let i = 0; i < boatCount; i++) {
      boats.push({
        v: rng.range(160, shoreV - 120),
        u0: rng.range(-1200, 1200),
        speed: rng.sign() * rng.range(2.5, 6),
        kind: rng.next(),
      });
    }
    const boatLights = [];
    boats.forEach((b, i) => {
      const n = b.kind < 0.4 ? 9 : 3;
      for (let k = 0; k < n; k++) {
        const c = k === 0 ? lin('#ff3a2a', 5) : k === 1 ? lin('#3aff8a', 5) : lin(P.warm[0], 4);
        boatLights.push({ p: [0, 0, 0], c, size: 1.0, boat: i, k, n });
      }
    });
    const boatPoints = lightPoints(atmo, boatLights.map((b) => ({ p: b.p, c: b.c, size: b.size })), dots);
    scene.add(boatPoints);
    const bpos = boatPoints.geometry.attributes.position;
    addUpdater((t) => {
      boatLights.forEach((bl, j) => {
        const b = boats[bl.boat];
        let u = b.u0 + b.speed * t;
        u = ((u + 2200) % 4400 + 4400) % 4400 - 2200;
        const along = bl.k < 2 ? (bl.k === 0 ? -1 : 1) * 2 : (bl.k - 2 - (bl.n - 3) / 2) * 3.2;
        const y = bl.k < 2 ? 2.2 : 3.4 + (bl.n > 3 ? (bl.k % 2) * 1.6 : 0);
        const [x, , z] = W(u + along * Math.sign(b.speed), b.v, y + Math.sin(t * 0.9 + bl.boat) * 0.15);
        bpos.setXYZ(j, x, y, z);
      });
      bpos.needsUpdate = true;
    });

    scene.add(lightPoints(atmo, lights, dots));

    // mooring posts close by, for something in the foreground
    {
      const posts = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.35, 0.4, 1, 8).translate(0, 0.5, 0),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.006, 0.006, 0.01) }),
        7,
      );
      const m = new THREE.Matrix4();
      const camSide = -bridgeSide;
      for (let i = 0; i < 7; i++) {
        const u = camSide * (rng.range(14, 40) + i * 9);
        const v = rng.range(26, 60) + i * 6;
        const h = rng.range(2.5, 4.5);
        m.compose(new THREE.Vector3(...W(u, v, -1)), new THREE.Quaternion(), new THREE.Vector3(1, h, 1));
        posts.setMatrixAt(i, m);
      }
      scene.add(posts);
    }

    // -------------------------------------------------------------------- the water
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(12000, 12000), {
      shader: HarbourShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.003,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.water, 0.6));
    water.material.uniforms.uStreak.value = P.streak;
    water.material.uniforms.uRain.value = P.rain ? 1 : 0;
    water.rotation.x = -Math.PI / 2;
    scene.add(water);

    if (P.rain) {
      const rain = createParticles({
        rng,
        count: 900,
        box: [40, 24, 40],
        color: ['#b8b4e0', 0.5],
        size: 0.05,
        velocity: [0.6, -9, 0.3],
        sway: 0.1,
        additive: true,
        opacity: 0.7,
        twinkle: 0,
      });
      scene.add(rain.object);
      addUpdater(rain.update);
    }

    const camSway = rng.range(20, 40);
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.55, 0.5, 0.9],
        vignette: 0.42,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const u = Math.sin(t * 0.012) * camSway;
        const v = Math.sin(t * 0.008) * 10;
        const [x, , z] = W(u, v);
        pos.set(x, 4.2 + Math.sin(t * 0.5) * 0.12, z);
        const aim = heading(look + Math.sin(t * 0.01) * 3);
        target.set(pos.x + aim.x * 600, pos.y + 34, pos.z + aim.z * 600);
      },
    };
  },
};

