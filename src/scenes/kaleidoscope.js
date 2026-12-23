import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { DEG, clamp, lerp, lin } from '../util.js';

// Looking down a real kaleidoscope. Three long mirrors form a tapering tube with a 30-60-90 degree
// cross-section; every pixel's ray is bounced off them until it reaches the far end, so the symmetry,
// the darkening and the way the pattern bends into a glowing globe are all what mirrors really do.
//
// At the far end lies a thin turning drum of coloured glass, beads, petals and foil. It is drawn each
// frame into small textures: a back layer (already lit from behind), and a front layer kept as two
// parts, the light it lets through and the light it gives back. The ray meets the two layers at
// different depths, which makes the pieces look as thick as they are.

const COARSE = window.matchMedia('(pointer: coarse)').matches;
const H = 1.5; // the mirror triangle's long side; its 30 degree corner sits on the axis
const CELL = [0.433 * H, 0.25 * H]; // middle of the drum: the circle through all three corners
const SPAN = 0.92; // half the width of the drawn square
const TEX = COARSE ? 640 : 1024;

// kinds of piece
const SHARD = 0, BEAD = 1, PETAL = 2, FOIL = 3, CANE = 4, RING = 5, GEM = 6;

const MOODS = {
  jewel: {
    light: lin('#fff0d8', 1.35), plates: ['#1c2f9c', '#7a1238', '#0d5a6c', '#5a1a8c', '#b05a10', '#0f6a44'],
    families: [['#d01038', '#1c48e0', '#1c48e0', '#7a24d8', '#f0a010'], ['#1446d8', '#0c9ab8', '#0fa060', '#e01c58', '#f4b428'], ['#8a24d8', '#e02878', '#1c50e8', '#12a8b8', '#ffa028']], petal: ['#ff7aa0', '#ffb84a', '#c87aff'], foil: ['#ffd070', '#ffe8b8'],
    kinds: [SHARD, SHARD, GEM, GEM, BEAD, BEAD, RING, CANE, PETAL, FOIL], tint: [1.0, 0.975, 0.95], haze: lin('#3a1c50', 0.12),
    post: { exposure: 1.0, bloom: [0.42, 0.7, 0.95], vignette: 0.42, grade: { contrast: 1.08, saturation: 1.12 } },
  },
  garden: {
    light: lin('#fff4e4', 1.2), plates: ['#e88aa4', '#f0c078', '#88b878', '#e8a0c0', '#7ab4a8', '#f0d8a0'],
    families: [['#e83c70', '#f0607c', '#4c9840', '#ffc048', '#ffe4c0'], ['#f07830', '#ffb848', '#e84878', '#5c9c50', '#b04cc0'], ['#d060c0', '#8a60d8', '#ff80a0', '#58a868', '#ffd068']], petal: ['#ff6a90', '#ffb0c0', '#ff9a58', '#ffe08a', '#b86ad0', '#8ac070'], foil: ['#ffdc98', '#ffd0c0'],
    kinds: [PETAL, PETAL, PETAL, PETAL, SHARD, BEAD, BEAD, GEM, RING, FOIL], tint: [1.0, 0.98, 0.955], haze: lin('#6a3850', 0.16),
    post: { exposure: 0.92, bloom: [0.3, 0.7, 1.0], vignette: 0.4, grade: { contrast: 1.1, saturation: 1.14 } },
  },
  tide: {
    light: lin('#e8f6ff', 1.3), plates: ['#0c3c88', '#0a6a80', '#1a2468', '#128a90', '#3058b8', '#0c5468'],
    families: [['#10a8c0', '#1458d8', '#60e0d8', '#2430b8', '#d8f4ff'], ['#0c8c80', '#18b8b0', '#2068e0', '#a090f8', '#f4c0d4'], ['#1c50d0', '#5a48d8', '#20b0d0', '#a8e8f0', '#f0a8c0']], petal: ['#a8e8f0', '#b8b8ff', '#f8d0e0'], foil: ['#e4f0ff', '#c8e8f0'],
    kinds: [SHARD, SHARD, BEAD, BEAD, BEAD, RING, RING, GEM, PETAL, CANE, FOIL], tint: [0.955, 0.985, 1.0], haze: lin('#0c3458', 0.14),
    post: { exposure: 1.02, bloom: [0.42, 0.7, 0.95], vignette: 0.42, grade: { contrast: 1.08, saturation: 1.1 } },
  },
  ember: {
    light: lin('#ffd8a0', 1.2), plates: ['#5a0c10', '#2a0a20', '#7a2408', '#3a0c34', '#8a3c08', '#1c1030'],
    families: [['#f03c10', '#c81024', '#ff9410', '#7a1450', '#ffc438'], ['#c01030', '#701c80', '#ff6420', '#f0a018', '#38186c'], ['#ff7a14', '#d82414', '#a01038', '#ffb830', '#14406c']], petal: ['#ff8038', '#ffc050', '#e03858'], foil: ['#ffc860', '#ffe0a0', '#ffa860'],
    kinds: [SHARD, GEM, GEM, BEAD, FOIL, FOIL, FOIL, CANE, CANE, RING, PETAL], tint: [1.0, 0.965, 0.92], haze: lin('#4a1408', 0.13),
    post: { exposure: 1.1, bloom: [0.5, 0.7, 0.9], vignette: 0.44, grade: { contrast: 1.08, saturation: 1.08 } },
  },
};

