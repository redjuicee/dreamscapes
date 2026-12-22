import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { createOcean } from '../ocean.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, heading, lin, makeRng, smoothstep, sunDirection } from '../util.js';

// The open ocean in a gale. Long grey-green swells march past, their crests breaking white and
// torn into spray by the wind, under low racing cloud. A small fishing boat, lights burning,
// climbs each swell and slides down the back of it; the camera rides the same sea, low down.

const MOODS = {
  gale: {
    scud: [[150, 22, 0.47, 0.92, 0.75], [250, 15, 0.5, 0.75, 0.9]],
    zenith: ['#3c4648', 1],
    horizon: '#8a9894',
    ground: '#151c1c',
    sun: ['#d8dccc', 0.45],
    sunEl: 18,
    sunAz: 40,
    horizonGlow: 0.2,
    clouds: { cover: 0.82, scale: 1.5, lit: ['#8e9a98', 0.8], shade: '#232b2e', opacity: 0.97, height: 0.2, wind: [0.016, 0.006] },
    fog: { density: 0.0042, falloff: 0.006, base: 0, tint: ['#6e7c7a', 0.65] },
    deep: '#06120f',
    scatter: '#2f6a5a',
    swell: 1,
    foam: 1,
    spray: 1,
    rain: 1,
    lights: 0.7,
    hull: 0.85,
    exposure: 1.0,
    bloom: [0.3, 0.5, 1.2],
    grade: { contrast: 1.12, saturation: 0.9, lift: '#060c0c', gain: '#f2fbf6' },
  },
  lastlight: {
    scud: [[140, 20, 0.48, 0.92, 0.7]],
    zenith: ['#1a1c26', 1],
    horizon: '#d07040',
    ground: '#120f10',
    sun: ['#ffa060', 1.5],
    sunEl: 2.2,
    sunAz: -12,
    horizonGlow: 0.8,
    clouds: { cover: 0.93, scale: 1.6, lit: ['#6a5056', 0.9], shade: '#14141c', opacity: 0.98, height: 0.16, wind: [0.016, 0.006] },
    fog: { density: 0.0028, falloff: 0.006, base: 0, tint: ['#6a4a44', 0.35] },
    deep: '#060c10',
    scatter: '#3a5a52',
    swell: 0.95,
    foam: 0.85,
    spray: 0.85,
    rain: 0,
    lights: 0.9,
    hull: 0.4,
    exposure: 0.85,
    bloom: [0.4, 0.5, 1.1],
    godRays: { strength: 0.35, threshold: 2.0, tint: '#ffb07a' },
    grade: { contrast: 1.14, saturation: 1.08, lift: '#0a0810', gain: '#fff2e6' },
  },
  night: {
    scud: [[150, 24, 0.47, 0.92, 0.85], [250, 16, 0.5, 0.75, 1.0]],
    zenith: ['#0a0e14', 1],
    horizon: '#1e2a30',
    ground: '#040607',
    sun: ['#8aa0c0', 0.25],
    sunEl: 30,
    sunAz: 60,
    horizonGlow: 0.15,
    clouds: { cover: 0.88, scale: 1.6, lit: ['#3a4650', 0.6], shade: '#0a0e12', opacity: 0.97, height: 0.18, wind: [0.018, 0.007] },
    fog: { density: 0.0045, falloff: 0.006, base: 0, tint: ['#1a2228', 0.6] },
    deep: '#020606',
    scatter: '#14302a',
    swell: 1,
    foam: 0.8,
    spray: 0.9,
    rain: 1.2,
    lights: 1.4,
    hull: 0.25,
    lightning: true,
    exposure: 1.25,
    bloom: [0.7, 0.5, 0.85],
    grade: { contrast: 1.1, saturation: 1.0, lift: '#03070a', gain: '#e8f2ff' },
  },
  clearing: {
    scud: [[230, 12, 0.6, 0.55, 1.15]],
    zenith: ['#3f6a96', 1],
    horizon: '#c4d0d0',
    ground: '#18222a',
    sun: ['#fff0d0', 1.4],
    sunEl: 24,
    sunAz: 165,
    horizonGlow: 0.3,
    clouds: { cover: 0.56, scale: 1.6, lit: ['#f2f2ec', 1.0], shade: '#5a6670', opacity: 0.92, height: 0.1, wind: [0.012, 0.004] },
    fog: { density: 0.0016, falloff: 0.006, base: 0, tint: ['#9aaab0', 0.4] },
    deep: '#041420',
    scatter: '#2a6a70',
    swell: 0.72,
    foam: 0.15,
    streaks: 0.04,
    spray: 0.3,
    rain: 0,
    lights: 0.4,
    hull: 1,
    rainbow: true,
    exposure: 0.95,
    bloom: [0.3, 0.5, 1.4],
    grade: { contrast: 1.1, saturation: 1.1, lift: '#04080e', gain: '#fffaf0' },
  },
};

// The same Gerstner sum as the ocean's vertex shader, on the CPU, so the boat and the camera can
// ride the waves the water is drawn with.
function makeSea(waves) {
  const W = waves.map(([ang, steep, len]) => {
    const k = (Math.PI * 2) / len;
    return { dx: Math.cos(ang), dz: Math.sin(ang), k, c: Math.sqrt(9.8 / k), a: steep / k };
  });
  const out = [0, 0, 0];
  const disp = (x, z, t) => {
    let px = 0;
    let py = 0;
    let pz = 0;
    for (const w of W) {
      const f = w.k * (w.dx * x + w.dz * z - w.c * t * 0.6);
      const co = Math.cos(f);
      px += w.dx * w.a * co;
      py += w.a * Math.sin(f);
      pz += w.dz * w.a * co;
    }
    const fade = Math.exp(-Math.hypot(x, z) / 2200);
    out[0] = x + px * fade;
    out[1] = py * fade;
    out[2] = z + pz * fade;
    return out;
  };
  // height of the drawn surface above the point (x, z): find the grid point that moves there
  const height = (x, z, t) => {
    let gx = x;
    let gz = z;
    for (let i = 0; i < 4; i++) {
      const d = disp(gx, gz, t);
      gx -= d[0] - x;
      gz -= d[2] - z;
    }
    return disp(gx, gz, t)[1];
  };
  return { height };
}

