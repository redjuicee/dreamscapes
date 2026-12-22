import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { bakeLight, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { createStalks, foliageMaterial, frondPlant, leafyShrub, leafyTree, plant } from '../flora.js';
import { clamp, fbm2, heading, lin, makeRng, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // pink-gold sunrise, the paddies flooded for planting: mostly mirrors
    zenith: '#2f5aa6', horizon: '#ffb890', ground: '#2a2a32', sun: '#ffcb96', fogTint: '#dcc4c4', fill: '#98a8cc',
    cloudLit: ['#ffc4a0', 1.35], cloudShade: '#6c5c8e', water: 0.5,
    riceA: '#9cc24e', riceB: '#5f8e32', bank: '#5d6a34', bund: '#7c8a44', mud: '#4a3a30', forest: '#1d3424', forestB: '#2f4a2c',
    exposure: 0.9, grade: { contrast: 1.1, saturation: 1.12, lift: '#0e0a12', gain: '#fff6ee' },
  },
  {
    // bright growing season: young green rice, only a few paddies still flooded
    zenith: '#3a6cb4', horizon: '#ffcf9a', ground: '#26302c', sun: '#ffd6a0', fogTint: '#ead8c0', fill: '#a4b0c4',
    cloudLit: ['#ffe2bc', 1.35], cloudShade: '#7c8098', water: 0.3,
    riceA: '#a6d44a', riceB: '#4f9a2c', bank: '#56702e', bund: '#86a040', mud: '#3e3426', forest: '#1a3420', forestB: '#2c5028',
    exposure: 0.86, grade: { contrast: 1.1, saturation: 1.12, lift: '#06101a', gain: '#fffaf0' },
  },
  {
    // golden harvest: ripe rice in amber steps, the odd paddy already cut and flooded
    zenith: '#3a5694', horizon: '#ffb86c', ground: '#2c2a2c', sun: '#ffbc74', fogTint: '#ecc8a8', fill: '#aab0d0',
    cloudLit: ['#ffcc94', 1.35], cloudShade: '#76648a', water: 0.16,
    riceA: '#f0c04a', riceB: '#c48c2a', bank: '#62703a', bund: '#8e8a44', mud: '#4a3826', forest: '#1e3020', forestB: '#3a4a26',
    exposure: 0.86, grade: { contrast: 1.12, saturation: 1.1, lift: '#120a10', gain: '#fff2e2' },
  },
];

