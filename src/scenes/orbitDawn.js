import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { DEG } from '../util.js';

// Dawn seen from low orbit. The planet below is still in the night: city lights cling to the
// coasts, storms flicker inside the clouds and an aurora hangs over the pole, while ahead the
// sun climbs through the thin shell of air on the edge of the world. It is all one shader: a ray
// meets the planet, its clouds and its air, and the air's colours come from how sunlight really
// scatters on the way through. Lengths in the shader are in planet radii.

const PALETTES = [
  {
    // a blue world much like ours
    ray: [0.05, 0.115, 0.28], sun: '#fff4e6', sea: '#0a2c4c', land: '#3c4a2c', dry: '#8a6c44', city: '#ffb45c', city2: '#fff0d4',
    moon: '#8ca8e0', glow: '#7cff9c', auroraA: '#3cff9a', auroraB: '#a24cff', storm: '#b8ccff',
    swatch: ['#5aa8ff', '#050814'], grade: { contrast: 1.06, saturation: 1.1, lift: '#02040a' },
  },
  {
    // a rose-aired world with teal lamps: its sunrise is blue
    ray: [0.24, 0.115, 0.13], sun: '#fff0ea', sea: '#1c1c40', land: '#5a3a44', dry: '#9a6a5c', city: '#5cf0e0', city2: '#e4fffa',
    moon: '#c89ad8', glow: '#ffa45c', auroraA: '#ff6ab0', auroraB: '#6c6aff', storm: '#ffd4e8',
    swatch: ['#ff8ab0', '#0c0614'], grade: { contrast: 1.06, saturation: 1.05, lift: '#06030a' },
  },
  {
    // a green-gold sky over dark seas
    ray: [0.075, 0.16, 0.2], sun: '#fff8e0', sea: '#0c3436', land: '#4a4a24', dry: '#8c7a48', city: '#ff8c5c', city2: '#ffe8cc',
    moon: '#8cd0c4', glow: '#5cc8ff', auroraA: '#5cd0ff', auroraB: '#4c5cff', storm: '#d0fff0',
    swatch: ['#4ce0b4', '#04100e'], grade: { contrast: 1.06, saturation: 1.06, lift: '#020806' },
  },
];

const SCALE = 1000; // world units per planet radius

const FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSun;
  uniform vec3 uMoonDir;
  uniform mat3 uSpin;     // turns a point on the planet into its map position as we fly along
  uniform mat3 uSkySpin;
  uniform vec3 uBetaR;
  uniform vec3 uSunC;
  uniform vec3 uSea;
  uniform vec3 uLand;
  uniform vec3 uDry;
  uniform vec3 uCity;
  uniform vec3 uCity2;
  uniform vec3 uMoonC;
  uniform vec3 uGlowC;
  uniform vec3 uAurA;
  uniform vec3 uAurB;
  uniform vec3 uStormC;
  uniform vec3 uPole;
  uniform float uOval;    // how far the aurora's ring lies from the pole, in radians
  uniform float uAurora;
  uniform float uSeed;
  uniform float uSeaLevel;
  uniform float uCloudy;
  uniform float uPix;
  varying vec3 vDir;

  const float HR = 0.0042;   // how quickly the air thins with height (a little thicker than Earth's)
  const float HM = 0.0014;   // the same for haze
  const float TOP = 1.034;
  const float DECK = 1.0022; // height of the clouds

  float fbmN(vec3 p, int octaves) {
    float v = 0.0;
    float a = 0.5;
    float n = 0.0;
    for (int i = 0; i < 9; i++) {
      if (i >= octaves) break;
      v += a * dsNoise3(p);
      n += a;
      p = p * 2.07 + vec3(1.7, 9.2, 5.3);
      a *= 0.52;
    }
    return v / n;
  }

  // Air between a point (height h, sun at cosine mu from overhead) and the sun, in units of the
  // air straight above sea level. Schueler's fit to the Chapman function.
  float airmass(float h, float mu, float H) {
    float x = (1.0 + h) / H;
    float c = sqrt(x * 1.5708);
    float d = exp(-h / H);
    if (mu >= 0.0) return d * c / ((c - 1.0) * mu + 1.0);
    float x0 = sqrt(max(1.0 - mu * mu, 0.0)) * x;           // lowest point of the path
    float low = min(x0 * H - 1.0, 0.06);
    float dl = exp(min(-low / H, 60.0));
    return min(2.0 * sqrt(x0 * 1.5708) * dl - d * c / (1.0 - (c - 1.0) * mu), 1e4);
  }
  vec3 sunlight(vec3 p) {
    float r = length(p);
    float mu = dot(p, uSun) / r;
    float h = max(r - 1.0, 0.0);
    vec3 od = uBetaR * airmass(h, mu, HR) + vec3(0.035) * airmass(h, mu, HM);
    return exp(-min(od, vec3(60.0)));
  }

  float clouds(vec3 m, int octaves) {
    vec3 q = m * 12.0 + uSeed;
    vec3 w = vec3(dsNoise3(q * 0.9 + 3.1), dsNoise3(q * 0.9 + 17.4), dsNoise3(q * 0.9 + 31.9)) - 0.5;
    float n = fbmN(q * 1.35 + w * 0.95, octaves);
    float big = dsNoise3(q * 0.55 - 7.0);
    return n + (big - 0.5) * 0.35;
  }

  vec3 starLayer(vec3 rd, float scale, float threshold, float gain) {
    vec3 p = rd * scale;
    vec3 id = floor(p);
    float h = dsHash13(id);
    if (h < threshold) return vec3(0.0);
    vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
    float b = (h - threshold) / (1.0 - threshold);
    float r = uPix * (0.5 + 0.55 * b * b);
    vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.82, 0.62), dsHash13(id + 7.7));
    return tint * exp(-dot(d, d) / (r * r)) * gain * (0.1 + 4.0 * b * b * b * b);
  }

  // A sprinkle of tiny lamps, one in most cells of a fine grid. Where a pixel covers many cells the
  // points melt into their average, so distant towns glow instead of flickering.
  float lamp(vec3 m, float f, float foot) {
    vec3 g = m * f;
    vec3 o = dsHash33(floor(g) + 3.0);
    vec3 d = fract(g) - 0.12 - 0.76 * o.zxy;
    float point = exp(-dot(d, d) * 42.0) * (0.4 + 5.0 * o.x * o.x * o.y);
    return mix(point, 0.12, smoothstep(0.25, 0.9, foot * f));
  }

  // Town and city lights around the point m on the map; near is 1 close by and 0 far away.
  vec3 cities(vec3 m, float land, float coast, float foot) {
    float settled = smoothstep(0.46, 0.7, fbmN(m * 17.0 + 40.0, 4) + coast * 0.2);
    if (settled <= 0.0 || land <= 0.0) return vec3(0.0);
    vec3 sum = vec3(0.0);
    // big cities: one in some cells of a coarse grid, with a ragged edge and a bright middle
    vec3 g = m * 80.0;
    vec3 id = floor(g);
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) for (int k = -1; k <= 1; k++) {
      vec3 c = id + vec3(float(i), float(j), float(k));
      vec3 o = dsHash33(c + uSeed);
      if (o.x < 0.6) continue;
      vec3 d = (c + 0.2 + 0.6 * o - g);
      float size = 0.16 + 0.34 * o.y * o.y;
      float q = dot(d, d) / (size * size);
      if (q < 9.0) sum += mix(uCity, uCity2, o.z * 0.5) * (exp(-q * 1.6) * 1.5 + exp(-q * 9.0) * 4.0);
    }
    float grain = lamp(m, 2600.0, foot) + lamp(m + 0.37, 1300.0, foot) * 0.7;
    sum *= 0.07 + 5.2 * grain;
    // roads between them: thin lines where a noise field crosses its middle value
    float r1 = abs(dsNoise3(m * 120.0 + 3.0) - 0.5);
    float r2 = abs(dsNoise3(m * 260.0 + 8.0) - 0.5);
    float wide = foot * 120.0 * 0.9;
    float road = (1.0 - smoothstep(0.0, 0.007 + wide, r1)) * 0.16 / (1.0 + wide * 30.0) + (1.0 - smoothstep(0.0, 0.009 + wide * 2.0, r2)) * 0.1 / (1.0 + wide * 50.0);
    sum += uCity * road * (0.35 + 3.0 * grain);
    // villages: single points of light
    vec3 v = m * 620.0;
    vec3 vi = floor(v);
    vec3 vo = dsHash33(vi + 5.0);
    vec3 vd = fract(v) - 0.25 - 0.5 * vo;
    float vr = 0.09 + foot * 620.0 * 0.6;
    if (vo.x > 0.4) sum += uCity * exp(-dot(vd, vd) / (vr * vr)) * (0.3 + 1.6 * vo.y * vo.y) * min(0.0081 / (vr * vr) * 2.0, 1.0);
    return sum * settled * land;
  }

  void main() {
    vec3 rd = normalize(vDir);
    vec3 ro = cameraPosition / ${SCALE.toFixed(1)};

    float b = dot(ro, rd);
    float rr = dot(ro, ro);
    float miss2 = max(rr - b * b, 0.0);          // closest approach to the centre, squared
    float discP = 1.0 - miss2;
    bool hit = discP > 0.0 && b < 0.0;
    float tSurf = hit ? -b - sqrt(discP) : 1e5;
    vec3 col = vec3(0.0);

    if (hit) {
      vec3 p = ro + rd * tSurf;
      vec3 n = normalize(p);
      vec3 m = uSpin * n;
      float facing = max(-dot(rd, n), 0.03);
      float foot = tSurf * uPix / facing;                      // how much ground one pixel covers
      int oct = foot > 0.006 ? 4 : foot > 0.0015 ? 6 : 8;

      // --- the ground
      vec3 cw = vec3(dsNoise3(m * 6.0 + uSeed), dsNoise3(m * 6.0 + 11.0), dsNoise3(m * 6.0 + 23.0)) - 0.5;
      float hgt = fbmN(m * 8.0 + cw * 1.6 + uSeed * 1.7, oct) - uSeaLevel;
      float land = smoothstep(-0.003, 0.004, hgt);
      float coast = land * (1.0 - smoothstep(0.0, 0.07, hgt));
      vec3 ground = vec3(0.0);
      if (land > 0.0) {
      float veg = dsFbm3(m * 14.0 + 2.0);
      ground = mix(uLand, uDry, smoothstep(0.35, 0.7, veg + hgt * 1.5)) * (0.7 + 0.6 * dsNoise3(m * 120.0));
      // hills and river valleys catch the light; shallow water pales towards the shore
      vec3 hq = m * 170.0 + cw * 3.0;
      float hill = 0.5;
      float slope = 0.0;
      if (foot < 0.02) {
        hill = dsNoise3(hq);
        slope = (hill - dsNoise3(hq + uSpin * uMoonDir * 0.3)) * 0.55 * (1.0 - smoothstep(0.002, 0.012, foot));
        hill = hill * 0.6 + 0.4 * dsNoise3(hq * 2.9);
      }
      ground *= (clamp(0.55 + 0.6 * hill + slope * 3.0, 0.2, 1.8) + 0.3 * coast) * (0.45 + 1.1 * smoothstep(0.3, 0.7, 1.0 - veg));
      }
      float shoal = smoothstep(-0.03, 0.0, hgt);
      vec3 alb = mix(uSea * (0.6 + 0.7 * smoothstep(-0.12, 0.0, hgt) + 1.6 * shoal * shoal), ground, land);

      vec3 sl = sunlight(p) * uSunC;
      float mu = dot(n, uSun);
      vec3 light = sl * max(mu, 0.0) * 9.0 + uMoonC * (0.33 * max(dot(n, uMoonDir), 0.0) + 0.016);
      // the dawn sky lights the ground a little before the sun does
      light += mix(uBetaR * 3.0, vec3(1.0, 0.45, 0.2), 0.35) * smoothstep(-0.2, 0.05, mu) * 0.12;
      col = alb * light;
      // moon and sun glitter on the sea
      vec3 hm = normalize(uMoonDir - rd);
      float chop = 0.75 + 0.5 * dsNoise3(m * 420.0);
      col += uMoonC * pow(max(dot(n, hm), 0.0), 260.0) * 0.22 * (1.0 - land) * chop;
      vec3 hs = normalize(uSun - rd);
      col += sl * pow(max(dot(n, hs), 0.0), 340.0) * 5.0 * (1.0 - land) * chop;

      float night = 1.0 - smoothstep(-0.09, 0.02, mu);
      vec3 lamps = night > 0.0 ? cities(m, land, coast, foot) * night : vec3(0.0);

      // --- the clouds, a thin deck just above
      float discC = DECK * DECK - miss2;
      float tC = -b - sqrt(max(discC, 0.0));
      vec3 pc = ro + rd * tC;
      vec3 nc = normalize(pc);
      vec3 mc = uSpin * nc;
      float c0 = clouds(mc, oct);
      float lo = 0.6 - uCloudy * 0.18;
      float dens = smoothstep(lo, lo + 0.13, c0);
      float thick = smoothstep(lo + 0.05, lo + 0.34, c0);
      // relief: compare with the cloud a little further towards the light
      vec3 lm = uSpin * normalize(nc + (uMoonDir - nc * dot(uMoonDir, nc)) * 0.007);
      vec3 ls = uSpin * normalize(nc + (uSun - nc * dot(uSun, nc)) * 0.005);
      float body = smoothstep(lo + 0.02, lo + 0.3, c0);
      // (only where there is cloud, and for the sun only where it has risen)
      float muC = dot(nc, uSun);
      float reliefM = dens > 0.0 ? clamp(0.12 + body * 0.75 + (c0 - clouds(lm, 5)) * 2.6, 0.0, 1.0) : 0.0;
      float reliefS = dens > 0.0 && muC > -0.06 ? clamp(0.2 + body * 0.5 + (c0 - clouds(ls, 5)) * 4.0, 0.0, 1.0) : 0.0;
      vec3 slc = sunlight(pc) * uSunC;
      vec3 cl = slc * (max(muC, 0.0) * 6.0 + 1.6 * smoothstep(-0.06, 0.04, muC)) * (0.2 + 1.3 * reliefS);
      cl += uMoonC * (0.018 + 0.78 * max(dot(nc, uMoonDir), 0.0) * (0.15 + 1.35 * reliefM * reliefM));
      cl += mix(uBetaR * 3.0, vec3(1.0, 0.45, 0.2), 0.35) * smoothstep(-0.22, 0.03, muC) * 0.12;
      // lamps glow through thin cloud and lift the underside of thicker cloud
      col += lamps * (1.0 - 0.9 * dens);
      cl += lamps * 0.1;
      // storms: a few cells of deep cloud light up from inside, each on its own clock
      vec3 sg = mc * 34.0;
      vec3 si = floor(sg);
      vec3 so = dsHash33(si + 2.0 + uSeed);
      if (so.x > 0.72) {
        vec3 sd = fract(sg) - 0.3 - 0.4 * so.yzx;
        float beat = uTime * (0.22 + 0.2 * so.y) + so.z * 17.0;
        float burst = step(0.45, dsHash12(vec2(floor(beat), so.z * 91.0)));
        float ph = fract(beat);
        float fl = burst * exp(-ph * 9.0) * (0.55 + 0.45 * sin(ph * 95.0));
        cl += uStormC * fl * exp(-dot(sd, sd) * 26.0) * 2.4 * thick * night;
      }
      col = mix(col, cl, dens * (0.72 + 0.26 * thick));
    } else {
      vec3 sd = uSkySpin * rd;
      float bandL = dot(sd, normalize(vec3(0.5, 0.62, 0.6)));
      float band = exp(-bandL * bandL * 11.0);
      col = starLayer(sd, 60.0, 0.978, 1.0) + starLayer(sd, 150.0, 0.988 - band * 0.015, 0.45) + starLayer(sd, 330.0, 0.988 - band * 0.06, 0.2);
      float mw = dsFbm3(sd * 4.5 + uSeed);
      float lanes = smoothstep(0.38, 0.62, dsFbm3(sd * 8.0 + 4.0));
      col += mix(vec3(0.2, 0.24, 0.45), vec3(0.8, 0.66, 0.55), smoothstep(0.42, 0.75, mw)) * band * mw * mw * (0.3 + 0.7 * lanes) * 0.34;
    }

    // --- aurora: a wavy curtain standing in a ring around the pole. The ring is a cone from the
    // planet's centre, so the ray meets it at the roots of a quadratic; a few rounds of moving the
    // cone to where the waves are at that spot fold it into curtains.
    if (uAurora > 0.0) {
      float ra = dot(rd, uPole);
      float oa = dot(ro, uPole);
      for (int s = 0; s < 2; s++) {
        float cc = cos(uOval);
        float ts = -1.0;
        float edge = 0.0;
        vec3 e = vec3(0.0);
        vec3 q = vec3(0.0);
        for (int i = 0; i < 5; i++) {
          float k2 = cc * cc;
          float A = ra * ra - k2;
          if (abs(A) < 1e-5) A = 1e-5;
          float B = oa * ra - k2 * b;
          float C = oa * oa - k2 * rr;
          float D = B * B - A * C;
          if (D < 0.0) { ts = -1.0; break; }
          edge = D;
          ts = (-B + (s == 0 ? -1.0 : 1.0) * sqrt(D)) / A;
          if (ts <= 0.0 || ts > 1.5) { ts = -1.0; break; }
          q = ro + rd * ts;
          vec3 qn = normalize(q);
          e = qn - uPole * dot(qn, uPole);
          float wav = (dsNoise3(e * 9.0 + vec3(0.0, uTime * 0.014, 3.0)) - 0.5) * 0.1 + (dsNoise3(e * 38.0 - vec3(uTime * 0.03, 0.0, 0.0)) - 0.5) * 0.02;
          cc = cos(uOval + wav);
        }
        if (ts <= 0.0 || ts > tSurf || oa + ra * ts <= 0.0) continue;
        float f = (length(q) - 1.0135) / 0.034;
        if (f <= 0.0 || f >= 1.0) continue;
        vec3 face = normalize(e + uPole * 1e-4);
        float slant = 1.0 / max(abs(dot(rd, face)), 0.22);
        float ray = 0.25 + 0.75 * smoothstep(0.25, 0.8, dsNoise3(e * 150.0 + vec3(uTime * 0.15, 0.0, 0.0)) * 0.6 + dsNoise3(e * 420.0 - vec3(0.0, uTime * 0.2, 0.0)) * 0.4);
        float tall = 0.45 + 0.55 * dsNoise3(e * 60.0 + 4.0);
        float fade = smoothstep(0.0, 0.05, f) * exp(-f * 3.2 / tall) * (1.0 - f);
        float patchy = smoothstep(0.32, 0.62, dsNoise3(e * 5.0 + uTime * 0.008 + 9.0));
        col += mix(uAurA, uAurB, smoothstep(0.08, 0.55, f)) * ray * fade * patchy * slant * uAurora * smoothstep(0.0, 0.004, edge);
      }
    }

    // --- the air: light scattered towards us along the ray, and what gets through from behind
    float discA = TOP * TOP - miss2;
    if (discA > 0.0 && b < 0.0) {
      float sA = sqrt(discA);
      float t0 = max(-b - sA, 0.0);
      float t1 = hit ? tSurf : -b + sA;
      vec3 od = vec3(0.0);
      vec3 scatR = vec3(0.0);
      vec3 scatM = vec3(0.0);
      const int N = 16;
      float prev = t0;
      for (int i = 0; i < N; i++) {
        // crowd the samples where the air is thickest: at the ground, or halfway along the edge
        float s1 = (float(i) + 1.0) / float(N);
        float sj = (float(i) + 0.5) / float(N);
        float u1 = s1 * 2.0 - 1.0;
        float uj = sj * 2.0 - 1.0;
        float e1 = hit ? 1.0 - (1.0 - s1) * (1.0 - s1) : 0.5 + 0.5 * sign(u1) * u1 * u1;
        float ej = hit ? 1.0 - (1.0 - sj) * (1.0 - sj) : 0.5 + 0.5 * sign(uj) * uj * uj;
        float next = mix(t0, t1, e1);
        vec3 q = ro + rd * mix(t0, t1, ej);
        float h = max(length(q) - 1.0, 0.0);
        float dl = (next - prev) ;
        prev = next;
        float dr = exp(-h / HR) * dl / HR;
        float dm = exp(-h / HM) * dl / HM;
        vec3 step0 = uBetaR * dr + vec3(0.035) * dm;
        vec3 seen = exp(-min(od + step0 * 0.5, vec3(60.0)));
        vec3 s = sunlight(q) * seen;
        scatR += s * dr;
        scatM += s * dm;
        od += step0;
      }
      float cs = dot(rd, uSun);
      float phR = 0.0597 * (1.0 + cs * cs);
      float gg = 0.8;
      float phM = 0.0119 * (1.0 + cs * cs) / pow(max(1.0 + gg * gg - 2.0 * gg * cs, 1e-3), 1.5) * 1.6;
      vec3 through = exp(-min(od, vec3(60.0)));
      col = col * through + (uBetaR * scatR * phR + vec3(0.03) * scatM * phM) * uSunC * 8.5;
      // the faint glowing skin at the top of the air
      if (!hit) {
        float m1 = sqrt(miss2) - 1.0;
        float g1 = (m1 - 0.0168) / 0.0016;
        col += uGlowC * (exp(-g1 * g1) * 0.028 + smoothstep(0.0, 0.0168, m1) * step(m1, 0.0168) * 0.006);
      }
    }

    // --- the sun itself, dimmed and reddened by the air in front of it
    float sd = dot(rd, uSun);
    if (sd > 0.9) {
      float ang = acos(clamp(sd, -1.0, 1.0));
      vec3 thr = vec3(1.0);
      if (hit) thr = vec3(0.0);
      else if (discA > 0.0 && b < 0.0) {
        float low = max(sqrt(miss2) - 1.0, 0.0);
        thr = exp(-uBetaR * exp(-low / HR) * 38.0 - 1.4 * exp(-low / HM));
      }
      col += uSunC * thr * 60.0 * (1.0 - smoothstep(0.0085, 0.0095, ang));
    }
    gl_FragColor = vec4(min(max(col, vec3(0.0)), vec3(60.0)), 1.0);
  }`;

export default {
  id: 'orbit-dawn',
  title: 'Orbit Dawn',
  subtitle: 'Sunrise on the edge of a sleeping world, seen from low orbit',
  swatch: ['#5aa8ff', '#050814'],
  seed: 21,

  build({ scene, atmo, rng, addUpdater }) {
    const P = rng.pick(PALETTES);
    const alt = rng.range(0.052, 0.07);
    const dip = Math.acos(1 / (1 + alt)) / DEG; // how far below level the horizon lies
    const side = rng.sign();
    const sunAz = side * rng.range(5, 13) * DEG;
    const rise = rng.range(1.5, 2.3); // degrees above the horizon
    const roll = -side * rng.range(3, 9) * DEG;

    const sunEl = (-dip + rise) * DEG;
    const sun = new THREE.Vector3(Math.sin(sunAz) * Math.cos(sunEl), Math.sin(sunEl), -Math.cos(sunAz) * Math.cos(sunEl)).normalize();
    // the pole lies beyond the horizon on the far side from the sun
    const poleAz = -side * rng.range(20, 30) * DEG;
    const poleLow = rng.range(40, 48) * DEG;
    const pole = new THREE.Vector3(Math.sin(poleAz) * Math.sin(poleLow), Math.cos(poleLow), -Math.cos(poleAz) * Math.sin(poleLow)).normalize();

    atmo.set({
      zenith: '#000001', horizon: '#000002', ground: '#000001',
      sunDir: sun, sunColor: [P.sun, 1], glow: [0, 90, 0, 0.3], horizonGlow: 0,
      fog: { density: 0 }, clouds: { cover: 0 }, stars: 0,
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;

    const col = (h, k = 1) => ({ value: new THREE.Color(h).multiplyScalar(k) });
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uSun: { value: sun },
      uMoonDir: { value: new THREE.Vector3(-side * 0.55, 0.75, -0.35).normalize() },
      uSpin: { value: new THREE.Matrix3() },
      uSkySpin: { value: new THREE.Matrix3() },
      uBetaR: { value: new THREE.Vector3(...P.ray) },
      uSunC: col(P.sun),
      uSea: col(P.sea),
      uLand: col(P.land),
      uDry: col(P.dry),
      uCity: col(P.city),
      uCity2: col(P.city2),
      uMoonC: col(P.moon),
      uGlowC: col(P.glow),
      uAurA: col(P.auroraA),
      uAurB: col(P.auroraB),
      uStormC: col(P.storm),
      uPole: { value: pole },
      uOval: { value: poleLow - rng.range(0.19, 0.25) },
      uAurora: { value: rng.next() < 0.8 ? rng.range(0.4, 0.65) : 0 },
      uSeed: { value: rng.range(0, 60) },
      uSeaLevel: { value: rng.range(0.47, 0.51) },
      uCloudy: { value: rng.range(0.35, 0.75) },
      uPix: { value: 0.001 },
    };
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.ShaderMaterial({
        name: 'OrbitDawn',
        uniforms,
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: NOISE_GLSL + FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    sky.frustumCulled = false;
    sky.renderOrder = -999;
    sky.onBeforeRender = (renderer, s, camera) => {
      sky.position.setFromMatrixPosition(camera.matrixWorld);
      sky.scale.setScalar(camera.far * 0.45);
      sky.updateMatrixWorld();
    };
    scene.add(sky);

    // We stay put above the pole of our own little world while the planet turns under us, with
    // the ground sliding towards the camera; the stars sink slowly the other way.
    const start = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28)));
    const turn = new THREE.Matrix4();
    addUpdater((t, camera, height) => {
      uniforms.uPix.value = (camera.fov * DEG) / height;
      turn.makeRotationX(-t * 0.0022).premultiply(start);
      uniforms.uSpin.value.setFromMatrix4(turn);
      turn.makeRotationX(-t * 0.0004).premultiply(start);
      uniforms.uSkySpin.value.setFromMatrix4(turn);
      camera.rotateZ(roll + Math.sin(t * 0.013) * 0.015);
      camera.updateMatrixWorld();
    });

    return {
      post: { exposure: 1.0, bloom: [0.26, 0.6, 1.0], vignette: 0.34, grade: P.grade },
      cameraAt(t, p, target) {
        const h = (1 + alt + Math.sin(t * 0.011) * 0.002) * SCALE;
        p.set(0, h, 0);
        const yaw = Math.sin(t * 0.009) * 4 * DEG;
        const pitch = (-dip - 3.5 + Math.sin(t * 0.012 + 1) * 0.8) * DEG;
        target.set(Math.sin(yaw) * Math.cos(pitch) * 1000, h + Math.sin(pitch) * 1000, -Math.cos(yaw) * Math.cos(pitch) * 1000);
      },
    };
  },
};
