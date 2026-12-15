import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { bakeLight, broadleafGeometry, paint, puff, scatterInstances, withSway } from '../natureKit.js';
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
          float shadow = mix(0.6, 1.0, smoothstep(-0.2, 0.9, -r * uSunSide));
          float tuft = smoothstep(0.55, 0.8, dsNoise(vec2(u * 1.7, v * 0.6))) * 0.6;
          vec3 lane = mix(uSoil, uGrass, tuft) * shadow;
          vec3 col = mix(lane, lav, cover);
          float fw = fwidth(u) / ${ROW.toFixed(2)};
          vec3 avg = mix(uSoil * 0.85, (uLav + uLavHi) * 0.45 * lush, 0.6);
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
          vec3 n = normalize(cross(dFdx(p), dFdy(p)));
          return mix(uTrack * 0.8, col, smoothstep(0.75, 0.9, abs(n.y)));
        }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= groundAlbedo(vLavWorld);');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-lavender-ground';
  return material;
}

// Fine vertical streaks of flower spikes painted over the purple parts of a bush, so its dome reads
// as a mass of little spikes rather than a smooth cushion. Fades out where it would shimmer.
function withFlowerTexture(material) {
  const prev = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBush;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBush = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBush;').replace(
      '#include <color_fragment>',
      /* glsl */ `#include <color_fragment>
      {
        vec2 q = vec2(vBush.x * 47.0 + vBush.z * 29.0, vBush.y * 7.0);
        vec2 q2 = vec2(vBush.z * 53.0 - vBush.x * 21.0, vBush.y * 9.0 + 3.0);
        float n = dsNoise(q) * 0.55 + dsNoise(q2) * 0.45;
        float sharp = 1.0 - smoothstep(0.4, 1.6, fwidth(q.x));
        float purple = smoothstep(1.2, 1.8, diffuseColor.b / (diffuseColor.g + 0.002));
        float fuzz = mix(1.0, 0.55 + 0.9 * n * n + 0.35 * smoothstep(0.72, 0.9, n), sharp * purple);
        diffuseColor.rgb *= fuzz;
      }`,
    );
  };
  material.customProgramCacheKey = () => `${key}-flowers`;
  return material;
}

