import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { scatterTrees } from '../trees.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

// A ringed gas giant hanging over the horizon of an airless moon, with a nebula behind it.
// The planet, its rings and the nebula are worked out per pixel in one sky shader (ray against
// sphere and ring plane), so they never clip and always sort correctly against each other.

const PALETTES = [
  {
    // honey and cream, like a warm Saturn
    bands: ['#d9b27c', '#f3dfb6', '#a8734a', '#8f9bb0'], ring: ['#d8c2a0', '#9c8670'], rim: '#9fc4ff',
    neb: ['#6a2c8c', '#1f6f8c'], soil: '#8d8680', shine: '#e8c79a', moon: '#cfd6e0',
  },
  {
    // ice giant: teal and pale blue
    bands: ['#7fc3c9', '#cdeef0', '#4f8fa6', '#3d5d8c'], ring: ['#c9d6e2', '#7c8aa6'], rim: '#a6f0ff',
    neb: ['#8c2c6a', '#2c3f9c'], soil: '#82868c', shine: '#9fd8e0', moon: '#e8d8c8',
  },
  {
    // dusky rose and violet
    bands: ['#c98a8a', '#f0d2c4', '#7c5476', '#4a4a7c'], ring: ['#e6c6c0', '#8a6a80'], rim: '#ffc0d8',
    neb: ['#2c6a8c', '#8c4a2c'], soil: '#8a8482', shine: '#e8b0b8', moon: '#d0dcff',
  },
];

