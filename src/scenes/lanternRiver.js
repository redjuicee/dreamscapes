import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { broadleafGeometry, paint, scatterInstances } from '../natureKit.js';
import { buildTerrain } from '../terrain.js';
import { DEG, fbm2, heading, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A lantern festival in an old river town: hundreds of paper lanterns climb into the night, more
// float on the water, and the river doubles all of them between two rows of wooden houses.
const PALETTES = [
  {
    // violet dusk
    zenith: '#0d1440', horizon: '#b8527a', ground: '#0a0812', sunEl: -3, sun: ['#ff8a78', 0.8],
    horizonGlow: 0.55, skyCurve: 0.34, stars: 0.35, clouds: ['#d86a8c', 0.55, '#1c1c4a', 0.3],
    fog: ['#5a3a6e', 0.4], ambient: ['#6a62b0', 0.5], bounce: ['#ff8a4a', 0.5],
    hot: ['#ffb95a', 2.3], paper: ['#ff5e12', 1.25], silk: ['#ff2c10', 1.35],
    exposure: 0.95, grade: { contrast: 1.16, saturation: 1.16, lift: '#070622' },
  },
  {
    // clear indigo night with a moon
    zenith: '#050b26', horizon: '#33406e', ground: '#05060c', sunEl: -20, sun: ['#8aa0ff', 0.25],
    horizonGlow: 0.2, skyCurve: 0.45, stars: 0.75, clouds: ['#6a78a8', 0.4, '#10183a', 0.22],
    moon: { color: ['#fff2d8', 2.2], sizeDeg: 1.3 },
    fog: ['#2c3560', 0.4], ambient: ['#5a74c4', 0.42], bounce: ['#ff9a50', 0.5],
    hot: ['#ffc062', 2.3], paper: ['#ff6a18', 1.25], silk: ['#ff3410', 1.35],
    exposure: 1.0, grade: { contrast: 1.14, saturation: 1.14, lift: '#04071e' },
  },
  {
    // teal evening, rose and gold lanterns
    zenith: '#08263e', horizon: '#c9786a', ground: '#070a10', sunEl: -2.5, sun: ['#ffb08a', 0.7],
    horizonGlow: 0.5, skyCurve: 0.3, stars: 0.25, clouds: ['#e08a78', 0.5, '#16344e', 0.34],
    fog: ['#4a5a72', 0.4], ambient: ['#5a94b4', 0.45], bounce: ['#ff8a5a', 0.5],
    hot: ['#ffb564', 2.3], paper: ['#ff4c2c', 1.3], silk: ['#ff2032', 1.4],
    exposure: 0.95, grade: { contrast: 1.16, saturation: 1.14, lift: '#030e1a' },
  },
];

const HALF = 30; // half width of the river

// ---------------------------------------------------------------------------------------------
// Paper lanterns: instanced, with all their motion in the vertex shader. Sky lanterns rise, spread
// with the wind and shrink away at the top; river lanterns bob along on the current.

function lanternShape(profile, segments) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
  g.deleteAttribute('uv');
  return g;
}

