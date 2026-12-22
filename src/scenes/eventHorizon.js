import * as THREE from 'three';
import { NOISE_GLSL } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { DEG } from '../util.js';

// A black hole wrapped in a disc of glowing gas. Every pixel follows its own ray of light and
// bends it with the hole's gravity, step by step, so the far side of the disc folds up over the
// top and under the bottom, a thin ring of light circles the shadow, and the stars behind are
// smeared into arcs. A small planet drifts in front, lit only by the glow of the disc.
// Lengths in the shader are in Schwarzschild radii: the hole itself has radius 1.

const PALETTES = [
  {
    // molten gold
    hot: '#fff2dc', mid: '#ff9a3c', cool: '#a8260c', shift: '#cfe0ff', nebA: '#2a4a8c', nebB: '#6a2c4c', star: '#ffd9a8',
    swatch: ['#ff9a3c', '#07060c'], grade: { contrast: 1.08, saturation: 1.05, lift: '#04050c' },
  },
  {
    // young and very hot: electric blue with a violet edge
    hot: '#f4f8ff', mid: '#5c9cff', cool: '#5a2ab4', shift: '#e4fbff', nebA: '#5a2a6c', nebB: '#1c5a74', star: '#c4dcff',
    swatch: ['#5c9cff', '#05060f'], grade: { contrast: 1.08, saturation: 1.05, lift: '#05040c' },
  },
  {
    // rose and ember
    hot: '#fff0ea', mid: '#ff5f7c', cool: '#7a1664', shift: '#ffe0f4', nebA: '#1c4a7c', nebB: '#7a4a24', star: '#ffc4c8',
    swatch: ['#ff5f7c', '#0a0610'], grade: { contrast: 1.08, saturation: 1.06, lift: '#06040c' },
  },
  {
    // pale jade
    hot: '#f6fff0', mid: '#4cd8a4', cool: '#145a78', shift: '#eaffff', nebA: '#6a3a24', nebB: '#2a3a8c', star: '#ccffe8',
    swatch: ['#4cd8a4', '#040a0c'], grade: { contrast: 1.08, saturation: 1.04, lift: '#030709' },
  },
];

const SCALE = 10; // world units per Schwarzschild radius

const FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform mat3 uTilt;      // world -> disc frame (the disc lies in the plane y = 0 there)
  uniform float uInner;
  uniform float uOuter;
  uniform float uSeed;
  uniform float uSpin;
  uniform vec3 uHot;
  uniform vec3 uMid;
  uniform vec3 uCool;
  uniform vec3 uShift;
  uniform vec3 uNebA;
  uniform vec3 uNebB;
  uniform vec4 uPlanet;    // centre and radius, in the disc frame
  uniform vec3 uPlanetA;
  uniform vec3 uPlanetB;
  uniform float uPix;      // size of one pixel in radians
  varying vec3 vDir;

  const float FAR = 30.0;  // past this the bending no longer shows

  vec3 starLayer(vec3 rd, float scale, float threshold, float gain) {
    vec3 p = rd * scale;
    vec3 id = floor(p);
    float h = dsHash13(id);
    if (h < threshold) return vec3(0.0);
    vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
    float b = (h - threshold) / (1.0 - threshold);
    float r = uPix * (0.55 + 0.5 * b * b);
    vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.82, 0.62), dsHash13(id + 7.7));
    return tint * exp(-dot(d, d) / (r * r)) * gain * (0.1 + 5.0 * b * b * b * b);
  }

  vec3 background(vec3 rd) {
        // a faint galaxy band and two soft clouds of colour
    float lat = dot(rd, normalize(vec3(0.34, 0.86, -0.38)));
    float band = exp(-lat * lat * 9.0);
    vec3 col = starLayer(rd, 60.0, 0.972, 1.0) + starLayer(rd, 150.0, 0.985 - 0.01 * band, 0.5) + starLayer(rd, 330.0, 0.985 - 0.05 * band, 0.2);
    vec3 q = rd * 2.4 + uSeed;
    float w = dsNoise3(q * 1.3 + 5.0);
    float n = dsFbm3(q + w * 1.4);
    float f = dsFbm3(q * 3.1 - w * 1.2 + 8.0);
    float dust = smoothstep(0.42, 0.68, dsFbm3(q * 2.2 + 21.0 + w));
    vec3 c = mix(uNebB, uNebA, smoothstep(0.34, 0.62, n));
    col *= 1.0 - 0.75 * dust * band;
    col += c * (0.1 + band * 0.6) * smoothstep(0.25, 0.8, n) * (0.2 + 2.4 * f * f) * (1.0 - 0.85 * dust) * 1.7;
    return col;
  }

  // Swirling gas: noise stretched along the orbit. Inner gas laps outer gas, so the pattern would
  // wind itself up for ever; two copies that restart in turn, cross-faded, keep it fresh.
  float swirl(vec2 p, float r, float turn) {
    float c = cos(turn);
    float s = sin(turn);
    vec2 a = mat2(c, s, -s, c) * p / r;
    float n = dsNoise3(vec3(a * 1.7, r * 1.15 + uSeed)) * 0.42;
    n += dsNoise3(vec3(a * 3.6 + 9.0, r * 3.1 - uSeed)) * 0.3;
    n += dsNoise3(vec3(a * 7.0 - 4.0, r * 8.5)) * 0.18;
    n += dsNoise3(vec3(a * 13.0, r * 21.0 + 3.0)) * 0.1;
    return n;
  }

  // Light and opacity of the disc where a ray moving along v crosses it at p.
  vec4 disc(vec3 p, vec3 v) {
    float r = length(p.xz);
    if (r < uInner * 0.93 || r > uOuter) return vec4(0.0);
    float omega = uSpin * pow(uInner / r, 1.5);
    const float LAP = 46.0;
    float f1 = fract(uTime / LAP);
    float f2 = fract(uTime / LAP + 0.5);
    float base = -log(r) * 2.6; // the arms trail behind the spin
    float n = mix(swirl(p.xz, r, base + omega * (f1 - 0.5) * LAP), swirl(p.xz, r, base + omega * (f2 - 0.5) * LAP + 2.1), abs(f1 * 2.0 - 1.0));
    float k = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
    float gaps = smoothstep(0.2, 0.75, n + 0.2 * (1.0 - k));
    float edgeIn = smoothstep(uInner * 0.93, uInner * 1.08, r);
    float edgeOut = 1.0 - smoothstep(0.45, 1.0, k + (0.5 - n) * 0.5);
    float dens = edgeIn * edgeOut * mix(0.75, gaps, smoothstep(0.0, 0.3, k));
    // hotter towards the middle
    float heat = pow(uInner / r, 1.7) * (0.55 + 0.9 * n);
    vec3 col = mix(uCool, uMid, smoothstep(0.06, 0.38, heat));
    col = mix(col, uHot, smoothstep(0.55, 1.3, heat) * 0.85);
    float power = 0.2 + 1.5 * heat * heat * heat + 1.25 * heat;
    // the side turning towards us is brighter and bluer, the other side dimmer and redder
    float beta = sqrt(0.5 / max(r - 1.0, 0.6)) * 0.62;
    vec3 along = vec3(p.z, 0.0, -p.x) / r;
    float dop = sqrt(1.0 - beta * beta) / (1.0 + beta * dot(along, v));
    float g = dop * sqrt(max(1.0 - 1.0 / r, 0.02));
    col = mix(col, uShift, clamp((dop - 1.0) * 0.75, 0.0, 0.5));
    col = mix(col, uCool * 0.8 + col * 0.35, clamp((1.0 - dop) * 0.9, 0.0, 0.45));
    float lum = power * g * g * g * (0.35 + 1.3 * n * n * 2.0);
    float a = clamp(dens * (1.15 - 0.45 * k), 0.0, 1.0);
    return vec4(col * lum * dens, a * 0.94);
  }

  void main() {
    vec3 rd = normalize(uTilt * normalize(vDir));
    vec3 ro = uTilt * cameraPosition / ${SCALE.toFixed(1)};

    // --- the planet in the foreground: a plain sphere in front of all the bending
    vec3 oc = ro - uPlanet.xyz;
    float b = dot(oc, rd);
    float d2 = dot(oc, oc) - b * b;           // squared distance of the ray from its centre
    float R = uPlanet.w;
    float cover = 0.0;
    vec3 planet = vec3(0.0);
    vec3 toHole = normalize(-uPlanet.xyz);
    if (b < 0.0) {
      float miss = sqrt(max(d2, 0.0));
      float px = uPix * -b;
      cover = 1.0 - smoothstep(R - px, R + px, miss);
      if (cover > 0.0) {
        float th = sqrt(max(R * R - d2, 0.0));
        vec3 n = (oc + rd * (-b - th)) / R;
        float lit = max(dot(n, toHole) + 0.06, 0.0);
        float lat = n.y * 5.0 + dsFbm3(n * 2.6 + uSeed) * 2.4;
        float bands = dsNoise(vec2(lat, 3.0)) * 0.6 + dsFbm3(n * vec3(3.0, 11.0, 3.0) + uSeed) * 0.5;
        vec3 alb = mix(uPlanetA, uPlanetB, smoothstep(0.25, 0.75, bands));
        float rim = pow(clamp(1.0 - dot(n, -rd), 0.0, 1.0), 3.0);
        planet = alb * uMid * lit * 0.9 + mix(uMid, uHot, 0.4) * rim * smoothstep(-0.35, 0.5, dot(n, toHole)) * 0.9;
        planet += alb * uNebA * 0.02;
      }
      // a breath of air glowing around its lit edge
      float air = exp(-max(miss - R, 0.0) / (R * 0.035));
      vec3 side = oc - rd * b;
      float sl = length(side);
      float towards = sl > 1e-4 ? dot(side / sl, toHole) : 0.0;
      planet += mix(uMid, uHot, 0.3) * air * smoothstep(-0.1, 0.9, towards) * 0.28 * (1.0 - cover);
    }

    vec3 col = vec3(0.0);
    if (cover < 0.999) {
      vec3 p = ro;
      vec3 v = rd;
      vec3 hv = cross(p, v);
      float h2 = dot(hv, hv);
      float through = 1.0;  // how much light from further along still gets past the gas
      float near = 1e3;     // closest approach
      bool caught = false;
      int laps = 0;         // how often the ray has gone through the plane of the disc
      for (int i = 0; i < 120; i++) {
        float r = length(p);
        near = min(near, r);
        if (r < 1.02) { caught = true; break; }
        if (r > FAR && dot(p, v) > 0.0) break;
        float dt = r > FAR ? max(-dot(p, v) * 0.5, 1.0) : clamp(0.15 * (r - 0.55), 0.045, 2.8);
        // velocity Verlet with the light-bending pull -3/2 h^2 / r^4
        vec3 a0 = p * (-1.5 * h2 / (r * r * r * r * r));
        vec3 pn = p + v * dt + a0 * (0.5 * dt * dt);
        float rn = max(length(pn), 0.5);
        vec3 a1 = pn * (-1.5 * h2 / (rn * rn * rn * rn * rn));
        vec3 vn = v + (a0 + a1) * (0.5 * dt);
        if (p.y * pn.y <= 0.0 && p.y != pn.y) {
          // later laps crowd into a ring thinner than a pixel, which would only flicker: it is drawn below
          laps++;
          if (laps > 2) { p = pn; v = vn; continue; }
          float s = p.y / (p.y - pn.y);
          vec4 gas = disc(mix(p, pn, s), normalize(mix(v, vn, s)));
          col += gas.rgb * through;
          through *= 1.0 - gas.a;
          if (through < 0.02) break;
        }
        p = pn;
        v = vn;
      }
      if (!caught && through >= 0.02) col += background(normalize(v)) * through;
      // light that just grazes the hole piles up in a thin ring, drawn from how far off centre the
      // ray set out so that it is always a clean line at least a pixel wide
      float ringW = max(uPix * length(ro) * 1.1, 0.012);
      float ringD = (sqrt(h2) - 2.598) / ringW;
      col += mix(uMid, uHot, 0.6) * (exp(-ringD * ringD) * 1.1 + (ringD > 0.0 ? 0.16 * exp(-ringD * 0.3) : 0.0)) * through;
      // hot, thin gas above and below the disc
      // (none of it stands between us and the shadow, which stays black)
      col += uMid * exp(-max(near - 1.3, 0.0) * 0.55) * (caught ? 0.003 : 0.022);
    }
    col = mix(col, vec3(0.0), cover) + planet;
    gl_FragColor = vec4(min(col, vec3(24.0)), 1.0);
  }`;

export default {
  id: 'event-horizon',
  title: 'Event Horizon',
  subtitle: 'A black hole bending the light of its own burning disc',
  swatch: ['#ff9a3c', '#07060c'],
  seed: 3,

  build({ scene, atmo, rng, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign();
    const roll = side * rng.range(8, 24) * DEG;
    const dist = rng.range(20.5, 24);
    const elev = rng.range(6, 11);
    const start = rng.range(0, 360);
    const inner = rng.range(2.7, 3.1);

    atmo.set({
      zenith: '#000001', horizon: '#000002', ground: '#000001',
      sunDir: new THREE.Vector3(0, 0, -1), sunColor: [P.star, 1], glow: [0, 90, 0, 0.3], horizonGlow: 0,
      fog: { density: 0 }, clouds: { cover: 0 }, stars: 0,
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;

    // The camera circles in the plane y = const while the disc is tipped towards one side, so it
    // cuts the picture on a diagonal. The tilt turns with the camera to keep that framing.
    const tilt = new THREE.Matrix3();
    const planet = new THREE.Vector4();
    const uniforms = {
      uTime: atmo.uniforms.uTime,
      uTilt: { value: tilt },
      uInner: { value: inner },
      uOuter: { value: rng.range(10.5, 13) },
      uSeed: { value: rng.range(0, 60) },
      uSpin: { value: 0.32 * rng.sign() },
      uHot: { value: new THREE.Color(P.hot) },
      uMid: { value: new THREE.Color(P.mid) },
      uCool: { value: new THREE.Color(P.cool) },
      uShift: { value: new THREE.Color(P.shift) },
      uNebA: { value: new THREE.Color(P.nebA) },
      uNebB: { value: new THREE.Color(P.nebB) },
      uPlanet: { value: planet },
      uPlanetA: { value: new THREE.Color(rng.pick(['#8a7a6c', '#6c7c8c', '#8c6c60'])) },
      uPlanetB: { value: new THREE.Color(rng.pick(['#3c3a44', '#4a3a34', '#34424a'])) },
      uPix: { value: 0.001 },
    };
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.ShaderMaterial({
        name: 'BlackHole',
        uniforms,
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: NOISE_GLSL + FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    sky.frustumCulled = false;
    sky.renderOrder = -999;
    sky.onBeforeRender = (renderer, s, camera) => {
      sky.position.setFromMatrixPosition(camera.matrixWorld);
      sky.scale.setScalar(camera.far * 0.45);
      sky.updateMatrixWorld();
    };
    scene.add(sky);

    // Motes of dust in front of us, catching the light.
    const dust = createParticles({ rng, count: 420, box: [60, 36, 90], color: [P.mid, 0.8], size: 0.07, velocity: [0.12, 0.03, 0], sway: 0.5, twinkle: 0.4, opacity: 0.5 });
    scene.add(dust.object);
    addUpdater(dust.update);

    const az = (t) => (start + t * 0.16) * DEG;
    const m4 = new THREE.Matrix4();
    const axis = new THREE.Vector3();
    const planetAt = new THREE.Vector3();
    const planetSide = -side;
    const planetK = [rng.range(5.6, 6.8), rng.range(-3.6, -2.4), rng.range(0.85, 1.25)];
    addUpdater((t, camera, height) => {
      uniforms.uPix.value = (camera.fov * DEG) / height;
      const a = az(t);
      axis.set(Math.sin(a), 0, Math.cos(a)); // from the hole towards the camera
      m4.makeRotationAxis(axis, roll);
      tilt.setFromMatrix4(m4);
      // the planet keeps its place in the picture but slides slowly past the disc behind it
      const drift = Math.sin(t * 0.013) * 1.2;
      const out = dist - 13;
      planetAt.set(
        axis.x * out + Math.cos(a) * planetSide * (planetK[0] + drift),
        Math.sin(elev * DEG) * out + planetK[1] + Math.sin(t * 0.009) * 0.3,
        axis.z * out - Math.sin(a) * planetSide * (planetK[0] + drift),
      );
      planetAt.applyMatrix4(m4);
      planet.set(planetAt.x, planetAt.y, planetAt.z, planetK[2]);
    });

    return {
      post: { exposure: 0.95, bloom: [0.24, 0.5, 1.0], vignette: 0.38, grade: P.grade },
      cameraAt(t, p, target) {
        const a = az(t);
        const e = (elev + Math.sin(t * 0.017) * 2.2) * DEG;
        const d = (dist + Math.sin(t * 0.011) * 1.6) * SCALE;
        p.set(Math.sin(a) * Math.cos(e) * d, Math.sin(e) * d, Math.cos(a) * Math.cos(e) * d);
        // sit the hole a little off centre
        const off = side * 1.6 * SCALE;
        target.set(Math.cos(a) * -off, -0.3 * SCALE, Math.sin(a) * off);
      },
    };
  },
};
