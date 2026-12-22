import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { bakeLight, paint, scatterInstances, withSway } from '../natureKit.js';
import { ROCK_DETAIL, bough, boulder, createFlutter, createStalks, foliageMaterial, leafyShrub, leafyTree, plant, withSurface } from '../flora.js';
import { fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // rose dusk
    zenith: '#2c3a80', horizon: '#ff9e8c', ground: '#2a2232', sun: '#ff9e70', fogTint: '#e8a9bd', fill: '#9a86c8',
    cloudLit: ['#ffb7a0', 1.3], cloudShade: '#5a4a82', petal: '#ffc6d8', petalDeep: '#d77898',
  },
  {
    // lilac evening
    zenith: '#262c70', horizon: '#f4a2b2', ground: '#261e34', sun: '#ff9a88', fogTint: '#d6a8c8', fill: '#8e86c8',
    cloudLit: ['#ffaac0', 1.25], cloudShade: '#4e3f7c', petal: '#ffc0da', petalDeep: '#cf6f9c',
  },
  {
    // golden dusk
    zenith: '#36579a', horizon: '#ffc08c', ground: '#2a2630', sun: '#ffb877', fogTint: '#efc0b4', fill: '#a092c4',
    cloudLit: ['#ffd2a8', 1.3], cloudShade: '#6a5f8a', petal: '#ffcad8', petalDeep: '#d9809c',
  },
];

