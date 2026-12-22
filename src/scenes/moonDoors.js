import * as THREE from 'three';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { beamUniforms, beamsGlsl } from '../beams.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { DEG, clamp, fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A ruined stone circle on a moor at night. Its doorways still stand, and each one opens on another
// time and place: noon in a meadow, sunset at sea, the bottom of a lagoon. Their daylight falls out
// across the old paving, and a little of their weather drifts through.

const PLAZA = 37;

const PALETTES = [
  {
    // clear blue night
    zenith: '#0a1438', horizon: '#3a5490', ground: '#070a18', haze: '#38508c', moon: ['#e4ecff', 1.0], moonlight: ['#a4bcff', 0.62], sky: ['#40569c', 0.2],
    stone: '#76788a', moss: '#3c5a3c', grass: '#2c4a40', grassTip: '#5c8478', grade: { contrast: 1.08, saturation: 1.08, lift: '#060a1a' },
  },
  {
    // violet, with a rose moon
    zenith: '#160c3c', horizon: '#5c3c84', ground: '#0a0618', haze: '#50407c', moon: ['#ffd8dc', 0.95], moonlight: ['#cca4e8', 0.58], sky: ['#50408c', 0.22],
    stone: '#807488', moss: '#44563c', grass: '#34405a', grassTip: '#74689c', grade: { contrast: 1.08, saturation: 1.06, lift: '#0c0618' },
  },
  {
    // green dusk under a copper moon
    zenith: '#06222c', horizon: '#3c7470', ground: '#050e10', haze: '#33625f', moon: ['#ffd8a4', 0.95], moonlight: ['#b4d4b4', 0.52], sky: ['#30605f', 0.24],
    stone: '#767c70', moss: '#4a6438', grass: '#28503c', grassTip: '#789058', grade: { contrast: 1.08, saturation: 1.05, lift: '#04100e' },
  },
];

// What lies beyond a doorway: the colour of its daylight, how high its sun stands, and what blows out.
const WORLDS = {
  meadow: { sun: ['#fff0c0', 2.7], el: [27, 33], drift: ['#fff4b8', 0.9], fall: 0.25 },
  sea: { sun: ['#ff8848', 3.1], el: [15, 19], drift: ['#ffb070', 0.8], fall: 0.1, show: 0.4 },
  snow: { sun: ['#ffc8cc', 2.4], el: [23, 29], drift: ['#f4f8ff', 1.4], fall: 0.9, show: 0.8 },
  autumn: { sun: ['#ffae38', 2.9], el: [24, 30], drift: ['#ff8a28', 1.3], fall: 1.0, show: 0.55 },
  stars: { sun: ['#9a74ff', 2.6], el: [24, 32], drift: ['#c8b4ff', 1.6], fall: -0.3, show: 0.6 },
  blossom: { sun: ['#ffb4cc', 2.6], el: [25, 31], drift: ['#ff9cc0', 1.3], fall: 0.7 },
  lagoon: { sun: ['#48e4dc', 2.4], el: [30, 38], drift: ['#a4fff4', 1.2], fall: -0.6 },
};

const siteGlsl = (doors) => NOISE_GLSL + ATMO_GLSL + beamsGlsl(doors) + /* glsl */ `
uniform vec3 uMoonDir2;
uniform vec3 uMoonLight;
uniform vec3 uSkyLight;
uniform sampler2D uShadow;
uniform mat4 uShadowMat;

float moonShadow(vec3 p) {
  vec3 s = (uShadowMat * vec4(p, 1.0)).xyz;
  if (abs(s.x - 0.5) > 0.49 || abs(s.y - 0.5) > 0.49 || s.z > 1.0) return 1.0;
  float a = dsHash12(gl_FragCoord.xy) * 6.2831853;
  vec2 r = vec2(cos(a), sin(a)) * 0.0011;
  float l = 0.0;
  l += step(s.z, texture2D(uShadow, s.xy + r).r);
  l += step(s.z, texture2D(uShadow, s.xy - r).r);
  l += step(s.z, texture2D(uShadow, s.xy + vec2(-r.y, r.x) * 0.55).r);
  l += step(s.z, texture2D(uShadow, s.xy - vec2(-r.y, r.x) * 0.55).r);
  return l * 0.25;
}

// Light spilling from each doorway in all directions, besides its sunbeam.
vec3 doorGlow(vec3 p, vec3 n) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < BEAMS; i++) {
    vec3 d = uBeamSill[i] + vec3(0.0, uBeamSize[i].y * 0.45, 0.0) - p;
    float area = uBeamSize[i].x * uBeamSize[i].y;
    float d2 = dot(d, d);
    float inv = inversesqrt(max(d2, 0.01));
    float front = smoothstep(-0.1, 0.45, -dot(d, uBeamN[i]) * inv);
    sum += uBeamCol[i] * area * front * max(dot(n, d) * inv * 0.75 + 0.25, 0.0) / (area * 1.6 + d2 * 2.6);
  }
  return sum * 0.42;
}

vec3 siteLight(vec3 p, vec3 n) {
  float up = n.y * 0.5 + 0.5;
  vec3 l = uSkyLight * (0.25 + 0.75 * up);
  float nl = max(dot(n, uMoonDir2), 0.0);
  if (nl > 0.0) l += uMoonLight * nl * moonShadow(p + n * 0.12);
  return l + doorGlow(p, n) + beamLight(p, n, 0.1);
}

vec3 siteAir(vec3 col, vec3 p, vec3 viewPos) {
  vec3 rd = p - cameraPosition;
  float dist = max(length(rd), 1e-3);
  return atmoFog(col, viewPos) + beamAir(cameraPosition, rd / dist, dist);
}
`;

const SOLID_VS = /* glsl */ `
attribute vec3 color;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec3 vV;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vP = w.xyz;
  vN = mat3(modelMatrix) * normal;
  vC = color;
  vec4 mv = viewMatrix * w;
  vV = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const STONE_FS = /* glsl */ `
uniform vec3 uBounce;
uniform vec3 uMoss;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec3 vV;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  float px = length(fwidth(vP));
  float near = 1.0 - smoothstep(0.1, 0.5, px);
  float a = dsNoise3(vP * 0.8);
  float b = dsNoise3(vP * 2.7 + 5.0);
  float pit = mix(0.5, dsNoise3(vP * 9.0), near);
  vec3 alb = vC * (0.5 + 0.55 * a + 0.3 * b) * (0.78 + 0.44 * pit);
  alb *= 1.0 - 0.45 * smoothstep(0.62, 0.78, dsNoise3(vP * vec3(1.6, 0.35, 1.6) + 20.0)); // rain streaks
  float moss = smoothstep(0.45, 0.75, a * 0.7 + b * 0.3 + n.y * 0.35 - 0.05 + 0.2 * smoothstep(3.0, 0.0, vP.y));
  alb = mix(alb, uMoss * (0.55 + 0.7 * pit), moss * 0.8);
  // a rough face: tilt the normal by the noise around it
  vec3 g = vec3(dsNoise3(vP * 3.1 + 11.0), dsNoise3(vP * 3.1 + 31.0), dsNoise3(vP * 3.1 + 51.0)) - 0.5;
  vec3 nn = n + g * 0.6 * near;
  nn /= max(length(nn), 1e-3);
  vec3 light = siteLight(vP, nn);
  // the bright paving throws some of it back up at the faces turned to us
  float open = max(dot(nn, normalize(vec3(-vP.x, 6.0 - vP.y * 0.6, 14.0 - vP.z))), 0.0);
  light += uBounce * (0.25 + 0.75 * open) * (0.35 + 0.65 * exp(-max(vP.y, 0.0) * 0.07));
  gl_FragColor = vec4(siteAir(alb * light, vP, vV), 1.0);
}`;

const GROUND_FS = /* glsl */ `
uniform vec3 uStone;
uniform vec3 uMoss;
uniform vec3 uGrass;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec3 vV;
void main() {
  vec3 n = vN / max(length(vN), 1e-4);
  float r = length(vP.xz);
  float px = max(length(fwidth(vP.xz)), 0.01);
  float n1 = dsNoise(vP.xz * 0.23);
  float n2 = dsNoise(vP.xz * 1.1 + 7.0);
  float n3 = dsNoise(vP.xz * 4.3 + 3.0);
  vec3 turf = uGrass * (0.35 + 0.5 * n1 + 0.45 * n2) * (0.7 + 0.5 * n3);
  vec3 alb = turf;
  float wet = 0.0;
  if (r < ${(PLAZA + 1).toFixed(1)}) {
    // rings of flagstones round a central disc
    const float W = 2.9;
    float ring = floor(r / W);
    float a = r < 1e-3 ? 0.0 : atan(vP.z, vP.x);
    float count = max(floor((ring + 0.5) * W * 6.2831853 / 3.9), 1.0);
    float u = (a / 6.2831853 + 0.5 + dsHash12(vec2(ring, 2.0))) * count;
    float id = mod(floor(u), count);
    float fu = fract(u);
    float fr = r / W - ring;
    float along = min(fu, 1.0 - fu) * (r * 6.2831853 / count);
    float gap = min(min(fr, 1.0 - fr) * W, ring < 0.5 ? 9.0 : along) + (n2 - 0.5) * 0.14;
    float joint = smoothstep(0.05, 0.13 + px, gap);
    float h = dsHash12(vec2(id, ring + 11.0));
    float h2 = dsHash12(vec2(id + 5.0, ring + 23.0));
    vec3 slab = uStone * (0.5 + 0.5 * h) * (0.6 + 0.4 * n2 + 0.3 * n3);
    // carved bands on two of the rings
    float carve = ring == 4.0 || ring == 8.0 ? smoothstep(0.09 + px, 0.03, abs(abs(fr - 0.5) - 0.3) * W) : 0.0;
    slab *= 1.0 - 0.45 * carve;
    float gone = step(0.93 - 0.35 * smoothstep(20.0, 37.0, r) * n1, h2);
    float green = max(1.0 - joint, gone);
    green = max(green, smoothstep(0.5, 0.8, n1 * 0.75 + n2 * 0.4 + 0.25 * smoothstep(24.0, 38.0, r) - 0.1) * 0.85);
    green = max(green, smoothstep(${(PLAZA - 1).toFixed(1)}, ${PLAZA.toFixed(1)}, r + (n2 - 0.5) * 3.0));
    alb = mix(slab, uMoss * (0.3 + 0.7 * n3) * (0.6 + 0.6 * n1), green);
    vec3 tilt = vec3(h - 0.5, 0.0, h2 - 0.5) * 0.045 + vec3(n3 - 0.5, 0.0, n2 - 0.5) * 0.03;
    n = normalize(n + tilt * (1.0 - green));
    wet = (1.0 - green) * smoothstep(0.35, 0.7, dsNoise(vP.xz * 0.13 + 40.0) * 0.8 + 0.25 * h);
  }
  vec3 col = alb * siteLight(vP, n);
  vec3 rd = normalize(vP - cameraPosition);
  if (wet > 0.01) {
    // rain-dark stone gives back the moon and the shape of each doorway
    vec3 m = reflect(rd, n);
    float fres = 0.05 + 0.6 * pow(clamp(1.0 + dot(rd, n), 0.0, 1.0), 4.0);
    vec3 back = atmoBase(vec3(m.x, max(m.y, 0.02), m.z)) * 0.55;
    back += uMoonLight * 6.0 * pow(max(dot(m, uMoonDir2), 0.0), 90.0);
    for (int i = 0; i < BEAMS; i++) {
      float ln = dot(m, uBeamN[i]);
      if (ln > -0.02) continue;
      float t = dot(uBeamSill[i] - vP, uBeamN[i]) / ln;
      if (t <= 0.0) continue;
      vec3 q = vP + m * t - uBeamSill[i];
      float blur = 0.25 + t * 0.09;
      float d = archShape(vec2(q.x * uBeamN[i].z - q.z * uBeamN[i].x, q.y), uBeamSize[i].x, uBeamSize[i].y);
      back += uBeamCol[i] * 0.55 * (1.0 - smoothstep(-blur, blur, d));
    }
    col = mix(col, col * 0.6, wet) + back * fres * wet;
  }
  gl_FragColor = vec4(siteAir(col, vP, vV), 1.0);
}`;

// The other side of a doorway, drawn from the line of sight alone. x runs across the opening, y up
// from the sill and z away from us; a layer at depth D shifts against the frame as we move.
// Each door gets a shader with its own place in it and nothing else: one shader holding all seven
// took a graphics driver over four seconds to build, seven small ones are built side by side.
const PORTAL_HEAD = /* glsl */ `
uniform float uSeed;
uniform vec3 uSunL;
uniform vec3 uSunC;
uniform vec3 uT;
uniform vec3 uNrm;
uniform vec2 uSize;
varying vec3 vP;
varying vec3 vV;
varying vec2 vQ;

