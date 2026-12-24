import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { foliageMaterial, frondPlant, plant } from '../flora.js';
import { clamp, lerp, lin, mix3, smoothstep } from '../util.js';
import { createLens, mesher } from './honeycomb.js';

// The forest floor after rain, from a few centimetres up. One unit is about four millimetres.
//
// Moss is a crowd of small shoots, each a stem in a spiral of pointed leaves; between them stand the wires
// that carry the spore capsules. The snails glide along a fallen branch, one after another, for ever: the
// branch runs out of sight at both ends, and a snail that leaves on one side comes back on the other.

const TAU = Math.PI * 2;

const MOODS = {
  // sun straight after the shower
  rain: {
    sun: ['#fff0c0', 2.7], sunAt: [-0.42, 0.42], sky: ['#cfe8d0', 0.62], under: ['#2c4a1c', 0.4], dark: ['#0a2010', 0.45], mid: ['#2f6a24', 0.4], pale: ['#b8dc68', 0.6], spot: [['#e8f890', 1.2], ['#a8d848', 0.9], ['#ffe8a0', 1.3]],
    moss: ['#1d4a0c', '#6fae1e', '#c8e858'], bark: ['#2a1a10', '#6e4c30'], wire: '#b4501c', pod: ['#8a4a16', '#c8c040'], cap: ['#ffd49c', '#d8682c'], shell: ['#ffdc9c', '#8a3410'], skin: '#c8a878',
    post: { exposure: 0.98, bloom: [0.32, 0.6, 0.98], godRays: { strength: 0.22, threshold: 1.5, tint: '#f0f8c0' }, vignette: 0.4, grade: { contrast: 1.16, saturation: 1.1, lift: '#010402', gain: '#fffff6' } },
  },
  // low gold through the trunks
  gold: {
    sun: ['#ffbc62', 3.0], sunAt: [-0.5, 0.26], sky: ['#d8c49a', 0.5], under: ['#4a3a14', 0.4], dark: ['#1a1606', 0.5], mid: ['#7a6a1c', 0.5], pale: ['#ffc860', 0.8], spot: [['#ffe0a0', 1.4], ['#ffb040', 1.0], ['#fff0c8', 1.4]],
    moss: ['#2c4008', '#90a01c', '#f0d850'], bark: ['#2a160a', '#7a4c28'], wire: '#c8501c', pod: ['#9a4a14', '#e0a83c'], cap: ['#ffd8a0', '#d06a30'], shell: ['#f8d090', '#80340f'], skin: '#c89c68',
    post: { exposure: 1.0, bloom: [0.36, 0.62, 0.95], godRays: { strength: 0.42, threshold: 1.15, tint: '#ffcf80' }, vignette: 0.42, grade: { contrast: 1.13, saturation: 1.05, lift: '#070402', gain: '#fffaf0' } },
  },
  // blue mist before sunrise
  mist: {
    sun: ['#dcecff', 2.2], sunAt: [-0.34, 0.5], sky: ['#a8c8e0', 0.66], under: ['#1c3c40', 0.42], dark: ['#0a2028', 0.55], mid: ['#2c6870', 0.5], pale: ['#a8d8dc', 0.75], spot: [['#e0f4ff', 1.2], ['#90d0d0', 0.8], ['#ffe8d8', 1.1]],
    moss: ['#0c3a2c', '#3f9068', '#a8e0a8'], bark: ['#201c20', '#5a4c4c'], wire: '#a84a50', pod: ['#6a3a3c', '#a8b87c'], cap: ['#e8e0f4', '#8a78b8'], shell: ['#e8d4c8', '#54384c'], skin: '#8c8c94',
    post: { exposure: 1.06, bloom: [0.4, 0.66, 0.92], godRays: { strength: 0.4, threshold: 1.0, tint: '#d8ecff' }, vignette: 0.4, grade: { contrast: 1.12, saturation: 1.12, lift: '#02060a', gain: '#fafeff' } },
  },
  // October: red leaves overhead
  russet: {
    sun: ['#ffe4b8', 2.6], sunAt: [-0.44, 0.38], sky: ['#e0ccb4', 0.58], under: ['#4a2c14', 0.4], dark: ['#240c08', 0.5], mid: ['#a03c14', 0.5], pale: ['#ffb060', 0.75], spot: [['#ffd890', 1.3], ['#ff7a30', 1.0], ['#ffe8c8', 1.3]],
    moss: ['#1c4210', '#6a9c22', '#d8dc58'], bark: ['#281410', '#6c4230'], wire: '#a83c18', pod: ['#7a3414', '#c8a03c'], cap: ['#ffc0a0', '#c83c28'], shell: ['#f4d4a4', '#6c2c12'], skin: '#b0906c',
    post: { exposure: 0.98, bloom: [0.32, 0.6, 0.98], godRays: { strength: 0.36, threshold: 1.2, tint: '#ffd8a0' }, vignette: 0.4, grade: { contrast: 1.14, saturation: 1.08, lift: '#060302', gain: '#fffaf4' } },
  },
};

