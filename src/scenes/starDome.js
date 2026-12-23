import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { builder } from '../builder.js';
import { DEG, clamp, lerp, lin, smoothstep } from '../util.js';

// Inside an old observatory at night. The dome's shutter stands open on the Milky Way, and a long
// brass and white telescope points out through it. Five units are one metre.
//
// Everything indoors is one merged mesh (plus the turning dome) with one shader: each surface has a
// kind (wood, brass, enamel, books...) painted per pixel. Light comes from a desk lamp, a ring of wall
// lamps and the sky in the slit. The beam from the slit is worked out from the slit's own shape, with
// one small shadow map (drawn once) for the telescope, both on surfaces and in the hazy air.

const COARSE = window.matchMedia('(pointer: coarse)').matches;
const R = 54; // the dome and the round wall under it
const BASE = 18; // height of the wall
const HALF = 18; // half width of the slit
const LOW = 7 * DEG; // the slit starts here
const BACK = -10; // and runs this far past the top
const AZ = 18; // the slit's heading
const FWD = [Math.sin(AZ * DEG), 0, -Math.cos(AZ * DEG)];
const SIDE = [Math.cos(AZ * DEG), 0, Math.sin(AZ * DEG)];

const LAMPS = [-52, -31, -9, 30, 52, 74].map((h) => [Math.sin(h * DEG) * (R - 2.6), 12.2, -Math.cos(h * DEG) * (R - 2.6)]);
const DESK = { x: 11, z: 14.5, turn: -0.5 };
const DESK_LAMP = [DESK.x + 2.6, 6.55, DESK.z - 1.6];

const MOODS = {
  milky: {
    sky: 0, beam: lin('#8fb0ff', 1.15), air: lin('#6f94f0', 0.0105), glow: lin('#6484d8', 0.5), amb: lin('#2a3050', 0.36), warm: lin('#ffc07c', 1), desk: 62, wall: 15, beamEl: 50,
    top: lin('#0a1230', 0.5), low: lin('#2c3f74', 0.5), way: 1.25, stars: 1.0, wall1: '#3a5a60',
    post: { exposure: 1.18, bloom: [0.5, 0.65, 0.82], vignette: 0.42, grade: { contrast: 1.07, saturation: 1.12, lift: '#04050c' } },
  },
  moon: {
    sky: 1, beam: lin('#d8e4ff', 3.0), air: lin('#a0bcf8', 0.0115), glow: lin('#7c9ce0', 0.5), amb: lin('#2c3658', 0.42), warm: lin('#ffc07c', 1), desk: 48, wall: 7, beamEl: 44,
    top: lin('#14264e', 0.6), low: lin('#4d6ca8', 0.62), way: 0.22, stars: 0.6, wall1: '#40596a',
    post: { exposure: 1.06, bloom: [0.5, 0.65, 0.9], vignette: 0.42, grade: { contrast: 1.08, saturation: 1.08, lift: '#04060e' } },
  },
  aurora: {
    sky: 2, beam: lin('#9cf0d0', 1.2), air: lin('#5cd8b8', 0.0085), glow: lin('#5cb0a8', 0.5), amb: lin('#2a3450', 0.4), warm: lin('#ffc07c', 1), desk: 60, wall: 12, beamEl: 50,
    top: lin('#08142c', 0.5), low: lin('#1f4a5c', 0.5), way: 0.12, stars: 0.9, wall1: '#4a4668',
    post: { exposure: 1.14, bloom: [0.55, 0.65, 0.85], vignette: 0.42, grade: { contrast: 1.07, saturation: 1.12, lift: '#03070c' } },
  },
  dusk: {
    sky: 3, beam: lin('#ffb498', 1.5), air: lin('#e0a0b0', 0.0095), glow: lin('#8c94dc', 0.66), amb: lin('#40487c', 0.5), warm: lin('#ffc07c', 1), desk: 46, wall: 13, beamEl: 36,
    top: lin('#2a52a8', 0.75), low: lin('#ff9460', 1.5), way: 0, stars: 0.35, wall1: '#5a5470',
    post: { exposure: 1.0, bloom: [0.42, 0.65, 0.95], vignette: 0.4, grade: { contrast: 1.06, saturation: 1.12, lift: '#08050e' } },
  },
};

// surface kinds
const K = { wall: 0, floor: 1, brass: 2, enamel: 3, iron: 4, dome: 5, wood: 6, chart: 7, glow: 8, globe: 9, rug: 10, book: 11 };

// ---------------------------------------------------------------------------------------------
// The sky outside

const SKY_FS = NOISE_GLSL + /* glsl */ `
  uniform float uTime; uniform vec3 uTop; uniform vec3 uLow; uniform float uWay; uniform float uStars; uniform vec3 uAxis; uniform vec3 uMoon; uniform float uSky; uniform mat3 uSpin; uniform float uPix;
  varying vec3 vDir;
  float fbmS(vec3 p, int n) { float v = 0.0; float a = 0.5; for (int i = 0; i < 6; i++) { if (i >= n) break; v += a * dsNoise3(p); p = p * 2.03 + 1.7; a *= 0.5; } return v; }
  vec3 stars(vec3 rd, float scale, float cut, float gain) {
    vec3 p = rd * scale; vec3 id = floor(p); float h = dsHash13(id);
    if (h < cut) return vec3(0.0);
    vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
    float b = (h - cut) / (1.0 - cut);
    float r = uPix * (0.62 + 0.75 * b * b * b);
    float tw = 0.78 + 0.22 * sin(uTime * (1.0 + h * 5.0) + h * 91.0);
    vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.8, 0.6), dsHash13(id + 7.7));
    return tint * exp(-dot(d, d) / (r * r)) * gain * tw * (0.12 + 5.0 * b * b * b * b);
  }
  void main() {
    vec3 rd = normalize(vDir);
    float y = max(rd.y, 0.0);
    vec3 col = mix(uTop, uLow, exp(-y * 3.4)) * 0.16;
    if (uSky > 2.5) {
      col = mix(uTop, uLow, exp(-y * y * 11.0) * 0.9);
      col = mix(col, vec3(0.86, 0.32, 0.42), 0.55 * exp(-pow(abs(y - 0.34) * 7.0, 2.0)));
      float c = fbmS(vec3(rd.xz / (y + 0.25) * vec2(1.2, 2.6) + uTime * 0.004, 3.0), 5);
      col = mix(col, vec3(1.7, 0.66, 0.42), smoothstep(0.42, 0.7, c) * 0.85);
    }
    vec3 s = uSpin * rd;
    float v = dot(s, uAxis);
    float wob = (fbmS(s * 2.6 + 3.0, 3) - 0.45) * 0.22;
    float w = v + wob;
    float band = exp(-w * w * 26.0);
    float core = exp(-w * w * 120.0);
    vec3 st = stars(s, 70.0, 0.965, 1.2) + stars(s, 160.0, 0.95 - band * 0.06, 0.55) + stars(s, 330.0, 0.93 - band * 0.2, 0.3);
    if (uWay > 0.0) {
      float n = fbmS(s * 10.0 + 0.8 * dsNoise3(s * 5.0), 6);
      float fine = fbmS(s * 34.0 + 5.0, 5);
      // the dark river of dust down the middle, with side streams
      float lane = smoothstep(0.045, 0.0, abs(w + (n - 0.48) * 0.3) - 0.004 - 0.05 * fine) * 0.9;
      lane = max(lane, smoothstep(0.5, 0.66, fbmS(s * 23.0 + 11.0, 5)) * 0.6 * band);
      vec3 cloud = mix(vec3(0.13, 0.22, 0.74), vec3(1.0, 0.6, 0.4), clamp(core * 1.25 * smoothstep(0.2, 0.6, n), 0.0, 1.0));
      float lum = band * (0.16 + 1.1 * n * n) + core * 0.75 * (0.35 + n);
      col += cloud * lum * (1.0 - lane) * (0.25 + 1.55 * fine) * uWay * 0.85;
      col += vec3(0.95, 0.2, 0.36) * smoothstep(0.62, 0.8, fbmS(s * 9.0 + 27.0, 4)) * band * uWay * 0.35;
      st *= 1.0 - lane * 0.6;
      col += st * (0.7 + 0.9 * band) * uStars;
    } else col += st * uStars * smoothstep(0.1, 0.55, y);
    if (uSky > 0.5 && uSky < 1.5) {
      float md = dot(rd, uMoon);
      vec3 mr = normalize(cross(uMoon, vec3(0.0, 1.0, 0.0)));
      vec3 mu = cross(mr, uMoon);
      vec2 q = vec2(dot(rd, mr), dot(rd, mu)) / 0.05;
      float r = length(q);
      if (md > 0.0) {
        float z = sqrt(max(1.0 - r * r, 1e-4));
        float sea = smoothstep(0.42, 0.62, fbmS(vec3(q * 1.5, 7.0), 5));
        float lit = smoothstep(-0.12, 0.5, dot(vec3(q, z), vec3(-0.5, 0.25, 0.83)));
        col = mix(col, vec3(1.0, 0.95, 0.86) * (1.5 - 0.95 * sea) * lit * 0.72, 1.0 - smoothstep(0.97, 1.0, r));
        col += vec3(0.5, 0.62, 0.95) * (0.16 * exp(-r * 0.6) + 0.07 * exp(-r * 0.18));
      }
    }
    if (uSky > 1.5 && uSky < 2.5 && rd.y > 0.03) {
      // curtains of aurora, sampled on stacked sheets
      vec3 acc = vec3(0.0);
      float j = dsHash12(gl_FragCoord.xy);
      for (int i = 0; i < 26; i++) {
        float f = (float(i) + j) / 26.0;
        vec2 p = rd.xz * ((1.0 + f * 1.7) / rd.y);
        p = vec2(p.x * 0.93 + p.y * 0.36, p.y * 0.93 - p.x * 0.36);
        float t = uTime * 0.045;
        float w1 = 0.9 * sin(p.x * 0.8 + t * 1.6) + (dsNoise(vec2(p.x * 0.7 + t, 1.7)) - 0.5) * 2.0;
        float d1 = -p.y - 2.3 - w1; float d2 = -p.y - 4.4 - 1.3 * w1; float d3 = -p.y - 1.15 + 0.6 * w1;
        float c = exp(-d1 * d1 * 60.0) + 0.7 * exp(-d2 * d2 * 26.0) + 0.6 * exp(-d3 * d3 * 90.0);
        float rays = 0.12 + 1.1 * pow(max(dsNoise(vec2(p.x * 11.0 + t * 5.0, 0.5)), 1e-3), 1.6);
        acc += mix(vec3(0.1, 1.0, 0.52), vec3(0.62, 0.22, 0.95), smoothstep(0.2, 0.9, f)) * c * rays * smoothstep(0.0, 0.08, f) * (1.0 - f);
      }
      col += acc / 26.0 * 11.0 * smoothstep(0.03, 0.2, rd.y);
    }
    gl_FragColor = vec4(max(col, 0.0), 1.0);
  }`;

