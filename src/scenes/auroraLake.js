import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry, scatterTrees } from '../trees.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { low: ['#38ff9e', 1.7], high: ['#b45cff', 1.1], zenith: '#02050f', horizon: '#0a1c2c', haze: '#0c2230' },
  { low: ['#46ffcf', 1.6], high: ['#ff5cae', 0.9], zenith: '#03060f', horizon: '#101a2e', haze: '#101c30' },
  { low: ['#8bff5a', 1.5], high: ['#5ca8ff', 1.0], zenith: '#020710', horizon: '#081c24', haze: '#0a2028' },
];

const LakeShader = {
  name: 'Lake',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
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
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 rip = vec2(dsNoise(p * 0.05 + vec2(uTime * 0.12, 0.0)) - 0.5, dsNoise(p * 0.05 + vec2(4.0, uTime * 0.1)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.21 - uTime * 0.25) - 0.5, dsNoise(p * 0.21 + 7.0 + uTime * 0.2) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.02 * exp(-dist / 1800.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.02 + 0.98 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.55, 0.95, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'aurora-lake',
  title: 'Aurora Lake',
  subtitle: 'Northern lights over still water',
  swatch: ['#3dffa0', '#1a1440'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    const moonDir = sunDirection(look + rng.sign() * rng.range(120, 160), rng.range(22, 35));
    const ox = rng.range(0, 1000);
    const lake = { x: 0, z: -700 };

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: '#04070b',
      skyCurve: 0.6,
      sunDir: moonDir,
      sunColor: ['#9db4ff', 0.25],
      glow: [0.25, 20, 60, 0.9],
      horizonGlow: 0.1,
      fog: { density: 0.0007, falloff: 0.003, base: 0, tint: [P.haze, 0.6] },
      clouds: { cover: 0 },
      stars: 1,
      milkyWay: 1,
      milkyAxis: new THREE.Vector3(rng.range(-0.6, 0.6), 0.35, rng.range(0.3, 0.9)),
      aurora: { strength: rng.range(1.3, 1.7), low: P.low, high: P.high, distance: rng.range(4.5, 6) },
    });

    const height = (x, z) => {
      const d = Math.hypot(x - lake.x, (z - lake.z) * 1.2);
      const rim = smoothstep(650, 1900, d);
      const massif = fbm2(noise, x / 2600 + ox, z / 2600 + 3, 3) * 0.5 + 0.5;
      const peaks = Math.pow(massif, 1.3) * (0.5 + 0.5 * ridged2(noise, x / 1300 + ox, z / 1300, 5)) * 900;
      const shore = fbm2(noise, x / 160 + ox, z / 160, 3) * 14;
      return -26 + rim * (peaks + 110) + shore + 34 * smoothstep(380, 640, d);
    };

    const auroraGlow = new THREE.Color(P.low[0]).multiplyScalar(0.05);
    const light = {
      sunDir: moonDir,
      sun: lin('#a8bcff', 0.32),
      sky: [0.035 + auroraGlow.r, 0.05 + auroraGlow.g, 0.08 + auroraGlow.b],
      ground: lin('#05080c', 0.5),
    };
    const terrain = buildTerrain({
      atmo,
      size: 6000,
      segments: 360,
      center: [0, -1400],
      height,
      albedo: (x, z, h, nx, ny) => {
        const s = smoothstep(0.62, 0.78, ny + noise.noise(x / 80, z / 80) * 0.08) * smoothstep(60, 220, h);
        return [0.04 + 0.45 * s, 0.045 + 0.48 * s, 0.05 + 0.56 * s];
      },
      sunDir: moonDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 10,
      aoStrength: 0.006,
    });
    scene.add(terrain.mesh);

    const pine = pineGeometry({
      rng,
      leafDark: lin('#0c1712'),
      leafLight: lin('#1c2d22'),
      trunk: lin('#140e0a'),
      snow: lin('#9eb0c8'),
      light,
      layers: 7,
      slim: 0.75,
    });
    const camPos0 = { x: 0, z: lake.z + 470 / 1.2 };
    const trees = scatterTrees({
      atmo,
      geometry: pine,
      count: 4000,
      rng,
      area: [-1600, 1600, -2000, 700],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (Math.hypot(x - camPos0.x, z - camPos0.z) < 30) return false;
        const h = terrain.heightAt(x, z);
        if (h < 3 || h > 380) return false;
        const [, ny] = terrain.normalAt(x, z);
        return ny > 0.8 && noise.noise(x / 150 + ox, z / 150) > -0.3;
      },
      minScale: 10,
      maxScale: 24,
    });
    scene.add(trees);

    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(4200, 4200), {
      shader: LakeShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(0.004, 0.008, 0.012);
    water.rotation.x = -Math.PI / 2;
    water.position.set(lake.x, 0, lake.z);
    scene.add(water);

    return {
      post: {
        exposure: 1.15,
        bloom: [0.85, 0.7, 0.55],
        vignette: 0.45,
      },
      cameraAt(t, pos, target) {
        const x = camPos0.x + Math.sin(t * 0.01) * 22;
        const z = camPos0.z + Math.sin(t * 0.007) * 5;
        pos.set(x, Math.max(terrain.heightAt(x, z), 0) + 5, z);
        const aim = heading(look + Math.sin(t * 0.014) * 12);
        target.set(pos.x + aim.x * 1000, pos.y + 170, pos.z + aim.z * 1000);
      },
    };
  },
};
