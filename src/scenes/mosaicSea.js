import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// A living mosaic. The tiles are laid once, by hand as it were: in rings round the sun, in wavy rows
// through the sea, in straight courses round the border, with cut pieces filling the gaps. The picture
// itself is painted into a small hidden texture every frame, and each tile takes on the colour it finds
// under its middle. Where the picture is changing, the tile turns a little, and catches the light.

const W = 160;
const H = 90;
const EDGE = 10; // width of the border
const HORIZON = 5;
const SUN = { x: -36, y: 21 };
const BEND = 210; // the wall is very slightly hollow

const MOODS = {
  gold: {
    sky: ['#e8b040', '#f0c868', '#d89028'], skyGold: 1, sun: ['#ffd860', '#e8502c', '#fff0c0'], night: 0,
    sea: ['#f4f4ea', '#8cd8d4', '#2ca4b8', '#1464a0', '#0c3478'], deep: ['#0e4a80', '#07224c'], ink: '#14182c', white: '#f6f0e0', red: '#c43c28', warm: '#e8903c', leaf: '#3c8c5c', rose: '#e88c80',
    light: ['#ffdca8', 1], fill: ['#a8bce0', 0.42], wall: '#c89c6c', path: 0,
    post: { exposure: 1.0, bloom: [0.34, 0.55, 1.0], vignette: 0.34, grade: { contrast: 1.07, saturation: 1.06, lift: '#070405', gain: '#fffcf4' } },
  },
  lapis: {
    sky: ['#142c78', '#1c4494', '#0c1c54'], skyGold: 0, sun: ['#f8f0d0', '#d8b050', '#ffffff'], night: 1,
    sea: ['#e8f0f4', '#6cb8d0', '#28709c', '#183c80', '#101c50'], deep: ['#102458', '#070c28'], ink: '#080a1c', white: '#ece8dc', red: '#b83440', warm: '#d8a048', leaf: '#287c78', rose: '#c87c98',
    light: ['#ffc888', 1], fill: ['#6c84d0', 0.5], wall: '#74708c', path: 1,
    post: { exposure: 1.1, bloom: [0.44, 0.6, 0.92], vignette: 0.42, grade: { contrast: 1.07, saturation: 1.08, lift: '#04050e', gain: '#fffcf6' } },
  },
  dawn: {
    sky: ['#f4b49c', '#f8d4ac', '#d8809c'], skyGold: 0.12, sun: ['#ffd868', '#f06048', '#fff4d0'], night: 0,
    sea: ['#fbf4ea', '#b0e4cc', '#58bcb0', '#2c8498', '#285880'], deep: ['#2c7088', '#143c60'], ink: '#30204c', white: '#fcf4e8', red: '#d8504c', warm: '#f4a45c', leaf: '#4ca47c', rose: '#f49c9c',
    light: ['#ffe4cc', 1], fill: ['#d0c0e8', 0.5], wall: '#dcb09c', path: 0,
    post: { exposure: 0.96, bloom: [0.3, 0.56, 1.05], vignette: 0.28, grade: { contrast: 1.07, saturation: 1.06, lift: '#070408', gain: '#fffcf8' } },
  },
  roman: {
    sky: ['#ece0c4', '#f4ecd8', '#dcc8a0'], skyGold: 0, sun: ['#e0a03c', '#a83c24', '#f4e4b8'], night: 0,
    sea: ['#f4ecd8', '#b4c0b0', '#74948c', '#40645c', '#283c44'], deep: ['#4c6c68', '#24343c'], ink: '#241c1c', white: '#f4ecdc', red: '#a43c24', warm: '#d08838', leaf: '#6c7c3c', rose: '#cc8464',
    light: ['#fff0d8', 1], fill: ['#c8ccd8', 0.5], wall: '#b8a080', path: 0,
    post: { exposure: 0.95, bloom: [0.24, 0.52, 1.1], vignette: 0.32, grade: { contrast: 1.08, saturation: 1.02, lift: '#050404', gain: '#fffcf6' } },
  },
};