// The terraces are painted per pixel from the smooth hill height H, which the mesh carries in an
// attribute. Each step of uStep metres in H is one paddy: a flat floor with a low earth bund on
// its outer edge, then a riser of grassy bank climbing to the next paddy. Because H is smooth, the
// terraces follow the contours exactly, on a plain smooth mesh. Flooded paddies are mirrors that
// reflect the shared sky and catch a soft glint of the sun; the rest hold young or ripe rice that glows
// when the low sun shines through it.
function withTerraces(material, atmo, u) {
  withAtmosphere(material, atmo);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\n' +
          NOISE_GLSL +
          'uniform float uSeed;\nattribute vec4 aTerr;\nattribute float aSun;\nvarying vec4 vTerr;\nvarying float vSun;\nvarying vec3 vTerrWorld;\nvarying vec4 vSlow;',
      )
      .replace(
        'vAtmoView = mvPosition.xyz;',
        /* glsl */ `vAtmoView = mvPosition.xyz;
        vTerr = aTerr;
        vSun = aSun;
        vTerrWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        // slow noise is worked out per vertex: the paddy walls' wander, where the flooded paddies
        // cluster, and where meadows break up the woods
        vSlow = vec4(dsNoise(vTerrWorld.xz * 0.018), dsNoise(vTerrWorld.xz * 0.018 + 9.0),
                     dsNoise(vTerrWorld.xz * 0.0045 + uSeed), dsNoise(vTerrWorld.xz * 0.012 + 5.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
          /* glsl */ `
        varying vec4 vTerr;      // smooth hill height, how terraced (0..1), and the height's gradient
        varying float vSun;      // baked sun visibility (terrain shadows)
        varying vec3 vTerrWorld;
        varying vec4 vSlow;
        uniform float uStep;
        uniform float uWater;
        uniform float uSeed;
        uniform vec3 uSunLight;
        uniform vec3 uRiceA;
        uniform vec3 uRiceB;
        uniform vec3 uBank;
        uniform vec3 uBund;
        uniform vec3 uMud;
        uniform vec3 uForest;
        uniform vec3 uForestB;

        // Box-filtered periodic stripe: how much of the pixel's footprint [x - fw/2, x + fw/2] falls
        // inside [a, b] of each unit period. Keeps the thin bunds and risers from shimmering.
        float stripeInt(float x, float a, float b) { return floor(x) * (b - a) + clamp(fract(x), a, b) - a; }
        float stripe(float x, float a, float b, float fw) {
          fw = max(fw, 1e-4);
          return (stripeInt(x + fw * 0.5, a, b) - stripeInt(x - fw * 0.5, a, b)) / fw;
        }

        vec3 terraceShade(vec3 amb) {
          vec3 P = vTerrWorld;
          float H = vTerr.x;
          float T = vTerr.y;
          vec2 g = vTerr.zw;
          float gl = max(length(g), 1e-3);
          vec3 V = normalize(P - cameraPosition);
          vec3 L = uSunDir;
          float sun = vSun;
          float px = length(fwidth(P.xz));   // metres of ground per pixel
          float q = H / uStep;
          float aa = fwidth(q);

          // untouched ground: forest and scrub on the crests, the cliffs and the far ridges
          float tmix = smoothstep(0.3, 0.7, T);
          vec3 forest = vec3(0.0);
          if (tmix < 1.0) {
            vec3 nSlope = normalize(vec3(-g.x, 1.0, -g.y));
            float fn = dsNoise(P.xz * 0.045) * 0.6 + dsNoise(P.xz * 0.19) * 0.4;
            float meadow = smoothstep(0.45, 0.7, vSlow.w) * (1.0 - smoothstep(40.0, 120.0, H - 20.0) * 0.6);
            // tree crowns: lumps lit on the sun side, fading to their average once they get small
            vec2 cp = P.xz * 0.13;
            float crowns = dsNoise(cp) * 0.65 + dsNoise(cp * 2.3 + 4.0) * 0.35;
            float lumpy = (1.0 - smoothstep(0.3, 1.2, px * 0.13)) * (1.0 - meadow);
            forest = mix(mix(uForest, uForestB, fn), uBank * (0.8 + 0.3 * fn), meadow) * (amb + uSunLight * max(dot(nSlope, L), 0.0) * sun);
            forest *= mix(1.0, 0.45 + 1.1 * crowns * crowns, lumpy);
            if (tmix <= 0.0) return forest;
          }

          float k = floor(q);
          float f = q - k;
          // the riser and the bund keep their size in metres, whatever the slope
          float w = clamp(3.2 * gl / uStep, 0.1, 0.5);
          float b = clamp(0.8 * gl / uStep, 0.03, 0.16);
          float rs = 1.0 - w;
          float riser = stripe(q, rs, 1.0, aa * 1.2);
          float bund = stripe(q, 0.0, b, aa * 1.2);
          // past a pixel or so per step, paddies blur together: blend their kind into the local mix
          float blur = smoothstep(0.28, 0.6, aa);

          // little walls split each terrace into paddies along the contour
          vec2 warp = vSlow.xy - 0.5;
          vec2 cg = (P.xz + warp * 70.0) / vec2(46.0, 42.0) + dsHash12(vec2(k, 3.1)) * 7.0;
          vec2 cid = floor(cg);
          vec2 ce = abs(fract(cg) - 0.5);
          vec2 cw = fwidth(cg);
          vec2 dv = smoothstep(vec2(0.488) - cw, vec2(0.488), ce);
          float divider = max(dv.x, dv.y) * (1.0 - smoothstep(0.004, 0.012, max(cw.x, cw.y)));
          // a paddy's kind runs along its terrace for a while, rather than flipping cell by cell
          float hp = mix(dsHash12(vec2(k * 0.731, 5.7) + uSeed), dsHash12(cid + vec2(k * 7.31, k * 1.73) + uSeed), 0.5);
          float hp2 = dsHash12(cid * 1.7 + vec2(k * 3.1, 11.0) + uSeed);

          // flooded paddies cluster on some slopes and thin out on others
          float wl = uWater + (vSlow.z - 0.5) * 0.9;
          float isWater = mix(step(hp, wl), clamp(wl, 0.0, 1.0), blur);
          // and the odd paddy freshly ploughed: bare wet mud
          float isMud = (1.0 - blur) * step(wl, hp) * step(hp, wl + 0.06);

          // self shadow: with the sun on the uphill side, the riser above shades the back of the paddy
          vec2 Lh = normalize(L.xz + 1e-5);
          float tanE = L.y / max(length(L.xz), 1e-3);
          float up = dot(g, Lh);
          float dq = max(up, 0.0) / max(tanE, 0.02);
          float selfSh = up > 0.0 ? smoothstep(dq - 0.04 - aa, dq + 0.04 + aa, rs - f) : 1.0;

          // fine detail fades out before it gets small enough to shimmer
          float near = 1.0 - smoothstep(0.25, 0.7, px);
          float rip = 1.0 - smoothstep(0.2, 0.5, px);
          vec3 fill = vec3(0.0);
          if (isWater > 0.01) {
            // water: a mirror of the shared sky, ruffled a little, darker where you look straight down
            // into the mud. The sun's own disc is left out: a soft glint stands in, so it can't flare.
            vec3 nW = vec3(0.0, 1.0, 0.0);
            if (rip > 0.0) {
              vec2 rp = P.xz * 0.9 + vec2(uTime * 0.25, uTime * 0.17);
              float r = 0.04 * rip * (0.4 + 0.6 * hp2);
              nW = normalize(vec3((dsNoise(rp) - 0.5) * r, 1.0, (dsNoise(rp + 7.3) - 0.5) * r));
            }
            vec3 R = reflect(V, nW);
            R.y = max(R.y, 0.002);
            float cosT = clamp(-V.y, 0.0, 1.0);
            float F = mix(0.15, 1.0, pow(1.0 - cosT, 3.0)) * (0.75 + 0.3 * hp2);
            // (the sky's base gradient only: clouds in the reflection cost more than they show)
            vec3 sky = atmoBase(R) + uSunColor * (pow(max(dot(R, L), 0.0), 900.0) * 1.6 + pow(max(dot(R, L), 0.0), 60.0) * 0.25);
            // a muddy film takes the edge off the deep blue overhead
            sky = mix(vec3(dot(sky, vec3(0.3, 0.5, 0.2))) * vec3(1.04, 1.0, 0.96), sky, 0.56);
            vec3 wc = mix(uMud * amb * 0.8, sky, F);
            // a few flooded paddies already hold rows of seedlings poking through
            if (near > 0.0 && hp2 > 0.62) {
              float seedl = near * stripe(q * 14.0, 0.0, 0.3, aa * 14.0) * smoothstep(0.3, 0.6, dsNoise(P.xz * 0.5));
              wc = mix(wc, uRiceA * (amb + uSunLight * 0.3 * sun), seedl * 0.5);
            }
            fill = wc * isWater;
          }
          if (isWater < 0.99) {
            // rice: young plants or ripe heads, a little different from paddy to paddy, glowing
            // when the low sun shines through them
            float mot = dsNoise(P.xz * 0.35) * 0.5 + (near > 0.0 ? dsNoise(P.xz * 1.6) * 0.5 * near : 0.0) + 0.25 * (1.0 - near);
            vec3 rice = mix(uRiceA, uRiceB, hp2 * 0.95 + mot * 0.3) * (0.72 + 0.45 * mot);
            // plants stand in tufts: close by, each clump catches the light on its own
            rice *= mix(1.0, 0.62 + 0.76 * dsNoise(P.xz * 3.1), near);
            float towardsSun = max(dot(V, L), 0.0);
            // rows of plants following the contour, close by
            rice *= 1.0 - 0.25 * near * stripe(q * 12.0, 0.0, 0.4, aa * 12.0);
            vec3 rc = rice * (amb + uSunLight * (max(L.y, 0.0) * 1.6 + 0.12) * sun * selfSh)
                    + rice * uSunLight * pow(towardsSun, 5.0) * sun * selfSh * 0.4;
            vec3 mud = uMud * (1.6 + 0.4 * mot) * (amb + uSunLight * (max(L.y, 0.0) + 0.1) * sun * selfSh);
            fill += mix(rc, mud, isMud) * (1.0 - isWater);
          }

          // the floor darkens a little at the foot of the wall above it
          vec3 paddy = fill * mix(0.72, 1.0, smoothstep(0.0, 0.12 + aa, rs - f) * (1.0 - blur) + blur);
          // bunds and walls: thin earth and grass lines catching the light
          vec3 bundCol = uBund * (amb + uSunLight * (max(L.y, 0.0) + 0.25) * sun);
          paddy = mix(paddy, bundCol, max(bund, divider * (1.0 - riser)));

          // the riser: a steep grassy bank facing downhill
          vec3 nR = normalize(vec3(-g.x / w, 1.0, -g.y / w));
          float bn = dsNoise(P.xz * 0.6 + k) * 0.5 + 0.5;
          vec3 bank = mix(uBank, uMud * 1.3, bn * 0.4) * (amb * (0.55 + 0.45 * nR.y) + uSunLight * max(dot(nR, L), 0.0) * sun);
          // a wall that faces away from you shows only as the dark gap below the bund
          bank *= mix(0.35, 1.0, smoothstep(-0.05, 0.25, dot(nR, -V)));
          vec3 terr = mix(paddy, bank, riser);

          // once the steps shrink below a pixel, settle into their average colour
          terr = mix(terr, mix(fill, bank, w), blur);
          return mix(forest, terr, tmix);
        }

        void main() {`,
      )
      .replace('gl_FragColor.rgb = atmoFog(', 'gl_FragColor.rgb = terraceShade(vColor.rgb);\ngl_FragColor.rgb = atmoFog(');
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-rice-terraces';
  return material;
}

// Sheets of valley mist: stacked, drifting translucent layers that fade where they meet the
// hillsides (a small height map of the ground says how deep it lies) and glow towards the sun.
function valleyMist({ atmo, heightAt, center, size, levels, thickness, opacity }) {
  const res = 192;
  const range = 160;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = center[0] - size / 2 + ((i + 0.5) / res) * size;
      const z = center[1] - size / 2 + ((j + 0.5) / res) * size;
      data[j * res + i] = Math.round(clamp(heightAt(x, z) / range, 0, 1) * 255);
    }
  }
  const ground = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  ground.magFilter = THREE.LinearFilter;
  ground.minFilter = THREE.LinearFilter;
  ground.needsUpdate = true;

  const geometry = new THREE.PlaneGeometry(size, size, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  const group = new THREE.Group();
  levels.forEach((y, k) => {
    const material = new THREE.ShaderMaterial({
      name: 'ValleyMist',
      uniforms: {
        ...atmo.uniforms,
        uGroundMap: { value: ground },
        uArea: { value: new THREE.Vector4(center[0] - size / 2, center[1] - size / 2, size, range) },
        uThickness: { value: thickness },
        uOpacity: { value: opacity * (1 - k * 0.2) },
        uLayer: { value: k * 17.3 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        varying vec3 vView;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          vec4 mv = viewMatrix * w;
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader:
        NOISE_GLSL +
        ATMO_GLSL +
        /* glsl */ `
        uniform sampler2D uGroundMap;
        uniform vec4 uArea;
        uniform float uThickness;
        uniform float uOpacity;
        uniform float uLayer;
        varying vec3 vWorld;
        varying vec3 vView;
        void main() {
          vec2 uv = (vWorld.xz - uArea.xy) / uArea.z;
          float ground = texture2D(uGroundMap, uv).r * uArea.w;
          float depth = smoothstep(0.0, uThickness, vWorld.y - ground);
          vec2 p = vWorld.xz * vec2(0.003, 0.006) + uLayer;
          vec2 drift = vec2(0.014, 0.005) * uTime;
          float n = dsNoise(p + drift) * 0.6 + dsNoise(p * 2.7 - drift * 1.6) * 0.28 + dsNoise(p * 7.1 + drift) * 0.12;
          float streak = dsNoise(vec2(p.x * 0.6, p.y * 4.0) - drift * 2.0);
          float a = smoothstep(0.28, 0.8, n) * (0.4 + 0.6 * streak) * depth * uOpacity;
          float dist = length(vView);
          a *= smoothstep(8.0, 60.0, dist) * (1.0 - smoothstep(1400.0, 3200.0, dist));
          vec3 rd = (vWorld - cameraPosition) / dist;
          float sd = max(dot(rd, uSunDir), 0.0);
          vec3 col = atmoBase(normalize(vec3(rd.x, 0.04, rd.z)));
          col = mix(col, uFogTint.rgb * 1.1, 0.4) + uSunColor * (0.3 * pow(sd, 4.0) + 0.7 * pow(sd, 24.0));
          col *= 0.85 + 0.3 * n;
          col = atmoFog(col, vView);
          gl_FragColor = vec4(col, a);
        }`,
      transparent: true,
      depthWrite: false,
    });
    const sheet = new THREE.Mesh(geometry, material);
    sheet.position.set(center[0], y, center[1]);
    sheet.renderOrder = 5 + k;
    group.add(sheet);
  });
  // The page frees geometries and materials when the scene changes, but not textures held in
  // shader uniforms, so the shared mist geometry takes the height map with it.
  const disposeGeometry = geometry.dispose.bind(geometry);
  geometry.dispose = () => {
    ground.dispose();
    disposeGeometry();
  };
  return group;
}

// A small clump of trees for the far ridges: three rough puffs, light baked in.
function clumpGeometry(rng, light, dark, bright) {
  const parts = [];
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Vector3(rng.range(-0.25, 0.25), 0.45 + rng.range(-0.08, 0.12), rng.range(-0.25, 0.25));
    const g = puff(c, rng.range(0.28, 0.4), 0.8, 0, 0.2);
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    parts.push(paint(out, (x, y) => (y > c.y ? bright : dark)));
  }
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return bakeLight(geometry, light, { translucency: 0.3 });
}

// A little thatched field hut on stilts, about one unit across.
function hutGeometry(light) {
  const parts = [];
  const add = (g, col) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    parts.push(paint(out, () => col));
  };
  const wood = lin('#3a2a1e');
  const wall = lin('#8a6e4c');
  const thatch = lin('#a8844c');
  for (const [x, z] of [[-0.42, -0.32], [0.42, -0.32], [-0.42, 0.32], [0.42, 0.32]]) {
    const g = new THREE.CylinderGeometry(0.035, 0.04, 0.35, 5, 1, true);
    g.translate(x, 0.17, z);
    add(g, wood);
  }
  const box = new THREE.BoxGeometry(0.9, 0.42, 0.7);
  box.translate(0, 0.55, 0);
  add(box, wall);
  const roof = new THREE.ConeGeometry(0.85, 0.62, 4, 1, true);
  roof.rotateY(Math.PI / 4);
  roof.scale(1.15, 1, 0.95);
  roof.translate(0, 1.06, 0);
  add(roof, thatch);
  const geometry = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  geometry.computeVertexNormals();
  return bakeLight(geometry, light, { translucency: 0.1 });
}

export default {
  id: 'rice-terraces',
  title: 'Rice Terraces',
  subtitle: 'Sunrise on stepped hills, the paddies full of sky',
  swatch: ['#ffb894', '#6f9c3a'],
  seed: 21,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    // The sun has just cleared the far ridges, a little to one side, so the mirrors catch its glow.
    const sunDir = sunDirection(look + rng.sign() * rng.range(13, 19), rng.range(9.5, 12));
    const ox = rng.range(0, 1000);
    const step = rng.range(4.6, 5.6); // metres of hill height per terrace
    const fwd = heading(look);
    const side = heading(look + 90);
    // local frame: u runs across the view, w forward (away from the camera)
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, w) => [side.x * u + fwd.x * w, side.z * u + fwd.z * w];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.38,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.6, 10, 36, 0.8],
      horizonGlow: 0.7,
      fog: { density: 0.00024, falloff: 0.0045, base: 0, tint: [P.fogTint, 0.3], noise: [0.3, 0.003, 2, 0.8] },
      clouds: { cover: rng.range(0.34, 0.48), scale: 1.0, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.8, height: 0.25, wind: [0.003, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // The land, in the local frame. You stand high on a terraced hill that falls away into a
    // misty valley; across it a second terraced ridge, then ridge after ridge fading into the dawn.
    const camCrest = (u) => fbm2(noise, u / 650 + ox, 1.3, 2) * 50;
    const crest0 = camCrest(0);
    const midW = rng.range(560, 620);
    const midH = rng.range(165, 195);
    const parts = (u, w) => {
      const spur = fbm2(noise, u / 240 + ox, w / 300 - ox, 3); // spurs and gullies bend the contours
      const camPeak = 150 * (0.85 + 0.15 * fbm2(noise, u / 500 + ox, 7.7, 2));
      const cam = camPeak * Math.exp(-Math.pow((w + 130 - (camCrest(u) - crest0) + spur * 30) / 250, 2));
      // shoulders and gullies run down the far hill towards us, so its terraces sweep in and out
      const fold = noise.noise(u / 210 + ox, 5.9 + w / 1400) + 0.35 * noise.noise(u / 95 - ox, 2.2 + w / 700);
      const midWander = fbm2(noise, u / 800 + ox, 3.3, 2) * 90 + spur * 40 + fold * 92;
      const midPeak = midH * (0.75 + 0.25 * fbm2(noise, u / 380 + ox, 9.1, 3));
      const mid = midPeak * Math.exp(-Math.pow((w - midW - midWander) / 190, 2));
      const ridge = (w0, h, width, k) => {
        const wander = fbm2(noise, u / 900 + ox + k, k, 2) * 140;
        const crest = 0.62 + 0.38 * ridged2(noise, u / 800 + ox - k, k * 3.1, 4);
        return h * crest * Math.exp(-Math.pow((w - w0 - wander) / width, 2));
      };
      const far = ridge(1350, 250, 280, 1) + ridge(2300, 380, 420, 2) + ridge(3700, 600, 650, 3);
      const floor = 7 + fbm2(noise, u / 300 + ox, w / 300, 2) * 4;
      const ripple = spur * 9 * smoothstep(0, 30, cam + mid);
      return { h: floor + cam + mid + far + ripple, cam, mid, camPeak, midPeak };
    };
    const H = (x, z) => {
      const [u, w] = toLocal(x, z);
      return parts(u, w).h;
    };
    // How terraced the ground is: the hillsides between the valley floor and just below the crests,
    // with patches of forest left standing, and never on cliffs or on the far ridges.
    const terraced = (x, z, gradLen, known) => {
      const [u, w] = toLocal(x, z);
      const p = known ?? parts(u, w);
      const a = p.cam / (p.cam + p.mid + 1e-3);
      const top = a * p.camPeak + (1 - a) * p.midPeak;
      const local = p.cam + p.mid;
      let t = smoothstep(4, 14, local) * (1 - smoothstep(top - 22, top - 8, local));
      t *= 1 - smoothstep(850, 1000, w);
      // patches of forest left standing, mostly towards the crests
      t *= 1 - smoothstep(0.1, 0.3, noise.noise(x / 200 + ox, z / 200 - ox) * 0.45 + local / top - 0.85);
      t *= 1 - smoothstep(0.85, 1.15, gradLen);
      // the crest you stand on stays a grassy knoll
      t *= smoothstep(18, 40, Math.hypot(u, w));
      return t;
    };
    const sunLight = lin(P.sun, 3.2);
    const light = { sunDir, sun: sunLight, sky: lin(P.fill, 1.0), ground: lin(P.ground, 0.6) };
    // Three nested meshes, finer towards the camera: the painted steps bend wherever the mesh's
    // triangles do, so the terraced slopes need small triangles. Each coarser mesh sinks out of
    // the way inside the next finer one.
    const box = (size, w) => ({ size, center: toWorld(0, w) });
    const NEAR = box(520, 200);
    const MID = box(1500, 820);
    const inside = (b, x, z) => Math.min(b.size / 2 - Math.abs(x - b.center[0]), b.size / 2 - Math.abs(z - b.center[1]));

    // Each layer precomputes the smooth height, its gradient and the terrace mask on its own grid,
    // then builds a baked terrain whose vertex colours hold only the sky light (with its occlusion);
    // the sun is lit per pixel, because the painted terraces have their own normals.
    const layer = (size, segments, center, shape) => {
      const n = segments + 1;
      const cell = size / segments;
      const x0 = center[0] - size / 2;
      const z0 = center[1] - size / 2;
      const Hs = new Float32Array(n * n);
      const land = new Array(n * n); // kept, so the terrace mask needn't work it all out again
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const p = parts(...toLocal(x0 + i * cell, z0 + j * cell));
          land[j * n + i] = p;
          Hs[j * n + i] = p.h;
        }
      }
      const G = new Float32Array(n * n);
      const terr = new Float32Array(n * n * 4);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const idx = j * n + i;
          const gx = (Hs[j * n + Math.min(i + 1, segments)] - Hs[j * n + Math.max(i - 1, 0)]) / (cell * (i > 0 && i < segments ? 2 : 1));
          const gz = (Hs[Math.min(j + 1, segments) * n + i] - Hs[Math.max(j - 1, 0) * n + i]) / (cell * (j > 0 && j < segments ? 2 : 1));
          const gl = Math.hypot(gx, gz);
          const x = x0 + i * cell;
          const z = z0 + j * cell;
          const t = terraced(x, z, gl, land[idx]);
          terr.set([Hs[idx], t, gx, gz], idx * 4);
          G[idx] = shape(x, z, Hs[idx], t, gl);
        }
      }
      const at = (x, z) => G[Math.round((z - z0) / cell) * n + Math.round((x - x0) / cell)];
      const built = buildTerrain({
        atmo,
        size,
        segments,
        center,
        height: at,
        albedo: () => [1, 1, 1],
        sunDir,
        sun: [0, 0, 0],
        sky: light.sky,
        ground: light.ground,
        shadowSoftness: 6,
        shadowReach: 0.4,
        aoStrength: 0.03,
        aoRadius: 4,
      });
      built.mesh.geometry.setAttribute('aTerr', new THREE.BufferAttribute(terr, 4));
      return built;
    };

    const far = layer(7400, 210, toWorld(0, 2500), (x, z, h) => h - smoothstep(0, 30, inside(MID, x, z)) * 16);
    const mid = layer(MID.size, 220, MID.center, (x, z, h) => h - smoothstep(0, 30, inside(NEAR, x, z)) * 12);
    // Around you the steps are real: the ground is cut into level paddies with steep banks between them,
    // exactly where the shader paints them.
    const stepped = (x, z, h, t, gl) => {
      const q = h / step;
      const k = Math.floor(q);
      const f = q - k;
      const w = clamp((3.2 * gl) / step, 0.1, 0.5);
      const b = clamp((0.8 * gl) / step, 0.03, 0.16);
      const cut = step * (k + 0.5 + smoothstep(1 - w, 1, f)) - step * 0.5 + (f < b ? 0.3 : 0);
      const m = smoothstep(0.3, 0.7, t) * smoothstep(0, 14, inside(NEAR, x, z));
      return h + (cut - h) * m;
    };
    const near = layer(NEAR.size, 330, NEAR.center, stepped);
    const finest = (x, z) => (inside(NEAR, x, z) > 2 ? near : inside(MID, x, z) > 2 ? mid : far);
    const shadowAt = (x, z) => Math.min(finest(x, z).shadowAt(x, z), far.shadowAt(x, z));
    const groundAt = (x, z) => finest(x, z).heightAt(x, z);

    const uniforms = {
      uStep: { value: step },
      uWater: { value: P.water },
      uSeed: { value: rng.range(0, 100) },
      uSunLight: { value: new THREE.Color(...sunLight) },
      uRiceA: { value: new THREE.Color(...lin(P.riceA, 0.75)) },
      uRiceB: { value: new THREE.Color(...lin(P.riceB, 0.75)) },
      uBank: { value: new THREE.Color(...lin(P.bank, 0.8)) },
      uBund: { value: new THREE.Color(...lin(P.bund, 0.8)) },
      uMud: { value: new THREE.Color(...lin(P.mud)) },
      uForest: { value: new THREE.Color(...lin(P.forest)) },
      uForestB: { value: new THREE.Color(...lin(P.forestB)) },
    };
    for (const t of [far, mid, near]) {
      const pos = t.mesh.geometry.attributes.position;
      const sun = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) sun[i] = shadowAt(pos.getX(i), pos.getZ(i));
      t.mesh.geometry.setAttribute('aSun', new THREE.BufferAttribute(sun, 1));
      t.mesh.material.dispose();
      t.mesh.material = withTerraces(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, uniforms);
      scene.add(t.mesh);
    }

    // Woods on the crests and the untouched patches, and dark clumps along the far ridges.
    const plain = (key) => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.6, key });
    const treeLight = { sunDir, sun: lin(P.sun, 1.6), sky: lin(P.fill, 0.45), ground: lin(P.ground, 0.35) };
    const shade = (x, z) => 0.45 + 0.55 * shadowAt(x, z);
    const dice = makeRng(Math.floor(ox * 4096));
    const leafLight = { sunDir, sun: lin(P.sun, 2.4), sky: lin(P.fill, 0.7), ground: lin(P.ground, 0.4) };
    const leafLook = { rng: dice, light: leafLight, bark: lin('#54463a'), dark: lin(P.forest), leaf: lin(P.forestB, 1.7), tip: mix3(lin(P.riceA), lin(P.forestB), 0.4), translucency: 0.5 };
    const leaves = (key) => foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(P.sun, 0.7), base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.6, key }) });
    const tree = leafyTree({ ...leafLook, cards: 210, cardSize: 0.2, limbs: 5, puffs: 7, puffSize: [0.12, 0.19], crown: { y: 0.66, r: 0.42, h: 0.28 }, sides: 4, density: 6 });
    const untouched = (x, z) => {
      const [u, w] = toLocal(x, z);
      if (Math.hypot(u, w) < 30) return false; // keep the lookout open
      const h = H(x, z);
      if (h < 16) return false; // not in the valley mist
      const e = 1.5;
      const gl = Math.hypot(H(x + e, z) - H(x - e, z), H(x, z + e) - H(x, z - e)) / (2 * e);
      return terraced(x, z, gl) < 0.35 && noise.noise(x / 90, z / 90 + ox) > -0.35;
    };
    const woods = scatterInstances({
      geometry: tree,
      material: leaves('terrace-tree'),
      spin: false,
      count: 460,
      rng,
      area: [-1000, 1000, -1400, 150],
      heightAt: groundAt,
      accept: (x, z) => {
        const [u, w] = toLocal(x, z);
        return w > 60 && w < 950 && Math.abs(u) < 0.8 * w + 120 && untouched(x, z);
      },
      minScale: 10,
      maxScale: 16,
      aspect: [0.9, 1.2],
      shade,
    });
    scene.add(woods);

    const clump = clumpGeometry(rng, treeLight, lin(P.forest), lin(P.forestB, 1.2));
    const ridgeTrees = scatterInstances({
      geometry: clump,
      material: plain('terrace-clump'),
      count: 1100,
      rng,
      area: [-2800, 2800, -4300, -1100],
      heightAt: far.heightAt,
      accept: (x, z) => {
        const [, w] = toLocal(x, z);
        return w > 1000 && H(x, z) > 60 && noise.noise(x / 260 + ox, z / 260) > 0.05;
      },
      minScale: 12,
      maxScale: 20,
      aspect: [1.0, 1.4],
      shade: () => 1,
    });
    scene.add(ridgeTrees);

    // A lone field hut on a terrace below you, to one side, with a tree beside it.
    {
      const hu = rng.sign() * rng.range(45, 80);
      const hw = rng.range(90, 140);
      const [x, z] = toWorld(hu, hw);
      const hut = new THREE.InstancedMesh(hutGeometry(treeLight), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), 1);
      const k = rng.range(4.2, 5.2);
      hut.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(x, groundAt(x, z) - 0.3, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (-look * Math.PI) / 180 + rng.range(-0.4, 0.4), 0)), new THREE.Vector3(k, k, k)));
      const v = shade(x, z);
      hut.setColorAt(0, new THREE.Color(v, v, v));
      hut.computeBoundingSphere();
      scene.add(hut);
      // a big old shade tree beside it, coconut palms and scrub, and more of each along the terraces
      const spot = (u, w, kk, more = {}) => {
        const [px, pz] = toWorld(u, w);
        return { x: px, z: pz, k: kk, yaw: dice.range(-0.5, 0.5), tint: shade(px, pz), ...more };
      };
      const out = Math.sign(hu);
      const big = leafyTree({ ...leafLook, cards: 1900, cardSize: 0.085, limbs: 7, puffs: 18, crown: { y: 0.64, r: 0.5, h: 0.3 }, fork: 0.28, trunk: 0.036, density: 6 });
      const trees = [spot(hu + out * 11, hw + 5, dice.range(15, 18)), spot(-out * dice.range(58, 90), dice.range(100, 150), dice.range(13, 17)), spot(out * dice.range(110, 150), dice.range(180, 230), 15), spot(-out * dice.range(20, 60), dice.range(230, 290), 14)];
      scene.add(plant(big, leaves('terrace-big'), trees, groundAt, { rng: dice, sink: 0.01 }));
      const palm = frondPlant({ rng: dice, light: leafLight, dark: lin(P.forest), leaf: mix3(lin(P.forestB, 1.6), lin(P.riceA), 0.35), bark: lin('#7a6a58'), fronds: 18, rings: 3, width: 0.13, steps: 5, rise: [0.1, 0.6], arch: 1.5, stem: 2.7, stemR: 0.06 });
      const palms = [];
      for (let i = 0; i < 16; i++) {
        const c = i < 6 ? [hu - out * dice.range(4, 16), hw + dice.range(-6, 14)] : [dice.sign() * dice.range(26, 170), dice.range(70, 330)];
        palms.push(spot(c[0], c[1], dice.range(3.1, 4.4), { tx: dice.range(-0.12, 0.12), tz: dice.range(-0.12, 0.12) }));
      }
      scene.add(plant(palm, foliageMaterial(atmo, { shape: 'spray', cells: 1, teeth: 15, base: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.1, speed: 0.6, height: 3, key: 'terrace-palm' }) }), palms, groundAt, { sink: 0.02 }));
      const shrubs = [];
      for (let i = 0; i < 90; i++) shrubs.push(spot(dice.range(-1, 1) * 200, dice.range(28, 330), dice.range(1.4, 3.6), { w: dice.range(1, 1.5) }));
      scene.add(plant(leafyShrub({ ...leafLook, cards: 110, cardSize: 0.26 }), leaves('terrace-shrub'), shrubs, groundAt, { rng: dice, sink: 0.1 }));
      // two more huts further off
      const more = [spot(-out * dice.range(70, 110), dice.range(170, 210), 4.4, { tx: 0, tz: 0 }), spot(out * dice.range(20, 60), dice.range(260, 310), 4.6, { tx: 0, tz: 0 })];
      scene.add(plant(hutGeometry(leafLight), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), more, groundAt, { sink: 0.05 }));
    }

    // Long grass on the banks and along the edges of the paddies near you.
    {
      const blades = [];
      const ga = lin(P.bund, 1.1);
      const gb = lin(P.riceA, 0.9);
      for (let tries = 0; tries < 160000 && blades.length < 22000; tries++) {
        const w = 10 + 150 * dice.next() ** 1.5;
        const u = dice.range(-1, 1) * (w * 0.95 + 14);
        const [x, z] = toWorld(u, w);
        const h = H(x, z);
        const f = h / step - Math.floor(h / step);
        const e = 1.2;
        const gl = Math.hypot(H(x + e, z) - H(x - e, z), H(x, z + e) - H(x, z - e)) / (2 * e);
        if (terraced(x, z, gl) > 0.5) {
          const ww = clamp((3.2 * gl) / step, 0.1, 0.5);
          const b = clamp((0.8 * gl) / step, 0.03, 0.16);
          if (f > b && f < 1 - ww) continue; // the paddies themselves stay clear
        } else if (dice.next() < 0.35) continue;
        const an = dice.range(0, 6.283);
        const sunny = shade(x, z);
        blades.push({ x, y: groundAt(x, z) - 0.05, z, seed: dice.next(), lx: Math.cos(an) * 0.45, lz: Math.sin(an) * 0.45, h: dice.range(0.45, 1.1), w: 0.03 + 0.0004 * w, c: mix3(ga, gb, dice.next()).map((q) => q * sunny) });
      }
      const grass = createStalks({ atmo, spots: blades, kind: 'grass', foot: lin(P.bank, 0.5), sun: lin(P.sun, 1.9), sky: lin(P.fill, 0.65), segments: 2, gust: [side.x, side.z, 0.22, 1], glow: 1.1, facing: 0.6 });
      scene.add(grass.object);
      addUpdater(grass.update);
    }

    scene.add(
      valleyMist({
        atmo,
        heightAt: groundAt,
        center: toWorld(0, 800),
        size: 3000,
        levels: [18, 30, 44],
        thickness: 16,
        opacity: 0.55,
      }),
    );

    // Motes of dust and pollen in the low sun.
    const motes = createParticles({
      rng,
      count: 350,
      box: [120, 40, 120],
      color: ['#ffe2bc', 1.3],
      size: 0.14,
      velocity: [side.x * 0.3, 0.04, side.z * 0.3],
      sway: 1.0,
      twinkle: 0.6,
    });
    scene.add(motes.object);
    addUpdater(motes.update);

    let smoothY = null;
    const crestAround = (x, z) => {
      let h = -Infinity;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) h = Math.max(h, groundAt(x + i * 6, z + j * 6));
      return h;
    };
    return {
      post: {
        exposure: P.exposure,
        bloom: [0.24, 0.45, 1.9],
        godRays: { strength: 0.22, threshold: 2.8, tint: '#ffd2a8' },
        vignette: 0.4,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const u = Math.sin(t * 0.012) * 24;
        const w = -6 + Math.sin(t * 0.008) * 8;
        const [x, z] = toWorld(u, w);
        const y = crestAround(x, z) + 9;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, Math.max(smoothY, y - 3), z);
        const aim = heading(look + Math.sin(t * 0.014) * 5);
        // look down across the terraces into the valley, with the far ridges and the sun up top
        target.set(pos.x + aim.x * 900, pos.y - 125, pos.z + aim.z * 900);
      },
    };
  },
};
