import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// Inside a wild hive, with the evening sun coming through the wax. One unit is about 2.5 mm: a cell is
// two units wide and a bee five long.
//
// The combs are smooth curved sheets. The cells are not modelled: every pixel follows its own line of
// sight down into the six-sided cell it lands in, and finds a wall, the base, honey, pollen or a wax cap.

const CELL = 2;
const POOL = -15; // honey lying in the bottom of the hollow
const TAU = Math.PI * 2;

const MOODS = {
  // late sun through dark honey
  amber: {
    sun: ['#ffc56a', 3.3], sunAt: [0.13, 0.17], core: ['#ffbe5c', 1.6], mid: ['#e8871c', 0.72], low: ['#5a1f06', 0.32], front: ['#e8b0a0', 0.34], key: ['#ffe0b8', 0.7],
    wax: '#e2a044', cap: '#f0c890', thin: [0.16, 0.62, 2.1], fuzz: '#ffb648', syrup: [0.95, 0.66, 0.32],
    post: { exposure: 1.0, bloom: [0.34, 0.62, 0.95], godRays: { strength: 0.42, threshold: 1.15, tint: '#ffca7a' }, vignette: 0.5, grade: { contrast: 1.15, saturation: 1.05, lift: '#0a0402', gain: '#fffaf0' } },
  },
  // white new comb in a spring orchard: green leaves outside
  spring: {
    sun: ['#fff0c0', 2.7], sunAt: [-0.16, 0.2], core: ['#ffeeb4', 1.45], mid: ['#d2b650', 0.6], low: ['#33521c', 0.34], front: ['#f4e6cc', 0.44], key: ['#ffe9c0', 0.6],
    wax: '#f6dca4', cap: '#fff0d8', thin: [0.08, 0.42, 2.0], fuzz: '#ffd070', syrup: [0.92, 0.84, 0.42],
    post: { exposure: 0.92, bloom: [0.3, 0.62, 0.98], godRays: { strength: 0.36, threshold: 1.15, tint: '#f2f4b0' }, vignette: 0.34, grade: { contrast: 1.13, saturation: 1.05, lift: '#040703', gain: '#fffdf4' } },
  },
  // heather honey at dusk: rose and violet behind, gold within
  heather: {
    sun: ['#ffb08a', 3.0], sunAt: [0.16, 0.12], core: ['#ffc0a8', 1.7], mid: ['#c0587c', 0.68], low: ['#33163f', 0.4], front: ['#b89ae8', 0.5], key: ['#ffc4a8', 0.55],
    wax: '#e8a878', cap: '#efc4a4', thin: [0.16, 0.78, 1.5], fuzz: '#ffb46a', syrup: [0.95, 0.62, 0.6],
    post: { exposure: 1.02, bloom: [0.36, 0.64, 0.95], godRays: { strength: 0.42, threshold: 1.1, tint: '#ffb8a0' }, vignette: 0.42, grade: { contrast: 1.07, saturation: 1.06, lift: '#070310', gain: '#fffaf8' } },
  },
  // full moon at the door, and the honey keeping the day's light
  moon: {
    sun: ['#a8c8ff', 1.7], sunAt: [-0.12, 0.18], core: ['#9cc0ff', 0.9], mid: ['#2c56a8', 0.5], low: ['#081030', 0.3], front: ['#6f94e8', 0.24], key: ['#b8d0ff', 0.5],
    wax: '#b9c2d8', cap: '#d2d8e8', thin: [0.12, 0.5, 1.9], fuzz: '#d8d0ff', syrup: [0.5, 0.66, 1.0], ember: ['#ff8a1c', 1.25],
    post: { exposure: 1.05, bloom: [0.42, 0.66, 0.9], godRays: { strength: 0.4, threshold: 0.95, tint: '#b4ccff' }, vignette: 0.44, grade: { contrast: 1.07, saturation: 1.08, lift: '#02040e', gain: '#fafcff' } },
  },
};

// ------------------------------------------------------------------------------------------------------
// Kit shared by the small-world scenes (dandelion, soap bubbles, moss garden and geode use it too)

// The picture is drawn into a texture and then put on screen through a lens with a shallow depth of field:
// that is what makes a small thing look small. Put the scene's contents into the returned group.
export function createLens({ scene, renderer, camera, focus, blur = 0.03, max = 0.016, dead = 0.04, taps = 34, peak = 14, calm = 0, before, after }) {
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const works = new THREE.Group();
  scene.add(works);
  let sky = null;
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: coarse ? 2 : 4 });
  target.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
  const n = coarse ? Math.round(taps * 0.55) : taps;
  const uniforms = {
    uColor: { value: target.texture }, uDepth: { value: target.depthTexture }, uFocus: { value: 20 }, uAspect: { value: 1 },
    uNearFar: { value: new THREE.Vector2(0.5, 14000) }, uBlur: { value: new THREE.Vector3(blur, max, dead) },
  };
  const lens = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    name: 'Lens', uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uColor;
      uniform sampler2D uDepth;
      uniform float uFocus;
      uniform float uAspect;
      uniform vec2 uNearFar;
      uniform vec3 uBlur; // strength, largest circle (part of the picture's height), sharp zone (part of the focus distance)
      varying vec2 vUv;
      float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
      float zAt(vec2 uv) { float d = textureLod(uDepth, uv, 0.0).r; return uNearFar.x * uNearFar.y / max(uNearFar.y - (uNearFar.y - uNearFar.x) * d, 1e-3); }
      float circle(float z) { return clamp((abs(z - uFocus) - uFocus * uBlur.z) / max(z, 0.5) * uBlur.x, 0.0, uBlur.y); }
      void main() {
        float z0 = zAt(vUv);
        float c0 = circle(z0);
        vec3 acc = textureLod(uColor, vUv, 0.0).rgb;
        float sum = 1.0;
        float turn = hash(gl_FragCoord.xy) * 6.2832;
        for (int i = 0; i < ${n}; i++) {
          float r = sqrt((float(i) + 0.5) / float(${n})) * uBlur.y;
          float a = turn + float(i) * 2.39996;
          vec2 uv = clamp(vUv + vec2(cos(a) / uAspect, sin(a)) * r, 0.001, 0.999);
          float z = zAt(uv);
          float c = circle(z);
          if (z > z0) c = min(c, c0 * 1.6); // things behind do not spill over a sharp edge
          float w = smoothstep(r - 0.0022, r + 0.0008, c);
          vec3 s = min(textureLod(uColor, uv, 0.0).rgb, vec3(${peak.toFixed(1)} / (1.0 + ${calm.toFixed(1)} * r / max(uBlur.y, 1e-4))));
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
  const keeper = new THREE.Object3D();
  keeper.dispose = () => {
    target.depthTexture.dispose();
    target.dispose();
  };
  scene.add(keeper);
  const size = new THREE.Vector2();
  const at = new THREE.Vector3();
  let busy = false;
  lens.onBeforeRender = () => {
    if (busy) return;
    busy = true;
    const back = renderer.getRenderTarget();
    // the composer switches clearing off for its own pass; these pictures each need a clean sheet
    const clears = renderer.autoClear;
    renderer.autoClear = true;
    renderer.getDrawingBufferSize(size);
    if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
    works.visible = true;
    if (sky) sky.visible = true;
    lens.visible = false;
    before?.(size);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(back);
    renderer.autoClear = clears;
    works.visible = false;
    if (sky) sky.visible = false;
    lens.visible = true;
    after?.();
    at.copy(focus).applyMatrix4(camera.matrixWorldInverse);
    uniforms.uFocus.value = Math.max(-at.z, 1);
    uniforms.uAspect.value = size.x / Math.max(size.y, 1);
    uniforms.uNearFar.value.set(camera.near, camera.far);
    busy = false;
  };
  return {
    works, uniforms, coarse,
    hide() {
      works.visible = false;
      if (sky) sky.visible = false;
    },
    // draw the usual sky inside the lens only, not again behind it
    useSky: () => (sky = scene.children.find((o) => o.material?.name === 'Sky') ?? null),
    // what lies behind everything: it takes the place of the usual sky, which main.js then leaves out
    setSky(mesh) {
      sky = mesh;
      sky.frustumCulled = false;
      sky.renderOrder = -999;
      scene.add(sky);
    },
  };
}

// A mirror picture for a level pool: the scene seen from under it.
export function createPoolMirror({ scene, renderer, camera, level, scale = 0.5, hide = [] }) {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const keeper = new THREE.Object3D();
  keeper.dispose = () => target.dispose();
  scene.add(keeper);
  const flip = new THREE.Matrix4().set(1, 0, 0, 0, 0, -1, 0, 2 * level, 0, 0, 1, 0, 0, 0, 0, 1);
  const ghost = new THREE.PerspectiveCamera();
  ghost.matrixAutoUpdate = false;
  ghost.matrixWorldAutoUpdate = false;
  return {
    target,
    texture: target.texture,
    // drawn upside down, so that front faces stay front faces: look it up at 1 - y
    draw(size) {
      const [w, h] = [Math.max(2, Math.round(size.x * scale)), Math.max(2, Math.round(size.y * scale))];
      if (target.width !== w || target.height !== h) target.setSize(w, h);
      ghost.projectionMatrix.copy(camera.projectionMatrix);
      for (const e of [1, 5, 9, 13]) ghost.projectionMatrix.elements[e] *= -1;
      ghost.projectionMatrixInverse.copy(ghost.projectionMatrix).invert();
      ghost.matrixWorld.multiplyMatrices(flip, camera.matrixWorld);
      ghost.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, flip);
      const was = hide.map((o) => o.visible);
      hide.forEach((o) => (o.visible = false));
      renderer.setRenderTarget(target);
      renderer.render(scene, ghost);
      hide.forEach((o, i) => (o.visible = was[i]));
    },
  };
}

