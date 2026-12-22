import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { DEG, clamp, lerp, lin, smoothstep } from '../util.js';
import { makeGeo } from './palmHouse.js';

// An old opera house with nobody in it. The house lights (lamps along every balcony front, on the
// walls and in the boxes) never move, so what they give each surface is added up once at load, per
// corner; the lights that matter more (the chandelier, a follow-spot from the back of the house,
// coloured washes from over the stage and the bare bulb of the ghost light) are worked out per pixel,
// and the dust they cross is marched in a small picture of the air.
//
// Metres. The front of the stage is the plane z = 0 (the proscenium), the house runs towards +z, and
// the stalls floor starts at y = 0.

const STAGE = 1.1; // height of the stage floor
const OPEN = 6.5; // half the width of the proscenium opening
const APRON = 1.6; // the stage's front edge
const PIT = 3.6; // the far side of the orchestra pit
const CEIL = 14;
const DOME = { z: 8.5, r: 6.2, rise: 2.8 };
const CHAND = [0, 10.2, DOME.z];
const BACK = 21; // the back wall of the house
const TIERS = [{ y: 4.4, d: 3.0 }, { y: 7.7, d: 2.7 }, { y: 11.0, d: 2.4 }];
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
const TAU = Math.PI * 2;

// surface kinds, read by the shader
const VELVET = 0, GOLD = 1, CREAM = 2, WALL = 3, CARPET = 4, BOARDS = 5, DARK = 6, CURTAIN = 7, DOMEK = 8, CEILK = 9, LAMP = 10, BRICK = 11, IRON = 12, PANEL = 13, WOOD = 14, BULB = 15, CARVED = 16;

const MOODS = {
  spot: {
    house: 0.3, chand: 0.22, spot: 22, ghost: 1.6, washes: [], ambient: ['#1a2440', 0.1], haze: ['#2a2a34', 0.012], dust: 0.55,
    spotCol: '#fff1dc', curtain: 'open',
    post: { exposure: 1.05, bloom: [0.5, 0.65, 0.85], vignette: 0.55, grade: { contrast: 1.08, saturation: 1.08, lift: '#030306', gain: '#fffaf2' } },
  },
  house: {
    house: 1.0, chand: 1.6, spot: 0, ghost: 0, washes: [[-2.5, -3.5, '#ffb070', 3.5], [2.5, -3.5, '#ffc890', 3.5]], ambient: ['#4a3020', 0.1], haze: ['#5a4028', 0.006], dust: 0.4,
    curtain: 'open',
    post: { exposure: 1.0, bloom: [0.45, 0.6, 0.88], vignette: 0.45, grade: { contrast: 1.06, saturation: 1.1, lift: '#060302', gain: '#fff8ee' } },
  },
  ghost: {
    house: 0.0, chand: 0.0, spot: 0, ghost: 5.0, washes: [], ambient: ['#24386c', 0.34], haze: ['#141c30', 0.01], dust: 0.6, bounce: ['#ff5c44', 3.0],
    curtain: 'closed',
    post: { exposure: 1.3, bloom: [0.6, 0.7, 0.8], vignette: 0.55, grade: { contrast: 1.08, saturation: 1.0, lift: '#020410', gain: '#fffaf0' } },
  },
  rehearsal: {
    house: 0.32, chand: 0.4, spot: 0, ghost: 0, washes: [[-3.2, -3.0, '#ff3c9c', 7], [3.4, -3.5, '#3c8cff', 7], [0.2, -6.5, '#ffb43c', 6]], ambient: ['#2a2030', 0.05], haze: ['#2a2430', 0.01], dust: 0.9,
    curtain: 'open', props: true,
    post: { exposure: 1.05, bloom: [0.5, 0.65, 0.85], vignette: 0.5, grade: { contrast: 1.07, saturation: 1.12, lift: '#04030a', gain: '#fff8f6' } },
  },
};

// ------------------------------------------------------------------------------------- the plan

// Half the width of the house at z: straight sides by the stage, then a horseshoe round the back.
function halfWidth(z) {
  if (z <= 4.5) return 9;
  if (z <= 11) return 9 + 1.5 * smoothstep(4.5, 11, z);
  return 10.5 * Math.sqrt(Math.max(1 - ((z - 11) / (BACK - 11)) ** 2, 0));
}
const rake = (z) => Math.max(0, (z - 4) * 0.055);

// The wall round the house, from the right of the boxes round the back to the left: [x, z].
function wallPath(z0 = 4.6) {
  const right = [];
  for (let z = z0; z < 11; z += 0.5) right.push([halfWidth(z), z]);
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 0.5;
    right.push([10.5 * Math.cos(a), 11 + (BACK - 11) * Math.sin(a)]);
  }
  const left = right.map(([x, z]) => [-x, z]).reverse();
  return [...right, ...left.slice(1)];
}

// Normals of a plan path, pointing into the house (the path runs anticlockwise seen from above).
function planNormals(path) {
  return path.map((p, i) => {
    const a = path[Math.max(i - 1, 0)], b = path[Math.min(i + 1, path.length - 1)];
    const tx = b[0] - a[0], tz = b[1] - a[1];
    const l = Math.hypot(tx, tz) || 1;
    return [-tz / l, tx / l];
  });
}
const offset = (path, d) => {
  const n = planNormals(path);
  return path.map((p, i) => [p[0] + n[i][0] * d, p[1] + n[i][1] * d]);
};
// points every 'step' along a path: [x, z, inward nx, nz]
function along(path, step, start = step / 2) {
  const n = planNormals(path);
  const out = [];
  let acc = 0;
  let next = start;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= acc + l) {
      const t = (next - acc) / l;
      out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(n[i - 1][0], n[i][0], t), lerp(n[i - 1][1], n[i][1], t)]);
      next += step;
    }
    acc += l;
  }
  return out;
}

// ------------------------------------------------------------------------------------- building

// Drag a profile along frames {p, a, b}: profile points [along a, along b, kind of the segment that
// starts here (negative: leave it out)]. uv = (distance along the path, distance along the profile).
// Gilt mouldings become carved work (CARVED), and they and the panels get uv.y = 10 x the segment's
// number + the distance across it, with the segment's width in the 'phase', for the shader to lay out
// its ornament by.
function sweep(G, frames, profile) {
  const run = [0];
  for (let i = 1; i < frames.length; i++) run.push(run[i - 1] + Math.hypot(...frames[i].p.map((q, k) => q - frames[i - 1].p[k])));
  const arc = [0];
  for (let j = 1; j < profile.length; j++) arc.push(arc[j - 1] + Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]));
  const at = (i, j) => {
    const { p, a, b } = frames[i];
    const [u, v] = profile[j];
    return [p[0] + a[0] * u + b[0] * v, p[1] + a[1] * u + b[1] * v, p[2] + a[2] * u + b[2] * v];
  };
  for (let j = 0; j < profile.length - 1; j++) {
    const kind = profile[j][2];
    if (kind < 0) continue;
    const carved = kind === GOLD || kind === PANEL;
    G.st.kind = kind === GOLD ? CARVED : kind;
    const phase = G.st.phase;
    if (carved) G.st.phase = arc[j + 1] - arc[j];
    const du = profile[j + 1][0] - profile[j][0], dv = profile[j + 1][1] - profile[j][1];
    const nrm = (k) => {
      const { a, b } = frames[k];
      return [a[0] * dv - b[0] * du, a[1] * dv - b[1] * du, a[2] * dv - b[2] * du];
    };
    for (let i = 0; i < frames.length - 1; i++) {
      const q = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [ii, jj] = q[k];
        G.vert(at(ii, jj), nrm(ii), run[ii], carved ? j * 10 + arc[jj] - arc[j] : arc[jj]);
      }
    }
    G.st.phase = phase;
  }
}
const planFrames = (path, y) => {
  const n = planNormals(path);
  return path.map((p, i) => ({ p: [p[0], y, p[1]], a: [n[i][0], 0, n[i][1]], b: [0, 1, 0] }));
};

// A box turned to face along f (in the plan), centred at c: w across, h up, d along f.
function obox(G, c, f, w, h, d) {
  const r = [-f[1], f[0]];
  const P = (sx, sy, sz) => [c[0] + r[0] * sx * w * 0.5 + f[0] * sz * d * 0.5, c[1] + sy * h * 0.5, c[2] + r[1] * sx * w * 0.5 + f[1] * sz * d * 0.5];
  const F = [
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], [f[0], 0, f[1]]],
    [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1], [-f[0], 0, -f[1]]],
    [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1], [r[0], 0, r[1]]],
    [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-r[0], 0, -r[1]]],
    [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1], [0, 1, 0]],
  ];
  for (const [a, b, c2, d2, n] of F) G.quad(P(...a), P(...b), P(...c2), P(...d2), n);
}