function spaceSky(atmo, opts) {
  const P = opts.palette;
  const uniforms = {
    ...atmo.uniforms,
    uPlanetDir: { value: opts.planetDir },
    uPlanetR: { value: opts.planetR },
    uPole: { value: opts.pole },
    uE1: { value: opts.e1 },
    uE2: { value: opts.e2 },
    uStorm: { value: opts.storm },
    uRing: { value: new THREE.Vector2(...opts.ring) },
    uBandA: { value: new THREE.Color(P.bands[0]) },
    uBandB: { value: new THREE.Color(P.bands[1]) },
    uBandC: { value: new THREE.Color(P.bands[2]) },
    uBandD: { value: new THREE.Color(P.bands[3]) },
    uRingA: { value: new THREE.Color(P.ring[0]) },
    uRingB: { value: new THREE.Color(P.ring[1]) },
    uRimCol: { value: new THREE.Color(P.rim) },
    uNebA: { value: new THREE.Color(P.neb[0]) },
    uNebB: { value: new THREE.Color(P.neb[1]) },
    uNebAxis: { value: opts.nebAxis },
    uNeb: { value: opts.nebula },
    uSeed: { value: opts.seed },
    uSunGain: { value: 1.7 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'SpaceSky',
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      /* glsl */ `
      uniform vec3 uPlanetDir;
      uniform float uPlanetR;
      uniform vec3 uPole;
      uniform vec3 uE1;
      uniform vec3 uE2;
      uniform vec3 uStorm;
      uniform vec2 uRing;
      uniform vec3 uBandA;
      uniform vec3 uBandB;
      uniform vec3 uBandC;
      uniform vec3 uBandD;
      uniform vec3 uRingA;
      uniform vec3 uRingB;
      uniform vec3 uRimCol;
      uniform vec3 uNebA;
      uniform vec3 uNebB;
      uniform vec3 uNebAxis;
      uniform float uNeb;
      uniform float uSeed;
      uniform float uSunGain;
      varying vec3 vDir;

      vec3 nebula(vec3 rd) {
        float band = exp(-pow(dot(rd, uNebAxis), 2.0) * 2.5);
        vec3 p = rd * 2.2 + uSeed;
        float n = dsFbm3(p);
        float n2 = dsFbm3(p * 2.3 + 7.0);
        float dust = smoothstep(0.42, 0.68, dsFbm3(p * 4.1 - 3.0));
        float glow = smoothstep(0.32, 0.78, n) * band;
        vec3 c = mix(uNebA, uNebB, smoothstep(0.3, 0.7, n2));
        c += vec3(1.0, 0.85, 0.8) * smoothstep(0.62, 0.9, n) * 0.25; // hot bright knots
        return c * glow * glow * uNeb * (1.0 - 0.75 * dust);
      }

      // How much of the ring there is at a distance (in planet radii) from the centre.
      float ringDensity(float rr) {
        float x = (rr - uRing.x) / (uRing.y - uRing.x);
        if (x <= 0.0 || x >= 1.0) return 0.0;
        float d = 0.6 + 0.22 * sin(x * 190.0 + uSeed) + 0.18 * sin(x * 67.0 + 1.3 * uSeed);
        d *= 0.55 + 0.45 * dsNoise(vec2(x * 140.0, uSeed));
        d *= mix(0.25, 1.0, smoothstep(0.1, 0.22, x));                  // faint inner ring
        d *= 1.0 - 0.94 * smoothstep(0.012, 0.0, abs(x - 0.66) - 0.02); // the big gap
        d *= 1.0 - 0.75 * smoothstep(0.004, 0.0, abs(x - 0.89) - 0.004);// a thin gap
        d *= smoothstep(0.0, 0.03, x) * smoothstep(1.0, 0.95, x);
        return clamp(d, 0.0, 1.0);
      }

      vec3 planetAlbedo(vec3 N) {
        float a = uTime * 0.004;
        vec3 l = vec3(dot(N, uE1), dot(N, uPole), dot(N, uE2));
        l.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * l.xz;  // slow spin
        float lat = l.y;
        float w = dsFbm3(vec3(l.x * 3.0, lat * 9.0, l.z * 3.0) + uSeed) - 0.5;
        float w2 = dsNoise3(vec3(l.x * 7.0, lat * 46.0, l.z * 7.0)) - 0.5;
        float v = lat * 7.5 + w * 0.8 + w2 * 0.22;
        float b1 = 0.5 + 0.5 * sin(v * 3.14159);
        float b2 = 0.5 + 0.5 * sin(v * 7.3 + 1.7);
        vec3 c = mix(uBandA, uBandB, smoothstep(0.15, 0.85, b1));
        c = mix(c, uBandC, smoothstep(0.55, 0.95, b2) * 0.55);
        c = mix(c, uBandD, smoothstep(0.7, 0.98, abs(lat)) * 0.75);
        // One great oval storm, swirled.
        vec3 sd = l - uStorm;
        float st = exp(-(sd.x * sd.x + sd.z * sd.z) * 40.0 - sd.y * sd.y * 260.0);
        c = mix(c, mix(uBandC, uBandB, 0.35) * 1.1, st * 0.85);
        return c * (0.92 + 0.16 * w2);
      }

      vec3 shadePlanet(vec3 rd, vec3 P, vec3 N) {
        vec3 alb = planetAlbedo(N);
        float ndl = dot(N, uSunDir);
        float day = smoothstep(-0.05, 0.35, ndl);
        float sh = 1.0;
        float dn = dot(uSunDir, uPole);
        if (abs(dn) > 1e-3) {
          float t = dot(uPlanetDir - P, uPole) / dn;
          if (t > 0.0) {
            vec3 Q = P + uSunDir * t;
            sh = 1.0 - 0.85 * ringDensity(length(Q - uPlanetDir) / uPlanetR);
          }
        }
        float mu = max(dot(N, -rd), 0.0);
        vec3 col = alb * uSunColor * uSunGain * day * sh * (0.5 + 0.5 * pow(mu, 0.35));
        col += alb * uRingA * 0.035 * (1.0 - day); // ringshine on the night side
        col += uRimCol * pow(1.0 - mu, 3.0) * smoothstep(-0.2, 0.4, ndl) * 1.3;
        return col;
      }

      void main() {
        vec3 rd = normalize(vDir);
        vec3 col = atmoSky(rd, 1.0) + nebula(rd);

        float r = uPlanetR;
        float b = dot(rd, uPlanetDir);
        float dc = sqrt(max(1.0 - b * b, 0.0)); // sine of the angle to the planet centre
        float tp = 1e9;
        if (b > 0.0) {
          float aa = max(fwidth(dc), 1e-5);
          float cover = smoothstep(r + aa, r - aa, dc);
          vec3 m = normalize(rd * b - uPlanetDir + 1e-6);
          float lit = smoothstep(-0.3, 0.5, dot(m, uSunDir));
          col += uRimCol * exp(-max(dc - r, 0.0) / (r * 0.03)) * lit * 0.5 * (1.0 - cover);
          if (cover > 0.0) {
            float disc = max(b * b - (1.0 - r * r), 0.0);
            tp = b - sqrt(disc);
            vec3 P = rd * tp;
            vec3 N = normalize(P - uPlanetDir);
            col = mix(col, shadePlanet(rd, P, N), cover);
          }
        }

        float dn = dot(rd, uPole);
        if (abs(dn) > 1e-5) {
          float tr = dot(uPlanetDir, uPole) / dn;
          if (tr > 0.0 && tr < tp) {
            vec3 Q = rd * tr;
            float rr = length(Q - uPlanetDir) / r;
            float den = ringDensity(rr);
            if (den > 0.0) {
              float x = (rr - uRing.x) / (uRing.y - uRing.x);
              vec3 rc = mix(uRingA, uRingB, dsNoise(vec2(x * 45.0, 3.0 + uSeed)));
              float sunSide = dot(uSunDir, uPole);
              float camSide = -dot(uPlanetDir, uPole);
              float face = sunSide * camSide > 0.0 ? 1.0 : 0.3 * (1.0 - 0.6 * den);
              vec3 rcol = rc * uSunColor * uSunGain * (0.3 + 0.7 * abs(sunSide)) * face;
              vec3 oc = Q - uPlanetDir;
              float pb = dot(oc, uSunDir);
              float pc = dot(oc, oc) - r * r;
              if (pb < 0.0 && pb * pb - pc > 0.0) rcol *= 0.05; // in the planet's shadow
              col = mix(col, rcol, den * 0.92);
            }
          }
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999; // straight after the default sky, so it covers it
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.45);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// A lumpy boulder with its light baked in, resting on y = 0 (a little sunk).
function boulderGeometry({ rng, noise, albedo, light }) {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  const o = rng.range(0, 100);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const k = 1 + 0.28 * noise.noise3d(x * 1.3 + o, y * 1.3, z * 1.3) + 0.1 * noise.noise3d(x * 3.5, y * 3.5 + o, z * 3.5);
    p.setXYZ(i, x * k, y * k * 0.62 + 0.3, z * k);
  }
  g.computeVertexNormals();
  const n = g.attributes.normal;
  const col = new Float32Array(p.count * 3);
  const L = light.sunDir;
  for (let i = 0; i < p.count; i++) {
    const ndl = Math.max(0, n.getX(i) * L.x + n.getY(i) * L.y + n.getZ(i) * L.z);
    const up = n.getY(i) * 0.5 + 0.5;
    const v = 0.85 + 0.3 * noise.noise3d(p.getX(i) * 2 + o, p.getY(i) * 2, p.getZ(i) * 2);
    for (let k = 0; k < 3; k++) col[i * 3 + k] = albedo[k] * v * (light.sun[k] * ndl + light.sky[k] * up + light.ground[k] * (1 - up));
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return mergeGeometries([g]);
}

export default {
  id: 'ringed-giant',
  title: 'Ringed Giant',
  subtitle: 'A gas giant rising over a silent moon',
  swatch: ['#e6c08a', '#120f2a'],
  seed: 13,

  build({ scene, atmo, rng, noise }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-12, 12);
    const planetAz = look + rng.range(-10, 10);
    const planetDir = sunDirection(planetAz, rng.range(7, 13));
    const ang = rng.range(9, 13) * (Math.PI / 180);
    const sunSide = rng.sign();
    const sunDir = sunDirection(planetAz + sunSide * rng.range(70, 110), rng.range(7, 14));

    // Ring plane: open by 12-28 degrees towards us, rolled a little.
    const toCam = planetDir.clone().negate();
    const upPerp = new THREE.Vector3(0, 1, 0).addScaledVector(planetDir, -planetDir.y).normalize();
    const open = rng.range(12, 28) * (Math.PI / 180);
    const pole = upPerp.clone().multiplyScalar(Math.cos(open)).addScaledVector(toCam, Math.sin(open)).normalize();
    pole.applyAxisAngle(planetDir, rng.sign() * rng.range(8, 28) * (Math.PI / 180));
    const e1 = new THREE.Vector3().crossVectors(pole, toCam).normalize();
    const e2 = new THREE.Vector3().crossVectors(e1, pole).normalize();
    const storm = new THREE.Vector3(rng.range(-0.6, 0.6), rng.range(-0.45, -0.2), 0);
    storm.z = Math.sqrt(Math.max(0, 1 - storm.x * storm.x - storm.y * storm.y));

    const moonDir = sunDirection(planetAz - sunSide * rng.range(30, 55), rng.range(22, 38));
    atmo.set({
      zenith: '#000003',
      horizon: '#03040b',
      ground: '#000000',
      skyCurve: 1,
      sunDir,
      sunColor: ['#fff4e6', 1],
      glow: [0.12, 40, 90, 0.6],
      horizonGlow: 0,
      fog: { density: 0.000025, falloff: 0.0004, base: 0, tint: ['#000000', 0.6] },
      clouds: { cover: 0 },
      stars: 1.5,
      milkyWay: 1.3,
      milkyAxis: new THREE.Vector3(rng.range(-0.5, 0.5), rng.range(0.2, 0.6), rng.range(0.4, 0.9)),
      aurora: { strength: 0 },
      moon: { dir: moonDir, color: [P.moon, 1.4], sizeDeg: rng.range(0.7, 1.1), phase: rng.range(0.3, 0.8) },
    });

    scene.add(
      spaceSky(atmo, {
        palette: P,
        planetDir,
        planetR: Math.sin(ang),
        pole,
        e1,
        e2,
        storm,
        ring: [rng.range(1.25, 1.4), rng.range(2.1, 2.4)],
        nebAxis: new THREE.Vector3(rng.range(-1, 1), rng.range(0.3, 1), rng.range(-1, 1)).normalize(),
        nebula: rng.range(0.35, 0.6),
        seed: rng.range(0, 50),
      }),
    );

    // --- The moon's surface: craters of every size, a big basin ahead, a curved horizon.
    const fwd = heading(look);
    const ox = rng.range(0, 1000);
    // We stand on the rim of a great basin and look across it.
    const basinR = rng.range(850, 1050);
    const basin = { x: fwd.x * basinR * 0.97, z: fwd.z * basinR * 0.97, R: basinR };
    const craters = [];
    for (let i = 0; i < 520; i++) {
      const R = Math.min(380, 9 * Math.pow(1 - rng.next() * 0.995, -0.75));
      const x = rng.range(-4200, 4200);
      const z = rng.range(-4200, 4200);
      if (Math.hypot(x, z) < R * 1.1 + 40) continue; // keep the lookout itself intact
      craters.push({ x, z, R, D: R * rng.range(0.16, 0.24), rim: R * rng.range(0.04, 0.07), age: rng.range(0.35, 1), rays: R > 25 && rng.next() < 0.12 });
    }
    craters.push({ ...basin, D: basin.R * 0.11, rim: basin.R * 0.05, age: 1, peak: true, rays: false });
    const crater = (c, x, z) => {
      const dx = x - c.x;
      const dz = z - c.z;
      if (Math.abs(dx) > c.R * 3 || Math.abs(dz) > c.R * 3) return 0;
      const q = Math.hypot(dx, dz) / c.R;
      let h = q < 1 ? c.D * (q * q - 1) + c.rim * q * q * q * q : c.rim * Math.exp(-(q - 1) * 3.2);
      if (c.peak && q < 0.22) h += c.D * 0.9 * Math.pow(1 - q / 0.22, 2);
      return h * c.age;
    };
    // Bucket craters on a coarse grid so each height sample only visits its neighbours.
    const CELL = 300;
    const buckets = new Map();
    const key = (i, j) => i * 100003 + j;
    for (const c of craters) {
      const r = c.R * 3;
      for (let i = Math.floor((c.x - r) / CELL); i <= Math.floor((c.x + r) / CELL); i++)
        for (let j = Math.floor((c.z - r) / CELL); j <= Math.floor((c.z + r) / CELL); j++) {
          const k = key(i, j);
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push(c);
        }
    }
    const height = (x, z) => {
      const d = Math.hypot(x, z);
      let h = fbm2(noise, x / 900 + ox, z / 900, 5) * 45 + fbm2(noise, x / 90 - ox, z / 90, 3) * 3;
      // Far ranges on the skyline.
      h += Math.pow(ridged2(noise, x / 2200 + ox, z / 2200, 5), 2) * 520 * smoothstep(1700, 2800, d) * (1 - smoothstep(3600, 4300, d));
      for (const c of buckets.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []) h += crater(c, x, z);
      // Curvature of a small world, so the horizon falls away.
      return h - (d * d) / (2 * 60000);
    };
    const albedoBase = lin(P.soil, 0.34);
    const young = craters.filter((c) => c.rays);
    const light = {
      sunDir,
      sun: lin('#fff4e6', 4.2),
      sky: lin(P.shine, 0.03), // giant-shine: the planet lights the dark side faintly
      ground: [0.002, 0.002, 0.0025],
    };
    const terrain = buildTerrain({
      atmo,
      size: 9000,
      segments: 460,
      center: [0, 0],
      height,
      albedo: (x, z, h, nx, ny) => {
        const mare = smoothstep(-0.1, 0.35, fbm2(noise, x / 1600 + 50, z / 1600, 3)); // darker plains
        let k = 1 - 0.35 * mare + noise.noise(x / 25, z / 25) * 0.05;
        for (const c of young) {
          const dx = x - c.x;
          const dz = z - c.z;
          const q = Math.hypot(dx, dz) / c.R;
          if (q > 7) continue;
          const a = Math.atan2(dz, dx);
          const streak = Math.pow(Math.max(0, noise.noise(Math.cos(a) * 3 + c.x, Math.sin(a) * 3 + c.z)), 2);
          k += (q < 1.4 ? 0.45 : streak * 0.8) * Math.exp(-Math.max(0, q - 1) * 0.5);
        }
        k += (1 - ny) * 0.25; // fresh steep walls are brighter
        return [albedoBase[0] * k, albedoBase[1] * k, albedoBase[2] * k];
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 45,
      shadowReach: 0.25,
      aoStrength: 0.01,
      aoRadius: 3,
    });
    scene.add(terrain.mesh);

    // Boulders, thickest near the lookout.
    const variants = [0, 1, 2].map(() => boulderGeometry({ rng, noise, albedo: lin(P.soil, 0.36), light }));
    variants.forEach((geo, i) => {
      scene.add(
        scatterTrees({
          atmo,
          geometry: geo,
          count: 260,
          rng,
          area: [-700, 700, -700, 700],
          heightAt: terrain.heightAt,
          accept: (x, z, r) => {
            const d = Math.hypot(x, z);
            if (d < 14) return false;
            return r.next() < Math.exp(-d / 220) + 0.08 * (noise.noise(x / 40 + i, z / 40) > 0.4 ? 1 : 0);
          },
          minScale: 0.6 + i * 0.5,
          maxScale: 3 + i * 2.5,
          shade: (x, z) => 0.25 + 0.75 * terrain.shadowAt(x, z),
        }),
      );
    });

    const side = heading(look + 90);
    let smoothY = null;
    return {
      post: {
        exposure: 0.95,
        bloom: [0.5, 0.55, 1.1],
        vignette: 0.42,
      },
      cameraAt(t, pos, target) {
        const s = Math.sin(t * 0.008) * 45;
        const a = Math.sin(t * 0.0055) * 25;
        const x = side.x * s + fwd.x * a;
        const z = side.z * s + fwd.z * a;
        const y = terrain.heightAt(x, z) + 9;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, Math.max(smoothY, y - 2), z);
        const aim = heading(planetAz + Math.sin(t * 0.009) * 8);
        target.set(pos.x + aim.x * 1000, pos.y + 1000 * Math.tan((planetDir.y > 0.2 ? 9 : 6) * (Math.PI / 180)), pos.z + aim.z * 1000);
      },
    };
  },
};
