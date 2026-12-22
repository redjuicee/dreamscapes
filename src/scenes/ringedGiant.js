import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { ROCK_DETAIL, boulder, withSurface } from '../flora.js';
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
    uMilky: { value: opts.milkyAxis },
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
      uniform vec3 uMilky;
      varying vec3 vDir;

      // Stars as pixel-wide points (pix = a pixel's angular size), so bloom only gives the
      // brightest a small halo instead of turning every star into a soft blob.
      vec3 starLayer(vec3 rd, float scale, float threshold, float gain, float pix) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < threshold) return vec3(0.0);
        vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
        float b = (h - threshold) / (1.0 - threshold);
        float r = pix * 0.4;
        float s = exp(-dot(d, d) / (r * r));
        vec3 tint = mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.86, 0.7), dsHash13(id + 7.7));
        return tint * s * gain * (0.08 + 2.8 * b * b * b);
      }

      vec3 starfield(vec3 rd) {
        float pix = max(length(fwidth(rd)), 1e-4);
        float across = dot(rd, uMilky);
        float band = exp(-across * across * 12.0);
        vec3 col = starLayer(rd, 90.0, 0.955, 1.0, pix);
        col += starLayer(rd, 210.0, 0.96 - band * 0.06, 0.6, pix);
        col += starLayer(rd, 420.0, 0.96 - band * 0.15, 0.4, pix) * band;
        float n = dsFbm3(rd * 4.5);
        float lanes = smoothstep(0.38, 0.62, dsFbm3(rd * 10.0 + 4.0));
        vec3 glow = mix(vec3(0.16, 0.2, 0.42), vec3(0.75, 0.62, 0.5), smoothstep(0.45, 0.8, n));
        col += glow * band * (0.1 + n * n * 1.1) * (0.25 + 0.75 * lanes) * 0.3;
        return col * smoothstep(-0.01, 0.04, rd.y);
      }

      vec3 nebula(vec3 rd) {
        float band = exp(-dot(rd, uNebAxis) * dot(rd, uNebAxis) * 2.5);
        vec3 p = rd * 2.2 + uSeed;
        float n = dsFbm3(p);
        float n2 = dsFbm3(p * 2.3 + 7.0);
        float dust = smoothstep(0.42, 0.68, dsFbm3(p * 4.1 - 3.0));
        float glow = smoothstep(0.32, 0.78, n) * band;
        vec3 c = mix(uNebA, uNebB, smoothstep(0.3, 0.7, n2));
        c += vec3(1.0, 0.85, 0.8) * smoothstep(0.62, 0.9, n) * 0.25; // hot bright knots
        return c * glow * glow * uNeb * (1.0 - 0.75 * dust);
      }

      // How much of the ring there is at a distance (in planet radii) from the centre. fine = 0
      // leaves out the finest ringlets, for the shadow on the planet where they would only alias.
      float ringDensity(float rr, float fine) {
        float x = (rr - uRing.x) / (uRing.y - uRing.x);
        if (x <= 0.0 || x >= 1.0) return 0.0;
        float d = 0.6 + 0.22 * fine * sin(x * 190.0 + uSeed) + 0.18 * sin(x * 67.0 + 1.3 * uSeed);
        d *= mix(0.78, 0.55 + 0.45 * dsNoise(vec2(x * 140.0, uSeed)), fine);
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
        // eddies curl along the seams between the bands, where neighbouring winds shear past each other
        float shear = abs(cos(lat * 7.5 * 3.14159));
        vec3 sp = vec3(l.x * 9.0, lat * 30.0, l.z * 9.0) + uSeed;
        float curl = dsNoise3(sp + 1.6 * vec3(dsNoise3(sp * 0.7 + 3.0), dsNoise3(sp * 0.7 + 17.0), 0.0)) - 0.5;
        float v = lat * 7.5 + w * 0.8 + w2 * 0.22 + curl * 0.42 * shear;
        float b1 = 0.5 + 0.5 * sin(v * 3.14159);
        float b2 = 0.5 + 0.5 * sin(v * 7.3 + 1.7);
        vec3 c = mix(uBandA, uBandB, smoothstep(0.15, 0.85, b1));
        c = mix(c, uBandC, smoothstep(0.55, 0.95, b2) * 0.55);
        c = mix(c, uBandD, smoothstep(0.7, 0.98, abs(lat)) * 0.75);
        // One great oval storm, swirled.
        vec3 sd = l - uStorm;
        float st = exp(-(sd.x * sd.x + sd.z * sd.z) * 40.0 - sd.y * sd.y * 260.0);
        float eye = exp(-(sd.x * sd.x + sd.z * sd.z) * 160.0 - sd.y * sd.y * 1000.0);
        c = mix(c, mix(uBandC, uBandB, 0.35 + 0.5 * sin(st * 13.0) * st) * 1.1, st * 0.85);
        c = mix(c, uBandB, eye * 0.5);
        return c * (0.92 + 0.16 * w2 + 0.22 * curl);
      }

      vec3 shadePlanet(vec3 rd, vec3 P, vec3 N) {
        vec3 alb = planetAlbedo(N);
        float ndl = dot(N, uSunDir);
        float day = smoothstep(-0.05, 0.35, ndl);
        float sh = 1.0;
        float dn = dot(uSunDir, uPole);
        if (abs(dn) > 1e-3) {
          float t = dot(uPlanetDir - P, uPole) / dn;
          float rs = length(P + uSunDir * t - uPlanetDir) / uPlanetR;
          // With the sun low over the rings their shadow is stretched thin; where its detail is
          // finer than a pixel, use the ring's average density instead of letting it alias.
          float w = fwidth(rs);
          float avg = 0.5 * smoothstep(uRing.x - w, uRing.x + w, rs) * (1.0 - smoothstep(uRing.y - w, uRing.y + w, rs));
          float den = mix(ringDensity(rs, 0.0), avg, smoothstep(0.01, 0.05, w / (uRing.y - uRing.x)));
          if (t > 0.0) sh = 1.0 - 0.85 * den;
        }
        float mu = clamp(dot(N, -rd), 0.0, 1.0);
        vec3 col = alb * uSunColor * uSunGain * day * sh * (0.5 + 0.5 * pow(mu, 0.35));
        col += alb * uRingA * 0.035 * (1.0 - day); // ringshine on the night side
        col += uRimCol * pow(1.0 - mu, 3.0) * smoothstep(-0.2, 0.4, ndl) * 1.3;
        return col;
      }

      void main() {
        vec3 rd = normalize(vDir);
        vec3 col = atmoSky(rd, 1.0) + starfield(rd) + nebula(rd);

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
          vec3 Q = rd * tr;
          float rr = length(Q - uPlanetDir) / r;
          // Thin out the finest ringlets where the ring is seen so edge-on that they would alias.
          float fine = 1.0 - smoothstep(0.1, 0.35, fwidth(rr) / (uRing.y - uRing.x) * 30.0);
          if (tr > 0.0 && tr < tp) {
            float den = ringDensity(rr, fine);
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
              // in the planet's shadow (a soft edge: the sun is not a point)
              if (pb < 0.0) rcol *= mix(0.03, 1.0, smoothstep(r * 0.97, r * 1.03, sqrt(max(pc + r * r - pb * pb, 0.0))));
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

// Fine regolith grain drawn per pixel over the baked terrain colour, so the ground near the
// lookout has texture instead of smooth grey; each octave fades out before it would shimmer.
function addRegolith(material) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vSoil;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSoil = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vSoil;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec2 w = vSoil.xz;
          float px = length(fwidth(w));
          float g = 0.0;
          float f = 0.12;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            g += a * (dsNoise(w * f + float(i) * 17.0) - 0.5) * (1.0 - smoothstep(0.25, 0.7, px * f));
            f *= 2.7;
            a *= 0.7;
          }
          gl_FragColor.rgb *= 1.0 + 0.55 * g;
          // Pits too small for the terrain grid: every cell of four sizes may hold one crater, a bowl
          // with a raised lip, lit by the same low sun. Old ones are worn shallow.
          float rake = 0.0;
          vec2 toSun = normalize(uSunDir.xz);
          float cell = 150.0;
          for (int i = 0; i < 4; i++) {
            float keep = 1.0 - smoothstep(0.05, 0.3, px / cell);
            if (keep > 0.0) {
              vec2 id = floor(w / cell + float(i) * 3.3);
              float h = dsHash12(id + float(i) * 41.0);
              if (h > 0.45) {
                float R = 0.13 + 0.24 * fract(h * 7.7);
                vec2 at = vec2(dsHash12(id + 3.1), dsHash12(id + 8.7)) * (1.0 - 2.4 * R) + 1.2 * R;
                vec2 d = fract(w / cell + float(i) * 3.3) - at;
                d += (vec2(dsNoise(w * 5.0 / cell), dsNoise(w * 5.0 / cell + 9.0)) - 0.5) * R * 0.25;
                float q = length(d) / R;
                // height falls inwards inside the lip and outwards beyond it
                float slope = q < 1.0 ? -1.5 * q * (1.0 - smoothstep(0.86, 1.0, q)) : 0.9 * exp(-(q - 1.0) * 9.0) * smoothstep(1.0, 1.05, q);
                rake += dot(d / max(length(d), 1e-4), toSun) * slope * keep * (0.35 + 0.65 * fract(h * 31.0));
              }
            }
            cell *= 0.3;
          }
          gl_FragColor.rgb *= clamp(1.0 + 1.1 * rake, 0.12, 2.0);
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'moon-regolith';
}

