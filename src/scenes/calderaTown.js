import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { createOcean } from '../ocean.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, lerp, lin, smoothstep, sunDirection } from '../util.js';

// A whitewashed town stepping down the inside of a drowned volcano: blue domes, bell arches and
// bougainvillea above a wide sea. The town is one mesh with a real shadow map, drawn once at load.
const PALETTES = [
  {
    name: 'golden hour',
    zenith: '#2a5aa8', horizon: '#ffb070', ground: '#28304a', skyCurve: 0.55, sunEl: 12, sunAz: [62, 76],
    sun: '#ffb472', sunK: 2.9, sky: ['#7290d8', 0.46], bounce: ['#ffc08a', 0.16], glow: [0.5, 14, 60, 0.8], horizonGlow: 0.4,
    clouds: { cover: 0.34, lit: ['#ffc090', 1.05], shade: '#7a6a90', opacity: 0.75 }, haze: ['#ffb888', 0.12],
    deep: '#06263e', scatter: '#1c6a80', glitter: 0.6, lamps: 0.25, exposure: 0.74,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#0a1030', gain: '#fff8ee' },
  },
  {
    name: 'rose dusk',
    zenith: '#27357e', horizon: '#ff8e86', ground: '#1e2240', skyCurve: 0.5, sunEl: 2.6, sunAz: [22, 28],
    sun: '#ff8a62', sunK: 1.7, sky: ['#6a82e0', 0.52], bounce: ['#ffb0a0', 0.11], glow: [0.5, 12, 55, 0.85], horizonGlow: 0.55,
    clouds: { cover: 0.42, lit: ['#ff92a0', 1.0], shade: '#4a3f7a', opacity: 0.8 }, haze: ['#c090c0', 0.25],
    deep: '#071a38', scatter: '#24507a', glitter: 0.55, lamps: 1, exposure: 0.92,
    grade: { contrast: 1.1, saturation: 1.1, lift: '#0c0c30', gain: '#fff4f0' },
  },
  {
    name: 'bright afternoon',
    zenith: '#1450b0', horizon: '#a8d0ee', ground: '#30506a', skyCurve: 0.7, sunEl: 34, sunAz: [78, 96],
    sun: '#fff0d8', sunK: 2.25, sky: ['#7aa8ee', 0.44], bounce: ['#ffe8d0', 0.24], glow: [0.35, 18, 60, 0.6], horizonGlow: 0.08,
    clouds: { cover: 0.24, lit: ['#ffffff', 1.0], shade: '#a8b8d4', opacity: 0.7 }, haze: ['#b8d8f0', 0.2],
    deep: '#023a68', scatter: '#1a86a0', glitter: 0.35, lamps: 0, exposure: 0.66,
    grade: { contrast: 1.08, saturation: 1.14, lift: '#04122a', gain: '#fffdf6' },
  },
];

const K = { white: 0, rock: 1, gloss: 2, glass: 3, paint: 4, leaf: 5, pool: 6 };
const EYE = 90; // metres above the sea

// ---------------------------------------------------------------------------------------------

