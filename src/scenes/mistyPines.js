import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createBirds } from '../birds.js';
import { addTreeRim, firGeometry, pineGeometry, scatterTrees } from '../trees.js';
import { createParticles } from '../particles.js';
import { createStalks, foliageMaterial, leafyShrub, plant } from '../flora.js';
import { fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  {
    // golden dawn
    zenith: '#3f6fb0', horizon: '#ffc583', ground: '#24302c', sun: '#ffcf8c', fogTint: '#e3e6f4',
    leafDark: '#0f2620', leafLight: '#3a6242', grade: { lift: '#041628', gain: '#fffaf0' }, exposure: 0.96, halo: 0.6,
  },
  {
    // rose dawn
    zenith: '#4a64ae', horizon: '#ffb39c', ground: '#2a2a38', sun: '#ffbd94', fogTint: '#dcd4e8',
    leafDark: '#13241d', leafLight: '#38553f', grade: { lift: '#0e0c22', gain: '#fff2ee' }, exposure: 0.95, halo: 0.6,
  },
  {
    // cool silver morning
    zenith: '#2a5fa0', horizon: '#f4cf94', ground: '#22302c', sun: '#ffe0a6', fogTint: '#dde8ec',
    leafDark: '#0f2419', leafLight: '#2f5a38', grade: { lift: '#04121c', gain: '#f6fbff' }, exposure: 0.84, halo: 0.4,
  },
];

