import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { createOcean } from '../ocean.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, lerp, lin, smoothstep, sunDirection } from '../util.js';

// Morning on the flat roofs of an old hill town: sheets and shirts flapping on lines between poles,
// water tanks, chimneys and pots of herbs, roofs stepping down to a far blue sea. The town is one
// mesh with a sun shadow map drawn once; the laundry moves in its vertex shader and throws its own
// small shadow map near us every frame, so the sheets' shadows flap on the roof too.
const MOODS = {
  morning: {
    zenith: '#2f6cc0', horizon: '#cfe2f0', ground: '#4a4a48', skyCurve: 0.62, sunEl: 17, sunAz: [34, 52],
    sun: '#ffe2b8', sunK: 2.6, sky: ['#86a8de', 0.5], bounce: ['#ffe0c0', 0.2], glow: [0.45, 14, 55, 0.7], horizonGlow: 0.25,
    clouds: { cover: 0.28, lit: ['#ffffff', 1.05], shade: '#9aa8c4', opacity: 0.7 }, haze: ['#d8e4f0', 0.35], fog: 0.0018,
    deep: '#06305a', scatter: '#1d7a96', glitter: 0.7, wind: 1.0, exposure: 0.72, rays: 0.14,
    grade: { contrast: 1.08, saturation: 1.1, lift: '#08101e', gain: '#fffaf0' },
  },
  noon: {
    zenith: '#2a68c0', horizon: '#dce8ee', ground: '#5a5450', skyCurve: 0.75, sunEl: 64, sunAz: [10, 30],
    sun: '#fff6e6', sunK: 2.45, sky: ['#9ab8e0', 0.5], bounce: ['#fff0da', 0.3], glow: [0.3, 10, 45, 0.6], horizonGlow: 0.1,
    clouds: { cover: 0.2, lit: ['#ffffff', 1.0], shade: '#c0c8d4', opacity: 0.6 }, haze: ['#f4ecdc', 0.45], fog: 0.0026,
    deep: '#0a3a62', scatter: '#2a8aa0', glitter: 0.45, wind: 0.55, exposure: 0.57, rays: 0,
    grade: { contrast: 1.07, saturation: 1.06, lift: '#100e0c', gain: '#fffaf0' },
  },
  evening: {
    zenith: '#344e9a', horizon: '#ffb37a', ground: '#3a3038', skyCurve: 0.5, sunEl: 6.5, sunAz: [26, 40],
    sun: '#ffa45e', sunK: 2.4, sky: ['#7a86c8', 0.46], bounce: ['#ffb888', 0.18], glow: [0.6, 12, 60, 0.85], horizonGlow: 0.55,
    clouds: { cover: 0.36, lit: ['#ffb08a', 1.05], shade: '#6a5a84', opacity: 0.8 }, haze: ['#ffb898', 0.3], fog: 0.0022,
    deep: '#08203e', scatter: '#245a7a', glitter: 0.8, wind: 0.8, exposure: 0.82, rays: 0.2,
    grade: { contrast: 1.1, saturation: 1.12, lift: '#100a24', gain: '#fff2e6' },
  },
  windy: {
    zenith: '#4a5668', horizon: '#a8b2b8', ground: '#3a3c40', skyCurve: 0.7, sunEl: 24, sunAz: [40, 60],
    sun: '#e8ecf0', sunK: 0.55, sky: ['#a8b4c4', 0.85], bounce: ['#c8ccd0', 0.12], glow: [0.15, 6, 0, 0.6], horizonGlow: 0.05,
    clouds: { cover: 0.55, lit: ['#b8bec8', 0.95], shade: '#3e4450', opacity: 0.7, scale: 0.6 }, haze: ['#9aa4ac', 0.5], fog: 0.0034,
    deep: '#152a36', scatter: '#2a5a60', glitter: 0.12, wind: 1.5, exposure: 0.84, rays: 0, rain: 1,
    grade: { contrast: 1.14, saturation: 0.92, lift: '#0a0e14', gain: '#f4f8fa' },
  },
};

const K = { wall: 0, roof: 1, tile: 2, metal: 3, leaf: 4, glass: 5, paint: 6, pave: 7, far: 8 };
const ROOF = 44; // our roof, metres above the sea
const EYE = ROOF + 1.62;

// The hill: steep below us, easing off towards the harbour 300 m ahead.
const groundAt = (z) => 30 - 30 * Math.pow(clamp(-z / 300, 0, 1.25), 0.85);
const GROUND_GLSL = /* glsl */ `float groundAt(float z) { return 30.0 - 30.0 * pow(clamp(-z / 300.0, 0.0, 1.25), 0.85); }`;

const SHADOW_GLSL = /* glsl */ `
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform float uShadowTexel;
  uniform sampler2D uClothMap;
  uniform mat4 uClothMatrix;
  uniform float uClothTexel;
  float shadowTap(sampler2D map, mat4 mtx, float texel, vec3 P, float bias, float spread) {
    vec4 s = mtx * vec4(P, 1.0);
    vec3 q = s.xyz * 0.5 + 0.5;
    if (q.x <= 0.002 || q.x >= 0.998 || q.y <= 0.002 || q.y >= 0.998 || q.z >= 1.0) return 1.0;
    float a = dsHash12(gl_FragCoord.xy) * 6.2832;
    mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
    float lit = 0.0;
    for (int i = 0; i < TAPS; i++) {
      float fi = float(i) + 0.5;
      float th = fi * 2.39996;
      vec2 o = r * vec2(cos(th), sin(th)) * sqrt(fi / float(TAPS)) * texel * spread;
      lit += step(q.z - bias, texture2D(map, q.xy + o).r);
    }
    return lit / float(TAPS);
  }
  float sunShadow(vec3 P, vec3 N) {
    vec3 p = P + N * 0.08 + uSunDir * 0.05;
    return shadowTap(uShadowMap, uShadowMatrix, uShadowTexel, p, 0.0003, 1.8) * shadowTap(uClothMap, uClothMatrix, uClothTexel, p, 0.0015, 2.5);
  }
`;

function townMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'WashingTown',
    defines: { TAPS: 4 },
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
      GROUND_GLSL +
      SHADOW_GLSL +
      /* glsl */ `
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uBounce;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      flat varying vec2 vInfo;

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
          float near = 1.0 - smoothstep(25.0, 120.0, dist);
          float gloss = 0.0;
          float through = 0.0;
          float u = abs(N.x) > abs(N.z) ? vWorld.z : vWorld.x;
          if (k < 0.5) {
            // old lime plaster: patches where it was mended, grime running down from every sill
            float n = dsNoise3(vWorld * vec3(0.6, 0.35, 0.6));
            float mend = smoothstep(0.55, 0.62, dsNoise(vec2(u * 0.45, vWorld.y * 0.5) + 7.0));
            float run = dsNoise(vec2(u * 3.1, vWorld.y * 0.18)) * smoothstep(0.3, 1.0, fract(vWorld.y / 3.05 + 0.15));
            alb *= 0.86 + 0.18 * n;
            alb = mix(alb, alb * vec3(1.06, 1.03, 0.98), mend * 0.6);
            alb *= 1.0 - 0.14 * run * near;
            if (near > 0.0) {
              float grit = dsNoise(vec2(u, vWorld.y) * 21.0);
              alb *= mix(1.0, 0.92 + 0.12 * grit, near);
            }
          } else if (k < 1.5) {
            // flat roof: worn screed with tar seams, damp stains and grit
            vec2 q = vWorld.xz;
            float seam = 1.0 - smoothstep(0.015, 0.05, abs(fract(q.x / 1.6) - 0.5) * 1.6);
            float seam2 = 1.0 - smoothstep(0.015, 0.05, abs(fract(q.y / 1.6 + 0.3) - 0.5) * 1.6);
            float stain = smoothstep(0.45, 0.8, dsNoise(q * 0.35 + 3.0) * 0.7 + dsNoise(q * 1.3) * 0.3);
            alb *= 0.88 + 0.2 * dsNoise(q * 2.3);
            alb *= 1.0 - 0.22 * stain;
            alb *= 1.0 - 0.12 * max(seam, seam2) * near;
            alb *= 1.0 - 0.18 * smoothstep(0.62, 0.66, dsNoise(q * 0.22 + 11.0));
            if (near > 0.0) alb *= mix(1.0, 0.9 + 0.14 * dsNoise(q * 30.0), near);
          } else if (k < 2.5) {
            // terracotta: rows of rounded tiles running down the slope
            vec2 q = vec2(u, vWorld.y * 2.2);
            float row = fract(q.x / 0.24);
            float bump = sin(row * 3.14159);
            float course = fract(q.y / 0.85 + dsHash12(vec2(floor(q.x / 0.24), 1.0)) * 0.2);
            alb *= 0.6 + 0.45 * bump;
            alb *= 0.85 + 0.25 * smoothstep(0.0, 0.25, course);
            alb *= mix(vec3(1.0), vec3(0.82, 0.86, 0.78), smoothstep(0.55, 0.85, dsNoise(vWorld.xz * 0.6)));
            alb *= 0.85 + 0.3 * dsHash12(floor(vec2(q.x / 0.24, q.y / 0.85)));
            gloss = 0.2;
          } else if (k < 3.5) {
            alb *= 0.8 + 0.3 * dsNoise(vec2(u * 2.0, vWorld.y * 6.0));
            gloss = 1.0;
          } else if (k < 4.5) {
            through = 1.0;
          } else if (k < 5.5) {
            gloss = 2.0;
          } else if (k < 6.5) {
            alb *= 0.8 + 0.25 * dsNoise(vec2(u * 12.0, vWorld.y * 1.5));
          } else if (k < 7.5) {
            // the street and harbour stones
            vec2 q = vWorld.xz * 1.4;
            alb *= 0.8 + 0.3 * dsHash12(floor(q + floor(q.y) * 0.5));
          } else {
            // far houses: rows of windows and shutters drawn on the plaster
            float fl = vWorld.y - groundAt(vWorld.z);
            float fy = fract(fl / 3.05);
            float cu = u / 2.4 + 0.5;
            float fx = fract(cu);
            vec2 cell = vec2(floor(cu), floor(fl / 3.05));
            float h = dsHash12(cell + floor(vWorld.z * 0.37) * 7.13);
            float w = step(0.34, fy) * step(fy, 0.8) * step(0.32, fx) * step(fx, 0.68) * step(0.2, h) * step(1.0, fl);
            float sh = step(0.21, fx) * step(fx, 0.79) * step(0.34, fy) * step(fy, 0.8) * step(0.2, h) * step(1.0, fl) * step(0.45, h);
            vec3 shut = mix(vec3(0.07, 0.17, 0.12), vec3(0.2, 0.09, 0.04), step(0.75, h));
            alb *= 0.88 + 0.2 * dsNoise(vWorld.xy * 0.3);
            alb = mix(alb, shut, sh * (1.0 - w) * 0.85);
            alb = mix(alb, h > 0.7 ? shut : vec3(0.035, 0.035, 0.04), w * 0.9);
          }
          float nl = dot(N, uSunDir);
          float shade = nl > 0.0 || through > 0.0 ? sunShadow(vWorld, N) : 0.0;
          // leaves catch light through the gaps the coarse town shadow map cannot see
          shade = mix(shade, 0.4 + 0.6 * shade, through);
          float dif = mix(max(nl, 0.0), 0.3 + 0.6 * abs(nl), through);
          // the streets between the houses are deep and narrow
          float above = vWorld.y - groundAt(vWorld.z);
          float ao = mix(0.45, 1.0, smoothstep(0.0, 7.0, above));
          float up = N.y * 0.5 + 0.5;
          vec3 light = uSunLight * dif * shade + uSkyLight * (0.35 + 0.65 * up) * ao;
          light += uBounce * uSunLight * (0.4 + 0.6 * (1.0 - up)) * ao;
          col = alb * light;
          if (gloss > 0.0) {
            vec3 R = reflect(-V, N);
            float fr = 0.04 + 0.96 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
            vec3 H = uSunDir + V;
            H /= max(length(H), 1e-4);
            float p = gloss > 1.5 ? 400.0 : gloss > 0.5 ? 50.0 : 20.0;
            vec3 env = atmoBase(normalize(vec3(R.x, abs(R.y) + 0.02, R.z)));
            float g = gloss > 1.5 ? 0.85 : gloss > 0.5 ? 0.25 : 0.05;
            col += env * fr * g + uSunLight * shade * pow(max(dot(N, H), 0.0), p) * g * 1.5;
          }
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// The laundry: every piece knows where it hangs on its line and how far down it reaches. The vertex
// shader swings it about the line, ripples it and lifts its hem in the gusts.
const CLOTH_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWind;
  uniform vec2 uWindDir;
  attribute vec4 aQ;     // along the line, hang below it (m), phase, stiffness
  attribute vec3 aStart; // the line's start
  attribute vec4 aLine;  // line direction xz, length, sag
  attribute vec2 aPiece; // where the piece starts on the line, and its width
  vec3 clothPos(float s, float h, out vec3 Nrm) {
    vec3 dir = vec3(aLine.x, 0.0, aLine.y);
    vec3 side = vec3(-aLine.y, 0.0, aLine.x);
    float dw = dot(side.xz, uWindDir);
    side *= dw < 0.0 ? -1.0 : 1.0;
    float L = aLine.z;
    float sc = clamp(s, 0.0, L);
    float sag = -aLine.w * 4.0 * sc * (L - sc) / (L * L);
    vec3 top = aStart + dir * sc + vec3(0.0, sag, 0.0);
    float t = uTime;
    float ph = aQ.z;
    float w = uWind * (0.55 + 0.45 * abs(dw)) * aQ.w;
    float gust = 0.6 + 0.4 * sin(t * 0.37 + ph * 0.3 + s * 0.05) + 0.25 * sin(t * 1.13 + ph);
    float th = w * (0.32 + 0.28 * gust + 0.09 * sin(t * 2.3 + ph * 1.7 + s * 0.9));
    th = min(th, 1.15);
    float hh = h;
    float rip = w * (0.1 * sin(s * 3.3 + hh * 1.8 - t * 4.1 + ph) + 0.045 * sin(s * 7.1 - hh * 2.5 - t * 6.7 + ph * 3.0)) * hh;
    rip += w * 0.04 * sin(hh * 5.0 - t * 5.3 + ph * 2.0) * hh;
    // the middle bellies out between the pegs; hanging folds fall from them
    float lx = clamp((s - aPiece.x) / max(aPiece.y, 0.05), 0.0, 1.0);
    float belly = sin(lx * 3.14159);
    rip += w * belly * hh * (0.1 + 0.07 * gust) * min(aPiece.y, 1.5);
    rip += (0.03 + 0.02 * w) * sin(s * 10.0 + ph * 2.0 + sin(s * 3.0 + ph) * 2.0) * smoothstep(0.0, 0.5, hh) * min(aPiece.y, 1.0);
    vec3 p = top + side * (sin(th) * hh + rip) - vec3(0.0, cos(th) * hh, 0.0);
    // the hem flicks along the line a little too
    p += dir * w * 0.04 * hh * hh * sin(t * 3.1 + ph * 5.0 + s);
    Nrm = side;
    return p;
  }
  vec3 clothAt(out vec3 N) {
    vec3 n0;
    vec3 p = clothPos(aQ.x, aQ.y, n0);
    vec3 pa = clothPos(aQ.x + 0.05, aQ.y, n0);
    vec3 pb = clothPos(aQ.x, aQ.y + 0.05, n0);
    vec3 c = cross(pa - p, pb - p);
    float l = length(c);
    N = l > 1e-7 ? c / l : n0;
    return p;
  }
`;

