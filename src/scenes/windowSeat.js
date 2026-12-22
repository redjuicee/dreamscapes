import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ATMO_GLSL, NOISE_GLSL, createSky } from '../atmosphere.js';
import { builder } from '../builder.js';
import { leafyShrub, leafyTree } from '../flora.js';
import { clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep } from '../util.js';

// A window seat in an old railway carriage. The country outside is a scene of its own, drawn first
// into a texture. The pane then shows that texture with motion blur by distance, rain that bends the
// view, tunnels, and the lamp-lit compartment mirrored in the glass whenever it is dark outside.
//
// Units are metres. The window lies in the plane z = 0 with the country at negative z, and the train
// runs towards +x, so the land goes by to the left. The land is made of chunks in lanes by distance;
// each lane deals its chunks in an order of its own, so the journey never repeats.

const SPEED = 21;
const SHUTTER = 1 / 36;
const TABLE = 0.74;

const hash = (n) => {
  const s = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
};

// ---------------------------------------------------------------------------------------------
// The land

const NEAR = { len: 160, from: -2.4, to: -44 };
const MID = { len: 600, from: -44, to: -430 };
const FAR = { len: 900, from: -430, to: -2700, count: 8 };
const FIELD = { w: 225, d: 150 };
const rowShift = (r) => (((r * 0.618034) % 1) + 1) % 1; // the same sum is done in the shader

// ground level across the line, where every chunk has to agree with its neighbours
const PROFILE = [
  [-2.4, -1.15], [-6, -1.35], [-12, -1.9], [-20, -2.3], [-44, -3.6], [-90, -6.6], [-160, -10.5], [-240, -12], [-320, -8.5], [-430, 1],
  [-650, 17], [-1000, 44], [-1500, 88], [-2100, 142], [-2700, 175],
];
function canon(z) {
  let i = 0;
  while (i < PROFILE.length - 2 && z < PROFILE[i + 1][0]) i++;
  const [z0, y0] = PROFILE[i];
  const [z1, y1] = PROFILE[i + 1];
  return lerp(y0, y1, clamp((z - z0) / (z1 - z0), 0, 1));
}

