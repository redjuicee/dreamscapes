import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { withSway } from '../natureKit.js';
import { ROCK_DETAIL, boulder, createFlutter, creepers, foliageMaterial, frondPlant, leafyShrub, leafyTree, plant, withSurface } from '../flora.js';
import { clamp, fbm2, heading, lerp, lin, makeRng, mix3, smoothstep, sunDirection } from '../util.js';

// A jungle gorge: a tall waterfall dropping into a jade pool between mossy cliffs, hung with
// creepers and ferns, with a rainbow standing in the spray.

const PALETTES = [
  {
    // bright, emerald and jade
    zenith: '#3f7cc6', horizon: '#cfe6ec', ground: '#18261a', sun: '#fff0cc', fogTint: '#bcd8cc', fill: '#9cc0b4',
    rock: '#6c6a5e', rockDark: '#35382f', moss: '#6c9a2e', mossDark: '#2c4c1c', leaf: '#5c9a34', leafHi: '#9cc648', leafDark: '#12301a',
    shallow: '#4fc0a4', deep: '#0c5a56', exposure: 0.92, grade: { contrast: 1.12, saturation: 1.1, lift: '#040a0a', gain: '#fffdf2' },
  },
  {
    // late sun, gold on the wet rock
    zenith: '#4a74b8', horizon: '#ffe2b4', ground: '#241f16', sun: '#ffdca4', fogTint: '#dcd8b8', fill: '#a4b8b0',
    rock: '#80705c', rockDark: '#463c30', moss: '#7a9c36', mossDark: '#38501e', leaf: '#629a34', leafHi: '#b4c04c', leafDark: '#1a3218',
    shallow: '#6cb898', deep: '#17544a', exposure: 0.92, grade: { contrast: 1.12, saturation: 1.08, lift: '#0a0806', gain: '#fff8e8' },
  },
  {
    // cool and misty after rain
    zenith: '#5a86b0', horizon: '#dce8ea', ground: '#16221e', sun: '#fdf6e6', fogTint: '#c4d8da', fill: '#a4c0c4',
    rock: '#5e6666', rockDark: '#2c3434', moss: '#4e8a3e', mossDark: '#1e4428', leaf: '#3f8a44', leafHi: '#92c470', leafDark: '#0c2a1e',
    shallow: '#58b8bc', deep: '#0e4c5e', exposure: 0.94, grade: { contrast: 1.12, saturation: 1.08, lift: '#02080c' },
  },
];

