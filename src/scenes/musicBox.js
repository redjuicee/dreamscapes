import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin } from '../util.js';

// Close up inside a music box. One unit is about two millimetres.
//
// The cylinder turns about the x axis and its pins come up past the tips of the comb; every tooth is
// lifted, let go and left ringing, by the very pin that passes it. The mirror in the lid is a second
// view of the scene. The picture is drawn into a texture first and then put on screen through a lens
// with a shallow depth of field, which is what makes a small thing look small.

const AXIS = { y: 6.4, z: -2.2 }; // the cylinder's
const RAD = 5;
const X0 = -11.6;
const X1 = 8.4;
const TEETH = 40;
const PITCH = (X1 - X0 - 0.8) / TEETH;
const toothX = (i) => X0 + 0.4 + (i + 0.5) * PITCH;
const TURN = 0.115; // radians a second
const TIP = AXIS.z + RAD + 0.12;
const PIN = 0.5; // how far the pins stand out
const LET_GO = 0.078;

const LID = { y: 7.6, z: -14.2, tilt: 0.035, h: 27 };

const MOODS = {
  lamplight: {
    lamp: ['#ffb869', 2.5], lampAt: [-30, 44, 26], hemi: [['#7a5236', 0.34], ['#3a1d10', 0.3]], fill: ['#5a78c0', 0.35],
    env: [['#140a06', 0.5], ['#4a2614', 0.42], ['#a8683a', 0.3]], bulb: ['#ffc684', 5.5], window: ['#6a88d8', 0.45], bokeh: 2.0, tints: ['#ffb45a', '#ff8a3c', '#ffd79a'],
    metal: [[0.93, 0.62, 0.26], [0.95, 0.72, 0.38]],
    velvet: '#7a0f1c', wood: ['#34170c', '#8a4420'], inlay: '#e8c078', gem: '#e02848',
    post: { exposure: 1.0, bloom: [0.24, 0.55, 1.0], vignette: 0.46, grade: { contrast: 1.06, saturation: 1.06, lift: '#0a0504', gain: '#fffaf2' } },
  },
  moonlight: {
    lamp: ['#9cc0ff', 2.0], lampAt: [32, 46, 20], hemi: [['#3a4f88', 0.42], ['#1c1c38', 0.34]], fill: ['#ff9a4a', 0.75],
    env: [['#080a18', 0.6], ['#26386e', 0.5], ['#5a7cc0', 0.4]], bulb: ['#cfe0ff', 5], window: ['#a8c8ff', 2.4], bokeh: 1.6, tints: ['#8fb4ff', '#ffb060', '#c8dcff'],
    metal: [[0.93, 0.68, 0.34], [0.95, 0.76, 0.46]],
    velvet: '#14246e', wood: ['#1c1218', '#5a3a34'], inlay: '#d8dcec', gem: '#4a8cff',
    post: { exposure: 1.12, bloom: [0.4, 0.62, 0.95], vignette: 0.48, grade: { contrast: 1.06, saturation: 1.05, lift: '#04060f', gain: '#fbfcff' } },
  },
  morning: {
    lamp: ['#fff0d8', 2.0], lampAt: [30, 42, 30], hemi: [['#d8e0ea', 0.42], ['#a8907c', 0.3]], fill: ['#ffd8c0', 0.5],
    env: [['#3a2a22', 0.5], ['#b8a898', 0.36], ['#e4eaf2', 0.62]], bulb: ['#fff6e4', 2.6], window: ['#f4faff', 2.2], bokeh: 0, tints: ['#ffffff', '#ffffff', '#ffffff'],
    metal: [[0.9, 0.5, 0.33], [0.94, 0.62, 0.45]],
    velvet: '#5f8a78', wood: ['#7a3c1c', '#c98848'], inlay: '#fff0d0', gem: '#ff9ac0',
    post: { exposure: 0.88, bloom: [0.12, 0.55, 1.2], vignette: 0.3, grade: { contrast: 1.1, saturation: 1.08, lift: '#060404', gain: '#fffefa' } },
  },
  festive: {
    lamp: ['#ffdcae', 1.7], lampAt: [-26, 46, 30], hemi: [['#4a6a58', 0.36], ['#2a2418', 0.3]], fill: ['#ff6a50', 0.5],
    env: [['#08100c', 0.6], ['#1f4434', 0.5], ['#7a6a3c', 0.4]], bulb: ['#ffe2b8', 3.2], window: ['#6ab0a0', 0.3], bokeh: 2.8, tints: ['#ff4a3a', '#ffc850', '#48d890'],
    metal: [[0.72, 0.75, 0.78], [0.84, 0.85, 0.84]],
    velvet: '#0c4a30', wood: ['#140c0a', '#4a261a'], inlay: '#ffd27a', gem: '#30e0a0',
    post: { exposure: 1.05, bloom: [0.26, 0.6, 1.0], vignette: 0.46, grade: { contrast: 1.06, saturation: 1.1, lift: '#040806', gain: '#fffaf2' } },
  },
};

// A mesh collector: everything solid ends up in one buffer per group

function mesher() {
  const pos = [];
  const nor = [];
  const col = [];
  const inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const put = (x, y, z, nx, ny, nz, c, k, e, u, w) => {
    v.set(x, y, z).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(nx, ny, nz).applyMatrix3(NM);
    const l = v.length() || 1;
    nor.push(v.x / l, v.y / l, v.z / l);
    col.push(c[0], c[1], c[2]);
    inf.push(k, e, u, w);
  };
  const api = {
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
      M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    // any three.js geometry; colour is a triple or a function of the local point
    add(geo, color, k = 0, e = 0) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const uv = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        const c = typeof color === 'function' ? color(p.getX(i), p.getY(i), p.getZ(i)) : color;
        put(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), c, k, e, uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      }
      g.dispose();
      geo.dispose();
      return api;
    },
    box: (x, y, z, w, h, d, color, k = 0, e = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      return api.add(g, color, k, e);
    },
    lathe: (profile, seg, color, k = 0, e = 0) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k, e),
    // fn(u, v) gives a point; normals come from neighbouring points
    grid(nu, nv, fn, color, k = 0, e = 0) {
      const P = [];
      const A = new THREE.Vector3();
      const B = new THREE.Vector3();
      for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
          const u = i / nu;
          const w = j / nv;
          const h = 0.004;
          const [cu, cw] = [clamp(u, h, 1 - h), clamp(w, h * 4, 1 - h * 4)];
          A.set(...fn(cu + h, cw)).sub(B.set(...fn(cu - h, cw)));
          const D = new THREE.Vector3(...fn(cu, cw + h)).sub(B.set(...fn(cu, cw - h)));
          A.cross(D);
          const l = A.length() || 1;
          const c = typeof color === 'function' ? color(u, w) : color;
          P.push([...fn(u, w), A.x / l, A.y / l, A.z / l, c, u, w]);
        }
      }
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const a = j * (nu + 1) + i;
          for (const q of [a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1]) {
            const o = P[q];
            put(o[0], o[1], o[2], o[3], o[4], o[5], o[6], k, e, o[7], o[8]);
          }
        }
      }
      return api;
    },
    rod(a, b, r0, r1, color, k = 0, sides = 5) {
      const A = new THREE.Vector3(...a);
      const B = new THREE.Vector3(...b);
      const D = B.clone().sub(A);
      const g = new THREE.CylinderGeometry(r1, r0, D.length(), sides, 1, true);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.clone().normalize()));
      g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
      return api.add(g, color, k);
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 4));
      g.computeBoundingSphere();
      return g;
    },
  };
  return api;
}


const K = { wood: 1, turned: 2, brass: 3, steel: 4, blued: 5, velvet: 6, pearl: 7, gem: 8, carved: 9, barrel: 10, tooth: 11, pin: 12, gold: 13 };

// a flat plate lying in xz with rounded corners and a soft edge
function plate(w, d, h, r, bevel = 0.12, holes = []) {
  const s = new THREE.Shape();
  const [a, b] = [w / 2 - bevel, d / 2 - bevel];
  s.moveTo(-a + r, -b);
  s.lineTo(a - r, -b);
  s.quadraticCurveTo(a, -b, a, -b + r);
  s.lineTo(a, b - r);
  s.quadraticCurveTo(a, b, a - r, b);
  s.lineTo(-a + r, b);
  s.quadraticCurveTo(-a, b, -a, b - r);
  s.lineTo(-a, -b + r);
  s.quadraticCurveTo(-a, -b, -a + r, -b);
  s.holes = holes;
  return new THREE.ExtrudeGeometry(s, { depth: h - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 }).rotateX(-Math.PI / 2).translate(0, bevel, 0);
}

