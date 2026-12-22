import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { clamp, fbm2, lerp, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Inside a glacier: a river has melted a tunnel through the ice, and daylight soaks down through the
// roof in every blue there is. The walls carry the smooth scoops that moving air and water leave in
// ice; the stream mirrors them on its way out to the light.
//
// The cave runs along -Z. `v` is the distance along it, and its middle line bends with caveX(v).
const PALETTES = [
  {
    // clear midday: sapphire ice, white daylight
    zenith: '#1f5cb4', horizon: '#86bdee', ground: '#9fb4c8', sun: ['#fff2da', 2.2], sunEl: 19,
    day: ['#cdf2ff', 2.0], absorb: [1.7, 0.42, 0.19], mouth: ['#eaf6ff', 1.45], deep: ['#062a6e', 0.3],
    snowSun: ['#fff0d8', 1.05], snowSky: ['#7fa8e0', 0.5], stars: 0, halo: 0.05, band: 0.3,
    shaft: { strength: 0.08, threshold: 1.5, tint: '#d8ecff' },
    exposure: 0.92, grade: { contrast: 1.12, saturation: 1.1, lift: '#020a1c' },
  },
  {
    // the sun going down outside: gold on every scoop that faces the mouth
    zenith: '#3d4f9e', horizon: '#ffb877', ground: '#6e5a78', sun: ['#ffb060', 2.4], sunEl: 7,
    day: ['#c8dcff', 1.7], absorb: [1.2, 0.6, 0.2], mouth: ['#ffb070', 1.9], deep: ['#1a1c70', 0.32],
    snowSun: ['#ffb070', 1.7], snowSky: ['#7a86cc', 0.6], stars: 0,
    shaft: { strength: 0.2, threshold: 1.5, tint: '#ffc48a' },
    exposure: 0.98, grade: { contrast: 1.12, saturation: 1.12, lift: '#0a0620' },
  },
  {
    // night: moonlight through the ice and an aurora beyond the mouth
    zenith: '#061436', horizon: '#1f5a72', ground: '#122436', sun: ['#9fc8ff', 0.7], sunEl: 24,
    day: ['#9ff2e6', 1.15], absorb: [1.9, 0.42, 0.34], mouth: ['#7ff0c8', 1.15], deep: ['#032c50', 0.24],
    snowSun: ['#8fd8d8', 0.34], snowSky: ['#4a86b8', 0.34], stars: 1.1,
    aurora: { strength: 3.4, low: '#38ff9c', high: '#5a7cff', distance: 8.5 },
    shaft: null, hills: 0.5,
    exposure: 1.25, grade: { contrast: 1.12, saturation: 1.12, lift: '#010c1c' },
  },
];

const V0 = -14; // the cave starts behind the camera

const CAVE_GLSL = /* glsl */ `
uniform vec4 uBend;      // amplitude, frequency, phase, offset
uniform vec3 uMouth;     // the middle of the way out
uniform vec3 uOval;      // half width, half height, height of the middle
uniform vec3 uAbsorb;    // how fast ice swallows red, green and blue
uniform vec3 uDay;       // daylight on top of the glacier
uniform vec3 uMouthLight;
uniform vec3 uDeepIce;
uniform vec4 uThin;      // a place where the roof is thin: position, size
uniform vec3 uSnow;
uniform float uSeed;

float caveX(float v) { return uBend.x * sin(v * uBend.y + uBend.z) - uBend.w; }

// What lies outside, in the direction rd: open sky above far snow.
vec3 outside(vec3 rd) {
  return mix(uSnow, atmoBase(rd), smoothstep(0.03, 0.12, rd.y));
}

// How much of the mouth a ray from P towards R goes through (0..1, with soft edges).
float mouthHit(vec3 P, vec3 R, float soft) {
  float dz = P.z - uMouth.z;
  if (dz <= 0.0) return 1.0;
  float f = max(-R.z, 0.0);
  if (f < 0.02) return 0.0;
  vec2 q = ((P + R * (dz / f)).xy - uMouth.xy) / uOval.xy;
  return 1.0 - smoothstep(1.0 - soft, 1.0 + soft, length(q));
}

// Light that has come down through the glacier to reach the wall at P. The deeper the ice above,
// the bluer it gets, because ice swallows red first.
vec3 iceGlow(vec3 P, float extra) {
  float up = clamp(P.y / (uOval.y + uOval.z), 0.0, 1.0);
  vec3 m = uMouth - P;
  float dm = length(m);
  float n = dsNoise3(P * vec3(0.2, 0.26, 0.13) + uSeed);
  float n2 = dsNoise3(P * vec3(0.75, 1.0, 0.42) - uSeed);
  vec3 th = P - uThin.xyz;
  float thin = exp(-dot(th, th) / (uThin.w * uThin.w));
  float ice = 0.9 + 2.7 * pow(1.0 - up, 1.3) + 4.6 * smoothstep(0.22, 0.8, n) + 1.5 * (n2 - 0.3) + extra;
  ice += smoothstep(4.0, 45.0, dm) * 1.4;
  ice *= 1.0 - 0.75 * thin;
  ice *= 0.42 + 0.58 * smoothstep(2.0, 15.0, dm);
  return uDay * exp(-max(ice, 0.05) * uAbsorb) + uDeepIce * (0.4 + 0.6 * up);
}
`;

// Scoops: smooth dishes with sharp rims, from a cell pattern on the wall. Returns the height of the
// surface (0 in the bottom of a dish, 1 on a rim) and which way it slopes.
const SCOOP_GLSL = /* glsl */ `
vec3 scoops(vec2 p) {
  vec2 id = floor(p);
  vec2 f = p - id;
  float sum = 0.0;
  float hs = 0.0;
  vec2 g = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j));
      vec2 c = id + o;
      vec2 d = f - o - 0.12 - 0.76 * vec2(dsHash12(c + 3.7), dsHash12(c.yx + 41.3));
      float q = dot(d, d);
      float w = exp(-q * 15.0);
      sum += w;
      hs += w * q;
      g += w * d;
    }
  }
  sum = max(sum, 1e-6);
  return vec3(hs / sum * 1.6, g * 2.0 / sum);
}
`;

function caveUniforms(atmo, P, shape) {
  return {
    ...atmo.uniforms,
    uBend: { value: shape.bend },
    uMouth: { value: shape.mouth },
    uOval: { value: shape.oval },
    uAbsorb: { value: new THREE.Vector3(...P.absorb) },
    uDay: { value: new THREE.Color(...lin(...P.day)) },
    uMouthLight: { value: new THREE.Color(...lin(...P.mouth)) },
    uDeepIce: { value: new THREE.Color(...lin(...P.deep)) },
    uThin: { value: shape.thin },
    uSnow: { value: new THREE.Color(...mix3(lin(...P.snowSky), lin(...P.snowSun), 0.4)) },
    uSeed: { value: shape.seed },
  };
}

// The ice: walls (scooped, with bands of ash) and loose pieces (icicles, blocks) share one look.
function iceMaterial(atmo, P, shape, loose) {
  return new THREE.ShaderMaterial({
    name: loose ? 'IcePieces' : 'IceWall',
    uniforms: caveUniforms(atmo, P, shape),
    side: loose ? THREE.FrontSide : THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${loose ? 'attribute vec2 aThick;\nvarying vec2 vThick;' : 'attribute vec2 aWall;\nvarying vec2 vWall;'}
      varying vec3 vWorld;
      varying vec3 vN;
      void main() {
        ${loose ? 'vThick = aThick;' : 'vWall = aWall;'}
        vWorld = position;
        vN = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      CAVE_GLSL +
      SCOOP_GLSL +
      /* glsl */ `
      ${loose ? 'varying vec2 vThick;' : 'varying vec2 vWall;'}
      varying vec3 vWorld;
      varying vec3 vN;
      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec3 N = vN / max(length(vN), 1e-4);
        float rim = 0.0;
        float extra = 0.0;
        ${
          loose
            ? /* glsl */ `
        // ripples round an icicle, dents in a block
        float r1 = dsNoise3(vWorld * vec3(2.3, 3.4, 2.3)) - 0.5;
        N = normalize(N + vec3(r1 * 0.35, (dsNoise3(vWorld * 5.0 + 7.0) - 0.5) * 0.7, r1 * -0.25) * exp(-dist * 0.04));
        extra = vThick.x + (dsNoise3(vWorld * 1.6 + 4.0) - 0.35) * 2.6;
        float block = vThick.y;
        if (block > 0.5) {
          // a block's broken faces are dimpled where they have begun to melt
          vec3 q = vWorld * 5.5;
          float d0 = dsNoise3(q);
          vec3 dn = vec3(dsNoise3(q + vec3(0.3, 0.0, 0.0)), dsNoise3(q + vec3(0.0, 0.3, 0.0)), dsNoise3(q + vec3(0.0, 0.0, 0.3))) - d0;
          N = normalize(N - dn * 0.9 * exp(-dist * 0.05));
        }`
            : /* glsl */ `
        // two sizes of scoop, stretched along the way the air moves; both fade before they shimmer
        vec3 Tv = normalize(vec3(uBend.x * uBend.y * cos(-vWorld.z * uBend.y + uBend.z), 0.0, -1.0));
        vec3 Ta = cross(N, Tv);
        vec2 warp = vec2(dsNoise(vWall * 0.23), dsNoise(vWall * 0.23 + 19.0)) * 1.7;
        vec2 p1 = vWall * vec2(0.52, 0.3) + warp;
        vec2 p2 = vWall * vec2(1.75, 1.1) + warp * 2.0;
        float fw = max(length(dFdx(p1)), length(dFdy(p1)));
        float k1 = 1.0 - smoothstep(0.25, 0.8, fw);
        float k2 = 1.0 - smoothstep(0.07, 0.24, fw);
        vec3 s1 = k1 > 0.0 ? scoops(p1) : vec3(0.0);
        vec3 s2 = k2 > 0.0 ? scoops(p2) : vec3(0.0);
        float calm = 0.45 + 0.55 * smoothstep(0.3, 0.65, dsNoise(vWall * 0.11 + 5.0));
        k2 *= calm;
        vec2 slope = s1.yz * vec2(0.52, 0.3) * 1.55 * k1 + s2.yz * vec2(1.75, 1.1) * 0.15 * k2;
        N = normalize(N - Ta * slope.x - Tv * slope.y);
        rim = smoothstep(0.42, 0.85, s1.x) * k1;
        extra = (s1.x - 0.3) * 2.6 * k1 + (s2.x - 0.3) * 0.9 * k2;`
        }
        float NdV = clamp(abs(dot(N, V)), 0.0, 1.0);
        vec3 col = iceGlow(vWorld, extra);
        ${
          loose
            ? /* glsl */ `
        // a loose piece is lit from every side: bright through its thin edges, frosted on top
        vec3 above = iceGlow(vec3(vWorld.x, uOval.y + uOval.z, vWorld.z), 0.3);
        col = mix(col, above, 0.45 + 0.45 * pow(1.0 - NdV, 2.0));
        if (block > 0.5) {
          // look into it: the ray bends at the face, then meets milky veils and old fractures at
          // several depths, which slide against each other as you pass
          vec3 I = refract(-V, N, 0.76);
          vec3 a1 = vWorld + I * 0.16;
          vec3 a2 = vWorld + I * 0.42;
          float veil = smoothstep(0.5, 0.85, dsNoise3(a2 * vec3(2.2, 4.2, 2.2) + 3.0));
          float k1 = abs(dsNoise3(a1 * vec3(3.4, 2.2, 3.0) + 17.0) - 0.5);
          float k2 = abs(dsNoise3(a2 * vec3(2.4, 3.6, 2.0) + 41.0) - 0.5);
          float wide = 0.012 + dist * 0.0016;
          float split = (1.0 - smoothstep(0.0, wide, k1)) * 0.8 + (1.0 - smoothstep(0.0, wide * 1.6, k2)) * 0.5;
          float beads = smoothstep(0.78, 0.92, dsNoise3(a1 * 19.0)) * exp(-dist * 0.12);
          vec3 through = iceGlow(vWorld + I * 2.5, vThick.x * 0.5 + 0.6 - 2.6 * veil) * (1.0 + 0.45 * I.y);
          col = mix(through, above, 0.08 + 0.2 * veil + 0.6 * pow(1.0 - NdV, 2.6));
          col += above * (0.3 * split + 0.25 * beads);
          // daylight from the mouth gathers on the side it leaves by
          vec3 md = normalize(uMouth - vWorld);
          col += uMouthLight * vec3(0.6, 0.86, 1.0) * pow(clamp(dot(I, md) * 0.5 + 0.5, 0.0, 1.0), 6.0) * 0.4;
          // a crust of old snow where it lies flat enough to stay
          float crust = N.y > 0.53 ? smoothstep(0.78, 0.98, N.y + (dsNoise3(vWorld * 4.0 + 9.0) - 0.5) * 0.5) : 0.0;
          if (crust > 0.0) col = mix(col, (above * 0.75 + uMouthLight * 0.12) * (0.8 + 0.35 * dsNoise3(vWorld * 23.0)), crust * 0.7);
        } else {
          col += above * smoothstep(0.35, 0.95, N.y) * (0.3 + 0.6 * dsNoise3(vWorld * 7.0)) + uMouthLight * smoothstep(0.5, 1.0, N.y) * 0.1;
        }
        col *= 0.45 + 0.55 * smoothstep(-0.05, 0.45, vWorld.y);`
            : ''
        }

        // light from the mouth, falling off with distance
        vec3 m = uMouth - vWorld;
        float dm = max(length(m), 1e-3);
        float facing = dot(N, m / dm);
        float fall = 1.0 / (1.0 + dm * dm / 330.0);
        col += uMouthLight * fall * (max(facing, 0.0) * 0.55 + pow(clamp(facing * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.16) * vec3(0.62, 0.86, 1.0);

        ${
          loose
            ? ''
            : /* glsl */ `
        // thin bands of ash from old eruptions, folded into the ice
        float lay = vWorld.y * 0.62 + vWorld.x * 0.1 - vWorld.z * 0.045 + dsNoise3(vWorld * 0.13 + 3.0) * 3.2;
        float ln = dsNoise(vec2(lay * 1.35, 3.0));
        float ash = smoothstep(0.66, 0.8, ln);
        if (ash > 0.0) ash *= 0.45 + 0.55 * dsNoise3(vWorld * vec3(1.6, 3.0, 1.2));
        col *= mix(vec3(1.0), vec3(0.34, 0.4, 0.46), ash * 0.8);
        // clouds of fine bubbles and pale healed cracks
        float bub = smoothstep(0.55, 0.85, dsNoise3(vWorld * vec3(0.42, 0.7, 0.3) + 11.0));
        float cr = abs(dsNoise3(vWorld * vec3(0.5, 0.33, 0.6) + 23.0) - 0.5);
        float crack = (1.0 - smoothstep(0.0, 0.012 + fw * 0.05, cr)) * exp(-dist * 0.03);
        col += (bub * 0.1 + crack * 0.16 + rim * 0.1) * (uDay * vec3(0.3, 0.5, 0.62) * (0.25 + fall));`
        }

        // wet ice is a mirror at a glancing angle: the way out glitters along every edge
        vec3 R = reflect(-V, N);
        float fres = 0.035 + 0.965 * pow(1.0 - NdV, 5.0);
        float hit = mouthHit(vWorld, R, 0.35);
        vec3 seen = hit < 1.0 ? iceGlow(vWorld + R * 7.0, 0.5) * 0.8 : vec3(0.0);
        if (hit > 0.0) seen = mix(seen, outside(R) * 1.15, hit);
        col = mix(col, seen, fres * 0.85);
        vec3 H = normalize(V + m / dm + vec3(0.0, 1e-4, 0.0));
        float sp = max(dot(N, H), 0.0);
        col += uMouthLight * fall * (pow(sp, 90.0) * 1.5 + pow(sp, 14.0) * 0.16);

        // a breath of mist towards the daylight
        float haze = 1.0 - exp(-dist * 0.0022);
        col = mix(col, uMouthLight * 0.42 + uDeepIce, haze * (0.35 + 0.65 * (1.0 - smoothstep(0.0, 40.0, dm))));
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  });
}

// The floor: black glacier sand and pebbles, glazed here and there, with the stream down the middle.
function floorMaterial(atmo, P, shape) {
  return new THREE.ShaderMaterial({
    name: 'CaveFloor',
    uniforms: { ...caveUniforms(atmo, P, shape), uStream: { value: shape.stream }, uDrip: { value: shape.drips }, uBlock: { value: shape.blocks } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vWorld = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      CAVE_GLSL +
      SCOOP_GLSL +
      /* glsl */ `
      uniform vec4 uStream;   // half width, meander size, frequency, phase
      uniform vec3 uDrip[4];  // where drops land: x, z, phase
      uniform vec4 uBlock[12]; // x, z, size, on or off
      varying vec3 vWorld;

      // Follow a reflected ray to the wall of the (smooth) tunnel, or out of the mouth.
      vec3 mirror(vec3 P, vec3 R) {
        float hit = mouthHit(P, R, 0.12);
        vec3 far = outside(R);
        if (hit > 0.995) return far;
        vec3 q = P;
        vec2 d = R.xy / uOval.xy;
        float a = max(dot(d, d), 1e-4);
        float t = 0.0;
        for (int i = 0; i < 2; i++) {
          vec2 o = (P.xy - vec2(caveX(-(P.z + R.z * t)), uOval.z)) / uOval.xy;
          float b = dot(o, d);
          t = clamp((-b + sqrt(max(b * b - a * (dot(o, o) - 1.0), 0.0))) / a, 0.0, 70.0);
        }
        q = P + R * t;
        vec3 ice = iceGlow(q, (dsNoise3(q * vec3(0.9, 0.9, 0.5)) - 0.5) * 1.4);
        return mix(ice, far, hit);
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        float v = -vWorld.z;
        vec2 p = vWorld.xz;
        float px = max(length(dFdx(p)), length(dFdy(p)));
        float open = 1.0 - smoothstep(uMouth.z - 12.0, uMouth.z + 3.0, vWorld.z);

        // which side of the waterline are we on?
        float mid = caveX(v) + uStream.y * sin(v * uStream.z + uStream.w);
        float edge = abs(vWorld.x - mid) - uStream.x * (1.0 + 0.3 * sin(v * 0.31 + 1.0) + open * 1.5);
        edge += (dsNoise(p * 0.55 + uSeed) - 0.5) * 2.0 + (dsNoise(p * 2.1) - 0.5) * 0.5;
        float water = 1.0 - smoothstep(-0.06 - px, 0.06 + px, edge);

        // pebbles, large and small
        float kp = 1.0 - smoothstep(0.1, 0.45, px * 2.6);
        vec2 pw = p * 2.6 + vec2(dsNoise(p * 1.1), dsNoise(p * 1.1 + 5.0)) * 1.4;
        float kq = 1.0 - smoothstep(0.1, 0.45, px * 6.5);
        float bump = smoothstep(0.35, 0.7, dsNoise(p * 0.8 + 3.0));
        vec3 s1 = kp * bump > 0.0 ? scoops(pw) : vec3(0.0);
        vec3 s2 = kq > 0.0 ? scoops(p * 6.5 + 7.0) : vec3(0.0);
        vec2 g = s1.yz * 0.5 * bump * kp + s2.yz * 0.3 * kq + (vec2(dsNoise(p * 14.0), dsNoise(p * 14.0 + 9.0)) - 0.5) * 0.5 * kq;
        float tone = 0.6 + 0.8 * dsNoise(pw * 1.3) * kp;
        vec3 stone = mix(vec3(0.01, 0.012, 0.016), vec3(0.05, 0.052, 0.058), 0.5 * tone + 0.35 * dsNoise(p * 9.0) * kq);
        stone *= mix(1.0, 0.5, smoothstep(0.35, 0.8, s1.x) * kp * bump);

        vec3 m = uMouth - vWorld;
        float dm = max(length(m), 1e-3);
        float fall = 1.0 / (1.0 + dm * dm / 330.0);
        vec3 roof = iceGlow(vec3(caveX(v), uOval.y + uOval.z, vWorld.z), 0.6);
        vec3 N = normalize(vec3(g.x, 1.0, g.y));
        vec3 light = roof * (0.3 + 0.45 * N.y) + uMouthLight * fall * (0.12 + 1.4 * max(dot(N, m / dm), 0.0));

        // dry(ish) ground: wet stones that catch the light, and glaze ice near the walls
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);
        float fr = 0.03 + 0.6 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
        vec3 bank = stone * light * 2.2 + mix(roof * 0.5, uMouthLight, mouthHit(vWorld, R, 0.6) * 0.8) * fr * (0.12 + 0.5 * bump * dsNoise(p * 7.0));
        float glaze = smoothstep(0.52, 0.7, dsNoise(p * 0.42 + 31.0) + smoothstep(3.0, 9.0, edge) * 0.35);
        glaze *= smoothstep(0.1, 0.8, edge);
        vec3 col = bank;
        if (glaze > 0.0 && water < 1.0) {
        vec3 Ng = normalize(vec3((dsNoise(p * 1.3) - 0.5) * 0.12, 1.0, (dsNoise(p * 1.3 + 9.0) - 0.5) * 0.12));
        vec3 Rg = reflect(-V, Ng);
        Rg.y = abs(Rg.y);
        float fg = 0.05 + 0.9 * pow(1.0 - clamp(dot(Ng, V), 0.0, 1.0), 4.0);
        vec3 skin = mix(bank * 0.6 + roof * vec3(0.12, 0.2, 0.26), mirror(vWorld, Rg), fg);
        skin += (roof * 0.35 + uMouthLight * fall * 0.25) * smoothstep(0.55, 0.9, dsNoise(p * 3.1) * 0.6 + dsNoise(p * 0.9) * 0.5) * 0.5;
        col = mix(bank, skin, glaze);
        }

        // the stream: it slides towards the light, over the same stones
        if (water > 0.0) {
        float t = uTime;
        float wd = exp(-dist * 0.035);
        vec2 w = vec2(p.x * 1.0, p.y * 0.42 + t * 0.75);
        vec2 gr = vec2(dsNoise(w * 1.7 + vec2(t * 0.13, 0.0)) - dsNoise(w * 1.7 + vec2(0.35 + t * 0.13, 0.0)),
                       dsNoise(w * 1.7 + vec2(4.0, t * 0.2)) - dsNoise(w * 1.7 + vec2(4.0, 0.35 + t * 0.2)));
        gr += 0.6 * vec2(dsNoise(w * 4.3 - vec2(t * 0.2, 0.0)) - dsNoise(w * 4.3 + vec2(0.35 - t * 0.2, 0.0)),
                         dsNoise(w * 4.3 + vec2(9.0, t * 0.4)) - dsNoise(w * 4.3 + vec2(9.0, 0.35 + t * 0.4))) * wd;
        gr *= 0.085 * (0.35 + 0.65 * wd);
        for (int i = 0; i < 4; i++) { // rings where the roof drips
          vec2 dv = p - uDrip[i].xy;
          float r = length(dv);
          float age = fract(t / 4.6 + uDrip[i].z) * 4.6;
          float front = r - age * 0.62;
          float ring = sin(front * 19.0) * exp(-front * front * 14.0) * exp(-age * 0.85) * smoothstep(0.0, 0.1, r);
          gr += dv / max(r, 1e-3) * ring * 0.16;
        }
        vec3 Nw = normalize(vec3(gr.x, 1.0, gr.y));
        vec3 Rw = reflect(-V, Nw);
        Rw.y = abs(Rw.y) + 1e-3;
        float fw = 0.02 + 0.98 * pow(1.0 - clamp(dot(Nw, V), 0.0, 1.0), 5.0);
        float depth = clamp(-edge * 0.55, 0.0, 1.0);
        vec3 bed = stone * light * 2.4 * mix(vec3(0.85), vec3(0.18, 0.5, 0.62), depth) + roof * vec3(0.03, 0.11, 0.15) * depth;
        vec3 stream = mix(bed, mirror(vWorld, Rw), clamp(fw * 1.25 + 0.05, 0.0, 1.0));
        // a bright, broken lip of thin ice along the edge
        float lip = smoothstep(-0.35, -0.04, edge) * smoothstep(0.4, 0.62, dsNoise(p * 1.4 + 13.0));
        stream = mix(stream, roof * 0.55 + uMouthLight * fall * 0.35, lip * 0.55);
        col = mix(col, stream, water);
        }
        // the blocks sit in their own shade, with a little blue light leaking out round the foot
        float under = 0.0;
        for (int i = 0; i < 12; i++) {
          vec2 db = (p - uBlock[i].xy) / uBlock[i].z;
          float k = max(1.0 - 0.3 * dot(db, db), 0.0);
          under = max(under, uBlock[i].w * k * k * k);
        }
        col = col * (1.0 - 0.62 * under) + roof * vec3(0.05, 0.12, 0.16) * under;

        float haze = 1.0 - exp(-dist * 0.0022);
        col = mix(col, uMouthLight * 0.42 + uDeepIce, haze * (0.3 + 0.7 * (1.0 - smoothstep(0.0, 40.0, dm))) * (1.0 - open * 0.7));
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------

function wallGeometry(shape, noise, ox) {
  const nv = 150;
  const na = 170;
  const a0 = -0.62;
  const a1 = Math.PI + 0.62;
  const pos = new Float32Array((nv + 1) * (na + 1) * 3);
  const wall = new Float32Array((nv + 1) * (na + 1) * 2);
  const [W, H, Y] = [shape.oval.x, shape.oval.y, shape.oval.z];
  const mean = (W + H) / 2;
  for (let i = 0; i <= nv; i++) {
    for (let j = 0; j <= na; j++) {
      const a = lerp(a0, a1, j / na);
      // the lip of the mouth is ragged
      const lip = fbm2(noise, Math.cos(a) * 1.6 + ox, Math.sin(a) * 1.6, 3) * 3.4;
      const v = lerp(V0, shape.length + lip, i / nv);
      const cx = Math.cos(a);
      const sy = Math.sin(a);
      // long rolling flutes that run with the river, crossed by slow swells
      const flute = fbm2(noise, a * 2.1 + ox, v * 0.035, 3) * 0.2;
      const swell = noise.noise3d(cx * 1.3 + ox, sy * 1.3, v * 0.11) * 0.13;
      const belly = Math.sin(v * 0.17 + ox) * 0.07 + 0.1 * smoothstep(shape.length - 10, shape.length + 2, v);
      const r = 1 + flute + swell + belly;
      const k = i * (na + 1) + j;
      pos[k * 3] = shape.caveX(v) + cx * W * r;
      pos[k * 3 + 1] = Y + sy * H * r;
      pos[k * 3 + 2] = -v;
      wall[k * 2] = a * mean;
      wall[k * 2 + 1] = v;
    }
  }
  const index = [];
  for (let i = 0; i < nv; i++) {
    for (let j = 0; j < na; j++) {
      const a = i * (na + 1) + j;
      const b = a + na + 1;
      index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aWall', new THREE.BufferAttribute(wall, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  // make sure the normals point into the cave
  const n = g.attributes.normal;
  const mid = Math.floor(nv / 2) * (na + 1) + Math.floor(na / 2); // the crown of the roof
  if (n.getY(mid) > 0) for (let k = 0; k < n.array.length; k++) n.array[k] *= -1;
  const down = (i, j) => -n.getY(i * (na + 1) + j);
  return { geometry: g, down, at: (i, j) => new THREE.Vector3().fromArray(pos, (i * (na + 1) + j) * 3), nv, na };
}

function withThick(g, value, block = 0) {
  const out = g.index ? g.toNonIndexed() : g;
  out.deleteAttribute('uv');
  const n = out.attributes.position.count;
  out.setAttribute('aThick', new THREE.BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? block : value)), 2));
  return out;
}

function icicle(rng, len, r) {
  const rows = 9;
  const pts = [];
  for (let i = 0; i <= rows; i++) {
    const k = i / rows;
    pts.push(new THREE.Vector2(Math.max(0.004, r * Math.pow(1 - k, 1.25) * (1 + 0.13 * Math.sin(k * 21 + len * 9))), -k * len));
  }
  const g = new THREE.LatheGeometry(pts.reverse(), 9);
  const p = g.attributes.position;
  const bend = rng.range(-0.05, 0.05) * len;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + bend * Math.pow(p.getY(i) / len, 2));
  g.computeVertexNormals();
  return g;
}

export default {
  id: 'ice-cave',
  title: 'Ice Cave',
  subtitle: 'Daylight sinking through a blue glacier',
  swatch: ['#8fe0ff', '#0a3a9a'],
  seed: 18,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign();
    const ox = rng.range(0, 500);
    const length = rng.range(34, 40);
    const amp = side * rng.range(2.6, 4.2);
    const freq = rng.range(0.075, 0.095);
    const phase = rng.range(-0.5, 0.3);
    const offset = amp * Math.sin(phase);
    const caveX = (v) => amp * Math.sin(v * freq + phase) - offset;
    const oval = new THREE.Vector3(rng.range(8.2, 9.8), rng.range(6.2, 7.2), 1.3);
    const shape = {
      length,
      caveX,
      oval,
      seed: rng.range(0, 60),
      bend: new THREE.Vector4(amp, freq, phase, offset),
      mouth: new THREE.Vector3(caveX(length), oval.z + 0.6, -length),
      thin: new THREE.Vector4(caveX(17) - side * rng.range(1, 5), oval.y + oval.z, -rng.range(13, 20), rng.range(4.5, 6.5)),
      stream: new THREE.Vector4(rng.range(1.9, 2.5), rng.range(0.8, 1.5), 0.17, rng.range(0, 6)),
      drips: [],
      blocks: [], // where the bigger blocks lie, for their shadows
    };
    const streamX = (v) => caveX(v) + shape.stream.y * Math.sin(v * shape.stream.z + shape.stream.w);
    for (let i = 0; i < 4; i++) {
      const v = 5 + i * 3.6 + rng.range(-1, 1);
      shape.drips.push(new THREE.Vector3(streamX(v) + rng.range(-1.2, 1.2), -v, rng.next()));
    }

    // the sun stands over the way out, just above the roof line
    const out = Math.atan2(shape.mouth.x, length) * (180 / Math.PI);
    const sunDir = sunDirection(out + side * rng.range(-3, 5), P.sunEl);
    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.band ?? 0.55,
      sunDir,
      sunColor: P.sun,
      glow: [P.halo ?? 0.5, 9, P.stars ? 0 : 30, 0.6],
      horizonGlow: P.halo ?? 0.35,
      stars: P.stars,
      milkyWay: P.stars ? 0.6 : 0,
      aurora: P.aurora,
      fog: { density: 0.0007, falloff: 0.006, base: 0 },
      clouds: P.stars ? { cover: 0 } : { cover: 0.36, scale: 1.3, lit: [P.snowSun[0], 1.2], shade: P.snowSky[0], opacity: 0.7, height: 0.2 },
    });

    // ---------------------------------------------------------------- the ice
    const shell = wallGeometry(shape, noise, ox);
    const walls = new THREE.Mesh(shell.geometry, iceMaterial(atmo, P, shape, false));
    walls.frustumCulled = false;
    scene.add(walls);

    const pieces = [];
    // a fringe of icicles round the mouth, and a few clusters further in
    const hang = (i, j, len, r) => {
      if (shell.down(i, j) < 0.62) return; // only where the roof really looks down
      const at = shell.at(i, j);
      pieces.push(withThick(icicle(rng, len, r).translate(at.x, at.y + 0.25, at.z), rng.range(-1.6, -0.6)));
    };
    for (let k = 0; k < 64; k++) {
      const j = Math.floor(lerp(0.24, 0.76, rng.next()) * shell.na);
      const len = 0.35 + 2.3 * Math.pow(rng.next(), 2.2);
      hang(shell.nv - Math.floor(rng.next() * 3), j, len, 0.07 + len * 0.055);
    }
    for (let c = 0; c < 5; c++) {
      const i0 = Math.floor(lerp(0.42, 0.92, rng.next()) * shell.nv);
      const j0 = Math.floor(lerp(0.28, 0.72, rng.next()) * shell.na);
      for (let k = 0; k < 12; k++) {
        const len = 0.25 + 1.3 * Math.pow(rng.next(), 2);
        hang(clamp(i0 + Math.round(rng.range(-3, 3)), 0, shell.nv), clamp(j0 + Math.round(rng.range(-5, 5)), 0, shell.na), len, 0.05 + len * 0.055);
      }
    }
    // blocks that have fallen from the roof: clear chunks with broken faces
    const balls = {}; // one ball of each fineness, its corners shared so the melted edges shade smoothly
    const ball = (detail) => (balls[detail] ??= mergeVertices(new THREE.IcosahedronGeometry(1, detail).deleteAttribute('uv').deleteAttribute('normal'), 1e-3));
    const bits = makeRng(Math.floor(ox * 1000)); // the splinters roll their own dice, so the rest of the cave stays as it was
    const chunk = (x, v, s, detail, rng) => {
      const g = ball(detail).clone();
      const q = g.attributes.position;
      const cuts = [];
      for (let i = 0; i < 13; i++) cuts.push([new THREE.Vector3(rng.range(-1, 1), rng.range(-0.8, 1), rng.range(-1, 1)).normalize(), rng.range(0.58, 0.95)]);
      const dir = new THREE.Vector3();
      for (let i = 0; i < q.count; i++) {
        dir.fromBufferAttribute(q, i).normalize();
        let r = 1.05;
        for (const [n, far] of cuts) {
          // smooth where two faces meet: every edge has melted a little
          const f = far / Math.max(dir.dot(n), 0.05);
          const h = Math.max(0.07 - Math.abs(r - f), 0) / 0.07;
          r = Math.min(r, f) - h * h * 0.0175;
        }
        q.setXYZ(i, dir.x * r, dir.y * r * 0.8, dir.z * r);
      }
      g.rotateZ(bits.range(-0.3, 0.3)).rotateY(rng.range(0, 6)).scale(s * rng.range(0.9, 1.5), s, s);
      g.computeVertexNormals();
      pieces.push(withThick(g.translate(x, s * 0.12, -v), rng.range(-1.4, 0), 1));
      if (blocks.length < 12 && s > 0.2) blocks.push(new THREE.Vector4(x, -v, s * 1.15, 1));
    };
    const blocks = shape.blocks;
    for (let k = 0; k < 15; k++) {
      const v = rng.range(4.5, length - 1);
      const s = (0.25 + 0.65 * Math.pow(rng.next(), 2.4)) * smoothstep(-2, 9, v);
      const x = streamX(v) + rng.sign() * (shape.stream.x + rng.range(-0.4, 3.2) + s * 0.4);
      chunk(x, v, s, s > 0.5 ? 12 : 8, rng);
      // splinters lie where it broke
      if (s > 0.34) {
        for (let i = 0; i < 5; i++) {
          const a = bits.range(0, 6.283);
          const d = s * bits.range(1.3, 2.8);
          chunk(x + Math.cos(a) * d, v + Math.sin(a) * d, s * bits.range(0.07, 0.24), 3, bits);
        }
      }
    }
    Object.values(balls).forEach((g) => g.dispose());
    while (blocks.length < 12) blocks.push(new THREE.Vector4(0, 0, 1, 0));
    const loose = mergeGeometries(pieces);
    pieces.forEach((g) => g.dispose());
    const ice = new THREE.Mesh(loose, iceMaterial(atmo, P, shape, true));
    ice.frustumCulled = false;
    ice.renderOrder = -1; // before the walls behind them
    scene.add(ice);

    // ---------------------------------------------------------------- floor and stream
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 190).rotateX(-Math.PI / 2).translate(0, 0, -78), floorMaterial(atmo, P, shape));
    scene.add(floor);

    // ---------------------------------------------------------------- the world outside
    const peak = rng.range(0, 900);
    const height = (x, z) => {
      const v = -z;
      const past = v - length;
      if (past < 1) return -4;
      const du = x - streamX(v) - Math.max(0, past - 20) * side * 0.12;
      const bank = smoothstep(4 + past * 0.12, 12 + past * 0.3, Math.abs(du));
      const drift = (0.25 + bank * (2.2 + fbm2(noise, x / 24 + ox, z / 24, 3) * 2.4)) * smoothstep(1, 9, past);
      const far = smoothstep(110, 420, past);
      const hills = (P.hills ?? 1) * far * (4 + 95 * Math.pow(ridged2(noise, x / 330 + peak, z / 330, 6), 1.5) + fbm2(noise, x / 60, z / 60, 4) * 7);
      return lerp(-1.2, drift, clamp(bank + smoothstep(60, 100, past), 0, 1)) + hills;
    };
    const rock = lin('#3a4252');
    const snow = lin('#f1f5fb');
    const land = buildTerrain({
      atmo,
      size: 900,
      segments: 230,
      center: [shape.mouth.x, -length - 440],
      height,
      albedo: (x, z, h, nx, ny) => mix3(rock, snow, smoothstep(0.5, 0.72, ny + noise.noise(x / 17, z / 17) * 0.1)),
      sunDir: sunDirection(out + side * 78, Math.max(P.sunEl, 14)),
      sun: lin(...P.snowSun),
      sky: lin(...P.snowSky),
      ground: lin(P.snowSky[0], P.snowSky[1] * 0.35),
      shadowSoftness: 8,
    });
    scene.add(land.mesh);

    // ---------------------------------------------------------------- drops and drifting frost
    const frost = createParticles({ rng, count: 240, box: [16, 10, 26], color: [P.mouth[0], 0.75], size: 0.022, velocity: [0.05, -0.07, -0.1], sway: 0.25, twinkle: 0.9, opacity: 0.8 });
    scene.add(frost.object);
    addUpdater(frost.update);

    const dropGeo = new THREE.SphereGeometry(0.016, 6, 5).scale(1, 2.2, 1);
    const drops = new THREE.InstancedMesh(dropGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin(P.mouth[0], 1.1)), fog: false }), 4);
    drops.frustumCulled = false;
    scene.add(drops);
    const M = new THREE.Matrix4();
    addUpdater((t) => {
      // each drop lands exactly when its ring starts
      shape.drips.forEach((d, i) => {
        const left = (1 - (((t / 4.6 + d.z) % 1) + 1) % 1) * 4.6; // seconds until it lands
        const y = 4.9 * left * left;
        M.makeTranslation(d.x, y < oval.y + oval.z - 0.6 ? y : -5, d.y);
        drops.setMatrixAt(i, M);
      });
      drops.instanceMatrix.needsUpdate = true;
    });

    return {
      post: { exposure: P.exposure, bloom: [0.3, 0.6, 1.15], godRays: P.shaft, vignette: 0.42, grade: P.grade },
      cameraAt(t, pos, target) {
        const v = -1 + Math.sin(t * 0.021) * 3.2;
        const tall = smoothstep(1.2, 0.6, camera.aspect);
        pos.set(streamX(v) + side * 0.9 + Math.sin(t * 0.017) * 0.7, 1.95 + Math.sin(t * 0.23) * 0.06, -v);
        target.set(lerp(shape.mouth.x * 0.72 + Math.sin(t * 0.013) * 1.6, shape.mouth.x, tall), 3.5 + tall * 0.6, -length);
      },
    };
  },
};
