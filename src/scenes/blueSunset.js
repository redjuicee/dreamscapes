import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { boulder } from '../flora.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, heading, lerp, lin, ridged2, smoothstep, sunDirection } from '../util.js';

// Dusk on a red desert world. Its fine dust scatters blue light forwards, so the sky is butterscotch
// everywhere except round the sun, where it turns blue. A small rover has stopped to watch.
//
// One unit is half a metre. The ground carries its shade in vertex colours (sun, sky, rock) and does
// the lighting, the ripples and the wheel tracks per pixel. Rocks and rover throw their long shadows
// through one small shadow map drawn once, looking along the light.

const COARSE = window.matchMedia('(pointer: coarse)').matches;
const ROVER = { x: -7.4, z: -21.5, turn: -0.3, bend: 0.036 }; // the tracks swing in from the right and turn to face the sun
const trackAt = (z) => ROVER.x + ROVER.turn * (z - ROVER.z) + ROVER.bend * (z - ROVER.z) ** 2;

const col = (hex, k = 1) => new THREE.Color(...lin(hex, k));

const MOODS = {
  dusk: {
    az: 13, el: 5.2, key: [13, 6.2], keyC: lin('#dfeaff', 7.4), sky: lin('#c98e62', 0.5), ground: lin('#7a4028', 0.22), side: lin('#7fb0f0', 0.42),
    atmo: { zenith: col('#a8683c', 0.6), horizon: col('#e09a5c', 0.72), ground: col('#5a3020', 0.5), skyCurve: 1.1, sunColor: col('#3f94ff', 1.3), glow: [1.15, 9, 70, 0.52], horizonGlow: 0.36, fog: { density: 0.00042, falloff: 0.004, base: 0, noise: [0.35, 0.004, 0.02, 0.01] }, clouds: { cover: 0.37, scale: 1.5, lit: col('#ffdcc0', 0.85), shade: col('#a8683c', 0.6), opacity: 0.45, height: 0.12, wind: [0.002, 0.001] } },
    devils: 0.5, dust: [lin('#ffe0c0', 0.5), 0.35], lamp: 0.35, moons: 0,
    post: { exposure: 0.98, bloom: [0.42, 0.65, 0.95], godRays: { strength: 0.4, threshold: 1.5, tint: '#a8d0ff' }, vignette: 0.4, grade: { contrast: 1.08, saturation: 1.1 } },
  },
  afterglow: {
    az: 11, el: -1.6, key: [11, 7.5], keyC: lin('#6fa4f0', 2.6), sky: lin('#7a6078', 0.36), ground: lin('#4a2a2c', 0.16), side: lin('#4f8ae8', 0.5),
    atmo: { zenith: col('#2a1f3a', 0.36), horizon: col('#a8604c', 0.6), ground: col('#1c1218', 0.5), skyCurve: 0.9, sunColor: col('#4a98ff', 1.25), glow: [1.25, 13, 0, 0.42], horizonGlow: 0.55, fog: { density: 0.00036, falloff: 0.005, base: 0 }, clouds: { cover: 0.4, scale: 1.4, lit: col('#9cc4ff', 0.75), shade: col('#54405c', 0.4), opacity: 0.5, height: 0.12, wind: [0.002, 0.001] }, stars: 0.9, milkyWay: 0.25 },
    devils: 0.35, dust: [lin('#a8c4ff', 0.4), 0.3], lamp: 1.6, moons: 1,
    post: { exposure: 1.18, bloom: [0.5, 0.65, 0.85], vignette: 0.42, grade: { contrast: 1.08, saturation: 1.12, lift: '#06040e' } },
  },
  storm: {
    az: 9, el: 11, key: [9, 11], keyC: lin('#ffe6c4', 5.4), sky: lin('#e0a468', 0.72), ground: lin('#8a4a28', 0.3), side: lin('#ffd9a0', 0.3),
    atmo: { zenith: col('#b8784a', 0.75), horizon: col('#e6aa6c', 0.86), ground: col('#8a4a28', 0.6), skyCurve: 1.2, sunColor: col('#a8d0ff', 0.9), glow: [0.42, 10, 40, 0.55], horizonGlow: 0.25, fog: { density: 0.0011, falloff: 0.0036, base: 0, tint: [col('#d8925a', 0.7), 0.35], noise: [0.7, 0.003, 0.05, 0.02] }, clouds: { cover: 0.5, scale: 1.1, lit: col('#ffe0b4', 0.95), shade: col('#c48850', 0.7), opacity: 0.45, height: 0.1, wind: [0.006, 0.002] } },
    devils: 1.1, dust: [lin('#ffe0b0', 0.6), 0.55], lamp: 0, moons: 0,
    post: { exposure: 0.86, bloom: [0.35, 0.65, 1.0], godRays: { strength: 0.4, threshold: 1.7, tint: '#ffe8c8' }, vignette: 0.38, grade: { contrast: 1.12, saturation: 1.08 } },
  },
  night: {
    az: 16, el: -14, key: [-34, 24], keyC: lin('#98bcff', 1.5), sky: lin('#50609c', 0.55), ground: lin('#3a3040', 0.25), side: lin('#5070b0', 0.24),
    atmo: { zenith: col('#0a1026', 0.36), horizon: col('#4a3c50', 0.34), ground: col('#0a0810', 0.4), skyCurve: 0.55, sunColor: col('#3f7ce0', 0.5), glow: [0.4, 6, 0, 0.42], horizonGlow: 0.6, fog: { density: 0.00026, falloff: 0.006, base: 0 }, stars: 1.35, milkyWay: 2.0, milkyAxis: new THREE.Vector3(0.72, 0.5, 0.42) },
    devils: 0, dust: [lin('#a8c4ff', 0.3), 0.25], lamp: 2.2, moons: 2,
    post: { exposure: 1.3, bloom: [0.5, 0.65, 0.8], vignette: 0.44, grade: { contrast: 1.08, saturation: 1.12, lift: '#03050e' } },
  },
};

// ---------------------------------------------------------------------------------------------
// The shape of the land

