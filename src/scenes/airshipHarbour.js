import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { clamp, fbm2, lerp, lin, ridged2, smoothstep } from '../util.js';
import { LITE, LIT_GLSL, bakeSunMap, cumulusRing, leafClumps, litSolid, litUniforms } from './turtleIsle.js';

// A harbour for airships on a mountain top above the clouds: a stone pier on tall arches, an iron
// mooring tower, a small town on terraces, and ships of ribbed silk coming and going.

const MOODS = {
  // the sun almost down, gold on the silk and violet in the hollows of the clouds
  sunset: {
    L: [0.84, 0.23, 0.16], zenith: '#2c5098', horizon: '#ffbe90', ground: '#5c4c80', skyCurve: 0.46, sun: '#ffa45c', sunK: 3.9, sky: '#8ca4e4', skyK: 0.66, bounce: '#f0a898', bounceK: 0.3,
    glow: [0.8, 7, 30, 1.1], horizonGlow: 0.6, fog: [0.00042, 0.006, '#e8a8a4', 0.4], ring: { lit: ['#ffa070', 1.25], shade: ['#7468b0', 0.75], cover: 0.8, haze: 0.5 },
    cloud: { lit: ['#ffb488', 1.75], shade: ['#7c7cc4', 0.7] }, lamps: 0.9, exposure: 0.88, bloom: [0.4, 0.6, 1.15], god: 0.3, grade: { contrast: 1.14, saturation: 1.12, lift: '#0a0820', gain: '#fff8ee' },
  },
  // a bright morning, white clouds, colours at their clearest
  morning: {
    L: [0.62, 0.5, 0.42], zenith: '#1e5cb8', horizon: '#cce4f4', ground: '#8cacd0', skyCurve: 0.6, sun: '#fff0d4', sunK: 3.0, sky: '#8cbcf4', skyK: 0.55, bounce: '#d8e8f8', bounceK: 0.32,
    glow: [0.12, 9, 0, 1], horizonGlow: 0.05, fog: [0.00034, 0.006, '#c4dcf0', 0.5], ring: { lit: ['#fff6e8', 1.1], shade: ['#88a8d8', 0.75], cover: 0.75, haze: 0.5 },
    cloud: { lit: ['#fff6ea', 1.75], shade: ['#7ca0dc', 0.72] }, lamps: 0, exposure: 0.72, bloom: [0.16, 0.5, 1.9], god: 0, grade: { contrast: 1.16, saturation: 1.12, lift: '#040a18', gain: '#fffdf6' },
  },
  // moonlight on the cloud sea, every window and lamp lit
  night: {
    L: [-0.62, 0.44, 0.3], zenith: '#081430', horizon: '#345484', ground: '#142440', skyCurve: 0.6, sun: '#bcd2ff', sunK: 1.5, sky: '#4c70b0', skyK: 0.5, bounce: '#3c5c98', bounceK: 0.34,
    glow: [0.14, 9, 0, 1], horizonGlow: 0.12, fog: [0.0004, 0.006, '#38588c', 0.5], ring: { lit: ['#8ca8dc', 0.55], shade: ['#1c3060', 0.8], cover: 0.6, haze: 0.5 },
    cloud: { lit: ['#a8c4f8', 0.85], shade: ['#2c4884', 0.5] }, lamps: 1, stars: 1, moon: 1, exposure: 1.22, bloom: [0.55, 0.6, 0.85], god: 0, grade: { contrast: 1.12, saturation: 1.12, lift: '#040a1c' },
  },
  // before anyone is up: rose and pale green
  dawn: {
    L: [-0.8, 0.25, 0.26], zenith: '#4c84b8', horizon: '#ffccbc', ground: '#8c84ac', skyCurve: 0.5, sun: '#ffb494', sunK: 4.0, sky: '#9cb8e8', skyK: 0.66, bounce: '#f4c0c8', bounceK: 0.36,
    glow: [0.6, 7, 26, 1.1], horizonGlow: 0.5, fog: [0.00046, 0.006, '#f0c4cc', 0.45], ring: { lit: ['#ffc0a8', 1.15], shade: ['#9c94cc', 0.8], cover: 0.6, haze: 0.6 },
    cloud: { lit: ['#ffccb4', 1.75], shade: ['#9490cc', 0.66] }, lamps: 0.5, exposure: 0.8, bloom: [0.3, 0.6, 1.35], god: 0.25, grade: { contrast: 1.14, saturation: 1.14, lift: '#0a0a1c', gain: '#fffaf4' },
  },
};

const SEA = -92; // the level of the clouds
const HILL = [-84, -78]; // the middle of the mountain top
const DECK = 4; // the top of the pier

// The cloud sea as a height above SEA. Used by the mesh and by everything that stands in it.
const CLOUD_GLSL = /* glsl */ `
  uniform vec3 uCloudLit; uniform vec3 uCloudShade;
  float billow(vec2 p) { float n = dsNoise(p); return min(abs(n * 2.0 - 1.0) * 1.5, 1.0); }
  float seaH(vec2 p) {
    vec2 d = vec2(uTime * 1.3, uTime * 0.35);
    vec2 q = (p + d) * 0.0042;
    q += 0.35 * vec2(dsNoise(q * 1.7), dsNoise(q * 1.7 + 19.0));
    float h = dsNoise(q) * 0.58 + billow(q * 2.1 + 4.0) * 0.42;
    return h * h * 74.0;
  }
  // round heads of cloud packed side by side: xy the slope, z the height
  vec3 puffs(vec2 p) {
    vec2 i = floor(p);
    vec4 sum = vec4(0.0);
    for (int k = 0; k < 9; k++) {
      vec2 c = i + vec2(float(k % 3) - 1.0, float(k / 3) - 1.0);
      vec3 r = dsHash33(vec3(c, 3.0));
      vec2 d = p - c - 0.5 - (r.xy - 0.5) * 0.95;
      float h = 0.75 * r.z - dot(d, d) * 1.15;
      float w = exp(h * 6.5); // blending keeps the creases soft
      sum += vec4(-2.3 * d, h, 1.0) * w;
    }
    return sum.xyz / max(sum.w, 1e-4);
  }
  vec3 cloudCol(vec3 n, float up, float sun) {
    float d = clamp(dot(n, uSunDir) * 0.75 + 0.25, 0.0, 1.0);
    return uCloudShade * (0.42 + 0.85 * up) * (0.75 + 0.25 * n.y) + uCloudLit * d * d * (0.25 + 0.75 * up) * sun;
  }
  // rock and stone fade into the cloud they stand in
  vec3 intoCloud(vec3 col, vec3 w) {
    float top = ${SEA.toFixed(1)} + seaH(w.xz) + 8.0 * dsNoise(w.xz * 0.05 + uTime * 0.05) + 6.0;
    float k = smoothstep(top - 4.0, top + 17.0, w.y);
    return mix(cloudCol(vec3(0.0, 1.0, 0.0), 0.62, 0.8), col, k);
  }
`;

