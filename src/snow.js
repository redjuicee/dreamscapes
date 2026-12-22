import * as THREE from 'three';

// Per-pixel life for baked snow and mountains, on top of buildTerrain's light. Near the camera:
// wind-carved ripples and drifts that catch a low sun on one side and fall into cool shadow on the
// other, plus the odd glint of a crystal. On far slopes: gullies, ribs and ledges, lit from the same
// side as the baked light, so peaks keep their detail between the grid points of the terrain.
export function addSnowDetail(material, { windAngle = 0, shade = [0.62, 0.72, 1.0], sun = null, relief = 1, reliefScale = 1, glints = 1 } = {}) {
  const base = material.onBeforeCompile;
  const own = {
    uWindDir: { value: new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle)) },
    uSnowShade: { value: new THREE.Color(...shade) },
    uSnowRelief: { value: new THREE.Vector3(relief, 0.011 / reliefScale, glints) },
    uSnowSun: { value: sun ? new THREE.Color(...sun) : new THREE.Color(-1, 0, 0) },
  };
  material.onBeforeCompile = (shader) => {
    base(shader);
    Object.assign(shader.uniforms, own);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSnowWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSnowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        /* glsl */ `varying vec3 vSnowWorld;
        uniform vec2 uWindDir;
        uniform vec3 uSnowShade;
        uniform vec3 uSnowRelief;
        uniform vec3 uSnowSun;
        // long, low ridges along the wind, on top of broad soft drifts
        float snowRipple(vec2 p) {
          vec2 q = vec2(dot(p, uWindDir), dot(p, vec2(-uWindDir.y, uWindDir.x)));
          return dsNoise(q * vec2(0.04, 0.3)) * 0.7 + dsNoise(q * vec2(0.1, 0.75) + 3.7) * 0.25 + dsNoise(p * 0.012) * 3.0;
        }
        // sharp-crested ribs that run down a slope: three octaves, the fine ones fading with distance
        float mountainRelief(vec3 q, float px) {
          q += 0.55 * (dsNoise3(q * 0.6 + 4.0) - 0.5);
          float h = 0.0;
          float a = 0.55;
          float f = 1.0;
          for (int i = 0; i < 3; i++) {
            if (px * f > 0.9) break;
            float r = 1.0 - abs(dsNoise3(q * f * vec3(1.0, 0.42, 1.0) + float(i) * 7.3) * 2.0 - 1.0);
            h += a * r * r * (1.0 - smoothstep(0.3, 0.9, px * f));
            f *= 2.35;
            a *= 0.52;
          }
          return h;
        }
        void main() {`,
      )
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          float dist = length(vAtmoView);
          vec3 sunCol = uSnowSun.r < 0.0 ? uSunColor : uSnowSun;
          float lum = dot(gl_FragColor.rgb, vec3(0.3333));
          float snow = smoothstep(0.03, 0.12, lum);
          vec3 gx = dFdx(vSnowWorld);
          vec3 gy = dFdy(vSnowWorld);
          vec3 face = cross(gx, gy);
          face /= max(length(face), 1e-9);
          if (face.y < 0.0) face = -face;
          float steep = 1.0 - smoothstep(0.72, 0.97, face.y);
          float k2 = uSnowRelief.x * smoothstep(120.0, 700.0, dist) * mix(0.3, 1.0, steep);
          if (k2 > 0.001) {
            float px = max(length(gx), length(gy)) * uSnowRelief.y;
            vec3 q = vSnowWorld * uSnowRelief.y;
            // step along the ground towards the sun and see whether the rib rises or falls
            vec2 toSun = normalize(uSunDir.xz + vec2(1e-4));
            float e = 0.09 + px * 0.7;
            float a0 = mountainRelief(q, px);
            float a1 = mountainRelief(q + vec3(toSun.x, 0.0, toSun.y) * e, px);
            float slope = clamp((a0 - a1) / e * 0.9, -1.0, 1.0); // > 0 on the sunny side of a rib
            vec3 tone = slope > 0.0 ? mix(vec3(1.0), 0.95 + 0.75 * sunCol, slope) : mix(vec3(1.0), uSnowShade * 0.62, -slope);
            // snow slides off the crests of the ribs and gathers in the gullies between them
            float bare = steep * smoothstep(0.5, 0.78, a0);
            gl_FragColor.rgb *= mix(vec3(1.0), tone * (1.0 - 0.45 * bare * snow), k2);
          }
          float k = snow * (1.0 - smoothstep(200.0, 1100.0, dist));
          if (k > 0.0) {
            vec2 p = vSnowWorld.xz;
            float h0 = snowRipple(p);
            vec2 g = vec2(snowRipple(p + vec2(0.5, 0.0)) - h0, snowRipple(p + vec2(0.0, 0.5)) - h0) / 0.5;
            vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
            float tilt = clamp(dot(n, uSunDir) - uSunDir.y, -0.5, 0.5);
            vec3 tone = tilt > 0.0 ? mix(vec3(1.0), 0.6 + sunCol, tilt) : mix(vec3(1.0), uSnowShade, -tilt * 1.4);
            gl_FragColor.rgb *= mix(vec3(1.0), tone, k);
            // crystals: a few cells glint, each only from some viewpoints, so they twinkle as you drift
            vec2 cell = floor(p * 2.5);
            float seed = dsHash12(cell);
            vec3 v = normalize(cameraPosition - vSnowWorld);
            float facet = fract(seed * 173.0 + dot(v, vec3(41.0, 23.0, 37.0)));
            float glint = step(0.985, seed) * smoothstep(0.92, 1.0, facet) * (1.0 - smoothstep(60.0, 240.0, dist));
            gl_FragColor.rgb += sunCol * glint * 2.5 * k * uSnowRelief.z;
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-snow';
  return material;
}
