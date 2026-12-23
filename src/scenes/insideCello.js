import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// Standing inside a cello as if it were a hall. One unit is half a centimetre: the floor is the maple
// back, the ceiling the spruce top, and daylight comes in through the two f-holes. The holes are kept
// as one distance field, which gives the bright shapes on the floor, the shafts in the dust, the soft
// reflections and the holes themselves. Once in a while somebody plays it, and the dust answers.

const RIB = 25; // height of the ribs
const ARCH = 5.5; // how far each plate bulges
const ROOF = RIB + ARCH * 0.72; // the height the holes are at
const HOLE = { x: 14, z: -8, s: 1.12 };
const FIELD = { x: 26, z0: -30, z1: 14 }; // what the distance field covers

const MOODS = {
  afternoon: {
    sun: ['#ffd8a0', 10], sky: ['#ffe8c0', 3.4], bounce: ['#ffe2bc', 1.35], amb: [['#e8c8a8', 0.09], ['#c8a89c', 0.13]], glow: ['#ff9440', 0.13], cool: ['#8ca8e8', 0.1],
    spruce: ['#9c6c36', '#ecc284'], maple: ['#8a5226', '#e4ae66'], air: 0.0098, dust: 1,
    post: { exposure: 0.92, bloom: [0.34, 0.62, 1.0], vignette: 0.44, grade: { contrast: 1.1, saturation: 1.08, lift: '#080302', gain: '#fffaf0' } },
  },
  moonlight: {
    sun: ['#a4c4ff', 8], sky: ['#b8d0ff', 2.6], bounce: ['#a4b8f0', 1.5], amb: [['#6c78b8', 0.24], ['#4c5490', 0.3]], glow: ['#5a78d8', 0.12], cool: ['#ff9a50', 0.34],
    spruce: ['#80583c', '#d0a880'], maple: ['#70442c', '#c89468'], air: 0.017, dust: 1.1,
    post: { exposure: 1.12, bloom: [0.4, 0.66, 0.95], vignette: 0.46, grade: { contrast: 1.08, saturation: 1.08, lift: '#04060f', gain: '#fafcff' } },
  },
  crimson: {
    sun: ['#ffa468', 10], sky: ['#ffb070', 3.2], bounce: ['#ffc0a0', 1.4], amb: [['#e09c88', 0.13], ['#b088b0', 0.2]], glow: ['#ff5030', 0.26], cool: ['#a070d0', 0.26],
    spruce: ['#84341c', '#d87848'], maple: ['#742414', '#d06c3c'], air: 0.0098, dust: 1,
    post: { exposure: 0.98, bloom: [0.36, 0.62, 1.0], vignette: 0.46, grade: { contrast: 1.07, saturation: 0.94, lift: '#0a0308', gain: '#fff8f2' } },
  },
  morning: {
    sun: ['#fff2dc', 9], sky: ['#eaf4ff', 3.6], bounce: ['#ffe6c4', 1.5], amb: [['#e8d4b8', 0.26], ['#c0b0a0', 0.3]], glow: ['#ffc880', 0.2], cool: ['#a8c4ec', 0.2],
    spruce: ['#b0824c', '#f0d09a'], maple: ['#9a6434', '#e8b87c'], air: 0.0085, dust: 0.9,
    post: { exposure: 0.8, bloom: [0.26, 0.6, 1.1], vignette: 0.32, grade: { contrast: 1.08, saturation: 1.04, lift: '#050403', gain: '#fffefa' } },
  },
};

// The outline of the body, one side: lower bout, waist, upper bout, meeting at corners.
const BOUTS = [
  [[0, 70], [15, 69.2], [29, 64.5], [39.5, 54], [44, 40], [42.6, 27], [37.6, 16], [35.5, 8]],
  [[35.5, 8], [29, 3.5], [24.8, -4.5], [23.4, -13], [24.6, -21.5], [28, -28], [31, -31.5]],
  [[31, -31.5], [32.4, -37], [34, -46], [32.6, -57], [27, -67], [18, -74], [8.5, -77.4], [0, -78]],
];
function outline(per) {
  const out = [];
  for (const [i, pts] of BOUTS.entries()) {
    const c = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
    for (const p of c.getPoints(per).slice(i ? 1 : 0)) out.push([p.x, p.z]);
  }
  return out;
}

// everything that isn't a big curved wall ends up in one buffer
function mesher() {
  const pos = [], nor = [], col = [], inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const api = {
    frame(m) { M = m.clone(); NM = new THREE.Matrix3().getNormalMatrix(M); return api; },
    at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1, under = null) {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(s, s, s));
      return api.frame(under ? under.clone().multiply(m) : m);
    },
    put(p, n, c, k, u, w) {
      v.set(p[0], p[1], p[2]).applyMatrix4(M);
      pos.push(v.x, v.y, v.z);
      v.set(n[0], n[1], n[2]).applyMatrix3(NM);
      const l = v.length() || 1;
      nor.push(v.x / l, v.y / l, v.z / l);
      col.push(c[0], c[1], c[2]);
      inf.push(k, u, w);
    },
    add(geo, color, k = 0) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) api.put([p.getX(i), p.getY(i), p.getZ(i)], [n.getX(i), n.getY(i), n.getZ(i)], color, k, 0, 0);
      g.dispose();
      geo.dispose();
      return api;
    },
    box: (x, y, z, w, h, d, color, k = 0) => api.add(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color, k),
    lathe: (profile, seg, color, k = 0) => api.add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg), color, k),
    tube: (pts, r, color, k = 0, seg = 24, sides = 7) => api.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, r, sides), color, k),
    rod(a, b, r0, r1, color, k = 0, sides = 8) {
      const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
      const D = B.clone().sub(A);
      const g = new THREE.CylinderGeometry(r1, r0, D.length(), sides, 1);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.normalize()));
      return api.add(g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), color, k);
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 3));
      return g;
    },
  };
  return api;
}