const PICTURE = /* glsl */ `
  uniform float uT;
  uniform vec3 uSky[3];
  uniform vec3 uSunC[3];
  uniform vec3 uSea[5];
  uniform vec3 uDeep[2];
  uniform vec3 uInk;
  uniform vec3 uWhite;
  uniform vec3 uRed;
  uniform vec3 uWarm;
  uniform vec3 uLeaf;
  uniform vec3 uRose;
  uniform float uSkyGold;
  uniform float uNight;
  varying vec2 vUv;
  const vec3 LEAF_GOLD = vec3(0.86, 0.55, 0.16);
  const float AA = 0.32;
  float on(float d) { return 1.0 - smoothstep(-AA, AA, d); }
  void lay(inout vec4 c, float d, vec3 col, float gold) { c = mix(c, vec4(col, gold), on(d)); }
  mat2 turn(float a) { float s = sin(a), k = cos(a); return mat2(k, s, -s, k); }
  float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, d = b - a; return length(q - d * clamp(dot(q, d) / max(dot(d, d), 1e-4), 0.0, 1.0)); }
  // an eye shape, long axis x, half length l and half height h
  float lens(vec2 p, float l, float h) {
    p = abs(p);
    float R = (l * l + h * h) / (2.0 * h);
    return length(vec2(p.x, p.y + R - h)) - R;
  }
  float tri(vec2 p, vec2 a, vec2 b, vec2 c) {
    vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
    vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
    vec2 q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
    vec2 q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
    float s = sign(e0.x * e2.y - e0.y * e2.x);
    vec2 d = min(min(vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
    return -sqrt(max(d.x, 1e-8)) * sign(d.y);
  }
  vec3 seaBand(float k) { // 0 is foam, 4 the darkest
    int i = int(clamp(k, 0.0, 4.0));
    return i == 0 ? uSea[0] : (i == 1 ? uSea[1] : (i == 2 ? uSea[2] : (i == 3 ? uSea[3] : uSea[4])));
  }

  void sky(inout vec4 c, vec2 p) {
    vec2 q = p - vec2(${SUN.x.toFixed(1)}, ${SUN.y.toFixed(1)});
    float r = length(q);
    float a = atan(q.y, q.x + (q.x < 0.0 ? -1e-3 : 1e-3));
    float ring = floor(r / 5.2 - uT * 0.05 * 0.0);
    c = vec4(mix(uSky[0], uSky[1], 0.5 + 0.5 * sin(r * 0.32 - uT * 0.35)), uSkyGold);
    c.rgb = mix(c.rgb, uSky[2], smoothstep(28.0, 95.0, r) * 0.75);
    if (uNight > 0.5) {
      // little gold stars, in no order, that come and go
      vec2 g = p / 7.4;
      vec2 id = floor(g);
      float h = dsHash12(id + 31.0);
      vec2 o = (g - id - 0.5 - 0.3 * vec2(sin(h * 50.0), cos(h * 80.0))) * 7.4;
      float s = min(abs(o.x) + abs(o.y) * 3.0, abs(o.y) + abs(o.x) * 3.0) - (1.0 + 1.5 * fract(h * 9.0)) * (0.75 + 0.35 * sin(uT * 0.9 + h * 40.0));
      if (h < 0.62) lay(c, s, LEAF_GOLD * 1.1, 1.0);
      // a crescent in a ring of dashes
      lay(c, abs(r - 13.4) - 0.75, mix(uSky[2], LEAF_GOLD, step(0.0, sin(a * 14.0 + uT * 0.3))), step(0.0, sin(a * 14.0 + uT * 0.3)));
      float moon = max(r - 9.6, 7.9 - length(q - vec2(4.6, 1.8)));
      lay(c, moon - 0.9, uInk, 0.0);
      lay(c, moon, uSunC[0], 0.35);
    } else {
      // long rays and wavy ones, turning
      float spin = a + uT * 0.045;
      float k = fract(spin / 6.28318 * 8.0) - 0.5;
      float k2 = fract(spin / 6.28318 * 8.0 + 0.5 + 0.035 * sin(r * 0.55 - uT * 1.2)) - 0.5;
      float w = r * 6.28318 / 8.0;
      float ray = abs(k) * w - 2.7 * clamp((21.0 - r) / 11.0, 0.0, 1.0);
      float wave = abs(k2) * w - 1.5 * clamp((18.5 - r) / 5.0, 0.0, 1.0);
      float gate = 9.6 - r;
      lay(c, max(ray - 0.95, gate), uInk * 0.0 + uSunC[1] * 0.55, 0.0);
      lay(c, max(wave - 0.7, gate), uSunC[1], 0.0);
      lay(c, max(ray, gate), uSunC[0], 0.8);
      lay(c, r - 10.6, uInk, 0.0);
      lay(c, r - 9.6, uSunC[1], 0.0);
      lay(c, r - 8.2, uSunC[0], 0.7);
      lay(c, r - 5.4, mix(uSunC[2], uSunC[0], step(0.0, sin(a * 12.0 - uT * 0.4)) * 0.6), 0.6);
      lay(c, r - 3.0, uSunC[2], 0.9);
    }
    // clouds: rolls of white and blue
    for (int i = 0; i < 3; i++) {
      float f = float(i);
      vec2 o = vec2(mod(11.0 + f * 63.0 + uT * (0.55 + 0.15 * f) + 95.0, 190.0) - 95.0, 29.0 + 2.5 * sin(f * 2.3 + 1.0) - 1.5 * f);
      vec2 e = p - o;
      float d = 1e3;
      for (int j = 0; j < 4; j++) {
        float g = float(j);
        d = min(d, length(e - vec2((g - 1.5) * 4.6, 1.5 * sin(g * 1.9 + f))) - (3.5 - 0.45 * abs(g - 1.5)));
      }
      d = max(d, -e.y - 1.8);
      lay(c, d - 0.9, mix(uSky[2], uInk, 0.35), 0.0);
      lay(c, d, mix(uSea[1], uWhite, step(0.5, fract(-d * 0.42 + 0.1))), 0.0);
    }
  }
  void gull(inout vec4 c, vec2 p, float s, float phase) {
    p = p / s * turn(0.1 * sin(uT * 0.5 + phase));
    // a few beats, then a glide
    float f = mix(0.55, sin(uT * 2.6 + phase), smoothstep(-0.5, 0.4, sin(uT * 0.31 + phase * 2.0)));
    vec2 tip = vec2(-3.4 - 0.8 * abs(f), 1.0 + 5.4 * f);
    vec2 tip2 = vec2(2.6 - 1.2 * abs(f), 1.4 + 5.0 * f);
    float far = tri(p, vec2(1.9, 0.5), vec2(-0.2, 0.5), tip2);
    float wing = tri(p, vec2(1.7, 0.2), vec2(-1.9, 0.1), tip);
    float body = min(lens(p, 4.0, 1.15), length(p - vec2(3.1, 0.55)) - 0.95);
    body = min(body, tri(p, vec2(-2.4, 0.0), vec2(-5.4, 1.0), vec2(-5.2, -0.9)));
    float beak = tri(p, vec2(3.7, 0.95), vec2(3.8, 0.1), vec2(5.6, 0.2));
    lay(c, min(min(far, wing), min(body, beak)) * s - 0.8, uInk, 0.0);
    lay(c, far * s, mix(uWhite, uSea[2], 0.45), 0.0);
    lay(c, beak * s, uWarm, 0.0);
    lay(c, body * s, uWhite, 0.0);
    lay(c, wing * s - 0.5, uInk, 0.0);
    lay(c, wing * s, mix(mix(uWhite, uSea[1], 0.55), uInk, step(3.9, length(p - vec2(0.0, 0.2)))), 0.0);
    lay(c, (length(p - vec2(3.4, 0.75)) - 0.3) * s, uInk, 0.0);
  }
  void boat(inout vec4 c, vec2 p) {
    vec2 q = (p - vec2(27.0 + 7.0 * sin(uT * 0.09), 7.6 + 0.9 * sin(uT * 0.8))) * turn(-0.045 * sin(uT * 0.8 + 0.9));
    // mast, yard and ropes
    lay(c, seg(q, vec2(0.0, 0.0), vec2(0.4, 25.0)) - 0.62, uInk, 0.0);
    lay(c, min(seg(q, vec2(-15.5, 5.0), vec2(0.3, 23.6)), seg(q, vec2(16.5, 5.4), vec2(0.3, 23.6))) - 0.26, uInk, 0.0);
    // the sail, full of wind
    float belly = 1.5 + 0.5 * sin(uT * 0.7);
    float sv = clamp((q.y - 13.5) / 7.5, -1.0, 1.0);
    float sx = q.x - belly * (1.0 - sv * sv) - 0.4;
    float side = 8.6 + 1.7 * (1.0 - smoothstep(6.0, 21.0, q.y));
    float foot = 6.6 + 1.0 * cos(sx * 0.3);
    float sail = max(abs(sx) - side, max(q.y - 21.0, foot - q.y));
    lay(c, sail - 0.95, uInk, 0.0);
    float stripe = step(0.5, fract(sx / 5.2 + 0.25));
    lay(c, sail, mix(uWhite, uRed, stripe), 0.0);
    // a gold sun on it
    float em = length(vec2(sx, q.y - 14.0));
    float ea = atan(q.y - 14.0, sx + (sx < 0.0 ? -1e-3 : 1e-3));
    lay(c, em - 3.7 - 0.9 * cos(ea * 8.0), LEAF_GOLD, 1.0);
    lay(c, em - 1.5, uRed, 0.0);
    lay(c, seg(q, vec2(-9.4, 21.4), vec2(9.8, 21.4)) - 0.62, uInk, 0.0);
    float fy = q.y - 25.6 - 0.5 * sin(q.x * 0.9 + uT * 4.0) * clamp(-q.x / 4.0, 0.0, 1.0);
    lay(c, max(abs(fy) - 1.0 * clamp(1.0 + q.x / 6.5, 0.0, 1.0), max(q.x - 0.4, -q.x - 6.2)), uRed, 0.0);
    // hull: a crescent with a curled stern and a beaked prow
    float x = q.x / 16.0;
    float keel = -4.2 + 6.2 * x * x + 2.6 * x * x * x * x;
    float rail = 1.4 + 4.6 * x * x + 2.2 * x * x * x * x;
    float hull = max(max(keel - q.y, q.y - rail), abs(q.x) - 16.2) * 0.8;
    hull = min(hull, abs(length(q - vec2(-15.2, 11.6)) - 2.2) - 0.8 + 2.0 * step(q.y, 10.6) * step(-15.4, q.x));
    hull = min(hull, seg(q, vec2(15.6, 7.6), vec2(18.6, 12.4)) - 0.9);
    lay(c, hull - 0.95, uInk, 0.0);
    float lv = (rail - q.y) / max(rail - keel, 0.1);
    vec3 plank = lv < 0.24 ? LEAF_GOLD : (lv < 0.62 ? uWarm * 0.8 : uRed * 0.8);
    lay(c, hull, plank, lv < 0.24 ? 1.0 : 0.0);
    lay(c, max(hull, abs(length(vec2(q.x - 11.8, (q.y - 2.7) * 1.3)) - 0.0) - 1.25), uWhite, 0.0);
    lay(c, length(q - vec2(11.9, 2.7)) - 0.6, uInk, 0.0);
    // oars, all together
    for (int i = 0; i < 6; i++) {
      float ox = -9.0 + float(i) * 3.3;
      float sw = sin(uT * 1.1);
      vec2 b = vec2(ox - 2.6 + 2.0 * sw, -7.0 + 1.1 * cos(uT * 1.1));
      lay(c, seg(q, vec2(ox, 0.2), b) - 0.36, uWarm * 1.05, 0.0);
    }
  }
  void dolphin(inout vec4 c, vec2 p, float when, float x0, float dir) {
    // up out of one wave and into another, along an arc
    float u = when * 2.0 - 1.0;
    if (abs(u) > 1.0) return;
    vec2 centre = vec2(x0, -11.5);
    vec2 q = p - centre;
    q.x *= dir;
    float R = 21.0;
    float a0 = u * 1.15;
    float r = length(q);
    float a = atan(q.x, q.y + (q.y < 0.0 ? -1e-3 : 1e-3)); // 0 at the top, forward is +
    vec2 s = vec2((a - a0) * R, r - R); // along the body, and out from its middle
    s.y += 0.35 * sin(s.x * 0.35 + uT * 3.0) * (1.0 - smoothstep(-8.0, 0.0, s.x));
    float body = lens(s - vec2(0.0, 0.0), 10.5, 2.9);
    float beak = lens(s - vec2(9.6, -0.35), 3.4, 0.75);
    float fin = tri(s, vec2(1.6, 2.1), vec2(-2.6, 2.0), vec2(-3.2, 5.6));
    float flip = tri(s, vec2(3.8, -1.8), vec2(1.2, -2.2), vec2(-0.6, -5.4));
    float tail = min(tri(s, vec2(-8.6, 0.0), vec2(-13.2, 3.7), vec2(-11.4, 0.1)), tri(s, vec2(-8.6, 0.0), vec2(-13.2, -3.5), vec2(-11.4, -0.1)));
    float d = min(min(body, beak), min(min(fin, flip), tail));
    lay(c, d - 0.95, uInk, 0.0);
    lay(c, d, mix(uSea[3], uSea[1], uNight), 0.0);
    lay(c, max(d, 1.5 - s.y), mix(uSea[4], uSea[2], uNight), 0.0);
    lay(c, max(d, s.y + 0.55 + 0.03 * s.x), uWhite, 0.0);
    lay(c, length(s - vec2(6.6, 0.55)) - 0.62, uInk, 0.0);
  }
  void fish(inout vec4 c, vec2 p, vec2 at, float dir, float s, float phase, vec3 A, vec3 B, float gold) {
    vec2 q = (p - at) / s;
    q.x *= dir;
    q.y += 0.45 * sin(q.x * 0.42 + uT * 3.4 + phase) * (1.0 - smoothstep(-8.0, 3.0, q.x));
    float body = lens(q, 7.6, 3.3);
    float tail = min(tri(q, vec2(-5.8, 0.0), vec2(-10.6, 3.9), vec2(-9.0, 0.0)), tri(q, vec2(-5.8, 0.0), vec2(-10.6, -3.9), vec2(-9.0, 0.0)));
    float fin = tri(q, vec2(2.6, 2.4), vec2(-3.6, 2.2), vec2(-2.6, 5.0));
    float fin2 = tri(q, vec2(1.2, -2.6), vec2(-2.2, -2.6), vec2(-2.4, -4.6));
    float fins = min(tail, min(fin, fin2)) * s;
    float d = min(body * s, fins);
    lay(c, d - 0.92, uInk, 0.0);
    lay(c, fins, B, 0.0);
    lay(c, body * s, A, gold);
    float bars = max(body, abs(fract((q.x + 0.35 * abs(q.y)) / 2.9) - 0.5) * 2.9 - 0.62);
    lay(c, max(bars, q.x - 3.0) * s, B, 0.0);
    lay(c, max(body, q.y + 1.5) * s, mix(A, uWhite, 0.7), 0.0);
    lay(c, max(body, abs(length(q - vec2(0.8, 0.0)) - 3.3) - 0.34 + 9.0 * step(q.x, 2.4)) * s, uInk, 0.0);
    lay(c, (length(q - vec2(5.0, 0.75)) - 0.95) * s, uWhite, 0.0);
    lay(c, (length(q - vec2(5.15, 0.75)) - 0.5) * s, uInk, 0.0);
  }
  void octopus(inout vec4 c, vec2 p) {
    vec2 q = (p - vec2(-49.0 + 1.5 * sin(uT * 0.21), -19.2 + 0.9 * sin(uT * 0.5))) / 1.2;
    float d = 1e3;
    float suck = 1e3;
    for (int i = 0; i < 6; i++) {
      float f = float(i) - 2.5;
      vec2 e = (q - vec2(f * 1.1, -1.2)) * turn(-1.5708 + f * 0.5);
      e = vec2(e.x, e.y);
      float L = 14.5 - 0.5 * abs(f);
      float k = clamp(e.x / L, 0.0, 1.0);
      float lat = e.y - sin(e.x * 0.42 - uT * 1.3 + f * 1.4) * 1.6 * k - sign(f) * 4.0 * k * k;
      float w = mix(1.7, 0.7, k);
      float a = max(abs(lat) - w, max(-e.x, e.x - L)) * 0.85;
      if (a < d) { d = a; suck = max(a, abs(fract(e.x * 0.42) - 0.5) * 2.2 - 0.42); }
    }
    float head = length((q - vec2(0.0, 2.6)) * vec2(1.0, 0.8)) - 4.2;
    float all1 = min(d, head);
    lay(c, all1 - 0.9, uInk, 0.0);
    lay(c, d, uRed, 0.0);
    lay(c, suck, uRose, 0.0);
    lay(c, head, mix(uRed, uRose, step(0.55, fract(length(q - vec2(-1.0, 5.0)) * 0.3))), 0.0);
    for (int i = 0; i < 2; i++) {
      vec2 e = q - vec2(i == 0 ? -1.75 : 1.75, 0.6);
      lay(c, length(e) - 1.15, uWhite, 0.0);
      lay(c, length(e) - 0.55, uInk, 0.0);
    }
  }
  float crest(float x, float len, float high, float ph) { // rounded backs that meet in points
    float k = fract(x / len + ph) - 0.5;
    return high * (1.0 - 4.0 * k * k) - high * 0.4 * smoothstep(0.32, 0.5, abs(k)) * 0.0;
  }
  void waves(inout vec4 c, vec2 p, int i) {
    float f = float(i);
    float len = 11.0 + 3.0 * f;
    float ph = uT * (0.035 + 0.018 * f) * (i == 1 || i == 3 ? -1.0 : 1.0) + f * 0.37;
    float top = ${HORIZON.toFixed(1)} - 0.4 - 4.7 * f + 0.7 * sin(uT * 0.5 + f * 1.6 + p.x * 0.05);
    float k = fract(p.x / len + ph) - 0.5;
    float d = top + crest(p.x, len, 2.9 + 0.5 * f, ph) - p.y; // how far below the crest
    if (d < -1.0) return;
    // the bands follow the crest, and close up like onion skins towards the points
    float depth = d / 1.28;
    float band = floor(depth);
    vec3 col = band < 1.0 ? uSea[0] : seaBand(1.0 + mod(band - 1.0 + (i == 3 ? 1.0 : 0.0), 4.0));
    float gold = 0.0;
    if (band == 4.0 && i < 3) { col = LEAF_GOLD; gold = 1.0; }
    lay(c, -d - 0.55, uInk, 0.0);
    lay(c, -d, col, gold);
  }
  void under(inout vec4 c, vec2 p) {
    float y = clamp((-10.0 - p.y) / 25.0, 0.0, 1.0);
    c = vec4(mix(uDeep[0], uDeep[1], y), 0.0);
    // the short zigzag strokes that say water
    vec2 g = vec2(p.x + 3.5 * sin(uT * 0.13), p.y);
    float row = floor(g.y / 4.2);
    float x = g.x + row * 6.3 + uT * (0.5 + 0.3 * mod(row, 2.0)) * (mod(row, 2.0) < 0.5 ? 1.0 : -1.0);
    float cell = floor(x / 13.0);
    float h = dsHash12(vec2(cell, row));
    float z = abs(fract(x / 3.6) - 0.5) * 3.0 - 0.75;
    float st = max(abs(g.y - (row + 0.5) * 4.2 - z) - 0.46, abs(fract(x / 13.0) - 0.5) * 13.0 - 3.8 - h);
    if (h < 0.6) lay(c, st, mix(uSea[2], uDeep[0], 0.45 + 0.4 * y), 0.0);
    // weed and coral on the bottom
    for (int i = 0; i < 7; i++) {
      float f = float(i);
      float bx = (f < 3.0 ? -66.0 + f * 40.0 : 36.0 + (f - 3.0) * 9.6) + 1.5 * sin(f * 5.0);
      float tall = 12.0 + 6.0 * dsHash12(vec2(f, 3.0));
      vec2 q = p - vec2(bx, -36.0);
      float k = clamp(q.y / tall, 0.0, 1.0);
      float sway = (sin(uT * 0.8 + f + q.y * 0.35) * 1.7 + 0.6 * sin(f)) * k;
      float e = q.x - sway;
      float leaf = abs(e) - (0.7 + 2.5 * abs(sin(q.y * 0.62 + (e > 0.0 ? 1.4 : 0.0))) * (1.0 - k * 0.75));
      leaf = max(leaf, q.y - tall);
      vec3 col = mod(f, 3.0) < 0.5 ? uRose : (mod(f, 3.0) < 1.5 ? uLeaf : mix(uLeaf, uWarm, 0.6));
      lay(c, leaf - 0.7, uInk, 0.0);
      lay(c, leaf, mix(col, uWhite, 0.45 * step(0.0, sin(q.y * 1.24 + (e > 0.0 ? 2.8 : 0.0)))), 0.0);
      lay(c, max(abs(e) - 0.42, q.y - tall), LEAF_GOLD, 1.0);
    }
    float sand = p.y + 34.6 - 0.9 * sin(p.x * 0.13) - 0.6 * sin(p.x * 0.31 + 1.0);
    lay(c, sand - 0.8, uInk, 0.0);
    lay(c, sand, mix(uWarm, uWhite, 0.45 + 0.35 * step(0.5, fract(p.x * 0.14 + p.y * 0.2))), 0.0);
  }
  vec4 border(vec2 p, vec2 e) { // e: distance in from the outer edge
    float d = min(e.x, e.y);
    vec4 c = vec4(uWhite, 0.0);
    lay(c, 1.0 - d, uInk, 0.0);
    c = mix(c, vec4(uInk, 0.0), 1.0 - step(1.0, d));
    // a two-strand braid, running round
    float across = (d - 5.0);
    bool lying = e.y < e.x;
    float along = lying ? p.x : p.y;
    float corner = max(abs(e.x - 5.0), abs(e.y - 5.0));
    if (corner < 4.05 && e.x < 9.5 && e.y < 9.5) {
      vec2 q = vec2(e.x - 5.0, e.y - 5.0);
      float r = length(q);
      float a = atan(q.y, q.x + (q.x < 0.0 ? -1e-3 : 1e-3));
      c = vec4(uDeep[0], 0.0);
      lay(c, r - 3.4 * (0.72 + 0.28 * abs(cos(a * 2.0 + uT * 0.1))), LEAF_GOLD, 1.0);
      lay(c, r - 1.5, uRed, 0.0);
      lay(c, r - 0.6, uWhite, 0.0);
      return c;
    }
    if (d > 1.0 && d < 9.0) {
      c = vec4(uInk, 0.0);
      float ph = along * 0.3927 + uT * 0.22;
      for (int i = 0; i < 2; i++) {
        float s = i == 0 ? 1.0 : -1.0;
        // which strand is on top changes at every crossing
        float over = i == 0 ? 1.0 : (cos(ph) > 0.0 ? 1.0 : 0.0);
        float y = (across - s * 2.0 * sin(ph)) / sqrt(1.0 + 0.55 * cos(ph) * cos(ph));
        float w = abs(y);
        if (i == 1 && cos(ph) < 0.0 && abs(sin(ph)) < 0.62) continue;
        lay(c, w - 1.95, uInk, 0.0);
        vec3 col = i == 0 ? uRed : uSea[3];
        lay(c, w - 1.3, col, 0.0);
        lay(c, w - 0.42, uWhite, 0.0);
      }
      float eye = length(vec2((fract(ph / 3.14159 + 0.5) - 0.5) * 8.0, across));
      lay(c, eye - 0.62, LEAF_GOLD, 1.0);
    }
    if (d >= 9.0) c = vec4(LEAF_GOLD, 1.0);
    return c;
  }
  void main() {
    vec2 p = (vUv - 0.5) * vec2(${W.toFixed(1)}, ${H.toFixed(1)});
    vec2 e = vec2(${(W / 2).toFixed(1)}, ${(H / 2).toFixed(1)}) - abs(p);
    vec4 c;
    if (min(e.x, e.y) < ${EDGE.toFixed(1)}) c = border(p, e);
    else {
      if (p.y > -${(HORIZON + 4).toFixed(1)}) {
        sky(c, p);
        for (int i = 0; i < 4; i++) {
          float f = float(i);
          vec2 at = vec2(mod(uT * 1.5 + (i == 0 ? 34.0 : (i == 1 ? 84.0 : (i == 2 ? 99.0 : 172.0))), 200.0) - 100.0, (i == 0 ? 25.0 : (i == 1 ? 27.0 : (i == 2 ? 17.5 : 22.0))) + 1.6 * sin(uT * 0.4 + f));
          gull(c, p - at, 1.5 - 0.14 * f, f * 1.9);
        }
      } else c = vec4(uDeep[0], 0.0);
      if (p.y < ${(HORIZON + 8).toFixed(1)}) waves(c, p, 0);
      if (abs(p.x - 27.0) < 30.0) boat(c, p);
      if (p.y < 5.0) waves(c, p, 1);
      float leap = uT / 13.0 + 0.77;
      if (p.x < 22.0) dolphin(c, p, fract(leap) * 1.7, -14.0, 1.0);
      if (p.x < 22.0) dolphin(c, p, fract(leap + 0.92) * 1.7 , -22.0, 1.0);
      if (p.y < 0.5) waves(c, p, 2);
      if (p.y < -7.0) {
        vec4 w = c;
        under(c, p);
        octopus(c, p);
        // fish going about their business
        float a = uT * 0.11;
        fish(c, p, vec2(-2.0 + 26.0 * sin(a), -22.0 + 1.6 * sin(uT * 0.43)), cos(a) < 0.0 ? -1.0 : 1.0, 1.5, 0.0, uWarm, uRed, 0.0);
        fish(c, p, vec2(34.0 + 24.0 * sin(a * 0.8 + 2.2), -27.0 + 1.5 * sin(uT * 0.37 + 2.0)), cos(a * 0.8 + 2.2) < 0.0 ? -1.0 : 1.0, 1.3, 2.0, LEAF_GOLD, uSea[2], 1.0);
        fish(c, p, vec2(42.0 + 20.0 * sin(a * 1.3 + 4.0), -17.0 + 1.0 * sin(uT * 0.5 + 4.0)), cos(a * 1.3 + 4.0) < 0.0 ? -1.0 : 1.0, 0.95, 4.0, uRose, uWhite, 0.0);
        fish(c, p, vec2(-14.0 + 22.0 * sin(a * 1.1 + 1.1), -30.2 + 0.9 * sin(uT * 0.6 + 1.0)), cos(a * 1.1 + 1.1) < 0.0 ? -1.0 : 1.0, 0.85, 5.0, uSea[1], uLeaf, 0.0);
        // the last row of waves lies over the top of them
        float cut = -9.6 + 0.7 * sin(uT * 0.5 + p.x * 0.05);
        c = mix(w, c, on(p.y - cut));
        waves(w, p, 3);
        float below = -13.4 + crest(p.x, 20.0, 4.4, 0.0) * 0.0;
        c = mix(w, c, on(p.y + 12.8 - 1.2 * sin(p.x * 0.16 + uT * 0.3)));
      }
    }
    gl_FragColor = vec4(max(c.rgb, 0.0), clamp(c.a, 0.0, 1.0));
  }`;

