import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, FOG_LINE, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { bakeLight, paint, scatterInstances, withSway } from '../natureKit.js';
import { boulder } from '../flora.js';
import { clamp, fbm2, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A temperate kelp forest: giant kelp rising from a rocky floor to a bright, rippling surface far
// above, its fronds lying out along the surface as a canopy. The shared "sky" is the water itself:
// gold-green overhead, blue-green all round, near black below.

const SURF = 24; // the sea surface, metres above the mean floor
// per-frond colour casts: olive, amber, brown-gold, plain
const HUES = [
  [0.82, 1.0, 0.62],
  [1.2, 0.92, 0.5],
  [1.05, 0.78, 0.55],
  [1.0, 1.0, 1.0],
];

const MOODS = {
  noon: {
    zenith: ['#d8eca0', 1.15],
    horizon: '#17585a',
    ground: '#071c18',
    fogTint: ['#21665e', 0.35],
    fog: 0.025,
    sun: ['#fff1c4', 1.5],
    elev: 72,
    window: ['#e8f4c8', 1.15],
    deep: ['#2a6a4e', 0.5],
    amb: ['#5f9a6e', 0.55],
    shafts: 1.5,
    shaftTint: '#fff0b0',
    snow: 700,
    kelp: ['#4a3c18', '#7c6a26', '#a89038'],
    glow: ['#ffd968', 1.0],
    exposure: 1.0,
    bloom: [0.4, 0.6, 1.15],
    godRays: { strength: 0.7, threshold: 1.3, tint: '#f6ffc8' },
    grade: { contrast: 1.2, saturation: 1.2, lift: '#020c08', gain: '#fffbea' },
  },
  overcast: {
    zenith: ['#c4e4bc', 1.05],
    horizon: '#1a524e',
    ground: '#061a18',
    fogTint: ['#2e6c5c', 0.3],
    fog: 0.03,
    sun: ['#e4f4e0', 0.55],
    elev: 80,
    window: ['#d8ecd8', 1.25],
    deep: ['#2e6a56', 0.45],
    amb: ['#86a878', 0.8],
    shafts: 0.45,
    shaftTint: '#e0f4e8',
    snow: 1600,
    kelp: ['#4a3c18', '#7c6a26', '#a89038'],
    glow: ['#d8d890', 0.6],
    exposure: 1.05,
    bloom: [0.32, 0.6, 1.2],
    godRays: null,
    grade: { contrast: 1.14, saturation: 1.1, lift: '#04100c', gain: '#f4fff4' },
  },
  sunset: {
    zenith: ['#d8a880', 0.9],
    horizon: '#204a56',
    ground: '#061418',
    fogTint: ['#2a5a5c', 0.4],
    fog: 0.032,
    sun: ['#ffa266', 1.4],
    elev: 24,
    window: ['#ffc59a', 1.4],
    deep: ['#2c4c4e', 0.45],
    amb: ['#4e7a7a', 0.5],
    shafts: 0.85,
    shaftTint: '#ffb07a',
    snow: 800,
    kelp: ['#4a3c18', '#7c6a26', '#a89038'],
    glow: ['#ffb878', 0.95],
    exposure: 1.0,
    bloom: [0.45, 0.6, 1.1],
    godRays: { strength: 0.5, threshold: 1.5, tint: '#ffc898' },
    grade: { contrast: 1.12, saturation: 1.2, lift: '#0a0610', gain: '#fff2e4' },
  },
  night: {
    zenith: ['#3e74b0', 0.55],
    horizon: '#0a2644',
    ground: '#01060c',
    fogTint: ['#0c2a46', 0.45],
    fog: 0.04,
    sun: ['#b4ccff', 0.5],
    elev: 62,
    window: ['#6a9ad8', 0.95],
    deep: ['#0a2236', 0.4],
    amb: ['#3a5a88', 0.5],
    shafts: 0.8,
    pitch: 0.47,
    jellies: 12,
    sparks: 260,
    shaftTint: '#9cc0ff',
    snow: 500,
    plankton: 3200,
    kelp: ['#2e3020', '#4a4a2c', '#5e6036'],
    glow: ['#7aa8ff', 0.5],
    exposure: 1.3,
    bloom: [0.7, 0.55, 0.75],
    godRays: null,
    grade: { contrast: 1.1, saturation: 1.1, lift: '#00040c', gain: '#eef4ff' },
  },
};

// Every water-lit surface fades into the water colour it is seen through: bright when you look up,
// dark when you look down (the shared fog flattens the view direction, which suits air, not water).
const WATER_FOG_GLSL = /* glsl */ `
  vec3 waterColor(vec3 rd) {
    float y = rd.y;
    vec3 col = mix(uHorizon, uGround, 1.0 - smoothstep(-0.75, 0.0, y));
    col = mix(col, uZenith, pow(smoothstep(-0.05, 1.0, y), 1.4));
    float sd = max(dot(rd, uSunDir), 0.0);
    col += uSunColor * uSunGlow.x * (0.06 * sd * sd * sd + 0.22 * pow(sd, 24.0));
    return col;
  }
  vec3 waterFog(vec3 col, vec3 viewPos) {
    float dist = length(viewPos) + 1e-4;
    vec3 rd = (vec4(viewPos, 0.0) * viewMatrix).xyz / dist;
    float amt = 1.0 - exp(-uFogDensity * dist);
    vec3 fc = mix(waterColor(rd), uFogTint.rgb, uFogTint.a);
    return mix(col, fc, amt);
  }
`;

const CAUSTIC_GLSL = /* glsl */ `
  float kelpRidge(vec2 q) { return 1.0 - abs(dsNoise(q) * 2.0 - 1.0); }
  float kelpCaustics(vec3 w) {
    vec2 p = w.xz - uSunDir.xz / max(uSunDir.y, 0.25) * w.y;
    float t = uTime * 0.3;
    vec2 q = p * 0.38;
    q += 0.6 * vec2(dsNoise(q * 0.6 + vec2(t, 0.0)), dsNoise(q * 0.6 + vec2(3.7, -t)));
    float a = kelpRidge(q + vec2(t * 0.6, t * 0.4));
    float b = kelpRidge(q * 1.43 + vec2(-t * 0.5, t * 0.7) + 5.1);
    return pow(max(a, 0.0), 8.0) + pow(max(b, 0.0), 8.0) * 0.8;
  }
`;

// Patch a material made with withAtmosphere: water fog instead of air fog, and caustics on faces
// turned up to the light.
function waterLit(material, { caustic = 0, key = 'w' } = {}) {
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.uniforms.uCaustic = { value: caustic };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKWorld;')
      .replace(
        'vAtmoView = mvPosition.xyz;',
        `vAtmoView = mvPosition.xyz;
        vec4 kW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          kW = instanceMatrix * kW;
        #endif
        vKWorld = (modelMatrix * kW).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKWorld;\nuniform float uCaustic;')
      .replace('vec3 atmoFog(', CAUSTIC_GLSL + WATER_FOG_GLSL + '\nvec3 atmoFog(')
      .replace(
        FOG_LINE,
        `if (uCaustic > 0.0) {
          vec3 cn = cross(dFdx(vKWorld), dFdy(vKWorld));
          cn /= max(length(cn), 1e-12);
          float c = kelpCaustics(vKWorld) * smoothstep(0.25, 0.8, abs(cn.y));
          gl_FragColor.rgb += (uSunColor * 0.12 + gl_FragColor.rgb * 0.8) * c * uCaustic;
        }
        gl_FragColor.rgb = waterFog(max(gl_FragColor.rgb, 0.0), vAtmoView);`,
      );
  };
  material.customProgramCacheKey = () => `${prevKey}-water-${key}`;
  return material;
}

// ---------------------------------------------------------------------------------------------
// Giant kelp: a clump of fronds from one holdfast. Each frond is a thin stipe with a gas bladder
// and a long ruffled blade every half metre or so. Fronds are built taller than the water is deep:
// the shader lays whatever reaches the surface out flat along it, which makes the canopy.

function kelpClump(rng, { fronds, spacing, segs, colors }) {
  const P = [];
  const N = [];
  const C = [];
  const F = [];
  const [cStipe, cMid, cTip] = colors.map((h) => lin(h));
  const tri = (a, b, c, na, nb, nc, ca, cb, cc, fa, fb, fc) => {
    P.push(...a, ...b, ...c);
    N.push(...na, ...nb, ...nc);
    C.push(...ca, ...cb, ...cc);
    F.push(fa, fb, fc);
  };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  // the holdfast: a knot of root-like lumps
  for (let i = 0; i < 7; i++) {
    const a = rng.range(0, Math.PI * 2);
    const r = rng.range(0.15, 0.45);
    const g = new THREE.IcosahedronGeometry(rng.range(0.16, 0.26), 0);
    g.scale(1, 0.55, 1);
    g.translate(Math.cos(a) * r, 0.05, Math.sin(a) * r);
    const pa = g.attributes.position.array;
    for (let k = 0; k < pa.length; k += 9) {
      const p0 = [pa[k], pa[k + 1], pa[k + 2]];
      const p1 = [pa[k + 3], pa[k + 4], pa[k + 5]];
      const p2 = [pa[k + 6], pa[k + 7], pa[k + 8]];
      const n = norm(cross(sub(p1, p0), sub(p2, p0)));
      const c = cStipe.map((x) => x * 0.8);
      tri(p0, p1, p2, n, n, n, c, c, c, 0, 0, 0);
    }
    g.dispose();
  }

  for (let f = 0; f < fronds; f++) {
    const full = f < Math.max(1, fronds - 1) || rng.next() < 0.5;
    const H = full ? rng.range(30, 34.5) : rng.range(7, 17);
    const a0 = rng.range(0, Math.PI * 2);
    const foot = [Math.cos(a0) * rng.range(0.05, 0.3), 0.1, Math.sin(a0) * rng.range(0.05, 0.3)];
    const ph = rng.range(0, 10);
    const lean = [rng.range(-0.025, 0.025), rng.range(-0.025, 0.025)];
    const centre = (y) => [foot[0] + lean[0] * y + Math.sin(y * 0.21 + ph) * 0.18, y, foot[2] + lean[1] * y + Math.cos(y * 0.17 + ph * 1.3) * 0.18];
    // stipe
    const n = Math.ceil(H / 1.2);
    const sides = 3;
    const scol = mix3(cStipe, cMid, 0.2);
    for (let i = 0; i < n; i++) {
      const c0 = centre((i / n) * H);
      const c1 = centre(((i + 1) / n) * H);
      const r0 = 0.04;
      for (let s = 0; s < sides; s++) {
        const t0 = (s / sides) * Math.PI * 2;
        const t1 = ((s + 1) / sides) * Math.PI * 2;
        const d0 = [Math.cos(t0), 0, Math.sin(t0)];
        const d1 = [Math.cos(t1), 0, Math.sin(t1)];
        const a = add(c0, d0, r0);
        const b = add(c0, d1, r0);
        const c = add(c1, d1, r0);
        const d = add(c1, d0, r0);
        tri(a, c, b, d0, d1, d1, scol, scol, scol, 0, 0, 0);
        tri(a, d, c, d0, d0, d1, scol, scol, scol, 0, 0, 0);
      }
    }
    // bladders and blades; each frond has its own cast (olive, amber or brown-gold) and blade size
    let az = rng.range(0, Math.PI * 2);
    const tint = rng.range(0.85, 1.15);
    const cast = HUES[Math.floor(rng.next() * HUES.length)];
    const wide = rng.range(0.7, 1.35);
    const fcol = (c) => [c[0] * cast[0], c[1] * cast[1], c[2] * cast[2]];
    for (let y = rng.range(0.8, 1.6); y < H - 0.3; y += spacing * rng.range(0.7, 1.3) * (y > SURF - 3 && y < SURF + 8 ? 0.7 : 1)) {
      az += Math.PI * rng.range(0.55, 1.45); // roughly alternate sides, slowly spiralling
      const c = centre(y);
      const out = [Math.cos(az), 0, Math.sin(az)];
      const b = add(c, out, 0.07);
      // bladder: a small three-sided spindle
      {
        const up = norm([out[0] * 0.8, 1, out[2] * 0.8]);
        const s1 = norm(cross(up, [0, 0, 1]));
        const s2 = cross(up, s1);
        const top = add(b, up, 0.15);
        const bot = add(b, up, -0.07);
        const ring = [0, 1, 2].map((k) => {
          const a = (k / 3) * Math.PI * 2;
          const d = add(s1.map((x) => x * Math.cos(a)), s2, Math.sin(a));
          return [add(b, d, 0.065), d];
        });
        const col = fcol(mix3(cMid, cTip, 0.7)).map((k) => k * 1.15 * tint);
        const down = up.map((x) => -x);
        for (let k = 0; k < 3; k++) {
          const [p0, n0] = ring[k];
          const [p1, n1] = ring[(k + 1) % 3];
          tri(p0, p1, top, n0, n1, up, col, col, col, 0.1, 0.1, 0.1);
        }
        tri(ring[1][0], ring[0][0], bot, down, down, down, col, col, col, 0.1, 0.1, 0.1);
      }
      // blade: a wrinkled, wavy ribbon that rises up and out from the bladder, then curls over;
      // widest a third of the way along, ruffled along both edges
      const L = rng.range(1.1, 2.4) * (y > SURF - 2 ? 1.2 : 1) * (0.85 + 0.15 * wide);
      const W = rng.range(0.13, 0.3) * wide;
      const bt = rng.range(0.88, 1.12);
      const elev = rng.range(0.95, 1.4);
      const curl = rng.range(-0.4, 0.4);
      const wav = rng.range(0, 6.28);
      const d = norm([out[0] * Math.cos(elev), Math.sin(elev), out[2] * Math.cos(elev)]);
      const e = norm(cross(d, [0, 1, 0]));
      const nb = norm(cross(e, d));
      const nl = norm(add(nb, e, -0.45));
      const nr = norm(add(nb, e, 0.45));
      const rows = [];
      for (let j = 0; j <= segs; j++) {
        const s = j / segs;
        let p = add(b, d, L * s);
        p = add(p, out, 0.18 * L * s * s);
        p = add(p, e, curl * L * s * s + Math.sin(s * 5.5 + wav) * 0.1 * s);
        p = add(p, nb, Math.sin(s * 4.0 + wav * 1.7) * 0.08 * s);
        p[1] -= 0.3 * L * s * s * (1 - elev * 0.4);
        const w = W * smoothstep(0, 0.22, s) * (1 - Math.pow(s, 2.2) * 0.8) + 0.01;
        const ruff = Math.sin(s * L * 9 + az * 3) * 0.07 * smoothstep(0.05, 0.3, s);
        const col = fcol(s < 0.5 ? mix3(cStipe, cMid, s * 2) : mix3(cMid, cTip, (s - 0.5) * 2)).map((k) => k * tint * bt);
        rows.push({ left: add(add(p, e, -w), nb, ruff), mid: add(p, nb, 0.02), right: add(add(p, e, w), nb, ruff * 0.7), col, s });
      }
      for (let j = 0; j < segs; j++) {
        const A = rows[j];
        const B = rows[j + 1];
        tri(A.left, B.left, A.mid, nl, nl, nb, A.col, B.col, A.col, A.s, B.s, A.s);
        tri(A.mid, B.left, B.mid, nb, nl, nb, A.col, B.col, B.col, A.s, B.s, B.s);
        tri(A.mid, B.mid, A.right, nb, nb, nr, A.col, B.col, A.col, A.s, B.s, A.s);
        tri(A.right, B.mid, B.right, nr, nb, nr, A.col, B.col, B.col, A.s, B.s, B.s);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute('aFlex', new THREE.Float32BufferAttribute(F, 1));
  g.computeBoundingSphere();
  return g;
}

function kelpMaterial(atmo, u) {
  return new THREE.ShaderMaterial({
    name: 'Kelp',
    uniforms: { ...atmo.uniforms, ...u },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute float aFlex;
      uniform float uTime;
      uniform float uSurf;
      uniform vec2 uSurge;
      varying vec3 vColor;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vN;
      varying float vFlex;
      varying float vCanopy;
      void main() {
        vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        float h = max(w.y - base.y, 0.0);
        float ph = dot(base.xz, vec2(0.043, 0.031)) * 6.0;
        float bend = clamp(h / 22.0, 0.0, 1.3);
        bend = bend * bend * (1.6 - 0.6 * bend);
        vec2 across = vec2(-uSurge.y, uSurge.x);
        // a slow surge travels up each stalk, so the forest leans and comes back in long waves
        float s1 = sin(uTime * 0.33 + ph - h * 0.07) * 0.75 + sin(uTime * 0.19 + ph * 1.7 + 2.0 - h * 0.045) * 0.25;
        float s2 = sin(uTime * 0.23 + ph * 2.3 - h * 0.05);
        w.xz += (uSurge * s1 * 1.6 + across * s2 * 0.55) * bend;
        // blades flutter in the flow, more towards their tips
        float fl = aFlex * aFlex;
        w.xz += uSurge * fl * 0.5;
        w.xyz += vec3(uSurge.x + across.x * 0.5, 0.25, uSurge.y + across.y * 0.5) * fl * 0.16 * sin(uTime * 1.4 + h * 0.8 + ph * 3.0);
        // whatever reaches the surface lies out along it
        float lid = uSurf - 0.35;
        float over = w.y - lid;
        float canopy = 0.0;
        if (over > 0.0) {
          float a = ph * 1.7 + 0.6 * sin(uTime * 0.05 + ph);
          vec2 fd = uSurge * 0.7 + vec2(cos(a), sin(a)) * 0.75;
          fd /= max(length(fd), 1e-3);
          w.xz += fd * over * 0.92 + across * sin(over * 0.4 + uTime * 0.3 + ph) * 0.4 * min(over, 3.0);
          w.y = lid - min(over, 4.0) * 0.06 - 0.18 * sin(over * 0.9 + uTime * 0.8 + ph) * smoothstep(0.0, 2.0, over);
          canopy = smoothstep(0.0, 1.5, over);
        }
        vCanopy = canopy;
        vec3 n0 = mat3(modelMatrix) * mat3(instanceMatrix) * normal;
        vN = mix(n0 / max(length(n0), 1e-4), vec3(0.0, -1.0, 0.0), canopy * 0.7);
        vColor = color;
        vFlex = aFlex;
        vWorld = w.xyz;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      CAUSTIC_GLSL +
      WATER_FOG_GLSL +
      /* glsl */ `
      uniform float uSurf;
      uniform vec3 uLight;
      uniform vec3 uAmb;
      uniform vec3 uGlow;
      varying vec3 vColor;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vN;
      varying float vFlex;
      varying float vCanopy;
      void main() {
        vec3 V = cameraPosition - vWorld;
        V /= max(length(V), 1e-4);
        vec3 N = vN / max(length(vN), 1e-4);
        if (dot(N, V) < 0.0) N = -N;
        float depth = max(uSurf - vWorld.y, 0.0);
        float att = exp(-depth * 0.045);
        float diff = max(dot(N, uLight), 0.0);
        // thin blades glow when the light comes through them towards you
        float through = pow(max(dot(-V, uLight), 0.0), 2.0) * (0.35 + 0.65 * smoothstep(0.0, 0.4, vFlex));
        float caus = kelpCaustics(vWorld) * (0.4 + 0.6 * diff);
        // fine lengthwise streaks on the blades
        float streak = 0.8 + 0.25 * dsNoise(vec2(vFlex * 9.0, vWorld.y * 0.7 + vWorld.x * 3.0)) + 0.25 * dsNoise(vWorld.xz * 9.0 + vWorld.y * 7.0) * step(0.05, vFlex);
        vec3 col = vColor * streak * (uAmb * (0.65 + 0.25 * N.y) + uSunColor * att * (0.6 * diff + 0.35 * caus))
          + uGlow * vColor * through * att * 2.6 + uGlow * vColor * vCanopy * 0.5;
        gl_FragColor = vec4(waterFog(max(col, 0.0), vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------
// The far forest: flat cards that turn about their own upright axis to face you, each painting two
// or three kelp stalks with blades in the fragment shader. Hundreds of them cost a few thousand
// triangles and fill the water with layer on layer of stalks fading into the distance.

function createKelpCards(atmo, list, u) {
  const quad = new THREE.PlaneGeometry(1, 1);
  quad.translate(0, 0.5, 0);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('uv', quad.attributes.uv);
  const a0 = new Float32Array(list.length * 4);
  const a1 = new Float32Array(list.length * 4);
  list.forEach((c, i) => {
    a0.set([c.x, c.y, c.z, c.h], i * 4);
    a1.set([c.w, c.seed, c.tone, c.hue], i * 4);
  });
  g.setAttribute('aCard', new THREE.InstancedBufferAttribute(a0, 4));
  g.setAttribute('aInfo', new THREE.InstancedBufferAttribute(a1, 4));
  g.instanceCount = list.length;
  const material = new THREE.ShaderMaterial({
    name: 'KelpCards',
    uniforms: { ...atmo.uniforms, ...u },
    vertexShader: /* glsl */ `
      attribute vec4 aCard;
      attribute vec4 aInfo;
      uniform float uTime;
      uniform float uSurf;
      uniform vec2 uSurge;
      varying vec2 vXY;
      flat varying vec4 vInfo;
      varying vec3 vViewPos;
      varying vec3 vWorld;
      flat varying float vH;
      void main() {
        vec3 base = aCard.xyz;
        float H = aCard.w;
        vec3 toCam = cameraPosition - base;
        vec2 f = normalize(toCam.xz + vec2(1e-4, 0.0));
        vec3 right = vec3(-f.y, 0.0, f.x);
        float y = position.y * H;
        vec3 w = base + right * position.x * aInfo.x + vec3(0.0, y, 0.0);
        float ph = dot(base.xz, vec2(0.043, 0.031)) * 6.0;
        float bend = clamp(y / 22.0, 0.0, 1.3);
        bend = bend * bend * (1.6 - 0.6 * bend);
        vec2 across = vec2(-uSurge.y, uSurge.x);
        float s1 = sin(uTime * 0.33 + ph - y * 0.07) * 0.75 + sin(uTime * 0.19 + ph * 1.7 + 2.0 - y * 0.045) * 0.25;
        float s2 = sin(uTime * 0.23 + ph * 2.3 - y * 0.05);
        w.xz += (uSurge * s1 * 1.6 + across * s2 * 0.55) * bend;
        vXY = vec2(position.x * aInfo.x, y);
        vInfo = aInfo;
        vH = H;
        vWorld = w;
        vec4 mv = viewMatrix * vec4(w, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      WATER_FOG_GLSL +
      /* glsl */ `
      uniform vec3 uLight;
      uniform vec3 uAmb;
      uniform vec3 uGlow;
      uniform vec3 uKelpA;
      uniform vec3 uKelpB;
      uniform float uSurf;
      uniform float uPixK;
      varying vec2 vXY;
      flat varying vec4 vInfo;
      varying vec3 vViewPos;
      varying vec3 vWorld;
      flat varying float vH;
      vec2 uPix;
      float h11(float x) { return fract(sin(x * 127.1) * 43758.5453); }
      // one blade sprouting from a stalk at local height 0, rising out to one side
      float blade(float dx, float dy, float L) {
        float t = dx / L;
        if (t <= 0.0 || t >= 1.0) return 0.0;
        float cy = t * L * 0.55 + 0.05 * sin(t * 6.0);
        float th = 0.17 * sin(3.14159 * pow(t, 0.6)) + 0.012;
        float d = abs(dy - cy) - max(th, uPix.y * 0.5);
        return 1.0 - smoothstep(-uPix.y, uPix.y, d);
      }
      void main() {
        float X = vXY.x;
        float Y = vXY.y;
        // never thinner than about a pixel, so the far stalks read as lines, not dots
        uPix = vec2(length(vViewPos) * uPixK * 0.75);
        float seed = vInfo.y;
        float hit = 0.0;
        float tip = 0.0;
        for (int k = 0; k < 3; k++) {
          float sk = seed + float(k) * 7.31;
          float xk = (h11(sk) - 0.5) * vInfo.x * 0.55 + 0.25 * sin(Y * 0.18 + sk * 3.0);
          float top = vH * (0.45 + 0.55 * step(0.25, h11(sk + 1.7)));
          if (Y > top) continue;
          float dx = X - xk;
          hit = max(hit, 1.0 - smoothstep(-uPix.x, uPix.x, abs(dx) - max(0.05, uPix.x * 0.5)));
          float sp = 1.1 + 0.4 * h11(sk + 3.3);
          float cell = floor(Y / sp + sk);
          for (int j = 0; j < 2; j++) {
            float c = cell - float(j);
            float side = mod(c, 2.0) * 2.0 - 1.0;
            float yl = Y - (c - sk) * sp;
            float L = 1.0 + 1.0 * h11(c * 1.13 + sk);
            float b = blade(dx * side, yl, L) * smoothstep(-0.05, 0.05, yl);
            hit = max(hit, b);
            tip = max(tip, b * clamp(dx * side / L, 0.0, 1.0));
          }
        }
        // the canopy: fronds lying along the underside of the surface
        float over = Y - (vH - 1.2);
        if (over > 0.0) {
          float e = X / (vInfo.x * 0.5);
          for (int k = 0; k < 2; k++) {
            float yy = vH - 0.35 - float(k) * 0.45 + 0.25 * sin(X * 1.7 + seed * 3.0 + float(k) * 2.0);
            float d = abs(Y - yy) - 0.07 - uPix.y * 0.5;
            hit = max(hit, (1.0 - smoothstep(-uPix.y, uPix.y, d)) * (1.0 - smoothstep(0.6, 0.95, abs(e))));
          }
        }
        if (hit < 0.5) discard;
        vec3 kelp = mix(uKelpA, uKelpB, vInfo.w) * vInfo.z;
        float depth = max(uSurf - vWorld.y, 0.0);
        float att = exp(-depth * 0.045);
        vec3 V = normalize(cameraPosition - vWorld);
        float through = pow(max(dot(-V, uLight), 0.0), 2.0);
        vec3 col = kelp * (uAmb * (0.55 + 0.25 * tip) + uSunColor * att * 0.35) + uGlow * kelp * through * att * (1.2 + 1.6 * tip);
        gl_FragColor = vec4(waterFog(max(col, 0.0), vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// The underside of the sea surface. Inside Snell's window (about 49 degrees round straight up)
// you see the sky through rippling water; outside it the surface mirrors the dim water below.

function createSurface(atmo, windowCol, deepCol, moon) {
  const material = new THREE.ShaderMaterial({
    name: 'KelpSurface',
    uniforms: { ...atmo.uniforms, uWindow: { value: windowCol }, uDeep: { value: deepCol }, uMoonish: { value: moon ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      WATER_FOG_GLSL +
      /* glsl */ `
      uniform vec3 uWindow;
      uniform vec3 uDeep;
      uniform float uMoonish;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec3 rd = vWorld - cameraPosition;
        rd /= max(length(rd), 1e-4);
        float t = uTime;
        vec2 q = vWorld.xz * 0.14;
        float n1 = dsNoise(q + vec2(t * 0.2, t * 0.08));
        float n2 = dsNoise(q * 2.6 + vec2(-t * 0.29, t * 0.22) + 7.0);
        float n3 = dsNoise(q * 6.5 + vec2(t * 0.4, -t * 0.35) + 3.0);
        float h = n1 * 0.6 + n2 * 0.3 + n3 * 0.1;
        float seam = pow(max(1.0 - abs(h * 2.0 - 1.0), 0.0), 7.0);
        float edge = 0.66 + (h - 0.5) * 0.16;
        float inWindow = smoothstep(edge - 0.06, edge + 0.08, rd.y);
        vec3 sunU = vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, uSunDir.y + 0.3, 0.0);
        sunU /= max(length(sunU), 1e-4);
        float sd = max(dot(rd, sunU), 0.0);
        // the window holds the sky: brighter towards its middle, with a hot spot where the sun is
        float centre = smoothstep(edge, 1.0, rd.y);
        vec3 sky = uWindow * (0.7 + 0.45 * h) * (0.75 + 0.35 * centre);
        sky += uSunColor * (pow(sd, 14.0) * 1.2 + pow(sd, 160.0) * mix(6.0, 2.0, uMoonish)) * (0.7 + 0.6 * h);
        // at night the moon itself, broken up by the ripples into a wobbling disc with a halo
        if (uMoonish > 0.5) {
          vec3 rr = normalize(rd + vec3(n2 - 0.5, 0.0, n3 - 0.5) * 0.03);
          float md = dot(rr, sunU);
          sky += uSunColor * (smoothstep(0.9988, 0.9993, md) * 5.0 + pow(max(md, 0.0), 40.0) * 0.9 + pow(max(md, 0.0), 6.0) * 0.25);
        }
        vec3 col = mix(uDeep * (0.6 + 0.6 * h), sky, inWindow) + uSunColor * seam * mix(0.025, 0.45, inWindow);
        // a bright ring right at the window's rim
        float rim = (rd.y - edge) * 22.0;
        col += uWindow * 0.25 * exp(-rim * rim);
        gl_FragColor = vec4(waterFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(900, 900, 1, 1), material);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.y = SURF;
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.x = camera.position.x;
    mesh.position.z = camera.position.z;
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// Soft shafts of light hanging from the surface, always turned to face you. One merged mesh: each
// shaft is a quad whose corners know its top, bottom and width.
function createShafts(atmo, list, tint, strength) {
  const n = list.length;
  const pos = new Float32Array(n * 6 * 3);
  const top = new Float32Array(n * 6 * 3);
  const bot = new Float32Array(n * 6 * 3);
  const info = new Float32Array(n * 6 * 2);
  const corners = [
    [-0.5, 0],
    [0.5, 0],
    [0.5, 1],
    [-0.5, 0],
    [0.5, 1],
    [-0.5, 1],
  ];
  list.forEach((s, i) => {
    corners.forEach(([x, y], k) => {
      const j = i * 6 + k;
      pos.set([x, y, 0], j * 3);
      top.set(s.top.toArray(), j * 3);
      bot.set(s.bottom.toArray(), j * 3);
      info.set([s.width, s.seed], j * 2);
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTop', new THREE.BufferAttribute(top, 3));
  g.setAttribute('aBot', new THREE.BufferAttribute(bot, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 2));
  const material = new THREE.ShaderMaterial({
    name: 'KelpShafts',
    uniforms: { uTime: atmo.uniforms.uTime, uFogDensity: atmo.uniforms.uFogDensity, uTint: { value: new THREE.Color(tint) }, uStrength: { value: strength } },
    vertexShader: /* glsl */ `
      attribute vec3 aTop;
      attribute vec3 aBot;
      attribute vec2 aInfo;
      varying float vT;
      varying float vS;
      varying float vDist;
      varying float vSeed;
      void main() {
        vT = position.y;
        vS = position.x * 2.0;
        vSeed = aInfo.y;
        vec3 p = mix(aBot, aTop, vT);
        vec3 axis = aTop - aBot;
        vec3 side = cross(axis, cameraPosition - p);
        side /= max(length(side), 1e-4);
        vec3 w = p + side * position.x * aInfo.x * mix(0.6, 1.4, vT);
        vec4 mv = viewMatrix * vec4(w, 1.0);
        vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uFogDensity;
      uniform vec3 uTint;
      uniform float uStrength;
      varying float vT;
      varying float vS;
      varying float vDist;
      varying float vSeed;
      void main() {
        float across = 1.0 - abs(vS);
        across *= across;
        float along = smoothstep(0.0, 0.55, vT) * (1.0 - smoothstep(0.9, 1.0, vT));
        float flicker = 0.5 + 0.5 * sin(uTime * (0.3 + 0.25 * fract(vSeed * 7.13)) + vSeed * 31.0);
        flicker *= 0.75 + 0.25 * sin(uTime * 1.7 + vSeed * 11.0 + vS * 3.0);
        float fade = exp(-vDist * uFogDensity * 0.6) * smoothstep(2.0, 10.0, vDist);
        gl_FragColor = vec4(uTint * across * along * flicker * fade * 0.16 * uStrength, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Small parts: a fish (facing +Z, one unit long), a sea urchin, a starfish, algae, an otter.

function fishGeometry(back, belly, { stripe = null, deep = 0.42, fin = 0.25 } = {}) {
  const body = new THREE.SphereGeometry(0.5, 7, 5);
  body.scale(0.22, deep, 1);
  const tail = new THREE.ConeGeometry(0.24, 0.34, 4, 1);
  tail.rotateX(Math.PI / 2);
  tail.scale(0.18, 1, 1);
  tail.translate(0, 0, -0.6);
  const dorsal = new THREE.ConeGeometry(fin, 0.3, 3, 1);
  dorsal.scale(0.1, 1, 1.4);
  dorsal.translate(0, deep * 0.55, -0.05);
  const parts = [body, tail, dorsal].map((g) => {
    const o = g.toNonIndexed();
    g.dispose();
    o.deleteAttribute('uv');
    return paint(o, (x, y, z) => {
      let c = mix3(lin(belly), lin(back), smoothstep(-0.06, 0.1, y));
      if (stripe && Math.abs(y) < 0.03 && z > -0.45) c = lin(stripe);
      if (z > 0.38 && Math.abs(y) < 0.05 && Math.abs(x) > 0.07) c = [0.02, 0.02, 0.02]; // eye
      return c;
    });
  });
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

function urchinGeometry(rng, light, colors) {
  const parts = [];
  const core = new THREE.IcosahedronGeometry(0.5, 1);
  core.scale(1, 0.7, 1);
  core.deleteAttribute('uv');
  parts.push(paint(core, () => lin(colors[0], 0.8)));
  const n = 22;
  for (let i = 0; i < n; i++) {
    // spines spread evenly over the upper dome
    const y = 1 - (i / (n - 1)) * 1.15;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996;
    const d = new THREE.Vector3(Math.cos(a) * r, Math.max(y, -0.15), Math.sin(a) * r).normalize();
    const len = rng.range(0.45, 0.65);
    const cone = new THREE.ConeGeometry(0.035, len, 3, 1, true);
    cone.translate(0, len / 2, 0);
    cone.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d));
    cone.translate(d.x * 0.42, d.y * 0.3, d.z * 0.42);
    const o = cone.toNonIndexed();
    cone.dispose();
    o.deleteAttribute('uv');
    parts.push(paint(o, (x, yy, z) => mix3(lin(colors[0]), lin(colors[1]), smoothstep(0.4, 0.9, Math.hypot(x, yy, z)))));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.2 });
}

function starfishGeometry(light, colors) {
  const shape = new THREE.Shape();
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? 0.5 : 0.17;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  const g0 = new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2, curveSegments: 1 });
  g0.rotateX(-Math.PI / 2);
  const g = g0.index ? g0.toNonIndexed() : g0;
  if (g !== g0) g0.dispose();
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  paint(g, (x, y, z) => mix3(lin(colors[0]), lin(colors[1]), smoothstep(0.1, 0.45, Math.hypot(x, z))));
  return bakeLight(g, light, { translucency: 0.1 });
}

// A sea anemone: a short column with a crown of plump tentacles curling up and out.
function anemoneGeometry(rng, light, [colBase, colTip]) {
  const parts = [];
  const col = new THREE.CylinderGeometry(0.32, 0.4, 0.5, 9, 1, true);
  col.translate(0, 0.25, 0);
  const disc = new THREE.CircleGeometry(0.33, 9);
  disc.rotateX(-Math.PI / 2);
  disc.translate(0, 0.5, 0);
  for (const g of [col, disc]) {
    const o = g.toNonIndexed();
    g.dispose();
    o.deleteAttribute('uv');
    parts.push(paint(o, () => lin(colBase, 0.8)));
  }
  const n = 22;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rng.range(-0.1, 0.1);
    const r = i % 2 ? 0.28 : 0.18;
    const len = rng.range(0.35, 0.55);
    const cone = new THREE.ConeGeometry(0.05, len, 3, 2, true);
    cone.translate(0, len / 2, 0);
    const pos = cone.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const t = pos.getY(v) / len;
      pos.setZ(v, pos.getZ(v) + t * t * 0.25); // curl outwards
    }
    cone.rotateX(0.5 + (i % 2) * 0.35);
    cone.rotateY(-a + Math.PI / 2);
    cone.translate(Math.cos(a) * r, 0.48, Math.sin(a) * r);
    const o = cone.toNonIndexed();
    cone.dispose();
    o.deleteAttribute('uv');
    parts.push(paint(o, (x, y) => mix3(lin(colBase), lin(colTip, 1.3), smoothstep(0.5, 0.85, y))));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  g.computeVertexNormals();
  return bakeLight(g, light, { translucency: 0.5 });
}

// A tuft of algae blades from one foot.
function tuftGeometry(rng, light, { blades, width, height, lean, colors: [base, tip], segments = 4 }) {
  const parts = [];
  for (let i = 0; i < blades; i++) {
    const h = rng.range(height[0], height[1]);
    const g = new THREE.PlaneGeometry(width, h, 1, segments);
    const pos = g.attributes.position;
    const bend = rng.range(lean[0], lean[1]);
    for (let v = 0; v < pos.count; v++) {
      const t = pos.getY(v) / h + 0.5;
      pos.setX(v, pos.getX(v) * (1 - t * 0.6) + Math.sin(t * 9 + i) * 0.02);
      pos.setY(v, t * h * (1 - bend * t * 0.4));
      pos.setZ(v, bend * t * t * h);
    }
    g.rotateY(rng.range(0, Math.PI * 2));
    g.translate(rng.range(-0.12, 0.12), 0, rng.range(-0.12, 0.12));
    g.computeVertexNormals();
    const o = g.toNonIndexed();
    g.dispose();
    o.deleteAttribute('uv');
    parts.push(paint(o, (x, y) => mix3(lin(base), lin(tip), smoothstep(0, height[1], y))));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.5 });
}

// A sea otter floating on its back, about 1.3 m nose to tail, head towards +Z. Seen from below it
// is a dark shape against the bright surface: paws folded on its chest, feet and tail poking out.
function otterGeometry(fur) {
  const parts = [];
  const blob = (r, sx, sy, sz, x, y, z, rx = 0) => {
    const g = new THREE.SphereGeometry(r, 14, 9);
    g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    const o = g.toNonIndexed();
    g.dispose();
    o.deleteAttribute('uv');
    parts.push(o);
  };
  blob(0.5, 0.4, 0.28, 0.95, 0, 0, -0.05); // body
  blob(0.5, 0.38, 0.28, 0.5, 0, 0.02, 0.4); // chest
  blob(0.19, 1.0, 0.85, 0.95, 0, 0.1, 0.72); // head, tipped up out of the water
  blob(0.085, 1.1, 0.8, 1.0, 0, 0.1, 0.88); // muzzle
  for (const s of [-1, 1]) {
    blob(0.03, 1, 1, 1, s * 0.15, 0.2, 0.7); // ears
    blob(0.07, 1.0, 0.7, 1.5, s * 0.13, 0.18, 0.44, -0.6); // forepaws folded on the chest
    const g = new THREE.SphereGeometry(0.13, 12, 8); // hind flippers, splayed out in a V
    g.scale(1.0, 0.3, 1.7);
    g.rotateY(s * 0.55);
    g.translate(s * 0.22, 0.1, -0.62);
    const o = g.toNonIndexed();
    g.dispose();
    o.deleteAttribute('uv');
    parts.push(o);
  }
  blob(0.12, 0.85, 0.35, 2.8, 0, 0.0, -0.78); // flat tail
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  paint(g, (x, y) => mix3(lin(fur), lin(fur, 1.8), smoothstep(0.05, 0.25, y)));
  return g;
}

// A glowing jelly, about a metre tall: a pulsing bell with a scalloped rim, four frilly oral arms
// and long trailing tentacles. aPart: 0 bell, 1 arm or tentacle; aAlong: 0 at the bell, 1 at the tip.
function jellyGeometry() {
  const P = [];
  const part = [];
  const along = [];
  const push = (p, k, a) => {
    P.push(...p);
    part.push(k);
    along.push(a);
  };
  const segU = 14;
  const segV = 6;
  const bell = (u, v) => {
    const a = (u / segU) * Math.PI * 2;
    const t = v / segV; // 0 top, 1 rim
    const r = 0.5 * Math.sin(t * Math.PI * 0.55) * (1 + 0.06 * Math.sin(a * 8) * t);
    const y = 0.42 * Math.cos(t * Math.PI * 0.55) - 0.05 * t;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  for (let v = 0; v < segV; v++)
    for (let u = 0; u < segU; u++) {
      const a = bell(u, v);
      const b = bell(u + 1, v);
      const c = bell(u + 1, v + 1);
      const d = bell(u, v + 1);
      const ta = v / segV;
      const tb = (v + 1) / segV;
      push(a, 0, ta), push(c, 0, tb), push(b, 0, ta);
      push(a, 0, ta), push(d, 0, tb), push(c, 0, tb);
    }
  // ribbons hanging below the bell: [count, radius, length, width]
  const ribbons = [
    [4, 0.08, 1.1, 0.09],
    [10, 0.45, 2.2, 0.02],
  ];
  for (const [count, rad, len, wid] of ribbons) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + 0.3;
      const x0 = Math.cos(a) * rad;
      const z0 = Math.sin(a) * rad;
      const ex = -Math.sin(a) * wid;
      const ez = Math.cos(a) * wid;
      const n = 8;
      for (let j = 0; j < n; j++) {
        const t0 = j / n;
        const t1 = (j + 1) / n;
        const y0 = -0.05 - t0 * len;
        const y1 = -0.05 - t1 * len;
        const w0 = 1 - t0 * 0.7;
        const w1 = 1 - t1 * 0.7;
        const A = [x0 - ex * w0, y0, z0 - ez * w0];
        const B = [x0 + ex * w0, y0, z0 + ez * w0];
        const C = [x0 + ex * w1, y1, z0 + ez * w1];
        const D = [x0 - ex * w1, y1, z0 - ez * w1];
        push(A, 1, t0), push(B, 1, t0), push(C, 1, t1);
        push(A, 1, t0), push(C, 1, t1), push(D, 1, t1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  return g;
}

function jellyMaterial(atmo, colorA, colorB) {
  return new THREE.ShaderMaterial({
    name: 'KelpJelly',
    uniforms: { uTime: atmo.uniforms.uTime, uFogDensity: atmo.uniforms.uFogDensity, uA: { value: colorA }, uB: { value: colorB } },
    vertexShader: /* glsl */ `
      attribute float aPart;
      attribute float aAlong;
      uniform float uTime;
      varying float vPart;
      varying float vAlong;
      varying float vRim;
      varying float vDist;
      varying float vPulse;
      void main() {
        vec3 base = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float ph = fract(dot(base, vec3(0.137, 0.271, 0.191))) * 6.283;
        float pulse = 0.5 + 0.5 * sin(uTime * 1.3 + ph);
        vec3 p = position;
        if (aPart < 0.5) {
          // the bell squeezes in at the rim and stretches up, then relaxes
          float k = aAlong * aAlong;
          p.xz *= 1.0 - 0.18 * pulse * k;
          p.y += 0.06 * pulse * (1.0 - aAlong);
        } else {
          float lag = aAlong * 2.2;
          p.x += sin(uTime * 0.9 + ph - lag) * 0.18 * aAlong + sin(uTime * 1.7 + ph * 2.0 - lag * 2.0) * 0.05 * aAlong;
          p.z += cos(uTime * 0.7 + ph - lag) * 0.18 * aAlong;
          p.xz *= 1.0 - 0.15 * pulse * (1.0 - aAlong);
        }
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
        vec3 nrm = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * vec3(position.x, position.y * 0.4, position.z));
        vRim = 1.0 - abs(dot(nrm, normalize(-mv.xyz)));
        vPart = aPart;
        vAlong = aAlong;
        vDist = length(mv.xyz);
        vPulse = pulse;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uA;
      uniform vec3 uB;
      uniform float uFogDensity;
      varying float vPart;
      varying float vAlong;
      varying float vRim;
      varying float vDist;
      varying float vPulse;
      void main() {
        float fade = exp(-vDist * uFogDensity * 0.7) * smoothstep(1.5, 6.0, vDist);
        vec3 col;
        if (vPart < 0.5) {
          float rim = pow(clamp(vRim, 0.0, 1.0), 2.0);
          col = mix(uA, uB, vAlong) * (0.25 + 1.4 * rim + 0.5 * smoothstep(0.75, 1.0, vAlong)) * (0.8 + 0.4 * vPulse);
        } else {
          col = mix(uB, uA, vAlong) * (1.0 - vAlong * 0.85) * 0.7;
        }
        gl_FragColor = vec4(col * fade, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'kelp-forest',
  title: 'Kelp Forest',
  subtitle: 'Drifting through giant kelp, sunlight flickering down from far above',
  swatch: ['#1f5a46', '#d8b850'],
  seed: 7,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const moodName = rng.pick(['noon', 'overcast', 'sunset', 'night']);
    const M = MOODS[moodName];
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const sunAz = rng.range(-40, 40);
    const sunDir = sunDirection(sunAz, M.elev);
    // light under water: bent towards straight down
    const horiz = Math.hypot(sunDir.x, sunDir.z) / 1.33;
    const lightDir = new THREE.Vector3(sunDir.x / 1.33, Math.sqrt(1 - horiz * horiz), sunDir.z / 1.33).normalize();
    const ox = rng.range(0, 1000);

    atmo.set({
      zenith: M.zenith,
      horizon: M.horizon,
      ground: M.ground,
      skyCurve: 1.6,
      sunDir: lightDir,
      sunColor: M.sun,
      glow: [0.8, 3, 0, 1],
      horizonGlow: 0,
      fog: { density: M.fog, falloff: 0.0015, base: 0, tint: M.fogTint, noise: [0.15, 0.04, 0.3, 0.15] },
      clouds: { cover: 0 },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // the water all round, where nothing else covers it
    const sky = scene.children.find((o) => o.material?.name === 'Sky');
    if (sky) {
      sky.material.fragmentShader =
        NOISE_GLSL + ATMO_GLSL + WATER_FOG_GLSL + 'varying vec3 vDir;\nvoid main() { gl_FragColor = vec4(mix(waterColor(normalize(vDir)), uFogTint.rgb, uFogTint.a), 1.0); }';
    }
    scene.add(createSurface(atmo, new THREE.Color(...lin(M.window[0], M.window[1])), new THREE.Color(...lin(M.deep[0], M.deep[1])), moodName === 'night'));

    // The camera drifts round a long, uneven loop; the kelp stands everywhere except along it.
    const loopR = (a) => 27 + 6 * Math.sin(2 * a + 1.3) + 3 * Math.sin(3 * a + ox);
    const pathAt = (a) => [Math.cos(a) * loopR(a), Math.sin(a) * loopR(a) * 0.8];
    const PATH = [];
    for (let i = 0; i < 240; i++) PATH.push(pathAt((i / 240) * Math.PI * 2));
    const pathDist = (x, z) => {
      let d = 1e9;
      for (const [px, pz] of PATH) d = Math.min(d, (px - x) ** 2 + (pz - z) ** 2);
      return Math.sqrt(d);
    };
    const tangentAt = (a) => {
      const [x0, z0] = pathAt(a - 0.01);
      const [x1, z1] = pathAt(a + 0.01);
      const l = Math.hypot(x1 - x0, z1 - z0) || 1;
      return [(x1 - x0) / l, (z1 - z0) / l];
    };
    const speed = 0.0135; // radians of loop per second
    const camA0 = rng.range(0, Math.PI * 2);

    // Rocky reef floor: ledges and boulders, sand in the hollows.
    const height = (x, z) => {
      const ridge = Math.pow(ridged2(noise, x / 26 + ox, z / 26, 4), 1.6) * 3.2;
      const roll = fbm2(noise, x / 70 + ox, z / 70, 3) * 2.2;
      const lump = fbm2(noise, x / 7, z / 7 + ox, 3) * 0.6 + Math.pow(ridged2(noise, x / 3.5 - ox, z / 3.5, 2), 2) * 0.5;
      const d = pathDist(x, z);
      return ridge + roll + lump - 1.5 - 1.2 * (1 - smoothstep(2, 9, d));
    };
    const light = { sunDir: lightDir, sun: lin(M.sun[0], M.sun[1] * 0.75), sky: lin(M.amb[0], M.amb[1] * 1.2), ground: lin(M.amb[0], M.amb[1] * 0.35) };
    const terrain = buildTerrain({
      atmo,
      size: 170,
      segments: coarse ? 110 : 132,
      height,
      albedo: (x, z, h, nx, ny) => {
        const sandy = smoothstep(0.1, 0.55, noise.noise(x / 13 + ox, z / 13) * 0.6 + noise.noise(x / 4, z / 4 - ox) * 0.25 - h * 0.15);
        const g = noise.noise(x / 3.1 + ox, z / 3.1) * 0.5 + 0.5;
        let c = mix3([0.07, 0.065, 0.06], [0.3, 0.26, 0.2], g * g);
        // pink crusts of coralline algae and olive turf on the rock
        c = mix3(c, [0.6, 0.18, 0.28], smoothstep(0.5, 0.75, noise.noise(x / 2.3, z / 2.3 + ox * 2) * 0.5 + 0.5) * 0.85);
        c = mix3(c, [0.2, 0.24, 0.1], smoothstep(0.3, 0.9, ny) * smoothstep(0.45, 0.75, noise.noise(x / 5, z / 5 - ox) * 0.5 + 0.5) * 0.7);
        return mix3(c, [0.25, 0.23, 0.18], sandy * 0.75).map((k) => k * 0.3);
      },
      sunDir: lightDir,
      sun: lin(M.sun[0], M.sun[1] * 0.45),
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 5,
      shadowReach: 0.08,
      aoStrength: 0.12,
      aoRadius: 3,
    });
    waterLit(terrain.mesh.material, { caustic: moodName === 'overcast' ? 0.3 : 1, key: 'floor' });
    scene.add(terrain.mesh);

    // ---- kelp
    const surge = new THREE.Vector2(rng.range(-1, 1), rng.range(-1, 1)).normalize();
    const kelpMat = kelpMaterial(atmo, {
      uSurf: { value: SURF },
      uSurge: { value: surge },
      uLight: { value: lightDir },
      uAmb: { value: new THREE.Color(...lin(M.amb[0], M.amb[1])) },
      uGlow: { value: new THREE.Color(...lin(M.glow[0], M.glow[1])) },
    });
    const variants = [
      kelpClump(rng, { fronds: 3, spacing: 0.62, segs: 3, colors: M.kelp }),
      kelpClump(rng, { fronds: 4, spacing: 0.75, segs: 2, colors: M.kelp }),
      kelpClump(rng, { fronds: 2, spacing: 0.5, segs: 3, colors: M.kelp }),
      kelpClump(rng, { fronds: 2, spacing: 1.2, segs: 2, colors: M.kelp }), // for the far ones
    ];
    const spots = [];
    for (let tries = 0; tries < 4000 && spots.length < 86; tries++) {
      const x = rng.range(-80, 80);
      const z = rng.range(-72, 72);
      const d = pathDist(x, z);
      if (d < 4.2 || d > 30) continue;
      // thickest a few metres off the path, thinning out where the water hides everything anyway
      if (rng.next() > 1.15 - 0.7 * smoothstep(12, 30, d)) continue;
      if (spots.some((s) => (s[0] - x) ** 2 + (s[1] - z) ** 2 < (d < 15 ? 12 : 20))) continue;
      spots.push([x, z, d]);
    }
    const groups = [[], [], [], []];
    spots.forEach((s, i) => groups[s[2] > 17 ? 3 : i % 3].push(s));
    {
      const m4 = new THREE.Matrix4();
      const q4 = new THREE.Quaternion();
      const e4 = new THREE.Euler();
      const s4 = new THREE.Vector3();
      const p4 = new THREE.Vector3();
      variants.forEach((geo, gi) => {
        const list = groups[gi];
        if (!list.length) return;
        const mesh = new THREE.InstancedMesh(geo, kelpMat, list.length);
        list.forEach(([x, z], i) => {
          e4.set(0, rng.range(0, Math.PI * 2), 0);
          q4.setFromEuler(e4);
          const k = rng.range(0.92, 1.08);
          s4.set(k, rng.range(0.95, 1.05), k);
          p4.set(x, terrain.heightAt(x, z) - 0.1, z);
          m4.compose(p4, q4, s4);
          mesh.setMatrixAt(i, m4);
        });
        mesh.frustumCulled = false;
        scene.add(mesh);
      });
    }

    // ---- the far forest, layer on layer of painted stalks fading into the water
    {
      const cards = [];
      const want = coarse ? 260 : 420;
      for (let tries = 0; tries < 9000 && cards.length < want; tries++) {
        const x = rng.range(-120, 120);
        const z = rng.range(-110, 110);
        const d = pathDist(x, z);
        if (d < 15) continue;
        if (rng.next() > 0.45 + 0.55 * smoothstep(14, 32, d)) continue;
        if (spots.some((s) => (s[0] - x) ** 2 + (s[1] - z) ** 2 < 9)) continue;
        if (cards.some((c) => (c.x - x) ** 2 + (c.z - z) ** 2 < 6)) continue;
        const y = height(x, z) - 0.2;
        cards.push({ x, y, z, h: SURF - 0.3 - y, w: rng.range(2.6, 4.6), seed: rng.range(0, 100), tone: rng.range(0.75, 1.15), hue: rng.next() });
      }
      const kc = M.kelp.map((h) => lin(h));
      const mid = mix3(kc[0], kc[1], 0.6).map((k) => k * 0.85);
      const pixK = { value: 0.002 };
      addUpdater((t, cam, h) => {
        pixK.value = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / Math.max(h || 540, 1);
      });
      scene.add(
        createKelpCards(atmo, cards, {
          uPixK: pixK,
          uSurf: { value: SURF },
          uSurge: { value: surge },
          uLight: { value: lightDir },
          uAmb: kelpMat.uniforms.uAmb,
          uGlow: kelpMat.uniforms.uGlow,
          uKelpA: { value: new THREE.Color(mid[0] * HUES[0][0], mid[1] * HUES[0][1], mid[2] * HUES[0][2]) },
          uKelpB: { value: new THREE.Color(mid[0] * HUES[1][0], mid[1] * HUES[1][1], mid[2] * HUES[1][2]) },
        }),
      );
    }

    // ---- the floor's own life: boulders, algae tufts, urchins, starfish
    const area = [-70, 70, -62, 62];
    const lit = () => waterLit(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { caustic: 0.7, key: 'basic' });
    const add = (opts) => scene.add(scatterInstances({ rng, area, heightAt: terrain.heightAt, shade: (x, z) => 0.55 + 0.45 * terrain.shadowAt(x, z), ...opts }));
    add({
      geometry: boulder({ rng, noise, light, stone: lin('#7a6e60'), stoneDark: lin('#3a3530'), moss: lin('#8a3a4a'), mossFrom: 0.45, detail: 2, squash: 0.65, rough: 0.22, cuts: 5 }),
      material: lit('rock'),
      count: 150,
      accept: (x, z) => {
        const d = pathDist(x, z);
        return d > 2.6 && d < 26;
      },
      minScale: 1.2,
      maxScale: 3.4,
      sink: 0.25,
    });
    const swaying = (amount, speed, key) => waterLit(withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount, speed, height: 1, axis: [surge.x, surge.y], key }), { key });
    const tuftMat = swaying(0.18, 0.7, 'kelp-tuft');
    [['#4a1a18', '#b8483a'], ['#3e3a14', '#a49438'], ['#2a3a1a', '#7aa040']].forEach((cols, i) =>
      add({
        geometry: tuftGeometry(rng, light, { blades: 7, width: 0.1, height: [0.4, 0.9], lean: [-0.3, 0.4], colors: cols, segments: 3 }),
        material: tuftMat,
        count: 200,
        accept: (x, z) => pathDist(x, z) < 22 && noise.noise(x / 6 + i * 20, z / 6 + ox) > -0.1,
        minScale: 0.7,
        maxScale: 1.8,
        tilt: 0.2,
      }),
    );
    add({
      geometry: urchinGeometry(rng, light, ['#2a1030', '#8a4aa0']),
      material: lit('urchin'),
      count: 200,
      accept: (x, z) => pathDist(x, z) < 16 && noise.noise(x / 4 + 70, z / 4 + ox) > -0.1,
      minScale: 0.22,
      maxScale: 0.4,
      sink: 0.2,
      tilt: 0.3,
    });
    const starMat = lit('star');
    [['#c04a14', '#ff9a40'], ['#6a2a6a', '#d070b0']].forEach((cols, i) =>
      add({
        geometry: starfishGeometry(light, cols),
        material: starMat,
        count: 80,
        accept: (x, z) => pathDist(x, z) < 14 && terrain.normalAt(x, z)[1] > 0.6,
        minScale: 0.25,
        maxScale: 0.42,
        sink: 0.0,
        tilt: 0.35,
        aspect: [1, 1],
      }),
    );

    const anemoneMat = swaying(0.06, 0.9, 'anemone');
    [['#c03a5a', '#ffb0c8'], ['#d0702a', '#ffd090'], ['#b8b0a0', '#fff4e8']].forEach((cols, i) =>
      add({
        geometry: anemoneGeometry(rng, light, cols),
        material: anemoneMat,
        count: 45,
        accept: (x, z) => pathDist(x, z) < 12 && noise.noise(x / 5 - i * 30, z / 5 + ox) > 0.2,
        minScale: 0.25,
        maxScale: 0.45,
        sink: 0.05,
        tilt: 0.25,
      }),
    );

    // ---- light from above
    if (M.shafts > 0) {
      const list = [];
      for (let i = 0; i < 26; i++) {
        const [px, pz] = pathAt(rng.range(0, Math.PI * 2));
        const x = px + rng.range(-18, 18);
        const z = pz + rng.range(-18, 18);
        const bottom = new THREE.Vector3(x, terrain.heightAt(x, z) - 1, z);
        const top = bottom.clone().addScaledVector(lightDir, (SURF + 0.5 - bottom.y) / lightDir.y);
        list.push({ top, bottom, width: rng.range(1.5, 4.5), seed: rng.next() * 100 });
      }
      scene.add(createShafts(atmo, list, M.shaftTint, M.shafts));
    }

    // ---- the sardine school: hundreds of silver fish turning as one, the turn rippling back
    // through the school, flanks flashing as they catch the light
    {
      const count = coarse ? 420 : 620;
      const geo = fishGeometry('#2a4656', '#b8c8cc', { deep: 0.3, fin: 0.16 });
      const mat = waterLit(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { key: 'basic' });
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.frustumCulled = false;
      const fish = [];
      for (let i = 0; i < count; i++) {
        // a lens-shaped school, denser in the middle
        const r = Math.cbrt(rng.next());
        const th = rng.range(0, Math.PI * 2);
        const u = rng.range(-1, 1);
        const sq = Math.sqrt(1 - u * u);
        fish.push({ o: new THREE.Vector3(sq * Math.cos(th) * r * 3.2, u * r * 1.7, sq * Math.sin(th) * r * 5.5), k: rng.range(0.85, 1.15), ph: rng.range(0, 6.28) });
      }
      const ahead = rng.range(0.28, 0.4);
      const centre = (t, out) => {
        const a = camA0 + t * speed + ahead + 0.05 * Math.sin(t * 0.05);
        const [px, pz] = pathAt(a);
        const [tx, tz] = tangentAt(a);
        // wheels round in slow loops beside the path, rising and falling
        const w = t * 0.11;
        const side = 6 * Math.sin(w) + 2 * Math.sin(w * 2.7);
        return out.set(px - tz * side + Math.cos(w * 1.3) * 4, 11.5 + 3.5 * Math.sin(w * 0.8 + 1) + Math.sin(w * 2.1) * 1.2, pz + tx * side + Math.sin(w * 1.3) * 4);
      };
      const c0 = new THREE.Vector3();
      const c1 = new THREE.Vector3();
      const dir = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const zA = new THREE.Vector3(0, 0, 1);
      const side = new THREE.Vector3();
      const col = new THREE.Color();
      const base = lin('#c8d6dc');
      addUpdater((t) => {
        for (let i = 0; i < count; i++) {
          const f = fish[i];
          // fish further back in the school turn a moment later
          const tt = t - (3 - f.o.z) * 0.12;
          centre(tt, c0);
          centre(tt + 0.4, c1);
          dir.subVectors(c1, c0);
          if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
          dir.normalize();
          q.setFromUnitVectors(zA, dir);
          p.copy(f.o).applyQuaternion(q).add(c0);
          p.x += Math.sin(t * 0.9 * f.k + f.ph) * 0.25;
          p.y += Math.sin(t * 1.1 * f.k + f.ph * 2.0) * 0.15;
          const s = 0.24 * f.k;
          sc.set(s, s, s);
          m.compose(p, q, sc);
          mesh.setMatrixAt(i, m);
          side.set(1, 0, 0).applyQuaternion(q);
          const fl = Math.pow(Math.abs(side.dot(lightDir) * 0.8 + Math.sin(t * 2 + f.ph) * 0.15), 3);
          const v = 0.22 + 1.5 * fl;
          col.setRGB(base[0] * v, base[1] * v, base[2] * v);
          mesh.setColorAt(i, col);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
      });
      scene.add(mesh);
    }

    // ---- a few larger fish cruising slowly between the stalks, and bright orange ones by the rocks
    const cruisers = [
      { colors: ['#3a3a2a', '#9a9a7a'], n: 6, size: [0.7, 1.0], height: [3, 9], speed: 0.03, r: [8, 16] },
      { colors: ['#e86a10', '#ffa040'], n: 7, size: [0.28, 0.36], height: [0.8, 2.2], speed: 0.05, r: [3, 7] },
    ];
    cruisers.forEach((kind, ki) => {
      const geo = bakeLight(fishGeometry(kind.colors[0], kind.colors[1], { deep: 0.5, fin: 0.28 }), light, { translucency: 0.1 });
      const mat = waterLit(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { caustic: 0.5, key: 'basic' });
      const mesh = new THREE.InstancedMesh(geo, mat, kind.n);
      mesh.frustumCulled = false;
      const list = [];
      for (let i = 0; i < kind.n; i++) {
        list.push({
          a: rng.range(0, Math.PI * 2),
          r: rng.range(kind.r[0], kind.r[1]),
          h: rng.range(kind.height[0], kind.height[1]),
          s: rng.range(kind.size[0], kind.size[1]),
          w: kind.speed * rng.range(0.7, 1.3) * rng.sign(),
          ahead: rng.range(0.05, 0.6),
          ph: rng.range(0, 6),
        });
      }
      const m = new THREE.Matrix4();
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const at = (f, t, out) => {
        const [cx, cz] = pathAt(camA0 + t * speed + f.ahead);
        const a = f.a + t * f.w;
        const x = cx + Math.cos(a) * f.r;
        const z = cz + Math.sin(a) * f.r * 0.7;
        const fl = terrain.heightAt(x, z);
        return out.set(x, Math.max(fl + 0.6, f.h + fl * 0.5) + Math.sin(a * 2 + f.ph) * 0.5, z);
      };
      const look = new THREE.Object3D();
      addUpdater((t) => {
        list.forEach((f, i) => {
          at(f, t, p0);
          at(f, t + 0.5, p1);
          if (p0.distanceToSquared(p1) < 1e-8) p1.z += 0.01;
          look.position.copy(p0);
          look.lookAt(p1);
          look.rotateY(Math.sin(t * 2.2 + f.ph) * 0.12);
          sc.setScalar(f.s);
          m.compose(p0, look.quaternion, sc);
          mesh.setMatrixAt(i, m);
        });
        mesh.instanceMatrix.needsUpdate = true;
      });
      scene.add(mesh);
    });

    // ---- the otter, drifting on its back among the canopy ahead
    {
      const mat = waterLit(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { key: 'basic' });
      const otter = new THREE.Mesh(otterGeometry(moodName === 'night' ? '#0c0c10' : '#2a1e16'), mat);
      otter.scale.setScalar(1.15);
      otter.frustumCulled = false;
      const lead = rng.range(0.42, 0.5);
      const spin = rng.range(0, 6.28);
      addUpdater((t) => {
        const a = camA0 + t * speed + lead;
        const [px, pz] = pathAt(a);
        const [tx, tz] = tangentAt(a);
        const off = 3 * Math.sin(t * 0.03);
        otter.position.set(px - tz * off, SURF - 0.32 + Math.sin(t * 0.8) * 0.06, pz + tx * off);
        otter.rotation.set(Math.sin(t * 0.7) * 0.06, spin + t * 0.04, Math.sin(t * 0.55) * 0.08);
      });
      scene.add(otter);
    }

    // ---- at night, a few jellies drifting up through the forest, glowing as they pulse
    if (M.jellies) {
      const count = M.jellies;
      const mesh = new THREE.InstancedMesh(jellyGeometry(), jellyMaterial(atmo, new THREE.Color(...lin('#7ad8ff', 1.4)), new THREE.Color(...lin('#c890ff', 1.6))), count);
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      const list = [];
      for (let i = 0; i < count; i++) list.push({ ahead: rng.range(0, 0.7), side: rng.sign() * rng.range(3, 9), h: rng.range(2, 18), s: rng.range(0.5, 1.1), ph: rng.range(0, 6.28), rise: rng.range(0.03, 0.08) });
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const p = new THREE.Vector3();
      const sc = new THREE.Vector3();
      addUpdater((t) => {
        list.forEach((j, i) => {
          // they drift slower than the camera: once one falls behind, it comes round again ahead
          const rel = ((((j.ahead - t * speed * 0.4) % 0.7) + 0.7) % 0.7) - 0.15;
          const a = camA0 + t * speed + rel;
          const [px, pz] = pathAt(a);
          const [tx, tz] = tangentAt(a);
          // closer in on a tall, narrow screen, so some stay in view
          const nar = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
          const side = (j.side + 1.5 * Math.sin(t * 0.05 + j.ph)) * (1 - 0.45 * nar);
          const fl = terrain.heightAt(px, pz);
          const y = fl + 2 + ((j.h + t * j.rise) % 20);
          p.set(px - tz * side, Math.min(y, SURF - 2), pz + tx * side);
          e.set(Math.sin(t * 0.3 + j.ph) * 0.15, j.ph, Math.cos(t * 0.27 + j.ph) * 0.15);
          q.setFromEuler(e);
          const fadeIn = smoothstep(0, 1.5, (j.h + t * j.rise) % 20) * (1 - smoothstep(17, 20, (j.h + t * j.rise) % 20));
          const fadeA = smoothstep(-0.15, -0.06, rel) * (1 - smoothstep(0.46, 0.55, rel));
          sc.setScalar(j.s * Math.max(fadeIn * fadeA, 0.001));
          m.compose(p, q, sc);
          mesh.setMatrixAt(i, m);
        });
        mesh.instanceMatrix.needsUpdate = true;
      });
      scene.add(mesh);
    }

    // ---- drifting specks, and at night living sparks of plankton
    const snow = createParticles({
      rng,
      count: M.snow,
      box: [50, 28, 50],
      color: [moodName === 'night' ? '#6a88a8' : '#d8f0d0', moodName === 'overcast' ? 0.45 : 0.6],
      size: 0.05,
      velocity: [surge.x * 0.2, -0.05, surge.y * 0.2],
      sway: 0.7,
      opacity: 0.7,
      twinkle: 0.4,
    });
    scene.add(snow.object);
    addUpdater(snow.update);
    if (M.plankton) {
      const glow = createParticles({
        rng,
        count: M.plankton,
        box: [40, 24, 40],
        color: ['#5ff0ff', 2.2],
        size: 0.07,
        velocity: [surge.x * 0.1, 0.02, surge.y * 0.1],
        sway: 1.2,
        opacity: 0.9,
        twinkle: 1,
      });
      scene.add(glow.object);
      addUpdater(glow.update);
    }
    if (M.sparks) {
      // a few big soft glows close by, out of focus
      const big = createParticles({
        rng,
        count: M.sparks,
        box: [26, 16, 26],
        color: ['#60ffd8', 1.4],
        size: 0.22,
        velocity: [surge.x * 0.08, 0.03, surge.y * 0.08],
        sway: 1.0,
        opacity: 0.55,
        twinkle: 1,
      });
      scene.add(big.object);
      addUpdater(big.update);
    }

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.godRays, vignette: 0.5, grade: M.grade },
      cameraAt(t, pos, target) {
        const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
        const a = camA0 + t * speed;
        const [x, z] = pathAt(a);
        const [tx, tz] = tangentAt(a + 0.06);
        const floor = terrain.heightAt(x, z);
        const y = Math.max(floor + 3, 6.5 + 2.5 * Math.sin(t * 0.027));
        pos.set(x, y, z);
        // look along the path, turning a little in and out, and up towards the light now and then
        const yaw = 0.35 * Math.sin(t * 0.019 + 1) + 0.12;
        const cy = Math.cos(yaw);
        const sy = Math.sin(yaw);
        const fx = tx * cy - tz * sy;
        const fz = tx * sy + tz * cy;
        const pitch = (M.pitch ?? 0.24) + 0.2 * Math.sin(t * 0.031) + 0.06 * Math.sin(t * 0.077) - narrow * 0.06;
        target.set(x + fx * 20, y + Math.tan(pitch) * 20, z + fz * 20);
      },
    };
  },
};