// A strip of ground as a grid: colourAt gives [r, g, b, kind, extra] for each corner.
function groundGrid(xs, zs, heightAt, colourAt) {
  const pos = [];
  const nor = [];
  const col = [];
  const inf = [];
  const index = [];
  const n = new THREE.Vector3();
  zs.forEach((z, j) => {
    xs.forEach((x, i) => {
      const e = 1 + Math.abs(z) * 0.004;
      pos.push(x, heightAt(x, z), z);
      n.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
      nor.push(n.x, n.y, n.z);
      const c = colourAt(x, z);
      col.push(c[0], c[1], c[2]);
      inf.push(c[3], c[4]);
      if (i && j) {
        const a = j * xs.length + i;
        index.push(a, a - xs.length, a - 1, a - 1, a - xs.length, a - xs.length - 1);
      }
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 2));
  g.setIndex(index);
  const out = g.toNonIndexed();
  g.dispose();
  return out;
}
const steps = (a, b, n, bend = 1) => Array.from({ length: n + 1 }, (_, i) => lerp(a, b, Math.pow(i / n, bend)));

// what every surface outside has in common: sun patches racing over the land, haze, and the alpha
// channel, which carries the nearness that the pane needs for its motion blur
const OUTSIDE_GLSL = /* glsl */ `
  uniform vec3 uSunLight;
  uniform vec3 uSkyLight;
  uniform float uDist;
  uniform vec4 uPatches; // darkness of the cloud shadows, their size, softness, threshold
  varying vec3 vWorld;
  varying vec3 vView;
  float sunPatch(vec3 p) {
    vec2 q = vec2(p.x + uDist, p.z * 1.3) * uPatches.y + vec2(-uTime * 0.035, uTime * 0.012);
    float n = dsNoise(q) * 0.65 + dsNoise(q * 2.3 + 7.0) * 0.35;
    return 1.0 - uPatches.x * smoothstep(uPatches.w - uPatches.z, uPatches.w + uPatches.z, n);
  }
  vec4 finish(vec3 c) {
    return vec4(atmoFog(max(c, 0.0), vView), clamp(4.0 / max(-vView.z, 0.1), 0.0, 1.0));
  }`;

function landMaterials(atmo, uniforms) {
  const shared = { ...atmo.uniforms, ...uniforms };
  const land = new THREE.ShaderMaterial({
    name: 'Land',
    uniforms: shared,
    vertexColors: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 aInfo;
      varying vec3 vWorld;
      varying vec3 vView;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec2 vInfo;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vNormal = normal;
        vColor = color;
        vInfo = aInfo;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      OUTSIDE_GLSL +
      /* glsl */ `
      uniform vec3 uFields[5];
      uniform vec3 uWater;
      uniform float uSnow;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec2 vInfo;
      void main() {
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        vec3 c = max(vColor, 0.0);
        vec2 g = vec2(vWorld.x + uDist, vWorld.z);
        float d = max(-vView.z, 1.0);
        float kind = vInfo.x;
        float lit = sunPatch(vWorld);
        vec3 V = normalize(cameraPosition - vWorld);
        if (kind > 4.5) {
          // far hills: a patchwork of fields with dark hedges between them
          float row = floor((-vWorld.z - 430.0) / ${FIELD.d.toFixed(1)});
          float fx = vInfo.y / ${FIELD.w.toFixed(1)} + fract(row * 0.618034);
          vec2 id = vec2(mod(floor(fx), ${((FAR.len * FAR.count) / FIELD.w).toFixed(1)}), row);
          vec2 f = vec2(fract(fx), fract((-vWorld.z - 430.0) / ${FIELD.d.toFixed(1)}));
          float h = dsHash12(id + 0.7) * 4.0;
          float up = smoothstep(1250.0, 2300.0, -vWorld.z + 500.0 * (dsNoise(g * 0.004) - 0.5));
          vec3 field = h < 1.0 ? mix(uFields[0], uFields[1], h) : (h < 2.4 ? mix(uFields[1], uFields[2], (h - 1.0) / 1.4) : (h < 3.1 ? uFields[3] : uFields[0]));
          vec2 e = min(f, 1.0 - f) * vec2(${FIELD.w.toFixed(1)}, ${FIELD.d.toFixed(1)});
          float hedge = 1.0 - smoothstep(2.5, 9.0 + d * 0.004, min(e.x, e.y * 1.4));
          field = mix(field, uFields[0] * 0.42, hedge * 0.75);
          field *= 0.93 + 0.14 * dsNoise(vec2(vInfo.y * 0.02, vWorld.z * 0.12));
          // rough grazing and heather on the tops
          vec3 moor = mix(uFields[4], uFields[1] * 0.8, dsNoise(g * vec2(0.012, 0.006))) * (0.8 + 0.4 * dsNoise(g * 0.05));
          c = mix(field, moor, up);
        } else if (kind < 0.5) {
          // near and middle ground: mown stripes, tussocks, worn places
          float fade = 1.0 - smoothstep(60.0, 320.0, d);
          float tuft = dsNoise(g * vec2(0.9, 2.6)) * 0.5 + dsNoise(g * vec2(2.6, 9.0)) * 0.5 * fade;
          float broad = dsNoise(g * vec2(0.035, 0.09));
          c *= 0.72 - 0.16 * (1.0 - smoothstep(12.0, 40.0, d)) * dsNoise(g * vec2(1.3, 3.4) + 5.0) + 0.34 * tuft * mix(0.7, 1.0, fade) + 0.3 * broad;
          c *= 1.0 + vInfo.y * 0.13 * sin((g.x * 0.35 + g.y) * 0.9) * (1.0 - smoothstep(120.0, 420.0, d));
          float bloom = smoothstep(0.8, 0.9, dsNoise(g * vec2(2.6, 6.0) + 30.0)) * smoothstep(0.5, 0.7, dsNoise(g * 0.06 + 9.0)) * smoothstep(12.0, 22.0, d);
          c = mix(c, mix(vec3(0.75, 0.68, 0.2), vec3(0.8), step(0.5, dsNoise(g * 0.11))), bloom * 0.55 * (1.0 - uSnow) * (1.0 - smoothstep(60.0, 150.0, d)));
        } else if (kind < 1.5) {
          c *= 0.75 + 0.5 * dsNoise(vec2(g.x * 3.1 + vWorld.y * 5.0, vWorld.y * 7.0 + g.y * 3.0));
        } else if (kind < 2.5) {
          // the river
          vec2 r = vec2(dsNoise(g * vec2(0.25, 0.9) + uTime * 0.5) + 0.5 * dsNoise(g * vec2(0.8, 2.6) - uTime * 0.8), dsNoise(g * vec2(0.3, 0.8) + 9.0 - uTime * 0.4)) - vec2(0.75, 0.5);
          vec3 n = normalize(vec3(r.x * 0.09, 1.0, r.y * 0.13));
          vec3 R = reflect(-V, n);
          R.y = abs(R.y);
          float fres = 0.08 + 0.92 * pow(clamp(1.0 - max(dot(n, V), 0.0), 0.0, 1.0), 4.0);
          vec3 sky = atmoBase(normalize(R + vec3(0.0, 0.05, 0.0)));
          float glint = pow(max(dot(R, uSunDir), 0.0), 90.0);
          vec3 wet = mix(uWater * (uSkyLight + uSunLight * 0.3 * lit), sky, fres * 0.85) + uSunLight * glint * 1.2 * lit;
          gl_FragColor = finish(wet);
          return;
        } else if (kind < 3.5) {
          // a fringe of tall grass, cut out of upright strips
          float x = g.x * 11.0 + vWorld.z * 7.0;
          float blade = dsNoise(vec2(x, 3.0 + vWorld.z)) * 0.65 + dsNoise(vec2(x * 2.7, 8.0)) * 0.35;
          if (blade * 1.25 + 0.05 < vInfo.y) discard;
          c *= 0.45 + 0.9 * vInfo.y + 0.25 * (blade - 0.5);
          N = vec3(0.0, 1.0, 0.0);
        }
        float nl = dot(N, uSunDir);
        // grass seen towards the light glows a little
        float through = kind < 0.5 || kind > 2.5 ? 0.25 * pow(max(dot(-V, uSunDir), 0.0), 2.0) : 0.0;
        vec3 light = uSunLight * (max(nl, 0.0) * 0.9 + through) * lit + uSkyLight * (0.62 + 0.38 * N.y) * mix(0.8, 1.0, lit);
        gl_FragColor = finish(c * light);
      }`,
  });
  const leaves = new THREE.ShaderMaterial({
    name: 'LandLeaves',
    uniforms: shared,
    vertexColors: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aCard;
      varying vec3 vWorld;
      varying vec3 vView;
      varying vec3 vColor;
      varying vec3 vCard;
      varying float vTint;
      uniform float uTime;
      uniform float uDist;
      void main() {
        vec4 at = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        w.x += 0.05 * position.y * sin(uTime * 1.6 + (at.x + uDist) * 0.3 + w.y * 0.7);
        vWorld = w.xyz;
        vColor = color;
        vCard = aCard;
        vTint = fract(sin(floor((at.x + uDist) * 2.0 + 0.5) * 12.9 + floor(at.z * 2.0) * 7.7) * 4375.5);
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      OUTSIDE_GLSL +
      /* glsl */ `
      varying vec3 vColor;
      varying vec3 vCard;
      varying float vTint;
      void main() {
        vec3 c = max(vColor, 0.0);
        if (vCard.x > -0.5) {
          // a card is a ragged spray of leaves
          vec2 p = vCard.xy - 0.5;
          vec2 fw = fwidth(vCard.xy);
          float px = max(max(fw.x, fw.y), 1e-5) * 5.0;
          float n = dsNoise(vCard.xy * 5.0 + vCard.z * 63.0);
          float leaf = dsNoise(vCard.xy * vec2(13.0, 17.0) + vCard.z * 91.0);
          float near = 1.0 - smoothstep(0.25, 0.7, px);
          float s = 0.42 - length(p) + (n - 0.5) * 0.42 + (leaf - 0.5) * 0.4 * near;
          if (s < 0.0) discard;
          c *= mix(1.0, 0.72 + 0.56 * leaf, near);
        }
        float lit = sunPatch(vWorld);
        c *= mix(0.5, 1.0, lit) * (0.84 + 0.32 * vTint);
        c *= mix(vec3(1.0), vec3(1.12, 1.0, 0.8), vTint * (1.0 - step(vCard.x, -0.5)) * 0.6);
        gl_FragColor = finish(c);
      }`,
  });
  return { land, leaves };
}

function sheep(b, x, y, z, yaw, k, wool, face) {
  b.at(x, y, z, yaw);
  b.lathe(0, 0.32 * k, 0, [[0.02, 0], [0.26 * k, 0.06 * k], [0.36 * k, 0.24 * k], [0.3 * k, 0.44 * k], [0.02, 0.54 * k]], 7, wool, 1);
  b.lathe(0.3 * k, 0.36 * k, 0, [[0.02, 0], [0.24 * k, 0.08 * k], [0.29 * k, 0.24 * k], [0.02, 0.44 * k]], 6, wool, 1);
  b.box(-0.52 * k, 0.34 * k, 0, 0.26 * k, 0.17 * k, 0.16 * k, face, 1);
  for (const lx of [-0.2, 0.36]) for (const lz of [-0.13, 0.13]) b.box(lx * k, 0.16 * k, lz * k, 0.06 * k, 0.36 * k, 0.06 * k, face, 1);
}

function cow(b, x, y, z, yaw, hide, patch) {
  b.at(x, y, z, yaw);
  b.box(0, 1.0, 0, 1.6, 0.72, 0.6, hide, 1);
  b.box(0.25, 1.05, 0, 0.6, 0.66, 0.63, patch, 1);
  b.box(-1.05, 1.02, 0, 0.6, 0.36, 0.34, patch, 1);
  for (const lx of [-0.62, 0.62]) for (const lz of [-0.2, 0.2]) b.box(lx, 0.35, lz, 0.15, 0.75, 0.15, hide, 1);
}

function house(b, rng, x, y, z, yaw, C, snow) {
  const w = rng.range(8, 12);
  const d = 6;
  const h = rng.range(4.2, 5.4);
  const top = h + 3;
  const wall = rng.pick(C.walls);
  const roof = snow ? [0.82, 0.86, 0.92] : rng.pick(C.roofs);
  const dark = [0.03, 0.035, 0.045];
  b.at(x, y - 0.4, z, yaw);
  b.box(0, h / 2, 0, w, h, d, wall, 1);
  for (const s of [-1, 1]) {
    b.quad([-w / 2 - 0.3, h - 0.25, s * (d / 2 + 0.4)], [w / 2 + 0.3, h - 0.25, s * (d / 2 + 0.4)], [w / 2 + 0.3, top, 0], [-w / 2 - 0.3, top, 0], roof, 1);
    b.quad([s * w / 2, h, -d / 2], [s * w / 2, h, d / 2], [s * w / 2, top - 0.1, 0], [s * w / 2, top - 0.1, 0], wall, 1);
    b.box(s * w * 0.4, top + 0.4, 0, 0.9, 1.7, 0.7, C.walls[0], 1);
  }
  for (let i = 0; i < 4; i++) {
    const wx = lerp(-w * 0.36, w * 0.36, i / 3);
    b.box(wx, h * 0.76, d / 2, 0.9, 1.1, 0.12, dark, 1);
    if (i !== 1) b.box(wx, h * 0.3, d / 2, 1.0, 1.3, 0.12, dark, 1);
    else b.box(wx, 1.1, d / 2, 1.1, 2.2, 0.14, C.door, 1);
  }
  // a lower barn against one end
  b.box(w / 2 + 3, 1.6, -0.3, 6, 3.2, 5, mix3(wall, [0.2, 0.17, 0.14], 0.35), 1);
  b.quad([w / 2, 3.0, 2.6], [w / 2 + 6.3, 3.0, 2.6], [w / 2 + 6.3, 4.8, -0.3], [w / 2, 4.8, -0.3], roof, 1);
}

// A stone viaduct across the far valley.
function viaduct(b, x, z, stone) {
  const span = 17;
  const R = 6.6;
  const deck = 24;
  b.at(x, 2, z, 0.12);
  for (let i = -6; i <= 6; i++) {
    const cx = i * span;
    b.box(cx + span / 2, 6, 0, span - 2 * R, 26, 7, stone, 1);
    const N = 10;
    for (let k = 0; k < N; k++) {
      const a = Math.PI * (1 - k / N);
      const c = Math.PI * (1 - (k + 1) / N);
      const p = (t, r) => [cx + Math.cos(t) * r, 14 + Math.sin(t) * r];
      const [x0, y0] = p(a, R);
      const [x1, y1] = p(c, R);
      b.quad([x0, y0, 3.5], [x1, y1, 3.5], [x1, deck, 3.5], [x0, deck, 3.5], stone, 1);
      b.quad([x0, y0, -3.5], [x1, y1, -3.5], [x1, y1, 3.5], [x0, y0, 3.5], mix3(stone, [0, 0, 0], 0.4), 1);
    }
    b.box(cx, deck + 0.8, 0, span, 1.8, 8, mix3(stone, [0, 0, 0], 0.12), 1);
  }
}

function createCountry({ atmo, rng, noise, P, uniforms }) {
  const scene = new THREE.Scene();
  scene.add(createSky(atmo));
  const mats = landMaterials(atmo, uniforms);
  const C = P.land;
  const light = { sunDir: atmo.uniforms.uSunDir.value, sun: P.sunLight.map((v) => v * 0.8), sky: P.skyLight.map((v) => v * 0.8), ground: P.skyLight.map((v, i) => v * [0.42, 0.46, 0.3][i]) };
  const wood = { rng, light, bark: C.bark, dark: C.leafDark, leaf: C.leaf, tip: C.leafTip, translucency: 0.68 };
  // three kinds of tree, each in a full version for the lineside and a sparer one for the fields
  const [trees, small] = [1, 0.36].map((full) => {
    const n = (cards) => Math.round(cards * full);
    const big = (size) => size * (full < 1 ? 1.5 : 1);
    const build = { ...wood, limbs: full < 1 ? 4 : 7, sides: full < 1 ? 4 : 6, up: 0 };
    return [
      leafyTree({ ...build, trunk: 0.026, cards: n(800), cardSize: big(0.15), puffs: 15, crown: { y: 0.52, r: 0.4, h: 0.44 }, fork: 0.24, puffSize: [0.13, 0.2], droop: 0.75 }),
      leafyTree({ ...build, trunk: 0.022, cards: n(720), cardSize: big(0.13), puffs: 15, crown: { y: 0.48, r: 0.24, h: 0.5 }, fork: 0.16, puffSize: [0.11, 0.17], droop: 1.0 }),
      leafyTree({ ...build, trunk: 0.026, cards: n(780), cardSize: big(0.16), puffs: 14, crown: { y: 0.5, r: 0.5, h: 0.42 }, fork: 0.22, puffSize: [0.14, 0.21], droop: 0.8, leaf: C.leaf2, tip: C.leafTip }),
    ];
  });
  const bush = leafyShrub({ rng, light, dark: C.leafDark, leaf: C.leaf, tip: C.leafTip, puffs: 4, cards: 30, cardSize: 0.36, spread: 0.36 });
  const near = leafyShrub({ rng, light, dark: C.leafDark, leaf: C.leaf2, tip: C.leafTip, puffs: 6, cards: 150, cardSize: 0.19, spread: 0.34 });
  const speck = leafyShrub({ rng, light, dark: C.leafDark, leaf: mix3(C.leaf, C.leafDark, 0.45), puffs: 3, cards: 13, cardSize: 0.6, spread: 0.2, size: [0.22, 0.3], tall: 0.5 });

  const M = new THREE.Matrix4();
  const Q = new THREE.Quaternion();
  const E = new THREE.Euler();
  const S = new THREE.Vector3();
  const O = new THREE.Vector3();
  // spots: [x, y, z, width, height]
  const planted = (geometry, spots) => {
    const mesh = new THREE.InstancedMesh(geometry, mats.leaves, Math.max(1, spots.length));
    spots.forEach(([x, y, z, w, h], i) => mesh.setMatrixAt(i, M.compose(O.set(x, y, z), Q.setFromEuler(E.set(0, rng.range(-0.6, 0.6), 0)), S.set(w * (rng.next() < 0.5 ? -1 : 1), h, w))));
    mesh.count = spots.length;
    mesh.computeBoundingSphere();
    return mesh;
  };
  const chunk = (ground, plants) => {
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(ground, mats.land);
    mesh.geometry.computeBoundingSphere();
    g.add(mesh);
    for (const p of plants) if (p.count) g.add(p);
    return g;
  };
  // a second copy of a chunk shares everything with the first
  const twin = (g) => {
    const out = new THREE.Group();
    for (const m of g.children) {
      let c;
      if (m.isInstancedMesh) {
        c = new THREE.InstancedMesh(m.geometry, m.material, 1);
        c.instanceMatrix = m.instanceMatrix;
        c.count = m.count;
        c.boundingSphere = m.boundingSphere;
      } else c = new THREE.Mesh(m.geometry, m.material);
      out.add(c);
    }
    return out;
  };
  const merged = (parts) => {
    const g = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    return g;
  };

  // --- the lane beside the track
  const nearKinds = ['fence', 'hedge', 'wall', 'wood', 'cutting', 'open', 'hedge2'];
  const nearChunks = nearKinds.map((kind, v) => {
    const L = NEAR.len;
    const cut = kind === 'cutting';
    const h = (x, z) => {
      const e = smoothstep(0, 26, x) * smoothstep(0, 26, L - x);
      let y = canon(z) + e * 0.35 * fbm2(noise, x * 0.05 + v * 40, z * 0.08, 2) * smoothstep(-3, -9, z) * smoothstep(-44, -36, z);
      if (cut) y += e * (5.6 + 1.2 * noise.noise(x * 0.06, v)) * smoothstep(-4.5, -15, z) * smoothstep(-44, -30, z);
      return y;
    };
    const parts = [
      groundGrid(steps(0, L, 40), steps(NEAR.from, NEAR.to, 18, 1.5), h, (x, z) => {
        const ballast = smoothstep(-4.6, -3.4, z);
        // colours agree at the ends too, so that no seam shows between chunks
        const e = smoothstep(0, 20, x) * smoothstep(0, 20, L - x);
        const k = 0.5 + 0.5 * e * noise.noise(x * 0.07 + v * 9, z * 0.12);
        const g = mix3(C.verge, C.fields[0], clamp(k * 0.6 + smoothstep(-16, -30, z) * 0.4, 0, 1));
        // bracken and bramble darken the sides of a cutting
        const rough = cut ? 0.55 * e * smoothstep(-5, -8, z) * smoothstep(-0.25, 0.35, noise.noise(x * 0.16, z * 0.3 + 50)) : 0;
        return [...mix3(mix3(g, C.leafDark, rough), C.ballast, ballast), 0, 0];
      }),
    ];
    const b = builder();
    // tall grass in upright strips
    for (const z of cut ? [-6.4, -7.3] : [-7.6, -8.8, -10.4, -12.6, -15.5, -19]) {
      const n = 32;
      for (let i = 0; i < n; i++) {
        const x0 = (i * L) / n;
        const x1 = ((i + 1) * L) / n;
        const tall = 0.42 + 0.2 * Math.abs(noise.noise(x0 * 0.05, z));
        const zz = z + 0.6 * noise.noise(x0 * 0.1, z * 3);
        const at = (x, up) => [x, h(x, z) - 0.05 + up * tall, zz];
        parts.push(strip([at(x0, 0), at(x1, 0), at(x1, 1), at(x0, 1)], mix3(C.verge, C.straw, (cut ? 0.05 : 0.2) + 0.3 * hash(i + v * 50 + z))));
      }
    }
    // the telegraph line keeps its step from chunk to chunk
    for (let i = 0; i < 4; i++) {
      const x = 20 + i * 40;
      const y = canon(-6.8);
      b.home();
      b.box(x, y + 3.2, -6.8, 0.2, 7.2, 0.2, C.pole, 1);
      for (const a of [4.35, 4.8]) {
        b.box(x, y + a, -6.8, 0.12, 0.13, 1.5, C.pole, 1);
        for (const zz of [-0.62, -0.28, 0.28, 0.62]) b.box(x, y + a + 0.14, -6.8 + zz, 0.09, 0.14, 0.08, [0.75, 0.8, 0.78], 1);
      }
      for (const a of [4.55, 5.0]) {
        for (const zz of [-0.62, 0.62]) {
          const pts = Array.from({ length: 9 }, (_, k) => [x + k * 5, y + a - 0.4 * (1 - Math.pow(k / 4 - 1, 2)), -6.8 + zz]);
          b.rod(pts, 0.008, [0.09, 0.09, 0.1], 1, 0, 3);
        }
      }
    }
    if (kind === 'fence' || kind === 'open') {
      for (let x = 1; x < L; x += 2.5) b.box(x, h(x, -9.8) + 0.55, -9.8, 0.12, 1.25, 0.1, C.post, 1);
      for (const a of [0.45, 0.75, 1.05]) b.box(L / 2, canon(-9.8) + a, -9.8, L, 0.035, 0.03, C.post, 1);
    }
    if (kind === 'wall') {
      for (let x = 0; x < L; x += 2) b.box(x + 1, h(x + 1, -13) + 0.0, -14 + 0.2 * Math.sin(x * 0.12), 2.02, 1.0 + 0.16 * hash(x), 0.55, mix3(C.stone, mix3(C.verge, [0.12, 0.12, 0.1], 0.3), 0.3 + 0.6 * hash(x + 3)), 1);
    }
    parts.push(b.geometry());
    const bushes = [];
    const spots = [[], [], []];
    const put = (x, z, tall) => spots[Math.floor(rng.next() * 3)].push([x, h(x, z), z, tall * rng.range(0.85, 1.15), tall]);
    if (kind.startsWith('hedge')) {
      for (let x = 0.6; x < L; x += 1.15) if (hash(Math.floor(x / 23) + v) > 0.12) bushes.push([x, h(x, -14) - 0.1, -14 + rng.range(-0.3, 0.3), rng.range(1.9, 2.4), rng.range(1.7, 2.4)]);
      for (let i = 0; i < 3; i++) put(rng.range(8, L - 8), -14.5, rng.range(6, 9));
    }
    if (kind === 'wood' || cut) {
      const n = cut ? 22 : 26;
      for (let i = 0; i < n; i++) put(lerp(8, L - 8, (i + rng.range(0, 0.8)) / n), cut ? rng.range(-26, -15) : rng.range(-34, -13), rng.range(8, 13));
      for (let i = 0; i < (cut ? 300 : 70); i++) {
        const x = rng.range(5, L - 5);
        const z = cut ? rng.range(-16, -7.6) : rng.range(-24, -11);
        const k = cut ? 0.72 : 1;
        bushes.push([x, h(x, z) - 0.2, z, k * rng.range(1.2, 2.8), rng.range(1.2, 2.4)]);
      }
    }
    if (!cut && kind !== 'wood') {
      for (let i = 0; i < 9; i++) {
        const x = rng.range(4, L - 4);
        const z = rng.range(-30, -11);
        bushes.push([x, h(x, z) - 0.1, z, rng.range(1, 2.2), rng.range(0.9, 1.8)]);
      }
      put(rng.range(10, L - 10), rng.range(-34, -22), rng.range(7, 10));
    }
    const g = chunk(merged(parts), [...spots.map((s, i) => planted(trees[i], s)), planted(near, bushes)]);
    // how much the trees here take from the light in the carriage
    const shade = Array.from({ length: 41 }, (_, i) => {
      const x = (i * L) / 40;
      let s = (cut ? 0.6 : kind === 'wood' ? 0.45 : 0) * smoothstep(0, 24, x) * smoothstep(0, 24, L - x);
      for (const list of spots) for (const t of list) s += (0.9 * Math.exp(-(((t[0] - x) / (t[3] * 0.4)) ** 2)) * 9) / -t[2];
      return Math.min(s, 0.85);
    });
    return { g, shade };
  });

  // --- fields, farms and the river
  const midKinds = ['pasture', 'river', 'farm', 'copse', 'arable'];
  const midChunks = midKinds.map((kind, v) => {
    const L = MID.len;
    const cols = [0, rng.range(130, 190), rng.range(290, 350), rng.range(440, 500), L];
    const rows = [-44, -92, -168, -270, -430];
    const river = kind === 'river';
    // the river swings in from the far side, comes close, and turns away again
    const riverZ = (x) => -98 - 345 * Math.pow(Math.abs(x - L / 2) / (L / 2), 1.7) + 22 * Math.sin(x * 0.021);
    const h = (x, z) => {
      const e = smoothstep(0, 70, x) * smoothstep(0, 70, L - x) * smoothstep(-44, -75, z) * smoothstep(-430, -370, z);
      let y = canon(z) + e * 5.5 * fbm2(noise, x * 0.0085 + v * 13, z * 0.011, 3);
      if (river) {
        const off = Math.abs(z - riverZ(x));
        const bed = Math.min(-13.2, canon(z) - 2.5);
        y = lerp(bed, y, smoothstep(14, 50, off) * 1);
      }
      return y;
    };
    const tone = Array.from({ length: 16 }, () => rng.next());
    const parts = [
      groundGrid(steps(0, L, 90), steps(MID.from, MID.to, 46, 1.35), h, (x, z) => {
        const i = cols.findIndex((c, k) => k && x <= c) - 1;
        const j = rows.findIndex((c, k) => k && z >= c) - 1;
        const q = tone[Math.max(i, 0) * 4 + Math.max(j, 0)];
        let f = kind === 'arable' && j > 0 && q < 0.75 ? mix3(C.fields[2], C.fields[3], q) : q < 0.7 ? mix3(C.fields[0], C.fields[1], q / 0.7) : C.fields[2];
        const edge = Math.min(smoothstep(0, 24, x), smoothstep(0, 24, L - x), smoothstep(-44, -56, z));
        f = mix3(C.fields[0], f, edge);
        if (river) f = mix3(C.shore, f, smoothstep(15, 27, Math.abs(z - riverZ(x))));
        return [...f, 0, q > 0.45 ? edge : 0];
      }),
    ];
    const b = builder();
    const hedges = [];
    const spots = [[], [], []];
    const tree = (x, z, tall) => spots[Math.floor(rng.next() * 3)].push([x, h(x, z) - 0.2, z, tall * rng.range(0.85, 1.15), tall]);
    const dry = (x, z) => !river || Math.abs(z - riverZ(x)) > 30;
    const hedge = (x0, z0, x1, z1) => {
      const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2.7);
      for (let i = 0; i <= n; i++) {
        const x = lerp(x0, x1, i / n) + rng.range(-0.4, 0.4);
        const z = lerp(z0, z1, i / n) + 3.5 * Math.sin(i * 0.11 + v) * Math.min(1, i / 8, (n - i) / 8);
        if (!dry(x, z)) continue;
        if (rng.next() < 0.035) tree(x, z, rng.range(7, 12));
        hedges.push([x, h(x, z) - 0.15, z, rng.range(3.2, 4.4), rng.range(1.8, 2.8)]);
      }
    };
    for (let j = 1; j < rows.length - 1; j++) hedge(0, rows[j], L, rows[j]);
    for (let i = 1; i < cols.length - 1; i++) {
      for (let j = 0; j < rows.length - 1; j++) {
        const skew = rng.range(-22, 22);
        if (j === 0 && rng.next() < 0.5) continue;
        if (kind === 'farm' && j === 1) {
          // dry stone wall
          for (let k = 0; k < 40; k++) {
            const x = cols[i] + (skew * k) / 40;
            const z = lerp(rows[j], rows[j + 1], k / 40);
            b.at(x, h(x, z) + 0.4, z);
            b.box(0, 0, 0, 0.6, 1.3, 2.1, C.stone, 1);
          }
        } else hedge(cols[i], rows[j], cols[i] + skew, rows[j + 1]);
      }
    }
    if (kind === 'copse') {
      for (let i = 0; i < 46; i++) {
        const a = rng.range(0, 6.28);
        const r = Math.sqrt(rng.next());
        tree(330 + Math.cos(a) * r * 95, -215 + Math.sin(a) * r * 34, rng.range(9, 15));
      }
    }
    for (let i = 0; i < 9; i++) {
      const x = rng.range(20, L - 20);
      const z = rng.range(-400, -60);
      if (dry(x, z)) tree(x, z, rng.range(7, 13));
    }
    if (kind === 'farm') {
      const x = rng.range(250, 330);
      house(b, rng, x, h(x, -205), -205, 0.35, C, P.snow);
      house(b, rng, x + 26, h(x + 26, -222), -222, -0.5, C, P.snow);
      for (let i = 0; i < 9; i++) tree(x + rng.range(-34, 58), rng.range(-250, -234), rng.range(8, 13));
    }
    if (kind === 'copse' || river) {
      const x = river ? 505 : 120;
      house(b, rng, x, h(x, -190), -190, 0.3, C, P.snow);
      for (let i = 0; i < 4; i++) tree(x + rng.range(-20, 26), rng.range(-214, -200), rng.range(8, 12));
    }
    const flock = (n, x0, z0, w, d, each) => {
      for (let i = 0; i < n; i++) {
        const x = x0 + rng.range(-w, w);
        const z = z0 + rng.range(-d, d);
        if (dry(x, z)) each(x, h(x, z), z);
      }
    };
    if (kind === 'pasture' || kind === 'farm') flock(34, 230, -72, 90, 15, (x, y, z) => sheep(b, x, y, z, rng.range(0, 6.28), rng.range(1.25, 1.6), C.wool, [0.06, 0.05, 0.05]));
    if (kind === 'pasture' || river) flock(12, 400, -80, 70, 14, (x, y, z) => cow(b, x, y, z, rng.range(0, 6.28), rng.pick([[0.62, 0.58, 0.5], [0.25, 0.1, 0.05]]), rng.pick([[0.05, 0.04, 0.04], [0.32, 0.14, 0.07]])));
    if (river) {
      const n = 60;
      for (let i = 0; i < n; i++) {
        const [x0, x1] = [(i * L) / n, ((i + 1) * L) / n];
        const e = (x, s) => [x, Math.min(-11.4, canon(riverZ(x)) - 1.1), riverZ(x) + s * 24];
        b.home();
        b.quad(e(x0, 1), e(x1, 1), e(x1, -1), e(x0, -1), [0, 0, 0], 2);
      }
      // willows and alders along the bank
      for (let i = 0; i < 26; i++) {
        const x = rng.range(60, L - 60);
        tree(x, riverZ(x) + (rng.next() < 0.7 ? -1 : 1) * rng.range(24, 32), rng.range(6, 10));
      }
    }
    parts.push(b.geometry());
    return chunk(merged(parts), [...spots.map((s, i) => planted(small[i], s)), planted(bush, hedges)]);
  });

  // --- the hills: a ring of chunks in a fixed order, long enough not to be recognised
  const ringLen = FAR.len * FAR.count;
  const ring = (x, z, size, seed) => {
    const a = (x / ringLen) * Math.PI * 2;
    const r = ringLen / (Math.PI * 2 * size);
    return noise.noise3d(Math.cos(a) * r + seed, Math.sin(a) * r, z / size);
  };
  const hill = (x, z) => {
    const on = smoothstep(-430, -640, z);
    const far = smoothstep(-700, -2100, z);
    return canon(z) + on * ((16 + 46 * far) * ring(x, z, 620, 3) + (5 + 16 * far) * ring(x, z, 210, 9) + 26 * far * Math.abs(ring(x, z, 900, 20)));
  };
  const farChunks = Array.from({ length: FAR.count }, (_, k) => {
    const x0 = k * FAR.len;
    const h = (x, z) => hill(x + x0, z);
    const parts = [groundGrid(steps(0, FAR.len, 42), steps(FAR.from, FAR.to, 40, 1.3), h, (x) => [0.1, 0.2, 0.1, 5, x + x0])];
    const spots = [];
    const put = (x, z, s) => x >= 0 && x < FAR.len && spots.push([x, h(x, z) - 0.6, z, s * rng.range(0.9, 1.3), s]);
    for (let r = 0; r < 12; r++) {
      const z = FAR.from - r * FIELD.d;
      for (let x = rng.range(0, 14); x < FAR.len; x += rng.range(9, 34) * (1 + r * 0.08)) put(x, z + rng.range(-3, 3), rng.range(6, 11));
      for (let c = 0; c < 6; c++) {
        const x = (c - rowShift(r)) * FIELD.w - (x0 % FIELD.w);
        for (let d = 0; d < FIELD.d; d += rng.range(9, 32)) put(x + rng.range(-2, 2), z - d, rng.range(6, 11));
      }
    }
    // woods lie in the folds
    for (let i = 0; i < 900; i++) {
      const x = rng.range(0, FAR.len);
      const z = -470 - 1900 * Math.pow(rng.next(), 1.5);
      if (ring(x + x0, z, 260, 40) > 0.3) put(x, z, rng.range(9, 15));
    }
    const b = builder();
    if (k === 1 || k === 5) viaduct(b, 420, -640, C.stone);
    for (let i = 0; i < 3; i++) {
      const x = rng.range(40, FAR.len - 40);
      const z = rng.range(-1100, -560);
      house(b, rng, x, h(x, z), z, rng.range(-0.5, 0.5), C, P.snow);
    }
    parts.push(b.geometry());
    return chunk(merged(parts), [planted(speck, spots)]);
  });

  // --- mountains on the skyline
  const RANGE = 26000;
  const peak = (x, z) => {
    const a = (x / RANGE) * Math.PI * 2;
    const u = Math.cos(a) * 1.7;
    const w = Math.sin(a) * 1.7;
    const body = smoothstep(-4200, -6800, z) * (1 - 0.55 * smoothstep(-7600, -9600, z));
    return 120 + body * P.peaks * (0.34 + 0.42 * fbm2(noise, u * 1.5 + 5, w * 1.5 + z * 0.0001, 2) + 0.62 * ridged2(noise, u * 1.35 + z * 0.00016, w * 1.35 + z * 0.00022, 6));
  };
  const range = groundGrid(steps(0, RANGE, 260), steps(-4200, -9600, 20), peak, (x, z) => {
    const y = peak(x, z);
    const top = smoothstep(P.snowline, P.snowline + 260, y + 130 * noise.noise(x * 0.004, z * 0.004));
    const slope = Math.abs(peak(x + 60, z) - peak(x - 60, z)) / 120;
    return [...mix3(mix3(C.fields[4], C.rock, clamp(slope * 1.1, 0, 1)), [0.8, 0.85, 0.92], top * (1 - 0.35 * clamp(slope, 0, 1))), 1, 0];
  });
  const ranges = [0, 1].map(() => {
    const m = new THREE.Mesh(range, mats.land);
    m.frustumCulled = false;
    scene.add(m);
    return m;
  });

  // The dealer: which chunk lies in slot k of each lane.
  const pool = (chunks, copies) =>
    chunks.map((c) => {
      const list = [c, ...Array.from({ length: copies - 1 }, () => twin(c))];
      for (const g of list) {
        g.visible = false;
        scene.add(g);
      }
      return list;
    });
  const pools = { near: pool(nearChunks.map((c) => c.g), 3), mid: pool(midChunks, 3), far: pool(farChunks, 2) };
  const tunnelAt = (i) => (i < 0 ? null : { from: 1420 + i * 3100 + hash(i + 3) * 900, len: 130 + 120 * hash(i + 8) });
  const inCutting = (k) => {
    const x = k * NEAR.len;
    for (const i of [Math.floor((x - 1420) / 3100) - 1, Math.floor((x - 1420) / 3100), Math.floor((x - 1420) / 3100) + 1]) {
      const t = tunnelAt(i);
      if (t && x + NEAR.len > t.from - 60 && x < t.from + t.len + 60) return true;
    }
    return false;
  };
  const nearPick = (k) => {
    if (inCutting(k)) return 4;
    const deal = [0, 1, 5, 2, 6, 3, 0, 5, 1, 4, 5];
    const raw = (n) => deal[Math.floor(hash(n * 1.7 + P.deal) * deal.length)];
    const a = raw(k);
    return a === raw(k - 1) ? 5 - (a === 5 ? 5 : 0) : a;
  };
  const midPick = (k) => {
    // walk the kinds in rounds, each round shuffled its own way
    const round = Math.floor(k / 5);
    const step = 1 + Math.floor(hash(round + P.deal) * 4);
    return (((k - round * 5) * step + Math.floor(hash(round * 3.3 + 1) * 5)) % 5 + 5) % 5;
  };
  const deal = (lane, list, dist, reach, pick) => {
    for (const p of list) for (const g of p) g.visible = false;
    for (let k = Math.floor((dist - reach) / lane.len); k <= Math.floor((dist + reach) / lane.len); k++) {
      const g = list[pick(k)].find((m) => !m.visible);
      if (!g) continue;
      g.visible = true;
      g.position.x = k * lane.len - dist;
    }
  };

  return {
    scene,
    tunnelAt,
    move(dist, spread) {
      deal(NEAR, pools.near, dist, 46 * spread + 4, nearPick);
      deal(MID, pools.mid, dist, 430 * spread + 10, midPick);
      deal(FAR, pools.far, dist, 2700 * spread, (k) => ((k % FAR.count) + FAR.count) % FAR.count);
      const base = Math.floor(dist / RANGE);
      ranges[0].position.x = base * RANGE - dist;
      ranges[1].position.x = (dist - base * RANGE > RANGE / 2 ? base + 1 : base - 1) * RANGE - dist;
    },
    shade(x) {
      const k = Math.floor(x / NEAR.len);
      const list = nearChunks[nearPick(k)].shade;
      const f = ((x - k * NEAR.len) / NEAR.len) * 40;
      const i = Math.min(39, Math.floor(f));
      return lerp(list[i], list[i + 1], f - i);
    },
    dispose() {
      const seen = new Set();
      scene.traverse((o) => {
        if (o.geometry && !seen.has(o.geometry)) o.geometry.dispose();
        if (o.geometry) seen.add(o.geometry);
        if (o.isInstancedMesh) o.dispose();
        o.material?.dispose?.();
      });
    },
  };
}

// an upright strip of grass: `extra` runs from 0 at the roots to 1 at the tips
function strip([a, b, c, d], color) {
  const g = new THREE.BufferGeometry();
  const p = [a, b, c, a, c, d];
  const up = [0, 0, 1, 0, 1, 1];
  g.setAttribute('position', new THREE.Float32BufferAttribute(p.flat(), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(p.flatMap(() => [0, 1, 0]), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(p.flatMap(() => color), 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(up.flatMap((u) => [3, u]), 2));
  return g;
}

// ---------------------------------------------------------------------------------------------
// The pane

function createPane(uniforms, W, bottom, top) {
  const g = new THREE.PlaneGeometry(W * 2 + 0.06, top - bottom + 0.06);
  g.translate(0, (top + bottom) / 2, 0);
  const material = new THREE.ShaderMaterial({
    name: 'Pane',
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vP;
      varying vec4 vClip;
      void main() {
        vP = (modelMatrix * vec4(position, 1.0)).xyz;
        vClip = projectionMatrix * viewMatrix * vec4(vP, 1.0);
        gl_Position = vClip;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform sampler2D uView;
      uniform sampler2D uMirror;
      uniform float uTime;
      uniform float uBlur;      // how far something four metres away smears, in screen widths
      uniform float uAspect;
      uniform float uDist;
      uniform vec4 uTunnel;     // where the tunnel begins and ends, the same for the one after
      uniform float uDark;      // 0 in the open, 1 deep inside
      uniform float uMirrorOn;
      uniform float uRain;
      uniform vec3 uSkyLight;
      uniform vec3 uLampLight;
      uniform vec4 uOpening;    // half width, bottom, top
      uniform float uFrost;
      varying vec3 vP;
      varying vec4 vClip;

      vec2 hash2(vec2 p) { return vec2(dsHash12(p), dsHash12(p + 71.3)); }

      // A drop bends the view like a little lens: xy the slope of its surface, z how much of it there is.
      vec3 bead(vec2 d, float r) {
        float q = length(d) / r;
        return q < 1.0 ? vec3(d / r * (0.35 + 0.65 * q * q), smoothstep(1.0, 0.82, q)) : vec3(0.0);
      }
      vec3 restingDrops(vec2 p, float cells, float amount) {
        vec2 q = p * cells;
        vec2 id = floor(q);
        vec2 h = hash2(id + cells);
        float age = fract(uTime * (0.02 + 0.05 * h.x) + h.y * 7.0);
        float r = (0.10 + 0.24 * h.y * h.y) * smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(0.8, 1.0, age));
        if (h.x > amount || r < 0.02) return vec3(0.0);
        vec2 d = fract(q) - 0.5 - (hash2(id + 5.0) - 0.5) * (0.9 - 2.0 * r);
        d.y *= 0.86;
        return bead(d, r);
      }
      // Drops that have grown too heavy run down and back along the glass and leave a broken trail.
      vec3 runningDrops(vec2 p, float cells, float speed) {
        vec2 q = vec2(p.x * 0.8 + p.y * 0.6, -p.x * 0.6 + p.y * 0.8) * cells;
        float lane = floor(q.x);
        float h = dsHash12(vec2(lane, cells));
        float len = 7.0;
        float t = uTime * speed * (0.6 + 0.8 * h) + h * 40.0;
        t += 0.5 * sin(t * 1.3) + 0.22 * sin(t * 3.1); // stop and go
        float y = q.y + t;
        float cell = floor(y / len);
        float f = y - cell * len;
        float h2 = dsHash12(vec2(lane + 0.5, cell));
        if (h2 > 0.62 * uRain) return vec3(0.0);
        float x = fract(q.x) - 0.5 - (h2 / 0.62 - 0.5) * 0.4 - 0.07 * sin(q.y * 1.9 + h * 9.0) - 0.04 * sin(q.y * 4.3);
        vec3 head = bead(vec2(x, (f - 0.5) * 0.7), 0.19);
        if (head.z > 0.0) return head;
        float along = (f - 0.5) / (len - 0.8);
        if (along < 0.0 || along > 1.0) return vec3(0.0);
        float w = 0.075 * (1.0 - along);
        // the trail: a wet film, with beads left standing in it
        float by = q.y * 2.6;
        vec3 left = bead(vec2(x, (fract(by) - 0.5) / 2.6 * 1.1), (0.05 + 0.06 * dsHash12(vec2(lane, floor(by)))) * (1.0 - along * 0.7));
        if (left.z > 0.0) return left;
        return vec3(x / max(w, 0.01) * 0.25, 0.0, 0.35 * (1.0 - smoothstep(w * 0.6, w + 0.02, abs(x))));
      }

      vec3 blurred(vec2 uv) {
        vec4 mid = texture2D(uView, uv);
        vec3 sum = vec3(0.0);
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        const int N = 18;
        float reach = uBlur * 0.62;
        for (int i = 0; i < N; i++) {
          float o = ((float(i) + jitter) / float(N) - 0.5) * 2.0;
          o *= abs(o); // more samples close by
          vec4 s = texture2D(uView, vec2(clamp(uv.x + o * reach, 0.001, 0.999), uv.y));
          // a sample counts when it moves fast enough to have crossed this pixel
          float w = 1.0 - smoothstep(0.3, 0.7, abs(o) * reach / max(s.a * uBlur, 1e-5));
          sum += mix(mid.rgb, s.rgb, w);
        }
        return sum / float(N);
      }

      void main() {
        vec2 uv = vClip.xy / vClip.w * 0.5 + 0.5;
        vec2 p = vP.xy;
        vec3 drop = vec3(0.0);
        if (uRain > 0.0) {
          drop = runningDrops(p, 15.0, 1.25);
          if (drop.z <= 0.0) drop = runningDrops(p + 3.7, 27.0, 1.0);
          if (drop.z <= 0.0) drop = restingDrops(p, 34.0, 0.5 * uRain);
          if (drop.z <= 0.0) drop = restingDrops(p + 1.3, 78.0, 0.7 * uRain);
        }
        vec3 clear = vec3(0.0);
        // a thin wet film softens everything a little and ripples it
        vec2 film = uRain * 0.0035 * (vec2(dsNoise(p * vec2(30.0, 14.0) + vec2(uTime * 0.9, uTime * 0.7)), dsNoise(p * vec2(26.0, 17.0) + 9.0)) - 0.5);
        if (drop.z < 0.99) clear = blurred(uv + film);
        vec3 c = clear;
        if (drop.z > 0.0) {
          vec2 at = uv - drop.xy * vec2(0.10 / max(uAspect, 0.4) * 1.4, 0.17);
          vec3 inside = texture2D(uView, clamp(at, 0.002, 0.998)).rgb;
          inside = mix(inside, texture2D(uView, clamp(at + vec2(0.012, 0.006), 0.002, 0.998)).rgb, 0.5);
          // dark towards the top edge, a spark of sky near the bottom
          float rim = dot(drop.xy, vec2(0.25, 0.97));
          inside *= 1.0 - 0.55 * smoothstep(0.35, 1.0, rim) ;
          inside += uSkyLight * 0.35 * smoothstep(0.45, 0.85, -rim) * smoothstep(1.05, 0.8, length(drop.xy));
          c = mix(clear, inside, drop.z);
        }

        // tunnel: a brick wall just outside, worked out where the line of sight meets it
        vec3 dir = vP - cameraPosition;
        float k = (-2.5 - cameraPosition.z) / min(dir.z, -0.05);
        vec2 wall = cameraPosition.xy + dir.xy * k;
        float x = wall.x + uDist;
        float in1 = smoothstep(uTunnel.x - 0.5, uTunnel.x + 0.5, x) * (1.0 - smoothstep(uTunnel.y - 0.5, uTunnel.y + 0.5, x));
        if (in1 > 0.0) {
          float gap = min(x - uTunnel.x, uTunnel.y - x);
          float course = dsNoise(vec2(x * 0.5, wall.y * 13.0)) * 0.6 + dsNoise(vec2(x * 1.4, wall.y * 31.0)) * 0.4;
          vec3 brick = mix(vec3(0.05, 0.035, 0.03), vec3(0.13, 0.09, 0.07), course);
          vec3 c2 = brick * (uSkyLight * 0.9 * exp(-max(gap, 0.0) * 0.16) + uLampLight * 0.10 * exp(-dot(wall - vec2(0.0, 1.0), wall - vec2(0.0, 1.0)) * 0.12));
          // dressed stone round the mouth, and a small lamp every so often
          c2 = mix(uSkyLight * vec3(0.34, 0.32, 0.29) * (0.7 + 0.5 * course), c2, smoothstep(0.7, 1.4, gap));
          float lx = mod(x, 24.0) - 12.0;
          c2 += vec3(1.0, 0.66, 0.3) * (1.3 * exp(-lx * lx * 2.0 - pow(abs(wall.y - 2.1) * 9.0, 2.0)) + 0.05 * exp(-abs(lx) * 0.7) * course) * smoothstep(3.0, 8.0, gap);
          c = mix(c, c2, in1 * (1.0 - 0.35 * drop.z));
        }

        // the compartment, mirrored
        if (uMirrorOn > 0.0) {
          vec2 m = vec2(1.0 - uv.x, uv.y) + film * 2.0 + drop.xy * 0.01;
          vec3 room = texture2D(uMirror, m).rgb * 0.7 + texture2D(uMirror, m + vec2(0.006, 0.003)).rgb * 0.3;
          c += room * uMirrorOn;
        }

        // mist and dust gather in the corners
        vec2 q = vec2(abs(p.x) - uOpening.x, max(uOpening.y - p.y, p.y - uOpening.z));
        float edge = max(q.x, q.y);
        float corner = length(max(q + 0.17, 0.0));
        float breath = smoothstep(0.06, 0.26, corner + 0.05 * dsNoise(p * 24.0) + 0.02 * dsNoise(p * 90.0));
        c = mix(c, uSkyLight * 0.42 * (1.0 - uDark) + c * 0.5, breath * (0.12 + 0.3 * uRain + uFrost));
        if (uFrost > 0.0) {
          float fern = dsNoise(p * 60.0 + 3.0 * dsNoise(p * 19.0)) * 0.6 + dsNoise(p * 170.0) * 0.4;
          float ice = smoothstep(0.42, 0.85, fern + corner * 3.2 - 0.32);
          c = mix(c, uSkyLight * (0.35 + 0.5 * fern) * (1.0 - 0.8 * uDark) + c * 0.3, ice * 0.8 * uFrost);
        }
        c *= 1.0 - 0.35 * smoothstep(-0.03, 0.0, edge);
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
  });
  return new THREE.Mesh(g, material);
}

// ---------------------------------------------------------------------------------------------
// The compartment. Surface kinds: 0 plain, 1 varnished wood (extra: grain runs 0 across, 1 up),
// 2 brass, 3 plush, 4 china, 5 tea, 6 paper, 7 curtain, 8 lampshade.

function skin(nu, nv, at, color, kind, extra = 0) {
  const pos = [];
  const nor = [];
  const col = [];
  const inf = [];
  const P = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) P.push(at(i / nu, j / nv));
  const id = (i, j) => clamp(i, 0, nu) * (nv + 1) + clamp(j, 0, nv);
  const N = P.map((_, k) => {
    const i = Math.floor(k / (nv + 1));
    const j = k % (nv + 1);
    const a = P[id(i - 1, j)], b = P[id(i + 1, j)], c = P[id(i, j - 1)], d = P[id(i, j + 1)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n);
    return l > 1e-12 ? n.map((q) => q / l) : [0, 0, 1];
  });
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      for (const k of [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i, j + 1)]) {
        pos.push(P[k][0], P[k][1], P[k][2]);
        nor.push(...N[k]);
        col.push(...(typeof color === 'function' ? color((k - (k % (nv + 1))) / (nv + 1) / nu, (k % (nv + 1)) / nv) : color));
        inf.push(kind, extra);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 2));
  return g;
}

// a point and outward direction along a rounded rectangle, u from 0 to 1
function roundRect(u, w, y0, y1, r) {
  const sides = [2 * w - 2 * r, (Math.PI / 2) * r, y1 - y0 - 2 * r, (Math.PI / 2) * r];
  const total = 2 * (sides[0] + sides[1] + sides[2] + sides[3]);
  let s = (((u % 1) + 1) % 1) * total;
  const flip = s >= total / 2;
  if (flip) s -= total / 2;
  let x, y, nx, ny;
  if (s < sides[0]) [x, y, nx, ny] = [-w + r + s, y0, 0, -1];
  else if ((s -= sides[0]) < sides[1]) {
    const a = s / r;
    [nx, ny] = [Math.sin(a), -Math.cos(a)];
    [x, y] = [w - r + nx * r, y0 + r + ny * r];
  } else if ((s -= sides[1]) < sides[2]) [x, y, nx, ny] = [w, y0 + r + s, 1, 0];
  else {
    const a = (s - sides[2]) / r;
    [nx, ny] = [Math.cos(a), Math.sin(a)];
    [x, y] = [w - r + nx * r, y1 - r + ny * r];
  }
  return flip ? [-x, y0 + y1 - y, -nx, -ny] : [x, y, nx, ny];
}

function createRoom(uniforms, P, narrow, W, bottom, top) {
  const C = P.room;
  const parts = [];
  const wood = C.wood;
  const dark = mix3(wood, [0, 0, 0], 0.35);
  const brass = [0.86, 0.6, 0.26];
  const b = builder();

  // wall round the window, with a sunk panel below
  const X = 2.4;
  const out = 0.05;
  b.quad([-X, -0.2, 0.0], [X, -0.2, 0], [X, bottom - out, 0], [-X, bottom - out, 0], wood, 1, 0);
  b.quad([-X, top + out, 0], [X, top + out, 0], [X, 2.9, 0], [-X, 2.9, 0], wood, 1, 0);
  for (const s of [-1, 1]) {
    const [a, c] = s < 0 ? [-X, -W - out] : [W + out, X];
    b.quad([a, bottom - out, 0], [c, bottom - out, 0], [c, top + out, 0], [a, top + out, 0], wood, 1, 1);
  }
  const moulding = (w, y0, y1, r, profile, color, kind, n = 300) =>
    skin(n, profile.length - 1, (u, v) => {
      const [x, y, nx, ny] = roundRect(u, w, y0, y1, r);
      const [o, z] = profile[Math.round(v * (profile.length - 1))];
      return [x + nx * o, y + ny * o, z];
    }, color, kind, 0);
  parts.push(moulding(W, bottom, top, 0.075, [[-0.012, -0.03], [-0.012, 0.004], [-0.004, 0.012], [0.006, 0.013], [0.012, 0.022], [0.03, 0.036], [0.05, 0.036], [0.058, 0.026], [0.07, 0.026], [0.082, 0.016], [0.09, 0.0]], mix3(wood, [0.5, 0.22, 0.08], 0.15), 1));
  parts.push(moulding(W - 0.012, bottom + 0.012, top - 0.012, 0.066, [[-0.012, -0.012], [-0.009, -0.004], [0.002, -0.002]], brass, 2));
  // the opening light at the top, with its catches
  const bar = top - 0.21 * (top - bottom);
  b.box(0, bar, -0.01, W * 2, 0.034, 0.036, mix3(wood, dark, 0.4), 1, 0);
  b.box(0, bar + 0.017, -0.004, W * 2, 0.005, 0.03, brass, 2);
  b.box(0, (bar + top) / 2, 0.0, 0.026, top - bar, 0.03, dark, 1, 1);
  for (const x of [-W * 0.5, W * 0.5]) {
    // a turned knob on a round plate, with a short lever
    b.at(x, bar, 0.008, 0, Math.PI / 2);
    b.lathe(0, 0, 0, [[0.021, 0], [0.021, 0.003], [0.017, 0.006], [0.008, 0.007], [0.007, 0.016], [0.011, 0.02], [0.012, 0.025], [0.008, 0.03], [0, 0.031]], 22, brass, 2);
    b.home();
    b.rod([[x, bar, 0.022], [x + 0.022, bar + 0.004, 0.024], [x + 0.044, bar + 0.002, 0.024]], 0.0045, brass, 2, 0, 8);
  }
  // sill, and the panel under it
  parts.push(skin(2, 8, (u, v) => {
    const a = v * Math.PI;
    return [lerp(-W - 0.13, W + 0.13, u), bottom - 0.078 - 0.016 * Math.cos(a) * -1, 0.0 + 0.085 * Math.pow(Math.sin(a), 0.35)];
  }, mix3(wood, [0.5, 0.22, 0.08], 0.15), 1, 0));
  parts.push(moulding(W * 0.95, 0.12, bottom - 0.2, 0.02, [[0, 0.002], [0.008, 0.014], [0.02, 0.012], [0.03, 0.002]], dark, 1, 60));

  // the folding table on its brass strut
  const half = lerp(0.62, 0.41, narrow);
  const deep = 0.47;
  const th = 0.026;
  const edge = (u) => {
    // outline from the wall, round the front, back to the wall
    const r = 0.09;
    const run = [deep - r - 0.02, (Math.PI / 2) * r, 2 * (half - r), (Math.PI / 2) * r, deep - r - 0.02];
    let s = u * run.reduce((a, q) => a + q, 0);
    if (s < run[0]) return [-half, 0.02 + s, -1, 0];
    if ((s -= run[0]) < run[1]) return [-half + r - r * Math.cos(s / r), deep - r + r * Math.sin(s / r), -Math.cos(s / r), Math.sin(s / r)];
    if ((s -= run[1]) < run[2]) return [-half + r + s, deep, 0, 1];
    if ((s -= run[2]) < run[3]) return [half - r + r * Math.sin(s / r), deep - r + r * Math.cos(s / r), Math.sin(s / r), Math.cos(s / r)];
    return [half, deep - r - (s - run[3]), 1, 0];
  };
  const slab = skin(60, 1, (u, v) => {
    const [x, z] = edge(u);
    return v > 0.5 ? [x, TABLE, z] : [0, TABLE, 0.02];
  }, C.table, 1, 0);
  for (let i = 0; i < slab.attributes.normal.count; i++) slab.attributes.normal.setXYZ(i, 0, 1, 0);
  parts.push(slab);
  parts.push(skin(60, 5, (u, v) => {
    const [x, z, nx, nz] = edge(u);
    const a = v * Math.PI;
    return [x + nx * 0.007 * Math.sin(a), TABLE - th / 2 + Math.cos(a) * (th / 2), z + nz * 0.007 * Math.sin(a)];
  }, brass, 2));
  b.rod([[0, 0.3, 0.03], [0, TABLE - 0.03, 0.34]], 0.011, brass, 2, 0, 10);

  // cup, saucer and spoon
  const cup = { x: lerp(0.13, 0.1, narrow), z: 0.31 };
  const lamp = { x: lerp(0.47, 0.3, narrow), z: 0.13 };
  const book = { x: lerp(-0.25, -0.17, narrow), z: 0.31, turn: 0.16 };
  const china = [0.86, 0.84, 0.79];
  const blue = C.accent;
  b.home();
  b.lathe(cup.x, TABLE, cup.z, [[0.0, 0.004], [0.03, 0.004], [0.034, 0.002], [0.036, 0.006], [0.058, 0.011], [0.074, 0.0185], [0.076, 0.0195], [0.074, 0.0205], [0.055, 0.0135], [0.034, 0.0085], [0.0, 0.0085]], 44, [china, china, china, china, china, blue, blue, blue, china, china, china], 4);
  const cy = TABLE + 0.0085;
  b.lathe(cup.x, cy, cup.z, [[0.021, 0], [0.023, 0.005], [0.022, 0.008], [0.031, 0.018], [0.0385, 0.032], [0.0425, 0.048], [0.0445, 0.062], [0.0455, 0.068], [0.0445, 0.0695], [0.0432, 0.068], [0.041, 0.05], [0.034, 0.03]], 44, [china, china, china, china, china, china, blue, blue, china, china, china, china], 4);
  b.rod(Array.from({ length: 13 }, (_, i) => {
    const a = lerp(1.45, -1.35, i / 12);
    return [cup.x + 0.040 + 0.026 * Math.cos(a), cy + 0.038 + 0.021 * Math.sin(a), cup.z + 0.012];
  }), 0.0036, china, 4, 0, 8);
  b.lathe(cup.x, cy + 0.057, cup.z, [[0.0425, 0], [0.028, 0.0002], [0.014, 0.0002], [0.0, 0.0002]], 40, [0.35, 0.13, 0.03], 5);
  b.rod([[cup.x - 0.062, TABLE + 0.021, cup.z + 0.022], [cup.x - 0.02, TABLE + 0.018, cup.z + 0.052], [cup.x + 0.03, TABLE + 0.019, cup.z + 0.066], [cup.x + 0.066, TABLE + 0.025, cup.z + 0.069]], 0.0021, [0.8, 0.78, 0.74], 2, 0, 6);
  parts.push(skin(10, 10, (u, v) => {
    const a = v * Math.PI * 2;
    return [cup.x - 0.068 + Math.cos(a) * 0.014 * u, TABLE + 0.0225 + 0.003 * (u * u), cup.z + 0.017 + Math.sin(a) * 0.009 * u];
  }, [0.8, 0.78, 0.74], 2));

  // reading lamp: turned brass foot and stem, pleated shade
  const ly = TABLE;
  b.lathe(lamp.x, ly, lamp.z, [[0.0, 0], [0.056, 0], [0.058, 0.004], [0.054, 0.010], [0.038, 0.015], [0.02, 0.021], [0.0125, 0.032], [0.0105, 0.045], [0.0155, 0.052], [0.0155, 0.058], [0.008, 0.065], [0.0068, 0.1], [0.0068, 0.165], [0.0125, 0.172], [0.0125, 0.18], [0.005, 0.186], [0.004, 0.262], [0.008, 0.268], [0.0, 0.278]], 30, brass, 2);
  parts.push(skin(96, 6, (u, v) => {
    const a = u * Math.PI * 2;
    const r = lerp(0.092, 0.048, Math.pow(v, 0.85)) * (1 + 0.018 * Math.cos(a * 32));
    return [lamp.x + Math.cos(a) * r, ly + 0.165 + 0.09 * v, lamp.z - Math.sin(a) * r];
  }, C.shade, 8));
  for (const [r, y] of [[0.0935, 0.165], [0.0495, 0.255]]) b.rod(Array.from({ length: 37 }, (_, i) => [lamp.x + Math.cos((i / 36) * 6.28319) * r, ly + y, lamp.z + Math.sin((i / 36) * 6.28319) * r]), 0.0022, brass, 2, 0, 5);

  // an open book
  const ct = Math.cos(book.turn);
  const st = Math.sin(book.turn);
  const lay = (x, y, z) => [book.x + x * ct + z * st, TABLE + y, book.z - x * st + z * ct];
  for (const s of [-1, 1]) {
    const lift = (u) => 0.004 + 0.010 * Math.pow(Math.sin(Math.min(u * 1.25, 1) * Math.PI), 0.8) * (1 - 0.55 * u) + 0.005 * (1 - u);
    parts.push(skin(16, 2, (u, v) => {
      const q = s > 0 ? u : 1 - u;
      return lay(s * q * 0.135, lift(q), lerp(0.1, -0.1, v));
    }, (u, v) => [s > 0 ? u : 1 - u, v, s > 0 ? 1 : 0], 6));
    // page edges at the front, and the boards underneath
    parts.push(skin(16, 1, (u, v) => {
      const q = s > 0 ? u : 1 - u;
      return lay(s * q * 0.135, lerp(0.003, lift(q), v), 0.1);
    }, [0.78, 0.72, 0.6], 0));
    b.at(...lay(s * 0.071, 0.002, 0), book.turn);
    b.box(0, 0, 0, 0.142, 0.004, 0.214, C.cover, 0);
  }
  b.home();
  // a ribbon marks the place
  parts.push(skin(12, 1, (u, v) => lay(0.004 + 0.02 * Math.sin(u * 3), 0.0085 - 0.0055 * smoothstep(0.55, 0.75, u), lerp(-0.08, 0.145, u) + 0) .map((q, i) => (i === 0 ? q + (v - 0.5) * 0.006 : q)), [0.5, 0.04, 0.05], 0));

  // a little bottle of wild flowers
  const jar = { x: lerp(-0.5, -0.33, narrow), z: 0.12 };
  b.lathe(jar.x, TABLE, jar.z, [[0, 0.001], [0.024, 0.001], [0.028, 0.006], [0.028, 0.05], [0.022, 0.062], [0.012, 0.072], [0.012, 0.086], [0.015, 0.09]], 22, C.jar, 4);
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4;
    const lean = 0.022 + 0.055 * hash(i + 2);
    const tall = 0.15 + 0.1 * hash(i + 5);
    const tip = [jar.x + Math.cos(a) * lean, TABLE + tall, jar.z + Math.sin(a) * lean * 0.7];
    const mid = [jar.x + Math.cos(a) * lean * 0.4, TABLE + tall * 0.6, jar.z + Math.sin(a) * lean * 0.3];
    b.rod([[jar.x, TABLE + 0.06, jar.z], mid, tip], 0.0014, [0.12, 0.24, 0.06], 0, 0, 4);
    const petal = C.flowers[i % C.flowers.length];
    const r = 0.013 + 0.006 * hash(i + 9);
    if (i % 3 === 2) {
      for (let k = 0; k < 7; k++) b.lathe(tip[0] + 0.004 * Math.sin(k * 2.1), tip[1] - k * 0.006, tip[2] + 0.004 * Math.cos(k * 2.1), [[0, -0.004], [0.0045, 0], [0, 0.004]], 5, petal, 0);
    } else {
      const face = [Math.cos(a) * 0.5, 0.5, Math.sin(a) * 0.4 + 0.75];
      const l = Math.hypot(...face);
      const n = new THREE.Vector3(...face).divideScalar(l);
      const t1 = new THREE.Vector3(0, 1, 0).cross(n).normalize();
      const t2 = n.clone().cross(t1);
      const at = (ang, rad, up) => [0, 1, 2].map((q) => tip[q] + (t1.getComponent(q) * Math.cos(ang) + t2.getComponent(q) * Math.sin(ang)) * rad + n.getComponent(q) * up);
      for (let k = 0; k < 8; k++) {
        const c = (k / 8) * 6.283;
        b.quad(at(c, 0.002, 0.001), at(c - 0.3, r * 0.7, 0.003), at(c, r, 0.0015), at(c + 0.3, r * 0.7, 0.003), petal, 0);
      }
      b.lathe(tip[0] + n.x * 0.002, tip[1] + n.y * 0.002 - 0.003, tip[2] + n.z * 0.002, [[0, 0], [0.0045, 0.003], [0, 0.0065]], 7, [0.8, 0.52, 0.08], 0);
    }
    const leaf = [[mid[0], mid[1], mid[2]], [mid[0] + Math.cos(a + 1) * 0.012, mid[1] + 0.014, mid[2] + 0.006], [mid[0] + Math.cos(a + 1) * 0.026, mid[1] + 0.018, mid[2] + 0.01], [mid[0] + Math.cos(a + 1) * 0.014, mid[1] + 0.006, mid[2] + 0.008]];
    b.quad(...leaf, [0.14, 0.27, 0.07], 0);
  }

  // curtains: gathered by a cord, hanging loose above and below it
  for (const s of [-1, 1]) {
    const wide = s < 0 ? lerp(0.34, 0.17, narrow) : lerp(0.2, 0.12, narrow);
    const outer = s * (W + lerp(0.24, 0.13, narrow));
    const tie = bottom + 0.2;
    const folds = s < 0 ? 7 : 5;
    parts.push(skin(folds * 14, 40, (u, v) => {
      const y = lerp(top + 0.12, bottom - 0.55, v);
      const g = Math.exp(-(((y - tie) / (y > tie ? 0.34 : 0.2)) ** 2));
      const w = wide * lerp(1, 0.32, g) * (1 + 0.12 * smoothstep(tie, bottom - 0.5, y));
      const ph = u * folds * Math.PI * 2;
      const deepFold = lerp(0.03, 0.016, g);
      const x = outer - s * w * (s < 0 ? u : 1 - u) + 0.006 * Math.sin(ph * 2 + y * 3);
      return [x, y, 0.085 + deepFold * Math.sin(ph + 0.5 * Math.sin(y * 4 + u * 5)) + 0.012 * g];
    }, C.curtain, 7, s));
    const cx = outer - s * wide * 0.17;
    parts.push(skin(24, 8, (u, v) => {
      const a = u * Math.PI * 2;
      const q = v * Math.PI * 2;
      return [cx + Math.cos(a) * (wide * 0.19 + 0.006 + 0.007 * Math.cos(q)), tie + 0.008 * Math.sin(q) + 0.012 * Math.cos(a) * s, 0.095 - Math.sin(a) * (0.036 + 0.007 * Math.cos(q))];
    }, C.cord, 0));
  }
  b.rod([[-X, top + 0.13, 0.075], [X, top + 0.13, 0.075]], 0.0125, brass, 2, 0, 12);

  // the seats on either side: high rounded backs in patterned plush, with piping
  const seat = lerp(1.02, 0.56, narrow);
  for (const s of [-1, 1]) {
    const inner = s * seat;
    const h = 1.16;
    const thick = 0.24;
    const shape = (a) => {
      // rounded slab, seen end on from the window
      const c = Math.cos(a);
      const q = Math.sin(a);
      const k = 4.5;
      const r = 1 / Math.pow(Math.pow(Math.abs(c), k) + Math.pow(Math.abs(q), k), 1 / k);
      return [c * r, q * r];
    };
    parts.push(skin(80, 26, (u, v) => {
      const [cx, cyy] = shape(u * Math.PI * 2);
      // a flat end, a rounded shoulder, then the long side
      const fill = Math.min(1, v / 0.08);
      const a = clamp((v - 0.08) / 0.3, 0, 1) * (Math.PI / 2);
      const inset = 0.055 * (1 - Math.sin(a));
      const z = v < 0.38 ? 0.09 + 0.055 * (1 - Math.cos(a)) : lerp(0.145, 1.15, (v - 0.38) / 0.62);
      return [inner + s * (thick / 2) + cx * (thick / 2 - inset) * fill, 0.5 + cyy * (h / 2 + 0.08 - inset) * fill, z];
    }, C.plush, 3, s));
    // cushion
    b.box(inner - s * 0.18, 0.4, 0.6, 0.4, 0.14, 1.02, C.plush, 3, s);
  }

  parts.push(b.geometry());
  const near = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());

  // Behind the viewer: only ever seen mirrored in the glass.
  const r = builder();
  r.quad([X, -0.2, 2.75], [-X, -0.2, 2.75], [-X, 2.9, 2.75], [X, 2.9, 2.75], wood, 1, 1);
  r.box(0, 1.0, 2.72, 0.86, 2.1, 0.05, dark, 1, 1);
  r.quad([0.3, 1.0, 2.69], [-0.3, 1.0, 2.69], [-0.3, 1.8, 2.69], [0.3, 1.8, 2.69], [0.16, 0.13, 0.09], 0);
  r.quad([-X, 2.35, 0], [X, 2.35, 0], [X, 2.35, 2.75], [-X, 2.35, 2.75], [0.5, 0.45, 0.36], 0);
  for (const s of [-1, 1]) r.quad([s * 1.75, -0.2, s * 1.4 + 1.4], [s * 1.75, -0.2, -s * 1.4 + 1.4], [s * 1.75, 2.9, -s * 1.4 + 1.4], [s * 1.75, 2.9, s * 1.4 + 1.4], wood, 1, 1);

  const material = new THREE.ShaderMaterial({
    name: 'Compartment',
    side: THREE.DoubleSide,
    vertexColors: true,
    uniforms: {
      ...uniforms,
      uLampAt: { value: new THREE.Vector3(lamp.x, ly + 0.2, lamp.z) },
      // things that stand on the table: x, z, radius, height
      uThings: { value: [new THREE.Vector4(cup.x, cup.z, 0.042, 0.075), new THREE.Vector4(lamp.x, lamp.z, 0.05, 0.02), new THREE.Vector4(jar.x, jar.z, 0.026, 0.1), new THREE.Vector4(lamp.x, lamp.z, 0.075, 0.25)] },
      uCup: { value: new THREE.Vector3(cup.x, cup.z, 0.0425) },
      uBook: { value: new THREE.Vector3(book.x, book.z, book.turn) },
      uPlushB: { value: new THREE.Vector3(...C.plushB) },
      uPlushC: { value: new THREE.Vector3(...C.plushC) },
      uTie: { value: bottom + 0.2 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aInfo;
      uniform float uTime;
      uniform float uTie;
      uniform float uJolt;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vC;
      varying vec2 vInfo;
      void main() {
        vec3 p = position;
        if (aInfo.x > 6.5 && aInfo.x < 7.5) {
          // the curtain swings from its cord as the carriage rocks
          float low = max(uTie - p.y, 0.0);
          float high = max(p.y - uTie, 0.0) * max(uTie + 0.9 - p.y, 0.0);
          p.x += (0.05 * low + 0.02 * high) * sin(uTime * 1.3 + p.y * 2.0) + uJolt * low * 0.6;
          p.z += 0.02 * low * sin(uTime * 1.7 + p.x * 9.0);
        }
        vP = p;
        vN = normal;
        vC = color;
        vInfo = aInfo;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uLampLight;
      uniform vec3 uRoomLight;
      uniform vec3 uLampAt;
      uniform vec4 uThings[4];
      uniform vec3 uCup;
      uniform vec3 uBook;
      uniform vec3 uPlushB;
      uniform vec3 uPlushC;
      uniform vec4 uOpening;
      uniform float uGate;   // how much sun gets past the trees
      uniform float uDay;    // how much sky light gets in
      uniform float uTime;
      uniform float uJolt;
      uniform float uMirrorPass;
      uniform vec4 uLeafGate; // running position of the leaf shadows
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vC;
      varying vec2 vInfo;

      vec3 unit(vec3 v) { return v / max(length(v), 1e-5); }

      // daylight from the window, gathered from six points on it
      vec3 windowLight(vec3 p, vec3 n) {
        float sum = 0.0;
        for (int i = 0; i < 6; i++) {
          vec2 k = vec2(float(i - 3 * (i / 3)) - 1.0, float(i / 3) * 2.0 - 1.0);
          vec3 q = vec3(k.x * uOpening.x * 0.66, mix(uOpening.y, uOpening.z, 0.5 + 0.27 * k.y), -0.03);
          vec3 l = q - p;
          float d2 = dot(l, l) + 0.02;
          l /= sqrt(d2);
          sum += max(dot(n, l), 0.0) * max(-l.z, 0.0) / d2 * (k.y > 0.0 ? 1.25 : 0.75);
        }
        return uSkyLight * uDay * sum * uOpening.x * 0.36;
      }

      float sunThrough(vec3 p) {
        if (uSunDir.z > -0.05 || p.z < -0.02) return 0.0;
        float t = (p.z + 0.02) / -uSunDir.z;
        vec2 h = p.xy + uSunDir.xy * t;
        float soft = 0.006 + 0.02 * t;
        float in1 = smoothstep(-soft, soft, uOpening.x - abs(h.x)) * smoothstep(-soft, soft, h.y - uOpening.y) * smoothstep(-soft, soft, uOpening.z - h.y);
        float bar = uOpening.w;
        in1 *= smoothstep(0.012, 0.018 + soft, abs(h.y - bar));
        if (h.y > bar) in1 *= smoothstep(0.008, 0.014 + soft, abs(h.x));
        // branches outside break the light into flecks that run through the carriage
        float leaf = dsNoise(vec2(h.x * 3.0 + uLeafGate.x * 3.0, h.y * 5.0)) * 0.6 + dsNoise(vec2(h.x * 8.0 + uLeafGate.x * 8.0, h.y * 11.0)) * 0.4;
        float gate = smoothstep(0.0, 0.35, uGate + (leaf - 0.5) * 0.9 * (1.0 - uGate));
        return in1 * gate * uGate;
      }

      // shadows of the things on the table: a soft one all round, and one away from the sun
      vec2 tableShade(vec3 p) {
        float soft = 1.0;
        float sun = 1.0;
        vec2 dir = uSunDir.xz;
        float flat1 = max(length(dir), 1e-3);
        dir /= flat1;
        float climb = uSunDir.y / flat1;
        for (int i = 0; i < 4; i++) {
          vec4 k = uThings[i];
          vec2 d = p.xz - k.xy;
          float r = length(d);
          if (i < 3 && p.y < ${TABLE.toFixed(2)} + 0.02) soft *= 1.0 - 0.6 * (1.0 - smoothstep(k.z * 0.9, k.z * 2.4, r)) * step(k.z * 0.8, r);
          float s = -dot(d, dir);
          float off = length(d + dir * s);
          float y = p.y - ${TABLE.toFixed(2)} + s * climb;
          float low = i == 3 ? 0.16 : -0.01;
          if (s > 0.01) sun *= 1.0 - (1.0 - smoothstep(k.z * 0.8, k.z * 1.1 + 0.004, off)) * smoothstep(low - 0.01, low + 0.01, y) * (1.0 - smoothstep(k.w - 0.01, k.w + 0.01, y));
        }
        return vec2(soft, sun);
      }

      // what a polished thing sees: the bright window ahead, the dim warm room behind
      vec3 surroundings(vec3 p, vec3 r) {
        vec3 c = uRoomLight * (0.7 + 0.5 * r.y) * vec3(0.9, 0.62, 0.4);
        if (r.z < -0.02) {
          vec2 h = p.xy + r.xy * (max(p.z, 0.0) / -r.z);
          float in1 = smoothstep(-0.05, 0.05, uOpening.x - abs(h.x)) * smoothstep(-0.05, 0.05, h.y - uOpening.y) * smoothstep(-0.05, 0.05, uOpening.z - h.y);
          c = mix(c, uSkyLight * uDay * mix(0.35, 1.1, smoothstep(uOpening.y, uOpening.z, h.y)), in1);
        }
        vec3 l = unit(uLampAt - p);
        c += uLampLight * 5.0 * pow(max(dot(r, l), 0.0), 40.0);
        return c;
      }

      void main() {
        if (uMirrorPass > 0.5 && vP.z < 0.06) discard;
        float kind = vInfo.x;
        vec3 V = unit(cameraPosition - vP);
        vec3 N = unit(vN);
        if (dot(N, V) < 0.0) N = -N;
        vec3 c = max(vC, 0.0);
        float gloss = 0.0;   // mirror-like part
        float glow = 0.0;    // light let through from behind
        float px = max(length(fwidth(vP)), 1e-6);
        vec3 extra = vec3(0.0);

        if (kind < 0.5) {
          c *= 0.9 + 0.2 * dsNoise(vP.xy * 160.0);
        } else if (kind < 1.5) {
          // varnished wood: long wavy grain, darker figure, tiny pores
          vec2 g = vP.y > ${(TABLE - 0.002).toFixed(3)} && vP.y < ${(TABLE + 0.002).toFixed(3)} && vP.z > 0.0 ? vP.xz : vP.xy;
          if (vInfo.y > 0.5) g = g.yx;
          float warp = dsNoise(g * vec2(1.7, 7.0)) * 1.3 + dsNoise(g * vec2(5.0, 24.0)) * 0.35;
          float ring = 0.5 + 0.5 * sin(g.y * 95.0 + warp * 9.0);
          float pores = dsNoise(g * vec2(45.0, 950.0));
          float fine = 1.0 - smoothstep(0.0006, 0.002, px);
          c *= 0.62 + 0.4 * ring * dsNoise(g * vec2(2.5, 16.0) + 4.0) + 0.36 * dsNoise(g * vec2(7.0, 150.0)) + 0.2 * (pores - 0.5) * fine;
          c = mix(c, c * vec3(0.6, 0.45, 0.35), 0.5 * smoothstep(0.45, 0.9, dsNoise(g * vec2(1.1, 5.0) + 20.0)));
          N = unit(N + (vInfo.y > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)) * (dsNoise(g * vec2(3.0, 60.0)) - 0.5) * 0.05);
          gloss = 0.32;
        } else if (kind < 2.5) {
          vec3 R = reflect(-V, unit(N + (dsHash33(floor(vP * 900.0)) - 0.5) * 0.03));
          float worn = dsNoise(vP.xy * 40.0 + vP.z * 60.0);
          vec3 l = surroundings(vP, R) * 1.1 + windowLight(vP, N) * 0.35 + uRoomLight * 0.25;
          float d = max(distance(vP, uLampAt), 0.04);
          l += uLampLight * 0.03 / (d * d + 0.01) * max(dot(N, unit(uLampAt - vP)), 0.0);
          vec3 h = unit(uSunDir + V);
          l += uSunLight * sunThrough(vP) * (pow(max(dot(N, h), 0.0), 60.0) * 3.0 + 0.25 * max(dot(N, uSunDir), 0.0));
          gl_FragColor = vec4(min(c * l * (0.75 + 0.35 * worn), vec3(6.0)), 1.0);
          return;
        } else if (kind < 3.5) {
          // plush woven in lozenges and small flowers; the pile shines at grazing angles
          vec2 g = abs(vN.y) > 0.7 ? vP.zx : vec2(vP.z, vP.y);
          if (abs(vN.z) > 0.7) g = vP.xy;
          g *= 15.0;
          vec2 q = vec2(g.x + g.y, g.x - g.y);
          vec2 f = abs(fract(q) - 0.5);
          float line = smoothstep(0.40, 0.44, max(f.x, f.y)) - smoothstep(0.46, 0.49, max(f.x, f.y));
          vec2 o = (fract(q) - 0.5) * mat2(0.707, 0.707, -0.707, 0.707);
          float rr = length(o);
          float an = atan(o.y + 1e-5, o.x + 1e-5);
          float flower = 1.0 - smoothstep(0.0, 0.03, rr - 0.15 - 0.06 * cos(an * 4.0));
          float heart = 1.0 - smoothstep(0.05, 0.075, rr);
          float leaf = (1.0 - smoothstep(0.0, 0.03, abs(rr - 0.29) - 0.02)) * smoothstep(0.2, 0.7, -cos(an * 4.0));
          c = mix(c, uPlushB, clamp(line + leaf, 0.0, 1.0));
          c = mix(c, uPlushC, flower);
          c = mix(c, vC * 0.6, heart);
          float pile = dsNoise(vP.zy * 700.0) * 0.5 + dsNoise(vP.zy * 260.0) * 0.5;
          c *= 0.72 + 0.5 * pile;
          extra = c * 0.8 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
        } else if (kind < 4.5) {
          gloss = 0.55;
          c *= 0.97 + 0.05 * dsNoise(vP.xy * 300.0);
        } else if (kind < 5.5) {
          // the tea trembles with the wheels: rings running in from the rim
          vec2 d = vP.xz - uCup.xy;
          float r = length(d) / uCup.z;
          float amp = 0.035 + 1.6 * abs(uJolt);
          float w = cos(r * 21.0 + uTime * 17.0) * r + 0.7 * cos(d.x * 330.0 + uTime * 11.0) * (1.0 - r);
          N = unit(vec3(d / uCup.z * w * amp + vec2(uJolt * 1.2, 0.0), 1.0).xzy);
          c = mix(c, vec3(0.55, 0.24, 0.05), smoothstep(0.8, 1.0, r));
          gloss = 1.0;
        } else if (kind < 6.5) {
          // a page: lines of print as grey dashes too small to read, and an engraving of hills
          vec2 u = vC.xy;
          c = vec3(0.60, 0.55, 0.44) * (0.93 + 0.1 * dsNoise(u * vec2(60.0, 80.0)));
          float side = vC.z;
          float x = side > 0.5 ? u.x : 1.0 - u.x;
          float inPage = step(0.13, u.x) * step(u.x, 0.88);
          float row = (1.0 - u.y) * 34.0;
          float n = floor(row);
          float word = step(0.30, dsNoise(vec2(x * 46.0 + n * 17.0, n * 3.0)));
          float endOf = mod(n + side * 3.0, 7.0) > 5.5 ? 0.55 : 0.90;
          float text = smoothstep(0.30, 0.40, fract(row)) * (1.0 - smoothstep(0.58, 0.68, fract(row))) * word * inPage * step(x, endOf) * step(2.5, row) * step(row, 31.5);
          // print smaller than a pixel or two becomes an even grey
          text = mix(text, 0.3 * inPage * step(x, endOf) * step(2.5, row) * step(row, 31.5), smoothstep(0.12, 0.3, fwidth(row)));
          bool plate = side > 0.5 && u.y > 0.46;
          if (plate) {
            text = 0.0;
            vec2 e = vec2((u.x - 0.13) / 0.75, (u.y - 0.52) / 0.38);
            if (e.x > 0.0 && e.x < 1.0 && e.y > 0.0 && e.y < 1.0) {
              float hill = 0.45 + 0.3 * dsNoise(vec2(e.x * 5.0, 1.0)) - 0.12;
              float near = 0.22 + 0.16 * dsNoise(vec2(e.x * 3.0, 7.0));
              float tone = e.y < near ? 0.72 : (e.y < hill ? 0.42 : 0.10 + 0.12 * dsNoise(e * vec2(4.0, 16.0)));
              float hatch = smoothstep(0.5 - tone * 0.5, 0.62 - tone * 0.5, 0.5 + 0.5 * sin((e.y + e.x * 0.5) * 190.0));
              text = mix(hatch, tone, smoothstep(0.0004, 0.0012, px)) * 0.75;
              text = max(text, 1.0 - smoothstep(0.0, 0.012, min(min(e.x, 1.0 - e.x), min(e.y, 1.0 - e.y))));
            }
          }
          c = mix(c, vec3(0.13, 0.10, 0.08), text * mix(0.7, 0.34, smoothstep(0.0004, 0.0012, px)));
          c *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.12, u.x));
        } else if (kind < 7.5) {
          // heavy cloth: a fine twill, a woven border, daylight through the thin parts
          float twill = 0.5 + 0.5 * sin((vP.x * 0.6 + vP.y) * 1900.0);
          c *= 0.84 + 0.2 * mix(twill, 0.5, smoothstep(0.0004, 0.0012, px)) + 0.16 * dsNoise(vec2(vP.x * 90.0, vP.y * 14.0));
          float fold = clamp(0.5 + (vP.z - 0.085) * 17.0, 0.0, 1.0);
          c *= 0.35 + 0.75 * fold;
          glow = 0.22;
          extra = c * 0.35 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
        } else {
          // the shade glows from inside, brightest near the bulb
          float y = (vP.y - uLampAt.y + 0.035) / 0.09;
          float k = 0.55 + 0.75 * exp(-(y - 0.4) * (y - 0.4) * 7.0);
          float facing = 0.62 + 0.38 * abs(dot(N, V));
          vec3 lit = c * (windowLight(vP, N) + uRoomLight * 0.6);
          gl_FragColor = vec4(lit * 0.7 + c * uLampLight * 2.1 * k * facing, 1.0);
          return;
        }

        // light
        vec2 shade = vP.y > ${(TABLE - 0.01).toFixed(2)} && vP.y < ${(TABLE + 0.12).toFixed(2)} && vP.z > 0.0 && vP.z < 0.6 ? tableShade(vP) : vec2(1.0);
        vec3 l = windowLight(vP, N) * shade.x;
        if (glow > 0.0) l += uSkyLight * uDay * glow * smoothstep(uOpening.x + 0.05, uOpening.x - 0.1, abs(vP.x));
        float s = sunThrough(vP) * shade.y;
        l += uSunLight * s * (max(dot(N, uSunDir), 0.0) + glow * 0.5);
        // sunshine on the table warms everything near it
        l += uSunLight * uGate * vec3(0.05, 0.035, 0.022) * (0.6 - 0.4 * N.y) * exp(-abs(vP.y - 0.8) * 1.6) * step(uSunDir.z, -0.05);
        vec3 toLamp = uLampAt - vP;
        float d2 = dot(toLamp, toLamp);
        vec3 ll = toLamp / sqrt(d2 + 1e-5);
        // the shade throws its light down and up, and only a mellow glow sideways
        float cone = mix(0.32, 1.0, smoothstep(0.35, 0.75, abs(ll.y)));
        l += uLampLight * 0.085 / (d2 + 0.02) * (0.15 + 0.85 * max(dot(N, ll), 0.0)) * cone * shade.x;
        l += uRoomLight * (0.62 + 0.3 * N.y + 0.2 * N.z) * mix(0.7, 1.0, shade.x);
        // the corner where wall and table meet
        l *= 0.6 + 0.4 * smoothstep(0.0, 0.07, vP.z + (vP.y > ${(TABLE + 0.01).toFixed(2)} || vP.y < 0.6 ? 0.07 : 0.0));
        vec3 col = c * l + extra * l;
        if (gloss > 0.0) {
          float fres = 0.04 + 0.96 * pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 5.0);
          vec3 R = reflect(-V, N);
          col += surroundings(vP, R) * fres * gloss * shade.x;
          vec3 h = unit(uSunDir + V);
          col += uSunLight * s * pow(max(dot(N, h), 0.0), 160.0) * 2.0 * gloss;
          vec3 h2 = unit(ll + V);
          col += uLampLight * pow(max(dot(N, h2), 0.0), 120.0) * 0.6 * gloss / (1.0 + d2 * 4.0);
        }
        gl_FragColor = vec4(min(max(col, 0.0), vec3(8.0)), 1.0);
      }`,
  });
  const room = new THREE.Mesh(near, material);
  room.frustumCulled = false;
  const back = new THREE.Mesh(r.geometry(), material);
  back.frustumCulled = false;

  // steam
  const sg = new THREE.PlaneGeometry(0.13, 0.26);
  sg.translate(cup.x, TABLE + 0.2, cup.z);
  const steam = new THREE.Mesh(
    sg,
    new THREE.ShaderMaterial({
      name: 'Steam',
      uniforms,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform float uTime;
        uniform float uDay;
        uniform vec3 uSkyLight;
        uniform vec3 uLampLight;
        uniform vec3 uSunLight;
        uniform float uGate;
        varying vec2 vUv;
        void main() {
          float y = clamp(vUv.y, 0.0, 1.0); // multisampling can step past the edge
          float t = uTime * 0.22;
          float x = (vUv.x - 0.5) * 2.0 + 0.55 * y * (dsNoise(vec2(y * 2.6 - t * 2.2, 3.0)) - 0.5) * 2.0;
          float wide = 0.24 + 0.4 * y;
          float curl = dsNoise(vec2(x * 3.2 + 2.0 * dsNoise(vec2(y * 4.0 - t * 4.0, x * 1.5)), y * 3.4 - t * 4.4));
          float a = smoothstep(0.42, 0.85, curl) * exp(-x * x / (wide * wide)) * smoothstep(0.0, 0.1, y) * pow(1.0 - y, 1.3);
          gl_FragColor = vec4(uSkyLight * uDay * 0.9 + uSunLight * uGate * 0.12 + uLampLight * 0.16, a * 0.55);
        }`,
      transparent: true,
      depthWrite: false,
    }),
  );
  return { room, back, steam };
}

