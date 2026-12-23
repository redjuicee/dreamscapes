import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { createStalks, foliageMaterial, leafyTree, plant } from '../flora.js';
import { clamp, lerp, lin, sunDirection } from '../util.js';

// Bulb fields below the level of the sea. Every colour is a broad stripe, every stripe a few raised
// beds; close by the tulips are real cups on stems, further out small cards, and beyond that the
// field is drawn by its own shader. The mills stand on the dike and look at themselves in the canal.
//
// Units are metres. The field is y = 0, the canal runs along -z, its water a little below the fields.

// ---------------------------------------------------------------------------------------------
// Two helpers that the other scenes of this family (jacarandaAvenue and its neighbours) use too.

// A picture of the scene from the sun, taken once: everything that stands still throws a real shadow.
export function sunShadow(renderer, { sunDir, center, half, depth = 400, size = 2048, soft = 1.6, bias = 0.06 }) {
  const blank = new THREE.DataTexture(new Float32Array([1]), 1, 1, THREE.RedFormat, THREE.FloatType);
  blank.needsUpdate = true;
  const cam = new THREE.OrthographicCamera(-half[0], half[0], half[1], -half[1], 1, depth);
  const c = new THREE.Vector3(...center);
  cam.position.copy(c).addScaledVector(sunDir, depth * 0.5);
  cam.up.set(0, 0, -1);
  cam.lookAt(c);
  cam.updateMatrixWorld();
  const uniforms = {
    uShadowMap: { value: blank },
    uShadowMat: { value: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse) },
    uShadowInfo: { value: new THREE.Vector4(soft / size, (soft / size) * (half[0] / half[1]), bias / depth, bias) },
  };
  const rt = new THREE.WebGLRenderTarget(size, size, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  rt.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  const stage = new THREE.Scene();
  stage.fog = new THREE.Fog(0x000000, 1, 2);
  return {
    uniforms,
    shoot(list) {
      const homes = list.map((o) => [o, o.parent, o.frustumCulled]);
      for (const o of list) { stage.add(o); o.frustumCulled = false; }
      uniforms.uShadowMap.value = blank;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(stage, cam);
      renderer.setRenderTarget(before);
      for (const [o, home, cull] of homes) { if (home) home.add(o); else stage.remove(o); o.frustumCulled = cull; }
      uniforms.uShadowMap.value = rt.depthTexture;
    },
    // for things that move: meshes that live in the shadow's own stage, photographed anew each frame
    stage,
    again() {
      uniforms.uShadowMap.value = blank;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(stage, cam);
      renderer.setRenderTarget(before);
      uniforms.uShadowMap.value = rt.depthTexture;
    },
    // hung on a mesh, so it goes when the scene goes
    keep(mesh) {
      const was = mesh.dispose?.bind(mesh);
      mesh.dispose = () => { was?.(); for (const o of stage.children) o.geometry?.dispose(); rt.depthTexture.dispose(); rt.dispose(); blank.dispose(); };
    },
  };
}

export const SHADOW_GLSL = /* glsl */ `
uniform highp sampler2D uShadowMap;
uniform mat4 uShadowMat;
uniform vec4 uShadowInfo;
float sunShadow(vec3 p, vec3 n) {
  vec3 s = (uShadowMat * vec4(p + n * uShadowInfo.w, 1.0)).xyz * 0.5 + 0.5;
  vec2 m = min(s.xy, 1.0 - s.xy);
  if (min(m.x, m.y) <= 0.0 || s.z >= 1.0) return 1.0;
  float a = dsHash12(gl_FragCoord.xy) * 6.2831853;
  mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
  float lit = 0.0;
  for (int i = 0; i < 6; i++) {
    float f = float(i);
    vec2 o = r * vec2(cos(f * 2.4), sin(f * 2.4)) * sqrt((f + 0.5) / 6.0);
    lit += step(s.z - uShadowInfo.z, textureLod(uShadowMap, s.xy + o * uShadowInfo.xy, 0.0).r);
  }
  return mix(1.0, lit / 6.0, smoothstep(0.0, 0.04, min(m.x, m.y)));
}
`;

