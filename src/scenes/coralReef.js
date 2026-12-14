import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { bakeLight, limb, paint, puff, scatterInstances, withSway } from '../natureKit.js';
import { fbm2, heading, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Underwater, the shared "sky" becomes the water around you: bright where the surface is,
// fading to deep blue all round, and the fog is the water itself.
const PALETTES = [
  { zenith: '#8fe9ea', horizon: '#0b4a66', ground: '#03182a', sun: '#dcfff6', fog: '#0d5a70', sand: '#e2d3a8' },
  { zenith: '#9af0dc', horizon: '#0a5560', ground: '#031c24', sun: '#e8fff0', fog: '#0f6466', sand: '#e6d8b0' },
  { zenith: '#86d8f4', horizon: '#0a3d6a', ground: '#03142c', sun: '#d6f4ff', fog: '#0b4c78', sand: '#d9cfae' },
];

const CORALS = {
  staghorn: [
    ['#7c3fa8', '#f0b8ff'],
    ['#c4563a', '#ffd0a0'],
    ['#2f9a90', '#c6fff2'],
  ],
  brain: [
    ['#6f6a2a', '#d8c86a'],
    ['#4e6e34', '#a8d27a'],
  ],
  fan: [
    ['#7e1d3c', '#ff7aa0'],
    ['#4b2380', '#c08cff'],
  ],
  sponge: [
    ['#a3421c', '#ff9a52'],
    ['#4a2a90', '#a782ff'],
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
    const b = a.clone().addScaledVector(dir, len);
    const g = prep(limb(a, b, r, depth === 0 ? r * 0.55 : r * 0.72, 4));
    const y0 = a.y;
    parts.push(paint(g, (x, y) => mix3(lin(base), lin(tip), smoothstep(0.2, 1.0, y) * 0.6 + (depth === 0 ? 0.4 * smoothstep(y0, y0 + len, y) : 0))));
    if (depth === 0) return;
    const n = 2 + (rng.next() < 0.35 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const d = dir.clone().add(new THREE.Vector3(rng.range(-0.7, 0.7), rng.range(0.1, 0.5), rng.range(-0.7, 0.7))).normalize();
      grow(b, d, len * rng.range(0.6, 0.8), r * 0.72, depth - 1);
    }
  };
  const stems = 5 + Math.floor(rng.next() * 3);
  for (let i = 0; i < stems; i++) {
    const az = rng.range(0, Math.PI * 2);
    const dir = new THREE.Vector3(Math.cos(az) * 0.6, 1, Math.sin(az) * 0.6).normalize();
    grow(new THREE.Vector3(Math.cos(az) * 0.05, 0, Math.sin(az) * 0.05), dir, rng.range(0.28, 0.38), 0.045, 2);
  }
  return bakeLight(merge(parts), light, { translucency: 0.2 });
}

// Brain coral: a low dome with winding grooves painted on.
function brainGeometry(rng, [dark, light2], light) {
  const g = prep(puff(new THREE.Vector3(0, 0.12, 0), 0.5, 0.62, 2, 0.06));
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0) pos.setY(i, pos.getY(i) * 0.2);
  const k = rng.range(16, 22);
  paint(g, (x, y, z) => {
    const w = Math.sin(x * k + Math.sin(z * k * 0.7) * 2.2) * Math.cos(z * k * 0.9 + Math.sin(x * k * 0.6) * 1.8);
    return mix3(lin(dark), lin(light2), smoothstep(-0.2, 0.5, w) * 0.8 + smoothstep(0.1, 0.4, y) * 0.2);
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
    grow(b, angle - rng.range(0.25, 0.5), len * rng.range(0.7, 0.85), r * 0.8, depth - 1);
    grow(b, angle + rng.range(0.25, 0.5), len * rng.range(0.7, 0.85), r * 0.8, depth - 1);
  };
  grow(new THREE.Vector3(0, 0, 0), 0, 0.22, 0.03, 5);
  return bakeLight(merge(parts), light, { translucency: 0.45 });
}

// Tube sponges: a cluster of open tubes.
function spongeGeometry(rng, [dark, bright], light) {
  const parts = [];
  const n = 3 + Math.floor(rng.next() * 4);
  for (let i = 0; i < n; i++) {
    const a = rng.range(0, Math.PI * 2);
    const r = i === 0 ? 0 : rng.range(0.08, 0.2);
    const h = rng.range(0.45, 1.0);
    const rad = rng.range(0.06, 0.1);
    const g = new THREE.CylinderGeometry(rad * 1.15, rad * 0.85, h, 9, 3, true);
    g.translate(Math.cos(a) * r, h / 2, Math.sin(a) * r);
    const pg = prep(g);
    paint(pg, (x, y) => mix3(lin(dark), lin(bright), smoothstep(0, h, y) * 0.8 + 0.1));
    parts.push(pg);
  }
  return bakeLight(merge(parts), light, { translucency: 0.3 });
}

// Seagrass: a tuft of long thin blades.
function grassGeometry(rng, light) {
  const parts = [];
  const blades = 9;
  for (let i = 0; i < blades; i++) {
    const h = rng.range(0.6, 1.0);
    const g = new THREE.PlaneGeometry(0.06, h, 1, 6);
    const pos = g.attributes.position;
    const bend = rng.range(-0.15, 0.15);
    for (let v = 0; v < pos.count; v++) {
      const t = pos.getY(v) / h + 0.5;
      pos.setX(v, pos.getX(v) * (1 - t * 0.7));
      pos.setY(v, t * h);
      pos.setZ(v, bend * t * t);
    }
    g.rotateY(rng.range(0, Math.PI));
    g.translate(rng.range(-0.12, 0.12), 0, rng.range(-0.12, 0.12));
    g.computeVertexNormals();
    const pg = prep(g);
    paint(pg, (x, y) => mix3(lin('#2f5a2a'), lin('#9cc45e'), smoothstep(0, 1, y)));
    parts.push(pg);
  }
  return bakeLight(merge(parts), light, { translucency: 0.5 });
}

function rockGeometry(rng, light) {
  const parts = [];
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Vector3(rng.range(-0.25, 0.25), rng.range(0.05, 0.2), rng.range(-0.25, 0.25));
    const g = prep(puff(c, rng.range(0.3, 0.45), rng.range(0.5, 0.7), 1, 0.25));
    paint(g, (x, y, z) => {
      const crust = smoothstep(0.1, 0.4, y) * (0.5 + 0.5 * Math.sin(x * 23 + z * 17));
      return mix3(lin('#4a4438'), lin('#8a5a6a'), crust * 0.5);
    });
    parts.push(g);
  }
  return bakeLight(merge(parts), light, { translucency: 0 });
}