// Mirror-still water with tiny ripples and a drift of fallen petals on the surface.
const PondShader = {
  name: 'SakuraPond',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uPetal: { value: new THREE.Color() },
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
    uniform vec3 uPetal;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    // One petal at most per cell; cells drift slowly with the water.
    float petalLayer(vec2 p, float scale, float seed, float density) {
      vec2 q = p * scale + vec2(uTime * 0.05, uTime * 0.018) * scale + seed;
      vec2 id = floor(q);
      vec2 f = fract(q);
      float h = dsHash12(id + seed);
      if (h > density) return 0.0;
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) * 0.6 + 0.2;
      float a = h * 60.0 + uTime * 0.08;
      vec2 d = f - o;
      d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d;
      d.x *= 1.7;
      return (1.0 - smoothstep(0.08, 0.13, length(d))) * (0.75 + 0.25 * dsHash12(id + 1.3));
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 rip = vec2(dsNoise(p * 0.09 + vec2(uTime * 0.08, 0.0)) - 0.5, dsNoise(p * 0.09 + vec2(4.0, uTime * 0.07)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.4 - uTime * 0.18) - 0.5, dsNoise(p * 0.4 + 7.0 + uTime * 0.15) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.008 * exp(-dist / 300.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      // Soft-clip the sun's mirror image so it glows without throwing light shafts off the water.
      float l = max(max(refl.r, refl.g), refl.b);
      float over = max(l - 2.0, 0.0);
      refl *= (1.0 + over * 0.15) / (1.0 + over);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.05 + 0.95 * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);
      vec3 col = refl * mix(0.55, 0.92, fres) + color;

      // Petals gather in drifts.
      float drift = smoothstep(0.3, 0.75, dsNoise(p * 0.025 + 3.0));
      float density = 0.04 + 0.32 * drift;
      float petals = max(petalLayer(p, 1.6, 0.0, density), petalLayer(p, 2.3, 17.0, density * 0.8));
      petals *= exp(-dist / 90.0);
      col = mix(col, uPetal, petals * 0.9);

      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// A stone lantern (toro) about one unit tall, with a warm light in its fire box.
function lanternGeometry(light, glow) {
  const stone = lin('#8a8580');
  const parts = [];
  const add = (g, y, col) => {
    g.translate(0, y, 0);
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    parts.push(paint(out, () => col));
  };
  add(new THREE.CylinderGeometry(0.2, 0.24, 0.1, 6), 0.05, stone);
  add(new THREE.CylinderGeometry(0.07, 0.08, 0.38, 6), 0.29, stone);
  add(new THREE.CylinderGeometry(0.19, 0.13, 0.08, 6), 0.52, stone);
  add(new THREE.CylinderGeometry(0.15, 0.15, 0.2, 6, 1, true), 0.66, glow);
  add(new THREE.ConeGeometry(0.33, 0.2, 6), 0.86, stone);
  add(new THREE.SphereGeometry(0.06, 6, 4), 0.99, stone);
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  // Bake the evening light onto the stone only; the fire box keeps its own glow.
  const unlit = new Float32Array(g.attributes.color.array);
  bakeLight(g, light, { translucency: 0 });
  const col = g.attributes.color.array;
  for (let i = 0; i < col.length; i += 3) if (unlit[i] > 1.5) col.set(unlit.subarray(i, i + 3), i);
  return g;
}

// A lily pad one unit across: a notched disc with a turned-up rim and paler veins.
function padGeometry(light) {
  const pos = [];
  const col = [];
  const N = 18;
  const deep = lin('#2c5a34');
  const pale = lin('#86a85a');
  const rim = lin('#9a6a5c');
  const at = (r, a) => [Math.cos(a) * r * 0.5, r > 0.9 ? 0.03 : 0.006, Math.sin(a) * r * 0.5];
  const tone = (r, i) => (r > 0.9 ? rim : mix3(deep, pale, (i % 2 ? 0.2 : 0.75) * (0.35 + 0.65 * r)));
  for (let i = 0; i < N; i++) {
    const a = 0.24 + (i / N) * (Math.PI * 2 - 0.48);
    const b = 0.24 + ((i + 1) / N) * (Math.PI * 2 - 0.48);
    const push = (list) => list.forEach(([r, t, k]) => (pos.push(...at(r, t)), col.push(...tone(r, k))));
    push([[0.04, a, i], [0.8, b, i + 1], [0.8, a, i]]);
    push([[0.8, a, i], [0.8, b, i + 1], [1, b, i + 1], [0.8, a, i], [1, b, i + 1], [1, a, i]]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return bakeLight(g, light, { translucency: 0.5 });
}

// A water lily one unit across: three rings of pointed petals round a golden heart, lit from within
// where the low sun comes through them.
function lilyGeometry(light, petal, heart) {
  const pos = [];
  const col = [];
  [[10, 0.5, 0.12, 0.35], [8, 0.4, 0.3, 0.7], [6, 0.24, 0.4, 1.0]].forEach(([n, r, h, up], ring) => {
    for (let i = 0; i < n; i++) {
      const a = ((i + ring * 0.5) / n) * Math.PI * 2;
      const w = (Math.PI / n) * 1.15;
      const p = (rr, y, da) => [Math.cos(a + da) * rr, y, Math.sin(a + da) * rr];
      const foot = p(0.05, 0.04, 0);
      const tip = p(r, h, 0);
      const l = p(r * 0.6, h * 0.45 + 0.05 * up, -w);
      const q = p(r * 0.6, h * 0.45 + 0.05 * up, w);
      const m = p(r * 0.58, h * 0.38, 0);
      const base = mix3(petal, [1, 0.95, 0.9], 0.55);
      const end = mix3(petal, [1, 0.45, 0.65], 0.25);
      for (const [x, y, z, cx, cy, cz] of [[foot, m, l, base, petal, petal], [l, m, tip, petal, petal, end], [foot, q, m, base, petal, petal], [m, q, tip, petal, petal, end]]) {
        pos.push(...x, ...y, ...z);
        col.push(...cx, ...cy, ...cz);
      }
    }
  });
  for (let i = 0; i < 6; i++) {
    const [a, b] = [(i / 6) * 6.2832, ((i + 1) / 6) * 6.2832];
    pos.push(0, 0.2, 0, Math.cos(b) * 0.09, 0.15, Math.sin(b) * 0.09, Math.cos(a) * 0.09, 0.15, Math.sin(a) * 0.09);
    for (let k = 0; k < 3; k++) col.push(...heart);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return bakeLight(g, light, { translucency: 0.75 });
}

export default {
  id: 'sakura-pond',
  title: 'Sakura Pond',
  subtitle: 'Cherry blossoms drifting over still water at dusk',
  swatch: ['#ffc2d4', '#4a5a9c'],
  seed: 21,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    const sunSide = rng.sign();
    // Low dusk sun off to one side: the blossoms catch it from the side and glow against the sky.
    const sunDir = sunDirection(look + sunSide * rng.range(26, 42), rng.range(4, 7));
    const ox = rng.range(0, 1000);
    const camSide = rng.sign();

    // Work in the view's own frame: u across (right is positive), v straight ahead.
    const fwd = heading(look);
    const side = heading(look + 90);
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.3, 6, 30, 0.8],
      horizonGlow: 1.6,
      fog: { density: 0.0009, falloff: 0.012, base: 0, tint: [P.fogTint, 0.25], noise: [0.3, 0.006, 1.2, 0.5] },
      clouds: { cover: rng.range(0.25, 0.42), scale: 1.0, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.85, height: 0.24, wind: [0.003, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // A long pond running away from you, so the cherry trees on its banks frame the water on both
    // sides, and the far shore, the hills and the evening sky all hang upside down in it.
    // You stand on a little jetty near its narrow end, with water all round your feet.
    const pond = { v: 106, ru: 44, rv: 100 };
    const widthAt = (v) => pond.ru * (0.7 + 0.3 * smoothstep(0, 110, v));
    const pondE = (u, v) => Math.hypot(u / widthAt(v), (v - pond.v) / pond.rv) + fbm2(noise, u / 60 + ox, v / 60, 3) * 0.07;
    const shoreU = (v) => widthAt(v) * Math.sqrt(Math.max(0, 1 - Math.pow((v - pond.v) / pond.rv, 2)));
    const heightUV = (u, v) => {
      const e = pondE(u, v);
      const bowl = lerp(-2.5, 0, smoothstep(0.85, 1.0, e));
      const bank = 0.9 * smoothstep(0.98, 1.1, e);
      const slope = 9 * smoothstep(1.1, 2.6, e) * (0.6 + 0.4 * fbm2(noise, u / 120 + ox, v / 120, 3));
      const hills = (fbm2(noise, u / 260 + ox, v / 260 + 4, 4) * 0.5 + 0.5) * 55 * smoothstep(2.0, 4.5, e);
      const back = 38 * Math.exp(-Math.pow((v - 430) / 150, 2)) * (0.55 + 0.45 * fbm2(noise, u / 200 + ox, 3, 3));
      const far = 230 * smoothstep(700, 1600, v) * (0.4 + 0.6 * ridged2(noise, u / 900 + ox, v / 900, 5));
      const fine = fbm2(noise, u / 25 + ox, v / 25, 2) * 0.5 * smoothstep(1.0, 1.2, e);
      return bowl + bank + slope + hills + back + far + fine;
    };
    const height = (x, z) => heightUV(...toLocal(x, z));

    const light = { sunDir, sun: lin(P.sun, 2.6), sky: lin(P.fill, 0.55), ground: lin(P.ground, 0.5) };
    const grass = lin('#45683a');
    const grassDry = lin('#6f7a3e');
    const carpet = lin(P.petal, 0.8);
    const mud = lin('#3a2e2a');
    const rock = lin('#57514e');
    // Where blossoms grow thick, so fallen petals pink the grass beneath them.
    const grove = (u, v) => noise.noise(u / 70 + ox, v / 70 + 5);
    const [cx, cz] = toWorld(0, 700);
    const terrain = buildTerrain({
      atmo,
      size: 3000,
      segments: 280,
      center: [cx, cz],
      height,
      albedo: (x, z, h, nx, ny) => {
        const [u, v] = toLocal(x, z);
        const n = noise.noise(x / 40 + ox, z / 40) * 0.5 + 0.5;
        let c = mix3(grass, grassDry, n * 0.5);
        const pink = smoothstep(-0.2, 0.5, grove(u, v)) * (0.35 + 0.65 * smoothstep(0.2, 0.8, noise.noise(x / 9, z / 9 + ox) * 0.5 + 0.5));
        c = mix3(c, carpet, pink * 0.6 * (1 - smoothstep(500, 900, v)));
        c = mix3(c, rock, 1 - smoothstep(0.7, 0.86, ny));
        return mix3(mud, c, smoothstep(0.1, 0.7, h));
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      rim: lin(P.horizon, 0.25),
    });
    scene.add(terrain.mesh);

    // Cherry blossom: every crown is a cloud of small five-petalled flowers with the light baked
    // through it. The trees keep their baked light only if they all face the same way.
    const blossom = {
      rng,
      light: { ...light, sun: lin(P.sun, 2.9), sky: lin(P.fill, 0.75) },
      bark: lin('#4a3230'),
      dark: mix3(lin(P.petalDeep), lin('#8a3a70'), 0.25),
      leaf: lin(P.petal),
      tip: lin('#fff6f8'),
      translucency: 0.6,
    };
    const shade = (x, z) => 0.6 + 0.4 * terrain.shadowAt(x, z);
    const flowers = (amount, cells, key, glow = 0.9) =>
      foliageMaterial(atmo, {
        shape: 'blossom',
        cells,
        glow: lin(P.sun, glow),
        base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.6, height: 1, key }),
      });
    // World-space bounds of a rectangle in the view's frame, for scattering. The bounds are wider
    // than the turned rectangle, so `inside` checks a spot really lies in it.
    const area = (u0, u1, v0, v1) => {
      const xs = [toWorld(u0, v0), toWorld(u1, v0), toWorld(u0, v1), toWorld(u1, v1)];
      return [Math.min(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[1]))];
    };
    const inside = (u, v, u0, u1, v0, v1) => u >= u0 && u <= u1 && v >= v0 && v <= v1;
    const spotAt = (u, v, k, more = {}) => {
      const [x, z] = toWorld(u, v);
      return { x, z, k, tint: shade(x, z) * rng.range(0.94, 1.06), ...more };
    };

    // Two big old trees lean out over the water, one on each bank. The nearer, bigger one stands
    // across the water from the sun, so you see its sunlit side.
    const heroSide = -sunSide;
    const heroV = rng.range(62, 70);
    const heroU = heroSide * (shoreU(heroV) - 1);
    const heroTree = (cards) =>
      leafyTree({
        ...blossom, cards, cardSize: 0.062, limbs: 8, puffs: 22, puffSize: [0.085, 0.14], fork: 0.26, lean: 0.12, trunk: 0.042,
        crown: { y: 0.68, r: 0.56, h: 0.27 }, droop: 1.1, reach: 0.78, density: 6.5,
      });
    scene.add(plant(heroTree(5200), flowers(0.012, 3, 'sakura-hero'), [spotAt(heroU, heroV, rng.range(23, 26))], terrain.heightAt, { rng }));
    const otherV = rng.range(92, 104);
    scene.add(plant(heroTree(3000), flowers(0.012, 3, 'sakura-hero2'), [spotAt(-heroSide * (shoreU(otherV) - 1), otherV, rng.range(19, 22))], terrain.heightAt, { rng }));

    // Cherry groves along both banks and round the far shore.
    for (let k = 0; k < 3; k++) {
      const spots = [];
      for (let tries = 0; tries < 900 && spots.length < 26; tries++) {
        const u = rng.range(-170, 170);
        const v = rng.range(96, 300);
        const e = pondE(u, v);
        if (e < 1.07 || e > 2.1 || grove(u, v) < -0.4 + smoothstep(1.2, 2.1, e) * 0.45) continue;
        spots.push(spotAt(u, v, rng.range(9, 15.5), { w: rng.range(0.95, 1.25), yaw: rng.range(-0.5, 0.5) }));
      }
      const tree = leafyTree({
        ...blossom, cards: 620, cardSize: 0.13, limbs: 6, puffs: 10, puffSize: [0.11, 0.18], sides: 5,
        crown: { y: k === 1 ? 0.62 : 0.7, r: k === 1 ? 0.56 : 0.44, h: 0.26 }, droop: k === 1 ? 0.9 : 0.2, density: 6,
        tip: k === 2 ? lin('#ffffff') : blossom.tip,
        leaf: k === 2 ? mix3(blossom.leaf, [1, 1, 1], 0.45) : blossom.leaf,
      });
      scene.add(plant(tree, flowers(0.01, 3, `sakura-${k}`), spots, terrain.heightAt, { rng }));
    }

    // Simpler blossom on the hills behind.
    {
      const spots = [];
      for (let tries = 0; tries < 6000 && spots.length < 420; tries++) {
        const u = rng.range(-700, 700);
        const v = rng.range(180, 900);
        if (pondE(u, v) < 1.9 || grove(u, v) < -0.1) continue;
        const o = spotAt(u, v, rng.range(10, 17), { w: rng.range(1, 1.3), yaw: rng.range(-0.5, 0.5) });
        if (terrain.normalAt(o.x, o.z)[1] > 0.8) spots.push(o);
      }
      const tree = leafyTree({ ...blossom, cards: 90, cardSize: 0.3, limbs: 4, puffs: 5, puffSize: [0.14, 0.2], sides: 4, density: 5 });
      scene.add(plant(tree, flowers(0.0, 3, 'sakura-far'), spots, terrain.heightAt, { rng }));
    }

    // Azaleas and grassy tussocks soften the banks where they meet the water.
    {
      const green = { rng, light, dark: lin('#1c3020'), leaf: lin('#4e7440'), tip: lin('#9aa860') };
      const azalea = { rng, light, dark: lin('#5a2050'), leaf: lin('#c85a90'), tip: lin('#ffb0d0') };
      const spots = [[], []];
      for (let tries = 0; tries < 5000 && spots[0].length + spots[1].length < 420; tries++) {
        const u = rng.range(-75, 75);
        const v = rng.range(10, 225);
        const e = pondE(u, v);
        if (e < 1.005 || e > 1.16) continue;
        spots[rng.next() < 0.72 ? 0 : 1].push(spotAt(u, v, rng.range(1.1, 2.6), { yaw: rng.range(-0.6, 0.6), w: rng.range(1, 1.5) }));
      }
      const leafy = (key) => foliageMaterial(atmo, { shape: 'leaf', cells: 3, base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.02, speed: 0.9, key }) });
      scene.add(plant(leafyShrub({ ...green, cards: 64, cardSize: 0.36 }), leafy('sakura-shrub'), spots[0], terrain.heightAt, { rng }));
      scene.add(plant(leafyShrub({ ...azalea, cards: 70, cardSize: 0.32 }), flowers(0.02, 3, 'sakura-azalea'), spots[1], terrain.heightAt, { rng }));
    }

    const pines = scatterInstances({
      geometry: pineGeometry({ rng, leafDark: lin('#16261c'), leafLight: lin('#35523a'), trunk: lin('#2a2018'), light, layers: 6, segments: 6, slim: 0.8 }),
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 340,
      rng,
      area: area(-800, 800, 120, 1000),
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        if (!inside(u, v, -800, 800, 120, 1000) || pondE(u, v) < 1.5) return false;
        return grove(u, v) < 0.1 && noise.noise(x / 90 + ox, z / 90 - 3) > -0.2;
      },
      minScale: 14,
      maxScale: 24,
      aspect: [0.75, 1.0],
      tilt: 0.03,
      shade,
    });
    scene.add(pines);

    // Stone lanterns by the water, just lit for the evening.
    const lanterns = new THREE.InstancedMesh(lanternGeometry(light, lin('#ffb36a', 5)), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), 3);
    {
      const m = new THREE.Matrix4();
      const spots = [
        [-sunSide * (shoreU(58) + 4), 58],
        [sunSide * (shoreU(124) + 4), 124],
        [rng.range(-14, 14), pond.v + pond.rv + 6],
      ];
      spots.forEach(([u, v], i) => {
        const [x, z] = toWorld(u, v);
        m.compose(
          new THREE.Vector3(x, terrain.heightAt(x, z) - 0.05, z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, 1)),
          new THREE.Vector3(2.4, 2.4, 2.4),
        );
        lanterns.setMatrixAt(i, m);
        lanterns.setColorAt(i, new THREE.Color(1, 1, 1));
      });
      lanterns.computeBoundingSphere();
    }
    scene.add(lanterns);

    // A few mossy stones breaking the surface in front of you.
    const rockMat = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'sakura-rock', code: ROCK_DETAIL });
    for (let i = 0; i < 2; i++) {
      const g = boulder({ rng, noise, light: { ...light, sky: mix3(lin(P.fill, 0.9), lin('#b4aeb0', 0.8), 0.65), ground: lin(P.horizon, 0.3) }, stone: lin('#b0a69c'), stoneDark: lin('#7a706c'), moss: lin('#7f9a4a'), mossFrom: 0.45, detail: 14, squash: 0.62 });
      const spots = [];
      const left = i ? -1 : 1;
      for (let k = 0; k < 4; k++) {
        const v = k ? rng.range(24, 34) + k * 5 : rng.range(17, 20);
        const size = k === 3 ? rng.range(1.2, 1.8) : rng.range(2.2, 4.4);
        spots.push({ ...spotAt(camSide * 3 + left * rng.range(k ? 5 : 8.5, k ? 14 : 11), v, size), y: size * 0.04, yaw: rng.range(-0.5, 0.5), w: rng.range(1, 1.4), tint: 1 });
      }
      scene.add(plant(g, rockMat, spots, terrain.heightAt, { rng, tilt: 0.12 }));
    }

    // Water lilies in loose rafts near the banks, and reeds standing where the water gets shallow.
    {
      const pads = [];
      const blooms = [];
      const rafts = [[-1, 20], [1, 27], [-1, 44], [1, 52], [1, 74]].map(([s, v]) => [s * (shoreU(v) * rng.range(0.42, 0.62)), v + rng.range(-3, 3), rng.range(3.5, 7)]);
      for (const [ru, rv, rr] of rafts) {
        const placed = [];
        for (let tries = 0; tries < 160 && placed.length < 26; tries++) {
          const a = rng.range(0, 6.283);
          const d = Math.sqrt(rng.next()) * rr;
          const [u, v] = [ru + Math.cos(a) * d, rv + Math.sin(a) * d * 1.3];
          const k = rng.range(0.55, 1.25);
          if (v < 9 || pondE(u, v) > 0.95 || placed.some((o) => Math.hypot(o[0] - u, o[1] - v) < (o[2] + k) * 0.5)) continue;
          placed.push([u, v, k]);
          const flower = rng.next() < 0.16;
          (flower ? blooms : pads).push(spotAt(u, v, flower ? k * 0.62 : k, { y: flower ? 0.0 : 0.012, yaw: rng.range(0, 6.283), tx: 0, tz: 0, tint: flower ? 1 : rng.range(0.7, 1.15) }));
        }
      }
      const flat = () => withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
      const soft = { ...light, sky: mix3(lin(P.fill, 0.8), lin('#b0b4a8', 0.6), 0.5) };
      scene.add(plant(padGeometry(soft), flat(), pads, terrain.heightAt, { sink: 0 }));
      scene.add(plant(lilyGeometry({ ...soft, sun: lin(P.sun, 1.8) }, lin('#ffd4e4'), lin('#ffc23c', 1.6)), flat(), blooms, terrain.heightAt, { sink: 0 }));

      const reeds = [];
      for (let i = 0; i < 9000; i++) {
        const v = rng.range(12, 190);
        const s = rng.sign();
        const u = s * (shoreU(v) + rng.range(-1.6, 1.4));
        const e = pondE(u, v);
        if (e < 0.95 || e > 1.035 || noise.noise(u / 9 + ox, v / 9) < 0.12) continue;
        const [x, z] = toWorld(u, v);
        const a = rng.range(0, 6.283);
        reeds.push({ x, y: Math.max(terrain.heightAt(x, z), -0.25) - 0.03, z, seed: rng.next(), lx: Math.cos(a) * 0.22, lz: Math.sin(a) * 0.22, h: rng.range(0.7, 1.9), w: 0.026, c: mix3(lin('#4e6a38'), lin('#a89858'), rng.next()) });
      }
      const blades = createStalks({ atmo, spots: reeds, kind: 'grass', foot: lin('#26361f'), sun: lin(P.sun, 2.0), sky: lin(P.fill, 0.6), segments: 2, gust: [0.5, 0.3, 0.1, 0.7], facing: 0.6 });
      scene.add(blades.object);
      addUpdater(blades.update);
    }

    // A flowering branch reaches in over the water from beside you.
    {
      // it grows along the bough's own x axis, so turn that to point in across the view
      const yaw = (-look * Math.PI) / 180 + (heroSide > 0 ? 0 : Math.PI) + heroSide * 0.3;
      const turn = new THREE.Matrix4().makeRotationY(-yaw);
      const twig = bough({ ...blossom, light: { ...blossom.light, sunDir: sunDir.clone().transformDirection(turn) }, cards: 900, cardSize: 0.036, twigs: 15 });
      const [bx, bz] = toWorld(camSide * 3 - heroSide * 9.5, 21);
      scene.add(plant(twig, flowers(0.0, 2, 'sakura-branch', 0.2), [{ x: bx, z: bz, y: 4.9, k: 7, yaw, tx: 0, tz: 0 }], terrain.heightAt, { sink: 0 }));
    }

    // The pond: a real mirror at reduced resolution, so the trees and sky hang upside down in it.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const span = Math.max(pond.ru, pond.rv) * 2.5;
    const water = new Reflector(new THREE.PlaneGeometry(span, span), {
      shader: PondShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(0.006, 0.008, 0.014);
    const pl = lin(P.petal);
    water.material.uniforms.uPetal.value = new THREE.Color(
      pl[0] * (light.sun[0] * 0.3 + light.sky[0]),
      pl[1] * (light.sun[1] * 0.3 + light.sky[1]),
      pl[2] * (light.sun[2] * 0.3 + light.sky[2]),
    );
    const [px, pz] = toWorld(0, pond.v);
    water.rotation.x = -Math.PI / 2;
    water.position.set(px, 0, pz);
    scene.add(water);

    // Petals in the air, warmed by the low sun: a few big ones close by, many small ones further out.
    const wind = heading(look - sunSide * 90 + rng.range(-25, 25));
    const pt = mix3(lin(P.petal), lin(P.sun), 0.25);
    const petalLight = [0, 1, 2].map((k) => light.sun[k] * 0.22 + light.sky[k] * 0.7);
    const petalColors = [lin(P.petal), mix3(lin(P.petal), [1, 1, 1], 0.4), pt];
    const petalsNear = createFlutter({ rng, atmo, count: 260, box: [36, 16, 36], colors: petalColors, light: petalLight, size: 0.11, velocity: [wind.x * 0.9, -0.35, wind.z * 0.9], sway: 0.9 });
    const petalsFar = createFlutter({ rng, atmo, count: 1100, box: [150, 36, 150], colors: petalColors, light: petalLight, size: 0.2, velocity: [wind.x * 1.3, -0.5, wind.z * 1.3], sway: 1.6 });
    scene.add(petalsNear.object, petalsFar.object);
    addUpdater(petalsNear.update);
    addUpdater(petalsFar.update);

    return {
      post: {
        exposure: 0.95,
        bloom: [0.4, 0.55, 1.3],
        godRays: { strength: 0.35, threshold: 2.6, tint: '#ffcfc0' },
        vignette: 0.38,
        grade: { contrast: 1.1, saturation: 1.12, lift: '#120a1c' },
      },
      cameraAt(t, pos, target) {
        // on a tall, narrow screen turn towards the big tree, so it stands in the picture
        const tall = smoothstep(1.25, 0.6, camera.aspect);
        const u = camSide * 3 + Math.sin(t * 0.011) * 2;
        const v = 12 + Math.sin(t * 0.007) * 3;
        const [x, z] = toWorld(u, v);
        pos.set(x, 1.6, z);
        const toHero = (Math.atan2(heroU - u, heroV - v) * 180) / Math.PI;
        const aim = heading(look + toHero * (0.1 + 0.62 * tall) + Math.sin(t * 0.013) * 3);
        target.set(pos.x + aim.x * 300, pos.y + 6 + 8 * tall, pos.z + aim.z * 300);
      },
    };
  },
};
