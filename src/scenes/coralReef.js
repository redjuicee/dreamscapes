import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { bakeLight, limb, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { boulder, foliageMaterial, leafyShrub } from '../flora.js';
import { fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Underwater, the shared "sky" becomes the water around you: bright overhead, fading to deep
// blue all round, and the fog is the water itself. The surface is a real plane above you.
const PALETTES = [
  { zenith: '#8fe9ea', horizon: '#0a4c86', ground: '#03182a', sun: '#e8fff4', fog: '#0d6090', sand: '#ead9ad' },
  { zenith: '#9af0dc', horizon: '#07607c', ground: '#031c24', sun: '#f4fff0', fog: '#0c7288', sand: '#ecdcb2' },
  { zenith: '#86d8f4', horizon: '#0a4488', ground: '#03142c', sun: '#e4f8ff', fog: '#0b5698', sand: '#e2d6b4' },
];

const CORALS = {
  staghorn: [
    ['#7a3aa8', '#f4c0ff'],
    ['#c4503a', '#ffd2a2'],
    ['#b8861e', '#fff2b0'],
    ['#2c9c92', '#c8fff2'],
  ],
  table: [
    ['#5e7040', '#bcd486'],
    ['#6e3c7c', '#d29ce8'],
  ],
  brain: [
    ['#7a4628', '#f2b47e'],
    ['#8a3e52', '#ffb0bc'],
  ],
  fan: [
    ['#8a1e40', '#ff7ca2'],
    ['#4b2380', '#c690ff'],
  ],
  sponge: [
    ['#a8401a', '#ffa860'],
    ['#9a7a16', '#ffe07a'],
  ],
  anemone: [
    ['#c4506a', '#ffd0dc'],
    ['#d0802c', '#fff0b4'],
  ],
};

function prep(g) {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  out.deleteAttribute('uv');
  return out;
}

function merge(parts) {
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// Staghorn: a bush of forking branches, pale glowing tips.
function staghornGeometry(rng, [base, tip], light) {
  const parts = [];
  const grow = (a, dir, len, r, depth) => {
    // each finger curves up towards the light, and the last ones close in a rounded, pale growing tip
    const mid = a.clone().addScaledVector(dir, len * 0.55);
    const up = dir.clone().add(new THREE.Vector3(0, 0.45, 0)).normalize();
    const b = mid.clone().addScaledVector(up, len * 0.5);
    const tone = (x, y, z) => mix3(lin(base), lin(tip), smoothstep(0.1, 0.95, y) * 0.5 + (depth === 0 ? 0.5 * smoothstep(0, len, Math.hypot(x - a.x, y - a.y, z - a.z)) : 0));
    const r1 = depth === 0 ? r * 0.72 : r * 0.76;
    parts.push(paint(prep(limb(a, mid, r, (r + r1) / 2, depth === 2 ? 5 : 4)), tone), paint(prep(limb(mid, b, (r + r1) / 2, r1, depth === 2 ? 5 : 4)), tone));
    if (depth === 0) {
      parts.push(paint(prep(limb(b, b.clone().addScaledVector(up, r * 1.1), r1, r * 0.12, 4)), () => mix3(lin(tip), [1, 1, 1], 0.35)));
      return;
    }
    const n = 2 + (rng.next() < 0.45 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const d = dir.clone().add(new THREE.Vector3(rng.range(-0.7, 0.7), rng.range(0.1, 0.5), rng.range(-0.7, 0.7))).normalize();
      grow(b, d, len * rng.range(0.6, 0.8), r * 0.72, depth - 1);
    }
  };
  const stems = 4 + Math.floor(rng.next() * 3);
  for (let i = 0; i < stems; i++) {
    const az = rng.range(0, Math.PI * 2);
    const dir = new THREE.Vector3(Math.cos(az) * 0.6, 1, Math.sin(az) * 0.6).normalize();
    grow(new THREE.Vector3(Math.cos(az) * 0.05, 0, Math.sin(az) * 0.05), dir, rng.range(0.28, 0.38), 0.042, 2);
  }
  return bakeLight(merge(parts), light, { translucency: 0.2 });
}

// Table coral: wide, wavy plates stacked on a short stalk.
function tableGeometry(rng, [base, rim], light) {
  const parts = [paint(prep(limb(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.03, 0.32, 0), 0.07, 0.05, 6)), () => lin(base))];
  const tiers = 2 + Math.floor(rng.next() * 2);
  for (let i = 0; i < tiers; i++) {
    const R = rng.range(0.42, 0.62) * (1 - i * 0.22);
    const y = 0.3 + i * rng.range(0.1, 0.16);
    const g = new THREE.CylinderGeometry(R, R * 0.8, 0.045, 26, 1, false);
    const pos = g.attributes.position;
    const ox = rng.range(-0.12, 0.12);
    const oz = rng.range(-0.12, 0.12);
    const ph = rng.range(0, 6);
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v);
      const z = pos.getZ(v);
      const r = Math.hypot(x, z) / R;
      pos.setXYZ(v, x + ox, pos.getY(v) + y + (Math.sin(Math.atan2(z, x || 1e-6) * 5 + ph) * 0.035 + Math.sin(Math.atan2(z, x || 1e-6) * 11 + ph) * 0.012) * r - r * r * 0.05, z + oz);
    }
    g.computeVertexNormals();
    parts.push(
      paint(prep(g), (x, yy, z, nx, ny) => {
        const r = Math.hypot(x - ox, z - oz) / R;
        const c = mix3(lin(base), lin(rim), smoothstep(0.35, 1.0, r));
        return ny < -0.3 ? mix3(c, lin(base), 0.6).map((k) => k * 0.55) : c;
      }),
    );
  }
  return bakeLight(merge(parts), light, { translucency: 0.15 });
}

