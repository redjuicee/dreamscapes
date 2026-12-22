import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep, sunDirection } from '../util.js';

// A slot canyon: two sandstone walls a few metres apart, carved by floods into flutes and hollows,
// with a strip of sky far overhead. Almost no sunlight gets in directly, so what you see is light
// that has bounced from wall to wall, growing redder each time. That is worked out once at load:
// a coarse grid of patches on the walls and floor trades light for a few bounces, and the fine mesh
// picks it up. Where the slot above opens, a shaft of sun falls through dusty air to the sand.
//
// Each wall is a sheet x = f(s, y), where s runs along the canyon (-z) and y up, which keeps every
// "is this point in the open?" test to two table lookups. About four units to the metre.

const PALETTES = [
  // midday: orange walls, violet in the depths
  { name: 'midday', sun: ['#fff0d4', 15], sky: ['#8fb4ff', 2.6], rock: '#dc9664', pale: '#f6d2a6', deep: '#a8563a', sand: '#e0b084', cool: '#5a3f9c', coolK: 0.34, haze: ['#ffd6a4', 1], air: ['#b8603c', 0.22], exposure: 1.6, grade: { contrast: 1.1, saturation: 1.0, lift: '#12061c' } },
  // late in the day: deep red rock and an amber shaft
  { name: 'ember', sun: ['#ffdcaa', 15], sky: ['#c79ad0', 2.2], rock: '#d29870', pale: '#f4cca0', deep: '#9c5838', sand: '#d89a70', cool: '#5c2c86', coolK: 0.32, haze: ['#ffc07c', 1], air: ['#a8462c', 0.2], exposure: 1.6, grade: { contrast: 1.12, saturation: 1.0, lift: '#160610' } },
  // a clear winter morning: rose and lilac walls, a pale shaft
  { name: 'rose', sun: ['#fff4e6', 14], sky: ['#8db2ff', 4.6], rock: '#d8a48e', pale: '#f2d8c8', deep: '#a4666a', sand: '#dcbca8', cool: '#4c5cc0', coolK: 0.42, haze: ['#ffe8d2', 1], air: ['#906080', 0.22], exposure: 1.5, grade: { contrast: 1.1, saturation: 1.0, lift: '#0a0822' } },
];

const S0 = -16; // the stretch of canyon that is built, from just behind the camera to past the bend
const S1 = 128;
const H = 96;
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

// smooth maximum: walls carved this way keep rounded edges
const smax = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};

