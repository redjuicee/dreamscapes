import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { paint } from '../natureKit.js';
import { addRockDetail } from '../rock.js';
import { buildTerrain } from '../terrain.js';
import { firGeometry, scatterTrees } from '../trees.js';
import { DEG, clamp, fbm2, heading, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A beach on a night when the plankton glows: every wave lights up as it breaks, washes up the sand
// as a line of blue fire and leaves sparks behind.
//
// The beach runs along -Z and the sea lies to one side. `a` is the distance along the beach and `d`
// the distance out to sea from the waterline (negative on the sand). The bay curves out to a headland.
const PALETTES = [
  {
    // a clear, moonless night: the Milky Way stands over the water
    zenith: '#050a26', horizon: '#173a68', ground: '#03060e', band: 0.3, light: ['#5a8ad0', 0.32], lightEl: 5,
    horizonGlow: 0.35, stars: 1.25, milkyWay: 1.25, clouds: 0.0, glow: ['#1590ff', 1.0], core: '#9fe4ff',
    ambient: ['#5a7cc0', 0.3], rim: ['#6a9ae0', 0.22], glint: 0.15,
    exposure: 1.12, grade: { contrast: 1.12, saturation: 1.12, lift: '#03071c' },
  },
  {
    // the last ember of sunset under the first stars
    zenith: '#101a52', horizon: '#f08a62', ground: '#0a0a18', band: 0.2, light: ['#ff8a58', 0.8], lightEl: -2,
    horizonGlow: 0.5, stars: 0.7, milkyWay: 0.3, clouds: 0.36, glow: ['#18a8ff', 1.0], core: '#b0f0ff',
    ambient: ['#7a78b8', 0.36], rim: ['#ff8a60', 0.4], glint: 0.2,
    exposure: 1.02, grade: { contrast: 1.12, saturation: 1.12, lift: '#080524' },
  },
  {
    // a low moon, violet air and a greener glow
    zenith: '#0d1040', horizon: '#5a4c94', ground: '#070616', band: 0.4, light: ['#d8d0ff', 0.5], lightEl: 13,
    horizonGlow: 0.12, stars: 0.75, milkyWay: 0.35, clouds: 0.3, moon: true, glow: ['#0cd6c4', 0.9], core: '#c4fff0',
    ambient: ['#7a72c8', 0.32], rim: ['#c0b8ff', 0.35], glint: 0.8,
    exposure: 1.05, grade: { contrast: 1.12, saturation: 1.12, lift: '#070420' },
  },
];

const PERIOD = 8; // seconds between waves
const LONG = 20; // metres between them near the shore
const HEAD = 420; // how far along the beach the headland stands

const TIDE_GLSL = /* glsl */ `
uniform float uSide;    // +1 when the sea lies towards +x
uniform float uBay;     // how fast the beach curves out
uniform float uShift;   // moves every noise pattern, so each variation has waves of its own

// Position on the beach: along it, out from it, and the slope of its curve.
vec3 beach(vec2 p) {
  float a = -p.y;
  float past = smoothstep(${HEAD + 20}.0, ${HEAD + 170}.0, a);
  float c = mix(uBay * a * a, -400.0, past);
  float s = 2.0 * uBay * a * (1.0 - past);
  return vec3(a, (p.x * uSide - c) / sqrt(1.0 + s * s), s);
}

float wobble(float a) {
  return (dsNoise(vec2(a * 0.012 + uShift, 3.0)) - 0.5) * 1.3 + (dsNoise(vec2(a * 0.05 + uShift, 9.0)) - 0.5) * 0.22;
}

// One wave after another: x height, y how far it has broken, z metres behind its front, w its size.
vec4 wave(float a, float d, float wob) {
  float phi = d / ${LONG}.0 + uTime / ${PERIOD}.0 + wob;
  float k = floor(phi);
  float f = phi - k;
  float big = 0.45 + 1.0 * dsNoise(vec2(a * 0.018 + uShift, k * 5.37));
  float brk = 1.0 - smoothstep(0.0, 8.0, d - 7.0 - 24.0 * dsNoise(vec2(a * 0.024 + 11.0 + uShift, k * 3.31)));
  float q = (d - 17.0) / 13.0;
  float amp = big * (0.2 + 0.85 * exp(-q * q)) * smoothstep(-1.0, 7.0, d);
  float sw = sin(3.14159 * pow(f, 0.6));
  float roll = smoothstep(0.0, 0.055, f) * exp(-max(f - 0.055, 0.0) * 5.0);
  return vec4(amp * mix(sw * sw, roll, brk) * 1.1, brk, f * ${LONG}.0, big);
}

// The sheet of water that slides up the sand: x its edge (as d), y time since the wave landed (0..1).
vec3 swash(float a, float wob) {
  float phi = uTime / ${PERIOD}.0 + wob;
  float k = floor(phi);
  float tau = phi - k;
  float reach = 3.0 + 6.0 * dsNoise(vec2(a * 0.035 + uShift, k * 2.13)) + 1.3 * dsNoise(vec2(a * 0.26, k * 1.7));
  return vec3(-reach * sin(3.14159 * pow(tau, 0.8)), tau, reach);
}

float sandHeight(float d) { return d < 0.0 ? -d * 0.05 : -d * 0.06; }
`;

// Wave fronts, for anything that needs the same beach on the JavaScript side.
function beachAt(shape, x, z) {
  const a = -z;
  const past = smoothstep(HEAD + 20, HEAD + 170, a);
  const c = lerp(shape.bay * a * a, -400, past);
  const s = 2 * shape.bay * a * (1 - past);
  return [a, (x * shape.side - c) / Math.sqrt(1 + s * s)];
}
function placeAt(shape, a, d) {
  // good enough near the camera, where the beach is nearly straight
  const s = 2 * shape.bay * a;
  return [(shape.bay * a * a + d * Math.sqrt(1 + s * s)) * shape.side, -a];
}

// Sand and sea in one mesh: a fan in front of the camera, fine up close and coarse far away.
function shoreMesh(atmo, P, shape) {
  const nr = 250;
  const na = 260;
  const span = 72 * DEG;
  const pos = new Float32Array((nr + 1) * (na + 1) * 3);
  let k = 0;
  for (let i = 0; i <= nr; i++) {
    const r = 0.6 * Math.pow(9000 / 0.6, Math.pow(i / nr, 0.96));
    for (let j = 0; j <= na; j++) {
      const q = shape.look + lerp(-span, span, j / na);
      pos[k++] = Math.sin(q) * r;
      pos[k++] = 0;
      pos[k++] = -Math.cos(q) * r;
    }
  }
  const index = new Uint32Array(nr * na * 6);
  k = 0;
  for (let i = 0; i < nr; i++) {
    for (let j = 0; j < na; j++) {
      const a = i * (na + 1) + j;
      const b = a + na + 1;
      index.set([a, a + 1, b, a + 1, b + 1, b], k);
      k += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));

  const material = new THREE.ShaderMaterial({
    name: 'GlowingShore',
    uniforms: {
      ...atmo.uniforms,
      uSide: { value: shape.side },
      uBay: { value: shape.bay },
      uShift: { value: shape.shift },
      uEye: { value: new THREE.Vector2() },
      uGlow: { value: new THREE.Color(...lin(...P.glow)) },
      uCore: { value: new THREE.Color(...lin(P.core)) },
      uAmbient: { value: new THREE.Color(...lin(...P.ambient)) },
      uGlint: { value: P.glint },
      uFire: { value: shape.fire },
      uFlicker: { value: 1 },
      uShore: { value: shape.shoreMap },
      uMap: { value: shape.map },
    },
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `uniform float uTime;\nuniform vec2 uEye;\n` +
      TIDE_GLSL +
      /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec3 p = vec3(position.x + uEye.x, 0.0, position.z + uEye.y);
        vec3 b = beach(p.xz);
        float far = length(position.xz);
        p.y = sandHeight(b.y);
        if (b.y > -1.0) {
          float h = wave(b.x, b.y, wobble(b.x)).x * exp(-far / 700.0);
          p.y = max(p.y, h);
        }
        vWorld = p;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      TIDE_GLSL +
      /* glsl */ `
      uniform vec3 uGlow;
      uniform vec3 uCore;
      uniform vec3 uAmbient;
      uniform float uGlint;
      uniform vec4 uFire;
      uniform float uFlicker;
      uniform sampler2D uShore;
      uniform vec3 uMap;
      varying vec3 vWorld;
      varying vec3 vViewPos;

      // Foam as a net of thin threads.
      float net(vec2 p) {
        vec2 w = p + vec2(dsNoise(p * 1.3 + 3.0), dsNoise(p * 1.3 + 17.0)) * 0.9;
        float n1 = 1.0 - abs(2.0 * dsNoise(w * 1.7) - 1.0);
        float n2 = 1.0 - abs(2.0 * dsNoise(w * 4.6 + 5.0) - 1.0);
        float patchy = smoothstep(0.25, 0.7, dsNoise(p * 0.45 + 40.0));
        return smoothstep(0.66, 1.0, n1 * 0.62 + n2 * 0.38 + 0.05) * (0.25 + 0.95 * patchy);
      }

      // Light given off by the water at p: x glow, y white-hot core.
      vec2 shine(vec2 p, vec3 b, float wob, vec4 w, vec3 s, float lace, float px) {
        float foot = smoothstep(0.0, 0.2 + px, w.z); // a soft lower edge, so the front never looks cut out
        float d = b.y;
        float sea = smoothstep(-1.0, 3.0, d);
        float out1 = exp(-max(d - 26.0, 0.0) / 14.0);
        // the breaking front, then the foam it drags behind it
        float ragged = dsNoise(vec2(b.x * 0.8, w.z * 0.6 - uTime * 0.7)) * 0.55 + dsNoise(vec2(b.x * 3.1, w.z * 1.9 - uTime * 1.6)) * 0.45;
        float front = foot * w.y * exp(-w.z / 1.25) * smoothstep(0.2, 0.8, ragged) * 1.25;
        float trail = foot * w.y * exp(-w.z / 6.5) * (0.07 + 1.0 * lace);
        // a wave about to break already flickers along its crest
        float early = (1.0 - w.y) * out1 * exp(-pow(abs(w.z - 6.0) / 3.0, 2.0)) * (0.05 + 0.25 * ragged * ragged);
        float g = (front * 1.5 + trail * 0.6 + early) * sea * (0.35 + 0.75 * w.w);
        float hot = front * front * sea * w.w;
        // the edge of the swash: bright on the way up, faint on the way back
        float in1 = max(d - s.x, 0.0);
        float up = 1.0 - smoothstep(0.28, 0.6, s.y);
        float fade = 1.0 - smoothstep(0.62, 1.0, s.y);
        float rimLine = exp(-in1 / (0.16 + 0.3 * up)) * (0.16 + 1.0 * up) * (0.5 + 0.8 * dsNoise(vec2(b.x * 1.4, 4.0)));
        float sheet = exp(-in1 / 3.8) * lace * (0.1 + 0.75 * up) * fade;
        float low = 1.0 - smoothstep(0.0, 5.0, d);
        g += (rimLine + sheet) * low * fade;
        hot += rimLine * up * low * 0.35;
        return vec2(g, hot);
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1e-3);
        V /= dist;
        vec2 p = vWorld.xz;
        vec3 b = beach(p);
        float d = b.y;
        float wob = wobble(b.x);
        vec4 w = wave(b.x, d, wob);
        vec3 s = swash(b.x, wob);
        float px = max(length(dFdx(p)), length(dFdy(p)));
        float fine = 1.0 - smoothstep(0.25, 1.1, px);
        vec2 drift = vec2(0.0, uTime * 0.05);
        float lace = mix(0.3, net(p + drift) * (0.55 + 0.9 * dsNoise(p * 11.0 - drift * 6.0)), fine);

        // --- the shape of the surface
        float rise = d - s.x;
        float film = smoothstep(0.0, 0.05 + 1.6 * fwidth(rise), rise); // under water, however thin
        float deep = smoothstep(-0.5, 5.0, d);
        vec2 seaward = vec2(uSide, b.z) / sqrt(1.0 + b.z * b.z);
        float slope = d > -1.0 ? (wave(b.x, d + 0.3, wob).x - w.x) / 0.3 * exp(-dist / 160.0) : 0.0;
        slope = clamp(slope, -0.9, 0.9);
        vec2 rp = p * 0.55 + uTime * vec2(0.16, 0.11);
        vec2 rip = vec2(0.0);
        if (film > 0.0) rip = vec2(dsNoise(rp) - dsNoise(rp + vec2(0.4, 0.0)), dsNoise(rp + 7.0) - dsNoise(rp + vec2(7.0, 7.4)));
        vec2 rq = p * 2.3 - uTime * vec2(0.3, 0.22);
        if (film * fine > 0.0) rip += 0.55 * fine * vec2(dsNoise(rq) - dsNoise(rq + vec2(0.4, 0.0)), dsNoise(rq + 7.0) - dsNoise(rq + vec2(7.0, 7.4)));
        rip *= (0.05 + 0.3 * deep) * (1.0 - 0.6 * smoothstep(60.0, 900.0, dist));
        vec3 Nw = normalize(vec3(-seaward.x * slope + rip.x, 1.0, -seaward.y * slope + rip.y));

        // sand: long soft ripples and grain when dry, smooth and shining when wet
        float patch_ = dsNoise(p * 0.3);
        float wet = smoothstep(-13.0, -5.0, d + (patch_ - 0.5) * 3.0);
        vec2 sg = vec2(0.0);
        float lump = 0.0;
        if (film < 1.0) {
          lump = dsNoise(p * 0.8);
          sg = vec2(lump - dsNoise(p * 0.8 + vec2(0.3, 0.0)), dsNoise(p * 0.8 + 5.0) - dsNoise(p * 0.8 + vec2(5.0, 5.3)));
        }
        sg += fine * (vec2(dsHash12(floor(p * 60.0)), dsHash12(floor(p * 60.0) + 9.0)) - 0.5) * 0.12 * (1.0 - wet);
        // close to, the ribs that the last tide pressed into the beach, still holding a little water
        float closeK = (1.0 - smoothstep(0.03, 0.12, px)) * (1.0 - film) * (1.0 - wet * wet);
        float rib = 0.0;
        float ribK = 0.0;
        if (closeK > 0.0) {
          float ph = d * 8.5 + 3.6 * lump + 1.1 * sin(b.x * 0.7);
          rib = 0.5 + 0.5 * sin(ph);
          ribK = closeK * smoothstep(0.3, 0.62, patch_) * (1.0 - smoothstep(-2.2, -0.6, d - s.x + 0.6));
          sg += seaward * cos(ph) * ribK * mix(0.16, 0.9, wet);
        }
        vec3 Ns = normalize(vec3(sg.x * mix(1.0, 0.12, wet), 1.0, sg.y * mix(1.0, 0.12, wet)));

        vec3 N = normalize(mix(Ns, Nw, film));
        float NdV = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y) + 0.004;
        R = normalize(R + vec3(0.0, 0.06 * deep * smoothstep(20.0, 500.0, dist), 0.0));
        vec3 sky = atmoBase(R);

        // --- the living light
        vec2 g = shine(p, b, wob, w, s, lace, px) * film;
        // surf round the rocks and under the headland
        vec2 muv = (p - uMap.xy) / uMap.z + 0.5;
        float inside = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
        float bed = texture2D(uShore, clamp(muv, 0.0, 1.0)).r * 16.0 - 8.0;
        float surge = inside > 0.0 ? sin(uTime * 0.7 + dsNoise(p * 0.06) * 7.0) : 0.0;
        float zone = smoothstep(-6.6 + surge * 0.9, -2.0, bed) * inside * smoothstep(12.0, 30.0, d);
        if (zone > 0.0) g.x += zone * (0.1 + 0.95 * smoothstep(0.4, 0.85, dsNoise(p * 0.3 + uTime * 0.12) * 0.5 + 0.5 * dsNoise(p * 0.9 - uTime * 0.1)));
        // what lies ahead along the reflected ray is mirrored in the wet sand and calm water
        vec2 ahead = -V.xz / max(length(V.xz), 1e-3);
        vec2 p2 = p + ahead * dist * 0.2 + rip * 6.0;
        vec3 b2 = beach(p2);
        float wob2 = wobble(b2.x);
        vec3 s2 = swash(b2.x, wob2);
        float mirror = clamp(fres * 2.6 + 0.05, 0.0, 0.75) * mix(wet, 1.0, film) * (1.0 - smoothstep(90.0, 260.0, dist));
        vec2 g2 = mirror > 0.001 && b2.y > s2.x - 0.3 ? shine(p2, b2, wob2, wave(b2.x, b2.y, wob2), s2, 0.35, px) * smoothstep(-0.3, 0.6, b2.y - s2.x) : vec2(0.0);

        // --- put it together
        // light that the waves throw on the sand around them
        float near = exp(-max(-d, 0.0) / 7.0) * (0.5 + 0.5 * exp(-s.y * 2.0));
        vec3 light = uAmbient * (0.55 + 0.45 * N.y) + uGlow * near * 0.16;
        vec2 toFire = uFire.xy - p;
        float fd = dot(toFire, toFire);
        vec3 fire = vec3(1.0, 0.42, 0.12) * uFlicker;
        light += fire * uFire.w * 2.4 / (1.0 + fd * 0.16) * exp(-fd / 420.0);
        float grain = 0.8 + 0.4 * dsNoise(p * 9.0) * fine;
        vec3 sand = mix(vec3(0.5, 0.43, 0.37), vec3(0.15, 0.14, 0.145), wet) * grain * light;
        // pebbles and shells, thickest along the wrack line
        float shell = 0.0;
        if (closeK > 0.0) {
          sand *= 1.0 + ribK * (0.9 * rib * rib - 0.35);
          vec2 q = p * 3.4;
          vec2 qi = floor(q);
          float qh = dsHash12(qi + 5.0);
          float line = (d + 7.6 + 0.5 * sin(b.x * 0.35) + 0.3 * sin(b.x * 0.93)) / 0.9;
          line = exp(-line * line);
          if (qh > 0.955 - 0.5 * line) {
            float an = qh * 91.0;
            vec2 qd = mat2(cos(an), sin(an), -sin(an), cos(an)) * (fract(q) - 0.3 - 0.4 * vec2(dsHash12(qi + 2.0), dsHash12(qi + 9.0)));
            float size = 0.05 + 0.13 * dsHash12(qi + 13.0);
            float r = length(qd * vec2(1.0, 1.5)) / size;
            float stone = (1.0 - smoothstep(0.85, 1.0 + px * 3.4 / size, r)) * closeK;
            float shadeR = 1.0 - smoothstep(0.9, 1.7, r);
            sand *= 1.0 - 0.45 * shadeR * closeK;
            vec3 kind = mix(vec3(0.1, 0.1, 0.13), vec3(0.75, 0.62, 0.58), step(0.62, dsHash12(qi + 31.0)));
            sand = mix(sand, kind * light * (0.55 + 0.75 * sqrt(max(1.0 - r * r, 0.0))), stone);
            shell = stone;
          }
        }
        vec3 col = mix(sand, sky, (wet * 0.85 + 0.02) * clamp(fres * 1.1, 0.0, 1.0) * (1.0 - 0.7 * shell));

        vec3 body = uAmbient * vec3(0.02, 0.05, 0.08) + uGlow * (0.02 + 0.05 * clamp(w.x, 0.0, 1.0));
        vec3 thinSand = sand * 0.7;
        vec3 water = mix(mix(thinSand, body, deep), sky, clamp(fres, 0.0, 1.0));
        col = mix(col, water, film);
        // moon or afterglow on the ripples
        float sd = max(dot(R, uSunDir), 0.0);
        col += uSunColor * uGlint * (pow(sd, 420.0) * 3.0 + pow(sd, 60.0) * 0.1) * mix(wet * 0.4, 1.0, film);

        // the camp fire doubled in the wet sand
        vec2 fv = uFire.xy - cameraPosition.xz;
        float fl = max(length(fv), 1e-3);
        float along = dot(p - cameraPosition.xz, fv / fl);
        float across = dot(p - cameraPosition.xz, vec2(-fv.y, fv.x) / fl);
        float streak = exp(-across * across * 2.2) * smoothstep(fl * 0.35, fl * 0.9, along) * (1.0 - smoothstep(fl * 0.93, fl, along));
        col += fire * uFire.w * streak * wet * 0.5;

        col += (uGlow * g2.x + uCore * g2.y * 0.5) * mirror;
        // light from inside the wave: the thin face in front of a glowing crest
        float face = smoothstep(14.0, 19.5, w.z) * smoothstep(4.0, 12.0, d) * (1.0 - smoothstep(26.0, 44.0, d));
        col += uGlow * face * 0.12;

        // sparks left on the sand as the water drains away, and in the water offshore
        vec2 cell = floor(p * 5.0);
        vec2 cf = fract(p * 5.0) - 0.25 - 0.5 * vec2(dsHash12(cell + 1.3), dsHash12(cell + 8.1));
        float ch = dsHash12(cell + floor(uTime / ${PERIOD}.0 + wob) * 3.0);
        float dotty = (1.0 - smoothstep(0.0, 0.16, length(cf))) * step(0.9, ch) * (0.5 + 0.5 * sin(uTime * (1.0 + 3.0 * ch) + ch * 300.0));
        dotty *= 1.0 - smoothstep(0.06, 0.22, px);
        float left = (1.0 - film) * smoothstep(-s.z * 1.02 - 0.3, -s.z * 0.6, d) * (1.0 - 0.8 * s.y) * step(0.3, s.y);
        col += uGlow * dotty * (left * 3.0 + film * deep * 0.5);

        // a trail of footprints, still glowing, that leads to the fire
        vec2 st = vec2(b.x, d + 4.6 + sin(b.x * 0.16) * 0.6 + b.x * 0.1);
        float n = floor(st.x / 0.72);
        float odd = mod(n, 2.0) * 2.0 - 1.0;
        vec2 fp = vec2(fract(st.x / 0.72) * 0.72 - 0.36, st.y - odd * 0.13);
        float foot = 1.0 - smoothstep(0.55, 1.0, length(vec2(fp.x / 0.15, fp.y / (0.06 + 0.018 * sin(fp.x * 14.0 + 1.0)))));
        foot *= step(3.0, st.x) * step(st.x, 41.0) * (1.0 - film) * (1.0 - smoothstep(0.05, 0.16, px));
        col = mix(col, col * 0.6, foot * 0.6);
        col += uGlow * foot * (0.3 + 0.8 * smoothstep(0.5, 0.9, dsNoise(p * 22.0)));

        col += uGlow * g.x * 1.25 + uCore * g.y * 0.75;
        col = atmoFog(max(col, 0.0), vViewPos);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The camp: a small lit tent, a ring of stones and a driftwood fire.

function campGeometry(rng, P) {
  const parts = [];
  const add = (g, fn) => {
    const out = g.index ? g.toNonIndexed() : g;
    out.deleteAttribute('uv');
    out.computeVertexNormals();
    parts.push(paint(out, fn));
  };
  const amb = lin(P.ambient[0], P.ambient[1]);
  // tent: an A-frame with sagging sides, lit from inside; the fire stands at the origin
  const L = 2.5;
  const n = 24;
  const pos = [];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  const at = (u, k, sd) => {
    // u along the tent, k from ground (0) to ridge (1)
    const sag = Math.sin(k * Math.PI) * 0.09 * (0.6 + 0.4 * Math.sin(u * Math.PI));
    return [(u - 0.5) * L, k * (1.45 - 0.12 * Math.sin(u * Math.PI)), sd * ((1 - k) * 1.05 - sag)];
  };
  for (const sd of [-1, 1]) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) quad(at(i / n, j / n, sd), at((i + 1) / n, j / n, sd), at((i + 1) / n, (j + 1) / n, sd), at(i / n, (j + 1) / n, sd));
    }
  }
  for (const u of [0, 1]) {
    // end walls; the front one has its flap folded open
    for (let j = 0; j < n; j++) {
      const [a, b, c, d] = [at(u, j / n, -1), at(u, j / n, 1), at(u, (j + 1) / n, 1), at(u, (j + 1) / n, -1)];
      const mix = (p, q, k) => p.map((v, i) => lerp(v, q[i], k));
      for (let i = 0; i < 16; i++) quad(mix(a, b, i / 16), mix(a, b, (i + 1) / 16), mix(d, c, (i + 1) / 16), mix(d, c, i / 16));
    }
  }
  const tent = new THREE.BufferGeometry();
  tent.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  tent.computeVertexNormals();
  const turn = 1.02; // its open end looks back along the beach
  tent.rotateY(-turn).translate(4.4, 0, 1.6);
  const cloth = lin('#ff9a3c', 1);
  add(tent, (x, y, z, nx, ny, nz) => {
    const k = clamp(y / 1.45, 0, 1);
    const end = Math.abs(nx * Math.cos(turn) + nz * Math.sin(turn)) > 0.9;
    const u = (x - 4.4) * Math.cos(turn) + (z - 1.6) * Math.sin(turn); // along the ridge
    const v = Math.abs(-(x - 4.4) * Math.sin(turn) + (z - 1.6) * Math.cos(turn)); // out from it
    let lamp = 1.1 * Math.exp(-Math.pow((k - 0.2) / 0.34, 2)) + 0.14;
    if (end) lamp *= v < 0.5 * (1 - k) ? 2.1 : 0.55; // the doorway, with its flaps drawn back
    else if (Math.abs(Math.abs(u) - 0.45) < 0.06) lamp *= 0.45; // poles under the cloth
    return cloth.map((c, i) => c * (lamp + amb[i] * 0.5));
  });
  // stones and logs, lit by the flames
  for (let i = 0; i < 10; i++) {
    const q = (i / 10) * Math.PI * 2;
    const g = new THREE.IcosahedronGeometry(rng.range(0.13, 0.19), 1).scale(1.2, 0.8, 1).translate(Math.cos(q) * 0.62, 0.05, Math.sin(q) * 0.62);
    add(g, (x, y, z) => {
      const r = Math.hypot(x, z);
      return [0.75, 0.3, 0.1].map((c, k) => c * smoothstep(0.75, 0.45, r) * 0.9 + amb[k] * 0.1);
    });
  }
  for (let i = 0; i < 5; i++) {
    const g = new THREE.CylinderGeometry(0.045, 0.06, 1.0, 6).rotateZ(1.05).translate(0.24, 0.24, 0).rotateY((i / 5) * Math.PI * 2 + 0.3);
    add(g, (x, y, z) => [1.0, 0.3, 0.07].map((c) => c * 1.3 * smoothstep(0.5, 0.05, Math.hypot(x, z)) + 0.01));
  }
  // a driftwood log to sit on
  add(new THREE.CylinderGeometry(0.17, 0.22, 2.3, 9).rotateZ(Math.PI / 2).rotateY(1.9).translate(-1.7, 0.18, -0.9), (x, y, z, nx, ny, nz) => {
    const f = Math.max(0, (-x * nx - z * nz) / Math.max(Math.hypot(x, z), 0.1));
    return [0.8, 0.36, 0.14].map((c, k) => c * f * 0.55 + amb[k] * 0.22 * (0.5 + 0.5 * ny));
  });
  const out = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return out;
}

function flames() {
  const material = new THREE.ShaderMaterial({
    name: 'CampFire',
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vQ;
      void main() {
        vQ = position.xy;
        vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mv.xy += position.xy * 2.3 + vec2(0.0, 2.25);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      varying vec2 vQ;
      void main() {
        vec2 q = vec2(vQ.x * 1.5, (vQ.y + 0.94) * 1.5);
        float n = dsNoise(vec2(q.x * 3.2, q.y * 2.4 - uTime * 3.4)) * 0.65 + dsNoise(vec2(q.x * 7.0, q.y * 5.0 - uTime * 5.6)) * 0.35;
        float h = max(q.y, 0.0);
        float body = 0.34 * smoothstep(0.0, 0.18, h) * max(1.0 - h / (0.75 + 0.75 * n), 0.0);
        float a = smoothstep(0.0, 0.16, body - abs(q.x + (n - 0.5) * 0.4 * h));
        vec3 c = mix(vec3(1.0, 0.2, 0.03), vec3(1.0, 0.68, 0.22), a * (1.0 - h * 0.5));
        float halo = exp(-dot(q - vec2(0.0, 0.5), q - vec2(0.0, 0.5)) * 2.6) * 0.2;
        float edge = 1.0 - smoothstep(0.7, 1.0, length(vQ));
        // sparks riding up on the smoke
        vec2 e = vec2(q.x * 5.0 + sin(q.y * 3.0 + uTime) * 0.6, q.y * 3.0 - uTime * 1.5);
        vec2 id = floor(e);
        float on = step(0.86, dsHash12(id)) * (1.0 - smoothstep(0.0, 0.12, length(fract(e) - 0.2 - 0.6 * vec2(dsHash12(id + 3.0), dsHash12(id + 7.0))))) * (1.0 - smoothstep(0.5, 2.4, h));
        gl_FragColor = vec4((c * a * 3.6 + vec3(1.0, 0.4, 0.1) * (halo + on * 1.6)) * edge, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'glowing-tide',
  title: 'Glowing Tide',
  subtitle: 'Waves that light up blue as they break',
  swatch: ['#35b6ff', '#0a1440'],
  seed: 9,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign();
    const ox = rng.range(0, 500);
    const shape = {
      side,
      bay: rng.range(0.00095, 0.00125),
      shift: rng.range(0, 200),
      look: side * 25 * DEG, // the view turns from the beach towards the sea
    };
    const lookDeg = shape.look / DEG;
    const sunDir = sunDirection(lookDeg + side * rng.range(6, 24), P.lightEl);
    const right = heading(lookDeg + 90);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.band,
      sunDir,
      sunColor: P.light,
      glow: [P.moon ? 0.1 : 0.4, P.moon ? 14 : 5, 0, 1],
      horizonGlow: P.horizonGlow,
      stars: P.stars,
      milkyWay: P.milkyWay,
      // the Milky Way climbs out of the sea and leans over the beach
      milkyAxis: new THREE.Vector3(right.x, rng.range(0.3, 0.5), right.z),
      moon: P.moon ? { dir: sunDir, color: ['#fff2dc', 1.6], sizeDeg: 1.1 } : undefined,
      fog: { density: 0.00042, falloff: 0.012, base: 0, noise: [0.4, 0.004, 0.6, 0.3] },
      clouds: { cover: P.clouds, scale: rng.range(0.9, 1.4), lit: [P.light[0], 0.5], shade: P.zenith, opacity: 0.75, height: 0.16, wind: [0.003, 0.001] },
    });

    // ---------------------------------------------------------------- dunes, headland and sea stacks
    const tip = placeAt(shape, HEAD, 0);
    const stacks = [
      [rng.range(170, 215), rng.range(62, 84), rng.range(8, 11), rng.range(20, 29)],
      [rng.range(225, 265), rng.range(100, 128), rng.range(6, 8), rng.range(11, 17)],
      [rng.range(105, 135), rng.range(70, 90), rng.range(4, 5.5), rng.range(5, 8)],
    ].map(([a, out, r, h]) => [(shape.bay * a * a + out) * side, -a, r, h]);
    const height = (x, z) => {
      const [a, d] = beachAt(shape, x, z);
      const inland = -d;
      let h = -6;
      if (inland > 15 && a < HEAD + 60) {
        const dune = smoothstep(16, 34, inland + noise.noise(x / 14 + ox, z / 14) * 5);
        h = inland * 0.05 - 0.5 + dune * (2.6 + 2.4 * (fbm2(noise, x / 22 + ox, z / 22, 3) * 0.5 + 0.5));
        h += smoothstep(45, 260, inland) * (26 + 26 * fbm2(noise, x / 90 + ox, z / 90, 4));
      }
      // the headland: a blunt cape that runs out to sea in broken steps
      const u = (x - tip[0]) * side;
      const v = -(z - tip[1]) - 34;
      const along = Math.max(0, -u);
      const r = Math.hypot(Math.max(u, 0) / 92, v / (40 + along * 0.4)) + fbm2(noise, x / 44 + ox, z / 44, 4) * 0.3;
      let cape = 0;
      for (let i = 0; i < 5; i++) cape += (1 - smoothstep(0.99 - i * 0.075, 1.07 - i * 0.075, r + noise.noise(x / 15 + i * 9, z / 15) * 0.07)) * 0.2;
      h = Math.max(h, cape * (40 + along * 0.1 + fbm2(noise, x / 50, z / 50 + ox, 3) * 14) - 7 * smoothstep(0.95, 1.4, r));
      for (const [sx, sz, sr, sh] of stacks) {
        const q = Math.hypot(x - sx, z - sz) / sr + fbm2(noise, x / 9 + sx, z / 9, 3) * 0.35;
        const crown = 0.88 + 0.2 * noise.noise(x / 12 + sx, z / 12) + (0.12 * (x - sx)) / sr;
        const beds = 0.55 * (1 - smoothstep(0.52, 0.68, q)) + 0.27 * (1 - smoothstep(0.74, 0.86, q)) + 0.18 * (1 - smoothstep(0.92, 1.08, q));
        h = Math.max(h, sh * beds * crown - 7 * smoothstep(0.9, 1.7, q));
      }
      return h;
    };
    const rock = lin('#6a6470');
    const dark = lin('#34323e');
    const grass = lin('#5a6a52');
    const pale = lin('#8a7c6c');
    const lightDir = sunDirection(lookDeg + side * 50, 24);
    const mid = [tip[0] * 0.5, tip[1] * 0.5 - 30];
    const land = buildTerrain({
      atmo,
      size: 780,
      segments: 320,
      center: mid,
      height,
      albedo: (x, z, h, nx, ny) => {
        const k = noise.noise(x / 12 + ox, z / 12) * 0.5 + 0.5;
        let c = mix3(dark, rock, 0.4 + 0.6 * k);
        c = mix3(c, mix3(pale, grass, smoothstep(2.5, 5.5, h + k * 2)), smoothstep(0.7, 0.88, ny));
        return mix3(c.map((q) => q * 0.35), c, smoothstep(0.3, 3.0, h + k));
      },
      sunDir: lightDir,
      sun: lin(P.rim[0], P.rim[1]),
      sky: lin(P.ambient[0], P.ambient[1] * 0.7),
      ground: lin(P.ambient[0], P.ambient[1] * 0.2),
      shadowSoftness: 6,
      aoStrength: 0.05,
      aoRadius: 3,
      erode: { passes: 8, talus: 3.8 },
    });
    addRockDetail(land.mesh.material);
    {
      // the surf lights the foot of the rocks from below
      const base = land.mesh.material.onBeforeCompile;
      const uSurf = { value: new THREE.Color(...lin(P.glow[0], P.glow[1])) };
      land.mesh.material.onBeforeCompile = (shader) => {
        base(shader);
        shader.uniforms.uSurf = uSurf;
        shader.fragmentShader = shader.fragmentShader
          .replace('varying vec3 vRock;', 'varying vec3 vRock;\nuniform vec3 uSurf;')
          .replace('gl_FragColor.rgb = atmoFog(', 'gl_FragColor.rgb += uSurf * exp(-max(vRock.y, 0.0) / 3.2) * 0.075 * smoothstep(60.0, 110.0, -vRock.z);\ngl_FragColor.rgb = atmoFog(');
      };
      land.mesh.material.customProgramCacheKey = () => 'dreamscapes-glowing-tide-land';
    }
    scene.add(land.mesh);

    const leaf = lin(P.ambient[0], P.ambient[1]);
    const trees = scatterTrees({
      atmo,
      geometry: firGeometry({ rng, leafDark: lin('#0d1614'), leafLight: lin('#24342f'), trunk: lin('#14100e'), tiers: 9, boughs: 8, light: { sunDir: lightDir, sun: lin(P.rim[0], P.rim[1]), sky: leaf, ground: leaf.map((k) => k * 0.3) } }),
      count: 150,
      rng,
      area: [mid[0] - 380, mid[0] + 380, mid[1] - 380, mid[1] + 380],
      heightAt: land.heightAt,
      accept: (x, z) => {
        const [a, d] = beachAt(shape, x, z);
        const h = land.heightAt(x, z);
        return a > 60 && h > 12 && (d < -34 || h > 24) && land.normalAt(x, z)[1] > 0.6 && noise.noise(x / 40, z / 40) > -0.35;
      },
      minScale: 8,
      maxScale: 17,
    });
    scene.add(trees);

    // a small height map so the sea knows where the rocks stand
    const N = 192;
    shape.map = new THREE.Vector3(mid[0], mid[1], 620);
    const data = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const h = land.heightAt(mid[0] + (i / (N - 1) - 0.5) * 620, mid[1] + (j / (N - 1) - 0.5) * 620);
        data[j * N + i] = Math.round(255 * clamp((h + 8) / 16, 0, 1));
      }
    }
    shape.shoreMap = new THREE.DataTexture(data, N, N, THREE.RedFormat);
    shape.shoreMap.minFilter = shape.shoreMap.magFilter = THREE.LinearFilter;
    shape.shoreMap.needsUpdate = true;

    // ---------------------------------------------------------------- the camp
    const [fx, fz] = placeAt(shape, 43, -11.5);
    const fy = 11.5 * 0.05;
    shape.fire = new THREE.Vector4(fx, fz, 0, 1);
    const camp = new THREE.Mesh(campGeometry(rng, P), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo));
    camp.position.set(fx, fy, fz);
    camp.scale.x = side; // the tent stands seaward of the fire, where the view reaches it
    scene.add(camp);
    const flame = flames();
    flame.position.set(fx, fy, fz);
    scene.add(flame);

    // ---------------------------------------------------------------- sand and sea
    const shore = shoreMesh(atmo, P, shape);
    scene.add(shore);
    addUpdater((t, cam) => {
      const u = shore.material.uniforms;
      u.uEye.value.set(cam.position.x, cam.position.z);
      u.uFlicker.value = 0.85 + 0.1 * Math.sin(t * 9.1) + 0.08 * Math.sin(t * 13.7 + 1) + 0.05 * Math.sin(t * 23.3);
      flame.material.uniforms.uTime.value = t;
    });

    return {
      post: { exposure: P.exposure, bloom: [0.36, 0.6, 0.8], vignette: 0.4, grade: P.grade },
      cameraAt(t, pos, target) {
        const a = Math.sin(t * 0.016) * 3;
        const [x, z] = placeAt(shape, a, -4.2 + Math.sin(t * 0.011) * 0.8);
        pos.set(x, 2.5 + Math.sin(t * 0.24) * 0.05, z);
        const tall = smoothstep(1.3, 0.6, camera.aspect);
        const aim = heading(lookDeg - side * tall * 20 + Math.sin(t * 0.012) * 2.5);
        target.set(x + aim.x * 100, pos.y + 4 + tall * 5, z + aim.z * 100);
      },
    };
  },
};