// a toothed wheel in the yz plane, spokes and all
function wheel(r, teeth, depth, thick, spokes) {
  const s = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    for (const [q, k] of [[0, 0], [0.18, 1], [0.42, 1], [0.6, 0]]) {
      const a = ((i + q) / teeth) * Math.PI * 2;
      const rr = r - depth / 2 + k * depth;
      if (!i && !q) s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
      else s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
  }
  for (let i = 0; i < spokes; i++) {
    const [a0, a1] = [((i + 0.12) / spokes) * 6.2832, ((i + 0.88) / spokes) * 6.2832];
    const [ri, ro] = [r * 0.3, r * 0.78];
    const h = new THREE.Path();
    h.moveTo(Math.cos(a0 + 0.12) * ri, Math.sin(a0 + 0.12) * ri);
    h.absarc(0, 0, ro, a0, a1, false);
    h.lineTo(Math.cos(a1 - 0.12) * ri, Math.sin(a1 - 0.12) * ri);
    h.absarc(0, 0, ri, a1 - 0.12, a0 + 0.12, true);
    s.holes.push(h);
  }
  return new THREE.ExtrudeGeometry(s, { depth: thick - 0.1, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 2, curveSegments: 12 }).translate(0, 0, -thick / 2 + 0.05).rotateY(Math.PI / 2);
}

const ENV = /* glsl */ `
  uniform float uTime;
  uniform vec3 uEnvLow;
  uniform vec3 uEnvMid;
  uniform vec3 uEnvHigh;
  uniform vec3 uBulb;
  uniform vec3 uBulbDir;
  uniform vec3 uWindow;
  uniform float uBokeh;
  uniform vec3 uTints[3];
  float sq(float x) { return x * x; }
  float band(float a, float b, float s, float x) { return smoothstep(a - s, a + s, x) * (1.0 - smoothstep(b - s, b + s, x)); }
  // the room as the metal sees it: a lamp, a window, and far little lights. blur is roughly an angle.
  vec3 envAt(vec3 rd, float blur) {
    vec3 c = mix(uEnvLow, uEnvMid, smoothstep(-0.7, 0.15, rd.y));
    c = mix(c, uEnvHigh, smoothstep(0.1, 0.95, rd.y));
    // something always stands about in a room
    c *= 0.45 + 1.1 * dsNoise(vec2(atan(rd.x, rd.z + (rd.z < 0.0 ? -1e-3 : 1e-3)) * 2.2, rd.y * 3.0));
    float k = dot(rd, uBulbDir);
    float a = max(blur, 0.02);
    float core = smoothstep(cos(0.17 + a), cos(max(0.17 - a, 0.0)) + 1e-4, k);
    c += uBulb * core * 0.0225 / (0.0225 + a * a * 0.8) + uBulb * 0.05 * exp(-(1.0 - k) * 7.0);
    // a tall window with bars, over to one side
    vec3 W = normalize(vec3(-0.75 * sign(uBulbDir.x), 0.42, 0.55));
    float f = dot(rd, W);
    if (f > 0.1) {
      vec3 X = normalize(cross(vec3(0.0, 1.0, 0.0), W));
      vec3 Y = cross(W, X);
      vec2 p = vec2(dot(rd, X), dot(rd, Y)) / f;
      float s = max(a, 0.02);
      float pane = band(-0.34, 0.34, s, p.x) * band(-0.46, 0.5, s, p.y);
      pane *= 1.0 - 0.85 * max(band(-0.02, 0.02, s * 0.7, p.x), band(0.08, 0.12, s * 0.7, p.y)) * (0.03 / (0.03 + s * 0.3));
      c += uWindow * pane;
    }
    if (uBokeh > 0.0) {
      vec2 q = vec2(atan(rd.x, rd.z + (rd.z < 0.0 ? -1e-3 : 1e-3)) * 4.4, rd.y * 5.5);
      vec2 id = floor(q);
      float h = dsHash12(id + 4.0);
      vec2 o = q - id - 0.5 - 0.3 * vec2(sin(h * 50.0), cos(h * 31.0));
      float r = 0.16 + a * 1.4;
      float on = step(h, 0.6) * smoothstep(-0.25, 0.05, rd.y) * (1.0 - smoothstep(0.55, 0.85, rd.y));
      vec3 tint = h < 0.2 ? uTints[0] : (h < 0.4 ? uTints[1] : uTints[2]);
      c += tint * on * uBokeh * 1.6 * (1.0 - smoothstep(r * mix(0.76, 0.0, clamp(a * 9.0 - 0.4, 0.0, 1.0)), r * 1.05, length(o))) * (0.05 / (0.05 + a * a * 3.0)) * (0.8 + 0.2 * sin(uTime * 0.9 + h * 90.0));
    }
    return c;
  }`;

