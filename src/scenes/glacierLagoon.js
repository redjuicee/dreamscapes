import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { withSurface } from '../flora.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { clamp, fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Three kinds of polar light, all cool and clean: a silver morning with a thread of gold, a soft
// lavender-grey overcast where the ice seems lit from inside, and a low golden-white midnight sun
// that shines through the bergs from behind. sunAz is the sun's bearing away from the view.
const PALETTES = [
  {
    // silver-blue morning, a hint of gold in the low sun
    zenith: '#4d74a8', horizon: '#e2e8ee', ground: '#141c26', haze: '#c3d2e0',
    sun: ['#ffe2b4', 3.0], sky: ['#9fb8d8', 0.7], bounce: ['#28323e', 0.35],
    sunEl: [7, 12], sunAz: [40, 70], glow: [0.6, 10, 40, 0.7], horizonGlow: 0.35,
    clouds: { cover: [0.42, 0.56], lit: ['#ffeccc', 1.25], shade: '#93a2bf', opacity: 0.7 },
    ice: '#cfe2ee', iceDeep: '#4a98c6', iceGlow: ['#38c8e6', 0.22], band: '#5fd6e4',
    snow: '#eef3f8', rock: '#16171a', water: '#03141a',
    exposure: 0.9,
    grade: { contrast: 1.14, saturation: 1.14, lift: '#050e20', gain: '#fffaf0' },
  },
  {
    // lavender-grey overcast: no hard sun, the ice glows turquoise
    zenith: '#5a5c8a', horizon: '#d4cee0', ground: '#1a1a26', haze: '#bcbad0',
    sun: ['#ece6f4', 1.1], sky: ['#b7b8d6', 1.1], bounce: ['#2e2e3e', 0.45],
    sunEl: [16, 24], sunAz: [30, 60], glow: [0.35, 5, 0, 1], horizonGlow: 0.15,
    clouds: { cover: [0.6, 0.78], lit: ['#eeeaf6', 1.05], shade: '#77759a', opacity: 0.95 },
    ice: '#d4e0ea', iceDeep: '#3aa2bc', iceGlow: ['#2ee0d4', 0.32], band: '#5ccfcf',
    snow: '#eceef6', rock: '#1a1a1f', water: '#05161a',
    exposure: 1.05,
    grade: { contrast: 1.08, saturation: 1.12, lift: '#0e1028', gain: '#f6f6ff' },
  },
  {
    // midnight sun: golden-white and low, almost ahead, so the bergs glow from behind
    zenith: '#2c5696', horizon: '#ffdca4', ground: '#14161e', haze: '#ecd8bc',
    sun: ['#ffe0a0', 3.4], sky: ['#8ea8d0', 0.6], bounce: ['#2a2c34', 0.3],
    sunEl: [3, 6], sunAz: [16, 34], glow: [0.7, 9, 60, 0.75], horizonGlow: 0.55,
    clouds: { cover: [0.1, 0.25], lit: ['#fff0cc', 1.25], shade: '#7c88a6', opacity: 0.8 },
    ice: '#d6e4ee', iceDeep: '#5a96c4', iceGlow: ['#44c4ff', 0.14], band: '#62d0ea',
    snow: '#f2f2f0', rock: '#141418', water: '#021018',
    exposure: 0.84,
    grade: { contrast: 1.1, saturation: 1.06, lift: '#081028', gain: '#fff8ea' },
  },
];

// A tiny stable hash for picking per-facet variations.
function hash3(x, y, z) {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

// Lighting for ice: sun and sky like any surface, plus light that soaks through the ice and comes
// out as a turquoise glow, strongest on the faces turned away from the sun.
function iceLight(alb, nx, ny, nz, light, glow, blue) {
  const L = light.sunDir;
  const ndl = nx * L.x + ny * L.y + nz * L.z;
  const direct = Math.max(0, ndl);
  const up = ny * 0.5 + 0.5;
  const through = blue * (0.4 + 0.6 * (1 - Math.max(0, ndl)));
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const amb = light.ground[k] + (light.sky[k] - light.ground[k]) * up;
    out[k] = alb[k] * (light.sun[k] * direct + amb) + glow[k] * through;
  }
  return out;
}