// The two f-holes as one field of signed distances, seen from above.
function holeField(W, H) {
  const pts = [[-2.7, 10.6], [-3.1, 12.6], [-1.2, 14], [1.3, 13.2], [2.3, 10], [1.4, 4.6], [0, 0], [-1.4, -4.6], [-2.3, -10], [-1.3, -13.2], [1.2, -14], [3.1, -12.6], [2.7, -10.6]];
  const spine = new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0))).getPoints(72);
  const wide = spine.map((_, i) => 0.3 + 0.95 * Math.pow(Math.sin((i / 72) * Math.PI), 1.6));
  const f = (x, y) => {
    let d = 1e9;
    for (let i = 0; i < spine.length; i++) d = Math.min(d, Math.hypot(x - spine[i].x, y - spine[i].y) - wide[i]);
    d = Math.min(d, Math.hypot(x + 2.5, y - 10.2) - 1.55, Math.hypot(x - 2.5, y + 10.2) - 1.85);
    // the little nicks at the middle
    return Math.min(d, Math.max(Math.abs(y) * 0.8 + (Math.abs(x) - 2.1) * 0.5, -1));
  };
  const out = new Float32Array(W * H * 4);
  const [c, s] = [Math.cos(0.12), Math.sin(0.12)];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = lerp(-FIELD.x, FIELD.x, i / (W - 1));
      const z = lerp(FIELD.z0, FIELD.z1, j / (H - 1));
      // the upper ends (towards the neck, -z) lean in towards the middle
      const [px, py] = [(Math.abs(x) - HOLE.x) / HOLE.s, -(z - HOLE.z) / HOLE.s];
      out[(j * W + i) * 4] = f(px * c + py * s, -px * s + py * c) * HOLE.s;
    }
  }
  return out;
}

const VERT = /* glsl */ `
  attribute vec3 color;
  attribute vec3 aInfo;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  void main() {
    vWorld = position;
    vNormal = normal;
    vColor = color;
    vInfo = aInfo;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }`;

const LIGHT = /* glsl */ `
  uniform float uTime;
  uniform float uPlay;
  uniform vec3 uL;
  uniform vec3 uSun;
  uniform sampler2D uHoles;
  // follow a point back along the light to the height of the holes
  vec2 toRoof(vec3 p) { return p.xz + uL.xz * ((${ROOF.toFixed(2)} - p.y) / uL.y); }
  vec4 fieldAt(vec2 q) {
    vec2 uv = vec2(q.x / ${(FIELD.x * 2).toFixed(1)} + 0.5, (q.y - ${FIELD.z0.toFixed(1)}) / ${(FIELD.z1 - FIELD.z0).toFixed(1)});
    vec2 o = max(abs(uv - 0.5) - 0.5, 0.0) * vec2(${(FIELD.x * 2).toFixed(1)}, ${(FIELD.z1 - FIELD.z0).toFixed(1)});
    vec4 f = textureLod(uHoles, clamp(uv, 0.002, 0.998), 0.0);
    f.r += o.x + o.y;
    return f;
  }
  // the shadows of the strings, high above the plate
  float strings(vec2 q, float soft) {
    q += uL.xz * (22.0 / uL.y);
    float s = 1.0;
    for (int i = 0; i < 4; i++) {
      float fi = float(i) - 1.5;
      float x = fi * (3.2 + 0.012 * q.y) + uPlay * 0.35 * sin(q.y * 0.045 + 1.2) * sin(uTime * (21.0 + fi * 5.0) + fi);
      s *= 1.0 - 0.72 * (1.0 - smoothstep(0.1, 0.32 + soft, abs(q.x - x)));
    }
    return s;
  }`;

