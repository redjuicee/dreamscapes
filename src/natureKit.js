import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from './atmosphere.js';
import { mix3, smoothstep } from './util.js';

// Small helpers shared by the calm nature scenes (sakura pond, coral reef, lavender fields):
// procedural plants with their light baked into vertex colours, and a gentle sway in the
// vertex shader that still uses the shared atmosphere fog.

// Make every part non-indexed with the same attributes, so they can be merged.
function prep(g) {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  out.deleteAttribute('uv');
  return out;
}

export function paint(geometry, fn) {
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = fn(pos.getX(i), pos.getY(i), pos.getZ(i), nor.getX(i), nor.getY(i), nor.getZ(i));
    col[i * 3] = c[0];
    col[i * 3 + 1] = c[1];
    col[i * 3 + 2] = c[2];
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geometry;
}

// A thin limb from a to b (THREE.Vector3), tapering from r0 to r1.
export function limb(a, b, r0, r1, segments = 5) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, segments, 1, true);
  g.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  g.applyQuaternion(q);
  g.translate(a.x, a.y, a.z);
  return g;
}

// A soft round puff with normals pointing out from its centre, so baked light reads as volume.
export function puff(center, radius, squash = 0.75, detail = 1, lumpy = 0.12) {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    // Same lump for the same direction, so shared corners stay welded.
    const k = 1 + lumpy * Math.sin(x * 37.1 / radius + z * 11.7 / radius) * Math.cos(y * 23.3 / radius);
    x = (x / len) * radius * k;
    y = (y / len) * radius * k * squash;
    z = (z / len) * radius * k;
    pos.setXYZ(i, x + center.x, y + center.y, z + center.z);
    const n = new THREE.Vector3(x, y / (squash * squash), z).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  return g;
}

// Bake sun, sky and ground light into existing vertex colours. `translucency` lets light leak
// through petals and leaves from behind, which is what makes blossoms glow against the sun.
export function bakeLight(geometry, light, { translucency = 0.25, sunScale = 1 } = {}) {
  const L = light.sunDir.clone().normalize();
  const nor = geometry.attributes.normal;
  const col = geometry.attributes.color;
  for (let i = 0; i < col.count; i++) {
    const nx = nor.getX(i);
    const ny = nor.getY(i);
    const nz = nor.getZ(i);
    const d = nx * L.x + ny * L.y + nz * L.z;
    const direct = Math.max(0, d) * (1 - translucency) + (d * 0.5 + 0.5) * translucency;
    const up = ny * 0.5 + 0.5;
    for (let k = 0; k < 3; k++) {
      const amb = light.ground[k] + (light.sky[k] - light.ground[k]) * up;
      col.array[i * 3 + k] *= light.sun[k] * direct * sunScale + amb;
    }
  }
  col.needsUpdate = true;
  return geometry;
}

// A broadleaf tree about one unit tall: a leaning trunk, a few limbs and a canopy of puffs.
// Used for cherry trees in bloom and for the lone oaks above the lavender.
export function broadleafGeometry({
  rng,
  light,
  bark,
  leafDark,
  leafLight,
  leafTip = null,
  puffs = 16,
  spread = 0.42,
  crown = 0.66,
  translucency = 0.3,
  droop = 0,
  detail = 1, // puff subdivision: 0 for distant trees, 2 for hero trees close to the camera
  puffSize = [0.11, 0.19],
  limbSegments = 5,
  speckle = 0, // per-vertex brightness jitter, so a crown of blossom reads as many small clusters
  underside = 0.45, // how far the undersides of the puffs fall into leafDark
}) {
  const parts = [];
  const lean = new THREE.Vector3(rng.range(-0.08, 0.08), 0, rng.range(-0.08, 0.08));
  const base = new THREE.Vector3(0, -0.04, 0);
  const fork = new THREE.Vector3(lean.x, crown * 0.6, lean.z);
  parts.push(paint(prep(limb(base, fork, 0.05, 0.034, limbSegments + 1)), () => bark));

  const tips = [];
  const limbs = 4 + Math.floor(rng.next() * 3);
  for (let i = 0; i < limbs; i++) {
    const az = (i / limbs) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const rise = rng.range(0.45, 0.95);
    const len = rng.range(0.26, 0.38);
    const start = fork.clone().add(new THREE.Vector3(0, rng.range(-0.06, 0.04), 0));
    const mid = start.clone().add(new THREE.Vector3(Math.cos(az) * len * 0.55, Math.sin(rise) * len * 0.55, Math.sin(az) * len * 0.55));
    const end = mid.clone().add(new THREE.Vector3(Math.cos(az) * len * 0.5, Math.sin(rise * 0.7) * len * 0.35 - droop * 0.08, Math.sin(az) * len * 0.5));
    parts.push(paint(prep(limb(start, mid, 0.026, 0.017, limbSegments)), () => bark));
    parts.push(paint(prep(limb(mid, end, 0.017, 0.009, Math.max(3, limbSegments - 1))), () => bark));
    tips.push(end, mid.clone().lerp(end, 0.4));
  }

  const top = crown + 0.08;
  for (let i = 0; i < puffs; i++) {
    let c;
    if (i < tips.length) c = tips[i].clone().add(new THREE.Vector3(0, rng.range(0.02, 0.07), 0));
    else {
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * spread * 0.85;
      c = new THREE.Vector3(lean.x + Math.cos(a) * r, top - (r / spread) * 0.16 + rng.range(-0.05, 0.08), lean.z + Math.sin(a) * r);
    }
    const rad = rng.range(puffSize[0], puffSize[1]) * (spread / 0.42);
    const g = prep(puff(c, rad, rng.range(0.62, 0.8), detail));
    const tint = rng.range(-0.12, 0.12);
    paint(g, (x, y, z, nx, ny) => {
      const local = (y - c.y) / rad; // -1 .. 1 inside the puff
      const height = smoothstep(crown * 0.7, top + 0.15, y);
      let col = mix3(leafDark, leafLight, smoothstep(-0.9, 0.8, local) * 0.75 + height * 0.25);
      if (leafTip) col = mix3(col, leafTip, smoothstep(0.35, 1, local) * 0.5);
      if (ny < -0.4) col = mix3(col, leafDark, underside); // shaded underside
      if (speckle) {
        const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
        const j = 1 + speckle * ((h - Math.floor(h)) * 2 - 1);
        col = [col[0] * j, col[1] * j, col[2] * j];
      }
      return [col[0] * (1 + tint), col[1] * (1 + tint * 0.6), col[2] * (1 + tint * 0.3)];
    });
    parts.push(g);
  }

  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency });
}

