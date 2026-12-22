import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, SKY_GLSL, withAtmosphere } from '../atmosphere.js';
import { createParticles } from '../particles.js';
import { clamp, heading, smoothstep, sunDirection } from '../util.js';

// Adrift in deep space: a slow glide through a field of tumbling asteroids, lit from behind by
// a young star inside a glowing nebula. The nebula, its dust lanes and the star field are worked
// out per pixel in one sky shader; the asteroids are lit live, since they turn as they drift.

const PALETTES = [
  {
    // rose and teal, like an emission nebula photographed in true colour
    a: '#e0336f', b: '#1f8fae', core: '#ffd6b8', dust: '#120612', star: '#fff1e2',
    rock: '#8a7f74', fill: '#3a5a78', haze: '#1a0a1c', swatch: ['#e0336f', '#0a0716'],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#08040e' },
  },
  {
    // amber and violet
    a: '#e8782c', b: '#6236c8', core: '#fff0c8', dust: '#0c0614', star: '#ffe8c4',
    rock: '#8c8176', fill: '#4a3a7c', haze: '#140a1a', swatch: ['#e8782c', '#0c0716'],
    grade: { contrast: 1.08, saturation: 1.1, lift: '#0a0610' },
  },
  {
    // a cool blue reflection nebula with magenta edges
    a: '#3f74e8', b: '#b03cc4', core: '#e4f0ff', dust: '#060814', star: '#e8f0ff',
    rock: '#7f8086', fill: '#2c4a8a', haze: '#080c1c', swatch: ['#3f74e8', '#060816'],
    grade: { contrast: 1.08, saturation: 1.12, lift: '#04060e' },
  },
  {
    // emerald and gold
    a: '#2cbf8c', b: '#d89a2c', core: '#f4ffe4', dust: '#04100c', star: '#fff6dc',
    rock: '#86807a', fill: '#2a6a5c', haze: '#06120e', swatch: ['#2cbf8c', '#06100c'],
    grade: { contrast: 1.08, saturation: 1.08, lift: '#030a08' },
  },
];

