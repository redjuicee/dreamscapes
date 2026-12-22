import * as THREE from 'three';

// One atmosphere model drives the sky, the fog on every surface and the reflections on water,
// so distant hills always melt into exactly the colour of the sky behind them.

export const NOISE_GLSL = /* glsl */ `
// "Hash without Sine" by Dave Hoskins (MIT), https://www.shadertoy.com/view/4djSRW
float dsHash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float dsHash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 dsHash33(vec3 p3) { p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }

float dsNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(dsHash12(i), dsHash12(i + vec2(1.0, 0.0)), u.x),
             mix(dsHash12(i + vec2(0.0, 1.0)), dsHash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

float dsNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = dsHash13(i);
  float b = dsHash13(i + vec3(1.0, 0.0, 0.0));
  float c = dsHash13(i + vec3(0.0, 1.0, 0.0));
  float d = dsHash13(i + vec3(1.0, 1.0, 0.0));
  float e = dsHash13(i + vec3(0.0, 0.0, 1.0));
  float g = dsHash13(i + vec3(1.0, 0.0, 1.0));
  float h = dsHash13(i + vec3(0.0, 1.0, 1.0));
  float k = dsHash13(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}

float dsFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { v += a * dsNoise(p); p = m * p; a *= 0.5; }
  return v;
}

float dsFbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * dsNoise3(p); p = p * 2.03 + 1.7; a *= 0.5; }
  return v;
}
`;

export const ATMO_GLSL = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform float uSkyCurve;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uSunGlow;      // x halo strength, y halo tightness, z disc brightness, w disc size (cosine)
uniform float uHorizonGlow;
uniform float uFogDensity;
uniform float uFogFalloff;
uniform float uFogBase;
uniform vec4 uFogTint;      // rgb tint, a amount
uniform vec4 uFogNoise;     // x amount, y scale, zw drift
uniform float uTime;

vec3 atmoBase(vec3 rd) {
  float y = rd.y;
  // the horizon colour hugs the horizon and gives way to the zenith colour above (uSkyCurve = band width)
  vec3 col = mix(uZenith, uHorizon, exp(-max(y, 0.0) / max(uSkyCurve * 0.25, 1e-3)));
  col = mix(col, uGround, 1.0 - smoothstep(-0.25, 0.0, y));
  float sd = max(dot(rd, uSunDir), 0.0);
  col += uSunColor * uSunGlow.x * (0.1 * pow(sd, uSunGlow.y) + pow(sd, uSunGlow.y * 10.0));
  col += uSunColor * uHorizonGlow * pow(sd * 0.5 + 0.5, 5.0) * exp(-abs(y) * 6.0);
  return col;
}

// Exponential height fog, coloured by the sky in the direction you look.
vec3 atmoFog(vec3 col, vec3 viewPos) {
  float dist = length(viewPos);
  vec3 rd = normalize((vec4(viewPos, 0.0) * viewMatrix).xyz);
  float b = max(uFogFalloff, 1e-5);
  float ry = rd.y >= 0.0 ? max(rd.y, 1e-4) : min(rd.y, -1e-4);
  float camH = cameraPosition.y - uFogBase;
  float amt = uFogDensity * exp(-camH * b) * (1.0 - exp(min(-dist * ry * b, 60.0))) / (ry * b);
  amt = max(amt, 0.0);
  if (uFogNoise.x > 0.0) {
    vec2 wp = cameraPosition.xz + rd.xz * dist;
    float n = dsNoise(wp * uFogNoise.y + uFogNoise.zw * uTime) * 0.6
            + dsNoise(wp * uFogNoise.y * 2.9 - uFogNoise.zw * uTime * 1.7) * 0.4;
    amt *= mix(1.0, 0.25 + 1.5 * n, uFogNoise.x);
  }
  amt = 1.0 - exp(-amt);
  vec3 fd = normalize(vec3(rd.x, max(rd.y, 0.0) * 0.3 + 0.01, rd.z));
  vec3 fogCol = mix(atmoBase(fd), uFogTint.rgb, uFogTint.a);
  return mix(col, fogCol, amt);
}
`;

export const SKY_GLSL = /* glsl */ `
uniform float uCloudCover;
uniform float uCloudScale;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uCloudOpacity;
uniform float uCloudHeight;
uniform vec2 uWind;
uniform float uStars;
uniform float uMilkyWay;
uniform vec3 uMilkyAxis;
uniform float uAurora;
uniform vec3 uAuroraA;
uniform vec3 uAuroraB;
uniform float uAuroraDist;
uniform vec3 uMoonDir;
uniform vec3 uMoonShadow;
uniform vec3 uMoonColor;
uniform float uMoonSize;

