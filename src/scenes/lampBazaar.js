import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { createParticles } from '../particles.js';
import { clamp, lerp, lin, makeRng, sunDirection } from '../util.js';

// A vaulted market lane, hung from end to end with mosaic glass lamps. There are hundreds of them,
// far too many to light the lane one by one, so when the scene opens their light is gathered into a
// small 3D grid (how much, what colour, and from where, at every point of the lane), and every wall,
// rug, pot and paving stone reads its light from that. Copper mirrors the same grid.
//
// Units are metres. The lane runs along -z from the camera, 5.4 m wide; shops open on both sides.

const HALF = 2.7; // half the width of the lane
const BAY = 4.2; // from pier to pier
const BAYS = 9;
const SPRING = 3.1; // where the vault starts to curve
const APEX = 5.9;
const END = 0.6 - BAY * (BAYS - 0.5);

const JEWELS = {
  ruby: ['#ff1a1c', '#ff7a18', '#ffd060'],
  amber: ['#ff8a10', '#ffc040', '#ff3a14'],
  sapphire: ['#1a3cff', '#28b8ff', '#fff0c0'],
  emerald: ['#08c860', '#b0f040', '#ffd870'],
  turquoise: ['#08d0c8', '#2a78ff', '#fff4d0'],
  violet: ['#8a28ff', '#ff3ab0', '#ffc070'],
  rose: ['#ff2a78', '#ff9a50', '#fff0d0'],
  rainbow: ['#ff3a1a', '#18a8ff', '#ffc818'],
};

const MOODS = {
  noon: {
    lamps: ['ruby', 'amber', 'sapphire', 'emerald', 'turquoise', 'violet', 'rose', 'rainbow'],
    plaster: '#d0a878', stripe: ['#c89868', '#8a4a34'], tile: ['#1a5a8a', '#e8dcc0', '#c87a2a'], stone: '#8a7460',
    day: ['#ffdca0', 2.3], end: ['#ffe0b0', 1.5], sky: ['#8ac0e8', '#ffe8c8'], ambient: ['#a08068', 0.1],
    haze: ['#5a3a22', 0.012], lampK: 1.0, shaft: 0.19, exposure: 0.95,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#120a14', gain: '#fff6ea' },
  },
  night: {
    lamps: ['ruby', 'amber', 'amber', 'sapphire', 'violet', 'rose', 'turquoise', 'emerald'],
    plaster: '#b08a68', stripe: ['#a87e5a', '#6a3a30'], tile: ['#1a4a7a', '#d8ccb0', '#b8702a'], stone: '#6a5a50',
    day: ['#8ab0ff', 1.3], end: ['#2a48a0', 0.5], sky: ['#0a1640', '#3a4a8a'], ambient: ['#4a4a78', 0.07],
    haze: ['#2a1c30', 0.012], lampK: 1.15, shaft: 0.3, exposure: 1.02,
    grade: { contrast: 1.14, saturation: 1.15, lift: '#0a081c', gain: '#fff2e4' },
  },
  blue: {
    lamps: ['sapphire', 'turquoise', 'sapphire', 'turquoise', 'violet', 'emerald', 'amber'],
    plaster: '#b8b8b0', stripe: ['#e0d8c4', '#2a6a8a'], tile: ['#0a5a9a', '#f0ead8', '#0aa09a'], stone: '#7a7e84',
    day: ['#d8ecff', 2.1], end: ['#cfe6ff', 1.3], sky: ['#6aa8e0', '#e8f2ff'], ambient: ['#6a88a8', 0.11],
    haze: ['#24384a', 0.012], lampK: 1.0, shaft: 0.17, exposure: 0.95,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#060e1e', gain: '#f6faff' },
  },
  sunset: {
    lamps: ['amber', 'turquoise', 'rose', 'amber', 'sapphire', 'violet', 'turquoise', 'emerald'],
    plaster: '#c4986e', stripe: ['#d8a878', '#7a3038'], tile: ['#8a2a3a', '#f0d8b0', '#1a7a7a'], stone: '#8a6450',
    day: ['#ff9a50', 2.5], end: ['#ff9a58', 1.8], sky: ['#d06a7a', '#ffc070'], ambient: ['#a8606a', 0.1],
    haze: ['#5a2a22', 0.014], lampK: 1.0, shaft: 0.24, exposure: 0.95,
    grade: { contrast: 1.1, saturation: 1.1, lift: '#180814', gain: '#fff0e2' },
  },
};

const tone = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

// ---------------------------------------------------------------------------------------------
// Light, shared by everything: the grid, and one shaft of daylight from a hole in the vault.

const FIELD_GLSL = /* glsl */ `
uniform highp sampler3D uField;    // rgb light arriving from all round
uniform highp sampler3D uFrom;     // the way most of it comes, and how one-sided it is
uniform vec3 uFieldLo;
uniform vec3 uFieldSize;
uniform vec3 uAmb;
uniform vec4 uHole;                // the opening the daylight falls through: centre and radius
uniform vec3 uDayDir;              // towards the sun
uniform vec3 uDay;
vec3 fieldUv(vec3 P) { return clamp((P - uFieldLo) / uFieldSize, 0.004, 0.996); }
vec3 daylight(vec3 P, vec3 N) {
  float t = (uHole.y - P.y) / max(uDayDir.y, 0.2);
  if (t < 0.0) return vec3(0.0);
  vec2 q = P.xz + uDayDir.xz * t - uHole.xz;
  float d = max(abs(q.x), max(abs(q.y), (abs(q.x) + abs(q.y)) * 0.7071)); // eight-sided, like the hole
  return uDay * (1.0 - smoothstep(uHole.w * 0.86, uHole.w * 1.06, d)) * max(dot(N, uDayDir), 0.0);
}
vec3 fieldLight(vec3 P, vec3 N) {
  vec3 uv = fieldUv(P + N * 0.12);
  vec3 e = texture(uField, uv).rgb;
  vec4 f = texture(uFrom, uv);
  float side = dot(N, f.xyz);
  return e * (0.5 + 0.5 * side) + uAmb + daylight(P, N);
}
// what a polished thing sees of the lane in direction R
vec3 fieldMirror(vec3 P, vec3 R) {
  return texture(uField, fieldUv(P + R * 0.5)).rgb * 0.5 + texture(uField, fieldUv(P + R * 1.5)).rgb * 0.5;
}
`;

function solidMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'Bazaar',
    side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vC = color;
        vI = aInfo;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FIELD_GLSL + /* glsl */ `
      uniform vec3 uTileA;
      uniform vec3 uTileB;
      uniform vec3 uTileC;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      // an eight-pointed star in every tile, with a cross between
      vec3 tiles(vec2 u, out float gloss) {
        vec2 g = u * 5.2;
        vec2 f = abs(fract(g) - 0.5);
        float aa = max(max(fwidth(g.x), fwidth(g.y)), 0.004);
        float sq = max(f.x, f.y), di = (f.x + f.y) * 0.7071;
        float star = min(sq, di);
        float ring = abs(star - 0.33);
        vec3 c = mix(uTileA, uTileB, smoothstep(0.33 - aa, 0.33 + aa, star));
        c = mix(uTileC, c, smoothstep(0.13 - aa, 0.13 + aa, star));
        c = mix(c * 0.35, c, smoothstep(0.012, 0.03 + aa, ring));
        gloss = 1.0;
        return c * (0.75 + 0.5 * dsHash12(floor(g)));
      }
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vP;
        float dist = length(V);
        V /= max(dist, 1e-3);
        float kind = floor(vI.x + 0.5);
        vec3 c = vC;
        float gloss = 0.0, metal = 0.0;
        vec2 wall = abs(N.x) > 0.5 ? vP.zy : (abs(N.y) > 0.6 ? vP.xz : vP.xy);
        float near = 1.0 - smoothstep(6.0, 16.0, dist);
        if (kind == 1.0) {
          // beaten metal
          metal = 1.0;
          vec3 q = vP * 34.0;
          vec3 b = vec3(dsNoise3(q), dsNoise3(q + 17.0), dsNoise3(q + 31.0)) - 0.5;
          N = N + b * 0.32 * near;
          N /= max(length(N), 1e-3);
        } else if (kind == 2.0) {
          // old plaster: washes, stains and small losses that show the brick
          float n = dsFbm(wall * 1.1), m = dsFbm(wall * 4.3 + 7.0);
          c *= 0.62 + 0.75 * n;
          c = mix(c, c * vec3(0.8, 0.62, 0.5), smoothstep(0.5, 0.75, m) * 0.6);
          float lost = smoothstep(0.66, 0.69, dsFbm(wall * 0.9 + 21.0));
          vec2 br = vec2(wall.x * 4.0 + 0.5 * mod(floor(wall.y * 12.0), 2.0), wall.y * 12.0);
          vec2 bf = abs(fract(br) - 0.5);
          float mortar = smoothstep(0.42, 0.47, max(bf.x + 0.03, bf.y - 0.03));
          c = mix(c, mix(vec3(0.3, 0.13, 0.08) * (0.7 + 0.6 * dsHash12(floor(br))), vec3(0.35, 0.28, 0.22), mortar), lost);
          N += (vec3(dsNoise(wall * 9.0), dsNoise(wall * 9.0 + 5.0), dsNoise(wall * 9.0 + 9.0)) - 0.5) * 0.18 * near;
          N /= max(length(N), 1e-3);
        } else if (kind == 3.0) {
          // dressed stone
          c *= 0.7 + 0.6 * dsNoise(wall * 6.0) * dsNoise(wall * 1.3 + 3.0) + 0.12 * (dsNoise(wall * 40.0) - 0.5) * near;
          gloss = 0.12;
        } else if (kind == 4.0) {
          float g = dsNoise(vec2(wall.x * 2.0, wall.y * 26.0)) * 0.6 + dsNoise(vec2(wall.x * 7.0, wall.y * 80.0)) * 0.4;
          c *= 0.6 + 0.75 * g;
          gloss = 0.1;
        } else if (kind == 5.0) {
          c = tiles(wall, gloss);
          gloss = 0.9;
        } else if (kind == 6.0) {
          // cloth: a fold or two and the weave
          c *= 0.8 + 0.35 * dsNoise(vP.xz * 8.0 + vP.y * 11.0) + 0.14 * (dsNoise(vP.xy * 120.0 + vP.z * 120.0) - 0.5) * near;
          float rim = 1.0 - max(dot(N, V), 0.0);
          c *= 1.0 + 0.5 * rim * rim;
        } else if (kind == 7.0) {
          // heaped powder
          c *= 0.78 + 0.45 * dsNoise3(vP * 90.0) * near + 0.2 * (1.0 - near);
        } else if (kind == 8.0) {
          // glazed pottery
          gloss = 0.8;
        }
        vec3 col = c * fieldLight(vP, N);
        if (metal > 0.5) {
          vec3 R = reflect(-V, N);
          float f = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
          vec3 m = fieldMirror(vP, R);
          vec4 fr = texture(uFrom, fieldUv(vP));
          float hot = pow(max(dot(R, fr.xyz), 0.0), 3.0) * 1.6 + pow(max(dot(R, uDayDir), 0.0), 60.0) * 0.6;
          col = c * (m * (0.55 + 1.3 * hot) + uAmb) + m * f * 0.4 + c * daylight(vP, N) * 0.5;
          // small sharp glints from the nearest lamps
          col += c * m * 2.2 * smoothstep(0.86, 0.97, dsNoise3(R * 7.0 + vP * 2.0));
        } else if (gloss > 0.0) {
          vec3 R = reflect(-V, N);
          float f = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          vec3 m = fieldMirror(vP, R);
          col += m * gloss * (f * 0.8 + 0.7 * smoothstep(0.84, 0.95, dsNoise3(R * 6.0 + vP * 1.5)) * 0.35);
        }
        if (vI.y > 0.0) col = vC * vI.y;
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// Lamps. One geometry per shape (glass, brass cap, finial, tassel and the chain it hangs on); the
// mosaic is worked out in the shader, so no two lamps are alike.

// parts (aPart): 0 glass, 1 brass, 2 chain (y runs 0..1 along it), 3 tassel
function lampGeometry(shape, light) {
  const pos = [];
  const nor = [];
  const uvs = [];
  const part = [];
  const lathe = (prof, seg, kind, squash = 0) => {
    const len = [0];
    for (let j = 1; j < prof.length; j++) len.push(len[j - 1] + Math.hypot(prof[j][0] - prof[j - 1][0], prof[j][1] - prof[j - 1][1]));
    const nn = prof.map((_, j) => {
      const a = prof[Math.max(0, j - 1)], b = prof[Math.min(prof.length - 1, j + 1)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
    });
    for (let j = 0; j < prof.length - 1; j++) {
      for (let i = 0; i < seg; i++) {
        const v = (ii, jj) => {
          const a = (ii / seg) * Math.PI * 2;
          const r = prof[jj][0] * (1 + squash * Math.cos(a * 6));
          pos.push(Math.cos(a) * r, prof[jj][1], -Math.sin(a) * r);
          nor.push(Math.cos(a) * nn[jj][0], nn[jj][1], -Math.sin(a) * nn[jj][0]);
          uvs.push(ii / seg, len[jj] / Math.max(len[prof.length - 1], 1e-4));
          part.push(kind);
        };
        v(i, j); v(i + 1, j); v(i + 1, j + 1);
        v(i, j); v(i + 1, j + 1); v(i, j + 1);
      }
    }
  };
  const k = light ? 0.62 : 1;
  const seg = Math.round((shape === 2 ? 10 : 16) * k);
  const arc = (n, f) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
  const n = Math.round(10 * k);
  let bottom = -1, top = 1;
  if (shape === 0) lathe(arc(n, (t) => { const a = lerp(-1.32, 1.18, t); return [Math.cos(a), Math.sin(a)]; }), seg, 0);
  if (shape === 1) {
    // onion: round below, drawn up to a neck
    lathe(arc(n, (t) => [Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62) * 0.93 + 0.1), 1.0) * (1.02 - 0.42 * t * t), -1.05 + 2.45 * t]), seg, 0);
    bottom = -1.05;
    top = 1.4;
  }
  if (shape === 2) {
    // a long gourd with a waist
    lathe(arc(n, (t) => [0.34 + 0.5 * Math.pow(Math.sin(Math.PI * clamp(t * 1.35, 0, 1)), 0.8) * (t < 0.74 ? 1 : 0) + 0.24 * Math.sin(Math.PI * clamp((t - 0.62) / 0.38, 0, 1)), -1.3 + 2.8 * t]), seg, 0);
    bottom = -1.3;
    top = 1.5;
  }
  lathe([[0.42, top - 0.1], [0.46, top - 0.04], [0.3, top + 0.1], [0.12, top + 0.2], [0.05, top + 0.36]], light ? 6 : 12, 1);
  lathe([[0, bottom - 0.24], [0.07, bottom - 0.17], [0.05, bottom - 0.1], [0.28, bottom + 0.02], [0.3, bottom + 0.09]], light ? 5 : 10, 1);
  lathe([[0.018, 0], [0.018, 1]], 4, 2);
  if (light) lathe([[0.09, bottom - 0.9], [0.05, bottom - 0.22]], 4, 3);
  else lathe([[0.02, bottom - 0.95], [0.1, bottom - 0.9], [0.075, bottom - 0.42], [0.03, bottom - 0.34], [0.07, bottom - 0.28], [0, bottom - 0.22]], 7, 3);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.userData.top = top + 0.36;
  return g;
}

function lampMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'MosaicLamps',
    uniforms: { ...atmo.uniforms, ...shared, uTop: { value: 1.36 } },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uTop;
      attribute float aPart;
      attribute vec4 iPos;   // centre and radius
      attribute vec4 iLamp;  // chain length, seed, pattern, brightness
      attribute vec3 iA;
      attribute vec3 iB;
      attribute vec3 iC;
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vCc;
      varying vec2 vU;
      varying vec4 vL;
      varying float vPart;
      varying vec3 vN;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        vec3 p = position * iPos.w;
        if (aPart > 1.5 && aPart < 2.5) p = vec3(position.x * 0.35, uTop * iPos.w + position.y * iLamp.x, position.z * 0.35);
        // each hangs from its hook and turns a little in the air of the lane
        float hang = uTop * iPos.w + iLamp.x;
        float s = iLamp.y * 40.0;
        float ax = 0.018 * sin(uTime * 0.9 + s) + 0.008 * sin(uTime * 2.1 + s * 3.0);
        float az = 0.018 * cos(uTime * 0.8 + s * 1.7);
        vec3 q = p - vec3(0.0, hang, 0.0);
        q = vec3(q.x - q.y * az, q.y, q.z - q.y * ax);
        float yaw = s + 0.25 * sin(uTime * 0.23 + s);
        float cy = cos(yaw), sy = sin(yaw);
        q.xz = vec2(q.x * cy - q.z * sy, q.x * sy + q.z * cy);
        vec3 n = vec3(normal.x * cy - normal.z * sy, normal.y, normal.x * sy + normal.z * cy);
        vP = iPos.xyz + q + vec3(0.0, hang, 0.0);
        vN = n;
        vA = iA; vB = iB; vCc = iC;
        vU = uv;
        vL = iLamp;
        vPart = aPart;
        vec4 mv = viewMatrix * vec4(vP, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FIELD_GLSL + /* glsl */ `
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vCc;
      varying vec2 vU;
      varying vec4 vL;
      varying float vPart;
      varying vec3 vN;
      varying vec3 vP;
      varying vec3 vView;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        vec3 V = cameraPosition - vP;
        float dist = length(V);
        V /= max(dist, 1e-3);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        vec3 col;
        if (vPart < 0.5) {
          float seed = vL.y, pat = vL.z;
          vec3 c;
          float lead;      // 1 on the glass, 0 on the cement between
          vec2 g;
          if (pat < 0.5) {
            // small square tesserae in bands
            g = vec2(vU.x * 26.0, vU.y * 17.0);
            float row = floor(g.y);
            g.x += 0.5 * mod(row, 2.0);
            vec2 f = abs(fract(g) - 0.5);
            float h = dsHash12(vec2(row, seed * 71.0));
            float alt = mod(floor(g.x) + row, 2.0);
            c = h < 0.4 ? vA : (h < 0.7 ? mix(vA, vB, alt) : (h < 0.88 ? vB : vCc));
            lead = max(f.x, f.y);
          } else if (pat < 1.5) {
            // flowers: eight round, three rows, in a ground of chips
            vec2 big = vec2(vU.x * 8.0, vU.y * 3.4 - 0.2);
            float row = floor(big.y);
            big.x += 0.5 * mod(row, 2.0);
            vec2 d = fract(big) - 0.5;
            float r = length(d) + 1e-4;
            float an = atan(d.y, d.x + (abs(d.x) + abs(d.y) < 1e-4 ? 1e-3 : 0.0));
            float petal = 0.27 + 0.13 * cos(an * 6.0);
            g = vec2(vU.x * 38.0, vU.y * 24.0);
            g.x += 0.5 * mod(floor(g.y), 2.0);
            vec2 f = abs(fract(g) - 0.5);
            float chip = max(f.x, f.y);
            float edge = abs(r - petal);
            float inside = step(r, petal);
            c = inside > 0.5 ? (r < 0.11 ? vCc : vB) : vA * (0.7 + 0.6 * dsHash12(floor(g) + seed));
            lead = inside > 0.5 ? 0.5 - min(min(edge, abs(r - 0.11)) * 3.2, 0.5) : max(chip, 0.5 - min(edge * 3.2, 0.5));
          } else {
            // lozenges
            vec2 q = vec2(vU.x * 12.0, vU.y * 7.0);
            g = vec2(q.x + q.y, q.x - q.y);
            vec2 id = floor(g);
            vec2 f = abs(fract(g) - 0.5);
            float k = mod(id.x + id.y * 2.0 + 60.0, 3.0);
            c = k < 0.5 ? vA : (k < 1.5 ? vB : vCc);
            float inner = max(f.x, f.y);
            c = inner < 0.2 ? mix(vCc, c, 0.25) : c;
            lead = max(inner, 0.5 - min(abs(inner - 0.2) * 3.0, 0.5));
          }
          float aa = clamp(max(fwidth(g.x), fwidth(g.y)), 0.01, 0.6);
          float glass = 1.0 - smoothstep(0.43 - aa * 0.6, 0.47 + aa * 0.6, lead);
          glass = mix(glass, 0.78, smoothstep(0.3, 0.6, aa));
          c *= 0.75 + 0.5 * dsHash12(floor(g) + seed * 13.0);
          // the bulb inside: brightest where you look straight at it, and glowing through the edges
          float breathe = 1.0 + 0.04 * sin(uTime * (1.4 + seed) + seed * 60.0);
          float through = 0.34 + 0.95 * pow(ndv, 1.6);
          vec3 glow = c * through * 1.7 + (c * 0.7 + 0.3) * vec3(1.0, 0.75, 0.42) * pow(ndv, 7.0) * 0.5;
          col = glow * glass * vL.w * breathe + c * 0.03;
          vec3 R = reflect(-V, N);
          col += fieldMirror(vP, R) * (0.03 + 0.4 * pow(1.0 - ndv, 4.0));
        } else if (vPart > 2.5) {
          col = vA * 0.6 * fieldLight(vP, N);
        } else {
          vec3 brass = vec3(0.72, 0.45, 0.16);
          vec3 R = reflect(-V, N);
          vec3 m = fieldMirror(vP, R);
          col = brass * m * (0.5 + 1.2 * pow(1.0 - ndv, 2.0)) + brass * m * 1.6 * smoothstep(0.8, 0.95, dsNoise3(R * 5.0 + vP * 3.0));
          if (vPart > 1.5) col *= 0.5;
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// Rugs: knotted in the shader. Borders, guard stripes, a field with nested medallions, all on a
// grid of knots, in three colours each.

function rugMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'Rugs',
    side: THREE.DoubleSide,
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      attribute vec4 aRug;  // width, length, seed, thread fade
      attribute vec3 aA;
      attribute vec3 aB;
      attribute vec3 aC;
      varying vec4 vR;
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vCc;
      varying vec2 vU;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vR = aRug; vA = aA; vB = aB; vCc = aC; vU = uv;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL + ATMO_GLSL + FIELD_GLSL + /* glsl */ `
      varying vec4 vR;
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vCc;
      varying vec2 vU;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vView;
      float tri(float x) { return abs(fract(x) - 0.5) * 2.0; }
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = cameraPosition - vP;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec2 m = vU * vR.xy;                         // metres
        vec2 k = floor(m / 0.0125) + 0.5;            // knots
        vec2 p = k * 0.0125 - vR.xy * 0.5;
        vec2 e2 = vR.xy * 0.5 - abs(p);
        float e = min(e2.x, e2.y);
        float along = e2.x < e2.y ? p.y : p.x;
        float seed = vR.z;
        vec3 ink = vec3(0.02, 0.018, 0.03);
        vec3 c;
        float bw = 0.075 * vR.x + 0.06;
        if (e < 0.03) c = vB * 0.6;
        else if (e < 0.05) c = vCc;
        else if (e < 0.05 + bw) {
          float x = (e - 0.05) / bw;
          float rep = along / (bw * 1.1);
          float dia = tri(rep) + abs(x - 0.5) * 2.0;
          c = dia < 0.95 ? vA : vB;
          c = dia < 0.5 ? vCc : c;
          c = abs(dia - 0.95) < 0.1 ? ink : c;
        } else if (e < 0.075 + bw) c = tri(along / 0.05) > 0.5 ? vCc : ink;
        else {
          vec2 h = vR.xy * 0.5 - bw - 0.075;
          vec2 q = abs(p) / max(h, 0.05);
          float rows = vR.y > vR.x * 1.9 ? 3.0 : 1.0;
          if (rows > 1.5) q.y = abs(fract(p.y / (h.y * 2.0) * rows + 0.5) - 0.5) * 2.0;
          float step1 = floor(tri(q.y * 5.0) * 3.0) / 3.0 * 0.07;
          float d = q.x * (0.85 + 0.25 * seed) + q.y * 0.95 + step1;
          c = vA;
          // sprigs on the open field
          vec2 s = abs(fract(p / 0.16 + vec2(0.0, 0.5 * floor(p.x / 0.16))) - 0.5);
          if (s.x + s.y < 0.2) c = vCc;
          if (s.x + s.y < 0.09) c = vB;
          if (d < 0.86) c = ink;
          if (d < 0.82) c = vB;
          if (d < 0.62) c = tri(q.x * 6.0 + q.y * 6.0) > 0.45 ? vB : vCc;
          if (d < 0.5) c = ink;
          if (d < 0.47) c = vA;
          if (d < 0.3) c = vCc;
          if (d < 0.2) c = vB;
          if (d < 0.09) c = ink;
          float corner = (1.0 - q.x) + (1.0 - q.y);
          if (corner < 0.42) c = vB;
          if (corner < 0.3) c = vCc;
          if (corner < 0.22) c = vB * 0.7;
        }
        // each knot differs a little; lines of wear run across
        float nearF = 1.0 - smoothstep(3.0, 12.0, dist);
        c *= mix(1.0, 0.75 + 0.5 * dsHash12(k + seed * 91.0), 0.25 + 0.75 * nearF);
        c *= 0.82 + 0.3 * dsNoise(vec2(k.y * 0.06, seed * 9.0)) + 0.12 * (dsNoise(m * 7.0) - 0.5);
        float pile = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 3.0);
        vec3 col = c * fieldLight(vP, N) * (1.0 + pile * 0.6);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

const RUG_COLOURS = [
  ['#9a1418', '#12264e', '#e0b878'], ['#1a2e62', '#a82a1c', '#e8d0a0'], ['#b8501a', '#3a1420', '#f0d8a0'],
  ['#0e5a58', '#b8361e', '#ecd4a4'], ['#6a1030', '#c88828', '#f0e0c0'], ['#c08a34', '#7a1a1c', '#1a3258'], ['#284a2a', '#a83020', '#e8cc90'],
];

function rugBatch() {
  const out = { position: [], normal: [], uv: [], aRug: [], aA: [], aB: [], aC: [] };
  const v = new THREE.Vector3();
  return {
    // w across, l along; shape(u, v) gives a point for each corner of a grid
    add(w, l, seed, cols, shape, nu = 6, nv = 10) {
      const c = cols.map((h) => lin(h));
      const P = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(shape(i / nu, j / nv));
      const at = (i, j) => P[clamp(j, 0, nv) * (nu + 1) + clamp(i, 0, nu)];
      const put = (i, j) => {
        const a = at(i - 1, j), b = at(i + 1, j), d = at(i, j - 1), e = at(i, j + 1);
        v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(e[0] - d[0], e[1] - d[1], e[2] - d[2]));
        if (v.lengthSq() < 1e-12) v.set(0, 1, 0);
        v.normalize();
        out.position.push(...at(i, j));
        out.normal.push(v.x, v.y, v.z);
        out.uv.push(i / nu, j / nv);
        out.aRug.push(w, l, seed, 0);
        out.aA.push(...c[0]);
        out.aB.push(...c[1]);
        out.aC.push(...c[2]);
      };
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) put(i + a, j + b);
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      for (const [k, n] of [['position', 3], ['normal', 3], ['uv', 2], ['aRug', 4], ['aA', 3], ['aB', 3], ['aC', 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(out[k], n));
      return g;
    },
  };
}

// The floor: worn flagstones with a dull polish, which hold a soft picture of the lamps.
const FloorShader = {
  name: 'Flagstones',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vP = w.xyz;
      vec4 mv = viewMatrix * w;
      vView = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader:
    NOISE_GLSL + ATMO_GLSL + FIELD_GLSL + /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform vec3 uStone;
    varying vec4 vUv;
    varying vec3 vP;
    varying vec3 vView;
    void main() {
      vec2 p = vP.xz;
      float dist = length(vView);
      vec2 g = vec2(p.x / 0.62, p.y / 0.46);
      float row = floor(g.y);
      g.x += dsHash12(vec2(row, 3.0));
      vec2 id = floor(g);
      vec2 f = abs(fract(g) - 0.5);
      float aa = clamp(max(fwidth(g.x), fwidth(g.y)), 0.004, 0.5);
      float wob = 0.012 * (dsNoise(p * 14.0) - 0.5);
      float joint = max(f.x + 0.012, f.y) + wob;
      float gap = smoothstep(0.468 - aa * 0.5, 0.49 + aa * 0.5, joint);
      gap = mix(gap, 0.07, smoothstep(0.2, 0.5, aa));
      float h = dsHash12(id);
      vec3 c = uStone * (0.62 + 0.55 * h) * mix(vec3(1.0), vec3(1.12, 0.94, 0.84), dsHash12(id + 5.0));
      float grain = dsFbm(p * 5.0);
      c *= 0.72 + 0.6 * grain;
      c *= 1.0 - 0.75 * gap;
      vec3 N = vec3((dsNoise(p * 7.0) - 0.5) * 0.09 + (h - 0.5) * 0.035, 1.0, (dsNoise(p * 7.0 + 9.0) - 0.5) * 0.09 + (dsHash12(id + 9.0) - 0.5) * 0.035);
      vec3 col = c * fieldLight(vP, vec3(0.0, 1.0, 0.0));
      // the middle of the lane is polished by feet
      float worn = (1.0 - smoothstep(0.8, 2.4, abs(p.x + 0.3 * sin(p.y * 0.7)))) * 0.7 + 0.3;
      vec4 uv = vUv;
      uv.xy += N.xz * uv.w * 0.45;
      float j = dsHash12(gl_FragCoord.xy);
      vec3 acc = vec3(0.0);
      float ws = 0.0;
      for (int i = 0; i < 8; i++) {
        float k = (float(i) + j) / 8.0 * 2.0 - 1.0;
        float w = 1.0 - 0.7 * abs(k);
        vec4 u2 = uv;
        u2.y += k * 0.05 * uv.w;
        u2.x += (fract(j * 7.0 + float(i) * 0.618) - 0.5) * 0.018 * uv.w;
        acc += min(texture2D(tDiffuse, clamp(u2.xy / max(u2.w, 1e-3), 0.002, 0.998)).rgb, 5.0) * w;
        ws += w;
      }
      float vy = max(cameraPosition.y - vP.y, 0.0) / max(dist, 1e-3);
      float fres = 0.05 + 0.95 * pow(1.0 - min(vy, 1.0), 4.0);
      col += acc / ws * fres * worn * (1.0 - gap * 0.8) * (0.55 + 0.5 * grain) * 0.95 + color;
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
    }`,
};