// One iceberg, built straight into world space. A lumpy sphere is cut by a few random planes,
// which leaves the big flat facets of calved ice; flat normals make every facet catch the light
// on its own. Colours are baked per vertex: snowy tops, blue-white sides, a few dense blue
// facets, a smooth turquoise band where the water has melted it and, on some, a dark ash layer.
function bergGeometry({ rng, noise, x, z, w, d, h, detail, kind, light, P }) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  const pos = g.attributes.position;
  const o = rng.range(0, 200);
  // Near-vertical cuts make the cliffs, steeper-angled ones the slanting tops and broken ridges.
  const planes = [];
  const spire = kind === 'spire' ? rng.range(0.5, 1.05) : 0;
  const plane = (e, dmin, dmax) => {
    const a = rng.range(0, Math.PI * 2);
    planes.push([new THREE.Vector3(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)), rng.range(dmin, dmax)]);
  };
  const sides = kind === 'brash' ? 1 : 3 + Math.floor(rng.next() * 4);
  for (let i = 0; i < sides; i++) plane(rng.range(-0.2, 0.3), 0.42, 0.8);
  const tops = kind === 'brash' ? 1 : 1 + Math.floor(rng.next() * 3);
  for (let i = 0; i < tops; i++) plane(rng.range(0.55, 1.2), spire ? 0.8 + spire * 0.5 : 0.35, spire ? 1.2 + spire * 0.7 : 0.75);
  if (kind === 'table') planes.push([new THREE.Vector3(rng.range(-0.08, 0.08), 1, rng.range(-0.08, 0.08)).normalize(), rng.range(0.22, 0.42)]);
  // Most bergs are old white ice; some have rolled over and show their dense blue underside.
  const blueBerg = kind !== 'brash' && rng.next() < 0.28;
  const peakAt = [rng.range(-0.45, 0.45), rng.range(-0.45, 0.45)];
  const lean = rng.range(-0.25, 0.25);
  const rot = rng.range(0, Math.PI * 2);
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const sink = kind === 'brash' ? 0.25 : rng.range(0.12, 0.3);
  const lumps = kind === 'brash' ? 0.12 : 0.18;
  // sit deep enough that the bob never lifts a dark underside out of the water
  const sinkM = Math.max(sink * h * 0.4, kind === 'brash' ? 0.05 : 0.3);

  const p = new THREE.Vector3();
  const unit = new Float32Array(pos.count * 3);
  let peak = 0.1;
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const r = 1 + lumps * noise.noise3d(p.x * 1.1 + o, p.y * 1.1, p.z * 1.1) + lumps * 0.4 * noise.noise3d(p.x * 2.7, p.y * 2.7 + o, p.z * 2.7);
    p.multiplyScalar(r);
    if (spire && p.y > 0) {
      // the peak stands off-centre, like a slab that has tipped over
      const t = 1 - Math.min(1, Math.hypot(p.x - peakAt[0], p.z - peakAt[1]) * 0.8);
      p.y *= 1 + spire * t * t;
    }
    for (const [n, dd] of planes) {
      const k = p.dot(n);
      if (k > dd) p.addScaledVector(n, dd - k);
    }
    if (p.y < 0) p.y *= 0.45; // keep the hidden underwater part small
    // weathering: the cut faces are never quite flat, and their edges have crumbled a little
    if (kind !== 'brash' && p.y > 0) {
      const q = 0.03 * noise.noise3d(p.x * 4.2 + o, p.y * 2.6, p.z * 4.2) + 0.012 * noise.noise3d(p.x * 11, p.y * 7 + o, p.z * 11);
      p.multiplyScalar(1 + q);
    }
    unit.set([p.x, p.y, p.z], i * 3);
    peak = Math.max(peak, p.y);
  }
  // Cuts take off more or less of the top; rescale so h really is the height of the berg.
  for (let i = 0; i < pos.count; i++) {
    p.fromArray(unit, i * 3);
    if (p.y > 0) p.y /= peak;
    p.x += p.y * lean;
    const lx = p.x * w;
    const lz = p.z * d;
    pos.setXYZ(i, x + lx * cr - lz * sr, p.y * h - sinkM, z + lx * sr + lz * cr);
  }
  g.computeVertexNormals();

  const nor = g.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const ice = lin(P.ice);
  const deep = lin(P.iceDeep);
  const snow = lin(P.snow);
  const band = lin(P.band);
  const glow = lin(P.iceGlow[0], P.iceGlow[1]);
  const bandH = Math.min(2.4, 0.35 + h * 0.08);
  const ash = kind !== 'brash' && rng.next() < 0.3 ? { n: new THREE.Vector3(rng.range(-0.4, 0.4), 1, rng.range(-0.4, 0.4)).normalize(), at: rng.range(0.15, 0.6) * h, w: rng.range(0.25, 0.7) } : null;
  const top = h - sinkM;
  for (let f = 0; f < pos.count; f += 3) {
    const cx = (pos.getX(f) + pos.getX(f + 1) + pos.getX(f + 2)) / 3;
    // facets that belong to one cut share a colour
    const fh = hash3(Math.round(nor.getX(f) * 3) + (cx > x ? 0.3 : 0), Math.round(nor.getY(f) * 3), Math.round(nor.getZ(f) * 3) + o);
    for (let v = f; v < f + 3; v++) {
      const nx = nor.getX(v);
      const ny = nor.getY(v);
      const nz = nor.getZ(v);
      const y = pos.getY(v);
      const topness = smoothstep(0.35, 0.85, ny);
      let alb = mix3(ice, snow, topness);
      // lower down the ice is older and clearer, so bluer
      const low = clamp(1 - y / Math.max(top, 0.5), 0, 1);
      alb = mix3(alb, deep, low * low * 0.35 * (1 - topness));
      let blue = (1 - topness) * (0.4 + 0.6 * low) * (blueBerg ? 0.8 : 0.45);
      if (blueBerg) alb = mix3(alb, deep, 0.3 * (1 - topness * 0.7));
      if (fh < 0.1 && topness < 0.6) {
        alb = mix3(alb, deep, 0.55);
        blue *= 1.4;
      }
      if (ash) {
        const s = (pos.getX(v) - x) * ash.n.x + (y - ash.at) * ash.n.y + (pos.getZ(v) - z) * ash.n.z;
        const k = 1 - smoothstep(ash.w * 0.4, ash.w, Math.abs(s));
        alb = mix3(alb, [0.05, 0.05, 0.06], k * 0.85);
        blue *= 1 - k * 0.8;
      }
      let c = iceLight(alb, nx, ny, nz, light, glow, blue);
      // the smooth, wet band just above the water, worn glassy and turquoise
      const b = (1 - smoothstep(bandH * 0.4, bandH, y)) * (1 - topness);
      if (b > 0) {
        const bc = iceLight(band, nx, ny, nz, light, glow, 1.2);
        c = mix3(c, bc, b * 0.85);
      }
      col[v * 3] = c[0];
      col[v * 3 + 1] = c[1];
      col[v * 3 + 2] = c[2];
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));

  // Drift: a slow wander with the current (metres per second) and a gentle bob.
  const drift = new Float32Array(pos.count * 4);
  const big = Math.max(w, d, h);
  const vx = rng.range(0.05, 0.22) * (kind === 'brash' ? 1.3 : 1);
  const vz = rng.range(-0.04, 0.04);
  const ph = rng.range(0, Math.PI * 2);
  const bob = kind === 'brash' ? 0.015 : 0.1 / (1 + big * 0.05);
  for (let i = 0; i < pos.count; i++) drift.set([vx, vz, ph, bob], i * 4);
  g.setAttribute('aDrift', new THREE.BufferAttribute(drift, 4));
  // for the surface shader: how big the berg is and a number of its own
  const info = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) info.set([big, o], i * 2);
  g.setAttribute('aBerg', new THREE.BufferAttribute(info, 2));
  return g;
}

