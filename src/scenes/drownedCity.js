import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createParticles } from '../particles.js';
import { createStalks, foliageMaterial, leafyShrub, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { DEG, clamp, fbm2, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A marble city on the floor of a shallow sea. Metres; the great avenue runs away from you along -Z,
// between a colonnade on the left and an arcade on the right, up to a round temple. As in the coral
// reef, the shared sky is the water all round and the fog is the water in between. The sun throws
// real shadows: the city is drawn once from the sun's side when it is built, and never again.

const TOP = 27; // the surface of the sea
const TEMPLE = { z: -74, y: 4.2, r: 13 };

const MOODS = {
  noon: {
    sun: [-118, 56], sunCol: ['#fff0cc', 3.1], amb: ['#5cc4d4', 0.46], bounce: ['#4c9c98', 0.34],
    zenith: ['#84ecec', 1.0], horizon: ['#0c72a4', 0.85], ground: '#083e58', fog: ['#1286ac', 0.5], density: 0.0095,
    marble: '#f4ead8', sand: '#e6d3a4', caustic: 1, shaft: 1, weed: ['#3c8a34', '#cfe05a'],
    post: { exposure: 1.14, bloom: [0.26, 0.6, 0.95], vignette: 0.34, grade: { contrast: 1.08, saturation: 1.1, lift: '#02090c' } },
  },
  gold: {
    sun: [-104, 33], sunCol: ['#ffc070', 4.0], amb: ['#6cb0b4', 0.42], bounce: ['#8a8a64', 0.36],
    zenith: ['#ffdc98', 0.95], horizon: ['#1f7488', 0.8], ground: '#10343c', fog: ['#6c9c8c', 0.4], density: 0.0105,
    marble: '#f6e6c8', sand: '#e8c88c', caustic: 1, shaft: 1.25, weed: ['#6c8a2c', '#f0d850'],
    post: { exposure: 0.98, bloom: [0.32, 0.6, 0.92], vignette: 0.36, grade: { contrast: 1.08, saturation: 1.1, lift: '#060806' } },
  },
  dusk: {
    sun: [-112, 38], sunCol: ['#ffb49c', 3.2], amb: ['#8c8cd4', 0.62], bounce: ['#5a5a9c', 0.45],
    zenith: ['#f4b4c4', 0.95], horizon: ['#3c4c9c', 0.8], ground: '#1a1c4c', fog: ['#7468b4', 0.42], density: 0.0105,
    marble: '#f4e4e0', sand: '#d8bcb0', caustic: 0.85, shaft: 1.1, weed: ['#6c4c84', '#f09cb4'],
    post: { exposure: 1.02, bloom: [0.32, 0.65, 0.9], vignette: 0.38, grade: { contrast: 1.08, saturation: 1.12, lift: '#06050e' } },
  },
  moon: {
    sun: [-116, 52], sunCol: ['#a8ccff', 1.6], amb: ['#3c6cb4', 0.42], bounce: ['#1c3c74', 0.4],
    zenith: ['#6c9ce4', 0.6], horizon: ['#0c2a64', 0.75], ground: '#040c24', fog: ['#123c7c', 0.45], density: 0.0125,
    marble: '#dfe6f4', sand: '#a8b4c8', caustic: 0.8, shaft: 0.9, weed: ['#1c5c74', '#4ce0cc'], night: 1,
    post: { exposure: 1.25, bloom: [0.55, 0.7, 0.8], vignette: 0.4, grade: { contrast: 1.06, saturation: 1.12, lift: '#02040c' } },
  },
};

const rgb = ([hex, k]) => new THREE.Color(...lin(hex, k));

// ---------------------------------------------------------------------------------------------
// Light under water, shared by everything solid

const SEA_GLSL = NOISE_GLSL + ATMO_GLSL + /* glsl */ `
uniform vec3 uSunCol;
uniform vec3 uAmb;
uniform vec3 uBounce;
uniform vec4 uManta[2];   // x, z, heading, half span
uniform vec4 uMantaY;     // their heights
uniform vec4 uLook;       // caustics, night
uniform vec4 uLamp[4];
#ifdef SHADED
uniform mat4 uShadowM;
uniform sampler2D uShadow;
float cityShadow(vec3 w, vec3 n) {
  vec3 c = (uShadowM * vec4(w + n * 0.12, 1.0)).xyz * 0.5 + 0.5;
  if (c.x < 0.002 || c.x > 0.998 || c.y < 0.002 || c.y > 0.998 || c.z > 0.999) return 1.0;
  // light is scattered on its way down, so edges are soft
  float turn = dsHash12(gl_FragCoord.xy) * 6.2831;
  float s = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = turn + float(i) * 2.399963;
    float r = sqrt((float(i) + 0.5) / 8.0) * 0.0016;
    s += step(c.z - 0.0012, texture2D(uShadow, c.xy + vec2(cos(a), sin(a)) * r).r);
  }
  return s / 8.0;
}
#endif
float seaCell(vec2 p, float t) {
  vec2 i = floor(p), f = fract(p);
  float d = 4.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    float h = dsHash12(i + g);
    vec2 r = g + 0.5 + 0.42 * sin(t + 6.2831 * vec2(h, fract(h * 57.3))) - f;
    d = min(d, dot(r, r));
  }
  return sqrt(max(d, 1e-6));
}
// the net of light the waves throw, followed down the slant of the sun
float seaCaustic(vec3 w) {
  float far = smoothstep(48.0, 66.0, distance(w, cameraPosition));
  if (far >= 1.0) return 0.5; // too small and hazy to see: use its average
  vec2 p = w.xz - uSunDir.xz / max(uSunDir.y, 0.2) * w.y;
  p += 0.8 * vec2(dsNoise(p * 0.3 + uTime * 0.1), dsNoise(p * 0.3 + 9.0 - uTime * 0.09));
  float c = min(seaCell(p * 0.34, uTime * 0.85), seaCell(p * 0.5 + 4.7, -uTime * 0.7)) * 1.3;
  c = c * c * c;
  c = c * c * 5.0 + c * 0.45;
  return mix(2.1 * c / (1.6 + c), 0.5, far); // bright, never blinding
}
float mantaShade(vec3 w) {
  float s = 1.0;
  for (int i = 0; i < 2; i++) {
    float up = (i == 0 ? uMantaY.x : uMantaY.y) - w.y;
    if (up < 0.0) continue;
    vec2 d = w.xz + uSunDir.xz / max(uSunDir.y, 0.2) * up - uManta[i].xy;
    float c = cos(uManta[i].z), q = sin(uManta[i].z);
    d = vec2(d.x * c + d.y * q, d.y * c - d.x * q) / uManta[i].w;
    float e = abs(d.y) + max(abs(d.x + abs(d.y) * 0.35) * 1.7 - 0.2, 0.0);
    s *= 1.0 - 0.75 * (1.0 - smoothstep(0.55, 1.15, e));
  }
  return s;
}
vec3 seaLight(vec3 w, vec3 n, float shade) {
  float nl = max(dot(n, uSunDir), 0.0);
  vec3 L = vec3(0.0);
  float s = shade * mantaShade(w);
  if (nl * s > 0.001) L += uSunCol * nl * s * (0.45 + uLook.x * 0.95 * seaCaustic(w));
  L += mix(uBounce, uAmb, n.y * 0.5 + 0.5);
  // the net shivers faintly on shaded faces too, thrown up from the bright floor
  L += uBounce * uLook.x * 0.35 * dsNoise(w.xz * 0.9 + vec2(w.y * 0.8 + uTime * 0.5, -uTime * 0.4)) * (1.0 - shade * 0.6);
  for (int i = 0; i < 4; i++) {
    if (uLamp[i].w <= 0.0) continue;
    vec3 d = uLamp[i].xyz - w;
    float q = max(dot(d, d), 0.1);
    L += vec3(0.25, 0.95, 0.85) * uLamp[i].w * (0.3 + 0.7 * max(dot(n, d) / sqrt(q), 0.0)) / (1.0 + q * 0.06);
  }
  return L / (1.0 + 0.2 * max(L.r, max(L.g, L.b))); // white marble keeps its shape where the net is brightest
}
`;

const MARBLE_VERT = /* glsl */ `
attribute vec3 color;
attribute vec2 aInfo;
varying vec3 vC;
varying vec3 vN;
varying vec3 vW;
varying vec3 vView;
varying vec2 vI;
void main() {
  vC = color; vN = normal; vW = position; vI = aInfo;
  vec4 mv = viewMatrix * vec4(position, 1.0);
  vView = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const MARBLE_FRAG = SEA_GLSL + /* glsl */ `
varying vec3 vC;
varying vec3 vN;
varying vec3 vW;
varying vec3 vView;
varying vec2 vI;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  vec3 w = vW;
  float px = max(length(fwidth(w)), 1e-4);
  float near = 1.0 - smoothstep(0.05, 0.3, px);
  // veins: thin grey-gold threads through cloudy white
  float w1 = dsNoise3(w * 0.4), w2 = dsNoise3(w * 0.4 + 7.0);
  vec3 q = w * 0.55 + 1.6 * vec3(w1, w2, 1.0 - w1);
  float v1 = abs(dsNoise3(q * 1.3) - 0.5);
  float v2 = near > 0.0 ? abs(dsNoise3(q * 3.1 + 5.0) - 0.5) : 1.0;
  float cloud = 0.35 + 0.3 * w2 + 0.3 * v1;
  vec3 c = max(vC, 0.0) * (0.78 + 0.34 * cloud);
  c = mix(c, c * vec3(0.52, 0.55, 0.6), (1.0 - smoothstep(0.0, 0.035 + px * 0.2, v1)) * 0.65);
  c = mix(c, c * vec3(0.8, 0.66, 0.48), (1.0 - smoothstep(0.0, 0.03 + px * 0.2, v2)) * 0.45 * near);
  float k = vI.x;
  if (k > 0.5 && k < 1.5) {
    // courses of dressed stone
    float along = abs(n.x) > abs(n.z) ? w.z : w.x;
    float row = floor(w.y / 0.95);
    float jy = abs(fract(w.y / 0.95) - 0.5) * 0.95;
    float jx = abs(fract(along / 1.9 + 0.5 * mod(row, 2.0)) - 0.5) * 1.9;
    float gap = max(smoothstep(0.475 - 0.03 - px, 0.475, jy), smoothstep(0.95 - 0.03 - px, 0.95, jx) * step(abs(n.y), 0.6));
    float tone = dsHash12(vec2(row, floor(along / 1.9 + 0.5 * mod(row, 2.0))));
    c *= (0.86 + 0.24 * tone) * (1.0 - 0.55 * gap * step(abs(n.y), 0.6));
  }
  // chips and pits
  if (near > 0.0) {
    float pit = dsNoise3(w * 5.0) * 0.6 + dsNoise3(w * 13.0) * 0.4;
    c *= mix(1.0, 0.72 + 0.5 * pit, near);
    n = normalize(n + (vec3(dsNoise3(w * 3.0), dsNoise3(w * 3.0 + 9.0), pit) - 0.5) * 0.34 * near + 1e-4);
  }
  // what the sea has added: green-gold weed film on ledges, rose crusts where it is shaded
  float g = dsNoise3(w * 0.5 + 3.0) * 0.55 + dsNoise3(w * 1.9) * 0.3 + (near > 0.0 ? dsNoise3(w * 6.0) : 0.5) * 0.15;
  float ledge = smoothstep(0.25, 0.85, n.y);
  float grow = smoothstep(0.62 - 0.26 * ledge - 0.12 * (1.0 - smoothstep(0.0, 4.0, w.y)), 0.78 - 0.2 * ledge, g) * (k > 2.5 ? 0.55 : 0.9);
  vec3 moss = mix(vec3(0.07, 0.15, 0.05), vec3(0.32, 0.36, 0.1), clamp(v1 * 1.4 + 0.2 * w1, 0.0, 1.0));
  c = mix(c, moss, grow * 0.82);
  float rose = smoothstep(0.62, 0.74, dsNoise3(w * 0.8 + 50.0) * 0.75 + v1 * 0.5) * (1.0 - grow);
  c = mix(c, vec3(0.5, 0.17, 0.24), rose * 0.55);
  // dirt gathers low down and in under things
  c *= mix(0.62, 1.0, smoothstep(-0.3, 1.6, w.y)) * mix(0.8, 1.0, n.y * 0.5 + 0.5);
  float sh = cityShadow(w, vN / max(length(vN), 1e-4));
  vec3 col = c * seaLight(w, n, sh) + vec3(0.2, 1.0, 0.85) * vI.y;
  gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
}`;

const FLOOR_FRAG = SEA_GLSL + /* glsl */ `
uniform vec3 uMarble;
uniform vec3 uSand;
varying vec3 vC;
varying vec3 vN;
varying vec3 vW;
varying vec3 vView;
varying vec2 vI;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  vec2 p = vW.xz;
  float px = clamp(max(fwidth(p.x), fwidth(p.y)), 1e-4, 4.0);
  float near = 1.0 - smoothstep(0.06, 0.35, px);
  // paving: big slabs, with darker bands along the edges of the avenue
  vec2 g = vec2(p.x / 1.75, p.y / 1.15);
  g.x += 0.5 * mod(floor(g.y), 2.0);
  vec2 id = floor(g), f = abs(fract(g) - 0.5);
  float tone = dsHash12(id);
  float gap = max(smoothstep(0.485 - px * 0.5, 0.495, f.x), smoothstep(0.478 - px * 0.7, 0.492, f.y));
  vec3 stone = uMarble * (0.6 + 0.34 * tone);
  stone = mix(stone, stone * vec3(0.86, 0.62, 0.52), step(0.84, fract(tone * 17.3)));
  stone = mix(stone, stone * vec3(0.5, 0.62, 0.68), step(0.9, fract(tone * 41.9)));
  // a round mosaic set in the middle of the avenue
  vec2 m = p - vec2(0.0, -15.0);
  float r = length(m);
  if (r < 5.7) {
    float a = atan(m.y, abs(m.x) < 1e-5 ? 1e-5 : m.x);
    float w = px * 1.2 + 0.015;
    vec3 blue = vec3(0.05, 0.2, 0.34), ochre = vec3(0.56, 0.3, 0.09), pale = uMarble * 0.86, rust = vec3(0.4, 0.1, 0.06);
    vec3 t = pale;
    // star of twelve points, a ring of waves, a ring of triangles
    float s12 = abs(fract(a / 6.28318 * 12.0) - 0.5) * 2.0;
    t = mix(t, ochre, 1.0 - smoothstep(-w, w, r - (0.7 + 1.75 * s12)));
    t = mix(t, blue, 1.0 - smoothstep(-w, w, r - (0.45 + 0.85 * (1.0 - s12))));
    float wave = sin(a * 24.0 + 1.6 * (r - 3.35)) * 0.24;
    t = mix(t, blue, (1.0 - smoothstep(-w, w, abs(r - 3.35 - wave) - 0.2)));
    float tri = abs(fract(a / 6.28318 * 40.0) - 0.5) * 2.0;
    t = mix(t, rust, step(4.2, r) * (1.0 - smoothstep(-w, w, r - 4.25 - 0.75 * tri)));
    t = mix(t, blue, 1.0 - smoothstep(-w, w, abs(r - 2.72) - 0.07));
    t = mix(t, blue, 1.0 - smoothstep(-w, w, abs(r - 4.16) - 0.07));
    t = mix(t, blue, 1.0 - smoothstep(-w, w, abs(r - 5.25) - 0.13));
    // little cubes of stone
    vec2 tg = p * 7.0;
    float cube = dsHash12(floor(tg));
    vec2 tf = abs(fract(tg) - 0.5);
    float fine = 1.0 - smoothstep(0.03, 0.12, px);
    t *= mix(1.0, (0.76 + 0.4 * cube) * (1.0 - 0.45 * smoothstep(0.4, 0.5, max(tf.x, tf.y))), fine);
    float in_ = 1.0 - smoothstep(-w, w, r - 5.55);
    stone = mix(stone, t, in_);
    gap *= 1.0 - in_;
  }
  stone *= 1.0 - 0.6 * gap;
  float film = smoothstep(0.45, 0.75, dsNoise(p * 0.35 + 3.0) * 0.65 + dsNoise(p * 1.7) * 0.35);
  stone = mix(stone, vec3(0.13, 0.2, 0.08), film * 0.5 + gap * 0.25);
  stone *= 0.8 + 0.3 * dsNoise(p * 6.0);
  // sand: rippled, with shell grit, thinning out over the edges of the slabs
  float rip = p.x * 0.55 + p.y * 1.3 + 1.5 * dsNoise(p * 0.32) + 0.5 * dsNoise(p * 1.2);
  float crest = sin(rip * 5.2);
  vec3 sand = uSand * (0.62 + 0.3 * dsNoise(p * 0.2) + 0.12 * dsNoise(p * 9.0) * near);
  sand *= mix(1.0, 0.88 + 0.17 * crest, 1.0 - smoothstep(0.1, 0.5, px));
  sand = mix(sand, vec3(0.75, 0.7, 0.66), step(0.985, dsHash12(floor(p * 14.0))) * near * 0.7);
  float cover = smoothstep(-0.05, 0.07, vI.x + (dsNoise(p * 1.4) - 0.5) * 0.2 + (dsNoise(p * 5.0) - 0.5) * 0.07 + 0.02 * crest);
  vec3 c = mix(stone, sand, cover);
  n = normalize(n + vec3(0.1, 0.0, 0.24) * cos(rip * 5.2) * cover * (1.0 - smoothstep(0.1, 0.4, px)));
  float sh = cityShadow(vW, vec3(0.0, 1.0, 0.0));
  vec3 col = c * seaLight(vW, n, sh) * mix(1.0, vI.y, 0.7);
  gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
}`;

// ---------------------------------------------------------------------------------------------
// Stone carving

function stoneGeometry(pos, idx, color, kind) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (idx) g.setIndex(idx);
  g.computeVertexNormals();
  const n = pos.length / 3;
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => color[i % 3]), 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? 0 : kind)), 2));
  return idx ? g.toNonIndexed() : g;
}

// A fluted shaft with a swelling waist; `height` below the full height breaks it off with a jagged top.
function shaft({ rng, noise, r = 0.82, full = 10, height = full, color, flutes = 16, rough = 1 }) {
  const NA = flutes * 4, NY = height === full ? 5 : 7;
  const pos = [], idx = [];
  const o = rng.range(0, 90);
  const broken = height < full;
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NA; i++) {
    const a = (i / NA) * Math.PI * 2;
    const jag = broken ? (0.9 * noise.noise(Math.cos(a) * 1.3 + o, Math.sin(a) * 1.3) + 0.35 * noise.noise(Math.cos(a) * 4 + o, Math.sin(a) * 4)) * rough : 0;
    const y = (j / NY) * height + (j / NY) ** 4 * jag;
    const t = y / full;
    const R = r * (1 - 0.17 * t - 0.03 * Math.sin(t * 3.1)) * (1 - 0.075 * Math.pow(Math.abs(Math.sin((a * flutes) / 2)), 0.8));
    pos.push(Math.cos(a) * R, y, Math.sin(a) * R);
  }
  for (let j = 0; j < NY; j++) for (let i = 0; i < NA; i++) {
    const a = j * (NA + 1) + i, b = a + NA + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  if (broken) {
    const c = pos.length / 3;
    pos.push(0, height - 0.15, 0);
    const top = NY * (NA + 1);
    for (let i = 0; i < NA; i++) idx.push(c, top + i + 1, top + i);
  }
  return stoneGeometry(pos, idx, color, 2);
}

// The head of a colossal statue: calm, eyes closed, hair in waves under a plain circlet. About two
// units tall, facing +Z, standing on its neck at the origin's height.
function colossusHead(color) {
  const NU = 168, NV = 132;
  const pos = [], idx = [];
  const G = (d, s) => Math.exp(-((d / s) ** 2));
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
    const el = lerp(-Math.PI / 2, Math.PI / 2, j / NV);
    const az = lerp(-Math.PI, Math.PI, i / NU);
    let x = Math.sin(az) * Math.cos(el), y = Math.sin(el), z = Math.cos(az) * Math.cos(el);
    const jaw = smoothstep(0.1, -0.95, y);
    let X = x * 0.74 * (1 - 0.3 * jaw), Y = y * 1.04, Z = z * (z > 0 ? 0.84 - 0.02 * jaw : 0.92 - 0.25 * jaw);
    const ax = Math.abs(X);
    const front = smoothstep(0.1, 0.5, z);
    // the plane of the face is flatter than a ball
    Z -= front * 0.1 * smoothstep(0.35, 0.0, ax) * smoothstep(0.75, 0.3, Math.abs(Y));
    let d = 0;
    d += 0.075 * G(Y - 0.2 - 0.05 * Math.cos(ax * 6), 0.065) * G(ax - 0.27, 0.2); // brow
    d -= 0.115 * G(ax - 0.27, 0.13) * G(Y - 0.075, 0.085); // socket
    d += 0.085 * G(ax - 0.27, 0.105) * G(Y - 0.065, 0.058); // closed lid
    d -= 0.03 * G(ax - 0.27, 0.12) * G(Y - 0.018 - 0.12 * (ax - 0.27) ** 2 * 8, 0.013); // where the lids meet
    const nose = clamp((0.2 - Y) / 0.46, 0, 1);
    d += (0.06 + 0.19 * nose) * smoothstep(0.24, 0.12, Y) * smoothstep(-0.3, -0.235, Y) * G(ax, 0.055 + 0.035 * nose);
    d += 0.05 * G(ax - 0.095, 0.04) * G(Y + 0.225, 0.045); // nostrils
    d += 0.035 * G(ax - 0.4, 0.17) * G(Y + 0.12, 0.17); // cheeks
    d -= 0.03 * G(ax - 0.27, 0.08) * G(Y + 0.36, 0.14);
    d += 0.062 * G(ax, 0.16) * G(Y + 0.425 + 0.02 * G(ax, 0.03) - 0.05 * ax, 0.034); // upper lip
    d += 0.072 * G(ax, 0.13) * G(Y + 0.515, 0.042); // lower lip
    d -= 0.045 * G(ax, 0.2) * G(Y + 0.468 - 0.06 * ax, 0.014);
    d -= 0.035 * G(ax, 0.13) * G(Y + 0.6, 0.035);
    d += 0.1 * G(ax, 0.17) * G(Y + 0.76, 0.12); // chin
    Z += d * front;
    // hair: swept back in ropes from a centre parting
    const line = 0.5 + 0.12 * Math.cos(Math.min(ax * 3.2, 3.1)) - 1.35 * smoothstep(0.48, 0.74, ax);
    const hair = Math.max(smoothstep(line - 0.02, line + 0.07, Y), smoothstep(0.12, -0.12, z)) * smoothstep(-0.98, -0.7, Y);
    if (hair > 0) {
      const flow = Math.atan2(ax + 0.02, Y + 0.35) * 13 + 1.1 * Math.sin(z * 5 + Y * 3);
      const rope = 0.5 + 0.5 * Math.sin(flow);
      const k = 1 + hair * (0.075 + 0.075 * Math.pow(rope, 0.7) + 0.02 * Math.sin(flow * 3 + z * 9));
      X *= k; Y *= 1 + (k - 1) * 0.8; Z *= k;
    }
    // the circlet
    const band = Y - 0.63 + 0.16 * z;
    if (Math.abs(band) < 0.09) {
      const k = 1 + 0.06 * smoothstep(0.075, 0.05, Math.abs(band));
      X *= k; Z *= k;
    }
    pos.push(X, Y, Z);
  }
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
    const a = j * (NU + 1) + i, b = a + NU + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const head = stoneGeometry(pos, idx, color, 3);
  // neck, broken off
  const np = [], ni = [];
  for (let j = 0; j <= 8; j++) for (let i = 0; i <= 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const y = -0.72 - (j / 8) * (0.62 + 0.12 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 7));
    const r = 0.4 + 0.07 * (j / 8) ** 2;
    np.push(Math.cos(a) * r, y, Math.sin(a) * r * 1.05 - 0.12);
  }
  for (let j = 0; j < 8; j++) for (let i = 0; i < 28; i++) {
    const a = j * 29 + i, b = a + 29;
    ni.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const c = np.length / 3;
  np.push(0, -1.25, -0.12);
  for (let i = 0; i < 28; i++) ni.push(c, 8 * 29 + i, 8 * 29 + i + 1);
  return mergeGeometries([head, stoneGeometry(np, ni, color, 3)]);
}

// An open hand reaching up out of the sand, palm towards +Z, about two units tall.
function colossusHand(color) {
  const parts = [];
  const tube = (pts, radii, flat = 1) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    const NS = 18, NA = 14;
    const pos = [], idx = [];
    for (let i = 0; i <= NS; i++) {
      const t = i / NS;
      const p = curve.getPointAt(t), T = curve.getTangentAt(t);
      const S = new THREE.Vector3(1, 0, 0).addScaledVector(T, -T.x).normalize(), B = new THREE.Vector3().crossVectors(T, S);
      const f = t * (radii.length - 1), k = Math.min(Math.floor(f), radii.length - 2);
      let r = lerp(radii[k], radii[k + 1], smoothstep(0, 1, f - k));
      if (t > 0.86) r *= Math.sqrt(Math.max(1 - ((t - 0.86) / 0.14) ** 2, 0.0004));
      for (let j = 0; j <= NA; j++) {
        const a = (j / NA) * Math.PI * 2;
        const v = p.clone().addScaledVector(S, Math.cos(a) * r).addScaledVector(B, Math.sin(a) * r * flat);
        pos.push(v.x, v.y, v.z);
      }
    }
    for (let i = 0; i < NS; i++) for (let j = 0; j < NA; j++) {
      const a = i * (NA + 1) + j, b = a + NA + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
    parts.push(stoneGeometry(pos, idx, color, 3));
  };
  tube([[0.02, -0.9, -0.05], [0, -0.3, 0], [0, 0.1, 0]], [0.27, 0.23, 0.26, 0.3], 0.8); // wrist
  tube([[0, -0.1, 0], [0, 0.35, -0.02], [0, 0.78, 0.0]], [0.26, 0.42, 0.45, 0.42], 0.42); // palm
  tube([[-0.3, 0.6, 0], [-0.34, 1.0, 0.04], [-0.37, 1.28, 0.17], [-0.36, 1.42, 0.34]], [0.12, 0.115, 0.1, 0.085]);
  tube([[-0.1, 0.66, 0], [-0.11, 1.14, 0.02], [-0.12, 1.5, 0.14], [-0.12, 1.68, 0.32]], [0.125, 0.12, 0.105, 0.09]);
  tube([[0.11, 0.66, 0], [0.13, 1.1, 0.03], [0.15, 1.42, 0.18], [0.15, 1.56, 0.38]], [0.12, 0.115, 0.1, 0.085]);
  tube([[0.29, 0.58, 0], [0.34, 0.92, 0.05], [0.38, 1.14, 0.2], [0.38, 1.22, 0.36]], [0.105, 0.1, 0.085, 0.07]);
  tube([[-0.26, 0.12, 0.05], [-0.5, 0.4, 0.14], [-0.62, 0.66, 0.26], [-0.62, 0.86, 0.34]], [0.17, 0.14, 0.115, 0.09]);
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------------------------------------
// Living things

function mantaGeometry() {
  // left and right halves of one sheet: u out along the wing, v from nose to tail
  const pos = [], idx = [], up = [];
  const NU = 22, NV = 14;
  for (const side of [1, -1]) for (const s of [-1, 1]) {
    const o = pos.length / 3;
    for (let i = 0; i <= NU; i++) for (let j = 0; j <= NV; j++) {
      const u = i / NU, v = j / NV;
      const lead = 0.42 - 0.1 * Math.sin(u * 3.1) + 0.0 * u - 0.62 * u ** 1.6;
      const trail = -0.42 - 0.1 * (1 - u) ** 3 + 0.34 * Math.sin(Math.min(u * 1.9, 1.57)) - 0.52 * u ** 3;
      const z = lerp(lead, Math.min(trail, lead), v);
      const thick = 0.115 * (1 - u) ** 1.7 * Math.pow(Math.max(Math.sin(Math.PI * Math.pow(v, 0.75)), 0), 0.8) + 0.004 * (1 - u);
      pos.push(s * u, side * thick, z);
      up.push(side, u);
    }
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
      const a = o + i * (NV + 1) + j, b = a + NV + 1;
      if (side * s > 0) idx.push(a, b, a + 1, b, b + 1, a + 1);
      else idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  // horns that curl in front of the mouth, and a whip of a tail
  const lobes = [];
  for (const s of [-1, 1]) lobes.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(s * 0.16, 0, 0.36), new THREE.Vector3(s * 0.17, -0.01, 0.48), new THREE.Vector3(s * 0.12, -0.05, 0.58)]), 6, 0.026, 6));
  const tail = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, -0.48), new THREE.Vector3(0, 0.01, -0.9), new THREE.Vector3(0, 0.0, -1.35)]), 10, 0.011, 4);
  const main = new THREE.BufferGeometry();
  main.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  main.setAttribute('aUp', new THREE.Float32BufferAttribute(up, 2));
  main.setIndex(idx);
  main.computeVertexNormals();
  const extra = [...lobes, tail].map((g) => {
    g.deleteAttribute('uv');
    g.setAttribute('aUp', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2).fill(0), 2));
    return g;
  });
  return mergeGeometries([main, ...extra]);
}

function minnowGeometry() {
  const body = new THREE.SphereGeometry(0.5, 8, 6);
  body.scale(0.2, 0.42, 1);
  const tail = new THREE.ConeGeometry(0.26, 0.36, 4, 1);
  tail.rotateX(Math.PI / 2);
  tail.scale(0.12, 1, 1);
  tail.translate(0, 0, -0.62);
  const parts = [body, tail].map((g) => (g.deleteAttribute('uv'), g.index ? g.toNonIndexed() : g));
  return mergeGeometries(parts);
}

export default {
  id: 'drowned-city',
  title: 'Drowned City',
  subtitle: 'Sunlight rippling over marble streets beneath the sea',
  swatch: ['#1a9ab0', '#f4ead8'],
  seed: 8,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['noon', 'gold', 'dusk', 'moon'])];
    const lite = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const sunDir = sunDirection(...M.sun);
    const ox = rng.range(0, 900);
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: 1.5, sunDir, sunColor: [M.sunCol[0], 1], glow: [0.5, 5, 0, 1], horizonGlow: 0,
      fog: { density: M.density, falloff: 0.004, base: 0, tint: [M.fog[0], M.fog[1]], noise: [0.18, 0.03, 0.4, 0.2] },
      clouds: { cover: 0 }, stars: 0,
    });
    const marble = lin(M.marble, 0.9), warm = mix3(marble, lin('#d8a878'), 0.35), cool = mix3(marble, lin('#8a98a0'), 0.35);

    // ---- the city, all in one mesh
    const B = builder();
    const carved = [];
    const ledges = []; // where weed takes hold: [x0, x1, y, z0, z1]
    const place = (g, x, y, z, { ry = 0, rx = 0, rz = 0, k = 1 } = {}) => {
      g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(k, k, k)));
      carved.push(g);
    };
    // a column with its foot and, when whole, its head: a ring of plain leaves under a square slab
    const column = (x, y, z, { full = 10, height = full, r = 0.82, color = marble, fine = true } = {}) => {
      B.at(x, y, z, 0);
      B.box(0, 0.16, 0, r * 2.75, 0.32, r * 2.75, color, 0);
      B.lathe(0, 0.32, 0, [[r * 1.3, 0], [r * 1.38, 0.1], [r * 1.3, 0.22], [r * 1.1, 0.28], [r * 1.16, 0.4], [r * 1.02, 0.5]], 20, color, 0);
      place(shaft({ rng, noise, r, full: full - 1.7, height: height === full ? full - 1.7 : height, color, flutes: fine ? 16 : 10 }), x, y + 0.8, z, { ry: rng.range(0, 6) });
      if (height !== full) return;
      const h = full - 0.9;
      B.at(x, y, z, 0);
      B.lathe(0, h, 0, [[r * 0.8, 0], [r * 0.92, 0.06], [r * 0.82, 0.13], [r * 0.9, 0.3], [r * 1.28, 0.58], [r * 1.34, 0.62]], 20, color, 0);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const w = r * 0.27;
        const at = (R, yy, side) => [c * R - s * side, h + yy, s * R + c * side];
        B.quad(at(r * 0.92, 0.1, w), at(r * 0.92, 0.1, -w), at(r * 1.24, 0.46, -w * 0.8), at(r * 1.24, 0.46, w * 0.8), color, 0);
        B.quad(at(r * 1.24, 0.46, w * 0.8), at(r * 1.24, 0.46, -w * 0.8), at(r * 1.42, 0.42, -w * 0.1), at(r * 1.42, 0.42, w * 0.1), color, 0);
      }
      B.box(0, full - 0.14, 0, r * 2.75, 0.28, r * 2.75, color, 0);
    };
    // a beam lying on the columns between z0 and z1, in three stepped faces with a cornice
    const beam = (x, y, z0, z1, w = 2.1) => {
      B.home();
      const zc = (z0 + z1) / 2, L = Math.abs(z1 - z0);
      B.box(x, y + 0.45, zc, w * 0.92, 0.9, L, marble, 1);
      B.box(x, y + 1.35, zc, w * 0.84, 0.9, L, warm, 0);
      for (let z = Math.min(z0, z1) + 0.7; z < Math.max(z0, z1) - 0.3; z += 1.3) for (const s of [-1, 1]) B.box(x + s * w * 0.44, y + 1.35, z, 0.14, 0.78, 0.55, marble, 0);
      B.box(x, y + 1.98, zc, w * 1.28, 0.36, L + 0.3, marble, 0);
      ledges.push([x - w * 0.6, x + w * 0.6, y + 2.16, Math.min(z0, z1), Math.max(z0, z1)]);
    };
    // a wall pierced by one round arch, facing along x (turned = true) or z
    const archWall = (cx, y, cz, span, spring, top, depth, turned, color = marble, pier = 1.0) => {
      B.at(cx, y, cz, turned ? Math.PI / 2 : 0);
      const R = span / 2, N = 14, d = depth / 2, W = R + pier;
      for (const s of [-1, 1]) {
        B.box(s * (R + pier / 2), spring / 2, 0, pier, spring, depth, color, 1);
        B.box(s * (R + pier / 2), spring + 0.12, 0, pier * 1.22, 0.3, depth * 1.12, color, 0);
      }
      for (let i = 0; i < N; i++) {
        const a0 = Math.PI * (1 - i / N), a1 = Math.PI * (1 - (i + 1) / N);
        const p = (a, r) => [Math.cos(a) * r, spring + Math.sin(a) * r];
        const [x0, y0] = p(a0, R), [x1, y1] = p(a1, R);
        const [u0, v0] = p(a0, R + 0.62), [u1, v1] = p(a1, R + 0.62);
        const tone = i % 2 ? color : warm;
        for (const s of [1, -1]) {
          const q = (a, b, c, e, col, k) => (s > 0 ? B.quad(a, b, c, e, col, k) : B.quad(b, a, e, c, col, k));
          // ring of wedge stones standing a little proud, then the wall above it
          q([x0, y0, s * (d + 0.09)], [x1, y1, s * (d + 0.09)], [u1, v1, s * (d + 0.09)], [u0, v0, s * (d + 0.09)], tone, 0);
          const X0 = i === 0 ? -W : u0, X1 = i === N - 1 ? W : u1;
          q([X0, i === 0 ? spring : v0, s * d], [X1, i === N - 1 ? spring : v1, s * d], [X1, top, s * d], [X0, top, s * d], color, 1);
        }
        B.quad([x1, y1, d + 0.09], [x0, y0, d + 0.09], [x0, y0, -d - 0.09], [x1, y1, -d - 0.09], tone, 0);
      }
      B.quad([-W, spring, -d], [-W, spring, d], [-W, top, d], [-W, top, -d], color, 1);
      B.quad([W, spring, d], [W, spring, -d], [W, top, -d], [W, top, d], color, 1);
      B.box(0, top + 0.18, 0, W * 2 + 0.3, 0.36, depth * 1.25, color, 0);
      const e = turned ? [cx - depth * 0.6, cx + depth * 0.6, y + top + 0.36, cz - W, cz + W] : [cx - W, cx + W, y + top + 0.36, cz - depth * 0.6, cz + depth * 0.6];
      ledges.push(e);
    };

    // left: the colonnade, thinned out by whatever drowned it
    const LX = -10.2, FULL = 10.5;
    const heights = [1, 0.32, 1, 1, 1, 0.62, 0.18, 1, 1, 1, 1];
    heights.forEach((h, i) => {
      const z = 4 - i * 6;
      column(LX, 0.7, z, { full: FULL, height: h === 1 ? FULL : FULL * h, fine: i < 7 });
    });
    B.home();
    for (let s = 0; s < 2; s++) B.box(LX + 0.6 - s * 0.6, 0.175 + s * 0.35, -26, 5.4 - s * 1.2, 0.35, 70 - s, s ? marble : cool, 1);
    beam(LX, 0.7 + FULL, -7.2, -21);
    beam(LX, 0.7 + FULL, -37.2, -57);
    // a stretch of the beam has come down and leans on the pavement
    B.at(-6.6, 1.35, -29.5, 0.5, 0.1, -0.42);
    B.box(0, 0, 0, 1.9, 0.95, 5.2, marble, 0);
    B.box(0, 0.75, 0, 2.3, 0.4, 5.3, warm, 0);

    // right: the arcade, with half an upper storey
    const RX = 10.6;
    for (let i = 0; i < 8; i++) {
      const z = 1.5 - i * 8;
      if (i === 1) continue; // fallen in: this is where the statue lies
      archWall(RX, 0.35, z, 5.6, 5.0, 9.4, 1.9, true, i % 3 === 1 ? warm : marble, 1.2);
      if (i > 2 && i !== 5) for (const o of [-2.0, 2.0]) archWall(RX, 10.1, z + o, 2.3, 2.5, 4.6, 1.5, true, marble, 0.85);
    }
    B.home();
    B.box(RX + 0.4, 0.175, -26, 5.2, 0.35, 66, cool, 1);
    B.box(RX, 1.2, -3.4, 1.9, 1.7, 1.3, marble, 1);
    B.box(RX, 1.7, -9.6, 1.9, 2.7, 1.2, marble, 1);

    // tumbled drums and blocks
    const litter = lite ? 26 : 44;
    for (let i = 0; i < litter; i++) {
      const s = rng.sign();
      const z = rng.range(-58, 5);
      const x = s * (i % 3 ? rng.range(6.6, 9) : rng.range(12.5, 20));
      if (s > 0 && z > -14 && z < 1 && x < 10) continue;
      if (i % 2) {
        const r = rng.range(0.55, 0.82);
        place(shaft({ rng, noise, r, full: 12, height: rng.range(0.9, 2.2), color: marble, flutes: 16, rough: 0.25 }), x, r * 0.75, z, { ry: rng.range(0, 6), rx: Math.PI / 2 + rng.range(-0.12, 0.12) });
      } else {
        B.at(x, rng.range(0.1, 0.45), z, rng.range(0, 6), rng.range(-0.35, 0.35), rng.range(-0.35, 0.35));
        B.box(0, 0, 0, rng.range(0.7, 1.9), rng.range(0.5, 1.0), rng.range(0.6, 1.5), rng.pick([marble, warm, cool]), 0);
      }
    }

    // the round temple at the head of the avenue
    B.at(0, 0, TEMPLE.z, 0);
    const steps = 9;
    for (let s = 0; s < steps; s++) {
      const r = TEMPLE.r + 1.6 + (steps - 1 - s) * 0.85, y = (s * TEMPLE.y) / steps, h = TEMPLE.y / steps;
      B.lathe(0, y, 0, [[r, 0], [r, h], [r - 0.95, h]], 56, s % 2 ? marble : mix3(marble, cool, 0.5), 0);
    }
    B.lathe(0, TEMPLE.y, 0, [[TEMPLE.r + 1.7, 0], [0.01, 0.0]], 56, warm, 0);
    const TH = 11.5;
    for (let i = 0; i < 14; i++) {
      const a = ((i + 0.5) / 14) * Math.PI * 2;
      column(Math.sin(a) * (TEMPLE.r - 1.2), TEMPLE.y, TEMPLE.z + Math.cos(a) * (TEMPLE.r - 1.2), { full: TH, height: i === 9 ? 5 : TH, r: 0.88, fine: false });
    }
    B.at(0, TEMPLE.y + TH, TEMPLE.z, 0);
    {
      const R = TEMPLE.r - 1.2;
      B.lathe(0, 0, 0, [[R - 1.0, 0], [R + 1.0, 0], [R + 1.0, 0.9], [R + 1.12, 0.95], [R + 1.12, 1.7], [R + 1.6, 1.85], [R + 1.6, 2.25], [R + 0.9, 2.3], [R + 0.9, 2.9], [R + 0.4, 2.95]], 64, marble, 0);
      B.lathe(0, 0, 0, [[R - 1.0, 2.9], [R - 1.0, 0]], 64, warm, 0);
      // the dome, part of it fallen in, with ribs outside
      const dome = [], inner = [];
      for (let i = 0; i <= 12; i++) {
        const a = (i / 12) * 1.34;
        dome.push([Math.cos(a) * (R + 0.4), 2.95 + Math.sin(a) * (R - 1.6)]);
        inner.push([Math.cos(a) * (R - 0.15), 2.95 + Math.sin(a) * (R - 2.1)]);
      }
      const from = 2.05, sweep = Math.PI * 2 - 1.25;
      B.lathe(0, 0, 0, dome, 56, mix3(marble, lin('#6fb0a4'), 0.35), 1, 0, sweep, from);
      B.lathe(0, 0, 0, inner.reverse(), 56, warm, 1, 0, sweep, from);
      for (let i = 0; i <= 16; i++) {
        const a = from + (sweep * i) / 16;
        B.rod(dome.slice(0, 12).map(([r, y]) => [Math.cos(a) * (r + 0.06), y, -Math.sin(a) * (r + 0.06)]), 0.2, marble, 0, 0, 5);
      }
      B.lathe(0, 0, 0, [[2.9, 0], [3.2, 0.2], [3.2, 0.8], [2.6, 0.9]].map(([r, y]) => [r, y + 2.95 + Math.sin(1.34) * (R - 1.6)]), 32, marble, 0, 0, sweep, from);
    }
    // an altar with a stone globe stands where the light comes in
    B.at(0, TEMPLE.y, TEMPLE.z, 0);
    B.lathe(0, 0, 0, [[2.6, 0], [2.6, 0.5], [1.9, 0.55], [1.5, 1.2], [1.4, 2.4], [1.9, 3.0], [1.95, 3.3], [0.9, 3.4]], 32, marble, 0);
    B.lathe(0, 3.3, 0, Array.from({ length: 13 }, (_, i) => [Math.max(Math.sin((i / 12) * Math.PI) * 1.75, 0.02), 1.7 - Math.cos((i / 12) * Math.PI) * 1.75]), 28, warm, 0, M.night ? 0.22 : 0);
    // pedestals with bowls flank the foot of the stairs
    for (const s of [-1, 1]) {
      B.at(s * 6.4, 0, -51.5, 0);
      B.box(0, 1.5, 0, 2.2, 3.0, 2.2, marble, 1);
      B.box(0, 3.1, 0, 2.7, 0.3, 2.7, warm, 0);
      B.lathe(0, 3.25, 0, [[0.5, 0], [0.38, 0.45], [0.9, 0.8], [1.35, 1.35], [1.45, 1.7], [1.2, 1.7], [0.8, 1.2], [0.02, 1.1]], 24, marble, 0);
      ledges.push([s * 6.4 - 0.7, s * 6.4 + 0.7, 4.5, -52.2, -50.8]);
    }

    // the rest of the city, going blue with distance
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const x = s * rng.range(24, 32) + s * (i % 2) * 14, z = 0 - i * 14 + rng.range(-3, 3);
        const w = rng.range(8, 13), d = rng.range(8, 12), h = rng.range(5, 12);
        B.at(x, 0, z, rng.range(-0.12, 0.12));
        B.box(0, h / 2, 0, w, h, d, i % 2 ? marble : warm, 1);
        B.box(0, h + 0.2, 0, w + 0.9, 0.5, d + 0.9, marble, 0);
        if (i % 2) {
          // a low gable
          const a = [-w / 2 - 0.4, h + 0.45, d / 2 + 0.4], b = [w / 2 + 0.4, h + 0.45, d / 2 + 0.4], t = [0, h + 0.45 + w * 0.22, d / 2 + 0.4];
          const a2 = [a[0], a[1], -a[2]], b2 = [b[0], b[1], -b[2]], t2 = [0, t[1], -t[2]];
          B.quad(a, b, t, t, marble, 0); B.quad(b2, a2, t2, t2, marble, 0);
          B.quad(b, b2, t2, t, cool, 0); B.quad(a2, a, t, t2, cool, 0);
        } else {
          B.box(0, h + 2.6, 0, w * 0.6, 4.8, d * 0.6, marble, 1);
          B.box(0, h + 5.2, 0, w * 0.7, 0.4, d * 0.7, marble, 0);
        }
        // dark doorways and windows
        for (let k = -1; k <= 1; k++) B.box(k * w * 0.28, h * 0.45, d / 2 + 0.01, w * 0.12, h * 0.42, 0.06, [0.05, 0.08, 0.1], 0);
      }
    }
    // an aqueduct strides across behind everything
    for (let i = -7; i <= 7; i++) {
      if (i === 3 || i === 4) continue;
      archWall(i * 11.5, 0, -116, 8.4, 13, 19.2, 3.4, false, marble, 1.55);
    }

    // the fallen colossus: head on its side in the gap of the arcade, and a hand across the way
    const head = colossusHead(mix3(marble, warm, 0.45).map((c) => c * 0.8));
    place(head, 6.5, 2.05, -7.0, { ry: -0.5, rx: -0.2, rz: -0.52, k: 2.55 });
    place(colossusHand(mix3(marble, warm, 0.45).map((c) => c * 0.8)), -6.4, 0.75, -11.5, { ry: 0.75, rx: -0.2, rz: 0.22, k: 1.75 });

    const cityGeo = mergeGeometries([B.geometry(), ...carved]);
    carved.forEach((g) => g.dispose());
    {
      // You always look down the avenue, so draw the nearest stones first: what they hide costs nothing.
      const p = cityGeo.attributes.position.array, n = p.length / 9;
      const depth = new Float32Array(n), order = new Uint32Array(n), idx = new Uint32Array(n * 3);
      for (let i = 0; i < n; i++) { depth[i] = -(p[i * 9 + 2] + p[i * 9 + 5] + p[i * 9 + 8]); order[i] = i; }
      order.sort((a, b) => depth[a] - depth[b]);
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) idx[i * 3 + k] = order[i] * 3 + k;
      cityGeo.setIndex(new THREE.BufferAttribute(idx, 1));
    }

    // ---- the sun's own view of it, taken once
    const half = 62;
    const eye = new THREE.OrthographicCamera(-half, half, half, -half, 1, 260);
    const mid = new THREE.Vector3(2, 4, -36);
    eye.position.copy(mid).addScaledVector(sunDir, 130);
    eye.lookAt(mid);
    eye.updateMatrixWorld();
    const mapSize = lite ? 1536 : 2560;
    const map = new THREE.WebGLRenderTarget(mapSize, mapSize, { depthBuffer: true });
    map.depthTexture = new THREE.DepthTexture(mapSize, mapSize, THREE.UnsignedIntType);
    map.depthTexture.minFilter = map.depthTexture.magFilter = THREE.NearestFilter;
    {
      const dark = new THREE.Scene();
      const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      dark.add(new THREE.Mesh(cityGeo, mat));
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(dark, eye);
      renderer.setRenderTarget(before);
      mat.dispose();
    }
    // let it go together with the scene
    const keeper = new THREE.Object3D();
    keeper.dispose = () => { map.depthTexture.dispose(); map.dispose(); };
    scene.add(keeper);

    const manta = [new THREE.Vector4(0, 0, 0, 4), new THREE.Vector4(0, 0, 0, 2.4)];
    const mantaY = new THREE.Vector4(12, 9, 0, 0);
    const lamps = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 0));
    if (M.night) {
      lamps[0].set(0, TEMPLE.y + 6, TEMPLE.z, 4);
      lamps[1].set(-6.4, 5.4, -51.5, 2.2);
      lamps[2].set(6.4, 5.4, -51.5, 2.2);
      lamps[3].set(3.4, 1.0, -4.2, 0.9);
    }
    const shared = {
      ...atmo.uniforms,
      uSunCol: { value: rgb(M.sunCol) }, uAmb: { value: rgb(M.amb) }, uBounce: { value: rgb(M.bounce) },
      uManta: { value: manta }, uMantaY: { value: mantaY }, uLook: { value: new THREE.Vector4(M.caustic, M.night ?? 0, 0, 0) }, uLamp: { value: lamps },
      uShadow: { value: map.depthTexture }, uShadowM: { value: new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse) },
      uMarble: { value: new THREE.Color(...marble) }, uSand: { value: new THREE.Color(...lin(M.sand, 0.85)) },
    };
    const solid = (name, vertexShader, fragmentShader, opts = {}) => new THREE.ShaderMaterial({ name, uniforms: shared, vertexShader, fragmentShader, defines: { SHADED: 1 }, ...opts });
    const city = new THREE.Mesh(cityGeo, solid('DrownedMarble', MARBLE_VERT, MARBLE_FRAG, { side: THREE.DoubleSide }));
    city.frustumCulled = false;
    scene.add(city);

    // ---- the floor: paving, and the sand that is slowly taking it
    const sandAt = (x, z) => {
      const edge = smoothstep(4.2, 9.5, Math.abs(x) + 1.5 * noise.noise(z / 9 + ox, x / 14));
      const drift = fbm2(noise, x / 11 + ox, z / 15, 3);
      let h = -0.3 + 0.62 * edge + 0.5 * drift;
      h += 0.75 * Math.exp(-(((x - 6.6) / 3.6) ** 2) - ((z + 7) / 3.8) ** 2); // banked against the head
      h += 0.6 * Math.exp(-(((x + 6.4) / 1.8) ** 2) - ((z + 11.5) / 1.8) ** 2);
      h -= 0.55 * Math.exp(-((x / 4.8) ** 2) - ((z + 15) / 5.4) ** 2); // the mosaic is nearly clean
      const out = smoothstep(16, 40, Math.abs(x));
      return h + out * (1.2 + 1.8 * fbm2(noise, x / 40, z / 40 + ox, 3));
    };
    const floorY = (x, z) => Math.max(sandAt(x, z), 0);
    {
      const NX = 150, NZ = 170;
      const pos = [], inf = [], idx = [];
      for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) {
        const u = (i / NX) * 2 - 1;
        const x = Math.sign(u) * (Math.abs(u) * 22 + Math.abs(u) ** 4 * 130), z = lerp(26, -190, Math.pow(j / NZ, 1.35));
        const s = sandAt(x, z);
        pos.push(x, Math.max(s, 0), z);
        // darker where things stand close
        const by = Math.min(Math.abs(Math.abs(x) - 8.2), 3) / 3;
        const byHead = clamp(Math.hypot((x - 6.4) / 1.2, z + 7.1) / 3.2, 0, 1);
        inf.push(s, 0.72 + 0.28 * by * smoothstep(0.55, 1, byHead) + 0.0);
      }
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
        const a = j * (NX + 1) + i, b = a + NX + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, solid('DrownedFloor', MARBLE_VERT, FLOOR_FRAG, { side: THREE.DoubleSide }));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ---- weed on every ledge and along the foot of the walls
    const [wd, wl] = M.weed.map((c) => lin(c));
    const spots = [];
    const blade = (x, y, z, h, w) => spots.push({ x, y, z, seed: rng.next(), lx: rng.range(-0.25, 0.25), lz: rng.range(-0.25, 0.25), h, w, c: mix3(mix3(wd, wl, rng.range(0.25, 1)), lin('#b4683c'), rng.next() < 0.12 ? 0.6 : 0) });
    const tufts = lite ? 0.55 : 1;
    for (const [x0, x1, y, z0, z1] of ledges) {
      const area = Math.max((x1 - x0) * (z1 - z0), 1);
      const n = Math.floor(clamp(area * 3.4, 12, 110) * tufts * (z1 < -90 ? 0.35 : 1));
      for (let i = 0; i < n; i++) {
        const x = rng.range(x0, x1), z = rng.range(z0, z1);
        if (noise.noise(x / 2.3 + ox, z / 2.3) < -0.1) continue;
        for (let k = 0; k < 3; k++) blade(x + rng.range(-0.15, 0.15), y - 0.05, z + rng.range(-0.15, 0.15), rng.range(0.8, 2.9), rng.range(0.05, 0.12));
      }
    }
    for (let i = 0; i < 5200 * tufts; i++) {
      const s = rng.sign();
      const z = rng.range(-70, 10), x = s * (rng.next() < 0.6 ? rng.range(6.4, 9) : rng.range(12.5, 26));
      if (noise.noise(x / 3.5 + ox, z / 4.5) < 0.12 || (s > 0 && x < 9.5 && Math.abs(z + 7) < 3.6)) continue;
      blade(x, floorY(x, z) - 0.05, z, rng.range(0.6, 1.9), rng.range(0.04, 0.085));
    }
    const weed = createStalks({ atmo, spots, kind: 'grass', foot: wd.map((c) => c * 0.75), sun: lin(M.sunCol[0], M.sunCol[1] * 0.75), sky: lin(M.amb[0], M.amb[1] * 1.7), segments: 5, gust: [0.85, 0.35, 0.75, 0.13], glow: 0.7, facing: 0.7 });
    scene.add(weed.object);
    addUpdater(weed.update);

    // soft corals: the only strong colour in the city
    const coralLight = { sunDir, sun: lin(M.sunCol[0], M.sunCol[1] * 0.5), sky: lin(M.amb[0], M.amb[1] * 1.2), ground: lin(M.bounce[0], M.bounce[1]) };
    [['#7a1c4e', '#ff6a8c', '#ffd0d8'], ['#8a3208', '#ff8a34', '#ffd8a0'], ['#3c2a86', '#9a7cff', '#e0d4ff']].forEach(([d, l, t], k) => {
      const geo = leafyShrub({ rng, light: coralLight, dark: lin(d), leaf: lin(l, 0.85), tip: lin(t, 0.9), puffs: 6, spread: 0.27, size: [0.14, 0.23], cards: 90, cardSize: 0.19, tall: 0.4, density: 5 });
      const base = withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount: 0.06, speed: 0.9, height: 1, axis: [1, 0.3], key: `drowned-soft${k}` });
      const at = [];
      for (let i = 0; i < 400 && at.length < (lite ? 22 : 40); i++) {
        if (rng.next() < 0.3 && ledges.length) {
          const [x0, x1, y, z0, z1] = rng.pick(ledges);
          if (z0 < -90) continue;
          at.push({ x: rng.range(x0, x1), y: y - 0.1, z: rng.range(z0, z1), k: rng.range(1.0, 1.9), yaw: rng.range(-0.5, 0.5) });
        } else {
          const s = rng.sign(), z = rng.range(-56, 4), x = s * rng.range(6.6, 8.9);
          if (s > 0 && Math.abs(z + 7) < 4.4 && x < 8.4) continue;
          if (noise.noise(x / 4 + k * 9, z / 6 + ox) < 0.05) continue;
          at.push({ x, y: floorY(x, z) - 0.08, z, k: rng.range(1.0, 2.5), yaw: rng.range(-0.5, 0.5) });
        }
      }
      scene.add(plant(geo, foliageMaterial(atmo, { shape: 'blossom', cells: 4, base }), at, floorY, { rng }));
    });

    // ---- the surface overhead
    {
      const mat = new THREE.ShaderMaterial({
        name: 'DrownedSurface',
        uniforms: { ...atmo.uniforms, uWindow: { value: rgb([M.zenith[0], M.zenith[1] * 1.45]) }, uDeep: { value: rgb([M.fog[0], 0.75]) } },
        vertexShader: /* glsl */ `
          varying vec3 vW; varying vec3 vView;
          void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vec4 mv = viewMatrix * w; vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
          uniform vec3 uWindow; uniform vec3 uDeep;
          varying vec3 vW; varying vec3 vView;
          void main() {
            vec3 rd = normalize(vW - cameraPosition);
            float t = uTime;
            vec2 q = vW.xz * 0.13 + 0.7 * vec2(dsNoise(vW.xz * 0.06 + t * 0.05), dsNoise(vW.xz * 0.06 + 5.0));
            float n1 = dsNoise(q + vec2(t * 0.22, t * 0.09));
            float n2 = dsNoise(q * 2.7 + vec2(-t * 0.31, t * 0.24) + 7.0);
            float n3 = dsNoise(q * 6.1 + vec2(t * 0.4, -t * 0.3) + 17.0);
            float h = n1 * 0.55 + n2 * 0.3 + n3 * 0.15;
            float seam = pow(max(1.0 - abs(h * 2.0 - 1.0), 0.0), 7.0);
            float edge = 0.6 + (h - 0.5) * 0.3;
            float win = smoothstep(edge - 0.12, edge + 0.1, rd.y);
            vec3 su = normalize(vec3(uSunDir.x / 1.33, sqrt(max(0.05, 1.0 - dot(uSunDir.xz, uSunDir.xz) / 1.77)), uSunDir.z / 1.33));
            float sd = max(dot(rd, su), 0.0);
            vec3 sky = uWindow * (0.7 + 0.6 * h) + uSunColor * (pow(sd, 14.0) * 1.4 + pow(sd, 160.0) * 5.0) * (0.6 + 0.8 * h);
            vec3 col = mix(uDeep * (0.75 + 0.7 * h), sky, win) + uSunColor * seam * mix(0.28, 0.5, win);
            gl_FragColor = vec4(atmoFog(col, vView), 1.0);
          }`,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), mat);
      mesh.rotation.x = Math.PI / 2;
      mesh.position.set(0, TOP, -60);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // ---- shafts of sun, leaning the way the light does: one mesh of upright ribbons
    {
      const n = 17;
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1, 1, 1));
      const a = new Float32Array(n * 4), b = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const z = i === 0 ? TEMPLE.z + 1 : rng.range(-66, -8);
        const x = i === 0 ? 0.5 : i % 3 ? rng.range(-8, 7) : rng.sign() * rng.range(12, 30);
        a.set([x, i === 0 ? TEMPLE.y : 0, z, i === 0 ? 5.5 : rng.range(1.6, 4.6)], i * 4);
        b.set([rng.next(), i === 0 ? 1.6 : rng.range(0.5, 1)], i * 2);
      }
      g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
      g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 2));
      g.instanceCount = n;
      const axis = new THREE.Vector3(sunDir.x / 1.33, 0, sunDir.z / 1.33);
      axis.y = Math.sqrt(1 - axis.lengthSq());
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'DrownedShafts',
        uniforms: { ...atmo.uniforms, uAxis: { value: axis }, uGain: { value: M.shaft * 0.17 } },
        vertexShader: /* glsl */ `
          attribute vec4 aA; attribute vec2 aB;
          uniform vec3 uAxis;
          varying vec3 vS; varying vec2 vB; varying vec3 vP;
          void main() {
            float t = position.y + 0.5;
            vec3 foot = aA.xyz;
            vec3 p = foot + uAxis * t * (${TOP.toFixed(1)} - foot.y) / uAxis.y;
            vec3 side = cross(uAxis, cameraPosition - p);
            side /= max(length(side), 1e-3);
            vec3 w = p + side * position.x * aA.w * mix(1.35, 0.75, t);
            vec4 mv = viewMatrix * vec4(w, 1.0);
            vS = vec3(position.x * 2.0, t, length(mv.xyz));
            vB = aB; vP = w;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: NOISE_GLSL + /* glsl */ `
          uniform vec3 uSunColor; uniform float uTime; uniform float uFogDensity; uniform float uGain;
          varying vec3 vS; varying vec2 vB; varying vec3 vP;
          void main() {
            float x = 1.0 - vS.x * vS.x;
            float strands = 0.45 + 0.9 * dsNoise(vec2(vS.x * 3.5 + vB.x * 40.0, uTime * 0.22 + vB.x * 9.0)) * (0.6 + 0.8 * dsNoise(vec2(vS.x * 9.0 + vB.x * 80.0, uTime * 0.35)));
            float along = smoothstep(0.0, 0.3, vS.y) * (1.0 - smoothstep(0.86, 1.0, vS.y));
            float slow = 0.6 + 0.4 * sin(uTime * (0.2 + 0.2 * vB.x) + vB.x * 31.0);
            float fade = exp(-vS.z * uFogDensity * 0.7) * smoothstep(4.0, 16.0, vS.z);
            gl_FragColor = vec4(uSunColor * x * x * strands * along * slow * fade * uGain * vB.y, 1.0);
          }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }));
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      scene.add(mesh);
    }

    // ---- two mantas, the small one following the big one
    const mantaMat = new THREE.ShaderMaterial({
      name: 'Manta',
      uniforms: { ...shared, uAt: { value: null }, uTurn: { value: null } },
      vertexShader: NOISE_GLSL + /* glsl */ `
        attribute vec2 aUp;
        attribute vec4 aAt;   // where, half span
        attribute vec4 aHead; // turn, bank, stroke, climb
        varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vRest; varying float vTop;
        void main() {
          vRest = position; vTop = aUp.x;
          vec3 p = position, n = normal;
          float u = abs(p.x), s = sign(p.x);
          float ph = aHead.z - u * 1.5 + p.z * 0.7;
          float lift = sin(ph) * u * u * 0.52 + 0.08 * u;
          float slope = s * (sin(ph) * u * 1.04 - cos(ph) * u * u * 0.78 + 0.08);
          p.y += lift;
          p.x *= 1.0 - 0.14 * u * abs(sin(ph));
          n = normalize(vec3(n.x - slope * n.y, n.y, n.z) + vec3(0.0, 1e-4, 0.0));
          float b = aHead.y;
          p = vec3(p.x * cos(b) - p.y * sin(b), p.y * cos(b) + p.x * sin(b), p.z);
          n = vec3(n.x * cos(b) - n.y * sin(b), n.y * cos(b) + n.x * sin(b), n.z);
          p.y += p.z * aHead.w;
          float c = cos(aHead.x), q = sin(aHead.x);
          p = vec3(p.x * c + p.z * q, p.y, p.z * c - p.x * q);
          n = vec3(n.x * c + n.z * q, n.y, n.z * c - n.x * q);
          vN = n;
          vW = aAt.xyz + p * aAt.w;
          vec4 mv = viewMatrix * vec4(vW, 1.0);
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: SEA_GLSL + /* glsl */ `
        varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vRest; varying float vTop;
        void main() {
          vec3 n = vN / max(length(vN), 1e-4);
          vec3 p = vRest;
          float ax = abs(p.x);
          vec3 c = vec3(0.035, 0.05, 0.075) * (0.75 + 0.6 * dsNoise(p.xz * 9.0));
          // pale shoulders, a dusting of spots, and a white belly with dark tips
          float sh = (1.0 - smoothstep(0.02, 0.07, abs(p.z - 0.2 + ax * 0.55 + 0.05 * (dsNoise(p.xz * 12.0) - 0.5)) - 0.04)) * smoothstep(0.1, 0.18, ax) * (1.0 - smoothstep(0.42, 0.55, ax));
          c = mix(c, vec3(0.62, 0.68, 0.7), sh * step(0.0, vTop) * 0.85);
          vec2 g = p.xz * 26.0;
          float h = dsHash12(floor(g));
          c = mix(c, vec3(0.5, 0.58, 0.62), step(0.86, h) * (1.0 - smoothstep(0.15, 0.3, length(fract(g) - 0.5))) * step(0.0, vTop) * 0.5 * (1.0 - smoothstep(0.02, 0.05, fwidth(p.x))));
          if (vTop < 0.0) c = mix(vec3(0.78, 0.8, 0.8), c, smoothstep(0.55, 0.9, ax + 0.25 * max(-p.z, 0.0)));
          if (abs(vTop) < 0.5) c = vec3(0.26, 0.31, 0.35);
          vec3 L = uSunCol * max(dot(n, uSunDir), 0.0) * (0.4 + uLook.x * 0.8 * seaCaustic(vW)) + mix(uBounce, uAmb, n.y * 0.5 + 0.5);
          vec3 V = normalize(cameraPosition - vW);
          vec3 H = normalize(uSunDir + V + vec3(0.0, 1e-3, 0.0));
          L += (uBounce * 1.3 + uAmb * 0.35) * max(-n.y, 0.0);
          vec3 col = c * L * 1.15 + uSunCol * pow(max(dot(n, H), 0.0), 24.0) * 0.05;
          gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
        }`,
      side: THREE.DoubleSide,
    });
    const mantaGeo = new THREE.InstancedBufferGeometry().copy(mantaGeometry());
    const mAt = new THREE.InstancedBufferAttribute(new Float32Array(8), 4).setUsage(THREE.DynamicDrawUsage);
    const mHead = new THREE.InstancedBufferAttribute(new Float32Array(8), 4).setUsage(THREE.DynamicDrawUsage);
    mantaGeo.setAttribute('aAt', mAt);
    mantaGeo.setAttribute('aHead', mHead);
    mantaGeo.instanceCount = 2;
    const mantas = new THREE.Mesh(mantaGeo, mantaMat);
    mantas.frustumCulled = false;
    scene.add(mantas);
    const mantaPath = (u, out) => out.set(Math.sin(u) * 12 + Math.sin(u * 2 + 0.7) * 2, 11.2 + Math.sin(u * 2) * 1.3, -27 + Math.cos(u) * 12);

    // ---- shoals wheeling through the arches
    {
      const n = lite ? 260 : 460;
      const g = new THREE.InstancedBufferGeometry().copy(minnowGeometry());
      const a = new Float32Array(n * 4), b = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const k = i % 23 < 11 ? 0 : i % 23 < 18 ? 1 : 2;
        a.set([k, rng.range(-0.5, 0.5) + rng.range(-0.35, 0.35), rng.range(-1, 1), rng.range(-1, 1)], i * 4);
        b.set([rng.next(), [0.3, 0.42, 0.24][k] * rng.range(0.8, 1.2), 0, 0], i * 4);
      }
      g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
      g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
      g.instanceCount = n;
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
        name: 'Shoals',
        uniforms: shared,
        vertexShader: NOISE_GLSL + /* glsl */ `
          attribute vec4 aA; attribute vec4 aB;
          uniform float uTime;
          varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vRest; varying float vKind;
          vec3 path(float u, float k) {
            if (k < 0.5) return vec3(-3.0 + 9.5 * sin(u), 5.2 + 1.6 * sin(u * 2.0 + 1.0), -24.0 + 13.0 * cos(u));
            if (k < 1.5) return vec3(7.5 + 6.5 * sin(u + 1.0), 3.6 + 1.2 * sin(u * 2.0), -17.0 + 9.0 * cos(u + 1.0));
            return vec3(2.0 + 14.0 * sin(-u + 2.0), 14.5 + 2.0 * sin(u * 1.5), -42.0 + 14.0 * cos(-u + 2.0));
          }
          void main() {
            vRest = position; vKind = aA.x;
            float u = uTime * (aA.x < 0.5 ? 0.13 : aA.x < 1.5 ? 0.17 : 0.1) + aA.y * (aA.x < 0.5 ? 0.85 : 0.75) + aA.x * 2.0;
            vec3 c = path(u, aA.x);
            vec3 f = path(u + 0.02, aA.x) - c;
            f /= max(length(f), 1e-4);
            vec3 r = vec3(-f.z, 0.0, f.x);
            r /= max(length(r), 1e-4);
            float taper = sqrt(max(1.0 - aA.y * aA.y * 1.2, 0.05));
            float breathe = 1.0 + 0.25 * sin(uTime * 0.5 + aA.x * 3.0);
            c += (r * aA.z * 2.1 + vec3(0.0, 1.0, 0.0) * aA.w * 1.25) * taper * breathe;
            c += 0.16 * vec3(sin(uTime * 1.3 + aB.x * 40.0), sin(uTime * 1.1 + aB.x * 70.0), cos(uTime * 1.2 + aB.x * 20.0));
            vec3 p = position * aB.y;
            p.x += sin(uTime * 9.0 + aB.x * 60.0 + position.z * 3.0) * 0.12 * aB.y * (0.4 - position.z);
            vec3 upv = cross(r, f);
            if (upv.y < 0.0) { upv = -upv; }
            vec3 w = c + r * p.x + upv * p.y + f * p.z;
            vN = r * normal.x + upv * normal.y + f * normal.z;
            vW = w;
            vec4 mv = viewMatrix * vec4(w, 1.0);
            vView = mv.xyz;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: SEA_GLSL + /* glsl */ `
          varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vRest; varying float vKind;
          void main() {
            vec3 n = vN / max(length(vN), 1e-4);
            float up = smoothstep(-0.12, 0.14, vRest.y);
            vec3 silver = mix(vec3(0.75, 0.82, 0.84), vec3(0.12, 0.24, 0.32), up);
            vec3 gold = mix(vec3(0.95, 0.82, 0.4), vec3(0.95, 0.5, 0.05), up);
            gold = mix(gold, vec3(0.05, 0.12, 0.3), 1.0 - smoothstep(0.03, 0.05, abs(vRest.z - 0.22)));
            vec3 c = vKind > 0.5 && vKind < 1.5 ? gold : silver;
            vec3 V = normalize(cameraPosition - vW);
            vec3 H = normalize(uSunDir + V + vec3(0.0, 1e-3, 0.0));
            vec3 L = uSunCol * (0.2 + 0.6 * max(dot(n, uSunDir), 0.0)) + mix(uBounce, uAmb, n.y * 0.5 + 0.5);
            vec3 col = c * L + uSunCol * pow(max(dot(n, H), 0.0), 18.0) * 0.55;
            gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
          }`,
        side: THREE.DoubleSide,
      }));
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    const motes = createParticles({ rng, count: lite ? 160 : 320, box: [44, 22, 44], color: [M.night ? '#7cfff0' : '#ffffff', M.night ? 1.6 : 0.8], size: M.night ? 0.05 : 0.035, velocity: [0.12, 0.05, 0.05], sway: 0.7, opacity: M.night ? 0.9 : 0.5, twinkle: M.night ? 1 : 0.3 });
    scene.add(motes.object);
    addUpdater(motes.update);

    const P0 = new THREE.Vector3(), P1 = new THREE.Vector3(), P2 = new THREE.Vector3();
    const update = (t) => {
      for (let i = 0; i < 2; i++) {
        const u = t * 0.105 - 1.15 - i * 0.42;
        mantaPath(u, P0);
        mantaPath(u + 0.05, P1);
        mantaPath(u + 0.1, P2);
        const h = Math.atan2(P1.x - P0.x, P1.z - P0.z), h2 = Math.atan2(P2.x - P1.x, P2.z - P1.z);
        const turn = Math.atan2(Math.sin(h2 - h), Math.cos(h2 - h));
        const size = i ? 2.0 : 3.5;
        const y = P0.y - i * 1.5;
        mAt.setXYZW(i, P0.x + i * 2.2, y, P0.z, size);
        mHead.setXYZW(i, h, clamp(-turn * 3, -0.3, 0.3), t * (i ? 1.75 : 1.35) + i * 2, clamp((P1.y - P0.y) / 1.0, -0.4, 0.4));
        manta[i].set(P0.x + i * 2.2, P0.z, Math.PI / 2 - h, size);
        if (i) mantaY.y = y;
        else mantaY.x = y;
      }
      mAt.needsUpdate = mHead.needsUpdate = true;
    };
    update(0);

    return {
      post: M.post,
      cameraAt(t, pos, target) {
        const tall = smoothstep(1.3, 0.6, camera.aspect);
        const s = Math.sin(t * 0.03);
        const x = lerp(-1.6, 0.0, tall) + Math.sin(t * 0.026) * 1.8;
        pos.set(x, lerp(4.2, 4.8, tall) + Math.sin(t * 0.041 + 1) * 0.7, lerp(8.5, 12, tall) - 1.8 + s * 2.2);
        target.set(lerp(0.6, 4.2, tall) + Math.sin(t * 0.019) * 1.4, lerp(6.4, 7.2, tall), -30);
      },
      update,
    };
  },
};
