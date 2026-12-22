import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { DEG, clamp, lerp, lin, mix3, sunDirection } from '../util.js';

// Tens of thousands of starlings over a winter marsh. No bird is moved by the processor: each one
// has a place in a simple swirling disc, and a small shader folds that disc through a chain of
// slow shearing waves. Shearing never bunches the birds up or thins them out in space, exactly like
// a real flock; the dark folds and pale veils appear by themselves where you look through the
// sheet edge-on or face-on.

const PALETTES = [
  {
    // pale lemon: a clear cold evening with the sun behind high thin cloud
    zenith: '#7c9bc0', mid: '#c3d0d2', low: '#f6eab6', rim: '#fbf0c0', sun: '#fff3c4', sunI: 0.95, az: [7, 13], el: [6.5, 8.5],
    veil: ['#fbf4de', '#94a0ae'], cover: 0.56, streak: 0.6, disc: 1, gap: 0,
    ink: '#16181d', reed: '#5a4a34', plume: '#c9ae84', wood: '#4a443e', land: '#7c8488', fog: 0.0016, mist: 0.25, swatch: null,
    exposure: 1.0, grade: { contrast: 1.08, saturation: 1.06, lift: '#05070c', gain: '#fffdf6' },
  },
  {
    // cold blue-grey, mist lying on the water
    zenith: '#6f879e', mid: '#a9bac6', low: '#dbe3e4', rim: '#e6ebea', sun: '#f4f3e6', sunI: 0.7, az: [-14, -8], el: [8, 10],
    veil: ['#e6edee', '#71859a'], cover: 0.62, streak: 0.35, disc: 0.7, gap: 0,
    ink: '#141a22', reed: '#44484a', plume: '#a3a196', wood: '#3c4246', land: '#7f919e', fog: 0.0042, mist: 1.0,
    exposure: 0.9, grade: { contrast: 1.1, saturation: 0.98, lift: '#040912', gain: '#f8fcff' },
  },
  {
    // rose pearl: the last flush inside a shell of cloud
    zenith: '#959db2', mid: '#d3cccd', low: '#f3dfd2', rim: '#f9eadc', sun: '#ffe6cf', sunI: 0.8, az: [10, 17], el: [5, 7],
    veil: ['#fdeee2', '#a09fb2'], cover: 0.6, streak: 0.6, disc: 0.85, gap: 0,
    ink: '#1b1822', reed: '#54453f', plume: '#c4a290', wood: '#46404a', land: '#8d8a9c', fog: 0.0022, mist: 0.5,
    exposure: 0.95, grade: { contrast: 1.08, saturation: 1.0, lift: '#08060e', gain: '#fffaf8' },
  },
  {
    // silver storm light: a lid of dark cloud and one bright gap along the horizon
    zenith: '#3e4a56', mid: '#6c7a86', low: '#dfe2d6', rim: '#f2f0dc', sun: '#f8f4dc', sunI: 0.9, az: [-10, 8], el: [3.6, 4.6],
    veil: ['#9aa6ae', '#46525e'], cover: 0.85, streak: 0.8, disc: 0.0, gap: 1,
    ink: '#0f1318', reed: '#3e3a34', plume: '#a2977c', wood: '#33363a', land: '#56636c', fog: 0.0018, mist: 0.3,
    exposure: 0.95, grade: { contrast: 1.12, saturation: 1.0, lift: '#03060b', gain: '#fdfeff' },
  },
];

const LITE = window.matchMedia('(pointer: coarse)').matches;

// ---------------------------------------------------------------------------------------------
// Sky

