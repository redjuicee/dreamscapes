import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, mix3, smoothstep } from '../util.js';
import { createLens, createPoolMirror } from './honeycomb.js';

// Inside a hollow stone as big as a hall. The wall is packed with crystals that point at the middle; on one
// side the stone is broken open, and the light comes in through that hole and nowhere else.
//
// Every crystal is thirteen corners, drawn thousands of times. What makes them stone and not glass beads is
// that each pixel bends its line of sight into the prism, follows it to the face on the far side, turns it
// there and only then asks what is to be seen in that direction. So the light in a facet jumps from one
// face to the next as the eye drifts.

const TAU = Math.PI * 2;
const MID = [0, 8, 0];
const HALF = [35, 23, 42];
const POOL = -4;
const HOLE = new THREE.Vector3(11, 13.5, -35); // the middle of the opening
const WIDE = 10.5;

const MOODS = {
  // clear noon, deep violet
  noon: {
    sun: ['#fff2d8', 2.8], from: [16, 21, -34], sky: ['#3f94f0', 0.8], pale: ['#e4f0ff', 0.9], amb: ['#b48ce0', 0.52], deep: ['#280a4c', 0.6], lamp: ['#ffb060', 0],
    root: '#d8c8f4', tip: '#8420b0', blush: '#c02a9c', quartz: '#f4f6ff', gold: '#ffb432', water: '#1c1048',
    bands: ['#f4ece4', '#8a9cc0', '#e8dcd4', '#5a6a98', '#c87c50', '#f0e0d0', '#7a3c30'],
    post: { exposure: 1.0, bloom: [0.3, 0.6, 1.0], godRays: { strength: 0.16, threshold: 1.4, tint: '#e8e4ff' }, vignette: 0.42, grade: { contrast: 1.16, saturation: 1.05, lift: '#04020a', gain: '#fffefc' } },
  },
  // the last of the sun straight through the hole
  sunset: {
    sun: ['#ff9a48', 3.4], from: [15, 13, -36], sky: ['#b87cb0', 1.0], pale: ['#ffc48c', 1.3], amb: ['#b46cb0', 0.58], deep: ['#2c0a3c', 0.6], lamp: ['#ffb060', 0],
    root: '#f4c8dc', tip: '#7a1890', blush: '#e0305c', quartz: '#fff0e4', gold: '#ffa428', water: '#2a0e34',
    bands: ['#fce4d0', '#b88ca0', '#f0c8a8', '#7a4c70', '#d06c38', '#ffe0b8', '#7a2c28'],
    post: { exposure: 1.02, bloom: [0.4, 0.62, 0.98], godRays: { strength: 0.32, threshold: 1.7, tint: '#ffc090' }, vignette: 0.44, grade: { contrast: 1.12, saturation: 1.08, lift: '#070208', gain: '#fffaf4' } },
  },
  // moonlight above, somebody's lantern by the water
  lantern: {
    sun: ['#b8d0ff', 1.9], from: [14, 24, -32], sky: ['#1c3478', 0.7], pale: ['#6a90d8', 0.8], amb: ['#5658b0', 0.5], deep: ['#0c0a30', 0.5], lamp: ['#ff9a3c', 1.0],
    root: '#c4c0f0', tip: '#4418a0', blush: '#7a2cc0', quartz: '#e8f0ff', gold: '#ffb040', water: '#0c0c34',
    bands: ['#dce0f0', '#6474a8', '#c0b8c8', '#404c84', '#a8705c', '#d8d0d8', '#5c3440'],
    post: { exposure: 1.2, bloom: [0.46, 0.64, 0.92], godRays: { strength: 0.22, threshold: 1.2, tint: '#b8d0ff' }, vignette: 0.44, grade: { contrast: 1.1, saturation: 1.1, lift: '#03030c', gain: '#fffcfa' } },
  },
  // the same stone after fire: citrine
  citrine: {
    sun: ['#fff4dc', 2.7], from: [16, 20, -34], sky: ['#4aa0e4', 0.85], pale: ['#eaf4ff', 1.0], amb: ['#dca058', 0.6], deep: ['#441a04', 0.6], lamp: ['#ffb060', 0],
    root: '#fff0cc', tip: '#e87808', blush: '#d03c10', quartz: '#fffaf0', gold: '#b070f0', water: '#2c1408',
    bands: ['#fff4e0', '#a8b8b8', '#f4dcb4', '#6c8488', '#d8843c', '#ffe8c4', '#8a4420'],
    post: { exposure: 0.95, bloom: [0.36, 0.6, 1.0], godRays: { strength: 0.26, threshold: 1.9, tint: '#fff0d8' }, vignette: 0.42, grade: { contrast: 1.12, saturation: 1.05, lift: '#080402', gain: '#fffefa' } },
  },
};

const v3 = (v) => `vec3(${v.toArray().map((q) => q.toFixed(4)).join(', ')})`;

