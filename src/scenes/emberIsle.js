import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, FOG_LINE } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from '../atmosphere.js';
import { bakeLight, limb, paint } from '../natureKit.js';
import { ROCK_DETAIL, boulder, plant, withSurface } from '../flora.js';
import { fbm2, heading, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A volcano at night: a dark cone over a black basalt plain, its crater glowing, rivers of lava
// running down its flanks and branching across the plain towards us, embers rising into a slow
// plume of ash that the crater lights from beneath, under a starry sky and a thin moon.

const PALETTES = [
  {
    // molten gold under a cold blue moon
    zenith: '#040820', horizon: '#2c0f16', ground: '#020102', fire: '#ff5a1e', fog: '#2a0c0a',
    moon: '#d2e2ff', hot: '#ffc35c', warm: '#ff5a12', crack: '#ff4a10', rock: '#2a2523', ash: '#3c332f',
    smoke: '#16100f', lift: '#05040d', gain: '#fff6ee', moonOn: true, milky: 0.35,
  },
  {
    // deep crimson lava on a moonless, blue-violet night, the Milky Way overhead
    zenith: '#040a28', horizon: '#1e1030', ground: '#020103', fire: '#ff4218', fog: '#1c0a18',
    moon: '#ffe6d0', hot: '#ff9a3c', warm: '#e8280a', crack: '#ff3008', rock: '#262120', ash: '#352b29',
    smoke: '#141014', lift: '#05040f', gain: '#fff0ea', moonOn: false, milky: 0.8,
  },
  {
    // orange fire under a violet night
    zenith: '#08051f', horizon: '#2e0e22', ground: '#020103', fire: '#ff6a2a', fog: '#26091a',
    moon: '#e6dcff', hot: '#ffd06a', warm: '#ff6a1a', crack: '#ff5414', rock: '#28232a', ash: '#3a3238',
    smoke: '#150f16', lift: '#07041a', gain: '#fff4f0', moonOn: true, milky: 0.5,
  },
];

// ---------------------------------------------------------------------------------------------
// Lava map: the flows are traced as paths and painted into a grid, which becomes a texture that
// the ground shader reads per pixel (so the channels stay crisp close up), and which also tells
// the baking where the rock should catch the lava's light.

const G = 1024; // lava map resolution

function makeLavaMap(origin, size) {
  return {
    origin,
    size,
    cell: size / G,
    I: new Float32Array(G * G), // 1 in the middle of a channel, 0 at its edge
    dx: new Float32Array(G * G), // flow direction
    dz: new Float32Array(G * G),
    heat: new Float32Array(G * G), // 1 fresh from the vent, lower as it cools downstream
  };
}

// Paint one disc of a flow into the map, keeping whichever flow runs strongest in each cell.
function deposit(map, p) {
  const { origin, cell, I, dx, dz, heat } = map;
  const cx = (p.x - origin[0]) / cell;
  const cz = (p.z - origin[1]) / cell;
  const rr = p.w / cell;
  const i0 = Math.max(0, Math.floor(cx - rr));
  const i1 = Math.min(G - 1, Math.ceil(cx + rr));
  const j0 = Math.max(0, Math.floor(cz - rr));
  const j1 = Math.min(G - 1, Math.ceil(cz + rr));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(i - cx, j - cz) / rr;
      if (d >= 1) continue;
      const v = (1 - d) * p.k;
      const k = j * G + i;
      if (v > I[k]) {
        I[k] = v;
        dx[k] = p.dx;
        dz[k] = p.dz;
        heat[k] = p.heat;
      }
    }
  }
}

function sampleMap(map, arr, x, z) {
  const fx = (x - map.origin[0]) / map.cell - 0.5;
  const fz = (z - map.origin[1]) / map.cell - 0.5;
  if (fx < 0 || fz < 0 || fx >= G - 1 || fz >= G - 1) return 0;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const k = j * G + i;
  return (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - tz) + (arr[k + G] * (1 - tx) + arr[k + G + 1] * tx) * tz;
}

// Separable box blur, run twice for a soft, roughly Gaussian falloff.
function blur(src, r) {
  let a = src;
  const tmp = new Float32Array(G * G);
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(G * G);
    for (let j = 0; j < G; j++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += a[j * G + Math.min(Math.max(i, 0), G - 1)];
      for (let i = 0; i < G; i++) {
        tmp[j * G + i] = acc / (2 * r + 1);
        acc += a[j * G + Math.min(i + r + 1, G - 1)] - a[j * G + Math.max(i - r, 0)];
      }
    }
    for (let i = 0; i < G; i++) {
      let acc = 0;
      for (let j = -r; j <= r; j++) acc += tmp[Math.min(Math.max(j, 0), G - 1) * G + i];
      for (let j = 0; j < G; j++) {
        out[j * G + i] = acc / (2 * r + 1);
        acc += tmp[Math.min(j + r + 1, G - 1) * G + i] - tmp[Math.max(j - r, 0) * G + i];
      }
    }
    a = out;
  }
  return a;
}

