import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from './atmosphere.js';
import { lerp, mix3, smoothstep } from './util.js';

function paint(geometry, fn) {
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
}

// A layered conifer, one unit tall, with its lighting baked into vertex colours.
export function pineGeometry({ rng, leafDark, leafLight, trunk, snow = null, light, layers = 6, segments = 7, slim = 1 }) {
  const parts = [];
  const trunkGeo = new THREE.CylinderGeometry(0.03, 0.055, 0.3, 5, 1, true);
  trunkGeo.translate(0, 0.15, 0);
  paint(trunkGeo, () => trunk);
  parts.push(trunkGeo);

  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1);
    const r = lerp(0.34, 0.09, t) * slim;
    const h = lerp(0.3, 0.22, t);
    const y = 0.14 + t * 0.64;
    const cone = new THREE.ConeGeometry(r, h, segments, 1, false);
    cone.rotateY(rng.range(0, Math.PI * 2));
    cone.translate(0, y + h / 2, 0);
    paint(cone, (px, py, pz, nx, ny) => {
      const local = Math.min(1, Math.max(0, (py - y) / h));
      let c = mix3(leafDark, leafLight, Math.min(1, local * 0.75 + t * 0.4));
      if (ny < -0.5) c = mix3(leafDark, [0, 0, 0], 0.4);
      if (snow) c = mix3(c, snow, smoothstep(0.25, 0.85, local) * smoothstep(-0.1, 0.6, ny) * 0.75);
      return c;
    });
    parts.push(cone);
  }

  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());

  return bakeNeedles(geometry, light);
}

// A fir for close up: a dozen drooping skirts of separate boughs, each skirt ragged in its own way,
// so the outline is feathered instead of a stack of cones. About five times the triangles of
// pineGeometry, so use it for the few hundred trees nearest the camera.
export function firGeometry({ rng, leafDark, leafLight, trunk, snow = null, light, tiers = 14, boughs = 11, slim = 1 }) {
  const pos = [];
  const nor = [];
  const col = [];
  const put = (p, n, c) => {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    pos.push(p[0], p[1], p[2]);
    nor.push(n[0] / l, n[1] / l, n[2] / l);
    col.push(c[0], c[1], c[2]);
  };
  // trunk
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const b = ((i + 1) / 6) * Math.PI * 2;
    const at = (q, r, y) => [Math.cos(q) * r, y, Math.sin(q) * r];
    const n = (q) => [Math.cos(q), 0, Math.sin(q)];
    const quad = [[a, 0.022, 0], [b, 0.022, 0], [b, 0.012, 0.5], [a, 0.022, 0], [b, 0.012, 0.5], [a, 0.012, 0.5]];
    for (const [q, r, y] of [...quad].reverse()) put(at(q, r, y), n(q), trunk);
  }
  const deep = mix3(leafDark, [0, 0, 0], 0.45);
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = 0.13 + 0.8 * Math.pow(t, 0.92);
    const R = (0.25 * Math.pow(1 - t, 0.85) + 0.022) * slim * rng.range(0.9, 1.1);
    const n = Math.max(5, Math.round(boughs * (1 - t * 0.35)));
    const rise = 0.035 + R * 0.45; // how far up the trunk the boughs start
    const turn = rng.range(0, Math.PI * 2);
    const tips = [];
    for (let k = 0; k < n; k++) {
      const a = turn + ((k + rng.range(-0.22, 0.22)) / n) * Math.PI * 2;
      const r = R * rng.range(0.78, 1.18);
      tips.push({ a, r, y: y - R * rng.range(0.1, 0.34), v: rng.range(0.82, 1.18) });
    }
    const apex = [0, y + rise, 0];
    for (let k = 0; k < n; k++) {
      const p = tips[k];
      const q = tips[(k + 1) % n];
      let aq = q.a;
      if (aq < p.a) aq += Math.PI * 2;
      const am = (p.a + aq) / 2;
      const rm = R * 0.52;
      const P = [Math.cos(p.a) * p.r, p.y, Math.sin(p.a) * p.r];
      const Q = [Math.cos(q.a) * q.r, q.y, Math.sin(q.a) * q.r];
      const V = [Math.cos(am) * rm, y + rise * 0.28, Math.sin(am) * rm]; // the notch between two boughs
      const nP = [Math.cos(p.a), 0.75, Math.sin(p.a)];
      const nQ = [Math.cos(q.a), 0.75, Math.sin(q.a)];
      const nV = [Math.cos(am) * 0.7, 0.9, Math.sin(am) * 0.7];
      const tip = (w) => {
        const c = mix3(leafDark, leafLight, Math.min(1, (0.55 + t * 0.4) * w));
        return snow ? mix3(c, snow, 0.55) : c;
      };
      const inner = snow ? mix3(leafDark, snow, 0.18) : deep;
      const notch = snow ? mix3(deep, snow, 0.12) : deep;
      const top = snow ? mix3(leafDark, snow, 0.5) : mix3(leafDark, leafLight, 0.25 + t * 0.3);
      // each bough: two facets running from the trunk to its tip, darker in the notches
      put(apex, [Math.cos(p.a) * 0.6, 1, Math.sin(p.a) * 0.6], top), put(V, nV, notch), put(P, nP, tip(p.v));
      put(apex, [Math.cos(q.a) * 0.6, 1, Math.sin(q.a) * 0.6], top), put(Q, nQ, tip(q.v)), put(V, nV, notch);
      // and the shaded underside
      const hub = [0, y + rise * 0.1, 0];
      put(hub, [0, -1, 0], deep), put(P, [0, -1, 0], inner), put(V, [0, -1, 0], deep);
      put(hub, [0, -1, 0], deep), put(V, [0, -1, 0], deep), put(Q, [0, -1, 0], inner);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return bakeNeedles(geometry, light);
}

