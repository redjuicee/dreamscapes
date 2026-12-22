import * as THREE from 'three';
import { withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { scatterInstances, withSway } from '../natureKit.js';
import { createFlutter, createStalks, foliageMaterial, leafyShrub, leafyTree, plant } from '../flora.js';
import { fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // honey gold
    zenith: '#2e4e92', horizon: '#ffb466', ground: '#2c2a30', sun: '#ffb862', fogTint: '#f0c090', fill: '#9a96b4',
    cloudLit: ['#ffc890', 1.35], cloudShade: '#6e6290', lav: '#7c5cb8', lavHi: '#c0a2ec', lavDeep: '#3c2c62',
  },
  {
    // peach and violet
    zenith: '#2e3f88', horizon: '#ffa070', ground: '#2c2634', sun: '#ffa070', fogTint: '#ecb498', fill: '#9e90b8',
    cloudLit: ['#ffb894', 1.3], cloudShade: '#635286', lav: '#7a58bc', lavHi: '#c89ef0', lavDeep: '#3a2a64',
  },
  {
    // amber haze
    zenith: '#30589e', horizon: '#ffc272', ground: '#2a2e30', sun: '#ffc678', fogTint: '#eecb98', fill: '#a0a2b8',
    cloudLit: ['#ffe0b0', 1.35], cloudShade: '#7a7896', lav: '#8060c0', lavHi: '#c4a6ee', lavDeep: '#3e2e66',
  },
];

const ROW = 2.4; // metres between the centres of two rows of lavender
const BUSH_V = -175; // real bushes stand on the rows from just behind you out to here,
const BUSH_ROWS = 7; // on this many rows each side of you

