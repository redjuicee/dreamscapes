import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';
import { createLens, mesher } from './honeycomb.js';

// A dandelion clock the size of a house. One unit is about half a centimetre.
//
// Every seed is the same small bundle of ribbons (a brown husk, a stalk and a parasol of silk), drawn many
// times. The silk is thinner than a pixel, so each hair is widened to one and thinned out by as much, and
// coloured by the angle at which it catches the sun. The breeze is one smooth field that everything obeys.

const TAU = Math.PI * 2;
const CORE = 0.78; // radius of the button the seeds sit on
const STALK = 3.1; // from the button to the parasol
const SILK = 1.42;

const MOODS = {
  gold: {
    sun: ['#ffcf86', 3.0], sunAt: [0.5, 0.17], high: ['#a8bc98', 0.42], low: ['#ffcf80', 0.55], tree: ['#4f7024', 0.34], far: ['#cfae34', 0.58], near: ['#3f6a18', 0.3], deep: ['#0f2408', 0.3],
    dots: [['#ffe39a', 1.3], ['#ffc64a', 1.1], ['#cfe07a', 0.7]], silk: ['#fffaf0', 1.08], amb: ['#a4bcc4', 0.52], leaf: ['#7fae34', 0.8], petal: '#ffc21a', flies: 0,
    post: { exposure: 1.14, bloom: [0.34, 0.62, 0.95], godRays: { strength: 0.3, threshold: 1.3, tint: '#ffd592' }, vignette: 0.4, grade: { contrast: 1.12, saturation: 1.08, lift: '#050602', gain: '#fffaf0' } },
  },
  // the hour after dawn: rose, pale blue, heavy dew
  dew: {
    sun: ['#ffd2c0', 2.7], sunAt: [0.44, 0.2], high: ['#8fb0dc', 0.5], low: ['#ffc0bc', 0.6], tree: ['#5a6a94', 0.38], far: ['#dba0b4', 0.55], near: ['#46708a', 0.36], deep: ['#122c40', 0.34],
    dots: [['#ffdfe4', 1.2], ['#c8dcff', 1.0], ['#ffb8c0', 0.9]], silk: ['#fff6f6', 1.0], amb: ['#a4b8dc', 0.6], leaf: ['#6aa084', 0.7], petal: '#ffd650', flies: 0,
    post: { exposure: 1.0, bloom: [0.36, 0.64, 0.95], godRays: { strength: 0.28, threshold: 1.25, tint: '#ffd0c8' }, vignette: 0.36, grade: { contrast: 1.1, saturation: 1.1, lift: '#040510', gain: '#fffcfc' } },
  },
  // a shower has gone by: slate cloud behind, the field lit from the side
  slate: {
    sun: ['#fff0d0', 2.9], sunAt: [0.62, 0.3], high: ['#33424e', 0.5], low: ['#8fa0a6', 0.52], tree: ['#1f3a2c', 0.3], far: ['#a8b03c', 0.55], near: ['#3d7a2c', 0.4], deep: ['#0c2414', 0.36],
    dots: [['#f4f4d8', 0.9], ['#ffe05a', 1.0], ['#a8d8c8', 0.6]], silk: ['#ffffff', 1.1], amb: ['#8ca4ae', 0.5], leaf: ['#78b040', 0.75], petal: '#ffd21c', flies: 0,
    post: { exposure: 1.06, bloom: [0.32, 0.6, 0.95], godRays: { strength: 0.22, threshold: 1.3, tint: '#fff0d0' }, vignette: 0.42, grade: { contrast: 1.12, saturation: 1.1, lift: '#020508', gain: '#fffefa' } },
  },
  // full moon and fireflies
  night: {
    sun: ['#c4d8ff', 2.4], sunAt: [0.44, 0.3], high: ['#0c1a44', 0.6], low: ['#3a5aa0', 0.5], tree: ['#07142e', 0.5], far: ['#23457a', 0.45], near: ['#123058', 0.36], deep: ['#040c20', 0.45],
    dots: [['#9cc0ff', 0.7], ['#ffd070', 0.9], ['#6fa0e8', 0.5]], silk: ['#eef4ff', 1.05], amb: ['#5674b8', 0.42], leaf: ['#3a7088', 0.5], petal: '#e8d070', flies: 1,
    post: { exposure: 1.1, bloom: [0.5, 0.66, 0.85], godRays: { strength: 0.26, threshold: 1.1, tint: '#c0d4ff' }, vignette: 0.44, grade: { contrast: 1.12, saturation: 1.1, lift: '#02040e', gain: '#fafcff' } },
  },
};

