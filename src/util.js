import * as THREE from 'three';

// Small, fast, seedable PRNG (mulberry32).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeRng(seed) {
  const next = mulberry32(seed);
  return {
    next,
    random: next, // lets three's SimplexNoise take this object directly
    range: (a, b) => a + (b - a) * next(),
    pick: (list) => list[Math.floor(next() * list.length) % list.length],
    sign: () => (next() < 0.5 ? -1 : 1),
  };
}

export const DEG = Math.PI / 180;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Direction towards a light, from a compass heading (0 = straight ahead, -Z) and an elevation.
export function sunDirection(azimuthDeg, elevationDeg) {
  const az = azimuthDeg * DEG;
  const el = elevationDeg * DEG;
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}

export function heading(azimuthDeg) {
  const az = azimuthDeg * DEG;
  return new THREE.Vector3(Math.sin(az), 0, -Math.cos(az));
}

// sRGB hex -> linear RGB triple, optionally scaled (handy for HDR light colours).
export function lin(hex, k = 1) {
  const c = new THREE.Color(hex);
  return [c.r * k, c.g * k, c.b * k];
}

export function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function fbm2(noise, x, z, octaves = 5, gain = 0.5, lacunarity = 2.0) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise.noise(x * f + i * 31.7, z * f - i * 17.3);
    norm += amp;
    amp *= gain;
    f *= lacunarity;
  }
  return sum / norm; // about -1..1
}

// Ridged multifractal: sharp crests, the backbone of mountain ranges and dunes.
export function ridged2(noise, x, z, octaves = 6) {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise.noise(x * f + i * 17.3, z * f - i * 9.1));
    n *= n;
    n *= weight;
    weight = clamp(n * 2, 0, 1);
    sum += n * amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum; // about 0..1
}
