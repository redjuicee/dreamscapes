import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { boulder, createStalks, foliageMaterial, leafyShrub, leafyTree, plant, ROCK_DETAIL, withSurface } from '../flora.js';
import { limb, paint, puff, withSway } from '../natureKit.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, heading, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// East African grassland: flat-topped acacias, a family of elephants on the move, giraffes at the
// trees, and a snow-capped volcano floating on the haze at the far edge of the plain.

const PALETTES = [
  {
    // first light: a rose sky, mist on the plain, the snows catching the sun
    name: 'dawn', sunAz: [34, 46], sunEl: [7, 10],
    zenith: ['#4474c4', 0.9], horizon: ['#ff9c70', 0.78], ground: '#6a5648', sun: '#ffb070', sunK: 3.3, glow: [0.42, 5, 2.6, 1.0], horizonGlow: 0.55, disc: '#ff7c34', curve: 0.5,
    fill: ['#94a4d8', 0.62], bounce: '#6a5038',
    fog: { density: 0.00026, falloff: 0.0062, tint: ['#f4c4b4', 0.4] },
    clouds: { cover: [0.36, 0.48], lit: ['#ffd0b4', 1.25], shade: '#9c92b8', opacity: 0.85 },
    grass: ['#8c7c3c', '#d0a95c', '#6c7a38'], foot: '#40341c', leaf: ['#26351c', '#66793a', '#b8a856'], rock: '#6f6470', snow: '#fff2ee',
    exposure: 0.98, grade: { contrast: 1.08, saturation: 1.08, lift: '#0c0814' },
  },
  {
    // the end of a hot day: a great red sun and long silhouettes
    name: 'evening', sunAz: [13, 18], sunEl: [4.2, 5.4],
    zenith: ['#4a4684', 1], horizon: ['#ff8c44', 0.85], ground: '#4c3022', sun: '#ff9040', sunK: 3.0, glow: [0.6, 9, 4.5, 1.6], horizonGlow: 0.8, curve: 0.8,
    fill: ['#8a6c9c', 0.6], bounce: '#5c3a24',
    fog: { density: 0.00034, falloff: 0.0045, tint: ['#f08a50', 0.35] },
    clouds: { cover: [0.2, 0.36], lit: ['#ffb070', 1.3], shade: '#7c5074', opacity: 0.85 },
    grass: ['#94702c', '#d89c48', '#74682c'], foot: '#3a2614', leaf: ['#1e2414', '#54562a', '#a07c34'], rock: '#6c5060', snow: '#ffe4d4',
    exposure: 0.92, grade: { contrast: 1.1, saturation: 0.98, lift: '#120612' },
  },
  {
    // after the rains: green grass and tall white clouds
    name: 'rains', sunAz: [74, 96], sunEl: [30, 38],
    zenith: ['#2f6cc4', 1], horizon: ['#c4dcf0', 1.0], ground: '#5c6440', sun: '#fff0d4', sunK: 2.6, glow: [0.5, 8, 30, 0.7], horizonGlow: 0.3, curve: 0.65,
    fill: ['#8cb0e4', 0.72], bounce: '#5c6434',
    fog: { density: 0.0001, falloff: 0.0034, tint: ['#9fbcdc', 0.6] },
    clouds: { cover: [0.46, 0.56], lit: ['#ffffff', 1.25], shade: '#8ea4c4', opacity: 0.95 },
    grass: ['#74803a', '#aeaa58', '#566a34'], foot: '#343a1c', leaf: ['#22381c', '#587836', '#a0ac58'], rock: '#6c7284', snow: '#ffffff',
    exposure: 0.88, grade: { contrast: 1.07, saturation: 1.05 },
  },
];

const V = (x, y, z) => new THREE.Vector3(x, y, z);

