import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { DEG, fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Giant crystals rising from a salt flat at golden hour. The sun sits low behind them, so they
// glow with the light passing through; their facets catch glints as you drift past, and they
// spill coloured light onto the cracked salt crust. A pale daytime moon hangs over the mesas.

const PALETTES = [
  {
    // rose gold: amethyst and aquamarine against a peach sky
    zenith: '#3f5f9c', horizon: '#ffb08a', ground: '#a88a84', sun: '#ffd0a0', sunEl: [3, 7],
    tints: ['#c08cff', '#6ae4ff', '#ff9ad8'], salt: '#f2e4e0', rock: '#b8705a', moon: '#fff0e8',
    clouds: { lit: '#ffd6c0', shade: '#8a7aa8' }, haze: '#e8b4a8', lift: '#120a1c',
    swatch: ['#c08cff', '#ffb08a'],
  },
  {
    // lilac dusk: the sun just down, the crystals carry the light
    zenith: '#232a66', horizon: '#f08a9a', ground: '#6a5a78', sun: '#ff9a7a', sunEl: [0.6, 2.2],
    tints: ['#9a6cff', '#4ad8e0', '#ff6ab0'], salt: '#e4dcec', rock: '#8a5a6c', moon: '#f4f0ff',
    clouds: { lit: '#ffb0a8', shade: '#4a4a8a' }, haze: '#b08ab8', lift: '#0c0820',
    swatch: ['#9a6cff', '#f08a9a'],
  },
  {
    // morning mint: citrine and aqua crystals under a clear pale sky
    zenith: '#4f86c4', horizon: '#ffe2bc', ground: '#a8a090', sun: '#fff0d0', sunEl: [6, 11],
    tints: ['#5af0d0', '#ffd25a', '#8ab8ff'], salt: '#f4efe6', rock: '#c08a60', moon: '#ffffff',
    clouds: { lit: '#fff4e6', shade: '#9aaac8' }, haze: '#f0dcc4', lift: '#0a1018',
    swatch: ['#5af0d0', '#ffe2bc'],
  },
];

// One crystal: a slightly irregular six-sided prism with a pointed tip, about one unit long,
// standing on the origin along +Y. Returned as flat-shaded triangles (positions, normals, height).
function crystalShape(rng) {
  const sides = 6;
  const rad = [];
  for (let i = 0; i < sides; i++) rad.push(rng.range(0.78, 1.0));
  const a0 = rng.range(0, Math.PI * 2);
  const tip = rng.range(0.16, 0.3);
  const taper = rng.range(0.75, 0.95);
  const apex = [rng.range(-0.12, 0.12), rng.range(-0.12, 0.12)];
  const ring = (y, k) => rad.map((r, i) => {
    const a = a0 + (i / sides) * Math.PI * 2;
    return new THREE.Vector3(Math.cos(a) * r * k, y, Math.sin(a) * r * k);
  });
  const bottom = ring(-0.15, 1);
  const top = ring(1 - tip, taper);
  const peak = new THREE.Vector3(apex[0] * taper, 1, apex[1] * taper);
  const tris = [];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    // each triangle carries which of its edges are real facet edges (the quad diagonals are not)
    tris.push(
      Object.assign([bottom[i], top[i], bottom[j]], { bary: [[1, 0, 0], [1, 1, 0], [1, 0, 1]] }),
      Object.assign([bottom[j], top[i], top[j]], { bary: [[1, 0, 1], [0, 1, 1], [0, 0, 1]] }),
      Object.assign([top[i], peak, top[j]], { bary: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }),
    );
  }
  return tris;
}

