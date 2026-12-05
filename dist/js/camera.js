// Camera model for the height correction. Pure functions (no DOM, no OpenCV), unit-tested in tests/unit/camera.test.mjs.
// Sheet frame: millimetres, x right, y down on the paper, z = x × y points into the paper, so a point h mm above the sheet has z = -h.
// See docs/height-correction.md for the derivations.
import { homography, inv3, convexHull, area, minRect, nearestOnPolygon } from './geom.js';

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);

// ---------- EXIF (JPEG APP1, or a TIFF block inside HEIC / AVIF / PNG / WebP) ----------
// -> { f35, fmm, zoom, make, model, lens, orientation, px, py, fpRes } or null. Browsers and messengers often strip EXIF: callers must cope with null.
export function readExif(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let t = -1;
  if (b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) break;
      while (b[p + 1] === 0xff && p + 2 < b.length) p++;
      const m = b[p + 1];
      if (m === 0xd9 || m === 0xda) break;
      if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { p += 2; continue; }
      const len = (b[p + 2] << 8) | b[p + 3];
      if (m === 0xe1 && len >= 16 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66 && b[p + 8] === 0 && b[p + 9] === 0) { t = p + 10; break; }
      p += 2 + len;
    }
  } else {
    const magic = (i) => (b[i] === 0x49 && b[i + 1] === 0x49 && b[i + 2] === 0x2a && b[i + 3] === 0) || (b[i] === 0x4d && b[i + 1] === 0x4d && b[i + 2] === 0 && b[i + 3] === 0x2a);
    for (let i = 0; i + 12 < b.length && t < 0; i++) {
      if (b[i] === 0x45 && b[i + 1] === 0x78 && b[i + 2] === 0x69 && b[i + 3] === 0x66 && b[i + 4] === 0 && b[i + 5] === 0 && magic(i + 6)) t = i + 6; // "Exif\0\0" (HEIF item, WebP)
      else if (b[i] === 0x65 && b[i + 1] === 0x58 && b[i + 2] === 0x49 && b[i + 3] === 0x66 && magic(i + 4)) t = i + 4; // PNG eXIf chunk
      else if (b[i] === 0x45 && b[i + 1] === 0x58 && b[i + 2] === 0x49 && b[i + 3] === 0x46 && magic(i + 8)) t = i + 8; // WebP EXIF chunk
    }
  }
  return t < 0 ? null : parseTiff(b, t);
}
function parseTiff(b, t) {
  if (t + 8 > b.length) return null;
  const le = b[t] === 0x49;
  const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216 : b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
  if (u16(t + 2) !== 42) return null;
  const SZ = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
  const ifd = (off, fn) => {
    const p = t + off; if (off < 8 || p + 2 > b.length) return;
    const n = u16(p); if (n > 1000) return;
    for (let i = 0; i < n; i++) {
      const e = p + 2 + 12 * i; if (e + 12 > b.length) return;
      const tag = u16(e), type = u16(e + 2), cnt = u32(e + 4), bytes = (SZ[type] || 0) * cnt, vo = bytes <= 4 ? e + 8 : t + u32(e + 8);
      if (!bytes || vo + bytes > b.length) continue;
      const v = type === 3 ? u16(vo) : type === 4 || type === 9 ? u32(vo) : type === 5 || type === 10 ? (u32(vo + 4) ? u32(vo) / u32(vo + 4) : 0)
        : type === 2 ? String.fromCharCode(...b.subarray(vo, vo + Math.min(cnt, 64))).replace(/\0[\s\S]*$/, '').trim() : b[vo];
      fn(tag, v);
    }
  };
  const x = {}; let exifOff = 0;
  ifd(u32(t + 4), (tag, v) => { if (tag === 0x010f) x.make = v; else if (tag === 0x0110) x.model = v; else if (tag === 0x0112) x.orientation = v; else if (tag === 0x8769) exifOff = v; });
  let fpx = 0, fpUnit = 2;
  if (exifOff) ifd(exifOff, (tag, v) => {
    if (tag === 0xa405) x.f35 = v; else if (tag === 0x920a) x.fmm = v; else if (tag === 0xa404) x.zoom = v; else if (tag === 0xa434) x.lens = v;
    else if (tag === 0xa002) x.px = v; else if (tag === 0xa003) x.py = v; else if (tag === 0xa20e) fpx = v; else if (tag === 0xa210) fpUnit = v;
  });
  if (fpx > 0) x.fpRes = fpx / (fpUnit === 3 ? 10 : fpUnit === 4 ? 1 : 25.4); // focal-plane pixels per mm
  return x;
}