export default {
  id: 'music-box',
  title: 'Music Box',
  subtitle: 'Brass pins, steel teeth and a slow tune you can almost hear',
  swatch: ['#7a0f1c', '#e8b45a'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera }) {
    const name = rng.pick(['lamplight', 'moonlight', 'morning', 'festive']);
    const P = MOODS[name];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const lampAt = new THREE.Vector3(...P.lampAt);
    const lampDir = lampAt.clone().sub(new THREE.Vector3(0, 5, 0)).normalize();
    atmo.set({ sunDir: lampDir, sunColor: P.lamp, fog: { density: 0 } });

    const bend = new Float32Array(TEETH);
    const u = {
      uTime: atmo.uniforms.uTime,
      uEnvLow: { value: colour(P.env[0]) }, uEnvMid: { value: colour(P.env[1]) }, uEnvHigh: { value: colour(P.env[2]) },
      uBulb: { value: colour(P.bulb) }, uBulbDir: { value: lampDir }, uWindow: { value: colour(P.window) },
      uBokeh: { value: P.bokeh }, uTints: { value: P.tints.map((h) => new THREE.Color(...lin(h))) },
      uLamp: { value: colour(P.lamp) }, uLampAt: { value: lampAt },
      uHemiUp: { value: colour(P.hemi[0]) }, uHemiDown: { value: colour(P.hemi[1]) }, uFill: { value: colour(P.fill) },
      uVelvet: { value: new THREE.Color(...lin(P.velvet)) }, uWoodA: { value: new THREE.Color(...lin(P.wood[0])) }, uWoodB: { value: new THREE.Color(...lin(P.wood[1])) },
      uInlay: { value: new THREE.Color(...lin(P.inlay)) }, uGem: { value: new THREE.Color(...lin(P.gem)) },
      uShadowMap: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() }, uMirror: { value: null }, uRes: { value: new THREE.Vector2(1, 1) },
      uBend: { value: bend },
    };
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader, fragmentShader: NOISE_GLSL + ENV + fragmentShader, ...extra });

    const room = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader('MusicRoom', /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 400.0, 1.0);
      }`, /* glsl */ `
      varying vec3 vDir;
      void main() { gl_FragColor = vec4(envAt(normalize(vDir), 0.03), 1.0); }`, { side: THREE.BackSide, depthTest: false, depthWrite: false }));
    room.frustumCulled = false;
    room.renderOrder = -999;
    scene.add(room);

    // the room as the metal will see it, worked out once
    const seen = new THREE.WebGLRenderTarget(1024, 256, { type: THREE.HalfFloatType });
    u.uEnvMap = { value: seen.texture };
    {
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader('MusicEnv', /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`, /* glsl */ `
        varying vec2 vUv;
        void main() {
          float tile = min(floor(vUv.x * 4.0), 3.0);
          vec2 o = vec2(vUv.x * 4.0 - tile, vUv.y) * 2.0 - 1.0;
          vec3 d = vec3(o.x, 1.0 - abs(o.x) - abs(o.y), o.y);
          if (d.y < 0.0) d.xz = (1.0 - abs(d.zx)) * vec2(d.x < 0.0 ? -1.0 : 1.0, d.z < 0.0 ? -1.0 : 1.0);
          float blur = tile < 0.5 ? 0.03 : (tile < 1.5 ? 0.09 : (tile < 2.5 ? 0.18 : 0.45));
          gl_FragColor = vec4(envAt(normalize(d), blur), 1.0);
        }`, { depthTest: false, depthWrite: false }));
      sheet.frustumCulled = false;
      const once = new THREE.Scene();
      once.add(sheet);
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(seen);
      renderer.render(once, camera);
      renderer.setRenderTarget(before);
      sheet.geometry.dispose();
      sheet.material.dispose();
    }

    // --- one material for everything, by kind ---------------------------------------------------------------
    const stuff = shader('MusicStuff', /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      uniform float uBend[${TEETH}];
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vAlong;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec3 p = position;
        vec3 n = normal;
        if (aInfo.x > ${K.tooth - 0.5} && aInfo.x < ${K.tooth + 0.5}) {
          float b = uBend[int(aInfo.y + 0.5)];
          p.y += b * aInfo.z * aInfo.z;
          n = normalize(n + vec3(0.0, 0.0, 1.0) * n.y * b * aInfo.z * 0.42);
        }
        vec3 along = vec3(1.0, 0.0, 0.0);
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
        #endif
        vLocal = p;
        vColor = color;
        vInfo = aInfo;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * n;
        vAlong = mat3(modelMatrix) * along;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      uniform vec3 uLamp;
      uniform vec3 uLampAt;
      uniform vec3 uHemiUp;
      uniform vec3 uHemiDown;
      uniform vec3 uFill;
      uniform vec3 uVelvet;
      uniform vec3 uWoodA;
      uniform vec3 uWoodB;
      uniform vec3 uInlay;
      uniform vec3 uGem;
      uniform sampler2D uShadowMap;
      uniform mat4 uShadowMatrix;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vAlong;
      varying vec3 vColor;
      varying vec4 vInfo;
      uniform sampler2D uEnvMap;
      vec3 envTile(vec2 o, float tile) { return texture2D(uEnvMap, vec2((tile + clamp(o.x, 0.003, 0.997)) * 0.25, clamp(o.y, 0.003, 0.997))).rgb; }
      // the same room, worked out once at four sharpnesses and folded onto squares
      vec3 envTex(vec3 rd, float blur) {
        vec3 a = abs(rd);
        vec2 o = rd.xz / max(a.x + a.y + a.z, 1e-4);
        if (rd.y < 0.0) o = (1.0 - abs(o.yx)) * vec2(o.x < 0.0 ? -1.0 : 1.0, o.y < 0.0 ? -1.0 : 1.0);
        o = o * 0.5 + 0.5;
        float l = blur < 0.09 ? (blur - 0.03) / 0.06 : (blur < 0.18 ? 1.0 + (blur - 0.09) / 0.09 : 2.0 + (blur - 0.18) / 0.27);
        l = clamp(l, 0.0, 2.999);
        float i = floor(l);
        return mix(envTile(o, i), envTile(o, i + 1.0), l - i);
      }
      float shadowAt(vec3 P, vec3 N) {
        vec4 s = uShadowMatrix * vec4(P + N * 0.08, 1.0);
        vec3 q = s.xyz / max(s.w, 0.1) * 0.5 + 0.5;
        if (q.x < 0.01 || q.x > 0.99 || q.y < 0.01 || q.y > 0.99 || q.z > 0.9999) return 1.0;
        float turn = dsHash12(gl_FragCoord.xy) * 6.283;
        float lit = 0.0;
        for (int i = 0; i < 6; i++) {
          float a = turn + float(i) * 2.4;
          lit += step(q.z - 0.0004, texture2D(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * 0.0022).r);
        }
        return lit / 6.0;
      }
      // carved leaves running along a strip: height of the relief
      float leafAt(vec2 p, float turn, float len, float wide) {
        float c = cos(turn), s = sin(turn);
        p = mat2(c, s, -s, c) * p;
        float t = clamp(p.x / len, 0.0, 1.0);
        float w = wide * sin(3.1416 * pow(t, 0.75)) + 0.001;
        float d = (w - abs(p.y - 0.25 * wide * sin(t * 4.0))) / wide;
        float vein = smoothstep(0.0, 0.16, abs(p.y - 0.25 * wide * sin(t * 4.0)) / wide);
        return smoothstep(0.0, 0.35, d) * step(0.0, p.x) * step(p.x, len) * mix(0.55, 1.0, vein);
      }
      float carving(vec2 p) {
        float cell = 5.2;
        float id = floor(p.x / cell);
        float x = p.x - (id + 0.5) * cell;
        float flip = mod(id, 2.0) * 2.0 - 1.0;
        float y = p.y * flip;
        float stem = 0.55 * sin(p.x / cell * 3.1416);
        float h = 0.75 * (1.0 - smoothstep(0.08, 0.22, abs(p.y - stem)));
        h = max(h, leafAt(vec2(x + 0.4, y - 0.35), 0.75, 1.75, 0.42));
        h = max(h, leafAt(vec2(x + 0.2, y - 0.2), -0.5, 1.9, 0.4));
        h = max(h, leafAt(vec2(-x + 0.6, y - 0.4), 1.05, 1.5, 0.36));
        // a little flower in each bend
        vec2 q = vec2(x - 0.1, y + 0.72);
        float r = length(q);
        float petals = 0.52 + 0.13 * cos(atan(q.y, q.x + 1e-3) * 5.0);
        h = max(h, smoothstep(0.0, 0.2, petals - r) * (0.65 + 0.35 * smoothstep(0.1, 0.3, r)));
        h = max(h, smoothstep(0.17, 0.1, r));
        float edge = smoothstep(1.55, 1.6, abs(p.y)) * (1.0 - smoothstep(1.75, 1.8, abs(p.y)));
        return max(h, edge * 0.8);
      }
      vec3 woodAt(vec3 p, float along) {
        vec2 q = along > 0.5 ? vec2(p.x, p.z + p.y) : vec2(p.z, p.x + p.y);
        float wob = dsNoise(q * vec2(0.09, 0.5)) * 3.0;
        float ring = 0.5 + 0.5 * sin((q.y + wob) * 4.2 + dsNoise(q * vec2(0.2, 1.4)) * 4.0);
        float fine = dsNoise(q * vec2(1.2, 16.0)) * 0.6 + dsNoise(q * vec2(3.0, 40.0)) * 0.4;
        return mix(uWoodA, uWoodB, clamp(0.12 + 0.5 * ring + 0.55 * (fine - 0.35), 0.0, 1.0));
      }
      void main() {
        float kind = floor(vInfo.x + 0.5);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = vNormal / max(length(vNormal), 1e-4);
        if (dot(N, V) < 0.0) N = -N;
        vec3 toL = uLampAt - vWorld;
        float d2 = max(dot(toL, toL), 1.0);
        vec3 L = toL * inversesqrt(d2);
        vec3 lamp = uLamp * 3300.0 / d2;
        float nl = max(dot(N, L), 0.0);
        float sh = shadowAt(vWorld, N);
        // down among the works less of the room gets in
        float inBox = step(-13.2, vWorld.z) * (1.0 - step(13.2, vWorld.z)) * (1.0 - step(9.5, vWorld.y));
        float ao = mix(1.0, 0.26 + 0.74 * smoothstep(0.4, 7.0, vWorld.y), inBox);
        ao *= mix(1.0, 0.45 + 0.55 * smoothstep(-0.6, 0.7, N.y + 0.4), inBox);
        vec3 fillDir = normalize(vec3(-sign(uLampAt.x) * 0.75, 0.5, 0.45));
        vec3 amb = (mix(uHemiDown, uHemiUp, N.y * 0.5 + 0.5) + uFill * max(dot(N, fillDir), 0.0) * 0.6) * ao;
        vec3 col;
        float nv = max(dot(N, V), 0.0);
        bool metal = kind == ${K.turned}.0 || kind == ${K.brass}.0 || kind == ${K.steel}.0 || kind == ${K.blued}.0 || kind == ${K.barrel}.0 || kind == ${K.tooth}.0 || kind == ${K.pin}.0 || kind == ${K.gold}.0;
        if (metal) {
          vec3 c = vColor;
          vec3 T = vec3(0.0, 0.0, 1.0); // the way across the brush marks
          float spread = 0.1;
          float blur = 0.12;
          float grit = 0.0;
          if (kind == ${K.turned}.0 || kind == ${K.barrel}.0) {
            T = vAlong / max(length(vAlong), 1e-4);
            grit = 0.3 + 0.4 * (dsNoise(vec2(vLocal.x * 26.0, 3.0)) * 0.6 + dsNoise(vec2(vLocal.x * 71.0, 9.0)) * 0.4);
            spread = 0.11;
            if (kind == ${K.barrel}.0) {
              // fine scribed lines, one for every tooth, and a century of soft tarnish
              float tr = (vLocal.x - ${(X0 + 0.4).toFixed(3)}) / ${PITCH.toFixed(5)};
              float line = abs(fract(tr) - 0.5);
              c *= 1.0 - 0.13 * (1.0 - smoothstep(0.02, 0.07, line));
              float a = atan(vLocal.z, vLocal.y + 1e-4);
              float tarnish = dsNoise(vec2(vLocal.x * 0.35, a * 1.6 + 3.0)) * 0.6 + dsNoise(vec2(vLocal.x * 1.3, a * 5.0)) * 0.4;
              c = mix(c, c * vec3(0.72, 0.56, 0.42), smoothstep(0.45, 0.85, tarnish) * 0.6);
              blur = 0.08 + 0.12 * tarnish;
            }
          } else if (kind == ${K.brass}.0) {
            grit = 0.32 + 0.36 * dsNoise(vec2(vLocal.z * 34.0 + vLocal.y * 15.0, vLocal.x * 0.5));
            float t = dsNoise(vLocal.xz * 0.5 + vLocal.y) * 0.65 + dsNoise(vLocal.xz * 2.1) * 0.35;
            c = mix(c, c * vec3(0.7, 0.54, 0.4), smoothstep(0.5, 0.85, t) * 0.35);
          } else if (kind == ${K.steel}.0 || kind == ${K.tooth}.0) {
            T = vec3(1.0, 0.0, 0.0);
            grit = dsNoise(vec2(vLocal.x * 34.0, vLocal.z * 0.7)) * 0.6 + dsNoise(vec2(vLocal.x * 90.0, vLocal.z * 1.6)) * 0.4;
            grit = 0.35 + 0.3 * grit;
            spread = 0.07;
            blur = 0.09;
          } else if (kind == ${K.blued}.0) {
            blur = 0.05;
            spread = 0.02;
            // heat-blued steel turns from blue to violet at its edge
            c = mix(vec3(0.05, 0.12, 0.62), vec3(0.3, 0.1, 0.5), pow(1.0 - nv, 2.0));
          } else if (kind == ${K.pin}.0) {
            blur = 0.12;
            spread = 0.05;
          } else {
            blur = 0.05;
            spread = 0.03;
          }
          T = normalize(T - N * dot(T, N) + vec3(1e-4, 0.0, 0.0));
          vec3 acc = vec3(0.0);
          for (int i = 0; i < 3; i++) {
            float o = (float(i) - 1.0) * 1.3 * spread + (grit - 0.5) * spread * 0.9;
            vec3 R = reflect(-V, normalize(N + T * o));
            vec3 e = envTex(R, blur);
            // looking down into the box it finds velvet and brass, not the room
            float down = smoothstep(0.05, -0.35, R.y) * inBox;
            acc += mix(e, uVelvet * 0.12 + vec3(0.1, 0.055, 0.02) * (uHemiUp + lamp * 0.12), down);
          }
          acc *= 0.3333 * ao;
          vec3 H = normalize(L + V);
          vec3 B = cross(N, T);
          float hn = max(dot(H, N), 0.05);
          float spec = exp(-(sq(dot(H, T) / (0.16 + spread)) + sq(dot(H, B) / (0.05 + blur * 0.3))) / (hn * hn));
          col = c * (acc + lamp * (nl * 0.09 + spec * 1.5 * step(0.001, nl)) * sh * (0.9 + 0.2 * grit) + amb * 0.14);
          col += (0.35 + 0.65 * c) * acc * pow(1.0 - nv, 5.0) * 0.6;
        } else if (kind == ${K.velvet}.0) {
          float nap = dsNoise3(vWorld * 1.4) * 0.6 + dsNoise3(vWorld * 5.0) * 0.4;
          float fuzz = dsNoise(vWorld.xz * 26.0 + vWorld.y * 19.0);
          float rim = pow(1.0 - nv, 2.6);
          vec3 c = uVelvet * (0.5 + 0.5 * nap + 0.3 * (fuzz - 0.5));
          col = c * (lamp * sh * (nl * 0.75 + rim * 0.9) + amb * (0.8 + 1.8 * rim));
        } else if (kind == ${K.pearl}.0) {
          vec3 R = reflect(-V, N);
          vec3 lustre = mix(vec3(1.0, 0.82, 0.8), vec3(0.8, 0.95, 1.0), smoothstep(-0.5, 0.7, R.y + 0.4 * R.x));
          col = vec3(0.86, 0.8, 0.74) * lustre * (lamp * sh * (nl * 0.6 + 0.12) + amb * 1.2) + envTex(R, 0.1) * (0.1 + 0.5 * pow(1.0 - nv, 3.0)) * ao;
        } else if (kind == ${K.gem}.0) {
          vec3 in1 = refract(-V, N, 0.42);
          vec3 back = reflect(in1, normalize(vec3(sin(vWorld.x * 9.0), 1.6, cos(vWorld.z * 9.0))));
          col = uGem * (envTex(-back, 0.1) * 2.4 + 0.1 * lamp * sh) + envTex(reflect(-V, N), 0.02) * (0.1 + 0.8 * pow(1.0 - nv, 4.0));
        } else {
          // wood, plain or carved, under old varnish
          float lie = vInfo.y;
          vec3 c = woodAt(vLocal, lie);
          vec3 Nw = N;
          float cut = 1.0;
          if (kind == ${K.carved}.0) {
            vec2 p = vInfo.zw;
            float e = 0.045;
            float h0 = carving(p);
            float hx = carving(p + vec2(e, 0.0)) - h0;
            float hy = carving(p + vec2(0.0, e)) - h0;
            vec3 A = lie > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, cos(${LID.tilt}), -sin(${LID.tilt}));
            vec3 C = cross(N, A);
            Nw = normalize(N - (A * hx + C * hy * (lie > 0.5 ? -1.0 : 1.0)) / e * 0.16);
            cut = 0.45 + 0.65 * h0;
            // gilding rubbed into the high places
            c = mix(c * 0.55, uInlay * 0.7, smoothstep(0.5, 0.95, h0) * 0.42);
          } else if (vInfo.z > 0.5) {
            // a band of inlay let into the rim: lozenges between two strings
            float s = lie > 0.5 ? vWorld.x : vWorld.z;
            float w = vInfo.w;
            float d = abs(fract(s * 0.62) - 0.5) * 1.62 + abs(w) * 1.35;
            float on = 1.0 - smoothstep(0.52, 0.57, d);
            on = max(on, band(0.66, 0.74, 0.015, abs(w)));
            float dot1 = 1.0 - smoothstep(0.1, 0.13, length(vec2((abs(fract(s * 0.62) - 0.5) - 0.5) * 1.61, w)));
            vec3 shell = uInlay * (0.75 + 0.4 * dsNoise(vWorld.xz * 6.0)) * mix(vec3(1.0), vec3(0.85, 1.05, 1.1), dsNoise(vWorld.xz * 1.7));
            c = mix(c, shell, max(on * step(abs(w), 0.76), dot1));
          }
          float nlw = max(dot(Nw, L), 0.0);
          col = c * (lamp * nlw * sh + amb * 1.1) * cut;
          vec3 R = reflect(-V, Nw);
          col += envTex(R, 0.14) * (0.035 + 0.5 * pow(1.0 - max(dot(Nw, V), 0.0), 5.0)) * ao * cut;
          col += lamp * pow(max(dot(R, L), 0.0), 50.0) * 0.16 * sh;
        }
        gl_FragColor = vec4(col, 1.0);
      }`, { side: THREE.DoubleSide });

    const [brass, pale] = P.metal;
    const steel = [0.66, 0.78, 0.95];
    const blue = [0.05, 0.12, 0.6];
    const none = [1, 1, 1];
    const works = new THREE.Group(); // what the lens sees
    scene.add(works);
    const add = (geometry, parent = works) => {
      const mesh = new THREE.Mesh(geometry, stuff);
      mesh.frustumCulled = false;
      parent.add(mesh);
      return mesh;
    };
    const m = mesher();
    const screw = (x, y, z, r = 0.55, turn = rng.range(0, 3)) => {
      m.at(x, y, z, 0, turn, 0);
      m.lathe([[0, 0.34], [r * 0.55, 0.33], [r * 0.92, 0.22], [r, 0.08], [r, 0]], 20, blue, K.blued);
      m.box(0, 0.3, 0, r * 1.75, 0.1, r * 0.2, [0.02, 0.02, 0.04], K.steel);
      m.at();
    };

    // --- the case --------------------------------------------------------------------------------------------------
    const [bx0, bx1, bz0, bz1] = [-19.4, 28, -13, 13];
    const top = 7.4;
    const wall = 1.9;
    {
      const w = (x, y, z, sx, sy, sz, lie) => m.box(x, y, z, sx, sy, sz, none, K.wood, lie);
      w((bx0 + bx1) / 2, top / 2 - 3, bz1 + wall / 2, bx1 - bx0 + wall * 2, top + 6, wall, 1);
      w((bx0 + bx1) / 2, top / 2 - 3, bz0 - wall / 2, bx1 - bx0 + wall * 2, top + 6, wall, 1);
      w(bx0 - wall / 2, top / 2 - 3, 0, wall, top + 6, bz1 - bz0, 0);
      w(bx1 + wall / 2, top / 2 - 3, 0, wall, top + 6, bz1 - bz0, 0);
      w(12.9, 3.3, 0, 0.7, 6.8, bz1 - bz0, 0);
      // the inlaid rim, a hair above the wood
      const strip = (x0, z0, x1, z1, lie) => {
        // u carries a flag, w runs across the strip from -1 to 1
        const g = new THREE.BufferGeometry();
        const v = lie ? [[x0, z1, -1], [x1, z1, -1], [x1, z0, 1], [x0, z1, -1], [x1, z0, 1], [x0, z0, 1]] : [[x0, z1, -1], [x1, z1, 1], [x1, z0, 1], [x0, z1, -1], [x1, z0, 1], [x0, z0, -1]];
        g.setAttribute('position', new THREE.Float32BufferAttribute(v.flatMap(([x, z]) => [x, top + 0.012, z]), 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(v.flatMap(() => [0, 1, 0]), 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(v.flatMap((q) => [1, q[2]]), 2));
        m.add(g, none, K.wood, lie);
      };
      strip(bx0 - wall, bz1, bx1 + wall, bz1 + wall, 1);
      strip(bx0 - wall, bz0 - wall, bx1 + wall, bz0, 1);
      strip(bx0 - wall, bz0, bx0, bz1, 0);
      strip(bx1, bz0, bx1 + wall, bz1, 0);
      // velvet: the floor round the works, the linings, and a buttoned cushion in the tray
      m.box(-3.4, 0.1, 0, 32, 0.3, 26, none, K.velvet);
      for (const z of [bz0 + 0.12, bz1 - 0.12]) m.box(4.3, 3.4, z, 47, 7, 0.24, none, K.velvet);
      for (const x of [bx0 + 0.12, 12.42, 13.4, bx1 - 0.12]) m.box(x, 3.3, 0, 0.24, 6.6, 26, none, K.velvet);
      m.grid(90, 150, (s, t) => {
        const x = lerp(13.4, bx1 - 0.1, s);
        const z = lerp(bz1 - 0.1, bz0 + 0.1, t);
        const [p, q] = [(x + z) / 4.6, (x - z) / 4.6];
        const puff = Math.pow(Math.abs(Math.sin(p * Math.PI) * Math.sin(q * Math.PI)), 0.42);
        const edge = Math.min(1, 6 * s, 6 * (1 - s), 9 * t, 9 * (1 - t));
        return [x, 0.8 + 2.5 * puff * (0.55 + 0.45 * edge), z];
      }, none, K.velvet);
    }

    // --- bedplate, bridges, comb rest ------------------------------------------------------------------------------------
    m.at(-2.6, 0.3, 0.6).add(plate(29.6, 21.5, 0.75, 1.4), brass, K.brass).at();
    for (const [x, z] of [[-16.2, -8.8], [-16.2, 10], [11, -8.8], [11, 10]]) screw(x, 1.02, z, 0.75);
    const bridge = (x, w) => {
      const s = new THREE.Shape();
      s.moveTo(-3.2, 0);
      s.lineTo(3.2, 0);
      s.quadraticCurveTo(3.1, 0.9, 2.0, 1.4);
      s.quadraticCurveTo(1.5, 2.4, 1.45, AXIS.y - 1.2);
      s.absarc(0, AXIS.y - 1.0, 1.5, 0, Math.PI, false);
      s.quadraticCurveTo(-1.5, 2.4, -2.0, 1.4);
      s.quadraticCurveTo(-3.1, 0.9, -3.2, 0);
      m.at(x, 1.0, AXIS.z).add(new THREE.ExtrudeGeometry(s, { depth: w - 0.2, bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.1, bevelSegments: 2, curveSegments: 16 }).translate(0, 0, -w / 2 + 0.1).rotateY(Math.PI / 2), pale, K.brass);
      m.at(x, AXIS.y, AXIS.z, 0, 0, -Math.PI / 2).lathe([[0, w / 2 + 0.34], [0.55, w / 2 + 0.3], [0.8, w / 2 + 0.1], [0.85, 0]], 24, steel, K.steel).at();
      for (const z of [-2.7, 2.7]) screw(x, 2.0, AXIS.z + z * 0.86, 0.42);
    };
    bridge(X0 - 1.35, 0.9);
    bridge(X1 + 2.35, 0.8);
    // the comb: bass teeth are longer, so its root runs at a slant
    const rootZ = (i) => lerp(9.0, 6.3, i / (TEETH - 1));
    const combY = AXIS.y;
    m.box((X0 + X1) / 2, 3.4, 10.2, X1 - X0 + 1.4, 5.0, 2.6, brass, K.brass);
    m.at((X0 + X1) / 2, 0, 0);
    {
      const s = new THREE.Shape();
      const [a, b] = [-(X1 - X0) / 2 - 0.4, (X1 - X0) / 2 + 0.4];
      s.moveTo(a, -(rootZ(0) + 0.1));
      s.lineTo(b, -(rootZ(TEETH - 1) + 0.1));
      s.lineTo(b, -11.4);
      s.lineTo(a, -11.4);
      s.closePath();
      m.at((X0 + X1) / 2, combY - 0.22, 0).add(new THREE.ExtrudeGeometry(s, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 2 }).rotateX(-Math.PI / 2), steel, K.steel);
      m.at((X0 + X1) / 2, combY + 0.26, 10.45).add(plate(X1 - X0 + 0.6, 1.9, 0.4, 0.3, 0.08), pale, K.brass).at();
      for (let i = 0; i < 5; i++) screw(lerp(X0 + 1, X1 - 1, i / 4), combY + 0.64, 10.45, 0.62);
    }
    for (let i = 0; i < TEETH; i++) {
      const x = toothX(i);
      const [w0, w1] = [PITCH * 0.78, PITCH * 0.56];
      const [z0, z1] = [rootZ(i) + 0.05, TIP];
      const th = lerp(0.17, 0.12, i / TEETH);
      // four long faces, each with a slim bevel towards the top, bent in the vertex shader
      const ring = [[-1, -1], [1, -1], [1, 0.45], [0.8, 1], [-0.8, 1], [-1, 0.45]];
      ring.forEach(([ax, ay], k) => {
        const [bx, by] = ring[(k + 1) % 6];
        const N = 7;
        for (let j = 0; j < N; j++) {
          const pt = (qx, qy, t) => [x + (qx * lerp(w0, w1, t * t)) / 2, combY + qy * lerp(th, th * 0.8, t), lerp(z0, z1, t)];
          const [t0, t1] = [j / N, (j + 1) / N];
          const q = [[ax, ay, t0], [bx, by, t0], [bx, by, t1], [ax, ay, t0], [bx, by, t1], [ax, ay, t1]];
          const g = new THREE.BufferGeometry();
          const nx = by - ay;
          const ny = -(bx - ax) * 1.4;
          const l = Math.hypot(nx, ny);
          g.setAttribute('position', new THREE.Float32BufferAttribute(q.flatMap((v) => pt(...v)), 3));
          g.setAttribute('normal', new THREE.Float32BufferAttribute(q.flatMap(() => [nx / l, ny / l, 0]), 3));
          g.setAttribute('uv', new THREE.Float32BufferAttribute(q.flatMap((v) => [v[2], 0]), 2));
          m.add(g, steel, K.tooth, i);
        }
      });
      // the rounded tip
      const g = new THREE.CylinderGeometry(th * 0.8, th * 0.8, w1, 6, 1).rotateZ(Math.PI / 2).translate(x, combY, z1);
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, 1, 0);
      m.add(g, steel, K.tooth, i);
    }

    // --- the spring drum, on the left ------------------------------------------------------------------------------------------
    m.at(-15.6, AXIS.y - 0.6, AXIS.z, 0, 0, -Math.PI / 2);
    m.lathe([[0, 2.0], [0.7, 2.0], [0.75, 1.75], [3.5, 1.7], [3.7, 1.5], [4.3, 1.5], [4.42, 1.3], [4.42, -1.4], [4.3, -1.5], [0, -1.5]], 72, brass, K.brass);
    m.lathe([[0, 2.35], [0.45, 2.35], [0.52, 2.0]], 20, steel, K.steel);
    m.at();
    for (let i = 0; i < 6; i++) { const a = i * 1.047 + 0.3; m.at(-13.85, AXIS.y - 0.6 + Math.sin(a) * 2.6, AXIS.z + Math.cos(a) * 2.6, 0, 0, -Math.PI / 2).lathe([[0, 0.22], [0.3, 0.18], [0.36, 0]], 14, blue, K.blued); }
    m.at();

    // --- jewels in the tray ----------------------------------------------------------------------------------------------------------
    {
      const ball = [];
      const curve = new THREE.CatmullRomCurve3([[15.4, 3.7, 8.5], [17.6, 3.3, 5.6], [21.5, 3.6, 5.2], [24.6, 3.4, 7.6], [23.2, 3.9, 10.2], [19.8, 3.4, 9.4], [18.6, 3.7, 6.6], [20.6, 4.0, 2.4], [24.6, 3.5, 0.6], [26.6, 3.7, 3.4]].map((p) => new THREE.Vector3(...p)));
      const n = 46;
      for (let i = 0; i < n; i++) { const p = curve.getPointAt(i / (n - 1)); ball.push([p.x, p.y, p.z, 0.46 + 0.1 * Math.sin((i / (n - 1)) * Math.PI)]); }
      for (const [x, y, z, r] of ball) m.at(x, y, z).add(new THREE.SphereGeometry(r, 14, 10), none, K.pearl);
      // a ring, stood in the crease of the cushion
      m.at(19.4, 4.1, -3.4, 0.35, 0.55, 0).add(new THREE.TorusGeometry(1.75, 0.2, 12, 56), pale, K.gold);
      m.at(19.4, 4.1, -3.4, 0.35, 0.55, 0);
      m.add(new THREE.CylinderGeometry(0.62, 0.3, 0.55, 8, 1, true).translate(0, 1.95, 0), pale, K.gold);
      const cut = new THREE.CylinderGeometry(0.62, 1.0, 0.38, 8, 1).translate(0, 2.62, 0).toNonIndexed();
      cut.computeVertexNormals();
      m.add(cut, none, K.gem);
      const point = new THREE.CylinderGeometry(1.0, 0.05, 0.8, 8, 1, true).translate(0, 2.03, 0).toNonIndexed();
      point.computeVertexNormals();
      m.add(point, none, K.gem);
      for (let i = 0; i < 4; i++) { const a = i * 1.571 + 0.4; m.rod([Math.cos(a) * 0.5, 1.8, Math.sin(a) * 0.5], [Math.cos(a) * 0.98, 2.6, Math.sin(a) * 0.98], 0.09, 0.08, pale, K.gold); }
      // the winding key
      m.at(22.2, 4.0, -8.2, 0.12, -0.5, 0.05);
      m.rod([-3.6, 0, 0], [2.2, 0, 0], 0.36, 0.36, brass, K.gold, 14);
      m.rod([-3.9, 0, 0], [-2.4, 0, 0], 0.52, 0.52, brass, K.gold, 14);
      m.rod([1.4, 0, 0], [1.8, 0, 0], 0.55, 0.55, brass, K.gold, 14);
      for (const s of [-1, 1]) m.add(new THREE.TorusGeometry(1.05, 0.26, 10, 32).scale(1, 0.85, 0.8).translate(3.1, s * 0.98, 0).rotateX(Math.PI / 2 - 0.15), brass, K.gold);
      m.at();
    }
    add(m.geometry());

    // --- the lid, and its mirror ---------------------------------------------------------------------------------------------------------
    const lid = new THREE.Group();
    lid.position.set(0, LID.y, LID.z);
    lid.rotation.x = -LID.tilt;
    const [lx0, lx1] = [bx0 - wall, bx1 + wall];
    const mx = [lx0 + 3.9, lx1 - 3.9];
    const my = [3.0, LID.h - 3.9];
    {
      const l = mesher();
      const cx = (lx0 + lx1) / 2;
      l.box(cx, LID.h / 2, -0.9, lx1 - lx0, LID.h, 1.0, none, K.wood, 1);
      const face = (x0, y0, x1, y1, lie) => {
        const g = new THREE.BufferGeometry();
        const v = [[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]];
        const [mxx, myy] = [(x0 + x1) / 2, (y0 + y1) / 2];
        g.setAttribute('position', new THREE.Float32BufferAttribute(v.flatMap(([x, y]) => [x, y, 0.02]), 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(v.flatMap(() => [0, 0, 1]), 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(v.flatMap(([x, y]) => (lie ? [x - mxx, y - myy] : [y - myy, x - mxx])), 2));
        l.add(g, none, K.carved, lie);
      };
      l.box(cx, LID.h / 2, -0.3, lx1 - lx0, LID.h, 0.6, none, K.wood, 1);
      face(lx0, -0.4, lx1, 2.8, 1);
      face(lx0, LID.h - 3.6, lx1, LID.h, 1);
      face(lx0, 2.8, lx0 + 3.6, LID.h - 3.6, 0);
      face(lx1 - 3.6, 2.8, lx1, LID.h - 3.6, 0);
      // a gilt bead round the glass
      const c = [[mx[0], my[0]], [mx[1], my[0]], [mx[1], my[1]], [mx[0], my[1]]];
      c.forEach((p, i) => { const q = c[(i + 1) % 4]; l.rod([p[0], p[1], 0.12], [q[0], q[1], 0.12], 0.26, 0.26, pale, K.gold, 12); l.at(p[0], p[1], 0.12).add(new THREE.SphereGeometry(0.42, 14, 10), pale, K.gold).at(); });
      // hinges
      for (const x of [-12, 20]) { l.rod([x - 1.6, -0.1, 0.35], [x + 1.6, -0.1, 0.35], 0.4, 0.4, brass, K.gold, 14); l.box(x, 0.9, 0.1, 3, 1.7, 0.16, brass, K.brass); }
      const mesh = add(l.geometry(), lid);
      mesh.userData.lid = true;
    }
    works.add(lid);
    const mirror = new THREE.Mesh(new THREE.PlaneGeometry(mx[1] - mx[0], my[1] - my[0]).translate((mx[0] + mx[1]) / 2, (my[0] + my[1]) / 2, 0.06), shader('MusicMirror', /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec2 vP;
      void main() {
        vP = position.xy;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vNormal = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      uniform sampler2D uMirror;
      uniform vec2 uRes;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec2 vP;
      void main() {
        vec2 uv = gl_FragCoord.xy / uRes;
        uv.x = 1.0 - uv.x;
        // old silvering: foxed at the edges, and never quite flat
        vec2 w = vec2(dsNoise(vP * 0.3), dsNoise(vP * 0.3 + 9.0)) - 0.5;
        vec3 c = texture2D(uMirror, clamp(uv + w * 0.004, 0.002, 0.998)).rgb;
        vec2 e = min(vP - vec2(${mx[0].toFixed(2)}, ${my[0].toFixed(2)}), vec2(${mx[1].toFixed(2)}, ${my[1].toFixed(2)}) - vP);
        float edge = min(e.x, e.y);
        float fox = smoothstep(0.52, 0.75, dsNoise(vP * 1.1) * 0.55 + dsNoise(vP * 3.7) * 0.45 + 0.4 * exp(-edge * 0.9));
        c *= mix(vec3(0.86, 0.85, 0.8), vec3(0.32, 0.22, 0.13), fox * 0.6);
        c += envAt(vec3(0.0, 0.6, 0.8), 0.6) * 0.015;
        // the bevelled border of the glass
        float bev = 1.0 - smoothstep(0.85, 0.9, edge);
        c = mix(c, c * 1.25 + envAt(normalize(vec3(sign(vP.x - 4.0) * 0.5, 0.45, 0.75)), 0.2) * 0.1, bev);
        c *= 1.0 - 0.45 * exp(-sq((edge - 0.87) / 0.035));
        gl_FragColor = vec4(c, 1.0);
      }`));
    mirror.frustumCulled = false;
    lid.add(mirror);

    // --- the cylinder --------------------------------------------------------------------------------------------------------------------------
    const barrel = new THREE.Group();
    barrel.position.set(0, AXIS.y, AXIS.z);
    works.add(barrel);
    {
      const c = mesher();
      const len = X1 - X0;
      c.at(X0, 0, 0, 0, 0, -Math.PI / 2);
      c.add(new THREE.LatheGeometry([[RAD - 0.12, 0], [RAD, 0.12], [RAD, len - 0.12], [RAD - 0.12, len]].map(([r, y]) => new THREE.Vector2(r, y)), 128), brass, K.barrel);
      // end caps with a stepped rosette
      for (const s of [0, 1]) {
        c.at(s ? X1 : X0, 0, 0, 0, 0, s ? -Math.PI / 2 : Math.PI / 2);
        c.lathe([[RAD - 0.12, 0], [RAD - 0.5, 0], [RAD - 0.6, -0.12], [2.6, -0.12], [2.4, 0.02], [1.5, 0.05], [1.3, 0.3], [0.6, 0.34], [0.5, 1.4], [0, 1.4]], 64, pale, K.brass);
      }
      c.at();
      c.at(X1 + 1.05, 0, 0).add(wheel(4.55, 84, 0.34, 0.5, 6), pale, K.brass).at();
      add(c.geometry(), barrel);
    }
    // the tune: a slow melody over broken chords, ninety-six beats to a turn
    const notes = Array.from({ length: TEETH }, () => []);
    {
      const toTooth = (deg) => Math.max(deg, 0);
      const pick = (deg) => clamp(Math.round(deg * 1.42), 0, TEETH - 1);
      const beats = 96;
      const put = (beat, tooth) => { const a = (beat / beats) * Math.PI * 2; if (notes[tooth].every((q) => Math.abs(q - a) > 0.105 && Math.abs(q - a) < 6.17)) notes[tooth].push(a); };
      const chords = [[0, 2, 4], [3, 5, 7], [1, 3, 5], [2, 4, 6]];
      let mel = 15;
      for (let b = 0; b < beats; b++) {
        const ch = chords[Math.floor(b / 8) % 4];
        if (b % 4 === 0) put(b, pick(toTooth(ch[0])));
        for (let k = 0; k < 4; k++) put(b + k * 0.25, pick(toTooth(ch[(b + k) % 3] + (k === 3 ? 10 : 5))));
        if (b % 2 === 0) put(b + 0.02, pick(toTooth(ch[1])));
        put(b + 0.75, pick(toTooth(ch[b % 3] + 15)));
        if (b % 2) put(b, pick(toTooth(ch[(b >> 1) % 3] + 5)));
        if (b % 8 !== 7) {
          mel = clamp(mel + Math.round(rng.range(-2.4, 2.4)), 11, 24);
          put(b, pick(toTooth(mel)));
          put(b + 0.04, pick(toTooth(mel - 2)));
          if (rng.next() < 0.6) put(b + 0.5, pick(toTooth(mel + (rng.next() < 0.5 ? 1 : -1))));
        }
        if (b % 16 > 11) for (let k = 0; k < 4; k++) put(b + k * 0.25, pick(toTooth(11 + (b % 4) * 4 + k)));
      }
      const all = notes.flatMap((list, i) => list.map((a) => [toothX(i), a]));
      const pinGeo = mesher().lathe([[0.1, -0.1], [0.1, PIN - 0.06], [0.06, PIN], [0, PIN]], 7, [0.95, 0.86, 0.7], K.pin).geometry();
      const pins = new THREE.InstancedMesh(pinGeo, stuff, all.length);
      const M = new THREE.Matrix4();
      all.forEach(([x, a], i) => pins.setMatrixAt(i, M.makeRotationX(Math.PI / 2 - a).setPosition(x, Math.sin(a) * RAD, Math.cos(a) * RAD)));
      pins.frustumCulled = false;
      barrel.add(pins);
      barrel.userData.pins = pins;
    }

    // --- the train and the governor -------------------------------------------------------------------------------------------------------------------
    const second = { y: AXIS.y - 1.35, z: AXIS.z + 5.02 };
    const mid = new THREE.Group();
    mid.position.set(0, second.y, second.z);
    works.add(mid);
    {
      const g = mesher();
      g.at(X1 + 1.05, 0, 0).add(wheel(0.72, 12, 0.3, 0.8, 0), steel, K.steel);
      g.at(X1 + 3.1, 0, 0).add(wheel(1.75, 40, 0.24, 0.34, 5), pale, K.brass).at();
      g.rod([X1 + 0.2, 0, 0], [X1 + 3.9, 0, 0], 0.2, 0.2, steel, K.steel, 12);
      add(g.geometry(), mid);
    }
    const flyAt = [X1 + 3.1, 0, second.z + 2.12];
    const fly = new THREE.Group();
    fly.position.set(flyAt[0], 0, flyAt[2]);
    works.add(fly);
    {
      const g = mesher();
      g.rod([0, 1.2, 0], [0, 9.4, 0], 0.16, 0.13, steel, K.steel, 12);
      // the worm
      const turns = 7;
      for (let i = 0; i < turns * 14; i++) {
        const a = (i / 14) * 6.2832;
        const b = ((i + 1) / 14) * 6.2832;
        g.rod([Math.cos(a) * 0.27, second.y - 0.95 + i * 0.02, Math.sin(a) * 0.27], [Math.cos(b) * 0.27, second.y - 0.95 + (i + 1) * 0.02, Math.sin(b) * 0.27], 0.075, 0.075, steel, K.steel, 5);
      }
      g.lathe([[0.42, 7.5], [0.46, 7.6], [0.46, 8.6], [0.42, 8.7], [0.1, 8.75]], 20, pale, K.gold);
      for (const s of [-1, 1]) g.at(s * 1.18, 8.05, 0, 0.22 * s, 0, 0).add(new THREE.BoxGeometry(1.6, 1.25, 0.07), pale, K.brass);
      g.at();
      add(g.geometry(), fly);
      const p = mesher();
      p.at(flyAt[0], 9.55, flyAt[2] - 0.55).add(plate(1.1, 2.3, 0.3, 0.4, 0.07), pale, K.brass).at();
      p.box(flyAt[0], 5.4, flyAt[2] - 1.85 + 3.35, 0.7, 8.4, 0.5, pale, K.brass);
      p.at(flyAt[0], 9.55, flyAt[2] + 0.75).add(plate(1.1, 2.4, 0.3, 0.4, 0.07), pale, K.brass).at();
      p.at(flyAt[0], 9.84, flyAt[2]).lathe([[0, 0.26], [0.2, 0.22], [0.3, 0]], 16, [0.8, 0.1, 0.2], K.gold).at();
      add(p.geometry());
    }

    // --- dust in the lamplight -----------------------------------------------------------------------------------------------------------------------------
    let dust;
    {
      const n = coarse ? 70 : 170;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-24, 30), rng.range(5, 24), rng.range(-12, 20)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      dust = new THREE.Points(g, new THREE.ShaderMaterial({
        name: 'MusicDust',
        uniforms: { uTime: u.uTime, uRes: u.uRes, uColor: { value: colour(P.lamp).multiplyScalar(0.3) } },
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform vec2 uRes;
          varying float vA;
          void main() {
            vec3 p = position + vec3(sin(uTime * 0.1 + aSeed * 40.0), sin(uTime * 0.07 + aSeed * 90.0), cos(uTime * 0.08 + aSeed * 60.0)) * 1.8;
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float z = max(-mv.z, 1.0);
            vA = (0.45 + 0.55 * sin(uTime * (0.4 + aSeed) + aSeed * 80.0)) * smoothstep(5.0, 12.0, z);
            gl_PointSize = clamp(uRes.y * (0.05 + 0.07 * aSeed) / z * 1.1, 1.0, 14.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying float vA;
          void main() {
            vec2 p = gl_PointCoord * 2.0 - 1.0;
            gl_FragColor = vec4(uColor * max(vA, 0.0) * smoothstep(1.0, 0.2, length(p)), 1.0);
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      dust.frustumCulled = false;
      dust.renderOrder = 5;
      works.add(dust);
    }

    // --- the lens --------------------------------------------------------------------------------------------------------------------------------------------------
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: coarse ? 2 : 4 });
    target.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    const behind = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: coarse ? 0 : 2 });
    u.uMirror.value = behind.texture;
    const taps = coarse ? 18 : 34;
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      name: 'MusicLens',
      uniforms: { uColor: { value: target.texture }, uDepth: { value: target.depthTexture }, uFocus: { value: 26 }, uAspect: { value: 1 }, uNearFar: { value: new THREE.Vector2(0.5, 14000) } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uColor;
        uniform sampler2D uDepth;
        uniform float uFocus;
        uniform float uAspect;
        uniform vec2 uNearFar;
        varying vec2 vUv;
        const float BIG = 0.016;
        float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        float zAt(vec2 uv) { float d = texture2D(uDepth, uv).r; return uNearFar.x * uNearFar.y / max(uNearFar.y - (uNearFar.y - uNearFar.x) * d, 1e-3); }
        // size of the blur circle, as a part of the picture's height
        float circle(float z) { return clamp((abs(z - uFocus) - 1.6) / max(z, 1.0) * 0.036, 0.0, BIG); }
        void main() {
          float z0 = zAt(vUv);
          float c0 = circle(z0);
          vec3 acc = texture2D(uColor, vUv).rgb;
          float sum = 1.0;
          float turn = hash(gl_FragCoord.xy) * 6.2832;
          for (int i = 0; i < ${taps}; i++) {
            float r = sqrt((float(i) + 0.5) / float(${taps})) * BIG;
            float a = turn + float(i) * 2.39996;
            vec2 uv = clamp(vUv + vec2(cos(a) / uAspect, sin(a)) * r, 0.001, 0.999);
            float z = zAt(uv);
            float c = circle(z);
            if (z > z0) c = min(c, c0 * 1.6); // things behind do not spill over a sharp edge
            float w = smoothstep(r - 0.0022, r + 0.0008, c);
            vec3 s = min(texture2D(uColor, uv).rgb, vec3(14.0));
            acc += s * w;
            sum += w;
          }
          gl_FragColor = vec4(acc / sum, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    }));
    lens.frustumCulled = false;
    lens.renderOrder = 2000;
    scene.add(lens);

    // --- shadows from the lamp --------------------------------------------------------------------------------------------------------------------------------------------
    const res = coarse ? 1024 : 2048;
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const lampCam = new THREE.PerspectiveCamera(52, 1, 24, 120);
    lampCam.position.copy(lampAt);
    lampCam.lookAt(3, 7, -2);
    lampCam.updateMatrixWorld();
    lampCam.updateProjectionMatrix();
    u.uShadowMatrix.value.multiplyMatrices(lampCam.projectionMatrix, lampCam.matrixWorldInverse);
    u.uShadowMap.value = depth;
    const flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      for (const q of [target.depthTexture, target, behind, seen, map, depth, flat]) q.dispose();
    };
    scene.add(keeper);

    // the mirror's view: the camera, reflected in the plane of the glass
    const glassN = new THREE.Vector3(0, Math.sin(LID.tilt), Math.cos(LID.tilt));
    const glassP = new THREE.Vector3(0, LID.y, LID.z);
    const k = 2 * glassN.dot(glassP);
    const n = glassN;
    const flip = new THREE.Matrix4().set(
      1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, k * n.x,
      -2 * n.y * n.x, 1 - 2 * n.y * n.y, -2 * n.y * n.z, k * n.y,
      -2 * n.z * n.x, -2 * n.z * n.y, 1 - 2 * n.z * n.z, k * n.z,
      0, 0, 0, 1,
    );
    const ghost = new THREE.PerspectiveCamera();
    ghost.matrixAutoUpdate = false;
    ghost.matrixWorldAutoUpdate = false;
    const size = new THREE.Vector2();
    const focusAt = new THREE.Vector3();
    let frames = 0;

    function update(t) {
      const turned = t * TURN;
      barrel.rotation.x = -turned;
      mid.rotation.x = turned * (84 / 12);
      fly.rotation.y = -t * 11;
      for (let i = 0; i < TEETH; i++) {
        let b = 0;
        let ring = 0;
        for (const a of notes[i]) {
          // where the pin is, measured from the tip of the tooth; it wraps once a turn
          let q = (a + turned) % (Math.PI * 2);
          if (q > Math.PI) q -= Math.PI * 2;
          if (q > -0.03 && q < LET_GO) b = Math.max(b, (q + 0.03) * (RAD + PIN * 0.6));
          else if (q >= LET_GO) {
            const since = (q - LET_GO) / TURN;
            if (since < 2.2) ring += Math.exp(-since * 2.6) * Math.cos(since * lerp(26, 44, i / TEETH));
          }
        }
        bend[i] = b > 0 ? b : 0.3 * clamp(ring, -1, 1);
      }

      const before = renderer.getRenderTarget();
      works.visible = true;
      room.visible = true;
      lens.visible = false;

      renderer.getDrawingBufferSize(size);
      const fresh = target.width !== size.x || target.height !== size.y;
      // the works turn slowly: shadows and mirror take turns, a frame each
      const turnOf = frames++ % 2;

      // shadows
      room.visible = false;
      mirror.visible = false;
      dust.visible = false;
      scene.overrideMaterial = flat;
      renderer.setRenderTarget(map);
      if (fresh || turnOf === 0) renderer.clear();
      if (fresh || turnOf === 0) renderer.render(scene, lampCam);
      scene.overrideMaterial = null;
      dust.visible = true;
      room.visible = true;

      if (fresh) {
        target.setSize(size.x, size.y);
        behind.setSize(Math.max(2, Math.round(size.x * 0.5)), Math.max(2, Math.round(size.y * 0.5)));
      }
      // the mirror
      u.uRes.value.set(behind.width, behind.height);
      ghost.projectionMatrix.copy(camera.projectionMatrix);
      // turned left to right, so that front faces stay front faces; the glass turns it back
      for (const e of [0, 4, 8, 12]) ghost.projectionMatrix.elements[e] *= -1;
      ghost.projectionMatrixInverse.copy(ghost.projectionMatrix).invert();
      ghost.matrixWorld.multiplyMatrices(flip, camera.matrixWorld);
      ghost.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, flip);
      lid.visible = false;
      if (fresh || turnOf === 1) {
        renderer.setRenderTarget(behind);
        renderer.clear();
        renderer.render(scene, ghost);
      }
      lid.visible = true;
      mirror.visible = true;
      // the picture
      u.uRes.value.set(size.x, size.y);
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(before);

      focusAt.set(clamp(camera.position.x * 0.35, -8, 7), AXIS.y + 0.8, TIP - 0.4).applyMatrix4(camera.matrixWorldInverse);
      lens.material.uniforms.uFocus.value = -focusAt.z;
      lens.material.uniforms.uAspect.value = size.x / Math.max(size.y, 1);
      lens.material.uniforms.uNearFar.value.set(camera.near, camera.far);
      works.visible = false;
      room.visible = false;
      lens.visible = true;
    }

    return {
      post: P.post,
      update,
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.043);
        const x = -1 + 7.5 * s;
        const h = 15.8 + 2.4 * Math.sin(t * 0.031 + 0.8);
        look.set(lerp(1.6 + 3.2 * s, 1.8 + 2.0 * s, tall), lerp(6.6, 6.0, tall), lerp(-1.4, 0.4, tall));
        pos.set(lerp(x, 19 + 3.5 * s, tall), h + 9 * tall, lerp(24.5, 27, tall) - 1.5 * Math.cos(t * 0.05));
      },
    };
  },
};