// Gathers crystals into one geometry with the channels the crystal shader reads.
function crystalBatch() {
  const pos = [];
  const nor = [];
  const tint = [];
  const hgt = [];
  const seed = [];
  const bary = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const n = new THREE.Vector3();
  return {
    add(tris, matrix, radius, length, color, s) {
      const scaleM = new THREE.Matrix4().makeScale(radius, length, radius);
      const m = matrix.clone().multiply(scaleM);
      for (const t of tris) {
        const v = t.map((p) => p.clone().applyMatrix4(m));
        a.subVectors(v[1], v[0]);
        b.subVectors(v[2], v[0]);
        n.crossVectors(a, b).normalize();
        for (let k = 0; k < 3; k++) {
          pos.push(v[k].x, v[k].y, v[k].z);
          nor.push(n.x, n.y, n.z);
          tint.push(color[0], color[1], color[2]);
          hgt.push(Math.max(0, t[k].y));
          seed.push(s);
          bary.push(...t.bary[k]);
        }
      }
    },
    build() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 3));
      g.setAttribute('aH', new THREE.Float32BufferAttribute(hgt, 1));
      g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
      g.setAttribute('aBary', new THREE.Float32BufferAttribute(bary, 3));
      g.computeBoundingSphere();
      return g;
    },
  };
}