// A theatre seat, empty and tipped up, facing f.
function seat(G, x, y, z, f, plush, frame) {
  G.pen({ kind: VELVET, color: plush, occ: 0.8 });
  obox(G, [x - f[0] * 0.28, y + 0.78, z - f[1] * 0.28], f, 0.5, 0.64, 0.09);
  G.pen({ kind: VELVET, color: plush.map((c) => c * 0.85), occ: 0.6 });
  obox(G, [x - f[0] * 0.08, y + 0.6, z - f[1] * 0.08], f, 0.46, 0.4, 0.1);
  G.pen({ kind: WOOD, color: frame, occ: 0.7 });
  const r = [-f[1], f[0]];
  obox(G, [x + r[0] * 0.27 - f[0] * 0.1, y + 0.33, z + r[1] * 0.27 - f[1] * 0.1], f, 0.045, 0.66, 0.5);
  G.pen({ kind: GOLD, color: [1, 0.8, 0.45], occ: 0.8 });
  obox(G, [x + r[0] * 0.27 - f[0] * 0.1, y + 0.68, z + r[1] * 0.27 - f[1] * 0.1], f, 0.06, 0.04, 0.5);
}

// the moulded front of a balcony, profile [into the house, up, kind]; it starts with the soffit
const PARAPET = [
  [-3.2, -0.42, CREAM], [0.0, -0.42, GOLD], [0.12, -0.38, GOLD], [0.18, -0.28, GOLD], [0.12, -0.18, PANEL], [0.12, 0.5, GOLD], [0.2, 0.56, GOLD], [0.22, 0.68, GOLD],
  [0.14, 0.74, GOLD], [0.12, 0.82, VELVET], [0.1, 0.94, VELVET], [0.0, 0.98, VELVET], [-0.2, 0.97, VELVET], [-0.26, 0.9, DARK], [-0.26, 0.0, -1],
];
const GILT = [1, 0.78, 0.42];

