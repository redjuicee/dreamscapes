import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { clamp, heading, lin, sunDirection } from '../util.js';

// Far below the reef: a bloom of glowing jellyfish pulsing through dark open water. Every jelly is
// one instance of a single mesh (bell, inner bell, frilled arms and trailing tentacles), and the
// vertex shader does all the swimming.
const PALETTES = [
  {
    deep: '#01030f', mid: '#072461', top: '#3a86d8', beam: ['#8fc8ff', 0.55],
    jellies: [['#ff4fc0', '#ffc9a0'], ['#8460ff', '#ff9ae6'], ['#3fcfff', '#c4f2ff']],
    grade: { contrast: 1.1, saturation: 1.12, lift: '#030620' },
  },
  {
    deep: '#010a0e', mid: '#05404f', top: '#4fd0c4', beam: ['#a8fff0', 0.45],
    jellies: [['#ff7a30', '#ffe08a'], ['#ff4f68', '#ffc070'], ['#4ff0cc', '#e4fff2']],
    grade: { contrast: 1.1, saturation: 1.1, lift: '#00100f' },
  },
  {
    deep: '#07021a', mid: '#30105e', top: '#a868f0', beam: ['#dcb8ff', 0.45],
    jellies: [['#38d0ff', '#d0fbff'], ['#ff58c8', '#ffe0f4'], ['#6c74ff', '#b8f0ff']],
    grade: { contrast: 1.1, saturation: 1.1, lift: '#0a0320' },
  },
];

// ---------------------------------------------------------------------------------------------
// The mesh holds no real positions, only where each vertex sits on the animal:
// aGeo = part (0 bell, 1 inner bell, 2 frilled arm, 3 tentacle), u along, v across or around, id.

function jellyGeometry({ rings, sectors, arms, armSegments, tentacles, tentacleSegments }) {
  const geo = [];
  const index = [];
  const grid = (part, nu, nv, at) => {
    const base = geo.length / 4;
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) geo.push(part, i / nu, ...at(j / nv));
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = base + i * (nv + 1) + j;
        const b = a + nv + 1;
        index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  };
  // back to front inside one animal: trailing parts first, then the inner bell, then the outer one
  for (let k = 0; k < tentacles; k++) grid(3, tentacleSegments, 1, (v) => [v * 2 - 1, (k + 0.5) / tentacles]);
  for (let k = 0; k < arms; k++) grid(2, armSegments, 4, (v) => [v * 2 - 1, (k + 0.5) / arms]);
  grid(1, Math.ceil(rings * 0.7), sectors, (v) => [v * Math.PI * 2, 0]);
  grid(0, rings, sectors, (v) => [v * Math.PI * 2, 0]);

  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((geo.length / 4) * 3), 3));
  g.setAttribute('aGeo', new THREE.BufferAttribute(new Float32Array(geo), 4));
  g.setIndex(index);
  return g;
}

