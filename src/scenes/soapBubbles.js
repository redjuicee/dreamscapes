import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { bough, createBlooms, createStalks, foliageMaterial, leafyShrub, leafyTree, plant } from '../flora.js';
import { withSway } from '../natureKit.js';
import { clamp, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';
import { createLens, mesher } from './honeycomb.js';

// Soap bubbles in a garden. One unit is ten centimetres.
//
// A bubble is nothing but two mirrors, the near wall bulging towards you and the far wall hollow, so it
// shows the garden twice: once upright and once upside down. The garden is drawn into a cube once for them
// to mirror. Their colours are the interference of light in a film that drains and swirls: thin and black
// at the crown, broad bands of colour lower down.

const TAU = Math.PI * 2;
const TOP = 7.4; // the table

const MOODS = {
  golden: {
    sun: ['#ffd08a', 2.9], sunAt: [30, 15], zenith: '#4a8cd0', horizon: ['#ffdcae', 0.85], ground: '#6a6438', haze: ['#ffdca0', 0.35], sky: ['#9cc0e0', 0.62], under: ['#7a8a3c', 0.3],
    grass: [['#3f6e1c', 0.7], ['#8fae34', 0.8]], leaf: ['#2f5a1a', '#7fa832', '#d6d860'], bloom: ['#ff9ab0', '#ffe9d8', '#ffc24a'], shrub: ['#7a2f4a', '#ff8aa8'], cloth: 0.0,
    clouds: { cover: 0.42, scale: 1.4, lit: '#fff0d8', shade: '#c0a8a4', opacity: 0.8 },
    post: { exposure: 0.92, bloom: [0.32, 0.6, 1.0], godRays: { strength: 0.3, threshold: 1.6, tint: '#ffd9a0' }, vignette: 0.36, grade: { contrast: 1.12, saturation: 1.1, lift: '#050604', gain: '#fffaf0' } },
  },
  // an orchard in blossom under a clean morning sky
  blossom: {
    sun: ['#fff0dc', 2.6], sunAt: [-34, 26], zenith: '#3f7cc8', horizon: ['#cfe2f0', 0.9], ground: '#5a7048', haze: ['#e8ecf4', 0.35], sky: ['#a8c8ec', 0.75], under: ['#8a9a5c', 0.32],
    grass: [['#3a7a2c', 0.7], ['#8cc048', 0.75]], leaf: ['#c06a90', '#ffc4d8', '#fff4f8'], bloom: ['#ffffff', '#ffe05a', '#a8b8ff'], shrub: ['#4a7a3a', '#b8d878'], blossom: 1,
    clouds: { cover: 0.46, scale: 1.3, lit: '#ffffff', shade: '#a4b4cc', opacity: 0.9 },
    post: { exposure: 0.9, bloom: [0.26, 0.6, 1.05], vignette: 0.3, grade: { contrast: 1.12, saturation: 1.12, lift: '#040508', gain: '#fffefc' } },
  },
  // the blue hour, with the last rose light low down
  dusk: {
    sun: ['#ff9a78', 2.3], sunAt: [26, 6], zenith: '#26346e', horizon: ['#f0a0a0', 0.75], ground: '#2c3040', haze: ['#b08cb8', 0.4], sky: ['#6a7cc4', 0.55], under: ['#4a4a5c', 0.3],
    grass: [['#1f4a3c', 0.6], ['#4a7a5a', 0.6]], leaf: ['#1c3a3c', '#4a7060', '#c09a90'], bloom: ['#f4c8ff', '#fff0f4', '#ff9ab8'], shrub: ['#4a2a5a', '#b088d8'], lamps: 1,
    clouds: { cover: 0.5, scale: 1.4, lit: '#ffb0a0', shade: '#5a5488', opacity: 0.85 },
    post: { exposure: 1.12, bloom: [0.42, 0.64, 0.92], godRays: { strength: 0.24, threshold: 1.4, tint: '#ffb0a0' }, vignette: 0.4, grade: { contrast: 1.12, saturation: 1.12, lift: '#050512', gain: '#fffafa' } },
  },
  // red and gold leaves, low white sun
  autumn: {
    sun: ['#ffe2b0', 2.8], sunAt: [-28, 17], zenith: '#6c98b8', horizon: ['#ffe6c4', 0.9], ground: '#6a5030', haze: ['#ffdcb0', 0.4], sky: ['#a8bcd0', 0.62], under: ['#8a6a3c', 0.3],
    grass: [['#5a6a24', 0.65], ['#a8a044', 0.7]], leaf: ['#8a2a10', '#e8761c', '#ffd050'], bloom: ['#c8a0ff', '#fff0d0', '#ff7a3a'], shrub: ['#7a1c18', '#e84a28'],
    clouds: { cover: 0.36, scale: 1.4, lit: '#fff4e0', shade: '#a89c9c', opacity: 0.8 },
    post: { exposure: 0.92, bloom: [0.3, 0.6, 1.0], godRays: { strength: 0.28, threshold: 1.6, tint: '#ffe0b0' }, vignette: 0.36, grade: { contrast: 1.12, saturation: 1.1, lift: '#070403', gain: '#fffaf2' } },
  },
};

// Light reflected by a film h nanometres thick, at an angle whose cosine inside the film is c.
const FILM = /* glsl */ `
  vec3 filmColour(float h, float c) {
    vec3 turns = 2.0 * 1.33 * h * c / vec3(648.0, 540.0, 452.0);
    vec3 s = sin(3.14159 * turns);
    // thick film: the orders run together and pale
    vec3 f = mix(s * s, vec3(0.5), 1.0 - exp(-h * h * 4.0e-7));
    return max(mix(vec3(dot(f, vec3(0.333))), f, 1.35), 0.0);
  }
  // how thick the film is at a point of the bubble: it drains down, and currents carry it round
  float filmAt(vec3 q, float seed, float t, float age) {
    float a = t * 0.16 + seed * 20.0 + 0.7 * sin(q.y * 2.4 + t * 0.13 + seed * 9.0);
    q.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * q.xz;
    float w1 = dsNoise3(q * 1.7 + seed * 31.0 + t * 0.03);
    vec3 w = vec3(w1, 1.0 - w1, dsNoise3(q.zxy * 1.7 + 23.0 - t * 0.04)) - 0.5;
    float n = dsNoise3(q * vec3(2.2, 3.4, 2.2) + w * 2.6 + seed * 17.0);
    float fine = dsNoise3(q * vec3(5.0, 9.0, 5.0) + w * 6.0 - t * 0.06);
    float down = 1.0 - clamp(q.y * 0.5 + 0.5, 0.0, 1.0);
    float h = 1040.0 * pow(max(down, 1e-3), 0.9) + 60.0 - 110.0 * age;
    h *= 0.72 + 0.56 * n + 0.14 * (fine - 0.5);
    // plumes of thin film rising from below
    h -= 240.0 * smoothstep(0.62, 0.86, n) * down;
    return max(h, 4.0);
  }`;

export default {
  id: 'soap-bubbles',
  title: 'Soap Bubbles',
  subtitle: 'A whole garden on every one, twice, and upside down the second time',
  swatch: ['#6f9a34', '#ffc8e8'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const name = rng.pick(['golden', 'blossom', 'dusk', 'autumn']);
    const P = MOODS[name];
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = sunDirection(...P.sunAt);
    atmo.set({
      sunDir, sunColor: P.sun, zenith: P.zenith, horizon: P.horizon, ground: P.ground, skyCurve: 0.55, glow: [0.5, 14, 16, 1.1], horizonGlow: 0.35,
      fog: { density: 0.0011, falloff: 0.012, base: 0, tint: P.haze[1] ? [P.haze, 0.35] : undefined }, clouds: P.clouds,
    });
    const focus = new THREE.Vector3(-3.4, 9.6, -2);
    // the bubbles go on after the lens has blurred the garden behind them
    const near = new THREE.Group();
    const cube = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const eye = new THREE.CubeCamera(0.5, 6000, cube);
    eye.position.set(1.5, 11.5, -3);
    cube.texture.name = 'garden';
    scene.add(eye);
    let drawn = false;
    const lens = createLens({
      scene, renderer, camera, focus, blur: 0.045, max: 0.0215, dead: 0.3, taps: 34,
      before() {
        near.visible = false;
        if (drawn) return;
        drawn = true;
        front.visible = false;
        u.uCube.value = null; // the table mirrors it as well, but not while it is being drawn
        eye.update(renderer, scene);
        u.uCube.value = cube.texture;
        front.visible = true;
      },
      after: () => (near.visible = true),
    });
    const { works, coarse } = lens;
    scene.add(near);
    const keeper = new THREE.Object3D();
    keeper.dispose = () => cube.dispose();
    scene.add(keeper);
    lens.useSky();

    const u = {
      ...atmo.uniforms,
      uCube: { value: cube.texture }, uSkyLight: { value: colour(P.sky) }, uUnder: { value: colour(P.under) }, uGrassA: { value: colour(P.grass[0]) }, uGrassB: { value: colour(P.grass[1]) },
      uPops: { value: Array.from({ length: 24 }, () => new THREE.Vector4(0, -100, 0, 1)) }, uAges: { value: new Float32Array(24).fill(-1) }, uPx: { value: 800 }, uLamps: { value: P.lamps ? 1 : 0 },
    };
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader: NOISE_GLSL + vertexShader, fragmentShader: NOISE_GLSL + ATMO_GLSL + fragmentShader, ...extra });
    const put = (mesh, parent = works, order = 0) => {
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      parent.add(mesh);
      return mesh;
    };

    // ---- the garden ------------------------------------------------------------------------------------------------
    const light = { sunDir, sun: lin(P.sun[0], P.sun[1] * 0.95), sky: lin(...P.sky), ground: lin(...P.under) };
    const flat = () => 0;
    // sun that gets between the trees falls in long patches over the lawn
    const SUNNY = /* glsl */ `
      float sunny(vec2 p) {
        vec2 d = normalize(uSunDir.xz + vec2(1e-4));
        vec2 q = vec2(dot(p, vec2(-d.y, d.x)), dot(p, d));
        float n = dsNoise(q * vec2(0.045, 0.011) + 7.0) * 0.62 + dsNoise(q * vec2(0.13, 0.035) + 3.0) * 0.38;
        return smoothstep(0.4, 0.56, n + 0.18 * exp(-dot(p, p) * 0.0006));
      }`;
    const lawn = new THREE.Mesh(new THREE.PlaneGeometry(3000, 2400).rotateX(-Math.PI / 2).translate(0, 0, -900), shader('BubbleLawn', /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vView;
      void main() {
        vWorld = position;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`, SUNNY + /* glsl */ `
      uniform vec3 uSkyLight;
      uniform vec3 uGrassA;
      uniform vec3 uGrassB;
      varying vec3 vWorld;
      varying vec3 vView;
      void main() {
        vec2 p = vWorld.xz;
        vec3 rd = vWorld - cameraPosition;
        float dist = max(length(rd), 1e-3);
        rd /= dist;
        float n = dsNoise(p * 0.05) * 0.5 + dsNoise(p * 0.21) * 0.3 + dsNoise(p * 0.9) * 0.2;
        float stripe = smoothstep(-0.25, 0.25, sin(p.x * 0.17 + p.y * 0.05));
        vec3 c = mix(uGrassA, uGrassB, clamp(n * 0.8 + 0.22 * stripe - 0.05, 0.0, 1.0));
        float fine = dsNoise(p * vec2(3.6, 1.6)) * (1.0 - smoothstep(40.0, 160.0, dist));
        c *= 0.8 + 0.4 * fine;
        float s = sunny(p);
        float into = pow(max(dot(normalize(vec3(rd.x, 0.0, rd.z) + vec3(1e-4)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(1e-4))), 0.0), 3.0);
        c *= uSkyLight * 0.75 + uSunColor * s * (0.3 + 0.62 * into);
        // daisies
        vec2 g = p * 0.62;
        float h = dsHash12(floor(g));
        vec2 o = fract(g) - 0.5 - 0.3 * vec2(sin(h * 90.0), cos(h * 70.0));
        float dot_ = (1.0 - smoothstep(0.09, 0.16, length(o))) * step(0.8, h) * smoothstep(0.42, 0.62, dsNoise(p * 0.06 + 9.0));
        c = mix(c, vec3(0.95, 0.93, 0.86) * (uSkyLight * 0.8 + uSunColor * s * 0.42), dot_);
        gl_FragColor = vec4(atmoFog(c, vView), 1.0);
      }`));
    put(lawn);

    const look = { rng, light, bark: lin('#4a382a'), dark: lin(P.leaf[0], 0.8), leaf: lin(P.leaf[1], 0.95), tip: lin(P.leaf[2], 1), translucency: 0.62 };
    const greens = { ...look, dark: lin(name === 'dusk' ? '#16302c' : '#28501c', 0.8), leaf: lin(name === 'dusk' ? '#3a6050' : '#6f9a36', 0.95), tip: lin(name === 'dusk' ? '#8a8078' : '#c0cc60') };
    const leafy = (shape, cells, glow, key, amount = 0.008) => foliageMaterial(atmo, { shape, cells, glow: lin(P.sun[0], glow), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.6, key }) });
    const shape = P.blossom ? 'blossom' : 'leaf';
    {
      const q = coarse ? 0.55 : 1;
      const S = Math.sign(sunDir.x) || 1;
      const treeA = leafyTree({ ...look, cards: 1000 * q, cardSize: 0.12, limbs: 7, puffs: 16, puffSize: [0.1, 0.16], crown: { y: 0.58, r: 0.5, h: 0.38 }, fork: 0.2, droop: 0.5, density: 6 });
      const treeB = leafyTree({ ...(P.blossom ? look : greens), cards: 750 * q, cardSize: 0.145, limbs: 6, puffs: 12, puffSize: [0.12, 0.18], crown: { y: 0.54, r: 0.42, h: 0.42 }, fork: 0.16, droop: 0.5, density: 6 });
      const treeC = leafyTree({ ...greens, cards: 150 * q, cardSize: 0.33, limbs: 3, puffs: 7, puffSize: [0.14, 0.2], crown: { y: 0.46, r: 0.46, h: 0.46 }, fork: 0.1, droop: 0.4, density: 5, sides: 4 });
      const tint = () => rng.range(0.86, 1.1);
      // a gap is left where the sun comes in
      put(plant(treeA, leafy(shape, 3, 0.9, 'bub-a'), [{ x: -62 * S, z: -122, k: 82, tint: 1 }, { x: 118 * S, z: -170, k: 92, tint: 0.96, yaw: 0.3 }, { x: -8 * S, z: -238, k: 74, tint: 1, yaw: -0.3 }], flat, { rng }));
      put(plant(treeB, leafy(shape, 3, 0.9, 'bub-b'), [{ x: -130 * S, z: -190, k: 96, tint: 0.92 }, { x: 40 * S, z: -300, k: 70, tint: 1 }, { x: 200 * S, z: -260, k: 100, tint: 0.95 }, { x: -62 * S, z: -290, k: 90, tint: 0.95 }], flat, { rng }));
      const far = [];
      for (let i = 0; i < 34; i++) {
        const x = lerp(-620, 620, (i + rng.range(0.1, 0.9)) / 34);
        const z = -360 - rng.range(0, 160);
        const a = Math.atan2(x, -z) - Math.atan2(sunDir.x, -sunDir.z);
        far.push({ x, z, k: rng.range(85, 135) * (Math.abs(a) < 0.1 ? 0.5 : 1), w: rng.range(1, 1.3), yaw: rng.range(-0.5, 0.5), tint: tint() });
      }
      for (let i = 0; i < 26; i++) {
        const x = lerp(-420, 420, (i + rng.range(0, 1)) / 26);
        far.push({ x, z: -250 - rng.range(0, 50), k: rng.range(38, 56), w: rng.range(1.5, 2), yaw: rng.range(-0.5, 0.5), tint: tint() * 0.85 });
      }
      put(plant(treeC, leafy('leaf', 3, 0.6, 'bub-c'), far, flat, { rng }));
      // behind the eye too: the bubbles see it
      put(plant(treeC, leafy('leaf', 3, 0.4, 'bub-d'), [{ x: -70, z: 120, k: 80 }, { x: 60, z: 150, k: 90 }, { x: 160, z: 60, k: 84 }, { x: -170, z: 30, k: 90 }, { x: 0, z: 190, k: 84 }], flat, { rng }));

      const shrub = leafyShrub({ rng, light, dark: lin(P.shrub[0], 0.8), leaf: lin(P.shrub[1], 0.9), tip: lin(P.bloom[1]), cards: 260 * q, cardSize: 0.15, translucency: 0.6 });
      const hedge = leafyShrub({ ...greens, cards: 220 * q, cardSize: 0.17 });
      const [a, b] = [[], []];
      for (let i = 0; i < 26; i++) {
        const s = (i + rng.range(0, 0.8)) / 26;
        const x = lerp(-150, 170, s);
        const z = -104 + 26 * Math.sin(x * 0.028 + 1) - 0.1 * Math.abs(x) + rng.range(-7, 7);
        (rng.next() < 0.5 ? a : b).push({ x, z, k: rng.range(15, 25), w: rng.range(1, 1.4), yaw: rng.range(-0.6, 0.6), tint: tint() });
      }
      put(plant(shrub, leafy('blossom', 3, 0.7, 'bub-e', 0.01), a, flat, { rng }));
      put(plant(hedge, leafy('leaf', 3, 0.7, 'bub-f', 0.01), b, flat, { rng }));

      // tall flowers in front of the hedge
      const stems = [], heads = [];
      const gust = [0.6, 0.2, 0.1, 0.6];
      for (let i = 0; i < (coarse ? 200 : 380); i++) {
        const x = rng.range(-120, 130);
        const z = -80 + 24 * Math.sin(x * 0.028 + 1) - 0.1 * Math.abs(x) + rng.range(-9, 9);
        const o = { x, y: 0, z, seed: rng.next(), lx: rng.range(-0.15, 0.15), lz: rng.range(-0.1, 0.1), h: rng.range(6, 12.5), w: 0.12 };
        stems.push({ ...o, c: lin(...P.grass[1]) });
        const k = Math.floor(clamp((Math.sin(x * 0.09) * 0.5 + 0.5) * 3 + rng.range(-0.6, 0.6), 0, 2.99));
        heads.push({ ...o, size: rng.range(0.9, 1.7), kind: [1, 0, 3][k], face: [rng.range(-0.4, 0.4), 0.5, 0.8], c: lin(P.bloom[k], 0.8) });
      }
      const common = { atmo, gust, sun: lin(P.sun[0], P.sun[1] * 0.7), sky: lin(...P.sky) };
      const st = createStalks({ ...common, spots: stems, foot: lin(...P.grass[0]), segments: 2 });
      put(st.object);
      addUpdater(st.update);
      put(createBlooms({ ...common, spots: heads }).object);
    }

    // a bough leaning in from the corner, close to the eye
    const branch = bough({ ...look, twigs: 15, cards: coarse ? 380 : 640, cardSize: 0.075, bunch: [0.03, 0.05], density: 6 });
    const front = new THREE.Group();
    works.add(front);
    front.add(plant(branch, leafy(shape, 2, 1.1, 'bub-bough', 0.01), [{ x: -14.5, z: -2.5, y: 19.8, k: 12.5, yaw: -0.25, tx: 0, tz: -0.12 }], flat, { sink: 0 }));

    // lanterns in the trees for the evening
    if (P.lamps) {
      const n = 26;
      const pos = [];
      for (let i = 0; i < n; i++) {
        const s = i / (n - 1);
        const x = lerp(-78, 96, s);
        pos.push(x, 34 - 9 * Math.sin((((s * 4) % 1) + 0.0) * Math.PI) + 2 * Math.sin(i * 2.1), -96 - 10 * Math.sin(i * 0.7));
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      put(new THREE.Points(g, shader('BubbleLamps', /* glsl */ `
        uniform float uPx;
        void main() {
          vec4 mv = viewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(1.6 * uPx / max(-mv.z, 1.0), 3.0, 40.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          if (r > 1.0) discard;
          gl_FragColor = vec4(vec3(5.0, 2.7, 1.0) * (1.0 - 0.5 * r), 1.0);
        }`)));
    }

    // ---- the table, a dish of suds and the wand ---------------------------------------------------------------------------
    const dish = [-7.2, TOP, -2.4];
    const ring = new THREE.Vector3(-3.7, 12.0, -3.4);
    const RING = 1.55;
    const wandUp = new THREE.Vector3(...dish).add(new THREE.Vector3(1.0, 0.45, 0.1)).sub(ring).normalize();
    const ringFace = new THREE.Vector3(0.34, 0.12, 1).normalize();
    {
      const WOOD = 0, ENAMEL = 1, BRASS = 2, SUDS = 3;
      const m = mesher();
      const none = [1, 1, 1];
      for (let i = 0; i < 6; i++) {
        const z = 2.6 - i * 2.25;
        m.at(0, 0, 0);
        const w = 2.17;
        const g = new THREE.BoxGeometry(21, 0.62, w, 1, 1, 1).translate(-11.5 + (i % 2) * 0.12, TOP - 0.31, z);
        m.add(g, none, [WOOD, i * 3.7 + 1, 0, 0]);
      }
      m.add(new THREE.BoxGeometry(19.5, 1.1, 12).translate(-11.5, TOP - 1.2, -3), none, [WOOD, 9, 0.6, 0]);
      for (const [x, z] of [[-2.6, 1.8], [-2.6, -7.6], [-19, -7.6]]) m.add(new THREE.BoxGeometry(1.1, TOP, 1.1).translate(x, TOP / 2 - 0.6, z), none, [WOOD, x, 0.6, 0]);
      m.at(...dish);
      m.lathe([[0, 0.12], [1.4, 0.12], [2.1, 0.3], [2.75, 0.78], [2.98, 1.0], [3.12, 1.06], [3.16, 1.0], [3.02, 0.86], [2.3, 0.2], [1.6, 0.0]], 44, none, (x, y, z) => [ENAMEL, Math.hypot(x, z), y, 0]);
      m.lathe([[0, 0.7], [2.62, 0.7]], 44, none, [SUDS]);
      m.at();
      // the wand: a turned handle, and a ring wound with string so that it holds more
      const foot = ring.clone().addScaledVector(wandUp, RING);
      const end = new THREE.Vector3(...dish).add(new THREE.Vector3(1.0, 0.45, 0.1));
      const P0 = [0, 0.25, 0.5, 0.75, 1].map((s) => foot.clone().lerp(end, s).toArray());
      m.tube(P0, (s) => 0.13 + 0.05 * Math.sin(s * 9) * (s > 0.1 ? 1 : 0), none, [BRASS], 10);
      const X = new THREE.Vector3().crossVectors(wandUp, ringFace).normalize();
      const loop = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * TAU;
        loop.push(ring.clone().addScaledVector(wandUp, Math.cos(a) * RING).addScaledVector(X, Math.sin(a) * RING).toArray());
      }
      m.tube(loop, (s) => 0.125 + 0.028 * Math.sin(s * TAU * 36), none, (s) => [BRASS, s, 1, 0], 8);
      put(new THREE.Mesh(m.geometry(), shader('BubbleTable', /* glsl */ `
        attribute vec4 aInfo;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec4 vInfo;
        varying vec3 vView;
        void main() {
          vWorld = position;
          vN = normal;
          vInfo = aInfo;
          vec4 mv = viewMatrix * vec4(position, 1.0);
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`, FILM + /* glsl */ `
        uniform vec3 uSkyLight;
        uniform vec3 uUnder;
        uniform samplerCube uCube;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec4 vInfo;
        varying vec3 vView;
        float sq2(float x) { return x * x; }
        const vec3 DISH = vec3(${dish.map((q) => q.toFixed(2)).join(', ')});
        void main() {
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          vec3 N = vN / max(length(vN), 1e-4);
          if (dot(N, rd) > 0.0) N = -N;
          float kind = floor(vInfo.x + 0.5);
          float nl = max(dot(N, uSunDir), 0.0);
          vec3 amb = mix(uUnder, uSkyLight, N.y * 0.5 + 0.5);
          vec3 c;
          vec3 R = reflect(rd, N);
          float fr = pow(1.0 - clamp(-dot(rd, N), 0.0, 1.0), 5.0);
          if (kind < 0.5) {
            // old boards, silvered by the weather
            vec2 q = vec2(vWorld.x + vInfo.y * 7.0, vWorld.z + vWorld.y);
            float wob = dsNoise(q * vec2(0.16, 0.9) + vInfo.y) * 2.4;
            float knot = length((q - vec2(floor(q.x / 9.0 + 0.5) * 9.0, vInfo.y)) * vec2(0.4, 1.0));
            float ringy = 0.5 + 0.5 * sin((q.y + wob) * 7.0 + 3.0 * exp(-knot * 1.4) * 4.0);
            float grain = dsNoise(q * vec2(0.9, 17.0)) * 0.6 + dsNoise(q * vec2(2.4, 48.0)) * 0.4;
            vec3 b = mix(vec3(0.17, 0.095, 0.05), vec3(0.52, 0.35, 0.2), clamp(0.2 + 0.45 * ringy + 0.7 * (grain - 0.4), 0.0, 1.0));
            b = mix(b, vec3(0.42, 0.38, 0.33), 0.3 * dsNoise(q * 0.5 + 4.0));
            b *= 0.86 + 0.2 * dsHash12(vec2(vInfo.y, 3.0));
            b *= 1.0 - 0.6 * smoothstep(0.62, 0.8, grain) * dsNoise(q * vec2(0.3, 3.0));
            b *= 1.0 - 0.75 * step(0.3, vInfo.z);
            // shadow of the dish and the wand, long in the low sun
            vec2 sd = -uSunDir.xz / max(uSunDir.y, 0.12);
            float sh = 1.0;
            if (N.y > 0.5) {
              for (int i = 0; i < 4; i++) {
                float k = float(i) / 3.0;
                vec2 at = DISH.xz + sd * k * 1.0;
                sh = min(sh, smoothstep(mix(1.9, 2.95, k) - 0.12, mix(1.9, 2.95, k) + 0.25, length(vWorld.xz - at)));
              }
              amb *= 0.45 + 0.55 * smoothstep(1.5, 3.6, length(vWorld.xz - DISH.xz));
            }
            float leaves = smoothstep(0.42, 0.6, dsNoise(vWorld.xz * vec2(0.5, 0.42) + vec2(uTime * 0.05, 0.0)) * 0.65 + dsNoise(vWorld.xz * 1.3 + vec2(sin(uTime * 0.3) * 0.3, 2.0)) * 0.35);
            float s = sh * mix(0.12, 1.0, leaves);
            c = b * (amb + uSunColor * s * (nl * 1.5 + 0.05));
            // spilt suds: wet patches that mirror the sky
            float wet = N.y > 0.5 ? smoothstep(0.6, 0.66, dsNoise(vWorld.xz * 0.62 + 5.0) * 0.8 + 0.34 * exp(-sq2(length(vWorld.xz - DISH.xz) / 5.0))) : 0.0;
            c *= 1.0 - 0.35 * wet;
            vec3 sky = textureLod(uCube, R, 2.0 - 1.5 * wet).rgb;
            c += min(sky, vec3(9.0)) * (0.02 + 0.5 * fr) * (0.35 + 0.65 * grain + wet * 0.8);
            c += min(sky, vec3(9.0)) * wet * filmColour(260.0 + 500.0 * dsNoise(vWorld.xz * 1.7 + uTime * 0.03), 0.8) * 0.12;
          } else if (kind < 1.5) {
            // white enamel with a blue rim
            vec3 b = mix(vec3(0.82, 0.83, 0.8), vec3(0.05, 0.12, 0.34), smoothstep(2.93, 2.99, vInfo.y));
            float chip = smoothstep(0.76, 0.8, dsNoise(vWorld.xz * 2.2 + vWorld.y * 3.0));
            b = mix(b, vec3(0.09, 0.07, 0.07), chip * smoothstep(2.4, 2.9, vInfo.y));
            float inner = smoothstep(1.0, 0.2, vInfo.z) * step(vInfo.y, 2.9);
            c = b * ((amb * 0.8 + uSkyLight * 0.42 + uSunColor * 0.05) * (1.0 - 0.3 * inner) + uSunColor * nl * 0.7);
            c += min(textureLod(uCube, R, 1.0).rgb, vec3(3.0)) * (0.03 + 0.4 * fr);
          } else if (kind < 2.5) {
            vec3 b = vec3(0.9, 0.6, 0.26);
            if (vInfo.z > 0.5) b *= 0.7 + 0.5 * abs(sin(vInfo.y * 3.14159 * 72.0));
            c = b * (min(textureLod(uCube, R, 2.5).rgb, vec3(14.0)) * 0.85 + amb * 0.2 + uSunColor * nl * 0.25);
          } else {
            // the soap in the dish
            float h = 300.0 + 700.0 * dsFbm(vWorld.xz * 0.9 + vec2(uTime * 0.02, dsNoise(vWorld.xz + uTime * 0.05)));
            c = vec3(0.55, 0.62, 0.62) * (amb + uSunColor * 0.16);
            c += min(textureLod(uCube, R, 0.5).rgb, vec3(12.0)) * (0.05 + 0.6 * fr) + filmColour(h, 0.9) * uSkyLight * 0.22;
          }
          gl_FragColor = vec4(max(c, 0.0), 1.0);
        }`)));
    }

    // ---- grass round the table legs, seen past its edge
    {
      const spots = [];
      const [ga, gb] = [lin(...P.grass[0]), lin(...P.grass[1])];
      for (let i = 0; i < (coarse ? 3000 : 7500); i++) {
        const z = 8 - 72 * Math.pow(rng.next(), 1.3);
        const wide = 21 - z * 0.85;
        spots.push({ x: rng.range(-wide, wide), y: 0, z, seed: rng.next(), lx: rng.range(-0.5, 0.5), lz: rng.range(-0.4, 0.4), h: rng.range(0.7, 1.6), w: 0.05 - z * 0.0012, c: mix3(ga, gb, rng.next()) });
      }
      const g = createStalks({ atmo, spots, foot: lin(P.grass[0][0], 1.5), sun: lin(P.sun[0], P.sun[1] * 0.62), sky: lin(...P.sky), segments: 1, gust: [0.6, 0.2, 0.12, 0.7], facing: 0.7 });
      put(g.object);
      addUpdater(g.update);
    }

    // ---- bubbles ----------------------------------------------------------------------------------------------------------------
    const BUBBLE_FS = (flatFilm) => /* glsl */ `
      uniform samplerCube uCube;
      uniform vec3 uSkyLight;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vUnit;
      varying vec4 vHow;   // seed, radius, age, how far popped
      ${FILM}
      vec3 garden(vec3 d, float blur) { return min(textureLod(uCube, d, blur).rgb, vec3(26.0)); }
      void main() {
        vec3 rd = vWorld - cameraPosition;
        float dist = max(length(rd), 1e-3);
        rd /= dist;
        vec3 N = vN / max(length(vN), 1e-4);
        float nv = -dot(rd, N);
        ${flatFilm ? 'if (nv < 0.0) { N = -N; nv = -nv; }' : 'if (nv < 0.0) discard;'}
        nv = clamp(nv, 0.0, 1.0);
        float cIn = sqrt(max(1.0 - (1.0 - nv * nv) / 1.77, 0.0));
        float edge = pow(1.0 - nv, 2.3);
        float gain = 0.62 + 1.3 * edge;   // more than life, or the colours would hardly show
        float h1 = filmAt(vUnit, vHow.x, uTime, vHow.z);
        vec3 f1 = filmColour(h1, cIn);
        vec3 seen1 = garden(reflect(rd, N), 0.0);
        vec3 c = f1 * gain * (seen1 * 0.85 + uSkyLight * 0.14);
        float a = 0.1 + 0.4 * edge;
        ${flatFilm ? 'c *= 1.25;' : `
        // the far wall, seen through the near one: hollow, so its picture hangs upside down
        vec3 q = normalize(vUnit + rd * 2.0 * nv);
        float h2 = filmAt(q, vHow.x, uTime, vHow.z);
        vec3 f2 = filmColour(h2, cIn);
        vec3 seen2 = garden(reflect(rd, -q), 0.0);
        c += f2 * gain * (seen2 * 0.7 + uSkyLight * 0.08) * (1.0 - 0.35 * f1);
        // looking through the very edge you look along the film: a bright soft rim
        c += (f1 * 0.7 + 0.3) * garden(rd, 4.0) * pow(1.0 - nv, 7.0) * 0.55;
        // it goes like a curtain from one side
        if (vHow.w > 0.0) {
          vec3 at = normalize(vec3(sin(vHow.x * 60.0), 0.8, cos(vHow.x * 47.0)));
          float open = acos(clamp(dot(vUnit, at), -1.0, 1.0)) - vHow.w * 3.4;
          if (open < 0.0) discard;
          c += uSunColor * 0.5 * exp(-open * 9.0);
        }`}
        float rim = smoothstep(0.0, clamp(vHow.y, 0.02, 0.4), nv);
        c *= rim * DIM;
        a *= rim;
        gl_FragColor = vec4(max(c, 0.0), clamp(a, 0.0, 1.0));
      }`;
    const BLEND = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };

    const crowd = (n, wide, high, dim = 1) => {
      const s = new THREE.SphereGeometry(1, wide, high);
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', s.attributes.position);
      g.setIndex(s.index);
      const at = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
      const how = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); // seed, softness of the rim, age, popped
      g.setAttribute('aAt', at);
      g.setAttribute('aHow', how);
      g.instanceCount = n;
      const mesh = put(new THREE.Mesh(g, shader('SoapBubble', /* glsl */ `
        attribute vec4 aAt;
        attribute vec4 aHow;
        uniform float uTime;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vUnit;
        varying vec4 vHow;
        // big bubbles wobble slowly and far, little ones hardly at all
        float shape(vec3 n) {
          float s = aHow.x * 40.0;
          float w = 0.055 * smoothstep(0.25, 1.8, aAt.w);
          float t = uTime * 1.5 / (0.5 + aAt.w * 0.55);
          return 1.0 + w * (sin(t * 1.9 + s) * (1.5 * n.y * n.y - 0.5) + 0.8 * sin(t * 2.4 + s * 1.7) * n.x * n.z * 2.0 + 0.7 * sin(t * 3.1 + s * 0.6) * n.x * n.y * 2.0 + 0.5 * sin(t * 4.3 + s) * (n.x * n.x - n.z * n.z) * n.y * 2.0);
        }
        void main() {
          vec3 n = position;
          vec3 a = normalize(cross(abs(n.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), n));
          vec3 b = cross(n, a);
          float e = 0.05;
          float r = shape(n);
          float da = (shape(normalize(n + a * e)) - r) / e;
          float db = (shape(normalize(n + b * e)) - r) / e;
          vN = normalize(n - a * da - b * db);
          vUnit = n;
          vHow = aHow;
          vec3 w = aAt.xyz + n * r * aAt.w;
          vWorld = w;
          gl_Position = aAt.w > 0.001 ? projectionMatrix * viewMatrix * vec4(w, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
        }`, BUBBLE_FS(false), { ...BLEND, defines: { DIM: dim.toFixed(2) } })), near, 2010);
      return { at, how, mesh };
    };

    // the film in the ring, bellying out as the breeze leans on it
    {
      const g = new THREE.CircleGeometry(1, 56, 0, TAU);
      const rings = 9, seg = 56;
      const pos = [], idx = [];
      for (let j = 0; j <= rings; j++) for (let i = 0; i <= seg; i++) pos.push((j / rings) * Math.cos((i / seg) * TAU), (j / rings) * Math.sin((i / seg) * TAU), 0);
      for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
        const a = j * (seg + 1) + i;
        idx.push(a, a + seg + 1, a + 1, a + 1, a + seg + 1, a + seg + 2);
      }
      g.dispose();
      const f = new THREE.BufferGeometry();
      f.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      f.setIndex(idx);
      const X = new THREE.Vector3().crossVectors(wandUp, ringFace).normalize();
      const Y = wandUp.clone().negate();
      const v = (q) => `vec3(${q.toArray().map((k) => k.toFixed(4)).join(', ')})`;
      put(new THREE.Mesh(f, shader('SoapFilm', /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vUnit;
        varying vec4 vHow;
        void main() {
          vec2 p = position.xy;
          float r2 = dot(p, p);
          float belly = 0.42 + 0.34 * sin(uTime * 0.7) + 0.08 * sin(uTime * 2.3);
          vec3 X = ${v(X)}, Y = ${v(Y)}, Z = ${v(ringFace)};
          float z = belly * (1.0 - r2) + 0.03 * sin(uTime * 5.0 + p.x * 6.0) * (1.0 - r2);
          vec3 w = ${v(ring)} + (X * p.x + Y * p.y + Z * z) * ${RING.toFixed(2)};
          vN = normalize(Z + (X * p.x + Y * p.y) * 2.0 * belly);
          vUnit = vec3(p.x * 0.7, clamp(w.y - ${ring.y.toFixed(2)}, -1.6, 1.6) * 0.6, 0.6);
          vHow = vec4(0.37, 0.02, 0.0, 0.0);
          vWorld = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`, BUBBLE_FS(true), { ...BLEND, side: THREE.DoubleSide, defines: { DIM: '1.00' } })), near, 2005);
    }

    // suds heaped in the dish
    {
      const n = coarse ? 18 : 30;
      const suds = crowd(n, 22, 14, 0.42);
      suds.mesh.renderOrder = 2004;
      for (let i = 0; i < n; i++) {
        const a = i * 2.39996;
        const r = 2.1 * Math.sqrt(i / n);
        const s = rng.range(0.22, 0.62) * (1.15 - 0.3 * (r / 2.1));
        suds.at.setXYZW(i, dish[0] - 0.4 + Math.cos(a) * r, dish[1] + 0.72 + s * rng.range(0.35, 0.7) + (i < 8 ? 0.35 : 0), dish[2] + Math.sin(a) * r * 0.85, s);
        suds.how.setXYZW(i, rng.next(), 0.05, rng.range(0, 0.6), 0);
      }
    }

    // a few great ones that stay, and a stream that drifts off across the garden; some of those burst
    const heroes = [
      { at: [5.6, 12.3, -5.5], r: 3.7, roam: [1.7, 1.0, 1.4], pace: 0.1 },
      { at: [-10.2, 15.0, -10], r: 2.6, roam: [1.6, 0.9, 1.6], pace: 0.12 },
      { at: [1.3, 16.0, -17], r: 2.1, roam: [2.2, 1.0, 2], pace: 0.09 },
      { at: [15.4, 8.6, -12], r: 2.3, roam: [1.6, 1.1, 2], pace: 0.11 },
      { at: [9.4, 5.9, 0.6], r: 0.95, roam: [0.9, 0.8, 0.8], pace: 0.16 },
    ];
    const stream = Array.from({ length: coarse ? 14 : 24 }, (_, i) => {
      const away = rng.next();
      return {
        r: i % 6 === 0 ? rng.range(1.0, 1.5) : rng.range(0.24, 0.8), life: rng.range(22, 40), off: rng.range(0, 200), pops: rng.next() < 0.55,
        to: [lerp(4, 30, away) * (rng.next() < 0.75 ? 1 : -0.8), rng.range(1, 11), lerp(4, -58, away)], wob: rng.range(0.5, 1.4), ph: rng.range(0, TAU),
      };
    });
    // little ones that have stuck together
    const trio = [[0, 0, 0, 0.62], [0.86, 0.2, 0.1, 0.46], [0.3, 0.8, -0.1, 0.4], [-0.62, 0.56, 0.1, 0.3]];
    const count = heroes.length + stream.length + trio.length;
    const bubbles = crowd(count, coarse ? 32 : 44, coarse ? 20 : 28);
    const list = Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0, r: 0, seed: 0, soft: 0, age: 0, pop: 0, d: 0 }));
    const seeds = list.map(() => rng.next());
    addUpdater((t) => {
      let k = 0;
      const add = (x, y, z, r, age, pop) => {
        const o = list[k];
        const d = Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z);
        // out of the sharp zone the rim goes soft
        const blur = Math.abs(d - 19) / 19;
        Object.assign(o, { x, y, z, r, seed: seeds[k], soft: 0.05 + clamp((blur * blur * 0.3) / Math.max(r, 0.2), 0, 0.35), age, pop, d });
        k++;
      };
      for (const h of heroes) {
        const a = t * h.pace + h.r * 7;
        add(h.at[0] + h.roam[0] * Math.sin(a), h.at[1] + h.roam[1] * Math.sin(a * 1.37 + 1), h.at[2] + h.roam[2] * Math.cos(a * 0.8), h.r, 0.5 + 0.4 * Math.sin(a * 0.7), 0);
      }
      stream.forEach((b, i) => {
        const s = (t + b.off) % b.life;
        const f = s / b.life;
        const end = b.pops ? b.life - 2.4 : b.life;
        const grow = smoothstep(0, 1.6, s);
        const e = f * (0.55 + 0.45 * f);
        const x = ring.x + 0.8 + b.to[0] * e + Math.sin(t * 0.5 + b.ph) * b.wob * f * 1.6;
        const y = ring.y + b.to[1] * f + Math.sin(t * 0.7 + b.ph * 2) * b.wob * 0.6 * smoothstep(0, 0.2, f) - 1.2 * Math.sin(f * 3.1) * (1 - b.to[1] / 11);
        const z = ring.z + 1.2 + b.to[2] * e;
        const popped = b.pops ? (s - end) / 0.16 : 0;
        const fade = b.pops ? 1 : 1 - smoothstep(0.93, 1, f);
        add(x, y, z, popped > 1 ? 0 : b.r * grow * fade, 0.2 + f, Math.max(popped, 0));
        if (i < 24) {
          const born = b.pops ? s - end : -1;
          if (born <= 0) u.uAges.value[i] = -1;
          else {
            if (u.uAges.value[i] < 0) u.uPops.value[i].set(x, y, z, b.r);
            u.uAges.value[i] = born;
          }
        }
      });
      const a = t * 0.13;
      const [cx, cy, cz] = [2.6 + 2.4 * Math.sin(a), 8.2 + 0.9 * Math.sin(a * 1.6 + 2), 1.0 + 1.2 * Math.cos(a)];
      const [co, si] = [Math.cos(t * 0.2), Math.sin(t * 0.2)];
      for (const [x, y, z, r] of trio) add(cx + x * co - z * si, cy + y, cz + x * si + z * co, r, 0.5, 0);
      list.sort((p, q) => q.d - p.d);
      list.forEach((o, i) => {
        bubbles.at.setXYZW(i, o.x, o.y, o.z, o.r);
        bubbles.how.setXYZW(i, o.seed, o.soft, o.age, o.pop);
      });
      bubbles.at.needsUpdate = true;
      bubbles.how.needsUpdate = true;
    });

    // the mist a burst bubble leaves
    {
      const n = coarse ? 26 : 46;
      const total = stream.length * n;
      const pos = new Float32Array(total * 3), who = new Float32Array(total * 2);
      for (let i = 0; i < total; i++) {
        const y = rng.range(-1, 1), a = rng.range(0, TAU), r = Math.sqrt(1 - y * y);
        pos.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
        who.set([Math.floor(i / n), rng.next()], i * 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aWho', new THREE.BufferAttribute(who, 2));
      put(new THREE.Points(g, shader('BubbleMist', /* glsl */ `
        attribute vec2 aWho;
        uniform vec4 uPops[24];
        uniform float uAges[24];
        uniform float uPx;
        varying float vA;
        varying float vS;
        void main() {
          int i = int(aWho.x + 0.5);
          float t = uAges[i];
          vec4 b = uPops[i];
          float go = 1.0 - exp(-max(t, 0.0) * 5.0);
          vec3 w = b.xyz + position * b.w * (1.0 + go * (0.35 + 0.5 * aWho.y)) + vec3(0.1, -1.6 * t * t * (0.4 + aWho.y), 0.0);
          vec4 mv = viewMatrix * vec4(w, 1.0);
          float size = (0.012 + 0.03 * aWho.y * aWho.y) * 2.0 * uPx / max(-mv.z, 0.6);
          vA = (1.0 - smoothstep(0.5, 2.1, t)) * min(size * 0.7, 1.0);
          vS = aWho.y;
          gl_PointSize = clamp(size, 1.5, 12.0);
          gl_Position = t > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
        }`, /* glsl */ `
        uniform vec3 uSkyLight;
        varying float vA;
        varying float vS;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          vec3 tint = 0.6 + 0.4 * cos(6.283 * (vec3(0.0, 0.33, 0.67) + vS * 2.0));
          gl_FragColor = vec4((uSunColor * 0.5 * tint + uSkyLight * 0.5) * vA * smoothstep(1.0, 0.3, r), 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false })), near, 2012);
    }
    addUpdater((t, cam, height) => (u.uPx.value = height / (2 * Math.tan((cam.fov * Math.PI) / 360))));

    return {
      post: P.post,
      update: () => lens.hide(),
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const a = Math.sin(t * 0.043);
        const b = Math.sin(t * 0.059 + 0.8);
        pos.set(lerp(0.6, -0.4, tall) + lerp(2.2, 1.4, tall) * a, 11.9 + 0.7 * b, lerp(15.5, 25, tall) + 1.0 * Math.cos(t * 0.037));
        look.set(lerp(0.4, -0.2, tall) + 0.4 * a, lerp(11.5, 11.8, tall), -6);
      },
    };
  },
};