export default {
  id: 'airship-harbour',
  title: 'Airship Harbour',
  subtitle: 'Ships of ribbed silk come in to moor at a mountain town above the clouds',
  swatch: ['#ffb070', '#6c64b4'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['sunset', 'morning', 'night', 'dawn'])];
    const L = new THREE.Vector3(...M.L).normalize();
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir: L, sunColor: [M.sun, M.moon ? 0.45 : 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: SEA, tint: [M.fog[2], M.fog[3]] }, stars: M.stars ?? 0, milkyWay: M.moon ? 0.9 : 0,
      clouds: { cover: 0.42, scale: 1.7, lit: [M.ring.lit[0], M.ring.lit[1] * 0.9], shade: M.ring.shade, opacity: 0.6, height: 0.16, wind: [0.002, 0.001] },
      ...(M.moon ? { moon: { dir: L, color: ['#f4f2e6', 1.6], sizeDeg: 1.8 } } : {}),
    });
    const ox = rng.range(0, 40);

    // -------------------------------------------------------------------------------- the mountain
    const smooth = (x, z) => {
      const dx = (x - HILL[0]) / 1.12, dz = z - HILL[1], r = Math.hypot(dx, dz) + 7 * noise.noise(x / 34 + ox, z / 34);
      let h = 9 - 0.98 * Math.max(0, r - 40) - 0.0016 * Math.max(0, r - 40) ** 2;
      const c = Math.hypot(x + 128, (z + 128) / 1.1);
      h = Math.max(h, 66 * Math.exp(-((c / 40) ** 2)) + 4 - 0.4 * c) ;
      return h;
    };
    const terr = (x, z) => {
      const h = smooth(x, z);
      const front = smoothstep(-108, -70, z) * smoothstep(-64, -50, h) * smoothstep(30, 14, h);
      const step = 8.5, q = h / step, f = q - Math.floor(q), t = (Math.floor(q) + smoothstep(0.62, 0.95, f)) * step;
      const rough = (ridged2(noise, x / 40 + ox, z / 40, 5) - 0.45) * 26 * smoothstep(8, -30, h) + (ridged2(noise, x / 26, z / 26 + ox, 5) - 0.3) * 26 * smoothstep(16, 40, h);
      return [lerp(h + rough, t + 0.6 * noise.noise(x / 6, z / 6), front), front];
    };
    const topAt = (x, z) => terr(x, z)[0];
    const landG = (() => {
      const S = LITE ? 180 : 230, R = LITE ? 100 : 130, pos = [], info = [], idx = [];
      for (let j = 0; j <= R; j++) for (let i = 0; i <= S; i++) {
        const a = (i / S) * 6.28318, r = 0.5 + 175 * Math.pow(j / R, 1.1), x = HILL[0] + Math.cos(a) * r * 1.15, z = HILL[1] + Math.sin(a) * r;
        const [y, f] = terr(x, z);
        pos.push(x, y, z); info.push(f);
        if (j < R && i < S) { const k = j * (S + 1) + i; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aTerrace', new THREE.Float32BufferAttribute(info, 1));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    })();

    // ------------------------------------------------------------- town, pier, mooring tower, cranes
    const b = builder();
    const C = {
      stone: lin('#c4ac94'), pale: lin('#dccab0'), dark: lin('#8c7868'), iron: lin('#3c5450'), rust: lin('#8c5438'), brass: [0.9, 0.52, 0.17], wood: lin('#7c5638'), plaster: ['#f0dcc0', '#e8c8a8', '#f4e8d4', '#dcb8a0', '#e4d0c8'].map((c) => lin(c)),
      roof: ['#3c6c74', '#4c5c80', '#5c8478', '#7c4c44', '#445468'].map((c) => lin(c)), pane: lin('#1c2c40'), lamp: lin('#ffd890'),
    };
    const lit = () => (rng.next() < 0.75 ? M.lamps : 0);
    const win = (u, y, z, w, h, e = lit()) => { b.box(u, y + h / 2, z, w * 1.4, h * 1.18, 0.12, C.pale, 4); b.quad([u - w / 2, y, z + 0.1], [u + w / 2, y, z + 0.1], [u + w / 2, y + h, z + 0.1], [u - w / 2, y + h, z + 0.1], C.pane, 3, e); };
    const lampPost = (x, y, z, h = 4.4) => { b.home().rod([[x, y, z], [x, y + h, z]], 0.13, C.iron, 4, 0, 5); b.lathe(x, y + h, z, [[0.1, 0], [0.42, 0.25], [0.46, 0.95], [0.1, 1.3]], 7, C.lamp, 3, 1.5 * M.lamps); };
    const sites = [];
    const free = (x, z, r) => sites.every((s) => Math.hypot(s[0] - x, s[1] - z) > s[2] + r);
    const house = (x, z, yaw, w, d, h, roof = rng.pick(C.roof)) => {
      const y = topAt(x, z) - 0.3, c = rng.pick(C.plaster), rise = d * 0.72, X = w / 2 + 0.5, Z = d / 2 + 0.6;
      b.at(x, y, z, yaw).box(0, h / 2, 0, w, h, d, c, 1); b.box(0, -3, 0, w + 0.5, 8.4, d + 0.5, C.stone, 5);
      b.quad([-X, h - 0.3, Z], [X, h - 0.3, Z], [X * 0.86, h + rise, 0], [-X * 0.86, h + rise, 0], roof, 2);
      b.quad([X, h - 0.3, -Z], [-X, h - 0.3, -Z], [-X * 0.86, h + rise, 0], [X * 0.86, h + rise, 0], roof, 2);
      for (const s of [-1, 1]) b.quad([s * X, h - 0.3, s * Z], [s * X, h - 0.3, -s * Z], [s * X * 0.86, h + rise, 0], [s * X * 0.86, h + rise, 0], roof, 2);
      b.box(w * 0.26, h + rise * 0.75, -d * 0.12, 1, rise * 1.1, 1, C.dark, 5);
      const fl = Math.max(1, Math.floor(h / 3)), n = Math.max(2, Math.round(w / 2.5));
      for (let f = 0; f < fl; f++) for (let i = 0; i < n; i++) win(-w / 2 + ((i + 0.5) * w) / n, 1.5 + f * 3, d / 2 + 0.02, 0.95, 1.5);
      b.box(-w * 0.2, h + rise * 0.34, Z * 0.72, 1.5, 1.7, 1.4, c, 1); win(-w * 0.2, h + rise * 0.34 - 0.55, Z * 0.72 + 0.72, 0.8, 1.1);
      const [c0, s0] = [Math.cos(yaw), Math.sin(yaw)];
      for (const s of [-1, 1]) { b.at(x + (s * c0 * w) / 2, y, z - (s * s0 * w) / 2, yaw + (s * Math.PI) / 2); for (let f = 0; f < fl; f++) win(0, 1.5 + f * 3, 0.02, 0.95, 1.5); }
      b.home();
      sites.push([x, z, Math.max(w, d) * 0.6]);
    };
    // the hall with its clock, then houses wherever there is a terrace to stand on
    {
      const x = -66, z = -62, y = topAt(x, z) - 0.5;
      house(-54, -63, 0.05, 15, 9, 9.4, C.roof[0]);
      b.at(x, y, z).box(0, 14, 0, 6.6, 32, 6.6, C.pale, 5);
      for (const q of [9, 18, 29.4]) b.box(0, q, 0, 7.3, 0.6, 7.3, C.pale, 4);
      for (let k = 0; k < 4; k++) { b.at(x, y, z, (k * Math.PI) / 2); b.lathe(0, 0, 0, [[0.01, 0], [0.01, 0.01]], 3, C.pale, 4); win(-1.5, 11.5, 3.32, 1.1, 3.6); win(1.5, 11.5, 3.32, 1.1, 3.6); win(-1.4, 20, 3.32, 1.0, 2.2); win(1.4, 20, 3.32, 1.0, 2.2);
        const R = 2.1; for (let i = 0; i < 16; i++) { const a = (i / 16) * 6.283, a1 = ((i + 1) / 16) * 6.283; b.quad([0, 26, 3.42], [Math.cos(a) * R, 26 + Math.sin(a) * R, 3.42], [Math.cos(a1) * R, 26 + Math.sin(a1) * R, 3.42], [0, 26, 3.42], lin('#fff0d0'), 3, 0.18 + 0.7 * M.lamps); }
        b.rod([[0, 26, 3.5], [0.9, 26.9, 3.5]], 0.1, C.iron, 4, 0, 4); b.rod([[0, 26, 3.5], [-0.3, 27.6, 3.5]], 0.08, C.iron, 4, 0, 4); }
      b.at(x, y, z).lathe(0, 30, 0, [[5.2, 0], [5.0, 0.4], [3.2, 4.4], [2.0, 9], [0.5, 15], [0.12, 16], [0.08, 20]], 4, C.roof[2], 2, 0, 6.28318, 0.7854);
      b.home(); sites.push([x, z, 6]);
    }
    for (let i = 0; i < 1500 && sites.length < 64; i++) {
      const x = rng.range(-150, -22), z = rng.range(-92, -4), w = rng.range(6, 10), d = rng.range(5.4, 7.2), h = topAt(x, z);
      if (h < -44 || h > 14 || Math.hypot(x + 24, z + 46) < 15) continue;
      const steep = Math.max(Math.abs(topAt(x + 2.6, z) - h), Math.abs(topAt(x, z + 2.4) - h), Math.abs(topAt(x, z - 2.4) - h), Math.abs(topAt(x - 2.6, z) - h));
      if (steep > 2.6 || !free(x, z, Math.max(w, d) * 0.48)) continue;
      house(x, z, clamp(Math.atan2(x - HILL[0], z - HILL[1]), -0.9, 0.9) * 0.8 + rng.range(-0.1, 0.1), w, d, rng.next() < 0.45 ? 6.6 : 4);
    }
    // the pier: arches on tall stone legs that go down into the cloud
    const X0 = -34, X1 = 122, PZ = -46, W = 14, spans = 6, len = (X1 - X0) / spans;
    for (let k = 0; k < spans; k++) {
      const u0 = X0 + k * len, mid = u0 + len / 2, half = len / 2 - 2.6, N = 14, spring = -17, rise = 15;
      const arch = (u) => spring + rise * Math.sqrt(Math.max(1 - (u / half) ** 2, 0));
      for (let i = 0; i < N; i++) {
        const a = -half * Math.cos((i / N) * Math.PI), c = -half * Math.cos(((i + 1) / N) * Math.PI), ya = arch(a), yc = arch(c);
        for (const s of [1, -1]) {
          const z = PZ + (s * W) / 2, q = [[mid + a, ya, z], [mid + c, yc, z], [mid + c, DECK - 1, z], [mid + a, DECK - 1, z]], o = z + s * 0.2;
          b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), C.stone, 5);
          const g = 1.1, r0 = 1 + g / half, v = [[mid + a, ya, o], [mid + c, yc, o], [mid + c * r0, spring + (yc - spring) * (1 + g / rise), o], [mid + a * r0, spring + (ya - spring) * (1 + g / rise), o]];
          b.quad(...(s > 0 ? v : [v[1], v[0], v[3], v[2]]), C.pale, 4);
        }
        b.quad([mid + a, ya, PZ - W / 2], [mid + c, yc, PZ - W / 2], [mid + c, yc, PZ + W / 2], [mid + a, ya, PZ + W / 2], C.dark, 5);
      }
      b.box(u0 + len, (spring + DECK - 1) / 2, PZ, 5.2, DECK - 1 - spring, W, C.stone, 5);
      for (const [y0, y1, w] of [[-120, -58, 8.4], [-58, spring, 6.6]]) { b.box(u0 + len, (y0 + y1) / 2, PZ, w, y1 - y0, W + (w - 5.2) * 1.2, C.stone, 5); b.box(u0 + len, y1, PZ, w + 1, 0.9, W + (w - 5.2) * 1.2 + 1, C.pale, 4); }
    }
    b.box((X0 + X1) / 2 + 3, DECK - 0.5, PZ, X1 - X0 + 8, 1, W + 2, C.pale, 6);
    for (const s of [-1, 1]) { const z = PZ + s * (W / 2 + 0.7); b.box((X0 + X1) / 2 + 3, DECK + 0.55, z, X1 - X0 + 8, 1.1, 0.5, C.stone, 5); for (let x = X0 + 6; x < X1 + 6; x += len / 2) { b.box(x, DECK + 0.9, z, 1.1, 1.8, 1.1, C.pale, 5); lampPost(x, DECK + 1.8, z, 3); } }
    // the round pier head with a little beacon of its own
    b.home().lathe(X1 + 7, 0, PZ, [[11, -120], [10, -22], [13, -6], [13, DECK], [0.1, DECK + 0.02]], 26, C.stone, 5);
    b.lathe(X1 + 7, DECK, PZ, [[13.3, -1], [13.3, 0.9], [12.6, 0.9], [12.6, 0]], 26, C.pale, 5);
    b.lathe(X1 + 9, DECK, PZ, [[3.4, 0], [2.6, 1.4], [1.9, 13], [2.8, 14], [2.8, 14.6], [0.1, 14.62]], 16, C.plaster[2], 5);
    b.lathe(X1 + 9, DECK + 14.6, PZ, [[1.5, 0], [1.5, 2.6]], 10, C.lamp, 3, Math.max(0.15, 1.8 * M.lamps)); b.lathe(X1 + 9, DECK + 17.2, PZ, [[2.3, 0], [1.4, 1.4], [0.1, 2.4], [0.06, 4.6]], 14, C.roof[2], 2);
    // cranes, crates and barrels
    const crane = (x, z, yaw, lift) => {
      const c = Math.cos(yaw), s = -Math.sin(yaw), P = (u, y) => [x + c * u, DECK + y, z + s * u];
      b.home().lathe(x, DECK, z, [[2, 0], [1.6, 1.2], [1.2, 1.4]], 10, C.iron, 4);
      for (const k of [-0.6, 0.6]) { b.rod([[x + s * k, DECK, z - c * k], [x + s * k, DECK + 15, z - c * k]], 0.18, C.rust, 4, 0, 4); b.rod([[x + s * k, DECK + 7, z - c * k], [P(16, 19)[0] + s * k * 0.3, DECK + 19, P(16, 19)[2] - c * k * 0.3]], 0.16, C.rust, 4, 0, 4); b.rod([[x + s * k, DECK + 15, z - c * k], [P(16, 19)[0] + s * k * 0.3, DECK + 19.2, P(16, 19)[2] - c * k * 0.3]], 0.12, C.rust, 4, 0, 4); }
      for (let i = 0; i < 7; i++) { const t = i / 7, t1 = (i + 0.5) / 7; b.rod([P(16 * t, 7 + 12 * t), P(16 * t1, 15 + 4.2 * t1), P(16 * (t + 1 / 7), 7 + (12 * (i + 1)) / 7)], 0.08, C.rust, 4, 0, 3); }
      b.rod([P(15.6, 19), P(15.6, lift + 3)], 0.05, C.iron, 4, 0, 3); const p = P(15.6, lift + 1.3); b.at(p[0], p[1], p[2], yaw + 0.3).box(0, 0, 0, 2.6, 2.2, 2.2, C.wood, 6); b.home();
      b.at(...P(-2.4, 2.4), yaw).box(0, 0, 0, 3, 2.6, 2.4, C.roof[3], 4); b.home();
    };
    crane(24, PZ + 3.6, -0.7, 5); crane(96, PZ + 3, -2.5, 9);
    for (let i = 0; i < 60; i++) { const x = rng.pick([14, 38, 62, 104]) + rng.range(-4, 4), z = PZ - rng.range(-5, 5.6), k = rng.range(0.9, 1.7), lvl = rng.next() < 0.3 ? k : 0; b.at(x, DECK + k / 2 + lvl, z, rng.range(-0.4, 0.4)); if (rng.next() < 0.7) b.box(0, 0, 0, k * 1.2, k, k, rng.next() < 0.7 ? C.wood : C.roof[Math.floor(rng.next() * 4)], 6); else b.lathe(0, -k / 2, 0, [[0.5, 0], [0.66, 0.6], [0.5, 1.3], [0.02, 1.31]], 9, C.wood, 6); }
    b.home();
    for (let i = 0; i < 46; i++) { const x = rng.range(-20, 126), z = PZ + rng.range(-5.6, 5.8), c = lin(rng.pick(['#7c3c44', '#34507c', '#c8904c', '#3c6c5c', '#e0d0b8', '#54406c'])); b.lathe(x, DECK, z, [[0.34, 0], [0.42, 0.5], [0.3, 1.25], [0.12, 1.4]], 6, c, 4); b.lathe(x, DECK + 1.36, z, [[0.02, 0], [0.19, 0.18], [0.02, 0.4]], 6, lin('#c89878'), 4); }

    // the mooring tower: a stone foot, four iron legs, galleries, and arms the ships tie up to
    const TX = -20, TZ = -46, flags = [];
    {
      const base = topAt(TX, TZ) - 3;
      b.at(TX, base, TZ).lathe(0, 0, 0, [[13, -14], [12, 0], [10.6, 6], [10, 20], [11.4, 21.4], [11.4, 23]], 8, C.stone, 5, 0, 6.28318, 0.3927);
      b.lathe(0, 23, 0, [[11.6, 0], [11.6, 0.5], [0.1, 0.52]], 8, C.pale, 6, 0, 6.28318, 0.3927);
      for (let k = 0; k < 8; k++) { const a = (k / 8) * 6.283; b.at(TX + Math.cos(a) * 9.75, base, TZ - Math.sin(a) * 9.75, a + Math.PI / 2); for (const [y, h] of [[4, 4.4], [12, 3.6]]) { win(-1.6, y, 0.2, 1.1, h); win(1.6, y, 0.2, 1.1, h); } }
      b.home();
      const y0 = base + 23.4, H = 62, half = (y) => lerp(7.4, 2.5, Math.pow(y / H, 0.72)), tiers = 9;
      const at = (i, q) => { const y = (i / tiers) * H, r = half(y); return [TX + (q === 0 || q === 3 ? -r : r), y0 + y, TZ + (q < 2 ? -r : r)]; };
      for (let i = 0; i < tiers; i++) for (let q = 0; q < 4; q++) {
        const n = (q + 1) % 4;
        b.rod([at(i, q), at(i + 1, q)], 0.42 - 0.02 * i, C.iron, 7, 0, 5); b.rod([at(i + 1, q), at(i + 1, n)], 0.2, C.iron, 7, 0, 4);
        b.rod([at(i, q), at(i + 1, n)], 0.15, C.iron, 7, 0, 4); b.rod([at(i, n), at(i + 1, q)], 0.15, C.iron, 7, 0, 4);
      }
      // the lift running up the middle
      b.box(TX, y0 + H / 2, TZ, 1.8, H, 1.8, C.rust, 7);
      const gallery = (y, r) => { b.lathe(TX, y0 + y, TZ, [[r * 0.3, -0.5], [r, -0.5], [r + 0.2, 0], [r * 0.3, 0.02]], 20, C.brass, 7); for (let i = 0; i < 20; i++) { const a = (i / 20) * 6.283, a1 = ((i + 1) / 20) * 6.283, p = [TX + Math.cos(a) * r, TZ + Math.sin(a) * r], q = [TX + Math.cos(a1) * r, TZ + Math.sin(a1) * r]; b.rod([[p[0], y0 + y, p[1]], [p[0], y0 + y + 1.3, p[1]], [q[0], y0 + y + 1.3, q[1]]], 0.07, C.brass, 4, 0, 3); } for (let i = 0; i < 5; i++) { const a = (i / 5) * 6.283 + 0.3; b.lathe(TX + Math.cos(a) * r, y0 + y + 1.4, TZ + Math.sin(a) * r, [[0.1, 0], [0.36, 0.3], [0.1, 0.9]], 6, C.lamp, 3, 1.6 * M.lamps); } };
      gallery(26, 9); gallery(46, 7.2); gallery(H, 5.4);
      b.lathe(TX, y0 + H, TZ, [[3, 0], [3, 0.8], [2.7, 0.8], [2.7, 4.6]], 12, C.lamp, 3, Math.max(0.12, 1.25 * M.lamps)); b.lathe(TX, y0 + H + 4.6, TZ, [[4, 0], [3.4, 0.7], [1.9, 2.6], [0.5, 4.6], [0.16, 5.4], [0.1, 13]], 14, C.roof[2], 2);
      for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; b.rod([[TX + Math.cos(a) * 2.8, y0 + H, TZ + Math.sin(a) * 2.8], [TX + Math.cos(a) * 2.8, y0 + H + 4.6, TZ + Math.sin(a) * 2.8]], 0.13, C.brass, 4, 0, 4); }
      flags.push([TX, y0 + H + 17.4, TZ, 7.5, 0]);
      const arm = (y, yaw, len2) => {
        const c = Math.cos(yaw), s = -Math.sin(yaw), P = (u, v, w) => [TX + c * u + s * w, y0 + y + v, TZ + s * u - c * w], n = Math.round(len2 / 3.4);
        for (const w of [-1.2, 1.2]) { b.rod([P(3, 0, w), P(len2, 0, w * 0.4)], 0.2, C.iron, 7, 0, 4); b.rod([P(3, 3.6, w * 0.7), P(len2, 0.5, w * 0.3)], 0.16, C.iron, 7, 0, 4); }
        for (let i = 0; i < n; i++) { const t = i / n, t1 = (i + 1) / n; for (const w of [-1.2, 1.2]) b.rod([P(3 + (len2 - 3) * t, 0, w), P(3 + (len2 - 3) * (t + t1) / 2, lerp(3.6, 0.5, (t + t1) / 2), w * 0.7), P(3 + (len2 - 3) * t1, 0, w)], 0.09, C.iron, 7, 0, 3); }
        b.rod([P(1, 11, 0), P(len2 * 0.8, 1.2, 0)], 0.08, C.iron, 4, 0, 3);
        const e = P(len2, 0.2, 0); b.lathe(e[0], e[1] - 1, e[2], [[0.2, 0], [1.1, 0.5], [1.3, 1.6], [0.5, 2.6], [0.1, 2.8]], 10, C.brass, 7);
        b.lathe(e[0], e[1] + 1.9, e[2], [[0.1, 0], [0.5, 0.4], [0.1, 1.2]], 7, C.lamp, 3, 2 * Math.max(M.lamps, 0.1));
        return e;
      };
      var armA = arm(26, -0.28, 27), armB = arm(46, 2.5, 24), armC = arm(46, 0.75, 22);
    }
    flags.push([-66, topAt(-66, -62) + 50, -62, 5, 1], [X1 + 9, DECK + 22.5, PZ, 4, 2], [X0 + 60, DECK + 14, PZ - 7.5, 4.5, 1], [X0 + 100, DECK + 14, PZ - 7.5, 4.5, 0]);
    for (const x of [X0 + 60, X0 + 100]) b.home().rod([[x, DECK, PZ - 7.5], [x, DECK + 14.4, PZ - 7.5]], 0.16, C.wood, 4, 0, 5);
    // the gangway up to the ship at the pier
    for (let i = 0; i < 16; i++) { const t = i / 15; b.box(lerp(38, 44, t), lerp(DECK + 0.4, DECK + 12.4, t), PZ + 6.4 + t * 3, 0.7, 0.2, 2, C.wood, 6); }
    for (const w of [-1, 1]) b.rod([[38, DECK + 1.5, PZ + 6.4 + w], [44, DECK + 13.4, PZ + 9.4 + w]], 0.08, C.brass, 4, 0, 4);
    b.rod([[41, DECK, PZ + 7], [41, DECK + 6, PZ + 8]], 0.2, C.iron, 4, 0, 4);

    // -------------------------------------------------------------------------------- pines and hedges
    const leaves = [], pines = ['#2c5444', '#38644c', '#4c7450'].map((c) => lin(c));
    for (let tries = 0, n = 0; tries < 9000 && n < (LITE ? 260 : 420); tries++) {
      const a = rng.range(0, 6.283), r = 150 * Math.sqrt(rng.next()), x = HILL[0] + Math.cos(a) * r * 1.1, z = HILL[1] + Math.sin(a) * r, y = topAt(x, z);
      if (y < -76 || y > 46 || !free(x, z, 1.6) || Math.hypot(x - TX, z - TZ) < 14 || (x > -36 && Math.abs(z - PZ) < 10)) continue;
      if (Math.hypot(topAt(x + 1.5, z) - y, topAt(x, z + 1.5) - y) > 2.6) continue;
      const h = rng.range(6, 13), c = rng.pick(pines), k = 6;
      for (let i = 0; i < k; i++) { const t = i / (k - 1), an = i * 2.4 + x; leaves.push({ p: [x + Math.cos(an) * 0.35 * (1 - t), y + h * (0.16 + 0.8 * t), z + Math.sin(an) * 0.35 * (1 - t)], s: h * 0.25 * (1.08 - 0.86 * t), n: [Math.cos(an) * 0.2, 0.1 + 0.5 * t, Math.sin(an) * 0.2], ao: 0.45 + 0.55 * t, c: c.map((v) => v * rng.range(0.8, 1.2)) }); }
      n++;
    }

    const solid = new THREE.Mesh(b.geometry(), new THREE.MeshBasicMaterial()), land = new THREE.Mesh(landG, new THREE.MeshBasicMaterial());
    const stub = { uSunMap: { value: null }, uSunMat: { value: new THREE.Matrix4() }, uSunStep: { value: new THREE.Vector2() } };
    const lights = litUniforms(M, stub);
    lights.uCloudLit = { value: new THREE.Color(...lin(...M.cloud.lit)) };
    lights.uCloudShade = { value: new THREE.Color(...lin(...M.cloud.shade)) };
    const trees = leafClumps(atmo, lights, leaves, { sway: 0.06, glow: 0.15, ragged: 1.0, fine: 1.4 });
    const map = bakeSunMap(renderer, scene, [solid, land, trees], L, new THREE.Vector3(-20, -8, -60), 175);
    for (const k of Object.keys(stub)) lights[k].value = map[k].value;
    const uLamp = { value: new THREE.Color(...lin('#ffb058', 3.0)) };
    solid.material = litSolid(atmo, lights, null, { name: 'HarbourStone', uniforms: { uLamp }, pars: CLOUD_GLSL + 'uniform vec3 uLamp;', surface: SOLID_SURFACE, finish: 'if (vW.y < -20.0) col = intoCloud(col, vW); gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);' }).material;
    land.material = hillMaterial(atmo, lights);
    scene.add(solid, land, trees);
    scene.add(cloudSea(atmo, lights), farPeaks(atmo, lights, noise, rng), pennants(atmo, lights, flags));
    scene.add(cumulusRing(atmo, renderer, scene, { L, rng, lit: lin(...M.ring.lit), shade: lin(...M.ring.shade), cover: M.ring.cover, haze: M.ring.haze, high: 2000, low: -320 }));

    // ---------------------------------------------------------------------------------------- ships
    const cols = [['#c8403c', '#f4e0c0', '#e8b050'], ['#2c7c84', '#f0e4c8', '#e8a848'], ['#e09838', '#fff0d0', '#a83c3c'], ['#5c4c9c', '#e8d4e8', '#f0b860'], ['#e8dcc8', '#c4584c', '#4c7c88'], ['#3c5ca0', '#f4ead4', '#e0a040']];
    const hullG = gondolaGeometry(), silkG = silkGeometry(), propG = propGeometry();
    const ships = [
      { p: [66, 44.5, -36], yaw: Math.PI, k: 1.0, c: 0, moor: 1 },
      { p: [armB[0] - 50, armB[1] + 1, armB[2] - 30], yaw: -0.52, k: 0.92, c: 1, moor: 1 },
      { p: [262, 118, -300], yaw: 2.9, k: 1.1, c: 2, go: 3 },
      { p: [-215, 70, -330], yaw: 0.2, k: 1.2, c: 3, go: 3.4 },
      { p: [20, 128, -420], yaw: 0.1, k: 1.1, c: 5, go: 2.6 },
      { p: [330, 40, -520], yaw: 2.8, k: 1.3, c: 4, go: 3 },
      { p: [-70, 42, 34], yaw: 0.36, k: 0.3, c: 4, go: 0.7 },
      { p: [120, 18, 26], yaw: 2.6, k: 0.26, c: 3, go: 0.6 },
    ];
    for (const s of ships) {
      const g = new THREE.Group(), own = { uA: { value: new THREE.Color(cols[s.c][0]) }, uB: { value: new THREE.Color(cols[s.c][1]) }, uC: { value: new THREE.Color(cols[s.c][2]) }, uL2: { value: new THREE.Vector3() }, uLamp, uGlowIn: { value: M.lamps } };
      const silk = new THREE.Mesh(silkG, silkMaterial(atmo, lights, own)), hull = new THREE.Mesh(hullG, gondolaMaterial(atmo, lights, own)), props = [-1, 1].map((q) => { const m = new THREE.Mesh(propG, hull.material); m.position.set(-13, -17.5, q * 9.2); g.add(m); return m; });
      g.add(silk, hull);
      g.scale.setScalar(s.k);
      scene.add(g);
      const ph = s.p[0] * 0.13;
      addUpdater((t) => {
        const c = Math.cos(s.yaw), sn = -Math.sin(s.yaw), run = s.go ? 34 * Math.sin((t * s.go) / 90 + ph) * (s.k < 0.5 ? 0.5 : 2) : 0;
        g.position.set(s.p[0] + c * run, s.p[1] + (s.moor ? 0.5 : 2.2) * Math.sin(t * 0.21 + ph) * Math.min(1, s.k * 1.6), s.p[2] + sn * run);
        g.rotation.set(0.018 * Math.sin(t * 0.33 + ph), s.yaw + 0.012 * Math.sin(t * 0.13 + ph), 0.012 * Math.sin(t * 0.27 + ph * 2), 'YXZ');
        g.updateMatrixWorld();
        own.uL2.value.copy(L).transformDirection(g.matrixWorld.clone().invert());
        const spin = t * (s.moor ? 0.35 : 1.7) + ph;
        props[0].rotation.x = spin; props[1].rotation.x = -spin;
      });
    }
    // mooring lines of the ship at the pier and of the one on the tower's arm
    scene.add(lines(atmo, [[[14, 40, -36], [armA[0], armA[1], armA[2]]], [[42, 28, -33], [30, DECK + 1, PZ + 5]], [[92, 28, -33], [106, DECK + 1, PZ + 5]], [[92, 28, -39], [100, DECK + 1, PZ - 5]], [[armB[0], armB[1], armB[2]], [armB[0] - 5, armB[1] + 1, armB[2] - 3]]]));
    scene.add(createBirds(atmo, { rng, count: 24, center: [10, -40], radius: [36, 90], height: [6, 74], span: [1.6, 2.4], speed: [7, 11], color: M.moon ? lin('#5c6c90', 0.4) : lin('#fbf0e4', 0.8), beat: 0.6 }));
    if (M.lamps > 0.6) scene.add(beacon(atmo, new THREE.Vector3(TX, topAt(TX, TZ) - 3 + 23.4 + 64.5, TZ), M));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.god ? { strength: M.god, threshold: 2.2, tint: M.sun } : null, vignette: 0.36, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.3 - camera.aspect) / 0.75, 0, 1);
        pos.set(lerp(10, 6, tall) + Math.sin(t * 0.027) * 17, lerp(30, 40, tall) + Math.sin(t * 0.021 + 1) * 6, lerp(122, 205, tall) + Math.sin(t * 0.017) * 6);
        target.set(lerp(12, 4, tall) + Math.sin(t * 0.019 + 2) * 5, lerp(22, 24, tall), -50);
      },
    };
  },
};

