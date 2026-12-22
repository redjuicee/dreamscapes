import * as THREE from 'three';
import { withAtmosphere } from './atmosphere.js';

// Builds a heightfield and bakes its lighting (sun, soft terrain shadows, sky light and
// ambient occlusion) into vertex colours once, so it costs almost nothing per frame.
export function buildTerrain(opts) {
  const {
    atmo,
    size,
    segments,
    center = [0, 0],
    height,
    albedo,
    sunDir,
    sun,
    sky,
    ground,
    shadowSoftness = 10,
    shadowReach = 0.4,
    aoStrength = 0.025,
    aoRadius = 5,
    erode = null, // { passes, talus }: let slopes steeper than `talus` (rise over run) crumble
    rim = null, // optional [r,g,b] light added on slopes facing away from the sun
  } = opts;

  const n = segments + 1;
  const step = size / segments;
  const x0 = center[0] - size / 2;
  const z0 = center[1] - size / 2;

  const H = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const z = z0 + j * step;
    for (let i = 0; i < n; i++) H[j * n + i] = height(x0 + i * step, z);
  }

  if (erode) crumble(H, n, step, erode);

  const sampleRaw = (fx, fz) => {
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const i1 = Math.min(i + 1, segments);
    const j1 = Math.min(j + 1, segments);
    const a = H[j * n + i];
    const b = H[j * n + i1];
    const c = H[j1 * n + i];
    const d = H[j1 * n + i1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  };

  const heightAt = (x, z) => {
    const fx = Math.min(Math.max((x - x0) / step, 0), segments - 1e-6);
    const fz = Math.min(Math.max((z - z0) / step, 0), segments - 1e-6);
    return sampleRaw(fx, fz);
  };

  // Normals from central differences.
  const N = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const hl = H[j * n + Math.max(i - 1, 0)];
      const hr = H[j * n + Math.min(i + 1, segments)];
      const hd = H[Math.max(j - 1, 0) * n + i];
      const hu = H[Math.min(j + 1, segments) * n + i];
      let nx = (hl - hr) / (2 * step);
      let nz = (hd - hu) / (2 * step);
      let ny = 1;
      const len = Math.hypot(nx, ny, nz);
      const k = (j * n + i) * 3;
      N[k] = nx / len;
      N[k + 1] = ny / len;
      N[k + 2] = nz / len;
    }
  }

  // Soft shadows: march across the heightfield towards the sun.
  const S = new Float32Array(n * n).fill(1);
  const L = sunDir.clone().normalize();
  const horiz = Math.hypot(L.x, L.z);
  if (L.y > 0 && horiz > 1e-4) {
    const lx = L.x / horiz;
    const lz = L.z / horiz;
    const tanE = L.y / horiz;
    const reach = size * shadowReach;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const h0 = H[j * n + i] + 0.5;
        let s = 1;
        let t = step * 0.8;
        while (t < reach) {
          const fx = i + (lx * t) / step;
          const fz = j + (lz * t) / step;
          if (fx < 0 || fz < 0 || fx > segments || fz > segments) break;
          const diff = h0 + t * tanE - sampleRaw(Math.min(fx, segments - 1e-6), Math.min(fz, segments - 1e-6));
          s = Math.min(s, (shadowSoftness * diff) / t);
          if (s <= 0) break;
          t += step * 0.7 + t * 0.045;
        }
        s = Math.max(0, Math.min(1, s));
        S[j * n + i] = s * s * (3 - 2 * s);
      }
    }
  }

  // Ambient occlusion: how far a point sits below its blurred surroundings.
  const blur = boxBlur(H, n, aoRadius);
  const blur2 = boxBlur(H, n, aoRadius * 4);

  const positions = new Float32Array(n * n * 3);
  const colors = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      const x = x0 + i * step;
      const z = z0 + j * step;
      const h = H[idx];
      const nx = N[idx * 3];
      const ny = N[idx * 3 + 1];
      const nz = N[idx * 3 + 2];
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = z;

      const cav = Math.max(0, blur[idx] - h) * aoStrength + Math.max(0, blur2[idx] - h) * aoStrength * 0.35;
      const ao = 1 / (1 + cav);
      const ndl = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
      const direct = ndl * S[idx];
      const up = ny * 0.5 + 0.5;
      const alb = albedo(x, z, h, nx, ny, nz, S[idx]);
      for (let k = 0; k < 3; k++) {
        let light = sun[k] * direct + (ground[k] + (sky[k] - ground[k]) * up) * ao;
        if (rim) light += rim[k] * Math.max(0, -(nx * L.x + nz * L.z)) * ao;
        colors[idx * 3 + k] = alb[k] * light;
      }
    }
  }

  const index = new Uint32Array(segments * segments * 6);
  let p = 0;
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      index[p++] = a;
      index[p++] = c;
      index[p++] = b;
      index[p++] = b;
      index[p++] = c;
      index[p++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();

  const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
  const mesh = new THREE.Mesh(geometry, material);

  const shadowAt = (x, z) => {
    const fx = Math.min(Math.max((x - x0) / step, 0), segments - 1e-6);
    const fz = Math.min(Math.max((z - z0) / step, 0), segments - 1e-6);
    return S[Math.round(fz) * n + Math.round(fx)];
  };
  const normalAt = (x, z) => {
    const fx = Math.min(Math.max((x - x0) / step, 0), segments);
    const fz = Math.min(Math.max((z - z0) / step, 0), segments);
    const k = (Math.round(fz) * n + Math.round(fx)) * 3;
    return [N[k], N[k + 1], N[k + 2]];
  };

  return { mesh, heightAt, shadowAt, normalAt };
}

// Thermal erosion: rock slides off anything steeper than the talus angle onto its lowest
// neighbour. A few dozen passes turn needles left by the noise into believable crags and scree.
function crumble(H, n, step, { passes = 30, talus = 1.4 }) {
  const limit = talus * step;
  const around = [-1, 1, -n, n];
  for (let pass = 0; pass < passes; pass++) {
    for (let j = 1; j < n - 1; j++) {
      for (let i = 1; i < n - 1; i++) {
        const k = j * n + i;
        let drop = 0;
        let to = -1;
        for (const o of around) {
          const d = H[k] - H[k + o];
          if (d > drop) {
            drop = d;
            to = k + o;
          }
        }
        if (drop > limit) {
          const slide = (drop - limit) * 0.4;
          H[k] -= slide;
          H[to] += slide;
        }
      }
    }
  }
}

function boxBlur(src, n, r) {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[j * n + Math.min(Math.max(i, 0), n - 1)];
    for (let i = 0; i < n; i++) {
      tmp[j * n + i] = acc / (2 * r + 1);
      acc += src[j * n + Math.min(i + r + 1, n - 1)] - src[j * n + Math.max(i - r, 0)];
    }
  }
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = -r; j <= r; j++) acc += tmp[Math.min(Math.max(j, 0), n - 1) * n + i];
    for (let j = 0; j < n; j++) {
      out[j * n + i] = acc / (2 * r + 1);
      acc += tmp[Math.min(j + r + 1, n - 1) * n + i] - tmp[Math.max(j - r, 0) * n + i];
    }
  }
  return out;
}