const GERSTNER_GLSL = /* glsl */ `
  uniform vec4 uWaves[WAVE_COUNT];
  vec3 seaDisp(vec2 p, float t) {
    vec3 d = vec3(0.0);
    for (int i = 0; i < WAVE_COUNT; i++) {
      vec4 w = uWaves[i];
      float k = 6.2831853 / w.w;
      float c = sqrt(9.8 / k);
      float f = k * (dot(w.xy, p) - c * t * 0.6);
      float a = w.z / k;
      d += vec3(w.x * a * cos(f), a * sin(f), w.y * a * cos(f));
    }
    return d;
  }
  // height of the surface over p, and how far up its wave it is (0 trough .. 1 crest)
  vec2 seaHeight(vec2 p, float t, float amp) {
    vec2 g = p;
    for (int i = 0; i < 2; i++) g = p - seaDisp(g, t).xz;
    vec3 d = seaDisp(g, t);
    return vec2(d.y, clamp(d.y / amp * 0.5 + 0.5, 0.0, 1.0));
  }
`;

// Spray torn off the crests: soft sprites that live in a box round the view, stream downwind,
// and only show where a crest is passing under them.
function createSpray(atmo, { rng, count, box, centre, waves, amp, wind, size, color, alpha, lift, speed, crest, near = 6, thin = 4, key }) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    pos.set([(rng.next() - 0.5) * box, 0, (rng.next() - 0.5) * box], i * 3);
    seed.set([rng.next(), rng.next(), rng.next(), rng.next()], i * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const material = new THREE.ShaderMaterial({
    name: `Spray-${key}`,
    defines: { WAVE_COUNT: waves.value.length },
    uniforms: {
      uTime: atmo.uniforms.uTime,
      uWaves: waves,
      uAmp: { value: amp },
      uWind: { value: wind },
      uBox: { value: box },
      uCentre: { value: centre },
      uSize: { value: size },
      uScale: { value: 800 },
      uColor: { value: new THREE.Color(...color) },
      uAlpha: { value: alpha },
      uLift: { value: lift },
      uSpeed: { value: speed },
      uCrest: { value: crest },
      uNear: { value: near },
      uThin: { value: thin },
      uFogDensity: atmo.uniforms.uFogDensity,
    },
    vertexShader:
      GERSTNER_GLSL +
      /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform float uAmp;
      uniform vec2 uWind;
      uniform float uBox;
      uniform vec3 uCentre;
      uniform float uSize;
      uniform float uScale;
      uniform float uLift;
      uniform float uSpeed;
      uniform float uCrest;
      uniform float uFogDensity;
      uniform float uNear;
      varying float vA;
      varying vec2 vDir;
      void main() {
        // each sprite lives a few seconds: born on the water, flung up and downwind, falling back
        float life = fract(uTime * (0.25 + 0.2 * aSeed.x) + aSeed.y);
        vec2 p = position.xz + uWind * (uTime * uSpeed * (0.7 + 0.6 * aSeed.z));
        p = mod(p - uCentre.xz + uBox * 0.5, uBox) - uBox * 0.5 + uCentre.xz;
        vec2 born = p - uWind * life * uSpeed * 2.5;
        vec2 h = seaHeight(born, uTime - life * 2.5, uAmp);
        float onCrest = smoothstep(uCrest, uCrest + 0.12, h.y);
        vec2 hn = seaHeight(p, uTime, uAmp);
        float y = max(h.x, hn.x) + 0.2 + uLift * (0.4 + aSeed.w) * life * (1.6 - life) * 1.6;
        vec3 w = vec3(p.x, y, p.y);
        vec4 mv = viewMatrix * vec4(w, 1.0);
        float dist = max(-mv.z, 0.1);
        gl_PointSize = uSize * uScale * (0.5 + aSeed.w) * (0.6 + life) / dist;
        // which way the wind carries it across the screen, so the sprite is drawn as a streak
        vec4 c0 = projectionMatrix * mv;
        vec4 c1 = projectionMatrix * viewMatrix * vec4(w + vec3(uWind.x, 0.15, uWind.y), 1.0);
        vec2 sd = c1.xy / max(c1.w, 0.01) - c0.xy / max(c0.w, 0.01);
        vDir = sd / max(length(sd), 1e-4);
        vec2 rel = abs(p - uCentre.xz) / (uBox * 0.5);
        float edge = 1.0 - smoothstep(0.75, 1.0, max(rel.x, rel.y));
        vA = onCrest * edge * sin(life * 3.14159) * exp(-dist * uFogDensity * 2.5) * smoothstep(uNear * 0.3, uNear, dist) * (1.0 - smoothstep(55.0, 105.0, dist));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uAlpha;
      uniform float uThin;
      varying float vA;
      varying vec2 vDir;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        q.y = -q.y;
        float d = length(vec2(dot(q, vDir), dot(q, vec2(-vDir.y, vDir.x)) * uThin));
        float a = smoothstep(0.5, 0.05, d);
        gl_FragColor = vec4(uColor, a * a * vA * uAlpha);
      }`,
    transparent: true,
    depthWrite: false,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 8;
  return {
    object: points,
    update(t, camera, drawingHeight) {
      material.uniforms.uScale.value = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
  };
}

// Rain: thin streaks falling slantwise through a box round the camera.
function createRain(atmo, { rng, count, color, wind }) {
  const pos = new Float32Array(count * 6 * 3);
  const seed = new Float32Array(count * 6 * 2);
  const corner = [
    [-1, 0],
    [1, 0],
    [1, 1],
    [-1, 0],
    [1, 1],
    [-1, 1],
  ];
  for (let i = 0; i < count; i++) {
    const p = [(rng.next() - 0.5) * 60, rng.next() * 30, (rng.next() - 0.5) * 60];
    const s = rng.next();
    corner.forEach(([cx, cy], k) => {
      pos.set(p, (i * 6 + k) * 3);
      seed.set([cx, cy + s * 0.001], (i * 6 + k) * 2);
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aCorner', new THREE.BufferAttribute(seed, 2));
  const material = new THREE.ShaderMaterial({
    name: 'StormRain',
    uniforms: { uTime: atmo.uniforms.uTime, uCentre: { value: new THREE.Vector3() }, uColor: { value: new THREE.Color(...color) }, uFall: { value: new THREE.Vector3(wind.x * 9, -16, wind.y * 9) } },
    vertexShader: /* glsl */ `
      attribute vec2 aCorner;
      uniform float uTime;
      uniform vec3 uCentre;
      uniform vec3 uFall;
      varying float vA;
      varying float vX;
      void main() {
        vec3 box = vec3(60.0, 30.0, 60.0);
        vec3 p = position + uFall * uTime;
        p = mod(p - uCentre + box * 0.5, box) - box * 0.5 + uCentre;
        vec3 streak = uFall * 0.035;
        vec3 w = p + streak * aCorner.y;
        vec3 toCam = cameraPosition - w;
        vec3 side = cross(streak, toCam);
        side /= max(length(side), 1e-4);
        w += side * aCorner.x * 0.011;
        vec4 mv = viewMatrix * vec4(w, 1.0);
        float dist = -mv.z;
        vA = smoothstep(1.0, 4.0, dist) * (1.0 - smoothstep(18.0, 30.0, dist));
        vX = aCorner.x;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vA;
      varying float vX;
      void main() {
        gl_FragColor = vec4(uColor, (1.0 - abs(vX)) * vA * 0.09);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9;
  return {
    object: mesh,
    update(t, camera) {
      material.uniforms.uCentre.value.copy(camera.position);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// A small stern trawler, about 15 m long, bow towards +X: a high flared bow, a wheelhouse forward
// with lit windows, a mast with its lights, a gantry at the stern and two outrigger booms.

function trawler(P) {
  const pos = [];
  const col = [];
  const tri = (a, b, c, ca, cb = ca, cc = ca) => {
    pos.push(...a, ...b, ...c);
    col.push(...ca, ...cb, ...cc);
  };
  const quad = (a, b, c, d, ca) => {
    tri(a, b, c, ca);
    tri(a, c, d, ca);
  };
  const k = P.hull;
  const amb = (hex, s = 1) => lin(hex, s * k);
  const hullDark = amb('#20262c', 0.9);
  const hullRed = amb('#7a1c16', 0.8);
  const white = amb('#d8d8d0', 0.75);
  const whiteShade = amb('#9a9c98', 0.6);
  const deck = amb('#4a4038', 0.6);
  const steel = amb('#30343a', 0.7);
  const glass = lin('#ffc878', 2.4 * P.lights + 0.4);
  const L = 15;
  const N = 12;
  const half = (u) => 2.3 * Math.pow(Math.max(0, 1 - Math.pow(Math.max(0, u - 0.55) / 0.45, 2.2)), 0.6) * (0.82 + 0.18 * Math.min(1, u * 4)); // u 0 stern .. 1 bow
  const sheer = (u) => 1.6 + 1.1 * Math.pow(Math.max(0, u - 0.5) * 2, 2);
  for (let i = 0; i < N; i++) {
    const u0 = i / N;
    const u1 = (i + 1) / N;
    const x0 = u0 * L - L / 2;
    const x1 = u1 * L - L / 2;
    for (const s of [-1, 1]) {
      const top0 = [x0, sheer(u0), s * half(u0)];
      const top1 = [x1, sheer(u1), s * half(u1)];
      const mid0 = [x0, 0.5, s * half(u0) * 0.98];
      const mid1 = [x1, 0.5, s * half(u1) * 0.98];
      const bot0 = [x0, -1.3, s * half(u0) * 0.25];
      const bot1 = [x1, -1.3, s * half(u1) * 0.25];
      const shade = s > 0 ? 1 : 0.75;
      quad(top0, top1, mid1, mid0, hullDark.map((c) => c * shade));
      quad(mid0, mid1, bot1, bot0, hullRed.map((c) => c * shade * 0.8));
      // bulwark top rail, pale
      quad(top0, top1, [x1, sheer(u1) + 0.12, s * half(u1)], [x0, sheer(u0) + 0.12, s * half(u0)], white.map((c) => c * shade));
      // deck
      quad([x0, 1.1, 0], [x1, 1.1, 0], [x1, 1.1, s * half(u1) * 0.98], [x0, 1.1, s * half(u0) * 0.98], deck);
    }
  }
  // transom
  quad([-L / 2, sheer(0), -half(0)], [-L / 2, sheer(0), half(0)], [-L / 2, -1.3, half(0) * 0.25], [-L / 2, -1.3, -half(0) * 0.25], hullDark.map((c) => c * 0.6));
  const box = (x0, x1, y0, y1, w, c, cs = c) => {
    quad([x0, y0, -w], [x1, y0, -w], [x1, y1, -w], [x0, y1, -w], cs);
    quad([x0, y0, w], [x0, y1, w], [x1, y1, w], [x1, y0, w], c);
    quad([x1, y0, -w], [x1, y0, w], [x1, y1, w], [x1, y1, -w], c);
    quad([x0, y0, -w], [x0, y1, -w], [x0, y1, w], [x0, y0, w], cs);
    quad([x0, y1, -w], [x1, y1, -w], [x1, y1, w], [x0, y1, w], c.map((v) => v * 1.1));
  };
  // wheelhouse, with a band of lit windows all round
  box(0.4, 4.6, 1.1, 3.4, 1.5, white, whiteShade);
  box(0.6, 4.3, 3.4, 4.9, 1.35, white, whiteShade);
  const win = (x0, x1, z, y0, y1) => quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], glass);
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) win(0.9 + i * 1.1, 1.7 + i * 1.1, s * 1.37, 3.8, 4.5);
  for (let i = 0; i < 3; i++) quad([4.32, 3.8, -1.1 + i * 0.8], [4.32, 3.8, -0.5 + i * 0.8], [4.32, 4.5, -0.5 + i * 0.8], [4.32, 4.5, -1.1 + i * 0.8], glass);
  box(0.6, 4.3, 4.9, 5.05, 1.45, steel);
  // mast, gantry and booms: thin square spars
  const spar = (a, b, w, c) => {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const s1 = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(w);
    const s2 = new THREE.Vector3().crossVectors(d, s1).normalize().multiplyScalar(w);
    const P0 = new THREE.Vector3(...a);
    const P1 = new THREE.Vector3(...b);
    const ring = [s1.clone().add(s2), s1.clone().sub(s2), s1.clone().negate().sub(s2), s1.clone().negate().add(s2)];
    for (let i = 0; i < 4; i++) {
      const r0 = ring[i];
      const r1 = ring[(i + 1) % 4];
      quad(P0.clone().add(r0).toArray(), P0.clone().add(r1).toArray(), P1.clone().add(r1).toArray(), P1.clone().add(r0).toArray(), c);
    }
  };
  spar([0.0, 4.9, 0], [0.0, 11.5, 0], 0.09, steel);
  spar([0.0, 9.5, -1.2], [0.0, 9.5, 1.2], 0.05, steel);
  for (const s of [-1, 1]) {
    spar([-6.6, 1.2, s * 1.7], [-6.4, 6.0, s * 1.5], 0.12, hullRed);
    spar([0.2, 4.0, s * 0.3], [-1.5, 8.5, s * 6.5], 0.05, steel); // outriggers, raised for the storm
    spar([0.0, 10.5, 0], [-1.5, 8.5, s * 6.5], 0.015, steel);
  }
  spar([-6.4, 6.0, -1.5], [-6.4, 6.0, 1.5], 0.12, hullRed);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

// Glowing points for the boat's and the lighthouse's lamps: each has its own colour and size.
function createGlows(list) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((l) => l.p), 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(list.flatMap((l) => l.c), 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(list.map((l) => l.s), 1));
  const material = new THREE.ShaderMaterial({
    name: 'StormGlows',
    uniforms: { uScale: { value: 800 }, uGain: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      uniform float uScale;
      varying vec3 vColor;
      void main() {
        vColor = aColor;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mv.z, 0.1);
        // never smaller than a few pixels, so a lamp far off still reads as a point of light
        gl_PointSize = max(aSize * uScale / dist, 3.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uGain;
      varying vec3 vColor;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float core = exp(-d * d * 18.0);
        float halo = exp(-d * d * 3.5) * 0.25;
        gl_FragColor = vec4(vColor * (core * 3.0 + halo) * uGain, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 12;
  return points;
}

// A rainbow: a band of colour 42 degrees round the point opposite the sun, drawn on a dome.
// Low scud: ragged rags of cloud racing down the wind under the cloud deck. A big plane that
// follows the camera; the shapes are noise stretched along the wind and torn at the edges, and
// the colours come from the cloud uniforms, so lightning lights them up too.
function createScud(atmo, { height, windAngle, speed, cover, opacity, tone, stretch = 3.4, seed = 0 }) {
  const material = new THREE.ShaderMaterial({
    name: 'StormScud',
    uniforms: {
      ...atmo.uniforms,
      uWindDir: { value: new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle)) },
      uScud: { value: new THREE.Vector4(speed, cover, opacity, tone) },
      uStretch: { value: stretch },
      uSeed: { value: seed },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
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
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform vec2 uWindDir;
      uniform vec4 uScud;
      uniform float uStretch;
      uniform float uSeed;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        float dist = length(vViewPos);
        float along = dot(vWorld.xz, uWindDir);
        float across = dot(vWorld.xz, vec2(-uWindDir.y, uWindDir.x));
        vec2 q = vec2(along * 0.0024 - uTime * uScud.x * 0.0024, across * 0.0024 * uStretch) + uSeed;
        vec2 warp = vec2(dsNoise(q * 0.6 + 3.0), dsNoise(q * 0.6 + 7.0)) - 0.5;
        float n = dsFbm(q + warp * 1.2);
        float d = smoothstep(uScud.y, uScud.y + 0.32, n);
        if (d <= 0.0) discard;
        // torn edges: fine streaks along the wind, moving a little faster than the body
        float px = dist * 0.0012;
        vec2 f = vec2(along * 0.016 - uTime * uScud.x * 0.02, across * 0.016 * uStretch * 0.8) + uSeed * 3.0;
        float rag = dsNoise(f) * 0.6 + dsNoise(f * 2.3 + 5.0) * 0.4;
        rag = mix(0.5, rag, 1.0 - smoothstep(0.4, 1.2, px * 0.016 * uStretch * 10.0));
        d = smoothstep(0.02, 0.95, d * (0.45 + rag * 1.0) - 0.08);
        if (d <= 0.0) discard;
        float lit = clamp(0.2 + (n - uScud.y) * 1.5 + (dsNoise(q * 3.0 + warp) - 0.5) * 0.6, 0.0, 1.0);
        vec3 col = mix(uCloudShade, uCloudLit, 0.15 + lit * 0.3) * uScud.w;
        col = atmoFog(col, vViewPos);
        float fade = 1.0 - smoothstep(1400.0, 2800.0, dist);
        gl_FragColor = vec4(col, d * uScud.z * fade);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = height;
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.x = camera.position.x;
    mesh.position.z = camera.position.z;
    mesh.updateMatrixWorld();
  };
  return mesh;
}

function createRainbow(atmo, antisolar, strength) {
  const material = new THREE.ShaderMaterial({
    name: 'Rainbow',
    uniforms: { uAnti: { value: antisolar }, uStrength: { value: strength }, uTime: atmo.uniforms.uTime },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uAnti;
      uniform float uStrength;
      varying vec3 vDir;
      float g2(float v) { return exp(-v * v); }
      vec3 band(float x) {
        // x: 0 inner (violet) .. 1 outer (red)
        vec3 c = vec3(0.0);
        c += vec3(0.5, 0.2, 0.9) * g2((x - 0.08) * 7.0);
        c += vec3(0.15, 0.35, 1.0) * g2((x - 0.25) * 7.0);
        c += vec3(0.1, 0.9, 0.3) * g2((x - 0.47) * 7.0);
        c += vec3(1.0, 0.9, 0.1) * g2((x - 0.66) * 7.0);
        c += vec3(1.0, 0.25, 0.05) * g2((x - 0.86) * 7.0);
        return c;
      }
      void main() {
        vec3 rd = vDir / max(length(vDir), 1e-4);
        float ang = acos(clamp(dot(rd, uAnti), -1.0, 1.0)) * 57.29578;
        float x = (ang - 40.3) / 2.2;
        vec3 c = band(clamp(x, -0.5, 1.5)) * step(-0.3, x) * step(x, 1.3);
        float sec = (ang - 50.5) / 3.0; // the faint second bow, colours reversed
        c += band(clamp(1.0 - sec, -0.5, 1.5)) * step(-0.3, sec) * step(sec, 1.3) * 0.3;
        c += vec3(0.08) * (1.0 - smoothstep(38.0, 41.0, ang)); // brighter sky inside the bow
        float fade = smoothstep(0.0, 0.04, rd.y) * (0.6 + 0.4 * smoothstep(0.02, 0.25, rd.y));
        gl_FragColor = vec4(c * fade * uStrength, 1.0);
      }`,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(4000, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.onBeforeRender = (r, s, cam) => {
    mesh.position.copy(cam.position);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// A jagged lightning bolt from the cloud base to the sea, built once and flashed when it strikes.
function boltGeometry(rng, height) {
  const pos = [];
  const segs = [];
  const grow = (x, y, w, depth) => {
    let px = x;
    let py = y;
    while (py > 0) {
      const ny = py - rng.range(height * 0.03, height * 0.08);
      const nx = px + rng.range(-1, 1) * height * 0.04;
      segs.push([px, py, nx, Math.max(ny, 0), w]);
      if (depth < 2 && rng.next() < 0.12) grow(nx, ny, w * 0.5, depth + 1);
      if (depth > 0 && rng.next() < 0.15) return;
      px = nx;
      py = ny;
    }
  };
  grow(0, height, height * 0.006, 0);
  for (const [x0, y0, x1, y1, w] of segs) {
    pos.push(x0 - w, y0, 0, x0 + w, y0, 0, x1 + w, y1, 0, x0 - w, y0, 0, x1 + w, y1, 0, x1 - w, y1, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'storm-sea',
  title: 'Storm Sea',
  subtitle: 'A lone fishing boat climbing grey swells in a gale',
  swatch: ['#2c3a3c', '#9fb8b0'],
  seed: 2,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const moodName = rng.pick(['gale', 'lastlight', 'night', 'clearing']);
    const M = MOODS[moodName];
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const look = rng.range(-15, 15); // the camera looks this way, towards the boat
    const sunDir = sunDirection(look + M.sunAz + rng.range(-8, 8), M.sunEl);

    atmo.set({
      zenith: M.zenith,
      horizon: M.horizon,
      ground: M.ground,
      skyCurve: 0.5,
      sunDir,
      sunColor: M.sun,
      glow: moodName === 'lastlight' ? [0.9, 10, 40, 0.6] : [0.3, 6, 0, 1],
      horizonGlow: M.horizonGlow,
      fog: M.fog,
      clouds: M.clouds,
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // ---- the sea: swells marching towards the camera from ahead and a little to one side
    const toward = look * (Math.PI / 180) + Math.PI / 2; // wave travel direction, angle in xz
    const windA = toward + rng.sign() * rng.range(0.35, 0.6);
    // the cloud deck races the same way as the wind and the swell
    {
      const ws = moodName === 'clearing' ? 0.012 : 0.03;
      atmo.uniforms.uWind.value.set(-Math.cos(windA) * ws, -Math.sin(windA) * ws);
    }
    const sw = M.swell;
    const waves = [
      [windA, 0.3 * sw, 118],
      [windA + 0.32, 0.2 * sw, 76],
      [windA - 0.4, 0.16 * sw, 47],
      [windA + 0.7, 0.13, 29],
      [windA - 0.85, 0.11, 17],
      [windA + 1.2, 0.08, 10],
    ];
    if (moodName === 'clearing') {
      waves[0] = [windA - 0.3, 0.2, 170]; // a long, clean swell left behind by the storm
      waves[1] = [windA, 0.14, 96];
    }
    const amp = waves.slice(0, 3).reduce((s, w) => s + (w[1] * w[2]) / (Math.PI * 2), 0);
    const ocean = createOcean(atmo, {
      deep: M.deep,
      scatter: M.scatter,
      windAngle: windA,
      waves,
      specPower: 600,
      specStrength: moodName === 'lastlight' ? 0.45 : moodName === 'clearing' ? 0.6 : 0.25,
      reflectivity: 0.75,
      facetLift: moodName === 'lastlight' ? 0.3 : 0.12,
      detail: moodName === 'clearing' ? 0.45 : 1.2,
      foam: 0.9 * M.foam,
      segments: coarse ? 260 : 320,
    });
    // Storm foam: whitecaps only near the very tops of the big crests, and long streaks of
    // spume laid down the wind between them.
    {
      const mat = ocean.mesh.material;
      mat.uniforms.uFoamRange = { value: new THREE.Vector2(amp * 0.3, amp * 0.85) };
      mat.uniforms.uStreaks = { value: M.streaks ?? M.foam };
      const before = mat.fragmentShader;
      mat.fragmentShader = mat.fragmentShader
        .replace('uniform float uCrestFoam;', 'uniform float uCrestFoam;\nuniform vec2 uFoamRange;\nuniform float uStreaks;')
        .replace('smoothstep(0.55, 1.35, vCrest + (dsNoise(fp * 0.045) - 0.5) * 1.5)', 'smoothstep(uFoamRange.x, uFoamRange.y, vCrest + (dsNoise(fp * 0.045) - 0.5) * uFoamRange.x)')
        .replace(
          'col = atmoFog(col, vViewPos);',
          `{
          // backlit green where the light shines through the tops of the swells
          col += uScatter * smoothstep(uFoamRange.x * 0.4, uFoamRange.y, vCrest) * (0.08 + 0.6 * back) * 0.3;
          vec2 wd = vec2(cos(uWindAngle), sin(uWindAngle));
          vec2 sp = vec2(dot(vWorld.xz, wd), dot(vWorld.xz, vec2(-wd.y, wd.x)));
          sp.x -= uTime * 1.2;
          float far = max(fw.x, fw.y);
          // spume: long wiggly lines of foam laid down the wind, in patches
          float n1 = dsNoise(vec2(sp.x * 0.008, sp.y * 0.11)) + 0.25 * dsNoise(vec2(sp.x * 0.03, sp.y * 0.3));
          float streak = 1.0 - smoothstep(0.0, 0.035 + far * 0.15, abs(fract(n1 * 2.0) - 0.5));
          float patchy = smoothstep(0.42, 0.72, dsNoise(vWorld.xz * 0.01 + 3.0)) * (0.5 + 0.5 * smoothstep(0.3, 0.7, dsNoise(sp * vec2(0.02, 0.1))));
          vec3 foamCol = atmoBase(vec3(0.0, 1.0, 0.0)) * 0.5 + uSunColor * 0.15;
          col = mix(col, foamCol, streak * patchy * uStreaks * 0.45 * (1.0 - smoothstep(0.4, 3.0, far)));
        }
        col = atmoFog(col, vViewPos);`,
        );
      if (mat.fragmentShader === before) console.warn('Storm Sea: ocean shader patch did not apply');
    }
    scene.add(ocean.mesh);
    const sea = makeSea(waves);
    const waveU = ocean.mesh.material.uniforms.uWaves;

    // ---- the boat
    const fwd = heading(look);
    const sideV = heading(look + 90);
    const boatDist = rng.range(66, 78);
    const boatGeo = trawler(M);
    const boatMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
    const boat = new THREE.Group();
    const hull = new THREE.Mesh(boatGeo, boatMat);
    boat.add(hull);
    const red = lin('#ff3020', 2.2);
    const green = lin('#30ff60', 2.2);
    const whiteL = lin('#fff4dc', 2.6);
    const flood = lin('#ffd08a', 2.6);
    const glows = createGlows([
      { p: [0, 11.6, 0], c: whiteL.map((x) => x * M.lights), s: 0.9 },
      { p: [0, 9.6, 0], c: lin('#ffffff', 1.6 * M.lights), s: 0.6 },
      { p: [3.2, 5.0, 1.45], c: green.map((x) => x * M.lights), s: 0.6 },
      { p: [3.2, 5.0, -1.45], c: red.map((x) => x * M.lights), s: 0.6 },
      { p: [-1.0, 5.6, 0.9], c: flood.map((x) => x * M.lights), s: 1.3 },
      { p: [-1.0, 5.6, -0.9], c: flood.map((x) => x * M.lights), s: 1.3 },
      { p: [-6.4, 6.3, 0], c: flood.map((x) => x * M.lights * 0.8), s: 1.1 },
    ]);
    boat.add(glows);
    boat.rotation.order = 'YZX';
    scene.add(boat);
    // The boat keeps its bow into the sea, drifting slowly across the view.
    const boatYaw = -(toward + Math.PI) + rng.sign() * rng.range(0.8, 1.0); // quartering into the sea, side on to us // bow (+X) towards where the waves come from
    const bState = { pitch: 0, roll: 0, y: 0, init: false };
    const boatAt = (t) => {
      const across = Math.sin(t * 0.011 + 1) * 22;
      return [fwd.x * boatDist + sideV.x * across, fwd.z * boatDist + sideV.z * across];
    };
    const bowV = new THREE.Vector3();
    const portV = new THREE.Vector3();
    addUpdater((t, cam, h) => {
      const [x, z] = boatAt(t);
      const yaw = boatYaw + 0.12 * Math.sin(t * 0.07);
      bowV.set(Math.cos(yaw), 0, -Math.sin(yaw));
      portV.set(Math.sin(yaw), 0, Math.cos(yaw));
      const hc = sea.height(x, z, t);
      const hb = sea.height(x + bowV.x * 6, z + bowV.z * 6, t);
      const hs = sea.height(x - bowV.x * 6, z - bowV.z * 6, t);
      const hp = sea.height(x + portV.x * 2.5, z + portV.z * 2.5, t);
      const hq = sea.height(x - portV.x * 2.5, z - portV.z * 2.5, t);
      const pitch = Math.atan2(hb - hs, 12) * 0.85;
      const roll = Math.atan2(hp - hq, 5) * 0.7;
      const y = (hc + hb + hs + hp + hq) / 5 - 0.4;
      if (!bState.init) Object.assign(bState, { pitch, roll, y, init: true });
      // a heavy hull lags the water a little
      bState.pitch += (pitch - bState.pitch) * 0.12;
      bState.roll += (roll - bState.roll) * 0.08;
      bState.y += (y - bState.y) * 0.25;
      boat.position.set(x, bState.y, z);
      boat.rotation.set(-bState.roll, yaw, bState.pitch);
      boat.updateMatrixWorld();
      glows.material.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360));
    });

    // ---- a lighthouse on a far, low headland, blinking through the murk
    const glowList = [];
    if (moodName !== 'clearing') {
      const az = look + rng.sign() * rng.range(22, 34);
      const dir = heading(az);
      const dist = rng.range(1600, 2100);
      const cx = dir.x * dist;
      const cz = dir.z * dist;
      const R = rng.range(260, 420);
      const ox = rng.range(0, 100);
      const land = buildTerrain({
        atmo,
        size: R * 2.6,
        segments: 60,
        center: [cx, cz],
        height: (x, z) => {
          const r = Math.hypot((x - cx) / R, (z - cz) / (R * 0.5)) + fbm2(noise, x / 150 + ox, z / 150, 3) * 0.3;
          return Math.pow(Math.max(0, 1 - r), 0.8) * 55 - 6;
        },
        albedo: () => lin('#2a2c2a'),
        sunDir,
        sun: lin(M.sun[0], M.sun[1] * 0.5),
        sky: lin(M.horizon, 0.5),
        ground: lin(M.ground, 0.3),
      });
      scene.add(land.mesh);
      const top = land.heightAt(cx, cz) + 22;
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 3.2, 22, 8), withAtmosphere(new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin('#c8c8c0', 0.35 * M.hull)) }), atmo));
      tower.position.set(cx, top - 11, cz);
      scene.add(tower);
      const lamp = createGlows([{ p: [cx, top + 1, cz], c: lin('#fff2cc', 1), s: 26 }]);
      const lu = lamp.material.uniforms;
      const beamPeriod = rng.range(9, 13);
      addUpdater((t, cam, h) => {
        lu.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360));
        // a slow sweep that flashes as the light turns towards you
        const ph = ((t / beamPeriod) % 1) * Math.PI * 2;
        lu.uGain.value = 0.08 + 3.0 * Math.pow(Math.max(0, Math.cos(ph)), 60) + 0.25 * Math.pow(Math.max(0, Math.cos(ph)), 6);
      });
      scene.add(lamp);
      glowList.push(lamp);
    }

    // ---- lightning, far off in the night storm
    let flashAt = () => 0;
    if (M.lightning) {
      const lr = makeRng(Math.floor(rng.next() * 1e6));
      const bolts = [];
      const boltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin('#dce6ff', 6)), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      for (let i = 0; i < 3; i++) {
        const b = new THREE.Mesh(boltGeometry(lr, 700), boltMat);
        b.visible = false;
        b.frustumCulled = false;
        scene.add(b);
        bolts.push(b);
      }
      // a strike every 6-12 s: a few flickers in quick succession
      const events = [];
      let tt = lr.range(2, 5);
      for (let i = 0; i < 300; i++) {
        events.push({ t: tt, bolt: i % 3, az: look + lr.range(-45, 45), dist: lr.range(1800, 3200), k: lr.range(0.5, 1), fork: lr.next() < 0.6 });
        tt += lr.range(6, 12);
      }
      const base = {
        z: atmo.uniforms.uZenith.value.clone(),
        h: atmo.uniforms.uHorizon.value.clone(),
        l: atmo.uniforms.uCloudLit.value.clone(),
        s: atmo.uniforms.uCloudShade.value.clone(),
      };
      scene.userData.strikes = events.slice(0, 12).map((e) => +e.t.toFixed(2)); // handy when looking for one
      flashAt = (t) => {
        const total = events[events.length - 1].t;
        const tm = t % total;
        let best = null;
        for (const e of events) if (e.t <= tm && tm - e.t < 1.2) best = e;
        if (!best) return [0, null];
        const d = tm - best.t;
        const f = Math.exp(-d * 9) + 0.7 * Math.exp(-Math.abs(d - 0.18) * 30) + 0.5 * Math.exp(-Math.abs(d - 0.42) * 25);
        return [Math.min(1.5, f * best.k), best];
      };
      addUpdater((t, cam) => {
        const [f, e] = flashAt(t);
        const u = atmo.uniforms;
        u.uZenith.value.copy(base.z).multiplyScalar(1 + f * 5);
        u.uHorizon.value.copy(base.h).multiplyScalar(1 + f * 4);
        u.uCloudLit.value.copy(base.l).multiplyScalar(1 + f * 9);
        u.uCloudShade.value.copy(base.s).multiplyScalar(1 + f * 6);
        bolts.forEach((b) => (b.visible = false));
        if (e && e.fork && f > 0.05) {
          const b = bolts[e.bolt];
          const dir = heading(e.az);
          b.position.set(cam.position.x + dir.x * e.dist, 0, cam.position.z + dir.z * e.dist);
          b.lookAt(cam.position.x, 0, cam.position.z);
          b.visible = true;
          boltMat.opacity = Math.min(1, f);
        }
      });
    }

    // ---- ragged low cloud racing down the wind under the deck
    if (M.scud) {
      const windDown = windA; // the swells run with the wind, and so does the cloud
      M.scud.forEach(([height, speed, cover, opacity, tone], i) =>
        scene.add(createScud(atmo, { height, windAngle: windDown + 0.15 * i, speed, cover, opacity, tone, seed: rng.range(0, 50) })),
      );
    }

    // ---- the rainbow, after the storm
    if (M.rainbow) {
      const anti = sunDir.clone().negate();
      scene.add(createRainbow(atmo, anti, 0.22));
    }

    // ---- spray, spindrift and rain
    const sprayCentre = new THREE.Vector3();
    const wind2 = new THREE.Vector2(Math.cos(windA), Math.sin(windA));
    if (M.spray > 0) {
      const tone = atmo.uniforms.uHorizon.value;
      const sprayCol = [0.55 + tone.r * 0.4, 0.6 + tone.g * 0.4, 0.6 + tone.b * 0.4].map((v) => v * (moodName === 'night' ? 0.25 : 0.8));
      const parts = [
        createSpray(atmo, { rng, count: Math.round((coarse ? 2500 : 4000) * M.spray), box: 160, centre: sprayCentre, waves: waveU, amp, wind: wind2, size: 0.7, color: sprayCol, alpha: 0.7, lift: 2.5, speed: 6, crest: 0.7, near: 8, thin: 6, key: 'fine' }),
        createSpray(atmo, { rng, count: Math.round((coarse ? 500 : 800) * M.spray), box: 160, centre: sprayCentre, waves: waveU, amp, wind: wind2, size: 8, color: sprayCol, alpha: 0.07, lift: 4, speed: 7, crest: 0.66, near: 30, thin: 2.2, key: 'mist' }),
      ];
      for (const p of parts) {
        scene.add(p.object);
        addUpdater(p.update);
      }
    }
    if (M.rain > 0) {
      const rain = createRain(atmo, { rng, count: Math.round((coarse ? 1500 : 2600) * M.rain), color: moodName === 'night' ? [0.25, 0.3, 0.35] : [0.75, 0.8, 0.82], wind: wind2 });
      scene.add(rain.object);
      addUpdater(rain.update);
    }
    const drops = createParticles({ rng, count: 300, box: [40, 16, 40], color: ['#e8f0f0', moodName === 'night' ? 0.15 : 0.5], size: 0.06, velocity: [wind2.x * 6, -1, wind2.y * 6], sway: 0.4, opacity: 0.6 });
    scene.add(drops.object);
    addUpdater(drops.update);

    // ---- the camera, riding the swell low down and looking out at the boat
    const cam = { y: 0, init: false, aimY: 0 };
    scene.userData.seaHeight = sea.height; // handy for checking that the boat stays in sight
    scene.userData.boatAt = boatAt;
    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.godRays ?? null, vignette: 0.55, grade: M.grade },
      cameraAt(t, pos, target) {
        const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
        const back = narrow * 25;
        const x = sideV.x * Math.sin(t * 0.017) * 6 - fwd.x * back;
        const z = sideV.z * Math.sin(t * 0.017) * 6 - fwd.z * back;
        // the height of the water under and just round the camera, so it rides the swell
        let h = sea.height(x, z, t) * 0.5;
        h += (sea.height(x + 3, z, t) + sea.height(x - 3, z, t) + sea.height(x, z + 3, t) + sea.height(x, z - 3, t)) * 0.125;
        let y = h + 4.6 + narrow * 1.5;
        // rise a little higher when a swell stands between us and the boat
        {
          // look a moment ahead too, so the camera is already rising when the crest arrives
          let need = 0;
          for (const dt of [0, 0.8]) {
            const tt = t + dt;
            const [bx0, bz0] = boatAt(tt);
            const by = sea.height(bx0, bz0, tt) + 2.5;
            for (let i = 1; i <= 14; i++) {
              const f = i / 15.5;
              const sx = x + (bx0 - x) * f;
              const sz = z + (bz0 - z) * f;
              const top = sea.height(sx, sz, tt) + 0.6;
              // the camera height that puts the line to the boat just over this crest
              need = Math.max(need, (top - by * f) / (1 - f));
            }
          }
          y = Math.max(y, Math.min(need, h + 18));
        }
        if (!cam.init || Math.abs(y - cam.y) > 30) {
          cam.y = y;
          cam.init = true;
        }
        cam.y += (y - cam.y) * 0.3;
        cam.y = Math.max(cam.y, sea.height(x, z, t) + 1.6);
        pos.set(x, cam.y, z);
        const [bx, bz] = boatAt(t);
        // aim between the boat and the horizon, so the frame stays steady-ish while the sea heaves
        const aimY = cam.y * 0.55 + 2.5 + Math.sin(t * 0.23) * 0.6;
        target.set(bx * 0.85 + (pos.x + fwd.x * boatDist) * 0.15, aimY, bz * 0.85 + (pos.z + fwd.z * boatDist) * 0.15);
        sprayCentre.set(x + fwd.x * 55, 0, z + fwd.z * 55);
      },
    };
  },
};