float ridge(float x, float s) {
  float a = 1.0 - abs(dsNoise(vec2(x, s)) * 2.0 - 1.0);
  float b = 1.0 - abs(dsNoise(vec2(x * 2.3, s + 9.0)) * 2.0 - 1.0);
  float c = dsNoise(vec2(x * 7.0, s + 17.0));
  return a * 0.6 + b * 0.28 + c * 0.12;
}
float roll(float x, float s) { return dsNoise(vec2(x, s)) * 0.65 + dsNoise(vec2(x * 2.6, s + 4.0)) * 0.25 + dsNoise(vec2(x * 9.0, s + 8.0)) * 0.1; }

vec3 cloudy(vec3 rd, vec3 low, vec3 high, vec3 cloud, float cover) {
  float y = max(rd.y, 0.0);
  vec3 c = mix(low, high, 1.0 - exp(-y * 5.5));
  vec2 uv = rd.xz / (y + 0.22) * 1.3 + uSeed + vec2(uTime * 0.012, 0.0);
  float k = smoothstep(cover, cover + 0.25, dsFbm(uv));
  return mix(c, cloud, k * smoothstep(0.0, 0.12, y) * 0.9);
}
vec3 sunIn(vec3 rd, float tight) {
  float s = max(dot(rd, uSunL), 0.0);
  return uSunC * (0.12 * pow(s, tight) + 0.3 * pow(s, tight * 16.0) + 3.0 * smoothstep(0.9992, 0.9995, s));
}
vec2 at(vec3 q, vec3 rd, float D) { return q.xy + rd.xy / rd.z * D; }
`;

const VIEWS = {
  meadow: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 col = cloudy(rd, vec3(0.42, 0.68, 0.92), vec3(0.06, 0.24, 0.72), vec3(1.05, 1.02, 0.98), 0.5) + sunIn(rd, 14.0) * 0.6;
  vec2 p = at(q, rd, 900.0);
  col = mix(vec3(0.30, 0.46, 0.62), col, smoothstep(-2.0, 2.0, p.y - 130.0 * roll(p.x * 0.004, uSeed) - 20.0));
  p = at(q, rd, 260.0);
  float h = 44.0 * roll(p.x * 0.011, uSeed + 3.0) - 6.0;
  if (p.y < h + 5.0) {
    // fields, hedges and round trees, sunlit from above
    float wood = smoothstep(0.52, 0.58, dsNoise(p * vec2(0.05, 0.16) + 3.0) * 0.76 + dsNoise(p * 0.5) * 0.17 + dsNoise(p * vec2(1.3, 1.7)) * 0.12);
    vec3 field = mix(vec3(0.24, 0.44, 0.12), vec3(0.52, 0.56, 0.16), step(0.55, dsHash12(floor(p * vec2(0.035, 0.12) + 9.0))));
    field = mix(field * (0.8 + 0.4 * dsNoise(p * vec2(0.3, 1.2))), vec3(0.05, 0.17, 0.06) * (0.5 + 1.3 * dsNoise(p * vec2(0.6, 0.9) + 5.0)), wood);
    field = mix(field, vec3(0.36, 0.54, 0.62), 0.24);
    float tops = h + 4.0 * smoothstep(0.55, 0.75, dsNoise(vec2(p.x * 0.05, 7.0))) * dsNoise(vec2(p.x * 0.6, 2.0));
    col = mix(field, col, smoothstep(-0.5, 0.5, p.y - tops));
  }
  p = at(q, rd, 90.0);
  h = 17.0 * roll(p.x * 0.03, uSeed + 6.0) - 6.0;
  if (p.y < h + 0.4) col = mix(vec3(0.24, 0.46, 0.08) * (0.55 + 0.5 * dsNoise(p * vec2(0.3, 0.8)) + 0.5 * dsNoise(p * vec2(1.6, 3.4))) * (0.65 + 0.5 * smoothstep(-9.0, 0.0, p.y - h)), col, smoothstep(-0.4, 0.4, p.y - h));
  if (rd.y < -0.004) {
    float t = (q.y + 0.2) / -rd.y;
    if (t * rd.z < 90.0) {
      vec2 g = vec2(q.x + rd.x * t, rd.z * t);
      vec3 grass = vec3(0.22, 0.42, 0.06) * (0.45 + 0.6 * dsNoise(g * vec2(1.4, 0.7)) + 0.6 * dsNoise(g * vec2(7.0, 2.6)));
      vec2 c = floor(g * 1.6);
      float f = dsHash12(c + uSeed);
      float dotty = smoothstep(0.34, 0.2, length(fract(g * 1.6) - 0.5)) * step(0.72, f) * (1.0 - smoothstep(20.0, 60.0, t));
      // a path worn through it, wandering off towards the hills
      float way = g.x - 2.6 * sin(g.y * 0.11 + uSeed) * smoothstep(0.0, 26.0, g.y);
      float path = 1.0 - smoothstep(0.55, 1.05, abs(way) + (dsNoise(g * 1.7) - 0.5) * 0.7);
      grass = mix(grass, f > 0.9 ? vec3(1.2, 0.9, 0.2) : f > 0.81 ? vec3(1.1, 1.05, 0.95) : vec3(0.95, 0.2, 0.16), dotty * (1.0 - path));
      grass = mix(grass, vec3(0.74, 0.58, 0.36) * (0.7 + 0.5 * dsNoise(g * vec2(5.0, 3.0))), path * 0.85);
      col = mix(grass, col, smoothstep(50.0, 90.0, t * rd.z) * 0.75);
    }
  }
  // one old tree standing in it
  p = at(q, rd, 52.0) - vec2(uSunL.x > 0.0 ? -8.0 : 8.0, 0.0);
  vec2 k = (p - vec2(0.0, 8.4)) * vec2(0.82, 1.0);
  float puff = length(k) + (dsNoise(p * 0.8 + 3.0) - 0.5) * 2.8 + (dsNoise(p * 2.6) - 0.5) * 1.3;
  float shade = 1.0 - smoothstep(0.5, 1.0, length((p - vec2(0.0, -0.1)) * vec2(0.17, 1.3)));
  col *= 1.0 - 0.5 * shade * step(p.y, 1.0);
  col = mix(col, vec3(0.15, 0.10, 0.06), (1.0 - smoothstep(0.30, 0.42, abs(p.x) - 0.16 * max(1.5 - p.y, 0.0))) * step(-0.3, p.y) * step(p.y, 7.0));
  vec3 leaf = mix(vec3(0.04, 0.15, 0.05), vec3(0.36, 0.56, 0.12), clamp(0.42 + dot(k, vec2(uSunL.x > 0.0 ? 0.07 : -0.07, 0.11)) + (dsNoise(p * 1.7 + 9.0) - 0.5) * 0.9 + (dsNoise(p * 6.0) - 0.5) * 0.6, 0.0, 1.0));
  return mix(col, leaf, 1.0 - smoothstep(4.2, 4.5, puff));
}
`,
  sea: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 r = rd;
  bool water = rd.y < 0.0;
  float z = 0.0;
  if (water) {
    float t = (q.y + 1.5) / max(-rd.y, 1e-3);
    vec2 g = vec2(q.x + rd.x * t, rd.z * t);
    z = clamp(t / 400.0, 0.0, 1.0);
    float w = dsNoise(g * vec2(0.16, 0.5) + vec2(0.0, uTime * 0.7)) + 0.5 * dsNoise(g * vec2(0.5, 1.3) - vec2(uTime * 0.4, uTime * 0.9));
    r.y = -rd.y + (w - 0.75) * 0.16 * (1.0 - 0.6 * z);
    r.x += (w - 0.75) * 0.05;
    r = normalize(r);
  }
  float y = max(r.y, 0.0);
  vec3 col = mix(vec3(1.25, 0.52, 0.20), mix(vec3(0.82, 0.28, 0.36), vec3(0.18, 0.16, 0.44), smoothstep(0.2, 0.75, y)), smoothstep(0.0, 0.26, y));
  float k = smoothstep(0.44, 0.72, dsFbm(vec2(r.x / max(r.z, 0.05) * 1.6 + uSeed, y * 9.0 + uTime * 0.01)));
  col = mix(col, mix(vec3(1.4, 0.55, 0.28), vec3(0.42, 0.18, 0.34), smoothstep(0.0, 0.5, y)), k * 0.7);
  col += sunIn(r, 7.0) * (water ? 0.8 : 1.0);
  if (water) col = col * 0.62 * mix(vec3(0.75, 0.8, 1.0), vec3(1.0), z);
  return col;
}
`,
  snow: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 col = cloudy(rd, vec3(0.95, 0.56, 0.54), vec3(0.16, 0.24, 0.58), vec3(1.1, 0.8, 0.8), 0.55) + sunIn(rd, 9.0);
  for (int i = 0; i < 3; i++) {
    float f = float(i);
    vec2 p = at(q, rd, 1400.0 - 420.0 * f);
    float k = 0.0046 + 0.0036 * f;
    float base = 10.0 - 12.0 * f;
    float tall = 400.0 - 150.0 * f;
    float r0 = ridge(p.x * k + uSeed, f * 7.0);
    float h = base + tall * r0 * r0;
    if (p.y < h + 1.0) {
      // spurs run down from the crest: one side takes the sun, the other stays blue
      float down = (h - p.y) / tall;
      float x = p.x * k + (dsNoise(vec2(p.x * k * 7.0, down * 9.0 + f)) - 0.5) * 0.12 + (dsNoise(vec2(p.x * k * 23.0, down * 26.0 + f)) - 0.5) * 0.04;
      float slope = ridge(x + 0.03, uSeed + f * 7.0 + down * 1.2) - ridge(x - 0.03, uSeed + f * 7.0 + down * 1.2);
      float lit = smoothstep(-0.05, 0.09, slope * (uSunL.x > 0.0 ? -1.0 : 1.0));
      vec3 snow = mix(vec3(0.12, 0.20, 0.50), vec3(1.15, 0.66, 0.54), lit);
      snow = mix(snow, vec3(0.13, 0.11, 0.18), smoothstep(0.58, 0.72, dsNoise(vec2(x * 18.0, down * 14.0))) * 0.55);
      snow = mix(snow, vec3(0.70, 0.48, 0.60), clamp(0.32 - 0.12 * f + 0.5 * smoothstep(0.35, 1.0, down), 0.0, 1.0));
      col = mix(snow, col, smoothstep(-0.6, 0.6, p.y - h));
    }
  }
  if (rd.y < -0.004) {
    float t = (q.y + 0.2) / -rd.y;
    vec2 g = vec2(q.x + rd.x * t, rd.z * t);
    vec3 snow = mix(vec3(0.30, 0.38, 0.70), vec3(1.0, 0.74, 0.74), dsNoise(g * vec2(0.12, 0.28)) * 0.7 + 0.3 * dsNoise(g * 0.9));
    col = mix(snow, col, smoothstep(60.0, 260.0, t));
  }
  // firs with snow on their shoulders
  for (int i = 1; i >= 0; i--) {
    float f = float(i);
    vec2 p = at(q, rd, 34.0 + 34.0 * f);
    float w = 6.5 + 1.5 * f;
    float id = floor(p.x / w + uSeed + f * 0.4);
    float x = (fract(p.x / w + uSeed + f * 0.4) - 0.5) * w + (dsHash12(vec2(id, f + 3.0)) - 0.5) * 2.4;
    float h = (4.5 + 5.0 * dsHash12(vec2(id, f + 8.0))) * step(0.42, dsHash12(vec2(id, f + 1.0)));
    float up = h > 0.0 ? clamp((h - p.y) / h, 0.0, 1.0) : 0.0;
    float tier = fract(up * 6.0);
    float wide = h * 0.27 * up * (0.62 + 0.38 * tier) + (dsNoise(p * 5.0) - 0.5) * 0.22;
    float fir = smoothstep(0.0, 0.09 + 0.05 * f, wide - abs(x)) * step(-0.35, p.y) * step(p.y, h);
    vec3 needles = mix(vec3(0.05, 0.10, 0.17), vec3(1.0, 0.84, 0.88), smoothstep(0.45, 0.05, tier + (dsNoise(p * 3.0) - 0.5) * 0.7) * 0.8);
    col = mix(col, mix(needles, vec3(0.50, 0.46, 0.70), 0.04 + 0.16 * f), fir);
  }
  return col;
}
`,
  autumn: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 col = mix(vec3(1.15, 0.72, 0.27), vec3(0.82, 0.52, 0.26), smoothstep(0.0, 0.6, rd.y)) + sunIn(rd, 6.0);
  for (int i = 4; i >= 0; i--) {
    float f = float(i);
    float D = 6.0 + 9.0 * f * (1.0 + 0.3 * f);
    vec2 p = at(q, rd, D);
    vec3 air = vec3(1.0, 0.60, 0.21) * (0.03 + 0.16 * f);
    float top = 9.0 + 3.5 * f;
    // leaves overhead
    float l = dsNoise(p * 0.55 + f * 9.0 + uSeed) * 0.56 + dsNoise(p * 1.9 + f * 3.0) * 0.28 + dsNoise(p * 7.0 + f * 5.0) * 0.16;
    float leafy = smoothstep(0.62, 0.65 + 0.01 * f, l + smoothstep(top * 0.4, top * 1.3, p.y) * 0.45 - 0.12);
    // trunks
    float cell = 3.6 + 0.5 * f;
    float id = floor(p.x / cell + uSeed);
    float x = (fract(p.x / cell + uSeed) - 0.5) * cell + (dsHash12(vec2(id, f)) - 0.5) * cell * 0.6 + sin(p.y * 0.25 + id) * 0.18;
    float wide = 0.2 + 0.24 * dsHash12(vec2(id + 7.0, f));
    float trunk = 1.0 - smoothstep(wide - 0.05, wide + 0.02 + 0.01 * f, abs(x));
    vec3 bark = mix(vec3(0.10, 0.055, 0.035), vec3(0.62, 0.34, 0.12), smoothstep(0.0, wide, x) * 0.7);
    col = mix(col, bark * (1.0 - 0.13 * f) + air, trunk * 0.96);
    vec3 leaf = mix(vec3(0.78, 0.12, 0.03), vec3(1.25, 0.62, 0.08), clamp(dsNoise(p * 1.3 + f * 5.0) * 1.3 - 0.15 + (dsNoise(p * 11.0) - 0.5) * 0.5, 0.0, 1.0));
    col = mix(col, leaf * (0.45 + 0.8 * dsNoise(p * 4.0)) * (1.0 - 0.08 * f) + air * 0.6, leafy);
    // forest floor at this depth
    float fl = -0.2 + 0.35 * dsNoise(vec2(p.x * 0.5, f)) + 0.18 * f;
    col = mix(col, vec3(0.62, 0.26, 0.07) * (0.6 + 0.7 * dsNoise(p * vec2(1.5, 5.0))) + air * 0.6, 1.0 - smoothstep(fl, fl + 0.12 + 0.05 * f, p.y));
  }
  return col;
}
`,
  stars: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 d = normalize(rd + vec3(0.0, 0.0, 0.25));
  float a = dsFbm3(d * 8.0 + uSeed);
  float b = dsFbm3(d * 15.0 + a * 3.0 + 8.0);
  vec3 col = mix(vec3(0.015, 0.01, 0.10), vec3(0.42, 0.07, 0.52), smoothstep(0.40, 0.70, a));
  col = mix(col, vec3(0.08, 0.42, 0.85), smoothstep(0.46, 0.74, b) * 0.7);
  col += vec3(1.2, 0.75, 0.95) * pow(smoothstep(0.45, 0.8, a * 0.55 + b * 0.5), 2.0);
  vec3 g = d * 110.0;
  vec3 id = floor(g);
  float h = dsHash13(id + uSeed);
  if (h > 0.8) {
    vec3 o = fract(g) - 0.5 - (dsHash33(id) - 0.5) * 0.6;
    col += vec3(1.0, 0.95, 1.1) * exp(-dot(o, o) * 130.0) * (1.0 + 3.0 * fract(h * 57.0)) * (0.7 + 0.3 * sin(uTime * 2.0 + h * 80.0));
  }
  // a planet and its ring
  vec2 c = rd.xy / rd.z - uSunL.xy / uSunL.z;
  c = mat2(0.94, -0.34, 0.34, 0.94) * c;
  float r = length(c) / 0.052;
  float e = length(c * vec2(1.0, 3.6)) / 0.052;
  float ring = smoothstep(1.32, 1.38, e) * smoothstep(2.15, 2.05, e) * (0.55 + 0.45 * dsNoise(vec2(e * 14.0, 1.0)));
  vec3 rc = vec3(1.15, 0.85, 0.72) * ring;
  if (r < 1.0) {
    float z = sqrt(1.0 - r * r);
    vec3 n = vec3(c / 0.052, z);
    float lit = smoothstep(-0.15, 0.9, dot(n, vec3(-0.55, 0.5, 0.67)));
    col = mix(vec3(0.95, 0.42, 0.34), vec3(1.2, 0.86, 0.62), dsNoise(vec2(n.y * 6.0 + 0.4 * dsNoise(n.xy * 4.0), 3.0))) * lit + vec3(0.02, 0.01, 0.05);
    if (c.y < 0.0) col = mix(col, rc, ring);
  } else col = mix(col, rc, ring);
  return col;
}
`,
  blossom: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  vec3 col = cloudy(rd, vec3(1.08, 0.88, 0.80), vec3(0.42, 0.62, 0.88), vec3(1.2, 1.05, 1.05), 0.5) + sunIn(rd, 9.0);
  vec2 p = at(q, rd, 700.0);
  col = mix(vec3(0.62, 0.58, 0.76), col, smoothstep(-1.5, 1.5, p.y - 190.0 * pow(ridge(p.x * 0.004 + uSeed, 2.0), 1.4)));
  for (int i = 3; i >= 0; i--) {
    float f = float(i);
    p = at(q, rd, 16.0 + 24.0 * f * (1.0 + 0.25 * f));
    float w = 9.0 + 2.5 * f;
    float id = floor(p.x / w + uSeed * 1.7 + f * 0.37);
    float x = (fract(p.x / w + uSeed * 1.7 + f * 0.37) - 0.5) * w;
    float top = 9.0 + 4.0 * dsHash12(vec2(id, f + 2.0));
    vec2 k = vec2(x, (p.y - top * 0.72) * 1.35);
    float puff = length(k) + (dsNoise(p * 0.9 + f * 5.0) - 0.5) * 3.2 + (dsNoise(p * 3.4) - 0.5) * 1.1;
    float crown = 1.0 - smoothstep(w * 0.44, w * 0.44 + 0.25 + 0.1 * f, puff);
    float trunk = (1.0 - smoothstep(0.24, 0.32 + 0.02 * f, abs(x + sin(p.y * 0.6 + id) * 0.3))) * step(p.y, top * 0.7);
    vec3 air = vec3(0.95, 0.76, 0.78) * 0.17 * f;
    col = mix(col, vec3(0.16, 0.09, 0.09) + air, trunk);
    vec3 pink = mix(vec3(0.66, 0.16, 0.34), vec3(1.2, 0.74, 0.84), clamp(0.5 + k.y * 0.13 + (dsNoise(p * 2.0 + 4.0) - 0.5) * 0.9 + (dsNoise(p * 6.0) - 0.5) * 0.9, 0.0, 1.0));
    col = mix(col, pink * (1.0 - 0.12 * f) + air * 0.8, crown);
    float fl = 0.3 * f - 0.3 + 0.7 * dsNoise(vec2(p.x * 0.14, f));
    col = mix(col, mix(vec3(0.22, 0.38, 0.12), vec3(0.95, 0.56, 0.66), smoothstep(0.42, 0.75, dsNoise(p * vec2(0.8, 3.0)) * 0.55 + dsNoise(p * vec2(5.0, 11.0)) * 0.45)) * (0.95 - 0.1 * f) + air * 0.5, 1.0 - smoothstep(fl, fl + 0.12, p.y));
  }
  return col;
}
`,
  lagoon: /* glsl */ `
