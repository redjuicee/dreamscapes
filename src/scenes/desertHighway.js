import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, lerp, lin, smoothstep, sunDirection } from '../util.js';

// An empty two-lane road running dead straight to the horizon. We glide along it forever: nothing
// actually moves but the road's paint, the poles, the scrub and the odd car, all of which wrap round
// a window that travels with us. Heat lifts a mirage off the far tarmac in the daytime.
const MOODS = {
  noon: {
    zenith: '#1f55b4', horizon: '#c9dcea', ground: '#8a7058', skyCurve: 0.55, sunAz: 152, sunEl: 66,
    sun: '#fff4e2', sunK: 3.0, sky: ['#8fb2e2', 0.62], bounce: ['#e8c8a0', 0.16], glow: [0.25, 10, 40, 0.55], horizonGlow: 0.05,
    clouds: { cover: 0.16, lit: ['#ffffff', 1.05], shade: '#b0bed4', opacity: 0.7, scale: 1.3, height: 0.12 }, haze: ['#e8dccc', 0.4],
    fog: [0.00011, 0.0012], sand: '#cfa878', rock: ['#b85a34', '#d28a56', '#e8c49a', '#8a4a30'], scrub: '#8c8a72', asphalt: 0.075,
    heat: 1.0, lamps: 0, exposure: 0.62, grade: { contrast: 1.08, saturation: 1.05, lift: '#0a0c14', gain: '#fffaf0' },
  },
  golden: {
    zenith: '#3456a0', horizon: '#ffb070', ground: '#4a3028', skyCurve: 0.5, sunAz: -16, sunEl: 4.5,
    sun: '#ffa45a', sunK: 2.7, sky: ['#7a8ad0', 0.45], bounce: ['#ffb880', 0.12], glow: [0.6, 12, 60, 0.85], horizonGlow: 0.65,
    clouds: { cover: 0.3, lit: ['#ffb080', 1.1], shade: '#6a5a8a', opacity: 0.85, scale: 1.1, height: 0.14 }, haze: ['#ffb890', 0.3],
    fog: [0.00012, 0.0012], sand: '#d49a68', rock: ['#c0582e', '#d8804a', '#f0b880', '#8a3c26'], scrub: '#7a7458', asphalt: 0.08,
    heat: 0.45, lamps: 0, exposure: 0.8, rays: 0.25, grade: { contrast: 1.1, saturation: 1.12, lift: '#120a20', gain: '#fff2e2' },
  },
  night: {
    zenith: '#03081c', horizon: '#14244a', ground: '#06080e', skyCurve: 0.5, sunAz: 38, sunEl: 32,
    sun: '#9ab4e8', sunK: 0.22, sky: ['#3a5288', 0.12], bounce: ['#4a5a7a', 0.03], glow: [0.0, 8, 0, 0.6], horizonGlow: 0.0,
    clouds: { cover: 0.0 }, haze: ['#101c38', 0.5], stars: 1.4, milkyWay: 0.9, moon: true,
    fog: [0.00014, 0.0015], sand: '#a89070', rock: ['#8a5038', '#a8704e', '#c09878', '#6a3828'], scrub: '#5a6450', asphalt: 0.07,
    heat: 0, lamps: 1, exposure: 1.05, grade: { contrast: 1.08, saturation: 1.0, lift: '#020410', gain: '#f0f4ff' },
  },
  storm: {
    zenith: '#3e4c68', horizon: '#a8a8a4', ground: '#4a4038', skyCurve: 0.6, sunAz: 168, sunEl: 20,
    sun: '#ffe0b0', sunK: 2.6, sky: ['#7a8aa8', 0.5], bounce: ['#e0b890', 0.14], glow: [0.1, 8, 0, 0.6], horizonGlow: 0.1,
    clouds: { cover: 0.22, lit: ['#e0d8d0', 1.0], shade: '#5a6078', opacity: 0.8, scale: 1.2, height: 0.16 }, haze: ['#8a8c94', 0.35],
    fog: [0.0001, 0.0011], sand: '#d0a878', rock: ['#c0603a', '#d8905a', '#ecc898', '#8a4630'], scrub: '#8a8670', asphalt: 0.08,
    heat: 0.3, lamps: 0, storm: true, exposure: 0.72, grade: { contrast: 1.12, saturation: 1.08, lift: '#0a0c18', gain: '#fff6ea' },
  },
};

const SPEED = 19; // metres a second
const CELL = 5; // the scrub sits one bush at most to each 5 m square
const POLE_GAP = 62;
const POLE_X = 10.5;
const POLE_H = 10.5;
const LANE = 1.85;

// Shared by the ground (for shadows) and the bushes themselves.
const SCRUB_GLSL = /* glsl */ `
  const float CELL = ${CELL.toFixed(1)};
  vec4 bushCell(vec2 c) {
    float h = dsHash12(c + 17.3);
    float x = (c.x + 0.15 + 0.7 * dsHash12(c + 3.1)) * CELL;
    float Z = (c.y + 0.15 + 0.7 * dsHash12(c + 9.7)) * CELL;
    float clump = dsNoise(vec2(x, Z) * 0.02);
    float dens = (0.2 + 0.45 * clump) * smoothstep(8.0, 13.0, abs(x));
    float s = (0.5 + 0.8 * dsHash12(c + 5.5)) * step(h, dens);
    return vec4(x, Z, s, h);
  }
`;

const LIGHTS_GLSL = /* glsl */ `
  float sq(float x) { return x * x; }
  uniform float uLamps;
  uniform vec3 uCamLane;  // our car: lane x, height of the lamps, on
  uniform vec4 uCar;      // the other car: x, z, lamps on, unused
  // headlights: our own pair down the road ahead, and the other car's coming towards us
  vec3 headlights(vec3 P, vec3 N) {
    if (uLamps <= 0.0) return vec3(0.0);
    vec3 col = vec3(0.0);
    float d = -P.z;
    float lat = P.x - uCamLane.x;
    float cone = exp(-sq(lat / (0.9 + 0.12 * max(d, 0.0)))) * smoothstep(1.5, 7.0, d) / (1.0 + d * d / 500.0);
    col += vec3(1.0, 0.86, 0.66) * cone * 3.0 * max(N.y * 0.7 + 0.3, 0.0);
    float d2 = P.z - uCar.y;
    float lat2 = P.x - uCar.x;
    float cone2 = exp(-sq(lat2 / (0.7 + 0.22 * max(d2, 0.0)))) * smoothstep(0.5, 6.0, d2) / (1.0 + d2 * d2 / 700.0);
    col += vec3(1.0, 0.9, 0.75) * cone2 * 4.0 * uCar.z * max(N.y * 0.7 + 0.3, 0.0);
    return col * uLamps;
  }
`;

function groundMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'DesertFloor',
    uniforms: { ...atmo.uniforms, ...shared },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SCRUB_GLSL +
      LIGHTS_GLSL +
      /* glsl */ `
      uniform float uSpeed;
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uBounce;
      uniform vec3 uSand;
      uniform vec3 uScrubCol;
      uniform float uAsphalt;
      uniform float uHeat;
      uniform vec3 uPole; // x, gap, height
      varying vec3 vWorld;
      varying vec3 vViewPos;

      // shadows of the poles, their cross-arms and the scrub, worked out on the ground itself
      float groundShadow(vec2 p, float dist) {
        vec3 L = uSunDir;
        if (L.y <= 0.02) return 1.0;
        vec2 o = vec2(-L.x, L.z) / L.y; // ground offset per metre of height, in (x, Z)
        float lit = 1.0;
        float oo = max(dot(o, o), 1e-6);
        // poles: find the ones whose shadow could reach here
        float H = uPole.z;
        float i0 = floor((p.y - o.y * H * 0.5) / uPole.y + 0.5);
        for (int k = -3; k <= 3; k++) {
          vec2 base = vec2(uPole.x, (i0 + float(k)) * uPole.y);
          vec2 d = p - base;
          float y = dot(d, o) / oo;
          if (y < 0.0 || y > H + 0.4) continue;
          float lat = length(d - o * y);
          float r = y > H - 0.9 ? (abs(dot(d - o * y, vec2(0.0, 1.0))) < 0.12 ? 1.25 : 0.0) : 0.0;
          float w = max(0.13, r);
          lit *= mix(1.0, 0.35, 1.0 - smoothstep(w * 0.7, w * 1.3 + dist * 0.0015, lat));
        }
        // the three wires: lines along the road, a little thicker than they are
        if (L.y < 0.75) {
          for (int k = 0; k < 3; k++) {
            float wy = H - 0.25 - 1.4 * (abs(float(k) - 1.0) < 0.5 ? 0.0 : 0.0) - 0.5;
            float wx = uPole.x + (float(k) - 1.0) * 1.0;
            float sx = wx + o.x * wy;
            lit *= mix(1.0, 0.6, (1.0 - smoothstep(0.03, 0.07 + dist * 0.001, abs(p.x - sx))) * (1.0 - smoothstep(30.0, 120.0, dist)));
          }
        }
        // scrub, near us only
        if (dist < 260.0 && abs(p.x) < 95.0) {
          vec2 q = p - o * 0.35;
          vec2 c0 = floor(q / CELL);
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec4 b = bushCell(c0 + vec2(float(i), float(j)));
              if (b.z <= 0.0) continue;
              vec2 d = p - b.xy;
              float hgt = 0.7 * b.z;
              // an ellipse stretched away from the sun
              float y = clamp(dot(d, o) / oo, 0.0, hgt);
              float lat = length(d - o * y);
              lit *= mix(1.0, 0.45, 1.0 - smoothstep(0.35 * b.z, 0.85 * b.z, lat));
            }
          }
        }
        return lit;
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        vec3 rd = -V / dist;
        float travel = uTime * uSpeed;
        vec2 p = vec2(vWorld.x, travel - vWorld.z); // (across, along the road)
        float ax = abs(p.x);
        // up close the ground rushes past: stretch its fine detail along the road like a long exposure
        float near = 1.0 - smoothstep(4.0, 40.0, dist);
        vec2 blur = vec2(1.0, mix(1.0, 0.08, near));
        vec3 alb;
        float gloss = 0.0;
        float paint = 0.0;
        if (ax < 4.3) {
          // old tarmac: sun-faded, grey aggregate, sealed cracks and patches
          float wear = dsNoise(p * vec2(0.3, 0.02));
          float track = exp(-sq((ax - LANE_X) / 0.55));
          alb = vec3(uAsphalt) * (0.85 + 0.35 * wear) * (1.0 + 0.25 * track);
          alb *= mix(vec3(1.0), vec3(1.08, 1.02, 0.96), dsNoise(p * 0.05));
          float grit = dsNoise(p * 9.0 * blur) * 0.6 + dsNoise(p * 31.0 * blur) * 0.4;
          alb *= 0.82 + 0.36 * grit * (1.0 - smoothstep(20.0, 80.0, dist));
          vec2 cell = floor(p / vec2(4.3, 23.0));
          float pat = step(0.82, dsHash12(cell + 4.0));
          alb *= 1.0 - 0.15 * pat * step(abs(fract(p.y / 23.0) - 0.5), 0.3) * step(0.4, fract(p.x / 4.3));
          // tar snakes: the black, glossy seal over the cracks
          float cr = abs(dsNoise(p * vec2(1.1, 0.16) + dsNoise(p * 1.7) * 0.5) - 0.5);
          float cr2 = abs(dsNoise(p * vec2(0.25, 1.4) + dsNoise(p * 2.3) * 0.4 + 9.0) - 0.5) + 0.12 * smoothstep(0.45, 0.65, dsNoise(p * 0.05));
          // the joints, sealed all the way: one wandering beside the centre line and one down each
          // lane's outer wheel track, and a crack sealed straight across every few car lengths
          float j1 = abs(p.x - 0.28 - 0.1 * sin(p.y * 0.05) - 0.05 * (dsNoise(vec2(1.0, p.y * 0.4)) - 0.5));
          float j2 = abs(ax - 2.85 - 0.18 * (dsNoise(vec2(p.y * 0.03, sign(p.x) * 5.0)) - 0.5) - 0.1 * (dsNoise(vec2(p.y * 0.35, 2.0)) - 0.5) - 0.03 * (dsNoise(vec2(p.y * 1.9, 4.0)) - 0.5)) + 0.08 * step(0.78, dsNoise(vec2(p.y * 0.02, sign(p.x) + 9.0)));
          float seg = floor(p.y / 9.0);
          float yy = p.y - (seg + 0.2 + 0.6 * dsHash12(vec2(seg, sign(p.x)))) * 9.0 + 0.45 * (dsNoise(vec2(p.x * 1.6, seg)) - 0.5) + 0.12 * p.x * (dsHash12(vec2(seg, 4.0)) - 0.5);
          float hs = dsHash12(vec2(seg, sign(p.x) + 2.0));
          float tr = abs(yy) + 9.0 * step(hs, 0.55) + 9.0 * step(0.5 + 0.9 * hs, abs(ax - 0.6 - 2.4 * fract(hs * 7.3)));

          cr += 0.03 * smoothstep(0.7, 0.85, dsNoise(p * 0.04 + 3.0));
          float wa = fwidth(cr) * 1.2 + 0.002;
          float wb = fwidth(cr2) * 1.2 + 0.002;
          float snake = max(1.0 - smoothstep(wa * 0.5, wa, cr), 1.0 - smoothstep(wb * 0.5, wb, cr2)) * (1.0 - smoothstep(60.0, 300.0, dist));
          float jf = 1.0 - smoothstep(60.0, 240.0, dist);
          float joint = max(1.0 - smoothstep(0.022, 0.03 + fwidth(j1) * 2.0, j1), 1.0 - smoothstep(0.02, 0.028 + fwidth(j2) * 2.0, j2));
          joint = max(joint * 0.9, (1.0 - smoothstep(0.016, 0.024 + fwidth(tr) * 1.5, tr)) * 0.8 * (1.0 - smoothstep(20.0, 70.0, dist)));
          snake = max(snake, joint * jf);
          alb = mix(alb, vec3(0.02), snake * 0.7);
          gloss = 0.45 + snake * 0.5;
          // the paint: a dashed yellow centre line and white edges, both worn thin
          float fade = 0.45 + 0.55 * smoothstep(0.25, 0.7, dsNoise(p * vec2(1.3, 0.4)));
          float pw = 0.002 * dist;
          float centre = (1.0 - smoothstep(0.07, 0.07 + pw, ax)) * step(fract(p.y / 12.2), 0.34);
          float edge = (1.0 - smoothstep(0.065, 0.065 + pw, abs(ax - 3.65)));
          alb = mix(alb, vec3(0.62, 0.44, 0.1), centre * fade);
          alb = mix(alb, vec3(0.62, 0.6, 0.55), edge * fade * 0.9);
          paint = (centre + edge) * fade;
        } else {
          // the shoulder's gravel gives way to sand, crust and pebbles
          float g = 1.0 - smoothstep(5.5, 7.5, ax + dsNoise(p * 0.4) * 1.5);
          float big = dsNoise(p * 0.004) * 0.6 + dsNoise(p * 0.017) * 0.4;
          float mid = dsNoise(p * 0.11);
          vec3 sand = uSand * (0.8 + 0.32 * big) * (0.9 + 0.15 * mid);
          sand = mix(sand, uSand * vec3(1.08, 1.0, 0.9), smoothstep(0.55, 0.75, dsNoise(p * 0.03 + 7.0)) * 0.6);
          float pebble = dsNoise(p * 4.0 * blur);
          sand *= 0.88 + 0.22 * pebble * (1.0 - smoothstep(15.0, 60.0, dist));
          vec3 gravel = mix(vec3(0.3, 0.28, 0.25), uSand * 0.8, 0.5) * (0.7 + 0.5 * dsNoise(p * 6.0 * blur));
          alb = mix(sand, gravel, g);
          // far away the scrub is just a darkening that comes and goes
          float far = smoothstep(150.0, 400.0, dist);
          float scrub = smoothstep(0.35, 0.8, dsNoise(p * 0.02)) * 0.5 + 0.25;
          alb = mix(alb, uScrubCol * 0.7, far * scrub * 0.35);
        }
        float sh = groundShadow(p, dist);
        vec3 col = alb * (uSunLight * max(uSunDir.y, 0.0) * sh + uSkyLight + uBounce * 0.4);
        col += headlights(vWorld, vec3(0.0, 1.0, 0.0)) * alb * (1.0 + paint * 1.5);
        if (gloss > 0.0) {
          vec3 H = normalize(uSunDir - rd);
          col += uSunLight * sh * pow(max(H.y, 0.0), 120.0) * gloss * 0.6;
          float fr = pow(1.0 - max(-rd.y, 0.0), 8.0);
          col += atmoBase(normalize(vec3(rd.x, max(-rd.y, 0.02), rd.z))) * fr * gloss * 0.35;
        }
        // the mirage: at grazing angles the hot air bends the sky down onto the road
        if (uHeat > 0.0) {
          float graze = -rd.y;
          float m = uHeat * 1.9 * smoothstep(30.0, 150.0, dist) * (1.0 - smoothstep(0.008, 0.034, graze));
          float wob = dsNoise(vec2(rd.x * 260.0, graze * 2600.0 - uTime * 1.3)) * 0.6 + dsNoise(vec2(rd.x * 900.0 + uTime * 0.7, graze * 9000.0 - uTime * 3.1)) * 0.4;
          m *= (0.35 + 0.65 * smoothstep(0.2, 0.65, wob)) * (ax < 6.0 ? 1.0 : 0.6);
          vec3 sky = atmoBase(normalize(vec3(rd.x, graze + 0.001, rd.z)));
          col = mix(col, sky, clamp(m, 0.0, 0.92));
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`.replace(/LANE_X/g, LANE.toFixed(2)),
  });
}

