import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ATMO_GLSL, NOISE_GLSL } from '../atmosphere.js';
import { createBirds } from '../birds.js';
import { builder } from '../builder.js';
import { clamp, fbm2, lerp, lin, ridged2, smoothstep } from '../util.js';

// A sea turtle the size of an island, with a forest, a white village and a harbour on its back,
// swimming slowly through clear warm water. The turtle stays put and faces +x: the sea slides past it.
//
// The first half of this file is a small kit (one baked shadow map, leafy clumps, heaped clouds, smooth
// organic shapes) that the other dream places of this set use too.

export const LITE = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

// ------------------------------------------------------------------------------------------------ kit

// Shadows for scenes whose light does not move: everything solid is drawn once, at load, as seen from
// the light, into a depth texture. Materials that move their vertices bring userData.depth.
export function bakeSunMap(renderer, scene, objects, L, center, radius, res = LITE ? 1536 : 2048) {
  const cam = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 1, radius * 6);
  cam.position.copy(center).addScaledVector(L, radius * 3);
  cam.lookAt(center);
  cam.updateMatrixWorld();
  const depth = new THREE.DepthTexture(res, res, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  const rt = new THREE.WebGLRenderTarget(res, res, { depthTexture: depth });
  const plain = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const stage = new THREE.Scene();
  const kept = objects.map((o) => o.parent);
  objects.forEach((o) => stage.add(o));
  const swap = [];
  stage.traverse((o) => { if (o.isMesh) { swap.push([o, o.material]); o.material = o.userData.depth ?? plain; } });
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(stage, cam);
  renderer.setRenderTarget(before);
  swap.forEach(([o, m]) => { if (o.userData.depth) o.userData.depth.dispose(); o.material = m; });
  plain.dispose();
  objects.forEach((o, i) => (kept[i] ?? scene).add(o));
  const keep = new THREE.Object3D();
  keep.dispose = () => { rt.dispose(); depth.dispose(); };
  scene.add(keep);
  return {
    uSunMap: { value: depth },
    uSunMat: { value: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse) },
    uSunStep: { value: new THREE.Vector2(1 / res, (radius * 2) / res) },
  };
}

// The light every solid thing here is under: sun with the baked shadows, sky, and light thrown back up.
export const LIT_GLSL = /* glsl */ `
  uniform vec3 uSunLight; uniform vec3 uSkyLight; uniform vec3 uBounce;
  uniform highp sampler2DShadow uSunMap; uniform mat4 uSunMat; uniform vec2 uSunStep;
  float sunMap(vec3 w, vec3 n) {
    vec4 c = uSunMat * vec4(w + n * uSunStep.y * 1.6 + uSunDir * uSunStep.y * 1.2, 1.0);
    vec3 q = c.xyz * 0.5 + 0.5;
    vec2 e = abs(q.xy - 0.5);
    if (max(e.x, e.y) > 0.495 || q.z > 0.999) return 1.0;
    float r = uSunStep.x;
    float s = textureLod(uSunMap, vec3(q.xy + vec2(-0.9, -0.35) * r, q.z), 0.0) + textureLod(uSunMap, vec3(q.xy + vec2(0.35, -0.9) * r, q.z), 0.0)
            + textureLod(uSunMap, vec3(q.xy + vec2(0.9, 0.35) * r, q.z), 0.0) + textureLod(uSunMap, vec3(q.xy + vec2(-0.35, 0.9) * r, q.z), 0.0);
    return s * 0.25;
  }
  vec3 litBy(vec3 alb, vec3 n, float sun, float ao) {
    return alb * (uSunLight * max(dot(n, uSunDir), 0.0) * sun + uSkyLight * (0.62 + 0.38 * n.y) * ao + uBounce * (0.55 - 0.45 * n.y) * ao);
  }
  vec3 safeN(vec3 n) { return n / max(length(n), 1e-4); }
`;

export function litUniforms(M, map) {
  return {
    ...map,
    uSunLight: { value: new THREE.Color(...lin(M.sun, M.sunK)) },
    uSkyLight: { value: new THREE.Color(...lin(M.sky, M.skyK)) },
    uBounce: { value: new THREE.Color(...lin(M.bounce, M.bounceK)) },
  };
}

// Leaves by the clump: each is one card that always faces us, shaded as part of the round crown it
// belongs to. list: [{ p: [x, y, z], s: size, n: [x, y, z] outward, ao, c: [r, g, b] }]
export function leafClumps(atmo, lights, list, { sway = 0.25, glow = 0.35, ragged = 0.9, fine = 1 } = {}) {
  const n = list.length;
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const P = new Float32Array(n * 4), N = new Float32Array(n * 4), C = new Float32Array(n * 3);
  list.forEach((o, i) => { P.set(o.p, i * 4); P[i * 4 + 3] = o.s; N.set(o.n, i * 4); N[i * 4 + 3] = o.ao ?? 1; C.set(o.c, i * 3); });
  g.setAttribute('aP', new THREE.InstancedBufferAttribute(P, 4));
  g.setAttribute('aN', new THREE.InstancedBufferAttribute(N, 4));
  g.setAttribute('aC', new THREE.InstancedBufferAttribute(C, 3));
  g.instanceCount = n;
  const vs = (depth) => /* glsl */ `
    attribute vec4 aP; attribute vec4 aN; attribute vec3 aC; uniform float uTime; uniform float uSway;
    varying vec2 vQ; varying vec4 vN; varying vec3 vC; varying vec3 vW; varying vec3 vView; varying float vSeed; varying vec3 vR; varying vec3 vU;
    void main() {
      vQ = position.xy; vN = aN; vC = aC;
      vSeed = fract(aP.x * 0.137 + aP.z * 0.313 + aP.y * 0.071);
      vec3 c = aP.xyz;
      ${depth ? '' : 'c.xz += uSway * (sin(uTime * 0.9 + aP.x * 0.05 + vSeed * 4.0) * 0.7 + sin(uTime * 2.1 + aP.z * 0.07) * 0.3) * vec2(1.0, 0.5);'}
      vR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      vU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
      vW = c + (vR * position.x + vU * position.y) * aP.w;
      vec4 mv = viewMatrix * vec4(vW, 1.0);
      vView = mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`;
  const shape = /* glsl */ `
    varying vec2 vQ; varying vec4 vN; varying vec3 vC; varying vec3 vW; varying vec3 vView; varying float vSeed; varying vec3 vR; varying vec3 vU;
    float leafy(out float n) {
      vec2 k = vQ * ${(3.4 * fine).toFixed(2)} + vSeed * 57.0;
      n = dsNoise(k) * 0.55 + dsNoise(k * 2.3 + 7.0) * 0.45;
      return 0.86 - length(vQ) + (n - 0.5) * ${ragged.toFixed(2)};
    }`;
  const uniforms = { ...atmo.uniforms, ...lights, uSway: { value: sway }, uLeafGlow: { value: glow } };
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'LeafClumps',
    uniforms,
    vertexShader: vs(false),
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + shape + /* glsl */ `
      uniform float uLeafGlow;
      void main() {
        float n;
        float s = leafy(n);
        float px = max(fwidth(vQ.x) + fwidth(vQ.y), 1e-4);
        float cover = clamp(s / (px * 1.2) + 0.5, 0.0, 1.0);
        if (cover < 0.1) discard;
        vec3 back = cross(vR, vU);
        float z = sqrt(max(1.0 - dot(vQ, vQ), 0.0));
        vec3 N = safeN(vN.xyz * 1.1 + (vR * vQ.x + vU * vQ.y) * 0.75 + back * z * 0.35 + vec3(0.0, 0.12, 0.0));
        float sun = sunMap(vW, N * 1.5);
        float tone = mix(0.45, 1.45, smoothstep(0.2, 0.8, n)) * (0.82 + 0.25 * vQ.y);
        float ao = vN.w * (0.7 + 0.3 * vQ.y);
        vec3 alb = vC * tone;
        vec3 col = litBy(alb, N, sun, max(ao, 0.05));
        // light that comes through the leaves
        vec3 V = vView / max(length(vView), 1e-3);
        float through = max(dot((vec4(V, 0.0) * viewMatrix).xyz, uSunDir), 0.0);
        col += alb * vec3(1.15, 1.05, 0.5) * uSunLight * uLeafGlow * (0.18 + through * through) * mix(sun, 1.0, 0.25) * vN.w;
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), cover);
      }`,
    alphaToCoverage: true,
  }));
  mesh.userData.depth = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: vs(true),
    fragmentShader: NOISE_GLSL + shape + 'void main() { float n; if (leafy(n) < 0.0) discard; gl_FragColor = vec4(1.0); }',
  });
  mesh.frustumCulled = false;
  return mesh;
}

// A broadleaf tree as clumps: a round crown `r` wide sitting on a trunk `h` tall.
export function clumpTree(rng, out, x, y, z, h, r, color, { count = 8, tall = 0.8, tip = null } = {}) {
  const cy = y + h;
  for (let i = 0; i < count; i++) {
    const a = i * 2.399 + rng.range(-0.4, 0.4), up = i === 0 ? 1 : 1 - (1.75 * (i + 0.3)) / count;
    const f = Math.sqrt(Math.max(0, 1 - up * up));
    const n = [Math.cos(a) * f, up, Math.sin(a) * f];
    const j = rng.range(0.82, 1.18), k = tip && up > 0.1 ? rng.next() * 0.7 : 0;
    out.push({
      p: [x + n[0] * r * 0.62, cy + n[1] * r * 0.62 * tall, z + n[2] * r * 0.62], s: r * rng.range(0.52, 0.7), n,
      ao: lerp(0.35, 1, smoothstep(-0.8, 0.7, up)), c: color.map((v, q) => (k ? lerp(v, tip[q], k) : v) * j),
    });
  }
}

