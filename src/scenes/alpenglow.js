import { buildTerrain } from '../terrain.js';
import { pineGeometry, scatterTrees } from '../trees.js';
import { createParticles } from '../particles.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { zenith: '#1d3a78', horizon: '#f6b39c', ground: '#1a2030', sun: '#ff9f76', sky: '#6a8ad6', haze: '#a3b6dd' },
  { zenith: '#25356f', horizon: '#f2a7b5', ground: '#1c1d2e', sun: '#ff8f86', sky: '#7686d2', haze: '#b0b2dc' },
  { zenith: '#1a4a86', horizon: '#ffd2a1', ground: '#1a2430', sun: '#ffbe82', sky: '#6898d8', haze: '#a9c3e2' },
];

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
      skyCurve: 0.5,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.9, 8, 50, 0.7],
      horizonGlow: 0.7,
      fog: { density: 0.00032, falloff: 0.0011, base: 0, tint: [P.haze, 0.35] },
      clouds: { cover: rng.range(0.05, 0.25), scale: 0.7, lit: ['#ffd8c8', 1.4], shade: '#7c7fa8', opacity: 0.85, height: 0.35 },
    });

    const height = (x, z) => {
      const d = Math.hypot(x * 0.8, z - camZ);
      const mask = smoothstep(250, 2000, d);
      const r = ridged2(noise, x / 1500 + ox, z / 1500, 7);
      const peaks = Math.pow(r, 1.7) * 2300 * mask;
      const rolling = fbm2(noise, x / 650 + ox, z / 650 - 3, 4) * 80;
      return peaks + rolling + 260 * mask;
    };

    const snow = [0.82, 0.86, 0.93];
    const rock = [0.075, 0.068, 0.065];
    const light = { sunDir, sun: lin(P.sun, 3.4), sky: lin(P.sky, 0.95), ground: lin(P.ground, 0.4) };
    const terrain = buildTerrain({
      atmo,
      size: 9000,
      segments: 420,
      center: [0, -2600],
      height,
      albedo: (x, z, h, nx, ny) => {
        const j = noise.noise(x / 70, z / 70) * 0.06 + noise.noise(x / 300, z / 300) * 0.05;
        const s = smoothstep(0.58, 0.7, ny + j + Math.min(h / 4000, 0.06));
        return [rock[0] + (snow[0] - rock[0]) * s, rock[1] + (snow[1] - rock[1]) * s, rock[2] + (snow[2] - rock[2]) * s];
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
    scene.add(terrain.mesh);

    const pine = pineGeometry({
      rng,
      leafDark: lin('#142419'),
      leafLight: lin('#2c4632'),
      trunk: lin('#2a2019'),
      snow: lin('#dfe6f2'),
      light,
      layers: 6,
      slim: 0.8,
    });
    const trees = scatterTrees({
      atmo,
      geometry: pine,
      count: 4500,
      rng,
      area: [-1400, 1400, -900, 1300],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (Math.hypot(x, z - camZ) < 60) return false;
        const h = terrain.heightAt(x, z);
        if (h > 520) return false;
        const [, ny] = terrain.normalAt(x, z);
        if (ny < 0.86) return false;
        return noise.noise(x / 220 + ox, z / 220) > -0.1;
      },
      minScale: 9,
      maxScale: 20,
      shade: (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z),
    });
    scene.add(trees);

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
      scene.add(flakes.object);
      addUpdater(flakes.update);
    }

    return {
      post: {
        exposure: 0.9,
        bloom: [0.35, 0.5, 1.1],
        vignette: 0.36,
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.009) * 50;
        const z = camZ - Math.sin(t * 0.006) * 30;
        pos.set(x, terrain.heightAt(x, z) + 30, z);
        const aim = heading(look + Math.sin(t * 0.012) * 14);
        target.set(pos.x + aim.x * 1500, pos.y + 150, pos.z + aim.z * 1500);
      },
    };
  },
};