// ---------------------------------------------------------------------------------------------

const ROOM = {
  wood: lin('#7a3b1c', 0.85),
  table: lin('#a4602e', 1.05),
  shade: lin('#f2d9a4'),
  jar: lin('#a8c8c0', 0.7),
  cord: lin('#c89a48', 0.8),
  cover: lin('#1f4a44'),
  curtain: lin('#1f5a50', 0.9),
  plush: lin('#2c5a4a', 0.9),
  plushB: lin('#c8a45c', 0.7),
  plushC: lin('#b04a3c', 0.8),
  accent: lin('#2a5a92'),
  flowers: [lin('#f4f0e2'), lin('#f0c040'), lin('#7a6ac8')],
};

const MOODS = {
  spring: {
    sunAt: [0.5, 0.62, -0.6],
    sunLight: [1.75, 1.6, 1.3],
    skyLight: [0.42, 0.56, 0.78],
    lamp: [0.42, 0.26, 0.11],
    roomLight: [0.2, 0.165, 0.13],
    patches: [0.62, 0.0052, 0.1, 0.5],
    rain: 0,
    showers: 1,
    peaks: 1000,
    snowline: 900,
    atmo: {
      zenith: ['#2a6cc0', 0.8], horizon: ['#b4d6ea', 0.95], ground: '#8fa88c', skyCurve: 0.7, sunColor: ['#fff2d8', 1], glow: [0.5, 9, 10, 0.8], horizonGlow: 0.15,
      fog: { density: 0.00014, falloff: 0.0006, base: 0 },
      clouds: { cover: 0.56, scale: 0.85, lit: ['#fffaf0', 1.05], shade: ['#8fa8c4', 0.75], opacity: 0.95, height: 0.3, wind: [-0.006, 0.002] },
    },
    land: {
      fields: [lin('#4a6a30'), lin('#6a8440'), lin('#969c58'), lin('#7c8e4a'), lin('#6c6844')],
      verge: lin('#587434'), straw: lin('#a8a060'), ballast: lin('#6a645c'), shore: lin('#a09868'), rock: lin('#6c7278'),
      leaf: lin('#5a822e'), leaf2: lin('#729040'), leafDark: lin('#26441a'), leafTip: lin('#9cb04c'), bark: lin('#7a6650'),
      stone: lin('#a8a290'), pole: lin('#4a3a2c'), post: lin('#7a6a54'), wool: lin('#e8e2d0'),
      walls: [lin('#d8cdb4'), lin('#f0ebdc'), lin('#b8a488')], roofs: [lin('#6c5a58'), lin('#5a6068'), lin('#94543c')], door: lin('#2c5a4c'),
      water: [0.03, 0.09, 0.09],
    },
    room: ROOM,
    post: { exposure: 1.02, bloom: [0.16, 0.6, 1.1], vignette: 0.3, grade: { contrast: 1.05, saturation: 1.04 } },
  },
  rain: {
    sunAt: [0.4, 0.75, -0.5],
    sunLight: [0.12, 0.13, 0.13],
    skyLight: [0.52, 0.6, 0.64],
    lamp: [1.15, 0.66, 0.26],
    roomLight: [0.19, 0.135, 0.09],
    patches: [0.3, 0.004, 0.2, 0.5],
    rain: 1,
    peaks: 900,
    snowline: 4000,
    atmo: {
      zenith: ['#74858e', 0.72], horizon: ['#b4c2c6', 0.8], ground: '#7c8c84', skyCurve: 1.2, sunColor: ['#e0e8e8', 0.3], glow: [0.1, 4, 0, 0.8], horizonGlow: 0,
      fog: { density: 0.00065, falloff: 0.0012, base: 0, noise: [0.6, 0.0016, 0.03, 0.01] },
      clouds: { cover: 0.78, scale: 0.8, lit: ['#b8c4c8', 0.78], shade: ['#6c7c86', 0.62], opacity: 0.8, height: 0.3, wind: [-0.008, 0.002] },
    },
    land: {
      fields: [lin('#46683c'), lin('#5f7c48'), lin('#7c8a58'), lin('#6c8250'), lin('#565c44')],
      verge: lin('#4c7634'), straw: lin('#94945c'), ballast: lin('#4c4c4a'), shore: lin('#747458'), rock: lin('#545c62'),
      leaf: lin('#4c7c34'), leaf2: lin('#648a40'), leafDark: lin('#183020'), leafTip: lin('#86a458'), bark: lin('#322a24'),
      stone: lin('#7c7c74'), pole: lin('#342a22'), post: lin('#544a40'), wool: lin('#c4c0b4'),
      walls: [lin('#b0a894'), lin('#ccc8bc'), lin('#948670')], roofs: [lin('#4c4a4c'), lin('#424a52'), lin('#6c4436')], door: lin('#6c2c24'),
      water: [0.05, 0.08, 0.08],
    },
    room: { ...ROOM, curtain: lin('#7a2420', 0.9), plush: lin('#6c2422', 0.9), plushB: lin('#c89c58', 0.7), plushC: lin('#2c6058', 0.8), cover: lin('#5a2418'), accent: lin('#8c3024') },
    post: { exposure: 1.08, bloom: [0.3, 0.7, 0.85], vignette: 0.36, grade: { contrast: 1.06, saturation: 1.12 } },
  },
  harvest: {
    sunAt: [-0.62, 0.42, -0.62],
    sunLight: [2.1, 1.55, 0.92],
    skyLight: [0.44, 0.5, 0.6],
    lamp: [0.36, 0.22, 0.09],
    roomLight: [0.23, 0.17, 0.115],
    patches: [0.35, 0.004, 0.12, 0.56],
    rain: 0,
    peaks: 900,
    snowline: 4000,
    atmo: {
      zenith: ['#2468b4', 0.82], horizon: ['#f4dca8', 0.95], ground: '#c0a878', skyCurve: 0.4, sunColor: ['#ffdca0', 1], glow: [0.8, 7, 12, 0.9], horizonGlow: 0.35,
      fog: { density: 0.00012, falloff: 0.0006, base: 0 },
      clouds: { cover: 0.47, scale: 0.9, lit: ['#fff4dc', 1.12], shade: ['#c8bcb0', 0.9], opacity: 0.9, height: 0.3, wind: [-0.004, 0.002] },
    },
    land: {
      fields: [lin('#74803a'), lin('#b89444'), lin('#d4b05c'), lin('#c89c48'), lin('#80703e')],
      verge: lin('#a89c48'), straw: lin('#e8cc80'), ballast: lin('#7c7060'), shore: lin('#b4a070'), rock: lin('#80766c'),
      leaf: lin('#58702a'), leaf2: lin('#747c30'), leafDark: lin('#2c3a1a'), leafTip: lin('#a09440'), bark: lin('#806848'),
      stone: lin('#b8a888'), pole: lin('#54422e'), post: lin('#8c7452'), wool: lin('#ece0c4'),
      walls: [lin('#dcc8a0'), lin('#f0e4c8'), lin('#b8946c')], roofs: [lin('#a45c3c'), lin('#7c6058'), lin('#b47048')], door: lin('#34545c'),
      water: [0.04, 0.08, 0.08],
    },
    room: { ...ROOM, curtain: lin('#a8602c', 0.85), plush: lin('#2c4c6c', 0.9), plushB: lin('#d0a860', 0.7), plushC: lin('#c05c34', 0.8), cover: lin('#6c2c1c'), flowers: [lin('#e85c34'), lin('#f0c040'), lin('#5c7cc8')] },
    post: { exposure: 1.0, bloom: [0.2, 0.65, 1.05], vignette: 0.3, grade: { contrast: 1.07, saturation: 1.16 } },
  },
  snow: {
    sunAt: [0.55, 0.36, -0.65],
    sunLight: [1.35, 1.12, 0.86],
    skyLight: [0.34, 0.47, 0.72],
    lamp: [1.0, 0.58, 0.23],
    roomLight: [0.22, 0.15, 0.1],
    patches: [0.6, 0.004, 0.13, 0.5],
    rain: 0,
    frost: 0.75,
    snow: 1,
    peaks: 1300,
    snowline: 200,
    atmo: {
      zenith: ['#3f86cc', 0.8], horizon: ['#d4e4f0', 0.9], ground: '#c0d0dc', skyCurve: 0.9, sunColor: ['#ffecd0', 0.9], glow: [0.5, 7, 10, 0.9], horizonGlow: 0.2,
      fog: { density: 0.00017, falloff: 0.0008, base: 0, noise: [0.5, 0.0016, 0.03, 0.01] },
      clouds: { cover: 0.5, scale: 0.8, lit: ['#ffffff', 0.98], shade: ['#a4b8cc', 0.8], opacity: 0.8, height: 0.3, wind: [-0.004, 0.002] },
    },
    land: {
      fields: [lin('#c8d6e2', 0.85), lin('#e4ecf2', 0.85), lin('#eef2f4', 0.85), lin('#dce6ee', 0.85), lin('#c4d0da', 0.85)],
      verge: lin('#d8e2ea', 0.8), straw: lin('#a89c7c', 0.8), ballast: lin('#a8b0b8', 0.7), shore: lin('#b8c4cc', 0.8), rock: lin('#76828e'),
      leaf: lin('#8c9cA8', 0.8), leaf2: lin('#a8b6c0', 0.8), leafDark: lin('#2c3a40'), leafTip: lin('#f2f6f8', 1.0), bark: lin('#3c342e'),
      stone: lin('#a4a8ac', 0.8), pole: lin('#443830'), post: lin('#5c5048'), wool: lin('#d8ccb0'),
      walls: [lin('#c8b89c'), lin('#dcd4c8'), lin('#a88c70')], roofs: [lin('#e8eef2')], door: lin('#8c3428'),
      water: [0.05, 0.1, 0.13],
    },
    room: { ...ROOM, curtain: lin('#84262c', 0.9), plush: lin('#7a2a2c', 0.9), plushB: lin('#d0a45c', 0.7), plushC: lin('#e0d0b0', 0.7), cover: lin('#24485c'), accent: lin('#a03428'), flowers: [lin('#c83828'), lin('#c83828'), lin('#e8e4d8')] },
    post: { exposure: 1.0, bloom: [0.24, 0.7, 1.0], vignette: 0.32, grade: { contrast: 1.08, saturation: 1.14 } },
  },
};