const JELLY_VS = /* glsl */ `
  attribute vec4 aGeo;
  attribute vec4 iPos;    // centre, bell radius
  attribute vec4 iInfo;   // beat phase in cycles, fade, seed, haze override (0 = by distance)
  attribute vec3 iUp;     // the way it swims
  attribute vec3 iShape;  // bell height, tentacle length, arm length
  attribute vec3 iColA;
  attribute vec3 iColB;
  uniform float uTime;
  uniform float uHaze;
  varying vec3 vN;
  varying vec3 vV;
  varying vec4 vGeo;
  varying vec3 vA;
  varying vec3 vB;
  varying vec3 vMisc;     // clearness, seed, beat

  // One heartbeat: a quick squeeze, then a slow opening.
  float beat(float ph) {
    float x = fract(ph);
    return x < 0.32 ? smoothstep(0.0, 0.32, x) : 1.0 - smoothstep(0.32, 1.0, x);
  }

  vec3 bell(float u, float a, float ph, float inner) {
    float c = beat(ph - u * 0.14);
    float th = u * 1.98;
    float open = smoothstep(0.05, 1.0, u);
    float r = sin(th) * (1.0 - 0.3 * c * open) * (1.0 + 0.06 * open);
    float y = cos(th) * iShape.x * (1.0 + 0.16 * c) - 0.1 * c * open;
    r *= 1.0 + 0.035 * cos(a * 16.0) * smoothstep(0.78, 1.0, u);
    r *= 1.0 + 0.02 * sin(a * 3.0 + iInfo.z * 40.0 + uTime * 0.4) * open;
    if (inner > 0.5) { r *= 0.86; y = y * 0.66 - 0.04; }
    return vec3(r * cos(a), y, r * sin(a));
  }

  // Centre line of a trailing strand; the wave runs down it a little behind the bell's beat.
  vec3 strand(float s, float a, float id, float ph, float arm) {
    float len = arm > 0.5 ? iShape.z : iShape.y * (0.62 + 0.5 * fract(id * 7.31 + iInfo.z * 3.0));
    float lag = beat(ph - 0.16 - s * 0.55);
    float r0 = arm > 0.5 ? 0.16 : 0.9 * (1.0 - 0.3 * beat(ph - 0.14));
    float r = r0 * (1.0 - (arm > 0.5 ? 0.0 : 0.42) * s) * (1.0 + 0.1 * lag * s);
    float y0 = arm > 0.5 ? 0.12 * iShape.x : cos(1.98) * iShape.x * 1.05;
    vec3 p = vec3(cos(a) * r, y0 - s * len * (1.0 + 0.05 * lag), sin(a) * r);
    float w = uTime * 0.55 + iInfo.z * 30.0;
    float k = s * (0.25 + s) * (arm > 0.5 ? 0.34 : 0.5);
    p.x += k * (sin(w - s * 4.2 + id * 2.5) + 0.45 * sin(w * 1.7 - s * 8.0 + id * 9.0));
    p.z += k * (cos(w * 0.83 - s * 3.7 + id * 3.1) + 0.45 * cos(w * 1.5 - s * 7.0 + id * 7.0));
    return p;
  }

  void main() {
    float part = aGeo.x;
    float u = aGeo.y;
    float ph = iInfo.x;
    vec3 up = normalize(iUp);
    vec3 ax = normalize(cross(up, vec3(0.31, 0.02, 0.95)));
    mat3 frame = mat3(ax, up, cross(ax, up));
    float cs = cos(iInfo.z * 6.2832);
    float sn = sin(iInfo.z * 6.2832);
    vec3 p;
    vec3 n;
    vec3 centre = iPos.xyz;
    float dist = length(centre - cameraPosition);
    if (part < 1.5) {
      float a = aGeo.z;
      p = bell(u, a, ph, part);
      float uu = max(u, 0.02);
      vec3 du = bell(uu + 0.01, a, ph, part) - bell(uu - 0.01, a, ph, part);
      vec3 da = bell(uu, a + 0.02, ph, part) - bell(uu, a - 0.02, ph, part);
      n = normalize(cross(da, du));
    } else {
      float arm = part < 2.5 ? 1.0 : 0.0;
      float a = aGeo.w * 6.2832;
      vec3 c0 = strand(u, a, aGeo.w, ph, arm);
      vec3 tangent = normalize(strand(u + 0.02, a, aGeo.w, ph, arm) - c0);
      vec3 eye = (cameraPosition - centre) * frame / iPos.w;
      eye.xz = eye.xz * mat2(cs, sn, -sn, cs); // into the animal's own turned frame
      eye = normalize(eye - c0);
      vec3 side = normalize(cross(tangent, eye) + vec3(1e-5, 0.0, 0.0));
      float w = arm > 0.5
        ? 0.17 * smoothstep(0.0, 0.1, u) * pow(max(1.0 - u, 0.0), 0.6)
        : max(0.011 * (1.0 - 0.7 * u), dist * 0.00055 / iPos.w);
      p = c0 + side * aGeo.z * w;
      if (arm > 0.5) {
        // ruffled edges
        float fr = abs(aGeo.z);
        p += eye * sin(u * 46.0 + aGeo.z * 2.0 + aGeo.w * 20.0 - uTime * 1.1) * 0.05 * fr * (1.0 - u);
        p += side * sin(u * 31.0 + aGeo.w * 11.0 + uTime * 0.8) * 0.045 * fr * (1.0 - u);
      }
      n = eye;
    }
    p.xz = mat2(cs, sn, -sn, cs) * p.xz;
    n.xz = mat2(cs, sn, -sn, cs) * n.xz;
    vec3 world = centre + frame * p * iPos.w;
    vN = frame * n;
    vV = cameraPosition - world;
    vGeo = aGeo;
    vA = iColA;
    vB = iColB;
    float d = length(vV);
    float clear = iInfo.w > 0.0 ? iInfo.w : exp(-d * uHaze);
    clear *= smoothstep(1.2, 4.0, d) * iInfo.y;
    vMisc = vec3(clear, iInfo.z, ph);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }`;

