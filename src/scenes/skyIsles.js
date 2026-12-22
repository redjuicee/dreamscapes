import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { creepers, foliageMaterial, plant } from '../flora.js';
import { broadleafGeometry, withSway } from '../natureKit.js';
import { createParticles } from '../particles.js';
import { addRockDetail } from '../rock.js';
import { firGeometry, scatterTrees } from '../trees.js';
import { DEG, fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// Floating islands above a sea of clouds. Everything is procedural: the islands are lathed
// from noise and lit once into vertex colours, the cloud sea and the waterfalls are shaders.

const PALETTES = [
  {
    // golden afternoon: warm sandstone in low sun, a deep blue sky, cool lilac shadows in the clouds
    zenith: '#1d4fae', horizon: '#ffc48e', ground: '#d9b8a8', sun: '#ffc98a', skyAmb: '#6f9be8',
    cloudLit: '#fff1de', cloudShade: '#7d86c8', haze: '#f6c9a2',
    grass: '#4f9a2c', grassLit: '#b4dc4e', earth: '#8a5636', rock: '#b98a62',
    leaf: ['#2c6e26', '#86c043'], blossom: ['#e0688e', '#ffc4d6'], blossomChance: 0.2,
    water: '#e4f6ff', sunEl: [9, 15], exposure: 1.0, saturation: 1.15,
  },
  {
    // pastel dawn: rose light, violet shade, pink blossom
    zenith: '#2d4cb2', horizon: '#ffb9a4', ground: '#d0b4cc', sun: '#ffb48e', skyAmb: '#8494e0',
    cloudLit: '#ffeee4', cloudShade: '#7c80c8', haze: '#f4c8c0',
    grass: '#5c963e', grassLit: '#bfd877', earth: '#86566a', rock: '#b48a8e',
    leaf: ['#356c36', '#8cbe68'], blossom: ['#e8749e', '#ffd2e6'], blossomChance: 0.55,
    water: '#eef0ff', sunEl: [6, 11], exposure: 1.0, saturation: 1.06,
  },
  {
    // bright, clear midday blue: crisp white clouds, green tops, pale limestone
    zenith: '#1758bd', horizon: '#bfe0ff', ground: '#b4c8e0', sun: '#fff0d4', skyAmb: '#7fb0f0',
    cloudLit: '#ffffff', cloudShade: '#7f9bd2', haze: '#d4e8ff',
    grass: '#3f9a36', grassLit: '#a6d85a', earth: '#8a6446', rock: '#c4a47e',
    leaf: ['#276a2e', '#72b848'], blossom: ['#e0a838', '#ffe28a'], blossomChance: 0.15,
    water: '#eef9ff', sunEl: [20, 30], exposure: 0.96, saturation: 1.18,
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

      // heaped little domes on top of the broad swells; each size melts away before it gets too fine
      float detailField(vec2 p, float e) {
        vec2 q = p + uDrift * uTime * 900.0;
        float n = dsNoise(q * 0.011);
        float h = seaField(p) + (n - 0.5) * 0.09;
        if (e > 60.0) return h;
        q += 40.0 * vec2(n, 1.0 - n);
        float b1 = 1.0 - abs(dsNoise(q * 0.0085) * 2.0 - 1.0);
        h += 0.085 * (sqrt(max(b1, 0.0)) - 0.6) * (1.0 - smoothstep(25.0, 60.0, e));
        if (e > 28.0) return h;
        float b2 = 1.0 - abs(dsNoise(q * 0.021 + 3.0) * 2.0 - 1.0);
        h += 0.04 * (sqrt(max(b2, 0.0)) - 0.6) * (1.0 - smoothstep(12.0, 28.0, e));
        if (e > 11.0) return h;
        float b3 = 1.0 - abs(dsNoise(q * 0.055 + 8.0) * 2.0 - 1.0);
        return h + 0.018 * (sqrt(max(b3, 0.0)) - 0.6) * (1.0 - smoothstep(5.0, 11.0, e));
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = length(V);
        V /= dist;
        float fade = exp(-dist / 9000.0);

        // Normal from the noise slope; the step widens with distance so far clouds stay smooth.
        float e = 3.0 + dist * 0.006;
        float h0 = detailField(vWorld.xz, e);
        float hx = detailField(vWorld.xz + vec2(e, 0.0), e);
        float hz = detailField(vWorld.xz + vec2(0.0, e), e);
        float k = uHeight * 1.8 * fade;
        vec3 N = normalize(vec3(-(hx - h0) / e * k, 1.0, -(hz - h0) / e * k));

        // Billow tops catch the sun; the troughs between them sink into cool, coloured shade,
        // which is what gives the sea its depth instead of a flat white sheet.
        float ndl = dot(N, uSunDir);
        float top = smoothstep(0.2, 0.9, h0);
        float lit = clamp(ndl * 0.75 + 0.3, 0.0, 1.0) * (0.35 + 0.65 * top);
        vec3 col = mix(uShade, uLit * mix(vec3(1.0), uSunColor, 0.6), lit);
        col *= mix(0.45, 1.0, top);

        // Silver edges on thin cloud when looking into the sun.
        float fwd = pow(max(dot(-V, uSunDir), 0.0), 6.0);
        col += uSunColor * uLit * fwd * 0.35 * (1.0 - 0.7 * top);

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
  // Fewer segments for the smaller islands and rocks: they never fill much of the screen.
  const SEG = R > 150 ? 112 : R > 60 ? 72 : 32;
  const TOP = R > 60 ? 18 : 8;
  const BOT = R > 60 ? 30 : 16;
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
        // buttresses that run down the rock, broken into ledges; every term wraps round without a seam
        const ledge = Math.sin(t * 26 + 3 * noise.noise(c * 1.7 + seed, s * 1.7)) * 0.035;
        const jag = 1 + (0.2 * noise.noise(c * 2.6 + seed * 3, s * 2.6 + t * 1.8) + 0.09 * noise.noise(c * 6.5 - seed, s * 6.5 + t * 5) + ledge) * (0.35 + 0.65 * smoothstep(0, 0.3, t));
        // full-bodied under the lip, then drawn in, so the root hangs like a torn-out block and not a cone
        const body = 0.62 * (1 - Math.pow(t, 1.7)) + 0.38 * Math.pow(1 - t, 1.6);
        const r = re * body * jag * (1 - 0.06 * smoothstep(0, 0.15, t));
        x = c * r;
        z = s * r;
        // some sides hang lower than others: a few blunt spurs around the deepest one
        const hang = 0.86 + 0.3 * noise.noise(c * 1.5 + seed, s * 1.5 - seed) + 0.2 * noise.noise(c * 3.4 - seed, s * 3.4);
        y = -lipDrop - depth * Math.pow(t, 0.85) * (1 + (hang - 1) * Math.sin(t * Math.PI * 0.8) * 1.1);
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
      index.push(a, b, c, b, d, c); // facing outwards
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.userData.top = (TOP + 1) * (SEG + 1);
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
      alb = alb.map((c) => c * (0.38 - 0.08 * t));
      ao = 1 - 0.35 * smoothstep(0.0, 0.08, t) * (1 - t) - 0.15 * t;
    }
    const ndl = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
    const wrap = Math.max(0, (nx * L.x + ny * L.y + nz * L.z) * 0.5 + 0.5);
    const up = ny * 0.5 + 0.5;
    for (let c = 0; c < 3; c++) {
      // Sky light from above, bright bounce light from the cloud sea from below.
      // The shaded side is never flat grey: the sun-warmed clouds glow up into it.
      const amb = light.bounce[c] * (1 + 0.45 * (1 - ndl) * (1 - up)) + (light.sky[c] - light.bounce[c]) * up;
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

// A brook winds down the meadow to every waterfall. The geometry only says how far a point lies from
// the straight line between the island's middle and the lip; the shader bends it and fills it in.
function addStreams(geometry, streams, R) {
  const pos = geometry.attributes.position;
  const a = new Float32Array(pos.count * 4).fill(1e4); // the underside keeps this, so no water runs there
  streams.slice(0, 2).forEach(([out, width], s) => {
    for (let i = 0; i < geometry.userData.top; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      a[i * 4 + s * 2] = (x * -out.z + z * out.x) / width;
      a[i * 4 + s * 2 + 1] = (x * out.x + z * out.z) / R;
    }
  });
  geometry.setAttribute('aStream', new THREE.BufferAttribute(a, 4));
}

function addStreamWater(material, P) {
  const base = material.onBeforeCompile;
  const uniforms = { uBrook: { value: new THREE.Color(P.water).multiplyScalar(0.55).lerp(new THREE.Color(P.skyAmb), 0.45) }, uBank: { value: new THREE.Color(P.earth).multiplyScalar(0.3) } };
  material.onBeforeCompile = (shader) => {
    base(shader);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aStream;\nvarying vec4 vStream;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStream = aStream;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec4 vStream;\nuniform vec3 uBrook;\nuniform vec3 uBank;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec3 bn = cross(dFdx(vRock), dFdy(vRock));
          float flatTop = smoothstep(0.45, 0.75, abs(bn.y) / max(length(bn), 1e-9));
          for (int s = 0; s < 2; s++) {
            vec2 st = s == 0 ? vStream.xy : vStream.zw; // widths across, share of the way to the lip
            if (st.y < 0.05 || st.y > 1.2 || flatTop <= 0.0) continue;
            float bend = (sin(st.y * 11.0 + 1.3) * 1.3 + sin(st.y * 23.0) * 0.5) * (1.0 - smoothstep(0.6, 0.95, st.y));
            float wide = 0.16 + 0.34 * smoothstep(0.1, 1.0, st.y);
            float d = abs(st.x - bend) / wide;
            float bank = 1.0 - smoothstep(1.0, 1.7, d);
            float water = 1.0 - smoothstep(0.75, 1.0, d);
            float glitter = dsNoise(vec2(st.x * 9.0, st.y * 60.0 - uTime * 1.2));
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uBank, bank * 0.55 * flatTop);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uBrook * (0.6 + 0.7 * glitter), water * flatTop);
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-isle';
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
  const per = 24;
  const p = new Float32Array(centers.length * per * 3);
  const seed = new Float32Array(centers.length * per);
  let k = 0;
  for (const c of centers) {
    for (let i = 0; i < per; i++) {
      p[k * 3] = c.x + rng.range(-1.4, 1.4) * c.w;
      p[k * 3 + 1] = c.y + rng.range(-0.3, 0.5) * c.w;
      p[k * 3 + 2] = c.z + rng.range(-1.4, 1.4) * c.w;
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
      varying float vSeed;
      varying vec3 vViewPos;
      void main() {
        vSeed = aSeed;
        float life = fract(uTime * 0.03 + aSeed);
        vec3 p = position + vec3(sin(aSeed * 50.0 + uTime * 0.1) * 20.0, life * 70.0, cos(aSeed * 31.0 + uTime * 0.1) * 20.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_PointSize = (70.0 + aSeed * 60.0) * (0.6 + life) * uScale / max(-mv.z, 1.0);
        vAlpha = smoothstep(0.0, 0.2, life) * (1.0 - life);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uColor;
      varying float vAlpha;
      varying float vSeed;
      varying vec3 vViewPos;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        vec2 q = gl_PointCoord * 3.0 + vSeed * 40.0;
        float torn = smoothstep(0.25, 0.8, dsNoise(q + vec2(0.0, uTime * 0.12)) * 0.65 + dsNoise(q * 2.6 - uTime * 0.1) * 0.35);
        float a = exp(-d * d * 14.0) * smoothstep(0.5, 0.3, d) * torn;
        gl_FragColor = vec4(atmoFog(uColor, vViewPos), a * vAlpha * 0.2);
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

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-15, 15);
    const sunSide = rng.sign();
    // The sun sits off to one side, near the edge of the frame: its glow warms that side of the sky
    // and it rakes across the islands, so they read as solid forms with a lit and a shaded side.
    const sunDir = sunDirection(look + sunSide * rng.range(30, 44), rng.range(...P.sunEl));
    const camY = 430;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.6,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.62, 6, 60, 0.8],
      horizonGlow: 0.45,
      // Thin, low-lying haze: the far islands soften into the horizon colour, the near ones stay crisp.
      fog: { density: 0.00016, falloff: 0.0026, base: 0, tint: [P.haze, 0.15] },
      clouds: {
        cover: rng.range(0.15, 0.32),
        scale: 0.8,
        lit: [P.cloudLit, 1.1],
        shade: P.cloudShade,
        opacity: 0.6,
        height: 0.4,
        wind: [0.003, 0.001],
      },
    });

    const light = {
      sunDir,
      sun: lin(P.sun, 3.2),
      sky: lin(P.skyAmb, 0.75),
      // the cloud sea below is a giant soft reflector, tinted by the sun it reflects
      bounce: mix3(lin(P.cloudLit, 0.55), lin(P.sun, 0.6), 0.6),
    };

    // --- Lay out the islands: one hero island, a few big ones, a scatter of small rocks.
    const fwd = heading(look);
    const isles = [];
    const clearOfCamera = (x, z, R) => Math.hypot(x, z) > R + 260;
    // Where an island sits in the view, as angles seen from the camera: [left, right, bottom, top].
    const screenBox = (az, dist, R, y, depth, topH) => {
      const w = Math.atan2(R, dist) / DEG;
      return [az - w, az + w, Math.atan2(y - depth - camY, dist) / DEG, Math.atan2(y + topH - camY, dist) / DEG];
    };
    const overlaps = (a, b, margin) => a[0] < b[1] + margin && b[0] < a[1] + margin && a[2] < b[3] + margin && b[2] < a[3] + margin;
    const place = (az, dist, R, y, extra = {}) => {
      const d = heading(az);
      const x = d.x * dist;
      const z = d.z * dist;
      if (!clearOfCamera(x, z, R)) return false;
      for (const o of isles) if (Math.hypot(x - o.x, z - o.z) < (R + o.R) * 1.25) return false;
      const depth = R * (extra.depthK ?? rng.range(1.6, 2.3));
      const topH = R * rng.range(0.16, 0.3);
      // Keep the view tidy: islands never overlap one another on screen (no rock in front of the
      // hero, no island hanging straight under another).
      const box = screenBox(az, dist, R, y, depth, topH);
      for (const o of isles) if (overlaps(box, o.box, o.hero ? 2 : 1)) return false;
      isles.push({ x, z, y, R, depth, topH, box, ...extra });
      return true;
    };
    // The hero island sits a little below eye level, so we look down onto its meadow.
    const heroAz = look + sunSide * -rng.range(8, 15);
    place(heroAz, rng.range(950, 1100), rng.range(230, 275), camY - rng.range(135, 165), { hero: true, depthK: rng.range(1.4, 1.75) });
    // The big islands float around the horizon, from a little above eye level to well below it,
    // so none looms over the top corners of the frame.
    for (let tries = 0; tries < 200 && isles.length < 7; tries++) {
      const dist = rng.range(900, 4200);
      place(look + rng.range(-75, 75), dist, rng.range(90, 230) * (0.6 + dist / 6000), camY + dist * Math.tan(rng.range(-11, 3) * DEG));
    }
    // Loose rocks drift at heights that keep them inside the frame, never cut by its bottom edge.
    for (let tries = 0; tries < 300 && isles.length < 14; tries++) {
      const dist = rng.range(450, 2400);
      place(look + rng.range(-70, 70), dist, rng.range(12, 38), camY + dist * Math.tan(rng.range(-15, 3) * DEG), { rock: true, depthK: rng.range(0.85, 1.4) });
    }

    const shadowData = Array.from({ length: MAX_ISLES }, () => new THREE.Vector4(0, 0, 0, 0));
    const sea = createCloudSea(atmo, {
      lit: [P.cloudLit, 1.05],
      shade: [P.cloudShade, 0.62],
      height: 170,
      drift: [0.0035, 0.0012],
      isles: shadowData,
    });
    scene.add(sea);

    const treeLight = { ...light, ground: light.bounce };
    const pine = firGeometry({ rng, leafDark: lin(P.leaf[0], 0.45), leafLight: lin(P.leaf[1], 0.55), trunk: lin('#4a3324', 0.4), light: treeLight, tiers: 9, boughs: 8, slim: 1.15 });
    const crownTree = (dark, bright, spread) =>
      broadleafGeometry({ rng, light: treeLight, bark: lin('#4a3324', 0.35), leafDark: dark, leafLight: bright, puffs: 12, spread, crown: 0.6, detail: 1, limbSegments: 4, translucency: 0.35, underside: 0.3 });
    const puff = crownTree(lin(P.leaf[0], 0.42), lin(P.leaf[1], 0.6), 0.44);
    const bloom = crownTree(lin(P.blossom[0], 0.5), lin(P.blossom[1], 0.65), 0.5);

    const islandMat = addRockDetail(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { scale: 0.2, strength: 0.85 });
    const vine = creepers({ rng, light: treeLight, dark: lin(P.leaf[0], 0.4), leaf: lin(P.leaf[1], 0.5), strands: 5, wide: 0.5, cards: 9, cardSize: 0.16 });
    const vineMat = foliageMaterial(atmo, { shape: 'leaf', cells: 3, base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0, key: 'isle-vine' }) });
    addStreamWater(islandMat, P);
    const falls = [];
    const spray = [];
    const bobbers = [];
    let si = 0;
    for (const isle of isles) {
      const group = new THREE.Group();
      group.position.set(isle.x, isle.y, isle.z);
      const built = buildIsland({ noise, rng, R: isle.R, topH: isle.rock ? isle.R * 0.15 : isle.topH, depth: isle.depth, P, light, seed: rng.range(0, 100) });
      group.add(new THREE.Mesh(built.geometry, islandMat));

      if (isle.rock) addStreams(built.geometry, [], isle.R);
      else {
        const area = [-isle.R * 1.3, isle.R * 1.3, -isle.R * 1.3, isle.R * 1.3];
        const ok = (x, z, minU = 0, maxU = 0.82) => {
          const { u } = built.heightAt(x, z);
          return u > minU && u < maxU;
        };
        const hAt = (x, z) => built.heightAt(x, z).y;
        const density = (isle.R * isle.R) / 480;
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
        const streams = [];
        for (let f = 0; f < nf; f++) {
          const a = toCam + (f === 0 ? rng.range(-0.5, 0.5) : rng.sign() * rng.range(0.7, 1.2));
          const lip = built.lipAt(a);
          const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
          const drop = isle.y + lip.y + 60;
          const width = isle.R * rng.range(0.07, 0.11);
          const geo = waterfallGeometry({ lip, out, width, drop });
          const mesh = new THREE.Mesh(geo, waterfallMaterial(atmo, { lit: [P.water, 1.4], shade: [P.cloudShade, 0.7], length: drop }));
          mesh.renderOrder = 5;
          streams.push([out, width]);
          group.add(mesh);
          falls.push(mesh);
          const base = lip.clone().addScaledVector(out, Math.sqrt(1) * drop * 0.05);
          spray.push(new THREE.Vector4(isle.x + base.x, 110, isle.z + base.z, width * 1.6));
        }
        addStreams(built.geometry, streams, isle.R);

        // Creepers trail from the turf over the bare rock, thickest on the sides we see.
        const vines = [];
        for (let k = 0; k < (isle.hero ? 80 : Math.round(isle.R / 6)); k++) {
          const a = toCam + rng.range(-1.7, 1.7);
          if (streams.some(([o, w]) => Math.abs(Math.atan2(Math.sin(a - Math.atan2(o.z, o.x)), Math.cos(a - Math.atan2(o.z, o.x)))) < (w * 1.3) / isle.R)) continue;
          const lip = built.lipAt(a);
          vines.push({ x: lip.x * 0.985, z: lip.z * 0.985, y: lip.y - isle.R * 0.02, k: isle.R * rng.range(0.1, 0.3), w: rng.range(0.6, 1), yaw: Math.PI / 2 - a, tx: 0, tz: 0, tint: rng.range(0.7, 1.15) });
        }
        if (vines.length) group.add(plant(vine, vineMat, vines, () => 0, { sink: 0 }));
      }

      scene.add(group);
      const phase = rng.range(0, Math.PI * 2);
      const amp = isle.rock ? rng.range(2, 5) : rng.range(1, 2.5);
      bobbers.push([group, isle.y, phase, amp]);
      if (si < MAX_ISLES && (!isle.rock || isle.R > 20)) shadowData[si++].set(isle.x, isle.y, isle.z, isle.R * 0.9);
    }
    // Only loop over the islands that actually cast a shadow on the sea.
    shadowData.length = Math.max(si, 1);
    sea.material.defines.ISLES = shadowData.length;
    if (spray.length) scene.add(sprayPoints(atmo, { centers: spray, color: [P.cloudLit, 1.1], rng, addUpdater }));

    addUpdater((t) => {
      for (const [g, y0, ph, amp] of bobbers) g.position.y = y0 + Math.sin(t * 0.18 + ph) * amp;
    });

    const flockCenter = new THREE.Vector3(fwd.x * 700, camY + 120, fwd.z * 700);
    scene.add(createFlock(atmo, { rng, center: flockCenter, orbit: 380, color: new THREE.Color(P.earth).multiplyScalar(0.25) }));

    const motes = createParticles({
      rng,
      count: 300,
      box: [160, 70, 160],
      color: [P.sun, 1.1],
      size: 0.2,
      velocity: [0.4, 0.15, 0.2],
      sway: 1.4,
      twinkle: 0.7,
      opacity: 0.5,
    });
    scene.add(motes.object);
    addUpdater(motes.update);

    const side = heading(look + 90);
    return {
      post: {
        exposure: P.exposure,
        // Bloom and shafts only catch the sun and the brightest rims, never the whole cloud sea.
        bloom: [0.32, 0.5, 1.7],
        godRays: { strength: 0.35, threshold: 2.8, tint: P.sun },
        vignette: 0.3,
        grade: { contrast: 1.1, saturation: P.saturation, lift: '#0b0a26', gain: '#fff2de' },
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.012) * 60;
        const along = Math.sin(t * 0.008) * 70;
        pos.set(side.x * sway + fwd.x * along, camY + Math.sin(t * 0.05) * 6, side.z * sway + fwd.z * along);
        // On a tall, narrow screen the view turns towards the hero island so it stays in frame.
        const narrow = smoothstep(1.4, 0.6, camera.aspect);
        const aim = heading(look + (heroAz - look) * narrow + Math.sin(t * 0.011) * (10 - 6 * narrow));
        target.set(pos.x + aim.x * 1000, pos.y - 85 + Math.sin(t * 0.017) * 20, pos.z + aim.z * 1000);
      },
    };
  },
};
