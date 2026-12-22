import * as THREE from 'three';
import { NOISE_GLSL, ATMO_GLSL, createSky } from '../atmosphere.js';
import { builder } from '../builder.js';
import { foliageMaterial, frondPlant, plant } from '../flora.js';
import { clamp, lerp, lin, makeRng, sunDirection } from '../util.js';

// Right up against a window on a rainy night. The street and the city beyond are drawn twice into
// textures of their own: once sharp (only the drops on the glass see it that way, each one a tiny
// lens holding the city upside down) and once as the soft round discs that out-of-focus lights
// become. The glass shader lays the rain over both: beads that sit, heavy drops that run and leave
// a clear trail through the mist on the pane. On the sill, in focus, a mug and a small plant.
//
// Units are metres. The glass is the plane z = 0, the room is at +z and the city at -z, with the
// street twelve metres below.

const STREET = -12;
// The camera cannot see nearer than half a unit, so the room side is built in metres and then
// drawn S times larger: the city does not notice.
const S = 2.6;
// Drops are drawn larger than life, so each holds a readable picture of the city.
const ZOOM = 6.5;

const MOODS = {
  warm: {
    atmo: { zenith: '#120c10', horizon: '#5a3424', ground: '#0a0806', skyCurve: 0.6, sun: ['#ff9a50', 0.0], glow: [0, 4, 0, 1], horizonGlow: 0, stars: 0 },
    clouds: { cover: 0.85, lit: ['#8a5434', 0.7], shade: '#2a1a16', opacity: 0.9 },
    fog: { density: 0.0024, tint: ['#6a4430', 0.6] },
    lamp: '#ffae5a', windows: ['#ffc070', '#ffd8a0', '#ffb060'], windowShare: 0.3, car: '#fff0d0', neon: null,
    facade: '#1a1410', glow: '#ff9a50', bokeh: 1.0, rain: 1.0, fogGlass: 0.85,
    room: { lamp: ['#ffb070', 1.0], window: ['#ff9a60', 0.25], ambient: ['#4a3028', 0.18] },
    wood: '#6a4a32', wall: '#c8b8a0', mug: '#e8e0d4', pot: '#b86a44', book: '#5a2420',
    exposure: 1.0, bloom: [0.7, 0.55, 0.7], grade: { contrast: 1.08, saturation: 1.12, lift: '#100808', gain: '#fff2e2' },
  },
  cold: {
    atmo: { zenith: '#060a18', horizon: '#1e2c44', ground: '#05070a', skyCurve: 0.55, sun: ['#8ab0ff', 0.0], glow: [0, 4, 0, 1], horizonGlow: 0, stars: 0 },
    clouds: { cover: 0.85, lit: ['#34486a', 0.6], shade: '#0e1422', opacity: 0.9 },
    fog: { density: 0.0024, tint: ['#2a3a5a', 0.6] },
    lamp: '#cfe0ff', windows: ['#a8c8ff', '#e8f0ff', '#ffd090'], windowShare: 0.34, car: '#e8f0ff', neon: null,
    facade: '#0e1218', glow: '#7aa0d8', bokeh: 1.0, rain: 1.1, fogGlass: 0.75,
    room: { lamp: ['#ffc890', 0.55], window: ['#6a90d0', 0.35], ambient: ['#28324a', 0.2] },
    wood: '#a8acb2', wall: '#8a929a', mug: '#2a3a58', pot: '#d8d8d4', book: '#7a3a2a',
    exposure: 0.92, bloom: [0.6, 0.55, 0.75], grade: { contrast: 1.12, saturation: 1.05, lift: '#040814', gain: '#eef4ff' },
  },
  neon: {
    atmo: { zenith: '#0e0618', horizon: '#3a1446', ground: '#08040a', skyCurve: 0.6, sun: ['#ff60b0', 0.0], glow: [0, 4, 0, 1], horizonGlow: 0, stars: 0 },
    clouds: { cover: 0.85, lit: ['#6a2a6a', 0.7], shade: '#1a0a22', opacity: 0.9 },
    fog: { density: 0.0026, tint: ['#4a1a5a', 0.6] },
    lamp: '#ffd0e8', windows: ['#ffb8e0', '#c8f0ff', '#ffd090'], windowShare: 0.28, car: '#f0f0ff', neon: ['#ff2a9a', '#20e8ff', '#a050ff', '#ff5a3a'],
    facade: '#120c18', glow: '#d04aa0', bokeh: 1.05, rain: 1.0, fogGlass: 0.7,
    room: { lamp: ['#ffb8a0', 0.45], window: ['#c060c0', 0.45], ambient: ['#30203a', 0.2] },
    wood: '#2a2a30', wall: '#383040', mug: '#f0e8f0', pot: '#202020', book: '#1e5a5a',
    exposure: 1.0, bloom: [0.75, 0.55, 0.68], grade: { contrast: 1.12, saturation: 1.15, lift: '#0c0414', gain: '#fff0fa' },
  },
  dawn: {
    atmo: { zenith: '#3a4a64', horizon: '#9aa4b0', ground: '#30343a', skyCurve: 0.7, sun: ['#ffd0a0', 0.4], glow: [0.2, 4, 0, 1], horizonGlow: 0.2, stars: 0 },
    clouds: { cover: 0.8, lit: ['#b0b4bc', 0.8], shade: '#4a525e', opacity: 0.85 },
    fog: { density: 0.004, tint: ['#8a94a4', 0.7] },
    lamp: '#ffc890', windows: ['#ffd8a0', '#e0e8f0', '#ffc070'], windowShare: 0.12, car: '#fff4e0', neon: null,
    facade: '#3a4048', glow: '#a8b0c0', bokeh: 0.7, rain: 0.8, fogGlass: 0.65,
    room: { lamp: ['#ffc890', 0.2], window: ['#9aa8c0', 1.1], ambient: ['#5a6070', 0.75] },
    wood: '#f0ece4', wall: '#c8c8c4', mug: '#c86a3a', pot: '#b86a44', book: '#2e4a6a',
    exposure: 0.95, bloom: [0.55, 0.5, 0.8], grade: { contrast: 1.06, saturation: 0.92, lift: '#14181e', gain: '#f4f6fa' },
  },
};