// One lavender bush: a low cushion of grey-green leaves under a dome of flowers, with slim spikes
// standing out of it to break up the outline. `spikes` and `detail` trade looks for triangles.
function bushGeometry(rng, P, light, { spikes = 24, detail = 1 } = {}) {
  const parts = [];
  const prep = (g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    return out;
  };
  const deep = lin(P.lavDeep);
  const c0 = lin(P.lav);
  const c1 = lin(P.lavHi);
  const leaves = prep(puff(new THREE.Vector3(0, 0.05, 0), 0.4, 0.45, 0, 0.12));
  parts.push(paint(leaves, () => lin('#38452f')));
  // the haze of flower heads: deep violet low down, lavender on top, mottled so it never reads as smooth
  const flowers = prep(puff(new THREE.Vector3(0, 0.16, 0), 0.4, 0.62, detail, 0.2));
  parts.push(
    paint(flowers, (x, y, z) => {
      const h = Math.sin(x * 157.3 + y * 311.1 + z * 71.7) * 43758.5453;
      const j = h - Math.floor(h);
      const c = mix3(mix3(deep, c0, smoothstep(0.05, 0.3, y) * (0.6 + 0.4 * j)), c1, smoothstep(0.26, 0.4, y) * 0.4 * j);
      return c.map((k) => k * (0.88 + 0.18 * j));
    }),
  );
  // flower spikes standing out of the haze, near upright in the middle and leaning out at the edge
  for (let i = 0; i < spikes; i++) {
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * 0.4;
    const len = rng.range(0.11, 0.19);
    const g = new THREE.ConeGeometry(0.013, len, 3, 1, true);
    const base = 0.16 + 0.25 * Math.sqrt(Math.max(0, 1 - (r / 0.42) ** 2)) - 0.05;
    const tilt = (r / 0.4) * 0.55 + rng.range(-0.1, 0.1);
    g.translate(0, len / 2, 0);
    g.rotateZ(Math.cos(a) * -tilt);
    g.rotateX(Math.sin(a) * tilt);
    g.translate(Math.cos(a) * r, base, Math.sin(a) * r);
    const hi = rng.next();
    parts.push(paint(prep(g), (x, y) => mix3(mix3(deep, c0, 0.25 + 0.6 * smoothstep(base, base + len, y)), c1, smoothstep(base + len * 0.5, base + len, y) * 0.35 * hi)));
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.45 });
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
      uLav: { value: new THREE.Color(...lin(P.lav, 0.85)) },
      uLavHi: { value: new THREE.Color(...lin(P.lavHi, 0.85)) },
      uLavDeep: { value: new THREE.Color(...lin(P.lavDeep)) },
      uSoil: { value: new THREE.Color(...lin('#9a7450', 0.7)) },
      uGrass: { value: new THREE.Color(...lin('#6a7e3c', 0.6)) },
      uWheat: { value: new THREE.Color(...lin('#d1a75a', 0.75)) },
      uTrack: { value: new THREE.Color(...lin('#b49a78', 0.7)) },
    });
    scene.add(terrain.mesh);

    // Real 3D bushes, lined up exactly on the painted rows: fine ones around you, simpler ones further out.
    const bushMat = () =>
      withFlowerTexture(withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.035, speed: 1.3, height: 0.6, axis: [side.x, side.z], key: 'lavender' }));
    const rowYaw = (-look * Math.PI) / 180; // turns a bush's z axis to run along the rows
    const plantRows = (geometry, rows, v0, v1) => {
      const spots = [];
      for (let k = -rows; k < rows; k++) {
        const u = (k + 0.5) * ROW;
        for (let v = v0; v > v1; v -= rng.range(0.9, 1.2)) spots.push([u + rng.range(-0.1, 0.1), v]);
      }
      const mesh = new THREE.InstancedMesh(geometry, bushMat(), spots.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const s = new THREE.Vector3();
      const p = new THREE.Vector3();
      const c = new THREE.Color();
      spots.forEach(([u, v], i) => {
        const [x, z] = toWorld(u, v);
        const k = rng.range(1.3, 1.6);
        p.set(x, terrain.heightAt(x, z) - 0.05, z);
        // stretched along the row, so neighbours merge into one soft hedge
        e.set(rng.range(-0.05, 0.05), rowYaw + rng.range(-0.25, 0.25), rng.range(-0.05, 0.05));
        q.setFromEuler(e);
        s.set(k * rng.range(1.0, 1.1), k * rng.range(0.85, 1.05), k * rng.range(1.3, 1.5));
        m.compose(p, q, s);
        mesh.setMatrixAt(i, m);
        const b = rng.range(0.88, 1.1);
        mesh.setColorAt(i, c.setRGB(b, b * rng.range(0.96, 1.02), b));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      return mesh;
    };
    scene.add(plantRows(bushGeometry(rng, P, light, { spikes: 56, detail: 1 }), BUSH_ROWS, 26, -55));
    scene.add(plantRows(bushGeometry(rng, P, light, { spikes: 10, detail: 0 }), BUSH_ROWS, -55, BUSH_V));

    // The lone oak on the crest, a few more along the field edges, and lines of cypress by the tracks.
    const plain = () => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.006, speed: 0.6, key: 'lavender-tree' });
    const oak = broadleafGeometry({
      rng,
      light,
      bark: lin('#2c241c'),
      leafDark: lin('#22361a'),
      leafLight: lin('#6e8c3a'),
      leafTip: lin('#a8b860'),
      puffs: 20,
      spread: 0.52,
      crown: 0.58,
      translucency: 0.2,
    });
    // the oaks along the field edges are always far away, so they make do with coarser crowns
    const farOak = broadleafGeometry({
      rng,
      light,
      bark: lin('#2c241c'),
      leafDark: lin('#22361a'),
      leafLight: lin('#6e8c3a'),
      leafTip: lin('#a8b860'),
      puffs: 16,
      spread: 0.52,
      crown: 0.58,
      translucency: 0.2,
      detail: 0,
      limbSegments: 3,
    });
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const oaks = scatterInstances({
      geometry: farOak,
      material: plain(),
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
    const lone = new THREE.InstancedMesh(oak, plain(), 1);
    {
      const [x, z] = toWorld(oakU, crestV);
      lone.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(x, terrain.heightAt(x, z) - 0.5, z), new THREE.Quaternion(), new THREE.Vector3(30, 24, 30)));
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
    const butterflies = createParticles({
      rng,
      count: 40,
      box: [40, 6, 60],
      color: ['#fff6ea', 1.1],
      size: 0.14,
      velocity: [side.x * 0.6, 0, side.z * 0.6],
      sway: 2.5,
      additive: false,
      twinkle: 0.9,
    });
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
        grade: { contrast: 1.12, saturation: 1.15, lift: '#120a16' },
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
