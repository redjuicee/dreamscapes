import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { createStalks, foliageMaterial, frondPlant, plant as plantLeaves, withSurface } from '../flora.js';
import { withSway } from '../natureKit.js';
import { DEG, fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// An alien forest at night: giant glowing mushrooms, reeds tipped with light, glowing moss,
// drifting spores and a still pond that mirrors it all, under a crescent moon.

const PALETTES = [
  {
    // cyan and magenta
    zenith: '#03021a', horizon: '#1f1150', ground: '#05030c', moon: '#d4f6ff', after: '#6a2a9a', fog: '#1a2a5a',
    glowA: '#2ee8ff', glowB: '#ff4fd8', moss: '#2ee8c8', soil: '#1c1a34', cap: '#4a347a', stalk: '#c8c0e8',
    lift: '#08051c',
  },
  {
    // emerald and gold
    zenith: '#020816', horizon: '#0c2a3c', ground: '#020605', moon: '#fff0d8', after: '#2a7a64', fog: '#0c2c3e',
    glowA: '#4dff9a', glowB: '#ffc94a', moss: '#6dff8a', soil: '#161f1a', cap: '#2c5444', stalk: '#d8e8c8',
    lift: '#03100e',
  },
  {
    // violet and ice blue
    zenith: '#05021a', horizon: '#2c1450', ground: '#05020c', moon: '#ffe0f4', after: '#9a2a7a', fog: '#281a56',
    glowA: '#9a7aff', glowB: '#3ad8ff', moss: '#7a8aff', soil: '#1e1830', cap: '#56306a', stalk: '#e0c8f0',
    lift: '#0a0520',
  },
];

// Attach the per-vertex channels the flora shader reads: base colour, glow amount and where
// the glowing spots may appear (they are drawn per pixel, so they stay crisp on big caps).
function tag(geometry, col, glow, spots = 0) {
  const n = geometry.attributes.position.count;
  const c = new Float32Array(n * 3);
  const g = new Float32Array(n);
  const p = geometry.attributes.position;
  const nr = geometry.attributes.normal;
  for (let i = 0; i < n; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    c.set(col(x, y, z, nr.getY(i)), i * 3);
    g[i] = glow(x, y, z, nr.getY(i));
  }
  geometry.setAttribute('aCol', new THREE.BufferAttribute(c, 3));
  geometry.setAttribute('aGlow', new THREE.BufferAttribute(g, 1));
  geometry.setAttribute('aSpot', new THREE.BufferAttribute(new Float32Array(n).fill(spots), 1));
  geometry.deleteAttribute('uv');
  return geometry;
}

// A giant mushroom, one unit tall: a bent stalk and a domed cap with glowing gills and spots.
// The same shape comes in two levels of detail: `seg` lathe segments for the cap.
function mushroomShape(rng) {
  return {
    capR: rng.range(0.32, 0.5),
    capY: rng.range(0.72, 0.85),
    capH: rng.range(0.12, 0.24),
    bend: rng.range(-0.25, 0.25),
  };
}

function mushroomGeometry({ shape, P, moonDir, moonLight, seg = 20 }) {
  const { capR, capY, capH, bend } = shape;
  const stalkPts = [];
  for (let i = 0; i <= 7; i++) {
    const t = i / 7;
    stalkPts.push(new THREE.Vector2(0.05 + 0.035 * (1 - t) + 0.03 * Math.pow(1 - t, 6), t * capY));
  }
  const stalk = new THREE.LatheGeometry(stalkPts, Math.max(6, Math.round(seg * 0.4)));
  const capPts = [];
  for (let i = 0; i <= 5; i++) {
    const t = i / 5; // underside: from the stalk out to the rim
    capPts.push(new THREE.Vector2(0.06 + (capR - 0.06) * t, capY + 0.02 * (1 - t) - 0.025 * Math.sin(t * Math.PI)));
  }
  for (let i = 1; i <= 8; i++) {
    const t = i / 8; // top: from the rim up over the dome
    const a = (t * Math.PI) / 2;
    capPts.push(new THREE.Vector2(Math.max(capR * Math.cos(a), 0.001), capY + capH * Math.sin(a) + 0.015 * Math.sin(t * Math.PI)));
  }
  const cap = new THREE.LatheGeometry(capPts, seg);
  const shade = (base, ny) => {
    const k = Math.max(0, ny * moonDir.y) + 0.3;
    return base.map((c, i) => c * (moonLight[i] * k + 0.03));
  };
  const stalkCol = lin(P.stalk, 0.6);
  const capCol = lin(P.cap, 1.0);
  // Glow: the stalk brightens towards the gills, which shine strongest; the cap itself is a dim,
  // translucent dome with bright spots and a lit rim, so every mushroom reads as a lantern.
  tag(stalk, () => shade(stalkCol, 0.4), (x, y) => 0.12 + 0.9 * smoothstep(capY - 0.3, capY, y));
  tag(
    cap,
    (x, y, z, ny) => shade(ny < 0 ? capCol.map((c) => c * 0.6) : capCol, ny),
    (x, y, z, ny) => {
      if (ny < 0.05) return 2.6 * (0.55 + 0.45 * Math.abs(Math.sin(Math.atan2(z, x) * 26))); // gills
      return 0.14 + smoothstep(capR * 0.75, capR, Math.hypot(x, z)) * 0.7;
    },
    1,
  );
  const g = mergeGeometries([stalk, cap]);
  stalk.dispose();
  cap.dispose();
  // Bend the whole mushroom a little.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + bend * p.getY(i) * p.getY(i));
  return g;
}

// A tuft of thin reeds with glowing bulbs on top, one unit tall. Far tufts get simpler bulbs.
function reedGeometry(P, round = true) {
  const parts = [];
  const dark = lin(P.soil, 0.6);
  for (let i = 0; i < 3; i++) {
    const h = 0.7 + i * 0.15;
    const a = i * 2.1;
    const stem = new THREE.ConeGeometry(0.018, h, 3, 1, true).toNonIndexed();
    stem.translate(0, h / 2, 0);
    stem.rotateZ(0.14 * Math.cos(a));
    stem.rotateX(0.14 * Math.sin(a));
    const bulb = round ? new THREE.IcosahedronGeometry(0.035 + i * 0.008, 0) : new THREE.OctahedronGeometry(0.04 + i * 0.009, 0);
    bulb.translate(0, h, 0);
    bulb.rotateZ(0.14 * Math.cos(a));
    bulb.rotateX(0.14 * Math.sin(a));
    tag(stem, () => dark, (x, y) => 0.08 + 0.5 * y * y);
    tag(bulb, () => dark, () => 3.2);
    parts.push(stem, bulb);
  }
  const g = mergeGeometries(parts);
  parts.forEach((x) => x.dispose());
  return g;
}

// A flat patch of glowing lichen, one unit across: bright in the middle, fading to its rim.
function lichenGeometry() {
  const g = new THREE.CircleGeometry(0.5, 9);
  g.rotateX(-Math.PI / 2);
  return tag(g, () => [0, 0, 0], (x, y, z) => 0.9 * smoothstep(0.5, 0.0, Math.hypot(x, z)));
}

// The two glow colours, evened out to the same brightness, so that a green or gold palette
// doesn't burn out where a magenta one barely shows.
function glowColors(P) {
  return [P.glowA, P.glowB].map((hex) => {
    const c = new THREE.Color(hex);
    return c.multiplyScalar(0.42 / (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b));
  });
}

// `additive` makes a glow-only variant that just adds light (for lichen on the ground).
function floraMaterial(atmo, P, { additive = false } = {}) {
  const [glowA, glowB] = glowColors(P);
  return new THREE.ShaderMaterial({
    name: additive ? 'FloraGlow' : 'Flora',
    defines: additive ? { ADDITIVE: 1 } : {},
    uniforms: {
      ...atmo.uniforms,
      uGlowA: { value: glowA },
      uGlowB: { value: glowB },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCol;
      attribute float aGlow;
      attribute float aSpot;
      attribute float aSeed;
      uniform float uTime;
      uniform vec3 uGlowA;
      uniform vec3 uGlowB;
      varying vec3 vBase;
      varying vec3 vGlow;
      varying float vGlowAmt;
      varying float vSpot;
      varying vec3 vLocal;
      varying float vSeed;
      varying vec3 vViewPos;
      varying vec3 vNormalV;
      void main() {
        vNormalV = mat3(viewMatrix) * (mat3(modelMatrix) * (mat3(instanceMatrix) * normal));
        float h = aSeed;
        vec3 p = position;
        p.x += sin(uTime * (0.5 + 0.3 * h) + h * 20.0) * 0.03 * p.y * p.y;
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        float pulse = 0.7 + 0.3 * sin(uTime * (0.35 + 0.5 * h) + h * 31.0);
        vec3 glow = h < 0.5 ? uGlowA : uGlowB;
        vBase = aCol * (0.8 + 0.4 * h);
        vGlow = glow * pulse;
        vGlowAmt = aGlow;
        vSpot = aSpot;
        vLocal = position;
        vSeed = h;
        vec4 mv = viewMatrix * wp;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      varying vec3 vBase;
      varying vec3 vGlow;
      varying float vGlowAmt;
      varying float vSpot;
      varying vec3 vLocal;
      varying float vSeed;
      varying vec3 vViewPos;
      varying vec3 vNormalV;
      void main() {
        vec3 col = vBase + vGlow * vGlowAmt;
        #ifndef ADDITIVE
          // how squarely this point faces us: 1 in the middle of a stalk or a cap, 0 at its outline
          vec3 n = vNormalV / max(length(vNormalV), 1e-4);
          float facing = abs(dot(n, vViewPos)) / max(length(vViewPos), 1e-3);
          float around = atan(vLocal.z, vLocal.x + 1e-5);
          float fw = length(fwidth(vLocal));
          float near = smoothstep(0.03, 0.006, fw);
          if (vSpot > 0.5) {
            // Glowing spots on the caps, big ones and freckles, brightest in their middles; where they
            // would shrink below a pixel they fade to their average instead of shimmering.
            vec3 sp = vLocal * 17.0 + vSeed * 41.0;
            float a = dsNoise3(sp);
            float b = dsNoise3(sp * 2.3 + 7.0);
            float sharp = smoothstep(0.62, 0.7, a) * (0.55 + 3.0 * max(a - 0.62, 0.0)) + 0.6 * smoothstep(0.7, 0.76, b);
            float spot = mix(0.14, sharp, smoothstep(0.7, 0.25, length(fwidth(sp))));
            // light shines through the thin flesh in faint ribs, and gathers at the outline
            float ribs = 0.5 + 0.5 * sin(around * 38.0 + vSeed * 9.0);
            float rim = 1.0 - facing;
            col += vGlow * (spot * 2.2 + rim * rim * 0.55 + 0.12 * ribs * near) + vBase * (facing - 0.5) * 0.8;
          } else {
            // stalks: round, fibrous, their skin lit from inside where it is thinnest
            float fibre = dsNoise(vec2(around * 6.0 + vSeed * 30.0, vLocal.y * 5.0)) * 0.6 + dsNoise(vec2(around * 15.0, vLocal.y * 14.0 + vSeed * 9.0)) * 0.4;
            float roundness = 0.3 + 0.85 * facing;
            col *= roundness * mix(1.0, 0.55 + 0.9 * fibre, near);
            col += vGlow * near * smoothstep(0.66, 0.85, fibre) * 0.22 * vGlowAmt;
          }
        #endif
        #ifdef ADDITIVE
          // Pure added light: the mist only dims it (fogging black gives the fog's own share).
          gl_FragColor = vec4(atmoFog(col, vViewPos) - atmoFog(vec3(0.0), vViewPos), 1.0);
        #else
          // Glow keeps more of its colour through the mist than plain surfaces do.
          vec3 fogged = atmoFog(col, vViewPos);
          gl_FragColor = vec4(mix(fogged, col, 0.35 * smoothstep(0.4, 2.0, max(col.r, max(col.g, col.b)))), 1.0);
        #endif
      }`,
    ...(additive ? { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } : {}),
  });
}

// A soft halo around the moon, drawn as a camera-facing quad far away: it lights the sky
// around the moon and silhouettes the hills, without leaning on bloom (which would also
// blow every star up into a blob).
function moonHalo(dir, color) {
  const material = new THREE.ShaderMaterial({
    name: 'MoonHalo',
    uniforms: { uDir: { value: dir.clone().normalize() }, uColor: { value: new THREE.Color(...color) } },
    vertexShader: /* glsl */ `
      uniform vec3 uDir;
      varying vec2 vUv;
      void main() {
        vUv = position.xy;
        vec4 mv = viewMatrix * vec4(cameraPosition + uDir * 8000.0, 1.0);
        mv.xy += position.xy * 2600.0;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float r = length(vUv);
        float a = exp(-r * r * 5.0) * 0.55 + exp(-r * 14.0) * 0.6;
        gl_FragColor = vec4(uColor * a * smoothstep(1.0, 0.7, r), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -900;
  return mesh;
}

// Pick spots on the ground: `accept` filters them by place and size. Returns [{ x, z, k, seed }].
function pickSpots({ count, rng, area, accept, minScale, maxScale }) {
  const spots = [];
  for (let tries = 0; tries < count * 12 && spots.length < count; tries++) {
    const x = rng.range(area[0], area[1]);
    const z = rng.range(area[2], area[3]);
    const k = rng.range(minScale, maxScale);
    if (accept(x, z, k, rng)) spots.push({ x, z, k, seed: rng.next() });
  }
  return spots;
}

// One instanced mesh standing on the ground at the given spots, each with a random turn.
function plant({ geometry, material, spots, rng, heightAt, lift = 0 }) {
  // Each instance carries its own seed: it picks the glow colour and the pulse, and the ground
  // pools baked under the mushrooms read the same seed so their colours match.
  const seeds = new Float32Array(Math.max(spots.length, 1));
  spots.forEach((sp, i) => (seeds[i] = sp.seed));
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(spots.length, 1));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  spots.forEach(({ x, z, k }, i) => {
    p.set(x, heightAt(x, z) - k * 0.02 + lift, z);
    e.set(rng.range(-0.06, 0.06), rng.range(0, Math.PI * 2), rng.range(-0.06, 0.06));
    q.setFromEuler(e);
    s.set(k, k, k);
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.count = spots.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const PondShader = {
  name: 'Pond',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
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
      vec2 rip = vec2(dsNoise(p * 0.08 + vec2(uTime * 0.15, 0.0)) - 0.5, dsNoise(p * 0.08 + vec2(5.0, uTime * 0.12)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.3 - uTime * 0.3) - 0.5, dsNoise(p * 0.3 + 9.0 + uTime * 0.25) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.025 * exp(-dist / 600.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);
      vec3 col = refl * mix(0.6, 0.95, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'lumen-grove',
  title: 'Lumen Grove',
  subtitle: 'A glowing alien forest under a crescent moon',
  swatch: ['#38f0ff', '#2a0f4a'],
  seed: 17,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-12, 12);
    const moonAz = look + rng.sign() * rng.range(12, 24);
    const moonDir = sunDirection(moonAz, rng.range(11, 17));
    // The real sun sits just below the horizon off to one side: it lights the moon's crescent
    // and leaves a last violet glow along that part of the sky.
    const sunDir = sunDirection(moonAz + rng.sign() * rng.range(60, 90), -rng.range(6, 12));
    const ox = rng.range(0, 1000);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.5,
      sunDir,
      sunColor: [P.after, 1],
      glow: [0.35, 4, 0, 0.5],
      horizonGlow: 0.6,
      fog: { density: 0.0011, falloff: 0.02, base: 0, tint: [P.fog, 0.7], noise: [0.6, 0.012, 0.02, 0.008] },
      clouds: { cover: 0 },
      stars: 0.6,
      milkyWay: 1.0,
      milkyAxis: new THREE.Vector3(rng.range(-0.7, 0.7), 0.4, rng.range(0.3, 1)),
      aurora: { strength: 0 },
      moon: { dir: moonDir, color: [P.moon, 1.5], sizeDeg: rng.range(2.0, 2.6), phase: rng.range(0.55, 0.85) },
    });
    scene.add(moonHalo(moonDir, lin(P.moon, 0.055)));

    // --- Ground: soft hills around a valley that runs ahead of us, with a pond in it.
    // The camera drifts along the valley floor towards the pond (`along` -110 .. -20).
    const fwd = heading(look);
    const side = heading(look + 90);
    const alongOf = (x, z) => x * fwd.x + z * fwd.z;
    const acrossOf = (x, z) => x * side.x + z * side.z;
    const CAM = [-110, -20];
    const fromPath = (x, z) => {
      const a = alongOf(x, z);
      return Math.hypot(a - Math.min(Math.max(a, CAM[0]), CAM[1]), acrossOf(x, z));
    };
    const pond = { x: fwd.x * 125, z: fwd.z * 125, R: rng.range(90, 115) };
    const height = (x, z) => {
      const along = alongOf(x, z);
      // The valley meanders only beyond the pond, so the camera's stretch stays on its floor.
      const across = acrossOf(x, z) + fbm2(noise, along / 400 + ox, 0.5, 3) * 90 * smoothstep(0, 400, along);
      const valley = smoothstep(40, 260, Math.abs(across));
      const hills = (fbm2(noise, x / 380 + ox, z / 380, 5) * 0.5 + 0.5) * 120 + Math.pow(Math.max(0, fbm2(noise, x / 900, z / 900 + ox, 3)), 2) * 300;
      const bumps = fbm2(noise, x / 40 - ox, z / 40, 3) * 1.5;
      const pd = Math.hypot((x - pond.x) * 0.8, z - pond.z) / pond.R + fbm2(noise, x / 70, z / 70 + ox, 2) * 0.25;
      const carve = smoothstep(1.3, 0.4, pd) * 7;
      return 3 + valley * hills + bumps - carve;
    };

    const moonLight = lin(P.moon, 0.45);
    const terrain = buildTerrain({
      atmo,
      size: 3600,
      segments: 256,
      center: [fwd.x * 700, fwd.z * 700],
      height,
      albedo: () => lin(P.soil, 0.8),
      sunDir: moonDir,
      sun: moonLight,
      sky: lin(P.horizon, 0.35),
      ground: lin(P.ground, 0.2),
      rim: lin(P.after, 0.1),
      shadowSoftness: 8,
      aoStrength: 0.02,
    });
    // Threads of light run through the soil, with slow pulses travelling along them.
    const [threadA, threadB] = glowColors(P);
    terrain.mesh.material.dispose();
    terrain.mesh.material = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'lumen-ground',
      uniforms: { uThreadA: { value: threadA }, uThreadB: { value: threadB } },
      pars: 'uniform vec3 uThreadA;\nuniform vec3 uThreadB;',
      code: /* glsl */ `
      {
        vec2 p = vWPos.xz;
        float d = length(vWPos - cameraPosition);
        float fw = max(max(fwidth(p.x), fwidth(p.y)), 1e-4);
        diffuseColor.rgb *= 0.6 + 0.8 * dsNoise(p * 0.7) * (0.6 + 0.8 * dsNoise(p * 2.9));
        float keep = 1.0 - smoothstep(110.0, 260.0, d);
        if (keep > 0.0) {
          vec2 q = p * 0.055 + 0.35 * vec2(dsNoise(p * 0.11), dsNoise(p * 0.11 + 7.0));
          float a = abs(dsNoise(q) - 0.5);
          float b = abs(dsNoise(q * 2.3 + 11.0) - 0.5);
          float wa = 0.006 + fw * 0.03;
          float wb = 0.009 + fw * 0.07;
          float net = (1.0 - smoothstep(0.0, wa, a)) * 0.006 / wa + 0.6 * (1.0 - smoothstep(0.0, wb, b)) * 0.009 / wb;
          // the threads come and go, like roots dipping under the soil
          net *= smoothstep(0.38, 0.72, dsNoise(p * 0.16 + 31.0) * 0.65 + dsNoise(p * 0.55 + 3.0) * 0.35) * 1.5;
          float halo = exp(-a * 60.0) * 0.07 + exp(-b * 45.0) * 0.05;
          float pulse = 0.3 + 1.5 * pow(max(0.5 + 0.5 * sin(dsNoise(p * 0.03) * 24.0 + (p.x + p.y) * 0.05 - uTime * 0.7), 0.0), 5.0);
          vec3 hue = mix(uThreadA, uThreadB, smoothstep(0.35, 0.65, dsNoise(p * 0.021 + 3.0)));
          diffuseColor.rgb += hue * (net * 0.8 + halo) * pulse * keep * smoothstep(0.25, 0.55, dsNoise(p * 0.035 + 19.0));
        }
      }`,
    });
    scene.add(terrain.mesh);

    // --- Flora: three mushroom shapes, each in three sizes (and levels of detail), plus reeds.
    const material = floraMaterial(atmo, P);
    const inPond = (x, z) => terrain.heightAt(x, z) < 0.8;
    const flat = (x, z) => terrain.normalAt(x, z)[1] > 0.85;
    // Keep a corridor from the camera to the pond open, so the view always reaches the water.
    const inView = (x, z, k) => {
      const a = alongOf(x, z);
      return a > -260 && a < 170 && Math.abs(acrossOf(x, z)) < k * 0.5 + 28;
    };
    // How a mushroom of height k sits in the frame, seen from the end of the camera's path (the
    // closest it gets): its horizontal angle off the view axis (to the cap's outer edge) and the
    // angle up to its top.
    const camEye = terrain.heightAt(fwd.x * CAM[1], fwd.z * CAM[1]) + 9;
    const framing = (x, z, k) => {
      const da = alongOf(x, z) - CAM[1];
      const dist = Math.hypot(da, acrossOf(x, z));
      return {
        side: Math.atan2(Math.abs(acrossOf(x, z)) + k * 0.5, da) / DEG,
        top: Math.atan2(terrain.heightAt(x, z) + k * 1.05 - camEye, dist) / DEG,
      };
    };
    const shapes = [0, 1, 2].map(() => mushroomShape(rng));
    const mushroom = (shape, seg) => mushroomGeometry({ shape, P, moonDir, moonLight, seg });
    const pools = []; // light the big ones throw on the ground
    const unreflected = []; // small things the pond's reflection can do without
    const groups = { giant: [[], [], []], big: [[], [], []], small: [[], [], []] };

    // Giants: a few huge lanterns on both sides of the valley that frame the pond.
    const giants = [];
    for (const sideSign of [-1, 1]) {
      const n = 2 + (rng.next() < 0.5 ? 1 : 0);
      for (let tries = 0, made = 0; tries < 120 && made < n; tries++) {
        // Placed so that the whole mushroom, cap and all, stays inside the frame.
        const a = rng.range(0, 380);
        const c = sideSign * rng.range(60, 230);
        const x = fwd.x * a + side.x * c;
        const z = fwd.z * a + side.z * c;
        const k = rng.range(40, 68);
        if (inPond(x, z) || fromPath(x, z) < k * 2.2 || inView(x, z, k)) continue;
        const f = framing(x, z, k);
        if (f.side > 30 || f.top > 16) continue;
        if (giants.some((g) => Math.hypot(g.x - x, g.z - z) < (g.k + k) * 0.5)) continue;
        giants.push({ x, z, k, seed: rng.next() });
        made++;
      }
    }
    giants.forEach((g, i) => groups.giant[i % 3].push(g));

    for (let v = 0; v < 3; v++) {
      groups.big[v] = pickSpots({
        count: 70,
        rng,
        area: [-1500, 1500, -1500, 1500].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 600),
        minScale: 12,
        maxScale: 36,
        accept: (x, z, k, r) => {
          if (inPond(x, z) || !flat(x, z) || inView(x, z, k) || fromPath(x, z) < k * 2.5) return false;
          if (framing(x, z, k).top > 17) return false; // no caps cut by the top of the frame
          if (giants.some((g) => Math.hypot(g.x - x, g.z - z) < (g.k + k) * 0.45)) return false;
          const d = Math.hypot(x, z);
          return noise.noise(x / 220 + ox, z / 220) > -0.25 && r.next() < 1.5 - d / 1700;
        },
      });
      // Clusters of small mushrooms around the near meadows and the shore.
      groups.small[v] = pickSpots({
        count: 200,
        rng,
        area: [-550, 550, -550, 550].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 60),
        minScale: 1.4,
        maxScale: 5,
        accept: (x, z, k) => !inPond(x, z) && fromPath(x, z) > k * 4 + 8 && noise.noise(x / 45 + v * 7, z / 45 - ox) > 0.22,
      });
    }

    for (let v = 0; v < 3; v++) {
      for (const [cls, seg] of [
        ['giant', 24],
        ['big', 14],
        ['small', 8],
      ]) {
        const spots = groups[cls][v];
        if (!spots.length) continue;
        const mesh = plant({ geometry: mushroom(shapes[v], seg), material, spots, rng, heightAt: terrain.heightAt });
        scene.add(mesh);
        if (cls === 'small') unreflected.push(mesh);
        if (cls !== 'small') spots.forEach((p) => pools.push({ ...p, r: p.k * (cls === 'giant' ? 1.4 : 1.1), w: cls === 'giant' ? 0.4 : 0.22 }));
        else spots.forEach((p) => pools.push({ ...p, r: p.k * 3.5, w: 0.06 }));
      }
    }

    // A closer cast along the way you drift: groups of mushrooms a few times your height on both sides.
    for (let v = 0; v < 3; v++) {
      const spots = [];
      for (let i = 0; i < 9; i++) {
        const a = -96 + (i * 3 + v) * 8.5 + rng.range(-4, 4);
        const c = ((i + v) % 2 ? 1 : -1) * rng.range(17, 46);
        const n = 1 + Math.floor(rng.next() * 3);
        const seed = rng.next();
        for (let j = 0; j < n; j++) {
          const ca = c + rng.range(-5, 5) * Math.min(j, 1);
          const aa = a + rng.range(-5, 5) * Math.min(j, 1);
          const x = fwd.x * aa + side.x * ca;
          const z = fwd.z * aa + side.z * ca;
          const k = rng.range(6.5, 13) * (j ? 0.55 : 1);
          if (inPond(x, z) || Math.abs(ca) < k * 0.5 + 9) continue;
          spots.push({ x, z, k, seed });
        }
      }
      const mesh = plant({ geometry: mushroom(shapes[v], 28), material, spots, rng, heightAt: terrain.heightAt });
      scene.add(mesh);
      unreflected.push(mesh);
      spots.forEach((p) => pools.push({ ...p, r: p.k * 1.8, w: 0.13 }));
    }

    // Undergrowth lit from within: ferns with glowing tips, and a sward of fine glowing grass that
    // moves in the night air.
    glowColors(P).forEach((g, i) => {
      const glow = [g.r, g.g, g.b];
      const inner = { sunDir: new THREE.Vector3(0, 1, 0), sun: glow.map((q) => q * 0.12), sky: glow.map((q) => q * 0.7), ground: glow.map((q) => q * 0.08) };
      const fern = frondPlant({ rng, light: inner, dark: mix3(lin(P.soil, 0.25), [0, 0, 0], 0.3), leaf: [0.6, 0.6, 0.6], fronds: 15, rings: 3, width: 0.12, steps: 6, rise: [0.4, 0.95], arch: 1.7 });
      const spots = [];
      for (let tries = 0; tries < 2600 && spots.length < 230; tries++) {
        const a = rng.range(-105, 60);
        const c = rng.sign() * (7 + 78 * rng.next() ** 1.6);
        const x = fwd.x * a + side.x * c;
        const z = fwd.z * a + side.z * c;
        if (inPond(x, z) || noise.noise(x / 26 + ox + i * 31, z / 26) < 0.02) continue;
        spots.push({ x, z, k: rng.range(1.6, 4.6), yaw: rng.range(0, 6.28), tint: rng.range(0.25, 0.9) });
      }
      const mesh = plantLeaves(fern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 15, base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.04, speed: 0.7, height: 1, key: `lumen-fern${i}` }) }), spots, terrain.heightAt, { rng, tilt: 0.12 });
      scene.add(mesh);
      unreflected.push(mesh);
      spots.forEach((p) => pools.push({ x: p.x, z: p.z, k: p.k, seed: i ? 0.9 : 0.1, r: p.k * 1.4, w: 0.012 }));
    });
    {
      const [gA, gB] = glowColors(P).map((c) => [c.r, c.g, c.b]);
      const spots = [];
      for (let tries = 0; tries < 90000 && spots.length < 34000; tries++) {
        const a = rng.range(-112, 45);
        const c = rng.sign() * 95 * rng.next() ** 1.7;
        const x = fwd.x * a + side.x * c;
        const z = fwd.z * a + side.z * c;
        const n = noise.noise(x / 24 + ox, z / 24 - 8);
        if (n < -0.42 + rng.range(-0.25, 0.25) || inPond(x, z)) continue;
        const an = rng.range(0, 6.283);
        const hue = smoothstep(-0.35, 0.35, noise.noise(x / 44 - ox, z / 44));
        const k = rng.range(0.05, 0.36) * (rng.next() < 0.05 ? 3 : 1);
        spots.push({ x, y: terrain.heightAt(x, z) - 0.03, z, seed: rng.next(), lx: Math.cos(an) * 0.4, lz: Math.sin(an) * 0.4, h: rng.range(0.5, 1.5) * (0.8 + 0.5 * n), w: 0.03, c: mix3(gA, gB, hue).map((q) => q * k) });
      }
      const grass = createStalks({ atmo, spots, kind: 'grass', foot: lin(P.soil, 0.3), sun: [0, 0, 0], sky: [1, 1, 1], segments: 2, gust: [side.x, side.z, 0.22, 0.6], facing: 0.7 });
      scene.add(grass.object);
      unreflected.push(grass.object);
      addUpdater(grass.update);
    }

    const reedSpots = pickSpots({
      count: 3000,
      rng,
      area: [-900, 900, -900, 900].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 250),
      minScale: 2.5,
      maxScale: 6,
      accept: (x, z) => {
        if (fromPath(x, z) < 9) return false;
        const h = terrain.heightAt(x, z);
        if (h < 0.4) return false;
        const shore = h < 4 ? 0.9 : 0;
        return noise.noise(x / 35 - ox, z / 35) + shore > 0.25;
      },
    });
    const farSpots = reedSpots.filter((p) => fromPath(p.x, p.z) > 120);
    scene.add(plant({ geometry: reedGeometry(P, false), material, spots: farSpots, rng, heightAt: terrain.heightAt }));
    // Near tufts, plus a denser scatter over the near meadow, where the foreground would otherwise be bare.
    const nearSpots = reedSpots.filter((p) => fromPath(p.x, p.z) <= 120);
    nearSpots.push(
      ...pickSpots({
        count: 900,
        rng,
        area: [-200, 200, -200, 200].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 10),
        minScale: 2,
        maxScale: 4.5,
        accept: (x, z) => !inPond(x, z) && fromPath(x, z) > 9 && noise.noise(x / 30 + ox, z / 30 - 5) > 0.0,
      }),
    );
    scene.add(plant({ geometry: reedGeometry(P), material, spots: nearSpots, rng, heightAt: terrain.heightAt }));

    // Glowing lichen sprinkled over the near meadow and the shore, so the foreground glitters.
    const lichenSpots = pickSpots({
      count: 4000,
      rng,
      area: [-220, 220, -220, 220].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 20),
      minScale: 0.6,
      maxScale: 2.0,
      accept: (x, z) => !inPond(x, z) && fromPath(x, z) > 3 && noise.noise(x / 22 + ox, z / 22) > 0.15,
    });
    const lichen = plant({ geometry: lichenGeometry(), material: floraMaterial(atmo, P, { additive: true }), spots: lichenSpots, rng, heightAt: terrain.heightAt, lift: 0.25 });
    lichen.renderOrder = 2;
    scene.add(lichen);
    unreflected.push(lichen);

    // --- Bake glow onto the ground: pools of light under the mushrooms, glowing moss.
    const col = terrain.mesh.geometry.attributes.color;
    const pos = terrain.mesh.geometry.attributes.position;
    const [gA, gB] = glowColors(P).map((c) => [c.r, c.g, c.b]);
    const moss = lin(P.moss);
    const CELL = 120;
    const grid = new Map();
    for (const s of pools) {
      const k = `${Math.floor(s.x / CELL)},${Math.floor(s.z / CELL)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(s);
    }
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const add = [0, 0, 0];
      const ci = Math.floor(x / CELL);
      const cj = Math.floor(z / CELL);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++) {
          const list = grid.get(`${ci + a},${cj + b}`);
          if (!list) continue;
          for (const s of list) {
            const w = s.w * Math.exp(-((x - s.x) ** 2 + (z - s.z) ** 2) / (s.r * s.r));
            if (w < 1e-3) continue;
            const g = s.seed < 0.5 ? gA : gB;
            for (let j = 0; j < 3; j++) add[j] += g[j] * w;
          }
        }
      // Overlapping pools add up softly instead of burning the hillsides white.
      for (let j = 0; j < 3; j++) add[j] /= 1 + add[j] * 2;
      const m = smoothstep(0.3, 0.6, noise.noise(x / 18 + ox, z / 18)) * smoothstep(-0.1, 0.4, noise.noise(x / 120, z / 120 - ox)) * 0.18;
      col.setXYZ(i, col.getX(i) + add[0] + moss[0] * m, col.getY(i) + add[1] + moss[1] * m, col.getZ(i) + add[2] + moss[2] * m);
    }
    col.needsUpdate = true;

    // --- The pond.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(pond.R * 3.2, pond.R * 3.2), {
      shader: PondShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.003,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(...lin(P.fog, 0.04));
    water.rotation.x = -Math.PI / 2;
    water.position.set(pond.x, 0, pond.z);
    scene.add(water);
    // The reflection only shows what stands around the water and the sky: skip the small near
    // mushrooms, lichen and spores in that pass, which saves most of its cost.
    const reflect = water.onBeforeRender;
    water.onBeforeRender = (...args) => {
      for (const o of unreflected) o.visible = false;
      reflect.apply(water, args);
      for (const o of unreflected) o.visible = true;
    };

    // --- Spores in two colours, drifting upwards.
    for (const [c, n] of [
      [P.glowA, 700],
      [P.glowB, 450],
    ]) {
      const spores = createParticles({
        rng,
        count: n,
        box: [180, 60, 180],
        color: [c, 2.4],
        size: 0.22,
        velocity: [0.15, 0.35, 0.1],
        sway: 1.6,
        twinkle: 0.8,
        opacity: 0.9,
      });
      scene.add(spores.object);
      unreflected.push(spores.object);
      addUpdater(spores.update);
    }

    const groundAt = (x, z) => Math.max(terrain.heightAt(x, z), 0.5);
    let smoothY = null;
    return {
      post: {
        exposure: 1.1,
        // A high bloom threshold: the glowing flora and the moon bloom, the stars stay pin-sharp.
        bloom: [0.65, 0.55, 1.0],
        vignette: 0.4,
        grade: { contrast: 1.08, saturation: 1.12, lift: P.lift },
      },
      cameraAt(t, pos, target) {
        const along = CAM[0] + ((CAM[1] - CAM[0]) / 2) * (1 - Math.cos(t * 0.006));
        const x = fwd.x * along + side.x * Math.sin(t * 0.011) * 6;
        const z = fwd.z * along + side.z * Math.sin(t * 0.011) * 6;
        const y = groundAt(x, z) + 9;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, Math.max(smoothY, y - 2), z);
        // On a tall, narrow screen the view turns part way towards the moon to keep it in frame.
        const narrow = smoothstep(1.4, 0.6, camera.aspect);
        const aim = heading(look + (moonAz - look) * 0.65 * narrow + Math.sin(t * 0.013) * (10 - 6 * narrow));
        // A touch below level: the pond and its reflections fill the lower half of the view.
        target.set(pos.x + aim.x * 300, pos.y - 9 + Math.sin(t * 0.017) * 4, pos.z + aim.z * 300);
      },
    };
  },
};