export default {
  id: 'window-seat',
  title: 'Window Seat',
  subtitle: 'Tea by the window, and all that country still to come',
  swatch: ['#6fa83a', '#7a3b1c'],
  seed: 2,
  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = MOODS[rng.pick(['spring', 'rain', 'harvest', 'snow'])];
    P.deal = rng.range(0, 100);
    const sunDir = new THREE.Vector3(...P.sunAt).normalize();
    atmo.set({ ...P.atmo, sunDir });
    for (const o of scene.children) o.visible = false; // the sky belongs to the country outside

    const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
    const W = lerp(0.84, 0.44, narrow);
    const bottom = 0.86;
    const top = lerp(1.73, 2.02, narrow);
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    const mirror = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });

    const seen = Math.floor(rng.range(0, 60));
    const vec = (a) => ({ value: new THREE.Vector3(...a) });
    const shared = {
      uTime: atmo.uniforms.uTime,
      uSunDir: atmo.uniforms.uSunDir,
      uSunLight: vec(P.sunLight),
      uSkyLight: vec(P.skyLight),
      uLampLight: vec(P.lamp),
      uRoomLight: vec(P.roomLight),
      uDist: { value: 0 },
      uPatches: { value: new THREE.Vector4(...P.patches) },
      uFields: { value: P.land.fields.map((f) => new THREE.Vector3(...f)) },
      uWater: vec(P.land.water),
      uSnow: { value: P.snow ?? 0 },
      uView: { value: target.texture },
      uMirror: { value: mirror.texture },
      uBlur: { value: 0.1 },
      uAspect: { value: 1.7 },
      uTunnel: { value: new THREE.Vector4() },
      uDark: { value: 0 },
      uDay: { value: 1 },
      uGate: { value: 1 },
      uJolt: { value: 0 },
      uMirrorPass: { value: 0 }, // 1 while the room is drawn for its reflection: the window wall is left out
      uMirrorOn: { value: 0 },
      uRain: { value: P.rain },
      uFrost: { value: P.frost ?? 0 },
      uOpening: { value: new THREE.Vector4(W, bottom, top, top - 0.21 * (top - bottom)) },
      uLeafGate: { value: new THREE.Vector4() },
    };

    const country = createCountry({ atmo, rng, noise, P, uniforms: shared });
    // set out just after a tunnel, so that the first minute and more is open country
    const last = country.tunnelAt(seen);
    const start = last.from + last.len + 90;
    const pane = createPane(shared, W, bottom, top);
    pane.position.z = -0.02;
    const room = createRoom(shared, P, narrow, W, bottom, top);
    scene.add(room.room, room.back, room.steam, pane);
    pane.dispose = () => {
      target.dispose();
      mirror.dispose();
      country.dispose();
    };

    // the carriage rocks: slow sway, a shorter shiver, and now and then a set of points
    const rock = (t) => 0.6 * Math.sin(t * 1.9) + 0.4 * Math.sin(t * 3.1 + 1) + 0.25 * Math.sin(t * 7.3);
    const jolt = (t) => {
      const k = Math.floor(t / 9);
      const at = 1 + 6 * hash(k + 2);
      const d = t - k * 9 - at;
      return d > 0 ? Math.exp(-d * 2.6) * Math.sin(d * 19) * (0.4 + 0.6 * hash(k)) : 0;
    };

    const outside = new THREE.PerspectiveCamera();
    const behind = new THREE.PerspectiveCamera();
    const eye = new THREE.Vector3();
    const look = new THREE.Vector3();
    const corner = new THREE.Vector3();
    let gate = 1;
    addUpdater((t, cam, height) => {
      const u = shared;
      const h = Math.max(2, Math.round(height));
      const w = Math.max(2, Math.round(height * cam.aspect));
      if (target.width !== w || target.height !== h) {
        target.setSize(w, h);
        mirror.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
      }
      const dist = start + SPEED * t;
      const x = dist; // the carriage's own place on the line
      u.uDist.value = dist;
      const cell = Math.floor((dist - 1420) / 3100);
      let tunnel = null;
      for (const i of [cell - 1, cell, cell + 1]) {
        const q = country.tunnelAt(i);
        if (q && x < q.from + q.len + 40 && (!tunnel || q.from < tunnel.from)) tunnel = q;
      }
      let dark = 0;
      if (tunnel) {
        u.uTunnel.value.set(tunnel.from, tunnel.from + tunnel.len, 0, 0);
        dark = smoothstep(tunnel.from - 2.5, tunnel.from + 5, x) * (1 - smoothstep(tunnel.from + tunnel.len - 5, tunnel.from + tunnel.len + 2.5, x));
      } else u.uTunnel.value.set(-10, -9, 0, 0);
      const shade = country.shade(x);
      u.uDark.value = dark;
      // eyes get used to the dark
      const wide = 1 + 1.1 * dark;
      u.uLampLight.value.fromArray(P.lamp).multiplyScalar(lerp(1, 0.9 / P.lamp[0], dark) * wide);
      u.uRoomLight.value.fromArray(P.roomLight).multiplyScalar(wide);
      u.uDay.value = (1 - 0.97 * dark) * (1 - 0.45 * shade);
      gate = (1 - dark) * (1 - Math.min(0.97, shade * 1.25));
      // the sun patches that race over the land pass over the train too
      const q = 0.5 + 0.5 * Math.sin(t * 0.23 + P.deal) * Math.cos(t * 0.091 + 1);
      u.uGate.value = gate * (1 - P.patches[0] * smoothstep(0.55, 0.8, q));
      u.uLeafGate.value.x = (dist * 1.0) % 1000;
      u.uJolt.value = 0.03 * rock(t) + 0.12 * jolt(t);
      if (P.showers) {
        // a shower comes and goes
        u.uRain.value = 0.75 * smoothstep(0.35, 0.8, Math.sin(t * 0.045 - 0.9));
      }

      // what the outside looks like from the seat; the land tilts a little as the carriage rolls
      outside.copy(cam, false);
      outside.near = 1.2;
      outside.far = 14000;
      outside.updateProjectionMatrix();
      outside.rotateZ(0.0035 * rock(t) + 0.004 * jolt(t));
      outside.position.y += 0.006 * rock(t * 0.8 + 3) + 0.012 * jolt(t);
      outside.updateMatrixWorld();
      const p00 = outside.projectionMatrix.elements[0];
      u.uBlur.value = (SPEED * SHUTTER * p00 * 0.5) / 4;
      u.uAspect.value = cam.aspect;
      country.move(dist, Math.min(1.5, 1.15 * Math.max(cam.aspect, 0.8) * 0.5 + 0.25));

      // only the part of the picture that the window can show
      let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
      for (const cx of [-W - 0.04, W + 0.04]) {
        for (const cy of [bottom - 0.04, top + 0.04]) {
          corner.set(cx, cy, -0.02).project(cam);
          x0 = Math.min(x0, corner.x);
          x1 = Math.max(x1, corner.x);
          y0 = Math.min(y0, corner.y);
          y1 = Math.max(y1, corner.y);
        }
      }
      const px = (v, n) => clamp(Math.round((v * 0.5 + 0.5) * n), 0, n);
      const [ax, bx, ay, by] = [px(x0 - 0.02, w), px(x1 + 0.02, w), px(y0 - 0.02, h), px(y1 + 0.02, h)];
      target.scissorTest = true;
      target.scissor.set(ax, ay, Math.max(1, bx - ax), Math.max(1, by - ay));

      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(country.scene, outside);
      const lampShows = Math.max(dark, 0.55 * shade, P.rain * 0.3, (P.frost ?? 0) * 0.25);
      u.uMirrorOn.value = lampShows > 0.03 ? 0.05 + 0.62 * lampShows : 0;
      if (u.uMirrorOn.value > 0) {
        // The same room from the far side of the glass: this view, flipped, is the reflection.
        behind.copy(cam, false);
        cam.getWorldDirection(look);
        eye.copy(cam.position);
        eye.z = -eye.z - 0.04;
        behind.position.copy(eye);
        look.z = -look.z;
        behind.up.set(0, 1, 0);
        behind.lookAt(eye.add(look));
        behind.near = 0.05;
        behind.updateProjectionMatrix();
        behind.updateMatrixWorld();
        pane.visible = false;
        room.steam.visible = false;
        u.uMirrorPass.value = 1;
        renderer.setRenderTarget(mirror);
        renderer.clear();
        renderer.render(scene, behind);
        u.uMirrorPass.value = 0;
        pane.visible = true;
        room.steam.visible = true;
      }
      renderer.setRenderTarget(before);
    });

    return {
      post: P.post,
      cameraAt(t, pos, look) {
        const back = lerp(1.47, 2.12, narrow);
        const y = lerp(1.2, 1.34, narrow);
        pos.set(0.05 * Math.sin(t * 0.043 + 1) * (1 - 0.6 * narrow) + 0.0016 * rock(t * 0.9), y + 0.025 * Math.sin(t * 0.031) + 0.0012 * jolt(t), back + 0.05 * Math.sin(t * 0.027));
        look.set(0.04 * Math.sin(t * 0.037), y - lerp(0.03, 0.045, narrow) + 0.018 * Math.sin(t * 0.029 + 2), 0);
      },
    };
  },
};
