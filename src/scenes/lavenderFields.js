import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { bakeLight, broadleafGeometry, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // honey gold
    zenith: '#4f78b4', horizon: '#ffcf8c', ground: '#2c2a30', sun: '#ffc27a', fogTint: '#f3dcc0',
    cloudLit: ['#ffd9a8', 1.3], cloudShade: '#76739a', lav: '#7a5cc0', lavHi: '#b79ae8',
  },
  {
    // peach and violet
    zenith: '#4a5fa6', horizon: '#ffb89a', ground: '#2c2634', sun: '#ffae80', fogTint: '#f1d0c8',
    cloudLit: ['#ffc4a8', 1.25], cloudShade: '#6f6294', lav: '#7656c4', lavHi: '#c4a0f0',
  },
  {
    // clear late afternoon
    zenith: '#3f78c0', horizon: '#ffe0a8', ground: '#2a2e30', sun: '#ffdca0', fogTint: '#eee4cc',
    cloudLit: ['#fff4e0', 1.3], cloudShade: '#8a8ca8', lav: '#8260c8', lavHi: '#b9a0ec',
  },
];

const ROW = 2.4; // metres between the centres of two rows of lavender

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
        uniform vec3 uSoil;
        uniform vec3 uGrass;
        uniform vec3 uWheat;
        uniform vec3 uTrack;

        vec3 lavenderRows(float u, float v, float lush) {
          float r = fract(u / ${ROW.toFixed(2)}) * 2.0 - 1.0;     // -1..1 across a row, 0 at its centre
          float wob = (dsNoise(vec2(u * 0.4, v * 0.9)) - 0.5) * 0.25;
          float cover = 1.0 - smoothstep(0.5, 0.78, abs(r + wob));
          float lit = 0.55 + 0.6 * clamp(r * uSunSide + 0.35, 0.0, 1.0);
          float bloom = dsNoise(vec2(u * 0.7, v * 0.35)) * 0.6 + dsNoise(vec2(u * 3.1, v * 2.7)) * 0.4;
          vec3 lav = mix(uLav, uLavHi, bloom * 0.8) * lit * lush;
          // soil lanes sit in the rows' shadow on the side away from the sun
          float shadow = mix(0.45, 1.0, smoothstep(-0.2, 0.9, -r * uSunSide));
          vec3 col = mix(uSoil * shadow, lav, cover);
          float fw = fwidth(u) / ${ROW.toFixed(2)};
          vec3 avg = mix(uSoil * 0.75, (uLav + uLavHi) * 0.42 * lush, 0.62);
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
          if (h < 0.34) quilt = lavenderRows(u, v, 0.9 + 0.2 * h);
          else if (h < 0.66) quilt = uWheat * (0.82 + 0.3 * grain);
          else quilt = uGrass * (0.8 + 0.4 * grain);
          float track = 1.0 - smoothstep(2.0, 3.5, min(cs.x * 0.5 - inCell.x, cs.y * 0.5 - inCell.y));
          quilt = mix(quilt, uTrack, track * 0.8);
          vec3 col = mix(quilt, lavenderRows(u, v, 1.0), inMain);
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

// One lavender bush: a grey-green cushion with purple spikes reaching up and out.
function bushGeometry(rng, P, light) {
  const parts = [];
  const prep = (g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    return out;
  };
  const dome = prep(puff(new THREE.Vector3(0, 0.12, 0), 0.42, 0.55, 0, 0.15));
  parts.push(paint(dome, (x, y) => (y > 0.12 ? lin('#5d6e4e') : lin('#3a4634'))));
  const spikes = 22;
  for (let i = 0; i < spikes; i++) {
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * 0.42;
    const len = rng.range(0.16, 0.26);
    const g = new THREE.ConeGeometry(0.035, len, 3, 1, true);
    const tipY = 0.32 + (1 - r / 0.42) * 0.28 + rng.range(-0.04, 0.06);
    g.rotateZ(Math.cos(a) * r * -0.9);
    g.rotateX(Math.sin(a) * r * 0.9);
    g.translate(Math.cos(a) * r * 1.25, tipY, Math.sin(a) * r * 1.25);
    const pg = prep(g);
    const hi = rng.next();
    paint(pg, (x, y) => {
      const t = smoothstep(tipY - len / 2, tipY + len / 2, y);
      const c0 = lin(P.lav);
      const c1 = lin(P.lavHi);
      const k = 0.3 + 0.7 * t * hi;
      return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
    });
    parts.push(pg);
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.3 });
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
    const sunDir = sunDirection(look + sunSideSign * rng.range(48, 70), rng.range(5, 9));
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
      glow: [1.3, 6, 45, 0.85],
      horizonGlow: 1.0,
      fog: { density: 0.00055, falloff: 0.004, base: 0, tint: [P.fogTint, 0.3], noise: [0.25, 0.003, 1.5, 0.6] },
      clouds: { cover: rng.range(0.35, 0.5), scale: 0.9, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.9, height: 0.22, wind: [0.0035, 0.001] },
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

    const light = { sunDir, sun: lin(P.sun, 2.4), sky: lin(P.zenith, 0.85), ground: lin(P.ground, 0.4) };
    const [cx, cz] = toWorld(0, -1700);
    const terrain = buildTerrain({
      atmo,
      size: 6400,
      segments: 460,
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
      uSoil: { value: new THREE.Color(...lin('#8a6e52', 0.6)) },
      uGrass: { value: new THREE.Color(...lin('#5f7a3a', 0.55)) },
      uWheat: { value: new THREE.Color(...lin('#d1a75a', 0.75)) },
      uTrack: { value: new THREE.Color(...lin('#b49a78', 0.7)) },
    });
    scene.add(terrain.mesh);

    // Real 3D bushes close to you, lined up exactly on the painted rows.
    const bush = bushGeometry(rng, P, light);
    const bushMat = withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.035, speed: 1.3, height: 0.6, axis: [side.x, side.z], key: 'lavender' });
    const spots = [];
    for (let k = -8; k < 8; k++) {
      const u = (k + 0.5) * ROW;
      for (let v = 28; v > -170; v -= rng.range(0.9, 1.3)) spots.push([u + rng.range(-0.12, 0.12), v]);
    }
    const bushes = new THREE.InstancedMesh(bush, bushMat, spots.length);
    {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const s = new THREE.Vector3();
      const p = new THREE.Vector3();
      const c = new THREE.Color();
      spots.forEach(([u, v], i) => {
        const [x, z] = toWorld(u, v);
        const k = rng.range(1.25, 1.6);
        p.set(x, terrain.heightAt(x, z) - 0.05, z);
        e.set(rng.range(-0.06, 0.06), rng.range(0, Math.PI * 2), rng.range(-0.06, 0.06));
        q.setFromEuler(e);
        s.set(k * rng.range(1.0, 1.15), k * rng.range(0.85, 1.05), k * rng.range(1.0, 1.15));
        m.compose(p, q, s);
        bushes.setMatrixAt(i, m);
        const b = rng.range(0.85, 1.1);
        bushes.setColorAt(i, c.setRGB(b, b * rng.range(0.96, 1.02), b));
      });
      bushes.instanceMatrix.needsUpdate = true;
      bushes.instanceColor.needsUpdate = true;
      bushes.computeBoundingSphere();
    }
    scene.add(bushes);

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
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const oaks = scatterInstances({
      geometry: oak,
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
        exposure: 0.95,
        bloom: [0.45, 0.6, 0.9],
        godRays: { strength: 0.5, threshold: 1.6, tint: '#ffd6a0' },
        vignette: 0.4,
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
