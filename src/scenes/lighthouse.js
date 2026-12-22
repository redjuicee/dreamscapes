import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { paint } from '../natureKit.js';
import { createOcean } from '../ocean.js';
import { createParticles } from '../particles.js';
import { buildTerrain } from '../terrain.js';
import { DEG, fbm2, heading, lerp, lin, mix3, smoothstep, sunDirection } from '../util.js';

// A lighthouse on a headland as the light goes: two long beams wheel through the sea mist, sweep
// over the swell and flash when they turn towards you.
const STEPS = [0.1, 0.17, 0.2, 0.2, 0.18, 0.15]; // share of the cliff's height in each bed of rock

const PALETTES = [
  {
    // last light
    zenith: '#0e2150', horizon: '#ff8a5c', ground: '#0a0f1c', sun: ['#ff9a5e', 1.0], sunEl: -1.6,
    horizonGlow: 0.8, skyCurve: 0.3, stars: 0.16,
    clouds: { cover: 0.42, lit: ['#ff8f78', 0.85], shade: '#2a2f5e', opacity: 0.85 },
    fog: { density: 0.0005, tint: ['#6a5a86', 0.3] },
    ambient: ['#7a86c0', 0.62], rim: ['#ff9468', 0.95], deep: '#041226', scatter: '#1c5a70',
    beam: ['#ffe6b0', 1.0], beamGain: 0.6, rain: false,
    exposure: 0.95, grade: { contrast: 1.12, saturation: 1.12, lift: '#070a24' },
  },
  {
    // clear night, moonless and starry
    zenith: '#040a22', horizon: '#2e4a78', ground: '#04070e', sun: ['#6a90d0', 0.3], sunEl: -9,
    horizonGlow: 0.4, skyCurve: 0.42, stars: 0.95, milkyWay: 0.8,
    clouds: { cover: 0.12, lit: ['#5a74a8', 0.4], shade: '#101a38', opacity: 0.6 },
    fog: { density: 0.00045, tint: ['#22345a', 0.4] },
    ambient: ['#5a7ac0', 0.6], rim: ['#7aa0e0', 0.35], deep: '#020a18', scatter: '#123a56',
    beam: ['#fff0c8', 1.0], beamGain: 0.62, rain: false,
    exposure: 1.1, grade: { contrast: 1.12, saturation: 1.1, lift: '#03081c' },
  },
  {
    // a wet grey-green evening, with rain on the wind
    zenith: '#1a2c40', horizon: '#8a9a94', ground: '#0c1216', sun: ['#d8d0a8', 0.5], sunEl: 2,
    horizonGlow: 0.5, skyCurve: 0.4, stars: 0,
    clouds: { cover: 0.72, lit: ['#93a29e', 0.6], shade: '#1e2c38', opacity: 0.92 },
    fog: { density: 0.0016, tint: ['#62747a', 0.5] },
    ambient: ['#8aa2ac', 0.55], rim: ['#c8d0b8', 0.3], deep: '#06161c', scatter: '#2a6a66',
    beam: ['#fff0c0', 1.0], beamGain: 0.8, rain: true,
    exposure: 0.95, grade: { contrast: 1.14, saturation: 1.05, lift: '#040d14' },
  },
];

// ---------------------------------------------------------------------------------------------
// The tower and the keeper's cottage, with evening light baked in. Colours above 1 are lit glass.

