import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL } from './atmosphere.js';

// Open water: Gerstner swells in the vertex shader, fine analytic ripples per pixel,
// sky reflections from the shared atmosphere and a sun glitter path.
export function createOcean(atmo, opts) {
  const {
    deep = '#04121f',
    scatter = '#1d5a62',
    waves,
    windAngle = 0,
    specPower = 1400,
    specStrength = 1,
    detail = 1,
    extent = 6000,
    segments = 320,
    facetLift = 0.1, // how far the visible wave faces tilt reflections up into the darker sky
    reflectivity = 1,
    foam = 0, // how much of the crests breaks into thin lace
  } = opts;

  const geometry = new THREE.PlaneGeometry(2, 2, segments, segments);
  geometry.rotateX(-Math.PI / 2);

  const material = new THREE.ShaderMaterial({
    name: 'Ocean',
    defines: { WAVE_COUNT: waves.length, ...(foam > 0 ? { FOAM: 1 } : {}) },
    uniforms: {
      ...atmo.uniforms,
      uWaves: { value: waves.map(([a, steep, len]) => new THREE.Vector4(Math.cos(a), Math.sin(a), steep, len)) },
      uExtent: { value: extent },
      uWarp: { value: 6.0 },
      uDeep: { value: new THREE.Color(deep) },
      uScatter: { value: new THREE.Color(scatter) },
      uSpecPow: { value: specPower },
      uSpecStrength: { value: specStrength },
      uWindAngle: { value: windAngle },
      uDetail: { value: detail },
      uFacetLift: { value: facetLift },
      uReflectivity: { value: reflectivity },
      uCrestFoam: { value: foam },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec4 uWaves[WAVE_COUNT];
      uniform float uExtent;
      uniform float uWarp;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vViewPos;
      varying float vCrest;

      vec3 gerstner(vec4 w, vec2 p, inout vec3 T, inout vec3 B) {
        float k = 6.2831853 / w.w;
        float c = sqrt(9.8 / k);
        vec2 d = normalize(w.xy);
        float f = k * (dot(d, p) - c * uTime * 0.6);
        float a = w.z / k;
        float s = sin(f);
        float co = cos(f);
        T += vec3(-d.x * d.x * (w.z * s), d.x * (w.z * co), -d.x * d.y * (w.z * s));
        B += vec3(-d.x * d.y * (w.z * s), d.y * (w.z * co), -d.y * d.y * (w.z * s));
        return vec3(d.x * (a * co), a * s, d.y * (a * co));
      }

      void main() {
        // Grid cells grow with distance so detail sits where the eye is.
        vec2 g = position.xz;
        vec2 m = sign(g) * (exp(abs(g) * uWarp) - 1.0) / (exp(uWarp) - 1.0) * uExtent;
        vec3 p = vec3(m.x, 0.0, m.y);
        vec3 T = vec3(1.0, 0.0, 0.0);
        vec3 B = vec3(0.0, 0.0, 1.0);
        vec3 disp = vec3(0.0);
        for (int i = 0; i < WAVE_COUNT; i++) disp += gerstner(uWaves[i], p.xz, T, B);
        float fade = exp(-length(m) / 2200.0);
        p += disp * fade;
        vec3 N = normalize(cross(B, T));
        vNormalW = normalize(mix(vec3(0.0, 1.0, 0.0), N, fade));
        vCrest = disp.y * fade;
        vWorld = p;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      /* glsl */ `
      uniform vec3 uDeep;
      uniform vec3 uScatter;
      uniform float uSpecPow;
      uniform float uSpecStrength;
      uniform float uWindAngle;
      uniform float uDetail;
      uniform float uFacetLift;
      uniform float uReflectivity;
      uniform float uCrestFoam;
      varying vec3 vWorld;
      varying vec3 vNormalW;
      varying vec3 vViewPos;
      varying float vCrest;

      // Slope of a sum of small wind-driven ripples (analytic, so no textures needed). Ripples
      // shorter than about two pixels fade out, which stops them shimmering into moire far away.
      vec2 rippleSlope(vec2 p, float dist, float footprint) {
        vec2 grad = vec2(0.0);
        float lambda = 5.0;
        float amp = 0.04;
        for (int i = 0; i < 12; i++) {
          float fi = float(i);
          float a = uWindAngle + (dsHash12(vec2(fi, 3.1)) - 0.5) * 2.6;
          vec2 d = vec2(cos(a), sin(a));
          float k = 6.2831853 / lambda;
          float w = sqrt(9.8 * k);
          float ph = k * dot(d, p) - w * uTime * 0.8 + fi * 1.7;
          float att = exp(-dist / (lambda * 70.0)) * (1.0 - smoothstep(0.25, 0.6, footprint / lambda));
          grad += d * (amp * k * cos(ph)) * att;
          lambda *= 0.76;
          amp *= 0.8;
        }
        return grad;
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = length(V);
        V /= dist;
        vec2 fw = fwidth(vWorld.xz);
        vec2 gr = rippleSlope(vWorld.xz, dist, max(fw.x, fw.y)) * uDetail;
        vec3 N = normalize(vNormalW + vec3(-gr.x, 0.0, -gr.y));
        float NdV = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y) + 0.002;
        R = normalize(R);
        // At a glancing angle we mostly see the wave faces turned towards us, and they mirror the
        // sky higher up than a flat sea would: lift the reflected ray a little with distance, so
        // the water reads darker and richer than the glowing horizon above it.
        vec3 Rs = normalize(vec3(R.x, R.y + uFacetLift * smoothstep(5.0, 600.0, dist), R.z));
        vec3 refl = atmoSky(Rs, 0.0) * uReflectivity;

        // Sun glitter: sharp up close, widening into a soft path towards the horizon.
        float sp = mix(uSpecPow, uSpecPow * 0.06, smoothstep(20.0, 3500.0, dist));
        float spec = pow(max(dot(R, uSunDir), 0.0), sp) * (sp + 8.0) / 25.13;

        vec3 sunFlat = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-4);
        vec3 viewFlat = normalize(vec3(-V.x, 0.0, -V.z) + 1e-4);
        float back = pow(max(dot(viewFlat, sunFlat), 0.0), 3.0);
        vec3 body = uDeep + uScatter * (0.03 + max(vCrest, 0.0) * 0.18 * (0.3 + back));

        vec3 col = mix(body, refl, fres) + uSunColor * spec * uSpecStrength;
        #ifdef FOAM
        {
          // lace torn off the crests, drifting slower than the swell that carries it
          vec2 fp = vWorld.xz + vec2(cos(uWindAngle), sin(uWindAngle)) * uTime * 0.35;
          fp += 1.6 * vec2(dsNoise(fp * 0.21), dsNoise(fp * 0.21 + 9.0));
          float web = min(abs(dsNoise(fp * 0.55) - 0.5), abs(dsNoise(fp * 1.27 + 5.0) - 0.5) * 1.3);
          float far = max(fw.x, fw.y);
          float lace = 1.0 - smoothstep(0.012, 0.05 + far * 0.3, web);
          float where = smoothstep(0.55, 1.35, vCrest + (dsNoise(fp * 0.045) - 0.5) * 1.5);
          vec3 lit = atmoBase(vec3(0.0, 1.0, 0.0)) * 0.55 + uSunColor * (0.16 + 0.35 * back);
          col = mix(col, lit, lace * where * uCrestFoam * (1.0 - smoothstep(0.35, 1.6, far)));
        }
        #endif
        col = atmoFog(col, vViewPos);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh };
}
