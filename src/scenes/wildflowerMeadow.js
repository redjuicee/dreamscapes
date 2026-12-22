import * as THREE from 'three';
import { withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeLight, paint, withSway } from '../natureKit.js';
import { ROCK_DETAIL, boulder, createBlooms, createFlutter, createStalks, firTree, foliageMaterial, plant, withSurface } from '../flora.js';
import { fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Lying in the long grass of an alpine meadow in early summer: poppies, daisies and cornflowers
// nodding in the wind, butterflies over them, and snowy peaks across the valley.

const DAISY = 0;
const POPPY = 1;
const CORN = 2;
const BUTTER = 3;

const PALETTES = [
  {
    // a clear summer morning
    zenith: '#2f6cc4', horizon: '#bfe0f4', ground: '#33402a', sun: '#fff0d2', fogTint: '#bcd4ea', fill: '#a8c4e6',
    cloudLit: ['#ffffff', 1.5], cloudShade: '#9fb4d0', sunEl: [30, 40], sunOff: [78, 108],
    grass: ['#5f9a34', '#8cba48'], foot: '#27451c', meadow: ['#5c8c36', '#87a848'],
    flowers: [[DAISY, '#ffffff', 0.34], [POPPY, '#ff3a1c', 0.24], [CORN, '#5a78ff', 0.2], [BUTTER, '#ffd21e', 0.22]],
    lupin: ['#7a5ad8', '#e07ac8'], exposure: 0.8, grade: { contrast: 1.1, saturation: 1.14, lift: '#060a12', gain: '#fffdf4' },
  },
  {
    // late golden light, a meadow full of poppies
    zenith: '#3a66b4', horizon: '#ffdca6', ground: '#3a3826', sun: '#ffd08a', fogTint: '#dcc8c4', fill: '#a4acc8',
    cloudLit: ['#ffe6c0', 1.45], cloudShade: '#8e8cae', sunEl: [15, 20], sunOff: [62, 84],
    grass: ['#7aa83a', '#bcc650'], foot: '#34421c', meadow: ['#6c943a', '#a0a84a'],
    flowers: [[DAISY, '#fff6e4', 0.2], [POPPY, '#ff4a1c', 0.5], [CORN, '#7a7cf0', 0.1], [BUTTER, '#ffc21a', 0.2]],
    lupin: ['#a868d0', '#f090a8'], exposure: 0.82, grade: { contrast: 1.1, saturation: 1.12, lift: '#0c0810', gain: '#fff8ea' },
  },
  {
    // cool blue morning: cornflowers, lupins and white daisies
    zenith: '#3a74c0', horizon: '#d8e8f4', ground: '#2e3e30', sun: '#fff4e0', fogTint: '#c4d8ea', fill: '#aec8e4',
    cloudLit: ['#ffffff', 1.45], cloudShade: '#a4b6cc', sunEl: [26, 34], sunOff: [80, 112],
    grass: ['#4f8e44', '#86b45c'], foot: '#1f4022', meadow: ['#4e8244', '#7aa056'],
    flowers: [[DAISY, '#ffffff', 0.4], [POPPY, '#ff7aa8', 0.12], [CORN, '#4a6cff', 0.4], [BUTTER, '#ffe04a', 0.08]],
    lupin: ['#5a5ae0', '#a878e8'], exposure: 0.8, grade: { contrast: 1.1, saturation: 1.12, lift: '#040a14' },
  },
];

// A small timber hut with a stone foot and a shingled roof, about one unit wide.
function hutGeometry(light) {
  const parts = [];
  const add = (g, col, fn) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    parts.push(paint(out, fn || (() => col)));
  };
  const box = (w, h, d, x, y, z, col, fn) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    add(g, col, fn);
  };
  box(1.02, 0.16, 0.82, 0, 0.06, 0, lin('#8c8a84'));
  box(0.96, 0.36, 0.76, 0, 0.32, 0, lin('#7a5434'));
  // gables
  const gable = new THREE.CylinderGeometry(0.0, 0.47, 0.3, 4, 1);
  gable.rotateY(Math.PI / 4);
  gable.scale(1.44, 1, 1.14);
  gable.translate(0, 0.62, 0);
  add(gable, lin('#6c4a2e'));
  for (const s of [-1, 1]) {
    const roof = new THREE.BoxGeometry(1.2, 0.035, 0.62);
    roof.rotateX(s * 0.66);
    roof.translate(0, 0.64, s * 0.235);
    add(roof, lin('#5a4a40'));
  }
  box(0.16, 0.24, 0.02, 0.18, 0.28, 0.385, lin('#3a261a'));
  box(0.13, 0.11, 0.02, -0.2, 0.36, 0.385, lin('#ffe2a0', 0.9));
  box(0.09, 0.26, 0.09, -0.3, 0.84, -0.08, lin('#8c8a84'));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0 });
}