// Collects solid shapes into one buffer. Each vertex has a colour and four numbers the shader reads.
export function mesher() {
  const pos = [], nor = [], col = [], inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const put = (x, y, z, nx, ny, nz, c, i) => {
    v.set(x, y, z).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(nx, ny, nz).applyMatrix3(NM);
    const l = v.length() || 1;
    nor.push(v.x / l, v.y / l, v.z / l);
    col.push(c[0], c[1], c[2]);
    inf.push(i[0], i[1] ?? 0, i[2] ?? 0, i[3] ?? 0);
  };
  const api = {
    put,
    get triangles() { return pos.length / 9; },
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
      M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    matrix(m) {
      M = m.clone();
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    // any three.js geometry; colour is a triple or a function of the local point; info likewise
    add(geo, color, info = [0]) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        const q = [p.getX(i), p.getY(i), p.getZ(i)];
        put(...q, n.getX(i), n.getY(i), n.getZ(i), typeof color === 'function' ? color(...q) : color, typeof info === 'function' ? info(...q) : info);
      }
      if (g !== geo) g.dispose();
      geo.dispose();
      return api;
    },
    ball: (x, y, z, rx, ry, rz, color, info, seg = 14) => api.add(new THREE.SphereGeometry(1, seg, Math.max(4, Math.round(seg * 0.7))).scale(rx, ry, rz).translate(x, y, z), color, info),
    lathe: (profile, seg, color, info) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, info),
    // a round tube along points, with a radius (number or function of 0..1)
    tube(pts, radius, color, info = [0], sides = 6) {
      const P = pts.map((p) => new THREE.Vector3(...p));
      const T = P.map((p, i) => P[Math.min(i + 1, P.length - 1)].clone().sub(P[Math.max(i - 1, 0)]).normalize());
      const X = new THREE.Vector3(Math.abs(T[0].y) > 0.9 ? 1 : 0, Math.abs(T[0].y) > 0.9 ? 0 : 1, 0);
      const rings = P.map((p, i) => {
        X.addScaledVector(T[i], -X.dot(T[i])).normalize();
        const Y = new THREE.Vector3().crossVectors(T[i], X);
        const s = i / (P.length - 1);
        const r = typeof radius === 'function' ? radius(s) : radius;
        const c = typeof color === 'function' ? color(s) : color;
        const f = typeof info === 'function' ? info(s) : info;
        return Array.from({ length: sides }, (_, k) => {
          const a = (k / sides) * TAU;
          const n = [X.x * Math.cos(a) + Y.x * Math.sin(a), X.y * Math.cos(a) + Y.y * Math.sin(a), X.z * Math.cos(a) + Y.z * Math.sin(a)];
          return [p.x + n[0] * r, p.y + n[1] * r, p.z + n[2] * r, ...n, c, f];
        });
      });
      for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < sides; k++) {
        const j = (k + 1) % sides;
        for (const q of [rings[i][k], rings[i][j], rings[i + 1][j], rings[i][k], rings[i + 1][j], rings[i + 1][k]]) put(...q);
      }
      return api;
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

// ------------------------------------------------------------------------------------------------------

