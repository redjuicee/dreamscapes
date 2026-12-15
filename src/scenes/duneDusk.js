import * as THREE from 'three';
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
          float warp = dsNoise(w * 0.045) * 2.2 + dsNoise(w * 0.17) * 0.6;
          float ph = dot(w, uRippleDir) / 1.7 + warp;
          float fw = fwidth(ph);
          float r = sin(ph * 6.2832) + 0.35 * sin(ph * 12.566 + 1.0);
          float lum = dot(gl_FragColor.rgb, vec3(0.3, 0.55, 0.15));
          float amp = 0.16 * (1.0 - smoothstep(0.12, 0.45, fw)) * mix(0.45, 1.0, smoothstep(0.02, 0.25, lum));
          gl_FragColor.rgb *= 1.0 + amp * r * (0.55 + 0.45 * dsNoise(w * 0.08 + 3.0));
        }
        gl_FragColor.rgb = atmoFog(`,
      );
  };
  material.customProgramCacheKey = () => 'dune-sand';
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
      stars: 0.12,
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
    const terrain = buildTerrain({
      atmo,
      size: 6400,
      segments: 440,
      center: [0, -2300],
      height,
      albedo: (x, z, h, nx, ny, nz, shadow) => {
        const v = 0.9 + 0.1 * noise.noise(x / 50 + ox, z / 50);
        const lit = shadow * smoothstep(0, 0.3, nx * sunDir.x + ny * sunDir.y + nz * sunDir.z);
        const k = 0.25 * (1 - lit);
        return [0, 1, 2].map((i) => (sand[i] + (pale[i] - sand[i]) * k) * v);
      },
      sunDir,
      sun: light.sun,
      sky: light.sky,
      ground: light.ground,
      shadowSoftness: 3,
      shadowReach: 0.6,
      aoStrength: 0.01,
      rim: lin(P.horizon, 0.12),
    });
    addSandRipples(terrain.mesh.material, new THREE.Vector2(wb, -wa));
    scene.add(terrain.mesh);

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

    const fwd = heading(look);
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
