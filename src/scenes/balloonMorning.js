import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { buildTerrain } from '../terrain.js';
import { bakeLight, limb, paint, puff, scatterInstances } from '../natureKit.js';
import { DEG, clamp, fbm2, heading, lerp, lin, mix3, ridged2, smoothstep, sunDirection } from '../util.js';

// Dozens of hot-air balloons lifting off at sunrise over a valley of rock chimneys, seen from the
// basket of another one.
const PALETTES = [
  { zenith: '#2f62b8', horizon: '#ff9c5e', ground: '#4a3a38', sun: '#ffb068', sky: '#8fa8dc', haze: '#ffb888', rock: ['#d8b48e', '#c98a68', '#eadbc4'], cloud: '#ffe0c0' },
  { zenith: '#4a58b8', horizon: '#ff8478', ground: '#46343e', sun: '#ff9a74', sky: '#a09cd8', haze: '#ffa8a0', rock: ['#d8a894', '#b87a72', '#ecd4cc'], cloud: '#ffd0cc' },
  { zenith: '#2470cc', horizon: '#ffc07c', ground: '#4c4238', sun: '#ffcc88', sky: '#8cb4e4', haze: '#ffd8ac', rock: ['#dcc09a', '#c89c70', '#f0e6d2'], cloud: '#fff0dc' },
];

const FABRICS = [
  ['#e02a2a', '#ffd23c', '#1f4fc0'],
  ['#ff7a1c', '#fff2d8', '#c01f3c'],
  ['#1f8fd8', '#ffffff', '#0f3f98'],
  ['#8a2fc0', '#ff6fb0', '#ffd860'],
  ['#12a48c', '#fff0b8', '#ff6a3c'],
  ['#f4c21c', '#e0401c', '#fff6dc'],
  ['#e83c84', '#ffe0ec', '#6a2fb0'],
  ['#2f9c3c', '#fff07a', '#e0402a'],
  ['#c01c28', '#fff4e4', '#20243c'],
  ['#203c9c', '#ffb41c', '#e03c3c'],
  ['#ff9c2c', '#7a2f90', '#ffe49c'],
  ['#28b8d8', '#ffef6a', '#f0508c'],
];

// ---------------------------------------------------------------------------------------------
// The envelope: one unit is its widest radius; the mouth sits at y = 0 and the crown at 2.3.

const CROWN = 2.3;
function envelopeRadius(y) {
  if (y >= 1) return Math.sqrt(Math.max(0, 1 - (y - 1.3) ** 2));
  // a smooth curve from the mouth up into the round top
  const a = 0.17;
  const b = Math.sqrt(1 - 0.09);
  const m0 = 1.05;
  const m1 = 0.3145;
  const y2 = y * y;
  const y3 = y2 * y;
  return (2 * y3 - 3 * y2 + 1) * a + (y3 - 2 * y2 + y) * m0 + (3 * y2 - 2 * y3) * b + (y3 - y2) * m1;
}

function envelopeGeometry() {
  const pts = [];
  // skirt below the mouth
  pts.push(new THREE.Vector2(0.2, -0.14));
  for (let i = 0; i <= 14; i++) pts.push(new THREE.Vector2(envelopeRadius(i / 14), i / 14));
  // even steps in angle over the round crown
  const a0 = Math.asin(-0.3);
  for (let i = 1; i <= 20; i++) {
    const a = lerp(a0, Math.PI / 2, i / 20);
    pts.push(new THREE.Vector2(Math.max(Math.cos(a), 1e-4), 1.3 + Math.sin(a)));
  }
  const g = new THREE.LatheGeometry(pts, 56);
  g.deleteAttribute('uv');
  return g;
}

function basketGeometry(light) {
  const parts = [];
  const add = (g, colour) => {
    const p = g.index ? g.toNonIndexed() : g;
    p.deleteAttribute('uv');
    parts.push(paint(p, typeof colour === 'function' ? colour : () => colour));
  };
  const y0 = -0.78;
  const w = 0.13;
  const d = 0.09;
  const h = 0.15;
  const wicker = lin('#8a5a30');
  const body = new THREE.BoxGeometry(w * 2, h, d * 2, 10, 6, 8);
  body.translate(0, y0 + h / 2, 0);
  add(body, (x, y, z) => {
    const weave = 0.75 + 0.25 * Math.sin(y * 260) * Math.sin((x + z) * 200);
    return wicker.map((c) => c * weave);
  });
  const rim = new THREE.BoxGeometry(w * 2.12, 0.022, d * 2.16);
  rim.translate(0, y0 + h, 0);
  add(rim, lin('#3a2418'));
  // passengers leaning on the edge
  const coats = ['#c03a3a', '#2f5aa8', '#e8b83c', '#3c7a5a', '#e8e0d4'];
  for (let i = 0; i < 5; i++) {
    const x = lerp(-w * 0.75, w * 0.75, i / 4);
    const z = i % 2 ? d * 0.5 : -d * 0.45;
    const torso = new THREE.CapsuleGeometry(0.02, 0.05, 3, 6);
    torso.translate(x, y0 + h + 0.015, z);
    add(torso, lin(coats[i]));
    const head = new THREE.SphereGeometry(0.0155, 6, 5);
    head.translate(x, y0 + h + 0.078, z);
    add(head, lin(i % 2 ? '#4a3020' : '#d8a888'));
  }
  const burner = new THREE.CylinderGeometry(0.03, 0.022, 0.05, 6);
  burner.translate(0, -0.42, 0);
  add(burner, lin('#6a6e78'));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const foot = new THREE.Vector3(sx * w, y0 + h, sz * d);
      const frame = new THREE.Vector3(sx * 0.05, -0.42, sz * 0.05);
      add(limb(foot, frame, 0.005, 0.005, 4), lin('#7a6a58'));
      for (const k of [0.16, 0.42]) {
        const a = Math.atan2(sz, sx) + (k - 0.29) * 2.2;
        add(limb(frame, new THREE.Vector3(Math.cos(a) * 0.19, -0.13, Math.sin(a) * 0.19), 0.0022, 0.0022, 3), lin('#5a5048'));
      }
    }
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.1 });
}