vec3 starLayer(vec3 rd, float scale, float threshold, float size) {
  vec3 p = rd * scale;
  vec3 id = floor(p);
  float h = dsHash13(id);
  if (h < threshold) return vec3(0.0);
  vec3 o = dsHash33(id + 19.19) * 0.7 + 0.15;
  vec3 d = fract(p) - o;
  float b = (h - threshold) / (1.0 - threshold);
  float r = size * (0.6 + b);
  float s = exp(-dot(d, d) / (r * r));
  float tw = 0.7 + 0.3 * sin(uTime * (1.3 + h * 5.0) + h * 91.0);
  vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.84, 0.66), dsHash13(id + 7.7));
  return tint * s * tw * (0.5 + 7.0 * b * b);
}

vec3 skyStars(vec3 rd) {
  float across = dot(rd, uMilkyAxis);
  float band = exp(-across * across * 12.0);
  vec3 col = starLayer(rd, 150.0, 0.962, 0.11) * 1.5;
  col += starLayer(rd, 340.0, 0.94 - band * 0.1, 0.13) * 0.55;
  if (uMilkyWay > 0.0) {
    float n = dsFbm3(rd * 5.0);
    float lanes = smoothstep(0.36, 0.62, dsFbm3(rd * 9.0 + 4.0));
    vec3 glow = mix(vec3(0.2, 0.22, 0.45), vec3(0.8, 0.64, 0.52), smoothstep(0.42, 0.78, n));
    col += glow * band * (0.12 + n * n * 1.3) * (0.3 + 0.7 * lanes) * uMilkyWay * 0.3;
  }
  return col;
}

// Aurora: stacked horizontal slices of two wavy curtains; vertical rays come from sampling
// the same noise at the same ground position on every slice.
vec3 skyAurora(vec3 rd) {
  if (rd.y < 0.02) return vec3(0.0);
  vec3 acc = vec3(0.0);
  float jitter = dsHash12(gl_FragCoord.xy);
  float t = uTime * 0.05;
  for (int i = 0; i < 28; i++) {
    float fi = (float(i) + jitter) / 28.0;
    float h = 1.0 + fi * 1.5;
    vec2 p = rd.xz * (h / rd.y);
    float w1 = sin(p.x * 0.45 + t * 1.7) * 0.6 + (dsNoise(vec2(p.x * 0.35 + t, 1.7)) - 0.5) * 2.4;
    float w2 = sin(p.x * 0.3 - t * 1.3 + 2.0) * 0.8 + (dsNoise(vec2(p.x * 0.25 - t * 0.7, 5.3)) - 0.5) * 2.8;
    float d1 = -p.y - uAuroraDist - w1;
    float d2 = -p.y - uAuroraDist * 1.7 - w2;
    float curtain = exp(-d1 * d1 * 9.0) + 0.6 * exp(-d2 * d2 * 6.0);
    float rays = 0.2 + 0.8 * pow(dsNoise(vec2(p.x * 6.0 + t * 4.0, 0.5)), 2.0);
    float fade = smoothstep(0.0, 0.1, fi) * pow(1.0 - fi, 1.4);
    vec3 c = mix(uAuroraA, uAuroraB, smoothstep(0.25, 0.95, fi));
    acc += c * curtain * rays * fade;
  }
  return acc / 28.0 * uAurora * 6.0 * smoothstep(0.02, 0.15, rd.y);
}

vec3 skyMoon(vec3 rd) {
  if (uMoonColor.r + uMoonColor.g + uMoonColor.b <= 0.0) return vec3(0.0);
  float md = dot(rd, uMoonDir);
  float disc = smoothstep(uMoonSize, uMoonSize + 0.00003, md);
  float shadow = smoothstep(uMoonSize, uMoonSize + 0.00003, dot(rd, uMoonShadow));
  float halo = pow(max(md, 0.0), 3000.0) * 0.05 + pow(max(md, 0.0), 80.0) * 0.012;
  return uMoonColor * (disc * (1.0 - shadow) + halo);
}