function lanternField(atmo, P, items, { floating }) {
  const geometry = floating
    ? lanternShape([[0.42, 0], [0.5, 0.1], [0.4, 0.62], [0.36, 0.7]], 6)
    : lanternShape([[0.3, 0], [0.42, 0.4], [0.52, 0.85], [0.46, 1.12], [0.22, 1.28], [0.001, 1.32]], 9);
  const a = new Float32Array(items.length * 4);
  const b = new Float32Array(items.length * 4);
  items.forEach((it, i) => {
    a.set([it.x, it.z, it.phase, it.seed], i * 4);
    b.set([it.scale, it.speed, it.outX, it.outZ], i * 4);
  });
  const inst = new THREE.InstancedBufferGeometry().copy(geometry);
  geometry.dispose();
  inst.instanceCount = items.length;
  inst.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  inst.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
  const material = new THREE.ShaderMaterial({
    name: floating ? 'RiverLanterns' : 'SkyLanterns',
    defines: floating ? { FLOATING: 1 } : {},
    uniforms: {
      ...atmo.uniforms,
      uTop: { value: 230 },
      uDrift: { value: new THREE.Vector2(...(P.drift ?? [0, 0])) },
      uFlow: { value: new THREE.Vector4(0, -1, 260, 0) }, // river lanterns: direction, length of the loop
      uHot: { value: new THREE.Color(...lin(P.hot[0], P.hot[1])) },
      uPaper: { value: new THREE.Color(...lin(P.paper[0], P.paper[1])) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uTop;
      uniform vec2 uDrift;
      uniform vec4 uFlow;
      attribute vec4 aA;  // x, z, phase, seed
      attribute vec4 aB;  // scale, speed, outward spread x, z
      varying vec3 vViewPos;
      varying vec3 vN;
      varying vec3 vP;
      varying float vUp;
      varying float vGain;
      varying float vSeed;
      void main() {
        vP = position;
        float seed = aA.w;
        float t = uTime;
        vec3 base;
        float scale = aB.x;
#ifdef FLOATING
        float along = fract(aA.z + t * aB.y / uFlow.z);
        base = vec3(aA.x, 0.02 + 0.03 * sin(t * 1.3 + seed * 40.0), aA.y);
        base.xz += uFlow.xy * (along - 0.5) * uFlow.z;
        base.xz += aB.zw * sin(t * 0.05 + seed * 30.0);
        scale *= smoothstep(0.0, 0.04, along) * (1.0 - smoothstep(0.96, 1.0, along));
        vUp = position.y / 0.7;
#else
        float life = fract(aA.z + t * aB.y / uTop);
        float y = life * uTop;
        base = vec3(aA.x, 1.5 + y, aA.y);
        base.xz += uDrift * y + aB.zw * y;
        base.x += sin(t * 0.23 + seed * 60.0) * (0.6 + y * 0.02);
        base.z += cos(t * 0.19 + seed * 37.0) * (0.6 + y * 0.02);
        scale *= smoothstep(0.0, 0.03, life) * (1.0 - smoothstep(0.86, 1.0, life));
        vUp = position.y / 1.32;
#endif
        // far away a lantern keeps about a pixel and a half of size and dims instead of flickering
        float d = distance(cameraPosition, base);
        float shown = max(scale, d * 0.0021 * step(0.001, scale));
        vGain = clamp(scale / max(shown, 1e-4), 0.0, 1.0);
        vGain *= 0.85 + 0.15 * sin(t * (5.0 + seed * 4.0) + seed * 90.0) * sin(t * 2.3 + seed * 20.0);
        vSeed = seed;
        // a gentle sway
        float sw = 0.09 * sin(t * 0.7 + seed * 50.0);
        vec3 p = position * shown;
        p.x += p.y * sw;
        p.z += p.y * sw * 0.6;
        vN = normal;
        vec4 mv = viewMatrix * vec4(base + p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uHot;
      uniform vec3 uPaper;
      varying vec3 vViewPos;
      varying vec3 vN;
      varying vec3 vP;
      varying float vUp;
      varying float vGain;
      varying float vSeed;
      void main() {
        float up = clamp(vUp, 0.0, 1.0);
        // the flame sits at the bottom: hottest there, deep orange at the crown
        float flame = exp(-up * 2.6);
        vec3 tint = mix(vec3(1.0), vec3(1.0, 0.8, 0.72), fract(vSeed * 7.7));
        vec3 col = mix(uPaper * tint, uHot, flame) * (0.6 + 0.6 * (1.0 - up * 0.6));
        // close by, the lantern shows how it was made
        float seen = cameraPosition.y > 0.0 ? 1.0 - smoothstep(0.03, 0.12, fwidth(vUp)) : 0.0;
        if (seen > 0.0) {
          float an = atan(vP.z, vP.x + 1e-4) / 6.28319;
          float crinkle = dsNoise(vec2(an * 34.0 + vSeed * 50.0, up * 5.0)) * 0.6 + dsNoise(vec2(an * 60.0, up * 26.0 + vSeed * 9.0)) * 0.4;
          float paper = 0.78 + 0.44 * crinkle;
#ifdef FLOATING
          // a wooden tray, corner posts and two thin rails, with paper between
          float post = smoothstep(0.80, 0.90, abs(fract(an * 6.0) - 0.5) * 2.0);
          float rail = max(1.0 - smoothstep(0.17, 0.20, up), max(smoothstep(0.93, 0.96, up), 1.0 - smoothstep(0.012, 0.03, abs(up - 0.56))));
          paper *= 1.0 - 0.8 * max(rail, post * 0.8);
#else
          // glued seams from crown to hoop, and the dark bamboo hoop itself
          float seam = smoothstep(0.90, 0.98, abs(fract(an * 5.0 + vSeed) - 0.5) * 2.0);
          paper *= 1.0 - 0.3 * seam * smoothstep(0.02, 0.2, up);
          paper *= 1.0 - 0.75 * (1.0 - smoothstep(0.03, 0.055, up));
#endif
          col *= mix(1.0, paper, seen);
        }
        // looking up into the open mouth you see the light itself
        if (!gl_FrontFacing) col = uHot * 1.25;
        col *= vGain;
        vec3 fogged = atmoFog(col, vViewPos);
        gl_FragColor = vec4(mix(col, fogged, 0.45), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(inst, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The town. Everything is painted with baked night light: a cool sky from above, warm lantern light
// washing the fronts and the undersides of the eaves. Colours above 1 are lit paper windows.

function townKit(P, rng) {
  const sky = lin(P.ambient[0], P.ambient[1]);
  const warm = lin(P.bounce[0], P.bounce[1]);
  const glow = lin(P.hot[0], 1.7);
  const glowDeep = lin(P.paper[0], 1.1);

  // y is measured from the quay; `front` is how much the face looks at the river
  const shade = (alb, y, nx, ny, nz, wash = 1) => {
    const up = ny * 0.5 + 0.5;
    const front = Math.max(0, nz) * 0.8 + Math.max(0, -ny) * 0.9 + 0.12;
    const w = wash * front * (0.35 + 0.65 * Math.exp(-Math.max(y, 0) / 5));
    return [0, 1, 2].map((k) => alb[k] * (sky[k] * (0.2 + 0.8 * up) + warm[k] * w));
  };
  const clean = (g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    return out;
  };
  const box = (cx, cy, cz, w, h, d, alb, wash = 1) => {
    const g = clean(new THREE.BoxGeometry(w, h, d).translate(cx, cy, cz));
    return paint(g, (x, y, z, nx, ny, nz) => shade(alb, y, nx, ny, nz, wash));
  };
  const lamp = (cx, cy, cz, w, h, d, c = glow) => {
    const g = clean(new THREE.BoxGeometry(w, h, d).translate(cx, cy, cz));
    return paint(g, (x, y) => mix3(glowDeep, c, smoothstep(cy - h * 0.6, cy + h * 0.6, y) * 0.8 + 0.2));
  };
  // a surface from a grid of points, lit by its own normals
  const sheet = (nu, nv, at, alb, wash = 0.6) => {
    const pos = [];
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = at(i / nu, j / nv);
        const b = at((i + 1) / nu, j / nv);
        const c = at((i + 1) / nu, (j + 1) / nv);
        const d = at(i / nu, (j + 1) / nv);
        pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return paint(g, (x, y, z, nx, ny, nz) => shade(alb, y, nx, ny, nz, wash));
  };
  const tile = lin('#4a5264');
  const tileEdge = lin('#8a5a3c');
  // a tiled gable roof: the slope sags like cloth and the corners turn up
  const gable = (cx, y, cz, w, d, h, lift = 0.7) => {
    const W = w / 2 + 0.5;
    const D = d / 2 + 1.3;
    const parts = [];
    for (const s of [1, -1]) {
      const at = (u, v) => {
        const x = (u * 2 - 1) * W * s;
        const e = v;
        return [cx + x, y + h * Math.pow(1 - e, 1.5) + lift * Math.pow(Math.abs(x) / W, 4) * (0.35 + 0.65 * e) + 0.18, cz + s * e * D];
      };
      parts.push(sheet(8, 4, at, tile));
      // soffit, catching the light from below
      parts.push(sheet(8, 2, (u, v) => { const p = at(1 - u, 0.5 + v * 0.5); return [p[0], p[1] - 0.22, p[2]]; }, tileEdge, 1.3));
      parts.push(sheet(8, 1, (u, v) => { const p = at(u, 1); return [p[0], p[1] - v * 0.24, p[2]]; }, tileEdge, 1.2));
    }
    // gable ends
    const wall = lin('#6a4a38');
    for (const s of [1, -1]) {
      parts.push(sheet(1, 1, (u, v) => {
        const z = (u * 2 - 1) * (d / 2) * -s;
        return [cx + s * (w / 2), y + v * h * 0.75 * (1 - Math.abs(u * 2 - 1)), cz + z];
      }, wall, 0.4));
    }
    parts.push(box(cx, y + h + 0.32, cz, w + 0.8, 0.36, 0.4, tile));
    return parts;
  };
  // four-sided roof for pavilions and the pagoda
  const hip = (cx, y, cz, w, h, over, topW, lift) => {
    const parts = [];
    const R = w / 2 + over;
    for (let k = 0; k < 4; k++) {
      const c = Math.cos((k * Math.PI) / 2);
      const s = Math.sin((k * Math.PI) / 2);
      const at = (u, v) => {
        const r = lerp(topW / 2, R, v);
        const a = (u * 2 - 1) * r;
        const yy = y + h * Math.pow(1 - v, 1.6) + lift * Math.pow(Math.abs(u * 2 - 1), 3) * v * v;
        return [cx + a * c + r * s, yy, cz - a * s + r * c];
      };
      parts.push(sheet(6, 3, at, tile));
      parts.push(sheet(6, 2, (u, v) => { const p = at(1 - u, (1 + v * 2) / 3); return [p[0], p[1] - 0.25, p[2]]; }, tileEdge, 1.5));
    }
    return parts;
  };
  const beam = lin('#5a2e22');
  // a paper window with a dark lattice in front
  const window_ = (x, y, z, w, h, lit, bars = 3) => {
    const parts = [lit ? lamp(x, y, z, w, h, 0.06, rng.next() < 0.8 ? glow : lin('#ffe2b0', 1.7)) : box(x, y, z, w, h, 0.06, lin('#2a2a38'), 0.4)];
    for (let i = 0; i <= bars; i++) parts.push(box(x - w / 2 + (i * w) / bars, y, z + 0.06, 0.09, h + 0.1, 0.07, beam, 0.25));
    for (const k of [-0.5, 0.05, 0.5]) parts.push(box(x, y + k * h, z + 0.06, w + 0.1, 0.09, 0.07, beam, 0.25));
    return parts;
  };
  return { box, lamp, sheet, gable, hip, window_, beam };
}

function houseGeometry(kit, rng, plain = false) {
  const { box, lamp, gable, beam } = kit;
  // houses in the back rows skip the lattices and rails nobody can see
  const window_ = plain ? (x, y, z, w, h, lit) => (lit ? [lamp(x, y, z, w, h, 0.06)] : []) : kit.window_;
  const parts = [];
  const w = rng.range(7.5, 11.5);
  const d = rng.range(7, 9);
  const storeys = rng.next() < 0.7 ? 2 : 1;
  const h1 = rng.range(3.1, 3.6);
  const h2 = storeys === 2 ? rng.range(2.6, 3.1) : 0;
  const plaster = rng.pick([lin('#c9b79c'), lin('#a8806a'), lin('#8f6a50'), lin('#b9a48e')]);
  const z = d / 2;
  parts.push(box(0, h1 / 2, 0, w, h1, d, plaster));
  // ground floor: posts and wide openings, mostly lit
  const bays = w > 9.5 ? 4 : 3;
  for (let i = 0; i <= bays; i++) parts.push(box(-w / 2 + (i * w) / bays, h1 / 2, z + 0.1, 0.24, h1, 0.24, beam));
  for (let i = 0; i < bays; i++) parts.push(...window_(-w / 2 + ((i + 0.5) * w) / bays, h1 * 0.5, z + 0.04, w / bays - 0.6, h1 * 0.62, rng.next() < 0.78, 4));
  let top = h1;
  if (storeys === 2) {
    parts.push(box(0, h1 + 0.12, 0.35, w + 0.5, 0.24, d + 1.3, beam));
    parts.push(box(0, h1 + 0.24 + h2 / 2, 0, w * 0.96, h2, d * 0.94, plaster));
    // balcony rail
    parts.push(box(0, h1 + 0.95, z + 0.85, w + 0.3, 0.1, 0.1, beam));
    for (let i = 0; i <= 8 && !plain; i++) parts.push(box(-w / 2 + (i * w) / 8, h1 + 0.6, z + 0.85, 0.08, 0.7, 0.08, beam));
    const n = bays - 1;
    for (let i = 0; i < n; i++) parts.push(...window_(-w / 2 + ((i + 0.5) * w) / n, h1 + 0.24 + h2 * 0.55, d * 0.47 + 0.04, w / n - 1.3, h2 * 0.5, rng.next() < 0.6));
    top = h1 + 0.24 + h2;
  }
  parts.push(...gable(0, top, 0, w, d, rng.range(2.2, 3), rng.range(0.5, 0.9)));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return { geometry: g, width: w, top };
}

function pagodaGeometry(kit) {
  const { box, hip, window_, beam } = kit;
  const parts = [];
  let y = 0;
  let w = 9;
  for (let i = 0; i < 5; i++) {
    const h = 3.4 - i * 0.25;
    parts.push(box(0, y + h / 2, 0, w, h, w, lin('#a04a34'), 0.9));
    for (const r of [0, 1, 2, 3]) {
      for (const k of [-0.28, 0.28]) {
        for (const g of window_(k * w, y + h * 0.5, w / 2 + 0.04, w * 0.32, h * 0.5, true)) parts.push(g.rotateY((r * Math.PI) / 2));
      }
    }
    parts.push(...hip(0, y + h, 0, w, 1.7, 1.9, w * 0.72, 0.8));
    y += h + 1.0;
    w *= 0.84;
  }
  parts.push(...hip(0, y - 0.4, 0, w * 0.9, 2.6, 0.3, 0.3, 0.2));
  parts.push(box(0, y + 3.8, 0, 0.3, 4, 0.3, beam));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

function bridgeGeometry(kit, half) {
  const { box, hip, lamp, beam } = kit;
  const stone = lin('#8f8890');
  const parts = [];
  const deck = (u) => 2.2 + 5.4 * (1 - Math.pow(u / half, 2));
  // three arches, the middle one tallest
  const arches = [[0, half * 0.36, 6.0], [-half * 0.66, half * 0.22, 3.7], [half * 0.66, half * 0.22, 3.7]];
  const under = (u) => {
    for (const [c, r, h] of arches) {
      const k = Math.abs(u - c) / r;
      if (k < 1) return Math.min(h * Math.sqrt(1 - k * k), deck(u) - 0.8);
    }
    return -1.5;
  };
  const n = 72;
  for (let i = 0; i < n; i++) {
    const u = -half + ((i + 0.5) * 2 * half) / n;
    const w = (2 * half) / n + 0.02;
    const y0 = under(u);
    const y1 = deck(u);
    const tone = 0.85 + 0.3 * Math.abs(Math.sin(i * 12.9898));
    parts.push(box(u, (y0 + y1) / 2, 0, w, y1 - y0, 5, stone.map((v) => v * tone), 0.7));
    for (const s of [1, -1]) parts.push(box(u, y1 + 1.0, s * 2.35, w, 0.14, 0.16, beam));
  }
  for (let i = 0; i <= 18; i++) {
    const u = -half + (i * 2 * half) / 18;
    for (const s of [1, -1]) {
      parts.push(box(u, deck(u) + 0.55, s * 2.35, 0.18, 1.1, 0.18, beam));
      if (i % 2 === 0) parts.push(lamp(u, deck(u) + 1.5, s * 2.35, 0.42, 0.55, 0.42));
    }
  }
  // a little pavilion on the crown of the bridge
  const y = deck(0);
  for (const a of [-3, 3]) for (const b of [-2, 2]) parts.push(box(a, y + 1.6, b, 0.26, 3.2, 0.26, beam));
  parts.push(...hip(0, y + 3.2, 0, 6.4, 2.2, 1.1, 0.4, 0.8));
  parts.push(lamp(0, y + 2.6, 0, 0.7, 0.8, 0.7));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// ---------------------------------------------------------------------------------------------
// The river: a real mirror, barely moving, with every light drawn out a little towards you.

const RiverShader = {
  name: 'River',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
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
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      float n1 = dsNoise(p * vec2(0.16, 0.3) + vec2(uTime * 0.07, uTime * 0.16)) - 0.5;
      float n2 = dsNoise(p * vec2(0.6, 1.1) + vec2(-uTime * 0.2, uTime * 0.3)) - 0.5;
      float n3 = dsNoise(p * vec2(1.9, 3.1) + vec2(uTime * 0.4, uTime * 0.5)) - 0.5;
      float near = exp(-dist / 260.0);
      vec4 uv = vUv;
      uv.x += (n1 + 0.5 * n2 + 0.25 * n3) * uv.w * 0.014 * near;
      uv.y += (n2 + 0.6 * n3) * uv.w * 0.02 * near;
      float len = 0.028 * (0.5 + 0.5 * smoothstep(10.0, 200.0, dist)) * (1.0 + n2);
      vec3 acc = vec3(0.0);
      vec3 peak = vec3(0.0);
      float ws = 0.0;
      float j = dsHash12(gl_FragCoord.xy);
      for (int i = 0; i < 9; i++) {
        float k = (float(i) + j) / 9.0 * 2.0 - 1.0;
        float w = exp(-k * k * 2.0);
        vec4 u2 = uv;
        u2.y += k * len * uv.w;
        vec3 s = texture2DProj(tDiffuse, u2).rgb;
        acc += s * w;
        peak = max(peak, s * w);
        ws += w;
      }
      vec3 refl = mix(acc / ws, peak, 0.3);
      refl *= 0.72 + 0.55 * smoothstep(-0.3, 0.3, n2 + n3 * 0.5);
      float vy = clamp(normalize(cameraPosition - vWorld).y, 0.0, 1.0);
      float fres = 0.05 + 0.95 * pow(1.0 - vy, 5.0);
      vec3 col = refl * mix(0.42, 0.9, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// ---------------------------------------------------------------------------------------------

export default {
  id: 'lantern-river',
  title: 'Lantern River',
  subtitle: 'Paper lanterns rising over an old river town',
  swatch: ['#ffb050', '#3a2a6a'],
  seed: 8,

  build({ scene, atmo, rng, noise, renderer }) {
    const P = { ...rng.pick(PALETTES) };
    const look = rng.range(-8, 8);
    const fwd = heading(look);
    const right = heading(look + 90);
    const W = (u, v) => [right.x * u + fwd.x * v, right.z * u + fwd.z * v];
    const toLocal = (x, z) => [x * right.x + z * right.z, x * fwd.x + z * fwd.z];
    const yaw = -look * DEG;
    const ox = rng.range(0, 1000);

    const moonDir = sunDirection(look + rng.sign() * rng.range(9, 15), rng.range(19, 23));
    const sunDir = sunDirection(look + rng.sign() * rng.range(10, 35), P.sunEl);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: P.sun,
      glow: [0.35, 5, 0, 1],
      horizonGlow: P.horizonGlow,
      stars: P.stars,
      milkyWay: P.moon ? 0.4 : 0,
      fog: { density: 0.0007, falloff: 0.012, base: 0, tint: P.fog, noise: [0.35, 0.008, 0.8, 0.3] },
      clouds: { cover: P.clouds[3], scale: rng.range(1.0, 1.5), lit: [P.clouds[0], P.clouds[1]], shade: P.clouds[2], opacity: 0.7, height: 0.18, wind: [0.002, 0.001] },
      ...(P.moon ? { moon: { dir: moonDir, color: P.moon.color, sizeDeg: P.moon.sizeDeg } } : {}),
    });

    // ---------------------------------------------------------------- the valley
    // The river bends gently away; the banks are quays, with wooded hills behind the houses.
    const bendDir = rng.sign();
    const mid = (v) => bendDir * 0.00055 * Math.pow(Math.max(v - 60, 0), 2) * (1 - smoothstep(200, 900, v) * 0.6);
    const height = (x, z) => {
      const [u, v] = toLocal(x, z);
      const e = Math.abs(u - mid(v));
      const quay = lerp(-4, 1.5, smoothstep(HALF - 0.5, HALF + 2, e));
      const hill = smoothstep(60, 420, e) * (fbm2(noise, u / 260 + ox, v / 260, 4) * 0.5 + 0.62) * 120;
      const far = smoothstep(500, 1500, v) * (fbm2(noise, u / 500 + ox, v / 700 + 4, 4) * 0.5 + 0.6) * 260;
      return quay + hill + far * smoothstep(HALF, 160, e + v * 0.05);
    };
    const night = { sunDir: P.moon ? moonDir : sunDirection(look + 160, 40), sun: lin(P.ambient[0], 0.45), sky: lin(P.ambient[0], P.ambient[1] * 0.8), ground: lin(P.bounce[0], 0.05) };
    const [tx, tz] = W(0, 900);
    const terrain = buildTerrain({
      atmo,
      size: 2400,
      segments: 210,
      center: [tx, tz],
      height,
      albedo: (x, z, h) => {
        const [u, v] = toLocal(x, z);
        const e = Math.abs(u - mid(v));
        const pave = lin('#6d645c');
        const wood = lin('#2c3a30');
        const c = mix3(pave, wood, smoothstep(50, 80, e));
        // lantern light spilling over the quays
        const warm = 1 + 2.4 * (1 - smoothstep(HALF, HALF + 26, e));
        return [c[0] * warm * 1.25, c[1] * warm, c[2] * warm * 0.8];
      },
      sunDir: night.sunDir,
      sun: night.sun,
      sky: night.sky,
      ground: night.ground,
      shadowSoftness: 6,
    });
    scene.add(terrain.mesh);

    // ---------------------------------------------------------------- the town
    const kit = townKit(P, rng);
    const townMaterial = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
    // Walls, roofs and masonry get their grain per pixel: ribbed tiles that run down each slope, stained
    // plaster, coursed stone, and lantern light thrown up off the water. Lit windows are left alone.
    // (the place of a pixel in the world is worked out from the camera, which spares every corner of
    // every house in the town from carrying it along)
    const masonry = (stone) => {
      const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      const base = material.onBeforeCompile;
      material.onBeforeCompile = (shader) => {
        base(shader);
        shader.uniforms.uBounce = { value: new THREE.Color(...lin(P.hot[0], 0.55)) };
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <specularmap_pars_fragment>', '#include <specularmap_pars_fragment>\nuniform vec3 uBounce;')
          .replace('#include <color_fragment>', `#include <color_fragment>\n${grain(stone)}`);
      };
      material.customProgramCacheKey = () => `dreamscapes-lantern-${stone ? 'stone' : 'house'}`;
      return material;
    };
    const grain = (stone) => /* glsl */ `
      diffuseColor.rgb = max(diffuseColor.rgb, 0.0);
      if (cameraPosition.y > 0.0 && max(diffuseColor.r, diffuseColor.g) < 0.75) { // the river's mirror image goes without
        vec3 spot_ = cameraPosition + vAtmoView * mat3(viewMatrix);
        vec3 gn = cross(dFdx(spot_), dFdy(spot_));
        gn /= max(length(gn), 1e-9);
        gn.y = abs(gn.y);
        vec2 lie = gn.xz / max(length(gn.xz), 1e-4);
        float along = dot(spot_.xz, vec2(-lie.y, lie.x));
        float px = max(length(fwidth(spot_)), 1e-4);
        float near = 1.0 - smoothstep(0.08, 0.4, px);
        ${stone ? `
        float row = spot_.y * 1.7;
        float brick = along * 0.85 + 0.5 * mod(floor(row), 2.0);
        vec2 cell = vec2(floor(brick), floor(row));
        vec2 gap = min(fract(vec2(brick, row)), 1.0 - fract(vec2(brick, row)));
        float joint = 1.0 - smoothstep(0.02, 0.07 + px, min(gap.x, gap.y));
        float side_ = 1.0 - smoothstep(0.5, 0.8, gn.y);
        diffuseColor.rgb *= mix(1.0, (0.72 + 0.6 * dsHash12(cell + 3.0)) * (1.0 - 0.55 * joint), near * side_);
        diffuseColor.rgb *= 0.75 + 0.5 * dsNoise3(spot_ * 1.9);
        diffuseColor.rgb *= mix(1.0, 0.5, (1.0 - smoothstep(0.1, 0.9, spot_.y)) * side_); // wet at the foot
        // the river plays on it: a slow net of warm light
        float play = exp(-max(spot_.y, 0.0) * 0.32) * 0.09 * (1.0 - smoothstep(0.2, 0.9, px));
        if (play > 0.004) {
        vec2 w = vec2(along * 0.45, spot_.y * 1.6 - uTime * 0.14);
        w += 0.7 * vec2(dsNoise(w * 0.9 + uTime * 0.2), dsNoise(w * 0.9 + 9.0 - uTime * 0.17));
        float net = dsNoise(w * 1.3) * 0.6 + dsNoise(w * vec2(2.1, 3.4) + uTime * 0.1) * 0.4;
        diffuseColor.rgb += uBounce * smoothstep(0.4, 0.8, net) * play;
        }` : `
        if (gn.y > 0.3 && diffuseColor.b > diffuseColor.r * 0.9) {
          float rib = abs(fract(along * 2.4) - 0.5) * 2.0;
          float lap = fract(spot_.y * 3.2);
          float fine = 1.0 - smoothstep(0.1, 0.32, px);
          diffuseColor.rgb *= mix(1.0, 0.45 + 1.0 * sqrt(rib) - 0.25 * smoothstep(0.75, 1.0, lap), fine);
          diffuseColor.rgb *= 0.8 + 0.4 * dsNoise(vec2(along * 0.5, spot_.y * 0.9));
        } else if (near > 0.0) {
          float stain = dsNoise(vec2(along * 0.9, spot_.y * 0.35));
          float grain = dsNoise(vec2(along * 7.0, spot_.y * 2.0));
          diffuseColor.rgb *= mix(1.0, 0.68 + 0.42 * stain + 0.26 * grain, near);
        }`}
      }`;
    const houseMaterial = masonry(false);
    const stoneMaterial = masonry(true);
    const kinds = Array.from({ length: 9 }, (_, i) => houseGeometry(kit, rng, i >= 5));
    const spots = kinds.map(() => []);
    const eaves = []; // where to hang silk lanterns
    const slope = (v) => (mid(v + 2) - mid(v - 2)) / 4;
    for (const side of [-1, 1]) {
      for (let row = 0; row < 3; row++) {
        let v = row === 0 ? 34 + rng.range(0, 4) : 30 + rng.range(0, 10);
        while (v < 560 - row * 60) {
          const k = row === 0 && v < 260 ? Math.floor(rng.next() * 5) : 5 + Math.floor(rng.next() * 4);
          const kind = kinds[k];
          const s = rng.range(0.95, 1.12) * (1 + row * 0.12);
          const half = (kind.width * s) / 2 + 0.7;
          v += half;
          // leave the bridge ends open
          const gap = row === 0 && Math.abs(v - 150) < half + 4;
          if (!gap && !(row === 0 && rng.next() < 0.06)) {
            const u = mid(v) + side * (HALF + 9.5 + row * 15 + rng.range(-0.6, 0.6));
            const [x, z] = W(u, v);
            const y = row === 0 ? 1.4 : Math.max(1.4, height(x, z)) + row * 1.6;
            const rot = yaw - side * (Math.PI / 2) - Math.atan(slope(v));
            spots[k].push({ x, y, z, rot, s, tint: rng.range(0.7, 1.15) * (1 - row * 0.12) });
            if (row === 0) {
              const n = 3 + Math.floor(rng.next() * 3);
              for (let i = 0; i < n; i++) {
                const vv = v + ((i + 0.5) / n - 0.5) * kind.width * s;
                eaves.push([mid(vv) + side * (HALF + 3.9), y + 2.7 * s, vv]);
              }
            }
          }
          v += half + (rng.next() < 0.2 ? rng.range(1, 4) : 0.2);
        }
      }
    }
    const M = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    const UP = new THREE.Vector3(0, 1, 0);
    kinds.forEach((kind, k) => {
      const list = spots[k];
      if (!list.length) return kind.geometry.dispose();
      const mesh = new THREE.InstancedMesh(kind.geometry, houseMaterial, list.length);
      // the nearest house is drawn first, so the ones it hides cost next to nothing
      const order = list.map((h, i) => i).sort((a, b) => Math.hypot(list[a].x, list[a].z) - Math.hypot(list[b].x, list[b].z));
      const place = [];
      order.forEach((i, at) => (place[i] = at));
      list.forEach((h, n) => {
        const i = place[n];
        Q.setFromAxisAngle(UP, h.rot);
        M.compose(new THREE.Vector3(h.x, h.y, h.z), Q, new THREE.Vector3(h.s, h.s, h.s));
        mesh.setMatrixAt(i, M);
        mesh.setColorAt(i, new THREE.Color(h.tint, h.tint * rng.range(0.94, 1.02), h.tint * rng.range(0.88, 1.0)));
      });
      mesh.computeBoundingSphere();
      mesh.renderOrder = -1; // and before the hills behind them
      scene.add(mesh);
    });

    // stone steps and mooring posts along the water's edge
    {
      const { box } = kit;
      const parts = [];
      for (const side of [-1, 1]) {
        for (let v = 14; v < 420; v += 3) {
          const [x, z] = W(mid(v) + side * (HALF + 1.2), v);
          const wall = box(0, 0.35, 0, 3.4, 2.4, 3.1, lin('#7c706a').map((c) => c * rng.range(0.8, 1.15)), 1.1);
          parts.push(wall.rotateY(yaw - Math.atan(slope(v))).translate(x, 0, z));
          if (rng.next() < 0.35 && v < 220) {
            const [px, pz] = W(mid(v) + side * (HALF - 1.2), v);
            parts.push(box(0, 0.4, 0, 0.3, rng.range(1.8, 3), 0.3, kit.beam).translate(px, 0, pz));
          }
        }
      }
      const mesh = new THREE.Mesh(mergeGeometries(parts), stoneMaterial);
      parts.forEach((p) => p.dispose());
      scene.add(mesh);
    }

    // the bridge, and a pagoda on the hill behind the town
    {
      const bridge = new THREE.Mesh(bridgeGeometry(kit, HALF + 3), stoneMaterial);
      const [x, z] = W(mid(150), 150);
      bridge.position.set(x, 0, z);
      bridge.rotation.y = yaw + Math.PI - Math.atan(slope(150));
      scene.add(bridge);

      const pagoda = new THREE.Mesh(pagodaGeometry(kit), houseMaterial);
      const pv = rng.range(270, 330);
      const pu = mid(pv) - bendDir * rng.range(80, 105);
      const [px, pz] = W(pu, pv);
      pagoda.position.set(px, terrain.heightAt(px, pz) - 0.5, pz);
      pagoda.rotation.y = yaw + 0.35;
      pagoda.scale.setScalar(1.75);
      scene.add(pagoda);
    }

    // dark trees between the houses and up the hills
    const trees = scatterInstances({
      geometry: broadleafGeometry({
        rng,
        light: { sunDir: night.sunDir, sun: night.sun, sky: night.sky, ground: lin(P.bounce[0], 0.22) },
        bark: lin('#1c1414'),
        leafDark: lin('#16241e'),
        leafLight: lin('#3c5a44'),
        puffs: 9,
        detail: 0,
        translucency: 0.2,
        limbSegments: 3,
      }),
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 460,
      rng,
      area: [tx - 520, tx + 520, tz - 900, tz + 100],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        const e = Math.abs(u - mid(v));
        return v > 40 && e > HALF + 52 && e < 420;
      },
      minScale: 10,
      maxScale: 18,
      aspect: [0.9, 1.25],
    });
    trees.count = Math.min(trees.count, 340); // as many as the dark hills show; the town needs the time more
    scene.add(trees);

    // ---------------------------------------------------------------- silk lanterns
    // Round ones under the eaves, and strings of them hung across the river.
    {
      const silk = [];
      for (const [u, y, v] of eaves) silk.push({ u, y, v, s: rng.range(0.34, 0.46) });
      const cords = [];
      for (const v0 of [rng.range(46, 52), rng.range(78, 86), rng.range(112, 118)]) {
        const h0 = rng.range(10.5, 12.5);
        const sag = rng.range(2.6, 3.6);
        const v1 = v0 + rng.range(-7, 7);
        const n = 15;
        const pts = [];
        for (let i = 0; i <= n * 2; i++) {
          const k = i / (n * 2);
          const u = lerp(-HALF - 5, HALF + 5, k);
          const y = h0 - sag * (1 - Math.pow(2 * k - 1, 2));
          const v = lerp(v0, v1, k);
          pts.push([mid(v) + u, y, v]);
          if (i % 2 === 1) silk.push({ u: mid(v) + u, y: y - 0.75, v, s: rng.range(0.44, 0.6) });
        }
        cords.push(pts);
      }
      const g = new THREE.SphereGeometry(1, 12, 8);
      g.deleteAttribute('uv');
      const hot = lin(P.hot[0], 1.15);
      const red = lin(P.silk[0], P.silk[1]);
      paint(g, (x, y) => {
        if (Math.abs(y) > 0.92) return [0.05, 0.02, 0.015];
        return mix3(red, hot, Math.exp(-Math.pow((y + 0.1) * 2.1, 2)) * 0.75);
      });
      const mesh = new THREE.InstancedMesh(g, townMaterial, silk.length);
      silk.forEach((l, i) => {
        const [x, z] = W(l.u, l.v);
        M.compose(new THREE.Vector3(x, l.y, z), Q.identity(), new THREE.Vector3(l.s, l.s * 0.86, l.s));
        mesh.setMatrixAt(i, M);
        const b = rng.range(0.8, 1.15);
        mesh.setColorAt(i, new THREE.Color(b, b * rng.range(0.85, 1.05), b));
      });
      mesh.computeBoundingSphere();
      scene.add(mesh);

      const line = [];
      for (const pts of cords) {
        for (let i = 0; i < pts.length - 1; i++) {
          for (const p of [pts[i], pts[i + 1]]) {
            const [x, z] = W(p[0], p[2]);
            line.push(x, p[1], z);
          }
        }
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
      scene.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: new THREE.Color(0.03, 0.02, 0.025) })));
    }

    // ---------------------------------------------------------------- paper lanterns
    const windAz = heading(look + 90 * rng.sign() + rng.range(-25, 25));
    P.drift = [windAz.x * 0.16, windAz.z * 0.16];
    const sky = [];
    for (let i = 0; i < 760; i++) {
      // thick over the middle of the town, thinning out into the distance
      const v = 34 + Math.pow(rng.next(), 1.5) * 640;
      const u = mid(v) + (rng.next() * 2 - 1) * (26 + v * 0.42);
      const [x, z] = W(u, v);
      const out = (u - mid(v)) / 100 * 0.12;
      sky.push({ x, z, phase: rng.next(), seed: rng.next(), scale: rng.range(1.15, 1.9), speed: rng.range(1.5, 2.8), outX: right.x * out, outZ: right.z * out });
    }
    scene.add(lanternField(atmo, P, sky, { floating: false }));

    const afloat = [];
    for (let i = 0; i < 170; i++) {
      const u = (rng.next() * 2 - 1) * (HALF - 4);
      const [x, z] = W(u, 118);
      const wob = rng.range(0.4, 1.4);
      afloat.push({ x, z, phase: rng.next(), seed: rng.next(), scale: rng.range(0.48, 0.78), speed: rng.range(0.35, 0.6), outX: right.x * wob, outZ: right.z * wob });
    }
    const river = lanternField(atmo, P, afloat, { floating: true });
    river.material.uniforms.uFlow.value.set(-fwd.x, -fwd.z, 216, 0);
    scene.add(river);

    // covered boats moored along the banks, each with a lamp in the bow
    {
      const { box, lamp, sheet } = kit;
      const wood = lin('#7a4e34');
      const mat = lin('#a07c50');
      const parts = [];
      for (let i = 0; i < 5; i++) {
        const side = i % 2 ? 1 : -1;
        const v = 28 + i * rng.range(11, 15);
        const L = rng.range(7.5, 9);
        const beamAt = (a) => 0.95 * Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(a), 2.6))) + 0.12;
        const sheer = (a) => 0.55 + 0.75 * Math.pow(Math.abs(a), 2.5);
        const hull = (s) => (u, k) => {
          const a = u * 2 - 1;
          return [s * beamAt(a) * (0.55 + 0.45 * k), -0.2 + (sheer(a) + 0.2) * k, (a * L * s) / 2];
        };
        const roof = (r, flip) => (u, k) => {
          const q = flip ? 1 - u : u;
          const w = k * Math.PI;
          return [Math.cos(w) * r, 0.5 + Math.sin(w) * r * 1.25, 0.4 + (q * 2 - 1) * L * 0.2];
        };
        const boat = [
          sheet(12, 2, hull(1), wood, 1.1),
          sheet(12, 2, hull(-1), wood, 1.1),
          box(0, 0.38, 0, 1.5, 0.06, L * 0.7, wood, 1.2),
          sheet(4, 10, roof(0.98, true), mat, 0.9),
          sheet(4, 10, roof(0.92, false), mat, 1.6),
          lamp(0, 0.95, 0.4, 0.3, 0.36, 0.3),
          box(0, 1.3, -L * 0.4, 0.07, 1.3, 0.07, wood),
          lamp(0, 1.7, -L * 0.4, 0.3, 0.4, 0.3),
        ];
        const [x, z] = W(mid(v) + side * (HALF - rng.range(3, 6)), v);
        const turn = yaw + rng.range(-0.3, 0.3);
        for (const g of boat) parts.push(g.rotateY(turn).translate(x, 0, z));
      }
      scene.add(new THREE.Mesh(mergeGeometries(parts), townMaterial));
      parts.forEach((p) => p.dispose());
    }

    // ---------------------------------------------------------------- the water
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(700, 1500), {
      shader: RiverShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.zenith, 0.12));
    const [wx, wz] = W(0, 690);
    water.position.set(wx, 0, wz);
    water.rotation.set(-Math.PI / 2, 0, yaw);
    scene.add(water);

    return {
      post: { exposure: P.exposure, bloom: [0.42, 0.55, 0.85], vignette: 0.42, grade: P.grade },
      cameraAt(t, pos, target) {
        const u = Math.sin(t * 0.013) * 6;
        const v = 4 + Math.sin(t * 0.009) * 7;
        const [x, z] = W(u, v);
        pos.set(x, 3.4 + Math.sin(t * 0.4) * 0.05, z);
        const aim = heading(look + Math.sin(t * 0.011) * 4 + bendDir * 2);
        target.set(pos.x + aim.x * 300, pos.y + 44, pos.z + aim.z * 300);
      },
    };
  },
};