// lay the tiles
function layTiles(rng, noise, size) {
  const G = 5; // cells to a unit
  const [gw, gh] = [Math.ceil(W * G), Math.ceil(H * G)];
  const taken = new Uint8Array(gw * gh);
  const tiles = [];
  const touch = (x, y, a, w, h, mark) => {
    // look at (or claim) the ground under a turned rectangle
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const nu = Math.max(2, Math.ceil(w * G * 1.15));
    const nv = Math.max(2, Math.ceil(h * G * 1.15));
    let hits = 0;
    for (let j = 0; j < nv; j++) {
      const q = ((j + 0.5) / nv - 0.5) * h;
      for (let i = 0; i < nu; i++) {
        const p = ((i + 0.5) / nu - 0.5) * w;
        const gx = Math.floor((x + p * c - q * s + W / 2) * G);
        const gy = Math.floor((y + p * s + q * c + H / 2) * G);
        if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) hits++;
        else if (mark) taken[gy * gw + gx] = 1;
        else hits += taken[gy * gw + gx];
      }
    }
    return hits / (nu * nv);
  };
  const lost = (x, y) => {
    // where the wall has let go of its tiles: one corner, one bite from the edge, a few single gaps
    const n = noise.noise(x * 0.13, y * 0.13) * 3 + noise.noise(x * 0.5, y * 0.5) * 1.2;
    return Math.hypot(x - 78, y + 43) < 11 + n || Math.hypot(x + 70, (y - 46) * 1.2) < 6.5 + n || Math.hypot((x - 58) * 0.6, y - 46) < 3.4 + n * 0.6;
  };
  const put = (x, y, a, w, h) => {
    if (Math.abs(x) > W / 2 - 0.2 || Math.abs(y) > H / 2 - 0.2) return false;
    if (touch(x, y, a, w * 0.92, h * 0.92, false) > 0.06) return false;
    touch(x, y, a, w * 0.97, h * 0.97, true);
    if (!lost(x, y) && rng.next() > 0.0012) tiles.push(x, y, a + rng.range(-0.035, 0.035), w - 0.07 - rng.range(0, 0.06), h - 0.07 - rng.range(0, 0.06));
    return true;
  };
  const inside = (x, y) => Math.abs(x) < W / 2 - EDGE && Math.abs(y) < H / 2 - EDGE;
  // border: straight courses
  const n = Math.round(EDGE / size);
  const s = EDGE / n;
  for (let k = 0; k < n; k++) {
    const [ex, ey] = [W / 2 - (k + 0.5) * s, H / 2 - (k + 0.5) * s];
    for (const side of [-1, 1]) {
      for (let x = -ex; x <= ex + 0.01; ) {
        const w = s * rng.range(0.85, 1.15);
        put(x + w / 2 - s / 2, side * ey, 0, w, s);
        x += w;
      }
      for (let y = -ey + s; y <= ey - s + 0.01; ) {
        const w = s * rng.range(0.85, 1.15);
        put(side * ex, y + w / 2 - s / 2, Math.PI / 2, w, s);
        y += w;
      }
    }
  }
  // the horizon, then the sky in rings round the sun
  const shore = (x) => HORIZON + 0.8 * Math.sin(x * 0.11);
  for (let r = size * 0.5; r < 130; r += size) {
    const count = Math.max(1, Math.round((r * Math.PI * 2) / (size * 1.05)));
    const off = rng.next();
    for (let i = 0; i < count; i++) {
      const a = ((i + off + rng.range(-0.06, 0.06)) / count) * Math.PI * 2;
      const [x, y] = [SUN.x + Math.cos(a) * r, SUN.y + Math.sin(a) * r];
      if (!inside(x, y) || y < shore(x) + size * 0.4) continue;
      put(x, y, a + Math.PI / 2, ((r * Math.PI * 2) / count) * rng.range(0.92, 1), size);
    }
  }
  // the sea in rows that rise and fall
  for (let y0 = shore(0) + 2.4; y0 > -H / 2; y0 -= size) {
    const wave = (x) => y0 - shore(0) + shore(x) + 1.5 * Math.sin(x * 0.085 + y0 * 0.09) * smoothstep(HORIZON, HORIZON - 8, y0) + 0.7 * Math.sin(x * 0.21 - y0 * 0.16) * smoothstep(HORIZON - 4, HORIZON - 16, y0);
    for (let x = -W / 2 + EDGE + rng.range(0, 0.6); x < W / 2 - EDGE; ) {
      const w = size * rng.range(0.82, 1.24);
      const xc = x + w / 2;
      const y = wave(xc);
      const slope = Math.atan((wave(xc + 0.2) - wave(xc - 0.2)) / 0.4);
      if (inside(xc, y)) put(xc, y, slope, w, size);
      x += w * Math.cos(slope);
    }
  }
  // cut pieces for whatever is left
  for (const q of [0.8, 0.6, 0.44]) {
    const w = size * q;
    for (let j = 0; j < gh; j += 1) {
      for (let i = 0; i < gw; i += 1) {
        if (taken[j * gw + i]) continue;
        put((i + 0.5) / G - W / 2, (j + 0.5) / G - H / 2, rng.range(-0.4, 0.4), w * rng.range(0.9, 1.2), w);
      }
    }
  }
  return new Float32Array(tiles);
}