function clothMaterial(atmo, shared, wind) {
  return new THREE.ShaderMaterial({
    name: 'Laundry',
    defines: { TAPS: 6 },
    uniforms: { ...atmo.uniforms, ...shared, uWind: wind.uWind, uWindDir: wind.uWindDir },
    vertexShader:
      CLOTH_VERT +
      /* glsl */ `
      attribute vec3 color;
      attribute vec2 aPat;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying vec4 vQ;
      varying vec2 vPat;
      void main() {
        vec3 N;
        vec3 p = clothAt(N);
        vWorld = p;
        vN = N;
        vCol = color;
        vQ = aQ;
        vPat = aPat;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SHADOW_GLSL +
      /* glsl */ `
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uBounce;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      varying vec4 vQ;
      varying vec2 vPat;
      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec3 N = vN / max(length(vN), 1e-5);
        if (dot(N, V) < 0.0) N = -N;
        vec3 alb = vCol;
        // stripes, checks or a coloured band, by the piece's own pattern
        float pat = vPat.x;
        if (pat > 0.5 && pat < 1.5) {
          alb = mix(alb, vec3(0.25 + vPat.y * 0.5, 0.35 + vPat.y * 0.2, 0.75 - vPat.y * 0.4), step(0.5, fract(vQ.x / 0.16)) * 0.6);
        } else if (pat > 1.5 && pat < 2.5) {
          float a = step(0.5, fract(vQ.x / 0.1));
          float c = step(0.5, fract(vQ.y / 0.1));
          alb *= 1.0 - 0.3 * (a + c - a * c);
        } else if (pat > 2.5) {
          alb = mix(alb, vec3(0.8, 0.3 + vPat.y * 0.3, 0.3), (1.0 - step(0.06, abs(vQ.y - 0.2))) * 0.8);
        }
        float weave = dsNoise(vQ.xy * 60.0);
        alb *= 0.93 + 0.1 * weave * (1.0 - smoothstep(4.0, 20.0, dist));
        float nl = dot(N, uSunDir);
        float sh = sunShadow(vWorld, N * (nl >= 0.0 ? 1.0 : -1.0));
        float front = max(nl, 0.0);
        float back = max(-nl, 0.0);
        // thin cloth glows with the sun behind it, and glows most looking towards the sun
        vec3 glowCol = sqrt(max(alb, 0.0)) * alb * 1.6;
        float fwd = pow(max(dot(-V, uSunDir), 0.0), 6.0);
        vec3 light = uSunLight * sh * (front * 0.95 + back * (0.42 + 0.9 * fwd));
        vec3 col = alb * (uSkyLight * (0.55 + 0.25 * N.y + 0.2 * dot(N, uSunDir)) + uBounce * uSunLight * 0.5) + mix(alb, glowCol, back) * light;
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

function clothDepthMaterial(wind) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uWind: wind.uWind, uWindDir: wind.uWindDir },
    vertexShader:
      CLOTH_VERT +
      /* glsl */ `
      void main() {
        vec3 N;
        vec3 p = clothAt(N);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
    side: THREE.DoubleSide,
    colorWrite: false,
  });
}

// Rain hanging under the clouds far out at sea: a squall coming in.
function rainShafts(atmo, centers, colour) {
  const g = new THREE.BufferGeometry();
  const pos = [];
  const q = [];
  for (const [x, z, w, h] of centers) {
    pos.push(x - w, 0, z, x + w, 0, z, x + w, h, z, x - w, 0, z, x + w, h, z, x - w, h, z);
    for (let i = 0; i < 6; i++) q.push(x, w, h);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aC', new THREE.Float32BufferAttribute(q, 3));
  const m = new THREE.ShaderMaterial({
    name: 'Squall',
    uniforms: { ...atmo.uniforms, uCol: { value: new THREE.Color(...colour) } },
    vertexShader: /* glsl */ `
      attribute vec3 aC;
      varying vec2 vUv;
      varying vec3 vViewPos;
      void main() {
        vUv = vec2((position.x - aC.x) / aC.y, position.y / aC.z);
        vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uCol;
      varying vec2 vUv;
      varying vec3 vViewPos;
      void main() {
        float x = vUv.x;
        float streak = dsNoise(vec2(x * 7.0 + vUv.y * 1.2 - uTime * 0.02, 0.5)) * 0.6 + 0.4 * dsNoise(vec2(x * 23.0 + vUv.y * 2.0, 3.0));
        float a = (1.0 - x * x) * (1.0 - smoothstep(0.55, 1.0, vUv.y)) * streak * 0.55;
        gl_FragColor = vec4(atmoFog(uCol, vViewPos), clamp(a, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  return mesh;
}

// A low, heavy deck of rain cloud for the windy day: lumpy grey bellies with darker bases and a few
// paler gaps, drawn on a dome that follows the camera.
function cloudDeck(atmo, dark, pale) {
  const g = new THREE.SphereGeometry(5000, 64, 20, 0, Math.PI * 2, 0, Math.PI / 2);
  const m = new THREE.ShaderMaterial({
    name: 'CloudDeck',
    uniforms: { ...atmo.uniforms, uDark: { value: new THREE.Color(...dark) }, uPale: { value: new THREE.Color(...pale) } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uDark;
      uniform vec3 uPale;
      varying vec3 vDir;
      float lumps(vec2 p) {
        float v = 0.0;
        float a = 0.55;
        for (int i = 0; i < 3; i++) {
          float n = dsNoise(p);
          v += a * (1.0 - abs(n * 2.0 - 1.0));
          p = mat2(1.7, 1.1, -1.1, 1.7) * p + 3.1;
          a *= 0.5;
        }
        return v;
      }
      void main() {
        vec3 rd = vDir / max(length(vDir), 1e-3);
        if (rd.y <= 0.0) discard;
        vec2 uv = rd.xz / (rd.y + 0.2) * 0.62 + vec2(uTime * 0.007, uTime * 0.0025);
        float big = dsFbm(uv * 0.55 + 7.0);
        float d = lumps(uv * 1.8) * 0.75 + big * 0.6;
        float cover = smoothstep(0.42, 0.78, d);
        // lit from above: a step towards the light reads the cloud's top, its belly stays dark
        vec2 toSun = normalize(uSunDir.xz + vec2(1e-4)) * 0.06;
        float d2 = lumps(uv * 1.8 + toSun) * 0.75 + big * 0.6;
        float lit = clamp(0.5 + (d2 - d) * 4.0 + (d - 0.6) * 0.8, 0.0, 1.0);
        vec3 col = mix(uDark, uPale, lit);
        col = mix(col, uPale * 1.1, (1.0 - cover) * 0.6);
        float hz = exp(-rd.y * 7.0);
        col = mix(col, atmoBase(rd), hz * 0.85);
        float a = (0.55 + 0.45 * cover) * smoothstep(0.0, 0.06, rd.y);
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = -5;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'washing-lines',
  title: 'Washing Lines',
  subtitle: 'Sheets drying on the old roofs, high above the sea',
  swatch: ['#f6efe2', '#5f9fd4'],
  seed: 3,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const light = window.matchMedia('(pointer: coarse)').matches;
    // 0 on a wide screen, 1 on a tall phone
    const narrow = 1 - clamp((camera.aspect - 0.6) / 0.9, 0, 1);
    const P = MOODS[rng.pick(['morning', 'noon', 'evening', 'windy'])];
    const S = rng.sign(); // which side the sun stands
    const sunDir = sunDirection(S * rng.range(P.sunAz[0], P.sunAz[1]), P.sunEl);
    const ox = rng.range(0, 400);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: [P.sun, P.rain ? 0.4 : 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { density: P.fog, falloff: 0.012, base: 0, tint: P.haze },
      clouds: { ...P.clouds, scale: (P.clouds.scale ?? 1.2) * rng.range(0.85, 1.15), height: 0.16, wind: P.rain ? [0.012, 0.004] : [0.004, 0.0015] },
    });

    const wind = {
      uWind: { value: P.wind },
      // on a tall screen the wind blows more out to sea, so the sheets beside us swing less across the view
      uWindDir: { value: new THREE.Vector2(S * lerp(0.8, 0.35, narrow), -0.6).normalize() },
    };

    const b = builder();
    const plasters = ['#efe3cc', '#f2dcc0', '#e8cfae', '#f1e8da', '#dfc49c', '#efd2bc', '#e6d8c0', '#d8b894', '#f0c8a0', '#e4dcd0'].map((c) => lin(c));
    const shutters = ['#3e6a5a', '#5a7f6c', '#7a4a30', '#46607e', '#8c6a3a', '#6a8a8a'].map((c) => lin(c));
    const roofCols = ['#b8ada0', '#c2b6a2', '#a89e94', '#cbbfae', '#9a9088'].map((c) => lin(c));
    const tileCols = ['#b8603a', '#a85434', '#c47048', '#9a4c30'].map((c) => lin(c));
    const glass = [0.03, 0.035, 0.045];
    const iron = lin('#2c2a28');
    const greens = ['#3d6a2e', '#4f7a34', '#2e5a2a', '#5a8040'].map((c) => lin(c));
    const flowers = ['#e0303a', '#f05a7a', '#f0f0e8', '#f0a030', '#c03070'].map((c) => lin(c));

    // little leafy clumps: dozens of small pointed leaves facing out from a centre, all of one green,
    // and on flowering plants a few round heads of blossom on top
    const bush = (cx, cy, cz, r, n, flower = 0, size = 0.07, squash = 0.8, fine = 1) => {
      n = Math.round(n * fine * fine * 1.3);
      size /= fine;
      if (light) {
        n = Math.ceil(n * 0.5);
        size *= 1.35;
      }
      const fc = rng.pick(flowers);
      const green = rng.pick(greens);
      const leaf = (p, nrm, s, c, petal) => {
        // a frame on the leaf's plane, turned at random about its normal
        let tx = [nrm[2], 0, -nrm[0]];
        let l = Math.hypot(...tx);
        if (l < 0.2) {
          tx = [1, 0, 0];
          l = 1;
        }
        tx = tx.map((v) => v / l);
        let ty = [nrm[1] * tx[2] - nrm[2] * tx[1], nrm[2] * tx[0] - nrm[0] * tx[2], nrm[0] * tx[1] - nrm[1] * tx[0]];
        const t = rng.range(0, 6.283);
        const [c0, s0] = [Math.cos(t), Math.sin(t)];
        [tx, ty] = [tx.map((v, o) => v * c0 + ty[o] * s0), tx.map((v, o) => -v * s0 + ty[o] * c0)];
        const at = (i2, j) => [0, 1, 2].map((o) => p[o] + tx[o] * s * i2 + ty[o] * s * j);
        if (petal) b.quad(at(-0.7, 0), at(0, -0.7), at(0.7, 0), at(0, 0.7), c, K.leaf);
        else b.quad(at(-0.42, -0.1), at(0, -0.9), at(0.42, -0.1), at(0, 1.15), c, K.leaf, 0, [c, c.map((v) => v * 0.55), c, c.map((v) => v * 1.15)]);
      };
      const out = (h, a) => {
        const q = Math.sqrt(Math.max(0, 1 - h * h));
        return [Math.cos(a) * q, h, Math.sin(a) * q];
      };
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, 6.283);
        const h = rng.range(-0.35, 1);
        const d = out(h, a);
        const R = r * (0.65 + 0.4 * rng.next());
        const p = [cx + d[0] * R, cy + d[1] * R * squash, cz + d[2] * R];
        const nrm = [d[0] * 0.7, 0.5 + d[1] * 0.5, d[2] * 0.7];
        const nl = Math.hypot(...nrm);
        const c = green.map((v) => v * rng.range(0.82, 1.12) * (0.6 + 0.4 * (h * 0.5 + 0.5)));
        leaf(p, nrm.map((v) => v / nl), size * rng.range(0.75, 1.25), c, false);
      }
      if (flower > 0) {
        const heads = Math.round(2 + flower * 9 * Math.min(1.5, r / 0.25));
        for (let k = 0; k < heads; k++) {
          const a = rng.range(0, 6.283);
          const h = rng.range(0.15, 0.95);
          const d = out(h, a);
          const R = r * 1.02;
          const hc = [cx + d[0] * R, cy + d[1] * R * squash + size * 0.5, cz + d[2] * R];
          const m = Math.round(9 * Math.min(fine, 2.2)) + 3;
          const hr = size * 1.3;
          for (let i = 0; i < m; i++) {
            const dd = out(rng.range(0, 1), rng.range(0, 6.283));
            const p = [hc[0] + dd[0] * hr, hc[1] + dd[1] * hr * 0.7, hc[2] + dd[2] * hr];
            leaf(p, dd, size * rng.range(0.5, 0.75), fc.map((v) => v * rng.range(0.8, 1.1)), true);
          }
        }
      }
    };
    const pot = (x, y, z, r, plant = true, fine = 1) => {
      b.lathe(x, y, z, [[r * 0.7, 0], [r, r * 1.3], [r * 1.12, r * 1.35], [r * 1.1, r * 1.5], [r * 0.001, r * 1.4]], 9, lin(rng.pick(['#b8643c', '#c07850', '#a85a3a', '#d8d0c0'])), K.wall);
      if (plant) bush(x, y + r * 1.6, z, r * rng.range(1.1, 1.8), Math.round(40 + r * 120), rng.next() < 0.5 ? 0.45 : 0, 0.05 + r * 0.12, 0.9, fine);
    };
    const tank = (x, y, z, r, h, kind) => {
      // on four legs: a galvanised cistern, a plastic one, or a drum lying on a cradle
      for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.box(x + dx * r * 0.6, y + 0.3, z + dz * r * 0.6, 0.08, 0.6, 0.08, iron, K.metal);
      if (kind === 0) {
        b.lathe(x, y + 0.6, z, [[r, 0], [r, h], [r * 0.9, h + 0.1], [0.001, h + 0.15]], 16, lin(rng.pick(['#9aa0a2', '#8a8e90', '#a8a49a'])), K.metal);
        b.box(x, y + 0.6 + h + 0.18, z, 0.3, 0.08, 0.3, iron, K.metal);
      } else if (kind === 1) {
        b.lathe(x, y + 0.6, z, [[r * 0.9, 0], [r, 0.1], [r, h], [r * 0.95, h + 0.08], [0.001, h + 0.2]], 14, lin(rng.pick(['#3a6aa8', '#4a7ab8', '#e8e4d8', '#2a5a90'])), K.paint);
      } else {
        b.at(x, y + 0.6 + r, z, rng.range(0, 3), 0, Math.PI / 2);
        b.lathe(0, -h / 2, 0, [[0.001, 0], [r, 0.02], [r, h - 0.02], [0.001, h]], 14, lin(rng.pick(['#8a5a3a', '#9a8a7a', '#7a6050'])), K.metal);
        b.home();
      }
    };
    const chimney = (x, y, z, s) => {
      const c = rng.pick(plasters);
      b.box(x, y + 0.7 * s, z, 0.55 * s, 1.4 * s, 0.55 * s, c, K.wall);
      b.box(x, y + 1.45 * s, z, 0.75 * s, 0.1 * s, 0.75 * s, c, K.wall);
      b.box(x, y + 1.62 * s, z, 0.32 * s, 0.24 * s, 0.32 * s, lin('#8a5a40'), K.wall);
      b.box(x, y + 1.78 * s, z, 0.5 * s, 0.06 * s, 0.5 * s, lin('#7a4a34'), K.wall);
    };
    const aerial = (x, y, z) => {
      const h = rng.range(2.2, 3.6);
      b.rod([[x, y, z], [x, y + h, z]], 0.025, iron, K.metal, 0, 4);
      const a = rng.range(0, 3.14);
      const [c, s] = [Math.cos(a), Math.sin(a)];
      for (let k = 0; k < 2; k++) {
        const yy = y + h - k * 0.55;
        const L = 1.3 - k * 0.3;
        b.rod([[x - c * L * 0.5, yy, z - s * L * 0.5], [x + c * L * 0.5, yy, z + s * L * 0.5]], 0.012, iron, K.metal, 0, 3);
        for (let e = 0; e < 5; e++) {
          const f = (e / 4 - 0.5) * L;
          const w = 0.35 - e * 0.035;
          b.rod([[x + c * f + s * w, yy, z + s * f - c * w], [x + c * f - s * w, yy, z + s * f + c * w]], 0.008, iron, K.metal, 0, 3);
        }
      }
      for (let e = 0; e < 3; e++) {
        const g = e * 2.1 + a;
        b.rod([[x, y + h * 0.7, z], [x + Math.cos(g) * 1.4, y, z + Math.sin(g) * 1.4]], 0.005, iron, K.metal, 0, 3);
      }
    };
    const win = (cx, y, cz, nx, nz, w, h, trim, open, simple = false) => {
      // on a wall facing (nx, nz)
      const tx = -nz;
      const tz = nx;
      const o = 0.04;
      const pt = (s, yy, d = o) => [cx + tx * s + nx * d, yy, cz + tz * s + nz * d];
      if (simple) {
        const ww = open ? w * 2 : w;
        if (open) b.quad(pt(-ww / 2, y, 0.03), pt(ww / 2, y, 0.03), pt(ww / 2, y + h, 0.03), pt(-ww / 2, y + h, 0.03), trim, K.paint);
        b.quad(pt(-w / 2, y), pt(w / 2, y), pt(w / 2, y + h), pt(-w / 2, y + h), open ? glass : trim, open ? K.glass : K.paint);
        return;
      }
      b.quad(pt(-w / 2, y), pt(w / 2, y), pt(w / 2, y + h), pt(-w / 2, y + h), glass, K.glass);
      b.box(cx + nx * 0.12, y - 0.05, cz + nz * 0.12, Math.abs(tx) * (w + 0.3) + Math.abs(nx) * 0.25, 0.08, Math.abs(tz) * (w + 0.3) + Math.abs(nz) * 0.25, lin('#e8e0d0'), K.wall);
      if (open) {
        for (const s of [-1, 1]) {
          const c = s * (w * 0.5 + w * 0.26);
          b.quad(pt(c - w * 0.25, y, 0.07), pt(c + w * 0.25, y, 0.07), pt(c + w * 0.25, y + h, 0.07), pt(c - w * 0.25, y + h, 0.07), trim, K.paint);
        }
      } else b.quad(pt(-w / 2, y, 0.06), pt(w / 2, y, 0.06), pt(w / 2, y + h, 0.06), pt(-w / 2, y + h, 0.06), trim, K.paint);
    };

    // a town pigeon standing on a ledge, looking along ry
    const pigeon = (x, y, z, ry, sc = 1) => {
      const grey = lin(rng.pick(['#9a9ca6', '#a8aab4', '#8c8e98', '#b4b4bc', '#7e7a80', '#c8c4c0']));
      const dark = grey.map((v) => v * 0.45);
      b.at(x, y + 0.11 * sc, z, ry, Math.PI / 2 - 0.32, 0);
      b.lathe(0, 0, 0, [[0.001, -0.17 * sc], [0.035 * sc, -0.12 * sc], [0.075 * sc, -0.04 * sc], [0.088 * sc, 0.04 * sc], [0.072 * sc, 0.11 * sc], [0.001, 0.15 * sc]], 9, grey, K.paint);
      b.at(x, y, z, ry, 0, 0);
      // the tail, a fan of darker feathers with a black band, then the neck sheen, the head and beak
      const tq = (y0, z0, y1, z1, w0, w1, c) => {
        b.quad([-w0 * sc, y0 * sc, z0 * sc], [w0 * sc, y0 * sc, z0 * sc], [w1 * sc, y1 * sc, z1 * sc], [-w1 * sc, y1 * sc, z1 * sc], c, K.paint);
        b.quad([w0 * sc, y0 * sc, z0 * sc], [-w0 * sc, y0 * sc, z0 * sc], [-w1 * sc, y1 * sc, z1 * sc], [w1 * sc, y1 * sc, z1 * sc], c, K.paint);
      };
      tq(0.1, -0.13, 0.07, -0.25, 0.03, 0.05, grey.map((v) => v * 0.78));
      tq(0.07, -0.25, 0.064, -0.28, 0.05, 0.052, dark);
      // the folded wings: a paler band over each side of the back
      tq(0.196, 0.04, 0.15, -0.14, 0.06, 0.045, grey.map((v) => v * 1.12));
      b.lathe(0, 0.15 * sc, 0.08 * sc, [[0.05 * sc, 0], [0.042 * sc, 0.05 * sc], [0.034 * sc, 0.08 * sc]], 8, lin(rng.pick(['#5a7470', '#6a5a78', '#5a6a6a'])), K.metal);
      b.lathe(0, 0.22 * sc, 0.1 * sc, [[0.001, 0], [0.032 * sc, 0.012 * sc], [0.04 * sc, 0.04 * sc], [0.03 * sc, 0.07 * sc], [0.001, 0.078 * sc]], 8, grey.map((v) => v * 0.85), K.paint);
      b.box(0, 0.255 * sc, 0.15 * sc, 0.012 * sc, 0.012 * sc, 0.045 * sc, lin('#3a3434'), K.paint);
      b.box(0, 0.262 * sc, 0.128 * sc, 0.022 * sc, 0.01 * sc, 0.015 * sc, lin('#e8e4e0'), K.paint);
      for (const sd of [-1, 1]) {
        b.box(sd * 0.032 * sc, 0.045 * sc, 0.02 * sc, 0.012 * sc, 0.09 * sc, 0.012 * sc, lin('#c86a6a'), K.paint);
        b.box(sd * 0.031 * sc, 0.258 * sc, 0.13 * sc, 0.008 * sc, 0.012 * sc, 0.012 * sc, lin('#e89040'), K.paint);
      }
      b.home();
    };

    // --- laundry: collected here and built into its own mesh -----------------------------------
    const cloth = { pos: [], col: [], q: [], start: [], line: [], pat: [], piece: [], index: [] };
    const sheetCols = ['#fbfaf6', '#f6f2ea', '#eef2f6', '#f8f4e4', '#dfe8f2', '#f4dede', '#e8f0e0', '#f6ecd4', '#d8e6f0'].map((c) => lin(c));
    const brights = ['#e84a3a', '#f0b030', '#3a7ac8', '#e8789a', '#5ab090', '#f4d040', '#7a5ab0', '#40a8c8', '#f08050', '#2a4a7a'].map((c) => lin(c));
    const piece = (A, dir, L, sag, s0, w, h, colour, pat, nu, nv, stiff = 1, sleeves = 0) => {
      const ph = rng.range(0, 40);
      const parts = [[s0, 0, w, h, nu, nv]];
      if (sleeves) {
        // shirts hang by the hem; the sleeves dangle below the shoulders
        parts.push([s0 - 0.02, h, w * 0.26, sleeves, 2, 3], [s0 + w * 0.76 + 0.02, h, w * 0.26, sleeves, 2, 3]);
      }
      for (const [a0, h0, pw, ph2, mu, mv] of parts) {
        const base = cloth.pos.length / 3;
        for (let j = 0; j <= mv; j++) {
          for (let i = 0; i <= mu; i++) {
            const s = a0 + (i / mu) * pw;
            const hh = h0 + (j / mv) * ph2;
            cloth.pos.push(A[0] + dir[0] * s, A[1] - hh, A[2] + dir[1] * s);
            cloth.q.push(s, hh, ph, stiff);
            cloth.start.push(...A);
            cloth.line.push(dir[0], dir[1], L, sag);
            cloth.col.push(...colour);
            cloth.pat.push(...pat);
            cloth.piece.push(s0, w);
          }
        }
        for (let j = 0; j < mv; j++) {
          for (let i = 0; i < mu; i++) {
            const a = base + j * (mu + 1) + i;
            cloth.index.push(a, a + 1, a + mu + 2, a, a + mu + 2, a + mu + 1);
          }
        }
      }
      // two pegs
      if (pegFine >= 1) {
        for (const s of [s0 + 0.06, s0 + w - 0.06]) {
          const y = A[1] - (sag * 4 * s * (L - s)) / (L * L);
          b.box(A[0] + dir[0] * s, y + 0.02, A[2] + dir[1] * s, 0.025, 0.09, 0.025, rng.pick([lin('#e0d0b0'), lin('#d84a3a'), lin('#3a80c0'), lin('#e8c040')]), K.paint);
        }
      }
    };
    // a line between two poles, hung full of washing. `fine` sets how finely the cloth is cut.
    let pegFine = 1;
    const washLine = (A, B, fine, fill = 0.85, allSheets = false, small = false, o = {}) => {
      pegFine = fine;
      const dx = B[0] - A[0];
      const dz = B[2] - A[2];
      const L = Math.hypot(dx, dz);
      const dir = [dx / L, dz / L];
      const sag = o.sag ?? 0.08 + L * 0.018;
      // a stretch of the line (world x) left bare, to look through
      const gapAt = (s0, s1) => o.gap && Math.max(A[0] + dir[0] * s0, A[0] + dir[0] * s1) > o.gap[0] && Math.min(A[0] + dir[0] * s0, A[0] + dir[0] * s1) < o.gap[1];
      const pts = [];
      for (let i = 0; i <= 12; i++) {
        const s = (i / 12) * L;
        pts.push([A[0] + dir[0] * s, A[1] - (sag * 4 * s * (L - s)) / (L * L), A[2] + dir[1] * s]);
      }
      b.rod(pts, fine > 0.5 ? 0.009 : 0.02, lin('#d8d4cc'), K.paint, 0, 3);
      let s = rng.range(0.1, 0.4);
      const sheetDay = allSheets || rng.next() < 0.3;
      while (s < L - 0.4) {
        if (rng.next() > fill || gapAt(s, s + 0.8)) {
          s += rng.range(0.3, 0.9);
          continue;
        }
        const r = small ? 0.3 + rng.next() * 0.7 : rng.next();
        const nu = Math.max(2, Math.round(fine * 7));
        if (!small && (sheetDay || r < 0.3)) {
          const w = Math.min(rng.range(1.5, 2.3), L - 0.2 - s);
          if (w < 0.8) break;
          const pat = rng.next() < 0.2 ? [1, rng.next()] : rng.next() < 0.12 ? [3, rng.next()] : [0, 0];
          piece(A, dir, L, sag, s, w, rng.range(1.2, 1.9), rng.pick(sheetCols), pat, nu, Math.max(2, Math.round(fine * 6)), rng.range(0.85, 1.05));
          s += w + rng.range(0.05, 0.2);
        } else if (r < 0.55) {
          const w = rng.range(0.55, 0.72);
          piece(A, dir, L, sag, s, w, rng.range(0.6, 0.78), rng.next() < 0.5 ? rng.pick(brights) : rng.pick(sheetCols), rng.next() < 0.25 ? [2, 0] : [0, 0], Math.max(2, Math.round(fine * 3)), Math.max(2, Math.round(fine * 3)), rng.range(1.0, 1.25), fine > 0.4 ? rng.range(0.4, 0.55) : 0);
          s += w + rng.range(0.08, 0.2);
        } else if (r < 0.8) {
          const w = rng.range(0.5, 0.75);
          piece(A, dir, L, sag, s, w, rng.range(0.8, 1.1), rng.pick(brights).map((v) => lerp(v, 0.9, 0.35)), rng.next() < 0.4 ? [1, rng.next()] : [0, 0], Math.max(2, Math.round(fine * 3)), Math.max(2, Math.round(fine * 4)), rng.range(1.0, 1.2));
          s += w + rng.range(0.05, 0.15);
        } else {
          // socks, cloths and small things
          const n = 2 + Math.floor(rng.next() * 3);
          for (let i = 0; i < n && s < L - 0.3; i++) {
            const sock = rng.next() < 0.5;
            const w = sock ? rng.range(0.09, 0.13) : rng.range(0.2, 0.42);
            piece(A, dir, L, sag, s, w, sock ? rng.range(0.3, 0.42) : rng.range(0.22, 0.5), rng.pick([...brights, ...sheetCols]), [0, 0], 1, fine > 0.5 ? 2 : 1, rng.range(1.1, 1.4));
            s += w + rng.range(0.06, 0.14);
          }
        }
      }
    };
    const poles = (A, B, h) => {
      for (const p of [A, B]) b.rod([[p[0], p[1] - h, p[2]], [p[0], p[1] + 0.15, p[2]]], 0.035, iron, K.metal, 0, 5);
    };

    // --- the house we stand on ------------------------------------------------------------------
    // We stand two metres back from the low front parapet, among the washing: lines run out over the
    // street on both sides of us to poles on the next roofs, and one more crosses just above the
    // parapet, so sheets and shirts frame the view of the roofs stepping down to the sea.
    const ourGround = groundAt(0);
    const wallCol = rng.pick(plasters);
    const capCol = lin('#ece6da');
    const camX = S * 0.25;
    const camZ = -8.0;
    // is (x, z) within the view's cone, give or take `deg`?
    const inView = (x, z, deg) => {
      const az = (Math.atan2(x - camX, camZ - z) * 180) / Math.PI;
      return Math.abs(az + S * 9) < deg;
    };
    b.box(0, (ourGround + ROOF) / 2 - 2, -1, 22, ROOF - ourGround + 4, 18, wallCol, K.wall);
    b.box(0, ROOF + 0.01, -1, 21.6, 0.02, 17.6, rng.pick(roofCols), K.roof);
    const para = (x, z, w, d, h = 0.6) => {
      b.box(x, ROOF + h / 2, z, w, h, d, wallCol, K.wall);
      b.box(x, ROOF + h + 0.035, z, w + 0.1, 0.07, d + 0.1, capCol, K.wall);
    };
    para(0, -9.85, 22, 0.3);
    para(-10.85, -1, 0.3, 18, 0.9);
    para(10.85, -1, 0.3, 18, 0.9);
    // pots of geraniums, basil and rosemary along the parapet and a planter of herbs at its foot
    for (let x = -10.4; x < 10.4; ) {
      const near = Math.abs(x - camX) < 4;
      const r = near ? rng.range(0.12, 0.2) : rng.range(0.14, 0.24);
      const under = narrow > 0.5 && Math.abs(x - camX) < 0.95;
      if (!under && rng.next() < (near ? 0.8 : 0.5)) pot(x, ROOF + 0.67, -9.85, r, true, near ? 2.6 : 0.8);
      x += r * 2 + rng.range(0.15, near ? 0.5 : 1.4);
    }
    for (const dx of [S * rng.range(0.45, 0.85), -S * rng.range(1.0, 1.5)]) pigeon(camX + dx, ROOF + 0.705, -9.82, (rng.next() < 0.5 ? 1 : -1) * rng.range(1.3, 1.85), 1.05);
    // a stair hut with its door, our way up, and the chair and table behind us
    const hutX = -S * 6.5;
    b.box(hutX, ROOF + 1.3, 5, 3.4, 2.6, 3.0, wallCol, K.wall);
    b.box(hutX, ROOF + 2.66, 5, 3.7, 0.12, 3.3, lin('#d8d0c0'), K.wall);
    win(hutX, ROOF + 0.02, 3.5, 0, -1, 0.9, 2.0, rng.pick(shutters), false);
    tank(-S * 8.6, ROOF, -7.5, 0.55, 1.3, 1);
    chimney(S * 9, ROOF, 2, 1.2);
    aerial(S * 9, ROOF, 6);
    {
      // a wicker basket of washing still to hang, and a bucket
      const bx = camX + S * 1.1;
      const bz = -8.9;
      b.lathe(bx, ROOF, bz, [[0.26, 0], [0.33, 0.32], [0.35, 0.34], [0.001, 0.3]], 14, lin('#c8a468'), K.paint);
      for (let i = 0; i < 7; i++) {
        const r = rng.range(0.1, 0.18);
        b.lathe(bx + rng.range(-0.14, 0.14), ROOF + 0.27, bz + rng.range(-0.14, 0.14), [[r, 0], [r * 0.9, r * 0.35], [r * 0.5, r * 0.6], [0.001, r * 0.7]], 6, rng.pick([...sheetCols, ...brights]), K.leaf, 0, Math.PI * 2, rng.range(0, 3));
      }
      b.lathe(camX - S * 1.0, ROOF, -9.3, [[0.12, 0], [0.15, 0.28], [0.001, 0.26]], 10, lin('#3a7ab8'), K.paint);
    }

    // Our washing. Lines hang high (2.2 m) so we look out under them.
    const lineY = ROOF + 2.2;
    const lat = lerp(1.9, 1.45, narrow);
    const far0 = -18.5;
    const ours = [
      // out over the street, to poles on the next roofs
      { A: [camX - S * lat, lineY, -9.7], B: [camX - S * (lat + 0.9), lineY, far0], o: { sag: 0.18, small: narrow > 0.5 } },
      { A: [camX + S * (lat + 0.2), lineY - 0.05, -9.7], B: [camX + S * (lat + 2.2), lineY - 0.05, far0 + 1.5], o: { sag: 0.2, small: narrow > 0.5 } },
      { A: [camX - S * (lat + 2.6), lineY - 0.1, -9.7], B: [camX - S * (lat + 5.2), lineY - 0.1, far0 + 0.5], o: { sag: 0.2, fill: 0.7 } },
      // and across, just above the parapet, with the middle left open to look through
      { A: [-10.6, lineY + 0.05, -9.6], B: [10.6, lineY + 0.05, -9.6], o: { sag: 0.14, gap: [camX - 1.15, camX + 1.15], small: true, fill: 0.9 } },
    ];
    for (const { A, B, o } of ours) {
      for (const p of [A, B]) {
        const low = p[2] < -10 ? ROOF - 12 : ROOF;
        b.rod([[p[0], low, p[2]], [p[0], p[1] + 0.15, p[2]]], 0.035, iron, K.metal, 0, 5);
      }
      washLine(A, B, light ? 1.2 : 1.6, o.fill ?? 0.85, false, o.small ?? false, o);
    }

    // --- the town ------------------------------------------------------------------------------
    const churchX = S * rng.range(30, 55);
    const churchZ = -rng.range(150, 190);
    const roofs = []; // flat roofs we might hang more washing on
    const placeHouse = (x0, x1, z0, z1, detail) => {
      const w = x1 - x0;
      const d = z1 - z0;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const gLow = groundAt(z0) - 1;
      const far = -z1;
      let floors = 2 + Math.floor(rng.next() * (detail > 1 ? 2.4 : 3)) + (rng.next() < 0.12 && far > 40 ? 1 : 0);
      if (far < 60) {
        // near us the roofs step down the hill like terraces, each a little below the one behind
        const want = ROOF - 2.9 - 0.34 * (far - 10) + rng.range(-1.3, 1.3);
        floors = clamp(Math.round((want - groundAt(z1) - 0.5) / 3.05), 2, 6);
      }
      let top = groundAt(z1) + floors * 3.05 + rng.range(0.2, 0.9);
      if (top > ROOF - 1.0) top = ROOF - 1.0 - rng.range(0, 0.6);
      const col = rng.pick(plasters);
      const ph0 = rng.range(0.6, 1.1);
      const flat = !(rng.next() < (detail < 2 ? 0.3 : far > 22 ? 0.22 : inView(cx, cz, 14) ? 0.45 : 0));
      const wallTop = flat && detail > 0 ? top + ph0 : top;
      {
        // the walls, and the roof's top face unless a parapet rings it
        const q = (a, b2, c, e) => b.quad(a, b2, c, e, col, detail === 0 ? K.far : K.wall);
        q([x0, gLow, z1], [x1, gLow, z1], [x1, wallTop, z1], [x0, wallTop, z1]);
        q([x1, gLow, z0], [x0, gLow, z0], [x0, wallTop, z0], [x1, wallTop, z0]);
        q([x1, gLow, z1], [x1, gLow, z0], [x1, wallTop, z0], [x1, wallTop, z1]);
        q([x0, gLow, z0], [x0, gLow, z1], [x0, wallTop, z1], [x0, wallTop, z0]);
      }
      const trim = rng.pick(shutters);
      if (detail > 0) {
        const nWin = Math.max(1, Math.floor(w / 2.6));
        for (let f = 0; f < floors; f++) {
          const y = groundAt(z1) + f * 3.05 + 1.0;
          for (let i = 0; i < nWin; i++) {
            if (rng.next() < 0.18) continue;
            const x = x0 + ((i + 0.5) / nWin) * w;
            win(x, y, z1, 0, 1, rng.range(0.8, 1.0), rng.range(1.3, 1.6), trim, rng.next() < 0.6, detail < 2 || -z1 > 45);
            if (detail > 1 && f > 0 && rng.next() < 0.18) {
              // a little balcony with flowers
              b.box(x, y - 0.1, z1 + 0.45, 1.5, 0.1, 0.9, lin('#d8d0c4'), K.wall);
              for (let k = 0; k < 7; k++) b.box(x - 0.7 + k * 0.233, y + 0.35, z1 + 0.88, 0.025, 0.85, 0.025, iron, K.metal);
              b.box(x, y + 0.8, z1 + 0.88, 1.5, 0.04, 0.04, iron, K.metal);
              bush(x + rng.range(-0.4, 0.4), y + 0.25, z1 + 0.6, 0.3, 50, 0.6, 0.06);
            }
          }
        }
        if (detail > 1) {
          for (const s of [-1, 1]) {
            const xx = s < 0 ? x0 : x1;
            for (let f = 1; f < floors; f++) if (rng.next() < 0.4) win(xx, groundAt(z1) + f * 3.05 + 1.0, cz + rng.range(-d * 0.25, d * 0.25), s, 0, 0.8, 1.3, trim, rng.next() < 0.5, true);
          }
        }
      }
      if (!flat) {
        // a pitched roof of old tiles
        const rise = Math.min(Math.min(w, d) * 0.28, far < 30 ? Math.max(0.8, ROOF - 1.4 - top) : 99);
        const tc = rng.pick(tileCols);
        const eave = 0.25;
        if (w > d) {
          b.quad([x0 - eave, top, z1 + eave], [x1 + eave, top, z1 + eave], [x1 + eave, top + rise, cz], [x0 - eave, top + rise, cz], tc, K.tile);
          b.quad([x1 + eave, top, z0 - eave], [x0 - eave, top, z0 - eave], [x0 - eave, top + rise, cz], [x1 + eave, top + rise, cz], tc, K.tile);
          for (const x of [x0, x1]) b.quad([x, top, z0], [x, top, z1], [x, top + rise, cz], [x, top + rise, cz], col, K.wall);
        } else {
          b.quad([x1 + eave, top, z1 + eave], [x1 + eave, top, z0 - eave], [cx, top + rise, z0 - eave], [cx, top + rise, z1 + eave], tc, K.tile);
          b.quad([x0 - eave, top, z0 - eave], [x0 - eave, top, z1 + eave], [cx, top + rise, z1 + eave], [cx, top + rise, z0 - eave], tc, K.tile);
          for (const z of [z0, z1]) b.quad([x0, top, z], [x1, top, z], [cx, top + rise, z], [cx, top + rise, z], col, K.wall);
        }
        if (detail > 0 && rng.next() < 0.5) chimney(cx + rng.range(-w, w) * 0.25, top + rise * 0.4, cz + rng.range(-d, d) * 0.2, 1);
        return;
      }
      // a flat roof: screed, parapet and the things people keep up there
      const rc = rng.pick(roofCols);
      b.quad([x0, top, z1], [x1, top, z1], [x1, top, z0], [x0, top, z0], rc, K.roof);
      if (detail === 0) {
        if (rng.next() < 0.4) b.box(rng.next() < 0.5 ? x0 + 1.4 : x1 - 1.4, top + 1.1, z0 + 1.5, 2.2, 2.2, 2.4, col, K.far);
        if (rng.next() < 0.3) b.box(cx + rng.range(-0.3, 0.3) * w, top + 0.9, cz, 1.0, 1.0, 1.0, lin(rng.pick(['#9aa0a2', '#3a6aa8', '#e8e4d8'])), K.metal);
        roofs.push({ x0, x1, z0, z1, top, detail });
        return;
      }
      {
        const t = 0.22;
        const [a0, a1, c0, c1] = [x0 + t, x1 - t, z0 + t, z1 - t];
        const y1 = top + ph0;
        const q = (a, b2, c, e, k = col) => b.quad(a, b2, c, e, k, K.wall);
        q([a0, top, c1], [a0, top, c0], [a0, y1, c0], [a0, y1, c1]);
        q([a1, top, c0], [a1, top, c1], [a1, y1, c1], [a1, y1, c0]);
        q([a1, top, c1], [a0, top, c1], [a0, y1, c1], [a1, y1, c1]);
        q([a0, top, c0], [a1, top, c0], [a1, y1, c0], [a0, y1, c0]);
        const cap = lin('#e8e2d6');
        q([x0, y1, z1], [x1, y1, z1], [a1, y1, c1], [a0, y1, c1], cap);
        q([x1, y1, z0], [x0, y1, z0], [a0, y1, c0], [a1, y1, c0], cap);
        q([x1, y1, z1], [x1, y1, z0], [a1, y1, c0], [a1, y1, c1], cap);
        q([x0, y1, z0], [x0, y1, z1], [a0, y1, c1], [a0, y1, c0], cap);
      }
      const rich = detail > 1 && far < 60 && inView(cx, cz, 60);
      const pr = rich ? 1.8 : 1;
      if (rng.next() < 0.35 * pr) tank(cx + rng.range(-0.3, 0.3) * w, top, cz + rng.range(-0.3, 0.3) * d, rng.range(0.4, 0.6), rng.range(0.9, 1.4), Math.floor(rng.next() * 3));
      if (rng.next() < 0.35 * pr) chimney(x0 + rng.range(0.6, w - 0.6), top, z0 + rng.range(0.6, d - 0.6), rng.range(0.9, 1.2));
      if (rng.next() < 0.25 * pr && detail > 1) aerial(x0 + rng.range(0.8, w - 0.8), top, z0 + rng.range(0.8, d - 0.8));
      if (rng.next() < (rich ? 0.6 : 0.3)) {
        // a stair hut or a little roof room, sometimes with a tiled roof and an awning
        const hw = rich ? rng.range(2.2, 3.4) : 2.2;
        const hx = rng.next() < 0.5 ? x0 + hw / 2 + 0.3 : x1 - hw / 2 - 0.3;
        const hz = z0 + 1.5;
        const hh = 2.3;
        b.box(hx, top + hh / 2, hz, hw, hh, 2.4, col, K.wall);
        if (rich && rng.next() < 0.5) {
          const tc = rng.pick(tileCols);
          const yr = top + hh;
          b.quad([hx - hw / 2 - 0.2, yr, hz + 1.4], [hx + hw / 2 + 0.2, yr, hz + 1.4], [hx + hw / 2 + 0.2, yr + 0.7, hz], [hx - hw / 2 - 0.2, yr + 0.7, hz], tc, K.tile);
          b.quad([hx + hw / 2 + 0.2, yr, hz - 1.4], [hx - hw / 2 - 0.2, yr, hz - 1.4], [hx - hw / 2 - 0.2, yr + 0.7, hz], [hx + hw / 2 + 0.2, yr + 0.7, hz], tc, K.tile);
          for (const xx of [hx - hw / 2, hx + hw / 2]) b.quad([xx, yr, hz - 1.2], [xx, yr, hz + 1.2], [xx, yr + 0.6, hz], [xx, yr + 0.6, hz], col, K.wall);
        } else b.box(hx, top + hh + 0.06, hz, hw + 0.2, 0.1, 2.6, lin('#d8d0c0'), K.wall);
        if (detail > 1) win(hx - hw * 0.2, top + 0.02, hz + 1.2, 0, 1, 0.8, 1.9, trim, false, !rich);
        if (rich) {
          win(hx + hw * 0.25, top + 1.0, hz + 1.2, 0, 1, 0.6, 0.8, trim, rng.next() < 0.6, true);
          pot(hx + hw / 2 + 0.25, top, hz + 1.5, rng.range(0.16, 0.24), true, 0.9);
          if (rng.next() < 0.45) {
            const stA = lin(rng.pick(['#f0ece4', '#f4e8d0']));
            const stB = lin(rng.pick(['#3a78b8', '#d84a3a', '#3a9a7a', '#e8a030', '#7a5ab0']));
            const n = 8;
            const ax0 = hx - hw / 2 + 0.1;
            for (let i = 0; i < n; i++) {
              const u0 = ax0 + (i / n) * (hw - 0.2);
              const u1 = ax0 + ((i + 1) / n) * (hw - 0.2);
              b.quad([u0, top + 2.0, hz + 1.25], [u1, top + 2.0, hz + 1.25], [u1, top + 1.6, hz + 2.6], [u0, top + 1.6, hz + 2.6], i % 2 ? stA : stB, K.leaf);
            }
            for (const xx of [ax0, ax0 + hw - 0.2]) b.rod([[xx, top, hz + 2.6], [xx, top + 1.6, hz + 2.6]], 0.025, iron, K.metal, 0, 4);
            b.box(hx, top + 0.36, hz + 2.0, 0.7, 0.04, 0.6, lin('#e8e4dc'), K.paint);
            b.box(hx, top + 0.17, hz + 2.0, 0.06, 0.34, 0.06, iron, K.metal);
          }
        }
      }
      if (detail > 1) {
        const nPots = rich ? Math.floor(rng.range(2, 6)) : Math.floor(rng.range(0, 4));
        for (let i = 0; i < nPots; i++) {
          // some on the parapet's cap, some on the floor behind it
          const onCap = rich && rng.next() < 0.5;
          pot(x0 + rng.range(0.5, w - 0.5), onCap ? top + ph0 + 0.04 : top, onCap ? z1 - 0.11 : z1 - 0.5, rng.range(0.13, 0.25), true, far > 40 ? 0.55 : 0.8);
        }
        if (rich && rng.next() < 0.35) {
          // a box of herbs along the front
          const hx = x0 + rng.range(1, w - 2.5);
          b.box(hx + 0.8, top + 0.2, z1 - 0.55, 1.6, 0.4, 0.4, lin(rng.pick(['#9a6a48', '#b87a50'])), K.paint);
          for (let i = 0; i < 3; i++) bush(hx + 0.3 + i * 0.5, top + 0.45, z1 - 0.55, 0.24, 26, 0.2, 0.06, 0.7, 0.7);
        }
        if (rich && rng.next() < 0.3) {
          // a vine over a pergola, shading a table
          const px = x0 + rng.range(1.6, w - 1.6);
          const pz = z0 + d * rng.range(0.45, 0.7);
          for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.rod([[px + dx * 1.2, top, pz + dz * 1.0], [px + dx * 1.2, top + 2.2, pz + dz * 1.0]], 0.035, lin('#6a5040'), K.paint, 0, 4);
          for (const dz of [-1, -0.33, 0.33, 1]) b.rod([[px - 1.3, top + 2.2, pz + dz], [px + 1.3, top + 2.2, pz + dz]], 0.025, lin('#6a5040'), K.paint, 0, 3);
          bush(px, top + 2.3, pz, 1.25, 80, 0, 0.12, 0.22, 0.75);
          b.lathe(px, top, pz, [[0.04, 0], [0.04, 0.72], [0.5, 0.72], [0.5, 0.76], [0.001, 0.76]], 10, lin('#e8e4dc'), K.metal);
        }
        if (rich && rng.next() < 0.3) {
          // a bright rug airing over the front parapet
          const rw = rng.range(1.0, 1.7);
          const rx = x0 + rng.range(0.4, Math.max(0.5, w - rw - 0.4));
          const yt = top + ph0 + 0.08;
          const rc = rng.pick(brights).map((v) => v * 0.8);
          b.quad([rx, yt - rng.range(0.9, 1.3), z1 + 0.04], [rx + rw, yt - rng.range(0.9, 1.3), z1 + 0.04], [rx + rw, yt, z1 + 0.04], [rx, yt, z1 + 0.04], rc, K.leaf);
          b.quad([rx, yt, z1 + 0.04], [rx + rw, yt, z1 + 0.04], [rx + rw, yt, z1 - 0.3], [rx, yt, z1 - 0.3], rc, K.leaf);
        }
        if (rich && rng.next() < 0.3) for (let i = 0, n = 1 + Math.floor(rng.next() * 3); i < n; i++) pigeon(x0 + rng.range(0.4, w - 0.4), top + ph0 + 0.07, z1 - 0.11, (rng.next() < 0.5 ? 1 : -1) * rng.range(0.9, 2.2), 1.1);
      }
      roofs.push({ x0, x1, z0, z1, top, detail });
    };

    // Rows of houses along streets that run across the hill; the near rows are the finest.
    const rows = [];
    for (let z = -12 - rng.range(0, 3); z > -292; ) {
      const d = rng.range(9, 13);
      rows.push([z - d, z]);
      z -= d + rng.range(2.8, 4.5);
    }
    for (const [z0, z1] of rows) {
      const far = -z1;
      const detail = far < 70 ? 2 : far < 170 ? 1 : 0;
      const reach = 34 + far * 0.82;
      let x = -reach + rng.range(-4, 0);
      while (x < reach) {
        const w = rng.range(5, 10);
        if (rng.next() < 0.1) {
          x += rng.range(2.5, 3.5);
          continue;
        }
        const zz0 = z0 + rng.range(0, 1.5);
        const zz1 = z1 - rng.range(0, 1.2);
        // keep the church's square open
        if (Math.hypot(x + w / 2 - churchX - S * 6, (zz0 + zz1) / 2 - churchZ) < 20) {
          x += w;
          continue;
        }
        placeHouse(x, x + w - 0.05, zz0, zz1, inView(x + w / 2, (zz0 + zz1) / 2, 72) ? detail : 0);
        x += w;
      }
    }

    // the dome and bell tower, standing above the roofs on the right of the bay
    {
      const x = churchX;
      const z = churchZ;
      const g = groundAt(z + 8) - 1;
      const top = groundAt(z) + 13;
      const stone = lin('#efe6d4');
      b.box(x, (g + top) / 2, z, 16, top - g, 22, stone, K.wall);
      b.lathe(x, top, z, [[6.2, 0], [6.2, 4.5], [6.6, 4.7], [6.6, 5.1], [6.0, 5.2]], 32, stone, K.wall);
      const pr = [];
      for (let i = 0; i <= 10; i++) {
        const a = (i / 10) * (Math.PI / 2);
        pr.push([Math.cos(a) * 6.0 + 0.001, 5.2 + Math.sin(a) * 6.6]);
      }
      b.lathe(x, top, z, pr, 32, lin(rng.pick(['#7a9a8a', '#c88a5a', '#6a8aa8'])), K.metal);
      b.lathe(x, top + 11.6, z, [[1.0, 0], [1.0, 2.0], [1.2, 2.1], [0.001, 3.4]], 12, stone, K.wall);
      b.rod([[x, top + 15, z], [x, top + 17.5, z]], 0.12, iron, K.metal, 0, 4);
      b.rod([[x - 0.6, top + 16.7, z], [x + 0.6, top + 16.7, z]], 0.1, iron, K.metal, 0, 4);
      const bx = x + S * 13;
      const bz = z + 4;
      const bh = groundAt(bz) + 34;
      b.box(bx, (g + bh) / 2, bz, 5.2, bh - g, 5.2, stone, K.wall);
      b.box(bx, bh - 5, bz, 5.8, 0.4, 5.8, stone, K.wall);
      for (const [nx, nz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) win(bx + nx * 2.6, bh - 4.2, bz + nz * 2.6, nx, nz, 1.6, 3.2, glass, false);
      b.box(bx, bh + 0.2, bz, 5.8, 0.4, 5.8, stone, K.wall);
      b.lathe(bx, bh + 0.4, bz, [[3.4, 0], [0.001, 5]], 4, lin('#b8603a'), K.tile, 0, Math.PI * 2, Math.PI / 4);
    }

    // a harbour wall where the town meets the sea
    for (let x = -260; x < 260; x += 8) b.box(x + 4, 0.6, -301, 8.02, 3.2, 6, lin('#b8ac98'), K.pave);

    // --- laundry on the other roofs ------------------------------------------------------------
    for (const r of roofs) {
      const dist = Math.hypot((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
      const seen = inView((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 55);
      if (rng.next() > (dist < 60 ? (seen ? 0.95 : 0.6) : seen ? 0.6 : 0.3)) continue;
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const y = r.top + 1.75;
      const fine = dist < 40 ? 1.0 : dist < 90 ? 0.6 : 0.3;
      // near us, most lines run across our view so the sheets face us
      const along = seen && dist < 45 ? rng.next() < 0.8 : w > d * 0.8 ? rng.next() < 0.75 : rng.next() < 0.3;
      const room = along ? d / 2.2 : w / 2.2;
      const n = seen && dist < 60 ? Math.max(1, Math.min(Math.floor(room), 2 + Math.floor(rng.next() * 2))) : 1 + Math.floor(rng.next() * Math.min(3, room));
      for (let k = 0; k < n; k++) {
        let A;
        let B;
        if (along) {
          const z = r.z0 + ((k + 1) / (n + 1)) * d;
          A = [r.x0 + 0.4, y, z];
          B = [r.x1 - 0.4, y, z];
        } else {
          const x = r.x0 + ((k + 1) / (n + 1)) * w;
          A = [x, y, r.z1 - 0.4];
          B = [x, y, r.z0 + 0.4];
        }
        if (Math.hypot(B[0] - A[0], B[2] - A[2]) < 2.5) continue;
        if (dist < 120) poles(A, B, 1.75);
        washLine(A, B, fine, 0.75);
      }
    }
    // and strung across the near streets from window to window
    for (const [z0] of rows.slice(0, 5)) {
      for (let i = 0; i < 6; i++) {
        const x = camX + (rng.range(-0.75, 0.75) - S * 0.16) * (camZ - z0 + 2);
        const zz = z0 - rng.range(0.8, 2.4);
        const y = groundAt(zz) + rng.range(4.5, 9);
        washLine([x, y, z0 + 0.2], [x + rng.range(-1, 1), y, z0 - 3.4], 0.8, 0.9);
      }
    }
    const townAll = b.geometry();

    // the ground under it all: streets and steps
    const groundGeom = (() => {
      const g = new THREE.PlaneGeometry(560, 330, 70, 60);
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0, -150);
      const p = g.attributes.position;
      const col = new Float32Array(p.count * 3);
      const inf = new Float32Array(p.count * 2);
      const pave = lin('#a89c8a');
      for (let i = 0; i < p.count; i++) {
        p.setY(i, groundAt(p.getZ(i)) - 0.05);
        col.set(pave, i * 3);
        inf.set([K.pave, 0], i * 2);
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.BufferAttribute(inf, 2));
      g.computeVertexNormals();
      return g;
    })();

    const clothGeometry = new THREE.BufferGeometry();
    clothGeometry.setAttribute('position', new THREE.Float32BufferAttribute(cloth.pos, 3));
    clothGeometry.setAttribute('color', new THREE.Float32BufferAttribute(cloth.col, 3));
    clothGeometry.setAttribute('aQ', new THREE.Float32BufferAttribute(cloth.q, 4));
    clothGeometry.setAttribute('aStart', new THREE.Float32BufferAttribute(cloth.start, 3));
    clothGeometry.setAttribute('aLine', new THREE.Float32BufferAttribute(cloth.line, 4));
    clothGeometry.setAttribute('aPat', new THREE.Float32BufferAttribute(cloth.pat, 2));
    clothGeometry.setAttribute('aPiece', new THREE.Float32BufferAttribute(cloth.piece, 2));
    clothGeometry.setIndex(cloth.index);
    clothGeometry.computeBoundingSphere();

    // --- shadows: the town once, the washing near us every frame -------------------------------
    const res = Math.min(light ? 2048 : 2048, renderer.capabilities.maxTextureSize);
    const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
    const map = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const sunCam = new THREE.OrthographicCamera();
    {
      // fit the near town tightly: it is where shadows show
      sunCam.position.copy(new THREE.Vector3(0, 30, -90)).addScaledVector(sunDir, 600);
      sunCam.lookAt(0, 30, -90);
      sunCam.updateMatrixWorld();
      const box = new THREE.Box3();
      const q = new THREE.Vector3();
      const a = townAll.attributes.position;
      for (let i = 0; i < a.count; i += 5) {
        q.fromBufferAttribute(a, i);
        if (q.z < -200 || Math.abs(q.x) > 140) continue;
        box.expandByPoint(q.applyMatrix4(sunCam.matrixWorldInverse));
      }
      Object.assign(sunCam, { left: box.min.x - 2, right: box.max.x + 2, bottom: box.min.y - 2, top: box.max.y + 2, near: 1, far: 1400 });
      sunCam.updateProjectionMatrix();
    }
    const cres = light ? 768 : 1024;
    const cdepth = new THREE.DepthTexture(cres, cres, THREE.UnsignedIntType);
    const cmap = new THREE.WebGLRenderTarget(cres, cres, { depthTexture: cdepth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const clothCam = new THREE.OrthographicCamera(-17, 17, 17, -17, 1, 200);
    {
      // the washing near us: our own lines and the nearest roofs'
      const c = new THREE.Vector3(camX - S * 2, ROOF - 2, -17);
      clothCam.position.copy(c).addScaledVector(sunDir, 100);
      clothCam.lookAt(c);
      clothCam.updateMatrixWorld();
      clothCam.updateProjectionMatrix();
    }
    const shared = {
      uShadowMap: { value: depth },
      uShadowMatrix: { value: new THREE.Matrix4().multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse) },
      uShadowTexel: { value: 1 / res },
      uClothMap: { value: cdepth },
      uClothMatrix: { value: new THREE.Matrix4().multiplyMatrices(clothCam.projectionMatrix, clothCam.matrixWorldInverse) },
      uClothTexel: { value: 1 / cres },
      uSunLight: { value: new THREE.Color(...lin(P.sun, P.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(P.sky[0], P.sky[1])) },
      uBounce: { value: new THREE.Color(...lin(P.bounce[0], P.bounce[1])) },
    };
    const material = townMaterial(atmo, shared);
    const town = new THREE.Mesh(townAll, material);
    const groundM = new THREE.Mesh(groundGeom, material);
    town.frustumCulled = false;
    const clothMat = clothMaterial(atmo, shared, wind);
    const washing = new THREE.Mesh(clothGeometry, clothMat);
    washing.frustumCulled = false;
    scene.add(town, groundM, washing);
    const before0 = renderer.getRenderTarget();
    {
      const caster = new THREE.Scene();
      const flat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
      caster.add(new THREE.Mesh(townAll, flat));
      renderer.setRenderTarget(map);
      renderer.clear();
      renderer.render(caster, sunCam);
      flat.dispose();
    }
    renderer.setRenderTarget(cmap);
    renderer.clear();
    renderer.setRenderTarget(before0);
    renderer.getContext().finish();
    const clothDepth = clothDepthMaterial(wind);
    const clothCaster = new THREE.Scene();
    const casterMesh = new THREE.Mesh(clothGeometry, clothDepth);
    casterMesh.frustumCulled = false;
    clothCaster.add(casterMesh);
    let lastT = -1;
    addUpdater((t) => {
      if (P.sunK < 1) return; // no sun to throw shadows
      if (Math.abs(t - lastT) < 1 / 40) return;
      lastT = t;
      clothDepth.uniforms.uTime.value = t;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(cmap);
      renderer.clear();
      renderer.render(clothCaster, clothCam);
      renderer.setRenderTarget(before);
    });
    const keeper = new THREE.Object3D();
    keeper.dispose = () => {
      map.dispose();
      depth.dispose();
      cmap.dispose();
      cdepth.dispose();
      clothDepth.dispose();
    };
    scene.add(keeper);

    // --- the sea, the far headland, gulls and pigeons -------------------------------------------
    const ocean = createOcean(atmo, {
      deep: P.deep,
      scatter: P.scatter,
      windAngle: -Math.PI / 2,
      waves: [[-1.5, 0.05, 40], [-1.0, 0.05, 23], [-2.1, 0.04, 14], [-0.6, 0.04, 8]],
      specPower: 700,
      specStrength: P.glitter,
      reflectivity: 0.8,
      facetLift: 0.2,
      detail: 1.0,
      extent: 9000,
      segments: light ? 110 : 150,
    }).mesh;
    scene.add(ocean);
    const head = buildTerrain({
      atmo,
      size: 1400,
      segments: light ? 80 : 120,
      center: [-S * 700, -900],
      height: (x, z) => {
        const u = -S * x;
        const along = clamp((-z - 280) / 900, 0, 1);
        const d = u - (520 + 260 * along) * 0.55 + Math.sin(z * 0.004 + ox) * 60;
        const h = 150 * (1 - along * 0.55) * smoothstep(-60, 240, d) * (0.8 + 0.35 * fbm2(noise, x / 260 + ox, z / 260, 4));
        return h + fbm2(noise, x / 60, z / 60, 3) * 6 - 8;
      },
      albedo: (x, z, h) => lin(h > 60 ? '#7a7a58' : '#8a8460'),
      sunDir,
      sun: lin(P.sun, P.sunK * 0.85),
      sky: lin(P.sky[0], P.sky[1]),
      ground: lin(P.ground, 0.4),
    });
    scene.add(head.mesh);
    {
      // little white houses scattered on the far shore
      const f = builder();
      for (let i = 0; i < 160; i++) {
        const z = -rng.range(330, 900);
        const x = -S * rng.range(320, 620);
        const y = head.heightAt(x, z);
        if (y < 4 || y > 120) continue;
        if (rng.next() < 0.5) continue;
        f.box(x, y + 2, z, rng.range(5, 9), rng.range(4, 7), rng.range(5, 8), rng.pick(plasters).map((v) => v * 0.75), K.wall);
      }
      scene.add(new THREE.Mesh(f.geometry(), material));
    }
    if (P.rain) scene.add(cloudDeck(atmo, lin('#3c424c', 1), lin('#a6adb6', 1)));
    if (P.rain) scene.add(rainShafts(atmo, [[S * 300, -2200, 260, 700], [S * 900, -2600, 420, 800], [-S * 200, -3000, 300, 700]], lin('#6a7480', 1)));

    scene.add(createBirds(atmo, { rng, count: 22, center: [camX - S * 8, -34], radius: [8, 24], height: [ROOF + 2, ROOF + 13], span: [0.62, 0.78], speed: [6, 9], color: lin(P.sunK < 1 ? '#3a3e46' : '#6a6c74'), beat: 0.65 }));
    scene.add(createBirds(atmo, { rng, count: 7, center: [-S * 60, -160], radius: [20, 50], height: [30, 50], span: [0.8, 1.2], speed: [7, 10], color: lin('#e8e8ec'), beat: 0.3 }));
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.25, 0.45, 2.2],
        ...(P.rays ? { godRays: { strength: P.rays, threshold: 3.5, tint: P.sun } } : {}),
        vignette: 0.3,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.021) * 0.5 + Math.sin(t * 0.0071 + 1.0) * 0.25;
        pos.set(camX + sway * (1 - 0.6 * narrow), ROOF + 1.62 + Math.sin(t * 0.37) * 0.01, camZ - 0.2 * narrow + Math.sin(t * 0.016) * 0.2);
        const az = -S * (8 + 4 * narrow) + Math.sin(t * 0.013) * 4;
        const a = (az * Math.PI) / 180;
        target.set(pos.x + Math.sin(a) * 100, pos.y - 13.2 + 4.5 * narrow + Math.sin(t * 0.017) * 1.6, pos.z - Math.cos(a) * 100);
      },
    };
  },
};
