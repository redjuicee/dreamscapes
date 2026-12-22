import * as THREE from 'three';
import { buildTerrain } from '../terrain.js';
import { addTreeRim, firGeometry, pineGeometry, scatterTrees } from '../trees.js';
import { createParticles } from '../particles.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { zenith: '#1d3a78', horizon: '#f6b39c', ground: '#1a2030', sun: '#ff9f76', sky: '#8aa2d6', haze: '#a3b6dd' },
  { zenith: '#25356f', horizon: '#f2a7b5', ground: '#1c1d2e', sun: '#ff8f86', sky: '#9399d0', haze: '#b0b2dc' },
  { zenith: '#1a4a86', horizon: '#ffd2a1', ground: '#1a2430', sun: '#ffbe82', sky: '#86a6d8', haze: '#a9c3e2' },
];

// Per-pixel life for the snow near the camera: wind-carved ripples and drifts that catch the low
// sun on one side and fall into cool shadow on the other, plus the odd glint of a crystal. The
// baked terrain colour already holds the large-scale light; this only modulates it.
function addSnowDetail(mesh, windAngle) {
  const material = mesh.material;
  const base = material.onBeforeCompile;
  const uWindDir = { value: new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle)) };
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uWindDir = uWindDir;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSnowWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSnowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        /* glsl */ `varying vec3 vSnowWorld;
        uniform vec2 uWindDir;
        // long, low ridges along the wind, on top of broad soft drifts
        float snowRelief(vec2 p) {
          vec2 q = vec2(dot(p, uWindDir), dot(p, vec2(-uWindDir.y, uWindDir.x)));
          return dsNoise(q * vec2(0.04, 0.3)) * 0.7 + dsNoise(q * vec2(0.1, 0.75) + 3.7) * 0.25 + dsNoise(p * 0.012) * 3.0;
        }
        void main() {`,
      )
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          float dist = length(vAtmoView);
          float snow = smoothstep(0.03, 0.12, dot(gl_FragColor.rgb, vec3(0.3333)));
          float k = snow * (1.0 - smoothstep(200.0, 1100.0, dist));
          // cracks and gullies on the bare rock of the peaks
          float crag = dsNoise3(vSnowWorld * vec3(0.02, 0.006, 0.02)) * 0.6 + dsNoise3(vSnowWorld * vec3(0.07, 0.022, 0.07)) * 0.4;
          gl_FragColor.rgb *= mix(0.5 + 1.0 * crag, 0.86 + 0.28 * crag, snow);
          if (k > 0.0) {
            vec2 p = vSnowWorld.xz;
            float h0 = snowRelief(p);
            vec2 g = vec2(snowRelief(p + vec2(0.5, 0.0)) - h0, snowRelief(p + vec2(0.0, 0.5)) - h0) / 0.5;
            vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
            float tilt = clamp(dot(n, uSunDir) - uSunDir.y, -0.5, 0.5);
            vec3 shade = tilt > 0.0 ? mix(vec3(1.0), 0.6 + uSunColor, tilt) : mix(vec3(1.0), vec3(0.62, 0.72, 1.0), -tilt * 1.4);
            gl_FragColor.rgb *= mix(vec3(1.0), shade, k);
            // crystals: a few cells glint, each only from some viewpoints, so they twinkle as you drift
            vec2 cell = floor(p * 2.5);
            float seed = dsHash12(cell);
            vec3 v = normalize(cameraPosition - vSnowWorld);
            float facet = fract(seed * 173.0 + dot(v, vec3(41.0, 23.0, 37.0)));
            float glint = step(0.985, seed) * smoothstep(0.92, 1.0, facet) * (1.0 - smoothstep(60.0, 240.0, dist));
            gl_FragColor.rgb += uSunColor * glint * 2.5 * k;
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-snow';
  return mesh;
}