function stationGeometry(P, rng, toSun) {
  const sky = lin(P.ambient[0], P.ambient[1]);
  const rim = lin(P.rim[0], P.rim[1]);
  const lampLight = lin('#ffb868', 1);
  const lit = (alb, n, extra = 0) => {
    const up = n[1] * 0.5 + 0.5;
    const s = Math.max(0, n[0] * toSun.x + n[1] * 0.1 + n[2] * toSun.z);
    return [0, 1, 2].map((k) => alb[k] * (sky[k] * (0.3 + 0.7 * up) + rim[k] * s + lampLight[k] * extra));
  };
  const parts = [];
  const add = (g, fn, move) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    if (move) out.applyMatrix4(move);
    parts.push(paint(out, fn));
  };
  const at = (x, y, z, ry = 0) => new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);

  // tower: a gentle taper, white with two broad red bands
  const H = 27;
  const R0 = 3.7;
  const R1 = 2.35;
  const white = lin('#f2ece2');
  const red = lin('#b8322a');
  const rAt = (y) => lerp(R0, R1, Math.pow(y / H, 0.8));
  const rings = 36;
  const profile = Array.from({ length: rings + 1 }, (_, i) => new THREE.Vector2(rAt((i / rings) * H), (i / rings) * H));
  add(new THREE.LatheGeometry(profile, 28), (x, y, z, nx, ny, nz) => {
    const k = y / H;
    const band = (k > 0.26 && k < 0.47) || (k > 0.68 && k < 0.87);
    const grime = 0.9 + 0.1 * Math.sin(Math.atan2(z, x) * 9 + y * 0.6);
    // the lamp spills a little light down the top of the tower
    return lit((band ? red : white).map((c) => c * grime * (0.8 + 0.2 * smoothstep(0, 4, y))), [nx, ny, nz], 0.35 * smoothstep(H - 4, H, y));
  });
  const metal = lin('#2a2c34');
  // gallery, railing, lantern room, dome
  add(new THREE.CylinderGeometry(3.7, 3.0, 0.7, 24), (x, y, z, nx, ny, nz) => lit(metal, [nx, ny, nz], 0.5), at(0, H + 0.3, 0));
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    add(new THREE.BoxGeometry(0.1, 1.3, 0.1), (x, y, z, nx, ny, nz) => lit(metal, [nx, ny, nz], 0.6), at(Math.cos(a) * 3.5, H + 1.3, Math.sin(a) * 3.5, -a));
  }
  for (const y of [H + 1.35, H + 1.95]) add(new THREE.TorusGeometry(3.5, 0.06, 4, 32).rotateX(Math.PI / 2), (x, yy, z, nx, ny, nz) => lit(metal, [nx, ny, nz], 0.6), at(0, y, 0));
  add(new THREE.CylinderGeometry(1.75, 1.75, 3, 16, 1, true), (x, y) => lin(P.beam[0], 1.5 + 1.3 * Math.exp(-Math.pow((y - H - 2.2) * 1.2, 2))), at(0, H + 2.1, 0));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    add(new THREE.BoxGeometry(0.16, 3.1, 0.16), () => lit(metal, [0, 0, 0], 0.4), at(Math.cos(a) * 1.8, H + 2.1, Math.sin(a) * 1.8, -a));
  }
  add(new THREE.SphereGeometry(2.2, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), (x, y, z, nx, ny, nz) => lit(red.map((c) => c * 0.8), [nx, ny, nz]), at(0, H + 3.6, 0));
  add(new THREE.CylinderGeometry(0.07, 0.12, 2.4, 6), (x, y, z, nx, ny, nz) => lit(metal, [nx, ny, nz]), at(0, H + 6.6, 0));
  // little lit windows up the stair, on the side that faces the sea
  for (let i = 0; i < 4; i++) {
    const y = 4 + i * 5.6;
    const a = Math.PI / 2 + (i % 2 ? 0.45 : -0.35);
    const r = rAt(y);
    add(new THREE.BoxGeometry(0.75, 1.25, 0.2), () => lin('#ffb45e', 2.0), at(Math.cos(a) * r, y, Math.sin(a) * r, Math.PI / 2 - a));
  }

  // the cottage: long and low against the wind, with a slate roof and a chimney
  const cx = 14.5;
  const cz = 1.5;
  const wall = lin('#e6ddce');
  const slate = lin('#3c4454');
  add(new THREE.BoxGeometry(14, 4, 7), (x, y, z, nx, ny, nz) => lit(wall, [nx, ny, nz], 0.1), at(cx, 2, cz));
  {
    const s = new THREE.Shape([new THREE.Vector2(-4.1, 0), new THREE.Vector2(4.1, 0), new THREE.Vector2(0, 3.3)]);
    const roof = new THREE.ExtrudeGeometry(s, { depth: 15, bevelEnabled: false }).translate(0, 0, -7.5).rotateY(Math.PI / 2);
    add(roof, (x, y, z, nx, ny, nz) => lit(Math.abs(nx) > 0.9 ? wall : slate, [nx, ny, nz]), at(cx, 4, cz));
  }
  for (const x of [cx - 5.4, cx + 5.4]) add(new THREE.BoxGeometry(1.3, 2.6, 1.3), (px, y, z, nx, ny, nz) => lit(wall, [nx, ny, nz]), at(x, 7.4, cz));
  for (const x of [-4.6, -1.9, 1.9, 4.6]) add(new THREE.BoxGeometry(1.25, 1.4, 0.15), () => lin('#ffae58', 2.2), at(cx + x, 2.2, cz + 3.5));
  add(new THREE.BoxGeometry(1.2, 2.4, 0.2), (x, y, z, nx, ny, nz) => lit(red, [nx, ny, nz], 0.8), at(cx, 1.2, cz + 3.5));
  // a low wall round the yard
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    if (rng.next() < 0.08) continue;
    add(new THREE.BoxGeometry(3.5, rng.range(1.0, 1.3), 0.7), (x, y, z, nx, ny, nz) => lit(wall, [nx, ny, nz]), at(8 + Math.cos(a) * 19, 0.5, 1 + Math.sin(a) * 10.5, -Math.atan2(Math.cos(a) * 10.5, -Math.sin(a) * 19)));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return { geometry: g, lampY: H + 2.2 };
}

