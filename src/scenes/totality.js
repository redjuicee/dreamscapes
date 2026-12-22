import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ATMO_GLSL, NOISE_GLSL, withAtmosphere } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { withSurface } from '../flora.js';
import { addRockDetail } from '../rock.js';
import { buildTerrain } from '../terrain.js';
import { clamp, DEG, fbm2, heading, lin, ridged2, smoothstep, sunDirection } from '../util.js';

// A total eclipse of the sun, seen from a summit above a sea of clouds. The moon slides slowly
// back and forth across the sun: most of the time the corona hangs alone in a dark sky, and at each
// end of the swing a bead of sunlight breaks past the moon's edge, the "diamond ring", and the
// clouds light up. Outside the moon's shadow it is still day, so there is a sunset all the way round.

const PALETTES = [
  {
    // classic: salmon and gold under slate blue
    zenith: '#0a1230', mid: '#3c3a78', horizon: '#ff9a52', low: '#ffc27a', cloud: '#4a5a94', cloudDeep: '#141c40', snow: '#c8d2ee',
    swatch: ['#ff9a52', '#0b1230'], grade: { contrast: 1.07, saturation: 1.1, lift: '#04061a' },
  },
  {
    // rose and violet
    zenith: '#120a2e', mid: '#5a2f7c', horizon: '#ff6f7e', low: '#ffb09a', cloud: '#5c5096', cloudDeep: '#1b1440', snow: '#d2ccf0',
    swatch: ['#ff6f7e', '#140b30'], grade: { contrast: 1.07, saturation: 1.08, lift: '#08041a' },
  },
  {
    // cold air: lemon light under deep teal
    zenith: '#041a2c', mid: '#1d5470', horizon: '#ffc25e', low: '#ffe0a0', cloud: '#3f6c8e', cloudDeep: '#0c2438', snow: '#c4dcec',
    swatch: ['#ffc25e', '#052030'], grade: { contrast: 1.07, saturation: 1.08, lift: '#021018' },
  },
];

const SUN = 2.25 * DEG; // radius of the sun in the sky, much larger than life
const MOON = 1.034; // the moon's radius, in suns

