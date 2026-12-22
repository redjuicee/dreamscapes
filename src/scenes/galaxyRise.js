import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ATMO_GLSL, NOISE_GLSL, withAtmosphere } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { withSurface } from '../flora.js';
import { buildTerrain } from '../terrain.js';
import { clamp, DEG, fbm2, heading, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A world far outside any galaxy, with a whole spiral galaxy climbing out of its horizon. The land is
// stone arches standing in shallow water so still that it doubles the sky, and one traveller with a
// lantern. The galaxy is painted once into a texture when the scene loads; after that the sky is one
// texture read and some stars, which keeps the mirror image cheap too.

const PALETTES = [
  {
    // gold heart, blue arms, violet night
    core: '#ffd49a', arm: '#7fa8ff', knot: '#ff5f9a', haze: '#5a4aa8', zenith: '#050818', horizon: '#2a2560', rock: '#6a4a52', tide: '#3fe0ff',
    swatch: ['#8fb0ff', '#1a1540'], grade: { contrast: 1.08, saturation: 1.1, lift: '#04041a' },
  },
  {
    // rose heart, teal arms
    core: '#ffc2a8', arm: '#58d6e0', knot: '#ff7a5c', haze: '#1f6a80', zenith: '#03101a', horizon: '#12404e', rock: '#5a4a4a', tide: '#ffb45c',
    swatch: ['#58d6e0', '#06202a'], grade: { contrast: 1.08, saturation: 1.08, lift: '#021014' },
  },
  {
    // white-gold heart, magenta and lilac arms
    core: '#ffe6c0', arm: '#b08cff', knot: '#ff4fc0', haze: '#8a3a7c', zenith: '#0c0518', horizon: '#451a4c', rock: '#5c4258', tide: '#7dffb8',
    swatch: ['#c49aff', '#2a0f34'], grade: { contrast: 1.08, saturation: 1.06, lift: '#0a0414' },
  },
];

// Paints the galaxy seen face-on. Colour goes in rgb (square-rooted, so 8 bits are enough) and the
// dust that hides whatever lies behind it goes in alpha.
function paintGalaxy(renderer, P, { arms, winding, seed, size }) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  });
  const quad = new FullScreenQuad(
    new THREE.ShaderMaterial({
      uniforms: {
        uArms: { value: arms },
        uWind: { value: winding },
        uSeed: { value: seed },
        uCore: { value: new THREE.Color(P.core) },
        uArm: { value: new THREE.Color(P.arm) },
        uKnot: { value: new THREE.Color(P.knot) },
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform float uArms;
        uniform float uWind;
        uniform float uSeed;
        uniform vec3 uCore;
        uniform vec3 uArm;
        uniform vec3 uKnot;
        varying vec2 vUv;
        float sparkle(vec2 p, float n, float threshold) {
          vec2 q = p * n;
          vec2 id = floor(q);
          float h = dsHash12(id + uSeed);
          if (h < threshold) return 0.0;
          vec2 o = vec2(dsHash12(id + 3.7), dsHash12(id + 8.1)) * 0.5 + 0.25;
          vec2 d = fract(q) - o;
          return exp(-dot(d, d) * 26.0) * (h - threshold) / (1.0 - threshold);
        }
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          p += (vec2(dsFbm(p * 2.2 + uSeed), dsFbm(p * 2.2 + uSeed + 40.0)) - 0.48) * 0.13 * smoothstep(0.05, 0.5, length(p));
          float r = max(length(p), 1e-3);
          vec2 e = p / r;
          float lr = log(r + 0.035);
          // unwind the spiral: in q the arms are straight spokes, so noise there is combed along them
          float a = uWind * lr;
          float ca = cos(a);
          float sa = sin(a);
          vec2 w = vec2(e.x * ca + e.y * sa, e.y * ca - e.x * sa);
          vec2 q = w * (0.8 + 2.6 * r);
          float turn = atan(w.y, w.x) * uArms;
          float n1 = dsFbm(q * 3.0 + uSeed);
          float n2 = 0.5 * dsFbm(q * 6.0 + uSeed * 1.7) + 0.5 * dsFbm(p * 9.0 + uSeed * 0.7);
          float n3 = dsFbm(p * 17.0 + uSeed);
          float n4 = dsFbm(p * 46.0 - uSeed);
          float ph = turn + (n1 - 0.48) * 1.8;
          float c = 0.5 + 0.5 * cos(ph);
          float arm = pow(c, 3.6);
          float spur = pow(0.5 + 0.5 * cos(ph * 2.0 + 1.9 + n2 * 3.0), 3.0) * smoothstep(0.2, 0.6, r);
          float rim = 1.0 - smoothstep(0.55, 0.98, r + (n1 - 0.5) * 0.35);
          float open = smoothstep(0.05, 0.24, r);

          // dust: a dark lane along the inner edge of each arm, frayed into feathers
          float lane = pow(0.5 + 0.5 * cos(ph + 0.95 + (n2 - 0.48) * 3.2), 9.0);
          float feather = smoothstep(0.46, 0.78, n2 * 0.35 + n3 * 0.4 + n4 * 0.35) * (0.2 + 0.8 * pow(c, 1.5));
          float dust = clamp((lane * (0.55 + 0.9 * n3) * 1.1 + feather * 0.5) * smoothstep(0.03, 0.13, r) * (1.0 - smoothstep(0.4, 0.85, r)), 0.0, 0.94);

          vec3 col = mix(uCore, vec3(1.0, 0.72, 0.5) * uCore, smoothstep(0.0, 0.25, r)) * exp(-r * 5.2) * (0.6 + 0.3 * c) * 0.8;
          float light = (arm * (0.3 + 3.4 * n2 * n3) + 0.4 * spur * n2 * n3 * 2.0) * open * rim * exp(-r * 1.5);
          vec3 tone = mix(mix(uCore, uArm, 0.55), uArm, smoothstep(0.12, 0.42, r));
          col += tone * light * 1.0 + uArm * 0.05 * rim * exp(-r * 1.6) * (0.4 + n1);
          // young star clouds and pink nurseries strung along the arms
          float knots = smoothstep(0.55, 0.8, n4 * 0.65 + n3 * 0.45) * pow(c, 3.5) * open * rim;
          col += mix(uArm, vec3(1.0), 0.45) * knots * 0.75 * exp(-r * 0.9);
          float pink = (sparkle(p, 34.0, 0.80) + sparkle(p + 0.31, 21.0, 0.86) * 1.2) * smoothstep(0.35, 0.85, c) * open * rim;
          col += uKnot * pink * 1.25 * (0.5 + n3);
          float stars = sparkle(p, 95.0, 0.72) * 0.55 + sparkle(p + 0.17, 190.0, 0.6) * 0.45;
          col += mix(vec3(1.0), uArm, 0.4) * stars * (0.12 + c) * rim * open * 0.8;
          col *= 1.0 - dust * vec3(0.80, 0.90, 0.97);
          col *= 1.0 - smoothstep(0.86, 1.0, length(vUv * 2.0 - 1.0));
          gl_FragColor = vec4(sqrt(clamp(col * 0.5, 0.0, 1.0)), dust * rim);
        }`,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }),
  );
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  quad.material.dispose();
  quad.dispose();
  return rt;
}

function galaxySky(atmo, u, rt) {
  const material = new THREE.ShaderMaterial({
    name: 'GalaxySky',
    uniforms: { ...atmo.uniforms, ...u, uGalaxy: { value: rt.texture } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform sampler2D uGalaxy;
      uniform mat3 uFrame;     // columns: two axes in the galaxy's plane, then its pole
      uniform vec3 uCentre;    // direction of the galaxy's heart
      uniform float uReach;    // radius of the disc, for a heart one unit away
      uniform vec2 uSpin;
      uniform vec3 uCore;
      uniform vec3 uHaze;
      uniform vec3 uMate;      // a small companion galaxy
      uniform vec3 uMateAxis;
      uniform float uPix;
      varying vec3 vDir;

      vec3 starLayer(vec3 rd, float scale, float threshold, float gain) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < threshold) return vec3(0.0);
        vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
        float b = (h - threshold) / (1.0 - threshold);
        float r = uPix * (0.55 + 0.6 * b * b);
        float tw = 0.75 + 0.25 * sin(uTime * (1.3 + h * 5.0) + h * 91.0);
        vec3 tint = mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.84, 0.66), dsHash13(id + 7.7));
        return tint * exp(-dot(d, d) / (r * r)) * gain * tw * (0.1 + 3.4 * b * b * b * b);
      }

      void main() {
        vec3 rd = normalize(vDir);
        vec3 col = atmoBase(rd);
        float clear = smoothstep(-0.005, 0.16, rd.y);        // thick air near the horizon swallows light
        if (clear <= 0.0) { gl_FragColor = vec4(col, 1.0); return; } // the lake hides all this
        vec3 air = mix(vec3(0.55, 0.3, 0.2) * clear, vec3(1.0), smoothstep(0.0, 0.3, rd.y));
        vec3 st = starLayer(rd, 70.0, 0.972, 1.0) + starLayer(rd, 170.0, 0.975, 0.55) + starLayer(rd, 330.0, 0.985, 0.35);

        // where this line of sight crosses the plane of the disc
        vec3 pole = uFrame[2];
        float down = dot(rd, pole);
        down = abs(down) < 1e-4 ? 1e-4 : down;
        float t = dot(uCentre, pole) / down;
        vec3 g = vec3(0.0);
        float dust = 0.0;
        float before = 0.0;
        if (t > 0.0 && t < 6.0) {
          vec3 hit = rd * t - uCentre;
          vec2 q = vec2(dot(hit, uFrame[0]), dot(hit, uFrame[1])) / uReach;
          q = vec2(q.x * uSpin.x - q.y * uSpin.y, q.x * uSpin.y + q.y * uSpin.x);
          vec4 s = texture2D(uGalaxy, q * 0.5 + 0.5);
          float inside = 1.0 - smoothstep(0.96, 1.0, max(abs(q.x), abs(q.y)));
          g = s.rgb * s.rgb * 2.0 * inside;
          dust = s.a * inside;
          before = 1.0 - smoothstep(0.96, 1.02, t);                 // the near half lies in front of the bulge
        }
        // the bulge: old golden stars in a flattened ball around the heart
        vec3 off = rd - uCentre;
        float h1 = dot(off, pole);
        float d2 = (dot(off, off) + h1 * h1 * 1.6) / (uReach * uReach);
        vec3 bulge = uCore * (1.5 * exp(-d2 * 420.0) + 0.75 * exp(-sqrt(d2 + 1e-5) * 11.0) + 0.10 * exp(-sqrt(d2 + 1e-5) * 3.6));
        g += bulge * (1.0 - dust * before * 0.85);
        // soft light of the outer stars
        g += uHaze * 0.16 * exp(-d2 * 1.7);

        vec3 mo = rd - uMate;
        float ma = dot(mo, uMateAxis);
        float m2 = dot(mo, mo) + ma * ma * 1.8;
        g += mix(uCore, vec3(1.0), 0.3) * (0.5 * exp(-m2 * 26000.0) + 0.16 * exp(-sqrt(m2 + 1e-7) * 62.0));

        col += (g * 1.15 + st) * air * clear;
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.45);
    mesh.updateMatrixWorld();
  };
  mesh.dispose = () => rt.dispose(); // called when the scene is thrown away
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Rock: arches and pillars worn by a tide that is long gone. Light is worked out once per vertex.

function litRock(geometry, { noise, P, keyDir, keyColor, sky, seed }) {
  geometry.computeVertexNormals();
  const p = geometry.attributes.position;
  const n = geometry.attributes.normal;
  const col = new Float32Array(p.count * 3);
  const rock = lin(P.rock);
  const edge = keyColor;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
    const band = 0.78 + 0.3 * noise.noise(y / 5.5 + seed, (x + z) / 90) + 0.12 * noise.noise(y / 1.7, seed);
    const up = ny * 0.5 + 0.5;
    const key = Math.max(0, nx * keyDir.x + ny * keyDir.y + nz * keyDir.z);
    const wrap = Math.pow(clamp(0.5 + 0.5 * (nx * keyDir.x + ny * keyDir.y + nz * keyDir.z), 0, 1), 2);
    // edges that turn away from us towards the galaxy catch a thin rim of its light
    const d = Math.max(Math.hypot(x, y - 2, z), 1e-3);
    const side = 1 - Math.abs((nx * x + ny * (y - 2) + nz * z) / d);
    const rim = Math.pow(side, 3) * smoothstep(-0.25, 0.6, nx * keyDir.x + ny * keyDir.y + nz * keyDir.z);
    for (let k = 0; k < 3; k++) {
      col[i * 3 + k] = (rock[k] + 0.1) * edge[k] * rim * 0.9 + rock[k] * band * (sky[k] * (0.35 + 0.65 * up) + keyColor[k] * (key * 0.8 + wrap * 0.35));
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geometry.deleteAttribute('normal');
  geometry.deleteAttribute('uv');
  return geometry;
}

// Moves a surface point out or in: big lumps, then ledges.
function weather(noise, x, y, z, s, size) {
  const big = noise.noise3d(x / size + s, y / size, z / size) * 0.32 + noise.noise3d(x / size * 2.7, y / size * 2.7 + s, z / size * 2.7) * 0.14;
  const ledge = noise.noise(y / (size * 0.16) + s, s * 3.1) * 0.06 + noise.noise3d(x / size * 7, y / size * 7, z / size * 7 + s) * 0.045;
  return 1 + big + ledge;
}

// Bedding, joints and undercuts per pixel, lit by the galaxy, with small glowing life clinging to
// the waterline in patches that breathe slowly.
function stone(atmo, color, depth, keyDir, keyColor) {
  return withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
    key: 'galaxy-rock',
    uniforms: { uTide: { value: new THREE.Color(color) }, uDepth: { value: depth }, uKeyDir: { value: keyDir }, uKeyColor: { value: new THREE.Color(...keyColor) } },
    pars: /* glsl */ `
      uniform vec3 uTide;
      uniform float uDepth;
      uniform vec3 uKeyDir;
      uniform vec3 uKeyColor;
      // how far a bed of rock stands out at height y: hard layers over soft ones
      float bedAt(float y, vec2 side) {
        return smoothstep(0.28, 0.72, dsNoise(vec2(y * 0.62, side.x)) * 0.6 + dsNoise(vec2(y * 2.3, side.y)) * 0.4) * 0.8;
      }`,
    code: /* glsl */ `
      {
        vec3 q = vWPos;
        vec3 base = max(diffuseColor.rgb, 0.0);
        float px = max(length(fwidth(q)), 1e-5);
        // the lake's mirror image is drawn from below the water and needs none of the finest work
        bool mirrored = cameraPosition.y < 0.0;
        float near = mirrored ? 0.0 : 1.0 - smoothstep(0.08, 0.5, px);
        float fade = 1.0 - 0.75 * smoothstep(0.6, 2.6, px);
        float y = q.y + dsNoise3(q * 0.11) * 3.2;
        vec2 side = vec2(dot(q.xz, vec2(0.03, 0.02)), 4.0 + dot(q.xz, vec2(0.05, 0.07)));
        float bed = bedAt(y, side);
        // upright joints split the beds, and the broken faces are rough
        float joint = mirrored ? 0.0 : 1.0 - smoothstep(0.0, 0.03, abs(dsNoise3(q * vec3(0.34, 0.07, 0.34) + 9.0) - 0.5));
        vec3 gq = q * vec3(1.3, 1.9, 1.3) + 3.0;
        float g0 = dsNoise3(gq);
        float rough_ = 0.5 + 0.7 * near;
        float h = bed - 0.3 * joint + (g0 * 0.65 + (near > 0.0 ? dsNoise3(gq * 2.7) : 0.5) * 0.35 - 0.5) * rough_;
        float e = 0.28 + px;
        float bump = near > 0.0 ? (g0 - dsNoise3(gq + (uKeyDir + vec3(0.0, 0.6, 0.0)) * e * 1.6)) * rough_ : 0.0;
        float rise = bed - bedAt(y + e, side);
        float ledge = clamp(rise * 1.1 + bump * 0.5, -0.6, 0.9);   // tops of beds catch the sky, undersides lose it
        float lit = clamp(rise * 0.35 + bump - 0.25 * joint, -0.6, 0.9);
        float tone = (0.52 + 0.62 * smoothstep(-0.5, 0.9, h)) * (1.0 + ledge * 0.55 + lit * 0.45);
        // dark streaks where water has run, and a pale mineral crust here and there
        float streak = mirrored ? 0.12 : smoothstep(0.56, 0.8, dsNoise3(q * vec3(0.42, 0.035, 0.42) + 21.0)) * smoothstep(0.15, 0.6, g0);
        tone *= 1.0 - 0.45 * streak;
        diffuseColor.rgb = base * mix(1.0, max(tone, 0.08), fade);
        diffuseColor.rgb += uKeyColor * base * 1.4 * max(ledge, 0.0) * fade;
        // wet and dark just above the water
        diffuseColor.rgb *= 0.55 + 0.45 * smoothstep(0.1, 1.6, q.y + h * 0.5);
        if (q.y < 14.0) {
        float grow = dsNoise3(q * vec3(0.16, 0.1, 0.16) + 3.0);
        float fine = 0.55 * dsNoise3(q * 1.3) + 0.45 * dsNoise3(q.zxy * vec3(3.1, 2.7, 3.7) + 5.0);
        float reach = (0.35 + 2.2 * grow * grow) * uDepth;
        float glow = exp(-max(q.y, 0.0) / reach) * smoothstep(0.3, 0.7, grow) * (0.1 + 1.7 * fine * fine) * (0.75 + 0.5 * clamp(h, 0.0, 1.0));
        diffuseColor.rgb += uTide * glow * (0.8 + 0.2 * sin(uTime * 0.5 + grow * 20.0)) * 0.9;
        }
      }`,
  });
}

function archGeometry(noise, { span, height, thick, seed }) {
  const N = 130;
  const M = 36;
  const pos = [];
  const index = [];
  const at = (u, out) => {
    const a = Math.PI * (1 - u);
    const c = Math.cos(a);
    // flat-topped rather than a perfect half circle
    out.set((Math.sign(c) * Math.pow(Math.abs(c), 0.86) * span) / 2 + Math.sin(u * 7 + seed) * thick * 0.2, Math.pow(Math.max(Math.sin(a), 0), 0.72) * (height + thick * 0.8) - thick * 0.8, Math.sin(u * 4 + seed * 2) * thick * 0.4);
    return out;
  };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), t = new THREE.Vector3(), s = new THREE.Vector3(), v = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    at(u, c);
    at(Math.max(u - 0.012, 0), a);
    at(Math.min(u + 0.012, 1), b);
    t.subVectors(b, a).normalize();
    s.crossVectors(t, zAxis).normalize();
    const foot = Math.pow(Math.abs(u * 2 - 1), 3);
    const lean = u < 0.5 ? 1.15 : 0.8; // one leg stouter than the other
    const R = thick * (0.55 + 0.75 * Math.pow(foot, 1.6) * lean * 0.8 + 0.1 * Math.sin(u * 9 + seed));
    for (let j = 0; j <= M; j++) {
      const q = (j / M) * Math.PI * 2;
      const cs = Math.cos(q), sn = Math.sin(q);
      v.copy(c).addScaledVector(s, cs * R).addScaledVector(zAxis, sn * R * 1.15);
      const k = weather(noise, v.x, v.y, v.z, seed, thick * 1.6);
      v.copy(c).addScaledVector(s, cs * R * k).addScaledVector(zAxis, sn * R * 1.15 * k);
      pos.push(v.x, v.y, v.z);
      if (i < N && j < M) {
        const o = i * (M + 1) + j;
        index.push(o, o + 1, o + M + 1, o + 1, o + M + 2, o + M + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.userData.insideOut = true;
  return g;
}

function pillarGeometry(noise, { height, radius, seed }) {
  const N = 46;
  const M = 22;
  const pos = [];
  const index = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const y = -radius * 0.8 + u * (height + radius * 0.8);
    // a waist, a heavier head and a rounded top
    const R = radius * (0.62 + 0.5 * Math.pow(1 - u, 2.4) + 0.26 * smoothstep(0.45, 0.85, u)) * Math.sqrt(Math.max(1 - Math.pow(u, 9), 0));
    for (let j = 0; j <= M; j++) {
      const q = (j / M) * Math.PI * 2;
      const x = Math.cos(q) * R, z = Math.sin(q) * R;
      const k = weather(noise, x, y, z, seed, radius * 1.7);
      pos.push(x * k + noise.noise(u * 2, seed) * radius * 0.5 * u, y, z * k);
      if (i < N && j < M) {
        const o = i * (M + 1) + j;
        index.push(o, o + M + 1, o + 1, o + 1, o + M + 1, o + M + 2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

// ---------------------------------------------------------------------------------------------

function traveller() {
  const paint = (geometry, shade) => {
    const g = geometry.toNonIndexed();
    g.computeVertexNormals();
    const n = g.attributes.normal;
    const p = g.attributes.position;
    const c = new Float32Array(n.count * 3);
    for (let i = 0; i < n.count; i++) {
      // lantern light from the right hand, falling off up the body
      const lx = 0.62 - p.getX(i), ly = 0.95 - p.getY(i), lz = -0.12 - p.getZ(i);
      const d = Math.max(Math.hypot(lx, ly, lz), 0.05);
      const k = (Math.max(0, (n.getX(i) * lx + n.getY(i) * ly + n.getZ(i) * lz) / d) * 0.9 + 0.06) / (0.25 + d * d);
      c.set([shade[0] * (0.05 + k * 2.4), shade[1] * (0.06 + k * 1.15), shade[2] * (0.11 + k * 0.42)], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    return g;
  };
  const cloak = new THREE.LatheGeometry([[0.44, 0.02], [0.4, 0.3], [0.33, 0.8], [0.27, 1.2], [0.19, 1.42], [0.08, 1.5]].map(([x, y]) => new THREE.Vector2(x, y)), 48);
  // heavy cloth: folds that deepen towards the hem, blown a little to one side
  const cp = cloak.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const x = cp.getX(i), y = cp.getY(i), z = cp.getZ(i);
    const a = Math.atan2(z, x);
    const low = Math.pow(clamp(1 - y / 1.45, 0, 1), 1.3);
    const fold = 1 + low * (0.13 * Math.sin(a * 7 + 0.6 * Math.sin(a * 3) + y * 1.2) + 0.06 * Math.sin(a * 16 + 1));
    cp.setXYZ(i, x * fold - low * 0.1, y + low * 0.03 * Math.sin(a * 5), z * fold + low * 0.16);
  }
  const parts = [
    paint(cloak, [0.42, 0.3, 0.34]),
    paint(new THREE.SphereGeometry(0.17, 10, 8).scale(1, 1.12, 1.05).translate(0, 1.6, 0.02), [0.4, 0.28, 0.32]), // hood
    paint(new THREE.CylinderGeometry(0.05, 0.075, 0.55, 6).rotateZ(1.05).translate(0.38, 1.2, -0.05), [0.42, 0.3, 0.34]), // raised arm
    paint(new THREE.CylinderGeometry(0.012, 0.012, 0.22, 4).translate(0.62, 1.2, -0.1), [0.2, 0.18, 0.16]),
  ];
  return mergeGeometries(parts);
}

// Shallow water: the mirror image, tinted by the bed close in, with the traveller's rings spreading.
const ShallowsShader = {
  name: 'Shallows',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uFeet: { value: new THREE.Vector2() },
    uLantern: { value: new THREE.Color() },
    uBed: { value: new THREE.Color() },
    uTide: { value: new THREE.Color() },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vec4 mv = viewMatrix * w;
      vViewPos = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader:
    NOISE_GLSL +
    ATMO_GLSL +
    /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 color;
    uniform vec2 uFeet;
    uniform vec3 uLantern;
    uniform vec3 uBed;
    uniform vec3 uTide;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      // a breath of wind here and there; most of the surface is glass
      float calm = smoothstep(0.42, 0.72, dsNoise(p * 0.012 + uTime * 0.006));
      vec2 rip = vec2(dsNoise(p * 0.55 + vec2(uTime * 0.35, 0.0)) - 0.5, dsNoise(p * 0.55 + vec2(4.0, uTime * 0.3)) - 0.5);
      rip += 0.6 * vec2(dsNoise(p * 1.9 - uTime * 0.6) - 0.5, dsNoise(p * 1.9 + 7.0 + uTime * 0.5) - 0.5);
      rip *= (0.15 + 0.85 * calm) * exp(-dist / 160.0);
      vec2 f = p - uFeet;
      float fd = max(length(f), 1e-3);
      float ring = sin(fd * 3.4 - uTime * 2.1) * exp(-fd * 0.17) * smoothstep(0.2, 1.2, fd) * (0.55 + 0.45 * sin(uTime * 0.37 - fd * 0.2));
      rip += f / fd * ring * 0.55;
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.02;
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.06 + 0.94 * pow(clamp(1.0 - V.y, 0.0, 1.0), 4.0);
      vec3 bed = uBed * (0.6 + 0.8 * dsNoise(p * 0.35)) + color;
      // glowing specks in the water, stirred up by the rings
      float cell = dsHash12(floor(p * 3.0));
      vec2 sp = fract(p * 3.0) - 0.5;
      float speck = step(0.955, cell) * exp(-dot(sp, sp) * 40.0) * (0.5 + 0.5 * sin(uTime * 0.9 + cell * 700.0)) * exp(-dist / 26.0);
      vec3 col = mix(bed, refl, mix(0.55, 0.97, fres));
      col += uTide * speck * (0.5 + 1.4 * exp(-fd * 0.2));
      col += uLantern * (0.5 / (1.0 + fd * fd * 0.55)) * (0.55 + 0.45 * ring);
      gl_FragColor = vec4(atmoFog(max(col, 0.0), vViewPos), 1.0);
    }`,
};

export default {
  id: 'galaxy-rise',
  title: 'Galaxy Rise',
  subtitle: 'A spiral galaxy climbing over a world of still water',
  swatch: PALETTES[0].swatch,
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign(); // the great arch stands on this side
    const look = rng.range(-12, 12);
    const tall = smoothstep(1.2, 0.6, camera.aspect); // a phone held upright sees a much narrower slice
    const s0 = rng.range(0, 60);
    const f = heading(look);
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const spot = (across, ahead) => new THREE.Vector3(f.x * ahead + r.x * across * side, 0, f.z * ahead + r.z * across * side);

    // --- the galaxy
    const centre = sunDirection(look - side * rng.range(3, 6) * (1 - tall), rng.range(17, 19) + 5 * tall);
    const tilt = rng.range(58, 66) * DEG; // from face-on
    const lean = side * rng.range(10, 24) * DEG; // how the long axis slopes across the sky
    const X = new THREE.Vector3().crossVectors(centre, new THREE.Vector3(0, 1, 0)).normalize();
    const Y = new THREE.Vector3().crossVectors(X, centre).normalize();
    const long = X.clone().multiplyScalar(Math.cos(lean)).addScaledVector(Y, Math.sin(lean));
    const short = new THREE.Vector3().crossVectors(centre, long).normalize();
    const pole = centre.clone().multiplyScalar(-Math.cos(tilt)).addScaledVector(short, Math.sin(tilt)).normalize();
    const inPlane = new THREE.Vector3().crossVectors(pole, long).normalize();
    const mate = centre.clone().addScaledVector(long, side * rng.range(0.3, 0.36) * (1 - 0.55 * tall)).addScaledVector(short, rng.sign() * rng.range(0.1, 0.16)).normalize();

    atmo.set({
      zenith: P.zenith, horizon: [P.horizon, 0.62], ground: '#05060c', skyCurve: 0.55,
      sunDir: centre, sunColor: [P.haze, 0.55], glow: [0.3, 5, 0, 1], horizonGlow: 0.5,
      fog: { density: 0.0009, falloff: 0.016, base: 0 },
      clouds: { cover: 0 }, stars: 0,
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;

    const coarse = Math.min(window.innerWidth, window.innerHeight) < 600;
    const paint = paintGalaxy(renderer, P, { arms: rng.pick([2, 2, 3]), winding: rng.sign() * rng.range(3.1, 3.9), seed: s0, size: coarse ? 1024 : 2048 });
    const u = {
      uFrame: { value: new THREE.Matrix3().set(long.x, inPlane.x, pole.x, long.y, inPlane.y, pole.y, long.z, inPlane.z, pole.z) },
      uCentre: { value: centre },
      uReach: { value: 0.45 - 0.13 * tall },
      uSpin: { value: new THREE.Vector2(1, 0) },
      uCore: { value: new THREE.Color(P.core) },
      uHaze: { value: new THREE.Color(P.haze) },
      uMate: { value: mate },
      uMateAxis: { value: new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize() },
      uPix: { value: 0.001 },
    };
    scene.add(galaxySky(atmo, u, paint));
    const spin = rng.sign() * 0.0022;
    addUpdater((t, cam) => {
      u.uSpin.value.set(Math.cos(t * spin), Math.sin(t * spin));
      const h = renderer.getDrawingBufferSize(size).y;
      u.uPix.value = ((cam.fov * DEG) / Math.max(h, 1)) * 1.05;
    });

    // --- far tablelands, low in the middle so the galaxy comes right down to the water
    const core = lin(P.core);
    const armC = lin(P.arm);
    const keyColor = mix3(core, armC, 0.45).map((v) => v * 0.85);
    const skyC = mix3(lin(P.horizon), armC, 0.25).map((v) => v * 1.1);
    const rock = lin(P.rock);
    const land = buildTerrain({
      atmo,
      size: 5200,
      segments: 260,
      center: [f.x * 1900, f.z * 1900],
      height: (x, z) => {
        const d = Math.hypot(x, z);
        const az = Math.atan2(x, -z) - look * DEG;
        const m = fbm2(noise, x / 620 + s0, z / 620, 4) * 0.5 + 0.5;
        const mesa = smoothstep(0.5, 0.56, m) * 0.6 + smoothstep(0.6, 0.64, m) * 0.4;
        const open = 0.22 + 0.78 * smoothstep(0.08, 0.5, Math.abs(az));
        return -14 + smoothstep(700, 1500, d) * (mesa * 250 * open + m * 26) + fbm2(noise, x / 90, z / 90 + s0, 3) * 5;
      },
      albedo: (x, z, h) => {
        const b = 0.75 + 0.35 * noise.noise(h / 14, s0);
        return [rock[0] * b, rock[1] * b, rock[2] * b];
      },
      sunDir: centre,
      sun: keyColor,
      sky: skyC,
      ground: skyC.map((v) => v * 0.3),
      aoStrength: 0.02,
    });
    scene.add(land.mesh);

    // --- arches and pillars
    const tallRock = stone(atmo, P.tide, 1, centre, keyColor);
    const lowRock = stone(atmo, P.tide, 0.1, centre, keyColor);
    const put = (g, at, turn, seed, material = tallRock) => {
      g.rotateY(turn);
      g.translate(at.x, 0, at.z);
      litRock(g, { noise, P, keyDir: centre, keyColor, sky: skyC, seed });
      if (g.userData.insideOut) {
        // an arch is lit through, as if from our side; turn its faces round once the light is in
        const ix = g.index.array;
        for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
      }
      scene.add(new THREE.Mesh(g, material));
    };
    const facing = Math.atan2(r.x, r.z) - Math.PI / 2; // an arch lies along local x; this lays it across the view
    // the great arch, half out of the picture, with the traveller walking towards it
    const near = rng.range(118, 135);
    put(archGeometry(noise, { span: rng.range(74, 86), height: rng.range(50, 58), thick: rng.range(12, 14), seed: s0 + 1 }), spot(49 - 7 * tall, near), facing + side * rng.range(0.25, 0.5), s0 + 1);
    // a smaller one, further off on the other side
    put(archGeometry(noise, { span: rng.range(60, 80), height: rng.range(34, 46), thick: rng.range(9, 12), seed: s0 + 7 }), spot(-rng.range(110, 150) * (1 - 0.6 * tall), rng.range(300, 360)), facing + rng.range(-0.5, 0.5), s0 + 7);
    const pillars = 11;
    for (let i = 0; i < pillars; i++) {
      const ahead = rng.range(170, 620);
      const lane = (i % 3 === 0 ? 1 : -1) * rng.range(0.24, 0.62) * ahead;
      const radius = rng.range(6, 13);
      put(pillarGeometry(noise, { height: rng.range(16, 62), radius, seed: s0 + i * 2.3 }), spot(lane, ahead), rng.range(0, 6), s0 + i);
    }
    // stepping stones near the water's edge
    for (let i = 0; i < 12; i++) {
      const ahead = rng.range(24, 95);
      const radius = rng.range(0.012, 0.03) * ahead;
      put(pillarGeometry(noise, { height: radius * rng.range(0.15, 0.55), radius, seed: s0 + 40 + i }), spot((i % 2 ? 1 : -1) * rng.range(0.22, 0.5) * ahead, ahead), rng.range(0, 6), s0 + i, lowRock);
    }

    // --- the traveller
    const feet = spot(rng.range(3.4, 4.6) * (1 - 0.7 * tall), 21);
    const person = new THREE.Mesh(traveller(), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo));
    person.position.set(feet.x, 0, feet.z);
    person.rotation.y = Math.atan2(-f.x, -f.z) - side * 0.35;
    scene.add(person);
    const lampAt = new THREE.Vector3(0.62, 1.02, -0.1).applyAxisAngle(new THREE.Vector3(0, 1, 0), person.rotation.y).add(person.position);
    const lampColor = new THREE.Color(P.tide === '#ffb45c' ? '#ffd9a0' : '#ffb45c');
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), new THREE.MeshBasicMaterial({ color: lampColor.clone().multiplyScalar(9), fog: false }));
    lamp.position.copy(lampAt);
    scene.add(lamp);
    const halo = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 7),
      new THREE.ShaderMaterial({
        name: 'LanternGlow',
        uniforms: { uColor: { value: lampColor }, uTime: atmo.uniforms.uTime },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; vec4 c = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); gl_Position = projectionMatrix * (c + vec4(position.xy, 0.0, 0.0)); }',
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uTime;
          varying vec2 vUv;
          void main() {
            float d = length(vUv);
            float k = (0.5 * exp(-d * 13.0) + 0.09 * exp(-d * 3.6)) * (1.0 - smoothstep(0.7, 1.0, d));
            gl_FragColor = vec4(uColor * k * (0.93 + 0.07 * sin(uTime * 7.0) * sin(uTime * 4.3)), 1.0);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    halo.position.copy(lampAt);
    halo.renderOrder = 5;
    scene.add(halo);

    // --- drifting lights over the water
    const motes = createParticles({ rng, count: 150, box: [90, 14, 90], color: [P.tide, 1.4], size: 0.1, velocity: [0.12, 0.05, 0.08], sway: 1.1, twinkle: 0.9, opacity: 0.8 });
    scene.add(motes.object);
    addUpdater(motes.update);

    // --- the water
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(9000, 9000), {
      shader: ShallowsShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    const wu = water.material.uniforms;
    wu.color.value = new THREE.Color(0.002, 0.003, 0.006);
    wu.uFeet.value.set(feet.x, feet.z);
    wu.uLantern.value.copy(lampColor);
    wu.uBed.value.setRGB(rock[0] * skyC[0] * 0.5, rock[1] * skyC[1] * 0.5, rock[2] * skyC[2] * 0.5);
    wu.uTide.value.set(P.tide);
    water.rotation.x = -Math.PI / 2;
    water.position.set(f.x * 1500, 0, f.z * 1500);
    scene.add(water);

    return {
      post: {
        exposure: 1.15,
        bloom: [0.3, 0.45, 0.95],
        vignette: 0.4,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.018) * 4.5;
        pos.set(r.x * sway, 2.5 + Math.sin(t * 0.05) * 0.12, r.z * sway);
        const aim = heading(look + Math.sin(t * 0.013) * 2.6);
        target.set(pos.x + aim.x * 1000, pos.y + 178 + 40 * tall, pos.z + aim.z * 1000);
      },
    };
  },
};