// fine = 1 frays the edges and roughens the lit faces; reflections pass 0 and do without, since
// ripples would blur it away.
vec3 skyCloudsAt(vec3 rd, vec3 col, float fine) {
  if (uCloudCover <= 0.0 || rd.y <= 0.0) return col;
  vec2 uv = rd.xz / (rd.y + uCloudHeight) * uCloudScale + uWind * uTime;
  float n = dsFbm(uv);
  float lo = 1.0 - uCloudCover;
  float c = smoothstep(lo, lo + 0.28, n);
  if (c <= 0.001) return col;
  float wisp = 0.0;
  if (fine > 0.0) {
    // how much cloud one pixel covers (about 1/900 of a radian wide): octaves finer than that fade out
    float px = uCloudScale * (1.0 + uCloudHeight) * 0.0011 / ((rd.y + uCloudHeight) * (rd.y + uCloudHeight));
    vec2 q = uv + 0.05 * vec2(dsNoise(uv * 9.0), dsNoise(uv * 9.0 + 31.0));
    float f = 24.0;
    float a = 0.52;
    for (int i = 0; i < 3; i++) {
      wisp += a * (dsNoise(q * f + float(i) * 13.7) - 0.5) * (1.0 - smoothstep(0.25, 0.6, px * f));
      q = mat2(0.8, 0.6, -0.6, 0.8) * q;
      f *= 2.1;
      a *= 0.62;
    }
    // thin cloud is torn into shreds, thick cloud is left whole
    c = smoothstep(lo, lo + 0.26, n + wisp * 0.2 * (1.0 - c * 0.75));
    if (c <= 0.001) return col;
  }
  vec2 toSun = normalize(uSunDir.xz + vec2(1e-4));
  float n2 = dsFbm(uv + toSun * 0.06);
  float lit = clamp(0.5 + (n - n2) * 5.0 + wisp * 0.55, 0.0, 1.0);
  float sd = max(dot(rd, uSunDir), 0.0);
  vec3 cc = mix(uCloudShade, uCloudLit, lit);
  cc += uSunColor * (pow(sd, 10.0) * 0.8 + pow(sd, 60.0) * 2.0) * (1.0 - c * 0.7);
  cc = mix(atmoBase(rd), cc, 0.45 + 0.55 * smoothstep(0.0, 0.35, rd.y));
  return mix(col, cc, c * uCloudOpacity * smoothstep(0.0, 0.12, rd.y));
}

vec3 skyClouds(vec3 rd, vec3 col) { return skyCloudsAt(rd, col, 1.0); }