const SOLID_SURFACE = /* glsl */ `
  float near = 1.0 - smoothstep(0.08, 0.5, px);
  vec3 e = vec3(N.z, 0.0, -N.x); e /= max(length(e), 1e-3);
  float u = dot(vO, e);
  if (kind < 1.5) alb *= 0.86 + 0.22 * dsNoise(vec2(u * 0.7, vO.y * 0.3)) + 0.06 * dsNoise(vec2(u * 3.0, vO.y * 3.0));
  else if (kind < 2.5) {
    float r = floor(vO.y * 1.9);
    alb *= (0.7 + 0.5 * dsHash12(vec2(floor(u * 1.8 + 0.5 * mod(r, 2.0)), r))) * mix(1.0, 0.76 + 0.34 * smoothstep(0.0, 0.4, fract(vO.y * 1.9)), near);
    gloss = 0.35;
  } else if (kind < 3.5) {
    float bars = 1.0 - 0.4 * near * (1.0 - smoothstep(0.03, 0.1, abs(fract(vO.y * 0.66) - 0.5)));
    glow = uLamp * vInfo.y * bars * (0.7 + 0.5 * dsHash12(floor(vO.xy * 0.35)));
    gloss = 0.8;
  } else if (kind < 4.5) alb *= 0.88 + 0.2 * dsNoise3(vO * 0.8);
  else if (kind < 5.5) {
    // courses of cut stone, stained by rain and lichen
    float row = floor(vO.y / 1.05);
    vec2 q = vec2((abs(N.y) > 0.7 ? vO.x : u) / 2.1 + 0.5 * mod(row, 2.0), vO.y / 1.05);
    vec2 f = abs(fract(q) - 0.5);
    alb *= mix(1.0, 0.8 + 0.4 * dsHash12(floor(q)), near);
    alb *= 1.0 - 0.34 * near * smoothstep(0.41, 0.49, max(f.x * 1.02, f.y));
    float stain = dsNoise(vec2(u * 0.35, vO.y * 0.05)) * 0.6 + dsNoise(vec2(u * 1.3, vO.y * 0.13)) * 0.4;
    alb *= 0.6 + 0.72 * stain;
    alb = mix(alb, vec3(0.16, 0.2, 0.1), 0.45 * smoothstep(0.55, 0.75, dsNoise3(vO * 0.17)));
  } else if (kind < 6.5) alb *= (0.7 + 0.45 * dsNoise(vec2(vO.x * 0.9, vO.z * 0.5))) * (1.0 - 0.3 * near * smoothstep(0.42, 0.5, abs(fract(vO.x * 0.55) - 0.5)));
  else {
    // painted iron, worn to rust at the joints
    float w = dsNoise3(vO * 0.55) * 0.6 + dsNoise3(vO * 1.9) * 0.4;
    alb = mix(alb, vec3(0.30, 0.13, 0.06), smoothstep(0.52, 0.7, w) * 0.7);
    gloss = 0.5;
  }
  ao = N.y < -0.4 ? 0.6 : 1.0;`;

