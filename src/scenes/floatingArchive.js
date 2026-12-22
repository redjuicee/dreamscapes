import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { beamUniforms, beamsGlsl } from '../beams.js';
import { DEG, clamp, heading, lerp, lin, sunDirection } from '../util.js';

// The inside of a round library tower with no floor and no roof in sight. Gallery over gallery of
// books climbs past tall windows; loose books circle the shaft like birds, candles hang in the air,
// broken stairs wind up through nothing, and something old and bright floats in the middle.

const R = 60; // the wall
const RIM = 53.5; // the open edge of the galleries
const FLOOR = 14;
const BASE = -3; // height of gallery 0
const BAYS = 24;
const BAY = (Math.PI * 2 * R) / BAYS;
const LOW = -9;
const HIGH = 9;

const PALETTES = [
  {
    // late gold sun, green shadows
    sun: ['#ffc070', 5.2], air: 0.0010, skyLow: ['#ffdca4', 1.7], skyHigh: ['#8fb4d8', 1.2], cloud: ['#fff0d8', 2.0],
    ambient: ['#5a6a70', 0.2], lamp: ['#ff9a42', 1.5], haze: ['#a88454', 0.24], deep: ['#5c3416', 0.42],
    wood: '#5a3420', stone: '#8c7458', brass: '#c8923c', glow: '#ffd890', spark: '#ffcf7a',
    books: ['#7a2018', '#234a3c', '#1f3454', '#8a5a24', '#4c2a4a'],
    pane: 0.32, bloom: [0.3, 0.6, 1.0], grade: { contrast: 1.08, saturation: 1.08, lift: '#0c0a08' },
  },
  {
    // full moon outside, candles inside
    sun: ['#9cc0ff', 2.7], air: 0.0026, skyLow: ['#5c86c8', 1.1], skyHigh: ['#182a5c', 0.8], cloud: ['#b8d0ff', 1.5],
    ambient: ['#4a62a0', 0.2], lamp: ['#ff9440', 1.75], haze: ['#34508c', 0.25], deep: ['#5c2c14', 0.3],
    wood: '#4c3024', stone: '#74727c', brass: '#c0903c', glow: '#a8d8ff', spark: '#9cd4ff',
    books: ['#6c2420', '#1f3c54', '#2c2c64', '#7c5a2c', '#2c4c48'],
    grade: { contrast: 1.08, saturation: 1.1, lift: '#060a18' },
  },
  {
    // rose dawn on pale stone
    sun: ['#ffac88', 4.2], air: 0.0014, skyLow: ['#ffc0a8', 2.3], skyHigh: ['#9c8cd0', 1.4], cloud: ['#ffd8d0', 2.6],
    ambient: ['#6c6ca8', 0.26], lamp: ['#ffa458', 1.35], haze: ['#8c6c98', 0.24], deep: ['#3c2450', 0.34],
    wood: '#5c3830', stone: '#a08890', brass: '#d09a60', glow: '#ffd0c0', spark: '#ffc4b0',
    books: ['#84283c', '#3c3468', '#245060', '#946438', '#6c3058'],
    pane: 0.34, bloom: [0.3, 0.6, 1.0], grade: { contrast: 1.07, saturation: 1.06, lift: '#0e0812' },
  },
  {
    // green lamps on a rainy afternoon
    sun: ['#b8f0d0', 2.9], air: 0.0021, skyLow: ['#a8d8c4', 1.5], skyHigh: ['#4c7c84', 1.0], cloud: ['#d8fff0', 1.9],
    ambient: ['#4c7470', 0.22], lamp: ['#ffb450', 1.45], haze: ['#3c7468', 0.22], deep: ['#143c3c', 0.42],
    wood: '#3c2c20', stone: '#6c7c70', brass: '#b89c4c', glow: '#c0ffd8', spark: '#b8ffcc',
    books: ['#5c2820', '#1c4c40', '#1c3c4c', '#806028', '#304c28'],
    pane: 0.24, bloom: [0.32, 0.6, 0.95], grade: { contrast: 1.09, saturation: 1.04, lift: '#050e0c' },
  },
];

// What every surface in the tower shares: lamps on the pillars of each gallery, daylight through the
// windows, and air that glows in the beams and thickens with distance.
const roomGlsl = (beams) => NOISE_GLSL + 'uniform float uTime;\n' + beamsGlsl(beams) + /* glsl */ `
uniform vec3 uAmbient;
uniform vec3 uLamp;
uniform vec3 uHaze;
uniform vec3 uDeep;
uniform vec3 uHeart;     // light of the thing in the middle
uniform vec3 uHeartPos;
const float DA = ${((Math.PI * 2) / BAYS).toFixed(8)};
const float FLOOR = ${FLOOR.toFixed(1)};

float around(vec3 p) { return abs(p.x) + abs(p.z) < 1e-4 ? 0.0 : atan(p.z, p.x); }

vec3 roomLight(vec3 p, vec3 n) {
  float r = length(p.xz);
  vec3 l = uAmbient * (0.65 + 0.35 * n.y);
  l += uLamp * 0.05 * (0.6 - 0.4 * n.y) * smoothstep(60.0, -60.0, p.y);
  float near = smoothstep(${(RIM - 14).toFixed(1)}, ${(RIM - 2).toFixed(1)}, r);
  if (near > 0.0) {
    float a = floor(around(p) / DA + 0.5) * DA;
    float y = (floor((p.y - ${BASE.toFixed(1)}) / FLOOR) + 0.62) * FLOOR + ${BASE.toFixed(1)};
    vec3 d = vec3(cos(a) * ${(R - 2.3).toFixed(1)}, y, sin(a) * ${(R - 2.3).toFixed(1)}) - p;
    float d2 = dot(d, d);
    float flick = 0.9 + 0.1 * sin(uTime * 3.0 + a * 40.0 + y);
    l += uLamp * near * flick * max(dot(n, d) * inversesqrt(max(d2, 1e-3)) * 0.65 + 0.35, 0.0) * 2.6 / (1.0 + d2 * 0.075);
  }
  vec3 h = uHeartPos - p;
  float h2 = dot(h, h);
  l += uHeart * max(dot(n, h) * inversesqrt(max(h2, 1e-3)) * 0.6 + 0.4, 0.0) * 14.0 / (60.0 + h2);
  return l + beamLight(p, n, 0.12);
}

vec3 roomAir(vec3 col, vec3 p) {
  vec3 rd = p - cameraPosition;
  float dist = max(length(rd), 1e-3);
  rd /= dist;
  // dim and clear close by, a warm murk far below
  float mid = p.y - (p.y - cameraPosition.y) * 0.35;
  float amt = 1.0 - exp(-dist * mix(0.0036, 0.0105, smoothstep(10.0, -70.0, mid)));
  col = mix(col, mix(uDeep, uHaze, smoothstep(-65.0, 25.0, p.y)), amt);
  return col + beamAir(cameraPosition, rd, dist);
}
`;