function house(G, P, rng, lamps) {
  const plush = [0.62, 0.08, 0.1];
  const frame = [0.32, 0.18, 0.1];
  // --- stalls floor
  G.pen({ kind: CARPET, color: [0.5, 0.1, 0.12], occ: 0.85 });
  G.grid(36, 40, (u, v) => {
    const z = lerp(PIT, BACK + 0.5, v);
    const x = lerp(-11, 11, u);
    return [x, rake(z), z, 0, 1, 0, x, z];
  });
  // --- the wall all round, red, above a dado of dark wood
  sweep(G, planFrames(wallPath(0), 0), [[0, 0, WOOD], [0, 1.1, GOLD], [0.04, 1.16, GOLD], [0, 1.22, WALL], [0, 2.6, WALL], ...TIERS.flatMap((t) => [[0, t.y - 0.9, WALL], [0, t.y - 0.42, WALL], [0, t.y + 1.2, WALL]]), [0, CEIL, -1]]);
  // --- ceiling with a ring of coffers, and the painted dome
  G.pen({ kind: CEILK, color: [0.9, 0.84, 0.72] });
  G.grid(64, 6, (u, v) => {
    const a = u * TAU, r = lerp(DOME.r + 0.5, 16, v * v);
    return [Math.cos(a) * r, CEIL, DOME.z + Math.sin(a) * r, 0, -1, 0, r, a];
  });
  G.pen({ kind: GOLD, color: GILT });
  G.lathe(0, CEIL, DOME.z, [[DOME.r + 0.5, 0], [DOME.r + 0.4, -0.18], [DOME.r + 0.15, -0.25], [DOME.r, -0.08], [DOME.r, 0.1]], 64);
  G.pen({ kind: DOMEK, color: [1, 1, 1] });
  G.lathe(0, CEIL, DOME.z, Array.from({ length: 16 }, (_, i) => {
    const t = i / 15;
    return [DOME.r * Math.cos((t * Math.PI) / 2) + 0.001, 0.1 + DOME.rise * Math.sin((t * Math.PI) / 2)];
  }), 64);
  // --- the proscenium wall, with its opening
  const arch = (x) => 9.3 + 0.9 * Math.sqrt(Math.max(1 - (x / OPEN) ** 2, 0));
  G.pen({ kind: WALL, color: [1, 1, 1] });
  for (const s of [-1, 1]) G.grid(2, 8, (u, v) => [s * lerp(OPEN, 9.2, u), lerp(0, CEIL, v), 0, 0, 0, 1]);
  G.grid(24, 3, (u, v) => {
    const x = lerp(-OPEN, OPEN, u);
    return [x, lerp(arch(x), CEIL, v), 0, 0, 0, 1];
  });
  // the gilt frame round the opening
  {
    const outline = [];
    for (let i = 0; i <= 6; i++) outline.push([-OPEN, STAGE + ((arch(-OPEN) - STAGE) * i) / 6]);
    for (let i = 1; i < 30; i++) outline.push([lerp(-OPEN, OPEN, i / 30), arch(lerp(-OPEN, OPEN, i / 30))]);
    for (let i = 6; i >= 0; i--) outline.push([OPEN, STAGE + ((arch(OPEN) - STAGE) * i) / 6]);
    const frames = outline.map((p, i) => {
      const a = outline[Math.max(i - 1, 0)], b = outline[Math.min(i + 1, outline.length - 1)];
      const tx = b[0] - a[0], ty = b[1] - a[1];
      const l = Math.hypot(tx, ty) || 1;
      return { p: [p[0], p[1], 0], a: [0, 0, 1], b: [-ty / l, tx / l, 0] }; // b points away from the opening
    });
    G.pen({ kind: GOLD, color: GILT });
    sweep(G, frames, [[0, -0.02, GOLD], [0.3, 0.0, GOLD], [0.34, 0.1, GOLD], [0.22, 0.2, GOLD], [0.26, 0.32, GOLD], [0.22, 0.45, PANEL], [0.22, 0.85, GOLD], [0.3, 0.9, GOLD], [0.26, 1.05, GOLD], [0.08, 1.15, GOLD], [0, 1.2, -1]]);
    // a shell-like crest over the crown of the arch
    G.pen({ kind: GOLD, color: GILT });
    for (let i = 0; i < 13; i++) {
      const a = Math.PI * (i / 12);
      const c = [0, arch(0) + 1.15, 0.12];
      const r0 = 0.25, r1 = 1.3;
      const a0 = a - 0.1, a1 = a + 0.1;
      G.quad([c[0] + Math.cos(a0) * r0, c[1] + Math.sin(a0) * r0, c[2] + 0.1], [c[0] + Math.cos(a0) * r1, c[1] + Math.sin(a0) * r1 * 0.7, c[2]], [c[0] + Math.cos(a1) * r1, c[1] + Math.sin(a1) * r1 * 0.7, c[2]], [c[0] + Math.cos(a1) * r0, c[1] + Math.sin(a1) * r0, c[2] + 0.1], [0, 0, 1]);
    }
    // columns either side of the opening, carrying a cornice
    for (const s of [-1, 1]) {
      G.pen({ kind: GOLD, color: GILT });
      for (const x of [s * 7.3, s * 8.5]) {
        G.lathe(x, 0, 0.35, [[0.001, 0], [0.42, 0], [0.42, 0.5], [0.34, 0.6], [0.3, 0.75], [0.26, 0.9], [0.25, 8.6], [0.3, 8.8], [0.42, 9.1], [0.46, 9.3], [0.46, 9.5], [0.001, 9.5]], 16);
      }
      G.pen({ kind: CREAM, color: [0.85, 0.78, 0.66] });
      G.box(s * 7.9, 9.85, 0.4, 2.0, 0.7, 0.9);
      G.pen({ kind: GOLD, color: GILT });
      G.box(s * 7.9, 10.25, 0.45, 2.2, 0.14, 1.0);
      G.box(s * 7.9, 9.48, 0.45, 2.1, 0.08, 0.98);
    }
  }
  // --- balconies round the house
  const wall2 = wallPath(4.6);
  for (const t of TIERS) {
    const fp = offset(wall2, t.d);
    // the floor of the tier, stepped back in rows, each with its seats
    for (let j = 0; j < 3; j++) {
      const a = offset(wall2, t.d - j * 0.9), b = offset(wall2, Math.max(t.d - (j + 1) * 0.9, 0.05));
      const y = t.y + j * 0.32;
      G.pen({ kind: CARPET, color: [0.42, 0.08, 0.1], occ: 0.7 });
      for (let i = 0; i < a.length - 1; i++) {
        G.quad([a[i][0], y, a[i][1]], [a[i + 1][0], y, a[i + 1][1]], [b[i + 1][0], y, b[i + 1][1]], [b[i][0], y, b[i][1]], [0, 1, 0]);
        G.quad([a[i][0], y - 0.32, a[i][1]], [a[i + 1][0], y - 0.32, a[i + 1][1]], [a[i + 1][0], y, a[i + 1][1]], [a[i][0], y, a[i][1]]);
      }
      for (const [x, z, nx, nz] of along(offset(wall2, t.d - 0.55 - j * 0.9), 0.56)) {
        if (Math.abs(x) < 0.4) continue;
        seat(G, x, y, z, [nx, nz], plush, frame);
      }
    }
    // the front, and the soffit under it
    G.pen({ kind: GOLD, color: GILT });
    sweep(G, planFrames(fp, t.y), PARAPET);
    for (const end of [fp[0], fp[fp.length - 1]]) {
      G.pen({ kind: GOLD, color: GILT });
      G.box(end[0], t.y + 0.3, end[1], 0.35, 1.5, 0.35);
    }
    // lamps along the front: a gilt arm and a small shaded glass
    for (const [x, z, nx, nz] of along(fp, 2.1, 1.0)) {
      const p = [x + nx * 0.3, t.y + 0.62, z + nz * 0.3];
      G.pen({ kind: GOLD, color: GILT });
      G.tube([[x + nx * 0.14, t.y + 0.35, z + nz * 0.14], [x + nx * 0.28, t.y + 0.45, z + nz * 0.28], p], 0.018, 4);
      G.pen({ kind: LAMP, color: [1, 0.86, 0.66] });
      G.lathe(p[0], p[1], p[2], [[0.03, 0], [0.09, 0.06], [0.1, 0.14], [0.06, 0.2], [0.02, 0.22]], 8);
      lamps.push([p[0], p[1] + 0.1, p[2], 1]);
    }
  }
  // --- boxes by the stage: bow fronts on four levels, framed by drapes
  for (const s of [-1, 1]) {
    for (const y of [1.6, TIERS[0].y, TIERS[1].y, TIERS[2].y]) {
      for (const [z0, z1] of [[0.95, 2.6], [2.8, 4.45]]) {
        const path = Array.from({ length: 9 }, (_, i) => {
          const u = i / 8;
          return [s * (8.2 - 0.35 * Math.sin(Math.PI * u)), lerp(z0, z1, u)];
        });
        const pts = s > 0 ? path : path.slice().reverse();
        const fr = pts.map((p, i) => {
          const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
          const tx = b[0] - a[0], tz = b[1] - a[1];
          const l = Math.hypot(tx, tz) || 1;
          return { p: [p[0], y, p[1]], a: [-tz / l, 0, tx / l], b: [0, 1, 0] };
        });
        G.pen({ kind: GOLD, color: GILT });
        sweep(G, fr, [[-0.9, -0.42, CREAM], ...PARAPET.slice(1)]);
        G.pen({ kind: DARK, color: [0.25, 0.04, 0.05], occ: 0.5 });
        G.quad([s * 8.0, y - 0.3, z0], [s * 9.2, y - 0.3, z0], [s * 9.2, y - 0.3, z1], [s * 8.0, y - 0.3, z1], [0, 1, 0]);
        // drapes either side, and a swag over the top
        G.pen({ kind: CURTAIN, color: [0.66, 0.08, 0.1], occ: 0.85 });
        for (const first of [true, false]) {
          const [za, zb] = first ? [z0, z0 + 0.35] : [z1 - 0.35, z1];
          G.grid(6, 6, (u, v) => {
            const pull = 0.25 * v * v;
            const z = first ? lerp(za, zb + pull, u) : lerp(za - pull, zb, u);
            return [s * (8.15 + 0.05 * Math.sin(u * 18)), lerp(y + 2.55, y + 0.9, v), z, -s, 0, 0, u * 3, v];
          });
        }
        G.grid(10, 2, (u, v) => {
          const sag = 0.35 * Math.sin(Math.PI * u);
          return [s * (8.12 - 0.05 * v), y + 2.75 - v * (0.2 + sag), lerp(z0, z1, u), -s, 0, 0, u * 3, v];
        });
        const lp = [s * 8.85, y + 1.9, (z0 + z1) / 2];
        G.pen({ kind: LAMP, color: [1, 0.86, 0.66] });
        G.lathe(lp[0], lp[1], lp[2], [[0.03, 0], [0.08, 0.05], [0.08, 0.12], [0.02, 0.16]], 8);
        lamps.push([lp[0], lp[1] + 0.08, lp[2], 0.7]);
      }
      G.pen({ kind: CREAM, color: [0.85, 0.78, 0.66] });
      G.box(s * 8.7, y - 0.5, 2.7, 1.2, 0.2, 3.6);
    }
    G.pen({ kind: GOLD, color: GILT });
    for (const z of [0.85, 2.7, 4.55]) G.box(s * 8.05, (CEIL - 0.5) / 2, z, 0.25, CEIL - 0.5, 0.25);
  }
  // wall lamps in the stalls
  for (const [x, z, nx, nz] of along(wallPath(4.6), 3.2, 1.6)) {
    const p = [x + nx * 0.25, 2.6 + rake(z), z + nz * 0.25];
    G.pen({ kind: GOLD, color: GILT });
    G.tube([[x, p[1] - 0.25, z], [p[0], p[1] - 0.1, p[2]], p], 0.02, 4);
    G.pen({ kind: LAMP, color: [1, 0.86, 0.66] });
    G.lathe(p[0], p[1], p[2], [[0.03, 0], [0.09, 0.06], [0.1, 0.14], [0.06, 0.2], [0.02, 0.22]], 8);
    lamps.push([p[0], p[1] + 0.1, p[2], 0.8]);
  }
  // --- the stalls: rows on arcs round the middle of the stage, an aisle down the middle
  for (let k = 0; k < 13; k++) {
    const R = 9.0 + 0.95 * k;
    const n = Math.floor((R * 1.3) / 0.56);
    for (let i = -n; i <= n; i++) {
      const a = (i + 0.5 * (k % 2)) * (0.56 / R);
      const x = Math.sin(a) * R, z = -4 + Math.cos(a) * R;
      if (Math.abs(x) < 0.7 || Math.abs(x) > halfWidth(z) - 1.3 || z < PIT + 0.8) continue;
      seat(G, x, rake(z), z, [-Math.sin(a), -Math.cos(a)], plush, frame);
    }
  }
  // the pit rail
  G.pen({ kind: VELVET, color: [0.5, 0.06, 0.08], occ: 0.8 });
  G.grid(24, 2, (u, v) => [lerp(-OPEN - 0.8, OPEN + 0.8, u), lerp(-1.3, 0.95, v), PIT, 0, 0, 1]);
  G.pen({ kind: GOLD, color: [1, 0.8, 0.5] });
  G.box(0, 1.0, PIT, 2 * OPEN + 1.6, 0.06, 0.08);
  for (let x = -OPEN - 0.7; x <= OPEN + 0.71; x += 1.4) G.box(x, 0.5, PIT + 0.02, 0.05, 1.0, 0.05);
  G.pen({ kind: DARK, color: [0.08, 0.06, 0.06], occ: 0.4 });
  G.grid(8, 2, (u, v) => [lerp(-OPEN - 0.8, OPEN + 0.8, u), -1.3, lerp(APRON, PIT, v), 0, 1, 0]);
  // --- the chandelier
  {
    const [cx, cy, cz] = CHAND;
    G.pen({ kind: GOLD, color: [1, 0.8, 0.48] });
    G.tube([[cx, CEIL + DOME.rise, cz], [cx, cy + 1.4, cz]], 0.04, 5);
    G.lathe(cx, cy, cz, [[0.001, -0.9], [0.12, -0.7], [0.18, -0.3], [0.12, 0.1], [0.25, 0.25], [0.14, 0.4], [0.1, 1.2], [0.2, 1.3], [0.001, 1.45]], 12);
    for (const [r, y, n] of [[1.45, 0.0, 16], [1.0, 0.55, 12], [0.6, 1.0, 8]]) {
      G.pen({ kind: GOLD, color: [1, 0.8, 0.48] });
      G.tube(Array.from({ length: 33 }, (_, i) => [cx + Math.cos((i / 32) * TAU) * r, cy + y, cz + Math.sin((i / 32) * TAU) * r]), 0.03, 4);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU;
        const px = cx + Math.cos(a) * r, pz = cz + Math.sin(a) * r;
        G.pen({ kind: GOLD, color: [1, 0.8, 0.48] });
        G.tube([[cx + Math.cos(a) * 0.15, cy + y - 0.2, cz + Math.sin(a) * 0.15], [cx + Math.cos(a) * r * 0.6, cy + y - 0.25, cz + Math.sin(a) * r * 0.6], [px, cy + y, pz]], 0.018, 3);
        G.lathe(px, cy + y, pz, [[0.04, 0], [0.05, 0.03], [0.02, 0.05]], 6);
        G.pen({ kind: LAMP, color: [1, 0.9, 0.72] });
        G.lathe(px, cy + y + 0.05, pz, [[0.015, 0], [0.035, 0.06], [0.03, 0.12], [0.001, 0.15]], 6);
      }
    }
    // the crystal: hanging drops
    G.pen({ kind: LAMP, color: [0.9, 0.92, 1.0] });
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * TAU;
      const r = 1.42 - 0.2 * (i % 3);
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      for (let j = 0; j < 3; j++) {
        const y = cy - 0.1 - j * 0.16 - (i % 2) * 0.08;
        G.quad([x - 0.02, y, z], [x, y - 0.06, z], [x + 0.02, y, z], [x, y + 0.06, z], [Math.cos(a), 0, Math.sin(a)]);
      }
    }
  }
}