function nebulaSky(atmo, opts) {
  const P = opts.palette;
  const uniforms = {
    ...atmo.uniforms,
    uNebDir: { value: opts.nebDir },
    uNebA: { value: new THREE.Color(P.a) },
    uNebB: { value: new THREE.Color(P.b) },
    uNebCore: { value: new THREE.Color(P.core) },
    uNebGain: { value: opts.gain },
    uNebSpread: { value: opts.spread },
    uSeed: { value: opts.seed },
    uMilky: { value: opts.milkyAxis },
    uBright: { value: opts.bright }, // a few bright stars with spikes: xyz direction, w brightness
  };
  const material = new THREE.ShaderMaterial({
    name: 'NebulaSky',
    uniforms,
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
      uniform vec3 uNebDir;
      uniform vec3 uNebA;
      uniform vec3 uNebB;
      uniform vec3 uNebCore;
      uniform float uNebGain;
      uniform float uNebSpread;
      uniform float uSeed;
      uniform vec3 uMilky;
      uniform vec4 uBright[6];
      varying vec3 vDir;

      // Stars as pixel-wide points, so bloom gives only the brightest a halo.
      vec3 starLayer(vec3 rd, float scale, float threshold, float gain, float pix) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < threshold) return vec3(0.0);
        vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
        float b = (h - threshold) / (1.0 - threshold);
        float r = pix * 0.4;
        float s = exp(-dot(d, d) / (r * r));
        vec3 tint = mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.86, 0.7), dsHash13(id + 7.7));
        return tint * s * gain * (0.08 + 2.8 * b * b * b);
      }

      // Five octaves, each turned a little against the last, so no grid shows through.
      float gas(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        mat3 m = mat3(0.0, 1.6, 1.2, -1.6, 0.72, -0.96, -1.2, -0.96, 1.28);
        for (int i = 0; i < 5; i++) { v += a * dsNoise3(p); p = m * p + 1.7; a *= 0.5; }
        return v / 0.96875;
      }
      // The same with an octave less, for where the finest one would not show.
      float gas4(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        mat3 m = mat3(0.0, 1.6, 1.2, -1.6, 0.72, -0.96, -1.2, -0.96, 1.28);
        for (int i = 0; i < 4; i++) { v += a * dsNoise3(p); p = m * p + 1.7; a *= 0.5; }
        return v / 0.9375;
      }
      // Thin bright sheets where a noise field folds through its middle value: the filaments and
      // shock fronts that give a real nebula its lace.
      float filaments(vec3 p) {
        float v = 0.0;
        float a = 0.6;
        mat3 m = mat3(0.0, 1.6, 1.2, -1.6, 0.72, -0.96, -1.2, -0.96, 1.28);
        for (int i = 0; i < 3; i++) {
          float n = 1.0 - abs(dsNoise3(p) * 2.0 - 1.0);
          v += a * n * n * n;
          p = m * p + 3.1;
          a *= 0.5;
        }
        return v;
      }

      // Returns the glow (rgb) and how much dust hides what lies behind it (a).
      vec4 nebula(vec3 rd) {
        float ang = acos(clamp(dot(rd, uNebDir), -1.0, 1.0));
        float fall = exp(-ang * ang / (uNebSpread * uNebSpread));
        if (fall < 0.012) return vec4(0.0);
        fall -= 0.012; // so that it fades out exactly where it stops
        vec3 p = rd * 2.5 + uSeed;
        // domain warp: soft billows folded into each other, gently enough not to smear
        vec3 w = vec3(dsNoise3(p * 1.4 + 1.7), dsNoise3(p * 1.4 + 9.2), dsNoise3(p * 1.4 + 5.1)) - 0.5;
        vec3 q = p + w * 0.3;
        // a second, finer fold breaks the billows into curls and wisps instead of long smears
        q += (vec3(dsNoise3(q * 5.1 + 3.3), dsNoise3(q * 5.1 + 11.7), dsNoise3(q * 5.1 + 7.9)) - 0.5) * 0.12;
        float n = gas(q * 1.15);
        float fine = gas4(q * 4.6 + 3.0);
        float lace = filaments(q * 2.6 + fine * 0.5);
        // dust: dark clouds with ragged edges, in front of the glow
        float dn = gas4(q * 1.9 - 2.0 + w * 0.5);
        float dust = smoothstep(0.5, 0.64, dn + (fine - 0.5) * 0.22);
        float rim = smoothstep(0.4, 0.5, dn + (fine - 0.5) * 0.22) * (1.0 - dust);
        float dens = smoothstep(0.3, 0.72, n + (fall - 0.5) * 0.4);
        vec3 col = mix(uNebB, uNebA, smoothstep(0.42, 0.6, n + w.x * 0.45 + (fine - 0.5) * 0.12));
        float core = smoothstep(0.5, 1.0, fall * (0.6 + 0.6 * dens));
        col = mix(col, uNebCore, core * 0.16);
        col *= mix(vec3(1.0), col / max(dot(col, vec3(0.3, 0.5, 0.2)), 0.05), 0.3); // richer colour where it glows
        vec3 e = col * dens * dens * (0.1 + 1.35 * fine * fine) * fall * 0.75;
        e += mix(col, uNebCore, 0.18) * lace * lace * dens * fall * 0.75;
        e += mix(col, uNebCore, 0.4) * rim * dens * fall * 0.26; // starlight on the edges of the dust
        e += uNebCore * core * core * 0.1;
        float hide = dust * smoothstep(0.05, 0.45, fall);
        e *= 1.0 - 0.9 * hide;
        return vec4(e * uNebGain, hide);
      }

      vec3 spikes(vec3 rd, vec4 s, float pix) {
        float c = dot(rd, s.xyz);
        if (c < 0.995) return vec3(0.0);
        vec3 t1 = normalize(cross(s.xyz, vec3(0.0, 1.0, 0.0)) + vec3(1e-5, 0.0, 0.0));
        vec3 t2 = cross(t1, s.xyz);
        vec3 d = rd - s.xyz * c;
        float u = dot(d, t1) / pix;
        float v = dot(d, t2) / pix;
        float r2 = u * u + v * v;
        float glow = exp(-r2 * 0.18) * 2.0 + exp(-sqrt(r2) * 0.12) * 0.12;
        float sp = exp(-abs(u) * 1.1 - abs(v) * 0.045) + exp(-abs(v) * 1.1 - abs(u) * 0.045);
        return vec3(1.0, 0.95, 0.9) * s.w * (glow + sp * 0.35);
      }

      void main() {
        vec3 rd = normalize(vDir);
        float pix = max(length(fwidth(rd)), 1e-4);
        vec3 col = atmoSky(rd, 1.0);
        vec4 neb = nebula(rd);
        float lat = dot(rd, uMilky);
        float band = exp(-lat * lat * 10.0);
        vec3 stars = starLayer(rd, 90.0, 0.976, 1.0, pix);
        stars += starLayer(rd, 210.0, 0.984 - band * 0.03, 0.5, pix);
        stars += starLayer(rd, 420.0, 0.975 - band * 0.06, 0.4, pix) * (0.15 + 0.6 * band);
        if (band > 0.02) {
          float mw = dsFbm3(rd * 4.5 + uSeed);
          stars += mix(vec3(0.16, 0.2, 0.42), vec3(0.7, 0.6, 0.52), smoothstep(0.45, 0.8, mw)) * (band - 0.02) * (0.08 + mw * mw) * 0.25;
        }
        col += stars * (1.0 - 0.9 * neb.a) + neb.rgb;
        for (int i = 0; i < 6; i++) col += spikes(rd, uBright[i], pix) * (1.0 - 0.8 * neb.a);
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.45);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// A lumpy, cratered rock about one unit across, with soft normals and its colour in vertices.
function asteroidGeometry({ rng, noise, detail, rock }) {
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.attributes.position;
  const o = rng.range(0, 100);
  const stretch = [rng.range(1.0, 1.7), rng.range(0.65, 0.95), rng.range(0.8, 1.15)];
  const craters = [];
  for (let i = 0; i < 9; i++) {
    const d = new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize();
    craters.push({ d, a: rng.range(0.15, 0.5), depth: rng.range(0.05, 0.12) });
  }
  const v = new THREE.Vector3();
  const dark = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let r = 1 + 0.32 * noise.noise3d(v.x * 0.9 + o, v.y * 0.9, v.z * 0.9);
    r += 0.12 * noise.noise3d(v.x * 2.3, v.y * 2.3 + o, v.z * 2.3);
    r += 0.035 * noise.noise3d(v.x * 6.5 - o, v.y * 6.5, v.z * 6.5);
    let shade = 0;
    for (const c of craters) {
      const q = Math.acos(clamp(v.dot(c.d), -1, 1)) / c.a;
      if (q < 1) {
        r += c.depth * (q * q - 1);
        shade += (1 - q) * 0.4;
      } else if (q < 2) r += c.depth * 0.35 * Math.exp(-(q - 1) * 5);
    }
    dark[i] = shade;
    p.setXYZ(i, v.x * r * stretch[0], v.y * r * stretch[1], v.z * r * stretch[2]);
  }
  g.computeVertexNormals();
  const base = new THREE.Color(rock);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = (0.82 + 0.25 * noise.noise3d(v.x * 3 + o, v.y * 3, v.z * 3)) * (1 - Math.min(0.35, dark[i]));
    const rust = 0.5 + 0.5 * noise.noise3d(v.x * 1.2 - o, v.y * 1.2, v.z * 1.2);
    col[i * 3] = base.r * k * (0.94 + 0.12 * rust);
    col[i * 3 + 1] = base.g * k;
    col[i * 3 + 2] = base.b * k * (1.06 - 0.12 * rust);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// Grit, pits and small craters, worked out per pixel from the rock's own coordinates, so a boulder
