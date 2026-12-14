import { buildTerrain } from '../terrain.js';
import { pineGeometry, scatterTrees } from '../trees.js';
import { createParticles } from '../particles.js';
import { fbm2, heading, lin, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { zenith: '#45699c', horizon: '#f5cf9e', ground: '#2b3a36', sun: '#ffd49c', fogTint: '#e6e2d6', leafDark: '#18301f', leafLight: '#3c5f3c' },
  { zenith: '#5a6fa8', horizon: '#f8c2a2', ground: '#2f3440', sun: '#ffc6a0', fogTint: '#ece0dc', leafDark: '#1a2d24', leafLight: '#3d5a45' },
  { zenith: '#3f6a86', horizon: '#e8dcb0', ground: '#28362f', sun: '#fff0c2', fogTint: '#e4ece4', leafDark: '#142a1c', leafLight: '#36603a' },
];

export default {
  id: 'misty-pines',
  title: 'Misty Pines',
  subtitle: 'Dawn light through a sleeping forest',
  swatch: ['#f3d2a2', '#2f4a3c'],
  seed: 11,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    const sunDir = sunDirection(look + rng.range(-16, 16), rng.range(6, 10));
    const ox = rng.range(0, 1000);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.0, 6, 45, 0.9],
      horizonGlow: 1.1,
      fog: { density: 0.0045, falloff: 0.022, base: 0, tint: [P.fogTint, 0.12], noise: [0.55, 0.006, 3, 1.2] },
      clouds: { cover: rng.range(0.1, 0.3), scale: 1.1, lit: ['#fff3e0', 1.2], shade: '#8f96a8', opacity: 0.8, height: 0.3 },
    });

    const height = (x, z) => {
      const ridge = 44 * Math.exp(-Math.pow((z - 240) / 130, 2));
      const far = 150 * smoothstep(120, 1150, -z) * (0.65 + 0.35 * fbm2(noise, x / 900 + ox, z / 900, 3));
      const rolling = fbm2(noise, x / 520 + ox, z / 520, 4) * 55 * (0.3 + 0.7 * smoothstep(0, 700, -z));
      const fine = fbm2(noise, x / 140 + ox, z / 140 + 9, 3) * 9;
      return ridge + far + rolling + fine;
    };

    const light = { sunDir, sun: lin(P.sun, 2.3), sky: lin(P.zenith, 0.85), ground: lin(P.ground, 0.35) };
    const terrain = buildTerrain({
      atmo,
      size: 3200,
      segments: 300,
      center: [0, -450],
      height,
      albedo: (x, z, h, nx, ny) => {
        const moss = noise.noise(x / 60, z / 60) * 0.5 + 0.5;
        const grass = [0.035 + moss * 0.02, 0.06 + moss * 0.03, 0.03];
        const rock = [0.08, 0.075, 0.07];
        const t = smoothstep(0.72, 0.85, ny);
        return [rock[0] + (grass[0] - rock[0]) * t, rock[1] + (grass[1] - rock[1]) * t, rock[2] + (grass[2] - rock[2]) * t];
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 8,
    });
    scene.add(terrain.mesh);

    const pine = pineGeometry({
      rng,
      leafDark: lin(P.leafDark),
      leafLight: lin(P.leafLight),
      trunk: lin('#2e2219'),
      light: { ...light, sun: lin(P.sun, 1.1), sky: lin(P.zenith, 0.5) },
      layers: 7,
      slim: 0.85,
    });
    const camZ = 250;
    const trees = scatterTrees({
      atmo,
      geometry: pine,
      count: 7000,
      rng,
      area: [-1450, 1450, -1900, 650],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (Math.abs(z - camZ) < 32 && Math.abs(x) < 300) return false; // keep the lookout clear
        const [, ny] = terrain.normalAt(x, z);
        if (ny < 0.8) return false;
        // clumps and meadows
        return noise.noise(x / 180 + ox, z / 180) > -0.35;
      },
      minScale: 15,
      maxScale: 30,
      shade: (x, z) => 0.45 + 0.55 * terrain.shadowAt(x, z),
    });
    scene.add(trees);

    const dust = createParticles({
      rng,
      count: 900,
      box: [140, 50, 140],
      color: ['#ffe2b8', 2.2],
      size: 0.22,
      velocity: [0.15, 0.05, 0.1],
      sway: 1.2,
      twinkle: 0.6,
    });
    scene.add(dust.object);
    addUpdater(dust.update);

    return {
      post: {
        exposure: 0.8,
        bloom: [0.3, 0.5, 1.5],
        godRays: { strength: 0.6, threshold: 1.8, tint: '#ffdcab' },
        vignette: 0.4,
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.011) * 160;
        const z = camZ + Math.sin(t * 0.007) * 8;
        pos.set(x, terrain.heightAt(x, z) + 9, z);
        const aim = heading(look + Math.sin(t * 0.016) * 8);
        target.set(pos.x * 0.4 + aim.x * 900, pos.y - 2, pos.z + aim.z * 900);
      },
    };
  },
};
