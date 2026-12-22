import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { createStalks, foliageMaterial, frondPlant } from '../flora.js';
import { bakeLight, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A path through a tall bamboo grove on a hazy morning: green walls of stalks, leaves glowing
// where the sun comes through, and soft shafts of light in the mist.

const PALETTES = [
  {
    // clear morning, lime and gold
    zenith: '#5a8ec8', horizon: '#f2f2d8', ground: '#1e2418', sun: '#fff0c4', fogTint: '#c8d6a6', fill: '#9ab8a0',
    stalk: '#7a9a3a', stalkHi: '#b8c860', leaf: '#5c8a2a', leafHi: '#c4e070', earth: '#4a3e2c', litter: '#a89060',
    beam: '#fff2c8', sunEl: [14, 22], exposure: 0.95,
    grade: { contrast: 1.14, saturation: 1.12, lift: '#04080a', gain: '#fffcf0' },
  },
  {
    // cool, blue-green mist
    zenith: '#4e7cb0', horizon: '#dceee6', ground: '#1a221e', sun: '#fff6e0', fogTint: '#b4d0c4', fill: '#90b4b4',
    stalk: '#5e8a44', stalkHi: '#9cc070', leaf: '#4a7a36', leafHi: '#aad47a', earth: '#3e3a2e', litter: '#9a8a62',
    beam: '#f4fff0', sunEl: [16, 26], exposure: 0.95,
    grade: { contrast: 1.14, saturation: 1.08, lift: '#04080c' },
  },
  {
    // warm, low sun
    zenith: '#5a80bc', horizon: '#ffe2b0', ground: '#221e14', sun: '#ffd89a', fogTint: '#d8d0a0', fill: '#a8b090',
    stalk: '#86983a', stalkHi: '#ccc864', leaf: '#6a8a2c', leafHi: '#d8d870', earth: '#4c3c28', litter: '#b8945a',
    beam: '#ffe0a8', sunEl: [10, 15], exposure: 0.95,
    grade: { contrast: 1.15, saturation: 1.1, lift: '#0a0806', gain: '#fff6e8' },
  },
];

const prep = (g) => {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  out.deleteAttribute('uv');
  return out;
};

// Thin leaves and stalks cover only part of a pixel. With multisampling the colour is still worked
// out at the pixel's centre, which can lie outside the leaf, and there it runs off to black or to a
// dazzle. Reading it at a point that is really covered (centroid) removes those specks.
function steadyEdges(material) {
  const prev = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  const centroid = (text) => text.replace(/(^|\n)(\s*)varying /g, '$1$2centroid varying ');
  material.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <color_pars_vertex>', centroid(THREE.ShaderChunk.color_pars_vertex))
      .replace('varying vec3 vAtmoView;', 'centroid varying vec3 vAtmoView;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_pars_fragment>', centroid(THREE.ShaderChunk.color_pars_fragment))
      .replace('varying vec3 vAtmoView;', 'centroid varying vec3 vAtmoView;');
  };
  material.customProgramCacheKey = () => `${key}-steady`;
  return material;
}

