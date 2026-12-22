import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ATMO_GLSL, NOISE_GLSL, withAtmosphere } from './atmosphere.js';
import { limb, paint } from './natureKit.js';
import { clamp, mix3, smoothstep } from './util.js';

// Trees and shrubs whose crowns are clouds of small cards. Each card is cut into a cluster of
// blossoms or leaves in the fragment shader (no textures), and light is baked by looking through
// the crown towards the sun and the sky, so crowns get deep shade inside and glowing edges.

const UP = new THREE.Vector3(0, 1, 0);

// Colour, and optionally cut out, any atmosphere material with a snippet of GLSL. The snippet can
// read vWPos (world position) and vWView (view-space position), and edits diffuseColor.
export function withSurface(material, atmo, { key, pars = '', code, uniforms = {}, base } = {}) {
  if (!base) withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;').replace(
      '#include <project_vertex>',
      /* glsl */ `#include <project_vertex>
      {
        vec4 wp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
        #endif
        vWPos = (modelMatrix * wp).xyz;
      }`,
    );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <specularmap_pars_fragment>', `#include <specularmap_pars_fragment>\nvarying vec3 vWPos;\n${pars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${code}`);
  };
  material.customProgramCacheKey = () => `${prevKey}-surface-${key}`;
  return material;
}

// How much light reaches p from direction d through a set of leafy balls.
function through(p, d, puffs, k) {
  let tau = 0;
  for (const b of puffs) {
    const ox = p.x - b.c.x;
    const oy = p.y - b.c.y;
    const oz = p.z - b.c.z;
    const bb = ox * d.x + oy * d.y + oz * d.z;
    const cc = ox * ox + oy * oy + oz * oz - b.r * b.r;
    const disc = bb * bb - cc;
    if (disc <= 0) continue;
    const s = Math.sqrt(disc);
    const t1 = -bb + s;
    if (t1 <= 0) continue;
    tau += t1 - Math.max(0, -bb - s);
  }
  return Math.exp(-tau * k);
}

const vary = (v, a) => v * a;

function pushCard(out, p, n, size, rng, colorAt) {
  // a card facing roughly outwards, turned at random about its own normal
  const f = n.clone().add(new THREE.Vector3(rng.range(-0.8, 0.8), rng.range(-0.8, 0.8), rng.range(-0.8, 0.8)));
  if (f.lengthSq() < 1e-4) f.copy(UP);
  f.normalize();
  const t = Math.abs(f.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const a = new THREE.Vector3().crossVectors(t, f).normalize();
  const b = new THREE.Vector3().crossVectors(f, a);
  const th = rng.range(0, Math.PI * 2);
  const u = a.clone().multiplyScalar(Math.cos(th)).addScaledVector(b, Math.sin(th)).multiplyScalar(size / 2);
  const v = a.clone().multiplyScalar(-Math.sin(th)).addScaledVector(b, Math.cos(th)).multiplyScalar(size / 2);
  const seed = rng.next();
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({
    p: p.clone().addScaledVector(u, i).addScaledVector(v, j),
    uv: [i * 0.5 + 0.5, j * 0.5 + 0.5],
  }));
  for (const c of corners) c.col = colorAt(c.p);
  for (const i of [0, 1, 2, 0, 2, 3]) {
    const c = corners[i];
    out.pos.push(c.p.x, c.p.y, c.p.z);
    out.nor.push(n.x, n.y, n.z);
    out.col.push(...c.col);
    out.card.push(c.uv[0], c.uv[1], seed);
  }
}

function cardsGeometry(out) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(out.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(out.card, 3));
  return g;
}

// Fill a set of leafy balls ({c, r}) with cards and bake their light. `density` is how quickly
// the crown swallows light; `translucency` how much of it leaks through leaves from behind.
function fillPuffs({ rng, puffs, cards, cardSize, light, dark, leaf, tip, density, translucency, up = 0.25 }) {
  const out = { pos: [], nor: [], col: [], card: [] };
  const L = light.sunDir.clone().normalize();
  const total = puffs.reduce((s, b) => s + b.r * b.r, 0);
  const mid = new THREE.Vector3();
  puffs.forEach((b) => mid.addScaledVector(b.c, (b.r * b.r) / total));
  for (const b of puffs) {
    const count = Math.max(3, Math.round((cards * b.r * b.r) / total));
    for (let i = 0; i < count; i++) {
      const z = rng.range(-1, 1) + up;
      const y = clamp(z, -1, 1);
      const a = rng.range(0, Math.PI * 2);
      const s = Math.sqrt(1 - y * y);
      const dir = new THREE.Vector3(Math.cos(a) * s, y, Math.sin(a) * s);
      const p = b.c.clone().addScaledVector(dir, b.r * Math.cbrt(rng.range(0.25, 1)));
      const n = dir.clone().multiplyScalar(0.7).add(p.clone().sub(mid).multiplyScalar(0.6 / Math.max(b.r, 1e-3) * 0.4));
      if (n.lengthSq() < 1e-6) n.copy(UP);
      n.normalize();
      const jitter = rng.range(0.86, 1.14);
      const warm = rng.range(0.96, 1.05);
      const mixTip = rng.next();
      pushCard(out, p, n, cardSize * rng.range(0.75, 1.25), rng, (q) => {
        const sun = through(q, L, puffs, density);
        const sky = through(q, UP, puffs, density * 0.55);
        const d = n.dot(L);
        const direct = (Math.max(0, d) * (1 - translucency) + (d * 0.5 + 0.5) * translucency) * (0.08 + 0.92 * sun);
        const amb = 0.25 + 0.75 * sky;
        const open = clamp(0.5 * sun + 0.5 * sky, 0, 1);
        let alb = mix3(dark, leaf, smoothstep(0.05, 0.75, open));
        if (tip) alb = mix3(alb, tip, smoothstep(0.55, 1, open) * mixTip * 0.8);
        const hemi = n.y * 0.5 + 0.5;
        return [0, 1, 2].map((k) => {
          const a2 = light.ground[k] + (light.sky[k] - light.ground[k]) * hemi;
          return vary(alb[k] * (light.sun[k] * direct + a2 * amb), k === 0 ? jitter * warm : k === 2 ? jitter / warm : jitter);
        });
      });
    }
  }
  return cardsGeometry(out);
}

function woodPart(a, b, r0, r1, segments, bark, light, puffs, density) {
  const L = light.sunDir.clone().normalize();
  const g0 = limb(a, b, r0, r1, segments);
  const g = g0.toNonIndexed();
  g0.dispose();
  g.deleteAttribute('uv');
  const q = new THREE.Vector3();
  paint(g, (x, y, z, nx, ny, nz) => {
    q.set(x, y, z);
    const sun = through(q, L, puffs, density) * Math.max(0, nx * L.x + ny * L.y + nz * L.z);
    const sky = 0.3 + 0.7 * through(q, UP, puffs, density * 0.4);
    const hemi = ny * 0.5 + 0.5;
    return [0, 1, 2].map((k) => bark[k] * (light.sun[k] * sun + (light.ground[k] + (light.sky[k] - light.ground[k]) * hemi) * sky));
  });
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(-1), 3));
  return g;
}