export default {
  id: 'ringed-giant',
  title: 'Ringed Giant',
  subtitle: 'A gas giant rising over a silent moon',
  swatch: ['#e6c08a', '#120f2a'],
  seed: 13,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-12, 12);
    const planetAz = look + rng.range(-10, 10);
    const planetDir = sunDirection(planetAz, rng.range(7, 13));
    const ang = rng.range(9, 13) * (Math.PI / 180);
    const sunAround = rng.range(85, 105) * (Math.PI / 180);
    const sunAbove = rng.range(4, 12) * (Math.PI / 180);

    // Ring plane: open by 12-28 degrees towards us, rolled a little.
    const toCam = planetDir.clone().negate();
    const upPerp = new THREE.Vector3(0, 1, 0).addScaledVector(planetDir, -planetDir.y).normalize();
    const open = rng.range(12, 28) * (Math.PI / 180);
    const pole = upPerp.clone().multiplyScalar(Math.cos(open)).addScaledVector(toCam, Math.sin(open)).normalize();
    pole.applyAxisAngle(planetDir, rng.sign() * rng.range(3, 14) * (Math.PI / 180));
    const e1 = new THREE.Vector3().crossVectors(pole, toCam).normalize();
    const e2 = new THREE.Vector3().crossVectors(e1, pole).normalize();

    // The sun is placed relative to the rings: off to one side of the planet and a little above
    // the ring plane, on the face we see. Then the planet's shadow cuts across the rings beside
    // it and the rings throw a shadow band over the lit side of the planet. Of the two sides,
    // take the one that puts the sun low over the ground, for long raking shadows.
    const sunFrom = (side) =>
      e2
        .clone()
        .multiplyScalar(Math.cos(sunAbove) * Math.cos(sunAround))
        .addScaledVector(e1, side * Math.cos(sunAbove) * Math.sin(sunAround))
        .addScaledVector(pole, Math.sin(sunAbove))
        .normalize();
    const lowness = (d) => Math.abs(d.y - 0.2) + (d.y < 0.06 ? 1 : 0);
    let sunDir = sunFrom(rng.sign());
    const other = sunFrom(-Math.sign(sunDir.dot(e1)));
    if (lowness(other) < lowness(sunDir)) sunDir = other;
    const sunSide = Math.sign(sunDir.dot(heading(planetAz + 90)));
    const storm = new THREE.Vector3(rng.range(-0.6, 0.6), rng.range(-0.45, -0.2), 0);
    storm.z = Math.sqrt(Math.max(0, 1 - storm.x * storm.x - storm.y * storm.y));

    const moonDir = sunDirection(planetAz - sunSide * rng.range(26, 40), rng.range(15, 24));
    const milkyAxis = new THREE.Vector3(rng.range(-0.5, 0.5), rng.range(0.2, 0.6), rng.range(0.4, 0.9)).normalize();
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
      stars: 0, // drawn crisper by the space sky below
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: moonDir, color: [P.moon, 1.4], sizeDeg: rng.range(0.7, 1.1), phase: rng.range(0.3, 0.8) },
    });

    // The space sky covers the whole shared sky, so that one need not be drawn at all.
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;
    const sky = spaceSky(atmo, {
        palette: P,
        milkyAxis,
        planetDir,
        planetR: Math.sin(ang),
        pole,
        e1,
        e2,
        storm,
        ring: [rng.range(1.25, 1.4), rng.range(2.1, 2.4)],
        nebAxis: new THREE.Vector3(rng.range(-1, 1), rng.range(0.3, 1), rng.range(-1, 1)).normalize(),
        nebula: rng.range(1.7, 2.4),
        seed: rng.range(0, 50),
      });
    scene.add(sky);
    // On a tall, narrow screen the giant shrinks until its rings fit across the frame.
    addUpdater(() => {
      const fit = smoothstep(0.45, 1.25, camera.aspect);
      sky.material.uniforms.uPlanetR.value = Math.sin(ang * (0.42 + 0.58 * fit));
    });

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
      // Far ranges on the skyline: broad worn massifs with a few ridges, not a row of spikes.
      const ridge = ridged2(noise, x / 2200 + ox, z / 2200, 3);
      const massif = smoothstep(0.35, 0.85, 0.5 + 0.5 * fbm2(noise, x / 1700 - ox, z / 1700, 4));
      h += (0.5 * ridge * ridge + 0.5 * massif) * 480 * smoothstep(1700, 2800, d) * (1 - smoothstep(3600, 4300, d));
      for (const c of buckets.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []) h += crater(c, x, z);
      // Curvature of a small world, so the horizon falls away.
      return h - (d * d) / (2 * 60000);
    };
    const albedoBase = lin(P.soil, 0.34);
    const young = craters.filter((c) => c.rays);
    const light = {
      sunDir,
      sun: lin('#fff4e6', 4.2),
      sky: lin(P.shine, 0.12), // giant-shine: the planet fills the shadows with its own colour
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
        // dark plains a touch cooler, highlands a touch warmer
        const tint = [1.04 - 0.1 * mare, 1.0 - 0.03 * mare, 0.95 + 0.1 * mare];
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
        return [albedoBase[0] * k * tint[0], albedoBase[1] * k * tint[1], albedoBase[2] * k * tint[2]];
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
    addRegolith(terrain.mesh.material);
    scene.add(terrain.mesh);

    // Boulders, thickest near the lookout: broken blocks with worn edges. The few big ones get a finer
    // mesh, the many small ones would not show it.
    const soil = lin(P.soil, 0.4);
    const stoneMat = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'moon-stone', code: ROCK_DETAIL });
    [[2, 420, 0.8, 3.4], [3, 220, 2, 6.5], [7, 34, 6, 15]].forEach(([detail, count, lo, hi], i) => {
      const stones = scatterTrees({
        atmo,
        geometry: boulder({ rng, noise, light, stone: soil, stoneDark: soil.map((c) => c * 0.7), detail, squash: 0.72, rough: 0.2, cuts: 8 }),
        count,
        rng,
        area: [-700, 700, -700, 700],
        heightAt: (x, z) => terrain.heightAt(x, z),
        accept: (x, z, r) => {
          const d = Math.hypot(x, z);
          if (d < (i === 2 ? 45 : 14)) return false;
          return r.next() < Math.exp(-d / (i === 2 ? 320 : 200)) + 0.08 * (noise.noise(x / 40 + i, z / 40) > 0.4 ? 1 : 0);
        },
        minScale: lo,
        maxScale: hi,
        shade: (x, z) => 0.25 + 0.75 * terrain.shadowAt(x, z),
      });
      stones.material.dispose();
      stones.material = stoneMat;
      scene.add(stones);
    });

    const side = heading(look + 90);
    let smoothY = null;
    return {
      post: {
        exposure: 0.95,
        bloom: [0.5, 0.55, 1.1],
        grade: { contrast: 1.08, saturation: 1.12, lift: '#03040b' },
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