function townMaterial(atmo, shared, taps) {
  return new THREE.ShaderMaterial({
    name: 'Caldera',
    defines: { TAPS: taps },
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      flat varying vec2 vInfo;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vCol = color;
        vInfo = aInfo;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      /* glsl */ `
      uniform sampler2D uShadowMap;
      uniform mat4 uShadowMatrix;
      uniform float uShadowTexel;
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uBounce;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      flat varying vec2 vInfo;

      float sunlit(vec3 P, vec3 N, float nl) {
        vec4 s = uShadowMatrix * vec4(P + N * 0.32, 1.0);
        vec3 q = s.xyz * 0.5 + 0.5;
        if (q.x <= 0.002 || q.x >= 0.998 || q.y <= 0.002 || q.y >= 0.998) return 1.0;
        float bias = 0.0004;
        float a = dsHash12(gl_FragCoord.xy) * 6.2832;
        mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
        float lit = 0.0;
        for (int i = 0; i < TAPS; i++) {
          float fi = float(i) + 0.5;
          float th = fi * 2.39996;
          vec2 o = r * vec2(cos(th), sin(th)) * sqrt(fi / float(TAPS)) * uShadowTexel * 1.7;
          lit += step(q.z - bias, texture2D(uShadowMap, q.xy + o).r);
        }
        return lit / float(TAPS);
      }

      void main() {
        vec3 N = vN / max(length(vN), 1e-5);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec3 col;
        if (vInfo.y > 0.0) {
          col = vCol * vInfo.y;
        } else {
          float k = vInfo.x;
          vec3 alb = vCol;
          float near = 1.0 - smoothstep(30.0, 160.0, dist);
          float through = 0.0, gloss = 0.0;
          if (k < 0.5) {
            // lime wash over uneven plaster: brush marks, and a little grey where rain runs
            float u = abs(N.x) > abs(N.z) ? vWorld.z : vWorld.x;
            float n = dsNoise3(vWorld * vec3(1.1, 0.7, 1.1));
            float m = dsNoise(vec2(u * 2.7, vWorld.y * 0.5));
            alb *= 0.9 + 0.08 * n + 0.07 * m;
            alb *= mix(vec3(1.0), vec3(0.97, 0.99, 1.03), n);
            if (near > 0.0) {
              vec3 g = vec3(dsNoise3(vWorld * 5.0), dsNoise3(vWorld * 5.0 + 9.0), dsNoise3(vWorld * 5.0 + 21.0)) - 0.5;
              float close = 1.0 - smoothstep(3.0, 14.0, dist);
              if (close > 0.0) {
                // the wall under our hands: trowel sweeps, chips, a few hairline cracks
                vec2 q = abs(N.y) > 0.6 ? vWorld.xz : vec2(u, vWorld.y);
                float sweep = dsNoise(q * vec2(3.0, 11.0) + dsNoise(q * 2.3) * 3.0);
                float grit = dsNoise(q * 46.0);
                float crack = abs(dsNoise(q * 1.9 + dsNoise(q * 7.0) * 0.35 + 11.0) - 0.5);
                alb *= mix(1.0, (0.88 + 0.16 * sweep) * (0.94 + 0.1 * grit), close);
                alb *= 1.0 - 0.16 * close * (1.0 - smoothstep(0.001, 0.005, crack)) * smoothstep(0.45, 0.6, dsNoise(q * 0.8 + 3.0));
                g.xz += (vec2(sweep, grit) - 0.5) * 1.3 * close;
              }
              N += g * 0.1 * near;
              N /= max(length(N), 1e-4);
            }
          } else if (k < 1.5) {
            // volcanic beds: ash, red scoria and dark lava, warped a little
            float warp = dsNoise3(vWorld * 0.03) * 9.0 + dsNoise3(vWorld * 0.15) * 1.6;
            float h = vWorld.y + warp;
            float beds = dsNoise(vec2(h * 0.32, 1.5));
            float fine = dsNoise(vec2(h * 1.7, dot(vWorld.xz, vec2(0.03, 0.04))));
            float crack = dsNoise3(vWorld * vec3(0.42, 0.13, 0.42));
            float steep = 1.0 - smoothstep(0.5, 0.85, N.y);
            vec3 r1 = mix(vec3(0.2, 0.13, 0.1), vec3(0.42, 0.2, 0.13), smoothstep(0.3, 0.6, beds));
            r1 = mix(r1, vec3(0.44, 0.37, 0.3), smoothstep(0.6, 0.85, beds));
            vec3 rock = r1 * (0.55 + 0.7 * fine) * mix(0.5, 1.0, smoothstep(0.22, 0.45, crack));
            alb = mix(vCol * (0.7 + 0.6 * dsNoise3(vWorld * 0.6)), rock, steep);
            alb *= 0.75 + 0.5 * mix(0.5, dsNoise3(vWorld * 1.9), near);
          } else if (k < 2.5) {
            gloss = 1.0;
            alb *= 0.92 + 0.16 * dsNoise3(vWorld * 1.4);
          } else if (k < 3.5) {
            gloss = 2.0;
          } else if (k < 4.5) {
            alb *= 0.85 + 0.3 * dsNoise(vec2((vWorld.x + vWorld.z) * 9.0, vWorld.y * 0.8));
          } else if (k < 5.5) {
            through = 1.0;
          }
          float nl = dot(N, uSunDir);
          float shade = nl > 0.0 || through > 0.0 ? sunlit(vWorld, N, nl) : 0.0;
          float dif = mix(max(nl, 0.0), 0.35 + 0.5 * abs(nl), through);
          float up = N.y * 0.5 + 0.5;
          vec3 light = uSunLight * dif * shade + uSkyLight * (0.3 + 0.7 * up);
          // white walls hand the sunlight on to each other
          light += uBounce * (0.45 + 0.55 * (1.0 - up)) * uSunLight;
          col = alb * light;
          if (gloss > 0.0) {
            vec3 R = reflect(-V, N);
            float fr = 0.04 + 0.96 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
            vec3 H = uSunDir + V;
            H /= max(length(H), 1e-4);
            float p = gloss > 1.5 ? 300.0 : 60.0;
            vec3 env = atmoBase(normalize(vec3(R.x, abs(R.y) + 0.02, R.z)));
            col += env * fr * (gloss > 1.5 ? 0.9 : 0.4) + uSunLight * shade * pow(max(dot(N, H), 0.0), p) * (gloss > 1.5 ? 2.0 : 0.35);
          }
          if (k > 5.5) {
            // a small pool: pale tiles under rippling water
            vec2 q = vWorld.xz;
            float c = dsNoise(q * 3.0 + uTime * 0.5) + dsNoise(q * 3.7 - uTime * 0.4);
            vec3 body = vCol * (uSkyLight + uSunLight * 0.25) * (0.8 + 0.5 * smoothstep(0.9, 1.3, c));
            vec3 R = reflect(-V, vec3(0.0, 1.0, 0.0));
            float fr = 0.03 + 0.97 * pow(clamp(1.0 - V.y, 0.0, 1.0), 5.0);
            col = mix(body, atmoBase(normalize(vec3(R.x + (c - 1.0) * 0.06, abs(R.y) + 0.01, R.z))), fr);
          }
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// Lamps: soft dots that keep a couple of pixels far away and dim instead of flickering.
function lampPoints(atmo, items, colour) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(items.flatMap((l) => l.p), 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(items.map((l) => l.s), 1));
  const m = new THREE.ShaderMaterial({
    name: 'CalderaLamps',
    uniforms: { ...atmo.uniforms, uCol: { value: new THREE.Color(...colour) }, uScale: { value: 800 } },
    vertexShader: /* glsl */ `
      attribute float aSize;
      uniform float uScale;
      varying float vK;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float px = aSize * uScale / max(-mv.z, 1.0);
        float sz = max(px, 2.4);
        vK = clamp(px / sz, 0.25, 1.0);
        gl_PointSize = sz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uCol;
      varying float vK;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = dot(q, q) * 4.0;
        if (r > 1.0) discard;
        gl_FragColor = vec4(uCol * exp(-r * 4.5) * (1.0 - r) * vK, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, m);
  points.frustumCulled = false;
  return { points, update: (t, camera, h) => (m.uniforms.uScale.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360))) };
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'caldera-town',
  title: 'Caldera Town',
  subtitle: 'White houses and blue domes stepping down to the sea',
  swatch: ['#f7efe4', '#1f63c0'],
  seed: 8,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    // phones and tablets: fewer, larger leaves, a coarser hill, plainer far houses, lighter shadows
    const light = window.matchMedia('(pointer: coarse)').matches;
    const P = rng.pick(PALETTES);
    const M = rng.sign(); // which side the town falls away to
    const sunDir = sunDirection(M * rng.range(P.sunAz[0], P.sunAz[1]), P.sunEl);
    const ox = rng.range(0, 500);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: [P.sun, 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { density: 0.0003, falloff: 0.004, base: 0, tint: P.haze },
      clouds: { ...P.clouds, scale: rng.range(1.0, 1.5), height: 0.14, wind: [0.003, 0.001] },
    });

    // --- the lie of the land ------------------------------------------------------------------
    // v runs ahead of the camera, u towards the sea. `coast` is where the cliff meets the water:
    // the shore steps back into a bay, then swings out in a long headland that faces us.
    const reach = rng.range(215, 250);
    const coast = (v) =>
      74 - 92 * smoothstep(0, 150, v) + reach * smoothstep(180, 455, v) - 330 * smoothstep(520, 860, v) + 5 * Math.sin(v * 0.045 + ox) + 9 * Math.sin(v * 0.017 + ox * 2);
    const PROFILE = [[-60, -14], [-6, -6], [4, 5], [12, 14], [30, 44], [122, 134], [170, 146], [420, 168]];
    const profile = (d) => {
      if (d <= PROFILE[0][0]) return PROFILE[0][1];
      for (let i = 1; i < PROFILE.length; i++) {
        const [d1, h1] = PROFILE[i];
        const [d0, h0] = PROFILE[i - 1];
        if (d <= d1) return lerp(h0, h1, (d - d0) / (d1 - d0));
      }
      return PROFILE[PROFILE.length - 1][1];
    };
    const depthAt = (h) => {
      for (let i = 1; i < PROFILE.length; i++) if (h <= PROFILE[i][1]) return lerp(PROFILE[i - 1][0], PROFILE[i][0], (h - PROFILE[i - 1][1]) / (PROFILE[i][1] - PROFILE[i - 1][1]));
      return 400;
    };
    const slopeOf = (v) => (coast(v + 3) - coast(v - 3)) / 6;
    const ground = (x, z) => {
      const v = -z;
      const u = M * x;
      const k = slopeOf(v);
      const d = (coast(v) - u) / Math.sqrt(1 + k * k * 0.6);
      const rough = smoothstep(-10, 10, d) * (1 - smoothstep(26, 60, d));
      const h = profile(d + fbm2(noise, x / 34 + ox, z / 34, 4) * 13 * rough) - 1.3 * smoothstep(20, 50, d);
      // the hill keeps back from the terrace, so it never leans into the view
      const shelf = EYE - 15.5 + Math.max(0, -u - 13 - Math.max(v, 0) * 0.35) * 1.05 + smoothstep(45, 110, v) * 90;
      return Math.min(h, shelf);
    };

    const b = builder();
    const white = lin('#f6f1ea');
    const creams = [white, white, white, white, lin('#f4e6cf'), lin('#f2d2b8'), lin('#eed6d0'), lin('#f3dfa8')];
    const blue = lin('#1450b4');
    const blues = [blue, lin('#1c62c8'), lin('#0f3f94'), lin('#2a7ab8')];
    const wood = lin('#5a3420');
    const glass = [0.02, 0.03, 0.045];
    const lampCol = lin('#ffc27a');
    const lamps = [];
    const lampAt = (p, s) => lamps.push({ p, s });

    // Flowers and leaves: hundreds of tiny bent cards around a centre.
    const petals = ['#e8207a', '#d81a8a', '#f03a8a', '#c81a9a'].map((c) => lin(c));
    const greens = ['#2f5a2a', '#3f6f34', '#26482a'].map((c) => lin(c));
    const bush = (cx, cy, cz, r, n, flower = 0.7, size = 0.07, squash = 0.8) => {
      const lump = rng.range(0, 6);
      if (light) {
        n = Math.ceil(n * 0.42);
        size *= 1.45;
      }
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, 6.283);
        const h = rng.range(-1, 1);
        const q = Math.sqrt(1 - h * h);
        const [nx, ny, nz] = [Math.cos(a) * q, h, Math.sin(a) * q];
        const R = r * (0.72 + 0.32 * rng.next()) * (1 + 0.25 * Math.sin(a * 3 + lump) * Math.cos(h * 4 + lump));
        const p = [cx + nx * R, cy + ny * R * squash, cz + nz * R];
        const s = size * rng.range(0.7, 1.35);
        // two directions roughly across the surface
        const t = rng.range(0, 6.283);
        const tx = [-Math.sin(a) * Math.cos(t) - Math.cos(a) * h * Math.sin(t), q * Math.sin(t) + rng.range(-0.4, 0.4), Math.cos(a) * Math.cos(t) - Math.sin(a) * h * Math.sin(t)];
        const ty = [ny * tx[2] - nz * tx[1] + rng.range(-0.3, 0.3), nz * tx[0] - nx * tx[2], nx * tx[1] - ny * tx[0]];
        const at = (i2, j) => [0, 1, 2].map((o) => p[o] + tx[o] * s * i2 + ty[o] * s * j);
        const bloom = rng.next() < flower * smoothstep(-0.9, 0.2, h + 0.4 * Math.sin(a * 2 + lump));
        const c = rng.pick(bloom ? petals : greens).map((v2) => v2 * rng.range(0.75, 1.25) * (0.65 + 0.35 * (h * 0.5 + 0.5)));
        b.quad(at(-1, 0), at(0, -0.8), at(1, 0), at(0, 0.8), c, K.leaf);
      }
    };

    // --- pieces of houses, in a frame where +x looks out over the sea --------------------------
    const arch = (x, y0, z, w, h, colour, kind, e = 0, n = 6) => {
      // an arched opening lying just proud of a wall that faces +x
      const r = w / 2;
      const ys = h - r;
      b.quad([x, y0, z + r], [x, y0, z - r], [x, y0 + ys, z - r], [x, y0 + ys, z + r], colour, kind, e);
      for (let i = 0; i < n; i++) {
        const [a0, a1] = [(i / n) * Math.PI, ((i + 1) / n) * Math.PI];
        const p = (a) => [x, y0 + ys + Math.sin(a) * r, z + Math.cos(a) * r];
        b.quad([x, y0 + ys, z], p(a0), p(a0), p(a1), colour, kind, e);
        b.quad([x, y0 + ys, z], p(a0), p(a1), p(a1), colour, kind, e);
      }
    };
    let plain = false; // far houses: just the holes in the walls
    const glow = (k) => (P.lamps > 0 && rng.next() < k * P.lamps ? lampCol : null);
    const opening = (x, y0, z, w, h, door, trim, arched) => {
      const lit = glow(door ? 0.35 : 0.5);
      if (!plain) b.box(x - 0.02, y0 + h / 2, z, 0.16, h + 0.22, w + 0.24, white.map((v) => v * 0.97), K.white);
      if (arched) arch(x + 0.07, y0, z, w, h, lit ?? (door ? trim : glass), lit ? 0 : door ? K.paint : K.glass, lit ? 1.5 : 0);
      else if (lit) b.quad([x + 0.07, y0, z + w / 2], [x + 0.07, y0, z - w / 2], [x + 0.07, y0 + h, z - w / 2], [x + 0.07, y0 + h, z + w / 2], lit, 0, 1.5);
      else b.quad([x + 0.07, y0, z + w / 2], [x + 0.07, y0, z - w / 2], [x + 0.07, y0 + h, z - w / 2], [x + 0.07, y0 + h, z + w / 2], door ? trim : glass, door ? K.paint : K.glass);
      if (!door) {
        // open shutters and glazing bars
        for (const s of [-1, 1]) {
          const c = z + s * w * 0.78;
          if (plain) b.quad([x + 0.12, y0, c + w * 0.25], [x + 0.12, y0, c - w * 0.25], [x + 0.12, y0 + h, c - w * 0.25], [x + 0.12, y0 + h, c + w * 0.25], trim, K.paint);
          else b.box(x + 0.1, y0 + h / 2, c, 0.06, h, w * 0.5, trim, K.paint);
        }
        if (!plain) {
          b.box(x + 0.09, y0 + h / 2, z, 0.04, h, 0.05, trim, K.paint);
          b.box(x + 0.09, y0 + h * 0.55, z, 0.04, 0.05, w, trim, K.paint);
        }
      } else if (rng.next() < 0.6 && P.lamps > 0) lampAt([x + 0.4, y0 + h + 0.25, z], 0.5);
    };
    const dome = (x, y, z, r, colour, seg = 20, ribs = 0) => {
      const pr = [];
      for (let i = 0; i <= 9; i++) {
        const a = (i / 9) * (Math.PI / 2);
        pr.push([Math.cos(a) * r + 0.001, Math.sin(a) * r * 0.96]);
      }
      b.lathe(x, y, z, pr, seg, colour, K.gloss);
      for (let i = 0; i < ribs; i++) {
        const a = (i / ribs) * Math.PI * 2;
        b.rod(pr.map(([q, h]) => [x + Math.cos(a) * (q + 0.01), y + h + 0.01, z + Math.sin(a) * (q + 0.01)]), 0.035, colour, K.gloss, 0, 4);
      }
      // a little lantern and a cross
      b.lathe(x, y + r * 0.94, z, [[r * 0.11, 0], [r * 0.11, r * 0.16], [r * 0.14, r * 0.18], [0.001, r * 0.28]], 8, white, K.white);
      const h0 = y + r * 1.2;
      const h = r * 0.42;
      b.box(x, h0 + h / 2, z, 0.07, h, 0.07, white, K.white);
      b.box(x, h0 + h * 0.62, z, 0.07, 0.07, h * 0.6, white, K.white);
    };
    const vault = (x0, x1, y, z, w, colour, kind = K.white) => {
      // a barrel roof running back into the hill, with its round gable
      const r = w / 2;
      const n = 10;
      const rise = 0.72;
      for (let i = 0; i < n; i++) {
        const [a0, a1] = [(i / n) * Math.PI, ((i + 1) / n) * Math.PI];
        const p = (x, a, e = 0) => [x, y + Math.sin(a) * (r + e) * rise, z + Math.cos(a) * (r + e)];
        b.quad(p(x1, a0), p(x0, a0), p(x0, a1), p(x1, a1), colour, kind);
        b.quad([x1, y, z], p(x1, a0), p(x1, a1), p(x1, a1), white, K.white);
      }
    };
    const belfry = (x, y, z, s) => {
      // a wall with three arched openings and a bell in each, stepped like a gable
      const w = 0.5 * s;
      const pier = (yy, zz, h, t) => b.box(x, yy + h / 2, zz, w, h, t, white, K.white);
      const bell = (yy, zz) => {
        b.lathe(x, yy, zz, [[0.24 * s, 0], [0.18 * s, 0.1 * s], [0.13 * s, 0.32 * s], [0.001, 0.4 * s]], 9, lin('#6a4a24'), K.gloss);
      };
      const span = (yy, zz, half, h) => {
        // two haunches over an opening, so it reads as an arch
        for (let i = 0; i < 5; i++) {
          const a = ((i + 0.5) / 5) * (Math.PI / 2);
          for (const q of [-1, 1]) b.box(x, yy + (h + Math.sin(a) * half) / 2 + 0.0, zz + q * Math.cos(a) * half, w, h - Math.sin(a) * half, half * 0.36, white, K.white);
        }
      };
      pier(y, z, 1.0 * s, 3.6 * s);
      for (const q of [-1.6, 0, 1.6]) pier(y + 1.0 * s, z + q * s, 1.5 * s, 0.42 * s);
      for (const q of [-0.8, 0.8]) {
        span(y + 2.0 * s, z + q * s, 0.6 * s, 0.75 * s);
        bell(y + 1.7 * s, z + q * s);
      }
      b.box(x, y + 2.85 * s, z, w * 1.3, 0.2 * s, 3.8 * s, white, K.white);
      for (const q of [-0.75, 0.75]) pier(y + 2.95 * s, z + q * s, 1.2 * s, 0.4 * s);
      span(y + 3.7 * s, z, 0.6 * s, 0.7 * s);
      bell(y + 3.45 * s, z);
      b.box(x, y + 4.45 * s, z, w * 1.3, 0.2 * s, 2.1 * s, white, K.white);
      b.box(x, y + 4.95 * s, z, 0.09, 0.9 * s, 0.09, white, K.white);
      b.box(x, y + 5.05 * s, z, 0.09, 0.09, 0.5 * s, white, K.white);
    };
    const umbrella = (x, y, z, c) => {
      b.rod([[x, y, z], [x, y + 2.3, z]], 0.035, wood, K.paint, 0, 5);
      b.lathe(x, y + 1.95, z, [[1.25, 0], [0.6, 0.32], [0.001, 0.5]], 8, c, K.leaf);
      b.box(x + 0.7, y + 0.25, z + 0.5, 1.6, 0.12, 0.55, white, K.white);
      b.box(x + 0.7, y + 0.25, z - 0.5, 1.6, 0.12, 0.55, white, K.white);
    };

    const house = (w, d, h, detail) => {
      const c = rng.pick(creams);
      const trim = rng.pick(blues);
      const deepBase = 9;
      b.box(-d / 2, (h - deepBase) / 2, 0, d, h + deepBase, w, c, K.white);
      const roll = rng.next();
      // front openings
      const n = w > 7 ? 3 : 2;
      const storeys = h > 5 ? 2 : 1;
      const arched = rng.next() < 0.45;
      for (let f = 0; f < storeys; f++) {
        const door = f === 0 ? Math.floor(rng.next() * n) : -1;
        for (let i = 0; i < n; i++) {
          const z = ((i + 0.5) / n - 0.5) * w * 0.9;
          if (i === door) opening(0, 0.02, z, 1.0, 2.1, true, trim, arched);
          else if (rng.next() < 0.85) opening(0, f * 2.9 + 0.95, z, 0.75, 1.15, false, trim, arched);
        }
      }
      // roofs
      if (roll < 0.24) {
        vault(-d, 0, h - 0.05, 0, w * 0.96, c);
        if (detail) arch(0.03, h + 0.25, 0, 0.7, 0.75, glass, K.glass);
      } else if (roll < 0.3) {
        const r = Math.min(w, d) * 0.4;
        b.lathe(-d / 2, h, 0, [[r * 1.08, 0], [r * 1.08, 0.7], [r * 1.0, 0.8]], 16, c, K.white);
        dome(-d / 2, h + 0.75, 0, r, rng.pick(blues), 16);
      } else {
        // a parapet all round, seen from above
        const t = 0.26;
        const p = 0.55;
        b.box(-t / 2 + 0.05, h + p / 2, 0, t, p, w + 0.1, c, K.white);
        b.box(-d + t / 2, h + p / 2, 0, t, p, w, c, K.white);
        for (const s of [-1, 1]) b.box(-d / 2, h + p / 2, s * (w / 2 - t / 2 + 0.05), d, p, t, c, K.white);
        if (rng.next() < 0.3) b.box(-d * 0.7, h + 1.15, rng.range(-0.2, 0.2) * w, d * 0.5, 2.3, w * 0.42, rng.pick(creams), K.white);
        if (detail && rng.next() < 0.5) {
          const z = rng.range(-0.3, 0.3) * w;
          b.box(-d * 0.35, h + 0.7, z, 0.5, 1.4, 0.5, c, K.white);
          b.box(-d * 0.35, h + 1.45, z, 0.66, 0.12, 0.66, c, K.white);
        }
      }
      // a terrace in front with its own low wall
      const T = rng.range(2.4, 3.8);
      b.box(T / 2, -deepBase / 2, 0, T, deepBase, w * rng.range(0.85, 1.1), rng.pick(creams), K.white);
      b.box(T - 0.12, 0.42, 0, 0.24, 0.84, w * 0.96, white, K.white);
      if (detail) {
        const r2 = rng.next();
        if (r2 < 0.16) {
          b.box(T * 0.55, 0.06, 0, T * 0.62, 0.12, w * 0.6, white, K.white);
          b.quad([T * 0.28, 0.13, w * 0.26], [T * 0.82, 0.13, w * 0.26], [T * 0.82, 0.13, -w * 0.26], [T * 0.28, 0.13, -w * 0.26], lin('#2ab8d0'), K.pool);
        } else if (r2 < 0.42) umbrella(T * 0.45, 0, rng.range(-0.25, 0.25) * w, rng.pick([lin('#f4ead8'), lin('#e8d8b8'), lin('#c8d8e8')]));
        else if (r2 < 0.62) {
          // a pergola with something climbing over it
          for (const [px, pz] of [[0.3, -0.35], [0.3, 0.35], [T - 0.4, -0.35], [T - 0.4, 0.35]]) b.box(px, 1.2, pz * w, 0.12, 2.4, 0.12, white, K.white);
          for (let i = 0; i < 6; i++) b.box(T / 2, 2.42, (i / 5 - 0.5) * w * 0.74, T, 0.09, 0.09, wood, K.paint);
          if (rng.next() < 0.75) bush(T * 0.35, 2.55, rng.sign() * w * 0.22, 1.25, 190, 0.8, 0.14, 0.42);
        } else if (r2 < 0.86) bush(T - 0.5, 0.75, rng.sign() * w * 0.36, rng.range(0.7, 1.1), 130, rng.next() < 0.7 ? 0.8 : 0.1, 0.13);
        if (rng.next() < 0.5) {
          // steps up the side to the next terrace
          const s = rng.sign();
          for (let i = 0; i < 12; i++) b.box(T - 0.4 - i * 0.44, 0.19 + i * 0.36 - 1.5, s * (w / 2 + 0.55), 0.46, 0.38 + 3, 1.1, white, K.white);
        }
      }
    };

    // --- the hero church, just below the terrace we stand on -----------------------------------
    const heroV = rng.range(27, 31);
    const heroU = rng.range(-2.5, 1.5);
    const heroY = 76.6;
    const world = (u, v) => [M * u, -v];
    const face = (v) => {
      // outward direction of the slope at v: (1, -slope) in (u, v)
      const k = slopeOf(v);
      return Math.atan2(k * -1, M) ; // rotation that sends local +x to the sea
    };
    const placeAt = (u, y, v, turn = 0) => {
      const [x, z] = world(u, v);
      b.at(x, y, z, face(v) + turn);
    };
    {
      placeAt(heroU, heroY, heroV, M * 0.35);
      b.box(0, 0.4, 0, 9.4, 9.2, 8.6, white, K.white);
      vault(-8.5, -3, 4.8, 0, 6.4, white);
      b.box(-7, 1.4, 0, 6, 7, 6.6, white, K.white);
      b.box(0, 5.08, 0, 9.8, 0.28, 9.0, white, K.white);
      // octagonal drum with small windows, then the dome
      b.lathe(0, 5.15, 0, [[3.85, 0], [3.85, 1.55], [4.1, 1.62], [4.1, 1.85], [3.7, 1.95]], 24, white, K.white);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.2;
        const [cx, cz] = [Math.cos(a) * 3.87, Math.sin(a) * 3.87];
        b.box(cx, 5.95, cz, 0.42, 0.95, 0.42, blue, K.glass);
      }
      dome(0, 7.05, 0, 3.72, lin('#1450b8'), 40, 16);
      for (let i = -1; i <= 1; i++) opening(4.72, 0.4, i * 2.6, 0.9, 2.0, i === 0, blue, true);
      placeAt(heroU - 8.5, heroY + 4.4, heroV + 5.5, M * 0.35);
      b.box(0, -4, 0, 2.2, 8.6, 5, white, K.white);
      belfry(0.2, 0.2, 0, 1.0);
      // a second, smaller dome beyond
      placeAt(heroU + 7, heroY - 9.5, heroV + 17, -M * 0.2);
      b.box(0, -1, 0, 7.4, 8, 7, white, K.white);
      b.lathe(0, 3, 0, [[2.75, 0], [2.75, 1.0], [2.95, 1.05], [2.95, 1.2], [2.6, 1.25]], 20, white, K.white);
      dome(0, 4.2, 0, 2.62, rng.pick(blues), 32, 12);
      for (const i of [-1, 1]) opening(3.72, 0.2, i * 1.8, 0.8, 1.7, i === 1, blue, true);
      if (P.lamps) lampAt([M * (heroU + 5), heroY + 3, -heroV + 4], 0.7);
    }

    b.home();
    // a stepped path zigzags from the harbour to the rim
    const pathV = rng.range(300, 330);
    const legs = 7;
    const pathAt = (q) => {
      // q runs from 0 at the water to 1 at the rim
      const k = q * legs;
      const i = Math.floor(k);
      const f = k - i;
      return [pathV + (i % 2 ? 1 - f : f) * 74 - 37 + q * 26, lerp(22, 131, q)];
    };
    const onPath = (v, level) => {
      for (let q = 0; q < 1; q += 0.008) {
        const [pv, pl] = pathAt(q);
        if (Math.abs(pv - v) < 5.5 && level > pl - 6.5 && level < pl + 3) return true;
      }
      return false;
    };
    {
      const spot = (q) => {
        const [v, level] = pathAt(q);
        const k = slopeOf(v);
        const [x, z] = world(coast(v) - depthAt(level) * Math.sqrt(1 + k * k * 0.6), v);
        const l = Math.hypot(1, k);
        return [x, level + 0.9, z, M / l, k / l]; // the last two point out over the sea
      };
      const n = 150;
      for (let i = 0; i < n; i++) {
        const [a, c] = [spot(i / n), spot((i + 1) / n)];
        const at = (p, o, h) => [p[0] + p[3] * o, p[1] + h, p[2] + p[4] * o];
        b.quad(at(a, -1.5, 0), at(a, 1.5, 0), at(c, 1.5, 0), at(c, -1.5, 0), lin('#e2d8ca'), K.white);
        for (const o of [1.5, -1.5]) {
          b.quad(at(a, o, -3), at(c, o, -3), at(c, o, 0.6), at(a, o, 0.6), white, K.white);
          b.quad(at(a, o + 0.3, 0.6), at(c, o + 0.3, 0.6), at(c, o, 0.6), at(a, o, 0.6), white, K.white);
          b.quad(at(a, o + 0.3, -3), at(c, o + 0.3, -3), at(c, o + 0.3, 0.6), at(a, o + 0.3, 0.6), white, K.white);
        }
      }
    }

    // --- the rest of the town ------------------------------------------------------------------
    let count = 0;
    for (let level = 47; level <= 137; level += 5.4) {
      let v = -34 + rng.range(0, 6);
      while (v < 640) {
        const w = rng.range(5.6, 11);
        const k = slopeOf(v);
        const stretch = Math.sqrt(1 + k * k);
        const mid = v + (w / 2 + 0.4) / stretch;
        const y = level + rng.range(-1.6, 1.6);
        const u = coast(mid) - depthAt(level) * Math.sqrt(1 + slopeOf(mid) ** 2 * 0.6);
        // the town thins out towards the bare cliff below and the far end of the headland
        const patch = fbm2(noise, mid / 70 + ox, level / 26, 3);
        const low = smoothstep(50, 78, level + patch * 34) * (1 - 0.92 * smoothstep(0.18, 0.4, fbm2(noise, mid / 42 + ox + 50, level / 17, 3)));
        const far = 1 - smoothstep(470, 610, mid + patch * 80);
        const h = rng.next() < 0.36 ? rng.range(5.7, 6.4) : rng.range(3.1, 3.9);
        let ok = rng.next() < 0.93 * low * far;
        // keep the view open: nothing near the church, on the terrace, or between us and the bay
        const near = Math.hypot(u - heroU, mid - heroV) < 13 || Math.hypot(u - heroU - 7, mid - heroV - 17) < 8.5 || Math.hypot(u - heroU + 8.5, mid - heroV - 5.5) < 6;
        if (near || (mid < 14 && u > -20 - mid * 0.4) || mid < -5) ok = false;
        if (mid < 40 && u > -13 && u < 26) ok = false;
        if (mid > 240 && onPath(mid, y)) ok = false;
        if (mid < 90 && y + h + 1 > EYE - 1.2 - mid * 0.05 && u > -mid * 0.42 - 5) ok = false;
        if (ok) {
          placeAt(u, y, mid, rng.range(-0.09, 0.09));
          plain = mid > (light ? 130 : 260);
          house(w, rng.range(6, 8), h, mid < (light ? 200 : 330));
          plain = false;
          count++;
        } else if (mid > 70 && rng.next() < 0.7 && level > 44) {
          {
            const [gx, gz] = world(u, mid);
            b.at(gx, ground(gx, gz) + 0.4, gz, face(mid));
          }
          for (let i = 0; i < 3; i++) bush(rng.range(-2, 2), 0.3, rng.range(-3, 3), rng.range(0.8, 1.8), mid < 200 ? 110 : 26, rng.next() < 0.15 ? 0.7 : 0, mid < 200 ? 0.2 : 0.42);
        }
        v += (w + rng.range(0.1, 1.2)) / stretch;
      }
    }
    // churches with blue domes through the town
    for (let i = 0; i < 9; i++) {
      const v = 75 + i * 46 + rng.range(-12, 12);
      const level = rng.range(72, 128);
      const u = coast(v) - depthAt(level) * Math.sqrt(1 + slopeOf(v) ** 2 * 0.6) + 2;
      if (v < 110 && u > -v * 0.3) continue;
      placeAt(u, level + 3.5, v, rng.range(-0.2, 0.2));
      const r = rng.range(2.6, 3.6);
      b.box(-1, -2, 0, r * 2.6, 9, r * 2.5, white, K.white);
      b.lathe(-1, 2.5, 0, [[r * 1.05, 0], [r * 1.05, 1.1], [r * 1.12, 1.15], [r * 1.12, 1.35], [r, 1.4]], 20, white, K.white);
      dome(-1, 3.85, 0, r, rng.pick(blues), 24, v < 260 ? 12 : 0);
      opening(r * 1.3 - 0.98, -2.2, 0, 1.0, 2.2, true, blue, true);
      if (rng.next() < 0.6) {
        b.box(-1, 0.5, r * 1.25 + 1.3, 1.6, 9, 4, white, K.white);
        belfry(-1, 4.9, r * 1.25 + 1.3, 0.85);
      }
    }
    // windmills on the rim
    const mills = [];
    for (let i = 0; i < 2; i++) {
      const v = 330 + i * rng.range(46, 62);
      const u = coast(v) - 128 * Math.sqrt(1 + slopeOf(v) ** 2 * 0.6);
      const [x, z] = world(u, v);
      const y = 138;
      b.at(x, y, z);
      b.lathe(0, -6, 0, [[4.4, 0], [3.4, 15]], 20, white, K.white);
      b.lathe(0, 9, 0, [[3.7, 0], [0.05, 3.4]], 20, lin('#8a6a44'), K.paint);
      b.home();
      const sail = builder();
      for (let q = 0; q < 10; q++) {
        const a = (q / 10) * Math.PI * 2;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        sail.rod([[0, 0, 0], [c * 6.6, s * 6.6, 0]], 0.09, wood, K.paint, 0, 4);
        const [c2, s2] = [Math.cos(a + 0.34), Math.sin(a + 0.34)];
        const tri = [[c * 2, s * 2, 0], [c * 6.3, s * 6.3, 0], [c2 * 4.9, s2 * 4.9, 0.35], [c2 * 2.4, s2 * 2.4, 0.2]];
        sail.quad(...tri, lin('#efe6d6'), K.leaf);
      }
      mills.push({ geometry: sail.geometry(), x, y: y + 7.6, z, speed: rng.range(0.22, 0.34) });
    }

    // --- where we stand: a terrace with a low wall, flowers and a few pots ---------------------
    {
      b.home();
      const y = EYE - 1.92;
      const wall = (x0, z0, x1, z1, h = 0.52, t = 0.4) => {
        const L = Math.hypot(x1 - x0, z1 - z0);
        const turn = Math.atan2(-(z1 - z0), x1 - x0);
        b.at((x0 + x1) / 2, y, (z0 + z1) / 2, turn);
        b.box(0, h / 2 - 2, 0, L + t, h + 4, t, white, K.white);
        // a rounded cap
        b.at((x0 + x1) / 2, y + h, (z0 + z1) / 2, turn);
        b.rod([[-L / 2, 0, 0], [L / 2, 0, 0]], t * 0.52, white, K.white, 0, 14);
        b.home();
      };
      b.box(0, y - 0.1, 0.4, 16, 0.2, 6, lin('#d8cfc2'), K.white);
      wall(-8, -2.35, 8, -2.6);
      const top = y + 0.52 + 0.2;
      // a pot of geraniums on the seaward side
      const pot = (x, z, k, flower) => {
        b.lathe(x, top, z, [[0.1 * k, 0], [0.16 * k, 0.24 * k], [0.19 * k, 0.26 * k], [0.19 * k, 0.32 * k], [0.16 * k, 0.33 * k], [0.001, 0.3 * k]], 22, rng.pick([lin('#a8583a'), lin('#1c5cb8')]), K.paint);
        for (let i = 0; i < 5; i++) bush(x + rng.range(-0.1, 0.1) * k, top + rng.range(0.4, 0.62) * k, z + rng.range(-0.1, 0.1) * k, rng.range(0.13, 0.22) * k, 520, flower * rng.range(0.4, 1.2), 0.0125, 0.9);
      };
      pot(M * rng.range(1.75, 1.95), -2.5, 1.15, 0.75);
      pot(M * 2.45, -2.5, 0.9, 0.4);
      // a lantern, a bowl of lemons, and petals the wind has left along the wall
      {
        const iron = lin('#2a2c34');
        const [lx, lz] = [M * 0.93, -2.44];
        b.at(lx, top, lz, 0.5);
        b.box(0, 0.012, 0, 0.17, 0.024, 0.17, iron, K.gloss);
        for (const i of [-1, 1]) for (const j of [-1, 1]) b.box(i * 0.07, 0.13, j * 0.07, 0.012, 0.22, 0.012, iron, K.gloss);
        b.box(0, 0.245, 0, 0.165, 0.016, 0.165, iron, K.gloss);
        b.lathe(0, 0.253, 0, [[0.105, 0], [0.03, 0.055], [0.028, 0.075], [0.001, 0.08]], 4, iron, K.gloss, 0, Math.PI * 2, Math.PI / 4);
        b.rod(Array.from({ length: 9 }, (_, i) => [Math.cos((i / 8) * Math.PI) * 0.045, 0.325 + Math.sin((i / 8) * Math.PI) * 0.05, 0]), 0.005, iron, K.gloss, 0, 5);
        b.lathe(0, 0.024, 0, [[0.034, 0], [0.034, 0.1], [0.001, 0.102]], 14, lin('#f4e8d0'), P.lamps ? 0 : K.white, P.lamps ? 1.1 : 0);
        if (P.lamps) b.lathe(0, 0.128, 0, [[0.002, 0], [0.012, 0.014], [0.008, 0.032], [0.001, 0.05]], 9, lampCol, 0, 9);
        b.at(M * 1.32, top, -2.47);
        b.lathe(0, 0, 0, [[0.05, 0], [0.06, 0.012], [0.12, 0.05], [0.15, 0.09], [0.143, 0.09], [0.11, 0.055], [0.001, 0.03]], 26, lin('#2c6cb0'), K.gloss);
        const lemon = lin('#f0c020');
        for (const [x, h, z, r] of [[-0.05, 0.088, 0.03, 0.2], [0.05, 0.088, 0.035, 1.4], [0.0, 0.088, -0.055, 2.6], [0.005, 0.146, 0.006, 0.9]]) {
          b.at(M * 1.32 + x, top + h, -2.47 + z, r, 0, 1.3);
          b.lathe(0, 0, 0, [[0.001, -0.058], [0.011, -0.05], [0.032, -0.033], [0.041, 0], [0.032, 0.033], [0.011, 0.05], [0.001, 0.058]], 12, lemon, K.gloss);
        }
        b.home();
        for (let i = 0; i < 90; i++) {
          const x = -M * lerp(2.2, -2.2, Math.pow(rng.next(), 1.7));
          const z = -2.47 - 0.17 * rng.range(-1, 1) - x * 0.0156;
          const h = top - 0.007 - 0.09 * Math.pow(Math.abs(z + 2.47 + x * 0.0156) / 0.2, 2) + 0.004;
          const a = rng.range(0, 6.283);
          const k = rng.range(0.011, 0.019);
          const [c, s] = [Math.cos(a) * k, Math.sin(a) * k];
          b.quad([x - c, h + rng.range(0, 0.007), z - s], [x + s * 0.8, h, z - c * 0.8], [x + c, h + rng.range(0, 0.009), z + s], [x - s * 0.8, h, z + c * 0.8], rng.pick(petals).map((q) => q * rng.range(0.8, 1.2)), K.leaf);
        }
      }
      // bougainvillea climbing past us on the hill side
      const side = -M;
      const vine = [[2.7, -0.9], [2.0, -0.2], [1.55, 0.35], [1.75, 0.85], [2.2, 1.45], [2.7, 1.9], [1.35, 0.12], [2.5, 0.6], [1.95, 0.55]];
      for (const [x, h] of vine) for (let i = 0; i < 4; i++) bush(side * (x + rng.range(-0.22, 0.22)), top + h + rng.range(-0.2, 0.2), -2.55 + rng.range(-0.3, 0.2), rng.range(0.16, 0.36), 900, 0.9, 0.0165, 0.85);
      for (let i = 0; i < 7; i++) {
        // long loose sprays reaching into the view
        const [x, h] = rng.pick(vine.slice(1, 6));
        const L = rng.range(0.5, 0.9);
        const droop = rng.range(0.1, 0.5);
        const pts = Array.from({ length: 7 }, (_, q) => [side * (x - (q / 6) * L * 0.8), top + h + 0.2 + (q / 6) * L * 0.6 - (q / 6) ** 2 * droop * 1.4, -2.5 - (q / 6) * 0.2]);
        b.rod(pts, 0.006, lin('#5a4a30'), K.paint, 0, 4);
        pts.forEach((p, q) => q && bush(p[0], p[1], p[2], 0.075, 90, 0.85, 0.0155));
      }
    }

    const townGeometry = b.geometry();

    // --- the cliffs ----------------------------------------------------------------------------
    const cliff = (() => {
      const nx = light ? 170 : 230;
      const nz = light ? 250 : 330;
      const [x0, x1, z0, z1] = [-330, 330, 60, -900];
      const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
      const col = new Float32Array(pos.length);
      const inf = new Float32Array((nx + 1) * (nz + 1) * 2);
      const pave = lin('#cfc4b4');
      const scrub = lin('#7a6f4e');
      for (let j = 0; j <= nz; j++) {
        for (let i = 0; i <= nx; i++) {
          const o = j * (nx + 1) + i;
          const x = lerp(x0, x1, i / nx);
          const z = lerp(z0, z1, j / nz);
          let y = ground(x, z);
          if (z > -16 && Math.abs(x) < 15) y = Math.min(y, EYE - 4); // stay under the terrace
          pos.set([x, y, z], o * 3);
          const t = smoothstep(46, 70, y) * (1 - smoothstep(480, 600, -z)) * 0.8;
          col.set([0, 1, 2].map((k) => lerp(scrub[k], pave[k], t)), o * 3);
          inf.set([K.rock, 0], o * 2);
        }
      }
      const index = [];
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const a = j * (nx + 1) + i;
          if ([a, a + 1, a + nx + 1, a + nx + 2].every((q) => pos[q * 3 + 1] < -5)) continue; // under the sea
          index.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.BufferAttribute(inf, 2));
      g.setIndex(index);
      g.computeVertexNormals();
      return g;
    })();

    // --- shadows: one look from the sun, kept for good -----------------------------------------
        const res = Math.min(light ? 2048 : 4096, renderer.capabilities.maxTextureSize);
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const sunCam = new THREE.OrthographicCamera(-300, 300, 150, -150, 1, 1500);
    {
      // fit the town: project its corners on the sun's view and take the bounds
      const c = new THREE.Vector3(M * 40, 70, -260);
      sunCam.position.copy(c).addScaledVector(sunDir, 700);
      sunCam.lookAt(c);
      sunCam.updateMatrixWorld();
      const box = new THREE.Box3();
      const q = new THREE.Vector3();
      const a = townGeometry.attributes.position;
      for (let i = 0; i < a.count; i += 7) {
        if (a.getZ(i) < -560) continue;
        box.expandByPoint(q.fromBufferAttribute(a, i).applyMatrix4(sunCam.matrixWorldInverse));
      }
      Object.assign(sunCam, { left: box.min.x - 2, right: box.max.x + 2, bottom: box.min.y - 2, top: box.max.y + 2, near: 1, far: 1500 });
      sunCam.updateProjectionMatrix();
    }
    const shared = {
      uShadowMap: { value: depth },
      uShadowMatrix: { value: new THREE.Matrix4().multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse) },
      uShadowTexel: { value: 1 / res },
      uSunLight: { value: new THREE.Color(...lin(P.sun, P.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(P.sky[0], P.sky[1])) },
      uBounce: { value: new THREE.Color(...lin(P.bounce[0], P.bounce[1])) },
    };
    const material = townMaterial(atmo, shared, light ? 5 : 9);
    const town = new THREE.Mesh(townGeometry, material);
    const land = new THREE.Mesh(cliff, material);
    {
      const caster = new THREE.Scene();
      const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
      caster.add(new THREE.Mesh(townGeometry, flat), new THREE.Mesh(cliff, flat));
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(caster, sunCam);
      renderer.setRenderTarget(before);
      flat.dispose();
    }
    town.frustumCulled = false;
    scene.add(town, land);
    // the scene is thrown away object by object: this one takes the shadow map with it
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      map.dispose();
      depth.dispose();
    };
    scene.add(keeper);

    for (const m of mills) {
      const sail = new THREE.Mesh(m.geometry, material);
      const toUs = new THREE.Vector3(-m.x, 0, -m.z).normalize();
      sail.position.set(m.x + toUs.x * 4.2, m.y, m.z + toUs.z * 4.2);
      sail.rotation.order = 'YXZ';
      sail.rotation.y = Math.atan2(toUs.x, toUs.z);
      scene.add(sail);
      addUpdater((t) => {
        sail.rotation.z = t * m.speed;
      });
    }

    if (lamps.length > 1 && P.lamps > 0) {
      const l = lampPoints(atmo, lamps, lampCol.map((v) => v * (P.lamps === 1 ? 5 : 2.5)));
      scene.add(l.points);
      addUpdater(l.update);
    }

    // --- the sea, far islands, boats, birds -----------------------------------------------------
    const wind = M * 0.7 - Math.PI / 2;
    scene.add(
      createOcean(atmo, {
        deep: P.deep,
        scatter: P.scatter,
        windAngle: wind,
        waves: [[wind, 0.05, 46], [wind + 0.5, 0.05, 27], [wind - 0.6, 0.05, 17], [wind + 1.0, 0.04, 10], [wind - 1.2, 0.04, 7]],
        specPower: 900,
        specStrength: P.glitter,
        reflectivity: 0.85,
        facetLift: 0.2,
        detail: 1.1,
        extent: 9000,
        segments: light ? 200 : 320,
      }).mesh,
    );
    const island = (az, dist, R, H, seed) => {
      const dir = sunDirection(az, 0);
      const [cx, cz] = [dir.x * dist, dir.z * dist];
      const t = buildTerrain({
        atmo,
        size: R * 2.6,
        segments: light ? 64 : 110,
        center: [cx, cz],
        height: (x, z) => {
          const r = Math.hypot((x - cx) / R, (z - cz) / (R * 0.7)) + fbm2(noise, x / 300 + seed, z / 300, 4) * 0.24;
          return Math.pow(Math.max(0, 1 - r), 0.8) * H * (0.8 + 0.4 * fbm2(noise, x / 170 + seed, z / 170, 5)) - 6;
        },
        albedo: (x, z, h) => lin(h > H * 0.6 ? '#6a5a48' : '#5a4438'),
        sunDir,
        sun: lin(P.sun, P.sunK * 0.8),
        sky: lin(P.sky[0], P.sky[1]),
        ground: lin(P.ground, 0.4),
      });
      const y = t.mesh.geometry.attributes.position;
      const all = t.mesh.geometry.index.array;
      const kept = [];
      for (let i = 0; i < all.length; i += 3) if (y.getY(all[i]) > -5 || y.getY(all[i + 1]) > -5 || y.getY(all[i + 2]) > -5) kept.push(all[i], all[i + 1], all[i + 2]);
      t.mesh.geometry.setIndex(kept);
      scene.add(t.mesh);
    };
    island(M * rng.range(9, 13), rng.range(1900, 2300), 520, 150, ox);
    island(M * rng.range(36, 48), rng.range(2600, 3400), 900, 260, ox + 40);
    if (rng.next() < 0.7) island(M * rng.range(18, 24), 5200, 1100, 330, ox + 90);

    // boats: hulls with a sail, and the long pale V each one draws behind it
    const boats = 4 + Math.floor(rng.next() * 3);
    for (let i = 0; i < boats; i++) {
      const s = builder();
      const hull = white.map((v) => v * 0.95);
      s.lathe(0, 0, 0, [[0.001, -0.5], [1.25, 0.2], [1.5, 1.0], [0.001, 1.02]], 16, hull, K.white);
      const g0 = s;
      if (i % 3 !== 2) {
        g0.rod([[0, 1, 0], [0, 12, 0]], 0.07, wood, K.paint, 0, 4);
        g0.quad([0, 1.8, 0.2], [0, 2.0, 4.6], [0, 11.5, 0.2], [0, 11.5, 0.15], white, K.leaf);
        g0.quad([0, 1.6, -4.4], [0, 1.8, -0.2], [0, 10.5, -0.1], [0, 10.5, -0.15], white, K.leaf);
      } else g0.box(0, 1.5, 0.4, 1.7, 1.1, 1.0, blue, K.paint);
      const boat = new THREE.Mesh(s.geometry(), material);
      boat.scale.set(1.1, 1.1, 1.1);
      const wake = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5),
        new THREE.ShaderMaterial({
          name: 'Wake',
          uniforms: { uCol: { value: new THREE.Color(...lin(P.sky[0], 0.5)).add(new THREE.Color(...lin(P.sun, 0.35))) } },
          vertexShader: /* glsl */ `varying vec2 vQ; void main() { vQ = vec2(position.x * 2.0, position.z); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uCol; varying vec2 vQ;
            void main() {
              float w = 0.06 + vQ.y * 0.9;
              float a = exp(-pow(abs(abs(vQ.x) - w) / (0.05 + 0.09 * vQ.y), 2.0)) + 0.5 * exp(-vQ.x * vQ.x / 0.02) * (1.0 - vQ.y);
              gl_FragColor = vec4(uCol, clamp(a * (1.0 - vQ.y) * (1.0 - vQ.y) * 0.5, 0.0, 1.0));
            }`,
          transparent: true,
          depthWrite: false,
        }),
      );
      wake.scale.set(13, 1, 90);
      const grp = new THREE.Group();
      // hull sections are round: stretch them along the keel
      const body = new THREE.Group();
      body.add(boat);
      grp.add(body, wake);
      wake.position.y = 0.9;
      scene.add(grp);
      const v0 = rng.range(150, 900);
      const u0 = Math.max(coast(v0) + 60, v0 * rng.range(0.1, 0.7));
      const dirA = rng.range(-0.9, 0.9) + (rng.next() < 0.5 ? 0 : Math.PI);
      const speed = rng.range(1.2, 2.6);
      grp.rotation.y = dirA;
      addUpdater((t) => {
        // sail out for a few minutes, then come round again
        const s2 = ((t * speed + 140) % 280) - 140;
        const x = M * u0 - Math.sin(dirA) * s2;
        const z = -v0 - Math.cos(dirA) * s2;
        grp.position.set(x, 0, z);
        const fade = (1 - smoothstep(120, 140, Math.abs(s2))) || 1e-3;
        grp.scale.setScalar(Math.max(fade, 1e-3));
        body.rotation.z = Math.sin(t * 0.7 + i) * 0.04;
      });
    }
    scene.add(createBirds(atmo, { rng, count: 11, center: [M * 60, -150], radius: [22, 60], height: [86, 118], span: [1.1, 1.5], speed: [7, 10], color: P.lamps === 1 ? [0.03, 0.03, 0.06] : [0.5, 0.48, 0.46], beat: 0.4 }));

    return {
      post: {
        exposure: P.exposure,
        bloom: [0.32, 0.45, P.lamps === 1 ? 1.1 : 2.6],
        ...(P.sunEl < 20 ? { godRays: { strength: 0.12, threshold: 5, tint: '#ffd8b0' } } : {}),
        vignette: 0.34,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        pos.set(Math.sin(t * 0.017) * 0.9, EYE + Math.sin(t * 0.3) * 0.015, 0.35 + Math.sin(t * 0.012) * 0.5);
        const az = M * 9 + Math.sin(t * 0.014) * 4.5;
        const dir = sunDirection(az, 0);
        target.set(pos.x + dir.x * 100, pos.y - 10.5 + Math.sin(t * 0.011) * 0.8, pos.z + dir.z * 100);
      },
    };
  },
};