// ---------------------------------------------------------------------------------------------
// Per-pixel bedding, cracks and turf on top of the terrain's baked light.
function rockDetail(material) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRock;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRock = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vRock;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec3 g = cross(dFdx(vRock), dFdy(vRock));
          float steep = 1.0 - smoothstep(0.55, 0.85, abs(g.y) / max(length(g), 1e-6));
          float fade = 1.0 - smoothstep(0.5, 2.5, max(length(dFdx(vRock)), length(dFdy(vRock))));
          float warp = dsNoise3(vRock * 0.09) * 5.0;
          float beds = dsNoise(vec2(vRock.y * 1.15 + warp, dot(vRock.xz, vec2(0.02, 0.03))));
          float cracks = dsNoise3(vRock * vec3(0.55, 0.16, 0.55) + 9.0);
          float grain = dsNoise3(vRock * 1.7);
          float cliff = 0.5 + 0.75 * beds;
          cliff *= mix(0.42, 1.0, smoothstep(0.2, 0.42, cracks));
          cliff *= 0.75 + 0.5 * grain;
          float turf = 0.72 + 0.56 * dsNoise3(vRock * vec3(1.3, 0.4, 1.3));
          gl_FragColor.rgb *= mix(1.0, mix(turf, cliff * 1.25, steep), fade);
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-atmosphere-headland';
}

// ---------------------------------------------------------------------------------------------
// The beams: two long cones of lit mist, drawn as open additive shells that are brightest where you
// look through the most of them.