const WOOD = /* glsl */ `
  uniform vec3 uSky;
  uniform vec3 uBounce;
  uniform vec3 uAmbUp;
  uniform vec3 uAmbDown;
  uniform vec3 uGlow;
  uniform vec3 uCool;
  uniform vec3 uSpruceA;
  uniform vec3 uSpruceB;
  uniform vec3 uMapleA;
  uniform vec3 uMapleB;
  uniform vec4 uPatchA;
  uniform vec4 uPatchB;
  uniform float uAir;
  uniform mat4 uShadowMatrix;
  uniform sampler2D uShadowMap;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vInfo;
  float shadowAt(vec3 P, vec3 N) {
    vec4 s = uShadowMatrix * vec4(P + N * 0.12, 1.0);
    vec3 q = s.xyz * 0.5 + 0.5;
    if (q.x < 0.01 || q.x > 0.99 || q.y < 0.01 || q.y > 0.99) return 1.0;
    float turn = dsHash12(gl_FragCoord.xy) * 6.283;
    float lit = 0.0;
    for (int i = 0; i < 6; i++) {
      float a = turn + float(i) * 2.4;
      lit += step(q.z - 0.002, textureLod(uShadowMap, q.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * 0.0028, 0.0).r);
    }
    return lit / 6.0;
  }
  vec3 sunAt(vec3 P, vec3 N) {
    float nl = dot(N, uL);
    if (nl <= 0.0) return vec3(0.0);
    vec2 q = toRoof(P);
    float far = max(${ROOF.toFixed(2)} - P.y, 0.0);
    float soft = 0.16 + far * 0.018;
    float d = fieldAt(q).r;
    if (d > soft) return vec3(0.0);
    return uSun * nl * (1.0 - smoothstep(-soft, soft, d)) * strings(q, soft) * shadowAt(P, N);
  }
  // light thrown back up by the bright shapes on the floor
  vec3 bounceAt(vec3 P, vec3 N, vec4 S) {
    vec3 d = S.xyz - P;
    float d2 = dot(d, d) + 30.0;
    d *= inversesqrt(d2);
    float up = max(-d.y, 0.0) * 0.75 + 0.25;
    return uBounce * S.w * up * max(dot(N, d) * 0.8 + 0.2, 0.0) / d2;
  }
  float grainLines(float x, float along, float seedy) {
    // growth rings: close together near the middle, wider outwards, never quite even
    float r = x + 0.35 * dsNoise(vec2(x * 0.7, along * 0.012 + seedy)) + 0.05 * dsNoise(vec2(x * 3.0, along * 0.2));
    float f = fract(r);
    return smoothstep(0.0, 0.62, f) * (1.0 - smoothstep(0.8, 0.98, f));
  }
  vec3 spruce(vec3 p, out float ring) {
    float fade = 1.0 - smoothstep(35.0, 120.0, distance(cameraPosition, p));
    ring = mix(0.42, grainLines(p.x * (1.9 - 0.012 * abs(p.x)), p.z, 3.0), 0.25 + 0.75 * fade);
    float fine = dsNoise(vec2(p.x * 9.0, p.z * 0.35));
    float broad = dsNoise(vec2(p.x * 0.3 + 5.0, p.z * 0.02)) * 0.7 + dsNoise(p.xz * 0.12) * 0.3;
    // now and then the grain of old spruce dimples ("bear claw")
    float claw = smoothstep(0.7, 0.9, dsNoise(vec2(p.x * 0.55, p.z * 0.22 + 0.4 * p.x)));
    vec3 c = mix(uSpruceB, uSpruceA, ring * 0.72 + 0.18 * fine);
    return c * (0.68 + 0.6 * broad) * (1.0 + 0.16 * claw);
  }
  // flamed maple: the stripes are fibres that dip towards you and away, so they change with the view
  vec3 maple(vec2 p, vec3 V, vec3 along, float seedy, out float shine) {
    float warp = dsNoise(vec2(p.x * 0.09 + seedy, p.y * 0.05)) * 5.0 + dsNoise(vec2(p.x * 0.35, p.y * 0.3 + seedy)) * 0.9;
    float w = (p.y * 1.0 + p.x * 0.14 + warp) * 1.25;
    float tilt = sin(w) * 0.62 + sin(w * 1.73 + 1.3) * 0.38;
    float face = clamp(0.5 + 0.5 * tilt * (0.55 + 1.6 * dot(V, along)) , 0.0, 1.0);
    shine = face * face;
    float fibre = dsNoise(vec2(p.x * 6.0, p.y * 0.4 + seedy)) * 0.55 + dsNoise(vec2(p.x * 17.0, p.y * 1.4)) * 0.45;
    float rings = dsNoise(vec2(p.x * 0.55 + 0.02 * p.y, seedy + p.y * 0.012));
    vec3 c = mix(uMapleA, uMapleB, clamp(0.12 + 0.62 * face + 0.42 * (fibre - 0.4) + 0.3 * (rings - 0.5), 0.0, 1.0));
    return c * (0.75 + 0.4 * dsNoise(p * 0.07 + seedy));
  }
  // the marks a thumb plane and a scraper leave
  vec3 toolmarks(vec3 N, vec2 p, float k) {
    vec2 g = vec2(1.0, 0.42) * p * 0.42;
    float c = floor(g.x + 0.6 * dsNoise(vec2(floor(g.x), g.y * 0.15)));
    float fx = fract(g.x + 0.6 * dsNoise(vec2(floor(g.x), g.y * 0.15))) - 0.5;
    float fz = fract(g.y * 0.35 + dsHash12(vec2(c, 4.0))) - 0.5;
    return normalize(N + vec3(fx * k, 0.0, fz * k * 0.7));
  }
  vec3 airAt(vec3 ro, vec3 rd, float dist) {
    vec2 a = toRoof(ro);
    vec2 b = toRoof(ro + rd) - a;
    float lo = 1.0;
    float hi = dist;
    vec2 k = vec2(b.x < 0.0 ? -1.0 : 1.0, b.y < 0.0 ? -1.0 : 1.0) / max(abs(b), vec2(1e-4));
    vec2 t0 = (vec2(-22.0, -26.0) - a) * k;
    vec2 t1 = (vec2(22.0, 10.0) - a) * k;
    vec2 n = min(t0, t1), f = max(t0, t1);
    lo = max(lo, max(n.x, n.y));
    hi = min(hi, min(f.x, f.y));
    if (hi <= lo) return vec3(0.0);
    float dt = (hi - lo) / float(STEPS);
    float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float sum = 0.0;
    for (int i = 0; i < STEPS; i++) {
      float t = lo + (float(i) + j) * dt;
      vec2 q = a + b * t;
      float y = ro.y + rd.y * t;
      float soft = 0.5 + (${ROOF.toFixed(2)} - y) * 0.03;
      vec4 h = fieldAt(q);
      float lit = 1.0 - smoothstep(-soft, soft, h.r);
      if (lit > 0.0) {
        // smoke-thin veils of dust, drifting along the shaft
        float veil = fieldAt(vec2(q.x * 0.8 + sin(uTime * 0.05) * 3.0 + y * 0.35, mod(q.y + y * 0.8 - uTime * 0.35, 36.0) - 28.0)).g;
        sum += lit * (0.45 + 1.1 * veil) * (0.75 + 0.25 * strings(q, 0.7));
      }
    }
    float look = max(dot(rd, uL), 0.0);
    return uSun * sum * dt * uAir * (0.32 + 0.9 * look * look * look);
  }
  // what a ray finds outside, through a hole: a bright room, the strings and the edge of the bridge
  vec3 outside(vec3 P, vec3 rd) {
    float s = 20.0 / max(rd.y, 0.08);
    vec2 q = P.xz + rd.xz * s;
    vec3 c = uSky * (0.62 + 0.6 * smoothstep(-60.0, 40.0, -q.y));
    float line = 1.0;
    for (int i = 0; i < 4; i++) line *= smoothstep(0.12, 0.3, abs(q.x - (float(i) - 1.5) * 3.2));
    return c * (0.25 + 0.75 * line);
  }
  void main() {
    float kind = floor(vInfo.x + 0.5);
    vec3 P = vWorld;
    vec3 toEye = cameraPosition - P;
    float dist = max(length(toEye), 1e-3);
    vec3 V = toEye / dist;
    vec3 N = vNormal / max(length(vNormal), 1e-4);
    if (dot(N, V) < 0.0) N = -N;
    vec3 c = vColor;
    vec3 emit = vec3(0.0);
    float gloss = 0.05;
    float shine = 0.0;
    float ao = 1.0;
    float ring = 0.0;
    bool open = false;
    if (kind == 0.0) { // the roof: spruce
      float d = fieldAt(P.xz).r;
      vec3 through = P - V * (1.3 / max(-V.y, 0.12));
      float d2 = fieldAt(through.xz).r;
      if (d < 0.0 && d2 < 0.0) {
        open = true;
        emit = outside(P, -V);
      } else if (d < 0.0) { // the thickness of the plate, catching the light
        c = uSpruceB * 0.8;
        emit = c * uSky * 0.55 + c * uSun * 0.05;
      } else {
        c = spruce(P, ring);
        ao = smoothstep(-1.0, 13.0, vInfo.y) * 0.6 + 0.4;
        N = toolmarks(N, P.xz * vec2(1.0, 0.6), 0.075);
        // thin spruce lets a little of the day through, red as fingers over a torch
        float thin = 0.45 + 0.75 * dsNoise(P.xz * 0.06 + 2.0);
        emit = uGlow * (1.0 - 0.62 * ring) * thin * smoothstep(0.5, 12.0, vInfo.y) * (0.72 + 0.28 * vInfo.z);
        emit += uSky * 0.16 * exp(-max(d, 0.0) * 1.1) * uSpruceB;
        c *= 1.0 - 0.45 * exp(-max(d, 0.0) * 5.0); // a hundred years of hands and dust at the edge
      }
    } else if (kind == 1.0) { // the floor: two halves of one maple board, opened like a book
      float side = P.x < 0.0 ? -1.0 : 1.0;
      c = maple(vec2(abs(P.x), P.z + abs(P.x) * 0.22), V, vec3(0.0, 0.0, 1.0), 7.0, shine);
      ao = smoothstep(-1.0, 11.0, vInfo.y) * 0.62 + 0.38;
      N = toolmarks(N, P.xz * vec2(1.0, 0.6) + 40.0, 0.06);
      float seam = 1.0 - smoothstep(0.03, 0.14, abs(P.x));
      c *= 1.0 - 0.6 * seam;
      // where dust lies: scattered at rest, gathered along still lines when the plate rings
      vec2 m = vec2(P.x / 44.0, (P.z + 4.0) / 74.0) * 3.14159;
      float modeA = cos(m.x * 2.0) * cos(m.y * 5.0) - 0.75 * cos(m.x * 4.0) * cos(m.y * 2.0);
      float modeB = sin(m.x * 3.0) * sin(m.y * 4.0) + 0.6 * cos(m.x * 1.0) * cos(m.y * 7.0);
      float mode = mix(modeA, modeB, 0.5 + 0.5 * sin(uTime * 0.021));
      float line = 1.0 - smoothstep(0.0, 0.2, abs(mode));
      float speck = dsHash12(floor(P.xz * 14.0));
      float cloud = dsNoise(P.xz * 0.5) * dsNoise(P.xz * 1.7 + 4.0);
      float lie = mix(0.3 * cloud, line * line, uPlay * 0.92);
      float grain = smoothstep(1.0 - lie * 0.6, 1.02 - lie * 0.55, speck) * (1.0 - smoothstep(40.0, 90.0, dist));
      c = mix(c, vec3(0.95, 0.78, 0.5), grain * 0.5 + lie * 0.16);
      gloss = 0.1;
    } else if (kind == 2.0) { // the ribs: maple, bent
      c = maple(vec2(P.y, vInfo.z), V, normalize(vec3(-N.z, 0.0, N.x) + vec3(1e-4)), 19.0, shine);
      ao = 0.42 + 0.58 * smoothstep(0.0, 6.0, min(P.y + 1.0, ${RIB.toFixed(1)} + 1.0 - P.y));
      gloss = 0.07;
    } else if (kind == 3.0) { // blocks, linings, the bass bar: willow and spruce, cut by hand
      float g = dsNoise(vec2(dot(P, vec3(1.3, 3.1, 1.7)), P.z * 0.12 + P.x * 0.1)) * 0.6 + dsNoise(vec2(dot(P, vec3(3.7, 9.0, 2.9)), P.z * 0.3)) * 0.4;
      c = mix(uSpruceA, uSpruceB, 0.32 + 0.6 * g) * vColor;
      ao = 0.5 + 0.5 * smoothstep(-3.0, 5.0, min(P.y, ${RIB.toFixed(1)} - P.y) + 3.0);
      N = toolmarks(N, vec2(P.x + P.z, P.y * 1.4), 0.1);
    } else if (kind == 4.0) { // the sound post
      float g = grainLines(P.x * 2.6 + P.z * 1.2, P.y, 8.0);
      c = mix(uSpruceB * 1.1, uSpruceA, g * 0.6) * (0.85 + 0.3 * dsNoise(vec2(P.x * 6.0 + P.z * 6.0, P.y * 0.3)));
      ao = 0.55 + 0.45 * smoothstep(-5.0, 1.0, P.y) * (1.0 - 0.6 * smoothstep(${(ROOF - 4).toFixed(1)}, ${(ROOF + 2).toFixed(1)}, P.y));
    } else if (kind == 5.0) { // dark varnished wood, small and precious
      c *= 0.75 + 0.5 * dsNoise(vec2(dot(P, vec3(9.0, 2.0, 9.0)), P.y * 1.2));
      gloss = 0.4;
      emit = c * (uBounce * 0.12 + uCool * 0.8) * (0.35 + 0.65 * max(dot(N, normalize(vec3(-0.4, 0.5, 0.75))), 0.0));
      ao = 0.6 + 0.4 * smoothstep(-5.5, 1.0, P.y);
    } else if (kind == 6.0) { // brass
      gloss = 0.9;
    } else { // paper, with staves and notes far too small to read, or a faded border
      vec2 q = vInfo.yz;
      if (kind == 7.0) {
        float st = fract(q.y * 6.0);
        float l = 1.0 - smoothstep(0.02, 0.05, abs(fract(st * 7.0) - 0.5) - 0.0);
        l *= step(0.14, st) * step(st, 0.86) * step(0.07, q.x) * step(q.x, 0.93);
        vec2 n = vec2(q.x * 17.0, q.y * 6.0);
        float h = dsHash12(floor(n) + 3.0);
        float dot1 = 1.0 - smoothstep(0.1, 0.16, length(vec2(fract(n.x) - 0.5, (fract(n.y) - 0.25 - 0.5 * h) * 2.6)));
        c *= 1.0 - 0.5 * l - 0.85 * dot1 * step(0.25, h) * step(0.08, q.x) * step(q.x, 0.92);
      } else {
        vec2 e = min(q, 1.0 - q) * vec2(1.7, 1.0);
        float b = min(e.x, e.y);
        float rule = (1.0 - smoothstep(0.012, 0.03, abs(b - 0.09))) + 0.7 * (1.0 - smoothstep(0.006, 0.02, abs(b - 0.14)));
        vec2 o = (q - vec2(0.5, 0.56)) * vec2(1.7, 1.0);
        float r = length(o);
        float a = atan(o.y, o.x + (o.x < 0.0 ? -1e-3 : 1e-3));
        float rose = 1.0 - smoothstep(0.0, 0.03, abs(r - 0.2 - 0.045 * cos(a * 8.0)));
        rose += 1.0 - smoothstep(0.0, 0.03, abs(r - 0.09 - 0.02 * cos(a * 4.0)));
        c *= 1.0 - 0.55 * clamp(rule + rose, 0.0, 1.0);
        c *= 0.72 + 0.4 * dsNoise(q * 7.0);
      }
    }
    vec3 col;
    if (open) col = emit;
    else {
      vec3 ripple = uPlay * 0.05 * vec3(sin(P.z * 0.9 + uTime * 19.0), 0.0, cos(P.x * 1.1 - uTime * 23.0));
      vec3 Ns = normalize(N + ripple);
      vec3 amb = mix(uAmbDown, uAmbUp, clamp(N.y * -0.5 + 0.5, 0.0, 1.0));
      amb += uCool * max(N.z * 0.5 + 0.5, 0.0) * (0.35 + 0.65 * smoothstep(-20.0, 60.0, P.z));
      vec3 b = bounceAt(P, Ns, uPatchA) + bounceAt(P, Ns, uPatchB);
      vec3 sun = sunAt(P, Ns);
      col = c * (sun + (b + amb) * ao) + emit * (kind == 0.0 ? ao : 1.0);
      // the bright holes, mirrored softly in old polish
      vec3 R = reflect(-V, Ns);
      if (R.y > 0.05) {
        vec2 q = P.xz + R.xz * ((${ROOF.toFixed(2)} - P.y) / R.y);
        float soft = 1.6 + 3.0 * (1.0 - gloss);
        float see = 1.0 - smoothstep(-soft, soft, fieldAt(q).r + soft * 0.35);
        float fres = 0.04 + 0.96 * pow(clamp(1.0 - dot(Ns, V), 0.0, 1.0), 5.0);
        col += uSky * see * (gloss * 0.5 + fres * 0.5) * (0.5 + 0.9 * shine) * ao * mix(vec3(1.0), c, kind == 6.0 ? 1.0 : 0.35);
      }
      vec3 H = normalize(uL + V);
      col += sun * pow(max(dot(Ns, H), 0.0), kind >= 5.0 ? 60.0 : 18.0) * (gloss + 0.12 * shine) * 1.4;
      if (kind == 6.0) col += c * (uAmbUp + uBounce * 0.4) * (0.5 + 0.5 * R.y);
    }
    vec3 air = airAt(cameraPosition, -V, dist);
    // the far end of the hall lies in a little more haze
    float haze = 1.0 - exp(-dist * dist * 0.000008);
    col = mix(col, (uBounce * 0.09 + uGlow * 0.2 + uAmbUp * 0.35), haze * (open ? 0.1 : 0.35));
    gl_FragColor = vec4(max(col + air, 0.0), 1.0);
  }`;