// Solid things made with builder(): colour, kind and glow per corner, one shader. `surface` is GLSL that
// may change alb (vec3), N, gloss and glow, knowing kind, vO, vW and px.
export function litSolid(atmo, lights, geometry, { surface = '', pars = '', uniforms = {}, vertex = '', vertexPars = '', finish = '', side = THREE.FrontSide, name = 'LitSolid' } = {}) {
  return new THREE.Mesh(geometry ?? new THREE.BufferGeometry(), new THREE.ShaderMaterial({
    name,
    uniforms: { ...atmo.uniforms, ...lights, ...uniforms },
    side,
    vertexShader: /* glsl */ `
      attribute vec3 color; attribute vec2 aInfo; uniform float uTime;
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      ${vertexPars}
      void main() {
        vCol = color; vInfo = aInfo; vO = position;
        vec3 p = position; vec3 n = normal;
        ${vertex}
        vec4 w = vec4(p, 1.0);
        #ifdef USE_INSTANCING
          w = instanceMatrix * w; n = mat3(instanceMatrix) * n;
        #endif
        w = modelMatrix * w;
        vN = mat3(modelMatrix) * n;
        vW = w.xyz;
        vec4 mv = viewMatrix * w;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + pars + /* glsl */ `
      varying vec3 vCol; varying vec2 vInfo; varying vec3 vN; varying vec3 vO; varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 N = safeN(vN);
        ${side === THREE.DoubleSide ? 'if (!gl_FrontFacing) N = -N;' : ''}
        vec3 alb = max(vCol, 0.0);
        float kind = vInfo.x;
        float px = max(length(fwidth(vO)), 1e-4);
        float gloss = 0.0; float ao = 1.0; vec3 glow = vec3(0.0);
        vec3 V = safeN(vW - cameraPosition);
        ${surface}
        float sun = sunMap(vW, N);
        vec3 col = litBy(alb, N, sun, ao);
        if (gloss > 0.0) {
          vec3 R = reflect(V, N);
          float f = 0.04 + 0.96 * pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 5.0);
          col += (atmoBase(vec3(R.x, abs(R.y) + 0.02, R.z)) * f * 0.8 + uSunLight * sun * pow(max(dot(R, uSunDir), 0.0), 40.0) * 0.4) * gloss;
        }
        col += glow;
        ${finish || 'gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);'}
      }`,
  }));
}

// Heaped summer clouds all round the horizon. They are worked out once, at load, as thousands of round
// billows into one wide picture: r how much sun, g how open to the sky, b thin bright edge, a cover.
export function cumulusRing(atmo, renderer, scene, { L, rng, low = 40, high = 1900, radius = 7000, cover = 0.7, lit, shade, haze = 0.5, width = LITE ? 2048 : 3072, scale = 1, layers = 3 }) {
  const height = Math.round((width * (high - low)) / (6.28318 * radius) / 8) * 8;
  const rt = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping });
  const aspect = (6.28318 * radius) / (high - low);
  const bake = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { uL: { value: L }, uSeed: { value: rng.range(0, 50) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: NOISE_GLSL + /* glsl */ `
      uniform vec3 uL; uniform float uSeed; varying vec2 vUv;
      const float ASPECT = ${aspect.toFixed(4)};
      // the nearest billow at q: xyz its normal, w its height towards us
      vec4 heap(vec2 q, float cells, float base, float tall, float salt, out float edge) {
        vec4 best = vec4(0.0, 0.0, 1.0, -9.0);
        edge = -9.0;
        float cw = ASPECT / cells;
        float ci = floor(q.x / cw);
        for (int c = -1; c <= 1; c++) {
          float id = mod(ci + float(c) + cells, cells);
          float h0 = dsHash12(vec2(id + salt, uSeed));
          if (h0 > ${cover.toFixed(2)}) continue;
          float h1 = dsHash12(vec2(id + salt + 31.0, uSeed));
          vec2 o = vec2((ci + float(c) + 0.3 + 0.4 * h1) * cw, base);
          float t0 = tall * (0.45 + 0.9 * h0 / ${cover.toFixed(2)});
          float w = min(cw * 0.75, t0 * (0.9 + 0.7 * h1));
          float t = tall * (0.45 + 0.9 * h0 / ${cover.toFixed(2)});
          for (int i = 0; i < 16; i++) {
            float fi = float(i);
            vec3 r = dsHash33(vec3(id + salt, fi, uSeed));
            float x = (r.x * 2.0 - 1.0);
            float top = t * pow(max(1.0 - x * x, 0.0), 0.8);
            float y = r.y * top;
            float rad = mix(0.4, 0.17, y / max(t, 1e-3)) * t * (0.65 + 0.6 * r.z);
            vec2 d = q - o - vec2(x * w * (1.0 - 0.4 * y / max(t, 1e-3)), y);
            float s = 1.0 - length(d) / rad;
            edge = max(edge, s * rad);
            if (s > 0.0) {
              float z = sqrt(max(rad * rad - dot(d, d), 0.0));
              float zz = z + (r.z - 0.5) * 0.1 * t;
              if (zz > best.w) best = vec4(vec3(d, z) / rad, zz);
            }
          }
        }
        return best;
      }
      void main() {
        float ang = vUv.x * 6.2831853;
        // the light in the frame of the picture at this heading: x along it, y up, z towards us
        vec3 l = vec3(-uL.x * sin(ang) + uL.z * cos(ang), uL.y, -(uL.x * cos(ang) + uL.z * sin(ang)));
        vec2 p = vec2(vUv.x * ASPECT, vUv.y);
        vec4 acc = vec4(0.0);
        for (int k = 0; k < ${layers}; k++) {
          float fk = float(k);
          float cells = floor(mix(${(9 / scale).toFixed(1)}, ${(30 / scale).toFixed(1)}, fk / ${Math.max(1, layers - 1).toFixed(1)}));
          float tall = mix(0.5, 0.15, fk / ${Math.max(1, layers - 1).toFixed(1)});
          float base = mix(0.2, 0.05, fk / ${Math.max(1, layers - 1).toFixed(1)});
          vec2 e;
          // billows on billows: bend the picture by finer and finer cauliflower
          vec2 q = p;
          float f = 7.0 / tall * 0.5;
          float puff = 0.0;
          for (int i = 0; i < 4; i++) {
            float n = 1.0 - abs(dsNoise(p * f + fk * 17.0 + uSeed) * 2.0 - 1.0);
            float m = 1.0 - abs(dsNoise(p * f + fk * 17.0 + uSeed + 40.0) * 2.0 - 1.0);
            q += (vec2(n, m) - 0.5) * 0.42 / f;
            puff += (n + m - 1.0) / float(i + 2);
            f *= 2.1;
          }
          float edge;
          vec4 b = heap(q, cells, base, tall, fk * 91.0, edge);
          float under = smoothstep(base - 0.03, base + 0.02, p.y + (puff) * 0.01);
          float a = smoothstep(-0.004, 0.012, edge) * under;
          if (a <= 0.0) continue;
          vec3 n = b.xyz + vec3(0.0, 0.0, 0.25);
          n /= max(length(n), 1e-4);
          float up = clamp((p.y - base) / tall, 0.0, 1.0);
          float sun = clamp(dot(n, l) * 0.8 + 0.28 + puff * 0.22, 0.0, 1.0) * mix(0.45, 1.0, up);
          float open = clamp(0.35 + 0.5 * n.y + 0.45 * up + puff * 0.18, 0.0, 1.0);
          float rim = 1.0 - smoothstep(0.0, 0.03 * tall / 0.4, edge);
          vec4 me = vec4(sun, open, rim, 1.0) * a;
          acc += me * (1.0 - acc.a);
        }
        gl_FragColor = vec4(acc.a > 0.0 ? acc.rgb / max(acc.a, 1e-3) : vec3(0.5, 0.5, 0.0), acc.a);
      }`,
    depthTest: false,
  }));
  const before = renderer.getRenderTarget();
  const tone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(rt);
  bake.render(renderer);
  renderer.setRenderTarget(before);
  renderer.toneMapping = tone;
  bake.material.dispose();
  bake.dispose();
  const g = new THREE.CylinderGeometry(radius, radius, high - low, 96, 1, true);
  g.translate(0, (high + low) / 2, 0);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'CumulusRing',
    uniforms: { ...atmo.uniforms, uCloud: { value: rt.texture }, uLit: { value: new THREE.Color(...lit) }, uShade: { value: new THREE.Color(...shade) }, uHaze: { value: haze } },
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    vertexShader: `varying vec3 vP; uniform float uTime;
      void main() { vP = position; vec4 mv = viewMatrix * vec4(position + vec3(cameraPosition.x, 0.0, cameraPosition.z), 1.0); gl_Position = projectionMatrix * mv; gl_Position.z = gl_Position.w * 0.99999; }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + /* glsl */ `
      uniform sampler2D uCloud; uniform vec3 uLit; uniform vec3 uShade; uniform float uHaze; varying vec3 vP;
      void main() {
        float a = atan(vP.z, vP.x) / 6.2831853;
        vec2 uv = vec2(a + uTime * 0.00012, (vP.y - ${low.toFixed(1)}) / ${(high - low).toFixed(1)});
        // the seam where the heading wraps would otherwise read the smallest mip
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        dx.x -= floor(dx.x + 0.5); dy.x -= floor(dy.x + 0.5);
        vec4 c = textureGrad(uCloud, uv, dx, dy);
        if (c.a < 0.004) discard;
        vec3 rd = vP / max(length(vP), 1.0);
        float sd = max(dot(normalize(vP - vec3(0.0, cameraPosition.y, 0.0)), uSunDir), 0.0);
        vec3 col = uShade * (0.45 + 0.8 * c.g) + uLit * c.r;
        col += uSunColor * (pow(sd, 12.0) * 0.5 + pow(sd, 90.0) * 1.5) * (0.35 + c.b);
        float low = exp(-max(uv.y, 0.0) * 5.0);
        col = mix(col, atmoBase(normalize(vec3(rd.x, max(rd.y, 0.0) * 0.5 + 0.02, rd.z))), clamp(uHaze * low + 0.08, 0.0, 1.0));
        gl_FragColor = vec4(col, c.a * smoothstep(0.0, 0.05, uv.y) * (1.0 - smoothstep(0.93, 1.0, uv.y)));
      }`,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001;
  const keep = new THREE.Object3D();
  keep.dispose = () => rt.dispose();
  mesh.add(keep);
  return mesh;
}

// Smooth organic shapes: a distance field meshed with surface nets. sdf(x, y, z) < 0 inside.
export function organic(sdf, lo, hi, cell) {
  const n = lo.map((v, i) => Math.ceil((hi[i] - v) / cell) + 1);
  const [nx, ny, nz] = n;
  const f = new Float32Array(nx * ny * nz);
  for (let k = 0, o = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) f[o++] = sdf(lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell);
  const id = new Int32Array(nx * ny * nz).fill(-1);
  const pos = [], idx = [];
  const S = [1, nx, nx * ny];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const o = i + j * nx + k * nx * ny;
    let x = 0, y = 0, z = 0, c = 0;
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, d = (a + 2) % 3;
      for (let q = 0; q < 4; q++) {
        const u = q & 1, v = q >> 1, p0 = o + u * S[b] + v * S[d];
        const A = f[p0], B = f[p0 + S[a]];
        if (A < 0 === B < 0) continue;
        const t = A / (A - B), w = [0, 0, 0];
        w[a] = t; w[b] = u; w[d] = v;
        x += w[0]; y += w[1]; z += w[2]; c++;
      }
    }
    if (!c) continue;
    id[o] = pos.length / 3;
    pos.push(lo[0] + (i + x / c) * cell, lo[1] + (j + y / c) * cell, lo[2] + (k + z / c) * cell);
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const o = i + j * nx + k * nx * ny;
    for (let a = 0; a < 3; a++) {
      const A = f[o], B = f[o + S[a]];
      if (A < 0 === B < 0) continue;
      const b = S[(a + 1) % 3], d = S[(a + 2) % 3];
      const q = [id[o], id[o - b], id[o - b - d], id[o - d]];
      if (q.some((v) => v < 0)) continue;
      if (A < 0) idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      else idx.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
  }
  const nor = new Float32Array(pos.length), e = cell * 0.6;
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
    const g = [sdf(x + e, y, z) - sdf(x - e, y, z), sdf(x, y + e, z) - sdf(x, y - e, z), sdf(x, y, z + e) - sdf(x, y, z - e)];
    const l = Math.hypot(...g) || 1;
    nor.set(g.map((v) => v / l), i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(idx);
  return geo;
}
export const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const ellipsoid = (x, y, z, cx, cy, cz, rx, ry, rz) => {
  const a = (x - cx) / rx, b = (y - cy) / ry, c = (z - cz) / rz, k0 = Math.hypot(a, b, c), k1 = Math.hypot(a / rx, b / ry, c / rz);
  return k1 < 1e-6 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
};
export const capsule = (x, y, z, a, b, ra, rb) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t, z - a[2] - dz * t) - lerp(ra, rb, t);
};

// ------------------------------------------------------------------------------------------ the scene

const MOODS = {
  // a clear morning over a turquoise sea
  morning: {
    L: [0.52, 0.6, -0.76], zenith: '#1f63bd', horizon: '#cfe8f2', ground: '#2a5a70', skyCurve: 0.62, sun: '#fff0d2', sunK: 3.0, sky: '#7fb2f0', skyK: 0.5, bounce: '#7fd0cc', bounceK: 0.18,
    glow: [0.1, 9, 0, 0.8], horizonGlow: 0.0, fog: [0.00016, 0.002, '#c2e2f0', 0.6], cloud: { lit: ['#fff6e8', 1.15], shade: ['#8fb0d8', 0.72], cover: 0.78, haze: 0.55 },
    deep: '#013a66', body: '#0697b0', shallow: '#3ee6d0', absorb: [0.02, 0.0052, 0.0042], foam: 1.0, lamps: 0, exposure: 0.74, bloom: [0.16, 0.5, 1.8], god: 0, grade: { contrast: 1.16, saturation: 1.16, lift: '#020a14', gain: '#fffdf6' },
  },
  // the sun low ahead of the turtle, everything edged with gold
  sunset: {
    L: [0.55, 0.17, 0.7], zenith: '#3a4f9c', horizon: '#ffb27c', ground: '#3c3450', skyCurve: 0.5, sun: '#ffa560', sunK: 4.4, sky: '#98a0dc', skyK: 0.72, bounce: '#e09a88', bounceK: 0.24,
    glow: [0.8, 9, 38, 1.1], horizonGlow: 0.55, fog: [0.00026, 0.002, '#e8a898', 0.5], cloud: { lit: ['#ff9c6a', 1.1], shade: ['#7a6ea8', 0.72], cover: 0.75, haze: 0.6 },
    deep: '#0b2444', body: '#1a6a80', shallow: '#48b8a8', absorb: [0.021, 0.0068, 0.0058], foam: 0.9, lamps: 0.85, exposure: 0.92, bloom: [0.4, 0.6, 1.2], god: 0.3, grade: { contrast: 1.12, saturation: 1.1, lift: '#0c0820', gain: '#fff6ec' },
  },
  // a warm night: moon, lit windows, and the sea glowing wherever the turtle stirs it
  night: {
    L: [-0.46, 0.5, 0.62], zenith: '#071430', horizon: '#274a78', ground: '#081020', skyCurve: 0.6, sun: '#b8d0ff', sunK: 1.5, sky: '#4c74b8', skyK: 0.42, bounce: '#2a8c9c', bounceK: 0.3,
    glow: [0.12, 10, 0, 1], horizonGlow: 0.1, fog: [0.00022, 0.002, '#2c4a78', 0.5], cloud: { lit: ['#8aa8dc', 0.5], shade: ['#1c3058', 0.7], cover: 0.6, haze: 0.5 },
    deep: '#021226', body: '#06354e', shallow: '#1a8c98', absorb: [0.02, 0.007, 0.0055], foam: 0.6, lamps: 1, stars: 1, moon: 1, sparkle: 1, exposure: 1.25, bloom: [0.55, 0.6, 0.85], god: 0, grade: { contrast: 1.1, saturation: 1.12, lift: '#040a1c' },
  },
  // first light, pink and still
  dawn: {
    L: [0.86, 0.24, -0.35], zenith: '#6a8ed0', horizon: '#ffd6cc', ground: '#5a5878', skyCurve: 0.55, sun: '#ffc4a0', sunK: 3.6, sky: '#a4b0f0', skyK: 0.6, bounce: '#e8b4c0', bounceK: 0.24,
    glow: [0.4, 8, 30, 1.0], horizonGlow: 0.4, fog: [0.00028, 0.003, '#f4cfd4', 0.6], cloud: { lit: ['#ffc8b4', 1.05], shade: ['#a49cd0', 0.78], cover: 0.7, haze: 0.7 },
    deep: '#1c4a6c', body: '#4a9cae', shallow: '#8cdcd0', absorb: [0.018, 0.0062, 0.0052], foam: 0.9, lamps: 0.4, exposure: 0.74, bloom: [0.22, 0.6, 1.5], god: 0, grade: { contrast: 1.16, saturation: 1.18, lift: '#080616', gain: '#fffaf6' },
  },
};