const WALL_FS = (windows) => /* glsl */ `
uniform float uWinA[${windows}];
uniform vec3 uSkyLow;
uniform vec3 uSkyHigh;
uniform vec3 uCloud;
uniform float uPane;
uniform vec3 uWood;
uniform vec3 uStone;
uniform vec3 uBrass;
uniform vec3 uBooks[5];
varying vec3 vP;

vec3 bookColor(float h) {
  int k = int(min(floor(h * 5.0), 4.0));
  return k == 0 ? uBooks[0] : k == 1 ? uBooks[1] : k == 2 ? uBooks[2] : k == 3 ? uBooks[3] : uBooks[4];
}

// A run of spines: x along the shelf, y from 0 at the board to 1 at the board above.
vec3 spines(vec2 q, float shelf, float px) {
  float x = q.x / 0.62;
  float id = floor(x);
  float f = x - id;
  float e = dsHash12(vec2(id, shelf)) * 0.45;
  if (f < e) { id -= 1.0; f += 1.0; }
  float e0 = dsHash12(vec2(id, shelf)) * 0.45;
  float w = 1.0 + dsHash12(vec2(id + 1.0, shelf)) * 0.45 - e0;
  float s = clamp((f - e0) / w, 0.0, 1.0);
  float h = dsHash12(vec2(id + 0.5, shelf + 3.3));
  float run = dsHash12(vec2(floor(id / 7.0), shelf + 9.1)); // sets of volumes that match
  float tall = run > 0.55 ? 0.8 + 0.06 * dsHash12(vec2(floor(id / 7.0), shelf)) : 0.6 + 0.32 * h;
  if (h < 0.05) return vec3(0.012);
  vec3 col = bookColor(run > 0.55 ? fract(run * 37.0) : fract(h * 17.0)) * (0.8 + 1.1 * fract(h * 91.0));
  float edge = 4.0 * s * (1.0 - s);
  col *= 0.35 + 0.75 * edge;
  float t = q.y / tall;
  float band = smoothstep(0.035, 0.015, abs(t - 0.2)) + smoothstep(0.035, 0.015, abs(t - 0.78)) + 0.6 * smoothstep(0.1, 0.07, abs(t - 0.56)) * step(0.5, fract(h * 53.0));
  col = mix(col, uBrass * (0.35 + 0.5 * edge), clamp(band, 0.0, 1.0) * 0.6 * (1.0 - smoothstep(0.1, 0.35, px)));
  float over = smoothstep(tall - 0.01, tall + 0.02 + px, q.y);
  return mix(col, vec3(0.010, 0.007, 0.005), over) * (1.0 - 0.55 * smoothstep(0.45, 1.0, q.y));
}

void main() {
  float a = around(vP);
  vec3 n = normalize(vec3(-vP.x, 0.0, -vP.z));
  vec3 side = vec3(-n.z, 0.0, n.x); // the way u grows
  vec3 rd = normalize(vP - cameraPosition);
  float u = a * ${R.toFixed(1)};
  float px = max(fwidth(vP.y), 0.02) + length(dFdx(vP.xz)) * 0.5;

  float bay = floor(a / DA);
  float bu = (a / DA - bay - 0.5) * ${BAY.toFixed(5)};
  float level = floor((vP.y - ${BASE.toFixed(1)}) / FLOOR);
  float fv = vP.y - ${BASE.toFixed(1)} - level * FLOOR;
  float rnd = dsHash12(vec2(bay + 40.0, level + 40.0));

  vec3 alb;
  vec3 glow = vec3(0.0);
  vec3 nn = n;
  float shade = 1.0;
  float half_ = ${(BAY / 2).toFixed(5)};

  // tall windows
  float win = 1e3;
  vec2 wq = vec2(0.0);
  vec2 ws = vec2(1.0);
  for (int i = 0; i < ${windows}; i++) {
    float da = a - uWinA[i];
    da -= 6.2831853 * floor(da / 6.2831853 + 0.5);
    vec2 q = vec2(da * ${R.toFixed(1)}, vP.y - uBeamSill[i].y);
    float d = archShape(q, uBeamSize[i].x, uBeamSize[i].y);
    if (d < win) { win = d; wq = q; ws = uBeamSize[i].xy; }
  }

  if (win < 0.0) {
    // glass, with stone tracery: two lancets and a rose above
    float w = ws.x;
    float sp = ws.y - w * 2.1;
    float lancet = archShape(vec2(abs(wq.x) - w * 0.5, wq.y), w * 0.5, sp + w * 0.35);
    float rose = length(vec2(wq.x, wq.y - (ws.y - w * 0.98))) - w * 0.62;
    float bar = min(abs(lancet), abs(rose)) - 0.17;
    float ra = abs(wq.x) + abs(wq.y - (ws.y - w * 0.98)) < 1e-4 ? 0.0 : atan(wq.y - (ws.y - w * 0.98), wq.x);
    float petal = rose < 0.0 ? abs(fract(ra * 8.0 / 6.2831853) - 0.5) * (rose + w * 0.62) * 0.785 : 1.0;
    if (rose < 0.0) bar = min(bar, min(petal - 0.07, abs(rose + w * 0.42) - 0.1));
    if (lancet < 0.0) bar = min(bar, min(abs(mod(wq.y, 3.4) - 1.7) - 0.07, abs(abs(abs(wq.x) - w * 0.5) - w * 0.17) - 0.045));
    float open = min(lancet, rose);
    float stone = 1.0 - smoothstep(-px * 0.6, px * 0.6, bar);
    if (open > 0.0) stone = 1.0;
    vec2 cp = rd.xz / max(length(rd.xz), 1e-3) * 3.0 + vec2(uTime * 0.012, rd.y * 5.0);
    float c = smoothstep(0.42, 0.72, dsFbm(cp * 1.4 + rd.y * 3.0));
    vec3 sky = mix(uSkyLow, uSkyHigh, smoothstep(-0.1, 0.5, rd.y));
    sky = mix(sky, uCloud, c * 0.7);
    float look = max(dot(rd, uBeamL[0]), 0.0);
    sky += uBeamCol[0] * (pow(look, 24.0) * 0.5 + pow(look, 400.0) * 3.0);
    // old uneven panes
    sky *= 0.82 + 0.3 * dsHash12(floor(vec2(wq.x / (w * 0.34) + 20.0, wq.y / 3.4 + 0.5)));
    // hold the brightest panes back: a whole window far past white blooms into a veil over the books
    sky /= 1.0 + max(sky.r, max(sky.g, sky.b)) * uPane;
    glow = sky * (1.0 - stone);
    alb = uStone * 0.3 * stone;
  } else if (win < 1.5) {
    alb = uStone * (0.8 + 0.3 * dsNoise(vec2(u, vP.y) * 1.3));
    float s = win / 1.5;
    shade = 0.55 + 0.6 * abs(fract(s * 3.0) - 0.5);
    glow = uSkyLow * 0.035 * (1.0 - s);
  } else if (half_ - abs(bu) < 1.15) {
    // pillars between the bays
    float k = (abs(bu) - half_) / 1.15; // -1 at the edge, 0 in the middle
    float across = (bu > 0.0 ? 1.0 : -1.0) * k;
    nn = normalize(n * sqrt(max(1.0 - across * across, 0.05)) + side * across * 0.9);
    float flute = abs(fract(across * 3.5 + 0.5) - 0.5) * 2.0;
    float ends = smoothstep(1.7, 1.5, fv) + smoothstep(11.4, 11.6, fv);
    alb = uStone * mix(0.62 + 0.4 * flute, 0.95, clamp(ends, 0.0, 1.0)) * (0.8 + 0.35 * dsNoise(vec2(u * 0.9, vP.y * 0.7)));
    shade = 1.0 - 0.5 * smoothstep(0.75, 1.0, abs(k));
  } else if (fv < 0.9 || fv > 12.4) {
    // skirting and cornice
    float s = fv < 0.9 ? fv / 0.9 : (fv - 12.4) / 1.6;
    alb = uWood * (0.8 + 0.7 * smoothstep(0.75, 0.85, s) + 0.4 * smoothstep(0.2, 0.1, abs(s - 0.35)));
    alb = mix(alb, uBrass, smoothstep(0.09 + px, 0.06, abs(s - 0.62)) * 0.55);
  } else {
    float w = half_ - 1.15;
    float nook = rnd < 0.13 ? archShape(vec2(bu, fv - 0.9), 3.1, 9.6) : 1.0;
    if (nook < 0.0) {
      // a lamplit reading nook: a niche seen through its arch
      vec2 o = vec2(dot(rd, side), rd.y) / max(-dot(rd, n), 0.2) * 3.0;
      vec2 q = vec2(bu, fv - 0.9) + o;
      float back = archShape(q, 3.1, 9.6);
      float lamp = length(q - vec2(0.0, 4.6));
      vec3 inside = uWood * (0.5 + 0.5 * dsNoise(q * 2.0)) + (abs(q.y - 2.2) < 0.18 ? uStone : vec3(0.0));
      glow = uLamp * inside * (3.0 / (1.0 + lamp * lamp * 0.35)) + uLamp * 2.6 * smoothstep(0.5, 0.2, lamp);
      if (back > 0.0) glow = uLamp * uStone * 0.7 / (1.0 + lamp * 0.35);
      alb = vec3(0.02);
    } else if (nook < 0.45) {
      alb = uStone * (0.7 + 0.5 * smoothstep(0.0, 0.25, nook));
    } else {
      // shelves: three presses wide, seven high; the books sit back from the frame, so shift them by view angle
      float cw = w * 2.0 / 3.0;
      float cx = (bu + w) / cw;
      float ci = floor(cx);
      float lx = (cx - ci - 0.5) * cw;
      float sh = (12.4 - 0.9) / 7.0;
      float si = floor((fv - 0.9) / sh);
      float ly = fv - 0.9 - si * sh;
      float hx = cw * 0.5 - 0.2;
      float aa = px * 0.5;
      float frame = max(abs(lx) - hx, abs(ly - sh * 0.5) - (sh * 0.5 - 0.1));
      vec2 o = vec2(dot(rd, side), rd.y) / max(-dot(rd, n), 0.25) * 0.55;
      vec2 q = vec2(lx, ly) + o;
      vec3 in_;
      if (q.y < 0.1) in_ = uWood * 0.8;                      // top of the board
      else if (q.y > sh - 0.1) in_ = uWood * 0.12;           // under the board above
      else if (abs(q.x) > hx) in_ = uWood * 0.28;
      else {
        in_ = spines(vec2(q.x + cw * ci + 30.0, (q.y - 0.1) / (sh - 0.2)), si + level * 7.0 + bay * 31.0 + ci * 5.0, px);
        in_ *= 0.35 + 0.65 * smoothstep(0.0, 0.5, hx - abs(q.x));
      }
      vec3 rail = uWood * (0.9 + 0.35 * dsNoise(vec2(u * 0.6, vP.y * 5.0)));
      alb = mix(in_, rail, smoothstep(-aa, aa, frame));
    }
  }
  // the galleries shade the wall just under them
  shade *= 0.55 + 0.45 * smoothstep(0.0, 2.6, FLOOR - 0.8 - fv + 1.2);
  vec3 col = alb * roomLight(vP + n * 0.3, nn) * shade + glow;
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

const SOLID_VS = /* glsl */ `
attribute vec3 color;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
void main() {
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = modelMatrix * instanceMatrix;
  #endif
  vec4 w = m * vec4(position, 1.0);
  vP = w.xyz;
  vN = mat3(m) * normal;
  vC = color;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const SOLID_FS = /* glsl */ `
uniform float uGloss;
uniform float uGrain;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(cameraPosition - vP);
  vec3 alb = vC * (1.0 + uGrain * (dsNoise3(vP * vec3(1.4, 2.4, 1.4)) + 0.5 * dsNoise3(vP * 5.0) - 0.75));
  vec3 col = alb * roomLight(vP + n * 0.2, n);
  if (uGloss > 0.0) {
    // polished brass: a soft mirror of the lamplit walls and the windows
    vec3 r = reflect(-v, n);
    float s = 0.35 + 0.65 * smoothstep(0.3, 0.8, dsNoise(vec2(around(r + vec3(1e-3, 0.0, 0.0)) * 5.0, r.y * 6.0)));
    col += vC * uGloss * (uLamp * 0.22 * s + uAmbient + uBeamCol[0] * 0.35 * pow(max(dot(r, uBeamL[0]), 0.0), 12.0));
  }
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

function tint(g, c) {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
}

function merge(parts) {
  const flat = parts.map((g) => {
    if (!g.index) return g;
    const f = g.toNonIndexed();
    g.dispose();
    return f;
  });
  const g = mergeGeometries(flat);
  flat.forEach((p) => p.dispose());
  return g;
}

// One gallery: floor, moulded edge and underside, turned on the tower's axis.
function galleryGeometry(P) {
  const stone = lin(P.stone);
  const wood = lin(P.wood);
  const brass = lin(P.brass);
  const ring = (pts, c) => {
    const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 120).toNonIndexed();
    g.computeVertexNormals();
    return tint(g, c);
  };
  return merge([
    ring([[R + 0.5, 0], [RIM, 0]], wood.map((v) => v * 1.15)),
    ring([[RIM, 0], [RIM - 0.35, -0.1], [RIM - 0.35, -0.45]], stone),
    ring([[RIM - 0.35, -0.45], [RIM - 0.12, -0.55], [RIM - 0.12, -0.72]], brass),
    ring([[RIM - 0.12, -0.72], [RIM + 0.4, -1.15], [RIM + 0.9, -1.25], [RIM + 1.1, -1.6]], stone),
    ring([[RIM + 1.1, -1.6], [R + 0.5, -1.6]], wood.map((v) => v * 0.8)),
    // handrail
    ring([[RIM + 0.55, 2.62], [RIM + 0.2, 2.62], [RIM + 0.14, 2.4], [RIM + 0.61, 2.4], [RIM + 0.55, 2.62]], brass),
  ]);
}

function balusterGeometry(P) {
  const g = new THREE.LatheGeometry([[0.13, 0], [0.13, 0.2], [0.07, 0.3], [0.17, 0.85], [0.07, 1.6], [0.12, 2.0], [0.08, 2.42]].map(([x, y]) => new THREE.Vector2(x, y)), 5);
  return tint(g.toNonIndexed(), lin(P.wood, 1.5));
}

// A slender column with its bracket, from one gallery's edge to the underside of the next.
function columnGeometry(P) {
  const stone = lin(P.stone);
  const brass = lin(P.brass);
  const turn = (pts, c, n = 10) => tint(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), n), c);
  return merge([
    turn([[0.62, 0], [0.62, 0.5], [0.45, 0.62], [0.42, 1.1]], stone),
    turn([[0.33, 1.1], [0.36, 5], [0.28, 10.4]], stone),
    turn([[0.3, 10.4], [0.42, 10.5], [0.42, 10.7], [0.32, 10.8]], brass),
    turn([[0.32, 10.8], [0.5, 11.3], [0.95, 12], [0.95, 12.4]], stone),
  ]);
}

const smoothBox = (w, h, d, x, y, z) => {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
};

// An open book about two units across, in two halves that beat like wings. aWing: how far along the
// wing, signed; aPage: 1 on paper.
function flyingBook() {
  const position = [];
  const normal = [];
  const wing = [];
  const page = [];
  const index = [];
  const slab = (sign, x0, x1, z, y0, y1, isPage) => {
    const nx = 4;
    const face = (pts, n) => {
      const b = position.length / 3;
      for (const p of pts) {
        position.push(p[0], p[1], p[2]);
        normal.push(...n);
        wing.push(p[0]);
        page.push(isPage);
      }
      const flip = sign > 0;
      for (let i = 0; i < pts.length / 2 - 1; i++) {
        const k = b + i * 2;
        if (flip) index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        else index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    };
    const xs = Array.from({ length: nx + 1 }, (_, i) => sign * lerp(x0, x1, i / nx));
    const swell = (x) => (isPage ? 0.13 * Math.sqrt(Math.abs(x)) * (1.15 - Math.abs(x)) * 2 : 0);
    face(xs.flatMap((x) => [[x, y1 + swell(x), -z], [x, y1 + swell(x), z]]), [0, 1, 0]);
    face(xs.flatMap((x) => [[x, y0, z], [x, y0, -z]]), [0, -1, 0]);
    face(xs.flatMap((x) => [[x, y1 + swell(x), z], [x, y0, z]]), [0, 0, 1]);
    face(xs.flatMap((x) => [[x, y0, -z], [x, y1 + swell(x), -z]]), [0, 0, -1]);
    const e = sign * x1;
    face([[e, y1 + swell(e), -z], [e, y1 + swell(e), z], [e, y0, -z], [e, y0, z]], [sign, 0, 0]);
  };
  for (const s of [-1, 1]) {
    slab(s, 0, 1.0, 0.68, 0, 0.07, 1);
    slab(s, 0, 1.07, 0.74, -0.06, 0, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  g.setAttribute('aPage', new THREE.Float32BufferAttribute(page, 1));
  g.setIndex(index);
  return g;
}

const FLOCK_VS = /* glsl */ `
uniform float uTime;
attribute float aWing;
attribute float aPage;
attribute vec4 aPath;   // radius, start angle, start height, turn speed
attribute vec4 aLook;   // size, climb, seed, colour
varying vec3 vP;
varying vec3 vN;
varying float vPage;
varying vec2 vSeed;
varying vec2 vUvP;
void main() {
  float s = aLook.z;
  float a = aPath.y + uTime * aPath.w;
  float span = 150.0;
  float y = mod(aPath.z + uTime * aLook.y, span) - span * 0.5;
  float r = aPath.x + sin(uTime * 0.17 + s * 30.0) * 2.5;
  float grow = smoothstep(0.0, 12.0, span * 0.5 - abs(y));
  // beat, then glide
  float beat = sin(uTime * (2.2 + s * 1.6) + s * 50.0);
  float lazy = smoothstep(-0.3, 0.6, sin(uTime * 0.35 + s * 20.0));
  float fold = 0.22 + (0.42 * beat + 0.12) * lazy;
  float c = cos(fold);
  float d = sin(fold);
  float side = aWing >= 0.0 ? 1.0 : -1.0;
  vec3 p = vec3(position.x * c - side * position.y * d, abs(position.x) * d + position.y * c, position.z);
  vec3 n = vec3(normal.x * c - side * normal.y * d, side * normal.x * d + normal.y * c, normal.z);
  p.y -= 0.18 * beat * lazy;
  // bank into the turn, nose up, then face along the path
  float bank = (0.35 + 0.25 * sin(uTime * 0.4 + s * 9.0)) * sign(aPath.w);
  float cb = cos(bank); float sb = sin(bank);
  p.xy = mat2(cb, sb, -sb, cb) * p.xy;
  n.xy = mat2(cb, sb, -sb, cb) * n.xy;
  float nose = 0.3 * aLook.y / (abs(aLook.y) + 0.5) + 0.5;
  float cn = cos(nose); float sn = sin(nose);
  p.yz = mat2(cn, sn, -sn, cn) * p.yz;
  n.yz = mat2(cn, sn, -sn, cn) * n.yz;
  float yaw = -a + (aPath.w > 0.0 ? 0.0 : 3.14159265);
  float cy = cos(yaw); float sy = sin(yaw);
  p.xz = mat2(cy, -sy, sy, cy) * p.xz;
  n.xz = mat2(cy, -sy, sy, cy) * n.xz;
  vec3 w = p * aLook.x * grow + vec3(cos(a) * r, y + sin(uTime * 0.6 + s * 40.0) * 0.8, sin(a) * r);
  vP = w;
  vN = n;
  vPage = aPage;
  vSeed = vec2(s, aLook.w);
  vUvP = position.xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const FLOCK_FS = /* glsl */ `
uniform vec3 uSkyLow;
uniform vec3 uBooks[5];
uniform vec3 uBrass;
varying vec3 vP;
varying vec3 vN;
varying float vPage;
varying vec2 vSeed;
varying vec2 vUvP;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  int k = int(min(floor(vSeed.y * 5.0), 4.0));
  vec3 cover = (k == 0 ? uBooks[0] : k == 1 ? uBooks[1] : k == 2 ? uBooks[2] : k == 3 ? uBooks[3] : uBooks[4]) * 1.7;
  vec2 e = vec2(1.07, 0.74) - abs(vUvP);
  cover = mix(cover, uBrass, step(0.08, min(e.x, e.y)) * step(min(e.x, e.y), 0.13) * 0.7);
  vec3 paper = vec3(0.86, 0.76, 0.58);
  float px = fwidth(vUvP.y) + 1e-4;
  float text = smoothstep(0.3, 0.5, abs(fract(vUvP.y * 9.0) - 0.5) * 2.0) * step(0.12, abs(vUvP.x)) * step(abs(vUvP.x), 0.88) * step(abs(vUvP.y), 0.56);
  paper *= 1.0 - 0.45 * text * (1.0 - smoothstep(0.03, 0.09, px));
  vec3 alb = mix(cover, paper, step(0.5, vPage));
  vec3 l = roomLight(vP, n);
  // thin paper lets some of the light behind it through
  l += beamLight(vP, -n, 0.0) * 0.35 * vPage;
  // lamps on every side of the shaft: no book is ever only a silhouette, and its edges catch them
  l += uLamp * (0.13 + 0.07 * n.y) + uAmbient * 0.35;
  float rim = 1.0 - abs(dot(n, normalize(cameraPosition - vP)));
  l += (uLamp * 0.3 + uSkyLow * 0.22) * rim * rim * rim;
  gl_FragColor = vec4(roomAir(alb * l, vP), 1.0);
}`;

// The great open book: two humped stacks of pages on a leather cover, about W units to a side.
function greatBook(P, W, D) {
  const pageH = (s) => W * 0.2 * (Math.pow(Math.max(s, 0), 0.42) * (1 - 0.62 * s) + 0.12);
  const nx = 26;
  const nz = 8;
  const position = [];
  const normal = [];
  const uv = [];
  const kind = [];
  const index = [];
  const v = new THREE.Vector3();
  const grid = (cols, rows, fn, k, sign) => {
    const b = position.length / 3;
    for (let i = 0; i <= cols; i++) {
      for (let j = 0; j <= rows; j++) {
        const { p, n, t } = fn(i / cols, j / rows);
        position.push(...p);
        v.set(...n).normalize();
        normal.push(v.x, v.y, v.z);
        uv.push(...t);
        kind.push(k);
      }
    }
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        const a = b + i * (rows + 1) + j;
        const c = a + rows + 1;
        if (sign > 0) index.push(a, a + 1, c, a + 1, c + 1, c);
        else index.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
  };
  for (const s of [-1, 1]) {
    grid(nx, nz, (i, j) => {
      const e = 0.01;
      const slope = (pageH(i + e) - pageH(Math.max(i - e, 0))) / (W * (i < e ? e + i : 2 * e));
      return { p: [s * i * W, pageH(i), (j - 0.5) * D], n: [-s * slope, 1, 0], t: [s * i, j] };
    }, 1, s);
    // the cut edges of the pages
    grid(nx, 1, (i, j) => ({ p: [s * i * W, pageH(i) * (1 - j), D / 2], n: [0, 0, 1], t: [s * i, 1 - j] }), 2, s);
    grid(nx, 1, (i, j) => ({ p: [s * i * W, pageH(i) * j, -D / 2], n: [0, 0, -1], t: [s * i, j] }), 2, s);
    grid(1, 1, (i, j) => ({ p: [s * W, pageH(1) * (1 - i), (j - 0.5) * D], n: [s, 0, 0], t: [j, 1 - i] }), 2, s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  g.setIndex(index);

  const c = lin(P.books[0], 1.1);
  const b = lin(P.brass);
  const t = W * 0.05;
  const cover = [
    tint(smoothBox(W * 1.05, t, D * 1.08, W * 0.53, -t / 2, 0), c),
    tint(smoothBox(W * 1.05, t, D * 1.08, -W * 0.53, -t / 2, 0), c),
    tint(smoothBox(W * 0.12, t * 1.5, D * 1.08, 0, -t * 0.8, 0), c),
  ];
  for (const x of [-1, 1]) for (const z of [-1, 1]) cover.push(tint(smoothBox(W * 0.17, t * 1.35, W * 0.17, x * W * 0.98, -t / 2, z * (D * 0.54 - W * 0.075)), b));
  return { pages: g, cover: merge(cover), pageH };
}

const PAGE_GLSL = /* glsl */ `
uniform vec3 uGlow;
float ink(vec2 q, float px) { // q: 0..1 across the page from the spine, 0..1 down it
  float a = 0.0;
  if (q.x > 0.12 && q.x < 0.9 && q.y > 0.09 && q.y < 0.91) {
    float line = q.y * 23.0;
    float l = floor(line);
    float x = q.x * 60.0;
    float word = step(0.16, dsHash12(vec2(floor(x / 3.0 + dsHash12(vec2(l, 3.0)) * 3.0), l)));
    word *= 0.35 + 0.65 * step(0.3, dsNoise(vec2(x * 1.7, l * 5.0)));
    float end = step(q.x, 0.9 - 0.4 * step(0.8, dsHash12(vec2(l, 8.0))));
    a = word * end * smoothstep(0.6, 0.3, abs(fract(line) - 0.5) * 2.0);
  }
  return a;
}
float figure(vec2 q) { // a drawn chart: circles within circles
  vec2 c = (q - vec2(0.52, 0.4)) * vec2(1.0, 1.35);
  float r = length(c);
  float a = r < 1e-4 ? 0.0 : atan(c.y, c.x) + uTime * 0.05;
  float d = min(min(abs(r - 0.34), abs(r - 0.31)), min(abs(r - 0.2), abs(r - 0.1)));
  float spoke = r < 0.31 && r > 0.1 ? abs(fract(a * 12.0 / 6.2831853) - 0.5) * r * 0.52 : 1.0;
  float dots = length(vec2(r - 0.255, (fract(a * 7.0 / 6.2831853) - 0.5) * 0.22)) - 0.02;
  return max(smoothstep(0.009, 0.003, min(d, spoke + 0.002)), smoothstep(0.006, 0.0, dots));
}
vec3 pageColor(vec2 t, vec3 light, float px) {
  vec2 q = vec2(abs(t.x), t.y);
  float marks = t.x < 0.0 ? max(figure(q), q.y > 0.72 ? ink(q, px) : 0.0) : ink(q, px);
  float pulse = 0.65 + 0.35 * sin(uTime * 0.8 - q.y * 7.0 + q.x * 2.0);
  vec3 paper = vec3(0.85, 0.76, 0.6) * (0.9 + 0.15 * dsNoise(t * 9.0)) * (0.55 + 0.45 * smoothstep(0.0, 0.12, q.x));
  return paper * light + uGlow * (0.3 * smoothstep(0.75, 0.0, q.x) + marks * 1.25 * pulse) - paper * light * marks * 0.5;
}
`;

const PAGES_FS = PAGE_GLSL + /* glsl */ `
varying vec3 vP;
varying vec3 vN;
varying vec2 vT;
varying float vKind;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  if (!gl_FrontFacing) n = -n;
  vec3 l = roomLight(vP, n);
  vec3 col;
  if (vKind < 1.5) col = pageColor(vT, l, 0.0);
  else col = vec3(0.72, 0.6, 0.42) * (0.55 + 0.45 * dsNoise(vec2(vT.x * 3.0, vT.y * 46.0))) * l + uGlow * 0.05;
  gl_FragColor = vec4(roomAir(col, vP), 1.0);
}`;

const PAGES_VS = /* glsl */ `
attribute float aKind;
varying vec3 vP;
varying vec3 vN;
varying vec2 vT;
varying float vKind;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vP = w.xyz; vN = mat3(modelMatrix) * normal; vT = uv; vKind = aKind;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// One leaf turning over, every so often. uv.x runs out from the spine.
const LEAF_VS = /* glsl */ `
uniform float uTurn;
uniform vec2 uLeaf; // width, height of the page hump beside the spine
varying vec3 vP;
varying vec3 vN;
varying vec2 vT;
varying float vKind;
void main() {
  float th = mix(0.12, 3.02, uTurn);
  float bend = 1.3 * sin(3.14159265 * uTurn) * (0.5 - uv.x);
  float am = th - bend * 0.7;
  float s = uv.x * uLeaf.x * 0.985;
  vec3 p = vec3(cos(am) * s, sin(am) * s + uLeaf.y * (0.75 + 0.3 * sin(3.14159265 * min(uv.x * 1.3, 1.0))), position.y);
  vec3 n = vec3(-sin(am), cos(am), 0.0);
  vec4 w = modelMatrix * vec4(p, 1.0);
  vP = w.xyz; vN = mat3(modelMatrix) * n; vT = vec2(uTurn < 0.5 ? uv.x : -uv.x, 1.0 - uv.y); vKind = 1.0;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// Lights: candle flames, lamps on the pillars and letters rising off the pages. One draw call.
function lightPoints(list, uniforms) {
  const n = list.length;
  const position = new Float32Array(n * 3);
  const kind = new Float32Array(n * 4); // kind, seed, size, speed
  const color = new Float32Array(n * 3);
  list.forEach((l, i) => {
    position.set([l.x, l.y, l.z], i * 3);
    kind.set([l.kind, l.seed, l.size, l.speed ?? 0], i * 4);
    color.set(l.color, i * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 4));
  g.setAttribute('color', new THREE.BufferAttribute(color, 3));
  const material = new THREE.ShaderMaterial({
    name: 'ArchiveLights',
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      uniform vec3 uHeartPos;
      attribute vec4 aKind;
      attribute vec3 color;
      varying vec3 vC;
      varying vec2 vK;
      void main() {
        vec3 p = position;
        float a = 1.0;
        float s = aKind.y;
        if (aKind.x < 0.5) {
          p.y += sin(uTime * 0.5 + s * 40.0) * 0.5;            // candles: same bob as their wax
          a = 0.85 + 0.15 * sin(uTime * 7.0 + s * 90.0) * sin(uTime * 4.3 + s * 31.0);
        } else if (aKind.x < 1.5) {
          a = 0.9 + 0.1 * sin(uTime * 3.0 + s * 60.0);
        } else {
          // letters: off the page, up and round in a widening spiral
          float k = fract(s + uTime * aKind.w);
          float ang = s * 251.0 + k * 5.0;
          float r = 1.5 + 7.5 * k + 2.0 * sin(s * 77.0);
          p = uHeartPos + vec3(cos(ang) * r, 1.0 + k * 46.0, sin(ang) * r);
          a = smoothstep(0.0, 0.08, k) * pow(1.0 - k, 1.3);
        }
        vec4 mv = viewMatrix * vec4(p, 1.0);
        float px = aKind.z * uScale / max(-mv.z, 0.5);
        gl_PointSize = clamp(px, 1.5, 180.0);
        a *= min(px / 1.5, 1.0) * exp(mv.z * 0.006) * smoothstep(3.0, 9.0, -mv.z);
        vC = color * a;
        vK = vec2(aKind.x, s);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC;
      varying vec2 vK;
      float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q);
        float halo = max(1.0 - r, 0.0);
        float v;
        vec3 c = vC;
        if (vK.x < 0.5) {
          vec2 f = vec2(q.x * 9.0, (q.y + 0.02) * 4.6);
          f.x *= 1.0 + 0.9 * smoothstep(0.3, -1.0, f.y);
          v = halo * halo * halo * 0.4 + 3.0 * smoothstep(1.0, 0.4, length(f));
        } else if (vK.x < 1.5) {
          v = halo * halo * halo * 0.35 + 2.4 * smoothstep(0.17, 0.1, r);
        } else {
          // an invented letter: three pen strokes, the same back to front as people are
          vec2 g = vec2(abs(q.x), q.y) * 1.25;
          float id = floor(vK.y * 9999.0);
          vec2 from = vec2(step(0.5, h2(vec2(id, 1.0))) * 0.55, -0.75);
          float d = 9.0;
          for (int i = 0; i < 3; i++) {
            float f = float(i);
            vec2 to = vec2(floor(h2(vec2(id, f + 2.0)) * 3.0) * 0.3, -0.25 + 0.5 * f);
            vec2 w = to - from;
            vec2 o = g - from;
            d = min(d, length(o - w * clamp(dot(o, w) / dot(w, w), 0.0, 1.0)));
            from = to;
          }
          v = smoothstep(0.2, 0.07, d) * 1.7 + halo * halo * 0.14;
        }
        gl_FragColor = vec4(c * v, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 6;
  return points;
}

export default {
  id: 'floating-archive',
  title: 'Floating Archive',
  subtitle: 'A library tower without end, where the books fly on their own',
  swatch: ['#ffc878', '#3a1f16'],
  seed: 5,

  build({ scene, atmo, rng, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign();
    const step = 360 / BAYS;
    const sunAz = side * rng.range(-30, -18);
    const toSun = sunDirection(sunAz, rng.range(21, 26));
    const sun = lin(...P.sun);

    // --- Windows, on the sunny side and centred on their bays.
    const windows = [-4, -2, 0, 2].map((k) => side * (k + 0.5) * step);
    const sillFloor = rng.pick([0, 1]);
    const openings = windows.map((az, i) => {
      const out = heading(az);
      return {
        sill: out.clone().multiplyScalar(R).setY(BASE + FLOOR * (sillFloor + (i % 2 ? 0 : rng.pick([0, 0, 1]))) + 0.6),
        normal: out.clone().negate(), half: 5.1, height: FLOOR * 3 - 3.4, toLight: toSun, color: sun, reach: 190,
      };
    });
    const heart = new THREE.Vector3(0, 1.5, -4);
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      ...beamUniforms(openings, { air: P.air, phase: 0.5 }),
      uAmbient: { value: new THREE.Color(...lin(...P.ambient)) },
      uLamp: { value: new THREE.Color(...lin(...P.lamp)) },
      uHaze: { value: new THREE.Color(...lin(...P.haze)) },
      uDeep: { value: new THREE.Color(...lin(...P.deep)) },
      uHeart: { value: new THREE.Color(P.glow) },
      uHeartPos: { value: heart },
      uWinA: { value: openings.map((o) => Math.atan2(-o.normal.z, -o.normal.x)) },
      uSkyLow: { value: new THREE.Color(...lin(...P.skyLow)) },
      uSkyHigh: { value: new THREE.Color(...lin(...P.skyHigh)) },
      uCloud: { value: new THREE.Color(...lin(...P.cloud)) },
      uPane: { value: P.pane ?? 0 },
      uWood: { value: new THREE.Color(P.wood) },
      uStone: { value: new THREE.Color(P.stone) },
      uBrass: { value: new THREE.Color(P.brass) },
      uBooks: { value: P.books.map((c) => new THREE.Color(c)) },
      uGlow: { value: new THREE.Color(P.glow) },
    };
    const room = roomGlsl(openings.length);
    const shader = (name, vertexShader, fragment, extra = {}, opts = {}) =>
      new THREE.ShaderMaterial({ name, uniforms: { ...uniforms, ...extra }, vertexShader, fragmentShader: room + fragment, ...opts });
    const add = (mesh) => {
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };

    // --- The wall.
    const top = BASE + (HIGH + 1) * FLOOR;
    const bottom = BASE + LOW * FLOOR;
    const wall = new THREE.CylinderGeometry(R, R, top - bottom, 144, 1, true);
    wall.translate(0, (top + bottom) / 2, 0);
    const wallMesh = add(new THREE.Mesh(wall, shader('ArchiveWall', 'varying vec3 vP;\nvoid main() { vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }', WALL_FS(openings.length), {}, { side: THREE.BackSide })));
    wallMesh.renderOrder = 3; // it is the dearest to draw, so let everything in front hide it first

    const solid = shader('ArchiveSolid', SOLID_VS, SOLID_FS, { uGloss: { value: 0.35 }, uGrain: { value: 0.5 } }, { side: THREE.DoubleSide });
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const v = new THREE.Vector3();

    // --- Galleries, balusters and columns.
    const floors = HIGH - LOW;
    const galleries = new THREE.InstancedMesh(galleryGeometry(P), solid, floors);
    for (let k = 0; k < floors; k++) galleries.setMatrixAt(k, m.makeTranslation(0, BASE + (LOW + 1 + k) * FLOOR, 0));
    add(galleries);
    const posts = [];
    const columns = [];
    for (let f = -5; f <= 6; f++) {
      const y = BASE + f * FLOOR;
      const n = BAYS * 9;
      for (let i = 0; i < n; i++) posts.push(m.makeRotationY((i / n) * Math.PI * 2).setPosition(Math.cos((i / n) * Math.PI * 2) * (RIM + 0.38), y, Math.sin((i / n) * Math.PI * 2) * (RIM + 0.38)).clone());
      for (let i = 0; i < BAYS / 2; i++) {
        const a = (i / (BAYS / 2)) * Math.PI * 2;
        columns.push(m.makeRotationY(-a).setPosition(Math.cos(a) * (RIM + 1.5), y, Math.sin(a) * (RIM + 1.5)).clone());
      }
    }
    const instanced = (g, list, mat = solid) => {
      const mesh = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((x, i) => mesh.setMatrixAt(i, x));
      return add(mesh);
    };
    instanced(balusterGeometry(P), posts);
    instanced(columnGeometry(P), columns);

    // --- Stairs that hang on nothing, with steps missing.
    const stairs = [];
    const turn = rng.sign();
    const stairR = 27;
    const rise = 1.05;
    const start = Math.PI / 2 + turn * rng.range(2.5, 2.9); // so they pass far above and below the eye
    for (let i = -62; i <= 78; i++) {
      const gap = Math.sin(i * 0.31 + 1) > 0.9;
      const loose = rng.next() < 0.1 || gap;
      if (gap && rng.next() < 0.6) continue;
      const a = start + turn * i * 0.092;
      v.set(Math.cos(a) * stairR, 1 + i * rise, Math.sin(a) * stairR);
      if (loose) v.add(new THREE.Vector3(rng.range(-1.5, 1.5), rng.range(-1.6, 0.8), rng.range(-1.5, 1.5)));
      e.set(loose ? rng.range(-0.25, 0.25) : 0, -a + (loose ? rng.range(-0.3, 0.3) : 0), loose ? rng.range(-0.2, 0.2) : 0);
      stairs.push(new THREE.Matrix4().compose(v, q.setFromEuler(e), one));
    }
    {
      const stone = lin(P.stone, 1.1);
      const slab = smoothBox(7.5, 0.5, 3.0, 0, 0, 0);
      const under = new THREE.CylinderGeometry(1.5, 0.35, 1.5, 6);
      under.scale(2.2, 1, 0.8);
      under.translate(0.2, -0.95, 0);
      const nose = smoothBox(7.6, 0.16, 0.14, 0, 0.2, 1.5);
      const nose2 = smoothBox(7.6, 0.16, 0.14, 0, 0.2, -1.5);
      const g = merge([tint(slab, stone), tint(under, stone.map((x) => x * 0.8)), tint(nose, lin(P.brass)), tint(nose2, lin(P.brass))]);
      g.computeVertexNormals();
      instanced(g, stairs);
    }

    // --- The thing in the middle.
    const middle = new THREE.Group();
    scene.add(middle);
    const isBook = rng.next() < 0.6;
    // on a narrow screen it steps back so that all of it fits
    addUpdater((t, camera) => middle.scale.setScalar(clamp(0.52 + camera.aspect * 0.36, 0.66, 1)));
    if (isBook) {
      const W = 11;
      const D = 15.5;
      const { pages, cover, pageH } = greatBook(P, W, D);
      const pageMat = shader('ArchivePages', PAGES_VS, PAGES_FS, {}, { side: THREE.DoubleSide });
      const turnU = { value: 0 };
      const leafMat = shader('ArchiveLeaf', LEAF_VS, PAGES_FS, { uTurn: turnU, uLeaf: { value: new THREE.Vector2(W, pageH(0.25)) } }, { side: THREE.DoubleSide });
      const leaf = new THREE.PlaneGeometry(1, D * 0.98, 18, 1);
      leaf.translate(0.5, 0, 0);
      for (const mesh of [new THREE.Mesh(pages, pageMat), new THREE.Mesh(cover, solid), new THREE.Mesh(leaf, leafMat)]) {
        mesh.frustumCulled = false;
        middle.add(mesh);
      }
      addUpdater((t) => {
        const k = clamp(((t + 4) % 13) / 4.2, 0, 1);
        turnU.value = k * k * (3 - 2 * k);
        middle.position.set(heart.x, heart.y - 1.5 + Math.sin(t * 0.4) * 0.7, heart.z);
        middle.rotation.set(0.72 + Math.sin(t * 0.23) * 0.05, -side * 0.24 + Math.sin(t * 0.11) * 0.14, side * 0.06 + Math.sin(t * 0.31) * 0.04, 'YXZ');
      });
    } else {
      // an armillary sphere, its rings turning about a small bright star
      const brass = lin(P.brass, 1.1);
      const brassMat = shader('ArchiveBrass', SOLID_VS, SOLID_FS, { uGloss: { value: 1.5 }, uGrain: { value: 0.15 } }, { side: THREE.DoubleSide });
      const rings = [];
      const band = (r, w, th, marks) => {
        const prof = [[r - th, -w], [r + th, -w], [r + th, w], [r - th, w], [r - th, -w]].map(([x, y]) => new THREE.Vector2(x, y));
        const body = new THREE.LatheGeometry(prof, 96).toNonIndexed();
        body.computeVertexNormals();
        const parts = [tint(body, brass)];
        for (let i = 0; i < marks; i++) {
          const b = i % 3 ? new THREE.BoxGeometry(th * 4, w * 0.5, 0.12) : new THREE.OctahedronGeometry(w * 0.75);
          b.translate(r, 0, 0);
          b.rotateY((i / marks) * Math.PI * 2);
          parts.push(tint(b, lin(P.brass, i % 3 ? 0.5 : 1.5)));
        }
        return merge(parts);
      };
      const spec = [[11.5, 0.75, 0.14, 24], [10, 0.32, 0.2, 0], [9.2, 0.55, 0.12, 12], [7.2, 0.3, 0.16, 18], [5.6, 0.45, 0.1, 8]];
      for (const [r, w, th, marks] of spec) {
        const mesh = new THREE.Mesh(band(r, w, th, marks), brassMat);
        mesh.frustumCulled = false;
        middle.add(mesh);
        rings.push({ mesh, ax: rng.range(0, 6.28), az: rng.range(0.5, 1.4) * rng.sign(), sp: rng.sign() * rng.range(0.07, 0.17) });
      }
      const core = new THREE.Mesh(new THREE.SphereGeometry(1.7, 24, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(P.glow).multiplyScalar(4), fog: false }));
      middle.add(core);
      const planets = [];
      for (let i = 0; i < 5; i++) {
        const ball = new THREE.Mesh(tint(new THREE.SphereGeometry(rng.range(0.4, 0.95), 20, 14).toNonIndexed(), lin(rng.pick(P.books), 2.4)), brassMat);
        ball.frustumCulled = false;
        middle.add(ball);
        planets.push({ ball, r: [3.4, 4.6, 6.4, 8.2, 13.6][i], a: rng.range(0, 6.28), sp: 0.5 / Math.sqrt(i + 1.5), tilt: rng.range(-0.4, 0.4) });
      }
      uniforms.uHeart.value.multiplyScalar(1.7);
      addUpdater((t) => {
        middle.position.set(heart.x, heart.y + 2.5 + Math.sin(t * 0.4) * 0.6, heart.z);
        rings.forEach((r, i) => r.mesh.rotation.set(r.ax + t * r.sp, t * r.sp * 0.6 + i, r.az + Math.sin(t * 0.1 + i) * 0.2));
        for (const p of planets) {
          const a = p.a + t * p.sp;
          p.ball.position.set(Math.cos(a) * p.r, Math.sin(a) * p.r * p.tilt, Math.sin(a) * p.r);
        }
      });
    }

    // --- Books on the wing, in two streams and a scatter.
    const flockN = 190;
    const flock = new THREE.InstancedBufferGeometry();
    const bookGeo = flyingBook();
    for (const k in bookGeo.attributes) flock.setAttribute(k, bookGeo.attributes[k]);
    flock.setIndex(bookGeo.index);
    flock.instanceCount = flockN;
    {
      const path = new Float32Array(flockN * 4);
      const look = new Float32Array(flockN * 4);
      const way = -turn;
      for (let i = 0; i < flockN; i++) {
        const stream = i < 130;
        const y = rng.range(0, 150);
        // a stream climbs as it turns: its angle follows its height
        const a = stream ? way * (y * 0.062 + (i % 2) * Math.PI) + rng.range(-0.32, 0.32) : rng.range(0, 6.28);
        const r = stream ? rng.range(17, 24.5) : rng.range(12, 40);
        const w = way * (stream ? 0.085 : rng.range(0.03, 0.09) * rng.sign());
        path.set([r, a, y, w], i * 4);
        look.set([rng.range(0.85, 1.55), stream ? 1.05 : rng.range(-0.5, 0.9), rng.next(), rng.next()], i * 4);
      }
      flock.setAttribute('aPath', new THREE.InstancedBufferAttribute(path, 4));
      flock.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
    }
    add(new THREE.Mesh(flock, shader('ArchiveFlock', FLOCK_VS, FLOCK_FS, {}, { side: THREE.DoubleSide })));

    // --- Candles adrift, lamps on the pillars, letters off the page.
    const lights = [];
    const flame = lin('#ffb45c', 2.2);
    const candles = [];
    for (let i = 0; i < 170; i++) {
      const a = rng.range(0, 6.28);
      const r = Math.sqrt(rng.range(0.09, 0.8)) * RIM;
      const y = rng.range(-46, 56);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (z > 22 || (Math.abs(x) < 17 && z > -12 && y < 16 && y > -14)) continue; // not in the eye, nor over the book
      const s = rng.range(0.8, 1.5);
      const seed = rng.next();
      candles.push([x, y, z, s, seed]);
      lights.push({ x, y: y + 1.25 * s, z, kind: 0, seed, size: 5.2 * s, color: flame });
    }
    const lamp = lin(P.lamp[0], 1.5);
    for (let f = -6; f <= 7; f++) {
      for (let i = 0; i < BAYS; i++) {
        const a = (i / BAYS) * Math.PI * 2;
        lights.push({ x: Math.cos(a) * (R - 1.9), y: BASE + (f + 0.62) * FLOOR, z: Math.sin(a) * (R - 1.9), kind: 1, seed: rng.next(), size: 4.4, color: lamp });
      }
    }
    for (let i = 0; i < 220; i++) lights.push({ x: 0, y: 0, z: 0, kind: 2, seed: rng.next(), size: rng.range(0.45, 0.95), speed: rng.range(0.03, 0.05), color: lin(P.spark, 1.5) });
    const scale = { value: 800 };
    scene.add(lightPoints(lights, { uTime: atmo.uniforms.uTime, uScale: scale, uHeartPos: { value: heart } }));
    addUpdater((t, camera, height) => {
      scale.value = height / (2 * Math.tan((camera.fov * DEG) / 2));
    });
    {
      const wax = new THREE.CylinderGeometry(0.2, 0.22, 1.8, 7);
      const dish = new THREE.CylinderGeometry(0.55, 0.3, 0.14, 9);
      dish.translate(0, -0.95, 0);
      const g = merge([tint(wax, [0.9, 0.72, 0.5]), tint(dish, lin(P.brass))]);
      const mesh = new THREE.InstancedMesh(g, shader('ArchiveCandle', SOLID_VS.replace('vec4 w = m', 'float s = aBob;\nvec4 w = m').replace('vP = w.xyz;', 'w.y += sin(uTime * 0.5 + s * 40.0) * 0.5;\nvP = w.xyz;').replace('attribute vec3 color;', 'attribute vec3 color;\nattribute float aBob;\nuniform float uTime;'), SOLID_FS.replace('gl_FragColor', 'col += vC * uLamp * 0.8;\n  gl_FragColor'), { uGloss: { value: 0 }, uGrain: { value: 0 } }), candles.length);
      g.setAttribute('aBob', new THREE.InstancedBufferAttribute(new Float32Array(candles.map((c) => c[4])), 1));
      candles.forEach(([x, y, z, s], i) => mesh.setMatrixAt(i, m.makeScale(s, s, s).setPosition(x, y, z)));
      add(mesh);
    }

    const ph = rng.range(0, 6);
    return {
      post: { exposure: 1.0, bloom: P.bloom ?? [0.42, 0.65, 0.85], vignette: 0.42, grade: P.grade },
      cameraAt(t, pos, target) {
        const a = Math.sin(t * 0.021 + ph) * 0.2;
        const r = 43.5 + Math.sin(t * 0.013) * 1.5;
        const y = 6 + Math.sin(t * 0.027 + ph * 0.7) * 5;
        pos.set(Math.sin(a) * r, y, Math.cos(a) * r);
        target.set(Math.sin(a) * -7, 6 + Math.sin(t * 0.027 + ph * 0.7 + 0.5) * -1.5 + Math.sin(t * 0.017) * 3, -6);
      },
    };
  },
};