function planLand(noise) {
  // dunes with a long windward back and a short steep lee, their crests wandering
  const dune = (x, z, ax, az, len, sharp) => {
    let p = (x * ax + z * az) / len + 0.55 * noise.noise(x / (len * 2.6) + 4, z / (len * 2.6)) + 0.12 * noise.noise(x / (len * 0.7), z / (len * 0.7) + 9);
    p -= Math.floor(p);
    return p < sharp ? smoothstep(0, 1, p / sharp) ** 1.15 : 1 - smoothstep(0, 1, (p - sharp) / (1 - sharp));
  };
  return (x, z) => {
    const d = Math.hypot(x, z + 20);
    const calm = smoothstep(26, 120, d); // the flat the rover crossed
    let h = 0.9 * noise.noise(x / 34, z / 34) * (0.35 + 0.65 * calm) + 5 * fbm2(noise, x / 260 + 7, z / 260, 3) * calm;
    h += dune(x, z, 0.2, -1, 92, 0.72) * 9.5 * calm * (0.45 + 0.55 * smoothstep(-0.3, 0.4, noise.noise(x / 210, z / 210 + 50)));
    const far = smoothstep(200, 620, d);
    h += dune(x, z, -0.14, -1, 250, 0.74) * 24 * far;
    // one crescent dune close by on the right, one low swell on the left
    const cx = (x - 45) / 27;
    const cz = (z + 46) / 17;
    const u = cx * 0.96 + cz * 0.28;
    const v = cz * 0.96 - cx * 0.28 + 0.35 * u * u - 0.2;
    const back = v > 0 ? Math.exp(-v * v * 1.1) : Math.exp(-v * v * 7);
    h += 6 * back * Math.exp(-(u ** 4) * 0.55);
    h += 2.8 * Math.exp(-(((x + 34) / 20) ** 2) - ((z + 36) / 26) ** 2);
    // tables of old rock
    const m = noise.noise(x / 900 + 11, z / 900 + 3) + 0.24 * noise.noise(x / 210, z / 210);
    const ring = smoothstep(800, 1150, d) * (1 - smoothstep(2350, 2750, d));
    const open = smoothstep(0.02, 0.2, Math.abs(x / Math.max(-z, 1) - 0.21)); // leave the sun a gap
    const t = smoothstep(0.2, 0.34, m) * 0.55 + smoothstep(0.36, 0.44, m) * 0.45;
    h += t * ring * open * (105 + 40 * noise.noise(x / 600, z / 600));
    return h;
  };
}

// ---------------------------------------------------------------------------------------------
// Light

const MARS = /* glsl */ `
  uniform vec3 uKey;
  uniform vec3 uKeyC;
  uniform vec3 uSkyC;
  uniform vec3 uGroundC;
  uniform vec3 uSideC;
  uniform sampler2D uShade;
  uniform vec3 uShadeC;
  uniform vec3 uShadeU;
  uniform vec3 uShadeV;
  uniform vec2 uShadeSize;
  uniform vec3 uLampPos;
  uniform vec3 uLampDir;
  uniform float uLamp;
  // 1 in the light, 0 in the long shadow of a rock or the rover; softer the further it falls
  float keyShade(vec3 p, float bias) {
    vec3 q = p - uShadeC;
    vec2 uv = vec2(dot(q, uShadeU), dot(q, uShadeV)) / uShadeSize;
    vec2 b = abs(uv);
    if (max(b.x, b.y) > 0.98) return 1.0;
    float d = dot(q, uKey) + bias;
    uv = uv * 0.5 + 0.5;
    float spin = dsHash12(gl_FragCoord.xy) * 6.283;
    float gap = 0.0;
    float hits = 0.0;
    for (int i = 0; i < 5; i++) {
      float a = spin + float(i) * 2.4;
      vec2 o = vec2(cos(a), sin(a)) * 0.35 * sqrt((float(i) + 0.5) / 5.0) / uShadeSize;
      float z = textureLod(uShade, uv + o, 0.0).r;
      if (z > d) { gap += z - d; hits += 1.0; }
    }
    float w = hits > 0.0 ? clamp(gap / hits * 0.011, 0.03, 0.5) : 0.08;
    float s = 0.0;
    for (int i = 0; i < 9; i++) {
      float a = spin + float(i) * 2.4;
      vec2 o = vec2(cos(a), sin(a)) * w * sqrt((float(i) + 0.5) / 9.0) / uShadeSize;
      s += textureLod(uShade, uv + o, 0.0).r > d ? 0.0 : 1.0;
    }
    return s / 9.0;
  }
  vec3 marsAmbient(vec3 n) {
    vec3 side = vec3(uKey.x, 0.0, uKey.z);
    side /= max(length(side), 1e-3);
    float s = max(dot(n, side) * 0.5 + 0.5, 0.0);
    return mix(uGroundC, uSkyC, n.y * 0.5 + 0.5) + uSideC * s * s;
  }
  vec3 lampLight(vec3 p, vec3 n) {
    if (uLamp <= 0.0) return vec3(0.0);
    vec3 d = p - uLampPos;
    float l = max(length(d), 0.3);
    d /= l;
    float cone = smoothstep(0.8, 0.97, dot(d, uLampDir));
    return vec3(1.0, 0.72, 0.42) * uLamp * cone * (0.25 + 0.75 * max(-dot(n, d), 0.0)) * 60.0 / (12.0 + l * l);
  }
`;