// The surface of the ice, per pixel: meltwater runnels down the steep faces, thin tilted layers of
// old snow, white fracture lines, and wind-packed snow lying on whatever faces up, with a ragged
// edge and a sparkle in the sun. Each kind of detail fades out before it would shimmer.
const BERG_SKIN = /* glsl */ `
  varying vec3 vBergP;
  varying vec3 vBergN;
  varying vec2 vBerg;
  float bergRelief(vec3 p, vec2 across, float steep, float k1, float k2) {
    float a = dot(p.xz, across);
    float runs = dsNoise(vec2(a * 1.5 + vBerg.y, p.y * 0.16)) * 0.6 + dsNoise(vec2(a * 4.2, p.y * 0.4 + vBerg.y)) * 0.4 * k1;
    float lumps = dsNoise3(p * 0.55 + vBerg.y) * 0.6 + dsNoise3(p * 1.9) * 0.3 * k1 + dsNoise3(p * 5.5) * 0.14 * k2;
    return mix(lumps, runs * 0.75 + lumps * 0.45, steep);
  }
  void bergSkin(inout vec3 col) {
    float nl = length(vBergN);
    vec3 n = nl > 1e-4 ? vBergN / nl : vec3(0.0, 1.0, 0.0);
    float fw = length(fwidth(vBergP));
    float k0 = 1.0 - smoothstep(0.35, 1.6, fw);
    if (k0 <= 0.0) return;
    float k1 = 1.0 - smoothstep(0.1, 0.45, fw);
    float k2 = 1.0 - smoothstep(0.03, 0.16, fw);
    float steep = smoothstep(0.75, 0.35, abs(n.y));
    vec2 across = vec2(-n.z, n.x) + vec2(1e-4, 0.0);
    across /= length(across);
    // relief, lit by comparing it with a point a little nearer the sun along the face
    vec3 toSun = uSunDir - n * dot(uSunDir, n);
    toSun /= max(length(toSun), 1e-3);
    float h = bergRelief(vBergP, across, steep, k1, k2);
    float hs = bergRelief(vBergP + toSun * 0.35, across, steep, k1, k2);
    float slope = clamp((h - hs) * 2.4, -1.0, 1.0);
    float lum = dot(col, vec3(0.3, 0.55, 0.15));
    col *= 1.0 + slope * 0.42 * k0;
    col *= mix(vec3(1.0), mix(vec3(0.72, 0.88, 0.98), vec3(1.12, 1.08, 1.04), smoothstep(0.25, 0.7, h)), k0 * 0.8);
    // layers of old snow, tilted with the berg
    vec3 tilt = normalize(vec3(sin(vBerg.y) * 0.35, 1.0, cos(vBerg.y * 1.7) * 0.35));
    float ly = dot(vBergP, tilt) * 1.25 + (dsNoise3(vBergP * 0.3) - 0.5) * 1.2;
    float layer = dsNoise(vec2(ly * 1.7, vBerg.y)) * 0.65 + dsNoise(vec2(ly * 5.0, vBerg.y + 3.0)) * 0.35 * k1;
    col *= mix(vec3(1.0), mix(vec3(0.66, 0.86, 1.0), vec3(1.06), smoothstep(0.32, 0.62, layer)), steep * k0 * 0.6);
    // bubbly white ice between the dense blue
    float milky = steep * k0 * smoothstep(0.42, 0.72, layer * 0.5 + dsNoise3(vBergP * vec3(0.16, 0.3, 0.16) + vBerg.y * 3.0) * 0.55);
    col = mix(col, vec3(0.84, 0.97, 1.08) * lum * 1.4, milky * 0.7);
    // fracture lines
    float cr = abs(dsNoise3(vBergP * vec3(0.42, 0.3, 0.42) + vBerg.y * 2.0) - 0.5);
    float crack = 1.0 - smoothstep(0.0, 0.012 + fw * 0.12, cr);
    col += vec3(0.75, 0.92, 1.0) * lum * crack * 0.55 * k1;
    // snow on the ledges
    float snow = smoothstep(0.42, 0.72, n.y + (h - 0.5) * 0.7) * smoothstep(0.4, 1.6, vBergP.y);
    vec3 lit = vec3(0.93, 0.96, 1.0) * (lum * 1.12 + 0.03);
    col = mix(col, lit, snow * 0.7 * k0);
    vec3 cell = floor(vBergP * 22.0);
    float glint = step(0.992, dsHash13(cell)) * smoothstep(0.2, 0.9, sin(dsHash13(cell + 3.0) * 60.0 + dot(cameraPosition, vec3(0.8, 0.3, 0.6))));
    col += uSunColor * glint * snow * k2 * 1.2;
  }`;