// The material for builder() meshes: each kind of surface is a snippet that edits c (colour), N, gloss,
// thin (how much light comes through from behind) and glow; the light is the same for all of them.
// `env` is what a glossy surface mirrors in direction R.
export function surfaces(atmo, { name, uniforms, pars = '', vert = '', code, light = 'float sunny = 1.0;', env = 'atmoBase(vec3(R.x, abs(R.y) + 0.03, R.z))', side = THREE.DoubleSide }) {
  return new THREE.ShaderMaterial({
    name,
    side,
    uniforms: { ...atmo.uniforms, ...uniforms },
    vertexShader: NOISE_GLSL + /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      uniform float uTime;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vL;
      varying vec3 vView;
      varying vec3 vTint;
      void main() {
        vec3 p = position;
        vec3 n = normal;
        vL = p;
        vC = color;
        vI = aInfo;
        vTint = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor.rgb;
        #endif
        mat4 W = modelMatrix;
        #ifdef USE_INSTANCING
          W = modelMatrix * instanceMatrix;
        #endif
        ${vert}
        vec4 w = W * vec4(p, 1.0);
        vP = w.xyz;
        vN = mat3(W) * n;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uSunC;
      uniform vec3 uSkyC;
      uniform vec3 uBounceC;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vL;
      varying vec3 vView;
      varying vec3 vTint;
      ${pars}
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        vec3 V = cameraPosition - vP;
        float dist = max(length(V), 1e-3);
        V /= dist;
        // a mirror turns every face round, so ask the eye, not the winding
        if (dot(N, V) < 0.0) N = -N;
        float kind = floor(vI.x + 0.5);
        float near = 1.0 - smoothstep(8.0, 40.0, dist);
        vec3 c = vC * vTint;
        float gloss = 0.0, tight = 60.0, thin = 0.0, ao = 1.0;
        vec3 glow = vC * vI.y;
        ${code}
        N /= max(length(N), 1e-3);
        ${light}
        float nl = dot(N, uSunDir);
        float up = N.y * 0.5 + 0.5;
        vec3 l = uSunC * sunny * mix(max(nl, 0.0), 0.35 + 0.65 * abs(nl), thin);
        l += mix(uBounceC, uSkyC, up) * ao;
        vec3 col = c * l;
        if (gloss > 0.0) {
          vec3 R = reflect(-V, N);
          float f = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          col += ${env} * f * gloss * ao;
          col += uSunC * sunny * pow(max(dot(R, uSunDir), 0.0), tight) * gloss * (0.1 + 0.012 * tight) * step(0.0, nl);
        }
        col += glow;
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------

const MOODS = {
  // late sun low on the right, every petal lit from behind
  gold: {
    az: [47, 54], el: [15, 18],
    sky: { zenith: '#1f5cba', horizon: '#ffcf8c', ground: '#7a6a4a', skyCurve: 0.85, sunColor: ['#ffbe70', 1.6], glow: [0.5, 7, 0, 1], horizonGlow: 0.55 },
    fog: { density: 0.0011, falloff: 0.03, tint: ['#f4c890', 0.45] },
    sun: ['#ffc074', 3.5], skyL: ['#8fb0e6', 0.62], bounce: ['#a08040', 0.24],
    cumulus: { amount: 1, lit: ['#ffd6a0', 1.35], shade: ['#7f8cba', 0.72] }, cloudShade: 0.42,
    water: '#22382c', sail: '#dccfb4', exposure: 0.92, bloom: [0.32, 0.55, 1.05],
    grade: { contrast: 1.1, saturation: 1.14, lift: '#0a1424', gain: '#fff8ec' },
  },
  // a fresh forenoon with fast white clouds
  breeze: {
    az: [118, 128], el: [38, 42],
    sky: { zenith: '#1f66c4', horizon: '#cfe4f4', ground: '#7a8a70', skyCurve: 0.95, sunColor: ['#fff4dc', 1.0], glow: [0.2, 8, 0, 1], horizonGlow: 0.1 },
    fog: { density: 0.0007, falloff: 0.02, tint: ['#c4dcf0', 0.6] },
    sun: ['#fff0d4', 2.7], skyL: ['#9cc2f4', 0.72], bounce: ['#8a9a50', 0.3],
    cumulus: { amount: 1.15, lit: ['#ffffff', 1.25], shade: ['#8ea6c8', 0.86] }, cloudShade: 0.34,
    water: '#1c4a4a', sail: '#c9c0b0', exposure: 0.82, bloom: [0.2, 0.5, 1.15],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#061224', gain: '#fffdf6' },
  },
  // before anybody is up: mist lying in the furrows
  dawn: {
    az: [24, 30], el: [7, 9],
    sky: { zenith: '#7a90c8', horizon: '#ffc4ac', ground: '#a08a90', skyCurve: 0.9, sunColor: ['#ff9c78', 1.5], glow: [0.6, 5, 0, 1], horizonGlow: 0.7 },
    fog: { density: 0.0125, falloff: 0.19, tint: ['#f8c8bc', 0.5], noise: [0.7, 0.012, 0.03, 0.01] },
    sun: ['#ff9f78', 2.6], skyL: ['#a4b0e4', 0.85], bounce: ['#a07a80', 0.3],
    cumulus: { amount: 0.55, lit: ['#ffd0bc', 1.15], shade: ['#a49cc4', 0.85] }, cloudShade: 0.75,
    water: '#33404a', sail: '#ecdcd0', exposure: 0.95, bloom: [0.36, 0.6, 1.0],
    grade: { contrast: 1.12, saturation: 1.14, lift: '#101428', gain: '#fff6f0' },
  },
  // the shower has just gone over, and the sun is out behind us
  rainbow: {
    az: [160, 166], el: [19, 22],
    sky: { zenith: '#38465e', horizon: '#8d9aa6', ground: '#5a6258', skyCurve: 0.9, sunColor: ['#fff0c8', 0.3], glow: [0.1, 5, 0, 1], horizonGlow: 0.0 },
    fog: { density: 0.0011, falloff: 0.02, tint: ['#76879a', 0.75] },
    sun: ['#ffe2a4', 2.7], skyL: ['#8ea2c0', 0.55], bounce: ['#7a7a48', 0.24],
    cumulus: { amount: 1.35, lit: ['#b4bcca', 0.8], shade: ['#4a566c', 0.85] }, cloudShade: 0.6, bow: 1,
    water: '#1c3038', sail: '#d8ccb4', exposure: 0.9, bloom: [0.18, 0.5, 1.25],
    grade: { contrast: 1.1, saturation: 1.16, lift: '#081020', gain: '#fffaee' },
  },
};

const WATER = -0.95;
const CANAL = [-13.6, -2.6]; // the two water's edges
const FIELD = 0; // first bed on the right
const LEFT = -31; // first bed beyond the dike
const BED = 1.5; // one raised bed with its furrow
const BLOCK = 170; // a field from ditch to ditch

const profile = [
  [-2600, 0], [LEFT - 0.6, 0], [LEFT + 0.2, -0.05], [LEFT + 2.2, 1.15], [-27, 1.35], [-16.6, 1.35], [-15.2, 0.7], [-14.1, -0.5], [-13.2, -1.5],
  [-8, -1.9], [-3, -1.6], [-2.2, -0.5], [-1.3, -0.08], [-0.6, 0.02], [FIELD, 0], [2600, 0],
];
const groundAt = (x) => {
  for (let i = 1; i < profile.length; i++) if (x <= profile[i][0]) return lerp(profile[i - 1][1], profile[i][1], (x - profile[i - 1][0]) / (profile[i][0] - profile[i - 1][0]));
  return 0;
};

const PETALS = [
  ['#d8122a', '#ff4a30'], ['#ffc414', '#ffe45a'], ['#f0509a', '#ffb0cc'], ['#e6e2dc', '#f0e4c0'], ['#8a2aa8', '#c878e0'], ['#ff6a1a', '#ffb040'],
  ['#e02a6a', '#ff7aa0'], ['#4a0e40', '#8a2a70'], ['#ff8a7a', '#ffd0b4'], ['#e81c1c', '#ffd030'],
];

const LAND_GLSL = /* glsl */ `
uniform float uCloudDark;
uniform vec4 uMill[3]; // hub, and the angle of its sails
uniform vec2 uFace[3];
float cloudSun(vec2 p) {
  vec2 q = p * 0.0052 - vec2(0.031, 0.012) * uTime;
  float n = dsNoise(q) * 0.62 + dsNoise(q * 2.7 + 4.0) * 0.27 + dsNoise(q * 7.0) * 0.11;
  return mix(1.0, uCloudDark, smoothstep(0.46, 0.6, n));
}
// the turning sails throw their shadow too: follow the ray to the plane they turn in
float sailSun(vec3 p) {
  float s = 1.0;
  for (int i = 0; i < 3; i++) {
    vec3 f = vec3(uFace[i].x, 0.0, uFace[i].y);
    float d = dot(uSunDir, f);
    if (abs(d) < 0.02) continue;
    float t = dot(uMill[i].xyz - p, f) / d;
    if (t < 0.6 || t > 160.0) continue;
    vec3 q = p + uSunDir * t - uMill[i].xyz;
    vec2 u = vec2(q.x * f.z - q.z * f.x, q.y);
    float r = length(u);
    if (r > 11.0) continue;
    float a = uMill[i].w;
    u = mat2(cos(a), -sin(a), sin(a), cos(a)) * u;
    if (abs(u.x) > abs(u.y)) u = vec2(-u.y, u.x);
    if (u.y < 0.0) u = -u;
    float w = 0.05 + t * 0.006;
    float arm = smoothstep(-0.35 - w, -0.35 + w, u.x) * (1.0 - smoothstep(1.75 - w, 1.75 + w, u.x)) * smoothstep(1.6, 2.0, u.y) * (1.0 - smoothstep(9.6, 9.8, u.y));
    s = min(s, 1.0 - arm * 0.8);
  }
  return s;
}
`;

const millMaterial = (atmo, shared) => surfaces(atmo, {
  name: 'Mills',
  uniforms: shared,
  pars: SHADOW_GLSL + LAND_GLSL,
  light: 'float sunny = cloudSun(vP.xz) * sunShadow(vP, N) * (kind == 5.0 || kind == 7.0 ? 1.0 : sailSun(vP));',
  code: /* glsl */ `
    float a = atan(vL.x, abs(vL.z) < 1e-4 ? 1e-4 : vL.z);
    if (kind == 1.0) {
      // reed thatch: combed downwards, laid in courses, dark and mossy where it stays wet
      float fine = dsNoise(vec2(a * 90.0, vL.y * 3.0)) * 0.6 + dsNoise(vec2(a * 210.0, vL.y * 5.0)) * 0.4;
      float course = fract(vL.y * 0.85 + dsNoise(vec2(a * 9.0, vL.y)) * 0.16);
      c *= 0.55 + 0.75 * mix(0.5, fine, 1.0 - smoothstep(60.0, 160.0, dist));
      c *= 0.8 + 0.25 * course;
      c = mix(c, vec3(0.10, 0.12, 0.04), smoothstep(0.5, 0.75, dsNoise(vec2(a * 2.4, vL.y * 0.4))) * 0.45);
      N += (vec3(dsNoise(vec2(a * 60.0, vL.y * 2.0)), 0.5, dsNoise(vec2(a * 60.0 + 9.0, vL.y * 2.0))) - 0.5) * 0.5 * (1.0 - smoothstep(30.0, 90.0, dist));
    } else if (kind == 2.0) {
      // painted boards
      vec2 u = abs(N.x) > abs(N.z) ? vL.zy : vL.xy;
      c *= 0.82 + 0.26 * dsNoise(u * vec2(9.0, 1.4)) - 0.2 * smoothstep(0.9, 0.98, fract(u.x * 4.0)) * near;
    } else if (kind == 3.0) {
      // small bricks
      vec2 g = vec2((abs(N.y) > 0.7 ? vP.x + vP.z : a * 4.7) / 0.24, (abs(N.y) > 0.7 ? vP.z : vL.y) / 0.085);
      g.x += 0.5 * mod(floor(g.y), 2.0);
      vec2 f = abs(fract(g) - 0.5);
      float far = smoothstep(18.0, 60.0, dist);
      c *= mix(0.7 + 0.55 * dsHash12(floor(g)), 0.95, far);
      c = mix(c, vec3(0.5, 0.45, 0.38), smoothstep(0.4, 0.47, max(f.x + 0.04, f.y)) * mix(0.8, 0.22, far));
      c *= 0.75 + 0.4 * dsNoise(vP.xy * 0.6 + vP.z);
    } else if (kind == 4.0) {
      gloss = 1.0; tight = 200.0;
    } else if (kind == 5.0) {
      // canvas
      thin = 0.75;
      c *= 0.86 + 0.2 * dsNoise(vL.xy * 1.7);
    } else if (kind == 6.0) {
      // roof tiles
      float r = sin(vL.x * 28.0);
      float far = smoothstep(14.0, 50.0, dist);
      c *= (0.8 + 0.3 * r * (1.0 - far)) * (0.75 + 0.5 * dsNoise(vL.xz * 3.0));
    }`,
});

// a thatched smock mill on a brick foot, about 17 metres to the top of the cap; it faces +z
function millBody(tint) {
  const b = builder();
  const reed = lin('#9a7c50'), brick = lin('#a4503a'), white = lin('#eee8da'), green = lin(tint), dark = lin('#26221e'), glass = lin('#1a2228');
  const ring = (y, r) => Array.from({ length: 8 }, (_, i) => { const a = ((i + 0.5) / 8) * Math.PI * 2; return [Math.cos(a) * r, y, -Math.sin(a) * r]; });
  const skin = (pts, colour, kind) => {
    for (let j = 0; j < pts.length - 1; j++) {
      const p = ring(...pts[j]), q = ring(...pts[j + 1]);
      for (let i = 0; i < 8; i++) b.quad(p[i], p[(i + 1) % 8], q[(i + 1) % 8], q[i], colour, kind);
    }
  };
  b.home();
  skin([[-0.6, 5.0], [0.3, 4.95], [4.3, 4.55]], brick, 3);
  skin([[4.3, 4.8], [4.55, 4.85], [4.62, 4.3]], white, 2);
  skin([[4.62, 4.35], [6.4, 3.82], [8.8, 3.3], [11.4, 2.88], [13.6, 2.68]], reed, 1);
  skin([[13.6, 2.95], [13.95, 3.0], [14.0, 2.5]], white, 2);
  skin([[13.35, 2.72], [13.6, 2.95]], green, 2);
  // the stage: boards on struts, a rail all round
  const N = 24;
  const R = 6.05;
  const pt = (i, r, y) => [Math.cos((i / N) * 6.28319) * r, y, -Math.sin((i / N) * 6.28319) * r];
  for (let i = 0; i < N; i++) {
    b.home();
    b.quad(pt(i, 4.3, 4.66), pt(i, R, 4.62), pt(i + 1, R, 4.62), pt(i + 1, 4.3, 4.66), lin('#8a7a64'), 2);
    b.quad(pt(i, R, 4.44), pt(i + 1, R, 4.44), pt(i + 1, R, 4.64), pt(i, R, 4.64), white, 2);
    b.rod([pt(i, R - 0.06, 4.6), pt(i, R - 0.02, 5.6)], 0.045, white, 2, 0, 4);
    b.rod([pt(i, R - 0.02, 5.6), pt(i + 1, R - 0.02, 5.6)], 0.045, white, 2, 0, 4);
    b.rod([pt(i, R - 0.04, 5.15), pt(i + 1, R - 0.04, 5.15)], 0.028, white, 2, 0, 4);
    if (i % 2 === 0) b.rod([pt(i, 4.62, 2.7), pt(i, R - 0.2, 4.46)], 0.08, green, 2, 0, 4);
  }
  // doors and windows
  const opening = (az, y, w, h, r, door) => {
    b.at(Math.sin(az) * r, y, Math.cos(az) * r, az, door ? -0.06 : -0.16);
    b.box(0, h / 2, 0, w + 0.3, h + 0.26, 0.22, white, 2);
    if (door) {
      b.box(0, h / 2 - 0.05, 0.08, w, h, 0.14, green, 2);
      b.box(0, h * 0.74, 0.16, w * 0.6, h * 0.24, 0.02, glass, 4);
    } else {
      b.box(0, h / 2, 0.1, w, h, 0.06, glass, 4);
      b.box(0, h / 2, 0.14, 0.05, h, 0.05, white, 2);
      for (const e of [0.34, 0.67]) b.box(0, h * e, 0.14, w, 0.05, 0.05, white, 2);
      for (const s of [-1, 1]) b.box(s * (w * 0.78 + 0.14), h / 2, 0.05, w * 0.5, h + 0.1, 0.07, green, 2);
    }
  };
  const Q = Math.PI / 4;
  opening(0, 0.1, 1.5, 2.5, 4.55, true);
  for (const q of [1, 2, 6, 7]) opening(q * Q, 1.5, 0.9, 1.3, 4.42, false);
  for (const q of [0, 2, 6]) opening(q * Q, 7.2, 0.62, 0.95, 3.38, false);
  opening(0, 10.4, 0.55, 0.8, 2.86, false);
  // the cap: a thatched boat, keel up
  const L = 14, K = 12;
  const cap = (u, v) => {
    const z = lerp(-3.7, 3.3, u), wide = 2.75 * Math.pow(Math.max(1 - Math.pow(Math.abs(u * 2 - 0.94) / 1.08, 2.6), 0.02), 0.5);
    const a = v * Math.PI, high = 2.5 + 0.5 * u + 0.2 * Math.sin(u * 3.1);
    const s = Math.sin(a);
    return [Math.cos(a) * wide * (0.94 + 0.12 * s), 13.9 + high * Math.pow(s, 0.8) * (0.55 + 0.45 * Math.min(1, wide / 2.3)), z];
  };
  b.home();
  for (let i = 0; i < L; i++) for (let j = 0; j < K; j++) b.quad(cap(i / L, j / K), cap((i + 1) / L, j / K), cap((i + 1) / L, (j + 1) / K), cap(i / L, (j + 1) / K), reed, 1);
  for (const u of [0, 1]) for (let j = 0; j < K; j++) b.quad(cap(u, j / K), cap(u, (j + 1) / K), [0, 13.9, cap(u, 0)[2]], [0, 13.9, cap(u, 0)[2]], u ? green : reed, u ? 2 : 1);
  // breast board, a gilt star of our own on it, and the shaft
  b.box(0, 14.2, 3.36, 3.5, 0.42, 0.24, white, 2);
  for (let i = 0; i < 6; i++) { b.at(0, 14.2, 3.52, 0, 0, (i / 6) * Math.PI); b.box(0, 0, 0, 0.62, 0.07, 0.04, lin('#e0a83a'), 0); }
  b.at(0, 15.4, 3.0, 0, 0.1);
  b.lathe(0, 0, 0, [[0.01, 0], [0.01, 0]], 3, dark, 0);
  b.box(0, 0, 0.7, 0.5, 0.5, 1.7, dark, 2);
  // the tail: poles that turn the cap to the wind, tied down to the stage
  b.home();
  for (const s of [-1, 1]) {
    b.rod([[s * 2.5, 14.0, -1.0], [s * 0.35, 5.4, -6.0]], 0.09, white, 2, 0, 5);
    b.rod([[s * 1.6, 14.1, -3.0], [s * 0.2, 6.0, -5.9]], 0.08, white, 2, 0, 5);
  }
  b.rod([[0, 14.4, -3.4], [0, 5.0, -6.1]], 0.14, white, 2, 0, 6);
  return b.geometry();
}

const SAIL = 9.7;
// four lattice sails about the origin, turning in the xy plane; the cloth is half furled
function millSails(cloth, furl) {
  const b = builder();
  const wood = lin('#5a4634'), red = lin('#a8382a');
  for (let q = 0; q < 4; q++) {
    const T = (x, y, z) => { const a = (q * Math.PI) / 2, c = Math.cos(a), s = Math.sin(a); return [c * x - s * y, s * x + c * y, z]; };
    const z0 = q % 2 ? 0.12 : -0.12;
    const twist = (y) => lerp(0.3, 0.06, y / SAIL); // weathered: the angle eases off to the tip
    const P = (x, y, z = 0) => T(x, y, z0 + z + (x + 0.1) * twist(y));
    b.home();
    b.rod([T(0, 0, z0), T(0, SAIL * 0.55, z0)], 0.17, wood, 2, 0, 4);
    b.rod([T(0, SAIL * 0.5, z0), T(0, SAIL, z0)], 0.11, wood, 2, 0, 4);
    const bars = 17;
    for (let i = 0; i <= bars; i++) { const y = lerp(1.9, SAIL - 0.05, i / bars); b.rod([P(-0.36, y), P(1.75, y)], 0.032, wood, 2, 0, 3); }
    for (const x of [0.55, 1.15, 1.74]) b.rod([P(x, 1.9), P(x, SAIL * 0.6), P(x, SAIL - 0.05)], 0.034, wood, 2, 0, 3);
    b.rod([P(-0.36, 1.9), P(-0.36, SAIL - 0.05)], 0.05, red, 2, 0, 3);
    // the cloth, bellying a little between the laths
    const from = lerp(1.9, 6.4, furl), M = 7;
    for (let i = 0; i < M; i++) for (let j = 0; j < 3; j++) {
      const y0 = lerp(SAIL - 0.1, from, i / M), y1 = lerp(SAIL - 0.1, from, (i + 1) / M);
      const X = (k) => lerp(0.06, 1.72, k / 3), belly = (k) => 0.08 + 0.1 * Math.sin((k / 3) * Math.PI);
      b.quad(P(X(j), y0, belly(j)), P(X(j + 1), y0, belly(j + 1)), P(X(j + 1), y1, belly(j + 1)), P(X(j), y1, belly(j)), cloth.map((v) => v * (0.86 + 0.14 * ((i * 5 + j * 3 + q) % 4) / 3)), 5);
    }
  }
  b.at(0, 0, 0.1, 0, Math.PI / 2);
  b.lathe(0, 0, 0, [[0.5, -0.5], [0.5, 0.12], [0.3, 0.3], [0, 0.36]], 10, red, 2);
  return b.geometry();
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'tulip-mills',
  title: 'Tulip Mills',
  subtitle: 'Striped fields to the horizon, and old mills turning in the canal',
  swatch: ['#e8344a', '#ffc83a'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const mood = rng.pick(['gold', 'breeze', 'dawn', 'rainbow']);
    const M = MOODS[mood];
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    const L = sunDirection(rng.range(...M.az), rng.range(...M.el));
    atmo.set({ ...M.sky, sunDir: L, fog: { base: WATER, ...M.fog } });

    const v3 = (c) => new THREE.Vector3(...c);
    const shadow = sunShadow(renderer, { sunDir: L, center: [-16, 4, -84], half: [78, 78], depth: 420, size: COARSE ? 1024 : 2048, soft: 1.8, bias: 0.12 });
    const shared = {
      ...shadow.uniforms,
      uSunC: { value: v3(lin(...M.sun)) }, uSkyC: { value: v3(lin(...M.skyL)) }, uBounceC: { value: v3(lin(...M.bounce)) },
      uCloudDark: { value: M.cloudShade },
      uMill: { value: [0, 1, 2].map(() => new THREE.Vector4(0, -999, 0, 0)) },
      uFace: { value: [0, 1, 2].map(() => new THREE.Vector2(0, 1)) },
    };
    const mat = millMaterial(atmo, shared);

    // -------------------------------------------------------------------------------- the stripes
    // a small map of who grows what: one row per field, a few beds to a colour
    const COLS = 1024, ROWS = 16, SPAN = COLS * BED; // columns are beds
    const map = new Uint8Array(COLS * ROWS * 4);
    const plan = Array.from({ length: ROWS }, () => new Int8Array(COLS));
    for (let r = 0; r < ROWS; r++) {
      let c = 0, last = -1, prev = -1;
      while (c < COLS) {
        const mid = Math.abs(c - COLS / 2);
        const wide = r === 0 && mid < 14 ? 2 + Math.floor(rng.next() * 2) : 3 + Math.floor(rng.next() * 5);
        let p = Math.floor(rng.next() * PETALS.length);
        while (p === last || p === prev || (r === 0 && mid < 9 && (p === 3 || p === 7 || p === 8))) p = (p + 1) % PETALS.length; // strong colours in front
        prev = last;
        last = p;
        const green = r > 0 && rng.next() < 0.07;
        for (let i = 0; i < wide && c < COLS; i++, c++) plan[r][c] = green ? -1 : p;
      }
    }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const p = plan[r][c];
      const col = p < 0 ? new THREE.Color('#5a8a30') : new THREE.Color(PETALS[p][0]).lerp(new THREE.Color(PETALS[p][1]), 0.35);
      map.set([col.r * 255, col.g * 255, col.b * 255, p < 0 ? 0 : 255], (r * COLS + c) * 4);
    }
    const stripes = new THREE.DataTexture(map, COLS, ROWS, THREE.RGBAFormat, THREE.UnsignedByteType);
    stripes.needsUpdate = true;
    const bedOf = (x) => Math.floor(x / BED) + COLS / 2;
    const fieldOf = (z) => clamp(Math.floor((40 - z) / BLOCK), 0, ROWS - 1);

    // -------------------------------------------------------------------------------- the land
    {
      const zs = [];
      for (let i = 0; i <= 26; i++) zs.push(30 - 5200 * Math.pow(i / 26, 3));
      const n = profile.length, pos = [], nor = [], idx = [];
      profile.forEach(([x, y], i) => {
        const [xa, ya] = profile[Math.max(i - 1, 0)], [xb, yb] = profile[Math.min(i + 1, n - 1)];
        const l = Math.hypot(xb - xa, yb - ya) || 1;
        for (const z of zs) { pos.push(x, y, z); nor.push(-(yb - ya) / l, (xb - xa) / l, 0); }
      });
      const m = zs.length;
      for (let i = 0; i < n - 1; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j, b = a + m; idx.push(a, b, a + 1, b, b + 1, a + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
      g.setIndex(idx);
      const land = new THREE.Mesh(g, surfaces(atmo, {
        name: 'BulbFields',
        uniforms: { ...shared, uStripes: { value: stripes } },
        pars: SHADOW_GLSL + LAND_GLSL + 'uniform sampler2D uStripes;',
        light: 'float sunny = cloudSun(vP.xz) * sunShadow(vP, vec3(0.0, 1.0, 0.0)) * sailSun(vP);',
        code: /* glsl */ `
          float x = vP.x, z = vP.z;
          float px = max(fwidth(x), 1e-4);
          N = normalize(vN + vec3(0.0, 1e-3, 0.0));
          float back = pow(max(dot(-V, uSunDir), 0.0), 2.0);
          vec3 grass = mix(vec3(0.07, 0.13, 0.025), vec3(0.17, 0.25, 0.05), dsNoise(vP.xz * vec2(1.3, 0.8)));
          grass *= 0.75 + 0.5 * mix(0.5, dsNoise(vP.xz * 14.0), near);
          if (x > ${FIELD.toFixed(1)} || x < ${LEFT.toFixed(1)}) {
            float bed = x / ${BED.toFixed(2)};
            float row = floor((40.0 - z) / ${BLOCK.toFixed(1)});
            // blend the colours of neighbouring beds once they are thinner than a pixel
            float pb = px / ${BED.toFixed(2)};
            vec4 s = vec4(0.0);
            for (int i = 0; i < 4; i++) {
              float o = bed + (float(i) - 1.5) * 0.33 * pb;
              s += textureLod(uStripes, vec2((floor(o) + ${(COLS / 2).toFixed(1)} + 0.5) / ${COLS.toFixed(1)}, (min(row, ${(ROWS - 1).toFixed(1)}) + 0.5) / ${ROWS.toFixed(1)}), 0.0) * 0.25;
            }
            float f = abs(fract(bed) - 0.5) * 2.0;
            float furrow = smoothstep(0.62 - min(pb, 0.3), 0.84 + min(pb, 0.3), f);
            // flower heads as flecks, drawn out into rows with distance
            float fleck = dsNoise(vec2(x * 9.0, z * 4.0)) * 0.6 + dsNoise(vec2(x * 21.0, z * 9.0)) * 0.4;
            float tuft = mix(fleck, 0.52, smoothstep(0.03, 0.16, px));
            float wave = dsNoise(vec2(x * 0.1 - uTime * 0.35, z * 0.045 - uTime * 0.12));
            float open = smoothstep(12.0, 46.0, dist); // close by, the standing flowers do this job
            vec3 leaf = vec3(0.09, 0.17, 0.05) * (0.7 + 0.7 * tuft);
            vec3 petal = s.rgb * (0.62 + 0.7 * tuft) * (0.86 + 0.3 * wave);
            petal += s.rgb * back * 1.1;
            c = mix(leaf, petal, s.a * mix(smoothstep(0.5, 0.62, tuft) * 0.7, 0.88, open));
            c = mix(c, vec3(0.035, 0.04, 0.02) + s.rgb * 0.06, furrow * (1.0 - smoothstep(0.35, 1.1, pb)) * 0.9);
            // a grass road and a ditch between one field and the next
            float e = abs(fract((40.0 - z) / ${BLOCK.toFixed(1)}) - 0.5) * ${BLOCK.toFixed(1)};
            float road = smoothstep(${(BLOCK / 2 - 3.2).toFixed(1)}, ${(BLOCK / 2 - 2.8).toFixed(1)}, e) * step(z, 20.0);
            c = mix(c, grass * 1.2, road);
            // past the last field: pasture
            c = mix(c, vec3(0.13, 0.19, 0.07), smoothstep(1500.0, 2300.0, -z));
            thin = 0.45 * s.a;
          } else {
            c = grass;
            // the path along the dike, and mud at the water's edge
            float path = 1.0 - smoothstep(1.1, 1.5, abs(x + 17.9 + (dsNoise(vec2(z * 0.1, 3.0)) - 0.5) * 0.4));
            c = mix(c, vec3(0.42, 0.34, 0.24) * (0.75 + 0.4 * dsNoise(vP.xz * 5.0)), path * 0.85);
            c = mix(vec3(0.05, 0.045, 0.03), c, smoothstep(${(WATER - 0.05).toFixed(2)}, ${(WATER + 0.3).toFixed(2)}, vP.y));
          }`,
      }));
      land.frustumCulled = false;
      scene.add(land);
      shadow.keep(land);
    }

    // -------------------------------------------------------------------------------- the mills
    const wind = 0.62; // which way they all look
    const spots = [[-22.6, -50, 1], [-22.6, -96, 0.94], [-22.2, -148, 1.02], [-22.6, -222, 0.96], [-22.4, -312, 1], [-22.5, -430, 0.98], [-22.4, -580, 1]];
    const casts = [];
    const greens = ['#1e5a44', '#2a4a7a', '#7a2a24'];
    const still = new THREE.Object3D();
    greens.forEach((tint, k) => {
      const mine = spots.map((s, i) => [...s, i]).filter((s) => s[3] % 3 === k);
      const body = new THREE.InstancedMesh(millBody(tint), mat, mine.length);
      mine.forEach(([x, z, s, i], j) => {
        still.position.set(x, 1.3, z);
        still.rotation.y = wind + (((i * 7) % 5) - 2) * 0.05;
        still.scale.setScalar(s);
        still.updateMatrix();
        body.setMatrixAt(j, still.matrix);
      });
      body.frustumCulled = false;
      scene.add(body);
      casts.push(body);
    });
    const sailG = [millSails(lin(M.sail), 0.05), millSails(lin('#b8583a'), 0.45)];
    const fans = [0, 1].map((k) => {
      const mine = spots.map((s, i) => [...s, i]).filter((s) => (s[3] % 3 === 1 ? 1 : 0) === k);
      const mesh = new THREE.InstancedMesh(sailG[k], mat, mine.length);
      mesh.frustumCulled = false;
      scene.add(mesh);
      return { mesh, mine };
    });
    addUpdater((t) => {
      for (const { mesh, mine } of fans) {
        mine.forEach(([x, z, s, i], j) => {
          const yaw = wind + (((i * 7) % 5) - 2) * 0.05;
          const spin = -(0.36 + 0.05 * Math.sin(i * 2.4)) * t - 0.05 * Math.sin(t * 0.31 + i) + i * 0.83 + 0.42;
          const hub = [x + Math.sin(yaw) * 4.75 * s, 1.3 + 15.32 * s, z + Math.cos(yaw) * 4.75 * s];
          still.position.set(...hub);
          still.rotation.set(0, yaw, spin, 'YXZ');
          still.scale.setScalar(s);
          still.updateMatrix();
          mesh.setMatrixAt(j, still.matrix);
          if (i < 3) {
            shared.uMill.value[i].set(...hub, spin);
            shared.uFace.value[i].set(Math.sin(yaw), Math.cos(yaw));
          }
        });
        mesh.instanceMatrix.needsUpdate = true;
      }
    });
    still.rotation.set(0, 0, 0, 'XYZ');

    // ------------------------------------------------- a farm, a lifting bridge, a boat of flowers
    {
      const b = builder();
      const white = lin('#f0ebe0'), brick = lin('#9c4a36'), tile = lin('#b4553a'), reed = lin('#8f7650'), green = lin('#1e5a44'), glass = lin('#1a2228'), wood = lin('#6a5240');
      const house = (x, z, ry, w, d, h, roof, kind) => {
        const y = 1.25;
        b.at(x, y, z, ry);
        b.box(0, h / 2, 0, w, h, d, kind ? white : brick, kind ? 2 : 3);
        const top = h + w * 0.62;
        for (const s of [-1, 1]) {
          b.quad([s * (w / 2 + 0.4), h - 0.35, s * (d / 2 + 0.25)], [s * (w / 2 + 0.4), h - 0.35, -s * (d / 2 + 0.25)], [0, top, -s * (d / 2 + 0.25)], [0, top, s * (d / 2 + 0.25)], roof, roof === tile ? 6 : 1);
          b.quad([-w / 2, h, (s * d) / 2], [w / 2, h, (s * d) / 2], [0, top - 0.25, (s * d) / 2], [0, top - 0.25, (s * d) / 2], kind ? white : brick, kind ? 2 : 3);
          for (const e of [-1, 1]) b.rod([[e * (w / 2 + 0.36), h - 0.38, s * (d / 2 + 0.22)], [0, top - 0.02, s * (d / 2 + 0.22)]], 0.1, white, 2, 0, 4);
          for (let i = 0; i < 4; i++) {
            const zz = ((i + 0.5) / 4 - 0.5) * d * 0.86;
            b.box((s * w) / 2, h * 0.55, zz, 0.12, h * 0.46, 0.95, white, 2);
            b.box(s * (w / 2 + 0.05), h * 0.55, zz, 0.08, h * 0.4, 0.75, glass, 4);
            for (const e of [-1, 1]) b.box(s * (w / 2 + 0.06), h * 0.55, zz + e * 0.7, 0.07, h * 0.46, 0.4, green, 2);
          }
        }
        b.box(0, h * 0.46, d / 2 + 0.03, 1.1, h * 0.86, 0.12, green, 2);
        for (const e of [-1, 1]) { b.box(e * w * 0.3, h * 0.55, d / 2 + 0.03, 1.1, h * 0.5, 0.1, white, 2); b.box(e * w * 0.3, h * 0.55, d / 2 + 0.07, 0.9, h * 0.42, 0.08, glass, 4); }
        b.box(0, h + 1.2, d / 2 + 0.04, 0.8, 1.0, 0.1, white, 2);
        b.box(0, h + 1.2, d / 2 + 0.08, 0.62, 0.82, 0.08, glass, 4);
        b.box(w * 0.12, top + 0.15, -d * 0.22, 0.8, 1.5, 0.8, brick, 3);
      };
      house(-27, -80, 0.16, 6.4, 9, 2.6, tile, 0);
      house(-24.6, -118, 0.1, 7, 11, 2.7, reed, 1);
      house(-25, -186, 0.2, 6.4, 9, 2.6, tile, 0);
      // the bridge: white beams that lift the deck for boats
      const z = -112;
      b.at(0, 0, z);
      b.box((CANAL[0] + CANAL[1]) / 2, 1.05, 0, 12.6, 0.22, 3, wood, 2);
      for (const s of [-1, 1]) {
        b.box(-8.1, 1.24, s * 1.5, 12.6, 0.3, 0.16, white, 2);
        b.rod([[-14.2, 2.1, s * 1.5], [-2, 2.1, s * 1.5]], 0.05, white, 2, 0, 4);
        for (let i = 0; i < 8; i++) b.rod([[-14 + i * 1.7, 1.2, s * 1.5], [-14 + i * 1.7, 2.1, s * 1.5]], 0.045, white, 2, 0, 4);
        b.box(-12.4, 3.6, s * 1.75, 0.34, 5.6, 0.34, white, 2);
        b.rod([[-16.6, 6.2, s * 1.55], [-12.4, 6.6, s * 1.55], [-5.4, 7.4, s * 1.3]], 0.15, white, 2, 0, 4);
        b.rod([[-5.4, 7.4, s * 1.3], [-4.6, 1.3, s * 1.45]], 0.035, lin('#2a2a2c'), 0, 0, 4);
        for (const x of [-12.6, -3.7]) b.box(x, -0.4, s * 1.3, 0.3, 3, 0.3, wood, 2);
      }
      b.box(-16.4, 6.15, 0, 0.9, 0.6, 3.4, white, 2);
      b.box(-12.4, 6.5, 0, 0.36, 0.36, 3.8, white, 2);
      b.box(-5.4, 7.4, 0, 0.24, 0.24, 2.8, white, 2);
      // a plank landing in front, where the boat lies
      b.at(-2.0, 0, -15.5);
      for (let i = 0; i < 12; i++) b.box(-0.55, -0.42, i * 0.27 - 1.5, 1.9, 0.07, 0.24, lin('#a08a70', 0.8 + ((i * 7) % 5) * 0.08), 2);
      for (const [x, zz] of [[-1.4, -1.55], [-1.4, 1.5], [0.3, -1.55]]) b.rod([[x, -2.4, zz], [x, 0.2, zz]], 0.09, wood, 2, 0, 6);
      const solid = new THREE.Mesh(b.geometry(), mat);
      solid.frustumCulled = false;
      scene.add(solid);
      casts.push(solid);

      const f = builder();
      const len = 6.4, S = 14, hull = lin('#2a4f6e'), trim = lin('#e8ddc4');
      const wide = (q) => 0.98 * Math.pow(Math.max(Math.sin(Math.PI * lerp(0.07, 0.97, q)), 0.0), 0.45);
      const sheer = (q) => 0.5 + 0.34 * Math.pow(Math.abs(q - 0.45) / 0.55, 2.4);
      const at = (q, s, l) => [[s * wide(q) * 0.7, -0.25, (0.5 - q) * len], [s * wide(q), sheer(q), (0.5 - q) * len]][l];
      for (let i = 0; i < S; i++) {
        const q0 = i / S, q1 = (i + 1) / S;
        for (const s of [-1, 1]) {
          f.quad(at(q0, s, 0), at(q1, s, 0), at(q1, s, 1), at(q0, s, 1), hull, 2);
          f.rod([at(q0, s, 1), at(q1, s, 1)], 0.045, trim, 2, 0, 5);
        }
        f.quad([-wide(q0) * 0.9, 0.16, (0.5 - q0) * len], [wide(q0) * 0.9, 0.16, (0.5 - q0) * len], [wide(q1) * 0.9, 0.16, (0.5 - q1) * len], [-wide(q1) * 0.9, 0.16, (0.5 - q1) * len], wood, 2);
      }
      for (let i = 0; i < 6; i++) {
        const x = (i % 2 ? 1 : -1) * 0.36, zz = 1.4 - Math.floor(i / 2) * 1.05;
        for (const s of [-1, 1]) { f.box(x + s * 0.3, 0.4, zz, 0.04, 0.44, 0.9, lin('#b08a5c'), 2); f.box(x, 0.4, zz + s * 0.45, 0.62, 0.44, 0.04, lin('#b08a5c'), 2); }
        const pal = PETALS[[0, 1, 2, 3, 5, 4][i]];
        for (let k = 0; k < 46; k++) {
          const c = lin(pal[k % 2], rng.range(0.75, 1.1));
          const X = x + rng.range(-0.26, 0.26), Z = zz + rng.range(-0.4, 0.4), Y = 0.68 + rng.range(-0.05, 0.1);
          f.lathe(X, Y, Z, [[0.02, 0], [0.05, 0.03], [0.05, 0.08], [0.02, 0.12]], 5, c, 5);
          if (k % 4 === 0) f.quad([X, Y - 0.1, Z], [X + 0.04, Y - 0.1, Z], [X + rng.range(-0.1, 0.14), Y + 0.12, Z + 0.06], [X - 0.02, Y, Z], lin('#4a7a34'), 0);
        }
      }
      // a pair of swans
      const sw = builder(), down = lin('#e8e6e2'), beak = lin('#e0702a');
      {
        const G = 12, H = 8;
        const p = (u, v) => { const a = v * 6.28319, w = Math.sin(Math.PI * Math.min(Math.pow(u, 0.8), 0.999)); return [Math.cos(a) * 0.27 * w, 0.14 + 0.19 * w * Math.sin(a) + 0.26 * Math.max(0, u - 0.72), 0.55 - u * 1.12]; };
        for (let i = 0; i < G; i++) for (let j = 0; j < H; j++) sw.quad(p(i / G, j / H), p(i / G, (j + 1) / H), p((i + 1) / G, (j + 1) / H), p((i + 1) / G, j / H), down, 0);
        for (const s of [-1, 1]) sw.quad([s * 0.2, 0.32, 0.25], [s * 0.3, 0.2, 0.1], [s * 0.16, 0.4, -0.62], [s * 0.05, 0.46, -0.3], down, 0);
        sw.rod([[0, 0.22, 0.46], [0, 0.42, 0.62], [0, 0.66, 0.6], [0, 0.84, 0.5], [0, 0.95, 0.53]], 0.05, down, 0, 0, 7);
        sw.lathe(0, 0.89, 0.56, [[0.01, 0], [0.06, 0.03], [0.065, 0.08], [0.01, 0.13]], 8, down, 0);
        sw.rod([[0, 0.95, 0.6], [0, 0.9, 0.74]], 0.024, beak, 0, 0, 5);
      }
      const swanG = sw.geometry();
      for (const k of [0, 1]) {
        const m = new THREE.Mesh(swanG, mat);
        m.frustumCulled = false;
        m.scale.setScalar(1.25);
        scene.add(m);
        addUpdater((t) => {
          const a = t * 0.045 + k * 0.5 + 2.2;
          m.position.set(-8.8 + 1.9 * Math.cos(a) + k * 0.5, WATER - 0.03, -21.5 + 5.2 * Math.sin(a));
          m.rotation.y = Math.atan2(-1.9 * Math.sin(a), 5.2 * Math.cos(a));
        });
      }
      const boat = new THREE.Mesh(f.geometry(), mat);
      boat.frustumCulled = false;
      boat.position.set(-4.75, WATER, -15.4);
      scene.add(boat);
      casts.push(boat);
      addUpdater((t) => { boat.position.y = WATER + 0.015 * Math.sin(t * 0.9); boat.rotation.set(0.006 * Math.sin(t * 0.7), 0.05 + 0.01 * Math.sin(t * 0.2), 0.014 * Math.sin(t * 0.8 + 1)); });
    }

    // -------------------------------------------------------------------------------- the tulips
    const hidden = []; // too small to be missed in the mirror
    {
      const at = { real: [], card: [] };
      const reach = COARSE ? 30 : 46;
      const put = (x, z, k) => {
        const p = plan[fieldOf(z)][bedOf(x)];
        if (p < 0) return;
        const depth = Math.hypot(x - 1.2, z - 3);
        const o = { x: x + rng.range(-0.05, 0.05), z: z + rng.range(-0.07, 0.07), h: rng.range(0.4, 0.56), k, p, seed: rng.next(), q: rng.next() };
        if (depth < (COARSE ? 5.5 : 7.8)) at.real.push(o); else at.card.push(o);
      };
      const rows = 5;
      for (let bed = 0; bed < 46; bed++) {
        const x0 = (Math.ceil(FIELD / BED) + bed) * BED;
        if (x0 < FIELD) continue;
        for (let r = 0; r < rows; r++) {
          const x = x0 + BED * (0.5 + (r / (rows - 1) - 0.5) * 0.72);
          let z = 3;
          while (z > -reach) {
            const d = Math.max(0, Math.hypot(x - 1.2, z - 3) - 6);
            const gap = (0.19 + d * 0.011) * (COARSE ? 1.4 : 1);
            z -= gap * rng.range(0.7, 1.3);
            // only what the eye can see from its little walk
            if (x > 4.5 + (3 - z) * 1.12) continue;
            put(x, z, 1 + d * 0.012);
          }
        }
      }
      const light = `
        float sunny = cloudSun(vP.xz) * sunShadow(vP, vec3(0.0, 1.0, 0.0)) * sailSun(vP);
        float back = pow(max(dot(-V, uSunDir), 0.0), 3.0);`;
      const lean = /* glsl */ `
        vec3 root = (W * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float g = dsNoise(root.xz * 0.11 - vec2(0.75, 0.25) * uTime);
        float sw = sin(uTime * 2.1 + root.x * 3.0 + root.z * 2.0) * 0.03;
        float up2 = p.y * p.y * 3.2;
        vec2 blow = vec2(0.22, 0.07) * g + sw;`;
      // three sizes of colour variation come from the instance colour: rgb is the petal, its edge from a ramp
      const g = (() => {
        const b = builder();
        const stem = lin('#5a8a3a'), leaf = lin('#47803c');
        const S = 12, prof = [[0.008, 0], [0.042, 0.024], [0.046, 0.074], [0.036, 0.118]];
        b.home();
        // the cup: twelve sides, six petals, the rim cut into points
        const P = (i, j) => {
          const a = (i / S) * 6.28319, tip = Math.cos(a * 3) * 0.5 + 0.5, in3 = Math.cos(a * 3) > 0 ? 1 : 0.9;
          const [r, y] = prof[j];
          return [Math.cos(a) * r * in3, 0.45 + y * (j === 3 ? 0.8 + 0.34 * tip : 1) * (0.94 + 0.12 * tip), -Math.sin(a) * r * in3];
        };
        for (let j = 0; j < 3; j++) for (let i = 0; i < S; i++) b.quad(P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1), [1, 1, 1], 1);
        b.rod([[0, 0, 0], [0.004, 0.25, 0], [0, 0.46, 0]], 0.0075, stem, 2, 0, 3);
        for (const [a, h, w] of [[0.4, 0.3, 0.032], [2.6, 0.34, 0.036], [4.7, 0.24, 0.028]]) {
          const c = Math.cos(a), s = Math.sin(a);
          const q = (t, e) => { const o = 0.012 + 0.13 * t * t, ww = w * Math.pow(Math.max(Math.sin(Math.PI * Math.min(0.1 + t * 0.9, 1)), 0.02), 0.7) * e; return [c * o - s * ww, h * (t * 1.25 - 0.3 * t * t), s * o + c * ww]; };
          for (let i = 0; i < 3; i++) b.quad(q(i / 3, -1), q(i / 3, 1), q((i + 1) / 3, 1), q((i + 1) / 3, -1), leaf, 2);
        }
        return b.geometry();
      })();
      const real = new THREE.InstancedMesh(g, surfaces(atmo, {
        name: 'Tulips',
        uniforms: shared,
        pars: SHADOW_GLSL + LAND_GLSL,
        vert: `${lean} p.xz += blow * up2 / max(length(W[0].xyz), 0.1);`,
        light: light + /* glsl */ `
          ao = 0.35 + 0.65 * smoothstep(0.05, 0.45, vL.y);
          sunny *= 0.3 + 0.7 * smoothstep(0.1, 0.42, vL.y);
          if (kind == 1.0) glow = vTint * uSunC * sunny * back * 0.5;`,
        code: /* glsl */ `
          glow = vec3(0.0);
          if (kind == 1.0) {
            float a = atan(vL.x, abs(vL.z) < 1e-5 ? 1e-5 : vL.z);
            float seam = abs(sin(a * 3.0));
            float h = clamp((vL.y - 0.45) / 0.12, 0.0, 1.0);
            c = vTint * (0.72 + 0.34 * h) * (0.8 + 0.24 * smoothstep(0.0, 0.35, seam));
            c = mix(c, c * 0.5 + vec3(0.12, 0.16, 0.03), (1.0 - smoothstep(0.0, 0.3, h)) * 0.7);
            c *= 0.9 + 0.2 * dsNoise(vec2(a * 14.0, h * 3.0));
            thin = 0.72; gloss = 0.12; tight = 30.0;
          } else {
            c = vC * (0.6 + 0.8 * vTint.g * 0.3 + 0.3 * dsNoise(vP.xz * 7.0));
            thin = 0.5; gloss = 0.16; tight = 24.0;
          }`,
      }), at.real.length);
      const col = new THREE.Color(), A = new THREE.Color(), B = new THREE.Color();
      const tone = (o) => { A.set(PETALS[o.p][0]); B.set(PETALS[o.p][1]); return col.copy(A).lerp(B, o.q * o.q).multiplyScalar(0.85 + 0.3 * o.seed); };
      at.real.forEach((o, i) => {
        still.position.set(o.x, 0, o.z);
        still.rotation.set((o.seed - 0.5) * 0.24, o.q * 6.28, (((o.seed * 7) % 1) - 0.5) * 0.24);
        still.scale.setScalar((o.h / 0.48) * 1.14);
        still.updateMatrix();
        real.setMatrixAt(i, still.matrix);
        real.setColorAt(i, tone(o));
      });
      real.frustumCulled = false;
      scene.add(real);
      casts.push(real);
      hidden.push(real);

      // further out: one card each, cut to the outline of a flower
      const quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
      quad.deleteAttribute('uv');
      const n = quad.attributes.position.count;
      quad.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      quad.setAttribute('aInfo', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      const cards = surfaces(atmo, {
        name: 'TulipCards',
        uniforms: shared,
        pars: SHADOW_GLSL + LAND_GLSL,
        vert: /* glsl */ `
          vec3 root = (W * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float k = length(W[1].xyz);
          vec3 eye = cameraPosition - root;
          vec2 e = eye.xz / max(length(eye.xz), 1e-3);
          float g = dsNoise(root.xz * 0.11 - vec2(0.75, 0.25) * uTime);
          float sw = sin(uTime * 2.1 + root.x * 3.0 + root.z * 2.0) * 0.03;
          vec3 world = root + vec3(e.y, 0.0, -e.x) * p.x * 0.24 * k + vec3(0.0, p.y * 0.62 * k, 0.0);
          world.xz += (vec2(0.22, 0.07) * g + sw) * p.y * p.y;
          n = vec3(e.x, 0.9, e.y);
          p = (inverse(W) * vec4(world, 1.0)).xyz;`,
        light: light + /* glsl */ `
          sunny *= 0.25 + 0.75 * smoothstep(0.2, 0.75, vL.y);
          ao = 0.35 + 0.65 * smoothstep(0.1, 0.8, vL.y);
          glow *= uSunC * sunny * back * 0.5;`,
        code: /* glsl */ `
          float X = abs(vL.x) * 2.0, Y = vL.y;
          float h = (Y - 0.72) / 0.28;
          float cup = h > 0.0 ? 0.46 * sqrt(clamp(h * 3.2, 0.0, 1.0)) * (1.0 - 0.3 * h) - X : -1.0;
          cup = min(cup, (1.0 - h - 0.24 * abs(sin(X * 7.0))) * 0.6);
          float blade = (0.12 + 0.62 * Y * 1.4) ;
          float leaf = Y < 0.62 ? 0.13 * sqrt(max(1.0 - Y / 0.62, 0.0)) - abs(X - blade * 0.62) : -1.0;
          float stem = Y < 0.76 ? 0.035 - X : -1.0;
          float s = max(cup, max(leaf, stem));
          if (s < -0.015 - fwidth(vL.x)) discard;
          if (cup > max(leaf, stem) - 0.01) {
            c = vTint * (0.7 + 0.42 * h) * (0.86 + 0.2 * step(0.18, X));
            glow = vTint;
          } else { c = vec3(0.1, 0.2, 0.05) * (0.6 + 0.7 * Y); glow = vec3(0.0); }
          thin = 0.75;`,
      });
      const mesh = new THREE.InstancedMesh(quad, cards, at.card.length);
      at.card.forEach((o, i) => {
        still.position.set(o.x, 0, o.z);
        still.rotation.set(0, 0, 0);
        still.scale.setScalar(o.k * (o.h / 0.48));
        still.updateMatrix();
        mesh.setMatrixAt(i, still.matrix);
        mesh.setColorAt(i, tone(o));
      });
      mesh.frustumCulled = false;
      scene.add(mesh);
      hidden.push(mesh);
    }

    // ------------------------------------------------------------------ grass and reeds on the banks
    {
      const spots2 = [];
      const total = COARSE ? 5000 : 11000;
      const gA = lin('#4c7a24'), gB = lin('#9aac44'), rA = lin('#a8a058'), rB = lin('#5e7c30');
      for (let i = 0; i < total; i++) {
        const left = rng.next() < 0.42;
        const z = 1 - (left ? 80 : 60) * Math.pow(rng.next(), left ? 1.5 : 2.0) - (left ? 9 : 0);
        const reed = rng.next() < 0.3;
        const x = left ? (reed ? rng.range(-13.9, -13.2) : rng.range(-17.0, -13.6)) : reed ? rng.range(-3.0, -2.35) : rng.range(-2.5, -0.12);
        if (!left && z < -13.4 && z > -17.6 && x < -1.2) continue;
        if (reed && Math.sin(z * 0.6) + Math.sin(z * 0.23 + 1) < 0.1) continue;
        const depth = 4 - z, m = rng.next(), a = rng.range(0, 6.28);
        const c = reed ? rA.map((v, k) => lerp(v, rB[k], m)) : gA.map((v, k) => lerp(v, gB[k], m * m));
        spots2.push({ x, y: groundAt(x) - 0.03, z, seed: rng.next(), lx: Math.cos(a) * 0.35, lz: Math.sin(a) * 0.35, h: reed ? rng.range(0.7, 1.35) : left ? rng.range(0.25, 0.6) : rng.range(0.16, 0.42), w: (reed ? 0.012 : 0.008) + depth * 0.0004, c });
      }
      const k = (c, m) => c.map((v) => v * m);
      const stalks = createStalks({ atmo, spots: spots2, foot: lin('#2a3a14'), sun: k(lin(...M.sun), 0.5), sky: k(lin(...M.skyL), 0.9), gust: [0.95, 0.3, 0.3, 1.5] });
      scene.add(stalks.object);
      addUpdater(stalks.update);
    }

    // ------------------------------------------------------------ poplars, farms and a spire far off
    {
      const light = { sunDir: L, sun: lin(M.sun[0], M.sun[1] * 0.8), sky: lin(...M.skyL), ground: lin(...M.bounce) };
      const poplar = leafyTree({ rng, light, bark: lin('#5a4a3a'), dark: lin('#1e3a14'), leaf: lin('#5a8a30'), tip: lin('#9ab850'), crown: { y: 0.5, r: 0.1, h: 0.48 }, fork: 0.08, reach: 0.5, up: 0, trunk: 0.016, limbs: 3, sides: 3, puffs: 16, puffSize: [0.06, 0.09], cards: 150, cardSize: 0.12, density: 7, droop: 1.6 });
      const oak = leafyTree({ rng, light, bark: lin('#5a4a3a'), dark: lin('#1e3a14'), leaf: lin('#4e7e2c'), tip: lin('#8aac48'), puffs: 9, limbs: 4, sides: 4, cards: 210, cardSize: 0.16 });
      const clump = leafyTree({ rng, light, bark: lin('#5a4a3a'), dark: lin('#1e3a14'), leaf: lin('#4e7e2c'), crown: { y: 0.5, r: 0.45, h: 0.4 }, puffs: 5, limbs: 2, sides: 3, cards: 34, cardSize: 0.4 });
      const leaves = foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(M.sun[0], 0.5) });
      const rowsP = [], rowsO = [];
      for (let r = 1; r < 6; r++) {
        const z = 40 - BLOCK * r - 2;
        const a = rng.range(30, 160) * r * 0.7, n = 7 + Math.floor(rng.next() * 8);
        for (let i = 0; i < n; i++) rowsP.push({ x: a + i * 7.5, z, k: rng.range(15, 21), yaw: rng.range(-0.4, 0.4), tint: rng.range(0.8, 1.15) });
      }
      for (const [x, z] of [[-29, -70], [-31, -88], [-29, -124], [-27.6, -192], [-28.5, -180], [-29, -250], [-28, -352]]) rowsO.push({ x, z, k: rng.range(7.5, 10.5), yaw: rng.range(-0.4, 0.4), tint: rng.range(0.85, 1.1) });
      const rowsC = [];
      for (let i = 0; i < 90; i++) { const x = rng.range(-1, 1); rowsC.push({ x: x * 1100 + 120, z: -1150 - rng.next() * 300, k: rng.range(14, 26), w: 1.5, tint: rng.range(0.7, 1) }); }
      const flat = (x) => (x > LEFT && x < 0 ? 1.2 : 0);
      const P2 = plant(poplar, leaves, rowsP, flat, { rng }), O2 = plant(oak, leaves, rowsO, flat, { rng });
      scene.add(P2, O2, plant(clump, leaves, rowsC, flat, { rng }));
      casts.push(O2);
      const b = builder();
      const roof = lin('#8a4a38'), wall = lin('#b8a894'), slate = lin('#5a6470');
      for (let i = 0; i < 46; i++) {
        const x = 210 + rng.range(-1, 1) * 170, w = rng.range(8, 14), h = rng.range(4, 7);
        b.at(x, 0, -1080 - rng.range(0, 120), rng.range(-0.6, 0.6));
        b.box(0, h / 2, 0, w, h, 9, wall, 0);
        for (const s of [-1, 1]) b.quad([-w / 2, h, s * 5], [w / 2, h, s * 5], [w / 2, h + 6, 0], [-w / 2, h + 6, 0], rng.next() < 0.6 ? roof : slate, 0);
      }
      b.at(236, 0, -1100);
      b.box(0, 16, 0, 9, 32, 9, wall, 0);
      b.lathe(0, 32, 0, [[6.6, 0], [3.2, 5], [3.4, 9], [1.8, 13], [0.3, 30], [0, 34]], 8, slate, 0);
      b.box(16, 8, 0, 26, 16, 12, wall, 0);
      for (const s of [-1, 1]) b.quad([3, 16, s * 7], [29, 16, s * 7], [29, 25, 0], [3, 25, 0], slate, 0);
      const village = new THREE.Mesh(b.geometry(), mat);
      village.frustumCulled = false;
      scene.add(village);
    }

    shadow.shoot(casts);
    scene.add(createBirds(atmo, { rng, count: 16, center: [10, -90], radius: [30, 70], height: [16, 34], span: [1.0, 1.4], color: [0.05, 0.05, 0.06], beat: 0.7 }));

    // -------------------------------------------------------------------------------- the canal
    {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const k = COARSE ? 0.4 : 0.55;
      const water = new Reflector(new THREE.PlaneGeometry(CANAL[1] - CANAL[0] + 1.2, 1600), {
        shader: CanalShader,
        textureWidth: Math.max(256, Math.floor(size.x * k)),
        textureHeight: Math.max(256, Math.floor(size.y * k)),
        clipBias: 0.001,
      });
      const U = water.material.uniforms;
      for (const src of [atmo.uniforms, shared]) for (const key in src) U[key] = src[key];
      U.uDeep = { value: v3(lin(M.water)) };
      water.rotation.x = -Math.PI / 2;
      water.position.set((CANAL[0] + CANAL[1]) / 2, WATER, -790);
      water.frustumCulled = false;
      const draw = water.onBeforeRender;
      water.onBeforeRender = (...a) => {
        for (const o of hidden) o.visible = false;
        draw.apply(water, a);
        for (const o of hidden) o.visible = true;
      };
      scene.add(water);
    }

    scene.add(bigSky(atmo, M));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, vignette: 0.3, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const s = Math.sin(t * 0.05), c = Math.cos(t * 0.037);
        pos.set(lerp(0.1, 1.5, tall) + 1.2 * s, 2.5 + 0.35 * c + 0.4 * tall, 4.4 - 2.6 * (1 - Math.cos(t * 0.029)));
        target.set(pos.x + lerp(-3.1, -9.3, tall) - 1.6 * s, 4.3 + 1.6 * tall + 0.3 * c, pos.z - 40);
      },
    };
  },
};

const CanalShader = {
  name: 'MillCanal',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vP = w.xyz;
      vec4 mv = viewMatrix * w;
      vView = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: NOISE_GLSL + ATMO_GLSL + SHADOW_GLSL + LAND_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uDeep;
    uniform vec3 uSunC;
    uniform vec3 uSkyC;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    float ripple(vec2 p) {
      float t = uTime;
      return 0.5 * dsNoise(p * vec2(0.5, 0.8) + vec2(t * 0.3, t * 0.12)) + 0.26 * dsNoise(p * vec2(1.5, 2.3) + vec2(t * 0.5, -t * 0.2)) + 0.08 * dsNoise(p * vec2(4.0, 6.0) + vec2(t * 0.8, t * 0.4));
    }
    void main() {
      vec2 p = vP.xz;
      float dist = max(length(vView), 1e-3);
      float e = 0.04 + dist * 0.004;
      float h = ripple(p);
      vec2 g = vec2(ripple(p + vec2(e, 0.0)) - h, ripple(p + vec2(0.0, e)) - h) / e;
      // cat's paws: patches where the wind touches down
      float paw = smoothstep(0.45, 0.75, dsNoise(p * vec2(0.12, 0.05) - vec2(uTime * 0.12, uTime * 0.03)));
      g *= (0.012 + 0.03 * paw) / (1.0 + dist * 0.02);
      vec3 N = vec3(-g.x, 1.0, -g.y);
      N /= length(N);
      vec3 V = cameraPosition - vP;
      V /= max(length(V), 1e-3);
      vec4 uv = vUv;
      uv.x += g.x * uv.w * 1.1;
      uv.y += g.y * uv.w * 1.8;
      vec2 st = uv.xy / max(uv.w, 1e-3);
      vec3 refl = vec3(0.0);
      for (int i = 0; i < 3; i++) refl += min(textureLod(tDiffuse, clamp(st + vec2(0.0, (float(i) - 1.0) * (0.0015 + 0.006 * paw)), 0.002, 0.998), 0.0).rgb, 6.0) / 3.0;
      float fres = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.2);
      float s = cloudSun(p) * sunShadow(vP, vec3(0.0, 1.0, 0.0)) * sailSun(vP);
      vec3 body = uDeep * (uSkyC * 0.7 + uSunC * 0.3 * s);
      vec3 col = mix(body, refl, min(fres * 1.25, 0.94));
      vec3 R = reflect(-V, N);
      col += uSunC * s * pow(max(dot(R, uSunDir), 0.0), 500.0) * 3.0;
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`,
};

// Great heaps of cloud with flat feet, in ranks to the horizon, all sailing the same way.
function bigSky(atmo, M) {
  const [a, b] = [M.cumulus.lit, M.cumulus.shade];
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
    name: 'BigSky',
    uniforms: { ...atmo.uniforms, uLit: { value: new THREE.Vector3(...lin(...a)) }, uShade: { value: new THREE.Vector3(...lin(...b)) }, uAmount: { value: M.cumulus.amount }, uBow: { value: M.bow ?? 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform vec3 uLit;
      uniform vec3 uShade;
      uniform float uAmount;
      uniform float uBow;
      varying vec3 vDir;
      float heap(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) { float n = dsNoise(p); v += a * (1.0 - abs(n * 2.0 - 1.0) * 0.7 + (n - 0.5) * 0.6); p = mat2(1.62, 1.18, -1.18, 1.62) * p + 3.1; a *= 0.5; }
        return v;
      }
      void main() {
        vec3 rd = vDir / max(length(vDir), 1e-4);
        vec3 col = atmoBase(rd);
        float az = atan(rd.x, abs(rd.z) < 1e-4 ? 1e-4 : -rd.z);
        float sd = max(dot(rd, uSunDir), 0.0);
        // thin high cloud first
        if (rd.y > 0.02) {
          vec2 q = rd.xz / (rd.y + 0.2);
          float ci = dsFbm(vec2(q.x * 0.7 + q.y * 0.25, q.y * 2.2) + uTime * 0.004);
          col = mix(col, mix(uLit, uShade, 0.35) * 0.9, smoothstep(0.5, 0.85, ci) * 0.35 * smoothstep(0.02, 0.3, rd.y));
        }
        for (int k = 0; k < 5; k++) {
          float f = float(k);
          float foot = 0.018 + 0.028 * f + 0.022 * f * f;          // elevation of the flat base
          float tall = 0.055 + 0.05 * f + 0.02 * f * f;            // how high a heap can grow
          float v = (rd.y - foot) / tall;
          if (v < -0.12 || v > 1.35) continue;
          float s = 1.0 / tall;
          vec2 p = vec2(az * s * 0.8 + uTime * (0.012 + 0.002 * f) + f * 17.3, v);
          float mass = dsNoise(vec2(p.x * 0.42, f * 7.0)) * 0.75 + dsNoise(vec2(p.x * 1.1, f * 3.0 + 5.0)) * 0.35;
          float topY = clamp((mass - 0.66 + 0.22 * uAmount) * 3.4, 0.0, 1.1);
          if (topY <= 0.01) continue;
          vec2 q = p * vec2(2.5, 2.7) + vec2(0.0, -uTime * 0.006);
          float n = heap(q);
          float d = topY - max(v, 0.0) + (n - 0.62) * 1.5;
          float c = smoothstep(0.0, 0.1 + 0.012 * f, d) * smoothstep(-0.07, 0.03, v + (n - 0.6) * 0.1) * smoothstep(0.0, 0.2, topY);
          if (c < 0.004) continue;
          vec2 toSun = vec2(uSunDir.x * 0.8 + 1e-3, 0.55);
          toSun /= max(length(toSun), 1e-3);
          float n2 = heap(q + toSun * 0.13);
          // the crown of every heap takes the sun, its foot is in its own shade
          float lit = clamp(0.5 + (n - n2) * 4.2, 0.0, 1.0);
          lit = lit * (0.25 + 0.75 * smoothstep(0.0, 0.55, v)) + 0.35 * (1.0 - smoothstep(0.0, 0.35, d)) * smoothstep(0.1, 0.5, v);
          vec3 cc = mix(uShade, uLit, lit);
          cc += uSunColor * (1.0 - smoothstep(0.0, 0.5, d)) * (pow(sd, 8.0) * 0.5 + pow(sd, 50.0));
          cc = mix(col, cc, 0.5 + 0.5 * smoothstep(0.0, 3.0, f));   // the far ranks sink into the haze
          col = mix(col, cc, c * 0.97);
        }
        if (uBow > 0.0) {
          float an = degrees(acos(clamp(dot(rd, -uSunDir), -1.0, 1.0)));
          vec3 w = vec3(42.2, 41.2, 40.2);
          vec3 bow = exp(-(an - w) * (an - w) * vec3(1.7));
          vec3 two = exp(-(an - vec3(50.6, 51.8, 53.0)) * (an - vec3(50.6, 51.8, 53.0)) * vec3(0.9)) * 0.22;
          float in_ = (1.0 - smoothstep(38.0, 42.5, an)) * 0.06;
          col += (bow * vec3(1.0, 0.75, 1.05) + two) * uBow * 0.34 * smoothstep(-0.01, 0.1, rd.y) + in_ * vec3(0.5, 0.5, 0.48);
        }
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
    side: THREE.BackSide, depthWrite: false, depthTest: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (r, s, cam) => { mesh.position.setFromMatrixPosition(cam.matrixWorld); mesh.scale.setScalar(cam.far * 0.5); mesh.updateMatrixWorld(); };
  return mesh;
}