// ---------------------------------------------------------------------------------------------

export default {
  id: 'lamp-bazaar',
  title: 'Lamp Bazaar',
  subtitle: 'A covered market hung with hundreds of coloured glass lamps',
  swatch: ['#7a2a18', '#ffb030'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const mood = rng.pick(['noon', 'night', 'blue', 'sunset']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const COARSE = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

    const dayDir = new THREE.Vector3(0.485, 1, -0.153).normalize(); // so that it falls on the cat
    atmo.set({
      zenith: P.haze[0], horizon: P.haze[0], ground: P.haze[0], sunDir: sunDirection(0, 20), sunColor: [P.haze[0], 0], glow: [0, 4, 0, 1], horizonGlow: 0,
      fog: { density: P.haze[1], falloff: 0.02, base: 0, tint: [P.haze[0], 1] }, stars: 0,
    });

    // -------------------------------------------------------------- where the lamps hang
    const holeBay = 1;
    const bayZ = (k) => 0.6 - BAY * k;
    const hole = new THREE.Vector4(0, APEX - 0.2, bayZ(holeBay), 0.46);
    // half width of the vault at height y (a pointed arch struck from two centres)
    const arcR = (HALF * HALF + (APEX - SPRING) ** 2) / (2 * HALF);
    const vaultX = (y) => (y <= SPRING ? HALF : Math.max(0, HALF - arcR + Math.sqrt(Math.max(0, arcR * arcR - (y - SPRING) ** 2))));
    const vaultY = (x) => SPRING + Math.sqrt(Math.max(0, arcR * arcR - (Math.abs(x) + arcR - HALF) ** 2));

    const lamps = [];
    const lampNear = (x, y, z, r) => lamps.some((l) => (l.x - x) ** 2 + (l.y - y) ** 2 * 0.6 + (l.z - z) ** 2 < (l.r + r) ** 2 * 1.15);
    const addLamp = (x, y, z, r, hook, opt = {}) => {
      const kind = opt.kind ?? P.lamps[Math.floor(small.next() * P.lamps.length)];
      const c = JEWELS[kind].map((h) => lin(h));
      const swap = small.next();
      if (swap < 0.3) c.unshift(c.splice(1, 1)[0]);
      lamps.push({ x, y, z, r, len: Math.max(0.02, hook - y - r * [1.36, 1.76, 1.86][opt.shape ?? 0]), c, seed: small.next(), pat: Math.floor(small.next() * 3), shape: opt.shape ?? 0, k: P.lampK * small.range(0.85, 1.2) });
    };
    const shapeOf = () => (small.next() < 0.62 ? 0 : small.next() < 0.6 ? 1 : 2);
    // the great ring of lamps in the second bay: three tiers
    const ringZ = bayZ(2) - 0.3;
    const TIERS = [[1.12, 3.35, 14, 0.125], [0.74, 3.85, 10, 0.125], [0.38, 4.35, 6, 0.12]];
    TIERS.forEach(([R, y, n, r], q) => {
      for (let i = 0; i < n; i++) {
        const a = ((i + q * 0.5) / n) * Math.PI * 2;
        addLamp(Math.cos(a) * R, y - 0.34, ringZ + Math.sin(a) * R, r, y, { shape: 0, kind: P.lamps[i % P.lamps.length] });
      }
    });
    addLamp(0, 2.72, ringZ, 0.3, 4.6, { shape: 1, kind: P.lamps[0] });
    // rows down both sides, thick by the shop fronts and thinner over the walkway
    const wanted = COARSE ? 210 : 330;
    for (let tries = 0; tries < 6000 && lamps.length < wanted; tries++) {
      const z = lerp(-1.3, END + 1.2, Math.pow(small.next(), 0.8));
      const side = small.sign();
      const near = z > -4.5;
      const u = small.next();
      const x = side * lerp(near ? 1.15 : 0.55, 2.42, Math.sqrt(u));
      const low = lerp(near ? 2.75 : 2.6, 2.15, clamp((Math.abs(x) - 0.8) / 1.5, 0, 1));
      const y = low + small.next() * small.next() * (4.6 - low);
      const r = small.range(0.1, 0.2) * (small.next() < 0.18 ? 1.45 : 1);
      if (Math.abs(x) + r > vaultX(y + r) - 0.12) continue;
      if (Math.abs(z - ringZ) < 1.5 && Math.abs(x) < 1.5 && y > 2.3) continue;
      if (Math.hypot(x, z - hole.z) < 0.9) continue;
      if (lampNear(x, y, z, r)) continue;
      addLamp(x, y, z, r, vaultY(x) - 0.05, { shape: shapeOf() });
    }
    // lamps on the shelves and hooks inside the shops
    for (let k = 1; k < BAYS; k++) {
      for (const side of [-1, 1]) {
        const n = COARSE ? 2 : 4;
        for (let i = 0; i < n; i++) {
          const z = bayZ(k) + small.range(-1.25, 1.25);
          const x = side * small.range(HALF + 0.25, HALF + 1.1);
          const y = small.range(2.05, 2.7);
          if (!lampNear(x, y, z, 0.13)) addLamp(x, y, z, small.range(0.09, 0.14), 3.3, { shape: shapeOf() });
        }
      }
    }

    // -------------------------------------------------------------- gathering their light
    const [gx, gy, gz] = COARSE ? [16, 12, 60] : [20, 14, 84];
    const lo = new THREE.Vector3(-4.5, -0.1, END - 1);
    const span = new THREE.Vector3(9, 6.4, 4.2 - END + 1);
    const light = new Uint16Array(gx * gy * gz * 4);
    const from = new Uint16Array(gx * gy * gz * 4);
    {
      const half = THREE.DataUtils.toHalfFloat;
      const dayC = lin(P.day[0]);
      const src = lamps.map((l) => {
        const p = 0.21 * l.k * (l.r / 0.15) ** 1.4;
        // the light of a lamp is a blend of its glass, with the white of the bulb in it
        const c = [0, 1, 2].map((q) => (l.c[0][q] * 0.62 + l.c[1][q] * 0.26 + l.c[2][q] * 0.12) * p + [0.07, 0.045, 0.02][q] * p);
        return [l.x, l.y, l.z, ...c, 0.05];
      });
      // the sunlit patch on the floor and the open end of the lane light the rest a little too
      const hit = [hole.x - (dayDir.x / dayDir.y) * hole.y, 0.25, hole.z - (dayDir.z / dayDir.y) * hole.y];
      src.push([...hit, ...tone(dayC, P.day[1] * 0.05), 0.5]);
      for (const y of [1, 2.4]) src.push([0, y, END - 0.4, ...tone(lin(P.end[0]), P.end[1] * 0.7), 1.2]);
      const byZ = src.sort((a, b) => a[2] - b[2]);
      let q = 0;
      for (let k = 0; k < gz; k++) {
        const z = lo.z + (span.z * (k + 0.5)) / gz;
        const close = byZ.filter((s) => Math.abs(s[2] - z) < 5.5);
        for (let j = 0; j < gy; j++) {
          const y = lo.y + (span.y * (j + 0.5)) / gy;
          for (let i = 0; i < gx; i++) {
            const x = lo.x + (span.x * (i + 0.5)) / gx;
            let r = 0, g = 0, b = 0, dx = 0, dy = 0, dz = 0, w = 0;
            for (const s of close) {
              const ax = s[0] - x, ay = s[1] - y, az = s[2] - z;
              const d2 = ax * ax + ay * ay + az * az;
              if (d2 > 30) continue;
              const e = (1 / (d2 + 0.09 + s[6])) * (1 - d2 / 30);
              r += s[3] * e;
              g += s[4] * e;
              b += s[5] * e;
              const l = (e * (s[3] + s[4] + s[5])) / Math.sqrt(d2 + 0.02);
              dx += ax * l;
              dy += ay * l;
              dz += az * l;
              w += e * (s[3] + s[4] + s[5]);
            }
            light[q] = half(r);
            light[q + 1] = half(g);
            light[q + 2] = half(b);
            light[q + 3] = half(1);
            const n = 1 / Math.max(w, 1e-4);
            from[q] = half(dx * n);
            from[q + 1] = half(dy * n);
            from[q + 2] = half(dz * n);
            from[q + 3] = half(1);
            q += 4;
          }
        }
      }
    }
    const tex3 = (data) => {
      const t = new THREE.Data3DTexture(data, gx, gy, gz);
      t.format = THREE.RGBAFormat;
      t.type = THREE.HalfFloatType;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.unpackAlignment = 1;
      t.needsUpdate = true;
      return t;
    };
    const fieldTex = tex3(light);
    const fromTex = tex3(from);
    const keeper = new THREE.Object3D(); // goes with the scene, and takes the two grids with it
    keeper.dispose = () => {
      fieldTex.dispose();
      fromTex.dispose();
    };
    scene.add(keeper);
    const v3 = (c) => new THREE.Vector3(...c);
    const shared = {
      uField: { value: fieldTex }, uFrom: { value: fromTex }, uFieldLo: { value: lo }, uFieldSize: { value: span },
      uAmb: { value: v3(lin(...P.ambient)) }, uHole: { value: hole }, uDayDir: { value: dayDir }, uDay: { value: v3(lin(...P.day)) },
      uTileA: { value: v3(lin(P.tile[0])) }, uTileB: { value: v3(lin(P.tile[1])) }, uTileC: { value: v3(lin(P.tile[2])) },
      uStone: { value: v3(lin(P.stone)) },
    };
    const mat = solidMaterial(atmo, shared);

    // -------------------------------------------------------------- the lamps themselves
    for (const [shape, far] of [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]]) {
      const list = lamps.filter((l) => l.shape === shape && (l.z < -9.5 ? 1 : 0) === far);
      if (!list.length) continue;
      const g = lampGeometry(shape, COARSE || far);
      const inst = (name, n, f) => g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(f)), n));
      inst('iPos', 4, (l) => [l.x, l.y, l.z, l.r]);
      inst('iLamp', 4, (l) => [l.len, l.seed, l.pat, l.k * 0.8]);
      inst('iA', 3, (l) => l.c[0]);
      inst('iB', 3, (l) => l.c[1]);
      inst('iC', 3, (l) => l.c[2]);
      g.instanceCount = list.length;
      const m = lampMaterial(atmo, shared);
      m.uniforms.uTop.value = g.userData.top;
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // -------------------------------------------------------------- walls, arches and the vault
    const b = builder();
    const plaster = lin(P.plaster);
    const [s0, s1] = P.stripe.map((h) => lin(h));
    const ARCH = 1.62; // half the width of a shop's opening
    const pointed = (w, spring, apex) => {
      const R = (w * w + (apex - spring) ** 2) / (2 * w);
      return (t) => {
        // t from -1 (left spring) over the point to 1
        const a = Math.asin(clamp((apex - spring) / R, 0, 1)) * (1 - Math.abs(t));
        return [Math.sign(t || 1) * (w - R + R * Math.cos(a)), spring + R * Math.sin(a)];
      };
    };
    const shopArch = pointed(ARCH, 2.35, 3.75);
    for (let k = 0; k < BAYS; k++) {
      const zc = bayZ(k);
      const [z0, z1] = [zc + BAY / 2, zc - BAY / 2];
      // vault, a strip at a time, with the opening left out of one bay
      const N = 26;
      for (let i = 0; i < N; i++) {
        const p = (t) => {
          const a = Math.asin(clamp((APEX - SPRING) / arcR, 0, 1)) * (1 - Math.abs(t));
          return [Math.sign(t || 1) * (HALF - arcR + arcR * Math.cos(a)), SPRING + arcR * Math.sin(a)];
        };
        const [a, c] = [p((i / N) * 2 - 1), p(((i + 1) / N) * 2 - 1)];
        if (k === holeBay && Math.abs(i + 0.5 - N / 2) < 3) {
          for (const [za, zb] of [[z0, zc + 0.6], [zc - 0.6, z1]]) b.quad([a[0], a[1], za], [c[0], c[1], za], [c[0], c[1], zb], [a[0], a[1], zb], plaster, 2);
        } else b.quad([a[0], a[1], z0], [c[0], c[1], z0], [c[0], c[1], z1], [a[0], a[1], z1], plaster, 2);
      }
      // a banded rib over each pier
      const M = 34;
      for (let i = 0; i < M; i++) {
        const q = (t, d) => {
          const a = Math.asin(clamp((APEX - SPRING) / arcR, 0, 1)) * (1 - Math.abs(t));
          return [Math.sign(t || 1) * (HALF - arcR + (arcR - d) * Math.cos(a)), SPRING + (arcR - d) * Math.sin(a)];
        };
        const [t0, t1] = [(i / M) * 2 - 1, ((i + 1) / M) * 2 - 1];
        const col = i % 2 ? s0 : s1;
        const [a, c, ao, co] = [q(t0, 0.26), q(t1, 0.26), q(t0, 0), q(t1, 0)];
        const [f, g] = [z0 + 0.3, z0 - 0.3];
        b.quad([a[0], a[1], f], [c[0], c[1], f], [c[0], c[1], g], [a[0], a[1], g], col, 3);
        b.quad([ao[0], ao[1], f], [co[0], co[1], f], [c[0], c[1], f], [a[0], a[1], f], col, 3);
        b.quad([co[0], co[1], g], [ao[0], ao[1], g], [a[0], a[1], g], [c[0], c[1], g], col, 3);
      }
      for (const side of [-1, 1]) {
        // piers: banded stone above, a tiled dado below, a small capital
        const px = side * (HALF - 0.02);
        for (let i = 0; i < 9; i++) {
          const y0 = 1.25 + i * 0.205;
          b.box(px, y0 + 0.1, z0, 0.52, 0.205, 0.6, i % 2 ? s0 : s1, 3);
        }
        b.box(px, 0.68, z0, 0.6, 1.14, 0.7, plaster, 5);
        b.box(px, 1.26, z0, 0.66, 0.07, 0.76, s1, 3);
        b.box(px, 0.06, z0, 0.68, 0.12, 0.78, s1, 3);
        b.box(px, 3.08, z0, 0.6, 0.1, 0.68, s0, 3);
        b.box(px, 3.17, z0, 0.68, 0.08, 0.76, s1, 3);
        // the wall over the shop arch, and the arch's own banded edge
        const X = side * HALF;
        const A = 22;
        for (let i = 0; i < A; i++) {
          const [p0, p1] = [shopArch((i / A) * 2 - 1), shopArch(((i + 1) / A) * 2 - 1)];
          const za = zc - side * p0[0], zb = zc - side * p1[0];
          b.quad([X, p0[1], za], [X, p1[1], zb], [X, 4.0, zb], [X, 4.0, za], plaster, 2);
          const o = (p) => {
            const l = Math.hypot(p[0], p[1] - 2.2) || 1;
            return [p[0] + (p[0] / l) * 0.24, p[1] + ((p[1] - 2.2) / l) * 0.24];
          };
          const [q0, q1] = [o(p0), o(p1)];
          const e = X - side * 0.05;
          const col = i % 2 ? s0 : s1;
          b.quad([e, p0[1], za], [e, p1[1], zb], [e, q1[1], zc - side * q1[0]], [e, q0[1], zc - side * q0[0]], col, 3);
          b.quad([e, p0[1], za], [e, p1[1], zb], [X + side * 0.45, p1[1], zb], [X + side * 0.45, p0[1], za], col, 3);
        }
        for (const e of [-1, 1]) b.quad([X, 0, zc + e * ARCH], [X, 0, zc + (e * BAY) / 2], [X, 4, zc + (e * BAY) / 2], [X, 4, zc + e * ARCH], plaster, 2);
        // the shop behind it
        const back = side * (HALF + 1.75);
        const [e0, e1] = [zc - ARCH - 0.2, zc + ARCH + 0.2];
        const dim = tone(plaster, 0.8);
        b.quad([back, 0, e0], [back, 0, e1], [back, 3.9, e1], [back, 3.9, e0], dim, 2);
        for (const e of [e0, e1]) b.quad([X, 0, e], [back, 0, e], [back, 3.9, e], [X, 3.9, e], dim, 2);
        b.quad([X, 3.9, e0], [back, 3.9, e0], [back, 3.9, e1], [X, 3.9, e1], dim, 2);
      }
    }
    // the ring of light in the vault: a stone lip and the bright day behind it
    {
      const y = APEX - 0.32;
      for (let i = 0; i < 8; i++) {
        const [a0, a1] = [((i + 0.5) / 8) * Math.PI * 2, ((i + 1.5) / 8) * Math.PI * 2];
        const p = (a, r, yy) => [Math.cos(a) * r, yy, hole.z + Math.sin(a) * r];
        b.quad(p(a0, 0.52, y), p(a1, 0.52, y), p(a1, 1.0, y + 0.02), p(a0, 1.0, y + 0.02), s1, 3);
        b.quad(p(a0, 0.52, y), p(a1, 0.52, y), p(a1, 0.56, y + 0.55), p(a0, 0.56, y + 0.55), s0, 3);
        b.quad(p(a0, 1.0, y + 0.02), p(a1, 1.0, y + 0.02), p(a1, 1.2, y + 0.5), p(a0, 1.2, y + 0.5), plaster, 2);
        b.quad(p(a0, 0, y + 0.5), p(a0, 0.66, y + 0.5), p(a1, 0.66, y + 0.5), p(a1, 0, y + 0.5), lin(P.day[0]), 0, P.day[1] * 0.55);
      }
    }
    // the far end: an arch open on the street
    {
      const z = END - 0.3;
      const gate = pointed(1.5, 2.5, 4.0);
      const A = 28;
      for (let i = 0; i < A; i++) {
        const [p0, p1] = [gate((i / A) * 2 - 1), gate(((i + 1) / A) * 2 - 1)];
        b.quad([p0[0], p0[1], z], [p1[0], p1[1], z], [p1[0], 6.2, z], [p0[0], 6.2, z], plaster, 2);
        b.quad([p0[0], p0[1], z + 0.02], [p1[0], p1[1], z + 0.02], [p1[0] * 1.17, (p1[1] - 2.3) * 1.17 + 2.3, z + 0.02], [p0[0] * 1.17, (p0[1] - 2.3) * 1.17 + 2.3, z + 0.02], i % 2 ? s0 : s1, 3);
      }
      for (const s of [-1, 1]) b.quad([s * 1.5, 0, z], [s * 3, 0, z], [s * 3, 6.2, z], [s * 1.5, 6.2, z], plaster, 2);
      // the street outside: sky, then sunlit walls and roofs one behind another
      const [skyA, skyB] = P.sky.map((h) => lin(h));
      const o = z - 6;
      const K = P.end[1];
      b.quad([-9, -1, o - 14], [9, -1, o - 14], [9, 14, o - 14], [-9, 14, o - 14], skyB, 0, K * 0.75, [skyB, skyB, skyA, skyA]);
      const endC = lin(P.end[0]);
      for (const [x, w, h, zz, k] of [[-3.2, 4, 4.6, 0, 0.3], [3.4, 3.6, 3.4, -1, 0.5], [0.9, 2.2, 2.3, -6, 0.7], [-0.75, 1.0, 4.3, -8, 0.55]]) b.box(x, h / 2, o + zz, w, h, 2, tone([endC[0], endC[1] * (0.7 + 0.3 * k), endC[2] * (0.45 + 0.5 * k)], k), 0, K * 0.5);
      for (const [x, y, zz] of [[-1.75, 1.5, 1.02], [-1.75, 2.9, 1.02], [2.1, 1.6, 0.02], [2.1, 2.6, 0.02], [0.5, 1.5, -4.98], [1.2, 1.5, -4.98], [-0.75, 3.5, -6.98]]) b.box(x, y, o + zz, 0.3, 0.6, 0.05, tone(endC, 0.12), 0, K * 0.4);
      b.lathe(-0.75, 4.3, o - 8, [[0.8, 0], [0.86, 0.35], [0.5, 0.95], [0, 1.35]], 14, tone(endC, 0.72), 0, K * 0.42);
      b.quad([-9, 0, z], [9, 0, z], [9, 0, o - 14], [-9, 0, o - 14], tone(endC, 0.8), 0, K * 0.4);
    }

    // -------------------------------------------------------------- what the shops sell
    const rugs = rugBatch();
    const copper = lin('#d8743a');
    const brass = lin('#d8a03c');
    const wood = lin('#6a4024');
    const spiceC = ['#c8200c', '#e89a10', '#d8b820', '#7a2a0c', '#d85a10', '#8a9a30', '#5a1a30', '#e8d8b0', '#b84a1a', '#3a5a2a'].map((h) => lin(h));
    const clothC = ['#a01830', '#18407a', '#d08a18', '#0a6a64', '#7a2a6a', '#d0b890', '#b04a1a', '#2a5a30'].map((h) => lin(h));
    const place = (side, k) => {
      const zc = bayZ(k);
      const ry = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      // local: x along the shop front, z out towards the lane, origin on the wall line
      const M = (x, y, z) => [side * HALF - side * z, y, zc + (side < 0 ? -x : x)];
      return { M, at: (x, y, z, r = 0, rx = 0, rz = 0) => b.at(...M(x, y, z), ry + r, rx, rz) };
    };
    const pick = (l) => l[Math.floor(small.next() * l.length)];
    const pot = (r, h) => {
      const c = small.next() < 0.6 ? copper : brass;
      const t = small.next();
      if (t < 0.35) b.lathe(0, 0, 0, [[r * 0.6, 0], [r, h * 0.3], [r * 0.95, h * 0.55], [r * 0.45, h * 0.78], [r * 0.4, h * 0.88], [r * 0.6, h], [r * 0.52, h]], 16, c, 1);
      else if (t < 0.7) {
        // a ewer with its spout and handle
        b.lathe(0, 0, 0, [[r * 0.5, 0], [r * 0.4, h * 0.06], [r * 0.85, h * 0.25], [r * 0.8, h * 0.42], [r * 0.3, h * 0.66], [r * 0.24, h * 0.86], [r * 0.4, h * 0.94], [r * 0.14, h * 1.06], [0, h * 1.12]], 16, c, 1);
        b.rod([[r * 0.7, h * 0.32, 0], [r * 1.25, h * 0.55, 0], [r * 1.5, h * 0.88, 0]], r * 0.09, c, 1, 0, 6);
        b.rod([[-r * 0.3, h * 0.84, 0], [-r * 1.05, h * 0.74, 0], [-r * 1.05, h * 0.5, 0], [-r * 0.78, h * 0.36, 0]], r * 0.06, c, 1, 0, 6);
      } else {
        b.lathe(0, 0, 0, [[r * 0.7, 0], [r, h * 0.12], [r, h * 0.6], [r * 1.06, h * 0.62], [r * 0.9, h * 0.66], [r * 0.2, h * 0.86], [r * 0.12, h * 0.95], [0, h]], 18, c, 1);
      }
    };
    const tray = (r, c) => b.lathe(0, 0, 0, [[0, 0.012], [r * 0.3, 0.014], [r * 0.34, 0.03], [r * 0.62, 0.02], [r * 0.66, 0.036], [r * 0.9, 0.03], [r, 0.07], [r * 1.02, 0.06], [r * 0.9, 0]], 26, c, 1);
    const shelves = (S, ys, d0 = -1.7, d1 = -1.3) => {
      for (const y of ys) {
        S.at(0, y, (d0 + d1) / 2);
        b.box(0, 0, 0, 3.3, 0.04, d1 - d0, wood, 4);
      }
      for (const x of [-1.62, 1.62]) {
        S.at(x, 1.35, (d0 + d1) / 2);
        b.box(0, 0, 0, 0.05, 2.7, d1 - d0, wood, 4);
      }
    };
    const counter = (S, h, z0, z1, face) => {
      S.at(0, 0, 0);
      b.box(0, h / 2, (z0 + z1) / 2, 3.0, h, z1 - z0, wood, 4);
      b.box(0, h, (z0 + z1) / 2, 3.12, 0.05, z1 - z0 + 0.1, tone(wood, 1.4), 4);
      if (face) b.box(0, h * 0.48, z1 + 0.01, 2.8, h * 0.66, 0.02, wood, 5);
    };
    const hangRug = (S, x, top, z, w, l, cols) =>
      rugs.add(w, l, small.next(), cols, (u, v) => {
        const y = top - v * l;
        return S.M(x + (u - 0.5) * w, y, z + 0.035 * Math.sin(u * 9 + v * 2 + x * 5) * v + 0.02);
      }, 10, 6);
    const KINDS = {
      spice(S) {
        // three steps of bowls and sacks, each heaped to a point
        for (const [q, y, z] of [[0, 0.42, 0.42], [1, 0.72, 0.0], [2, 1.02, -0.42]]) {
          S.at(0, 0, 0);
          b.box(0, y / 2, z, 3.1, y, 0.44, wood, 4);
          const n = 6;
          for (let i = 0; i < n; i++) {
            const x = ((i + 0.5) / n - 0.5) * 3.0 + small.range(-0.02, 0.02);
            const r = small.range(0.185, 0.215);
            const c = spiceC[(i * 3 + q * 4 + Math.floor(small.next() * 2)) % spiceC.length];
            S.at(x, y, z + small.range(-0.01, 0.02));
            if (q === 0) {
              // open sacks with rolled tops
              b.lathe(0, 0, 0, [[r * 0.85, 0], [r * 1.08, 0.09], [r * 1.02, 0.17], [r * 1.1, 0.19], [r * 1.08, 0.225], [r * 0.95, 0.215]], 14, lin('#a88a5c'), 6);
              b.lathe(0, 0.2, 0, [[r * 0.98, 0], [r * 0.5, 0.15], [r * 0.12, 0.27], [0, 0.285]], 18, c, 7);
            } else {
              b.lathe(0, 0, 0, [[r * 0.5, 0], [r * 0.55, 0.02], [r * 0.95, 0.1], [r * 1.05, 0.13], [r * 0.95, 0.13]], 16, small.next() < 0.5 ? brass : copper, 1);
              b.lathe(0, 0.12, 0, [[r * 0.95, 0], [r * 0.46, 0.16], [r * 0.1, 0.3], [0, 0.315]], 18, c, 7);
            }
          }
        }
        shelves(S, [1.55, 2.0]);
        for (const y of [1.57, 2.02]) for (let i = 0; i < 11; i++) {
          S.at(-1.45 + i * 0.29, y, -1.48);
          const c = pick(spiceC);
          b.lathe(0, 0, 0, [[0.09, 0], [0.1, 0.03], [0.1, 0.22], [0.07, 0.26], [0.075, 0.29], [0, 0.31]], 10, c, 8);
        }
        // strings of dried peppers
        for (const x of [-1.35, 1.35]) for (let i = 0; i < 26; i++) {
          S.at(x + small.range(-0.05, 0.05), 2.3 - i * 0.035, 0.1 + small.range(-0.05, 0.05), small.next() * 6, small.range(-0.6, 0.6));
          b.lathe(0, 0, 0, [[0, -0.09], [0.016, -0.03], [0.02, 0.02], [0, 0.04]], 5, lin('#b8140c'), 8);
        }
      },
      copper(S) {
        counter(S, 0.62, -0.3, 0.5, true);
        for (let i = 0; i < 8; i++) {
          S.at(-1.3 + i * 0.37, 0.645, small.range(-0.05, 0.3), small.next() * 6);
          pot(small.range(0.11, 0.16), small.range(0.26, 0.46));
        }
        shelves(S, [1.2, 1.7]);
        for (const y of [1.22, 1.72]) for (let i = 0; i < 9; i++) {
          S.at(-1.42 + i * 0.355, y, -1.48, small.next() * 6);
          pot(small.range(0.09, 0.13), small.range(0.2, 0.36));
        }
        for (const x of [-1.05, -0.35, 0.35, 1.05]) {
          S.at(x, 2.42, -1.68, 0, Math.PI / 2);
          tray(small.range(0.26, 0.33), x > 0 ? copper : brass);
        }
        for (const x of [-1.2, 1.25]) {
          S.at(x, 0.32, 0.72, 0, 1.28);
          tray(0.33, x < 0 ? copper : brass);
        }
      },
      rugs(S, k, side) {
        // stacks of folded rugs, rolls standing at the back, rugs hung to show
        const stack = (x, z, n, w, d) => {
          let y = 0;
          for (let i = 0; i < n; i++) {
            const h = small.range(0.075, 0.1);
            const c = pick(RUG_COLOURS);
            S.at(x + small.range(-0.025, 0.025), y + h / 2, z + small.range(-0.025, 0.025), small.range(-0.03, 0.03));
            // a folded edge: rounded at the front
            const a = lin(c[0]);
            b.box(0, 0, -0.03, w, h * 0.94, d - 0.06, a, 6);
            for (const e of [-0.24, 0.24]) b.rod([[-w / 2, e * h, d / 2 - 0.05], [w / 2, e * h, d / 2 - 0.05]], h * 0.26, lin(c[e > 0 ? 0 : 1]), 6, 0, 8);
            y += h;
          }
          return y;
        };
        const y = stack(-0.72, 0.28, 6, 1.15, 0.85);
        stack(0.62, 0.16, 9, 1.15, 0.8);
        const M = S.M;
        const c0 = pick(RUG_COLOURS);
        rugs.add(1.15, 0.86, 0.3, c0, (u, v) => M(-0.72 + (u - 0.5) * 1.15, y + 0.012, 0.28 + (v - 0.5) * 0.85), 2, 2);
        rugs.add(1.15, 0.8, 0.6, pick(RUG_COLOURS), (u, v) => M(0.62 + (u - 0.5) * 1.15, 0.8, 0.16 + (v - 0.5) * 0.8), 2, 2);
        for (let i = 0; i < 7; i++) {
          S.at(-1.35 + i * 0.44, 0, -1.4, 0, -0.09, small.range(-0.06, 0.06));
          const c = pick(RUG_COLOURS);
          b.lathe(0, 0, 0, [[0.02, 0], [0.13, 0], [0.13, 0.12], [0.13, 1.7], [0.1, 1.72], [0.06, 1.7], [0.0, 1.72]], 12, [lin(c[1]), lin(c[1]), lin(c[2]), lin(c[0]), lin(c[2]), lin(c[1]), lin(c[2])], 6);
        }
        hangRug(S, 0, 3.4, -1.68, 1.5, 1.7, pick(RUG_COLOURS));
      },
      cloth(S) {
        counter(S, 0.55, -0.4, 0.35, false);
        for (let i = 0; i < 7; i++) {
          let y = 0.575;
          for (let q = 0; q < 4; q++) {
            const h = small.range(0.06, 0.09);
            S.at(-1.28 + i * 0.425, y + h / 2, 0, small.range(-0.05, 0.05));
            const c = pick(clothC);
            b.box(0, 0, 0, 0.38, h * 0.92, 0.6, c, 6);
            b.rod([[-0.19, 0, 0.3], [0.19, 0, 0.3]], h * 0.46, c, 6, 0, 8);
            y += h;
          }
        }
        shelves(S, [0.9, 1.35, 1.8, 2.25]);
        for (const y of [0.92, 1.37, 1.82, 2.27]) for (let i = 0; i < 12; i++) {
          S.at(-1.45 + i * 0.264, y + 0.17, -1.46);
          b.lathe(0, 0, 0, [[0.09, -0.17], [0.105, -0.15], [0.105, 0.13], [0.03, 0.16]], 9, pick(clothC), 6);
        }
        // lengths let fall over the front
        for (const x of [-1.1, -0.45, 0.3, 1.0]) {
          const c = pick(clothC);
          const N = 14;
          const fold = (u, y) => S.M(x + (u - 0.5) * 0.5, y, 0.42 + 0.028 * Math.sin(u * 26 + x * 9));
          b.home();
          for (let i = 0; i < N; i++) b.quad(fold(i / N, 0.02), fold((i + 1) / N, 0.02), fold((i + 1) / N, 0.6), fold(i / N, 0.6), c, 6);
        }
      },
      pottery(S) {
        counter(S, 0.62, -0.3, 0.45, true);
        const glaze = ['#0a4a9a', '#0a8a8a', '#e8e0cc', '#c8641a', '#2a7a3a', '#a01a2a'].map((h) => lin(h));
        const plate = (r) => {
          const [c, d, w] = [pick(glaze), pick(glaze), lin('#f0e8d4')];
          b.lathe(0, 0, 0, [[0, 0], [r * 0.18, 0.002], [r * 0.2, 0.004], [r * 0.42, 0.008], [r * 0.45, 0.01], [r * 0.7, 0.025], [r * 0.74, 0.028], [r * 0.95, 0.05], [r, 0.052], [r * 0.9, 0.02]], 24, [c, c, w, w, d, d, w, c, c, c], 8);
        };
        shelves(S, [0.95, 1.4, 1.85, 2.3]);
        for (const y of [0.97, 1.42, 1.87, 2.32]) for (let i = 0; i < 8; i++) {
          S.at(-1.38 + i * 0.395, y + 0.185, -1.52, 0, 1.4);
          plate(0.175);
        }
        for (let i = 0; i < 9; i++) {
          S.at(-1.3 + i * 0.33, 0.645, small.range(-0.12, 0.25), small.next() * 6);
          const r = small.range(0.1, 0.15);
          const [c, w] = [pick(glaze), lin('#f0e8d4')];
          if (small.next() < 0.5) b.lathe(0, 0, 0, [[r * 0.4, 0], [r * 0.45, 0.02], [r, r * 0.9], [r * 0.94, r * 0.9], [r * 0.3, 0.05], [0, 0.04]], 18, [c, w, c, w, w, w], 8);
          else b.lathe(0, 0, 0, [[r * 0.5, 0], [r * 0.95, r], [r * 0.8, r * 1.7], [r * 0.35, r * 2.2], [r * 0.33, r * 2.6], [r * 0.52, r * 2.85], [r * 0.45, r * 2.85]], 16, [c, w, c, c, w, c, c], 8);
        }
      },
    };
    const plan = { '-1': ['cloth', 'rugs', 'copper', 'pottery', 'spice', 'rugs', 'cloth', 'copper', 'pottery'], 1: ['copper', 'spice', 'cloth', 'copper', 'rugs', 'pottery', 'spice', 'cloth', 'rugs'] };
    for (const side of [-1, 1]) for (let k = 0; k < BAYS; k++) KINDS[plan[side][k]](place(side, k), k, side);

    // brass rings of the great lamp, and the chain that holds them
    b.home();
    for (const [R, y] of TIERS) {
      b.rod(Array.from({ length: 33 }, (_, i) => [Math.cos((i / 32) * 6.28319) * R, y, ringZ + Math.sin((i / 32) * 6.28319) * R]), 0.022, brass, 1, 0, 6);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * 6.28319;
        b.rod([[Math.cos(a) * R, y, ringZ + Math.sin(a) * R], [Math.cos(a) * 0.05, y + 0.45, ringZ + Math.sin(a) * 0.05]], 0.009, brass, 1, 0, 4);
      }
    }
    b.rod([[0, 4.4, ringZ], [0, APEX - 0.02, ringZ]], 0.022, brass, 1, 0, 6);
    b.lathe(0, 4.7, ringZ, [[0, -0.16], [0.1, -0.1], [0.14, 0], [0.06, 0.12], [0.03, 0.2]], 12, brass, 1);

    // a low table with tea things, and two stools, a little way down
    {
      const [tx, tz] = [1.05, bayZ(1) - 2.0];
      b.at(tx, 0, tz);
      b.lathe(0, 0, 0, [[0.2, 0], [0.17, 0.05], [0.06, 0.16], [0.06, 0.32], [0.2, 0.42]], 8, wood, 4);
      b.at(tx, 0.42, tz);
      tray(0.36, brass);
      b.at(tx - 0.08, 0.45, tz - 0.05, 0.8);
      b.lathe(0, 0, 0, [[0.05, 0], [0.085, 0.03], [0.08, 0.09], [0.035, 0.13], [0.04, 0.15], [0.01, 0.19], [0, 0.2]], 14, lin('#c8ccd4'), 1);
      b.rod([[0.07, 0.05, 0], [0.12, 0.09, 0], [0.15, 0.15, 0]], 0.01, lin('#c8ccd4'), 1, 0, 6);
      for (let i = 0; i < 4; i++) {
        b.at(tx + 0.17 * Math.cos(i * 1.1 - 0.6), 0.45, tz + 0.17 * Math.sin(i * 1.1 - 0.6));
        b.lathe(0, 0, 0, [[0.02, 0], [0.028, 0.03], [0.024, 0.05], [0.032, 0.075], [0, 0.07]], 10, lin('#c04a10'), 8);
      }
      for (const [x, z] of [[-0.55, 0.28], [0.5, 0.42]]) {
        b.at(tx + x, 0, tz + z);
        b.lathe(0, 0, 0, [[0.17, 0], [0.13, 0.12], [0.19, 0.26], [0.2, 0.3], [0, 0.33]], 14, pick(clothC), 6);
      }
    }

    // rugs hung on the piers, and laid along the lane
    for (let k = 1; k < BAYS; k++) {
      for (const side of [-1, 1]) {
        if (small.next() < 0.3) continue;
        const z0 = bayZ(k) + BAY / 2;
        const w = 0.62;
        const l = small.range(1.5, 1.8);
        rugs.add(w, l, small.next(), pick(RUG_COLOURS), (u, v) => [side * (HALF - 0.34 - 0.015 * Math.sin(u * 7) * v), 3.0 - v * l, z0 + side * (0.5 - u) * w], 6, 4);
      }
    }
    rugs.add(1.5, 2.5, 0.35, RUG_COLOURS[mood === 'blue' ? 1 : 0], (u, v) => {
      const [x, z] = [(u - 0.5) * 1.5, (v - 0.5) * 2.5];
      const a = 0.12;
      return [-0.42 + x * Math.cos(a) - z * Math.sin(a), 0.015 + 0.006 * Math.sin(u * 13 + v * 9), -3.7 + x * Math.sin(a) + z * Math.cos(a)];
    }, 8, 12);
    rugs.add(1.2, 2.1, 0.8, RUG_COLOURS[3], (u, v) => [0.55 + (u - 0.5) * 1.2, 0.014, -10.9 + (v - 0.5) * 2.1], 4, 6);

    // -------------------------------------------------------------- the cat, asleep on the rugs
    {
      const S = place(-1, 1);
      const [bx, , bz] = S.M(-0.76, 0, 0.36);
      const [cx, cz, top] = [0, 0, 0];
      const fur = { pos: [], nor: [], col: [], inf: [] };
      const ginger = lin('#d8853a');
      const dark = lin('#8a4418');
      const cream = lin('#d2b088');
      const tube = (pts, rad, colour, sq = 0.8, seg = 14) => {
        const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
        const n = 34;
        const rows = [];
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const c = curve.getPoint(t);
          const d = curve.getTangent(t);
          const side = new THREE.Vector3(0, 1, 0).cross(d).normalize();
          const up = d.clone().cross(side).normalize();
          rows.push({ c, side, up, r: rad(t), t });
        }
        const vert = (i, j) => {
          const q = rows[i];
          const a = (j / seg) * Math.PI * 2;
          const n1 = q.side.clone().multiplyScalar(Math.cos(a)).addScaledVector(q.up, Math.sin(a) / sq).normalize();
          const p = q.c.clone().addScaledVector(q.side, Math.cos(a) * q.r).addScaledVector(q.up, Math.sin(a) * q.r * sq);
          fur.pos.push(p.x + cx, Math.max(p.y, 0.004) + top, p.z + cz);
          fur.nor.push(n1.x, n1.y, n1.z);
          fur.col.push(...colour(q.t, Math.sin(a)));
          fur.inf.push(6, 0);
        };
        for (let i = 0; i < n; i++) for (let j = 0; j < seg; j++) for (const [e, f] of [[0, 0], [1, 1], [1, 0], [0, 0], [0, 1], [1, 1]]) vert(i + e, j + f);
      };
      const mix = (p, q, t) => p.map((v, i) => lerp(v, q[i], clamp(t, 0, 1)));
      const coat = (t, up) => mix(mix(ginger, dark, up > 0 ? Math.pow(Math.max(0, Math.sin(t * 46)), 3) * 0.75 : 0), cream, -up * 0.8 - 0.2);
      const ring = (r, a, y) => [Math.cos(a) * r, y, Math.sin(a) * r * 0.86];
      // curled round, nose to tail: rump, back, shoulders
      tube([ring(0.1, 2.75, 0.085), ring(0.125, 2.1, 0.1), ring(0.14, 1.2, 0.105), ring(0.145, 0.2, 0.1), ring(0.14, -0.8, 0.095), ring(0.13, -1.6, 0.085), ring(0.12, -2.15, 0.075)],
        (t) => 0.108 * Math.pow(Math.sin(Math.PI * clamp(0.1 + t * 0.84, 0, 1)), 0.42) * (1 - 0.18 * t), coat, 0.95, 18);
      // tail, laid along the outside
      tube([ring(0.15, 2.7, 0.05), ring(0.235, 3.05, 0.035), ring(0.25, 3.7, 0.03), ring(0.235, 4.3, 0.03), ring(0.2, 4.75, 0.034)], (t) => 0.031 * (1 - 0.35 * t) * Math.min(1, (1 - t) * 9 + 0.15), (t, u) => mix(coat(t * 1.3, u), dark, t > 0.86 ? 0.8 : 0), 1, 10);
      // haunch and front paw
      tube([ring(0.12, 2.9, 0.06), ring(0.17, 2.5, 0.075), ring(0.19, 2.0, 0.06), ring(0.2, 1.7, 0.03)], (t) => 0.072 * Math.sin(Math.PI * clamp(0.16 + t * 0.78, 0, 1)), coat, 0.9, 12);
      tube([ring(0.12, -1.9, 0.05), ring(0.09, -2.6, 0.025), ring(0.1, -3.1, 0.02)], () => 0.024, (t) => mix(ginger, cream, t * 1.4), 0.9, 9);
      // head, resting on the paws, ears up, eyes shut
      const H = ring(0.118, -2.62, 0.112);
      const md = [Math.cos(2.95), Math.sin(2.95)]; // the way the muzzle points
      const on = (f, u, l) => [H[0] + md[0] * f - md[1] * l, H[1] + u, H[2] + md[1] * f + md[0] * l];
      tube([on(-0.066, 0.004, 0), on(-0.014, 0.012, 0), on(0.042, -0.006, 0), on(0.078, -0.02, 0)],
        (t) => (t < 0.72 ? 0.064 * Math.pow(Math.sin(Math.PI * clamp(0.06 + t * 0.72, 0, 1)), 0.5) : lerp(0.0565, 0.016, (t - 0.72) / 0.28)), (t, u) => mix(coat(t * 0.7 + 0.1, u), cream, t > 0.74 ? 0.85 : 0), 0.9, 16);
      const face = builder();
      for (const s of [-1, 1]) {
        const e = on(-0.012, 0.046, s * 0.034);
        face.at(cx + e[0], top + e[1], cz + e[2], 0, 0, 0);
        face.lathe(0, 0, 0, [[0.026, -0.012], [0.014, 0.026], [0, 0.056]], 7, ginger, 6);
        face.home();
        const eye = [-1, -0.5, 0, 0.5, 1].map((q) => on(0.05 - 0.012 * Math.abs(q), 0.016 - 0.006 * (1 - q * q), s * (0.03 + q * 0.013)));
        face.rod(eye.map((q) => [q[0] + cx, q[1] + top, q[2] + cz]), 0.0028, lin('#2a120a'), 6, 0, 5);
        const w = on(0.066, -0.016, s * 0.02);
        for (const q of [-1, 0, 1]) {
          const v = on(0.052, -0.012 + q * 0.012, s * 0.105);
          face.rod([[w[0] + cx, w[1] + top, w[2] + cz], [v[0] + cx, v[1] + top, v[2] + cz]], 0.0007, lin('#fff4e0'), 6, 0, 3);
        }
      }
      const nose = on(0.09, -0.012, 0);
      face.at(cx + nose[0], top + nose[1], cz + nose[2]);
      face.lathe(0, 0, 0, [[0, -0.007], [0.008, 0.0], [0.006, 0.006], [0, 0.007]], 8, lin('#c0605a'), 6);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(fur.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(fur.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(fur.col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(fur.inf, 2));
      const cat = new THREE.Mesh(g, mat);
      cat.position.set(bx, 0.57, bz);
      cat.rotation.y = 2.75;
      cat.frustumCulled = false;
      scene.add(cat);
      const faceMesh = new THREE.Mesh(face.geometry(), mat);
      faceMesh.frustumCulled = false;
      cat.add(faceMesh);
      // breathing: the whole of it swells very slightly, from the rug up
      addUpdater((t) => {
        const s = 1 + 0.022 * Math.sin(t * 1.7);
        cat.scale.set(1.45, 1.45 * s, 1.45);
      });
    }

    const solid = new THREE.Mesh(b.geometry(), mat);
    solid.frustumCulled = false;
    scene.add(solid);
    const rugMesh = new THREE.Mesh(rugs.geometry(), rugMaterial(atmo, shared));
    rugMesh.frustumCulled = false;
    scene.add(rugMesh);

    // -------------------------------------------------------------- the floor
    {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      const floor = new Reflector(new THREE.PlaneGeometry(9.2, 44), {
        shader: FloorShader,
        textureWidth: Math.max(200, Math.floor(size.x * 0.4)),
        textureHeight: Math.max(200, Math.floor(size.y * 0.4)),
        color: 0x000000,
        clipBias: 0.003,
      });
      for (const src of [atmo.uniforms, shared]) for (const key in src) floor.material.uniforms[key] = src[key];
      floor.rotation.x = -Math.PI / 2;
      floor.position.z = END - 0.3 + 22;
      scene.add(floor);
    }

    // -------------------------------------------------------------- the shaft of daylight, and dust in it
    {
      const L = (APEX - 0.3) / dayDir.y;
      const g = new THREE.CylinderGeometry(hole.w * 1.02, hole.w * 1.12, L, 40, 1, true);
      const m = new THREE.ShaderMaterial({
        name: 'Shaft',
        uniforms: { ...atmo.uniforms, uCol: { value: v3(lin(P.day[0], P.day[1] * P.shaft * 0.3)) } },
        vertexShader: /* glsl */ `
          varying vec3 vN;
          varying vec3 vP;
          varying float vY;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vP = w.xyz;
            vN = mat3(modelMatrix) * normal;
            vY = uv.y;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: NOISE_GLSL + /* glsl */ `
          uniform vec3 uCol;
          uniform float uTime;
          varying vec3 vN;
          varying vec3 vP;
          varying float vY;
          void main() {
            vec3 V = cameraPosition - vP;
            V /= max(length(V), 1e-3);
            vec3 N = vN / max(length(vN), 1e-3);
            float thick = abs(dot(N, V));
            float n = 0.55 + 0.9 * dsNoise3(vP * vec3(1.6, 0.9, 1.6) + vec3(uTime * 0.05, -uTime * 0.07, 0.0)) * dsNoise3(vP * 4.0 - uTime * 0.06);
            gl_FragColor = vec4(uCol * thick * thick * n * (0.35 + 0.65 * vY) * smoothstep(0.0, 0.08, vY), 1.0);
          }`,
        transparent: true, depthWrite: false, side: THREE.FrontSide, blending: THREE.AdditiveBlending,
      });
      const shaft = new THREE.Mesh(g, m);
      const mid = new THREE.Vector3(hole.x, APEX - 0.25, hole.z).addScaledVector(dayDir, -L / 2);
      shaft.position.copy(mid);
      shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dayDir);
      shaft.renderOrder = 5;
      scene.add(shaft);
      const dust = createParticles({ rng: small, count: COARSE ? 200 : 420, box: [9, 5, 13], color: [mood === 'night' ? '#ffb070' : P.day[0], 0.5], size: 0.014, velocity: [0.02, 0.015, -0.03], sway: 0.25, opacity: 0.55, twinkle: 0.6 });
      scene.add(dust.object);
      addUpdater(dust.update);
    }

    const ph = rng.range(0, 6);
    return {
      post: { exposure: P.exposure, bloom: [0.4, 0.5, 1.0], vignette: 0.38, grade: P.grade },
      cameraAt(t, pos, target) {
        const wide = clamp((camera.aspect - 0.5) / 1.2, 0, 1);
        const s = Math.sin(t * 0.05 + ph);
        pos.set(s * lerp(0.2, 0.42, wide) + lerp(-0.15, 0, wide), 1.62 + 0.07 * Math.sin(t * 0.07), 0.75 - 0.7 * (0.5 - 0.5 * Math.cos(t * 0.04)));
        target.set(s * -0.25 + lerp(-0.12, 0, wide), lerp(2.0, 1.98, wide) + 0.05 * Math.sin(t * 0.045 + 1), -9);
      },
    };
  },
};
