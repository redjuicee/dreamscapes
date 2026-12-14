import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// An alien forest at night: giant glowing mushrooms, reeds tipped with light, glowing moss,
// drifting spores and a still pond that mirrors it all, under a huge crescent moon.

const PALETTES = [
  {
    // cyan and magenta
    zenith: '#04021a', horizon: '#1d1046', ground: '#05030c', moon: '#c4f4ff', after: '#5a2a8a', fog: '#16264e',
    glowA: '#2ee8ff', glowB: '#ff4fd8', moss: '#2ee8c8', soil: '#1a1830', cap: '#3a2a6a', stalk: '#c8c0e8',
  },
  {
    // emerald and gold
    zenith: '#020914', horizon: '#0c2a30', ground: '#020605', moon: '#ffe8c8', after: '#2a6a5a', fog: '#0e2a2e',
    glowA: '#4dff9a', glowB: '#ffcf4a', moss: '#6dff8a', soil: '#141c18', cap: '#24443a', stalk: '#d8e8c8',
  },
  {
    // violet and ice blue
    zenith: '#06021a', horizon: '#2a1244', ground: '#05020c', moon: '#ffd4f0', after: '#8a2a6a', fog: '#24164a',
    glowA: '#8a7aff', glowB: '#3ad8ff', moss: '#7a8aff', soil: '#1c1628', cap: '#4a2a5a', stalk: '#e0c8f0',
  },
];

// Attach the two per-vertex channels the flora shader reads: base colour and glow amount.
function tag(geometry, col, glow) {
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
  geometry.deleteAttribute('uv');
  return geometry;
}

// A giant mushroom, one unit tall: a bent stalk and a domed cap with glowing gills and spots.
function mushroomGeometry({ rng, noise, P, moonDir, moonLight }) {
  const capR = rng.range(0.32, 0.5);
  const capY = rng.range(0.72, 0.85);
  const capH = rng.range(0.12, 0.24);
  const bend = rng.range(-0.25, 0.25);
  const stalkPts = [];
  for (let i = 0; i <= 7; i++) {
    const t = i / 7;
    stalkPts.push(new THREE.Vector2(0.05 + 0.035 * (1 - t) + 0.03 * Math.pow(1 - t, 6), t * capY));
  }
  const stalk = new THREE.LatheGeometry(stalkPts, 8);
  const capPts = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6; // underside: from the stalk out to the rim
    capPts.push(new THREE.Vector2(0.06 + (capR - 0.06) * t, capY + 0.02 * (1 - t) - 0.025 * Math.sin(t * Math.PI)));
  }
  for (let i = 1; i <= 9; i++) {
    const t = i / 9; // top: from the rim up over the dome
    const a = (t * Math.PI) / 2;
    capPts.push(new THREE.Vector2(Math.max(capR * Math.cos(a), 0.001), capY + capH * Math.sin(a) + 0.015 * Math.sin(t * Math.PI)));
  }
  const cap = new THREE.LatheGeometry(capPts, 20);
  const so = rng.range(0, 100);
  const shade = (base, ny) => {
    const k = Math.max(0, ny * moonDir.y) + 0.25;
    return base.map((c, i) => c * (moonLight[i] * k + 0.02));
  };
  const stalkCol = lin(P.stalk, 0.6);
  const capCol = lin(P.cap, 0.9);
  tag(stalk, (x, y, z, ny) => shade(stalkCol, 0.4), (x, y) => 0.08 + 0.5 * smoothstep(capY - 0.25, capY, y));
  tag(
    cap,
    (x, y, z, ny) => shade(ny < 0 ? capCol.map((c) => c * 0.6) : capCol, ny),
    (x, y, z, ny) => {
      if (ny < 0.05) return 1.6 * (0.55 + 0.45 * Math.abs(Math.sin(Math.atan2(z, x) * 26))); // gills
      const spot = noise.noise3d(x * 14 + so, y * 14, z * 14);
      return smoothstep(0.45, 0.7, spot) * 1.3 + smoothstep(capR * 0.85, capR, Math.hypot(x, z)) * 0.5;
    },
  );
  const g = mergeGeometries([stalk, cap]);
  stalk.dispose();
  cap.dispose();
  // Bend the whole mushroom a little.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + bend * p.getY(i) * p.getY(i));
  return g;
}

// A thin reed with a glowing bulb on top, one unit tall.
function reedGeometry(P) {
  const parts = [];
  for (let i = 0; i < 3; i++) {
    const h = 0.7 + i * 0.15;
    const a = i * 2.1;
    const stem = new THREE.ConeGeometry(0.018, h, 4, 1, true).toNonIndexed();
    stem.translate(0, h / 2, 0);
    stem.rotateZ(0.12 * Math.cos(a));
    stem.rotateX(0.12 * Math.sin(a));
    const bulb = new THREE.IcosahedronGeometry(0.035 + i * 0.008, 0);
    bulb.translate(0, h, 0);
    bulb.rotateZ(0.12 * Math.cos(a));
    bulb.rotateX(0.12 * Math.sin(a));
    const dark = lin(P.soil, 0.6);
    tag(stem, () => dark, (x, y) => 0.06 + 0.25 * y * y);
    tag(bulb, () => dark, () => 2.4);
    parts.push(stem, bulb);
  }
  const g = mergeGeometries(parts);
  parts.forEach((x) => x.dispose());
  return g;
}