// ---------- focal length ----------
export const F35_DIAG = Math.hypot(36, 24); // 43.27 mm: 35 mm equivalents are defined on the frame diagonal (checked against iPhone specs: 5.7 mm lens = 26 mm equiv.)
export const F35_DEFAULT = 26;               // typical phone main camera ("1x"); 79 degrees diagonal field of view
// Full sensor frame (px) an image of w x h px came from. Phone sensors are 4:3; 16:9 / 20:9 photos crop it to the full width and 1:1 photos to the full height.
// 3:2 images are taken as uncropped (DSLR / mirrorless sensors).
function fullFrame(w, h) {
  const L = Math.max(w, h), S = Math.min(w, h), r = L / S;
  if (Math.abs(r - 1.5) < 0.02 || Math.abs(r - 4 / 3) < 0.02) return [L, S];
  return r > 4 / 3 ? [L, L * 0.75] : [S * 4 / 3, S];
}
export const f35ToPx = (f35, w, h) => f35 * Math.hypot(...fullFrame(w, h)) / F35_DIAG;
export const pxToF35 = (f, w, h) => f / f35ToPx(1, w, h);
// Focal length (px of the decoded w x h image) from EXIF. Orientation does not matter (diagonal / long side). -> { f, f35, how } or null.
export function focalFromExif(x, w, h, origLong = 0) {
  if (!x) return null;
  if (x.f35 > 0) return { f: f35ToPx(x.f35, w, h), f35: x.f35, how: 'f35' };
  const L0 = Math.max(x.px || 0, x.py || 0) || origLong;
  if (x.fmm > 0 && x.fpRes > 0 && L0 > 0) { const f = x.fmm * x.fpRes * Math.max(w, h) / L0; return { f, f35: pxToF35(f, w, h), how: 'focal plane' }; }
  return null;
}
// Single-view calibration (Zhang; square pixels, principal point at the image centre): K^-1 H = s [r1 r2 t], so the first two columns of K^-1 H
// are orthogonal and equally long. Both conditions are linear in w = 1/f^2; least squares over both. Returns w (<= 0 or NaN when unobservable).
export function focalW(H, w, h) {
  const cx = w / 2, cy = h / 2, c = (j) => [H[j] - cx * H[6 + j], H[3 + j] - cy * H[6 + j], H[6 + j]];
  const a = c(0), b = c(1);
  const a1 = a[0] * b[0] + a[1] * b[1], b1 = a[2] * b[2];
  const a2 = a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1], b2 = a[2] * a[2] - b[2] * b[2];
  return -(a1 * b1 + a2 * b2) / (a1 * a1 + a2 * a2);
}
export const focalFromH = (H, w, h) => { const q = focalW(H, w, h); return q > 0 ? 1 / Math.sqrt(q) : 0; };
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const SHEET_MAX_REL = 0.08; // sheet-based focal length is used when its 1-sigma error is at most 8 percent
// Focal length from the sheet correspondences (mm -> px) with a Monte-Carlo uncertainty: corners jittered by sigma px, homography refitted.
// Straight-down photos carry almost no focal-length information (w ~ 0); rel is then large and the estimate must not be used.
// -> { f, rel (1-sigma relative error of f), ok }
export function focalFromSheet(src, dst, w, h, { sigma = 0.5, n = 48, seed = 7 } = {}) {
  const w0 = focalW(homography(src, dst), w, h), rnd = mulberry32(seed);
  const g = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const ws = [];
  for (let k = 0; k < n; k++) { const q = focalW(homography(src, dst.map(([x, y]) => [x + sigma * g(), y + sigma * g()])), w, h); if (isFinite(q)) ws.push(q); }
  if (!(w0 > 0) || ws.length < n * 0.8) return { f: w0 > 0 ? 1 / Math.sqrt(w0) : 0, rel: Infinity, ok: false };
  // spread around w0 itself, not around the jitter mean: near the degenerate (straight-down) case w0 can be a fluke far outside its own jitter cloud
  const sd = Math.sqrt(ws.reduce((s, v) => s + (v - w0) ** 2, 0) / ws.length);
  const rel = w0 - 2 * sd <= 0 ? Infinity : 0.5 * sd / w0; // f = w^-1/2, so df/f = dw/(2w)
  const f = 1 / Math.sqrt(w0), f35 = pxToF35(f, w, h);
  return { f, rel, ok: rel <= SHEET_MAX_REL && f35 >= 12 && f35 <= 300 };
}

