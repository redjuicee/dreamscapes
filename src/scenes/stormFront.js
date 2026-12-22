import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { bakeLight, broadleafGeometry, paint, puff, scatterInstances } from '../natureKit.js';
import { fbm2, heading, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// A storm front rolling in over an open plain. The storm is painted into its own sky dome: a
// towering wall of cloud with a layered shelf along its leading edge, the dark cloud base behind
// it, rain curtains hanging down to the horizon and a slot of clear sky low down where the sun
// slips in under it all. The low sun lights the grass gold against the slate of the storm, gusts
// run through the grass towards you, and every few seconds lightning flickers inside the cloud
// or forks down to the ground, lighting the whole scene for a moment.

const PALETTES = [
  {
    // golden evening light under the storm
    name: 'golden',
    zenith: '#2a3448', horizon: '#f4b26c', ground: '#16130f', sun: '#ffb055', sunK: 1, sunAz: [62, 78], sunEl: [3, 5],
    fill: '#6a7590', bounce: '#5a4630', fogTint: ['#363c4e', 0.82],
    dark: ['#151c2a', 1], mid: ['#3c4a62', 1], lit: ['#ffae6a', 1.2], under: ['#232a38', 1], rain: ['#4a5466', 1], rainLit: ['#e0a46e', 1], rim: ['#ffc78e', 1],
    cloudLit: ['#ffc08a', 1.1], cloudShade: '#4a4f66', reach: 1,
    gold: '#b88e48', straw: '#dcbc7c', green: '#6c7236', earth: '#5e4226', tuftBase: '#4a3a1c', tuftTip: '#eac67c', fresh: '#a89a48',
    shade: [0.3, 0.34, 0.46], flash: ['#c8d4ff', 1], period: 5.2, chance: 0.7, cg: 0.55,
    exposure: 1.0, grade: { contrast: 1.12, saturation: 1.1, lift: '#0a0c16', gain: '#fff6ea' },
  },
  {
    // a greenish storm at midday, the sun high off to one side
    name: 'teal', horizonGlow: 0.5,
    zenith: '#2c4a4c', horizon: '#c2cc8c', ground: '#141814', sun: '#ffeec4', sunK: 0.8, sunAz: [96, 116], sunEl: [13, 18],
    fill: '#6a8486', bounce: '#4e5234', fogTint: ['#2e4042', 0.82],
    dark: ['#0e2224', 1], mid: ['#33544f', 1], lit: ['#e8e2b0', 0.9], under: ['#1a2e30', 1], rain: ['#3c5856', 1], rainLit: ['#c4cc96', 1], rim: ['#f2eec4', 1],
    cloudLit: ['#f0f0d8', 1.0], cloudShade: '#4c6466', reach: 0.85,
    gold: '#a8902e', straw: '#c4a84a', green: '#5c7a26', earth: '#4c3e22', tuftBase: '#2c3414', tuftTip: '#c0aa48', fresh: '#7c9a34',
    shade: [0.32, 0.4, 0.42], flash: ['#e0f0ff', 1], period: 5.6, chance: 0.7, cg: 0.5,
    exposure: 0.9, grade: { contrast: 1.1, saturation: 1.05, lift: '#060e0e', gain: '#f8fff4' },
  },
  {
    // a violet dusk, the sun just setting under the storm, lightning more often
    name: 'violet',
    zenith: '#221a3c', horizon: '#ff8c5c', ground: '#120c14', sun: '#ff8a58', sunK: 1, sunAz: [30, 40], sunEl: [1.2, 2.4],
    fill: '#6c5c8c', bounce: '#5a3a34', fogTint: ['#342a48', 0.82],
    dark: ['#181226', 1], mid: ['#3e3260', 1], lit: ['#ff8a6a', 0.9], under: ['#22182e', 1], rain: ['#483a5e', 1], rainLit: ['#ff9670', 1], rim: ['#ffa080', 1],
    cloudLit: ['#ff9a7c', 1.1], cloudShade: '#4a3a62', reach: 0.7,
    gold: '#b8905a', straw: '#d8b48a', green: '#6e6a44', earth: '#5a3e2c', tuftBase: '#3a2a20', tuftTip: '#dcbc98', fresh: '#a08a5c',
    shade: [0.32, 0.3, 0.46], flash: ['#d4c8ff', 1.1], period: 3.3, chance: 0.85, cg: 0.6,
    exposure: 1.05, grade: { contrast: 1.12, saturation: 1.12, lift: '#0e0818', gain: '#fff0ec' },
  },
];

// ---------------------------------------------------------------------------------------------
// The storm sky. Everything is worked out per pixel from the view direction, in kilometres:
// where the ray meets the front (a wavy line ahead of us), how high it is there, and whether it
// passes under the cloud base, through a rain curtain, or out into clear sky.

function stormSky(atmo, u) {
  const material = new THREE.ShaderMaterial({
    name: 'StormSky',
    uniforms: { ...atmo.uniforms, ...u },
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
      uniform vec2 uFwd;
      uniform vec2 uSide;
      uniform float uD;        // distance to the front straight ahead
      uniform float uBow;
      uniform float uBaseH;    // height of the cloud base
      uniform float uShelfH;   // height of the shelf's lowest edge
      uniform float uTopH;     // height of the tower at its core
      uniform float uFlankH;   // height of the cloud away from the core
      uniform float uCoreU;    // where the core stands along the front
      uniform float uCoreW;
      uniform float uFarSun;   // how far the base reaches on the sun's side (the slot of light beyond)
      uniform float uFarOther;
      uniform float uSunU;     // the sun's side, along the front (-1..1)
      uniform float uLean;     // how far the rain is blown per kilometre it falls
      uniform float uReach;    // how much sunlight reaches the face of the storm
      uniform float uSeed;
      uniform vec3 uDark;
      uniform vec3 uMid;
      uniform vec3 uLitC;
      uniform vec3 uUnder;
      uniform vec3 uRainC;
      uniform vec3 uRainLit;
      uniform vec3 uRimC;
      uniform float uFlash;
      uniform vec3 uFlashDir;
      uniform vec3 uFlashC;
      varying vec3 vDir;

      float fbm3(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
        for (int i = 0; i < 3; i++) { v += a * dsNoise(p); p = m * p; a *= 0.5; }
        return v / 0.875;
      }
      // puffy noise: rounded lobes with creases between them, for the billows of the tower
      float billows(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
        for (int i = 0; i < 4; i++) { v += a * sqrt(dsNoise(p)); p = m * p + 1.7; a *= 0.5; }
        return v / 0.9375;
      }

      void main() {
        vec3 rd = normalize(vDir);
        // the clear sky behind the storm; its cloud layer is only worked out where it can show
        vec3 col = atmoBase(rd) + uSunColor * uSunGlow.z * smoothstep(uSunGlow.w, uSunGlow.w + 0.00004, dot(rd, uSunDir));
        float hl = max(length(rd.xz), 1e-4);
        vec2 dh = rd.xz / hl;
        float fa = dot(dh, uFwd);
        float sa = dot(dh, uSide);
        float t = rd.y / hl; // tangent of the elevation
        float present = smoothstep(0.0, 0.3, fa);
        if (present <= 0.0 || t <= 0.0) {
          gl_FragColor = vec4(skyClouds(rd, col), 1.0);
          return;
        }
        vec2 sunH = normalize(uSunDir.xz + vec2(1e-4));
        float toSun = max(dot(dh, sunH), 0.0);
        float sunSide = smoothstep(-0.5, 0.7, sa * sign(uSunU));

        float ca = max(fa, 0.2);
        float u = uD * sa / ca; // km along the front
        float wob = (dsNoise(vec2(u * 0.16 + uSeed, 1.3)) - 0.5) * 1.8 + sin(u * 0.09 + uSeed) * 0.9;
        float dW = (uD + wob + uBow * u * u / uD) / ca; // km to the front along this ray (it bows towards us)
        float hgt = t * dW;          // how high the ray is where it passes the front
        float cu = (u - uCoreU) / uCoreW;
        float core = exp(-cu * cu);
        float top = mix(uFlankH, uTopH, core);
        if (present < 1.0 || hgt > top * 0.65) col = skyClouds(rd, col);
        float lip = uShelfH * (1.0 + (dsNoise(vec2(u * 0.3 + uSeed, 7.7)) - 0.5) * 0.45 + (fbm3(vec2(u * 2.2 + uSeed, 1.9)) - 0.5) * 0.18);
        // the edge is torn cloud, not a line: small lobes and shreds, finer and finer
        float shred = 0.0;
        float shred2 = 0.0;
        if (hgt < uBaseH * 2.6) {
          shred = fbm3(vec2(u * 5.0 - uSeed + uTime * 0.006, hgt * 7.0 - uTime * 0.01)) - 0.5;
          shred2 = fbm3(vec2(u * 17.0 + uSeed, hgt * 26.0 + uTime * 0.02)) - 0.5;
        }
        lip += shred * 0.16 + shred2 * 0.05;

        vec3 c = col;
        float cloudy = 0.0;

        // --- Under the base: its dark rolls run parallel to the front and recede to a slot of light.
        float dB = uBaseH / t;
        float far = mix(uFarOther, uFarSun, sunSide) * (0.8 + 0.4 * dsNoise(vec2(sa * 5.0 + uSeed, 2.0)));
        float cover = smoothstep(far * 1.5, far * 0.7, dB);
        if (cover > 0.0) {
          vec2 p = dh * dB;
          float rolls = fbm3(vec2(dot(p, uSide) * 0.3, dot(p, uFwd) * 1.1) + uSeed + vec2(uTime * 0.003, 0.0));
          vec3 uc = uUnder * (0.35 + 1.8 * rolls * rolls);
          float nearGap = smoothstep(far * 0.06, far * 0.9, dB);
          uc += uLitC * nearGap * nearGap * (0.12 + 0.9 * toSun * toSun) * uReach * 0.4;
          uc = mix(uc, mix(uMid, col, 0.5), nearGap * 0.55);
          c = mix(c, uc, cover);
          cloudy = cover;
        }

        // --- Rain curtains, a far veil and a nearer, darker one, blown slantwise by the wind.
        for (int k = 1; k >= 0; k--) {
          float fk = float(k);
          float dR = dW + 2.0 + fk * 7.0;
          float hr = t * dR;
          if (hr < uBaseH) {
            float ur = dR * sa + (uBaseH - hr) * uLean;
            float cr = (ur * uD / dR - uCoreU) / (uCoreW * 1.4);
            float coreR = exp(-cr * cr);
            float dens = smoothstep(0.55, 0.68, fbm3(vec2(ur * 0.065 + fk * 13.1 + uSeed, fk * 3.0)) + coreR * 0.25 - sunSide * 0.12);
            if (dens > 0.0) {
              float streak = dsNoise(vec2(ur * 7.0, hr * 0.6 - uTime * 0.015)) * 0.6 + dsNoise(vec2(ur * 21.0, hr * 1.3)) * 0.4;
              float a = dens * (0.72 + 0.28 * streak) * (0.75 + 0.25 * smoothstep(0.0, 0.5, hr / uBaseH)) * smoothstep(1.0, 0.35, hr / uBaseH);
              vec3 rc = mix(uRainC, uRainLit * uReach, toSun * toSun * (0.5 + 0.3 * fk) + 0.08 * fk);
              c = mix(c, rc, a * (0.8 - 0.2 * fk));
              cloudy = max(cloudy, a);
            }
          }
        }

        // ragged scud hanging under the leading edge
        float below = lip - hgt;
        if (below > 0.0 && below < 0.3) {
          float sc = fbm3(vec2(u * 2.6 + uSeed + uTime * 0.01, hgt * 9.0));
          float scA = smoothstep(0.5, 0.72, sc - below * 2.2) * present;
          c = mix(c, uDark * 1.1 + uRimC * 0.04 * toSun * uReach, scA * 0.9);
          cloudy = max(cloudy, scA);
        }

        // --- The face of the storm: a smooth, tiered shelf along the leading edge, then the dark, billowing wall.
        float n = 0.5;
        float soft = 0.03 + 0.09 * clamp(shred + 0.5, 0.0, 1.0);
        float face = smoothstep(lip - soft, lip + soft * 0.6, hgt);
        if (face > 0.0) {
          vec2 q = vec2(u, hgt);
          vec2 drift = vec2(uTime * 0.004, -uTime * 0.0025);
          // the wall: big rounded lobes, heavier and darker low down, lit only where they turn to the sun
          float bs = 0.8 + 0.7 / (1.0 + hgt * 0.5);
          vec2 warp = vec2(dsNoise(q * 0.21 + uSeed), dsNoise(q * 0.21 - uSeed + 4.0)) - 0.5;
          vec2 bq = q * bs + warp * 0.9 + drift * 2.0 + uSeed;
          n = billows(bq);
          vec2 sunW = normalize(vec2(uSunU, max(uSunDir.y, 0.08) * 1.5 + 0.5));
          float nS = billows(bq + sunW * 0.22);
          float relief = clamp(0.5 + (n - nS) * 3.5, 0.0, 1.0);
          float topEdge = (top - hgt) / max(top, 0.1) + (n - 0.6) * 0.5;
          float wallA = smoothstep(-0.02, 0.05, topEdge);
          float hgtK = smoothstep(0.5, 5.0, hgt);
          vec3 wall = mix(uDark, uMid, clamp(relief * 0.6 + smoothstep(0.5, 0.85, n) * 0.5 - 0.05, 0.0, 1.0) * (0.45 + 0.55 * hgtK));
          wall *= 0.75 + 0.35 * hgtK;
          float faceLight = pow(relief, 3.0) * sunSide * (0.1 + 0.9 * hgtK) * (0.35 + 0.65 * smoothstep(0.6, 0.0, topEdge));
          wall += uLitC * faceLight * uReach * 0.55;
          // a bright edge where the billows meet the clear sky
          float rim = smoothstep(0.1, 0.0, topEdge);
          wall = mix(wall, wall + uRimC * (0.2 + 0.8 * relief) * uReach * (0.25 + 0.75 * sunSide), rim);

          // the shelf: smooth tiers, each a lit lower edge with the shadowed underside of the tier above
          // just over it, and faint striations running along the front
          float sh0 = uBaseH + 0.5;
          float z = (hgt - lip) / max(sh0 - lip, 0.2);
          float shelfA = 1.0 - smoothstep(0.6, 1.15, z + (n - 0.5) * 0.5);
          float stri = fbm3(vec2(u * 0.35 + uSeed + shred * 0.3, hgt * 8.0 + shred * 0.9));
          float mott = fbm3(q * vec2(1.5, 3.4) + uSeed + drift * 3.0);
          // the shelf is a stack of rolls of cloud: each roll is round, so it is lit along its brow,
          // falls into shade underneath and overhangs the one below. The rolls swell, pinch and break up.
          float bend = (dsNoise(vec2(u * 0.24 + uSeed, 5.0)) - 0.5) * 0.9 + (dsNoise(vec2(u * 0.75 - uSeed, 9.0)) - 0.5) * 0.35;
          float zr = z * 2.7 + bend * smoothstep(0.0, 0.5, z) + shred * 0.95 + shred2 * 0.4;
          float ri = floor(zr);
          float rf = zr - ri;
          float upper = smoothstep(0.9, 1.6, zr); // the higher rolls melt into the wall behind
          float brow = mix(smoothstep(-0.25, 0.42, rf), 1.0, 0.45 * upper) * (1.0 - 0.6 * smoothstep(0.4, 1.0, rf));
          float hold = smoothstep(0.24, 0.62, dsNoise(vec2(u * 0.3 + ri * 7.3 + uSeed, ri * 3.1))); // where a roll holds together
          // each roll melts into the foot of the next, or the join shows as a cut-out edge
          float join = smoothstep(0.62, 1.0, rf);
          brow = mix(brow, mix(smoothstep(-0.25, 0.42, 0.0), 1.0, 0.45 * upper), join);
          hold = mix(hold, smoothstep(0.24, 0.62, dsNoise(vec2(u * 0.3 + (ri + 1.0) * 7.3 + uSeed, (ri + 1.0) * 3.1))), join);
          hold = max(hold, 1.0 - smoothstep(0.6, 1.2, zr));
          float puffA = billows(vec2(u * 2.6 + uSeed + shred, hgt * 5.5) + drift * 4.0);
          float puffB = billows(vec2(u * 2.6 + uSeed + shred + 0.12 * sign(uSunU), hgt * 5.5 + 0.2) + drift * 4.0);
          float pr = clamp(0.5 + (puffA - puffB) * 3.0, 0.0, 1.0);
          float shade = mix(0.55, mix(0.3, 1.0, brow), hold * (1.0 - 0.4 * upper)) * (0.55 + 0.9 * pr) * (0.7 + 0.6 * stri);
          vec3 sh = mix(uDark, uMid, clamp(0.1 + 0.95 * shade * (0.5 + mott), 0.0, 1.0)) * (0.6 + 0.6 * shade);
          // low sun reaching in under the shelf warms the lower brows most
          float low = exp(-max(hgt - lip, 0.0) * 2.4);
          sh += uLitC * uReach * (0.05 + 0.42 * sunSide) * low * brow * mix(0.35, 1.0, hold) * (0.25 + 1.1 * pr) * (0.5 + 0.7 * stri);
          sh += uRimC * exp(-max(hgt - lip, 0.0) * 13.0) * (0.05 + 0.3 * toSun) * uReach * (0.35 + 1.1 * pr);
          vec3 faceCol = mix(wall, sh, shelfA);
          float a = face * wallA;
          c = mix(c, faceCol, a);
          cloudy = max(cloudy, a);
        }
        c = mix(col, c, present);
        cloudy *= present;

        // --- Lightning lights the cloud from within around the stroke, and the whole storm a little.
        if (uFlash > 0.0) {
          float fd = max(1.0 - dot(rd, uFlashDir), 0.0);
          float glow = exp(-fd * 700.0) * 1.8 + exp(-fd * 60.0) * 0.45 + 0.03;
          c += uFlashC * uFlash * glow * (0.15 + 1.3 * n * n) * cloudy;
          c += uFlashC * uFlash * 0.02;
        }

        // melt into the colour of the distant haze right at the horizon, where the land meets the sky
        vec3 fd3 = normalize(vec3(rd.x, 0.01, rd.z));
        vec3 fogC = mix(atmoBase(fd3), uFogTint.rgb, uFogTint.a);
        c = mix(c, fogC, (1.0 - smoothstep(0.0, 0.012, t)) * 0.6);
        gl_FragColor = vec4(c, 1.0);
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
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Wind. One gust field, shared by the ground shader and the grass tufts, so the bright bands of
// bent grass running across the plain and the swaying tufts at your feet move together.

const GUST_GLSL = /* glsl */ `
  uniform vec2 uWindDir;
  float stormGust(vec2 q) {
    float along = dot(q, uWindDir) - uTime * 5.5;
    float across = dot(q, vec2(-uWindDir.y, uWindDir.x));
    return dsNoise(vec2(along * 0.016, across * 0.006)) * 0.6 + dsNoise(vec2(along * 0.06 + 3.0, across * 0.025)) * 0.4;
  }
  // the storm's shadow on the plain beyond a wavy line, and a few smaller cloud shadows drifting over
  uniform vec2 uFwdG;
  uniform vec2 uSideG;
  uniform vec4 uShadowLine; // x distance ahead, y slope across, z waviness, w softness
  uniform vec3 uShadeTint;
  float stormShadow(vec2 q) {
    float v = dot(q, uFwdG);
    float u = dot(q, uSideG);
    float edge = uShadowLine.x + u * uShadowLine.y + (dsNoise(vec2(u * 0.0016, 3.7)) - 0.5) * uShadowLine.z;
    float s = smoothstep(edge - uShadowLine.w, edge + uShadowLine.w, v);
    float drift = smoothstep(0.58, 0.78, dsNoise(q * 0.0022 - uWindDir * uTime * 0.012 + 11.0));
    drift *= smoothstep(50.0, 190.0, length(q - cameraPosition.xz)); // the grass around us keeps its light
    return max(s, drift * 0.75);
  }
`;

function withStormGround(material, atmo, u) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;')
      .replace('vAtmoView = mvPosition.xyz;', 'vAtmoView = mvPosition.xyz;\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <specularmap_pars_fragment>',
        /* glsl */ `#include <specularmap_pars_fragment>
        varying vec3 vGW;
        uniform vec3 uGold;
        uniform vec3 uStraw;
        uniform vec3 uGreen;
        uniform vec3 uEarth;
        ${GUST_GLSL}
        vec3 grassGround(vec3 p) {
          vec2 q = p.xz;
          float mpp = max(length(fwidth(q)), 1e-3); // metres per pixel
          float fine = 1.0 - smoothstep(0.3, 3.0, mpp);
          float n0 = dsNoise(q * 0.0011 + 9.0);
          float n1 = dsNoise(q * 0.0035 + 5.0);
          float n2 = dsNoise(q * 0.019 + 3.0) * 0.7 + dsNoise(q * 0.06 + 1.0) * 0.3;
          float n3 = dsNoise(q * 0.13) * 0.6 + dsNoise(q * 0.47) * 0.4;
          vec3 c = mix(uGold, uStraw, smoothstep(0.3, 0.85, n1));
          c = mix(c, uGreen, smoothstep(0.5, 0.8, n2) * 0.65);
          c = mix(c, uEarth * 1.3, smoothstep(0.55, 0.85, n0) * 0.5);
          c = mix(c, uEarth, smoothstep(0.62, 0.9, n3) * 0.35 * fine);
          c *= mix(1.0, 0.8 + 0.4 * n3, fine);
          // tussocks and hollows still mottle the field where single tufts are too small to see
          float n4 = dsNoise(q * 0.045 + 7.0) * 0.55 + dsNoise(q * vec2(0.13, 0.11) - 2.0) * 0.45;
          c *= 0.78 + 0.44 * n4;
          // seen across, a field of grass is a mass of upright clumps: fine from side to side, drawn
          // out along the line of sight, each with a pale top and a dark foot
          vec2 toP = q - cameraPosition.xz;
          float away = max(length(toP), 1e-3);
          vec2 sideV = vec2(-toP.y, toP.x) / away;
          float mpx = max(abs(dot(dFdx(q), sideV)), 1e-4);
          float ang = atan(toP.y, toP.x + 1e-5) * 900.0;
          float row = log2(away) * 9.0;
          float cl1 = dsNoise(vec2(ang * 0.5, row * 1.5)) * 0.6 + dsNoise(vec2(ang * 1.3, row * 3.0)) * 0.4;
          float cl2 = dsNoise(vec2(dot(q, vec2(0.8, 0.6)) * 0.35, dot(q, vec2(-0.6, 0.8)) * 0.35));
          float mid = smoothstep(18.0, 70.0, away) * (1.0 - smoothstep(900.0, 2600.0, away));
          c *= mix(1.0, 0.5 + 0.75 * cl1 + 0.3 * cl2, mid);
          c = mix(c, uGreen * 0.9, smoothstep(0.45, 0.75, n1 * 0.5 + n4 * 0.5) * 0.35 * mid);
          // bent grass shows its paler side: bright bands running downwind
          float g = stormGust(q);
          c *= 0.72 + 0.6 * smoothstep(0.35, 0.85, g);
          c *= mix(vec3(1.0), uShadeTint, stormShadow(q));
          // close by you look down into the grass, where the stems shade one another
          float nearK = 1.0 - smoothstep(16.0, 75.0, length(vAtmoView));
          vec2 sq = vec2(dot(q, uWindDir), dot(q, vec2(-uWindDir.y, uWindDir.x)));
          float strands = dsNoise(sq * vec2(2.0, 7.0)) * 0.6 + dsNoise(sq * vec2(5.0, 16.0)) * 0.4;
          c = mix(c, mix(uEarth * 0.6, uGreen * 0.8, strands), nearK * 0.6);
          c *= mix(1.0, 0.2 + 0.7 * strands * strands, nearK * max(fine, 0.6));
          return c;
        }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= grassGround(vGW);');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-storm-ground';
  return material;
}

// Grass tufts lean away from the storm and sway as the gusts pass over them, brightening as they bend.
function withGustSway(material, atmo, u, { amount = 1, key = 'tufts' } = {}) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u, { uSwayAmt: { value: amount } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uSwayAmt;\nvarying float vGust;\nvarying float vShade;\n' + NOISE_GLSL + GUST_GLSL)
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 wpos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
        {
          vec3 base = (modelMatrix * instanceMatrix[3]).xyz;
          float tall = length(instanceMatrix[1].xyz);
          float hgt = clamp(position.y, 0.0, 1.3);
          float bend = hgt * hgt * tall * uSwayAmt;
          float g = stormGust(base.xz);
          float ph = dot(base.xz, vec2(1.7, 2.3));
          float flutter = sin(uTime * 3.3 + ph) * 0.6 + sin(uTime * 5.7 + ph * 1.9) * 0.4;
          float push = 0.1 + 0.42 * g + flutter * (0.04 + 0.07 * g);
          wpos.xz += uWindDir * push * bend;
          wpos.y -= push * push * bend * 0.35;
          vGust = g;
          vShade = stormShadow(base.xz);
        }
        vec4 mvPosition = viewMatrix * wpos;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying float vGust;\nvarying float vShade;\nuniform vec3 uShadeTint;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= (0.86 + 0.36 * smoothstep(0.3, 0.85, vGust)) * mix(vec3(1.0), uShadeTint, vShade);');
  };
  material.customProgramCacheKey = () => `dreamscapes-atmosphere-storm-${key}`;
  return material;
}

// ---------------------------------------------------------------------------------------------
// Geometry

function prep(g) {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  out.deleteAttribute('uv');
  return out;
}

// A tuft of grass blades about one unit tall, its light baked in. Blades curve a little and their
// tips carry the pale seed heads.
function tuftGeometry(rng, light, { blades, base, tip, segments = 3 }) {
  const parts = [];
  for (let i = 0; i < blades; i++) {
    const h = rng.range(0.55, 1.0);
    const w = rng.range(0.016, 0.034);
    const g = new THREE.PlaneGeometry(w, h, 1, segments);
    const pos = g.attributes.position;
    const bend = rng.range(0.1, 0.5);
    for (let v = 0; v < pos.count; v++) {
      const t = pos.getY(v) / h + 0.5;
      pos.setX(v, pos.getX(v) * (1 - t * 0.85));
      pos.setY(v, t * h * (1 - bend * t * 0.25));
      pos.setZ(v, bend * t * t * h * 0.5);
    }
    g.rotateY(rng.range(0, Math.PI * 2));
    g.translate(rng.range(-0.12, 0.12), 0, rng.range(-0.12, 0.12));
    g.computeVertexNormals();
    const pale = rng.range(0, 1);
    parts.push(paint(prep(g), (x, y) => mix3(lin(base), mix3(lin(tip), [0.75, 0.7, 0.58], pale * 0.35), smoothstep(0, 0.9, y))));
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.4, sunScale: 0.7 });
}

// A wooden power pole about ten metres tall with a crossarm and three insulators.
function poleGeometry(light) {
  const wood = lin('#3c2e22');
  const parts = [];
  const pole = new THREE.CylinderGeometry(0.11, 0.15, 10.5, 6, 1, true);
  pole.translate(0, 5.25, 0);
  parts.push(paint(prep(pole), () => wood));
  const arm = new THREE.BoxGeometry(2.6, 0.14, 0.14);
  arm.translate(0, 9.7, 0);
  parts.push(paint(prep(arm), () => wood));
  for (const x of [-1.1, 0, 1.1]) {
    const ins = new THREE.CylinderGeometry(0.05, 0.07, 0.3, 5);
    ins.translate(x, x === 0 ? 10.65 : 9.92, 0);
    parts.push(paint(prep(ins), () => lin('#8a8478')));
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.1 });
}

// One lightning stroke, one unit tall from its root in the cloud (y = 1) to the ground (y = 0):
// a jagged main channel with forks that wander off sideways and die out. Drawn as flat ribbons
// that turn to face us; each ribbon is wide enough to carry a soft halo around a thin hot core.
function boltGeometry(rng) {
  const paths = [];
  const steps = 46;
  const main = [[0, 1]];
  let x = 0;
  let drift = rng.range(-0.4, 0.4);
  for (let i = 1; i <= steps; i++) {
    drift = drift * 0.55 + rng.range(-0.55, 0.55);
    x += drift / steps + rng.range(-0.012, 0.012);
    main.push([x, 1 - i / steps]);
  }
  paths.push({ pts: main, w: 1, k: 1 });
  const forks = 4 + Math.floor(rng.next() * 5);
  for (let f = 0; f < forks; f++) {
    const from = 3 + Math.floor(rng.next() * steps * 0.6);
    const side = rng.sign();
    const len = 6 + Math.floor(rng.next() * 14);
    const pts = [main[from].slice()];
    let [bx, by] = main[from];
    let d = side * rng.range(0.5, 1.2);
    for (let i = 0; i < len; i++) {
      d = d * 0.7 + side * rng.range(0.1, 0.7) + rng.range(-0.4, 0.4);
      bx += (d / steps) * 0.9;
      by -= rng.range(0.4, 1.0) / steps;
      if (by < 0.02) break;
      pts.push([bx, by]);
    }
    const k = rng.range(0.35, 0.65);
    paths.push({ pts, w: 0.6, k, fade: true });
    // a twig or two off the fork
    if (pts.length > 5 && rng.next() < 0.7) {
      const at = Math.floor(pts.length * rng.range(0.3, 0.7));
      const tw = [pts[at].slice()];
      let [tx, ty] = pts[at];
      for (let i = 0; i < 5; i++) {
        tx += (side * rng.range(0.2, 0.9) + rng.range(-0.3, 0.3)) / steps;
        ty -= rng.range(0.3, 0.9) / steps;
        tw.push([tx, ty]);
      }
      paths.push({ pts: tw, w: 0.4, k: k * 0.6, fade: true });
    }
  }

  const position = [];
  const across = [];
  const glow = [];
  const index = [];
  const HALF = 0.03; // half width of the ribbon (core plus halo), in units of the stroke's height
  for (const { pts, w, k, fade } of paths) {
    const base = position.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, pts.length - 1)];
      let nx = -(b[1] - a[1]);
      let ny = b[0] - a[0];
      const len = Math.hypot(nx, ny) || 1;
      nx /= len;
      ny /= len;
      const along = i / (pts.length - 1);
      const width = HALF * w * (fade ? 1 - along * 0.6 : 1);
      const bright = k * (fade ? 1 - along * 0.75 : 1);
      for (const s of [-1, 1]) {
        position.push(pts[i][0] + nx * width * s, pts[i][1] + ny * width * s, 0);
        across.push(s);
        glow.push(bright);
      }
      if (i > 0) {
        const p = base + (i - 1) * 2;
        index.push(p, p + 1, p + 2, p + 1, p + 3, p + 2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 1));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

function boltMaterial(color) {
  return new THREE.ShaderMaterial({
    name: 'Lightning',
    uniforms: { uI: { value: 0 }, uColor: { value: new THREE.Color(...color) } },
    vertexShader: /* glsl */ `
      attribute float aAcross;
      attribute float aGlow;
      varying float vAcross;
      varying float vGlow;
      varying float vY;
      void main() {
        vAcross = aAcross;
        vGlow = aGlow;
        vY = position.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uI;
      uniform vec3 uColor;
      varying float vAcross;
      varying float vGlow;
      varying float vY;
      void main() {
        float x = vAcross;
        float core = exp(-x * x * 60.0);
        float halo = exp(-x * x * 5.0);
        float rootFade = smoothstep(1.0, 0.86, vY); // the top disappears into the cloud
        // kept under the light shafts' threshold, so the shafts never smear the stroke across the sky
        vec3 c = (vec3(1.0) * core * 3.2 + uColor * (core * 1.6 + halo * 0.5)) * vGlow * min(uI, 1.0) * rootFade;
        gl_FragColor = vec4(c, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'storm-front',
  title: 'Storm Front',
  subtitle: 'A storm rolling in over the plain, lightning flickering in its clouds',
  swatch: ['#2e3a52', '#e8b25c'],
  seed: 17,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    const sunSign = rng.sign();
    const sunDir = sunDirection(look + sunSign * rng.range(P.sunAz[0], P.sunAz[1]), rng.range(P.sunEl[0], P.sunEl[1]));
    const fwd = heading(look);
    const side = heading(look + 90);
    const toWorld = (u, v) => [fwd.x * v + side.x * u, fwd.z * v + side.z * u];
    const ox = rng.range(0, 1000);
    const sunU = new THREE.Vector2(sunDir.x, sunDir.z).normalize().dot(new THREE.Vector2(side.x, side.z));

    // The default sky is replaced by the storm sky below; hide it so it costs nothing.
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.35,
      sunDir,
      sunColor: [P.sun, P.sunK],
      glow: [0.7, 10, 40, 0.8],
      horizonGlow: P.horizonGlow ?? 1.1,
      fog: { density: 0.00017, falloff: 0.0025, base: 0, tint: P.fogTint, noise: [0, 0.01, 0, 0] },
      clouds: { cover: rng.range(0.3, 0.45), scale: 1.1, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.8, height: 0.18, wind: [0.002, -0.004] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // --- The storm.
    const storm = {
      D: rng.range(4.2, 5.2),
      baseH: rng.range(1.0, 1.2),
      shelfH: rng.range(0.5, 0.65),
      coreU: -Math.sign(sunU) * rng.range(0.5, 3),
    };
    const flashU = {
      uFlash: { value: 0 },
      uFlashDir: { value: new THREE.Vector3(0, 0.2, -1).normalize() },
      uFlashC: { value: new THREE.Color(...lin(P.flash[0], P.flash[1])) },
    };
    scene.add(
      stormSky(atmo, {
        uFwd: { value: new THREE.Vector2(fwd.x, fwd.z) },
        uSide: { value: new THREE.Vector2(side.x, side.z) },
        uD: { value: storm.D },
        uBow: { value: rng.range(0.2, 0.35) },
        uBaseH: { value: storm.baseH },
        uShelfH: { value: storm.shelfH },
        uTopH: { value: rng.range(10, 13) },
        uFlankH: { value: rng.range(2.0, 2.7) },
        uCoreU: { value: storm.coreU },
        uCoreW: { value: rng.range(4, 6) },
        uFarSun: { value: rng.range(16, 22) },
        uFarOther: { value: 70 },
        uSunU: { value: sunU },
        uLean: { value: -Math.sign(sunU) * rng.range(0.1, 0.35) },
        uReach: { value: P.reach },
        uSeed: { value: rng.range(0, 50) },
        uDark: { value: new THREE.Color(...lin(...P.dark)) },
        uMid: { value: new THREE.Color(...lin(...P.mid)) },
        uLitC: { value: new THREE.Color(...lin(...P.lit)) },
        uUnder: { value: new THREE.Color(...lin(...P.under)) },
        uRainC: { value: new THREE.Color(...lin(...P.rain)) },
        uRainLit: { value: new THREE.Color(...lin(...P.rainLit)) },
        uRimC: { value: new THREE.Color(...lin(...P.rim)) },
        ...flashU,
      }),
    );

    // --- The plain: long gentle swells, a low rise for the lone tree, and low hills far off under the storm.
    const treeU = -Math.sign(sunU || 1) * rng.range(40, 110);
    const treeV = rng.range(260, 420);
    const height = (x, z) => {
      const v = x * fwd.x + z * fwd.z;
      const u = x * side.x + z * side.z;
      const swell = fbm2(noise, x / 520 + ox, z / 520, 3) * 9 + fbm2(noise, x / 160 + ox, z / 160, 2) * 1.6;
      const rise = 5 * Math.exp(-((u - treeU) ** 2 + (v - treeV) ** 2) / (90 * 90));
      const hills = (0.35 + 0.65 * ridged2(noise, u / 2400 + ox, v / 2400, 4)) * 160 * smoothstep(2600, 5600, v);
      // you stand on a low crest, looking out over the plain as it runs away towards the storm
      const crest = 13 * Math.exp(-(((v + 10) / 95) ** 2)) * (0.75 + 0.25 * Math.exp(-((u / 700) ** 2)));
      const flatNear = 0.25 + 0.75 * smoothstep(60, 300, Math.abs(v));
      return swell * flatNear + rise + hills + crest;
    };
    const light = { sunDir, sun: lin(P.sun, 2.5 * P.sunK), sky: lin(P.fill, 0.5), ground: lin(P.bounce, 0.35) };
    const [cx, cz] = toWorld(0, 3600);
    const terrain = buildTerrain({
      atmo,
      size: 9600,
      segments: 340,
      center: [cx, cz],
      height,
      albedo: () => [1, 1, 1],
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 8,
      shadowReach: 0.25,
      aoStrength: 0.01,
    });
    const windDir = new THREE.Vector2(-fwd.x, -fwd.z).add(new THREE.Vector2(side.x, side.z).multiplyScalar(rng.range(-0.4, 0.4))).normalize();
    const shared = {
      uWindDir: { value: windDir },
      uFwdG: { value: new THREE.Vector2(fwd.x, fwd.z) },
      uSideG: { value: new THREE.Vector2(side.x, side.z) },
      uShadowLine: { value: new THREE.Vector4(rng.range(480, 820), Math.sign(sunU) * rng.range(0.15, 0.4), 320, 50) },
      uShadeTint: { value: new THREE.Color(...P.shade) },
    };
    // Re-light the plain as a field of grass rather than bare ground: upright blades catch a low sun
    // even where the ground itself only grazes it, and slopes turned to the sun glow brighter.
    {
      const pos = terrain.mesh.geometry.attributes.position;
      const col = terrain.mesh.geometry.attributes.color;
      const flat = Math.max(sunDir.y, 0.2);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const [nx, ny, nz] = terrain.normalAt(x, z);
        const ndl = Math.max(0, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
        const direct = (0.3 + 0.7 * Math.min(1.6, ndl / flat)) * terrain.shadowAt(x, z);
        const up = ny * 0.5 + 0.5;
        for (let k = 0; k < 3; k++) col.array[i * 3 + k] = light.sun[k] * direct * 0.75 + light.ground[k] + (light.sky[k] - light.ground[k]) * up;
      }
      col.needsUpdate = true;
    }
    terrain.mesh.material.dispose();
    terrain.mesh.material = withStormGround(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      ...shared,
      uGold: { value: new THREE.Color(...lin(P.gold)) },
      uStraw: { value: new THREE.Color(...lin(P.straw)) },
      uGreen: { value: new THREE.Color(...lin(P.green)) },
      uEarth: { value: new THREE.Color(...lin(P.earth)) },
    });
    scene.add(terrain.mesh);
    const flashMats = [terrain.mesh.material];

    // --- Grass tufts around you, denser and finer close by.
    const tuftMat = withGustSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, shared);
    flashMats.push(tuftMat);
    const tufts = (geometry, count, r0, r1, k0, k1) => {
      const mesh = new THREE.InstancedMesh(geometry, tuftMat, count);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const s = new THREE.Vector3();
      const p = new THREE.Vector3();
      const c = new THREE.Color();
      let placed = 0;
      for (let tries = 0; placed < count && tries < count * 6; tries++) {
        const r = r0 + (r1 - r0) * Math.pow(rng.next(), 1.6);
        const a = rng.range(-1.25, 1.25);
        const u = Math.sin(a) * r + rng.range(-3, 3);
        const v = Math.cos(a) * r - 2;
        const [x, z] = toWorld(u, v);
        const k = rng.range(k0, k1) * (0.75 + 0.5 * (noise.noise(x / 9 + ox, z / 9) * 0.5 + 0.5));
        p.set(x, terrain.heightAt(x, z) - 0.05, z);
        e.set(rng.range(-0.12, 0.12), rng.range(0, Math.PI * 2), rng.range(-0.12, 0.12));
        q.setFromEuler(e);
        s.set(k * rng.range(0.9, 1.4), k, k * rng.range(0.9, 1.4));
        m.compose(p, q, s);
        mesh.setMatrixAt(placed, m);
        const b = rng.range(0.8, 1.12);
        mesh.setColorAt(placed, c.setRGB(b * rng.range(0.97, 1.06), b, b * rng.range(0.9, 1.0)));
        placed++;
      }
      mesh.count = placed;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      return mesh;
    };
    scene.add(tufts(tuftGeometry(rng, light, { blades: 22, base: P.tuftBase, tip: P.tuftTip }), 2300, 1.2, 24, 0.45, 0.98));
    scene.add(tufts(tuftGeometry(rng, light, { blades: 11, base: P.tuftBase, tip: P.tuftTip, segments: 2 }), 3000, 17, 62, 0.7, 1.15));
    // short new grass filling the ground between them
    scene.add(tufts(tuftGeometry(rng, light, { blades: 12, base: P.tuftBase, tip: P.fresh, segments: 2 }), 3400, 1.0, 26, 0.2, 0.42));
    // clumps standing up out of the plain further off, so it reads as grass and not as sand
    scene.add(tufts(tuftGeometry(rng, light, { blades: 8, base: P.tuftBase, tip: P.tuftTip, segments: 1 }), 5200, 55, 420, 1.0, 1.9));

    // --- A line of power poles running off towards the storm, and a lone tree on its low rise.
    const poleSide = -Math.sign(treeU);
    const poleAz = (look + poleSide * rng.range(12, 24)) * (Math.PI / 180);
    const poleDir = [Math.sin(poleAz - look * (Math.PI / 180)), Math.cos(poleAz - look * (Math.PI / 180))]; // in (u, v)
    const pole0 = [poleSide * rng.range(16, 30), rng.range(10, 24)];
    const spacing = rng.range(55, 70);
    const nPoles = 46;
    const poles = new THREE.InstancedMesh(poleGeometry(light), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), nPoles);
    flashMats.push(poles.material);
    const armEnds = [];
    {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -poleAz);
      const s = new THREE.Vector3(1, 1, 1);
      const c = new THREE.Color();
      for (let i = 0; i < nPoles; i++) {
        const u = pole0[0] + poleDir[0] * spacing * i + rng.range(-1, 1);
        const v = pole0[1] + poleDir[1] * spacing * i;
        const [x, z] = toWorld(u, v);
        const y = terrain.heightAt(x, z) - 0.3;
        const lean = new THREE.Quaternion().setFromEuler(new THREE.Euler(rng.range(-0.03, 0.03), 0, rng.range(-0.03, 0.03)));
        const qi = q.clone().premultiply(lean);
        m.compose(new THREE.Vector3(x, y, z), qi, s);
        poles.setMatrixAt(i, m);
        const lit = 1 - 0.6 * smoothstep(shared.uShadowLine.value.x - 100, shared.uShadowLine.value.x + 100, v);
        poles.setColorAt(i, c.setRGB(lit, lit, lit * 1.05));
        const ends = [-1.1, 0, 1.1].map((ax) => new THREE.Vector3(ax, ax === 0 ? 10.8 : 10.06, 0).applyQuaternion(qi).add(new THREE.Vector3(x, y, z)));
        armEnds.push(ends);
      }
      poles.computeBoundingSphere();
    }
    scene.add(poles);
    // the wires sag between the poles
    {
      const pts = [];
      for (let i = 0; i + 1 < armEnds.length; i++) {
        for (let w = 0; w < 3; w++) {
          const a = armEnds[i][w];
          const b = armEnds[i + 1][w];
          const seg = 8;
          for (let k = 0; k < seg; k++) {
            for (const t of [k / seg, (k + 1) / seg]) {
              const p = a.clone().lerp(b, t);
              p.y -= Math.sin(t * Math.PI) * 1.1;
              pts.push(p.x, p.y, p.z);
            }
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const wires = new THREE.LineSegments(g, withAtmosphere(new THREE.LineBasicMaterial({ color: new THREE.Color(...lin('#1c1a1a')), transparent: true, opacity: 0.8 }), atmo));
      scene.add(wires);
    }

    const tree = broadleafGeometry({
      rng,
      light,
      bark: lin('#2a2016'),
      leafDark: lin('#141c0e'),
      leafLight: lin('#4a5626'),
      leafTip: lin('#867c40'),
      puffs: 64,
      puffSize: [0.055, 0.105],
      spread: 0.52,
      crown: 0.56,
      translucency: 0.25,
      detail: 1,
      speckle: 0.3,
      underside: 0.75,
    });
    const treeMesh = new THREE.InstancedMesh(tree, withGustSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, shared, { amount: 0.025, key: 'tree' }), 1);
    flashMats.push(treeMesh.material);
    {
      const [x, z] = toWorld(treeU, treeV);
      const k = rng.range(14, 18);
      treeMesh.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(x, terrain.heightAt(x, z) - 0.4, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, 6)), new THREE.Vector3(k * 1.15, k, k * 1.15)));
      treeMesh.setColorAt(0, new THREE.Color(1, 1, 1));
      treeMesh.computeBoundingSphere();
    }
    scene.add(treeMesh);

    // Low scrub dotted over the plain, for scale and texture as it runs away into the distance.
    {
      const parts = [0, 1, 2].map((i) => {
        const c = new THREE.Vector3(rng.range(-0.3, 0.3), 0.1, rng.range(-0.3, 0.3));
        return paint(prep(puff(c, rng.range(0.35, 0.5), rng.range(0.55, 0.75), 0, 0.2)), (x, y) => mix3(lin('#4a4420'), lin('#a89a4e'), smoothstep(-0.1, 0.45, y)));
      });
      const shrub = bakeLight(mergeGeometries(parts), light, { translucency: 0.2 });
      parts.forEach((g) => g.dispose());
      const shrubMat = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      flashMats.push(shrubMat);
      const line = shared.uShadowLine.value;
      scene.add(
        scatterInstances({
          geometry: shrub,
          material: shrubMat,
          count: 600,
          rng,
          area: [-2600, 2600, -2600, 2600],
          heightAt: terrain.heightAt,
          accept: (x, z) => {
            const v = x * fwd.x + z * fwd.z;
            const u = x * side.x + z * side.z;
            if (v < 90 || v > 2600 || Math.abs(u) > v * 1.1 + 100) return false;
            if (rng.next() > 220 / v) return false; // as many near as far, on screen
            return noise.noise(x / 260 + ox, z / 260) > 0.05 ? 1 : 0.6;
          },
          minScale: 1.6,
          maxScale: 3.4,
          aspect: [1.0, 1.6],
          shade: (x, z) => {
            const v = x * fwd.x + z * fwd.z;
            const u = x * side.x + z * side.z;
            return (0.65 + 0.35 * terrain.shadowAt(x, z)) * (1 - 0.6 * smoothstep(line.x + u * line.y - 60, line.x + u * line.y + 60, v));
          },
        }),
      );
    }

    // --- Lightning. A handful of strokes is built once; each flash shows one at a random spot inside
    // the storm. Flashes are worked out from the time alone (one chance per slot of a few seconds),
    // so the same seed always flickers the same way.
    const bolts = [];
    for (let i = 0; i < 5; i++) {
      const mesh = new THREE.Mesh(boltGeometry(rng), boltMaterial(lin(P.flash[0], 1)));
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      scene.add(mesh);
      bolts.push(mesh);
    }
    const flashSeed = Math.floor(rng.next() * 1e9);
    const period = P.period;
    const flashEvent = (slot) => {
      if (slot < 1) return null;
      const r = makeRng((flashSeed + slot * 7919) >>> 0);
      // the first flash always comes, a few seconds in, and always reaches the ground
      const first = slot === 1;
      if (!first && r.next() > P.chance) return null;
      const start = slot * period + (first ? 0.3 : r.range(0.05, 0.75)) * period;
      const cg = first || r.next() < P.cg;
      const strokes = [];
      let s = 0;
      const n = 1 + Math.floor(r.next() * 3.5);
      for (let i = 0; i < n; i++) {
        strokes.push([s, i === 0 ? 1 : r.range(0.45, 0.95)]);
        s += r.range(0.06, 0.17);
      }
      const az = r.range(-28, 28) - Math.sign(sunU) * 6;
      return {
        start,
        cg,
        strokes,
        bolt: Math.floor(r.next() * bolts.length),
        az,
        dist: r.range(0.5, 1.6), // in km beyond the front
        flip: r.sign(),
        up: r.range(1.6, 4.5), // height of an in-cloud flash, km
        end: s + 0.35,
      };
    };
    const intensity = (ev, dt) => {
      let I = 0;
      for (const [t0, a] of ev.strokes) if (dt >= t0) I += a * Math.exp(-(dt - t0) * 16);
      return Math.min(I, 1.4);
    };

    const baseColors = flashMats.map((m) => m.color.clone());
    const zen0 = atmo.uniforms.uZenith.value.clone();
    const hor0 = atmo.uniforms.uHorizon.value.clone();
    const flashLin = new THREE.Color(...lin(P.flash[0], 1));
    let shown = null;
    const tmp = new THREE.Vector3();

    let smoothY = null;
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.55, 0.45, 1.3],
        godRays: { strength: 0.3, threshold: 6.0, tint: P.rim[0] },
        vignette: 0.45,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const u = Math.sin(t * 0.012) * 6;
        const v = Math.sin(t * 0.008) * 4;
        const [x, z] = toWorld(u, v);
        const y = terrain.heightAt(x, z) + 1.45;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.05;
        pos.set(x, smoothY, z);
        // on a tall, narrow screen turn a little towards the heart of the storm
        const narrow = smoothstep(1.3, 0.6, camera.aspect);
        const aim = heading(look + Math.sin(t * 0.01) * 3 - Math.sign(sunU) * 6 * narrow);
        target.set(pos.x + aim.x * 1000, pos.y + 1000 * Math.tan((7 + 2 * narrow) * (Math.PI / 180)), pos.z + aim.z * 1000);
      },
      update(t) {
        const slot = Math.floor(t / period);
        let ev = null;
        for (const s of [slot, slot - 1]) {
          const e = flashEvent(s);
          if (e && t >= e.start && t < e.start + e.end) ev = e;
        }
        let I = 0;
        if (shown && shown !== (ev && bolts[ev.bolt])) shown.visible = false;
        shown = null;
        if (ev) {
          I = intensity(ev, t - ev.start);
          const a = (look + ev.az) * (Math.PI / 180);
          const dir = heading(look + ev.az);
          const ca = Math.max(Math.cos(ev.az * (Math.PI / 180)), 0.2);
          const dKm = storm.D / ca + ev.dist;
          const cam = camera.position;
          if (ev.cg) {
            const bolt = bolts[ev.bolt];
            const x = cam.x + dir.x * dKm * 1000;
            const z = cam.z + dir.z * dKm * 1000;
            const H = storm.baseH * 1000 * 1.05;
            bolt.position.set(x, -20, z);
            bolt.rotation.set(0, -a, 0);
            bolt.scale.set(H * ev.flip, H, H);
            bolt.material.uniforms.uI.value = I;
            bolt.visible = I > 0.01;
            shown = bolt;
            tmp.set(x, H * 0.85, z).sub(cam).normalize();
          } else {
            tmp.set(dir.x * dKm, ev.up, dir.z * dKm).normalize();
          }
          flashU.uFlashDir.value.copy(tmp);
        }
        flashU.uFlash.value = I * (ev && !ev.cg ? 0.9 : 1);
        // the whole scene catches the flash, the land a little cooler and brighter
        const g = I * 0.45;
        flashMats.forEach((m, i) => {
          const b = baseColors[i];
          m.color.setRGB(b.r * (1 + g * flashLin.r), b.g * (1 + g * flashLin.g), b.b * (1 + g * flashLin.b));
        });
        atmo.uniforms.uZenith.value.copy(zen0).lerp(flashLin, I * 0.06);
        atmo.uniforms.uHorizon.value.copy(hor0).lerp(flashLin, I * 0.12);
      },
    };
  },
};