// The ground's colour is drawn per pixel, so the rows stay crisp all the way to the horizon:
// lavender rows with soil lanes in between, golden wheat and green meadow in a patchwork,
// with the rows blending smoothly into their average colour once they get smaller than a pixel.
function withLavenderGround(material, atmo, u) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLavWorld;')
      .replace('vAtmoView = mvPosition.xyz;', 'vAtmoView = mvPosition.xyz;\nvLavWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <specularmap_pars_fragment>',
        /* glsl */ `#include <specularmap_pars_fragment>
        varying vec3 vLavWorld;
        uniform vec2 uFwd;
        uniform vec2 uSide;
        uniform float uSunSide;
        uniform vec4 uMainField;
        uniform vec3 uLav;
        uniform vec3 uLavHi;
        uniform vec3 uLavDeep;
        uniform vec3 uSoil;
        uniform vec3 uGrass;
        uniform vec3 uWheat;
        uniform vec3 uTrack;

        // near: 0 where the real bushes stand on the rows, so the ground between them reads as
        // their shaded foliage rather than as painted flowers
        vec3 lavenderRows(float u, float v, float lush, float near) {
          float r = fract(u / ${ROW.toFixed(2)}) * 2.0 - 1.0;     // -1..1 across a row, 0 at its centre
          float wob = (dsNoise(vec2(u * 0.4, v * 0.9)) - 0.5) * 0.25;
          float cover = 1.0 - smoothstep(0.5, 0.78, abs(r + wob));
          float lit = 0.6 + 0.55 * clamp(r * uSunSide + 0.35, 0.0, 1.0);
          float bloom = dsNoise(vec2(u * 0.7, v * 0.35)) * 0.6 + dsNoise(vec2(u * 3.1, v * 2.7)) * 0.4;
          vec3 lav = mix(uLav, uLavHi, bloom * 0.8) * lit * lush;
          lav = mix(uLavDeep, lav, near);
          // soil lanes sit partly in the rows' shadow on the side away from the sun, with tufts of grass
          float l = fract(u / ${ROW.toFixed(2)} + 0.5) * 2.0 - 1.0; // the same across a lane, so nothing jumps at its middle
          float shadow = mix(0.62, 1.0, smoothstep(0.35, -0.6, l * uSunSide));
          vec3 lane = mix(uSoil, uGrass, smoothstep(0.55, 0.8, dsNoise(vec2(u * 1.7, v * 0.6))) * 0.45);
          float fw = fwidth(u) / ${ROW.toFixed(2)};
          float close = 1.0 - smoothstep(0.012, 0.05, fw);
          if (close > 0.0) {
            // crumbled earth: clods lit from the sun's side, a trodden middle, pebbles and fallen florets
            vec2 g = vec2(u, v);
            float c0 = dsNoise(g * 5.0) * 0.55 + dsNoise(g * 13.0 + 4.0) * 0.45;
            float c1 = dsNoise((g + vec2(0.035 * uSunSide, 0.01)) * 5.0) * 0.55 + dsNoise((g + vec2(0.035 * uSunSide, 0.01)) * 13.0 + 4.0) * 0.45;
            float clod = 1.0 + (0.75 * (c0 - 0.5) + 3.2 * (c0 - c1)) * mix(0.45, 1.0, smoothstep(0.1, 0.45, abs(l)));
            vec2 pc = floor(g * 11.0);
            float ph = dsHash12(pc);
            float pd = length(fract(g * 11.0) - 0.3 - 0.4 * vec2(dsHash12(pc + 5.0), dsHash12(pc + 9.0)));
            float pebble = step(0.86, ph) * (1.0 - smoothstep(0.14, 0.24, pd));
            lane = mix(lane * clod, mix(uSoil * 1.35, uLavHi * 1.1, step(0.94, ph)), pebble * 0.75);
            lane = mix(mix(uSoil, uGrass, 0.1), lane, close);
          }
          lane *= shadow;
          vec3 col = mix(lane, lav, cover);
          // far off a row is thinner than a pixel: keep the field alive with broad drifts of bloom
          float drifts = 0.72 + 0.56 * (0.6 * dsNoise(vec2(u * 0.045, v * 0.02)) + 0.4 * dsNoise(vec2(u * 0.16, v * 0.05) + 7.0));
          vec3 avg = mix(uSoil * 0.85, (uLav + uLavHi) * 0.45 * lush, 0.6) * drifts;
          return mix(col, avg, smoothstep(0.18, 0.7, fw));
        }

        vec3 groundAlbedo(vec3 p) {
          float u = dot(p.xz, uSide);
          float v = dot(p.xz, uFwd);
          float edge = (dsNoise(vec2(u, v) * 0.02) - 0.5) * 30.0;
          float inMain = (1.0 - smoothstep(uMainField.x - 2.0, uMainField.x + 2.0, abs(u) + edge))
                     * smoothstep(uMainField.y - 2.0, uMainField.y + 2.0, v + edge)
                     * (1.0 - smoothstep(uMainField.z - 2.0, uMainField.z + 2.0, v));
          vec2 cs = vec2(190.0, 250.0);
          vec2 cell = floor(vec2(u, v) / cs);
          vec2 inCell = abs(fract(vec2(u, v) / cs) - 0.5) * cs;
          float h = dsHash12(cell + 17.0);
          float grain = dsNoise(vec2(u, v) * 0.08) * 0.5 + dsNoise(vec2(u * 0.6, v * 0.03)) * 0.5;
          vec3 quilt;
          if (h < 0.34) quilt = lavenderRows(u, v, 0.9 + 0.2 * h, 1.0);
          else if (h < 0.66) quilt = uWheat * (0.82 + 0.3 * grain);
          else quilt = uGrass * (0.8 + 0.4 * grain);
          float track = 1.0 - smoothstep(2.0, 3.5, min(cs.x * 0.5 - inCell.x, cs.y * 0.5 - inCell.y));
          quilt = mix(quilt, uTrack, track * 0.8);
          float near = 1.0 - smoothstep(${(BUSH_V - 25).toFixed(1)}, ${BUSH_V.toFixed(1)}, v) + step(${(ROW * BUSH_ROWS).toFixed(1)}, abs(u));
          vec3 col = mix(quilt, lavenderRows(u, v, 1.0, clamp(near, 0.0, 1.0)), inMain);
          // steep banks show bare soil
          vec3 n = cross(dFdx(p), dFdy(p));
          n /= max(length(n), 1e-12);
          return mix(uTrack * 0.8, col, smoothstep(0.75, 0.9, abs(n.y)));
        }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= groundAlbedo(vLavWorld);');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-lavender-ground';
  return material;
}

// The low mound of silvery leaves at the foot of each lavender plant.
function moundGeometry(rng, light, P) {
  return leafyShrub({ rng, light, dark: mix3(lin(P.lavDeep), lin('#1c2418'), 0.5), leaf: mix3(lin('#5c6e4a'), lin(P.lav), 0.35), puffs: 4, spread: 0.24, size: [0.2, 0.28], cards: 46, cardSize: 0.3, tall: 0.05, density: 3 });
}

export default {
  id: 'lavender-fields',
  title: 'Lavender Fields',
  subtitle: 'Rows of lavender running into a golden evening',
  swatch: ['#9b7fd6', '#ffcf8c'],
  seed: 44,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-6, 6);
    const sunSideSign = rng.sign();
    // A low evening sun just off to one side: the rows glow from behind and their shadows run long.
    const sunDir = sunDirection(look + sunSideSign * rng.range(24, 38), rng.range(3.5, 6));
    const ox = rng.range(0, 1000);
    // The field's frame: v grows back toward you, so everything you look at has negative v.
    const fwd = heading(look + 180);
    const side = heading(look + 90);
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.5,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.9, 8, 30, 0.85],
      horizonGlow: 1.3,
      fog: { density: 0.0005, falloff: 0.004, base: 0, tint: [P.fogTint, 0.25], noise: [0.25, 0.003, 1.5, 0.6] },
      clouds: { cover: rng.range(0.28, 0.42), scale: 0.9, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.85, height: 0.22, wind: [0.0035, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // A crest with a lone oak where the rows run out, gentle swells, and a blue ridge far away.
    const crestV = -rng.range(620, 760);
    const oakU = rng.range(-70, 70);
    const height = (x, z) => {
      const [u, v] = toLocal(x, z);
      const swell = fbm2(noise, x / 650 + ox, z / 650, 3) * 16;
      const crest = 32 * Math.exp(-Math.pow((v - crestV) / 260, 2)) * (0.8 + 0.2 * fbm2(noise, u / 400 + ox, 5, 2));
      const beyond = -18 * smoothstep(crestV - 120, crestV - 600, v);
      const hills = (fbm2(noise, x / 900 + ox, z / 900, 4) * 0.5 + 0.5) * 70 * smoothstep(250, 900, Math.abs(u));
      const ridge = 330 * smoothstep(1500, 3600, -v) * (0.35 + 0.65 * ridged2(noise, u / 1400 + ox, v / 1400, 5));
      const flat = 1 - 0.6 * smoothstep(300, 150, Math.abs(u)) * smoothstep(-1000, -100, v);
      return swell * flat + crest + beyond + hills + ridge;
    };

    // A warm, low sun and a soft grey-violet fill: a plain blue sky light turns the shaded rows blue.
    const light = { sunDir, sun: lin(P.sun, 2.6), sky: lin(P.fill, 0.6), ground: lin(P.ground, 0.45) };
    const [cx, cz] = toWorld(0, -1700);
    const terrain = buildTerrain({
      atmo,
      size: 6400,
      segments: 280,
      center: [cx, cz],
      height,
      albedo: () => [1, 1, 1],
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      shadowReach: 0.3,
      aoStrength: 0.012,
      rim: lin(P.horizon, 0.1),
    });
    const sunFlat = new THREE.Vector2(sunDir.x, sunDir.z).normalize();
    terrain.mesh.material = withLavenderGround(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      uFwd: { value: new THREE.Vector2(fwd.x, fwd.z) },
      uSide: { value: new THREE.Vector2(side.x, side.z) },
      uSunSide: { value: sunFlat.x * side.x + sunFlat.y * side.z },
      uMainField: { value: new THREE.Vector4(230, crestV + 40, 40, 0) },
      uLav: { value: new THREE.Color(...lin(P.lav, 1.05)) },
      uLavHi: { value: new THREE.Color(...lin(P.lavHi, 1.0)) },
      uLavDeep: { value: new THREE.Color(...mix3(lin(P.lavDeep), lin('#3a3222'), 0.6)) },
      uSoil: { value: new THREE.Color(...lin('#b08860', 1.15)) },
      uGrass: { value: new THREE.Color(...lin('#6a7e3c', 0.6)) },
      uWheat: { value: new THREE.Color(...lin('#d1a75a', 0.75)) },
      uTrack: { value: new THREE.Color(...lin('#b49a78', 0.7)) },
    });
    scene.add(terrain.mesh);

    // Real lavender on the painted rows: every flower spike is its own stalk, fanning out of a mound of
    // grey-green leaves, dense around you and sparser, with fatter spikes, further out.
    const gustAim = [side.x * sunSideSign * -0.92 + fwd.x * 0.38, side.z * sunSideSign * -0.92 + fwd.z * 0.38];
    const c0 = mix3(lin(P.lav, 0.75), lin(P.lavDeep), 0.2);
    const c1 = mix3(lin(P.lavHi, 0.75), lin(P.lav), 0.35);
    const cPink = lin('#c07cc8');
    const plants = { mounds: [], near: [], far: [] };
    const sunU = sunFlat.x * side.x + sunFlat.y * side.z; // which side of a row the sun is on
    for (let k = -BUSH_ROWS; k < BUSH_ROWS; k++) {
      const rowU = (k + 0.5) * ROW;
      for (let v = 24; v > BUSH_V; v -= rng.range(0.62, 0.82) * (v < -70 ? 1.6 : 1)) {
        const u = rowU + rng.range(-0.1, 0.1);
        const [x, z] = toWorld(u, v);
        const y = terrain.heightAt(x, z);
        const near = v > -46;
        const size = rng.range(0.85, 1.12);
        const hue = rng.next();
        plants.mounds.push({ x, z, k: size * 1.25, yaw: rng.range(-0.5, 0.5), tint: rng.range(0.85, 1.1) });
        const list = near ? plants.near : plants.far;
        const count = near ? (v > -22 ? 66 : 40) : 15;
        for (let i = 0; i < count; i++) {
          const a = rng.range(0, Math.PI * 2);
          const r = Math.sqrt(rng.next());
          const du = Math.cos(a) * r * 0.46 * size;
          const dv = Math.sin(a) * r * 0.46 * size;
          const out = 0.55 * r;
          const lx = (side.x * Math.cos(a) + fwd.x * Math.sin(a)) * out;
          const lz = (side.z * Math.cos(a) + fwd.z * Math.sin(a)) * out;
          const lit = 0.72 + 0.5 * smoothstep(-0.5, 0.5, du * Math.sign(sunU || 1)); // the row's far side is in its own shade
          let c = mix3(c0, c1, rng.next() * 0.75);
          c = mix3(c, cPink, hue * 0.22);
          list.push({
            x: x + side.x * du + fwd.x * dv, y: y + 0.12 * (1 - r * r), z: z + side.z * du + fwd.z * dv, seed: rng.next(),
            lx, lz, h: size * rng.range(0.6, 0.84) * (1 - 0.18 * r), w: near ? 0.0165 : 0.04, c: c.map((q) => q * lit * rng.range(0.85, 1.12)),
          });
        }
      }
    }
    scene.add(plant(moundGeometry(rng, light, P), foliageMaterial(atmo, { shape: 'leaf', cells: 6 }), plants.mounds, terrain.heightAt, { rng }));
    for (const [spots, segments] of [[plants.near, 2], [plants.far, 1]]) {
      const stalks = createStalks({ atmo, spots, kind: 'lavender', foot: lin('#6c8a52'), sun: lin(P.sun, 2.7), sky: lin(P.fill, 0.95), segments, gust: [...gustAim, 0.16, 1.1], glow: 0.8 });
      scene.add(stalks.object);
      addUpdater(stalks.update);
    }

    // Poppies and grasses that have seeded themselves along the lane you walk.
    {
      const grass = [];
      for (let i = 0; i < 5200; i++) {
        const row = Math.floor(rng.range(-3, 4));
        const u = row * ROW + rng.range(-0.52, 0.52);
        const v = rng.range(-42, -16) + (rng.next() < 0.4 ? rng.range(-30, 12) : 0);
        const [x, z] = toWorld(u, v);
        if (noise.noise(x / 2.4 + ox, z / 2.4) < 0.12) continue;
        const a = rng.range(0, 6.283);
        grass.push({ x, y: terrain.heightAt(x, z) - 0.01, z, seed: rng.next(), lx: Math.cos(a) * 0.4, lz: Math.sin(a) * 0.4, h: rng.range(0.1, 0.3), w: 0.009, c: mix3(lin('#8a9a48'), lin('#c8b468'), rng.next()) });
      }
      const g = createStalks({ atmo, spots: grass, kind: 'grass', foot: lin('#3a4426'), sun: lin(P.sun, 2.2), sky: lin(P.fill, 0.8), segments: 2, gust: [...gustAim, 0.25, 1.1], facing: 0.5 });
      scene.add(g.object);
      addUpdater(g.update);
    }

    // The lone oak on the crest, a few more along the field edges, and lines of cypress by the tracks.
    const plain = () => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.006, speed: 0.6, key: 'lavender-tree' });
    const leaves = (key) =>
      foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(P.sun, 0.7), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.6, key }) });
    const oakLook = { rng, light: { ...light, sky: lin(P.fill, 0.8) }, bark: lin('#4a3a2e'), dark: lin('#1e2c16'), leaf: lin('#5e7a34'), tip: lin('#b4bc62'), translucency: 0.45 };
    const oak = leafyTree({ ...oakLook, cards: 3000, cardSize: 0.075, limbs: 8, puffs: 26, crown: { y: 0.6, r: 0.56, h: 0.36 }, fork: 0.24, trunk: 0.045, density: 7 });
    // the oaks along the field edges are always far away, so they make do with coarser crowns
    const farOak = leafyTree({ ...oakLook, cards: 260, cardSize: 0.2, limbs: 5, puffs: 9, puffSize: [0.12, 0.2], crown: { y: 0.6, r: 0.52, h: 0.34 }, fork: 0.22, trunk: 0.045, sides: 4, density: 6 });
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const oaks = scatterInstances({
      geometry: farOak,
      material: leaves('lavender-oaks'),
      spin: false,
      count: 70,
      rng,
      area: [-2600, 2600, -3200, 600],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        if (Math.abs(u) < 260 && v > crestV - 60) return false; // keep the main field open
        const nearEdge = Math.abs(((u + 95) % 190) + 190) % 190 < 10 || Math.abs((((v + 125) % 250) + 250) % 250) < 10;
        return nearEdge && rng.next() < 0.5;
      },
      minScale: 14,
      maxScale: 22,
      aspect: [1.1, 1.4],
      shade,
    });
    scene.add(oaks);
    const lone = new THREE.InstancedMesh(oak, leaves('lavender-oak'), 1);
    {
      const [x, z] = toWorld(oakU, crestV);
      lone.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(x, terrain.heightAt(x, z) - 0.5, z), new THREE.Quaternion(), new THREE.Vector3(34, 34, 34)));
      lone.setColorAt(0, new THREE.Color(1, 1, 1));
      lone.computeBoundingSphere();
    }
    scene.add(lone);

    const cypress = pineGeometry({
      rng,
      leafDark: lin('#16241a'),
      leafLight: lin('#3c5832'),
      trunk: lin('#2a2018'),
      light,
      layers: 10,
      segments: 7,
      slim: 0.42,
    });
    const cypressLine = [];
    const lineU = (rng.sign() * 236);
    for (let v = -40; v > crestV + 60; v -= rng.range(12, 16)) cypressLine.push([lineU + rng.range(-1, 1), v]);
    const cypresses = scatterInstances({
      geometry: cypress,
      material: plain(),
      count: cypressLine.length,
      rng,
      area: [0, 1, 0, 1],
      heightAt: terrain.heightAt,
      accept: () => true,
      minScale: 13,
      maxScale: 17,
      aspect: [0.8, 0.9],
      shade,
    });
    {
      const m = new THREE.Matrix4();
      cypressLine.forEach(([u, v], i) => {
        const [x, z] = toWorld(u, v);
        cypresses.getMatrixAt(i, m);
        const pos = new THREE.Vector3();
        const q = new THREE.Quaternion();
        const s = new THREE.Vector3();
        m.decompose(pos, q, s);
        pos.set(x, terrain.heightAt(x, z) - 0.4, z);
        m.compose(pos, q, s);
        cypresses.setMatrixAt(i, m);
      });
      cypresses.instanceMatrix.needsUpdate = true;
      cypresses.computeBoundingSphere();
    }
    scene.add(cypresses);

    // Warm pollen in the air and a few white butterflies.
    const pollen = createParticles({
      rng,
      count: 700,
      box: [90, 24, 90],
      color: [P.sun, 1.6],
      size: 0.09,
      velocity: [side.x * 0.4, 0.05, side.z * 0.4],
      sway: 1.0,
      twinkle: 0.6,
    });
    const butterflies = createFlutter({
      rng, atmo, shape: 'butterfly', count: 34, box: [26, 3.2, 26], size: 0.13, sway: 1.8,
      velocity: [side.x * 0.5, 0, side.z * 0.5],
      colors: [lin('#fff2dc'), lin('#ffd27a'), lin('#c8d4ff')], light: [1.15, 1.0, 0.95],
      center: (camera) => aimAt.copy(camera.position).setY(camera.position.y - 0.6),
    });
    const aimAt = new THREE.Vector3();
    scene.add(pollen.object, butterflies.object);
    addUpdater(pollen.update);
    addUpdater(butterflies.update);

    let smoothY = null;
    return {
      post: {
        exposure: 0.85,
        bloom: [0.35, 0.55, 1.4],
        godRays: { strength: 0.45, threshold: 2.6, tint: '#ffd6a0' },
        vignette: 0.4,
        grade: { contrast: 1.12, saturation: 1.18, lift: '#120a16' },
      },
      cameraAt(t, pos, target) {
        const v = -18 + Math.sin(t * 0.009) * 26;
        const u = Math.sin(t * 0.013) * 0.25;
        const [x, z] = toWorld(u, v);
        const y = terrain.heightAt(x, z) + 1.85;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.05;
        pos.set(x, smoothY, z);
        const aim = heading(look + Math.sin(t * 0.011) * 4);
        target.set(pos.x + aim.x * 500, pos.y + 4, pos.z + aim.z * 500);
      },
    };
  },
};
