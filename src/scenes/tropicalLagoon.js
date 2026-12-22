import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL, withAtmosphere } from '../atmosphere.js';
import { addRockDetail } from '../rock.js';
import { buildTerrain } from '../terrain.js';
import { bakeLight, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { ROCK_DETAIL, boulder, foliageMaterial, leafyShrub, plant, withSurface } from '../flora.js';
import { DEG, clamp, fbm2, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// The collection's one bright midday: a sheltered atoll lagoon. The water is drawn by its own
// shader, which knows how deep the lagoon is everywhere (from a small baked depth map), so it can
// look down through the shallows at rippled white sand and caustics, and let the water turn from
// glassy pale aqua to turquoise to the deep cobalt of the open sea beyond the reef.
//
// The whole scene is laid out in one frame: the camera looks along -Z, so u = x runs across the
// view and v = -z runs away from it. Variety comes from the layout, the sun and the palette.

const PALETTES = [
  {
    // late morning, clear and blue
    zenith: '#143a9e', horizon: '#b8e2f0', ground: '#5e8aa0', sun: '#fff3dc', sunI: 1.75, sunEl: [40, 52], sunAz: [65, 125],
    cloudLit: ['#ffffff', 1.05], cloudShade: '#8aa2c4', cover: [0.36, 0.48],
    deep: ['#0a3c8e', 0.5], absorb: [0.42, 0.085, 0.062], sand: '#f4ecda', veg: '#2c3c1c', vegLight: '#6c7c38',
    skyLight: '#9cc8ec', exposure: 0.78,
    grade: { contrast: 1.06, saturation: 1.1, lift: '#00081a', gain: '#fffaf2' },
  },
  {
    // golden afternoon: lower, warmer sun in front, glitter on the water
    zenith: '#1c5cb4', horizon: '#e6e6d6', ground: '#6a7c88', sun: '#ffd8a8', sunI: 1.8, sunEl: [19, 26], sunAz: [10, 28], glow: [0.22, 24, 60, 0.6], horizonGlow: 0.18, skyCurve: 0.34, bloom: [0.14, 0.25, 3.0],
    cloudLit: ['#fff0d6', 1.1], cloudShade: '#8c8ca8', cover: [0.34, 0.46],
    deep: ['#0b3474', 0.5], absorb: [0.4, 0.09, 0.07], sand: '#f6e2c0', veg: '#34401c', vegLight: '#7c7c34',
    skyLight: '#a8c0e0', exposure: 0.8,
    grade: { contrast: 1.08, saturation: 1.08, lift: '#000a16', gain: '#fff0dc' },
  },
  {
    // high noon over a jade lagoon
    zenith: '#1046b4', horizon: '#c2ecf0', ground: '#5a96a0', sun: '#ffffff', sunI: 1.7, sunEl: [56, 66], sunAz: [70, 140],
    cloudLit: ['#ffffff', 1.05], cloudShade: '#94acc8', cover: [0.4, 0.5],
    deep: ['#09467e', 0.48], absorb: [0.5, 0.075, 0.1], sand: '#f2eedc', veg: '#27401f', vegLight: '#5e7a36',
    skyLight: '#98ccea', exposure: 0.74,
    grade: { contrast: 1.07, saturation: 1.06, lift: '#000c14', gain: '#f6fffc' },
  },
];

// Sunlight focused by the ripples, dancing over the sand under the water.
const CAUSTICS_GLSL = /* glsl */ `
  float lagoonRidge(vec2 q) { return 1.0 - abs(dsNoise(q) * 2.0 - 1.0); }
  float lagoonCaustics(vec2 p) {
    // two nets of light sliding over each other: bright only where they cross, so the pattern breaks
    // up into short glints and knots instead of long loops, and it comes and goes in patches
    float t = uTime * 0.45;
    vec2 q = mat2(0.88, 0.47, -0.47, 0.88) * p * 1.35;
    q += 0.85 * vec2(dsNoise(q * 0.55 + vec2(t, 0.0)), dsNoise(q * 0.55 + vec2(3.7, -t)));
    float a = lagoonRidge(q + vec2(t * 0.6, t * 0.4));
    float b = lagoonRidge(mat2(0.6, 0.8, -0.8, 0.6) * q * 1.31 + vec2(-t * 0.5, t * 0.7) + 5.1);
    float net = a * a * b * b;
    float gather = 0.35 + 1.1 * dsNoise(p * 0.21 + vec2(t * 0.3, -t * 0.2));
    return (net * net * 2.3 + net * 0.42) * gather;
  }
`;

const DEEP = 40; // what the water counts as bottomless

// The lagoon water. The depth comes from a vertex attribute up close (where the grid is fine)
// and from the baked depth map further out; r = depth, g = weed and coral patches, b = reef surf.
function createLagoonWater(atmo, { depthTex, rect, P, windAngle, segments, extent, center, seabedAt, sunI, ambient }) {
  const geometry = new THREE.PlaneGeometry(2, 2, segments, segments);
  geometry.rotateX(-Math.PI / 2);
  // Bake the warp (cells grow with distance) into the positions, so the depth attribute matches.
  const pos = geometry.attributes.position;
  const depth = new Float32Array(pos.count);
  const warp = 6;
  const k = extent / (Math.exp(warp) - 1);
  for (let i = 0; i < pos.count; i++) {
    const gx = pos.getX(i);
    const gz = pos.getZ(i);
    const x = Math.sign(gx) * (Math.exp(Math.abs(gx) * warp) - 1) * k + center[0];
    const z = Math.sign(gz) * (Math.exp(Math.abs(gz) * warp) - 1) * k + center[1];
    pos.setXYZ(i, x, 0, z);
    depth[i] = clamp(-seabedAt(x, z), -2, DEEP);
  }
  geometry.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
  geometry.deleteAttribute('normal');
  geometry.deleteAttribute('uv');

  const wave = (a, amp, len) => new THREE.Vector4(Math.cos(a), Math.sin(a), amp, len);
  const material = new THREE.ShaderMaterial({
    name: 'LagoonWater',
    uniforms: {
      ...atmo.uniforms,
      uDepthTex: { value: depthTex },
      uRect: { value: new THREE.Vector4(rect[0], rect[1], 1 / (rect[2] - rect[0]), 1 / (rect[3] - rect[1])) },
      uWaves: { value: [wave(windAngle, 0.45, 70), wave(windAngle + 0.5, 0.3, 41), wave(windAngle - 0.6, 0.2, 23)] },
      uDeep: { value: new THREE.Color(...lin(P.deep[0], P.deep[1])) },
      uAbsorb: { value: new THREE.Vector3(...P.absorb) },
      uSand: { value: new THREE.Color(...lin(P.sand)) },
      uWeed: { value: new THREE.Color(...lin('#6c6a3e')) },
      uCoral: { value: new THREE.Color(...lin('#7a6a62')) },
      uSunI: { value: sunI },
      uAmb: { value: new THREE.Color(...ambient) },
      uWindAngle: { value: windAngle },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec4 uWaves[3];
      attribute float aDepth;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vNormalW;
      varying float vDepth;
      void main() {
        vec3 p = position;
        // Long, low swells out at sea; the lagoon behind the reef stays almost still.
        float sea = mix(0.04, 1.0, smoothstep(8.0, 25.0, aDepth)) * exp(-length(p.xz - cameraPosition.xz) / 2500.0);
        vec2 grad = vec2(0.0);
        float h = 0.0;
        for (int i = 0; i < 3; i++) {
          vec4 w = uWaves[i];
          float kk = 6.2831853 / w.w;
          float f = kk * dot(w.xy, p.xz) - sqrt(9.8 * kk) * uTime * 0.5;
          h += w.z * sin(f);
          grad += w.xy * (w.z * kk * cos(f));
        }
        p.y += h * sea;
        vNormalW = normalize(vec3(-grad.x * sea, 1.0, -grad.y * sea));
        vDepth = aDepth;
        vWorld = p;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      SKY_GLSL +
      CAUSTICS_GLSL +
      /* glsl */ `
      uniform sampler2D uDepthTex;
      uniform vec4 uRect;
      uniform vec3 uDeep;
      uniform vec3 uAbsorb;
      uniform vec3 uSand;
      uniform vec3 uWeed;
      uniform vec3 uCoral;
      uniform float uSunI;
      uniform vec3 uAmb;
      uniform float uWindAngle;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vNormalW;
      varying float vDepth;

      vec4 bedAt(vec2 xz) {
        vec2 uv = (xz - uRect.xy) * uRect.zw;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(${DEEP.toFixed(1)}, 0.0, 0.0, 0.0);
        return texture2D(uDepthTex, uv);
      }

      // Wind ripples, as in the open ocean, fading out before they would shimmer.
      vec2 rippleSlope(vec2 p, float dist, float footprint, float amp) {
        vec2 grad = vec2(0.0);
        float lambda = 4.0;
        for (int i = 0; i < 10; i++) {
          float fi = float(i);
          float a = uWindAngle + (dsHash12(vec2(fi, 3.1)) - 0.5) * 2.4;
          vec2 d = vec2(cos(a), sin(a));
          float k = 6.2831853 / lambda;
          float ph = k * dot(d, p) - sqrt(9.8 * k) * uTime * 0.8 + fi * 1.7;
          float att = exp(-dist / (lambda * 80.0)) * (1.0 - smoothstep(0.25, 0.6, footprint / lambda));
          grad += d * (amp * k * cos(ph)) * att;
          lambda *= 0.74;
          amp *= 0.82;
        }
        return grad;
      }

      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = length(V);
        V /= dist;
        vec4 bed = bedAt(vWorld.xz);
        float depth = mix(vDepth, bed.r, smoothstep(14.0, 30.0, dist));
        float shallow = 1.0 - smoothstep(0.5, 6.0, depth);

        vec2 fw = fwidth(vWorld.xz);
        // calmer, glassier water over the shallow sand
        vec2 gr = rippleSlope(vWorld.xz, dist, max(fw.x, fw.y), mix(0.035, 0.02, shallow));
        vec3 N = normalize(vNormalW + vec3(-gr.x, 0.0, -gr.y));
        float NdV = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y) + 0.002;
        R = normalize(R);
        vec3 Rs = normalize(vec3(R.x, R.y + 0.03 + 0.12 * smoothstep(5.0, 600.0, dist), R.z));
        vec3 refl = atmoSky(Rs, 0.0);

        // Look down through the water: follow the refracted ray to the sand below.
        vec3 Rf = refract(-V, N, 0.75);
        float cosT = max(-Rf.y, 0.2);
        float d = max(depth, 0.0);
        vec2 bp = vWorld.xz + Rf.xz / cosT * min(d, 12.0);
        vec4 bedB = bedAt(bp);
        float pathLen = d / cosT + d / max(uSunDir.y, 0.25);
        vec3 T = exp(-uAbsorb * pathLen);

        float n1 = dsNoise(bp * 0.35);
        float n2 = dsNoise(bp * 1.9 + 3.0);
        // sand ripples, washed out a little with depth
        float marks = 0.5 + 0.5 * sin(dot(bp, vec2(0.9, 0.5)) * 1.6 + n1 * 5.0);
        vec3 alb = uSand * (0.82 + 0.12 * n1 + 0.08 * n2 + 0.06 * marks);
        // weed grows in ragged beds, with sand showing through
        float tuftW = dsNoise(bp * 0.62 + 11.0) * 0.6 + n2 * 0.4;
        alb = mix(alb, uWeed * (0.5 + 0.8 * n2), smoothstep(0.25, 0.75, bedB.g + (tuftW - 0.5) * 1.1) * smoothstep(0.6, 2.0, d) * min(bedB.g * 3.0, 1.0));
        alb = mix(alb, uCoral * (0.6 + 0.6 * n2), bedB.b * 0.6);
        float caus = lagoonCaustics(bp) * exp(-d * 0.1) * smoothstep(0.02, 0.6, d) * (1.0 - smoothstep(40.0, 160.0, dist));
        vec3 E = uSunColor * uSunI * max(uSunDir.y, 0.0) * (0.82 + caus * 1.0) + uAmb;
        vec3 below = alb * E * T + uDeep * (1.0 - T);
        // wet sand right at the water's edge
        below *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.25, d)) * smoothstep(-0.05, 0.02, d);

        float sp = mix(2400.0, 260.0, smoothstep(20.0, 2500.0, dist));
        float spec = pow(max(dot(R, uSunDir), 0.0), sp) * (sp + 8.0) / 25.13;

        vec3 col = mix(below, refl, fres * 0.85) + uSunColor * min(spec * 0.5, 6.0);

        // Foam: a thin lapping line along the beaches and broken surf on the reef crest.
        float t = uTime;
        float lap = 0.08 + 0.05 * sin(t * 0.9 + dot(vWorld.xz, vec2(0.05, 0.03))) + 0.04 * dsNoise(vWorld.xz * 0.3 + t * 0.2);
        float shore = (1.0 - smoothstep(lap * 0.5, lap, d)) * smoothstep(-0.1, 0.0, d);
        shore *= 0.55 + 0.45 * dsNoise(vWorld.xz * 1.3 + vec2(t * 0.3, 0.0));
        vec2 rp = vWorld.xz * vec2(0.06, 0.09);
        float lace = dsFbm(rp + vec2(t * 0.05, -t * 0.12));
        float lace2 = dsNoise(vWorld.xz * 0.35 + vec2(0.0, t * 0.4));
        float surf = bed.a * smoothstep(0.3, 0.62, lace * 0.8 + lace2 * 0.4);
        float foam = clamp(shore * 0.9 + surf, 0.0, 1.0);
        vec3 foamCol = (uSand * 0.2 + 0.8) * (uSunColor * uSunI * max(uSunDir.y, 0.0) * 0.9 + uAmb);
        col = mix(col, foamCol, foam * (1.0 - smoothstep(600.0, 2500.0, dist)));

        col = atmoFog(col, vViewPos);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// A coconut palm about one unit tall, leaning towards +X: a ringed trunk that bows out and turns
// up again under the crown, a crown of arching fronds made of single leaflets, and coconuts.
function palmGeometry(rng, light, { lean, trunk, trunkLight, frond, frondLight, frondOld }) {
  const parts = [];
  const N = 9;
  const height = 1 - lean * lean * 0.25;
  const at = (t) => new THREE.Vector3(lean * (t * 0.95 - 0.33 * t * t), t * height, 0);
  for (let i = 0; i < N; i++) {
    const a = at(i / N);
    const b = at((i + 1) / N);
    const r0 = 0.024 - (i / N) * 0.008 + (i === 0 ? 0.008 : 0);
    const r1 = 0.024 - ((i + 1) / N) * 0.008;
    const g = new THREE.CylinderGeometry(r1, r0, a.distanceTo(b) * 1.04, 6, 2, true);
    g.translate(0, a.distanceTo(b) / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
    g.translate(a.x, a.y, a.z);
    const pg = g.toNonIndexed();
    g.dispose();
    pg.deleteAttribute('uv');
    paint(pg, (x, y) => {
      const ring = 0.5 + 0.5 * Math.sin(y * 260);
      return mix3(lin(trunk), lin(trunkLight), 0.25 + 0.5 * ring * ring + y * 0.2);
    });
    parts.push(pg);
  }

  // Fronds: each is a curved rachis with a row of leaflets on either side, hanging in a V.
  const top = at(1);
  const positions = [];
  const colors = [];
  const up = new THREE.Vector3(0, 1, 0);
  const fronds = 13 + Math.floor(rng.next() * 4);
  const q = new THREE.Vector3();
  const tq = new THREE.Vector3();
  const side = new THREE.Vector3();
  const leaf = new THREE.Vector3();
  const pushTri = (a, b, c, ca, cb, cc) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    colors.push(...ca, ...cb, ...cc);
  };
  for (let f = 0; f < fronds; f++) {
    const az = (f / fronds) * Math.PI * 2 + rng.range(-0.25, 0.25);
    const old = rng.next() < 0.2;
    const elev = old ? rng.range(-0.9, -0.4) : rng.range(-0.15, 0.75);
    const L = rng.range(0.34, 0.44) * (old ? 0.85 : 1);
    const droop = old ? 0.4 : rng.range(0.5, 1.1);
    const dir = new THREE.Vector3(Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev));
    const rachis = (s, out) => out.copy(top).addScaledVector(dir, s * L).addScaledVector(up, -droop * s * s * L);
    const M = 20;
    const dark = lin(old ? frondOld : frond);
    const bright = lin(old ? frondOld : frondLight);
    for (let i = 1; i <= M; i++) {
      const s = i / M;
      const s0 = (i - 0.9) / M;
      rachis(s, q);
      rachis(s0, leaf);
      tq.subVectors(q, leaf);
      side.crossVectors(tq, up).normalize();
      const w = L * 0.42 * Math.pow(Math.sin(Math.PI * Math.min(1, s * 1.05)), 0.5) * (1 - 0.35 * s);
      for (const sgn of [-1, 1]) {
        const tip = q
          .clone()
          .addScaledVector(side, sgn * w * 0.85)
          .addScaledVector(up, -w * (0.45 + 0.25 * s))
          .addScaledVector(tq.clone().normalize(), w * 0.45);
        const cBase = mix3(dark, bright, 0.25 + 0.4 * s);
        const cTip = mix3(dark, bright, 0.75 + 0.25 * s);
        pushTri(leaf, q, tip, cBase, cBase, cTip);
      }
    }
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  fg.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  fg.computeVertexNormals();
  // Light the leaflets as if they faced up, whichever way the triangle winds.
  const nor = fg.attributes.normal;
  for (let i = 0; i < nor.count; i++) {
    if (nor.getY(i) < 0) nor.setXYZ(i, -nor.getX(i), -nor.getY(i), -nor.getZ(i));
    nor.setY(i, nor.getY(i) + 0.4);
  }
  parts.push(fg);

  // Coconuts tucked under the crown, and a dark knot where the fronds meet.
  const nuts = 3 + Math.floor(rng.next() * 4);
  for (let i = 0; i < nuts; i++) {
    const a = rng.range(0, Math.PI * 2);
    const c = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.022, -0.03 - rng.range(0, 0.015), Math.sin(a) * 0.022));
    const g = puff(c, 0.016, 0.95, 0, 0.05);
    g.deleteAttribute('uv');
    const col = rng.next() < 0.6 ? lin('#6b7a28') : lin('#6a4a26');
    parts.push(paint(g, () => col));
  }
  const knot = puff(top.clone().add(new THREE.Vector3(0, -0.01, 0)), 0.03, 0.9, 0, 0.1);
  knot.deleteAttribute('uv');
  parts.push(paint(knot, () => lin('#4a4a22')));

  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.35 });
}

// A seabird, about one unit across, wings at rest; the flap happens in the vertex shader.
function birdGeometry() {
  const v = [
    // left wing
    0, 0, 0.08, -0.5, 0.03, -0.05, 0, 0, -0.12,
    // right wing
    0, 0, 0.08, 0, 0, -0.12, 0.5, 0.03, -0.05,
    // body
    0, -0.02, 0.18, -0.04, 0, -0.1, 0.04, 0, -0.1,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  return g;
}

// Soft shadows that palms cast on the sand and the shallows: flat patches laid on the ground
// that darken whatever is under them (multiply blending). A crown's shadow is a ragged star of
// fronds; a trunk's is a thin stripe. Both stretch away from the sun.
function createPalmShadows(atmo, spots, { sunDir, groundAt, tint }) {
  const crown = [];
  const trunk = [];
  const sunH = new THREE.Vector2(sunDir.x, sunDir.z);
  const stretch = Math.min(1 / Math.max(sunDir.y, 0.2), 3);
  const flat = sunH.length() > 1e-3 ? sunH.clone().normalize() : new THREE.Vector2(1, 0);
  for (const sp of spots) {
    const c = Math.cos(sp.rot);
    const sn = Math.sin(sp.rot);
    const topX = sp.lean * 0.62 * sp.k;
    const topY = (1 - sp.lean * sp.lean * 0.25) * sp.k - 0.2;
    const cx = sp.x + topX * c;
    const cz = sp.z - topX * sn;
    // project the crown down along the sunlight onto the ground
    const fall = topY / Math.max(sunDir.y, 0.2);
    const gx = cx - sunDir.x * fall;
    const gz = cz - sunDir.z * fall;
    const gy = Math.max(groundAt(gx, gz), 0) + 0.06;
    crown.push({ x: gx, y: gy, z: gz, r: sp.k * 0.42, seed: sp.x * 0.13 + sp.z * 0.07 });
    const bx = sp.x;
    const bz = sp.z;
    const len = Math.hypot(gx - bx, gz - bz);
    trunk.push({ x: (gx + bx) / 2, y: Math.max(groundAt((gx + bx) / 2, (gz + bz) / 2), 0) + 0.05, z: (gz + bz) / 2, len, ang: Math.atan2(gz - bz, gx - bx), w: sp.k * 0.03 });
  }
  const make = (fragment, list, place) => {
    const material = new THREE.ShaderMaterial({
      uniforms: { uTint: { value: new THREE.Color(...tint) }, uTime: atmo.uniforms.uTime },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        varying vec2 vP;
        varying float vSeed;
        varying float vDist;
        void main() {
          vP = position.xy * 2.0;
          vSeed = aSeed;
          vec4 w = modelMatrix * instanceMatrix * vec4(position.x, 0.0, -position.y, 1.0);
          vec4 mv = viewMatrix * w;
          vDist = length(mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: NOISE_GLSL + fragment,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      blending: THREE.CustomBlending,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
    });
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(list.map((e) => e.seed ?? 0)), 1));
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const p = new THREE.Vector3();
    list.forEach((e, i) => {
      const [ang, sx, sz] = place(e);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
      p.set(e.x, e.y, e.z);
      sc.set(sx, 1, sz);
      m.compose(p, q, sc);
      mesh.setMatrixAt(i, m);
    });
    mesh.computeBoundingSphere();
    mesh.renderOrder = 2;
    return mesh;
  };
  const sunAng = Math.atan2(flat.y, flat.x);
  const crowns = make(
    /* glsl */ `
    uniform vec3 uTint;
    uniform float uTime;
    varying vec2 vP;
    varying float vSeed;
    varying float vDist;
    void main() {
      float r = length(vP);
      float a = atan(vP.y, abs(vP.x) < 1e-5 ? 1e-5 : vP.x);
      // a ring of narrow frond lobes, each frayed into leaflets, with sun leaking between them
      float sway = sin(uTime * 0.7 + vSeed * 9.0) * 0.05;
      float n = 13.0;
      float sector = a / 6.2831853 * n + vSeed * 7.0;
      float id = floor(sector);
      float f = fract(sector) - 0.5;
      float len = 0.55 + 0.45 * fract(sin(id * 12.9898 + vSeed) * 43758.5453);
      // the frond bends a little as it goes out, and narrows to a point
      float bend = f + r * 0.35 * sin(id * 3.1 + vSeed) + sway;
      float width = 0.34 * (1.0 - smoothstep(len * 0.6, len, r)) + 0.05;
      float lobe = 1.0 - smoothstep(width * 0.6, width, abs(bend));
      float leaflets = smoothstep(0.15, 0.6, 0.5 + 0.5 * sin(r * 70.0 + abs(bend) * 30.0 + id));
      float shade = lobe * mix(0.45, 1.0, leaflets) * smoothstep(1.0, 0.85, r);
      shade = max(shade, 1.0 - smoothstep(0.06, 0.14, r));
      shade *= 0.62 * (1.0 - smoothstep(200.0, 600.0, vDist));
      gl_FragColor = vec4(mix(vec3(1.0), uTint, shade), 1.0);
    }`,
    crown,
    (e) => [sunAng, e.r * 2 * stretch, e.r * 2],
  );
  const trunks = make(
    /* glsl */ `
    uniform vec3 uTint;
    varying vec2 vP;
    varying float vDist;
    void main() {
      float across = 1.0 - smoothstep(0.4, 1.0, abs(vP.y));
      float along = smoothstep(1.0, 0.85, abs(vP.x));
      float shade = across * along * 0.75 * (1.0 - smoothstep(150.0, 400.0, vDist));
      gl_FragColor = vec4(mix(vec3(1.0), uTint, shade), 1.0);
    }`,
    trunk,
    (e) => [e.ang, e.len, e.w * 2],
  );
  return [crowns, trunks];
}

const plankPart = (parts, w, h, d, x, y, z, col, turn = null) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (turn) g.applyMatrix4(turn);
  g.translate(x, y, z);
  const out = g.toNonIndexed();
  g.dispose();
  out.deleteAttribute('uv');
  parts.push(paint(out, typeof col === 'function' ? col : () => col));
};

// A thatched bungalow on stilts, in metres: about 7 across, its deck 1.9 above the water, facing +Z.
function bungalowGeometry(light) {
  const parts = [];
  const post = lin('#6a5644');
  const deck = lin('#a08462');
  const wall = lin('#b88c5c');
  for (const x of [-3, 0, 3]) for (const z of [-3, 0, 3, 5.4]) plankPart(parts, 0.2, 4.6, 0.2, x, -0.4, z, post);
  plankPart(parts, 7.4, 0.18, 9.4, 0, 1.9, 1.2, deck);
  plankPart(parts, 5.6, 2.5, 5.2, 0, 3.2, -0.4, (x) => mix3(wall, post, 0.35 * (0.5 + 0.5 * Math.sin(x * 21))));
  plankPart(parts, 2.1, 1.95, 0.08, 0, 2.95, 2.22, lin('#1c2a30'));
  for (const s of [-1, 1]) {
    plankPart(parts, 1.1, 1.0, 0.08, s * 1.95, 3.3, 2.22, lin('#22343a'));
    plankPart(parts, 0.07, 0.07, 3, s * 3.55, 2.85, 4.3, post);
    for (const z of [2.9, 4.3, 5.7]) plankPart(parts, 0.08, 0.95, 0.08, s * 3.55, 2.4, z, post);
  }
  // a steep hipped roof of palm thatch, with a shaggy lower edge
  const roof = new THREE.ConeGeometry(5.9, 3.6, 4, 7, true);
  roof.rotateY(Math.PI / 4);
  roof.scale(1.0, 1, 0.98);
  roof.translate(0, 5.95, -0.2);
  const pos = roof.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = (7.75 - pos.getY(i)) / 3.6;
    pos.setY(i, pos.getY(i) - 0.5 * Math.sin(t * Math.PI)); // sags a little between ridge and eaves
  }
  const thatch = roof.toNonIndexed();
  roof.dispose();
  thatch.computeVertexNormals();
  thatch.deleteAttribute('uv');
  parts.push(paint(thatch, (x, y, z) => mix3(lin('#7a6440'), lin('#c4a468'), 0.5 + 0.35 * Math.sin(y * 9) + 0.15 * Math.sin(x * 13 + z * 11))));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.08 });
}

// A plank walkway from a to b (both [x, z]), on posts, its deck 1.9 above the water.
function walkway(parts, a, b, width = 1.7) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
  const turn = new THREE.Matrix4().makeRotationY(yaw);
  const wood = [lin('#a48a68'), lin('#8c7456'), lin('#b49a78')];
  const n = Math.round(len / 0.45);
  const across = [Math.cos(yaw), -Math.sin(yaw)];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    plankPart(parts, width, 0.08, 0.38, a[0] + (b[0] - a[0]) * t, 1.92, a[1] + (b[1] - a[1]) * t, wood[(i * 7) % 3], turn);
  }
  for (let d = 0; d <= len; d += 4) {
    const t = d / len;
    for (const s of [-1, 1]) plankPart(parts, 0.18, 4.8, 0.18, a[0] + (b[0] - a[0]) * t + across[0] * s * width * 0.45, -0.35, a[1] + (b[1] - a[1]) * t + across[1] * s * width * 0.45, lin('#6a5644'));
  }
}

// An outrigger canoe, 6 metres long, pointing along +Z.
function canoeGeometry(light, paintCol) {
  const parts = [];
  const hull = new THREE.SphereGeometry(1, 14, 9, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.58);
  hull.scale(0.42, 0.62, 3);
  const pos = hull.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) + 0.05 * pos.getZ(i) ** 2 + 0.42); // the ends sweep up
  const h = hull.toNonIndexed();
  hull.dispose();
  h.computeVertexNormals();
  h.deleteAttribute('uv');
  parts.push(paint(h, (x, y) => (y > 0.36 + 0.05 ? lin('#f4ecd8') : lin(paintCol))));
  const inside = new THREE.CircleGeometry(1, 18);
  inside.rotateX(-Math.PI / 2);
  inside.scale(0.36, 1, 2.6);
  inside.translate(0, 0.42, 0);
  const ins = inside.toNonIndexed();
  inside.dispose();
  ins.deleteAttribute('uv');
  parts.push(paint(ins, () => lin('#5a4430')));
  for (const z of [-1.1, 1.1]) {
    plankPart(parts, 2.2, 0.06, 0.07, 1.0, 0.66, z, lin('#8c7050'));
    plankPart(parts, 0.7, 0.05, 0.3, 0, 0.55, z * 0.8, lin('#a88a60'));
  }
  const float = new THREE.CapsuleGeometry(0.11, 3.4, 3, 7);
  float.rotateX(Math.PI / 2);
  float.translate(2.0, 0.22, 0);
  const f = float.toNonIndexed();
  float.dispose();
  f.deleteAttribute('uv');
  parts.push(paint(f, () => lin('#c8ae84')));
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.05 });
}

// Distance from p to the segment a-b, and how far along it the closest point is.
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz), 0, 1);
  return [Math.hypot(px - ax - dx * t, pz - az - dz * t), t];
}

// An islet is a chain of points with a radius at each: the signed distance to its coast.
function isletDistance(islet, u, v) {
  const pts = islet.pts;
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const [d, t] = segDist(u, v, a[0], a[1], b[0], b[1]);
    best = Math.min(best, d - (a[2] + (b[2] - a[2]) * t));
  }
  return best;
}

const smax = (a, b, k) => {
  const h = clamp(0.5 + (0.5 * (a - b)) / k, 0, 1);
  return a * h + b * (1 - h) + k * h * (1 - h);
};

export default {
  id: 'tropical-lagoon',
  title: 'Tropical Lagoon',
  subtitle: 'Palms and turquoise shallows inside the reef',
  swatch: ['#5fd8d0', '#1c4cb0'],
  seed: 1,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const s = rng.sign(); // which side the near sand spit curls out on
    const sunAz = rng.sign() * rng.range(P.sunAz[0], P.sunAz[1]);
    const sunDir = sunDirection(sunAz, rng.range(P.sunEl[0], P.sunEl[1]));
    const ox = rng.range(0, 1000);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve ?? 0.45,
      sunDir,
      sunColor: [P.sun, 1],
      glow: P.glow || [0.55, 14, 60, 0.6],
      horizonGlow: P.horizonGlow ?? 0.15,
      fog: { density: 0.00018, falloff: 0.0025, base: 0, tint: [P.horizon, 0.2] },
      clouds: {
        cover: rng.range(P.cover[0], P.cover[1]),
        scale: rng.range(1.3, 1.8),
        lit: P.cloudLit,
        shade: P.cloudShade,
        opacity: 0.95,
        height: 0.1,
        wind: [0.003, 0.001],
      },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // --- Layout, all in (u, v): u across the view, v away from it -------------------------------
    // The near beach runs across under the camera and curls out into the lagoon on side s.
    const near = {
      pts: [
        [-s * 170, -40, 40],
        [-s * 60, -16, 26],
        [s * 10, -6, 20],
        [s * 42, 34, 16],
        [s * rng.range(50, 62), rng.range(95, 120), 11],
        [s * rng.range(40, 60), rng.range(160, 190), 4],
      ],
    };
    // Its own dice, so new touches don't reshuffle everything else. Three kinds of shore: a sand spit
    // curling out on one side, a cove with a beach on both sides, and a bare sandbar running out ahead.
    const dice = makeRng(Math.floor(ox * 4096));
    const shore = (Math.floor(ox * 7.0) + 2) % 3;
    if (shore === 1) {
      near.pts = [
        [-s * 66, dice.range(118, 140), 4], [-s * 60, 78, 10], [-s * 46, 30, 17], [-s * 10, -10, 19],
        [s * 40, 8, 19], [s * 66, 52, 17], [s * 88, 104, 12], [s * 84, dice.range(140, 160), 4],
      ];
    } else if (shore === 2) {
      near.pts = [
        [-s * 90, -46, 26], [-s * 10, -14, 17], [s * dice.range(6, 12), 26, 9.5], [s * 2, 62, 8],
        [-s * dice.range(8, 16), 100, 6.5], [-s * dice.range(20, 34), dice.range(138, 165), 3],
      ];
    }
    // A palm motu in the middle of the lagoon, and sometimes a bare sand cay out by the reef.
    const mu = -s * rng.range(20, 110);
    const mv = rng.range(250, 330);
    const ml = rng.range(45, 80);
    const tilt = rng.range(-0.25, 0.25);
    const motu = {
      pts: [
        [mu - ml, mv - ml * tilt, rng.range(10, 16)],
        [mu - ml * 0.3, mv - ml * tilt * 0.3, rng.range(20, 28)],
        [mu + ml * 0.4, mv + ml * tilt * 0.4, rng.range(16, 24)],
        [mu + ml, mv + ml * tilt, rng.range(6, 10)],
      ],
    };
    // Sometimes a second, smaller motu further out on the other side.
    let motu2 = null;
    if (rng.next() < 0.55) {
      const u2 = s * rng.range(90, 200);
      const v2 = rng.range(370, 430);
      const l2 = rng.range(22, 40);
      motu2 = { pts: [[u2 - l2, v2 + rng.range(-8, 8), rng.range(6, 9)], [u2, v2, rng.range(12, 16)], [u2 + l2, v2 + rng.range(-8, 8), rng.range(5, 8)]], c: [u2, v2], l: l2 };
    }
    const islets = motu2 ? [near, motu, motu2] : [near, motu];
    const reefV0 = rng.range(470, 580);
    const reefPh = rng.range(0, 6);
    const reefV = (u) => reefV0 + Math.sin(u / 240 + reefPh) * 50 - u * u * 0.00035 + fbm2(noise, u / 160 + ox, 3.3, 2) * 25;
    const hasCay = rng.next() < 0.65;
    if (hasCay) {
      const cu = -s * rng.range(170, 320);
      const cv = reefV(cu) - rng.range(25, 50);
      islets.push({ pts: [[cu - 22, cv, 6], [cu + 18, cv + rng.range(-6, 6), 8]] });
    }

    // Signed distance to the nearest coast (negative on land).
    const coast = (u, v) => {
      let d = Infinity;
      for (const isl of islets) d = Math.min(d, isletDistance(isl, u, v));
      return d + fbm2(noise, u / 45 + ox, v / 45, 2) * 4;
    };

    // Height of the ground or the sea floor (0 is the water line), and the weed and reef masks.
    const seabed = (u, v) => {
      const sd = coast(u, v);
      // Beaches shelve gently, so a band of pale aqua water runs along every shore.
      let land = -0.12 - sd * 0.065;
      if (sd < 0) land = Math.min(-0.12 - sd * 0.09, 0.85) + smoothstep(6, 26, -sd) * (1.1 + 0.6 * fbm2(noise, u / 30, v / 30 + ox, 2));
      // The lagoon floor deepens away from land and shoals again towards the reef.
      const rv = reefV(u);
      const toReef = rv - v;
      const floorN = fbm2(noise, u / 110 + ox, v / 110, 3);
      let floor = -1.6 - 5.5 * smoothstep(10, 140, sd) * (0.75 + 0.35 * floorN);
      floor = floor + (smoothstep(110, 10, toReef) * (-floor - 1.2)) * 0.85;
      // Bommies: scattered coral heads rising out of the deeper water.
      const bom = Math.max(0, noise.noise(u / 18 + ox, v / 18) - 0.55) * 9 * smoothstep(30, 90, sd);
      floor += bom;
      // The reef crest just awash, gaps for passes, and the outer wall dropping away to the ocean.
      const crest = Math.exp(-Math.pow(toReef / 16, 2));
      const pass = smoothstep(-0.35, -0.55, noise.noise(u / 160 + ox, 7.7));
      const reef = -0.35 - 2.5 * pass;
      let h = smax(floor, reef - (1 - crest) * 6, 1.5);
      if (toReef < 0) h = Math.min(h, -0.35 - smoothstep(0, 140, -toReef) * 45);
      return smax(h, land, 0.8);
    };
    const masks = (u, v) => {
      const sd = coast(u, v);
      const weed = smoothstep(0.15, 0.45, fbm2(noise, u / 35 + ox, v / 35 + 40, 3)) * smoothstep(8, 30, sd);
      const toReef = reefV(u) - v;
      const coral = smoothstep(120, 25, toReef) * smoothstep(-10, 10, toReef) * smoothstep(-0.2, 0.4, noise.noise(u / 14, v / 14 + ox));
      const surf = Math.exp(-Math.pow((toReef + 6) / 20, 2)) * (1 - smoothstep(-0.35, -0.5, noise.noise(u / 160 + ox, 7.7)));
      return [weed, Math.max(coral, smoothstep(0.55, 0.8, noise.noise(u / 18 + ox, v / 18)) * 0.8), surf];
    };
    const groundAt = (x, z) => seabed(x, -z);

    // Bake the depth map over the lagoon (x from -900 to 900, z from 200 to -1000).
    const rect = [-900, -1000, 900, 200];
    const res = [576, 384];
    const half = new Uint16Array(res[0] * res[1] * 4);
    for (let j = 0; j < res[1]; j++) {
      const z = rect[1] + ((j + 0.5) / res[1]) * (rect[3] - rect[1]);
      for (let i = 0; i < res[0]; i++) {
        const x = rect[0] + ((i + 0.5) / res[0]) * (rect[2] - rect[0]);
        const [weed, coral, surf] = masks(x, -z);
        // fade to open water at the map's edges
        const edge = Math.min(i, j, res[0] - 1 - i, res[1] - 1 - j);
        const d = edge < 6 ? DEEP : clamp(-seabed(x, -z), -2, DEEP);
        const k = (j * res[0] + i) * 4;
        half[k] = THREE.DataUtils.toHalfFloat(d);
        half[k + 1] = THREE.DataUtils.toHalfFloat(weed);
        half[k + 2] = THREE.DataUtils.toHalfFloat(coral);
        half[k + 3] = THREE.DataUtils.toHalfFloat(surf);
      }
    }
    const depthTex = new THREE.DataTexture(half, res[0], res[1], THREE.RGBAFormat, THREE.HalfFloatType);
    depthTex.magFilter = THREE.LinearFilter;
    depthTex.minFilter = THREE.LinearFilter;
    depthTex.needsUpdate = true;

    // One light for everything that is baked: strong sun, a blue sky, light bounced off the sand.
    const sun = lin(P.sun, P.sunI);
    const sky = lin(P.skyLight, 0.55);
    const bounce = mix3(lin(P.sand, 0.45), lin('#6ad0d0', 0.35), 0.5);
    const light = { sunDir, sun, sky, ground: bounce };

    const windAngle = rng.range(0, Math.PI * 2);
    const water = createLagoonWater(atmo, {
      depthTex,
      rect,
      P,
      windAngle,
      segments: 300,
      extent: 7000,
      center: [0, -40],
      seabedAt: groundAt,
      sunI: P.sunI,
      ambient: mix3(sky, bounce, 0.25),
    });
    // The texture is the scene's own: dispose of it with the water.
    water.dispose = () => depthTex.dispose();
    scene.add(water);

    // --- Islets ----------------------------------------------------------------------------------
    const sand = lin(P.sand);
    const albedo = (x, z, h, nx, ny) => {
      const u = x;
      const v = -z;
      const n = noise.noise(u / 3 + ox, v / 3) * 0.5 + 0.5;
      let c = sand.map((k) => k * (0.9 + 0.1 * n));
      // broad drifts of warmer and cooler sand, and a ragged line of dry seaweed at the tide mark
      c = c.map((k, i) => k * (1 + fbm2(noise, u / 25 + ox, v / 25, 2) * (i === 2 ? -0.06 : 0.05)));
      const wrack = Math.exp(-Math.pow((h - 0.55) / 0.08, 2)) * smoothstep(0.0, 0.5, noise.noise(u / 6 + ox, v / 6));
      c = mix3(c, lin('#8a7652'), wrack * 0.55);
      // damp sand just above the water line
      c = mix3(c, mix3(sand, lin('#b8ae94'), 0.6), (1 - smoothstep(0.05, 0.35, h)) * 0.6);
      // scrub and grass inland
      const veg = smoothstep(0.75, 1.25, h + fbm2(noise, u / 14, v / 14 + ox, 2) * 0.35);
      const g = mix3(lin(P.veg), lin(P.vegLight), 0.3 + 0.4 * n);
      c = mix3(c, mix3(g, lin('#8a7a4a'), 0.2 * n), veg * 0.92);
      return c;
    };
    const terrainOpts = { atmo, height: groundAt, albedo, sunDir, sun, sky, ground: bounce, shadowSoftness: 8, shadowReach: 0.15, aoStrength: 0.1, aoRadius: 3 };
    const nearT = buildTerrain({ ...terrainOpts, size: 300, segments: 230, center: [s * 30, -60] });
    // Close by, the sand shows wind ripples, grit and bits of shell.
    nearT.mesh.material.dispose();
    nearT.mesh.material = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'lagoon-sand',
      code: /* glsl */ `
      {
        vec2 p = vWPos.xz;
        float fw = max(max(fwidth(p.x), fwidth(p.y)), 1e-4);
        float dry = smoothstep(0.15, 0.7, vWPos.y);
        float green = clamp((diffuseColor.g - diffuseColor.r) * 12.0 + 0.2, 0.0, 1.0);
        float wob = dsNoise(p * 0.5) * 3.0 + dsNoise(p * 1.7);
        float marks = 0.5 + 0.5 * sin((p.x * 0.55 + p.y * 0.85) * 7.0 + wob * 2.2);
        float keep = 1.0 - smoothstep(0.05, 0.22, fw);
        float grit = dsNoise(p * 22.0) * 0.5 + dsNoise(p * 9.0) * 0.5;
        float tread = dsNoise(p * 0.22) * 0.6 + dsNoise(p * 0.9) * 0.4;
        // the ripples come and go, each one lit on its sunny side
        float field = smoothstep(0.3, 0.7, dsNoise(p * 0.13 + 4.0));
        diffuseColor.rgb *= (0.84 + 0.26 * tread) * mix(1.0, (0.9 + 0.2 * marks * marks * field + 0.05 * (1.0 - field)) * (0.9 + 0.2 * grit), keep * dry);
        // dimples of old footprints
        float dent = dsNoise(p * 1.5 + 30.0);
        diffuseColor.rgb *= 1.0 - 0.16 * smoothstep(0.7, 0.82, dent) * dry * (1.0 - green) + 0.1 * smoothstep(0.6, 0.7, dent) * (1.0 - smoothstep(0.7, 0.76, dent)) * dry * (1.0 - green);
        diffuseColor.rgb *= mix(1.0, 0.7 + 0.6 * dsNoise(p * 2.6), green);
        vec2 id = floor(p * 1.6);
        float h = dsHash12(id);
        vec2 o = vec2(dsHash12(id + 4.0), dsHash12(id + 8.0)) * 0.6 + 0.2;
        float shell = (1.0 - smoothstep(0.03, 0.06 + fw, length((fract(p * 1.6) - o) * vec2(1.0, 1.5)))) * step(h, 0.09) * keep * (1.0 - green);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * mix(vec3(0.55, 0.42, 0.36), vec3(1.25, 1.15, 1.08), step(0.045, h)), shell);
      }`,
    });
    scene.add(nearT.mesh);
    const motuC = [mu, -mv];
    const motuT = buildTerrain({ ...terrainOpts, size: ml * 2 + 70, segments: 110, center: motuC });
    scene.add(motuT.mesh);
    const motu2T = motu2 ? buildTerrain({ ...terrainOpts, size: motu2.l * 2 + 50, segments: 60, center: [motu2.c[0], -motu2.c[1]] }) : null;
    if (motu2T) scene.add(motu2T.mesh);
    const cayPts = hasCay ? islets[islets.length - 1].pts : null;
    if (hasCay) {
      const c = cayPts;
      const cay = buildTerrain({ ...terrainOpts, size: 90, segments: 40, center: [(c[0][0] + c[1][0]) / 2, -(c[0][1] + c[1][1]) / 2] });
      scene.add(cay.mesh);
    }

    // Most days a high volcanic island stands far out to sea, beyond the reef.
    const hasHigh = rng.next() < 0.8;
    if (hasHigh) {
      const hiAz = -s * rng.range(4, 22);
      const hiDist = rng.range(3200, 4200);
      const hiX = Math.sin(hiAz * DEG) * hiDist;
      const hiZ = -Math.cos(hiAz * DEG) * hiDist;
      const hiR = rng.range(700, 1000);
      const hiH = rng.range(380, 620) * 0.62; // low enough to stand whole in the picture
      const hi = buildTerrain({
        atmo,
        size: hiR * 2.6,
        segments: 150,
        center: [hiX, hiZ],
        height: (x, z) => {
          const dx = (x - hiX) / hiR;
          const dz = (z - hiZ) / (hiR * 0.7);
          const r = Math.hypot(dx, dz) + fbm2(noise, x / 500 + ox, z / 500, 3) * 0.25;
          const body = Math.pow(Math.max(0, 1 - r), 1.6);
          const peak = Math.exp(-Math.pow(Math.hypot(dx - 0.15, dz) / 0.3, 2));
          const ridges = ridged2(noise, x / 380 + ox, z / 380, 5);
          return body * hiH * (0.45 + 0.75 * ridges) + peak * hiH * 0.7 * (0.6 + 0.4 * ridges) - 6;
        },
        albedo: (x, z, h, nx, ny) => mix3(mix3(lin('#2c5c2c'), lin('#5a7a34'), noise.noise(x / 170, z / 170 + ox) * 0.5 + 0.5), lin('#54503f'), 1 - smoothstep(0.5, 0.8, ny)),
        sunDir,
        sun,
        sky,
        ground: lin('#20404a', 0.5),
        shadowSoftness: 6,
        shadowReach: 0.3,
      });
      addRockDetail(hi.mesh.material, { scale: 0.045, strength: 0.9 });
      scene.add(hi.mesh);
    }

    // --- Palms and scrub -------------------------------------------------------------------------
    const palmCols = {
      trunk: '#6e6252',
      trunkLight: '#b0a388',
      frond: '#25361a',
      frondLight: P === PALETTES[1] ? '#8c8c3a' : '#6e8a34',
      frondOld: '#a08a44',
    };
    const LEANS = [0.12, 0.35, 0.62];
    const palmVariants = LEANS.map((lean) => palmGeometry(rng, light, { lean, ...palmCols }));
    const palmMat = () => withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount: 0.012, speed: 0.7, height: 1, axis: [Math.cos(windAngle), Math.sin(windAngle)], key: 'lagoon-palm' });
    const palmSpots = [[], [], []];
    const coastWorld = (x, z) => coast(x, -z);
    const tryPalm = (x, z, scale) => {
      const h = groundAt(x, z);
      const sd = coastWorld(x, z);
      if (h < 0.35 || sd > -2) return false;
      // Lean out towards the water: palms near the beach lean hardest.
      const e = 1.5;
      const gx = coastWorld(x + e, z) - coastWorld(x - e, z);
      const gz = coastWorld(x, z + e) - coastWorld(x, z - e);
      const nearBeach = smoothstep(-16, -4, sd);
      const vi = nearBeach > 0.5 ? (rng.next() < 0.6 ? 2 : 1) : rng.next() < 0.5 ? 0 : 1;
      const out = Math.atan2(-gz, gx) + rng.range(-0.6, 0.6);
      palmSpots[vi].push({ x, z, y: h, rot: nearBeach > 0.2 ? out : rng.range(0, Math.PI * 2), k: scale });
      return true;
    };
    // The camera's corridor stays open: no palms right in front of it.
    const corridor = (x, z) => Math.abs(x) < (shore === 2 ? 30 : 24) && z > (shore === 2 ? -90 : -60) && z < 12;
    let tries = 0;
    for (let placed = 0; placed < 55 && tries < 2000; tries++) {
      const roll = rng.next();
      const isl = roll < 0.5 ? near : roll < 0.85 || !motu2 ? motu : motu2;
      const p = isl.pts[Math.floor(rng.next() * (isl.pts.length - 1))];
      const x = p[0] + rng.range(-p[2], p[2]);
      const v = p[1] + rng.range(-p[2], p[2]);
      if (isl === near && corridor(x, -v)) continue;
      if (isl === near && v < -20) continue; // behind the camera, never seen
      if (tryPalm(x, -v, rng.range(9, 15))) placed++;
    }
    if (hasCay && rng.next() < 0.7) {
      const c = cayPts[1];
      for (let i = 0; i < 3; i++) tryPalm(c[0] + rng.range(-6, 6), -(c[1] + rng.range(-3, 3)), rng.range(8, 12));
    }
    // One hero palm leaning in over the water at the side of the view.
    const heroX = -s * rng.range(16, 22);
    const heroZ = -rng.range(16, 24);
    if (shore !== 2 && groundAt(heroX, heroZ) > 0.3) palmSpots[2].push({ x: heroX, z: heroZ, y: groundAt(heroX, heroZ), rot: Math.atan2(-(-1), s * 0.6), k: rng.range(11, 13) });

    const m4 = new THREE.Matrix4();
    const qq = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const pp = new THREE.Vector3();
    const col = new THREE.Color();
    palmVariants.forEach((geo, i) => {
      const spots = palmSpots[i];
      if (!spots.length) {
        geo.dispose();
        return;
      }
      const mesh = new THREE.InstancedMesh(geo, palmMat(), spots.length);
      spots.forEach((sp, j) => {
        qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sp.rot);
        sc.setScalar(sp.k);
        pp.set(sp.x, sp.y - 0.2, sp.z);
        m4.compose(pp, qq, sc);
        mesh.setMatrixAt(j, m4);
        const v = rng.range(0.88, 1.08);
        col.setRGB(v * rng.range(0.95, 1.05), v, v * rng.range(0.9, 1.02));
        mesh.setColorAt(j, col);
      });
      mesh.computeBoundingSphere();
      scene.add(mesh);
    });
    const allPalms = palmSpots.flatMap((list, i) => list.map((sp) => ({ ...sp, lean: LEANS[i] })));
    if (allPalms.length) {
      const tint = mix3(lin(P.skyLight, 0.55), [0.3, 0.3, 0.3], 0.2).map((k) => clamp(k * 0.9 + 0.12, 0, 1));
      for (const m of createPalmShadows(atmo, allPalms, { sunDir, groundAt, tint })) scene.add(m);
    }

    const bushMat = foliageMaterial(atmo, { shape: 'leaf', cells: 4 });
    for (const [t, count, area, detail] of [
      [nearT, 260, [s * 30 - 150, s * 30 + 150, -210, 90]],
      [motuT, 160, [mu - ml - 35, mu + ml + 35, -mv - 50, -mv + 50], 0],
      ...(motu2 ? [[motu2T, 60, [motu2.c[0] - motu2.l - 20, motu2.c[0] + motu2.l + 20, -motu2.c[1] - 30, -motu2.c[1] + 30], 0]] : []),
    ]) {
      const mesh = scatterInstances({
        geometry: leafyShrub({ rng: dice, light: { ...light, sky: lin(P.skyLight, 0.8) }, dark: lin(P.veg), leaf: lin(P.vegLight), tip: lin('#a8b45a'), puffs: 8, spread: 0.42, size: [0.18, 0.28], cards: detail === 0 ? 60 : 190, cardSize: detail === 0 ? 0.34 : 0.21, tall: 0.22, density: 4 }),
        material: bushMat,
        spin: false,
        count,
        rng,
        area,
        heightAt: (x, z) => groundAt(x, z),
        accept: (x, z) => !corridor(x, z) && z < 30 && groundAt(x, z) > 1.15 && coastWorld(x, z) < -9,
        minScale: 1.6,
        maxScale: 3.6,
        aspect: [1.0, 1.6],
        sink: 0.25,
        shade: (x, z) => 0.7 + 0.3 * t.shadowAt(x, z),
      });
      scene.add(mesh);
    }

    // --- Signs of life: bungalows on stilts, an outrigger canoe, a few rocks -------------------------
    const plain = () => withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
    const boardLight = { ...light, sky: lin(P.skyLight, 0.65) };
    if (dice.next() < 0.75) {
      // a jetty runs out over the shallows, away from the spit, with huts along its far end
      const side0 = shore === 1 ? s : -s;
      const start = [side0 * (shore === 2 ? 30 : 38), -4];
      const bend = [side0 * dice.range(38, 46), -dice.range(84, 100)];
      const parts = [];
      walkway(parts, start, bend);
      const n = 3 + Math.floor(dice.next() * 3);
      const outward = [side0 * 0.42, -0.91];
      const last = [bend[0] + outward[0] * n * 17, bend[1] + outward[1] * n * 17];
      walkway(parts, bend, last);
      const spots = [];
      for (let i = 0; i < n; i++) {
        const c = [bend[0] + outward[0] * (i * 17 + 11), bend[1] + outward[1] * (i * 17 + 11)];
        const sgn = i % 2 ? 1 : -1;
        const perp = [-outward[1] * sgn, outward[0] * sgn];
        const at = [c[0] + perp[0] * 11.5, c[1] + perp[1] * 11.5];
        walkway(parts, c, [c[0] + perp[0] * 7, c[1] + perp[1] * 7], 1.4);
        spots.push({ x: at[0], z: at[1], y: 0, k: 1, yaw: Math.atan2(-perp[0], -perp[1]) + Math.PI, tx: 0, tz: 0 });
      }
      // each hut faces its own way, so each gets its light baked for the way it faces
      for (const o of spots) {
        const turned = { ...boardLight, sunDir: sunDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -o.yaw) };
        scene.add(plant(bungalowGeometry(turned), plain(), [o], groundAt, { sink: 0 }));
      }
      const jetty = bakeLight(mergeGeometries(parts), boardLight, { translucency: 0 });
      parts.forEach((q) => q.dispose());
      scene.add(new THREE.Mesh(jetty, plain()));
    }
    {
      // the canoe lies in the shallows just off the beach, rocking a little
      const find = (u0) => {
        for (let v = 4; v < 90; v += 0.5) if (seabed(u0, v) < -0.45) return v;
        return 30;
      };
      const cu = s * dice.range(3, 9) * (shore === 2 ? 2.4 : 1);
      const yaw = dice.range(-1.2, 1.2);
      const turned = { ...boardLight, sunDir: sunDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw) };
      const canoe = new THREE.Mesh(canoeGeometry(turned, dice.pick(['#c8402c', '#1c7a8c', '#e0a028'])), plain());
      canoe.material.side = THREE.DoubleSide;
      canoe.position.set(cu, 0, -find(cu) - 5);
      scene.add(canoe);
      addUpdater((t) => {
        canoe.position.y = 0.02 + 0.05 * Math.sin(t * 0.8);
        canoe.rotation.set(0.02 * Math.sin(t * 0.7 + 1), yaw + 0.05 * Math.sin(t * 0.16), 0.035 * Math.sin(t * 0.95));
      });
      const rocks = [];
      const wu = -s * dice.range(20, 26);
      for (let i = 0; i < 7; i++) {
        const u = wu + dice.range(-7, 7);
        const v = find(clamp(u, -60, 60)) + dice.range(-3, 5);
        rocks.push({ x: u, z: -v, y: Math.max(seabed(u, v), -0.25) + 0.15, k: dice.range(1.4, 3.6) * (i ? 0.7 : 1.3), yaw: dice.range(-0.6, 0.6), w: dice.range(1, 1.4) });
      }
      scene.add(plant(boulder({ rng: dice, noise, light, stone: lin('#7a7068'), stoneDark: lin('#3c3632'), detail: 9, squash: 0.62 }), withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { key: 'lagoon-rock', code: ROCK_DETAIL }), rocks, groundAt, { rng: dice, tilt: 0.15, sink: 0.05 }));
    }

    // --- A few seabirds wheeling slowly over the lagoon ---------------------------------------------
    const birdCount = 5 + Math.floor(rng.next() * 4);
    const birdMat = withAtmosphere(new THREE.MeshBasicMaterial({ color: new THREE.Color(...lin('#f4f6f8', 1.6)), side: THREE.DoubleSide }), atmo);
    birdMat.onBeforeCompile = ((prev) => (shader) => {
      prev(shader);
      shader.uniforms.uTime = atmo.uniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            float ph = 0.0;
            #ifdef USE_INSTANCING
              ph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.21;
            #endif
            float flap = sin(uTime * 3.2 + ph) * smoothstep(0.0, 0.3, sin(uTime * 0.35 + ph) * 0.5 + 0.5);
            transformed.y += abs(transformed.x) * flap * 0.9;
          }`,
        );
    })(birdMat.onBeforeCompile);
    birdMat.customProgramCacheKey = () => 'lagoon-bird';
    const birds = new THREE.InstancedMesh(birdGeometry(), birdMat, birdCount);
    birds.frustumCulled = false;
    const flock = [];
    for (let i = 0; i < birdCount; i++) {
      flock.push({
        cx: rng.range(-140, 140),
        cz: -rng.range(120, 380),
        r: rng.range(25, 70),
        y: rng.range(22, 55),
        w: rng.sign() * rng.range(0.05, 0.1),
        ph: rng.range(0, Math.PI * 2),
        k: rng.range(1.1, 1.6),
      });
    }
    const yAxis = new THREE.Vector3(0, 1, 0);
    addUpdater((t) => {
      flock.forEach((b, i) => {
        const a = b.ph + t * b.w;
        pp.set(b.cx + Math.cos(a) * b.r, b.y + Math.sin(a * 2.3) * 2, b.cz + Math.sin(a) * b.r);
        // fly along the circle: heading is the tangent
        const yaw = Math.atan2(-Math.sin(a) * Math.sign(b.w), Math.cos(a) * Math.sign(b.w));
        qq.setFromAxisAngle(yAxis, yaw);
        const bank = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.25 * Math.sign(b.w));
        qq.multiply(bank);
        sc.setScalar(b.k);
        m4.compose(pp, qq, sc);
        birds.setMatrixAt(i, m4);
      });
      birds.instanceMatrix.needsUpdate = true;
    });
    scene.add(birds);

    // --- Camera: standing on the near beach, drifting slowly along it ----------------------------
    const lookAz = s * rng.range(0, 8);
    return {
      post: {
        exposure: P.exposure,
        bloom: P.bloom || [0.2, 0.4, 2.4],
        godRays: null,
        vignette: 0.3,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const drift = Math.sin(t * 0.012) * 10;
        const x = drift;
        const z = -2 + Math.sin(t * 0.009) * 4;
        pos.set(x, 10.5 + Math.sin(t * 0.21) * 0.08, z);
        const az = (lookAz + Math.sin(t * 0.015) * 5) * DEG;
        target.set(pos.x + Math.sin(az) * 100, pos.y - 17, pos.z - Math.cos(az) * 100);
      },
    };
  },
};
