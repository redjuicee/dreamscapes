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

  // Bake light: sun from one side, sky from above, a little bounce from below.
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