function floraMaterial(atmo, P) {
  return new THREE.ShaderMaterial({
    name: 'Flora',
    uniforms: {
      ...atmo.uniforms,
      uGlowA: { value: new THREE.Color(P.glowA) },
      uGlowB: { value: new THREE.Color(P.glowB) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCol;
      attribute float aGlow;
      uniform float uTime;
      uniform vec3 uGlowA;
      uniform vec3 uGlowB;
      varying vec3 vCol;
      varying vec3 vViewPos;
      void main() {
        vec3 o = instanceMatrix[3].xyz;
        float h = fract(sin(dot(o.xz, vec2(12.9898, 78.233))) * 43758.5453);
        vec3 p = position;
        p.x += sin(uTime * (0.5 + 0.3 * h) + h * 20.0) * 0.03 * p.y * p.y;
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        float pulse = 0.6 + 0.4 * sin(uTime * (0.35 + 0.5 * h) + h * 31.0);
        vec3 glow = h < 0.5 ? uGlowA : uGlowB;
        vCol = aCol * (0.8 + 0.4 * h) + glow * aGlow * pulse;
        vec4 mv = viewMatrix * wp;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      varying vec3 vCol;
      varying vec3 vViewPos;
      void main() { gl_FragColor = vec4(atmoFog(vCol, vViewPos), 1.0); }`,
  });
}

// Place instances on the ground with a random turn; returns their positions too.
function scatter({ geometry, material, count, rng, area, heightAt, accept, minScale, maxScale }) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const placed = [];
  for (let tries = 0; tries < count * 12 && placed.length < count; tries++) {
    const x = rng.range(area[0], area[1]);
    const z = rng.range(area[2], area[3]);
    if (!accept(x, z, rng)) continue;
    const k = rng.range(minScale, maxScale);
    p.set(x, heightAt(x, z) - k * 0.02, z);
    e.set(rng.range(-0.06, 0.06), rng.range(0, Math.PI * 2), rng.range(-0.06, 0.06));
    q.setFromEuler(e);
    s.set(k, k, k);
    m.compose(p, q, s);
    mesh.setMatrixAt(placed.length, m);
    placed.push({ x, z, k });
  }
  mesh.count = placed.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return { mesh, placed };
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
      float fres = 0.04 + 0.96 * pow(1.0 - max(V.y, 0.0), 5.0);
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

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-12, 12);
    const moonAz = look + rng.sign() * rng.range(8, 22);
    const moonDir = sunDirection(moonAz, rng.range(16, 26));
    // The real sun sits just below the horizon off to one side: it lights the moon's crescent
    // and leaves a last violet glow along that part of the sky.
    const sunDir = sunDirection(moonAz + rng.sign() * rng.range(60, 90), -rng.range(6, 12));
    const ox = rng.range(0, 1000);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.after, 1],
      glow: [0.35, 4, 0, 0.5],
      horizonGlow: 0.6,
      fog: { density: 0.0016, falloff: 0.022, base: 0, tint: [P.fog, 0.7], noise: [0.6, 0.012, 0.02, 0.008] },
      clouds: { cover: 0 },
      stars: 1.1,
      milkyWay: 0.9,
      milkyAxis: new THREE.Vector3(rng.range(-0.7, 0.7), 0.4, rng.range(0.3, 1)),
      aurora: { strength: 0 },
      moon: { dir: moonDir, color: [P.moon, 2.2], sizeDeg: rng.range(3.5, 5), phase: rng.range(0.7, 1.1) },
    });

    // --- Ground: soft hills around a valley that runs ahead of us, with a pond in it.
    const fwd = heading(look);
    const side = heading(look + 90);
    const pond = { x: fwd.x * 320, z: fwd.z * 320, R: rng.range(110, 150) };
    const height = (x, z) => {
      const along = x * fwd.x + z * fwd.z;
      const across = x * side.x + z * side.z + fbm2(noise, along / 400 + ox, 0.5, 3) * 90;
      const valley = smoothstep(40, 260, Math.abs(across));
      const hills = (fbm2(noise, x / 380 + ox, z / 380, 5) * 0.5 + 0.5) * 120 + Math.pow(Math.max(0, fbm2(noise, x / 900, z / 900 + ox, 3)), 2) * 300;
      const bumps = fbm2(noise, x / 40 - ox, z / 40, 3) * 1.5;
      const pd = Math.hypot((x - pond.x) * 0.8, z - pond.z) / pond.R + fbm2(noise, x / 70, z / 70 + ox, 2) * 0.25;
      const carve = smoothstep(1.3, 0.4, pd) * 7;
      return 3 + valley * hills + bumps - carve;
    };

    const moonLight = lin(P.moon, 0.35);
    const terrain = buildTerrain({
      atmo,
      size: 3600,
      segments: 320,
      center: [fwd.x * 700, fwd.z * 700],
      height,
      albedo: () => lin(P.soil, 0.8),
      sunDir: moonDir,
      sun: moonLight,
      sky: lin(P.horizon, 0.25),
      ground: lin(P.ground, 0.2),
      shadowSoftness: 8,
      aoStrength: 0.02,
    });
    scene.add(terrain.mesh);

    // --- Flora.
    const material = floraMaterial(atmo, P);
    const area = [-1500, 1500, -1500, 1500].map((v, i) => v + (i < 2 ? fwd.x : fwd.z) * 700);
    const camLine = (x, z) => Math.abs(x * side.x + z * side.z) < 14 && x * fwd.x + z * fwd.z > -260 && x * fwd.x + z * fwd.z < 220;
    const inPond = (x, z) => terrain.heightAt(x, z) < 0.6;
    const glowSources = [];
    for (let v = 0; v < 3; v++) {
      const geo = mushroomGeometry({ rng, noise, P, moonDir, moonLight });
      const big = scatter({
        geometry: geo,
        material,
        count: 60,
        rng,
        area,
        heightAt: terrain.heightAt,
        accept: (x, z, r) => {
          if (camLine(x, z) || inPond(x, z)) return false;
          const [, ny] = terrain.normalAt(x, z);
          if (ny < 0.85) return false;
          const d = Math.hypot(x, z);
          return noise.noise(x / 220 + ox, z / 220) > -0.2 && r.next() < 1.4 - d / 1600;
        },
        minScale: 14,
        maxScale: 46,
      });
      scene.add(big.mesh);
      big.placed.forEach((p) => glowSources.push({ ...p, c: v % 2 }));
      const small = scatter({
        geometry: geo,
        material,
        count: 180,
        rng,
        area: [-700, 700, -700, 700].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 200),
        heightAt: terrain.heightAt,
        accept: (x, z) => !camLine(x, z) && !inPond(x, z) && noise.noise(x / 50 + v, z / 50 - ox) > 0.3,
        minScale: 1.2,
        maxScale: 4,
      });
      scene.add(small.mesh);
    }
    const reeds = scatter({
      geometry: reedGeometry(P),
      material,
      count: 3500,
      rng,
      area: [-900, 900, -900, 900].map((val, i) => val + (i < 2 ? fwd.x : fwd.z) * 250),
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (Math.abs(x * side.x + z * side.z) < 4 && Math.hypot(x, z) < 260) return false;
        const h = terrain.heightAt(x, z);
        if (h < 0.4) return false;
        const shore = h < 4 ? 0.9 : 0;
        return noise.noise(x / 35 - ox, z / 35) + shore > 0.25;
      },
      minScale: 2.5,
      maxScale: 6,
    });
    scene.add(reeds.mesh);

    // --- Bake glow onto the ground: pools of light under the mushrooms, glowing moss.
    const col = terrain.mesh.geometry.attributes.color;
    const pos = terrain.mesh.geometry.attributes.position;
    const gA = lin(P.glowA);
    const gB = lin(P.glowB);
    const moss = lin(P.moss);
    const CELL = 120;
    const grid = new Map();
    for (const s of glowSources) {
      const k = `${Math.floor(s.x / CELL)},${Math.floor(s.z / CELL)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(s);
    }
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      let add = [0, 0, 0];
      const ci = Math.floor(x / CELL);
      const cj = Math.floor(z / CELL);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++) {
          const list = grid.get(`${ci + a},${cj + b}`);
          if (!list) continue;
          for (const s of list) {
            const r = s.k * 0.9;
            const d2 = (x - s.x) ** 2 + (z - s.z) ** 2;
            const w = 0.16 * Math.exp(-d2 / (r * r));
            if (w < 1e-3) continue;
            add = mix3(add, add.map((c, j) => c + (s.c ? gB[j] : gA[j]) * w), 1);
          }
        }
      const m = smoothstep(0.35, 0.65, noise.noise(x / 18 + ox, z / 18)) * smoothstep(0.0, 0.4, noise.noise(x / 120, z / 120 - ox)) * 0.05;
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
      addUpdater(spores.update);
    }

    const groundAt = (x, z) => Math.max(terrain.heightAt(x, z), 0.5);
    let smoothY = null;
    return {
      post: {
        exposure: 1.2,
        bloom: [0.95, 0.65, 0.45],
        vignette: 0.48,
      },
      cameraAt(t, pos, target) {
        const along = -160 + 130 * (1 - Math.cos(t * 0.006));
        const x = fwd.x * along + side.x * Math.sin(t * 0.011) * 6;
        const z = fwd.z * along + side.z * Math.sin(t * 0.011) * 6;
        const y = groundAt(x, z) + 6.5;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, Math.max(smoothY, y - 2), z);
        const aim = heading(look + Math.sin(t * 0.013) * 12);
        target.set(pos.x + aim.x * 300, pos.y + 22 + Math.sin(t * 0.017) * 6, pos.z + aim.z * 300);
      },
    };
  },
};