export default {
  id: 'wildflower-meadow',
  title: 'Wildflower Meadow',
  subtitle: 'Summer flowers nodding in the wind below snowy peaks',
  swatch: ['#ff6a4a', '#7fb84a'],
  seed: 12,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-180, 180);
    const sunDir = sunDirection(look + rng.sign() * rng.range(...P.sunOff), rng.range(...P.sunEl));
    const ox = rng.range(0, 1000);
    const fwd = heading(look);
    const side = heading(look + 90);
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.6,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.8, 8, 30, 0.8],
      horizonGlow: 0.5,
      fog: { density: 0.00019, falloff: 0.0016, base: 0, tint: [P.fogTint, 0.5], noise: [0.2, 0.002, 2, 0.8] },
      clouds: { cover: rng.range(0.36, 0.48), scale: 0.85, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.95, height: 0.2, wind: [0.004, 0.0015] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // You are on a shoulder of the hill. The meadow rolls down into a valley, wooded slopes climb on
    // the other side, and behind them stands a wall of peaks.
    const massif = rng.range(-500, 500);
    const heightUV = (u, v) => {
      const roll = fbm2(noise, u / 46 + ox, v / 46, 3) * 1.5 * smoothstep(4, 26, Math.hypot(u, v));
      const hill = -34 * smoothstep(30, 330, v) + (fbm2(noise, u / 210 + ox, v / 210, 3) * 12 + 0.00022 * u * u) * smoothstep(20, 220, Math.hypot(u, v));
      const slope = 250 * smoothstep(380, 1350, v) * (0.62 + 0.55 * fbm2(noise, u / 520 + ox, v / 700, 4));
      const m = smoothstep(1500, 3900, v) * (1 - 0.7 * smoothstep(4300, 6200, v));
      const bias = 0.55 + 0.6 * Math.exp(-(((u - massif) / 1300) ** 2));
      // warped ridges, so no crest runs straight, with the sharpest tips worn down
      const wu = u + fbm2(noise, u / 900 - ox, v / 900, 3) * 260;
      const wv = v + fbm2(noise, u / 900 + 9, v / 900 + ox, 3) * 260;
      const r = ridged2(noise, wu / 2300 + ox, wv / 2300 + 3, 6);
      const worn = r < 0.72 ? r : 0.72 + (r - 0.72) * 0.55;
      const peaks = m * bias * (120 + 1060 * worn + 90 * fbm2(noise, u / 330, v / 330 + ox, 4));
      return roll + hill + slope + peaks;
    };
    const height = (x, z) => heightUV(...toLocal(x, z));

    // Flowers grow in drifts: each kind has its own patches, and the same drifts tint the far meadow.
    const drift = (k, u, v) => smoothstep(-0.25, 0.65, fbm2(noise, u / 17 + ox + k * 41.3, v / 17 - k * 23.7, 2));
    const pickFlower = (u, v) => {
      const w = P.flowers.map(([k, , share]) => share * (0.12 + drift(k, u, v)));
      let r = rng.next() * w.reduce((a, b) => a + b, 0);
      for (let i = 0; i < w.length; i++) if ((r -= w[i]) <= 0) return P.flowers[i];
      return P.flowers[0];
    };

    const light = { sunDir, sun: lin(P.sun, 2.7), sky: lin(P.fill, 0.62), ground: lin(P.ground, 0.5) };
    const gA = lin(P.meadow[0], 0.75);
    const gB = lin(P.meadow[1], 0.8);
    const rockA = lin('#6e6c72');
    const rockB = lin('#97928c');
    const snow = lin('#f2f6ff', 1.0);
    const forest = lin('#2c4a2a');
    const scree = lin('#8a8a7c');
    const flowerLin = P.flowers.map(([k, c, share]) => [k, lin(c, 0.8), share]);
    const albedo = (x, z, h, nx, ny) => {
      const [u, v] = toLocal(x, z);
      const n = noise.noise(x / 60 + ox, z / 60) * 0.5 + 0.5;
      let c = mix3(gA, gB, n);
      const fade = 0.34 * smoothstep(30, 70, v) * (1 - smoothstep(500, 900, v)) + 0.1;
      for (const [k, col, share] of flowerLin) c = mix3(c, col, drift(k, u, v) * share * fade);
      if (v > 380) {
        const woods = smoothstep(-0.1, 0.25, fbm2(noise, u / 260 + ox, v / 260 + 8, 3)) * smoothstep(380, 520, v) * (1 - smoothstep(330, 430, h));
        c = mix3(c, forest, woods * 0.75);
      }
      const high = smoothstep(280, 470, h + n * 90);
      c = mix3(c, scree, high * 0.7);
      const cliff = 1 - smoothstep(0.6, 0.8, ny);
      const rock = mix3(rockA, rockB, noise.noise(x / 130, h / 38 + ox) * 0.5 + 0.5);
      c = mix3(c, rock, Math.max(cliff * smoothstep(120, 300, h), high * 0.6));
      const line = 400 + noise.noise(x / 300, z / 300 + ox) * 120;
      const white = smoothstep(line - 60, line + 160, h) * smoothstep(0.52, 0.7, ny + noise.noise(x / 50, z / 50) * 0.08);
      return mix3(c, snow, white);
    };

    const NEAR = 420;
    const [nx0, nz0] = toWorld(0, 150);
    const nearEdge = (x, z) => {
      const [u, v] = toLocal(x - nx0, z - nz0);
      return NEAR / 2 - Math.max(Math.abs(u), Math.abs(v));
    };
    const terrainOpts = { atmo, albedo, sunDir, sun: light.sun, sky: light.sky, ground: light.ground };
    const far = buildTerrain({
      ...terrainOpts,
      size: 7600, segments: 340, center: toWorld(0, 3300),
      height: (x, z) => height(x, z) - 8 * smoothstep(8, 45, Math.min(NEAR / 2 - Math.abs(x - nx0), NEAR / 2 - Math.abs(z - nz0))),
      shadowSoftness: 9, shadowReach: 0.3, aoStrength: 0.006, rim: lin(P.horizon, 0.06),
    });
    const near = buildTerrain({ ...terrainOpts, size: NEAR, segments: 170, center: [nx0, nz0], height, shadowReach: 0.5, aoStrength: 0.08, aoRadius: 3 });
    const inNear = (x, z) => Math.min(NEAR / 2 - Math.abs(x - nx0), NEAR / 2 - Math.abs(z - nz0)) > 3;
    const groundAt = (x, z) => (inNear(x, z) ? near.heightAt(x, z) : far.heightAt(x, z));

    // Close to, the ground between the stalks is dark thatch; further out, flowers become a scatter of
    // coloured dots, and up on the peaks the rock and snow get their fine grain.
    const flowerCols = P.flowers.map(([, c]) => new THREE.Color(...lin(c, 0.9)));
    const groundLook = (key) =>
      withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
        key,
        uniforms: { uBlooms: { value: flowerCols }, uLit: { value: new THREE.Color(...light.sun.map((s, i) => s * Math.max(sunDir.y, 0.2) + light.sky[i])) } },
        pars: /* glsl */ `uniform vec3 uBlooms[4];
        uniform vec3 uLit;
        // sharp little crests and gullies, for relief finer than the terrain mesh
        float crag(vec3 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            float n = 1.0 - abs(dsNoise3(p) * 2.0 - 1.0);
            v += a * n * n;
            p = vec3(p.z * 1.6 + p.x * 1.2, p.y * 2.1, p.z * 1.2 - p.x * 1.6) + 3.7;
            a *= 0.52;
          }
          return v;
        }`,
        code: /* glsl */ `
        {
          float d = length(vWPos - cameraPosition);
          float fw = max(max(fwidth(vWPos.x), fwidth(vWPos.z)), 1e-4);
          if (d < 420.0) {
            float tuft = dsNoise(vWPos.xz * 2.3) * 0.5 + dsNoise(vWPos.xz * 0.6) * 0.5;
            diffuseColor.rgb *= mix(0.32 + 0.3 * tuft, 0.7 + 0.6 * tuft, smoothstep(10.0, 48.0, d));
            float keep = smoothstep(26.0, 60.0, d) * (1.0 - smoothstep(190.0, 420.0, d));
            if (keep > 0.0) {
              vec2 q = vWPos.xz * 1.9;
              vec2 id = floor(q);
              float h = dsHash12(id);
              vec2 o = vec2(dsHash12(id + 3.7), dsHash12(id + 9.1)) * 0.5 + 0.25;
              float r = length(fract(q) - o);
              float dotR = 0.14 + 0.12 * dsHash12(id + 5.0);
              float patch_ = smoothstep(0.35, 0.65, dsNoise(vWPos.xz * 0.045 + 5.0));
              float on = step(h, 0.25 + 0.5 * patch_) * (1.0 - smoothstep(dotR - 0.05, dotR + 0.05 + fw * 1.2, r)) / (1.0 + fw * 2.5);
              vec3 b = uBlooms[int(min(floor(dsHash12(id + 21.0) * 4.0), 3.0))];
              diffuseColor.rgb = mix(diffuseColor.rgb, b * uLit * 0.8, on * keep * 0.85);
            }
          } else {
            float high = smoothstep(230.0, 400.0, vWPos.y);
            if (high <= 0.0) {
              diffuseColor.rgb *= 0.72 + 0.56 * dsFbm(vWPos.xz * 0.011 + vWPos.y * 0.006);
            } else {
              // relief too fine for the mesh: crests catch the sun, gullies fall into shade
              vec3 q = vWPos * vec3(0.0062, 0.0085, 0.0062);
              float c0 = crag(q);
              float relief = clamp(1.0 + (c0 - crag(q + uSunDir * 0.11)) * 3.6, 0.35, 1.75);
              // bare rock breaks through the snow in slanting beds, most of all in the gullies
              float bed = dsNoise(vec2(dot(vWPos.xz, vec2(0.004, 0.003)), vWPos.y * 0.03 + dot(vWPos.xz, vec2(0.012, -0.009))));
              float bare = smoothstep(0.62, 0.86, bed * 0.75 + (1.0 - c0) * 0.6);
              float lum = dot(diffuseColor.rgb, vec3(0.3, 0.5, 0.2));
              float white = smoothstep(0.35, 0.8, lum) * smoothstep(330.0, 460.0, vWPos.y);
              vec3 peak = diffuseColor.rgb * relief * mix(vec3(1.0), vec3(0.34, 0.34, 0.4), white * bare) * (0.72 + 0.5 * c0);
              diffuseColor.rgb = mix(diffuseColor.rgb, peak, high);
            }
          }
        }`,
      });
    for (const t of [far, near]) {
      t.mesh.material.dispose();
      t.mesh.material = groundLook('meadow');
      scene.add(t.mesh);
    }

    // The long grass and its flowers, thick around you and thinning with distance. Only the ground
    // you look over is planted.
    const wind = heading(look + rng.sign() * rng.range(60, 110));
    const gust = [wind.x, wind.z, 0.2, 1.2];
    const spotIn = (r0, r1, spread) => {
      const r = r0 * Math.pow(r1 / r0, Math.sqrt(rng.next()));
      const a = rng.range(-spread, spread);
      const u = Math.sin(a) * r;
      const v = Math.cos(a) * r - 1.5;
      const [x, z] = toWorld(u, v);
      return { u, v, r, x, z, y: near.heightAt(x, z) };
    };
    const leanOut = (o, k) => {
      const a = rng.range(0, Math.PI * 2);
      o.lx = Math.cos(a) * k;
      o.lz = Math.sin(a) * k;
      return o;
    };
    const ga = lin(P.grass[0], 0.8);
    const gb = lin(P.grass[1], 0.8);
    const straw = lin('#d8c47a', 0.7);
    const blades = [];
    for (let i = 0; i < 62000; i++) {
      const o = leanOut(spotIn(1.1, 62, 0.86), rng.range(0.1, 0.55));
      const tall = 0.75 + 0.5 * (noise.noise(o.x / 5 + ox, o.z / 5) * 0.5 + 0.5);
      o.y -= 0.02;
      o.seed = rng.next();
      o.h = rng.range(0.22, 0.52) * tall;
      o.w = 0.0045 + 0.0009 * o.r;
      o.c = rng.next() < 0.07 ? straw : mix3(ga, gb, rng.next());
      blades.push(o);
    }
    const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin(P.foot, 0.8), sun: lin(P.sun, 1.9), sky: lin(P.fill, 0.75), segments: 3, gust, glow: 1.2, facing: 0.55 });
    scene.add(grass.object);
    addUpdater(grass.update);

    const stems = [];
    const heads = [];
    for (let i = 0; i < 9000; i++) {
      const o = leanOut(spotIn(1.5, 66, 0.86), rng.range(0.05, 0.3));
      const [kind, hex] = pickFlower(o.u, o.v);
      if (rng.next() > 0.25 + drift(kind, o.u, o.v)) continue;
      const size = [0.031, 0.043, 0.029, 0.022][kind] * rng.range(0.8, 1.25) * (1 + o.r * 0.012);
      const v = rng.range(0.82, 1.1);
      o.seed = rng.next();
      o.h = rng.range(0.34, 0.62) * [0.95, 1.05, 1.1, 0.8][kind];
      o.w = 0.003 + 0.0005 * o.r;
      stems.push({ ...o, c: mix3(ga, gb, 0.4) });
      // most flowers look up and towards the sun; some turn your way
      const [bu, bv] = [rng.range(-0.5, 0.5), rng.range(-1.15, -0.25)];
      const face = new THREE.Vector3(side.x * bu + fwd.x * bv + sunDir.x * 0.3, rng.range(0.4, 0.85), side.z * bu + fwd.z * bv + sunDir.z * 0.3).normalize();
      heads.push({ ...o, size, kind, face: face.toArray(), c: lin(hex, kind === DAISY ? 0.66 : 0.9).map((q) => q * v) });
    }
    const stemMesh = createStalks({ atmo, spots: stems, kind: 'grass', foot: lin(P.foot, 0.8), sun: lin(P.sun, 1.7), sky: lin(P.fill, 0.7), segments: 3, gust, glow: 0.8 });
    const blooms = createBlooms({ atmo, spots: heads, sun: lin(P.sun, 1.9), sky: lin(P.fill, 0.75), gust });
    scene.add(stemMesh.object, blooms.object);
    addUpdater(stemMesh.update);

    // Lupins stand in taller clumps among them.
    const lupins = [];
    const lup = P.lupin.map((c) => lin(c, 0.9));
    for (let k = 0; k < 46; k++) {
      const c = spotIn(4.5, 60, 0.75);
      const hue = rng.next();
      const m = 5 + Math.floor(rng.next() * 9);
      for (let i = 0; i < m; i++) {
        const a = rng.range(0, 6.283);
        const r = rng.range(0, 0.42) * (1 + c.r * 0.02);
        const x = c.x + Math.cos(a) * r;
        const z = c.z + Math.sin(a) * r;
        lupins.push({ x, y: near.heightAt(x, z), z, seed: rng.next(), lx: Math.cos(a) * r * 0.3, lz: Math.sin(a) * r * 0.3, h: rng.range(0.6, 0.98), w: 0.036 + 0.0006 * c.r, c: mix3(lup[0], lup[1], Math.min(1, Math.max(0, hue + rng.range(-0.2, 0.2)))) });
      }
    }
    const lupinMesh = createStalks({ atmo, spots: lupins, kind: 'lavender', foot: ga, sun: lin(P.sun, 1.8), sky: lin(P.fill, 0.8), segments: 3, gust: [gust[0], gust[1], 0.1, 1.2], glow: 0.7 });
    scene.add(lupinMesh.object);
    addUpdater(lupinMesh.update);

    // A few lichen-grey boulders in the grass.
    const rocks = [];
    for (let i = 0; i < 9; i++) {
      const u = (i % 2 ? 1 : -1) * rng.range(5, 34);
      const v = 14 + i * 9 + rng.range(-3, 3);
      const [x, z] = toWorld(u, v);
      rocks.push({ x, z, k: rng.range(1.2, 3.6), yaw: rng.range(-0.6, 0.6), w: rng.range(1, 1.35) });
    }
    scene.add(
      plant(
        boulder({ rng, noise, light, stone: lin('#a8a49a'), stoneDark: lin('#6c6a66'), moss: lin('#7c8a4a'), mossFrom: 0.72, detail: 11, squash: 0.66 }),
        withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'meadow-rock', code: ROCK_DETAIL }),
        rocks, groundAt, { rng, tilt: 0.15, sink: 0.02 },
      ),
    );

    // Firs: a few standing in the meadow below, and woods across the valley.
    const firLook = { rng, dark: lin('#1a3222'), leaf: lin('#4c7a44'), bark: lin('#5a4432'), light };
    const needles = (key) => foliageMaterial(atmo, { shape: 'spray', cells: 1, base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.006, speed: 0.7, key }) });
    const nearFirs = [];
    const farFirs = [];
    const flank = rng.sign();
    for (let i = 0; i < 26; i++) {
      const v = rng.range(75, 200);
      const [x, z] = toWorld(flank * (v * rng.range(0.28, 0.72) + 6), v);
      nearFirs.push({ x, z, k: rng.range(9, 21), yaw: rng.range(-0.4, 0.4), w: rng.range(0.85, 1.05), tint: rng.range(0.85, 1.1) });
    }
    for (let tries = 0; tries < 16000 && farFirs.length < 3600; tries++) {
      const v = rng.range(330, 1500);
      const u = rng.range(-1, 1) * (v * 0.95 + 80);
      const w = fbm2(noise, u / 260 + ox, v / 260 + 8, 3);
      if (rng.next() > 0.05 + smoothstep(-0.12, 0.2, w)) continue;
      const [x, z] = toWorld(u, v);
      const h = far.heightAt(x, z);
      if (h > 400 || far.normalAt(x, z)[1] < 0.72) continue;
      farFirs.push({ x, z, k: rng.range(17, 31), yaw: rng.range(-0.4, 0.4), w: rng.range(0.85, 1.1), tint: rng.range(0.8, 1.1) * (0.55 + 0.45 * far.shadowAt(x, z)) });
    }
    const plain = () => withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
    scene.add(plant(firTree({ ...firLook, whorls: 26, perWhorl: 9 }), needles('meadow-fir'), nearFirs, groundAt, { rng, tilt: 0.02 }));
    scene.add(plant(firTree({ ...firLook, whorls: 8, perWhorl: 5, width: 0.35 }), needles('meadow-woods'), farFirs, groundAt, { rng, tilt: 0.02 }));

    // A herder's hut down in the meadow, on the open side.
    {
      const [x, z] = toWorld(-flank * rng.range(34, 52), rng.range(120, 150));
      const yaw = (-look * Math.PI) / 180 + flank * 0.5;
      const turned = { ...light, sunDir: sunDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw) };
      scene.add(plant(hutGeometry(turned), plain(), [{ x, z, k: 8.5, yaw, tx: 0, tz: 0 }], groundAt, { sink: 0.02 }));
    }

    // Butterflies over the flowers, and pollen in the light.
    const low = new THREE.Vector3();
    const butterflies = createFlutter({
      rng, atmo, shape: 'butterfly', count: 60, box: [20, 2.4, 20], size: 0.075, sway: 1.5,
      velocity: [wind.x * 0.35, 0, wind.z * 0.35],
      colors: [lin('#ffb03a'), lin('#ffffff'), lin('#7ab0ff'), lin('#ffe25a')], light: [1.5, 1.45, 1.4],
      center: (c) => low.set(c.position.x + fwd.x * 6, c.position.y + 0.1, c.position.z + fwd.z * 6),
    });
    const pollen = createParticles({ rng, count: 420, box: [30, 9, 30], color: [P.sun, 1.3], size: 0.022, velocity: [wind.x * 0.5, 0.03, wind.z * 0.5], sway: 0.8, twinkle: 0.7, opacity: 0.8 });
    scene.add(butterflies.object, pollen.object);
    addUpdater(butterflies.update);
    addUpdater(pollen.update);

    return {
      post: {
        exposure: P.exposure,
        bloom: [0.2, 0.5, 2.2],
        godRays: { strength: 0.25, threshold: 2.8, tint: '#ffe8c0' },
        vignette: 0.32,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const [x, z] = toWorld(Math.sin(t * 0.013) * 0.7, Math.sin(t * 0.009) * 0.5);
        pos.set(x, near.heightAt(x, z) + 0.78 + Math.sin(t * 0.05) * 0.03, z);
        const tall = smoothstep(1.2, 0.6, camera.aspect);
        const aim = heading(look + Math.sin(t * 0.012) * 4 + tall * (massif / 150));
        target.set(pos.x + aim.x * 100, pos.y + 3.5 + tall * 3, pos.z + aim.z * 100);
      },
    };
  },
};
