import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { pineGeometry, scatterTrees } from '../trees.js';
import { fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// Floating islands above a sea of clouds. Everything is procedural: the islands are lathed
// from noise and lit once into vertex colours, the cloud sea and the waterfalls are shaders.

const PALETTES = [
  {
    // golden afternoon
    zenith: '#2c5fb6', horizon: '#ffd3a6', ground: '#c9b7c9', sun: '#ffcf96', skyAmb: '#7fa4e6',
    cloudLit: '#fff0dc', cloudShade: '#8e92c8', haze: '#ffe2c4',
    grass: '#4f8f2f', grassLit: '#a8cf52', earth: '#7a5a44', rock: '#8c7a70',
    leaf: ['#2f6b2a', '#7fb547'], blossom: ['#d86a8c', '#ffc2d2'], blossomChance: 0.2,
    water: '#d8f0ff', sunEl: [9, 14],
  },
  {
    // pastel dawn
    zenith: '#4256a8', horizon: '#ffbcc0', ground: '#c7b2cf', sun: '#ffb39c', skyAmb: '#8f98dc',
    cloudLit: '#ffe6e4', cloudShade: '#9585c4', haze: '#ffd4d6',
    grass: '#5b8f43', grassLit: '#b5d07a', earth: '#76566a', rock: '#8e7c86',
    leaf: ['#3a6b3a', '#86b866'], blossom: ['#e07aa6', '#ffd0e4'], blossomChance: 0.55,
    water: '#e6eeff', sunEl: [5, 9],
  },
  {
    // bright, clear midday blue
    zenith: '#1f6ac4', horizon: '#cfe6ff', ground: '#b9c6d9', sun: '#fff1d6', skyAmb: '#8cb6ee',
    cloudLit: '#ffffff', cloudShade: '#8ea4cf', haze: '#dcecff',
    grass: '#3f8f3a', grassLit: '#9ed05a', earth: '#6e5848', rock: '#86827c',
    leaf: ['#2a6631', '#6eb24a'], blossom: ['#d9a23c', '#ffe08a'], blossomChance: 0.15,
    water: '#e8f7ff', sunEl: [16, 24],
  },
];

const MAX_ISLES = 16;

// ---------------------------------------------------------------------------------------------
// Cloud sea: a warped grid centred on the viewpoint, puffed up in the vertex shader and shaded
// per pixel from the same noise. Islands cast soft shadows onto it.

function createCloudSea(atmo, { lit, shade, height, drift, isles }) {
  const geometry = new THREE.PlaneGeometry(2, 2, 300, 300);
  geometry.rotateX(-Math.PI / 2);
  const FIELD = /* glsl */ `
    uniform vec2 uDrift;
    float seaField(vec2 p) {
      vec2 q = p * 0.00105 + uDrift * uTime;
      return smoothstep(0.22, 0.86, dsFbm(q));
    }`;
  const material = new THREE.ShaderMaterial({
    name: 'CloudSea',
    defines: { ISLES: MAX_ISLES },
    uniforms: {
      ...atmo.uniforms,
      uExtent: { value: 30000 },
      uWarp: { value: 5.0 },
      uHeight: { value: height },
      uDrift: { value: new THREE.Vector2(...drift) },
      uLit: { value: new THREE.Color(lit[0]).multiplyScalar(lit[1]) },
      uShade: { value: new THREE.Color(shade[0]).multiplyScalar(shade[1]) },
      uIsles: { value: isles },
    },
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      uniform float uExtent;
      uniform float uWarp;
      uniform float uHeight;
      ` +
      FIELD +
      /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec2 g = position.xz;
        vec2 m = sign(g) * (exp(abs(g) * uWarp) - 1.0) / (exp(uWarp) - 1.0) * uExtent;
        vec3 p = vec3(m.x, 0.0, m.y);
        float fade = exp(-length(m) / 9000.0);
        p.y = seaField(p.xz) * uHeight * fade;
        vWorld = p;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      FIELD +
      /* glsl */ `
      uniform float uHeight;
      uniform vec3 uLit;
      uniform vec3 uShade;
      uniform vec4 uIsles[ISLES];
      varying vec3 vWorld;
      varying vec3 vViewPos;

      float detailField(vec2 p) {
        return seaField(p) + (dsNoise(p * 0.011 + uDrift * uTime * 4.0) - 0.5) * 0.09;
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = length(V);
        V /= dist;
        float fade = exp(-dist / 9000.0);

        // Normal from the noise slope; the step widens with distance so far clouds stay smooth.
        float e = 5.0 + dist * 0.012;
        float h0 = detailField(vWorld.xz);
        float hx = detailField(vWorld.xz + vec2(e, 0.0));
        float hz = detailField(vWorld.xz + vec2(0.0, e));
        float k = uHeight * 1.8 * fade;
        vec3 N = normalize(vec3(-(hx - h0) / e * k, 1.0, -(hz - h0) / e * k));

        float ndl = dot(N, uSunDir);
        float top = smoothstep(0.25, 0.85, h0);
        float lit = clamp(ndl * 0.8 + 0.3, 0.0, 1.0) * (0.55 + 0.45 * top);
        vec3 col = mix(uShade, uLit * mix(vec3(1.0), uSunColor, 0.55), lit);
        col *= mix(0.62, 1.0, top);

        // Bright silver edges when looking into the sun.
        float fwd = pow(max(dot(-V, uSunDir), 0.0), 5.0);
        col += uSunColor * uLit * fwd * 0.55 * (1.0 - 0.6 * top);

        // Soft shadows of the islands: trace back up along the sunlight to each island's height.
        float sh = 1.0;
        vec2 toSun = uSunDir.xz / max(uSunDir.y, 0.06);
        for (int i = 0; i < ISLES; i++) {
          vec4 s = uIsles[i];
          if (s.w <= 0.0) continue;
          vec2 q = vWorld.xz + toSun * (s.y - vWorld.y);
          float d = length(q - s.xz) / s.w;
          sh *= 1.0 - 0.6 * smoothstep(1.1, 0.45, d);
        }
        col = mix(uShade * 0.62, col, sh);

        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// One floating island: a grassy dome on top, a long jagged rock root hanging underneath.

function islandShape(noise, R, seed) {
  // Edge radius per angle, so the outline is never a circle.
  const edge = (a) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return R * (1 + 0.2 * noise.noise(c * 1.2 + seed, s * 1.2) + 0.08 * noise.noise(c * 3.1 - seed, s * 3.1 + 4));
  };
  return { edge };
}

function buildIsland({ noise, rng, R, topH, depth, P, light, seed }) {
  const { edge } = islandShape(noise, R, seed);
  const SEG = 112;
  const TOP = 18;
  const BOT = 30;
  const lipDrop = R * 0.07;

  // Height of the grassy top at local polar coordinate (u = 0 centre .. 1 edge).
  const topY = (lx, lz, u) => {
    const dome = Math.pow(Math.max(0, 1 - u * u), 1.25);
    const hills = 0.65 + 0.35 * fbm2(noise, lx / (R * 0.6) + seed, lz / (R * 0.6), 3);
    const bumps = fbm2(noise, lx / (R * 0.18) - seed, lz / (R * 0.18), 3) * R * 0.025;
    return topH * dome * hills + bumps * (1 - u * 0.5) - lipDrop * smoothstep(0.88, 1.0, u);
  };

  const rows = TOP + 1 + BOT;
  const pos = new Float32Array(rows * (SEG + 1) * 3);
  const kind = new Float32Array(rows * (SEG + 1)); // 0 = top surface, >0 = underside depth 0..1
  let v = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      const re = edge(a);
      const c = Math.cos(a);
      const s = Math.sin(a);
      let x;
      let y;
      let z;
      if (j <= TOP) {
        const u = j / TOP;
        x = c * re * u;
        z = s * re * u;
        y = topY(x, z, u);
        kind[v] = 0;
      } else {
        const t = (j - TOP) / BOT; // 0 just under the lip .. 1 the tip
        const jag = 1 + (0.22 * noise.noise(c * 2.2 + s * 0.7 + seed * 3, t * 3.5) + 0.12 * noise.noise(a * 3.0, t * 9 + seed)) * (0.35 + 0.65 * smoothstep(0, 0.3, t));
        const r = re * Math.pow(1 - t, 1.35) * jag * (1 - 0.06 * smoothstep(0, 0.15, t));
        x = c * r;
        z = s * r;
        y = -lipDrop - depth * Math.pow(t, 0.8) * (1 + 0.18 * noise.noise(c * 1.5 + seed, s * 1.5 - seed) * t);
        kind[v] = Math.max(t, 0.001);
      }
      pos[v * 3] = x;
      pos[v * 3 + 1] = y;
      pos[v * 3 + 2] = z;
      v++;
    }
  }
  // The tip: pull the last ring to one point slightly off centre.
  const tipX = rng.range(-0.15, 0.15) * R;
  const tipZ = rng.range(-0.15, 0.15) * R;
  for (let i = 0; i <= SEG; i++) {
    const k = (rows - 1) * (SEG + 1) + i;
    pos[k * 3] = tipX;
    pos[k * 3 + 2] = tipZ;
  }

  const index = [];
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < SEG; i++) {
      const a = j * (SEG + 1) + i;
      const b = a + 1;
      const c = a + SEG + 1;
      const d = c + 1;
      index.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // Weld the normals along the seam where the first and last column meet, and point the top up.
  const nrm = geometry.attributes.normal;
  for (let j = 0; j < rows; j++) {
    const a = j * (SEG + 1);
    const b = a + SEG;
    const n = new THREE.Vector3(nrm.getX(a) + nrm.getX(b), nrm.getY(a) + nrm.getY(b), nrm.getZ(a) + nrm.getZ(b)).normalize();
    nrm.setXYZ(a, n.x, n.y, n.z);
    nrm.setXYZ(b, n.x, n.y, n.z);
  }
  for (let i = 0; i <= SEG; i++) nrm.setXYZ(i, 0, 1, 0);

  // Bake light into vertex colours.
  const nor = geometry.attributes.normal;
  const col = new Float32Array(pos.length);
  const L = light.sunDir;
  const grass = lin(P.grass);
  const grassLit = lin(P.grassLit);
  const earth = lin(P.earth);
  const rock = lin(P.rock);
  const moss = mix3(grass, earth, 0.45);
  for (let k = 0; k < pos.length / 3; k++) {
    const x = pos[k * 3];
    const y = pos[k * 3 + 1];
    const z = pos[k * 3 + 2];
    const nx = nor.getX(k);
    const ny = nor.getY(k);
    const nz = nor.getZ(k);
    let alb;
    let ao = 1;
    if (kind[k] === 0) {
      const g = 0.5 + 0.5 * noise.noise(x / (R * 0.22) + seed, z / (R * 0.22));
      alb = mix3(grass, grassLit, g * smoothstep(0.5, 1.0, ny));
      const cliff = smoothstep(0.82, 0.6, ny);
      alb = mix3(alb, earth, cliff);
      alb = alb.map((c) => c * 0.35);
    } else {
      const t = kind[k];
      // Strata: wavy horizontal bands of lighter and darker rock.
      const band = 0.5 + 0.5 * Math.sin(y * (6 / R) * 3 + noise.noise(x / (R * 0.4), z / (R * 0.4)) * 2.5);
      alb = mix3(rock, earth, 0.35 + 0.4 * band);
      alb = mix3(moss, alb, smoothstep(0.0, 0.12, t)); // moss and roots under the lip
      alb = alb.map((c) => c * (0.3 - 0.08 * t));
      ao = 1 - 0.35 * smoothstep(0.0, 0.08, t) * (1 - t) - 0.15 * t;
    }
    const ndl = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
    const wrap = Math.max(0, (nx * L.x + ny * L.y + nz * L.z) * 0.5 + 0.5);
    const up = ny * 0.5 + 0.5;
    for (let c = 0; c < 3; c++) {
      // Sky light from above, bright bounce light from the cloud sea from below.
      const amb = light.bounce[c] + (light.sky[c] - light.bounce[c]) * up;
      col[k * 3 + c] = alb[c] * (light.sun[c] * (ndl * 0.85 + wrap * 0.12) + amb * ao);
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));

  const heightAt = (lx, lz) => {
    const a = Math.atan2(lz, lx);
    const u = Math.hypot(lx, lz) / edge(a < 0 ? a + Math.PI * 2 : a);
    return { y: topY(lx, lz, Math.min(u, 1)), u };
  };
  const lipAt = (a) => {
    const re = edge(a);
    const x = Math.cos(a) * re * 0.985;
    const z = Math.sin(a) * re * 0.985;
    return new THREE.Vector3(x, topY(x, z, 0.985), z);
  };
  return { geometry, heightAt, lipAt, edge };
}

// A round, soft broadleaf tree (or a blossom tree), one unit tall, light baked in.
function puffTreeGeometry({ rng, dark, bright, trunk, light }) {
  const parts = [];
  const t = new THREE.CylinderGeometry(0.03, 0.055, 0.5, 6, 1, true).toNonIndexed();
  t.translate(0, 0.25, 0);
  parts.push(paint(t, () => trunk));
  const blobs = 4 + Math.floor(rng.range(0, 3));
  for (let i = 0; i < blobs; i++) {
    const r = rng.range(0.17, 0.27);
    const g = new THREE.IcosahedronGeometry(r, 1);
    const cy = 0.55 + rng.range(-0.05, 0.25);
    g.translate(rng.range(-0.16, 0.16), cy, rng.range(-0.16, 0.16));
    parts.push(paint(g, (x, y) => mix3(dark, bright, smoothstep(0.35, 0.9, y))));
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  const L = light.sunDir;
  const nor = geometry.attributes.normal;
  const col = geometry.attributes.color;
  for (let i = 0; i < col.count; i++) {
    const ndl = nor.getX(i) * L.x + nor.getY(i) * L.y + nor.getZ(i) * L.z;
    const up = nor.getY(i) * 0.5 + 0.5;
    for (let k = 0; k < 3; k++) {
      const amb = light.bounce[k] + (light.sky[k] - light.bounce[k]) * up;
      col.array[i * 3 + k] *= light.sun[k] * (Math.max(0, ndl) * 0.8 + Math.max(0, ndl * 0.5 + 0.5) * 0.2) + amb;
    }
  }
  col.needsUpdate = true;
  return geometry;
}

function paint(geometry, fn) {
  const p = geometry.attributes.position;
  const c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) c.set(fn(p.getX(i), p.getY(i), p.getZ(i)), i * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geometry;
}

// ---------------------------------------------------------------------------------------------
// Waterfalls: a ribbon that arcs off the lip and drops into the clouds, streaked by noise.

function waterfallGeometry({ lip, out, width, drop }) {
  const COLS = 6;
  const ROWS = 60;
  const side = new THREE.Vector3(-out.z, 0, out.x);
  const pos = [];
  const uv = [];
  for (let j = 0; j <= ROWS; j++) {
    const s = j / ROWS;
    const fall = s * s; // starts slow over the lip, then plunges
    const reach = Math.sqrt(s) * drop * 0.05 + 2;
    const w = width * (1 + 1.6 * s);
    for (let i = 0; i <= COLS; i++) {
      const u = i / COLS;
      const p = lip.clone().addScaledVector(out, reach).addScaledVector(side, (u - 0.5) * w);
      p.y -= fall * drop;
      pos.push(p.x, p.y, p.z);
      uv.push(u, s);
    }
  }
  const index = [];
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) {
      const a = j * (COLS + 1) + i;
      index.push(a, a + COLS + 1, a + 1, a + 1, a + COLS + 1, a + COLS + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

function waterfallMaterial(atmo, { lit, shade, length }) {
  return new THREE.ShaderMaterial({
    name: 'Waterfall',
    uniforms: {
      ...atmo.uniforms,
      uLit: { value: new THREE.Color(lit[0]).multiplyScalar(lit[1]) },
      uShade: { value: new THREE.Color(shade[0]).multiplyScalar(shade[1]) },
      uLength: { value: length },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uLit;
      uniform vec3 uShade;
      uniform float uLength;
      varying vec2 vUv;
      varying vec3 vViewPos;
      void main() {
        float y = vUv.y * uLength * 0.012;
        float t = uTime;
        float n1 = dsNoise(vec2(vUv.x * 14.0, y * 0.9 - t * 1.6));
        float n2 = dsNoise(vec2(vUv.x * 37.0 + 3.0, y * 2.2 - t * 2.9));
        float n3 = dsNoise(vec2(vUv.x * 6.0 - 7.0, y * 0.35 - t * 0.8));
        float streak = smoothstep(0.3, 0.9, n1 * 0.55 + n2 * 0.3 + n3 * 0.25);
        float rag = (n3 - 0.5) * 0.25 * (0.3 + vUv.y);
        float edge = smoothstep(0.0, 0.28, vUv.x + rag) * smoothstep(1.0, 0.72, vUv.x - rag);
        float a = edge * (0.32 + 0.68 * streak);
        a *= smoothstep(0.0, 0.015, vUv.y) * smoothstep(1.0, 0.7, vUv.y);
        vec3 col = mix(uShade, uLit, streak) * (0.6 + 0.4 * uSunColor);
        col += uLit * 0.6 * smoothstep(0.06, 0.0, vUv.y); // white water at the lip
        col = atmoFog(col, vViewPos);
        gl_FragColor = vec4(col, a * 0.92);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

// Soft drifting puffs of spray where a waterfall meets the clouds.
function sprayPoints(atmo, { centers, color, rng, addUpdater }) {
  const per = 26;
  const p = new Float32Array(centers.length * per * 3);
  const seed = new Float32Array(centers.length * per);
  let k = 0;
  for (const c of centers) {
    for (let i = 0; i < per; i++) {
      p[k * 3] = c.x + rng.range(-1, 1) * c.w;
      p[k * 3 + 1] = c.y + rng.range(-0.3, 0.6) * c.w;
      p[k * 3 + 2] = c.z + rng.range(-1, 1) * c.w;
      seed[k] = rng.next();
      k++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const uniforms = { ...atmo.uniforms, uColor: { value: new THREE.Color(color[0]).multiplyScalar(color[1]) }, uScale: { value: 800 } };
  const m = new THREE.ShaderMaterial({
    name: 'Spray',
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime;
      uniform float uScale;
      varying float vAlpha;
      varying vec3 vViewPos;
      void main() {
        float life = fract(uTime * 0.03 + aSeed);
        vec3 p = position + vec3(sin(aSeed * 50.0 + uTime * 0.1) * 20.0, life * 70.0, cos(aSeed * 31.0 + uTime * 0.1) * 20.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_PointSize = (40.0 + aSeed * 50.0) * (0.6 + life) * uScale / max(-mv.z, 1.0);
        vAlpha = smoothstep(0.0, 0.2, life) * (1.0 - life);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uColor;
      varying float vAlpha;
      varying vec3 vViewPos;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(atmoFog(uColor, vViewPos), a * a * vAlpha * 0.35);
      }`,
    transparent: true,
    depthWrite: false,
  });
  const points = new THREE.Points(g, m);
  points.frustumCulled = false;
  addUpdater((t, camera, drawingHeight) => {
    uniforms.uScale.value = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
  });
  return points;
}

// ---------------------------------------------------------------------------------------------
// A small flock wheeling slowly between the islands. All motion happens in the vertex shader.

function createFlock(atmo, { rng, center, orbit, color }) {
  const g = new THREE.BufferGeometry();
  // nose, tail, left tip, right tip (x = span, z = forward)
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.5, 0, 0, -0.35, -1.1, 0, -0.15, 1.1, 0, -0.15], 3));
  g.setIndex([0, 1, 2, 0, 3, 1]);
  const m = new THREE.ShaderMaterial({
    name: 'Flock',
    uniforms: {
      ...atmo.uniforms,
      uCenter: { value: center },
      uOrbit: { value: orbit },
      uColor: { value: new THREE.Color(color) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uCenter;
      uniform float uOrbit;
      varying vec3 vViewPos;
      void main() {
        vec3 off = instanceMatrix[3].xyz;
        float s = fract(sin(dot(off.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float ang = uTime * 0.028 + s * 0.05;
        vec3 fwd = normalize(vec3(-sin(ang), 0.0, cos(ang)));
        vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
        vec3 c = uCenter + vec3(cos(ang), 0.0, sin(ang)) * uOrbit;
        c.y += sin(uTime * 0.07 + s * 6.0) * 6.0;
        vec3 lp = position;
        lp.y += sin(uTime * (5.5 + 2.0 * s) + s * 40.0) * 0.6 * abs(lp.x);
        float size = instanceMatrix[0].x;
        vec3 wp = c + off.x * right + off.y * vec3(0.0, 1.0, 0.0) + off.z * fwd;
        wp += (lp.x * right + lp.y * vec3(0.0, 1.0, 0.0) + lp.z * fwd) * size;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uColor;
      varying vec3 vViewPos;
      void main() { gl_FragColor = vec4(atmoFog(uColor, vViewPos), 1.0); }`,
    side: THREE.DoubleSide,
  });
  const count = 11;
  const mesh = new THREE.InstancedMesh(g, m, count);
  const mat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const row = Math.ceil(i / 2);
    const side = i === 0 ? 0 : i % 2 ? -1 : 1;
    const size = rng.range(3.6, 4.6);
    mat.makeScale(size, size, size);
    mat.setPosition(side * row * 9 + rng.range(-2, 2), rng.range(-3, 3), -row * 7 + rng.range(-2, 2));
    mesh.setMatrixAt(i, mat);
  }
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'sky-isles',
  title: 'Sky Isles',
  subtitle: 'Floating islands and waterfalls above a sea of clouds',
  swatch: ['#ffd9a8', '#3f78c8'],
  seed: 11,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-15, 15);
    const sunSide = rng.sign();
    const sunDir = sunDirection(look + sunSide * rng.range(25, 50), rng.range(...P.sunEl));
    const camY = 430;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.48,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.9, 6, 60, 0.8],
      horizonGlow: 0.65,
      fog: { density: 0.00019, falloff: 0.0019, base: 0, tint: [P.haze, 0.4] },
      clouds: {
        cover: rng.range(0.18, 0.4),
        scale: 0.8,
        lit: [P.cloudLit, 1.25],
        shade: P.cloudShade,
        opacity: 0.8,
        height: 0.4,
        wind: [0.003, 0.001],
      },
    });

    const light = {
      sunDir,
      sun: lin(P.sun, 3.0),
      sky: lin(P.skyAmb, 0.9),
      bounce: lin(P.cloudLit, 0.75), // the cloud sea below is a giant soft reflector
    };

    // --- Lay out the islands: one hero island, a few big ones, a scatter of small rocks.
    const fwd = heading(look);
    const isles = [];
    const clearOfCamera = (x, z, R) => Math.hypot(x, z) > R + 260;
    const place = (az, dist, R, y, extra = {}) => {
      const d = heading(az);
      const x = d.x * dist;
      const z = d.z * dist;
      if (!clearOfCamera(x, z, R)) return false;
      for (const o of isles) if (Math.hypot(x - o.x, z - o.z) < (R + o.R) * 1.25) return false;
      isles.push({ x, z, y, R, depth: R * rng.range(1.6, 2.3), topH: R * rng.range(0.16, 0.3), ...extra });
      return true;
    };
    place(look + sunSide * -rng.range(8, 16), rng.range(820, 980), rng.range(230, 280), camY - rng.range(50, 90), { hero: true });
    for (let tries = 0; tries < 200 && isles.length < 7; tries++) {
      const dist = rng.range(900, 4200);
      place(look + rng.range(-75, 75), dist, rng.range(90, 230) * (0.6 + dist / 6000), rng.range(180, 820));
    }
    for (let tries = 0; tries < 300 && isles.length < 18; tries++) {
      place(look + rng.range(-85, 85), rng.range(260, 2200), rng.range(10, 38), rng.range(200, 700), { rock: true });
    }

    const shadowData = Array.from({ length: MAX_ISLES }, () => new THREE.Vector4(0, 0, 0, 0));
    const sea = createCloudSea(atmo, {
      lit: [P.cloudLit, 1.35],
      shade: [P.cloudShade, 0.9],
      height: 170,
      drift: [0.0035, 0.0012],
      isles: shadowData,
    });
    scene.add(sea);

    const pine = pineGeometry({
      rng,
      leafDark: lin(P.leaf[0], 0.45),
      leafLight: lin(P.leaf[1], 0.5),
      trunk: lin('#4a3324', 0.4),
      light: { ...light, ground: light.bounce },
      layers: 6,
      slim: 0.8,
    });
    const puff = puffTreeGeometry({ rng, dark: lin(P.leaf[0], 0.4), bright: lin(P.leaf[1], 0.55), trunk: lin('#4a3324', 0.35), light });
    const bloom = puffTreeGeometry({ rng, dark: lin(P.blossom[0], 0.45), bright: lin(P.blossom[1], 0.6), trunk: lin('#4a3324', 0.35), light });

    const islandMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
    const falls = [];
    const spray = [];
    const bobbers = [];
    let si = 0;
    for (const isle of isles) {
      const group = new THREE.Group();
      group.position.set(isle.x, isle.y, isle.z);
      const built = buildIsland({ noise, rng, R: isle.R, topH: isle.rock ? isle.R * 0.15 : isle.topH, depth: isle.depth, P, light, seed: rng.range(0, 100) });
      group.add(new THREE.Mesh(built.geometry, islandMat));

      if (!isle.rock) {
        const area = [-isle.R * 1.3, isle.R * 1.3, -isle.R * 1.3, isle.R * 1.3];
        const ok = (x, z, minU = 0, maxU = 0.82) => {
          const { u } = built.heightAt(x, z);
          return u > minU && u < maxU;
        };
        const hAt = (x, z) => built.heightAt(x, z).y;
        const density = (isle.R * isle.R) / 550;
        const kinds = [
          [pine, 0.45, (x, z) => ok(x, z) && noise.noise(x / 60 + isle.x, z / 60) > 0.05],
          [puff, 0.4, (x, z) => ok(x, z) && noise.noise(x / 60 + isle.x, z / 60) < 0.15],
          [bloom, P.blossomChance * 0.6, (x, z) => ok(x, z, 0.15, 0.75) && noise.noise(x / 45 - isle.z, z / 45) > 0.35],
        ];
        for (const [geo, share, accept] of kinds) {
          const count = Math.floor(density * share);
          if (count < 1) continue;
          const trees = scatterTrees({
            atmo,
            geometry: geo,
            count,
            rng,
            area,
            heightAt: hAt,
            accept,
            minScale: isle.R * 0.07,
            maxScale: isle.R * 0.13,
          });
          group.add(trees);
        }

        // Waterfalls on the side we can see.
        const toCam = Math.atan2(-isle.z, -isle.x);
        const nf = isle.R > 120 ? (isle.hero ? 2 : 1 + (rng.next() < 0.4 ? 1 : 0)) : rng.next() < 0.5 ? 1 : 0;
        for (let f = 0; f < nf; f++) {
          const a = toCam + (f === 0 ? rng.range(-0.5, 0.5) : rng.sign() * rng.range(0.7, 1.2));
          const lip = built.lipAt(a);
          const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
          const drop = isle.y + lip.y + 60;
          const width = isle.R * rng.range(0.07, 0.11);
          const geo = waterfallGeometry({ lip, out, width, drop });
          const mesh = new THREE.Mesh(geo, waterfallMaterial(atmo, { lit: [P.water, 1.4], shade: [P.cloudShade, 0.7], length: drop }));
          mesh.renderOrder = 5;
          group.add(mesh);
          falls.push(mesh);
          const base = lip.clone().addScaledVector(out, Math.sqrt(1) * drop * 0.05);
          spray.push(new THREE.Vector4(isle.x + base.x, 110, isle.z + base.z, width * 1.6));
        }
      }

      scene.add(group);
      const phase = rng.range(0, Math.PI * 2);
      const amp = isle.rock ? rng.range(2, 5) : rng.range(1, 2.5);
      bobbers.push([group, isle.y, phase, amp]);
      if (si < MAX_ISLES && (!isle.rock || isle.R > 20)) shadowData[si++].set(isle.x, isle.y, isle.z, isle.R * 0.9);
    }
    if (spray.length) scene.add(sprayPoints(atmo, { centers: spray, color: [P.cloudLit, 1.1], rng, addUpdater }));

    addUpdater((t) => {
      for (const [g, y0, ph, amp] of bobbers) g.position.y = y0 + Math.sin(t * 0.18 + ph) * amp;
    });

    const flockCenter = new THREE.Vector3(fwd.x * 700, camY + 120, fwd.z * 700);
    scene.add(createFlock(atmo, { rng, center: flockCenter, orbit: 380, color: new THREE.Color(P.earth).multiplyScalar(0.25) }));

    const motes = createParticles({
      rng,
      count: 500,
      box: [160, 70, 160],
      color: [P.sun, 1.6],
      size: 0.28,
      velocity: [0.4, 0.15, 0.2],
      sway: 1.4,
      twinkle: 0.7,
      opacity: 0.8,
    });
    scene.add(motes.object);
    addUpdater(motes.update);

    const side = heading(look + 90);
    return {
      post: {
        exposure: P === PALETTES[2] ? 0.85 : 0.95,
        bloom: [0.55, 0.6, 0.9],
        godRays: { strength: 0.55, threshold: 1.5, tint: P.sun },
        vignette: 0.36,
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.012) * 60;
        const along = Math.sin(t * 0.008) * 70;
        pos.set(side.x * sway + fwd.x * along, camY + Math.sin(t * 0.05) * 6, side.z * sway + fwd.z * along);
        const aim = heading(look + Math.sin(t * 0.011) * 10);
        target.set(pos.x + aim.x * 1000, pos.y - 85 + Math.sin(t * 0.017) * 20, pos.z + aim.z * 1000);
      },
    };
  },
};