const A = 138, B = 108; // half length and half width of the shell
const EDGE = 0.985; // where the sea meets the shell
const NECK = 120; // where the neck leaves the shell
const HEAD = [186, 14, 0];
const YAW = -0.3; // the head looks a little towards us

const shellAt = (r) => -11 + 47 * Math.pow(Math.max(1 - Math.pow(r, 2.6), 0), 0.6);
const FALL = { x: -26, z: -70 }; // where the stream leaves the land

// Everything below the surface goes through this: light dies with depth, and so does the view.
const SEA_GLSL = /* glsl */ `
  uniform vec3 uDeep; uniform vec3 uBody; uniform vec3 uShallow; uniform vec3 uAbsorb; uniform float uSparkle;
  float ellipseGap(vec2 p, vec2 r) { float k = length(p / r); return (k - 1.0) * k / max(length(p / (r * r)), 1e-4); }
  float segGap(vec2 p, vec2 a, vec2 b, float ra, float rb) { vec2 d = b - a; float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0); return length(p - a - d * t) - mix(ra, rb, t); }
  // how far a point of the surface is from the turtle's waterline
  float turtleGap(vec2 p) {
    float s = ellipseGap(p, vec2(${(A * EDGE).toFixed(1)}, ${(B * EDGE).toFixed(1)}));
    float h = min(segGap(p, vec2(${NECK}.0, 0.0), vec2(166.0, -2.0), 24.0, 15.0), segGap(p, vec2(166.0, -2.0), vec2(207.0, -14.0), 15.0, 9.0));
    return min(s, h);
  }
  vec3 seaBody(vec2 p) {
    float near = exp(-max(turtleGap(p), 0.0) / 75.0);
    return mix(uDeep, uBody, 0.35 + 0.65 * near) + uShallow * near * near * 0.28;
  }
  float caustic(vec2 p) {
    p += 1.6 * vec2(dsNoise(p * 0.16 + uTime * 0.14), dsNoise(p * 0.16 + 9.0 - uTime * 0.12));
    float a = abs(dsNoise(p * 0.21 + vec2(uTime * 0.2, 0.0)) - 0.5), b = abs(dsNoise(p * 0.27 + vec2(5.0, -uTime * 0.17)) - 0.5);
    return pow(clamp(1.0 - 3.4 * min(a, b), 0.0, 1.0), 5.0);
  }
  vec3 underSea(vec3 col, vec3 w) {
    float d = max(-w.y, 0.0);
    float path = distance(w, cameraPosition) * d / max(cameraPosition.y + d, 1.0) + d * 0.6;
    vec3 tr = exp(-path * uAbsorb * 1.15);
    return col * tr + seaBody(w.xz) * (1.0 - tr);
  }
`;