function envelopeMaterial(atmo, P, light) {
  const c = (v) => new THREE.Color(...v);
  return new THREE.ShaderMaterial({
    name: 'Balloon',
    uniforms: {
      ...atmo.uniforms,
      uKey: { value: c(light.sun) },
      uSkyFill: { value: c(light.sky) },
      uGroundFill: { value: c(light.ground) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 iA;
      attribute vec3 iB;
      attribute vec3 iC;
      attribute vec4 iInfo;   // pattern, gores, seed, burner
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vC;
      varying vec4 vInfo;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vT;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vA = iA; vB = iB; vC = iC; vInfo = iInfo;
        vLocal = position;
        float a = atan(position.z, position.x);
        // each gore bellies out between its load tapes
        float g = abs(sin(a * iInfo.y * 0.5));
        float body = smoothstep(0.1, 0.9, position.y) * (1.0 - smoothstep(1.9, 2.3, position.y));
        vec3 p = position;
        p.xz *= 1.0 + 0.018 * (g - 0.6) * body;
        mat4 m = modelMatrix * instanceMatrix;
        vec4 w = m * vec4(p, 1.0);
        vWorld = w.xyz;
        vN = normalize(mat3(m) * normal);
        vT = normalize(mat3(m) * vec3(-sin(a), 0.0, cos(a)));
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uKey;
      uniform vec3 uSkyFill;
      uniform vec3 uGroundFill;
      varying vec3 vA;
      varying vec3 vB;
      varying vec3 vC;
      varying vec4 vInfo;
      varying vec3 vLocal;
      varying vec3 vN;
      varying vec3 vT;
      varying vec3 vWorld;
      varying vec3 vViewPos;

      vec3 pick(float i) { return i < 0.5 ? vA : i < 1.5 ? vB : vC; }
      vec3 rainbow(float t) { return pow(0.5 + 0.48 * cos(6.2832 * (t + vec3(0.02, 0.35, 0.68))), vec3(1.6)); }

      void main() {
        float gores = vInfo.y;
        float seed = vInfo.z;
        float a = atan(vLocal.z, vLocal.x + 1e-6) / 6.28318 + 0.5;
        float gx = a * gores;
        float gore = floor(gx);
        float g = fract(gx) * 2.0 - 1.0;
        float h = clamp(vLocal.y / ${CROWN.toFixed(1)}, 0.0, 1.0);
        // arc length from mouth to crown, so rows of panels keep an even height
        float s = vLocal.y < 1.0 ? vLocal.y * 0.4 : 0.4 + 0.6 * (asin(clamp(vLocal.y - 1.3, -1.0, 1.0)) + 0.305) / 1.876;

        vec3 cloth;
        float kind = vInfo.x;
        if (kind < 0.5) {               // upright stripes
          cloth = pick(mod(gore, seed > 0.5 ? 2.0 : 3.0));
        } else if (kind < 1.5) {        // panels stepping round in a spiral
          float row = floor(s * 18.0);
          float k = mod(gore + row, 6.0);
          cloth = k < 2.0 ? vA : k < 3.0 ? vB : k < 5.0 ? vC : vB;
        } else if (kind < 2.5) {        // zigzag bands
          float zig = abs(fract(gx * 0.25) * 2.0 - 1.0);
          float k = floor(s * 9.0 + zig * 1.6);
          cloth = pick(mod(k, 3.0));
        } else if (kind < 3.5) {        // plain, with one wide belt of diamonds
          float zig = abs(fract(gx * 0.25) * 2.0 - 1.0);
          float d = abs(s - 0.52) * 7.0;
          cloth = d < 1.15 ? (d + zig * 0.95 < 0.95 ? vB : vC) : vA;
          if (s > 0.9) cloth = vB;
        } else if (kind < 4.5) {        // the full rainbow
          cloth = rainbow(gore / gores * (seed > 0.5 ? 1.0 : 2.0) + (seed > 0.3 ? floor(s * 14.0) / 22.0 : 0.0));
        } else {                        // crown and skirt in contrast, sunburst between
          float ray = step(0.5, fract(gore * 0.5 + 0.25));
          float burst = smoothstep(0.0, 1.0, s) * 1.6 - ray * 0.55;
          cloth = burst < 0.45 ? vB : burst < 0.95 ? vA : vC;
        }
        if (vLocal.y < 0.0) cloth = mix(vC, vA, 0.3) * 0.8;

        // load tapes between gores, thread seams across them
        float aw = fwidth(gx) * 2.0;
        float tape = 1.0 - smoothstep(0.03, 0.03 + max(aw, 0.02), 1.0 - abs(g));
        float rows = s * 18.0;
        float rw = fwidth(rows);
        float seam = 1.0 - smoothstep(0.0, max(rw, 0.03), abs(fract(rows + 0.5) - 0.5));
        float detail = 1.0 - smoothstep(0.25, 0.8, max(aw * 0.5, rw));

        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = normalize(vN + vT * g * 0.32 * detail * smoothstep(0.05, 0.4, h) * (1.0 - smoothstep(0.8, 1.0, h)));
        bool inside = !gl_FrontFacing;
        if (inside) N = -N;
        float ndl = dot(N, uSunDir);
        float direct = smoothstep(-0.08, 1.0, ndl);
        // thin nylon: light that enters the far side leaves through this one, richer in colour
        float through = 0.3 * (1.0 - smoothstep(-0.9, 0.35, ndl)) + 0.1;
        vec3 deep = cloth * cloth * 1.25;
        float up = N.y * 0.5 + 0.5;
        vec3 fill = mix(uGroundFill, uSkyFill, up);
        vec3 col = cloth * (uKey * direct + fill) + deep * uKey * through;
        col *= 1.0 - (0.28 * tape + 0.12 * seam) * detail;
        // a thin rim where the low sun grazes the silhouette
        float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.5);
        col += uSunColor * rim * (0.1 + 0.8 * pow(max(dot(-V, uSunDir), 0.0), 4.0));
        // the burner lights the envelope from within
        float fire = vInfo.w * exp(-h * 2.6);
        col += (cloth * 0.8 + 0.1) * vec3(3.2, 1.5, 0.5) * fire * (inside ? 1.6 : 0.8);
        gl_FragColor = vec4(atmoFog(col, vViewPos), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------
// Rock chimneys: soft tapering cones of pale tuff, most of them wearing a cap of harder dark stone.

function chimneyGeometry(rng, noise, P, light) {
  const parts = [];
  const spires = rng.pick([1, 1, 2, 3]);
  const oz = rng.range(0, 100);
  for (let k = 0; k < spires; k++) {
    const hh = k === 0 ? 1 : rng.range(0.55, 0.85);
    const r0 = rng.range(0.27, 0.36) * (0.5 + 0.5 * hh);
    const cap = rng.next() < 0.22;
    const neck = rng.range(0.88, 0.92);
    const lip = rng.range(1.6, 2.1);
    const stem = r0 * rng.range(0.24, 0.32);
    const tall = 24;
    const prof = [];
    for (let i = 0; i <= tall; i++) {
      const t = i / tall;
      // a broad foot drawn up to a sharp point, or cut short under a slab of dark stone
      let r = r0 * Math.pow(1 - t, 1.12);
      if (cap && t >= neck) {
        const q = (t - neck) / (1 - neck);
        r = stem * lip * (q < 0.6 ? 1 - 0.1 * q : 0.94 * Math.sqrt(Math.max(0, 1 - ((q - 0.6) / 0.4) ** 2)));
      } else if (cap) r = lerp(r0, stem, Math.pow(t / neck, 0.62));
      prof.push(new THREE.Vector2(Math.max(r, 0.001), t * hh));
    }
    const g = new THREE.LatheGeometry(prof, 16);
    const pos = g.attributes.position;
    const a0 = rng.range(0, Math.PI * 2);
    const off = k === 0 ? 0 : rng.range(0.24, 0.4);
    const lean = rng.range(-0.12, 0.12);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const a = Math.atan2(z, x);
      const lump = noise.noise(Math.cos(a) * 1.3 + oz + k * 9, Math.sin(a) * 1.3 + y * 2) * 0.2 - Math.abs(noise.noise(Math.cos(a) * 2.6 + oz, Math.sin(a) * 2.6 + k * 5)) * 0.5 + 0.12;
      const f = r * (1 + lump);
      pos.setXYZ(i, Math.cos(a) * f + Math.cos(a0) * off + lean * y, y, Math.sin(a) * f + Math.sin(a0) * off);
    }
    g.computeVertexNormals();
    // weld the seam's normals
    const nor = g.attributes.normal;
    const row = tall + 1;
    for (let i = 0; i < row; i++) {
      const j = 16 * row + i;
      const n = new THREE.Vector3(nor.getX(i) + nor.getX(j), nor.getY(i) + nor.getY(j), nor.getZ(i) + nor.getZ(j)).normalize();
      nor.setXYZ(i, n.x, n.y, n.z);
      nor.setXYZ(j, n.x, n.y, n.z);
    }
    g.deleteAttribute('uv');
    const [base, rose, pale] = P.rock.map((c) => lin(c));
    const dark = lin('#7c675a');
    paint(g, (x, y) => {
      const t = y / hh;
      const band = 0.5 + 0.5 * Math.sin(y * 34 + noise.noise(x * 3 + oz, y * 5) * 2.2);
      let c = mix3(mix3(rose, base, smoothstep(0.02, 0.4, t)), pale, band * 0.55 * smoothstep(0.1, 0.5, t));
      if (cap) c = mix3(c, dark, smoothstep(neck - 0.01, neck + 0.05, t));
      const ao = 0.62 + 0.38 * smoothstep(0, 0.22, t);
      return c.map((v) => v * ao);
    });
    parts.push(g);
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return bakeLight(g, light, { translucency: 0.08 });
}

// Close-up character for the badlands, drawn per pixel over the baked light: thin beds of stone that
// follow the height, rain-cut runnels down the walls, and scattered scrub and stones on the flats.
function addRockDetail(material) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\n#ifdef USE_INSTANCING\n#define aSteep 1.0\n#else\nattribute float aSteep;\n#endif\nvarying float vSteep;\nvarying vec3 vRock;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vSteep = aSteep;
        vec4 rockPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          rockPos = instanceMatrix * rockPos;
        #endif
        vRock = (modelMatrix * rockPos).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vRock;\nvarying float vSteep;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          float dist = length(vAtmoView);
          float k = 1.0 - smoothstep(500.0, 2200.0, dist);
          if (k > 0.0) {
            vec2 p = vRock.xz;
            float y = vRock.y + dsNoise(p * 0.012) * 10.0 + dsNoise(p * 0.06) * 1.5;
            float beds = dsNoise(vec2(y * 0.32, 2.0)) * 0.6 + dsNoise(vec2(y * 1.1, 7.0)) * 0.4;
            // noise over the ground plan alone runs straight down a wall, like rain does
            float runnel = dsNoise(p * 0.075) * 0.5 + dsNoise(p * 0.2 + 5.0) * 0.32 + dsNoise(p * 0.55) * 0.18;
            float wall = mix(0.8, 1.2, beds) * mix(0.6, 1.38, smoothstep(0.25, 0.75, runnel));
            // close by, the harder beds stand out as thin ledges, each with a line of shadow under it
            float fine = 1.0 - smoothstep(180.0, 700.0, dist);
            float ly = y * 0.2 + dsNoise(p * 0.03 + 3.0) * 1.2;
            float led = fract(ly);
            float hard = step(0.35, dsHash12(vec2(floor(ly), 4.0)));
            wall *= 1.0 + fine * hard * (0.22 * smoothstep(0.55, 0.9, led) * (1.0 - smoothstep(0.9, 0.96, led)) - 0.34 * smoothstep(0.0, 0.04, led) * (1.0 - smoothstep(0.04, 0.3, led)));
            float crack = abs(dsNoise(p * 0.11 + 20.0) - 0.5);
            wall *= 1.0 - fine * 0.45 * (1.0 - smoothstep(0.0, 0.035, crack)) * smoothstep(0.35, 0.6, dsNoise(vec2(y * 0.05, 9.0) + p * 0.01));
            float grit = dsNoise(p * 0.45) * 0.5 + dsNoise(p * 1.3) * 0.5;
            float tufts = smoothstep(0.62, 0.74, dsNoise(p * 0.33 + 11.0)) * smoothstep(0.35, 0.6, dsNoise(p * 0.035));
            vec3 flatCol = mix(vec3(mix(0.82, 1.16, grit)), vec3(0.5, 0.56, 0.36), tufts * 0.4);
            gl_FragColor.rgb *= mix(vec3(1.0), mix(flatCol, vec3(wall), vSteep), k);
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dreamscapes-badlands';
  return material;
}

// Morning mist lying in the valleys: a few soft sheets one above another. Each corner of a sheet
// knows how far above the ground it hangs, so the mist thins away where it meets rock.
function valleyMist(atmo, P, terrain, fwd, right, levels) {
  const N = 110;
  const near = 60;
  const far = 2500;
  const position = [];
  const depth = [];
  const index = [];
  levels.forEach((y, l) => {
    const base = l * (N + 1) * (N + 1);
    for (let i = 0; i <= N; i++) {
      const d = near + (far - near) * Math.pow(i / N, 1.7);
      for (let j = 0; j <= N; j++) {
        const u = (j / N) * 2 - 1;
        const w = u * (d * 1.15 + 60);
        const x = fwd.x * d + right.x * w;
        const z = fwd.z * d + right.z * w;
        position.push(x, y, z);
        depth.push(y - terrain.heightAt(x, z), 1 - smoothstep(0.86, 1, Math.max(i / N, Math.abs(u))), l);
        if (i < N && j < N) {
          const a = base + i * (N + 1) + j;
          index.push(a, a + 1, a + N + 1, a + 1, a + N + 2, a + N + 1);
        }
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 3));
  g.setIndex(index);
  const material = new THREE.ShaderMaterial({
    name: 'ValleyMist',
    uniforms: {
      ...atmo.uniforms,
      uMist: { value: new THREE.Color(...mix3(lin(P.cloud), lin(P.haze), 0.35)) },
      uShadeC: { value: new THREE.Color(...mix3(lin(P.sky), lin(P.haze), 0.4)) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aDepth;
      varying vec3 vDepth;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        vDepth = aDepth;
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
      uniform vec3 uMist;
      uniform vec3 uShadeC;
      varying vec3 vDepth;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      void main() {
        float deep = vDepth.x;
        if (deep < 0.0) discard;
        vec2 p = vWorld.xz + vDepth.z * vec2(170.0, 60.0);
        p += vec2(uTime * 1.5, uTime * 0.6);
        float big = dsNoise(p * 0.0042);
        float curl = dsNoise(p * 0.013 + big * 2.0) * 0.6 + dsNoise(p * 0.034 - uTime * 0.02) * 0.4;
        float body = smoothstep(0.36, 0.74, big * 0.55 + curl * 0.45);
        // thick over the deepest ground, feathered up the walls
        float a = body * smoothstep(0.0, 16.0 + 24.0 * curl, deep + 10.0 * (curl - 0.5) * smoothstep(0.0, 6.0, deep)) * smoothstep(0.0, 6.0, deep) * vDepth.y;
        a *= smoothstep(120.0, 380.0, length(vViewPos)) * 0.55;
        vec3 dir = normalize(vWorld - cameraPosition);
        float toSun = max(dot(dir, uSunDir), 0.0);
        vec3 col = mix(uShadeC * 0.8, uMist * 1.05, smoothstep(0.25, 0.8, curl)) * (0.8 + 0.7 * toSun * toSun);
        gl_FragColor = vec4(atmoFog(col, vViewPos), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

export default {
  id: 'balloon-morning',
  title: 'Balloon Morning',
  subtitle: 'Hot-air balloons lifting off over a valley of stone at sunrise',
  swatch: ['#ff6a3c', '#ffd9a8'],
  seed: 3,

  build({ scene, atmo, rng, noise, addUpdater, camera }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-14, 14);
    const side = rng.sign();
    const sunAz = look + side * rng.range(46, 60);
    const sunDir = sunDirection(sunAz, rng.range(11, 15));
    let ox = 0;
    const fwd = heading(look);
    const right = heading(look + 90);
    const camY = 215;

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.55,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [0.85, 7, 45, 0.8],
      horizonGlow: 0.55,
      fog: { density: 0.0008, falloff: 0.013, base: 0, tint: [P.haze, 0.35], noise: [0.75, 0.0016, 0.004, 0.002] },
      clouds: { cover: rng.range(0.36, 0.5), scale: 0.8, lit: [P.cloud, 1.15], shade: '#9a9cc0', opacity: 0.7, height: 0.3 },
    });

    // Badlands: a plateau cut by winding valleys, its edges fluted by rain into fins and gullies.
    const plateau = (x, z) => {
      const wx = x + fbm2(noise, x / 500 + ox, z / 500, 2) * 160;
      const wz = z + fbm2(noise, x / 500 - 9, z / 500 + ox, 2) * 160;
      const v = Math.abs(fbm2(noise, wx / 1150 + ox, wz / 1150, 3));
      return smoothstep(0.035, 0.4, v);
    };
    // Try a few stretches of country and keep the one that opens a valley right in front of us.
    let best = Infinity;
    let pickOx = 0;
    for (let i = 0; i < 24; i++) {
      ox = rng.range(0, 1000);
      let sum = 0;
      for (const d of [140, 240, 340, 460, 600]) for (const x of [-0.3, 0, 0.3]) sum += plateau(fwd.x * d + right.x * d * x, fwd.z * d + right.z * d * x);
      if (sum < best) [best, pickOx] = [sum, ox];
    }
    ox = pickOx;
    const height = (x, z) => {
      const m = plateau(x, z);
      const edge = 4 * m * (1 - m);
      const flute = ridged2(noise, x / 130 + ox, z / 130, 3);
      const tops = fbm2(noise, x / 420, z / 420 + ox, 3) * 26;
      const dist = Math.hypot(x, z);
      const rise = smoothstep(1500, 4200, dist) * 150;
      // step the walls a little where harder layers hold
      let h = m * 118 + edge * (flute - 0.45) * 78 + tops * m + rise * (0.4 + 0.6 * m);
      h += Math.sin(h / 7.5) * 1.8 * edge;
      return h + fbm2(noise, x / 90, z / 90 + ox, 2) * 4;
    };

    const light = { sunDir, sun: lin(P.sun, 3.3), sky: lin(P.sky, 0.62), ground: lin(P.ground, 0.7) };

    // Chimneys stand in crowds along the valley sides.
    const spots = [];
    for (let tries = 0; tries < 9000 && spots.length < 330; tries++) {
      const d = 130 + 1500 * Math.pow(rng.next(), 0.8);
      const a = (look + rng.range(-52, 52)) * DEG;
      const x = Math.sin(a) * d;
      const z = -Math.cos(a) * d;
      const m = plateau(x, z);
      if (m > 0.62 || noise.noise(x / 170 + ox, z / 170 - 4) < 0.0) continue;
      const h = rng.range(26, 52) * (0.75 + 0.5 * rng.next()) * (1 - 0.3 * m);
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < (s.h + h) * 0.27)) continue;
      spots.push({ x, z, h, y: height(x, z) });
    }
    // Their long morning shadows, painted onto the ground with the terrain's own light.
    const hx = Math.hypot(sunDir.x, sunDir.z);
    const lx = -sunDir.x / hx;
    const lz = -sunDir.z / hx;
    const tanE = sunDir.y / hx;
    const spireShade = (x, z) => {
      let k = 1;
      for (const s of spots) {
        const dx = x - s.x;
        const dz = z - s.z;
        const along = dx * lx + dz * lz;
        const len = s.h / tanE;
        if (along < -s.h * 0.3 || along > len) continue;
        const across = Math.abs(dz * lx - dx * lz);
        const w = s.h * 0.24 * (1 - 0.5 * clamp(along / len, 0, 1)) + along * 0.02;
        if (across > w * 1.7) continue;
        k = Math.min(k, 1 - 0.55 * (1 - smoothstep(w * 0.6, w * 1.7, across)) * (1 - smoothstep(len * 0.7, len, along)));
      }
      return k;
    };

    const [rockBase, rockRose, rockPale] = P.rock.map((c) => lin(c));
    const scrub = lin('#7a7a48');
    const terrainColour = (x, z, h, nx, ny) => {
      const steep = 1 - smoothstep(0.72, 0.94, ny);
      const band = 0.5 + 0.5 * Math.sin(h / 6.5 + noise.noise(x / 160 + ox, z / 160) * 2.5);
      const rose = smoothstep(-0.15, 0.4, noise.noise(x / 520 + ox, z / 520 + h / 90));
      let c = mix3(rockBase, rockRose, rose * 0.75);
      c = mix3(c, rockPale, band * (0.2 + 0.5 * steep));
      const green = (1 - steep) * smoothstep(0.0, 0.5, noise.noise(x / 120, z / 120 + ox) + 0.35 * (1 - smoothstep(20, 80, h)));
      c = mix3(c, scrub, green * 0.6);
      const v = 0.9 + 0.12 * noise.noise(x / 23, z / 23);
      return c.map((k) => k * v);
    };
    const terrain = buildTerrain({
      atmo,
      size: 4600,
      segments: 440,
      center: [fwd.x * 1700, fwd.z * 1700],
      height,
      albedo: (x, z, h, nx, ny) => {
        const k = Math.hypot(x, z) < 2000 ? spireShade(x, z) : 1;
        return terrainColour(x, z, h, nx, ny).map((v) => v * k);
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 9,
      shadowReach: 0.3,
      aoStrength: 0.022,
      aoRadius: 4,
    });
    {
      const { geometry, material } = terrain.mesh;
      const pos = geometry.attributes.position;
      const steep = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) steep[i] = 1 - smoothstep(0.62, 0.93, terrain.normalAt(pos.getX(i), pos.getZ(i))[1]);
      geometry.setAttribute('aSteep', new THREE.BufferAttribute(steep, 1));
      addRockDetail(material);
    }
    scene.add(terrain.mesh);

    scene.add(valleyMist(atmo, P, terrain, fwd, right, [17, 29, 42]));

    // Beyond it, open country and one great snow-capped volcano on the skyline.
    const volcano = new THREE.Vector3().addScaledVector(fwd, 12500).addScaledVector(right, -side * rng.range(700, 3000));
    const nearC = [fwd.x * 1700, fwd.z * 1700];
    const farTerrain = buildTerrain({
      atmo,
      size: 26000,
      segments: 320,
      center: [fwd.x * 8000, fwd.z * 8000],
      height: (x, z) => {
        const d = Math.hypot(x - volcano.x, z - volcano.z);
        const a = Math.atan2(z - volcano.z, x - volcano.x);
        const rib = 1 + 0.13 * noise.noise(Math.cos(a) * 2.6 + ox, Math.sin(a) * 2.6) * smoothstep(200, 1800, d);
        const cone = 2500 * Math.pow(Math.max(0, 1 - (d * rib) / 5600), 2.1) - 90 * (1 - smoothstep(60, 560, d));
        const hills = Math.pow(ridged2(noise, x / 4200 + ox, z / 4200, 5), 1.6) * 520 * smoothstep(3800, 8000, Math.hypot(x, z));
        const near = Math.max(Math.abs(x - nearC[0]), Math.abs(z - nearC[1]));
        return 150 + cone + hills - 320 * (1 - smoothstep(2050, 2600, near));
      },
      albedo: (x, z, h, nx, ny) => {
        const j = noise.noise(x / 420 + ox, z / 420) * 230;
        const snow = smoothstep(1050, 1350, h + j) * smoothstep(0.5, 0.75, ny);
        return mix3(mix3(rockBase, scrub, 0.45), [0.86, 0.89, 0.96], snow);
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 10,
      shadowReach: 0.15,
      aoStrength: 0.003,
    });
    scene.add(farTerrain.mesh);

    // Chimneys: a handful of shapes, never spun, so their baked light always comes from the sun.
    const shapes = [];
    for (let i = 0; i < 7; i++) shapes.push(chimneyGeometry(rng, noise, P, light));
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v3 = new THREE.Vector3();
    const s3 = new THREE.Vector3();
    const tone = new THREE.Color();
    shapes.forEach((geometry, i) => {
      const mine = spots.filter((_, k) => k % shapes.length === i);
      const mesh = new THREE.InstancedMesh(geometry, addRockDetail(withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo)), mine.length);
      mine.forEach((s, k) => {
        const w = s.h * rng.range(0.85, 1.2);
        m4.compose(v3.set(s.x, terrain.heightAt(s.x, s.z) - s.h * 0.06, s.z), q.identity(), s3.set(w, s.h, w));
        mesh.setMatrixAt(k, m4);
        const b = rng.range(0.88, 1.08) * (0.55 + 0.45 * terrain.shadowAt(s.x, s.z));
        mesh.setColorAt(k, tone.setRGB(b, b * rng.range(0.96, 1.02), b * rng.range(0.92, 1.03)));
      });
      mesh.computeBoundingSphere();
      scene.add(mesh);
    });

    // Orchards and poplars on the valley floors.
    const leaf = (squash, detail) => {
      const p = puff(new THREE.Vector3(0, squash * 0.45, 0), 0.5, squash, detail, 0.16);
      const g = p.index ? p.toNonIndexed() : p;
      g.deleteAttribute('uv');
      return bakeLight(paint(g, (x, y) => mix3(lin('#3c4422'), lin('#8a8a3e'), smoothstep(0, squash, y))), light, { translucency: 0.35 });
    };
    for (const [squash, count, lo, hi] of [[0.85, 1500, 4, 9], [2.6, 420, 3.5, 6]]) {
      scene.add(
        scatterInstances({
          geometry: leaf(squash, 1),
          material: withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo),
          count,
          rng,
          area: [-1500, 1500, -2100, 300],
          heightAt: terrain.heightAt,
          accept: (x, z) => {
            if (Math.hypot(x, z) < 230 || terrain.normalAt(x, z)[1] < 0.9) return false;
            return noise.noise(x / 130 + 30, z / 130 + ox) > 0.05 + plateau(x, z) * 0.45;
          },
          minScale: lo,
          maxScale: hi,
          spin: false,
          tilt: 0.03,
          aspect: [0.9, 1.3],
          shade: (x, z) => 0.5 + 0.5 * terrain.shadowAt(x, z),
        }),
      );
    }

    // -----------------------------------------------------------------------------------------
    // Balloons. The first few are placed for the picture; the rest fill the sky and the valley,
    // kept apart on screen so they never clump.
    const fleet = [];
    const taken = [];
    const place = (x, y, d, r) => {
      const px = x / d;
      const py = y / d;
      const pr = r / d;
      taken.push({ px, py, pr });
      fleet.push({
        home: new THREE.Vector3().addScaledVector(right, x).addScaledVector(fwd, d).setY(camY + y),
        r,
        d,
        seed: rng.next(),
        sway: rng.range(0, Math.PI * 2),
        yaw: rng.range(0, Math.PI * 2),
        burn: rng.next(),
      });
    };
    // On a tall phone screen the nearest ones tuck in towards the middle.
    const tuck = clamp(camera.aspect / 1.5, 0.32, 1);
    place(-side * tuck * rng.range(17, 21), rng.range(-14, -10), rng.range(74, 84), 9.6);
    place(side * tuck * rng.range(36, 44), rng.range(8, 20), rng.range(120, 138), 9.4);
    place(-side * tuck * rng.range(66, 80), rng.range(14, 30), rng.range(170, 200), 9.2);
    place(side * rng.range(2, 12), rng.range(-62, -50), rng.range(185, 215), 9);
    for (let tries = 0; tries < 6000 && fleet.length < 58; tries++) {
      const d = 190 + 1750 * Math.pow(rng.next(), 1.25);
      const x = rng.range(-0.95, 0.95) * d;
      const r = rng.range(8, 10);
      const wx = right.x * x + fwd.x * d;
      const wz = right.z * x + fwd.z * d;
      const floor = height(wx, wz) + 26 - camY;
      const y = lerp(floor, 0.3 * d + 40, Math.pow(rng.next(), 1.15));
      if (y < floor || y > 420) continue;
      const px = x / d;
      const py = y / d;
      const pr = r / d;
      if (taken.some((o) => Math.hypot((o.px - px), (o.py + o.pr * 1.1 - py - pr * 1.1) * 0.85) < (o.pr + pr) * 1.35 + 0.018)) continue;
      place(x, y, d, r);
    }

    const n = fleet.length;
    const envelopes = new THREE.InstancedMesh(envelopeGeometry(), envelopeMaterial(atmo, P, light), n);
    const baskets = new THREE.InstancedMesh(basketGeometry(light), withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), atmo), n);
    envelopes.frustumCulled = false;
    baskets.frustumCulled = false;
    const attr = (size) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);
    const [iA, iB, iC, iInfo] = [attr(3), attr(3), attr(3), attr(4)];
    const start = Math.floor(rng.next() * FABRICS.length);
    fleet.forEach((b, i) => {
      const set = FABRICS[(start + i * 5) % FABRICS.length];
      const roll = i < 4 ? i : Math.floor(rng.next() * 3);
      iA.setXYZ(i, ...lin(set[roll % 3], 0.92));
      iB.setXYZ(i, ...lin(set[(roll + 1) % 3], 0.92));
      iC.setXYZ(i, ...lin(set[(roll + 2) % 3], 0.92));
      const kind = i === 0 ? rng.pick([1, 4, 2]) : i < 4 ? [0, 3, 1, 5][i] : rng.pick([0, 0, 0, 1, 1, 1, 2, 2, 3, 3, 4, 5]);
      iInfo.setXYZW(i, kind, kind === 2 || kind === 3 ? 24 : rng.pick([16, 20, 24]), b.seed, 0);
    });
    iInfo.setUsage(THREE.DynamicDrawUsage);
    envelopes.geometry.setAttribute('iA', iA);
    envelopes.geometry.setAttribute('iB', iB);
    envelopes.geometry.setAttribute('iC', iC);
    envelopes.geometry.setAttribute('iInfo', iInfo);
    scene.add(envelopes, baskets);

    // Burner flames: a soft tongue of fire that shows while a pilot is heating the air.
    const flames = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        name: 'BurnerFlame',
        uniforms: { uTime: atmo.uniforms.uTime },
        vertexShader: /* glsl */ `
          attribute float iFire;
          varying vec2 vP;
          varying float vFire;
          void main() {
            vP = position.xy * 2.0;
            vFire = iFire;
            mat4 m = modelMatrix * instanceMatrix;
            vec3 c = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            float k = length(m[1].xyz);
            vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), cameraPosition - c) + vec3(1e-4, 0.0, 0.0));
            vec3 w = c + side * position.x * k * 0.16 + vec3(0.0, 1.0, 0.0) * (position.y * 0.42 - 0.2) * k;
            gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          varying vec2 vP;
          varying float vFire;
          void main() {
            float y = vP.y * 0.5 + 0.5;
            float w = 0.75 * (1.0 - y) * smoothstep(0.0, 0.15, y) + 0.04;
            float x = vP.x + 0.1 * y * sin(uTime * 23.0 + y * 9.0);
            float f = exp(-2.0 * x * x / (w * w)) * (1.0 - smoothstep(0.6, 1.0, y)) * smoothstep(0.0, 0.1, y);
            vec3 c = mix(vec3(0.6, 0.8, 2.4), vec3(6.0, 3.0, 0.9), smoothstep(0.05, 0.35, y));
            gl_FragColor = vec4(c * f * vFire, 1.0);
          }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
      n,
    );
    flames.frustumCulled = false;
    const iFire = attr(1);
    iFire.setUsage(THREE.DynamicDrawUsage);
    flames.geometry.setAttribute('iFire', iFire);
    scene.add(flames);

    const e = new THREE.Euler();
    addUpdater((t) => {
      fleet.forEach((b, i) => {
        // the morning breeze: long slow drifts, each balloon at its own height and pace
        const w = 0.013 + 0.01 * b.seed;
        const reach = Math.min(b.d * 0.05, 40);
        v3.copy(b.home);
        v3.addScaledVector(right, Math.sin(t * w + b.sway) * reach);
        v3.addScaledVector(fwd, Math.sin(t * w * 0.7 + b.sway * 2) * reach * 0.5);
        v3.y += Math.sin(t * w * 1.6 + b.sway * 3) * Math.min(b.d * 0.035, 22);
        e.set(Math.sin(t * 0.21 + b.sway) * 0.018, b.yaw + t * (b.seed - 0.5) * 0.03, Math.cos(t * 0.17 + b.sway) * 0.018);
        m4.compose(v3, q.setFromEuler(e), s3.setScalar(b.r));
        envelopes.setMatrixAt(i, m4);
        baskets.setMatrixAt(i, m4);
        flames.setMatrixAt(i, m4);
        const c = (t * (0.055 + 0.03 * b.seed) + b.burn) % 1;
        const fire = smoothstep(0, 0.02, c) * (1 - smoothstep(0.15, 0.2, c)) * (0.85 + 0.15 * Math.sin(t * 31 + i));
        iInfo.setW(i, fire);
        iFire.setX(i, fire);
      });
      envelopes.instanceMatrix.needsUpdate = true;
      baskets.instanceMatrix.needsUpdate = true;
      flames.instanceMatrix.needsUpdate = true;
      iInfo.needsUpdate = true;
      iFire.needsUpdate = true;
    });

    return {
      post: {
        exposure: 0.82,
        bloom: [0.3, 0.55, 1.6],
        godRays: { strength: 0.38, threshold: 2.2, tint: P.sun },
        vignette: 0.32,
        grade: { contrast: 1.08, saturation: 1.2, lift: '#120c1c', gain: '#fffaf2' },
      },
      cameraAt(t, pos, target) {
        // adrift in a basket of our own
        const x = Math.sin(t * 0.013) * 9;
        const d = Math.sin(t * 0.009) * 8;
        pos.set(right.x * x + fwd.x * d, camY + Math.sin(t * 0.019) * 5, right.z * x + fwd.z * d);
        const aim = heading(look + Math.sin(t * 0.011) * 5);
        target.set(pos.x + aim.x * 300, pos.y - 21, pos.z + aim.z * 300);
      },
    };
  },
};
