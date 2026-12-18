import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { pineGeometry } from '../trees.js';
import { createParticles } from '../particles.js';
import { bakeLight, broadleafGeometry, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // rose dusk
    zenith: '#2c3a80', horizon: '#ff9e8c', ground: '#2a2232', sun: '#ff9e70', fogTint: '#e8a9bd', fill: '#9a86c8',
    cloudLit: ['#ffb7a0', 1.3], cloudShade: '#5a4a82', petal: '#ffc6d8', petalDeep: '#d77898',
  },
  {
    // lilac evening
    zenith: '#262c70', horizon: '#f4a2b2', ground: '#261e34', sun: '#ff9a88', fogTint: '#d6a8c8', fill: '#8e86c8',
    cloudLit: ['#ffaac0', 1.25], cloudShade: '#4e3f7c', petal: '#ffc0da', petalDeep: '#cf6f9c',
  },
  {
    // golden dusk
    zenith: '#36579a', horizon: '#ffc08c', ground: '#2a2630', sun: '#ffb877', fogTint: '#efc0b4', fill: '#a092c4',
    cloudLit: ['#ffd2a8', 1.3], cloudShade: '#6a5f8a', petal: '#ffcad8', petalDeep: '#d9809c',
  },
];

// Mirror-still water with tiny ripples and a drift of fallen petals on the surface.
const PondShader = {
  name: 'SakuraPond',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uPetal: { value: new THREE.Color() },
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
    uniform vec3 uPetal;
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;

    // One petal at most per cell; cells drift slowly with the water.
    float petalLayer(vec2 p, float scale, float seed, float density) {
      vec2 q = p * scale + vec2(uTime * 0.05, uTime * 0.018) * scale + seed;
      vec2 id = floor(q);
      vec2 f = fract(q);
      float h = dsHash12(id + seed);
      if (h > density) return 0.0;
      vec2 o = vec2(dsHash12(id + 3.1), dsHash12(id + 7.7)) * 0.6 + 0.2;
      float a = h * 60.0 + uTime * 0.08;
      vec2 d = f - o;
      d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d;
      d.x *= 1.7;
      return (1.0 - smoothstep(0.08, 0.13, length(d))) * (0.75 + 0.25 * dsHash12(id + 1.3));
    }

    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 rip = vec2(dsNoise(p * 0.09 + vec2(uTime * 0.08, 0.0)) - 0.5, dsNoise(p * 0.09 + vec2(4.0, uTime * 0.07)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.4 - uTime * 0.18) - 0.5, dsNoise(p * 0.4 + 7.0 + uTime * 0.15) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.008 * exp(-dist / 300.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      // Soft-clip the sun's mirror image so it glows without throwing light shafts off the water.
      float l = max(max(refl.r, refl.g), refl.b);
      float over = max(l - 2.0, 0.0);
      refl *= (1.0 + over * 0.15) / (1.0 + over);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.05 + 0.95 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.55, 0.92, fres) + color;

      // Petals gather in drifts.
      float drift = smoothstep(0.3, 0.75, dsNoise(p * 0.025 + 3.0));
      float density = 0.04 + 0.32 * drift;
      float petals = max(petalLayer(p, 1.6, 0.0, density), petalLayer(p, 2.3, 17.0, density * 0.8));
      petals *= exp(-dist / 90.0);
      col = mix(col, uPetal, petals * 0.9);

      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

// A stone lantern (toro) about one unit tall, with a warm light in its fire box.
function lanternGeometry(light, glow) {
  const stone = lin('#8a8580');
  const parts = [];
  const add = (g, y, col) => {
    g.translate(0, y, 0);
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    parts.push(paint(out, () => col));
  };
  add(new THREE.CylinderGeometry(0.2, 0.24, 0.1, 6), 0.05, stone);
  add(new THREE.CylinderGeometry(0.07, 0.08, 0.38, 6), 0.29, stone);
  add(new THREE.CylinderGeometry(0.19, 0.13, 0.08, 6), 0.52, stone);
  add(new THREE.CylinderGeometry(0.15, 0.15, 0.2, 6, 1, true), 0.66, glow);
  add(new THREE.ConeGeometry(0.33, 0.2, 6), 0.86, stone);
  add(new THREE.SphereGeometry(0.06, 6, 4), 0.99, stone);
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  // Bake the evening light onto the stone only; the fire box keeps its own glow.
  const unlit = new Float32Array(g.attributes.color.array);
  bakeLight(g, light, { translucency: 0 });
  const col = g.attributes.color.array;
  for (let i = 0; i < col.length; i += 3) if (unlit[i] > 1.5) col.set(unlit.subarray(i, i + 3), i);
  return g;
}

export default {
  id: 'sakura-pond',
  title: 'Sakura Pond',
  subtitle: 'Cherry blossoms drifting over still water at dusk',
  swatch: ['#ffc2d4', '#4a5a9c'],
  seed: 21,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    const sunSide = rng.sign();
    // Low dusk sun off to one side: the blossoms catch it from the side and glow against the sky.
    const sunDir = sunDirection(look + sunSide * rng.range(26, 42), rng.range(4, 7));
    const ox = rng.range(0, 1000);
    const camSide = rng.sign();

    // Work in the view's own frame: u across (right is positive), v straight ahead.
    const fwd = heading(look);
    const side = heading(look + 90);
    const toWorld = (u, v) => [side.x * u + fwd.x * v, side.z * u + fwd.z * v];
    const toLocal = (x, z) => [x * side.x + z * side.z, x * fwd.x + z * fwd.z];

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.3, 6, 30, 0.8],
      horizonGlow: 1.6,
      fog: { density: 0.0009, falloff: 0.012, base: 0, tint: [P.fogTint, 0.25], noise: [0.3, 0.006, 1.2, 0.5] },
      clouds: { cover: rng.range(0.25, 0.42), scale: 1.0, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.85, height: 0.24, wind: [0.003, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    // A long pond running away from you, so the cherry trees on its banks frame the water on both
    // sides, and the far shore, the hills and the evening sky all hang upside down in it.
    // You stand on a little jetty near its narrow end, with water all round your feet.
    const pond = { v: 106, ru: 44, rv: 100 };
    const widthAt = (v) => pond.ru * (0.7 + 0.3 * smoothstep(0, 110, v));
    const pondE = (u, v) => Math.hypot(u / widthAt(v), (v - pond.v) / pond.rv) + fbm2(noise, u / 60 + ox, v / 60, 3) * 0.07;
    const shoreU = (v) => widthAt(v) * Math.sqrt(Math.max(0, 1 - Math.pow((v - pond.v) / pond.rv, 2)));
    const heightUV = (u, v) => {
      const e = pondE(u, v);
      const bowl = lerp(-2.5, 0, smoothstep(0.85, 1.0, e));
      const bank = 0.9 * smoothstep(0.98, 1.1, e);
      const slope = 9 * smoothstep(1.1, 2.6, e) * (0.6 + 0.4 * fbm2(noise, u / 120 + ox, v / 120, 3));
      const hills = (fbm2(noise, u / 260 + ox, v / 260 + 4, 4) * 0.5 + 0.5) * 55 * smoothstep(2.0, 4.5, e);
      const back = 38 * Math.exp(-Math.pow((v - 430) / 150, 2)) * (0.55 + 0.45 * fbm2(noise, u / 200 + ox, 3, 3));
      const far = 230 * smoothstep(700, 1600, v) * (0.4 + 0.6 * ridged2(noise, u / 900 + ox, v / 900, 5));
      const fine = fbm2(noise, u / 25 + ox, v / 25, 2) * 0.5 * smoothstep(1.0, 1.2, e);
      return bowl + bank + slope + hills + back + far + fine;
    };
    const height = (x, z) => heightUV(...toLocal(x, z));

    const light = { sunDir, sun: lin(P.sun, 2.6), sky: lin(P.fill, 0.55), ground: lin(P.ground, 0.5) };
    const grass = lin('#45683a');
    const grassDry = lin('#6f7a3e');
    const carpet = lin(P.petal, 0.8);
    const mud = lin('#3a2e2a');
    const rock = lin('#57514e');
    // Where blossoms grow thick, so fallen petals pink the grass beneath them.
    const grove = (u, v) => noise.noise(u / 70 + ox, v / 70 + 5);
    const [cx, cz] = toWorld(0, 700);
    const terrain = buildTerrain({
      atmo,
      size: 3000,
      segments: 330,
      center: [cx, cz],
      height,
      albedo: (x, z, h, nx, ny) => {
        const [u, v] = toLocal(x, z);
        const n = noise.noise(x / 40 + ox, z / 40) * 0.5 + 0.5;
        let c = mix3(grass, grassDry, n * 0.5);
        const pink = smoothstep(-0.2, 0.5, grove(u, v)) * (0.35 + 0.65 * smoothstep(0.2, 0.8, noise.noise(x / 9, z / 9 + ox) * 0.5 + 0.5));
        c = mix3(c, carpet, pink * 0.6 * (1 - smoothstep(500, 900, v)));
        c = mix3(c, rock, 1 - smoothstep(0.7, 0.86, ny));
        return mix3(mud, c, smoothstep(0.1, 0.7, h));
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 6,
      rim: lin(P.horizon, 0.25),
    });
    scene.add(terrain.mesh);

    const blossom = {
      bark: lin('#2a1c1c'),
      leafDark: lin(P.petalDeep),
      leafLight: lin(P.petal),
      leafTip: lin('#fff3f6'),
      translucency: 0.45,
      speckle: 0.22,
    };
    const shade = (x, z) => 0.55 + 0.45 * terrain.shadowAt(x, z);
    const swaying = () => withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.01, speed: 0.6, height: 1, key: 'sakura' });
    // World-space bounds of a rectangle in the view's frame, for scattering. The bounds are wider
    // than the turned rectangle, so `inside` checks a spot really lies in it.
    const area = (u0, u1, v0, v1) => {
      const xs = [toWorld(u0, v0), toWorld(u1, v0), toWorld(u0, v1), toWorld(u1, v1)];
      return [Math.min(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[1]))];
    };
    const inside = (u, v, u0, u1, v0, v1) => u >= u0 && u <= u1 && v >= v0 && v <= v1;

    // Two big trees lean in from the banks, close enough that their crowns frame the top of the view.
    const hero = new THREE.InstancedMesh(
      // seen from below, so their undersides stay light and let the evening glow through
      broadleafGeometry({
        rng,
        light,
        ...blossom,
        leafDark: mix3(lin(P.petalDeep), lin(P.petal), 0.4),
        translucency: 0.6,
        underside: 0.15,
        speckle: 0.07, // close up, strong speckle would show every facet
        puffs: 56,
        spread: 0.52,
        crown: 0.6,
        droop: 1,
        detail: 2,
        puffSize: [0.07, 0.12],
        limbSegments: 7,
      }),
      swaying(),
      2,
    );
    {
      const m = new THREE.Matrix4();
      // the nearer, bigger tree stands across the water from the sun, so you see its sunlit side
      const heroSide = -sunSide;
      const v0 = rng.range(50, 58);
      const v1 = rng.range(74, 90);
      const spots = [
        [heroSide * (shoreU(v0) + rng.range(3, 5)), v0, rng.range(17, 20)],
        [-heroSide * (shoreU(v1) + rng.range(3, 5)), v1, rng.range(15, 18)],
      ];
      spots.forEach(([u, v, k], i) => {
        const [x, z] = toWorld(u, v);
        m.compose(
          new THREE.Vector3(x, terrain.heightAt(x, z) - 0.3, z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, Math.PI * 2)),
          new THREE.Vector3(k * 1.15, k, k * 1.15),
        );
        hero.setMatrixAt(i, m);
        hero.setColorAt(i, new THREE.Color(1, 1, 1));
      });
      hero.computeBoundingSphere();
    }
    scene.add(hero);

    // Cherry groves along both banks and round the far shore.
    for (let k = 0; k < 2; k++) {
      const trees = scatterInstances({
        geometry: broadleafGeometry({ rng, light, ...blossom, puffs: 26, spread: k ? 0.5 : 0.44, crown: k ? 0.6 : 0.68, droop: k, puffSize: [0.09, 0.16] }),
        material: swaying(),
        count: 45,
        rng,
        area: area(-160, 160, 20, 300),
        heightAt: terrain.heightAt,
        accept: (x, z) => {
          const [u, v] = toLocal(x, z);
          const e = pondE(u, v);
          if (e < 1.12 || e > 2.0) return false;
          if (!inside(u, v, -160, 160, 100, 300)) return false; // the hero trees own the near banks
          return grove(u, v) > -0.35 + smoothstep(1.2, 2.0, e) * 0.4;
        },
        minScale: 9,
        maxScale: 14,
        aspect: [1.0, 1.3],
        shade,
      });
      scene.add(trees);
    }

    // Simpler blossom and dark evergreens on the hills behind: the green makes the pink sing.
    const farBlossom = scatterInstances({
      geometry: broadleafGeometry({ rng, light, ...blossom, puffs: 9, spread: 0.46, detail: 0, limbSegments: 3 }),
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 320,
      rng,
      area: area(-700, 700, 180, 900),
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        if (!inside(u, v, -700, 700, 180, 900) || pondE(u, v) < 1.9) return false;
        return terrain.normalAt(x, z)[1] > 0.8 && grove(u, v) > -0.1;
      },
      minScale: 10,
      maxScale: 16,
      aspect: [1.0, 1.3],
      shade,
    });
    scene.add(farBlossom);
    const pines = scatterInstances({
      geometry: pineGeometry({ rng, leafDark: lin('#16261c'), leafLight: lin('#35523a'), trunk: lin('#2a2018'), light, layers: 6, segments: 6, slim: 0.8 }),
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 340,
      rng,
      area: area(-800, 800, 120, 1000),
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        const [u, v] = toLocal(x, z);
        if (!inside(u, v, -800, 800, 120, 1000) || pondE(u, v) < 1.5) return false;
        return grove(u, v) < 0.1 && noise.noise(x / 90 + ox, z / 90 - 3) > -0.2;
      },
      minScale: 14,
      maxScale: 24,
      aspect: [0.75, 1.0],
      tilt: 0.03,
      shade,
    });
    scene.add(pines);

    // Stone lanterns by the water, just lit for the evening.
    const lanterns = new THREE.InstancedMesh(lanternGeometry(light, lin('#ffb36a', 5)), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), 3);
    {
      const m = new THREE.Matrix4();
      const spots = [
        [-sunSide * (shoreU(58) + 4), 58],
        [sunSide * (shoreU(124) + 4), 124],
        [rng.range(-14, 14), pond.v + pond.rv + 6],
      ];
      spots.forEach(([u, v], i) => {
        const [x, z] = toWorld(u, v);
        m.compose(
          new THREE.Vector3(x, terrain.heightAt(x, z) - 0.05, z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, 1)),
          new THREE.Vector3(2.4, 2.4, 2.4),
        );
        lanterns.setMatrixAt(i, m);
        lanterns.setColorAt(i, new THREE.Color(1, 1, 1));
      });
      lanterns.computeBoundingSphere();
    }
    scene.add(lanterns);

    // A few mossy stones breaking the surface in front of you.
    const stoneParts = [0, 1].map(() => {
      const c = new THREE.Vector3(rng.range(-0.15, 0.15), 0, rng.range(-0.15, 0.15));
      const g = puff(c, rng.range(0.4, 0.55), rng.range(0.6, 0.75), 2, 0.14);
      g.deleteAttribute('uv');
      return paint(g, (x, y, z, nx, ny) => mix3(lin('#7c746c'), lin('#647e44'), smoothstep(0.4, 0.95, ny) * 0.7));
    });
    const stones = new THREE.InstancedMesh(bakeLight(mergeGeometries(stoneParts), light, { translucency: 0 }), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo), 5);
    stoneParts.forEach((g) => g.dispose());
    {
      const m = new THREE.Matrix4();
      for (let i = 0; i < 5; i++) {
        const left = i % 2 ? -1 : 1;
        const [x, z] = toWorld(camSide * 3 + left * rng.range(3, 9), rng.range(18, 26) + i * 4);
        const k = rng.range(1.3, 2.3);
        m.compose(new THREE.Vector3(x, -k * 0.08, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng.range(0, 6)), new THREE.Vector3(k * 1.3, k, k));
        stones.setMatrixAt(i, m);
        stones.setColorAt(i, new THREE.Color(1, 1, 1));
      }
      stones.computeBoundingSphere();
    }
    scene.add(stones);

    // The pond: a real mirror at reduced resolution, so the trees and sky hang upside down in it.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const span = Math.max(pond.ru, pond.rv) * 2.5;
    const water = new Reflector(new THREE.PlaneGeometry(span, span), {
      shader: PondShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(0.006, 0.008, 0.014);
    const pl = lin(P.petal);
    water.material.uniforms.uPetal.value = new THREE.Color(
      pl[0] * (light.sun[0] * 0.3 + light.sky[0]),
      pl[1] * (light.sun[1] * 0.3 + light.sky[1]),
      pl[2] * (light.sun[2] * 0.3 + light.sky[2]),
    );
    const [px, pz] = toWorld(0, pond.v);
    water.rotation.x = -Math.PI / 2;
    water.position.set(px, 0, pz);
    scene.add(water);

    // Petals in the air, warmed by the low sun: a few big ones close by, many small ones further out.
    const wind = heading(look - sunSide * 90 + rng.range(-25, 25));
    const pt = mix3(lin(P.petal), lin(P.sun), 0.25);
    const petalColor = new THREE.Color(pt[0], pt[1], pt[2]);
    const petalsNear = createParticles({
      rng,
      count: 220,
      box: [40, 18, 40],
      color: [petalColor, 0.95],
      size: 0.12,
      velocity: [wind.x * 0.9, -0.35, wind.z * 0.9],
      sway: 1.4,
      additive: false,
      opacity: 0.95,
      twinkle: 0.3,
    });
    const petalsFar = createParticles({
      rng,
      count: 700,
      box: [160, 40, 160],
      color: [petalColor, 1.0],
      size: 0.16,
      velocity: [wind.x * 1.3, -0.5, wind.z * 1.3],
      sway: 2.2,
      additive: false,
      opacity: 0.85,
      twinkle: 0.45,
    });
    scene.add(petalsNear.object, petalsFar.object);
    addUpdater(petalsNear.update);
    addUpdater(petalsFar.update);

    return {
      post: {
        exposure: 0.95,
        bloom: [0.4, 0.55, 1.3],
        godRays: { strength: 0.35, threshold: 2.6, tint: '#ffcfc0' },
        vignette: 0.38,
        grade: { contrast: 1.1, saturation: 1.12, lift: '#120a1c' },
      },
      cameraAt(t, pos, target) {
        const u = camSide * 3 + Math.sin(t * 0.011) * 3;
        const v = 12 + Math.sin(t * 0.007) * 3;
        const [x, z] = toWorld(u, v);
        pos.set(x, 1.6, z);
        const aim = heading(look + Math.sin(t * 0.013) * 4);
        target.set(pos.x + aim.x * 300, pos.y + 3, pos.z + aim.z * 300);
      },
    };
  },
};
