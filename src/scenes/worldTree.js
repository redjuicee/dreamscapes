import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { broadleafGeometry, scatterInstances } from '../natureKit.js';
import { buildTerrain } from '../terrain.js';
import { DEG, clamp, fbm2, lerp, lin, mix3, ridged2, smoothstep, sunDirection, makeRng } from '../util.js';

// A tree as tall as a mountain, standing on an island in a still lake after dark. Its trunk is a
// rope of living strands: each one starts as a root, winds up around the others and leaves the
// top as a bough. Light runs up the strands into thousands of glowing leaves, drips from the
// crown on long hanging threads and drifts down over the water as sparks.

const PALETTES = [
  {
    // golden leaves against a blue night
    zenith: '#0a1236', horizon: '#30427c', ground: '#060814', haze: '#33427a', moon: ['#dfe6ff', 0.95], moonlight: '#8fa6e6', sky: '#3c4c88',
    leafDeep: '#b4480c', leaf: '#ffa52e', leafTip: '#fff0b0', sap: '#ffc45c', spark: '#ffd27a', bark: '#4a3a34', grass: '#2c4438', lotus: '#ffc4d8',
    milky: 0.7, grade: { contrast: 1.08, saturation: 1.08, lift: '#060a1a' },
  },
  {
    // teal and white leaves under a violet sky
    zenith: '#140a34', horizon: '#4c3478', ground: '#080614', haze: '#443678', moon: ['#ffe6f4', 0.9], moonlight: '#b49ae6', sky: '#4c3c80',
    leafDeep: '#0c5c78', leaf: '#34d8d0', leafTip: '#e6fff4', sap: '#8cfff0', spark: '#a4fff0', bark: '#3a3448', grass: '#263c4c', lotus: '#c8a4ff',
    milky: 0.9, grade: { contrast: 1.08, saturation: 1.06, lift: '#0a0618' },
  },
  {
    // rose blossom at the last of a warm dusk
    zenith: '#12143c', horizon: '#a8606c', ground: '#0c0812', haze: '#5c4a70', moon: ['#fff0dc', 0.85], moonlight: '#d0a0c0', sky: '#584a7c',
    leafDeep: '#a01c5c', leaf: '#ff7aa8', leafTip: '#ffe6ea', sap: '#ffb4c8', spark: '#ffc8d4', bark: '#4c3438', grass: '#34403c', lotus: '#fff0d0',
    milky: 0.3, grade: { contrast: 1.08, saturation: 1.06, lift: '#0c0818' },
  },
];

const TREE_Z = -520;

// A tube along a curve whose radius follows a list, with how far along (in units) and around
// (0..1) each point lies, so the light in the bark can run along it.
function tube(points, radii, segments, radial, wobble = 0, seed = 0) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const length = curve.getLength();
  const frames = curve.computeFrenetFrames(segments, false);
  const n = (segments + 1) * (radial + 1);
  const position = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  const flow = new Float32Array(n * 3);
  const p = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i <= segments; i++) {
    const s = i / segments;
    curve.getPointAt(s, p);
    const f = curve.getUtoTmapping(s) * (radii.length - 1);
    const k = Math.min(Math.floor(f), radii.length - 2);
    const r0 = lerp(radii[k], radii[k + 1], f - k);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const c = Math.cos(a);
      const d = Math.sin(a);
      const N = frames.normals[i];
      const B = frames.binormals[i];
      const nx = c * N.x + d * B.x;
      const ny = c * N.y + d * B.y;
      const nz = c * N.z + d * B.z;
      const r = r0 * (1 + wobble * (Math.sin(a * 3 + s * 9 + seed) * 0.6 + Math.sin(a * 5 - s * 17 + seed * 2) * 0.4));
      position.set([p.x + nx * r, p.y + ny * r, p.z + nz * r], v * 3);
      normal.set([nx, ny, nz], v * 3);
      flow.set([s * length, j / radial, seed], v * 3);
      v++;
    }
  }
  const index = [];
  const w = radial + 1;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * w + j;
      index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aFlow', new THREE.BufferAttribute(flow, 3));
  g.setIndex(index);
  return { geometry: g, curve };
}