// ---------------------------------------------------------------------------------------------
// The drum: every piece is a card cut to shape in the shader. As the drum turns, a piece rides up one
// side and, when it is too high, tumbles back down and comes to rest somewhere new.

const PIECE_VS = /* glsl */ `
  attribute vec4 aA; // kind, size, seed, phase
  attribute vec3 aTint;
  uniform float uTime;
  uniform float uRide;
  varying vec2 vQ; varying vec3 vT; varying vec2 vK; varying vec2 vRot; varying float vTilt;
  float h1(float n) { return fract(sin(n * 91.345 + 7.13) * 4758.5453); }
  void main() {
    float seed = aA.z;
    float u = uTime * uRide * (0.85 + 0.3 * h1(seed + 0.4)) + aA.w * 40.0;
    float k = floor(u);
    float f = u - k;
    float fall = smoothstep(0.8, 1.0, f);
    float climb = min(f / 0.8, 1.0);
    float r0 = ${(0.86).toFixed(2)} * sqrt(h1(seed + k * 1.7)) ;
    float r1 = ${(0.86).toFixed(2)} * sqrt(h1(seed + (k + 1.0) * 1.7));
    float b0 = 6.2831 * h1(seed * 1.3 + k * 2.3);
    float b1 = 6.2831 * h1(seed * 1.3 + (k + 1.0) * 2.3);
    vec2 from = r0 * vec2(cos(b0 + 0.7), sin(b0 + 0.7));
    vec2 rest = r0 * vec2(cos(b0 + 0.7 * climb), sin(b0 + 0.7 * climb));
    vec2 next = r1 * vec2(cos(b1), sin(b1));
    vec2 c = mix(rest, next, fall) + vec2(0.0, 0.05) * sin(fall * 3.14159);
    float spin = 6.2831 * h1(seed + 3.1) + 0.7 * (k + climb) + fall * 0.7 + (h1(seed + k + 5.0) - 0.5) * 0.0;
    spin += 2.6 * (h1(seed * 2.0 + 0.7) - 0.5) * (k + fall); // a turn of its own with each tumble
    vTilt = sin(fall * 6.2831) * 0.9 + 0.3 * sin(uTime * 0.13 + seed * 20.0);
    vec2 q = position.xy * 1.35;
    vQ = q;
    vec2 p = q * aA.y;
    p.x *= 1.0 - 0.55 * abs(sin(fall * 3.14159));
    float cs = cos(spin); float sn = sin(spin);
    p = vec2(cs * p.x - sn * p.y, sn * p.x + cs * p.y);
    vRot = vec2(cs, sn);
    vT = aTint; vK = vec2(aA.x, seed);
    gl_Position = vec4((c + p) / ${SPAN.toFixed(3)}, 0.0, 1.0);
  }`;