// The skin of the stalks, painted per pixel: a groove and a pale bloom of wax at every node, fine
// streaks running up each length, and the odd weathered patch.
function withStalkSkin(material, nodes) {
  const prev = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aStalk;\nvarying vec4 vStalk;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStalk = vec4(aStalk, position.y, atan(position.z, position.x + 1e-6), fract(instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.73));');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec4 vStalk;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        if (vStalk.x > 0.5) {
          float f = vStalk.y * ${nodes.toFixed(1)} + vStalk.w;
          float seg = floor(f);
          f = fract(f);
          float w = fwidth(vStalk.y) * ${nodes.toFixed(1)};
          float near = 1.0 - smoothstep(0.02, 0.09, w);
          float groove = 1.0 - smoothstep(0.004 + w, 0.012 + w * 2.0, abs(f - 0.5));
          float wax = smoothstep(0.36, 0.49, f) * (1.0 - smoothstep(0.49, 0.505, f));
          float lip = smoothstep(0.505, 0.515, f) * (1.0 - smoothstep(0.515, 0.55, f));
          float age = dsHash12(vec2(seg, floor(vStalk.w * 97.0)));
          float streak = dsNoise(vec2(vStalk.z * 5.0 + vStalk.w * 40.0, vStalk.y * 26.0)) * 0.6 + dsNoise(vec2(vStalk.z * 11.0, vStalk.y * 60.0 + vStalk.w * 9.0)) * 0.4;
          vec3 k = vec3(0.8 + 0.4 * streak);
          k *= mix(vec3(1.0), vec3(1.16, 1.02, 0.74), smoothstep(0.62, 0.95, vStalk.w));  // older canes yellow
          k *= mix(vec3(1.0), vec3(0.8, 0.96, 0.84), smoothstep(0.38, 0.05, vStalk.w));   // young ones are bluer
          k *= 0.9 + 0.2 * age;
          k *= mix(1.0, 0.42, smoothstep(0.62, 0.86, streak * 0.7 + age * 0.35) * 0.6);
          k = mix(k, k * vec3(1.35, 1.4, 1.5) + 0.12, wax * 0.7);
          k *= 1.0 - 0.7 * groove;
          k *= 1.0 + 0.4 * lip;
          diffuseColor.rgb *= mix(vec3(1.0), k, near);
        }`,
      );
  };
  material.customProgramCacheKey = () => `${key}-stalk`;
  return material;
}

// Dry leaves lying on the ground: slim, a little curled, about one unit long.
function litterLeafGeometry() {
  const g = new THREE.BufferGeometry();
  const A = [0, 0.02, -0.5];
  const B = [0.085, 0.07, -0.08];
  const C = [0, 0.03, 0.5];
  const D = [-0.085, 0.06, -0.05];
  const M = [0, 0.015, -0.05];
  g.setAttribute('position', new THREE.Float32BufferAttribute([...A, ...B, ...M, ...B, ...C, ...M, ...C, ...D, ...M, ...D, ...A, ...M], 3));
  const col = [];
  for (const k of [0.8, 1.1, 0.7, 1.1, 0.9, 0.7, 0.9, 1.0, 0.7, 1.0, 0.8, 0.7]) col.push(k, k, k);
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

// One bamboo culm, one unit tall: a slim stalk with pale rings at its nodes, and sprays of
// narrow leaves hanging from little branches over its upper half.
function bambooGeometry({ rng, light, P, nodes = 14, sides = 8, sprays = 12, blades = 10 }) {
  const parts = [];
  const r = 0.0048;
  const stalk = new THREE.CylinderGeometry(r * 0.8, r, 1, sides, 3, true);
  stalk.translate(0, 0.5, 0);
  const c0 = lin(P.stalk);
  const c1 = lin(P.stalkHi);
  parts.push(
    paint(prep(stalk), (x, y) => {
      return mix3(c0, c1, 0.15 + 0.45 * smoothstep(0, 1, y));
    }),
  );
  const leaf0 = lin(P.leaf);
  const leaf1 = lin(P.leafHi);
  for (let i = 0; i < sprays; i++) {
    const y = 0.42 + Math.sqrt(i / sprays) * 0.56 + rng.range(-0.02, 0.02);
    const a = rng.range(0, Math.PI * 2);
    const len = rng.range(0.03, 0.06) * (1.15 - (y - 0.48));
    const base = new THREE.Vector3(0, y, 0);
    const tip = new THREE.Vector3(Math.cos(a) * len, y + len * 0.4, Math.sin(a) * len);
    // leaves: narrow blades fanning out and drooping from the branch tip
    const pos = [];
    const col = [];
    for (let b = 0; b < blades; b++) {
      const ba = a + rng.range(-1.2, 1.2);
      const bl = rng.range(0.034, 0.055);
      const dir = new THREE.Vector3(Math.cos(ba), -rng.range(0.35, 0.8), Math.sin(ba)).normalize();
      const sideV = new THREE.Vector3(-Math.sin(ba), 0, Math.cos(ba)).multiplyScalar(0.0055);
      const start = tip.clone().addScaledVector(dir, rng.range(-0.01, 0.01)).add(new THREE.Vector3(0, rng.range(-0.015, 0.01), 0));
      const mid = start.clone().addScaledVector(dir, bl * 0.45);
      const end = start.clone().addScaledVector(dir, bl);
      const B = mid.clone().add(sideV);
      const D = mid.clone().sub(sideV);
      pos.push(...start.toArray(), ...B.toArray(), ...end.toArray(), ...start.toArray(), ...end.toArray(), ...D.toArray());
      const cl = mix3(leaf0, leaf1, rng.next() * 0.8);
      const cd = mix3(leaf0, [0, 0, 0], 0.3);
      for (const c of [cd, cl, cl, cd, cl, cl]) col.push(...c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    // a leaf is thin: point its normal up and outwards so baked light reads softly on both sides
    const nor = g.attributes.normal;
    for (let k = 0; k < nor.count; k++) {
      const n = new THREE.Vector3(nor.getX(k), Math.abs(nor.getY(k)) + 0.6, nor.getZ(k)).normalize();
      nor.setXYZ(k, n.x, n.y, n.z);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    parts.push(g);
    // the twig
    const twig = new THREE.CylinderGeometry(0.0012, 0.0018, len, 3, 1, true);
    twig.translate(0, len / 2, 0);
    twig.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tip.clone().sub(base).normalize()));
    twig.translate(base.x, base.y, base.z);
    parts.push(paint(prep(twig), () => mix3(c0, c1, 0.6)));
  }
  const stalkVerts = parts[0].attributes.position.count;
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  const isStalk = new Float32Array(geometry.attributes.position.count);
  isStalk.fill(1, 0, stalkVerts);
  geometry.setAttribute('aStalk', new THREE.BufferAttribute(isStalk, 1));
  // the round stalks take light from the side; only the leaves let it through
  const lit = bakeLight(geometry, light, { translucency: 0.55 });
  const col = lit.attributes.color;
  const nor = lit.attributes.normal;
  const L = light.sunDir;
  for (let i = 0; i < stalkVerts; i++) {
    const d = nor.getX(i) * L.x + nor.getY(i) * L.y + nor.getZ(i) * L.z;
    const k = 0.42 + 0.78 * smoothstep(-0.35, 0.95, d);
    for (let c = 0; c < 3; c++) col.array[i * 3 + c] *= k;
  }
  return lit;
}

// A cheap stand-in for the bamboo further back: the stalk and a few loose leaf puffs.
function farBambooGeometry({ rng, light, P }) {
  const parts = [];
  const stalk = new THREE.CylinderGeometry(0.004, 0.005, 1, 4, 1, true);
  stalk.translate(0, 0.5, 0);
  parts.push(paint(prep(stalk), () => mix3(lin(P.stalk), lin(P.stalkHi), 0.4)));
  for (let i = 0; i < 4; i++) {
    const a = rng.range(0, Math.PI * 2);
    const c = new THREE.Vector3(Math.cos(a) * 0.035, 0.6 + i * 0.1, Math.sin(a) * 0.035);
    const g = prep(puff(c, 0.05, 0.45, 0, 0.3));
    paint(g, (x, y, z, nx, ny) => mix3(lin(P.leaf), lin(P.leafHi), smoothstep(-0.6, 0.8, ny) * 0.7));
    parts.push(g);
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.55 });
}

// The forest floor, painted per pixel: dry fallen bamboo leaves and moss, with an earth path
// worn down the middle and the odd flat stepping stone.
function withGroveFloor(material, atmo, u) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFloorW;')
      .replace('vAtmoView = mvPosition.xyz;', 'vAtmoView = mvPosition.xyz;\nvFloorW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <specularmap_pars_fragment>',
        /* glsl */ `#include <specularmap_pars_fragment>
        varying vec3 vFloorW;
        uniform vec2 uFwd;
        uniform vec2 uSide;
        uniform vec4 uPath; // amplitude, wavelength, phase, half width
        uniform vec3 uEarth;
        uniform vec3 uLitter;
        uniform vec3 uMoss;
        uniform vec3 uStone;

        vec3 floorAlbedo() {
          vec2 p = vFloorW.xz;
          float u = dot(p, uSide);
          float v = dot(p, uFwd);
          float fw = max(fwidth(p.x), fwidth(p.y));
          float pathU = uPath.x * sin(v / uPath.y + uPath.z) + uPath.x * 0.4 * sin(v / (uPath.y * 0.43) + uPath.z * 2.1);
          // the edge wanders, with tongues of moss and litter reaching onto the earth
          float d = abs(u - pathU) + (dsNoise(vec2(v * 0.3, 1.0)) - 0.5) * 0.6 + (dsNoise(p * 1.9) - 0.5) * 0.9 + (dsNoise(p * 6.0) - 0.5) * 0.35;
          float path = 1.0 - smoothstep(uPath.w - 0.12, uPath.w + 0.14, d);
          // dry leaves: thin pale slivers lying every which way
          vec2 q = p * 5.0;
          vec2 id = floor(q);
          vec2 f = fract(q) - 0.5;
          float a = dsHash12(id) * 6.283;
          f = mat2(cos(a), -sin(a), sin(a), cos(a)) * f;
          float sliver = (1.0 - smoothstep(0.04, 0.07, abs(f.x))) * step(abs(f.y), 0.42);
          float sharp = 1.0 - smoothstep(0.04, 0.12, fw);
          float n = dsNoise(p * 0.35) * 0.6 + dsNoise(p * 1.7) * 0.4;
          float cushion = 0.55 + 0.9 * dsNoise(p * 4.5) * (0.5 + dsNoise(p * 15.0));
          float moss = smoothstep(0.42, 0.62, dsNoise(p * 0.16 + 9.0) * 0.7 + dsNoise(p * 0.9 + 3.0) * 0.3 + 0.16 * (1.0 - smoothstep(uPath.w, uPath.w + 1.6, d)));
          vec3 floorC = mix(uLitter * (0.5 + 0.6 * n), uMoss * cushion, moss * 0.9);
          sliver *= 1.0 - moss * 0.75;
          floorC = mix(floorC, uLitter * (0.9 + 0.4 * dsHash12(id + 3.0)), sliver * sharp * 0.8);
          // the path: packed earth, a few leaves blown onto it, and flat stones
          float grit = dsNoise(p * 9.0) * 0.5 + dsNoise(p * 23.0) * 0.5;
          vec3 pathC = uEarth * (0.7 + 0.35 * n + 0.35 * (grit - 0.4) * sharp);
          pathC = mix(pathC, uLitter, sliver * sharp * 0.35);
          // stepping stones: one to a stride, a little to either side, with worn, uneven outlines
          float stride = v / 0.95;
          float si = floor(stride);
          vec2 so = vec2((dsHash12(vec2(si, 4.0)) - 0.5) * 0.7, (dsHash12(vec2(si, 9.0)) - 0.5) * 0.18);
          vec2 sd = vec2(u - pathU - so.x, (fract(stride) - 0.5) * 0.95 - so.y);
          float sa = atan(sd.y, sd.x + 1e-5);
          float srad = 0.34 + 0.05 * sin(sa * 2.0 + si * 1.7) + 0.03 * sin(sa * 5.0 + si * 4.1);
          float sr = length(sd * vec2(0.82, 1.0)) - srad;
          float aa = max(fw, 0.012);
          float stone = 1.0 - smoothstep(-aa, aa, sr);
          float mossy = smoothstep(0.62, 0.85, dsNoise(p * 2.3 + si) * 0.6 + dsNoise(p * 7.0) * 0.4 + smoothstep(-0.14, 0.0, sr) * 0.22);
          vec3 stoneC = uStone * (0.72 + 0.3 * dsHash12(vec2(si, 2.0)) + 0.35 * (grit - 0.45));
          stoneC = mix(stoneC, uMoss * 0.8, mossy * 0.6);
          stoneC *= 1.0 + 0.35 * smoothstep(-0.07, -0.01, sr);              // a worn, lighter rim
          pathC *= 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.12, sr));            // and the earth dark around it
          pathC = mix(pathC, stoneC, stone);
          return mix(floorC, pathC, path);
        }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= floorAlbedo();');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-bamboo-floor';
  return material;
}

