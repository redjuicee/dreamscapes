import { createOcean } from '../ocean.js';
import { buildTerrain } from '../terrain.js';
import { DEG, fbm2, heading, lin, sunDirection } from '../util.js';

const PALETTES = [
  {
    // classic amber sunset
    zenith: '#13205a', horizon: '#f5762c', ground: '#0c0a16', sun: '#ffb062',
    cloudLit: ['#ff9a5a', 1.25], cloudShade: '#3a2752', deep: '#020b17', scatter: '#16485a',
    exposure: 0.8, glitter: 0.9,
    grade: { saturation: 1.15, lift: '#0a0c26', gain: '#fff4e6' },
  },
  {
    // rose and violet dusk
    zenith: '#1b1f5c', horizon: '#f76c5a', ground: '#120c1e', sun: '#ff9670',
    cloudLit: ['#ff8a96', 1.2], cloudShade: '#3b2258', deep: '#050a1f', scatter: '#223c60',
    exposure: 0.8, glitter: 0.9,
    grade: { saturation: 1.04, lift: '#100a28', gain: '#fff0ea' },
  },
  {
    // pale gold, sun a little higher
    zenith: '#10367c', horizon: '#ff9d40', ground: '#0e141e', sun: '#ffd08a',
    cloudLit: ['#ffbf86', 0.95], cloudShade: '#3a3f6e', deep: '#031428', scatter: '#195c6e',
    exposure: 0.7, glitter: 0.55,
    grade: { saturation: 1.2, lift: '#06102a', gain: '#fff8ea' },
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
      // a tight halo rather than a wide veil, so the sky keeps its colour right up to the sun
      glow: [0.45, 16, 70, 0.75],
      horizonGlow: 0.45,
      fog: { density: 0.00035, falloff: 0.004, base: 0, tint: [P.horizon, 0.1] },
      clouds: {
        cover: rng.range(0.3, 0.46),
        scale: rng.range(1.3, 1.8),
        lit: P.cloudLit,
        shade: P.cloudShade,
        opacity: 0.92,
        height: 0.12,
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
      specStrength: P.glitter,
      reflectivity: 0.8,
      facetLift: 0.14,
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
        exposure: P.exposure,
        bloom: [0.3, 0.35, 2.4],
        godRays: { strength: 0.2, threshold: 5.0, tint: '#ffd2a0' },
        vignette: 0.42,
        grade: { contrast: 1.12, ...P.grade },
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.021) * 30;
        const along = Math.sin(t * 0.013) * 40;
        pos.set(side.x * sway + fwd.x * along, 5.2 + Math.sin(t * 0.37) * 0.25, side.z * sway + fwd.z * along);
        const aim = heading(look + Math.sin(t * 0.017) * 7);
        // look a touch upwards, so the horizon sits just below the middle and the lit sky leads
        target.set(pos.x + aim.x * 100, pos.y + 6.5, pos.z + aim.z * 100);
      },
    };
  },
};