// A small fish facing +Z, about one unit long.
function fishGeometry([back, belly, stripe], light) {
  const body = new THREE.SphereGeometry(0.5, 10, 7);
  body.scale(0.26, 0.42, 1);
  const tail = new THREE.ConeGeometry(0.22, 0.38, 4, 1);
  tail.rotateX(Math.PI / 2);
  tail.scale(0.25, 1, 1);
  tail.translate(0, 0, -0.62);
  const parts = [prep(body), prep(tail)].map((g) =>
    paint(g, (x, y, z) => {
      let c = mix3(lin(belly), lin(back), smoothstep(-0.12, 0.12, y));
      if (stripe && Math.abs(z - 0.05) < 0.09) c = lin(stripe);
      return c;
    }),
  );
  return bakeLight(merge(parts), light, { translucency: 0.1, sunScale: 1.2 });
}

const CausticShader = (atmo) =>
  new THREE.ShaderMaterial({
    name: 'Caustics',
    uniforms: atmo.uniforms,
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
      varying vec3 vWorld;
      varying vec3 vViewPos;
      float ridge(vec2 q) { return 1.0 - abs(dsNoise(q) * 2.0 - 1.0); }
      void main() {
        vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        float up = clamp(abs(n.y), 0.0, 1.0);
        // project along the light so caustics slide over slopes the right way
        vec2 p = vWorld.xz - uSunDir.xz / max(uSunDir.y, 0.2) * vWorld.y;
        float t = uTime * 0.32;
        vec2 q = p * 0.42;
        q += 0.6 * vec2(dsNoise(q * 0.6 + vec2(t, 0.0)), dsNoise(q * 0.6 + vec2(3.7, -t)));
        float a = ridge(q + vec2(t * 0.6, t * 0.4));
        float b = ridge(q * 1.43 + vec2(-t * 0.5, t * 0.7) + 5.1);
        float c = pow(a, 9.0) + pow(b, 9.0) * 0.8;
        float dist = length(vViewPos);
        float fade = exp(-dist * uFogDensity * 1.4) * smoothstep(0.3, 0.8, up);
        gl_FragColor = vec4(uSunColor * c * 0.42 * fade, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });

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
        float along = smoothstep(0.0, 0.45, vT) * (1.0 - smoothstep(0.75, 1.0, vT));
        float flicker = 0.55 + 0.45 * sin(uTime * (0.25 + 0.2 * fract(uSeed * 7.13)) + uSeed * 31.0);
        float fade = exp(-vDist * uFogDensity * 0.9) * smoothstep(2.0, 14.0, vDist);
        gl_FragColor = vec4(uSunColor * across * along * flicker * fade * 0.12, 1.0);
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

    atmo.set({
      zenith: [P.zenith, 1.3],
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 1.5,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [2.2, 9, 0, 1],
      horizonGlow: 0,
      fog: { density: 0.017, falloff: 0.002, base: 0, tint: [P.fog, 0.45], noise: [0.2, 0.03, 0.4, 0.2] },
      // From below, the "clouds" read as the rippling surface.
      clouds: { cover: 0.62, scale: 7, lit: ['#effffb', 1.5], shade: P.zenith, opacity: 0.55, height: 0.03, wind: [0.03, 0.018] },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
      moon: { dir: new THREE.Vector3(0, -1, 0), color: '#000000' },
    });

    const reefMask = (x, z) => smoothstep(-0.15, 0.25, fbm2(noise, x / 90 + ox, z / 90, 3));
    const pathX = (z) => Math.sin(z * 0.012) * 14;
    const fwd = heading(look);
    const sideV = heading(look + 90);
    // Work in the reef's own frame (along / across the camera's path).
    const toLocal = (x, z) => [x * sideV.x + z * sideV.z, x * fwd.x + z * fwd.z];

    const height = (x, z) => {
      const [u, v] = toLocal(x, z);
      const warp = fbm2(noise, x / 60 + ox, z / 60, 2) * 2.5;
      const ripples = Math.sin((u * 0.8 + v * 0.3) * 0.9 + warp) * 0.22;
      const dunes = fbm2(noise, x / 140 + ox, z / 140, 3) * 2.2;
      const reef = reefMask(x, z);
      const mounds = Math.pow(ridged2(noise, x / 45 + ox, z / 45, 4), 1.6) * 5 * reef;
      const channel = Math.exp(-Math.pow((u - pathX(v)) / 9, 2));
      const drop = smoothstep(120, 400, Math.abs(u)) * 22 + smoothstep(150, 420, v) * 10;
      return ripples * (1 - reef * 0.8) + dunes + mounds * (1 - channel * 0.7) + drop - 2;
    };

    const light = { sunDir, sun: lin('#c8fbff', 1.7), sky: lin('#4fb7c4', 0.9), ground: lin('#0a2a33', 0.4) };
    const sand = lin(P.sand);
    const terrain = buildTerrain({
      atmo,
      size: 900,
      segments: 380,
      center: [fwd.x * -60, fwd.z * -60],
      height,
      albedo: (x, z, h, nx, ny) => {
        const reef = reefMask(x, z);
        const speck = noise.noise(x / 4 + ox, z / 4) * 0.5 + 0.5;
        const rubble = mix3([0.22, 0.17, 0.15], [0.34, 0.2, 0.26], speck);
        const v = 0.88 + 0.12 * noise.noise(x / 12, z / 12 + ox);
        let c = [sand[0] * v, sand[1] * v, sand[2] * v];
        c = mix3(c, rubble, reef * 0.7);
        return mix3(c, [0.16, 0.15, 0.13], 1 - smoothstep(0.6, 0.85, ny));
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
    scene.add(terrain.mesh);

    const caustics = new THREE.Mesh(terrain.mesh.geometry, CausticShader(atmo));
    caustics.renderOrder = 1;
    scene.add(caustics);

    const area = [-150, 150, -270, 190];
    const inChannel = (x, z) => {
      const [u, v] = toLocal(x, z);
      return Math.abs(u - pathX(v)) < 4;
    };
    const shade = (x, z) => 0.55 + 0.45 * terrain.shadowAt(x, z);
    const reefAccept = (min, extra = 0) => (x, z) => {
      if (inChannel(x, z)) return false;
      const r = reefMask(x, z);
      if (r < min) return false;
      return noise.noise(x / 14 + ox + extra, z / 14) > 0.15 - r * 0.6;
    };
    const plain = () => withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
    const add = (mesh) => scene.add(mesh);

    CORALS.staghorn.forEach((cols, i) =>
      add(
        scatterInstances({
          geometry: staghornGeometry(rng, cols, light),
          material: plain(),
          count: 240,
          rng,
          area,
          heightAt: terrain.heightAt,
          accept: reefAccept(0.35, i * 13),
          minScale: 1.6,
          maxScale: 3.4,
          aspect: [0.9, 1.4],
          shade,
        }),
      ),
    );
    CORALS.brain.forEach((cols, i) =>
      add(
        scatterInstances({
          geometry: brainGeometry(rng, cols, light),
          material: plain(),
          count: 260,
          rng,
          area,
          heightAt: terrain.heightAt,
          accept: reefAccept(0.2, 40 + i * 7),
          minScale: 1.0,
          maxScale: 2.8,
          aspect: [1.0, 1.6],
          sink: 0.1,
          shade,
        }),
      ),
    );
    CORALS.fan.forEach((cols, i) =>
      add(
        scatterInstances({
          geometry: fanGeometry(rng, cols, light),
          material: withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, {
            amount: 0.07,
            speed: 0.9,
            height: 1,
            axis: [fwd.x, fwd.z],
            key: 'reef-fan',
          }),
          count: 160,
          rng,
          area,
          heightAt: terrain.heightAt,
          accept: reefAccept(0.5, 70 + i * 5),
          minScale: 2.0,
          maxScale: 3.6,
          tilt: 0.12,
          shade,
        }),
      ),
    );
    CORALS.sponge.forEach((cols, i) =>
      add(
        scatterInstances({
          geometry: spongeGeometry(rng, cols, light),
          material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo),
          count: 150,
          rng,
          area,
          heightAt: terrain.heightAt,
          accept: reefAccept(0.3, 90 + i * 9),
          minScale: 1.4,
          maxScale: 3.0,
          shade,
        }),
      ),
    );
    add(
      scatterInstances({
        geometry: rockGeometry(rng, light),
        material: plain(),
        count: 260,
        rng,
        area,
        heightAt: terrain.heightAt,
        accept: (x, z) => !inChannel(x, z) && reefMask(x, z) > 0.4 && noise.noise(x / 30, z / 30 + ox) > 0.1,
        minScale: 2,
        maxScale: 5,
        sink: 0.15,
        shade,
      }),
    );
    add(
      scatterInstances({
        geometry: grassGeometry(rng, light),
        material: withSway(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo, {
          amount: 0.22,
          speed: 1.1,
          height: 1,
          axis: [fwd.x, fwd.z],
          key: 'reef-grass',
        }),
        count: 2200,
        rng,
        area,
        heightAt: terrain.heightAt,
        accept: (x, z) => !inChannel(x, z) && reefMask(x, z) < 0.35 && noise.noise(x / 22 + 50, z / 22 + ox) > 0.2,
        minScale: 0.9,
        maxScale: 2.2,
        tilt: 0.15,
        shade,
      }),
    );

    // Shafts of sunlight from the surface, scattered around the path.
    const down = sunDir.clone().negate();
    const shafts = [];
    for (let i = 0; i < 34; i++) {
      const along = rng.range(-220, 160);
      const across = pathX(along) + rng.range(-70, 70);
      const bx = sideV.x * across + fwd.x * along;
      const bz = sideV.z * across + fwd.z * along;
      const bottom = new THREE.Vector3(bx, terrain.heightAt(bx, bz) - 1, bz);
      const top = bottom.clone().addScaledVector(down, -rng.range(36, 50) / Math.max(-down.y, 0.3));
      const shaft = createShaft(atmo, top, bottom, rng.range(2.5, 7), rng.next() * 100);
      shafts.push(shaft);
      scene.add(shaft);
    }

    // Two small schools of fish swimming slow loops through the reef.
    const schools = [
      { colors: ['#2c5d8a', '#d9e8ef', null], count: 140, radius: 46, speed: 0.045, height: 6, size: 0.55, spread: 5 },
      { colors: ['#f0c23c', '#fff2b0', '#2a2a40'], count: 60, radius: 30, speed: -0.06, height: 4, size: 0.7, spread: 3 },
    ];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const v = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (const school of schools) {
      const mesh = new THREE.InstancedMesh(fishGeometry(school.colors, light), plain(), school.count);
      mesh.frustumCulled = false;
      const offsets = [];
      for (let i = 0; i < school.count; i++) {
        offsets.push({
          o: new THREE.Vector3(rng.range(-1, 1), rng.range(-0.5, 0.5), rng.range(-1, 1)).multiplyScalar(school.spread),
          ph: rng.range(0, Math.PI * 2),
          k: rng.range(0.8, 1.2),
        });
      }
      const cx = sideV.x * rng.range(-20, 20) + fwd.x * rng.range(-90, -40);
      const cz = sideV.z * rng.range(-20, 20) + fwd.z * rng.range(-90, -40);
      const pathAt = (t, out) => {
        const a = t * school.speed;
        const x = cx + Math.cos(a) * school.radius;
        const z = cz + Math.sin(a * 1.0) * school.radius * 0.7;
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

    const snow = createParticles({
      rng,
      count: 1400,
      box: [70, 36, 70],
      color: ['#cdf6ee', 0.55],
      size: 0.05,
      velocity: [fwd.x * 0.15, -0.06, fwd.z * 0.15],
      sway: 0.8,
      opacity: 0.7,
      twinkle: 0.5,
    });
    const bubbles = createParticles({
      rng,
      count: 120,
      box: [40, 30, 40],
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

    let smoothY = null;
    return {
      post: {
        exposure: 1.0,
        bloom: [0.6, 0.7, 0.7],
        godRays: { strength: 0.8, threshold: 1.1, tint: '#c4fbff' },
        vignette: 0.5,
      },
      cameraAt(t, pos, target) {
        const along = Math.sin(t * 0.006) * 130 - 40;
        const across = pathX(along) + Math.sin(t * 0.017) * 3;
        const x = sideV.x * across + fwd.x * along;
        const z = sideV.z * across + fwd.z * along;
        let floor = 0;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) floor = Math.max(floor, terrain.heightAt(x + i * 6, z + j * 6));
        const y = floor + 6;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.03;
        pos.set(x, smoothY, z);
        const aim = heading(look + Math.sin(t * 0.013) * 14);
        target.set(pos.x + aim.x * 60, pos.y + 2 + Math.sin(t * 0.021) * 5, pos.z + aim.z * 60);
      },
    };
  },
};
