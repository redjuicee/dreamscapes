import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from './atmosphere.js';

// A loose flock gliding in wide circles, with the odd run of wing beats. Every bird is a dozen
// triangles and all the motion is in the vertex shader.
export function createBirds(atmo, { rng, count = 12, center, radius = [30, 60], height = [20, 40], span = [1.2, 1.7], speed = [6, 9], color = [0.02, 0.02, 0.03], beat = 0.5 }) {
  // wings along x (tip at 1), body along z (nose at -z)
  const pos = [];
  const tri = (a, b, c) => pos.push(...a, ...b, ...c);
  for (const s of [-1, 1]) {
    const root0 = [0, 0, -0.14];
    const root1 = [0, 0, 0.16];
    const mid0 = [s * 0.45, 0, -0.2];
    const mid1 = [s * 0.42, 0, 0.08];
    const tip = [s, 0, 0.12];
    tri(root0, mid0, root1);
    tri(mid0, mid1, root1);
    tri(mid0, tip, mid1);
  }
  tri([-0.05, 0.02, -0.1], [0.05, 0.02, -0.1], [0, 0, -0.36]);
  tri([-0.05, 0.02, -0.1], [0, 0, 0.34], [0.05, 0.02, -0.1]);
  tri([-0.02, 0, 0.2], [-0.09, 0, 0.42], [0.09, 0, 0.42]);

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.instanceCount = count;
  const a = new Float32Array(count * 4);
  const b = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    a.set([center[0] + rng.range(-1, 1) * radius[0] * 0.5, rng.range(height[0], height[1]), center[1] + rng.range(-1, 1) * radius[0] * 0.5, rng.range(radius[0], radius[1])], i * 4);
    b.set([rng.range(0, Math.PI * 2), rng.range(speed[0], speed[1]) * (rng.next() < 0.75 ? 1 : -1), rng.range(span[0], span[1]) / 2, rng.next()], i * 4);
  }
  geometry.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  geometry.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));

  const material = new THREE.ShaderMaterial({
    name: 'Birds',
    uniforms: { ...atmo.uniforms, uInk: { value: new THREE.Color(...color) }, uBeat: { value: beat } },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uBeat;
      attribute vec4 aA; // centre x, y, z and circle radius
      attribute vec4 aB; // phase, speed (signed), half span, seed
      varying vec3 vViewPos;
      void main() {
        float seed = aB.w;
        float ang = aB.x + uTime * aB.y / aA.w;
        float dir = sign(aB.y);
        vec3 c = aA.xyz;
        c.y += sin(uTime * 0.21 + seed * 30.0) * 2.5 + sin(ang * 2.0 + seed * 9.0) * 1.5;
        vec3 p0 = c + vec3(cos(ang), 0.0, sin(ang) * 0.7) * aA.w;
        // flying direction along the ellipse; its length is never zero
        vec3 f = normalize(vec3(-sin(ang), 0.0, cos(ang) * 0.7) * dir);
        vec3 r = vec3(-f.z, 0.0, f.x);
        // glide most of the time, then a run of wing beats
        float run = smoothstep(1.0 - uBeat, 1.15 - uBeat, 0.5 + 0.5 * sin(uTime * 0.5 + seed * 50.0));
        float flap = sin(uTime * (7.5 + seed * 2.0) + seed * 20.0) * run;
        float w = abs(position.x);
        float lift = w * (0.16 + 0.55 * flap) + max(w - 0.45, 0.0) * (-0.25 + 0.4 * flap);
        vec3 q = position;
        float bank = 0.35 * dir;
        vec3 up = normalize(vec3(0.0, 1.0, 0.0) + r * bank);
        vec3 side = normalize(cross(f, up));
        vec3 wp = p0 + (side * q.x - f * q.z + up * (q.y + lift)) * aB.z;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uInk;
      varying vec3 vViewPos;
      void main() { gl_FragColor = vec4(atmoFog(uInk, vViewPos), 1.0); }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}