const SURFACE = /* glsl */ `
  uniform float uTime;
  uniform vec3 uLightAt;
  uniform vec3 uLight;
  uniform vec3 uFill;
  // the wall leans in at the sides and is not quite flat
  vec3 wallAt(vec2 p) {
    float dent = 0.5 * sin(p.x * 0.07 + 1.0) * sin(p.y * 0.11) + 0.22 * sin(p.x * 0.19 + p.y * 0.13);
    return vec3(p.x, p.y, p.x * p.x / ${(BEND * 2).toFixed(1)} + dent);
  }
  vec3 wallNormal(vec2 p) {
    float e = 0.4;
    float dx = (wallAt(p + vec2(e, 0.0)).z - wallAt(p - vec2(e, 0.0)).z) / (2.0 * e);
    float dy = (wallAt(p + vec2(0.0, e)).z - wallAt(p - vec2(0.0, e)).z) / (2.0 * e);
    return normalize(vec3(-dx, -dy, 1.0));
  }`;

export default {
  id: 'mosaic-sea',
  title: 'Mosaic Sea',
  subtitle: 'Twenty thousand tiles of glass, stone and gold, and not one keeps still',
  swatch: ['#1464a0', '#e8b040'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera }) {
    const P = MOODS[rng.pick(['gold', 'lapis', 'dawn', 'roman'])];
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const colour = ([hex, k = 1]) => new THREE.Color(...lin(hex, k));
    atmo.set({ sunDir: new THREE.Vector3(-0.6, 0.5, 0.6).normalize(), sunColor: P.light, fog: { density: 0 } });

    // --- the picture, painted small -------------------------------------------------------------------------
    const target = () => new THREE.WebGLRenderTarget(640, 360, { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
    const now = target();
    const soon = target();
    const list = (a) => a.map((h) => colour([h]));
    const paint = {
      uT: { value: 0 }, uSky: { value: list(P.sky) }, uSunC: { value: list(P.sun) }, uSea: { value: list(P.sea) }, uDeep: { value: list(P.deep) },
      uInk: { value: colour([P.ink]) }, uWhite: { value: colour([P.white]) }, uRed: { value: colour([P.red]) }, uWarm: { value: colour([P.warm]) }, uLeaf: { value: colour([P.leaf]) }, uRose: { value: colour([P.rose]) },
      uSkyGold: { value: P.skyGold }, uNight: { value: P.night },
    };
    const easel = new THREE.Scene();
    // squares are kept as square roots, so that dark colours survive eight bits
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      name: 'MosaicPicture', uniforms: paint,
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: NOISE_GLSL + PICTURE.replace('gl_FragColor = vec4(max(c.rgb, 0.0)', 'gl_FragColor = vec4(sqrt(max(c.rgb, 0.0) + 1e-6)'),
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    sheet.frustumCulled = false;
    easel.add(sheet);

    const u = {
      uTime: atmo.uniforms.uTime, uLightAt: { value: new THREE.Vector3(-60, 40, 50) }, uLight: { value: colour(P.light) }, uFill: { value: colour(P.fill) },
      uNow: { value: now.texture }, uSoon: { value: soon.texture }, uWallC: { value: colour([P.wall]) },
    };

    // --- the tiles --------------------------------------------------------------------------------------------
    const size = coarse ? 1.1 : 0.82;
    const laid = layTiles(rng, noise, size);
    const count = laid.length / 5;
    const g = new THREE.InstancedBufferGeometry();
    {
      // a top with worn edges, and sides going down into the mortar
      const pos = [], idx = [];
      const rings = [[0.82, 1], [1, 0.3]];
      for (const [r, h] of rings) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pos.push(x * r * 0.5, y * r * 0.5, h);
      idx.push(0, 1, 2, 0, 2, 3);
      for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < 4; i++) {
        const [a, b] = [k * 4 + i, k * 4 + ((i + 1) % 4)];
        idx.push(a, a + 4, b + 4, a, b + 4, b);
      }
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      const at = new Float32Array(count * 4);
      const more = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        at.set([laid[i * 5], laid[i * 5 + 1], laid[i * 5 + 2], rng.next()], i * 4);
        more.set([laid[i * 5 + 3], laid[i * 5 + 4], rng.next(), rng.next()], i * 4);
      }
      g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 4));
      g.setAttribute('aMore', new THREE.InstancedBufferAttribute(more, 4));
      g.instanceCount = count;
    }
    const tiles = new THREE.Mesh(g, new THREE.ShaderMaterial({
      name: 'MosaicTiles', uniforms: u,
      vertexShader: SURFACE + /* glsl */ `
        attribute vec4 aAt;
        attribute vec4 aMore;
        uniform sampler2D uNow;
        uniform sampler2D uSoon;
        varying vec3 vWorld;
        varying vec3 vFace;
        varying vec3 vLocal;
        varying vec4 vColor;
        varying vec4 vSeed;
        void main() {
          vec2 uv = aAt.xy / vec2(${W.toFixed(1)}, ${H.toFixed(1)}) + 0.5;
          vec4 a = textureLod(uNow, uv, 0.0);
          vec4 b = textureLod(uSoon, uv, 0.0);
          vColor = vec4(a.rgb * a.rgb, a.a);
          float moving = clamp(length(a - b) * 1.6, 0.0, 1.0);
          vec3 N = wallNormal(aAt.xy);
          // set by hand: every tile leans its own way; gold ones more, so that they catch the light in turn
          vec2 lean = (vec2(fract(aAt.w * 57.0), fract(aAt.w * 131.0)) - 0.5) * mix(0.13, 0.3, a.a);
          float swell = sin(uTime * 0.7 + aAt.x * 0.11 + aAt.y * 0.07) * 0.035;
          lean += vec2(swell, 0.6 * swell);
          lean += moving * 0.42 * vec2(cos(aAt.w * 40.0), sin(aAt.w * 40.0));
          vec3 F = normalize(N + vec3(lean, 0.0));
          float c = cos(aAt.z), s = sin(aAt.z);
          vec3 X = normalize(vec3(c, s, 0.0) - F * dot(vec3(c, s, 0.0), F));
          vec3 Y = cross(F, X);
          vec2 q = position.xy;
          // no two corners alike
          vec2 cn = sign(position.xy);
          float h1 = fract(sin(dot(vec2(cn.x + 2.0 * cn.y, aAt.w * 91.0), vec2(12.9898, 78.233))) * 43758.5);
          q *= 1.0 - 0.13 * h1;
          float high = mix(0.3, 0.42, aMore.z);
          vec3 w = wallAt(aAt.xy) + X * q.x * aMore.x + Y * q.y * aMore.y + F * (position.z * high * 0.62);
          vLocal = position;
          vWorld = w;
          vFace = F;
          vSeed = vec4(aAt.w, aMore.z, aMore.w, moving);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + /* glsl */ `
        uniform vec3 uLightAt;
        uniform vec3 uLight;
        uniform vec3 uFill;
        varying vec3 vWorld;
        varying vec3 vFace;
        varying vec3 vLocal;
        varying vec4 vColor;
        varying vec4 vSeed;
        // what gold sees: a warm lamp-lit room, darker below, with a bright doorway to one side
        vec3 around(vec3 r) {
          vec3 c = mix(vec3(0.16, 0.1, 0.07), vec3(0.62, 0.5, 0.4), smoothstep(-0.6, 0.8, r.y));
          c += uFill * 0.5 * smoothstep(0.1, 0.9, r.x);
          vec2 d = vec2(r.x + 0.32, r.y - 0.28) / max(r.z, 0.15);
          c += uLight * 1.1 * (1.0 - smoothstep(0.1, 0.34, abs(d.x))) * (1.0 - smoothstep(0.25, 0.62, abs(d.y)));
          return c;
        }
        void main() {
          vec3 F = normalize(vFace);
          vec3 N = F;
          if (vLocal.z < 0.999) { // the worn edge and the sides
            vec3 G = normalize(cross(dFdx(vWorld), dFdy(vWorld)) + vec3(0.0, 0.0, 1e-7));
            if (G.z < 0.0) G = -G;
            N = normalize(mix(G, F, 0.25));
          }
          vec3 V = normalize(cameraPosition - vWorld);
          vec2 q = vLocal.xy * 2.0;
          float gold = vColor.a;
          vec3 c = vColor.rgb;
          float h = vSeed.x;
          // no batch of glass is quite even
          c *= 0.74 + 0.5 * vSeed.y;
          c = mix(c, c.gbr, 0.05 * (vSeed.z - 0.5) * 2.0 * step(0.5, vSeed.z));
          float streak = dsNoise(vec2(q.x * 1.3 + h * 90.0, q.y * 5.0 + h * 40.0)) * 0.6 + dsNoise(q * 6.0 + h * 70.0) * 0.4;
          float dull = step(0.62, fract(h * 23.0)) * (1.0 - gold); // some are stone
          c *= mix(0.86 + 0.28 * streak, 0.7 + 0.6 * dsNoise(q * 9.0 + h * 50.0), dull);
          // chips out of the edges
          float chip = dsNoise(q * 3.0 + h * 200.0) * 0.6 + dsNoise(q * 8.0 + h * 100.0) * 0.4;
          float edge = max(abs(q.x), abs(q.y));
          float broken = smoothstep(0.62, 0.7, chip) * smoothstep(0.55, 0.95, edge);
          N = normalize(N + 0.5 * broken * vec3(chip - 0.5, streak - 0.5, 0.0) + 0.035 * (1.0 - dull) * vec3(dsNoise(q * 2.0 + h * 9.0) - 0.5, dsNoise(q * 2.0 + h * 9.0 + 7.0) - 0.5, 0.0));
          vec3 toL = uLightAt - vWorld;
          float d2 = dot(toL, toL);
          vec3 L = toL * inversesqrt(max(d2, 1.0));
          float nl = max(dot(N, L), 0.0);
          vec3 key = uLight * 8200.0 / (d2 + 3000.0);
          vec3 R = reflect(-V, N);
          vec3 Hv = normalize(L + V);
          float nh = max(dot(N, Hv), 0.0);
          float down = smoothstep(-0.6, 0.7, vLocal.z); // darker down in the joints
          vec3 col;
          vec3 stone = c * (key * nl * 0.62 + uFill * (0.55 + 0.45 * N.y) + 0.13 * uLight);
          float fres = 0.04 + 0.96 * pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
          vec3 glass = stone * 1.12 + around(R) * fres * 0.9 + key * (pow(nh, 420.0) * 5.0 + pow(nh, 60.0) * 0.16);
          // light goes into glass and comes back up from below
          glass += c * key * 0.2 * (0.4 + 0.6 * streak) * pow(max(dot(-L, V) * 0.5 + 0.5, 0.0), 2.0);
          vec3 leafC = mix(vec3(1.0, 0.63, 0.2), vec3(1.0, 0.76, 0.4), vSeed.z) * (0.72 + 0.4 * vSeed.y);
          float crackle = smoothstep(0.02, 0.1, abs(dsNoise(q * 4.0 + h * 130.0) - 0.5));
          leafC *= mix(0.5, 1.0, crackle);
          leafC = mix(leafC, vec3(0.35, 0.1, 0.05), 0.5 * smoothstep(0.7, 0.86, dsNoise(q * 1.6 + h * 31.0))); // the red clay shows through
          vec3 Ng = normalize(N + 0.06 * vec3(streak - 0.5, dsNoise(q * 5.0 + h * 60.0) - 0.5, 0.0));
          float gh = max(dot(Ng, Hv), 0.0);
          vec3 leaf = leafC * (around(reflect(-V, Ng)) * 0.95 + key * (nl * 0.22 + pow(gh, 70.0) * 0.75 + pow(gh, 600.0) * 6.0));
          leaf = mix(leaf, leaf * (c * 1.25 + 0.12), 0.5);
          leaf += key * pow(nh, 700.0) * 2.0;
          col = mix(mix(glass, stone * 1.05, dull), leaf, gold);
          col = mix(col, vec3(0.4, 0.34, 0.27) * (key * nl * 0.6 + uFill * 0.6), broken * 0.55);
          col *= mix(0.3, 1.0, down);
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
    }));
    tiles.frustumCulled = false;
    scene.add(tiles);

    // --- mortar, stone frame, plaster ----------------------------------------------------------------------------
    const back = new THREE.Mesh(new THREE.PlaneGeometry(420, 260, 126, 78), new THREE.ShaderMaterial({
      name: 'MosaicWall', uniforms: u,
      vertexShader: SURFACE + /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vP;
        void main() {
          vP = position.xy;
          vec3 w = wallAt(position.xy);
          vec2 e = abs(position.xy) - vec2(${(W / 2).toFixed(1)}, ${(H / 2).toFixed(1)});
          vWorld = w + vec3(0.0, 0.0, max(e.x, e.y) > 0.2 ? 0.4 : -0.05);
          vN = wallNormal(position.xy);
          gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + /* glsl */ `
        uniform vec3 uLightAt;
        uniform vec3 uLight;
        uniform vec3 uFill;
        uniform vec3 uWallC;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vP;
        float grit(vec2 p) { return dsNoise(p * 1.9) * 0.5 + dsNoise(p * 5.3) * 0.3 + dsNoise(p * 13.0) * 0.2; }
        // a carved stone frame: a torus between two flat bands
        float shape(float d) {
          float t = clamp((d - 1.6) / 4.4, 0.0, 1.0);
          float roll = sqrt(max(1.0 - (t * 2.0 - 1.0) * (t * 2.0 - 1.0), 0.0));
          return d < 1.6 ? 0.9 : (d < 6.0 ? 0.4 + 2.2 * roll : (d < 8.0 ? 1.5 : 0.0));
        }
        void main() {
          vec2 e = abs(vP) - vec2(${(W / 2).toFixed(1)}, ${(H / 2).toFixed(1)});
          float d = max(e.x, e.y);
          vec3 N = normalize(vN);
          vec3 c;
          float ao = 1.0;
          float k = 0.16;
          float g0 = grit(vP);
          vec2 g = vec2(grit(vP + vec2(k, 0.0)) - g0, grit(vP + vec2(0.0, k)) - g0) / k;
          if (d < 0.3) { // bed of lime mortar
            c = vec3(0.4, 0.34, 0.27) * (0.62 + 0.6 * g0);
            vec2 im = abs(fract(vP / 0.82 + 0.2 * dsNoise(vP * 0.6)) - 0.5);
            c *= 0.8 + 0.25 * smoothstep(0.34, 0.46, max(im.x, im.y)); // the print of tiles long gone
            N = normalize(N - vec3(g, 0.0) * 0.32);
            ao = 0.75;
          } else if (d < 8.0) {
            float s = 0.12;
            float slope = (shape(d + s) - shape(d - s)) / (2.0 * s);
            vec2 out1 = e.x > e.y ? vec2(vP.x < 0.0 ? -1.0 : 1.0, 0.0) : vec2(0.0, vP.y < 0.0 ? -1.0 : 1.0);
            float along = e.x > e.y ? vP.y : vP.x;
            c = vec3(0.6, 0.53, 0.44) * (0.68 + 0.5 * g0);
            c *= 0.75 + 0.35 * dsNoise(vP * 0.16);
            float joint = abs(fract(along / 26.0 + 0.3) - 0.5) * 26.0;
            c *= 0.45 + 0.55 * smoothstep(0.06, 0.24, 13.0 - joint);
            // a rope twist cut into the roll
            float rope = sin((along + (d - 3.8) * 1.6) * 1.5);
            float inRoll = smoothstep(1.7, 2.3, d) * (1.0 - smoothstep(5.3, 5.9, d));
            c *= 1.0 - 0.4 * inRoll * (1.0 - smoothstep(-1.0, -0.55, rope));
            vec2 al = vec2(-out1.y, out1.x);
            N = normalize(N + vec3(-out1 * clamp(slope, -2.2, 2.2) - al * inRoll * cos((along + (d - 3.8) * 1.6) * 1.5) * 0.5, 0.0) - vec3(g, 0.0) * 0.16);
            ao = 0.55 + 0.45 * smoothstep(0.3, 1.2, d);
          } else {
            float big = dsFbm(vP * 0.035);
            float stain = dsNoise(vec2(vP.x * 0.16, vP.y * 0.02));
            c = uWallC * (0.55 + 0.5 * big + 0.25 * g0) * (0.85 + 0.25 * stain);
            float fall = smoothstep(0.62, 0.66, dsNoise(vP * 0.045 + 5.0) * 0.8 + 0.2 * g0);
            c = mix(c, vec3(0.42, 0.3, 0.22) * (0.6 + 0.6 * g0), fall);
            N = normalize(N - vec3(g, 0.0) * (0.12 + 0.2 * fall));
            ao = 0.55 + 0.45 * smoothstep(8.0, 11.5, d);
          }
          vec3 toL = uLightAt - vWorld;
          float d2 = dot(toL, toL);
          vec3 L = toL * inversesqrt(max(d2, 1.0));
          vec3 key = uLight * 8200.0 / (d2 + 3000.0);
          vec3 col = c * (key * max(dot(N, L), 0.0) * 0.62 + (uFill * (0.55 + 0.45 * N.y) + 0.1 * uLight) * ao);
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
    }));
    back.frustumCulled = false;
    scene.add(back);

    const dark = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.ShaderMaterial({
      name: 'MosaicDark',
      vertexShader: 'void main() { gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position * 400.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.01, 0.008, 0.008, 1.0); }',
      side: THREE.BackSide, depthTest: false, depthWrite: false,
    }));
    dark.frustumCulled = false;
    dark.renderOrder = -999;
    scene.add(dark);
    const keeper = new THREE.Object3D();
    keeper.dispose = () => { now.dispose(); soon.dispose(); sheet.geometry.dispose(); sheet.material.dispose(); };
    scene.add(keeper);

    return {
      post: P.post,
      update(t) {
        // the light walks slowly past, low along the wall
        const a = t * 0.12 + 0.02;
        u.uLightAt.value.set(-72 * Math.cos(a), 34 + 12 * Math.sin(t * 0.07), 40 + 14 * Math.sin(a));
        const before = renderer.getRenderTarget();
        for (const [to, at] of [[now, t], [soon, t + 0.4]]) {
          paint.uT.value = at + 40;
          renderer.setRenderTarget(to);
          renderer.render(easel, camera);
        }
        renderer.setRenderTarget(before);
      },
      cameraAt(t, pos, look) {
        const tall = clamp((1.5 - camera.aspect) / 0.95, 0, 1);
        // back to see it whole, then in among the tiles, and out again somewhere else
        const near = Math.pow(0.5 - 0.5 * Math.cos(t * 0.085), 1.5);
        const s = Math.sin(t * 0.047 + 0.1);
        const c = Math.sin(t * 0.031);
        const px = lerp(lerp(5 * s, 38 * s, near), 40 * s, tall);
        const py = lerp(2 * c, -9 + 13 * c, near) * (1 - 0.7 * tall);
        look.set(px, py, 0);
        pos.set(px + lerp(9, 16, near) * Math.sin(t * 0.06 + 0.5), py - 4 - 7 * near, lerp(lerp(100, 50, near), lerp(112, 74, near), tall));
      },
    };
  },
};