export default {
  id: 'turtle-isle',
  title: 'Turtle Isle',
  subtitle: 'An island with a forest, a village and a harbour, swimming slowly through a warm sea',
  swatch: ['#46c8c0', '#f4b27c'],
  seed: 2,

  build({ scene, atmo, rng, noise, renderer, camera, addUpdater }) {
    const M = MOODS[rng.pick(['morning', 'sunset', 'night', 'dawn'])];
    const L = new THREE.Vector3(...M.L).normalize();
    atmo.set({
      zenith: M.zenith, horizon: M.horizon, ground: M.ground, skyCurve: M.skyCurve, sunDir: L, sunColor: [M.sun, M.moon ? 0.4 : 1], glow: M.glow, horizonGlow: M.horizonGlow,
      fog: { density: M.fog[0], falloff: M.fog[1], base: 0, tint: [M.fog[2], M.fog[3]] }, stars: M.stars ?? 0, milkyWay: M.moon ? 0.8 : 0,
      clouds: { cover: 0.3, scale: 1.5, lit: M.cloud.lit, shade: M.cloud.shade, opacity: 0.45, height: 0.2, wind: [0.002, 0.001] },
      ...(M.moon ? { moon: { dir: L, color: ['#f4f2e6', 1.6], sizeDeg: 1.8 } } : {}),
    });

    // ------------------------------------------------------------------------- the land on the shell
    const ox = rng.range(0, 40);
    const edgeAt = (x, z) => 0.7 + 0.045 * noise.noise(x / 26 + ox, z / 26) + 0.02 * noise.noise(x / 9, z / 9 + ox);
    const rho = (x, z) => Math.hypot(x / A, z / B);
    // the stream: from the pool under the crag, winding out to the edge on our side
    const streamX = (z) => lerp(-30, FALL.x, smoothstep(-8, FALL.z, z)) + 5 * Math.sin(z * 0.13);
    const streamGap = (x, z) => Math.abs(x - streamX(z)) + (z > -10 ? (z + 10) * 1.5 : 0);
    const landAt = (x, z) => {
      const r = rho(x, z), e = edgeAt(x, z);
      const on = smoothstep(e + 0.025, e - 0.035, r);
      if (on <= 0) return [0, 0];
      const c = Math.hypot((x + 34) / 1.15, z - 14);
      let h = 5 + 7 * smoothstep(e, 0.3, r) + 5 * fbm2(noise, x / 38 + ox, z / 38, 3) * smoothstep(e, e - 0.2, r);
      h += 58 * Math.exp(-((c / 28) ** 2.0)) * (0.55 + 0.75 * ridged2(noise, x / 34 + ox, z / 34, 4)) + 14 * Math.exp(-((c / 46) ** 2));
      h += 17 * Math.exp(-(((x - 52) / 30) ** 2) - ((z - 8) / 34) ** 2);
      const s = streamGap(x, z);
      h -= 5 * (1 - smoothstep(2, 9, s)) * smoothstep(12, -6, z);
      return [h * on, on];
    };
    const topAt = (x, z) => shellAt(rho(x, z)) + landAt(x, z)[0];

    // the scutes: five down the back and four pairs at the sides, a rim of small ones all round
    const plates = [];
    for (let i = 0; i < 5; i++) plates.push([lerp(104, -108, i / 4), 0]);
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) plates.push([lerp(78, -86, i / 3), s * 62]);
    const plateAt = (x, z) => {
      let a = 1e9, b = 1e9, id = 0;
      plates.forEach((p, i) => { const d = Math.hypot(x - p[0], (z - p[1]) * 1.05); if (d < a) { b = a; a = d; id = i; } else if (d < b) b = d; });
      const r = rho(x, z);
      let gap = (b - a) * 0.5, inner = a;
      const RIM = 0.855;
      const toRim = (RIM - r) * 118;
      if (toRim > 0) gap = Math.min(gap, toRim);
      else {
        const t = (Math.atan2(z / B, x / A) / 6.28318) * 24 + 0.5;
        const u = t - Math.floor(t);
        id = 20 + Math.floor(t);
        gap = Math.min(-toRim, Math.min(u, 1 - u) * 31);
        inner = 13 - gap;
      }
      return [gap, id, inner];
    };

    const shellG = (() => {
      const S = LITE ? 200 : 260, R = LITE ? 92 : 118;
      const pos = new Float32Array((S + 1) * (R + 1) * 3), info = new Float32Array((S + 1) * (R + 1) * 4), idx = [];
      const O = [-20, 0]; // rings are drawn about the crag, so it gets the finest mesh
      for (let j = 0; j <= R; j++) {
        const t = j / R;
        const r = t < 0.86 ? Math.pow(t / 0.86, 1.05) * 1.0 : 1.0;
        const curl = t < 0.86 ? 0 : (t - 0.86) / 0.14;
        for (let i = 0; i <= S; i++) {
          const a = (i / S) * 6.283185, k = j * (S + 1) + i;
          const w = 1 - r;
          let x = O[0] * w + Math.cos(a) * A * r, z = O[1] * w + Math.sin(a) * B * r;
          let y, on = 0, gap = 9, id = 0, inner = 0;
          if (curl === 0) {
            const l = landAt(x, z);
            const q = rho(x, z);
            [gap, id, inner] = plateAt(x, z);
            on = l[1];
            y = shellAt(q) + l[0] + (1 - on) * (3.6 * Math.pow(clamp(inner > 0 ? gap / 16 : 0, 0, 1), 0.45) - 1.8 + (id >= 20 ? 1.5 * smoothstep(0, 6, gap) : 0)) * smoothstep(1.0, 0.93, q) ;
          } else {
            const c = curl * 1.5708;
            x = Math.cos(a) * A * Math.cos(c * 0.92); z = Math.sin(a) * B * Math.cos(c * 0.92); y = -11 - 34 * Math.sin(c);
            on = -curl;
          }
          pos.set([x, y, z], k * 3);
          info.set([on, gap, id, inner], k * 4);
          if (j < R && i < S) idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aLand', new THREE.BufferAttribute(info, 4));
      g.setIndex(idx);
      g.computeVertexNormals();
      const n = g.attributes.normal; // weld the seam
      for (let j = 0; j <= R; j++) { const p = j * (S + 1), q = p + S; for (const c of [0, 1, 2]) { const v = (n.array[p * 3 + c] + n.array[q * 3 + c]) / 2; n.array[p * 3 + c] = n.array[q * 3 + c] = v; } }
      return g;
    })();

    // ----------------------------------------------------------------------------- houses, harbour
    const b = builder();
    const sites = [];
    const free = (x, z, r) => sites.every((s) => Math.hypot(s[0] - x, s[1] - z) > s[2] + r);
    const lamp = () => (rng.next() < 0.75 ? M.lamps : 0);
    const roofs = ['#d0663c', '#c4552f', '#dc7e4a', '#b84a30', '#e08a52'].map((c) => lin(c));
    const wall = () => lin(rng.pick(['#fbf4e6', '#f8ecd8', '#fdf8f0', '#f6e0c4', '#f8d8c8']));
    const pane = lin('#1c3444'), teal = lin('#2f8c94'), stone = lin('#c8b89c'), wood = lin('#7c5a3c');
    const windowOn = (u, y, z, w, h) => { b.box(u, y, z, w * 1.35, h * 1.2, 0.12, lin('#fffaf0'), 4); b.quad([u - w / 2, y - h / 2, z + 0.1], [u + w / 2, y - h / 2, z + 0.1], [u + w / 2, y + h / 2, z + 0.1], [u - w / 2, y + h / 2, z + 0.1], pane, 3, lamp()); };
    const house = (x, z, yaw, w, d, h, roof = rng.pick(roofs)) => {
      const y = Math.min(topAt(x, z), topAt(x + 2, z), topAt(x - 2, z), topAt(x, z - 3), topAt(x, z + 3)) + 0.4;
      const c = wall(), X = w / 2 + 0.45, Z = d / 2 + 0.45, rise = Math.min(w, d) * 0.42;
      b.at(x, y, z, yaw).box(0, h / 2 - 3, 0, w, h + 6, d, c, 1);
      b.box(0, -1.2, 0, w + 0.5, 3.4, d + 0.5, stone, 5);
      if (w >= d) {
        b.quad([-X, h - 0.2, Z], [X, h - 0.2, Z], [X, h + rise, 0], [-X, h + rise, 0], roof, 2);
        b.quad([X, h - 0.2, -Z], [-X, h - 0.2, -Z], [-X, h + rise, 0], [X, h + rise, 0], roof, 2);
        for (const s of [-1, 1]) b.quad([(s * w) / 2, h, (s * d) / 2], [(s * w) / 2, h, (-s * d) / 2], [(s * w) / 2, h + rise - 0.4, 0], [(s * w) / 2, h + rise - 0.4, 0], c, 1);
      } else {
        b.quad([X, h - 0.2, Z], [X, h - 0.2, -Z], [0, h + rise, -Z], [0, h + rise, Z], roof, 2);
        b.quad([-X, h - 0.2, -Z], [-X, h - 0.2, Z], [0, h + rise, Z], [0, h + rise, -Z], roof, 2);
        for (const s of [-1, 1]) b.quad([(-s * w) / 2, h, (s * d) / 2], [(s * w) / 2, h, (s * d) / 2], [0, h + rise - 0.4, (s * d) / 2], [0, h + rise - 0.4, (s * d) / 2], c, 1);
      }
      if (rng.next() < 0.6) b.box(w * 0.28, h + rise * 0.8, 0, 0.9, rise * 1.1, 0.9, c, 1);
      const floors = h > 5 ? 2 : 1;
      for (let f = 0; f < floors; f++) {
        const n = Math.max(2, Math.round(w / 2.4));
        for (let i = 0; i < n; i++) if (f || i !== (n >> 1)) windowOn(-w / 2 + ((i + 0.5) * w) / n, 1.9 + f * 2.9, d / 2 + 0.02, 0.9, 1.35);
      }
      b.box(0, 1.2, d / 2 + 0.05, 1.2, 2.4, 0.2, teal, 4);
      const [c0, s0] = [Math.cos(yaw), Math.sin(yaw)];
      for (const s of [-1, 1]) { b.at(x + ((s * c0 * w) / 2), y, z - ((s * s0 * w) / 2), yaw + (s * Math.PI) / 2); for (let f = 0; f < floors; f++) windowOn(rng.range(-0.6, 0.6), 1.9 + f * 2.9, 0.02, 0.9, 1.35); }
      b.home();
      sites.push([x, z, Math.max(w, d) * 0.62]);
    };
    // the village climbs the slope on our side, between the stream and the shoulder; doors face the sea
    const facing = (x, z) => Math.atan2(x / (A * A), z / (B * B)) + rng.range(-0.22, 0.22);
    const tryHouse = (x, z, big = 1) => {
      const w = rng.range(5.4, 8.6) * big, d = rng.range(4.8, 6.2) * big;
      const steep = Math.hypot(topAt(x + 3, z) - topAt(x - 3, z), topAt(x, z + 3) - topAt(x, z - 3)) / 6;
      if (streamGap(x, z) < 9 || steep > 0.95 || rho(x, z) > edgeAt(x, z) - 0.05 || !free(x, z, Math.max(w, d) * 0.5)) return;
      house(x, z, facing(x, z), w, d, rng.next() < 0.5 ? 6.6 : 4);
    };
    // the bell tower first, so that the houses gather round it
    {
      const x = 38, z = -38, y = topAt(x, z) - 1;
      b.at(x, y, z, 0.3).box(0, 9, 0, 5, 22, 5, lin('#fdf8f0'), 1);
      for (const yy of [6, 13, 19.6]) b.box(0, yy, 0, 5.6, 0.5, 5.6, stone, 4);
      for (let q = 0; q < 4; q++) { b.at(x, y, z, 0.3 + (q * Math.PI) / 2); b.box(0, 16.4, 2.5, 1.9, 4.2, 0.15, pane, 3, M.lamps * 0.8); }
      b.at(x, y, z, 0.3).lathe(0, 20, 0, [[3.1, 0], [3.0, 0.8], [2.5, 2.6], [1.4, 4.2], [0.3, 5.2], [0.12, 7.4]], 14, teal, 2);
      b.home();
      sites.push([x, z, 6]);
      house(29, -34, facing(29, -34), 11, 6.4, 7.6, teal);
    }
    for (let i = 0; i < 240; i++) tryHouse(rng.range(-14, 84), rng.range(-70, -20));
    for (let i = 0; i < 50; i++) tryHouse(rng.range(-78, -40), rng.range(-66, -40), 0.95);

    // a white lighthouse on the shoulder above the neck
    const light = [96, -16];
    {
      const y = topAt(...light) - 1.5;
      b.at(light[0], y, light[1]).lathe(0, 0, 0, [[4.4, -2], [3.6, 2], [2.4, 19]], 18, lin('#fdf8f0'), 1);
      for (const [q, r] of [[6, 3.25], [12.5, 2.86]]) b.lathe(0, q, 0, [[r + 0.02, 0], [r - 0.32, 3]], 18, lin('#d0563c'), 4);
      b.lathe(0, 19, 0, [[2.4, 0], [3.4, 0.6], [3.4, 1.0], [1.7, 1.02]], 18, stone, 4);
      b.lathe(0, 20, 0, [[1.6, 0], [1.6, 3]], 12, lin('#ffe2a0'), 3, Math.max(M.lamps, 0.12) * 1.6);
      b.lathe(0, 23, 0, [[2.2, 0], [1.4, 1.3], [0.15, 2.3], [0.1, 3.6]], 14, lin('#d0563c'), 2);
      b.home();
      sites.push([...light, 7]);
      house(88, -26, facing(88, -26), 7, 5, 4);
    }

    // the harbour: a quay on the rim plates, jetties, sheds with steps up to the land
    const onRim = (a, r) => [Math.cos(a) * A * r, -Math.sin(a) * B * r];
    const H0 = 1.93, H1 = 2.34;
    for (let i = 0; i < 16; i++) {
      const a = lerp(H0, H1, (i + 0.5) / 16), [x, z] = onRim(a, 0.965), [x1, z1] = onRim(a + 0.01, 0.965);
      const yaw = Math.atan2(-(z1 - z), x1 - x) + Math.PI;
      b.at(x, 0, z, yaw).box(0, -2, 0, 6.2, 10, 15, stone, 5);
      b.box(0, 3.15, 6.9, 6.2, 0.5, 1.3, lin('#e4d8c0'), 5);
      if (i % 3 === 1) { b.rod([[0, 3.2, 6.4], [0, 6.6, 6.4]], 0.14, wood, 4); b.box(0, 6.9, 6.4, 0.7, 0.8, 0.7, lin('#ffd890'), 3, M.lamps * 1.5); }
      b.home();
    }
    for (const a of [1.97, 2.1, 2.24]) {
      const [x, z] = onRim(a, 1.01), [x1, z1] = onRim(a, 1.2), len = rng.range(21, 30);
      const yaw = Math.atan2(-(z1 - z), x1 - x);
      b.at(x, 0, z, yaw).box(len / 2 - 3, 2.3, 0, len + 6, 0.5, 3.2, wood, 6);
      for (let i = 0; i < 6; i++) for (const s of [-1.5, 1.5]) b.rod([[i * (len / 6) + 3, -14, s], [i * (len / 6) + 3, 3.4, s]], 0.32, wood, 6);
      b.box(len - 1, 4.4, 1.5, 0.22, 4, 0.22, wood, 6);
      b.box(len - 1, 6.6, 1.5, 0.7, 0.8, 0.7, lin('#ffd890'), 3, M.lamps * 1.6);
      b.home();
    }
    for (let i = 0; i < 7; i++) {
      const a = lerp(H0 + 0.02, H1 - 0.02, i / 6), [x, z] = onRim(a, 0.905), [x1, z1] = onRim(a + 0.01, 0.905);
      const yaw = Math.atan2(-(z1 - z), x1 - x) + Math.PI;
      const w = rng.range(5.6, 7), h = rng.range(5, 8), c = wall(), roof = rng.pick(roofs);
      b.at(x, 2.6, z, yaw).box(0, h / 2, 0, w, h, 6, c, 1);
      b.quad([w / 2 + 0.4, h - 0.2, 3.4], [w / 2 + 0.4, h - 0.2, -3.4], [0, h + 2.6, -3.4], [0, h + 2.6, 3.4], roof, 2);
      b.quad([-w / 2 - 0.4, h - 0.2, -3.4], [-w / 2 - 0.4, h - 0.2, 3.4], [0, h + 2.6, 3.4], [0, h + 2.6, -3.4], roof, 2);
      b.quad([-w / 2, h, 3], [w / 2, h, 3], [0, h + 2.4, 3], [0, h + 2.4, 3], c, 1);
      b.box(0, 1.5, 3.05, 2.2, 3, 0.2, rng.next() < 0.5 ? teal : wood, 6);
      for (const u of [-1.7, 1.7]) windowOn(u, h - 1.5, 3.02, 0.9, 1.4);
      b.home();
    }
    // steps from the harbour to the village, and a footbridge over the stream
    for (let i = 0; i < 26; i++) { const t = i / 25, a = lerp(1.94, 1.86, t), [x, z] = onRim(a, lerp(0.88, 0.7, t)); b.at(x, topAt(x, z), z, a - 1.57).box(0, 0.2, 0, 4, 1.1, 1.5, lin('#e8dcc4'), 5); }
    {
      const z = -52, x = streamX(z), y = Math.max(topAt(x - 8, z), topAt(x + 8, z)) + 0.2;
      b.at(x, y, z);
      for (let i = 0; i < 9; i++) { const u = (i - 4) * 1.9, q = 1.6 * (1 - (i - 4) ** 2 / 16); b.box(u, q, 0, 2, 0.5, 3, stone, 5); for (const s of [-1.4, 1.4]) b.box(u, q + 0.8, s, 2, 1.2, 0.35, stone, 5); }
      b.home();
    }
    // a domed pavilion on the crag's shoulder
    {
      const x = -52, z = -12, y = topAt(x, z);
      b.at(x, y - 2, z).lathe(0, 0, 0, [[6, -3], [6, 2], [5.4, 2.1], [0.1, 2.12]], 18, stone, 5);
      for (let i = 0; i < 8; i++) b.lathe(Math.cos(i * 0.7854) * 4.3, 2, Math.sin(i * 0.7854) * 4.3, [[0.5, 0], [0.36, 0.5], [0.34, 6]], 8, lin('#fdf8f0'), 4);
      b.lathe(0, 8, 0, [[5.2, 0], [5.2, 0.9], [4.3, 1.1], [3.4, 3], [1.6, 4.4], [0.1, 4.9]], 18, teal, 2);
      b.home();
      sites.push([x, z, 8]);
    }

    // -------------------------------------------------------------------------------------- the woods
    const leaves = [];
    const greens = ['#2f6a2c', '#3f7c30', '#548a34', '#2c5c34', '#6a9438'].map((c) => lin(c));
    const pinks = [lin('#e88aa4'), lin('#f0a8b4')], tipC = lin('#a8c450');
    const wantTrees = LITE ? 620 : 950;
    let trees = 0;
    for (let tries = 0; tries < 9000 && trees < wantTrees; tries++) {
      const a = rng.range(0, 6.283), r = Math.sqrt(rng.next()) * 0.8, x = Math.cos(a) * A * r, z = Math.sin(a) * B * r;
      if (rho(x, z) > edgeAt(x, z) - 0.035 || streamGap(x, z) < 5.5 || !free(x, z, 2.2)) continue;
      const y = topAt(x, z), steep = Math.hypot(topAt(x + 2, z) - y, topAt(x, z + 2) - y) / 2;
      if (steep > 1.25) continue;
      const village = x > -16 && x < 88 && z < -20 && z > -78;
      if (village && rng.next() < 0.72) continue;
      if (noise.noise(x / 24 + 5, z / 24 + ox) < -0.45) continue;
      const h = rng.range(3.4, 6.6) * (village ? 0.7 : 1), k = rng.next();
      if (k < 0.12) { // cypress
        for (let i = 0; i < 5; i++) leaves.push({ p: [x, y + 1.6 + i * 2.1, z], s: 1.9 - i * 0.24, n: [0, 0.2 + i * 0.12, 0], ao: 0.5 + i * 0.12, c: lin('#24503a', rng.range(0.8, 1.1)) });
      } else clumpTree(rng, leaves, x, y, z, h, h * rng.range(0.62, 0.82), k > 0.93 ? rng.pick(pinks) : rng.pick(greens), { count: LITE ? 6 : 8, tip: k > 0.93 ? null : tipC });
      trees++;
    }
    // bushes and creepers spilling over the lip on to the shell
    for (let i = 0; i < 620; i++) {
      const a = rng.range(0, 6.283), e = edgeAt(Math.cos(a) * A * 0.7, Math.sin(a) * B * 0.7) + rng.range(-0.045, 0.035), x = Math.cos(a) * A * e, z = Math.sin(a) * B * e;
      if (streamGap(x, z) < 6) continue;
      leaves.push({ p: [x, topAt(x, z) + 0.3, z], s: rng.range(1.2, 2.5), n: [Math.cos(a) * 0.6, 0.6, Math.sin(a) * 0.6], ao: 0.8, c: rng.pick(greens).map((v) => v * rng.range(0.8, 1.2)) });
    }

    // -------------------------------------------------------------------------------- shadows and light
    const town = new THREE.Mesh(b.geometry(), new THREE.MeshBasicMaterial());
    const shell = new THREE.Mesh(shellG, new THREE.MeshBasicMaterial());
    const head = headGeometry();
    const headDraft = new THREE.Mesh(head, new THREE.MeshBasicMaterial());
    const stub = { uSunMap: { value: null }, uSunMat: { value: new THREE.Matrix4() }, uSunStep: { value: new THREE.Vector2() } };
    const lights = litUniforms(M, stub);
    const wood3 = leafClumps(atmo, lights, leaves, { sway: 0.22 });
    Object.assign(stub, bakeSunMap(renderer, scene, [town, shell, wood3, headDraft], L, new THREE.Vector3(48, 12, 0), 190));
    for (const k of Object.keys(stub)) { lights[k].value = stub[k].value; }
    scene.remove(headDraft);
    const sea = {
      uDeep: { value: new THREE.Color(M.deep) }, uBody: { value: new THREE.Color(M.body) }, uShallow: { value: new THREE.Color(M.shallow) },
      uAbsorb: { value: new THREE.Vector3(...M.absorb) }, uSparkle: { value: M.sparkle ?? 0 },
    };
    Object.assign(lights, sea);

    town.material = litSolid(atmo, lights, null, {
      name: 'IsleTown',
      pars: SEA_GLSL + 'uniform vec3 uLamp;', uniforms: { uLamp: { value: new THREE.Color(...lin('#ffb860', 3.2)) } },
      surface: /* glsl */ `
        float near = 1.0 - smoothstep(0.15, 0.6, px);
        if (kind < 1.5) alb *= 0.9 + 0.16 * dsNoise3(vO * 0.6);
        else if (kind < 2.5) { float row = fract(vO.y * 2.2); alb *= (0.8 + 0.35 * dsNoise3(vO * 1.1)) * mix(1.0, 0.78 + 0.3 * smoothstep(0.0, 0.5, row), near); }
        else if (kind < 3.5) { gloss = 0.7; glow = uLamp * vInfo.y * vec3(1.0, 0.9 + 0.1 * dsHash12(floor(vO.xz)), 0.8); }
        else if (kind > 4.5 && kind < 5.5) { alb *= 0.72 + 0.5 * dsNoise3(vO * 0.9); alb *= mix(vec3(0.45, 0.6, 0.4), vec3(1.0), smoothstep(-0.5, 2.2, vW.y)); }
        else if (kind > 5.5) alb *= 0.7 + 0.5 * dsNoise(vec2(vO.x * 0.8, vO.z * 6.0));`,
      finish: 'col = vW.y < 0.0 ? underSea(col, vW) : col; gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);',
    }).material;
    shell.material = shellMaterial(atmo, lights, plates);
    scene.add(turtleSkin(atmo, lights, head, 0));
    scene.add(eyes(atmo, lights, M));
    for (const [kind, side] of [[1, -1], [1, 1], [2, -1], [2, 1]]) scene.add(turtleSkin(atmo, lights, flipper(kind, side), kind));
    scene.add(seaFloor(atmo, lights), seaTop(atmo, lights, M, landAt, topAt));
    scene.add(fallingWater(atmo, lights, topAt, streamX, streamGap, rho, edgeAt));
    scene.add(boats(atmo, lights, M, rng, addUpdater, onRim));
    if (M.cloud) scene.add(cumulusRing(atmo, renderer, scene, { L, rng, lit: lin(...M.cloud.lit), shade: lin(...M.cloud.shade), cover: M.cloud.cover, haze: M.cloud.haze, high: 2300, low: -60 }));
    const gull = M.moon ? lin('#8898b8', 0.4) : lin('#fbf6ee', 0.95);
    scene.add(createBirds(atmo, { rng, count: 30, center: [-20, 0], radius: [40, 95], height: [84, 128], span: [2.6, 4], speed: [8, 13], color: gull, beat: 0.6 }));
    scene.add(createBirds(atmo, { rng, count: 9, center: [170, -40], radius: [30, 60], height: [44, 66], span: [2.6, 3.8], speed: [8, 12], color: gull, beat: 0.6 }));

    return {
      post: { exposure: M.exposure, bloom: M.bloom, godRays: M.god ? { strength: M.god, threshold: 2.6, tint: M.sun } : null, vignette: 0.34, grade: M.grade },
      cameraAt(t, pos, target) {
        const tall = clamp((1.3 - camera.aspect) / 0.75, 0, 1);
        const a = 0.44 + Math.sin(t * 0.021) * 0.2 + tall * 0.62, r = lerp(322, 545, tall);
        pos.set(66 + Math.sin(a) * r, lerp(62, 122, tall) + Math.sin(t * 0.03 + 1) * 9, -Math.cos(a) * r);
        target.set(lerp(62, 74, tall) + Math.sin(t * 0.017) * 5, lerp(22, 20, tall), lerp(-22, -14, tall));
      },
    };
  },
};

// The head and neck, looking along +x, then turned a little towards us.
function headGeometry() {
  const sdf = (x, y, zz) => {
    const z = Math.abs(zz);
    let d = ellipsoid(x, y, z, -1, 5.5, 0, 25, 18.5, 18);
    d = smin(d, ellipsoid(x, y, z, 17, 1.0, 0, 16, 13.5, 11.5), 9);
    d = smin(d, ellipsoid(x, y, z, 29, -3.8, 0, 5.4, 10.5, 5.6), 5); // the hooked beak
    d = smin(d, ellipsoid(x, y, z, 7, -10, 0, 20, 7, 12), 5); // lower jaw
    d = smin(d, capsule(x, y, z, [-4, 14.5, 10.5], [18, 10, 10], 5.5, 3.4), 5); // brow
    d = smin(d, capsule(x, y, z, [-12, -2, 0], [-50, -12, 0], 16, 22), 12);
    d = smin(d, capsule(x, y, z, [-50, -12, 0], [-104, -20, 0], 22, 30), 12);
    // the mouth, a shallow crease that curls up at the corner
    const m = -5.6 + 0.006 * (x - 12) * (x - 12);
    if (x > -6 && x < 40) d += 1.0 * Math.exp(-(((y - m) / 0.95) ** 2)) * smoothstep(-6, 1, x);
    // eye socket and lids
    const e = Math.hypot(x - 10.5, y - 5.4, z - 15.5);
    d = -smin(-d, e - 6.6, 2.5);
    const ring = Math.hypot(Math.hypot(x - 10.5, (y - 5.4) * 1.12) - 6.3, z - 13.6 + 0.1 * (x - 10.5)) - 1.5;
    d = smin(d, ring, 1.6);
    d = smin(d, Math.hypot(x - 32.5, y - 3.2, z - 3.2) - 0.1, 2) ; // nostril lip
    // folds of the neck
    if (x < -14) d += 0.9 * Math.sin(x * 0.55 + y * 0.12) * smoothstep(-14, -30, x);
    return d;
  };
  const g = organic(sdf, [-100, -50, -30], [40, 25, 30], LITE ? 2.3 : 1.75);
  const p = g.attributes.position, n = g.attributes.normal;
  const flap = new Float32Array(p.count * 4), own = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), w = smoothstep(-80, -8, x), a = YAW * w, c = Math.cos(a), s = Math.sin(a);
    own.set([x, y, z], i * 3);
    p.setXYZ(i, HEAD[0] + (x + 40) * c - z * s - 40, HEAD[1] + y, HEAD[2] + (x + 40) * s + z * c);
    const nx = n.getX(i), nz = n.getZ(i);
    n.setXYZ(i, nx * c - nz * s, n.getY(i), nx * s + nz * c);
    flap.set([w, 0, 0, 0], i * 4);
  }
  g.setAttribute('aFlap', new THREE.BufferAttribute(flap, 4));
  g.setAttribute('aOwn', new THREE.BufferAttribute(own, 3));
  return g;
}