// ------------------------------------------------------------------------------------- the stage

function stage(G, rng) {
  G.pen({ kind: BOARDS, color: [0.5, 0.36, 0.24] });
  G.grid(18, 28, (u, v) => {
    const x = lerp(-9, 9, u), z = lerp(APRON, -12, v);
    return [x, STAGE, z, 0, 1, 0, x, z];
  });
  // the front of the stage and its footlights
  G.pen({ kind: WOOD, color: [0.2, 0.1, 0.06], occ: 0.6 });
  G.grid(24, 2, (u, v) => {
    const x = lerp(-OPEN - 0.8, OPEN + 0.8, u);
    return [x, lerp(-1.3, STAGE, v), APRON, 0, 0, 1];
  });
  G.pen({ kind: IRON, color: [0.15, 0.14, 0.12] });
  G.box(0, STAGE + 0.06, APRON - 0.2, 2 * OPEN - 0.6, 0.12, 0.3);
  // wings, borders, the back wall
  G.pen({ kind: DARK, color: [0.06, 0.06, 0.07], occ: 0.7 });
  for (const z of [-2.6, -5.6, -8.6]) {
    for (const s of [-1, 1]) G.grid(4, 4, (u, v) => [s * lerp(5.4, 8.6, u), lerp(STAGE, 9.8, v), z + 0.06 * Math.sin(u * 22), 0, 0, 1]);
    G.grid(16, 1, (u, v) => [lerp(-8.6, 8.6, u), lerp(8.4, 10, v), z + 0.4 + 0.05 * Math.sin(u * 60), 0, 0, 1]);
  }
  G.pen({ kind: BRICK, color: [0.42, 0.3, 0.24], occ: 0.8 });
  G.grid(12, 8, (u, v) => [lerp(-9, 9, u), lerp(STAGE, 16, v), -12, 0, 0, 1]);
  for (const s of [-1, 1]) G.grid(8, 8, (u, v) => [s * 9, lerp(STAGE, 16, v), lerp(-12, 0, u), -s, 0, 0]);
  G.pen({ kind: DARK, color: [0.05, 0.05, 0.06], occ: 0.4 });
  G.grid(6, 6, (u, v) => [lerp(-9, 9, u), 16, lerp(-12, 0, v), 0, -1, 0]);
  // scenery flats leaning on the back wall: canvas backs on wooden battens
  for (const [x, w, h, lean] of [[-6.4, 1.6, 5.2, 0.35], [-4.6, 1.4, 4.6, 0.3], [4.8, 1.8, 5.6, 0.4], [6.7, 1.2, 4.2, 0.3]]) {
    const z0 = -11.95 + lean;
    const P = (dx, y) => [x + dx, STAGE + y, z0 - (lean * y) / h];
    G.pen({ kind: CREAM, color: [0.62, 0.58, 0.5], occ: 0.7 });
    G.quad(P(-w / 2, 0), P(w / 2, 0), P(w / 2, h), P(-w / 2, h), [0, lean / h, 1]);
    G.pen({ kind: WOOD, color: [0.42, 0.3, 0.18], occ: 0.7 });
    for (const y of [0.05, h * 0.5, h - 0.05]) G.box(x, STAGE + y, z0 - (lean * y) / h + 0.03, w, 0.07, 0.04);
    for (const dx of [-w / 2 + 0.04, w / 2 - 0.04]) G.tube([[x + dx, STAGE, z0 + 0.03], [x + dx, STAGE + h, z0 - lean + 0.03]], 0.035, 4);
  }
  // fly bars with a few lanterns
  G.pen({ kind: IRON, color: [0.12, 0.12, 0.12] });
  for (const z of [-1.2, -4.2, -7.2]) {
    G.tube([[-8, 9.0, z], [8, 9.0, z]], 0.03, 5);
    for (let i = 0; i < 6; i++) {
      const x = -6 + i * 2.4 + rng.range(-0.3, 0.3);
      G.tube([[x, 9.0, z], [x, 8.75, z]], 0.02, 3);
      G.lathe(x, 8.4, z + 0.1, [[0.001, 0.0], [0.13, 0.02], [0.15, 0.4], [0.1, 0.45], [0.001, 0.45]], 10);
    }
  }
}

// The house curtain: open (two drapes tied back) or closed. Folds are a sum of waves across it.
function curtain(G, P) {
  G.pen({ kind: CURTAIN, color: [0.7, 0.07, 0.09], occ: 1 });
  const fold = (x, y) => 0.11 * Math.sin(x * 4.1 + Math.sin(x * 1.3) * 1.5) + 0.05 * Math.sin(x * 9.7 + 1.0) + 0.02 * Math.sin(x * 21.0 + y * 0.3);
  const top = 9.7;
  if (P.curtain === 'closed') {
    for (const s of [-1, 1]) {
      const zc = (x, y) => -0.4 + fold(x, y) * (1.5 + 0.4 * (1 - (y - STAGE) / (top - STAGE)));
      G.grid(90, 10, (u, v) => {
        const x = s * lerp(0.05, OPEN + 0.3, u);
        const y = lerp(STAGE, top, v);
        const e = 0.01;
        return [x, y, zc(x, y), -(zc(x + e, y) - zc(x - e, y)) / (2 * e), -(zc(x, y + e) - zc(x, y - e)) / (2 * e), 1, x, y];
      });
    }
  } else {
    for (const s of [-1, 1]) {
      G.pen({ kind: CURTAIN, color: [0.7, 0.07, 0.09] });
      // gathered to a narrow waist at the tie, flaring below and above
      const tie = 3.4;
      const drape = (u, y) => {
        const w = y < tie ? lerp(1.45, 0.55, smoothstep(STAGE, tie, y)) : lerp(0.55, 2.0, smoothstep(tie, top, y) ** 0.7);
        return [s * (OPEN + 0.25 - u * w), -0.4 + fold(u * 6.5, y) * (y < tie ? 1.1 : 0.8) * (0.6 + 0.4 * w)];
      };
      G.grid(40, 18, (u, v) => {
        const y = lerp(STAGE, top, v);
        const [x, z] = drape(u, y);
        const [xa, za] = drape(u + 0.005, y), [xb, zb] = drape(u - 0.005, y);
        const tx = xa - xb, tz = za - zb;
        return [x, y, z, -tz, 0, tx, u * 6.5, y];
      });
      G.pen({ kind: GOLD, color: GILT });
      G.tube(Array.from({ length: 9 }, (_, i) => {
        const a = (i / 8) * Math.PI;
        return [s * (OPEN - 0.05 + Math.cos(a) * 0.32), 3.4 + Math.sin(a) * 0.05, -0.4 + Math.sin(a) * 0.25];
      }), 0.04, 5);
      G.lathe(s * (OPEN - 0.15), 2.7, -0.2, [[0.03, 0.6], [0.06, 0.45], [0.09, 0.08], [0.001, 0]], 8);
    }
  }
  // the valance: swags with a gold fringe
  G.pen({ kind: CURTAIN, color: [0.64, 0.06, 0.08] });
  const swags = 5;
  G.grid(100, 4, (u, v) => {
    const x = lerp(-OPEN - 0.4, OPEN + 0.4, u);
    const k = Math.abs(Math.sin(Math.PI * swags * u));
    return [x, lerp(top + 0.6, 9.1, v) - v * k * 0.35, -0.25 + 0.15 * k * v, 0, 0, 1, u * 20, v];
  });
  G.pen({ kind: GOLD, color: GILT });
  G.grid(100, 1, (u, v) => {
    const x = lerp(-OPEN - 0.4, OPEN + 0.4, u);
    const k = Math.abs(Math.sin(Math.PI * swags * u));
    return [x, 9.1 - k * 0.35 - v * 0.16, -0.25 + 0.15 * k + 0.02, 0, 0, 1, u * 400, v];
  });
}

function ghostLight(G, at) {
  const [x, y, z] = at;
  G.pen({ kind: IRON, color: [0.14, 0.14, 0.13] });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.4;
    G.tube([[x + Math.cos(a) * 0.35, y + 0.02, z + Math.sin(a) * 0.35], [x, y + 0.25, z]], 0.018, 4);
  }
  G.tube([[x, y + 0.2, z], [x, y + 1.72, z]], 0.022, 6);
  // a wire cage round the bulb
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    G.tube(Array.from({ length: 7 }, (_, k) => {
      const t = (k / 6) * Math.PI;
      return [x + Math.cos(a) * Math.sin(t) * 0.11, y + 1.86 - Math.cos(t) * 0.11, z + Math.sin(a) * Math.sin(t) * 0.11];
    }), 0.004, 3);
  }
  G.pen({ kind: BULB, color: [1, 0.95, 0.85] });
  G.lathe(x, y + 1.73, z, [[0.02, 0], [0.04, 0.03], [0.065, 0.1], [0.055, 0.16], [0.001, 0.19]], 10);
}

