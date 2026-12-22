import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { ROCK_DETAIL, boulder, createStalks, foliageMaterial, leafyShrub, leafyTree, plant, withSurface } from '../flora.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { limb, paint, bakeLight, scatterInstances, withSway } from '../natureKit.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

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

// The ground is painted per pixel: on the slopes, stands of red, orange, gold and dark evergreen
// under the trees, and on the meadows, drifts of fallen leaves over the grass. Detail smaller than a pixel melts into its average colour.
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

        vec3 groundAlbedo() {
          vec3 alb = vAlb.rgb;
          float fw = max(fwidth(vGroundW.x), fwidth(vGroundW.z));
          // fallen leaves in drifts on the grass: little pointed leaves, each turned its own way
          float drift = dsNoise(vGroundW.xz * 0.12 + uSeed) * 0.6 + dsNoise(vGroundW.xz * 0.5) * 0.4;
          float cover = smoothstep(0.38, 0.72, drift) * (1.0 - vAlb.a);
          vec3 avgLeaf = (uLeaf0 + uLeaf1 + uLeaf2) / 3.0;
          float sharp = 1.0 - smoothstep(0.05, 0.16, fw);
          vec3 leaves = avgLeaf;
          if (sharp > 0.0 && cover > 0.0) {
            vec3 acc = vec3(0.0);
            float got = 0.0;
            {
              vec2 q = vGroundW.xz * 3.8 + uSeed;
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
              acc = c;
              got = m;
            }
            leaves = mix(avgLeaf, mix(alb * 0.75, acc, got), sharp);
          }
          alb = mix(alb, leaves * 1.05, cover * 0.85);
          // the crags at the head of the valley: tilted beds and dark cracks
          float high = smoothstep(230.0, 420.0, vGroundW.y) * (1.0 - vAlb.a);
          if (high > 0.0) {
            vec3 r = vGroundW * 0.021;
            float beds = dsNoise(vec2(r.y * 2.3 + dsNoise3(r * 0.6) * 4.0, dot(r.xz, vec2(0.35, 0.25))));
            float clefts = smoothstep(0.24, 0.52, dsNoise3(r * vec3(2.4, 0.7, 2.4) + 5.0));
            alb *= mix(1.0, (0.6 + 0.7 * beds) * mix(0.5, 1.1, clefts) * (0.8 + 0.4 * dsNoise3(r * 6.0)), high);
          }
          // the forest floor and the canopy far off: whole stands of one colour, mottled. The trees
          // themselves stand on top of it.
          if (vAlb.a > 0.001) {
            vec2 sp = vGroundW.xz * 0.011 + uSeed;
            float st = dsNoise(sp) * 0.65 + dsNoise(sp * 3.1) * 0.35;
            vec3 stand = st < 0.36 ? uEver : st < 0.5 ? uLeaf0 : st < 0.63 ? uLeaf1 : st < 0.76 ? uLeaf2 : uLeaf3;
            // (3D noise, so that nothing smears down the steep slopes)
            float lump = dsNoise3(vGroundW * vec3(0.2, 0.3, 0.2));
            float fine = 1.0 - smoothstep(1.5, 5.0, fw);
            float leafy = fine > 0.0 ? dsNoise3(vGroundW * 0.75 + 4.0) : 0.5;
            vec3 crowns = mix(stand, st < 0.55 ? uLeaf1 : uLeaf3, lump * 0.5) * mix(0.42, 0.12 + 1.0 * lump * lump * (0.6 + 0.8 * leafy), fine);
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

// A birch about one unit tall: a slim white trunk and a tall, narrow crown made of small pointed
// sprays, spread through a handful of clouds of foliage and lit as part of them.
function birchGeometry({ rng, light, dark, mid, tip, clouds = 14, sprays = 500, spraySize = [0.026, 0.044], limbSegments = 5 }) {
  const parts = [];
  const prep = (g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    return out;
  };
  const lean = [rng.range(-0.05, 0.05), rng.range(-0.05, 0.05)];
  const barkAt = (x, y, z) => {
    const h = Math.sin(Math.floor(y * 70) * 91.7 + Math.floor(Math.atan2(z, x) * 1.3) * 17.1) * 43758.5453;
    return lin('#e8e2d6', h - Math.floor(h) > 0.8 ? 0.22 : 0.9);
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const wood = (a, b, r0, r1, seg = limbSegments) => parts.push(paint(prep(limb(a, b, r0, r1, seg)), barkAt));

  const blobs = [];
  const top = V(lean[0], 0.93, lean[1]);
  wood(V(0, -0.04, 0), V(lean[0] * 0.5, 0.5, lean[1] * 0.5), 0.021, 0.014, limbSegments + 1);
  wood(V(lean[0] * 0.5, 0.5, lean[1] * 0.5), top, 0.014, 0.004);
  for (let i = 0; i < clouds; i++) {
    const y = lerp(0.36, 0.94, (i + rng.next()) / clouds);
    const reach = 0.17 * Math.sin(Math.PI * Math.min(1, (y - 0.24) / 0.76)) + 0.03;
    const a = i * 2.4 + rng.range(-0.4, 0.4);
    const c = V(lean[0] * y + Math.cos(a) * reach, y - 0.02, lean[1] * y + Math.sin(a) * reach);
    if (i % 2 === 0) wood(V(lean[0] * y, y - 0.09, lean[1] * y), c, 0.007, 0.003, 3);
    blobs.push([c, rng.range(0.07, 0.115), 0.85]);
  }

  const shadeOf = (local, tint) => {
    let c = mix3(dark, mid, smoothstep(-0.85, 0.45, local));
    c = mix3(c, tip, smoothstep(0.25, 1.0, local) * 0.55);
    return c.map((k, n) => k * (1 + tint * (1 - n * 0.3)));
  };
  const position = [];
  const normal = [];
  const color = [];
  const n = V(0, 0, 0);
  const t1 = V(0, 0, 0);
  const t2 = V(0, 0, 0);
  const p = V(0, 0, 0);
  const volume = blobs.reduce((sum, b) => sum + b[1] * b[1], 0);
  for (const [c, rad, squash] of blobs) {
    const count = Math.round((sprays * rad * rad) / volume);
    const cloudTint = rng.range(-0.14, 0.14);
    for (let i = 0; i < count; i++) {
      n.set(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
      if (n.lengthSq() < 1e-4) n.set(0, 1, 0);
      n.normalize();
      const depth = 0.62 + 0.5 * Math.pow(rng.next(), 0.7);
      p.set(c.x + n.x * rad * depth, c.y + n.y * rad * depth * squash, c.z + n.z * rad * depth);
      // sprays lie loosely along the surface of the cloud, tilted every which way
      t1.set(rng.range(-1, 1), rng.range(-1, 0.6), rng.range(-1, 1)).addScaledVector(n, -0.35 * rng.next());
      if (t1.lengthSq() < 1e-4) t1.set(1, 0, 0);
      t1.normalize();
      t2.crossVectors(n, t1);
      if (t2.lengthSq() < 1e-4) t2.set(0, 0, 1);
      t2.normalize();
      const s = rng.range(spraySize[0], spraySize[1]);
      const w = s * rng.range(0.5, 0.72);
      const local = n.y * depth;
      const col = shadeOf(local, cloudTint + rng.range(-0.22, 0.22)).map((k) => k * (0.5 + 0.55 * depth));
      const A = [p.x - t1.x * s, p.y - t1.y * s, p.z - t1.z * s];
      const B = [p.x + t2.x * w, p.y + t2.y * w, p.z + t2.z * w];
      const C = [p.x + t1.x * s, p.y + t1.y * s, p.z + t1.z * s];
      const D = [p.x - t2.x * w, p.y - t2.y * w, p.z - t2.z * w];
      position.push(...A, ...B, ...C, ...A, ...C, ...D);
      for (let k = 0; k < 6; k++) {
        normal.push(n.x, n.y, n.z);
        color.push(...col);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  parts.push(g);
  const geometry = mergeGeometries(parts);
  parts.forEach((x) => x.dispose());
  return bakeLight(geometry, light, { translucency: 0.5 });
}

// A spruce about one unit tall, built from drooping boughs in whorls round the trunk.
function spruceGeometry({ rng, light, bark, dark, tip, whorls = 15 }) {
  const position = [];
  const normal = [];
  const color = [];
  const put = (v, n, c) => {
    position.push(...v);
    normal.push(...n);
    color.push(...c);
  };
  for (let i = 0; i < whorls; i++) {
    const t = i / (whorls - 1);
    const y = lerp(0.12, 0.95, t);
    const reach = lerp(0.2, 0.022, Math.pow(t, 0.85));
    const count = Math.round(lerp(11, 5, t));
    for (let k = 0; k < count; k++) {
      const a = ((k + (i % 2) * 0.5 + rng.range(-0.25, 0.25)) / count) * Math.PI * 2;
      const c = Math.cos(a);
      const d = Math.sin(a);
      const len = reach * rng.range(0.78, 1.18);
      const w = Math.max(0.012, len * 0.34);
      const sag = len * rng.range(0.32, 0.5);
      const y0 = y + rng.range(-0.012, 0.012);
      const at = (f, s, lift) => [c * len * f - d * w * s, y0 - sag * f * f + lift, d * len * f + c * w * s];
      const ridge = [at(0, 0, 0.03), at(0.62, 0, 0.022), at(1, 0, 0)];
      const n = [c * 0.55, 0.8, d * 0.55];
      const inner = dark.map((v) => v * 0.45);
      const j = rng.range(0.8, 1.2);
      const outC = mix3(dark, tip, 0.75).map((v) => v * j);
      const midC = mix3(dark, tip, 0.25).map((v) => v * j);
      for (const s of [-1, 1]) {
        const e = at(0.6, s, -0.012);
        const nn = [n[0] - d * s * 0.5, n[1], n[2] + c * s * 0.5];
        put(ridge[0], nn, inner); put(e, nn, outC); put(ridge[1], nn, midC);
        put(ridge[1], nn, midC); put(e, nn, outC); put(ridge[2], nn, outC);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  const trunk = limb(new THREE.Vector3(0, -0.04, 0), new THREE.Vector3(0, 0.98, 0), 0.02, 0.003, 5).toNonIndexed();
  trunk.deleteAttribute('uv');
  paint(trunk, () => bark);
  const out = mergeGeometries([g, trunk]);
  g.dispose();
  trunk.dispose();
  return bakeLight(out, light, { translucency: 0.3 });
}

// One fallen leaf lying a little curled, about one unit across.
function fallenLeafGeometry() {
  // five lobes and a stalk, like a maple's
  const rim = [];
  const lobes = [[-2.35, 0.34], [-1.3, 0.5], [0, 0.62], [1.3, 0.5], [2.35, 0.34]];
  lobes.forEach(([a, r], i) => {
    rim.push([a, r]);
    if (i < 4) rim.push([(a + lobes[i + 1][0]) / 2, 0.24]);
  });
  rim.push([Math.PI, 0.16]);
  const pts = rim.map(([a, r]) => [Math.sin(a) * r, r * r * 0.5 + 0.02, Math.cos(a) * r]);
  const position = [];
  const color = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    position.push(0, 0, 0, ...a, ...b);
    const k = i % 2 ? 1.08 : 0.92;
    color.push(0.7, 0.7, 0.7, k, k, k, k, k, k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  return g;
}

// A tuft of dry meadow grass about one unit tall.
function grassTuft(rng, light, base, tip) {
  const position = [];
  const normal = [];
  const color = [];
  for (let i = 0; i < 16; i++) {
    const a = rng.range(0, Math.PI * 2);
    const o = [rng.range(-0.16, 0.16), rng.range(-0.16, 0.16)];
    const h = rng.range(0.5, 1);
    const out = rng.range(0.1, 0.5) * h;
    const w = rng.range(0.012, 0.024);
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    const at = (t, s) => [o[0] + cx * out * t * t - cz * w * s * (1 - t * 0.9), h * t, o[1] + cz * out * t * t + cx * w * s * (1 - t * 0.9)];
    const rows = [0, 0.5, 1];
    for (let k = 0; k < 2; k++) {
      const q = [at(rows[k], -1), at(rows[k], 1), at(rows[k + 1], 1), at(rows[k + 1], -1)];
      for (const v of [0, 1, 2, 0, 2, 3]) {
        position.push(...q[v]);
        normal.push(cx * 0.5, 0.85, cz * 0.5);
        const t = v === 0 || v === 1 ? rows[k] : rows[k + 1];
        color.push(...mix3(base, tip, t));
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  return bakeLight(g, light, { translucency: 0.5 });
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
      fog: { density: 0.00055, falloff: 0.012, base: 0, tint: [P.fogTint, 0.35], noise: [0.35, 0.004, 1.2, 0.5] },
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
      // little bays and points along the shore
      const half = w * 0.5 + 2.4 * noise.noise(x / 15 + ox, z / 15) + 0.8 * noise.noise(x / 4.5, z / 4.5 + ox);
      // river bed and banks
      let h = -2.6 + 3.05 * smoothstep(half * 0.3, half + 1.5, d); // meets the water at a slope, for a clean edge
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
      col = mix3(lin('#857a62'), col, smoothstep(half - 1, half + 3, d)); // wet stones at the waterline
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
    const far = buildTerrain({ ...common, size: 9000, segments: 240, center: [fcx, fcz], height: (x, z) => H(x, z) - smoothstep(0, 60, inside(x, z)) * 30, shadowReach: 0.35, aoRadius: 4 });
    // and a third, finer still, for the bank you walk along, so the waterline is a smooth curve
    const [hcx, hcz] = toWorld(0, -50);
    const HERE = { size: 190, center: [hcx, hcz] };
    const insideHere = (x, z) => Math.min(HERE.size / 2 - Math.abs(x - HERE.center[0]), HERE.size / 2 - Math.abs(z - HERE.center[1]));
    const near = buildTerrain({ ...common, size: NEAR.size, segments: 300, center: NEAR.center, height: (x, z) => H(x, z) - smoothstep(0, 12, insideHere(x, z)) * 4, shadowReach: 0.6, aoRadius: 6 });
    const detail = (x, z) => H(x, z) + smoothstep(0, 12, insideHere(x, z)) * smoothstep(0.1, 1.0, H(x, z)) * (0.16 * noise.noise(x / 2.3 + ox, z / 2.3) + 0.07 * noise.noise(x / 0.9, z / 0.9 + ox));
    const here = buildTerrain({ ...common, size: HERE.size, segments: 180, center: HERE.center, height: detail, shadowReach: 0.4, aoRadius: 3, aoStrength: 0.3 });
    {
      // it is too small to know about the shadows of the valley walls: borrow them from its neighbour
      const pos = here.mesh.geometry.attributes.position;
      const col = here.mesh.geometry.attributes.color;
      const s0 = (x, z) => (near.shadowAt(x - 2.5, z - 2.5) + near.shadowAt(x + 2.5, z - 2.5) + near.shadowAt(x - 2.5, z + 2.5) + near.shadowAt(x + 2.5, z + 2.5)) / 4;
      for (let i = 0; i < pos.count; i++) {
        const [nx, ny, nz] = here.normalAt(pos.getX(i), pos.getZ(i));
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const lost = (1 - s0(x, z)) * here.shadowAt(x, z) * Math.max(0, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
        for (let k = 0; k < 3; k++) col.array[i * 3 + k] = Math.max(0, col.array[i * 3 + k] - light.sun[k] * lost) + light.sky[k] * 0.3;
      }
    }
    const groundUniforms = {
      uLeaf0: { value: new THREE.Color(...L[0]) },
      uLeaf1: { value: new THREE.Color(...L[1]) },
      uLeaf2: { value: new THREE.Color(...L[2]) },
      uLeaf3: { value: new THREE.Color(...L[3]) },
      uEver: { value: new THREE.Color(...evergreen) },
      uSeed: { value: rng.range(0, 100) },
    };
    for (const t of [far, near, here]) {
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
    scene.add(far.mesh, near.mesh, here.mesh);
    const groundAt = (x, z) => (insideHere(x, z) > 0 ? here.heightAt(x, z) : inside(x, z) > 4 ? near.heightAt(x, z) : far.heightAt(x, z));
    const shadowAt = (x, z) => (inside(x, z) > 4 ? near.shadowAt(x, z) : far.shadowAt(x, z));
    const shade = (x, z) => 0.5 + 0.5 * shadowAt(x, z);

    // Trees: hero trees on the near banks, a forest of simpler ones over the slopes.
    const sway = (k) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount: 0.008, speed: 0.7, key: `autumn-${k}` });
    const bark = lin('#2a2018');
    const deep = (c) => mix3(c, [0, 0, 0], 0.5);
    const leaves = (k) => foliageMaterial(atmo, { shape: 'leaf', cells: 3, glow: lin(P.sun, 0.9), base: sway(k) });
    const crown = { rng, light, bark, translucency: 0.6, crown: { y: 0.57, r: 0.36, h: 0.4 }, fork: 0.24, reach: 0.62, up: 0.05, droop: 0.5 };
    const maple = (a, b, tip) => ({
      near: leafyTree({ ...crown, dark: deep(a), leaf: b, tip, cards: 300, cardSize: 0.182, puffs: 14, puffSize: [0.1, 0.17], density: 5, sides: 4 }),
      far: leafyTree({ ...crown, dark: deep(a), leaf: b, tip, cards: 46, cardSize: 0.32, limbs: 3, puffs: 7, puffSize: [0.13, 0.19], sides: 3, density: 5 }),
      leafy: true,
      weight: 0.3,
      scale: [14, 20],
    });
    const birchLeaves = { rng, light, dark: deep(L[2]), mid: L[3], tip: mix3(L[3], [1, 0.95, 0.7], 0.35) };
    const kinds = [
      maple(L[0], L[1], L[2]),
      maple(L[1], L[2], L[3]),
      { near: birchGeometry({ ...birchLeaves, clouds: 17, sprays: 520, spraySize: [0.017, 0.03] }), far: birchGeometry({ ...birchLeaves, clouds: 8, sprays: 64, spraySize: [0.045, 0.075], limbSegments: 3 }), weight: 0.2, scale: [16, 22] },
      {
        near: spruceGeometry({ rng, light, bark, dark: lin('#14261a'), tip: lin('#3e6238') }),
        far: pineGeometry({ rng, leafDark: lin('#0e1a12'), leafLight: lin('#2c4a2c'), trunk: bark, light, layers: 5, segments: 5, slim: 0.6 }),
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
          material: k.leafy ? leaves(`n${i}`) : sway(`n${i}`),
          count: Math.round(180 * k.weight),
          rng,
          area: box(bx0, bz0, bx1, bz1),
          heightAt: groundAt,
          accept: nearOk,
          minScale: k.scale[0],
          maxScale: k.scale[1],
          spin: !k.leafy, // these crowns have the sun baked into one side
          tilt: 0.04,
          sink: 0.02,
          shade,
          aspect: [0.85, 1.1],
        }),
        scatterInstances({
          geometry: k.far,
          material: k.leafy ? leaves(`f${i}`) : sway(`f${i}`),
          count: Math.round(230 * k.weight),
          rng,
          area: box(ax0, az0, ax1, az1),
          heightAt: groundAt,
          accept: farOk,
          minScale: k.scale[0] * 1.05,
          maxScale: k.scale[1] * 1.15,
          spin: !k.leafy,
          tilt: 0.06,
          sink: 0.03,
          shade,
          aspect: [0.9, 1.15],
        }),
      );
    }

    // The forest on the slopes: a crown of its own for every tree you can make out, in stands of one
    // colour, over the painted canopy that carries on behind them.
    const undergrowth = [here.mesh]; // left out of the mirror, which looks up from below the bank anyway
    {
      const crowns = [];
      for (let tries = 0; tries < 60000 && crowns.length < 3500; tries++) {
        const v = -40 - 960 * rng.next() ** 1.3;
        const u = rng.range(-1, 1) * (190 - v * 0.95);
        const [x, z] = toWorld(u, v);
        if (inside(x, z) < 6) continue;
        const h = near.heightAt(x, z);
        const ny = near.normalAt(x, z)[1];
        if (rng.next() > forestAt(x, z, h, ny) * 1.1 - 0.1) continue;
        const stand = noise.noise(x / 130 + ox, z / 130) * 0.5 + 0.5 + rng.range(-0.28, 0.28);
        const col = rng.next() < 0.13 ? evergreen : L[Math.min(3, Math.max(0, Math.floor(stand * 4)))];
        const lum = rng.range(0.75, 1.15) * (0.5 + 0.5 * near.shadowAt(x, z));
        crowns.push({ x, z, y: h - 1, k: rng.range(9, 14), yaw: rng.range(-0.5, 0.5), w: rng.range(0.9, 1.25), tint: col.map((c) => c * lum) });
      }
      crowns.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)); // nearest first, so hidden leaves cost nothing
      const canopy = leafyShrub({ rng, light, dark: [0.42, 0.36, 0.4], leaf: [1, 1, 1], tip: [1.25, 1.2, 1.05], puffs: 3, spread: 0.2, size: [0.26, 0.34], tall: 0.5, cards: 8, cardSize: 0.68, density: 2.6, translucency: 0.55 });
      const forest = plant(canopy, foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(P.sun, 0.7) }), crowns, groundAt, { rng, sink: 0 });
      scene.add(forest);
      for (const land of [far, near, here]) land.mesh.renderOrder = 1; // the ground goes in behind the trees
    }

    // Boulders along the waterline.
    const stone = () => boulder({ rng, noise, light, stone: lin('#8a857a'), stoneDark: lin('#4c4a48'), moss: lin('#6c7436'), mossFrom: 0.6, detail: 6, squash: 0.62 });
    const rocks = scatterInstances({
      geometry: stone(),
      material: withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'autumn-rock', code: ROCK_DETAIL }),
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
      spin: false,
      shade,
      aspect: [1.0, 1.5],
    });
    scene.add(rocks);
    // and a scatter of small stones where you walk
    const pebbles = scatterInstances({
      geometry: boulder({ rng, noise, light, stone: lin('#8a857a'), stoneDark: lin('#5a5650'), detail: 2, squash: 0.62 }),
      material: rocks.material,
      count: 420,
      rng,
      area: box(...toWorld(-60, 20), ...toWorld(60, -90)),
      heightAt: groundAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        const y = groundAt(x, z);
        return v < 20 && v > -90 && y > -0.25 && y < 0.45 && Math.abs(u - riverU(v)) < riverW(v) * 0.5 + 6 && noise.noise(x / 6 + ox, z / 6) > -0.15;
      },
      minScale: 0.16,
      maxScale: 0.75,
      tilt: 0.4,
      sink: 0.25,
      shade: (x, z) => 1.1 * shade(x, z),
      aspect: [1.0, 1.7],
    });
    scene.add(pebbles);
    undergrowth.push(pebbles);

    // Underfoot: tufts of dry grass and the leaves that have already come down.
    {
      const near0 = (x, z) => {
        const [u, v] = toLocal(x, z);
        const d = Math.abs(u - riverU(v));
        return v < 24 && v > -78 && d > riverW(v) * 0.5 - 4 && groundAt(x, z) > 0.1;
      };
      const [gx0, gz0] = toWorld(-60, 24);
      const [gx1, gz1] = toWorld(60, -78);
      const area = box(gx0, gz0, gx1, gz1);
      const tuftLight = (x, z) => 0.45 + 0.55 * shadowAt(x, z);
      const grass = scatterInstances({
          geometry: grassTuft(rng, light, lin('#4a4420'), lin('#b89a52')),
          material: withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount: 0.1, speed: 1.1, key: 'autumn-grass' }),
          count: 1100, rng, area, heightAt: groundAt,
          accept: (x, z) => near0(x, z) && rng.next() < 0.25 + 0.75 * smoothstep(-0.2, 0.35, noise.noise(x / 7 + ox, z / 7)),
          minScale: 0.28, maxScale: 0.72, tilt: 0.12, sink: 0.04, shade: tuftLight, aspect: [0.9, 1.4],
        });
      scene.add(grass);
      undergrowth.push(grass);
      // the turf itself: short grass, still green in the hollows and gone to straw on the rises
      const green = lin('#74803a', 0.9);
      const straw = lin('#c09a50', 0.9);
      const blades = [];
      for (let tries = 0; tries < 60000 && blades.length < 7500; tries++) {
        const a = rng.range(0, Math.PI * 2);
        const d = Math.pow(rng.next(), 1.25) * 24;
        const [x, z] = toWorld(camSide * (riverW(0) * 0.5 + 1.2) + Math.cos(a) * d, -12 + Math.sin(a) * d);
        if (!near0(x, z) || groundAt(x, z) < 0.22 + rng.next() * 0.25) continue;
        const dry = smoothstep(-0.5, 0.5, noise.noise(x / 9 - ox, z / 9) + rng.range(-0.25, 0.25));
        const lum = tuftLight(x, z) * rng.range(0.8, 1.15);
        const an = rng.range(0, 6.283);
        blades.push({ x, y: groundAt(x, z) - 0.02, z, seed: rng.next(), lx: Math.cos(an) * 0.34, lz: Math.sin(an) * 0.34, h: rng.range(0.08, 0.22), w: 0.010 + 0.0013 * d, c: mix3(green, straw, dry).map((c) => c * lum) });
      }
      const turf = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin('#5a5a2a', 0.8), sun: lin(P.sun, 1.8), sky: lin(P.fill, 1.0), segments: 2, gust: [side.x, side.z, 0.14, 0.8], glow: 1.1, facing: 0.6 });
      scene.add(turf.object);
      undergrowth.push(turf.object);
      addUpdater(turf.update);
      const lit = (c) => c.map((k, j) => k * (light.sun[j] * 0.42 + light.sky[j] * 0.8));
      const litter = new THREE.InstancedMesh(fallenLeafGeometry(), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo), 5200);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const p = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const c = new THREE.Color();
      const cols = L.map(lit);
      let k = 0;
      for (let tries = 0; tries < 60000 && k < 5200; tries++) {
        const a = rng.range(0, Math.PI * 2);
        const d = 1.2 + Math.pow(rng.next(), 1.8) * 46;
        const [x, z] = toWorld(camSide * (riverW(0) * 0.5 + 1.2) + Math.cos(a) * d, -8 + Math.sin(a) * d);
        if (!near0(x, z)) continue;
        if (rng.next() > 0.25 + 0.75 * smoothstep(-0.25, 0.4, noise.noise(x / 5 - ox, z / 5))) continue;
        p.set(x, groundAt(x, z) + rng.range(0.03, 0.11), z); // resting on the grass
        const s = rng.range(0.1, 0.19);
        m.compose(p, q.setFromEuler(e.set(rng.range(-0.35, 0.35), rng.range(0, 6.28), rng.range(-0.35, 0.35))), sc.set(s, s, s));
        litter.setMatrixAt(k, m);
        const tone = rng.range(0.6, 1.15) * (0.4 + 0.6 * shadowAt(x, z));
        const col = rng.pick(cols);
        litter.setColorAt(k++, c.setRGB(col[0] * tone, col[1] * tone, col[2] * tone));
      }
      litter.count = k;
      litter.frustumCulled = false;
      scene.add(litter);
      undergrowth.push(litter);
    }

    // The river surface.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(5200, 5200), {
      shader: RiverShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.33)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.33)),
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
    const renderMirror = water.onBeforeRender;
    water.onBeforeRender = (...args) => {
      for (const o of undergrowth) o.visible = false;
      renderMirror.apply(water, args);
      for (const o of undergrowth) o.visible = true;
    };
    scene.add(water);

    // Mist lying on the water and the meadows.
    const mist = riverMist({ atmo, heightAt: groundAt, center: [ncx, ncz], size: NEAR.size, levels: [1.2, 3.5, 7], opacity: P.snow > 0.4 ? 0.55 : 0.45 });
    scene.add(mist);
    undergrowth.push(mist);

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
      count: 170,
      box: [70, 20, 70],
      color: [P.sun, 1.1],
      size: 0.05,
      velocity: [wind.x * 0.2, 0.03, wind.z * 0.2],
      sway: 0.8,
      twinkle: 0.8,
    });
    scene.add(leavesNear.object, leavesFar.object, motes.object);
    undergrowth.push(leavesNear.object, leavesFar.object, motes.object);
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