const GROUND_VS = /* glsl */ `
  attribute vec3 color;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vView;
  void main() {
    vP = position; vN = normal; vC = color;
    vec4 mv = viewMatrix * vec4(position, 1.0);
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;

const GROUND_FS = NOISE_GLSL + ATMO_GLSL + MARS + /* glsl */ `
  uniform vec3 uSand;
  uniform vec3 uSandDark;
  uniform vec3 uRock;
  uniform float uBlow;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vView;
  const vec2 ROV = vec2(${ROVER.x.toFixed(2)}, ${ROVER.z.toFixed(2)});

  const float TURN = ${ROVER.turn.toFixed(3)};
  const float BEND = ${ROVER.bend.toFixed(3)};

  // wind ripples: sharp crests, round troughs, forking here and there
  float ripples(vec2 q, float patchy) {
    float w = dsNoise(q * 0.11) * 5.2 + dsNoise(q * 0.41 + 7.0) * 1.7;
    float s = abs(sin((q.y * 0.97 + q.x * 0.24) * 1.75 + w));
    float t = abs(sin((q.y * 0.9 - q.x * 0.36) * 4.3 + w * 1.4 + 1.0));
    return ((1.0 - s) * 0.17 + (1.0 - t) * 0.028) * patchy;
  }
  float swells(vec2 q) {
    float w = dsNoise(q * 0.018 + 3.0) * 9.0 + dsNoise(q * 0.07) * 2.0;
    return (1.0 - abs(sin((q.y + q.x * 0.2) * 0.23 + w))) * 0.9;
  }
  // across the wheel tracks (x) and along them (y)
  vec2 track(vec2 q) {
    float dz = q.y - ROV.y;
    float u = q.x - (ROV.x + TURN * dz + BEND * dz * dz);
    float sl = TURN + 2.0 * BEND * dz;
    return vec2(u / sqrt(1.0 + sl * sl), dz * sqrt(1.0 + sl * sl));
  }
  float relief(vec2 q, float patchy) {
    float h = ripples(q, patchy);
    vec2 t = track(q);
    if (t.y > -2.6 && abs(t.x) < 4.0) {
      float e = abs(abs(t.x) - 2.0);
      float in1 = 1.0 - smoothstep(0.32, 0.46, e + 0.07 * dsNoise(q * 3.0));
      float berm = exp(-pow(abs(e - 0.55) * 6.0, 2.0)) * 0.07;
      float tread = 0.03 * smoothstep(-0.2, 0.5, sin(t.y * 7.5 + abs(e) * 5.0));
      h = mix(h * (1.0 - 0.5 * exp(-e * e * 2.0)) + berm, -0.07 + tread, in1);
    }
    return h;
  }
  void main() {
    float dist = max(length(vView), 0.1);
    vec2 q = vP.xz;
    float px = max(max(length(dFdx(vP)), length(dFdy(vP))), 1e-4);
    vec3 n = vN / max(length(vN), 1e-4);
    float ao = clamp(vC.g, 0.0, 1.5);
    float sun = clamp(vC.r / max(vC.g, 1e-3), 0.0, 1.0);
    float rocky = clamp(vC.b / max(vC.g, 1e-3), 0.0, 1.0);
    float n1 = dsNoise(q * 0.045 + 11.0);
    float n2 = dsNoise(q * 0.5);
    float n3 = dsNoise(q * 3.1 + 5.0);
    float patchy = smoothstep(0.2, 0.5, n1 + 0.12) * (1.0 - rocky);
    float near = 1.0 - smoothstep(0.16, 0.7, px);
    float mid = (1.0 - smoothstep(0.9, 5.0, px)) * (1.0 - rocky) * smoothstep(40.0, 110.0, dist);
    vec2 g = vec2(0.0);
    if (near > 0.0) {
      float e = 0.035 + px * 0.5;
      float h0 = relief(q, patchy);
      g += near * vec2(relief(q + vec2(e, 0.0), patchy) - h0, relief(q + vec2(0.0, e), patchy) - h0) / e;
      // grit
      float gr = 1.0 - smoothstep(0.02, 0.12, px);
      g += gr * 0.22 * vec2(dsNoise(q * 9.0) - 0.5, dsNoise(q * 9.0 + 40.0) - 0.5);
    }
    if (mid > 0.0) {
      float e = 0.5 + px * 0.5;
      float h0 = swells(q);
      g += mid * vec2(swells(q + vec2(e, 0.0)) - h0, swells(q + vec2(0.0, e)) - h0) / e;
    }
    // pebbles on the bare patches
    float peb = 0.0;
    if (px < 0.12) {
      vec2 c = q * 1.9;
      vec2 id = floor(c);
      vec3 h = dsHash33(vec3(id, 5.0));
      vec2 d = fract(c) - 0.25 - 0.5 * h.xy;
      float r = 0.06 + 0.2 * h.z * h.z;
      float keep = step(0.35 + 0.6 * patchy, dsHash12(id + 3.0));
      float s = 1.0 - dot(d, d) / (r * r);
      if (s > 0.0 && keep > 0.5) { peb = 1.0 - smoothstep(0.05, 0.12, px); g += -d / r * 1.3 * peb; }
    }
    vec3 N = normalize(vec3(n.x - g.x * n.y, n.y, n.z - g.y * n.y));
    vec3 alb = mix(uSandDark, uSand, clamp(0.25 + 0.55 * n1 + 0.3 * n2 + 0.18 * (n3 - 0.5), 0.0, 1.0));
    // layered rock on the tables and the rim
    float bed = dsNoise(vec2(vP.y * 0.16 + 2.0 * dsNoise(q * 0.006), 3.0)) * 0.6 + dsNoise(vec2(vP.y * 0.5, q.x * 0.01)) * 0.4;
    float crag = dsNoise3(vec3(q * 0.035, vP.y * 0.02));
    alb = mix(alb, uRock * (0.5 + 0.9 * bed) * (0.6 + 0.7 * crag), rocky);
    alb = mix(alb, uRock * (0.6 + 0.8 * dsHash12(floor(q * 1.9))), peb);
    float lit = max(dot(N, uKey), 0.0);
    // ripples too fine to see still catch the low light
    lit = mix(lit, lit * 0.75 + 0.09, (1.0 - near) * (1.0 - rocky) * 0.8);
    float sh = sun * lit > 0.002 ? sun * keyShade(vP + n * 0.05, -0.35) : 0.0;
    vec3 V = -normalize((vec4(vView, 0.0) * viewMatrix).xyz);
    vec3 H = uKey + V;
    H /= max(length(H), 1e-3);
    float sheen = pow(max(dot(N, H), 0.0), 14.0) * 0.045 * (1.0 - rocky);
    vec3 col = alb * (uKeyC * lit * sh + marsAmbient(N) * (0.35 + 0.65 * ao) + lampLight(vP, N)) + uKeyC * sheen * sh * 0.5;
    // sand snaking along just above the ground
    if (uBlow > 0.0) {
      vec2 w = vec2(q.x * 0.32 - uTime * 1.9, q.y * 0.05 + sin(q.x * 0.05) * 0.4 - uTime * 0.16);
      float st = smoothstep(0.52, 0.86, dsNoise(w) * 0.65 + dsNoise(w * vec2(2.3, 3.1) + 5.0) * 0.45) * smoothstep(0.35, 0.7, dsNoise(q * 0.02 - uTime * 0.05));
      col = mix(col, uSand * (uKeyC * 0.16 * sun + uSkyC * 1.2 + uSideC * 0.4), st * uBlow * smoothstep(5.0, 30.0, dist) * 0.5);
    }
    gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
  }`;

// ---------------------------------------------------------------------------------------------
// The far wall of the crater

function createRim(noise, sunAz, material) {
  const cols = 220;
  const rows = 22;
  const pos = [];
  const col = [];
  const index = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const az = lerp(-72, 72, i / cols);
    const d = heading(az);
    const v = j / rows;
    const r = lerp(3300, 5200, v);
    const x = d.x * r, z = d.z * r;
    const spur = ridged2(noise, x / 700 + 3, z / 700, 4);
    const top = 300 + 130 * noise.noise(az / 16, 2) + 60 * noise.noise(az / 4.5, 8) - 150 * Math.exp(-(((az - sunAz) / 13) ** 2));
    const face = smoothstep(0.05, 0.62, v + (spur - 0.5) * 0.35);
    const h = -14 + top * face * (0.72 + 0.4 * spur) * (1 - 0.35 * smoothstep(0.72, 1, v)) + 14 * noise.noise(x / 130, z / 130) * face;
    pos.push(x, h, z);
    const rock = smoothstep(0.08, 0.3, face);
    col.push(1, 1, rock);
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
    index.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  if (g.attributes.normal.getY(cols * 3) < 0) { // keep the normals looking up whichever way the strip was wound
    const n = g.attributes.normal.array;
    for (let i = 0; i < n.length; i++) n[i] = -n[i];
  }
  const m = new THREE.Mesh(g, material);
  m.frustumCulled = false;
  return m;
}

// ---------------------------------------------------------------------------------------------
// The rover: an original little machine with solar wings like a beetle's
// kinds: 0 paint, 1 wheel, 2 solar cells, 3 gold foil, 4 glass, 5 dark metal

function roverGeometry() {
  const b = builder();
  const white = [0.86, 0.83, 0.78];
  const metal = [0.3, 0.28, 0.27];
  const dark = [0.12, 0.11, 0.11];
  const gold = [0.85, 0.5, 0.16];
  for (const s of [-1, 1]) {
    for (const z of [-2.35, 0.1, 2.35]) {
      b.at(s * 2.0, 0.66, z, 0, 0, Math.PI / 2);
      b.lathe(0, 0, 0, [[0.3, -0.36], [0.62, -0.4], [0.66, -0.34], [0.66, 0.34], [0.62, 0.4], [0.3, 0.36]], 26, metal, 1);
      b.lathe(0, 0, 0, [[0.1, -0.3], [0.3, -0.2], [0.3, 0.2], [0.1, 0.3]], 12, dark, 5);
      for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; b.rod([[0.1 * Math.cos(a), 0, 0.1 * Math.sin(a)], [0.6 * Math.cos(a), 0, 0.6 * Math.sin(a)]], 0.035, metal, 5, 0, 4); }
    }
    b.home();
    const x = s * 1.62;
    b.rod([[s * 1.95, 0.66, 2.35], [x, 1.3, 2.1], [x, 1.95, 0.9], [x, 1.25, -0.7], [s * 1.95, 0.66, 0.1]], 0.1, metal, 5, 0, 7);
    b.rod([[x, 1.3, -0.75], [x, 1.45, -1.7], [s * 1.95, 0.66, -2.35]], 0.09, metal, 5, 0, 7);
    b.at(s * 1.5, 1.95, 0.9, 0, 0, Math.PI / 2).lathe(0, 0, 0, [[0, -0.2], [0.24, -0.2], [0.24, 0.2], [0, 0.2]], 12, dark, 5);
    b.home();
  }
  // body: a foil-wrapped tub under a white deck with cut corners
  const tub = [[-1.2, 1.7], [1.2, 1.7], [1.38, 2.6], [-1.38, 2.6]];
  const zs = [-1.95, 2.0];
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = tub[i];
    const [x1, y1] = tub[(i + 1) % 4];
    b.quad([x0, y0, zs[0]], [x1, y1, zs[0]], [x1, y1, zs[1]], [x0, y0, zs[1]], gold, 3);
  }
  b.quad([-1.2, 1.7, zs[1]], [1.2, 1.7, zs[1]], [1.38, 2.6, zs[1]], [-1.38, 2.6, zs[1]], gold, 3);
  b.quad([1.2, 1.7, zs[0]], [-1.2, 1.7, zs[0]], [-1.38, 2.6, zs[0]], [1.38, 2.6, zs[0]], gold, 3);
  b.box(0, 2.68, 0, 3.0, 0.16, 4.3, white, 0);
  b.box(0.1, 2.95, 1.45, 1.5, 0.42, 0.95, white, 0);
  b.box(-0.75, 2.88, -1.2, 0.7, 0.28, 0.9, metal, 5);
  // wings: two fans of cells, lifted at the tips
  for (const s of [-1, 1]) {
    const N = 7;
    const at = (a, r) => [s * (1.35 + Math.sin(a) * r * 0.98), 2.82 + Math.sin(a) * r * 0.2, 0.15 - Math.cos(a) * r];
    for (let i = 0; i < N; i++) {
      const a0 = 0.16 + ((Math.PI - 0.32) * i) / N + 0.02;
      const a1 = 0.16 + ((Math.PI - 0.32) * (i + 1)) / N - 0.02;
      const q = [at(a0, 0.25), at(a0, 2.3), at(a1, 2.3), at(a1, 0.25)];
      b.quad(...(s > 0 ? q : [q[3], q[2], q[1], q[0]]), [0.03, 0.05, 0.12], 2);
      b.rod([at(a0 - 0.02, 0.2), at(a0 - 0.02, 2.36), at(a1 + 0.02, 2.36)], 0.035, white, 0, 0, 4);
    }
    b.rod([at(Math.PI - 0.16, 0.2), at(Math.PI - 0.16, 2.36)], 0.035, white, 0, 0, 4);
  }
  // dish, whip antenna, folded arm, lamps
  b.at(-0.85, 3.5, 1.5, 0.5, -0.75, 0);
  b.lathe(0, 0, 0, [[0.02, -0.22], [0.32, -0.16], [0.6, 0.0], [0.74, 0.16]], 24, white, 0);
  b.rod([[0, -0.2, 0], [0, 0.35, 0]], 0.03, metal, 5, 0, 5);
  b.home();
  b.rod([[-0.85, 2.7, 1.6], [-0.85, 3.4, 1.55]], 0.06, metal, 5);
  b.rod([[1.2, 2.75, 1.7], [1.25, 5.3, 1.95]], 0.022, metal, 5, 0, 4);
  b.rod([[-0.9, 2.2, -1.95], [-1.05, 2.5, -2.7], [0.35, 2.35, -2.95], [0.5, 1.9, -2.7]], 0.085, white, 0, 0, 6);
  b.box(0.5, 1.75, -2.7, 0.34, 0.36, 0.34, metal, 5);
  for (const s of [-1, 1]) b.box(s * 1.05, 2.42, -2.06, 0.3, 0.2, 0.12, [1, 0.8, 0.55], 5, 1);
  b.box(1.3, 2.85, 1.95, 0.1, 0.12, 0.1, [1, 0.25, 0.12], 5, 1);
  // mast
  b.rod([[0.7, 2.7, -1.4], [0.7, 5.5, -1.4]], 0.11, white, 0, 0, 9);
  b.rod([[0.7, 4.1, -1.4], [1.05, 4.25, -1.4], [1.05, 4.6, -1.4]], 0.04, metal, 5);
  const body = b.geometry();
  // the head, turning on top
  const h = builder();
  h.box(0, 0.35, 0, 1.15, 0.52, 0.62, white, 0);
  h.box(0, 0.64, -0.08, 1.25, 0.06, 0.86, white, 0);
  h.lathe(0, 0, 0, [[0.16, -0.1], [0.16, 0.1]], 10, metal, 5);
  for (const [x, r] of [[-0.28, 0.2], [0.3, 0.13]]) {
    h.at(x, 0.35, -0.31, 0, -Math.PI / 2, 0);
    h.lathe(0, 0, 0, [[r * 1.2, -0.02], [r * 1.2, 0.18], [r, 0.18], [r, 0.06]], 18, dark, 5);
    h.lathe(0, 0, 0, [[r, 0.07], [0.001, 0.12]], 18, [0.02, 0.05, 0.09], 4);
  }
  return { body, head: h.geometry() };
}

const PROP_FS = NOISE_GLSL + ATMO_GLSL + MARS + /* glsl */ `
  uniform vec3 uSand;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vView; varying vec3 vO; varying vec2 vK;
  void main() {
    vec3 V = cameraPosition - vP;
    V /= max(length(V), 1e-3);
    vec3 n = vN / max(length(vN), 1e-4);
    if (dot(n, V) < 0.0) n = -n;
    vec3 alb = vC;
    float gloss = 0.12;
    float shine = 24.0;
    float mirror = 0.03;
    if (vK.x < 0.5) { // dusty paint, with panel seams
      float seam = min(abs(fract(vO.x * 0.9 + 0.5) - 0.5), abs(fract(vO.z * 0.7 + 0.2) - 0.5));
      alb *= 0.72 + 0.28 * smoothstep(0.0, 0.03, seam);
      mirror = 0.05;
    } else if (vK.x < 1.5) { // wheels: cleats
      float r = length(vO.yz - vec2(0.66, floor((vO.z + 3.6) / 2.4) * 2.4 - 2.35));
      float a = vO.z * 11.0 + vO.x * 3.0 * sign(vO.x);
      alb *= 0.55 + 0.6 * smoothstep(-0.1, 0.5, sin(a * 1.7 + vO.y * 9.0));
      gloss = 0.5; mirror = 0.1;
    } else if (vK.x < 2.5) { // solar cells
      vec2 c = abs(fract(vO.xz * 2.7) - 0.5);
      float line = smoothstep(0.44, 0.48, max(c.x, c.y));
      alb = mix(alb, vec3(0.32, 0.34, 0.38), line);
      gloss = 0.8; shine = 60.0; mirror = 0.22;
    } else if (vK.x < 3.5) { // crumpled foil
      vec3 q = vO * 3.4;
      vec3 k = vec3(dsNoise3(q), dsNoise3(q + 17.0), dsNoise3(q + 31.0)) - 0.5;
      n = normalize(n + k * 1.1);
      gloss = 1.6; shine = 18.0; mirror = 0.5;
    } else if (vK.x < 4.5) { gloss = 2.0; shine = 200.0; mirror = 0.6; } else { gloss = 0.4; mirror = 0.12; }
    // dust has settled on everything that faces up
    float dust = smoothstep(0.35, 0.95, n.y) * (0.35 + 0.4 * dsNoise(vO.xz * 2.0)) * (vK.x > 3.5 && vK.x < 4.5 ? 0.0 : 1.0);
    dust = max(dust, (1.0 - smoothstep(0.4, 1.5, vO.y)) * 0.4 * step(vK.y, 0.5));
    alb = mix(alb, uSand * 0.8, dust * 0.7);
    float sh = keyShade(vP + n * 0.12, -0.5);
    vec3 H = uKey + V;
    H /= max(length(H), 1e-3);
    vec3 col = alb * (uKeyC * 0.5 * max(dot(n, uKey), 0.0) * sh + marsAmbient(n) * 1.5);
    col += uKeyC * gloss * 0.12 * pow(max(dot(n, H), 0.0), shine) * sh * (1.0 - dust);
    // it mirrors the sky in front of it
    vec3 r = reflect(-V, n);
    float fr = mirror + (1.0 - mirror) * pow(max(1.0 - max(dot(n, V), 0.0), 1e-4), 5.0);
    vec3 env = r.y > -0.05 ? atmoBase(normalize(vec3(r.x, max(r.y, 0.02), r.z))) : uGroundC * 1.4;
    col += (vK.x > 2.5 && vK.x < 3.5 ? vC : vec3(1.0)) * env * fr * (1.0 - dust * 0.8);
    col += vC * vK.y * (0.6 + 3.2 * min(uLamp, 2.0));
    gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
  }`;

const PROP_VS = /* glsl */ `
  attribute vec3 color; attribute vec2 aInfo;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vView; varying vec3 vO; varying vec2 vK;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vP = w.xyz; vN = mat3(modelMatrix) * normal; vC = color; vO = position; vK = aInfo;
    vec4 mv = viewMatrix * w;
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;

