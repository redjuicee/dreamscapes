import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, ATMO_GLSL, withAtmosphere } from '../atmosphere.js';
import { limb, paint, puff } from '../natureKit.js';
import { buildTerrain } from '../terrain.js';
import { createParticles } from '../particles.js';
import { fbm2, heading, lin, smoothstep, sunDirection } from '../util.js';

const PALETTES = [
  { zenith: '#232657', horizon: '#ff9a62', ground: '#2a1a24', sun: '#ff9d5c', sand: '#d08a52', shade: '#6f6fd0' },
  { zenith: '#2c2150', horizon: '#ff8f80', ground: '#2a1726', sun: '#ff8f66', sand: '#d68a62', shade: '#7c6cd4' },
  { zenith: '#1d2d5c', horizon: '#ffb36e', ground: '#241c22', sun: '#ffb070', sand: '#cf9a5c', shade: '#6378d0' },
];

// One dune: a long gentle windward slope and a short steep slip face.
function duneProfile(s, k) {
  const up = s < k ? s / k : (1 - s) / (1 - k);
  return up * up * (3 - 2 * up);
}

// Wind ripples drawn per pixel on top of the baked terrain colour: thin stripes across the wind
// that catch the low sun on lit slopes and fade out before they get small enough to shimmer.
function addSandRipples(material, wind) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.uniforms.uRippleDir = { value: wind };
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying vec3 vSand;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSand = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('varying vec3 vAtmoView;', 'varying vec3 vAtmoView;\nvarying vec3 vSand;\nuniform vec2 uRippleDir;')
      .replace(
        'gl_FragColor.rgb = atmoFog(',
        /* glsl */ `{
          vec2 w = vSand.xz;
          float px = max(fwidth(w.x), fwidth(w.y));
          // broad, faint undulations keep the big slopes from looking airbrushed
          float along = dot(w, uRippleDir);
          float drift = dsNoise(vec2(along * 0.05, dot(w, vec2(-uRippleDir.y, uRippleDir.x)) * 0.012) + 5.0);
          gl_FragColor.rgb *= 0.9 + 0.2 * drift;
          float ph = along / 1.7;
          float fw = fwidth(ph);
          if (px < 0.9) {
            ph += dsNoise(w * 0.045) * 2.2 + dsNoise(w * 0.17) * 0.6;
            float r = sin(ph * 6.2832) + 0.35 * sin(ph * 12.566 + 1.0);
            float lum = dot(gl_FragColor.rgb, vec3(0.3, 0.55, 0.15));
            float amp = 0.16 * (1.0 - smoothstep(0.12, 0.45, fw)) * mix(0.45, 1.0, smoothstep(0.02, 0.25, lum));
            gl_FragColor.rgb *= 1.0 + amp * r * (0.6 + 0.4 * drift);
          }
          if (px < 0.14) {
            // up close, single grains, and a few of mica that flash as you pass
            float grain = dsHash12(floor(w * 7.0)) - 0.5;
            float mica = dsHash12(floor(w * 9.0) + 71.0);
            float flash = step(0.9975, mica) * smoothstep(0.9, 1.0, fract(mica * 731.0 + dot(normalize(vAtmoView), vec3(31.0, 17.0, 23.0))));
            gl_FragColor.rgb *= 1.0 + (0.14 * grain + 9.0 * flash) * (1.0 - smoothstep(0.05, 0.14, px));
          }
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dune-sand';
}

// A camel about two units tall at the hump, facing +x, with its load. Seen small, against the light,
// so it is a silhouette with a warm edge. Legs come in two poses, for a slow walk.
function camelGeometry(pose, rider, light) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const parts = [];
  const hide = lin('#6a4a34');
  const cloth = lin(rider ? '#9a3a34' : '#5a5270');
  const add = (g, c) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (out !== g) g.dispose();
    out.deleteAttribute('uv');
    const L = light.sunDir;
    parts.push(paint(out, (x, y, z, nx, ny, nz) => {
      const d = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
      return [0, 1, 2].map((k) => c[k] * (light.sun[k] * d * 0.7 + light.sky[k] * (0.4 + 0.3 * ny)));
    }));
  };
  const body = puff(V(0, 1.35, 0), 0.62, 0.62, 1, 0.03);
  body.scale(1.35, 1, 0.62);
  add(body, hide);
  add(puff(V(0, 1.78, 0), 0.27, 1.05, 1, 0), hide); // hump
  add(limb(V(0.7, 1.35, 0), V(1.12, 1.25, 0), 0.17, 0.12, 6), hide); // the neck dips, then rises
  add(limb(V(1.08, 1.22, 0), V(1.38, 2.0, 0), 0.12, 0.085, 6), hide);
  add(limb(V(1.32, 2.0, 0), V(1.72, 1.9, 0), 0.11, 0.06, 6), hide);
  add(limb(V(-0.78, 1.45, 0), V(-0.95, 0.95, 0), 0.04, 0.02, 4), hide);
  const swing = pose ? 0.26 : -0.26;
  [[0.52, 0.17, 1], [0.52, -0.17, -1], [-0.5, 0.17, -1], [-0.5, -0.17, 1]].forEach(([x, z, s]) => {
    const knee = V(x + s * swing * 0.45 + 0.04, 0.62, z);
    add(limb(V(x, 1.2, z), knee, 0.12, 0.06, 5), hide);
    add(limb(knee, V(x + s * swing, 0, z), 0.06, 0.05, 5), hide);
  });
  const pack = puff(V(-0.02, 1.62, 0), 0.36, 0.7, 1, 0.05);
  pack.scale(1.1, 1, 1.25);
  add(pack, cloth);
  if (rider) {
    add(limb(V(0.02, 1.85, 0), V(0, 2.5, 0), 0.2, 0.12, 6), lin('#d8c8b0'));
    add(puff(V(0, 2.62, 0), 0.14, 1, 1, 0), lin('#8a3a40'));
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

// Sand streaming off the crests: soft streaks that hug the ridge line and thin out downwind.
function spindrift(atmo, { spots, wind, color, rng }) {
  const n = spots.length;
  const a = new Float32Array(n * 3);
  const s = new Float32Array(n * 2);
  spots.forEach((p, i) => {
    a.set(p, i * 3);
    s.set([rng.next(), rng.range(0.6, 1.4)], i * 2);
  });
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, -0.5, 0, 1, -0.5, 0, 1, 0.5, 0, 0, -0.5, 0, 1, 0.5, 0, 0, 0.5, 0], 3));
  g.setAttribute('aAt', new THREE.InstancedBufferAttribute(a, 3));
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s, 2));
  g.instanceCount = n;
  const m = new THREE.ShaderMaterial({
    name: 'Spindrift',
    uniforms: { ...atmo.uniforms, uWindDir: { value: new THREE.Vector3(wind.x, 0, wind.y) }, uTint: { value: color } },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uWindDir;
      attribute vec3 aAt;
      attribute vec2 aSeed;
      varying vec2 vQ;
      varying vec3 vViewPos;
      varying float vA;
      void main() {
        float life = fract(uTime * 0.12 * aSeed.y + aSeed.x);
        float len = 26.0 * aSeed.y * (0.5 + life);
        vec3 p = aAt + uWindDir * (life * 22.0 + position.x * len);
        p.y += 0.4 + position.x * 2.4 * aSeed.y + (position.y + 0.3) * (2.0 + 6.0 * position.x);
        vQ = vec2(position.x, position.y);
        float gust = smoothstep(0.35, 0.75, 0.5 + 0.5 * sin(uTime * 0.23 + aAt.x * 0.006 + aAt.z * 0.004));
        vA = sin(life * 3.14159) * gust;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vViewPos = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader:
      NOISE_GLSL +
      ATMO_GLSL +
      /* glsl */ `
      uniform vec3 uTint;
      varying vec2 vQ;
      varying vec3 vViewPos;
      varying float vA;
      void main() {
        float across = exp(-vQ.y * vQ.y * 16.0) * (1.0 - smoothstep(0.25, 0.5, abs(vQ.y)));
        float along = smoothstep(0.0, 0.4, vQ.x) * (1.0 - vQ.x) * (1.0 - vQ.x) * 1.8;
        float wisp = 0.4 + 0.9 * dsNoise(vec2(vQ.x * 5.0 - uTime * 0.9, vQ.y * 6.0));
        // looking along the wind a streak shrinks to a scratch: let it go before that
        float broad = 1.0 - smoothstep(0.12, 0.4, fwidth(vQ.y));
        float a = across * along * wisp * vA * broad * 0.13;
        gl_FragColor = vec4(atmoFog(uTint, vViewPos), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return mesh;
}

export default {
  id: 'dune-dusk',
  title: 'Dune Dusk',
  subtitle: 'Last light raking across the sand sea',
  swatch: ['#f0a160', '#3a2c68'],
  seed: 7,

  build({ scene, atmo, rng, noise, addUpdater }) {
    const P = rng.pick(PALETTES);
    const look = rng.range(-10, 10);
    const side = rng.sign();
    const sunAz = look + side * rng.range(58, 72);
    const sunDir = sunDirection(sunAz, rng.range(7, 10));
    // A young crescent, low in the sky on the far side from the sun and well inside the frame.
    const moonDir = sunDirection(look - side * rng.range(8, 20), rng.range(9, 13));
    const ox = rng.range(0, 1000);
    const windAngle = (sunAz + rng.range(-25, 25)) * (Math.PI / 180);
    const wa = Math.cos(windAngle);
    const wb = Math.sin(windAngle);

    atmo.set({
      zenith: P.zenith,
      horizon: P.horizon,
      ground: P.ground,
      skyCurve: 0.4,
      sunDir,
      sunColor: [P.sun, 1],
      glow: [1.0, 6, 60, 0.8],
      horizonGlow: 1.2,
      fog: { density: 0.00022, falloff: 0.004, base: 0, tint: [P.horizon, 0.15] },
      clouds: { cover: rng.range(0.05, 0.25), scale: 0.9, lit: ['#ffb08a', 1.2], shade: '#4d3a66', opacity: 0.8, height: 0.2 },
      stars: 0.07,
      milkyWay: 0,
      moon: { dir: moonDir, color: ['#fff3dc', 2.2], sizeDeg: 0.85, phase: rng.range(0.45, 0.7) },
    });

    const height = (x, z) => {
      const warp = fbm2(noise, x / 700 + ox, z / 700, 3) * 0.9;
      const along = (x * wb - z * wa) / 230 + warp;
      const across = (x * wa + z * wb) / 420;
      const amp = 0.55 + 0.45 * fbm2(noise, across + ox, along * 0.15, 2);
      const small = duneProfile(((along % 1) + 1) % 1, 0.78) * 34 * amp;
      const bigPhase = (x * wb - z * wa) / 900 + warp * 0.5;
      const big = duneProfile(((bigPhase % 1) + 1) % 1, 0.72) * 95 * (0.6 + 0.4 * fbm2(noise, x / 1500, z / 1500 + ox, 2));
      const far = 90 * smoothstep(800, 3000, -z) * (0.5 + 0.5 * fbm2(noise, x / 1200 + ox, z / 1200, 3));
      return small + big + far;
    };

    // Warm sun on the crests against a cool violet sky fill in the troughs; the sand is a little
    // paler where it lies in shadow so the fill reads as blue rather than brown.
    const light = { sunDir, sun: lin(P.sun, 4.8), sky: lin(P.shade, 0.7), ground: lin(P.ground, 0.35) };
    const sand = lin(P.sand);
    const pale = lin('#d9c2b0');
    const albedo = (x, z, h, nx, ny, nz, shadow) => {
      const v = 0.9 + 0.1 * noise.noise(x / 50 + ox, z / 50);
      const lit = shadow * smoothstep(0, 0.3, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
      const k = 0.25 * (1 - lit);
      return [0, 1, 2].map((i) => (sand[i] + (pale[i] - sand[i]) * k) * v);
    };
    const desert = {
      atmo,
      albedo,
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 3,
      aoStrength: 0.01,
      rim: lin(P.horizon, 0.12),
    };
    const fwd = heading(look);
    // Two grids: a fine one around the camera's path, so crests near you are knife-sharp, laid just
    // above a coarse one that carries the dunes to the horizon.
    const NEAR = 2300;
    const nc = [fwd.x * 420, fwd.z * 420 + 60];
    const terrain = buildTerrain({ ...desert, size: NEAR, segments: 420, center: nc, height, shadowReach: 0.5 });
    const outside = (x, z) => smoothstep(NEAR / 2 - 150, NEAR / 2 - 10, Math.max(Math.abs(x - nc[0]), Math.abs(z - nc[1])));
    const distant = buildTerrain({
      ...desert,
      size: 6400,
      segments: 250,
      center: [0, -2300],
      height: (x, z) => height(x, z) - 34 * (1 - outside(x, z)) - 0.4,
      shadowReach: 0.4,
    });
    for (const g of [terrain, distant]) {
      addSandRipples(g.mesh.material, new THREE.Vector2(wb, -wa));
      scene.add(g.mesh);
    }

    // Find crests in view: points that stand above the sand on both sides, across the wind.
    const right = heading(look + 90);
    const crests = [];
    for (let i = 0; i < 9000 && crests.length < 420; i++) {
      const v = rng.range(90, 1250);
      const u = rng.range(-0.62, 0.62) * v;
      const x = fwd.x * v + right.x * u;
      const z = fwd.z * v + right.z * u + 120;
      const h = terrain.heightAt(x, z);
      const e = 16;
      if (h - terrain.heightAt(x + wb * e, z - wa * e) > 2.6 && h - terrain.heightAt(x - wb * e, z + wa * e) > 1.2) crests.push([x, h, z]);
    }
    if (crests.length) {
      const drift = new THREE.Color(...lin(P.sun, 0.8)).lerp(new THREE.Color(...lin(P.sand, 0.8)), 0.5);
      scene.add(spindrift(atmo, { spots: crests, wind: new THREE.Vector2(wb, -wa), color: drift, rng }));
    }

    // A caravan crossing the middle distance, walking so slowly that you notice only when you look back.
    {
      const caravan = lin(P.shade, 0.55);
      const geos = [0, 1, 2, 3].map((k) => camelGeometry(k % 2, k > 1, { sunDir, sun: lin(P.sun, 3.2), sky: caravan }));
      const material = withAtmosphere(new THREE.MeshBasicMaterial({ vertexColors: true }), atmo);
      const way = -side; // away from the sun, so they are seen lit from behind
      const count = 9;
      const meshes = geos.map((g) => {
        const m = new THREE.InstancedMesh(g, material, count);
        m.frustumCulled = false;
        m.setColorAt(0, new THREE.Color(1, 1, 1)); // so the first compile already knows about tints
        scene.add(m);
        return m;
      });
      let v0 = 560;
      let way0 = v0;
      const u0 = -130 * way;
      const mat = new THREE.Matrix4();
      const none = new THREE.Matrix4().makeScale(0, 0, 0);
      const X = new THREE.Vector3();
      const Y = new THREE.Vector3();
      const Z = new THREE.Vector3();
      const tone = new THREE.Color();
      const spot = (d) => {
        const u = u0 + way * d;
        const v = v0 + 26 * Math.sin(u * 0.011) + u * 0.08;
        const x = fwd.x * v + right.x * u;
        const z = fwd.z * v + right.z * u + 120;
        return [x, terrain.heightAt(x, z), z];
      };
      const S = 2.7;
      // Pick the line across the dunes that stays in sight for longest, now and as you drift closer.
      const seen = (p, eye) => {
        for (let k = 1; k < 24; k++) {
          const f = k / 24;
          if (terrain.heightAt(eye[0] + (p[0] - eye[0]) * f, eye[2] + (p[2] - eye[2]) * f) > eye[1] + (p[1] + S * 0.8 - eye[1]) * f) return false;
        }
        return true;
      };
      const eyes = [0, 260].map((d) => {
        const [x, z] = [fwd.x * d, fwd.z * d + 120];
        return [x, terrain.heightAt(x, z) + 14, z];
      });
      let best = -1;
      for (const v of Array.from({ length: 24 }, (_, i) => 380 + i * 22)) {
        v0 = v;
        let score = 0;
        for (let d = -90; d < 260; d += 10) for (const eye of eyes) if (seen(spot(d), eye)) score += 1 - v / 2400;
        if (score > best) [best, way0] = [score, v];
      }
      v0 = way0;
      addUpdater((t) => {
        for (let i = 0; i < count; i++) {
          const d = 0.75 * t - i * 11.5 + (i % 3) * 1.4;
          const p = spot(d);
          const q = spot(d + 3);
          X.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]).normalize();
          Z.set(X.x, 0, X.z).cross(Y.set(0, 1, 0)).normalize();
          Y.crossVectors(Z, X);
          mat.makeBasis(X, Y, Z).scale(new THREE.Vector3(S, S, S));
          mat.setPosition(p[0], p[1] - 0.12, p[2]);
          const rider = i === 0 || i === 4 || i === 7 ? 2 : 0;
          const pose = Math.floor(t * 0.7 + i * 0.37) % 2;
          meshes.forEach((m, k) => m.setMatrixAt(i, k === rider + pose ? mat : none));
          // they darken as they walk through a dune's shadow
          const sunlit = 0.4 + 0.6 * terrain.shadowAt(p[0], p[2]);
          for (const m of meshes) m.setColorAt(i, tone.setRGB(sunlit, sunlit * (0.94 + 0.06 * sunlit), sunlit));
        }
        for (const m of meshes) {
          m.instanceMatrix.needsUpdate = true;
          m.instanceColor.needsUpdate = true;
        }
      });
    }

    // Fine sand motes drifting on the wind, too small to read as blurry discs.
    const dust = createParticles({
      rng,
      count: 500,
      box: [120, 30, 120],
      color: [P.sun, 1.2],
      size: 0.05,
      velocity: [Math.sin(windAngle) * 1.6, 0.05, -Math.cos(windAngle) * 1.6],
      sway: 0.6,
      opacity: 0.5,
      twinkle: 0.5,
    });
    // Keep them away from the lens, where even a small mote becomes a smudge.
    dust.object.material.vertexShader = dust.object.material.vertexShader.replace('smoothstep(0.4, 2.5, dist)', 'smoothstep(6.0, 16.0, dist)');
    scene.add(dust.object);
    addUpdater(dust.update);

    const groundAt = (x, z) => {
      let h = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) h = Math.max(h, terrain.heightAt(x + i * 30, z + j * 30));
      return h;
    };
    let smoothY = null;
    return {
      post: {
        exposure: 0.95,
        bloom: [0.35, 0.5, 1.3],
        godRays: { strength: 0.3, threshold: 3.0, tint: '#ffc08a' },
        vignette: 0.42,
        grade: { contrast: 1.12, saturation: 1.15, lift: '#0a0618' },
      },
      cameraAt(t, pos, target) {
        const travel = 650 * Math.sin(t * 0.005);
        const x = fwd.x * travel + Math.sin(t * 0.02) * 40;
        const z = fwd.z * travel + 120;
        const y = groundAt(x, z) + 14;
        smoothY = smoothY === null ? y : smoothY + (y - smoothY) * 0.02;
        pos.set(x, Math.max(smoothY, y - 8), z);
        const aim = heading(look + Math.sin(t * 0.015) * 10);
        target.set(pos.x + aim.x * 400, pos.y - 14, pos.z + aim.z * 400);
      },
    };
  },
};