const PIECE_FS = NOISE_GLSL + /* glsl */ `
  uniform float uTime;
  uniform float uPass; // 0: light let through (multiplied on), 1: light given back (added), 2: lit from behind, laid over what is below
  uniform vec3 uLit;
  uniform float uDrop; // soft shadow round front pieces
  varying vec2 vQ; varying vec3 vT; varying vec2 vK; varying vec2 vRot; varying float vTilt;
  float sh(float n) { return fract(sin((vK.y + n) * 78.233) * 43758.5453); }
  float shape(vec2 q, int k) {
    if (k == ${SHARD}) {
      float d = -9.0;
      for (int i = 0; i < 6; i++) {
        float a = (float(i) + 0.62 * (sh(float(i)) - 0.5)) * 1.0472;
        d = max(d, dot(q, vec2(cos(a), sin(a))) - 0.56 - 0.36 * sh(float(i) + 9.0));
      }
      return d;
    }
    if (k == ${BEAD}) return length(q) - 0.9;
    if (k == ${PETAL}) {
      float y = clamp(q.y * 0.5 + 0.5, 0.0, 1.0);
      float w = 0.62 * pow(max(sin(3.14159 * pow(max(y, 1e-3), 0.72)), 1e-4), 0.72);
      return max(abs(q.x + 0.12 * sin(q.y * 2.0 + vK.y * 9.0)) - w, abs(q.y) - 1.0) * 0.8;
    }
    if (k == ${FOIL}) {
      float a = atan(q.y, abs(q.x) < 1e-4 ? 1e-4 : q.x);
      float n = 5.0 + floor(sh(2.0) * 3.0);
      return length(q) - (0.62 + 0.3 * cos(a * n));
    }
    if (k == ${CANE}) return length(vec2(max(abs(q.x) - 0.9, 0.0), q.y + 0.1 * sin(q.x * 1.6 + vK.y * 7.0))) - 0.12;
    if (k == ${RING}) return abs(length(q) - 0.68) - 0.2;
    float d = -9.0;
    for (int i = 0; i < 4; i++) { float a = (float(i) + 0.5) * 0.7854; d = max(d, abs(dot(q, vec2(cos(a), sin(a)))) - 0.84); }
    return d;
  }
  vec2 turn(vec2 v) { return vec2(vRot.x * v.x - vRot.y * v.y, vRot.y * v.x + vRot.x * v.y); }
  float glint(vec3 n, vec3 l, float p) { vec3 h = normalize(l + vec3(0.0, 0.0, 1.0)); return pow(max(dot(n, h), 1e-4), p); }
  void main() {
    int k = int(vK.x + 0.5);
    vec2 q = vQ;
    float d = shape(q, k);
    vec2 g = vec2(dFdx(d), dFdy(d)); // which way the edge faces, already in the drum's own frame
    g /= max(length(g), 1e-5);
    float px = max(fwidth(q.x) + fwidth(q.y), 1e-4) * 0.6;
    float in1 = 1.0 - smoothstep(-px, px, d);
    vec3 T = vec3(1.0);
    vec3 E = vec3(0.0);
    vec3 tint = uPass < 0.5 ? mix(max(vT, vec3(0.004)), vec3(1.0), 0.1) : max(vT, vec3(0.004));
    float bev = k == ${GEM} ? 0.34 : k == ${SHARD} ? 0.11 : 0.2;
    float edge = clamp(-d / bev, 0.0, 1.0);
    vec3 n = normalize(vec3(g * (1.0 - edge) * 1.3 + vec2(vTilt * 0.28, 0.0), 1.0));
    vec3 L1 = normalize(vec3(-0.5, 0.75, 0.55));
    vec3 L2 = normalize(vec3(0.8, -0.2, 0.5));
    if (k == ${SHARD}) {
      // cut glass plate: streaks and seeds inside, a bright and a dark bevel
      float st = dsNoise(q * vec2(1.6, 5.0) + vK.y * 40.0) * 0.6 + dsNoise(q * vec2(4.0, 15.0) + vK.y * 11.0) * 0.4;
      float pool = smoothstep(-0.9, 0.9, dot(turn(q), vec2(0.4, -0.8)));
      T = pow(tint, vec3(0.7 + 0.75 * st + 0.3 * (1.0 - edge) + 0.35 * (1.0 - pool))) * (0.5 + 0.95 * pool * pool);
      float side = dot(n.xy, vec2(-0.55, 0.8));
      T *= 1.0 + (1.0 - edge) * (1.5 * max(side, 0.0) - 0.75 * max(-side, 0.0));
      T *= 0.8 + 0.5 * st;
      vec2 sd = fract(q * 3.1 + vK.y * 7.0) - 0.5;
      T *= 1.0 + 0.5 * smoothstep(0.09, 0.05, abs(length(sd) - 0.07)) * step(0.72, dsHash12(floor(q * 3.1 + vK.y * 7.0)));
      E = vec3(1.0) * (glint(n, L1, 70.0) * 0.55 + glint(n, L2, 90.0) * 0.3) * (1.0 - edge * 0.7);
    } else if (k == ${BEAD}) {
      float r = min(length(q) / 0.9, 1.0);
      float z = sqrt(max(1.0 - r * r, 1e-4));
      n = vec3(turn(q / 0.9), z);
      vec2 w = turn(q);
      T = pow(tint, vec3(0.35 + 1.25 * z));
      T *= (0.22 + 0.95 * smoothstep(0.0, 0.5, z)) * (1.0 + 1.7 * exp(-dot(w - vec2(0.24, -0.36), w - vec2(0.24, -0.36)) * 5.5));
      float hole = 1.0 - smoothstep(0.1, 0.16, length(q));
      T *= 1.0 - 0.45 * hole * step(0.5, sh(4.0));
      E = vec3(1.0) * (glint(n, L1, 110.0) * 2.2 + glint(n, L2, 60.0) * 0.35) + tint * 0.1 * pow(max(1.0 - z, 1e-4), 2.0);
    } else if (k == ${PETAL}) {
      float y = q.y * 0.5 + 0.5;
      float a = q.x / (0.35 + 0.5 * y);
      float vein = pow(max(abs(sin(a * 9.0 + q.y * 0.8)), 1e-3), 0.4) * 0.65 + 0.35 * dsNoise(vec2(a * 22.0, q.y * 2.5) + vK.y * 30.0);
      vec3 heart = mix(tint, vec3(1.0, 0.86, 0.45), 0.7);
      vec3 body = mix(heart, tint, smoothstep(0.02, 0.45, y));
      T = pow(max(body, vec3(0.01)), vec3(0.95 + 0.8 * (1.0 - vein))) * (0.45 + 0.6 * vein) * (0.8 + 0.25 * smoothstep(0.0, 0.35, -d));
      E = body * 0.05 + vec3(1.0) * glint(n, L1, 14.0) * 0.05;
    } else if (k == ${FOIL}) {
      // beaten leaf: opaque, each dent catching the light at its own moment
      T = vec3(0.0);
      vec2 c = q * 5.5 + vK.y * 13.0;
      vec2 id = floor(c);
      vec3 h = dsHash33(vec3(id, vK.y * 10.0));
      vec3 dn = normalize(vec3((h.xy - 0.5) * 0.95 + (dsHash33(vec3(floor(c * 0.5), 3.0)).xy - 0.5) * 0.5, 0.85));
      dn.xy = turn(dn.xy);
      dn = normalize(dn + vec3(n.xy * 0.7 + vec2(vTilt * 0.5, 0.0), 0.0));
      float sky = 0.16 + 0.42 * pow(max(dn.y * 0.5 + 0.5, 1e-3), 3.0);
      E = tint * (sky + 1.4 * glint(dn, L1, 14.0) + 0.7 * glint(dn, L2, 22.0)) + vec3(1.0, 0.95, 0.85) * glint(dn, L1, 90.0) * 1.7;
    } else if (k == ${CANE}) {
      float y = clamp((q.y + 0.1 * sin(q.x * 1.6 + vK.y * 7.0)) / 0.12, -1.0, 1.0);
      float z = sqrt(max(1.0 - y * y, 1e-4));
      n = normalize(vec3(turn(vec2(0.0, y)), z + 0.02));
      float tw = smoothstep(0.1, 0.5, sin(q.x * 16.0 + asin(y * 0.99) * 1.4));
      vec3 c = mix(tint, vec3(0.95, 0.92, 0.86), tw * 0.8);
      T = pow(c, vec3(0.4 + 0.9 * z)) * (0.35 + 0.8 * smoothstep(0.0, 0.6, z)) * (1.0 + 0.7 * exp(-pow(abs(y + 0.35) * 4.0, 2.0)));
      E = vec3(1.0) * glint(n, L1, 80.0) * 1.1;
    } else if (k == ${RING}) {
      float y = clamp((length(q) - 0.68) / 0.2, -1.0, 1.0);
      float z = sqrt(max(1.0 - y * y, 1e-4));
      vec2 o = q / max(length(q), 1e-3);
      n = normalize(vec3(turn(o * y), z + 0.02));
      T = pow(tint, vec3(0.3 + 1.2 * z)) * (0.3 + 0.9 * smoothstep(0.0, 0.6, z)) * (1.0 + 0.9 * max(-dot(n.xy, vec2(-0.5, 0.75)), 0.0));
      E = vec3(1.0) * (glint(n, L1, 70.0) * 1.3 + glint(n, L2, 70.0) * 0.4);
    } else {
      // a brilliant-cut stone: table, star and girdle facets, each its own depth of colour
      float a = atan(q.y, abs(q.x) < 1e-4 ? 1e-4 : q.x);
      float s = floor(a / 0.7854 + 0.5);
      float r = length(q);
      float half1 = fract(a / 0.7854 + 0.5) - 0.5;
      float table = step(max(abs(dot(q, vec2(0.924, 0.383))), max(abs(dot(q, vec2(0.383, 0.924))), max(abs(dot(q, vec2(-0.383, 0.924))), abs(dot(q, vec2(-0.924, 0.383)))))), 0.42);
      float kite = step(abs(half1) * 1.25 + 0.42, r);
      float fa = (s + (table > 0.5 ? 0.0 : kite * 0.5 * sign(half1))) * 0.7854;
      float slope = table > 0.5 ? 0.0 : mix(0.75, 0.42, kite);
      n = normalize(vec3(turn(vec2(cos(fa), sin(fa))) * slope + vec2(vTilt * 0.3, 0.0), 1.0));
      float tone = dsHash12(vec2(s + 9.0 + kite * 3.0 * sign(half1) + table * 20.0, vK.y * 50.0));
      // the pavilion seen through the table
      float pav = table * (0.5 + 0.5 * step(0.0, sin(a * 8.0))) * smoothstep(0.02, 0.3, r);
      T = pow(tint, vec3(0.45 + 1.1 * tone + 0.35 * pav)) * (0.55 + 1.0 * tone + 0.6 * max(dot(n.xy, vec2(-0.5, 0.8)), 0.0));
      E = vec3(1.0) * (glint(n, L1, 40.0) * 0.9 + glint(n, L2, 60.0) * 0.6) + tint * 0.05;
    }
    if (uPass > 1.5) {
      float rim = exp(-max(d, 0.0) * 14.0) * 0.45 * (1.0 - in1); // a shadow where one plate lies on another
      vec3 c = uLit * min(T, vec3(2.6)) + E * 0.35;
      gl_FragColor = vec4(c * in1, in1 * 0.86 + rim);
    } else if (uPass < 0.5) {
      float drop = uDrop * 0.5 * exp(-max(d, 0.0) * 9.0);
      gl_FragColor = vec4(mix(vec3(1.0 - drop), min(T, vec3(3.0)), in1), 1.0);
    } else gl_FragColor = vec4(min(E, vec3(6.0)) * in1, 1.0);
  }`;