// A wooden chair and a stepladder, left on stage after a rehearsal.
function props(G) {
  G.pen({ kind: WOOD, color: [0.4, 0.26, 0.15] });
  const [x, z] = [-2.2, -3.4];
  G.box(x, STAGE + 0.45, z, 0.45, 0.05, 0.45);
  for (const [dx, dz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) G.box(x + dx, STAGE + 0.22, z + dz, 0.04, 0.45, 0.04);
  for (const dx of [-0.2, 0.2]) G.box(x + dx, STAGE + 0.75, z - 0.2, 0.04, 0.6, 0.04);
  G.box(x, STAGE + 0.95, z - 0.2, 0.44, 0.12, 0.03);
  const [lx, lz] = [3.4, -6.0];
  for (const s of [-1, 1]) {
    G.tube([[lx - 0.3, STAGE, lz + s * 0.4], [lx, STAGE + 2.2, lz + s * 0.22]], 0.03, 4);
    G.tube([[lx + 0.4, STAGE, lz + s * 0.4], [lx, STAGE + 2.2, lz + s * 0.22]], 0.03, 4);
  }
  for (let i = 1; i < 6; i++) {
    const t = i / 6;
    G.box(lx - 0.3 * (1 - t), STAGE + 2.2 * t, lz, 0.08, 0.03, 0.4 + 0.36 * (1 - t));
  }
}

// ------------------------------------------------------------------------------------- shaders

const f = (x) => Number(x).toFixed(4);

const VERT = /* glsl */ `
attribute vec3 aCol;
attribute vec4 aInfo;
attribute vec2 aUv;
attribute vec3 aHouse;
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec4 vI;
varying vec2 vU;
varying vec3 vH;
void main() {
  vP = position;
  vN = normal;
  vC = aCol;
  vI = aInfo;
  vU = aUv;
  vH = aHouse;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const LIGHT_GLSL = /* glsl */ `
uniform float uTime;
uniform vec3 uSpotPos;
uniform vec3 uSpotDir;
uniform vec3 uSpot;
uniform vec2 uSpotCone;    // cosines: edge, full
uniform vec3 uWashPos[3];
uniform vec3 uWashDir[3];
uniform vec3 uWash[3];
uniform vec3 uGhostPos;
uniform vec3 uGhost;
uniform vec3 uChand;
uniform ivec2 uN;          // washes; not a constant, so no driver unrolls the loop
const vec3 CHAND = vec3(${CHAND.map(f).join(', ')});

float cone(vec3 p, vec3 o, vec3 d, vec2 c, float soft) {
  vec3 v = p - o;
  float l = max(length(v), 1e-3);
  return smoothstep(c.x - soft, c.y, dot(v, d) / l);
}

// light arriving at p from the follow-spot and the washes (no falloff: they are focused)
vec3 beams(vec3 p, float soft) {
  vec3 e = uSpot * cone(p, uSpotPos, uSpotDir, uSpotCone, soft * 0.0015);
  for (int i = 0; i < uN.x; i++) e += uWash[i] * cone(p, uWashPos[i], uWashDir[i], vec2(0.88, 0.95), soft * 0.03) * (0.75 + 0.25 * dsNoise(p.xz * 0.9 + float(i) * 7.0));
  return e;
}
`;

const FRAG = /* glsl */ `
uniform vec3 uAmb;
uniform float uHouse;
uniform vec4 uHaze;
uniform sampler2D uAirTex;
uniform vec2 uRes;
uniform float uClosed;
uniform vec3 uBounce;      // the lit curtain's glow, thrown back into the dark house
varying vec3 vP;
varying vec3 vN;
varying vec3 vC;
varying vec4 vI;
varying vec2 vU;
varying vec3 vH;

float sq(float x) { return x * x; }

// a point light, with a little wrap
vec3 point(vec3 p, vec3 n, vec3 at, vec3 c, float soft, float wrap, out vec3 l) {
  vec3 d = at - p;
  float d2 = dot(d, d);
  l = d * inversesqrt(d2 + 1e-4);
  return c * clamp(dot(n, l) * (1.0 - wrap) + wrap, 0.0, 1.0) / (soft + d2);
}

// Carved gilding, as a height (0 to 1) on a moulding: x along it, t across it and w its width (m),
// k which segment of the moulding. Narrow ones are beads; wide ones alternate egg-and-dart and leaves.
float carving(float x, float t, float w, float k) {
  float u = clamp(t / max(w, 1e-3), 0.0, 1.0);
  float across = sin(3.14159 * u);
  if (w < 0.08) {
    float c = fract(x / 0.045) - 0.5;
    float bead = sqrt(max(1.0 - sq(c / 0.34) - sq(u - 0.5) * 4.0, 0.0));
    float reel = sqrt(max(1.0 - sq((abs(c) - 0.43) / 0.07), 0.0)) * 0.55 * across;
    return max(bead, reel);
  }
  if (mod(k, 2.0) < 1.0) {
    // egg and dart
    float c = (fract(x / 0.12) - 0.5) * 0.12;
    float y = (u - 0.52) * w;
    float egg = 1.0 - sq(c / 0.04) - sq(y / (w * 0.36));
    float shell = 1.0 - smoothstep(0.0, 0.12, abs(1.0 - sq(c / 0.05) - sq(y / (w * 0.44))));
    float dart = (1.0 - smoothstep(0.002, 0.006, abs(abs(c) - 0.06) - max(0.4 - u, 0.0) * 0.02)) * smoothstep(0.1, 0.4, u) * (1.0 - smoothstep(0.7, 0.85, u));
    return max(max(sqrt(max(egg, 0.0)), shell * 0.6), dart * 0.8) * (0.3 + 0.7 * across) + 0.15 * across;
  }
  // a run of acanthus leaves, leaning along the moulding, each with a vein down its middle
  float c = fract(x / 0.1 + u * 0.35) - 0.5;
  float leaf = max(1.0 - sq(c / 0.42), 0.0) * pow(across, 0.6);
  float vein = 1.0 - smoothstep(0.0, 0.05, abs(c));
  float lobes = 0.75 + 0.25 * cos(u * 18.0 + c * 6.0);
  return leaf * lobes * (1.0 - 0.35 * vein);
}

// The frieze on the front of a balcony: moulded panels, each framed by a bead, with a garland swung
// between two rosettes. x along, t up from the bottom, w the frieze's height (m).
float frieze(float x, float t, float w) {
  float c = (fract(x / 1.05) - 0.5) * 1.05;
  float d = max(abs(c) - 0.46, max(0.06 - t, t - (w - 0.06)));
  float frame = sqrt(max(1.0 - sq((d + 0.016) / 0.012), 0.0));
  float top = w - min(0.12, w * 0.25);
  float s = clamp((c + 0.36) / 0.72, 0.0, 1.0);
  float ys = top - w * 0.42 * sin(3.14159 * s);
  float thick = (0.018 + 0.02 * sin(3.14159 * s)) * step(abs(c), 0.36);
  float gar = sqrt(max(1.0 - sq((t - ys) / max(thick, 1e-3)), 0.0)) * (0.78 + 0.22 * sin(s * 80.0 + t * 40.0));
  vec2 ro = vec2(abs(c) - 0.39, t - top);
  float r = length(ro);
  float rose = sqrt(max(1.0 - sq(r / 0.04), 0.0)) * (0.7 + 0.3 * cos((r < 1e-4 ? 0.0 : atan(ro.y, ro.x)) * 8.0));
  return max(max(frame, gar), rose);
}

// tilt the normal by a height painted on the surface (bump mapping from screen derivatives)
vec3 bump(vec3 n, float h) {
  vec3 dpx = dFdx(vP), dpy = dFdy(vP);
  float hx = dFdx(h), hy = dFdy(h);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 m = abs(det) * n - (hx * r1 + hy * r2) * sign(det);
  return dot(m, m) > 1e-24 ? normalize(m) : n;
}

float ggx(vec3 n, vec3 v, vec3 l, float rough) {
  vec3 h = normalize(l + v + vec3(0.0, 1e-4, 0.0));
  float a2 = sq(max(rough * rough, 0.004));
  float nh = max(dot(n, h), 0.0);
  return min(a2 / (3.14159 * sq(nh * nh * (a2 - 1.0) + 1.0)), 60.0) * max(dot(n, l), 0.0);
}

void main() {
  int kind = int(vI.x + 0.5);
  vec3 toEye = cameraPosition - vP;
  float dist = length(toEye);
  vec3 v = toEye / dist;
  vec3 rd = -v;
  vec3 n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  vec3 base = vC * vC;
  float occ = vI.y;
  float rough = 0.8;
  float metal = 0.0;
  float sheen = 0.0;
  vec2 uv = vU;
  vec3 col;
  // carved relief: its height, and the tilt it gives the normal (worked out here, outside the
  // branches, where screen derivatives hold)
  float fw = fwidth(uv.x) + 1e-5;
  float seg = floor(uv.y / 10.0 + 1e-3);
  float acr = uv.y - seg * 10.0;
  float h = 0.0;
  float fade = 0.0;
  float depth = 0.0;
  if (kind == ${CARVED}) {
    h = carving(uv.x, acr, vI.w, seg);
    fade = 1.0 - smoothstep(0.006, 0.02, fw);
    depth = 0.012;
  } else if (kind == ${PANEL}) {
    h = frieze(uv.x, acr, vI.w);
    fade = 1.0 - smoothstep(0.008, 0.03, fw);
    depth = 0.01;
  }
  n = bump(n, h * fade * depth);

  if (kind == ${LAMP}) {
    col = base * (uHouse * 5.0 + 0.05);
  } else if (kind == ${BULB}) {
    col = uGhost * 4.0 + base * 0.05;
  } else {
    if (kind == ${GOLD} || kind == ${CARVED}) {
      // gilding: burnished, worn a little here and there; carved work is dark in its hollows
      float wear = dsNoise3(vP * 1.7);
      base = vec3(0.92, 0.58, 0.2) * (0.9 + 0.1 * wear) * (0.96 + 0.08 * dsNoise3(vP * 60.0));
      metal = 1.0;
      rough = 0.32 + 0.1 * wear;
      if (kind == ${CARVED}) {
        base *= mix(1.0, 0.45 + 0.6 * h, fade);
        occ *= mix(1.0, 0.55 + 0.45 * h, fade);
        rough = mix(rough, 0.22 + 0.25 * (1.0 - h), fade);
      }
    } else if (kind == ${VELVET} || kind == ${CURTAIN}) {
      base *= 0.85 + 0.25 * dsNoise3(vP * 31.0);
      if (kind == ${CURTAIN}) {
        base *= 0.9 + 0.12 * sin(uv.x * 120.0) * sin(uv.y * 3.0);
        base *= mix(0.8, 1.0, smoothstep(${f(STAGE)}, ${f(STAGE + 2)}, vP.y));
      }
      sheen = 1.0;
      rough = 0.9;
    } else if (kind == ${PANEL}) {
      // cream panels framed by gilt beads, with garlands and rosettes in relief
      metal = smoothstep(0.02, 0.2, h);
      base = mix(vec3(0.72, 0.62, 0.48) * (0.9 + 0.1 * dsNoise3(vP * 3.0)), vec3(0.92, 0.58, 0.2) * (0.5 + 0.55 * h), metal);
      occ *= 0.75 + 0.25 * mix(1.0, h, metal);
      rough = mix(0.7, 0.3, metal);
    } else if (kind == ${WALL}) {
      // red silk damask: a repeating flower in a lattice, a shade off the ground
      vec2 g = abs(vN.z) > 0.9 ? vP.xy * 1.6 : vec2(atan(vP.x, vP.z - 9.0) * 6.0, vP.y * 1.6);
      vec2 c = fract(g) - 0.5;
      vec2 c2 = fract(g + 0.5) - 0.5;
      float petals = 0.5 + 0.5 * cos((length(c) < 0.02 ? 0.0 : atan(c.y, c.x)) * 5.0);
      float m = max((1.0 - smoothstep(0.2, 0.3, length(c * vec2(1.0, 0.7)))) * petals, 1.0 - smoothstep(0.06, 0.12, length(c2)));
      base = mix(vec3(0.32, 0.03, 0.05), vec3(0.45, 0.06, 0.07), m);
      sheen = 0.4;
      rough = mix(0.8, 0.45, m);
    } else if (kind == ${CREAM}) {
      base *= 0.85 + 0.15 * dsNoise3(vP * 2.0);
      vec2 g = fract(vec2(uv.x * 0.8, uv.y * 0.9)) - 0.5;
      base *= 0.9 + 0.1 * (1.0 - smoothstep(0.38, 0.42, max(abs(g.x), abs(g.y))));
    } else if (kind == ${CEILK}) {
      vec2 g = vec2(uv.x * 0.9, uv.y * 5.093);
      vec2 c = fract(g) - 0.5;
      float edge = smoothstep(0.38, 0.45, max(abs(c.x), abs(c.y)));
      base = mix(vec3(0.75, 0.68, 0.55), vec3(1.0, 0.72, 0.32), edge);
      metal = edge;
      rough = mix(0.8, 0.4, edge);
      base *= 0.75 + 0.25 * (1.0 - smoothstep(0.3, 0.42, max(abs(c.x), abs(c.y))));
    } else if (kind == ${DOMEK}) {
      // the painted dome: a sky with clouds in the middle, gilt ribs and a garlanded rim
      float r = uv.x / ${f(DOME.r)};
      float a = uv.y;
      vec2 q = vec2(cos(a), sin(a)) * r;
      vec3 sky = mix(vec3(0.55, 0.72, 0.85), vec3(0.85, 0.75, 0.6), smoothstep(0.1, 0.8, r));
      float cl = dsFbm(q * 3.0 + 7.0);
      sky = mix(sky, vec3(1.0, 0.94, 0.86), smoothstep(0.45, 0.75, cl) * (1.0 - smoothstep(0.7, 0.85, r)));
      float figs = smoothstep(0.62, 0.7, dsNoise(q * 9.0 + 3.0)) * smoothstep(0.35, 0.5, r) * (1.0 - smoothstep(0.7, 0.75, r));
      sky = mix(sky, vec3(0.95, 0.72, 0.6), figs * 0.6);
      float rib = 1.0 - smoothstep(0.02, 0.035, abs(fract(a / 6.28318 * 12.0 + 0.5) - 0.5) / max(r, 0.15) * 0.6);
      float ring = smoothstep(0.78, 0.8, r) * (1.0 - smoothstep(0.86, 0.88, r));
      float rim = smoothstep(0.88, 0.9, r);
      vec3 c = mix(sky, vec3(0.38, 0.06, 0.06), rim);
      float gar = smoothstep(0.75, 0.95, sin(a * 48.0) * 0.5 + 0.5) * smoothstep(0.91, 0.93, r) * (1.0 - smoothstep(0.96, 0.98, r));
      float gm = max(max(rib * step(0.12, r) * (1.0 - rim), ring), gar);
      base = mix(c * c, vec3(1.0, 0.72, 0.32), gm);
      metal = gm;
      rough = mix(0.9, 0.35, gm);
    } else if (kind == ${CARPET}) {
      vec2 g = uv * 2.2;
      float pat = smoothstep(0.3, 0.5, abs(sin(g.x * 3.0) * sin(g.y * 3.0)));
      base = mix(vec3(0.3, 0.04, 0.05), vec3(0.42, 0.12, 0.06), pat * 0.5) * (0.85 + 0.3 * dsNoise(vP.xz * 9.0));
      rough = 1.0;
    } else if (kind == ${BOARDS}) {
      float w = 0.14;
      float b = floor(vP.x / w);
      float h = dsHash12(vec2(b, 3.0));
      float along = vP.z / (2.2 + h * 1.4) + h * 7.0;
      float k = dsHash12(vec2(floor(along), b));
      float px = fwidth(vP.x) + 1e-4;
      float gap = 1.0 - smoothstep(0.003, 0.006 + px, (0.5 - abs(fract(vP.x / w) - 0.5)) * w);
      base *= (0.65 + 0.5 * k) * (0.8 + 0.4 * dsNoise(vec2(vP.x * 40.0, vP.z * 1.5)));
      base *= 1.0 - gap * 0.7;
      // black paint wearing through, and old tape marks
      base = mix(base, vec3(0.03), smoothstep(0.35, 0.65, dsNoise(vP.xz * 0.5)) * 0.55);
      float tape = (1.0 - smoothstep(0.02, 0.025, abs(fract(vP.x * 0.31 + 0.13) - 0.5) * 3.2)) * step(0.82, dsHash12(floor(vP.xz * 0.5)));
      base = mix(base, vec3(0.75, 0.7, 0.55), tape * 0.6);
      rough = 0.55;
    } else if (kind == ${BRICK}) {
      vec2 g = vec2(abs(vN.x) > 0.5 ? vP.z : vP.x, vP.y) / vec2(0.23, 0.075);
      float line = floor(g.y);
      g.x += 0.5 * mod(line, 2.0);
      vec2 fr = fract(g) - 0.5;
      float h = dsHash12(vec2(floor(g.x), line));
      float gap = 1.0 - smoothstep(0.4, 0.46, max(abs(fr.x), abs(fr.y) * 0.8));
      base *= (0.6 + 0.6 * h) * (0.4 + 0.6 * gap) * (0.6 + 0.5 * dsNoise(vP.xy * 0.4));
    } else if (kind == ${WOOD}) {
      base *= 0.75 + 0.35 * dsNoise3(vP * vec3(30.0, 3.0, 30.0));
      rough = 0.45;
    } else if (kind == ${IRON}) {
      rough = 0.5;
      metal = 0.5;
    }

    // ---- light: the house lamps (added up at load), the chandelier, the ghost light and the beams
    float under = vI.z; // the chandelier's light, past the balconies
    vec3 E = uAmb * (0.5 + 0.5 * n.y) * occ * mix(0.55, 1.0, under) + vH * uHouse * occ;
    vec3 lc, lg;
    vec3 chand = point(vP, n, CHAND, uChand, 1.2, 0.2, lc);
    vec3 ghost = point(vP, n, uGhostPos, uGhost, 0.02, 0.05, lg);
    // the closed curtain hides the stage from the house, and the other way round
    float side = uClosed > 0.5 ? step(-0.75, vP.z) : 1.0;
    E += (chand * occ * under + ghost) * side;
    vec3 lt;
    E += point(vP, n, vec3(0.3, 3.4, 0.2), uBounce, 6.0, 0.45, lt) * occ * step(0.0, vP.z) * mix(0.6, 1.0, under);
    vec3 b = beams(vP + n * 0.05, 0.0);
    vec3 lb = normalize(uSpotPos - vP);
    E += b * max(dot(n, lb), 0.0);
    float face = clamp(dot(n, v), 0.0, 1.0);
    if (sheen > 0.0) E *= mix(1.0, mix(0.55, 1.6, sq(1.0 - face)), sheen);
    col = base * E * (1.0 - metal);
    // gold mirrors the warm room, and the lights' highlights
    // what it mirrors: bright above (lamps, the lit ceiling), dark red below
    vec3 rr = reflect(rd, n);
    vec3 env = (vH * uHouse * 1.2 + uAmb * 0.7 + uChand * 0.025) * mix(0.25, 1.5, smoothstep(-0.5, 0.7, rr.y)) * (0.8 + 0.4 * smoothstep(0.2, 0.9, abs(rr.x)));
    col += base * metal * (env * occ + E * 0.15);
    vec3 spec = uChand * under * ggx(n, v, lc, rough) / (1.2 + dot(CHAND - vP, CHAND - vP)) + uGhost * ggx(n, v, lg, rough) / (0.02 + dot(uGhostPos - vP, uGhostPos - vP)) + b * ggx(n, v, lb, rough);
    col += spec * mix(vec3(0.04), base, metal) * 0.8;
  }

  // ---- the air: dust lit by the house, the shafts from the small picture, glows round the lamps
  float hz = 1.0 - exp(-dist * uHaze.a);
  col = mix(col, uHaze.rgb * (0.4 + uHouse), hz);
  vec2 px = 1.0 / vec2(textureSize(uAirTex, 0));
  vec2 q = gl_FragCoord.xy / uRes;
  vec4 a = 0.25 * (texture2D(uAirTex, q + px * vec2(-0.5, -0.5)) + texture2D(uAirTex, q + px * vec2(0.5, -0.5)) + texture2D(uAirTex, q + px * vec2(-0.5, 0.5)) + texture2D(uAirTex, q + px * vec2(0.5, 0.5)));
  col += a.rgb * clamp(dist / max(a.a * 100.0, 0.5), 0.0, 1.0);
  {
    vec3 w = uGhostPos - cameraPosition;
    float s = clamp(dot(w, rd), 0.0, dist);
    vec3 o = w - rd * s;
    col += uGhost * 0.004 / (0.01 + dot(o, o) * 3.0);
    w = CHAND - cameraPosition;
    s = clamp(dot(w, rd), 0.0, dist);
    o = w - rd * s;
    col += uChand * 0.005 / (0.2 + dot(o, o) * 2.0);
  }
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

const AIR_VS = /* glsl */ `
varying vec3 vP;
void main() {
  vP = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const AIR_FS = /* glsl */ `
uniform float uDust;
varying vec3 vP;
void main() {
  vec3 rd = vP - cameraPosition;
  float dist = max(length(rd), 1e-3);
  rd /= dist;
  const int STEPS = ${LITE ? 16 : 26};
  float far = min(dist, 40.0);
  float dt = far / float(STEPS);
  float j = fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    vec3 p = cameraPosition + rd * (dt * (float(i) + j));
    float dust = 0.45 + 1.1 * dsNoise3(p * 0.7 + vec3(uTime * 0.03, -uTime * 0.02, 0.0)) * dsNoise3(p * 2.1 - uTime * 0.05);
    // nothing below the stage or the floor of the house
    float above = step(p.z < ${f(APRON)} ? ${f(STAGE)} : 0.0, p.y);
    sum += beams(p, 1.0) * dust * above;
  }
  // the spot is seen best looking back along it, the washes from anywhere
  float back = max(dot(rd, -uSpotDir), 0.0);
  gl_FragColor = vec4(sum * dt * uDust * 0.004 * (1.0 + 1.5 * back * back * back * back), far / 100.0);
}`;

// Dust motes, seen only where a beam catches them.
const MOTE_VS = /* glsl */ `
attribute vec4 aSeed;
uniform float uScale;
varying vec3 vCol;
void main() {
  float h = aSeed.w;
  vec3 p = vec3(-7.0, ${f(STAGE)}, -7.0) + aSeed.xyz * vec3(14.0, 11.0, 24.0);
  p += vec3(sin(uTime * 0.05 + h * 40.0), 0.5 * sin(uTime * 0.03 + h * 17.0), cos(uTime * 0.04 + h * 23.0)) * 0.6;
  p.y = ${f(STAGE)} + mod(p.y - ${f(STAGE)} - uTime * 0.015, 11.0);
  float tw = 0.6 + 0.4 * sin(uTime * (0.7 + h) + h * 60.0);
  vCol = beams(p, 0.0) * 0.05 * tw;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uScale * 0.012 / -mv.z, 1.0, 3.0);
}`;
const MOTE_FS = /* glsl */ `
varying vec3 vCol;
void main() {
  float a = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - 0.5));
  if (a < 0.01 || dot(vCol, vCol) < 1e-7) discard;
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