export default {
  id: 'inside-the-cello',
  title: 'Inside the Cello',
  subtitle: 'A hall of spruce and maple, lit through two f-holes',
  swatch: ['#5c2a10', '#ffc878'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera }) {
    const P = MOODS[rng.pick(['afternoon', 'moonlight', 'crimson', 'morning'])];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k = 1]) => new THREE.Color(...lin(hex, k));
    const L = new THREE.Vector3(0.36, 1, -0.5).normalize();
    atmo.set({ sunDir: L, sunColor: P.sun, fog: { density: 0 } });

    // the middle of each bright shape on the floor
    const drop = (x) => {
      const k = (ROOF + ARCH * 0.6) / L.y;
      return new THREE.Vector4(x - L.x * k, -ARCH * 0.6 + 0.8, HOLE.z - L.z * k, 0);
    };
    const [pa, pb] = [drop(-HOLE.x), drop(HOLE.x)];
    pa.w = pb.w = 165;

    const W = 192;
    const H = 160;
    const field = holeField(W, H);
    {
      // the second channel is smoke that repeats along z
      const smoke = new Float32Array(W * H);
      for (let o = 0, amp = 0.5; o < 4; o++, amp *= 0.55) {
        const [nx, nz] = [5 << o, 4 << o];
        const g = Array.from({ length: nx * nz }, () => rng.next());
        for (let j = 0; j < H; j++) {
          for (let i = 0; i < W; i++) {
            const [x, z] = [(i / W) * nx, (j / H) * nz];
            const [x0, z0] = [Math.floor(x), Math.floor(z)];
            const [fx, fz] = [smoothstep(0, 1, x - x0), smoothstep(0, 1, z - z0)];
            const at = (a, b) => g[(b % nz) * nx + (a % nx)];
            smoke[j * W + i] += amp * lerp(lerp(at(x0, z0), at(x0 + 1, z0), fx), lerp(at(x0, z0 + 1), at(x0 + 1, z0 + 1), fx), fz);
          }
        }
      }
      for (let i = 0; i < W * H; i++) field[i * 4 + 1] = clamp((smoke[i] - 0.3) * 1.9, 0, 1);
    }
    const holes = new THREE.DataTexture(Uint16Array.from(field, (x) => THREE.DataUtils.toHalfFloat(x)), W, H, THREE.RGBAFormat, THREE.HalfFloatType);
    holes.minFilter = holes.magFilter = THREE.LinearFilter;
    holes.needsUpdate = true;

    const u = {
      uTime: atmo.uniforms.uTime, uPlay: { value: 0 }, uL: { value: L }, uSun: { value: colour(P.sun) }, uHoles: { value: holes },
      uSky: { value: colour(P.sky) }, uBounce: { value: colour(P.bounce) }, uAmbUp: { value: colour(P.amb[0]) }, uAmbDown: { value: colour(P.amb[1]) },
      uGlow: { value: colour(P.glow) }, uCool: { value: colour(P.cool) },
      uSpruceA: { value: colour([P.spruce[0]]) }, uSpruceB: { value: colour([P.spruce[1]]) }, uMapleA: { value: colour([P.maple[0]]) }, uMapleB: { value: colour([P.maple[1]]) },
      uPatchA: { value: pa }, uPatchB: { value: pb }, uAir: { value: P.air }, uShadowMatrix: { value: new THREE.Matrix4() }, uShadowMap: { value: null },
    };
    const mat = new THREE.ShaderMaterial({ name: 'CelloWood', uniforms: u, defines: { STEPS: coarse ? 14 : 22 }, vertexShader: VERT, fragmentShader: NOISE_GLSL + LIGHT + WOOD, side: THREE.DoubleSide });

    // --- the shell ------------------------------------------------------------------------------------
    const line = outline(coarse ? 16 : 24);
    const rows = line.length;
    const across = coarse ? 28 : 44;
    const arch = (r, z) => ARCH * Math.pow(Math.max(1 - r * r, 0), 0.8) * smoothstep(0, 26, Math.min(70 - z, z + 78));
    {
      const pos = [], nor = [], inf = [], idx = [];
      const plate = (kind) => {
        const base = pos.length / 3;
        for (const [X, Z] of line) {
          for (let i = 0; i <= across; i++) {
            const r = (i / across) * 2 - 1;
            const h = (rr, zz) => (kind === 0 ? RIB + arch(rr, zz) : -arch(rr, zz));
            pos.push(r * X, h(r, Z), Z);
            const e = 0.02;
            const gx = (h(r + e, Z) - h(r - e, Z)) / (2 * e) / Math.max(X, 4);
            const gz = (h(r, Z + 1) - h(r, Z - 1)) / 2;
            const l = Math.hypot(gx, 1, gz) * (kind === 0 ? -1 : 1);
            nor.push(-gx / l, 1 / l, -gz / l);
            inf.push(kind, (1 - Math.abs(r)) * X, 1);
          }
        }
        for (let j = 0; j < rows - 1; j++) {
          for (let i = 0; i < across; i++) {
            const a = base + j * (across + 1) + i;
            idx.push(a, a + 1, a + across + 2, a, a + across + 2, a + across + 1);
          }
        }
      };
      plate(0);
      plate(1);
      for (const side of [-1, 1]) {
        let run = 0;
        const base = pos.length / 3;
        for (let j = 0; j < rows; j++) {
          const [X, Z] = line[j];
          const [a, b] = [line[Math.max(j - 1, 0)], line[Math.min(j + 1, rows - 1)]];
          if (j) run += Math.hypot(X - line[j - 1][0], Z - line[j - 1][1]);
          const [tx, tz] = [b[0] - a[0], b[1] - a[1]];
          const l = Math.hypot(tx, tz) || 1;
          for (const y of [0, RIB]) {
            pos.push(side * X, y, Z);
            nor.push((side * tz) / l, 0, -tx / l);
            inf.push(2, 0, run + (side > 0 ? 0 : 31));
          }
        }
        for (let j = 0; j < rows - 1; j++) {
          const a = base + j * 2;
          idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 3));
      g.setIndex(idx);
      const shell = new THREE.Mesh(g, mat);
      shell.frustumCulled = false;
      scene.add(shell);
    }

    // --- what the maker left inside -------------------------------------------------------------------
    const m = mesher();
    const one = [1, 1, 1];
    // linings: a strip along every rib, top and bottom, notched in the lower bouts
    for (const side of [-1, 1]) {
      m.at();
      for (const top of [0, 1]) {
        for (let j = 1; j < rows - 1; j++) {
          const [a, b] = [line[j], line[j + 1]];
          const ends = [a, b].map((_, q) => {
            const i = j + q;
            const [p0, p1] = [line[Math.max(i - 1, 0)], line[Math.min(i + 1, rows - 1)]];
            const [tx, tz] = [p1[0] - p0[0], p1[1] - p0[1]];
            const l = Math.hypot(tx, tz) || 1;
            return { x: side * line[i][0], z: line[i][1], nx: (side * tz) / l, nz: -tx / l };
          });
          const [y0, y1] = top ? [RIB - 3.6, RIB + 0.4] : [-0.4, 3.6];
          const yy = top ? y0 : y1;
          const corner = (e, off, y) => [e.x + e.nx * off, y, e.z + e.nz * off];
          const [A, B] = ends;
          const nA = [A.nx, 0, A.nz], nB = [B.nx, 0, B.nz], nY = [0, top ? -1 : 1, 0];
          for (const [p, n] of [[corner(A, 0.9, y0), nA], [corner(B, 0.9, y0), nB], [corner(B, 0.9, y1), nB], [corner(A, 0.9, y0), nA], [corner(B, 0.9, y1), nB], [corner(A, 0.9, y1), nA],
            [corner(A, 0, yy), nY], [corner(B, 0, yy), nY], [corner(B, 0.9, yy), nY], [corner(A, 0, yy), nY], [corner(B, 0.9, yy), nY], [corner(A, 0.9, yy), nY]]) m.put(p, n, one, 3, 0, 0);
        }
      }
      // corner blocks: pared to a hollow curve
      for (const [x, z, turn] of [[34, 8, 0.5], [30, -31, -0.45]]) {
        const s = new THREE.Shape();
        s.moveTo(4.5, -5.5);
        s.quadraticCurveTo(-1.2, -2.4, -3.4, 0);
        s.quadraticCurveTo(-1.2, 2.4, 4.5, 5.5);
        s.lineTo(4.5, -5.5);
        m.at(side * x, 0, z, 0, side > 0 ? turn : Math.PI - turn, 0);
        m.add(new THREE.ExtrudeGeometry(s, { depth: RIB, bevelEnabled: false, curveSegments: 8 }).rotateX(-Math.PI / 2), [0.96, 0.92, 0.86], 3);
      }
    }
    m.at();
    {
      // the neck block, and the end block behind us
      const s = new THREE.Shape();
      s.moveTo(-13, -4);
      s.lineTo(-11, 1.6);
      s.quadraticCurveTo(0, 5.4, 11, 1.6);
      s.lineTo(13, -4);
      const g = new THREE.ExtrudeGeometry(s, { depth: RIB + 3, bevelEnabled: false, curveSegments: 14 }).rotateX(-Math.PI / 2);
      g.rotateY(Math.PI);
      g.rotateY(Math.PI);
      m.at(0, -1.5, -74, 0, 0, 0);
      m.add(g.scale(1, 1, -1), [0.95, 0.9, 0.84], 3);
      // the bass bar, tapering to nothing at both ends
      const n = 40;
      for (let i = 0; i < n; i++) {
        const seg = (k) => {
          const q = k / n;
          const z = lerp(-60, 44, q);
          const drop1 = 4.6 * Math.pow(Math.sin(Math.PI * q), 0.7);
          const x = -9.5 + 1.8 * q;
          const X = line.reduce((best, p) => (Math.abs(p[1] - z) < Math.abs(best[1] - z) ? p : best))[0];
          const y = RIB + arch(x / Math.max(X, 12), z) + 0.3;
          return [x, y, z, drop1];
        };
        const [a, b] = [seg(i), seg(i + 1)];
        const w = 1.0;
        const q = (p, nn) => { for (const i2 of [0, 1, 2, 0, 2, 3]) m.at().put(p[i2], nn, one, 3, 0, 0); };
        q([[a[0] - w, a[1] - a[3], a[2]], [b[0] - w, b[1] - b[3], b[2]], [b[0] + w, b[1] - b[3], b[2]], [a[0] + w, a[1] - a[3], a[2]]], [0, -1, 0]);
        q([[a[0] + w, a[1], a[2]], [a[0] + w, a[1] - a[3], a[2]], [b[0] + w, b[1] - b[3], b[2]], [b[0] + w, b[1], b[2]]], [1, 0, 0]);
        q([[a[0] - w, a[1], a[2]], [a[0] - w, a[1] - a[3], a[2]], [b[0] - w, b[1] - b[3], b[2]], [b[0] - w, b[1], b[2]]], [-1, 0, 0]);
      }
      // the sound post, sprung between back and top a hair out of true
      const px = 12.6, pz = -21;
      const yb = -arch(px / 24, pz) - 0.2, yt = RIB + arch(px / 24, pz) + 0.3;
      m.at().rod([px, yb, pz], [px + 0.35, yt, pz - 0.3], 1.35, 1.35, one, 4, 28);
      // studs along the seam of the back
      for (const z of [-58, -44, -30, 26, 39]) {
        const y = -arch(0, z);
        m.at(0, y - 0.05, z, 0, Math.PI / 4, 0);
        m.add(new THREE.CylinderGeometry(1.5, 2.5, 0.6, 4).rotateY(Math.PI / 4), [1.05, 1.0, 0.94], 3);
      }
    }
    // the maker's label, long faded
    {
      const [x0, z0, w, h] = [-26.5, -8, 11, 7.6];
      for (const [i, j] of [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]) {
        const c = (a, b) => {
          const x = x0 + (a / 6) * w, z = z0 + b * h;
          const X = line.reduce((best, p) => (Math.abs(p[1] - z) < Math.abs(best[1] - z) ? p : best))[0];
          return { p: [x, -arch(x / X, z) + 0.07, z], q: [a / 6, 1 - b] };
        };
        const v = [c(i, j), c(i, 1), c(i + 1, 1), c(i + 1, j)];
        for (const k of [0, 1, 2, 0, 2, 3]) m.at().put(v[k].p, [0, 1, 0], lin('#f0dcb4'), 8, v[k].q[0], v[k].q[1]);
      }
    }

    // --- a chair, a stand and a cello that would fit in your palm ------------------------------------------
    const spot = new THREE.Vector3(pb.x - 2.2, 0, pb.z - 1);
    spot.y = -arch(spot.x / 38, spot.z);
    const stage = new THREE.Matrix4().makeRotationY(-0.12).scale(new THREE.Vector3(1.25, 1.25, 1.25)).setPosition(spot);
    const dark = lin('#5a2410');
    const seat = lin('#a8221c');
    m.frame(stage);
    {
      // bentwood chair
      const r = 0.16;
      m.lathe([[0, 4.42], [1.75, 4.42], [1.95, 4.3], [1.95, 4.1], [1.8, 4.0], [0, 4.0]], 30, dark, 5);
      m.lathe([[0, 4.72], [1.2, 4.68], [1.62, 4.55], [1.7, 4.4]], 26, seat, 5);
      for (const [a, b] of [[1, 1], [-1, 1]]) m.tube([[a * 1.3, 4.1, b * 1.25], [a * 1.5, 2, b * 1.5], [a * 1.75, 0, b * 1.85]], r, dark, 5, 8);
      m.tube([[-1.75, 0, -1.9], [-1.5, 2.2, -1.5], [-1.45, 4.4, -1.45], [-1.6, 7.0, -1.9], [-1.15, 9.0, -2.35], [0, 9.6, -2.5], [1.15, 9.0, -2.35], [1.6, 7.0, -1.9], [1.45, 4.4, -1.45], [1.5, 2.2, -1.5], [1.75, 0, -1.9]], r * 1.05, dark, 5, 44);
      m.tube([[-0.95, 4.4, -1.6], [-1.0, 6.4, -1.9], [-0.6, 7.9, -2.2], [0, 8.3, -2.3], [0.6, 7.9, -2.2], [1.0, 6.4, -1.9], [0.95, 4.4, -1.6]], r * 0.85, dark, 5, 30);
      m.add(new THREE.TorusGeometry(1.5, 0.11, 6, 30).rotateX(Math.PI / 2).translate(0, 2.4, 0), dark, 5);
      // the stand
      const T = stage.clone().multiply(new THREE.Matrix4().makeRotationY(2.75).setPosition(5.0, 0, 1.6));
      const brass = lin('#d8a040');
      m.frame(T);
      m.rod([0, 0.7, 0], [0, 6.2, 0], 0.14, 0.1, brass, 6);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * 6.283 + 0.4;
        m.tube([[0, 2.0, 0], [Math.cos(a) * 0.9, 1.1, Math.sin(a) * 0.9], [Math.cos(a) * 1.7, 0.05, Math.sin(a) * 1.7]], 0.09, brass, 6, 8, 5);
      }
      const desk = T.clone().multiply(new THREE.Matrix4().makeRotationX(0.42).setPosition(0, 6.4, 0));
      m.frame(desk);
      m.box(0, 0.95, 0.1, 3.7, 2.4, 0.09, dark, 5);
      m.box(0, -0.25, -0.18, 3.7, 0.1, 0.55, dark, 5);
      for (const s of [-1, 1]) {
        const page = (a, b) => [s * (0.03 + a * 1.62), -0.18 + b * 2.25, -0.02 - 0.22 * Math.sin(Math.PI * Math.min(a * 1.15, 1)) * 0.6];
        for (let i = 0; i < 6; i++) {
          const v = [[i / 6, 0], [(i + 1) / 6, 0], [(i + 1) / 6, 1], [i / 6, 1]];
          for (const k of [0, 1, 2, 0, 2, 3]) m.put(page(...v[k]), [0, 0.1, -1], lin('#f4e6c4'), 7, v[k][0], v[k][1]);
        }
      }
      // the small cello, leaning on the chair
      const C = stage.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(-3.1, 0.55, 0.9), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, -0.35, -0.2, 'YXZ')), new THREE.Vector3(0.062, 0.062, 0.062)));
      const shape = new THREE.Shape();
      const small = outline(9);
      small.forEach(([x, z], i) => (i ? shape.lineTo(x, 78 - z - 8) : shape.moveTo(x, 78 - z - 8)));
      small.slice().reverse().forEach(([x, z]) => shape.lineTo(-x, 78 - z - 8));
      m.frame(C);
      const red = lin('#a8340c');
      m.add(new THREE.ExtrudeGeometry(shape, { depth: 15, bevelEnabled: true, bevelThickness: 5, bevelSize: 1.5, bevelSegments: 4, curveSegments: 4 }).translate(0, 0, -7), red, 5);
      const ebony = [0.012, 0.009, 0.008];
      m.box(0, 128, 17, 8, 94, 3, ebony, 5); // fingerboard
      m.box(0, 172, 12, 7, 46, 7, red, 5);
      m.add(new THREE.TorusGeometry(5, 3.4, 8, 16).rotateY(Math.PI / 2).translate(0, 208, 8), red, 5);
      m.box(0, 199, 9, 6, 16, 8, red, 5);
      for (const [s, y] of [[-1, 192], [1, 194], [-1, 199], [1, 201]]) m.rod([0, y, 9], [s * 14, y + 1, 9], 1.2, 2.2, ebony, 5, 6);
      m.box(0, 62, 18, 16, 12, 2.4, lin('#d8a868'), 5); // bridge
      m.add(new THREE.CylinderGeometry(6, 3, 34, 8).scale(1, 1, 0.35).translate(0, 26, 18), ebony, 5);
      m.rod([0, 0, 1], [0, -9, 1], 1.1, 0.5, lin('#c8c8c8'), 6, 6);
      for (let i = 0; i < 4; i++) m.rod([(i - 1.5) * 3, 40, 21], [(i - 1.5) * 1.6, 190, 17], 0.75, 0.6, lin('#e8dcc0'), 6, 4);
      for (const s of [-1, 1]) m.tube([[s * 13, 80, 13.4], [s * 17, 78, 13.4], [s * 16, 66, 13.4], [s * 19, 54, 13.4], [s * 23, 56, 13.4]], 1.1, ebony, 5, 14, 5);
    }
    const things = new THREE.Mesh(m.geometry(), mat);
    things.frustumCulled = false;
    scene.add(things);

    // --- shadows of all that, worked out once ------------------------------------------------------------
    {
      const res = 1024;
      const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
      const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const cam = new THREE.OrthographicCamera(-32, 32, 26, -26, 1, 120);
      cam.position.set(-12, 0, 6).addScaledVector(L, 60);
      cam.lookAt(-12, 0, 6);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      u.uShadowMatrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const only = new THREE.Scene();
      const copy = new THREE.Mesh(things.geometry, flat);
      copy.frustumCulled = false;
      only.add(copy);
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(only, cam);
      renderer.setRenderTarget(before);
      flat.dispose();
      u.uShadowMap.value = depth;
      const keeper = new THREE.Object3D();
      keeper.dispose = () => { map.dispose(); depth.dispose(); };
      scene.add(keeper);
    }

    // --- dust ---------------------------------------------------------------------------------------------
    {
      const n = coarse ? 1400 : 3200;
      const p = new Float32Array(n * 3);
      const s = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        // sown inside the shafts, so that none is wasted in the dark
        const side = i % 2 ? 1 : -1;
        const y = rng.range(-5, ROOF);
        const k = (ROOF - y) / L.y;
        p.set([side * HOLE.x + rng.range(-6, 6) - L.x * k, y, HOLE.z + rng.range(-17, 17) - L.z * k], i * 3);
        s.set([rng.next(), rng.next()], i * 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(s, 2));
      const res = { value: 720 };
      const dust = new THREE.Points(g, new THREE.ShaderMaterial({
        name: 'CelloDust',
        uniforms: { ...u, uRes: res, uAmount: { value: P.dust } },
        vertexShader: LIGHT + /* glsl */ `
          attribute vec2 aSeed;
          uniform float uRes;
          uniform float uAmount;
          varying float vA;
          void main() {
            float a = aSeed.x * 6.283, b = aSeed.y * 6.283;
            vec3 p = position + 1.7 * vec3(sin(uTime * 0.09 + a * 7.0), sin(uTime * 0.07 + b * 5.0), cos(uTime * 0.08 + a * 3.0 + b));
            // played, it hops in standing waves
            p.y += uPlay * 1.1 * sin(uTime * (15.0 + aSeed.x * 3.0) + p.x * 0.5) * sin(p.z * 0.42 + 1.0) * exp(-max(p.y + 4.0, 0.0) * 0.06);
            p.x += uPlay * 0.35 * sin(uTime * 12.0 + b) ;
            float d = fieldAt(toRoof(p)).r;
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float z = max(-mv.z, 1.0);
            float glint = 0.35 + 0.65 * max(sin(uTime * (0.5 + aSeed.x * 1.3) + b * 9.0), 0.0);
            vA = (1.0 - smoothstep(-0.9, 0.5, d)) * glint * uAmount * (0.3 + 1.2 * aSeed.y * aSeed.y) * smoothstep(4.0, 14.0, z) * step(p.y, ${ROOF.toFixed(1)});
            gl_PointSize = vA < 0.004 ? 0.0 : clamp(uRes * (0.045 + 0.09 * aSeed.y * aSeed.y) / z * 2.2, 1.0, 9.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uSun;
          varying float vA;
          void main() {
            float r = length(gl_PointCoord * 2.0 - 1.0);
            gl_FragColor = vec4(uSun * 0.27 * max(vA, 0.0) * (1.0 - smoothstep(0.1, 1.0, r)), 1.0);
          }`,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      dust.frustumCulled = false;
      dust.onBeforeRender = (r) => { res.value = r.getDrawingBufferSize(new THREE.Vector2()).y; };
      scene.add(dust);
    }

    // hide the sky: there isn't one in here
    const dark1 = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.ShaderMaterial({
      name: 'CelloDark',
      vertexShader: 'void main() { gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 400.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.01, 0.005, 0.002, 1.0); }',
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }));
    dark1.frustumCulled = false;
    dark1.renderOrder = -999;
    scene.add(dark1);

    return {
      post: P.post,
      update(t) {
        // a slow phrase every half minute or so: bow on, swell, let ring
        const q = (t + 14) % 34;
        const bow = smoothstep(12, 15, q) * (1 - smoothstep(21, 29, q));
        u.uPlay.value = bow * (0.8 + 0.2 * Math.sin(t * 1.7));
      },
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        const s = Math.sin(t * 0.045);
        const c = Math.cos(t * 0.045);
        pos.set(lerp(-7 + 11 * s, -9 + 5 * s, tall), 5.5 + 2.6 * Math.sin(t * 0.033 + 0.6), lerp(56 + 4 * c, 60 + 2 * c, tall));
        look.set(lerp(-3 + 3 * s, -5.5 + 2 * s, tall), lerp(11.2, 12, tall), -12);
      },
    };
  },
};