function pieces(rng, P, layer, glass) {
  const a = [];
  const tint = [];
  const add = (kind, size, hex) => {
    a.push(kind, size, rng.next(), rng.next());
    const c = lin(hex);
    tint.push(...(kind === FOIL ? c : c.map((v) => clamp(v * 1.05 + 0.012, 0, 1))));
  };
  if (layer === 'back') {
    for (let i = 0; i < 34; i++) add(i % 5 ? SHARD : PETAL, rng.range(0.2, 0.42), i % 3 ? rng.pick(glass) : P.plates[(i / 3) % P.plates.length]);
    for (let i = 0; i < 22; i++) add(rng.pick([SHARD, GEM, PETAL]), rng.range(0.12, 0.24), rng.pick(glass));
  } else {
    const n = 56;
    for (let i = 0; i < n; i++) {
      const kind = rng.pick(P.kinds);
      const big = 1 - i / n;
      const size = { [SHARD]: [0.05, 0.17], [BEAD]: [0.025, 0.085], [PETAL]: [0.09, 0.2], [FOIL]: [0.03, 0.09], [CANE]: [0.12, 0.26], [RING]: [0.04, 0.1], [GEM]: [0.05, 0.13] }[kind];
      add(kind, lerp(size[0], size[1], big * rng.range(0.6, 1)), rng.pick(kind === PETAL ? P.petal : kind === FOIL ? P.foil : glass));
    }
    for (let i = 0; i < 34; i++) add(BEAD, rng.range(0.012, 0.026), rng.pick([...glass, ...P.foil]));
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(new Float32Array(a), 4));
  g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(tint), 3));
  g.instanceCount = a.length / 4;
  return g;
}