// Ice drifts with the lagoon's current: a wander so slow it reads as stillness, and a faint bob.
// The drift starts at zero, so the bergs begin exactly where they were placed.
function withDrift(material, atmo, sway) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.uniforms.uDriftDir = { value: sway };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform vec2 uDriftDir;\nattribute vec4 aDrift;\nattribute vec2 aBerg;\nvarying vec3 vBergP;\nvarying vec3 vBergN;\nvarying vec2 vBerg;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vBergP = position;
        vBergN = normal;
        vBerg = aBerg;
        {
          const float W = 0.0021;
          float wander = (sin(uTime * W + aDrift.z) - sin(aDrift.z)) / W;
          transformed.xz += (uDriftDir * aDrift.x + vec2(-uDriftDir.y, uDriftDir.x) * aDrift.y) * wander;
          transformed.y += aDrift.w * (sin(uTime * 0.42 + aDrift.z * 7.0) - sin(aDrift.z * 7.0));
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', BERG_SKIN + '\nvoid main() {')
      .replace('#include <color_fragment>', '#include <color_fragment>\nbergSkin(diffuseColor.rgb);');
  };
  material.customProgramCacheKey = () => 'glacier-drift';
  return material;
}

// The calving front: a curtain of ice built along the terminus, with pillars standing proud,
// seracs breaking the top edge and a wave-cut notch at the waterline. Flat facets, baked light.
function terminusGeometry({ noise, ox, x0, x1, zFace, faceTop, taper, light, P }) {
  const cols = 420;
  const rowsF = [-1, 0, 0.05, 0.22, 0.45, 0.68, 0.86, 1];
  const rows = rowsF.length;
  const positions = new Float32Array((cols + 1) * rows * 3);
  for (let i = 0; i <= cols; i++) {
    const x = x0 + ((x1 - x0) * i) / cols;
    const zf = zFace(x);
    const top = faceTop(x);
    const pillar = noise.noise(x / 26 + ox, 1.3) * 0.75 + noise.noise(x / 8 + ox, 7.1) * 0.25;
    for (let r = 0; r < rows; r++) {
      const f = rowsF[r];
      let y = f < 0 ? -4 : f === 0 ? 0.15 : f === 0.05 ? 2.2 : 2.2 + (top - 2.2) * f;
      if (r > 2 && r < rows - 1) y += noise.noise(x / 9 + ox, r * 3.1) * 2.5 * taper(x);
      let z = zf + pillar * 9 * (0.4 + 0.6 * Math.max(f, 0)) - Math.max(f, 0) * 3;
      if (r <= 1) z -= 3.2; // the notch the water has cut
      const xj = x + noise.noise(x / 7, r * 5.7 + ox) * 0.9;
      positions.set([xj, -4 + (y + 4) * taper(x), z], (i * rows + r) * 3);
    }
  }
  const index = [];
  for (let i = 0; i < cols; i++) {
    for (let r = 0; r < rows - 1; r++) {
      const a = i * rows + r;
      const b = a + rows;
      index.push(a, b, a + 1, b, b + 1, a + 1); // wound to face the lagoon
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex(index);
  g = g.toNonIndexed();
  g.computeVertexNormals();

  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const ice = lin(P.ice);
  const deep = lin(P.iceDeep);
  const snow = lin(P.snow);
  const band = lin(P.band);
  const glow = lin(P.iceGlow[0], P.iceGlow[1] * 0.75);
  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    const y = pos.getY(v);
    const top = Math.max(faceTop(x), 1);
    const fy = clamp(y / top, 0, 1);
    const streak = noise.noise(x / 4.5 + ox, 2.2) * 0.5 + 0.5;
    let alb = mix3(mix3(deep, [0.1, 0.25, 0.4], 0.35), ice, smoothstep(0.05, 1.0, fy) * (0.5 + 0.45 * streak));
    const ny = nor.getY(v);
    alb = mix3(alb, snow, smoothstep(0.82, 1, fy) * 0.7 + smoothstep(0.4, 0.9, ny) * 0.3);
    // fresh calving scars show deep blue ice; older stretches are weathered white
    const scar = smoothstep(0.15, 0.6, noise.noise(x / 130 + ox, 6.6));
    alb = mix3(alb, deep, scar * 0.5 * (1 - fy * 0.5));
    alb = mix3(alb, snow, (1 - scar) * 0.2 * fy);
    alb = mix3(alb, ice, smoothstep(0.55, 0.9, fy) * 0.5);
    let c = iceLight(alb, nor.getX(v), ny, nor.getZ(v), light, glow, Math.pow(1 - fy, 1.5) * (0.55 + 0.4 * streak) * (0.8 + scar * 0.6));
    if (y < 2.4) c = mix3(c, iceLight(band, nor.getX(v), ny, nor.getZ(v), light, glow, 0.8), 0.45);
    col.set(c, v * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// Per-pixel life for the calving front: pillars split by dark clefts, tilted layers, white scars
// where a slab has just gone, and a ragged cap of snow along the top.
const FRONT_SKIN = /* glsl */ `
  {
    vec3 p = vWPos;
    float fw = length(fwidth(p));
    float k0 = 1.0 - smoothstep(4.0, 16.0, fw);
    float k1 = 1.0 - smoothstep(0.8, 4.0, fw);
    float bend = dsNoise(vec2(p.x * 0.05, p.y * 0.02)) * 1.6;
    float pillars = dsNoise(vec2(p.x * 0.11 + bend, p.y * 0.012));
    float ribs = dsNoise(vec2(p.x * 0.42 + bend * 2.0, p.y * 0.05));
    float cleft = 1.0 - smoothstep(0.0, 0.16, abs(pillars - 0.5)) ;
    float layer = dsNoise(vec2(p.y * 0.34 + p.x * 0.03 + bend, 3.0)) * 0.6 + dsNoise(vec2(p.y * 1.1 + p.x * 0.05, 9.0)) * 0.4 * k1;
    float lum = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
    vec3 white = vec3(0.8, 0.97, 1.14) * lum * 1.5;
    vec3 ice = mix(diffuseColor.rgb, white, 0.25 + 0.55 * smoothstep(0.35, 0.75, pillars * 0.6 + ribs * 0.4));
    ice *= 0.72 + 0.5 * mix(0.5, ribs, k1) + 0.22 * (layer - 0.5);
    ice *= mix(vec3(1.0), vec3(0.34, 0.56, 0.82), cleft * (0.5 + 0.5 * ribs));
    // broken edges catch the light
    ice += white * 0.5 * smoothstep(0.66, 0.8, ribs) * k1;
    diffuseColor.rgb = mix(diffuseColor.rgb, ice, k0 * smoothstep(1.5, 6.0, p.y));
  }`;

// Per-pixel life for the glacier surface: transverse crevasses in fields, shaded blue, which fade
// out before they get small enough to shimmer. The baked colour holds the large-scale light.
function addIceDetail(mesh, flow) {
  const material = mesh.material;
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uFlow = { value: flow };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aIce;\nvarying float vIce;\nvarying vec3 vIceWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvIce = aIce;\nvIceWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying float vIce;\nvarying vec3 vIceWorld;\nuniform vec2 uFlow;\nvoid main() {')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          // rock and snow away from the glacier: ledges, gullies and wind-blown drifts
          float fwM = length(fwidth(vIceWorld));
          float kA = 1.0 - smoothstep(12.0, 60.0, fwM);
          float kB = 1.0 - smoothstep(4.0, 20.0, fwM);
          float lumM = dot(gl_FragColor.rgb, vec3(0.3, 0.55, 0.15));
          float dark = smoothstep(0.17, 0.06, lumM);
          vec2 wp = vIceWorld.xz + vIceWorld.y * vec2(0.35, 0.2);
          float ledge = dsNoise(vec2(vIceWorld.y * 0.035 + dsNoise(wp * 0.006) * 4.0, dot(wp, vec2(0.006, 0.004)))) * 0.55 + dsNoise(vec2(vIceWorld.y * 0.1 + dsNoise(wp * 0.017) * 3.0, dot(wp, vec2(0.021, -0.017)))) * 0.45;
          float rough = dsNoise(wp * 0.03) * 0.5 * kA + dsNoise(wp * 0.09) * 0.32 * kB + dsNoise(wp * 0.25) * 0.18 * kB;
          float kM = (1.0 - vIce) * kA;
          // folds in the snow and the rock, finer than the mesh, lit from the sun's side
          if (kM > 0.0) {
            vec3 q = vIceWorld * vec3(0.0052, 0.0068, 0.0052);
            float f0 = 0.0;
            float f1 = 0.0;
            float amp = 0.5;
            vec3 toS = uSunDir * 0.13;
            for (int i = 0; i < 3; i++) {
              float a = 1.0 - abs(dsNoise3(q) * 2.0 - 1.0);
              float b = 1.0 - abs(dsNoise3(q + toS) * 2.0 - 1.0);
              f0 += amp * a * a;
              f1 += amp * b * b;
              q = vec3(q.z * 1.6 + q.x * 1.2, q.y * 2.1, q.z * 1.2 - q.x * 1.6) + 3.7;
              toS = vec3(toS.z * 1.6 + toS.x * 1.2, toS.y * 2.1, toS.z * 1.2 - toS.x * 1.6);
              amp *= 0.52;
            }
            float relief = clamp(1.0 + (f0 - f1) * 2.6, 0.45, 1.6);
            gl_FragColor.rgb *= mix(vec3(1.0), relief * mix(vec3(0.82, 0.9, 1.04), vec3(1.05, 1.03, 1.0), smoothstep(0.2, 0.6, f0)), kM * smoothstep(20.0, 160.0, vIceWorld.y));
          }
          gl_FragColor.rgb *= mix(1.0, mix(0.92 + 0.18 * rough, 0.55 + 0.9 * ledge * (0.6 + 0.8 * rough), dark), kM);
          // snow caught on the ledges
          gl_FragColor.rgb += vec3(0.3, 0.33, 0.38) * dark * smoothstep(0.55, 0.75, ledge * 0.6 + rough * 0.7) * smoothstep(60.0, 260.0, vIceWorld.y) * kM * 0.35;
        }
        if (vIce > 0.01) {
          vec2 p = vIceWorld.xz;
          vec2 q = vec2(dot(p, uFlow), dot(p, vec2(-uFlow.y, uFlow.x))); // along, across the flow
          float warp = dsNoise(q * vec2(0.004, 0.0025)) * 3.0 + dsNoise(q * 0.02) * 0.5;
          float field = smoothstep(0.35, 0.65, dsNoise(p * 0.0022 + 3.0) * 0.7 + dsNoise(p * 0.009) * 0.3);
          float k = 0.0;
          // two sizes of crevasse, each fading out before it would shimmer
          for (int i = 0; i < 2; i++) {
            float period = i == 0 ? 34.0 : 90.0;
            float ph = q.x / period + warp * (1.0 + float(i)) + q.y * q.y * 0.0000015;
            float fw = fwidth(ph);
            float s = abs(fract(ph) - 0.5) * 2.0;
            float crack = smoothstep(0.62 - fw, 0.92 + fw, s);
            k = max(k, crack * (1.0 - smoothstep(0.18, 0.5, fw)));
          }
          k *= field * vIce;
          gl_FragColor.rgb *= mix(vec3(1.0), vec3(0.4, 0.64, 0.92), k);
          gl_FragColor.rgb *= mix(1.0, 0.9 + 0.2 * dsNoise(p * 0.06), vIce);
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'glacier-ice-terrain';
  return mesh;
}

// Still, dark glacial water: a mirror rendered at reduced resolution, with patches of faint
// cat's-paw ripples between stretches of glass, and a cold teal body colour where you look down.
const LagoonShader = {
  name: 'Lagoon',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uBreeze: { value: 1 },
    uTexel: { value: null },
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
    uniform float uBreeze;
    uniform vec2 uTexel;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      float paw = smoothstep(0.45, 0.8, dsNoise(p * 0.004 + vec2(uTime * 0.01, 0.0)) * 0.7 + dsNoise(p * 0.013 - uTime * 0.02) * 0.3);
      vec2 rip = vec2(dsNoise(p * 0.08 + vec2(uTime * 0.15, 0.0)) - 0.5, dsNoise(p * 0.08 + vec2(4.0, uTime * 0.12)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.3 - uTime * 0.3) - 0.5, dsNoise(p * 0.3 + 7.0 + uTime * 0.25) - 0.5);
      float amt = (0.0025 + 0.01 * paw) * uBreeze * exp(-dist / 1200.0);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * amt;
      // a soft five-tap read: the half-resolution mirror would otherwise sparkle where far,
      // sub-pixel ridges alias
      vec2 st = uv.xy / uv.w;
      vec3 refl = texture2D(tDiffuse, st).rgb * 0.4;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.8, 0.5)).rgb * 0.15;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.8, -0.5)).rgb * 0.15;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.5, 0.8)).rgb * 0.15;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.5, -0.8)).rgb * 0.15;
      refl = max(refl, 0.0);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.34, 0.8, fres) * (1.0 + paw * 0.06 * uBreeze) + color * (1.0 - fres);
      // skim ice: thin new plates, pushed together where the water is stillest, with pale raised rims
      float still = smoothstep(0.5, 0.68, dsNoise(p * 0.017 + 21.0) * 0.65 + dsNoise(p * 0.05 + 5.0) * 0.35) * (1.0 - smoothstep(120.0, 320.0, dist));
      if (still > 0.0) {
        vec2 g = p * 0.42 + (vec2(dsNoise(p * 0.5), dsNoise(p * 0.5 + 8.0)) - 0.5) * 0.7;
        vec2 i0 = floor(g);
        float d1 = 9.0;
        float d2 = 9.0;
        vec2 best = i0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 c = i0 + vec2(float(x), float(y));
          float d = length(g - c - 0.1 - 0.8 * vec2(dsHash12(c), dsHash12(c + 17.3)));
          if (d < d1) { d2 = d1; d1 = d; best = c; } else if (d < d2) d2 = d;
        }
        float px = max(length(fwidth(g)), 1e-3);
        float gapI = d2 - d1;
        float size = 0.05 + 0.2 * dsHash12(best + 3.0) + (1.0 - still) * 0.5;
        float plate = smoothstep(size - px, size + px + 0.03, gapI) ;
        float rimI = plate * (1.0 - smoothstep(size + 0.03, size + 0.12 + px, gapI));
        float frost = dsNoise(p * 2.3) * 0.5 + dsNoise(p * 7.0) * 0.5;
        vec3 skyI = atmoBase(normalize(vec3(-V.x, max(V.y, 0.05), -V.z)));
        vec3 iceI = mix(col, skyI * vec3(0.8, 0.95, 1.0), 0.2 + 0.34 * frost);
        iceI += skyI * rimI * 0.13;
        col = mix(col, iceI, plate * still * (1.0 - smoothstep(0.25, 0.8, px)));
      }
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'glacier-lagoon',
  title: 'Glacier Lagoon',
  subtitle: 'Icebergs adrift in still polar light',
  swatch: ['#7fe0ea', '#28406e'],
  seed: 11,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 1000);

    // The glacier comes down a valley straight ahead and ends in a lobe-shaped calving front
    // across the lagoon; its axis wanders a little up the valley.
    const gx = rng.sign() * rng.range(80, 320);
    const halfW = rng.range(1050, 1350);
    const Z0 = rng.range(-950, -760);
    const bulge = rng.range(60, 170);
    const faceH = rng.range(42, 62);
    const slant = -Math.sign(gx) * rng.range(0.08, 0.28);
    const rise = rng.range(0.035, 0.055);
    const mountainH = rng.range(1500, 2100);
    const valleyX = (z) => gx + slant * Math.max(0, Z0 - z) * (1 + Math.max(0, Z0 - z) / 6000);
    const valleyHW = (z) => halfW * (1 - 0.4 * smoothstep(-1000, -8000, z));
    const zFace = (x) => {
      const u = (x - gx) / halfW;
      return Z0 - bulge * u * u + noise.noise(x / 260 + ox, 0.5) * 22;
    };
    const faceBase = (x) => {
      const u = Math.abs(x - gx) / halfW;
      return faceH * (1 - 0.35 * Math.pow(Math.min(u, 1.2), 4)) * (0.85 + 0.15 * noise.noise(x / 420 + ox, 2.5));
    };
    const faceTop = (x) => faceBase(x) + 8 * Math.pow(Math.max(0, noise.noise(x / 48 + ox, 9.1)), 1.3) + noise.noise(x / 14, 3.3) * 1.6;

    const look = (Math.atan2(gx, -Z0) * 180) / Math.PI + rng.range(-5, 5);
    const sunSide = rng.sign();
    const sunDir = sunDirection(look + sunSide * rng.range(...P.sunAz), rng.range(...P.sunEl));
    const light = { sunDir, sun: lin(...P.sun), sky: lin(...P.sky), ground: lin(...P.bounce) };

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.75,
      sunDir,
      sunColor: [P.sun[0], 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { density: 0.00009, falloff: 0.0009, base: 0, tint: [P.haze, 0.45] },
      clouds: {
        cover: rng.range(...P.clouds.cover),
        scale: rng.range(0.6, 0.9),
        lit: P.clouds.lit,
        shade: P.clouds.shade,
        opacity: P.clouds.opacity,
        height: 0.3,
        wind: [0.003, 0.001],
      },
    });

    // One height function for everything: the lagoon floor, the valley walls opening out towards
    // the camera, mountains behind, and the glacier's ice surface (convex across, steepening up
    // the valley) with its calving front. surface() also says how much of a point is ice.
    const surface = (x, z) => {
      const vx = valleyX(z);
      const hw = valleyHW(z);
      const open = smoothstep(Z0 + 100, 300, z); // the lagoon widens towards the viewer
      const u = Math.abs(x - vx) / (hw * (1 + open * 1.5));
      const wall = smoothstep(0.95, 1.6, u);
      const bank = smoothstep(0.8, 1.05, u); // moraine banks that hold the ends of the front
      const massif = fbm2(noise, x / 3800 + ox, z / 3800 + 3, 3) * 0.5 + 0.5;
      const ridges = ridged2(noise, x / 1700 + ox, z / 1700, 5);
      const peaks = Math.pow(massif, 1.2) * (0.5 + 0.5 * ridges) * mountainH;
      const back = smoothstep(-1200, -4800, z); // low moraine hills by the lagoon, mountains behind
      const lumps = (fbm2(noise, x / 420 + ox, z / 420, 4) * 0.5 + 0.5) * 160;
      let rock = -18 + bank * (50 + lumps * 0.5) + wall * (lumps * 0.5 + back * (peaks + 200));
      const head = smoothstep(-7000, -10500, z);
      if (head > 0) rock = Math.max(rock, head * (peaks * 1.1 + 250));

      const zf = zFace(x);
      const dd = zf - z;
      const uv = (x - vx) / hw;
      if (dd <= 0 || Math.abs(uv) > 1.25) return [rock, 0];
      const ramp = smoothstep(0, 55, dd);
      const bumps = fbm2(noise, x / 90 + ox, z / 140, 3) * 6;
      // two icefalls, broken into seracs, and arcs of pressure ridges (ogives) below them
      const fallA = smoothstep(2000, 2800, dd);
      const fallB = smoothstep(4200, 5200, dd);
      const broken = (fallA * (1 - fallA) + fallB * (1 - fallB)) * 4;
      const seracs = broken * 22 * ridged2(noise, x / 110 + ox, z / 110, 3);
      const ogive = 5 * Math.sin(((dd + 420 * uv * uv) / 230) * Math.PI * 2) * smoothstep(250, 800, dd) * (1 - smoothstep(1700, 2100, dd));
      const front = 11 * ridged2(noise, x / 75 + ox, z / 75, 3) * (1 - smoothstep(120, 600, dd)); // broken ice behind the front
      const surf = faceBase(x) + rise * dd + 0.000012 * dd * dd - 60 * uv * uv + bumps + 50 * fallA + 70 * fallB + seracs + ogive + front;
      const ice = -18 + (surf + 18) * ramp;
      if (ice < rock) return [rock, 0];
      return [ice, 1 - smoothstep(1.0, 1.2, Math.abs(uv))];
    };

    const iceAlb = lin(P.ice);
    const deepAlb = lin(P.iceDeep);
    const snowAlb = lin(P.snow);
    const rockAlb = lin(P.rock);
    const moss = lin('#232a1e');
    const medial = rng.next() < 0.5 ? { at: rng.range(-0.4, 0.4), w: rng.range(0.07, 0.11) } : null;
    const terrain = buildTerrain({
      atmo,
      size: 12400,
      segments: 360,
      center: [0, -4300],
      height: (x, z) => surface(x, z)[0],
      albedo: (x, z, h, nx, ny) => {
        const [, iceK] = surface(x, z);
        const j = noise.noise(x / 70, z / 70) * 0.06 + noise.noise(x / 300 + ox, z / 300) * 0.06;
        const snowLine = 200 + noise.noise(x / 900, z / 900 + ox) * 120;
        const s = smoothstep(0.5, 0.64, ny + j + Math.min((h - snowLine) / 2500, 0.1)) * smoothstep(snowLine - 80, snowLine + 80, h);
        let c = mix3(mix3(rockAlb, moss, smoothstep(0.85, 0.97, ny) * (1 - smoothstep(60, 220, h)) * 0.8), snowAlb, s);
        if (iceK > 0) {
          const uv = (x - valleyX(z)) / valleyHW(z);
          let ic = mix3(iceAlb, deepAlb, smoothstep(0.93, 0.8, ny) * 0.55);
          ic = mix3(ic, [0.28, 0.3, 0.33], smoothstep(0.35, 0.8, noise.noise(x / 160 + ox, z / 220)) * 0.25 * smoothstep(1800, 300, zFace(x) - z));
          // dark moraine stripes along the edges and, on some days, down the middle
          let m = smoothstep(0.82, 1.0, Math.abs(uv)) * 0.8;
          if (medial) m = Math.max(m, 0.6 * (1 - smoothstep(0, medial.w, Math.abs(uv - medial.at - noise.noise(z / 900, ox) * 0.05))));
          ic = mix3(ic, [0.06, 0.06, 0.07], m * 0.85);
          c = mix3(c, ic, iceK);
        }
        return c;
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 12,
      shadowReach: 0.3,
      aoStrength: 0.005,
      aoRadius: 4,
    });
    {
      const pos = terrain.mesh.geometry.attributes.position;
      const ice = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) ice[i] = surface(pos.getX(i), pos.getZ(i))[1];
      terrain.mesh.geometry.setAttribute('aIce', new THREE.BufferAttribute(ice, 1));
    }
    const flowDir = new THREE.Vector2(0, 1);
    scene.add(addIceDetail(terrain.mesh, flowDir));

    // The calving front, reaching a little into the rock at both ends.
    const front = new THREE.Mesh(
      terminusGeometry({ noise, ox, x0: gx - halfW * 0.95, x1: gx + halfW * 0.95, zFace, faceTop, taper: (x) => smoothstep(0.93, 0.76, Math.abs(x - gx) / halfW), light, P }),
      withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'glacier-front', code: FRONT_SKIN }),
    );
    scene.add(front);

    // Icebergs: a hero berg off to one side in the middle distance, a scatter of others out to the
    // front, and brash ice near the camera. All are merged into one mesh that drifts in the shader.
    const fwd = heading(look);
    const right = heading(look + 90);
    const placed = [];
    const parts = [];
    const free = (x, z, r) => terrain.heightAt(x, z) < -3 && placed.every((b) => Math.hypot(b[0] - x, b[1] - z) > (b[2] + r) * 1.15);
    const add = (x, z, w, d, h, detail, kind) => {
      placed.push([x, z, Math.max(w, d)]);
      parts.push(bergGeometry({ rng, noise, x, z, w, d, h, detail, kind, light, P }));
    };
    const kinds = ['dome', 'table', 'spire', 'dome', 'table'];
    {
      const dist = rng.range(110, 170);
      const side = rng.sign() * rng.range(0.14, 0.22) * dist;
      const w = rng.range(22, 34);
      add(fwd.x * dist + right.x * side, fwd.z * dist + right.z * side, w, w * rng.range(0.6, 0.9), rng.range(12, 19), 22, rng.pick(['spire', 'table', 'dome', 'spire']));
    }
    const zLimit = (x) => zFace(x) + 60;
    const bergCount = Math.floor(rng.range(46, 64));
    for (let tries = 0; tries < 900 && parts.length < bergCount; tries++) {
      const dist = 45 + Math.pow(rng.next(), 0.8) * 700;
      const ang = (look + rng.range(-46, 46)) * (Math.PI / 180);
      const x = Math.sin(ang) * dist;
      const z = -Math.cos(ang) * dist;
      if (z < zLimit(x)) continue;
      // smaller close by, with the odd big one further out
      const sz = (2 + Math.pow(rng.next(), 2.4) * 14) * (0.5 + dist / 500);
      if (!free(x, z, sz)) continue;
      const h = sz * rng.range(0.35, 0.75);
      add(x, z, sz, sz * rng.range(0.55, 1), h, dist < 160 ? 11 : sz > 8 ? 7 : 4, rng.pick(kinds));
    }
    // Brash ice in loose rafts on the water near the camera.
    for (let tries = 0; tries < 2400 && parts.length < bergCount + 170; tries++) {
      const dist = 16 + Math.pow(rng.next(), 1.5) * 420;
      const ang = (look + rng.range(-50, 50)) * (Math.PI / 180);
      const x = Math.sin(ang) * dist;
      const z = -Math.cos(ang) * dist;
      if (noise.noise(x / 45 + ox, z / 45) < 0.3) continue;
      const sz = rng.range(0.3, 1.2) * (0.6 + dist / 180);
      if (!free(x, z, sz)) continue;
      add(x, z, sz, sz * rng.range(0.5, 1), sz * rng.range(0.25, 0.5), dist < 80 ? 3 : 1, 'brash');
    }
    const bergGeo = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    const drift = heading(look + sunSide * 90 + rng.range(-20, 20));
    const bergs = new THREE.Mesh(bergGeo, withDrift(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, new THREE.Vector2(drift.x, drift.z)));
    bergs.frustumCulled = false;
    scene.add(bergs);

    // The lagoon itself.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const texW = Math.max(256, Math.floor(size.x * 0.5));
    const texH = Math.max(256, Math.floor(size.y * 0.5));
    const water = new Reflector(new THREE.PlaneGeometry(7000, 7000), {
      shader: LagoonShader,
      textureWidth: texW,
      textureHeight: texH,
      color: 0x000000,
      clipBias: 0.002,
      // no MSAA here: at the mirror's oblique near plane, multisampled edge pixels extrapolate
      // colours into speckles; the soft five-tap read in the shader smooths the edges instead
      multisample: 0,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.water));
    water.material.uniforms.uBreeze.value = rng.range(0.5, 1.4);
    water.material.uniforms.uTexel.value = new THREE.Vector2(1 / texW, 1 / texH);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0, -1500);
    scene.add(water);

    // Now and then, diamond dust: a few ice crystals glinting in the air.
    if (rng.next() < 0.6) {
      const dust = createParticles({
        rng,
        count: 420,
        box: [70, 30, 70],
        color: [P.sun[0], 1.6],
        size: 0.045,
        velocity: [drift.x * 0.3, -0.08, drift.z * 0.3],
        sway: 0.7,
        additive: true,
        opacity: 0.8,
        twinkle: 1,
      });
      scene.add(dust.object);
      addUpdater(dust.update);
    }

    const camX = rng.range(-12, 12);
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.28, 0.45, 1.6],
        godRays: P.sunEl[1] < 8 ? { strength: 0.18, threshold: 4.5, tint: '#ffe6c0' } : null,
        vignette: 0.36,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const x = camX + Math.sin(t * 0.011) * 16;
        const z = Math.sin(t * 0.007) * 9;
        pos.set(right.x * x + fwd.x * z, 3.0 + Math.sin(t * 0.43) * 0.07 + Math.sin(t * 0.27) * 0.05, right.z * x + fwd.z * z);
        const aim = heading(look + Math.sin(t * 0.013) * 5);
        // a touch upwards, so the waterline sits a little below the middle
        target.set(pos.x + aim.x * 1000, pos.y + 62, pos.z + aim.z * 1000);
      },
    };
  },
};