// keeps its detail when it drifts past close to us. The bumps fade out before they would shimmer.
const ROCK_GRIT_FN = /* glsl */ `
  float rockGrit(vec3 p, float k1, float k2) {
    float h = (dsNoise3(p) * 0.5 + dsNoise3(p * 2.7 + 5.0) * 0.26) * k1;
    if (k2 > 0.0) h += dsNoise3(p * 7.3) * 0.12 * k2;
    return h - smoothstep(0.6, 0.78, dsNoise3(p * 1.6 + 11.0)) * 0.3 * k1;
  }`;
const ROCK_GRIT = /* glsl */ `#include <normal_fragment_maps>
  {
    float f = 3.0 + 0.8 * log2(1.0 + vRockSize);
    vec3 rp = vRock * f;
    float px = length(fwidth(rp));
    float k1 = 1.0 - smoothstep(0.25, 0.9, px);
    float k2 = 1.0 - smoothstep(0.08, 0.3, px);
    if (k1 > 0.0) {
      const float E = 0.06;
      float h = rockGrit(rp, k1, k2);
      vec3 g = vec3(rockGrit(rp + vec3(E, 0.0, 0.0), k1, k2), rockGrit(rp + vec3(0.0, E, 0.0), k1, k2), rockGrit(rp + vec3(0.0, 0.0, E), k1, k2)) - h;
      vec3 gv = (vRockX * g.x + vRockY * g.y + cross(vRockX, vRockY) * g.z) / E;
      gv -= normal * dot(gv, normal);
      vec3 bumped = normal - gv * 0.55;
      float bl = length(bumped);
      if (bl > 1e-4) normal = bumped / bl;
      diffuseColor.rgb *= 0.7 + 0.75 * h;
    }
  }`;