// A tree about one unit tall. The crown is an ellipsoid (centre height, half width, half height);
// limbs reach out into it and carry the leafy balls. `droop` lets the outer balls hang.
export function leafyTree({
  rng, light, bark, dark, leaf, tip = null,
  crown = { y: 0.68, r: 0.42, h: 0.26 },
  fork = 0.32, lean = 0.08, trunk = 0.034, limbs = 6, sides = 6,
  puffs: extra = 14, puffSize = [0.09, 0.15], cards = 1600, cardSize = 0.09,
  density = 7, translucency = 0.5, droop = 0, reach = 0.72, up = 0.25,
}) {
  const puffs = [];
  const wood = [];
  const top = new THREE.Vector3(rng.range(-lean, lean), fork, rng.range(-lean, lean));
  const root = new THREE.Vector3(0, -0.05, 0);
  const knee = root.clone().lerp(top, 0.5).add(new THREE.Vector3(rng.range(-lean, lean) * 0.4, 0, rng.range(-lean, lean) * 0.4));
  wood.push([root, new THREE.Vector3(0, 0.03, 0), trunk * 1.7, trunk * 1.15], [new THREE.Vector3(0, 0.03, 0), knee, trunk * 1.15, trunk], [knee, top, trunk, trunk * 0.86]);
  const at = (az, f, y) => new THREE.Vector3(top.x * 0.6 + Math.cos(az) * crown.r * f, y, top.z * 0.6 + Math.sin(az) * crown.r * f);
  for (let i = 0; i < limbs; i++) {
    const az = (i / limbs) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const f = i === limbs - 1 && limbs > 3 ? rng.range(0, 0.3) : rng.range(reach * 0.75, reach * 1.1);
    const y = crown.y + crown.h * (0.55 * (1 - f * f) - 0.12 * f - droop * 0.25 * f) + rng.range(-0.03, 0.03);
    const end = at(az, f, y);
    const ctrl = top.clone().lerp(end, 0.45).add(new THREE.Vector3(0, (y - fork) * 0.28, 0));
    const pt = (t) => top.clone().multiplyScalar((1 - t) ** 2).addScaledVector(ctrl, 2 * t * (1 - t)).addScaledVector(end, t * t);
    const r0 = trunk * rng.range(0.5, 0.68);
    const N = 4;
    for (let k = 0; k < N; k++) wood.push([pt(k / N), pt((k + 1) / N), lerpR(r0, k / N), lerpR(r0, (k + 1) / N)]);
    puffs.push({ c: end, r: rng.range(...puffSize) });
    for (let k = 0; k < 2; k++) {
      const t = rng.range(0.4, 0.8);
      const a2 = az + (k ? 1 : -1) * rng.range(0.3, 0.8);
      const f2 = Math.min(1, f * rng.range(0.75, 1.15) + 0.1);
      const e2 = at(a2, f2, y + rng.range(-0.06, 0.08) - droop * 0.06);
      const s2 = pt(t);
      const m2 = s2.clone().lerp(e2, 0.5).add(new THREE.Vector3(0, 0.02, 0));
      wood.push([s2, m2, lerpR(r0, t) * 0.7, r0 * 0.26], [m2, e2, r0 * 0.26, r0 * 0.12]);
      puffs.push({ c: e2, r: rng.range(...puffSize) * 0.9 });
    }
  }
  for (let i = 0; i < extra; i++) {
    const az = rng.range(0, Math.PI * 2);
    const f = Math.sqrt(rng.next()) * 0.85;
    const y = crown.y + crown.h * Math.sqrt(Math.max(0, 1 - f * f)) * rng.range(0.25, 0.8) - droop * 0.1 * f * f;
    puffs.push({ c: at(az, f, y), r: rng.range(...puffSize) });
  }
  const parts = wood.map(([a, b, r0, r1], i) => woodPart(a, b, r0, r1, i < 3 ? sides + 2 : Math.max(3, sides - 2), bark, light, puffs, density));
  parts.push(fillPuffs({ rng, puffs, cards, cardSize, light, dark, leaf, tip, density, translucency, up }));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// A flowering bough one unit long, growing along +x in a shallow arc, with side twigs that each
// carry a few small bunches. Made to reach into the picture from beside the camera.
export function bough({ rng, light, bark, dark, leaf, tip = null, twigs = 13, cards = 700, cardSize = 0.05, density = 9, translucency = 0.6, arc = 0.16, thick = 0.011, bunch = [0.018, 0.034] }) {
  const main = (t) => new THREE.Vector3(t, arc * Math.sin(t * Math.PI * 0.62) - arc * 0.7 * t * t, 0.05 * Math.sin(t * 5.0 + 1.0));
  const wood = [];
  const puffs = [];
  const N = 12;
  for (let i = 0; i < N; i++) wood.push([main(i / N), main((i + 1) / N), thick * (1 - (0.85 * i) / N), thick * (1 - (0.85 * (i + 1)) / N)]);
  for (let i = 0; i < twigs; i++) {
    const t = 0.16 + (0.82 * (i + rng.range(0, 0.7))) / twigs;
    const from = main(t);
    const dir = new THREE.Vector3(rng.range(0.4, 1), rng.range(-0.75, 0.55), rng.sign() * rng.range(0.3, 0.9)).normalize();
    const len = rng.range(0.12, 0.26) * (1.1 - 0.5 * t);
    const sag = new THREE.Vector3(0, -len * 0.25, 0);
    const pt = (k) => from.clone().addScaledVector(dir, len * k).addScaledVector(sag, k * k);
    const r = thick * 0.42 * (1 - 0.5 * t);
    for (let k = 0; k < 3; k++) wood.push([pt(k / 3), pt((k + 1) / 3), r * (1 - k * 0.28), r * (1 - (k + 1) * 0.28)]);
    const n = 3 + Math.floor(rng.next() * 3);
    for (let k = 0; k < n; k++) puffs.push({ c: pt(0.35 + (0.68 * k) / (n - 1)).add(new THREE.Vector3(rng.range(-0.01, 0.01), rng.range(-0.02, 0.006), rng.range(-0.01, 0.01))), r: rng.range(...bunch) });
  }
  puffs.push({ c: main(1), r: bunch[1] }, { c: main(0.93), r: bunch[1] });
  const parts = wood.map(([a, b, r0, r1]) => woodPart(a, b, r0, r1, 5, bark, light, puffs, density));
  parts.push(fillPuffs({ rng, puffs, cards, cardSize, light, dark, leaf, tip, density, translucency, up: 0 }));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

const lerpR = (r, t) => r * (1 - 0.72 * t);

// A low shrub, one unit across: a handful of leafy balls sitting on the ground.
export function leafyShrub({ rng, light, dark, leaf, tip = null, puffs: count = 6, spread = 0.32, size = [0.16, 0.26], cards = 420, cardSize = 0.16, density = 5, translucency = 0.5, tall = 0.25 }) {
  const puffs = [];
  for (let i = 0; i < count; i++) {
    const a = rng.range(0, Math.PI * 2);
    const f = Math.sqrt(rng.next()) * spread;
    const r = rng.range(...size);
    puffs.push({ c: new THREE.Vector3(Math.cos(a) * f, r * 0.55 + rng.range(0, tall) * (1 - f / (spread + 1e-3)), Math.sin(a) * f), r });
  }
  return fillPuffs({ rng, puffs, cards, cardSize, light, dark, leaf, tip, density, translucency, up: 0.35 });
}

// A fir about one unit tall: whorls of drooping boughs, each one a card cut into a spray of needles.
// Use it with foliageMaterial({ shape: 'spray' }).
export function firTree({ rng, light, bark, dark, leaf, snow = null, whorls = 17, perWhorl = 7, width = 0.2, trunk = 0.016, droop = 0.35, base = 0.08, translucency = 0.35 }) {
  const L = light.sunDir.clone().normalize();
  const out = { pos: [], nor: [], col: [], card: [] };
  const n = new THREE.Vector3();
  for (let i = 0; i < whorls; i++) {
    const t = i / (whorls - 1);
    const y0 = base + (0.97 - base) * Math.pow(t, 0.92);
    const len = width * Math.pow(1 - t, 0.85) * rng.range(0.85, 1.12) + 0.018;
    const count = Math.max(4, Math.round(perWhorl * (1 - 0.35 * t)));
    const phase = rng.range(0, 6.283);
    for (let k = 0; k < count; k++) {
      const a = phase + ((k + rng.range(-0.25, 0.25)) / count) * Math.PI * 2;
      const l = len * rng.range(0.8, 1.15);
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const across = new THREE.Vector3(-dir.z, 0, dir.x);
      const y = y0 + rng.range(-0.012, 0.012);
      const wide = l * rng.range(0.36, 0.48) + 0.012;
      const sag = droop * (1.1 - 0.7 * t);
      const at = (x, w) => dir.clone().multiplyScalar(l * x).addScaledVector(across, wide * w).add(new THREE.Vector3(0, y - l * sag * x - Math.abs(w) * wide * 0.45, 0));
      n.copy(dir).multiplyScalar(0.75).add(new THREE.Vector3(0, 0.65, 0)).normalize();
      const d = n.dot(L);
      const seed = rng.next();
      const j = rng.range(0.82, 1.15);
      const shade = (x) => {
        const inner = smoothstep(0.0, 0.85, x);
        const direct = (Math.max(0, d) * (1 - translucency) + (d * 0.5 + 0.5) * translucency) * (0.12 + 0.88 * inner);
        const amb = (0.25 + 0.75 * inner) * (0.6 + 0.4 * t);
        let alb = mix3(dark, leaf, 0.25 + 0.75 * inner);
        if (snow) alb = mix3(alb, snow, 0.75 * smoothstep(0.2, 0.7, x));
        return [0, 1, 2].map((c) => j * alb[c] * (light.sun[c] * direct + (light.ground[c] * 0.35 + light.sky[c] * 0.65) * amb));
      };
      // two halves folded along the bough, so it is never seen quite edge-on
      for (const w of [-1, 1]) {
        const q = [[0, 0], [1, 0], [1, w], [0, 0], [1, w], [0, w]];
        for (const [x, e] of q) {
          const p = at(x, e);
          out.pos.push(p.x, p.y, p.z);
          out.nor.push(n.x, n.y, n.z);
          out.col.push(...shade(x));
          out.card.push(x, e * 0.5 + 0.5, seed);
        }
      }
    }
  }
  const top = new THREE.Vector3(0, 1, 0);
  const parts = [cardsGeometry(out), woodPart(new THREE.Vector3(0, -0.04, 0), top, trunk, trunk * 0.12, 5, bark, light, [], 1)];
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// A plant made of long arching leaves springing from one point: ferns (use shape 'spray') or big
// tropical leaves (shape 'paddle'). About one unit from heart to leaf tip. Give it a stem height to
// make a tree fern or a small palm.
export function frondPlant({ rng, light, dark, leaf, bark = [0.1, 0.07, 0.05], fronds = 12, rings = 2, width = 0.16, rise = [0.5, 1.2], arch = 1.5, steps = 5, stem = 0, stemR = 0.05, fold = 0.35, translucency = 0.5, spread = 1 }) {
  const L = light.sunDir.clone().normalize();
  const out = { pos: [], nor: [], col: [], card: [] };
  const heart = new THREE.Vector3(0, stem, 0);
  for (let r = 0; r < rings; r++) {
    const inner = rings > 1 ? r / (rings - 1) : 0; // the inner leaves are younger and stand up more
    const count = Math.round(fronds / rings);
    for (let i = 0; i < count; i++) {
      const az = ((i + r * 0.5) / count) * Math.PI * 2 * spread + rng.range(-0.25, 0.25);
      const len = rng.range(0.8, 1.08) * (1 - 0.25 * inner);
      const e0 = rng.range(rise[0], rise[1]) * (1 - inner) + 1.3 * inner;
      const bend = arch * rng.range(0.8, 1.2) * (1 - 0.35 * inner);
      const dir = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
      const across = new THREE.Vector3(-dir.z, 0, dir.x);
      const spine = [heart.clone()];
      const ups = [];
      for (let k = 0; k <= steps; k++) {
        const e = e0 - bend * ((k + 0.5) / steps);
        const d = dir.clone().multiplyScalar(Math.cos(e)).add(new THREE.Vector3(0, Math.sin(e), 0));
        ups.push(dir.clone().multiplyScalar(-Math.sin(e)).add(new THREE.Vector3(0, Math.cos(e), 0)));
        if (k < steps) spine.push(spine[k].clone().addScaledVector(d, len / steps));
      }
      const seed = rng.next();
      const j = rng.range(0.82, 1.16);
      const shade = (k, side) => {
        const t = k / steps;
        const n = ups[k].clone().addScaledVector(across, side * fold).normalize();
        const d = n.dot(L);
        const direct = (Math.max(0, d) * (1 - translucency) + (d * 0.5 + 0.5) * translucency) * (0.25 + 0.75 * smoothstep(0, 0.5, t));
        const amb = 0.3 + 0.7 * smoothstep(0, 0.6, t);
        const alb = mix3(dark, leaf, 0.2 + 0.8 * smoothstep(0, 0.7, t));
        return [0, 1, 2].map((c) => j * alb[c] * (light.sun[c] * direct + (light.ground[c] + (light.sky[c] - light.ground[c]) * (n.y * 0.5 + 0.5)) * amb));
      };
      const pt = (k, side) => spine[k].clone().addScaledVector(across, side * width).addScaledVector(ups[k], -Math.abs(side) * width * fold);
      for (let k = 0; k < steps; k++) {
        for (const side of [-1, 1]) {
          for (const [kk, ss] of [[k, 0], [k + 1, 0], [k + 1, side], [k, 0], [k + 1, side], [k, side]]) {
            const p = pt(kk, ss);
            const n = ups[kk];
            out.pos.push(p.x, p.y, p.z);
            out.nor.push(n.x, n.y, n.z);
            out.col.push(...shade(kk, side));
            out.card.push(kk / steps, ss * 0.5 + 0.5, seed);
          }
        }
      }
    }
  }
  const parts = [cardsGeometry(out)];
  if (stem > 0) {
    parts.push(woodPart(new THREE.Vector3(0, -0.08, 0), new THREE.Vector3(0, stem * 0.5, 0), stemR * 1.3, stemR, 7, bark, light, [], 1));
    parts.push(woodPart(new THREE.Vector3(0, stem * 0.5, 0), new THREE.Vector3(0, stem * 1.02, 0), stemR, stemR * 0.85, 7, bark, light, [], 1));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// Hanging creepers: strands one unit long, dropping from y = 0, each a string of small leaf cards.
export function creepers({ rng, light, dark, leaf, strands = 7, wide = 0.35, cards = 9, cardSize = 0.13 }) {
  const out = { pos: [], nor: [], col: [], card: [] };
  const L = light.sunDir.clone().normalize();
  for (let s = 0; s < strands; s++) {
    const x = rng.range(-wide, wide);
    const len = rng.range(0.45, 1);
    const n = Math.max(3, Math.round(cards * len));
    for (let i = 0; i < n; i++) {
      const t = (i + rng.range(0, 0.6)) / n;
      const p = new THREE.Vector3(x + 0.03 * Math.sin(t * 7 + s), -t * len, rng.range(0.0, 0.05));
      const nor = new THREE.Vector3(rng.range(-0.5, 0.5), 0.45, 1).normalize();
      const j = rng.range(0.75, 1.15);
      pushCard(out, p, nor, cardSize * rng.range(0.7, 1.2) * (1 - 0.35 * t), rng, () => {
        const alb = mix3(dark, leaf, rng.next());
        const d = Math.max(0, nor.dot(L)) * 0.6 + 0.2;
        return [0, 1, 2].map((c) => j * alb[c] * (light.sun[c] * d + light.sky[c] * 0.8));
      });
    }
  }
  return cardsGeometry(out);
}

const SHAPES = {
  // one big smooth leaf with a pale midrib and curved side veins (use cells: 1)
  paddle: '',
  // one bough of needles filling the whole card (use cells: 1)
  spray: '',
  // five-petalled blossoms with a deeper eye
  blossom: /* glsl */ `
    float th = atan(d.y, abs(d.x) < 1e-5 ? 1e-5 : d.x) + h * 6.283;
    float r = length(d);
    float rim = 0.56 * (0.74 + 0.26 * abs(cos(th * 2.5)));
    float s = rim - r;
    float tone = mix(0.8, 1.08, smoothstep(0.02, 0.3, r)) * (0.86 + 0.28 * h);`,
  // pointed leaves, each with a lighter midrib
  leaf: /* glsl */ `
    float an = h * 6.283;
    vec2 e = mat2(cos(an), -sin(an), sin(an), cos(an)) * d;
    float x = e.x / 0.74;
    float s = 0.3 * (1.0 - x * x) - abs(e.y);
    float tone = (0.76 + 0.44 * h) * (1.0 + 0.22 * (1.0 - smoothstep(0.0, 0.05, abs(e.y)))) * (0.92 + 0.16 * step(0.0, e.y));`,
};

// The material for leafyTree and leafyShrub. `shape` is 'blossom' or 'leaf', `cells` how many of
// them sit across a card. Pass a material already patched with withSway as `base` to let it sway.
export function foliageMaterial(atmo, { shape = 'leaf', cells = 3, glow = null, base = null, teeth = 9 } = {}) {
  const material = base || new THREE.MeshBasicMaterial({ vertexColors: true });
  material.side = THREE.DoubleSide;
  material.alphaToCoverage = true;
  withSurface(material, atmo, {
    base: !!base,
    key: `foliage-${shape}-${cells}-${teeth}-${glow ? 1 : 0}`,
    uniforms: glow ? { uLeafGlow: { value: new THREE.Color(glow[0], glow[1], glow[2]) } } : {},
    pars: /* glsl */ `
      varying vec3 vCard;
      ${glow ? 'uniform vec3 uLeafGlow;' : ''}
      // signed inside-ness of the nearest leaf or blossom, and its brightness
      ${SHAPES[shape] === '' ? '' : `vec2 leafCluster(vec2 uv, float seed) {
        vec2 q = uv * ${cells.toFixed(1)} - 0.5;
        vec2 base = floor(q);
        vec2 best = vec2(-1.0, 1.0);
        for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
          vec2 id = base + vec2(float(i), float(j));
          float h = dsHash12(id + seed * 97.0 + 3.0);
          vec2 o = id + 0.5 + (vec2(h, dsHash12(id + seed * 41.0 + 11.0)) - 0.5) * 0.55;
          if (length(o / ${cells.toFixed(1)} - 0.5) > 0.47) continue;
          vec2 d = q + 0.5 - o;
          ${SHAPES[shape]}
          if (s > best.x) best = vec2(s, tone);
        }
        return best;
      }`}`,
    code: /* glsl */ `
      // at the edge of a triangle, multisampling can read colours from just outside it
      diffuseColor.rgb = max(diffuseColor.rgb, 0.0);
      if (vCard.x > -0.5) {
        if (max(abs(vCard.x - 0.5), abs(vCard.y - 0.5)) > 0.56) discard;
        vec2 fw = fwidth(vCard.xy);
        float px = max(max(fw.x, fw.y) * ${cells.toFixed(1)}, 1e-4); // leaves per pixel
        // far away the leaves are smaller than a pixel: fall back to a ragged blob of the same cover
        float far = smoothstep(0.3, 0.8, px);
        ${
          shape === 'spray'
            ? `
        float ny = abs(vCard.y - 0.5) * 2.0;
        float saw = abs(fract(vCard.x * ${teeth.toFixed(1)} - ny * 2.6 + vCard.z * 3.0) - 0.5) * 2.0;
        float wide = 0.98 * pow(max(1.0 - vCard.x, 0.0), 0.55) * (0.45 + 0.55 * smoothstep(0.0, 0.25, vCard.x));
        vec2 lc = vec2((wide * (0.42 + 0.58 * saw) - ny) * 0.5, 0.78 + 0.4 * saw);
        far = 0.0;`
            : shape === 'paddle'
              ? `
        float ny = abs(vCard.y - 0.5) * 2.0;
        float wide = 0.98 * sqrt(max(vCard.x * (1.0 - vCard.x) * 4.0, 0.0)) * mix(0.8, 1.0, vCard.x);
        float vein = abs(fract(vCard.x * 13.0 - ny * 1.6) - 0.5) * 2.0;
        float rib = 1.0 - smoothstep(0.02, 0.07, ny);
        vec2 lc = vec2((max(wide, 0.05) - ny) * 0.5, (0.86 + 0.2 * smoothstep(0.0, 0.35, vein)) * (1.0 + 0.5 * rib) * (0.94 + 0.12 * step(0.5, vCard.y)));
        far = 0.0;`
              : `vec2 lc = far < 1.0 ? leafCluster(vCard.xy, vCard.z) : vec2(0.0, 1.0);`
        }
        float blob = 0.4 - length(vCard.xy - 0.5) + (dsNoise(vCard.xy * 5.0 + vCard.z * 63.0) - 0.5) * 0.3;
        float s = mix(lc.x, blob * ${cells.toFixed(1)}, far);
        // cards seen edge-on would smear into streaks, so they thin out
        vec3 fn = cross(dFdx(vWPos), dFdy(vWPos));
        vec3 ev = vWPos - cameraPosition;
        float facing = abs(dot(fn, ev)) / max(length(fn) * length(ev), 1e-9);
        float cover = clamp(s / px + 0.5, 0.0, 1.0) * smoothstep(0.08, 0.3, facing);
        if (cover < 0.08) discard;
        diffuseColor.rgb *= mix(lc.y, 1.0, far);
        diffuseColor.a = cover;
        ${glow ? `
        // light coming through the leaves when you look towards the sun
        vec3 toP = vWPos - cameraPosition;
        float along = max(dot(toP / max(length(toP), 1e-3), uSunDir), 0.0);
        diffuseColor.rgb += diffuseColor.rgb * uLeafGlow * along * along * along;` : ''}
      }`,
  });
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aCard;\nvarying vec3 vCard;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCard = aCard;');
  };
  return material;
}

// Place instances at chosen spots: [{ x, z, k, yaw, y?, w?, tint? }]. Baked light has a direction, so keep
// yaw small unless the light is soft.
export function plant(geometry, material, spots, heightAt, { sink = 0.02, tilt = 0.04, rng } = {}) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, spots.length));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  spots.forEach((o, i) => {
    const w = o.k * (o.w ?? 1);
    p.set(o.x, (o.y ?? heightAt(o.x, o.z)) - o.k * sink, o.z);
    e.set(o.tx ?? (rng ? rng.range(-tilt, tilt) : 0), o.yaw ?? 0, o.tz ?? (rng ? rng.range(-tilt, tilt) : 0));
    mesh.setMatrixAt(i, m.compose(p, q.setFromEuler(e), s.set(w, o.k, w)));
    const t = o.tint ?? 1;
    if (Array.isArray(t)) c.setRGB(t[0], t[1], t[2]);
    else c.setRGB(t, t, t);
    mesh.setColorAt(i, c);
  });
  mesh.count = spots.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// A weathered boulder about one unit across, with light and moss baked in. Lumps come from 3D noise,
// and a few cutting planes give it broad, broken faces.
export function boulder({ rng, noise, light, stone, stoneDark, moss = null, mossFrom = 0.55, detail = 4, squash = 0.7, rough = 0.16, cuts = 7, sunScale = 1 }) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv');
  const off = rng.range(0, 500);
  const planes = [];
  for (let i = 0; i < cuts; i++) {
    const a = rng.range(0, Math.PI * 2);
    const y = rng.range(-0.5, 0.9);
    const s = Math.sqrt(1 - y * y);
    planes.push([Math.cos(a) * s, y, Math.sin(a) * s, rng.range(0.62, 0.86)]);
  }
  const radius = (x, y, z) => {
    let r = 1 + rough * noise.noise3d(x * 1.3 + off, y * 1.3, z * 1.3) + rough * 0.5 * noise.noise3d(x * 3.1, y * 3.1 + off, z * 3.1);
    for (const [px, py, pz, d] of planes) {
      const c = x * px + y * py + z * pz;
      if (c > 0.05) r = Math.min(r, (d / c) * (1 + rough * 0.25 * noise.noise3d(x * 5 + off, y * 5, z * 5)));
    }
    return r + rough * 0.1 * noise.noise3d(x * 6, y * 6, z * 6 + off);
  };
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const v = new THREE.Vector3();
  const place = (x, y, z, out) => {
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    const r = radius(x, y, z);
    return out.set(x * r, y * r * squash, z * r);
  };
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const t1 = new THREE.Vector3();
  const t2 = new THREE.Vector3();
  const L = light.sunDir.clone().normalize();
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    t1.set(-v.z, 0, v.x);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0);
    t1.normalize();
    t2.crossVectors(v, t1);
    const e = 0.07;
    const dir = v.clone();
    const c0 = place(dir.x, dir.y, dir.z, new THREE.Vector3());
    place(dir.x + t1.x * e, dir.y + t1.y * e, dir.z + t1.z * e, a).sub(c0);
    place(dir.x + t2.x * e, dir.y + t2.y * e, dir.z + t2.z * e, b).sub(c0);
    const n = b.cross(a);
    if (n.lengthSq() < 1e-12) n.copy(dir);
    n.normalize();
    if (n.dot(dir) < 0) n.negate();
    pos.setXYZ(i, c0.x * 0.5, c0.y * 0.5, c0.z * 0.5);
    nor.setXYZ(i, n.x, n.y, n.z);
    const grain = noise.noise3d(c0.x * 2.2 + off, c0.y * 4, c0.z * 2.2) * 0.5 + 0.5;
    let alb = mix3(stoneDark, stone, grain);
    if (moss) alb = mix3(alb, moss, smoothstep(mossFrom, mossFrom + 0.3, n.y + (grain - 0.5) * 0.5));
    const ao = 0.35 + 0.65 * smoothstep(-0.5, 0.4, c0.y);
    const d = Math.max(0, n.dot(L)) * sunScale;
    for (let k = 0; k < 3; k++) col[i * 3 + k] = alb[k] * (light.sun[k] * d + (light.ground[k] + (light.sky[k] - light.ground[k]) * (n.y * 0.5 + 0.5)) * ao);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.scale(1, 1, 1);
  return g;
}