// Brain coral: a round dome with winding grooves painted on.
function brainGeometry(rng, [dark, bright], light) {
  const g = prep(puff(new THREE.Vector3(0, 0.15, 0), 0.5, 0.72, 3, 0.05));
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0) pos.setY(i, pos.getY(i) * 0.2);
  const k = rng.range(9, 12);
  paint(g, (x, y, z) => {
    const w = Math.sin(x * k + Math.sin(z * k * 0.7) * 2.2) * Math.cos(z * k * 0.9 + Math.sin(x * k * 0.6) * 1.8);
    return mix3(lin(dark), lin(bright), smoothstep(-0.1, 0.25, w) * 0.8 + smoothstep(0.0, 0.45, y) * 0.2);
  });
  return bakeLight(g, light, { translucency: 0.1 });
}

// Sea fan: a flat lace of thin branches that bends with the swell.
function fanGeometry(rng, [base, tip], light) {
  const parts = [];
  const grow = (a, angle, len, r, depth) => {
    const dir = new THREE.Vector3(Math.sin(angle), Math.cos(angle), rng.range(-0.08, 0.08)).normalize();
    const b = a.clone().addScaledVector(dir, len);
    parts.push(paint(prep(limb(a, b, r, r * 0.8, 3)), (x, y) => mix3(lin(base), lin(tip), smoothstep(0.0, 1.0, y))));
    if (depth === 0) return;
    grow(b, angle - rng.range(0.25, 0.5), len * rng.range(0.72, 0.88), r * 0.8, depth - 1);
    grow(b, angle + rng.range(0.25, 0.5), len * rng.range(0.72, 0.88), r * 0.8, depth - 1);
  };
  grow(new THREE.Vector3(0, 0, 0), 0, 0.26, 0.032, 4);
  return bakeLight(merge(parts), light, { translucency: 0.45 });
}

