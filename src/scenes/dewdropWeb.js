import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// Macro scale: one unit is about a centimetre. The web hangs round z = 0 and is what the lens is
// focused on; the meadow is painted far behind it.
const TAU = Math.PI * 2;
const HUB = [-1.35, 0.55];
const TIP = [3.35, 1.62, 0.55]; // the point of the grass blade that the great drop hangs from
const FAR = -60;
const WIDE = Math.tan((62 * Math.PI) / 180); // how much of the world the drops see

const MOODS = [
  {
    // green and gold, first light
    high: lin('#bcd79a', 0.55), low: lin('#ffe6a0', 0.75), tree: lin('#5d8f34', 0.42), far: lin('#c8c34e', 0.5), near: lin('#3c7d22', 0.42), bloom: lin('#ff8fa8', 0.6), deep: lin('#1a4a1a', 0.4),
    sun: lin('#ffdf9a', 1.0), sunAt: [0.3, 0.17], blade: lin('#6fae2c', 0.9), dry: lin('#d9b45c', 0.9), thread: lin('#fff4d8', 1.0),
    discs: [['#ffe9a8', 1.25], ['#fff6d6', 1.35], ['#d8ec7e', 0.95], ['#8fd06a', 0.75], ['#ffb3c0', 1.0], ['#ffc978', 1.1]], ice: 0,
    post: { exposure: 1.0, bloom: [0.4, 0.7, 0.9], vignette: 0.28, grade: { contrast: 1.07, saturation: 1.14, lift: '#050803', gain: '#fffdf6' } },
  },
  {
    // heather
    high: lin('#cdb8ea', 0.6), low: lin('#ffc9bd', 0.8), tree: lin('#7c6aa0', 0.42), far: lin('#ea86a8', 0.5), near: lin('#8f4a86', 0.42), bloom: lin('#ff6fa8', 0.62), deep: lin('#30503a', 0.4),
    sun: lin('#ffd2b4', 0.85), sunAt: [0.26, 0.2], blade: lin('#7da04c', 0.85), dry: lin('#dba58e', 0.9), thread: lin('#fff0f2', 1.0),
    discs: [['#ff9cc4', 1.05], ['#ffd6de', 1.3], ['#d49af0', 0.9], ['#ffc9a6', 1.15], ['#b6d088', 0.8], ['#ffffff', 1.1]], ice: 0,
    post: { exposure: 1.0, bloom: [0.42, 0.7, 0.9], vignette: 0.28, grade: { contrast: 1.06, saturation: 1.12, lift: '#080409', gain: '#fffcfc' } },
  },
  {
    // blue frost
    high: lin('#9cc4f0', 0.6), low: lin('#ffe8cf', 0.78), tree: lin('#4f7cab', 0.42), far: lin('#a9cbe8', 0.52), near: lin('#437ab4', 0.44), bloom: lin('#f2bfcc', 0.6), deep: lin('#1f4672', 0.42),
    sun: lin('#ffe0b8', 0.68), sunAt: [0.28, 0.15], blade: lin('#7fae9e', 0.8), dry: lin('#cdbfa8', 0.85), thread: lin('#f2f8ff', 1.25),
    discs: [['#d9ecff', 1.2], ['#ffffff', 1.3], ['#9cc6f0', 0.85], ['#ffe2c0', 1.15], ['#b9e2ea', 0.9], ['#f3cfdc', 0.85]], ice: 1,
    post: { exposure: 1.0, bloom: [0.4, 0.7, 0.92], vignette: 0.28, grade: { contrast: 1.07, saturation: 1.12, lift: '#03060c', gain: '#fcfeff' } },
  },
  {
    // after rain: silver light on red leaves
    high: lin('#dbe4ea', 0.66), low: lin('#fff0dc', 0.85), tree: lin('#c4582c', 0.44), far: lin('#ee8a34', 0.52), near: lin('#b0321c', 0.42), bloom: lin('#ffb93e', 0.62), deep: lin('#4a1a16', 0.42),
    sun: lin('#ffeccc', 0.72), sunAt: [0.27, 0.24], blade: lin('#93a03a', 0.85), dry: lin('#d8954a', 0.9), thread: lin('#ffffff', 1.05),
    discs: [['#ffb45e', 1.1], ['#fff2dc', 1.3], ['#f0683c', 0.95], ['#ffd98a', 1.15], ['#c7452c', 0.8], ['#dfeaf0', 1.05]], ice: 0,
    post: { exposure: 1.0, bloom: [0.4, 0.7, 0.92], vignette: 0.3, grade: { contrast: 1.07, saturation: 1.1, lift: '#070404', gain: '#fffefc' } },
  },
];

// ---------------------------------------------------------------------------------------------
// Shaders

const COMMON = /* glsl */ `
uniform float uTime;
uniform float uFocus;    // distance that is sharp
uniform float uPixel;    // size of a pixel one unit away
uniform float uSpring;   // the blade bobbing after its drop has let go
uniform vec3 uSunCol;
uniform vec2 uSunAt;     // on the plane one unit ahead
uniform vec3 uHigh;
uniform vec3 uLow;

// The breeze is one smooth field, so whatever hangs on something else stays on it.
vec3 sway(vec3 p) {
  float t = uTime;
  float g = 0.65 + 0.35 * sin(t * 0.13) * sin(t * 0.071 + 1.0);
  vec3 s = vec3(0.075 * sin(t * 0.53 + p.x * 0.13 + p.y * 0.1) + 0.03 * sin(t * 1.37 + p.y * 0.35),
                0.03 * sin(t * 0.71 + p.x * 0.4),
                0.16 * sin(t * 0.47 + p.x * 0.22 + p.y * 0.15)) * g;
  float web = (1.0 - smoothstep(0.5, 6.2, length(p.xy - vec2(${HUB[0].toFixed(2)}, ${HUB[1].toFixed(2)})))) * (1.0 - smoothstep(2.0, 3.5, abs(p.z)));
  s.z += web * g * (0.13 * sin(t * 1.7 + p.x * 0.8) + 0.06 * sin(t * 2.9 + p.y * 1.2));
  s.xy += web * (0.35 + 0.65 * smoothstep(0.75, 0.95, g)) * 0.014 * vec2(sin(t * 6.1 + p.y * 2.6), sin(t * 7.3 + p.x * 2.9));
  vec3 d = p - vec3(${TIP.map((x) => x.toFixed(2)).join(', ')});
  s.y += uSpring * exp(-dot(d, d) * 0.1);
  return s;
}

// Size of the blur circle for something this far off, in its own units; never under a pixel.
float blurAt(float d) {
  float x = abs(d - uFocus) / uFocus;
  return max(1.15 * x * x / (x + 0.5), uPixel * d * 0.75);
}
`;