const AIR = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSun;
  uniform vec3 uSky;
  uniform vec3 uUnder;
  uniform vec3 uDark;
  uniform vec3 uMid;
  uniform vec3 uPale;
  uniform vec3 uSpot[3];
  uniform float uPixel;
  float sq(float x) { return x * x; }

  // the wood beyond, melted into light. dots = 0 leaves the discs out
  vec3 wood(vec3 rd, float dots) {
    vec2 p = rd.xy / max(-rd.z, 0.32);
    vec2 s = uSunDir.xy / max(-uSunDir.z, 0.32);
    float sd = length(p - s);
    float n = dsNoise(p * 1.7 + 3.0) * 0.6 + dsNoise(p * 3.9 + 9.0) * 0.4;
    vec3 c = mix(uDark, uMid, smoothstep(-0.25, 0.4, p.y + 0.5 * (n - 0.5)));
    c = mix(c, uPale, smoothstep(0.35, 0.8, n + 0.55 * exp(-sd * 1.5) - 0.12) * smoothstep(-0.2, 0.3, p.y) * 0.75);
    // trunks, only a darker breath
    c *= 1.0 - 0.5 * smoothstep(0.62, 0.8, dsNoise(vec2(p.x * 3.1 + 0.25 * p.y, 4.0))) * smoothstep(-0.12, 0.05, p.y);
    if (dots > 0.0) for (int i = 0; i < 3; i++) {
      float k = i == 0 ? 4.6 : (i == 1 ? 8.0 : 13.0);
      vec2 q = p * k + float(i) * 13.7;
      vec2 id = floor(q);
      float h = dsHash12(id + 2.0);
      float h2 = dsHash12(id + 45.1);
      vec2 at = id + 0.5 + 0.2 * vec2(sin(h * 60.0), cos(h * 43.0));
      float d = length(q - at) / (0.2 + 0.24 * h2);
      vec2 wp = (at - float(i) * 13.7) / k;
      float where = smoothstep(-0.12, 0.16, wp.y) * (0.16 + 1.15 * exp(-length(wp - s) * 1.7));
      float disc = (1.0 - smoothstep(0.86, 1.0, d)) * (0.55 + 0.45 * smoothstep(0.2, 0.95, d));
      c += (h2 < 0.33 ? uSpot[0] : (h2 < 0.66 ? uSpot[1] : uSpot[2])) * disc * where * step(0.42, h) * dots * 0.55 * (0.8 + 0.2 * sin(uTime * 0.8 + h * 50.0));
    }
    c += uSun * (0.05 * exp(-sd * 2.6) + 0.12 * exp(-sd * sd * 26.0) + 0.55 * (1.0 - smoothstep(0.05, 0.1, sd)));
    return c;
  }
  // sun between leaves: slow patches of light
  float dapple(vec3 p) {
    vec2 q = p.xz - uSunDir.xz / max(uSunDir.y, 0.2) * p.y;
    float n = dsNoise(q * 0.085 + vec2(uTime * 0.012, 3.0)) * 0.64 + dsNoise(q * 0.24 + vec2(sin(uTime * 0.21) * 0.12, uTime * 0.01)) * 0.36;
    return 0.1 + 0.9 * smoothstep(0.42, 0.62, n);
  }
  vec3 far(vec3 c, vec3 to) {
    float d = length(to);
    if (d < 36.0) return max(c, 0.0);
    return mix(max(c, 0.0), wood(to / max(d, 1e-3), 0.0), 1.0 - exp(-max(d - 36.0, 0.0) * 0.009));
  }`;

export default {
  id: 'moss-garden',
  title: 'Moss Garden',
  subtitle: 'After the rain, on the road the snail takes',
  swatch: ['#2f6a14', '#d8f08a'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const name = rng.pick(['rain', 'gold', 'mist', 'russet']);
    const P = MOODS[name];
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = new THREE.Vector3(P.sunAt[0], P.sunAt[1], -1).normalize();
    atmo.set({ sunDir, sunColor: P.sun, fog: { density: 0 } });
    const focus = new THREE.Vector3(1, 6, 0);
    const lens = createLens({ scene, renderer, camera, focus, blur: 0.04, max: 0.019, dead: 0.13, taps: 34, peak: 3.5, calm: 3.5, before: (size) => {
      u.uPixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(size.y, 1);
    } });
    const { works, coarse } = lens;
    const crawl = Array.from({ length: 3 }, () => new THREE.Vector4(0, -50, 0, 1));
    const u = {
      uTime: atmo.uniforms.uTime, uSunDir: { value: sunDir }, uSun: { value: colour(P.sun) }, uSky: { value: colour(P.sky) }, uUnder: { value: colour(P.under) }, uDark: { value: colour(P.dark) },
      uMid: { value: colour(P.mid) }, uPale: { value: colour(P.pale) }, uSpot: { value: P.spot.map(colour) }, uPixel: { value: 0.002 }, uCrawl: { value: crawl },
      uMossA: { value: new THREE.Color(P.moss[0]) }, uMossB: { value: new THREE.Color(P.moss[1]) }, uMossC: { value: new THREE.Color(P.moss[2]) }, uBarkA: { value: new THREE.Color(P.bark[0]) }, uBarkB: { value: new THREE.Color(P.bark[1]) },
      uShellA: { value: new THREE.Color(P.shell[0]) }, uShellB: { value: new THREE.Color(P.shell[1]) },
    };
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader: NOISE_GLSL + AIR + vertexShader, fragmentShader: NOISE_GLSL + AIR + fragmentShader, ...extra });
    const put = (mesh, order = 0) => {
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      works.add(mesh);
      return mesh;
    };
    lens.setSky(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader('MossWood', /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 900.0, 1.0); }`, /* glsl */ `
      varying vec3 vDir;
      void main() { gl_FragColor = vec4(wood(normalize(vDir), 1.0), 1.0); }`, { side: THREE.BackSide, depthTest: false, depthWrite: false })));

    // ---- the lie of the land -----------------------------------------------------------------------------------------
    const ox = rng.range(0, 90);
    const n2 = (x, z) => noise.noise(x + ox, z + 7);
    const ground = (x, z) => {
      const hum = Math.abs(n2(x * 0.055, z * 0.06));
      let h = 2.6 * (1 - hum) - 1.6 + 0.5 * n2(x * 0.2, z * 0.2);
      h += 2.6 * smoothstep(9, 24, Math.abs(x + 1.5)) * smoothstep(-24, 4, z); // banks to either side
      h += 3.4 * smoothstep(-14, -46, z) * (0.5 + 0.5 * n2(x * 0.04, z * 0.03 + 9));
      return h;
    };
    // the fallen branch
    const LOG = 2.5;
    const logAt = (x) => [x, 1.15 + 0.75 * Math.sin(x * 0.085 + 0.9), -3.2 + 0.09 * x + 0.8 * Math.sin(x * 0.07)];
    const logR = (x) => LOG * (1 + 0.06 * Math.sin(x * 0.5 + 1) - 0.008 * x);
    const logTop = (x) => logAt(x)[1] + logR(x) * 0.99;
    const onLog = (x, z) => {
      const [, y, cz] = logAt(x);
      const d = (z - cz) / logR(x);
      return Math.abs(d) < 0.98 ? y + logR(x) * Math.sqrt(1 - d * d) : -99;
    };
    const topAt = (x, z) => Math.max(ground(x, z), onLog(x, z));

    // ---- moss ----------------------------------------------------------------------------------------------------------------
    const shootGeo = (leaves, fine) => {
      const pos = [], nor = [], how = [];
      const tri = (...q) => q.forEach(([p, n, s, t]) => {
        pos.push(...p);
        nor.push(...n);
        how.push(s, t);
      });
      for (let i = 0; i < leaves; i++) {
        const t = (i + 0.5) / leaves;
        const a = i * 2.39996;
        const y = 0.16 + 0.8 * t;
        const e = lerp(0.15, 1.15, t * t) + rng.range(-0.12, 0.12);
        const L = lerp(0.36, 0.26, t) * rng.range(0.85, 1.12);
        const w = fine ? 0.055 : 0.07;
        const d = [Math.cos(a), Math.sin(a)];
        const at = (s, k) => {
          const out = 0.012 + Math.cos(e) * L * s;
          const up = Math.sin(e) * L * s - 0.1 * L * s * s * 2 * (1 - t);
          return [d[0] * out - d[1] * k * w, y + up, d[1] * out + d[0] * k * w];
        };
        const N = [-d[0] * Math.sin(e), Math.cos(e), -d[1] * Math.sin(e)];
        const [b0, b1, m0, m1, tip] = [at(0, -0.6), at(0, 0.6), at(0.45, -1), at(0.45, 1), at(1, 0)];
        if (fine) tri([b0, N, 0, t], [b1, N, 0, t], [m1, N, 0.45, t], [b0, N, 0, t], [m1, N, 0.45, t], [m0, N, 0.45, t], [m0, N, 0.45, t], [m1, N, 0.45, t], [tip, N, 1, t]);
        else tri([at(0.1, -1.5), N, 0.2, t], [at(0.1, 1.5), N, 0.2, t], [tip, N, 1, t]);
      }
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aHow', new THREE.Float32BufferAttribute(how, 2));
      return g;
    };
    const mossMat = shader('MossShoot', /* glsl */ `
      attribute vec2 aHow;
      attribute vec4 aRoot;
      attribute vec4 aForm; // height, lean x, lean z, hue
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec4 vHow;
      void main() {
        float c = cos(aRoot.w), s = sin(aRoot.w);
        vec3 p = position;
        p.xz = mat2(c, s, -s, c) * p.xz;
        vec3 n = normal;
        n.xz = mat2(c, s, -s, c) * n.xz;
        float y = p.y;
        p *= aForm.x * vec3(1.25, 1.0, 1.25);
        vec2 lean = aForm.yz + 0.035 * vec2(sin(uTime * 0.7 + aRoot.x * 0.2), sin(uTime * 0.6 + aRoot.z * 0.2 + aRoot.x));
        p.xz += lean * y * y * aForm.x;
        vec3 w = aRoot.xyz + p;
        vWorld = w;
        vN = n;
        vHow = vec4(aHow, aForm.w, y);
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`, /* glsl */ `
      uniform vec3 uMossA;
      uniform vec3 uMossB;
      uniform vec3 uMossC;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec4 vHow;
      void main() {
        vec3 to = vWorld - cameraPosition;
        vec3 rd = to / max(length(to), 1e-3);
        vec3 N = vN / max(length(vN), 1e-4);
        if (dot(N, rd) > 0.0) N = -N;
        float open = smoothstep(0.25, 1.05, vHow.w);
        vec3 b = mix(uMossA, uMossB, smoothstep(0.1, 0.75, vHow.w * 0.75 + vHow.x * 0.35 + vHow.z * 0.25 - 0.12));
        b = mix(b, uMossC, smoothstep(0.62, 1.1, vHow.y * 0.8 + vHow.x * 0.35 + (vHow.z - 0.5) * 0.4));
        float sun = dapple(vWorld);
        float into = max(dot(rd, uSunDir), 0.0);
        float d = dot(N, uSunDir);
        vec3 c = b * (mix(uUnder, uSky, N.y * 0.5 + 0.5) * (0.1 + 0.72 * open) + uSun * sun * open * open * (0.3 * max(d, 0.0) + max(-d, 0.0) * 0.36 + 0.06 + 0.2 * into * into));
        vec3 R = reflect(rd, N);
        c += (uSky * 0.05 * smoothstep(-0.1, 0.8, R.y) + uSun * sun * 0.5 * pow(max(dot(R, uSunDir), 0.0), 24.0)) * open;
        gl_FragColor = vec4(far(c, to), 1.0);
      }`, { side: THREE.DoubleSide });
    const tips = [];
    const grow = (geo, spots) => {
      const n = spots.length;
      spots.sort((a, b) => b.z - a.z); // nearest first: what they hide need not be worked out
      const [root, form] = [new Float32Array(n * 4), new Float32Array(n * 4)];
      spots.forEach((s, i) => {
        root.set([s.x, s.y, s.z, s.a], i * 4);
        form.set([s.h, s.lx, s.lz, s.hue], i * 4);
      });
      geo.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
      geo.setAttribute('aForm', new THREE.InstancedBufferAttribute(form, 4));
      geo.instanceCount = n;
      put(new THREE.Mesh(geo, mossMat), -2);
    };
    const shoot = (x, z, y, h) => ({ x, y: y - 0.12 * h, z, a: rng.range(0, TAU), h, lx: rng.range(-0.22, 0.22), lz: rng.range(-0.12, 0.2), hue: clamp(0.5 + 0.7 * n2(x * 0.12 + 40, z * 0.12) + rng.range(-0.2, 0.2), 0, 1) });
    {
      const close = [], away = [];
      const nClose = coarse ? 900 : 1700, nAway = coarse ? 2000 : 3800;
      for (let i = 0; i < nClose; i++) {
        // in front of the branch, thickest where the lens is sharp
        const z = 9.5 - 12 * Math.pow(rng.next(), 0.8);
        const x = rng.range(-1, 1) * (13 - (z - 4) * 0.55);
        if (z < logAt(x)[2] + 2.0) continue;
        const near = smoothstep(4, 10, z);
        const h = rng.range(1.6, 3.0) * (1 - 0.35 * near) * (0.75 + 0.5 * (n2(x * 0.15, z * 0.15) * 0.5 + 0.5));
        const s = shoot(x, z, ground(x, z), h);
        close.push(s);
        tips.push(s);
      }
      for (let i = 0; i < nAway; i++) {
        const z = -5.5 - 44 * Math.pow(rng.next(), 1.5);
        const x = rng.range(-1, 1) * (19 - z * 0.72);
        if (onLog(x, z) > -50) continue;
        away.push(shoot(x, z, ground(x, z), rng.range(1.8, 3.4)));
      }
      // cushions on the branch itself, clear of the snail's road along the top
      for (let i = 0; i < (coarse ? 420 : 900); i++) {
        const x = rng.range(-24, 24);
        const f = rng.range(-0.95, 0.95);
        const patch = n2(x * 0.16 + 70, f * 1.3);
        if (patch < 0.05 || (Math.abs(f) < 0.72 && f > -0.62)) continue;
        const [, , cz] = logAt(x);
        const z = cz + f * logR(x);
        close.push(shoot(x, z, onLog(x, z), rng.range(0.6, 1.15) * (0.7 + patch)));
      }
      // the bank right under the eye, for tall screens
      for (let i = 0; i < (coarse ? 260 : 380); i++) {
        const z = rng.range(9, 17), x = rng.range(-9, 11);
        away.push(shoot(x, z, ground(x, z), rng.range(1.5, 2.4)));
      }
      grow(shootGeo(18, true), close);
      grow(shootGeo(11, false), away);
    }

    // ---- everything solid shares one material -----------------------------------------------------------------------------------------
    const K = { ground: 0, bark: 1, skin: 2, shell: 3, cap: 4, gill: 5, stem: 6, wire: 7, pod: 8, fern: 9, eye: 10 };
    const SOLID_VS = /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec3 p = position;
        #ifdef SNAIL
          // horns feel about; the foot runs with small waves
          float h = aInfo.w;
          p.x += h * h * (0.5 * sin(uTime * 0.55 + sign(p.z) * 1.1) + 0.12 * sin(uTime * 1.9 + p.z));
          p.z += h * h * sign(p.z) * (0.28 * sin(uTime * 0.43 + sign(p.z)) + 0.1);
          p.y -= h * h * 0.3 * (0.5 + 0.5 * sin(uTime * 0.35 + sign(p.z) * 2.0));
          p.y += 0.03 * sin(p.x * 3.0 - uTime * 1.6) * step(aInfo.x, 2.5) * smoothstep(1.0, 0.2, p.y);
        #else
          // wires, stalks and ferns nod: aInfo.w is how freely
          p.xz += aInfo.w * vec2(sin(uTime * 0.8 + p.x * 0.35 + p.z * 0.5) + 0.4 * sin(uTime * 2.1 + p.x), 0.6 * sin(uTime * 0.63 + p.x * 0.4));
        #endif
        vLocal = position;
        vColor = color;
        vInfo = aInfo;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vN = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`;
    const SOLID_FS = /* glsl */ `
      uniform vec3 uMossA;
      uniform vec3 uMossB;
      uniform vec3 uMossC;
      uniform vec3 uBarkA;
      uniform vec3 uBarkB;
      uniform vec3 uShellA;
      uniform vec3 uShellB;
      uniform vec4 uCrawl[3];
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec3 to = vWorld - cameraPosition;
        float dist = max(length(to), 1e-3);
        vec3 rd = to / dist;
        vec3 N = vN / max(length(vN), 1e-4);
        if (dot(N, rd) > 0.0) N = -N;
        float kind = floor(vInfo.x + 0.5);
        float gloss = 0.2, power = 30.0, thin = 0.0, sheen = 0.3;
        float shade = 1.0;
        vec3 b = vColor;
        if (kind < 0.5) {
          // under the moss: wet earth and old leaves
          float n = dsNoise(vWorld.xz * 1.7) * 0.6 + dsNoise(vWorld.xz * 5.0) * 0.4;
          b = mix(uBarkA * 0.6, uMossA * 1.2, smoothstep(0.3, 0.7, n));
          b = mix(b, uMossB, 0.5 * smoothstep(0.5, 0.9, dsNoise(vWorld.xz * 3.0)));
          shade = 0.5;
        } else if (kind < 1.5) {
          // bark in long cracked plates, with a film of green
          vec2 q = vec2(vWorld.x * 0.55, vInfo.y * 7.0);
          q.y += 0.7 * dsNoise(vec2(vWorld.x * 0.5, vInfo.y * 3.0));
          float a = dsNoise(q * vec2(0.8, 1.6));
          float crack = smoothstep(0.02, 0.2, abs(a - 0.5)) * smoothstep(0.02, 0.16, abs(dsNoise(q * vec2(0.45, 2.6) + 9.0) - 0.52));
          float fine = dsNoise(q * vec2(5.0, 9.0)) * 0.6 + dsNoise(q * vec2(13.0, 21.0)) * 0.4;
          b = mix(uBarkA * 0.55, uBarkB * 1.5, clamp(crack * (0.45 + 0.75 * fine), 0.0, 1.0));
          float green = smoothstep(0.46, 0.7, dsNoise(vWorld.xz * 0.35 + 3.0) * 0.7 + dsNoise(vWorld.xz * 1.9) * 0.3 + 0.1 * N.y);
          b = mix(b, mix(uMossA, uMossB, fine) * (0.6 + 0.6 * crack), green * 0.72);
          float lichen = smoothstep(0.7, 0.74, dsNoise(vWorld.xz * vec2(0.7, 1.1) + 21.0) * 0.8 + 0.2 * fine);
          b = mix(b, vec3(0.62, 0.7, 0.55) * (0.7 + 0.4 * fine), lichen * 0.7 * crack);
          N = normalize(N + vec3(0.5 * (fine - 0.5), 0.0, 0.7 * (a - 0.5)));
          gloss = 0.1 + 0.3 * smoothstep(0.6, 0.8, dsNoise(vWorld.xz * 0.9));
          thin = 0.12;
          for (int i = 0; i < 3; i++) {
            vec3 o = (vWorld - uCrawl[i].xyz) / max(uCrawl[i].w, 0.1);
            shade *= 1.0 - 0.72 * exp(-sq(max(abs(o.x) - 3.2, 0.0)) * 1.4) * smoothstep(1.6, 0.5, abs(o.z));
            // the silver road behind it
            float road = smoothstep(0.75, 0.55, abs(o.z)) * step(o.x, -2.0) * smoothstep(-16.0, -4.0, o.x);
            gloss += road * 0.9;
            power = mix(power, 90.0, road);
          }
        } else if (kind < 2.5) {
          // skin: small wet pebbles with darker seams
          vec2 q = vec2(vLocal.x * 4.6 + 0.8 * vLocal.y, vInfo.y * 19.0);
          vec2 id = floor(q);
          float cell = 4.0;
          vec2 off = vec2(0.0);
          for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            vec2 g = id + vec2(float(i), float(j));
            vec2 o = q - g - 0.5 - 0.3 * vec2(sin(dsHash12(g) * 40.0), cos(dsHash12(g + 7.0) * 40.0));
            float l = dot(o, o);
            if (l < cell) { cell = l; off = o; }
          }
          float peb = 1.0 - smoothstep(0.12, 0.5, cell);
          float finely = 1.0 - smoothstep(0.02, 0.09, uPixel * dist);
          float back = smoothstep(1.1, 2.0, vLocal.y) * step(vInfo.w, 0.01);
          b = vColor * mix(1.0, mix(0.7, 1.1, peb), finely);
          b *= mix(vec3(1.0), vec3(0.62, 0.52, 0.46), 0.7 * back);
          vec3 Tx = normalize(vec3(1.0, 0.0, 0.0) - N * N.x + vec3(1e-4));
          N = normalize(N + (Tx * off.x + cross(N, Tx) * off.y) * 0.55 * finely * step(vInfo.w, 0.01));
          gloss = 0.8;
          power = 46.0;
          thin = 0.9;
        } else if (kind < 3.5) {
          // shell: growth lines across, bands along; y round the tube, z along the coil
          float along = vInfo.z, round_ = vInfo.y;
          float growth = 0.5 + 0.5 * sin(along * 260.0 + 3.0 * dsNoise(vec2(along * 30.0, 2.0)));
          float coarse_ = dsNoise(vec2(along * 46.0, 5.0));
          b = mix(uShellA, uShellA * vec3(0.86, 0.68, 0.48), 0.6 * coarse_ + 0.2 * growth);
          float wob = 0.012 * sin(along * 90.0);
          float bands = 0.0;
          bands = max(bands, smoothstep(0.045, 0.028, abs(round_ - 0.17 + wob)));
          bands = max(bands, smoothstep(0.075, 0.05, abs(round_ - 0.36 + wob)));
          bands = max(bands, smoothstep(0.028, 0.014, abs(round_ - 0.52 + wob)));
          bands = max(bands, smoothstep(0.05, 0.03, abs(round_ - 0.72 + wob)));
          b = mix(b, uShellB * (0.7 + 0.5 * coarse_), bands * (0.78 + 0.22 * growth));
          b *= mix(1.0, 0.8 + 0.28 * growth, 0.7);
          N = normalize(N + 0.05 * cos(along * 260.0 + 3.0 * dsNoise(vec2(along * 30.0, 2.0))) * vec3(vLocal.y - 3.05, -vLocal.x, 0.0) * 0.4);
          gloss = 1.0;
          power = 110.0;
          thin = 0.28;
          shade = vColor.x;
        } else if (kind < 4.5) {
          // bonnet cap: thin enough to show its gills through
          float g = 0.5 + 0.5 * cos(vInfo.y * 6.28318 * 30.0);
          b = vColor * mix(1.0, 0.72 + 0.34 * g, smoothstep(0.12, 0.8, vInfo.z));
          gloss = 0.9;
          power = 70.0;
          thin = 1.0;
        } else if (kind < 5.5) {
          float g = abs(fract(vInfo.y * 30.0) - 0.5) * 2.0;
          b = vColor * (0.4 + 0.75 * g);
          thin = 1.2;
          gloss = 0.0;
        } else if (kind < 6.5) {
          b = vColor * (0.82 + 0.3 * dsNoise(vec2(vInfo.y * 24.0, vWorld.y * 0.7)));
          thin = 0.9;
          gloss = 0.4;
        } else if (kind < 7.5) {
          thin = 0.5;
          gloss = 0.7;
        } else if (kind < 8.5) {
          b = vColor * (0.8 + 0.3 * abs(sin(vInfo.y * 31.4)));
          gloss = 0.9;
          power = 50.0;
          thin = 0.6;
        } else if (kind < 9.5) {
          b = vColor * (0.7 + 0.5 * dsNoise3(vWorld * 5.0));
          thin = 0.8;
          gloss = 0.3;
        } else {
          gloss = 2.0;
          power = 90.0;
        }
        float sun = dapple(vWorld) * shade;
        float d = dot(N, uSunDir);
        float into = max(dot(rd, uSunDir), 0.0);
        float nv = clamp(-dot(N, rd), 0.0, 1.0);
        // near the ground less of the sky gets in
        float low = smoothstep(-2.5, 3.5, vWorld.y - 0.0);
        vec3 amb = mix(uUnder, uSky, N.y * 0.5 + 0.5) * (0.35 + 0.65 * low) * (0.4 + 0.6 * shade);
        amb += (uSky * 0.42 + uSun * 0.05) * max(dot(N, vec3(0.34, 0.42, 0.84)), 0.0) * shade;
        vec3 c = b * (amb + uSun * sun * (max(d, 0.0) * 0.72 + thin * (0.3 * max(-d, 0.0) + 0.14) * (0.45 + 0.55 * into)));
        c += b * thin * uSun * sun * 0.34 * pow(1.0 - nv, 2.0) * into;
        vec3 R = reflect(rd, N);
        vec3 seen = gloss < 0.05 || (nv > 0.45 && gloss < 0.35) ? uMid : wood(R.z > -0.05 ? normalize(vec3(R.xy, -0.35)) : R, 0.0) * (0.4 + 0.6 * smoothstep(-0.3, 0.5, R.y));
        c += seen * gloss * (0.045 + 0.5 * pow(1.0 - nv, 4.0)) * (0.5 + 0.5 * shade);
        c += uSun * sun * gloss * 0.55 * pow(max(dot(R, uSunDir), 0.0), power);
        // a bright window of sky in anything wet
        c += uSky * gloss * 0.5 * smoothstep(0.86, 0.97, dot(R, normalize(vec3(-0.3, 0.85, 0.42))));
        gl_FragColor = vec4(far(c, to), 1.0);
      }`;
    const solid = shader('MossSolid', SOLID_VS, SOLID_FS, { side: THREE.DoubleSide });
    const beads = []; // x, y, z, radius, how freely it nods, stretch

    // ground and branch
    {
      const g = new THREE.PlaneGeometry(130, 80, 64, 44).rotateX(-Math.PI / 2).translate(0, 0, -26);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, ground(p.getX(i), p.getZ(i)));
      g.computeVertexNormals();
      const m = mesher();
      m.add(g, [1, 1, 1], [K.ground]);
      const nu = 72, nv = 22;
      const at = (i, j) => {
        const x = lerp(-42, 42, i / nu);
        const a = (j / nv) * TAU;
        const [, y, z] = logAt(x);
        const r = logR(x) * (1 + 0.035 * Math.sin(a * 5 + x * 0.4) + 0.05 * n2(x * 0.3, a * 1.5));
        return [x, y + Math.cos(a) * r, z + Math.sin(a) * r, 0, Math.cos(a), Math.sin(a), [1, 1, 1], [K.bark, j / nv, 0, 0]];
      };
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        for (const k of [0, 1, 2, 0, 2, 3]) m.put(...q[k]);
      }

      // ---- spore capsules on their wires, like lamps along a street
      const wire = lin(P.wire);
      const pods = [];
      const clump = (cx, cz, n, spread, tall) => {
        for (let i = 0; i < n; i++) {
          const x = cx + rng.range(-1, 1) * spread, z = cz + rng.range(-1, 1) * spread * 0.6;
          if (onLog(x, z) > -50) continue;
          pods.push([x, z, tall * rng.range(0.75, 1.2)]);
        }
      };
      clump(-9.5, 3.2, 9, 3, 7.4);
      clump(9.6, 2.6, 10, 3.4, 6.2);
      clump(1.5, 4.6, 5, 3, 4.6);
      clump(-15, -1.5, 8, 3, 8.6);
      for (let i = 0; i < 10; i++) clump(rng.range(-30, 30), rng.range(-9, -34), 6, 3.6, rng.range(6, 10));
      pods.forEach(([x, z, h], i) => {
        const y0 = ground(x, z) + 0.4;
        const a = rng.range(-0.7, 0.7) + (rng.next() < 0.5 ? 0 : Math.PI);
        const bend = rng.range(0.4, 1.1);
        const pts = [];
        for (let k = 0; k <= 9; k++) {
          const s = k / 9;
          const hook = Math.pow(Math.max(0, (s - 0.72) / 0.28), 1.6);
          pts.push([x + Math.cos(a) * (bend * s * s + hook * 0.75), y0 + h * (s - 0.0) - hook * h * 0.055 - hook * 0.35, z + Math.sin(a) * (bend * s * s + hook * 0.75)]);
        }
        const free = (s) => 0.16 * s * s;
        const k = rng.range(0.8, 1.15);
        m.tube(pts, (s) => 0.062 - 0.018 * s, (s) => [wire[0] * k * (0.7 + 0.5 * s), wire[1] * k * (0.6 + 0.9 * s), wire[2] * k], (s) => [K.wire, 0, 0, free(s)], 5);
        // the capsule hangs its head: an urn with a paler lid and a small beak
        const e = new THREE.Vector3(...pts[9]);
        const d = e.clone().sub(new THREE.Vector3(...pts[8])).normalize().add(new THREE.Vector3(0, -0.75, 0)).normalize();
        const size = rng.range(0.85, 1.15);
        const [ca, cb] = [lin(P.pod[0]), lin(P.pod[1])];
        const ripe = rng.next();
        const M = new THREE.Matrix4().compose(e, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d), new THREE.Vector3(size, size, size));
        m.matrix(M);
        m.add(new THREE.LatheGeometry([[0.05, -0.05], [0.13, 0.08], [0.27, 0.4], [0.33, 0.75], [0.3, 1.08], [0.24, 1.2], [0.27, 1.22], [0.24, 1.34], [0.1, 1.46], [0.03, 1.66], [0.001, 1.7]].map(([r, q]) => new THREE.Vector2(r, q)), i < 26 ? 12 : 5),
          (px, py) => (py > 1.2 ? mix3(ca, cb, 0.8) : mix3(ca, cb, ripe * 0.7 + 0.25 * (1 - py))), (px, py, pz) => [K.pod, Math.atan2(pz, px) / TAU, py, 0.16]);
        m.at();
        if (rng.next() < 0.7) {
          const t = e.clone().addScaledVector(d, 1.55 * size);
          const r = rng.range(0.24, 0.42);
          beads.push([t.x, t.y - r * 0.75, t.z, r, 0.16, 1.12]);
        }
      });

      // ---- bonnets on the branch
      const [capA, capB] = [lin(P.cap[0]), lin(P.cap[1])];
      const bonnet = (x, f, h, R, lx, open) => {
        const [, , cz] = logAt(x);
        const z = cz + f * logR(x);
        const y = onLog(x, z) - 0.15;
        const top = [x + lx, y + h, z + 0.35];
        const pts = [0, 0.2, 0.4, 0.6, 0.8, 1].map((s) => [x + lx * s * s, y + h * s, z + 0.35 * s * s + 0.12 * Math.sin(s * 5)]);
        m.tube(pts, (s) => R * (0.14 - 0.045 * s), (s) => mix3(capB, [0.95, 0.9, 0.8], 0.25 + 0.6 * s), (s) => [K.stem, s, 0, 0.05 * s * s], 9);
        const tilt = Math.atan2(-lx * 1.2, h);
        m.at(...top, 0.16, 0, tilt, R);
        const seg = R > 1.3 ? 60 : 30;
        const prof = Array.from({ length: 14 }, (_, i) => {
          const s = i / 13;
          const r = Math.pow(Math.sin((s * Math.PI) / 2), lerp(0.75, 0.95, open)) ;
          return [r, 0.95 - lerp(1.15, 0.72, open) * Math.pow(s, lerp(1.9, 2.4, open)) + (s > 0.95 ? 0.03 * open : 0)];
        });
        const pleat = (a, s) => 1 + 0.03 * smoothstep(0.35, 1, s) * Math.cos(a * 30);
        const pt = (i, j, inner) => {
          const [r, py] = prof[i];
          const a = (j / seg) * TAU;
          const s = i / 13;
          const q = r * pleat(a, s) * (inner ? 0.965 : 1);
          return [Math.cos(a) * q, py - (inner ? 0.05 + 0.2 * (1 - s) : 0), Math.sin(a) * q];
        };
        for (const inner of [false, true]) for (let i = 0; i < 13; i++) for (let j = 0; j < seg; j++) {
          const q = [[i, j], [i, j + 1], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i + 1, j]];
          for (const [a, b] of q) {
            const p0 = pt(a, b, inner);
            const [r0, y0] = prof[Math.max(a - 1, 0)], [r1, y1] = prof[Math.min(a + 1, 13)];
            const l = Math.hypot(r1 - r0, y1 - y0) || 1;
            const an = (b / seg) * TAU;
            const s = a / 13;
            const c = inner ? mix3(capA, [1, 0.96, 0.88], 0.4) : mix3(capB, capA, smoothstep(0.05, 0.9, s));
            m.put(...p0, (Math.cos(an) * -(y1 - y0)) / l, (r1 - r0) / l, (Math.sin(an) * -(y1 - y0)) / l, c, [inner ? K.gill : K.cap, b / seg, s, 0.05]);
          }
        }
        m.at();
        for (let i = 0; i < 9; i++) if (rng.next() < 0.5) {
          const a = rng.range(0, TAU);
          const rr = rng.range(0.05, 0.13);
          beads.push([top[0] + Math.cos(a) * R * 1.0 + 0.1 * R * Math.sin(tilt), top[1] + R * (prof[13][1]) - rr * 0.6 - Math.cos(a) * Math.sin(-tilt) * R, top[2] + Math.sin(a) * R * 1.0, rr * 1.2, 0.05, 1.1]);
        }
      };
      bonnet(-9.6, 0.1, 6.2, 2.0, -0.7, 0.35);
      bonnet(-7.4, 0.34, 4.3, 1.45, 0.9, 0.2);
      bonnet(-12.2, 0.2, 4.6, 1.6, -1.3, 0.55);
      bonnet(-10.9, 0.6, 2.6, 0.95, 0.2, 0.1);
      bonnet(12.6, -0.45, 3.4, 1.15, 0.5, 0.3);
      bonnet(13.9, -0.3, 2.4, 0.85, 0.5, 0.15);

      // ---- ferns uncurling
      const fern = lin(P.moss[1], 0.9);
      const fuzz = lin(P.bark[1], 1.2);
      const fiddle = (x, z, h, turns, size, way) => {
        const y0 = ground(x, z) - 0.3;
        const pts = [], marks = [];
        const stemN = 12, curlN = 46;
        for (let i = 0; i < stemN; i++) {
          const s = i / stemN;
          pts.push([x + way * 1.1 * Math.sin(s * 1.5) * 0.9, y0 + h * s, z + 0.3 * Math.sin(s * 3)]);
        }
        const cx = x + way * (0.99 + size), cy = y0 + h; // the curl turns about this point
        for (let i = 0; i <= curlN; i++) {
          const s = i / curlN;
          const a = Math.PI - s * turns * TAU;
          const r = size * Math.exp(-1.95 * s * (turns / 1.7));
          pts.push([cx + way * (Math.cos(a) * r) - way * 0.0, cy + Math.sin(a) * r, z + 0.25 * s]);
          marks.push([a, r, s]);
        }
        const rad = (s) => size * 0.17 * (1.15 - 0.95 * Math.pow(s, 0.9)) + 0.03;
        m.tube(pts, rad, (s) => mix3(mix3(fuzz, fern, 0.45 + 0.4 * s), lin(P.moss[2]), 0.35 * s), (s) => [K.fern, s, 0, 0.1 * s * s], 9);
        // folded leaflets along the outside of the curl
        marks.forEach(([a, r, s], i) => {
          if (i < 3) return;
          for (const side of [-1, 1]) {
            const q = size * 0.2 * (1.1 - 0.85 * s);
            m.ball(cx + way * Math.cos(a) * (r + q * 0.55), cy + Math.sin(a) * (r + q * 0.55), z + 0.25 * s + side * q * 0.95, q * 0.66, q * 0.66, q * 0.8, mix3(fern, lin(P.moss[2]), 0.25 + 0.4 * ((i * 7) % 10) / 10), [K.fern, 0, 0, 0.1], z < -8 ? 5 : 7);
          }
        });
        // brown scales up the stem
        for (let i = 0; i < 26; i++) {
          const s = rng.range(0.1, 0.95);
          const k = Math.min(Math.floor(s * stemN), stemN - 1);
          const p = pts[k];
          const a = rng.range(0, TAU);
          const r0 = rad((k / pts.length) || 0);
          m.tube([[p[0] + Math.cos(a) * r0 * 0.8, p[1], p[2] + Math.sin(a) * r0 * 0.8], [p[0] + Math.cos(a) * (r0 + 0.32), p[1] + 0.42, p[2] + Math.sin(a) * (r0 + 0.32)]], (q) => 0.05 * (1 - q) + 0.004, fuzz, [K.fern, 0, 0, 0.1 * (k / pts.length) ** 2], 3);
        }
      };
      fiddle(11.4, -7.4, 9.6, 1.75, 1.9, -1);
      fiddle(15.2, -8.6, 7.2, 1.6, 1.5, 1);
      fiddle(8.2, -10.5, 6.4, 1.6, 1.25, 1);
      fiddle(-17.5, -9.5, 9.4, 1.7, 1.7, 1);
      put(new THREE.Mesh(m.geometry(), solid));
    }

    // broad ferns further back
    {
      const light = { sunDir, sun: lin(P.sun[0], P.sun[1] * 0.75), sky: lin(P.sky[0], P.sky[1]), ground: lin(P.under[0], P.under[1]) };
      const g = frondPlant({ rng, light, dark: lin(P.moss[0], 0.8), leaf: lin(P.moss[1], 0.95), fronds: 11, rings: 2, width: 0.2, arch: 1.35, steps: 5, translucency: 0.7 });
      const mat = foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 11, glow: lin(P.sun[0], 0.8) });
      const spots = [[-17, -22, 17], [20, -20, 16], [-32, -31, 22], [33, -34, 24], [5, -40, 17]].map(([x, z, k]) => ({ x, z, k, yaw: rng.range(-0.5, 0.5) }));
      put(plant(g, mat, spots, ground, { rng }));
    }

    // ---- the snail -----------------------------------------------------------------------------------------------------------
    // built facing +x with its foot at y = 0
    const snailGeo = (() => {
      const m = mesher();
      const skin = lin(P.skin);
      const pale = mix3(skin, [0.9, 0.82, 0.66], 0.35);
      // body: sections from the tail to the lip
      const wide = (s) => 1.25 * Math.pow(Math.sin(Math.PI * clamp(0.04 + s * 0.86, 0, 1)), 0.6) * (1 - 0.18 * s);
      const X = (s) => lerp(-5.6, 5.0, s);
      const lift = (s) => 1.15 * smoothstep(0.76, 1, s); // the head is held up
      const high = (s) => 0.24 + 1.15 * smoothstep(0, 0.42, s) + 0.28 * smoothstep(0.5, 0.86, s) - 0.35 * smoothstep(0.9, 1, s);
      const nu = 44, nv = 20;
      const pt = (i, j) => {
        const s = i / nu, v = j / nv;
        const cap = s > 0.93 ? Math.sqrt(Math.max(1 - ((s - 0.93) / 0.07) ** 2, 0)) : 1;
        const a = v * TAU;
        const [w, h] = [wide(s) * cap, high(s) * cap];
        const skirt = Math.max(0, -Math.sin(a)); // the foot spreads flat on the ground
        return [X(s), lift(s) + (Math.sin(a) > 0 ? Math.sin(a) * h : Math.sin(a) * 0.16 * (1 - lift(s) * 0.0)) + 0.16 + (1 - cap) * h * 0.4, Math.cos(a) * w * (1 + 0.16 * (1 - Math.abs(Math.sin(a))) * (1 - lift(s) * 0.7)) * (1 - 0.0 * skirt)];
      };
      const A = new THREE.Vector3(), B = new THREE.Vector3(), O = new THREE.Vector3();
      const vert = (i, j) => {
        O.set(...pt(i, j));
        A.set(...pt(Math.min(i + 1, nu), j)).sub(B.set(...pt(Math.max(i - 1, 0), j)));
        const C = new THREE.Vector3(...pt(i, j + 1)).sub(B.set(...pt(i, j - 1)));
        A.cross(C);
        if (A.lengthSq() < 1e-9) A.set(1, 0, 0);
        A.normalize();
        const up = Math.sin((j / nv) * TAU);
        const c = mix3(pale, skin, smoothstep(-0.1, 0.5, up));
        return [O.x, O.y, O.z, A.x, A.y, A.z, c, [K.skin, (j / nv) * 1.4, 0, 0]];
      };
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const q = [vert(i, j), vert(i + 1, j), vert(i + 1, j + 1), vert(i, j + 1)];
        for (const k of [0, 1, 2, 0, 2, 3]) m.put(...q[k]);
      }
      for (const s of [-1, 1]) {
        // eyes on long horns, feelers below
        const root = [4.35, 2.35, s * 0.36];
        m.tube([0, 0.2, 0.4, 0.6, 0.8, 1].map((q) => [root[0] + 1.25 * q + 0.2 * q * q, root[1] + 2.1 * q, root[2] + s * 0.62 * q]), (q) => 0.17 - 0.085 * q + (q > 0.95 ? 0.03 : 0), (q) => mix3(skin, pale, q), (q) => [K.skin, q, 0, q], 9);
        m.ball(root[0] + 1.47, root[1] + 2.14, root[2] + s * 0.63, 0.15, 0.15, 0.15, pale, [K.skin, 0, 0, 1], 10);
        m.ball(root[0] + 1.53, root[1] + 2.18, root[2] + s * 0.66, 0.095, 0.095, 0.095, [0.01, 0.008, 0.008], [K.eye, 0, 0, 1], 8);
        m.tube([[4.7, 1.45, s * 0.3], [5.15, 1.35, s * 0.42], [5.5, 1.12, s * 0.5]], (q) => 0.12 - 0.04 * q, pale, (q) => [K.skin, q, 0, q * 0.35], 7);
      }
      // shell: a tube that grows as it winds, right-handed, its point towards the eye
      const turns = 4.2, grow = 2.05;
      const T = turns * TAU;
      const b = Math.log(grow) / TAU;
      const su = 120, sv = 18;
      const C0 = [-0.75, 3.05, 0.1], end = -1.52; // the mouth is out of sight, down in the body
      const sh = (i, j) => {
        const th = (i / su) * T;
        const k = Math.exp(b * (th - T));
        const ph = end + (T - th);
        const v = (j / sv) * TAU;
        const tuck = 1 - 0.62 * smoothstep(0.9, 1, i / su); // it curls under and into the body
        const rc = 1.72 * k, rt = 1.4 * k * tuck;
        const r = rc + Math.cos(v) * rt * 0.98;
        const z = 1.95 * (1 - k) + Math.sin(v) * rt * 1.04 - 0.15;
        return [C0[0] + Math.cos(ph) * r, C0[1] + Math.sin(ph) * r, C0[2] + z];
      };
      const shellAt = (i, j) => {
        O.set(...sh(i, j));
        A.set(...sh(Math.min(i + 1, su), j)).sub(B.set(...sh(Math.max(i - 1, 0), j)));
        const C = new THREE.Vector3(...sh(i, j + 1)).sub(B.set(...sh(i, j - 1)));
        A.cross(C);
        if (A.lengthSq() < 1e-14) A.set(0, 0, 1);
        A.normalize();
        // the groove between one whorl and the next is in shade
        const v = (j / sv) * TAU;
        const groove = smoothstep(0.25, -0.75, Math.cos(v)) * 0.55 + smoothstep(0.55, 1.0, Math.cos(v)) * (i / su < 1 - 1 / turns ? 0.42 : 0.05);
        const c = 1 - groove;
        const w = (((j / sv + 0.0) % 1) + 1) % 1; // 0 at the outer edge, 0.25 facing the eye
        return [O.x, O.y, O.z, A.x, A.y, A.z, [c, c, c], [K.shell, w > 0.5 ? 1 - w : w, i / su, 0]];
      };
      for (let i = 0; i < su; i++) for (let j = 0; j < sv; j++) {
        const q = [shellAt(i, j), shellAt(i + 1, j), shellAt(i + 1, j + 1), shellAt(i, j + 1)];
        for (const k of [0, 1, 2, 0, 2, 3]) m.put(...q[k]);
      }
      return m.geometry();
    })();
    const snailMat = shader('MossSnail', SOLID_VS, SOLID_FS, { side: THREE.DoubleSide, defines: { SNAIL: 1 } });
    const snails = [[1, 1], [0.62, 1.22], [0.84, 0.92]].map(([size, k]) => {
      const mesh = put(new THREE.Mesh(snailGeo, snailMat));
      mesh.userData = { size, k };
      return mesh;
    });
    const ROAD = 78;
    addUpdater((t) => {
      snails.forEach((s, i) => {
        let x = (t * 0.12 + 40.3 - i * (ROAD / 3)) % ROAD;
        if (x < 0) x += ROAD;
        x -= ROAD / 2;
        const { size } = s.userData;
        const y = logTop(x);
        const slope = (logTop(x + 2) - logTop(x - 2)) / 4;
        const turn = (logAt(x + 2)[2] - logAt(x - 2)[2]) / 4;
        const z = logAt(x)[2] + 0.35;
        s.position.set(x, y - 0.12, z);
        s.rotation.set(0.1, -Math.atan(turn), Math.atan(slope), 'YXZ');
        // stretching and drawing up as it goes
        s.scale.set(size * (1 + 0.025 * Math.sin(t * 0.8 + i)), size * (1 - 0.012 * Math.sin(t * 0.8 + i)), size);
        crawl[i].set(x, y, z, size);
      });
    });

    // ---- water, on everything -----------------------------------------------------------------------------------------------------------
    {
      const some = (n, list) => Array.from({ length: n }, () => rng.pick(list));
      for (const s of some(coarse ? 150 : 330, tips)) {
        const f = rng.range(0.62, 1.02);
        const a = rng.range(0, TAU);
        const o = 0.26 * s.h * (1.1 - f);
        beads.push([s.x + s.lx * f * f * s.h + Math.cos(a) * o, s.y + s.h * f, s.z + s.lz * f * f * s.h + Math.sin(a) * o, 0.07 + 0.2 * Math.pow(rng.next(), 2.6), 0, 1]);
      }
      for (let i = 0; i < 60; i++) {
        const x = rng.range(-16, 16), f = rng.range(0.35, 0.95);
        const z = logAt(x)[2] + f * logR(x);
        beads.push([x, onLog(x, z) + 0.02, z, rng.range(0.06, 0.2), 0, 0.9]);
      }
      const n = beads.length;
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(beads.flatMap((q) => q.slice(0, 4))), 4));
      g.setAttribute('aHow', new THREE.InstancedBufferAttribute(new Float32Array(beads.flatMap((q) => [q[4], q[5]])), 2));
      g.instanceCount = n;
      put(new THREE.Mesh(g, shader('MossBead', /* glsl */ `
        attribute vec4 aAt;
        attribute vec2 aHow;
        varying vec2 vQ;
        varying vec3 vWorld;
        void main() {
          vec3 w = aAt.xyz;
          w.xz += aHow.x * vec2(sin(uTime * 0.8 + w.x * 0.35 + w.z * 0.5) + 0.4 * sin(uTime * 2.1 + w.x), 0.6 * sin(uTime * 0.63 + w.x * 0.4));
          vec4 mv = viewMatrix * vec4(w, 1.0);
          float r = max(aAt.w, uPixel * -mv.z * 0.9);
          mv.xyz += vec3(position.x, position.y * aHow.y, 1.0) * r;
          vQ = position.xy;
          vWorld = w;
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        uniform vec3 uMossB;
        varying vec2 vQ;
        varying vec3 vWorld;
        void main() {
          float r2 = dot(vQ, vQ);
          if (r2 > 1.0) discard;
          vec3 N = vec3(vQ, sqrt(max(1.0 - r2, 0.0)));
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          vec3 bent = normalize(rd - vec3(vQ * 1.7, 0.0) * (0.55 + 0.8 * r2));
          // the wood small and upside down, with the moss hanging from the top
          vec3 c = wood(bent, 0.0) * 1.35;
          c = mix(c, uMossB * (uSky * 0.45 + uSun * 0.12), smoothstep(-0.12, -0.45, bent.y));
          c *= mix(1.0, 0.28, smoothstep(0.55, 1.0, r2));
          vec3 R = reflect(rd, N);
          c += uSky * (0.06 + 0.7 * pow(1.0 - N.z, 3.0)) * smoothstep(-0.2, 0.6, R.y);
          vec2 s = normalize(uSunDir.xy);
          float sun = 0.35 + 0.65 * dapple(vWorld);
          c += sun * (uSun * 3.6 * exp(-sq(length(vQ + s * 0.6) / 0.17)) + uSun * 1.0 * exp(-sq(length(vQ - s * 0.7) / 0.12)));
          gl_FragColor = vec4(far(c, vWorld - cameraPosition), 1.0);
        }`)), 2);
    }

    // ---- small flies and spores in the light
    {
      const n = coarse ? 90 : 190;
      const pos = new Float32Array(n * 3), seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-24, 24), rng.range(3, 20), rng.range(8, -34)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      put(new THREE.Points(g, shader('MossSpore', /* glsl */ `
        attribute float aSeed;
        varying float vA;
        void main() {
          vec3 p = position;
          p.y = 3.0 + mod(p.y - 3.0 + uTime * (0.08 + 0.2 * aSeed), 17.0);
          p.x += 1.4 * sin(uTime * 0.27 + aSeed * 50.0);
          p.z += 1.2 * cos(uTime * 0.23 + aSeed * 80.0);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = max(-mv.z, 0.5);
          vec3 rd = p - cameraPosition;
          rd /= max(length(rd), 1e-3);
          float into = pow(max(dot(rd, uSunDir), 0.0), 4.0);
          float size = (0.03 + 0.07 * aSeed * aSeed) * 2.0 / (uPixel * d);
          vA = (0.08 + 0.92 * into) * min(size * size * 0.3, 1.0) * smoothstep(4.0, 9.0, d) * dapple(p);
          gl_PointSize = clamp(size, 1.6, 30.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(uSun * 0.8 * vA * smoothstep(1.0, 0.3, r), 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false })), 5);
    }

    return {
      post: P.post,
      update: () => lens.hide(),
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const a = Math.sin(t * 0.045);
        const b = Math.sin(t * 0.06 + 0.6);
        pos.set(lerp(0.5, 2.0, tall) + 3.2 * a, 7.4 + 0.9 * b, lerp(17.5, 27, tall) + 1.2 * Math.cos(t * 0.045));
        look.set(lerp(0.2, 2.4, tall) + 0.6 * a, lerp(6.6, 6.4, tall) + 0.2 * b, -4);
        focus.set(look.x, 6, -1.6);
      },
    };
  },
};