function createNight(P, atmo, axis, moon) {
  const uniforms = {
    uTime: atmo.uniforms.uTime, uTop: { value: new THREE.Color(...P.top) }, uLow: { value: new THREE.Color(...P.low) }, uWay: { value: P.way }, uStars: { value: P.stars },
    uAxis: { value: axis }, uMoon: { value: moon }, uSky: { value: P.sky }, uSpin: { value: new THREE.Matrix3() }, uPix: { value: 0.0015 },
  };
  const m = new THREE.ShaderMaterial({
    name: 'DomeNight',
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: SKY_FS,
    side: THREE.BackSide, depthWrite: false, depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), m);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (r, s, cam) => {
    mesh.position.setFromMatrixPosition(cam.matrixWorld);
    mesh.scale.setScalar(cam.far * 0.5);
    mesh.updateMatrixWorld();
  };
  return { mesh, uniforms };
}

// ---------------------------------------------------------------------------------------------
// Light and materials indoors

const ROOM = /* glsl */ `
  uniform float uTime;
  uniform float uTurn;
  uniform vec3 uBeamL; uniform vec3 uBeamC; uniform vec3 uAirC; uniform vec3 uGlowC; uniform vec3 uAmb; uniform vec3 uWarm;
  uniform float uDesk; uniform float uWall;
  uniform vec3 uLamps[6];
  uniform vec3 uDeskLamp;
  uniform sampler2D uShade; uniform vec3 uShadeC; uniform vec3 uShadeU; uniform vec3 uShadeV; uniform vec2 uShadeSize;
  const float R = ${R.toFixed(1)};
  const vec3 C = vec3(0.0, ${BASE.toFixed(1)}, 0.0);
  // the opening, for a point on the dome; positive inside. The dome turns by uTurn.
  float slitAt(vec3 h) {
    float c = cos(uTurn); float s = sin(uTurn);
    vec2 q = vec2(c * h.x - s * h.z, s * h.x + c * h.z);
    float side = q.x * ${SIDE[0].toFixed(5)} + q.y * ${SIDE[2].toFixed(5)};
    float fwd = q.x * ${FWD[0].toFixed(5)} + q.y * ${FWD[2].toFixed(5)};
    return min(min(${HALF.toFixed(1)} - abs(side), h.y - ${(Math.sin(LOW) * R).toFixed(2)}), fwd - (${BACK.toFixed(1)}));
  }
  float toDome(vec3 p, vec3 d) {
    vec3 q = p - C;
    float b = dot(q, d);
    return -b + sqrt(max(b * b - dot(q, q) + R * R, 0.0));
  }
  float beamAt(vec3 p) {
    float t = toDome(p, uBeamL);
    vec3 h = p + uBeamL * t - C;
    float soft = 0.7 + t * 0.03;
    return smoothstep(-soft, soft, slitAt(h));
  }
  float shadeTap(vec3 p, vec2 o) {
    vec3 q = p - uShadeC;
    vec2 uv = (vec2(dot(q, uShadeU), dot(q, uShadeV)) + o) / uShadeSize;
    if (max(abs(uv.x), abs(uv.y)) > 0.99) return 1.0;
    return textureLod(uShade, uv * 0.5 + 0.5, 0.0).r > dot(q, uBeamL) + 0.55 ? 0.0 : 1.0;
  }
  // the lit haze between the eye and p
  vec3 airTo(vec3 p) {
    vec3 d = p - cameraPosition;
    float l = length(d);
    float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float acc = 0.0;
    for (int i = 0; i < AIRN; i++) {
      vec3 q = cameraPosition + d * ((float(i) + j) / float(AIRN));
      if (length(q.xz) > R || q.y > BIGY) continue;
      float m = beamAt(q);
      if (m > 0.01) acc += m * shadeTap(q, vec2(0.0)) * (0.62 + 0.76 * dsNoise3(q * vec3(0.09, 0.05, 0.09) + vec3(uTime * 0.03, -uTime * 0.02, 0.0)));
    }
    vec3 warm = vec3(0.0);
    // a halo of lit dust round the desk lamp, in closed form
    vec3 rd = d / max(l, 1e-3);
    vec3 s = uDeskLamp - cameraPosition;
    float b = dot(s, rd);
    float h = sqrt(max(dot(s, s) - b * b, 0.4));
    warm = uWarm * uDesk * 0.0004 * (atan((l - b) / h) + atan(b / h)) / h;
    return uAirC * acc * l / float(AIRN) * 0.2 + warm;
  }
  vec3 roomLight(vec3 p, vec3 n) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      vec3 d = uLamps[i] - p;
      float l2 = max(dot(d, d), 1.0);
      sum += uWarm * uWall * max(dot(n, d) / sqrt(l2) * 0.8 + 0.2, 0.0) / (l2 + 6.0);
    }
    vec3 d = uDeskLamp - p;
    float l2 = max(dot(d, d), 0.3);
    float l = sqrt(l2);
    float dl = max(dot(n, d) / l * 0.9 + 0.1, 0.0) / (l2 + 5.0);
    // the shade throws the light down; a little leaks up
    float cone = mix(0.2, 1.0, smoothstep(-0.25, 0.3, d.y / l));
    // the desk keeps it off the floor beneath
    if (p.y < 3.6) {
      vec3 h = p + d * ((3.8 - p.y) / max(d.y, 0.2)) - vec3(${DESK.x.toFixed(2)}, 0.0, ${DESK.z.toFixed(2)});
      vec2 q = vec2(h.x * ${Math.cos(DESK.turn).toFixed(4)} - h.z * ${Math.sin(DESK.turn).toFixed(4)}, h.x * ${Math.sin(DESK.turn).toFixed(4)} + h.z * ${Math.cos(DESK.turn).toFixed(4)});
      cone *= smoothstep(-0.5, 0.9, max(abs(q.x) - 4.6, abs(q.y) - 2.5));
    }
    sum += uWarm * uDesk * dl * cone;
    // the open sky in the slit, a broad soft light
    vec3 sk = C + vec3(${(FWD[0] * 34).toFixed(2)}, 34.0, ${(FWD[2] * 34).toFixed(2)}) - p;
    float sl = max(length(sk), 1.0);
    float w = max(dot(n, sk) / sl * 0.62 + 0.38, 0.0);
    sum += uGlowC * w * w * 430.0 / (sl * sl + 900.0);
    // the lamps behind us, as one soft light
    float bk = max(dot(n, vec3(0.5, 0.28, 0.82)) * 0.6 + 0.4, 0.0);
    sum += uWarm * (uWall * 0.010 + 0.06) * bk * bk;
    return sum + uAmb * (0.7 + 0.3 * n.y);
  }
  // what polished metal sees
  vec3 roomEnv(vec3 p, vec3 r, float gloss) {
    float t = toDome(p, r);
    vec3 h = p + r * t;
    vec3 col = mix(vec3(0.05, 0.035, 0.025), vec3(0.16, 0.1, 0.06), smoothstep(0.0, 22.0, h.y)) * (uAmb * 2.0 + uWarm * uWall * 0.05 + uGlowC * 0.6);
    if (h.y > C.y) col += (uGlowC * 0.8 + uBeamC * 0.22) * smoothstep(-2.0, 2.0, slitAt(h - C));
    if (h.y < 0.0) { vec3 f = p + r * (p.y / max(-r.y, 0.02)); col = vec3(0.16, 0.09, 0.05) * (roomLight(f, vec3(0.0, 1.0, 0.0)) * 0.6); }
    for (int i = 0; i < 6; i++) { vec3 d = uLamps[i] - p; col += uWarm * uWall * 0.13 * pow(max(dot(r, d / max(length(d), 1e-2)), 1e-4), gloss); }
    vec3 d = uDeskLamp - p;
    col += uWarm * uDesk * 0.035 * pow(max(dot(r, d / max(length(d), 1e-2)), 1e-4), gloss * 0.6);
    return col;
  }
`.replace('BIGY', (BASE + R).toFixed(1)).replace(/AIRN/g, COARSE ? '7' : '12'); // fewer steps through the haze on phones