// ---------------------------------------------------------------------------------------------
// The city's lights. One set of points drawn two ways: as small sharp dots (with the buildings, for
// the drops) and as wide soft discs (for the out-of-focus view). aMove: x speed (m/s, 0 = still),
// y the stretch of road it loops over, z a phase, w a blink group (0 none, 1-3 traffic lights,
// 4 aviation beacon, 5 flicker).

function cityLights(atmo, items, disc) {
  const n = items.length;
  const pos = new Float32Array(n * 3);
  const colr = new Float32Array(n * 3);
  const move = new Float32Array(n * 4);
  items.forEach((it, i) => {
    pos.set(it.p, i * 3);
    colr.set(it.c, i * 3);
    move.set(it.m ?? [0, 0, 0, 0], i * 4);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
  g.setAttribute('aMove', new THREE.BufferAttribute(move, 4));
  const uniforms = { ...atmo.uniforms, uPx: disc, uDisc: { value: 0 } };
  const make = (bokeh) =>
    new THREE.ShaderMaterial({
      name: bokeh ? 'CityBokeh' : 'CityLights',
      defines: bokeh ? { BOKEH: 1 } : {},
      uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPx;
        attribute vec3 color;
        attribute vec4 aMove;
        varying vec3 vColor;
        varying vec3 vViewPos;
        varying float vSeed;
        void main() {
          vec3 p = position;
          if (aMove.x != 0.0) p.x = mod(p.x + aMove.x * uTime + aMove.y * 0.5, aMove.y) - aMove.y * 0.5;
          float on = 1.0;
          float w = aMove.w;
          if (w > 0.5 && w < 3.5) {
            // traffic lights: green, amber, red on a thirty second cycle
            float c = mod(uTime + aMove.z, 30.0);
            on = w < 1.5 ? step(c, 13.0) : w < 2.5 ? step(13.0, c) * step(c, 16.0) : step(16.0, c);
            on = max(on, 0.04);
          } else if (w > 3.5 && w < 4.5) {
            on = 0.1 + 0.9 * step(0.85, fract(uTime * 0.6 + aMove.z));
          } else if (w > 4.5) {
            on = 0.75 + 0.25 * sin(uTime * (7.0 + aMove.z * 5.0)) * sin(uTime * 2.3 + aMove.z * 9.0);
          }
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vViewPos = mv.xyz;
          float d = max(-mv.z, 1.0);
          vSeed = fract(position.x * 0.137 + position.z * 0.071);
#ifdef BOKEH
          // the out-of-focus disc: about the same size for everything far off, a little smaller near
          float size = uPx * (1.0 - 0.6 / d);
          gl_PointSize = size;
          // the light spread over the disc
          vColor = color * on * 0.22 * clamp(20.0 / size, 0.6, 1.6);
#else
          gl_PointSize = clamp(0.5 * uPx * 0.08 / d * 8.0, 1.5, 4.0);
          vColor = color * on;
#endif
          gl_Position = projectionMatrix * mv;
          if (mv.z > -0.5) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
        }`,
      fragmentShader:
        NOISE_GLSL +
        ATMO_GLSL +
        /* glsl */ `
        varying vec3 vColor;
        varying vec3 vViewPos;
        varying float vSeed;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float r = length(q) * 2.0;
#ifdef BOKEH
          // a disc with a soft edge, a slightly brighter rim and faint rings inside, like a real lens
          float edge = 1.0 - smoothstep(0.86, 1.0, r);
          if (edge <= 0.0) discard;
          float rim = 1.0 + 0.35 * smoothstep(0.6, 0.95, r) * edge;
          float rings = 1.0 + 0.06 * sin(r * 26.0 + vSeed * 30.0);
          vec3 c = vColor * edge * rim * rings;
#else
          float a = exp(-r * r * 5.0);
          if (r > 1.0) discard;
          vec3 c = vColor * a * 2.0;
#endif
          vec3 fogged = atmoFog(c, vViewPos);
          float keep = clamp(1.0 - length(fogged - c) / max(length(c) + 0.3, 0.3), 0.25, 1.0);
          gl_FragColor = vec4(c * keep, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      depthTest: !bokeh,
      blending: THREE.AdditiveBlending,
    });
  const sharp = new THREE.Points(g, make(false));
  const soft = new THREE.Points(g, make(true));
  sharp.frustumCulled = false;
  soft.frustumCulled = false;
  soft.layers.set(1);
  return { sharp, soft };
}

// Dark blocks of buildings, warmed from below by the street.
function buildingMaterial(atmo, P) {
  return new THREE.ShaderMaterial({
    name: 'CityBlocks',
    uniforms: { ...atmo.uniforms, uFacade: { value: new THREE.Color(...lin(P.facade)) }, uGlow: { value: new THREE.Color(...lin(P.glow, 0.5)) } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vN;
      void main() {
        mat4 m = modelMatrix;
#ifdef USE_INSTANCING
        m = m * instanceMatrix;
#endif
        vec4 w = m * vec4(position, 1.0);
        vWorld = w.xyz;
        vN = normalize(mat3(m) * normal);
        vec4 mv = viewMatrix * w;
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uFacade;
      uniform vec3 uGlow;
      varying vec3 vWorld;
      varying vec3 vViewPos;
      varying vec3 vN;
      void main() {
        float h = vWorld.y - (${STREET.toFixed(1)});
        vec3 c = uFacade * (0.5 + 0.5 * max(vN.y, 0.0)) + uGlow * exp(-h / 6.0) * 0.6 + uGlow * 0.04;
        gl_FragColor = vec4(atmoFog(c, vViewPos), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// The glass. Coordinates on the pane are in millimetres.

function glassMaterial(shared) {
  return new THREE.ShaderMaterial({
    name: 'RainyGlass',
    uniforms: shared,
    vertexShader: /* glsl */ `
      varying vec3 vP;
      varying vec4 vClip;
      void main() {
        vP = position;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vClip = projectionMatrix * viewMatrix * w;
        gl_Position = vClip;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform sampler2D uSharp;
      uniform sampler2D uBokeh;
      uniform float uTime;
      uniform float uRain;
      uniform float uFog;
      uniform float uMmToUv;
      uniform float uAspect;
      uniform vec3 uRoom;
      uniform vec3 uLampDir;
      uniform vec3 uLampCol;
      uniform float uDay;
      varying vec3 vP;
      varying vec4 vClip;

      vec2 hash2(vec2 p) { return vec2(dsHash12(p), dsHash12(p + 71.37)); }

      // A drop: x y its slope (the direction to its edge, 0 at the middle, 1 at the rim), z how much of
      // the pixel it covers, w its radius in mm.
      vec4 bead(vec2 d, float r, float aa) {
        float q = length(d) / r;
        float cover = 1.0 - smoothstep(1.0 - aa / r, 1.0, q);
        return cover > 0.0 ? vec4(d / r, cover, r) : vec4(0.0);
      }

      // Drops that sit on the glass: they swell slowly as the rain feeds them, then are gone.
      vec4 sitting(vec2 p, float cell, float share, float rmin, float rmax, float seed, float aa) {
        vec2 id = floor(p / cell);
        vec2 h = hash2(id + seed);
        if (h.x > share) return vec4(0.0);
        float life = fract(uTime * (0.012 + 0.02 * h.y) + h.x * 13.0);
        float r = mix(rmin, rmax, h.y * h.y) * (0.55 + 0.45 * smoothstep(0.0, 0.7, life)) * (1.0 - smoothstep(0.93, 1.0, life));
        if (r < 0.05) return vec4(0.0);
        vec2 o = (hash2(id + seed + 3.1) - 0.5) * (cell - 2.2 * r);
        vec2 d = p - (id + 0.5) * cell - o;
        d.y *= 1.0 + 0.12 * sign(d.y); // flatter on top, fuller below
        return bead(d, r, aa);
      }

      // Heavy drops that run down in fits and starts, leaving a clear wet trail with beads in it.
      // Returns the drop (as bead) and, in clear, how much this pixel was wiped by a trail.
      vec4 running(vec2 p, float lane, float seed, float aa, out float clear) {
        clear = 0.0;
        float id = floor(p.x / lane);
        float h = dsHash12(vec2(id, seed));
        if (h > 0.75 * uRain) return vec4(0.0);
        float period = lane * mix(5.0, 9.0, dsHash12(vec2(id, seed + 2.0)));
        float speed = mix(5.0, 16.0, h / max(0.75 * uRain, 1e-3));
        float t = uTime * speed;
        t += 5.0 * sin(uTime * (0.7 + h)) + 2.5 * sin(uTime * (1.9 + h * 2.0)); // stop and go
        float y = p.y + t;
        float cell = floor(y / period);
        float f = y - cell * period;
        float h2 = dsHash12(vec2(id + 0.5, cell + seed));
        if (h2 < 0.3) return vec4(0.0);
        float r = mix(2.0, 3.6, h2);
        float cx = (id + 0.5) * lane + (h2 - 0.6) * lane * 0.45 + sin(p.y * 0.09 + h * 20.0) * lane * 0.1 + sin(p.y * 0.31 + h2 * 9.0) * lane * 0.04;
        float dx = p.x - cx;
        float headAt = r * 1.3;
        vec2 d = vec2(dx, (f - headAt) * (f < headAt ? 0.8 : 1.25));
        vec4 head = bead(d, r, aa);
        // the trail above the drop, narrowing and fading the further back it is
        float back = f - headAt;
        float len = period * 0.75;
        if (back > 0.0 && back < len) {
          float k = back / len;
          float w = r * mix(0.75, 0.3, k);
          clear = (1.0 - smoothstep(w * 0.6, w * 1.2, abs(dx))) * (1.0 - k * k);
          if (head.z <= 0.0) {
            float step_ = mix(1.8, 3.2, dsHash12(vec2(id, cell)));
            float by = back / step_;
            float bid = floor(by);
            float br = r * 0.32 * (1.0 - k * 0.6) * (0.4 + 0.6 * dsHash12(vec2(bid, id + cell)));
            vec2 bd = vec2(dx - (dsHash12(vec2(bid + 3.0, id)) - 0.5) * w * 0.8, (fract(by) - 0.5) * step_);
            if (dsHash12(vec2(bid, cell + id * 3.0)) < 0.65) return bead(bd, br, aa);
          }
        }
        return head;
      }

      vec3 soft(vec2 uv, float spread) {
        // the out-of-focus city: blurred blocks and sky, and the discs of light
        vec3 c = textureLod(uSharp, uv, 3.0 + spread * 1.5).rgb * 0.9;
        vec3 b = texture2D(uBokeh, uv).rgb;
        if (spread > 0.01) {
          vec2 o = vec2(1.0 / uAspect, 1.0) * 0.012 * spread;
          b = b * 0.4 + 0.15 * (texture2D(uBokeh, uv + o).rgb + texture2D(uBokeh, uv - o).rgb + texture2D(uBokeh, uv + vec2(o.x, -o.y)).rgb + texture2D(uBokeh, uv + vec2(-o.x, o.y)).rgb);
        }
        return c + b;
      }

      void main() {
        vec2 uv = vClip.xy / vClip.w * 0.5 + 0.5;
        vec2 p = vP.xy * 1000.0 / ${ZOOM.toFixed(2)};
        float aa = max(fwidth(p.x), 0.02) * 1.2;

        float clear1, clear2;
        vec4 drop = running(p, 13.0, 1.0, aa, clear1);
        vec4 d2 = running(p + vec2(6.1, 0.0), 21.0, 7.0, aa, clear2);
        if (drop.z <= 0.0) drop = d2;
        float clear = max(clear1, clear2);
        if (drop.z <= 0.0 && clear < 0.5) drop = sitting(p, 4.6, 0.5 * uRain, 0.5, 1.9, 3.0, aa);
        if (drop.z <= 0.0 && clear < 0.3) drop = sitting(p + 1.7, 2.3, 0.35 * uRain, 0.25, 0.75, 9.0, aa);
        if (drop.z <= 0.0) drop = sitting(p + 0.6, 9.0, 0.22 * uRain, 1.2, 3.3, 17.0, aa);

        // mist on the pane: thicker towards the corners and the bottom, wiped where drops have run
        float mist = uFog * (0.55 + 0.45 * dsNoise(p * 0.006 + 3.0) + 0.25 * smoothstep(0.0, -150.0, p.y));
        mist *= 1.0 - clear;
        mist = clamp(mist, 0.0, 1.0);
        vec3 view = soft(uv, mist);
        // the mist scatters the light it catches: a milky veil, glowing where the city is bright
        vec3 veil = soft(uv, 2.2) * 0.6 + uRoom * 0.6;
        view = mix(view, veil, mist * 0.75);
        // a trail is wet glass: the view through it wobbles a little
        if (clear > 0.05) view = mix(view, soft(uv + vec2(sin(p.y * 0.8) * 0.002, 0.0), 0.0) * 0.92, clear * 0.5);

        vec3 c = view;
        if (drop.z > 0.0) {
          vec2 n = drop.xy;
          float q = length(n);
          float nz = sqrt(max(1.0 - q * q, 0.0));
          // each drop is a little lens: it holds the city sharp and upside down
          vec2 centre = uv - n * drop.w * uMmToUv * vec2(1.0 / uAspect, 1.0);
          // a wide view squeezed into the drop: the whole street, small and upside down
          vec2 at = centre - n * vec2(1.0 / uAspect, 1.0) * mix(0.16, 0.26, clamp(drop.w / 3.0, 0.0, 1.0));
          at = clamp(at, 0.002, 0.998);
          vec3 inside = texture2D(uSharp, at).rgb * 1.6 + textureLod(uSharp, at, 2.0).rgb * 0.8;
          inside += texture2D(uBokeh, at).rgb * 0.35 + view * 0.25;
          // by day the drop holds the pale sky low down and the dark street high up, like any lens
          inside *= mix(1.0, (0.55 + 0.75 * smoothstep(0.5, -0.7, n.y)) * 0.75, uDay);
          // dark at the rim where the light is bent away, a bright crescent where it is gathered
          inside *= 1.0 - mix(0.7, 0.88, uDay) * smoothstep(mix(0.6, 0.45, uDay), 1.0, q);
          inside += view * mix(0.6, 0.9, uDay) * smoothstep(0.65, 1.0, q) * smoothstep(0.1, -0.7, n.y);
          // and a small hard glint of the bright sky up and to the side
          inside += uDay * vec3(1.0, 0.98, 0.95) * 1.4 * smoothstep(0.2, 0.05, length(n - vec2(-0.35, 0.42)));
          vec3 N = vec3(n * 0.9, nz);
          vec3 H = normalize(uLampDir + vec3(0.0, 0.0, 1.0));
          inside += uLampCol * pow(max(dot(N, H), 0.0), 90.0) * 1.2;
          c = mix(c, inside, drop.z);
        }
        // a faint sheen of the room on the glass
        c += uRoom * 0.03;
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------
// The room side: frame, sill, wall, mug, plant. Lit by a lamp somewhere behind and by the city.

function roomMaterial(atmo, shared) {
  return new THREE.ShaderMaterial({
    name: 'RainyRoom',
    side: THREE.DoubleSide,
    uniforms: shared,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aInfo;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz;
        vN = mat3(modelMatrix) * normal;
        vC = color;
        vI = aInfo;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform vec3 uLampPos;
      uniform vec3 uLampCol;
      uniform vec3 uWinCol;
      uniform vec3 uAmbient;
      uniform vec4 uOpening; // x0, x1, y0, y1 of the glass
      uniform float uS;
      varying vec3 vC;
      varying vec2 vI;
      varying vec3 vP;
      varying vec3 vN;
      void main() {
        vec3 N = vN / max(length(vN), 1e-4);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vP);
        vec3 L = uLampPos - vP;
        float dl = length(L) / uS;
        L /= max(dl, 1e-4);
        float lamp = max(dot(N, L), 0.0) / (1.0 + dl * dl * 0.4);
        // the window as a big soft light: strongest straight in front of the glass
        vec2 nearest = clamp(vP.xy, uOpening.xz, uOpening.yw);
        vec3 W = vec3(nearest, -0.3 * uS) - vP;
        float dw = length(W) / uS;
        W /= max(dw, 1e-4);
        float win = max(dot(N, W), 0.0) * (0.35 + 0.65 * exp(-dw * 2.5)) * step(vP.z, 0.6 * uS);
        vec3 light = uAmbient * (0.6 + 0.4 * N.y) + uLampCol * lamp + uWinCol * win;
        // painted wood (kind 2: boards running across, 3: running up): grain under the paint,
        // brush streaks along the board and a few worn spots on the edges
        float gloss = vI.x;
        vec3 base = vC;
        if (gloss > 1.5) {
          float up = step(2.5, gloss);
          gloss -= 2.0 + up;
          vec3 q = vP / uS;
          float along = mix(q.x, q.y, up);
          float across = mix(q.y + q.z, q.x + q.z, up);
          float warp = dsNoise(vec2(along * 2.2, across * 9.0)) * 2.4 + dsNoise(vec2(along * 0.5 + 7.0, 1.3)) * 5.0;
          float rings = abs(fract(across * 48.0 + warp) - 0.5) * 2.0;
          float streak = dsNoise(vec2(along * 1.4, across * 420.0));
          float grain = (0.9 + 0.1 * smoothstep(0.05, 0.45, rings)) * (0.95 + 0.09 * streak);
          float wear = smoothstep(0.72, 0.9, dsNoise(vec2(along * 26.0, across * 30.0 + 5.0))) * 0.12;
          base *= grain * (1.0 - wear);
          gloss *= 0.75 + 0.5 * streak;
        }
        vec3 c = base * light;
        if (gloss > 0.0) {
          vec3 H = normalize(L + V);
          c += uLampCol * pow(max(dot(N, H), 0.0), 70.0) * gloss * 1.5 / (1.0 + dl * dl * 0.4);
          vec3 Hw = normalize(W + V);
          c += uWinCol * pow(max(dot(N, Hw), 0.0), 40.0) * gloss * 0.6;
        }
        if (vI.y > 0.0) c = vC * vI.y;
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------------------------------------

export default {
  id: 'rainy-window',
  title: 'Rainy Window',
  subtitle: 'Rain on the glass, and the city melted into light beyond it',
  swatch: ['#141a2c', '#f0a050'],
  seed: 2,

  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const mood = rng.pick(['warm', 'cold', 'neon', 'dawn']);
    const P = MOODS[mood];
    const small = makeRng(Math.floor(rng.next() * 1e6));
    const narrow = 1 - clamp((camera.aspect - 0.5) / 0.9, 0, 1);
    for (const o of scene.children) o.visible = false; // the sky belongs to the city outside

    atmo.set({
      ...P.atmo,
      sunDir: sunDirection(rng.range(-30, 30), 3),
      sunColor: P.atmo.sun,
      fog: { density: P.fog.density, falloff: 0.004, base: STREET, tint: P.fog.tint },
      clouds: { ...P.clouds, scale: rng.range(1.2, 1.8), height: 0.12, wind: [0.006, 0.002] },
    });

    // -------------------------------------------------------------- the city
    const city = new THREE.Scene();
    city.add(createSky(atmo));
    const lights = [];
    const blocks = [];
    const W = (hex, k) => lin(hex, k);
    // the street: lamps both sides, shopfronts, and the traffic
    const lampCol = W(P.lamp, { warm: 8, cold: 4.5, neon: 5, dawn: 6 }[mood]);
    for (let x = -160 + small.range(0, 14); x < 160; x += 15 + small.range(-1, 1)) {
      lights.push({ p: [x, STREET + 6.5, -21], c: lampCol });
      lights.push({ p: [x + 7, STREET + 6.5, -33], c: lampCol });
    }
    for (let i = 0; i < 26; i++) {
      const speed = small.range(7, 13);
      const dir = i % 2 ? 1 : -1;
      const z = dir > 0 ? -25 : -28.5;
      const x = small.range(-150, 150);
      const front = dir * 2.1;
      for (const s of [-0.75, 0.75]) {
        lights.push({ p: [x + front, STREET + 0.75, z + s * 0.4], c: W(P.car, 6), m: [dir * speed, 320, 0, 0] });
        lights.push({ p: [x - front, STREET + 0.9, z + s * 0.4], c: W('#ff2a1a', 3), m: [dir * speed, 320, 0, 0] });
      }
    }
    for (const [x, ph] of [[small.range(-20, 20), small.range(0, 30)], [small.range(40, 70), small.range(0, 30)]]) {
      lights.push({ p: [x, STREET + 4.6, -31], c: W('#30ff80', 7), m: [0, 0, ph, 1] });
      lights.push({ p: [x, STREET + 4.3, -31], c: W('#ffb020', 7), m: [0, 0, ph, 2] });
      lights.push({ p: [x, STREET + 4.0, -31], c: W('#ff3020', 7), m: [0, 0, ph, 3] });
    }
    // across the street: a row of buildings, shopfronts below and windows above
    const winCols = P.windows.map((h) => W(h, { warm: 3.0, cold: 2.0, neon: 2.4, dawn: 2.6 }[mood]));
    for (let x = -170; x < 170; ) {
      const w = small.range(12, 26);
      const h = small.range(14, 36);
      const z = -38 - small.range(0, 4);
      blocks.push([x + w / 2, STREET, z - 8, w, h, 16]);
      const share = P.windowShare * small.range(0.6, 1.4);
      for (let fx = x + 1.6; fx < x + w - 1; fx += 2.8) {
        for (let fy = 6; fy < h - 1.5; fy += 3.2) {
          if (small.next() < share) lights.push({ p: [fx, STREET + fy, z + 0.2], c: small.pick(winCols).map((v) => v * small.range(0.5, 1.1)), m: [0, 0, small.next(), small.next() < 0.03 ? 5 : 0] });
        }
        if (small.next() < 0.6) lights.push({ p: [fx, STREET + 2.2, z + 0.4], c: W(small.pick(P.windows), 4.5) });
      }
      if (P.neon && small.next() < 0.5) {
        const nc = W(small.pick(P.neon), 8);
        const nx = x + small.range(2, w - 2);
        for (let k = 0; k < 6; k++) lights.push({ p: [nx, STREET + 5 + k * 0.9, z + 1.2], c: nc, m: [0, 0, small.next(), 5] });
      }
      x += w + small.range(0, 3);
    }
    // further off: towers with sparse lit windows, some beacons
    for (let i = 0; i < 70; i++) {
      const x = small.range(-500, 500);
      const z = -small.range(120, 700);
      const w = small.range(20, 45);
      const h = small.range(30, 170);
      blocks.push([x, STREET, z, w, h, w]);
      const n = Math.floor(h * w * 0.005 * (P.windowShare + 0.1));
      for (let k = 0; k < n; k++) lights.push({ p: [x + small.range(-w / 2, w / 2), STREET + small.range(4, h), z + w / 2], c: small.pick(winCols).map((v) => v * 0.45) });
      if (h > 120) lights.push({ p: [x, STREET + h + 3, z], c: W('#ff2a1a', 10), m: [0, 0, small.next(), 4] });
    }
    {
      const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
      const mesh = new THREE.InstancedMesh(geo, buildingMaterial(atmo, P), blocks.length);
      const m = new THREE.Matrix4();
      blocks.forEach(([x, y, z, w, h, d], i) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(w, h, d))));
      mesh.frustumCulled = false;
      city.add(mesh);
      // the street itself, wet and dark
      const road = new THREE.Mesh(new THREE.PlaneGeometry(2000, 60).rotateX(-Math.PI / 2), buildingMaterial(atmo, { ...P, facade: '#05050a' }));
      road.position.set(0, STREET, -26);
      city.add(road);
    }
    const disc = { value: 30 };
    const screenPx = { value: 600 };
    const pts = cityLights(atmo, lights, disc);
    city.add(pts.sharp, pts.soft);

    const sharpRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const bokehRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });

    // -------------------------------------------------------------- the window, the sill and the room
    const half = lerp(0.5, 0.26, narrow);
    const opening = [-0.75, half + 0.04 + 0.12 * (1 - narrow), -0.16, 0.6]; // x0, x1, y0, y1
    const roomCol = new THREE.Color(...lin(P.room.window[0], 0.3));
    const shared = {
      uTime: atmo.uniforms.uTime,
      uSharp: { value: sharpRT.texture },
      uBokeh: { value: bokehRT.texture },
      uRain: { value: P.rain },
      uFog: { value: P.fogGlass },
      uMmToUv: { value: 0.001 },
      uAspect: { value: camera.aspect },
      uRoom: { value: new THREE.Color(...lin(P.room.lamp[0], 0.06 + P.room.lamp[1] * 0.08)).add(roomCol.multiplyScalar(0.15)) },
      uLampDir: { value: new THREE.Vector3(0.5, 0.6, 1).normalize() },
      uLampCol: { value: new THREE.Color(...lin(P.room.lamp[0], 0.4 + P.room.lamp[1])) },
      uDay: { value: mood === 'dawn' ? 1 : 0 },
    };
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(opening[1] - opening[0], opening[3] - opening[2]), glassMaterial(shared));
    glass.position.set((opening[0] + opening[1]) / 2, (opening[2] + opening[3]) / 2, 0);
    // the plane's own coordinates must be the pane's, so the drops stay put on the glass
    glass.geometry.translate(glass.position.x, glass.position.y, 0);
    glass.position.set(0, 0, 0);
    glass.dispose = () => {
      sharpRT.dispose();
      bokehRT.dispose();
      // the city is a scene of its own, which main.js never sees
      city.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
    };
    const room = new THREE.Group();
    room.scale.setScalar(S);
    scene.add(room);
    room.add(glass);

    const roomShared = {
      uLampPos: { value: new THREE.Vector3(0.9, 0.55, 1.1).multiplyScalar(S) },
      uS: { value: S },
      uLampCol: { value: new THREE.Color(...lin(...P.room.lamp)) },
      uWinCol: { value: new THREE.Color(...lin(...P.room.window)) },
      uAmbient: { value: new THREE.Color(...lin(...P.room.ambient)) },
      uOpening: { value: new THREE.Vector4(opening[0], opening[1], opening[2], opening[3]).multiplyScalar(S) },
    };
    const b = builder();
    const wood = lin(P.wood);
    const wall = lin(P.wall);
    const [x0, x1, y0, y1] = opening;
    // frame round the glass, the reveal in the thick wall, and the wall face
    b.box(x1 + 0.025, (y0 + y1) / 2, 0.01, 0.05, y1 - y0 + 0.1, 0.06, wood, 3.3);
    b.box(x0 - 0.025, (y0 + y1) / 2, 0.01, 0.05, y1 - y0 + 0.1, 0.06, wood, 3.3);
    b.box((x0 + x1) / 2, y1 + 0.025, 0.01, x1 - x0 + 0.1, 0.05, 0.06, wood, 2.3);
    b.box((x0 + x1) / 2, y0 - 0.012, 0.012, x1 - x0 + 0.1, 0.024, 0.05, wood, 2.3);
    // glazing bars: the window is four panes, so the bars cross in front of the rain
    const barX = lerp(0.4, 0.17, narrow);
    const barY = lerp(0.175, 0.27, narrow);
    const putty = wood.map((v) => v * 0.82);
    b.box(barX, (y0 + y1) / 2, 0.016, 0.026, y1 - y0, 0.03, wood, 3.35);
    b.box(barX, (y0 + y1) / 2, 0.034, 0.016, y1 - y0, 0.008, wood, 3.3);
    for (const sd of [-1, 1]) b.box(barX + sd * 0.016, (y0 + y1) / 2, 0.004, 0.007, y1 - y0, 0.008, putty, 3.1);
    b.box((x0 + x1) / 2, barY, 0.016, x1 - x0, 0.026, 0.03, wood, 2.35);
    b.box((x0 + x1) / 2, barY, 0.034, x1 - x0, 0.016, 0.008, wood, 2.3);
    for (const sd of [-1, 1]) b.box((x0 + x1) / 2, barY + sd * 0.016, 0.004, x1 - x0, 0.007, 0.008, putty, 2.1);
    // an old brass catch where the bars cross
    const brass = lin('#b08a3a');
    b.box(barX, barY, 0.0395, 0.03, 0.022, 0.003, brass, 1.2);
    b.at(barX + 0.008, barY, 0.041, 0, Math.PI / 2);
    b.lathe(0, 0, 0, [[0, 0], [0.004, 0], [0.004, 0.012], [0.0065, 0.016], [0, 0.019]], 10, brass, 1.4);
    b.home();
    b.box(x1 + 0.05 + 0.005, (y0 + y1) / 2, 0.09, 0.01, y1 - y0 + 0.2, 0.18, wall, 0);
    b.box(x1 + 0.05 + 0.5, (y0 + y1) / 2 + 0.2, 0.18, 1.0, 2.0, 0.02, wall, 0);
    // the sill: a deep painted board reaching into the room
    b.box((x0 + x1) / 2, y0 - 0.035, 0.12, x1 - x0 + 0.5, 0.025, 0.26, wood, 2.35);
    b.box((x0 + x1) / 2, y0 - 0.075, 0.24, x1 - x0 + 0.5, 0.06, 0.02, wood, 2.2);
    b.box((x0 + x1) / 2, y0 - 0.6, 0.27, x1 - x0 + 1.5, 1.1, 0.02, wall.map((v) => v * 0.35), 0);
    const sillTop = y0 - 0.0225;

    // a mug, steam rising
    const mugX = lerp(0.26, 0.1, narrow);
    const mugZ = 0.075;
    const mugCol = lin(P.mug);
    // the mug stands on a closed book
    {
      const W = 0.15;
      const D = 0.205;
      const T = 0.026;
      b.at(mugX - 0.012, sillTop, mugZ + 0.01, small.range(0.12, 0.3) * (small.next() < 0.5 ? -1 : 1));
      const cover = lin(P.book);
      b.box(0, 0.0015, 0, W, 0.003, D, cover, 0.25);
      b.box(0, T - 0.0015, 0, W, 0.003, D, cover, 0.25);
      b.box(-W / 2 + 0.002, T / 2, 0, 0.004, T, D, cover, 0.2);
      b.box(0.002, T / 2, 0, W - 0.008, T - 0.005, D - 0.008, lin('#e4d8bc', 0.9), 0);
      // a ribbon marker hanging out of the pages
      b.box(0.02, T * 0.45, D / 2 + 0.006, 0.006, 0.0008, 0.016, lin('#a82a2a'), 0);
      b.box(0.02, T * 0.45 - 0.008, D / 2 + 0.0135, 0.006, 0.016, 0.0008, lin('#a82a2a'), 0);
      b.home();
    }
    const mugBase = sillTop + 0.026;
    b.lathe(mugX, mugBase, mugZ, [[0, 0], [0.036, 0], [0.039, 0.004], [0.041, 0.09], [0.043, 0.095], [0.039, 0.095], [0.036, 0.09], [0.035, 0.012], [0, 0.012]], 28, mugCol, 0.8);
    b.lathe(mugX, mugBase, mugZ, [[0, 0.07], [0.035, 0.07]], 20, lin(mood === 'dawn' ? '#6a3a1a' : '#2a160c'), 0.9);
    b.home();
    const handle = [];
    for (let i = 0; i <= 10; i++) {
      const a = -Math.PI / 2 + (i / 10) * Math.PI;
      handle.push([mugX - 0.04 - Math.cos(a) * 0.022, mugBase + 0.05 + Math.sin(a) * 0.026, mugZ + 0.0]);
    }
    b.rod(handle, 0.0055, mugCol, 0.8, 0, 6);

    // a small plant in a pot
    const potX = lerp(-0.3, -0.12, narrow);
    const potZ = 0.06;
    b.lathe(potX, sillTop, potZ, [[0, 0], [0.04, 0], [0.052, 0.075], [0.058, 0.08], [0.058, 0.092], [0.05, 0.092], [0.046, 0.08], [0, 0.08]], 24, lin(P.pot), 0.15);
    b.lathe(potX, sillTop, potZ, [[0, 0.078], [0.046, 0.078]], 16, lin('#2a1c12'), 0);
    // a little book under the plant? no: a pencil left on the sill
    b.rod([[potX + 0.09, sillTop + 0.004, potZ + 0.07], [potX + 0.24, sillTop + 0.004, potZ + 0.04]], 0.0035, lin('#d8a030'), 0.3, 0, 6);
    const roomMesh = new THREE.Mesh(b.geometry(), roomMaterial(atmo, roomShared));
    roomMesh.frustumCulled = false;
    room.add(roomMesh);

    {
      const light = { sunDir: new THREE.Vector3(0.5, 0.6, 1), sun: lin(P.room.lamp[0], P.room.lamp[1] * 1.3 + 0.1), sky: lin(P.room.window[0], P.room.window[1] * 0.9 + 0.1), ground: lin('#20160e', 0.2) };
      const leaves = frondPlant({ rng: small, light, dark: lin('#1a3a14'), leaf: lin('#4a8a2a'), fronds: 9, rings: 2, width: 0.2, steps: 5, rise: [0.6, 1.2], arch: 1.4, fold: 0.3 });
      room.add(plant(leaves, foliageMaterial(atmo, { shape: 'paddle', cells: 1 }), [{ x: potX, y: sillTop + 0.08, z: potZ, k: 0.13, yaw: small.range(0, 6.28) }], () => 0, { rng: small, tilt: 0.05, sink: 0 }));
    }

    // steam over the mug: a few soft wisps, lit by the lamp
    {
      const n = 26;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([mugX, mugBase + 0.1, mugZ], i * 3);
        seed[i] = i / n;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      const steam = new THREE.Points(
        g,
        new THREE.ShaderMaterial({
          name: 'Steam',
          uniforms: { uTime: atmo.uniforms.uTime, uPx: screenPx, uCol: { value: new THREE.Color(...lin(P.room.lamp[0], 0.05 + 0.12 * P.room.lamp[1])).add(new THREE.Color(...lin(P.room.window[0], 0.05 * P.room.window[1]))) } },
          vertexShader: /* glsl */ `
            uniform float uTime;
            uniform float uPx;
            attribute float aSeed;
            varying float vA;
            void main() {
              float t = fract(uTime * 0.11 + aSeed);
              vec3 p = position;
              p.y += t * 0.16;
              p.x += sin(t * 5.0 + aSeed * 30.0) * 0.012 * t + sin(uTime * 0.7 + aSeed * 9.0) * 0.01 * t;
              p.z += cos(t * 4.0 + aSeed * 21.0) * 0.008 * t;
              vA = smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.4, 1.0, t));
              vec4 mv = modelViewMatrix * vec4(p, 1.0);
              gl_PointSize = uPx * 0.9 * (0.4 + t) * ${(0.04 * S).toFixed(3)} / max(-mv.z, 0.05);
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uCol;
            varying float vA;
            void main() {
              float r = length(gl_PointCoord - 0.5) * 2.0;
              if (r > 1.0) discard;
              gl_FragColor = vec4(uCol * exp(-r * r * 3.0) * vA, 1.0);
            }`,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      steam.frustumCulled = false;
      room.add(steam);
    }

    // -------------------------------------------------------------- each frame: the city into its two textures
    const cityCam = new THREE.PerspectiveCamera();
    const size = new THREE.Vector2();
    addUpdater((t, cam, height) => {
      renderer.getDrawingBufferSize(size);
      const w = Math.max(2, Math.round(size.x * 0.5));
      const h = Math.max(2, Math.round(size.y * 0.5));
      if (sharpRT.width !== w || sharpRT.height !== h) {
        sharpRT.setSize(w, h);
        bokehRT.setSize(w, h);
      }
      shared.uAspect.value = cam.aspect;
      // millimetres on the glass to screen height, seen from where the camera is
      const dist = Math.max(cam.position.z / S, 0.05);
      shared.uMmToUv.value = (0.001 * ZOOM) / (2 * dist * Math.tan((cam.fov * Math.PI) / 360));
      // the discs: about a twentieth of the picture's height across, in the half size texture
      disc.value = h * lerp(0.075, 0.06, narrow) * P.bokeh;
      cityCam.copy(cam, false);
      cityCam.near = 0.5;
      cityCam.far = 3000;
      cityCam.updateProjectionMatrix();
      cityCam.updateMatrixWorld();
      const before = renderer.getRenderTarget();
      cityCam.layers.set(0);
      renderer.setRenderTarget(sharpRT);
      renderer.clear();
      renderer.render(city, cityCam);
      cityCam.layers.set(1);
      renderer.setRenderTarget(bokehRT);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(city, cityCam);
      renderer.setRenderTarget(before);
      screenPx.value = height / (2 * Math.tan((cam.fov * Math.PI) / 360));
    });

    const drift = rng.range(0, 100);
    return {
      post: {
        exposure: P.exposure,
        bloom: P.bloom,
        vignette: 0.45,
        grade: P.grade,
      },
      cameraAt(t, pos, target) {
        const s = t * 0.05 + drift;
        const back = lerp(0.62, 0.85, narrow);
        pos.set(0.012 * Math.sin(s) + lerp(0, -0.01, narrow), 0.02 + 0.006 * Math.sin(s * 0.7 + 1), back + 0.01 * Math.sin(s * 0.5)).multiplyScalar(S);
        target.set(0.006 * Math.sin(s * 0.8), lerp(-0.02, -0.01, narrow), 0).multiplyScalar(S);
      },
    };
  },
};