vec3 atmoSky(vec3 rd, float discs) {
  vec3 col = atmoBase(rd);
  if (uStars > 0.0) col += skyStars(rd) * uStars * smoothstep(-0.01, 0.06, rd.y);
  if (uAurora > 0.0) col += skyAurora(rd);
  if (discs > 0.0) {
    float sd = dot(rd, uSunDir);
    col += uSunColor * uSunGlow.z * smoothstep(uSunGlow.w, uSunGlow.w + 0.00004, sd);
    col += skyMoon(rd);
  }
  return skyCloudsAt(rd, col, discs);
}
`;

const c = (v) => {
  if (v instanceof THREE.Color) return v.clone();
  if (Array.isArray(v)) return new THREE.Color(v[0]).multiplyScalar(v[1] ?? 1);
  return new THREE.Color(v);
};

export function createAtmosphere() {
  const uniforms = {
    uZenith: { value: new THREE.Color(0.1, 0.2, 0.5) },
    uHorizon: { value: new THREE.Color(0.8, 0.7, 0.6) },
    uGround: { value: new THREE.Color(0.1, 0.1, 0.1) },
    uSkyCurve: { value: 0.5 },
    uSunDir: { value: new THREE.Vector3(0, 0.1, -1).normalize() },
    uSunColor: { value: new THREE.Color(1, 0.9, 0.7) },
    uSunGlow: { value: new THREE.Vector4(1, 8, 40, Math.cos(0.012)) },
    uHorizonGlow: { value: 0.5 },
    uFogDensity: { value: 0.001 },
    uFogFalloff: { value: 0.01 },
    uFogBase: { value: 0 },
    uFogTint: { value: new THREE.Vector4(1, 1, 1, 0) },
    uFogNoise: { value: new THREE.Vector4(0, 0.01, 0, 0) },
    uTime: { value: 0 },
    uCloudCover: { value: 0 },
    uCloudScale: { value: 1 },
    uCloudLit: { value: new THREE.Color(1, 1, 1) },
    uCloudShade: { value: new THREE.Color(0.4, 0.4, 0.5) },
    uCloudOpacity: { value: 1 },
    uCloudHeight: { value: 0.25 },
    uWind: { value: new THREE.Vector2(0.004, 0.0015) },
    uStars: { value: 0 },
    uMilkyWay: { value: 0 },
    uMilkyAxis: { value: new THREE.Vector3(0.35, 0.45, 0.82).normalize() },
    uAurora: { value: 0 },
    uAuroraA: { value: new THREE.Color(0.1, 1, 0.5) },
    uAuroraB: { value: new THREE.Color(0.6, 0.2, 1) },
    uAuroraDist: { value: 2.4 },
    uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
    uMoonShadow: { value: new THREE.Vector3(0, -1, 0) },
    uMoonColor: { value: new THREE.Color(0, 0, 0) },
    uMoonSize: { value: Math.cos(0.02) },
  };

  function set(p) {
    const u = uniforms;
    if (p.zenith) u.uZenith.value = c(p.zenith);
    if (p.horizon) u.uHorizon.value = c(p.horizon);
    if (p.ground) u.uGround.value = c(p.ground);
    if (p.skyCurve !== undefined) u.uSkyCurve.value = p.skyCurve;
    if (p.sunDir) u.uSunDir.value.copy(p.sunDir).normalize();
    if (p.sunColor) u.uSunColor.value = c(p.sunColor);
    if (p.glow) {
      const [halo, tight, disc, sizeDeg] = p.glow;
      u.uSunGlow.value.set(halo, tight, disc, Math.cos((sizeDeg * Math.PI) / 180));
    }
    if (p.horizonGlow !== undefined) u.uHorizonGlow.value = p.horizonGlow;
    if (p.fog) {
      const f = p.fog;
      if (f.density !== undefined) u.uFogDensity.value = f.density;
      if (f.falloff !== undefined) u.uFogFalloff.value = f.falloff;
      if (f.base !== undefined) u.uFogBase.value = f.base;
      if (f.tint) {
        const t = c(f.tint[0]);
        u.uFogTint.value.set(t.r, t.g, t.b, f.tint[1]);
      }
      if (f.noise) u.uFogNoise.value.set(...f.noise);
    }
    if (p.clouds) {
      const k = p.clouds;
      if (k.cover !== undefined) u.uCloudCover.value = k.cover;
      if (k.scale !== undefined) u.uCloudScale.value = k.scale;
      if (k.lit) u.uCloudLit.value = c(k.lit);
      if (k.shade) u.uCloudShade.value = c(k.shade);
      if (k.opacity !== undefined) u.uCloudOpacity.value = k.opacity;
      if (k.height !== undefined) u.uCloudHeight.value = k.height;
      if (k.wind) u.uWind.value.set(...k.wind);
    }
    if (p.stars !== undefined) u.uStars.value = p.stars;
    if (p.milkyWay !== undefined) u.uMilkyWay.value = p.milkyWay;
    if (p.milkyAxis) u.uMilkyAxis.value.copy(p.milkyAxis).normalize();
    if (p.aurora) {
      const a = p.aurora;
      if (a.strength !== undefined) u.uAurora.value = a.strength;
      if (a.low) u.uAuroraA.value = c(a.low);
      if (a.high) u.uAuroraB.value = c(a.high);
      if (a.distance !== undefined) u.uAuroraDist.value = a.distance;
    }
    if (p.moon) {
      const m = p.moon;
      const dir = m.dir.clone().normalize();
      u.uMoonDir.value.copy(dir);
      u.uMoonColor.value = c(m.color);
      const radius = ((m.sizeDeg ?? 1) * Math.PI) / 180;
      u.uMoonSize.value = Math.cos(radius);
      // Crescent: a second disc, nudged away from the sun, darkens part of the moon.
      if (m.phase && p.sunDir) {
        const toSun = p.sunDir.clone().sub(dir.clone().multiplyScalar(p.sunDir.dot(dir))).normalize();
        u.uMoonShadow.value.copy(dir).addScaledVector(toSun, -radius * m.phase).normalize();
      } else {
        u.uMoonShadow.value.copy(dir).negate();
      }
    }
  }

  return { uniforms, set };
}

// The line that hazes a surface. Scenes that add their own shading swap it out, so they import it
// from here: a copy of the text would quietly stop matching when this one changes.
export const FOG_LINE = 'gl_FragColor.rgb = atmoFog(max(gl_FragColor.rgb, 0.0), vAtmoView);';

// Patch a built-in material so its fog uses the shared atmosphere.
export function withAtmosphere(material, atmo) {
  material.fog = true;
  material.onBeforeCompile = (shader) => {
    for (const key in atmo.uniforms) shader.uniforms[key] = atmo.uniforms[key];
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vAtmoView;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvAtmoView = mvPosition.xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <fog_pars_fragment>', 'varying vec3 vAtmoView;\n' + NOISE_GLSL + ATMO_GLSL)
      .replace('#include <fog_fragment>', FOG_LINE);
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere';
  return material;
}

export function createSky(atmo) {
  const material = new THREE.ShaderMaterial({
    name: 'Sky',
    uniforms: atmo.uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      /* glsl */ `
      varying vec3 vDir;
      void main() {
        gl_FragColor = vec4(atmoSky(normalize(vDir), 1.0), 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  // Follow whichever camera is rendering (the main one, or a water reflection).
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.5);
    mesh.updateMatrixWorld();
  };
  return mesh;
}