const ROCK_VS = /* glsl */ `
  varying vec3 vP; varying vec3 vN; varying vec3 vView; varying float vS; varying float vUp;
  void main() {
    vec4 w = instanceMatrix * vec4(position, 1.0);
    vP = w.xyz; vN = mat3(instanceMatrix) * normal; vS = instanceMatrix[3].x + instanceMatrix[3].z; vUp = position.y;
    vec4 mv = viewMatrix * w;
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const ROCK_FS = NOISE_GLSL + ATMO_GLSL + MARS + /* glsl */ `
  uniform vec3 uRock; uniform vec3 uSand;
  varying vec3 vP; varying vec3 vN; varying vec3 vView; varying float vS; varying float vUp;
  void main() {
    vec3 n = vN / max(length(vN), 1e-4);
    float px = max(max(length(dFdx(vP)), length(dFdy(vP))), 1e-4);
    float f = 1.0 - smoothstep(0.03, 0.2, px);
    vec3 k = vec3(dsNoise3(vP * 5.0), dsNoise3(vP * 5.0 + 9.0), dsNoise3(vP * 5.0 + 23.0)) - 0.5;
    n = normalize(n + k * 0.75 * f);
    // broken faces: lean on the flat of each triangle
    vec3 fn = cross(dFdx(vP), dFdy(vP));
    fn /= max(length(fn), 1e-9);
    if (dot(fn, n) < 0.0) fn = -fn;
    n = normalize(mix(n, fn, 0.62) + vec3(0.0, 1e-3, 0.0));
    float g = dsNoise3(vP * 2.2);
    vec3 alb = uRock * (0.55 + 0.7 * g + 0.35 * fract(abs(vS) * 0.37));
    alb *= 0.75 + 0.4 * dsNoise(vec2(vP.y * 7.0, g * 3.0));
    alb = mix(alb, uSand * 0.85, smoothstep(0.5, 0.95, n.y) * 0.65);
    float foot = 0.45 + 0.55 * smoothstep(-0.28, 0.12, vUp);
    float sh = keyShade(vP + n * 0.15, -0.6);
    vec3 V = cameraPosition - vP; V /= max(length(V), 1e-3);
    vec3 H = uKey + V; H /= max(length(H), 1e-3);
    vec3 col = alb * (uKeyC * 0.5 * max(dot(n, uKey), 0.0) * sh + marsAmbient(n) * foot + lampLight(vP, n)) + uKeyC * 0.02 * pow(max(dot(n, H), 0.0), 20.0) * sh;
    gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
  }`;

function placeRocks(rng, noise, heightAt, near, count, center, spread) {
  const out = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0, tries = 0; i < count && tries < count * 20; tries++) {
    const r = near ? 7 + spread * rng.next() ** 1.1 : 60 + spread * rng.next() ** 1.4;
    const a = rng.range(-1, 1) * (near ? 1.35 : 0.95);
    const x = center[0] + Math.sin(a) * r;
    const z = center[1] - Math.cos(a) * r;
    if (noise.noise(x / 26 + 60, z / 26) + rng.range(-0.5, 0.7) < 0.12) continue;
    const u = Math.abs(x - trackAt(z));
    if (z > ROVER.z - 4 && u < 3.4 * Math.hypot(1, ROVER.turn + 2 * ROVER.bend * (z - ROVER.z))) continue;
    if (Math.hypot(x - ROVER.x, z - ROVER.z) < 6) continue;
    const big = rng.next();
    const k = near ? 0.25 + 1.9 * big ** 6 + 0.55 * big * big : 0.9 + 4.5 * big ** 5;
    if (near && r < 13 && k > 0.8) continue;
    e.set(rng.range(-0.25, 0.25), rng.range(0, 6.28), rng.range(-0.25, 0.25));
    m.compose(new THREE.Vector3(x, heightAt(x, z) + k * 0.12, z), q.setFromEuler(e), new THREE.Vector3(k * rng.range(0.8, 1.4), k * rng.range(0.7, 1.05), k * rng.range(0.8, 1.3)));
    out.push(m.clone());
    i++;
  }
  return out;
}

// Draw the casters once, looking along the light, and keep how far towards the sun each point is.
function bakeShade(renderer, casters, key, center, half) {
  const U = new THREE.Vector3(0, 1, 0).cross(key).normalize();
  const V = key.clone().cross(U).normalize();
  const cam = new THREE.OrthographicCamera(-half[0], half[0], half[1], -half[1], 1, 900);
  cam.matrixAutoUpdate = false;
  cam.matrix.makeBasis(U, V, key).setPosition(center.clone().addScaledVector(key, 450));
  cam.matrixWorld.copy(cam.matrix);
  cam.matrixWorldInverse.copy(cam.matrix).invert();
  const fs = 'uniform vec3 uKey; uniform vec3 uC; varying vec3 vP; void main() { gl_FragColor = vec4(dot(vP - uC, uKey), 0.0, 0.0, 1.0); }';
  const uniforms = { uKey: { value: key }, uC: { value: center } };
  const make = (inst) => new THREE.ShaderMaterial({ uniforms, side: THREE.DoubleSide, fragmentShader: fs, vertexShader: `varying vec3 vP; void main() { vec4 w = ${inst ? 'instanceMatrix' : 'modelMatrix'} * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }` });
  const plain = make(false);
  const inst = make(true);
  const scene = new THREE.Scene();
  for (const c of casters) {
    const m = c.isInstancedMesh ? new THREE.InstancedMesh(c.geometry, inst, c.count) : new THREE.Mesh(c.geometry, plain);
    if (c.isInstancedMesh) m.instanceMatrix = c.instanceMatrix;
    else { m.matrixAutoUpdate = false; m.matrix.copy(c.matrixWorld); }
    m.frustumCulled = false;
    scene.add(m);
  }
  const rt = new THREE.WebGLRenderTarget(2048, 512, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const before = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  renderer.setRenderTarget(rt);
  renderer.setClearColor(new THREE.Color(-4000, 0, 0), 1);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.setRenderTarget(before);
  renderer.setClearColor(clear, alpha);
  plain.dispose();
  inst.dispose();
  return { rt, U, V };
}

// ---------------------------------------------------------------------------------------------
// Dust devils: tall thin whirls wandering across the plain

function createDevils(atmo, P, rng, heightAt) {
  const list = P.devils > 1 ? [[-20, 420, 190, 13], [31, 1050, 330, 24], [-9, 1500, 420, 30], [40, 700, 170, 11]] : [[-24, 1300, 300, 21], [32, 1050, 250, 17]];
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  const foot = [];
  const size = [];
  for (const [az, r, h, w] of list) {
    const d = heading(az + rng.range(-3, 3));
    foot.push(d.x * r, heightAt(d.x * r, d.z * r) - 3, d.z * r, rng.next());
    size.push(w, h);
  }
  g.setAttribute('aFoot', new THREE.InstancedBufferAttribute(new Float32Array(foot), 4));
  g.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(size), 2));
  g.instanceCount = list.length;
  const m = new THREE.ShaderMaterial({
    name: 'DustDevils',
    transparent: true, depthWrite: false,
    uniforms: { ...atmo.uniforms, uDust: { value: new THREE.Color(...lin('#d08a5a')) }, uKeyC: { value: new THREE.Color(...P.keyC) }, uSkyC: { value: new THREE.Color(...P.sky) }, uSideC: { value: new THREE.Color(...P.side) }, uAmount: { value: P.devils } },
    vertexShader: /* glsl */ `
      attribute vec4 aFoot; attribute vec2 aSize;
      uniform float uTime;
      varying vec2 vQ; varying float vS; varying vec3 vView; varying float vAsp;
      void main() {
        vec3 c = aFoot.xyz;
        c.x += sin(uTime * 0.02 + aFoot.w * 6.0) * 46.0;
        vec3 toCam = cameraPosition - c; toCam.y = 0.0; toCam /= max(length(toCam), 1.0);
        vec3 side = vec3(toCam.z, 0.0, -toCam.x);
        vec3 p = c + side * position.x * aSize.x * 4.0 + vec3(0.0, position.y * aSize.y, 0.0);
        vQ = position.xy; vS = aFoot.w; vAsp = aSize.y / aSize.x;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uDust; uniform vec3 uKeyC; uniform vec3 uSkyC; uniform vec3 uSideC; uniform float uAmount;
      varying vec2 vQ; varying float vS; varying vec3 vView; varying float vAsp;
      void main() {
        float y = vQ.y;
        float t = uTime;
        float sway = 0.55 * sin(y * 3.2 + t * 0.21 + vS * 9.0) * y + 0.13 * sin(y * 9.0 - t * 0.5 + vS * 4.0) * y;
        float x = vQ.x * 4.0 - sway * 1.6;
        float w = 0.3 + 1.0 * y * y + 0.5 * exp(-y * 22.0) + 0.35 * y;
        float r = abs(x) / w;
        if (r > 1.6 || y > 0.999) discard;
        // the wall of the tube is what you see: strongest near its two edges
        float tube = exp(-pow(abs(r - 0.72) * 2.6, 2.0)) * 0.75 + 0.55 * (1.0 - smoothstep(0.2, 1.25, r));
        float a = asin(clamp(x / (w * 1.62), -0.99, 0.99));
        float n = dsNoise(vec2(a * 2.2 + t * 1.1 + vS * 30.0, y * vAsp * 0.8 - t * 0.35)) * 0.6 + dsNoise(vec2(a * 5.0 + t * 1.8, y * vAsp * 2.1 - t * 0.6 + 8.0)) * 0.4;
        float al = tube * smoothstep(0.18, 0.75, n + 0.12) * (1.0 - smoothstep(0.35, 1.0, y)) * smoothstep(1.6, 1.0, r) * uAmount;
        al += 0.6 * exp(-y * 26.0) * (1.0 - smoothstep(0.3, 1.5, abs(x) * 0.7)) * uAmount * n;
        vec3 col = mix(uDust, vec3(0.7, 0.6, 0.52), uAmount > 1.0 ? 0.0 : 0.45) * (uAmount > 1.0 ? 0.62 : 1.0) * (uKeyC * (0.1 + 0.1 * n) + uSkyC * 1.3 + uSideC * 0.5);
        gl_FragColor = vec4(atmoFog(col, vView), clamp(al * 0.85, 0.0, 0.9));
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1002;
  return mesh;
}

// Two small lumpy moons
function createMoons(P, keyDir) {
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  const a = P.moons > 1 ? sunDirection(-17, 19) : sunDirection(-9, 14.5);
  const b = P.moons > 1 ? sunDirection(20, 15.5) : sunDirection(3.5, 21);
  g.setAttribute('aDir', new THREE.InstancedBufferAttribute(new Float32Array([a.x, a.y, a.z, 210, b.x, b.y, b.z, 88]), 4));
  g.instanceCount = 2;
  const m = new THREE.ShaderMaterial({
    name: 'TwoMoons',
    transparent: true, depthWrite: false,
    uniforms: { uL: { value: keyDir } },
    vertexShader: /* glsl */ `
      attribute vec4 aDir; varying vec2 vQ; varying float vS;
      varying vec3 vR; varying vec3 vU; varying vec3 vD;
      void main() {
        vD = aDir.xyz;
        vR = normalize(cross(vD, vec3(0.0, 1.0, 0.0)));
        vU = cross(vR, vD);
        vQ = position.xy; vS = aDir.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + vD * 9000.0 + (vR * position.x + vU * position.y) * aDir.w * 1.5, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uL; varying vec2 vQ; varying float vS; varying vec3 vR; varying vec3 vU; varying vec3 vD;
      void main() {
        vec2 q = vQ * 1.5;
        float an = atan(q.y, abs(q.x) < 1e-4 ? 1e-4 : q.x);
        float r = length(q * vec2(0.92, 1.1)) / (0.93 + 0.07 * sin(an * 2.0 + vS) + 0.035 * sin(an * 5.0 + vS));
        float px = max(fwidth(r), 1e-4);
        float disc = 1.0 - smoothstep(1.0 - px * 1.5, 1.0, r);
        float z = sqrt(max(1.0 - r * r, 1e-4));
        vec3 n = vec3(q, z);
        // craters
        float h = 0.0;
        for (int i = 0; i < 3; i++) {
          float s = 2.2 * pow(1.9, float(i));
          vec2 c = q * s + vS;
          vec2 o = dsHash33(vec3(floor(c), 3.0)).xy * 0.5 + 0.25;
          vec2 d = fract(c) - o;
          float l = length(d) / 0.24;
          n.xy += d * 4.0 * (1.0 - smoothstep(0.7, 1.0, l)) * 0.35;
          h += 0.12 * (1.0 - smoothstep(0.6, 1.0, l));
        }
        n = normalize(n);
        vec3 l = vec3(dot(uL, vR), dot(uL, vU), 0.42);
        l = normalize(l);
        float lit = smoothstep(-0.05, 0.75, dot(n, l));
        vec3 col = vec3(0.92, 0.85, 0.78) * (0.02 + 0.8 * lit) * (0.8 + 0.3 * dsNoise(q * 3.0) - h);
        float halo = exp(-max(length(q) - 1.0, 0.0) * 9.0) * 0.1 * (1.0 - smoothstep(1.2, 1.5, length(q)));
        gl_FragColor = vec4(mix(vec3(0.6, 0.7, 0.95), col, disc), max(disc, halo));
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001;
  return mesh;
}

export default {
  id: 'blue-sunset',
  title: 'Blue Sunset',
  subtitle: 'A small rover watching the sun go down blue over a red desert',
  swatch: ['#a85a3a', '#7ab0e0'],
  seed: 2,
  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = MOODS[rng.pick(['dusk', 'afterglow', 'storm', 'night'])];
    const sunDir = sunDirection(P.az, P.el);
    const key = sunDirection(...P.key);
    atmo.set({ ...P.atmo, sunDir });

    // --- the land: a fine patch underfoot, a coarse plain, and the crater's far wall
    const shape = planLand(noise);
    const one = [1, 1, 1];
    const zero = [0, 0, 0];
    const steep = (x, z, h, nx, ny, nz, S) => [S, 1, smoothstep(0.93, 0.8, ny) * smoothstep(300, 700, Math.hypot(x, z)) + 0.9 * smoothstep(34, 60, h) * smoothstep(700, 1000, Math.hypot(x, z)) * 0.5];
    const bake = { atmo, albedo: steep, sunDir: key, sun: zero, sky: one, ground: one };
    const NEAR = 230;
    const mid = [4, -84];
    const near = buildTerrain({ ...bake, size: NEAR, segments: COARSE ? 160 : 220, center: mid, height: shape, shadowSoftness: 14, shadowReach: 0.5, aoStrength: 0.12, aoRadius: 5 });
    const inside = (x, z) => Math.max(Math.abs(x - mid[0]), Math.abs(z - mid[1])) / (NEAR / 2);
    const far = buildTerrain({ ...bake, size: 6400, segments: COARSE ? 190 : 235, center: [0, -2900], height: (x, z) => shape(x, z) - 9 * (1 - smoothstep(0.78, 0.98, inside(x, z))), shadowSoftness: 9, shadowReach: 0.25, aoStrength: 0.01, aoRadius: 3 });
    const heightAt = near.heightAt;

    // --- the rover stands at the end of its tracks
    const at = new THREE.Vector3(ROVER.x, heightAt(ROVER.x, ROVER.z), ROVER.z);
    const yaw = Math.atan(ROVER.turn);
    const stand = new THREE.Matrix4().makeRotationY(yaw);
    const slopeZ = (heightAt(at.x, at.z - 2.4) - heightAt(at.x, at.z + 2.4)) / 4.8;
    const slopeX = (heightAt(at.x + 2, at.z) - heightAt(at.x - 2, at.z)) / 4;
    stand.multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(slopeZ, 0, slopeX))).setPosition(at.x, at.y - 0.06, at.z);
    const uniforms = {
      ...atmo.uniforms,
      uKey: { value: key }, uKeyC: { value: new THREE.Color(...P.keyC) }, uSkyC: { value: new THREE.Color(...P.sky) }, uGroundC: { value: new THREE.Color(...P.ground) }, uSideC: { value: new THREE.Color(...P.side) },
      uSand: { value: new THREE.Color(...lin('#c77c50')) }, uSandDark: { value: new THREE.Color(...lin('#96502f')) }, uRock: { value: new THREE.Color(...lin('#94604a')) },
      uShade: { value: null }, uShadeC: { value: new THREE.Vector3(0, 2, -36) }, uShadeU: { value: new THREE.Vector3(1, 0, 0) }, uShadeV: { value: new THREE.Vector3(0, 1, 0) }, uShadeSize: { value: new THREE.Vector2(74, 17) },
      uLampPos: { value: new THREE.Vector3(0, 2.4, -2).applyMatrix4(stand) }, uLampDir: { value: new THREE.Vector3(0.12, -0.13, -1).transformDirection(stand) }, uLamp: { value: P.lamp },
      uBlow: { value: P === MOODS.storm ? 1 : P === MOODS.night ? 0.12 : 0.4 },
    };
    const parts = roverGeometry();
    const propMat = new THREE.ShaderMaterial({ name: 'Rover', uniforms, vertexShader: PROP_VS, fragmentShader: PROP_FS, side: THREE.DoubleSide });
    const body = new THREE.Mesh(parts.body, propMat);
    const head = new THREE.Mesh(parts.head, propMat);
    const neck = new THREE.Matrix4().makeTranslation(0.7, 5.5, -1.4);
    for (const m of [body, head]) { m.matrixAutoUpdate = false; m.frustumCulled = false; }
    body.matrix.copy(stand);
    head.matrix.copy(stand).multiply(neck).multiply(new THREE.Matrix4().makeRotationY(-0.6));
    body.updateMatrixWorld(true);
    head.updateMatrixWorld(true);

    // --- rocks
    const rockMat = new THREE.ShaderMaterial({ name: 'MarsRocks', uniforms, vertexShader: ROCK_VS, fragmentShader: ROCK_FS });
    const flat = { sunDir: key, sun: one, sky: one, ground: one };
    const stones = (detail) => boulder({ rng, noise, light: flat, stone: one, stoneDark: one, detail, squash: 0.72, rough: 0.24, cuts: 12 });
    const casters = [body, head];
    for (let i = 0; i < 2; i++) {
      const spots = placeRocks(rng, noise, heightAt, true, COARSE ? 70 : 110, [0, 4], 62);
      // a few chosen big ones
      if (i === 0) for (const [x, z, k, r] of [[13.5, -21, 3.1, 0.4], [16.8, -23.5, 1.7, 2], [-19, -31, 2.6, 1], [-14.5, -17, 1.5, 3], [6.5, -44, 2.4, 4.4]]) spots.push(new THREE.Matrix4().compose(new THREE.Vector3(x, heightAt(x, z) + k * 0.1, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, r, -0.12)), new THREE.Vector3(k * 1.25, k * 0.85, k)));
      const m = new THREE.InstancedMesh(stones(3), rockMat, spots.length);
      spots.forEach((s, k) => m.setMatrixAt(k, s));
      m.frustumCulled = false;
      casters.push(m);
      scene.add(m);
    }
    const spread = placeRocks(rng, noise, (x, z) => (inside(x, z) < 0.9 ? heightAt(x, z) : far.heightAt(x, z)), false, COARSE ? 260 : 520, [0, 0], 380);
    const small = new THREE.InstancedMesh(stones(1), rockMat, spread.length);
    spread.forEach((s, k) => small.setMatrixAt(k, s));
    small.frustumCulled = false;
    scene.add(small, body, head);

    const shade = bakeShade(renderer, casters, key, uniforms.uShadeC.value, [74, 17]);
    uniforms.uShade.value = shade.rt.texture;
    uniforms.uShadeU.value.copy(shade.U);
    uniforms.uShadeV.value.copy(shade.V);
    body.dispose = () => shade.rt.dispose();

    const ground = new THREE.ShaderMaterial({ name: 'MarsGround', uniforms, vertexShader: GROUND_VS, fragmentShader: GROUND_FS });
    for (const t of [near, far]) {
      t.mesh.material.dispose();
      t.mesh.geometry.computeVertexNormals();
      t.mesh.material = ground;
      t.mesh.frustumCulled = false;
      scene.add(t.mesh);
    }
    scene.add(createRim(noise, P.az, ground));

    if (P.devils > 0) scene.add(createDevils(atmo, P, rng, far.heightAt));
    if (P.moons) scene.add(createMoons(P, P.moons > 1 ? sunDirection(-60, 34) : sunDir));
    const motes = createParticles({ rng, count: COARSE ? 260 : 520, box: [60, 20, 60], color: [new THREE.Color(...P.dust[0]), 1], size: 0.045, velocity: [1.5, 0.05, 0.4], sway: 0.5, additive: true, opacity: P.dust[1] });
    scene.add(motes.object);
    addUpdater(motes.update);

    const pan = new THREE.Matrix4();
    const eyeY = heightAt(2, 0);
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const s = t * 0.03;
        const x = 2.2 + (3.4 - 2 * tall) * Math.sin(s) - tall * 11.5;
        const z = 1.5 + 1.8 * Math.cos(s * 0.8) + tall * 5.5;
        pos.set(x, Math.max(eyeY, heightAt(x, z)) + 4.3 + 0.7 * Math.sin(s * 0.7 + 1), z);
        // tall frames stand behind the rover, so that it and the sun share the narrow view
        target.set(lerp(x * 0.3 - 0.4 + 1.6 * Math.sin(s * 0.6 + 2), x + 5 + 0.5 * Math.sin(s * 0.6 + 2), tall), pos.y + 2.0 + tall * 0.4, -40);
      },
      update(t) {
        // it looks along the horizon, then back to the sun
        const a = -0.55 + 0.5 * smoothstep(-0.4, 0.4, Math.sin(t * 0.13)) * Math.sin(t * 0.07 + 0.6);
        head.matrix.copy(stand).multiply(neck).multiply(pan.makeRotationY(a));
        head.matrixWorldNeedsUpdate = true;
      },
    };
  },
};