const AIR = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSun;
  uniform vec3 uCore;
  uniform vec3 uMid;
  uniform vec3 uLow;
  uniform vec3 uFront;
  uniform vec3 uKey;
  uniform vec3 uKeyDir;
  float sq(float x) { return x * x; }
  // light in the hollow, looking along rd: bright where the way out is, dark below and behind
  vec3 hollow(vec3 rd) {
    float s = dot(rd, uSunDir);
    float a = max(s * 0.5 + 0.5, 0.0);
    vec3 c = mix(uLow, uMid, smoothstep(0.35, 0.95, a) * (0.7 + 0.3 * smoothstep(-0.5, 0.4, rd.y)));
    c = mix(c, uCore, smoothstep(0.955, 0.9995, a) * 0.8);
    return c + uSun * (0.22 * exp(-(1.0 - s) * 90.0) + 1.1 * exp(-(1.0 - s) * 900.0));
  }
  vec3 haze(vec3 c, vec3 to) {
    float d = length(to);
    vec3 rd = to / max(d, 1e-3);
    float k = 1.0 - exp(-max(d - 30.0, 0.0) * 0.0052);
    return mix(max(c, 0.0), (hollow(rd) * 0.6 + uMid * 0.06), k);
  }`;

const HEX = /* glsl */ `
  // the cell a point lies in: xy from its middle, zw which cell. Cells are 1 across and stand on a point.
  vec4 cellAt(vec2 p) {
    const vec2 s = vec2(1.0, 1.7320508);
    vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
    vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
    return dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 0.5);
  }
  float hexDist(vec2 p) { p = abs(p); return max(dot(p, vec2(0.5, 0.8660254)), p.x); }
  vec2 hexSide(vec2 p) {
    vec2 a = abs(p);
    float d = dot(a, vec2(0.5, 0.8660254));
    vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    return d > a.x ? s * vec2(0.5, 0.8660254) : vec2(s.x, 0.0);
  }`;

export default {
  id: 'honeycomb',
  title: 'Honeycomb',
  subtitle: 'Evening sun through walls of wax, and the honey slowly letting go',
  swatch: ['#5a1f06', '#ffb03a'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const name = rng.pick(['amber', 'spring', 'heather', 'moon']);
    const P = MOODS[name];
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = new THREE.Vector3(P.sunAt[0], P.sunAt[1], -1).normalize();
    atmo.set({ sunDir, sunColor: P.sun, fog: { density: 0 } });
    const focus = new THREE.Vector3(0, 0, 0);
    const lens = createLens({ scene, renderer, camera, focus, blur: 0.024, max: 0.013, dead: 0.22, taps: 30, before: (size) => {
      u.uRes.value.copy(size);
      mirror.draw(size);
      u.uRes.value.copy(size);
    } });
    const { works, coarse } = lens;
    const u = {
      uTime: atmo.uniforms.uTime, uSunDir: { value: sunDir }, uSun: { value: colour(P.sun) }, uCore: { value: colour(P.core) }, uMid: { value: colour(P.mid) }, uLow: { value: colour(P.low) },
      uFront: { value: colour(P.front) }, uKey: { value: colour(P.key) }, uWax: { value: new THREE.Color(P.wax) }, uCap: { value: new THREE.Color(P.cap) }, uThin: { value: new THREE.Vector3(...P.thin) },
      uEmber: { value: colour(P.ember ?? ['#000000', 0]) }, uFuzz: { value: new THREE.Color(P.fuzz) }, uMirror: { value: null }, uSyrup: { value: new THREE.Vector3(...P.syrup) }, uRes: { value: new THREE.Vector2(1, 1) },
      uRings: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, -100, 0)) },
      // a second, small light from over the eye's shoulder shapes what the sun leaves dark
      uKeyDir: { value: new THREE.Vector3(-P.sunAt[0] * 1.4, 0.7, 1).normalize() },
    };
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader, fragmentShader: NOISE_GLSL + AIR + fragmentShader, ...extra });

    // ---- behind it all: more comb, far out of focus, and the way out
    const back = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader('HiveAir', /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 900.0, 1.0); }`, HEX + /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec3 rd = normalize(vDir);
        vec3 c = hollow(rd);
        vec2 q = rd.xy / max(0.3 - rd.z, 0.2) * 1.3;
        for (int i = 0; i < 2; i++) {
          vec2 g = (q + vec2(0.03 * sin(q.y * 5.0), 0.0)) * (i == 0 ? 15.0 : 26.0);
          vec4 h = cellAt(g);
          float on = dsHash12(h.zw + float(i) * 7.0);
          float disc = 1.0 - smoothstep(0.3, 0.52, hexDist(h.xy));
          c *= 1.0 + disc * (on - 0.42) * (i == 0 ? 0.7 : 0.4) * smoothstep(-0.25, 0.1, rd.y);
        }
        gl_FragColor = vec4(c, 1.0);
      }`, { side: THREE.BackSide, depthTest: false, depthWrite: false }));
    lens.setSky(back);

    // ---- the combs -----------------------------------------------------------------------------------------
    // x runs along a sheet and y up it, both in cells; each hangs like a tongue with a lobed lower edge
    const S = [
      { at: [-17, 4], turn: 1.2, w: 21, top: 24, deep: 31.5, bend: 2.2 },
      { at: [21, -8], turn: -1.16, w: 23, top: 24, deep: 30, bend: 2.6 },
      { at: [-21, -52], turn: 0.98, w: 25, top: 26, deep: 33, bend: 3.0 },
      { at: [25, -66], turn: -0.9, w: 25, top: 28, deep: 34.5, bend: 3.0 },
      { at: [-30, -118], turn: 0.55, w: 29, top: 34, deep: 40, bend: 3.4 },
      { at: [44, -136], turn: -0.5, w: 30, top: 38, deep: 43, bend: 3.4 },
      { at: [2, -168], turn: 0.1, w: 27, top: 50, deep: 32, bend: 3.0 },
    ].map((s, i) => {
      const o = { ...s, i, ph: rng.range(0, TAU), ph2: rng.range(0, TAU), lobes: rng.range(9, 12), seed: rng.range(0, 60) };
      o.dir = [Math.cos(s.turn), -Math.sin(s.turn)]; // the way x runs, in the xz plane
      o.side = [-o.dir[1], o.dir[0]];
      return o;
    });
    const edgeAt = (s, x) => {
      const q = x / s.w;
      return s.top - s.deep * (1 - Math.pow(Math.min(Math.abs(q), 1.2), 3.4)) + 2.1 * Math.abs(Math.sin((x / s.lobes) * Math.PI + s.ph)) + 0.5 * Math.sin(x * 0.9 + s.ph2);
    };
    const midAt = (s, x, y) => {
      const off = s.bend * Math.sin(x * 0.12 + s.ph) + 0.9 * Math.sin(x * 0.27 + y * 0.12 + s.ph2) + 0.02 * (s.top - y) * Math.sin(s.ph);
      return [s.at[0] + s.dir[0] * x * CELL + s.side[0] * off, y * CELL, s.at[1] + s.dir[1] * x * CELL + s.side[1] * off];
    };
    const thickAt = (s, x, y) => CELL * (0.12 + 1.25 * smoothstep(-0.5, 8, y - edgeAt(s, x)));
    const frame = (s, x, y, side) => {
      const e = 0.05;
      const a = new THREE.Vector3(...midAt(s, x + e, y)).sub(new THREE.Vector3(...midAt(s, x - e, y))).normalize();
      const b = new THREE.Vector3(...midAt(s, x, y + e)).sub(new THREE.Vector3(...midAt(s, x, y - e))).normalize();
      const n = new THREE.Vector3().crossVectors(a, b).normalize().multiplyScalar(side);
      const p = new THREE.Vector3(...midAt(s, x, y)).addScaledVector(n, thickAt(s, x, y));
      return { p, a, b, n };
    };
    {
      const pos = [], nor = [], tan = [], uv = [], sheet = [], idx = [];
      const [nx, ny] = coarse ? [34, 26] : [48, 34];
      for (const s of S) for (const side of [1, -1]) {
        const base = pos.length / 3;
        for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
          const x = lerp(-s.w - 1, s.w + 1, i / nx);
          const lo = edgeAt(s, x) - 1.6;
          const y = lerp(lo, Math.max(s.top + 1, lo + 0.5), Math.pow(j / ny, 1.25));
          const f = frame(s, x, y, side);
          pos.push(f.p.x, f.p.y, f.p.z);
          nor.push(f.n.x, f.n.y, f.n.z);
          tan.push(f.a.x, f.a.y, f.a.z);
          uv.push(x, y, thickAt(s, x, y) / CELL);
          sheet.push(s.i, s.seed + (side > 0 ? 0 : 31));
        }
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const a = base + j * (nx + 1) + i;
          const q = [a, a + 1, a + nx + 2, a, a + nx + 2, a + nx + 1];
          idx.push(...(side > 0 ? q : q.reverse()));
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
      g.setAttribute('aCell', new THREE.Float32BufferAttribute(uv, 3));
      g.setAttribute('aSheet', new THREE.Float32BufferAttribute(sheet, 2));
      g.setIndex(idx);
      const edges = S.map((s) => `if (i == ${s.i}) return ${s.top.toFixed(3)} - ${s.deep.toFixed(3)} * (1.0 - pow(max(abs(x / ${s.w.toFixed(3)}), 1e-3), 3.4)) + 2.1 * abs(sin(x * ${(Math.PI / s.lobes).toFixed(5)} + ${s.ph.toFixed(4)})) + 0.5 * sin(x * 0.9 + ${s.ph2.toFixed(4)});`).join('\n');
      const comb = new THREE.Mesh(g, shader('HiveComb', /* glsl */ `
        attribute vec3 aTan;
        attribute vec3 aCell;
        attribute vec2 aSheet;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vT;
        varying vec3 vCell;
        flat varying vec2 vSheet;
        void main() {
          vWorld = position;
          vN = normal;
          vT = aTan;
          vCell = aCell;
          vSheet = aSheet;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`, HEX + /* glsl */ `
        uniform vec3 uWax;
        uniform vec3 uCap;
        uniform vec3 uThin;
        uniform vec3 uEmber;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vT;
        varying vec3 vCell;
        flat varying vec2 vSheet;
        float edgeAt(int i, float x) {
          ${edges}
          return 0.0;
        }
        void main() {
          vec3 to = vWorld - cameraPosition;
          vec3 R = to / max(length(to), 1e-3);
          vec3 N = normalize(vN);
          vec3 T = normalize(vT - N * dot(vT, N));
          vec3 B = cross(N, T) * (dot(cross(N, T), vec3(0.0, 1.0, 0.0)) < 0.0 ? -1.0 : 1.0);
          vec2 uv = vCell.xy;
          float px = max(length(dFdx(uv)), length(dFdy(uv)));
          uv += 0.13 * (vec2(dsNoise(uv * 0.9 + vSheet.y), dsNoise(uv * 0.9 + 40.0 + vSheet.y)) - 0.5);
          vec4 h = cellAt(uv);
          vec2 p = h.xy;
          vec2 mid = uv - p;
          int si = int(vSheet.x + 0.5);
          float over = mid.y - edgeAt(si, mid.x);
          if (over < 0.0) discard;
          float hd = hexDist(p);
          vec2 sd = hexSide(p);
          float r1 = dsHash12(h.zw * 1.37 + vSheet.y);
          float r2 = dsHash12(h.zw * 2.71 + vSheet.y + 9.0);

          // what the bees have put here: capped stores above, open honey, then pollen, then empty new comb
          float store = over * 0.05 + (dsNoise(h.zw * 0.16 + vSheet.y) - 0.5) * 1.9 + (r1 - 0.5) * 0.45 + 0.2;
          int kind = 0;                                   // empty
          if (store > 0.36 && over > 1.6) kind = 1;       // honey
          if (store > 0.92 && over > 2.5) kind = 2;       // capped
          if (kind == 0 && over > 3.0 && dsNoise(h.zw * 0.23 + vSheet.y + 50.0) > 0.6 && r2 > 0.3) kind = 3; // pollen
          if (kind == 0 && r2 > 0.86 && over > 2.0) kind = 1;

          float wall = 0.062 + 0.02 * (dsNoise(uv * 3.1) - 0.5);
          float a = 0.5 - wall;
          float D = max(vCell.z * 0.93, 0.12);
          vec3 d = vec3(dot(R, T), dot(R, B), max(-dot(R, N), 0.06));
          vec3 L = vec3(dot(uSunDir, T), dot(uSunDir, B), dot(uSunDir, N));
          vec3 K = vec3(dot(uKeyDir, T), dot(uKeyDir, B), dot(uKeyDir, N));
          // light that comes through from the far side
          float through = 0.16 + 0.84 * smoothstep(-0.55, 0.75, -L.z);
          float bright = 0.75 + 0.5 * dsNoise(uv * 0.21 + vSheet.y * 3.0);
          float toward = max(dot(R, uSunDir), 0.0);
          float beam = 0.24 + 1.05 * toward * toward * toward * toward * toward * toward;
          vec3 lit = beam * (uCore * 0.5 + uMid * 0.45 + uSun * 0.05) * through * bright;
          vec3 front = uFront * (0.55 + 0.45 * N.y) + hollow(N) * 0.35;
          float away = 1.0 / (1.0 + 0.0016 * dot(to, to) * 0.12);
          vec3 key = uKey * max(K.z, 0.0) + uSun * 0.5 * max(L.z, 0.0);

          // walk down the line of sight
          vec2 n0 = vec2(1.0, 0.0), n1 = vec2(0.5, 0.8660254), n2 = vec2(-0.5, 0.8660254);
          vec3 dn = vec3(dot(d.xy, n0), dot(d.xy, n1), dot(d.xy, n2));
          vec3 pn = vec3(dot(p, n0), dot(p, n1), dot(p, n2));
          vec3 sn = vec3(dn.x < 0.0 ? -1.0 : 1.0, dn.y < 0.0 ? -1.0 : 1.0, dn.z < 0.0 ? -1.0 : 1.0);
          vec3 tn = max((a * sn - pn) / (sn * max(abs(dn), vec3(1e-3))), 0.0);
          float tw = min(tn.x, min(tn.y, tn.z));
          vec2 wn = tw == tn.x ? n0 * sn.x : (tw == tn.y ? n1 * sn.y : n2 * sn.z);
          float level = kind == 1 ? min(0.1 + 0.3 * r2, D * 0.55) : (kind == 3 ? D * (0.35 + 0.3 * r2) : D);
          float tl = level / d.z;
          vec3 inside;
          vec3 amber = exp(-uThin * 1.0);
          if (kind == 2) {
            // capped: a pale, slightly crumpled lid
            vec2 g = vec2(dsNoise(uv * 5.0 + 3.0) - dsNoise(uv * 5.0 + vec2(3.35, 3.0)), dsNoise(uv * 5.0 + 3.0) - dsNoise(uv * 5.0 + vec2(3.0, 3.35)));
            vec3 q = normalize(vec3(p * 0.95 * smoothstep(0.1, 0.45, hd) + g * 0.6, 0.75));
            float f = max(dot(q, K), 0.0);
            float air = smoothstep(0.35, 0.75, dsNoise(uv * 1.6 + r1 * 40.0));
            inside = uCap * (uKey * f * 1.15 + front * (0.6 + 0.4 * q.z) + uSun * 0.5 * max(dot(q, L), 0.0));
            inside += uCap * lit * mix(amber, vec3(1.0), 0.3) * (0.2 + 0.16 * air) * (1.0 - 0.5 * smoothstep(0.2, 0.46, hd));
            vec3 hv = normalize(K - d * vec3(1.0, 1.0, -1.0));
            inside += uKey * pow(max(dot(q, hv), 0.0), 24.0) * 0.16;
            inside *= 1.0 - 0.45 * smoothstep(a - 0.09, a, hd);
          } else {
          // what lies at the bottom of the cell and what the wall shows are both worked out near the line
          // where they meet, and blended over a pixel
          float soft = clamp(px * 0.8 / max(length(d.xy), 0.12), 0.004, 0.3);
          float low = smoothstep(-soft, soft, tw - tl);
          vec3 floorCol = vec3(0.0);
          vec3 wallCol = vec3(0.0);
          if (low > 0.0) {
            vec2 q = p + d.xy * min(tl, tw);
            float qd = hexDist(q);
            vec2 qs = hexSide(q);
            if (kind == 1) {
              // honey: lit from behind through its own depth, a rim of meniscus, and a bright skin
              float men = smoothstep(a - 0.2, a, qd);
              vec3 nn = normalize(vec3(-qs * men * men * 1.5 + 0.12 * (vec2(dsNoise(q * 3.0 + r1 * 30.0), dsNoise(q * 3.0 + r2 * 30.0)) - 0.5), 1.0));
              float deep = (D - level) * (0.8 + 0.5 * r1) + 0.3 * length(d.xy);
              vec3 amb = exp(-uThin * (0.4 + deep * 1.15));
              float pool = 0.6 + 0.75 * smoothstep(0.42, -0.1, length(q - 0.3 * L.xy * vec2(-1.0)));
              inside = lit * amb * pool * (1.3 - 0.5 * men) + uFront * amb * 0.22;
              inside += uEmber * exp(-uThin * (0.3 + 0.7 * r1 + 0.7 * men + 0.5 * (1.0 - pool))) * (0.25 + 0.75 * (1.0 - men)) * pool * (0.25 + 0.7 * bright);
              vec3 rf = reflect(vec3(d.xy, -d.z), nn);
              vec3 rw = T * rf.x + B * rf.y + N * rf.z;
              float fr = 0.035 + 0.7 * pow(1.0 - clamp(dot(nn, vec3(-d.xy, d.z)), 0.0, 1.0), 5.0);
              inside += hollow(rw) * fr;
              // the window of light, twice
                            float w1 = pow(max(dot(rf, K), 0.0), 220.0);
              inside += uKey * w1 * 5.0 + uSun * pow(max(dot(rf, L), 0.0), 160.0) * 1.8;
              inside += uKey * men * men * 0.2 * max(dot(-qs, K.xy), 0.0);
            } else if (kind == 3) {
              vec3 pc = r1 < 0.35 ? vec3(0.95, 0.42, 0.06) : (r1 < 0.65 ? vec3(0.95, 0.68, 0.16) : (r1 < 0.85 ? vec3(0.62, 0.2, 0.06) : vec3(0.86, 0.72, 0.42)));
              float gr = dsNoise(q * 14.0 + r1 * 90.0) * 0.6 + dsNoise(q * 31.0) * 0.4;
              inside = pc * (front * 0.75 + key * 0.5 + lit * 0.12) * (0.45 + 0.8 * gr) * (1.0 - 0.5 * smoothstep(a - 0.2, a, qd));
            } else {
              // the base: three leaning facets, thin enough to glow
              float fa = q.y > abs(q.x) * 0.57735 ? 1.0 : (q.x > 0.0 ? 0.86 : 0.72);
              float seam = min(abs(q.x) + max(q.y, 0.0) * 9.0, abs(q.y - abs(q.x) * 0.57735));
              inside = lit * uWax * 1.25 * fa * (0.62 + 0.38 * smoothstep(0.0, 0.06, seam)) * (1.0 - 0.35 * smoothstep(a - 0.15, a, qd));
              inside += uWax * front * 0.14;
              if (r1 > 0.72) inside *= 0.62; // someone is at home on the other side
            }
            floorCol = inside;
          }
          if (low < 1.0) {
            // a wall
            float z = d.z * min(tw, tl);
            vec3 nn = vec3(-wn, 0.0);
            vec3 c = uWax;
            float mouth = exp(-z * 1.9);
            float nearBase = exp(-(D - z) * (kind == 1 ? 1.2 : 1.7));
            vec3 g = lit * mix(vec3(1.0), amber, kind == 1 ? 0.9 : 0.35 + 0.4 * r1);
            inside = c * (front * (0.12 + 0.75 * mouth) + g * (0.24 + 0.75 * nearBase));
            // sun or lamp reaching in past the mouth of the cell
            if (K.z > 0.05) {
              vec2 o = p + d.xy * tw + K.xy / K.z * z;
              inside += c * uKey * max(dot(nn, K), 0.0) * (1.0 - smoothstep(a - 0.05, a + 0.05, hexDist(o)));
            }
            if (L.z > 0.05) {
              vec2 o = p + d.xy * tw + L.xy / L.z * z;
              inside += c * uSun * 0.6 * max(dot(nn, L), 0.0) * (1.0 - smoothstep(a - 0.04, a + 0.04, hexDist(o)));
            }
            inside *= 0.86 + 0.28 * dsNoise(vec2(dot(p + d.xy * tw, vec2(-wn.y, wn.x)) * 9.0, z * 4.0));
            inside *= 0.8 + 0.2 * abs(dot(wn, vec2(0.6, 0.8)));
            wallCol = inside;
          }
          inside = mix(wallCol, floorCol, low);
          }
          // the rim, rounded and thick
          float x = clamp((hd - a) / max(0.5 - a, 1e-3), 0.0, 1.0);
          vec3 rn = normalize(vec3(-sd * (1.0 - x) * 1.1, 0.55 + 0.45 * x) + vec3(0.25 * (dsNoise(uv * 7.0) - 0.5), 0.25 * (dsNoise(uv * 7.0 + 9.0) - 0.5), 0.0));
          vec3 rim = uWax * 1.05 * (front * (0.6 + 0.4 * rn.z) + uKey * max(dot(rn, K), 0.0) + uSun * 0.6 * max(dot(rn, L), 0.0));
          rim += uWax * lit * mix(amber, vec3(1.0), 0.45) * (0.26 + 0.12 * dsNoise(uv * 2.0));
          vec3 hv = normalize(K + vec3(-d.xy, d.z));
          rim += uKey * pow(max(dot(rn, hv), 0.0), 40.0) * 0.45;
          // new wax at the growing edge is thin, pale and lets the light straight through
          float young = 1.0 - smoothstep(0.0, 3.5, over);
          rim = mix(rim, rim * 1.15 + uCap * lit * 0.5, young);
          inside = mix(inside, inside + uCap * lit * 0.3, young);
          vec3 c = mix(inside, rim, smoothstep(a - max(px * 0.8, 0.012), a + max(px * 0.8, 0.012), hd));
          // too far off to see cells: their average
          vec3 mean = kind == 2 ? uCap * (front * 0.7 + lit * 0.24) : (kind == 1 ? lit * exp(-uThin * 0.9) + uEmber * exp(-uThin * 0.35) * 0.7 : uWax * (front * 0.3 + lit * 0.5));
          c = mix(c, mean, smoothstep(0.3, 1.1, px) * 0.85);
          c *= mix(1.0, 0.72, smoothstep(16.0, 34.0, over)); // up under the roof
          gl_FragColor = vec4(haze(c, to), 1.0);
        }`));
      comb.frustumCulled = false;
      works.add(comb);
    }

    // ---- honey letting go ---------------------------------------------------------------------------------------
    // each drip hangs from the lowest cell of a lobe: a bead that swells, a thread that thins, a fall
    const lobeFoot = (s, near) => {
      let best = [0, 1e9];
      for (let x = near - s.lobes * 0.5; x < near + s.lobes * 0.5; x += 0.25) {
        const y = edgeAt(s, x);
        if (y < best[1]) best = [x, y];
      }
      return new THREE.Vector3(...midAt(s, best[0], best[1] + 0.35));
    };
    const drips = [[S[0], 9, 17], [S[2], 1, 23], [S[1], -5, 19], [S[1], 3, 26]].map(([s, x, period], i) => ({ top: lobeFoot(s, x), period, off: i * 5.3 + 3, r: [0.6, 0.7, 0.62, 0.5][i] }));
    const dripGeo = new THREE.InstancedBufferGeometry();
    {
      const g = new THREE.CylinderGeometry(1, 1, 1, 14, 44, true).translate(0, 0.5, 0);
      for (const k of ['position', 'normal']) dripGeo.setAttribute(k, g.attributes[k]);
      dripGeo.setIndex(g.index);
    }
    const dripAt = new THREE.InstancedBufferAttribute(new Float32Array(drips.length * 2 * 4), 4);
    const dripHow = new THREE.InstancedBufferAttribute(new Float32Array(drips.length * 2 * 4), 4);
    dripGeo.setAttribute('aAt', dripAt);
    dripGeo.setAttribute('aHow', dripHow); // length, bead radius, thread radius, 1 when it has let go
    dripGeo.instanceCount = drips.length * 2;
    const drip = new THREE.Mesh(dripGeo, shader('HiveDrip', /* glsl */ `
      attribute vec4 aAt;
      attribute vec4 aHow;
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vR;
      float radius(float y) {
        float len = aHow.x, bead = aHow.y;
        // y runs down from the wax; the bead is a round drop with a long neck
        float q = clamp((len - y) / max(bead, 1e-3), 0.0, 40.0); // bead radii above the lowest point
        float ball = q < 1.0 ? sqrt(max(1.0 - (1.0 - q) * (1.0 - q), 0.0)) : exp(-(q - 1.0) * (q - 1.0) * 0.42);
        float neck = aHow.z * (1.0 + 2.6 * exp(-y * 1.7)) * smoothstep(0.0, 0.4, q);
        return max(ball * bead, neck * (1.0 - aHow.w));
      }
      void main() {
        float s = position.y;
        s = s * s * (1.6 - 0.6 * s); // more rings near the bead at the foot
        s = 1.0 - s;
        float y = s * aHow.x;
        float r = radius(y);
        float e = 0.02;
        float slope = (radius(min(y + e, aHow.x)) - radius(max(y - e, 0.0))) / (2.0 * e);
        vec2 c = position.xz;
        vN = normalize(vec3(c.x, clamp(slope, -6.0, 6.0), c.y));
        vec3 w = aAt.xyz + vec3(c.x * r, -y, c.y * r);
        vWorld = w;
        vR = r;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`, /* glsl */ `
      uniform vec3 uThin;
      uniform vec3 uEmber;
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vR;
      void main() {
        vec3 to = vWorld - cameraPosition;
        vec3 V = -to / max(length(to), 1e-3);
        vec3 N = normalize(vN);
        float nv = clamp(dot(N, V), 0.0, 1.0);
        vec3 bent = refract(-V, N, 0.67);
        bent.xy *= -1.0; // a drop turns the view round
        vec3 c = (hollow(normalize(bent + vec3(0.0, 0.0, 1e-4))) * 1.5 + uCore * 0.35) * exp(-uThin * (0.12 + 0.85 * nv * min(vR * 1.6, 1.0)));
        c += uEmber * exp(-uThin * 0.4) * 0.6;
        vec3 R = reflect(-V, N);
        c += hollow(R) * (0.04 + 0.6 * pow(1.0 - nv, 5.0));
        c += uKey * pow(max(dot(R, uKeyDir), 0.0), 120.0) * 6.0;
        gl_FragColor = vec4(haze(c, to), 1.0);
      }`, { side: THREE.DoubleSide }));
    drip.frustumCulled = false;
    works.add(drip);
    addUpdater((t) => {
      drips.forEach((d, i) => {
        const cyc = (t + d.off * 3) / d.period;
        const n = Math.floor(cyc);
        const f = cyc - n;
        const reach = d.top.y - POOL;
        const grow = smoothstep(0, 0.8, f);
        const len = 0.5 + d.r * 2 + reach * 0.42 * Math.pow(f / 0.8, 3);
        const gone = f > 0.8;
        const bead = d.r * (0.45 + 0.55 * grow);
        dripAt.setXYZW(i * 2, d.top.x, d.top.y, d.top.z, 0);
        const s = (f - 0.8) * d.period;
        // what stays behind draws back up
        const left = gone ? 0.5 + d.r * 2 + reach * 0.42 * Math.exp(-s * 2.2) : len;
        dripHow.setXYZW(i * 2, left, gone ? d.r * 0.45 : bead, d.r * lerp(0.3, 0.1, grow) + (gone ? 0.02 : 0), 0);
        const fall = reach * 0.42 + 0.5 + d.r * 2 + 9 * s * s + 3 * s;
        if (gone && fall < reach + 1.5) {
          dripAt.setXYZW(i * 2 + 1, d.top.x, d.top.y - fall + bead * 3.2, d.top.z, 0);
          dripHow.setXYZW(i * 2 + 1, bead * 3.2, bead, 0, 1);
        } else dripHow.setXYZW(i * 2 + 1, 0.001, 0, 0, 1);
        // when the last one reached the pool
        const drop = Math.sqrt(Math.max(reach * 0.58 / 9, 0)) * 0.9;
        const hit = (n + 0.8) * d.period + drop;
        const now = cyc * d.period;
        u.uRings.value[i].set(d.top.x, d.top.z, now > hit ? now - hit : now - hit + d.period, d.r);
      });
      dripAt.needsUpdate = true;
      dripHow.needsUpdate = true;
    });

    // ---- the pool ---------------------------------------------------------------------------------------------------
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(700, 700).rotateX(-Math.PI / 2).translate(0, POOL, -200), shader('HivePool', /* glsl */ `
      varying vec3 vWorld;
      void main() { vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
      uniform sampler2D uMirror;
      uniform vec2 uRes;
      uniform vec4 uRings[4];
      uniform vec3 uSyrup;
      uniform vec3 uThin;
      uniform vec3 uEmber;
      varying vec3 vWorld;
      void main() {
        vec3 to = vWorld - cameraPosition;
        float dist = max(length(to), 1e-3);
        vec3 V = -to / dist;
        vec2 p = vWorld.xz;
        vec2 g = vec2(dsNoise(p * 0.07 + uTime * 0.05), dsNoise(p * 0.07 + 30.0 - uTime * 0.04)) - 0.5;
        g += 0.45 * (vec2(dsNoise(p * 0.21 - uTime * 0.07), dsNoise(p * 0.21 + 17.0 + uTime * 0.06)) - 0.5);
        g *= 0.09;
        for (int i = 0; i < 4; i++) {
          vec2 o = p - uRings[i].xy;
          float r = max(length(o), 0.05);
          float age = uRings[i].z;
          float at = 3.4 * age;
          float w = exp(-sq((r - at) / (1.6 + age * 0.5))) * exp(-age * 0.42) * uRings[i].w;
          g += o / r * sin((r - at) * 2.1) * w * 0.34;
        }
        vec3 N = normalize(vec3(g.x, 1.0, g.y));
        vec2 uv = gl_FragCoord.xy / max(uRes, vec2(1.0));
        uv += vec2(N.x, N.z * 0.8) * 0.36 / (1.0 + dist * 0.012);
        vec3 m = textureLod(uMirror, clamp(vec2(uv.x, 1.0 - uv.y), 0.002, 0.998), 0.0).rgb;
        float nv = max(dot(N, V), 0.0);
        float fr = 0.05 + 0.95 * pow(1.0 - nv, 2.6);
        // light sinks into honey and comes back as amber
        vec3 deep = (hollow(normalize(vec3(-V.x, 0.12, -V.z))) * 0.55 + uFront * 0.12) * exp(-uThin * (0.7 + 1.1 * nv)) + uEmber * exp(-uThin * 0.5) * 0.3;
        vec3 c = deep * 0.32 + m * (0.16 + 0.84 * fr) * uSyrup;
        c += uSun * pow(max(dot(reflect(-V, N), uSunDir), 0.0), 260.0) * 0.8;
        gl_FragColor = vec4(haze(c, to * 0.45), 1.0);
      }`));
    pool.frustumCulled = false;
    works.add(pool);

    // ---- bees ---------------------------------------------------------------------------------------------------------
    // built facing +x, standing on y = 0. aInfo: kind, leg (1 to 6), how far down the leg, spare
    const BODY = 1, FUR = 2, EYE = 3, LEG = 4, LOAD = 5;
    const beeGeo = (() => {
      const m = mesher();
      const dark = [0.05, 0.028, 0.016];
      const high = 1.25;
      // abdomen: five overlapping plates that taper to a point
      const abd = [];
      for (let i = 0; i <= 26; i++) {
        const s = i / 26;
        const r = 0.92 * Math.pow(Math.sin(Math.PI * Math.min(0.12 + s * 0.88, 1)), 0.62) * (1 - 0.18 * s) * (0.965 + 0.05 * ((s * 5.2) % 1));
        abd.push([Math.max(r, 0.001), s * 3.05]);
      }
      m.at(0.12, high + 0.05, 0, 0, 0, Math.PI / 2 + 0.1);
      m.add(new THREE.LatheGeometry(abd.map(([r, y]) => new THREE.Vector2(r, y)), 20), dark, (x, y) => [BODY, 0, y / 3.05, 1]);
      m.at();
      m.ball(0.78, high + 0.12, 0, 0.86, 0.82, 0.85, dark, [BODY, 0, 0, 0], 14);
      m.ball(1.8, high - 0.12, 0, 0.42, 0.56, 0.66, dark, [BODY, 0, 0, 0], 12);
      for (const s of [-1, 1]) {
        m.at(1.82, high - 0.02, s * 0.47, 0, -s * 0.25, 0);
        m.ball(0, 0, 0, 0.3, 0.5, 0.25, [0.03, 0.016, 0.012], [EYE], 12);
        m.at();
        m.tube([[2.12, high + 0.05, s * 0.14], [2.42, high + 0.42, s * 0.34], [2.95, high + 0.2, s * 0.6], [3.3, high - 0.05, s * 0.72]], 0.055, dark, [BODY], 5);
        m.tube([[2.1, high - 0.42, s * 0.14], [2.2, high - 0.72, s * 0.08]], 0.09, dark, [BODY], 5);
        // legs: out and up to the knee, then down to the wax
        [[1.35, 0.9, 1.25, 1.95], [0.72, 1.15, 0.5, 2.1], [0.2, 1.25, -1.15, 1.95]].forEach(([x0, zk, x1, z1], k) => {
          const id = k * 2 + (s > 0 ? 1 : 0) + 1;
          const knee = [(x0 + x1) / 2 + (k === 2 ? -0.35 : 0.1), high + 0.18, s * zk];
          const shin = [lerp(knee[0], x1, 0.62), 0.42, s * lerp(zk, z1, 0.62)];
          m.tube([[x0, high - 0.35, s * 0.42], knee, shin, [x1, 0.03, s * z1], [x1 + 0.3 * (k === 2 ? -1 : 1), 0.02, s * (z1 + 0.12)]], (q) => lerp(k === 2 ? 0.14 : 0.105, 0.045, q), [0.09, 0.045, 0.02], (q) => [LEG, id, q], 5);
          if (k === 2) m.ball(shin[0] + 0.12, shin[1] + 0.32, shin[2] - s * 0.05, 0.27, 0.34, 0.22, [0.95, 0.5, 0.07], [LOAD, id, 0.55], 9);
        });
      }
      // fur: single tapering hairs
      const hair = (px, py, pz, nx, ny, nz, len, wide, c) => {
        const l = Math.hypot(nx, ny, nz) || 1;
        const [a, b, d] = [nx / l, ny / l, nz / l];
        const s = [b * 0.6 - d, d - a * 0.6, a - b];
        const k = wide / (Math.hypot(...s) || 1);
        m.put(px - s[0] * k, py - s[1] * k, pz - s[2] * k, a, b, d, c, [FUR, 0, 0, 0]);
        m.put(px + s[0] * k, py + s[1] * k, pz + s[2] * k, a, b, d, c, [FUR, 0, 0, 0]);
        m.put(px + a * len, py + b * len, pz + d * len, a, b, d, c, [FUR, 0, 1, 0]);
      };
      const tuft = (n, cx, cy, cz, rx, ry, rz, len, lean, shade, keep = () => true) => {
        for (let i = 0; i < n; i++) {
          const y = 1 - (2 * (i + 0.5)) / n;
          const r = Math.sqrt(1 - y * y);
          const a = i * 2.39996;
          const q = [Math.cos(a) * r, y, Math.sin(a) * r];
          if (!keep(...q)) continue;
          const j = () => rng.range(-0.28, 0.28);
          const k = rng.range(0.7, 1.15);
          hair(cx + q[0] * rx, cy + q[1] * ry, cz + q[2] * rz, q[0] / rx + lean + j(), q[1] / ry + j(), q[2] / rz + j(), len * k, 0.021, shade.map((v) => v * k));
        }
      };
      const f = coarse ? 0.5 : 1;
      tuft(1250 * f, 0.78, high + 0.12, 0, 0.84, 0.8, 0.83, 0.42, -0.25, [0.92, 0.55, 0.17], (x, y) => y > -0.6);
      tuft(330 * f, 1.8, high - 0.12, 0, 0.42, 0.56, 0.6, 0.24, 0.1, [0.85, 0.55, 0.2], (x, y, z) => Math.abs(z) < 0.72);
      // bands of short hair where one plate meets the next
      for (let b = 0; b < 5; b++) {
        const s = 0.07 + b * 0.19;
        const r = 0.92 * Math.pow(Math.sin(Math.PI * Math.min(0.12 + s * 0.88, 1)), 0.62) * (1 - 0.18 * s);
        for (let i = 0; i < 95 * f; i++) {
          const a = rng.range(0, TAU);
          const x = 0.12 - s * 3.04 + rng.range(-0.09, 0.09);
          hair(x, high + 0.05 - s * 0.3 + Math.sin(a) * r, Math.cos(a) * r, -1.5, Math.sin(a), Math.cos(a), rng.range(0.16, 0.3), 0.018, [0.95, 0.66, 0.3]);
        }
      }
      return m.geometry();
    })();
    const walkers = [
      // sheet, side, middle x and y above the edge, roaming, pace, phase
      [0, 1, 1.2, 9.5, 1.15, 0.13, 0.4], [0, 1, 8, 13, 1.6, -0.09, 2.2], [0, 1, 7.0, 4, 1.0, 0.13, 4.1], [1, -1, 2.5, 8, 1.6, 0.1, 1.2], [1, -1, -3.5, 4.5, 1.6, -0.12, 3.4], [1, -1, -5, 11, 2.0, 0.08, 5.2],
      [2, 1, -3, 5, 2.6, 0.08, 0.9], [2, 1, 5, 9, 2.4, -0.07, 2.9], [2, 1, -11, 12, 2.4, 0.08, 4.4], [3, -1, 2, 6, 2.6, 0.07, 1.8], [3, -1, -8, 9, 2.4, -0.08, 3.9], [3, -1, 9, 13, 2.2, 0.08, 0.2], [0, 1, 13, 7, 2.0, 0.08, 1.1], [1, -1, 6, 13, 1.6, 0.09, 2.7],
    ];
    const flyers = coarse ? 4 : 6;
    const N = walkers.length + flyers;
    const bees = new THREE.InstancedMesh(beeGeo, shader('HiveBee', /* glsl */ `
      attribute vec3 color;
      attribute vec4 aInfo;
      attribute vec4 aLife; // stride, in the air, phase, size
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec3 p = position;
        if (aInfo.y > 0.5) {
          // tripod gait: three legs down while the other three swing
          float leg = aInfo.y - 1.0;
          float side = mod(leg, 2.0);
          float pair = floor(leg * 0.5);
          float ph = aLife.x + 3.14159 * mod(side + pair, 2.0);
          float foot = aInfo.z * aInfo.z;
          p.x += foot * 0.42 * cos(ph) * (1.0 - aLife.y);
          p.y += foot * 0.36 * max(sin(ph), 0.0) * (1.0 - aLife.y);
          p.y += aLife.y * foot * 0.55;
          p.x -= aLife.y * foot * 0.7;
          p.z *= 1.0 - aLife.y * foot * 0.35;
        }
        float tail = smoothstep(0.0, -3.0, p.x);
        p.y += tail * (0.05 * sin(uTime * 2.6 + aLife.z) - 0.35 * aLife.y);
        vColor = color;
        vInfo = aInfo;
        vec4 w = instanceMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        vN = mat3(instanceMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, /* glsl */ `
      uniform vec3 uFuzz;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vColor;
      varying vec4 vInfo;
      void main() {
        vec3 to = vWorld - cameraPosition;
        vec3 V = -to / max(length(to), 1e-3);
        vec3 N = vN / max(length(vN), 1e-4);
        if (vInfo.x > 1.5 && vInfo.x < 2.5) {} else if (dot(N, V) < 0.0) N = -N;
        float nv = clamp(dot(N, V), 0.0, 1.0);
        float into = max(dot(-V, uSunDir), 0.0);
        vec3 amb = hollow(N) * 0.5 + uFront * (0.6 + 0.4 * N.y);
        float key = max(dot(N, uKeyDir), 0.0);
        float sun = max(dot(N, uSunDir), 0.0);
        vec3 c;
        if (vInfo.x > 1.5 && vInfo.x < 2.5) {
          // a hair lets light through towards the eye
          vec3 f = vColor * uFuzz * 1.25;
          c = f * (amb * 0.8 + uKey * (0.25 + 0.75 * key) * 1.25 + uSun * (0.16 * sun + 0.34 * pow(into, 3.0) * vInfo.z)) * (0.3 + 0.9 * vInfo.z);
        } else {
          vec3 b = vColor;
          float gloss = 0.5;
          if (vInfo.w > 0.5) {
            float s = vInfo.z * 5.2;
            float band = smoothstep(0.18, 0.3, fract(s)) * (1.0 - smoothstep(0.62, 0.78, fract(s)));
            b = mix(vec3(0.045, 0.022, 0.012), vec3(0.72, 0.27, 0.035), band * (1.0 - smoothstep(0.55, 0.95, vInfo.z)));
          }
          if (vInfo.x > 4.5) { b = vColor * (0.6 + 0.7 * dsNoise3(vWorld * 7.0)); gloss = 0.05; }
          if (vInfo.x > 2.5 && vInfo.x < 3.5) gloss = 1.3;
          vec3 R = reflect(-V, N);
          c = b * (amb + uKey * key + uSun * 0.5 * sun);
          c += hollow(R) * gloss * (0.05 + 0.55 * pow(1.0 - nv, 4.0));
          c += uKey * gloss * pow(max(dot(R, uKeyDir), 0.0), 46.0) * 1.1;
          c += vec3(0.5, 0.2, 0.04) * uSun * 0.1 * pow(1.0 - nv, 2.0) * into;
        }
        gl_FragColor = vec4(haze(c, to), 1.0);
      }`, { side: THREE.DoubleSide }), N);
    const life = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4);
    beeGeo.setAttribute('aLife', life);
    bees.frustumCulled = false;
    works.add(bees);

    // wings: at rest folded back over the body, in flight a blur
    const wingGeo = (() => {
      const pos = [], uv = [], inf = [];
      for (const s of [-1, 1]) for (const hind of [0, 1]) {
        const n = 6;
        const P = [];
        for (let i = 0; i <= n; i++) for (const e of [0, 1]) P.push([i / n, e]);
        for (let i = 0; i < n; i++) for (const q of [i * 2, i * 2 + 1, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 2]) {
          pos.push(P[q][0], P[q][1], 0);
          inf.push(s, hind);
        }
      }
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aWing', new THREE.Float32BufferAttribute(inf, 2));
      return g;
    })();
    wingGeo.setAttribute('aLife', life);
    wingGeo.setAttribute('aM', bees.instanceMatrix);
    // the matrix again, as four columns for the plain instanced geometry
    const cols = [0, 1, 2, 3].map(() => new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3));
    cols.forEach((c, i) => wingGeo.setAttribute('aC' + i, c));
    wingGeo.deleteAttribute('aM');
    wingGeo.instanceCount = N;
    const wings = new THREE.Mesh(wingGeo, shader('HiveWing', /* glsl */ `
      attribute vec2 aWing;
      attribute vec4 aLife;
      attribute vec3 aC0;
      attribute vec3 aC1;
      attribute vec3 aC2;
      attribute vec3 aC3;
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec2 vQ;
      varying float vFly;
      varying float vHind;
      void main() {
        float s = aWing.x;
        float hind = aWing.y;
        float fly = aLife.y;
        vQ = position.xy;
        vFly = fly;
        vHind = hind;
        float len = mix(3.5, 2.5, hind);
        vec3 root = vec3(0.75 - 0.4 * hind, 1.95 - 0.1 * hind, s * 0.42);
        // resting: laid back along the body with a small V. x along the wing, y across it
        float ang = mix(0.24, 0.42, hind);
        vec3 along = vec3(-cos(ang), -0.12, s * sin(ang));
        vec3 across = vec3(-sin(ang) * 0.2 , 0.1, s * -cos(ang) * 0.2);
        across = normalize(vec3(-sin(ang), 0.25, -s * cos(ang)));
        float w = (vQ.y - 0.35) * mix(1.25, 1.0, hind);
        vec3 rest = root + along * vQ.x * len + across * w + vec3(0.0, 0.05 * sin(uTime * 3.0 + aLife.z) * vQ.x, 0.0);
        // flying: the sweep of the stroke, drawn as a fan standing up beside the body
        float a = mix(-0.75, 1.15, vQ.y) + 0.12 * sin(uTime * 31.0 + aLife.z * 7.0);
        vec3 fan = root + vec3(-0.25 * vQ.x * len * (0.4 + hind), sin(a) * vQ.x * len, s * cos(a) * vQ.x * len);
        vec3 p = mix(rest, fan, step(0.5, fly));
        vec3 n = mix(normalize(cross(along, across)), vec3(0.96, 0.0, 0.28), step(0.5, fly));
        mat3 M = mat3(aC0, aC1, aC2);
        vWorld = M * p + aC3;
        vN = M * n;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`, /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec2 vQ;
      varying float vFly;
      varying float vHind;
      void main() {
        vec3 to = vWorld - cameraPosition;
        vec3 V = -to / max(length(to), 1e-3);
        vec3 N = vN / max(length(vN), 1e-4);
        if (dot(N, V) < 0.0) N = -N;
        float into = max(dot(-V, uSunDir), 0.0);
        float nv = clamp(dot(N, V), 0.0, 1.0);
        vec3 light = hollow(-V) * 0.35 + uFront * 0.5 + uKey * 0.35 * max(dot(N, uKeyDir), 0.0);
        vec3 c;
        float al;
        if (vFly > 0.5) {
          float e = smoothstep(0.0, 0.2, vQ.x) * (1.0 - smoothstep(0.84, 1.0, vQ.x)) * smoothstep(0.0, 0.16, vQ.y) * (1.0 - smoothstep(0.8, 1.0, vQ.y));
          float edge = smoothstep(0.24, 0.02, vQ.y) + smoothstep(0.72, 0.96, vQ.y);
          al = e * (0.13 + 0.2 * edge) * (0.8 + 0.4 * dsNoise(vec2(vQ.y * 9.0, uTime * 25.0)));
          c = light * 1.6 + uSun * 0.16 * pow(into, 3.0);
        } else {
          // outline and veins
          float x = vQ.x, y = vQ.y;
          float top = 0.5 + 0.48 * sin(pow(max(x, 1e-3), 0.72) * 3.0);
          float lo = 0.38 - 0.36 * sin(pow(max(x, 1e-3), 1.25) * 3.1);
          float in1 = min(top - y, y - lo) / 0.5;
          float fw = max(fwidth(in1), 1e-3);
          float shape = smoothstep(0.0, fw * 1.5, in1) * step(0.0, 1.0 - x);
          float v = 1.0 - smoothstep(0.02, 0.05 + fw, in1);
          float yy = y - 0.4;
          v = max(v, 1.0 - smoothstep(0.012, 0.03 + fw, abs(yy - 0.2 * sin(x * 2.6))));
          v = max(v, (1.0 - smoothstep(0.012, 0.03 + fw, abs(yy + 0.12 * sin(x * 3.4) - 0.03))) * 0.8);
          float c1 = abs(fract(x * 4.2 + yy * 1.6) - 0.5);
          v = max(v, smoothstep(0.47, 0.49, c1) * 0.55 * step(0.25, x));
          al = shape * (0.3 + 0.6 * v + 0.35 * pow(1.0 - nv, 3.0));
          vec3 film = 0.5 + 0.5 * cos(6.283 * (vec3(0.0, 0.33, 0.67) + 1.7 * nv + x * 0.6 + y * 0.5));
          vec3 R = reflect(-V, N);
          c = mix(light * 2.0 * (0.7 + 0.6 * film) + hollow(R) * (0.12 + 0.6 * pow(1.0 - nv, 3.0)) * (0.6 + 0.8 * film), vec3(0.14, 0.07, 0.03) * light * 2.0, v * 0.7);
          c += (uKey * 0.9 * pow(max(dot(R, uKeyDir), 0.0), 18.0)) * (0.5 + film);
        }
        gl_FragColor = vec4(haze(c, to), clamp(al, 0.0, 0.9));
      }`, { side: THREE.DoubleSide, transparent: true, depthWrite: false }));
    wings.frustumCulled = false;
    wings.renderOrder = 4;
    works.add(wings);
    const mirror = createPoolMirror({ scene, renderer, camera, level: POOL, scale: coarse ? 0.35 : 0.5, hide: [pool, wings] });
    u.uMirror.value = mirror.texture;

    const airPath = (i, t, out) => {
      const k = i * 1.7 + 0.6;
      const s = t * (0.16 + 0.02 * (i % 3)) + k * 2.1;
      const deep = [-14, -34, -52, -78, -26, -96][i];
      return out.set(
        [5, -5, 9, -3, 0, 6][i] + [5, 7, 8, 10, 6, 12][i] * Math.sin(s) + 0.5 * Math.sin(t * 1.9 + k),
        [3, -6, 7, 2, 8, 0][i] + 3.4 * Math.sin(s * 1.6 + k) + 0.35 * Math.sin(t * 2.7 + k),
        deep + 9 * Math.cos(s * 0.8 + k),
      );
    };
    const M = new THREE.Matrix4();
    const [A, B, X, Y, Z] = Array.from({ length: 5 }, () => new THREE.Vector3());
    const place = (i, scale) => {
      Z.crossVectors(X, Y).normalize();
      Y.crossVectors(Z, X).normalize();
      M.makeBasis(X.clone().multiplyScalar(scale), Y.clone().multiplyScalar(scale), Z.clone().multiplyScalar(scale)).setPosition(A);
      bees.setMatrixAt(i, M);
      const e = M.elements;
      cols.forEach((c, k) => c.setXYZ(i, e[k * 4], e[k * 4 + 1], e[k * 4 + 2]));
    };
    addUpdater((t) => {
      walkers.forEach(([si, side, x, up, roam, pace, ph], i) => {
        const s = S[si];
        // stop and go: the clock itself slows down now and then
        const q = t * 1.0 + 1.9 * Math.sin(t * 0.45 + ph * 3);
        const at = (w) => {
          const a = w * pace + ph;
          return [x + roam * Math.sin(a) + 0.5 * roam * Math.sin(a * 2.3 + ph), edgeAt(s, x) + up + roam * 0.8 * Math.cos(a * 1.3) + 0.25 * Math.sin(w * 0.9)];
        };
        const [ax, ay] = at(q);
        const [bx, by] = at(q + 0.25);
        const f = frame(s, ax, ay, side);
        const g = frame(s, bx, by, side);
        A.copy(f.p);
        X.copy(g.p).sub(f.p);
        if (X.lengthSq() < 1e-8) X.copy(f.b);
        X.normalize();
        Y.copy(f.n);
        place(i, 0.92 + 0.12 * Math.sin(ph * 5));
        life.setXYZW(i, q * 9 * Math.abs(pace) * 10 * 0.5, 0, ph * 9, 1);
      });
      for (let j = 0; j < flyers; j++) {
        const i = walkers.length + j;
        airPath(j, t, A);
        airPath(j, t + 0.35, B);
        X.copy(B).sub(A);
        const sp = Math.max(X.length(), 1e-3);
        X.y *= 0.4;
        X.y += 0.18 * sp;
        X.normalize();
        Y.set(0, 1, 0);
        place(i, 0.95);
        life.setXYZW(i, 0, 1, j * 2.3, 1);
      }
      bees.instanceMatrix.needsUpdate = true;
      life.needsUpdate = true;
      cols.forEach((c) => (c.needsUpdate = true));
    });

    // ---- pollen in the light
    {
      const n = coarse ? 260 : 520;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-34, 34), rng.range(-18, 26), rng.range(24, -120)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      const dust = new THREE.Points(g, shader('HiveDust', /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec2 uRes;
        varying float vA;
        void main() {
          vec3 p = position;
          p.y += mod(uTime * (0.25 + 0.4 * aSeed) + aSeed * 44.0, 44.0) - 22.0;
          p.y = mod(p.y + 18.0, 44.0) - 18.0;
          p.x += 1.6 * sin(uTime * 0.31 + aSeed * 40.0);
          p.z += 1.6 * cos(uTime * 0.23 + aSeed * 70.0);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = max(-mv.z, 0.6);
          vec3 rd = normalize(p - cameraPosition);
          float into = pow(max(dot(rd, uSunDir), 0.0), 5.0);
          vA = (0.12 + 0.88 * into) * smoothstep(3.0, 9.0, d) * (0.6 + 0.4 * sin(uTime * 1.3 + aSeed * 90.0));
          float r = mix(0.05, 0.14, aSeed * aSeed);
          float size = r * uRes.y * 2.2 / d;
          vA *= min(size * size * 0.3, 1.0);
          gl_PointSize = clamp(size, 1.6, 40.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4((uCore + uSun * 0.35) * vA * smoothstep(1.0, 0.35, r) * 0.9, 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
      dust.frustumCulled = false;
      dust.renderOrder = 5;
      works.add(dust);
    }

    return {
      post: P.post,
      update: () => lens.hide(),
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.047 + 0.3);
        const c = Math.cos(t * 0.039);
        pos.set(lerp(1.0, 6, tall) + lerp(4.2, 2, tall) * s, 0.5 + 2.2 * Math.sin(t * 0.061), lerp(29, 31, tall) - 3 * c);
        look.set(lerp(-0.5, -13.5, tall) - 2.2 * s, lerp(1.5, 1.5, tall), lerp(-20, -10, tall));
        focus.set(-9, 2, 2);
      },
    };
  },
};
