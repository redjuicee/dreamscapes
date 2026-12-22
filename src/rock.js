// Per-pixel bedding, cracks and turf for cliffs, on top of light already baked into vertex colours.
// Works on any material made with withAtmosphere(). `scale` sizes the detail: 1 suits a sea cliff a
// couple of hundred metres off, smaller numbers suit bigger rock further away. Every octave fades
// out before it would shimmer.
export function addRockDetail(material, { scale = 1, strength = 1 } = {}) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uRockScale = { value: scale };
    shader.uniforms.uRockStrength = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRock;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRock = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vRock;\nuniform float uRockScale;\nuniform float uRockStrength;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec3 q = vRock * uRockScale;
          vec3 g = cross(dFdx(q), dFdy(q));
          float steep = 1.0 - smoothstep(0.55, 0.85, abs(g.y) / max(length(g), 1e-9));
          float px = max(length(dFdx(q)), length(dFdy(q)));
          float fade = (1.0 - smoothstep(0.5, 2.5, px)) * uRockStrength;
          float warp = dsNoise3(q * 0.09) * 5.0;
          float beds = dsNoise(vec2(q.y * 1.15 + warp, dot(q.xz, vec2(0.02, 0.03))));
          float cracks = dsNoise3(q * vec3(0.55, 0.16, 0.55) + 9.0);
          float grain = dsNoise3(q * 1.7);
          float cliff = 0.5 + 0.75 * beds;
          cliff *= mix(0.42, 1.0, smoothstep(0.2, 0.42, cracks));
          cliff *= 0.75 + 0.5 * grain;
          float turf = 0.72 + 0.56 * dsNoise3(q * vec3(1.3, 0.4, 1.3));
          gl_FragColor.rgb *= mix(1.0, mix(turf, cliff * 1.25, steep), fade);
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-rock';
  return material;
}