// Sheets of valley fog: a few stacked, drifting translucent layers. Where a sheet meets a hillside
// it fades out (a small height map of the terrain says how deep the ground lies), so there are no
// hard seams, and it glows warmer when you look towards the sun.
function valleyFog({ atmo, heightAt, center, size, levels, thickness, opacity }) {
  const res = 192;
  const range = 200;
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = center[0] - size / 2 + ((i + 0.5) / res) * size;
      const z = center[1] - size / 2 + ((j + 0.5) / res) * size;
      data[j * res + i] = Math.round(THREE.MathUtils.clamp(heightAt(x, z) / range, 0, 1) * 255);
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
      name: 'ValleyFog',
      uniforms: {
        ...atmo.uniforms,
        uGroundMap: { value: ground },
        uArea: { value: new THREE.Vector4(center[0] - size / 2, center[1] - size / 2, size, range) },
        uThickness: { value: thickness },
        uOpacity: { value: opacity * (1 - k * 0.18) },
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
          vec2 p = vWorld.xz * vec2(0.0022, 0.0045) + uLayer;
          vec2 drift = vec2(0.012, 0.004) * uTime;
          float n = dsNoise(p + drift) * 0.6 + dsNoise(p * 2.7 - drift * 1.6) * 0.28 + dsNoise(p * 7.1 + drift) * 0.12;
          float streak = dsNoise(vec2(p.x * 0.6, p.y * 4.0) - drift * 2.0);
          float a = smoothstep(0.3, 0.85, n) * (0.35 + 0.65 * streak) * depth * uOpacity;
          // far off, the sheets would pile up into a hard line; the height fog takes over there
          float dist = length(vView);
          a *= 1.0 - smoothstep(1200.0, 2800.0, dist);
          vec3 rd = (vWorld - cameraPosition) / dist;
          float sd = max(dot(rd, uSunDir), 0.0);
          vec3 col = atmoBase(normalize(vec3(rd.x, 0.04, rd.z)));
          col = mix(col, uFogTint.rgb * vec3(0.86, 0.95, 1.12), mix(0.86, 0.3, sd * sd * sd)) + uSunColor * (0.25 * pow(sd, 4.0) + 0.6 * pow(sd, 24.0));
          // warm where the light comes through, blue in the hollows away from it
          col *= (1.05 + 0.5 * n) * mix(vec3(0.84, 0.96, 1.16), vec3(1.16, 1.03, 0.88), smoothstep(0.55, 0.98, sd));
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
  return group;
}

export default {
  id: 'misty-pines',
  title: 'Misty Pines',
  subtitle: 'Dawn light through a sleeping forest',
  swatch: ['#f3d2a2', '#2f4a3c'],
  seed: 11,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    // the sun sits off to one side, so it lights the fog without flattening the whole frame
    const sunDir = sunDirection(look + rng.sign() * rng.range(14, 24), rng.range(4, 8));
    const ox = rng.range(0, 1000);
    const camZ = 260;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.5,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [P.halo, 12, 45, 0.9],
      horizonGlow: 0.6,
      fog: { density: 0.0005, falloff: 0.006, base: 0, tint: [P.fogTint, 0.5], noise: [0.4, 0.004, 3, 1.2] },
      clouds: { cover: rng.range(0.1, 0.28), scale: 1.2, lit: ['#fff1dc', 1.1], shade: '#a3a9bc', opacity: 0.75, height: 0.3 },
    });

    // The camera stands on a wooded knoll. Beyond it, ridge after ridge of pines steps back into the
    // haze, with fog lying in the valleys between them.
    const ridge = (x, z, z0, width, h, k) => {
      const wander = fbm2(noise, x / 900 + ox + k, k, 2) * 90;
      const crest = 0.6 + 0.35 * fbm2(noise, x / 420 + ox - k, k * 3.1, 3);
      // the farther ridges rise to broken crests with spurs running down from them
      const spurs = k > 1 ? 0.62 * ridged2(noise, x / 760 + ox + k * 7, z / 980 + k, 4) - 0.1 : 0;
      return h * (crest + spurs) * Math.exp(-Math.pow((z - z0 - wander) / width, 2));
    };
    const height = (x, z) => {
      const knoll = 84 * Math.exp(-Math.pow((z - camZ - 70) / 200, 2)) * (0.85 + 0.15 * Math.cos(x / 260));
      const ridges =
        ridge(x, z, -280, 170, 90, 1) + ridge(x, z, -800, 220, 150, 2) + ridge(x, z, -1400, 290, 225, 3) + ridge(x, z, -2200, 430, 320, 4);
      const fine = fbm2(noise, x / 150 + ox, z / 150 + 9, 3) * 7;
      return knoll + ridges + fine;
    };

    const light = { sunDir, sun: lin(P.sun, 2.6), sky: lin(P.zenith, 0.9), ground: lin(P.ground, 0.35) };
    const area = { size: 5400, center: [0, -1150] };
    const terrain = buildTerrain({
      atmo,
      size: area.size,
      segments: 300,
      center: area.center,
      height,
      albedo: (x, z, h, nx, ny) => {
        const moss = noise.noise(x / 60, z / 60) * 0.5 + 0.5;
        const grass = [0.04 + moss * 0.025, 0.065 + moss * 0.03, 0.03];
        const rock = [0.08, 0.075, 0.07];
        const t = smoothstep(0.72, 0.85, ny);
        return [rock[0] + (grass[0] - rock[0]) * t, rock[1] + (grass[1] - rock[1]) * t, rock[2] + (grass[2] - rock[2]) * t];
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      rim: lin(P.horizon, 0.25),
      shadowSoftness: 8,
    });
    scene.add(terrain.mesh);

    const pineLight = { ...light, sun: lin(P.sun, 1.7), sky: lin(P.zenith, 0.85) };
    const treeSpot = (x, z) => {
      const h = terrain.heightAt(x, z);
      if (h < 36) return false; // the valley floors lie under the fog, and trees standing in it look like reflections
      // keep the lookout clear, with a ragged edge so the first trees don't stand in a row
      if (z > camZ - 50 + noise.noise(x / 40, 7) * 40 && z < camZ + 60 && Math.abs(x) < 220) return false;
      // and thin out the slope just below it, so it reads as scattered trees rather than a fence
      if (z > camZ - 260 && Math.abs(x) < 400 && noise.noise(x / 45, z / 45 + 3) < 0.15) return false;
      const [, ny] = terrain.normalAt(x, z);
      if (ny < 0.8) return false;
      return noise.noise(x / 180 + ox, z / 180) > -0.3; // clumps and meadows
    };
    const shade = (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z);
    const rimColor = lin(P.sun, 1);

    // Full pines near the camera, and a lighter cut of the same tree for the far ridges, where
    // the extra layers would be smaller than a pixel.
    const pine = (layers, segments) =>
      pineGeometry({ rng, leafDark: lin(P.leafDark), leafLight: lin(P.leafLight), trunk: lin('#2e2219'), light: pineLight, layers, segments, slim: 0.85 });
    // The trees you can make out in detail are feathered firs; the rest of the near forest is lighter.
    const closeBy = (x, z) => Math.hypot(Math.max(Math.abs(x) - 120, 0), z - camZ) < 330;
    const firs = scatterTrees({
      atmo,
      geometry: firGeometry({ rng, leafDark: lin(P.leafDark), leafLight: lin(P.leafLight), trunk: lin('#2e2219'), light: pineLight, slim: 1.0 }),
      count: 420,
      rng,
      area: [-460, 460, camZ - 330, camZ],
      heightAt: terrain.heightAt,
      accept: (x, z) => closeBy(x, z) && (z < camZ - 100 || Math.abs(x) > 185) && treeSpot(x, z), // none right in your face
      minScale: 16,
      maxScale: 34,
      shade,
    });
    scene.add(addTreeRim(firs, rimColor, 1.9));
    // Two old firs lean into the frame from either side of the lookout.
    const old = scatterTrees({ atmo, geometry: firs.geometry, count: 7, rng, area: [-1, 1, -1, 1], heightAt: () => 0, accept: () => true, minScale: 1, maxScale: 1 });
    {
      const m = new THREE.Matrix4();
      [[-168, 188, 38], [-196, 170, 33], [-150, 150, 25], [182, 184, 37], [210, 172, 34], [162, 142, 24], [236, 196, 40]].forEach(([x, z, k], i) => {
        x += rng.range(-8, 8);
        m.makeRotationY(rng.range(0, 6)).scale(new THREE.Vector3(k * 0.92, k, k * 0.92)).setPosition(x, terrain.heightAt(x, z) - 1.2, z);
        old.setMatrixAt(i, m);
      });
      old.computeBoundingSphere();
    }
    scene.add(addTreeRim(old, rimColor, 1.5));
    const near = scatterTrees({
      atmo,
      geometry: pine(7, 7),
      count: 2000,
      rng,
      area: [-900, 900, -560, 560],
      heightAt: terrain.heightAt,
      accept: (x, z) => !closeBy(x, z) && treeSpot(x, z),
      minScale: 15,
      maxScale: 30,
      shade,
    });
    scene.add(addTreeRim(near, rimColor, 1.2));
    const far = scatterTrees({
      atmo,
      geometry: pine(3, 5),
      count: 8500,
      rng,
      area: [-2300, 2300, -2700, -560],
      heightAt: terrain.heightAt,
      accept: treeSpot,
      minScale: 15,
      maxScale: 30,
      shade,
    });
    scene.add(addTreeRim(far, rimColor, 1.0));

    // Bracken, heather and long grass on the lookout, catching the light from behind.
    {
      const lookout = (rMax) => {
        const x = rng.range(-260, 260);
        const z = camZ - rng.range(10, rMax);
        return [x, z];
      };
      const shrubs = [[], []];
      for (let i = 0; i < 1500 && shrubs[0].length + shrubs[1].length < 330; i++) {
        const [x, z] = lookout(170);
        if (noise.noise(x / 26 + ox, z / 26) < 0.02) continue;
        shrubs[rng.next() < 0.6 ? 0 : 1].push({ x, z, k: rng.range(2.2, 5.5), w: rng.range(1, 1.5), yaw: rng.range(-0.6, 0.6), tint: rng.range(0.75, 1.15) });
      }
      const bush = { rng, light: { ...pineLight, sun: lin(P.sun, 2.4) }, cards: 74, cardSize: 0.3, puffs: 5, tall: 0.12 };
      const leaves = () => foliageMaterial(atmo, { shape: 'leaf', cells: 4, glow: lin(P.sun, 1.1) });
      scene.add(plant(leafyShrub({ ...bush, dark: lin('#1c2a1c'), leaf: lin('#5a7040'), tip: lin('#a89a58') }), leaves(), shrubs[0], terrain.heightAt, { rng }));
      scene.add(plant(leafyShrub({ ...bush, dark: lin('#2c1c2a'), leaf: lin('#7a4a68'), tip: lin('#c08aa0') }), leaves(), shrubs[1], terrain.heightAt, { rng }));
      const grass = [];
      for (let i = 0; i < 15000; i++) {
        const [x, z] = lookout(120);
        const g = noise.noise(x / 17 + ox, z / 17 + 5);
        if (g < -0.25 + rng.next() * 0.3) continue;
        const a = rng.range(0, 6.283);
        grass.push({ x, y: terrain.heightAt(x, z) - 0.05, z, seed: rng.next(), lx: Math.cos(a) * 0.35, lz: Math.sin(a) * 0.35, h: rng.range(0.9, 2.4) * (0.8 + 0.5 * g), w: 0.035, c: mix3(lin('#6a7a3c'), lin('#c8a860'), rng.next()) });
      }
      const blades = createStalks({ atmo, spots: grass, kind: 'grass', foot: lin('#26301e'), sun: lin(P.sun, 1.7), sky: lin(P.zenith, 0.7), segments: 2, gust: [0.6, 0.3, 0.16, 0.8], facing: 0.6 });
      scene.add(blades.object);
      addUpdater(blades.update);
    }

    scene.add(
      valleyFog({
        atmo,
        heightAt: terrain.heightAt,
        center: area.center,
        size: area.size,
        levels: [14, 28, 44],
        thickness: 18,
        opacity: 0.6,
      }),
    );

    const ahead = heading(look);
    scene.add(createBirds(atmo, { rng, count: 14, center: [ahead.x * 230, camZ + ahead.z * 230], radius: [40, 95], height: [100, 140], span: [2.8, 4.2], speed: [7, 11], color: [0.03, 0.035, 0.05] }));

    const dust = createParticles({
      rng,
      count: 450,
      box: [140, 50, 140],
      color: ['#ffe2b8', 1.3],
      size: 0.18,
      velocity: [0.15, 0.05, 0.1],
      sway: 1.2,
      twinkle: 0.6,
    });
    scene.add(dust.object);
    addUpdater(dust.update);

    return {
      post: {
        exposure: P.exposure,
        bloom: [0.28, 0.5, 2.2],
        godRays: { strength: 0.45, threshold: 1.6, tint: '#ffdcab' },
        vignette: 0.4,
        grade: { contrast: 1.1, saturation: 1.2, ...P.grade },
      },
      cameraAt(t, pos, target) {
        const x = Math.sin(t * 0.011) * 120;
        const z = camZ + Math.sin(t * 0.007) * 10;
        pos.set(x, terrain.heightAt(x, z) + 14, z);
        const aim = heading(look + Math.sin(t * 0.016) * 7);
        // look slightly down into the valley so the fog and the nearer ridges fill the frame
        target.set(pos.x * 0.4 + aim.x * 900, pos.y - 30, pos.z + aim.z * 900);
      },
    };
  },
};
