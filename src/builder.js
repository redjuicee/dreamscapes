import * as THREE from 'three';

// A tiny mesh builder for towns and streets: boxes, turned shapes and rods collected into one merged
// geometry. Every vertex has a colour, a surface kind (each scene's shader decides what it means) and
// an emission: zero is lit by the scene, anything above glows by itself.
export function builder() {
  const pos = [];
  const nor = [];
  const col = [];
  const inf = [];
  let M = new THREE.Matrix4();
  let NM = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const vert = (p, n, c, k, e) => {
    v.set(...p).applyMatrix4(M);
    pos.push(v.x, v.y, v.z);
    v.set(...n).applyMatrix3(NM).normalize();
    nor.push(v.x, v.y, v.z);
    col.push(...c);
    inf.push(k, e);
  };
  const api = {
    at(x, y, z, ry = 0, rx = 0, rz = 0) {
      M = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
      NM = new THREE.Matrix3().getNormalMatrix(M);
      return api;
    },
    home: () => api.at(0, 0, 0),
    // corners counter-clockwise seen from the front; colours may differ per corner
    quad(a, b, c, d, color, k = 0, e = 0, colors = null) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const wx = d[0] - a[0], wy = d[1] - a[1], wz = d[2] - a[2];
      let n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      const l = Math.hypot(...n) || 1;
      n = n.map((q) => q / l);
      const cs = colors ?? [color, color, color, color];
      for (const i of [0, 1, 2, 0, 2, 3]) vert([a, b, c, d][i], n, cs[i], k, e);
    },
    box(cx, cy, cz, w, h, d, color, k = 0, e = 0) {
      const [x0, x1, y0, y1, z0, z1] = [cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, cz - d / 2, cz + d / 2];
      const q = (a, b, c, f) => api.quad(a, b, c, f, color, k, e);
      q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
      q([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
      q([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
      q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
      q([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
      q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    },
    // a smooth surface of revolution about the y axis: profile of [radius, height]
    lathe(cx, cy, cz, profile, seg, color, k = 0, e = 0, sweep = Math.PI * 2, a0 = 0) {
      const bends = profile.slice(1).map(([r1, y1], j) => {
        const [r0, y0] = profile[j];
        const l = Math.hypot(r1 - r0, y1 - y0) || 1;
        return [(y1 - y0) / l, -(r1 - r0) / l];
      });
      // round off gentle bends, keep hard edges
      const normal = (j, end) => {
        const a = bends[j];
        const o = bends[j + end];
        return o && a[0] * o[0] + a[1] * o[1] > 0.45 ? [a[0] + o[0], a[1] + o[1]] : a;
      };
      for (let j = 0; j < profile.length - 1; j++) {
        const [r0, y0] = profile[j];
        const [r1, y1] = profile[j + 1];
        const n0 = normal(j, -1);
        const n1 = normal(j, 1);
        for (let i = 0; i < seg; i++) {
          const p = (a, r, y, m) => [[cx + Math.cos(a) * r, cy + y, cz - Math.sin(a) * r], [Math.cos(a) * m[0], m[1], -Math.sin(a) * m[0]]];
          const [a, b] = [a0 + (sweep * i) / seg, a0 + (sweep * (i + 1)) / seg];
          const c = [p(a, r0, y0, n0), p(b, r0, y0, n0), p(b, r1, y1, n1), p(a, r1, y1, n1)];
          for (const q of [0, 1, 2, 0, 2, 3]) vert(c[q][0], c[q][1], Array.isArray(color[0]) ? color[q < 2 ? j : j + 1] : color, k, e);
        }
      }
    },
    // a thin rod through a list of points
    rod(pts, r, color, k = 0, e = 0, sides = 5) {
      const A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3();
      for (let i = 0; i < pts.length - 1; i++) {
        A.set(...pts[i]);
        B.set(...pts[i + 1]);
        D.subVectors(B, A);
        const L = D.length();
        if (L < 1e-5) continue;
        D.divideScalar(L);
        A.addScaledVector(D, -r * 0.6); // overlap a little so the bends stay closed
        B.addScaledVector(D, r * 0.6);
        X.set(0, 1, 0);
        if (Math.abs(D.y) > 0.9) X.set(1, 0, 0);
        X.cross(D).normalize();
        Y.crossVectors(D, X);
        const ring = (P, a) => {
          const c = Math.cos(a), s = Math.sin(a);
          const n = [X.x * c + Y.x * s, X.y * c + Y.y * s, X.z * c + Y.z * s];
          return [[P.x + n[0] * r, P.y + n[1] * r, P.z + n[2] * r], n];
        };
        for (let s = 0; s < sides; s++) {
          const [a, b] = [(s / sides) * 6.28319, ((s + 1) / sides) * 6.28319];
          const c = [ring(A, a), ring(A, b), ring(B, b), ring(B, a)];
          for (const q of [0, 1, 2, 0, 2, 3]) vert(c[q][0], c[q][1], color, k, e);
        }
      }
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 2));
      g.computeBoundingSphere();
      return g;
    },
  };
  return api;
}
