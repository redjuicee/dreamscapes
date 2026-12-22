import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const QUAD_VS = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

// The grade runs on the display (sRGB) image, so keep its colours in display values.
function setColor(target, value, fallback) {
  if (value === undefined || value === null) target.set(fallback);
  else if (Array.isArray(value)) target.setRGB(value[0], value[1], value[2], THREE.SRGBColorSpace);
  else target.set(value);
  target.convertLinearToSRGB();
}

// A shader that divides by zero or normalises a zero vector writes NaN on a real GPU (software
// renderers often hide it). One such pixel is invisible, but bloom and the light shafts blur it over
// the whole frame, so both read the picture through this: anything that isn't a sane number is black.
export const CLEAN_GLSL = /* glsl */ `
  vec3 cleanTexel(vec3 c) {
    // compare bits: drivers are allowed to optimise isnan() and isinf() away
    bool bad = any(greaterThanEqual(floatBitsToUint(c) & uvec3(0x7fffffffu), uvec3(0x7f800000u)));
    return bad ? vec3(0.0) : clamp(c, 0.0, 200.0); // the brightest sun disc is about 70
  }`;

const HASH = /* glsl */ `
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`;

// Light shafts: blur the bright parts of the image outwards from the sun at half resolution,
// then add them back on top. Trees and hills in front of the sun cut the shafts into rays.
export class GodRaysPass extends Pass {
  constructor() {
    super();
    this.sun = new THREE.Vector2(0.5, 0.5);
    this.strength = 0.6;
    this.visibility = 1;
    this.tint = new THREE.Color(1, 0.9, 0.75);
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.blurQuad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          uSun: { value: this.sun },
          uThreshold: { value: 1.0 },
          uLength: { value: 0.85 },
          uDecay: { value: 0.965 },
        },
        vertexShader: QUAD_VS,
        fragmentShader:
          HASH +
          CLEAN_GLSL +
          /* glsl */ `
          uniform sampler2D tDiffuse;
          uniform vec2 uSun;
          uniform float uThreshold;
          uniform float uLength;
          uniform float uDecay;
          varying vec2 vUv;
          void main() {
            const int N = 56;
            vec2 delta = (vUv - uSun) * uLength / float(N);
            vec2 uv = vUv - delta * hash12(gl_FragCoord.xy);
            vec3 acc = vec3(0.0);
            float w = 1.0;
            float tw = 0.0;
            for (int i = 0; i < N; i++) {
              vec3 c = cleanTexel(texture2D(tDiffuse, uv).rgb);
              float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
              acc += c * smoothstep(uThreshold, uThreshold * 3.0, l) * w;
              tw += w;
              w *= uDecay;
              uv -= delta;
            }
            gl_FragColor = vec4(acc / tw, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.compQuad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          tRays: { value: null },
          uStrength: { value: 0 },
          uTint: { value: this.tint },
        },
        vertexShader: QUAD_VS,
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse;
          uniform sampler2D tRays;
          uniform float uStrength;
          uniform vec3 uTint;
          varying vec2 vUv;
          void main() {
            vec3 base = texture2D(tDiffuse, vUv).rgb;
            vec3 rays = texture2D(tRays, vUv).rgb;
            gl_FragColor = vec4(base + rays * uTint * uStrength, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }

  get threshold() {
    return this.blurQuad.material.uniforms.uThreshold.value;
  }
  set threshold(v) {
    this.blurQuad.material.uniforms.uThreshold.value = v;
  }

  setSize(width, height) {
    this.rt.setSize(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
  }

  render(renderer, writeBuffer, readBuffer) {
    this.blurQuad.material.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.rt);
    this.blurQuad.render(renderer);

    const u = this.compQuad.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tRays.value = this.rt.texture;
    u.uStrength.value = this.strength * this.visibility;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.compQuad.render(renderer);
  }

  dispose() {
    this.rt.dispose();
    this.blurQuad.dispose();
    this.compQuad.dispose();
  }
}

// Make three's bloom ignore broken pixels (see CLEAN_GLSL).
export function guardBloom(bloom) {
  const m = bloom.materialHighPassFilter;
  m.fragmentShader = CLEAN_GLSL + m.fragmentShader.replace('vec4 texel = texture2D( tDiffuse, vUv );', '$&\n\t\t\ttexel.rgb = cleanTexel( texel.rgb );');
  m.needsUpdate = true;
  return bloom;
}

// Last touch after tone mapping: a gentle colour grade, a soft vignette and fine film grain
// (which also hides banding). The grade works on the display image: contrast pivots on mid grey,
// saturation keeps luminance, lift tints the shadows and gain tints the highlights.
export class FinishPass extends Pass {
  constructor() {
    super();
    this.quad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          uTime: { value: 0 },
          uVignette: { value: 0.35 },
          uGrain: { value: 0.012 },
          uContrast: { value: 1 },
          uSaturation: { value: 1 },
          uLift: { value: new THREE.Color(0, 0, 0) },
          uGain: { value: new THREE.Color(1, 1, 1) },
          uRes: { value: new THREE.Vector2(1, 1) },
        },
        vertexShader: QUAD_VS,
        fragmentShader:
          HASH +
          CLEAN_GLSL +
          /* glsl */ `
          uniform sampler2D tDiffuse;
          uniform float uTime;
          uniform float uVignette;
          uniform float uGrain;
          uniform float uContrast;
          uniform float uSaturation;
          uniform vec3 uLift;
          uniform vec3 uGain;
          uniform vec2 uRes;
          varying vec2 vUv;
          void main() {
            vec3 c = cleanTexel(texture2D(tDiffuse, vUv).rgb);
            c = c * uGain + uLift * (1.0 - c);
            c = clamp((c - 0.5) * uContrast + 0.5, 0.0, 1.0);
            float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
            c = max(mix(vec3(luma), c, uSaturation), 0.0);
            vec2 q = vUv - 0.5;
            q.x *= uRes.x / uRes.y;
            // the darkening spares the very brightest parts: a sun near the edge must not turn grey
            float hot = smoothstep(0.8, 1.0, dot(c, vec3(0.2126, 0.7152, 0.0722)));
            c *= 1.0 - uVignette * smoothstep(0.3, 1.15, length(q)) * (1.0 - 0.85 * hot);
            vec2 g = gl_FragCoord.xy + fract(uTime * 7.31) * 173.0;
            float n = hash12(g) + hash12(g + 41.7) - 1.0;
            c += n * uGrain;
            gl_FragColor = vec4(c, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }

  set vignette(v) {
    this.quad.material.uniforms.uVignette.value = v;
  }

  // grade = { contrast, saturation, lift, gain }; lift and gain take any THREE.Color input
  // ('#1a1030', 0x..., [r, g, b] in 0..1). Missing fields fall back to no change.
  set grade(g = {}) {
    const u = this.quad.material.uniforms;
    u.uContrast.value = g.contrast ?? 1;
    u.uSaturation.value = g.saturation ?? 1;
    setColor(u.uLift.value, g.lift, 0x000000);
    setColor(u.uGain.value, g.gain, 0xffffff);
  }

  setSize(width, height) {
    this.quad.material.uniforms.uRes.value.set(width, height);
  }

  render(renderer, writeBuffer, readBuffer, deltaTime) {
    const u = this.quad.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.uTime.value += deltaTime || 0.016;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.quad.dispose();
  }
}