// Fine grain for rocks and cliffs, worked out per pixel from the world position.
export const ROCK_DETAIL = /* glsl */ `
  {
    vec3 rp = vWPos;
    float fwR = max(length(fwidth(rp)), 1e-4);
    float g1 = dsFbm3(rp * vec3(1.6, 3.4, 1.6));
    float g2 = dsNoise3(rp * vec3(9.0, 14.0, 9.0));
    float crack = 1.0 - smoothstep(0.0, 0.05, abs(dsNoise3(rp * vec3(1.1, 2.0, 1.1) + 7.0) - 0.5));
    float near = 1.0 - smoothstep(0.05, 0.25, fwR);
    diffuseColor.rgb *= 0.7 + 0.65 * g1 + (g2 - 0.5) * 0.3 * near - crack * 0.18 * near;
  }`;

// Petals, leaves or butterflies that tumble through a box wrapped around the camera. Each is one
// small quad, so close by they read as real petals rather than dots.
export function createFlutter({ rng, count, box, colors, size, velocity = [0, -0.3, 0], sway = 1, spin = 1, atmo, shape = 'petal', light = [1, 1, 1], center = null }) {
  const quad = new THREE.PlaneGeometry(1, 1, shape === 'butterfly' ? 2 : 1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  const offs = new Float32Array(count * 4);
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    offs.set([(rng.next() - 0.5) * box[0], (rng.next() - 0.5) * box[1], (rng.next() - 0.5) * box[2], rng.next()], i * 4);
    const c = rng.pick(colors);
    const k = rng.range(0.85, 1.12);
    cols.set([c[0] * k * light[0], c[1] * k * light[1], c[2] * k * light[2]], i * 3);
  }
  geometry.setAttribute('aOff', new THREE.InstancedBufferAttribute(offs, 4));
  geometry.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
  geometry.instanceCount = count;
  const fly = shape === 'butterfly';
  const material = new THREE.ShaderMaterial({
    name: `Flutter-${shape}`,
    uniforms: {
      uTime: atmo.uniforms.uTime,
      uBox: { value: new THREE.Vector3(...box) },
      uCenter: { value: new THREE.Vector3() },
      uVel: { value: new THREE.Vector3(...velocity) },
      uSize: { value: size },
      uSway: { value: sway },
      uSpin: { value: spin },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aOff;
      attribute vec3 aCol;
      uniform float uTime;
      uniform vec3 uBox;
      uniform vec3 uCenter;
      uniform vec3 uVel;
      uniform float uSize;
      uniform float uSway;
      uniform float uSpin;
      varying vec2 vQ;
      varying vec3 vCol;
      varying float vFade;
      mat3 turn(vec3 a) {
        vec3 s = sin(a);
        vec3 c = cos(a);
        return mat3(c.z, s.z, 0.0, -s.z, c.z, 0.0, 0.0, 0.0, 1.0)
             * mat3(c.y, 0.0, -s.y, 0.0, 1.0, 0.0, s.y, 0.0, c.y)
             * mat3(1.0, 0.0, 0.0, 0.0, c.x, s.x, 0.0, -s.x, c.x);
      }
      void main() {
        float h = aOff.w;
        float t = uTime * (0.8 + 0.4 * h);
        vec3 p = aOff.xyz + uVel * t;
        p.x += (sin(t * 0.7 + h * 40.0) + 0.5 * sin(t * 1.9 + h * 71.0)) * uSway;
        p.z += (cos(t * 0.6 + h * 23.0) + 0.5 * cos(t * 1.7 + h * 57.0)) * uSway;
        p.y += sin(t * 0.9 + h * 13.0) * uSway * 0.4;
        p = mod(p - uCenter + uBox * 0.5, uBox) - uBox * 0.5 + uCenter;
        vec3 q = position;
        float k = uSize * (0.7 + 0.6 * h);
        ${
          fly
            ? /* glsl */ `
        // two wings folding about the body, which points the way it drifts
        float flap = 0.25 + 1.05 * abs(sin(uTime * (7.0 + 5.0 * h) + h * 60.0));
        vec3 o = vec3(q.x * cos(flap), abs(q.x) * sin(flap), q.y) * k;
        o = turn(vec3(0.35 * sin(t * 0.8 + h * 9.0), h * 6.283 + sin(t * 0.5 + h * 31.0) * 1.2, 0.0)) * o;`
            : /* glsl */ `
        vec3 o = turn(vec3(t * (1.1 + h) * uSpin + h * 50.0, h * 6.283 + t * 0.5 * uSpin, sin(t * 0.8 + h * 17.0) * 1.2)) * (q * k);`
        }
        vec4 mv = viewMatrix * vec4(p + o, 1.0);
        vec3 rel = abs(p - uCenter) / (uBox * 0.5);
        vFade = (1.0 - smoothstep(0.75, 1.0, max(rel.x, max(rel.y, rel.z)))) * smoothstep(${fly ? '1.6, 3.6' : '0.6, 1.6'}, -mv.z);
        vQ = position.xy * 2.0;
        vCol = aCol * (0.75 + 0.35 * abs(sin(t * (1.1 + h) * uSpin + h * 50.0)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vQ;
      varying vec3 vCol;
      varying float vFade;
      void main() {
        ${
          fly
            ? /* glsl */ `
        // upper and lower wing as two overlapping rounded lobes, with a dark border and body
        vec2 w = vec2(abs(vQ.x), vQ.y);
        float a = 0.55 - length((w - vec2(0.5, 0.35)) * vec2(1.0, 1.05));
        float b = 0.42 - length((w - vec2(0.36, -0.42)) * vec2(1.05, 1.0));
        float s = max(a, b);
        vec3 c = vCol * mix(0.25, 1.0, smoothstep(0.03, 0.13, s)) * mix(0.3, 1.0, smoothstep(0.03, 0.1, w.x));`
            : /* glsl */ `
        // an oval with a small notch at its tip
        float s = 0.62 * (1.0 - vQ.y * vQ.y) * (0.75 + 0.25 * vQ.y) - abs(vQ.x) - 0.18 * smoothstep(0.75, 1.0, vQ.y) * (1.0 - smoothstep(0.0, 0.2, abs(vQ.x)));
        vec3 c = vCol * (0.85 + 0.2 * vQ.y);`
        }
        float px = max(fwidth(s), 1e-4);
        float cover = clamp(s / px + 0.5, 0.0, 1.0) * vFade;
        if (cover < 0.01) discard;
        gl_FragColor = vec4(c, cover);
      }`,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9;
  return {
    object: mesh,
    update(t, camera) {
      if (center) material.uniforms.uCenter.value.copy(center(camera));
      else material.uniforms.uCenter.value.copy(camera.position);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Phones and tablets get half the stalks, each a little wider.
const LITE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

// Meadows and crops: tens of thousands of single stalks and flower heads, each one a small strip
// that turns to face you, drawn in one call and leaning together as gusts of wind cross the field.

const WIND_GLSL = /* glsl */ `
  uniform vec4 uGust; // direction xz, strength, speed
  vec2 windLean(vec3 root, float seed) {
    float g = dsNoise(root.xz * 0.045 - uGust.xy * uTime * uGust.w * 0.045 * 6.0);
    float s = sin(uTime * (1.6 + seed * 1.4) + seed * 40.0 + dot(root.xz, vec2(0.7, 0.5)));
    return (uGust.xy * (0.15 + 1.3 * g * g) + vec2(-uGust.y, uGust.x) * s * 0.16) * uGust.z;
  }
`;

const STALKS = {
  // a grass blade: widest near the foot, tapering to a point
  grass: /* glsl */ `
    float half_ = 1.0 - vT * vT * 0.96;
    float shape = half_ - ax;
    vec3 c = mix(uFoot, vTint, smoothstep(0.0, 0.75, vT));
    c *= 1.0 + 0.18 * (1.0 - smoothstep(0.0, 0.35, ax));`,
  // lavender: a thin green stem carrying whorls of tiny flowers over its upper half
  lavender: /* glsl */ `
    float f = clamp((vT - 0.5) / 0.5, 0.0, 1.0);
    float whorl = abs(sin((f * 5.5 + vSeed) * 3.1416));
    float head = step(0.001, f) * sqrt(max(f * (1.0 - f) * 4.0, 0.0)) * mix(1.0, 0.75, f) * (0.62 + 0.38 * whorl);
    float shape = max(head, 0.14 * (1.0 - step(0.5, f))) - ax;
    float fleck = dsNoise(vec2(vX * 4.0 + vSeed * 50.0, vT * 34.0));
    vec3 bloom = vTint * (0.55 + 0.6 * whorl) * (0.7 + 0.6 * fleck);
    vec3 c = mix(uFoot * mix(0.45, 1.0, vT * 2.0), bloom, step(0.02, f));`,
};

export function createStalks({ atmo, spots: all, kind = 'grass', foot, sun, sky, segments = 2, gust = [1, 0, 0.12, 1], glow = 1, facing = 1 }) {
  const thin = LITE && all.length > 4000;
  const spots = thin ? all.filter((_, i) => i % 2 === 0).map((o) => ({ ...o, w: o.w * 1.35 })) : all;
  const n = spots.length;
  const strip = new THREE.PlaneGeometry(2, 1, 1, segments);
  strip.translate(0, 0.5, 0);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = strip.index;
  geometry.setAttribute('position', strip.attributes.position);
  const root = new Float32Array(n * 4);
  const form = new Float32Array(n * 4);
  const tint = new Float32Array(n * 3);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  spots.forEach((o, i) => {
    root.set([o.x, o.y, o.z, o.seed], i * 4);
    form.set([o.lx || 0, o.lz || 0, o.h, o.w], i * 4);
    tint.set(o.c, i * 3);
    box.expandByPoint(v.set(o.x, o.y, o.z));
  });
  geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
  geometry.setAttribute('aForm', new THREE.InstancedBufferAttribute(form, 4));
  geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
  geometry.instanceCount = n;
  geometry.boundingSphere = box.expandByScalar(2).getBoundingSphere(new THREE.Sphere());
  const uniforms = {
    ...atmo.uniforms,
    uGust: { value: new THREE.Vector4(...gust) },
    uFoot: { value: new THREE.Color(...foot) },
    uSunLight: { value: new THREE.Color(...sun) },
    uSkyLight: { value: new THREE.Color(...sky) },
    uGlow: { value: glow },
    uPx: { value: 800 },
  };
  const material = new THREE.ShaderMaterial({
    name: `Stalks-${kind}`,
    uniforms,
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `
      attribute vec4 aRoot;
      attribute vec4 aForm;
      attribute vec3 aTint;
      uniform float uTime;
      uniform float uPx;
      ${WIND_GLSL}
      varying float vT;
      varying float vX;
      varying float vSeed;
      varying float vThin;
      varying vec3 vTint;
      varying vec3 vView;
      varying vec3 vRay;
      void main() {
        vT = position.y;
        vX = position.x;
        vSeed = aRoot.w;
        vTint = aTint;
        vec3 r = aRoot.xyz;
        vec2 lean = aForm.xy + windLean(r, aRoot.w);
        float h = aForm.z;
        vec3 p = r + vec3(lean.x * vT * vT, vT * (1.0 - 0.35 * dot(lean, lean) * vT), lean.y * vT * vT) * h;
        vec3 axis = vec3(lean.x * 2.0 * vT, 1.0, lean.y * 2.0 * vT);
        vec3 toCam = cameraPosition - p;
        vec3 side = cross(axis, toCam);
        side /= max(length(side), 1e-4);
        // blades keep some of their own heading, so a tuft isn't a stack of cut-outs
        float own = aRoot.w * 6.283;
        side = mix(vec3(cos(own), 0.0, sin(own)), side, ${facing.toFixed(2)});
        side /= max(length(side), 1e-3);
        float dist = max(length(toCam), 0.1);
        // never thinner than about a pixel: widen and fade instead of shimmering
        float px = aForm.w * uPx / dist;
        float widen = max(1.0, 0.75 / max(px, 1e-3));
        vThin = max(1.0 / widen, 0.35);
        p += side * position.x * aForm.w * min(widen, 6.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        vRay = -toCam / dist;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uFoot;
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform float uGlow;
      varying float vT;
      varying float vX;
      varying float vSeed;
      varying float vThin;
      varying vec3 vTint;
      varying vec3 vView;
      varying vec3 vRay;
      void main() {
        float ax = abs(vX);
        ${STALKS[kind]}
        float cover = clamp(shape / max(fwidth(vX) * 1.2, 1e-4) + 0.5, 0.0, 1.0) * vThin;
        if (cover < 0.08) discard;
        float deep = 0.22 + 0.78 * smoothstep(0.0, 0.8, vT); // the foot of the stand is in shade
        float along = max(dot(vRay, uSunDir), 0.0);
        vec3 light = uSkyLight * deep + uSunLight * (0.3 + uGlow * along * along * along) * deep * smoothstep(0.1, 0.9, vT);
        vec3 col = max(c, 0.0) * light;
        gl_FragColor = vec4(atmoFog(col, vView), cover);
      }`,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  return {
    object: mesh,
    update(t, camera, drawingHeight) {
      uniforms.uPx.value = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
  };
}

// Flower heads on the tips of stalks: open discs that nod with the wind, drawn petal by petal.
// kind: 0 daisy, 1 poppy, 2 cornflower, 3 buttercup. Give them the same gust as their stalks.
export function createBlooms({ atmo, spots, sun, sky, gust = [1, 0, 0.12, 1], glow = 1 }) {
  const n = spots.length;
  const quad = new THREE.PlaneGeometry(2, 2, 2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  const root = new Float32Array(n * 4);
  const form = new Float32Array(n * 4);
  const tint = new Float32Array(n * 4);
  const face = new Float32Array(n * 3);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  spots.forEach((o, i) => {
    root.set([o.x, o.y, o.z, o.seed], i * 4);
    form.set([o.lx || 0, o.lz || 0, o.h, o.size], i * 4);
    tint.set([...o.c, o.kind], i * 4);
    face.set(o.face, i * 3);
    box.expandByPoint(v.set(o.x, o.y, o.z));
  });
  geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
  geometry.setAttribute('aForm', new THREE.InstancedBufferAttribute(form, 4));
  geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
  geometry.setAttribute('aFace', new THREE.InstancedBufferAttribute(face, 3));
  geometry.instanceCount = n;
  geometry.boundingSphere = box.expandByScalar(2).getBoundingSphere(new THREE.Sphere());
  const uniforms = {
    ...atmo.uniforms,
    uGust: { value: new THREE.Vector4(...gust) },
    uSunLight: { value: new THREE.Color(...sun) },
    uSkyLight: { value: new THREE.Color(...sky) },
    uGlow: { value: glow },
  };
  const material = new THREE.ShaderMaterial({
    name: 'Blooms',
    uniforms,
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `
      attribute vec4 aRoot;
      attribute vec4 aForm;
      attribute vec4 aTint;
      attribute vec3 aFace;
      uniform float uTime;
      ${WIND_GLSL}
      varying vec2 vQ;
      varying vec4 vTint;
      varying float vSeed;
      varying vec3 vView;
      varying vec3 vRay;
      varying vec3 vFace;
      void main() {
        vQ = position.xy;
        vTint = aTint;
        vSeed = aRoot.w;
        vec2 lean = aForm.xy + windLean(aRoot.xyz, aRoot.w);
        vec3 p = aRoot.xyz + vec3(lean.x, 1.0 - 0.35 * dot(lean, lean), lean.y) * aForm.z;
        vec3 f = normalize(aFace + vec3(lean.x, 0.0, lean.y) * 0.5 + vec3(0.0, 1e-3, 0.0));
        vec3 a = normalize(cross(abs(f.y) > 0.98 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), f));
        vec3 b = cross(f, a);
        // petals cup: the rim rises above the heart of the flower
        float cup = aTint.w < 0.5 ? 0.12 : aTint.w < 1.5 ? 0.75 : aTint.w < 2.5 ? 0.45 : 0.5;
        float r2 = min(dot(position.xy, position.xy), 1.0);
        p += (a * position.x + b * position.y + f * (cup * r2 - cup * 0.4)) * aForm.w;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        vRay = normalize(p - cameraPosition);
        vFace = f;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uSunLight;
      uniform vec3 uSkyLight;
      uniform float uGlow;
      varying vec2 vQ;
      varying vec4 vTint;
      varying float vSeed;
      varying vec3 vView;
      varying vec3 vRay;
      varying vec3 vFace;
      void main() {
        float r = length(vQ);
        float th = atan(vQ.y, abs(vQ.x) < 1e-5 ? 1e-5 : vQ.x) + vSeed * 6.283;
        float px = max(fwidth(vQ.x) + fwidth(vQ.y), 1e-4) * 0.7;
        float far = smoothstep(0.35, 0.8, px); // too small to show petals: a plain dot of colour
        float s;
        vec3 c = vTint.rgb;
        vec3 heart;
        float eye;
        if (vTint.w < 0.5) {
          float k = abs(cos(th * 6.5));
          s = 0.95 * (0.72 + 0.28 * sqrt(k)) - r;
          c *= mix(0.72, 1.0, smoothstep(0.05, 0.5, k));
          heart = vec3(0.95, 0.55, 0.05) * (0.7 + 0.5 * dsNoise(vQ * 16.0));
          eye = 0.27;
        } else if (vTint.w < 1.5) {
          float k = abs(cos(th * 2.0));
          s = 0.92 * (0.84 + 0.16 * k) + (dsNoise(vec2(th * 3.0, vSeed * 9.0)) - 0.5) * 0.1 - r;
          c *= (0.66 + 0.42 * smoothstep(0.0, 0.6, k)) * (0.8 + 0.3 * r) * (0.9 + 0.16 * sin(th * 38.0));
          c = mix(c * 0.12, c, smoothstep(0.2, 0.42, r));
          heart = vec3(0.05, 0.07, 0.03);
          eye = 0.13;
        } else if (vTint.w < 2.5) {
          float k = abs(cos(th * 4.5));
          float fr = abs(cos(th * 13.5 + 0.6));
          s = 0.95 * (0.5 + 0.38 * k + 0.12 * fr) - r;
          c *= 0.7 + 0.45 * r + 0.15 * fr;
          heart = vTint.rgb * vec3(0.9, 0.3, 0.8) * 0.5;
          eye = 0.24;
        } else {
          float k = abs(cos(th * 2.5));
          s = 0.92 * (0.76 + 0.24 * sqrt(k)) - r;
          c *= (0.74 + 0.3 * smoothstep(0.0, 0.4, k)) * (0.85 + 0.2 * r);
          heart = vTint.rgb * vec3(0.8, 0.62, 0.3);
          eye = 0.25;
        }
        c = mix(heart, c, smoothstep(eye - px * 0.5 - 0.02, eye + px * 0.5 + 0.02, r));
        c = mix(c, vTint.rgb * 0.9, far);
        s = mix(s, 0.85 - r, far);
        float cover = clamp(s / px + 0.5, 0.0, 1.0);
        if (cover < 0.08) discard;
        bool back = !gl_FrontFacing;
        float along = max(dot(vRay, uSunDir), 0.0);
        float lit = max(dot(vFace, uSunDir), 0.0);
        // seen from the shaded side, thin petals still let the sun through
        vec3 light = uSkyLight * (back ? 0.75 : 1.0) + uSunLight * (back ? 0.35 + 0.35 * lit : 0.35 + 0.65 * lit) + uSunLight * uGlow * along * along * along * 0.8;
        gl_FragColor = vec4(atmoFog(max(c, 0.0) * light, vView), cover);
      }`,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  });
  return { object: new THREE.Mesh(geometry, material) };
}