function growTree(rng) {
  const parts = [];
  const leaves = []; // centres of leaf clusters: position, radius
  const strands = 8;
  const twist = rng.sign() * rng.range(1.5, 2.4);
  const lean = [rng.range(-10, 10), rng.range(-6, 6)];
  const at = (rad, y, a) => new THREE.Vector3(Math.cos(a) * rad + (lean[0] * y) / 200, y, Math.sin(a) * rad + (lean[1] * y) / 200);
  const core = tube([at(0, -6, 0), at(0, 60, 0), at(0, 120, 0), at(0, 158, 0)], [17, 10, 9, 4], 20, 14, 0.05, 1);
  parts.push(core.geometry);

  const branch = (from, dir, len, r, level) => {
    // reach out, sag a little under its own weight, then lift at the tip towards the light
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    const bend = rng.range(-0.28, 0.28) * len;
    const p1 = from.clone().addScaledVector(dir, len * 0.35).addScaledVector(side, bend * 0.4);
    const p2 = from.clone().addScaledVector(dir, len * 0.7).addScaledVector(side, bend * 0.9);
    p2.y -= len * 0.04;
    const p3 = from.clone().addScaledVector(dir, len).addScaledVector(side, bend);
    p3.y += len * rng.range(0.02, 0.14);
    const t = tube([from, p1, p2, p3], [r, r * 0.72, r * 0.45, r * 0.16], level === 1 ? 12 : 6, level === 1 ? 6 : 4, 0, rng.range(0, 50));
    parts.push(t.geometry);
    return t.curve;
  };

  for (let i = 0; i < strands; i++) {
    const a0 = ((i + rng.range(-0.25, 0.25)) / strands) * Math.PI * 2;
    const reach = rng.range(98, 150);
    const top = rng.range(178, 214);
    const spread = a0 + twist + rng.range(-0.2, 0.2);
    const pts = [
      at(rng.range(82, 112), -7, a0 - 0.32 * Math.sign(twist)),
      at(rng.range(46, 56), 3, a0 - 0.12 * Math.sign(twist)),
      at(25, 20, a0),
      at(14, 58, a0 + twist * 0.36),
      at(12, 104, a0 + twist * 0.74),
      at(20, 140, a0 + twist * 0.95),
      at(reach * 0.45, lerp(148, top, 0.62), spread),
      at(reach * 0.78, lerp(150, top, 0.92), spread + rng.range(-0.15, 0.15)),
      at(reach, top, spread + rng.range(-0.22, 0.22)),
    ];
    const strand = tube(pts, [2.2, 5.6, 8.6, 8.4, 7.6, 6.6, 4.8, 3.2, 1.2], 56, 10, 0.07, i * 3.7 + 2);
    parts.push(strand.geometry);
    // a side root or two
    for (let k = 0; k < 2; k++) {
      const s = strand.curve.getPoint(0.13 + 0.05 * k);
      const a = a0 + rng.sign() * rng.range(0.25, 0.6);
      const e = at(rng.range(74, 104), -7, a);
      const m = s.clone().lerp(e, 0.5).add(new THREE.Vector3(0, 4, 0));
      parts.push(tube([s, m, e], [4.2, 2.8, 1], 10, 6, 0.05, i + k * 9).geometry);
    }
    const boughs = 6;
    for (let b = 0; b < boughs; b++) {
      const s = lerp(0.64, 0.995, (b + rng.range(0, 0.7)) / boughs);
      const from = strand.curve.getPoint(s);
      const tan = strand.curve.getTangent(s);
      const az = Math.atan2(tan.z, tan.x) + (b % 2 ? 1 : -1) * rng.range(0.35, 1.15);
      const lift = rng.range(0.12, 0.85);
      const dir = new THREE.Vector3(Math.cos(az) * Math.cos(lift), Math.sin(lift), Math.sin(az) * Math.cos(lift));
      const len = rng.range(36, 66) * (1.15 - s * 0.35);
      const c1 = branch(from, dir, len, 2.9 - s * 1.2, 1);
      for (let k = 0; k < 5; k++) {
        const s2 = lerp(0.35, 1, (k + rng.next()) / 5);
        const f2 = c1.getPoint(s2);
        const t2 = c1.getTangent(s2);
        const az2 = Math.atan2(t2.z, t2.x) + (k % 2 ? 1 : -1) * rng.range(0.3, 1.2);
        const l2 = rng.range(-0.1, 0.95);
        const d2 = new THREE.Vector3(Math.cos(az2) * Math.cos(l2), Math.sin(l2), Math.sin(az2) * Math.cos(l2));
        const c2 = branch(f2, d2, rng.range(13, 28), 0.8, 2);
        leaves.push([c2.getPoint(1), rng.range(9, 14)], [c2.getPoint(0.55), rng.range(7, 11)]);
      }
      leaves.push([c1.getPoint(1), rng.range(9, 14)]);
    }
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return { geometry, leaves };
}

// Bark: dark, grooved along the strand, washed by the light of the crown above and the moon, with
// sap glowing in the grooves and pulses of it travelling up from the roots.
function barkMaterial(atmo, P, moonDir) {
  return new THREE.ShaderMaterial({
    name: 'WorldTreeBark',
    uniforms: {
      ...atmo.uniforms,
      uBark: { value: new THREE.Color(P.bark) },
      uSap: { value: new THREE.Color(P.sap) },
      uLeafC: { value: new THREE.Color(P.leaf) },
      uMoonL: { value: new THREE.Color(P.moonlight) },
      uMoonAt: { value: moonDir },
      uSkyL: { value: new THREE.Color(P.sky) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aFlow;
      varying vec3 vFlow;
      varying vec3 vN;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        vFlow = aFlow;
        vN = normal;
        vP = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uBark;
      uniform vec3 uSap;
      uniform vec3 uLeafC;
      uniform vec3 uMoonL;
      uniform vec3 uMoonAt;
      uniform vec3 uSkyL;
      varying vec3 vFlow;
      varying vec3 vN;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        float nl = length(vN);
        vec3 n = nl > 1e-4 ? vN / nl : vec3(0.0, 1.0, 0.0);
        float a = vFlow.y * 6.2832;
        vec2 ring = vec2(cos(a), sin(a));
        // grooves: noise stretched along the strand, slowly winding round it
        float g = dsNoise3(vec3(ring * 2.6, vFlow.x * 0.035 + vFlow.z)) * 0.6 + dsNoise3(vec3(ring * 6.5, vFlow.x * 0.09 - vFlow.z)) * 0.4;
        float groove = smoothstep(0.62, 0.36, g);
        float rough = dsNoise3(vP * 0.55) * 0.5 + dsNoise3(vP * 1.7) * 0.5;
        vec3 alb = uBark * (0.45 + 0.9 * rough) * (1.0 - 0.6 * groove);
        float up = n.y * 0.5 + 0.5;
        float high = smoothstep(20.0, 190.0, vP.y);
        vec3 light = uSkyL * (0.12 + 0.2 * up) + uMoonL * max(dot(n, uMoonAt), 0.0) * 0.55;
        light += uLeafC * (0.16 + 0.5 * up + 0.35 * high) * (0.35 + 0.9 * high);
        light += uLeafC * 0.35 * exp(-max(vP.y, 0.0) * 0.05); // sparks and lamps around the roots
        vec3 col = alb * light;
        // sap: thin veins in the deepest part of the grooves
        float vein = smoothstep(0.40, 0.25, g);
        float pulse = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(vFlow.x * 0.045 - uTime * 0.55 + vFlow.z * 2.0), 3.0);
        col += uSap * vein * pulse * 2.1 * smoothstep(-4.0, 6.0, vP.y);
        col += uSap * groove * pulse * 0.08;
        gl_FragColor = vec4(atmoFog(col, vView), 1.0);
      }`,
  });
}

// A sprig of small leaves, about one unit across.
function sprigGeometry(rng) {
  const position = [];
  const tint = [];
  for (let i = 0; i < 5; i++) {
    const az = (i / 5) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const el = rng.range(-0.5, 0.9);
    const d = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const s = new THREE.Vector3(-Math.sin(az), rng.range(-0.4, 0.4), Math.cos(az)).normalize();
    const o = d.clone().multiplyScalar(rng.range(0.05, 0.25));
    const len = rng.range(0.45, 0.62);
    const w = rng.range(0.13, 0.18);
    const tip = o.clone().addScaledVector(d, len);
    const m = o.clone().addScaledVector(d, len * 0.45);
    const l = m.clone().addScaledVector(s, w);
    const r = m.clone().addScaledVector(s, -w);
    for (const [v, c] of [[o, 0.55], [r, 0.85], [tip, 1.15], [o, 0.55], [tip, 1.15], [l, 0.85]]) {
      position.push(v.x, v.y, v.z);
      tint.push(c, c, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
  return g;
}

function leafMaterial(atmo) {
  const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying float vShine;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        {
          vec3 c = instanceMatrix[3].xyz;
          float ph = dot(c, vec3(0.13, 0.07, 0.11));
          // a slow breath of light passing through the crown, and the leaves stirring with it
          float breath = sin(uTime * 0.45 - length(c.xz) * 0.03 + c.y * 0.02);
          float flick = sin(uTime * (0.8 + fract(ph * 3.7)) + ph * 9.0);
          vShine = 1.0 + 0.16 * breath + 0.14 * flick;
          transformed += vec3(sin(uTime * 0.9 + ph * 4.0), 0.5 * sin(uTime * 1.2 + ph * 6.0), cos(uTime * 0.8 + ph * 5.0)) * 0.09;
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying float vShine;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vShine;');
  };
  material.customProgramCacheKey = () => 'world-tree-leaves';
  return material;
}

// Points of light, in world space. aKind.x picks how they move: 0 hangs on a thread and sways,
// 1 falls and wanders. aKind.y is a random phase and aKind.z the size.
function sparks(items, P, extra) {
  const n = items.length;
  const position = new Float32Array(n * 3);
  const kind = new Float32Array(n * 3);
  items.forEach((it, i) => {
    position.set([it.x, it.y, it.z], i * 3);
    kind.set([it.kind, it.phase, it.size], i * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 3));
  const uniforms = { uTime: extra.uTime, uScale: { value: 800 }, uColor: { value: new THREE.Color(P.spark) }, uHot: { value: new THREE.Color(P.leafTip) }, uTop: { value: 200 } };
  const material = new THREE.ShaderMaterial({
    name: 'WorldTreeSparks',
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aKind;
      uniform float uTime;
      uniform float uScale;
      uniform float uTop;
      varying float vA;
      varying float vMix;
      void main() {
        vec3 p = position;
        float ph = aKind.y * 6.2832;
        float a = 1.0;
        if (aKind.x < 0.5) {
          float sway = sin(uTime * 0.5 + p.x * 0.02 + p.z * 0.03) * 1.0;
          p.x += sway * fract(aKind.y * 7.0) * 2.4;
          a = 0.55 + 0.45 * sin(uTime * (0.5 + aKind.y) + ph);
        } else {
          p.y = mod(p.y - uTime * (1.6 + 2.2 * aKind.y), uTop);
          p.x += sin(uTime * 0.23 + ph) * 9.0 + sin(uTime * 0.61 + ph * 3.0) * 2.5;
          p.z += cos(uTime * 0.19 + ph * 2.0) * 9.0;
          a = smoothstep(0.0, 7.0, p.y) * smoothstep(uTop, uTop - 30.0, p.y) * (0.6 + 0.4 * sin(uTime * 1.7 + ph));
        }
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float px = aKind.z * uScale / max(-mv.z, 1.0);
        gl_PointSize = max(px, 1.6);
        vA = a * min(px / 1.6, 1.0);
        vMix = fract(aKind.y * 13.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uHot;
      varying float vA;
      varying float vMix;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float core = smoothstep(0.45, 0.0, d);
        float halo = max(1.0 - d, 0.0);
        gl_FragColor = vec4(mix(uColor, uHot, vMix * 0.6) * (core * 1.8 + halo * halo * 0.35) * vA, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.renderOrder = 5;
  return { points, uniforms };
}

// A water lily about one unit across, glowing at its heart, on a round leaf.
function lotusGeometry(P) {
  const position = [];
  const color = [];
  const petal = lin(P.lotus);
  const heart = lin(P.leafTip, 3.2);
  const pad = lin(P.grass, 0.28);
  const tri = (a, b, c, ca, cb, cc) => {
    position.push(...a, ...b, ...c);
    color.push(...ca, ...cb, ...cc);
  };
  const ring = (n, r, y, tilt, off) => {
    for (let i = 0; i < n; i++) {
      const a = ((i + off) / n) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const w = (r * 1.5) / n;
      const base = [c * 0.05, y, s * 0.05];
      const m = r * 0.55;
      const lft = [c * m - s * w, y + tilt * 0.4, s * m + c * w];
      const rgt = [c * m + s * w, y + tilt * 0.4, s * m - c * w];
      const tip = [c * r, y + tilt, s * r];
      const inner = heart;
      const mid = mix3(petal, heart, 0.22).map((v) => v * 0.42);
      const out = petal.map((v) => v * 0.5);
      tri(base, lft, rgt, inner, mid, mid);
      tri(lft, tip, rgt, mid, out, mid);
    }
  };
  ring(9, 0.52, 0.06, 0.2, 0);
  ring(8, 0.4, 0.09, 0.32, 0.5);
  ring(6, 0.25, 0.12, 0.38, 0.2);
  const N = 14;
  for (let i = 0; i < N - 1; i++) {
    const a = (i / N) * Math.PI * 2 + 0.4;
    const b = ((i + 1) / N) * Math.PI * 2 + 0.4;
    tri([0.35, 0.03, 0.2], [0.35 + Math.cos(b) * 0.75, 0.03, 0.2 + Math.sin(b) * 0.75], [0.35 + Math.cos(a) * 0.75, 0.03, 0.2 + Math.sin(a) * 0.75], pad, pad.map((v) => v * 1.7), pad.map((v) => v * 1.7));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  return g;
}

// One leaf afloat, its edges curled up off the water.
function fallenLeaf() {
  const rows = [[-1, 0, 0.12], [-0.55, 0.34, 0.1], [0.05, 0.42, 0.12], [0.6, 0.24, 0.16], [1.05, 0, 0.3]];
  const position = [];
  const color = [];
  for (let i = 0; i < rows.length - 1; i++) {
    const [x0, w0, y0] = rows[i];
    const [x1, w1, y1] = rows[i + 1];
    for (const s of [-1, 1]) {
      const v = [[x0, 0.02, 0, 0.7], [x1, 0.02, 0, 0.7], [x0, y0, s * w0, 1.15], [x1, 0.02, 0, 0.7], [x1, y1, s * w1, 1.15], [x0, y0, s * w0, 1.15]];
      for (const [x, y, z, c] of v) {
        position.push(x, y, z);
        color.push(c, c, c);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  return g;
}

function shedMaterial(atmo) {
  const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
      '#include <begin_vertex>',
      /* glsl */ `#include <begin_vertex>
        {
          float ph = dot(instanceMatrix[3].xz, vec2(0.31, 0.17));
          float a = 0.35 * sin(uTime * 0.13 + ph * 3.0);
          transformed.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * transformed.xz;
          transformed.xz += vec2(sin(uTime * 0.11 + ph), cos(uTime * 0.09 + ph * 1.7)) * 1.6;
          transformed.y += 0.05 * sin(uTime * 0.8 + ph * 5.0) * transformed.x;
        }`,
    );
  };
  material.customProgramCacheKey = () => 'world-tree-shed';
  return material;
}

// A little boat with a lantern at its bow, for scale.
function boatGeometry(P) {
  const parts = [];
  const add = (g, c) => {
    const out = g.index ? g.toNonIndexed() : g;
    out.deleteAttribute('uv');
    out.deleteAttribute('normal');
    const col = new Float32Array(out.attributes.position.count * 3);
    for (let i = 0; i < col.length; i += 3) col.set(typeof c === 'function' ? c(out.attributes.position.getY(i / 3)) : c, i);
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(out);
  };
  const hull = new THREE.SphereGeometry(1, 14, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  hull.scale(4.6, 1.1, 1.15);
  const hp = hull.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i) / 4.6;
    hp.setY(i, hp.getY(i) + 0.75 + x * x * x * x * 1.1);
  }
  add(hull, lin('#2a1c18', 0.5));
  const deck = new THREE.CircleGeometry(1, 14);
  deck.rotateX(-Math.PI / 2);
  deck.scale(4.1, 1, 1.0);
  deck.translate(0, 0.55, 0);
  add(deck, lin('#3c2a20', 0.5));
  const pole = new THREE.CylinderGeometry(0.07, 0.07, 3.4, 5);
  pole.translate(3.6, 2.6, 0);
  add(pole, lin('#1c1412', 0.6));
  const lamp = new THREE.SphereGeometry(0.5, 8, 6);
  lamp.translate(3.6, 3.6, 0);
  add(lamp, lin(P.leafTip, 4));
  const body = new THREE.CylinderGeometry(0.22, 0.5, 1.5, 7);
  body.translate(-1.6, 1.3, 0);
  add(body, lin('#1a1418', 0.7));
  const head = new THREE.SphereGeometry(0.28, 7, 6);
  head.translate(-1.6, 2.25, 0);
  add(head, lin('#2c2020', 0.7));
  const g = mergeGeometries(parts);
  parts.forEach((x) => x.dispose());
  return g;
}

// A flat square facing us, drawn with a small shader: vQ runs from -1 to 1 across it. The alpha it
// writes hides what lies behind; the colour is added.
function glowQuad(atmo, body, tint) {
  const material = new THREE.ShaderMaterial({
    name: 'GlowQuad',
    uniforms: { uTime: atmo.uniforms.uTime, uTint: { value: new THREE.Color(tint[0]).multiplyScalar(tint[1]) } },
    vertexShader: 'varying vec2 vQ;\nvoid main() { vQ = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: NOISE_GLSL + 'uniform float uTime;\nuniform vec3 uTint;\nvarying vec2 vQ;\nvoid main() {' + body + '}',
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  return mesh;
}

const LakeShader = {
  name: 'WorldTreeLake',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTexel: { value: null }, uGlowC: { value: null } },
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
    uniform vec3 uGlowC;
    uniform vec2 uTexel;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      float calm = smoothstep(0.35, 0.75, dsNoise(p * 0.006 + uTime * 0.008) * 0.65 + dsNoise(p * 0.02 - uTime * 0.015) * 0.35);
      float fade = 1.0 / (1.0 + dist * 0.004);
      vec2 rip = vec2(dsNoise(p * vec2(0.10, 0.22) + vec2(uTime * 0.2, 0.0)), dsNoise(p * vec2(0.09, 0.26) + vec2(4.0, uTime * 0.24))) - 0.5;
      rip += (vec2(dsNoise(p * vec2(0.5, 1.1) - uTime * 0.4), dsNoise(p * vec2(0.45, 1.2) + 7.0 + uTime * 0.35)) - 0.5) * 0.45;
      vec2 st = vUv.xy / vUv.w + rip * vec2(0.012, 0.034) * (0.35 + 0.9 * calm) * fade;
      // lights drawn out into short upright streaks
      vec3 refl = texture2D(tDiffuse, st).rgb * 0.34;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.7, 2.2)).rgb * 0.18;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.7, -2.2)).rgb * 0.18;
      refl += texture2D(tDiffuse, st + uTexel * vec2(-0.5, 5.0)).rgb * 0.15;
      refl += texture2D(tDiffuse, st + uTexel * vec2(0.5, -5.0)).rgb * 0.15;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(clamp(1.0 - V.y, 0.0, 1.0), 5.0);
      vec3 col = max(refl, 0.0) * mix(0.42, 0.9, fres) + color * (1.0 - fres);
      // the crown's light soaking into the water around the island
      float d = length(p - vec2(0.0, ${TREE_Z.toFixed(1)}));
      col += uGlowC * 0.05 * exp(-d * 0.006) * (0.7 + 0.6 * calm);
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'world-tree',
  title: 'World Tree',
  subtitle: 'A tree as tall as a mountain, glowing over a still lake',
  swatch: ['#ffb84c', '#141c48'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 1000);
    const moonSide = rng.sign();
    const moonDir = sunDirection(moonSide * rng.range(13, 20), rng.range(24, 29));

    atmo.set({
      zenith: P.zenith, horizon: P.horizon, ground: P.ground, skyCurve: 0.85,
      sunDir: moonDir, sunColor: [P.moonlight, 0.6], glow: [0.32, 14, 0, 0.3], horizonGlow: 0.12,
      fog: { density: 0.0009, falloff: 0.02, base: 0, tint: [P.haze, 0.6], noise: [0.7, 0.006, 0.012, 0.004] },
      clouds: { cover: rng.range(0.34, 0.46), scale: 0.9, lit: [P.moonlight, 0.42], shade: P.zenith, opacity: 0.55, height: 0.3, wind: [0.0016, 0.0006] },
      stars: 0.8, milkyWay: P.milky, milkyAxis: new THREE.Vector3(rng.range(-0.8, -0.4) * moonSide, 0.5, 0.5),
          });

    const moon = lin(P.moonlight, 0.55);
    const sky = lin(P.sky, 0.55);
    const bounce = lin(P.ground, 1.2);
    const glow = lin(P.leaf);
    // The glow of the crown falling on whatever is near the tree.
    const lightFromTree = (mesh, k, reach) => {
      const pos = mesh.geometry.attributes.position;
      const col = mesh.geometry.attributes.color;
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(pos.getX(i), pos.getZ(i) - TREE_Z) / reach;
        const f = k / (1 + d * d * d);
        for (let c = 0; c < 3; c++) col.array[i * 3 + c] += glow[c] * f * (0.03 + col.array[i * 3 + c]);
      }
    };

    // The moon, large and full, with its grey seas; and the soft glow the crown lends the air.
    const moonMesh = glowQuad(atmo, /* glsl */ `
      vec2 q = vQ * 2.6;
      float r = length(q);
      float disc = smoothstep(1.0, 0.985, r);
      vec3 n = vec3(q, sqrt(max(1.0 - r * r, 0.0)));
      float seas = smoothstep(0.42, 0.66, dsFbm3(n * 1.7 + 3.0) * 0.75 + dsFbm3(n * 5.0) * 0.25);
      float pits = dsNoise3(n * 14.0) * 0.5 + dsNoise3(n * 30.0) * 0.5;
      vec3 face = uTint * (1.0 - 0.5 * seas) * (0.82 + 0.3 * pits) * (0.72 + 0.28 * n.z);
      float edge = 1.0 - smoothstep(1.0, 2.6, r);
      vec3 c = face * disc + uTint * edge * edge * edge * 0.1 * (1.0 - disc);
      gl_FragColor = vec4(c, disc);`, P.moon);
    const moonDist = 9000;
    moonMesh.scale.setScalar(moonDist * Math.tan(rng.range(2.2, 2.9) * DEG) * 2.6);
    moonMesh.renderOrder = -900;
    scene.add(moonMesh);
    const halo = glowQuad(atmo, /* glsl */ `
      float r = length(vQ);
      float g = max(1.0 - r, 0.0);
      gl_FragColor = vec4(uTint * g * g * (0.35 + 0.65 * g), 0.0);`, [P.leaf, 0.3]);
    halo.scale.set(330, 250, 1);
    halo.position.set(0, 175, TREE_Z - 60);
    halo.renderOrder = -800;
    scene.add(halo);
    addUpdater((t, camera) => {
      moonMesh.position.copy(camera.position).addScaledVector(moonDir, moonDist);
      moonMesh.quaternion.copy(camera.quaternion);
    });

    // --- Hills all round the lake, higher towards the back.
    const far = buildTerrain({
      atmo, size: 6400, segments: 260, center: [0, -1500],
      height: (x, z) => {
        const d = Math.hypot(x, (z + 480) * 0.92);
        const shore = 860 + 180 * noise.noise(x / 700 + ox, z / 700);
        const k = smoothstep(shore, shore + 1500, d);
        const hills = (fbm2(noise, x / 620 + ox, z / 620, 4) * 0.5 + 0.5) * 130;
        const peaks = Math.pow(ridged2(noise, x / 2100 + ox, z / 2100, 5), 1.25) * 620;
        return -14 + smoothstep(shore - 60, shore + 60, d) * (15 + hills * 0.35) + k * (hills + peaks * smoothstep(0.15, 1, k));
      },
      albedo: (x, z, h, nx, ny) => {
        const rock = mix3(lin('#3a4256'), lin(P.grass), smoothstep(0.75, 0.95, ny) * smoothstep(420, 120, h) * 0.8);
        // snow on the high shoulders, caught by the moon, thinning into gullies of bare rock
        const vein = noise.noise(x / 46 + ox, z / 46) * 0.5 + noise.noise(x / 17, z / 17 + ox) * 0.3;
        return mix3(rock, [0.78, 0.82, 0.92], smoothstep(130, 330, h + vein * 130) * smoothstep(0.42, 0.72, ny + vein * 0.2) * 0.9);
      },
      sunDir: moonDir, sun: moon.map((v) => v * 1.5), sky, ground: bounce, shadowReach: 0.25, aoStrength: 0.006,
    });
    lightFromTree(far.mesh, 1.5, 1000);
    scene.add(far.mesh);

    // --- The island, built finely enough to carry the roots.
    const isleR = rng.range(118, 134);
    const isleHeight = (x, z) => {
      const dx = x;
      const dz = z - TREE_Z;
      const a = Math.atan2(dz, dx || 1e-6);
      const r = isleR * (1 + 0.16 * noise.noise(Math.cos(a) * 1.3 + ox, Math.sin(a) * 1.3) + 0.05 * noise.noise(Math.cos(a) * 5 + ox, Math.sin(a) * 5));
      const d = Math.hypot(dx, dz) / r;
      return -9 + 17 * smoothstep(1.12, 0.35, d) + fbm2(noise, x / 26 + ox, z / 26, 4) * 1.6 * smoothstep(1.2, 0.9, d);
    };
    const isle = buildTerrain({
      atmo, size: 340, segments: 170, center: [0, TREE_Z], height: isleHeight,
      albedo: (x, z, h, nx, ny) => {
        const j = noise.noise(x / 5, z / 5) * 0.5 + 0.5;
        let c = mix3(lin(P.grass, 0.9), lin(P.grass, 1.5), j);
        c = mix3(c, lin('#4a443c'), smoothstep(1.4, 0.2, h) * 0.9 + smoothstep(0.86, 0.7, ny) * 0.6);
        return c;
      },
      sunDir: moonDir, sun: moon, sky, ground: bounce, shadowReach: 0.2, aoStrength: 0.05,
    });
    lightFromTree(isle.mesh, 5.5, 105);
    scene.add(isle.mesh);

    // Little woods on the island, for scale: ordinary trees, lit gold from above.
    {
      const lit = { sunDir: new THREE.Vector3(0, 1, 0), sun: lin(P.leaf, 0.5), sky: lin(P.sky, 0.6), ground: lin(P.ground) };
      const wood = broadleafGeometry({ rng, light: lit, bark: lin('#2a2220'), leafDark: lin(P.grass, 0.5), leafLight: lin(P.grass, 2.0), puffs: 11, detail: 1, translucency: 0.2 });
      const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      scene.add(
        scatterInstances({
          geometry: wood, material, count: 150, rng, area: [-isleR, isleR, TREE_Z - isleR, TREE_Z + isleR], heightAt: isleHeight, minScale: 7, maxScale: 13,
          accept: (x, z) => isleHeight(x, z) > 1.6 && Math.hypot(x, z - TREE_Z) > 62 && noise.noise(x / 28 + ox, z / 28) > -0.1,
        }),
      );
    }

    // --- The tree.
    const { geometry, leaves } = growTree(rng);
    const tree = new THREE.Mesh(geometry, barkMaterial(atmo, P, moonDir));
    tree.position.set(0, 2, TREE_Z);
    tree.frustumCulled = false;
    scene.add(tree);

    const perCluster = 50;
    const crown = new THREE.InstancedMesh(sprigGeometry(rng), leafMaterial(atmo), leaves.length * perCluster);
    crown.position.copy(tree.position);
    crown.frustumCulled = false;
    {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const s = new THREE.Vector3();
      const p = new THREE.Vector3();
      const c = new THREE.Color();
      const deep = lin(P.leafDeep);
      const mid = lin(P.leaf);
      const tip = lin(P.leafTip);
      let k = 0;
      for (const [o, r] of leaves) {
        const tone = rng.range(-0.18, 0.18);
        for (let i = 0; i < perCluster; i++) {
          p.set(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
          const len = p.length() || 1;
          p.multiplyScalar(Math.pow(rng.next(), 0.45) / len);
          const local = p.y; // -1 under the cluster .. 1 on top
          p.set(o.x + p.x * r, o.y + p.y * r * 0.55 + r * 0.1, o.z + p.z * r);
          e.set(rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28));
          const size = rng.range(1.7, 3.1);
          m.compose(p, q.setFromEuler(e), s.set(size, size, size));
          crown.setMatrixAt(k, m);
          // each tuft is brightest on top and falls into the deep colour underneath
          const b = clamp(0.5 + local * 0.55 + tone + rng.range(-0.22, 0.22), 0, 1);
          let col = b < 0.55 ? mix3(deep, mid, b / 0.55) : mix3(mid, tip, ((b - 0.55) / 0.45) * 0.85);
          const lum = 0.3 + 1.9 * b * b + (rng.next() < 0.05 ? 2.2 : 0);
          c.setRGB(col[0] * lum, col[1] * lum, col[2] * lum);
          crown.setColorAt(k++, c);
        }
      }
    }
    scene.add(crown);

    // --- Threads of light hanging from the crown, and sparks falling through the air.
    const lights = [];
    const outer = leaves.filter(([o]) => Math.hypot(o.x, o.z) > 45);
    for (let i = 0; i < 170; i++) {
      const [o, r] = rng.pick(outer);
      const x = o.x + rng.range(-r, r) * 0.6;
      const z = o.z + rng.range(-r, r) * 0.6;
      const drop = rng.range(22, 78);
      const phase = rng.next();
      const n = Math.floor(drop / 2.6);
      for (let k = 0; k < n; k++) {
        const f = k / n;
        lights.push({ x, y: o.y - r * 0.3 - f * drop, z, kind: 0, phase: (phase + f * 0.35) % 1, size: (1.5 - 0.7 * f) * (k === n - 1 ? 2.2 : 1) });
      }
    }
    for (let i = 0; i < 1100; i++) {
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * 230;
      lights.push({ x: Math.cos(a) * r, y: rng.range(0, 200), z: Math.sin(a) * r, kind: 1, phase: rng.next(), size: rng.range(0.7, 1.5) });
    }
    // lamps around the shore of the island
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + rng.range(-0.08, 0.08);
      const r = isleR * 0.82;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      lights.push({ x, y: isleHeight(x, z + TREE_Z) + 1.4, z, kind: 0, phase: rng.next() * 0.1, size: 3.0 });
    }
    const air = sparks(lights, P, { uTime: atmo.uniforms.uTime });
    air.points.position.copy(tree.position);
    scene.add(air.points);
    addUpdater((t, camera, height) => {
      air.uniforms.uScale.value = height / (2 * Math.tan((camera.fov * DEG) / 2));
    });

    // --- Water lilies in loose rafts near us, and a few boats further out.
    const lilyMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
    const lilies = new THREE.InstancedMesh(lotusGeometry(P), lilyMat, 260);
    {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const c = new THREE.Color();
      let k = 0;
      const spots = [];
      for (let tries = 0; tries < 6000 && k < 260; tries++) {
        const d = 13 + Math.pow(rng.next(), 1.7) * 190;
        const a = rng.range(-46, 46) * DEG;
        const x = Math.sin(a) * d;
        const z = -Math.cos(a) * d;
        // rafts to either side, with open water down the middle for the reflection
        if (Math.abs(x) < 3 + d * 0.16) continue;
        if (noise.noise(x / 24 + ox, z / 24) < 0.12) continue;
        const s = rng.range(0.9, 1.9);
        if (spots.some(([a0, b0, c0]) => Math.hypot(a0 - x, b0 - z) < (c0 + s) * 0.95)) continue;
        spots.push([x, z, s]);
        m.compose(new THREE.Vector3(x, 0, z), q.setFromAxisAngle(up, rng.range(0, 6.28)), new THREE.Vector3(s, s, s));
        lilies.setMatrixAt(k, m);
        c.setScalar(rng.range(0.35, 1.0));
        lilies.setColorAt(k++, c);
      }
      lilies.count = k;
    }
    lilies.frustumCulled = false;
    scene.add(lilies);

    // Leaves shed by the tree, lying on the water and drifting with it.
    const shed = new THREE.InstancedMesh(fallenLeaf(), shedMaterial(atmo), 700);
    {
      const small = makeRng(Math.floor(ox * 1000));
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const c = new THREE.Color();
      for (let i = 0; i < 700; i++) {
        const d = 9 + Math.pow(small.next(), 1.8) * 130;
        // gathered into long loose lines by the breeze
        const a = small.range(-48, 48) * DEG;
        const x = Math.sin(a) * d;
        const z = -Math.cos(a) * d + noise.noise(x / 9 + ox, d / 14) * 5;
        const s = small.range(0.2, 0.42);
        m.compose(new THREE.Vector3(x, 0.03, z), q.setFromAxisAngle(up, small.range(0, 6.28)), new THREE.Vector3(s, s, s));
        shed.setMatrixAt(i, m);
        const col = mix3(lin(P.leafDeep), lin(P.leaf), small.next());
        const k = small.range(0.3, 1.1) * (small.next() < 0.08 ? 2.4 : 1);
        shed.setColorAt(i, c.setRGB(col[0] * k, col[1] * k, col[2] * k));
      }
    }
    shed.frustumCulled = false;
    scene.add(shed);

    const boatGeo = boatGeometry(P);
    const boats = [];
    for (let i = 0; i < 4; i++) {
      const boat = new THREE.Mesh(boatGeo, lilyMat);
      const d = rng.range(170, 380);
      const a = (i % 2 ? 1 : -1) * rng.range(6, 24) * DEG;
      boat.position.set(Math.sin(a) * d, 0, -Math.cos(a) * d);
      boat.rotation.y = rng.range(0, 6.28);
      boats.push({ boat, y: boat.rotation.y, ph: rng.range(0, 6), x: boat.position.x, z: boat.position.z });
      scene.add(boat);
    }
    addUpdater((t) => {
      for (const b of boats) {
        b.boat.rotation.set(Math.sin(t * 0.7 + b.ph) * 0.03, b.y + Math.sin(t * 0.03 + b.ph) * 0.2, Math.sin(t * 0.5 + b.ph) * 0.02);
        b.boat.position.set(b.x + Math.sin(t * 0.02 + b.ph) * 14, Math.sin(t * 0.8 + b.ph) * 0.08, b.z + Math.cos(t * 0.017 + b.ph) * 10);
      }
    });

    // --- The lake.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const texW = Math.max(256, Math.floor(size.x * 0.5));
    const texH = Math.max(256, Math.floor(size.y * 0.5));
    const water = new Reflector(new THREE.PlaneGeometry(6000, 6000), { shader: LakeShader, textureWidth: texW, textureHeight: texH, color: 0x000000, clipBias: 0.002, multisample: 0 });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.zenith, 0.35));
    water.material.uniforms.uGlowC.value = new THREE.Color(P.leaf);
    water.material.uniforms.uTexel.value = new THREE.Vector2(1 / texW, 1 / texH);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0, -1500);
    scene.add(water);

    const side = rng.range(-10, 10);
    return {
      post: { exposure: 1.0, bloom: [0.42, 0.7, 0.75], vignette: 0.36, grade: P.grade },
      cameraAt(t, pos, target) {
        const x = side + Math.sin(t * 0.012) * 26;
        pos.set(x, 6.5 + Math.sin(t * 0.021) * 1.2, 12 + Math.sin(t * 0.009) * 14);
        target.set(x * 0.35 + Math.sin(t * 0.008 + 1) * 16, 93, TREE_Z);
      },
    };
  },
};