// Bake light: sun from one side, sky from above, a little bounce from below.
function bakeNeedles(geometry, light) {
  const L = light.sunDir.clone().normalize();
  const nor = geometry.attributes.normal;
  const col = geometry.attributes.color;
  for (let i = 0; i < col.count; i++) {
    const nx = nor.getX(i);
    const ny = nor.getY(i);
    const nz = nor.getZ(i);
    const ndl = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
    const up = ny * 0.5 + 0.5;
    const wrap = Math.max(0, (nx * L.x + nz * L.z) * 0.5 + 0.5) * 0.25; // light leaking through needles
    for (let k = 0; k < 3; k++) {
      const amb = light.ground[k] + (light.sky[k] - light.ground[k]) * up;
      const v = col.array[i * 3 + k] * (light.sun[k] * (ndl * 0.75 + wrap) + amb);
      col.array[i * 3 + k] = v;
    }
  }
  col.needsUpdate = true;
  return geometry;
}

// Scatter instances over terrain. `accept` filters spots, `shade` darkens trees standing in shadow.
export function scatterTrees({ atmo, geometry, count, rng, area, heightAt, accept, minScale, maxScale, shade }) {
  const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  let placed = 0;
  for (let tries = 0; tries < count * 10 && placed < count; tries++) {
    const x = rng.range(area[0], area[1]);
    const z = rng.range(area[2], area[3]);
    if (!accept(x, z, rng)) continue;
    const k = rng.range(minScale, maxScale);
    const w = k * rng.range(0.7, 1.05);
    p.set(x, heightAt(x, z) - k * 0.03, z);
    e.set(rng.range(-0.04, 0.04), 0, rng.range(-0.04, 0.04));
    q.setFromEuler(e);
    s.set(w, k, w);
    m.compose(p, q, s);
    mesh.setMatrixAt(placed, m);
    const v = rng.range(0.78, 1.12) * (shade ? shade(x, z) : 1);
    c.setRGB(v * rng.range(0.94, 1.04), v, v * rng.range(0.94, 1.06));
    mesh.setColorAt(placed, c);
    placed++;
  }
  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// Backlit needles glow at their edges. Adds a rim of sunlight to a scattered tree mesh: strongest
// on silhouette edges, when you look towards the sun, and on trees that stand in sunlight.
export function addTreeRim(mesh, color, strength = 1) {
  const material = mesh.material;
  const base = material.onBeforeCompile;
  const uRim = { value: new THREE.Color(...color).multiplyScalar(strength) };
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uRimColor = uRim;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunDir;\nuniform vec3 uRimColor;\nvarying vec3 vRim;')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
        {
          mat4 toWorld = modelMatrix * instanceMatrix;
          vec3 n = normalize(mat3(toWorld) * normal);
          vec3 v = normalize(cameraPosition - (toWorld * vec4(transformed, 1.0)).xyz);
          float edge = pow(1.0 - min(abs(dot(n, v)), 1.0), 2.5);
          float towardsSun = max(dot(-v, uSunDir), 0.0);
          float lit = clamp(dot(n, uSunDir) * 0.6 + 0.5, 0.0, 1.0);
          vRim = uRimColor * edge * lit * (0.2 + 0.8 * towardsSun * towardsSun);
          #ifdef USE_INSTANCING_COLOR
            vRim *= instanceColor * instanceColor;
          #endif
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vRim;')
      .replace('gl_FragColor.rgb = atmoFog(', 'gl_FragColor.rgb += vRim;\n  gl_FragColor.rgb = atmoFog(');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-rim';
  return mesh;
}