export default {
  id: 'waterfall-gorge',
  title: 'Waterfall Gorge',
  subtitle: 'A jungle waterfall, a jade pool and a rainbow in the spray',
  swatch: ['#58c8a8', '#3c7a2c'],
  seed: 3,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-180, 180);
    const sunSide = rng.sign();
    // The sun stands high behind you, so it lights the falls and puts a rainbow in their spray.
    const sunDir = sunDirection(look + 180 - sunSide * rng.range(16, 34), rng.range(30, 36));
    const ox = rng.range(0, 1000);
    const fwd = heading(look);
    const side = heading(look + 90);
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];
    const world = (u, y, v) => new THREE.Vector3(side.x * u + fwd.x * v, y, side.z * u + fwd.z * v);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.8,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.5, 6, 20, 0.8],
      horizonGlow: 0.3,
      fog: { density: 0.0017, falloff: 0.022, base: 0, tint: [P.fogTint, 0.7], noise: [0.35, 0.02, 0.5, 0.3] },
      clouds: { cover: 0.42, scale: 1.1, lit: ['#ffffff', 1.4], shade: '#b0bcc8', opacity: 0.85, height: 0.25, wind: [0.003, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    const light = { sunDir, sun: lin(P.sun, 2.5), sky: lin(P.fill, 0.62), ground: lin(P.ground, 0.6) };

    // --- the lie of the land -------------------------------------------------------------------
    // The pool is an oval with its far end under the falls. The cliff wraps round it in a
    // horseshoe, open behind you.
    const pool = { v: 54, ru: rng.range(27, 32), rv: 43 };
    const fallU = rng.range(-5, 5);
    const lip = rng.range(40, 46); // height of the falls
    const fallHalf = rng.range(3.6, 5);
    const poolE = (u, v) => Math.hypot(u / pool.ru, (v - pool.v) / pool.rv) + fbm2(noise, u / 16 + ox, v / 16, 3) * 0.07;

    // Cliff surface: a runs along the horseshoe (0 straight ahead, + to the right), y is height.
    const rimAt = (a) => {
      const shoulder = lip + 15 * smoothstep(0.1, 0.5, Math.abs(a - fallU / 45)) + 12 * fbm2(noise, a * 1.9 + ox, 4.4, 3) * smoothstep(0.08, 0.3, Math.abs(a - fallU / 45));
      return shoulder;
    };
    const notch = (a) => 1 - smoothstep(0.05, 0.24, Math.abs(a - fallU / 48));
    const wallAt = (a, y) => {
      const sx = Math.sin(a);
      const cz = Math.cos(a);
      const along = a * 40;
      // big buttresses and gullies, then ledges, then broken blocks
      const n3 = (s, o) => noise.noise3d(along / s + ox, y / (s * 1.3) + o, 1.7 + o);
      let push = 5.5 * n3(19, 0) + 2.4 * n3(7.5, 5);
      const ledge = (y / 7.5 + n3(26, 9) * 1.1) % 1;
      const l = ledge < 0 ? ledge + 1 : ledge;
      push += 1.9 * (l < 0.78 ? l * 0.35 : 0.27 - (l - 0.78) * 4.2); // each ledge juts, then cuts back
      const block = noise.noise3d(Math.floor(along / 1.7 + n3(5, 3) * 1.2) * 0.77, Math.floor(y / 2.6 + n3(6, 7)) * 0.61, ox);
      push += block * 0.55;
      const nt = notch(a);
      push = push * (1 - 0.8 * nt) - 3.5 * nt; // the falls run down a smooth recess
      const back = y * 0.16 + 4.5 * smoothstep(rimAt(a) - 6, rimAt(a) + 2, y) ** 2;
      const r = 1.1 + (back - push) / 36;
      const u = pool.ru * 1.06 * r * sx;
      const v = pool.v + (pool.rv + 3) * (cz > 0 ? r * cz : r * cz * 1.25);
      return [u, v];
    };
    const W = 330;
    const T = 120;
    const span = 2.45;
    const pos = new Float32Array((W + 1) * (T + 1) * 3);
    const v3 = new THREE.Vector3();
    for (let j = 0; j <= T; j++) {
      for (let i = 0; i <= W; i++) {
        const s = (i / W) * 2 - 1;
        const a = span * (0.75 * s + 0.25 * s * s * s);
        const y = -3 + (rimAt(a) + 3) * (j / T);
        const [u, v] = wallAt(a, y);
        world(u, y, v).toArray(pos, (j * (W + 1) + i) * 3);
      }
    }
    const idx = [];
    for (let j = 0; j < T; j++) for (let i = 0; i < W; i++) {
      const a = j * (W + 1) + i;
      idx.push(a, a + W + 1, a + 1, a + 1, a + W + 1, a + W + 2);
    }
    const cliff = new THREE.BufferGeometry();
    cliff.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    cliff.setIndex(idx);
    cliff.computeVertexNormals();
    const nor = cliff.attributes.normal;
    // make sure the normals face into the gorge
    {
      const mid = (Math.floor(T / 2) * (W + 1) + Math.floor(W / 2)) * 3;
      const inward = -(nor.array[mid] * fwd.x + nor.array[mid + 2] * fwd.z);
      if (inward < 0) {
        for (let i = 0; i < nor.array.length; i++) nor.array[i] *= -1;
        for (let i = 0; i < idx.length; i += 3) [idx[i], idx[i + 1]] = [idx[i + 1], idx[i]];
        cliff.setIndex(idx);
      }
    }
    // Bake light: sun, sky from above, and shade where the rock falls back behind its neighbours.
    const col = new Float32Array(pos.length);
    const rock = lin(P.rock);
    const rockDark = lin(P.rockDark);
    const moss = lin(P.moss, 0.85);
    const mossDark = lin(P.mossDark);
    const at = (i, j) => (clamp(j, 0, T) * (W + 1) + clamp(i, 0, W)) * 3;
    const ledges = []; // spots where plants can root: [x, y, z, nx, nz]
    const overhangs = [];
    for (let j = 0; j <= T; j++) {
      for (let i = 0; i <= W; i++) {
        const k = at(i, j);
        const n = [nor.array[k], nor.array[k + 1], nor.array[k + 2]];
        const y = pos[k + 1];
        const [u, v] = toLocal(pos[k], pos[k + 2]);
        const s = (i / W) * 2 - 1;
        const a = span * (0.75 * s + 0.25 * s * s * s);
        let sum = 0;
        for (const [di, dj] of [[-5, 0], [5, 0], [0, 5], [0, 9], [-9, 3], [9, 3], [-3, 6], [3, 6]]) {
          const q = at(i + di, j + dj);
          // how far the neighbour stands out in front of this point
          sum += Math.max(0, (pos[q] - pos[k]) * n[0] + (pos[q + 1] - pos[k + 1]) * n[1] * 0.4 + (pos[q + 2] - pos[k + 2]) * n[2]);
        }
        const ao = 1 / (1 + sum * 0.26);
        const grain = noise.noise3d(pos[k] / 5, y / 3, pos[k + 2] / 5) * 0.5 + 0.5;
        const wet = Math.exp(-(((u - fallU) / (fallHalf * 2.6)) ** 2)) * smoothstep(pool.v, pool.v + 20, v);
        const green = smoothstep(0.12, 0.62, n[1] * 1.15 + (fbm2(noise, a * 9 + ox, y / 9, 3) * 0.5 + 0.12) + 0.12 * (1 - y / 60)) * (1 - 0.55 * wet);
        let c = mix3(rockDark, rock, grain * 0.8 + 0.1);
        c = mix3(c, mix3(mossDark, moss, clamp(grain * 0.7 + n[1] * 0.5, 0, 1)), green * 0.92);
        c = c.map((q) => q * (1 - 0.5 * wet));
        const d = Math.max(0, n[0] * sunDir.x + n[1] * sunDir.y + n[2] * sunDir.z);
        const up = n[1] * 0.5 + 0.5;
        const open = 0.6 + 0.55 * smoothstep(-2, 34, y);
        const lit = smoothstep(0.35, 0.8, ao);
        for (let q = 0; q < 3; q++) col[k + q] = c[q] * (light.sun[q] * d * lit + (light.ground[q] + (light.sky[q] - light.ground[q]) * (0.35 + 0.65 * up)) * ao * open);
        if (y > 1.5 && Math.abs(a) < 2.2 && j < T - 3 && Math.abs(u - fallU) > fallHalf * 1.25) {
          if (n[1] > 0.42) ledges.push([pos[k], y, pos[k + 2], n[0], n[2], y / rimAt(a)]);
          else if (n[1] < -0.12 && y > 9) overhangs.push([pos[k], y, pos[k + 2], n[0], n[2]]);
        }
      }
    }
    cliff.setAttribute('color', new THREE.BufferAttribute(col, 3));
    cliff.computeBoundingSphere();
    scene.add(
      new THREE.Mesh(
        cliff,
        withSurface(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, {
          key: 'gorge-cliff',
          code: /* glsl */ `
          {
            vec3 rp = vWPos;
            float fwR = max(length(fwidth(rp)), 1e-4);
            float near = 1.0 - smoothstep(0.12, 0.5, fwR);
            float g1 = dsFbm3(rp * vec3(0.9, 0.55, 0.9));
            float g2 = dsNoise3(rp * vec3(3.4, 2.2, 3.4));
            float tuft = smoothstep(0.32, 0.7, dsNoise3(rp * vec3(2.6, 1.9, 2.6) + 5.0)); // cushions with dark gaps between
            // moss breaks into clumps, bare rock into cracks and streaks of damp
            float green = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) * 14.0, 0.0, 1.0);
            float clump = dsNoise3(rp * 7.0);
            float crack = 1.0 - smoothstep(0.0, 0.045, abs(dsNoise3(rp * vec3(0.8, 0.5, 0.8) + 11.0) - 0.5));
            float streak = dsNoise(vec2((rp.x + rp.z) * 1.3, rp.y * 0.12));
            float k = 0.34 + 1.35 * g1;
            k *= mix(1.0 - 0.45 * crack * near, (0.5 + 0.62 * tuft) * (0.72 + 0.6 * mix(0.5, clump, near)), green);
            k *= mix(0.72 + 0.5 * streak, 1.0, green);
            diffuseColor.rgb *= k * (0.9 + 0.22 * (g2 - 0.5) * near);
          }`,
        }),
      ),
    );

    // The banks: a rim of earth and stones round the pool, and the ledge you stand on.
    const bankUV = (u, v) => {
      const e = poolE(u, v);
      return lerp(-2.6, -0.05, smoothstep(0.7, 1.0, e)) + 0.9 * smoothstep(0.99, 1.12, e) + 3.2 * smoothstep(1.1, 1.6, e) + fbm2(noise, u / 5 + ox, v / 5, 3) * 0.45 * smoothstep(1.0, 1.1, e)
        - 5 * Math.exp(-(((u - fallU) / 13) ** 2)) * smoothstep(pool.v + 20, pool.v + 38, v); // the pool reaches right under the falls
    };
    const [cx, cz] = toWorld(0, 46);
    const mud = lin('#4c4232', 0.8);
    const ground = buildTerrain({
      atmo, size: 150, segments: 150, center: [cx, cz],
      height: (x, z) => bankUV(...toLocal(x, z)),
      albedo: (x, z, h, nx, ny) => {
        const g = noise.noise(x / 3 + ox, z / 3) * 0.5 + 0.5;
        const c = mix3(mix3(rockDark, rock, g), mix3(mossDark, moss, g), smoothstep(0.55, 0.9, ny + g * 0.25));
        return mix3(mud, c, smoothstep(-0.1, 0.35, h));
      },
      sunDir, sun: light.sun.map((q) => q * 0.75), sky: light.sky, ground: light.ground, aoStrength: 0.12, aoRadius: 2,
    });
    ground.mesh.material.dispose();
    ground.mesh.material = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'gorge-ground', code: ROCK_DETAIL });
    scene.add(ground.mesh);
    const groundAt = ground.heightAt;

    // --- water ---------------------------------------------------------------------------------
    const [fu, fv] = (() => {
      // clear of the rock all the way down, right across the curtain
      let clear = 1e9;
      for (let y = 0; y < lip - 1; y += 1) for (const s of [-1.1, -0.5, 0, 0.5, 1.1]) clear = Math.min(clear, wallAt(Math.asin(clamp((fallU + s * fallHalf) / (pool.ru * 1.17), -1, 1)), y)[1]);
      return [fallU, clear - 0.7];
    })();
    const fallBase = world(fu, 0, fv);
    const topBack = (() => {
      const [, v1] = wallAt(fallU / 48, lip);
      return Math.max(1, v1 - fv);
    })();

    // The pool: clear and jade in the shallows, white and churning where the falls land. It mirrors
    // the cliffs and the falls by working out where a reflected ray would meet the horseshoe.
    const uStones = Array.from({ length: 11 }, () => new THREE.Vector4(0, -50, 0, 0.1));
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(150, 150, 1, 1),
      new THREE.ShaderMaterial({
        name: 'GorgePool',
        uniforms: {
          ...atmo.uniforms,
          uFall: { value: new THREE.Vector4(fallBase.x, fallBase.z, fallHalf, lip) },
          uStones: { value: uStones },
          uStoneC: { value: new THREE.Color(...mix3(lin(P.mossDark), lin(P.rock), 0.45).map((q, i) => q * (light.sun[i] * 0.22 + light.sky[i] * 0.6))) },
          uFwd: { value: new THREE.Vector2(fwd.x, fwd.z) },
          uSide: { value: new THREE.Vector2(side.x, side.z) },
          uPool: { value: new THREE.Vector3(pool.v, pool.ru, pool.rv) },
          uShallow: { value: new THREE.Color(...lin(P.shallow, 0.62)) },
          uDeepC: { value: new THREE.Color(...lin(P.deep, 0.5)) },
          uWallC: { value: new THREE.Color(...mix3(lin(P.mossDark), lin(P.moss), 0.35).map((q, i) => q * (light.sun[i] * 0.35 + light.sky[i] * 0.7))) },
          uFoam: { value: new THREE.Color(...[0, 1, 2].map((i) => light.sun[i] * 0.3 + light.sky[i] * 0.7)) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          varying vec3 vView;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            vec4 mv = viewMatrix * w;
            vView = mv.xyz;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader:
          NOISE_GLSL +
          ATMO_GLSL +
          /* glsl */ `
          uniform vec4 uFall;
          uniform vec2 uFwd;
          uniform vec2 uSide;
          uniform vec3 uPool;
          uniform vec3 uShallow;
          uniform vec3 uDeepC;
          uniform vec3 uWallC;
          uniform vec3 uFoam;
          uniform vec4 uStones[11]; // x, height of the middle, z, half width
          uniform vec3 uStoneC;
          varying vec3 vWorld;
          varying vec3 vView;
          float swell(vec2 p, float r) {
            // rings running out from the falls, broken up by wandering ripples
            float w = sin(r * 1.7 - uTime * 3.4 + 2.5 * dsNoise(p * 0.25)) * 0.5 * exp(-r * 0.05);
            return w * 0.35 + dsNoise(p * 0.8 + vec2(uTime * 0.35, -uTime * 0.2)) + 0.5 * dsNoise(p * 2.1 - vec2(uTime * 0.5, uTime * 0.4)) + 0.2 * dsNoise(p * 5.2 + uTime * 0.7);
          }
          void main() {
            vec2 p = vWorld.xz;
            vec2 toF = p - uFall.xy;
            float r = length(toF);
            float dist = max(length(vView), 1e-3);
            float e = 0.12;
            float h0 = swell(p, r);
            float calm = 0.055 + 0.2 * exp(-r * 0.09);
            float fine = 1.0 - smoothstep(30.0, 110.0, dist) * 0.55;
            vec3 N = normalize(vec3((h0 - swell(p + vec2(e, 0.0), r)) / e * calm * fine, 1.0, (h0 - swell(p + vec2(0.0, e), r)) / e * calm * fine));
            vec3 V = (cameraPosition - vWorld) / dist;
            float fres = 0.03 + 0.97 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
            vec3 R = reflect(-V, N);
            R.y = max(R.y, 0.02);
            // where does the reflection meet the cliff?
            vec2 o = vec2(dot(p, uSide) / uPool.y, (dot(p, uFwd) - uPool.x) / uPool.z) / 1.22;
            vec2 d = vec2(dot(R.xz, uSide) / uPool.y, dot(R.xz, uFwd) / uPool.z) / 1.22;
            float A = max(dot(d, d), 1e-8);
            float B = dot(o, d);
            float C = dot(o, o) - 1.0;
            float t = (-B + sqrt(max(B * B - A * C, 0.0))) / A;
            vec3 hit = vWorld + R * t;
            float across = dot(hit.xz - uFall.xy, uSide);
            float n1 = dsNoise(vec2(across * 0.16, hit.y * 0.13)) * 0.65 + dsNoise(vec2(across * 0.6, hit.y * 0.35)) * 0.35;
            vec3 wall = uWallC * (0.35 + 1.5 * n1 * n1) * (0.55 + 0.6 * smoothstep(0.0, 40.0, hit.y));
            float ahead = step(0.0, dot(R.xz, uFwd));
            float fallM = (1.0 - smoothstep(uFall.z * 0.75, uFall.z * 1.25, abs(across))) * ahead * (1.0 - smoothstep(uFall.w - 1.0, uFall.w + 1.0, hit.y));
            wall = mix(wall, uFoam * (0.75 + 0.3 * dsNoise(vec2(across * 1.6, hit.y * 0.1 + uTime * 1.5))), fallM);
            vec3 refl = mix(wall, atmoBase(R), smoothstep(48.0, 60.0, hit.y + 6.0 * n1));
            // the standing stones: mirrored, and dark where they go under
            float under = 0.0;
            for (int i = 0; i < 11; i++) {
              vec3 oc = vec3(vWorld.x, 0.0, vWorld.z) - uStones[i].xyz;
              float sz = uStones[i].w;
              if (dot(oc, oc) > sz * sz * 36.0) continue;
              oc.y *= 1.5; // they are squat
              vec3 rs = vec3(R.x, R.y * 1.5, R.z);
              float qa = dot(rs, rs);
              float qb = dot(oc, rs);
              float miss = (dot(oc, oc) - qb * qb / qa) / (sz * sz);
              float on = (1.0 - smoothstep(0.75, 1.0, miss)) * step(qb, 0.0);
              refl = mix(refl, uStoneC * (0.6 + 0.9 * dsNoise(vec2(p.x * 1.7 + R.x * 4.0, R.y * 9.0 + p.y))), on * 0.9);
              float foot = length(oc.xz) / sz;
              under = max(under, 1.0 - smoothstep(0.75, 1.25, foot + (dsNoise(p * 1.3) - 0.5) * 0.3));
            }
            // the water's own colour: pale jade over the shelving edges, deep green in the middle
            float edge = length(vec2(dot(p, uSide) / uPool.y, (dot(p, uFwd) - uPool.x) / uPool.z));
            float depth = 1.0 - smoothstep(0.45, 1.02, edge + (dsNoise(p * 0.12) - 0.5) * 0.25);
            vec3 body = mix(uShallow, uDeepC, depth);
            // stones on the bed show through close in
            float bed = dsNoise(p * 1.4 + N.xz * 2.0) * 0.6 + dsNoise(p * 3.7 + N.xz * 3.0) * 0.4;
            body *= mix(1.0, 0.5 + 0.9 * bed, (1.0 - depth) * 0.8);
            // milky with bubbles below the falls
            body *= 1.0 - 0.6 * under;
            body = mix(body, uFoam * vec3(0.5, 0.72, 0.68), 0.75 * exp(-r * r / 260.0));
            vec3 col = mix(body, refl, fres);
            col += uSunColor * pow(max(dot(R, uSunDir), 0.0), 300.0) * 1.5;
            // foam: a boiling patch at the foot, then torn streaks drifting out, and a line at the shore
            vec2 dirF = toF / max(r, 1e-3);
            float f1 = dsFbm(vec2(p.x * 0.7, p.y * 0.7) - dirF * uTime * 0.9);
            float f2 = dsFbm(p * 1.9 + 7.0 - dirF * uTime * 0.5);
            float reach = exp(-max(r - uFall.z, 0.0) / 9.0);
            float foam = smoothstep(0.95 - reach * 1.05, 1.1 - reach * 0.7, f1 * 0.7 + f2 * 0.45 + reach * 0.25);
            float lace = smoothstep(0.56, 0.72, f2 + 0.12 * sin(r * 1.2 - uTime * 2.0)) * exp(-r / 26.0) * 0.55;
            col = mix(col, uFoam * (0.8 + 0.3 * f2), clamp(max(foam, lace), 0.0, 1.0) * 0.92);
            gl_FragColor = vec4(atmoFog(col, vView), 1.0);
          }`,
      }),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set(cx, 0, cz);
    scene.add(water);

    // The falls: curtains of water that speed up and tear apart as they drop. The main curtain has
    // a thinner veil in front; two threads of water slip down the cliff on either side.
    const curtain = ({ u, v0, back, top, half, layer, dense, bottom = -0.3 }) => {
      const X = 14;
      const Y = 46;
      const g = new THREE.PlaneGeometry(1, 1, X, Y);
      const q = g.attributes.position;
      for (let i = 0; i < q.count; i++) {
        const s = q.getX(i) * 2;
        const f = 0.5 - q.getY(i); // 0 at the lip, 1 at the pool
        const y = lerp(top, bottom, f);
        // it slides over the lip, then falls clear of the rock
        const out = back * (1 - Math.min(1, Math.sqrt(f * 1.05) * 1.02)) + 0.5 * Math.cos(s * 1.5) * (0.4 + f);
        const spread = half * (0.86 + 0.34 * f + 0.05 * Math.sin(f * 9 + layer * 2));
        world(u + s * spread, y, v0 + out - layer * 0.5).toArray(q.array, i * 3);
      }
      g.computeBoundingSphere();
      return new THREE.Mesh(
        g,
        new THREE.ShaderMaterial({
          name: 'Falls',
          uniforms: {
            ...atmo.uniforms,
            uLayer: { value: layer },
            uDense: { value: dense },
            uSize: { value: new THREE.Vector2(half, top) },
            uLit: { value: new THREE.Color(...[0, 1, 2].map((i) => light.sun[i] * 0.3 + light.sky[i] * 0.75)) },
            uDim: { value: new THREE.Color(...[0, 1, 2].map((i) => light.sun[i] * 0.045 + light.sky[i] * [0.4, 0.5, 0.56][i])) },
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            varying vec3 vView;
            void main() {
              vUv = uv;
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vView = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader:
            NOISE_GLSL +
            ATMO_GLSL +
            /* glsl */ `
            uniform float uLayer;
            uniform float uDense;
            uniform vec2 uSize;
            uniform vec3 uLit;
            uniform vec3 uDim;
            varying vec2 vUv;
            varying vec3 vView;
            void main() {
              float x = (vUv.x - 0.5) * 2.0;
              float f = 1.0 - vUv.y;
              // time taken to fall this far: the pattern stretches as the water speeds up
              float fall = sqrt(f * uSize.y + 0.6) * 1.55;
              float tt = uTime * 1.9 + uLayer * 13.0;
              float xs = x * uSize.x;
              float strands = dsNoise(vec2(xs * 2.6 + uLayer * 9.0, (fall - tt) * 0.55));
              float fineS = dsNoise(vec2(xs * 7.5 + 4.0, (fall - tt) * 0.9));
              float clots = dsNoise(vec2(xs * 1.1 - 3.0, (fall - tt) * 1.5));
              float n = strands * 0.45 + fineS * 0.3 + clots * 0.35;
              float edge = abs(x) + (dsNoise(vec2(f * 9.0 - tt * 0.5, uLayer + sign(x) * 4.0)) - 0.5) * 0.45;
              float body = 1.0 - smoothstep(0.5, 1.0, edge);
              float a = smoothstep(0.62 - uDense, 1.02 - uDense * 0.8, n + body * 0.35) * smoothstep(0.0, 0.35, body);
              a *= smoothstep(0.0, 0.015, f);
              vec3 c = mix(uDim, uLit, clamp(smoothstep(0.38, 0.8, n) * 0.9 + 0.35 * f * f, 0.0, 1.0));
              // glassy green where it bends over the lip
              c = mix(c * vec3(0.55, 0.8, 0.76), c, smoothstep(0.0, 0.12, f + n * 0.05));
              gl_FragColor = vec4(atmoFog(c, vView), clamp(a, 0.0, 1.0));
            }`,
          side: THREE.DoubleSide,
          transparent: true,
          depthWrite: false,
        }),
      );
    };
    const falls = [
      curtain({ u: fu, v0: fv, back: topBack, top: lip + 0.4, half: fallHalf, layer: 0, dense: 0.5 }),
      curtain({ u: fu + fallHalf * 0.12, v0: fv - 0.6, back: topBack, top: lip + 0.3, half: fallHalf * 0.86, layer: 1, dense: 0.2 }),
    ];
    for (const s of [-1, 1]) {
      const a = fallU / 48 + s * rng.range(0.3, 0.44);
      const top = lip * rng.range(0.72, 0.98);
      // clear of every ledge on the way down
      const [u0] = wallAt(a, top);
      let clear = 1e9;
      for (let y = 0; y < top; y += 1) clear = Math.min(clear, wallAt(Math.asin(clamp(u0 / (pool.ru * 1.17), -1, 1)), y)[1]);
      const [, vt] = wallAt(a, top);
      falls.push(curtain({ u: u0, v0: clear - 0.5, back: Math.max(0.4, vt - clear), top: top + 0.6, half: rng.range(0.55, 1.0), layer: 2 + s * 0.5, dense: 0.3, bottom: 0.2 }));
    }
    falls.forEach((m, i) => {
      m.renderOrder = 4 + i * 0.1;
      scene.add(m);
    });

    // Spray: soft billows rolling out from the foot of the falls, carrying the rainbow.
    {
      const count = 38;
      const quad = new THREE.PlaneGeometry(2, 2);
      const g = new THREE.InstancedBufferGeometry();
      g.index = quad.index;
      g.setAttribute('position', quad.attributes.position);
      const seeds = new Float32Array(count * 4);
      for (let i = 0; i < count * 4; i++) seeds[i] = rng.next();
      g.setAttribute('aS', new THREE.InstancedBufferAttribute(seeds, 4));
      g.instanceCount = count;
      const spray = new THREE.Mesh(
        g,
        new THREE.ShaderMaterial({
          name: 'Spray',
          uniforms: {
            ...atmo.uniforms,
            uBase: { value: new THREE.Vector4(fallBase.x, 0, fallBase.z, fallHalf) },
            uOut: { value: new THREE.Vector2(-fwd.x, -fwd.z) },
            uSideV: { value: new THREE.Vector2(side.x, side.z) },
            uLit: { value: new THREE.Color(...[0, 1, 2].map((i) => light.sun[i] * 0.26 + light.sky[i] * 0.62)) },
          },
          vertexShader: /* glsl */ `
            attribute vec4 aS;
            uniform vec4 uBase;
            uniform vec2 uOut;
            uniform vec2 uSideV;
            uniform float uTime;
            varying vec2 vQ;
            varying float vA;
            varying float vSeed;
            varying vec3 vView;
            varying vec3 vWorld;
            void main() {
              float life = fract(uTime * (0.035 + 0.03 * aS.x) + aS.y);
              float s = (aS.z - 0.5) * 2.0;
              vec3 p = uBase.xyz;
              p.xz += uSideV * s * uBase.w * (0.9 + 2.6 * life) + uOut * (1.0 + (4.0 + 17.0 * aS.w) * life);
              p.y = 0.8 + life * (2.0 + 9.0 * aS.x);
              float size = mix(3.0, 10.5, life) * (0.7 + 0.6 * aS.x);
              vec4 mv = viewMatrix * vec4(p, 1.0);
              mv.xy += position.xy * size * vec2(1.2, 0.9);
              vWorld = (vec4(mv.xyz - viewMatrix[3].xyz, 0.0) * viewMatrix).xyz;
              vQ = position.xy;
              vA = smoothstep(0.0, 0.15, life) * (1.0 - smoothstep(0.45, 1.0, life));
              vSeed = aS.y * 50.0;
              vView = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader:
            NOISE_GLSL +
            ATMO_GLSL +
            /* glsl */ `
            uniform vec3 uLit;
            varying vec2 vQ;
            varying float vA;
            varying float vSeed;
            varying vec3 vView;
            varying vec3 vWorld;
            void main() {
              float r = length(vQ);
              float n = dsFbm(vQ * 1.6 + vSeed + vec2(0.0, -uTime * 0.12));
              float a = smoothstep(1.0, 0.1, r) * smoothstep(0.22, 0.75, n) * vA * 0.4;
              a *= smoothstep(-0.2, 1.6, vWorld.y);
              // a rainbow stands about 42 degrees out from the point opposite the sun
              vec3 rd = normalize(vWorld - cameraPosition);
              float ang = degrees(acos(clamp(dot(rd, -uSunDir), -1.0, 1.0)));
              float w = (ang - 39.6) / 3.2;
              vec3 bow = vec3(smoothstep(0.55, 0.85, w), smoothstep(0.25, 0.5, w) * (1.0 - smoothstep(0.62, 0.86, w)), smoothstep(0.0, 0.2, w) * (1.0 - smoothstep(0.3, 0.55, w)));
              bow *= 1.0 - smoothstep(0.9, 1.15, w);
              vec3 c = uLit * (0.8 + 0.4 * n) + uSunColor * bow * 0.75;
              gl_FragColor = vec4(atmoFog(c, vView), a);
            }`,
          transparent: true,
          depthWrite: false,
        }),
      );
      spray.frustumCulled = false;
      spray.renderOrder = 6;
      scene.add(spray);
    }

    // --- green things ----------------------------------------------------------------------------
    const leafLook = { rng, light, dark: lin(P.leafDark), leaf: lin(P.leaf, 0.85), tip: lin(P.leafHi, 0.9) };
    const swayMat = (amount, height, key) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount, speed: 0.9, height, key });
    const take = (list, n, test = () => true) => {
      const outL = [];
      for (let tries = 0; tries < n * 14 && outL.length < n && list.length; tries++) {
        const o = list[Math.floor(rng.next() * list.length)];
        if (test(o)) outL.push(o);
      }
      return outL;
    };
    const near = (o) => {
      const [, v] = toLocal(o[0], o[2]);
      return v > 6;
    };
    // ferns, shrubs and hanging creepers on the cliff
    const onWall = (o, k, more = {}) => ({ x: o[0], y: o[1], z: o[2], k, yaw: rng.range(-0.6, 0.6), tint: 0.55 + 0.5 * smoothstep(0, 0.8, o[5] ?? 0.5), ...more });
    const wallFern = frondPlant({ rng, light, dark: leafLook.dark, leaf: leafLook.leaf, fronds: 12, rings: 2, width: 0.17, steps: 4, rise: [0.2, 0.9], arch: 1.7 });
    scene.add(plant(wallFern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 13, base: swayMat(0.03, 0.6, 'gorge-fern') }), take(ledges, 420, near).map((o) => onWall(o, rng.range(0.9, 2.2))), groundAt, { rng, tilt: 0.25, sink: 0.05 }));
    const shrubs = [0, 1].map(() => leafyShrub({ ...leafLook, cards: 130, cardSize: 0.24, puffs: 5, tall: 0.3 }));
    shrubs.forEach((g, i) =>
      scene.add(plant(g, foliageMaterial(atmo, { shape: 'leaf', cells: 4, base: swayMat(0.015, 1, `gorge-shrub${i}`) }), take(ledges, 210, near).map((o) => onWall(o, rng.range(1.6, 4.2))), groundAt, { rng, tilt: 0.2, sink: 0.12 })),
    );
    const vine = creepers({ rng, light, dark: leafLook.dark, leaf: leafLook.leaf, strands: 8, cards: 13, cardSize: 0.11 });
    scene.add(
      plant(
        vine, foliageMaterial(atmo, { shape: 'leaf', cells: 3 }),
        take(overhangs, 170, near).map((o) => ({ x: o[0] + o[3] * 0.5, y: o[1] + 0.6, z: o[2] + o[4] * 0.5, k: rng.range(3.5, 9), yaw: Math.atan2(o[3], o[4]), tx: 0, tz: 0, tint: rng.range(0.7, 1.1), w: rng.range(0.6, 1) })),
        groundAt, { sink: 0 },
      ),
    );

    // Trees crowd the rim and lean out over the gorge; tree ferns stand on the lower ledges.
    const rim = [[], [], []];
    for (let i = 0; i < 130; i++) {
      const a = rng.range(-2.15, 2.15);
      if (Math.abs(a - fallU / 48) < 0.17) continue;
      const y = rimAt(a);
      const [u, v] = wallAt(a, y);
      const r = rng.range(1.0, 1.42);
      const [x, z] = toWorld(u * r, pool.v + (v - pool.v) * r);
      rim[i % 3].push({ x, z, y: y - 1.2 + (r - 1) * 14, k: rng.range(11, 21), yaw: rng.range(-0.5, 0.5), tint: rng.range(0.82, 1.1), w: rng.range(0.95, 1.25) });
    }
    rim.forEach((spots, i) =>
      scene.add(
        plant(
          leafyTree({ ...leafLook, bark: lin('#6a5c48'), leaf: mix3(leafLook.leaf, lin(P.moss), i * 0.35), cards: 900, cardSize: 0.12, limbs: 6, puffs: 13, puffSize: [0.11, 0.18], crown: { y: 0.66, r: 0.5, h: 0.28 }, fork: 0.3, trunk: 0.03, sides: 5, density: 6 }),
          foliageMaterial(atmo, { shape: 'leaf', cells: 4, base: swayMat(0.01, 1, `gorge-tree${i}`) }), spots, groundAt, { rng, sink: 0 },
        ),
      ),
    );
    const treeFern = frondPlant({ rng, light, dark: leafLook.dark, leaf: leafLook.leaf, bark: lin('#5a4634'), fronds: 20, rings: 2, width: 0.14, steps: 6, rise: [0.35, 0.7], arch: 1.35, stem: 1.15, stemR: 0.045 });
    const fernSpots = take(ledges, 34, (o) => near(o) && o[1] < 26).map((o) => onWall(o, rng.range(2.4, 4), { tint: rng.range(0.8, 1.05) }));
    for (let i = 0; i < 30; i++) {
      const a = rng.range(0.5, 2.5) * rng.sign();
      const u = Math.sin(a) * pool.ru * rng.range(1.06, 1.16);
      const v = pool.v + Math.cos(a) * pool.rv * rng.range(1.03, 1.1);
      if (v < 12) continue;
      const [x, z] = toWorld(u, v);
      fernSpots.push({ x, z, k: rng.range(2.2, 3.6), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.75, 1) });
    }
    scene.add(plant(treeFern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 17, base: swayMat(0.05, 1.6, 'gorge-treefern') }), fernSpots, groundAt, { rng, tilt: 0.1 }));

    // Round the water: boulders, ferns and big glossy leaves, thickest where you stand.
    const banks = { fern: [], paddle: [], rockA: [], rockB: [] };
    for (let i = 0; i < 900; i++) {
      const u = rng.range(-46, 46);
      const v = rng.range(3, 92);
      const e = poolE(u, v);
      if (e < 1.0 || e > 1.3) continue;
      const lane = Math.abs(u) < 3.4 + v * 0.1 && v < 14; // keep your view of the water open
      const [x, z] = toWorld(u, v);
      const r = rng.next();
      if (r < 0.5 && !lane) banks.fern.push({ x, z, k: rng.range(0.7, 1.7), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.7, 1.1) });
      else if (r < 0.68 && !lane) banks.paddle.push({ x, z, k: rng.range(1.1, 2.3), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.75, 1.1) });
      else if (e < 1.12) banks[r < 0.84 ? 'rockA' : 'rockB'].push({ x, z, k: rng.range(0.7, 2.6) * (lane ? 0.5 : 1), yaw: rng.range(-0.6, 0.6), w: rng.range(1, 1.4) });
    }
    // set pieces: stones standing in the water, and leaves framing the view on both sides
    const stone = (u, v, k, more = {}) => {
      const [x, z] = toWorld(u, v);
      return { x, z, k, y: k * 0.06, yaw: rng.range(-0.6, 0.6), w: rng.range(1.05, 1.4), ...more };
    };
    const flank = rng.sign();
    banks.rockA.push(stone(flank * rng.range(6.5, 8), 20, 5.2), stone(-flank * rng.range(9, 12), 29, 4.4), stone(flank * 15, 40, 5.5), stone(fallU - 10, fv - 4, 6), stone(fallU + 10, fv - 3, 7));
    banks.rockB.push(stone(-flank * 5.4, 17.5, 1.9), stone(flank * 3.8, 23, 1.6), stone(-flank * 13, 24, 3), stone(flank * 11, 31, 2.6), stone(fallU + 5.5, fv - 6.5, 3.4), stone(fallU - 5, fv - 7, 2.6));
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const v = rng.range(9, 12.5);
        const u = s * ((v - 7) * 0.72 + rng.range(0.2, 2));
        const [x, z] = toWorld(u, v);
        const y = Math.max(groundAt(x, z), 0.1);
        banks[i % 3 ? 'fern' : 'paddle'].push({ x, z, y, k: i % 3 ? rng.range(1.1, 1.7) : rng.range(1.5, 2.2), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.85, 1.1) });
      }
    }
    const mossy = { rng, noise, light, stone: mix3(rock, [0.4, 0.4, 0.38], 0.35), stoneDark: mix3(rockDark, rock, 0.35), moss: mix3(moss, mossDark, 0.2), detail: 12 };
    // The baked colours only say roughly where the moss is; its ragged edge, its cushions and the
    // cracked, lichened, wet-footed stone beneath are worked out per pixel.
    const rockMat = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'gorge-rock',
      code: /* glsl */ `
      {
        vec3 rp = vWPos;
        float fwR = max(length(fwidth(rp)), 1e-4);
        float near = 1.0 - smoothstep(0.03, 0.16, fwR);
        float close = 1.0 - smoothstep(0.008, 0.035, fwR);
        float g1 = dsFbm3(rp * vec3(1.3, 2.2, 1.3));
        float g2 = dsNoise3(rp * vec3(8.0, 11.0, 8.0));
        float sum = dot(max(diffuseColor.rgb, 0.0), vec3(1.0)) + 1e-4;
        float green = (diffuseColor.g * 2.0 - diffuseColor.r - diffuseColor.b) / sum;
        green = smoothstep(0.16, 0.34, green + (g1 - 0.45) * 0.5 + (g2 - 0.5) * 0.1);
        // stone: beds, pits and cracks, with pale rings of lichen
        float beds = dsNoise(vec2(rp.y * 6.0 + g1 * 5.0, (rp.x + rp.z) * 0.4));
        float crack = 1.0 - smoothstep(0.0, 0.035 + fwR, abs(dsNoise3(rp * vec3(1.5, 2.3, 1.5) + 7.0) - 0.5));
        float lichen = smoothstep(0.66, 0.74, dsNoise3(rp * 3.1 + 40.0) + (g2 - 0.5) * 0.12);
        vec3 grey = vec3(sum / 3.0) * vec3(1.06, 1.0, 0.92);
        vec3 bare = grey * (0.42 + 0.7 * g1 + 0.4 * beds) * (1.0 + (g2 - 0.5) * 0.7 * near) * (1.0 - 0.6 * crack * near);
        bare = mix(bare, grey * vec3(1.35, 1.42, 1.12), lichen * 0.55);
        // moss: soft cushions with dark seams, tipped with new growth
        float cush = dsNoise3(rp * vec3(4.2, 5.0, 4.2) + 3.0);
        float pile = dsNoise3(rp * 26.0) * 0.6 + dsNoise3(rp * 61.0) * 0.4;
        vec3 mossy = diffuseColor.rgb * (0.38 + 0.95 * smoothstep(0.18, 0.75, cush)) * (0.72 + 0.5 * g1);
        mossy *= mix(1.0, 0.55 + 0.9 * pile, close * 0.8 + near * 0.2);
        mossy *= mix(vec3(1.0), vec3(1.22, 1.12, 0.7), smoothstep(0.6, 0.85, cush));
        diffuseColor.rgb = mix(bare, mossy, green);
        // a dark wet band just above the water, with a pale tidemark over it
        float wetline = 0.16 + 0.12 * dsNoise(rp.xz * 1.7);
        diffuseColor.rgb *= mix(0.4, 1.0, smoothstep(wetline - 0.05, wetline + 0.07, rp.y));
      }`,
    });
    const rockA = plant(boulder({ ...mossy, mossFrom: 0.28, squash: 0.72 }), rockMat, banks.rockA, groundAt, { rng, tilt: 0.12 });
    const rockB = plant(boulder({ ...mossy, mossFrom: 0.5, squash: 0.62 }), rockMat, banks.rockB, groundAt, { rng, tilt: 0.12 });
    scene.add(rockA, rockB);
    // Ferns and seedlings have taken root on the big stones; the pool mirrors the nearest of them.
    {
      const own = makeRng(Math.floor(ox * 1000));
      const m4 = new THREE.Matrix4();
      const spot = new THREE.Vector3();
      const nn = new THREE.Vector3();
      let n = 0;
      for (const [mesh, count, spots] of [[rockA, 5, banks.rockA], [rockB, 6, banks.rockB]]) {
        const q = mesh.geometry.attributes.position;
        const qn = mesh.geometry.attributes.normal;
        for (let i = spots.length - count; i < spots.length; i++) {
          mesh.getMatrixAt(i, m4);
          const o = spots[i];
          uStones[n++].set(o.x, o.k * 0.1, o.z, o.k * 0.5 * (o.w ?? 1));
          for (let tries = 0, got = 0; tries < 60 && got < (o.k > 4 ? 5 : o.k > 2 ? 2 : 0); tries++) {
            const j = Math.floor(own.next() * q.count);
            nn.fromBufferAttribute(qn, j);
            if (nn.y < 0.55) continue;
            spot.fromBufferAttribute(q, j).applyMatrix4(m4);
            if (spot.y < 0.5) continue;
            banks[got % 4 === 3 ? 'paddle' : 'fern'].push({ x: spot.x, y: spot.y, z: spot.z, k: own.range(0.35, 0.8), yaw: own.range(-0.6, 0.6), tint: own.range(0.85, 1.15) });
            got++;
          }
        }
      }
    }
    const fern = frondPlant({ rng, light, dark: leafLook.dark, leaf: mix3(leafLook.leaf, leafLook.tip, 0.25), fronds: 18, rings: 3, width: 0.13, steps: 6, rise: [0.4, 0.9], arch: 1.6 });
    scene.add(plant(fern, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 19, base: swayMat(0.03, 0.8, 'gorge-bankfern') }), banks.fern, groundAt, { rng, tilt: 0.15 }));
    const paddle = frondPlant({ rng, light, dark: mix3(leafLook.dark, leafLook.leaf, 0.3), leaf: leafLook.leaf, fronds: 11, rings: 2, width: 0.15, steps: 6, rise: [0.75, 1.2], arch: 1.1, fold: 0.25 });
    scene.add(plant(paddle, foliageMaterial(atmo, { shape: 'paddle', cells: 1, base: swayMat(0.035, 1, 'gorge-paddle') }), banks.paddle, groundAt, { rng, tilt: 0.1 }));

    // Fine droplets in the air, and a few blue morpho butterflies over the water.
    const drops = createParticles({ rng, count: 700, box: [60, 26, 60], color: [P.horizon, 1.1], size: 0.05, velocity: [-fwd.x * 0.6, -0.25, -fwd.z * 0.6], sway: 0.7, twinkle: 0.7, opacity: 0.7 });
    const above = new THREE.Vector3();
    const morphos = createFlutter({
      rng, atmo, shape: 'butterfly', count: 16, box: [22, 4, 22], size: 0.2, sway: 2.2, velocity: [side.x * 0.4, 0, side.z * 0.4],
      colors: [lin('#2a8cff', 1.3), lin('#35a4ff', 1.3), lin('#ffd45a')], light: [1.2, 1.2, 1.2],
      center: (c) => above.set(c.position.x + fwd.x * 9, 2.4, c.position.z + fwd.z * 9),
    });
    scene.add(drops.object, morphos.object);
    addUpdater(drops.update);
    addUpdater(morphos.update);

    const eyeY = Math.max(groundAt(...toWorld(0, 7)), 0) + 1.75;
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.3, 0.6, 1.5],
        vignette: 0.4,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const tall = smoothstep(1.2, 0.6, camera.aspect);
        const u = Math.sin(t * 0.014) * 1.3;
        const v = 7 + Math.sin(t * 0.009) * 1.2;
        const [x, z] = toWorld(u, v);
        pos.set(x, eyeY + Math.sin(t * 0.03) * 0.12, z);
        const [tx, tz] = toWorld(fallU * (0.7 + 0.3 * tall) + Math.sin(t * 0.011) * 3, fv);
        target.set(tx, 14.5 + 2 * tall, tz);
      },
    };
  },
};