const JELLY_FS =
  NOISE_GLSL +
  /* glsl */ `
  uniform float uTime;
  uniform vec3 uTop;
  varying vec3 vN;
  varying vec3 vV;
  varying vec4 vGeo;
  varying vec3 vA;
  varying vec3 vB;
  varying vec3 vMisc;

  // squared by hand: pow() of a negative number is undefined on real graphics cards
  float sq(float x) { return x * x; }

  void main() {
    float part = vGeo.x;
    float u = clamp(vGeo.y, 0.0, 1.0);
    float v = vGeo.z;
    vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0));
    vec3 V = normalize(vV);
    float edge = sq(1.0 - abs(dot(N, V)));
    // now and then a pulse of light runs from the crown to the tips
    float run = fract(uTime * 0.07 + vMisc.y * 7.0) * 5.0;
    vec3 col;
    float alpha;
    if (part < 0.5) {
      float ribs = pow(abs(cos(v * 8.0)), 18.0) * smoothstep(0.12, 0.5, u) * (1.0 - 0.5 * smoothstep(0.9, 1.0, u));
      float hem = smoothstep(0.9, 0.99, u);
      float freckle = smoothstep(0.7, 0.86, dsNoise(vec2(v * 7.0, u * 16.0) + vMisc.y * 50.0)) * smoothstep(0.1, 0.4, u) * (1.0 - hem);
      float wave = exp(-sq((run - u) * 6.0));
      // canals that fork on their way to the hem, faint rings of muscle, and a bright bead on every lappet
      float fork = v * 16.0 + sin(u * 21.0 + vMisc.y * 9.0) * 0.35 * u;
      float canal = pow(abs(cos(fork)), 40.0) * smoothstep(0.45, 0.62, u) + pow(abs(cos(fork * 2.0 + sin(u * 33.0) * 0.4)), 30.0) * smoothstep(0.7, 0.82, u) * 0.7;
      float rings = 0.5 + 0.5 * sin(u * 95.0);
      float bead = pow(0.5 + 0.5 * cos(v * 32.0), 6.0) * exp(-sq((u - 0.965) / 0.018));
      col = vA * (0.035 + 0.8 * edge) + mix(vA, vB, 0.6) * (ribs * 0.16 + canal * 0.2 * (1.0 - hem) + rings * rings * 0.035 * smoothstep(0.3, 0.8, u));
      col += vB * bead * (0.7 + 0.5 * sin(uTime * 0.9 + v * 3.0 + vMisc.y * 20.0));
      col += vB * (hem * 0.38 + freckle * 0.12 + wave * 0.18);
      col += uTop * max(N.y, 0.0) * (0.05 + 0.35 * edge);
      alpha = 0.08 + 0.5 * edge + 0.12 * hem;
    } else if (part < 1.5) {
      // a glowing clover traced under the crown, with fine folds inside it
      float clover = 0.36 + 0.1 * cos(v * 5.0) + 0.012 * sin(v * 35.0);
      float bow = exp(-sq((u - clover) / 0.03)) + 0.35 * exp(-sq((u - clover * 0.72) / 0.035));
      float core = exp(-u * u * 12.0);
      float folds = pow(max(0.5 + 0.5 * cos(v * 20.0), 0.0), 3.0) * smoothstep(0.05, 0.2, u) * (1.0 - smoothstep(clover - 0.1, clover, u));
      col = vB * (bow * 0.62 + core * 0.4 + folds * 0.14 + 0.02) + vA * edge * 0.26;
      alpha = 0.05 + 0.25 * bow + 0.2 * core;
    } else if (part < 2.5) {
      float fade = pow(1.0 - u, 1.1) * smoothstep(0.0, 0.05, u);
      float frill = 0.35 + 0.65 * v * v;
      // lace: gathered folds, thin between them and bright along the ruffled hem
      float fold = dsNoise(vec2(u * 34.0 + sin(v * 3.0) * 1.5, v * 2.6 + vGeo.w * 30.0));
      float veins = 0.3 + 1.25 * smoothstep(0.38, 0.72, fold) * smoothstep(1.0, 0.8, fold);
      veins += 0.9 * smoothstep(0.75, 0.97, abs(v)) * (0.6 + 0.4 * sin(u * 80.0 + vGeo.w * 9.0));
      float wave = exp(-sq((run - 1.0 - u * 1.4) * 4.0));
      col = mix(vB, vA, smoothstep(0.0, 0.7, u)) * (frill * veins * 0.36 + wave * 0.25) * fade;
      alpha = 0.26 * fade * frill * min(veins, 1.0);
    } else {
      float fade = pow(1.0 - u, 1.25) * smoothstep(0.0, 0.02, u);
      float bead = pow(max(0.5 + 0.5 * sin(u * 120.0 + vGeo.w * 50.0), 0.0), 8.0);
      float wave = exp(-sq((run - 1.0 - u * 2.4) * 3.0));
      col = (vA * 0.5 + vB * (bead * 0.55 + wave * 0.7)) * fade;
      alpha = 0.3 * fade;
    }
    gl_FragColor = vec4(col * vMisc.x, alpha * vMisc.x * 0.85);
  }`;