// ---------- pose ----------
// Camera pose from the plane homography (sheet mm -> image px) and the focal length (px): K^-1 H = s [r1 r2 t] -> R, t; centre C = -R^T t.
// -> { N: [x, y] (point on the sheet straight below the camera, mm), D (camera height above the sheet, mm), tilt (deg), C, R (columns r1 r2 r3), t }
export function poseFromH(H, f, w, h) {
  const cx = w / 2, cy = h / 2, col = (j) => [(H[j] - cx * H[6 + j]) / f, (H[3 + j] - cy * H[6 + j]) / f, H[6 + j]];
  const m1 = col(0), m2 = col(1), m3 = col(2);
  let s = 2 / (norm(m1) + norm(m2)); if (m3[2] < 0) s = -s; // sheet in front of the camera
  const r1 = m1.map((v) => v * s), r2 = m2.map((v) => v * s), t = m3.map((v) => v * s);
  let X = [r1[0], r2[0], 0, r1[1], r2[1], 0, r1[2], r2[2], 0]; const r3 = cross(r1, r2), l3 = norm(r3); X[2] = r3[0] / l3; X[5] = r3[1] / l3; X[8] = r3[2] / l3;
  for (let k = 0; k < 12; k++) { const Y = inv3(X); X = X.map((v, i) => (v + Y[3 * (i % 3) + ((i / 3) | 0)]) / 2); } // nearest rotation: X <- (X + X^-T) / 2
  const R = [[X[0], X[3], X[6]], [X[1], X[4], X[7]], [X[2], X[5], X[8]]]; // columns
  const C = R.map((r) => -dot(r, t));
  return { N: [C[0], C[1]], D: -C[2], tilt: Math.acos(Math.min(1, Math.abs(R[2][2]))) * 180 / Math.PI, C, R, t };
}

// ---------- camera for a photo ----------
// Everything needed to (re)compute the camera later, stored with each object: homography, image size, sheet / EXIF focal estimates.
export function cameraData({ H, w, h, src = null, dst = null, rms = 0, exif = null, origLong = 0, manual = false }) {
  const sigma = manual ? 2.5 : Math.max(0.25, 0.82 * rms);
  const sh = src && dst && src.length >= 4 ? focalFromSheet(src, dst, w, h, { sigma }) : { f: focalFromH(H, w, h), rel: Infinity, ok: false };
  const ex = focalFromExif(exif, w, h, origLong);
  return { H: [...H], w, h, o: [0, 0], sheet: { f: sh.f, rel: isFinite(sh.rel) ? sh.rel : null, ok: sh.ok }, exif: ex ? { f35: ex.f35, how: ex.how, zoom: exif.zoom || 0, model: exif.model || '' } : null };
}
// Focal length choice: manual (35 mm equiv.) > EXIF > sheet perspective > assumed phone main camera at the zoom the user picked (default 1x).
// EXIF is overruled by a confident sheet estimate that disagrees by more than 15 percent (cropped or re-encoded photo with stale EXIF).
// -> { N (in the object's local frame), D, tilt, f, f35, src: 'manual'|'exif'|'sheet'|'zoom'|'default', note }
export function resolveCamera(cd, lens = {}) {
  if (!cd || !cd.H) return null;
  const { w, h } = cd, sh = cd.sheet || {}, ex = cd.exif, off = (f) => Math.abs(Math.log(sh.f / f));
  let f, src, note = '';
  if (lens.f35 > 0) { f = f35ToPx(lens.f35, w, h); src = 'manual'; }
  else if (ex && ex.f35 > 0) {
    // Whether a 35 mm equivalent includes digital zoom differs between makers; the sheet decides when it can, otherwise EXIF is taken as is.
    let fe = f35ToPx(ex.f35, w, h);
    if (ex.zoom > 1.01 && sh.ok && off(fe * ex.zoom) < off(fe)) fe *= ex.zoom;
    if (sh.ok && off(fe) > Math.max(0.15, 3 * sh.rel)) { f = sh.f; src = 'sheet'; note = 'exif-mismatch'; } else { f = fe; src = 'exif'; }
  } else if (sh.ok) { f = sh.f; src = 'sheet'; }
  else { f = f35ToPx(F35_DEFAULT * (lens.zoom > 0 ? lens.zoom : 1), w, h); src = lens.zoom > 0 ? 'zoom' : 'default'; }
  const p = poseFromH(cd.H, f, w, h), o = cd.o || [0, 0];
  return { N: [p.N[0] - o[0], p.N[1] - o[1]], D: p.D, tilt: p.tilt, f, f35: pxToF35(f, w, h), src, note, rel: src === 'sheet' ? sh.rel : null, exifF35: ex ? ex.f35 : 0, sheetF35: sh.f > 0 ? pxToF35(sh.f, w, h) : 0 };
}

