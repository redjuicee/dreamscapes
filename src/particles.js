import * as THREE from 'three';

// Soft point sprites that live in a box wrapped around the camera: snow, dust motes, fireflies.
export function createParticles({
  rng,
  count,
  box,
  color,
  size,
  velocity = [0, 0, 0],
  sway = 0.5,
  additive = true,
  opacity = 1,
  twinkle = 0,
}) {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rng.next() - 0.5) * box[0];
    positions[i * 3 + 1] = (rng.next() - 0.5) * box[1];
    positions[i * 3 + 2] = (rng.next() - 0.5) * box[2];
    seeds[i] = rng.next();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

  const uniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(color[0]).multiplyScalar(color[1] ?? 1) },
    uSize: { value: size },
    uScale: { value: 800 },
    uBox: { value: new THREE.Vector3(...box) },
    uCenter: { value: new THREE.Vector3() },
    uVel: { value: new THREE.Vector3(...velocity) },
    uSway: { value: sway },
    uOpacity: { value: opacity },
    uTwinkle: { value: twinkle },
  };

  const material = new THREE.ShaderMaterial({
    name: 'Particles',
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime;
      uniform float uSize;
      uniform float uScale;
      uniform float uSway;
      uniform float uTwinkle;
      uniform vec3 uBox;
      uniform vec3 uCenter;
      uniform vec3 uVel;
      varying float vAlpha;
      void main() {
        vec3 p = position + uVel * uTime * (0.7 + 0.6 * aSeed);
        p.x += sin(uTime * 0.6 + aSeed * 40.0) * uSway;
        p.z += cos(uTime * 0.5 + aSeed * 23.0) * uSway;
        p.y += sin(uTime * 0.4 + aSeed * 13.0) * uSway * 0.5;
        p = mod(p - uCenter + uBox * 0.5, uBox) - uBox * 0.5 + uCenter;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        float dist = -mv.z;
        gl_PointSize = uSize * uScale * (0.6 + aSeed * 0.8) / max(dist, 0.1);
        vec3 rel = abs(p - uCenter) / (uBox * 0.5);
        float edge = 1.0 - smoothstep(0.7, 1.0, max(rel.x, max(rel.y, rel.z)));
        float tw = mix(1.0, 0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 3.0) + aSeed * 50.0), uTwinkle);
        vAlpha = edge * tw * smoothstep(0.4, 2.5, dist);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(uColor, a * a * vAlpha * uOpacity);
      }`,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 10;

  return {
    object: points,
    update(t, camera, drawingHeight) {
      uniforms.uTime.value = t;
      uniforms.uCenter.value.copy(camera.position);
      uniforms.uScale.value = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
  };
}
