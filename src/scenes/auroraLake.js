import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { NOISE_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { addSnowDetail } from '../snow.js';
import { firGeometry, pineGeometry, scatterTrees } from '../trees.js';
import { fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { low: ['#38ff9e', 1.5], high: ['#b45cff', 1.0], zenith: '#02050f', horizon: '#0b1d2e', haze: '#0c2230' },
  { low: ['#46ffcf', 1.4], high: ['#ff5cae', 0.85], zenith: '#03060f', horizon: '#111b30', haze: '#101c30' },
  { low: ['#8bff5a', 1.3], high: ['#5ca8ff', 0.95], zenith: '#020710', horizon: '#091d26', haze: '#0a2028' },
];

// The night sky is drawn here rather than by the shared sky, so the stars stay pin-sharp points
// (one pixel wide at any resolution, so bloom only gives the brightest a small halo) and the
// aurora's brightness saturates softly instead of piling up into glowing blobs where a curtain
// folds edge-on. The same mesh is drawn again by the lake's reflection camera.
function nightSky(atmo, { look, milkyAxis, strength, low, high, distance }) {
  const uniforms = {
    ...atmo.uniforms,
    uLook: { value: new THREE.Vector2(Math.cos(look), Math.sin(look)) },
    uMilky: { value: milkyAxis },
    uAur: { value: strength },
    uAurLow: { value: low },
    uAurHigh: { value: high },
    uAurDist: { value: distance },
  };
  const material = new THREE.ShaderMaterial({
    name: 'NightSky',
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
      /* glsl */ `
      uniform vec2 uLook;
      uniform vec3 uMilky;
      uniform float uAur;
      uniform vec3 uAurLow;
      uniform vec3 uAurHigh;
      uniform float uAurDist;
      varying vec3 vDir;

      // One star per lit cell, drawn as a point about a pixel wide; pix is a pixel's angular size.
      vec3 starLayer(vec3 rd, float scale, float threshold, float gain, float pix) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < threshold) return vec3(0.0);
        vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
        float b = (h - threshold) / (1.0 - threshold);
        float r = pix * 0.4;
        float s = exp(-dot(d, d) / (r * r));
        float tw = 0.8 + 0.2 * sin(uTime * (1.1 + h * 4.0) + h * 91.0);
        vec3 tint = mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.86, 0.7), dsHash13(id + 7.7));
        return tint * s * tw * gain * (0.08 + 2.6 * b * b * b);
      }

      vec3 stars(vec3 rd, float band, float pix) {
        vec3 col = starLayer(rd, 90.0, 0.965, 1.0, pix);
        col += starLayer(rd, 210.0, 0.97 - band * 0.06, 0.6, pix);
        col += starLayer(rd, 420.0, 0.97 - band * 0.12, 0.4, pix) * band;
        return col;
      }

      vec3 milkyWay(vec3 rd, float band) {
        float n = dsFbm3(rd * 4.5);
        float lanes = smoothstep(0.38, 0.62, dsFbm3(rd * 10.0 + 4.0));
        vec3 glow = mix(vec3(0.16, 0.2, 0.42), vec3(0.75, 0.62, 0.5), smoothstep(0.45, 0.8, n));
        return glow * band * (0.1 + n * n * 1.1) * (0.25 + 0.75 * lanes) * 0.22;
      }

      // Two wavy curtains, built from horizontal slices: sampling the same noise at the same ground
      // position on every slice gives the vertical rays. The sum is squashed with 1 - exp(-x),
      // so where a fold lines up with the view it brightens without blowing out.
      vec3 aurora(vec3 rd) {
        if (rd.y < 0.015) return vec3(0.0);
        vec2 q = vec2(rd.x * uLook.x + rd.z * uLook.y, rd.z * uLook.x - rd.x * uLook.y); // look-aligned
        float jitter = dsHash12(gl_FragCoord.xy);
        float t = uTime * 0.05;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 22; i++) {
          float fi = (float(i) + jitter) / 22.0;
          float h = 1.0 + fi * 1.7;
          vec2 p = q * (h / rd.y);
          float w1 = sin(p.x * 0.42 + t * 1.7) * 0.9 + (dsNoise(vec2(p.x * 0.33 + t, 1.7)) - 0.5) * 4.4 + (dsNoise(vec2(p.x * 1.3 - t, 8.1)) - 0.5) * 0.9;
          float w2 = sin(p.x * 0.28 - t * 1.3 + 2.0) * 1.2 + (dsNoise(vec2(p.x * 0.23 - t * 0.7, 5.3)) - 0.5) * 5.0;
          // each curtain brightens and dies away along its length
          float s1 = smoothstep(0.12, 0.7, dsNoise(vec2(p.x * 0.24 - t * 0.8, 21.0)));
          float s2 = smoothstep(0.2, 0.75, dsNoise(vec2(p.x * 0.2 + t * 0.6, 33.0)));
          float d1 = -p.y - uAurDist - w1;
          float d2 = -p.y - uAurDist * 1.6 - w2;
          float curtain = exp(-d1 * d1 * 10.0) * (0.12 + s1) + 0.6 * exp(-d2 * d2 * 6.0) * s2;
          float rays = 0.15 + 0.85 * pow(dsNoise(vec2(p.x * 5.0 + t * 3.0, 0.5)), 2.0);
          // bright lower edge, a long fade upwards
          float fade = smoothstep(0.0, 0.1, fi) * pow(1.0 - fi, 1.6) * (1.0 + 1.6 * exp(-fi * 7.0));
          vec3 c = mix(uAurLow, uAurHigh, smoothstep(0.2, 0.9, fi));
          acc += c * curtain * rays * fade;
        }
        acc *= uAur * 0.327;
        return (1.0 - exp(-acc * 1.6)) * 1.4 * smoothstep(0.015, 0.14, rd.y);
      }

      void main() {
        vec3 rd = normalize(vDir);
        float pix = max(length(fwidth(rd)), 1e-4);
        float across = dot(rd, uMilky);
        float band = exp(-across * across * 12.0);
        vec3 col = atmoBase(rd);
        float above = smoothstep(-0.01, 0.05, rd.y);
        col += (stars(rd, band, pix) + milkyWay(rd, band)) * above;
        col += aurora(rd);
        // the air low down glows with it, so the hills stand out against the sky all along the horizon
        col += uAurLow * uAur * 0.075 * exp(-max(rd.y, 0.0) * 7.0) * (0.35 + 0.65 * smoothstep(-0.2, 1.0, dot(rd.xz, vec2(uLook.y, -uLook.x))));
        gl_FragColor = vec4(col, 1.0);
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

// Still water: a mirror rendered at half resolution, gently broken up by slow ripples.
const LakeShader = {
  name: 'Lake',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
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
    varying vec4 vUv;
    varying vec3 vWorld;
    varying vec3 vViewPos;
    void main() {
      vec2 p = vWorld.xz;
      float dist = length(vViewPos);
      vec2 rip = vec2(dsNoise(p * 0.05 + vec2(uTime * 0.12, 0.0)) - 0.5, dsNoise(p * 0.05 + vec2(4.0, uTime * 0.1)) - 0.5);
      rip += 0.5 * vec2(dsNoise(p * 0.21 - uTime * 0.25) - 0.5, dsNoise(p * 0.21 + 7.0 + uTime * 0.2) - 0.5);
      vec4 uv = vUv;
      uv.xy += rip * uv.w * 0.016 * exp(-dist / 1500.0);
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.04 + 0.96 * pow(1.0 - max(V.y, 0.0), 5.0);
      vec3 col = refl * mix(0.72, 0.97, fres) + color;
      gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
    }`,
};

export default {
  id: 'aurora-lake',
  title: 'Aurora Lake',
  subtitle: 'Northern lights over still water',
  swatch: ['#3dffa0', '#1a1440'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    // The moon stands off to one side, out of view, so every ridge has a lit and a shaded face.
    const moonDir = sunDirection(look + rng.sign() * rng.range(70, 105), rng.range(16, 28));
    const ox = rng.range(0, 1000);
    const lake = { x: 0, z: -700 };
    const low = new THREE.Color(P.low[0]).multiplyScalar(P.low[1]);
    const high = new THREE.Color(P.high[0]).multiplyScalar(P.high[1]);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: '#04070b',
      skyCurve: 0.6,
      sunDir: moonDir,
      sunColor: ['#9db4ff', 0.25],
      glow: [0.2, 20, 0, 0.9],
      horizonGlow: 0.1,
      // A thin aurora-lit mist pools low over the water and between the hills.
      fog: { density: 0.00026, falloff: 0.007, base: 0, tint: [new THREE.Color(P.haze).lerp(new THREE.Color(P.low[0]), 0.03), 0.6] },
      clouds: { cover: 0 },
      stars: 0,
      milkyWay: 0,
      aurora: { strength: 0 },
    });

    // The shared sky would only be painted over, so leave it out and draw ours instead.
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;
    scene.add(
      nightSky(atmo, {
        look: (look * Math.PI) / 180,
        milkyAxis: new THREE.Vector3(rng.range(-0.6, 0.6), 0.35, rng.range(0.3, 0.9)).normalize(),
        strength: rng.range(1.2, 1.5),
        low,
        high,
        distance: rng.range(4.5, 6),
      }),
    );

    const camZ0 = lake.z + 470 / 1.2;
    const height = (x, z) => {
      const d = Math.hypot(x - lake.x, (z - lake.z) * 1.2);
      const rim = smoothstep(650, 1900, d);
      const massif = fbm2(noise, x / 2600 + ox, z / 2600 + 3, 3) * 0.5 + 0.5;
      const peaks = Math.pow(massif, 1.3) * (0.5 + 0.5 * ridged2(noise, x / 1300 + ox, z / 1300, 5)) * 900;
      const shore = fbm2(noise, x / 160 + ox, z / 160, 3) * 14;
      // the hills part in the middle of the view, so the curtains come right down to the water
      const az = Math.atan2(x - lake.x, camZ0 - z) - (look * Math.PI) / 180;
      const pass = 0.44 + 0.56 * smoothstep(0.1, 0.62, Math.abs(az + 0.09 * Math.sin(ox)));
      return -26 + rim * (peaks + 110) * pass + shore + 34 * smoothstep(380, 640, d);
    };

    // Snow wherever it can lie and bare rock only on steep faces; the aurora tints the
    // upward-facing snow.
    const light = {
      sunDir: moonDir,
      sun: lin('#b4c6ff', 0.95),
      sky: [0.04 + low.r * 0.045, 0.055 + low.g * 0.05, 0.1 + low.b * 0.045],
      ground: lin('#05080c', 0.5),
    };
    const terrain = buildTerrain({
      atmo,
      size: 6000,
      segments: 320,
      center: [0, -1400],
      height,
      albedo: (x, z, h, nx, ny) => {
        const s = smoothstep(0.6, 0.76, ny + noise.noise(x / 80, z / 80) * 0.08);
        const v = 0.85 + 0.15 * noise.noise(x / 30 + ox, z / 30);
        return [0.035 + 0.5 * s * v, 0.04 + 0.53 * s * v, 0.05 + 0.6 * s * v];
      },
      sunDir: moonDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      erode: { passes: 40, talus: 1.5 },
      shadowSoftness: 10,
      aoStrength: 0.01,
    });
    addSnowDetail(terrain.mesh.material, { windAngle: rng.range(0, Math.PI), shade: [0.5, 0.66, 0.9], sun: lin('#b4c6ff', 0.9), relief: 1.1, reliefScale: 0.75, glints: 0.35 });
    scene.add(terrain.mesh);

    const pine = pineGeometry({
      rng,
      leafDark: lin('#0c1712'),
      leafLight: lin('#1f3326'),
      trunk: lin('#140e0a'),
      snow: lin('#9eb0c8'),
      light,
      layers: 6,
      segments: 6,
      slim: 0.75,
    });
    const camPos0 = { x: 0, z: camZ0 };
    const trees = scatterTrees({
      atmo,
      geometry: pine,
      count: 3300,
      rng,
      area: [-1600, 1600, -2000, 700],
      heightAt: terrain.heightAt,
      accept: (x, z) => {
        if (Math.hypot(x - camPos0.x, z - camPos0.z) < 30) return false;
        const h = terrain.heightAt(x, z);
        if (h < 4 || h > 380) return false;
        const [, ny] = terrain.normalAt(x, z);
        // Clumps with snowy clearings between them, thinning out up the slopes.
        return ny > 0.8 && noise.noise(x / 150 + ox, z / 150) > 0.0 + h / 900 && noise.noise(x / 45, z / 45 + ox) > -0.4;
      },
      minScale: 10,
      maxScale: 24,
    });
    scene.add(trees);
    // a few feathered, snowy firs on the near shore, dark against the glow
    const firs = scatterTrees({
      atmo,
      geometry: firGeometry({ rng, leafDark: lin('#0c1712'), leafLight: lin('#22382c'), trunk: lin('#140e0a'), snow: lin('#a8bad4'), light }),
      count: 90,
      rng,
      area: [-420, 420, camZ0 - 420, camZ0 - 20],
      heightAt: terrain.heightAt,
      accept: (x, z) => terrain.heightAt(x, z) > 0.8 && terrain.heightAt(x, z) < 45,
      minScale: 13,
      maxScale: 25,
    });
    scene.add(firs);

    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const water = new Reflector(new THREE.PlaneGeometry(4200, 4200), {
      shader: LakeShader,
      textureWidth: Math.max(256, Math.floor(size.x * 0.5)),
      textureHeight: Math.max(256, Math.floor(size.y * 0.5)),
      color: 0x000000,
      clipBias: 0.002,
      multisample: 2,
    });
    for (const key in atmo.uniforms) water.material.uniforms[key] = atmo.uniforms[key];
    water.material.uniforms.color.value = new THREE.Color(0.003, 0.007, 0.011);
    water.rotation.x = -Math.PI / 2;
    water.position.set(lake.x, 0, lake.z);
    scene.add(water);

    return {
      post: {
        exposure: 1.2,
        bloom: [0.45, 0.45, 0.9],
        vignette: 0.4,
        grade: { contrast: 1.08, saturation: 1.1, lift: '#02040c' },
      },
      cameraAt(t, pos, target) {
        const x = camPos0.x + Math.sin(t * 0.01) * 22;
        const z = camPos0.z + Math.sin(t * 0.007) * 5;
        pos.set(x, Math.max(terrain.heightAt(x, z), 0) + 5, z);
        const aim = heading(look + Math.sin(t * 0.014) * 12);
        target.set(pos.x + aim.x * 1000, pos.y + 118, pos.z + aim.z * 1000);
      },
    };
  },
};