function hillMaterial(atmo, lights) {
  return new THREE.ShaderMaterial({
    name: 'HarbourHill',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: 'attribute float aTerrace; varying float vT; varying vec3 vN; varying vec3 vW; varying vec3 vView; void main() { vT = aTerrace; vN = normal; vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + CLOUD_GLSL + /* glsl */ `
      varying float vT; varying vec3 vN; varying vec3 vW; varying vec3 vView;
      float rel(vec3 p) { return dsNoise3(p * vec3(0.16, 0.09, 0.16)) * 1.6 + dsNoise3(p * vec3(0.5, 0.3, 0.5)) * 0.7 + dsNoise3(p * 1.5) * 0.25; }
      void main() {
        vec3 N = safeN(vN);
        float px = max(length(fwidth(vW)), 1e-4);
        vec3 T = vec3(N.z, 0.0, -N.x); T /= max(length(T), 1e-3);
        vec3 U = cross(N, T);
        float h = rel(vW), e = 0.5 + px;
        vec3 B = safeN(N - (T * (rel(vW + T * e) - h) + U * (rel(vW + U * e) - h)) / e * 1.5);
        float steep = 1.0 - smoothstep(0.55, 0.78, N.y + (h - 1.2) * 0.12);
        vec3 rock = mix(vec3(0.20, 0.155, 0.14), vec3(0.52, 0.42, 0.36), smoothstep(0.7, 1.8, h)) * (0.72 + 0.5 * dsNoise(vec2(vW.y * 0.4 + 3.0 * dsNoise3(vW * 0.05), 1.0)));
        float row = floor(vW.y / 1.1);
        vec2 q = vec2(dot(vW, T) / 2.0 + 0.5 * mod(row, 2.0), vW.y / 1.1);
        vec2 f = abs(fract(q) - 0.5);
        vec3 wall = vec3(0.50, 0.41, 0.33) * (0.72 + 0.42 * dsHash12(floor(q))) * (1.0 - 0.4 * smoothstep(0.4, 0.49, max(f.x, f.y)) * (1.0 - smoothstep(0.1, 0.5, px)));
        rock = mix(rock, wall, vT * 0.9);
        float g = dsNoise(vW.xz * 0.11) * 0.6 + dsNoise(vW.xz * 0.7) * 0.4;
        vec3 grass = mix(vec3(0.10, 0.14, 0.05), vec3(0.30, 0.31, 0.11), g);
        grass = mix(grass, vec3(0.42, 0.34, 0.26), vT * smoothstep(0.42, 0.6, dsNoise(vW.xz * 0.16 + 7.0)) * 0.8);
        vec3 alb = mix(grass, rock, steep);
        alb = mix(alb, vec3(0.86, 0.88, 0.94), smoothstep(26.0, 44.0, vW.y + 9.0 * (h - 1.2)) * smoothstep(0.4, 0.62, N.y));
        vec3 col = litBy(alb, B, sunMap(vW, N), 0.6 + 0.25 * h);
        col = intoCloud(col, vW);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// The sea of cloud: a mesh that heaves slowly, with finer billows drawn on it.
function cloudSea(atmo, lights) {
  const S = LITE ? 150 : 190, R = LITE ? 90 : 120, pos = [], idx = [];
  for (let j = 0; j <= R; j++) for (let i = 0; i <= S; i++) {
    const a = lerp(-1.25, 1.25, i / S), r = 30 + 9000 * Math.pow(j / R, 3.4) + 260 * (j / R);
    pos.push(Math.sin(a) * r, 0, 215 - Math.cos(a) * r);
    if (j < R && i < S) { const k = j * (S + 1) + i; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'CloudSea',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: NOISE_GLSL + 'uniform float uTime; uniform vec3 uSunDir;' + CLOUD_GLSL + 'varying vec3 vW; varying vec3 vView; void main() { vW = vec3(position.x, 0.0, position.z); vW.y = ' + SEA.toFixed(1) + ' + seaH(vW.xz); vec4 mv = viewMatrix * vec4(vW, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + CLOUD_GLSL + /* glsl */ `
      varying vec3 vW; varying vec3 vView;
      void main() {
        float dist = max(length(vView), 1.0);
        vec2 p = vW.xz;
        float e = 2.0 + dist * 0.004;
        float h = seaH(p), fine = 1.0 - smoothstep(500.0, 2200.0, dist);
        vec2 q = p + vec2(uTime * 1.9, uTime * 0.5);
        q += 9.0 * vec2(dsNoise(q * 0.045), dsNoise(q * 0.045 + 31.0));
        vec3 a0 = puffs(q / 46.0), a1 = puffs(q / 19.0 + 7.0), a2 = puffs(q / 8.0 + 3.0);
        float mid = 1.0 - smoothstep(180.0, 900.0, dist);
        float f0 = (a0.z * 1.0 + a1.z * 0.5) * fine + a2.z * 0.25 * mid;
        vec2 g = vec2(seaH(p + vec2(e * 3.0, 0.0)) - h, seaH(p + vec2(0.0, e * 3.0)) - h) / (e * 3.0);
        g += (a0.xy * 1.0 + a1.xy * 0.7) * fine + a2.xy * 0.45 * mid;
        vec3 n = normalize(vec3(-g.x, 0.8, -g.y));
        float up = clamp(h / 50.0 + f0 * 0.42 + 0.02, 0.0, 1.2);
        // tall billows throw their shade on the ones behind
        float s = 1.0;
        vec2 l = uSunDir.xz / max(length(uSunDir.xz), 1e-3);
        float slope = max(uSunDir.y, 0.12) / max(length(uSunDir.xz), 1e-3);
        for (int i = 1; i < 4; i++) { float t = float(i) * 34.0; s = min(s, 1.0 - clamp((seaH(p + l * t) - h - t * slope) / 14.0, 0.0, 0.75)); }
        vec3 col = cloudCol(n, up, s * mix(0.4, 1.0, sunMap(vec3(p.x, vW.y + 6.0, p.y), vec3(0.0, 1.0, 0.0))));
        vec3 rd = (vW - cameraPosition) / dist;
        col += uSunColor * 0.35 * pow(max(dot(rd, uSunDir), 0.0), 6.0) * up;
        gl_FragColor = vec4(atmoFog(col, vView), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// Other summits standing out of the cloud, far off.
function farPeaks(atmo, lights, noise, rng) {
  const pos = [], idx = [], list = [[-620, -900, 260, 150], [-380, -1500, 420, 260], [420, -1100, 280, 170], [900, -1700, 480, 330], [160, -2300, 520, 300], [-1300, -2100, 620, 420], [620, -640, 120, 60], [-1000, -760, 200, 110]];
  const S = 72, R = 26;
  for (const [cx, cz, rad, hgt] of list) {
    const base = pos.length / 3, o = rng.range(0, 50);
    for (let j = 0; j <= R; j++) for (let i = 0; i <= S; i++) {
      const a = (i / S) * 6.28318, t = j / R, r = t * rad, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r * 0.8;
      const rg = ridged2(noise, x / (rad * 0.7) + o, z / (rad * 0.7), 5);
      pos.push(x, SEA - 40 + (hgt + 60) * Math.pow(1 - t, 1.15) * (0.55 + 0.75 * rg), z);
      if (j < R && i < S) { const k = base + j * (S + 1) + i; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'FarPeaks',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: 'varying vec3 vN; varying vec3 vW; varying vec3 vView; void main() { vN = normal; vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + CLOUD_GLSL + /* glsl */ `
      varying vec3 vN; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = safeN(vN);
        float n = dsNoise3(vW * 0.03) * 0.6 + dsNoise3(vW * 0.09) * 0.4;
        vec3 alb = mix(vec3(0.2, 0.17, 0.18), vec3(0.44, 0.37, 0.35), n);
        alb = mix(alb, vec3(0.88, 0.9, 0.96), smoothstep(-20.0, 60.0, vW.y + 90.0 * (n - 0.5)) * smoothstep(0.35, 0.6, N.y + 0.2 * n));
        vec3 col = litBy(alb, safeN(N + (n - 0.5) * 0.5), 1.0, 1.0);
        gl_FragColor = vec4(atmoFog(intoCloud(col, vW), vView), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// ------------------------------------------------------------------------------------------ an airship
// Length 112 along x, nose at +x; the envelope is about 29 across.
const HALF = 56, FAT = 14.5;
const bodyR = (u) => FAT * Math.pow(Math.max(1 - Math.pow(Math.abs(u - 0.12) / (u > 0.12 ? 0.88 : 1.12), 2.3), 0), 0.62); // u from -1 (tail) to 1 (nose)

function silkGeometry() {
  const G = 18, per = 4, S = G * per, N = 64, pos = [], nor = [], uv = [], idx = [];
  const add = (p, q) => { pos.push(...p); uv.push(...q); };
  const at = (u, a) => {
    const lobe = Math.abs(Math.sin((a * G) / 2)), hoop = Math.abs(Math.sin(u * 4.5 * Math.PI));
    const r = bodyR(u) * (0.955 + 0.045 * Math.pow(lobe, 0.6)) * (0.985 + 0.015 * Math.pow(hoop, 0.5));
    return [u * HALF, Math.sin(a) * r * 1.02, Math.cos(a) * r];
  };
  for (let j = 0; j <= N; j++) {
    const u = -Math.cos((j / N) * Math.PI);
    for (let i = 0; i <= S; i++) {
      add(at(clamp(u, -0.99999, 0.99999), (i / S) * 6.28318), [u, (i / S) * G, 0]);
      if (j < N && i < S) { const k = j * (S + 1) + i; idx.push(k, k + S + 1, k + 1, k + 1, k + S + 1, k + S + 2); }
    }
  }
  // tail fins, like the fan of a fish: silk between curved battens
  const fin = (ang, len, span) => {
    const base = pos.length / 3, U = 14, V = 10, c = Math.cos(ang), s = Math.sin(ang);
    for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
      const t = i / U, v = j / V;
      const x0 = -26 - 26 * t, r0 = bodyR(x0 / HALF) * 0.9;
      const spread = v * span * (0.42 + 0.72 * Math.pow(Math.sin(Math.min(t * 1.9, 2.6)), 1.0)) * (1 - 0.1 * Math.abs(Math.sin(t * 5.5 * Math.PI)) * v);
      const r = r0 + spread, x = x0 - v * len * (0.3 + 0.5 * t) + 2 * Math.sin(v * 2);
      add([x, s * r, c * r], [t * 7, v, 1]);
      if (i < U && j < V) { const k = base + j * (U + 1) + i; idx.push(k, k + 1, k + U + 1, k + 1, k + U + 2, k + U + 1); }
    }
  };
  fin(Math.PI / 2, 13, 13); fin(-Math.PI / 2, 11, 9); fin(0.12, 13, 14); fin(Math.PI - 0.12, 13, 14);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aSilk', new THREE.Float32BufferAttribute(uv, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function silkMaterial(atmo, lights, own) {
  return new THREE.ShaderMaterial({
    name: 'Silk',
    uniforms: { ...atmo.uniforms, ...lights, ...own },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aSilk; uniform float uTime;
      varying vec3 vS; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 p = position;
        if (aSilk.z > 0.5) p += normal * sin(uTime * 0.9 + p.x * 0.3 + aSilk.y * 3.0) * 0.45 * aSilk.y;
        vS = aSilk; vO = p;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vN = mat3(modelMatrix) * normal; vW = w.xyz;
        vec4 mv = viewMatrix * w; vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      uniform vec3 uA; uniform vec3 uB; uniform vec3 uC; uniform vec3 uLamp; uniform float uGlowIn;
      varying vec3 vS; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = safeN(vN);
        if (!gl_FrontFacing) N = -N;
        vec3 V = safeN(vW - cameraPosition);
        float px = max(fwidth(vS.y), 1e-4);
        vec3 alb; float seam, hoop = 0.0;
        if (vS.z < 0.5) {
          float g = floor(vS.y), f = abs(fract(vS.y) - 0.5) * 2.0; // 1 on a rib
          seam = smoothstep(0.86 - px, 0.97, f);
          alb = mod(g, 2.0) < 0.5 ? uA : uB;
          // a wide belt and a star of gold at the nose
          float x = vS.x;
          float zig = 0.055 * (1.0 - f);
          float belt = smoothstep(0.0, 0.01, x + 0.04 - zig) * (1.0 - smoothstep(0.0, 0.01, x - 0.24 + zig));
          alb = mix(alb, mod(g, 2.0) < 0.5 ? uB : uA, belt);
          float gold = (smoothstep(0.0, 0.006, x + 0.075 - zig) - smoothstep(0.0, 0.006, x + 0.045 - zig)) + (smoothstep(0.0, 0.006, x - 0.245 + zig) - smoothstep(0.0, 0.006, x - 0.275 + zig));
          gold = max(gold, smoothstep(0.0, 0.01, x - 0.80 + 0.13 * f));
          gold = max(gold, 1.0 - smoothstep(0.0, 0.01, x + 0.86 - 0.05 * f));
          alb = mix(alb, uC, clamp(gold, 0.0, 1.0));
          hoop = 1.0 - smoothstep(0.012, 0.05, abs(fract(x * 4.5 + 0.5) - 0.5));
        } else {
          float f = abs(fract(vS.x) - 0.5) * 2.0;
          seam = smoothstep(0.84, 0.95, f);
          alb = mix(uA, uB, smoothstep(0.45, 0.5, vS.y + 0.1 * (1.0 - f)));
          alb = mix(alb, uC, smoothstep(0.88, 0.9, vS.y));
        }
        float weave = dsNoise(vec2(vO.x * 0.35, vS.y * 5.0)) * 0.6 + dsNoise(vec2(vO.x * 1.4, vS.y * 14.0)) * 0.4;
        alb *= 0.84 + 0.28 * weave;
        alb *= 1.0 - 0.35 * seam - 0.12 * hoop;
        float sun = sunMap(vW, N);
        float under = vS.z < 0.5 ? 0.78 + 0.22 * smoothstep(-14.0, 2.0, vO.y) : 1.0;
        vec3 col = litBy(alb, N, sun, under);
        // silk: a soft sheen across the thread, and light that soaks through from the far side
        float back = max(dot(-N, uSunDir), 0.0);
        col += alb * alb * uSunLight * (0.10 + 0.34 * back) * (1.0 - 0.6 * seam) * sun;
        vec3 R = reflect(V, N);
        float f0 = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 3.0);
        col += (atmoBase(vec3(R.x, abs(R.y) + 0.02, R.z)) * (0.05 + 0.45 * f0) + uSunLight * sun * 0.22 * pow(max(dot(R, uSunDir), 0.0), 9.0)) * (0.35 + 0.65 * alb) * 0.7;
        // the lamps of the gondola warm its belly
        if (vS.z < 0.5) col += alb * uLamp * uGlowIn * 0.30 * exp(-length(vec2((vO.x + 1.0) / 22.0, 0.0)) * 1.3) * smoothstep(-2.0, -13.5, vO.y);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// The gondola, slung below: a clinker hull with a glazed cabin, galleries, engines and rigging.
function gondolaGeometry() {
  const b = builder();
  const wood = lin('#8c5430'), dark = lin('#54321e'), pale = lin('#e4c898'), brass = [0.92, 0.55, 0.18], pane = lin('#24384c'), lamp = lin('#ffd890');
  const Y = -23, N = 22, V = 6;
  const sec = (u, v) => { const w = 4.3 * Math.pow(Math.max(1 - Math.pow(Math.abs(u), 2.8), 0), 0.6) + 0.08, a = v * 1.5708; return [u * 21, Y - 3.8 * Math.sin(a) * (0.55 + 0.45 * Math.sqrt(Math.max(1 - u * u, 0))) + 2.6 * u * u * u * u + 0.3, w * Math.pow(Math.max(Math.cos(a), 0), 0.55)]; };
  for (let i = 0; i < N; i++) for (let j = 0; j < V; j++) {
    const p = [sec(-1 + (2 * i) / N, j / V), sec(-1 + (2 * (i + 1)) / N, j / V), sec(-1 + (2 * (i + 1)) / N, (j + 1) / V), sec(-1 + (2 * i) / N, (j + 1) / V)], m = (v) => [v[0], v[1], -v[2]], c = j === 0 ? pale : j % 2 ? wood : wood.map((v) => v * 0.82);
    b.quad(p[3], p[2], p[1], p[0], c, 6); b.quad(m(p[0]), m(p[1]), m(p[2]), m(p[3]), c, 6);
  }
  b.box(0, Y + 0.25, 0, 36, 0.3, 6.4, pale, 6);
  // cabin
  b.box(-1, Y + 2.2, 0, 24, 3.8, 5.6, wood, 6); b.box(-1, Y + 4.3, 0, 26, 0.45, 7, dark, 6); b.box(-1, Y + 4.7, 0, 22, 0.5, 5, dark, 6);
  for (const s of [-1, 1]) for (let i = 0; i < 9; i++) { const x = -11.4 + i * 2.6; b.box(x, Y + 2.4, s * 2.82, 1.95, 2.5, 0.12, pale, 4); const z = s * 2.9, q = [[x - 0.75, Y + 1.4, z], [x + 0.75, Y + 1.4, z], [x + 0.75, Y + 3.4, z], [x - 0.75, Y + 3.4, z]]; b.quad(...(s > 0 ? q : [q[1], q[0], q[3], q[2]]), pane, 3, 1); }
  // the wheelhouse, all glass, at the bow
  b.lathe(14, Y + 0.3, 0, [[2.6, 0], [2.7, 1.0]], 14, wood, 6); b.lathe(14, Y + 1.3, 0, [[2.65, 0], [2.65, 2.2]], 14, pane, 3, 1); b.lathe(14, Y + 3.5, 0, [[3.2, 0], [2.6, 0.8], [1.2, 1.7], [0.1, 2.0], [0.08, 3.0]], 14, brass, 7);
  for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.283; b.rod([[14 + Math.cos(a) * 2.7, Y + 1.2, Math.sin(a) * 2.7], [14 + Math.cos(a) * 2.7, Y + 3.6, Math.sin(a) * 2.7]], 0.12, brass, 7, 0, 4); }
  // rails, stern gallery, lanterns
  for (const s of [-1, 1]) { const r = []; for (let i = 0; i <= 14; i++) { const u = -0.92 + (1.84 * i) / 14, p = sec(u, 0); r.push([p[0], p[1] + 1.6, s * p[2]]); b.rod([[p[0], p[1], s * p[2]], [p[0], p[1] + 1.6, s * p[2]]], 0.07, brass, 7, 0, 3); } b.rod(r, 0.09, brass, 7, 0, 4); }
  for (const [x, z] of [[-19, 0], [19.4, 0], [-8, 4.4], [-8, -4.4], [6, 4.4], [6, -4.4]]) { b.rod([[x, Y, z * 0.8], [x, Y + 2.6, z]], 0.08, brass, 7, 0, 3); b.lathe(x, Y + 2.5, z, [[0.08, 0], [0.42, 0.3], [0.42, 0.9], [0.08, 1.3]], 7, lamp, 5, 1); }
  // rigging up to the envelope
  for (const s of [-1, 1]) for (let i = 0; i < 9; i++) { const x = -17 + i * 4.25, x1 = x * 1.5, r = bodyR(x1 / HALF), a = -0.95; b.rod([[x, Y + 1.4, s * 3.6], [x1, Math.sin(a) * r, s * Math.cos(a) * r]], 0.055, dark, 4, 0, 3); }
  for (const x of [-9, 9]) for (const s of [-1, 1]) b.rod([[x, Y + 4.6, s * 1.6], [x, -bodyR(x / HALF) + 0.6, s * 1.2]], 0.28, brass, 7, 0, 6);
  // engines on outriggers
  for (const s of [-1, 1]) {
    b.rod([[-9, Y + 3.6, s * 2.8], [-11, -17.5, s * 9.2]], 0.24, brass, 7, 0, 5); b.rod([[-5, Y + 4.4, s * 2.6], [-10, -17.5, s * 9.2]], 0.16, brass, 7, 0, 4); b.rod([[-9, -13, s * 5], [-10, -17.5, s * 9.2]], 0.16, brass, 7, 0, 4);
    b.at(-10.5, -17.5, s * 9.2, 0, 0, Math.PI / 2).lathe(0, 0, 0, [[0.1, -3.4], [0.8, -2.6], [1.25, -0.8], [1.2, 1.0], [0.7, 2.2], [0.2, 2.6]], 12, lin('#a83c34'), 4); b.home();
  }
  const g = b.geometry();
  return g;
}

function propGeometry() {
  const b = builder(), wood = lin('#b4743c'), brass = [0.92, 0.55, 0.18];
  b.at(0, 0, 0, 0, 0, Math.PI / 2).lathe(0, 0, 0, [[0.5, -0.5], [0.45, 0.4], [0.02, 1.0]], 8, brass, 7);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * 6.283, S = 7, p = (i, s) => { const r = 0.4 + (4.6 * i) / S, w = 0.75 * Math.sin(Math.min(i / S, 0.93) * 2.9 + 0.12), tw = 0.9 - 0.09 * i; const y = r, z = s * w * Math.cos(tw), x = s * w * Math.sin(tw); return [x, y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)]; };
    b.home();
    for (let i = 0; i < S; i++) { b.quad(p(i, -1), p(i, 1), p(i + 1, 1), p(i + 1, -1), i > 4 ? brass : wood, 6); b.quad(p(i, 1), p(i, -1), p(i + 1, -1), p(i + 1, 1), i > 4 ? brass : wood, 6); }
  }
  return b.geometry();
}

function gondolaMaterial(atmo, lights, own) {
  return litSolid(atmo, lights, null, {
    name: 'Gondola', uniforms: own, pars: 'uniform vec3 uLamp; uniform float uGlowIn; uniform vec3 uL2;',
    surface: /* glsl */ `
      if (kind > 2.5 && kind < 3.5) { glow = uLamp * uGlowIn * (0.55 + 0.35 * dsHash12(vec2(floor(vO.x * 0.38), 1.0))) * (1.0 - 0.45 * (1.0 - smoothstep(0.02, 0.07, abs(fract(vO.y * 0.5) - 0.5)))); gloss = 0.9; }
      else if (kind > 4.5 && kind < 5.5) glow = uLamp * uGlowIn * 1.6;
      else if (kind > 5.5 && kind < 6.5) { alb *= 0.74 + 0.45 * dsNoise(vec2(vO.x * 0.6, vO.y * 5.0 + vO.z * 2.0)); alb += alb * uLamp * uGlowIn * 0.10; }
      else if (kind > 6.5) gloss = 1.4;
      // the envelope overhead keeps the sun off
      {
        vec3 c = vec3(${HALF.toFixed(1)}, ${FAT.toFixed(1)}, ${FAT.toFixed(1)}), o = vO / c, d = uL2 / c;
        float qa = dot(d, d), qb = dot(o, d), qc = dot(o, o) - 1.0;
        ao *= 0.86;
        if (qb < 0.0) alb *= mix(1.0, 0.55, smoothstep(0.0, 0.1, (qb * qb - qa * qc)));
      }`,
  }).material;
}

function lines(atmo, list) {
  const b = builder();
  for (const [p, q] of list) { const pts = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([lerp(p[0], q[0], t), lerp(p[1], q[1], t) - 1.6 * 4 * t * (1 - t), lerp(p[2], q[2], t)]); } b.rod(pts, 0.09, [0.12, 0.09, 0.07], 0, 0, 3); }
  const mesh = new THREE.Mesh(b.geometry(), new THREE.ShaderMaterial({
    name: 'MooringLines', uniforms: { ...atmo.uniforms },
    vertexShader: 'attribute vec3 color; varying vec3 vC; varying vec3 vView; void main() { vC = color; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + 'varying vec3 vC; varying vec3 vView; void main() { gl_FragColor = vec4(atmoFog(max(vC, 0.0), vView), 1.0); }',
  }));
  return mesh;
}

// Long swallow-tailed pennants.
function pennants(atmo, lights, list) {
  const N = 16, pos = [], at = [], col = [], cols = [['#d0403c', '#fff0d0'], ['#2c7c84', '#f4d088'], ['#e0a040', '#fff4e0']].map((c) => c.map((v) => lin(v)));
  list.forEach(([x, y, z, size, c], k) => {
    const v = (i, e) => { pos.push(i / N, e, size); at.push(x, y, z, k * 1.9); col.push(...cols[c][Math.abs(e) > 0.45 || i / N < 0.16 ? 1 : 0]); };
    for (let i = 0; i < N; i++) for (const [e0, e1] of [[-1, -0.4], [-0.4, 0.4], [0.4, 1]]) { v(i, e0); v(i + 1, e0); v(i + 1, e1); v(i, e0); v(i + 1, e1); v(i, e1); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aAt', new THREE.Float32BufferAttribute(at, 4));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'Pennants',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: /* glsl */ `
      attribute vec4 aAt; attribute vec3 color; uniform float uTime; varying vec3 vC; varying float vL; varying vec3 vView; varying vec2 vQ;
      void main() {
        float s = position.x, k = position.z, w = s * 7.0 - uTime * 3.6 + aAt.w;
        vec3 p = aAt.xyz + vec3(-s * k * 1.7, position.y * k * 0.17 * (1.0 - 0.45 * s) + sin(w * 0.7) * 0.10 * k * s - s * s * 0.14 * k, sin(w) * 0.16 * k * s + s * k * 0.3);
        vC = color; vL = 0.85 + 0.4 * cos(w) * s; vQ = position.xy;
        vec4 mv = viewMatrix * vec4(p, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + 'uniform vec3 uSunLight; uniform vec3 uSkyLight; varying vec3 vC; varying float vL; varying vec3 vView; varying vec2 vQ; void main() { if (vQ.x > 1.0 - 0.28 * (1.0 - abs(vQ.y))) discard; gl_FragColor = vec4(atmoFog(max(vC, 0.0) * (uSunLight * 0.42 + uSkyLight) * vL, vView), 1.0); }',
    side: THREE.DoubleSide,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// The harbour light: two soft beams turning slowly in the haze.
function beacon(atmo, at, M) {
  const pos = [], q = [], idx = [];
  [0, Math.PI].forEach((a, k) => { [[0, -1], [1, -1], [1, 1], [0, 1]].forEach(([u, v]) => { pos.push(u, v, a); q.push(u, v); }); idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3); });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'HarbourBeam',
    uniforms: { ...atmo.uniforms, uAt: { value: at }, uCol: { value: new THREE.Color(...lin('#ffdca0', 0.2 * M.lamps)) } },
    vertexShader: /* glsl */ `
      uniform vec3 uAt; uniform float uTime; varying vec2 vQ; varying float vF;
      void main() {
        float a = uTime * 0.16 + position.z;
        vec3 d = vec3(cos(a), -0.03, sin(a));
        vec3 c = uAt + d * position.x * 260.0;
        vec3 side = cross(d, cameraPosition - uAt); side /= max(length(side), 1e-3);
        vec3 p = c + side * position.y * (1.2 + 15.0 * position.x);
        vQ = position.xy; vF = max(dot(normalize(cameraPosition - uAt), d), 0.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'uniform vec3 uCol; varying vec2 vQ; varying float vF; void main() { float e = max(1.0 - vQ.y * vQ.y, 0.0); gl_FragColor = vec4(uCol * e * e * (1.0 - vQ.x) * (1.0 - vQ.x) * (0.45 + 2.0 * vF * vF * vF), 1.0); }',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1005;
  return mesh;
}