// A flipper as a tapering wing. kind 1 front, 2 hind; side -1 is ours.
function flipper(kind, side) {
  const U = 54, V = 22, pos = [], own = [], flap = [], idx = [];
  const front = kind === 1;
  const mid = (u) => (front ? [70 + 52 * Math.sin(u * 2.0) - 74 * u * u, -14 - 3 * u, side * (70 + 158 * u - 16 * u * u)] : [-96 - 62 * u, -15 - 4 * u, side * (54 + 44 * u - 6 * u * u)]);
  const chord = (u) => (front ? (21 + 8 * Math.sin(Math.min(u * 3.4, 3.14159))) * (1 - 0.66 * Math.pow(u, 1.25)) * Math.pow(Math.max(1 - Math.pow(u, 7), 0), 0.5) : 26 * Math.pow(Math.max(1 - Math.pow(u, 4), 0), 0.5) * (0.7 + 0.5 * Math.sin(u * 2.6)));
  const thick = (u) => (front ? 8.5 : 6.5) * (1 - 0.82 * u) * Math.pow(Math.max(1 - Math.pow(u, 8), 0), 0.5) + 0.4;
  for (let i = 0; i <= U; i++) {
    const u = i / U, m = mid(u), a = mid(Math.max(0, u - 0.01)), c = mid(Math.min(1, u + 0.01));
    const T = new THREE.Vector3(c[0] - a[0], 0, c[2] - a[2]).normalize();
    const X = new THREE.Vector3(T.z * side, 0, -T.x * side); // towards the leading edge
    for (let j = 0; j <= V; j++) {
      const t = (j / V) * 6.28318, cx = Math.cos(t), sy = Math.sin(t);
      // full at the leading edge, thin at the trailing one, which is a little scalloped
      const e = cx > 0 ? cx : -Math.pow(-cx, 0.8) * (1 + 0.05 * Math.sin(u * 34));
      const y = sy * thick(u) * (0.35 + 0.65 * smoothstep(-1, 0.5, cx));
      const w = e * chord(u);
      pos.push(m[0] + X.x * w, m[1] + y, m[2] + X.z * w);
      own.push(u * 150, w, y);
      flap.push(u, side, e, front ? 1 : 0);
      if (i < U && j < V) { const k = i * (V + 1) + j, q = side < 0 ? [k, k + 1, k + V + 1, k + 1, k + V + 2, k + V + 1] : [k, k + V + 1, k + 1, k + 1, k + V + 1, k + V + 2]; idx.push(...q); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aOwn', new THREE.Float32BufferAttribute(own, 3));
  g.setAttribute('aFlap', new THREE.Float32BufferAttribute(flap, 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const NOD_GLSL = /* glsl */ `
  // the head rises a little with every stroke
  vec3 nod(vec3 p, float w) { p.y += w * w * (1.9 * sin(uTime * 0.42) - 0.6); p.z += w * w * 1.6 * sin(uTime * 0.17); return p; }`;

function turtleSkin(atmo, lights, geometry, kind) {
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    name: 'TurtleSkin',
    uniforms: { ...atmo.uniforms, ...lights, uKind: { value: kind } },
    vertexShader: /* glsl */ `
      attribute vec4 aFlap; attribute vec3 aOwn; uniform float uTime; uniform float uKind;
      varying vec3 vO; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec4 vF; varying vec3 vStill;
      ${NOD_GLSL}
      void main() {
        vec3 p = position; vec3 n = normal; vStill = position;
        if (uKind < 0.5) p = nod(p, aFlap.x);
        else {
          float u = aFlap.x, front = aFlap.w;
          float ph = uTime * 0.42 - u * 1.35 + (1.0 - front) * 1.8;
          float amp = mix(5.0, 17.0, front);
          float k = pow(max(u, 1e-3), 1.5);
          p.y += amp * k * sin(ph) - 6.0 * k * front;
          // the blade twists as it changes direction
          float tw = 0.5 * cos(ph) * u * front;
          p.y += aOwn.y * tw;
          p.x += front * k * 12.0 * cos(ph + 0.6);
          float slope = amp * 1.5 * sqrt(max(u, 1e-3)) * sin(ph) / 150.0 - amp * k * 1.35 * cos(ph) / 150.0;
          n = n - vec3(0.0, 0.0, aFlap.y) * slope * n.y - vec3(1.0, 0.0, 0.0) * tw * 0.6 * n.y;
        }
        // seen through moving water
        float d = clamp(-p.y / 10.0, 0.0, 1.0);
        p.x += d * 0.8 * sin(p.z * 0.16 + uTime * 0.9) ; p.z += d * 0.8 * sin(p.x * 0.14 - uTime * 0.8);
        vO = aOwn; vN = n; vW = p; vF = aFlap;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + SEA_GLSL + /* glsl */ `
      uniform float uKind;
      varying vec3 vO; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec4 vF; varying vec3 vStill;
      // scales: x how far to the seam, y which one
      vec2 scales(vec3 p) {
        vec3 i = floor(p - 0.5);
        float a = 9.0, b = 9.0, id = 0.0;
        for (int k = 0; k < 8; k++) {
          vec3 c = i + vec3(float(k & 1), float((k >> 1) & 1), float(k >> 2));
          vec3 h = dsHash33(c + 7.0);
          float d = length(c + 0.5 + (h - 0.5) * 0.55 - p);
          if (d < a) { b = a; a = d; id = h.x; } else if (d < b) b = d;
        }
        return vec2(b - a, id);
      }
      void main() {
        vec3 N = safeN(vN);
        float size, belly;
        vec3 q = vO;
        if (uKind < 0.5) {
          float face = smoothstep(-26.0, -8.0, vO.x);
          size = mix(4.6, 7.2, face * smoothstep(-2.0, 10.0, vO.y));
          belly = smoothstep(-3.0, -11.0, vO.y + 0.12 * min(vO.x + 10.0, 0.0) * -1.0 - 0.0) ;
        } else { size = mix(8.0, 11.0, smoothstep(0.2, 0.9, vF.z)) * (1.0 - 0.35 * vF.x); belly = smoothstep(0.2, -0.3, N.y); q.z *= 0.4; }
        vec2 s = scales(q / size);
        float px = length(fwidth(q)) / size;
        float seam = 1.0 - smoothstep(0.05, 0.17 + px, s.x);
        vec3 dark = mix(vec3(0.065, 0.085, 0.04), vec3(0.17, 0.105, 0.045), s.y);
        dark *= 0.75 + 0.6 * dsNoise3(vO * 0.6);
        dark = mix(dark, vec3(0.30, 0.22, 0.10), 0.5 * smoothstep(0.62, 0.95, s.x));
        vec3 pale = vec3(0.50, 0.40, 0.21);
        vec3 alb = mix(dark, pale, seam * (uKind < 0.5 ? 0.8 : 0.55));
        alb = mix(alb, pale * (0.8 + 0.3 * dsNoise3(vO * 0.3)) * (1.0 - 0.25 * seam), belly * 0.85);
        if (uKind < 0.5) {
          // the horny beak, and the line of the mouth
          float beak = smoothstep(17.0, 24.0, vO.x + vO.y * 0.2 + 2.0 * dsNoise3(vO * 0.4)) * smoothstep(7.0, 2.0, vO.y);
          alb = mix(alb, vec3(0.42, 0.33, 0.17) * (0.7 + 0.5 * dsNoise(vec2(vO.x * 0.4, vO.y * 1.4))), beak);
          float m = -5.6 + 0.006 * (vO.x - 12.0) * (vO.x - 12.0);
          float line = (1.0 - smoothstep(0.3, 1.3, abs(vO.y - m))) * smoothstep(-6.0, 0.0, vO.x);
          alb *= 1.0 - 0.72 * line;
          vec2 no = vec2(vO.x - 32.0, vO.y - 3.4);
          alb *= 1.0 - 0.85 * (1.0 - smoothstep(0.5, 1.1, length(no))) ;
          // age: moss on the crown and nape
          float moss = smoothstep(0.55, 0.9, N.y) * smoothstep(0.42, 0.6, dsNoise3(vO * 0.16) * 0.6 + dsNoise3(vO * 0.5) * 0.4) * smoothstep(10.0, -30.0, vO.x);
          alb = mix(alb, vec3(0.10, 0.17, 0.045), moss * 0.85);
        } else alb *= 0.9 + 0.5 * smoothstep(0.75, 1.0, vF.z);
        vec3 t = vec3(dFdx(s.x), dFdy(s.x), 0.0);
        float rel = seam * 0.5;
        N = safeN(N - rel * safeN(vec3(N.z, 0.2, -N.x)) * 0.25);
        float sun = uKind < 0.5 ? sunMap(vStill, N) : 1.0; // the shadows were cast by the head at rest
        vec3 col;
        vec3 V = safeN(vW - cameraPosition);
        float ao = uKind < 0.5 ? smoothstep(-28.0, 12.0, vW.y) * 0.5 + 0.5 : 1.0;
        if (vW.y < 0.0) {
          float d = -vW.y;
          float c = caustic(vW.xz + uSunDir.xz * d);
          vec3 dim = exp(-d * uAbsorb * 2.2);
          col = alb * dim * (uSunLight * (0.2 + 0.5 * max(N.y, 0.0)) * (0.4 + 1.3 * c) * mix(1.0, sun, 0.6) + uSkyLight * (0.6 + 0.4 * N.y) + uShallow * 0.35 * (1.0 - N.y));
          col = underSea(col, vW);
          if (uKind > 0.5) col += uSparkle * vec3(0.05, 0.55, 0.6) * pow(max(vF.x, 1e-3), 2.0) * smoothstep(0.4, 0.95, dsNoise(vW.xz * 0.16 + uTime * vec2(-0.5, 0.0)) * 0.6 + dsNoise(vW.xz * 0.5 + uTime * vec2(-1.2, 0.0)) * 0.4) * 0.9;
        } else {
          col = litBy(alb, N, sun, ao);
          float wet = 1.0 - smoothstep(0.5, 9.0, vW.y);
          vec3 R = reflect(V, N);
          float f = 0.04 + 0.96 * pow(clamp(1.0 + dot(N, V), 0.0, 1.0), 5.0);
          col = col * (1.0 - 0.35 * wet) + (atmoBase(vec3(R.x, abs(R.y) + 0.02, R.z)) * f * (0.35 + 0.65 * wet) + uSunLight * sun * pow(max(dot(R, uSunDir), 0.0), 24.0) * (0.05 + 0.2 * wet));
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

function eyes(atmo, lights, M) {
  const g = new THREE.SphereGeometry(1, 40, 28);
  const group = new THREE.Group();
  for (const side of [-1, 1]) {
    const c = Math.cos(YAW), s = Math.sin(YAW);
    const o = [10.5, 5.4, side * 10.6];
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      name: 'TurtleEye',
      uniforms: { ...atmo.uniforms, ...lights, uAt: { value: new THREE.Vector4(HEAD[0] + (o[0] + 40) * c - o[2] * s - 40, HEAD[1] + o[1], HEAD[2] + (o[0] + 40) * s + o[2] * c, 6.4) }, uLook: { value: new THREE.Vector3(0.42 * c - side * 0.9 * s, 0.07, 0.42 * s + side * 0.9 * c).normalize() } },
      vertexShader: `uniform vec4 uAt; uniform float uTime; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vStill; ${NOD_GLSL}
        void main() { vN = position; vStill = uAt.xyz + position * (uAt.w + 1.5); vW = nod(uAt.xyz, 1.0) + position * uAt.w; vec4 mv = viewMatrix * vec4(vW, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
        uniform vec3 uLook; varying vec3 vN; varying vec3 vW; varying vec3 vView; varying vec3 vStill;
        void main() {
          vec3 N = safeN(vN);
          vec3 V = safeN(vW - cameraPosition);
          float sun = sunMap(vStill, N);
          float a = length(N - uLook);
          float th = atan(dot(N, cross(uLook, vec3(0.0, 1.0, 0.0))) + 1e-5, N.y - uLook.y);
          vec3 iris = mix(vec3(0.62, 0.34, 0.08), vec3(0.16, 0.07, 0.02), smoothstep(0.5, 0.86, a));
          iris *= 0.7 + 0.6 * dsNoise(vec2(th * 9.0, a * 6.0));
          iris = mix(vec3(0.004), iris, smoothstep(0.46, 0.52, a));
          vec3 col = mix(iris, vec3(0.05, 0.035, 0.02), smoothstep(0.92, 1.0, a));
          col = col * (uSunLight * (0.35 + 0.65 * max(dot(N, uSunDir), 0.0)) * (0.4 + 0.6 * sun) + uSkyLight * 1.2);
          // a clear film over it, with the sky in it
          vec3 R = reflect(V, N);
          float f = 0.04 + 0.6 * pow(clamp(1.0 + dot(N, V), 0.0, 1.0), 4.0);
          col += atmoBase(vec3(R.x, abs(R.y) + 0.02, R.z)) * f + vec3(1.0) * smoothstep(0.965, 0.985, dot(R, safeN(vec3(0.3, 0.75, -0.55)))) * (uSkyLight * 2.0 + uSunLight * 0.35);
          // the lids: heavy with age, and now and then they close
          float cyc = fract(uTime / 9.0 + 0.4);
          float shut = smoothstep(0.0, 0.018, cyc) * (1.0 - smoothstep(0.03, 0.06, cyc));
          float upper = mix(0.34, -0.45, shut), lower = mix(-0.6, -0.42, shut);
          float lid = max(smoothstep(upper - 0.03, upper + 0.02, N.y), 1.0 - smoothstep(lower - 0.02, lower + 0.03, N.y));
          vec3 skin = vec3(0.17, 0.14, 0.07) * (0.7 + 0.6 * dsNoise(N.xy * vec2(6.0, 18.0)));
          col = mix(col, litBy(skin, N, sun, 0.8), lid);
          col *= 1.0 - 0.5 * smoothstep(upper - 0.3, upper, N.y) * (1.0 - lid);
          gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
        }`,
    }));
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

// Plates, moss, turf, rock and sand, all on one mesh.
function shellMaterial(atmo, lights, plates) {
  return new THREE.ShaderMaterial({
    name: 'TurtleShell',
    uniforms: { ...atmo.uniforms, ...lights, uPlates: { value: plates.map((p) => new THREE.Vector2(...p)) } },
    vertexShader: /* glsl */ `
      attribute vec4 aLand; varying vec4 vL; varying vec3 vN; varying vec3 vW; varying vec3 vView; uniform float uTime;
      void main() {
        vec3 p = position;
        float d = clamp(-p.y / 10.0, 0.0, 1.0);
        p.x += d * 0.7 * sin(p.z * 0.16 + uTime * 0.9); p.z += d * 0.7 * sin(p.x * 0.14 - uTime * 0.8);
        vL = aLand; vN = normal; vW = p; vec4 mv = viewMatrix * vec4(p, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + SEA_GLSL + /* glsl */ `
      varying vec4 vL; varying vec3 vN; varying vec3 vW; varying vec3 vView;
      uniform vec2 uPlates[13];
      void plateAt(vec2 p, out float gap, out float id, out vec2 own) {
        float a = 1e6, b = 1e6; id = 0.0; own = vec2(1.0);
        for (int i = 0; i < 13; i++) {
          vec2 d = (p - uPlates[i]) * vec2(1.0, 1.05);
          float l = length(d);
          if (l < a) { b = a; a = l; id = float(i); own = d + normalize(uPlates[i] + vec2(0.3, 0.4)) * 16.0 * step(4.5, float(i)); } else if (l < b) b = l;
        }
        gap = (b - a) * 0.5;
        vec2 e = p / vec2(${A.toFixed(1)}, ${B.toFixed(1)});
        float rim = (0.855 - length(e)) * 118.0;
        if (rim > 0.0) gap = min(gap, rim);
        else {
          float t = atan(e.y, e.x + 1e-5) / 6.28318 * 24.0 + 0.5;
          float u = fract(t);
          id = 20.0 + floor(t);
          gap = min(-rim, min(u, 1.0 - u) * 31.0);
          own = vec2(-rim + 3.0, (u - 0.5) * 31.0);
        }
      }
      float relief(vec3 p) { return dsNoise3(p * 0.45) * 0.6 + dsNoise3(p * 1.3) * 0.3 + dsNoise3(p * 3.1) * 0.12; }
      void main() {
        vec3 N = safeN(vN);
        float px = max(length(fwidth(vW)), 1e-4);
        float fine = 1.0 - smoothstep(0.5, 2.0, px);
        // bump
        vec3 T = vec3(N.z, 0.0, -N.x); T /= max(length(T), 1e-3);
        vec3 U = cross(N, T);
        float h0 = relief(vW), e = 0.35 + px;
        vec3 Bn = N - (T * (relief(vW + T * e) - h0) + U * (relief(vW + U * e) - h0)) / e * 0.5 * (0.3 + 0.7 * fine);
        Bn = safeN(Bn);
        float land = clamp(vL.x, 0.0, 1.0);
        // ------------------------------------------------ the plates
        float gap, id; vec2 own;
        plateAt(vW.xz, gap, id, own);
        float ring = 0.5 + 0.5 * sin(gap * 1.5 + 1.2 * dsNoise(vW.xz * 0.2));
        float seam = 1.0 - smoothstep(0.5, 2.2, gap);
        // tortoiseshell: streaks fan out from where each plate began to grow
        float th = atan(own.y + 1e-4, own.x);
        float ray = dsNoise(vec2(th * 9.0 + id * 7.0, length(own) * 0.05 + id)) * 0.6 + dsNoise(vec2(th * 24.0 + id * 3.0, length(own) * 0.12)) * 0.4;
        float cloud = dsNoise(vW.xz * 0.14 + id * 5.0) * 0.6 + dsNoise(vW.xz * 0.5) * 0.4;
        vec3 plate = mix(vec3(0.045, 0.026, 0.014), vec3(0.24, 0.085, 0.02), smoothstep(0.3, 0.5, ray * 0.62 + cloud * 0.38));
        plate = mix(plate, vec3(0.68, 0.36, 0.085), smoothstep(0.5, 0.68, ray * 0.62 + cloud * 0.38));
        plate *= 0.72 + 0.4 * ring * fine;
        plate = mix(plate, vec3(0.56, 0.45, 0.24), seam * 0.8);
        plate *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.8, gap));
        // moss creeps down from the land and sits in the seams; barnacles near the water
        float mn = dsNoise3(vW * 0.11) * 0.55 + dsNoise3(vW * 0.42) * 0.3 + dsNoise3(vW * 1.4) * 0.15;
        float moss = smoothstep(0.5, 0.62, mn + 0.1 * seam + 0.009 * (vW.y - 17.0) + 0.1 * (N.y - 0.6));
        vec3 mossC = mix(vec3(0.07, 0.13, 0.03), vec3(0.21, 0.29, 0.06), mn * 1.2 - 0.1 + 0.25 * dsNoise3(vW * 2.4));
        plate = mix(plate, mossC, moss * 0.92);
        float bar = dsNoise3(vW * 1.9) * smoothstep(4.5, 1.5, abs(vW.y - 1.2)) * smoothstep(0.45, 0.7, dsNoise3(vW * 0.2));
        plate = mix(plate, vec3(0.62, 0.58, 0.48), smoothstep(0.42, 0.55, bar) * 0.8);
        // ------------------------------------------------ the land
        float steep = 1.0 - smoothstep(0.62, 0.8, N.y + (h0 - 0.5) * 0.22);
        float g1 = dsNoise(vW.xz * 0.12) * 0.6 + dsNoise(vW.xz * 0.6) * 0.4;
        vec3 grass = mix(vec3(0.075, 0.14, 0.03), vec3(0.24, 0.32, 0.07), g1) * (0.85 + 0.3 * dsNoise(vW.xz * 2.6));
        float bed = dsNoise(vec2(vW.y * 0.6 + 2.5 * dsNoise3(vW * 0.1), 3.0));
        vec3 rock = mix(vec3(0.17, 0.145, 0.125), vec3(0.5, 0.42, 0.33), smoothstep(0.2, 0.8, h0)) * (0.7 + 0.55 * bed);
        rock = mix(rock, vec3(0.13, 0.18, 0.05), 0.6 * smoothstep(0.45, 0.62, mn) * smoothstep(0.3, 0.7, N.y));
        vec3 soil = mix(grass, rock, steep);
        float lip = smoothstep(0.02, 0.4, land) * (1.0 - smoothstep(0.6, 0.95, land));
        soil = mix(soil, vec3(0.2, 0.12, 0.06) * (0.7 + 0.6 * h0), lip * 0.6 * steep);
        vec3 alb = mix(plate, soil, smoothstep(0.05, 0.3, land + (h0 - 0.5) * 0.2));
        if (vL.x < 0.0) alb = mix(alb, vec3(0.45, 0.38, 0.24) * (0.8 + 0.3 * mn), smoothstep(0.0, 0.35, -vL.x));
        float ao = 0.7 + 0.3 * smoothstep(0.0, 0.6, h0);
        float sun = sunMap(vW, N);
        vec3 col;
        if (vW.y < 0.0) {
          float d = -vW.y;
          col = alb * exp(-d * uAbsorb * 2.2) * (uSunLight * (0.25 + 0.6 * max(Bn.y, 0.0)) * (0.5 + 1.1 * caustic(vW.xz + uSunDir.xz * d)) + uSkyLight * 0.8 + uShallow * 0.3);
          col = underSea(col, vW);
        } else {
          col = litBy(alb, Bn, sun, ao);
          vec3 V = safeN(vW - cameraPosition);
          vec3 R = reflect(V, Bn);
          float wet = (1.0 - smoothstep(0.6, 5.0, vW.y + 2.0 * mn)) ;
          float gl = max((1.0 - land) * (1.0 - moss) * 0.5, wet);
          float f = 0.04 + 0.9 * pow(clamp(1.0 + dot(Bn, V), 0.0, 1.0), 5.0);
          col = col * (1.0 - 0.4 * wet) + (atmoBase(vec3(R.x, abs(R.y) + 0.02, R.z)) * f + uSunLight * sun * 0.22 * pow(max(dot(R, uSunDir), 0.0), 30.0)) * gl;
        }
        gl_FragColor = vec4(atmoFog(max(col, 0.0), vView), 1.0);
      }`,
  });
}

// What we look down into: the colour of deep water, with slow shafts of light.
function seaFloor(atmo, lights) {
  const g = new THREE.PlaneGeometry(24000, 24000);
  g.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'SeaFloor',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: 'varying vec3 vW; varying vec3 vView; void main() { vW = position + vec3(0.0, -90.0, 0.0); vec4 mv = viewMatrix * vec4(vW, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + SEA_GLSL + /* glsl */ `
      varying vec3 vW; varying vec3 vView;
      void main() {
        // where the line of sight enters the water
        vec3 rd = vW - cameraPosition;
        vec2 p = cameraPosition.xz + rd.xz * cameraPosition.y / max(cameraPosition.y + 90.0, 1.0);
        vec3 col = seaBody(p);
        float far = length(p - cameraPosition.xz);
        vec2 q = p + vec2(uTime * 7.0, 0.0);
        col *= 0.72 + 0.5 * dsNoise(q * 0.012) + 0.1 * dsNoise(q * 0.05) * (1.0 - smoothstep(300.0, 1200.0, far));
        gl_FragColor = vec4(atmoFog(col, vView * cameraPosition.y / max(cameraPosition.y + 90.0, 1.0)), 1.0);
      }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// The surface itself: only what it adds (sky, glitter, foam); whatever lies below shows through.
function seaTop(atmo, lights, M) {
  const g = new THREE.PlaneGeometry(24000, 24000);
  g.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'SeaTop',
    uniforms: { ...atmo.uniforms, ...lights, uFoam: { value: M.foam }, uGlit: { value: M.moon ? 0.05 : 1 }, uIsle: { value: new THREE.Color(...lin('#3c5c30', 0.5)) } },
    vertexShader: 'varying vec3 vW; varying vec3 vView; void main() { vW = position; vec4 mv = viewMatrix * vec4(vW, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + SEA_GLSL + /* glsl */ `
      uniform float uFoam; uniform float uGlit; uniform vec3 uIsle;
      varying vec3 vW; varying vec3 vView;
      void main() {
        vec3 V = vW - cameraPosition;
        float dist = max(length(V), 1.0);
        V /= dist;
        vec2 p = vW.xz;
        float px = max(length(fwidth(p)), 1e-4);
        vec2 flow = p + vec2(uTime * 7.0, 0.0); // the turtle's own speed
        // ripples: a handful of travelling waves, each fading out once it is too fine to draw
        vec2 gr = vec2(0.0);
        vec2 bent = flow + 9.0 * vec2(dsNoise(flow * 0.018), dsNoise(flow * 0.018 + 40.0)) + 3.0 * vec2(dsNoise(flow * 0.07 + 11.0), dsNoise(flow * 0.07 + 70.0));
        float la = 41.0, am = 0.2;
        for (int i = 0; i < 11; i++) {
          float fi = float(i);
          float a = 2.6 + (dsHash12(vec2(fi, 3.1)) - 0.5) * 4.6;
          vec2 d = vec2(cos(a), sin(a));
          float k = 6.2831853 / la;
          float w = sqrt(9.8 * k);
          gr += d * (am * k * cos(k * dot(d, bent) - w * uTime * 0.75 + fi * 1.7)) * (1.0 - smoothstep(0.2, 0.55, px / la)) * (1.0 - 0.8 * smoothstep(250.0, 1500.0, dist));
          la *= 0.71; am *= 0.77;
        }
        float gap = turtleGap(p);
        // the bow wave, folding back along the shell
        float wake = gap - 6.0 - 0.10 * max(${A.toFixed(1)} - p.x, 0.0);
        float bow = exp(-wake * wake / 60.0) * smoothstep(240.0, 60.0, p.x) * smoothstep(-420.0, 40.0, p.x);
        gr += vec2(0.4, sign(p.y) * 0.8) * bow * 0.35 * sin(wake * 0.32);
        vec3 N = safeN(vec3(-gr.x, 1.0, -gr.y));
        float NdV = clamp(dot(N, -V), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(V, N);
        R.y = abs(R.y) + 0.004;
        R = safeN(vec3(R.x, R.y + 0.08 * smoothstep(100.0, 900.0, dist), R.z));
        vec3 refl = atmoBase(R);
        // the island, mirrored: a dark green hill is all the ripples would leave of it
        {
          vec3 c = vec3(112.0, 62.0, 88.0), o = (vW - vec3(-12.0, 0.0, 0.0)) / c, d = R / c;
          float qa = dot(d, d), qb = dot(o, d), qc = dot(o, o) - 1.0, D = qb * qb - qa * qc;
          if (D > 0.0 && qb < 0.0) {
            float t = (-qb - sqrt(D)) / max(qa, 1e-6);
            vec3 hp = vW + R * max(t, 0.0);
            vec3 hn = safeN((hp - vec3(-12.0, 0.0, 0.0)) / (c * c));
            refl = mix(refl, litBy(uIsle * (0.7 + 0.8 * dsNoise(hp.xy * 0.12)) * 2.2, hn, 0.8, 0.8), smoothstep(0.0, 0.12, D));
          }
        }
        float sp = mix(700.0, 60.0, smoothstep(60.0, 2500.0, dist));
        vec3 glit = uSunLight * pow(max(dot(R, uSunDir), 0.0), sp) * (sp + 8.0) / 25.13 * 0.09 * uGlit;
        // foam: a ragged collar where the sea meets shell and skin, and lace left behind along the flanks
        vec2 fp = flow * 0.16 + 0.9 * vec2(dsNoise(flow * 0.05), dsNoise(flow * 0.05 + 9.0));
        float web = min(abs(dsNoise(fp) - 0.5), abs(dsNoise(fp * 2.3 + 5.0) - 0.5) * 1.35);
        float lace = 1.0 - smoothstep(0.02, 0.085 + px * 0.05, web);
        float swell = 0.5 + 0.5 * sin(uTime * 0.42 + p.x * 0.02);
        float collar = 1.0 - smoothstep(0.3 + 1.2 * swell, 3.4 + 3.6 * swell, gap + 4.5 * (dsNoise(flow * 0.22) - 0.5));
        float trail = (1.0 - smoothstep(4.0, 34.0 + 0.10 * max(${A.toFixed(1)} - p.x, 0.0), gap)) * smoothstep(190.0, 90.0, p.x);
        float behind = smoothstep(-60.0, -220.0, p.x) * exp(-pow(abs(p.y) / (70.0 + 0.16 * max(-p.x, 0.0)), 2.0)) * smoothstep(-1500.0, -200.0, p.x);
        float foam = max(collar * (0.55 + 0.45 * lace), lace * clamp(trail * 0.8 + bow * 0.75 + behind * 0.6, 0.0, 1.0) * smoothstep(0.3, 0.62, dsNoise(flow * 0.03) + 0.3 * collar + 0.12));
        // where the fall comes down
        vec2 fd = p - vec2(${(FALL.x - 2).toFixed(1)}, ${(-B * 0.985 - 5).toFixed(1)});
        float pool = length(fd * vec2(1.0, 1.2)) + 5.0 * (dsNoise(p * 0.3 + vec2(0.0, uTime * 1.2)) - 0.5) + 1.5 * sin(length(fd) * 1.1 - uTime * 3.0);
        foam = max(foam, 1.0 - smoothstep(7.0, 15.0, pool));
        foam *= uFoam * (1.0 - smoothstep(1.5, 6.0, px) * 0.6);
        float sun = gap < 220.0 ? sunMap(vec3(p.x, 0.4, p.y), vec3(0.0, 1.0, 0.0)) : 1.0;
        glit *= sun;
        vec3 fc = litBy(vec3(0.86), vec3(0.0, 1.0, 0.0), sun, 1.0) * 0.85;
        // at night the sea lights up where it is stirred
        vec3 live = uSparkle * vec3(0.06, 0.75, 0.85) * (foam * 0.9 + exp(-max(gap, 0.0) / 9.0) * 0.25 + 0.5 * lace * clamp(trail + behind, 0.0, 1.0) * smoothstep(0.35, 0.7, dsNoise(flow * 0.03)));
        float a = clamp(fres + foam, 0.0, 1.0);
        vec3 col = refl * fres * (1.0 - foam) + glit * (1.0 - foam) + fc * foam + live;
        // premultiplied, so fog must be shared out by hand
        vec3 full = atmoFog(col / max(a, 0.02), vView);
        gl_FragColor = vec4(mix(col, full * a, 1.0 - step(a, 0.02)) , a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1002;
  return mesh;
}

// The stream over the land, its leap off the shell, a thinner fall down the crag, and their spray.
function fallingWater(atmo, lights, topAt, streamX, streamGap, rho, edgeAt) {
  const pos = [], uv = [], idx = [];
  const strip = (pts, widths, v0) => {
    const base = pos.length / 3;
    let v = v0;
    pts.forEach((p, i) => {
      const q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
      if (i) v += Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
      const tx = q[0] - o[0], tz = q[2] - o[2], l = Math.hypot(tx, tz) || 1;
      const flat = Math.abs(p[1] - o[1]) < 0.5 * l ? 1 : 0;
      for (const s of [-1, 1]) { pos.push(p[0] + (-tz / l) * s * widths[i], p[1], p[2] + (tx / l) * s * widths[i]); uv.push(s, v, flat, i / (pts.length - 1)); }
      if (i < pts.length - 1) { const k = base + i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    });
  };
  // stream
  const run = [];
  let z = -11;
  while (z > -90) { const x = streamX(z); if (rho(x, z) > edgeAt(x, z) - 0.012) break; run.push([x, topAt(x, z) + 1.2, z]); z -= 2.2; }
  for (let i = 1; i < run.length; i++) run[i][1] = Math.min(run[i][1], run[i - 1][1]);
  strip(run, run.map((_, i) => 2.1 + i * 0.05), 0);
  // the leap
  const top = run[run.length - 1], leap = [];
  const land = -B * 0.985 - 5;
  for (let i = 0; i <= 14; i++) { const t = i / 14; leap.push([top[0] - 1.2 * t, lerp(top[1], 0, t * t * 0.9 + 0.1 * t), lerp(top[2], land, Math.pow(t, 0.8))]); }
  strip(leap, leap.map((_, i) => 3.6 + i * 0.2), 90);
  // down the crag into the pool
  const crag = [];
  for (let i = 0; i <= 14; i++) { const t = i / 14, x = -33 + 1.5 * Math.sin(i), zz = lerp(6, -13, t); crag.push([x, topAt(x, zz) + 0.8, zz]); }
  strip(crag, crag.map((_, i) => 1.1 + i * 0.06), 200);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 4));
  g.setIndex(idx);
  const group = new THREE.Group();
  const water = new THREE.Mesh(g, new THREE.ShaderMaterial({
    name: 'IsleFall',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: 'attribute vec4 aUv; varying vec4 vUv4; varying vec3 vW; varying vec3 vView; void main() { vUv4 = aUv; vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      varying vec4 vUv4; varying vec3 vW; varying vec3 vView;
      void main() {
        float fall = 1.0 - vUv4.z;
        float sp = mix(2.4, 9.0, fall);
        float n = dsNoise(vec2(vUv4.x * 4.0, vUv4.y * mix(0.7, 0.22, fall) - uTime * sp * 0.4)) * 0.55 + dsNoise(vec2(vUv4.x * 11.0, vUv4.y * mix(1.6, 0.4, fall) - uTime * sp * 0.6)) * 0.45;
        float edge = 1.0 - smoothstep(0.55, 1.0, abs(vUv4.x) + (n - 0.5) * 0.7);
        float a = edge * mix(0.75, 0.62 + 0.5 * n, fall);
        if (a < 0.01) discard;
        float sun = sunMap(vW, vec3(0.0, 0.6, -0.8));
        vec3 white = litBy(vec3(0.9), safeN(vec3(0.0, 0.7, -0.7)), sun, 1.0);
        vec3 blue = atmoBase(vec3(0.0, 0.5, 0.866)) * 0.6 + vec3(0.02, 0.09, 0.1);
        vec3 col = mix(blue, white, mix(smoothstep(0.55, 0.8, n), 0.55 + 0.45 * n, fall));
        gl_FragColor = vec4(atmoFog(col, vView), a);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  }));
  water.frustumCulled = false;
  water.renderOrder = 1003;
  group.add(water);
  // spray at the foot
  const n = 14, quad = new THREE.PlaneGeometry(1, 1), sg = new THREE.InstancedBufferGeometry();
  sg.index = quad.index;
  sg.setAttribute('position', quad.attributes.position);
  const at = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) at.set([i / n, (i * 0.618) % 1], i * 2);
  sg.setAttribute('aS', new THREE.InstancedBufferAttribute(at, 2));
  sg.instanceCount = n;
  const spray = new THREE.Mesh(sg, new THREE.ShaderMaterial({
    name: 'IsleSpray',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: /* glsl */ `
      attribute vec2 aS; uniform float uTime; varying vec2 vQ; varying vec3 vView; varying float vT; varying float vS;
      void main() {
        float t = fract(uTime * 0.13 + aS.x);
        vec3 c = vec3(${(FALL.x - 2).toFixed(1)} + (aS.y - 0.5) * 12.0 - t * 5.0, 1.0 + t * 11.0, ${land.toFixed(1)} - 1.0 - t * 4.0);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        float s = 9.0 + 17.0 * t;
        mv.xy += position.xy * s;
        vQ = position.xy * 2.0; vT = t; vS = aS.y * 50.0; vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      varying vec2 vQ; varying vec3 vView; varying float vT; varying float vS;
      void main() {
        float a = max(1.0 - length(vQ), 0.0) * smoothstep(0.25, 0.7, dsNoise(vQ * 1.8 + vS)) * smoothstep(0.0, 0.15, vT) * (1.0 - vT) * 0.6;
        if (a < 0.004) discard;
        gl_FragColor = vec4(atmoFog(uSunLight * 0.35 + uSkyLight * 0.75, vView), a);
      }`,
    transparent: true, depthWrite: false,
  }));
  spray.frustumCulled = false;
  spray.renderOrder = 1004;
  group.add(spray);
  return group;
}

// A small sailing boat, about eleven long, pointing along +x.
function boatGeometry(hull, sail, lamps) {
  const b = builder();
  const N = 10, wood = lin('#6a4428');
  const sec = (u) => { const w = 1.9 * Math.pow(Math.max(1 - Math.pow(Math.abs(u), 2.6), 0), 0.7) + 0.05, y = 1.5 + 0.9 * u * u; return [[u * 5.6, y, w], [u * 5.4, y * 0.35, w * 0.86], [u * 4.8, -0.7, 0.03]]; };
  for (let i = 0; i < N; i++) {
    const p = sec(-1 + (2 * i) / N), q = sec(-1 + (2 * (i + 1)) / N);
    for (let j = 0; j < 2; j++) {
      const c = j ? hull.map((v) => v * 0.7) : hull;
      b.quad(p[j + 1], q[j + 1], q[j], p[j], c, 4);
      const m = (v) => [v[0], v[1], -v[2]];
      b.quad(m(q[j + 1]), m(p[j + 1]), m(p[j]), m(q[j]), c, 4);
    }
    b.quad([p[0][0], 1.2, p[0][2] * 0.9], [q[0][0], 1.2, q[0][2] * 0.9], [q[0][0], 1.2, -q[0][2] * 0.9], [p[0][0], 1.2, -p[0][2] * 0.9], wood, 6);
  }
  b.rod([[0.8, 1, 0], [0.8, 12.5, 0]], 0.13, wood, 6);
  b.rod([[-4.2, 3.0, 0.5], [0.8, 3.0, 0]], 0.09, wood, 6);
  const S = 6;
  const main = (u, v) => { const x = lerp(0.6, -4.2, u * (1 - v)), y = lerp(3.1, 12.2, v); return [x, y + 0.4 * u * (1 - v), 0.5 * u * (1 - v) + 1.1 * Math.sin(u * 3.14) * (1 - v) * (0.4 + v)]; };
  const jib = (u, v) => { const x = lerp(1.0, 5.6, u * (1 - v)), y = lerp(2.4, 10.6, v); return [x, y, 1.0 * Math.sin(u * 3.14) * (1 - v) * (0.4 + v)]; };
  for (const f of [main, jib]) for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) b.quad(f(i / S, j / S), f((i + 1) / S, j / S), f((i + 1) / S, (j + 1) / S), f(i / S, (j + 1) / S), sail, 7);
  b.box(-4.6, 3.1, 0, 0.5, 0.6, 0.5, lin('#ffd890'), 3, lamps * 1.6);
  return b.geometry();
}

function boats(atmo, lights, M, rng, addUpdater, onRim) {
  const group = new THREE.Group();
  const hulls = ['#f4ece0', '#2f7c8c', '#c0482f', '#e0a03c', '#3c5c8c'], sails = ['#fff6e4', '#f0b48c', '#fff6e4', '#e87c5c', '#fdeec8'];
  const mats = litSolid(atmo, lights, null, {
    name: 'IsleBoats', side: THREE.DoubleSide, pars: SEA_GLSL + 'uniform vec3 uLamp;', uniforms: { uLamp: { value: new THREE.Color(...lin('#ffb860', 3.2)) } },
    surface: /* glsl */ `
      if (kind > 2.5 && kind < 3.5) glow = uLamp * vInfo.y;
      if (kind > 6.5) { alb *= 0.88 + 0.14 * step(0.08, fract(vO.y * 0.55)); glow = alb * uSunLight * 0.22 * max(-dot(N, uSunDir), 0.0); }`,
  }).material;
  const list = [];
  // moored
  [[1.985, 1.1, 1.3], [2.06, 1.13, -1.7], [2.13, 1.16, 1.5], [2.2, 1.1, 1.4], [2.29, 1.12, -1.5]].forEach(([a, r, yaw], i) => { const [x, z] = onRim(a, r); list.push({ x, z, yaw: a + yaw, k: 0.85, i }); });
  // keeping pace
  list.push({ x: 60, z: -188, yaw: 0.12, k: 1.25, i: 0, go: 1 }, { x: 118, z: -152, yaw: 0.1, k: 1.0, i: 1, go: 1 }, { x: -92, z: -214, yaw: 0.05, k: 1.3, i: 3, go: 1 }, { x: 262, z: 92, yaw: 0, k: 1.4, i: 4, go: 1 }, { x: -230, z: -96, yaw: 0.1, k: 1.3, i: 2, go: 1 });
  const geos = hulls.map((h, i) => boatGeometry(lin(h), lin(sails[i]), M.lamps));
  const wk = [];
  for (const o of list) {
    const m = new THREE.Mesh(geos[o.i % geos.length], mats);
    m.scale.setScalar(o.k);
    group.add(m);
    addUpdater((t) => {
      const p = o.x * 0.7 + o.z * 0.3, dx = o.go ? 9 * Math.sin(t * 0.05 + p) : 0, dz = o.go ? 5 * Math.sin(t * 0.037 + p * 2) : 0;
      m.position.set(o.x + dx, 0.25 * Math.sin(t * 0.9 + p), o.z + dz);
      m.rotation.set(0.05 * Math.sin(t * 0.8 + p) + (o.go ? 0.1 : 0), o.yaw, 0.04 * Math.sin(t * 1.0 + p * 1.7), 'YXZ');
      if (o.go && m.userData.wake) m.userData.wake.position.set(m.position.x, 0.12, m.position.z);
    });
    if (o.go) {
      const w = new THREE.Mesh(wakeGeometry(), wakeMaterial(atmo, lights));
      w.scale.set(o.k, 1, o.k);
      w.rotation.y = o.yaw;
      w.renderOrder = 1003;
      m.userData.wake = w;
      wk.push(w);
      group.add(w);
    }
  }
  return group;
}
let wakeG = null;
function wakeGeometry() {
  wakeG = new THREE.PlaneGeometry(52, 26);
  wakeG.rotateX(-Math.PI / 2);
  wakeG.translate(-20, 0, 0);
  return wakeG;
}
function wakeMaterial(atmo, lights) {
  return new THREE.ShaderMaterial({
    name: 'BoatWake',
    uniforms: { ...atmo.uniforms, ...lights },
    vertexShader: 'varying vec3 vP; varying vec3 vView; void main() { vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: NOISE_GLSL + ATMO_GLSL + LIT_GLSL + /* glsl */ `
      varying vec3 vP; varying vec3 vView;
      void main() {
        float back = 6.0 - vP.x;
        float arm = abs(vP.z) - 0.6 - back * 0.2;
        float n = dsNoise(vec2(vP.x + uTime * 7.0, vP.z) * 0.8);
        float a = exp(-arm * arm * 1.6) * step(0.0, back) + 0.6 * exp(-vP.z * vP.z * 0.5) * smoothstep(8.0, 14.0, back);
        a *= smoothstep(0.35, 0.7, n) * exp(-back * 0.06) * 0.8 * (1.0 - smoothstep(38.0, 50.0, back));
        if (a < 0.01) discard;
        gl_FragColor = vec4(atmoFog(uSunLight * 0.4 + uSkyLight * 0.8, vView), a);
      }`,
    transparent: true, depthWrite: false,
  });
}