const ROOM_VS = /* glsl */ `
  attribute vec3 color; attribute vec2 aInfo;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vO; varying vec2 vK;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vP = w.xyz; vN = mat3(modelMatrix) * normal; vC = color; vO = position; vK = aInfo;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const ROOM_FS = NOISE_GLSL + ROOM + /* glsl */ `
  uniform vec3 uPaint;
  varying vec3 vP; varying vec3 vN; varying vec3 vC; varying vec3 vO; varying vec2 vK;
  float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a; vec2 ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0)); }
  float grain(vec2 q) { return dsNoise(q * vec2(0.6, 9.0)) * 0.6 + dsNoise(q * vec2(1.6, 31.0)) * 0.4; }
  // a sky chart: rings, spokes, stars and the figures that join them
  vec3 chart(vec2 q, float seed) {
    vec3 paper = vec3(0.045, 0.09, 0.19);
    vec3 ink = vec3(0.85, 0.74, 0.5);
    float r = length(q);
    float px = max(fwidth(q.x) + fwidth(q.y), 1e-4) * 0.7;
    float a = atan(q.x, abs(q.y) < 1e-4 ? 1e-4 : q.y);
    float l = 0.0;
    for (int i = 1; i <= 4; i++) l = max(l, 1.0 - smoothstep(0.0, 0.006 + px, abs(r - 0.21 * float(i))));
    l = max(l, (1.0 - smoothstep(0.0, 0.004 + px, abs(fract(a / 6.2832 * 12.0) - 0.5) / 12.0 * 6.2832 * r)) * step(r, 0.84));
    l = max(l, (1.0 - smoothstep(0.0, 0.012 + px, abs(r - 0.9))) );
    float tick = step(0.6, fract(a / 6.2832 * 72.0)) * step(0.86, r) * step(r, 0.9);
    vec3 c = mix(paper * (0.8 + 0.5 * dsNoise(q * 3.0 + seed)), ink, max(l * 0.5, tick * 0.5) / (1.0 + px * 30.0));
    vec2 prev = vec2(0.0);
    for (int i = 0; i < 16; i++) {
      vec3 h = dsHash33(vec3(float(i), seed, 2.0));
      float an = float(i / 4) * 1.57 + h.x * 1.3;
      vec2 s = vec2(sin(an), cos(an)) * (0.15 + 0.62 * h.y);
      if (i % 4 != 0) c = mix(c, ink, 0.6 * (1.0 - smoothstep(0.0, 0.007 + px, seg(q, prev, s))) / (1.0 + px * 20.0));
      c = mix(c, vec3(1.0, 0.95, 0.8), 1.0 - smoothstep(0.012 + 0.016 * h.z, 0.02 + 0.016 * h.z + px, length(q - s)));
      prev = s;
    }
    float e = max(abs(q.x), abs(q.y));
    return mix(c, vec3(0.7, 0.6, 0.42), smoothstep(0.955, 0.965, e));
  }
  void main() {
    int k = int(vK.x + 0.5);
    if (k == 5 && slitAt(vP - C) > 0.0) discard;
    vec3 V = cameraPosition - vP;
    float dist = max(length(V), 1e-2);
    V /= dist;
    vec3 n = vN / max(length(vN), 1e-4);
    if (dot(n, V) < 0.0) n = -n;
    float px = max(max(length(dFdx(vP)), length(dFdy(vP))), 1e-4);
    vec3 alb = vC;
    float metal = 0.0; float coat = 0.0; float gloss = 60.0; float ao = 1.0; float self = 0.0;
    float rad = length(vP.xz);
    if (k == 0) {
      // plaster above, panelling below, with a painted frieze of phases of the moon between
      float a = atan(vP.x, abs(vP.z) < 1e-3 ? 1e-3 : -vP.z) * R;
      float y = vP.y;
      float pl = 0.75 + 0.35 * dsNoise(vec2(a, y) * 0.35) + 0.12 * dsNoise(vec2(a, y) * 2.2);
      alb = uPaint * pl;
      if (y < 7.0) {
        float u = abs(fract(a / 4.71) - 0.5) * 4.71;
        float v = abs(y - 3.7);
        float d = max(u - 1.75, v - 2.35);
        alb = vec3(0.17, 0.085, 0.042) * (0.6 + 0.7 * grain(vec2(y, a) * 0.8));
        alb *= 0.55 + 0.45 * smoothstep(0.0, 0.16, abs(d)) + 0.2 * smoothstep(0.1, -0.2, d);
        coat = 0.05;
      } else if (y < 8.7) {
        alb = vec3(0.11, 0.06, 0.035);
        vec2 q = vec2(mod(a, 2.355) - 1.1775, y - 7.85);
        float ph = floor(a / 2.355);
        float disc = 1.0 - smoothstep(0.42, 0.42 + px, length(q));
        float cut = 1.0 - smoothstep(0.42, 0.42 + px, length(q - vec2(mod(ph, 8.0) * 0.22 - 0.77, 0.0)));
        alb = mix(alb, vec3(0.78, 0.55, 0.24), disc * (1.0 - cut * 0.92));
        coat = 0.06;
      }
      ao = 0.55 + 0.45 * smoothstep(0.0, 5.0, y);
      ao *= 0.6 + 0.4 * smoothstep(18.0, 13.0, y);
    } else if (k == 1) {
      // boards, with a great inlaid star round the pier
      vec2 q = vP.xz;
      float row = floor(q.x / 1.15);
      float len = q.y + dsHash12(vec2(row, 3.0)) * 19.0;
      float id = floor(len / 13.0);
      float tone = dsHash12(vec2(row, id));
      alb = mix(vec3(0.2, 0.1, 0.05), vec3(0.34, 0.18, 0.085), tone) * (0.62 + 0.6 * grain(vec2(len, q.x)));
      float gap = min(abs(fract(q.x / 1.15) - 0.5) * -1.0 + 0.5, 1.0);
      alb *= 0.45 + 0.55 * smoothstep(0.0, 0.035 + px * 0.5, gap);
      alb *= 0.6 + 0.4 * smoothstep(0.0, 0.05 + px * 0.5, min(fract(len / 13.0), 1.0 - fract(len / 13.0)) * 13.0);
      float a = atan(q.x, abs(q.y) < 1e-3 ? 1e-3 : -q.y) - ${(AZ * DEG).toFixed(4)};
      float s8 = abs(fract(a / 6.28318 * 8.0 + 0.5) - 0.5) * 2.0;
      float s4 = abs(fract(a / 6.28318 * 4.0 + 0.5) - 0.5) * 2.0;
      float star = max(mix(20.0, 7.5, pow(max(s4, 1e-4), 0.55)), mix(15.0, 7.5, pow(max(s8, 1e-4), 0.55)));
      float in1 = 1.0 - smoothstep(star - 0.05, star + 0.05 + px, rad);
      float half1 = step(0.5, fract(a / 6.28318 * 8.0));
      alb = mix(alb, mix(vec3(0.5, 0.33, 0.15), vec3(0.1, 0.05, 0.035), half1) * (0.7 + 0.45 * grain(q.yx)), in1);
      float ring = max(1.0 - smoothstep(0.2, 0.2 + px, abs(rad - 21.5)), 1.0 - smoothstep(0.1, 0.1 + px, abs(rad - 22.6)));
      alb = mix(alb, vec3(0.62, 0.42, 0.18), ring);
      coat = 0.045 + 0.02 * tone; gloss = 40.0;
      // things standing on the floor
      ao = 0.45 + 0.55 * smoothstep(0.0, 6.0, R - rad);
      ao *= 0.35 + 0.65 * smoothstep(4.0, 9.0, rad);
      ao *= 0.5 + 0.5 * smoothstep(3.0, 7.5, length(q - vec2(${DESK.x.toFixed(1)}, ${DESK.z.toFixed(1)})));
      ao *= 0.55 + 0.45 * smoothstep(2.0, 6.5, length(q - vec2(-26.0, -20.0)));
      ao *= 0.6 + 0.4 * smoothstep(1.0, 4.5, length(q - vec2(-18.0, 11.0)));
      ao *= 0.6 + 0.4 * smoothstep(1.2, 4.0, length(q - vec2(-3.4, 16.2)));
    } else if (k == 2) {
      metal = 1.0;
      float br = dsNoise(vec2(vO.y * 23.0 + vO.x * 5.0, vO.z * 23.0));
      alb *= 0.86 + 0.24 * br * (1.0 - smoothstep(0.05, 0.3, px)) + 0.08 * dsNoise3(vO * 0.6);
      gloss = 110.0;
    } else if (k == 3) { coat = 0.055; gloss = 160.0; alb *= 0.92 + 0.1 * dsNoise3(vO * 0.5); }
    else if (k == 4) { coat = 0.05; gloss = 30.0; alb *= 0.7 + 0.5 * dsNoise3(vO * 1.7); }
    else if (k == 5) {
      // boards between the ribs, laid in rings
      float el = asin(clamp((vP.y - C.y) / R, 0.0, 0.9999));
      float a = atan(vO.x, abs(vO.z) < 1e-3 ? 1e-3 : -vO.z);
      float row = el * R / 1.9;
      float gore = floor(a / 6.28318 * 28.0);
      float tone = dsHash12(vec2(gore, floor(row)));
      alb = mix(vec3(0.17, 0.085, 0.045), vec3(0.32, 0.17, 0.085), tone) * (0.6 + 0.65 * grain(vec2(a * R * 0.6, row * 1.9)));
      alb *= 0.42 + 0.58 * smoothstep(0.0, 0.05 + px * 0.4, min(fract(row), 1.0 - fract(row)));
      ao = 0.75 + 0.25 * smoothstep(0.0, 0.2, el);
    } else if (k == 6) { alb *= 0.6 + 0.7 * grain(vec2(vO.x + vO.z * 0.7, vO.y + vO.z * 0.4)); coat = 0.05; gloss = 50.0; }
    else if (k == 7) { alb = chart(vC.xy * 2.0 - 1.0, vC.z * 37.0); coat = 0.03; }
    else if (k == 9) {
      // a globe of the heavens
      vec3 g = normalize(vO - vec3(-18.0, 6.4, 11.0));
      float an = uTime * 0.05;
      g = vec3(cos(an) * g.x - sin(an) * g.z, g.y, sin(an) * g.x + cos(an) * g.z);
      float lon = atan(g.x, abs(g.z) < 1e-4 ? 1e-4 : g.z);
      float lat = asin(clamp(g.y, -0.9999, 0.9999));
      float gl = min(abs(fract(lon / 0.5236 + 0.5) - 0.5) * 0.5236 * cos(lat), abs(fract(lat / 0.5236 + 0.5) - 0.5) * 0.5236);
      alb = mix(vec3(0.05, 0.12, 0.25), vec3(0.1, 0.22, 0.36), dsFbm3(g * 3.0));
      alb = mix(alb, vec3(0.8, 0.62, 0.32), 0.7 * (1.0 - smoothstep(0.006, 0.02 + px * 0.3, gl)));
      vec3 c = g * 7.0; vec3 h = dsHash33(floor(c));
      alb = mix(alb, vec3(1.0, 0.9, 0.65), step(0.6, h.x) * (1.0 - smoothstep(0.09, 0.16, length(fract(c) - 0.3 - 0.4 * h))));
      coat = 0.07; gloss = 200.0;
    } else if (k == 10) {
      vec2 q = vC.xy * 2.0 - 1.0;
      float e = max(abs(q.x), abs(q.y));
      alb = mix(vec3(0.3, 0.05, 0.05), vec3(0.06, 0.09, 0.2), step(0.72, e));
      alb = mix(alb, vec3(0.62, 0.46, 0.25), step(0.68, e) * step(e, 0.72) + step(0.93, e) * step(e, 0.96));
      float m = abs(fract(q.x * 3.0) - 0.5) + abs(fract(q.y * 2.0) - 0.5);
      alb = mix(alb, vec3(0.62, 0.42, 0.22), (1.0 - smoothstep(0.03, 0.08, abs(m - 0.3))) * step(e, 0.66));
      alb *= 0.7 + 0.5 * dsNoise(vP.xz * 7.0);
      ao = 0.75;
    } else if (k == 11) { alb *= 0.75 + 0.4 * dsNoise3(vO * 4.0); coat = 0.02; }

    vec3 L = roomLight(vP, n) * ao;
    vec3 col = alb * L;
    float nb = dot(n, uBeamL);
    if (nb > 0.0) {
      float b = beamAt(vP + n * 0.1);
      if (b > 0.005) {
        float s = 0.0;
        float spin = dsHash12(gl_FragCoord.xy) * 6.283;
        for (int i = 0; i < 8; i++) { float a = spin + float(i) * 2.4; s += shadeTap(vP + n * 0.25, vec2(cos(a), sin(a)) * 0.75 * sqrt((float(i) + 0.5) / 8.0)); }
        float m = b * s / 8.0;
        col += alb * uBeamC * nb * m;
        vec3 H = uBeamL + V; H /= max(length(H), 1e-3);
        col += uBeamC * (coat * 6.0 + metal * 1.2) * mix(vec3(1.0), alb * 1.5, metal) * pow(max(dot(n, H), 1e-4), gloss) * m;
      }
    }
    if (metal + coat > 0.0) {
      vec3 r = reflect(-V, n);
      float f = pow(max(1.0 - max(dot(n, V), 0.0), 1e-4), 5.0);
      vec3 env = roomEnv(vP + n * 0.1, r, gloss);
      col = mix(col, col * 0.22, metal);
      col += env * mix(vec3(coat + (0.55 - coat) * f), alb * 1.7 + vec3(0.3) * f, metal) * mix(ao, 1.0, metal);
    }
    col += vC * vK.y;
    gl_FragColor = vec4(max(col + airTo(vP), 0.0), 1.0);
  }`;

// ---------------------------------------------------------------------------------------------
// Building the room

const BRASS = [0.78, 0.55, 0.22];
const IRON = [0.075, 0.08, 0.09];
const WHITE = [0.86, 0.83, 0.76];
const WOOD = [0.3, 0.155, 0.07];
const DARKWOOD = [0.16, 0.08, 0.04];

function buildDome() {
  const b = builder();
  const steps = 26;
  const profile = [];
  for (let i = 0; i <= steps; i++) { const e = (i / steps) * Math.PI / 2; profile.push([Math.cos(e) * R, BASE + Math.sin(e) * R]); }
  b.lathe(0, 0, 0, profile, 120, WOOD, K.dome);
  const world = (s, y, f, r = 1) => [(SIDE[0] * s + FWD[0] * f) * r, BASE + y * r, (SIDE[2] * s + FWD[2] * f) * r];
  // ribs, stopping at the shutter
  for (let k = 0; k < 28; k++) {
    const a = (k / 28) * Math.PI * 2;
    const run = [];
    for (let i = 0; i <= 20; i++) {
      const e = (i / 20) * 86 * DEG;
      const x = Math.sin(a) * Math.cos(e) * R, y = Math.sin(e) * R, z = -Math.cos(a) * Math.cos(e) * R;
      const s = x * SIDE[0] + z * SIDE[2];
      const f = x * FWD[0] + z * FWD[2];
      if (Math.abs(s) < HALF + 0.6 && f > BACK - 1 && y > Math.sin(LOW) * R - 1) break;
      run.push([x * 0.985, BASE + y * 0.985, z * 0.985]);
    }
    if (run.length > 1) b.rod(run, 0.5, DARKWOOD, K.wood, 0, 4);
  }
  for (const e of [26, 52]) {
    const pts = [];
    const flush = () => { if (pts.length > 1) b.rod(pts.splice(0), 0.32, IRON, K.iron, 0, 4); pts.length = 0; };
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * Math.PI * 2;
      const x = Math.sin(a) * Math.cos(e * DEG) * R, z = -Math.cos(a) * Math.cos(e * DEG) * R;
      if (Math.abs(x * SIDE[0] + z * SIDE[2]) < HALF + 0.6 && x * FWD[0] + z * FWD[2] > BACK) flush();
      else pts.push([x * 0.975, BASE + Math.sin(e * DEG) * R * 0.975, z * 0.975]);
    }
    flush();
  }
  // the frame of the slit: two great iron arches with brass rails, a sill, and rungs behind
  const rr = Math.sqrt(R * R - HALF * HALF);
  const from = Math.asin((Math.sin(LOW) * R) / rr);
  const to = Math.PI / 2 + Math.asin(-BACK / rr);
  for (const s of [-1, 1]) {
    const arc = (off, r) => Array.from({ length: 33 }, (_, i) => { const e = lerp(from, to, i / 32); return world(s * (HALF + off), Math.sin(e) * rr * r, Math.cos(e) * rr * r); });
    b.rod(arc(0.5, 0.985), 0.95, IRON, K.iron, 0, 6);
    b.rod(arc(-0.35, 0.965), 0.32, BRASS, K.brass, 0, 6);
  }
  const bar = (e, r, c, k) => b.rod([-1, -0.5, 0, 0.5, 1].map((s) => world(s * (HALF + 0.6), Math.sin(e) * rr * 0.985, Math.cos(e) * rr * 0.985)), r, c, k, 0, 6);
  bar(from, 0.9, IRON, K.iron);
  bar(to, 0.9, IRON, K.iron);
  // the toothed ring it turns on
  for (let i = 0; i < 150; i++) {
    const a = (i / 150) * Math.PI * 2;
    b.at(Math.sin(a) * (R - 1.0), BASE + 0.5, -Math.cos(a) * (R - 1.0), -a).box(0, 0, 0, 1.15, 0.8, 0.7, BRASS, K.brass);
  }
  b.home();
  b.lathe(0, 0, 0, [[R - 0.7, BASE + 0.1], [R - 0.7, BASE + 1.3], [R, BASE + 1.3]], 96, IRON, K.iron);
  return b.geometry();
}

function buildTelescope() {
  const b = builder();
  const M = new THREE.Vector3(3.4, 21.5, 0.2);
  const D = new THREE.Vector3(Math.sin(25 * DEG) * 0.74, 0.64, -Math.cos(25 * DEG) * 0.74).normalize();
  const along = (s) => M.clone().addScaledVector(D, s);
  const aim = (s, dir = D, from = M) => {
    const p = from.clone().addScaledVector(dir, s);
    return b.at(p.x, p.y, p.z, Math.atan2(dir.x, dir.z), Math.atan2(Math.hypot(dir.x, dir.z), dir.y));
  };
  // tube
  aim(0);
  b.lathe(0, 0, 0, [[2.35, -15], [2.45, -14.6], [2.9, 4], [3.15, 19]], 44, WHITE, K.enamel);
  for (const [y, r, h] of [[-14.8, 2.5, 0.5], [-9, 2.64, 0.35], [-2.4, 2.84, 0.6], [2.8, 2.98, 0.6], [11, 3.08, 0.35], [18.6, 3.25, 0.6]]) b.lathe(0, 0, 0, [[r - 0.12, y - h - 0.14], [r + 0.16, y - h], [r + 0.16, y + h], [r - 0.12, y + h + 0.14]], 44, BRASS, K.brass);
  b.lathe(0, 0, 0, [[3.5, 19.1], [3.62, 19.4], [3.62, 26], [3.72, 26.1], [3.72, 26.7], [3.35, 26.7], [3.3, 19.6]], 44, WHITE, K.enamel);
  b.lathe(0, 0, 0, [[3.72, 25.9], [3.84, 26.1], [3.84, 26.8], [3.36, 26.85]], 44, BRASS, K.brass);
  b.lathe(0, 0, 0, [[3.3, 21], [0.01, 21.4]], 32, [0.01, 0.015, 0.03], K.enamel);
  // tail: drawtube, focus wheels, eyepiece
  b.lathe(0, 0, 0, [[2.35, -15], [1.7, -15.8], [1.25, -16], [1.25, -18.6], [1.4, -18.7], [1.4, -19.2], [0.8, -19.3], [0.8, -20.8], [0.95, -20.9], [0.95, -21.5], [0.45, -21.6], [0.4, -22.6], [0.62, -22.8], [0.01, -22.85]], 28, BRASS, K.brass);
  for (const s of [-1, 1]) {
    b.rod([[s * 1.2, -17.3, 0], [s * 2.3, -17.3, 0]], 0.13, BRASS, K.brass, 0, 8);
    for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.2832; b.rod([[s * 2.3, -17.3 + 0.62 * Math.cos(a), 0.62 * Math.sin(a)], [s * 2.3, -17.3 + 0.62 * Math.cos(a + 0.5236), 0.62 * Math.sin(a + 0.5236)]], 0.12, BRASS, K.brass, 0, 6); }
  }
  // finder on top of the tube, on two brackets (local +z is up and back, seen from the tube)
  for (const [y, h] of [[-12, 0], [-5.5, 0]]) b.rod([[-2.2, y, 1.4], [-3.5, y, 2.3 + h]], 0.16, BRASS, K.brass, 0, 6);
  b.lathe(-3.7, 0, 2.5, [[0.01, -16.8], [0.42, -16.7], [0.42, -15.6], [0.62, -15.4], [0.62, -3.6], [0.85, -3.3], [0.85, -1.6], [0.7, -1.6]], 20, BRASS, K.brass);
  // mount: iron pier, polar housing, declination axis with a counterweight, two great wheels
  b.home();
  b.lathe(0, 0, 0, [[5.6, 0], [5.6, 0.7], [4.9, 1.0], [3.4, 1.6], [2.5, 3.2], [2.1, 6], [1.95, 13.5], [2.5, 14.4], [2.7, 15.2], [2.7, 16.1], [1.5, 16.6]], 40, IRON, K.iron);
  b.lathe(0, 0, 0, [[2.78, 14.9], [2.9, 15.1], [2.9, 15.6], [2.78, 15.8]], 40, BRASS, K.brass);
  for (let i = 0; i < 10; i++) { const a = (i / 10) * 6.2832; b.lathe(Math.cos(a) * 5.1, 0.7, Math.sin(a) * 5.1, [[0.34, 0.1], [0.34, 0.5], [0.01, 0.56]], 6, BRASS, K.brass); }
  const polar = new THREE.Vector3(-0.25, 0.72, -0.64).normalize();
  const hub = new THREE.Vector3(0, 17.6, 0.9);
  aim(0, polar, hub);
  b.lathe(0, 0, 0, [[0.01, -3.6], [1.2, -3.5], [1.5, -2.6], [1.5, 2.6], [1.8, 2.9], [1.8, 3.6]], 28, IRON, K.iron);
  const wheel = (r, y, spokes) => {
    b.lathe(0, 0, 0, [[r - 0.35, y - 0.25], [r, y - 0.25], [r, y + 0.25], [r - 0.35, y + 0.25], [r - 0.35, y - 0.25]], 60, BRASS, K.brass);
    for (let i = 0; i < spokes; i++) { const a = (i / spokes) * 6.2832; b.rod([[Math.cos(a) * 0.9, y, Math.sin(a) * 0.9], [Math.cos(a) * (r - 0.3), y, Math.sin(a) * (r - 0.3)]], 0.13, BRASS, K.brass, 0, 6); }
    for (let i = 0; i < 72; i++) { const a = (i / 72) * 6.2832; b.box(Math.cos(a) * (r + 0.08), y, Math.sin(a) * (r + 0.08), 0.16, 0.42, 0.16, BRASS, K.brass); }
  };
  wheel(4.3, -3.0, 8);
  // the cross axis runs from the tube to the weight
  const across = M.clone().sub(hub.clone().addScaledVector(polar, 4.2));
  across.addScaledVector(D, -across.dot(D)).normalize();
  const mid = M.clone().addScaledVector(across, -5.4);
  aim(0, across, mid);
  b.lathe(0, 0, 0, [[1.0, -2.2], [1.3, -2], [1.3, 2.2], [1.7, 2.5], [2.3, 3.0], [2.3, 3.6]], 26, IRON, K.iron);
  b.lathe(0, 0, 0, [[0.34, -11.5], [0.34, -2]], 14, BRASS, K.brass);
  b.lathe(0, 0, 0, [[0.01, -11.2], [2.0, -11], [2.15, -10.7], [2.15, -8.9], [2.0, -8.6], [0.4, -8.5]], 30, IRON, K.iron);
  b.lathe(0, 0, 0, [[2.18, -10.2], [2.26, -10.1], [2.26, -9.5], [2.18, -9.4]], 30, BRASS, K.brass);
  wheel(2.9, 2.2, 6);
  // saddle between the cross axis and the tube
  aim(0, across, M);
  b.lathe(0, 0, 0, [[2.3, -3.6], [2.5, -3.2], [2.5, -1.6], [1.0, -1.4]], 28, IRON, K.iron);
  b.home();
  b.rod([hub.toArray(), hub.clone().addScaledVector(polar, 4).toArray(), mid.toArray()], 1.35, IRON, K.iron, 0, 12);
  return { geometry: b.geometry(), eye: along(-22.8) };
}

function buildRoom(rng, tele) {
  const b = builder();
  // shell
  b.lathe(0, 0, 0, [[0.01, 0], [R, 0]], 72, [0, 0, 0], K.floor);
  b.lathe(0, 0, 0, [[R, 0], [R, BASE + 0.4]], 96, [0, 0, 0], K.wall);
  b.lathe(0, 0, 0, [[R - 0.35, 0], [R - 0.35, 0.9], [R, 1.1]], 96, DARKWOOD, K.wood);
  // a narrow gallery under the dome
  b.lathe(0, 0, 0, [[R, 15.2], [R - 5.6, 15.2], [R - 5.8, 15.5], [R - 5.8, 16.1], [R - 5.6, 16.2], [R, 16.2]], 96, WOOD, K.wood);
  const G = R - 5.4;
  const circle = (r, y, th, c, k) => b.rod(Array.from({ length: 97 }, (_, i) => [Math.sin((i / 96) * 6.28319) * r, y, -Math.cos((i / 96) * 6.28319) * r]), th, c, k, 0, 5);
  circle(G, 19.6, 0.17, BRASS, K.brass);
  circle(G, 18, 0.07, IRON, K.iron);
  for (let i = 0; i < 120; i++) { const a = (i / 120) * 6.28319; b.rod([[Math.sin(a) * G, 16.1, -Math.cos(a) * G], [Math.sin(a) * G, 19.6, -Math.cos(a) * G]], i % 6 ? 0.055 : 0.13, IRON, K.iron, 0, 4); }
  for (let i = 0; i < 24; i++) { // brackets
    const a = ((i + 0.5) / 24) * 6.28319;
    b.at(Math.sin(a) * R, 0, -Math.cos(a) * R, -a);
    b.rod([[0, 11.4, 0.3], [0, 13.2, 1.1], [0, 15.2, 4.8]], 0.2, IRON, K.iron, 0, 5);
  }
  const onWall = (h, off = 0) => b.at(Math.sin(h * DEG) * (R - off), 0, -Math.cos(h * DEG) * (R - off), -h * DEG);
  // bookcases
  const spines = ['#6a1f1c', '#1f3a4a', '#2d4a2c', '#7a5a24', '#3c2a4c', '#8a6a48', '#20242e', '#5c3a22', '#a08a62'].map((h) => lin(h));
  for (const h of [-43, -21, 19, 41, 63]) {
    onWall(h, 1.5);
    const w = 11.5, tall = 14.2;
    b.box(0, tall / 2, -0.9, w, tall, 0.3, DARKWOOD, K.wood);
    for (const s of [-1, 0, 1]) b.box(s * (w / 2 - 0.2), tall / 2, 0.2, 0.42, tall, 2.2, WOOD, K.wood);
    b.box(0, tall + 0.2, 0.25, w + 0.8, 0.5, 2.7, WOOD, K.wood);
    for (let r = 0; r <= 5; r++) {
      const y = 0.5 + r * 2.7;
      b.box(0, y, 0.15, w, 0.26, 2.1, WOOD, K.wood);
      if (r === 5) continue;
      for (const s of [-1, 1]) {
        let x = s < 0 ? -w / 2 + 0.55 : 0.35;
        const end = x + w / 2 - 0.95;
        while (x < end) {
          if (rng.next() < 0.07) { x += rng.range(0.5, 1.3); continue; }
          const t = rng.range(0.22, 0.52);
          const hh = rng.range(1.45, 2.2);
          const c = rng.pick(spines);
          b.box(x + t / 2, y + 0.13 + hh / 2, 0.2 + rng.range(-0.1, 0.12), t * 0.92, hh, 1.5, c, K.book);
          if (rng.next() < 0.5) b.box(x + t / 2, y + 0.13 + hh * 0.78, 0.98, t * 0.93, 0.1, 0.06, [0.7, 0.5, 0.2], K.book);
          x += t;
        }
      }
    }
  }
  // charts in frames
  for (const [h, w, y] of [[-31, 6.2, 8.4], [-9, 7.4, 8.2], [30, 6.4, 8.6], [52, 6.2, 8.4], [7.5, 6.6, 9]]) {
    onWall(h, 0.5);
    b.box(0, y + 0.0, 0, w + 0.9, w + 0.9, 0.3, BRASS, K.brass);
    const s = w / 2;
    const seed = (h + 60) / 120;
    b.quad([-s, y - s, 0.2], [s, y - s, 0.2], [s, y + s, 0.2], [-s, y + s, 0.2], [0, 0, 0], K.chart, 0, [[0, 0, seed], [1, 0, seed], [1, 1, seed], [0, 1, seed]]);
  }
  // wall lamps
  const lampGlow = lin('#ffc27a', 1);
  LAMPS.forEach(([x, y, z], i) => {
    b.home();
    const out = Math.hypot(x, z);
    const k = R / out;
    b.rod([[x * k, y - 1.6, z * k], [x * (k * 0.985), y - 1.7, z * (k * 0.985)], [x, y - 1.2, z], [x, y - 0.6, z]], 0.14, BRASS, K.brass, 0, 6);
    b.lathe(x, y, z, [[0.3, -0.75], [0.55, -0.6], [0.3, -0.5]], 14, BRASS, K.brass);
    b.lathe(x, y, z, [[0.01, -0.6], [0.5, -0.4], [0.66, 0.05], [0.5, 0.5], [0.22, 0.75], [0.01, 0.8]], 16, lampGlow, K.glow, 5);
  });
  // spiral stair up to the gallery
  const sx = -26, sz = -20;
  const N = 27;
  const spin = (i) => 2.5 + i * 0.36;
  b.home();
  b.lathe(sx, 0, sz, [[0.36, 0], [0.36, 21], [0.6, 21.1], [0.01, 21.9]], 14, BRASS, K.brass);
  const rail = [];
  for (let i = 0; i < N; i++) {
    const y = 0.6 + (i * 15.4) / (N - 1);
    const a = spin(i);
    b.at(sx, y, sz, a);
    b.quad([0.2, 0, 0.28], [5, 0, 1.05], [5, 0, -1.05], [0.2, 0, -0.28], WOOD, K.wood);
    b.quad([0.2, -0.28, -0.28], [5, -0.28, -1.05], [5, -0.28, 1.05], [0.2, -0.28, 0.28], WOOD, K.wood);
    b.quad([5, -0.28, 1.05], [5, -0.28, -1.05], [5, 0, -1.05], [5, 0, 1.05], WOOD, K.wood);
    b.quad([0.2, -0.28, 0.28], [5, -0.28, 1.05], [5, 0, 1.05], [0.2, 0, 0.28], WOOD, K.wood);
    b.quad([5, -0.28, -1.05], [0.2, -0.28, -0.28], [0.2, 0, -0.28], [5, 0, -1.05], WOOD, K.wood);
    b.rod([[4.85, 0, 0], [4.85, 3.6, 0]], 0.07, IRON, K.iron, 0, 5);
    rail.push([sx + Math.cos(a) * 4.85, y + 3.6, sz - Math.sin(a) * 4.85]);
  }
  b.home();
  b.rod(rail, 0.16, BRASS, K.brass, 0, 7);
  b.rod(rail.map(([x, y, z]) => [x, y - 3.75, z]), 0.16, IRON, K.iron, 0, 6);
  // a landing from the stair's top to the gallery
  const la = spin(N - 1);
  const lx = sx + Math.cos(la) * 5, lz = sz - Math.sin(la) * 5;
  const ln = Math.hypot(lx, lz);
  b.rod([[lx, 15.8, lz], [(lx / ln) * (R - 5), 15.8, (lz / ln) * (R - 5)]], 0.9, WOOD, K.wood, 0, 4);

  // observing steps by the eyepiece
  const e = tele.eye;
  b.at(e.x - 1.7, 0, e.z + 2.0, -0.35);
  for (let i = 0; i < 4; i++) b.box(0, 0.75 + i * 0.95, 1.9 - i * 1.15, 4, 0.24, 1.35, WOOD, K.wood);
  for (const s of [-1, 1]) {
    b.rod([[s * 1.95, 0, 2.6], [s * 1.95, 4.0, -2.0]], 0.17, DARKWOOD, K.wood, 0, 4);
    b.rod([[s * 1.95, 0, -2.2], [s * 1.95, 7.2, -2.0], [s * 1.95, 4.6, 2.2], [s * 1.95, 0.6, 2.4]], 0.12, DARKWOOD, K.wood, 0, 5);
  }

  // globe of the heavens, on a turned stand
  const gx = -18, gz = 11;
  b.home();
  b.lathe(gx, 0, gz, [[1.9, 0], [1.9, 0.3], [0.6, 0.7], [0.36, 1.4], [0.55, 2.0], [0.3, 2.5], [0.5, 3.1], [0.35, 3.5]], 18, WOOD, K.wood);
  b.lathe(gx, 6.4, gz, Array.from({ length: 21 }, (_, i) => { const a = -Math.PI / 2 + (i / 20) * Math.PI; return [Math.max(Math.cos(a) * 2.5, 0.01), Math.sin(a) * 2.5]; }), 40, [0, 0, 0], K.globe);
  b.rod(Array.from({ length: 41 }, (_, i) => { const a = (i / 40) * 6.28319; return [gx + Math.sin(a) * 2.75 * 0.9, 6.4 - Math.cos(a) * 2.75, gz + Math.sin(a) * 2.75 * 0.43]; }), 0.12, BRASS, K.brass, 0, 6);
  b.lathe(gx, 6.4, gz, [[2.75, -0.14], [3.25, -0.14], [3.25, 0.14], [2.75, 0.14]], 40, WOOD, K.wood);
  for (let i = 0; i < 4; i++) { const a = 0.7 + i * 1.5708; b.rod([[gx + Math.cos(a) * 3.05, 6.3, gz + Math.sin(a) * 3.05], [gx + Math.cos(a) * 2.3, 4.2, gz + Math.sin(a) * 2.3], [gx + Math.cos(a) * 0.4, 3.0, gz + Math.sin(a) * 0.4]], 0.13, WOOD, K.wood, 0, 6); }

  // rug, desk and what lies on it
  const put = (x, y, z, r = 0) => {
    const c = Math.cos(DESK.turn), s = Math.sin(DESK.turn);
    return b.at(DESK.x + x * c + z * s, y, DESK.z - x * s + z * c, DESK.turn + r);
  };
  put(0, 0.05, 1.2);
  b.quad([-8, 0, 5], [8, 0, 5], [8, 0, -5], [-8, 0, -5], [0, 0, 0], K.rug, 0, [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]);
  put(0, 0, 0);
  b.box(0, 3.68, 0, 9.4, 0.26, 4.9, WOOD, K.wood);
  b.box(0, 3.35, 0, 8.8, 0.45, 4.4, DARKWOOD, K.wood);
  for (const s of [-1, 1]) {
    b.box(s * 3.4, 1.65, 0, 2.0, 3.0, 4.1, WOOD, K.wood);
    for (let i = 0; i < 3; i++) { b.box(s * 3.4, 0.7 + i * 0.98, 2.07, 1.7, 0.8, 0.08, DARKWOOD, K.wood); b.box(s * 3.4, 0.7 + i * 0.98, 2.16, 0.4, 0.1, 0.1, BRASS, K.brass); }
  }
  const page = [0.66, 0.58, 0.42];
  put(-0.6, 3.82, 0.4, 0.15); // an open book
  for (const s of [-1, 1]) b.quad([0, 0.12, 0.95], [s * 1.35, 0.1, 0.95], [s * 1.35, 0.1, -0.95], [0, 0.12, -0.95], page, K.book);
  b.box(0, 0.03, 0, 2.9, 0.06, 2.05, lin('#5a1f1a'), K.book);
  put(-3.0, 3.83, 0.5, -0.3); // a chart, half unrolled
  b.quad([-1.3, 0, 1.1], [1.3, 0, 1.1], [1.3, 0, -1.1], [-1.3, 0, -1.1], [0, 0, 0], K.chart, 0, [[0, 0, 0.7], [1, 0, 0.7], [1, 1, 0.7], [0, 1, 0.7]]);
  put(-3.3, 3.82, -1.5, 0.3);
  let sy = 0;
  for (const [w, h, i] of [[1.7, 0.36, 0], [1.55, 0.3, 1], [1.4, 0.42, 3], [1.2, 0.26, 4]]) { b.box(rng.range(-0.08, 0.08), sy + h / 2, 0, w, h, w * 1.25, spines[i], K.book); sy += h; }
  put(1.35, 3.8, -1.2); // an armillary sphere
  b.lathe(0, 0, 0, [[0.6, 0], [0.55, 0.15], [0.12, 0.35], [0.1, 0.9]], 14, BRASS, K.brass);
  for (let k = 0; k < 4; k++) b.rod(Array.from({ length: 25 }, (_, i) => { const a = (i / 24) * 6.28319; const t = k * 0.8; const x = Math.cos(a) * 0.95; const y = Math.sin(a) * 0.95; return k < 3 ? [x * Math.cos(t), 1.9 + y, x * Math.sin(t)] : [x, 1.9 + y * 0.4, y * 0.9]; }), 0.05, BRASS, K.brass, 0, 5);
  b.lathe(0, 1.9, 0, [[0.01, -0.24], [0.2, -0.14], [0.24, 0], [0.2, 0.14], [0.01, 0.24]], 12, BRASS, K.brass);
  // the lamp
  const [dx, dy, dz] = DESK_LAMP;
  b.home();
  b.lathe(dx, 3.8, dz, [[0.85, 0], [0.8, 0.18], [0.2, 0.36], [0.12, 0.6], [0.12, 2.6]], 20, BRASS, K.brass);
  b.lathe(dx, dy, dz, [[1.55, -0.45], [1.45, 0.05], [1.0, 0.62], [0.35, 0.92], [0.3, 0.95]], 26, lin('#1f7a52', 0.6), K.enamel, 0.55);
  b.lathe(dx, dy, dz, [[0.3, 0.92], [0.32, 1.1], [0.01, 1.25]], 12, BRASS, K.brass);
  b.lathe(dx, dy, dz, [[0.01, -0.5], [0.34, -0.32], [0.36, 0.0], [0.01, 0.3]], 12, lampGlow, K.glow, 9);
  // chair
  put(-0.4, 0, 4.1, 0.35);
  b.box(0, 2.3, 0, 2.3, 0.22, 2.2, WOOD, K.wood);
  for (const [x, z] of [[-1, -0.95], [1, -0.95], [-1, 0.95], [1, 0.95]]) b.rod([[x, 0, z], [x, z > 0 ? 5.4 : 2.3, z * (z > 0 ? 1.12 : 1)]], 0.13, WOOD, K.wood, 0, 6);
  for (const y of [3.6, 4.4, 5.2]) b.rod([[-1, y, 1.04], [0, y + 0.1, 1.16], [1, y, 1.04]], 0.14, WOOD, K.wood, 0, 5);
  return b.geometry();
}

// Draw the casters once, looking along the beam, and keep how far towards the light each point is.
function bakeShade(renderer, geometries, L, center, half) {
  const U = new THREE.Vector3(0, 1, 0).cross(L).normalize();
  const V = L.clone().cross(U).normalize();
  const cam = new THREE.OrthographicCamera(-half[0], half[0], half[1], -half[1], 1, 300);
  cam.matrixAutoUpdate = false;
  cam.matrix.makeBasis(U, V, L).setPosition(center.clone().addScaledVector(L, 150));
  cam.matrixWorld.copy(cam.matrix);
  cam.matrixWorldInverse.copy(cam.matrix).invert();
  const m = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { uL: { value: L }, uC: { value: center } },
    vertexShader: 'varying vec3 vP; varying float vK; attribute vec2 aInfo; void main() { vP = position; vK = aInfo.x; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uL; uniform vec3 uC; varying vec3 vP; varying float vK; void main() { if (length(vP.xz) > ${(R - 7).toFixed(1)}) discard; gl_FragColor = vec4(dot(vP - uC, uL), 0.0, 0.0, 1.0); }`,
  });
  const scene = new THREE.Scene();
  for (const g of geometries) {
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  const rt = new THREE.WebGLRenderTarget(1024, 1024, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const before = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  renderer.setRenderTarget(rt);
  renderer.setClearColor(new THREE.Color(-900, 0, 0), 1);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.setRenderTarget(before);
  renderer.setClearColor(clear, alpha);
  m.dispose();
  return { rt, U, V };
}

// Dust that only shows where the beam or the lamp catches it
function createDust(uniforms, rng) {
  const n = COARSE ? 500 : 1100;
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = rng.range(-32, 32);
    pos[i * 3 + 1] = rng.range(0, 44);
    pos[i * 3 + 2] = rng.range(-26, 38);
    seed[i] = rng.next();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const u = { ...uniforms, uScale: { value: 800 } };
  const m = new THREE.ShaderMaterial({
    name: 'DomeDust', uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: NOISE_GLSL + ROOM.replace(/gl_FragCoord\.xy/g, 'vec2(0.0)') + /* glsl */ `
      attribute float aSeed; uniform float uScale; varying vec3 vC;
      void main() {
        vec3 p = position;
        float t = uTime * 0.12;
        p += vec3(sin(t + aSeed * 40.0), 0.7 * sin(t * 0.8 + aSeed * 23.0), cos(t * 0.9 + aSeed * 31.0)) * 1.8;
        p.y = mod(p.y - uTime * 0.05 * (0.5 + aSeed), 44.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        float d = max(-mv.z, 0.5);
        float s = 0.13 * (0.5 + aSeed) * uScale / d;
        gl_PointSize = clamp(s, 1.6, 7.0);
        vec3 l = uDeskLamp - p;
        vC = (uAirC * 40.0 * beamAt(p) * shadeTap(p, vec2(0.0)) + uWarm * uDesk * 0.12 / (dot(l, l) + 6.0)) * (0.4 + 0.6 * aSeed) * smoothstep(4.0, 12.0, d) * min(1.0, s * s / 2.5) * (0.65 + 0.35 * sin(uTime * (0.6 + aSeed) + aSeed * 70.0));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: 'varying vec3 vC; void main() { float a = max(1.0 - length(gl_PointCoord - 0.5) * 2.0, 0.0); gl_FragColor = vec4(vC * a * a, 1.0); }',
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 1010;
  return { object: p, uniforms: u };
}

export default {
  id: 'star-dome',
  title: 'Star Dome',
  subtitle: 'A great brass telescope waiting under an open dome of stars',
  swatch: ['#141c3a', '#c89a58'],
  seed: 2,
  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = MOODS[rng.pick(['milky', 'dusk', 'aurora', 'moon'])];
    atmo.set({ zenith: '#000000', horizon: '#000000', ground: '#000000', glow: [0, 8, 0, 0.1], horizonGlow: 0, fog: { density: 0 } });
    const toward = (az, el) => new THREE.Vector3(Math.sin(az * DEG) * Math.cos(el * DEG), Math.sin(el * DEG), -Math.cos(az * DEG) * Math.cos(el * DEG));
    const L = toward(AZ + 3, P.beamEl);

    // the Milky Way climbs the slit, leaning a little
    const mid = toward(AZ, 24);
    const right = new THREE.Vector3(...SIDE);
    const up = right.clone().cross(mid).normalize();
    const lean = rng.range(16, 30) * DEG;
    const axis = right.clone().multiplyScalar(Math.cos(lean)).addScaledVector(up, Math.sin(lean)).normalize();
    const night = createNight(P, atmo, axis, toward(AZ + 4.5, 25));
    scene.add(night.mesh);

    const tele = buildTelescope();
    const room = buildRoom(rng, tele);
    const uniforms = {
      uTime: atmo.uniforms.uTime, uTurn: { value: 0 },
      uBeamL: { value: L }, uBeamC: { value: new THREE.Color(...P.beam) }, uAirC: { value: new THREE.Color(...P.air) }, uGlowC: { value: new THREE.Color(...P.glow) }, uAmb: { value: new THREE.Color(...P.amb) }, uWarm: { value: new THREE.Color(...P.warm) },
      uDesk: { value: P.desk }, uWall: { value: P.wall }, uLamps: { value: LAMPS.map((l) => new THREE.Vector3(...l)) }, uDeskLamp: { value: new THREE.Vector3(...DESK_LAMP) },
      uShade: { value: null }, uShadeC: { value: new THREE.Vector3(0, 14, 0) }, uShadeU: { value: new THREE.Vector3(1, 0, 0) }, uShadeV: { value: new THREE.Vector3(0, 1, 0) }, uShadeSize: { value: new THREE.Vector2(40, 34) },
      uPaint: { value: new THREE.Color(...lin(P.wall1)) },
    };
    const shade = bakeShade(renderer, [tele.geometry, room], L, uniforms.uShadeC.value, [40, 34]);
    uniforms.uShade.value = shade.rt.texture;
    uniforms.uShadeU.value.copy(shade.U);
    uniforms.uShadeV.value.copy(shade.V);

    const material = new THREE.ShaderMaterial({ name: 'DomeRoom', uniforms, vertexShader: ROOM_VS, fragmentShader: ROOM_FS, side: THREE.DoubleSide });
    const meshes = [new THREE.Mesh(tele.geometry, material), new THREE.Mesh(room, material), new THREE.Mesh(buildDome(), material)];
    meshes.forEach((m) => { m.frustumCulled = false; scene.add(m); });
    meshes[0].dispose = () => shade.rt.dispose();
    const dome = meshes[2];
    const dust = createDust(uniforms, rng);
    scene.add(dust.object);

    const spin = new THREE.Matrix4();
    const pole = toward(-30, 48);
    addUpdater((t, cam, h) => {
      dust.uniforms.uScale.value = h / (2 * Math.tan((cam.fov * Math.PI) / 360));
      night.uniforms.uPix.value = (cam.fov * DEG) / h;
    });
    return {
      post: P.post,
      cameraAt(t, pos, target) {
        const tall = clamp((1.25 - camera.aspect) / 0.7, 0, 1);
        const s = t * 0.024;
        pos.set(-19 + 3.5 * Math.sin(s) + tall * 6, 10.4 + 1.3 * Math.sin(s * 0.7 + 1), 39 + 1.5 * Math.cos(s * 0.8));
        target.set(1.2 + 1.8 * Math.sin(s * 0.6 + 0.5) + tall * 0.4, 16.6 + 1.0 * Math.sin(s * 0.5) + tall * 2.4, -2);
      },
      update(t) {
        const turn = 0.05 * Math.sin(t * 0.03);
        uniforms.uTurn.value = turn;
        dome.rotation.y = turn;
        night.uniforms.uSpin.value.setFromMatrix4(spin.makeRotationAxis(pole, t * 0.0012));
      },
    };
  },
};