function createDrum(rng, P, renderer) {
  const time = { value: 0 };
  const make = (geometry, pass, drop) => {
    const over = pass === 2;
    const m = new THREE.ShaderMaterial({
      name: 'KaleidoscopePiece',
      uniforms: { uTime: time, uRide: { value: 0.045 }, uPass: { value: pass }, uDrop: { value: drop }, uLit: { value: new THREE.Color(...P.light) } },
      vertexShader: PIECE_VS, fragmentShader: PIECE_FS,
      depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: pass ? THREE.OneFactor : THREE.ZeroFactor, blendDst: over ? THREE.OneMinusSrcAlphaFactor : pass ? THREE.OneFactor : THREE.SrcColorFactor,
    });
    const mesh = new THREE.Mesh(geometry, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = pass;
    return mesh;
  };
  const target = () => new THREE.WebGLRenderTarget(TEX, TEX, { type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, depthBuffer: false });
  const glass = rng.pick(P.families); // a few colours that sing together, not the whole box
  const back = pieces(rng, P, 'back', glass);
  const front = pieces(rng, P, 'front', glass);
  const jobs = [
    { rt: target(), clear: new THREE.Color(...lin(P.plates[0], 1)), meshes: [make(back, 2, 0)] },
    { rt: target(), clear: new THREE.Color(1, 1, 1), meshes: [make(front, 0, 1)] },
    { rt: target(), clear: new THREE.Color(0, 0, 0), meshes: [make(front, 1, 0)] },
  ];
  for (const j of jobs) { j.scene = new THREE.Scene(); j.scene.add(...j.meshes); }
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const old = new THREE.Color();
  return {
    textures: jobs.map((j) => j.rt.texture),
    draw(t) {
      time.value = t;
      const before = renderer.getRenderTarget();
      renderer.getClearColor(old);
      const alpha = renderer.getClearAlpha();
      for (const j of jobs) {
        renderer.setRenderTarget(j.rt);
        renderer.setClearColor(j.clear, 1);
        renderer.clear();
        renderer.render(j.scene, cam);
      }
      renderer.setRenderTarget(before);
      renderer.setClearColor(old, alpha);
    },
    dispose() {
      back.dispose();
      front.dispose();
      for (const j of jobs) { j.rt.dispose(); j.meshes.forEach((m) => m.material.dispose()); }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The mirrors

const MIRROR_FS = NOISE_GLSL + /* glsl */ `
  uniform float uTime;
  uniform sampler2D uBack; uniform sampler2D uThrough; uniform sampler2D uGiven;
  uniform vec3 uTint; uniform vec3 uHaze; uniform vec3 uLight;
  uniform float uD;      // how long the tube is
  uniform float uK;      // how much it tapers
  uniform float uPix;
  uniform float uRoll;
  varying vec3 vDir;
  const int BOUNCES = 22;
  vec2 cellUv(vec2 p) { return (p - vec2(${CELL[0].toFixed(4)}, ${CELL[1].toFixed(4)})) / ${SPAN.toFixed(3)} * 0.5 + 0.5; }
  void main() {
    vec3 rd = normalize(vDir);
    vec3 p = cameraPosition;
    rd.xy = mat2(cos(uRoll), sin(uRoll), -sin(uRoll), cos(uRoll)) * rd.xy; // the eye stays put, the tube turns
    // the three mirrors, as planes facing in: two run through the axis, the third leans in with depth
    float w = ${(0.866 * H).toFixed(4)};
    float s0 = 1.0 + uK * uD;
    const vec3 N0 = vec3(0.0, 1.0, 0.0);
    const vec3 N1 = vec3(0.5, -0.8660254, 0.0);
    float nl = sqrt(1.0 + w * w * uK * uK);
    vec3 N2 = vec3(-1.0, 0.0, w * uK) / nl;
    float O2 = w * s0 / nl;
    vec3 keep = vec3(1.0);
    vec3 add = vec3(0.0);
    float path = 0.0;
    bool hit = false;
    float seams = 0.0;
    for (int i = 0; i < BOUNCES; i++) {
      float best = rd.z < -1e-4 ? (-uD - p.z) / rd.z : 1e5;
      vec3 nn = vec3(0.0);
      vec3 dn = vec3(dot(rd, N0), dot(rd, N1), dot(rd, N2));
      vec3 tt = max(-vec3(dot(p, N0), dot(p, N1), dot(p, N2) + O2) / min(dn, vec3(-1e-5)), vec3(0.0));
      if (dn.x < -1e-5 && tt.x < best) { best = tt.x; nn = N0; }
      if (dn.y < -1e-5 && tt.y < best) { best = tt.y; nn = N1; }
      if (dn.z < -1e-5 && tt.z < best) { best = tt.z; nn = N2; }
      if (best > 9e4) break;
      p += rd * best;
      path += best;
      if (dot(nn, nn) < 0.5) { hit = true; break; }
      if (p.z > 3.0) break;
      // where two mirrors meet there is a hairline, and their faces are never perfectly clean
      float s = 1.0 + uK * (p.z + uD);
      float c0 = length(p.xy);
      float c1 = length(p.xy - vec2(w * s, 0.0));
      float c2 = length(p.xy - vec2(w, ${(0.5 * H).toFixed(4)}) * s);
      float edge = min(c0, min(c1, c2));
      float wide = 0.004 + path * uPix;
      seams += (1.0 - smoothstep(wide * 0.5, wide * 1.6, edge)) * 0.4 * min(1.0, 0.012 / wide) * keep.g * smoothstep(2.0, 4.0, path);
      float smear = dsNoise(vec2(p.z * 2.6, dot(p.xy, vec2(3.0, 5.0))));
      add += uHaze * keep * smear * smear * 0.3;
      keep *= uTint * 0.965;
      rd = reflect(rd, nn);
      p += nn * 1e-4;
    }
    vec3 col = vec3(0.0);
    if (hit) {
      vec2 slant = rd.xy / max(-rd.z, 0.12);
      float foot = path * uPix / max(-rd.z, 0.12);
      float lod = log2(max(foot * ${(TEX / (2 * SPAN)).toFixed(1)}, 1e-3));
      lod = max(lod - 0.25, 0.0);
      vec2 a = cellUv(p.xy + slant * 0.03);
      vec2 b = cellUv(p.xy + slant * 0.15);
      vec3 back = textureLod(uBack, b, lod).rgb;
      vec3 through = textureLod(uThrough, a, lod).rgb;
      vec3 given = textureLod(uGiven, a, lod).rgb;
      col = back * through + given;
      // the lamp behind the drum is not quite even
      col *= 0.82 + 0.4 * dsNoise(p.xy * 1.3 + uTime * 0.05);
      // the ends of the mirrors: a fine dark line with a lit bevel
      float d0 = p.y;
      float d1 = 0.5 * p.x - 0.8660254 * p.y;
      float d2 = w - p.x;
      float e = max(min(d0, min(d1, d2)), 0.0);
      float lw = 0.0035 + foot * 0.6;
      col *= 1.0 - 0.6 * (1.0 - smoothstep(lw * 0.4, lw * 1.5, e)) * min(1.0, 0.012 / lw);
      col += uLight * 0.05 * exp(-e * 60.0);
      col *= mix(0.55, 1.0, smoothstep(0.1, 0.75, -rd.z)); // glass seen aslant is deeper
    } else {
      col = textureLod(uBack, vec2(0.5), 9.0).rgb * 0.05;
    }
    col = col * keep * (0.86 + 0.5 * exp(-dot(vDir.xy, vDir.xy) * 5.0 / max(vDir.z * vDir.z, 0.05))) + add + seams * uLight * 0.045;
    gl_FragColor = vec4(max(col, 0.0), 1.0);
  }`;

export default {
  id: 'kaleidoscope',
  title: 'Kaleidoscope',
  subtitle: 'Coloured glass tumbling between mirrors, never the same twice',
  swatch: ['#2438d8', '#ffb030'],
  seed: 10,
  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = MOODS[rng.pick(['jewel', 'tide', 'garden', 'ember'])];
    atmo.set({ zenith: '#000000', horizon: '#000000', ground: '#000000', glow: [0, 8, 0, 0.1], horizonGlow: 0, fog: { density: 0 } });
    for (const o of scene.children) o.visible = false; // no sky in here
    const drum = createDrum(rng, P, renderer);
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uBack: { value: drum.textures[0] }, uThrough: { value: drum.textures[1] }, uGiven: { value: drum.textures[2] },
      uTint: { value: new THREE.Vector3(...P.tint) }, uHaze: { value: new THREE.Color(...P.haze) }, uLight: { value: new THREE.Color(...P.light) },
      uD: { value: 4 }, uK: { value: 0.16 }, uPix: { value: 0.0015 }, uRoll: { value: 0 },
    };
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      name: 'KaleidoscopeMirrors',
      uniforms,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vec3 v = vec3(position.x / projectionMatrix[0][0], position.y / projectionMatrix[1][1], -1.0);
          vDir = (vec4(v, 0.0) * viewMatrix).xyz;
          gl_Position = vec4(position.xy, 0.5, 1.0);
        }`,
      fragmentShader: MIRROR_FS,
      depthTest: false, depthWrite: false,
    }));
    mesh.frustumCulled = false;
    mesh.dispose = () => drum.dispose();
    scene.add(mesh);
    drum.draw(0);
    addUpdater((t, cam, h) => (uniforms.uPix.value = (2 * Math.tan((cam.fov * DEG) / 2)) / h));
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        // the eye wanders a little inside the tube, always between the mirrors
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const s = t * 0.05;
        uniforms.uD.value = lerp(4.1, 5.6, tall) + 0.25 * Math.sin(s * 0.7);
        uniforms.uK.value = lerp(0.118, 0.12, tall);
        const r = 0.3 + 0.07 * Math.sin(s);
        const a = (15 + 7 * Math.sin(s * 0.8 + 1)) * DEG;
        pos.set(Math.cos(a) * r, Math.sin(a) * r, 0);
        target.set(pos.x * 0.1, pos.y * 0.1, -uniforms.uD.value);
        // the whole scope turns slowly in the hand
        uniforms.uRoll.value = 0.26 + t * 0.012;
      },
      update(t) {
        drum.draw(t);
      },
    };
  },
};