export default {
  id: 'slot-canyon',
  title: 'Slot Canyon',
  subtitle: 'A shaft of noon sun between sandstone walls',
  swatch: ['#f7a45c', '#5a2348'],
  seed: 3,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const ox = rng.range(0, 500);
    const turn = rng.sign(); // which way the canyon bends out of sight
    const N = (a, b, k = 0) => noise.noise(a + ox + k * 37.7, b - k * 19.3);

    // ------------------------------------------------------------------ sun and shafts
    const sunEl = rng.range(66, 71);
    const sunDir = sunDirection(turn * rng.range(12, 34), sunEl); // it leans in from beyond, so the dust glows
    const lean = { x: sunDir.x / sunDir.y, s: -sunDir.z / sunDir.y };
    const path = (s) => {
      const near = 2.6 * Math.sin(s / 23 + ox) * smoothstep(-10, 30, Math.abs(s - 8));
      const far = Math.max(0, s - 62);
      return near + turn * (0.0125 * far * far) / (1 + 0.0075 * far) + 1.5 * Math.sin(s / 11 + ox * 2) * smoothstep(20, 60, s);
    };
    const shafts = [{ s: rng.range(50, 57), r: rng.range(2.3, 2.9), off: rng.range(-1.4, 1.4) }];
    if (rng.next() < 0.6) shafts.push({ s: shafts[0].s + rng.range(17, 23), r: rng.range(1.3, 1.8), off: rng.range(-2, 2) });
    if (rng.next() < 0.35) shafts.push({ s: shafts[0].s - rng.range(15, 19), r: rng.range(0.7, 1.0), off: rng.range(-3, 3) });
    for (const b of shafts) b.x = path(b.s) + b.off;

    // ------------------------------------------------------------------ the walls
    const halfWidth = (y) => (y < 14 ? lerp(7.4, 6.4, y / 14) : y < 46 ? lerp(6.4, 4.6, (y - 14) / 32) : lerp(4.6, 1.5, smoothstep(46, 88, y)));
    // flutes: smooth hollows that meet in crisp edges, leaning along the beds of old dunes
    const flutes = (s, y, side) => {
      const a = s * 0.8 + y * 0.55;
      const b = y - s * 0.22;
      const w = N(s / 31, y / 27, 5 + side) * 1.1;
      const n1 = N(a / 34 + w * 0.6, b / 30, 7 + side * 3);
      const n2 = N(a / 24 + w * 0.8, b / 13 + w * 0.5, 9 + side * 3);
      // the square root rounds the crest just enough to keep the mesh from sawing along it
      const e1 = 1 - Math.sqrt(n1 * n1 + 0.0012);
      const e2 = 1 - Math.sqrt(n2 * n2 + 0.004);
      return 3.6 * e1 * e1 * e1 + 1.5 * e2 * e2 * smoothstep(0.1, 0.8, e1) - 1.9;
    };
    const wall = (s, y, side) => {
      const up = smoothstep(3, 46, y);
      const swirl = 7.5 * N(s / 47 + y / 120, y / 34, 1) + 2.4 * N(s / 19, y / 17 + s / 60, 2);
      const c = path(s) + up * swirl;
      const w = halfWidth(y) * (1 + 0.28 * N(s / 26, y / 40, 3)) + 0.8 * N(s / 24, y / 20, 4 + side * 0.5);
      const foot = 1.6 * Math.exp(-Math.max(y, 0) / 2.2); // floods undercut the walls near the floor, then sand fills in
      let d = w - flutes(s, y, side) * smoothstep(0, 7, y) - foot * 0.4; // distance from the centre line
      let x = c + side * d;
      for (const b of shafts) {
        // keep the line to the sun clear, wider up in the light
        const by = b.x + lean.x * y;
        const ds = (s - b.s - lean.s * y) / (b.r * (1.3 + y / 60));
        const need = b.r * (1 + y / 90) - 3.2 * ds * ds;
        x = side * smax(side * x, side * by + need, 2.4);
      }
      return x;
    };

    // tables, for the light and for the mesh; rows are spaced closer near the floor
    const nS = LITE ? 320 : 440;
    const nY = LITE ? 150 : 200;
    const yAt = (j) => {
      const t = j / nY;
      return -1.5 + (H + 1.5) * (0.45 * t + 0.55 * t * t);
    };
    const jAt = (y) => {
      const q = (y + 1.5) / (H + 1.5);
      return ((-0.45 + Math.sqrt(0.2025 + 2.2 * Math.max(q, 0))) / 1.1) * nY;
    };
    const dS = (S1 - S0) / nS;
    const W = nS + 1;
    const sheets = [-1, 1].map((side) => {
      const X = new Float32Array(W * (nY + 1));
      // carve every other column, then draw a smooth curve through them
      for (let j = 0; j <= nY; j++) {
        const y = yAt(j);
        const row = j * W;
        for (let i = 0; i <= nS; i += 2) X[row + i] = wall(S0 + i * dS, y, side);
        for (let i = 1; i < nS; i += 2) {
          const a = X[row + i - 1];
          const b = X[row + i + 1];
          X[row + i] = (a + b) * 0.5625 - (X[row + Math.max(i - 3, 0)] + X[row + Math.min(i + 3, nS)]) * 0.0625;
        }
      }
      // No face may turn too squarely across the canyon, or the mesh would saw along its edge. Each
      // pass can only open the canyon, never close it.
      for (let n = 0; n < 2; n++) {
        for (let j = 0; j <= nY; j++) {
          const q = 1.5 * dS;
          for (let i = 1; i <= nS; i++) X[j * W + i] = side * Math.max(side * X[j * W + i], side * X[j * W + i - 1] - q);
          for (let i = nS - 1; i >= 0; i--) X[j * W + i] = side * Math.max(side * X[j * W + i], side * X[j * W + i + 1] - q);
        }
        for (let i = 0; i <= nS; i++) {
          for (let j = 1; j <= nY; j++) X[j * W + i] = side * Math.max(side * X[j * W + i], side * X[(j - 1) * W + i] - 2.2 * (yAt(j) - yAt(j - 1)));
          for (let j = nY - 1; j >= 0; j--) X[j * W + i] = side * Math.max(side * X[j * W + i], side * X[(j + 1) * W + i] - 2.2 * (yAt(j + 1) - yAt(j)));
        }
      }
      // then take the last hard corner off the crests
      for (let n = 0; n < 2; n++) {
        const Q = X.slice();
        for (let j = 1; j < nY; j++) {
          for (let i = 1; i < nS; i++) {
            const k = j * W + i;
            X[k] = Q[k] * 0.36 + (Q[k - 1] + Q[k + 1] + Q[k - W] + Q[k + W]) * 0.12 + (Q[k - W - 1] + Q[k - W + 1] + Q[k + W - 1] + Q[k + W + 1]) * 0.04;
          }
        }
      }
      return X;
    });
    const sample = (X, s, y) => {
      const fi = clamp((s - S0) / dS, 0, nS - 1e-4);
      const fj = clamp(jAt(y), 0, nY - 1e-4);
      const i = fi | 0;
      const j = fj | 0;
      const a = fi - i;
      const b = fj - j;
      const k = j * W + i;
      return (X[k] * (1 - a) + X[k + 1] * a) * (1 - b) + (X[k + W] * (1 - a) + X[k + W + 1] * a) * b;
    };
    const floorAt = (x, s) => {
      const u = (x - path(s)) / 7;
      return 0.5 * N(s / 24, x / 16, 11) + 0.22 * N(s / 7, x / 6, 12) + 1.5 * Math.min(u * u * u * u, 2);
    };
    // The light only needs the walls roughly, but it asks for them millions of times: a second pair of
    // tables on an even grid saves the square root and shares one lookup between both walls.
    const mS = 230;
    const mY = 170;
    const kS = mS / (S1 - S0);
    const kY = mY / H;
    const M = mS + 1;
    const pair = new Float32Array(M * (mY + 1) * 2);
    for (let j = 0; j <= mY; j++) {
      for (let i = 0; i <= mS; i++) {
        const k = (j * M + i) * 2;
        pair[k] = sample(sheets[0], S0 + i / kS, j / kY);
        pair[k + 1] = sample(sheets[1], S0 + i / kS, j / kY);
      }
    }
    // march from a point: 0 = reaches the sky, 1 / 2 = hits the left / right wall, 3 = the floor, 4 = off the end
    const hit = { x: 0, y: 0, s: 0 };
    const march = (x, y, s, dx, dy, ds, step) => {
      let t = 0.25;
      for (let n = 0; n < 140; n++) {
        const px = x + dx * t;
        const py = y + dy * t;
        const ps = s + ds * t;
        if (py >= H) return 0;
        if (ps <= S0 || ps >= S1) return 4;
        const fi = Math.min((ps - S0) * kS, mS - 1e-3);
        const fj = py > 0 ? Math.min(py * kY, mY - 1e-3) : 0;
        const i = fi | 0;
        const j = fj | 0;
        const u = fi - i;
        const v = fj - j;
        const k = (j * M + i) * 2;
        const w00 = (1 - u) * (1 - v);
        const w10 = u * (1 - v);
        const w01 = (1 - u) * v;
        const w11 = u * v;
        const q = k + M * 2;
        const l = pair[k] * w00 + pair[k + 2] * w10 + pair[q] * w01 + pair[q + 2] * w11;
        const r = pair[k + 1] * w00 + pair[k + 3] * w10 + pair[q + 1] * w01 + pair[q + 3] * w11;
        if (px < l || px > r || py < 0) {
          hit.x = px;
          hit.y = py;
          hit.s = ps;
          return py < 0 ? 3 : px < l ? 1 : 2;
        }
        // big strides in the open, small ones beside the rock
        t += Math.max(step, Math.min(px - l, r - px) * 0.5);
      }
      return 4;
    };
    const L = { x: sunDir.x, y: sunDir.y, s: -sunDir.z };
    const seesSun = (x, y, s) => march(x, y, s, L.x, L.y, L.s, 0.6) === 0;

    // ------------------------------------------------------------------ bounced light
    const gS = 66;
    const gY = 34;
    const gF = 9;
    const wallCount = gS * gY;
    const total = wallCount * 2 + gS * gF;
    const gyAt = (j) => H * (0.35 * ((j + 0.5) / gY) + 0.65 * ((j + 0.5) / gY) ** 2);
    const gjAt = (y) => ((-0.35 + Math.sqrt(0.1225 + 2.6 * Math.max(y / H, 0))) / 1.3) * gY - 0.5;
    const gsAt = (i) => S0 + ((i + 0.5) / gS) * (S1 - S0);
    const giAt = (s) => ((s - S0) / (S1 - S0)) * gS - 0.5;
    const wallNormal = (side, s, y, e = 0.8) => {
      const X = sheets[side];
      const ds = (sample(X, s + e, y) - sample(X, s - e, y)) / (2 * e);
      const dy = (sample(X, s, y + e) - sample(X, s, y - e)) / (2 * e);
      const k = (side === 0 ? 1 : -1) / Math.sqrt(1 + ds * ds + dy * dy);
      return [k, -dy * k, -ds * k]; // x, y, s
    };
    const RAYS = 32;
    const hits = new Int32Array(total * RAYS); // the patch each ray lands on, -1 for sky, -2 for the ends
    const dirs = new Float32Array(total * RAYS * 3);
    const direct = new Float32Array(total);
    const patchOf = (kind) => {
      const i = clamp(Math.round(giAt(hit.s)), 0, gS - 1);
      if (kind === 3) {
        const l = sample(sheets[0], hit.s, 0.5);
        const r = sample(sheets[1], hit.s, 0.5);
        return wallCount * 2 + i * gF + clamp(Math.floor(((hit.x - l) / Math.max(r - l, 0.1)) * gF), 0, gF - 1);
      }
      return (kind - 1) * wallCount + i * gY + clamp(Math.round(gjAt(hit.y)), 0, gY - 1);
    };
    const sunCos = (n) => Math.max(0, n[0] * L.x + n[1] * L.y + n[2] * L.s);
    for (let p = 0; p < total; p++) {
      let x, y, s, n;
      if (p < wallCount * 2) {
        const side = p < wallCount ? 0 : 1;
        const q = p % wallCount;
        s = gsAt(Math.floor(q / gY));
        y = gyAt(q % gY);
        n = wallNormal(side, s, y);
        x = sample(sheets[side], s, y);
      } else {
        const q = p - wallCount * 2;
        s = gsAt(Math.floor(q / gF));
        const l = sample(sheets[0], s, 0.5);
        const r = sample(sheets[1], s, 0.5);
        x = lerp(l, r, ((q % gF) + 0.5) / gF);
        y = 0.1;
        n = [0, 1, 0];
      }
      x += n[0] * 0.35;
      y += n[1] * 0.35;
      s += n[2] * 0.35;
      // sun on this patch, averaged over a few spots so thin shafts aren't missed
      let sum = 0;
      for (let k = 0; k < 5; k++) {
        const js = (k - 2) * 0.45;
        const jx = n[1] > 0.99 ? ((k * 2) % 5 - 2) * 0.3 : 0;
        if (seesSun(x + jx, Math.max(y, 0.1), s + js)) sum++;
      }
      direct[p] = (sum / 5) * sunCos(n);
      // cosine-weighted directions on a golden spiral, turned differently for each patch
      const t1 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      let ux = t1[1] * n[2] - t1[2] * n[1];
      let uy = t1[2] * n[0] - t1[0] * n[2];
      let us = t1[0] * n[1] - t1[1] * n[0];
      const ul = 1 / Math.hypot(ux, uy, us);
      ux *= ul;
      uy *= ul;
      us *= ul;
      const vx = n[1] * us - n[2] * uy;
      const vy = n[2] * ux - n[0] * us;
      const vs = n[0] * uy - n[1] * ux;
      const spin = (p * 2.399) % 6.283;
      for (let k = 0; k < RAYS; k++) {
        const r2 = (k + 0.5) / RAYS;
        const r = Math.sqrt(r2);
        const a = k * 2.39996 + spin;
        const cu = Math.cos(a) * r;
        const cv = Math.sin(a) * r;
        const cn = Math.sqrt(1 - r2);
        const dx = ux * cu + vx * cv + n[0] * cn;
        const dy = uy * cu + vy * cv + n[1] * cn;
        const ds = us * cu + vs * cv + n[2] * cn;
        const m = p * RAYS + k;
        dirs[m * 3] = dx;
        dirs[m * 3 + 1] = dy;
        dirs[m * 3 + 2] = ds;
        const kind = march(x, y, s, dx, dy, ds, 0.9);
        hits[m] = kind === 0 ? -1 : kind === 4 ? -2 : patchOf(kind);
      }
    }
    const sunC = lin(P.sun[0], P.sun[1]);
    const skyC = lin(P.sky[0], P.sky[1]);
    const rock = lin(P.rock);
    // for the bounces the stone counts as a little greyer than it looks, or three of them turn everything blood red
    const glowOf = (c) => c.map((v) => lerp(0.56, v, 0.62) * 1.12);
    const sand = lin(P.sand);
    const cool = lin(P.cool, P.coolK);
    const rockGlow = glowOf(rock);
    const sandGlow = glowOf(sand);
    const E = new Float32Array(total * 3); // light arriving, per patch
    const D = new Float32Array(total * 3); // and roughly where from
    const out = new Float32Array(total * 3);
    const BOUNCES = 6;
    for (let bounce = 0; bounce < BOUNCES; bounce++) {
      const last = bounce === BOUNCES - 1;
      for (let p = 0; p < total; p++) {
        const alb = p < wallCount * 2 ? rockGlow : sandGlow;
        for (let k = 0; k < 3; k++) out[p * 3 + k] = alb[k] * (E[p * 3 + k] + sunC[k] * direct[p]);
      }
      for (let p = 0; p < total; p++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let dx = 0;
        let dy = 0;
        let ds = 0;
        for (let k = 0; k < RAYS; k++) {
          const m = p * RAYS + k;
          const h = hits[m];
          let cr = 0.12;
          let cg = 0.05;
          let cb = 0.04;
          if (h === -1) {
            cr = skyC[0];
            cg = skyC[1];
            cb = skyC[2];
          } else if (h >= 0) {
            cr = out[h * 3];
            cg = out[h * 3 + 1];
            cb = out[h * 3 + 2];
          }
          r += cr;
          g += cg;
          b += cb;
          if (!last) continue; // only the last round needs to know where the light comes from
          const lum = cr * 0.3 + cg * 0.6 + cb * 0.1;
          dx += dirs[m * 3] * lum;
          dy += dirs[m * 3 + 1] * lum;
          ds += dirs[m * 3 + 2] * lum;
        }
        E[p * 3] = r / RAYS;
        E[p * 3 + 1] = g / RAYS;
        E[p * 3 + 2] = b / RAYS;
        if (!last) continue;
        const lum = Math.max(r * 0.3 + g * 0.6 + b * 0.1, 1e-4);
        D[p * 3] = dx / lum;
        D[p * 3 + 1] = dy / lum;
        D[p * 3 + 2] = ds / lum;
      }
    }
    // even out the speckle of so few rays: a small blur over each sheet of patches
    const blur = (A, base, a, b) => {
      const src = A.slice(base * 3, (base + a * b) * 3);
      for (let i = 0; i < a; i++) {
        for (let j = 0; j < b; j++) {
          for (let k = 0; k < 3; k++) {
            let v = 0;
            let w = 0;
            for (let di = -1; di <= 1; di++) {
              for (let dj = -1; dj <= 1; dj++) {
                const ii = i + di;
                const jj = j + dj;
                if (ii < 0 || jj < 0 || ii >= a || jj >= b) continue;
                const q = (di ? 1 : 2) * (dj ? 1 : 2);
                v += src[(ii * b + jj) * 3 + k] * q;
                w += q;
              }
            }
            A[(base + i * b + j) * 3 + k] = v / w;
          }
        }
      }
    };
    // how bright this canyon came out, where you will be looking; the exposure evens out the variations
    let seen = 0;
    let seenN = 0;
    for (let i = 0; i < gS; i++) {
      if (gsAt(i) < 0 || gsAt(i) > 70) continue;
      for (let j = 0; j < gY; j++) {
        if (gyAt(j) > 44) break;
        for (const b of [0, wallCount]) {
          const k = (b + i * gY + j) * 3;
          seen += Math.log(1e-3 + E[k] * 0.3 + E[k + 1] * 0.6 + E[k + 2] * 0.1);
          seenN++;
        }
      }
    }
    seen = Math.exp(seen / Math.max(seenN, 1));
    for (const A of [E, D]) {
      blur(A, 0, gS, gY);
      blur(A, wallCount, gS, gY);
      blur(A, wallCount * 2, gS, gF);
    }
    const gather = (base, fi, fj, b, toE, toD, o) => {
      fi = clamp(fi, 0, gS - 1.001);
      fj = clamp(fj, 0, b - 1.001);
      const i = fi | 0;
      const j = fj | 0;
      const u = fi - i;
      const v = fj - j;
      const k = (base + i * b + j) * 3;
      const w00 = (1 - u) * (1 - v);
      const w10 = u * (1 - v);
      const w01 = (1 - u) * v;
      const w11 = u * v;
      const q = k + b * 3;
      for (let c = 0; c < 3; c++) {
        toE[o + c] = E[k + c] * w00 + E[q + c] * w10 + E[k + 3 + c] * w01 + E[q + 3 + c] * w11;
        toD[o + c] = D[k + c] * w00 + D[q + c] * w10 + D[k + 3 + c] * w01 + D[q + 3 + c] * w11;
      }
    };

    // ------------------------------------------------------------------ the shaft, as a block of lit air
    const lo = { x: Infinity, s: Infinity };
    const hi = { x: -Infinity, s: -Infinity };
    for (const b of shafts) {
      for (const y of [0, H * 0.8]) {
        lo.x = Math.min(lo.x, b.x + lean.x * y - b.r * 2.6);
        hi.x = Math.max(hi.x, b.x + lean.x * y + b.r * 2.6);
        lo.s = Math.min(lo.s, b.s + lean.s * y - b.r * 2.8);
        hi.s = Math.max(hi.s, b.s + lean.s * y + b.r * 2.8);
      }
    }
    const top = H * 0.8;
    const vx = 56;
    const vy = 48;
    const vs = 96;
    const air = new Uint8Array(vx * vy * vs);
    {
      // from the top layer down: a cell is lit if it is in the open and so is the cell towards the sun
      let above = new Float32Array(vx * vs).fill(1);
      const cx = (hi.x - lo.x) / vx;
      const cs = (hi.s - lo.s) / vs;
      const cy = top / vy;
      for (let i = 0; i < vx; i++) for (let k = 0; k < vs; k++) above[k * vx + i] = seesSun(lo.x + (i + 0.5) * cx, top, lo.s + (k + 0.5) * cs) ? 1 : 0;
      for (let j = vy - 1; j >= 0; j--) {
        const y = (j + 0.5) * cy;
        const now = new Float32Array(vx * vs);
        for (let k = 0; k < vs; k++) {
          const s = lo.s + (k + 0.5) * cs;
          const l = sample(sheets[0], s, y);
          const r = sample(sheets[1], s, y);
          for (let i = 0; i < vx; i++) {
            const x = lo.x + (i + 0.5) * cx;
            if (x < l || x > r) continue;
            const fi = clamp(i + (lean.x * cy) / cx, 0, vx - 1.001);
            const fk = clamp(k + (lean.s * cy) / cs, 0, vs - 1.001);
            const a = fi | 0;
            const b = fk | 0;
            const u = fi - a;
            const v = fk - b;
            now[k * vx + i] = (above[b * vx + a] * (1 - u) + above[b * vx + a + 1] * u) * (1 - v) + (above[(b + 1) * vx + a] * (1 - u) + above[(b + 1) * vx + a + 1] * u) * v;
          }
        }
        // the edges of the block fade out, so it never shows as a box
        for (let k = 0; k < vs; k++) for (let i = 0; i < vx; i++) air[(k * vy + j) * vx + i] = i && k && i < vx - 1 && k < vs - 1 ? Math.round(255 * smoothstep(0.12, 0.9, now[k * vx + i])) : 0;
        above = now;
      }
    }
    const airTex = new THREE.Data3DTexture(air, vx, vy, vs);
    airTex.format = THREE.RedFormat;
    airTex.minFilter = airTex.magFilter = THREE.LinearFilter;
    airTex.unpackAlignment = 1;
    airTex.needsUpdate = true;

    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uAir: { value: airTex },
      uAirLo: { value: new THREE.Vector3(lo.x, 0, -hi.s) },
      uAirHi: { value: new THREE.Vector3(hi.x, top, -lo.s) },
      uSunDir: { value: sunDir },
      uSunC: { value: new THREE.Color(...sunC) },
      uHaze: { value: new THREE.Color(...lin(P.haze[0], P.haze[1])) },
      uMurk: { value: new THREE.Color(...lin(P.air[0], P.air[1])) },
      uRock: { value: new THREE.Color(...rock) },
      uPale: { value: new THREE.Color(...lin(P.pale)) },
      uDeep: { value: new THREE.Color(...lin(P.deep)) },
      uSand: { value: new THREE.Color(...sand) },
      uCool: { value: new THREE.Color(...cool) },
    };
    // Sunlit dust between the eye and a surface, added by every surface for itself.
    const AIR_GLSL = /* glsl */ `
      precision highp sampler3D;
      uniform sampler3D uAir;
      uniform vec3 uAirLo;
      uniform vec3 uAirHi;
      uniform vec3 uSunDir;
      uniform vec3 uSunC;
      uniform vec3 uHaze;
      uniform vec3 uMurk;
      uniform float uTime;
      float litAir(vec3 p) {
        vec3 q = (p - uAirLo) / (uAirHi - uAirLo);
        return texture(uAir, vec3(q.x, q.y, 1.0 - q.z)).r;
      }
      vec3 throughAir(vec3 col, vec3 p) {
        vec3 ray = p - cameraPosition;
        float dist = max(length(ray), 1e-3);
        vec3 rd = ray / dist;
        // far walls soften into the glow of the canyon
        col = mix(col, uMurk, 1.0 - exp(-dist * 0.0042));
        vec3 safe = vec3(abs(rd.x) < 1e-4 ? 1e-4 : rd.x, abs(rd.y) < 1e-4 ? 1e-4 : rd.y, abs(rd.z) < 1e-4 ? 1e-4 : rd.z);
        vec3 a = (uAirLo - cameraPosition) / safe;
        vec3 b = (uAirHi - cameraPosition) / safe;
        float t0 = max(max(min(a.x, b.x), min(a.y, b.y)), max(min(a.z, b.z), 0.0));
        float t1 = min(min(max(a.x, b.x), max(a.y, b.y)), min(max(a.z, b.z), dist));
        if (t1 > t0) {
          const int STEPS = ${LITE ? 12 : 20};
          float dt = (t1 - t0) / float(STEPS);
          float t = t0 + dt * dsHash12(gl_FragCoord.xy + fract(uTime) * 61.0);
          float sum = 0.0;
          for (int i = 0; i < STEPS; i++) {
            vec3 q = cameraPosition + rd * t;
            // slow curls of dust; cheap waves are enough once they are smeared along the ray
            float curl = sin(q.y * 0.21 - uTime * 0.13 + 2.0 * sin(q.x * 0.33 + q.z * 0.27 + uTime * 0.07)) * sin(q.x * 0.41 + q.y * 0.12 + uTime * 0.09);
            sum += litAir(q) * (0.78 + 0.42 * curl) * (0.75 + 0.5 * exp(-q.y * 0.07));
            t += dt;
          }
          float along = 0.5 + 0.5 * dot(rd, uSunDir);
          col += uHaze * uSunC * sum * dt * 0.0034 * (0.55 + 0.9 * along * along);
        }
        return col;
      }`;

    // ------------------------------------------------------------------ meshes
    const rockVS = /* glsl */ `
      attribute vec3 aLight;
      attribute vec3 aFrom;
      attribute float aSun;
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vLight;
      varying vec3 vFrom;
      varying float vSun;
      void main() {
        vP = position;
        vN = normal;
        vLight = max(aLight, 0.0);
        vFrom = aFrom;
        vSun = aSun;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`;
    const rockVars = /* glsl */ `
      varying vec3 vP;
      varying vec3 vN;
      varying vec3 vLight;
      varying vec3 vFrom;
      varying float vSun;
      uniform vec3 uCool;`;
    const wallMat = new THREE.ShaderMaterial({
      name: 'SlotWall',
      uniforms,
      vertexShader: rockVS,
      fragmentShader:
        NOISE_GLSL +
        AIR_GLSL +
        rockVars +
        /* glsl */ `
        uniform vec3 uRock;
        uniform vec3 uPale;
        uniform vec3 uDeep;
        // thin beds of old dunes: height through the layers, gently folded
        float bedAt(vec3 p) {
          float fold = dsNoise(p.xz * 0.045 + p.y * 0.03) * 7.0 + dsNoise(vec2(p.z * 0.11, p.y * 0.09)) * 2.2;
          return p.y + p.z * 0.24 + p.x * 0.1 + fold;
        }
        void main() {
          float px = max(length(fwidth(vP)), 1e-4);
          vec3 n = normalize(vN + vec3(0.0, 1e-5, 0.0));
          float b = bedAt(vP);
          float fine = 1.0 - smoothstep(0.12, 0.5, px);
          float mid = 1.0 - smoothstep(0.4, 1.6, px);
          float l1 = dsNoise(vec2(b * 0.42, 3.7));
          float l2 = dsNoise(vec2(b * 1.5, 9.1));
          float l3 = dsNoise(vec2(b * 5.2, vP.z * 0.05 + 1.3));
          vec3 alb = mix(uRock, uPale, smoothstep(0.5, 0.85, l1) * 0.7);
          alb = mix(alb, uDeep, smoothstep(0.55, 0.9, l2) * 0.45 * mid + (1.0 - smoothstep(0.2, 0.62, l1)) * 0.22);
          float line = (1.0 - smoothstep(0.02, 0.16, abs(l3 - 0.5))) * dsNoise(vec2(vP.z * 0.13 + b * 0.3, b * 0.8));
          alb *= 1.0 + ((l3 - 0.5) * 0.42 - 0.38 * line) * fine;
          // grain and the odd dark streak where water has run
          float grain = dsNoise3(vP * vec3(4.0, 9.0, 4.0));
          alb *= 1.0 + (grain - 0.5) * 0.12 * (1.0 - smoothstep(0.05, 0.25, px));
          float stain = smoothstep(0.62, 0.85, dsNoise(vec2(vP.z * 0.35 + vP.x * 0.2, vP.y * 0.03)));
          alb *= 1.0 - 0.28 * stain * smoothstep(6.0, 30.0, vP.y);
          // close to, each bed is made of laminae a finger thick
          float close = 1.0 - smoothstep(0.02, 0.09, px);
          float l4 = dsNoise(vec2(b * 19.0 + l2 * 3.0, vP.z * 0.16));
          alb *= 1.0 + ((l4 - 0.5) * 0.34 + (dsNoise3(vP * vec3(17.0, 23.0, 17.0)) - 0.5) * 0.2) * close;
          // and the floods have left shallow scallops, longer than they are tall
          vec2 sq = vec2(vP.z * 0.42 + b * 0.16, b * 0.5 + vP.x * 0.2);
          float s0 = dsNoise(sq);
          vec2 sg = vec2(dsNoise(sq + vec2(0.12, 0.0)) - s0, dsNoise(sq + vec2(0.0, 0.12)) - s0) / 0.12 * (1.0 - smoothstep(0.15, 0.7, px));
          alb *= 0.9 + 0.2 * s0;
          // the beds stand proud or wear back a little, which tilts the surface up and down
          float e = 0.12;
          float slope = (dsNoise(vec2((b + e) * 1.5, 9.1)) - l2) / e * 0.24 * mid + (dsNoise(vec2((b + e) * 5.2, vP.z * 0.05 + 1.3)) - l3) / e * 0.09 * fine;
          vec3 m = normalize(n + vec3(0.0, slope - sg.y * 0.2, -sg.x * 0.3) + vec3(1e-5));
          vec3 glow = max(vLight, 0.0);
          glow *= 0.82 * pow(max(dot(glow, vec3(0.3, 0.6, 0.1)), 1e-3), -0.24); // eyes adapt: lift the depths a little
          vec3 light = glow * max(1.0 + dot(m - n, vFrom) * 1.5, 0.15);
          light += uSunC * 0.5 * clamp(vSun, 0.0, 1.0) * max(dot(m, uSunDir), 0.0);
          vec3 col = max(alb, 0.0) * light;
          // open shade picks up the violet of the sky's own glow
          float dim = 1.0 / (1.0 + 4.0 * dot(glow, vec3(0.33)));
          col += uCool * dim * (0.35 + 0.65 * alb) * (0.6 + 0.4 * m.y);
          gl_FragColor = vec4(throughAir(col, vP), 1.0);
        }`,
    });
    const makeWall = (side) => {
      const X = sheets[side];
      const count = W * (nY + 1);
      const pos = new Float32Array(count * 3);
      const nor = new Float32Array(count * 3);
      const lig = new Float32Array(count * 3);
      const fro = new Float32Array(count * 3);
      const sun = new Float32Array(count);
      for (let j = 0; j <= nY; j++) {
        const y = yAt(j);
        const jm = Math.max(j - 1, 0);
        const jp = Math.min(j + 1, nY);
        const hy = yAt(jp) - yAt(jm);
        const gj = gjAt(y);
        for (let i = 0; i <= nS; i++) {
          const k = j * W + i;
          const s = S0 + i * dS;
          const x = X[k];
          const im = Math.max(i - 1, 0);
          const ip = Math.min(i + 1, nS);
          const gs = (X[j * W + ip] - X[j * W + im]) / ((ip - im) * dS);
          const gy = (X[jp * W + i] - X[jm * W + i]) / hy;
          const q = (side === 0 ? 1 : -1) / Math.sqrt(1 + gs * gs + gy * gy);
          const nx = q;
          const ny = -gy * q;
          const ns = -gs * q;
          pos[k * 3] = x;
          pos[k * 3 + 1] = y;
          pos[k * 3 + 2] = -s;
          nor[k * 3] = nx;
          nor[k * 3 + 1] = ny;
          nor[k * 3 + 2] = -ns;
          gather(side * wallCount, giAt(s), gj, gY, lig, fro, k * 3);
          fro[k * 3 + 2] *= -1; // s runs against z
          // hollows that the coarse patches can't see: darker where the wall curves inwards
          const curl = (X[j * W + Math.min(i + 6, nS)] + X[j * W + Math.max(i - 6, 0)] + X[Math.min(j + 6, nY) * W + i] + X[Math.max(j - 6, 0) * W + i]) / 4 - x;
          const ao = clamp(1 - (side === 0 ? 1 : -1) * curl * 0.42, 0.45, 1.3);
          for (let c = 0; c < 3; c++) lig[k * 3 + c] *= ao;
          // one point in four asks for the sun; the rest go by their neighbours, which also softens its edge
          if (!(i & 1) && !(j & 1)) sun[k] = nx * L.x + ny * L.y + ns * L.s > 0 && y > -0.5 && seesSun(x + nx * 0.3, y + ny * 0.3, s + ns * 0.3) ? 1 : 0;
        }
      }
      for (let j = 0; j <= nY; j += 2) for (let i = 1; i < nS; i += 2) sun[j * W + i] = (sun[j * W + i - 1] + sun[j * W + i + 1]) / 2;
      for (let j = 1; j < nY; j += 2) for (let i = 0; i <= nS; i++) sun[j * W + i] = (sun[(j - 1) * W + i] + sun[(j + 1) * W + i]) / 2;
      const index = new Uint32Array(nS * nY * 6);
      let p = 0;
      for (let j = 0; j < nY; j++) {
        for (let i = 0; i < nS; i++) {
          const a = j * W + i;
          const b = a + 1;
          const c = a + W;
          const d = c + 1;
          // split each cell along its flatter diagonal, so creases that run aslant stay clean
          const quad = Math.abs(X[a] - X[d]) < Math.abs(X[b] - X[c]) ? [a, b, d, a, d, c] : [a, b, c, c, b, d];
          if (side === 1) [quad[1], quad[2], quad[4], quad[5]] = [quad[2], quad[1], quad[5], quad[4]];
          index.set(quad, p);
          p += 6;
        }
      }
      return meshOf(pos, nor, lig, fro, sun, index, wallMat);
    };
    const meshOf = (pos, nor, lig, fro, sun, index, material) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('aLight', new THREE.BufferAttribute(lig, 3));
      g.setAttribute('aFrom', new THREE.BufferAttribute(fro, 3));
      g.setAttribute('aSun', new THREE.BufferAttribute(sun, 1));
      g.setIndex(new THREE.BufferAttribute(index, 1));
      const m = new THREE.Mesh(g, material);
      m.frustumCulled = false;
      return m;
    };
    scene.add(makeWall(0), makeWall(1));

    // the sandy floor, tucked into the foot of each wall
    const fS = 380;
    const fX = 56;
    {
      const count = (fS + 1) * (fX + 1);
      const pos = new Float32Array(count * 3);
      const nor = new Float32Array(count * 3);
      const lig = new Float32Array(count * 3);
      const fro = new Float32Array(count * 3);
      const lit = new Float32Array(count);
      const F = fX + 1;
      for (let i = 0; i <= fS; i++) {
        const s = S0 + (i / fS) * (S1 - S0);
        const l = sample(sheets[0], s, 0.6) - 1.2;
        const r = sample(sheets[1], s, 0.6) + 1.2;
        for (let j = 0; j <= fX; j++) {
          const k = i * F + j;
          const x = lerp(l, r, j / fX);
          const y = floorAt(x, s);
          pos[k * 3] = x;
          pos[k * 3 + 1] = y;
          pos[k * 3 + 2] = -s;
          gather(wallCount * 2, giAt(s), (j / fX) * gF - 0.5, gF, lig, fro, k * 3);
          fro[k * 3 + 2] *= -1;
          const edge = Math.min(x - l, r - x) - 1.2;
          const ao = 0.3 + 0.7 * smoothstep(-0.8, 4, edge);
          for (let c = 0; c < 3; c++) lig[k * 3 + c] *= ao * 1.9; // the sand is paler than the patches allow for
          if (edge > 0 && seesSun(x, y + 0.15, s)) lit[k] = 1;
        }
      }
      // the sun is a disc, not a point: soften the rim of the bright patch
      const sun = new Float32Array(count);
      for (let i = 1; i < fS; i++) {
        for (let j = 1; j < fX; j++) {
          const k = i * F + j;
          sun[k] = (lit[k] * 2 + lit[k - 1] + lit[k + 1] + lit[k - F] + lit[k + F] + 0.5 * (lit[k - F - 1] + lit[k - F + 1] + lit[k + F - 1] + lit[k + F + 1])) / 8;
        }
      }
      // the lie of the sand, read off its own grid (each row of points runs straight across)
      for (let i = 0; i <= fS; i++) {
        for (let j = 0; j <= fX; j++) {
          const k = i * F + j;
          const a = k - (j > 0 ? 1 : 0);
          const b = k + (j < fX ? 1 : 0);
          const c = k - (i > 0 ? F : 0);
          const d = k + (i < fS ? F : 0);
          const gx = (pos[b * 3 + 1] - pos[a * 3 + 1]) / Math.max(pos[b * 3] - pos[a * 3], 1e-3);
          const gs = (pos[d * 3 + 1] - pos[c * 3 + 1] - gx * (pos[d * 3] - pos[c * 3])) / Math.max(pos[c * 3 + 2] - pos[d * 3 + 2], 1e-3);
          const q = 1 / Math.sqrt(1 + gx * gx + gs * gs);
          nor[k * 3] = -gx * q;
          nor[k * 3 + 1] = q;
          nor[k * 3 + 2] = gs * q;
        }
      }
      const index = new Uint32Array(fS * fX * 6);
      for (let i = 0, p = 0; i < fS; i++) {
        for (let j = 0; j < fX; j++) {
          const a = i * F + j;
          index[p++] = a;
          index[p++] = a + 1;
          index[p++] = a + F;
          index[p++] = a + 1;
          index[p++] = a + F + 1;
          index[p++] = a + F;
        }
      }
      const floorMat = new THREE.ShaderMaterial({
        name: 'SlotFloor',
        uniforms,
        vertexShader: rockVS,
        fragmentShader:
          NOISE_GLSL +
          AIR_GLSL +
          rockVars +
          /* glsl */ `
          uniform vec3 uSand;
          float ripple(vec2 p) {
            float ph = p.y * 1.15 + dsNoise(p * 0.16) * 7.0 + dsNoise(p * 0.55) * 1.6;
            float r = 0.5 + 0.5 * sin(ph);
            return r * r * (0.35 + 0.65 * dsNoise(p * 0.12 + 7.0));
          }
          void main() {
            float px = max(length(fwidth(vP.xz)), 1e-4);
            float fade = 1.0 - smoothstep(0.5, 2.2, px);
            vec2 p = vP.xz;
            float e = 0.08;
            float h = ripple(p);
            vec2 g = vec2(ripple(p + vec2(e, 0.0)) - h, ripple(p + vec2(0.0, e)) - h) / e * 0.55 * fade;
            float bumps = 1.0 - smoothstep(0.08, 0.5, px);
            float c0 = dsNoise(p * 2.3);
            g += vec2(dsNoise(p * 2.3 + vec2(0.2, 0.0)) - c0, dsNoise(p * 2.3 + vec2(0.0, 0.2)) - c0) * 0.7 * bumps;
            vec3 n = normalize(vN + vec3(0.0, 1e-5, 0.0));
            vec3 m = normalize(n + vec3(-g.x, 0.0, -g.y));
            vec3 alb = uSand * (0.74 + 0.34 * h * fade + 0.34 * (dsNoise(p * 0.5) - 0.5) + 0.2 * (c0 - 0.5) * bumps);
            alb *= 1.0 + (dsHash12(floor(p * 14.0)) - 0.5) * 0.16 * (1.0 - smoothstep(0.02, 0.09, px));
            vec3 glow = max(vLight, 0.0);
          glow *= 0.82 * pow(max(dot(glow, vec3(0.3, 0.6, 0.1)), 1e-3), -0.24); // eyes adapt: lift the depths a little
          vec3 light = glow * max(1.0 + dot(m - n, vFrom) * 1.6, 0.15) * (0.82 + 0.18 * h);
            light += uSunC * 0.13 * (0.62 + 0.6 * h) * clamp(vSun, 0.0, 1.0) * max(dot(m, uSunDir), 0.0);
            vec3 col = max(alb, 0.0) * light;
            float dim = 1.0 / (1.0 + 4.0 * dot(glow, vec3(0.33)));
            col += uCool * dim * (0.35 + 0.65 * alb);
            gl_FragColor = vec4(throughAir(col, vP), 1.0);
          }`,
      });
      scene.add(meshOf(pos, nor, lig, fro, sun, index, floorMat));
    }

    // free the block of lit air with the rest of the scene
    const keeper = new THREE.Object3D();
    keeper.dispose = () => airTex.dispose();
    scene.add(keeper);

    // the strip of sky overhead
    atmo.set({
      zenith: ['#4f86e0', 1.4], horizon: ['#cfe0ff', 1.6], ground: P.deep, skyCurve: 0.6, sunDir, sunColor: ['#fff4e0', 1],
      glow: [0.6, 10, 40, 0.6], horizonGlow: 0.2, fog: { density: 0, falloff: 0.01, base: 0 },
    });

    // Sand trickling off a ledge beside the shaft, and the little cone it has built.
    {
      const at = shafts[0].s + rng.range(2, 6);
      const side = rng.next() < 0.5 ? 0 : 1;
      const sg = side === 0 ? 1 : -1; // into the open
      let ledge = 0;
      let x = -Infinity;
      for (let y = 16; y < 44; y += 0.5) {
        const v = sg * sample(sheets[side], at, y);
        if (v > x) [x, ledge] = [v, y];
      }
      x = sg * (x + 0.25);
      const g = new THREE.PlaneGeometry(1, 1, 1, 1);
      g.translate(0, 0.5, 0);
      const m = new THREE.ShaderMaterial({
        name: 'Sandfall',
        uniforms: { ...uniforms, uFoot: { value: new THREE.Vector3(x, floorAt(x, at), -at) }, uFall: { value: ledge } },
        vertexShader: /* glsl */ `
          uniform vec3 uFoot;
          uniform float uFall;
          varying vec2 vQ;
          varying vec3 vP;
          void main() {
            vQ = vec2(position.x, position.y);
            vec3 to = cameraPosition - uFoot;
            vec2 side = vec2(-to.z, to.x) / max(length(to.xz), 1e-3);
            vP = uFoot + vec3(0.0, position.y * uFall, 0.0);
            vP.xz += side * position.x * (1.5 - 0.7 * position.y);
            gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
          }`,
        fragmentShader:
          NOISE_GLSL +
          AIR_GLSL +
          /* glsl */ `
          uniform vec3 uSand;
          uniform float uFall;
          varying vec2 vQ;
          varying vec3 vP;
          void main() {
            // falling sand speeds up on the way down, so the streaks stretch
            float down = sqrt(max(1.0 - vQ.y, 0.0));
            float x = vQ.x + 0.1 * (dsNoise(vec2(down * 3.0 - uTime * 0.5, 2.0)) - 0.5);
            // threads that part and join as they drop, and in them the glint of single grains
            float thread = dsNoise(vec2(x * 13.0 + 2.2 * dsNoise(vec2(down * 4.0 - uTime * 0.8, 5.0)), down * 5.0 - uTime * 1.5));
            float grain = dsNoise(vec2(x * 46.0, down * 58.0 - uTime * 9.0)) * dsNoise(vec2(x * 31.0 + 4.0, down * 34.0 - uTime * 6.0));
            float across = 1.0 - smoothstep(0.02, 0.34 + 0.16 * down, abs(x));
            float a = across * across * (0.25 + 0.55 * smoothstep(0.25, 0.8, thread) + 0.9 * smoothstep(0.2, 0.6, grain)) * smoothstep(0.0, 0.05, 1.0 - vQ.y) * smoothstep(0.0, 0.05, vQ.y);
            float lit = litAir(vP + vec3(0.0, 0.5, 0.0));
            gl_FragColor = vec4(uSand * (vec3(1.0, 0.72, 0.5) * 0.6 + uSunC * lit * 0.12), min(a, 1.0) * 0.55);
          }`,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const fall = new THREE.Mesh(g, m);
      fall.frustumCulled = false;
      fall.renderOrder = 5;
      scene.add(fall);
    }

    // A few flood-worn stones half sunk in the sand.
    {
      const parts = [];
      const add = (g, light, from, tint, lit) => {
        const f = g.index ? g.toNonIndexed() : g;
        const n = f.attributes.position.count;
        const fill = (v) => new Float32Array(n * 3).map((_, i) => v[i % 3]);
        f.setAttribute('aLight', new THREE.BufferAttribute(fill(light), 3));
        f.setAttribute('aFrom', new THREE.BufferAttribute(fill(from), 3));
        f.setAttribute('aTint', new THREE.BufferAttribute(fill(tint), 3));
        const sun = new Float32Array(n).fill(lit);
        f.setAttribute('aSun', new THREE.BufferAttribute(sun, 1));
        f.deleteAttribute('uv');
        parts.push(f);
      };
      const light = [0, 0, 0];
      const from = [0, 0, 0];
      const ball = new THREE.IcosahedronGeometry(1, 3);
      for (let i = 0; i < 34; i++) {
        const s = i < 12 ? rng.range(20, 46) : rng.range(14, 74);
        const l = sample(sheets[0], s, 0.6);
        const r = sample(sheets[1], s, 0.6);
        const edge = 0.04 + 0.2 * rng.next() ** 2;
        const f = rng.next() < 0.5 ? edge : 1 - edge;
        const x = lerp(l, r, f);
        const size = 0.12 + 0.6 * rng.next() ** 3;
        const g = ball.clone();
        const q = g.attributes.position;
        const sx = rng.range(0.8, 1.5);
        const sz = rng.range(0.7, 1.2);
        const turnY = rng.range(0, 3);
        for (let k = 0; k < q.count; k++) {
          const bump = size * (1 + 0.2 * noise.noise3d(q.getX(k) + i * 7, q.getY(k), q.getZ(k)));
          q.setXYZ(k, q.getX(k) * bump * sx, q.getY(k) * bump * 0.62, q.getZ(k) * bump * sz);
        }
        g.rotateY(turnY);
        // smooth normals from the shape itself
        const nn = g.attributes.normal;
        for (let k = 0; k < q.count; k++) {
          const l = Math.hypot(q.getX(k), q.getY(k) * 2, q.getZ(k)) || 1;
          nn.setXYZ(k, q.getX(k) / l, (q.getY(k) * 2) / l, q.getZ(k) / l);
        }
        g.translate(x, floorAt(x, s) + size * 0.12, -s);
        gather(wallCount * 2, giAt(s), f * gF - 0.5, gF, light, from, 0);
        const v = rng.range(0.75, 1.1);
        add(g, light.map((c) => c * 0.95), [from[0], from[1], -from[2]], [rock[0] * v, rock[1] * v, rock[2] * v * 1.1], seesSun(x, floorAt(x, s) + size * 0.8 + 0.3, s) ? 1 : 0);
      }
      ball.dispose();
      const g = mergeGeometries(parts);
      parts.forEach((f) => f.dispose());
      const m = new THREE.ShaderMaterial({
        name: 'SlotStones',
        uniforms,
        vertexShader: rockVS.replace('varying vec3 vP;', 'varying vec3 vP;\nattribute vec3 aTint;\nvarying vec3 vTint;').replace('vP = position;', 'vP = position;\nvTint = aTint;'),
        fragmentShader:
          NOISE_GLSL +
          AIR_GLSL +
          rockVars +
          /* glsl */ `
          varying vec3 vTint;
          void main() {
            vec3 n = normalize(vN + vec3(0.0, 1e-5, 0.0));
            vec3 alb = vTint * (0.7 + 0.6 * dsNoise3(vP * vec3(3.0, 9.0, 9.0)));
            vec3 light = max(vLight, 0.0) * max(0.75 + 0.9 * dot(n, vFrom), 0.12) + uSunC * 0.34 * clamp(vSun, 0.0, 1.0) * max(dot(n, uSunDir), 0.0);
            gl_FragColor = vec4(throughAir(alb * light + uCool * (0.1 + 0.4 * alb), vP), 1.0);
          }`,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }

    // Motes of dust: they only show where they drift through the shafts.
    {
      const count = LITE ? 900 : 1800;
      const a = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        const b = shafts[Math.floor(rng.next() * shafts.length)];
        const y = 46 * rng.next() ** 1.3;
        const spread = b.r * 1.7;
        a.set([b.x + lean.x * y + rng.range(-spread, spread), y, -(b.s + lean.s * y + rng.range(-spread, spread)), rng.next()], i * 4);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      g.setAttribute('aMote', new THREE.BufferAttribute(a, 4));
      const u = { ...uniforms, uPx: { value: 800 } };
      const motes = new THREE.Points(
        g,
        new THREE.ShaderMaterial({
          name: 'SlotMotes',
          uniforms: u,
          vertexShader:
            NOISE_GLSL +
            AIR_GLSL.replaceAll('gl_FragCoord.xy', 'vec2(0.0)') +
            /* glsl */ `
            attribute vec4 aMote;
            uniform float uPx;
            varying float vA;
            void main() {
              float k = aMote.w;
              vec3 p = aMote.xyz;
              p.y = mod(p.y - uTime * (0.1 + 0.25 * k), 46.0);
              p.x += uSunDir.x / uSunDir.y * (p.y - aMote.y);
              p.z += uSunDir.z / uSunDir.y * (p.y - aMote.y);
              p += vec3(sin(uTime * 0.31 + k * 40.0), 0.4 * sin(uTime * 0.23 + k * 71.0), cos(uTime * 0.27 + k * 57.0)) * 0.9;
              vec4 mv = viewMatrix * vec4(p, 1.0);
              float d = max(-mv.z, 0.1);
              float size = 0.05 * (0.5 + k) * uPx / d;
              vA = litAir(p) * min(size / 1.4, 1.0) * smoothstep(5.0, 14.0, d) * (0.55 + 0.45 * sin(uTime * (0.8 + k * 2.0) + k * 90.0));
              gl_PointSize = max(size, 1.4);
              gl_Position = vA < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uHaze;
            varying float vA;
            void main() {
              float a = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - 0.5));
              gl_FragColor = vec4(uHaze * 2.6, a * vA * 0.8);
            }`,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      motes.frustumCulled = false;
      motes.renderOrder = 10;
      scene.add(motes);
      addUpdater((t, camera, h) => {
        u.uPx.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
      });
    }

    const aimS = shafts[0].s;
    const aimX = shafts[0].x;
    return {
      post: {
        exposure: P.exposure * clamp((0.25 / seen) ** 0.45, 0.6, 1.35),
        bloom: [0.22, 0.6, 1.8],
        vignette: 0.45,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const s = 6 + 13 * Math.sin(t * 0.012);
        pos.set(path(s) + 1.1 * Math.sin(t * 0.021), 7.2 + 0.5 * Math.sin(t * 0.03) + floorAt(path(s), s), -s);
        // look at the shaft, lifting the eyes up the walls now and then
        target.set(lerp(aimX, path(s + 40), 0.35) + 1.2 * Math.sin(t * 0.017 + 1), 15 + 5 * Math.sin(t * 0.026 - 0.4), -aimS);
      },
    };
  },
};