function lavaTexture(map) {
  const data = new Uint8Array(G * G * 4);
  for (let k = 0; k < G * G; k++) {
    data[k * 4] = Math.round(Math.min(1, map.I[k]) * 255);
    data[k * 4 + 1] = Math.round((map.dx[k] * 0.5 + 0.5) * 255);
    data[k * 4 + 2] = Math.round((map.dz[k] * 0.5 + 0.5) * 255);
    data[k * 4 + 3] = Math.round(Math.min(1, map.heat[k]) * 255);
  }
  const tex = new THREE.DataTexture(data, G, G, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// The lava itself, drawn per pixel on top of the baked ground colour. A dark crust breaks into
// plates whose cracks glow; where the flow runs hot and deep the crust gives way to molten
// gold. The crust pattern drifts down the channel with the classic two-phase flow-map trick
// (two copies, each reset while the other is in full view), slow enough to read as calm.
function addLava(material, { map, texture, hot, warm, crack, crust, skyLight }) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    Object.assign(shader.uniforms, {
      uLavaMap: { value: texture },
      uLavaBox: { value: new THREE.Vector4(map.origin[0], map.origin[1], map.size, map.size) },
      uLavaHot: { value: new THREE.Color(...hot) },
      uLavaWarm: { value: new THREE.Color(...warm) },
      uLavaCrack: { value: new THREE.Color(...crack) },
      uLavaCrust: { value: new THREE.Color(...crust) },
      uLavaSky: { value: skyLight },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vLavaW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvLavaW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'varying vec3 vAtmoView;',
        /* glsl */ `varying vec3 vAtmoView;
        varying vec3 vLavaW;
        uniform sampler2D uLavaMap;
        uniform vec4 uLavaBox;
        uniform vec3 uLavaHot;
        uniform vec3 uLavaWarm;
        uniform vec3 uLavaCrack;
        uniform vec3 uLavaCrust;
        uniform vec3 uLavaSky; // where the night's own light comes from`,
      )
      .replace(
        'void main() {',
        /* glsl */ `// Crust plates: thin bright seams where layered noise crosses its middle value.
        float lavaCrust(vec2 q) {
          return dsNoise(q * 0.075) * 0.55 + dsNoise(q * 0.19 + 3.1) * 0.3 + dsNoise(q * 0.47 - 1.7) * 0.15;
        }
        void main() {`,
      )
      .replace(
        FOG_LINE,
        /* glsl */ `{
          vec2 p = vLavaW.xz;
          // metres per pixel here: fine detail fades to its average before it can shimmer
          float mpp = max(length(fwidth(p)), 1e-3);
          // Rough basalt: a little per-pixel grain on the baked rock, fading out with distance.
          float fine = 1.0 - smoothstep(0.2, 1.8, mpp);
          if (fine > 0.0) {
            float grain = dsNoise(p * 0.35) * 0.6 + dsNoise(p * 1.1) * 0.4;
            gl_FragColor.rgb *= 1.0 + (grain - 0.5) * 0.7 * fine;
            // ropes and slabs of cooled lava catch the light on one side
            vec2 lean = normalize(uSunDir.xz + 1e-4);
            float r0 = dsNoise(p * 0.11 + 2.0 * dsNoise(p * 0.04)) + 0.35 * dsNoise(p * 0.5);
            vec2 pl = p - lean * 1.6;
            float r1 = dsNoise(pl * 0.11 + 2.0 * dsNoise(pl * 0.04)) + 0.35 * dsNoise(pl * 0.5);
            gl_FragColor.rgb *= clamp(1.0 + (r1 - r0) * 4.5 * fine, 0.25, 2.6);
          }
          // further off, on the cone: gullies, ribs and old flows that the mesh is too coarse for,
          // picked out by the light of the sky on one side
          float broad = smoothstep(0.9, 2.2, mpp) * (1.0 - smoothstep(14.0, 40.0, mpp));
          if (broad > 0.0) {
            vec3 q = vLavaW * vec3(0.019, 0.007, 0.019);
            vec3 qs = q + uLavaSky * vec3(0.19, 0.07, 0.19);
            float g0 = abs(dsNoise3(q) - 0.5) * 2.0 + abs(dsNoise3(q * 2.7 + 5.0) - 0.5);
            float g1 = abs(dsNoise3(qs) - 0.5) * 2.0 + abs(dsNoise3(qs * 2.7 + 5.0) - 0.5);
            gl_FragColor.rgb *= mix(1.0, clamp(1.0 + (g0 - g1) * 4.2, 0.2, 3.2) * (0.5 + 1.1 * min(g0, 1.0)), broad);
          }
          // on the ground around you, a few seams still glow deep between the slabs
          float seamD = length(vLavaW - cameraPosition);
          float seamKeep = (1.0 - smoothstep(420.0, 1100.0, seamD));
          if (seamKeep > 0.0) {
            vec2 sq = p * 0.021 + 0.5 * vec2(dsNoise(p * 0.05), dsNoise(p * 0.05 + 5.0));
            float sa = abs(dsNoise(sq) + 0.35 * dsNoise(sq * 3.1 + 7.0) - 0.67);
            float sw = 0.006 + mpp * 0.010;
            float seam = (1.0 - smoothstep(0.0, sw, sa)) * 0.006 / sw;
            float where = smoothstep(0.5, 0.72, dsNoise(p * 0.009 + 3.0));
            float breathe = 0.65 + 0.35 * sin(uTime * 0.5 + dsNoise(p * 0.02) * 15.0);
            gl_FragColor.rgb += uLavaCrack * (seam * 0.9 + exp(-sa * 42.0) * 0.045) * where * breathe * seamKeep;
          }

          vec2 uv = (p - uLavaBox.xy) / uLavaBox.zw;
          vec4 L = texture2D(uLavaMap, uv);
          float inBox = step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
          float I = L.r * inBox;
          vec3 lit = gl_FragColor.rgb;
          float glowAmt = 0.0;
          if (I > 0.003) {
            vec2 dir = L.gb * 2.0 - 1.0;
            float heat = L.a;
            float t = uTime * 0.035;
            float ph0 = fract(t);
            float ph1 = fract(t + 0.5);
            float w0 = 1.0 - abs(ph0 * 2.0 - 1.0);
            float v0 = lavaCrust(p - dir * ph0 * 26.0);
            float v1 = lavaCrust(p - dir * ph1 * 26.0 + 41.3);
            float v = v0 * w0 + v1 * (1.0 - w0);
            // seams widen a little with distance so they stay visible, then settle to their average
            float cw = clamp(0.03 * mpp, 0.03, 0.09);
            float c0 = 1.0 - smoothstep(0.0, cw, abs(v0 - 0.5));
            float c1 = 1.0 - smoothstep(0.0, cw, abs(v1 - 0.5));
            float cracks = mix(c0 * w0 + c1 * (1.0 - w0), 0.3, smoothstep(3.0, 9.0, mpp));
            // a slow breathing of the glow, out of step from place to place
            float pulse = 0.85 + 0.15 * sin(uTime * 0.45 + dsNoise(p * 0.006) * 12.0);
            float edgeN = dsNoise(p * 0.12 + 7.0) - 0.5;
            float mask = smoothstep(0.0, 0.14, I + edgeN * 0.14);
            float molten = smoothstep(0.5, 0.86, I * mix(0.55, 1.12, heat) + (v - 0.5) * 0.55);
            vec3 core = mix(uLavaWarm, uLavaHot, smoothstep(0.35, 0.95, heat * (0.6 + 0.4 * I)));
            vec3 emit = uLavaCrust * (0.6 + 0.8 * heat)
                      + uLavaCrack * cracks * (0.25 + 0.9 * heat) * smoothstep(0.02, 0.3, I)
                      + uLavaWarm * 0.1 * smoothstep(0.1, 0.6, I) * heat;
            emit = mix(emit, core * (0.75 + 0.5 * v), molten) * pulse;
            lit = mix(lit, emit, mask);
            glowAmt = mask;
          }
          vec3 fogged = atmoFog(lit, vAtmoView);
          // Glowing lava keeps more of its colour through the haze than the dark rock does.
          float bright = smoothstep(0.3, 2.0, max(lit.r, max(lit.g, lit.b)));
          gl_FragColor.rgb = mix(fogged, lit, 0.45 * bright * glowAmt);
        }`,
      );
  };
  material.customProgramCacheKey = () => 'ember-lava';
}

// ---------------------------------------------------------------------------------------------
// The plume: one tall billboard that turns about the vertical to face us, drawn as rising,
// billowing ash. The crater lights it red from beneath; higher up it thins into the night.

function ashPlume({ atmo, base, width, height, wind, glow, smoke, moon }) {
  const material = new THREE.ShaderMaterial({
    name: 'AshPlume',
    uniforms: {
      ...atmo.uniforms,
      uBase: { value: base },
      uSize: { value: new THREE.Vector2(width, height) },
      uWind2: { value: wind },
      uGlow: { value: new THREE.Color(...glow) },
      uSmoke: { value: new THREE.Color(...smoke) },
      uMoonLit: { value: new THREE.Color(...moon) },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uBase;
      uniform vec2 uSize;
      uniform vec2 uWind2;
      varying vec2 vUv;
      varying float vBend;
      varying vec3 vViewPos;
      void main() {
        vUv = position.xy;
        vec3 toCam = cameraPosition - uBase;
        vec2 r = normalize(vec2(-toCam.z, toCam.x));
        // how far (in metres, at the top) the wind carries the plume sideways, as seen from here
        vBend = dot(uWind2, r);
        vec3 wp = uBase + vec3(r.x, 0.0, r.y) * position.x * uSize.x * 0.5 + vec3(0.0, position.y * uSize.y, 0.0);
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec2 uSize;
      uniform vec3 uGlow;
      uniform vec3 uSmoke;
      uniform vec3 uMoonLit;
      varying vec2 vUv;
      varying float vBend;
      varying vec3 vViewPos;
      void main() {
        float v = clamp(vUv.y, 0.0, 1.0); // never a hair below zero, which pow() cannot take
        float up = v * uSize.y;
        // Work in metres: the column swells as it climbs and the wind bends it over, so higher up
        // it trails away downwind as a long drifting cloud.
        float halfW = 45.0 + uSize.x * 0.12 * pow(v, 0.8);
        float across = vUv.x * uSize.x * 0.5 - vBend * pow(v, 1.35);
        float shape = 1.0 - abs(across) / halfW;
        if (shape < -0.8) discard;
        // billows that grow as they climb, and rise slowly through the column
        // (the pattern leans only part way with the wind, or the billows would shear into streaks)
        vec2 q = vec2(across + vBend * pow(v, 1.35) * 0.62, up) / (120.0 + 250.0 * v) + vec2(0.0, -uTime * 0.03);
        q += 0.7 * (vec2(dsNoise(q * 0.9 + 4.0), dsNoise(q * 0.9 + 9.0)) - 0.5);
        float n = dsFbm(q);
        float nb = dsFbm(q - vec2(0.0, 0.14));
        float dens = smoothstep(0.0, 0.5, shape + (n - 0.5) * 1.6);
        dens *= smoothstep(0.0, 0.04, v) * (1.0 - smoothstep(0.4, 1.0, v + (n - 0.5) * 0.5));
        // lit from below: the undersides of the billows catch the crater's light
        float lit = clamp(0.5 + (n - nb) * 5.0, 0.0, 1.0);
        float under = exp(-up / 260.0);
        // now and then a flash of static flickers inside the ash
        float beat = floor(uTime * 0.23);
        float when = fract(uTime * 0.23);
        float flash = step(0.62, dsHash12(vec2(beat, 3.0))) * exp(-when * 22.0) * (0.6 + 0.4 * sin(when * 260.0));
        vec2 spot = vec2((dsHash12(vec2(beat, 7.0)) - 0.5) * halfW * 1.2, uSize.y * (0.12 + 0.2 * dsHash12(vec2(beat, 11.0))));
        flash *= exp(-dot(vec2(across, up) - spot, vec2(across, up) - spot) / 32000.0);
        vec3 col = uSmoke * (0.5 + 1.6 * n * n) + uGlow * (under * (0.1 + 1.0 * lit * lit) + 0.05 * lit * (1.0 - v)) + uMoonLit * (0.3 + 1.2 * (1.0 - lit)) * smoothstep(0.02, 0.3, v) + vec3(0.75, 0.7, 1.0) * flash * (0.3 + n);
        vec3 fogged = atmoFog(col, vViewPos);
        col = mix(fogged, col, 0.5 * under);
        gl_FragColor = vec4(col, dens * 0.93);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const g = new THREE.PlaneGeometry(2, 1, 1, 1);
  g.translate(0, 0.5, 0);
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

// A soft glow over the crater, as a camera-facing quad at the crater: the cone hides its lower
// half, so the light seems to spill up from behind the rim.
function craterGlow(center, radius, color) {
  const material = new THREE.ShaderMaterial({
    name: 'CraterGlow',
    uniforms: { uCenter: { value: center }, uRadius: { value: radius }, uColor: { value: new THREE.Color(...color) } },
    vertexShader: /* glsl */ `
      uniform vec3 uCenter;
      uniform float uRadius;
      varying vec2 vUv;
      void main() {
        vUv = position.xy;
        vec4 mv = viewMatrix * vec4(uCenter, 1.0);
        mv.xy += position.xy * uRadius;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float r = length(vUv * vec2(1.0, 1.25));
        float a = exp(-r * r * 6.0) * 0.8 + exp(-r * 3.5) * 0.35;
        gl_FragColor = vec4(uColor * a * smoothstep(1.0, 0.75, r), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return mesh;
}

export default {
  id: 'ember-isle',
  title: 'Ember Isle',
  subtitle: 'Rivers of fire under a quiet night sky',
  swatch: ['#ff7a2a', '#1a0a14'],
  seed: 11,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 1000);

    // --- Layout: we stand on a low rise; the volcano sits ahead and a little to one side.
    const look = rng.range(-15, 15);
    const fwd = heading(look);
    const side = heading(look + 90);
    const vSide = rng.sign();
    const D = rng.range(2700, 3100); // distance to the summit
    const V = { x: fwd.x * D + side.x * vSide * D * rng.range(0.06, 0.12), z: fwd.z * D + side.z * vSide * D * rng.range(0.06, 0.12) };
    const H = rng.range(780, 940); // summit height above the plain
    const R = rng.range(1150, 1400); // base radius of the cone
    const rc = rng.range(120, 170); // crater radius
    const coneExp = rng.range(1.55, 1.9);
    const volcanoAz = (Math.atan2(V.x, -V.z) * 180) / Math.PI;

    // The moon hangs on the side away from the volcano, and the wind leans the plume away from it.
    const moonAz = volcanoAz - vSide * rng.range(26, 36);
    const moonDir = sunDirection(moonAz, rng.range(17, 25));
    const windAz = volcanoAz + vSide * rng.range(60, 110);
    const windDir = heading(windAz);
    // The "sun" sits just below the horizon behind the volcano: it lends the sky there a dull red
    // glow from the eruption, which the dark cone stands out against.
    const glowDir = sunDirection(volcanoAz, -2);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.45,
      sunDir: glowDir,
      sunColor: [P.fire, 0.18],
      glow: [0.35, 4, 0, 0.5],
      horizonGlow: 0.6,
      fog: { density: 0.00012, falloff: 0.003, base: 0, tint: [P.fog, 0.6] },
      clouds: { cover: 0 },
      stars: 0.45,
      milkyWay: P.milky,
      milkyAxis: new THREE.Vector3(rng.range(-0.8, 0.8), 0.5, rng.range(0.2, 1)),
      moon: P.moonOn
        ? { dir: moonDir, color: [P.moon, 1.6], sizeDeg: rng.range(1.3, 1.7), phase: rng.range(0.7, 0.9) }
        : { dir: moonDir, color: ['#000000', 0], sizeDeg: 1 },
    });

    // --- Lava flows, traced before the ground so that it can sink the channels a little.
    const camAlong = -40;
    const span = D + R + 700;
    const mid = { x: (fwd.x * camAlong + V.x) / 2, z: (fwd.z * camAlong + V.z) / 2 };
    const map = makeLavaMap([mid.x - span / 2, mid.z - span / 2], span);
    const toCam = Math.atan2(-V.z, -V.x); // angle from the volcano towards us

    const STEP = 5;
    const trace = (o) => {
      const pts = [];
      let x = o.x;
      let z = o.z;
      let dx = Math.cos(o.ang);
      let dz = Math.sin(o.ang);
      const salt = o.salt ?? rng.range(0, 100);
      let len = o.len;
      let reached = 0;
      let target = o.target;
      for (let s = 0; s <= len; s += STEP) {
        // Once the hero flow reaches its spot it stops being pulled and runs out a little further.
        if (target && Math.hypot(target.x - x, target.z - z) < 40) {
          target = null;
          reached = s;
          len = Math.min(len, s + 70);
        }
        const u = s / len;
        const rx = x - V.x;
        const rz = z - V.z;
        const r = Math.max(Math.hypot(rx, rz), 1);
        const onCone = 1 - smoothstep(R * 0.55, R * 0.95, r);
        // Downhill is away from the summit; the hero flow is drawn towards a spot below us.
        let ax = rx / r;
        let az = rz / r;
        if (target) {
          const a = smoothstep(R * 0.4, R * 1.1, r) * 0.85;
          const tx = target.x - x;
          const tz = target.z - z;
          const tl = Math.hypot(tx, tz) || 1;
          ax = ax * (1 - a) + (tx / tl) * a;
          az = az * (1 - a) + (tz / tl) * a;
        }
        const ang = Math.atan2(az, ax) + (o.bias || 0) * (1 - onCone) + noise.noise(x / 380 + salt, z / 380 - salt) * (0.18 + 0.7 * (1 - onCone)) * o.wander;
        dx += (Math.cos(ang) - dx) * 0.07;
        dz += (Math.sin(ang) - dz) * 0.07;
        const dl = Math.hypot(dx, dz);
        dx /= dl;
        dz /= dl;
        // narrow and fast on the cone, spreading on the plain, fanning out at the cooling front
        const w = o.width * (0.5 + 0.5 * (1 - onCone)) * (1 + 0.35 * smoothstep(0.82, 1, u)) * (0.8 + 0.4 * (noise.noise(s / 90 + salt, 3.3) * 0.5 + 0.5));
        const heat = o.heat0 * Math.exp(-s / o.cool) * (1 - 0.55 * smoothstep(0.75, 1, u));
        const k = smoothstep(1.0, 0.96, u) * 0.6 + 0.4 * (u < 0.985 ? 1 : 0);
        pts.push({ x, z, w, heat, dx, dz, k, r, s });
        x += dx * STEP;
        z += dz * STEP;
      }
      pts.reached = reached;
      return pts;
    };

    const flows = [];
    const branchesOf = (pts, o, depth) => {
      if (depth > 1) return;
      const count = depth === 0 ? 1 + Math.floor(rng.next() * 3) : rng.next() < 0.5 ? 1 : 0;
      for (let b = 0; b < count; b++) {
        const onPlain = pts.filter((p) => p.r > R * 0.75 && p.s < o.len * 0.8);
        if (onPlain.length < 10) return;
        const from = onPlain[Math.floor(rng.range(0, onPlain.length * 0.85))];
        const bias = rng.sign() * rng.range(0.35, 0.7);
        const bo = {
          x: from.x,
          z: from.z,
          ang: Math.atan2(from.dz, from.dx) + bias * 0.5,
          len: rng.range(300, 900) * (depth === 0 ? 1 : 0.6),
          width: o.width * rng.range(0.5, 0.7),
          heat0: from.heat,
          cool: o.cool * 0.8,
          wander: o.wander * 1.3,
          bias,
        };
        const bp = trace(bo);
        flows.push(bp);
        branchesOf(bp, bo, depth + 1);
      }
    };
    const launch = (o) => {
      let pts = trace(o);
      // A flow that stopped early at its spot is traced again knowing its true length, so that it
      // cools and fans out smoothly towards its front.
      if (pts.reached && o.len > pts.reached + 70) {
        o.len = pts.reached + 70;
        pts = trace(o);
      }
      flows.push(pts);
      branchesOf(pts, o, 0);
    };

    // The hero flow comes down the side facing us and runs out on the plain just below the rise.
    const heroAng = toCam + rng.range(-0.35, 0.35);
    const heroAlong = rng.range(330, 450);
    const heroSide = rng.sign() * rng.range(80, 200);
    const heroTarget = {
      x: fwd.x * heroAlong + side.x * heroSide,
      z: fwd.z * heroAlong + side.z * heroSide,
    };
    const heroLen = Math.hypot(heroTarget.x - V.x, heroTarget.z - V.z) * 1.15;
    launch({ x: V.x + Math.cos(heroAng) * rc, z: V.z + Math.sin(heroAng) * rc, ang: heroAng, salt: rng.range(0, 100), len: heroLen, width: rng.range(26, 34), heat0: 1, cool: 2600, wander: 1, target: heroTarget });
    // Two or three more down the near flanks, fanning out to either side.
    const others = 2 + (rng.next() < 0.5 ? 1 : 0);
    for (let f = 0; f < others; f++) {
      const ang = toCam + (f % 2 ? 1 : -1) * rng.range(0.45, 1.1) + (f === 2 ? rng.range(-0.3, 0.3) : 0);
      launch({ x: V.x + Math.cos(ang) * rc, z: V.z + Math.sin(ang) * rc, ang, len: rng.range(1500, 2500), width: rng.range(18, 28), heat0: rng.range(0.8, 1), cool: rng.range(1600, 2400), wander: rng.range(0.8, 1.3) });
    }
    // Sometimes a short flow from a vent low on the flank.
    if (rng.next() < 0.6) {
      const ang = toCam + rng.range(-0.9, 0.9);
      const r0 = R * rng.range(0.4, 0.55);
      launch({ x: V.x + Math.cos(ang) * r0, z: V.z + Math.sin(ang) * r0, ang, len: rng.range(500, 1100), width: rng.range(14, 22), heat0: 0.9, cool: 1200, wander: 1.2 });
    }
    for (const pts of flows) for (const p of pts) deposit(map, p);
    // The lava lake in the crater.
    for (let a = 0; a < 360; a += 4) {
      for (let rr = 0; rr < rc * 0.75; rr += 12) {
        const ang = (a * Math.PI) / 180;
        deposit(map, { x: V.x + Math.cos(ang) * rr, z: V.z + Math.sin(ang) * rr, w: 22, heat: 1, dx: Math.cos(ang), dz: Math.sin(ang), k: 1 });
      }
    }

    const heatI = new Float32Array(G * G);
    for (let k = 0; k < G * G; k++) heatI[k] = map.I[k] > 0 ? Math.min(1, map.I[k] * 2.5) * (0.35 + 0.65 * map.heat[k]) : 0;
    const carve = blur(map.I, 2);
    const glowNear = blur(heatI, Math.max(2, Math.round(30 / map.cell)));
    const glowFar = blur(heatI, Math.max(6, Math.round(140 / map.cell)));
    const glowWide = blur(glowFar, Math.max(20, Math.round(420 / map.cell)));

    // --- The ground.
    const crater = (r) => {
      // the cone's profile, with a bowl at the top and a raised lip around it
      const f = Math.max(0, 1 - r / R);
      const cone = H * Math.pow(f, coneExp);
      const rimH = H * Math.pow(1 - rc / R, coneExp);
      const lip = 18 * Math.exp(-(((r - rc) / 45) ** 2));
      if (r >= rc) return cone + lip;
      const b = r / rc;
      return rimH + lip - 70 * (1 - b * b);
    };
    const camX = fwd.x * camAlong;
    const camZ = fwd.z * camAlong;
    const height = (x, z) => {
      const rx = x - V.x;
      const rz = z - V.z;
      const r = Math.hypot(rx, rz);
      const f = Math.max(0, 1 - r / R);
      const ang = Math.atan2(rz, rx);
      // gullies and ribs running down the cone
      const rib = 1 - Math.abs(noise.noise3d(Math.cos(ang) * 7 + ox, Math.sin(ang) * 7, r / 260));
      const ribs = (rib * rib - 0.4) * 60 * f * Math.min(1, (1 - f) * 3);
      const apron = 70 * Math.exp(-r / (R * 1.1));
      const plain = fbm2(noise, x / 900 + ox, z / 900, 4) * 22 + fbm2(noise, x / 160, z / 160 + ox, 3) * 5 + fbm2(noise, x / 40 - ox, z / 40, 2) * 1.6;
      // the rise we stand on, and rough rock over it
      const dc = Math.hypot(x - camX + fwd.x * 70, z - camZ + fwd.z * 70);
      const rise = 90 * Math.exp(-((dc / 330) ** 2)) + ridged2(noise, x / 90 + ox, z / 90, 4) * 14 * Math.exp(-((dc / 420) ** 2));
      // far ridges on the horizon, away from the volcano
      const dCam = Math.hypot(x - camX, z - camZ);
      const far = (fbm2(noise, x / 1400 - ox, z / 1400, 4) * 0.5 + 0.5) ** 2 * 520 * smoothstep(3200, 5200, dCam) * smoothstep(R * 1.05, R * 1.9, r);
      const ch = sampleMap(map, carve, x, z);
      return crater(r) + ribs + apron + plain + rise + far - ch * (3 + 7 * f);
    };

    const rock = lin(P.rock);
    const ash = lin(P.ash);
    const albedo = (x, z, h, nx, ny) => {
      const r = Math.hypot(x - V.x, z - V.z);
      const v = 0.75 + 0.5 * (noise.noise(x / 70 + ox, z / 70) * 0.5 + 0.5);
      // paler ash on the upper cone and on gentle ground, dark basalt on steep or fresh rock
      const a = smoothstep(R * 0.7, R * 0.2, r) * 0.6 + smoothstep(0.85, 0.98, ny) * 0.25;
      return [0, 1, 2].map((i) => (rock[i] + (ash[i] - rock[i]) * a) * v);
    };
    const moonLight = P.moonOn ? lin(P.moon, 1.5) : lin('#8aa0d0', 0.9);
    const terrain = buildTerrain({
      atmo,
      size: 8400,
      segments: 440,
      center: [fwd.x * 2200, fwd.z * 2200],
      height,
      albedo,
      sunDir: P.moonOn ? moonDir : sunDirection(moonAz, 60),
      sun: moonLight,
      sky: lin('#3a4a78', 1.9),
      ground: lin(P.fire, 0.01),
      rim: lin(P.fire, 0.035),
      shadowSoftness: 6,
      shadowReach: 0.25,
      aoStrength: 0.02,
    });

    // Bake the lava's light onto the rock: a close, warm glow beside every channel, a broad red
    // wash over the plain around them, and the crater's light on the summit.
    const col = terrain.mesh.geometry.attributes.color;
    const pos = terrain.mesh.geometry.attributes.position;
    const fireNear = lin(P.warm, 3.2);
    const fireFar = lin(P.fire, 0.9);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x - V.x, z - V.z);
      const gn = sampleMap(map, glowNear, x, z);
      const gf = sampleMap(map, glowFar, x, z);
      const gw = sampleMap(map, glowWide, x, z);
      const summit = Math.exp(-Math.max(0, r - rc) / 120) * 0.35;
      const alb = albedo(x, z, pos.getY(i), 0, 1);
      // the cone stays darker between its rivers, so they stand out against it
      const open = 1 - 0.65 * smoothstep(R * 0.95, R * 0.35, r);
      const add = [0, 1, 2].map((k) => alb[k] * (fireNear[k] * (gn * 1.4 * (0.5 + 0.5 * open) + summit) + fireFar[k] * (gf * 0.45 + gw * 1.2) * open) + fireFar[k] * gf * 0.003);
      col.setXYZ(i, col.getX(i) + add[0], col.getY(i) + add[1], col.getZ(i) + add[2]);
    }
    col.needsUpdate = true;

    const texture = lavaTexture(map);
    addLava(terrain.mesh.material, {
      map,
      texture,
      hot: lin(P.hot, 5.5),
      warm: lin(P.warm, 3.2),
      crack: lin(P.crack, 2.6),
      crust: lin('#3a0a04', 0.05),
      skyLight: moonDir,
    });
    const disposeMesh = terrain.mesh.geometry.dispose.bind(terrain.mesh.geometry);
    terrain.mesh.geometry.dispose = () => {
      texture.dispose();
      disposeMesh();
    };
    scene.add(terrain.mesh);

    // --- Around you: blocks of basalt and the bones of a burnt forest, lit red from the fire ahead
    // and blue from the night behind.
    {
      const dice = makeRng(Math.floor(ox * 4096));
      const fromFire = new THREE.Vector3(V.x - camX, D * 0.12, V.z - camZ).normalize();
      const blockLight = { sunDir: fromFire, sun: lin(P.fire, 2.6), sky: P.moonOn ? lin(P.moon, 0.75) : lin('#8aa0d0', 0.75), ground: lin(P.fire, 0.1) };
      const spotAt = (a, c) => ({ x: fwd.x * a + side.x * c, z: fwd.z * a + side.z * c });
      const clear = (o) => sampleMap(map, map.I, o.x, o.z) < 0.01 && sampleMap(map, glowNear, o.x, o.z) < 0.25;
      const rockMat = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'ember-rock', code: ROCK_DETAIL });
      for (let v = 0; v < 2; v++) {
        const spots = [];
        for (let tries = 0; tries < 900 && spots.length < 90; tries++) {
          const a = dice.range(20, 520);
          const c = dice.range(-1, 1) * (30 + a * 0.85);
          if (a < 70 && Math.abs(c) < 26) continue;
          const o = spotAt(a, c);
          if (!clear(o) || noise.noise(o.x / 60 + ox, o.z / 60) < -0.1) continue;
          spots.push({ ...o, k: dice.range(2.5, 9) * (dice.next() < 0.12 ? 2.1 : 1), yaw: dice.range(-0.6, 0.6), w: dice.range(0.9, 1.4), tint: dice.range(0.75, 1.15) });
        }
        scene.add(plant(boulder({ rng: dice, noise, light: blockLight, stone: lin('#5c5250'), stoneDark: lin('#2c2624'), detail: 8, squash: 0.66, rough: 0.2, cuts: 11 }), rockMat, spots, terrain.heightAt, { rng: dice, tilt: 0.2, sink: 0.08 }));
      }
      for (let v = 0; v < 3; v++) {
        const parts = [];
        const grow = (a, dir, len, r, depth) => {
          const b = a.clone().addScaledVector(dir, len);
          const g = limb(a, b, r, r * 0.66, depth > 2 ? 7 : 4);
          const flat = g.toNonIndexed();
          g.dispose();
          flat.deleteAttribute('uv');
          parts.push(paint(flat, (x, y) => mix3(lin('#3a322e'), lin('#6a605a'), 0.5 + 0.5 * Math.sin(y * 60 + x * 30))));
          if (depth === 0) return;
          const n = depth > 2 ? 2 : 2 + (dice.next() < 0.3 ? 1 : 0);
          for (let i = 0; i < n; i++) {
            const d = dir.clone().add(new THREE.Vector3(dice.range(-0.75, 0.75), dice.range(-0.05, 0.4), dice.range(-0.75, 0.75))).normalize();
            grow(b, d, len * dice.range(0.55, 0.85), r * 0.62, depth - 1);
          }
        };
        grow(new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(dice.range(-0.12, 0.12), 1, dice.range(-0.12, 0.12)).normalize(), 0.36, 0.026, 4);
        const geometry = bakeLight(mergeGeometries(parts), blockLight, { translucency: 0 });
        parts.forEach((q) => q.dispose());
        const spots = [];
        for (let tries = 0; tries < 700 && spots.length < 26; tries++) {
          const a = dice.range(45, 620);
          const c = (dice.next() < 0.5 ? -1 : 1) * (22 + dice.next() * a * 0.8);
          const o = spotAt(a, c);
          if (!clear(o) || noise.noise(o.x / 110 - ox, o.z / 110 + v * 0.3) < 0) continue;
          spots.push({ ...o, k: dice.range(15, 32), yaw: dice.range(-0.5, 0.5), tint: dice.range(0.8, 1.1) });
        }
        scene.add(plant(geometry, withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), spots, terrain.heightAt, { rng: dice, tilt: 0.08 }));
      }
    }

    // --- The crater's glow, the plume and the embers.
    const summitY = crater(rc) + 10;
    const craterPos = new THREE.Vector3(V.x, summitY + 30, V.z);
    scene.add(craterGlow(craterPos, rc * 3.4, lin(P.fire, 1.1)));
    scene.add(
      ashPlume({
        atmo,
        base: new THREE.Vector3(V.x, summitY - 20, V.z),
        width: 5200,
        height: rng.range(1500, 1900),
        wind: new THREE.Vector2(windDir.x, windDir.z).multiplyScalar(rng.range(1200, 1900)),
        glow: lin(P.fire, 0.9),
        smoke: lin(P.smoke, 2.4),
        moon: P.moonOn ? lin(P.moon, 0.05) : lin('#8aa0d0', 0.02),
      }),
    );

    // Sparks thrown up from the crater, drifting off with the wind.
    const sparks = createParticles({
      rng,
      count: 700,
      box: [rc * 3.5, 900, rc * 3.5],
      color: [P.hot, 4],
      size: 9,
      velocity: [windDir.x * 8, 34, windDir.z * 8],
      sway: 14,
      twinkle: 0.7,
      opacity: 1,
    });
    const sparkCenter = new THREE.Vector3(V.x + windDir.x * 120, summitY + 450, V.z + windDir.z * 120);
    scene.add(sparks.object);
    addUpdater((t, cam, h) => {
      sparks.update(t, cam, h);
      sparks.object.material.uniforms.uCenter.value.copy(sparkCenter);
    });
    // Fade the sparks as they climb, so the column thins out instead of ending in a hard edge.
    sparks.object.material.vertexShader = sparks.object.material.vertexShader.replace(
      'vAlpha = edge',
      'vAlpha = smoothstep(0.5, -0.45, (p.y - uCenter.y) / (uBox.y * 0.5)) * edge',
    );

    // A few embers drifting past us on the night air.
    const embers = createParticles({
      rng,
      count: 160,
      box: [260, 90, 260],
      color: [P.warm, 3],
      size: 0.35,
      velocity: [windDir.x * 1.5, 1.2, windDir.z * 1.5],
      sway: 2.5,
      twinkle: 0.9,
      opacity: 0.9,
    });
    embers.object.material.vertexShader = embers.object.material.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(8.0, 20.0, dist)');
    scene.add(embers.object);
    addUpdater(embers.update);

    // --- Camera: a slow drift along the top of the rise, looking out towards the volcano.
    let smoothY = null;
    const aimAz = volcanoAz;
    return {
      post: {
        exposure: 1.05,
        bloom: [0.38, 0.42, 1.12],
        vignette: 0.45,
        grade: { contrast: 1.1, saturation: 1.12, lift: P.lift, gain: P.gain },
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.009) * 70;
        const along = camAlong + Math.sin(t * 0.006) * 20;
        const x = fwd.x * along + side.x * sway;
        const z = fwd.z * along + side.z * sway;
        const y = terrain.heightAt(x, z) + 30;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, Math.max(smoothY, y - 4), z);
        // On a tall, narrow screen look straight at the volcano; on a wide one keep it off-centre.
        const narrow = smoothstep(1.4, 0.6, camera.aspect);
        const aim = heading(aimAz - vSide * 9 * (1 - narrow) + Math.sin(t * 0.011) * 3);
        const dist = Math.hypot(V.x - x, V.z - z);
        target.set(pos.x + aim.x * dist, pos.y + (H * 0.38 - pos.y) * (0.6 + 0.4 * narrow) + Math.sin(t * 0.013) * 15, pos.z + aim.z * dist);
      },
    };
  },
};