const MEADOW = /* glsl */ `
uniform vec3 uTree;
uniform vec3 uFarCol;
uniform vec3 uNear;
uniform vec3 uBloom;
uniform vec3 uDeep;
uniform float uSharp;    // 0 as the open lens blurs it, 1 as the tiny picture in a drop

vec3 meadow(vec2 p) {
  float k = uSharp;
  vec2 ds = p - uSunAt;
  float sd = length(ds);
  vec3 sky = mix(uLow, uHigh, smoothstep(0.0, 0.75, p.y + 0.08));
  sky *= 0.93 + 0.2 * dsNoise(p * 2.3 + 4.0);
  if (k > 0.0) {
    vec3 clear_ = mix(uHigh, uHigh * vec3(0.55, 0.8, 1.35), 0.75);
    sky = mix(mix(uLow, clear_, smoothstep(0.1, 0.7, p.y)), uLow * 1.35, smoothstep(0.5, 0.75, dsFbm(p * vec2(1.6, 3.4) + 3.0)) * 0.8);
  }
  // trees along the far edge of the field
  float top = 0.2 + 0.26 * dsNoise(vec2(p.x * 2.1 + 3.0, 1.0)) + 0.08 * dsNoise(vec2(p.x * 6.0, 4.0)) + k * 0.06 * dsNoise(vec2(p.x * 24.0, 9.0)) + k * 0.03 * dsNoise(p * 60.0);
  top += k * (0.16 * sqrt(abs(sin(p.x * 5.3 + 0.7))) * abs(sin(p.x * 2.1 + 2.0)) - 0.12);
  top -= 0.12 * exp(-ds.x * ds.x * 16.0);
  float soft = mix(0.13, 0.008, k);
  vec3 tree = uTree * (0.45 + 1.0 * dsNoise(p * vec2(4.0, 5.0)) * dsNoise(p * vec2(7.0, 9.0) + 5.0) * 2.0) + uLow * 0.05;
  vec3 c = mix(tree, sky, smoothstep(top - soft, top + soft, p.y));
  // the field, running from gold into deep green underfoot
  float h = -0.09 + 0.03 * sin(p.x * 1.7 + 1.0);
  float v = max(h - p.y, 0.0);
  vec2 g = vec2(p.x / (v + 0.16), 1.0 / (v + 0.12));
  float patchy = dsNoise(g * vec2(1.1, 0.9)) * 0.65 + dsNoise(g * vec2(2.7, 1.7) + 7.0) * 0.35;
  // blurred, the rows near the horizon run together
  patchy = mix(patchy, dsNoise(p * vec2(2.6, 3.4) + 21.0), (1.0 - k) * 0.85);
  vec3 field = mix(uFarCol, uNear, smoothstep(0.0, 0.42, v + 0.16 * (patchy - 0.5)));
  field = mix(field, uDeep, smoothstep(0.3, 1.0, v));
  field = mix(field, uBloom, smoothstep(0.5, 0.78, patchy) * 0.6 * exp(-v * 1.4));
  field *= 0.8 + 0.5 * dsNoise(p * vec2(3.1, 2.2) + 11.0);
  if (k > 0.0) {
    // tufts and shadows in perspective, greener than the blur makes them look
    float tufts = dsNoise(g * vec2(15.0, 5.0)) * 0.6 + dsNoise(g * vec2(34.0, 9.0) + 5.0) * 0.4;
    field = mix(field, uNear, 0.35 * smoothstep(0.0, 0.2, v)) * (0.25 + 1.5 * tufts);
    vec2 q = g * vec2(5.0, 4.0);
    float dotty = 1.0 - smoothstep(0.1, 0.32, length(fract(q) - 0.5));
    field = mix(field, uBloom * 1.4, dotty * step(0.55, dsHash12(floor(q))) * smoothstep(0.02, 0.1, v) * 0.8);
  }
  float s2 = mix(0.07, 0.006, k);
  c = mix(c, field, 1.0 - smoothstep(h - s2, h + s2, p.y));
  c = mix(c, c * c * 2.6, 0.6 * k); // the little picture is crisper than the blurred one
  // sunlight spilling over everything near the sun
  c += uSunCol * (0.5 * exp(-sd * sd * 26.0) + 0.3 * exp(-sd * 4.2));
  c += uSunCol * mix(1.3 * exp(-sd * sd * 260.0), 9.0 * (1.0 - smoothstep(0.035, 0.07, sd)), k);
  c += uSunCol * 0.13 * exp(-abs(p.y - h) * 9.0) * exp(-abs(ds.x) * 1.3);
  return c;
}
`;

// ---------------------------------------------------------------------------------------------
// Soft ribbons: threads, blades, stems, seed husks and legs. Each is a strip that faces the eye and
// widens as it goes out of focus, its edge as soft as the blur is wide.

