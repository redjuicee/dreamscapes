import * as THREE from 'three';
import { withAtmosphere } from '../atmosphere.js';
import { createBirds } from '../birds.js';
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

// A small gaff-rigged boat, about nine metres long, heading along +x. Its sails are thin enough for
// the low sun to glow through them.
function sailboat(atmo, P) {
  const pos = [];
  const col = [];
  const tri = (a, b, c, ca, cb = ca, cc = ca) => {
    pos.push(...a, ...b, ...c);
    col.push(...ca, ...cb, ...cc);
  };
  const dark = lin(P.zenith, 0.12);
  const deck = lin('#5a3826', 0.35);
  const strake = lin(P.sun, 0.5); // the painted line along the hull catches the light
  const glow = lin(P.sun, 0.95);
  const dim = lin(P.horizon, 0.42);
  // hull: a loft of ten sections between bow and stern
  const half = (k) => 1.25 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(k * 2 - 0.86) / 1.16, 2.4)), 0.7);
  const sheer = (k) => 0.75 + 0.5 * Math.pow(k * 2 - 0.9, 2);
  for (let i = 0; i < 10; i++) {
    const [k0, k1] = [i / 10, (i + 1) / 10];
    const [x0, x1] = [k0 * 9 - 4.5, k1 * 9 - 4.5];
    for (const s of [-1, 1]) {
      const a = [x0, sheer(k0), s * half(k0)];
      const b = [x1, sheer(k1), s * half(k1)];
      const c = [x0, -0.5, s * half(k0) * 0.35];
      const d = [x1, -0.5, s * half(k1) * 0.35];
      tri(a, b, c, dark);
      tri(b, d, c, dark);
      const rail = (x, k) => [x, sheer(k) - 0.02, s * (half(k) + 0.012)];
      const under = (x, k) => [x, sheer(k) - 0.16, s * (half(k) * 0.96 + 0.012)];
      tri(rail(x0, k0), rail(x1, k1), under(x0, k0), strake);
      tri(rail(x1, k1), under(x1, k1), under(x0, k0), strake);
      tri(a, b, [x0, sheer(k0) - 0.05, 0], deck);
      tri(b, [x1, sheer(k1) - 0.05, 0], [x0, sheer(k0) - 0.05, 0], deck);
    }
  }
  const spar = (a, b, w) => {
    tri([a[0] - w, a[1], a[2]], [a[0] + w, a[1], a[2]], b, dark);
    tri([a[0], a[1], a[2] - w], [a[0], a[1], a[2] + w], b, dark);
  };
  spar([0.7, 0.8, 0], [0.7, 11.2, 0], 0.11);
  spar([0.7, 1.7, 0.1], [-4.6, 2.0, 0.9], 0.08);
  spar([4.0, 1.0, 0], [6.4, 1.6, 0], 0.09);
  // sails: curved sheets, brighter in the middle where the sun comes straight through
  const sail = (A, B, C, D, belly) => {
    const N = 7;
    const at = (u, v) => {
      const p = [0, 1, 2].map((k) => (A[k] * (1 - u) + B[k] * u) * (1 - v) + (D[k] * (1 - u) + C[k] * u) * v);
      p[2] += belly * Math.sin(u * Math.PI) * Math.sin((0.15 + v * 0.85) * Math.PI);
      return p;
    };
    const shade = (u, v) => {
      const m = 0.55 + 0.45 * Math.sin(u * Math.PI) * (1 - v * 0.4);
      const seam = Math.abs((v * 6) % 1 - 0.5) > 0.46 ? 0.82 : 1;
      return [0, 1, 2].map((k) => (dim[k] + (glow[k] - dim[k]) * m) * seam);
    };
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N * 2; j++) {
        const [u0, u1, v0, v1] = [i / N, (i + 1) / N, j / (N * 2), (j + 1) / (N * 2)];
        tri(at(u0, v0), at(u1, v0), at(u1, v1), shade(u0, v0), shade(u1, v0), shade(u1, v1));
        tri(at(u0, v0), at(u1, v1), at(u0, v1), shade(u0, v0), shade(u1, v1), shade(u0, v1));
      }
    }
  };
  sail([0.55, 1.9, 0.1], [-4.5, 2.1, 0.9], [-2.6, 10.3, 0.7], [0.6, 7.9, 0.1], 0.75);
  sail([1.1, 2.0, 0.05], [6.2, 1.7, 0.05], [0.8, 10.4, 0.02], [0.78, 10.4, 0], 0.55);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.Mesh(g, withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo));
}

export default {
  id: 'golden-sea',
  title: 'Golden Sea',
  subtitle: 'The sun sinking into open water',
  swatch: ['#ffb46e', '#2c3570'],
  seed: 3,

  build({ scene, atmo, rng, noise, addUpdater }) {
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
      foam: 0.5,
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

    // One small boat running home beside the sun's path, and a few gulls.
    const boat = sailboat(atmo, P);
    scene.add(boat);
    const boatSide = rng.sign();
    const boatDir = heading(sunAz + boatSide * rng.range(7, 11));
    const boatDist = rng.range(125, 150);
    const course = rng.sign();
    boat.rotation.order = 'YXZ';
    addUpdater((t) => {
      const run = Math.sin(t * 0.006) * 60 * course; // out and back along a long, lazy tack
      boat.position.set(boatDir.x * boatDist + side.x * run, 0.35 + Math.sin(t * 0.62) * 0.4, boatDir.z * boatDist + side.z * run);
      boat.rotation.set(0.1 * course + Math.sin(t * 0.55 + 1) * 0.045, -look * DEG + (course > 0 ? 0 : Math.PI), Math.sin(t * 0.71) * 0.05);
    });
    scene.add(createBirds(atmo, { rng, count: 9, center: [boatDir.x * boatDist * 0.8, boatDir.z * boatDist * 0.8], radius: [16, 46], height: [12, 34], span: [1.5, 2.1], speed: [5, 8], color: lin(P.zenith, 0.12), beat: 0.4 }));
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