// A closed tube through a list of [x, y, z, ry, rz] sections; the rings stand square to the path.
function loft(sections, sides = 12) {
  const pos = [];
  const index = [];
  const n = sections.length;
  for (let i = 0; i < n; i++) {
    const [x, y, z, ry, rz] = sections[i];
    const a = sections[Math.max(i - 1, 0)];
    const b = sections[Math.min(i + 1, n - 1)];
    const d = V(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const side = Math.abs(d.z) > 0.9 ? V(1, 0, 0) : V(0, 0, 1);
    const up = V(0, 0, 0).crossVectors(side, d).normalize();
    side.crossVectors(d, up);
    for (let k = 0; k < sides; k++) {
      const t = (k / sides) * Math.PI * 2;
      const c = Math.cos(t) * ry;
      const s = Math.sin(t) * rz;
      pos.push(x + up.x * c + side.x * s, y + up.y * c + side.y * s, z + up.z * c + side.z * s);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < sides; k++) {
      const a = i * sides + k;
      const b = i * sides + ((k + 1) % sides);
      index.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  for (const [ring, flip] of [[0, false], [n - 1, true]]) {
    const c = pos.length / 3;
    pos.push(...sections[ring].slice(0, 3));
    for (let k = 0; k < sides; k++) {
      const a = ring * sides + k;
      const b = ring * sides + ((k + 1) % sides);
      if (flip) index.push(c, b, a);
      else index.push(c, a, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// Joins body parts, bakes their light and marks what moves: aGait = (phase, pivot height, kind),
// kind 0 still, 1 a striding leg, 2 a swinging trunk or tail, 3 an ear.
function animal(build, light) {
  const parts = [];
  const L = light.sunDir;
  build((g0, colour, gait = [0, 0, 0]) => {
    const g = g0.index ? g0.toNonIndexed() : g0;
    if (g !== g0) g0.dispose();
    g.deleteAttribute('uv');
    paint(g, (x, y, z, nx, ny, nz) => {
      const c = typeof colour === 'function' ? colour(x, y, z) : colour;
      const d = nx * L.x + ny * L.y + nz * L.z;
      const direct = Math.max(0, d) * 0.92 + Math.max(0, d + 0.35) * 0.08;
      const low = 0.55 + 0.45 * smoothstep(0, 0.5, y); // the belly and legs sit in the shade of the body and grass
      return [0, 1, 2].map((k) => c[k] * (light.sun[k] * direct + (light.ground[k] + (light.sky[k] - light.ground[k]) * (ny * 0.5 + 0.5)) * low));
    });
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set(gait, i * 3);
    g.setAttribute('aGait', new THREE.BufferAttribute(a, 3));
    parts.push(g);
  });
  const out = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return out;
}

// One unit to the shoulder, facing +x.
const elephant = (tusks, noise) => (add) => {
  const hide = lin('#8a7a6c');
  const dusty = lin('#a88664');
  const skin = (x, y, z) => mix3(hide, dusty, clamp(0.35 + 0.5 * noise.noise3d(x * 4, y * 4, z * 4) + 0.5 * (y - 0.6), 0, 1));
  add(loft([
    [-0.665, 0.7, 0, 0.03, 0.03], [-0.64, 0.69, 0, 0.13, 0.1], [-0.56, 0.665, 0, 0.225, 0.18], [-0.42, 0.65, 0, 0.29, 0.25], [-0.2, 0.62, 0, 0.31, 0.295],
    [0.02, 0.615, 0, 0.315, 0.31], [0.22, 0.65, 0, 0.32, 0.29], [0.38, 0.7, 0, 0.29, 0.235], [0.5, 0.755, 0, 0.235, 0.18], [0.6, 0.81, 0, 0.215, 0.165],
    [0.71, 0.845, 0, 0.215, 0.165], [0.81, 0.83, 0, 0.185, 0.145], [0.89, 0.775, 0, 0.135, 0.11], [0.935, 0.72, 0, 0.095, 0.085],
  ], 16), skin);
  add(loft([[0.9, 0.77, 0, 0.1, 0.09], [0.975, 0.66, 0, 0.078, 0.072], [1.02, 0.52, 0, 0.062, 0.06], [1.035, 0.37, 0, 0.05, 0.05], [1.02, 0.23, 0, 0.042, 0.042], [1.03, 0.12, 0, 0.036, 0.036], [1.075, 0.06, 0, 0.028, 0.03]], 9), skin, [0.6, 0.74, 2]);
  const leg = (x, z, hip, r, phase) =>
    add(loft([[x, hip, z * 0.85, r * 1.5, r * 1.05], [x + 0.01, hip * 0.72, z, r * 1.1, r * 0.98], [x + 0.005, hip * 0.45, z, r * 0.82, r * 0.8], [x - 0.005, hip * 0.2, z, r * 0.76, r * 0.76], [x, 0.03, z, r * 0.92, r * 0.92], [x, 0, z, r * 0.9, r * 0.9]], 10), skin, [phase, hip, 1]);
  leg(0.34, 0.15, 0.56, 0.115, 0);
  leg(0.36, -0.15, 0.56, 0.115, Math.PI);
  leg(-0.44, 0.15, 0.58, 0.12, Math.PI * 0.6);
  leg(-0.46, -0.15, 0.58, 0.12, Math.PI * 1.6);
  for (const s of [-1, 1]) {
    // an ear like a map of Africa, hinged at the back of the head and standing a little away from it
    const e = new THREE.SphereGeometry(1, 12, 8);
    const q = e.attributes.position;
    for (let i = 0; i < q.count; i++) {
      const x = q.getX(i);
      const y = q.getY(i);
      const taper = y < 0 ? 1 + y * 0.42 : 1 - y * 0.1;
      q.setXYZ(i, x * 0.17 * taper, y * 0.25, q.getZ(i) * 0.018 + 0.05 * (0.6 - x));
    }
    e.scale(1, 1, s);
    if (s < 0) e.index.array.reverse();
    e.computeVertexNormals();
    e.translate(0.55, 0.77, s * 0.165);
    add(e, mix3(hide, dusty, 0.2), [s, 0.55, 3]);
    if (tusks) {
      const ivory = lin('#efe2c4');
      add(loft([[0.86, 0.67, s * 0.085, 0.024, 0.024], [0.95, 0.58, s * 0.11, 0.022, 0.022], [1.05, 0.55, s * 0.12, 0.017, 0.017], [1.14, 0.58, s * 0.11, 0.006, 0.006]], 6), ivory);
    }
  }
  add(limb(V(-0.655, 0.74, 0), V(-0.71, 0.34, 0), 0.022, 0.01, 5), hide, [2, 0.74, 2]);
  add(puff(V(-0.712, 0.3, 0), 0.026, 1.8, 1, 0), lin('#3a302a'), [2, 0.74, 2]);
};

// One unit to the horns, facing +x.
const giraffe = (noise, off) => (add) => {
  const cream = lin('#dcc39a');
  const patchC = lin('#8a5226');
  const coat = (x, y, z) => {
    const n = Math.abs(noise.noise3d(x * 15 + off, y * 13, z * 13));
    return mix3(cream, patchC, smoothstep(0.1, 0.2, n) * smoothstep(0.2, 0.36, y));
  };
  add(loft([[-0.215, 0.53, 0, 0.02, 0.02], [-0.2, 0.525, 0, 0.06, 0.045], [-0.15, 0.525, 0, 0.083, 0.064], [-0.08, 0.53, 0, 0.09, 0.072], [0, 0.54, 0, 0.096, 0.076], [0.07, 0.56, 0, 0.102, 0.07], [0.13, 0.592, 0, 0.09, 0.056], [0.17, 0.625, 0, 0.07, 0.042], [0.2, 0.67, 0, 0.052, 0.034], [0.235, 0.74, 0, 0.041, 0.028], [0.27, 0.82, 0, 0.034, 0.024], [0.297, 0.89, 0, 0.029, 0.022], [0.315, 0.94, 0, 0.028, 0.022], [0.335, 0.962, 0, 0.026, 0.022]], 14), coat);
  add(loft([[0.312, 0.955, 0, 0.024, 0.022], [0.345, 0.957, 0, 0.031, 0.026], [0.385, 0.935, 0, 0.023, 0.019], [0.42, 0.912, 0, 0.017, 0.015], [0.436, 0.9, 0, 0.012, 0.011]], 9), mix3(cream, patchC, 0.35));
  const leg = (x, z, hip, phase) =>
    add(loft([[x, hip, z * 0.7, 0.05, 0.034], [x + 0.006, hip * 0.8, z, 0.032, 0.024], [x + 0.004, hip * 0.52, z, 0.018, 0.016], [x + 0.004, hip * 0.46, z, 0.02, 0.018], [x - 0.004, hip * 0.22, z, 0.0115, 0.0115], [x, 0.03, z, 0.013, 0.013], [x + 0.004, 0, z, 0.017, 0.015]], 8), (a, b, c) => (b < 0.24 ? cream : coat(a, b, c)), [phase, hip, 1]);
  leg(0.115, 0.036, 0.54, 0);
  leg(0.125, -0.036, 0.54, Math.PI);
  leg(-0.155, 0.036, 0.53, Math.PI * 0.5);
  leg(-0.165, -0.036, 0.53, Math.PI * 1.5);
  for (const s of [-1, 1]) {
    add(limb(V(0.328, 0.975, s * 0.012), V(0.32, 1.02, s * 0.015), 0.006, 0.007, 5), lin('#3c2818'));
    const e = new THREE.SphereGeometry(1, 6, 5);
    e.scale(0.01, 0.012, 0.026);
    e.rotateX(s * -0.4);
    e.translate(0.31, 0.968, s * 0.04);
    add(e, cream);
  }
  // the mane is a dark ridge down the back of the neck
  add(loft([[0.17, 0.7, 0, 0.008, 0.005], [0.2, 0.765, 0, 0.012, 0.006], [0.24, 0.85, 0, 0.012, 0.006], [0.285, 0.945, 0, 0.01, 0.006], [0.3, 0.975, 0, 0.004, 0.004]], 5), lin('#5c3416'));
  add(limb(V(-0.212, 0.545, 0), V(-0.228, 0.36, 0), 0.008, 0.004, 5), cream, [1, 0.545, 2]);
  add(puff(V(-0.229, 0.335, 0), 0.012, 2.2, 1, 0), lin('#241810'), [1, 0.545, 2]);
};

function walking(atmo, { stride = 0.32, rate = 2.4, key }) {
  const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uStride = { value: stride };
    shader.uniforms.uRate = { value: rate };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aGait;\nuniform float uTime;\nuniform float uStride;\nuniform float uRate;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        {
          float who = float(gl_InstanceID) * 1.9;
          float size = max(length(instanceMatrix[1].xyz), 0.1);
          float ph = uTime * uRate / sqrt(size * 0.31) + aGait.x + who;
          float reach = max(aGait.y - position.y, 0.0);
          if (aGait.z > 0.5 && aGait.z < 1.5) {
            transformed.x += sin(ph) * uStride * reach;
            transformed.y += max(cos(ph), 0.0) * 0.12 * uStride * smoothstep(0.0, 1.0, reach / max(aGait.y, 0.01));
          } else if (aGait.z < 2.5 && aGait.z > 1.5) {
            transformed.x += sin(uTime * 0.9 + who + aGait.x) * 0.09 * reach;
            transformed.z += sin(uTime * 0.7 + who * 2.0 + aGait.x) * 0.16 * reach;
          } else if (aGait.z > 2.5) {
            float flap = 0.5 + 0.5 * sin(uTime * 1.1 + who);
            transformed.z += aGait.x * max(0.62 - position.x, 0.0) * 0.75 * flap * flap;
          }
          transformed.y += (1.0 - step(0.5, aGait.z)) * 0.008 * sin(ph * 2.0) * step(0.01, uStride);
        }`,
      );
  };
  material.customProgramCacheKey = () => `dreamscapes-atmosphere-${key}`;
  return material;
}

export default {
  id: 'acacia-plains',
  title: 'Acacia Plains',
  subtitle: 'Elephants crossing the grass below a snowy volcano',
  swatch: ['#ffc48e', '#6a7a3c'],
  seed: 9,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 600);
    const look = 0;
    const flank = rng.sign(); // the sun's side
    const sunDir = sunDirection(look + flank * rng.range(...P.sunAz), rng.range(...P.sunEl));
    const fwd = heading(look);
    const side = heading(look + 90);
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.curve,
      sunDir,
      sunColor: [P.disc ?? P.sun, 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { ...P.fog, base: 0, noise: [0.35, 0.0016, 1.5, 0.6] },
      clouds: { cover: rng.range(...P.clouds.cover), scale: 0.95, lit: P.clouds.lit, shade: P.clouds.shade, opacity: P.clouds.opacity, height: 0.16, wind: [0.003, 0.001] },
    });

    // ------------------------------------------------------------------ land
    const mu = -flank * rng.range(500, 1500); // the volcano stands across from the sun
    const mv = 8600;
    const peak = rng.range(1750, 1980);
    const plain = (u, v) => {
      const d = Math.hypot(u, v);
      return fbm2(noise, u / 420 + ox, v / 420, 3) * 9 * smoothstep(30, 500, d) + fbm2(noise, u / 60 + ox, v / 60, 2) * 0.7 * smoothstep(5, 40, d) - 1.5 * smoothstep(20, 200, d);
    };
    const mountain = (u, v) => {
      const wu = u + fbm2(noise, u / 1400 + ox, v / 1400, 3) * 320;
      const wv = v + fbm2(noise, u / 1400 - ox, v / 1400 + 9, 3) * 320;
      const r = Math.hypot((wu - mu) * 0.86, wv - mv);
      const cone = peak * 1.22 * (Math.exp(-r / 1900) * 0.74 + Math.exp(-((r / 1250) ** 2)) * 0.36);
      const rib = ridged2(noise, Math.atan2(wv - mv, wu - mu) * 2.6 + ox, r / 2600, 4);
      let h = cone * (0.9 + 0.22 * rib);
      // the summit fell in long ago: a broad, slightly uneven top, with a worn second peak on one shoulder
      const flat = peak * (0.94 + 0.05 * fbm2(noise, u / 420 + ox, v / 420, 3));
      const k = 150;
      const q = Math.max(k - Math.abs(h - flat), 0) / k;
      h = Math.min(h, flat) - q * q * k * 0.25;
      const r2 = Math.hypot(u - mu - flank * 2250, v - mv - 200);
      const second = peak * 0.3 * Math.exp(-((r2 / 620) ** 2)) * (0.55 + 0.7 * ridged2(noise, u / 620 + ox, v / 620, 5));
      // the skirts run out into the plain well inside the edge of the mesh
      const foot = peak * 1.22 * 0.74 * Math.exp(-3300 / 1900);
      return h + second - foot * 0.9 - 260 * smoothstep(3000, 3800, r);
    };

    const light = { sunDir, sun: lin(P.sun, P.sunK), sky: lin(...P.fill), ground: lin(P.bounce, 0.45) };
    const g0 = lin(P.grass[0]);
    const g1 = lin(P.grass[1]);
    const g2 = lin(P.grass[2]);
    const soil = lin('#9a6a44');
    const meadow = (u, v) => {
      let c = mix3(g0, g1, smoothstep(-0.4, 0.5, fbm2(noise, u / 90 + ox, v / 90, 3)));
      c = mix3(c, g2, smoothstep(0.05, 0.5, fbm2(noise, u / 230 - ox, v / 230, 3)) * 0.7);
      return c;
    };
    const flatLight = { atmo, sunDir, sun: light.sun, sky: light.sky, ground: light.ground };
    // a path worn by generations of feet, winding from the foreground out to where the herd crosses
    const bend = makeRng(Math.floor(ox * 1000)).range(0, 6.283);
    const trailAt = (v) => flank * (0.13 * v - 4.2) + 2.3 * Math.sin(v / 10.5 + bend) * smoothstep(0, 14, v) + 0.7 * Math.sin(v / 3.7 + bend * 2);
    const plainAlbedo = (x, z) => meadow(...toLocal(x, z));
    const NEAR = 700;
    const [cx, cz] = toWorld(0, 250);
    const near = buildTerrain({ ...flatLight, size: NEAR, segments: 200, center: [cx, cz], height: (x, z) => plain(...toLocal(x, z)), albedo: plainAlbedo, shadowReach: 0.3, aoStrength: 0.05 });
    const far = buildTerrain({
      ...flatLight, size: 13000, segments: 190, center: toWorld(0, 5600), albedo: plainAlbedo, shadowReach: 0.02, aoStrength: 0.002,
      height: (x, z) => plain(...toLocal(x, z)) - 14 * smoothstep(0, 60, Math.min(NEAR / 2 - Math.abs(x - cx), NEAR / 2 - Math.abs(z - cz))),
    });
    const rockC = lin(P.rock);
    const moor = mix3(lin('#6c6a48'), g0, 0.35);
    const woods = lin('#33442c');
    const volcano = buildTerrain({
      ...flatLight, size: 7600, segments: 300, center: toWorld(mu, mv - 300), height: (x, z) => mountain(...toLocal(x, z)),
      albedo: (x, z, h, nx, ny) => {
        const n = noise.noise(x / 400 + ox, z / 400);
        let c = mix3(woods, moor, smoothstep(520, 800, h + n * 120));
        c = mix3(c, rockC, smoothstep(820, 1150, h + n * 140));
        return mix3(c, rockC, (1 - smoothstep(0.62, 0.82, ny)) * 0.6);
      },
      shadowReach: 0.25, shadowSoftness: 7, aoStrength: 0.004, rim: lin(P.horizon[0], 0.08),
    });
    const inNear = (x, z) => Math.min(NEAR / 2 - Math.abs(x - cx), NEAR / 2 - Math.abs(z - cz)) > 4;
    const groundAt = (x, z) => (inNear(x, z) ? near.heightAt(x, z) : far.heightAt(x, z));

    // Long, soft tree shadows and the grain of the grass are worked out per pixel.
    const litGround = light.sun.map((s, i) => s * Math.max(sunDir.y, 0.1) + light.sky[i]);
    const shadowSpots = Array.from({ length: 9 }, () => new THREE.Vector4(0, 0, 0, 0));
    const grassLook = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'acacia-ground',
      uniforms: { uTrees: { value: shadowSpots }, uSoil: { value: new THREE.Color(...soil.map((c, i) => c * litGround[i])) }, uTuft: { value: new THREE.Color(...g1.map((c, i) => c * litGround[i])) }, uShade: { value: new THREE.Vector3(...light.sky.map((c, i) => clamp(c / litGround[i], 0, 1))) }, uTrail: { value: new THREE.Vector2(flank, bend) } },
      pars: 'uniform vec4 uTrees[9];\nuniform vec3 uSoil;\nuniform vec3 uTuft;\nuniform vec3 uShade;\nuniform vec2 uTrail;',
      code: /* glsl */ `
      {
        vec2 q = vWPos.xz;
        vec2 toP = q - cameraPosition.xz;
        float away = max(length(toP), 1e-3);
        float n1 = dsNoise(q * 0.9) * 0.6 + dsNoise(q * 2.7) * 0.4;
        float n2 = dsNoise(q * 0.05 + 4.0) * 0.6 + dsNoise(q * 0.17) * 0.4;
        float nearK = 1.0 - smoothstep(14.0, 60.0, away);
        // bare red earth shows here and there, most along the paths animals have worn
        float path_ = 1.0 - smoothstep(0.0, 0.035, abs(dsNoise(q * 0.012 + 9.0) - 0.5));
        diffuseColor.rgb = mix(diffuseColor.rgb, uSoil * 0.8, clamp(smoothstep(0.62, 0.78, n2) * 0.45 + path_ * 0.4, 0.0, 0.75));
        // and most of all along the herd's own path, trodden to dust between ragged edges
        float tv = -q.y;
        float tu = uTrail.x * (0.13 * tv - 4.2) + 2.3 * sin(tv / 10.5 + uTrail.y) * smoothstep(0.0, 14.0, tv) + 0.7 * sin(tv / 3.7 + uTrail.y * 2.0);
        float worn = (1.0 - smoothstep(0.35, 1.15, abs(q.x - tu) + (n1 - 0.5) * 0.9)) * step(-6.0, tv) * (1.0 - smoothstep(60.0, 74.0, tv));
        // seen across, grass is a mass of clumps with pale tops and dark feet
        vec2 sideV = vec2(-toP.y, toP.x) / away;
        float ang = atan(toP.y, toP.x + 1e-5) * 520.0;
        float row = log2(away) * 13.0;
        float cl = dsNoise(vec2(ang * 0.55, row)) * 0.6 + dsNoise(vec2(ang * 1.4, row * 2.1)) * 0.4;
        float mid = smoothstep(16.0, 60.0, away) * (1.0 - smoothstep(700.0, 2400.0, away));
        diffuseColor.rgb *= mix(1.0, 0.32 + 0.95 * cl, mid * 0.9);
        diffuseColor.rgb = mix(diffuseColor.rgb, uTuft * 1.15, smoothstep(0.6, 0.85, cl) * mid * 0.35);
        // close to, last year's straw lies matted over the soil
        float mat_ = dsNoise(q * vec2(13.0, 4.0) + n1 * 3.0) * 0.55 + dsNoise(q * vec2(5.0, 17.0) - n1 * 4.0) * 0.45;
        diffuseColor.rgb = mix(diffuseColor.rgb, uTuft * 0.8, smoothstep(0.5, 0.8, mat_) * 0.5 * nearK * (1.0 - worn));
        diffuseColor.rgb *= mix(1.0, (0.3 + 0.55 * n1) * (0.55 + 0.9 * mat_), nearK * (1.0 - worn));
        {
          float grit = dsNoise(q * 7.0) * 0.6 + dsNoise(q * 19.0) * 0.4;
          float scuff = dsNoise(q * vec2(3.1, 2.2) + 30.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, uSoil * (0.62 + 0.5 * grit + 0.45 * (scuff - 0.5)), worn * 0.92);
        }
        // distant bush: dark specks strung out along the plain
        float bush = smoothstep(0.66, 0.8, dsNoise(vec2(q.x * 0.018, q.y * 0.006) + 3.0)) * smoothstep(500.0, 1500.0, away);
        diffuseColor.rgb *= 1.0 - 0.5 * bush;
        // the crowns' shadows, stretched away from the sun
        vec2 sd = -normalize(uSunDir.xz + vec2(1e-4));
        float flat_ = max(uSunDir.y, 0.05) / max(length(uSunDir.xz), 0.05);
        float shade = 0.0;
        for (int i = 0; i < 9; i++) {
          if (away > 420.0 || uTrees[i].w <= 0.0) continue;
          vec2 d = q - uTrees[i].xy;
          float along = dot(d, sd) - uTrees[i].z / flat_;
          float across = dot(d, vec2(-sd.y, sd.x));
          float len = uTrees[i].w * (1.0 + 0.16 / flat_);
          if (abs(across) > uTrees[i].w * 1.35 || along > len * 1.35 || along < -len * 1.35 - uTrees[i].z / flat_) continue;
          float e = length(vec2(along / len, across / uTrees[i].w)) + (dsNoise(q * vec2(0.35, 0.35) + float(i)) - 0.5) * 0.5;
          shade = max(shade, 1.0 - smoothstep(0.62, 1.05, e));
          // and the thin line of the trunk leading out to it
          float reach = dot(d, sd) / max(uTrees[i].z / flat_, 1e-3);
          shade = max(shade, (1.0 - smoothstep(0.25, 0.7, abs(across) + 0.2 * reach)) * step(0.0, reach) * step(reach, 0.9) * 0.8);
        }
        diffuseColor.rgb *= mix(vec3(1.0), uShade, shade * 0.85);
      }`,
    });
    for (const t of [near, far]) {
      t.mesh.material.dispose();
      t.mesh.material = grassLook;
      scene.add(t.mesh);
    }
    volcano.mesh.material.dispose();
    volcano.mesh.material = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'acacia-volcano',
      uniforms: { uPeak: { value: new THREE.Vector3(...[...toWorld(mu, mv), peak]) }, uSnow: { value: new THREE.Color(...lin(P.snow, 0.95)) }, uRockC: { value: new THREE.Color(...rockC) } },
      pars: 'uniform vec3 uPeak;\nuniform vec3 uSnow;\nuniform vec3 uRockC;',
      code: /* glsl */ `
      {
        vec2 d = vWPos.xz - uPeak.xy;
        float ang = atan(d.y, d.x + 1e-3);
        float g = dsFbm(vWPos.xz * 0.006 + vWPos.y * 0.003);
        float rib = dsFbm(vec2(ang * 16.0, vWPos.y * 0.0016 + 3.0));
        diffuseColor.rgb *= 0.72 + 0.6 * g;
        diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.5, 0.7, rib) * smoothstep(0.3, 0.6, vWPos.y / uPeak.z);
        // glaciers hang down the gullies in tongues; the light on the rock carries over to the snow
        float line = uPeak.z * (0.9 - 0.42 * rib - 0.1 * g);
        float white = smoothstep(line - 25.0, line + 45.0, vWPos.y) * smoothstep(0.34, 0.46, dsFbm(vWPos.xz * 0.011 + 5.0) + 0.14 * smoothstep(0.86, 0.95, vWPos.y / uPeak.z));
        vec3 lightHere = diffuseColor.rgb / max(uRockC, vec3(0.02));
        diffuseColor.rgb = mix(diffuseColor.rgb, uSnow * lightHere * 0.95, white);
      }`,
    });
    scene.add(volcano.mesh);

    // ------------------------------------------------------------------ acacias
    const leafC = P.leaf.map((c) => lin(c));
    const acacia = (cards, cardSize, extra, limbs, far_ = false) =>
      leafyTree({
        rng, light, bark: lin('#7c6450'), dark: leafC[0], leaf: leafC[1], tip: leafC[2],
        crown: { y: rng.range(0.85, 0.88), r: rng.range(0.66, 0.76), h: 0.06 }, fork: rng.range(0.24, 0.36), lean: 0.09, trunk: 0.03, limbs, sides: 7,
        puffs: extra, puffSize: far_ ? [0.05, 0.085] : [0.034, 0.06], cards, cardSize, density: far_ ? 9 : 12, translucency: 0.55, reach: 0.86, up: 0.5,
      });
    const heroSpots = [];
    // one great tree on the sun's side, a second further off across from it, then others where there is room
    const big = { u: flank * rng.range(17, 22), v: rng.range(50, 60), k: rng.range(13.5, 15.5) };
    heroSpots.push(big, { u: -flank * rng.range(50, 66), v: rng.range(112, 140), k: rng.range(11, 13) });
    for (let i = 0; i < 200 && heroSpots.length < 9; i++) {
      const v = rng.range(130, 330);
      const u = rng.range(-0.85, 0.85) * v;
      if (heroSpots.some((o) => Math.hypot(o.u - u, o.v - v) < 44) || Math.abs(u / v - mu / mv) < 0.07) continue;
      heroSpots.push({ u, v, k: rng.range(8.5, 13) });
    }
    const place = (o) => {
      const [x, z] = toWorld(o.u, o.v);
      return { ...o, x, z, yaw: rng.range(-0.35, 0.35), tint: rng.range(0.9, 1.08) };
    };
    const heroes = heroSpots.map(place);
    heroes.forEach((o, i) => {
      shadowSpots[i].set(o.x, o.z, o.k * 0.86, o.k * 0.6);
    });
    const leaves = (key, cells) => foliageMaterial(atmo, { shape: 'leaf', cells, glow: lin(P.sun, 0.35), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.6, key }) });
    const shapes = [acacia(5200, 0.056, 130, 9), acacia(3800, 0.06, 100, 8)];
    shapes.forEach((g, k) => scene.add(plant(g, leaves(`acacia-${k}`, 4), heroes.filter((_, i) => i % 2 === k), groundAt, { rng, tilt: 0.02 })));
    const distant = [];
    for (let i = 0; i < 6000 && distant.length < 250; i++) {
      const v = 330 * (3400 / 330) ** rng.next();
      const u = rng.range(-1, 1) * v * 0.95;
      if (fbm2(noise, u / 500 + ox, v / 500 + 20, 2) + rng.range(-0.35, 0.35) < 0.08) continue;
      distant.push(place({ u, v, k: rng.range(7, 13) }));
    }
    scene.add(plant(acacia(190, 0.17, 24, 5, true), leaves('acacia-far', 3), distant, groundAt, { rng, tilt: 0.02 }));
    const shrubs = [];
    for (let i = 0; i < 90; i++) {
      const v = rng.range(45, 420);
      const u = rng.range(-0.95, 0.95) * v;
      shrubs.push(place({ u, v, k: rng.range(1.2, 3.2) }));
    }
    scene.add(plant(leafyShrub({ rng, light, dark: leafC[0], leaf: leafC[1], tip: leafC[2], cards: 260 }), leaves('acacia-shrub', 3), shrubs, groundAt, { rng, tilt: 0.05 }));

    // ------------------------------------------------------------------ animals
    // where the camera looks, in degrees; on a tall screen it turns towards the volcano, or the setting
    // sun, so that stays in the picture
    const tallness = () => smoothstep(1.3, 0.6, camera.aspect);
    const aimAt = (t) => look + Math.sin(t * 0.013) * 4 + tallness() * (P.name === 'evening' ? flank * 13 : Math.atan2(mu, mv) * 57.3 + flank * 2);
    const way = -flank; // they walk away from the sun's side, so the light rims their backs
    const yawOf = Math.atan2(-(side.z * way), side.x * way); // the model faces +x
    const turned = (yaw) => ({ ...light, sunDir: sunDir.clone().applyAxisAngle(V(0, 1, 0), -yaw) });
    const family = [];
    {
      const grown = 5;
      let at = 0;
      for (let i = 0; i < grown; i++) {
        family.push({ d: -at, w: rng.range(-4, 6), k: i === 0 ? 3.2 : rng.range(2.5, 3.0), tusk: 1 });
        if (i === 1 || i === 3) family.push({ d: -at - rng.range(1.2, 2.2), w: -4.2, k: rng.range(1.15, 1.6), tusk: 0 }); // calves keep to the near side
        at += rng.range(6.2, 9.5);
      }
      const mat = walking(atmo, { key: 'elephants', stride: 0.36, rate: 2.0 });
      const meshes = [0, 1].map((t) => {
        const list = family.filter((f) => f.tusk === t);
        const m = new THREE.InstancedMesh(animal(elephant(t, noise), turned(yawOf)), mat, list.length);
        m.frustumCulled = false;
        list.forEach((f, i) => Object.assign(f, { mesh: m, i }));
        scene.add(m);
        return m;
      });
      const vHerd = rng.range(66, 74);
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), yawOf);
      const p = V(0, 0, 0);
      const s = V(1, 1, 1);
      const start = -6;
      const file = family.reduce((m, f) => Math.max(m, -f.d), 0) + 12;
      family.forEach((f) => (f.at = V(0, 0, 0)));
      const step = (t) => {
        // each one comes round again as soon as it is out of the picture, so the plain is never empty for long
        const mid = way * (5 * Math.sin(t * 0.011) + Math.tan((aimAt(t) * Math.PI) / 180) * vHerd);
        const SPAN = Math.max(file, 2 * (vHerd * 1.1 * 0.4453 * camera.aspect + 8));
        for (const f of family) {
          let d = start + 15 + f.d + t * 0.5 - mid;
          d = ((((d + SPAN / 2) % SPAN) + SPAN) % SPAN) - SPAN / 2 + mid;
          const u = way * d;
          const v = vHerd + f.w + 5 * Math.sin(d * 0.022);
          const [x, z] = toWorld(u, v);
          p.set(x, groundAt(x, z) - 0.06, z);
          s.setScalar(f.k);
          f.mesh.setMatrixAt(f.i, m4.compose(p, q, s));
          f.at.set(x, p.y, z);
        }
        for (const m of meshes) m.instanceMatrix.needsUpdate = true;
      };
      step(0);
      addUpdater(step);

      // red dust hanging where they have walked, lit from behind
      const n = 46;
      const quad = new THREE.InstancedBufferGeometry();
      quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      const seeds = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) seeds.set([rng.next(), rng.next(), rng.next(), i % family.length], i * 4);
      quad.setAttribute('aS', new THREE.InstancedBufferAttribute(seeds, 4));
      quad.instanceCount = n;
      const dustU = { ...atmo.uniforms, uWho: { value: family.map((f) => f.at) }, uWay: { value: V(side.x * way, 0, side.z * way) }, uAhead: { value: V(fwd.x, 0, fwd.z) }, uDust: { value: new THREE.Color(...lin('#c89468').map((c, i) => c * (light.sun[i] * 0.34 + light.sky[i] * 0.7))) } };
      const dust = new THREE.Mesh(
        quad,
        new THREE.ShaderMaterial({
          name: 'HerdDust',
          uniforms: dustU,
          vertexShader: /* glsl */ `
            attribute vec4 aS;
            uniform float uTime;
            uniform vec3 uWho[${family.length}];
            uniform vec3 uWay;
            uniform vec3 uAhead;
            varying vec2 vQ;
            varying vec3 vViewPos;
            varying float vA;
            varying float vSeed;
            void main() {
              float life = fract(uTime * 0.07 + aS.x);
              vec3 c = uWho[int(aS.w + 0.5)] - uWay * (5.0 * aS.y - 1.0 + life * 4.0) + uAhead * (aS.z * 3.0 - 1.5);
              float r = 0.9 + 2.6 * life;
              c.y += 0.25 + 0.55 * r;
              vec4 mv = viewMatrix * vec4(c, 1.0);
              mv.xy += position.xy * r * vec2(1.6, 0.8);
              vQ = position.xy;
              vA = sin(life * 3.14159) * (1.0 - 0.4 * life);
              vSeed = aS.x;
              vViewPos = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader:
            NOISE_GLSL +
            ATMO_GLSL +
            /* glsl */ `
            uniform vec3 uDust;
            varying vec2 vQ;
            varying vec3 vViewPos;
            varying float vA;
            varying float vSeed;
            void main() {
              float r = length(vQ);
              float n = dsNoise(vQ * 2.2 + vSeed * 40.0 + uTime * 0.05);
              float a = (1.0 - smoothstep(0.1, 1.0, r)) * (0.35 + 0.9 * n) * vA * 0.17;
              gl_FragColor = vec4(atmoFog(uDust, vViewPos), a);
            }`,
          transparent: true,
          depthWrite: false,
        }),
      );
      dust.frustumCulled = false;
      dust.renderOrder = 4;
      scene.add(dust);
    }
    {
      // giraffes at the far tree
      const t = heroes[1];
      const mat = walking(atmo, { key: 'giraffes', stride: 0, rate: 1 });
      const spots = [
        { u: t.u + flank * 9, v: t.v - 5, k: 5.2, yaw: flank > 0 ? Math.PI : 0 },
        { u: t.u + flank * 17, v: t.v + 7, k: 4.5, yaw: flank > 0 ? Math.PI - 0.5 : 0.5 },
        { u: t.u + flank * 23, v: t.v - 1, k: 4.9, yaw: flank > 0 ? 0.35 : Math.PI - 0.35 },
      ];
      spots.forEach((o, i) => {
        const [x, z] = toWorld(o.u, o.v);
        const mesh = plant(animal(giraffe(noise, i * 9.7), turned(o.yaw)), mat, [{ x, z, k: o.k, yaw: o.yaw, tx: 0, tz: 0 }], groundAt, { sink: 0.004 });
        scene.add(mesh);
      });
    }

    // ------------------------------------------------------------------ grass
    const wind = heading(look + rng.sign() * rng.range(60, 120));
    const gust = [wind.x, wind.z, 0.24, 1.0];
    const pale = mix3(g1, [1, 0.9, 0.65], 0.25);
    const russet = mix3(g1, lin('#b0603c'), P.name === 'rains' ? 0.35 : 0.5);
    const scatter = (r0, r1, a) => {
      const r = r0 * (r1 / r0) ** Math.sqrt(rng.next());
      const t = rng.range(-a, a);
      return [Math.sin(t) * r, Math.cos(t) * r - 1, r];
    };
    const stand = (u, v) => smoothstep(-0.35, 0.4, fbm2(noise, u / 17 + ox, v / 17 + 40, 3)); // thick here, grazed short there
    const offTrail = (u, v) => Math.abs(u - trailAt(v)) + 0.35 * noise.noise(u * 1.3, v * 1.3 + ox) + (v > 66 ? 9 : 0);
    const tall = [];
    const heads = [];
    const blade = (list, u, v, r, h, w, lx, lz, c, k) => {
      const [x, z] = toWorld(u, v);
      list.push({ x, z, y: groundAt(x, z) - 0.03, r, seed: rng.next(), lx, lz, h, w, c: [c[0] * k, c[1] * k, c[2] * k] });
    };
    // Savannah grass grows in tussocks: a spray of blades from one root, with bare earth or a short,
    // grazed sward between. Some kinds stand shoulder high and carry russet seed heads.
    for (let i = 0; i < 2500; i++) {
      const [u, v, r] = scatter(2.4, 62, 0.86);
      const s = stand(u, v);
      const off = offTrail(u, v);
      if (off < 0.95 || rng.next() > 0.3 + 0.8 * s) continue;
      const kind = noise.noise(u / 11 - ox, v / 11 + 7) + rng.range(-0.35, 0.35);
      const edge = smoothstep(0.8, 2.6, off);
      const big = (0.34 + 0.5 * s) * rng.range(0.7, 1.25) * (0.55 + 0.45 * edge) * (kind > 0.15 ? 1.25 : 1) * (0.55 + 0.45 * smoothstep(2, 12, r));
      const c = mix3(meadow(u, v), kind > 0.15 ? russet : kind < -0.3 ? g2 : pale, rng.range(0.25, 0.65));
      const n = Math.round(rng.range(6, 11) * (0.75 + 0.5 * s));
      const wide = 0.05 + 0.1 * big + 0.0022 * r;
      const turn0 = rng.range(0, 6.283);
      for (let j = 0; j < n; j++) {
        const a = turn0 + (j / n) * 6.283 + rng.range(-0.4, 0.4);
        const out = rng.next();
        const lean = 0.12 + 0.75 * out;
        blade(tall, u + Math.cos(a) * wide * out, v + Math.sin(a) * wide * out, r, big * rng.range(0.6, 1) * (1 - 0.25 * out), 0.0045 + 0.00125 * r, Math.cos(a) * lean, -Math.sin(a) * lean, c, rng.range(0.75, 1.15));
      }
      if (kind > 0.05 && big > 0.36 && r > 5) {
        for (let j = 0; j < 3; j++) {
          const a = rng.range(0, 6.283);
          blade(heads, u + Math.cos(a) * wide * 0.5, v + Math.sin(a) * wide * 0.5, r, big * rng.range(1.2, 1.6), 0.008 + 0.0014 * r, Math.cos(a) * 0.3, -Math.sin(a) * 0.3, mix3(c, russet, 0.5), rng.range(0.85, 1.2));
        }
      }
    }
    for (let i = 0; i < 8000; i++) {
      const [u, v, r] = scatter(2.2, 34, 0.86);
      if (offTrail(u, v) < 0.7 || rng.next() > 0.75) continue;
      const a = rng.range(0, 6.283);
      const lean = rng.range(0.1, 0.6);
      blade(tall, u, v, r, rng.range(0.1, 0.34), 0.005 + 0.0013 * r, Math.cos(a) * lean, Math.sin(a) * lean, mix3(meadow(u, v), g2, 0.3), rng.range(0.65, 1.05));
    }
    const beyond = [];
    for (let i = 0; i < 12000; i++) {
      const [u, v, r] = scatter(56, 300, 0.86);
      const s = stand(u, v);
      const clump = (noise.noise(u / 3.5 + ox, v / 3.5) * 0.5 + 0.5) * (0.35 + 0.8 * s);
      if (rng.next() > 0.2 + 1.1 * clump || (v < 72 && offTrail(u, v) < 0.9)) continue;
      blade(beyond, u, v, r, rng.range(0.4, 0.85) * (0.4 + 0.8 * clump), 0.0014 * r, rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), noise.noise(u / 11 - ox, v / 11 + 7) > 0.15 ? mix3(meadow(u, v), russet, 0.4) : meadow(u, v), rng.range(0.75, 1.15));
    }
    const lush = P.name === 'rains' ? 1.3 : 1;
    for (const [spots, kind, segments, foot] of [[tall, 'grass', 3, lin(P.foot)], [heads, 'lavender', 3, mix3(g0, g1, 0.5)], [beyond, 'grass', 1, g0.map((q) => q * 0.8)]]) {
      if (!spots.length) continue;
      const g = createStalks({ atmo, spots, kind, foot, sun: lin(P.sun, P.sunK * 0.52 * lush), sky: lin(P.fill[0], P.fill[1] * 0.95 * lush), segments, gust, glow: 1.5, facing: 0.6 });
      scene.add(g.object);
      addUpdater(g.update);
    }

    // a few termite-red boulders
    const rocks = [];
    for (let i = 0; i < 7; i++) {
      const v = 16 + i * 14 + rng.range(-4, 4);
      let u = (i % 2 ? 1 : -1) * rng.range(0.25, 0.7) * v;
      if (Math.abs(u - trailAt(v)) < 3.5) u = trailAt(v) + (u < trailAt(v) ? -3.5 : 3.5); // not in the way
      const [x, z] = toWorld(u, v);
      rocks.push({ x, z, k: rng.range(0.8, 2.4), yaw: rng.range(-0.6, 0.6), w: rng.range(1, 1.4) });
    }
    scene.add(plant(boulder({ rng, noise, light, stone: lin('#a88468'), stoneDark: lin('#6a4c3a'), detail: 9, squash: 0.62 }), withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'acacia-rock', code: ROCK_DETAIL }), rocks, groundAt, { rng, tilt: 0.15, sink: 0.04 }));

    // birds going over, and seeds and dust in the light
    scene.add(createBirds(atmo, { rng, count: 16, center: toWorld(-flank * 20, 190), radius: [40, 90], height: [34, 60], span: [1.6, 2.2], speed: [7, 10], color: mix3([0.02, 0.02, 0.03], light.sky, 0.08) }));
    const seeds = createParticles({ rng, count: 420, box: [46, 12, 46], color: [P.sun, 1.3], size: 0.03, velocity: [wind.x * 0.7, 0.04, wind.z * 0.7], sway: 0.9, twinkle: 0.6, opacity: 0.6 });
    seeds.object.material.vertexShader = seeds.object.material.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(3.0, 8.0, dist)');
    scene.add(seeds.object);
    addUpdater(seeds.update);

    return {
      post: {
        exposure: P.exposure,
        bloom: [0.26, 0.55, 1.5],
        godRays: { strength: 0.3, threshold: 2.4, tint: P.sun },
        vignette: 0.36,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const [x, z] = toWorld(5 * Math.sin(t * 0.011), 5 * Math.sin(t * 0.008));
        pos.set(x, groundAt(x, z) + 2.5 + 0.25 * Math.sin(t * 0.03), z);
        const narrow = tallness();
        const aim = heading(aimAt(t));
        target.set(pos.x + aim.x * 100, pos.y + 10.5 + narrow * 7, pos.z + aim.z * 100);
      },
    };
  },
};