function pearlSky(atmo, P, seed) {
  const material = new THREE.ShaderMaterial({
    name: 'PearlSky',
    uniforms: {
      ...atmo.uniforms,
      uMid: { value: new THREE.Color(P.mid) },
      uRim: { value: new THREE.Color(P.rim) },
      uVeilA: { value: new THREE.Color(P.veil[0]) },
      uVeilB: { value: new THREE.Color(P.veil[1]) },
      uVeil: { value: new THREE.Vector4(P.cover, P.streak, P.disc, P.gap) },
      uSeed: { value: seed },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uMid;
      uniform vec3 uRim;
      uniform vec3 uVeilA;
      uniform vec3 uVeilB;
      uniform vec4 uVeil; // cover, streakiness, how clear the sun's disc is, storm gap
      uniform float uSeed;
      varying vec3 vDir;
      void main() {
        vec3 rd = normalize(vDir);
        float y = max(rd.y, 0.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.02, 0.30, y));
        col = mix(col, uZenith, smoothstep(0.22, 0.75, y));
        col = mix(uRim, col, smoothstep(0.0, 0.11, y));
        float sd = max(dot(rd, uSunDir), 0.0);

        // high thin cloud in long combed sheets, finer towards the horizon
        vec2 p = rd.xz / (y + 0.10);
        p = p * 0.42 + uSeed + uTime * vec2(0.0035, 0.0012);
        vec2 w = vec2(dsNoise(p * 0.9), dsNoise(p * 0.9 + 9.0)) - 0.5;
        float broad = dsFbm(p * vec2(0.55, 1.1) + w * 0.9);
        float comb = dsFbm(p * vec2(1.3, 6.5) + w * vec2(1.5, 5.0) + 20.0);
        // ripples in the cloud, like sand after the tide, coming and going in patches
        float rib = 0.5 + 0.5 * sin(dot(p, vec2(5.0, 17.0)) + 7.0 * broad + 5.0 * w.x);
        float patchy = smoothstep(0.42, 0.68, dsNoise(p * vec2(0.8, 1.3) + 40.0));
        float n = mix(broad, broad * 0.55 + comb * 0.45, uVeil.y) + 0.10 * (rib - 0.5) * patchy;
        float lo = 1.0 - uVeil.x;
        float c = smoothstep(lo - 0.02, lo + 0.34, n);
        // light comes through the thin parts, and more of it near the sun
        float thin = 1.0 - smoothstep(0.42, 0.74, n);
        vec3 veil = mix(uVeilB, uVeilA, clamp(thin * 0.75 + 0.75 * pow(sd, 14.0), 0.0, 1.0));
        float body = c * smoothstep(0.015, 0.16, y);
        col = mix(col, veil, body * mix(0.72, 0.96, uVeil.w));
        // the storm's lid ends in a ragged edge; under it the light pours in
        float edge = 0.115 + 0.05 * (dsNoise(vec2(atan(rd.x, -rd.z + 1e-4) * 5.0, 3.0 + uSeed)) - 0.5) + 0.018 * (dsFbm(p * vec2(0.8, 4.0)) - 0.5);
        float gap = uVeil.w * (1.0 - smoothstep(edge - 0.045, edge + 0.012, y));
        col = mix(col, mix(uRim, uHorizon, smoothstep(0.0, 0.10, y)) * 1.2, gap);

        // a sun you could look at: a soft disc, dimmed by whatever drifts across it
        float veilSun = mix(1.0, 0.35, body * (1.0 - thin));
        col += uSunColor * (0.16 * pow(sd, 18.0) + 0.16 * pow(sd, 90.0) + 0.22 * pow(sd, 500.0) + 0.3 * pow(sd, 3000.0)) * mix(veilSun, 1.0, 0.4) * (1.0 - 0.62 * uVeil.w);
        col += uSunColor * uVeil.z * 2.2 * smoothstep(0.99980, 0.99989, dot(rd, uSunDir)) * veilSun;
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.45);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The flock

const WAVES = 8;
const ROW = 256;
const PACK = 80; // birds to an instance: graphics cards dislike very small ones

const FLOCK_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCentre;
  uniform vec3 uCentreVel;
  uniform vec3 uSpan;               // half sizes before folding
  uniform vec4 uWaveK[${WAVES}];    // direction the wave runs times its frequency, and its pace
  uniform vec4 uWaveD[${WAVES}];    // push (across the wave, so it only shears), and its phase
  uniform vec2 uTilt;               // cosine and sine of the disc's lean towards the viewer
  uniform vec4 uPinch;              // where along the flock, how far the halves part, how tight the waist, lift

  // a: x = angle, y = radius, z = height in the sheet, w = seed; v = the way the bird is going
  vec3 fold(vec4 a, float t, out vec3 v) {
    // birds stream round the disc while its shape stays put
    float rate = 0.105 + 0.06 * (1.0 - a.y);
    float ang = a.x + t * rate;
    float ca = cos(ang), sa = sin(ang);
    float r1 = ang * 2.0 + t * 0.11, r2 = ang * 3.0 - t * 0.17 + 1.0;
    vec3 p = vec3(ca * a.y, a.z + 0.42 * sin(r1) * a.y * a.y + 0.22 * sin(r2) * a.y, sa * a.y);
    v = vec3(-sa * a.y * rate, 0.42 * cos(r1) * a.y * a.y * (2.0 * rate + 0.11) + 0.22 * cos(r2) * a.y * (3.0 * rate - 0.17), ca * a.y * rate);
    p *= uSpan;
    v *= uSpan;
    p.yz = vec2(p.y * uTilt.x - p.z * uTilt.y, p.y * uTilt.y + p.z * uTilt.x);
    v.yz = vec2(v.y * uTilt.x - v.z * uTilt.y, v.y * uTilt.y + v.z * uTilt.x);
    for (int i = 0; i < ${WAVES}; i++) {
      float ph = dot(uWaveK[i].xyz, p) + uWaveK[i].w * t + uWaveD[i].w;
      v += uWaveD[i].xyz * cos(ph) * (dot(uWaveK[i].xyz, v) + uWaveK[i].w);
      p += uWaveD[i].xyz * sin(ph);
    }
    // now and then a waist forms, stretches to a veil and heals
    float dx = (p.x - uPinch.x) / 17.0;
    float side = dx / sqrt(1.0 + dx * dx);
    float waist = exp(-dx * dx * 0.6);
    p.y = p.y * (1.0 - uPinch.z * waist) + uPinch.w * side;
    p.z *= 1.0 - 0.6 * uPinch.z * waist;
    p.x += uPinch.y * side;
    // every bird keeps a little elbow room of its own
    p += 0.7 * vec3(sin(t * 1.3 + a.w * 71.0), sin(t * 1.7 + a.w * 113.0), cos(t * 1.1 + a.w * 37.0));
    return p;
  }`;

function createFlock(atmo, P, rng, camera, { count, span, near = false, folds = 1, roof }) {
  // nose along +z, wings along x; aWing = how far out along the wing (it flaps by that much)
  const verts = [
    [0, 0, 0.5], [-0.1, 0.02, 0.22], [0.1, 0.02, 0.22], [0, 0, -0.52], // bill, shoulders, tail
    [0, 0.02, -0.2], [-1, 0, -0.18], [1, 0, -0.18], // where the wings end on the back, wing tips
  ];
  const index = [0, 1, 2, 1, 3, 2, 1, 5, 4, 2, 4, 6];
  if (near) {
    // birds close enough to show it get a bend at the wrist
    verts.push([-0.5, 0, 0.18], [0.5, 0, 0.18]);
    index.splice(6, 6, 1, 7, 4, 7, 5, 4, 2, 4, 8, 8, 4, 6);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  const pack = [...Array(PACK).keys()];
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pack.flatMap(() => verts.flat()), 3));
  geometry.setIndex(pack.flatMap((b) => index.map((i) => i + b * verts.length)));
  const rows = Math.ceil(count / ROW);
  const place = new Float32Array(ROW * rows * 4);
  for (let i = 0; i < count; i++) {
    // two thirds fly in a thin, dense sheet; the rest fill a loose cloud round it
    const sheet = rng.next() < 0.62;
    const r = Math.pow(rng.next(), sheet ? 0.56 : 0.72);
    const g = (rng.next() + rng.next() + rng.next() - 1.5) * 1.15;
    place[i * 4] = rng.next() * 6.28319;
    place[i * 4 + 1] = r * (sheet ? 1 : 0.94);
    place[i * 4 + 2] = g * (sheet ? 0.15 : 1.0 * (1.08 - r));
    place[i * 4 + 3] = rng.next();
  }
  const packs = count / PACK;
  geometry.instanceCount = packs;

  // a chain of shearing waves, long and slow first, short and quick last
  const K = [];
  const D = [];
  const lengths = [230, 150, 104, 74, 50, 34, 22, 14];
  const pushes = [15, 14, 12, 9.5, 7.2, 4.6, 2.5, 1.2];
  const k = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let i = 0; i < WAVES; i++) {
    const a = rng.range(-0.5, 0.5) + (i % 2 ? 1.15 : 0) * rng.sign();
    k.set(Math.cos(a), Math.sin(a) * 0.8, rng.range(-0.55, 0.55)).normalize();
    // push at right angles to the wave, mostly up and down or along the view's width
    d.set(-k.y, k.x, 0).addScaledVector(new THREE.Vector3(0, 0, 1), rng.range(-0.4, 0.4));
    d.addScaledVector(k, -d.dot(k)).normalize();
    const f = (Math.PI * 2) / lengths[i];
    K.push(new THREE.Vector4(k.x * f, k.y * f, k.z * f, rng.sign() * lerp(0.13, 0.74, i / (WAVES - 1)) * rng.range(0.85, 1.15)));
    const s = Math.min(span.x / 62, 1) * folds;
    D.push(new THREE.Vector4(d.x * pushes[i] * s, d.y * pushes[i] * folds, d.z * pushes[i] * folds, rng.range(0, 6.28)));
  }

  const uniforms = {
    ...atmo.uniforms,
    uCentre: { value: new THREE.Vector3() },
    uCentreVel: { value: new THREE.Vector3() },
    uSpan: { value: span },
    uWaveK: { value: K },
    uWaveD: { value: D },
    uPinch: { value: new THREE.Vector4() },
    uTilt: { value: new THREE.Vector2(1, 0) },
    uFloor: { value: 9 },
    uRoof: { value: roof },
    uInk: { value: new THREE.Color(P.ink) },
    uSize: { value: 0.48 },
    uPx: { value: 600 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'Starlings',
    uniforms,
    vertexShader: /* glsl */ `
      uniform highp sampler2D uWhere;
      uniform highp sampler2D uWay;
      uniform float uTime;
      uniform vec3 uCentre;
      uniform float uSize;
      uniform float uPx;
      uniform float uFloor;
      uniform float uRoof;
      varying float vCover;
      varying vec3 vViewPos;
      void main() {
        int bird = gl_InstanceID * ${PACK} + gl_VertexID / ${verts.length};
        ivec2 at = ivec2(bird % ${ROW}, bird / ${ROW});
        vec4 where = texelFetch(uWhere, at, 0);
        vec3 here = where.xyz;
        float dark = where.w;
        vec4 way = texelFetch(uWay, at, 0);
        float seed = way.w;
        vec3 f = way.xyz;
        f /= max(length(f), 1e-3);

        vec3 world = uCentre + here;
        // birds skimming the marsh level out above the reeds instead of diving through them
        float low = world.y - uFloor;
        world.y = uFloor + 0.5 * (low + sqrt(low * low + 60.0));
        // and the top of the cloud flattens and spreads before it leaves the picture
        float roof = 1.75 + uRoof * length(world.xz - vec2(0.0, 1.5));
        float room = roof - world.y;
        world.y = roof - 0.5 * (room + sqrt(room * room + 220.0));
        vec3 toCam = cameraPosition - world;
        float dist = max(length(toCam), 1.0);
        toCam /= dist;
        // up leans towards the viewer inside a wave, so the whole wing shows
        vec3 up = vec3(0.35 * sin(seed * 90.0 + uTime * 0.7), 1.0, 0.35 * cos(seed * 57.0)) + toCam * 2.6 * dark;
        vec3 r = cross(up, f);
        r /= max(length(r), 1e-3);
        up = cross(f, r);
        // quick beats, broken by short glides
        float beat = sin(uTime * (25.0 + 6.0 * seed) + seed * 80.0) * smoothstep(-0.5, 0.1, sin(uTime * 1.6 + seed * 47.0));
        float out1 = abs(position.x);
        vec3 q = position;
        q.y += out1 * (0.10 + 0.62 * beat) - max(out1 - 0.5, 0.0) * 0.35 * beat;
        q.x *= 1.0 - 0.18 * abs(beat);

        // never smaller than a pixel or two: grow and fade instead, so the far side reads as smoke
        float size = uSize * (0.9 + 0.25 * seed);
        float px = size * 2.0 * uPx / dist;
        float grow = max(1.0, 2.1 / max(px, 1e-3));
        vCover = min(1.0, (0.62 + 0.5 * dark) / (grow * grow));
        world += (r * q.x + up * q.y + f * q.z) * size * grow;
        vec4 mv = viewMatrix * vec4(world, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uInk;
      varying float vCover;
      varying vec3 vViewPos;
      void main() {
        gl_FragColor = vec4(atmoFog(uInk, vViewPos), vCover);
      }`,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1010;

  // Where each bird is and which way it flies is worked out once a frame, one pixel to a bird, and
  // then shared by all the corners of the bird and by its mirror image.
  const start = new THREE.DataTexture(place, ROW, rows, THREE.RGBAFormat, THREE.FloatType);
  start.needsUpdate = true;
  const state = new THREE.WebGLRenderTarget(ROW, rows, { count: 2, type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: false });
  const steer = new THREE.ShaderMaterial({
    name: 'StarlingFlight',
    glslVersion: THREE.GLSL3,
    uniforms: { ...uniforms, uStart: { value: start } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: FLOCK_GLSL + /* glsl */ `
      uniform highp sampler2D uStart;
      layout(location = 0) out vec4 outWhere;
      layout(location = 1) out vec4 outWay;
      void main() {
        vec3 f;
        vec4 bird = texelFetch(uStart, ivec2(gl_FragCoord.xy), 0);
        vec3 here = fold(bird, uTime, f);
        f += uCentreVel;
        f = f / max(length(f), 1e-3) + vec3(1e-3, 0.0, 0.0);
        // waves of darkness: a ripple of birds rolling their wings flat to you, passed on neighbour to neighbour
        float run = here.x * 0.052 + here.y * 0.06 + sin(uTime * 0.13) * 2.0;
        float w1 = 0.5 + 0.5 * sin(run - uTime * 1.25);
        float w2 = 0.5 + 0.5 * sin(here.x * 0.031 - here.y * 0.085 + uTime * 0.83 + 2.0);
        outWhere = vec4(here, w1 * w1 * w1 * w1 + 0.6 * w2 * w2 * w2 * w2 * w2);
        outWay = vec4(f, bird.w);
      }`,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const quad = new FullScreenQuad(steer);
  uniforms.uWhere = { value: state.textures[0] };
  uniforms.uWay = { value: state.textures[1] };
  let done = -1;
  mesh.dispose = () => {
    for (const x of [start, state, steer, quad]) x.dispose();
  };
  // the water needs only half of the birds, drawn a little larger, to show the same cloud
  mesh.onBeforeRender = (renderer, scene, viewer) => {
    if (done !== uniforms.uTime.value) {
      done = uniforms.uTime.value;
      const into = renderer.getRenderTarget();
      renderer.setRenderTarget(state);
      quad.render(renderer);
      renderer.setRenderTarget(into);
    }
    const mirror = viewer !== camera;
    geometry.instanceCount = mirror ? Math.ceil(packs * 0.5) : packs;
    uniforms.uSize.value = mirror ? 0.64 : 0.48;
    material.uniformsNeedUpdate = true;
  };
  return { mesh, uniforms };
}

// ---------------------------------------------------------------------------------------------
// Reeds: every blade is a centre line with a signed width, turned to the camera as it is drawn

function reedParts() {
  const line = [];
  const info = []; // signed width, kind (0 stem, 1 leaf, 2 plume), how freely it shivers
  const index = [];
  return {
    ribbon(pts, width, kind, free = 0) {
      const base = line.length / 3;
      pts.forEach((p, i) => {
        const w = width(i / (pts.length - 1));
        for (const s of [-1, 1]) {
          line.push(...p);
          info.push(s * w, kind, free * (i / (pts.length - 1)), 0);
        }
        if (i) index.push(base + i * 2 - 2, base + i * 2 - 1, base + i * 2, base + i * 2, base + i * 2 - 1, base + i * 2 + 1);
      });
    },
    geometry() {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 4));
      g.setIndex(index);
      return g;
    },
  };
}

// One tall reed for close up, unit height: stem, arching leaves and a drooping, one-sided plume.
function heroReed(rng) {
  const R = reedParts();
  const bow = rng.range(0.02, 0.07);
  const at = (y) => [bow * y * y, y, 0];
  R.ribbon([0, 0.25, 0.5, 0.7, 0.85, 1].map(at), (t) => 0.0034 * (1 - 0.6 * t), 0);
  for (let i = 0; i < 6; i++) {
    const y = rng.range(0.2, 0.74);
    const side = i % 2 ? 1 : -1;
    const az = rng.range(-0.9, 0.9);
    const l = rng.range(0.16, 0.30);
    const droop = rng.range(0.5, 1.5);
    const pts = [];
    for (let k = 0; k <= 5; k++) {
      const t = k / 5;
      pts.push([bow * y * y + side * Math.cos(az) * l * (0.35 * t + 0.6 * t * t * (1 - 0.25 * droop * t)), y + l * (0.95 * t - droop * 0.72 * t * t), Math.sin(az) * l * t]);
    }
    R.ribbon(pts, (t) => 0.0062 * Math.sin(Math.PI * Math.min(0.12 + t * 0.88, 1)) + 0.0004, 1, 0.5);
  }
  // the plume: dozens of hair-thin branches that leave the stem, arch over and hang to the lee side
  for (let i = 0; i < 92; i++) {
    const u = Math.pow(rng.next(), 0.75);
    const y = 0.79 + 0.21 * u;
    const l = (0.03 + 0.1 * Math.pow(1 - u, 0.7) * Math.min(1, u * 6 + 0.35)) * rng.range(0.55, 1.3);
    const az = rng.range(-2.4, 2.4);
    const lee = 0.5 + 0.5 * Math.cos(az);
    const hang = rng.range(0.35, 0.85);
    const pts = [];
    for (let k = 0; k <= 3; k++) {
      const t = k / 3;
      pts.push([bow * y * y + l * (t * Math.cos(az) * 0.36 + 0.3 * t * t * (0.3 + lee)), y + l * (0.95 * t - hang * t * t * (0.7 + lee)), Math.sin(az) * l * 0.4 * t]);
    }
    R.ribbon(pts, (t) => 0.0021 * (0.35 + 1.5 * t) * (1.12 - t), 2, 1);
  }
  return R.geometry();
}

// A tuft of simpler reeds, for the beds.
function reedTuft(rng, stems) {
  const R = reedParts();
  for (let i = 0; i < stems; i++) {
    const x = rng.range(-0.34, 0.34);
    const z = rng.range(-0.22, 0.22);
    const h = rng.range(0.62, 1);
    const bend = rng.range(-0.07, 0.11);
    R.ribbon([[x, 0, z], [x + bend * 0.3, h * 0.55, z], [x + bend, h * 0.86, z]], (t) => 0.0062 * (1 - 0.55 * t), 0);
    R.ribbon([[x + bend * 0.9, h * 0.80, z], [x + bend * 1.2 + 0.012, h * 0.92, z], [x + bend * 1.5 + 0.045, h, z]], (t) => 0.003 + 0.0135 * Math.sin(Math.PI * Math.min(t * 0.9 + 0.1, 1)), 2, 0.6);
    const y = h * rng.range(0.25, 0.6);
    const s = rng.sign() * rng.range(0.08, 0.16);
    R.ribbon([[x + bend * 0.3, y, z], [x + s * 0.6, y + 0.13, z], [x + s * 1.3, y + rng.range(0.06, 0.16), z]], (t) => 0.0075 * (1 - t) + 0.001, 1, 0.4);
  }
  return R.geometry();
}

function plantReeds(geometry, spots, atmo, P, sun, sky) {
  const n = spots.length;
  const root = new Float32Array(n * 4);
  const form = new Float32Array(n * 4);
  spots.forEach((o, i) => {
    root.set([o.x, o.y ?? -0.05, o.z, o.h], i * 4);
    form.set([Math.cos(o.turn), Math.sin(o.turn), o.shade, o.seed], i * 4);
  });
  geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
  geometry.setAttribute('aForm', new THREE.InstancedBufferAttribute(form, 4));
  geometry.instanceCount = n;
  const uniforms = {
    ...atmo.uniforms,
    uStraw: { value: new THREE.Color(P.reed) },
    uPlume: { value: new THREE.Color(P.plume) },
    uSunLight: { value: new THREE.Color(...sun) },
    uSkyLight: { value: new THREE.Color(...sky) },
    uPx: { value: 600 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'Reeds',
    uniforms,
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `
      attribute vec4 aInfo;
      attribute vec4 aRoot;
      attribute vec4 aForm;
      uniform float uTime;
      uniform float uPx;
      varying vec3 vViewPos;
      varying vec3 vRay;
      varying vec4 vInfo;
      varying float vShade;
      void main() {
        float h = aRoot.w;
        vShade = dsHash12(floor(position.xy * vec2(37.0, 53.0)) + aForm.w * 91.0);
        vec3 q = position * h;
        q.xz = mat2(aForm.x, aForm.y, -aForm.y, aForm.x) * q.xz;
        // a breath of wind crossing the marsh, then each stem's own slow swing
        float y = position.y;
        float gust = dsNoise(aRoot.xz * 0.06 - vec2(uTime * 0.33, uTime * 0.12));
        float own = sin(uTime * (0.9 + 0.5 * aForm.w) + aForm.w * 40.0);
        float bend = (0.02 + 0.13 * gust * gust + 0.018 * own) * y * y;
        q.x += bend * h;
        q.z += 0.4 * bend * h;
        q.y -= 0.6 * bend * bend * h;
        // plumes and leaf tips tremble a little more than the stem
        q.x += aInfo.z * h * 0.006 * sin(uTime * 3.1 + position.y * 60.0 + aForm.w * 90.0) * (0.4 + gust);
        q.y += aInfo.z * h * 0.004 * sin(uTime * 2.3 + position.x * 90.0 + aForm.w * 50.0);
        vec3 p = aRoot.xyz + q;
        vec3 toCam = cameraPosition - p;
        float dist = max(length(toCam), 0.05);
        vec3 side = vec3(toCam.z, 0.0, -toCam.x);
        side /= max(length(side), 1e-3);
        // hanging parts need width across their own run as well as across the view
        side = normalize(side + vec3(0.0, aInfo.y > 0.5 ? 0.75 : 0.0, 0.0));
        float w = abs(aInfo.x) * h;
        w = max(w, 0.42 * dist / uPx);
        p += side * sign(aInfo.x) * w;
        vInfo = vec4(aInfo.y, y, aForm.z, sign(aInfo.x));
        vRay = -toCam / dist;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uStraw;
      uniform vec3 uPlume;
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      varying vec3 vViewPos;
      varying vec3 vRay;
      varying vec4 vInfo;
      varying float vShade;
      void main() {
        bool plume = vInfo.x > 1.5;
        float across = abs(vInfo.w);
        vec3 col = plume ? uPlume * (0.62 + 0.7 * vShade) : uStraw * (vInfo.x > 0.5 ? 0.75 + 0.75 * vShade : 0.9);
        if (vInfo.x > 0.5 && !plume) col *= mix(0.55, 1.0, smoothstep(0.0, 0.25, across)); // the midrib
        float deep = 0.25 + 0.75 * smoothstep(0.0, 0.7, vInfo.y);
        float along = max(dot(vRay, uSunDir), 0.0);
        float through = along * along * along;
        vec3 light = uSkyLight * deep * 0.55 + uSunLight * (0.05 + (plume ? 0.95 : vInfo.x > 0.5 ? 0.6 : 0.12) * through * through) * deep;
        col *= light * vInfo.z;
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

// ---------------------------------------------------------------------------------------------
// Solid things: jetty posts, the ruined windpump, the bird on its post

function solidMaterial(atmo, sun, sky) {
  return new THREE.ShaderMaterial({
    name: 'MarshSolids',
    uniforms: { ...atmo.uniforms, uSunLight: { value: new THREE.Color(...sun) }, uSkyLight: { value: new THREE.Color(...sky) } },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vCol;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying float vKind;
      void main() {
        vCol = color;
        vN = normal;
        vKind = aInfo.x;
        vWorld = position;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      varying vec3 vCol;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying float vKind;
      void main() {
        vec3 N = normalize(vN + vec3(0.0, 1e-4, 0.0));
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 col = vCol;
        float a = atan(N.x, N.z + 1e-4);
        if (vKind < 0.5) {
          // old wood: long grain, a dark tide mark, weed at the waterline
          float grain = dsNoise(vec2(a * 9.0 + vWorld.x * 7.0, vWorld.y * 2.3 + vWorld.z)) * 0.6 + dsNoise(vec2(a * 26.0, vWorld.y * 5.0 + vWorld.x * 3.0)) * 0.4;
          col *= 0.55 + 0.9 * grain;
          col *= mix(0.42, 1.0, smoothstep(0.12, 0.5, vWorld.y + 0.2 * (grain - 0.5)));
          col = mix(col, vec3(0.05, 0.065, 0.035), 0.6 * (1.0 - smoothstep(0.02, 0.22, vWorld.y)));
        } else if (vKind < 1.5) {
          // crumbling brick
          vec2 b = vec2(a * 17.0, vWorld.y * 4.2);
          b.x += 0.5 * mod(floor(b.y), 2.0);
          float fw = max(fwidth(vWorld.y) * 4.2, 1e-3);
          float seen = 1.0 - smoothstep(0.3, 0.8, fw);
          col *= 0.72 + 0.5 * dsNoise(vWorld.xy * 0.9 + vWorld.z) + 0.35 * (dsHash12(floor(b)) - 0.5) * seen;
        }
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 light = uSkyLight * (0.35 + 0.4 * (N.y * 0.5 + 0.5)) + uSunLight * (0.8 * max(dot(N, uSunDir), 0.0) + 0.25 * rim);
        gl_FragColor = vec4(atmoFog(col * light, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// A row of old jetty posts walking out into the water, most of the deck long gone.
function buildJetty(B, rng, P, flip) {
  const wood = lin(P.wood);
  const pale = mix3(wood, lin('#b9b2a4'), 0.35);
  const post = (x, z, h, r) => {
    const lx = rng.range(-0.07, 0.07);
    const lz = rng.range(-0.06, 0.06);
    B.at(x, 0, z, rng.range(0, 6), lx, lz);
    B.lathe(0, -0.6, 0, [[r * 1.06, 0], [r, 0.7], [r * 0.96, h * 0.6 + 0.6], [r * 0.9, h + 0.56], [r * 0.55, h + 0.62], [0, h + 0.6]], 9, [wood, wood, wood, wood, pale, pale]);
  };
  const tops = [];
  for (let i = 0; i < 13; i++) {
    const t = i / 12;
    const z = -9.5 - 58 * Math.pow(t, 1.25);
    const x = flip * (-5.6 + 5.4 * t);
    for (const s of [-1, 1]) {
      if (i > 1 && rng.next() < 0.16) continue;
      const h = rng.range(0.75, 1.15) * (rng.next() < 0.15 ? 0.5 : 1);
      post(x + s * 0.85, z + rng.range(-0.2, 0.2), h, rng.range(0.1, 0.14));
      tops.push([x + s * 0.85, h, z, i, s]);
    }
  }
  B.home();
  // what is left of the frame: a few cross-beams, one long rail that has slipped, some boards
  for (let i = 0; i < 13; i++) {
    const [a, b] = [tops.find((q) => q[3] === i && q[4] < 0), tops.find((q) => q[3] === i && q[4] > 0)];
    if (a && b && rng.next() < 0.62) B.rod([[a[0] - 0.2, a[1] - 0.16, a[2]], [b[0] + 0.2, b[1] - 0.16, b[2]]], 0.055, wood, 0, 0, 5);
    const c = tops.find((q) => q[3] === i + 1 && q[4] > 0);
    if (b && c && rng.next() < 0.4) B.rod([[b[0], b[1] - 0.2, b[2]], [c[0], rng.next() < 0.35 ? 0.02 : c[1] - 0.2, c[2]]], 0.05, wood, 0, 0, 5);
  }
  return tops;
}

// A cormorant holding its wings out to dry.
function buildCormorant(B, x, y, z, turn) {
  const ink = lin('#15161a');
  B.at(x, y, z, turn);
  // upright body, then a long S of a neck with the bill tipped up
  B.rod([[0, 0.02, 0.05], [0, 0.16, 0.03], [0, 0.32, 0]], 0.075, ink, 2, 0, 8);
  B.rod([[0, 0.34, 0], [0, 0.46, 0.035], [0, 0.56, 0.01], [0, 0.63, -0.03]], 0.027, ink, 2, 0, 6);
  B.rod([[0, 0.62, -0.02], [0, 0.645, -0.075]], 0.032, ink, 2, 0, 6);
  B.rod([[0, 0.645, -0.08], [0, 0.675, -0.19]], 0.011, lin('#6a5a34'), 2);
  B.quad([-0.045, 0.1, 0.06], [0.045, 0.1, 0.06], [0.06, -0.2, 0.13], [-0.06, -0.2, 0.13], ink, 2);
  for (const s of [-1, 1]) {
    // the arm rises to the wrist, the hand drops away from it, and the flight feathers hang apart
    const arm = [[0.05, 0.33], [0.2, 0.42], [0.36, 0.45], [0.47, 0.38], [0.55, 0.24]];
    const hem = [[0.06, 0.2], [0.17, 0.2], [0.28, 0.17], [0.4, 0.13], [0.53, 0.1]];
    for (let i = 0; i < 4; i++) {
      const p = (q, d) => [s * q[0], q[1], d];
      const mid = (q, r, t) => [q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t];
      B.quad(p(hem[i], 0.02), p(mid(hem[i], hem[i + 1], 0.8), 0.02), p(arm[i + 1], 0), p(arm[i], 0), ink, 2);
      B.quad(p(mid(hem[i], hem[i + 1], 0.8), 0.02), p(mid(hem[i + 1], arm[i + 1], 0.25), 0.02), p(arm[i + 1], 0), p(arm[i + 1], 0), ink, 2);
    }
  }
  B.home();
}

// A drainage windpump, long abandoned: a tapering brick tower, a tilted cap, two broken sails.
function buildWindpump(B, rng, P, x, z, turn) {
  const brick = mix3(lin('#6e5148'), lin(P.land), 0.25);
  const wood = lin(P.wood);
  const dark = [0.012, 0.013, 0.016];
  B.at(x, 0, z, turn);
  B.lathe(0, -0.5, 0, [[3.3, 0], [3.25, 0.6], [2.95, 3.4], [2.6, 7], [2.32, 10], [2.36, 10.3], [2.2, 10.35], [0, 10.35]], 16, brick, 1);
  for (const [h, a] of [[1.4, 0.1], [4.6, -0.35], [7.5, 0.25]]) {
    const r = 3.28 - 0.093 * (h + 0.5) * 1.02;
    const w = h < 2 ? 0.62 : 0.36;
    const tall = h < 2 ? 1.5 : 0.62;
    const p = (da, y) => [Math.sin(a + da) * r, y, Math.cos(a + da) * r];
    B.quad(p(-w / r, h - tall), p(w / r, h - tall), p(w / r, h + tall * 0.7), p(-w / r, h + tall * 0.7), dark, 2);
  }
  // the cap has slumped to one side, with holes between its ribs
  B.at(x, 9.8, z, turn, 0.10, 0.16);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * 6.2832;
    const at = (t) => [Math.cos(a) * 2.35 * Math.cos(t * 1.5), 1.9 * Math.sin(t * 1.5), Math.sin(a) * 2.35 * Math.cos(t * 1.5)];
    B.rod([at(0), at(0.35), at(0.7), at(1)], 0.07, wood, 0, 0, 4);
    if (rng.next() < 0.62) {
      const b = ((i + 1) / 12) * 6.2832;
      const bt = (t) => [Math.cos(b) * 2.35 * Math.cos(t * 1.5), 1.9 * Math.sin(t * 1.5), Math.sin(b) * 2.35 * Math.cos(t * 1.5)];
      const to = rng.pick([0.55, 0.8, 1]);
      B.quad(at(0), bt(0), bt(to * 0.5), at(to * 0.5), wood);
      B.quad(at(to * 0.5), bt(to * 0.5), bt(to), at(to), wood);
    }
  }
  // sails: two stocks still up, their lattice half gone
  const hub = [0, 0.7, 2.9];
  B.rod([[0, 0.7, 0], hub], 0.16, wood, 0, 0, 6);
  const roll = rng.range(0.5, 0.95);
  for (let i = 0; i < 4; i++) {
    const a = roll + (i * Math.PI) / 2;
    const l = [7.2, 6.6, 3.1, 7.0][i];
    const c = Math.cos(a), s = Math.sin(a);
    const at = (u, v) => [hub[0] + c * u - s * v, hub[1] + s * u + c * v, hub[2]];
    B.rod([at(0, 0), at(l, 0)], 0.085, wood, 0, 0, 5);
    if (i === 2) continue;
    for (let u = 1.5; u < l; u += 0.62) if (rng.next() < 0.74) B.rod([at(u, 0), at(u, rng.next() < 0.7 ? 1.35 : 0.7)], 0.03, wood, 0, 0, 3);
    B.rod([at(1.5, 1.3), at(l * rng.range(0.55, 0.98), 1.3)], 0.03, wood, 0, 0, 3);
    B.rod([at(1.5, 0.66), at(l * rng.range(0.7, 0.98), 0.66)], 0.025, wood, 0, 0, 3);
  }
  B.home();
}

// ---------------------------------------------------------------------------------------------
// The far shore, the mist and the water

// Low land and bare winter trees, drawn as a profile on a band round the horizon.
function createShore(atmo, P, { radius, base, tall, seed, tint }) {
  const geometry = new THREE.CylinderGeometry(radius, radius, 60, 64, 1, true, Math.PI - 1.15, 2.3);
  geometry.translate(0, 28, 0);
  const material = new THREE.ShaderMaterial({
    name: 'Shore',
    uniforms: { ...atmo.uniforms, uLand: { value: new THREE.Color(...tint) }, uShape: { value: new THREE.Vector4(base, tall, seed, radius) } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vWorld = position;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uLand;
      uniform vec4 uShape;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        float s = atan(vWorld.x, -vWorld.z) * uShape.w; // metres along the shore
        float land = uShape.x * (0.4 + 1.2 * dsNoise(vec2(s * 0.004, uShape.z)));
        // woods and single trees: round crowns, frayed into twigs at the edge
        float wood = smoothstep(0.42, 0.66, dsNoise(vec2(s * 0.007, uShape.z + 5.0)));
        float x = s / 11.0 + 0.6 * dsNoise(vec2(s * 0.03, uShape.z + 13.0));
        float id = floor(x);
        float f = fract(x) - 0.5;
        float r = dsHash12(vec2(id, uShape.z));
        float crown = sqrt(max(1.0 - f * f * 3.4, 0.0)) * (0.25 + 0.95 * r * r);
        float solo = step(0.90, dsHash12(vec2(id, uShape.z + 2.0)));
        float px = max(fwidth(vWorld.y), 1e-3);
        float twig = (dsNoise(vec2(s * 0.9, vWorld.y * 0.9)) - 0.5) * 3.4 + (dsNoise(vec2(s * 2.6, vWorld.y * 2.6)) - 0.5) * 2.0;
        float trees = uShape.y * crown * max(wood, solo) + uShape.y * 0.55 * wood * dsNoise(vec2(s * 0.05, uShape.z + 9.0));
        float top = land + trees + twig * smoothstep(1.0, 4.0, trees);
        float a = smoothstep(-px, px, top - vWorld.y);
        if (a < 0.01) discard;
        gl_FragColor = vec4(atmoFog(uLand * (0.85 + 0.3 * dsNoise(vec2(s * 0.03, vWorld.y * 0.2))), vViewPos), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// Sheets of mist lying on the water, each one a wide upright card.
function createMist(atmo, P) {
  const parts = [[-46, 3.0], [-105, 6], [-190, 11], [-330, 20]];
  const pos = [];
  const uv = [];
  for (const [z, h] of parts) {
    const w = -z * 1.7;
    for (const [x, y] of [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]]) {
      pos.push(x * w, y * h + 0.02, z);
      uv.push(x * w, y);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      name: 'Mist',
      uniforms: { ...atmo.uniforms, uMist: { value: new THREE.Color(P.low).lerp(new THREE.Color(P.mid), 0.35) }, uAmount: { value: P.mist } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vZ;
        void main() {
          vUv = uv;
          vZ = position.z;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform float uTime;
        uniform vec3 uMist;
        uniform float uAmount;
        varying vec2 vUv;
        varying float vZ;
        void main() {
          vec2 p = vec2(vUv.x * 0.022 + vZ * 0.37 - uTime * 0.016, vUv.y * 1.3 + uTime * 0.01);
          float n = dsNoise(p) * 0.55 + dsNoise(p * vec2(2.7, 2.1) + 4.0) * 0.3 + dsNoise(p * vec2(6.1, 3.3) + 9.0) * 0.15;
          float a = smoothstep(0.30, 0.72, n) * (1.0 - smoothstep(0.1, 1.0, vUv.y + 0.35 * (1.0 - n))) * smoothstep(0.0, 0.1, vUv.y);
          gl_FragColor = vec4(uMist, a * uAmount * 0.5);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 1005;
  return mesh;
}

const MarshWater = {
  name: 'MarshWater',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uRings: { value: null }, uShallow: { value: null } },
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
    uniform vec3 uShallow;
    uniform vec4 uRings[4]; // where, when, how strong
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      // nearly a mirror: a slow heave, and a few long lanes where the air just touches the water
      float lane = smoothstep(0.52, 0.74, dsNoise(p * vec2(0.012, 0.06) + vec2(uTime * 0.012, 3.0)));
      vec2 rip = vec2(dsNoise(p * vec2(0.16, 0.4) + vec2(uTime * 0.10, 0.0)) - 0.5, dsNoise(p * vec2(0.16, 0.4) + vec2(4.0, uTime * 0.13)) - 0.5) * 0.55;
      float fine = exp(-dist / 60.0);
      rip += (vec2(dsNoise(p * vec2(1.1, 3.4) - uTime * vec2(0.5, 0.22)) - 0.5, dsNoise(p * vec2(1.1, 3.4) + 7.0 + uTime * vec2(0.2, 0.5)) - 0.5)) * (0.16 + 1.1 * lane) * fine;
      for (int i = 0; i < 4; i++) {
        vec2 d = p - uRings[i].xy;
        float r = max(length(d), 0.02);
        float age = uRings[i].z;
        float front = r - age * 0.62;
        float amp = uRings[i].w * exp(-front * front * 5.0) * exp(-age * 0.42) / (0.5 + r * 0.5);
        rip += d / r * sin(front * 15.0) * amp * 1.6;
      }
      vec4 uv = vUv;
      uv.xy += rip * vec2(0.5, 1.0) * uv.w * 0.020 * mix(1.0, 0.45, smoothstep(30.0, 250.0, dist));
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.05 + 0.95 * pow(1.0 - clamp(V.y, 0.0, 1.0), 4.0);
      vec3 col = refl * mix(0.62, 0.96, fres) + color;
      // looking down close to your feet you see a little into peat-brown water
      col = mix(uShallow, col, 0.35 + 0.65 * smoothstep(0.05, 0.5, fres));
      col *= 1.0 - 0.07 * lane;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'murmuration',
  title: 'Murmuration',
  subtitle: 'Starlings folding into one living cloud over a winter marsh',
  swatch: ['#f1e7bf', '#6f879e'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const flip = rng.sign();
    const narrow = clamp((1.15 - camera.aspect) / 0.6, 0, 1); // 1 on a phone held upright
    const sunDir = sunDirection(rng.range(...P.az) * flip * lerp(1, 0.6, narrow), rng.range(...P.el));

    atmo.set({
      zenith: P.zenith, horizon: P.low, ground: P.land, skyCurve: 0.5,
      sunDir, sunColor: [P.sun, P.sunI], glow: [0.25, 10, 0, 0.6], horizonGlow: 0.12,
      fog: { density: P.fog, falloff: 0.09, base: 0, tint: [new THREE.Color(P.low).lerp(new THREE.Color(P.mid), 0.5), 0.6] },
      clouds: { cover: 0 },
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;
    scene.add(pearlSky(atmo, P, rng.range(0, 60)));

    const sun = lin(P.sun, P.sunI * 1.5);
    const sky = lin(new THREE.Color(P.mid), 1.0);

    // ---- land
    const land = lin(P.land);
    const far = createShore(atmo, P, { radius: 1500, base: 9, tall: 15, seed: rng.range(0, 50), tint: mix3(land, lin(P.low), 0.45) });
    const nearShore = createShore(atmo, P, { radius: 720, base: 2.4, tall: 9, seed: rng.range(50, 90), tint: mix3(land, lin(P.ink), 0.35) });
    far.renderOrder = 1001;
    nearShore.renderOrder = 1002;
    scene.add(far, nearShore);

    const B = builder();
    const tops = buildJetty(B, rng, P, flip);
    const perch = tops.filter((q) => q[1] > 0.7 && q[3] >= 2 && q[3] <= 5);
    if (perch.length) {
      const q = perch[Math.floor(rng.next() * perch.length)];
      buildCormorant(B, q[0], q[1] + 0.02, q[2], rng.range(-0.5, 0.5));
    }
    const mill = [flip * lerp(53, 18, narrow), -150];
    buildWindpump(B, rng, P, mill[0], mill[1], -flip * 0.45);
    const solids = new THREE.Mesh(B.geometry(), solidMaterial(atmo, sun, sky));
    scene.add(solids);

    // ---- reeds: beds with clear edges, leaving a broad lane of open water down the middle
    const s = (x) => x * flip;
    const beds = [
      [s(-46), -66, 28, 7, 1.0], [s(-86), -98, 44, 9, 1.0], [s(58), -92, 34, 8, 1.0], [s(26), -58, 7, 2.2, 0.7],
      [mill[0], mill[1], 46, 10, 1.3], [s(-120), -190, 80, 12, 1.1], [s(-20), -260, 60, 9, 0.9], [s(140), -260, 110, 14, 1.1],
      [s(9.5), -15, 4.2, 2.2, 1.0], [s(-15), -24, 5.5, 2.6, 1.0], [s(20), -30, 7, 3, 1.0],
    ];
    const spots = [];
    const tufts = LITE ? 900 : 1200;
    const weight = beds.map(([, z, a, b]) => Math.sqrt(a * b) * (0.35 + 26 / (20 - z)));
    const total = weight.reduce((a, b) => a + b, 0);
    beds.forEach(([x, z, a, b, h], i) => {
      const n = Math.round((tufts * weight[i]) / total) + 20;
      for (let k = 0; k < n; k++) {
        const ang = rng.next() * 6.283;
        const r = Math.sqrt(rng.next()) * (0.86 + 0.14 * Math.sin(ang * 5 + i));
        // tallest in the heart of the bed, thinning at its tips
        spots.push({ x: x + Math.cos(ang) * r * a, z: z + Math.sin(ang) * r * b, h: h * rng.range(1.7, 2.5) * (1.08 - 0.42 * r * r), turn: rng.range(-0.7, 0.7), shade: rng.range(0.6, 1.15), seed: rng.next() });
      }
    });
    const bedMesh = plantReeds(reedTuft(rng, 6), spots, atmo, P, sun, sky);
    scene.add(bedMesh.mesh);

    // a few tall ones right in front of you, framing the view from both sides
    const groups = [[], []];
    const half = Math.tan(24 * DEG) * camera.aspect;
    for (let i = 0; i < lerp(44, 24, narrow); i++) {
      const d = rng.range(2.6, 6.2);
      const side = rng.next() < 0.62 ? -flip : flip;
      const edge = half * d;
      const x = side * (edge * rng.range(0.72, 1.12) + 0.05);
      groups[i % 2].push({ x: x * (rng.next() < 0.12 ? 0.72 : 1), y: -0.1, z: 1.5 - d, h: rng.range(1.55, 2.6) * (0.82 + 0.05 * d), turn: rng.range(-0.6, 0.6) + (rng.next() < 0.2 ? Math.PI : 0), shade: rng.range(0.6, 1), seed: rng.next() });
    }
    const heroes = groups.map((g) => plantReeds(heroReed(rng), g, atmo, P, sun, sky));
    for (const h of heroes) scene.add(h.mesh);

    if (P.mist > 0) scene.add(createMist(atmo, P));

    // ---- the flock
    const ph = [0, 1, 2, 3, 4, 5].map(() => rng.range(0, 6.28));
    const span = new THREE.Vector3(lerp(54, 31, narrow), lerp(19, 21, narrow), lerp(37, 40, narrow));
    const roof = lerp(0.545, 0.6, narrow); // how steeply you can look up before the frame ends
    const flock = createFlock(atmo, P, rng, camera, { count: LITE ? 32000 : 58000, span, roof });
    scene.add(flock.mesh);
    // a late party, close enough to see each bird beat its wings, hurrying across to join the others
    const party = createFlock(atmo, P, rng, camera, { count: 240, span: new THREE.Vector3(15, 2.6, 9), near: true, folds: 0.16, roof });
    party.uniforms.uFloor.value = 4;
    scene.add(party.mesh);
    const partyAt = (t, out) => {
      const u = ((((t + 14 + ph[1] * 3) % 96) + 96) % 96) / 34; // across in half a minute, then a long gap
      return out.set(flip * (78 - 150 * u) * lerp(1, 0.6, narrow), 15 + 20 * u + Math.sin(u * 5) * 2, -58 - 60 * u * u);
    };
    const wide = lerp(1, 0.3, narrow);
    const centreAt = (t, out) =>
      out.set(
        (Math.sin(t * 0.043 + ph[0]) * 26 + Math.sin(t * 0.101 + ph[1]) * 9) * wide - flip * 10 * wide,
        lerp(51, 66, narrow) + Math.sin(t * 0.057 + ph[2]) * 7 + Math.sin(t * 0.13 + ph[3]) * 3,
        -182 + Math.sin(t * 0.037 + ph[4]) * 24,
      );
    const c0 = new THREE.Vector3();
    const c1 = new THREE.Vector3();

    // ---- water
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const water = new Reflector(new THREE.PlaneGeometry(3200, 3200), {
      shader: MarshWater,
      textureWidth: Math.max(256, Math.floor(size.x * 0.55)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.55)),
      color: 0x000000,
      clipBias: 0.001,
      multisample: 2,
    });
    const wu = water.material.uniforms;
    for (const key in atmo.uniforms) wu[key] = atmo.uniforms[key];
    wu.color.value = new THREE.Color(P.ink).multiplyScalar(0.25);
    wu.uShallow = { value: new THREE.Color(P.ink).lerp(new THREE.Color(P.reed), 0.35).multiplyScalar(0.7) };
    const rings = [0, 1, 2, 3].map(() => new THREE.Vector4(0, -20, 50, 0));
    wu.uRings = { value: rings };
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0, -900);
    scene.add(water);

    const ringSeed = rng.range(0, 100);
    const hash = (n) => {
      const v = Math.sin(n * 127.1 + ringSeed) * 43758.5453;
      return v - Math.floor(v);
    };

    addUpdater((t, cam, h) => {
      const px = h / (2 * Math.tan((cam.fov * DEG) / 2));
      for (const u of [flock.uniforms, party.uniforms, bedMesh.uniforms, ...heroes.map((x) => x.uniforms)]) u.uPx.value = px;
      centreAt(t, c0);
      centreAt(t + 0.2, c1);
      flock.uniforms.uCentre.value.copy(c0);
      flock.uniforms.uCentreVel.value.subVectors(c1, c0).multiplyScalar(5);
      const part = Math.pow(0.5 + 0.5 * Math.sin(t * 0.061 + ph[5]), 3);
      flock.uniforms.uPinch.value.set(Math.sin(t * 0.047 + ph[2]) * 24 * wide, part * 24 * wide, 0.25 + part * 0.5, Math.sin(t * 0.071 + ph[3]) * 9);
      // the whole body rolls slowly, from almost edge-on to a wide open veil
      const tilt = 0.80 + 0.36 * Math.sin(t * 0.052 + ph[4]);
      flock.uniforms.uTilt.value.set(Math.cos(tilt), Math.sin(tilt));
      partyAt(t, party.uniforms.uCentre.value);
      partyAt(t + 0.2, party.uniforms.uCentreVel.value).sub(party.uniforms.uCentre.value).multiplyScalar(5);
      // rings on the water where something rises, one after another
      rings.forEach((r, i) => {
        const period = 9 + i * 2.3;
        const n = Math.floor(t / period + i * 0.37);
        const age = (t / period + i * 0.37 - n) * period;
        const k = n * 7 + i * 131;
        const z = -7 - 26 * hash(k + 1);
        r.set((hash(k) - 0.5) * -z * 1.1, z, age, 0.4 + 0.6 * hash(k + 2));
      });
    });

    return {
      post: { exposure: P.exposure, bloom: [0.14, 0.6, 1.1], vignette: 0.2, grade: P.grade },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.021) * lerp(0.8, 0.2, narrow); // close reeds would sweep right across a tall screen
        pos.set(x, 1.75 + Math.sin(t * 0.033) * 0.12, 1.5 + Math.sin(t * 0.017) * 0.3);
        centreAt(t, c1);
        // follow the birds a little, the way your eyes would
        const az = Math.atan2(c1.x, -c1.z) * lerp(0.3, 0.75, narrow) + Math.sin(t * 0.026) * 0.015;
        const pitch = lerp(0.115, 0.16, narrow) + (c1.y - 52) * 0.0009;
        target.set(pos.x + Math.sin(az) * 100, pos.y + Math.tan(pitch) * 100, pos.z - Math.cos(az) * 100);
      },
    };
  },
};