const AIR = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSun;
  uniform vec3 uHigh;
  uniform vec3 uLow;
  uniform vec3 uTree;
  uniform vec3 uFar;
  uniform vec3 uNear;
  uniform vec3 uDeep;
  uniform vec3 uDots[3];
  uniform vec3 uAmb;
  uniform float uPixel; // the size of a pixel one unit away
  uniform float uFocus;
  // how far a point spreads at this distance, in its own units
  float spread(float d) { float x = abs(d - uFocus) / uFocus; return 0.26 * x * x / (x + 0.35); }
  float sq(float x) { return x * x; }

  // the meadow, as a wide-open lens draws it. dots = 0 leaves the bright discs out
  vec3 field(vec3 rd, float dots) {
    vec2 p = rd.xy / max(-rd.z, 0.3);
    vec2 s = uSunDir.xy / max(-uSunDir.z, 0.3);
    float sd = length(p - s);
    vec3 c = mix(uLow, uHigh, smoothstep(-0.05, 0.62, p.y + 0.1 * (dsNoise(p * 2.0) - 0.5)));
    float top = 0.2 + 0.3 * dsNoise(vec2(p.x * 1.5 + 5.0, 1.0)) + 0.12 * dsNoise(vec2(p.x * 4.6, 7.0)) - 0.24 * exp(-sq((p.x - s.x) * 2.6));
    vec3 tree = uTree * (0.5 + 1.1 * dsNoise(p * vec2(5.0, 6.0))) + uLow * 0.05;
    c = mix(tree, c, smoothstep(top - 0.1, top + 0.1, p.y));
    float v = -0.1 + 0.02 * sin(p.x * 2.0) - p.y;
    float patchy = dsNoise(vec2(p.x * 2.2, p.y * 7.0) + 3.0);
    vec3 f = mix(uFar * (0.7 + 0.6 * patchy), uNear, smoothstep(0.0, 0.26, v + 0.14 * (patchy - 0.5)));
    f = mix(f, uDeep, smoothstep(0.16, 0.6, v));
    c = mix(c, f, smoothstep(-0.05, 0.05, v));
    if (dots > 0.0) {
      for (int i = 0; i < 3; i++) {
        float k = i == 0 ? 5.5 : (i == 1 ? 9.0 : 14.0);
        vec2 q = p * k + float(i) * 17.3;
        vec2 id = floor(q);
        float h = dsHash12(id);
        float h2 = dsHash12(id + 31.7);
        vec2 at = id + 0.5 + 0.22 * vec2(sin(h * 60.0), cos(h * 43.0));
        float r = 0.18 + 0.24 * h2;
        float d = length(q - at) / r;
        vec2 wp = (at - float(i) * 17.3) / k;
        float where = exp(-sq((wp.y - 0.13) * 5.5)) * 1.0 + smoothstep(0.02, -0.14, wp.y) * exp(-sq((wp.y + 0.2) * 5.0)) * 0.7;
        where *= 0.35 + 1.3 * exp(-length(wp - s) * 1.9);
        float disc = (1.0 - smoothstep(0.86, 1.0, d)) * (0.55 + 0.45 * smoothstep(0.2, 0.95, d));
        vec3 tint = wp.y < -0.04 ? uDots[1] : (h2 > 0.5 ? uDots[0] : uDots[2]);
        c += tint * disc * where * step(0.5, h) * dots * 0.62 * (0.85 + 0.15 * sin(uTime * 0.7 + h * 50.0));
      }
    }
    c += uSun * (0.07 * exp(-sd * 3.4) + 0.12 * exp(-sd * sd * 30.0) + 0.8 * (1.0 - smoothstep(0.05, 0.085, sd)));
    return c;
  }
  // one breeze for everything rooted in the ground
  vec3 sway(vec3 p) {
    float up = clamp((p.y + 14.0) / 14.0, 0.0, 1.6);
    float g = 0.55 + 0.45 * sin(uTime * 0.21 + p.x * 0.03) * sin(uTime * 0.13 + 1.0);
    return up * up * g * vec3(0.32 * sin(uTime * 0.62 + p.x * 0.09 + p.z * 0.13) + 0.16, 0.05 * sin(uTime * 0.9 + p.x * 0.2), 0.22 * sin(uTime * 0.47 + p.x * 0.11 + p.z * 0.07));
  }`;

export default {
  id: 'dandelion',
  title: 'Dandelion',
  subtitle: 'One breath of wind, and a hundred small parasols set sail',
  swatch: ['#2f5a2a', '#f4f4ec'],
  seed: 1,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const name = rng.pick(['gold', 'dew', 'slate', 'night']);
    const P = MOODS[name];
    const colour = ([hex, k]) => new THREE.Color(...lin(hex, k));
    const sunDir = new THREE.Vector3(P.sunAt[0], P.sunAt[1], -1).normalize();
    atmo.set({ sunDir, sunColor: P.sun, fog: { density: 0 } });
    const focus = new THREE.Vector3();
    const u = {
      uTime: atmo.uniforms.uTime, uSunDir: { value: sunDir }, uSun: { value: colour(P.sun) }, uHigh: { value: colour(P.high) }, uLow: { value: colour(P.low) }, uTree: { value: colour(P.tree) },
      uFar: { value: colour(P.far) }, uNear: { value: colour(P.near) }, uDeep: { value: colour(P.deep) }, uDots: { value: P.dots.map(colour) }, uAmb: { value: colour(P.amb) }, uPixel: { value: 0.002 }, uFocus: { value: 16 },
      uSilk: { value: colour(P.silk) }, uLeaf: { value: colour(P.leaf) },
    };
    // The meadow goes through the lens; the clock itself is drawn over it afterwards, its silk softened hair by
    // hair, because hairs this thin have no depth a lens could read.
    const near = new THREE.Group();
    const lens = createLens({ scene, renderer, camera, focus, blur: 0.05, max: 0.026, dead: 0.17, taps: 44, before: () => (near.visible = false), after: () => (near.visible = true) });
    scene.add(near);
    const size = new THREE.Vector2();
    const { works, coarse } = lens;
    const shader = (key, vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({ name: key, uniforms: u, vertexShader: NOISE_GLSL + AIR + vertexShader, fragmentShader: NOISE_GLSL + AIR + fragmentShader, ...extra });
    const put = (mesh, order = 0) => {
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      (order > 2000 ? near : works).add(mesh);
      return mesh;
    };

    lens.setSky(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader('ClockField', /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 900.0, 1.0); }`, /* glsl */ `
      varying vec3 vDir;
      void main() { gl_FragColor = vec4(field(normalize(vDir), 1.0), 1.0); }`, { side: THREE.BackSide, depthTest: false, depthWrite: false })));

    // ---- the clocks: where they stand and how much of each has gone ------------------------------------------
    const HEADS = [
      { at: [-3.4, 0.7, 0], seeds: 164, gone: (d) => d.x * 0.8 + d.y * 0.25 + d.z * 0.35 > 0.79, size: 1, lean: [0.9, -3] },
      { at: [9.4, -3.4, -13], seeds: 130, gone: () => false, size: 0.95, lean: [-1.4, 2] },
      { at: [-15.5, -5.2, -17], seeds: 120, gone: (d) => d.x > 0.1 && d.y > -0.2, size: 0.9, lean: [2, 1] },
      { at: [20.5, 0.8, -30], seeds: 110, gone: (d) => d.x + d.y > 0.9, size: 1, lean: [-1, 0] },
      { at: [-29, 2.4, -44], seeds: 100, gone: () => false, size: 1.05, lean: [1, 0] },
    ];
    const seeds = []; // root, axis, spin, size, flying, showing, phase
    const loose = [];
    HEADS.forEach((h, k) => {
      const c = new THREE.Vector3(...h.at);
      for (let i = 0; i < h.seeds; i++) {
        const y = 1 - (1.9 * (i + 0.5)) / h.seeds; // none right at the bottom, where the stem is
        const r = Math.sqrt(Math.max(1 - y * y, 0));
        const a = i * 2.39996 + k;
        const d = new THREE.Vector3(Math.cos(a) * r + rng.range(-0.05, 0.05), y + rng.range(-0.05, 0.05), Math.sin(a) * r + rng.range(-0.05, 0.05)).normalize();
        const s = { root: c.clone().addScaledVector(d, CORE * h.size * 0.96), axis: d, spin: rng.range(0, TAU), size: h.size * rng.range(0.95, 1.06), show: 1, phase: rng.next(), head: k };
        if (h.gone(d) && k === 0) loose.push(s);
        else if (!h.gone(d)) seeds.push(s);
      }
    });
    const flying = coarse ? 20 : 34;
    const close = seeds.filter((q) => q.head === 0);
    const still = close.length;

    // ---- one seed, as ribbons that turn to face the eye ----------------------------------------------------------
    const ribbon = () => {
      const pos = [], dir = [], how = [], idx = [];
      return {
        pos, dir, how, idx,
        // width and kind per strip; kinds: 0 silk, 1 stalk, 2 husk, 3 blade, 4 petal
        add(pts, wide, kind, extra = 0) {
          const base = pos.length / 3;
          pts.forEach((p, i) => {
            const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
            const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
            const s = i / (pts.length - 1);
            for (const e of [-1, 1]) {
              pos.push(...p);
              dir.push((b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l);
              how.push(e, typeof wide === 'function' ? wide(s) : wide, s, kind + extra);
            }
            if (i) {
              const q = base + i * 2;
              idx.push(q - 2, q - 1, q, q - 1, q + 1, q);
            }
          });
        },
        into(g) {
          g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
          g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
          g.setAttribute('aHow', new THREE.Float32BufferAttribute(how, 4));
          g.setIndex(idx);
          return g;
        },
      };
    };
    const one = ribbon();
    one.add([0, 0.08, 0.2, 0.42, 0.6, 0.72, 0.8].map((y) => [0, y, 0]), (s) => 0.012 + 0.085 * Math.pow(Math.sin(Math.PI * Math.min(s * 1.02, 1)), 0.7), 2);
    one.add([0.76, 1.5, 2.3, STALK].map((y) => [0, y, 0]), 0.011, 1);
    const hairs = coarse ? 38 : 58;
    const tips = [];
    for (let i = 0; i < hairs; i++) {
      const a = (i / hairs) * TAU * 1.0 + rng.range(-0.05, 0.05);
      const e = [0.3, 0.12, 0.46][i % 3] + rng.range(-0.06, 0.06);
      const L = SILK * rng.range(0.86, 1.05);
      const p = (s) => {
        const up = Math.sin(e) * s * L + 0.16 * s * s;
        const out = Math.cos(e) * s * L;
        return [Math.cos(a) * out, STALK + up, Math.sin(a) * out];
      };
      one.add([p(0), p(0.5), p(1)], (s) => 0.0062 * (1.25 - 0.7 * s), 0);
      tips.push(p);
    }
    const crowd = (list, spare) => {
      const g = one.into(new THREE.InstancedBufferGeometry());
      const n = list.length + spare;
      const [aRoot, aAxis, aLife] = [0, 1, 2].map(() => new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
      const set = (i, s, fly = 0) => {
        aRoot.setXYZW(i, s.root.x, s.root.y, s.root.z, s.spin);
        aAxis.setXYZW(i, s.axis.x, s.axis.y, s.axis.z, s.size);
        aLife.setXYZW(i, fly, s.show, s.phase, s.axis.dot(sunDir)); // flying, showing, phase, how far round towards the sun
      };
      list.forEach((s, i) => set(i, s));
      g.setAttribute('aRoot', aRoot);
      g.setAttribute('aAxis', aAxis);
      g.setAttribute('aLife', aLife);
      g.instanceCount = n;
      return { g, aRoot, aAxis, aLife, set };
    };
    const hero = crowd(close, flying);
    const others = crowd(seeds.filter((q) => q.head > 0), 0);
    const { aRoot, aAxis, aLife } = hero;

    const SEED = /* glsl */ `
      attribute vec4 aRoot;
      attribute vec4 aAxis;
      attribute vec4 aLife;
      mat3 seedTurn() {
        vec3 up = aAxis.xyz;
        float ph = aLife.z * 40.0;
        float still = 1.0 - aLife.x;
        up += still * 0.05 * vec3(sin(uTime * 2.1 + ph), sin(uTime * 1.7 + ph * 1.3), sin(uTime * 2.4 + ph * 0.7)) * (0.4 + 0.6 * sin(uTime * 0.3 + aRoot.x * 0.4));
        up /= max(length(up), 1e-3);
        vec3 x = abs(up.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        x = normalize(cross(x, up));
        vec3 z = cross(x, up);
        float c = cos(aRoot.w), s = sin(aRoot.w);
        return mat3(x * c + z * s, up, z * c - x * s);
      }
      vec3 seedAt(mat3 M, vec3 p) { return aRoot.xyz + M * p * aAxis.w + sway(aRoot.xyz) * (1.0 - aLife.x); }`;

    const RIBBON_VS = (seed) => /* glsl */ `
      attribute vec3 aDir;
      attribute vec4 aHow;
      ${seed ? SEED : 'attribute vec3 aTint;'}
      varying vec3 vWorld;
      varying vec3 vT;
      varying vec4 vHow;   // across, how solid, along, kind
      varying vec3 vTint;
      varying float vLit;
      varying float vSoft;
      void main() {
        vec3 w, d;
        float wide = aHow.y;
        ${seed ? `
        mat3 M = seedTurn();
        vec3 p = position;
        float breathe = 0.05 * sin(uTime * 1.3 + aLife.z * 50.0) * (0.4 + aLife.x);
        float out2 = smoothstep(${STALK.toFixed(2)}, ${(STALK + 0.9).toFixed(2)}, p.y) + step(${(STALK - 0.01).toFixed(2)}, p.y) * dot(p.xz, p.xz) * 0.35;
        p.y += out2 * breathe;
        w = seedAt(M, p);
        d = M * aDir;
        wide *= aAxis.w;
        vTint = vec3(aLife.y, aLife.z, 0.0);
        vLit = aLife.x > 0.5 ? 0.75 : aLife.w * 0.5 + 0.5;` : `
        w = position + sway(position);
        d = aDir;
        vTint = aTint;
        vLit = 1.0;`}
        vec4 mv = viewMatrix * vec4(w, 1.0);
        float dist = max(-mv.z, 0.2);
        vec3 t = mat3(viewMatrix) * d;
        vec3 across = cross(t, mv.xyz);
        across /= max(length(across), 1e-4);
        float least = uPixel * dist * 0.62;
        #ifdef SOFT
          float b = spread(dist);
        #else
          float b = 0.0;
        #endif
        float full = max(wide, least) + b;
        mv.xyz += across * aHow.x * full;
        vHow = vec4(aHow.x, min(wide / max(max(least, b * 0.7), 1e-5), 1.0), aHow.z, aHow.w);
        vSoft = b / max(full, 1e-5);
        vWorld = w;
        vT = d;
        gl_Position = projectionMatrix * mv;
        ${seed ? 'if (aLife.y < 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);' : ''}
      }`;
    const RIBBON_FS = /* glsl */ `
      uniform vec3 uSilk;
      uniform vec3 uLeaf;
      varying vec3 vWorld;
      varying vec3 vT;
      varying vec4 vHow;
      varying vec3 vTint;
      varying float vLit;
      varying float vSoft;
      void main() {
        vec3 rd = vWorld - cameraPosition;
        rd /= max(length(rd), 1e-3);
        vec3 T = vT / max(length(vT), 1e-4);
        float into = max(dot(rd, uSunDir), 0.0);
        vec3 c;
        float a = 1.0;
        if (vHow.w < 1.5) {
          // silk: light runs along it, and splits into colour where it is seen edge-on to the sun
          float across = dot(T, uSunDir) - dot(T, rd);
          float spec = exp(-across * across * 7.0);
          vec3 split = 0.5 + 0.5 * cos(6.28318 * (across * 2.6 + vec3(0.0, 0.33, 0.67)) + vHow.z * 2.0);
          float back = 0.16 + 0.84 * pow(into, 3.0);
          float lit = vLit * vLit;
          c = uSilk * (uAmb * (0.34 + 0.34 * lit) + uSun * back * (0.07 + 0.72 * lit) * (0.3 + 0.7 * spec));
          c += uSun * split * split * split * spec * back * (0.12 + 0.75 * lit) * vHow.z;
          // here and there a hair turns its whole length to the sun
          float flash = smoothstep(0.86, 1.0, sin(across * 46.0 + vTint.y * 80.0 + uTime * 0.5));
          c += uSun * (0.3 + split) * flash * spec * back * 0.55 * vHow.z;
          a = vHow.y * (vHow.w < 0.5 ? mix(1.0, 0.7, vHow.z) : 1.0);
          if (vHow.w > 0.5) c = c * vec3(0.9, 0.86, 0.72);
          a *= vTint.x;
        } else if (vHow.w < 2.5) {
          // husk: ribbed and rough, brown, paler at the shoulder
          float x = vHow.x;
          float round_ = sqrt(max(1.0 - x * x, 0.0));
          vec3 b = mix(vec3(0.34, 0.2, 0.08), vec3(0.62, 0.44, 0.2), smoothstep(0.4, 1.0, vHow.z));
          b *= 0.7 + 0.5 * abs(sin(x * 7.0 + vHow.z * 2.0));
          c = b * (uAmb * (0.5 + 0.5 * round_) + uSun * (0.22 * pow(into, 2.0) * (1.0 - round_) + 0.1));
          a = vHow.y * vTint.x;
        } else {
          // a blade or a petal against the light
          bool petal = vHow.w > 3.5;
          float x = vHow.x;
          float vein = 0.84 + 0.3 * dsNoise(vec2(x * 9.0 + vWorld.x * 0.7, vHow.z * 3.0));
          float rib = petal ? 0.0 : exp(-x * x * 90.0);
          float glow = 0.24 + 0.76 * pow(into, 2.2);
          vec3 b = vTint * vein;
          c = b * (uAmb * (0.7 - 0.25 * x) + uSun * glow * (petal ? 0.34 : 0.3));
          c += b * rib * uSun * 0.08;
          c += (uSun * 0.12 * glow + uLow * 0.05) * smoothstep(0.7, 1.0, abs(x));
          c *= mix(0.35, 1.0, smoothstep(-15.0, -4.0, vWorld.y));
          a = vHow.y;
        }
        a *= 1.0 - smoothstep(max(1.0 - 1.8 * vSoft, 0.0), 1.0001, abs(vHow.x)) * step(0.02, vSoft);
        gl_FragColor = vec4(max(c, 0.0), clamp(a, 0.0, 1.0));
      }`;
    put(new THREE.Mesh(others.g, shader('ClockSeedsFar', RIBBON_VS(true), RIBBON_FS, { side: THREE.DoubleSide, transparent: true, depthWrite: false })), 3);
    put(new THREE.Mesh(hero.g, shader('ClockSeeds', RIBBON_VS(true), RIBBON_FS, { defines: { SOFT: 1 }, side: THREE.DoubleSide, transparent: true, depthWrite: false })), 2003);

    // ---- blades of grass and dandelions still in flower -----------------------------------------------------------
    for (const lot of [0, 1]) {
      const r = ribbon();
      const tint = [];
      const paint = (c) => {
        while (tint.length < r.pos.length) tint.push(c[0], c[1], c[2]);
      };
      const leaf = lin(...P.leaf);
      const petal = lin(P.petal);
      const blade = (x, z, tall, lean, side, wide, k) => {
        const pts = [];
        for (let i = 0; i <= 9; i++) {
          const s = i / 9;
          pts.push([x + lean * s * s * tall, -15 + tall * (s - 0.16 * Math.abs(lean) * s * s * 2), z + side * s * s * tall]);
        }
        r.add(pts, (s) => wide * Math.pow(1 - s, 0.75) + 0.01, 3);
        const w = rng.range(0, 1);
        paint([leaf[0] * k * (0.8 + 0.7 * w), leaf[1] * k * (0.85 + 0.2 * w), leaf[2] * k * (1 - 0.4 * w)]);
      };
      const n = lot ? 0 : coarse ? 90 : 170;
      for (let i = 0; i < n; i++) {
        const z = -9 - 46 * Math.pow(i / n, 0.8);
        const wide = 14 - z * 0.75;
        const tall = rng.range(7, 13.5) + (rng.next() < 0.08 ? 4 : 0);
        blade(rng.range(-wide, wide), z + rng.range(-1, 1), tall * 0.86, rng.range(-0.28, 0.42), rng.range(-0.15, 0.15), rng.range(0.13, 0.26), rng.range(0.55, 1.05));
      }
      if (lot) {
        blade(-9.4, 6.4, 13.4, -0.12, 0.05, 0.2, 0.7);
        blade(8.6, 6.6, 12.0, 0.3, 0, 0.18, 0.75);
        blade(5.6, 5.4, 9.8, 0.42, 0, 0.14, 0.7);
        blade(7.6, -1.5, 12.6, 0.3, 0, 0.17, 0.8);
        blade(-7.0, -1.2, 13.8, -0.36, 0, 0.16, 0.8);
        blade(2.4, -2.2, 10.6, -0.2, 0, 0.15, 0.7);
      }
      // open flowers: rings of narrow petals
      const bloom = (x, y, z, size, tip) => {
        const M = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tip[0], 0, tip[1]));
        const v = new THREE.Vector3();
        const count = coarse ? 150 : 270;
        for (let i = 0; i < count; i++) {
          const f = i / count; // 0 at the outside
          const a = i * 2.39996;
          const e = lerp(0.02, 1.5, Math.pow(f, 0.75)) + rng.range(-0.08, 0.08);
          const L = size * lerp(2.5, 1.25, f) * rng.range(0.9, 1.08);
          const pts = [0, 0.4, 0.75, 1].map((s) => {
            const ee = e + 0.5 * s * (1 - f) - 0.1;
            v.set(Math.cos(a) * Math.cos(ee) * L * s, Math.sin(ee) * L * s * 0.75, Math.sin(a) * Math.cos(ee) * L * s).applyMatrix4(M);
            return [x + v.x, y + v.y, z + v.z];
          });
          r.add(pts, (s) => size * 0.088 * (0.7 + 0.6 * s) * (s > 0.99 ? 0.55 : 1), 4);
          const k = rng.range(0.85, 1.15) * lerp(1.0, 0.86, f);
          paint([petal[0] * k, petal[1] * k * lerp(1.05, 0.62, f), petal[2] * k]);
        }
      };
      const yellow = [[4.8, -6.2, -4.0, 0.85, [0.75, -0.2]], [-10.5, -8.4, -10, 1.0, [0.45, 0.2]], [15, -9.6, -19, 1.1, [0.4, 0]], [-3, -10.5, -22, 1.1, [0.5, 0]], [24, -9, -38, 1.2, [0.4, 0]], [-24, -10.5, -33, 1.2, [0.4, 0]], [4, -11.5, -40, 1.2, [0.4, 0]]].slice(lot ? 0 : 1, lot ? 1 : 9);
      yellow.forEach((f) => bloom(...f));
      const g = r.into(new THREE.BufferGeometry());
      g.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 3));
      put(new THREE.Mesh(g, shader('ClockGrass' + lot, RIBBON_VS(false), RIBBON_FS, lot ? { defines: { SOFT: 1 }, side: THREE.DoubleSide, transparent: true } : { side: THREE.DoubleSide, alphaToCoverage: true })), lot ? 2002 : 1);

      // ---- stems, the buttons the seeds sit on, and the sepals under them
      const m = mesher();
      const green = lin(P.leaf[0], P.leaf[1] * 0.8);
      const stem = (x, y, z, [lx, lz], radius, blush) => {
        const pts = [];
        for (let i = 0; i <= 14; i++) {
          const s = i / 14;
          pts.push([x + lx * s * s, y - s * (y + 16), z + lz * s * s]);
        }
        m.tube(pts, (s) => radius * (1 + 0.25 * s), (s) => {
          const k = smoothstep(0.1, 0.8, s) * blush;
          return [lerp(green[0] * 1.25, 0.42, k), lerp(green[1] * 1.0, 0.2, k), lerp(green[2] * 1.2, 0.16, k)];
        }, (s) => [1, s, 0, 0], 12);
      };
      HEADS.forEach((h, k) => {
        if ((k === 0) !== (lot === 1)) return;
        const [x, y, z] = h.at;
        const s = h.size;
        stem(x, y - 0.55 * s, z, h.lean, 0.3 * s, 0.75);
        m.at(x, y, z, 0, 0, 0, s);
        m.add(new THREE.SphereGeometry(CORE, k ? 16 : 36, k ? 12 : 24), [0.78, 0.74, 0.55], (a, b, c) => [2, a / CORE, b / CORE, c / CORE]);
        for (let i = 0; i < 26; i++) {
          const a = (i / 26) * TAU + rng.range(-0.08, 0.08);
          const L = rng.range(1.5, 2.1);
          const pts = [0, 0.3, 0.6, 0.85, 1].map((q) => {
            const out = 0.42 + 0.5 * Math.sin(q * 1.9) * (i % 2 ? 1 : 0.7);
            return [Math.cos(a) * out, -0.55 - L * q * q * 0.9 + 0.12 * Math.sin(q * 3), Math.sin(a) * out];
          });
          m.tube(pts, (q) => 0.1 * (1 - q * 0.92), (q) => [green[0] * (0.8 + 0.5 * q), green[1] * 0.8, green[2] * 0.7], [1, 0.2, 0, 0], 5);
        }
        m.at();
      });
      yellow.forEach(([x, y, z, s, tip]) => {
        stem(x, y - 0.4, z, [rng.range(-1, 1), 0], 0.24 * s, 0.4);
        m.at(x, y - 0.35, z, tip[0], 0, tip[1]);
        m.ball(0, 0, 0, 0.75 * s, 0.7 * s, 0.75 * s, green.map((v) => v * 0.75), [1, 0.2, 0, 0], 12);
        m.at();
      });
      put(new THREE.Mesh(m.geometry(), shader('ClockStem' + lot, /* glsl */ `
        attribute vec3 color;
        attribute vec4 aInfo;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vColor;
        varying vec4 vInfo;
        void main() {
          vec3 w = position + sway(position);
          vWorld = w;
          vN = normal;
          vColor = color;
          vInfo = aInfo;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`, /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec3 vColor;
        varying vec4 vInfo;
        void main() {
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          vec3 N = vN / max(length(vN), 1e-4);
          vec3 b = vColor;
          float nv = clamp(-dot(N, rd), 0.0, 1.0);
          float into = max(dot(rd, uSunDir), 0.0);
          float pit = 1.0;
          if (vInfo.x > 1.5) {
            // little sockets where seeds have been: a spiral grid of dents
            vec3 q = vInfo.yzw * 7.5;
            vec3 f = fract(q) - 0.5;
            pit = 0.35 + 0.65 * smoothstep(0.12, 0.36, length(f));
            b *= 0.55 + 0.45 * smoothstep(-0.7, 0.7, vInfo.z);
          } else {
            b *= 0.85 + 0.3 * dsNoise(vec2(atan(N.x, N.z + (N.z < 0.0 ? -1e-3 : 1e-3)) * 6.0, vWorld.y * 0.6));
          }
          float rim = pow(1.0 - nv, 2.4);
          vec3 c = b * pit * (uAmb * (0.65 + 0.35 * N.y) + uSun * (0.34 * max(dot(N, uSunDir), 0.0) + 0.06 + 0.2 * into * into * (1.0 - nv)));
          c += (uSun * 0.34 * into * into + uLow * 0.12) * rim * (0.4 + b);
          c *= mix(0.3, 1.0, smoothstep(-15.0, -5.0, vWorld.y));
          gl_FragColor = vec4(max(c, 0.0), 1.0);
        }`)), lot ? 2001 : 0);
    }

    // ---- dew ------------------------------------------------------------------------------------------------------------
    {
      const n = (coarse ? 0.5 : 1) * (name === 'dew' ? 520 : 230);
      const pick = close.map((s, i) => [s, i]).filter(([s]) => s.head === 0 && s.axis.z > -0.5);
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const local = [], root = [], axis = [], life = [];
      for (let i = 0; i < n; i++) {
        const [, k] = rng.pick(pick);
        const s = Math.pow(rng.next(), 0.6);
        const hang = rng.next() < 0.12;
        const p = hang ? [0, rng.range(1.2, STALK), 0] : rng.pick(tips)(s);
        local.push(...p, (0.028 + 0.075 * Math.pow(rng.next(), 2.6)) * (name === 'dew' ? 1.15 : 1));
        for (const [out, a] of [[root, aRoot], [axis, aAxis], [life, aLife]]) out.push(a.getX(k), a.getY(k), a.getZ(k), a.getW(k));
      }
      for (const [key, list] of [['aLocal', local], ['aRoot', root], ['aAxis', axis], ['aLife', life]]) g.setAttribute(key, new THREE.InstancedBufferAttribute(new Float32Array(list), 4));
      g.instanceCount = local.length / 4;
      put(new THREE.Mesh(g, shader('ClockDew', SEED + /* glsl */ `
        attribute vec4 aLocal;
        varying vec2 vQ;
        varying vec3 vWorld;
        varying float vSeed;
        void main() {
          mat3 M = seedTurn();
          vec3 w = seedAt(M, aLocal.xyz);
          vec4 mv = viewMatrix * vec4(w, 1.0);
          float r = max(aLocal.w, uPixel * -mv.z * 0.9);
          mv.xy += position.xy * r;
          mv.z += r;
          vQ = position.xy;
          vWorld = w;
          vSeed = fract(aLife.z * 7.0 + aLocal.x * 3.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        varying vec2 vQ;
        varying vec3 vWorld;
        varying float vSeed;
        void main() {
          float r2 = dot(vQ, vQ);
          if (r2 > 1.0) discard;
          vec3 N = vec3(vQ, sqrt(max(1.0 - r2, 0.0)));
          vec3 rd = vWorld - cameraPosition;
          rd /= max(length(rd), 1e-3);
          // the field, small and upside down
          vec3 bent = normalize(rd - vec3(vQ * 1.5, 0.0) * (0.6 + 0.7 * r2));
          vec3 c = field(bent, 0.0) * mix(1.25, 0.35, smoothstep(0.55, 1.0, r2));
          vec3 R = reflect(rd, N);
          c += (uHigh + uLow) * 0.5 * (0.05 + 0.6 * pow(1.0 - N.z, 3.0)) * smoothstep(-0.2, 0.6, R.y);
          vec2 s = normalize(uSunDir.xy);
          c += uSun * 3.4 * exp(-sq(length(vQ + s * 0.62) / 0.2)) + uSun * 0.9 * exp(-sq(length(vQ - s * 0.72) / 0.13));
          gl_FragColor = vec4(c, 1.0);
        }`, { transparent: true, depthWrite: false })), 2004);
    }

    // ---- the seeds that have let go -----------------------------------------------------------------------------------------
    // each one sits in its place for a while, tips off, and is carried up and away; some pass close by the eye
    const flights = Array.from({ length: flying }, (_, i) => {
      const from = loose[i % loose.length];
      const near = i % 5 === 0;
      return {
        from, span: rng.range(34, 50), off: rng.range(0, 60) + i * 1.7, wait: 0.1,
        end: near ? new THREE.Vector3(rng.range(3, 12), rng.range(0, 5), rng.range(9, 14)) : new THREE.Vector3(rng.range(18, 46), rng.range(3, 20), rng.range(-46, -4)),
        wob: rng.range(0.5, 1.2), ph: rng.range(0, TAU),
      };
    });
    const s = { root: new THREE.Vector3(), axis: new THREE.Vector3(), spin: 0, size: 1, show: 1, phase: 0 };
    const up = new THREE.Vector3();
    addUpdater((t) => {
      flights.forEach((f, i) => {
        const q = (t + f.off * 3.1) / f.span;
        const k = q - Math.floor(q);
        const go = Math.max(0, (k - f.wait) / (1 - f.wait));
        const e = go * go * (1.7 - 0.7 * go);
        s.root.copy(f.from.root).lerp(f.end, e);
        s.root.y += Math.sin(go * 9 + f.ph) * 1.1 * go * f.wob + 2.2 * Math.sin(Math.PI * go) * f.wob;
        s.root.x += Math.sin(go * 7 + f.ph * 2) * 0.9 * go;
        s.root.z += Math.cos(go * 8 + f.ph) * 0.9 * go;
        // upright under its parasol, swinging a little
        up.set(0.45 + 0.3 * Math.sin(t * 0.9 + f.ph), 1, 0.3 * Math.sin(t * 0.7 + f.ph * 2)).normalize();
        s.axis.copy(f.from.axis).lerp(up, smoothstep(0, 0.16, go)).normalize();
        s.spin = f.from.spin + go * 7 * f.wob;
        s.size = f.from.size;
        s.phase = f.from.phase;
        s.show = smoothstep(0, 0.05, k) * (1 - smoothstep(0.95, 1, k));
        hero.set(still + i, s, smoothstep(0, 0.06, go));
      });
      for (const a of [aRoot, aAxis, aLife]) a.needsUpdate = true;
    });

    // ---- gnats, pollen or fireflies
    {
      const n = coarse ? 90 : 170;
      const pos = new Float32Array(n * 3), seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([rng.range(-26, 30), rng.range(-12, 12), rng.range(8, -44)], i * 3);
        seed[i] = rng.next();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      put(new THREE.Points(g, shader('ClockDust', /* glsl */ `
        attribute float aSeed;
        varying vec4 vC;
        void main() {
          vec3 p = position;
          p.x = mod(p.x + uTime * (0.25 + 0.5 * aSeed) + 26.0, 56.0) - 26.0;
          p.y += 1.2 * sin(uTime * 0.4 + aSeed * 50.0);
          p.z += 1.2 * cos(uTime * 0.33 + aSeed * 80.0);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = max(-mv.z, 0.5);
          vec3 rd = p - cameraPosition;
          rd /= max(length(rd), 1e-3);
          float into = pow(max(dot(rd, uSunDir), 0.0), 6.0);
          float fly = ${P.flies ? 'step(aSeed, 0.36)' : '0.0'};
          float blink = smoothstep(0.1, 0.9, sin(uTime * (0.8 + aSeed * 2.0) + aSeed * 90.0));
          float r = mix(0.035 + 0.05 * aSeed, 0.3, fly);
          float size = r * 2.0 / (uPixel * d);
          float a = mix((0.1 + 0.9 * into) * min(size * size * 0.3, 1.0), blink * 1.5, fly) * smoothstep(4.0, 9.0, d);
          vC = vec4(mix(uSun * 0.7, vec3(1.9, 1.35, 0.34), fly), a);
          gl_PointSize = clamp(size, 1.6, 44.0);
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        varying vec4 vC;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vC.rgb * vC.a * exp(-r * r * 4.5) * smoothstep(1.0, 0.7, r), 1.0);
        }`, { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false })), 2005);
    }

    return {
      post: P.post,
      update() {
        lens.hide();
        renderer.getDrawingBufferSize(size);
        u.uPixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(size.y, 1);
        u.uFocus.value = camera.position.distanceTo(focus);
      },
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const a = Math.sin(t * 0.041);
        const b = Math.sin(t * 0.057 + 1.0);
        pos.set(lerp(0.6, -1.6, tall) + 2.6 * a, lerp(0.2, -0.6, tall) + 1.0 * b, lerp(15.6, 21, tall) + 1.4 * Math.cos(t * 0.041));
        look.set(lerp(0.9, -2.0, tall) + 0.5 * a, lerp(0.3, 0.2, tall) + 0.2 * b, -3);
        focus.set(-3.2, 0.9, 2.4);
      },
    };
  },
};