function ribbons() {
  const pos = [], dir = [], shape = [], col = [], idx = [];
  return {
    get count() {
      return idx.length / 3;
    },
    // pts: [x, y, z]; width: number or (u) => half width; color: rgb or (u) => rgb;
    // kind 0 leaf, 1 thread, 2 plain
    add(pts, width, color, kind) {
      const n = pts.length;
      const base = pos.length / 3 / 2;
      let run = 0;
      const total = pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1], p[2] - pts[i][2]), 0) || 1;
      for (let i = 0; i < n; i++) {
        const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
        if (i) run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
        const u = run / total;
        const w = typeof width === 'function' ? width(u) : width;
        const c = typeof color === 'function' ? color(u) : color;
        for (const s of [-1, 1]) {
          pos.push(...pts[i]);
          dir.push(((b[0] - a[0]) / l) * total, ((b[1] - a[1]) / l) * total, ((b[2] - a[2]) / l) * total); // as long as the strip
          shape.push(s, w, u, kind);
          col.push(...c);
        }
        if (i) {
          const k = (base + i) * 2;
          idx.push(k - 2, k - 1, k, k - 1, k + 1, k);
        }
      }
    },
    mesh(uniforms, order) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
      g.setAttribute('aShape', new THREE.Float32BufferAttribute(shape, 4));
      g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      const m = new THREE.Mesh(
        g,
        new THREE.ShaderMaterial({
          name: 'DewRibbon',
          uniforms,
          vertexShader: COMMON + /* glsl */ `
            attribute vec3 aDir;
            attribute vec4 aShape;
            attribute vec3 aCol;
            varying vec3 vCol;
            varying vec4 vS;   // across, softness, along, kind
            varying vec3 vP;
            varying float vThin;
            varying float vEnd; // how many blur widths to the tip
            void main() {
              vec3 p = position + sway(position);
              vec4 mv = viewMatrix * vec4(p, 1.0);
              float d = max(-mv.z, 0.2);
              float b = blurAt(d);
              vec3 t = (viewMatrix * vec4(aDir, 0.0)).xyz;
              vec3 across = cross(t, mv.xyz);
              across *= 1.0 / max(length(across), 1e-4);
              float w = max(aShape.y, 1e-4);
              float full = w + b;
              mv.xyz += across * aShape.x * full;
              vS = vec4(aShape.x * full / max(w, b * 0.5), b / max(w, b * 0.5), aShape.z, aShape.w);
              // a thread thinner than its blur keeps its light but spreads it
              vThin = min(w / (b * 0.72), 1.0);
              vEnd = (1.0 - aShape.z) * length(aDir) / max(b * 1.7, 1e-4);
              vCol = aCol;
              vP = mv.xyz;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
            uniform float uIce;
            varying vec3 vCol;
            varying vec4 vS;
            varying vec3 vP;
            varying float vThin;
            varying float vEnd;
            void main() {
              float x = abs(vS.x);
              float soft = max(vS.y, 1e-3);
              float a = 1.0 - smoothstep(1.0 - min(soft, 1.0), 1.0 + soft, x);
              if (vS.w < 0.5 || vS.w > 1.5) a *= mix(1.0, smoothstep(0.0, 1.0, vEnd), smoothstep(0.1, 0.5, soft)) * vThin;
              vec2 at = vP.xy / max(-vP.z, 0.1);
              float sd = length(at - uSunAt);
              float back = exp(-sd * 2.2);
              vec3 c = vCol;
              if (vS.w < 0.5) {
                // a leaf against the light: veins, a pale midrib, a glowing edge
                float fine = 1.0 - smoothstep(0.05, 0.5, soft);
                float vein = 0.86 + 0.28 * dsNoise(vec2(vS.x * 15.0, vS.z * 5.0)) * fine;
                float rib = exp(-vS.x * vS.x * 160.0) * fine;
                float fold = mix(1.0, mix(0.72, 1.12, smoothstep(-0.2, 0.25, vS.x)), fine);
                c *= vein * fold * (0.45 + 0.35 * dsNoise(vec2(vS.z * 6.0, 3.0)) + 1.0 * back);
                c += vCol * rib * 0.5 + uSunCol * back * 0.16;
                c += (uSunCol * 0.5 * back + uHigh * 0.16) * smoothstep(0.72, 0.98, x) * fine;
                float rime = uIce * fine * (0.35 + 0.65 * smoothstep(0.35, 1.0, x)) * smoothstep(0.3, 0.75, dsNoise(vP.xy * 26.0) * 0.6 + dsNoise(vP.xy * 9.0) * 0.5);
                c = mix(c, vec3(0.82, 0.9, 1.0) * (0.65 + 0.7 * back), rime * 0.75);
              } else if (vS.w < 1.5) {
                // silk catches the light in short lengths, with a breath of colour
                float glint = 0.5 + 0.5 * sin(vS.z * 40.0 + vP.x * 5.0 + vP.y * 7.0 + uTime * 0.5);
                vec3 hue = 0.5 + 0.5 * cos(6.28318 * (vec3(0.0, 0.33, 0.67) + vP.x * 0.5 + vP.y * 0.31 + uTime * 0.03));
                c *= 0.5 + 0.35 * glint + 1.1 * back;
                c *= mix(vec3(1.0), 0.65 + 0.7 * hue, 0.35);
                a *= vThin * (0.75 + 0.25 * glint);
                a *= mix(1.0, 0.75 + 0.5 * dsNoise(vP.xy * 40.0), uIce);
              } else {
                c *= (0.5 + 0.9 * back) * (0.75 + 0.35 * sqrt(max(1.0 - min(x * x, 1.0), 0.0)));
                c += (uSunCol * 0.4 * back + uHigh * 0.1) * smoothstep(0.6, 1.0, x);
                c = mix(c, vec3(0.85, 0.92, 1.0) * (0.6 + 0.6 * back), uIce * 0.45);
              }
              gl_FragColor = vec4(max(c, 0.0), clamp(a, 0.0, 1.0));
            }`,
          transparent: true,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      m.frustumCulled = false;
      m.renderOrder = order;
      return m;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Drops. Each faces the eye and bends the view through it as a ball of water does, so it holds the
// meadow small and upside down.

function drops(uniforms, list, spare, order) {
  const n = list.length + spare;
  const at = new Float32Array(n * 4);
  const how = new Float32Array(n * 4); // stretch, seed, kind (0 bead, 1 hanging), 0
  list.forEach((d, i) => {
    at.set([d.p[0], d.p[1], d.p[2], d.r], i * 4);
    how.set([d.stretch ?? 1.04, d.seed, d.kind ?? 0, 0], i * 4);
  });
  for (let i = list.length; i < n; i++) how.set([1.05, (i * 0.618) % 1, 0, 0], i * 4);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const atA = new THREE.InstancedBufferAttribute(at, 4);
  const howA = new THREE.InstancedBufferAttribute(how, 4);
  g.setAttribute('aAt', atA);
  g.setAttribute('aHow', howA);
  g.instanceCount = n;
  const m = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'DewDrop',
      uniforms,
      vertexShader: COMMON + /* glsl */ `
        attribute vec4 aAt;
        attribute vec4 aHow;
        varying vec2 vQ;
        varying vec4 vHow;   // softness, seed, kind, pixels across
        varying vec3 vP;
        varying float vStretch;
        void main() {
          vec3 p = aAt.xyz + sway(aAt.xyz);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = max(-mv.z, 0.2);
          float r = max(aAt.w, 1e-4);
          float b = blurAt(d);
          float grow = 1.0 + b / r;
          vec2 box = position.xy * grow;
          // hanging drops have a neck above
          if (aHow.z > 0.5 && position.y > 0.0) box.y = 1.75 + b / r;
          vQ = box;
          mv.xy += box * r * vec2(1.0, aHow.x);
          vHow = vec4(b / r, aHow.y, aHow.z, r / (uPixel * d));
          vP = mv.xyz;
          vStretch = aHow.x;
          gl_Position = aAt.w > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
        uniform sampler2D uWorld;
        uniform float uIce;
        uniform vec3 uNear;
        varying vec2 vQ;
        varying vec4 vHow;
        varying vec3 vP;
        varying float vStretch;

        vec3 world(vec3 d) {
          vec2 p = d.xy / max(-d.z, 0.25);
          return texture2D(uWorld, clamp(p / ${WIDE.toFixed(4)} * 0.5 + 0.5, 0.004, 0.996)).rgb;
        }

        void main() {
          vec2 s = vQ;
          float slope = 0.0;
          if (vHow.z > 0.5 && s.y > 0.25) {
            // above its widest part the drop draws in to a neck
            float u = clamp((s.y - 0.25) / 1.5, 0.0, 1.0);
            float half_ = mix(0.968, 0.3, smoothstep(0.0, 1.0, u));
            slope = 0.62 * sin(3.14159 * u);
            float x = s.x / half_ * 0.968;
            s = vec2(x, mix(0.25 * (1.0 - u) + slope * 0.6, 0.25, min(x * x / 0.937, 1.0))); // meets the ball below without a seam
          }
          float r = length(s);
          float b = max(vHow.x, 1e-3);
          float a = 1.0 - smoothstep(1.0 - min(b, 1.0) , 1.0 + b, r);
          if (a <= 0.002) discard;
          float seed = vHow.y;
          float sharp = 1.0 - smoothstep(0.25, 1.1, b);
          float q = min(r, 0.995);
          vec2 e = s / max(r, 1e-3);
          vec3 v = normalize(vP);

          // Refraction in and out of a ball: the ray turns twice towards the axis.
          float ri = asin(q);
          float turn = 2.0 * (ri - asin(q / 1.333));
          vec3 c;
          float big = smoothstep(14.0, 34.0, vHow.w);
          if (big > 0.0) {
            // in the great drops the colours part a little
            vec3 k = turn * vec3(0.97, 1.0, 1.035);
            c.r = world(v * cos(k.r) - vec3(e, 0.0) * sin(k.r)).r;
            c.g = world(v * cos(k.g) - vec3(e, 0.0) * sin(k.g)).g;
            c.b = world(v * cos(k.b) - vec3(e, 0.0) * sin(k.b)).b;
          } else c = world(v * cos(turn) - vec3(e, 0.0) * sin(turn));
          c = min(c, vec3(7.0));
          c *= mix(1.08, 0.5, smoothstep(0.72, 0.985, q));

          // the skin mirrors the sky behind us
          vec3 n = vec3(s * (q / max(r, 1e-3)), sqrt(max(1.0 - q * q, 0.0)));
          float f = 0.02 + 0.98 * pow(1.0 - n.z, 4.0);
          vec3 mirror = mix(uNear * 0.6, uHigh * 1.15 + 0.12, smoothstep(-0.35, 0.65, n.y + n.x * 0.15));
          c = mix(c, mirror, f * 0.85);
          vec2 w = s - vec2(-0.36, 0.47);
          w = vec2(w.x * 0.8 + w.y * 0.6, w.y * 0.8 - w.x * 0.6);
          c += (uHigh + 0.35) * 0.85 * (1.0 - smoothstep(0.55, 1.0, length(w * vec2(3.4, 7.5)))) * mix(0.7, 1.0, big);

          // light gathered on the side away from the sun, and a sliver of rainbow beside it
          vec2 to = vP.xy / max(-vP.z, 0.1) - uSunAt;
          vec2 away = to / max(length(to), 1e-3);
          float side = max(dot(e, away), 0.0);
          float near = exp(-length(to) * 1.3);
          c += uSunCol * (0.35 + 1.1 * near) * pow(side, 3.0) * smoothstep(0.55, 0.9, q) * (1.0 - smoothstep(0.93, 1.0, q));
          float band = (q - 0.66) / 0.24;
          vec3 hue = clamp(vec3(1.5 - abs(4.0 * band - 3.2), 1.5 - abs(4.0 * band - 2.0), 1.5 - abs(4.0 * band - 0.8)), 0.0, 1.0);
          float arc = smoothstep(0.35, 0.95, dot(e, vec2(cos(seed * 6.28318), sin(seed * 6.28318)) * 0.55 + away * 0.6));
          c += hue * arc * smoothstep(0.0, 0.2, band) * (1.0 - smoothstep(0.8, 1.0, band)) * (0.25 + 0.5 * fract(seed * 7.0)) * (0.7 + 0.3 * sin(uTime * 0.7 + seed * 40.0));

          if (uIce > 0.0) {
            // frozen: clouded inside, with needles across the face
            float needles = abs(sin(atan(s.y, s.x + 1e-4) * (5.0 + floor(seed * 4.0)) + seed * 20.0 + dsNoise(s * 4.0 + seed * 9.0) * 2.0));
            vec3 milk = mix(vec3(0.62, 0.78, 0.96), vec3(1.0), needles * 0.7) * (0.55 + 0.35 * n.y + 0.75 * near);
            c = mix(c, milk * mix(1.0, 0.8, big), (0.42 + 0.25 * needles * q) * mix(1.0, 0.6, big));
          }

          // now and then one of them finds the sun
          float wink = pow(0.5 + 0.5 * sin(uTime * (0.35 + 0.4 * seed) + seed * 97.0), 40.0);
          vec2 g = s - away * 0.35;
          c += uSunCol * wink * 14.0 * exp(-dot(g, g) * 26.0);

          // out of focus a drop is just a disc of the light it gathers
          vec3 disc = (uLow * 0.55 + uHigh * 0.35) * 0.8 + uSunCol * near * 1.3;
          c = mix(disc, c, sharp);
          a *= mix(0.62 / (1.0 + b * 0.9), 1.0, sharp);
          gl_FragColor = vec4(max(c, 0.0), a);
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  m.frustumCulled = false;
  m.renderOrder = order;
  return { mesh: m, at, how, atA, howA, first: list.length };
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'dewdrop-web',
  title: 'Dewdrop Web',
  subtitle: 'A spider’s web at first light, the meadow upside down in every drop',
  swatch: ['#ffe9a8', '#5f9a35'],
  seed: 8,
  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = MOODS[Math.floor(rng.next() * MOODS.length) % MOODS.length];
    const narrow = 1 - clamp(camera.aspect / 1.4, 0.35, 1);
    const V = (c) => ({ value: new THREE.Vector3(...c) });
    const stand = 10 + 8.6 * narrow;

    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uFocus: { value: stand },
      uPixel: { value: 0.0016 },
      uSpring: { value: 0 },
      uSunCol: V(P.sun),
      uSunAt: { value: new THREE.Vector2(...P.sunAt) },
      uHigh: V(P.high),
      uLow: V(P.low),
      uTree: V(P.tree),
      uFarCol: V(P.far),
      uNear: V(P.near),
      uBloom: V(P.bloom),
      uDeep: V(P.deep),
      uIce: { value: P.ice },
      uWorld: { value: null },
    };

    // ---- the meadow, once for the eye and once, sharper and wider, for the drops to look at
    const paint = (sharp) =>
      new THREE.ShaderMaterial({
        name: 'DewMeadow',
        uniforms: { ...uniforms, uSharp: { value: sharp } },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: NOISE_GLSL + COMMON + MEADOW + /* glsl */ `
          varying vec3 vDir;
          void main() {
            vec2 p = vDir.xy / max(-vDir.z, 0.02);
            gl_FragColor = vec4(max(meadow(p), 0.0), 1.0);
          }`,
        side: THREE.BackSide,
        depthTest: false,
        depthWrite: false,
      });
    const dome = (sharp) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), paint(sharp));
      m.frustumCulled = false;
      m.renderOrder = -999;
      m.onBeforeRender = (r, s, cam) => {
        m.position.setFromMatrixPosition(cam.matrixWorld);
        m.scale.setScalar(40);
        m.updateMatrixWorld();
      };
      return m;
    };
    scene.add(dome(0));

    // ---- discs of light: every bright thing out there, seen by a wide open lens
    const DISCS = 190;
    const spot = new Float32Array(DISCS * 4), tint = new Float32Array(DISCS * 4), form = new Float32Array(DISCS * 4);
    const blades6 = rng.pick([6, 7, 8]);
    for (let i = 0; i < DISCS; i++) {
      const big = rng.next() ** 2.2;
      const nearSun = rng.next() < 0.45;
      const x = nearSun ? P.sunAt[0] + (rng.next() + rng.next() - 1) * 0.5 : rng.range(-1.15, 1.15);
      const y = nearSun ? P.sunAt[1] - 0.12 + (rng.next() + rng.next() - 1) * 0.42 : rng.range(-0.75, 0.42) * (rng.next() < 0.8 ? 1 : 1.3);
      const c = lin(...rng.pick(P.discs));
      const lum = rng.range(0.35, 1) * (nearSun ? 1.15 : 0.9);
      spot.set([x * 72, y * 72, FAR - rng.range(0, 8), 1.0 + big * 5.2], i * 4);
      tint.set([c[0] * lum, c[1] * lum, c[2] * lum, lerp(0.8, 0.34, big) * rng.range(0.5, 1)], i * 4);
      form.set([rng.next() < 0.4 ? blades6 : 0, rng.range(0, 6), rng.next(), rng.range(0.03, 0.11)], i * 4);
    }
    const lights = (small) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      g.setAttribute('aSpot', new THREE.InstancedBufferAttribute(spot, 4));
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
      g.setAttribute('aForm', new THREE.InstancedBufferAttribute(form, 4));
      g.instanceCount = DISCS;
      const m = new THREE.Mesh(
        g,
        new THREE.ShaderMaterial({
          name: 'DewBokeh',
          uniforms: { ...uniforms, uSmall: { value: small } },
          vertexShader: /* glsl */ `
            attribute vec4 aSpot; attribute vec4 aTint; attribute vec4 aForm;
            uniform float uTime; uniform float uSmall;
            varying vec2 vQ; varying vec4 vC; varying vec4 vF; varying vec2 vOff;
            void main() {
              float t = uTime;
              float s = aForm.z;
              vec3 p = aSpot.xyz + vec3(sin(t * 0.13 + s * 40.0), cos(t * 0.11 + s * 70.0), 0.0) * 0.5;
              float breathe = 0.72 + 0.28 * sin(t * (0.22 + 0.4 * s) + s * 50.0);
              vec4 mv = viewMatrix * vec4(p, 1.0);
              mv.xy += position.xy * aSpot.w * uSmall * (0.94 + 0.08 * breathe);
              vQ = position.xy * 1.04;
              vC = vec4(aTint.rgb, aTint.a * breathe);
              vF = aForm;
              vOff = mv.xy / max(-mv.z, 1.0);
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            varying vec2 vQ; varying vec4 vC; varying vec4 vF; varying vec2 vOff;
            void main() {
              float r = length(vQ);
              if (vF.x > 0.5) {
                float w = 6.28318 / vF.x;
                float a = atan(vQ.y, vQ.x + 1e-5) + vF.y;
                float h = mod(a, w) - w * 0.5;
                r *= mix(1.0, cos(h) / cos(w * 0.5) * 0.985, 0.8);
              }
              // towards the corners the barrel of the lens bites into the disc
              r = max(r, length(vQ + vOff * 0.55) * 0.93);
              float e = vF.w;
              float a = 1.0 - smoothstep(1.0 - e * 2.0, 1.0, r);
              float ring = smoothstep(0.62, 0.95, r);
              float k = a * (0.72 + 0.42 * ring) * vC.a;
              gl_FragColor = vec4(vC.rgb * k * 1.25, k * 0.8);
            }`,
          transparent: true,
          depthTest: false,
          depthWrite: false,
          blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor,
          blendDst: THREE.OneMinusSrcAlphaFactor,
        }),
      );
      m.frustumCulled = false;
      m.renderOrder = 1;
      return m;
    };
    scene.add(lights(1));

    const glass = new THREE.WebGLRenderTarget(512, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    uniforms.uWorld.value = glass.texture;
    const inside = new THREE.Scene();
    inside.add(dome(1), lights(0.3));
    const wideCam = new THREE.PerspectiveCamera(124, 1, 0.5, 200);

    // ---- the web
    const leaf = P.blade, dry = P.dry, silk = P.thread;
    const beads = [];
    const web = ribbons();
    // the plane of the web leans, so its right side comes towards us and its left goes away
    const lean = (x, y) => [x, y, (x - HUB[0]) * 0.24 - (y - HUB[1]) * 0.09];
    const anchors = [[4.75, 2.7], [1.9, 5.3], [-3.5, 5.5], [-6.5, 1.7], [-6.05, -3.3], [-3.0, -5.3], [1.1, -5.1], [4.35, -2.3]];
    const reach = (a) => {
      const [c, s] = [Math.cos(a), Math.sin(a)];
      let best = 9;
      anchors.forEach((p, i) => {
        const q = anchors[(i + 1) % anchors.length];
        const [px, py, ex, ey] = [p[0] - HUB[0], p[1] - HUB[1], q[0] - p[0], q[1] - p[1]];
        const den = c * ey - s * ex;
        if (Math.abs(den) < 1e-6) return;
        const t = (px * ey - py * ex) / den;
        const u = (px * s - py * c) / den;
        if (t > 0 && u >= 0 && u <= 1) best = Math.min(best, t);
      });
      return best;
    };
    const line = (a, b, sag, steps, w, tone = 1) => {
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const drop = sag * 4 * u * (1 - u);
        pts.push(lean(lerp(a[0], b[0], u), lerp(a[1], b[1], u) - drop));
      }
      web.add(pts, w, silk.map((c) => c * tone), 1);
      return pts;
    };
    // water beads up at even distances, a large one and then a few small
    const string = (pts, gap, size, chance = 1) => {
      let run = rng.range(0, gap);
      let next = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const [a, b] = [pts[i], pts[i + 1]];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        while (run < l) {
          const u = run / l;
          const big = next % 3 === 0;
          const r = size * (big ? rng.range(0.8, 1.35) : rng.range(0.34, 0.66));
          if (rng.next() < chance) beads.push({ p: [lerp(a[0], b[0], u), lerp(a[1], b[1], u) - r * 0.35, lerp(a[2], b[2], u)], r, seed: rng.next() });
          run += gap * rng.range(0.8, 1.2) * (big ? 1.15 : 0.85);
          next++;
        }
        run -= l;
      }
    };
    const SPOKES = 27;
    const spokes = [];
    for (let i = 0; i < SPOKES; i++) {
      const a = ((i + rng.range(-0.22, 0.22)) / SPOKES) * TAU;
      spokes.push({ a, far: reach(a) });
    }
    const on = (i, f) => {
      const s = spokes[((i % SPOKES) + SPOKES) % SPOKES];
      const r = f * lerp(4.3, s.far, f);
      return [HUB[0] + Math.cos(s.a) * r, HUB[1] + Math.sin(s.a) * r];
    };
    const tornAt = rng.range(-0.95, -0.7);
    const torn = (i, f) => {
      const a = (((spokes[((i % SPOKES) + SPOKES) % SPOKES].a + 0.12 - tornAt + Math.PI) % TAU) + TAU) % TAU - Math.PI;
      return Math.abs(a) < 0.42 * smoothstep(0.35, 0.7, f) + 0.05 && f > 0.42;
    };
    anchors.forEach((p, i) => {
      const q = anchors[(i + 1) % anchors.length];
      const mid = [lerp((p[0] + q[0]) / 2, HUB[0], 0.045), lerp((p[1] + q[1]) / 2, HUB[1], 0.045)];
      string(line(p, mid, 0.02, 6, 0.013), 0.24, 0.088);
      string(line(mid, q, 0.02, 6, 0.013), 0.24, 0.088);
    });
    spokes.forEach((s, i) => {
      const end = [HUB[0] + Math.cos(s.a) * s.far * 0.985, HUB[1] + Math.sin(s.a) * s.far * 0.985];
      const pts = line(HUB, end, 0.05, 12, 0.0085, 0.85);
      string(pts.slice(1), 0.31, 0.034, 0.8);
      if (torn(i, 0.7)) {
        // loose ends hang where the web has given way
        const top = on(i, rng.range(0.6, 0.85));
        const len = rng.range(0.5, 1.5);
        const hang = [];
        for (let j = 0; j <= 8; j++) hang.push(lean(top[0] + 0.12 * Math.sin(j * 0.6) * (j / 8), top[1] - (len * j) / 8));
        web.add(hang, 0.008, silk, 1);
        string(hang, 0.17, 0.06);
        const e = hang[8];
        beads.push({ p: [e[0], e[1] - 0.08, e[2]], r: rng.range(0.1, 0.15), seed: rng.next(), stretch: 1.12 });
      }
    });
    // the catching spiral
    const TURNS = 15;
    for (let k = 0; k < TURNS; k++) {
      for (let i = 0; i < SPOKES; i++) {
        const f = (j) => 0.16 + (0.76 * (k + j / SPOKES)) / TURNS;
        const f0 = f(i) + 0.007 * Math.sin(k * 5.1 + i * 2.3), f1 = f(i + 1) + 0.007 * Math.sin(k * 5.1 + (i + 1) * 2.3);
        if (torn(i, f0) && rng.next() < 0.93) continue;
        if (rng.next() < 0.025) continue;
        const [a, b] = [on(i, f0), on(i + 1, f1)];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const pts = line(a, b, 0.035 * l * l + 0.015 * l + rng.range(0, 0.02), 6, 0.0085);
        string(pts, 0.175, lerp(0.05, 0.078, f0) * rng.range(0.85, 1.15), 0.97);
      }
    }
    // the hub, spun over and over
    for (let k = 0; k < 5; k++) {
      const ring = [];
      for (let i = 0; i <= SPOKES; i++) {
        const [x, y] = on(i, 0.02 + 0.022 * k + 0.006 * Math.sin(i * 3.1 + k));
        ring.push(lean(x, y));
      }
      web.add(ring, 0.0075, silk, 1);
      if (k > 1) string(ring, 0.16, 0.026, 0.8);
    }

    // ---- grass: behind, in focus, and in front
    const behind = ribbons(), held = ribbons(), front = ribbons();
    const curve = (a, b, c, n) => {
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        pts.push([0, 1, 2].map((j) => (1 - u) ** 2 * a[j] + 2 * u * (1 - u) * b[j] + u * u * c[j]));
      }
      return pts;
    };
    const taper = (w) => (u) => w * Math.min(1, 0.55 + u * 1.6) * Math.max(1 - u ** 3.2, 0.02);
    const mixc = (a, b, t, k = 1) => a.map((x, i) => lerp(x, b[i], t) * k);
    for (let i = 0; i < 26; i++) {
      const z = -rng.range(2.5, 13);
      const x = rng.range(-1, 1) * (9 - z) * 0.95;
      const h = rng.range(-2.5, 3.6) - z * 0.08;
      const bend = rng.range(-2.4, 2.4);
      const tone = mixc(P.near, leaf, rng.range(0.2, 0.9), rng.range(0.8, 1.15));
      const pts = curve([x, -13, z], [x + bend * 0.2, h - 2, z], [x + bend, h, z], 14);
      behind.add(pts, taper(rng.range(0.08, 0.26)), mixc(tone, P.low, clamp(-z / 34, 0, 0.5)), 0);
    }
    // a feathery grass that carries the web on the left
    const plume = (foot, bow, top, size, n) => {
      const stem = curve(foot, bow, top, 26);
      held.add(stem, (u) => 0.062 * (1 - 0.72 * u), mixc(leaf, dry, 0.45), 2);
      for (let i = 0; i < n; i++) {
        const u = 1 - (i / n) * size;
        const at = clamp(u, 0, 1) * 26;
        const j = Math.min(Math.floor(at), 25);
        const p = [0, 1, 2].map((q) => lerp(stem[j][q], stem[j + 1][q], at - j));
        const side = i % 2 ? 1 : -1;
        const out = side * rng.range(0.22, 0.42) * Math.sin(Math.PI * clamp((i / n) * 0.8 + 0.14, 0, 1));
        const up = rng.range(0.28, 0.42);
        const tone = mixc(dry, P.bloom, rng.range(0, 0.35), rng.range(0.75, 1.1));
        const zz = p[2] + rng.range(-0.15, 0.15);
        const husk = curve([p[0], p[1], zz], [p[0] + out * 0.9, p[1] + up * 0.35, zz], [p[0] + out * 1.15, p[1] + up, zz], 6);
        held.add(husk, (q) => 0.074 * Math.sin(Math.PI * clamp(q * 0.9 + 0.08, 0, 1)), tone, 2);
        const e = husk[6];
        held.add(curve(e, [e[0] + out * 0.25, e[1] + 0.2, zz], [e[0] + out * 0.7, e[1] + rng.range(0.35, 0.6), zz], 5), 0.009, mixc(dry, P.low, 0.5, 1.2), 1);
        if (rng.next() < 0.75) beads.push({ p: [p[0] + out * rng.range(0.7, 1.1), p[1] + up * rng.range(0.4, 0.95), zz], r: rng.range(0.035, 0.085), seed: rng.next() });
      }
    };
    plume([-7.0, -11, -1.4], [-6.5, 0, -1.4], [-5.35, 5.6, -1.3], 0.3, 44);
    plume([-5.2, -11, -1.0], [-5.95, -2.5, -1.0], [-7.7, 2.9, -1.2], 0.26, 30);
    const holder = curve([5.7, -11, 1.4], [5.0, -1, 1.4], [4.3, 6.4, 1.3], 24);
    held.add(holder, (u) => 0.085 * (1 - 0.6 * u), leaf, 2);
    for (let i = 0; i < 46; i++) {
      const q = holder[Math.floor(rng.range(11, 24))];
      beads.push({ p: [q[0] + rng.sign() * 0.055, q[1] + rng.range(-0.35, 0.35), q[2]], r: rng.range(0.03, 0.08), seed: rng.next() });
    }
    const low = curve([-2.2, -10, -0.2], [-1.6, -5.2, -0.1], [2.4, -4.85, 0.6], 18);
    held.add(low, taper(0.2), mixc(leaf, P.near, 0.3), 0);
    // the arching blade with the great drops
    const arch = curve([9.6, 0.6, 1.4], [6.7, 5.5, 0.9], TIP, 34);
    held.add(arch, (u) => 0.36 * Math.max(1 - u ** 2.6, 0.02) + 0.03, leaf, 0);
    for (let i = 3; i < 33; i++) {
      // fine dew along both of its edges
      const [a, b] = [arch[i], arch[i + 1]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const w = 0.36 * Math.max(1 - (i / 34) ** 2.6, 0.02) + 0.03;
      for (const e of [-1, 1]) for (let q = 0; q < 2; q++) {
        if (rng.next() < 0.25) continue;
        const u = rng.next();
        beads.push({ p: [lerp(a[0], b[0], u) - (e * w * (b[1] - a[1])) / l, lerp(a[1], b[1], u) + (e * w * (b[0] - a[0])) / l, a[2]], r: rng.range(0.03, 0.075), seed: rng.next() });
      }
    }
    // big soft blades by the lens
    const span = 1 + 0.2 * narrow;
    for (const [x0, y0, x1, y1, d, w, t] of [[-3.6, -4.2, -1.75, -0.1, 5.4, 0.3, 0.2], [-2.6, -4.2, -3.1, 0.9, 5.0, 0.22, 0.6], [3.7, -4.4, 2.35, -0.85, 5.2, 0.32, 0.35], [2.9, -4.4, 3.5, 0.3, 4.7, 0.2, 0.75], [0.6, -4.4, 1.3, -1.6, 5.6, 0.2, 0.1]]) {
      const s = narrow > 0 ? 0.62 : 1;
      const z = stand - d * span;
      front.add(curve([x0 * s, y0 * span, z], [lerp(x0, x1, 0.2) * s, lerp(y0, y1, 0.6) * span, z], [x1 * s, y1 * span, z], 16), taper(w), mixc(leaf, t > 0.5 ? dry : P.deep, t, 0.95), 0);
    }

    // ---- the spider, waiting head down at the hub
    const [hx, hy] = HUB;
    const hz = 0.12;
    const legs = ribbons();
    const shell = mixc(dry, [0.12, 0.06, 0.03], 0.45, 0.9);
    for (const e of [-1, 1]) {
      const k = 1.4;
      const LEGS = [[-0.62, -1.02, -0.3, -0.52], [-0.9, -0.52, -0.42, -0.2], [-0.72, 0.28, -0.36, 0.2], [-0.5, 1.0, -0.33, 0.5]];
      LEGS.forEach(([fx, fy, kx, ky], i) => {
        const from = [hx + e * 0.07, hy - 0.23 + i * 0.05, hz];
        const knee = [hx - e * kx * 1.05 * k, hy - 0.08 + ky * 0.92 * k, hz + 0.2];
        const foot = [hx - e * fx * 0.86 * k, hy - 0.08 + fy * 0.88 * k, hz - 0.08];
        const pts = curve(from, knee, foot, 14);
        legs.add(pts, (u) => 0.04 * (1 - 0.68 * u) + 0.008, (u) => mixc(shell, P.low, Math.sin(u * 19) > 0.35 ? 0.4 : 0, 0.6), 2);
      });
    }

    const back = behind.mesh(uniforms, 2);
    const blur = front.mesh(uniforms, 9);
    scene.add(back, held.mesh(uniforms, 3), web.mesh(uniforms, 4), legs.mesh(uniforms, 6), blur);

    // ---- drops: those that stay, the great ones, and a few that run
    const RUN = 7;
    const small = drops(uniforms, beads, RUN, 5);
    const G = 0.86;
    const heroes = [
      { p: [TIP[0] - 0.02, TIP[1] - G * 1.55, TIP[2]], r: G, seed: 0.62, stretch: 1.06, kind: 1 },
      { p: [arch[27][0] - 0.02, arch[27][1] - 0.66, arch[27][2]], r: 0.42, seed: 0.2, stretch: 1.06, kind: 1 },
      { p: [arch[20][0], arch[20][1] - 0.62, arch[20][2]], r: 0.25, seed: 0.85, stretch: 1.05, kind: 1 },
    ];
    const great = drops(uniforms, heroes, 1, 7);
    scene.add(small.mesh, great.mesh);

    // Runners gather on a sloping thread, slide in fits and starts, hang, let go.
    const downhill = spokes.map((s, i) => [i, Math.sin(s.a)]).filter(([i, d]) => d < -0.25 && !torn(i, 0.7)).map(([i]) => i);
    const runners = [];
    for (let i = 0; i < RUN; i++) runners.push({ spoke: rng.pick(downhill), size: rng.range(0.1, 0.16), rate: 1 / rng.range(17, 31), at: rng.next() });
    const LEAD = 26;
    const run = (t) => {
      runners.forEach((q, i) => {
        const u = (t * q.rate + q.at) % 1;
        const s = spokes[q.spoke];
        const grow = smoothstep(0, 0.22, u);
        let slide = clamp((u - 0.22) / 0.5, 0, 1);
        slide = slide * slide * (3 - 2 * slide) + 0.018 * Math.sin(slide * 34) * (1 - slide) * Math.min(slide * 6, 1);
        const f = lerp(0.3, 0.8, slide) * s.far;
        const r = q.size * (0.25 + 0.75 * grow) * (1 + 0.45 * slide);
        const p = lean(HUB[0] + Math.cos(s.a) * f, HUB[1] + Math.sin(s.a) * f - 0.1 * 4 * 0.2);
        const loose = Math.max(u - 0.84, 0) / q.rate;
        const y = p[1] - r * 0.5 - loose * loose * 26;
        small.at.set([p[0], y, p[2], y < -9 ? 0 : r], (small.first + i) * 4);
        small.how[(small.first + i) * 4] = 1.04 + 0.22 * smoothstep(0.7, 0.84, u) * (loose > 0 ? Math.exp(-loose * 6) : 1);
      });
      small.atA.needsUpdate = true;
      small.howA.needsUpdate = true;

      // the great drop fills for most of a minute, then falls, and the blade springs up
      const T = 76;
      const c = (t + LEAD) % T;
      const fill = smoothstep(2, 34, c);
      const r = G * (0.3 + 0.7 * fill ** 0.6);
      const swell = 1.04 + 0.1 * smoothstep(60, T, c);
      great.at.set([TIP[0] - 0.02, TIP[1] - r * 1.6 * swell, TIP[2], c < 1.2 ? 0 : r * smoothstep(1.2, 3.2, c)], 0);
      great.how[0] = swell;
      const y = TIP[1] - G * 1.75 - c * c * 13;
      great.at.set([TIP[0] - 0.02, y, TIP[2], t + LEAD < T || y < -9 ? 0 : G], great.first * 4);
      great.how.set([1.14 * Math.exp(-c * 2) + (1 - Math.exp(-c * 2)) * (1 + 0.1 * Math.sin(c * 30) * Math.exp(-c * 2)), 0.62, c < 0.12 ? 1 : 0, 0], great.first * 4);
      great.atA.needsUpdate = true;
      great.howA.needsUpdate = true;
      uniforms.uSpring.value = 0.02 * fill * -8 + (t + LEAD < T ? 0 : 0.42 * Math.exp(-c * 0.9) * Math.sin(c * 7 + 0.4));
    };

    // ---- bodies: spider and ladybird
    const perch = arch[18];
    const next = arch[19];
    const tilt = Math.atan2(next[1] - perch[1], next[0] - perch[0]);
    const bodies = critters(uniforms, [
      { p: [hx, hy - 0.23, hz + 0.05], s: [0.145, 0.175], a: 0, kind: 0, color: shell },
      { p: [hx, hy + 0.17, hz + 0.1], s: [0.28, 0.36], a: 0, kind: 1, color: mixc(dry, P.low, 0.25, 0.9) },
      { p: [perch[0] + 0.12, perch[1] + 0.42, perch[2] + 0.1], s: [0.4, 0.31], a: tilt + Math.PI, kind: 2, color: lin('#e0301a', 0.95) },
    ]);
    bodies.renderOrder = 8;
    scene.add(bodies);

    const clear = new THREE.Color();
    let count = 0;
    inside.children[0].renderOrder = 0;
    addUpdater((t, cam, high) => {
      uniforms.uPixel.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / high;
      uniforms.uFocus.value = cam.position.z - 0.15;
      run(t);
      if (count++ % 3) return;
      wideCam.position.copy(cam.position);
      wideCam.updateMatrixWorld();
      const before = renderer.getRenderTarget();
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      renderer.setRenderTarget(glass);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(inside, wideCam);
      renderer.setRenderTarget(before);
      renderer.setClearColor(clear, alpha);
    });
    back.dispose = () => {
      glass.dispose();
      for (const o of inside.children) {
        o.geometry.dispose();
        o.material.dispose();
      }
    };

    const cx = 0.25 + 1.4 * narrow;
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        pos.set(cx + Math.sin(t * 0.037) * 0.75, 0.1 + Math.sin(t * 0.029 + 1) * 0.35, stand + Math.sin(t * 0.021) * 0.55);
        target.set(cx + Math.sin(t * 0.037) * 0.32, 0.12 + Math.sin(t * 0.029 + 1) * 0.16, 0);
      },
    };
  },
};

// Small round bodies, shaded as if modelled: 0 spider's head, 1 spider's abdomen, 2 ladybird.
function critters(uniforms, list) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const put = (name, size, f) => g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(f)), size));
  put('aAt', 3, (c) => c.p);
  put('aSize', 4, (c) => [...c.s, c.a, c.kind]);
  put('aCol', 3, (c) => c.color);
  g.instanceCount = list.length;
  const m = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'DewCritter',
      uniforms,
      vertexShader: COMMON + /* glsl */ `
        attribute vec3 aAt; attribute vec4 aSize; attribute vec3 aCol;
        varying vec2 vQ; varying vec3 vC; varying float vKind; varying float vB; varying vec3 vP; varying vec2 vTurn;
        void main() {
          vec4 mv = viewMatrix * vec4(aAt + sway(aAt), 1.0);
          vB = blurAt(-mv.z) / aSize.x;
          vQ = position.xy * 1.35;
          vTurn = vec2(cos(aSize.z), sin(aSize.z));
          vec2 o = vQ * aSize.xy;
          mv.xy += vec2(o.x * vTurn.x - o.y * vTurn.y, o.x * vTurn.y + o.y * vTurn.x);
          vC = aCol;
          vKind = aSize.w;
          vP = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: NOISE_GLSL + COMMON + /* glsl */ `
        uniform vec3 uNear;
        varying vec2 vQ; varying vec3 vC; varying float vKind; varying float vB; varying vec3 vP; varying vec2 vTurn;
        float disc(vec2 p, float r) { return 1.0 - smoothstep(r - vB, r + vB, length(p)); }
        void main() {
          vec2 q = vQ;
          vec3 c = vC;
          float gloss = 0.5;
          float a;
          vec2 nn = q;
          if (vKind < 0.5) {
            a = disc(q, 1.0);
            c *= 0.75 + 0.4 * smoothstep(0.1, 0.6, abs(q.x));
            for (float e = -1.0; e < 2.0; e += 2.0) c = mix(c, vec3(0.01), disc(q - vec2(e * 0.24, -0.68), 0.13));
          } else if (vKind < 1.5) {
            // egg-shaped, broad towards the head, with a pale cross of spots
            q.x *= 1.0 + 0.22 * q.y;
            a = disc(q, 1.0);
            nn = q;
            float leafy = smoothstep(0.08, 0.0, abs(q.x) - 0.34 - 0.16 * cos(q.y * 9.0) + 0.2 * q.y);
            c = mix(c, c * vec3(0.4, 0.26, 0.16), leafy * 0.85);
            float spots = max(disc(q - vec2(0.0, -0.45), 0.13), max(disc(q - vec2(0.0, -0.1), 0.1), disc(q - vec2(0.0, 0.2), 0.08)));
            spots = max(spots, max(disc(q - vec2(0.23, -0.3), 0.1), disc(q - vec2(-0.23, -0.3), 0.1)));
            c = mix(c, vec3(1.0, 0.95, 0.8), spots * 0.9);
            c *= 0.85 + 0.3 * dsNoise(q * 9.0);
          } else {
            // side on: a dome of red with black spots, head to the front, feet below
            float dome = disc(vec2(q.x, max(q.y, 0.0) + min(q.y, 0.0) * 2.6), 0.98);
            vec2 h = q - vec2(0.86, -0.02);
            float head = disc(h * vec2(1.0, 0.86), 0.27);
            float feet = 0.0;
            for (float i = 0.0; i < 3.0; i++) feet = max(feet, disc(vec2((q.x - (i - 1.0) * 0.5 - q.y * 0.35) * 2.2, q.y + 0.42), 0.17));
            a = max(max(dome, head), feet);
            float spots = max(max(disc(q - vec2(-0.05, 0.5), 0.16), disc((q - vec2(-0.55, 0.3)) * vec2(1.25, 1.0), 0.15)), max(disc((q - vec2(0.4, 0.28)) * vec2(1.2, 1.0), 0.14), disc(q - vec2(-0.12, 0.08), 0.13)));
            c = mix(c, vec3(0.015), spots);
            float collar = smoothstep(0.58, 0.62, q.x + q.y * 0.25);
            c = mix(c, vec3(0.02), collar);
            c = mix(c, vec3(0.9), collar * disc((q - vec2(0.68, 0.26)) * vec2(1.4, 1.0), 0.1));
            c = mix(vec3(0.015), c, dome);
            if (dome < 0.5 && head > 0.3) c = mix(c, vec3(0.9), disc(h - vec2(0.03, 0.1), 0.07));
            gloss = 1.0;
          }
          if (a < 0.003) discard;
          float r2 = min(dot(nn, nn), 0.99);
          vec3 n = vec3(nn, sqrt(1.0 - r2));
          n.xy = vec2(n.x * vTurn.x - n.y * vTurn.y, n.x * vTurn.y + n.y * vTurn.x);
          vec2 to = uSunAt - vP.xy / max(-vP.z, 0.1);
          vec3 L = normalize(vec3(to * 1.4 + vec2(0.0, 0.35), 0.18));
          float rim = pow(1.0 - n.z, 2.5);
          vec3 lit = c * (uHigh * (0.42 + 0.4 * n.y) + uNear * 0.3 + uSunCol * max(dot(n, L), 0.0) * 1.1);
          lit += (uSunCol * 0.75 * max(dot(n, L) + 0.2, 0.0) + uHigh * 0.15) * rim * 0.7;
          lit += gloss * (uHigh + 0.3) * 0.8 * (1.0 - smoothstep(0.03, 0.16, length(n.xy - vec2(-0.22, 0.52))));
          gl_FragColor = vec4(max(lit, 0.0), a);
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  m.frustumCulled = false;
  return m;
}