function beamMesh(atmo, P, length) {
  const g = new THREE.CylinderGeometry(1, 0.03, 1, 40, 24, true).translate(0, 0.5, 0).rotateZ(-Math.PI / 2); // along +x
  g.scale(length, length * 0.045, length * 0.045);
  const material = new THREE.ShaderMaterial({
    name: 'Beam',
    uniforms: { ...atmo.uniforms, uTint: { value: new THREE.Color(...lin(P.beam[0], P.beam[1])) }, uGain: { value: P.beamGain }, uLen: { value: length } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vAlong;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vAlong = position.x;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uGain;
      uniform float uLen;
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vAlong;
      void main() {
        vec3 V = normalize(cameraPosition - vWorld);
        float nl = max(length(vN), 1e-4);
        float face = min(abs(dot(vN / nl, V)), 1.0);
        float k = clamp(vAlong / uLen, 0.0, 1.0);
        // soft edges, bright near the lamp, melting away along the beam
        float a = face * face * (1.0 / (1.0 + k * 22.0) + 0.05) * (1.0 - smoothstep(0.55, 1.0, k));
        float mist = dsNoise3(vWorld * 0.02 + vec3(uTime * 0.25, -uTime * 0.05, uTime * 0.12)) * 0.65
                   + dsNoise3(vWorld * 0.07 + vec3(uTime * 0.5, 0.0, 0.0)) * 0.35;
        a *= 0.35 + 1.3 * mist;
        // the shell is above the sea only
        a *= smoothstep(-1.0, 4.0, vWorld.y);
        gl_FragColor = vec4(uTint * a * uGain, 1.0);
      }`,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

// The flash when a beam turns to face you: a round glare with a faint streak through it.
function flareSprite(P) {
  const material = new THREE.ShaderMaterial({
    name: 'Flare',
    uniforms: { uTint: { value: new THREE.Color(...lin(P.beam[0], 1)) }, uFlash: { value: 0 }, uSize: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float uSize;
      varying vec2 vQ;
      void main() {
        vQ = position.xy;
        vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mv.xy += position.xy * uSize;
        mv.z += 4.0;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTint;
      uniform float uFlash;
      varying vec2 vQ;
      void main() {
        float r = length(vQ);
        float core = exp(-r * r * 60.0) * 1.6;
        float halo = exp(-r * 5.0) * 0.35;
        float streak = exp(-abs(vQ.y) * 70.0) * exp(-abs(vQ.x) * 3.0) * 0.5;
        float edge = 1.0 - smoothstep(0.7, 1.0, r);
        gl_FragColor = vec4(uTint * ((core + halo) * (0.22 + 2.4 * uFlash) + streak * uFlash) * edge, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'lighthouse-point',
  title: 'Lighthouse Point',
  subtitle: 'Twin beams wheeling through the sea mist',
  swatch: ['#ffd98a', '#1c3a6a'],
  seed: 3,

  build({ scene, atmo, rng, noise, camera, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-8, 8);
    const side = rng.sign(); // which side of the view the headland stands on
    const fwd = heading(look);
    const right = heading(look + 90);
    const W = (u, v) => [right.x * u + fwd.x * v, right.z * u + fwd.z * v];
    const toLocal = (x, z) => [x * right.x + z * right.z, x * fwd.x + z * fwd.z];
    const ox = rng.range(0, 1000);
    const sunDir = sunDirection(look - side * rng.range(12, 20), P.sunEl);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: P.skyCurve,
      sunDir,
      sunColor: P.sun,
      glow: [0.45, 5, 0, 1],
      horizonGlow: P.horizonGlow,
      stars: P.stars,
      milkyWay: P.milkyWay ?? 0,
      milkyAxis: new THREE.Vector3(...[right.x * 0.7 + fwd.x * 0.2, 0.45, right.z * 0.7 + fwd.z * 0.2]),
      fog: { density: P.fog.density, falloff: 0.012, base: 0, tint: P.fog.tint, noise: [0.4, 0.005, 0.8, 0.4] },
      clouds: { ...P.clouds, scale: rng.range(1.1, 1.6), height: 0.14, wind: [0.004, 0.0015] },
    });

    // ---------------------------------------------------------------- the headland
    // Local plan: the point sits at (hu, hv); behind it the land widens and climbs to one side.
    const hu = side * rng.range(52, 62);
    const hv = rng.range(200, 222);
    const top = rng.range(30, 35);
    const stacks = [
      [hu - side * rng.range(62, 74), hv + rng.range(8, 26), rng.range(9, 11), rng.range(15, 21)],
      [hu - side * rng.range(88, 98), hv + rng.range(28, 44), rng.range(6, 8), rng.range(8, 12)],
      [hu + side * rng.range(4, 18), hv - rng.range(58, 66), rng.range(5, 7), rng.range(3.5, 5.5)],
    ];
    const height = (x, z) => {
      const [u, v] = toLocal(x, z);
      const du = (u - hu) * side; // positive towards the mainland
      const reach = Math.max(du, 0);
      const wob = fbm2(noise, u / 46 + ox, v / 46, 4) * 0.26 + fbm2(noise, u / 13 + ox, v / 13 + 7, 2) * 0.07;
      const width = 44 + reach * 0.42;
      const r = Math.hypot(Math.min(du, 0) / 46, (v - hv - reach * 0.22) / width) + wob;
      const foot = 1 - smoothstep(0.95, 1.55, r);
      const land = top + reach * 0.13 + fbm2(noise, u / 60 + ox, v / 60 + 3, 3) * 5 * smoothstep(20, 60, Math.hypot(du - 8, v - hv));
      // the cliff drops in broken steps, each with an edge of its own, so it reads as beds of rock
      let h = 0;
      for (let i = 0; i < 6; i++) {
        const e = 1.1 - i * 0.052 + fbm2(noise, u / 17 + i * 13.7, v / 17 + ox, 3) * 0.16;
        h += (1 - smoothstep(e - 0.05, e + 0.015, r)) * STEPS[i];
      }
      h *= land;
      // boulders and a wave-cut shelf at the bottom
      h += foot * 4.8 * (0.5 + 0.5 * noise.noise(u / 7 + ox, v / 7)) - 6 * (1 - foot) - 1;
      for (const [su, sv, sr, sh] of stacks) {
        const q = Math.hypot(u - su, (v - sv) * 1.1) / sr + fbm2(noise, u / 9 + su, v / 9, 3) * 0.3;
        h = Math.max(h, sh * (1 - smoothstep(0.55, 1.05, q)) * (0.8 + 0.3 * noise.noise(u / 5, v / 5)) - 7 * smoothstep(0.9, 1.4, q));
      }
      return h;
    };
    const rock = lin('#6b625c');
    const rockDark = lin('#3a3638');
    const grass = lin('#5a7048');
    const heath = lin('#7a6a58');
    const toSun = heading(look - side * 40); // the warm side of the sky, used for baked light
    const lightDir = new THREE.Vector3(toSun.x, 0.35, toSun.z).normalize();
    const [tx, tz] = W(hu + side * 130, hv + 60);
    const terrain = buildTerrain({
      atmo,
      size: 560,
      segments: 300,
      center: [tx, tz],
      height,
      albedo: (x, z, h, nx, ny) => {
        const n = noise.noise(x / 14 + ox, z / 14) * 0.5 + 0.5;
        const strata = 0.5 + 0.5 * Math.sin(h * 1.7 + noise.noise(x / 30, z / 30) * 5);
        let c = mix3(rockDark, rock, 0.55 + 0.45 * strata);
        const turf = mix3(grass, heath, smoothstep(0.35, 0.8, n));
        c = mix3(c, turf, smoothstep(0.72, 0.88, ny) * smoothstep(9, 15, h));
        // wet and dark up to the tide line
        return mix3(c.map((k) => k * 0.35), c, smoothstep(0.8, 4.5, h + n));
      },
      sunDir: lightDir,
      sun: lin(P.rim[0], P.rim[1] * 1.5),
      sky: lin(P.ambient[0], P.ambient[1] * 1.15),
      ground: lin(P.ambient[0], P.ambient[1] * 0.25),
      shadowSoftness: 5,
      aoStrength: 0.05,
      aoRadius: 3,
    });
    rockDetail(terrain.mesh.material);
    scene.add(terrain.mesh);

    // ---------------------------------------------------------------- the lighthouse
    const station = stationGeometry(P, rng, new THREE.Vector3(toSun.x, 0, toSun.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), (side > 0 ? 0 : Math.PI) + look * DEG));
    const [lx, lz] = W(hu, hv);
    const baseY = terrain.heightAt(lx, lz) - 0.4;
    const tower = new THREE.Mesh(station.geometry, withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo));
    tower.position.set(lx, baseY, lz);
    tower.rotation.y = -look * DEG;
    if (side < 0) {
      // keep the cottage on the landward side and its windows towards the sea
      tower.geometry.scale(-1, 1, 1);
      tower.material.side = THREE.DoubleSide;
    }
    scene.add(tower);
    const lampY = baseY + station.lampY;

    const LEN = 620;
    const beams = [beamMesh(atmo, P, LEN), beamMesh(atmo, P, LEN)];
    for (const b of beams) {
      b.position.set(lx, lampY, lz);
      scene.add(b);
    }
    const flare = flareSprite(P);
    flare.position.set(lx, lampY, lz);
    flare.material.uniforms.uSize.value = 34;
    scene.add(flare);

    // ---------------------------------------------------------------- the sea
    const wind = (look + side * rng.range(20, 50)) * DEG - Math.PI / 2;
    const ocean = createOcean(atmo, {
      deep: P.deep,
      scatter: P.scatter,
      windAngle: wind,
      waves: [
        [wind, 0.095, 58],
        [wind + 0.5, 0.085, 34],
        [wind - 0.6, 0.085, 21],
        [wind + 1.0, 0.08, 13],
        [wind - 1.2, 0.07, 8],
      ],
      specPower: 500,
      specStrength: 0.12,
      reflectivity: 0.85,
      facetLift: 0.12,
      detail: 1.1,
    });
    // Extend the sea: surf where it meets the rock (from a small height map), whitecaps, and the
    // beams' light sliding over the waves.
    const N = 192;
    const [mapU, mapV, mapS] = [hu - side * 10, hv, 330];
    const data = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const [x, z] = W(mapU + (i / (N - 1) - 0.5) * mapS, mapV + (j / (N - 1) - 0.5) * mapS);
        data[j * N + i] = Math.round(255 * Math.min(1, Math.max(0, (height(x, z) + 8) / 16)));
      }
    }
    const shoreMap = new THREE.DataTexture(data, N, N, THREE.RedFormat);
    shoreMap.minFilter = shoreMap.magFilter = THREE.LinearFilter;
    shoreMap.needsUpdate = true;
    const beamDir = new THREE.Vector2(1, 0);
    const sea = ocean.mesh.material;
    Object.assign(sea.uniforms, {
      uShore: { value: shoreMap },
      uMap: { value: new THREE.Vector3(mapU, mapV, mapS) },
      uRight: { value: new THREE.Vector4(right.x, right.z, fwd.x, fwd.z) },
      uLamp: { value: new THREE.Vector3(lx, lampY, lz) },
      uBeamDir: { value: beamDir },
      uBeamTint: { value: new THREE.Color(...lin(P.beam[0], P.beam[1])) },
      uFoam: { value: new THREE.Color(...lin(P.ambient[0], P.ambient[1]).map((k, i) => k * 1.5 + lin(P.rim[0], P.rim[1])[i] * 0.35)) },
    });
    sea.fragmentShader = sea.fragmentShader
      .replace(
        'void main() {',
        /* glsl */ `uniform sampler2D uShore;
      uniform vec3 uMap;
      uniform vec4 uRight;
      uniform vec3 uLamp;
      uniform vec2 uBeamDir;
      uniform vec3 uBeamTint;
      uniform vec3 uFoam;
      void main() {`,
      )
      .replace(
        'col = atmoFog(col, vViewPos);',
        /* glsl */ `
        // surf: lace that surges in and out over the shallows round the rocks
        vec2 lp = vec2(dot(vWorld.xz, uRight.xy), dot(vWorld.xz, uRight.zw));
        vec2 muv = (lp - uMap.xy) / uMap.z + 0.5;
        float inside = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
        float bed = texture2D(uShore, clamp(muv, 0.0, 1.0)).r * 16.0 - 8.0;
        float surge = sin(uTime * 0.55 + dsNoise(vWorld.xz * 0.05) * 6.0);
        float zone = smoothstep(-6.7 + surge * 0.8, -2.2, bed) * inside;
        float lace = dsNoise(vWorld.xz * 0.35 + vec2(uTime * 0.12, -uTime * 0.09)) * 0.6 + dsNoise(vWorld.xz * 1.1 - uTime * 0.2) * 0.4;
        float foam = smoothstep(0.72 - zone * 0.62, 0.95 - zone * 0.5, lace) * smoothstep(0.02, 0.3, zone);
        // a scatter of whitecaps on the steepest swells
        foam = max(foam, smoothstep(0.55, 0.9, vCrest) * smoothstep(0.62, 0.8, lace) * 0.5 * exp(-dist / 260.0));
        col = mix(col, uFoam, clamp(foam, 0.0, 1.0) * 0.85);
        // the beams touch the sea far out and glint on the waves closer in
        vec2 fromLamp = vWorld.xz - uLamp.xz;
        float ld = max(length(fromLamp), 1.0);
        float along = abs(dot(fromLamp / ld, uBeamDir));
        float spot = exp(-(1.0 - along) * 420.0) * smoothstep(25.0, 140.0, ld) * exp(-ld / 420.0);
        float glint = 0.05 + 0.9 * pow(clamp(1.0 - N.y + 0.25 * lace, 0.0, 1.0), 1.5) + foam * 0.7;
        col += uBeamTint * spot * glint * 0.7;
        col = atmoFog(col, vViewPos);`,
      );
    scene.add(ocean.mesh);

    const period = rng.range(15, 18); // seconds for a full turn: slow enough to stay restful
    const turn = rng.sign();
    // start the lamp so that the beams first stretch across the view
    const phase0 = look * DEG + rng.range(-0.2, 0.25);
    addUpdater((t, cam) => {
      const a = phase0 + (turn * t * Math.PI * 2) / period;
      beams[0].rotation.y = -a;
      beams[1].rotation.y = -a + Math.PI;
      beamDir.set(Math.cos(a), Math.sin(a));
      const dx = cam.position.x - lx;
      const dz = cam.position.z - lz;
      const d = Math.max(Math.hypot(dx, dz), 1);
      const facing = Math.abs((dx / d) * beamDir.x + (dz / d) * beamDir.y);
      flare.material.uniforms.uFlash.value = Math.exp(-(1 - facing) * 260) * 0.8 + Math.exp(-(1 - facing) * 14) * 0.2;
    });

    scene.add(createBirds(atmo, { rng, count: 11, center: W(hu - side * 40, hv - 20), radius: [22, 60], height: [24, 62], span: [2.2, 3.0], speed: [5, 8], color: lin(P.ambient[0], 0.05), beat: 0.35 }));

    if (P.rain) {
      const rain = createParticles({ rng, count: 1100, box: [46, 26, 46], color: ['#c4d2d4', 0.4], size: 0.045, velocity: [right.x * -side * 3, -11, right.z * -side * 3], sway: 0.1, opacity: 0.7 });
      scene.add(rain.object);
      addUpdater(rain.update);
    }

    return {
      post: { exposure: P.exposure, bloom: [0.4, 0.55, 0.9], vignette: 0.4, grade: P.grade },
      cameraAt(t, pos, target) {
        const [x, z] = W(Math.sin(t * 0.012) * 9, Math.sin(t * 0.008) * 12);
        pos.set(x, 8.5 + Math.sin(t * 0.33) * 0.35, z);
        // wide screens put the lighthouse to one side; tall ones turn towards it
        const toward = Math.atan2(hu, hv) / DEG;
        const turnTo = toward * lerp(0.94, 0.3, smoothstep(0.6, 1.5, camera.aspect));
        const aim = heading(look + turnTo + Math.sin(t * 0.011) * 3);
        target.set(pos.x + aim.x * 200, pos.y + 30, pos.z + aim.z * 200);
      },
    };
  },
};