// A school of jellies that share a mesh. Kept sorted from far to near so their veils overlap correctly.
function createSwarm(uniforms, geometry, jellies) {
  const n = jellies.length;
  const attrs = {};
  for (const [name, size] of [['iPos', 4], ['iInfo', 4], ['iUp', 3], ['iShape', 3], ['iColA', 3], ['iColB', 3]]) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);
    a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    attrs[name] = a;
  }
  geometry.instanceCount = n;
  const material = new THREE.ShaderMaterial({
    name: 'Jellyfish',
    uniforms,
    vertexShader: JELLY_VS,
    fragmentShader: JELLY_FS,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending, // premultiplied: it glows, and still veils what is behind it
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const order = jellies.slice();
  const update = (t, camera) => {
    for (const j of order) {
      j.move(t, j);
      j.depth = j.pos.distanceToSquared(camera.position);
    }
    order.sort((a, b) => b.depth - a.depth);
    order.forEach((j, i) => {
      attrs.iPos.setXYZW(i, j.pos.x, j.pos.y, j.pos.z, j.size);
      attrs.iInfo.setXYZW(i, t * j.rate + j.seed * 10, j.fade, j.seed, j.haze || 0);
      attrs.iUp.setXYZ(i, j.up.x, j.up.y, j.up.z);
      attrs.iShape.setXYZ(i, ...j.shape);
      attrs.iColA.setXYZ(i, ...j.colA);
      attrs.iColB.setXYZ(i, ...j.colB);
    });
    for (const k in attrs) attrs[k].needsUpdate = true;
  };
  return { mesh, update };
}

// Open water: black below, blue above, with slow beams fanning down from a far-off surface.
function createWater(P, lightDir, uTime) {
  const material = new THREE.ShaderMaterial({
    name: 'DeepWater',
    uniforms: {
      uTime,
      uDeep: { value: new THREE.Color(P.deep) },
      uMid: { value: new THREE.Color(P.mid) },
      uTopCol: { value: new THREE.Color(P.top) },
      uBeam: { value: new THREE.Color(...lin(P.beam[0], P.beam[1])) },
      uL: { value: lightDir },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uMid;
      uniform vec3 uTopCol;
      uniform vec3 uBeam;
      uniform vec3 uL;
      varying vec3 vDir;
      void main() {
        vec3 rd = normalize(vDir);
        float sd = max(dot(rd, uL), 0.0);
        vec3 col = mix(uDeep, uMid, smoothstep(-0.55, 0.75, rd.y + 0.35 * sd - 0.12));
        col += uTopCol * (0.05 * pow(sd, 2.0) + 0.22 * pow(sd, 7.0));
        // beams: noise that only depends on the angle around the light
        vec3 X = normalize(cross(uL, vec3(1.0, 0.0, 0.0)));
        vec3 Y = cross(uL, X);
        vec2 a = normalize(vec2(dot(rd, X), dot(rd, Y)) + 1e-5);
        float b = dsNoise(a * 5.0 + vec2(uTime * 0.05, 3.0)) * dsNoise(a * 13.0 - vec2(uTime * 0.08, uTime * 0.03));
        b = smoothstep(0.18, 0.75, b);
        col += uBeam * b * pow(sd, 3.0) * (1.0 - 0.6 * pow(sd, 30.0));
        // faint drifting murk, so the dark is never flat
        col *= 0.82 + 0.36 * dsFbm3(rd * 2.6 + vec3(0.0, -uTime * 0.012, uTime * 0.008));
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.4);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

export default {
  id: 'jellyfish-bloom',
  title: 'Jellyfish Bloom',
  subtitle: 'Glowing jellies pulsing through the deep',
  swatch: ['#ff6fd0', '#0a2a6e'],
  seed: 8,

  build({ scene, atmo, rng, addUpdater, camera }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(0, 360);
    const fwd = heading(look);
    const right = heading(look + 90);
    const lightSide = rng.sign();
    const lightDir = sunDirection(look + lightSide * rng.range(12, 30), rng.range(48, 60));
    atmo.set({ zenith: P.mid, horizon: P.mid, ground: P.deep, sunDir: lightDir, sunColor: P.top, glow: [0, 4, 0, 1], horizonGlow: 0, fog: { density: 0 } });
    scene.add(createWater(P, lightDir, atmo.uniforms.uTime));

    // Place things in the camera's own frame: x across, y up, d ahead.
    const at = (x, y, d) => new THREE.Vector3().addScaledVector(right, x).addScaledVector(fwd, d).setY(y);
    // pale colours are held back, so a bright pulse never washes a whole animal out to white
    const paint = (hex, most) => {
      const c = lin(hex);
      const luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      return c.map((k) => k * Math.min(1, most / luma));
    };
    const colours = () => {
      const [a, b] = rng.pick(P.jellies);
      return { colA: paint(a, rng.range(0.27, 0.36)), colB: paint(b, rng.range(0.5, 0.66)) };
    };
    const jelly = (home, size, extra) => ({
      pos: home.clone(),
      up: new THREE.Vector3(0, 1, 0),
      home,
      size,
      seed: rng.next(),
      rate: rng.range(0.2, 0.27) / Math.pow(size, 0.35),
      fade: 1,
      shape: [rng.range(0.62, 0.98), rng.range(3.6, 5.6), rng.range(2.0, 3.4)],
      ...colours(),
      ...extra,
    });

    // The ones you came for: large, close, wandering slow loops around their place in the frame.
    const wander = (amp) => (t, j) => {
      const a = j.seed * 50;
      const w = 0.06;
      j.pos.set(
        j.home.x + amp * Math.sin(t * w + a),
        j.home.y + amp * 0.8 * Math.sin(t * w * 1.3 + a * 1.7),
        j.home.z + amp * Math.cos(t * w * 0.8 + a * 0.6),
      );
      // each squeeze gives a little push
      j.pos.addScaledVector(j.up, 0.1 * j.size * Math.sin((t * j.rate + j.seed * 10) * Math.PI * 2 - 1.4));
      const lean = 0.42;
      j.up.set(lean * Math.cos(t * w + a), 1, -lean * Math.sin(t * w * 0.8 + a * 0.6)).normalize();
    };
    // tall phone screens see a narrower slice, so there the cast stands a little closer in and further back
    const narrow = 1 - clamp(camera.aspect / 1.4, 0.35, 1);
    const s = -lightSide * (1 - 0.45 * narrow);
    const stage = (x, y, d) => at(x, y * (1 + 0.5 * narrow), d * (1 + 0.75 * narrow));
    const heroes = [
      jelly(stage(s * rng.range(1.3, 2.0), rng.range(1.5, 2.2), rng.range(11.5, 13)), rng.range(1.85, 2.2), { move: wander(0.7) }),
      jelly(stage(-s * rng.range(4.2, 5.6), rng.range(-0.4, 1.0), rng.range(15, 18)), rng.range(1.5, 1.9), { move: wander(0.9) }),
      jelly(stage(s * rng.range(6.5, 8.5), rng.range(-3.5, -1.5), rng.range(17, 21)), rng.range(1.3, 1.7), { move: wander(1.0) }),
      jelly(stage(-s * rng.range(0.5, 2.5), rng.range(4.5, 6.5), rng.range(20, 24)), rng.range(1.2, 1.7), { move: wander(1.0) }),
      jelly(stage(-s * rng.range(9, 11), rng.range(3, 6), rng.range(21, 25)), rng.range(1.3, 1.8), { move: wander(1.1) }),
      jelly(stage(-s * rng.range(1.5, 3.2), rng.range(-5.6, -4.4), rng.range(16, 19)), rng.range(0.8, 1.1), { move: wander(0.8) }),
    ];
    heroes[0].shape = [0.9, 5.2, 3.2];
    heroes[1].colA = paint(P.jellies[1][0], 0.34);
    heroes[1].colB = paint(P.jellies[1][1], 0.6);
    heroes[0].colA = paint(P.jellies[0][0], 0.34);
    heroes[0].colB = paint(P.jellies[0][1], 0.6);

    // The rest of the bloom climbs slowly through the dark, fading in below and out above.
    const crowd = [];
    for (let i = 0; i < 84; i++) {
      const d = 26 + 52 * Math.pow(rng.next(), 0.8);
      const tall = d * 0.75 + 8;
      const x = rng.range(-1, 1) * (d * 0.95);
      const start = rng.next();
      const speed = rng.range(0.16, 0.34) / tall;
      const j = jelly(at(x, 0, d), rng.range(0.55, 1.5), {});
      j.move = (t, me) => {
        const k = (start + t * speed) % 1;
        const a = me.seed * 60;
        me.pos.set(me.home.x + Math.sin(t * 0.05 + a) * 1.4, (k - 0.5) * tall * 1.5 + 2, me.home.z + Math.cos(t * 0.043 + a) * 1.4);
        me.up.set(0.35 * Math.cos(t * 0.05 + a), 1, -0.3 * Math.sin(t * 0.043 + a)).normalize();
        me.fade = Math.min(1, k * 8, (1 - k) * 8);
      };
      crowd.push(j);
    }
    // And something vast, barely there, far behind them all.
    const giant = jelly(at(-s * rng.range(12, 26), rng.range(16, 24), 110), rng.range(20, 26), { move: wander(3), haze: 0.13, rate: 0.045 });
    giant.shape = [0.8, 3.4, 2.4];

    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uHaze: { value: 0.024 },
      uTop: { value: new THREE.Color(...lin(P.top, 1)) },
    };
    const far = createSwarm(uniforms, jellyGeometry({ rings: 12, sectors: 32, arms: 4, armSegments: 16, tentacles: 12, tentacleSegments: 16 }), [...crowd]);
    const near = createSwarm(uniforms, jellyGeometry({ rings: 30, sectors: 96, arms: 5, armSegments: 56, tentacles: 36, tentacleSegments: 56 }), heroes);
    const back = createSwarm(uniforms, jellyGeometry({ rings: 24, sectors: 64, arms: 5, armSegments: 40, tentacles: 28, tentacleSegments: 32 }), [giant]);
    back.mesh.renderOrder = 1;
    far.mesh.renderOrder = 2;
    near.mesh.renderOrder = 3;
    for (const g of [back, far, near]) {
      scene.add(g.mesh);
      addUpdater(g.update);
    }

    const snow = createParticles({ rng, count: 1300, box: [44, 30, 44], color: [P.top, 0.8], size: 0.035, velocity: [0.05, -0.12, 0.03], sway: 0.5, opacity: 0.6, twinkle: 0.4 });
    const sparks = createParticles({ rng, count: 260, box: [36, 24, 36], color: [P.jellies[2][0], 2.2], size: 0.055, velocity: [-0.04, 0.1, 0.05], sway: 0.9, opacity: 0.9, twinkle: 1 });
    for (const p of [snow, sparks]) {
      // keep motes off the lens, where they turn into blobs
      p.object.material.vertexShader = p.object.material.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(2.0, 7.0, dist)');
      scene.add(p.object);
      addUpdater(p.update);
    }

    return {
      post: {
        exposure: 1.1,
        bloom: [0.45, 0.65, 0.65],
        vignette: 0.45,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.021) * 1.6;
        const d = Math.sin(t * 0.016) * 1.4;
        pos.copy(at(x, Math.sin(t * 0.027) * 0.7, d));
        const aim = heading(look + Math.sin(t * 0.017) * 4);
        target.set(pos.x + aim.x * 20, pos.y + 1.6 + Math.sin(t * 0.019) * 0.8, pos.z + aim.z * 20);
      },
    };
  },
};