// Vase sponges: a few barrels with flared lips, dark inside, leaning out from one foot.
function spongeGeometry(rng, [dark, bright], light) {
  const parts = [];
  const n = 3 + Math.floor(rng.next() * 3);
  for (let i = 0; i < n; i++) {
    const h = rng.range(0.55, 1.0) * (i === 0 ? 1 : 0.8);
    const r = rng.range(0.06, 0.085);
    const profile = [
      [r * 0.7, 0],
      [r, h * 0.2],
      [r * 1.05, h * 0.6],
      [r * 1.12, h * 0.94],
      [r * 1.2, h],
      [r * 0.95, h * 0.97],
      [r * 0.8, h * 0.6],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const g = new THREE.LatheGeometry(profile, 7);
    g.computeVertexNormals();
    const a = rng.range(0, Math.PI * 2);
    const lean = i === 0 ? 0 : rng.range(0.15, 0.4);
    g.rotateX(lean);
    g.rotateY(a);
    g.translate(Math.cos(a) * 0.05 * Math.min(i, 1), 0, Math.sin(a) * 0.05 * Math.min(i, 1));
    const pg = prep(g);
    paint(pg, (x, y, z, nx, ny, nz) => {
      const inner = y > h * 0.5 && nx * x + nz * z < 0;
      const c = mix3(lin(dark), lin(bright), smoothstep(0, h, y) * 0.8 + 0.1);
      return inner ? c.map((k) => k * 0.25) : c;
    });
    parts.push(pg);
  }
  return bakeLight(merge(parts), light, { translucency: 0.3 });
}

// A tuft of blades fanning out from one foot: seagrass, or the tentacles of an anemone.
function tuftGeometry(rng, light, { blades, width, height, lean, colors: [base, tip], segments = 4, translucency = 0.5 }) {
  const parts = [];
  for (let i = 0; i < blades; i++) {
    const h = rng.range(height[0], height[1]);
    const g = new THREE.PlaneGeometry(width, h, 1, segments);
    const pos = g.attributes.position;
    const bend = rng.range(lean[0], lean[1]);
    for (let v = 0; v < pos.count; v++) {
      const t = pos.getY(v) / h + 0.5;
      pos.setX(v, pos.getX(v) * (1 - t * 0.7));
      pos.setY(v, t * h * (1 - bend * t * 0.4));
      pos.setZ(v, bend * t * t * h);
    }
    g.rotateY(rng.range(0, Math.PI * 2));
    g.translate(rng.range(-0.08, 0.08), 0, rng.range(-0.08, 0.08));
    g.computeVertexNormals();
    parts.push(paint(prep(g), (x, y) => mix3(lin(base), lin(tip), smoothstep(0, height[1], y))));
  }
  return bakeLight(merge(parts), light, { translucency });
}

// Reef rock: a weathered lump grown over with pink and violet crusts and green algae.
function rockGeometry(rng, light, noise) {
  const g = boulder({ rng, noise, light: { ...light, sun: [1, 1, 1], sky: [0, 0, 0], ground: [0, 0, 0] }, stone: [1, 1, 1], stoneDark: [1, 1, 1], detail: 5, squash: 0.8, rough: 0.26, cuts: 4 });
  const o = rng.range(0, 90);
  paint(g, (x, y, z, nx, ny) => {
    const a = noise.noise3d(x * 2.6 + o, y * 2.6, z * 2.6) * 0.5 + 0.5;
    const b = noise.noise3d(x * 9, y * 9 + o, z * 9) * 0.5 + 0.5;
    let c = mix3(lin('#4e443e'), lin('#8a7462'), b);
    c = mix3(c, lin('#c25a86'), smoothstep(0.52, 0.75, a) * 0.6);
    c = mix3(c, lin('#7a4ea8'), smoothstep(0.42, 0.25, a) * 0.5);
    return mix3(c, lin('#7a9a4a'), smoothstep(0.62, 0.75, b) * smoothstep(0.2, 0.8, ny) * 0.7);
  });
  return bakeLight(g, light, { translucency: 0 });
}

// A green turtle facing +Z, about one unit long: the shell and head in one piece, flippers apart so
// they can row.
function turtleParts(light) {
  const shellTop = lin('#7a5a30', 1.0);
  const seam = lin('#d0c488', 1.0);
  const skin = lin('#7fa088', 1.0);
  const pale = lin('#e0e4c0', 1.0);
  const shell = new THREE.SphereGeometry(0.5, 26, 16);
  shell.scale(0.78, 0.36, 1);
  const pos = shell.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0) pos.setY(i, pos.getY(i) * 0.45);
  shell.computeVertexNormals();
  const cell = (x, z) => {
    // plates: distance to the nearest edge of a stretched hexagonal grid
    const q = [x / 0.24, z / 0.28];
    let d1 = 9;
    let d2 = 9;
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      const d = Math.hypot(q[0] - (i + (j & 1) * 0.5), q[1] - j * 0.86);
      if (d < d1) [d1, d2] = [d, d1];
      else if (d < d2) d2 = d;
    }
    return d2 - d1;
  };
  const body = [paint(prep(shell), (x, y, z) => (y < -0.01 ? pale : mix3(seam, shellTop, smoothstep(0.03, 0.16, cell(x, z)))))];
  const head = new THREE.SphereGeometry(0.13, 12, 9);
  head.scale(0.85, 0.8, 1.25);
  head.translate(0, 0.03, 0.62);
  body.push(paint(prep(head), (x, y, z) => (y < -0.02 ? pale : Math.abs(x) > 0.085 && z > 0.64 && z < 0.7 && y > 0.03 ? [0.01, 0.01, 0.01] : skin)));
  for (const s of [-1, 1]) {
    const back = new THREE.SphereGeometry(0.13, 8, 6);
    back.scale(0.7, 0.16, 1.4);
    back.rotateY(s * -0.6);
    back.translate(s * 0.27, -0.03, -0.48);
    body.push(paint(prep(back), () => skin));
  }
  const flipper = new THREE.SphereGeometry(0.5, 12, 6);
  flipper.scale(0.62, 0.05, 0.2);
  flipper.translate(0.3, 0, 0);
  const fp = flipper.attributes.position;
  for (let i = 0; i < fp.count; i++) fp.setZ(i, fp.getZ(i) - 0.55 * fp.getX(i) ** 2); // swept back
  flipper.computeVertexNormals();
  return {
    body: bakeLight(merge(body), light, { translucency: 0.1 }),
    flipper: bakeLight(paint(prep(flipper), (x, y, z, nx, ny) => (ny < -0.2 ? pale : skin)), light, { translucency: 0.2 }),
  };
}

// A small fish facing +Z, about one unit long.
function fishGeometry([back, belly, stripe], light) {
  const body = new THREE.SphereGeometry(0.5, 10, 7);
  body.scale(0.26, 0.42, 1);
  const tail = new THREE.ConeGeometry(0.22, 0.38, 4, 1);
  tail.rotateX(Math.PI / 2);
  tail.scale(0.25, 1, 1);
  tail.translate(0, 0, -0.62);
  const fin = new THREE.ConeGeometry(0.2, 0.3, 3, 1);
  fin.scale(0.12, 1, 1.3);
  fin.translate(0, 0.24, -0.06);
  const parts = [prep(body), prep(tail), prep(fin)].map((g) =>
    paint(g, (x, y, z) => {
      let c = mix3(lin(belly), lin(back), smoothstep(-0.12, 0.12, y));
      if (stripe && Math.abs(z - 0.05) < 0.09) c = lin(stripe);
      return c;
    }),
  );
  return bakeLight(merge(parts), light, { translucency: 0.1, sunScale: 1.2 });
}

// Sunlight focused by the waves, sliding over the sand and the tops of the coral. Drawn inside
// the surface's own shader, so it costs a few noise lookups instead of a second pass.
const CAUSTICS_GLSL = /* glsl */ `
  float reefRidge(vec2 q) { return 1.0 - abs(dsNoise(q) * 2.0 - 1.0); }
  float reefCaustics(vec3 w) {
    vec2 p = w.xz - uSunDir.xz / max(uSunDir.y, 0.2) * w.y; // project along the light
    float t = uTime * 0.32;
    vec2 q = p * 0.42;
    q += 0.6 * vec2(dsNoise(q * 0.6 + vec2(t, 0.0)), dsNoise(q * 0.6 + vec2(3.7, -t)));
    float a = reefRidge(q + vec2(t * 0.6, t * 0.4));
    float b = reefRidge(q * 1.43 + vec2(-t * 0.5, t * 0.7) + 5.1);
    return pow(max(a, 0.0), 9.0) + pow(max(b, 0.0), 9.0) * 0.8;
  }
`;