// Starlight catching the edges of the rocks: the bright crescent you see on a backlit asteroid.
function withRim(material, color) {
  const base = material.onBeforeCompile;
  const uRim = { value: new THREE.Color(color).multiplyScalar(3.5) };
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uRimColor = uRim;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRock;\nvarying float vRockSize;\nvarying vec3 vRockX;\nvarying vec3 vRockY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRock = position;\nvRockSize = length(instanceMatrix[0].xyz);\nvRockX = (modelViewMatrix * vec4(instanceMatrix[0].xyz, 0.0)).xyz / max(vRockSize, 1e-6);\nvRockY = (modelViewMatrix * vec4(instanceMatrix[1].xyz, 0.0)).xyz / max(vRockSize, 1e-6);');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nuniform vec3 uRimColor;\nvarying vec3 vRock;\nvarying float vRockSize;\nvarying vec3 vRockX;\nvarying vec3 vRockY;')
      .replace('void main() {', ROCK_GRIT_FN + '\nvoid main() {')
      .replace('#include <normal_fragment_maps>', ROCK_GRIT)
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec3 V = normalize(-vViewPosition);
          vec3 S = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
          float edge = pow(1.0 - max(dot(normal, V), 0.0), 2.0);
          float lit = smoothstep(-0.25, 0.45, dot(normal, S));
          float towards = max(dot(-V, S), 0.0);
          gl_FragColor.rgb += uRimColor * vColor.rgb * edge * lit * (0.25 + 0.75 * towards * towards);
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'nebula-rocks';
  return material;
}