export default {
  id: 'geode',
  title: 'Geode',
  subtitle: 'A hall of violet points that nobody saw until the stone broke',
  swatch: ['#3a1478', '#d8b8ff'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['noon', 'sunset', 'lantern', 'citrine']);
    const P = MOODS[name];
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = new THREE.Vector3(...P.from).normalize();
    atmo.set({ sunDir, sunColor: P.sun, fog: { density: 0 } });
    const focus = new THREE.Vector3(-2, 2, -5);
    const lampAt = new THREE.Vector3(3.2, POOL + 2.4, 4.6);
    let mirror;
    const lens = createLens({ scene, renderer, camera, focus, blur: 0.02, max: 0.0075, dead: 0.5, taps: 20, peak: 8, calm: 1, before: (size) => {
      u.uClip.value = 1;
      mirror.draw(size);
      u.uClip.value = 0;
      u.uRes.value.copy(size);
    } });
    const { works, coarse } = lens;
    const axis = HOLE.clone().sub(new THREE.Vector3(0, 7, 2)).normalize(); // outwards, through the opening
    const ax = new THREE.Vector3(0, 1, 0).cross(axis).normalize().negate();
    const ay = new THREE.Vector3().crossVectors(axis, ax);
    const u = {
      uTime: atmo.uniforms.uTime, uSunDir: { value: sunDir }, uSun: { value: colour(P.sun) }, uSky: { value: colour(P.sky) }, uPale: { value: colour(P.pale) }, uAmb: { value: colour(P.amb) }, uDeep: { value: colour(P.deep) },
      uLamp: { value: colour(P.lamp) }, uLampAt: { value: lampAt }, uRoot: { value: new THREE.Color(P.root) }, uTip: { value: new THREE.Color(P.tip) },
      uBands: { value: P.bands.map((h) => new THREE.Color(h)) }, uWater: { value: new THREE.Color(P.water) }, uMirror: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uClip: { value: 0 },
    };

    const CAVE = /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSun;
      uniform vec3 uSky;
      uniform vec3 uPale;
      uniform vec3 uAmb;
      uniform vec3 uDeep;
      uniform vec3 uLamp;
      uniform vec3 uLampAt;
      uniform float uClip;
      const vec3 HOLE = ${v3(HOLE)};
      const vec3 OUT = ${v3(axis)};
      const vec3 HX = ${v3(ax)};
      const vec3 HY = ${v3(ay)};
      float sq(float x) { return x * x; }
      // the broken edge: how far from the middle of the opening, 1 at the edge
      float holeAt(vec2 q) {
        float a = atan(q.y, abs(q.x) < 1e-4 ? 1e-4 : q.x);
        float r = 1.0 + 0.09 * sin(a * 3.0 + 0.7) + 0.06 * sin(a * 5.0 + 2.0) + 0.045 * sin(a * 11.0) + 0.03 * sin(a * 17.0 + 1.0);
        return length(q * vec2(0.86, 1.1)) / (${WIDE.toFixed(2)} * r);
      }
      vec3 outside(vec3 rd) {
        vec3 c = mix(uPale * 0.8, uSky, smoothstep(0.0, 0.3, rd.y));
        float n = dsFbm(rd.xy / max(-rd.z, 0.2) * vec2(3.0, 6.0) + vec2(uTime * 0.004, 0.0));
        c = mix(c, uPale * 0.95, smoothstep(0.42, 0.7, n) * 0.75);
        return c + uSun * (0.12 * pow(max(dot(rd, uSunDir), 0.0), 18.0));
      }
      // what a ray from P finds: the opening, the lantern, or more crystals
      vec3 cave(vec3 P, vec3 rd) {
        vec3 c;
        float n = dsNoise3(rd * 5.5 + P * 0.11);
        c = mix(uDeep, uAmb, n * n * (0.7 + 0.5 * rd.y)) + uAmb * 0.9 * smoothstep(0.74, 0.92, n);
        float k = dot(rd, OUT);
        if (k > 0.02) {
          vec3 h = P + rd * max(dot(HOLE - P, OUT), 0.0) / k - HOLE;
          float r = holeAt(vec2(dot(h, HX), dot(h, HY)));
          c = mix(c, mix(uPale, uSky, 0.35) + uSun * 0.7 * pow(max(dot(rd, uSunDir), 0.0), 24.0), 1.0 - smoothstep(0.86, 1.04, r));
          c += uPale * 0.16 * exp(-max(r - 1.0, 0.0) * 2.2);
        }
        if (uLamp.r > 0.0) {
          vec3 q = uLampAt - P;
          float d2 = max(dot(q, q), 0.5);
          float s = dot(rd, q) * inversesqrt(d2);
          c += uLamp * (3.2 * exp(-(1.0 - s) * 60.0) + 0.9 * exp(-(1.0 - s) * 6.0)) * 60.0 / (60.0 + d2);
        }
        return c;
      }
      // is P in the beam?
      float beam(vec3 P) {
        float k = max(dot(uSunDir, OUT), 0.1);
        vec3 h = P + uSunDir * dot(HOLE - P, OUT) / k - HOLE;
        return 1.0 - smoothstep(0.82, 1.02, holeAt(vec2(dot(h, HX), dot(h, HY))));
      }
      // soft light from the opening and the lantern on a face
      vec3 soft(vec3 P, vec3 N) {
        vec3 q = HOLE - P;
        float d2 = max(dot(q, q), 60.0);
        float d = inversesqrt(d2);
        float e = max(dot(N, q) * d * 0.75 + 0.25, 0.0) * (0.2 + 0.8 * max(dot(q, OUT) * d, 0.0)) * 520.0 / (d2 + 140.0);
        vec3 c = mix(uPale, uSky, 0.4) * e * 0.3 + uAmb * (0.62 + 0.38 * N.y);
        vec3 l = uLampAt - P;
        float l2 = max(dot(l, l), 1.0);
        return c + uLamp * max(dot(N, l) * inversesqrt(l2) * 0.8 + 0.2, 0.0) * 62.0 / (l2 + 14.0);
      }
      vec3 air(vec3 c, vec3 P) {
        vec3 to = P - cameraPosition;
        float d = length(to);
        float k = 1.0 - exp(-max(d - 24.0, 0.0) * 0.0075);
        float s = max(dot(to / max(d, 1e-3), normalize(HOLE - cameraPosition)), 0.0);
        return mix(max(c, 0.0), uDeep * 0.5 + uAmb * 0.22 + uPale * 0.05 * pow(s, 6.0), k);
      }`;
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader: NOISE_GLSL + vertexShader, fragmentShader: NOISE_GLSL + CAVE + fragmentShader, ...extra });
    const put = (mesh, order = 0) => {
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      works.add(mesh);
      return mesh;
    };

    lens.setSky(new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), shader('GeodeSky', /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 900.0, 1.0); }`, /* glsl */ `
      varying vec3 vDir;
      void main() { gl_FragColor = vec4(outside(normalize(vDir)), 1.0); }`, { side: THREE.BackSide, depthTest: false, depthWrite: false })));

    // ---- the hollow ---------------------------------------------------------------------------------------------------
    const off = rng.range(0, 90);
    const wallAt = (d) => {
      const k = 1 / Math.hypot(d.x / HALF[0], d.y / HALF[1], d.z / HALF[2]);
      const r = k * (1 + 0.075 * noise.noise3d(d.x * 1.8 + off, d.y * 1.8, d.z * 1.8) + 0.03 * noise.noise3d(d.x * 5, d.y * 5 + off, d.z * 5));
      return new THREE.Vector3(MID[0] + d.x * r, MID[1] + d.y * r, MID[2] + d.z * r);
    };
    {
      const g = new THREE.SphereGeometry(1, coarse ? 72 : 104, coarse ? 44 : 64);
      const p = g.attributes.position;
      const d = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        const w = wallAt(d.fromBufferAttribute(p, i).normalize());
        p.setXYZ(i, w.x, w.y, w.z);
      }
      g.computeVertexNormals();
      put(new THREE.Mesh(g, shader('GeodeWall', /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vN;
        void main() {
          vWorld = position;
          vN = -normal;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`, /* glsl */ `
        uniform vec3 uRoot;
        uniform vec3 uTip;
        uniform vec3 uBands[7];
        varying vec3 vWorld;
        varying vec3 vN;
        vec3 agate(float x) {
          float i = floor(x);
          float f = x - i;
          int a = int(mod(i, 7.0)), b = int(mod(i + 1.0, 7.0));
          return mix(uBands[a], uBands[b], smoothstep(0.72, 0.96, f)) * (0.84 + 0.2 * sin(x * 25.0) * step(0.5, dsHash12(vec2(i, 3.0))));
        }
        void main() {
          if (uClip > 0.5 && vWorld.y < ${POOL.toFixed(1)}) discard;
          vec3 h = vWorld - HOLE;
          vec2 q = vec2(dot(h, HX), dot(h, HY));
          float hr = dot(h, OUT) > -16.0 ? holeAt(q) : 9.0;
          if (hr < 0.985) discard;
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          vec3 N = normalize(vN);
          // a skin of small crystals: every cell its own facet
          vec3 s = vWorld * 1.9;
          vec3 id = floor(s + 0.35 * vec3(dsNoise3(s * 0.7), dsNoise3(s * 0.7 + 7.0), dsNoise3(s * 0.7 + 15.0)));
          vec3 j = dsHash33(id) - 0.5;
          float near = 1.0 - smoothstep(0.35, 1.0, length(fwidth(s)));
          vec3 Nf = normalize(N + j * 1.1 * near);
          vec3 b = mix(uRoot * 0.5, uTip * 0.6, 0.3 + 0.7 * dsHash13(id + 3.0)) * (0.5 + 0.5 * dsNoise3(vWorld * 0.3));
          // round the break the stone is layered
          float lay = (hr - 1.0) * 10.0;
          float wob = 0.5 * dsNoise(q * 0.45) + 0.25 * dsNoise(q * 1.3);
          float agates = 1.0 - smoothstep(2.6, 3.4, lay + wob);
          vec3 ag = agate(lay * 2.6 + wob * 1.6);
          b = mix(b, ag, agates);
          Nf = normalize(mix(Nf, N, agates));
          vec3 c = b * (soft(vWorld, Nf) + uSun * 0.5 * beam(vWorld) * max(dot(Nf, uSunDir), 0.0));
          c += ag * uPale * agates * 0.22 * exp(-lay * 0.9);
          vec3 R = reflect(rd, Nf);
          c += cave(vWorld, R) * mix(0.16, 0.07, agates);
          gl_FragColor = vec4(air(c, vWorld), 1.0);
        }`, { side: THREE.BackSide })), 1);
    }

    // the thickness of the stone, seen in the broken edge: agate, layer on layer
    {
      const nu = 128, nv = 10, deep = 8;
      const hole = (a) => WIDE * (1 + 0.09 * Math.sin(a * 3 + 0.7) + 0.06 * Math.sin(a * 5 + 2) + 0.045 * Math.sin(a * 11) + 0.03 * Math.sin(a * 17 + 1));
      const pos = [], how = [], idx = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        // the angle the shader measures is taken before the opening is squashed
        const a = (i / nu) * TAU;
        const d = j / nv;
        const r = hole(a) / Math.hypot(Math.cos(a) * 0.86, Math.sin(a) * 1.1);
        const s = r * (1.012 - 0.34 * Math.pow(d, 0.8) - 0.035 * Math.abs(noise.noise(a * 5 + off, d * 4)) * smoothstep(0, 0.2, d));
        const w = HOLE.clone().addScaledVector(ax, Math.cos(a) * s).addScaledVector(ay, Math.sin(a) * s).addScaledVector(axis, d * deep - 2.4 + 1.2 * noise.noise(Math.cos(a) * 1.4 + off, Math.sin(a) * 1.4) * (1 - d));
        pos.push(w.x, w.y, w.z);
        how.push(d, a);
      }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i;
        idx.push(a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aHow', new THREE.Float32BufferAttribute(how, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      put(new THREE.Mesh(g, shader('GeodeAgate', /* glsl */ `
        attribute vec2 aHow;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vHow;
        void main() { vWorld = position; vN = normal; vHow = aHow; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
        uniform vec3 uBands[7];
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vHow;
        void main() {
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          vec3 N = vN / max(length(vN), 1e-4);
          if (dot(N, rd) > 0.0) N = -N;
          vec2 p = vec2(cos(vHow.y), sin(vHow.y)) * 3.0;
          float wob = 0.9 * dsNoise(p) + 0.45 * dsNoise(p * 2.7 + 4.0) + 0.16 * dsNoise(p * 9.0);
          float x = vHow.x * 13.0 + wob * 1.5;
          float i = floor(x), f = x - i;
          int a = int(mod(i, 7.0)), b = int(mod(i + 1.0, 7.0));
          vec3 c0 = mix(uBands[a], uBands[b], smoothstep(0.7, 0.92, f));
          c0 *= 0.86 + 0.18 * sin(x * 21.0);
          c0 = mix(c0, vec3(0.16, 0.1, 0.08), smoothstep(0.88, 1.0, vHow.x + 0.05 * wob)); // the rough outer rind
          vec3 c = c0 * (soft(vWorld, N) * 0.9 + uPale * (0.1 + 0.62 * vHow.x * vHow.x) + uSun * 0.28 * beam(vWorld - uSunDir * 0.3) * (0.25 + max(dot(N, uSunDir), 0.0)));
          vec3 R = reflect(rd, N);
          c += mix(uPale, uSky, 0.4) * 0.35 * pow(max(dot(R, OUT), 0.0), 4.0) * (0.12 + 0.88 * pow(1.0 - clamp(-dot(rd, N), 0.0, 1.0), 3.0));
          gl_FragColor = vec4(air(c, vWorld), 1.0);
        }`, { side: THREE.DoubleSide })), 0);
    }

    // ---- crystals ----------------------------------------------------------------------------------------------------------
    const list = []; // place, axis, radius, length, root colour, tip colour, kind (0 quartz family, 1 calcite), clear
    const rootC = lin(P.root), tipC = lin(P.tip);
    {
      const n = coarse ? 2200 : 3600;
      const d = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        const y = 1 - (2 * (i + 0.5)) / n;
        const r = Math.sqrt(Math.max(1 - y * y, 0));
        const a = i * 2.39996 + rng.range(-0.02, 0.02);
        d.set(Math.cos(a) * r, y, Math.sin(a) * r);
        const p = wallAt(d);
        if (p.z > 33 || p.y < POOL - 5) continue;
        const h = p.clone().sub(HOLE);
        const hr = Math.hypot(h.dot(ax) * 0.86, h.dot(ay) * 1.1) / WIDE;
        if (h.dot(axis) > -18 && hr < 1.36) continue;
        const e = 0.35;
        const inward = new THREE.Vector3((MID[0] - p.x) / HALF[0] ** 2, (MID[1] - p.y) / HALF[1] ** 2, (MID[2] - p.z) / HALF[2] ** 2).normalize();
        inward.x += rng.range(-e, e);
        inward.y += rng.range(-e, e);
        inward.z += rng.range(-e, e);
        inward.normalize();
        const field = 0.5 + 0.5 * noise.noise3d(p.x * 0.055 + off, p.y * 0.055, p.z * 0.055);
        const big = Math.pow(rng.next(), 3.2);
        const rad = lerp(0.7, 1.7, field) * lerp(0.75, 2.0, big);
        const len = rad * rng.range(2.1, 3.7) + 0.5;
        const blush = smoothstep(0.1, 0.6, noise.noise3d(p.x * 0.05 + 11, p.y * 0.06, p.z * 0.05 + off)) * 0.55;
        const tipHere = mix3(tipC, lin(P.blush), blush);
        const deep = clamp(0.25 + 0.8 * (0.5 + 0.5 * noise.noise3d(p.x * 0.04 + 40, p.y * 0.05, p.z * 0.04)) + rng.range(-0.15, 0.15), 0, 1);
        list.push({ p: p.addScaledVector(inward, -0.55), a: inward, r: rad, l: len, root: mix3(rootC, tipHere, 0.1 + 0.2 * deep), tip: mix3(rootC, tipHere, 0.35 + 0.65 * deep), kind: 0, clear: 0.55 });
      }
      // clusters that stand in the water: a sheaf of points leaning out from one foot
      const sheaf = (x, z, count, tall, thick, root, tip, kind, clear, lean = 0.62, y0 = POOL - 1.2) => {
        for (let i = 0; i < count; i++) {
          const f = i / count;
          const az = i * 2.39996 + rng.range(-0.3, 0.3);
          const out = lean * Math.sqrt(f) * rng.range(0.8, 1.2);
          const dir = new THREE.Vector3(Math.cos(az) * out, 1, Math.sin(az) * out).normalize();
          const l = tall * lerp(1, 0.34, Math.pow(f, 0.8)) * rng.range(0.8, 1.12);
          const r = thick * lerp(1, 0.42, f) * rng.range(0.8, 1.15);
          const foot = thick * 1.7 * Math.sqrt(f);
          list.push({ p: new THREE.Vector3(x + Math.cos(az) * foot, y0, z + Math.sin(az) * foot), a: dir, r, l, root, tip, kind, clear });
        }
      };
      const q = lin(P.quartz);
      const milk = mix3(q, [1, 1, 1], 0.4);
      sheaf(-10.5, -3.5, 34, 15.5, 1.75, milk, q, 0, 1, 0.72);
      sheaf(-17.5, 3.5, 16, 7.5, 1.0, milk, q, 0, 1, 0.7);
      sheaf(4.5, -13, 18, 8, 1.1, milk, mix3(q, tipC, 0.25), 0, 0.9, 0.75);
      const g0 = lin(P.gold), g1 = mix3(g0, [1, 0.9, 0.7], 0.45);
      sheaf(14.5, 3.5, 26, 6.4, 1.35, g1, g0, 1, 0.55, 0.95);
      sheaf(20, -5, 16, 5.4, 1.2, g1, g0, 1, 0.55, 0.95);
      // dark violet giants, right and left of the eye
      const big = mix3(rootC, tipC, 0.95);
      sheaf(-15.5, 15.5, 13, 8.2, 1.7, mix3(rootC, tipC, 0.3), big, 0, 0.6, 0.7, POOL - 2);
      sheaf(17.5, 14.5, 12, 7.6, 1.6, mix3(rootC, tipC, 0.3), big, 0, 0.6, 0.75, POOL - 2);
    }
    {
      const n = list.length;
      const g = new THREE.InstancedBufferGeometry();
      const pos = [], idx = [];
      for (let k = 0; k < 6; k++) pos.push(k, 0, 0);
      for (let k = 0; k < 6; k++) pos.push(k, 1, 0);
      pos.push(0, 2, 0);
      for (let k = 0; k < 6; k++) {
        const j = (k + 1) % 6;
        idx.push(k, j, 6 + j, k, 6 + j, 6 + k, 6 + k, 6 + j, 12);
      }
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); // corner, level
      g.setIndex(idx);
      const A = new Float32Array(n * 4), B = new Float32Array(n * 4), C = new Float32Array(n * 4), D = new Float32Array(n * 4);
      list.forEach((o, i) => {
        A.set([o.p.x, o.p.y, o.p.z, o.r], i * 4);
        B.set([o.a.x, o.a.y, o.a.z, o.l], i * 4);
        C.set([...o.root, o.kind], i * 4);
        D.set([...o.tip, o.clear], i * 4);
      });
      for (const [k, a] of [['aAt', A], ['aAxis', B], ['aRootC', C], ['aTipC', D]]) g.setAttribute(k, new THREE.InstancedBufferAttribute(a, 4));
      g.instanceCount = n;
      put(new THREE.Mesh(g, shader('GeodeCrystal', /* glsl */ `
        attribute vec4 aAt;
        attribute vec4 aAxis;
        attribute vec4 aRootC;
        attribute vec4 aTipC;
        varying vec3 vWorld;
        varying vec3 vIn;     // where in the crystal: across, along, across, in radii
        varying float vLong;  // its length in radii
        flat varying vec3 vX;
        flat varying vec3 vY;
        flat varying vec4 vRootC;
        flat varying vec4 vTipC;
        flat varying float vSeed;
        void main() {
          float seed = dsHash13(aAt.xyz);
          vec3 Y = aAxis.xyz;
          vec3 X = abs(Y.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
          X = normalize(cross(X, Y));
          float turn = seed * 6.283;
          vec3 Z = cross(X, Y);
          X = X * cos(turn) + Z * sin(turn);
          Z = cross(X, Y);
          float k = position.x;
          float a = k * 1.0471976 + 0.5235988;
          float lop = 0.16 * sin(k * 2.7 + seed * 31.0);        // no two faces quite as wide
          float r = 1.0 + lop;
          float L = aAxis.w / aAt.w;
          bool calcite = aRootC.w > 0.5;
          // the shoulder is uneven: three faces of the point are always bigger than the other three
          float tall = calcite ? 0.3 + 0.12 * mod(k, 2.0) : 1.0 - (0.95 + 0.34 * mod(k, 2.0) + 0.3 * sin(k * 1.9 + seed * 50.0)) / max(L, 1.5);
          vec3 q;
          if (position.y < 0.5) q = vec3(cos(a) * r * (calcite ? 0.55 : 0.94), 0.0, sin(a) * r * (calcite ? 0.55 : 0.94));
          else if (position.y < 1.5) q = vec3(cos(a) * r, max(tall, 0.2) * L, sin(a) * r);
          else q = vec3(0.18 * sin(seed * 70.0), L, 0.18 * cos(seed * 91.0));
          vIn = q;
          vLong = L;
          vX = X;
          vY = Y;
          vRootC = aRootC;
          vTipC = aTipC;
          vSeed = seed;
          vec3 w = aAt.xyz + (X * q.x + Y * q.y + Z * q.z) * aAt.w;
          vWorld = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`, /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vIn;
        varying float vLong;
        flat varying vec3 vX;
        flat varying vec3 vY;
        flat varying vec4 vRootC;
        flat varying vec4 vTipC;
        flat varying float vSeed;
        void main() {
          if (uClip > 0.5 && vWorld.y < ${POOL.toFixed(1)}) discard;
          vec3 to = vWorld - cameraPosition;
          float dist = max(length(to), 1e-3);
          vec3 rd = to / dist;
          vec3 N = cross(dFdx(vWorld), dFdy(vWorld));
          float nl = length(N);
          N = nl > 1e-12 ? N / nl : -rd;
          if (dot(N, rd) > 0.0) N = -N;
          vec3 Z = cross(vX, vY);
          float up = clamp(vIn.y / max(vLong, 1e-3), 0.0, 1.0);
          float nv = clamp(-dot(N, rd), 0.0, 1.0);

          // faces are not perfect: faint steps and ripples of growth
          float line = dsNoise(vec2(vIn.y * 7.0 + vSeed * 30.0, floor(dot(N, vX) * 3.0 + dot(N, Z) * 7.0)));
          vec3 Ns = normalize(N + vY * (line - 0.5) * 0.09);

          // in through this face, across the prism, off the far face
          vec3 r1 = refract(rd, Ns, 0.647);
          vec3 l = vec3(dot(r1, vX), dot(r1, vY), dot(r1, Z));
          vec2 n0 = vec2(0.0, 1.0), n1 = vec2(0.8660254, 0.5), n2 = vec2(0.8660254, -0.5);
          vec3 dn = vec3(dot(l.xz, n0), dot(l.xz, n1), dot(l.xz, n2));
          vec3 pn = vec3(dot(vIn.xz, n0), dot(vIn.xz, n1), dot(vIn.xz, n2));
          vec3 sn = vec3(dn.x < 0.0 ? -1.0 : 1.0, dn.y < 0.0 ? -1.0 : 1.0, dn.z < 0.0 ? -1.0 : 1.0);
          vec3 tn = max((0.8660254 * sn - pn) / (sn * max(abs(dn), vec3(1e-3))), 0.0);
          tn += step(tn, vec3(0.03)) * 9.0; // not the face we came in by
          float t = min(tn.x, min(tn.y, tn.z));
          vec2 wn = t == tn.x ? n0 * sn.x : (t == tn.y ? n1 * sn.y : n2 * sn.z);
          t = min(t, 5.0);
          float yb = vIn.y + l.y * t;
          vec3 far = vec3(wn.x, 0.0, wn.y);
          // the far side slopes where the point begins
          if (yb > vLong - 1.1) far = normalize(vec3(wn.x, 0.75, wn.y));
          vec3 l2 = reflect(l, far);
          vec3 r2 = vX * l2.x + vY * l2.y + Z * l2.z;
          // colour gathers towards the tip; veils and feathers near the foot
          float yin = clamp((vIn.y + yb) * 0.5 / max(vLong, 1e-3), 0.0, 1.0);
          float zone = smoothstep(0.25, 0.95, yin + 0.12 * sin(yin * 26.0 + vSeed * 9.0) * 0.5);
          vec3 tint = mix(vRootC.rgb, vTipC.rgb, zone);
          vec3 pass = pow(max(tint, vec3(0.012)), vec3(0.35 + 0.55 * min(t, 2.5)));
          vec3 back = cave(vWorld, r2);
          // a second, straight way out for clear stone
          vec3 thru = cave(vWorld, normalize(mix(rd, r1, 0.6)));
          vec3 c = pass * (back * 0.95 + thru * 0.35 * vTipC.w);
          if (vRootC.w > 0.5) {
            // calcite: honey-clear, so each face shows a different depth of the same gold
            float seen = dot(back, vec3(0.36, 0.4, 0.24)) + 0.4 * dot(thru, vec3(0.33));
            vec3 gold = pow(max(vTipC.rgb, vec3(0.01)), vec3(mix(1.9, 0.8, clamp(seen * 0.9 + 0.35 * up, 0.0, 1.0))));
            c = gold * (0.12 + 0.35 * up + seen * 0.75);
          }
          float veil = smoothstep(0.42, 0.8, dsNoise3(vec3(vIn.x * 1.6, vIn.y * 1.1, vIn.z * 1.6) + r1 * 0.8 + vSeed * 40.0)) * (1.0 - 0.75 * zone);
          vec3 light = soft(vWorld, N);
          float lit = beam(vWorld);
          vec3 sun = uSun * lit;
          vec3 body = mix(vRootC.rgb, tint, 0.6);
          c += body * light * (0.16 + 0.62 * veil + (vRootC.w > 0.5 ? 0.08 : 0.0));
          // sunlight goes in and fills the crystal
          c += pass * sun * (0.1 + 0.4 * veil + 0.24 * max(dot(N, uSunDir), 0.0));
          c += body * sun * 0.16 * max(dot(N, uSunDir), 0.0);
          // the polished outside
          vec3 R = reflect(rd, Ns);
          float fr = 0.05 + 0.95 * pow(1.0 - nv, 5.0);
          c += cave(vWorld, R) * fr;
          c += uSun * (0.15 + 0.85 * lit) * smoothstep(0.985, 0.999, dot(R, uSunDir)) * 2.2;
          c += uSun * (0.1 + 0.9 * lit) * smoothstep(0.96, 0.995, dot(r2, uSunDir)) * pass * 2.0;
          // edges catch the light, where they are wide enough to see
          vec3 e = abs(pn);
          float first = max(e.x, max(e.y, e.z));
          float second = e.x + e.y + e.z - first - min(e.x, min(e.y, e.z));
          float edge = 1.0 - smoothstep(0.0, 0.035 + fwidth(first - second) * 1.2, first - second);
          c += body * (light * 0.9 + sun * 0.5) * edge * 0.26 * (1.0 - smoothstep(30.0, 60.0, dist));
          c *= mix(0.22, 1.0, smoothstep(0.0, 0.62, up)); // crowded together at the foot
          if (vWorld.y < ${POOL.toFixed(1)}) c *= exp((vWorld.y - ${POOL.toFixed(1)}) * vec3(0.5, 0.55, 0.25));
          gl_FragColor = vec4(air(c, vWorld), 1.0);
        }`, { side: THREE.DoubleSide })), 0);
    }

    // ---- the pool ---------------------------------------------------------------------------------------------------------------
    const drops = [[-3.5, 6, 7.3], [7.5, -4, 11.1], [-13, 10, 9.4]];
    u.uRings = { value: drops.map(([x, z]) => new THREE.Vector4(x, z, 50, 1)) };
    const pool = put(new THREE.Mesh(new THREE.CircleGeometry(60, 48).rotateX(-Math.PI / 2).translate(0, POOL, 0), shader('GeodePool', /* glsl */ `
      varying vec3 vWorld;
      void main() { vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
      uniform sampler2D uMirror;
      uniform vec2 uRes;
      uniform vec4 uRings[3];
      uniform vec3 uWater;
      varying vec3 vWorld;
      void main() {
        vec3 to = vWorld - cameraPosition;
        float dist = max(length(to), 1e-3);
        vec3 V = -to / dist;
        vec2 p = vWorld.xz;
        vec2 g = 0.018 * (vec2(dsNoise(p * 0.5 + uTime * 0.12), dsNoise(p * 0.5 + 30.0 - uTime * 0.1)) - 0.5);
        for (int i = 0; i < 3; i++) {
          vec2 o = p - uRings[i].xy;
          float r = max(length(o), 0.05);
          float age = uRings[i].z;
          float w = exp(-sq((r - 2.6 * age) / (0.9 + age * 0.4))) * exp(-age * 0.55);
          g += o / r * sin((r - 2.6 * age) * 4.2) * w * 0.07;
        }
        vec3 N = normalize(vec3(g.x, 1.0, g.y));
        vec2 uv = gl_FragCoord.xy / max(uRes, vec2(1.0)) + vec2(N.x, N.z) * 0.8 / (1.0 + dist * 0.03);
        vec3 m = textureLod(uMirror, clamp(vec2(uv.x, 1.0 - uv.y), 0.002, 0.998), 0.0).rgb;
        float nv = max(dot(N, V), 0.0);
        float fr = 0.22 + 0.78 * pow(1.0 - nv, 3.0);
        // where the beam goes in it lights the water
        float lit = beam(vWorld);
        vec3 c = m * fr + uWater * (uAmb * 0.6 + uPale * 0.05) * (1.0 - fr);
        c += uSun * lit * uWater * 0.7;
        float net = pow(max(1.0 - abs(dsNoise(p * 1.7 + g * 26.0 + uTime * 0.2) - 0.5) * 2.0, 0.0), 12.0) * pow(max(1.0 - abs(dsNoise(p * 2.3 - uTime * 0.17 + 9.0) - 0.5) * 2.0, 0.0), 3.0);
        c += uSun * lit * net * 0.1;
        gl_FragColor = vec4(air(c, vWorld), mix(0.72, 1.0, fr));
      }`, { transparent: true })), 3);
    mirror = createPoolMirror({ scene, renderer, camera, level: POOL, scale: coarse ? 0.35 : 0.5, hide: [pool] });
    u.uMirror.value = mirror.texture;

    // ---- the beam itself, in dusty air ------------------------------------------------------------------------------------------------
    {
      const foot = 78;
      const g = new THREE.CylinderGeometry(WIDE * 1.28, WIDE * 1.28, foot, 40, 1, true);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), sunDir));
      const c = HOLE.clone().addScaledVector(sunDir, -foot / 2);
      g.translate(c.x, c.y, c.z);
      put(new THREE.Mesh(g, shader('GeodeBeam', /* glsl */ `
        varying vec3 vWorld;
        void main() { vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec3 rd = vWorld - cameraPosition;
          float d0 = max(length(rd), 1e-3);
          rd /= d0;
          // the way through a round shaft of light, in closed form
          vec3 o = vWorld - HOLE;
          vec3 a = o - uSunDir * dot(o, uSunDir);
          vec3 b = rd - uSunDir * dot(rd, uSunDir);
          float bb = max(dot(b, b), 1e-4);
          float t1 = clamp(-2.0 * dot(a, b) / bb, 0.0, 60.0);
          if (rd.y < -1e-3) t1 = min(t1, max((${POOL.toFixed(1)} - vWorld.y) / rd.y, 0.0));
          float sum = 0.0;
          float jit = dsHash12(gl_FragCoord.xy);
          for (int i = 0; i < 5; i++) {
            vec3 q = vWorld + rd * t1 * (float(i) + jit) / 5.0;
            vec3 h = q - HOLE;
            vec3 across = h - uSunDir * dot(h, uSunDir);
            vec2 s = vec2(dot(across, HX), dot(across, HY));
            // streaks, because the edge is broken and the crystals stand in the way
            float n = dsNoise(s * 0.62 + 5.0) * 0.6 + dsNoise(s * 1.6 + uTime * 0.03) * 0.4;
            sum += beam(q) * (0.3 + 1.2 * smoothstep(0.35, 0.72, n)) * (0.7 + 0.6 * dsNoise3(q * 0.16 + vec3(0.0, -uTime * 0.05, uTime * 0.03)));
          }
          float s = max(dot(rd, uSunDir), 0.0);
          vec3 c = uSun * sum / 5.0 * t1 * 0.0016 * (0.7 + 1.6 * s * s * s);
          gl_FragColor = vec4(c, 1.0);
        }`, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })), 6);
    }

    // ---- a lantern on the bank, for the night
    if (P.lamp[1] > 0) {
      const parts = [];
      const add = (g, k) => parts.push([g.index ? g.toNonIndexed() : g, k]);
      const [x, y, z] = [lampAt.x, POOL, lampAt.z];
      add(new THREE.CylinderGeometry(3.4, 4.2, 1.2, 9).translate(x, y - 0.05, z), 2);
      add(new THREE.CylinderGeometry(1.0, 1.15, 0.3, 6).translate(x, y + 0.75, z), 0);
      add(new THREE.CylinderGeometry(0.75, 0.75, 1.9, 6, 1, true).translate(x, y + 1.85, z), 1);
      add(new THREE.ConeGeometry(1.25, 0.8, 6).translate(x, y + 3.2, z), 0);
      add(new THREE.TorusGeometry(0.42, 0.07, 6, 16).translate(x, y + 3.95, z), 0);
      for (let k = 0; k < 6; k++) add(new THREE.CylinderGeometry(0.07, 0.07, 1.95, 5).translate(x + Math.sin((k / 6) * TAU) * 0.8, y + 1.85, z + Math.cos((k / 6) * TAU) * 0.8), 0);
      const pos = [], nor = [], how = [];
      for (const [g, k] of parts) {
        pos.push(...g.attributes.position.array);
        nor.push(...g.attributes.normal.array);
        for (let i = 0; i < g.attributes.position.count; i++) how.push(k);
        g.dispose();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aKind', new THREE.Float32BufferAttribute(how, 1));
      put(new THREE.Mesh(g, shader('GeodeLantern', /* glsl */ `
        attribute float aKind;
        varying vec3 vWorld;
        varying vec3 vN;
        varying float vKind;
        void main() { vWorld = position; vN = normal; vKind = aKind; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vN;
        varying float vKind;
        void main() {
          if (uClip > 0.5 && vWorld.y < ${POOL.toFixed(1)}) discard;
          vec3 N = vN / max(length(vN), 1e-4);
          vec3 c;
          if (vKind > 0.5 && vKind < 1.5) {
            float f = 0.86 + 0.14 * sin(uTime * 7.0 + sin(uTime * 3.1) * 2.0);
            c = uLamp * (1.6 + 3.4 * exp(-sq(vWorld.y - uLampAt.y + 0.5) * 2.4)) * f;
          } else {
            vec3 b = vKind > 1.5 ? vec3(0.16, 0.13, 0.17) * (0.6 + 0.8 * dsNoise3(vWorld * 1.7)) : vec3(0.34, 0.2, 0.1);
            vec3 L = uLampAt - vWorld;
            float d2 = max(dot(L, L), 0.3);
            c = b * (uAmb * (0.6 + 0.4 * N.y) + uLamp * 7.0 * max(dot(N, L) * inversesqrt(d2) * 0.8 + 0.2, 0.0) / (d2 + 1.0));
          }
          gl_FragColor = vec4(air(c, vWorld), 1.0);
        }`, { side: THREE.DoubleSide })), 1);
    }

    // ---- dust in the beam, and the drips
    {
      const n = coarse ? 260 : 560;
      const pos = new Float32Array(n * 3), seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, TAU), r = WIDE * 1.1 * Math.sqrt(rng.next());
        const p = HOLE.clone().addScaledVector(ax, Math.cos(a) * r).addScaledVector(ay, Math.sin(a) * r).addScaledVector(sunDir, -rng.range(0, 48));
        pos.set([p.x, p.y, p.z], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      put(new THREE.Points(g, shader('GeodeDust', CAVE + /* glsl */ `
        attribute float aSeed;
        uniform vec2 uRes;
        varying float vA;
        void main() {
          vec3 p = position;
          p += 1.6 * vec3(sin(uTime * 0.13 + aSeed * 50.0), sin(uTime * 0.11 + aSeed * 90.0), cos(uTime * 0.12 + aSeed * 70.0));
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = max(-mv.z, 0.5);
          float size = (0.03 + 0.06 * aSeed * aSeed) * 2.2 * uRes.y / d;
          vA = beam(p) * min(size * size * 0.3, 1.0) * (0.5 + 0.5 * sin(uTime * (0.6 + aSeed) + aSeed * 90.0)) * step(${POOL.toFixed(1)}, p.y);
          gl_PointSize = clamp(size, 1.5, 14.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(uSun * 0.3 * vA * smoothstep(1.0, 0.2, r), 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false })), 7);
    }
    addUpdater((t) => drops.forEach(([x, z, period], i) => u.uRings.value[i].set(x, z, (t + i * 3.7) % period, 1)));

    return {
      post: P.post,
      update: () => lens.hide(),
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const a = Math.sin(t * 0.046);
        const b = Math.sin(t * 0.061 + 0.7);
        pos.set(lerp(0.5, -2.5, tall) + lerp(4.2, 2.2, tall) * a, 3.0 + 1.3 * b, lerp(25.5, 30, tall) - 1.4 * Math.cos(t * 0.046));
        look.set(lerp(1.5, 4.6, tall) + 1.6 * a, lerp(5.6, 5.8, tall) + 0.3 * b, -14);
      },
    };
  },
};
