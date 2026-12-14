import { createOcean } from '../ocean.js';
import { buildTerrain } from '../terrain.js';
import { DEG, fbm2, heading, lin, sunDirection } from '../util.js';

const PALETTES = [
  {
    // classic amber sunset
    zenith: '#1e2f66', horizon: '#ff9d5c', ground: '#140f1c', sun: '#ffb56b',
    cloudLit: ['#ffb38a', 1.3], cloudShade: '#4a3560', deep: '#03101c', scatter: '#1b4f5a',
  },
  {
    // rose and violet dusk
    zenith: '#272560', horizon: '#ff8a7a', ground: '#160f22', sun: '#ff9f78',
    cloudLit: ['#ffa3a0', 1.2], cloudShade: '#4c2f66', deep: '#060f22', scatter: '#24445e',
  },
  {
    // pale gold, sun a little higher
    zenith: '#1f4277', horizon: '#ffc985', ground: '#141820', sun: '#ffd49a',
    cloudLit: ['#fff0d6', 1.2], cloudShade: '#5d5876', deep: '#04172a', scatter: '#1d6070',
  },
];

export default {
  id: 'golden-sea',
  title: 'Golden Sea',
  subtitle: 'The sun sinking into open water',
  swatch: ['#ffb46e', '#2c3570'],
  seed: 3,

  build({ scene, atmo, rng, noise }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    const sunAz = look + rng.range(-12, 12);
    const sunEl = P === PALETTES[2] ? rng.range(6, 10) : rng.range(2.2, 5.5);
    const sunDir = sunDirection(sunAz, sunEl);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.42,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.1, 7, 70, 0.75],
      horizonGlow: 0.9,
      fog: { density: 0.0007, falloff: 0.004, base: 0, tint: [P.horizon, 0.15] },
      clouds: {
        cover: rng.range(0.32, 0.55),
        scale: rng.range(0.8, 1.2),
        lit: P.cloudLit,
        shade: P.cloudShade,
        opacity: 0.95,
        height: 0.22,
        wind: [0.004, 0.0012],
      },
    });

    const wind = (look + rng.range(-40, 40)) * DEG - Math.PI / 2;
    const ocean = createOcean(atmo, {
      deep: P.deep,
      scatter: P.scatter,
      windAngle: wind,
      waves: [
        [wind, 0.1, 62],
        [wind + 0.45, 0.09, 37],
        [wind - 0.55, 0.08, 23],
        [wind + 0.95, 0.07, 14],
        [wind - 1.15, 0.06, 9],
      ],
      specPower: 1400,
      specStrength: 1.2,
      detail: 1.0,
    });
    scene.add(ocean.mesh);

    // A few far islands to give the horizon something to hold on to.
    const islands = Math.floor(rng.range(1, 4));
    for (let i = 0; i < islands; i++) {
      const side = i % 2 === 0 ? rng.sign() : -1;
      const az = sunAz + side * rng.range(12, 40);
      const dist = rng.range(1500, 2800);
      const dir = heading(az);
      const cx = dir.x * dist;
      const cz = dir.z * dist;
      const R = rng.range(140, 340);
      const H = rng.range(50, 170);
      const ox = rng.range(0, 100);
      const island = buildTerrain({
        atmo,
        size: R * 2.6,
        segments: 90,
        center: [cx, cz],
        height: (x, z) => {
          const dx = (x - cx) / R;
          const dz = (z - cz) / (R * 0.75);
          const r = Math.hypot(dx, dz) + fbm2(noise, x / 160 + ox, z / 160, 3) * 0.25;
          const shape = Math.max(0, 1 - r);
          return Math.pow(shape, 1.3) * H * (0.75 + 0.5 * (fbm2(noise, x / 90 + ox, z / 90, 4) + 1) * 0.5) - 4;
        },
        albedo: () => lin('#3a3b32'),
        sunDir,
        sun: lin(P.sun, 1.6),
        sky: lin(P.zenith, 0.9),
        ground: lin(P.ground, 0.4),
        rim: lin(P.horizon, 0.5),
      });
      scene.add(island.mesh);
    }

    const fwd = heading(look);
    const side = heading(look + 90);
    return {
      post: {
        exposure: 0.85,
        bloom: [0.6, 0.55, 0.85],
        godRays: { strength: 0.35, threshold: 2.0, tint: '#ffd2a0' },
        vignette: 0.38,
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.021) * 30;
        const along = Math.sin(t * 0.013) * 40;
        pos.set(side.x * sway + fwd.x * along, 5.2 + Math.sin(t * 0.37) * 0.25, side.z * sway + fwd.z * along);
        const aim = heading(look + Math.sin(t * 0.017) * 7);
        target.set(pos.x + aim.x * 100, pos.y + 3.2, pos.z + aim.z * 100);
      },
    };
  },
};