export default {
  id: 'nebula-drift',
  title: 'Nebula Drift',
  subtitle: 'Gliding through an asteroid field before a glowing nebula',
  swatch: ['#e0336f', '#0a0716'],
  seed: 21,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-6, 6);
    const sunAz = look + rng.sign() * rng.range(14, 26);
    const sunDir = sunDirection(sunAz, rng.range(4, 12));
    const nebDir = sunDirection(sunAz + rng.range(-22, 22), rng.range(2, 16));
    const bright = [];
    for (let i = 0; i < 6; i++) {
      const d = i < 3 ? sunDirection(sunAz + rng.range(-25, 25), rng.range(-8, 22)) : sunDirection(rng.range(-180, 180), rng.range(-40, 50));
      bright.push(new THREE.Vector4(d.x, d.y, d.z, rng.range(0.4, 1.4)));
    }

    atmo.set({
      zenith: '#000002',
      horizon: '#000003',
      ground: '#000002',
      skyCurve: 1,
      sunDir,
      sunColor: [P.star, 1],
      glow: [0.06, 90, 160, 0.3],
      horizonGlow: 0,
      fog: { density: 0.00016, falloff: 0.000001, base: 0, tint: [P.haze, 1] },
      clouds: { cover: 0 },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;
    scene.add(
      nebulaSky(atmo, {
        palette: P,
        nebDir,
        gain: rng.range(0.85, 1.15),
        spread: rng.range(0.55, 0.8),
        seed: rng.range(0, 50),
        milkyAxis: new THREE.Vector3(rng.range(-0.6, 0.6), rng.range(0.4, 1), rng.range(-0.4, 0.4)).normalize(),
        bright,
      }),
    );

    // Live light: the star from ahead, the nebula's glow as a soft fill, and a dim bounce from behind.
    const star = new THREE.DirectionalLight(P.star, 5.0);
    star.position.copy(sunDir).multiplyScalar(100);
    const glowLight = new THREE.DirectionalLight(P.a, 2.2);
    glowLight.position.copy(nebDir).multiplyScalar(100).add(new THREE.Vector3(0, 30, 0));
    const back = new THREE.DirectionalLight(new THREE.Color(P.fill).lerp(new THREE.Color('#ffffff'), 0.45), 4.2);
    back.position.copy(sunDir).multiplyScalar(-100).add(new THREE.Vector3(60, 70, 0));
    const amb = new THREE.HemisphereLight(new THREE.Color(P.b).lerp(new THREE.Color('#ffffff'), 0.3), P.dust, 1.8);
    scene.add(star, glowLight, back, amb);

    // --- The asteroid field: a slab along our path that wraps around us as we glide.
    const LEN = 3200; // the field repeats along z every LEN units
    const AHEAD = 0.82; // share of the field kept in front of the camera
    const material = withRim(withAtmosphere(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 }), atmo), P.star);
    const fields = [];
    const corridor = 34;
    const addField = (geometry, count, minS, maxS, spread, pow) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.frustumCulled = false;
      const items = [];
      for (let n = 0; n < count * 20 && items.length < count; n++) {
        const s = Math.min(maxS, minS * Math.pow(1 - rng.next() * 0.995, -pow));
        const x = rng.range(-spread[0], spread[0]);
        const y = rng.range(-spread[1], spread[1]) * (0.35 + 0.65 * rng.next());
        const z = rng.range(0, LEN);
        // a clear lane for the camera, wider for bigger rocks
        if (Math.hypot(x, y * 1.6) < corridor + s * 1.6) continue;
        // clumps and gaps, so it reads as a field rather than snow
        if (noise.noise(x / 500, z / 500) < -0.35 + rng.next() * 0.3) continue;
        const axis = new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize();
        items.push({ x, y, z, s, axis, a0: rng.range(0, 6.28), spin: rng.range(0.02, 0.12) / Math.sqrt(s) * rng.sign() });
        mesh.setColorAt(items.length - 1, new THREE.Color().setScalar(rng.range(0.75, 1.15)));
      }
      mesh.count = items.length;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      scene.add(mesh);
      fields.push({ mesh, items });
    };
    const rocks = [0, 1, 2, 3].map(() => asteroidGeometry({ rng, noise, detail: 3, rock: P.rock }));
    rocks.forEach((g) => addField(g, 300, 1.2, 40, [1300, 380], 0.62));
    const pebbles = asteroidGeometry({ rng, noise, detail: 1, rock: P.rock });
    addField(pebbles, 900, 0.25, 2.2, [260, 120], 0.5);
    const hero = asteroidGeometry({ rng, noise, detail: 5, rock: P.rock });
    addField(hero, 7, 45, 120, [700, 260], 0.3);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const speed = 3.2;
    const camZ = (t) => -t * speed;
    addUpdater((t) => {
      const cz = camZ(t);
      for (const { mesh, items } of fields) {
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          let rel = it.z - cz;
          rel = ((((rel + LEN * AHEAD) % LEN) + LEN) % LEN) - LEN * AHEAD;
          // rocks grow out of the far haze instead of popping in
          const k = it.s * smoothstep(-LEN * AHEAD, -LEN * AHEAD + 350, rel) * smoothstep(LEN * (1 - AHEAD), LEN * (1 - AHEAD) - 100, rel);
          pos.set(it.x, it.y, cz + rel);
          q.setFromAxisAngle(it.axis, it.a0 + it.spin * t);
          sc.setScalar(Math.max(k, 1e-4));
          m.compose(pos, q, sc);
          mesh.setMatrixAt(i, m);
        }
        mesh.instanceMatrix.needsUpdate = true;
      }
    });

    // Fine dust catching the starlight as we pass through it.
    const dust = createParticles({ rng, count: 900, box: [160, 90, 260], color: [P.core, 0.9], size: 0.16, velocity: [0, 0, 0], sway: 0.4, twinkle: 0.3, opacity: 0.55 });
    scene.add(dust.object);
    addUpdater(dust.update);

    return {
      post: {
        exposure: 1.0,
        bloom: [0.55, 0.6, 0.95],
        godRays: { strength: 0.22, threshold: 3.0, tint: P.star },
        vignette: 0.42,
        grade: P.grade,
      },
      cameraAt(t, p, target) {
        const x = Math.sin(t * 0.021) * 10 + Math.sin(t * 0.0067) * 6;
        const y = Math.sin(t * 0.017 + 1.3) * 6;
        p.set(x, y, camZ(t));
        const yaw = look + Math.sin(t * 0.011) * 9;
        const aim = heading(yaw);
        target.set(p.x + aim.x * 1000, p.y + 1000 * Math.tan((4 + Math.sin(t * 0.008) * 3) * (Math.PI / 180)), p.z + aim.z * 1000);
      },
    };
  },
};
