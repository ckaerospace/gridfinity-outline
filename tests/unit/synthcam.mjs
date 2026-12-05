// Synthetic pinhole camera for tests: look-at pose above the A4 sheet, exact projection, the 16 marker corners the app fits its homography to.
// World = sheet frame: mm, x right, y down, z into the paper (a point h mm above the sheet has z = -h).
import { SHEET, markerCorners } from '../../dist/js/sheetdef.js';
import { convexHull, applyH, inv3 } from '../../dist/js/geom.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Camera at nadir N (sheet mm) and height D, aimed at `target` on the sheet, image x axis turned by `roll` degrees from the sheet x axis.
export function makeCamera({ f, w, h, N, D, target = [105, 148.5], roll = 0 }) {
  const C = [N[0], N[1], -D], z = unit(sub([target[0], target[1], 0], C)), a = [Math.cos(roll * Math.PI / 180), Math.sin(roll * Math.PI / 180), 0];
  const x = unit(sub(a, z.map((v) => v * dot(a, z)))), y = cross(z, x), R = [x, y, z], t = R.map((r) => -dot(r, C));
  const cx = w / 2, cy = h / 2;
  const project = ([X, Y, Z]) => { const c = R.map((r, i) => dot(r, [X, Y, Z]) + t[i]); return [f * c[0] / c[2] + cx, f * c[1] / c[2] + cy]; };
  const H = [f * R[0][0] + cx * R[2][0], f * R[0][1] + cx * R[2][1], f * t[0] + cx * t[2], f * R[1][0] + cy * R[2][0], f * R[1][1] + cy * R[2][1], f * t[1] + cy * t[2], R[2][0], R[2][1], t[2]].map((v, i, A) => v / A[8]);
  const tilt = Math.acos(Math.abs(z[2])) * 180 / Math.PI;
  return { f, w, h, N, D, C, R, t, H, project, tilt };
}
// The 16 outer marker corners (mm) and their image positions, optionally with Gaussian pixel noise.
export function markerObs(cam, sigma = 0, seed = 1) {
  const rnd = mulberry32(seed), g = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const src = [], dst = [];
  for (let id = 0; id < 4; id++) for (const p of markerCorners(id)) { const q = cam.project([p[0], p[1], 0]); src.push(p); dst.push([q[0] + sigma * g(), q[1] + sigma * g()]); }
  return { src, dst, inView: dst.every(([u, v]) => u >= 0 && v >= 0 && u < cam.w && v < cam.h) };
}
// What the app traces: image silhouette of a convex point set mapped back to the sheet plane with the (fitted) homography sheet -> image.
export function rectifiedSilhouette(cam, pts3, Hfit) {
  const hullImg = convexHull(pts3.map(cam.project)), Hi = inv3(Hfit);
  return hullImg.map(([u, v]) => applyH(Hi, u, v));
}
export const boxPoints = (foot, h) => [...foot.map(([x, y]) => [x, y, 0]), ...foot.map(([x, y]) => [x, y, -h])];
export const rect = (cx, cy, L, W, deg) => { const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180); return [[-L / 2, -W / 2], [L / 2, -W / 2], [L / 2, W / 2], [-L / 2, W / 2]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]); };
// Lying cylinder: axis horizontal through (cx, cy) at height R, direction deg, length L.
export function cylinderPoints(cx, cy, R, L, deg, na = 180, nl = 24) {
  const u = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)], n = [-u[1], u[0]], out = [];
  for (let i = 0; i <= nl; i++) { const s = -L / 2 + L * i / nl; for (let k = 0; k < na; k++) { const a = 2 * Math.PI * k / na, r = R * Math.cos(a);
    out.push([cx + s * u[0] + r * n[0], cy + s * u[1] + r * n[1], -(R + R * Math.sin(a))]); } }
  return out;
}
export { SHEET };
