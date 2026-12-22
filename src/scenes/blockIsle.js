import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { clamp, lerp, lin, smoothstep, sunDirection } from '../util.js';

// A toy island built of cubes, floating in a bright sky: grass and earth on top, stone tapering to a
// point underneath, a cottage, blocky trees, a stream that pours off the edge and breaks into falling
// cubes, and a few sheep pottering about. Every block face knows its corner shading; the whole island
// is one mesh with a sun shadow map drawn once.
const MOODS = {
  spring: {
    zenith: '#2470e0', horizon: '#9ccaf8', ground: '#5c9ee8', skyCurve: 0.62, sunAz: 42, sunEl: 42,
    sun: '#fff2dc', sunK: 2.3, sky: ['#a8ccf8', 0.62], bounce: ['#d8f0c0', 0.12], glow: [0.35, 10, 40, 0.7], horizonGlow: 0.1,
    grass: '#6cc04a', grass2: '#8ad45a', dirt: '#a8744a', stone: ['#a8a49c', '#8e8a84', '#c0b8a8'], sand: '#e8d6a0',
    leaves: [['#4caa3c', '#5ec048'], ['#f2a8c0', '#f8c4d4'], ['#3e9a44', '#58b452']], wood: '#8a5a36', plank: '#f2e2c4', roof: '#e0604a',
    water: '#4ab4f0', wool: '#fbf6ec', cloud: '#ffffff', sea: '#dcecff', snow: 0, night: 0, exposure: 0.76, flowers: 1,
    grade: { contrast: 1.06, saturation: 1.12, lift: '#081028', gain: '#fffaf2' },
  },
  autumn: {
    zenith: '#4a78d4', horizon: '#ffd4b0', ground: '#a6a8d8', skyCurve: 0.6, sunAz: -55, sunEl: 20,
    sun: '#ffd09a', sunK: 2.4, sky: ['#9ab4e4', 0.52], bounce: ['#ffc890', 0.14], glow: [0.5, 12, 50, 0.8], horizonGlow: 0.35,
    grass: '#94b040', grass2: '#b4b84a', dirt: '#8a5a3a', stone: ['#b0a294', '#968a7e', '#c8b8a0'], sand: '#e8cc98',
    leaves: [['#f07a2a', '#f8a03a'], ['#d8402a', '#ec6034'], ['#f4c440', '#f8d860'], ['#b8582a', '#d07034']], wood: '#7a4a2e', plank: '#f0dcc0', roof: '#7a4a8a',
    water: '#4aa0d8', wool: '#f8f0e2', cloud: '#fff4e8', sea: '#fff0e0', snow: 0, night: 0, exposure: 0.8, leavesFall: 1,
    grade: { contrast: 1.08, saturation: 1.12, lift: '#140c20', gain: '#fff4e4' },
  },
  snow: {
    zenith: '#7a9cc8', horizon: '#e4eef8', ground: '#dce6f2', skyCurve: 0.8, sunAz: 30, sunEl: 24,
    sun: '#fff0e4', sunK: 1.8, sky: ['#c0d4ee', 0.75], bounce: ['#e8f0ff', 0.2], glow: [0.3, 8, 30, 0.7], horizonGlow: 0.15,
    grass: '#f4f8fc', grass2: '#e8f0f8', dirt: '#8a6a52', stone: ['#9aa0a8', '#82888e', '#b4b8bc'], sand: '#e8e4dc',
    leaves: [['#2e7a5a', '#3a8a64'], ['#2a6a52', '#367a5c']], wood: '#6a4a34', plank: '#e8d8c0', roof: '#c04a3a',
    water: '#5aa8d0', wool: '#fbf8f2', cloud: '#f4f8ff', sea: '#f0f4fa', snow: 1, night: 0, exposure: 0.72, snowfall: 1,
    grade: { contrast: 1.04, saturation: 1.02, lift: '#0c1424', gain: '#f8fbff' },
  },
  night: {
    zenith: '#06102e', horizon: '#20305e', ground: '#0c1430', skyCurve: 0.6, sunAz: -30, sunEl: 38,
    sun: '#a8c0f0', sunK: 0.7, sky: ['#4a62a8', 0.34], bounce: ['#2a3a60', 0.08], glow: [0, 8, 0, 0.6], horizonGlow: 0,
    grass: '#4aa04a', grass2: '#5ab454', dirt: '#8a6040', stone: ['#9a9a9c', '#828286', '#aeaaa4'], sand: '#d8c898',
    leaves: [['#3c9a44', '#4cae4c'], ['#2e8a48', '#40a050']], wood: '#7a4e30', plank: '#ead8bc', roof: '#c8584a',
    water: '#3a80c0', wool: '#f4f0e8', cloud: '#a8b4d8', sea: '#5a6a98', snow: 0, night: 1, exposure: 1.05, stars: 1.2, fireflies: 1,
    grade: { contrast: 1.06, saturation: 1.05, lift: '#04081a', gain: '#f0f4ff' },
  },
};

const T = { grass: 0, dirt: 1, stone: 2, wood: 3, leaf: 4, water: 5, plank: 6, roof: 7, window: 8, door: 9, sand: 10, lamp: 11, path: 12, toy: 20 };

const LIT_GLSL = /* glsl */ `
  uniform vec3 uSunLight;
  uniform vec3 uSkyLight;
  uniform vec3 uBounce;
  vec3 toyLight(vec3 N, float shadow) {
    float nl = max(dot(N, uSunDir), 0.0);
    float up = N.y * 0.5 + 0.5;
    return uSunLight * nl * shadow + uSkyLight * (0.55 + 0.45 * up) + uBounce * (1.0 - up);
  }
`;

function blockMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'Blocks',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      attribute float aAO;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying float vAO;
      flat varying vec2 vInfo;
      void main() {
        vLocal = position;
        vN = normal;
        vCol = color;
        vInfo = aInfo;
        vAO = aAO;
        vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LIT_GLSL +
      /* glsl */ `
      uniform sampler2D uShadowMap;
      uniform mat4 uShadowMatrix;
      uniform float uShadowTexel;
      uniform vec3 uGrass;
      uniform vec3 uGrass2;
      uniform vec3 uDirtCol;
      uniform float uSnow;
      uniform float uNight;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying float vAO;
      flat varying vec2 vInfo;

      float sunlit(vec3 P, vec3 N) {
        vec4 s = uShadowMatrix * vec4(P + N * 0.06, 1.0);
        vec3 q = s.xyz * 0.5 + 0.5;
        if (q.x <= 0.002 || q.x >= 0.998 || q.y <= 0.002 || q.y >= 0.998) return 1.0;
        float a = dsHash12(gl_FragCoord.xy) * 6.2832;
        mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
        float lit = 0.0;
        for (int i = 0; i < 5; i++) {
          float fi = float(i) + 0.5;
          float th = fi * 2.39996;
          vec2 o = r * vec2(cos(th), sin(th)) * sqrt(fi / 5.0) * uShadowTexel * 1.6;
          lit += step(q.z - 0.0008, texture2D(uShadowMap, q.xy + o).r);
        }
        return lit / 5.0;
      }

      void main() {
        vec3 N = normalize(vN);
        float k = vInfo.x;
        vec3 P = vLocal;
        vec3 alb = vCol;
        vec3 glow = vec3(0.0);
        float spec = 0.0;
        // where we are on this face, 0..1 both ways, and how near its edge
        vec2 uv = abs(N.x) > 0.5 ? P.zy : abs(N.y) > 0.5 ? P.xz : P.xy;
        uv = fract(uv + 1e-3);
        float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
        float side = 1.0 - abs(N.y);
        if (k < 19.5) {
          vec3 blk = floor(P - N * 0.5);
          float speck = dsHash13(blk + 0.37);
          float soft = dsNoise(uv * 2.2 + blk.xz * 1.7 + blk.y);
          if (k < 0.5) {
            if (side > 0.5) {
              // a grass cap over earth on the sides, with a soft wavy edge
              float edge = 0.74 + 0.07 * sin(uv.x * 18.0 + floor(P.x + P.z) * 2.0);
              alb = fract(P.y - 1e-3) > edge ? uGrass * (0.95 + 0.08 * speck) : uDirtCol * (0.9 + 0.12 * speck) * (0.95 + 0.08 * soft);
            } else {
              alb = mix(uGrass, uGrass2, speck * 0.6 + 0.4 * soft) * (0.95 + 0.06 * soft);
            }
          } else if (k < 3.5 && k > 2.5) {
            // wood: grain down the sides, rings on the ends
            alb *= side > 0.5 ? 0.9 + 0.12 * smoothstep(0.3, 0.7, sin(uv.x * 18.0 + soft * 3.0) * 0.5 + 0.5) : 0.9 + 0.1 * smoothstep(0.4, 0.6, fract(length(uv - 0.5) * 4.0));
          } else if (k > 3.5 && k < 4.5) {
            alb *= 0.9 + 0.14 * soft;
          } else if (k > 4.5 && k < 5.5) {
            // water: bright ripples drifting over it
            float w = dsNoise(P.xz * 1.7 + vec2(uTime * 0.6, uTime * 0.25)) + dsNoise(P.xz * 3.1 - uTime * 0.5);
            alb *= 0.85 + 0.35 * smoothstep(0.9, 1.4, w);
            spec = 1.0;
          } else if (k > 5.5 && k < 6.5) {
            // planks
            alb *= 0.9 + 0.1 * smoothstep(0.42, 0.5, abs(fract(uv.y * 3.0) - 0.5) * 2.0 * 0.5 + 0.25);
          } else if (k > 6.5 && k < 7.5) {
            alb *= 0.85 + 0.2 * step(0.5, fract(uv.y * 2.0 + 0.25));
          } else if (k > 7.5 && k < 8.5) {
            // a window: four panes in a frame, lit from inside at night
            vec2 f = abs(uv - 0.5);
            float frame = step(0.38, max(f.x, f.y)) + step(max(f.x, f.y), 0.38) * (step(f.x, 0.035) + step(f.y, 0.035));
            vec3 pane = mix(vec3(0.1, 0.16, 0.24), vec3(1.0, 0.72, 0.36) * 3.0, uNight);
            alb = frame > 0.5 ? vCol : pane;
            if (frame < 0.5) glow = pane * uNight;
            spec = frame > 0.5 ? 0.0 : 0.6;
          } else if (k > 10.5 && k < 11.5) {
            glow = vCol * (0.4 + 2.6 * uNight) * (0.8 + 0.2 * smoothstep(0.0, 0.3, e));
          } else {
            alb *= 0.94 + 0.08 * soft;
          }
          // soft toy edges: a fine dark seam and a little bevel catching the light
          float seam = smoothstep(0.0, 0.03, e);
          float bevel = 1.0 - smoothstep(0.03, 0.11, e);
          alb *= mix(0.72, 1.0, seam) * (1.0 + 0.1 * bevel * seam);
        }
        // snow settles on anything facing up
        if (uSnow > 0.0 && N.y > 0.5 && (k < 4.5 || (k > 5.5 && k < 7.5) || k > 19.5)) {
          alb = mix(alb, vec3(0.94, 0.97, 1.0), uSnow * (k > 0.5 ? 0.85 : 1.0));
        }
        float sh = dot(N, uSunDir) > 0.0 ? sunlit(P, N) : 0.0;
        float ao = pow(clamp(vAO, 0.0, 1.0), 1.3);
        vec3 col = alb * toyLight(N, sh) * ao + glow;
        if (spec > 0.0) {
          vec3 V = normalize((vec4(-vViewPos, 0.0) * viewMatrix).xyz);
          vec3 H = normalize(uSunDir + V);
          col += uSunLight * pow(max(dot(N, H), 0.0), 120.0) * sh * spec * 1.5;
          col += atmoBase(reflect(-V, N)) * 0.15 * spec;
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
  });
}

// Little cubes that move on their own, all worked out in the vertex shader: the waterfall breaking
// into drops, chimney smoke, falling snow and leaves.
function cubeSwarm(atmo, shared, { count, kind, rng, data, color, size = 1, light = null }) {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = box.index;
  g.setAttribute('position', box.attributes.position);
  g.setAttribute('normal', box.attributes.normal);
  const a = new Float32Array(count * 4);
  const c = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    a.set(data(i), i * 4);
    c.set(color(i), i * 3);
  }
  g.setAttribute('aP', new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute('aC', new THREE.InstancedBufferAttribute(c, 3));
  g.instanceCount = count;
  const m = new THREE.ShaderMaterial({
    name: `Swarm-${kind}`,
    defines: { [kind]: 1 },
    uniforms: { ...atmo.uniforms, ...shared, uSize: { value: size }, uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() } },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uSize;
      uniform vec3 uA; // a source: the lip of the fall, the chimney top, the middle of the snow
      uniform vec3 uB; // a direction: outwards from the lip, or the wind
      attribute vec4 aP;
      attribute vec3 aC;
      varying vec3 vN;
      varying vec3 vC;
      varying vec3 vViewPos;
      mat3 rot(vec3 a) {
        float cx = cos(a.x), sx = sin(a.x), cy = cos(a.y), sy = sin(a.y);
        return mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
      }
      void main() {
        vec3 c = vec3(0.0);
        float s = uSize;
        vec3 spin = vec3(0.0);
        #ifdef FALL
        // aP: across the lip, phase, speed, size
        float life = 3.4;
        float age = fract(uTime / life + aP.y) * life;
        vec3 side = normalize(cross(uB, vec3(0.0, 1.0, 0.0)));
        float spread = 1.0 + age * 0.35;
        c = uA + side * aP.x * spread + uB * (0.35 + age * (0.9 + aP.z * 0.6)) - vec3(0.0, 4.9 * 0.6 * age * age, 0.0);
        s *= aP.w * (1.0 - smoothstep(0.7, 1.0, age / life)) * smoothstep(0.0, 0.15, age);
        spin = vec3(age * (1.0 + aP.z * 3.0), age * 2.0 * aP.x, 0.0) * smoothstep(0.3, 1.2, age);
        #endif
        #ifdef SMOKE
        float life = 7.0;
        float age = fract(uTime / life + aP.y) * life;
        c = uA + vec3(0.0, age * 0.8, 0.0) + uB * age * age * 0.06 + vec3(sin(age * 1.3 + aP.x * 6.0), 0.0, cos(age * 1.1 + aP.x * 4.0)) * 0.15 * age;
        s *= (0.25 + age * 0.11) * (1.0 - smoothstep(5.0, 7.0, age));
        spin = vec3(age * 0.4 + aP.x, age * 0.3, 0.0);
        #endif
        #ifdef SNOW
        // aP: start position in a box round the island, and a phase
        c = aP.xyz;
        c.y = mod(aP.y - uTime * (0.9 + aP.w * 0.6), 60.0) - 28.0;
        c.x += sin(uTime * 0.5 + aP.w * 30.0) * 0.6 + uTime * 0.3;
        c.x = mod(c.x + 45.0, 90.0) - 45.0;
        c.z += cos(uTime * 0.4 + aP.w * 20.0) * 0.6;
        spin = vec3(uTime * (0.5 + aP.w), uTime * 0.7, 0.0);
        #endif
        #ifdef LEAVES
        float life = 9.0;
        float age = fract(uTime / life + aP.w) * life;
        c = aP.xyz + vec3(sin(age * 1.7 + aP.w * 9.0) * 0.6 + age * 0.4, -age * 0.75, cos(age * 1.3 + aP.w * 7.0) * 0.5);
        s *= 1.0 - smoothstep(6.5, 9.0, age);
        spin = vec3(age * 2.0, age * 1.3, 0.0);
        #endif
        mat3 R = rot(spin);
        vec3 p = c + R * position * s;
        vN = R * normal;
        vC = aC;
        vec4 mv = viewMatrix * modelMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LIT_GLSL +
      /* glsl */ `
      varying vec3 vN;
      varying vec3 vC;
      varying vec3 vViewPos;
      void main() {
        vec3 N = normalize(vN);
        gl_FragColor = vec4(atmoFog(vC * toyLight(N, 1.0), vViewPos), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  void rng;
  void light;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'block-isle',
  title: 'Block Isle',
  subtitle: 'A little island of cubes drifting through the sky',
  swatch: ['#6cc04a', '#7ab8f0'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const light = window.matchMedia('(pointer: coarse)').matches;
    const key = rng.pick(['spring', 'autumn', 'snow', 'night']);
    const P = MOODS[key];
    const sunDir = sunDirection(P.sunAz + rng.range(-10, 10), P.sunEl);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: [P.sun, P.night ? 0.05 : 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { density: P.night ? 0.0014 : 0.001, falloff: 0.004, base: -80, tint: [P.ground, 0.3] },
      clouds: { cover: 0 },
      stars: P.stars ?? 0,
      milkyWay: P.night ? 0.6 : 0,
      ...(P.night ? { moon: { dir: sunDir, color: lin('#f6f0e0', 1.6), sizeDeg: 1.6, phase: 0 } } : {}),
    });
    const col = (hex, k = 1) => lin(hex, k);
    const jitter = (c, a = 0.08) => {
      const k = 1 + rng.range(-a, a);
      return c.map((v) => v * k);
    };

    // --- the voxels ----------------------------------------------------------------------------
    const vox = new Map();
    const id = (x, y, z) => (x + 512) + (y + 512) * 1024 + (z + 512) * 1048576;
    const set = (x, y, z, t, c) => vox.set(id(x, y, z), { x, y, z, t, c });
    const get = (x, y, z) => vox.get(id(x, y, z));
    const del = (x, y, z) => vox.delete(id(x, y, z));
    const solid = (x, y, z) => vox.has(id(x, y, z));
    const tops = new Map(); // highest block of each column, for placing things
    const topAt = (x, z) => tops.get(x * 4096 + z);
    const stones = P.stone.map((s) => col(s));
    const n2 = (x, z, f, o = 0) => noise.noise(x * f + o, z * f - o);

    const island = (cx, cy, cz, R, hill, depth, seedO, flat = null) => {
      for (let x = Math.floor(cx - R - 3); x <= cx + R + 3; x++) {
        for (let z = Math.floor(cz - R - 3); z <= cz + R + 3; z++) {
          const dx = x + 0.5 - cx;
          const dz = z + 0.5 - cz;
          const r = Math.hypot(dx, dz) / R + n2(x, z, 0.12, seedO) * 0.16 + n2(x, z, 0.33, seedO + 9) * 0.05;
          if (r > 1) continue;
          let h = Math.round(cy + Math.pow(1 - r, 0.7) * hill * (0.55 + 0.45 * (n2(x, z, 0.06, seedO + 3) * 0.5 + 0.5)));
          if (flat) {
            for (const f of flat) {
              const d = Math.hypot(x + 0.5 - f.x, z + 0.5 - f.z);
              if (d < f.r) h = f.h;
              else if (d < f.r + 2.5) h = Math.round(lerp(f.h, h, (d - f.r) / 2.5));
            }
          }
          const bottom = Math.round(cy - 1 - Math.pow(Math.max(0, 1 - r), 0.85) * depth * (0.75 + 0.35 * (n2(x, z, 0.15, seedO + 5) * 0.5 + 0.5)));
          for (let y = bottom; y <= h; y++) {
            let t;
            let c;
            if (y === h) {
              t = T.grass;
              c = col(P.grass);
            } else if (y > h - 3 - (n2(x, z, 0.3, seedO) > 0.3 ? 1 : 0)) {
              t = T.dirt;
              c = jitter(col(P.dirt), 0.06);
            } else {
              t = T.stone;
              const band = Math.floor((y - cy) / 3 + n2(x, z, 0.1, y) * 0.8);
              c = jitter(stones[((band % 3) + 3) % 3], 0.07);
            }
            set(x, y, z, t, c);
          }
          tops.set(x * 4096 + z, h);
        }
      }
    };

    // the big island, with a flat meadow for the sheep and a level spot for the cottage
    const R = light ? 14 : 15.5;
    const meadow = { x: rng.range(-3, 3), z: rng.range(2, 5), r: 4.6, h: 3 };
    const houseAt = { x: -meadow.x * 0.4 + rng.sign() * 4.5, z: -8.5, r: 4.2, h: 4 };
    island(0, 0, 0, R, 7, 22, 0, [meadow, houseAt]);

    // a pond spilling through a channel over the rim: the lip is where the waterfall starts
    const fallDir = rng.range(0, Math.PI * 2);
    const fd = [Math.cos(fallDir), Math.sin(fallDir)];
    {
      const pr = R * 0.45;
      const px = Math.round(fd[0] * pr);
      const pz = Math.round(fd[1] * pr);
      const wl = 3;
      const water = col(P.water);
      const carve = (x, z) => {
        const h = topAt(x, z);
        if (h === undefined) return false;
        for (let y = h; y > wl; y--) del(x, y, z);
        if (h < wl) for (let y = h + 1; y < wl; y++) set(x, y, z, T.dirt, col(P.dirt));
        set(x, wl, z, T.water, water);
        set(x, wl - 1, z, T.dirt, col(P.dirt));
        tops.set(x * 4096 + z, wl);
        return true;
      };
      for (let x = px - 3; x <= px + 3; x++) for (let z = pz - 3; z <= pz + 3; z++) if (Math.hypot(x - px, z - pz) < 2.6) carve(x, z);
      let lip = null;
      for (let s = 0; s < R + 4; s += 0.5) {
        const x = Math.round(px + fd[0] * s);
        const z = Math.round(pz + fd[1] * s);
        if (topAt(x, z) === undefined) break;
        carve(x, z);
        lip = [x, z];
      }
      P.lip = [lip[0] + 0.5 + fd[0] * 0.5, wl + 0.85, lip[1] + 0.5 + fd[1] * 0.5];
    }

    // blocky trees, each a trunk under a few big rounded clumps of leaves
    const trees = [];
    const leafSets = P.leaves.map(([a, b]) => [col(a), col(b)]);
    const tree = (x, z, big = 1) => {
      const h0 = topAt(x, z);
      if (h0 === undefined || get(x, h0, z)?.t !== T.grass) return false;
      const hgt = Math.round(rng.range(3, 5) * big);
      for (let y = h0 + 1; y <= h0 + hgt; y++) set(x, y, z, T.wood, jitter(col(P.wood), 0.05));
      const [la, lb] = rng.pick(leafSets);
      const clumps = 2 + Math.floor(rng.next() * 2);
      for (let k = 0; k < clumps; k++) {
        const cx = x + (k ? rng.range(-1.6, 1.6) : 0);
        const cy = h0 + hgt + (k ? rng.range(-0.5, 1.2) : 0.5);
        const cz = z + (k ? rng.range(-1.6, 1.6) : 0);
        const r = rng.range(1.6, 2.5) * big * (k ? 0.85 : 1);
        for (let dx = -3; dx <= 3; dx++)
          for (let dy = -3; dy <= 3; dy++)
            for (let dz = -3; dz <= 3; dz++) {
              const d = Math.hypot(dx, dy * 1.2, dz);
              if (d > r) continue;
              if (d > r - 1 && rng.next() < 0.22) continue;
              const X = Math.round(cx + dx);
              const Y = Math.round(cy + dy);
              const Z = Math.round(cz + dz);
              if (get(X, Y, Z)?.t === T.wood) continue;
              set(X, Y, Z, T.leaf, jitter(rng.next() < 0.5 ? la : lb, 0.06));
            }
      }
      trees.push([x + 0.5, h0 + hgt + 1, z + 0.5]);
      return true;
    };
    let planted = 0;
    for (let tries = 0; tries < 200 && planted < (light ? 7 : 9); tries++) {
      const a = rng.range(0, 6.283);
      const r = rng.range(3, R - 2.5);
      const x = Math.round(Math.cos(a) * r);
      const z = Math.round(Math.sin(a) * r);
      if (Math.hypot(x - meadow.x, z - meadow.z) < meadow.r + 1.5) continue;
      if (Math.hypot(x - houseAt.x, z - houseAt.z) < houseAt.r + 6.5) continue;
      if (Math.hypot(x - P.lip[0], z - P.lip[2]) < 3) continue;
      if (trees.some((t) => Math.hypot(t[0] - x, t[2] - z) < 4.5)) continue;
      if (tree(x, z)) planted++;
    }

    // the cottage: plank walls on log corners, a stepped roof, a chimney
    let chimneyTop;
    {
      const hx = Math.round(houseAt.x);
      const hz = Math.round(houseAt.z);
      const g = houseAt.h + 1;
      const W = 6;
      const D = 5;
      const x0 = hx - 3;
      const z0 = hz - 2;
      const facing = 1; // door on the +z side, towards the meadow
      const logC = col(P.wood);
      const stoneC = stones[1];
      const wallH = 4;
      for (let x = x0; x < x0 + W; x++)
        for (let z = z0; z < z0 + D; z++) {
          // a stone footing the house stands on, so it never floats
          set(x, g - 1, z, T.stone, jitter(stoneC, 0.05));
          for (let y = g; y < g + wallH; y++) {
            const edgeX = x === x0 || x === x0 + W - 1;
            const edgeZ = z === z0 || z === z0 + D - 1;
            if (!edgeX && !edgeZ) continue;
            if (edgeX && edgeZ) set(x, y, z, T.wood, logC);
            else if (y === g) set(x, y, z, T.stone, jitter(stoneC, 0.05));
            else set(x, y, z, T.plank, jitter(col(P.plank), 0.03));
          }
        }
      // a door two blocks tall, windows with shutters and flower boxes
      const dx0 = x0 + 2;
      set(dx0, g, z0 + D - 1, T.door, col('#7a4a2a'));
      set(dx0, g + 1, z0 + D - 1, T.door, col('#7a4a2a'));
      set(dx0, g + 2, z0 + D - 1, T.wood, logC);
      const shutter = col(rng.pick(['#4a8a6a', '#4a6aa8', '#c0503a']));
      const boxC = col(P.flowers ? '#e0507a' : P.snow ? '#f4f8fc' : '#d8a040');
      const winAt = (x, y, z, ox, oz) => {
        set(x, y, z, T.window, col('#f4f0e8'));
        // shutters either side, a flower box under it, sticking out of the wall
        for (const sd of [-1, 1]) if (get(x + oz * sd, y, z + ox * sd)?.t === T.plank) set(x + oz * sd, y, z + ox * sd, T.toy, shutter);
        set(x + ox, y - 1, z + oz, T.toy, boxC);
      };
      winAt(x0 + 4, g + 2, z0 + D - 1, 0, 1);
      winAt(x0, g + 2, z0 + 2, -1, 0);
      winAt(x0 + W - 1, g + 2, z0 + 2, 1, 0);
      winAt(x0 + 3, g + 2, z0, 0, -1);
      // a gable roof running along x: rows of red blocks stepping up from the eaves to the ridge,
      // resting right on the walls, with plank gable ends filling the triangle under them
      const roofC = col(P.roof);
      const top = g + wallH;
      const half = Math.ceil(D / 2);
      for (let s = 0; s <= half; s++) {
        const za = z0 - 1 + s;
        const zb = z0 + D - s;
        for (let x = x0 - 1; x <= x0 + W; x++) {
          set(x, top - 1 + s, za, T.roof, jitter(roofC, 0.04));
          if (zb !== za) set(x, top - 1 + s, zb, T.roof, jitter(roofC.map((v) => v * 0.9), 0.04));
        }
        if (s > 0) for (let z = za + 1; z < zb; z++) for (const x of [x0, x0 + W - 1]) set(x, top - 1 + s, z, T.plank, col(P.plank));
      }
      const cx = x0 + W - 2;
      for (let y = top; y < top + 5; y++) set(cx, y, z0 + 1, T.stone, stones[2]);
      chimneyTop = [cx + 0.5, top + 5.1, z0 + 1.5];
      // a path of pale stones from the door into the meadow
      for (let s = 0; s < 8; s++) {
        const x = Math.round(lerp(dx0, meadow.x, s / 8));
        const z = Math.round(lerp(z0 + D, meadow.z, s / 8));
        const h = topAt(x, z);
        if (h !== undefined && get(x, h, z)?.t === T.grass) set(x, h, z, T.path, jitter(col(P.sand), 0.05));
      }
      // two lanterns on posts by the door
      for (const dx of [-2, 2]) {
        const x = dx0 + dx;
        const z = z0 + D + 1;
        const h = topAt(x, z);
        if (h === undefined) continue;
        set(x, h + 1, z, T.wood, logC);
        set(x, h + 2, z, T.lamp, col('#ffc870'));
      }
      void facing;
    }

    // smaller islets around the big one
    const islets = [];
    for (let i = 0; i < (light ? 4 : 6); i++) {
      const a = (i / 6) * Math.PI * 2 + rng.range(-0.3, 0.3);
      const d = rng.range(19, 30);
      const x = Math.round(Math.cos(a) * d);
      const z = Math.round(Math.sin(a) * d);
      // keep them low, out of the line between the camera and the island
      const y = Math.round(rng.range(-24, -10));
      const r = rng.range(2.6, 5.2);
      island(x, y, z, r, rng.range(1, 3), r * 2.2, 40 + i * 13);
      islets.push([x, y, z, r]);
      if (r > 3.6) tree(x, z, 0.8);
    }

    // --- faces, with corner shading ------------------------------------------------------------
    const FACES = [
      { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
      { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
      { n: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] },
      { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
      { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
      { n: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
    ];
    const pos = [];
    const nor = [];
    const cols = [];
    const info = [];
    const aos = [];
    const index = [];
    const AO = [0.52, 0.68, 0.84, 1];
    const opaque = (x, y, z) => {
      const b = get(x, y, z);
      return !!b && b.t !== T.water;
    };
    for (const b of vox.values()) {
      for (const f of FACES) {
        const [nx, ny, nz] = f.n;
        const nb = get(b.x + nx, b.y + ny, b.z + nz);
        if (nb && (nb.t !== T.water || b.t === T.water)) continue;
        const base = pos.length / 3;
        const lower = b.t === T.water && ny === 1 ? 0.15 : 0;
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        const ao = [];
        for (const [su, sv] of corners) {
          const ox = b.x + nx;
          const oy = b.y + ny;
          const oz = b.z + nz;
          const s1 = opaque(ox + f.u[0] * su, oy + f.u[1] * su, oz + f.u[2] * su) ? 1 : 0;
          const s2 = opaque(ox + f.v[0] * sv, oy + f.v[1] * sv, oz + f.v[2] * sv) ? 1 : 0;
          const cc = opaque(ox + f.u[0] * su + f.v[0] * sv, oy + f.u[1] * su + f.v[1] * sv, oz + f.u[2] * su + f.v[2] * sv) ? 1 : 0;
          const a = s1 && s2 ? 0 : 3 - (s1 + s2 + cc);
          ao.push(AO[a]);
          const px = b.x + 0.5 + nx * 0.5 + (f.u[0] * su + f.v[0] * sv) * 0.5;
          const py = b.y + 0.5 + ny * 0.5 + (f.u[1] * su + f.v[1] * sv) * 0.5 - lower;
          const pz = b.z + 0.5 + nz * 0.5 + (f.u[2] * su + f.v[2] * sv) * 0.5;
          pos.push(px, py, pz);
          nor.push(nx, ny, nz);
          cols.push(...b.c);
          info.push(b.t, b.t === T.lamp ? 1 : 0);
          aos.push(ao[ao.length - 1]);
        }
        // split the quad along the brighter diagonal so the shading stays smooth
        if (ao[0] + ao[2] > ao[1] + ao[3]) index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        else index.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
      }
    }
    const world = new THREE.BufferGeometry();
    world.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    world.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    world.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    world.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 2));
    world.setAttribute('aAO', new THREE.Float32BufferAttribute(aos, 1));
    world.setIndex(index);
    world.computeBoundingSphere();

    // --- toys: flowers, fence, sheep -------------------------------------------------------------
    const tb = builder();
    if (P.flowers || P.night) {
      const petals = ['#ff6a8a', '#ffd84a', '#ffffff', '#b87aff', '#ff8a3a'].map((c) => col(c));
      for (let i = 0; i < (light ? 60 : 110); i++) {
        const x = Math.round(rng.range(-R, R));
        const z = Math.round(rng.range(-R, R));
        const h = topAt(x, z);
        if (h === undefined || get(x, h, z)?.t !== T.grass) continue;
        const px = x + rng.range(0.2, 0.8);
        const pz = z + rng.range(0.2, 0.8);
        tb.box(px, h + 1.12, pz, 0.05, 0.24, 0.05, col('#3a8a3a'), T.toy);
        tb.box(px, h + 1.26, pz, 0.17, 0.12, 0.17, rng.pick(petals), T.toy);
      }
    }
    {
      // a low fence round part of the meadow
      const fc = col(P.wood);
      const n = 14;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 1.3 + 2.2;
        const a1 = ((i + 1) / n) * Math.PI * 1.3 + 2.2;
        const r = meadow.r + 0.6;
        const p0 = [meadow.x + Math.cos(a0) * r, meadow.z + Math.sin(a0) * r];
        const p1 = [meadow.x + Math.cos(a1) * r, meadow.z + Math.sin(a1) * r];
        const y = meadow.h + 1;
        tb.box(p0[0], y + 0.45, p0[1], 0.16, 0.9, 0.16, fc, T.toy);
        for (const hh of [0.35, 0.7]) {
          const mx = (p0[0] + p1[0]) / 2;
          const mz = (p0[1] + p1[1]) / 2;
          tb.at(mx, y + hh, mz, -Math.atan2(p1[1] - p0[1], p1[0] - p0[0]));
          tb.box(0, 0, 0, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), 0.08, 0.06, fc, T.toy);
          tb.home();
        }
      }
    }
    const toyGeom = tb.geometry();
    toyGeom.setAttribute('aAO', new THREE.Float32BufferAttribute(new Float32Array(toyGeom.attributes.position.count).fill(1), 1));

    const shared = {
      uSunLight: { value: new THREE.Color(...lin(P.sun, P.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(P.sky[0], P.sky[1])) },
      uBounce: { value: new THREE.Color(...lin(P.bounce[0], P.bounce[1])) },
      uGrass: { value: new THREE.Color(...col(P.grass)) },
      uGrass2: { value: new THREE.Color(...col(P.grass2)) },
      uDirtCol: { value: new THREE.Color(...col(P.dirt)) },
      uSnow: { value: P.snow },
      uNight: { value: P.night },
    };

    // --- the sun's view of it all, once ------------------------------------------------------------
    const res = light ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const sunCam = new THREE.OrthographicCamera(-48, 48, 48, -48, 1, 400);
    sunCam.position.copy(sunDir).multiplyScalar(180);
    sunCam.lookAt(0, 0, 0);
    sunCam.updateMatrixWorld();
    sunCam.updateProjectionMatrix();
    shared.uShadowMap = { value: depth };
    shared.uShadowMatrix = { value: new THREE.Matrix4().multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse) };
    shared.uShadowTexel = { value: 1 / res };

    const mat = blockMaterial(atmo, shared);
    const group = new THREE.Group();
    scene.add(group);
    const worldMesh = new THREE.Mesh(world, mat);
    const toyMesh = new THREE.Mesh(toyGeom, mat);
    worldMesh.frustumCulled = false;
    toyMesh.frustumCulled = false;
    group.add(worldMesh, toyMesh);
    {
      const caster = new THREE.Scene();
      const flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
      caster.add(new THREE.Mesh(world, flat), new THREE.Mesh(toyGeom, flat));
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(caster, sunCam);
      renderer.setRenderTarget(before);
      flat.dispose();
    }
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      map.dispose();
      depth.dispose();
    };
    scene.add(keeper);

    // --- sheep, pottering about the meadow ----------------------------------------------------------
    {
      const sb = builder();
      const sheepPos = [];
      const nSheep = 5 + Math.floor(rng.next() * 3);
      const wool = col(P.wool);
      const face = col('#3a3230');
      for (let i = 0; i < nSheep; i++) {
        const before = sb.geometry().attributes.position.count;
        const w = jitter(wool, 0.04);
        // chunky body with a fluffier back, small dark face with ears out to the sides, stubby legs
        sb.box(0, 0.62, 0, 0.82, 0.6, 1.12, w, T.toy);
        sb.box(0, 0.95, -0.05, 0.66, 0.16, 0.86, w.map((v) => v * 1.03), T.toy);
        sb.box(0, 0.78, 0.66, 0.38, 0.4, 0.34, face, T.toy);
        sb.box(0, 0.98, 0.6, 0.46, 0.14, 0.3, w, T.toy);
        for (const s of [-1, 1]) sb.box(s * 0.27, 0.86, 0.6, 0.18, 0.08, 0.12, col('#e8a0a0'), T.toy);
        for (const [lx, lz] of [[-0.26, 0.36], [0.26, 0.36], [-0.26, -0.36], [0.26, -0.36]]) sb.box(lx, 0.17, lz, 0.14, 0.34, 0.14, face, T.toy);
        sb.box(0, 0.75, -0.6, 0.16, 0.16, 0.1, w, T.toy);
        const count = sb.geometry().attributes.position.count - before;
        const a = (i / nSheep) * Math.PI * 2 + rng.range(-0.4, 0.4);
        const rr = rng.range(0.5, 2.6);
        for (let k = 0; k < count; k++) sheepPos.push(meadow.x + Math.cos(a) * rr, meadow.z + Math.sin(a) * rr, meadow.h + 1, rng.next() * 0 + i * 7.3 + 1.1);
      }
      const g = sb.geometry();
      g.setAttribute('aS', new THREE.Float32BufferAttribute(sheepPos, 4));
      g.setAttribute('aAO', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(1), 1));
      const sm = blockMaterial(atmo, shared);
      sm.name = 'Sheep';
      sm.vertexShader = sm.vertexShader
        .replace('attribute float aAO;', 'attribute float aAO;\nattribute vec4 aS;\nuniform float uTime;\nuniform float uRoam;\n' + /* glsl */ `
          vec2 roam(float t, vec4 s) {
            // wander about, with pauses to graze
            float tt = t * 0.11 + 0.7 * sin(t * 0.23 + s.w) + s.w;
            return s.xy + vec2(sin(tt * 0.9 + s.w), sin(tt * 0.7 + s.w * 2.1)) * uRoam;
          }`)
        .replace(
          'vLocal = position;',
          /* glsl */ `
          vec2 q0 = roam(uTime, aS);
          vec2 q1 = roam(uTime + 0.3, aS);
          vec2 d = q1 - q0;
          float sp = length(d);
          float ang = sp > 1e-4 ? atan(d.x, d.y) : 0.0;
          vec3 p = position * 1.6;
          float graze = 1.0 - smoothstep(0.004, 0.03, sp);
          // heads go down when they stop to eat
          if (p.z > 0.64 && p.y > 0.8) p.y -= graze * 0.44 * smoothstep(0.64, 1.28, p.z);
          p.y += abs(sin(uTime * 9.0 + aS.w)) * 0.07 * (1.0 - graze);
          mat2 rr = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
          p.xz = rr * p.xz;
          vec3 nn = normal;
          nn.xz = rr * nn.xz;
          p += vec3(q0.x, aS.z, q0.y);
          vLocal = p;`,
        )
        .replace('vN = normal;', 'vN = nn;')
        .replace('vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);', 'vec4 mv = viewMatrix * modelMatrix * vec4(p, 1.0);');
      sm.uniforms.uRoam = { value: meadow.r - 1.6 };
      const sheep = new THREE.Mesh(g, sm);
      sheep.frustumCulled = false;
      group.add(sheep);
    }

    // --- water falling off the edge, smoke, snow, leaves -------------------------------------------
    {
      const fall = cubeSwarm(atmo, shared, {
        count: light ? 380 : 650,
        kind: 'FALL',
        rng,
        data: () => [rng.range(-0.55, 0.55), rng.next(), rng.next(), rng.range(0.3, 0.55)],
        color: () => (rng.next() < 0.3 ? lin('#f4fbff', 1.1) : lin(P.water).map((v) => v * rng.range(0.9, 1.25))),
      });
      fall.material.uniforms.uA.value.set(...P.lip);
      fall.material.uniforms.uB.value.set(fd[0], 0, fd[1]);
      group.add(fall);
      const smoke = cubeSwarm(atmo, shared, {
        count: 22,
        kind: 'SMOKE',
        rng,
        data: (i) => [rng.next(), i / 22, 0, 0],
        color: () => lin(P.night ? '#8a90a8' : '#e8e8ec', rng.range(0.85, 1.05)),
      });
      smoke.material.uniforms.uA.value.set(...chimneyTop);
      smoke.material.uniforms.uB.value.set(0.8, 0, 0.3);
      group.add(smoke);
      if (P.snowfall) {
        const snow = cubeSwarm(atmo, shared, {
          count: light ? 900 : 1700,
          kind: 'SNOW',
          rng,
          size: 0.16,
          data: () => [rng.range(-45, 45), rng.range(0, 60), rng.range(-45, 45), rng.next()],
          color: () => lin('#ffffff', 1.1),
        });
        group.add(snow);
      }
      if (P.leavesFall && trees.length) {
        const leaves = cubeSwarm(atmo, shared, {
          count: 140,
          kind: 'LEAVES',
          rng,
          size: 0.22,
          data: () => {
            const t = rng.pick(trees);
            return [t[0] + rng.range(-2, 2), t[1] + rng.range(-1, 1), t[2] + rng.range(-2, 2), rng.next()];
          },
          color: () => rng.pick(leafSets)[0].map((v) => v * rng.range(0.9, 1.2)),
        });
        group.add(leaves);
      }
    }

    // --- cube clouds drifting round, and a soft sea of cloud far below ---------------------------
    {
      const cb = builder();
      const cdata = [];
      const nClouds = light ? 7 : 11;
      const cc = col(P.cloud);
      for (let i = 0; i < nClouds; i++) {
        const before = cb.geometry().attributes.position.count;
        const parts = 3 + Math.floor(rng.next() * 4);
        const s = rng.range(2.2, 4.2);
        for (let k = 0; k < parts; k++) cb.box(rng.range(-2.5, 2.5) * s, rng.range(0, 0.8) * s, rng.range(-1.2, 1.2) * s, rng.range(2, 3.6) * s, rng.range(0.8, 1.4) * s, rng.range(1.6, 2.8) * s, cc, T.toy);
        const count = cb.geometry().attributes.position.count - before;
        const ph = rng.range(0, 6.283);
        const rad = rng.range(85, 150);
        const hy = rng.range(-30, 34);
        const sp = rng.range(0.006, 0.014) * rng.sign();
        for (let k = 0; k < count; k++) cdata.push(ph, rad, hy, sp);
      }
      const g = cb.geometry();
      g.setAttribute('aCl', new THREE.Float32BufferAttribute(cdata, 4));
      const m = new THREE.ShaderMaterial({
        name: 'CubeClouds',
        uniforms: { ...atmo.uniforms, ...shared, uCloud: { value: new THREE.Color(...col(P.cloud)) } },
        vertexShader: /* glsl */ `
          uniform float uTime;
          attribute vec4 aCl;
          varying vec3 vN;
          varying vec3 vViewPos;
          varying float vH;
          void main() {
            float a = aCl.x + uTime * aCl.w;
            vec3 c = vec3(cos(a) * aCl.y, aCl.z, sin(a) * aCl.y);
            // each cloud keeps its long side across its path
            float t = -a;
            mat2 r = mat2(cos(t), -sin(t), sin(t), cos(t));
            vec3 p = position;
            p.xz = r * p.xz;
            vec3 n = normal;
            n.xz = r * n.xz;
            vN = n;
            vH = position.y;
            vec4 mv = viewMatrix * modelMatrix * vec4(c + p, 1.0);
            vViewPos = mv.xyz;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader:
          NOISE_GLSL +
          ATMO_GLSL +
          LIT_GLSL +
          /* glsl */ `
          uniform float uNight;
          uniform vec3 uCloud;
          varying vec3 vN;
          varying vec3 vViewPos;
          varying float vH;
          void main() {
            vec3 N = normalize(vN);
            vec3 c = vec3(1.0) * (toyLight(N, 1.0) * 0.8 + 0.25 * mix(1.0, 0.3, uNight));
            gl_FragColor = vec4(atmoFog(c * uCloud, vViewPos), 1.0);
          }`,
      });
      const clouds = new THREE.Mesh(g, m);
      clouds.frustumCulled = false;
      scene.add(clouds);

      const sea = new THREE.Mesh(
        new THREE.PlaneGeometry(2400, 2400, 1, 1).rotateX(-Math.PI / 2).translate(0, -150, 0),
        new THREE.ShaderMaterial({
          name: 'CloudSea',
          uniforms: { ...atmo.uniforms, ...shared, uSea: { value: new THREE.Color(...col(P.sea)) } },
          vertexShader: /* glsl */ `
            varying vec3 vW;
            varying vec3 vViewPos;
            void main() {
              vec4 w = modelMatrix * vec4(position, 1.0);
              vW = w.xyz;
              vec4 mv = viewMatrix * w;
              vViewPos = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader:
            NOISE_GLSL +
            ATMO_GLSL +
            /* glsl */ `
            uniform vec3 uSea;
            uniform vec3 uSunLight;
            uniform vec3 uSkyLight;
            varying vec3 vW;
            varying vec3 vViewPos;
            void main() {
              vec2 q = vW.xz * 0.006 + vec2(uTime * 0.002, 0.0);
              float n = dsFbm(q) * 0.75 + dsFbm(q * 3.0 + 7.0) * 0.25;
              float c = smoothstep(0.38, 0.62, n);
              float top = smoothstep(0.45, 0.75, n);
              vec3 col = uSea * (uSkyLight * (0.7 + 0.3 * top) + uSunLight * max(uSunDir.y, 0.0) * (0.3 + 0.4 * top));
              gl_FragColor = vec4(atmoFog(col, vViewPos), c * 0.7);
            }`,
          transparent: true,
          depthWrite: false,
        }),
      );
      sea.frustumCulled = false;
      scene.add(sea);
    }

    // fireflies and lantern glow at night
    if (P.night) {
      const pts = [];
      for (let i = 0; i < 70; i++) pts.push(rng.range(-R, R), rng.range(4, 9), rng.range(-R, R));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const m = new THREE.ShaderMaterial({
        name: 'Fireflies',
        uniforms: { uTime: atmo.uniforms.uTime, uScale: { value: 800 } },
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uScale;
          varying float vK;
          void main() {
            float s = position.x * 1.7 + position.z;
            vec3 p = position + vec3(sin(uTime * 0.4 + s), sin(uTime * 0.6 + s * 2.0) * 0.5, cos(uTime * 0.35 + s)) * 1.2;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            vK = smoothstep(0.2, 1.0, sin(uTime * 1.3 + s * 3.0) * 0.5 + 0.5);
            gl_PointSize = clamp(0.35 * uScale / max(-mv.z, 1.0), 2.0, 20.0);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying float vK;
          void main() {
            vec2 q = gl_PointCoord - 0.5;
            float r = dot(q, q) * 4.0;
            if (r > 1.0) discard;
            gl_FragColor = vec4(vec3(1.0, 0.9, 0.4) * exp(-r * 5.0) * 3.0 * vK, 1.0);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const flies = new THREE.Points(g, m);
      flies.frustumCulled = false;
      group.add(flies);
      addUpdater((t, cam, h) => (m.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360))));
    }

    addUpdater((t) => {
      group.position.y = Math.sin(t * 0.25) * 0.5;
    });

    const narrow = 1 - clamp((camera.aspect - 0.6) / 0.9, 0, 1);
    const turn = rng.sign();
    return {
      post: {
        exposure: P.exposure,
        bloom: P.night ? [0.7, 0.55, 0.9] : [0.22, 0.5, 2.2],
        vignette: 0.28,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const a = fallDir + 0.9 * turn + t * 0.035 * turn;
        const r = 39 + narrow * 50 + Math.sin(t * 0.05) * 3;
        pos.set(Math.cos(a) * r, 15 + narrow * 11 + Math.sin(t * 0.07) * 2.5, Math.sin(a) * r);
        target.set(0, -1.5 - narrow * 3, 0);
      },
    };
  },
};