// Shafts of sunlight in the mist: long, open, additive tubes laid along the sun's direction,
// brightest through their middle and fading at both ends and with distance.
function lightShafts({ atmo, rng, sunDir, count, area, heightAt, color }) {
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  geometry.translate(0, 0.5, 0);
  const material = new THREE.ShaderMaterial({
    name: 'LightShafts',
    uniforms: { uTime: atmo.uniforms.uTime, uColor: { value: new THREE.Color(color) } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying float vEdge;
      varying float vDist;
      varying float vSeed;
      void main() {
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec3 n = normalize(mat3(modelMatrix * instanceMatrix) * normal);
        vec3 v = normalize(cameraPosition - w.xyz);
        vEdge = abs(dot(n, v));
        vAlong = position.y;
        vSeed = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.11;
        vec4 mv = viewMatrix * w;
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      varying float vAlong;
      varying float vEdge;
      varying float vDist;
      varying float vSeed;
      void main() {
        float core = pow(clamp(vEdge, 0.0, 1.0), 3.0);
        float ends = smoothstep(0.0, 0.25, vAlong) * (1.0 - smoothstep(0.55, 1.0, vAlong));
        float flicker = 0.65 + 0.35 * dsNoise(vec2(vAlong * 4.0 + vSeed, uTime * 0.15 + vSeed));
        float near = smoothstep(2.0, 12.0, vDist) * (1.0 - smoothstep(90.0, 220.0, vDist));
        gl_FragColor = vec4(uColor * core * ends * flicker * near * 0.22, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), sunDir.clone().normalize());
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const x = rng.range(area[0], area[1]);
    const z = rng.range(area[2], area[3]);
    const r = rng.range(0.4, 1.6);
    m.compose(new THREE.Vector3(x, heightAt(x, z) - 1, z), q, new THREE.Vector3(r, rng.range(40, 70), r));
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  return mesh;
}

export default {
  id: 'bamboo-grove',
  title: 'Bamboo Grove',
  subtitle: 'A path through tall bamboo, with morning light in the mist',
  swatch: ['#5f8f3a', '#e6eca8'],
  seed: 808,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-180, 180);
    // the sun stands ahead and a little to one side, so its light comes towards you through the stalks
    const sunDir = sunDirection(look + rng.sign() * rng.range(10, 22), rng.range(P.sunEl[0], P.sunEl[1]));
    const ox = rng.range(0, 1000);
    const fwd = heading(look + 180);
    const side = heading(look + 90);
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.7,
      sunDir,
      sunColor: [P.sun, 1.1],
      glow: [0.85, 8, 30, 0.9],
      horizonGlow: 0.6,
      fog: { density: 0.0066, falloff: 0.034, base: 0, tint: [P.fogTint, 0.55], noise: [0.3, 0.03, 0.6, 0.3] },
      clouds: { cover: 0.25, scale: 1, lit: ['#ffffff', 1.2], shade: '#a8b4b8', opacity: 0.6, height: 0.25, wind: [0.002, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // The path winds gently away from you; the ground rolls a little and rises off to the sides.
    const path = { amp: rng.range(4, 8), len: rng.range(26, 40), ph: rng.range(0, 6.28), half: 1.3 };
    const pathU = (v) => path.amp * Math.sin(v / path.len + path.ph) + path.amp * 0.4 * Math.sin(v / (path.len * 0.43) + path.ph * 2.1);
    const H = (x, z) => {
      const [u, v] = toLocal(x, z);
      const d = Math.abs(u - pathU(v));
      let h = fbm2(noise, x / 60 + ox, z / 60, 4) * 3.2;
      h += smoothstep(10, 120, d) * 14 * (fbm2(noise, x / 150, z / 150 + ox, 3) * 0.5 + 0.7);
      h -= (1 - smoothstep(path.half, path.half + 1.5, d)) * 0.12; // the path is worn into the ground
      return h;
    };

    const light = { sunDir, sun: lin(P.sun, 2.2), sky: lin(P.fill, 0.75), ground: lin(P.ground, 0.6) };
    const [cx, cz] = toWorld(0, -260);
    const terrain = buildTerrain({
      atmo,
      size: 760,
      segments: 280,
      center: [cx, cz],
      height: H,
      albedo: () => [1, 1, 1],
      sunDir,
      sun: lin(P.sun, 0.9), // the canopy shades most of the floor
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      shadowReach: 0.2,
      aoStrength: 0.05,
      aoRadius: 3,
    });
    terrain.mesh.material.dispose();
    terrain.mesh.material = withGroveFloor(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      uFwd: { value: new THREE.Vector2(fwd.x, fwd.z) },
      uSide: { value: new THREE.Vector2(side.x, side.z) },
      uPath: { value: new THREE.Vector4(path.amp, path.len, path.ph, path.half) },
      uEarth: { value: new THREE.Color(...lin(P.earth, 1.9)) },
      uLitter: { value: new THREE.Color(...lin(P.litter, 0.8)) },
      uMoss: { value: new THREE.Color(...lin('#5c7e2e', 1.0)) },
      uStone: { value: new THREE.Color(...lin('#8c8a84', 0.85)) },
    });
    scene.add(terrain.mesh);

    // Dappled light: patches of the grove stand in sun, most in the canopy's shade.
    const dapple = (x, z) => {
      const n = fbm2(noise, x / 18 + ox, z / 18 - ox, 3) * 0.5 + 0.5;
      return 0.55 + 0.6 * smoothstep(0.45, 0.75, n);
    };

    const bambooMat = (k) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount: 0.012, speed: 0.5, height: 1, axis: [side.x, side.z], key: `bamboo-${k}` });
    const clearOfPath = (min, x, z, r) => {
      const [u, v] = toLocal(x, z);
      if (v > 30) return false;
      if (Math.abs(u - pathU(v)) < path.half + min) return false;
      // stalks grow in clumps
      const clump = fbm2(noise, x / 7 + ox, z / 7, 2) * 0.5 + 0.5;
      return r.next() < 0.25 + 0.75 * smoothstep(0.35, 0.65, clump);
    };
    const inNear = (x, z) => {
      const [u, v] = toLocal(x, z);
      return Math.abs(u - pathU(v)) < 40 && v > -110;
    };

    const box = (a, b) => [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    const nearArea = box(toWorld(-50, 30), toWorld(50, -110));
    const farArea = box(toWorld(-160, 30), toWorld(160, -420));
    const nearStalk = (x, z, r) => inNear(x, z) && clearOfPath(0.6, x, z, r);
    const farStalk = (x, z, r) => !inNear(x, z) && clearOfPath(2, x, z, r);
    scene.add(
      scatterInstances({
        geometry: bambooGeometry({ rng, light, P }),
        material: steadyEdges(withStalkSkin(bambooMat('near'), 14)),
        count: 850,
        rng,
        area: nearArea,
        heightAt: terrain.heightAt,
        accept: nearStalk,
        minScale: 13,
        maxScale: 21,
        tilt: 0.05,
        sink: 0.01,
        shade: dapple,
        aspect: [0.9, 1.25],
      }),
      scatterInstances({
        geometry: bambooGeometry({ rng, light, P }),
        material: steadyEdges(withStalkSkin(bambooMat('near2'), 14)),
        count: 450,
        rng,
        area: nearArea,
        heightAt: terrain.heightAt,
        accept: nearStalk,
        minScale: 9,
        maxScale: 15,
        tilt: 0.07,
        sink: 0.01,
        shade: dapple,
        aspect: [0.8, 1.1],
      }),
      scatterInstances({
        geometry: farBambooGeometry({ rng, light, P }),
        material: steadyEdges(bambooMat('far')),
        count: 5200,
        rng,
        area: farArea,
        heightAt: terrain.heightAt,
        accept: farStalk,
        minScale: 12,
        maxScale: 21,
        tilt: 0.06,
        sink: 0.01,
        shade: dapple,
        aspect: [0.9, 1.3],
      }),
    );

    // Ferns along the edges of the path, and fine grass coming up through the moss.
    scene.add(
      scatterInstances({
        geometry: frondPlant({ rng, light, dark: mix3(lin(P.leaf), [0, 0, 0], 0.5), leaf: mix3(lin(P.leaf), lin(P.leafHi), 0.3), fronds: 11, rings: 2, width: 0.15, steps: 5, rise: [0.4, 1.0], arch: 1.6 }),
        material: foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 13, glow: lin(P.sun, 0.8), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.04, speed: 1.1, height: 0.8, key: 'bamboo-fern' }) }),
        spin: false,
        count: 560,
        rng,
        area: nearArea,
        heightAt: terrain.heightAt,
        accept: (x, z) => {
          const [u, v] = toLocal(x, z);
          const d = Math.abs(u - pathU(v));
          return d > path.half + 0.25 && d < 16 && v < 10 && noise.noise(x / 6 - ox, z / 6) > -0.3;
        },
        minScale: 0.4,
        maxScale: 0.95,
        tilt: 0.1,
        sink: 0.02,
        shade: dapple,
      }),
    );
    {
      const blades = [];
      const ga = lin(P.leaf, 0.8);
      const gb = lin(P.leafHi, 0.8);
      for (let tries = 0; tries < 40000 && blades.length < 9000; tries++) {
        const v = 8 - Math.pow(rng.next(), 1.5) * 34;
        const off = path.half * 0.9 + Math.pow(rng.next(), 1.6) * (2.5 + (8 - v) * 0.4);
        const [x, z] = toWorld(pathU(v) + rng.sign() * off, v);
        if (noise.noise(x / 2.4 + ox, z / 2.4) + 0.5 * noise.noise(x / 0.8, z / 0.8 - ox) < 0.12) continue; // tufts and gaps
        const an = rng.range(0, 6.283);
        const lum = dapple(x, z) * rng.range(0.7, 1.1);
        blades.push({ x, y: terrain.heightAt(x, z) - 0.01, z, seed: rng.next(), lx: Math.cos(an) * 0.5, lz: Math.sin(an) * 0.5, h: rng.range(0.08, 0.3), w: 0.005 + 0.0009 * (8 - v), c: mix3(ga, gb, rng.next()).map((q) => q * lum) });
      }
      const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin(P.leaf, 0.35), sun: lin(P.sun, 0.9), sky: lin(P.fill, 0.75), segments: 2, gust: [side.x, side.z, 0.1, 0.7], glow: 1.4, facing: 0.6 });
      scene.add(grass.object);
      addUpdater(grass.update);
    }

    // Dry leaves lying about, thick between the stalks and thin on the path; and new shoots.
    {
      const N = 9000;
      const litter = new THREE.InstancedMesh(litterLeafGeometry(), steadyEdges(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo)), N);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const p = new THREE.Vector3();
      const s = new THREE.Vector3();
      const c = new THREE.Color();
      const dry = lin(P.litter, 1.0);
      const pale = lin('#e2d2a0', 0.9);
      const green = lin(P.leaf, 0.9);
      let k = 0;
      for (let tries = 0; tries < N * 4 && k < N; tries++) {
        const v = 9 - Math.pow(rng.next(), 1.7) * 62;
        const u = pathU(v) + rng.range(-1, 1) * (3 + (9 - v) * 0.42);
        const [x, z] = toWorld(u, v);
        if (Math.abs(u - pathU(v)) < path.half && rng.next() < 0.72) continue;
        const size = rng.range(0.14, 0.3);
        p.set(x, terrain.heightAt(x, z) + 0.012 + rng.next() * 0.025, z);
        m.compose(p, q.setFromEuler(e.set(rng.range(-0.3, 0.3), rng.range(0, 6.28), rng.range(-0.3, 0.3))), s.set(size, size, size));
        litter.setMatrixAt(k, m);
        const t = rng.next();
        const col = t < 0.12 ? green : mix3(dry, pale, rng.next() * 0.8);
        const b = rng.range(0.35, 0.95) * dapple(x, z);
        litter.setColorAt(k++, c.setRGB(col[0] * b, col[1] * b, col[2] * b));
      }
      litter.count = k;
      litter.frustumCulled = false;
      scene.add(litter);
    }

    // Light shafts in the mist, and dust motes drifting in them.
    scene.add(lightShafts({ atmo, rng, sunDir, count: 26, area: box(toWorld(-30, 5), toWorld(30, -160)), heightAt: terrain.heightAt, color: P.beam }));
    const motes = createParticles({
      rng,
      count: 600,
      box: [40, 14, 40],
      color: [P.beam, 1.5],
      size: 0.045,
      velocity: [side.x * 0.1, 0.04, side.z * 0.1],
      sway: 0.6,
      twinkle: 0.8,
    });
    const leaves = createParticles({
      rng,
      count: 60,
      box: [40, 18, 40],
      color: [new THREE.Color(...lin(P.litter, 1.1)), 1],
      size: 0.09,
      velocity: [side.x * 0.3, -0.45, side.z * 0.3],
      sway: 1.2,
      additive: false,
      opacity: 0.9,
      twinkle: 0.5,
    });
    scene.add(motes.object, leaves.object);
    addUpdater(motes.update);
    addUpdater(leaves.update);

    let smoothY = null;
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.4, 0.6, 1.2],
        godRays: { strength: 0.55, threshold: 1.7, tint: P.beam },
        vignette: 0.42,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        // a slow stroll up and down the path
        const v = 4 - (1 - Math.cos(t * 0.012)) * 9;
        const [x, z] = toWorld(pathU(v) + Math.sin(t * 0.07) * 0.15, v);
        const y = terrain.heightAt(x, z) + 1.7 + Math.sin(t * 0.6) * 0.015;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.08;
        pos.set(x, smoothY, z);
        const ahead = v - 26;
        const [tx, tz] = toWorld(pathU(ahead), ahead);
        target.set(tx, smoothY + 4.5, tz);
      },
    };
  },
};