let swayCount = 0;

// Patch an atmosphere material so vertices sway with the water or the wind. The sway grows
// with height above the model's base, so roots stay put while tips drift.
export function withSway(material, atmo, { amount = 0.06, speed = 1, height = 1, axis = [1, 0.4], key = 'sway' } = {}) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  const id = `${key}-${swayCount++}`;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.uniforms.uSwayAmount = { value: amount };
    shader.uniforms.uSwaySpeed = { value: speed };
    shader.uniforms.uSwayHeight = { value: height };
    shader.uniforms.uSwayAxis = { value: new THREE.Vector2(axis[0], axis[1]).normalize() };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uTime;\nuniform float uSwayAmount;\nuniform float uSwaySpeed;\nuniform float uSwayHeight;\nuniform vec2 uSwayAxis;',
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        {
          vec2 swayBase = vec2(0.0);
          #ifdef USE_INSTANCING
            swayBase = instanceMatrix[3].xz;
          #endif
          float hgt = clamp(position.y / uSwayHeight, 0.0, 1.5);
          float bend = hgt * hgt;
          float ph = dot(swayBase, vec2(0.071, 0.053)) + uTime * uSwaySpeed;
          float s = sin(ph) * 0.7 + sin(ph * 2.13 + 1.7) * 0.3;
          float gust = 0.6 + 0.4 * sin(uTime * uSwaySpeed * 0.23 + swayBase.x * 0.011);
          transformed.xz += uSwayAxis * s * gust * uSwayAmount * bend;
          transformed.xz += vec2(-uSwayAxis.y, uSwayAxis.x) * sin(ph * 1.37 + 4.0) * uSwayAmount * 0.35 * bend;
        }`,
      );
  };
  material.customProgramCacheKey = () => `dreamscapes-atmosphere-${id}`;
  return material;
}

// Scatter any baked-colour geometry as instances (like trees.js), but with a material of your
// choosing (for example one made with withSway) and an optional size bias per spot.
export function scatterInstances({ geometry, material, count, rng, area, heightAt, accept, minScale, maxScale, spin = true, tilt = 0.05, sink = 0.03, shade, aspect = [0.8, 1.1] }) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  let placed = 0;
  for (let tries = 0; tries < count * 12 && placed < count; tries++) {
    const x = rng.range(area[0], area[1]);
    const z = rng.range(area[2], area[3]);
    const ok = accept ? accept(x, z, rng) : true;
    if (!ok) continue;
    const bias = typeof ok === 'number' ? ok : 1;
    const k = rng.range(minScale, maxScale) * bias;
    const w = k * rng.range(aspect[0], aspect[1]);
    p.set(x, heightAt(x, z) - k * sink, z);
    e.set(rng.range(-tilt, tilt), spin ? rng.range(0, Math.PI * 2) : 0, rng.range(-tilt, tilt));
    q.setFromEuler(e);
    s.set(w, k, w);
    m.compose(p, q, s);
    mesh.setMatrixAt(placed, m);
    const v = rng.range(0.82, 1.12) * (shade ? shade(x, z) : 1);
    c.setRGB(v * rng.range(0.94, 1.05), v, v * rng.range(0.94, 1.06));
    mesh.setColorAt(placed, c);
    placed++;
  }
  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