// add: sunlight added on top (bright sand), mul: how much the surface's own colour is lifted.
function withCaustics(material, { add, mul, sand = false }) {
  const prev = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.uniforms.uCaustic = { value: new THREE.Vector2(add, mul) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vReefWorld;${sand ? '\nattribute float aReef;\nvarying float vReef;' : ''}`)
      .replace(
        'vAtmoView = mvPosition.xyz;',
        `vAtmoView = mvPosition.xyz;
        vec4 reefW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          reefW = instanceMatrix * reefW;
        #endif
        vReefWorld = (modelMatrix * reefW).xyz;${sand ? 'vReef = aReef;' : ''}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vReefWorld;\nuniform vec2 uCaustic;${sand ? '\nvarying float vReef;' : ''}`)
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        `{
          ${
            sand
              ? `// ripple marks and scattered shell grit in the sand
          vec2 sp = vReefWorld.xz;
          float sfw = max(fwidth(sp.x), fwidth(sp.y));
          float rp = sp.x * 0.8 + sp.y * 0.5 + 1.7 * dsNoise(sp * 0.35) + 0.5 * dsNoise(sp * 1.3);
          float marks = 0.5 + 0.5 * sin(rp * 7.0);
          float grit = dsNoise(sp * 9.0);
          float keep = 1.0 - smoothstep(0.06, 0.3, sfw);
          float reef = smoothstep(0.35, 0.8, vReef);
          gl_FragColor.rgb *= mix(1.0, (mix(0.74, 0.92, reef) + mix(0.4, 0.12, reef) * marks) * (0.86 + 0.28 * grit), keep) * (0.78 + 0.4 * dsNoise(sp * 0.16));
          if (reef > 0.0) {
            // living rock: crusts of pink, violet, ochre and moss-green, lumpy and full of small holes
            vec3 rp = vReefWorld;
            float a1 = dsNoise3(rp * 0.75);
            float a2 = dsNoise3(rp * 0.55 + 31.0);
            float lump = dsNoise3(rp * 2.4) * 0.6 + dsNoise3(rp * 6.0) * 0.4;
            vec3 crust = mix(vec3(0.42, 0.3, 0.2), vec3(0.78, 0.26, 0.42), smoothstep(0.45, 0.68, a1));
            crust = mix(crust, vec3(0.42, 0.3, 0.74), smoothstep(0.55, 0.75, a2));
            crust = mix(crust, vec3(0.5, 0.56, 0.24), smoothstep(0.45, 0.28, a2) * 0.7);
            float lum = dot(gl_FragColor.rgb, vec3(0.3, 0.5, 0.2));
            // lumps lit from the sun's side, so the crusts stand up from the rock
            vec3 q1 = rp + uSunDir * 0.14;
            float lump1 = keep > 0.0 ? dsNoise3(q1 * 2.4) * 0.6 + dsNoise3(q1 * 6.0) * 0.4 : lump;
            float relief = clamp(1.0 + 3.4 * (lump - lump1) * keep, 0.35, 1.9);
            float pores = keep > 0.0 ? 1.0 - 0.45 * smoothstep(0.62, 0.8, dsNoise3(rp * 15.0)) * keep : 1.0;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, crust * lum * (1.2 + 2.6 * lump * lump) * relief * pores, reef * 0.9);
          }`
              : `// polyps: a fine nap over every coral, gone before it would shimmer
          float cfw = length(fwidth(vReefWorld));
          float nap = 1.0 - smoothstep(0.02, 0.09, cfw);
          if (nap > 0.0) gl_FragColor.rgb *= mix(1.0, 0.62 + 0.72 * dsNoise3(vReefWorld * 19.0), nap);`
          }
          vec3 cn = cross(dFdx(vReefWorld), dFdy(vReefWorld));
          cn /= max(length(cn), 1e-12);
          float c = reefCaustics(vReefWorld) * smoothstep(0.3, 0.8, abs(cn.y));
          gl_FragColor.rgb += (uSunColor * uCaustic.x + gl_FragColor.rgb * uCaustic.y) * c;
        }
        gl_FragColor.rgb = atmoFog(`,
      )
      .replace('vec3 atmoFog(', CAUSTICS_GLSL + '\nvec3 atmoFog(');
  };
  material.customProgramCacheKey = () => `${key}-caustics${sand ? '-sand' : ''}`;
  return material;
}

// The underside of the sea surface. Inside Snell's window (about 49 degrees around straight up)
// you see the bright sky through rippling water; outside it the surface mirrors the deep blue.
function createSurface(atmo, surfaceY, windowCol, deepCol) {
  const material = new THREE.ShaderMaterial({
    name: 'SeaSurface',
    uniforms: { ...atmo.uniforms, uWindow: { value: windowCol }, uDeep: { value: deepCol } },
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
      /* glsl */ `
      uniform vec3 uWindow;
      uniform vec3 uDeep;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vec3 rd = normalize(vWorld - cameraPosition);
        float t = uTime;
        vec2 q = vWorld.xz * 0.16;
        float n1 = dsNoise(q + vec2(t * 0.22, t * 0.09));
        float n2 = dsNoise(q * 2.7 + vec2(-t * 0.31, t * 0.24) + 7.0);
        float h = n1 * 0.65 + n2 * 0.35;
        // bright seams where wave facets meet, like the caustics on the sand
        float seam = pow(max(1.0 - abs(h * 2.0 - 1.0), 0.0), 6.0);
        float edge = 0.66 + (h - 0.5) * 0.14;
        float inWindow = smoothstep(edge - 0.05, edge + 0.06, rd.y);
        // the sun, bent towards straight up by refraction
        vec3 sunU = normalize(vec3(uSunDir.xz / 1.33, 0.0).xzy + vec3(0.0, sqrt(max(0.0, 1.0 - dot(uSunDir.xz, uSunDir.xz) / 1.77)), 0.0));
        float sd = max(dot(rd, sunU), 0.0);
        vec3 sky = uWindow * (0.75 + 0.5 * h) + uSunColor * (pow(sd, 18.0) * 1.6 + pow(sd, 200.0) * 5.0) * (0.7 + 0.6 * h);
        vec3 col = mix(uDeep * (0.8 + 0.5 * h), sky, inWindow) + uSunColor * seam * mix(0.12, 0.5, inWindow);
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400, 1, 1), material);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.y = surfaceY;
  mesh.frustumCulled = false;
  // An endless surface: follow the camera, the ripples stay put in world space.
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.x = camera.position.x;
    mesh.position.z = camera.position.z;
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// Soft shafts of light hanging from the surface, always turned to face you.
function createShaft(atmo, top, bottom, width, seed) {
  const material = new THREE.ShaderMaterial({
    name: 'LightShaft',
    uniforms: {
      ...atmo.uniforms,
      uTop: { value: top },
      uBottom: { value: bottom },
      uWidth: { value: width },
      uSeed: { value: seed },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uBottom;
      uniform float uWidth;
      varying float vT;
      varying float vS;
      varying float vDist;
      void main() {
        vT = position.y + 0.5;
        vS = position.x * 2.0;
        vec3 p = mix(uBottom, uTop, vT);
        vec3 axis = normalize(uTop - uBottom);
        vec3 side = normalize(cross(axis, cameraPosition - p));
        vec3 w = p + side * position.x * uWidth * mix(0.7, 1.3, vT);
        vec4 mv = viewMatrix * vec4(w, 1.0);
        vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunColor;
      uniform float uTime;
      uniform float uSeed;
      uniform float uFogDensity;
      varying float vT;
      varying float vS;
      varying float vDist;
      void main() {
        float across = 1.0 - abs(vS);
        across *= across;
        float along = smoothstep(0.0, 0.5, vT) * (1.0 - smoothstep(0.85, 1.0, vT));
        float flicker = 0.55 + 0.45 * sin(uTime * (0.25 + 0.2 * fract(uSeed * 7.13)) + uSeed * 31.0);
        float fade = exp(-vDist * uFogDensity * 0.9) * smoothstep(3.0, 16.0, vDist);
        gl_FragColor = vec4(uSunColor * across * along * flicker * fade * 0.14, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

export default {
  id: 'coral-reef',
  title: 'Coral Reef',
  subtitle: 'Sunbeams over a quiet coral garden',
  swatch: ['#8fe9ea', '#c4563a'],
  seed: 33,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-20, 20);
    const sunDir = sunDirection(look + rng.sign() * rng.range(10, 35), rng.range(58, 70));
    const ox = rng.range(0, 1000);
    const surfaceY = 22;

    atmo.set({
      zenith: [P.zenith, 1.2],
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 1.2,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.2, 4, 0, 1],
      horizonGlow: 0,
      fog: { density: 0.0115, falloff: 0.002, base: 0, tint: [P.fog, 0.4], noise: [0.2, 0.03, 0.4, 0.2] },
      clouds: { cover: 0 },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });
    const windowCol = new THREE.Color(...lin(P.zenith, 1.5));
    const deepCol = new THREE.Color(...lin(P.fog, 0.55));
    scene.add(createSurface(atmo, surfaceY, windowCol, deepCol));

    // Work in the reef's own frame: u across the camera's path, v along it.
    const pathX = (v) => Math.sin(v * 0.016) * 9;
    const fwd = heading(look);
    const sideV = heading(look + 90);
    const toLocal = (x, z) => [x * sideV.x + z * sideV.z, x * fwd.x + z * fwd.z];
    const toWorld = (u, v) => [sideV.x * u + fwd.x * v, sideV.z * u + fwd.z * v];
    // A sandy channel winds through the middle, with coral banks rising on both sides.
    const bankOf = (u, v) => smoothstep(2.5, 9, Math.abs(u - pathX(v)));
    // Coral heads: tall outcrops standing beside the channel, crowded with growth.
    const heads = [];
    for (let i = 0; i < 9; i++) {
      const v = -34 + i * 17 + rng.range(-4, 4);
      const s = i % 2 ? 1 : -1;
      const r = rng.range(5.5, 9);
      heads.push({ u: pathX(v) + s * (r + rng.range(6, 10)), v, r, h: rng.range(5, 10) });
    }
    const headAt = (u, v) => {
      let h = 0;
      for (const b of heads) {
        const d = Math.hypot(u - b.u, v - b.v) / b.r + 0.3 * noise.noise(u / 5 + ox, v / 5) + 0.12 * noise.noise(u / 1.9, v / 1.9 + ox);
        if (d < 1.6) h = Math.max(h, b.h * (1 - smoothstep(0.05, 1.55, d)) * (0.9 + 0.14 * noise.noise(u / 2.4 + 9, v / 2.4)));
      }
      return h;
    };
    const reefMask = (x, z) => {
      const [u, v] = toLocal(x, z);
      if (headAt(u, v) > 0.8) return 1;
      const patches = smoothstep(-0.25, 0.2, fbm2(noise, x / 70 + ox, z / 70, 3));
      return bankOf(u, v) * (0.55 + 0.45 * patches) * (1 - smoothstep(60, 110, Math.abs(u)) * (1 - patches));
    };

    const height = (x, z) => {
      const [u, v] = toLocal(x, z);
      const warp = fbm2(noise, x / 60 + ox, z / 60, 2) * 2.5;
      const ripples = Math.sin((u * 0.8 + v * 0.3) * 0.9 + warp) * 0.18;
      const dunes = fbm2(noise, x / 140 + ox, z / 140, 3) * 1.6;
      const reef = reefMask(x, z);
      const mounds = Math.pow(ridged2(noise, x / 32 + ox, z / 32, 4), 1.5) * 3.5 * reef;
      const banks = 2.4 * bankOf(u, v) * (0.6 + 0.4 * fbm2(noise, u / 40, v / 40 + ox, 2));
      const drop = smoothstep(110, 220, Math.abs(u)) * 18 + smoothstep(220, 330, v) * 10;
      return ripples * (1 - reef) + dunes + mounds + banks + drop + headAt(u, v) - 2;
    };

    const light = { sunDir, sun: lin('#fff8ea', 1.6), sky: lin('#62b4c0', 0.95), ground: lin('#1c4a54', 0.6) };
    // Sand tinted teal by the water above it, so it reads as seabed rather than glaring white.
    const sand = mix3(lin(P.sand, 0.5), lin('#d8b070', 0.5), 0.3);
    const [tcx, tcz] = toWorld(0, 70);
    const terrain = buildTerrain({
      atmo,
      size: 460,
      segments: 230,
      center: [tcx, tcz],
      height,
      albedo: (x, z, h, nx, ny) => {
        const reef = reefMask(x, z);
        const speck = noise.noise(x / 4 + ox, z / 4) * 0.5 + 0.5;
        const rubble = mix3([0.26, 0.18, 0.17], [0.4, 0.22, 0.3], speck);
        const v = 0.88 + 0.12 * noise.noise(x / 12, z / 12 + ox);
        let c = [sand[0] * v, sand[1] * v, sand[2] * v];
        c = mix3(c, rubble, reef * 0.65);
        return mix3(c, [0.2, 0.17, 0.16], 1 - smoothstep(0.6, 0.85, ny));
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      shadowReach: 0.08,
      aoStrength: 0.08,
      aoRadius: 3,
    });
    {
      const pos = terrain.mesh.geometry.attributes.position;
      const reef = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) reef[i] = reefMask(pos.getX(i), pos.getZ(i));
      terrain.mesh.geometry.setAttribute('aReef', new THREE.BufferAttribute(reef, 1));
    }
    withCaustics(terrain.mesh.material, { add: 0.17, mul: 0.55, sand: true });
    scene.add(terrain.mesh);

    // Coral only where you can see it: thick along the banks of the path, thinning out towards
    // where the water swallows everything. Each kind is scattered in the path's own frame (x = u,
    // z = -v) and the whole batch is turned to face the right way.
    const span = [-55, 25]; // the camera's travel along v
    let smoothY = null;
    const camY = () => smoothY ?? 4;
    const camAlong = (t) => Math.sin(t * 0.0075) * (span[1] - span[0]) * 0.5 + (span[0] + span[1]) * 0.5;
    const area = [-75, 75, -(span[1] + 140), -(span[0] - 15)];
    const near = (u, v) => Math.exp(-Math.max(0, Math.abs(u - pathX(v)) - 3) / 16) * (1 - 0.6 * smoothstep(span[1] + 40, span[1] + 130, v));
    const atWorld = (fn) => (xl, zl) => fn(...toWorld(xl, -zl), xl, -zl);
    const shade = atWorld((x, z) => 0.6 + 0.4 * terrain.shadowAt(x, z));
    const heightAt = atWorld((x, z) => terrain.heightAt(x, z));
    const reefAccept = (min, extra = 0, clump = 0.1, steep = 0.72) =>
      atWorld((x, z, u, v) => {
        const r = reefMask(x, z);
        if (r < min || rng.next() > near(u, v) || terrain.normalAt(x, z)[1] < steep) return false;
        return noise.noise(x / 11 + ox + extra, z / 11) > clump - r * 0.7;
      });
    const lit = (opts) => withCaustics(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, ...opts }), atmo), { add: 0.05, mul: 0.6 });
    const swaying = (amount, speed, key) =>
      withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, { amount, speed, height: 1, axis: [1, 0.3], key });
    const add = (opts) => {
      const mesh = scatterInstances({ rng, area, heightAt, shade, ...opts });
      mesh.rotation.y = -look * (Math.PI / 180);
      scene.add(mesh);
    };

    add({
      geometry: rockGeometry(rng, light, noise),
      material: lit(),
      count: 180,
      accept: atWorld((x, z, u, v) => reefMask(x, z) > 0.45 && rng.next() < near(u, v) && noise.noise(x / 24, z / 24 + ox) > 0.05),
      minScale: 2,
      maxScale: 4.5,
      sink: 0.15,
    });
    CORALS.brain.forEach((cols, i) =>
      add({ geometry: brainGeometry(rng, cols, light), material: lit(), count: 110, accept: reefAccept(0.3, 40 + i * 7), minScale: 1.0, maxScale: 2.4, aspect: [1.0, 1.4], sink: 0.08 }),
    );
    CORALS.table.forEach((cols, i) =>
      add({ geometry: tableGeometry(rng, cols, light), material: lit(), count: 120, accept: reefAccept(0.5, 20 + i * 11, 0.15), minScale: 1.8, maxScale: 3.2, tilt: 0.1 }),
    );
    CORALS.staghorn.forEach((cols, i) =>
      add({ geometry: staghornGeometry(rng, cols, light), material: lit(), count: i === 3 ? 70 : 140, accept: reefAccept(0.35, i * 13, 0.0), minScale: 1.4, maxScale: 2.8, aspect: [0.9, 1.4] }),
    );
    // Soft corals: billowing bushes of tiny polyps in hot colours, opening and closing in the swell.
    [['#7a1c4e', '#ff6a9a', '#ffd0dc'], ['#8a3a10', '#ff9a3c', '#ffe0a0'], ['#3c2a86', '#9a7cff', '#e0d4ff'], ['#8a5a08', '#ffd23c', '#fff4b0']].forEach(([d, l, t], i) =>
      add({
        geometry: leafyShrub({ rng, light: { ...light, sky: lin('#6cc0cc', 0.9) }, dark: lin(d), leaf: lin(l, 0.8), tip: lin(t, 0.9), puffs: 7, spread: 0.26, size: [0.13, 0.22], cards: 130, cardSize: 0.19, tall: 0.4, density: 5 }),
        material: foliageMaterial(atmo, { shape: 'blossom', cells: 4, base: swaying(0.06, 0.9, `reef-soft${i}`) }),
        count: 190, accept: reefAccept(0.45, 200 + i * 17, 0.0, 0.3), minScale: 0.9, maxScale: 2.4, spin: false, tilt: 0.15, sink: 0.06,
      }),
    );
    CORALS.fan.forEach((cols, i) =>
      add({ geometry: fanGeometry(rng, cols, light), material: swaying(0.07, 0.9, 'reef-fan'), count: 80, accept: reefAccept(0.55, 70 + i * 5, 0.05, 0.4), minScale: 1.8, maxScale: 3.2, tilt: 0.12 }),
    );
    CORALS.sponge.forEach((cols, i) =>
      add({ geometry: spongeGeometry(rng, cols, light), material: lit({ side: THREE.DoubleSide }), count: 110, accept: reefAccept(0.4, 90 + i * 9, 0.25), minScale: 1.2, maxScale: 2.2 }),
    );
    CORALS.anemone.forEach((cols, i) =>
      add({
        geometry: tuftGeometry(rng, light, { blades: 16, width: 0.05, height: [0.3, 0.45], lean: [0.5, 1.1], colors: cols, segments: 3, translucency: 0.4 }),
        material: swaying(0.1, 1.3, 'reef-anemone'),
        count: 160,
        accept: reefAccept(0.3, 120 + i * 7, 0.2),
        minScale: 0.9,
        maxScale: 1.6,
        tilt: 0.1,
      }),
    );
    add({
      geometry: tuftGeometry(rng, light, { blades: 9, width: 0.06, height: [0.6, 1.0], lean: [-0.15, 0.15], colors: ['#2f5a2a', '#9cc45e'] }),
      material: swaying(0.22, 1.1, 'reef-grass'),
      count: 800,
      accept: atWorld((x, z, u, v) => reefMask(x, z) < 0.4 && rng.next() < near(u, v) && noise.noise(x / 13 + 50, z / 13 + ox) > 0.2 && noise.noise(x / 3, z / 3 + ox) > -0.2),
      minScale: 0.7,
      maxScale: 2.0,
      tilt: 0.15,
    });

    // Shafts of sunlight from the surface, scattered ahead along the path.
    const shafts = [];
    for (let i = 0; i < 16; i++) {
      const along = rng.range(span[0], span[1] + 100);
      const across = pathX(along) + rng.range(-45, 45);
      const [bx, bz] = toWorld(across, along);
      const bottom = new THREE.Vector3(bx, terrain.heightAt(bx, bz) - 1, bz);
      const top = bottom.clone().addScaledVector(sunDir, (surfaceY + 1 - bottom.y) / sunDir.y);
      const shaft = createShaft(atmo, top, bottom, rng.range(2.5, 6.5), rng.next() * 100);
      shafts.push(shaft);
      scene.add(shaft);
    }

    // Small schools of fish swimming slow loops through the reef.
    const schools = [
      { colors: ['#2c5d8a', '#d9e8ef', null], count: 170, radius: 20, speed: 0.05, height: 8, size: 0.6, spread: 5, ahead: 34 },
      { colors: ['#f0c23c', '#fff2b0', '#2a2a40'], count: 60, radius: 11, speed: -0.07, height: 3.6, size: 0.62, spread: 2.6, ahead: 16 },
      { colors: ['#ff7a3a', '#ffc49a', null], count: 70, radius: 18, speed: 0.08, height: 2.5, size: 0.35, spread: 2.5 },
    ];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const v = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (const school of schools) {
      const mesh = new THREE.InstancedMesh(fishGeometry(school.colors, light), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), school.count);
      mesh.frustumCulled = false;
      const offsets = [];
      for (let i = 0; i < school.count; i++) {
        offsets.push({
          o: new THREE.Vector3(rng.range(-1, 1), rng.range(-0.5, 0.5), rng.range(-1, 1)).multiplyScalar(school.spread),
          ph: rng.range(0, Math.PI * 2),
          k: rng.range(0.8, 1.2),
        });
      }
      const [cx, cz] = toWorld(rng.range(-12, 12), rng.range(span[0] + 20, span[1] + 20));
      const pathAt = (t, out) => {
        const a = t * school.speed;
        // some schools keep to the water ahead of you, the others to their own patch of reef
        let [ax, az] = [cx, cz];
        if (school.ahead) {
          const vv = camAlong(t) + school.ahead;
          [ax, az] = toWorld(pathX(vv), vv);
        }
        const x = ax + Math.cos(a) * school.radius;
        const z = az + Math.sin(a) * school.radius * 0.7;
        return out.set(x, terrain.heightAt(x, z) + school.height + Math.sin(a * 2.3) * 1.5, z);
      };
      const c0 = new THREE.Vector3();
      const c1 = new THREE.Vector3();
      addUpdater((t) => {
        pathAt(t, c0);
        pathAt(t + 0.5, c1);
        v.subVectors(c1, c0).normalize();
        q.setFromUnitVectors(zAxis, v);
        for (let i = 0; i < school.count; i++) {
          const f = offsets[i];
          p.copy(f.o).applyQuaternion(q).add(c0);
          p.x += Math.sin(t * 0.7 * f.k + f.ph) * 0.8;
          p.y += Math.sin(t * 0.9 * f.k + f.ph * 2.0) * 0.4;
          const sc = school.size * f.k;
          s.set(sc, sc, sc);
          m.compose(p, q, s);
          mesh.setMatrixAt(i, m);
        }
        mesh.instanceMatrix.needsUpdate = true;
      });
      scene.add(mesh);
    }

    // A green turtle rowing slowly down the channel ahead of you, circling back in its own time.
    {
      const parts = turtleParts({ ...light, sky: lin('#6cc0cc', 0.9) });
      const skinMat = withCaustics(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), { add: 0.05, mul: 0.5 });
      const turtle = new THREE.Group();
      const flips = [-1, 1].map((s) => {
        const f = new THREE.Mesh(parts.flipper, skinMat);
        f.position.set(s * 0.26, -0.02, 0.3);
        f.scale.x = s;
        turtle.add(f);
        return f;
      });
      skinMat.side = THREE.DoubleSide; // the left flipper is a mirror image
      turtle.add(new THREE.Mesh(parts.body, skinMat));
      turtle.scale.setScalar(2.1);
      const ph = rng.range(0, 6.28);
      const at = (t, out) => {
        const a = t * 0.05 + ph;
        const vv = camAlong(t) + 11 + 3 * Math.sin(a * 1.3);
        const uu = pathX(vv) + Math.sin(a) * 3.2;
        const [x, z] = toWorld(uu, vv);
        return out.set(x, Math.max(terrain.heightAt(x, z) + 2.2, camY() + 0.9 + 0.8 * Math.sin(a * 1.7 + 1)), z);
      };
      const here = new THREE.Vector3();
      const next = new THREE.Vector3();
      addUpdater((t) => {
        at(t, here);
        at(t + 0.8, next);
        next.y = here.y + (next.y - here.y) * 0.5;
        if (next.distanceToSquared(here) < 1e-6) return;
        turtle.position.copy(here);
        turtle.lookAt(next);
        const beat = Math.sin(t * 1.5);
        flips.forEach((f, i) => {
          const s = i ? 1 : -1;
          f.rotation.set(0.25 * Math.cos(t * 1.5), s * (0.15 + 0.2 * Math.cos(t * 1.5)), s * (0.08 + 0.55 * beat));
        });
        turtle.rotateZ(0.08 * Math.sin(t * 0.4));
      });
      scene.add(turtle);
    }

    const snow = createParticles({
      rng,
      count: 900,
      box: [60, 30, 60],
      color: ['#cdf6ee', 0.55],
      size: 0.05,
      velocity: [fwd.x * 0.15, -0.06, fwd.z * 0.15],
      sway: 0.8,
      opacity: 0.7,
      twinkle: 0.5,
    });
    const bubbles = createParticles({
      rng,
      count: 100,
      box: [40, 26, 40],
      color: ['#e6ffff', 1.2],
      size: 0.07,
      velocity: [0, 1.6, 0],
      sway: 0.25,
      opacity: 0.8,
      twinkle: 0.2,
    });
    scene.add(snow.object, bubbles.object);
    addUpdater(snow.update);
    addUpdater(bubbles.update);

    return {
      post: {
        exposure: 0.98,
        bloom: [0.35, 0.6, 1.3],
        godRays: { strength: 0.5, threshold: 1.8, tint: '#c4fbff' },
        vignette: 0.45,
        grade: { contrast: 1.14, saturation: 1.3, lift: '#000c18' },
      },
      cameraAt(t, pos, target) {
        const along = camAlong(t);
        const across = pathX(along) + Math.sin(t * 0.017) * 2;
        const [x, z] = toWorld(across, along);
        let floor = 0;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) floor = Math.max(floor, terrain.heightAt(x + i * 4, z + j * 4));
        const y = floor + 3.6;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, smoothY, z);
        const aim = heading(look + Math.sin(t * 0.013) * 12);
        target.set(pos.x + aim.x * 60, pos.y - 2.5 + Math.sin(t * 0.021) * 2.5, pos.z + aim.z * 60);
      },
    };
  },
};