// Everything built with the builder: lit by the sun and sky, the headlights at night, and set
// wobbling in the heat far off. REPEAT copies a thing every `gap` metres down the road.
function propMaterial(atmo, shared, { repeat = null, bush = false, name = 'DesertProp', fade = null } = {}) {
  const defines = {};
  if (repeat) defines.REPEAT = 1;
  if (bush) defines.BUSH = 1;
  return new THREE.ShaderMaterial({
    name,
    defines,
    uniforms: { ...atmo.uniforms, ...shared, uRep: { value: new THREE.Vector3(...(repeat ?? [1, 1, 0])) }, uFade: fade ?? { value: 1 } },
    vertexShader:
      NOISE_GLSL +
      SCRUB_GLSL +
      /* glsl */ `
      uniform float uSpeed;
      uniform float uHeat;
      uniform float uTime;
      uniform vec3 uRep; // gap, count, phase
      attribute vec3 color;
      attribute vec2 aInfo;
      #if defined(REPEAT) || defined(BUSH)
      attribute vec2 aI;
      #endif
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vViewPos;
      flat varying vec2 vInfo;
      void main() {
        vec3 p = position;
        vec3 n = normal;
        float travel = uTime * uSpeed;
        #ifdef REPEAT
        float Zi = aI.x * uRep.x + uRep.z;
        float behind = 2.0 * uRep.x;
        float u = mod(Zi - travel + behind, uRep.x * uRep.y) - behind;
        p.z -= u;
        #endif
        #ifdef BUSH
        float row = floor(travel / CELL) - 2.0 + aI.y;
        vec4 b = bushCell(vec2(aI.x, row));
        float zr = -(b.y - travel);
        float grow = (1.0 - smoothstep(255.0, 300.0, -zr)) * b.z;
        float a = b.w * 40.0;
        p.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xz;
        n.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * n.xz;
        p *= max(grow, 0.0);
        p += vec3(b.x, 0.0, zr);
        if (grow <= 0.0) p = vec3(0.0, -50.0, 0.0);
        #endif
        vec4 w = modelMatrix * vec4(p, 1.0);
        // heat shimmer: far things waver near the ground
        if (uHeat > 0.0) {
          float d = length(w.xyz - cameraPosition);
          float k = uHeat * smoothstep(150.0, 900.0, d) * (1.0 - smoothstep(4.0, 30.0, w.y)) * d * 0.0011;
          w.x += (dsNoise(vec2(w.y * 2.0, uTime * 4.0 + w.z * 0.01)) - 0.5) * k;
          w.y += (dsNoise(vec2(w.x * 0.3, uTime * 3.0 - w.y)) - 0.5) * k * 0.6;
        }
        vWorld = w.xyz;
        vN = mat3(modelMatrix) * n;
        vCol = color;
        vInfo = aInfo;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      LIGHTS_GLSL +
      /* glsl */ `
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform vec3 uBounce;
      uniform float uFade;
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
        float k = vInfo.x;
        vec3 col;
        if (k > 2.5 && k < 3.5) {
          // a lamp: glass by day, burning at night
          if (vInfo.y < 4.0) {
            // a reflector: dull by day, flaring when headlights find it
            vec3 hl = headlights(vWorld, vec3(0.0, 0.0, 1.0));
            col = vCol * (uSkyLight * 0.6 + uSunLight * max(uSunDir.y, 0.0) * 0.3 + hl * 6.0);
          } else {
            col = vCol * (vInfo.y * uLamps + 0.05) + vCol * uSkyLight * 0.5;
          }
        } else {
          vec3 alb = vCol;
          float gloss = 0.0;
          float through = 0.0;
          if (k < 0.5) {
            // weathered wood: grain along the length, grey where the sun has had it
            alb *= 0.8 + 0.3 * dsNoise(vec2(vWorld.x * 30.0 + vWorld.z * 30.0, vWorld.y * 1.5));
          } else if (k < 1.5) {
            gloss = 1.0;
          } else if (k < 2.5) {
            through = 1.0;
            alb *= 0.8 + 0.4 * dsNoise(vWorld.xy * 8.0 + vWorld.z);
          } else if (k < 4.5) {
            // the blank sign: sun-bleached paint peeling to bare boards
            float peel = smoothstep(0.55, 0.6, dsNoise(vWorld.xy * vec2(0.7, 1.1) + vWorld.z * 0.3));
            alb = mix(alb, vec3(0.42, 0.33, 0.24), peel);
            alb *= 0.85 + 0.25 * dsNoise(vec2(vWorld.x * 0.4, vWorld.y * 9.0));
          } else {
            gloss = 2.0;
          }
          float nl = dot(N, uSunDir);
          float dif = mix(max(nl, 0.0), 0.4 + 0.6 * abs(nl), through);
          float up = N.y * 0.5 + 0.5;
          col = alb * (uSunLight * dif + uSkyLight * (0.45 + 0.55 * up) + uBounce * (1.0 - up) * 0.8);
          col += alb * headlights(vWorld, normalize(N + vec3(0.0, 0.0, 0.6)));
          if (gloss > 0.0) {
            vec3 R = reflect(-V, N);
            float fr = 0.04 + 0.96 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
            vec3 H = normalize(uSunDir + V);
            col += atmoBase(normalize(vec3(R.x, abs(R.y) + 0.02, R.z))) * fr * (gloss > 1.5 ? 0.9 : 0.5);
            col += uSunLight * pow(max(dot(N, H), 0.0), gloss > 1.5 ? 300.0 : 80.0) * (gloss > 1.5 ? 2.0 : 0.6);
          }
        }
        gl_FragColor = vec4(atmoFog(col, vViewPos), uFade);
      }`,
    side: THREE.DoubleSide,
    transparent: !!fade,
    depthTest: !fade,
    depthWrite: !fade,
  });
}

// A wall of storm far ahead: a thunderhead with rain hanging under it and lightning now and then.
function stormWall(atmo, P) {
  const R = 9000;
  const g = new THREE.CylinderGeometry(R, R, 3400, 64, 1, true, Math.PI * 0.68, Math.PI * 0.64);
  g.translate(0, 1660, 0);
  const m = new THREE.ShaderMaterial({
    name: 'StormWall',
    uniforms: { ...atmo.uniforms, uLit: { value: new THREE.Color(...lin('#f0e0d0', 1.1)) }, uDark: { value: new THREE.Color(...lin('#1c2030', 1)) }, uRain: { value: new THREE.Color(...lin('#5a6274', 1)) }, uC: { value: P.stormAt }, uSunX: { value: -P.sunX } },
    vertexShader: /* glsl */ `
      varying vec3 vP;
      varying vec3 vViewPos;
      void main() {
        vP = position;
        vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uLit;
      uniform vec3 uDark;
      uniform vec3 uRain;
      float sq(float x) { return x * x; }
      varying vec3 vP;
      varying vec3 vViewPos;
      uniform float uC;
      uniform float uSunX;
      // cauliflower billows: ridged noise, summed
      float lumps(vec2 p) {
        float v = 0.0;
        float a = 0.55;
        for (int i = 0; i < 3; i++) {
          v += a * (1.0 - abs(dsNoise(p) * 2.0 - 1.0));
          p = mat2(1.7, 1.1, -1.1, 1.7) * p + 5.3;
          a *= 0.5;
        }
        return v;
      }
      void main() {
        float ang = atan(vP.x, -vP.z);       // 0 straight ahead
        float y = (vP.y + 40.0) / 3400.0;     // 0 at the ground, 1 at the top
        float x = ang - uC;
        float t = uTime * 0.004;
        float n1 = dsFbm(vec2(x * 9.0 + t, y * 10.0));
        float n2 = dsNoise(vec2(x * 40.0, y * 40.0 - t * 3.0)) * 0.6 + dsNoise(vec2(x * 110.0, y * 110.0)) * 0.4;
        // a towering column that spreads into a flat anvil, on a wide dark base
        float w = mix(0.09, 0.2, smoothstep(0.24, 0.62, y));
        w = mix(w, 0.6 + 0.1 * n1, smoothstep(0.66, 0.74, y));
        float bumps = dsNoise(vec2(x * 3.0, y * 16.0)) - 0.5;
        float edge = w + (n1 - 0.5) * 0.18 + bumps * 0.08 + (n2 - 0.5) * 0.03;
        float top = 0.8 + (n1 - 0.5) * 0.04 - 0.1 * smoothstep(0.3, 0.7, abs(x));
        float tower = (1.0 - smoothstep(edge - 0.006, edge + 0.006, abs(x))) * smoothstep(0.21, 0.23, y) * (1.0 - smoothstep(top - 0.01, top + 0.01, y));
        float shelfEdge = 0.85 + (n1 - 0.5) * 0.4;
        float shelf = (1.0 - smoothstep(shelfEdge - 0.03, shelfEdge + 0.03, abs(x))) * smoothstep(0.2, 0.22, y + (n2 - 0.5) * 0.02) * (1.0 - smoothstep(0.25, 0.3, y + (n1 - 0.5) * 0.08));
        float c = max(tower, shelf);
        // light from behind us on the towers; the base and the anvil's underside in shadow
        float lit = (0.5 + 0.7 * smoothstep(0.25, 0.7, n1 + (n2 - 0.5) * 0.3)) * (0.3 + 0.7 * smoothstep(0.22, 0.34, y));
        lit *= 0.8 + 0.4 * smoothstep(-0.1, 0.25, bumps);
        lit *= 0.75 + 0.35 * smoothstep(0.3, -0.15, x * sign(uSunX));
        lit *= 1.0 - 0.55 * smoothstep(0.6, 0.66, y) * (1.0 - smoothstep(0.68, 0.74, y)) * smoothstep(0.25, 0.5, abs(x));
        // round billows on the towers, lit from above and from the sun's side, dark in their folds
        vec2 bq = vec2(x * 9.0, y * 7.5 - t * 2.0);
        float L0 = lumps(bq);
        vec2 gr = vec2(lumps(bq + vec2(0.05, 0.0)) - L0, lumps(bq + vec2(0.0, 0.05)) - L0) / 0.05;
        vec3 bn = normalize(vec3(-gr * 0.42, 1.0));
        vec3 ld = normalize(vec3(-sign(uSunX) * 0.45, 0.75, 0.5));
        float bill = clamp(dot(bn, ld), 0.0, 1.0);
        float onTower = smoothstep(0.23, 0.3, y) * (1.0 - smoothstep(0.66, 0.72, y));
        lit *= mix(1.0, 0.3 + 1.0 * bill, onTower);
        lit *= mix(1.0, 0.5 + 0.6 * bill, smoothstep(0.66, 0.74, y));
        // the column turns away from us at its sides, and is darker low down where it is thickest
        lit *= 1.0 - 0.35 * smoothstep(edge - 0.06, edge, abs(x)) * onTower;
        lit *= mix(0.6, 1.0, smoothstep(0.22, 0.5, y));
        vec3 cc = mix(uDark, uLit, clamp(lit, 0.0, 1.0)) * (0.85 + 0.3 * n2);
        // rain: grey veils hanging under the base, combed by the wind
        float veil = (1.0 - smoothstep(0.19, 0.23, y)) * (1.0 - smoothstep(0.4, 0.75, abs(x)));
        float shafts = smoothstep(0.2, 0.7, dsNoise(vec2(x * 5.0 + y * 1.0, 4.0)));
        float streak = dsNoise(vec2(x * 60.0 + y * 8.0, 0.5)) * 0.5 + 0.5;
        float rain = veil * shafts * (0.55 + 0.45 * streak) * smoothstep(0.0, 0.08, y + 0.02);
        // lightning: a bolt every few seconds somewhere under the cloud
        float slot = floor(uTime / 3.7);
        float when = fract(uTime / 3.7) * 3.7;
        float hit = step(0.35, dsHash12(vec2(slot, 3.0)));
        float flash = hit * (exp(-when * 9.0) + 0.6 * exp(-abs(when - 0.18) * 20.0));
        float bx = (dsHash12(vec2(slot, 7.0)) - 0.5) * 0.7;
        float jag = (dsNoise(vec2(y * 40.0, slot)) - 0.5) * 0.03 + (dsNoise(vec2(y * 130.0, slot + 9.0)) - 0.5) * 0.008;
        float bolt = (1.0 - smoothstep(0.0006, 0.0025, abs(x - bx - jag))) * step(y, 0.22) * flash;
        vec3 col = mix(uRain, cc, c);
        float alpha = max(c, rain * 0.9);
        col += vec3(0.75, 0.8, 1.0) * flash * 1.2 * exp(-sq((x - bx) / 0.3)) * (1.0 - smoothstep(0.3, 0.6, y)) * alpha;
        col += vec3(0.9, 0.92, 1.0) * bolt * 30.0;
        alpha = max(alpha, bolt);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(atmoFog(col, vViewPos * 0.3), clamp(alpha, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

function instanced(geometry, count, fill) {
  const g = new THREE.InstancedBufferGeometry();
  g.index = geometry.index;
  for (const k in geometry.attributes) g.setAttribute(k, geometry.attributes[k]);
  const a = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) a.set(fill(i), i * 2);
  g.setAttribute('aI', new THREE.InstancedBufferAttribute(a, 2));
  g.instanceCount = count;
  return g;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'desert-highway',
  title: 'Desert Highway',
  subtitle: 'An empty road running straight into the heat',
  swatch: ['#d08a52', '#6fa4dc'],
  seed: 2,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const light = window.matchMedia('(pointer: coarse)').matches;
    const key = rng.pick(['noon', 'golden', 'night', 'storm']);
    const P = MOODS[key];
    const sunDir = sunDirection(P.sunAz + rng.range(-6, 6), P.sunEl);
    const ox = rng.range(0, 1000);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: [P.sun, key === 'night' ? 0.05 : 1],
      glow: P.glow,
      horizonGlow: P.horizonGlow,
      fog: { density: P.fog[0], falloff: P.fog[1], base: 0, tint: P.haze },
      clouds: { ...P.clouds, wind: [0.002, 0.0006] },
      stars: P.stars ?? 0,
      milkyWay: P.milkyWay ?? 0,
      ...(P.moon ? { moon: { dir: sunDir, color: lin('#f4f0e4', 1.6), sizeDeg: 1.1, phase: 0 } } : {}),
    });

    const shared = {
      uSpeed: { value: SPEED },
      uSunLight: { value: new THREE.Color(...lin(P.sun, P.sunK)) },
      uSkyLight: { value: new THREE.Color(...lin(P.sky[0], P.sky[1])) },
      uBounce: { value: new THREE.Color(...lin(P.bounce[0], P.bounce[1])) },
      uSand: { value: new THREE.Color(...lin(P.sand)) },
      uScrubCol: { value: new THREE.Color(...lin(P.scrub)) },
      uAsphalt: { value: P.asphalt },
      uHeat: { value: P.heat },
      uPole: { value: new THREE.Vector3(POLE_X, POLE_GAP, POLE_H) },
      uLamps: { value: P.lamps },
      uCamLane: { value: new THREE.Vector3(LANE, 0.7, 1) },
      uCar: { value: new THREE.Vector4(-LANE, -2000, 0, 0) },
    };

    // --- the ground and the road: one big plane, finer near us ----------------------------------
    {
      const nx = light ? 90 : 140;
      const nz = light ? 120 : 180;
      const pos = [];
      const idx = [];
      for (let j = 0; j <= nz; j++) {
        const v = j / nz;
        const z = 60 - Math.pow(v, 2.4) * 16000;
        for (let i = 0; i <= nx; i++) {
          const u = (i / nx) * 2 - 1;
          pos.push(Math.sign(u) * Math.pow(Math.abs(u), 2.2) * 14000, 0, z);
        }
      }
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const a = j * (nx + 1) + i;
          idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      const floor = new THREE.Mesh(g, groundMaterial(atmo, shared));
      floor.frustumCulled = false;
      scene.add(floor);
    }

    // --- mesas and buttes on the horizon --------------------------------------------------------
    {
      const rockCols = P.rock.map((c) => lin(c));
      const clusters = [
        [-2200, -4200, 2400],
        [2800, -5200, 2600],
        [rng.range(-700, 700), -8200, 3000],
        [-5600, -7400, 2800],
        [6200, -3600, 2200],
      ];
      clusters.forEach(([cx, cz, size], ci) => {
        const mesas = [];
        const n = 2 + Math.floor(rng.next() * 3);
        for (let i = 0; i < n; i++) {
          const butte = rng.next() < 0.35;
          mesas.push({
            x: cx + rng.range(-0.3, 0.3) * size,
            z: cz + rng.range(-0.3, 0.3) * size,
            r: butte ? rng.range(70, 160) : rng.range(250, 650),
            s: rng.range(0.45, 0.9),
            a: rng.range(0, 3.14),
            h: (butte ? rng.range(140, 260) : rng.range(120, 300)) * (ci === 2 ? 1.4 : 1),
          });
        }
        const height = (x, z) => {
          let h = 0;
          for (const m of mesas) {
            const dx = x - m.x;
            const dz = z - m.z;
            const c = Math.cos(m.a);
            const s = Math.sin(m.a);
            const u = (dx * c - dz * s) / m.r;
            const v = (dx * s + dz * c) / (m.r * m.s);
            const d = Math.hypot(u, v) + fbm2(noise, x / 260 + ox, z / 260, 4) * 0.22 + fbm2(noise, x / 60, z / 60, 3) * 0.05;
            // flat cap, sheer cliff, then a skirt of talus
            const cap = 1 - smoothstep(0.96, 1.04, d);
            const skirt = 1 - smoothstep(1.02, 1.75, d);
            const hh = m.h * (0.6 * cap + 0.4 * skirt * skirt) * (1 + 0.03 * fbm2(noise, x / 40, z / 40, 2));
            h = Math.max(h, hh);
          }
          return h - 1.5;
        };
        const t = buildTerrain({
          atmo,
          size,
          segments: light ? 100 : 150,
          center: [cx, cz],
          height,
          albedo: (x, z, h, nx, ny) => {
            // red and cream beds in the cliffs, darker crust on the tops, pale talus
            const band = Math.sin(h * 0.09 + fbm2(noise, x / 300, z / 300, 2) * 2) * 0.5 + 0.5;
            const band2 = Math.sin(h * 0.31 + 1.3) * 0.5 + 0.5;
            const steep = 1 - smoothstep(0.55, 0.85, ny);
            const cliff = [0, 1, 2].map((k) => lerp(lerp(rockCols[0][k], rockCols[1][k], band), rockCols[2][k], smoothstep(0.75, 0.95, band2) * 0.7));
            const top = rockCols[3].map((v, k) => lerp(v, lin(P.scrub)[k], 0.3));
            const talus = rockCols[1].map((v, k) => lerp(v, lin(P.sand)[k], 0.45));
            const flat = h > 40 ? top : talus;
            return [0, 1, 2].map((k) => lerp(flat[k], cliff[k], steep));
          },
          sunDir,
          sun: lin(P.sun, P.sunK * 0.75),
          sky: lin(P.sky[0], P.sky[1] * 1.1),
          ground: lin(P.sand, P.sky[1] * 0.5),
          shadowSoftness: 6,
          aoStrength: 0.01,
        });
        const y = t.mesh.geometry.attributes.position;
        const all = t.mesh.geometry.index.array;
        const kept = [];
        for (let i = 0; i < all.length; i += 3) if (y.getY(all[i]) > 0.5 || y.getY(all[i + 1]) > 0.5 || y.getY(all[i + 2]) > 0.5) kept.push(all[i], all[i + 1], all[i + 2]);
        t.mesh.geometry.setIndex(kept);
        scene.add(t.mesh);
      });
    }
    if (P.storm) {
      P.stormAt = rng.range(-0.3, 0.3);
      P.sunX = sunDir.x || 0.01;
      scene.add(stormWall(atmo, P));
    }

    // --- poles and wires --------------------------------------------------------------------------
    const wood = lin(key === 'night' ? '#5a4a3a' : '#6a5440');
    const nPoles = 70;
    {
      const b = builder();
      b.lathe(0, 0, 0, [[0.16, 0], [0.14, POLE_H], [0.001, POLE_H + 0.05]], 7, wood, 0);
      b.box(0, POLE_H - 0.55, 0, 2.5, 0.14, 0.12, wood, 0);
      b.box(0, POLE_H - 1.7, 0, 1.4, 0.12, 0.1, wood, 0);
      for (const x of [-1.0, 0, 1.0]) b.lathe(x, x === 0 ? POLE_H - 0.48 + 0.07 : POLE_H - 0.48, 0, [[0.06, 0], [0.07, 0.1], [0.045, 0.14], [0.06, 0.2], [0.001, 0.22]], 6, lin('#3a6a5a'), 1);
      // braces
      b.rod([[-0.9, POLE_H - 0.55, 0.08], [0, POLE_H - 1.3, 0.08]], 0.025, lin('#3a3a3a'), 1, 0, 3);
      b.rod([[0.9, POLE_H - 0.55, 0.08], [0, POLE_H - 1.3, 0.08]], 0.025, lin('#3a3a3a'), 1, 0, 3);
      const g = instanced(b.geometry(), nPoles, (i) => [i, 0]);
      const m = new THREE.Mesh(g, propMaterial(atmo, shared, { repeat: [POLE_GAP, nPoles, 0], name: 'Poles' }));
      m.position.x = POLE_X;
      m.frustumCulled = false;
      scene.add(m);
    }
    {
      // the wires: thin ribbons from each pole to the next, always at least a pixel or so wide
      const pos = [];
      const q = [];
      const idx = [];
      const seg = 24;
      for (let w = 0; w < 3; w++) {
        const base = pos.length / 3;
        for (let i = 0; i <= seg; i++) for (const s of [-1, 1]) {
          pos.push(0, 0, 0);
          q.push(i / seg, s, w);
        }
        for (let i = 0; i < seg; i++) {
          const a = base + i * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const g0 = new THREE.BufferGeometry();
      g0.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g0.setAttribute('aW', new THREE.Float32BufferAttribute(q, 3));
      g0.setIndex(idx);
      const g = new THREE.InstancedBufferGeometry();
      g.index = g0.index;
      g.setAttribute('position', g0.attributes.position);
      g.setAttribute('aW', g0.attributes.aW);
      const a = new Float32Array(nPoles);
      for (let i = 0; i < nPoles; i++) a[i] = i;
      g.setAttribute('aI', new THREE.InstancedBufferAttribute(a, 1));
      g.instanceCount = nPoles;
      const m = new THREE.ShaderMaterial({
        name: 'Wires',
        uniforms: { ...atmo.uniforms, ...shared, uWire: { value: new THREE.Color(...lin(key === 'night' ? '#05060a' : '#1a1a1c')) } },
        vertexShader: /* glsl */ `
          uniform float uSpeed;
          uniform float uTime;
          attribute vec3 aW;
          attribute float aI;
          varying vec3 vViewPos;
          varying float vA;
          void main() {
            float gap = ${POLE_GAP.toFixed(1)};
            float count = ${nPoles.toFixed(1)};
            float behind = 2.0 * gap;
            float u = mod(aI * gap - uTime * uSpeed + behind, gap * count) - behind;
            float zA = -u;
            float zB = zA - gap;
            if (u > gap * (count - 3.0)) zB = zA; // the last pole has nothing to reach to
            float wx = ${POLE_X.toFixed(2)} + (aW.z - 1.0) * 1.0;
            float wy = ${(POLE_H - 0.3).toFixed(2)};
            float s = aW.x;
            vec3 P = vec3(wx, wy - 1.1 * 4.0 * s * (1.0 - s), mix(zA, zB, s));
            vec3 D = vec3(0.0, -1.1 * 4.0 * (1.0 - 2.0 * s), zB - zA);
            vec3 toCam = cameraPosition - P;
            float dist = length(toCam);
            vec3 side = cross(D, toCam);
            float sl = length(side);
            side = sl > 1e-5 ? side / sl : vec3(0.0, 1.0, 0.0);
            float px = dist * 0.0011;
            float w = max(0.011, px);
            vA = 0.011 / w;
            P += side * aW.y * w;
            vec4 mv = viewMatrix * vec4(P, 1.0);
            vViewPos = mv.xyz;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader:
          NOISE_GLSL +
          ATMO_GLSL +
          /* glsl */ `
          uniform vec3 uWire;
          varying vec3 vViewPos;
          varying float vA;
          void main() { gl_FragColor = vec4(atmoFog(uWire, vViewPos), clamp(vA, 0.0, 1.0)); }`,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // --- roadside: reflector posts, a blank old sign ----------------------------------------------
    {
      const b = builder();
      b.box(0, 0.55, 0, 0.1, 1.1, 0.06, lin('#d8d8d0'), 1);
      b.box(0, 0.95, 0.035, 0.07, 0.14, 0.01, lin('#ffb040'), 3, 3);
      const n = 40;
      for (const side of [-1, 1]) {
        const g = instanced(b.geometry(), n, (i) => [i, 0]);
        const m = new THREE.Mesh(g, propMaterial(atmo, shared, { repeat: [50, n, side > 0 ? 0 : 25], name: 'Posts' }));
        m.position.x = side * 4.9;
        m.frustumCulled = false;
        scene.add(m);
      }
    }
    {
      const b = builder();
      const board = lin(rng.pick(['#d8d0c0', '#c8b8a0', '#a8b8c0', '#d8c8a8']));
      for (const x of [-2.2, 2.2]) b.box(x, 2.4, 0.2, 0.22, 4.8, 0.22, wood, 0);
      b.box(0, 3.6, 0, 6.2, 2.6, 0.12, board, 4);
      b.box(0, 2.25, 0, 6.3, 0.12, 0.2, wood, 0);
      b.box(0, 4.95, 0, 6.3, 0.12, 0.2, wood, 0);
      b.box(0, 2.0, 0.3, 0.12, 4.0, 0.12, wood, 0);
      const n = 3;
      const g = instanced(b.geometry(), n, (i) => [i, 0]);
      const m = new THREE.Mesh(g, propMaterial(atmo, shared, { repeat: [rng.range(700, 900), n, rng.range(0, 300)], name: 'Sign' }));
      m.position.x = -9;
      m.rotation.y = 0.35;
      m.frustumCulled = false;
      scene.add(m);
    }

    // --- scrub ------------------------------------------------------------------------------------
    {
      const b = builder();
      const sage = lin(P.scrub);
      // a twiggy sage: grey stems fanning out from the root, each with narrow silvery leaves along its
      // outer half and a tuft at its tip
      const twig = lin('#6a6052');
      const silver = sage.map((v, k) => lerp(v, lin('#a8b494')[k], 0.55));
      const leafy = sage.map((v, k) => lerp(v, lin('#6e7c58')[k], 0.35));
      const nT = light ? 6 : 8;
      for (let i = 0; i < nT; i++) {
        const a = (i / nT) * 6.283 + rng.range(-0.35, 0.35);
        const out = rng.range(0.28, 0.6);
        const tip = [Math.cos(a) * out, rng.range(0.42, 0.78), Math.sin(a) * out];
        {
          // the stem: one thin card standing on edge, tapering to the tip
          const sx = -Math.sin(a);
          const sz = Math.cos(a);
          b.quad([Math.cos(a) * 0.04 - sx * 0.022, 0, Math.sin(a) * 0.04 - sz * 0.022], [Math.cos(a) * 0.04 + sx * 0.022, 0, Math.sin(a) * 0.04 + sz * 0.022], [tip[0] + sx * 0.007, tip[1], tip[2] + sz * 0.007], [tip[0] - sx * 0.007, tip[1], tip[2] - sz * 0.007], twig, 0);
        }
        const L = Math.hypot(...tip);
        const d = tip.map((v) => v / L);
        const side = [-d[2], 0, d[0]];
        const sl = Math.hypot(...side) || 1;
        for (const t of light ? [0.6, 0.85, 1.0] : [0.5, 0.68, 0.84, 1.0]) {
          const p = tip.map((v) => v * t);
          const sd = rng.sign();
          for (let j = 0; j < (t === 1.0 ? 2 : 1); j++) {
            // a leaf blade leaning out and up from the stem
            const ang = sd * rng.range(0.5, 1.1) * (j ? -1 : 1);
            const dir = [0, 1, 2].map((k) => d[k] * Math.cos(ang) + (side[k] / sl) * Math.sin(ang) + (k === 1 ? 0.35 : 0));
            const dl = Math.hypot(...dir);
            const len = rng.range(0.2, 0.32) * (t === 1.0 ? 1.15 : 1);
            const e = dir.map((v) => (v / dl) * len);
            const w = rng.range(0.05, 0.075);
            const n = [-e[2], 0, e[0]].map((v) => (v / (Math.hypot(e[0], e[2]) || 1)) * w);
            const base = leafy.map((v) => v * rng.range(0.72, 0.95));
            const hi = silver.map((v) => v * rng.range(0.95, 1.2));
            b.quad([p[0] - n[0], p[1], p[2] - n[2]], [p[0] + n[0], p[1], p[2] + n[2]], [p[0] + e[0] + n[0] * 0.4, p[1] + e[1], p[2] + e[2] + n[2] * 0.4], [p[0] + e[0] - n[0] * 0.4, p[1] + e[1], p[2] + e[2] - n[2] * 0.4], base, 2, 0, [base, base, hi, hi]);
          }
        }
      }
      const nx = light ? 28 : 36;
      const nz = light ? 48 : 62;
      const g = instanced(b.geometry(), nx * nz, (i) => [(i % nx) - nx / 2, Math.floor(i / nx)]);
      const m = new THREE.Mesh(g, propMaterial(atmo, shared, { bush: true, name: 'Scrub' }));
      m.frustumCulled = false;
      scene.add(m);
    }

    // --- a car coming the other way, and a tumbleweed ---------------------------------------------
    {
      const b = builder();
      const paint = lin(rng.pick(['#8a2a22', '#2a5a6a', '#d8ccb0', '#3a3a40', '#6a7a3a', '#b86a2a']));
      const chrome = lin('#b8b8b8');
      const glass = [0.02, 0.025, 0.03];
      // a long old sedan, nose towards +z
      b.box(0, 0.62, 0, 1.86, 0.62, 5.2, paint, 5);
      b.box(0, 0.34, 2.62, 1.9, 0.16, 0.12, chrome, 5);
      b.box(0, 0.34, -2.62, 1.9, 0.16, 0.12, chrome, 5);
      b.quad([-0.82, 0.93, 0.9], [0.82, 0.93, 0.9], [0.72, 1.38, 0.2], [-0.72, 1.38, 0.2], glass, 5);
      b.quad([0.82, 0.93, -1.3], [-0.82, 0.93, -1.3], [-0.72, 1.38, -0.8], [0.72, 1.38, -0.8], glass, 5);
      b.quad([-0.72, 1.38, 0.2], [0.72, 1.38, 0.2], [0.72, 1.38, -0.8], [-0.72, 1.38, -0.8], paint, 5);
      for (const s of [-1, 1]) b.quad([s * 0.82, 0.93, s > 0 ? 0.9 : -1.3], [s * 0.82, 0.93, s > 0 ? -1.3 : 0.9], [s * 0.72, 1.38, s > 0 ? -0.8 : 0.2], [s * 0.72, 1.38, s > 0 ? 0.2 : -0.8], glass, 5);
      for (const [x, z] of [[-0.95, 1.6], [0.95, 1.6], [-0.95, -1.6], [0.95, -1.6]]) {
        b.at(x, 0.34, z, 0, 0, Math.PI / 2);
        b.lathe(0, -0.13, 0, [[0.001, 0], [0.34, 0.01], [0.34, 0.25], [0.001, 0.26]], 10, lin('#141414'), 1);
        b.home();
      }
      for (const x of [-0.62, 0.62]) {
        b.box(x, 0.68, 2.61, 0.3, 0.16, 0.02, lin('#fff0d0'), 3, 5);
        b.box(x * 1.2, 0.72, -2.61, 0.25, 0.12, 0.02, lin('#ff2010'), 3, 2);
      }
      const carGeom = b.geometry();
      const car = new THREE.Mesh(carGeom, propMaterial(atmo, shared, { name: 'Car' }));
      car.frustumCulled = false;
      scene.add(car);
      // its upside-down double in the mirage, far off on a hot day
      const fade = { value: 0 };
      const ghost = new THREE.Mesh(carGeom, propMaterial(atmo, shared, { name: 'CarMirage', fade }));
      ghost.scale.y = -1;
      ghost.renderOrder = 5;
      ghost.frustumCulled = false;
      if (P.heat > 0) scene.add(ghost);
      // its lamps as soft glows at night
      let glow = null;
      if (P.lamps) {
        const gg = new THREE.BufferGeometry();
        gg.setAttribute('position', new THREE.Float32BufferAttribute([-0.62, 0.68, 2.65, 0.62, 0.68, 2.65], 3));
        glow = new THREE.Points(
          gg,
          new THREE.ShaderMaterial({
            name: 'CarGlow',
            uniforms: { uScale: { value: 800 } },
            vertexShader: /* glsl */ `
              uniform float uScale;
              varying float vK;
              void main() {
                vec4 mv = modelViewMatrix * vec4(position, 1.0);
                float px = 2.2 * uScale / max(-mv.z, 1.0);
                gl_PointSize = clamp(px, 5.0, 220.0);
                vK = clamp(px / 3.0, 0.4, 1.0);
                gl_Position = projectionMatrix * mv;
              }`,
            fragmentShader: /* glsl */ `
              varying float vK;
              void main() {
                vec2 q = gl_PointCoord - 0.5;
                float r = dot(q, q) * 4.0;
                if (r > 1.0) discard;
                float core = exp(-r * 18.0) * 6.0 + exp(-r * 4.0) * 0.8;
                gl_FragColor = vec4(vec3(1.0, 0.92, 0.78) * core * (1.0 - r) * vK, 1.0);
              }`,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        glow.frustumCulled = false;
        car.add(glow);
      }
      const cycle = 2900;
      const rel = SPEED + 27;
      addUpdater((t, cam, h) => {
        const z = -2700 + ((t * rel + 1900) % cycle);
        car.position.set(-LANE, 0, z);
        car.visible = z < 40;
        ghost.position.set(-LANE, -0.05, z);
        fade.value = P.heat * 0.55 * smoothstep(60, 220, -z) * (1 - smoothstep(1800, 2400, -z));
        ghost.visible = fade.value > 0.01;
        shared.uCar.value.set(-LANE, z + 2.6, P.lamps && car.visible ? 1 : 0, 0);
        if (glow) glow.material.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360));
      });
    }
    {
      const b = builder();
      const straw = lin(key === 'night' ? '#6a5a44' : '#a88a5a');
      for (let i = 0; i < (light ? 36 : 60); i++) {
        const a0 = rng.range(0, 6.283);
        const e0 = rng.range(-1.2, 1.2);
        const pts = [];
        for (let k = 0; k < 4; k++) {
          const a = a0 + k * 0.45;
          const e = e0 + k * rng.range(-0.3, 0.3);
          const r = 0.42 * rng.range(0.8, 1.05);
          pts.push([Math.cos(a) * Math.cos(e) * r, Math.sin(e) * r, Math.sin(a) * Math.cos(e) * r]);
        }
        b.rod(pts, 0.012, straw.map((v) => v * rng.range(0.75, 1.2)), 0, 0, 3);
      }
      const weed = new THREE.Mesh(b.geometry(), propMaterial(atmo, shared, { name: 'Tumbleweed' }));
      weed.frustumCulled = false;
      scene.add(weed);
      const windSide = rng.sign();
      addUpdater((t) => {
        // every 20 seconds one bounds across the road ahead of us on the wind
        const period = 20;
        const k = Math.floor(t / period);
        const f = (t % period) / period;
        const ahead = period * 0.5 * SPEED + 25 + ((k * 37) % 45); // it crosses the road this far ahead of us
        const x = windSide * lerp(-45, 45, f);
        const z = -(ahead - (t % period) * SPEED);
        const hop = Math.abs(Math.sin(t * 2.6 + k)) * 0.7 * (0.6 + 0.4 * Math.sin(t * 0.7));
        weed.position.set(x, 0.42 + hop, z);
        weed.rotation.set(0, 0, -windSide * t * 3.2);
        weed.visible = z < 10;
      });
    }

    const narrow = 1 - clamp((camera.aspect - 0.6) / 0.9, 0, 1);
    return {
      post: {
        exposure: P.exposure,
        bloom: key === 'night' ? [0.6, 0.6, 1.0] : [0.25, 0.45, 2.4],
        ...(P.rays ? { godRays: { strength: P.rays, threshold: 3, tint: P.sun } } : {}),
        vignette: 0.32,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const drift = Math.sin(t * 0.045) * 0.35 + Math.sin(t * 0.11) * 0.08;
        const bump = Math.sin(t * 7.3) * 0.004 + Math.sin(t * 2.1) * 0.006;
        pos.set(LANE + drift, 1.35 + bump, 0);
        target.set(LANE * 0.4 + drift * 0.5 + Math.sin(t * 0.03) * 6, 1.35 - 10 - narrow * 9, -600);
      },
    };
  },
};