vec3 beyond(vec3 q, vec3 rd) {
  float y = rd.y + q.y * 0.02;
  vec3 col = mix(vec3(0.01, 0.16, 0.30), vec3(0.12, 0.74, 0.80), smoothstep(-0.25, 0.75, y));
  float s = max(dot(rd, uSunL), 0.0);
  float slant = rd.x / rd.z - (rd.y / rd.z) * uSunL.x / max(uSunL.y, 0.2);
  float rays = dsNoise(vec2(slant * 9.0 + uSeed, uTime * 0.12)) * dsNoise(vec2(slant * 23.0, uTime * 0.2 + 5.0));
  col += vec3(0.5, 1.0, 0.92) * (rays * 1.7 * smoothstep(-0.2, 0.7, y) + 0.8 * pow(s, 14.0));
  if (rd.y < -0.004) {
    float t = (q.y + 0.6) / -rd.y;
    vec2 g = vec2(q.x + rd.x * t, rd.z * t);
    vec2 w = g * 0.55 + vec2(dsNoise(g * 0.5 + uTime * 0.25), dsNoise(g * 0.5 + 9.0 - uTime * 0.22)) * 1.8;
    float c = 1.0 - abs(dsNoise(w) * 2.0 - 1.0);
    vec3 sand = vec3(0.36, 0.72, 0.62) * (0.65 + 0.3 * dsNoise(g * 1.4)) + vec3(0.7, 1.0, 0.85) * c * c * c * 0.55;
    col = mix(sand, col, 1.0 - exp(-t * 0.028));
  }
  // weed swaying on both sides, and a shoal passing
  for (int i = 0; i < 2; i++) {
    float f = float(i);
    vec2 p = at(q, rd, 5.0 + 8.0 * f);
    float x = (p.x + sin(p.y * 0.6 + uTime * 0.7 + f) * 0.35) * 1.25 + f * 0.4;
    float id = floor(x);
    float h = (2.2 + 7.5 * dsHash12(vec2(id, f))) * smoothstep(0.8, 3.2 + 2.0 * f, abs(p.x));
    float k = clamp((p.y + 0.6) / max(h, 0.01), 0.0, 1.0);
    float side = fract(x) - 0.5 + 0.13 * sin(p.y * 1.5 + id * 2.4 + uTime * 0.5);
    float wide = 0.27 * (1.0 - k * k) * (0.86 + 0.14 * sin(p.y * 5.0 + id));
    float blade = smoothstep(0.0, 0.05, wide - abs(side)) * step(p.y, h) * step(1.2, h);
    vec3 weed = mix(vec3(0.01, 0.13, 0.12), vec3(0.16, 0.50, 0.30), k * k * 0.8 + 0.2 * smoothstep(-0.1, 0.2, side)) * (0.75 + 0.25 * smoothstep(0.02, 0.05, abs(side)));
    col = mix(col, mix(weed, vec3(0.08, 0.52, 0.56), 0.4 * f), blade * 0.95);
  }
  for (int i = 0; i < 12; i++) {
    float f = float(i);
    vec2 p = at(q, rd, 14.0 + 3.0 * mod(f, 4.0));
    vec2 o = vec2(mod(uTime * 1.1 + f * 3.7 + uSeed * 9.0, 44.0) - 22.0, 6.5 + 3.0 * sin(f * 2.4) + 0.5 * sin(uTime * 0.7 + f));
    vec2 d = p - o;
    d.y += sin(d.x * 3.0 - uTime * 6.0 + f) * 0.05;
    float body = length(d * vec2(0.95, 2.6)) - 0.55;
    float tail = max(abs(d.y) - (-(d.x) - 0.5) * 0.8, max(d.x + 0.5, -d.x - 1.0));
    col = mix(col, vec3(1.15, 0.62, 0.22) * (0.75 + 0.5 * smoothstep(-0.2, 0.2, d.y)), 1.0 - smoothstep(-0.04, 0.04, min(body, tail)));
  }
  return col;
}
`,
};

const PORTAL_MAIN = /* glsl */ `
void main() {
  float edge = archShape(vQ, uSize.x, uSize.y);
  vec3 w = normalize(vP - cameraPosition);
  vec3 rd = normalize(vec3(dot(w, uT), w.y, max(-dot(w, uNrm), 0.06)));
  vec3 q = vec3(vQ, 0.0);
  vec3 col = beyond(q, rd);
  // the seam between two places shimmers
  float seam = max(-edge, 0.0);
  col = max(mix(vec3(dot(col, vec3(0.3, 0.6, 0.1))), col, 1.22), 0.0) * 0.8;
  col += uSunC * (0.4 * exp(-seam * 8.0) + 0.06 * exp(-seam * 1.6) * (0.5 + dsNoise(vQ * 2.0 + uTime * 0.6)));
  // seen through only a little of the haze, or the glow in front would drown the view
  vec3 v = vP - cameraPosition;
  float dist = max(length(v), 1e-3);
  gl_FragColor = vec4(mix(col, atmoFog(col, vV), 0.12) + beamAir(cameraPosition, v / dist, dist) * 0.1, 1.0);
}`;

// ---------------------------------------------------------------------------------------------
// Masonry. Everything is flat-shaded and merged into one mesh.

function mason(rng, base) {
  const position = [];
  const color = [];
  const v = Array.from({ length: 8 }, () => new THREE.Vector3());
  const QUADS = [[0, 1, 3, 2], [5, 4, 6, 7], [4, 0, 2, 6], [1, 5, 7, 3], [2, 3, 7, 6], [4, 5, 1, 0]];
  // corners: bit 0 = +x, bit 1 = +y, bit 2 = -z (so 0..3 face +z)
  const hexa = (pts, m, tone = 1) => {
    const t = tone * rng.range(0.72, 1.2);
    const mid = new THREE.Vector3();
    pts.forEach((p, i) => {
      v[i].copy(p);
      mid.addScaledVector(p, 1 / 8);
    });
    const c = 0.93; // chamfer: shrink each face towards its own middle, then join the faces
    const f = new THREE.Vector3();
    const shrunk = QUADS.map((q) => {
      f.set(0, 0, 0);
      q.forEach((k) => f.addScaledVector(v[k], 0.25));
      return q.map((k) => f.clone().lerp(v[k], c));
    });
    const tri = (a, b, d, k) => {
      for (const p of [a, b, d]) {
        const w = m ? p.clone().applyMatrix4(m) : p;
        position.push(w.x, w.y, w.z);
        color.push(base[0] * t * k, base[1] * t * k, base[2] * t * k);
      }
    };
    shrunk.forEach(([a, b, d, e]) => {
      tri(a, b, d, 1);
      tri(a, d, e, 1);
    });
    // chamfers along the twelve edges
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const both = QUADS[i].filter((k) => QUADS[j].includes(k));
        if (both.length < 2) continue;
        const [k, l] = both;
        const a = shrunk[i][QUADS[i].indexOf(k)];
        const b = shrunk[i][QUADS[i].indexOf(l)];
        const d = shrunk[j][QUADS[j].indexOf(l)];
        const e = shrunk[j][QUADS[j].indexOf(k)];
        const nrm = b.clone().sub(a).cross(d.clone().sub(a));
        const out = a.clone().add(d).multiplyScalar(0.5).sub(mid);
        if (nrm.dot(out) > 0) {
          tri(a, b, d, 1.25);
          tri(a, d, e, 1.25);
        } else {
          tri(a, d, b, 1.25);
          tri(a, e, d, 1.25);
        }
      }
    }
  };
  const box = (w, h, d, m, tone, rough = 0.05) => {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const j = () => 1 + rng.range(-rough, rough);
      pts.push(new THREE.Vector3((i & 1 ? 0.5 : -0.5) * w * j(), (i & 2 ? 0.5 : -0.5) * h * j(), (i & 4 ? -0.5 : 0.5) * d * j()));
    }
    hexa(pts, m, tone);
  };
  const raw = (g, m, tone = 1) => {
    const f = g.index ? g.toNonIndexed() : g;
    if (m) f.applyMatrix4(m);
    const p = f.attributes.position;
    for (let i = 0; i < p.count; i++) {
      position.push(p.getX(i), p.getY(i), p.getZ(i));
      color.push(base[0] * tone, base[1] * tone, base[2] * tone);
    }
    g.dispose();
    f.dispose();
  };
  const finish = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
    g.computeVertexNormals();
    return g;
  };
  return { hexa, box, raw, finish };
}

const M = (x, y, z, rx = 0, ry = 0, rz = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(1, 1, 1));

// A round arch on two piers, opening half wide and `h` high. `broken` loosens stones near the crown.
function archway(kit, rng, frame, half, h, broken) {
  const thick = 0.9 + half * 0.22;
  const deep = 1.3 + half * 0.22;
  const spring = h - half;
  const courses = Math.max(3, Math.round(spring / 1.9));
  const put = (m) => frame.clone().multiply(m);
  for (const s of [-1, 1]) {
    for (let i = 0; i < courses; i++) {
      const ch = spring / courses;
      const w = thick * (i % 2 ? 1.0 : 1.18);
      kit.box(w, ch * 0.985, deep * rng.range(0.95, 1.08), put(M(s * (half + w / 2), (i + 0.5) * ch, 0, 0, rng.range(-0.02, 0.02), 0)), 1, 0.02);
    }
    kit.box(thick * 1.6, 0.55, deep * 1.35, put(M(s * (half + thick * 0.62), 0.2, 0)), 0.9, 0.03);
    kit.box(thick * 1.45, 0.5, deep * 1.25, put(M(s * (half + thick * 0.66), spring, 0)), 1.15, 0.02);
  }
  const n = half > 4.5 ? 13 : 9;
  for (let i = 0; i < n; i++) {
    const key = i === (n - 1) / 2;
    const a0 = (i / n) * Math.PI + 0.012;
    const a1 = ((i + 1) / n) * Math.PI - 0.012;
    const r0 = half;
    const r1 = half + thick * (key ? 1.36 : i % 2 ? 1.0 : 1.06);
    const d = deep * (key ? 0.62 : 0.5);
    const pts = [];
    for (let k = 0; k < 8; k++) {
      const a = k & 1 ? a0 : a1; // bit 0 = +x side (smaller angle)
      const r = k & 2 ? r1 : r0;
      pts.push(new THREE.Vector3(Math.cos(a) * r, spring + Math.sin(a) * r, k & 4 ? -d : d));
    }
    let m = frame;
    const loose = broken > 0 && Math.abs(i / (n - 1) - 0.68) < broken;
    if (loose) {
      // it has let go of the arch, but not come down
      const mid = (a0 + a1) / 2;
      const c = new THREE.Vector3(Math.cos(mid) * half, spring + Math.sin(mid) * half, 0);
      const lift = rng.range(0.4, 1.7);
      m = put(M(c.x + Math.cos(mid) * lift, c.y + Math.sin(mid) * lift + rng.range(0, 0.8), rng.range(-0.5, 0.5), rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), rng.range(-0.35, 0.35))).multiply(M(-c.x, -c.y, 0));
    }
    kit.hexa(pts, m, key ? 1.2 : 1);
  }
}

function drum(rng, r0, r1, h, cut) {
  const g = new THREE.CylinderGeometry(r1, r0, h, 20, 1);
  const p = g.attributes.position;
  const ax = rng.range(-1, 1) * cut;
  const az = rng.range(-1, 1) * cut;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const r = Math.hypot(x, z);
    if (r > 0.01) {
      const k = Math.round((Math.atan2(z, x) / (Math.PI * 2)) * 20);
      const f = k % 2 ? 0.93 : 1.02;
      p.setX(i, x * f);
      p.setZ(i, z * f);
    }
    if (p.getY(i) > 0 && cut) p.setY(i, p.getY(i) + x * ax + z * az + (r > 0.01 ? rng.range(-0.12, 0.12) * cut : 0));
  }
  return g;
}

function column(kit, rng, x, z, h, whole, y0 = 0) {
  const r = 0.95;
  kit.box(2.9, 0.5, 2.9, M(x, y0 + 0.2, z, 0, rng.range(0, 1.5), 0), 0.9);
  const n = Math.max(1, Math.round(h / 2.3));
  for (let i = 0; i < n; i++) {
    const s = i / n;
    const last = i === n - 1;
    kit.raw(drum(rng, r * (1 - 0.16 * s), r * (1 - 0.16 * (s + 1 / n)), (h / n) * 0.985, last && !whole ? 0.5 : 0), M(x + rng.range(-0.04, 0.04), y0 + 0.45 + ((i + 0.5) * h) / n, z, 0, rng.range(0, 6), 0), rng.range(0.82, 1.12));
  }
  if (whole) {
    kit.raw(new THREE.CylinderGeometry(1.35, 0.85, 0.7, 16), M(x, y0 + h + 0.8, z), 1.1);
    kit.box(3, 0.5, 3, M(x, y0 + h + 1.4, z), 1.1, 0.02);
  }
}

// A lump of hill torn loose, for a door to stand on in the air.
function islet(rng, noise, rx, depth) {
  const g = new THREE.IcosahedronGeometry(1, 4);
  const p = g.attributes.position;
  const ox = rng.range(0, 100);
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    const k = 1 + 0.22 * noise.noise3d(x * 1.6 + ox, y * 1.6, z * 1.6) + 0.1 * noise.noise3d(x * 4 + ox, y * 4, z * 4);
    if (y > 0) y *= 0.06;
    else {
      const t = -y;
      const taper = 1 - 0.5 * t;
      x *= taper;
      z *= taper;
      y = -t * (0.6 + 0.8 * Math.abs(noise.noise3d(x * 3 + ox, 5, z * 3)));
    }
    p.setXYZ(i, x * k * rx, y * (y < 0 ? k * depth : 1), z * k * rx * 0.8);
  }
  return g;
}

export default {
  id: 'moon-doors',
  title: 'Moon Doors',
  subtitle: 'A ruined circle at night, where every doorway opens on another day',
  swatch: ['#ffb070', '#1a2658'],
  seed: 9,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 1000);
    const side = rng.sign();
    const moonDir = sunDirection(side * rng.range(15, 21), rng.range(19, 23));

    atmo.set({
      zenith: P.zenith, horizon: P.horizon, ground: P.ground, skyCurve: 0.8,
      sunDir: moonDir, sunColor: P.moonlight, glow: [0.4, 12, 0, 0.3], horizonGlow: 0.2,
      fog: { density: 0.0075, falloff: 0.11, base: 0, tint: [P.haze, 0.45], noise: [0.8, 0.03, 0.02, 0.008] },
      clouds: { cover: rng.range(0.36, 0.5), scale: 1.0, lit: [P.moonlight[0], 0.5], shade: P.zenith, opacity: 0.6, height: 0.3, wind: [0.002, 0.0008] },
      stars: 0.9, milkyWay: 0.6, milkyAxis: new THREE.Vector3(-0.7 * side, 0.45, 0.5),
    });

    // --- Which door goes where.
    const names = Object.keys(WORLDS);
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    const spots = [
      { az: side * -4, r: 27, half: 5.4, h: 16.5, y: 1.5, turn: side * 0.05 },
      { az: side * -43, r: 29.5, half: 3.3, h: 10.5, y: 0, broken: 0.14 },
      { az: side * 40, r: 29, half: 3.5, h: 11, y: 0, broken: rng.next() < 0.5 ? 0.1 : 0 },
      { az: side * 73, r: 29, half: 3, h: 9.5, y: 0 },
      { az: side * -76, r: 30, half: 3, h: 9.5, y: 0, broken: 0.1 },
      { az: side * -23, r: 72, half: 3.8, h: 12, y: rng.range(22, 25), afloat: true },
      { az: side * 14, r: 92, half: 4.2, h: 13, y: rng.range(14, 18), afloat: true },
    ];
    const doors = spots.map((s, i) => {
      const world = WORLDS[names[i]];
      const out = heading(s.az);
      const pos = out.clone().multiplyScalar(s.r).setY(s.y);
      const face = s.az + (s.turn ?? 0) / DEG + (s.afloat ? -s.az * 0.4 : 0) + rng.range(-3, 3);
      const n = heading(face).negate();
      return {
        ...s, world, pos, normal: n,
        toLight: sunDirection(face + rng.sign() * rng.range(7, 20), rng.range(...world.el)),
        color: lin(...world.sun),
      };
    });

    const uniforms = {
      ...atmo.uniforms,
      ...beamUniforms(
        doors.map((d) => ({ sill: d.pos.clone().addScaledVector(d.normal, 0.05), normal: d.normal, half: d.half, height: d.h, toLight: d.toLight, color: d.color, reach: 40 })),
        { air: 0.007, phase: 0.4 },
      ),
      uMoonDir2: { value: moonDir },
      uMoonLight: { value: new THREE.Color(...lin(...P.moonlight)) },
      uSkyLight: { value: new THREE.Color(...lin(...P.sky)) },
      uShadow: { value: null },
      uShadowMat: { value: new THREE.Matrix4() },
      uStone: { value: new THREE.Color(P.stone) },
      uMoss: { value: new THREE.Color(P.moss) },
      uGrass: { value: new THREE.Color(P.grass) },
    };
    const site = siteGlsl(doors.length);
    {
      // what the lit paving gives back: mostly moonlight, warmed by the doors
      const m = lin(P.moonlight[0], 0.3);
      const near = doors.filter((d) => !d.afloat);
      const c = [0, 1, 2].map((k) => m[k] + near.reduce((a, d) => a + d.color[k], 0) * 0.035);
      uniforms.uBounce = { value: new THREE.Color(...c) };
    }
    const shader = (name, vertexShader, fragment, extra = {}, opts = {}) =>
      new THREE.ShaderMaterial({ name, uniforms: { ...uniforms, ...extra }, vertexShader, fragmentShader: site + fragment, ...opts });

    // --- Stonework.
    const kit = mason(rng, lin(P.stone));
    const heightAt = (x, z) => {
      const r = Math.hypot(x, z);
      const k = smoothstep(PLAZA - 1, PLAZA + 26, r);
      return k * (fbm2(noise, x / 38 + ox, z / 38, 4) * 5 + 1.0) - smoothstep(75, 170, r) * 26 + 0.25 * noise.noise(x / 6 + ox, z / 6) * smoothstep(PLAZA - 3, PLAZA + 4, r);
    };
    for (const d of doors) {
      const yaw = Math.atan2(d.normal.x, d.normal.z);
      const frame = M(d.pos.x, d.pos.y, d.pos.z, 0, yaw, 0);
      archway(kit, rng, frame, d.half, d.h, d.broken ?? 0);
      d.frame = frame;
      if (d.afloat) {
        kit.raw(islet(rng, noise, d.half * 2.5, d.half * 3.2), M(d.pos.x, d.pos.y - 0.1, d.pos.z, 0, yaw, 0), 0.6);
        // what is left of the way up
        for (let i = 1; i < 15; i++) {
          if (rng.next() < 0.12) continue;
          const far = 3 + i * 2.5;
          const p = new THREE.Vector3(Math.sin(i * 0.35) * 3.5, -0.4 - i * 1.25 + rng.range(-0.3, 0.3), far).applyMatrix4(frame);
          if (p.y < 0.5) break;
          kit.box(4.6 - i * 0.05, 0.55, 1.7, M(p.x, p.y, p.z, rng.range(-0.08, 0.08), yaw + Math.sin(i * 0.35) * 0.25, rng.range(-0.1, 0.1)), 1);
        }
      }
    }
    // steps up to the great door
    {
      const d = doors[0];
      for (let i = 0; i < 3; i++) {
        const w = d.half * 2 + 9 - i * 2.2;
        const deep = 9.5 - i * 1.9;
        const n = 6;
        for (let k = 0; k < n; k++) kit.box((w / n) * 0.99, 0.56, deep, d.frame.clone().multiply(M(((k + 0.5) / n - 0.5) * w, -d.y + 0.25 + i * 0.5, 0)), 0.95, 0.012);
      }
    }
    // the colonnade: some whole, most not
    const cols = [];
    for (let i = 0; i < 27; i++) {
      const az = -170 + i * 13 + rng.range(-2, 2);
      if (Math.abs(az) > 128) continue; // leave the side we look from open
      if (doors.some((d) => !d.afloat && Math.abs(((az - d.az + 540) % 360) - 180) < 8)) continue;
      const p = heading(az).multiplyScalar(37);
      const whole = rng.next() < 0.58;
      const h = whole ? 14 : rng.range(2.2, 11);
      column(kit, rng, p.x, p.z, h, whole);
      cols.push({ p, whole, h, az });
    }
    for (let i = 0; i + 1 < cols.length; i++) {
      const a = cols[i];
      const b = cols[i + 1];
      if (!a.whole || !b.whole || b.az - a.az > 18 || rng.next() < 0.25) continue;
      const mid = a.p.clone().add(b.p).multiplyScalar(0.5);
      const len = a.p.distanceTo(b.p) + 2;
      kit.box(len, 1.7, 2.4, M(mid.x, 16.5, mid.z, 0, -Math.atan2(b.p.z - a.p.z, b.p.x - a.p.x), rng.range(-0.012, 0.012)), 1, 0.02);
    }
    // an outer ring further down the moor, and fallen pieces
    for (let i = 0; i < 16; i++) {
      const az = rng.range(-85, 85);
      const p = heading(az).multiplyScalar(rng.range(50, 82));
      if (Math.abs(az) < 7) continue;
      column(kit, rng, p.x, p.z, rng.range(2, 12), rng.next() < 0.3, heightAt(p.x, p.z) - 0.3);
    }
    for (let i = 0; i < 46; i++) {
      const az = rng.range(-125, 125);
      const p = heading(az).multiplyScalar(rng.range(17, 46));
      if (doors.some((d) => Math.hypot(d.pos.x - p.x, d.pos.z - p.z) < d.half + 5.5)) continue;
      const y = heightAt(p.x, p.z);
      if (rng.next() < 0.3) {
        const r = rng.range(0.7, 0.95);
        kit.raw(drum(rng, r, r * 0.96, rng.range(1.6, 3.4), 0.3), M(p.x, y + r * 0.8, p.z, Math.PI / 2, rng.range(0, 6), 0), rng.range(0.8, 1.1));
      } else {
        const s = rng.range(0.5, 1.7);
        kit.box(s * 1.5, s, s * 1.1, M(p.x, y + s * 0.32, p.z, rng.range(-0.3, 0.3), rng.range(0, 6), rng.range(-0.3, 0.3)), rng.range(0.8, 1.1), 0.12);
      }
    }
    // stones that never finished falling
    for (let i = 0; i < 20; i++) {
      const az = (i % 2 ? 1 : -1) * rng.range(10, 60);
      const p = heading(az).multiplyScalar(rng.range(44, 84));
      const y = rng.range(9, 32);
      // not across the view of a door up there
      if (doors.some((d) => d.afloat && Math.abs(Math.atan2(p.x, 24 - p.z) - Math.atan2(d.pos.x, 24 - d.pos.z)) < 0.1)) continue;
      const s = rng.range(0.4, 1.3);
      kit.box(s * rng.range(1.4, 2.6), s * 0.8, s * 1.3, M(p.x, y, p.z, rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)), 0.95, 0.2);
    }
    const stoneGeo = kit.finish();
    const stoneMat = shader('MoonDoorsStone', SOLID_VS, STONE_FS);
    const stones = new THREE.Mesh(stoneGeo, stoneMat);
    stones.frustumCulled = false;
    scene.add(stones);

    // --- The moon's shadows: nothing here moves, so one depth picture from the moon does for good.
    {
      const size = 2048;
      const rt = new THREE.WebGLRenderTarget(size, size, { depthTexture: new THREE.DepthTexture(size, size, THREE.UnsignedIntType), minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const cam = new THREE.OrthographicCamera(-62, 62, 46, -46, 1, 400);
      cam.position.copy(moonDir).multiplyScalar(200).add(new THREE.Vector3(0, 6, -12));
      cam.lookAt(0, 6, -12);
      cam.updateMatrixWorld();
      const s = new THREE.Scene();
      const caster = new THREE.Mesh(stoneGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      caster.frustumCulled = false;
      s.add(caster);
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(s, cam);
      renderer.setRenderTarget(before);
      caster.material.dispose();
      uniforms.uShadow.value = rt.depthTexture;
      uniforms.uShadowMat.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5 - 0.0012, 0, 0, 0, 1).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
      const keeper = new THREE.Object3D(); // the scene's clean-up calls dispose() on everything it holds
      keeper.dispose = () => {
        rt.depthTexture.dispose();
        rt.dispose();
      };
      scene.add(keeper);
    }

    // --- The ground: finely divided near the circle, coarser outwards.
    {
      const rings = 90;
      const spokes = 144;
      const position = [];
      const index = [];
      for (let i = 0; i <= rings; i++) {
        const r = i < 30 ? (i / 30) * 34 : 34 + 126 * Math.pow((i - 30) / 60, 1.5);
        for (let j = 0; j < spokes; j++) {
          const a = (j / spokes) * Math.PI * 2;
          const x = Math.cos(a) * r;
          const z = Math.sin(a) * r;
          position.push(x, heightAt(x, z), z);
          if (i < rings) {
            const b = i * spokes + j;
            const c = i * spokes + ((j + 1) % spokes);
            index.push(b, c, b + spokes, c, c + spokes, b + spokes);
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(position.length), 3));
      g.setIndex(index);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, shader('MoonDoorsGround', SOLID_VS, GROUND_FS));
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
    }

    // --- The doorways themselves.
    for (const [i, d] of doors.entries()) {
      const shape = new THREE.Shape();
      shape.moveTo(-d.half, 0);
      shape.lineTo(d.half, 0);
      shape.lineTo(d.half, d.h - d.half);
      shape.absarc(0, d.h - d.half, d.half, 0, Math.PI, false);
      shape.lineTo(-d.half, 0);
      const g = new THREE.ShapeGeometry(shape, 28);
      const t = new THREE.Vector3(d.normal.z, 0, -d.normal.x);
      // where its sun shows, if it is low enough to be seen from the circle
      const l = d.toLight.clone();
      if (d.world.show) {
        l.set((i % 2 ? 1 : -1) * 0.34 * d.half, d.world.show * d.h, 0).applyMatrix4(d.frame).sub(new THREE.Vector3(0, 4.6, 24)).normalize();
      }
      const mat = shader('MoonDoorsPortal', 'varying vec3 vP;\nvarying vec3 vV;\nvarying vec2 vQ;\nvoid main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; vQ = position.xy; vec4 mv = viewMatrix * w; vV = mv.xyz; gl_Position = projectionMatrix * mv; }', PORTAL_HEAD + VIEWS[names[i]] + PORTAL_MAIN, {
        uSeed: { value: rng.range(0, 40) },
        uSunL: { value: new THREE.Vector3(l.dot(t), l.y, -l.dot(d.normal)).normalize() },
        uSunC: { value: new THREE.Color(...d.color) },
        uT: { value: t },
        uNrm: { value: d.normal },
        uSize: { value: new THREE.Vector2(d.half, d.h) },
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.applyMatrix4(d.frame);
      scene.add(mesh);
    }

    // The glow of the beams against the open sky, on a shell just beyond the circle.
    {
      const mat = shader('MoonDoorsAir', 'varying vec3 vP;\nvoid main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }', 'varying vec3 vP;\nvoid main() { gl_FragColor = vec4(beamAir(cameraPosition, normalize(vP - cameraPosition), 400.0), 1.0); }', {}, { side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const shell = new THREE.Mesh(new THREE.SphereGeometry(260, 24, 16), mat);
      shell.frustumCulled = false;
      shell.renderOrder = 3;
      scene.add(shell);
    }

    // --- Hills beyond, and the moon over them.
    const far = buildTerrain({
      atmo, size: 5200, segments: 200, center: [0, -1700],
      height: (x, z) => {
        const d = Math.hypot(x, z);
        const k = smoothstep(260, 2400, d);
        return -46 + 24 * fbm2(noise, x / 240 + ox, z / 240, 4) + k * (60 + 520 * Math.pow(ridged2(noise, x / 1500 + ox, z / 1500, 5), 1.5));
      },
      albedo: (x, z, h, nx, ny) => mix3(lin(P.stone, 0.5), lin(P.grass, 0.8), smoothstep(0.7, 0.95, ny)),
      sunDir: moonDir, sun: lin(P.moonlight[0], 0.5), sky: lin(P.sky[0], 0.3), ground: lin(P.ground), shadowReach: 0.2, aoStrength: 0.006,
    });
    scene.add(far.mesh);

    {
      const mat = new THREE.ShaderMaterial({
        name: 'MoonDoorsMoon',
        uniforms: { uTint: { value: new THREE.Color(...lin(...P.moon)) } },
        vertexShader: 'varying vec2 vQ;\nvoid main() { vQ = position.xy * 3.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: NOISE_GLSL + /* glsl */ `
          uniform vec3 uTint;
          varying vec2 vQ;
          void main() {
            float r = length(vQ);
            float disc = smoothstep(1.0, 0.985, r);
            vec3 n = vec3(vQ, sqrt(max(1.0 - r * r, 0.0)));
            float seas = smoothstep(0.42, 0.62, dsFbm3(n * 1.6 + 8.0) * 0.8 + dsFbm3(n * 4.7) * 0.2);
            float pits = dsNoise3(n * 13.0) * 0.5 + dsNoise3(n * 29.0) * 0.5;
            vec3 face = uTint * (1.0 - 0.48 * seas) * (0.84 + 0.28 * pits) * (0.75 + 0.25 * n.z);
            float e = max(1.0 - (r - 1.0) / 2.0, 0.0);
            gl_FragColor = vec4(face * disc + uTint * e * e * e * e * 0.16 * (1.0 - disc) * smoothstep(3.0, 2.0, r), disc);
          }`,
        transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      });
      const moon = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
      moon.frustumCulled = false;
      moon.renderOrder = -900;
      moon.scale.setScalar(9000 * Math.tan(rng.range(3.4, 4.2) * DEG) * 3);
      scene.add(moon);
      addUpdater((t, camera) => {
        moon.position.copy(camera.position).addScaledVector(moonDir, 9000);
        moon.quaternion.copy(camera.quaternion);
      });
    }

    // --- Grass between the stones and out on the moor.
    {
      const count = 9000;
      const g = new THREE.InstancedBufferGeometry();
      const pos = [];
      for (let b = 0; b < 5; b++) {
        const a = (b / 5) * Math.PI * 2 + 0.4;
        const lx = Math.cos(a);
        const lz = Math.sin(a);
        const w = 0.05;
        const lean = 0.34 + 0.1 * (b % 3);
        const at = (h, s) => [lx * lean * h * h - lz * s + lx * 0.07, h * (0.8 + 0.1 * (b % 3)), lz * lean * h * h + lx * s + lz * 0.07];
        const p = [at(0, -w), at(0, w), at(0.55, -w * 0.8), at(0.55, w * 0.8), at(1, 0)];
        for (const k of [0, 1, 2, 1, 3, 2, 2, 3, 4]) pos.push(...p[k]);
      }
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const off = [];
      for (let tries = 0; off.length < count * 4 && tries < count * 8; tries++) {
        const r = 10 + 62 * Math.sqrt(rng.next());
        const a = rng.range(-135, 135) * DEG;
        const x = Math.sin(a) * r;
        const z = -Math.cos(a) * r;
        const patch = noise.noise(x / 7 + ox, z / 7);
        if (r < PLAZA - 1 && patch < 0.62 - 0.5 * smoothstep(20, PLAZA, r)) continue;
        off.push(x, heightAt(x, z) - 0.05, z, rng.range(0.55, 1.25) * (r < PLAZA ? 0.7 : 1.15) * (1 + patch * 0.3));
      }
      g.instanceCount = off.length / 4;
      g.setAttribute('aSpot', new THREE.InstancedBufferAttribute(new Float32Array(off), 4));
      const mat = shader('MoonDoorsGrass', /* glsl */ `
        uniform float uTime;
        attribute vec4 aSpot;
        varying vec3 vP;
        varying vec3 vV;
        varying float vH;
        void main() {
          float a = aSpot.x * 13.0 + aSpot.z * 7.0;
          float c = cos(a), s = sin(a);
          vec3 p = position * vec3(1.0, aSpot.w, 1.0);
          p.xz = mat2(c, s, -s, c) * p.xz * mix(1.0, aSpot.w, 0.5);
          float gust = sin(uTime * 1.1 + aSpot.x * 0.22 + aSpot.z * 0.13) + 0.5 * sin(uTime * 2.7 + aSpot.x * 0.9);
          p.x += gust * 0.09 * p.y * p.y;
          vec4 w = vec4(p + aSpot.xyz, 1.0);
          vP = w.xyz;
          vH = position.y;
          vec4 mv = viewMatrix * w;
          vV = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        uniform vec3 uTip;
        uniform vec3 uGrass;
        varying vec3 vP;
        varying vec3 vV;
        varying float vH;
        void main() {
          vec3 alb = mix(uGrass * 0.45, uTip, vH * vH);
          vec3 l = siteLight(vP, vec3(0.0, 1.0, 0.0)) * (0.35 + 0.65 * vH);
          l += beamLight(vP, vec3(0.0, 1.0, 0.0), 1.0) * 0.35 * vH; // light through the blades
          gl_FragColor = vec4(siteAir(alb * l, vP, vV), 1.0);
        }`, { uTip: { value: new THREE.Color(P.grassTip) } }, { side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // --- Ivy over the arches and down the columns.
    {
      const spots = [];
      const m = new THREE.Vector3();
      const leaf = (x, y, z, frame, size) => {
        m.set(x, y, z);
        if (frame) m.applyMatrix4(frame);
        spots.push(m.x, m.y, m.z, size);
      };
      for (const d of doors) {
        const thick = 0.9 + d.half * 0.22;
        const front = (1.3 + d.half * 0.22) / 2;
        const spring = d.h - d.half;
        const vines = d.afloat ? 5 : 9;
        for (let i = 0; i < vines; i++) {
          // start on the arch, let gravity take over at the pier or hang free across the opening
          const a = rng.pick([rng.range(0.05, 1.0), rng.range(2.1, 3.1)]);
          const rad = d.half + thick * rng.range(0.1, 0.95);
          const x0 = Math.cos(a) * rad;
          const y0 = spring + Math.sin(a) * rad;
          const len = rng.range(0.25, 0.8) * y0;
          const n = Math.round(len * 11);
          const w = rng.range(0, 6);
          for (let k = 0; k < n; k++) {
            const f = k / n;
            const spread = 0.5 * (1 - f * 0.75);
            leaf(x0 + Math.sin(f * 5 + w) * 0.35 + rng.range(-spread, spread), y0 - f * len, front + rng.range(0.03, 0.3), d.frame, rng.range(0.16, 0.34) * (1 - 0.4 * f));
          }
        }
        for (let k = 0; k < 150; k++) {
          const a = rng.range(0.15, 3.0);
          const rad = d.half + thick * rng.range(0.92, 1.12);
          if (noise.noise(a * 3 + d.az, 3) < -0.1) continue;
          leaf(Math.cos(a) * rad, spring + Math.sin(a) * rad, rng.range(-1, 1) * front, d.frame, rng.range(0.2, 0.4));
        }
      }
      for (const c of cols) {
        if (rng.next() < 0.35) continue;
        const turn = rng.range(0.5, 1.4);
        const n = Math.round(c.h * 16);
        for (let k = 0; k < n; k++) {
          const y = (k / n) * c.h * 0.95;
          const a = y * turn + c.az + rng.range(-0.8, 0.8);
          leaf(c.p.x + Math.cos(a) * 1.0, y + 0.4, c.p.z + Math.sin(a) * 1.0, null, rng.range(0.18, 0.36));
        }
      }
      const g = new THREE.InstancedBufferGeometry();
      // a pointed leaf, folded a little along its middle
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.5, -0.45, 0.16, 0, -1.2, 0.1, 0, 0, 0, 0, -1.2, 0.1, -0.5, -0.45, 0.16], 3));
      g.setAttribute('aSpot', new THREE.InstancedBufferAttribute(new Float32Array(spots), 4));
      g.instanceCount = spots.length / 4;
      const mat = shader('MoonDoorsIvy', /* glsl */ `
        uniform float uTime;
        attribute vec4 aSpot;
        varying vec3 vP;
        varying vec3 vN;
        varying vec3 vV;
        varying float vS;
        void main() {
          float s = fract(sin(dot(aSpot.xyz, vec3(12.99, 78.23, 37.72))) * 43758.5);
          float a = (s - 0.5) * 5.0 + 0.12 * sin(uTime * 1.3 + s * 50.0);
          float c = cos(a), d = sin(a);
          vec3 p = position * aSpot.w;
          p.yz = mat2(0.94, 0.34, -0.34, 0.94) * p.yz;
          p.xz = mat2(c, d, -d, c) * p.xz;
          vec3 n = vec3(-d, 0.45, c);
          vec4 w = vec4(p + aSpot.xyz, 1.0);
          vP = w.xyz;
          vN = n;
          vS = fract(s * 17.0);
          vec4 mv = viewMatrix * w;
          vV = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`, /* glsl */ `
        uniform vec3 uBounce;
        uniform vec3 uMoss;
        varying vec3 vP;
        varying vec3 vN;
        varying vec3 vV;
        varying float vS;
        void main() {
          vec3 n = normalize(vN);
          if (dot(n, cameraPosition - vP) < 0.0) n = -n;
          vec3 alb = uMoss * (0.5 + 0.9 * vS);
          vec3 l = siteLight(vP, n) + uBounce * 0.7;
          l += doorGlow(vP, -n) * 0.5; // light through the leaf
          gl_FragColor = vec4(siteAir(alb * l, vP, vV), 1.0);
        }`, {}, { side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // --- Weather from the other side: petals, leaves, snow and sparks drifting out of each door.
    const drift = { uTime: atmo.uniforms.uTime, uScale: { value: 800 } };
    {
      const from = [];
      const way = [];
      const kind = [];
      const color = [];
      for (const d of doors) {
        const c = lin(...d.world.drift);
        const n = Math.round(26 * d.half);
        const t = new THREE.Vector3(d.normal.z, 0, -d.normal.x);
        for (let i = 0; i < n; i++) {
          const p = d.pos.clone().addScaledVector(t, rng.range(-0.85, 0.85) * d.half);
          p.y += rng.range(0.1, 0.9) * d.h;
          const reach = rng.range(9, 26);
          from.push(p.x, p.y, p.z);
          way.push(d.normal.x * reach + t.x * rng.range(-6, 6), -d.world.fall * rng.range(3, 8), d.normal.z * reach + t.z * rng.range(-6, 6));
          kind.push(rng.next(), rng.range(0.09, 0.2), rng.range(0.03, 0.07), d.afloat ? -999 : 0.15);
          color.push(...c);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(from, 3));
      g.setAttribute('aWay', new THREE.Float32BufferAttribute(way, 3));
      g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 4));
      g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
      const mat = new THREE.ShaderMaterial({
        name: 'MoonDoorsDrift',
        uniforms: drift,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uScale;
          attribute vec3 aWay;
          attribute vec4 aKind;
          attribute vec3 color;
          varying vec4 vC;
          varying float vA;
          void main() {
            float k = fract(aKind.x + uTime * aKind.z);
            float s = aKind.x * 60.0;
            vec3 p = position + aWay * vec3(k, k * k, k);
            p += vec3(sin(uTime * 0.7 + s), 0.5 * sin(uTime * 0.9 + s * 1.7), cos(uTime * 0.6 + s * 1.3)) * 0.9 * k;
            p.y = max(p.y, aKind.w);
            vec4 mv = viewMatrix * vec4(p, 1.0);
            float px = aKind.y * uScale / max(-mv.z, 0.5);
            gl_PointSize = clamp(px, 1.6, 40.0);
            vC = vec4(color * (0.35 + 0.9 * exp(-k * 3.0)), smoothstep(0.0, 0.05, k) * smoothstep(1.0, 0.7, k) * min(px / 1.6, 1.0));
            vA = uTime * 2.0 * (0.4 + aKind.x) + s;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying vec4 vC;
          varying float vA;
          void main() {
            vec2 q = gl_PointCoord * 2.0 - 1.0;
            float c = cos(vA), s = sin(vA);
            q = mat2(c, s, -s, c) * q;
            q.x *= 1.2 + 0.9 * sin(vA * 1.3);
            float a = smoothstep(0.95, 0.6, length(q));
            gl_FragColor = vec4(vC.rgb, a * vC.a);
          }`,
        transparent: true,
        depthWrite: false,
      });
      const points = new THREE.Points(g, mat);
      points.frustumCulled = false;
      points.renderOrder = 6;
      scene.add(points);
    }
    const flies = createParticles({ rng, count: 130, box: [80, 14, 80], color: ['#d8ffb0', 1.5], size: 0.16, velocity: [0.1, 0.03, 0.05], sway: 1.4, twinkle: 1, opacity: 0.8 });
    scene.add(flies.object);
    addUpdater((t, camera, height) => {
      flies.update(t, camera, height);
      drift.uScale.value = height / (2 * Math.tan((camera.fov * DEG) / 2));
    });

    const ph = rng.range(0, 6);
    return {
      post: { exposure: 1.0, bloom: [0.4, 0.65, 0.9], vignette: 0.38, grade: P.grade },
      cameraAt(t, pos, target) {
        const a = Math.sin(t * 0.02 + ph);
        pos.set(a * 9, 4.6 + 1.2 * Math.sin(t * 0.031 + ph), 24 + 2.5 * Math.sin(t * 0.017));
        target.set(a * -2.5, 8.8, -28);
      },
    };
  },
};
