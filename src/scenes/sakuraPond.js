import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { broadleafGeometry, scatterInstances, withSway } from '../natureKit.js';
import { fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // rose dusk
    zenith: '#4a5a9c', horizon: '#ffb39a', ground: '#2b2433', sun: '#ffb488', fogTint: '#f2c9cf',
    cloudLit: ['#ffc6b4', 1.25], cloudShade: '#6b5a86', petal: '#ffc2d4',
  },
  {
    // lilac evening
    zenith: '#3b3d7e', horizon: '#ff9fb2', ground: '#2a2136', sun: '#ffa28e', fogTint: '#efc2d8',
    cloudLit: ['#ffb6c2', 1.2], cloudShade: '#5c4a80', petal: '#ffbcd6',
  },
  {
    // pale gold
    zenith: '#5779ae', horizon: '#ffd3a1', ground: '#2a2a30', sun: '#ffd39a', fogTint: '#f4dccb',
    cloudLit: ['#fff0dc', 1.25], cloudShade: '#7c7896', petal: '#ffd0dc',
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
      vec2 rip = vec2(dsNoise(p * 0.06 + vec2(uTime * 0.08, 0.0)) - 0.5, dsNoise(p * 0.06 + vec2(4.0, uTime * 0.07)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.25 - uTime * 0.18) - 0.5, dsNoise(p * 0.25 + 7.0 + uTime * 0.15) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.012 * exp(-dist / 900.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.6, 0.97, fres) + color;

      // Petals gather in drifts, thicker near the banks.
      float drift = smoothstep(0.35, 0.75, dsNoise(p * 0.012 + 3.0));
      float density = 0.05 + 0.3 * drift;
      float petals = max(petalLayer(p, 0.7, 0.0, density), petalLayer(p, 1.1, 17.0, density * 0.8));
      petals *= exp(-dist / 140.0);
      col = mix(col, uPetal, petals * 0.92);

      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'sakura-pond',
  title: 'Sakura Pond',
  subtitle: 'Cherry blossoms drifting over still water at dusk',
  swatch: ['#ffc2d4', '#4a5a9c'],
  seed: 21,

  build({ scene, atmo, rng, noise, renderer, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    const sunDir = sunDirection(look + rng.sign() * rng.range(14, 30), rng.range(4.5, 8));
    const ox = rng.range(0, 1000);
    const pond = { x: 0, z: -300, rx: 260, rz: 170 };

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.5,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.4, 6, 45, 0.85],
      horizonGlow: 1.0,
      fog: { density: 0.0009, falloff: 0.006, base: 0, tint: [P.fogTint, 0.35], noise: [0.35, 0.004, 2, 0.8] },
      clouds: { cover: rng.range(0.22, 0.4), scale: 1.0, lit: P.cloudLit, shade: P.cloudShade, opacity: 0.85, height: 0.24, wind: [0.003, 0.001] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    const pondE = (x, z) => Math.hypot((x - pond.x) / pond.rx, (z - pond.z) / pond.rz) + fbm2(noise, x / 180 + ox, z / 180, 3) * 0.1;
    const height = (x, z) => {
      const e = pondE(x, z);
      const bowl = lerp(-7, 0, smoothstep(0.5, 1.0, e));
      const bank = 2.2 * smoothstep(0.96, 1.18, e);
      const hills = (fbm2(noise, x / 420 + ox, z / 420, 4) * 0.5 + 0.5) * 46 * smoothstep(1.15, 2.6, e);
      const back = 55 * Math.exp(-Math.pow((z - pond.z + 560) / 240, 2)) * (0.7 + 0.3 * fbm2(noise, x / 300 + ox, 3, 2));
      const far = 165 * smoothstep(900, 2600, -z) * (0.45 + 0.55 * ridged2(noise, x / 1100 + ox, z / 1100, 5));
      const fine = fbm2(noise, x / 60 + ox, z / 60, 2) * 1.2 * smoothstep(1.0, 1.3, e);
      return bowl + bank + hills + back + far + fine;
    };

    const light = { sunDir, sun: lin(P.sun, 2.3), sky: lin(P.zenith, 0.75), ground: lin(P.ground, 0.4) };
    const grass = lin('#3c5a2a');
    const grassDry = lin('#5a6a32');
    const petalCarpet = lin('#d9a2b2');
    const mud = [0.035, 0.032, 0.03];
    const rock = [0.09, 0.085, 0.085];
    const terrain = buildTerrain({
      atmo,
      size: 4800,
      segments: 380,
      center: [0, -1500],
      height,
      albedo: (x, z, h, nx, ny) => {
        const v = noise.noise(x / 70 + ox, z / 70) * 0.5 + 0.5;
        let c = mix3(grass, grassDry, v * 0.6);
        const carpet = smoothstep(0.35, 0.75, noise.noise(x / 45 + 9, z / 45 + ox) * 0.5 + 0.5) * smoothstep(-1500, -200, z);
        c = mix3(c, petalCarpet, carpet * 0.55);
        c = mix3(c, rock, 1 - smoothstep(0.72, 0.86, ny));
        c = mix3(mud, c, smoothstep(-0.5, 1.6, h));
        return c;
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 7,
      rim: lin(P.horizon, 0.18),
    });
    scene.add(terrain.mesh);

    const camZ = pond.z + pond.rz + 26;
    const blossom = {
      bark: lin('#2a1d1c'),
      leafDark: lin('#c46b8f'),
      leafLight: lin(P.petal),
      leafTip: lin('#fff1f5'),
    };
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const near = (x, z) => Math.abs(z - camZ) < 16 && Math.abs(x) < 70; // keep the bench by the water clear

    // Two cherry tree shapes near the water, plus smaller, simpler ones on the far hills.
    for (let v = 0; v < 2; v++) {
      const geometry = broadleafGeometry({
        rng,
        light,
        ...blossom,
        leafDark: v ? lin('#d792ad') : blossom.leafDark,
        puffs: 18,
        spread: v ? 0.5 : 0.44,
        crown: v ? 0.6 : 0.68,
        droop: v,
        translucency: 0.35,
      });
      const trees = scatterInstances({
        geometry,
        material: withSway(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, { amount: 0.008, speed: 0.7, height: 1, key: 'sakura' }),
        count: 110,
        rng,
        area: [-950, 950, -1150, 320],
        heightAt: terrain.heightAt,
        accept: (x, z) => {
          if (near(x, z)) return false;
          const e = pondE(x, z);
          if (e < 1.12) return false;
          const [, ny] = terrain.normalAt(x, z);
          if (ny < 0.84) return false;
          // groves hugging the shore, thinning out up the hills
          return noise.noise(x / 160 + ox, z / 160 + 5) > -0.1 + smoothstep(1.2, 2.8, e) * 0.5;
        },
        minScale: 8,
        maxScale: 14,
        aspect: [1.0, 1.35],
        shade,
      });
      scene.add(trees);
    }

    const farGeometry = broadleafGeometry({ rng, light, ...blossom, puffs: 9, spread: 0.46, translucency: 0.35 });
    const farTrees = scatterInstances({
      geometry: farGeometry,
      material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
      count: 700,
      rng,
      area: [-2300, 2300, -2900, -500],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (pondE(x, z) < 1.4) return false;
        const [, ny] = terrain.normalAt(x, z);
        return ny > 0.8 && terrain.heightAt(x, z) < 210 && noise.noise(x / 260 + ox, z / 260 - 7) > 0.05;
      },
      minScale: 9,
      maxScale: 16,
      aspect: [1.0, 1.3],
      shade,
    });
    scene.add(farTrees);

    // The pond: a real mirror, so the trees and sky hang upside down in it.
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(pond.rx * 2.8, pond.rz * 2.8), {
      shader: PondShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.6)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.6)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(0.008, 0.007, 0.012);
    const pl = lin(P.petal);
    water.material.uniforms.uPetal.value = new THREE.Color(
      pl[0] * (light.sun[0] * 0.35 + light.sky[0]),
      pl[1] * (light.sun[1] * 0.35 + light.sky[1]),
      pl[2] * (light.sun[2] * 0.35 + light.sky[2]),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set(pond.x, 0, pond.z);
    scene.add(water);

    // Petals in the air: a few big ones close by, many small ones further out.
    const wind = heading(look + 90 + rng.range(-30, 30));
    const petalsNear = createParticles({
      rng,
      count: 260,
      box: [60, 26, 60],
      color: [P.petal, 1.05],
      size: 0.16,
      velocity: [wind.x * 1.1, -0.45, wind.z * 1.1],
      sway: 1.6,
      additive: false,
      opacity: 0.95,
      twinkle: 0.35,
    });
    const petalsFar = createParticles({
      rng,
      count: 900,
      box: [220, 60, 220],
      color: [P.petal, 1.15],
      size: 0.24,
      velocity: [wind.x * 1.6, -0.6, wind.z * 1.6],
      sway: 2.4,
      additive: false,
      opacity: 0.8,
      twinkle: 0.5,
    });
    scene.add(petalsNear.object, petalsFar.object);
    addUpdater(petalsNear.update);
    addUpdater(petalsFar.update);

    let smoothY = null;
    return {
      post: {
        exposure: 0.95,
        bloom: [0.55, 0.65, 0.85],
        godRays: { strength: 0.6, threshold: 1.4, tint: '#ffcfc8' },
        vignette: 0.42,
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.012) * 48;
        const z = camZ + Math.sin(t * 0.008) * 6;
        const y = Math.max(terrain.heightAt(x, z), 0.5) + 4.2;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.05;
        pos.set(x, smoothY, z);
        const aim = heading(look + Math.sin(t * 0.015) * 9);
        target.set(pos.x * 0.5 + aim.x * 600, pos.y + 6, pos.z + aim.z * 600);
      },
    };
  },
};