// ---------- footprint correction ----------
// A ray from the camera (height D above N) through a point at height z hits the sheet at N + (p - N) * D / (D - z): the rectified photo shows
// the point enlarged away from N. Inverse, for a traced point p of an edge that sits at height z:
export function footPoint(p, cam, z) { const k = (cam.D - z) / cam.D; return [cam.N[0] + (p[0] - cam.N[0]) * k, cam.N[1] + (p[1] - cam.N[1]) * k]; }
// Heights (fractions of the object height) that can form the silhouette. Straight sides: anything from the base (near side, facing N) to the top
// edge (far side). Every footprint point exists at each of these heights, so the footprint lies inside the silhouette corrected for each of them,
// and intersecting those corrections is the tightest outline that still contains it (exact for convex prisms). Rounded (lying cylinder,
// handle): the widest section is at h/2; the silhouette corrected for that plane contains the section, so the result is never too small.
export const SHAPES = { box: { far: 1, near: 0 }, round: { far: 0.5, near: 0.5 } };
// Largest piece of A ∩ B; fallback without a polygon library: A clipped by the convex hull of B (Sutherland-Hodgman). That keeps a little more than
// A ∩ B in concave parts, i.e. errs on the safe side. The app passes an exact Clipper2 intersection (bin.js polyIntersect).
export function hullIntersect(A, B) {
  const hull = convexHull(B), n = hull.length; let sub = A;
  for (let i = 0; i < n && sub.length; i++) {
    const P = hull[i], Q = hull[(i + 1) % n], side = (q) => (Q[0] - P[0]) * (q[1] - P[1]) - (Q[1] - P[1]) * (q[0] - P[0]), out = [];
    for (let j = 0; j < sub.length; j++) {
      const a = sub[j], b = sub[(j + 1) % sub.length], da = side(a), db = side(b);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) { const k = da / (da - db); out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]); }
    }
    sub = out;
  }
  return sub.length >= 3 ? sub : A;
}
export const MAX_H_FRAC = 0.5; // object taller than half the camera height: not corrected (the model is too sensitive there)
// Footprint of an object of height h (mm) from its traced silhouette `raw` (sheet mm, same frame as cam.N).
export function correctOutline(raw, cam, h, shape = 'round', intersect = hullIntersect) {
  if (!(h > 0) || !cam || !(cam.D > 0) || h >= cam.D * MAX_H_FRAC || !raw || raw.length < 3) return raw;
  const s = SHAPES[shape] || SHAPES.round, zf = h * s.far, zn = h * s.near, at = (z) => raw.map((p) => footPoint(p, cam, z));
  let r = at(zf);
  if (zn === zf) return r;
  // Two planes (top, base) suffice for convex shapes; planes in between, about 1 mm of shift apart, trim concave parts (inside of an L, a wrench's jaw).
  const reach = Math.max(...raw.map((p) => Math.hypot(p[0] - cam.N[0], p[1] - cam.N[1]))) * (zf - zn) / cam.D, n = Math.min(12, Math.max(1, Math.ceil(reach)));
  for (let i = n - 1; i >= 0; i--) {
    const q = intersect(r, at(zn + (zf - zn) * i / n));
    if (!q || q.length < 3 || Math.abs(area(q)) < 0.25 * Math.abs(area(r))) break; // failed intersection: keep the larger, safe outline
    r = q;
  }
  return r;
}
// Numbers for the UI: minimum-rectangle size before / after and the largest distance a traced point moved.
export function correctionInfo(raw, corr) {
  const a = minRect(raw), b = minRect(corr); let shift = 0;
  if (corr !== raw) for (const p of raw) shift = Math.max(shift, nearestOnPolygon(corr, p).d);
  return { before: [a.l, a.w], after: [b.l, b.w], shift };
}
// Rough guidance: below ~4x the object height the camera is close enough that small errors in height or camera distance matter.
export const lowCamera = (cam, h) => !!(cam && h > 0 && cam.D < 4 * h);