// ------------------------------------------------------------------------------------- the scene

export default {
  id: 'empty-theatre',
  title: 'Empty Theatre',
  subtitle: 'Red velvet, gold and one light left burning on the stage',
  swatch: ['#7a1020', '#e0b050'],
  seed: 8,

  build({ scene, atmo, rng, camera, addUpdater }) {
    const name = rng.pick(['spot', 'house', 'ghost', 'rehearsal']);
    const P = MOODS[name];
    const view = rng.pick(['stalls', 'stalls', 'box']);
    const tall = smoothstep(1.3, 0.6, camera.aspect);
    // never seen, but a hairline gap may show it
    atmo.set({ zenith: '#000000', horizon: '#000000', ground: '#000000', horizonGlow: 0, glow: [0, 8, 0, 0.1], sunColor: '#000000' });

    const G = makeGeo();
    const lamps = [];
    house(G, P, rng, lamps);
    stage(G, rng);
    curtain(G, P);
    const ghostAt = P.curtain === 'closed' ? [0.5, STAGE, 0.9] : [0.9, STAGE, -1.6];
    ghostLight(G, ghostAt);
    if (P.props) props(G);
    const eye = view === 'box' ? [-7.95, TIERS[1].y + 1.8, 3.62] : [0, 2.4, 16.5];
    const geometry = G.geometry({ eye, back: (k) => (k === CEILK || k === DOMEK ? 500 : k === CARPET || k === BOARDS ? 200 : 0) });

    // add up the house lamps at every corner, once: each lamp and the chandelier, soft; the only
    // shadows are the balconies', for whatever lies under them (the chandelier's goes in aInfo.z)
    {
      const pos = geometry.attributes.position.array;
      const nor = geometry.attributes.normal.array;
      const info = geometry.attributes.aInfo.array;
      const out = new Float32Array(pos.length);
      const warm = lin('#ffc27a');
      const L = [...lamps, ...Array.from({ length: 6 }, (_, i) => [CHAND[0] + Math.cos((i / 6) * TAU) * 1.2, CHAND[1] + 0.2, CHAND[2] + Math.sin((i / 6) * TAU) * 1.2, 2.2])];
      // how far in from the wall a point of the plan is (large where no balcony runs)
      const B = BACK - 11;
      const inFrom = (x, z) => {
        if (z < 4.6) return 99;
        if (z <= 11) return halfWidth(z) - Math.abs(x);
        const qx = x / 10.5, qz = (z - 11) / B;
        return (1 - Math.sqrt(qx * qx + qz * qz)) * 10.25;
      };
      const ss = (e0, e1, x) => {
        const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
        return t * t * (3 - 2 * t);
      };
      const soffits = TIERS.map((t) => [t.y - 0.42, t.d]);
      const top = soffits[soffits.length - 1][0];
      // how much of a lamp's light gets past the balconies above a point
      const lit = (x, y, z, lx, ly, lz) => {
        let vis = 1;
        for (let s = 0; s < soffits.length; s++) {
          const ys = soffits[s][0];
          if (y > ys - 0.02 || ly < ys) continue;
          const k = (ys - y) / (ly - y);
          const w = inFrom(x + (lx - x) * k, z + (lz - z) * k);
          const d = soffits[s][1];
          if (w > d + 0.3 || w < -0.6) continue;
          vis *= 1 - 0.85 * ss(d + 0.3, d - 0.4, w) * ss(-0.6, -0.1, w);
        }
        return vis;
      };
      const NL = L.length;
      const LA = new Float32Array(L.flat());
      const reach = TIERS[0].d + 0.6;
      for (let v = 0, i = 0; v < pos.length; v += 3, i += 4) {
        const x = pos[v], y = pos[v + 1], z = pos[v + 2];
        const nx = nor[v], ny = nor[v + 1], nz = nor[v + 2];
        const under = y < top && inFrom(x, z) < reach;
        let e = 0;
        for (let l = 0; l < NL * 4; l += 4) {
          const lx = LA[l], ly = LA[l + 1], lz = LA[l + 2];
          const dx = lx - x, dy = ly - y, dz = lz - z;
          const d2 = dx * dx + dy * dy + dz * dz;
          const dn = Math.abs(dx * nx + dy * ny + dz * nz) / Math.sqrt(d2 + 1e-4);
          const c = (LA[l + 3] * (0.25 + 0.75 * dn)) / (0.25 + d2);
          e += under ? c * lit(x, y, z, lx, ly, lz) : c;
        }
        e *= 0.55;
        out[v] = e * warm[0];
        out[v + 1] = e * warm[1];
        out[v + 2] = e * warm[2];
        info[i + 2] = under ? lit(x, y, z, CHAND[0], CHAND[1], CHAND[2]) : 1;
      }
      geometry.setAttribute('aHouse', new THREE.BufferAttribute(out, 3));
    }

    // the follow-spot, from high in the top tier at one side, on an empty patch of the stage
    const spotPos = new THREE.Vector3(rng.sign() * 8.4, TIERS[2].y + 2.2, 9.5);
    const spotAt = new THREE.Vector3(rng.range(-1.6, 0.4), STAGE, rng.range(-3.6, -2.4));
    const washes = P.washes.map(([x, z, c, k]) => {
      const from = new THREE.Vector3(x * 1.6, 8.6, z + 2.2);
      return { from, dir: new THREE.Vector3(x, STAGE, z).sub(from).normalize(), col: new THREE.Color(...lin(c, k)) };
    });
    while (washes.length < 3) washes.push({ from: new THREE.Vector3(0, 9, 0), dir: new THREE.Vector3(0, -1, 0), col: new THREE.Color(0, 0, 0) });
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uSpotPos: { value: spotPos },
      uSpotDir: { value: spotAt.clone().sub(spotPos).normalize() },
      uSpot: { value: new THREE.Color(...lin(P.spotCol ?? '#ffffff', P.spot)) },
      uSpotCone: { value: new THREE.Vector2(Math.cos(3.0 * DEG), Math.cos(2.55 * DEG)) },
      uWashPos: { value: washes.map((w) => w.from) },
      uWashDir: { value: washes.map((w) => w.dir) },
      uWash: { value: washes.map((w) => w.col) },
      uGhostPos: { value: new THREE.Vector3(ghostAt[0], ghostAt[1] + 1.82, ghostAt[2]) },
      uGhost: { value: new THREE.Color(...lin('#ffe2b4', P.ghost)) },
      uChand: { value: new THREE.Color(...lin('#ffcf8a', P.chand * 9)) },
      uN: { value: new THREE.Vector2(P.washes.length, 0) },
      uAmb: { value: new THREE.Color(...lin(...P.ambient)) },
      uHouse: { value: P.house },
      uHaze: { value: new THREE.Vector4(...lin(P.haze[0]), P.haze[1]) },
      uDust: { value: P.dust },
      uClosed: { value: P.curtain === 'closed' ? 1 : 0 },
      uBounce: { value: new THREE.Color(...lin(...(P.bounce ?? ['#000000', 0]))) },
    };
    const air = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    uniforms.uAirTex = { value: air.texture };
    uniforms.uRes = { value: new THREE.Vector2(1, 1) };

    const material = new THREE.ShaderMaterial({ name: 'Theatre', uniforms, vertexShader: VERT, fragmentShader: NOISE_GLSL + LIGHT_GLSL + FRAG, side: THREE.DoubleSide });
    const hall = new THREE.Mesh(geometry, material);
    hall.frustumCulled = false;
    scene.add(hall);

    // the air, in a quarter-size picture, marched to a plain box round the house and the stage
    const airScene = new THREE.Scene();
    const hull = new THREE.BoxGeometry(24, 18, 34).translate(0, 8, 10);
    const airMat = new THREE.ShaderMaterial({ name: 'TheatreAir', uniforms, vertexShader: AIR_VS, fragmentShader: NOISE_GLSL + LIGHT_GLSL + AIR_FS, side: THREE.BackSide });
    const airMesh = new THREE.Mesh(hull, airMat);
    airMesh.frustumCulled = false;
    airScene.add(airMesh);
    const size = new THREE.Vector2();
    hall.onBeforeRender = (r, _, cam) => {
      const into = r.getRenderTarget();
      if (into) size.set(into.width, into.height);
      else r.getDrawingBufferSize(size);
      uniforms.uRes.value.copy(size);
      const w = Math.max(Math.ceil(size.x / 3), 1);
      const h = Math.max(Math.ceil(size.y / 3), 1);
      if (air.width !== w || air.height !== h) air.setSize(w, h);
      const autoClear = r.autoClear;
      r.autoClear = true;
      r.setRenderTarget(air);
      r.render(airScene, cam);
      r.setRenderTarget(into);
      r.autoClear = autoClear;
    };
    hall.dispose = () => {
      for (const x of [air, airMat, hull]) x.dispose();
    };

    if (P.spot > 0 || P.washes.length > 2) {
      const count = LITE ? 1200 : 3000;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
      g.setAttribute('aSeed', new THREE.Float32BufferAttribute(Float32Array.from({ length: count * 4 }, () => rng.next()), 4));
      const scale = { value: 600 };
      const m = new THREE.ShaderMaterial({
        name: 'TheatreMotes', uniforms: { ...uniforms, uScale: scale }, vertexShader: NOISE_GLSL + LIGHT_GLSL + MOTE_VS, fragmentShader: MOTE_FS,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const pts = new THREE.Points(g, m);
      pts.frustumCulled = false;
      pts.renderOrder = 6;
      scene.add(pts);
      addUpdater((t, cam, h) => (scale.value = h / (2 * Math.tan((cam.fov * DEG) / 2))));
    }

    // the ghost light hums; the follow-spot wanders a little, as if someone were holding it
    const at = new THREE.Vector3();
    addUpdater((t) => {
      uniforms.uGhost.value.setRGB(...lin('#ffe2b4', P.ghost * (0.97 + 0.03 * Math.sin(t * 7.3) * Math.sin(t * 2.1))));
      at.copy(spotAt).add(new THREE.Vector3(0.25 * Math.sin(t * 0.13), 0, 0.15 * Math.sin(t * 0.09 + 1)));
      uniforms.uSpotDir.value.copy(at.sub(spotPos).normalize());
    });

    return {
      post: P.post,
      cameraAt(t, pos, target) {
        const s = t * 0.02;
        if (view === 'box') {
          pos.set(-7.95 + 0.06 * Math.sin(s), TIERS[1].y + 1.8 + 0.05 * Math.sin(s * 0.7), 3.62 + 0.15 * Math.sin(s * 0.8));
          const up = 0.5 + 0.5 * Math.sin(t * 0.03 - 1.2);
          target.set(lerp(3.2, 4.5, up) - tall * 1.4, lerp(4.2, 8.5, up * up) + tall * 0.8, lerp(-3.5, 6.0, up * up));
        } else {
          const z = 16.6 + 0.7 * Math.sin(s);
          pos.set(0.35 * Math.sin(s * 1.3), rake(z) + 1.7 + 0.05 * Math.sin(s * 0.9), z);
          // now and then the eye drifts up to the chandelier and the painted dome
          const up = clamp(Math.sin(t * 0.028 - 1.4) * 1.4 - 0.4, 0, 1);
          const k = up * up * (3 - 2 * up);
          target.set(0.4 * Math.sin(s * 0.7), lerp(4.6 + tall * 3.6, 13.0, k), lerp(-3, 6.0, k));
        }
      },
    };
  },
};