export default {
  id: 'alpenglow',
  title: 'Alpenglow',
  subtitle: 'First light on the snowy peaks',
  swatch: ['#ffb0a0', '#24407a'],
  seed: 5,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-12, 12);
    const sunDir = sunDirection(look + rng.sign() * rng.range(55, 80), rng.range(4, 9));
    const ox = rng.range(0, 1000);
    const camZ = 600;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.38,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.9, 8, 50, 0.7],
      horizonGlow: 0.7,
      fog: { density: 0.0001, falloff: 0.0008, base: 0, tint: [P.haze, 0.35] },
      clouds: { cover: rng.range(0.05, 0.25), scale: 0.7, lit: ['#ffd8c8', 1.4], shade: '#7c7fa8', opacity: 0.85, height: 0.35 },
    });

    // A snowy shoulder for the camera, a valley, then a wall of peaks a few kilometres off.
    const height = (x, z) => {
      const zf = camZ - z;
      const range = smoothstep(2200, 5200, zf);
      const flank = smoothstep(900, 2600, Math.abs(x)) * smoothstep(-400, 1500, zf);
      const massif = fbm2(noise, x / 3600 + ox, z / 3600 + 5, 3) * 0.5 + 0.5;
      const r = ridged2(noise, x / 1900 + ox, z / 1900, 5);
      const peaks = Math.pow(massif, 1.4) * (0.55 + 0.45 * r) * (2300 * range + 900 * flank);
      const tall = peaks > 1300 ? 1300 + (peaks - 1300) * 0.35 : peaks; // no lone needles
      const shoulder = 140 * Math.exp(-Math.pow(zf / 700, 2)) * (0.8 + 0.2 * Math.cos(x / 400));
      const rolling = fbm2(noise, x / 650 + ox, z / 650 - 3, 4) * 45;
      return tall + shoulder + rolling + 150 * range + 120 * flank;
    };

    const snow = [0.82, 0.86, 0.93];
    const rock = [0.075, 0.068, 0.065];
    const light = { sunDir, sun: lin(P.sun, 4.2), sky: lin(P.sky, 0.55), ground: lin(P.ground, 0.3) };
    const terrain = buildTerrain({
      atmo,
      size: 9000,
      segments: 420,
      center: [0, -2600],
      height,
      erode: { passes: 70, talus: 1.75 },
      albedo: (x, z, h, nx, ny, nz, shadow) => {
        const j = noise.noise(x / 70, z / 70) * 0.06 + noise.noise(x / 300, z / 300) * 0.05;
        const s = smoothstep(0.58, 0.7, ny + j + Math.min(h / 4000, 0.06));
        // the glow itself: the higher the snow, the redder the first light that reaches it
        const g = smoothstep(450, 1250, h) * shadow * smoothstep(0, 0.35, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
        const k = [1 + 0.35 * g, 1 - 0.16 * g, 1 - 0.3 * g];
        return [0, 1, 2].map((i) => (rock[i] + (snow[i] - rock[i]) * s) * k[i]);
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 14,
      shadowReach: 0.35,
      aoStrength: 0.004,
      aoRadius: 4,
    });
    scene.add(addSnowDetail(terrain.mesh, rng.range(0, Math.PI)));

    // Snow-laden firs: a full eight-tier tree near the camera, a four-tier cut further off where
    // the extra tiers would be smaller than a pixel. Both catch a rim of the low sun.
    const pine = (layers, segments, frost = 1) =>
      pineGeometry({
        rng,
        leafDark: lin('#17301f'),
        leafLight: lin('#3b5f42'),
        trunk: lin('#2a2019'),
        snow: lin('#e8eefa', frost), // far woods read darker than the snow they stand on
        light: { ...light, sun: lin(P.sun, 2.0), sky: lin(P.sky, 0.75) },
        layers,
        segments,
        slim: 0.78,
      });
    const treeSpot = (x, z) => {
      if (Math.hypot(x, z - camZ) < 60) return false;
      const h = terrain.heightAt(x, z);
      if (h > 420) return false;
      const [, ny] = terrain.normalAt(x, z);
      if (ny < 0.86) return false;
      return noise.noise(x / 220 + ox, z / 220) > 0.08 && noise.noise(x / 60, z / 60 + ox) > -0.45; // woods, not a sprinkle
    };
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const rim = lin(P.sun, 1.4);
    const closeBy = (x, z) => Math.hypot(Math.max(Math.abs(x) - 50, 0), z - camZ) < 300;
    const fir = firGeometry({
      rng,
      leafDark: lin('#1a3626'),
      leafLight: lin('#40684a'),
      trunk: lin('#2a2019'),
      snow: lin('#e8eefa'),
      light: { ...light, sun: lin(P.sun, 2.0), sky: lin(P.sky, 0.75) },
      slim: 1.0,
    });
    const firs = scatterTrees({ atmo, geometry: fir, count: 260, rng, area: [-350, 350, camZ - 300, camZ + 20], heightAt: terrain.heightAt, accept: (x, z) => closeBy(x, z) && noise.noise(x / 70 + ox, z / 70) > -0.05 && Math.hypot(x, z - camZ) > 60, minScale: 10, maxScale: 24, shade });
    scene.add(addTreeRim(firs, rim));
    const near = scatterTrees({
      atmo,
      geometry: pine(7, 7),
      count: 1300,
      rng,
      area: [-800, 800, -100, 600],
      heightAt: terrain.heightAt,
      accept: (x, z) => !closeBy(x, z) && treeSpot(x, z),
      minScale: 11,
      maxScale: 22,
      shade,
    });
    scene.add(addTreeRim(near, rim));
    const far = scatterTrees({
      atmo,
      geometry: pine(4, 5, 0.45),
      count: 3600,
      rng,
      area: [-1600, 1600, -1400, 1300],
      heightAt: terrain.heightAt,
      accept: (x, z) => (Math.abs(x) > 800 || z < -100) && treeSpot(x, z),
      minScale: 12,
      maxScale: 24,
      shade,
    });
    scene.add(addTreeRim(far, rim, 0.2));

    if (rng.next() < 0.55) {
      const flakes = createParticles({
        rng,
        count: 2200,
        box: [110, 70, 110],
        color: ['#f4f7ff', 1.3],
        size: 0.16,
        velocity: [0.8, -2.4, 0.4],
        sway: 0.9,
        additive: false,
        opacity: 0.85,
      });
      // Fade flakes out over the first few metres instead of the first two, so none drifts past
      // the lens as a big soft blob.
      const flakeMat = flakes.object.material;
      flakeMat.vertexShader = flakeMat.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(3.0, 8.0, dist)');
      scene.add(flakes.object);
      addUpdater(flakes.update);
    }

    return {
      post: {
        exposure: 0.78,
        bloom: [0.25, 0.45, 1.8],
        vignette: 0.38,
        grade: { contrast: 1.1, saturation: 1.12, lift: '#0a1030', gain: '#fffaf6' },
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.009) * 50;
        const z = camZ - Math.sin(t * 0.006) * 30;
        pos.set(x, terrain.heightAt(x, z) + 24, z);
        const aim = heading(look + Math.sin(t * 0.012) * 14);
        target.set(pos.x + aim.x * 1500, pos.y + 40, pos.z + aim.z * 1500);
      },
    };
  },
};
