import * as THREE from 'three';

// Daylight falling through arched openings (windows, doorways) into a dark, hazy place. Each opening
// throws a parallel beam. Both halves are worked out exactly per pixel, with no ray marching and no
// extra passes: beamLight() is the bright shape on whatever the beam lands on, and beamAir() is the
// glow of the haze along the line of sight, cut off at the surface behind it.
//
// openings: [{ sill: Vector3 (middle of the bottom edge), normal: Vector3 (level, into the room),
//              half, height, toLight: Vector3, color: [r, g, b] linear, reach }]
export function beamUniforms(openings, { air = 0.012, phase = 0.6 } = {}) {
  return {
    uBeamSill: { value: openings.map((o) => o.sill.clone()) },
    uBeamN: { value: openings.map((o) => o.normal.clone().normalize()) },
    uBeamSize: { value: openings.map((o) => new THREE.Vector3(o.half, o.height, 1 / o.reach)) },
    uBeamL: { value: openings.map((o) => o.toLight.clone().normalize()) },
    uBeamCol: { value: openings.map((o) => new THREE.Color(...o.color)) },
    uBeamAir: { value: new THREE.Vector2(air, phase) }, // how thick the haze is; how much it favours looking into the light
  };
}

// Needs NOISE_GLSL and a uTime uniform.
export const beamsGlsl = (count) => /* glsl */ `
#define BEAMS ${count}
uniform vec3 uBeamSill[BEAMS];
uniform vec3 uBeamN[BEAMS];
uniform vec3 uBeamSize[BEAMS];
uniform vec3 uBeamL[BEAMS];
uniform vec3 uBeamCol[BEAMS];
uniform vec2 uBeamAir;

// Signed distance to an arch of half width w and height h standing on v = 0.
float archShape(vec2 q, float w, float h) {
  float top = q.y - (h - w);
  float side = top > 0.0 ? length(vec2(q.x, top)) - w : abs(q.x) - w;
  return max(side, -q.y);
}

// Follow p back towards the light until it meets the plane of the opening: x across, y up, z how far.
vec3 beamPlane(int i, vec3 p) {
  float ln = min(dot(uBeamL[i], uBeamN[i]), -0.05);
  float s = dot(uBeamSill[i] - p, uBeamN[i]) / ln;
  vec3 q = p + uBeamL[i] * s - uBeamSill[i];
  return vec3(q.x * uBeamN[i].z - q.z * uBeamN[i].x, q.y, s);
}

float beamMask(int i, vec3 p) {
  vec3 q = beamPlane(i, p);
  if (q.z < 0.0) return 0.0;
  float soft = 0.12 + q.z * 0.022;
  return (1.0 - smoothstep(-soft, soft, archShape(q.xy, uBeamSize[i].x, uBeamSize[i].y))) * exp(-q.z * uBeamSize[i].z);
}

vec3 beamLight(vec3 p, vec3 n, float wrap) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < BEAMS; i++) {
    float d = max(mix(dot(n, uBeamL[i]), 1.0, wrap), 0.0);
    if (d > 0.0) sum += uBeamCol[i] * d * beamMask(i, p);
  }
  return sum;
}

// The haze is thickest along the middle of a beam and thins to nothing at its edge (1 - r * r across
// an ellipse), which has a tidy integral along a straight line.
vec3 beamAir(vec3 ro, vec3 rd, float dist) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < BEAMS; i++) {
    vec3 a = beamPlane(i, ro);
    vec3 b = beamPlane(i, ro + rd) - a;
    vec2 k = vec2(1.0 / (uBeamSize[i].x * 1.12), 2.0 / (uBeamSize[i].y * 1.06));
    vec2 o = vec2(a.x, a.y - uBeamSize[i].y * 0.5) * k;
    vec2 d = b.xy * k;
    float A = max(dot(d, d), 1e-6);
    float tc = -dot(o, d) / A;
    vec2 near = o + d * tc;
    float K = 1.0 - dot(near, near);
    if (K <= 1e-4) continue;
    float hl = sqrt(K / A);
    // only the stretch in front of us, short of the surface, and on this side of the opening
    float lo = max(tc - hl, 7.0); // haze right at the eye would veil the whole view
    float hi = min(tc + hl, dist);
    if (abs(b.z) > 1e-5) {
      float ts = -a.z / b.z;
      if (b.z > 0.0) lo = max(lo, ts); else hi = min(hi, ts);
    } else if (a.z < 0.0) continue;
    if (hi <= lo) continue;
    float x0 = lo - tc;
    float x1 = hi - tc;
    float mass = max(K * ((x1 - x0) - (x1 * x1 * x1 - x0 * x0 * x0) / (3.0 * hl * hl)), 0.0);
    mass = 11.0 * (1.0 - exp(-mass / 11.0)); // looking along a beam should not white out the view
    float tm = (lo + hi) * 0.5;
    vec3 m = a + b * tm;
    float shafts = 0.55 + 0.9 * dsNoise(vec2(m.x * 1.1 + float(i) * 7.0, uTime * 0.03)) * dsNoise(vec2(m.x * 0.37 + 3.0, m.y * 0.12 - uTime * 0.02)) * 2.0;
    float look = max(dot(rd, uBeamL[i]), 0.0);
    sum += uBeamCol[i] * mass * shafts * exp(-max(m.z, 0.0) * uBeamSize[i].z) * mix(1.0 - uBeamAir.y, 1.0 + uBeamAir.y, look * look * look);
  }
  return sum * uBeamAir.x;
}
`;
