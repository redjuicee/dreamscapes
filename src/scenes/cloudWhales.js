import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { NOISE_GLSL, SKY_GLSL, ATMO_GLSL } from '../atmosphere.js';
import { clamp, lerp, lin, smoothstep } from '../util.js';

// A pod of whales swims through a summer sky. The pod stays roughly in front of the camera and the
// whole sky streams past it, so the journey never ends: cloud cards leave on one side and come back
// as different clouds on the other, always out of sight.
//
// The clouds are ray marched once, at load, into an atlas of light layers (sun, sky, bounce, cover).
// Drawing them afterwards costs one texture read, and the moods only have to mix the layers.

const TILE = window.matchMedia('(pointer: coarse)').matches ? 512 : 720; // phones get a lighter bake
const COLS = 3;
const ROWS = 2;
const BLOBS = 18;
const STRIPS = 8;

// ---------------------------------------------------------------------------------------------
// Baking the clouds

// Tiling 3D cellular noise: rounded bulges with sharp creases between them, the grain of a
// cauliflower. Two sizes of cell share the texture.
function billowTexture(rng) {
  const n = 48;
  const data = new Uint8Array(n * n * n * 2);
  [4, 7].forEach((cells, ch) => {
    const pts = new Float32Array(cells ** 3 * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rng.range(0.12, 0.88);
    const k = cells / n;
    for (let z = 0, o = ch; z < n; z++) {
      const cz = Math.floor(z * k);
      for (let y = 0; y < n; y++) {
        const cy = Math.floor(y * k);
        for (let x = 0; x < n; x++, o += 2) {
          const cx = Math.floor(x * k);
          let best = 9;
          for (let c = 0; c < 27; c++) {
            const ix = cx + (c % 3) - 1;
            const iy = cy + (Math.floor(c / 3) % 3) - 1;
            const iz = cz + Math.floor(c / 9) - 1;
            const j = (((iz + cells) % cells) * cells * cells + ((iy + cells) % cells) * cells + ((ix + cells) % cells)) * 3;
            const dx = ix + pts[j] - x * k;
            const dy = iy + pts[j + 1] - y * k;
            const dz = iz + pts[j + 2] - z * k;
            best = Math.min(best, dx * dx + dy * dy + dz * dz);
          }
          data[o] = 255 * clamp(1 - best, 0, 1);
        }
      }
    }
  });
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RGFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

// The big shape of one cloud: a heap of spheres in a -1..1 tile, flat underneath.
function heap(rng, kind) {
  const out = [];
  const put = (x, y, z, r) => out.length < BLOBS && out.push(new THREE.Vector4(x * 0.88, y, z, r * 0.96));
  if (kind === 'tower') {
    // a wide foot, a leaning trunk and a crown of turrets
    const lean = rng.range(-0.22, 0.22);
    for (let i = 0; i < 5; i++) put(lerp(-0.62, 0.62, i / 4) + rng.range(-0.06, 0.06), rng.range(-0.62, -0.46), rng.range(-0.1, 0.12), rng.range(0.2, 0.28));
    for (let i = 0; i < 5; i++) put(lean * 0.4 + rng.range(-0.3, 0.3), lerp(-0.4, 0.12, i / 4), rng.range(-0.08, 0.12), rng.range(0.24, 0.31));
    put(lean, 0.36, 0, 0.27);
    put(lean + 0.04, 0.56, 0.02, 0.19);
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? 1 : -1;
      put(lean * 0.7 + side * rng.range(0.26, 0.46), rng.range(-0.3, 0.38), rng.range(0, 0.2), rng.range(0.1, 0.17));
    }
  } else if (kind === 'twin') {
    const gap = rng.range(0.34, 0.42);
    for (let i = 0; i < 6; i++) put(lerp(-0.68, 0.68, i / 5), rng.range(-0.6, -0.42), rng.range(-0.1, 0.1), rng.range(0.19, 0.26));
    for (let i = 0; i < 4; i++) put(-gap + rng.range(-0.08, 0.08), lerp(-0.3, 0.42, i / 3), rng.range(-0.05, 0.1), lerp(0.27, 0.2, i / 3));
    for (let i = 0; i < 3; i++) put(gap + rng.range(-0.08, 0.08), lerp(-0.28, 0.1, i / 2), rng.range(0, 0.1), lerp(0.26, 0.19, i / 2));
    for (let i = 0; i < 5; i++) put(rng.range(-0.62, 0.62), rng.range(-0.32, -0.05), rng.range(0.1, 0.24), rng.range(0.1, 0.16));
  } else {
    // a long low bank
    for (let i = 0; i < 8; i++) {
      const x = lerp(-0.74, 0.74, i / 7);
      put(x, -0.5 + rng.range(0, 0.1), rng.range(-0.1, 0.1), rng.range(0.15, 0.22) * (1.1 - 0.5 * x * x));
    }
    const peak = rng.range(-0.35, 0.35);
    for (let i = 0; i < 6; i++) put(peak + rng.range(-0.3, 0.3), rng.range(-0.34, -0.02), rng.range(-0.05, 0.12), rng.range(0.15, 0.24));
    for (let i = 0; i < 4; i++) put(rng.range(-0.6, 0.6), rng.range(-0.38, -0.24), rng.range(0.1, 0.2), rng.range(0.09, 0.14));
  }
  while (out.length < BLOBS) out.push(new THREE.Vector4(0, -0.5, 0, 0.12));
  return out;
}

function bakeClouds(renderer, rng, sun) {
  const rt = new THREE.WebGLRenderTarget(TILE * COLS, TILE * ROWS, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  rt.texture.anisotropy = 4;
  const billow = billowTexture(rng);
  const material = new THREE.ShaderMaterial({
    uniforms: { uBillow: { value: billow }, uBlobs: { value: heap(rng, 'tower') }, uSun: { value: sun }, uShift: { value: new THREE.Vector3() } },
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      precision highp sampler3D;
      uniform sampler3D uBillow;
      uniform vec4 uBlobs[${BLOBS}];
      uniform vec3 uSun;
      uniform vec3 uShift;
      varying vec2 vP;
      float heap(vec3 p) {
        float d = 9.0;
        for (int i = 0; i < ${BLOBS}; i++) {
          float e = length(p - uBlobs[i].xyz) - uBlobs[i].w;
          float h = max(0.07 - abs(d - e), 0.0);
          d = min(d, e) - h * h * 3.57;
        }
        // the flat base sits at the level where the vapour first condenses
        float base = -0.66 - p.y;
        float h = max(0.08 - abs(d - base), 0.0);
        return max(d, base) + h * h * 3.1;
      }
      // coarse bulges, then the finer ones that ride on them; the underside stays smoother
      float coarse(vec3 p) { return heap(p) - 0.15 * (texture(uBillow, p * 0.95 + uShift).r - 0.45); }
      float fine(vec3 p, float d) {
        float up = 0.35 + 0.65 * smoothstep(-0.62, -0.3, p.y);
        vec3 q = p + uShift;
        d -= up * 0.062 * (texture(uBillow, q * 1.55).g - 0.4);
        d -= up * 0.030 * (texture(uBillow, q * 3.3).g - 0.4);
        d -= up * 0.014 * (texture(uBillow, q * 7.1).g - 0.4);
        return d - 0.006 * (texture(uBillow, q * 15.0).g - 0.4);
      }
      void main() {
        vec3 p = vec3(vP, 0.75);
        float cover = 0.0;
        vec3 light = vec3(0.0);
        for (int i = 0; i < 40; i++) {
          float d = coarse(p);
          if (d < 0.07) d = fine(p, d);
          if (d < 0.0) {
            float a = 1.0 - exp(-clamp(-d * 80.0, 0.05, 1.0) * 0.95);
            float tau = 0.0;
            float s = 0.012;
            for (int j = 0; j < 6; j++) {
              vec3 q = p + uSun * s;
              float e = coarse(q);
              if (j < 4 && abs(e) < 0.08) e = fine(q, e);
              tau += clamp(-e * 14.0, 0.0, 1.0) * s;
              s *= 2.05;
            }
            // light that has scattered many times still gets through where the direct beam is gone
            float sun = 0.84 * exp(-tau * 24.0) + 0.16 * exp(-tau * 4.0);
            float open = clamp(0.5 + fine(p + vec3(0.0, 0.07, 0.05), coarse(p + vec3(0.0, 0.07, 0.05))) * 6.0, 0.0, 1.0);
            float below = clamp(0.35 + coarse(p + vec3(0.0, -0.13, 0.04)) * 5.0, 0.0, 1.0);
            light += (1.0 - cover) * a * vec3(sun, open * (0.55 + 0.45 * smoothstep(-0.6, 0.5, p.y)), below);
            cover += (1.0 - cover) * a;
            p.z -= 0.009;
          } else p.z -= max(d * 0.72, 0.006);
          if (cover > 0.985 || p.z < -0.75) break;
        }
        // premultiplied, so that the smaller mip levels stay clean at the edges
        gl_FragColor = vec4(light, cover);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new FullScreenQuad(material);
  const before = renderer.getRenderTarget();
  const auto = renderer.autoClear;
  renderer.autoClear = false;
  const kinds = ['tower', 'bank', 'twin', 'tower', 'bank', 'twin'];
  kinds.forEach((kind, i) => {
    if (i) material.uniforms.uBlobs.value = heap(rng, kind);
    material.uniforms.uShift.value.set(rng.next(), rng.next(), rng.next());
    const x = (i % COLS) * TILE;
    const y = Math.floor(i / COLS) * TILE;
    rt.viewport.set(x, y, TILE, TILE);
    // in strips, so that a slow graphics chip can keep the page alive in between
    for (let k = 0; k < STRIPS; k++) {
      rt.scissorTest = true;
      rt.scissor.set(x, y + (k * TILE) / STRIPS, TILE, TILE / STRIPS);
      // mip levels are only wanted once, after the very last strip
      rt.texture.generateMipmaps = i === kinds.length - 1 && k === STRIPS - 1;
      renderer.setRenderTarget(rt);
      quad.render(renderer);
      renderer.getContext().flush();
    }
  });
  renderer.autoClear = auto;
  renderer.setRenderTarget(before);
  quad.dispose();
  material.dispose();
  billow.dispose();
  return rt;
}

// ---------------------------------------------------------------------------------------------
// The whale. One body length is 1; it swims towards +x. `s` runs from the snout (0) to the tail (1).

// s, top, bottom, half width
const PROFILE = [
  [0, 0.004, -0.012, 0.01],
  [0.012, 0.013, -0.03, 0.031],
  [0.04, 0.022, -0.05, 0.05],
  [0.08, 0.031, -0.068, 0.064],
  [0.13, 0.042, -0.085, 0.077],
  [0.18, 0.06, -0.097, 0.087],
  [0.25, 0.076, -0.107, 0.097],
  [0.33, 0.085, -0.109, 0.101],
  [0.42, 0.087, -0.101, 0.098],
  [0.52, 0.082, -0.086, 0.087],
  [0.62, 0.071, -0.068, 0.07],
  [0.7, 0.059, -0.054, 0.053],
  [0.78, 0.046, -0.042, 0.036],
  [0.85, 0.036, -0.034, 0.023],
  [0.92, 0.028, -0.027, 0.015],
  [1.0, 0.012, -0.012, 0.012],
];
function profile(s) {
  let i = 0;
  while (i < PROFILE.length - 2 && s > PROFILE[i + 1][0]) i++;
  const p1 = PROFILE[i];
  const p2 = PROFILE[i + 1];
  const p0 = PROFILE[Math.max(0, i - 1)];
  const p3 = PROFILE[Math.min(PROFILE.length - 1, i + 2)];
  const h = p2[0] - p1[0];
  const u = clamp((s - p1[0]) / h, 0, 1);
  return [1, 2, 3].map((c) => {
    const m1 = p2 === p0 ? 0 : ((p2[c] - p0[c]) / (p2[0] - p0[0])) * h;
    const m2 = p3 === p1 ? 0 : ((p3[c] - p1[c]) / (p3[0] - p1[0])) * h;
    const u2 = u * u;
    const u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * p1[c] + (u3 - 2 * u2 + u) * m1 + (3 * u2 - 2 * u3) * p2[c] + (u3 - u2) * m2;
  });
}

const FIN = { s: 0.27, y: -0.045, z: 0.078, len: 0.3 };

function whaleGeometry(rng) {
  const pos = [];
  const nor = [];
  const rest = []; // position before any bending, for the skin pattern
  const part = []; // kind (0 body, 1 flipper, 2 fluke), s or distance along the fin, angle or chord, side
  const index = [];
  // Skin a grid of points; normals come from the grid itself.
  const grid = (nu, nv, at, info, flip) => {
    const base = pos.length / 3;
    const P = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) P.push(at(i / nu, j / nv));
    const id = (i, j) => i * (nv + 1) + j;
    for (let i = 0; i <= nu; i++) {
      for (let j = 0; j <= nv; j++) {
        const a = P[id(Math.max(i - 1, 0), j)];
        const b = P[id(Math.min(i + 1, nu), j)];
        const c = P[id(i, j === 0 ? nv - 1 : j - 1)]; // rings are closed
        const d = P[id(i, j === nv ? 1 : j + 1)];
        const ux = b[3] - a[3], uy = b[4] - a[4], uz = b[5] - a[5];
        const vx = d[3] - c[3], vy = d[4] - c[4], vz = d[5] - c[5];
        let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const l = Math.hypot(...n) || 1;
        n = n.map((q) => ((flip ? -q : q) / l));
        if (l === 1 && !n.some(Boolean)) n = [1, 0, 0];
        const q = P[id(i, j)];
        pos.push(q[0], q[1], q[2]);
        rest.push(q[3], q[4], q[5]);
        nor.push(...n);
        part.push(...info(i / nu, j / nv));
        if (i < nu && j < nv) {
          const e = base + id(i, j), f = base + id(i + 1, j), g = base + id(i + 1, j + 1), h = base + id(i, j + 1);
          if (flip) index.push(e, g, f, e, h, g);
          else index.push(e, f, g, e, g, h);
        }
      }
    }
  };

  // Body: every ring is an upper and a lower half that meet at the mouth line, and on the head the
  // jaw is wider than the rostrum resting on it.
  const sAt = (u) => (u < 0.28 ? Math.pow(u / 0.28, 1.5) * 0.2 : lerp(0.2, 1, (u - 0.28) / 0.72));
  const body = (u, v) => {
    const s = sAt(u);
    const [top, bottom, w] = profile(s);
    const a = v * Math.PI * 2;
    const head = 1 - smoothstep(0.17, 0.27, s);
    const seam = head * (0.006 - 0.05 * smoothstep(0.09, 0.2, s));
    const co = Math.cos(a);
    const si = Math.sin(a);
    const up = co > 0;
    // jaw: fuller than an ellipse
    const y = up ? seam + (top - seam) * co : seam + (seam - bottom) * -Math.pow(-co, 0.86);
    const z = w * (up ? si * (1 - 0.17 * head * Math.min(1, co * 5)) : Math.sign(si) * Math.pow(Math.abs(si), 0.9));
    return [0, y, z, 0.5 - s, y, z];
  };
  grid(76, 44, body, (u, v) => [0, sAt(u), v * Math.PI * 2, 1], false);

  // The small hooked fin on the back, on its hump
  grid(
    12, 12,
    (u, v) => {
      const a = v * Math.PI * 2;
      const chord = 0.052 * Math.pow(1 - u, 0.8) + 0.001;
      const x = Math.cos(a) * chord * (0.9 + 0.3 * Math.cos(a)) - u * u * 0.045 - u * 0.012;
      const z = Math.sin(a) * 0.011 * (1 - u * 0.9);
      const y = 0.052 + u * 0.05;
      return [x, y, z, 0.5 - 0.655 + x, y, z];
    },
    () => [0, 0.655, 0, 1],
    false,
  );

  // Flippers: long, narrow, scalloped along the leading edge
  const knob = Array.from({ length: 12 }, () => rng.range(0.6, 1.2));
  for (const side of [-1, 1]) {
    grid(
      56, 14,
      (u, v) => {
        const a = v * Math.PI * 2;
        const chord = lerp(0.062, 0.034, Math.pow(u, 1.2)) * Math.sqrt(Math.max(1 - Math.pow(u, 7), 0)) * (0.8 + 0.2 * smoothstep(0, 0.12, u)) + 0.0006;
        const k = u * 11 + 0.3;
        const bump = Math.pow(Math.abs(Math.sin(k * Math.PI)), 0.8) * 0.0095 * knob[Math.min(11, Math.floor(k))] * smoothstep(0.06, 0.16, u) * (1 - 0.4 * u);
        const c = Math.cos(a);
        const x = (c > 0 ? c * (chord * 0.42 + bump) : c * chord * 0.58) - 0.13 * u * u - 0.03 * u;
        const y = Math.sin(a) * lerp(0.0125, 0.0028, u) * (c > 0 ? 1 : 1 + 0.75 * c) * Math.sqrt(Math.max(1 - Math.pow(u, 9), 0.0004));
        const z = u * FIN.len * side;
        return [x, y, z, 0.5 - FIN.s + x, FIN.y + y, FIN.z * side + z];
      },
      (u, v) => [1, u, Math.cos(v * Math.PI * 2), side],
      side > 0,
    );
  }

  // Flukes: broad blades with a notch between them and a slightly ragged trailing edge
  for (const side of [-1, 1]) {
    grid(
      34, 12,
      (u, v) => {
        const a = v * Math.PI * 2;
        const lead = 0.02 - 0.105 * Math.pow(u, 1.35) - 0.012 * u;
        const tip = -0.1;
        const back = lerp(-0.034 - 0.046 * smoothstep(0, 0.2, u) - 0.014 * Math.sin(u * 3.1), tip, Math.pow(u, 3.2)) - 0.0022 * Math.sin(u * 47) * (1 - u);
        const mid = (lead + back) / 2;
        const half = Math.max((lead - back) / 2, 0.0003);
        const c = Math.cos(a);
        const x = mid + half * c;
        const y = Math.sin(a) * lerp(0.0105, 0.0016, Math.sqrt(u)) * (c > 0 ? 1 : 1 + 0.8 * c);
        const z = u * 0.172 * side;
        return [x, y, z, -0.485 + x, y, z];
      },
      (u, v) => [2, u, Math.cos(v * Math.PI * 2), side],
      side > 0,
    );
  }

  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aRest', new THREE.Float32BufferAttribute(rest, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 4));
  g.setIndex(index);
  return g;
}

// The swimming stroke, shared by the shader and by the vapour that streams off the flippers.
const FLIP = { rest: -0.42, swing: 0.4, lag: 1.15, bend: 0.5 };
const flipAngle = (u, beat, gain) => FLIP.rest + FLIP.bend * 0.35 * u + gain * FLIP.swing * (0.55 + 0.75 * u) * Math.sin(beat - u * FLIP.lag);
function flipTip(beat, gain, side) {
  let y = 0;
  let z = 0;
  for (let i = 0; i < 6; i++) {
    const a = flipAngle((i + 0.5) / 6, beat, gain);
    y += Math.sin(a) / 6;
    z += Math.cos(a) / 6;
  }
  return [0.5 - FIN.s - 0.16, FIN.y + y * FIN.len, side * (FIN.z + z * FIN.len)];
}

function createPod(atmo, rng, count, P) {
  const geometry = whaleGeometry(rng);
  geometry.instanceCount = count;
  const mats = [0, 1, 2, 3].map(() => new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4));
  mats.forEach((m, i) => geometry.setAttribute(`aM${i}`, m.setUsage(THREE.DynamicDrawUsage)));
  const swim = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aSwim', swim); // tail phase, tail gain, flipper phase, flipper gain
  const look = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);
  for (let i = 0; i < count; i++) look.setXY(i, rng.range(0, 60), rng.next());
  geometry.setAttribute('aLook', look);

  const material = new THREE.ShaderMaterial({
    name: 'Whale',
    uniforms: {
      ...atmo.uniforms,
      uSun: { value: new THREE.Vector3(...P.sun) },
      uSkyFill: { value: new THREE.Vector3(...P.skyFill) },
      uBounce: { value: new THREE.Vector3(...P.bounce) },
      uHaze: { value: new THREE.Vector3(...P.haze) },
      uHazeFar: { value: P.hazeFar },
      uGlow: { value: new THREE.Vector4(...P.glow) },
      uBack: { value: new THREE.Vector3(...P.back) },
      uStream: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir;
      attribute vec3 aRest;
      attribute vec4 aPart;
      attribute vec4 aM0, aM1, aM2, aM3;
      attribute vec4 aSwim;
      attribute vec2 aLook;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vAround;
      varying vec3 vRest;
      varying vec4 vPart;
      varying vec2 vLook;
      varying float vUp;
      varying float vShade;
      float wave(float s) { return aSwim.y * (0.012 + 0.085 * s * s * s) * sin(aSwim.x - s * 3.6) - aSwim.y * 0.012 * sin(aSwim.x); }
      // backbone height and direction at s
      void spine(float s, out vec2 c, out vec2 t) {
        float h = wave(s);
        c = vec2(0.5 - s, h);
        t = normalize(vec2(1.0, (h - wave(s + 0.01)) * 100.0));
      }
      void main() {
        vec3 p = position;
        vec3 n = normal;
        float s = aPart.y;
        float u = aPart.y;
        if (aPart.x > 0.5 && aPart.x < 1.5) {
          // flipper: bends along its length as it beats
          float lo = 0.0;
          vec2 at = vec2(0.0);
          for (int i = 0; i < 6; i++) {
            float w = (float(i) + 0.5) / 6.0 * u;
            float a = ${FLIP.rest.toFixed(3)} + ${(FLIP.bend * 0.35).toFixed(4)} * w + aSwim.w * ${FLIP.swing.toFixed(3)} * (0.55 + 0.75 * w) * sin(aSwim.z - w * ${FLIP.lag.toFixed(3)});
            at += vec2(cos(a), sin(a)) * u / 6.0;
            lo = a;
          }
          float ca = cos(lo), sa = sin(lo);
          float side = aPart.w;
          // the blade twists into the stroke
          float tw = -0.45 * aSwim.w * cos(aSwim.z - u * ${FLIP.lag.toFixed(3)}) * u - 0.12;
          p.xy = mat2(cos(tw), sin(tw), -sin(tw), cos(tw)) * p.xy;
          n.xy = mat2(cos(tw), sin(tw), -sin(tw), cos(tw)) * n.xy;
          p = vec3(p.x, ${FIN.y.toFixed(3)} + at.y * ${FIN.len.toFixed(3)} + p.y * ca, side * (${FIN.z.toFixed(3)} + at.x * ${FIN.len.toFixed(3)} - p.y * sa));
          n = vec3(n.x, n.y * ca + n.z * side * sa, n.z * ca - n.y * sa * side);
          s = ${FIN.s.toFixed(3)};
        } else if (aPart.x > 1.5) {
          // flukes: hinge on the tail stock and flex at the tips, always a little behind the stroke
          float a = -0.74 * aSwim.y * cos(aSwim.x - 4.35) - 0.22 * u * aSwim.y * cos(aSwim.x - 4.9);
          p.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * (p.xy - vec2(0.02, 0.0)) + vec2(0.02, 0.0);
          n.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * n.xy;
          s = 0.985;
        }
        vec2 c, t;
        spine(s, c, t);
        vec2 v = vec2(-t.y, t.x);
        vec3 q = vec3(c + t * p.x + v * p.y, p.z);
        vec3 m = vec3(t * n.x + v * n.y, n.z);
        vec3 r = vec3(v * -aRest.z, aRest.y);
        mat4 M = mat4(aM0, aM1, aM2, aM3);
        mat3 R = mat3(M);
        vWorld = (M * vec4(q, 1.0)).xyz;
        vNormal = R * m;
        vAround = R * r;
        vRest = aRest;
        vPart = aPart;
        vLook = aLook;
        vUp = normal.y;
        // the body shades whatever lies behind it: distance from the backbone to the line of the sun
        vec3 toSun = uSunDir * R / max(dot(R[0], R[0]), 1e-6);
        toSun /= max(length(toSun), 1e-6);
        float k = clamp(-(q.y * toSun.y + q.z * toSun.z) / max(toSun.y * toSun.y + toSun.z * toSun.z, 0.05), 0.0, 1.0);
        vec3 h = q + toSun * k;
        float inside = smoothstep(-0.62, -0.3, h.x) * (1.0 - smoothstep(0.4, 0.52, h.x));
        vShade = aPart.x < 0.5 ? 1.0 : 1.0 - 0.8 * inside * step(0.001, k) * (1.0 - smoothstep(0.05, 0.11, length(h.yz)));
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`,
    fragmentShader:
      NOISE_GLSL +
      /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSun;
      uniform vec3 uSkyFill;
      uniform vec3 uBounce;
      uniform vec3 uHaze;
      uniform float uHazeFar;
      uniform vec4 uGlow;
      uniform vec3 uBack;
      uniform vec3 uStream;
      uniform float uTime;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vAround;
      varying vec3 vRest;
      varying vec4 vPart;
      varying vec2 vLook;
      varying float vUp;
      varying float vShade;
      vec3 unit(vec3 v) { return v / max(length(v), 1e-5); }
      float skinRelief(vec3 q) { return dsNoise3(q * 26.0) * 0.6 + dsNoise3(q * vec3(50.0, 90.0, 90.0)) * 0.4; }
      void main() {
        vec3 view = cameraPosition - vWorld;
        float dist = length(view);
        view /= max(dist, 1e-3);
        vec3 N = unit(vNormal);
        vec3 T = unit(vAround);
        vec3 q = vRest + vLook.x;
        float px = max(length(fwidth(vRest)), 1e-6); // how much skin one pixel covers
        float near = 1.0 - smoothstep(0.003, 0.008, px);
        bool body = vPart.x < 0.5;
        float s = 0.5 - vRest.x;
        float ang = vPart.z > 3.14159 ? 6.28318 - vPart.z : vPart.z; // 0 along the back, pi along the belly

        float big = dsFbm3(q * vec3(6.0, 9.0, 9.0));
        float mid = dsNoise3(q * 34.0) * 0.7 + dsNoise3(q * 71.0) * 0.3;
        float fine = dsNoise3(q * 130.0);
        float grit = dsNoise3(q * vec3(210.0, 260.0, 260.0));

        // slate back, darker over the head, clouded with paler blotches
        vec3 col = uBack * (0.62 + 1.0 * smoothstep(0.34, 0.6, big) * (0.55 + 0.9 * mid));
        col = mix(col, uBack * vec3(1.9, 1.75, 1.6), smoothstep(0.6, 0.78, mid) * smoothstep(0.42, 0.6, big) * 0.6);
        col *= 0.74 + 0.34 * fine * near + 0.18 * grit * near;
        // freckles, and worn patches where old barnacles let go
        col = mix(col, uBack * vec3(2.3, 2.1, 1.9), smoothstep(0.76, 0.84, fine * 0.75 + mid * 0.35) * near * 0.55);
        vec3 pale = vec3(0.72, 0.71, 0.66);
        float belly;
        float relief = 0.0;
        float crease = 1.0;
        if (body) {
          float edge = 1.75 + 0.35 * smoothstep(0.5, 0.75, s) - 0.25 * (1.0 - smoothstep(0.05, 0.3, s));
          belly = smoothstep(edge - 0.05, edge + 0.1, ang + (big - 0.47) * 1.7 + (mid - 0.5) * 0.7 + (fine - 0.5) * 0.25 * near);
        } else {
          // flippers and flukes are white below, and frayed white along the leading edge
          float under = smoothstep(0.1, -0.25, vUp + (big - 0.5) * 0.9);
          float lead = smoothstep(0.25, 0.8, vPart.z + (mid - 0.5) * 1.1 + (vPart.x < 1.5 ? 0.0 : -0.75));
          belly = max(under, lead * 0.85);
        }
        col = mix(col, pale * (0.78 + 0.3 * mid) * (0.9 + 0.12 * fine), belly);

        if (body) {
          // throat pleats: from the chin back to the navel, the outer ones shorter
          float from = 3.14159 - ang;
          float region = smoothstep(0.012, 0.05, s) * (1.0 - smoothstep(0.0, 0.05, s - (0.57 - 0.2 * from * from))) * (1.0 - smoothstep(1.28, 1.42, from));
          float g = from * 9.0 * (1.0 + 0.10 * dsNoise(vec2(s * 5.0, 2.0)));
          float gw = max(fwidth(g), 1e-4);
          float keep = 1.0 - smoothstep(0.22, 0.6, gw);
          float f = fract(g) - 0.5;
          float cut = smoothstep(0.5 - max(0.16, gw), 0.5, abs(f)) * region;
          float sgn = vPart.z > 3.14159 ? 1.0 : -1.0;
          N = unit(N + T * sgn * f * 1.05 * region * keep);
          crease *= 1.0 - 0.72 * cut * mix(0.4, 1.0, keep);
          col = mix(col, uBack * 1.2, cut * 0.45 * keep);

          // the mouth: a long line that turns down before the eye
          float mouth = 1.0 - smoothstep(0.0, 0.05, abs(ang - 1.5708)) ;
          float mlen = smoothstep(0.004, 0.02, s) * (1.0 - smoothstep(0.17, 0.2, s));
          crease *= 1.0 - 0.8 * mouth * mlen;
          // knobs on the snout and along the jaw
          for (int i = 0; i < 3; i++) {
            float row = i == 0 ? 0.0 : (i == 1 ? 0.78 : 1.85);
            float cs = s * 54.0 + float(i) * 0.4;
            vec2 k = vec2((fract(cs) - 0.5) / 54.0, (ang - row - 0.16 * (dsHash12(vec2(floor(cs), float(i) + vLook.x)) - 0.5)) * 0.055);
            float r = length(k) / 0.0052;
            float on = smoothstep(0.012, 0.03, s) * (1.0 - smoothstep(0.13, 0.15, s));
            float dome = (1.0 - smoothstep(0.7, 1.05, r)) * on;
            N = unit(N + T * k.y * (vPart.z > 3.14159 ? -1.0 : 1.0) * 190.0 * dome * near);
            crease *= 1.0 - 0.4 * on * near * smoothstep(0.7, 1.0, r) * (1.0 - smoothstep(1.0, 1.6, r));
            col = mix(col, uBack * 2.0, dome * 0.35);
          }
          // the eye, small and low, in a fold of skin
          vec2 e = vec2(vRest.x - (0.5 - 0.212), vRest.y + 0.041);
          float er = length(e * vec2(1.0, 1.35));
          float ring = smoothstep(0.007, 0.0095, er) * (1.0 - smoothstep(0.0095, 0.016, er));
          crease *= 1.0 - 0.45 * ring;
          col = mix(col, uBack * 0.75, 1.0 - smoothstep(0.009, 0.022, er + (mid - 0.5) * 0.008));
          float lid = smoothstep(-0.0035, -0.0012, 0.0028 - e.y - er * er * 60.0); // the upper lid hoods it
          float ball = (1.0 - smoothstep(0.0048, 0.0062, er)) * lid;
          col = mix(col, vec3(0.008, 0.007, 0.007), ball);
          // a shadow where the flipper joins
          float root = length(vec2(vRest.x - (0.5 - ${FIN.s.toFixed(3)} - 0.008), (vRest.y - ${FIN.y.toFixed(3)}) * 1.6));
          crease *= 0.55 + 0.45 * smoothstep(0.02, 0.075, root);
          // twin blowholes
          float bh = length(vec2((s - 0.175) * 0.7, abs(vRest.z) - 0.006 - (s - 0.165) * 0.25)) ;
          crease *= 1.0 - 0.8 * (1.0 - smoothstep(0.003, 0.007, bh)) * step(0.0, vRest.y);
        }

        // old scrapes: thin pale threads
        float line = abs(dsNoise3(q * vec3(9.0, 30.0, 30.0) + big * 3.0) - 0.5);
        float thread = (1.0 - smoothstep(0.004, 0.016, line)) * smoothstep(0.6, 0.72, dsNoise3(q * 13.0 + 9.0));
        col = mix(col, vec3(0.42, 0.47, 0.5), thread * 0.55 * near * (1.0 - belly));

        // barnacles in clusters: chin, flipper edges, fluke tips, a few on the flanks
        float where = body ? 0.46 * (1.0 - smoothstep(0.03, 0.12, s)) + 0.12 : 0.2 * smoothstep(0.2, 0.9, vPart.z) + 0.1 * vPart.y;
        vec3 bq = q * 150.0;
        vec3 cell = floor(bq);
        vec3 off = fract(bq) - 0.5 - (dsHash33(cell) - 0.5) * 0.4;
        float br = length(off) / (0.2 + 0.22 * dsHash13(cell + 3.0));
        float barn = step(1.0 - where, dsNoise3(q * 17.0 + 20.0) * 0.75 + 0.25 * dsHash13(cell)) * (1.0 - smoothstep(0.8, 1.0, br)) * near;
        col = mix(col, mix(vec3(0.16, 0.15, 0.14), vec3(0.74, 0.72, 0.65), smoothstep(0.12, 0.4, br)), barn);

        // fine relief from the skin itself
        if (near > 0.0) {
          vec2 e = vec2(0.004, 0.0);
          float h0 = skinRelief(q);
          vec3 grad = vec3(skinRelief(q + e.xyy), skinRelief(q + e.yxy), skinRelief(q + e.yyx)) - h0;
          relief = h0;
          N = unit(N - (grad.y * vec3(0.0, 1.0, 0.0) + grad.x * unit(cross(N, T)) + grad.z * T) * 1.1 * near);
        }

        // cloud shadows slide along the pod
        float veil = dsNoise((vWorld.xz - uStream.xz * 1.6 + vWorld.y * 0.7) * 0.011);
        float sunny = mix(0.5, 1.0, smoothstep(0.26, 0.52, veil)) * vShade;

        float nl = dot(N, uSunDir);
        float lit = smoothstep(-0.12, 1.0, nl) * (0.35 + 0.65 * clamp(nl + 0.12, 0.0, 1.0)) * 1.35;
        vec3 light = uSun * lit * sunny;
        light += uSkyFill * (0.42 + 0.58 * N.y) * 1.0;
        light += uBounce * (0.5 - 0.5 * N.y) * (0.55 + 0.45 * sunny);
        // thin blades let the sun through
        if (!body) light += uSun * vec3(0.5, 0.62, 0.6) * max(-nl, 0.0) * 0.32 * vShade * smoothstep(0.0, 0.7, vPart.y);
        vec3 c = col * light * crease;
        // wet sheen
        vec3 H = unit(uSunDir + view);
        float nh = max(dot(N, H), 0.0);
        float fres = pow(clamp(1.0 - dot(N, view), 0.0, 1.0), 4.0);
        c += uSun * (pow(nh, 38.0) * 0.2 + pow(nh, 7.0) * 0.07) * sunny * step(0.0, nl) * crease * (0.6 + 0.8 * relief);
        c += mix(uBounce, uSkyFill, smoothstep(-0.4, 0.5, N.y)) * fres * 0.5 * crease;

        if (uGlow.a > 0.0) {
          // markings that shine at night: beads along the flank, a net of light on the fins
          float bead = 0.0;
          if (body) {
            for (int i = 0; i < 3; i++) {
              float n = 42.0 - float(i) * 9.0;
              float cs = s * n + float(i) * 0.33;
              float row = 1.0 + float(i) * 0.36 + 0.14 * sin(s * 9.0 + float(i) * 2.0);
              vec2 k = vec2((fract(cs) - 0.5) / n, (ang - row - 0.2 * (dsHash12(vec2(floor(cs), float(i) + vLook.x)) - 0.5)) * 0.085);
              float luck = dsHash12(vec2(floor(cs), float(i) * 3.0 + vLook.x));
              float size = (0.0013 + 0.0034 * luck * luck) * step(0.22, luck) + 1e-4;
              bead += (exp(-dot(k, k) / (size * size)) * 1.5 + exp(-length(k) / (size * 2.6)) * 0.25) * smoothstep(0.05, 0.12, s) * (1.0 - smoothstep(0.88, 0.97, s));
            }
          } else {
            float vein = abs(fract(vPart.y * 9.0 - abs(vPart.z) * 0.7) - 0.5);
            bead = (1.0 - smoothstep(0.02, 0.16, vein)) * 0.35 * smoothstep(0.05, 0.4, vPart.y) + smoothstep(0.6, 1.0, vPart.z) * 0.4;
          }
          float pulse = 0.55 + 0.45 * sin(uTime * 0.9 - s * 9.0 + vLook.x);
          c += uGlow.rgb * bead * pulse * uGlow.a;
        }
        c = mix(uHaze, c, exp(-dist / uHazeFar));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const M = new THREE.Matrix4();
  const Q = new THREE.Quaternion();
  const E = new THREE.Euler(0, 0, 0, 'YZX');
  const S = new THREE.Vector3();
  return {
    mesh,
    material,
    // yaw turns left and right, pitch lifts the snout, roll leans over
    set(i, pos, size, yaw, pitch, roll, tail, tailGain, flip, flipGain) {
      E.set(roll, yaw, pitch);
      M.compose(pos, Q.setFromEuler(E), S.setScalar(size));
      mats.forEach((m, k) => m.setXYZW(i, M.elements[k * 4], M.elements[k * 4 + 1], M.elements[k * 4 + 2], M.elements[k * 4 + 3]));
      swim.setXYZW(i, tail, tailGain, flip, flipGain);
      return M;
    },
    done() {
      for (const m of mats) m.needsUpdate = true;
      swim.needsUpdate = true;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Cloud cards

const CARD_FS = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform vec3 uLit;
  uniform vec3 uShadeCol;
  uniform vec3 uUnder;
  uniform vec3 uHaze;
  uniform float uHazeFar;
  uniform float uTime;
  uniform vec3 uSunDir;
  varying vec2 vUv;
  varying vec4 vInfo; // tile corner, seed, strength
  varying vec3 vWorld;
  void main() {
    // the billows churn very slowly
    vec2 w = vec2(dsNoise(vUv * 7.0 + vec2(vInfo.z, uTime * 0.05)), dsNoise(vUv * 7.0 + vec2(uTime * 0.045, vInfo.z + 40.0))) - 0.5;
    vec2 uv = clamp(vUv + w * 0.012, 0.004, 0.996);
    vec4 k = texture2D(uAtlas, (vInfo.xy + uv) / vec2(${COLS}.0, ${ROWS}.0));
    if (k.a < 0.004) discard;
    vec3 light = k.rgb / k.a;
    float fray = dsNoise(vUv * 90.0 + vInfo.z) * 0.6 + dsNoise(vUv * 210.0 - vInfo.z) * 0.4;
    float a = smoothstep(0.03 + 0.34 * fray, 0.55 + 0.42 * fray, k.a);
    // the foot of the cloud melts away
    a *= smoothstep(0.1, 0.3, vUv.y + (fray - 0.5) * 0.05);
    vec3 view = vWorld - cameraPosition;
    float dist = length(view);
    view /= max(dist, 1e-3);
    vec3 c = uLit * light.r + uShadeCol * (0.35 + 0.65 * light.g) + uUnder * light.b * (1.0 - vUv.y);
    // thin edges near the sun light up
    c += uLit * (1.0 - k.a) * pow(max(dot(view, uSunDir), 0.0), 6.0) * 0.8;
    c = mix(uHaze, c, exp(-dist / uHazeFar));
    gl_FragColor = vec4(c, a * vInfo.w);
  }`;

function createCards(atlas, uniforms, count) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.instanceCount = count;
  const where = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const info = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aWhere', where);
  g.setAttribute('aInfo', info);
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'CloudCards',
      uniforms: { ...uniforms, uAtlas: { value: atlas } },
      vertexShader: /* glsl */ `
        attribute vec4 aWhere;
        attribute vec4 aInfo;
        varying vec2 vUv;
        varying vec4 vInfo;
        varying vec3 vWorld;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          vInfo = aInfo;
          vWorld = aWhere.xyz + vec3(position.xy * aWhere.w, 0.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
        }`,
      fragmentShader: NOISE_GLSL + CARD_FS,
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.frustumCulled = false;
  return { mesh, where, info };
}

// ---------------------------------------------------------------------------------------------
// Sky above, country below

function createDome(atmo, P, extra) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 24),
    new THREE.ShaderMaterial({
      name: 'HighSky',
      uniforms: { ...atmo.uniforms, ...extra },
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
        uniform vec3 uHaze;
        uniform vec3 uStream;
        uniform vec3 uLandA;
        uniform vec3 uLandB;
        uniform vec3 uLandC;
        uniform vec3 uSea;
        uniform vec3 uSun;
        uniform float uRainbow;
        uniform float uCirrus;
        varying vec3 vDir;

        // The land, as if from three kilometres up: fields with hedges between them, woods, a coast.
        vec3 country(vec2 p, float grain) {
          float sea = dsFbm(p * 0.00016 + 3.1) + 0.12 * (dsNoise(p * 0.0011) - 0.5);
          float land = smoothstep(0.455, 0.462 + grain * 0.00004, sea);
          vec2 q = p + 130.0 * vec2(dsNoise(p * 0.0021), dsNoise(p * 0.0021 + 17.0));
          q = mat2(0.86, 0.5, -0.5, 0.86) * q;
          vec2 g = q / vec2(330.0, 230.0);
          g.x += 0.5 * dsHash12(vec2(floor(g.y), 3.0)) + floor(g.y) * 0.37;
          vec2 id = floor(g);
          vec2 f = fract(g);
          // some fields are split down the middle
          if (dsHash12(id + 7.0) > 0.55) { f.x = fract(f.x * 2.0); id.x += 0.5 * step(0.5, fract(g.x)); }
          float h = dsHash12(id + 0.5);
          vec3 c = h < 0.45 ? mix(uLandA, uLandB, h / 0.45) : (h < 0.8 ? mix(uLandB, uLandC, (h - 0.45) / 0.35) : uLandA * 0.72);
          vec2 e = min(f, 1.0 - f) * vec2(330.0, 230.0);
          float fade = 1.0 - smoothstep(20.0, 90.0, grain);
          c *= 1.0 - 0.5 * fade * (1.0 - smoothstep(5.0, 11.0 + grain, min(e.x, e.y)));
          c *= 1.0 + 0.10 * fade * sin(q.y * 0.35 + h * 40.0) * (1.0 - smoothstep(3.0, 9.0, grain));
          float wood = smoothstep(0.57, 0.6, dsFbm(p * 0.0012 + 40.0));
          c = mix(c, uLandA * vec3(0.32, 0.38, 0.34) * (0.8 + 0.4 * dsNoise(p * 0.03)), wood);
          vec3 water = mix(uSea, uSea * vec3(1.6, 2.1, 1.9) + vec3(0.02, 0.06, 0.05), smoothstep(0.40, 0.455, sea));
          c = mix(water, c, land);
          float beach = smoothstep(0.449, 0.455, sea) * (1.0 - smoothstep(0.461, 0.466, sea));
          return mix(c, vec3(0.62, 0.56, 0.42), beach * 0.85);
        }

        void main() {
          vec3 rd = normalize(vDir);
          vec3 col;
          if (rd.y > -0.002) {
            col = atmoBase(rd);
            if (uStars > 0.0) col += skyStars(rd) * uStars * smoothstep(0.0, 0.25, rd.y);
            float sd = dot(rd, uSunDir);
            col += uSunColor * uSunGlow.z * smoothstep(uSunGlow.w, uSunGlow.w + 0.00006, sd) + skyMoon(rd);
            if (uCirrus > 0.0 && rd.y > 0.02) {
              // combed ice cloud, far above everything
              vec2 p = rd.xz / (rd.y + 0.16) + uStream.xz * -0.00004;
              float comb = dsFbm(vec2(p.x * 0.9 + p.y * 0.5, p.y * 4.2 - p.x * 1.7) + dsNoise(p * 1.7) * 1.3);
              float patchy = smoothstep(0.42, 0.75, dsNoise(p * 0.75 + 5.0));
              col = mix(col, uHaze * 1.05, smoothstep(0.38, 0.85, comb) * patchy * uCirrus * smoothstep(0.02, 0.2, rd.y));
            }
          } else {
            float dist = 2900.0 / -rd.y;
            vec2 p = rd.xz * dist - uStream.xz;
            float grain = dist * 0.0011 / max(-rd.y, 0.05);
            col = country(p, grain) * uSun * 0.42;
            // fair-weather puffs far below, with their shadows on the fields
            vec2 lp = rd.xz * (2100.0 / -rd.y) - uStream.xz;
            float n = dsFbm(lp * 0.0016 + 11.0);
            float sh = dsFbm((p + uSunDir.xz / max(uSunDir.y, 0.2) * 800.0) * 0.0016 + 11.0);
            col *= 1.0 - 0.45 * smoothstep(0.53, 0.62, sh);
            float puff = smoothstep(0.545, 0.6, n + 0.07 * (dsNoise(lp * 0.013) - 0.5));
            float side = dsFbm((lp + uSunDir.xz * 130.0) * 0.0016 + 11.0);
            vec3 pc = mix(uHaze * 0.72, uSun * 0.62, clamp(0.55 + (n - side) * 7.0, 0.0, 1.0));
            col = mix(col, pc, puff * 0.92);
            col = mix(uHaze, col, exp(-dist / 9500.0));
          }
          // a thick, bright layer of air sits on the horizon
          col = mix(col, uHaze, exp(-abs(rd.y) * 26.0) * 0.9);
          if (uRainbow > 0.0) {
            // red on the outside at 42 degrees from the point opposite the sun, and a faint second bow
            float a = acos(clamp(dot(rd, -uSunDir), -0.9999, 0.9999)) * 57.29578;
            vec3 one = vec3(a) - vec3(42.4, 41.2, 40.0);
            vec3 other = vec3(a) - vec3(50.4, 52.0, 53.6);
            vec3 bow = exp(-one * one * 0.95);
            vec3 two = exp(-other * other * 0.45);
            col += (bow * 1.0 + two * 0.2 + 0.05 * smoothstep(42.0, 39.0, a)) * uRainbow * smoothstep(-0.3, 0.1, rd.y);
          }
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.scale.setScalar(camera.far * 0.5);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Vapour: soft torn puffs, and thin ribbons off the flipper tips

function createPuffs(uniforms, count) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.instanceCount = count;
  const where = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const info = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aWhere', where);
  g.setAttribute('aInfo', info);
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'Vapour',
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec4 aWhere;
        attribute vec3 aInfo; // strength, seed, stretch
        varying vec2 vP;
        varying vec3 vInfo;
        void main() {
          vP = position.xy;
          vInfo = aInfo;
          gl_Position = projectionMatrix * viewMatrix * vec4(aWhere.xyz + vec3(position.x * aInfo.z, position.y, 0.0) * aWhere.w, 1.0);
        }`,
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform vec3 uLit;
        uniform vec3 uShadeCol;
        uniform float uTime;
        varying vec2 vP;
        varying vec3 vInfo;
        void main() {
          float r = length(vP);
          if (r > 1.0) discard;
          vec2 q = vP * vec2(vInfo.z, 1.0) * 1.7 + vInfo.y;
          float n = dsFbm(q + dsNoise(q * 1.3 + uTime * 0.06));
          float a = smoothstep(0.4, 0.82, n + 0.3 * (1.0 - r * 1.8)) * (1.0 - smoothstep(0.3, 0.95, r));
          gl_FragColor = vec4(mix(uShadeCol, uLit, 0.45 + 0.4 * n + 0.2 * vP.y), a * vInfo.x);
        }`,
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.frustumCulled = false;
  return { mesh, where, info };
}

const RIBBON = 44;
function createRibbons(uniforms, count) {
  const g = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(count * (RIBBON + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
  const fade = new THREE.BufferAttribute(new Float32Array(count * (RIBBON + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
  const index = [];
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < RIBBON; i++) {
      const a = (k * (RIBBON + 1) + i) * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  g.setAttribute('position', pos);
  g.setAttribute('aFade', fade);
  g.setIndex(index);
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'Ribbons',
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aFade; // across, age 0..1, strength
        varying vec3 vFade;
        void main() {
          vFade = aFade;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader:
        NOISE_GLSL +
        /* glsl */ `
        uniform vec3 uLit;
        uniform float uTime;
        varying vec3 vFade;
        void main() {
          float edge = 1.0 - vFade.x * vFade.x;
          float n = dsNoise(vec2(vFade.y * 22.0 - uTime * 1.3, vFade.x * 1.6 + 3.0));
          float a = edge * edge * smoothstep(0.0, 0.05, vFade.y) * (1.0 - vFade.y) * mix(1.0, smoothstep(0.25, 0.75, n), vFade.y);
          gl_FragColor = vec4(uLit, a * vFade.z);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  mesh.frustumCulled = false;
  return {
    mesh,
    // tip(age) gives the point where the air left the fin, and where it has drifted to since
    draw(k, tip, width, strength) {
      let px = 0;
      let py = 0;
      for (let i = 0; i <= RIBBON; i++) {
        const age = i / RIBBON;
        const a = tip(age);
        const b = tip(age + 0.02);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l = Math.hypot(dx, dy);
        if (l > 1e-4) {
          px = -dy / l;
          py = dx / l;
        }
        const w = width * (0.35 + 1.9 * age);
        const o = (k * (RIBBON + 1) + i) * 2;
        pos.setXYZ(o, a.x + px * w, a.y + py * w, a.z);
        pos.setXYZ(o + 1, a.x - px * w, a.y - py * w, a.z);
        fade.setXYZ(o, 1, age, strength);
        fade.setXYZ(o + 1, -1, age, strength);
      }
      pos.needsUpdate = true;
      fade.needsUpdate = true;
    },
  };
}

// White seabirds keeping pace with the pod: long bent wings, a run of beats and then a glide.
function createGulls(uniforms, rng, count) {
  const pos = [];
  const tri = (...v) => v.forEach((p) => pos.push(...p));
  for (const s of [-1, 1]) {
    const a = [0.17, 0, 0], b = [-0.12, 0, 0], c = [0.2, 0, s * 0.42], d = [0.02, 0, s * 0.42], e = [-0.16, 0, s];
    tri(a, c, b);
    tri(b, c, d);
    tri(c, e, d);
  }
  const ring = [[0.34, 0, 0], [0.1, 0.055, 0.05], [0.1, 0.055, -0.05], [0.1, -0.06, 0], [-0.4, 0, 0]];
  tri(ring[0], ring[1], ring[2], ring[1], ring[4], ring[2], ring[0], ring[3], ring[1], ring[1], ring[3], ring[4], ring[0], ring[2], ring[3], ring[2], ring[4], ring[3]);
  tri([-0.3, 0, 0], [-0.5, 0, 0.09], [-0.5, 0, -0.09]);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.instanceCount = count;
  const where = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const seed = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
  for (let i = 0; i < count; i++) seed.setX(i, rng.next());
  g.setAttribute('aWhere', where);
  g.setAttribute('aSeed', seed);
  const mesh = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      name: 'Gulls',
      uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uHeading;
        attribute vec4 aWhere; // place, half span
        attribute float aSeed;
        varying vec3 vN;
        varying vec3 vW;
        varying float vTip;
        void main() {
          float run = smoothstep(0.35, 0.6, 0.5 + 0.5 * sin(uTime * 0.55 + aSeed * 50.0));
          float beat = sin(uTime * (6.0 + aSeed * 2.0) + aSeed * 20.0) * run;
          float w = abs(position.z);
          float lift = w * (0.16 + 0.5 * beat) + max(w - 0.42, 0.0) * (-0.42 + 0.35 * beat);
          float slope = (0.16 + 0.5 * beat) * sign(position.z);
          vec3 f = uHeading;
          vec3 side = vec3(-f.z, 0.0, f.x);
          float bank = 0.3 * sin(uTime * 0.3 + aSeed * 30.0);
          vec3 up = normalize(vec3(0.0, 1.0, 0.0) + side * bank);
          side = normalize(cross(f, up));
          vW = aWhere.xyz + (f * position.x + side * position.z + up * (position.y + lift)) * aWhere.w;
          vN = w > 0.06 ? normalize(up - side * slope) : normalize(up * position.y * 14.0 + side * position.z * 14.0 + up * 0.2);
          vTip = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uSun;
        uniform vec3 uSkyFill;
        uniform vec3 uBounce;
        varying vec3 vN;
        varying vec3 vW;
        varying float vTip;
        void main() {
          vec3 n = vN / max(length(vN), 1e-4);
          if (dot(n, cameraPosition - vW) < 0.0) n = -n;
          vec3 c = mix(vec3(0.86), vec3(0.06, 0.07, 0.08), smoothstep(0.78, 0.86, vTip));
          float nl = dot(n, uSunDir);
          c *= uSun * (max(nl, 0.0) + 0.35 * max(-nl, 0.0)) * 0.8 + uSkyFill * (0.5 + 0.5 * n.y) + uBounce * (0.5 - 0.5 * n.y);
          gl_FragColor = vec4(c, 1.0);
        }`,
      side: THREE.DoubleSide,
    }),
  );
  mesh.frustumCulled = false;
  return { mesh, where };
}

// ---------------------------------------------------------------------------------------------

const MOODS = {
  noon: {
    sunAt: [0.72, 0.62, 0.2],
    sun: [1.75, 1.62, 1.4],
    skyFill: [0.16, 0.32, 0.62],
    bounce: [0.52, 0.5, 0.46],
    lit: lin('#fff0d8', 1.06),
    shade: lin('#6a9ade', 0.56),
    under: lin('#e8d6c0', 0.1),
    haze: lin('#a4cdec', 0.8),
    hazeFar: 15000,
    back: lin('#56738c', 0.8),
    glow: [0, 0, 0, 0],
    atmo: { zenith: ['#063c9c', 0.7], horizon: ['#6fb4ea', 0.85], ground: '#8fb6cc', skyCurve: 1.5, sunColor: ['#fff2d8', 1], glow: [0.5, 14, 30, 0.8], horizonGlow: 0.1 },
    land: ['#5f8a3a', '#a9b45c', '#cdb573', '#1c6b8c'],
    cirrus: 0.6,
    post: { exposure: 0.95, bloom: [0.1, 0.6, 1.1], vignette: 0.22, grade: { contrast: 1.07, saturation: 1.16, gain: [1, 0.995, 0.98] } },
  },
  pastel: {
    sunAt: [0.74, 0.4, 0.42],
    sun: [1.55, 1.2, 0.98],
    skyFill: [0.34, 0.52, 0.56],
    bounce: [0.62, 0.46, 0.42],
    lit: lin('#ffcfae', 1.12),
    shade: lin('#6cc4c4', 0.58),
    under: lin('#ff9f92', 0.2),
    haze: lin('#ffd6c4', 0.98),
    hazeFar: 11000,
    back: lin('#5a7488', 0.85),
    glow: [0, 0, 0, 0],
    atmo: { zenith: ['#2fb4ac', 0.8], horizon: ['#ffc9b0', 1.0], ground: '#d9c0b0', skyCurve: 0.72, sunColor: ['#ffd2a8', 1], glow: [0.6, 8, 26, 0.9], horizonGlow: 0.25 },
    land: ['#4f9c74', '#9cc486', '#e8b48c', '#3fa7a6'],
    cirrus: 0.7,
    post: { exposure: 1.02, bloom: [0.12, 0.7, 1.05], vignette: 0.2, grade: { contrast: 1.06, saturation: 1.24, gain: [1, 0.995, 0.99] } },
  },
  rain: {
    sunAt: [-0.74, 0.42, 0.52],
    sun: [1.35, 1.3, 1.2],
    skyFill: [0.36, 0.44, 0.54],
    bounce: [0.42, 0.44, 0.46],
    lit: lin('#fff0dc', 0.95),
    shade: lin('#7290b8', 0.44),
    under: lin('#c8ccd4', 0.08),
    haze: lin('#bccdd8', 0.72),
    hazeFar: 9500,
    back: lin('#44586a', 0.62),
    glow: [0, 0, 0, 0],
    atmo: { zenith: ['#2c6aa8', 0.62], horizon: ['#aac8d8', 0.78], ground: '#93a8ac', skyCurve: 1.3, sunColor: ['#fff4e0', 1], glow: [0.3, 10, 20, 0.8], horizonGlow: 0.1 },
    land: ['#4c8048', '#8da765', '#b0a878', '#4a7d8c'],
    cirrus: 0.55,
    rainbow: 0.42,
    post: { exposure: 0.95, bloom: [0.1, 0.7, 1.05], vignette: 0.24, grade: { contrast: 1.09, saturation: 1.2 } },
  },
  night: {
    sunAt: [0.5, 0.6, 0.35],
    sun: [0.3, 0.38, 0.52],
    skyFill: [0.03, 0.06, 0.13],
    bounce: [0.05, 0.08, 0.13],
    lit: lin('#b4cdf0', 0.36),
    shade: lin('#1c3a78', 0.26),
    under: lin('#4060a0', 0.06),
    haze: lin('#22406e', 0.62),
    hazeFar: 11000,
    back: lin('#466a90', 0.62),
    glow: [0.16, 0.85, 1.0, 1.25],
    atmo: { zenith: ['#071434', 0.6], horizon: ['#28497c', 0.62], ground: '#0c1a30', skyCurve: 1.6, sunColor: ['#a8c4f0', 0.3], glow: [0.2, 10, 0, 0.5], horizonGlow: 0.05, stars: 0.7, milkyWay: 1.0 },
    land: ['#24405a', '#34506a', '#40586c', '#0c2a48'],
    cirrus: 0.15,
    post: { exposure: 1.25, bloom: [0.34, 0.7, 0.8], vignette: 0.32, grade: { contrast: 1.08, saturation: 1.12 } },
  },
};

export default {
  id: 'cloud-whales',
  title: 'Cloud Whales',
  subtitle: 'A pod on its long way south, three kilometres up',
  swatch: ['#2f7fd0', '#f4ead8'],
  seed: 2,
  build({ scene, atmo, rng, renderer, camera, addUpdater }) {
    const P = MOODS[rng.pick(['noon', 'pastel', 'rain', 'night'])];
    const dir = rng.sign(); // swimming to the right or to the left
    const sunDir = new THREE.Vector3(P.sunAt[0] * dir, P.sunAt[1], P.sunAt[2]).normalize();
    atmo.set({ ...P.atmo, sunDir, fog: { density: 0 } });

    const speed = 15;
    const course = new THREE.Vector3(dir * Math.cos(0.32), 0, Math.sin(0.32));
    const stream = new THREE.Vector3();
    const shared = {
      uTime: atmo.uniforms.uTime,
      uSunDir: atmo.uniforms.uSunDir,
      uLit: { value: new THREE.Vector3(...P.lit) },
      uShadeCol: { value: new THREE.Vector3(...P.shade) },
      uUnder: { value: new THREE.Vector3(...P.under) },
      uHaze: { value: new THREE.Vector3(...P.haze) },
      uHazeFar: { value: P.hazeFar },
      uSun: { value: new THREE.Vector3(...P.sun) },
      uSkyFill: { value: new THREE.Vector3(...P.skyFill) },
      uBounce: { value: new THREE.Vector3(...P.bounce) },
      uHeading: { value: course },
      uStream: { value: stream },
    };
    const land = P.land.map((h) => ({ value: new THREE.Color(h) }));
    scene.add(
      createDome(atmo, P, {
        ...shared,
        uLandA: land[0],
        uLandB: land[1],
        uLandC: land[2],
        uSea: land[3],
        uRainbow: { value: P.rainbow ?? 0 },
        uCirrus: { value: P.cirrus },
      }),
    );

    // Clouds. Each lane is a straight line along the course; a card runs down it and, once well out
    // of view, comes round again as another cloud.
    const atlas = bakeClouds(renderer, rng, sunDir);
    const narrow = 1 - clamp((camera.aspect - 0.45) / 1.1, 0, 1);
    const TILES = { tower: [0, 3], bank: [1, 4], twin: [2, 5] };
    const cards = [];
    const lane = (n, depth, y, size, kinds) => {
      const turn = rng.next();
      for (let i = 0; i < n; i++) {
        const D = rng.range(...depth);
        const big = rng.range(...size);
        const period = 2.6 * D + big * 2.6;
        cards.push({ D, y: rng.range(...y), size: big, period, start: period * ((i + turn + rng.range(-0.2, 0.2)) / n), kinds, seed: rng.range(0, 1000) });
      }
    };
    lane(8, [7600, 9800], [-250, 150], [1300, 2100], ['tower', 'twin', 'bank']);
    lane(5, [3400, 5200], [-260, 60], [1150, 1700], ['tower', 'twin', 'tower']);
    lane(3, [1700, 2500], [-420, -240], [620, 860], ['tower', 'twin', 'bank']);
    lane(5, [1100, 2100], [-760, -560], [420, 640], ['bank', 'twin', 'bank']);

    // The breaching whale has its own cloud: one card behind it and one in front.
    const span = lerp(1, 0.55, narrow);
    const nest = { D: 720, period: 2.6 * 720 + 1300, from: 240 * span, to: 800 * span };
    nest.start = nest.from + 0.42 * (nest.to - nest.from) - speed * 6 + nest.period * 0.42;
    cards.push({ ...nest, D: 820, y: -120, size: 400, kinds: ['tower'], seed: 11 });
    cards.push({ ...nest, D: 640, y: -170, size: 330, kinds: ['bank'], seed: 23 });

    const clouds = createCards(atlas.texture, shared, cards.length);
    clouds.mesh.renderOrder = 1;
    clouds.mesh.dispose = () => atlas.dispose();
    scene.add(clouds.mesh);

    // The pod
    const heads = [];
    const whale = (o) => heads.push({ phase: rng.range(0, 6.3), rate: 0.62, sway: rng.range(0, 6.3), yaw: 0.42, gain: 1, wander: 5, ...o });
    const far = lerp(1, 1.95, narrow);
    whale({ size: 112, at: [-12 * dir * (1 - narrow), 9 + 26 * narrow, -152 * far], yaw: lerp(0.42, 0.75, narrow), rate: 0.6, phase: 0.2, lean: 0.14 });
    whale({ size: 41, at: [-31 * dir * (1 - 0.4 * narrow), -24 - 16 * narrow, -110 * far], yaw: lerp(0.42, 0.7, narrow), rate: 0.95, phase: 3.0, wander: 4 });
    whale({ size: 104, at: [150 * dir * (1 - 0.5 * narrow), 92, -380 * far], yaw: 0.3, rate: 0.55, wander: 10 });
    whale({ size: 98, at: [-250 * dir * (1 - 0.6 * narrow), 150, -640 * far], yaw: 0.5, rate: 0.55, wander: 14 });
    whale({ size: 110, at: [330 * dir * (1 - 0.6 * narrow), -20, -960], yaw: 0.35, rate: 0.5, wander: 16 });
    whale({ size: 60, at: [285 * dir * (1 - 0.6 * narrow), -62, -930], yaw: 0.35, rate: 0.8, wander: 12 });
    whale({ size: 105, at: [60 * dir, 330, -1500], yaw: 0.4, rate: 0.5, wander: 20 });
    const diver = heads.length;
    whale({ size: 175, at: [0, 0, 0], rate: 0.7, gain: 1.15 });
    const pod = createPod(atmo, rng, heads.length, P);
    pod.material.uniforms.uStream.value = stream;
    scene.add(pod.mesh);

    const ribbons = createRibbons(shared, 4);
    ribbons.mesh.renderOrder = 3;
    scene.add(ribbons.mesh);
    const PUFFS = 46;
    const WISPS = 5;
    const puffs = createPuffs(shared, PUFFS + WISPS);
    puffs.mesh.renderOrder = 2;
    scene.add(puffs.mesh);
    const puffSeed = Array.from({ length: PUFFS + WISPS }, () => [rng.next(), rng.next(), rng.next()]);

    const gulls = createGulls(shared, rng, 26);
    scene.add(gulls.mesh);
    const flock = Array.from({ length: 26 }, (_, i) => {
      const near = i < 9;
      return { at: near ? [rng.range(-46, 60) * dir, rng.range(16, 44), rng.range(-150, -108)] : [rng.range(-150, 190) * dir, rng.range(-60, 90), rng.range(-420, -190)], k: rng.range(0, 6.3), size: rng.range(2.0, 2.9) };
    });

    // Where the nest cloud is along its lane at time t, and how far its whale has got (0..1)
    const mod = (a, b) => ((a % b) + b) % b;
    const along = (t) => mod(nest.start + speed * t, nest.period) - nest.period * 0.42;
    const progress = (t) => (along(t) - nest.from) / (nest.to - nest.from);
    const nestAt = (t, out) => out.set(0, 0, -nest.D).addScaledVector(course, -along(t));
    const diverAt = (t, out) => {
      const q = progress(t);
      nestAt(t, out).addScaledVector(course, lerp(-150, 170, q));
      out.y = -250 + 330 * Math.sin(Math.PI * clamp(q, 0, 1)) - (q < 0 || q > 1 ? 500 : 0);
      return out;
    };

    const v = new THREE.Vector3();
    const w = new THREE.Vector3();
    const poses = heads.map(() => ({ pos: new THREE.Vector3(), m: new THREE.Matrix4(), beat: 0, gain: 1 }));
    const turnTo = (yaw) => (dir > 0 ? -yaw : Math.PI + yaw);
    const beatOf = (h, t) => h.phase + h.rate * 0.72 * t + 0.5 * Math.sin(t * 0.11 + h.sway);
    const placeOf = (h, t, out) => out.set(h.at[0] + h.wander * 1.5 * Math.sin(t * 0.047 + h.sway), h.at[1] + h.wander * Math.sin(t * 0.061 + h.sway * 2), h.at[2] + h.wander * 1.2 * Math.sin(t * 0.039 + h.sway * 3));

    const order = cards.map((_, i) => i);
    const tip = new THREE.Vector3();
    addUpdater((t) => {
      stream.copy(course).multiplyScalar(-speed * t);

      for (const c of cards) {
        const run = c.start + speed * t;
        const lap = Math.floor(run / c.period);
        const o = run - lap * c.period - c.period * (c.from === undefined ? 0.4 : 0.42);
        const h = mod(Math.sin(lap * 12.9898 + c.seed) * 43758.5453, 1);
        c.x = -course.x * o;
        c.z = -c.D - course.z * o;
        c.tile = TILES[c.kinds[Math.floor(h * c.kinds.length)]][Math.floor(h * 97) % 2];
        c.big = c.size * (c.from === undefined ? 0.86 + 0.28 * mod(h * 31, 1) : 1);
        c.shift = c.from === undefined ? (mod(h * 57, 1) - 0.5) * c.size * 0.15 : 0;
        c.key = c.seed + lap * 3.7;
      }
      order.sort((a, b) => cards[a].z - cards[b].z);
      order.forEach((k, i) => {
        const c = cards[k];
        clouds.where.setXYZW(i, c.x, c.y + c.shift, c.z, c.big);
        clouds.info.setXYZW(i, c.tile % COLS, Math.floor(c.tile / COLS), c.key % 60, 1);
      });
      clouds.where.needsUpdate = true;
      clouds.info.needsUpdate = true;

      heads.forEach((h, i) => {
        const pose = poses[i];
        const tail = h.phase * 2 + h.rate * 1.25 * t;
        const beat = beatOf(h, t);
        if (i === diver) {
          const q = progress(t);
          diverAt(t, pose.pos);
          diverAt(t + 0.4, v);
          diverAt(t - 0.4, w);
          v.sub(w).addScaledVector(course, speed * 0.8);
          const pitch = q > 0.01 && q < 0.99 ? Math.atan2(v.y, Math.hypot(v.x, v.z)) : 0;
          pose.m.copy(pod.set(i, pose.pos, h.size, turnTo(0.34), pitch * 0.95, dir * 0.35 * Math.sin(q * 5), tail * 1.5, h.gain, beat * 1.6, 1.2));
        } else {
          placeOf(h, t, pose.pos);
          const climb = 0.06 * Math.cos(t * 0.061 + h.sway * 2);
          const lean = dir * (h.lean ?? 0) + 0.12 * Math.sin(t * 0.053 + h.sway);
          pose.m.copy(pod.set(i, pose.pos, h.size, turnTo(h.yaw + 0.07 * Math.cos(t * 0.047 + h.sway)), climb, lean, tail, h.gain, beat, 1));
        }
      });
      pod.done();

      // Ribbons remember where the flipper tips were; the air then falls behind.
      [0, diver].forEach((k, j) => {
        const h = heads[k];
        const last = k === diver ? 9 : 7;
        for (const side of [-1, 1]) {
          ribbons.draw(
            j * 2 + (side + 1) / 2,
            (age) => {
              const back = age * last;
              const local = flipTip(k === diver ? beatOf(h, t - back) * 1.6 : beatOf(h, t - back), 1, side);
              tip.fromArray(local).applyMatrix4(poses[k].m).sub(poses[k].pos);
              if (k === diver) diverAt(t - back, v);
              else placeOf(h, t - back, v);
              return { x: tip.x + v.x - course.x * speed * back * (k === diver ? 0.4 : 1), y: tip.y + v.y, z: tip.z + v.z - course.z * speed * back };
            },
            h.size * (k === diver ? 0.014 : 0.006),
            k === diver ? 0.4 * smoothstep(0.05, 0.25, progress(t)) * (1 - smoothstep(0.85, 1, progress(t))) : 0.34,
          );
        }
      });

      // Vapour torn off the cloud by the breaching whale
      for (let i = 0; i < PUFFS; i++) {
        const [a, b, c] = puffSeed[i];
        const life = 11 + 5 * b;
        const age = mod(t + a * life, life);
        const born = t - age;
        const q = progress(born);
        const on = q > 0.03 && q < 0.97 ? 1 : 0;
        diverAt(born, v);
        const drift = nestAt(t, w).x - nestAt(born, tip).x;
        const k = age / life;
        const behind = (c - 0.85) * 100;
        puffs.where.setXYZW(i, v.x + drift + course.x * behind, v.y + (b - 0.6) * 34 - 12 * k * k - 22, v.z + (a - 0.3) * 30, 15 + 44 * Math.sqrt(k));
        puffs.info.setXYZ(i, on * 0.75 * smoothstep(0, 0.12, k) * (1 - k) * (1 - k * 0.4), a * 50 + i, 1.3);
      }
      // thin mist drifting back through the pod
      for (let i = 0; i < WISPS; i++) {
        const [a, b, c] = puffSeed[PUFFS + i];
        const D = 135 + 60 * b;
        const len = 460 * far;
        const o = mod(((i + a * 0.6) / WISPS) * len + speed * 1.15 * t, len) - len * 0.42;
        puffs.where.setXYZW(PUFFS + i, -course.x * o, -30 + 62 * c, -D * far - course.z * o, 26 + 16 * a);
        puffs.info.setXYZ(PUFFS + i, 0.13 * smoothstep(-0.42, -0.3, o / len) * (1 - smoothstep(0.42, 0.55, o / len)), a * 90, 2.4);
      }
      puffs.where.needsUpdate = true;
      puffs.info.needsUpdate = true;

      flock.forEach((f, i) => {
        gulls.where.setXYZW(i, f.at[0] * (1 - 0.45 * narrow) + 12 * Math.sin(t * 0.09 + f.k), f.at[1] + 6 * Math.sin(t * 0.13 + f.k * 2), f.at[2] * far + 8 * Math.sin(t * 0.07 + f.k * 3), f.size);
      });
      gulls.where.needsUpdate = true;
    });

    return {
      post: P.post,
      cameraAt(t, pos, target) {
        pos.set(13 * Math.sin(t * 0.031), 2 + 7 * Math.sin(t * 0.023 + 0.6), 8 * Math.sin(t * 0.019));
        target.set(6 * Math.sin(t * 0.026 + 2), 9 + 8 * Math.sin(t * 0.021 + 4.2), -152);
      },
    };
  },
};