function crystalMaterial(atmo, { glow, ambient }) {
  return new THREE.ShaderMaterial({
    name: 'Crystal',
    uniforms: {
      ...atmo.uniforms,
      uGlow: { value: glow },
      uAmb: { value: new THREE.Color(...ambient) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aTint;
      attribute float aH;
      attribute float aSeed;
      attribute vec3 aBary;
      varying vec3 vBary;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vTint;
      varying float vH;
      varying float vSeed;
      varying vec3 vViewPos;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        vTint = aTint;
        vH = aH;
        vSeed = aSeed;
        vBary = aBary;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform float uGlow;
      uniform vec3 uAmb;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vTint;
      varying float vH;
      varying float vSeed;
      varying vec3 vViewPos;
      varying vec3 vBary;
      void main() {
        vec3 N = normalize(vN);
        vec3 V = normalize(cameraPosition - vWorld);
        float nv = dot(N, V);
        vec3 L = uSunDir;
        float ndl = max(dot(N, L), 0.0);
        // Light passing through: strongest looking towards the sun, through thin edges.
        float towards = max(dot(-V, normalize(L + vec3(0.0, 0.15, 0.0))), 0.0);
        float through = pow(towards, 6.0) * 0.8 + pow(towards, 1.5) * 0.18;
        float edge = 1.0 - abs(nv);
        // Clouded bands and inclusions inside the stone.
        vec3 q = vWorld * 0.06 + vSeed * 13.0;
        float veil = dsFbm3(vec3(q.x, vWorld.y * 0.18 + vSeed * 7.0, q.z));
        float inner = (0.25 + 0.75 * vH) * (0.55 + 0.9 * veil);
        // darker and deeper at the root, paler towards the tip
        vec3 body = vTint * mix(0.45, 1.15, vH);
        vec3 col = body * 0.2 * (uSunColor * ndl * 0.8 + uAmb);
        col += body * inner * uGlow * (0.6 + 0.4 * sin(uTime * 0.35 + vSeed * 40.0));
        col += body * uSunColor * through * (0.35 + 0.65 * edge) * (0.4 + vH) * (0.7 + 0.6 * veil);
        vec3 R = reflect(-V, N);
        float fres = 0.04 + 0.96 * pow(1.0 - abs(nv), 5.0);
        col += atmoBase(normalize(vec3(R.x, abs(R.y), R.z))) * fres * 0.75;
        col += uSunColor * pow(max(dot(R, L), 0.0), 600.0) * 14.0;
        // bright cut edges where facets meet
        vec3 bw = max(fwidth(vBary), vec3(1e-3));
        vec3 eb = smoothstep(vec3(0.0), bw * 1.6, vBary);
        float line = 1.0 - min(eb.x, min(eb.y, eb.z));
        col += mix(vec3(1.0), vTint, 0.5) * line * (0.08 + 0.2 * through + 0.15 * ndl) * smoothstep(700.0, 120.0, length(vViewPos));
        col += mix(uSunColor, vTint, 0.5) * pow(max(dot(R, L), 0.0), 40.0) * 0.6;
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// The salt crust: a crackle of raised polygon ridges drawn per pixel over the baked terrain
// colour, plus the coloured light that the crystals throw onto the ground around them.
function addSaltCrust(material, { glowMap, glowArea, glowGain }) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uGlowMap = { value: glowMap };
    shader.uniforms.uGlowArea = { value: new THREE.Vector4(...glowArea) };
    shader.uniforms.uGlowGain = { value: glowGain };
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vSalt;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSalt = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vSalt;\nuniform sampler2D uGlowMap;\nuniform vec4 uGlowArea;\nuniform float uGlowGain;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec2 w = vSalt.xz;
          float px = length(fwidth(w));
          // distance to the nearest cell edge of a jittered grid (2-3 m cells)
          vec2 g = w / 2.6;
          vec2 i0 = floor(g);
          float d1 = 9.0;
          float d2 = 9.0;
          for (int y = -1; y <= 1; y++)
            for (int x = -1; x <= 1; x++) {
              vec2 c = i0 + vec2(float(x), float(y));
              vec2 o = c + 0.05 + 0.9 * vec2(dsHash12(c), dsHash12(c + 17.3));
              float d = length(g - o);
              if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
            }
          float ridge = (1.0 - smoothstep(0.0, 0.06, d2 - d1)) * (0.55 + 0.45 * dsNoise(w * 0.7));
          float fade = 1.0 - smoothstep(0.08, 0.5, px / 2.6);
          float pan = smoothstep(3.0, 0.5, vSalt.y);
          gl_FragColor.rgb *= 1.0 + (ridge * 0.22 - 0.03 + (dsNoise(w * 0.9) - 0.5) * 0.1) * fade * pan;
          // a thin film of brine in places, mirroring the sky
          vec3 V = normalize(cameraPosition - vSalt);
          float film = smoothstep(0.45, 0.75, dsNoise(w * 0.012 + 3.0) * 0.7 + dsNoise(w * 0.05) * 0.3);
          float fres = 0.03 + 0.97 * pow(1.0 - max(V.y, 0.0), 5.0);
          vec3 sky = atmoBase(normalize(vec3(-V.x, V.y, -V.z)));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, sky, pan * fres * mix(0.25, 0.85, film) * (1.0 - ridge * fade * 0.5));
          vec2 guv = (w - uGlowArea.xy) / uGlowArea.zw + 0.5;
          if (guv.x > 0.0 && guv.y > 0.0 && guv.x < 1.0 && guv.y < 1.0) {
            vec4 gm = texture2D(uGlowMap, guv);
            gl_FragColor.rgb *= 1.0 - gm.a * 0.45 * pan;
            gl_FragColor.rgb += gm.rgb * gm.rgb * uGlowGain * (0.8 + 0.4 * ridge * fade);
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'salt-crust';
}

export default {
  id: 'crystal-spires',
  title: 'Crystal Spires',
  subtitle: 'Giant crystals glowing over a salt flat at golden hour',
  swatch: ['#c08cff', '#ffb08a'],
  seed: 8,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const sunAz = rng.range(-20, 20);
    const sunDir = sunDirection(sunAz, rng.range(P.sunEl[0], P.sunEl[1]));
    const look = sunAz + rng.sign() * rng.range(8, 22);
    const moonDir = sunDirection(sunAz + rng.sign() * rng.range(50, 75), rng.range(14, 26));

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1.6],
      glow: [0.45, 7, 60, 0.55],
      horizonGlow: 0.9,
      fog: { density: 0.00022, falloff: 0.004, base: 0, tint: [P.haze, 0.35] },
      clouds: { cover: rng.range(0.25, 0.42), scale: 1.4, lit: P.clouds.lit, shade: P.clouds.shade, opacity: 0.8, height: 0.3, wind: [0.002, 0.0006] },
      stars: 0,
      aurora: { strength: 0 },
      moon: { dir: moonDir, color: [P.moon, 0.9], sizeDeg: rng.range(2.6, 3.6), phase: rng.range(0.3, 0.7) },
    });

    // --- Ground: a dead-flat salt pan, rising into banded mesas on the skyline.
    const fwd = heading(look);
    const side = heading(look + 90);
    const ox = rng.range(0, 1000);
    const height = (x, z) => {
      const d = Math.hypot(x, z);
      let h = fbm2(noise, x / 400 + ox, z / 400, 3) * 0.8;
      const m = 0.5 + 0.5 * fbm2(noise, x / 1300 - ox, z / 1300, 4);
      const mesa = smoothstep(0.52, 0.6, m + ridged2(noise, x / 500, z / 500 + ox, 3) * 0.08);
      const far = smoothstep(1300, 2200, d);
      // flat tops, stepped sides
      const top = 140 + 140 * smoothstep(0.4, 0.8, 0.5 + 0.5 * noise.noise(x / 2500 + ox, z / 2500));
      h += far * (mesa * top + Math.floor(mesa * 4) * 6);
      h += far * smoothstep(0.35, 0.5, m) * 18 * (0.5 + 0.5 * noise.noise(x / 90, z / 90));
      return h;
    };
    const salt = lin(P.salt, 0.55);
    const rock = lin(P.rock, 0.42);
    const light = { sunDir, sun: lin(P.sun, 2.2), sky: mix3(lin(P.zenith, 0.6), lin(P.horizon, 0.35), 0.5), ground: lin(P.ground, 0.12) };
    const terrain = buildTerrain({
      atmo,
      size: 9000,
      segments: 440,
      center: [0, 0],
      height,
      albedo: (x, z, h, nx, ny) => {
        if (h < 4) {
          const k = 0.92 + 0.12 * noise.noise(x / 60, z / 60) - 0.06 * smoothstep(0.2, 0.6, noise.noise(x / 300 + ox, z / 300));
          return [salt[0] * k, salt[1] * k, salt[2] * k];
        }
        const band = 0.85 + 0.2 * Math.sin(h * 0.12 + noise.noise(x / 200, z / 200) * 2);
        const steep = 1 - ny;
        const k = band * (1 - 0.25 * steep);
        const t = smoothstep(4, 20, h);
        return mix3(salt, [rock[0] * k, rock[1] * k * (0.95 + 0.1 * steep), rock[2] * k], t);
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 20,
      shadowReach: 0.3,
      aoStrength: 0.01,
      aoRadius: 3,
    });
    scene.add(terrain.mesh);

    // --- Crystals: clusters of all sizes, with the great spires near our path.
    const batch = crystalBatch();
    const shapes = Array.from({ length: 14 }, () => crystalShape(rng));
    const tints = P.tints.map((c) => new THREE.Color(c));
    const clusters = [];
    const up = new THREE.Vector3(0, 1, 0);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const axis = new THREE.Vector3();
    const PATH = [-120, 160]; // the camera drifts along this stretch of the forward line
    const addCluster = (cx, cz, size, count) => {
      const ti = Math.floor(rng.next() * tints.length) % tints.length;
      const tint = tints[ti].clone().lerp(tints[(ti + 1) % tints.length], rng.range(0, 0.35));
      const y0 = terrain.heightAt(cx, cz);
      const lean = new THREE.Vector3(rng.range(-0.25, 0.25), 1, rng.range(-0.25, 0.25)).normalize();
      for (let i = 0; i < count; i++) {
        const main = i === 0;
        const len = size * (main ? 1 : rng.range(0.25, 0.8));
        const r = len * rng.range(0.07, 0.13) * (main ? 1.1 : 1);
        const spread = main ? 0.12 : rng.range(0.25, 0.75);
        axis.set(lean.x + rng.range(-spread, spread), lean.y, lean.z + rng.range(-spread, spread)).normalize();
        q.setFromUnitVectors(up, axis);
        const off = main ? 0 : size * rng.range(0.05, 0.2);
        const a = rng.range(0, Math.PI * 2);
        const px = cx + Math.cos(a) * off;
        const pz = cz + Math.sin(a) * off;
        m.compose(new THREE.Vector3(px, Math.min(y0, terrain.heightAt(px, pz)) - r * 0.4, pz), q, new THREE.Vector3(1, 1, 1));
        const c = tint.clone().multiplyScalar(rng.range(0.85, 1.1));
        batch.add(rng.pick(shapes), m, r, len, [c.r, c.g, c.b], rng.next());
      }
      clusters.push({ x: cx, z: cz, size, tint });
    };
    const alongOf = (x, z) => x * fwd.x + z * fwd.z;
    const acrossOf = (x, z) => x * side.x + z * side.z;
    const free = (x, z, r) => {
      const al = alongOf(x, z);
      const ac = Math.abs(acrossOf(x, z));
      if (al > PATH[0] - r && al < PATH[1] + r && ac < 14 + r) return false;
      for (const c of clusters) if (Math.hypot(c.x - x, c.z - z) < (c.size + r) * 0.35) return false;
      return true;
    };
    const place = (al, ac) => [fwd.x * al + side.x * ac, fwd.z * al + side.z * ac];
    // great spires ahead and along the path
    for (let n = 0, tries = 0; n < 11 && tries < 600; tries++) {
      const al = rng.range(20, 420);
      const ac = rng.sign() * rng.range(22, 140) * (0.5 + al / 420);
      const size = rng.range(45, 120) * (0.7 + al / 900);
      const [x, z] = place(al, ac);
      if (!free(x, z, size * 0.3)) continue;
      addCluster(x, z, size, Math.floor(rng.range(6, 14)));
      n++;
    }
    // middle clusters all around
    for (let n = 0, tries = 0; n < 110 && tries < 3000; tries++) {
      const al = rng.range(-300, 1600);
      const ac = rng.range(-900, 900) * Math.pow(rng.next(), 0.6);
      const size = rng.range(6, 30) * (rng.next() < 0.15 ? 1.8 : 1);
      const [x, z] = place(al, ac);
      if (terrain.heightAt(x, z) > 4) continue;
      if (noise.noise(x / 260 + ox, z / 260) < -0.2) continue; // fields and empty stretches
      if (!free(x, z, size * 0.3)) continue;
      addCluster(x, z, size, Math.floor(rng.range(3, 10)));
      n++;
    }
    // small shards scattered over the crust, thickest near the clusters
    for (let n = 0, tries = 0; n < 1600 && tries < 20000; tries++) {
      const c = rng.pick(clusters);
      const d = c.size * rng.range(0.15, 1.2);
      const a = rng.range(0, Math.PI * 2);
      const x = c.x + Math.cos(a) * d;
      const z = c.z + Math.sin(a) * d;
      const al = alongOf(x, z);
      if (al > PATH[0] && al < PATH[1] && Math.abs(acrossOf(x, z)) < 6) continue;
      const len = rng.range(0.3, 1.6) * (0.6 + c.size / 60);
      axis.set(rng.range(-0.8, 0.8), 1, rng.range(-0.8, 0.8)).normalize();
      q.setFromUnitVectors(up, axis);
      m.compose(new THREE.Vector3(x, terrain.heightAt(x, z) - len * 0.08, z), q, new THREE.Vector3(1, 1, 1));
      const t = c.tint.clone().multiplyScalar(rng.range(0.8, 1.15));
      batch.add(rng.pick(shapes), m, len * rng.range(0.1, 0.16), len, [t.r, t.g, t.b], rng.next());
      n++;
    }
    const crystals = new THREE.Mesh(
      batch.build(),
      crystalMaterial(atmo, { glow: P.sunEl[1] < 3 ? 0.55 : 0.3, ambient: mix3(lin(P.zenith, 0.5), lin(P.horizon, 0.5), 0.5) }),
    );
    scene.add(crystals);

    // Coloured light pooled on the crust around each cluster, and the long shadow each one
    // throws away from the low sun, painted into a small map (rgb glow, alpha shadow).
    const GN = 512;
    const area = [fwd.x * 500, fwd.z * 500, 1800, 1800];
    const glow = new Float32Array(GN * GN * 4);
    const sunFlat = new THREE.Vector2(sunDir.x, sunDir.z).normalize();
    const reach = Math.min(5, 1 / Math.tan(Math.max(sunDir.y, 0.02)));
    const texel = (x, z) => [Math.round(((x - area[0]) / area[2] + 0.5) * GN - 0.5), Math.round(((z - area[1]) / area[3] + 0.5) * GN - 0.5)];
    const world = (i, j) => [area[0] + ((i + 0.5) / GN - 0.5) * area[2], area[1] + ((j + 0.5) / GN - 0.5) * area[3]];
    for (const c of clusters) {
      const rad = c.size * 0.9 + 4;
      const len = c.size * reach;
      const ex = c.x - sunFlat.x * len;
      const ez = c.z - sunFlat.y * len;
      const [i0, j0] = texel(Math.min(c.x, ex) - rad, Math.min(c.z, ez) - rad);
      const [i1, j1] = texel(Math.max(c.x, ex) + rad, Math.max(c.z, ez) + rad);
      const strength = Math.min(1, c.size / 40);
      for (let j = Math.max(0, j0); j <= Math.min(GN - 1, j1); j++)
        for (let i = Math.max(0, i0); i <= Math.min(GN - 1, i1); i++) {
          const [x, z] = world(i, j);
          const dx = x - c.x;
          const dz = z - c.z;
          const o = (j * GN + i) * 4;
          const k = Math.exp(-(dx * dx + dz * dz) / (rad * rad * 0.35)) * strength;
          glow[o] += c.tint.r * k;
          glow[o + 1] += c.tint.g * k;
          glow[o + 2] += c.tint.b * k;
          const u = -(dx * sunFlat.x + dz * sunFlat.y); // along the shadow
          const v = dx * sunFlat.y - dz * sunFlat.x;
          if (u > -c.size * 0.1 && u < len) {
            const w = c.size * (0.14 + 0.12 * (u / len));
            glow[o + 3] = Math.max(glow[o + 3], Math.exp(-(v * v) / (w * w)) * Math.pow(1 - Math.max(u, 0) / len, 0.8) * smoothstep(-c.size * 0.1, c.size * 0.05, u));
          }
        }
    }
    const bytes = new Uint8Array(GN * GN * 4);
    for (let i = 0; i < GN * GN; i++) {
      for (let k = 0; k < 3; k++) bytes[i * 4 + k] = Math.min(255, Math.round(Math.sqrt(Math.min(1, glow[i * 4 + k] * 0.8)) * 255));
      bytes[i * 4 + 3] = Math.round(Math.min(1, glow[i * 4 + 3]) * 255);
    }
    const glowMap = new THREE.DataTexture(bytes, GN, GN, THREE.RGBAFormat);
    glowMap.magFilter = THREE.LinearFilter;
    glowMap.minFilter = THREE.LinearFilter;
    glowMap.needsUpdate = true;
    addSaltCrust(terrain.mesh.material, { glowMap, glowArea: area, glowGain: P.sunEl[1] < 3 ? 0.5 : 0.32 });
    const disposeMap = terrain.mesh.material.dispose.bind(terrain.mesh.material);
    terrain.mesh.material.dispose = () => {
      glowMap.dispose();
      disposeMap();
    };

    // Glittering motes in the low sun.
    const motes = createParticles({ rng, count: 500, box: [120, 40, 160], color: [P.sun, 1.4], size: 0.12, velocity: [0.3, 0.12, 0.2], sway: 1.2, twinkle: 0.9, opacity: 0.6 });
    scene.add(motes.object);
    addUpdater(motes.update);

    let smoothY = null;
    return {
      post: {
        exposure: P.sunEl[1] < 3 ? 1.1 : 0.88,
        bloom: [0.55, 0.55, 0.95],
        godRays: { strength: 0.28, threshold: 3.2, tint: P.sun },
        vignette: 0.38,
        grade: { contrast: 1.08, saturation: 1.12, lift: P.lift },
      },
      cameraAt(t, pos, target) {
        const al = (PATH[0] + PATH[1]) / 2 + Math.sin(t * 0.006 - 1.2) * (PATH[1] - PATH[0]) * 0.5;
        const ac = Math.sin(t * 0.011) * 8;
        const x = fwd.x * al + side.x * ac;
        const z = fwd.z * al + side.z * ac;
        const y = terrain.heightAt(x, z) + 4.5 + Math.sin(t * 0.017) * 1.2;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.05;
        pos.set(x, smoothY, z);
        const aim = heading(look + Math.sin(t * 0.009) * 10);
        target.set(pos.x + aim.x * 1000, pos.y + 1000 * Math.tan(5 * DEG), pos.z + aim.z * 1000);
      },
    };
  },
};
