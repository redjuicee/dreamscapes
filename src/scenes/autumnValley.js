import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { broadleafGeometry, paint, puff, bakeLight, scatterInstances, withSway } from '../natureKit.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../atmosphere.js';
import { clamp, fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A quiet river valley at the height of autumn: maples, birches and dark spruces on the slopes,
// a still river mirroring them, morning mist on the water and leaves drifting down.

const PALETTES = [
  {
    // crisp gold morning
    zenith: '#3a6cb8', horizon: '#ffd7a0', ground: '#2a2620', sun: '#ffcf8a', fogTint: '#f2d6b0', fill: '#a6b4cc',
    cloudLit: ['#fff0d8', 1.3], cloudShade: '#8a8ca4', water: '#06100e', snow: 0.35,
    leaves: ['#c8321a', '#e86a1e', '#f2a72a', '#ffd24a'], sunEl: [7, 12], exposure: 0.9,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0c0a10', gain: '#fffaf0' },
  },
  {
    // rose and amber, the sun only just up
    zenith: '#34539e', horizon: '#ffb488', ground: '#2a2224', sun: '#ffaa6a', fogTint: '#eebfa4', fill: '#a49cc0',
    cloudLit: ['#ffcfaa', 1.35], cloudShade: '#76688e', water: '#08100f', snow: 0.5,
    leaves: ['#b8261c', '#d9541e', '#ee8a28', '#f6c040'], sunEl: [3.5, 6], exposure: 0.92,
    grade: { contrast: 1.12, saturation: 1.14, lift: '#120a14' },
  },
  {
    // soft, misty, after a cold night
    zenith: '#4a72aa', horizon: '#f2dcc0', ground: '#28282a', sun: '#ffdcaa', fogTint: '#e4dccc', fill: '#b0bccc',
    cloudLit: ['#ffffff', 1.2], cloudShade: '#9a9eb0', water: '#071012', snow: 0.0,
    leaves: ['#a82a20', '#d8662a', '#e8a034', '#f0cc5a'], sunEl: [9, 15], exposure: 0.88,
    grade: { contrast: 1.08, saturation: 1.08, lift: '#0a0c10' },
  },
];

// The river: a mirror at half resolution, slow ripples, and fallen leaves riding the current.
const RiverShader = {
  name: 'AutumnRiver',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uFlow: { value: new THREE.Vector2(0, -1) },
    uLeafA: { value: new THREE.Color() },
    uLeafB: { value: new THREE.Color() },
    uLeafC: { value: new THREE.Color() },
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
    uniform vec2 uFlow;
    uniform vec3 uLeafA;
    uniform vec3 uLeafB;
    uniform vec3 uLeafC;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    // One leaf at most per cell, carried along by the current and turning slowly.
    vec4 leafLayer(vec2 p, float scale, float seed, float density) {
      vec2 q = p * scale - uFlow * uTime * 0.35 * scale + seed;
      vec2 id = floor(q);
      vec2 f = fract(q);
      float h = dsHash12(id + seed);
      if (h > density) return vec4(0.0);
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) * 0.6 + 0.2;
      float a = h * 70.0 + uTime * 0.12 * (h - 0.5);
      vec2 d = f - o;
      d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d;
      // a pointed leaf: wide in the middle, sharp at both ends
      float w = 0.11 * (1.0 - pow(abs(d.y) / 0.16, 2.0));
      float m = (1.0 - smoothstep(w - 0.015, w, abs(d.x))) * step(abs(d.y), 0.16);
      float k = dsHash12(id + 1.3);
      vec3 c = k < 0.4 ? uLeafA : k < 0.75 ? uLeafB : uLeafC;
      return vec4(c * (0.8 + 0.3 * dsHash12(id + 5.9)), m);
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 drift = uFlow * uTime * 0.5;
      vec2 rip = vec2(dsNoise(p * 0.08 + drift * 0.08) - 0.5, dsNoise(p * 0.08 + vec2(4.0, 0.0) + drift * 0.08) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.35 + drift * 0.3) - 0.5, dsNoise(p * 0.35 + 7.0 + drift * 0.3) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.006 * exp(-dist / 260.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      float l = max(max(refl.r, refl.g), refl.b);
      float over = max(l - 2.0, 0.0);
      refl *= (1.0 + over * 0.15) / (1.0 + over);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.06 + 0.94 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.5, 0.9, fres) + color;

      // Leaves gather in slow eddies near the banks and in loose rafts mid-stream.
      float raft = smoothstep(0.35, 0.8, dsNoise(p * 0.02 - drift * 0.02 + 5.0));
      float density = 0.03 + 0.25 * raft;
      vec4 a = leafLayer(p, 0.9, 0.0, density);
      vec4 b = leafLayer(p, 1.4, 23.0, density * 0.8);
      vec4 leaf = a.a > b.a ? a : b;
      col = mix(col, leaf.rgb, leaf.a * exp(-dist / 110.0) * 0.95);

      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// Sheets of mist lying on the river and the meadows, thinning towards the slopes.
function riverMist({ atmo, heightAt, center, size, levels, opacity }) {
  const res = 160;
  const range = 40;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = center[0] - size / 2 + ((i + 0.5) / res) * size;
      const z = center[1] - size / 2 + ((j + 0.5) / res) * size;
      data[j * res + i] = Math.round(clamp((heightAt(x, z) + 4) / range, 0, 1) * 255);
    }
  }
  const ground = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  ground.magFilter = THREE.LinearFilter;
  ground.minFilter = THREE.LinearFilter;
  ground.needsUpdate = true;

  const geometry = new THREE.PlaneGeometry(size, size, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  const group = new THREE.Group();
  levels.forEach((y, k) => {
    const material = new THREE.ShaderMaterial({
      name: 'RiverMist',
      uniforms: {
        ...atmo.uniforms,
        uGroundMap: { value: ground },
        uArea: { value: new THREE.Vector4(center[0] - size / 2, center[1] - size / 2, size, range) },
        uOpacity: { value: opacity * (1 - k * 0.25) },
        uLayer: { value: k * 13.7 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vView;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          vec4 mv = viewMatrix * w;
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader:
        NOISE_GLSL +
        ATMO_GLSL +
        /* glsl */ `
        uniform sampler2D uGroundMap;
        uniform vec4 uArea;
        uniform float uOpacity;
        uniform float uLayer;
        varying vec3 vWorld;
        varying vec3 vView;
        void main() {
          vec2 uv = (vWorld.xz - uArea.xy) / uArea.z;
          float ground = texture2D(uGroundMap, uv).r * uArea.w - 4.0;
          float depth = smoothstep(0.0, 3.0, vWorld.y - ground) * (1.0 - smoothstep(2.0, 14.0, ground));
          vec2 p = vWorld.xz * vec2(0.008, 0.012) + uLayer;
          vec2 drift = vec2(0.02, 0.008) * uTime;
          float n = dsNoise(p + drift) * 0.6 + dsNoise(p * 2.6 - drift * 1.4) * 0.28 + dsNoise(p * 6.3 + drift) * 0.12;
          float a = smoothstep(0.3, 0.78, n) * depth * uOpacity;
          float dist = length(vView);
          a *= smoothstep(6.0, 40.0, dist) * (1.0 - smoothstep(900.0, 2000.0, dist));
          vec3 rd = (vWorld - cameraPosition) / dist;
          float sd = max(dot(rd, uSunDir), 0.0);
          vec3 col = atmoBase(normalize(vec3(rd.x, 0.04, rd.z)));
          col = mix(col, uFogTint.rgb * 1.1, 0.45) + uSunColor * (0.35 * pow(sd, 4.0) + 0.8 * pow(sd, 24.0));
          col *= 0.85 + 0.3 * n;
          col = atmoFog(col, vView);
          gl_FragColor = vec4(col, a);
        }`,
      transparent: true,
      depthWrite: false,
    });
    const sheet = new THREE.Mesh(geometry, material);
    sheet.position.set(center[0], y, center[1]);
    sheet.renderOrder = 5 + k;
    group.add(sheet);
  });
  const disposeGeometry = geometry.dispose.bind(geometry);
  geometry.dispose = () => {
    ground.dispose();
    disposeGeometry();
  };
  return group;
}

// The ground is painted per pixel: on the slopes, a canopy of individual crowns (each one red,
// orange, gold or dark evergreen, lit from the sun's side), and on the meadows, drifts of fallen
// leaves over the grass. Detail smaller than a pixel melts into its average colour.
function withAutumnGround(material, atmo, u) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aAlb;\nvarying vec4 vAlb;\nvarying vec3 vGroundW;')
      .replace('vAtmoView = mvPosition.xyz;', 'vAtmoView = mvPosition.xyz;\nvAlb = aAlb;\nvGroundW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <specularmap_pars_fragment>',
        /* glsl */ `#include <specularmap_pars_fragment>
        varying vec4 vAlb;
        varying vec3 vGroundW;
        uniform vec3 uLeaf0;
        uniform vec3 uLeaf1;
        uniform vec3 uLeaf2;
        uniform vec3 uLeaf3;
        uniform vec3 uEver;
        uniform float uSeed;

        vec3 crownColour(vec2 id) {
          float stand = dsNoise(id * 0.07 + uSeed);
          float h = dsHash12(id + uSeed);
          if (h < 0.12 + 0.4 * smoothstep(0.45, 0.8, stand)) return uEver;
          float k = fract(h * 7.31 + stand * 1.7);
          return k < 0.25 ? uLeaf0 : k < 0.55 ? uLeaf1 : k < 0.82 ? uLeaf2 : uLeaf3;
        }

        // x: shading of the crown under this pixel, yzw: its colour
        vec4 canopy(vec2 p) {
          float cell = 9.0;
          vec2 q = p / cell;
          vec2 i0 = floor(q);
          float best = 9.0;
          vec2 bestId = i0;
          vec2 bestD = vec2(0.0);
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 id = i0 + vec2(float(i), float(j));
              vec2 o = vec2(dsHash12(id + 1.7), dsHash12(id + 9.3)) * 0.8 + 0.1;
              vec2 d = (id + o - q);
              float r = length(d) / (0.55 + 0.25 * dsHash12(id + 4.4));
              if (r < best) { best = r; bestId = id; bestD = d; }
            }
          }
          float dome = sqrt(max(1.0 - best * best, 0.0));
          vec3 n = normalize(vec3(-bestD.x * 1.6, dome + 0.15, -bestD.y * 1.6));
          float lit = 0.62 + 0.62 * max(dot(n, normalize(uSunDir + vec3(0.0, 0.35, 0.0))), 0.0);
          float gap = smoothstep(1.05, 0.85, best);
          return vec4(mix(0.32, lit, gap), crownColour(bestId));
        }

        vec3 groundAlbedo() {
          vec3 alb = vAlb.rgb;
          float fw = max(fwidth(vGroundW.x), fwidth(vGroundW.z));
          // fallen leaves in drifts on the grass: two layers of little pointed leaves, each turned its own way
          float drift = dsNoise(vGroundW.xz * 0.12 + uSeed) * 0.6 + dsNoise(vGroundW.xz * 0.5) * 0.4;
          float cover = smoothstep(0.38, 0.72, drift) * (1.0 - vAlb.a);
          vec3 avgLeaf = (uLeaf0 + uLeaf1 + uLeaf2) / 3.0;
          float sharp = 1.0 - smoothstep(0.05, 0.16, fw);
          vec3 leaves = avgLeaf;
          if (sharp > 0.0 && cover > 0.0) {
            vec3 acc = vec3(0.0);
            float got = 0.0;
            for (int k = 0; k < 2; k++) {
              vec2 q = vGroundW.xz * (k == 0 ? 3.2 : 4.7) + float(k) * 17.0 + uSeed;
              vec2 id = floor(q);
              float h = dsHash12(id);
              vec2 f = fract(q) - 0.5 - (vec2(dsHash12(id + 7.3), dsHash12(id + 1.9)) - 0.5) * 0.3;
              float a = h * 40.0;
              f = mat2(cos(a), -sin(a), sin(a), cos(a)) * f;
              float w = 0.17 * (1.0 - pow(abs(f.y) / 0.32, 2.0));
              float m = (1.0 - smoothstep(w - 0.04, w, abs(f.x))) * step(abs(f.y), 0.32) * step(h, 0.5 + cover * 0.5);
              float hk = dsHash12(id + 2.2);
              vec3 c = hk < 0.33 ? uLeaf0 : hk < 0.66 ? uLeaf1 : uLeaf2;
              c *= 0.7 + 0.5 * dsHash12(id + 5.1);
              acc = mix(acc, c, m * (1.0 - got));
              got = max(got, m);
            }
            leaves = mix(avgLeaf, mix(alb * 0.75, acc, got), sharp);
          }
          alb = mix(alb, leaves * 1.05, cover * 0.85);
          // the forest canopy
          if (vAlb.a > 0.001) {
            vec4 c = canopy(vGroundW.xz);
            float detail = 1.0 - smoothstep(2.2, 5.5, fw);
            // far away, whole stands of one colour, mottled, in place of single crowns
            vec2 sp = vGroundW.xz * 0.011 + uSeed;
            float st = dsNoise(sp) * 0.65 + dsNoise(sp * 3.1) * 0.35;
            vec3 stand = st < 0.36 ? uEver : st < 0.5 ? uLeaf0 : st < 0.63 ? uLeaf1 : st < 0.76 ? uLeaf2 : uLeaf3;
            float mott = dsNoise(vGroundW.xz * 0.05 + uSeed) * 0.45 + dsNoise(vGroundW.xz * 0.16) * 0.35 + dsNoise(vGroundW.xz * 0.45) * 0.2;
            vec3 avg = stand * (0.3 + 0.75 * mott * mott);
            vec3 near3 = mix(c.yzw, stand, 0.25) * c.x;
            vec3 crowns = mix(avg, near3, detail);
            alb = mix(alb, crowns, vAlb.a);
          }
          return alb;
        }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= groundAlbedo();');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-autumn-ground';
  return material;
}

// A white birch about one unit tall: a slim pale trunk with dark marks and a loose golden crown.
function birchGeometry({ rng, light, leafDark, leafLight, detail = 1, puffs = 12 }) {
  const parts = [];
  const prep = (g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    return out;
  };
  const lean = rng.range(-0.05, 0.05);
  const trunk = new THREE.CylinderGeometry(0.014, 0.026, 0.9, 6, 6, true);
  trunk.translate(lean * 0.5, 0.43, 0);
  parts.push(
    paint(prep(trunk), (x, y, z) => {
      const h = Math.sin(y * 91.7 + Math.atan2(z, x) * 1.3) * 43758.5453;
      const mark = h - Math.floor(h) > 0.82 ? 0.25 : 1;
      return lin('#e8e2d6', 0.9 * mark);
    }),
  );
  for (let i = 0; i < puffs; i++) {
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * 0.17;
    const y = rng.range(0.45, 0.92);
    const c = new THREE.Vector3(lean * y + Math.cos(a) * r, y, Math.sin(a) * r);
    const rad = rng.range(0.08, 0.13) * (1.1 - (y - 0.45) * 0.6);
    const g = prep(puff(c, rad, rng.range(0.7, 0.95), detail, 0.18));
    const tint = rng.range(-0.1, 0.1);
    paint(g, (x, yy, z, nx, ny) => {
      let col = mix3(leafDark, leafLight, smoothstep(-0.8, 0.8, (yy - c.y) / rad) * 0.8 + 0.2);
      if (ny < -0.4) col = mix3(col, leafDark, 0.5);
      const h = Math.sin(x * 127.1 + yy * 311.7 + z * 74.7) * 43758.5453;
      const j = 1 + 0.18 * ((h - Math.floor(h)) * 2 - 1);
      return [col[0] * j * (1 + tint), col[1] * j * (1 + tint * 0.7), col[2] * j];
    });
    parts.push(g);
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.45 });
}

// A mossy boulder, about one unit across.
function rockGeometry(light) {
  const out = puff(new THREE.Vector3(0, 0.2, 0), 0.5, 0.6, 1, 0.22);
  out.deleteAttribute('uv');
  paint(out, (x, y, z, nx, ny) => {
    const h = Math.sin(x * 57.1 + y * 131.7 + z * 34.7) * 43758.5453;
    const j = 0.85 + 0.3 * (h - Math.floor(h));
    const moss = smoothstep(0.4, 0.9, ny);
    return mix3(lin('#7a766e', j), lin('#5a6a34', j), moss * 0.7);
  });
  return bakeLight(out, light, { translucency: 0 });
}

export default {
  id: 'autumn-valley',
  title: 'Autumn Valley',
  subtitle: 'A still river through maples and birches at the height of autumn',
  swatch: ['#e0662a', '#f6c45a'],
  seed: 1021,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-180, 180);
    const sunSide = rng.sign();
    // The sun stands low over one shoulder of the valley ahead, so the slopes facing you are
    // backlit and the leaves glow.
    const sunDir = sunDirection(look + sunSide * rng.range(28, 46), rng.range(P.sunEl[0], P.sunEl[1]));
    const ox = rng.range(0, 1000);
    const fwd = heading(look + 180); // v grows back towards you: everything ahead has negative v
    const side = heading(look + 90);
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.8, 8, 30, 0.8],
      horizonGlow: 0.9,
      fog: { density: 0.0007, falloff: 0.012, base: 0, tint: [P.fogTint, 0.35], noise: [0.35, 0.004, 1.2, 0.5] },
      clouds: { cover: rng.range(0.22, 0.4), scale: 0.85, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.8, height: 0.22, wind: [0.003, 0.0012] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // The river winds away from you down the middle of the valley; the slopes follow its bends.
    const ph1 = rng.range(0, 6.28);
    const ph2 = rng.range(0, 6.28);
    const bendA = rng.range(38, 62);
    // Near you the river runs almost straight away from you, so you can always see down it; its
    // bends grow further off.
    const bendGrow = (v) => 0.15 + 0.85 * smoothstep(-60, -520, v);
    const riverRaw = (v) => (bendA * Math.sin(v / 240 + ph1) + 22 * Math.sin(v / 97 + ph2)) * bendGrow(v);
    const riverShift = riverRaw(0);
    const riverU = (v) => riverRaw(v) - riverShift;
    const riverW = (v) => 34 * (1 + 0.22 * fbm2(noise, v / 260 + ox, 3.3, 2)) * (1 + smoothstep(-300, -2500, v) * 0.5);
    const wallH = rng.range(220, 320);

    const H = (x, z) => {
      const [u, v] = toLocal(x, z);
      const w = riverW(v);
      const d = Math.abs(u - riverU(v));
      const half = w * 0.5;
      // river bed and banks
      let h = -2.6 + 2.6 * smoothstep(half * 0.25, half, d);
      const bank = smoothstep(half, half + 12, d);
      h += bank * (1.3 + 0.7 * fbm2(noise, x / 50 + ox, z / 50, 3));
      // meadows on the valley floor, then the slopes
      const meadow = 70 + 60 * (fbm2(noise, v / 400 + ox, 7.7, 2) * 0.5 + 0.5);
      const rise = smoothstep(meadow, meadow + 520, d);
      h += Math.pow(rise, 1.25) * wallH * (0.6 + 0.4 * (fbm2(noise, x / 700 + ox, z / 700, 4) * 0.5 + 0.5));
      h += rise * 70 * ridged2(noise, x / 600 + ox, z / 600, 5);
      h += bank * 4 * fbm2(noise, x / 160, z / 160 + ox, 3) * (1 - rise);
      // the head of the valley: blue mountains, high enough to hold early snow
      h += 900 * smoothstep(-1700, -4600, v) * (0.35 + 0.65 * ridged2(noise, u / 1600 + ox, v / 1600, 6));
      return h;
    };

    const L = P.leaves.map((c) => lin(c));
    const evergreen = lin('#1c3020');
    const light = { sunDir, sun: lin(P.sun, 2.7), sky: lin(P.fill, 0.62), ground: lin(P.ground, 0.5) };

    // The ground's colour under the canopy: wet stones at the water, grass on the meadows, grey
    // rock on the crags and snow up high. `forestAt` says how much of it the canopy covers.
    const albedo = (x, z, h, nx, ny) => {
      const [u, v] = toLocal(x, z);
      const d = Math.abs(u - riverU(v));
      const half = riverW(v) * 0.5;
      const n1 = fbm2(noise, x / 110 + ox, z / 110, 4) * 0.5 + 0.5;
      const n2 = fbm2(noise, x / 28, z / 28 + ox, 3) * 0.5 + 0.5;
      let col = mix3(lin('#6e7036'), lin('#a07c3a'), n2 * 0.7 + n1 * 0.3);
      col = mix3(lin('#4c463c'), col, smoothstep(half - 1, half + 4, d)); // wet stones at the waterline
      const rock = mix3(lin('#6e6a66'), lin('#8a8c94'), n2);
      col = mix3(col, rock, clamp(smoothstep(0.5, 0.32, ny) + smoothstep(560, 820, h) * 0.8, 0, 1));
      if (P.snow > 0) col = mix3(col, lin('#f4f2ee', 1.1), smoothstep(980, 1180, h + n1 * 160) * smoothstep(0.45, 0.75, ny) * (0.6 + P.snow));
      return col;
    };
    const forestAt = (x, z, h, ny) => {
      const n = fbm2(noise, x / 160 + ox, z / 160 - ox, 3) * 0.5 + 0.5;
      return smoothstep(3 + n * 14, 16 + n * 30, h) * (1 - smoothstep(560 + n * 120, 720 + n * 120, h)) * smoothstep(0.32, 0.52, ny);
    };

    // Two layers of terrain: a fine one for the river and its banks, and a coarse one for the
    // valley walls and mountains, sunk out of sight wherever the fine one covers it.
    const [ncx, ncz] = toWorld(0, -560);
    const NEAR = { size: 1500, center: [ncx, ncz] };
    const inside = (x, z) => Math.min(NEAR.size / 2 - Math.abs(x - NEAR.center[0]), NEAR.size / 2 - Math.abs(z - NEAR.center[1]));
    const [fcx, fcz] = toWorld(0, -2600);
    const common = {
      atmo,
      albedo: () => [1, 1, 1],
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 7,
      aoStrength: 0.02,
    };
    const far = buildTerrain({ ...common, size: 9000, segments: 330, center: [fcx, fcz], height: (x, z) => H(x, z) - smoothstep(0, 60, inside(x, z)) * 30, shadowReach: 0.35, aoRadius: 4 });
    const near = buildTerrain({ ...common, size: NEAR.size, segments: 300, center: NEAR.center, height: H, shadowReach: 0.6, aoRadius: 6 });
    const groundUniforms = {
      uLeaf0: { value: new THREE.Color(...L[0]) },
      uLeaf1: { value: new THREE.Color(...L[1]) },
      uLeaf2: { value: new THREE.Color(...L[2]) },
      uLeaf3: { value: new THREE.Color(...L[3]) },
      uEver: { value: new THREE.Color(...evergreen) },
      uSeed: { value: rng.range(0, 100) },
    };
    for (const t of [far, near]) {
      const pos = t.mesh.geometry.attributes.position;
      const alb = new Float32Array(pos.count * 4);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const h = pos.getY(i);
        const ny = t.normalAt(x, z)[1];
        alb.set([...albedo(x, z, h, 0, ny), forestAt(x, z, h, ny)], i * 4);
      }
      t.mesh.geometry.setAttribute('aAlb', new THREE.BufferAttribute(alb, 4));
      t.mesh.material.dispose();
      t.mesh.material = withAutumnGround(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, groundUniforms);
    }
    scene.add(far.mesh, near.mesh);
    const groundAt = (x, z) => (inside(x, z) > 4 ? near.heightAt(x, z) : far.heightAt(x, z));
    const shadowAt = (x, z) => (inside(x, z) > 4 ? near.shadowAt(x, z) : far.shadowAt(x, z));
    const shade = (x, z) => 0.5 + 0.5 * shadowAt(x, z);

    // Trees: hero trees on the near banks, a forest of simpler ones over the slopes.
    const sway = (k) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.7, key: `autumn-${k}` });
    const maple = (detail, puffs, a, b, tip) =>
      broadleafGeometry({ rng, light, bark: lin('#2a2018'), leafDark: mix3(a, [0, 0, 0], 0.45), leafLight: b, leafTip: tip, puffs, spread: 0.46, crown: 0.62, translucency: 0.42, detail, speckle: 0.2, limbSegments: detail ? 5 : 3 });
    const kinds = [
      { near: maple(1, 18, L[0], L[1], L[2]), far: maple(0, 7, L[0], L[1], L[2]), weight: 0.3, scale: [14, 20] },
      { near: maple(1, 18, L[1], L[2], L[3]), far: maple(0, 7, L[1], L[2], L[3]), weight: 0.3, scale: [14, 20] },
      { near: birchGeometry({ rng, light, leafDark: mix3(L[2], [0, 0, 0], 0.4), leafLight: L[3], detail: 1, puffs: 14 }), far: birchGeometry({ rng, light, leafDark: mix3(L[2], [0, 0, 0], 0.4), leafLight: L[3], detail: 0, puffs: 6 }), weight: 0.2, scale: [16, 22] },
      {
        near: pineGeometry({ rng, leafDark: lin('#0e1a12'), leafLight: lin('#2c4a2c'), trunk: lin('#2a2018'), light, layers: 8, segments: 7, slim: 0.6 }),
        far: pineGeometry({ rng, leafDark: lin('#0e1a12'), leafLight: lin('#2c4a2c'), trunk: lin('#2a2018'), light, layers: 4, segments: 5, slim: 0.6 }),
        weight: 0.2,
        scale: [18, 28],
      },
    ];

    const camSide = rng.sign();
    const nearOk = (x, z) => {
      const [u, v] = toLocal(x, z);
      if (v > 40 || v < -380) return false;
      const d = Math.abs(u - riverU(v));
      const half = riverW(v) * 0.5;
      if (d < half + 5) return false;
      // keep a clear view down the river from where you stand
      if (v > -120 && Math.abs(u - camSide * (half + 6)) < 14 && (u - riverU(v)) * camSide > 0) return false;
      const grove = smoothstep(0.42, 0.62, fbm2(noise, x / 90 + ox, z / 90, 3) * 0.5 + 0.5);
      return rng.next() < 0.12 + grove * 0.75;
    };
    const farOk = (x, z) => {
      const [u, v] = toLocal(x, z);
      if (v < -1500 || v > 400) return false;
      const d = Math.abs(u - riverU(v));
      if (d < riverW(v) * 0.5 + 6) return false;
      if (v > -380 && v < 40 && d < 260) return false; // the near trees cover this
      const h = groundAt(x, z);
      const ny = (inside(x, z) > 4 ? near : far).normalAt(x, z)[1];
      const f = forestAt(x, z, h, ny);
      // thickest where the canopy starts, so the trees give the forest its edge
      return rng.next() < 0.08 + f * (0.25 + 0.6 * smoothstep(80, 10, h));
    };

    const [ax0, az0] = toWorld(-1400, 400);
    const [ax1, az1] = toWorld(1400, -1500);
    const [bx0, bz0] = toWorld(-320, 40);
    const [bx1, bz1] = toWorld(320, -380);
    const box = (a, b, c, d) => [Math.min(a, c), Math.max(a, c), Math.min(b, d), Math.max(b, d)];
    for (const [i, k] of kinds.entries()) {
      scene.add(
        scatterInstances({
          geometry: k.near,
          material: sway(`n${i}`),
          count: Math.round(210 * k.weight),
          rng,
          area: box(bx0, bz0, bx1, bz1),
          heightAt: groundAt,
          accept: nearOk,
          minScale: k.scale[0],
          maxScale: k.scale[1],
          spin: true,
          tilt: 0.04,
          sink: 0.02,
          shade,
          aspect: [0.85, 1.1],
        }),
        scatterInstances({
          geometry: k.far,
          material: sway(`f${i}`),
          count: Math.round(1150 * k.weight),
          rng,
          area: box(ax0, az0, ax1, az1),
          heightAt: groundAt,
          accept: farOk,
          minScale: k.scale[0] * 1.05,
          maxScale: k.scale[1] * 1.15,
          spin: true,
          tilt: 0.06,
          sink: 0.03,
          shade,
          aspect: [0.9, 1.15],
        }),
      );
    }

    // Boulders along the waterline.
    const rocks = scatterInstances({
      geometry: rockGeometry(light),
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 90,
      rng,
      area: box(bx0, bz0, bx1, bz1),
      heightAt: (x, z) => Math.max(groundAt(x, z), -0.6),
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        const d = Math.abs(u - riverU(v));
        const half = riverW(v) * 0.5;
        if (v > -50 && (u - riverU(v)) * camSide > 0) return false; // not right under your feet
        return d > half - 4 && d < half + 3 && v < 20;
      },
      minScale: 0.8,
      maxScale: 2.6,
      tilt: 0.3,
      sink: 0.2,
      shade,
      aspect: [1.0, 1.5],
    });
    scene.add(rocks);

    // The river surface.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(5200, 5200), {
      shader: RiverShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 0,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.water));
    water.material.uniforms.uFlow.value = new THREE.Vector2(-fwd.x, -fwd.z);
    const leafLit = (c) => new THREE.Color(...c.map((k, j) => k * (light.sun[j] * 0.35 + light.sky[j] * 0.9)));
    water.material.uniforms.uLeafA.value = leafLit(L[0]);
    water.material.uniforms.uLeafB.value = leafLit(L[1]);
    water.material.uniforms.uLeafC.value = leafLit(L[2]);
    const [wx, wz] = toWorld(0, -2200);
    water.rotation.x = -Math.PI / 2;
    water.position.set(wx, 0, wz);
    scene.add(water);

    // Mist lying on the water and the meadows.
    scene.add(riverMist({ atmo, heightAt: groundAt, center: [ncx, ncz], size: NEAR.size, levels: [1.2, 3.5, 7], opacity: P.snow > 0.4 ? 0.55 : 0.45 }));

    // Leaves drifting down, and a few catching the sun.
    const wind = heading(look + sunSide * 90 + rng.range(-30, 30));
    const leafColor = (c, k) => {
      const m = mix3(c, lin(P.sun), 0.2);
      return [new THREE.Color(m[0], m[1], m[2]), k];
    };
    const leavesNear = createParticles({
      rng,
      count: 140,
      box: [44, 20, 44],
      color: leafColor(L[1], 0.9),
      size: 0.13,
      velocity: [wind.x * 0.7, -0.55, wind.z * 0.7],
      sway: 1.6,
      additive: false,
      opacity: 0.95,
      twinkle: 0.5,
    });
    const leavesFar = createParticles({
      rng,
      count: 420,
      box: [140, 40, 140],
      color: leafColor(L[2], 1.0),
      size: 0.17,
      velocity: [wind.x * 1.1, -0.7, wind.z * 1.1],
      sway: 2.4,
      additive: false,
      opacity: 0.85,
      twinkle: 0.6,
    });
    const motes = createParticles({
      rng,
      count: 380,
      box: [70, 20, 70],
      color: [P.sun, 1.4],
      size: 0.05,
      velocity: [wind.x * 0.2, 0.03, wind.z * 0.2],
      sway: 0.8,
      twinkle: 0.8,
    });
    scene.add(leavesNear.object, leavesFar.object, motes.object);
    addUpdater(leavesNear.update);
    addUpdater(leavesFar.update);
    addUpdater(motes.update);

    let smoothY = null;
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.32, 0.55, 1.4],
        godRays: { strength: 0.4, threshold: 2.4, tint: '#ffdcae' },
        vignette: 0.38,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        // a slow walk along the bank
        const v = -6 + Math.sin(t * 0.008) * 22;
        const u = riverU(v) + camSide * (riverW(v) * 0.5 + 1.2 + Math.sin(t * 0.011) * 0.8);
        const [x, z] = toWorld(u, v);
        const y = Math.max(groundAt(x, z), 0) + 1.6;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.05;
        pos.set(x, smoothY, z);
        // look down the river, a little across it
        const ahead = v - 300;
        const [tx, tz] = toWorld(riverU(ahead) - camSide * 4 + Math.sin(t * 0.012) * 12, ahead);
        target.set(tx, smoothY + 24, tz);
      },
    };
  },
};