function eclipseSky(atmo, u) {
  const material = new THREE.ShaderMaterial({
    name: 'EclipseSky',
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
      /* glsl */ `
      uniform vec3 uX;         // screen-aligned axes around the sun
      uniform vec3 uY;
      uniform vec2 uMoon;      // offset of the moon, in sun radii
      uniform vec2 uAxis;      // the sun's equator
      uniform float uBead;     // 0 in totality, 1 at the height of the diamond ring
      uniform float uSeed;
      uniform vec3 uMid;
      uniform float uPix;
      uniform vec3 uVenus;
      varying vec3 vDir;

      vec3 stars(vec3 rd, float scale, float threshold, float gain) {
        vec3 p = rd * scale;
        vec3 id = floor(p);
        float h = dsHash13(id);
        if (h < threshold) return vec3(0.0);
        vec3 d = (fract(p) - (dsHash33(id + 19.19) * 0.7 + 0.15)) / scale;
        float b = (h - threshold) / (1.0 - threshold);
        float r = uPix * (0.6 + 0.5 * b * b);
        float tw = 0.75 + 0.25 * sin(uTime * (1.3 + h * 5.0) + h * 91.0);
        vec3 tint = mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.86, 0.7), dsHash13(id + 7.7));
        return tint * exp(-dot(d, d) / (r * r)) * gain * tw * (0.12 + 2.6 * b * b * b);
      }

      // The corona: pearly gas combed into rays by the sun's magnetic field. Long tapering streamers
      // reach out near the equator, short straight plumes stand on the poles.
      vec3 corona(vec2 q, float r) {
        vec2 e = q / max(r, 1e-4);
        float x = max(r - 1.0, 0.0);
        float bend = (dsNoise3(vec3(e * 1.7, uSeed + 11.0)) - 0.5) * 0.26 * min(x, 3.0);
        e = vec2(e.x - e.y * bend, e.y + e.x * bend);
        e /= max(length(e), 1e-4);
        float eq = dot(e, uAxis);
        eq *= eq;
        float broad = dsNoise3(vec3(e * 2.1, uSeed + uTime * 0.008));
        float mid = dsNoise3(vec3(e * 5.2, uSeed + 5.0 + x * 0.12));
        float fine = dsNoise3(vec3(e * 15.0, uSeed + 9.0 + x * 0.25 - uTime * 0.02));
        float hair = dsNoise3(vec3(e * 38.0, uSeed + 14.0 + x * 0.4));
        float streamer = smoothstep(0.34, 0.78, broad * (0.62 + 0.5 * eq) + mid * 0.3);
        float comb = 0.42 + 0.7 * mid * fine * 2.0 + 0.3 * (hair - 0.5) + 0.25 * (fine - 0.5);
        float reach = 0.42 + 2.3 * streamer;
        float outer = exp(-x / reach) * (0.12 + 0.95 * streamer) * comb;
        float inner = exp(-x * 5.5) * (0.75 + 0.7 * (fine - 0.5)) + 0.22 * exp(-x * 1.6) * (0.5 + mid);
        float haze = 0.02 / (0.35 + x * x);
        float fall = 1.0 - smoothstep(3.5, 8.5, r);
        vec3 col = vec3(1.0, 0.97, 0.93) * inner * 1.35 + mix(vec3(0.95, 0.96, 1.0), vec3(0.62, 0.74, 1.0), smoothstep(0.0, 3.2, x)) * outer * 0.72;
        return (col + vec3(0.7, 0.8, 1.0) * haze) * fall;
      }

      void main() {
        vec3 rd = normalize(vDir);
        float y = max(rd.y, 0.0);
        vec3 col = atmoBase(rd);
        col += uMid * exp(-y * 5.5) * (1.0 - exp(-y * 16.0)) * 0.9;     // the band between the glow and the dark
        float edge = dsNoise(vec2(rd.x, rd.z) * 3.0 + uSeed);
        col += uHorizon * exp(-y * 26.0) * (0.25 + 0.6 * edge);         // far clouds outside the shadow
        float lift = smoothstep(0.03, 0.3, rd.y);
        float sd = dot(rd, uSunDir);
        float dark = 1.0 - 0.8 * uBead;
        vec3 st = stars(rd, 80.0, 0.975, 1.0) + stars(rd, 190.0, 0.985, 0.6);
        vec3 vd = rd - uVenus;
        st += vec3(1.0, 0.96, 0.88) * (exp(-dot(vd, vd) / (uPix * uPix * 4.0)) * 5.0 + exp(-length(vd) * 260.0) * 0.35);

        if (sd > 0.9) {
          vec2 q = vec2(dot(rd, uX), dot(rd, uY)) / (sd * ${Math.tan(SUN).toFixed(6)});
          float px = uPix / ${Math.tan(SUN).toFixed(6)};
          float r = length(q);
          vec2 m = q - uMoon;
          float mr = length(m);
          vec2 e = m / max(mr, 1e-4);
          // mountains and valleys on the moon's edge break the last sunlight into beads
          float limb = ${MOON.toFixed(4)} + (dsNoise3(vec3(e * 14.0, 3.0)) - 0.5) * 0.007;
          float outside = smoothstep(limb - px * 0.75, limb + px * 0.75, mr);
          vec3 c = corona(q, r);
          // loops of glowing hydrogen just above the sun's edge
          vec2 s = q / max(r, 1e-4);
          float tall = smoothstep(0.62, 0.86, dsNoise3(vec3(s * 6.5, uSeed + 31.0)));
          float loops = smoothstep(0.25, 0.6, dsNoise3(vec3(q * 22.0, uSeed)));
          float high = 1.05 + 0.2 * tall;
          float prom = (1.0 - smoothstep(high - 0.05, high, r)) * (0.35 + tall * (0.6 + loops));
          c = mix(c, vec3(1.7, 0.22, 0.42), clamp(prom * 1.3, 0.0, 0.92));
          float face = 1.0 - smoothstep(1.0 - px * 0.6, 1.0 + px * 0.6, r);
          c += vec3(1.0, 0.95, 0.86) * face * 60.0;
          vec3 ash = vec3(0.010, 0.013, 0.024) * (0.6 + 0.8 * dsNoise(m * 2.6 + 4.0));
          col = mix(ash * 0.35 + col * 0.01, col + c, outside);
          st *= outside * smoothstep(1.2, 5.0, r);
          // glare of the bead, in the eye rather than in the sky
          vec2 b = q - uMoon / max(length(uMoon), 1e-4) * -1.0;
          float bd = length(b);
          float spikes = pow(abs(b.x * b.y) / max(bd * bd, 1e-6) * 2.0, 0.5);
          col += vec3(1.0, 0.93, 0.82) * uBead * (4.0 * exp(-bd * 5.0) + 0.07 * exp(-bd * 0.4) + 1.6 * exp(-bd * 0.95) * pow(max(1.0 - spikes, 0.0), 5.0));
        }
        col += vec3(0.5, 0.6, 0.85) * 0.035 * pow(max(sd, 0.0), 24.0) * lift;
        col += st * lift * dark;
        gl_FragColor = vec4(min(col, vec3(60.0)), 1.0);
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

// Cumulus tops, drawn once into a repeating height map: a union of round puffs with smaller puffs
// riding on them. After that a frame only needs a few texture reads instead of thousands of hashes.
// Red is the height, green and blue its slope.
function bakePuffs(renderer, seed) {
  const size = 1024;
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.HalfFloatType,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  });
  const quad = new FullScreenQuad(
    new THREE.ShaderMaterial({
      uniforms: { uSeed: { value: seed } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform float uSeed;
        varying vec2 vUv;
        // smooth noise and round puffs that both repeat every n cells
        float tileNoise(vec2 uv, float n) {
          vec2 p = uv * n;
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          vec2 j = mod(i + 1.0, n);
          i = mod(i, n);
          return mix(mix(dsHash12(i + uSeed), dsHash12(vec2(j.x, i.y) + uSeed), f.x), mix(dsHash12(vec2(i.x, j.y) + uSeed), dsHash12(j + uSeed), f.x), f.y);
        }
        float puffs(vec2 uv, float n, float k) {
          vec2 p = uv * n;
          vec2 c = floor(p);
          float sum = 0.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = c + vec2(float(x), float(y));
            vec3 h = dsHash33(vec3(mod(g, n) + uSeed, k));
            vec2 d = p - g - 0.15 - 0.7 * h.xy;
            float rad = 0.55 + 0.4 * h.z;
            float t = max(1.0 - dot(d, d) / (rad * rad), 0.0);
            sum += exp(9.0 * sqrt(t) * (0.55 + 0.45 * h.z));      // a soft maximum rounds off the joins
          }
          return log(sum / 9.0 + 1e-4) / 9.0 + 0.25;
        }
        float height(vec2 uv) {
          vec2 w = vec2(tileNoise(uv, 6.0), tileNoise(uv + 0.37, 6.0)) - 0.5;
          uv += w * 0.05;
          float h = 0.62 * puffs(uv, 7.0, 1.0);
          uv += (vec2(tileNoise(uv, 19.0), tileNoise(uv + 0.21, 19.0)) - 0.5) * 0.016;
          h += 0.27 * puffs(uv, 17.0, 2.0);
          h += 0.125 * puffs(uv, 41.0, 3.0);
          h += 0.05 * puffs(uv, 97.0, 4.0);
          return h;
        }
        void main() {
          float e = 1.0 / 1024.0;
          float h = height(vUv);
          gl_FragColor = vec4(h, (height(vUv + vec2(e, 0.0)) - h) / e, (height(vUv + vec2(0.0, e)) - h) / e, 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    }),
  );
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  quad.material.dispose();
  quad.dispose();
  return rt;
}

const TILE = 2700; // metres of cloud that one copy of the map covers

function cloudSea(atmo, u, puffs, { height }) {
  const n = 200;
  const geometry = new THREE.PlaneGeometry(2, 2, n, n);
  geometry.rotateX(-Math.PI / 2);
  const FIELD = /* glsl */ `
    uniform sampler2D uPuffs;
    uniform vec2 uDrift;
    // slow swells, so the copies of the map never line up
    float swell(vec2 p) { return dsNoise(p * 0.00055 + 7.0) * 0.65 + dsNoise(p * 0.0014 - 3.0) * 0.35; }
    const mat2 TURN = mat2(0.8, 0.6, -0.6, 0.8);`;
  const material = new THREE.ShaderMaterial({
    name: 'ShadowClouds',
    uniforms: { ...atmo.uniforms, ...u, uHeight: { value: height }, uPuffs: { value: puffs.texture } },
    vertexShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      uniform float uHeight;
      ` +
      FIELD +
      /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying float vSwell;
      void main() {
        vec2 g = position.xz;
        vec2 m = sign(g) * (exp(abs(g) * 5.0) - 1.0) / (exp(5.0) - 1.0) * 13000.0;
        vec2 p = m + uDrift * uTime;
        float far = length(m);
        vSwell = swell(p);
        float h = textureLod(uPuffs, p / ${TILE.toFixed(1)}, 2.0 + 4.0 * smoothstep(300.0, 4000.0, far)).r;
        vec3 w = vec3(m.x, ((h - 0.62) * 0.8 + (vSwell - 0.5) * 0.9) * uHeight * exp(-far / 9000.0), m.y);
        vWorld = w;
        vec4 mv = viewMatrix * vec4(w, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      FIELD +
      /* glsl */ `
      uniform float uHeight;
      uniform float uBead;
      uniform vec3 uCloud;
      uniform vec3 uCloudDeep;
      uniform vec3 uLow;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying float vSwell;
      void main() {
        vec3 V = cameraPosition - vWorld;
        float dist = max(length(V), 1.0);
        V /= dist;
        vec2 p = vWorld.xz + uDrift * uTime;
        vec3 big = texture2D(uPuffs, p / ${TILE.toFixed(1)}).rgb;
        // the same map again, smaller and turned, for the crinkles close by
        vec3 small = texture2D(uPuffs, TURN * (p + uDrift * uTime * 0.4) / 610.0).rgb;
        small.gb = small.gb * TURN;
        float near = 1.0 - smoothstep(700.0, 3600.0, dist);
        vec2 slope = big.gb * (0.8 / ${TILE.toFixed(1)}) + small.gb * (0.17 / 610.0) * near;
        vec3 N = normalize(vec3(-slope.x * uHeight, 1.0, -slope.y * uHeight));
        float h = big.r + (small.r - 0.62) * 0.22 * near + (vSwell - 0.5) * 0.5;
        float top = smoothstep(0.28, 1.0, h);
        vec3 col = mix(uCloudDeep, uCloud, top * (0.3 + 0.7 * N.y)) * 0.4;
        // the sunset that rings the horizon catches the crowns that stand up into it
        float away = smoothstep(1200.0, 11000.0, dist);
        float rim = pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 3.0);
        col += uLow * top * (0.05 * rim + away * (0.1 + 0.35 * rim));
        // corona light: a cool silver sheen on the slopes that face it, brightest in line with it
        float face = max(dot(N, uSunDir), 0.0);
        float line = pow(max(dot(-V, normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0), 26.0);
        float glance = pow(max(dot(N, normalize(V + uSunDir)), 0.0), 6.0);
        col += vec3(0.72, 0.82, 1.0) * (0.11 * face + (0.04 + 0.3 * line) * glance) * (0.15 + 0.85 * top);
        // the returning sun
        col += vec3(1.0, 0.86, 0.68) * uBead * (0.25 * face + 0.6 * line * glance) * (0.2 + 0.8 * top);
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vViewPos), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.dispose = () => puffs.dispose(); // called when the scene is thrown away
  return mesh;
}

// The people who climbed up for it: two or three watchers, a telescope on its tripod and a lit tent.
function paint(geometry, rgb) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set(rgb, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  return g;
}

function rod(a, b, r) {
  const d = new THREE.Vector3().subVectors(b, a);
  const g = new THREE.CylinderGeometry(r, r, d.length(), 5);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

function watcher(rng) {
  const coat = rng.pick([[0.09, 0.02, 0.02], [0.02, 0.05, 0.08], [0.08, 0.055, 0.015]]);
  const parts = [
    paint(new THREE.CapsuleGeometry(0.25, 0.55, 3, 8).scale(1, 1, 0.8).translate(0, 1.12, 0), coat),
    paint(new THREE.SphereGeometry(0.16, 8, 6).translate(0, 1.72, 0.04), [0.03, 0.025, 0.03]), // head tipped back
    paint(rod(new THREE.Vector3(-0.12, 0, 0), new THREE.Vector3(-0.1, 0.85, 0), 0.09), [0.012, 0.012, 0.018]),
    paint(rod(new THREE.Vector3(0.12, 0, 0), new THREE.Vector3(0.1, 0.85, 0), 0.09), [0.012, 0.012, 0.018]),
  ];
  if (rng.next() < 0.5) parts.push(paint(rod(new THREE.Vector3(0.24, 1.35, 0), new THREE.Vector3(0.52, 1.95, -0.25), 0.065), coat)); // pointing up
  else parts.push(paint(rod(new THREE.Vector3(0.27, 1.38, 0), new THREE.Vector3(0.33, 0.8, 0), 0.065), coat));
  parts.push(paint(rod(new THREE.Vector3(-0.27, 1.38, 0), new THREE.Vector3(-0.33, 0.8, 0), 0.065), coat));
  return mergeGeometries(parts);
}

function telescope(elev) {
  const top = new THREE.Vector3(0, 1.3, 0);
  const dir = new THREE.Vector3(0, Math.sin(elev), -Math.cos(elev));
  const metal = [0.05, 0.052, 0.06];
  const parts = [0, 1, 2].map((i) => {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    return paint(rod(new THREE.Vector3(Math.cos(a) * 0.55, 0, Math.sin(a) * 0.55), top, 0.035), metal);
  });
  parts.push(paint(rod(top.clone().addScaledVector(dir, -0.5), top.clone().addScaledVector(dir, 0.9), 0.12), [0.16, 0.16, 0.18]));
  return mergeGeometries(parts);
}

function tent() {
  // a small ridge tent, lit from inside: warm panels between dark seams
  const L = 1.5, W = 1.15, H = 1.45;
  const v = [[-W, 0, L], [W, 0, L], [0, H, L * 0.86], [-W, 0, -L], [W, 0, -L], [0, H, -L * 0.86]];
  const pos = [];
  const col = [];
  // each panel is a small grid, so the cloth can sag between the poles and the lamp's glow can pool
  const lampAt = [0.1, 0.42, 0.25];
  const panel = (a, b, c, d, out, shade, n = 10) => {
    const at = (i, j) => {
      const p = i / n, q = j / n;
      const sag = Math.sin(p * Math.PI) * Math.sin(q * Math.PI) * 0.09 * (1 + 0.5 * Math.sin(p * 9));
      return [0, 1, 2].map((k) => (a[k] * (1 - p) + b[k] * p) * (1 - q) + (d[k] * (1 - p) + c[k] * p) * q - out[k] * sag);
    };
    const tone = (x, i, j) => {
      const d2 = (x[0] - lampAt[0]) ** 2 + (x[1] - lampAt[1]) ** 2 + (x[2] - lampAt[2]) ** 2;
      const g = shade * (0.2 + 1.35 / (1 + d2 * 1.5)) * (0.94 + 0.12 * Math.sin((i * 1.7 + j) * 1.3));
      return [1.7 * g, 0.62 * g * (0.55 + 0.45 * g), 0.15 * g * g];
    };
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        for (const [p, q] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
          const x = at(p, q);
          pos.push(...x);
          col.push(...tone(x, p, q));
        }
      }
    }
  };
  panel(v[3], v[0], v[2], v[5], [-0.8, 0.6, 0], 0.9);
  panel(v[1], v[4], v[5], v[2], [0.8, 0.6, 0], 0.8);
  panel(v[0], v[1], v[2], v[2], [0, 0, 1], 1.15);
  panel(v[4], v[3], v[5], v[5], [0, 0, -1], 0.7);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  // poles and seams, dark against the glow
  const p = v.map((q) => new THREE.Vector3(...q));
  const seams = [[0, 2], [1, 2], [3, 5], [4, 5], [2, 5], [0, 1]].map(([a, b]) => paint(rod(p[a], p[b], 0.035), [0.16, 0.06, 0.02]));
  const mid = (a, b) => p[a].clone().lerp(p[b], 0.5);
  seams.push(paint(rod(mid(0, 3), mid(2, 5), 0.022), [0.3, 0.11, 0.03]), paint(rod(mid(1, 4), mid(2, 5), 0.022), [0.3, 0.11, 0.03]), paint(rod(p[2], mid(0, 1), 0.022), [0.25, 0.09, 0.03]));
  return mergeGeometries([g, ...seams]);
}

export default {
  id: 'totality',
  title: 'Totality',
  subtitle: 'The moon crossing the sun, high above a sea of clouds',
  swatch: PALETTES[0].swatch,
  seed: 3,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const side = rng.sign(); // which side the summit with the watchers is on
    const look = rng.range(-20, 20);
    const elev = rng.range(16.5, 19.5);
    const sunDir = sunDirection(look, elev);
    const ox = rng.range(0, 1000);
    const tall = smoothstep(1.2, 0.6, camera.aspect); // a phone held upright sees a much narrower slice

    atmo.set({
      zenith: P.zenith, horizon: [P.horizon, 0.92], ground: P.cloudDeep, skyCurve: 0.3,
      sunDir, sunColor: ['#dfe6ff', 0.12], glow: [0.25, 14, 0, 1], horizonGlow: 0,
      fog: { density: 0.00062, falloff: 0.0115, base: 0, tint: [new THREE.Color(P.cloud).multiplyScalar(0.5).lerp(new THREE.Color(P.horizon), 0.14), 0.9] },
      clouds: { cover: 0 }, stars: 0,
    });
    for (const o of scene.children) if (o.material?.name === 'Sky') o.visible = false;

    const X = new THREE.Vector3().crossVectors(sunDir, new THREE.Vector3(0, 1, 0)).normalize();
    const Y = new THREE.Vector3().crossVectors(X, sunDir).normalize();
    const eqAngle = rng.range(-40, 40) * DEG;
    const path = rng.range(-55, 55) * DEG; // the way the moon travels
    const venus = sunDirection(look - side * rng.range(9, 13), elev + rng.range(-7, -4));
    const u = {
      uX: { value: X },
      uY: { value: Y },
      uMoon: { value: new THREE.Vector2() },
      uAxis: { value: new THREE.Vector2(Math.cos(eqAngle), Math.sin(eqAngle)) },
      uBead: { value: 0 },
      uSeed: { value: rng.range(0, 90) },
      uMid: { value: new THREE.Color(P.mid) },
      uPix: { value: 0.001 },
      uVenus: { value: venus },
      uCloud: { value: new THREE.Color(P.cloud) },
      uCloudDeep: { value: new THREE.Color(P.cloudDeep) },
      uLow: { value: new THREE.Color(P.low) },
      uDrift: { value: new THREE.Vector2(rng.range(2.5, 4) * side, 1.2) },
    };
    scene.add(eclipseSky(atmo, u));
    scene.add(cloudSea(atmo, u, bakePuffs(renderer, Math.floor(rng.range(0, 60))), { height: 170 }));

    // Mountains standing out of the cloud like islands, parted under the sun.
    const snow = lin(P.snow);
    const glow = lin(P.low);
    const camY = 122;
    const peaks = (x, z) => {
      const d = Math.hypot(x, z);
      const az = Math.atan2(x, -z) - look * DEG;
      const open = 0.28 + 0.72 * smoothstep(0.1, 0.55, Math.abs(az + 0.1 * Math.sin(ox)));
      const mass = clamp(fbm2(noise, x / 1900 + ox, z / 1900, 3) * 0.75 + 0.5, 0, 1);
      const crest = ridged2(noise, x / 1700 + ox, z / 1700 + 8, 5);
      return -260 + smoothstep(900, 2300, d) * (Math.pow(mass, 1.2) * crest * 1500 + 90) * open;
    };
    const f = heading(look);
    const r = new THREE.Vector3(-f.z, 0, f.x); // to the right of the view
    const uTrail = { value: new THREE.Vector4() };
    // Snow is carved by the wind into long blades; rock stands clear only where it is too steep to
    // hold any. Both are worked out per pixel from the baked light, which is smooth.
    const winter = withSurface(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo, {
      key: 'totality-summit',
      uniforms: { uWind: { value: new THREE.Vector2(r.x * 0.8 + f.x * 0.6, r.z * 0.8 + f.z * 0.6) }, uRockTone: { value: new THREE.Color(...[0, 1, 2].map((i) => 0.05 * lin(P.cloud)[i] + 0.012 + 0.02 * glow[i])) }, uTrail },
      pars: 'uniform vec2 uWind;\nuniform vec3 uRockTone;\nuniform vec4 uTrail;',
      code: /* glsl */ `
      {
        vec3 base = max(diffuseColor.rgb, 0.0);
        vec3 q = vWPos * 0.8;
        float px = max(length(fwidth(q)), 1e-5);
        float near = 1.0 - smoothstep(0.1, 0.5, px);
        float fine = 1.0 - smoothstep(0.02, 0.12, px);
        float lum = dot(base, vec3(0.3, 0.5, 0.2));
        float n1 = dsFbm3(q * vec3(0.55, 0.9, 0.55));
        float n2 = dsNoise3(q * vec3(2.6, 3.8, 2.6));
        // where the baked light says "half snow", decide one way or the other
        float snowK = smoothstep(0.42, 0.6, 0.5 * lum / 0.05 + (n1 - 0.5) * 0.9 + (n2 - 0.5) * 0.35 * near);
        vec2 w = vec2(dot(q.xz, uWind), dot(q.xz, vec2(-uWind.y, uWind.x)));
        w += 0.6 * vec2(dsNoise(w * 0.35), dsNoise(w * 0.35 + 8.0));
        float e = 0.09;
        float b0 = dsNoise(vec2(w.x * 0.45, w.y * 1.9)) * 0.65 + dsNoise(vec2(w.x * 1.2, w.y * 5.0) + 4.0) * 0.35;
        float b1 = dsNoise(vec2(w.x * 0.45, (w.y + e) * 1.9)) * 0.65 + dsNoise(vec2(w.x * 1.2, (w.y + e) * 5.0) + 4.0) * 0.35;
        float blade = clamp((b1 - b0) / e * 0.24, -0.45, 0.55);
        vec3 snow = base * (0.88 + 0.24 * b0) * (1.0 + blade * near);
        snow *= mix(vec3(1.0), vec3(0.86, 0.94, 1.12), (1.0 - smoothstep(-0.35, 0.1, blade)) * near); // the lee sides go blue
        snow *= 1.0 + (dsNoise(q.xz * 9.0) - 0.5) * 0.14 * fine;
        float strata = dsNoise(vec2(q.y * 2.4 + n1 * 3.0, dot(q.xz, vec2(0.13, 0.09))));
        vec3 rockC = (uRockTone + base * 0.5) * (0.45 + 0.9 * strata) * (0.6 + 0.8 * n1);
        diffuseColor.rgb = mix(rockC, snow, snowK);
        // the way they came: two lines of boot prints from the tent to the telescope
        vec2 ab = uTrail.zw - uTrail.xy;
        float len = max(length(ab), 1e-3);
        ab /= len;
        vec2 ap = vWPos.xz - uTrail.xy;
        float s = dot(ap, ab);
        float o = dot(ap, vec2(-ab.y, ab.x)) + 0.5 * sin(s * 0.45);
        for (int i = 0; i < 2; i++) {
          float st = s / 0.62 + float(i) * 0.37;
          float odd = mod(floor(st), 2.0) * 2.0 - 1.0;
          vec2 fp = vec2((fract(st) - 0.5) * 0.62, o + float(i) * 0.95 - 0.4 - odd * 0.14);
          float print = 1.0 - smoothstep(0.7, 1.15, length(fp / vec2(0.19, 0.095)));
          diffuseColor.rgb *= 1.0 - 0.6 * print * step(1.2, s) * step(s, len + 1.0);
        }
        // and the glitter of new crystals
        vec2 gc = floor(vWPos.xz * 16.0);
        float gh = dsHash12(gc);
        vec3 gv = normalize(cameraPosition - vWPos);
        float glint = step(0.982, gh) * pow(0.5 + 0.5 * sin(gh * 900.0 + dot(gv.xz, vec2(140.0, 90.0)) + uTime * 0.6), 14.0);
        diffuseColor.rgb += vec3(0.8, 0.9, 1.1) * glint * snowK * 0.5 * (1.0 - smoothstep(0.02, 0.07, length(fwidth(vWPos.xz))));
      }`,
    });
    const range = buildTerrain({
      atmo,
      size: 9000,
      segments: 340,
      center: [Math.sin(look * DEG) * 3300, -Math.cos(look * DEG) * 3300],
      // averaged over a grid cell, or the sharp crests turn into saw teeth
      height: (x, z) => (peaks(x - 11, z - 6) + peaks(x + 6, z - 11) + peaks(x + 11, z + 6) + peaks(x - 6, z + 11)) / 4,
      albedo: (x, z, h, nx, ny) => {
        const s = smoothstep(0.56, 0.74, ny + noise.noise(x / 70, z / 70) * 0.08);
        return [0.05 + snow[0] * 0.75 * s, 0.05 + snow[1] * 0.75 * s, 0.065 + snow[2] * 0.75 * s];
      },
      sunDir,
      sun: lin('#cfdcff', 0.55),
      sky: lin(P.cloud, 0.6),
      ground: [glow[0] * 0.12, glow[1] * 0.1, glow[2] * 0.12],
      rim: [glow[0] * 0.2, glow[1] * 0.17, glow[2] * 0.16],
      aoStrength: 0.006,
    });
    addRockDetail(range.mesh.material, { scale: 0.1, strength: 0.7 });
    scene.add(range.mesh);

    // The near summit: a wind-carved snow ridge that climbs from the camera's feet to one side.
    const toLocal = (x, z) => [x * r.x + z * r.z, x * f.x + z * f.z]; // across, ahead
    const summit = (x, z) => {
      const [a, d] = toLocal(x, z);
      const s = a * side;
      // crest line: runs ahead and outwards, with a flat shoulder where people can stand
      const line = 13 - 9 * tall + d * 0.1 * (1 - tall) + noise.noise(d / 38 + ox, 2) * 5;
      const off = s - line;
      const top = 111 + 5.5 * smoothstep(10, 46, d) - 26 * smoothstep(64, 120, d) + noise.noise(d / 14, ox) * 0.8;
      const fall = off > 0 ? off * 0.55 + Math.max(0, off - 14) * 0.7 : -off * (0.76 + 0.12 * noise.noise(d / 40, 5));
      const rough = ridged2(noise, x / 34 + ox, z / 34, 3) * 7 * smoothstep(1.5, 16, Math.abs(off));
      return top - fall + rough - 0.25 * Math.max(0, -d);
    };
    const near = buildTerrain({
      atmo,
      size: 300,
      segments: 280,
      center: [f.x * 70 + r.x * side * 26, f.z * 70 + r.z * side * 26],
      height: (x, z) => (summit(x - 1.1, z - 0.6) + summit(x + 0.6, z - 1.1) + summit(x + 1.1, z + 0.6) + summit(x - 0.6, z + 1.1)) / 4,
      albedo: (x, z, h, nx, ny) => {
        const s = smoothstep(0.62, 0.8, ny + noise.noise(x / 5, z / 5) * 0.07);
        const v = 0.92 + 0.08 * noise.noise(x / 2.2, z / 9);
        return [0.045 + snow[0] * 0.8 * s * v, 0.045 + snow[1] * 0.8 * s * v, 0.06 + snow[2] * 0.8 * s * v];
      },
      sunDir,
      sun: lin('#cfdcff', 0.62),
      sky: lin(P.cloud, 0.55),
      ground: [glow[0] * 0.1, glow[1] * 0.08, glow[2] * 0.1],
      rim: [glow[0] * 0.2, glow[1] * 0.16, glow[2] * 0.15],
      aoStrength: 0.1,
    });
    near.mesh.material.dispose();
    near.mesh.material = winter;
    scene.add(near.mesh);

    // Find the crest at a given distance ahead and put things on it.
    const crest = (d) => {
      let best = null;
      for (let s = -4; s < 40; s += 0.4) {
        const x = f.x * d + r.x * s * side;
        const z = f.z * d + r.z * s * side;
        const h = near.heightAt(x, z);
        if (!best || h > best.y) best = new THREE.Vector3(x, h, z);
      }
      return best;
    };
    const solid = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo);
    const turn = Math.atan2(-f.x, -f.z);
    const place = (geometry, at, angle = 0) => {
      const m = new THREE.Mesh(geometry, solid);
      m.position.copy(at);
      m.rotation.y = turn + angle;
      scene.add(m);
      return m;
    };
    const d0 = rng.range(41, 46);
    place(telescope(elev * DEG), crest(d0));
    place(watcher(rng), crest(d0 - 1.3), 0.2);
    place(watcher(rng), crest(d0 + 3.2), -0.2);
    if (rng.next() < 0.6) place(watcher(rng), crest(d0 + 4.3), 0.1).scale.setScalar(0.72); // someone small
    const camp = crest(d0 - 10.5);
    camp.y -= 0.12;
    const scope = crest(d0);
    uTrail.value.set(camp.x, camp.z, scope.x, scope.z);
    place(tent(), camp, rng.range(0.5, 1.1));
    // its light on the snow around it
    const { position, color } = near.mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      const d2 = (position.getX(i) - camp.x) ** 2 + (position.getZ(i) - camp.z) ** 2;
      if (d2 > 200) continue;
      const k = 0.55 / (1 + d2 * 0.22) * smoothstep(200, 60, d2);
      color.setXYZ(i, color.getX(i) * (1 + k) + 0.5 * k, color.getY(i) * (1 + 0.4 * k) + 0.19 * k, color.getZ(i) + 0.045 * k);
    }

    // Birds heading home to roost in the sudden dusk.
    const away = f.clone().multiplyScalar(210).addScaledVector(r, -side * 40);
    scene.add(createBirds(atmo, { rng, count: 14, center: [away.x, away.z], radius: [40, 80], height: [camY - 14, camY + 14], span: [2.2, 3], speed: [8, 11], beat: 0.6 }));

    const zenith = atmo.uniforms.uZenith.value.clone();
    const horizon = atmo.uniforms.uHorizon.value.clone();
    const LAP = 84;
    addUpdater((t, cam, h) => {
      u.uPix.value = ((cam.fov * DEG) / Math.max(h, 1)) * 1.05;
      // starts just as the first diamond ring dies away
      const swing = 0.0405 * Math.cos((t / LAP) * Math.PI * 2 + 0.12);
      u.uMoon.value.set(Math.cos(path) * swing, Math.sin(path) * swing);
      const open = Math.max(Math.abs(swing) - (MOON - 1), 0) / (0.0405 - (MOON - 1));
      const bead = Math.pow(open, 0.8);
      u.uBead.value = bead;
      atmo.uniforms.uZenith.value.copy(zenith).multiplyScalar(1 + bead * 1.1);
      atmo.uniforms.uHorizon.value.copy(horizon).multiplyScalar(1 + bead * 0.18);
    });

    return {
      post: {
        exposure: 1.08,
        bloom: [0.13, 0.3, 2.2],
        vignette: 0.38,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const sway = Math.sin(t * 0.021) * 5;
        pos.set(r.x * sway, camY + Math.sin(t * 0.034) * 0.8, r.z * sway);
        const aim = heading(look + side * (4.5 - 2.2 * tall) + Math.sin(t * 0.017) * 2.2);
        target.set(pos.x + aim.x * 1000, pos.y + 92 - 20 * tall, pos.z + aim.z * 1000);
      },
    };
  },
};
