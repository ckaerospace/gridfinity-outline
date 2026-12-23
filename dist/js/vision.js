// Computer vision pipeline (OpenCV.js): sheet detection, rectification, segmentation, outline tracing. All client-side.
import { SHEET, TAG, codeGrid, markerCorners, tagCorners } from './sheetdef.js';
import { homography, applyH, inv3, mul3, tiltFromH, rectAspect, area, resample, smooth, rdp, ensureCCW, offsetOutward, bbox, smoothKeepCorners } from './geom.js';

let cvP = null;
export function loadCV() {
  if (cvP) return cvP;
  cvP = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = './vendor/opencv.js';
    s.onload = () => { const c = window.cv; if (typeof c.then === 'function') c.then((m) => res(m)); else if (c.Mat) res(c); else c.onRuntimeInitialized = () => res(c); };
    s.onerror = () => rej(new Error('Could not load OpenCV')); document.head.appendChild(s);
  });
  return cvP;
}
export const MAX_SIDE = 2000;
export async function decodePhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, 0, 0, w, h);
  const origW = bmp.width, origH = bmp.height; bmp.close && bmp.close();
  return { canvas: cv, imageData: ctx.getImageData(0, 0, w, h), w, h, origW, origH };
}
const rotCCW = (g) => g.map((_, i) => g[i].map((__, j) => g[j][2 - i]));
const eq = (a, b) => a.every((r, i) => r.every((v, j) => v === b[i][j]));

function orderCW(q) { // q: 4 points; return clockwise (image coords, y down)
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  q = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  return q;
}
function fitLine(pts) { // total least squares -> point + dir
  let mx = 0, my = 0; for (const p of pts) { mx += p[0]; my += p[1]; } mx /= pts.length; my /= pts.length;
  let sxx = 0, sxy = 0, syy = 0; for (const p of pts) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { p: [mx, my], d: [Math.cos(th), Math.sin(th)] };
}
function isect(a, b) {
  const det = a.d[0] * -b.d[1] + a.d[1] * b.d[0]; if (Math.abs(det) < 1e-9) return null;
  const rx = b.p[0] - a.p[0], ry = b.p[1] - a.p[1], t = (rx * -b.d[1] + ry * b.d[0]) / det;
  return [a.p[0] + a.d[0] * t, a.p[1] + a.d[1] * t];
}
// Sub-pixel marker corners. A thresholded contour runs inside a blurred edge (about 1 px on a phone photo): harmless for the sheet, whose
// markers are far apart, but 2 percent of a 16 mm height tag. Each side's edge is put where the intensity is halfway between the black ring
// and the white margin (unbiased for a symmetric blur), at points along the side; lines through them meet at the corners. -> 4 points or null
function refineQuad(gray, q) {
  const W = gray.cols, H = gray.rows, d = gray.data;
  const at = (x, y) => { const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return NaN;
    const fx = x - x0, fy = y - y0, i = y0 * W + x0; return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + W] * (1 - fx) + d[i + W + 1] * fx) * fy; };
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4, lines = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len; if (((a[0] + b[0]) / 2 - cx) * nx + ((a[1] + b[1]) / 2 - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const R = Math.max(2.5, Math.min(6, len / 12)), m = Math.max(8, Math.round(len / 3)), pts = []; // R stays inside the ring (len / 5 wide) and the margin
    for (let i = 0; i <= m; i++) {
      const t = 0.15 + 0.7 * i / m, ox = a[0] + (b[0] - a[0]) * t, oy = a[1] + (b[1] - a[1]) * t, pr = [];
      for (let s = -R; s <= R + 1e-9; s += 0.25) pr.push(at(ox + nx * s, oy + ny * s));
      if (pr.some(isNaN)) continue;
      const n = pr.length, lo = (pr[0] + pr[1] + pr[2]) / 3, hi = (pr[n - 1] + pr[n - 2] + pr[n - 3]) / 3, mid = (lo + hi) / 2;
      if (hi - lo < 25) continue;
      let best = null;
      for (let j = 1; j < n; j++) if (pr[j - 1] < mid && pr[j] >= mid) { const s = -R + 0.25 * (j - 1 + (mid - pr[j - 1]) / (pr[j] - pr[j - 1])); if (best === null || Math.abs(s) < Math.abs(best)) best = s; }
      if (best !== null) pts.push([ox + nx * best, oy + ny * best]);
    }
    if (pts.length < 5) return null;
    let L = fitLine(pts);
    const res = pts.map((p) => Math.abs((p[0] - L.p[0]) * L.d[1] - (p[1] - L.p[1]) * L.d[0])), med = [...res].sort((x, y) => x - y)[res.length >> 1];
    const keep = pts.filter((_, i) => res[i] <= Math.max(0.3, 3 * med)); if (keep.length >= 5) L = fitLine(keep);
    lines.push(L);
  }
  const r = [0, 1, 2, 3].map((k) => isect(lines[(k + 3) % 4], lines[k]));
  return r.every((p, k) => p && Math.hypot(p[0] - q[k][0], p[1] - q[k][1]) < 2.5) ? r : null;
}

export function detectSheet(cv, imageData) {
  const w = imageData.width, h = imageData.height, long = Math.max(w, h);
  const rgba = cv.matFromImageData(imageData), gray = new cv.Mat(), bin = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  { // exposure normalisation: stretch the 1st..99th percentile of the gray image to 0..255 so dark or low-contrast (shaded) photos still show the markers
    const hist = new Uint32Array(256), d0 = gray.data; for (let i = 0; i < d0.length; i += 3) hist[d0[i]]++;
    const tot = Math.ceil(d0.length / 3); let a = 0, lo = 0, hi = 255, c = 0; for (; lo < 255; lo++) { c += hist[lo]; if (c > tot * 0.01) break; } c = 0; for (hi = 255; hi > 0; hi--) { c += hist[hi]; if (c > tot * 0.01) break; }
    if (hi - lo > 20 && hi - lo < 200) { const k = 255 / (hi - lo); gray.convertTo(gray, -1, k, -lo * k); }
  }
  let blockSize = Math.round(long / 16) | 1; if (blockSize < 31) blockSize = 31;
  cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, blockSize, 15);
  const contours = new cv.MatVector(), hier = new cv.Mat();
  cv.findContours(bin, contours, hier, cv.RETR_CCOMP, cv.CHAIN_APPROX_NONE);
  const found = [], minArea = Math.pow(long * 0.012, 2);
  for (let i = 0; i < contours.size(); i++) {
    if (hier.intPtr(0, i)[3] !== -1) continue;
    const c = contours.get(i), a = cv.contourArea(c);
    if (a < minArea || a > w * h * 0.2) { c.delete(); continue; }
    const ap = new cv.Mat(); cv.approxPolyDP(c, ap, 0.04 * cv.arcLength(c, true), true);
    if (ap.rows === 4 && cv.isContourConvex(ap)) {
      const aq = cv.contourArea(ap);
      let q = []; for (let k = 0; k < 4; k++) q.push([ap.data32S[2 * k], ap.data32S[2 * k + 1]]);
      q = orderCW(q);
      const sides = q.map((p, k) => Math.hypot(p[0] - q[(k + 1) % 4][0], p[1] - q[(k + 1) % 4][1])), mxs = Math.max(...sides), mns = Math.min(...sides);
      if (a / aq > 0.85 && mxs / mns < 3) {
        // refine: fit lines to contour points between corners
        const pts = []; for (let k = 0; k < c.rows; k++) pts.push([c.data32S[2 * k], c.data32S[2 * k + 1]]);
        const near = q.map((qq) => { let bi = 0, bd = 1e18; pts.forEach((p, k) => { const d = (p[0] - qq[0]) ** 2 + (p[1] - qq[1]) ** 2; if (d < bd) { bd = d; bi = k; } }); return bi; });
        const lines = []; let okL = true;
        for (let k = 0; k < 4; k++) {
          let s = near[k], e = near[(k + 1) % 4]; const seg = []; let n = ((e - s) % pts.length + pts.length) % pts.length;
          if (n < 8) { okL = false; break; }
          for (let m = Math.floor(n * 0.15); m <= n * 0.85; m++) seg.push(pts[(s + m) % pts.length]);
          const L = fitLine(seg), cx = q.reduce((s2, p) => s2 + p[0], 0) / 4, cy = q.reduce((s2, p) => s2 + p[1], 0) / 4;
          // push line outward by 0.5 px (contour runs through boundary pixel centres)
          let nx = -L.d[1], ny = L.d[0]; if ((L.p[0] - cx) * nx + (L.p[1] - cy) * ny < 0) { nx = -nx; ny = -ny; }
          L.p = [L.p[0] + nx * 0.5, L.p[1] + ny * 0.5]; lines.push(L);
        }
        let rq = q;
        if (okL) { const r = [0, 1, 2, 3].map((k) => isect(lines[(k + 3) % 4], lines[k])); if (r.every((p) => p && Math.hypot(p[0] - q[0][0], p[1] - q[0][1]) < 1e9)) { const dmax = Math.max(...r.map((p, k) => Math.hypot(p[0] - q[k][0], p[1] - q[k][1]))); if (dmax < 6) rq = r; } }
        found.push({ q: rq, area: a });
      }
    }
    ap.delete(); c.delete();
  }
  // decode
  const markers = [], patch = new cv.Mat();
  for (const f of found) {
    const src = cv.matFromArray(4, 1, cv.CV_32FC2, f.q.flat()), dst = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, 50, 0, 50, 50, 0, 50]);
    const T = cv.getPerspectiveTransform(src, dst); cv.warpPerspective(gray, patch, T, new cv.Size(50, 50), cv.INTER_LINEAR);
    src.delete(); dst.delete(); T.delete();
    const d = patch.data, cell = []; let lo = 255, hi = 0;
    for (let r = 0; r < 5; r++) { cell.push([]); for (let c = 0; c < 5; c++) { let s = 0; for (let y = r * 10 + 2; y < r * 10 + 8; y++) for (let x = c * 10 + 2; x < c * 10 + 8; x++) s += d[y * 50 + x]; s /= 36; cell[r].push(s); lo = Math.min(lo, s); hi = Math.max(hi, s); } }
    if (hi - lo < 60) continue;
    const thr = (hi + lo) / 2, b = cell.map((r) => r.map((v) => (v < thr ? 1 : 0)));
    let bad = 0; for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if ((r === 0 || r === 4 || c === 0 || c === 4) && !b[r][c]) bad++;
    if (bad > 1) continue;
    const obs = [0, 1, 2].map((r) => [0, 1, 2].map((c) => b[r + 1][c + 1]));
    let hit = null;
    for (const id of [0, 1, 2, 3, TAG.id]) { if (hit) break; let g = codeGrid(id); for (let c0 = 0; c0 < 4; c0++) { if (eq(g, obs)) { hit = { id, c0 }; break; } g = rotCCW(g); } }
    if (!hit) continue;
    const prev = markers.find((m) => m.id === hit.id);
    if (prev) { if (prev.area >= f.area) continue; markers.splice(markers.indexOf(prev), 1); }
    markers.push({ id: hit.id, c0: hit.c0, q: refineQuad(gray, f.q) || f.q, area: f.area });
  }
  patch.delete(); rgba.delete(); gray.delete(); bin.delete(); contours.delete(); hier.delete();
  const tagM = markers.find((m) => m.id === TAG.id), sheetM = markers.filter((m) => m.id !== TAG.id);
  if (sheetM.length < 3) return { ok: false, found: sheetM.length, ids: sheetM.map((m) => m.id) };
  const srcMM = [], dstPx = [];
  for (const m of sheetM) { const pc = markerCorners(m.id); for (let k = 0; k < 4; k++) { srcMM.push(pc[(m.c0 + k) % 4]); dstPx.push(m.q[k]); } }
  const Hm2i = homography(srcMM, dstPx); let se = 0;
  srcMM.forEach((p, k) => { const r = applyH(Hm2i, p[0], p[1]); se += (r[0] - dstPx[k][0]) ** 2 + (r[1] - dstPx[k][1]) ** 2; });
  const rms = Math.sqrt(se / srcMM.length);
  // height check tag: its corners (tag mm) and their image positions; camera.js tagScale turns them into the magnification at the tag's height
  const tag = tagM ? { local: [0, 1, 2, 3].map((k) => tagCorners()[(tagM.c0 + k) % 4]), px: tagM.q } : null;
  return { ok: true, found: sheetM.length, ids: sheetM.map((m) => m.id), rms, Hmm2img: Hm2i, Himg2mm: inv3(Hm2i), tilt: tiltFromH(Hm2i, w, h), roi: SHEET.roi, markers: sheetM, src: srcMM, dst: dstPx, tag };
}

export function manualCalibration(imageData, pts, wmm, hmm) {
  const w = imageData.width, h = imageData.height;
  let est = false;
  if (!hmm) { hmm = wmm / rectAspect(pts, w, h); est = true; }
  const rc = [[0, 0], [wmm, 0], [wmm, hmm], [0, hmm]], Himg2mm = homography(pts, rc);
  return { ok: true, manual: true, heightEstimated: est, widthMM: wmm, heightMM: hmm, Himg2mm, Hmm2img: inv3(Himg2mm), tilt: tiltFromH(inv3(Himg2mm), w, h), roi: { x0: 0, y0: 0, x1: wmm, y1: hmm }, rms: 0, src: rc, dst: pts.map((p) => [...p]) };
}

export function rectify(cv, imageData, cal, ppm = 4) {
  const { x0, y0, x1, y1 } = cal.roi, s = Math.min(ppm, 1400 / Math.max(x1 - x0, y1 - y0));
  const wpx = Math.round((x1 - x0) * s), hpx = Math.round((y1 - y0) * s);
  const S = [s, 0, -x0 * s, 0, s, -y0 * s, 0, 0, 1], M = mul3(S, cal.Himg2mm);
  const src = cv.matFromImageData(imageData), dst = new cv.Mat(), Mm = cv.matFromArray(3, 3, cv.CV_64F, M);
  cv.warpPerspective(src, dst, Mm, new cv.Size(wpx, hpx), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar(255, 255, 255, 255));
  src.delete(); Mm.delete();
  return { mat: dst, w: wpx, h: hpx, s, x0, y0 };
}

function blurSmall(cv, ch32, w, h, sigma) { // single-channel float array (small res) gaussian
  const m = cv.matFromArray(h, w, cv.CV_32F, ch32), o = new cv.Mat(); cv.GaussianBlur(m, o, new cv.Size(0, 0), sigma, sigma, cv.BORDER_REPLICATE);
  const r = Float32Array.from(o.data32F); m.delete(); o.delete(); return r;
}
// Build per-pixel "difference from paper" map, robust to grid lines (morphological closing), lighting gradients and cast shadows.
// Works in the log-RGB domain: d = log(pixel) - log(paper estimate). Its mean m is a lightness change (m < 0: darker), its
// per-channel remainder c is a chromaticity change. A cast shadow is mostly m < 0 with a chroma shift roughly proportional to
// |m|; a pale or white object has m ~ 0 but a colour that differs from the paper. See computeDist().
const LNT = new Float32Array(256).map((_, i) => Math.log(i + 1));
export const SHADOW_DEFAULT = 85; // percent
export function prepareSeg(cv, rect, shadow = SHADOW_DEFAULT) {
  const { w, h, mat } = rect, rgb = new cv.Mat(), closed = new cv.Mat(), lab = new cv.Mat();
  cv.cvtColor(mat, rgb, cv.COLOR_RGBA2RGB);
  const k = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7)); cv.morphologyEx(rgb, closed, cv.MORPH_CLOSE, k); k.delete();
  cv.cvtColor(closed, lab, cv.COLOR_RGB2Lab);
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), d = lab.data, cd = closed.data;
  const lr = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) { L[i] = d[3 * i]; A[i] = d[3 * i + 1]; B[i] = d[3 * i + 2]; lr[0][i] = LNT[cd[3 * i]]; lr[1][i] = LNT[cd[3 * i + 1]]; lr[2][i] = LNT[cd[3 * i + 2]]; }
  rgb.delete(); closed.delete(); lab.delete();
  // low-res paper (illumination) estimate in log space with iteratively re-weighted, object/shadow-excluded averaging
  const f = 8, sw = Math.ceil(w / f), sh = Math.ceil(h / f), sn = sw * sh;
  const down = (ch) => { const o = new Float32Array(sn), c = new Float32Array(sn); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = ((y / f) | 0) * sw + ((x / f) | 0); o[j] += ch[y * w + x]; c[j]++; } for (let j = 0; j < sn; j++) o[j] /= c[j] || 1; return o; };
  const sl = lr.map(down), base = sl.map((c) => blurSmall(cv, c, sw, sh, 30));
  let il = sl.map((c) => blurSmall(cv, c, sw, sh, 20)), mask = new Float32Array(sn).fill(1);
  for (let pass = 0; pass < 6; pass++) {
    const dd = new Float32Array(sn);
    for (let i = 0; i < sn; i++) { const m0 = ((sl[0][i] - il[0][i]) + (sl[1][i] - il[1][i]) + (sl[2][i] - il[2][i])) / 3; dd[i] = Math.hypot(100 * m0, 450 * Math.hypot(sl[0][i] - il[0][i] - m0, sl[1][i] - il[1][i] - m0, sl[2][i] - il[2][i] - m0)); }
    const srt = Float32Array.from(dd).sort(), thr = Math.max(4, 3 * srt[sn >> 1]);
    const m0 = new Float32Array(sn); for (let i = 0; i < sn; i++) m0[i] = dd[i] < thr ? 1 : 0;
    // erode by one low-res pixel so object edges and penumbra do not leak into the paper estimate
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let v = 1; for (let dy = -1; dy <= 1 && v; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && xx >= 0 && yy < sh && xx < sw && !m0[yy * sw + xx]) { v = 0; break; } } mask[y * sw + x] = v; }
    const den = blurSmall(cv, mask, sw, sh, 10);
    il = sl.map((c, ch) => { const nm = blurSmall(cv, c.map((v, i) => v * mask[i]), sw, sh, 10); return nm.map((v, i) => (den[i] > 0.05 ? v / den[i] : base[ch][i])); });
  }
  const up = (c) => { const m = cv.matFromArray(sh, sw, cv.CV_32F, c), o = new cv.Mat(); cv.resize(m, o, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR); const r = Float32Array.from(o.data32F); m.delete(); o.delete(); return r; };
  const ilf = il.map(up), M = new Float32Array(n), C = new Float32Array(n);
  for (let i = 0; i < n; i++) { const d0 = lr[0][i] - ilf[0][i], d1 = lr[1][i] - ilf[1][i], d2 = lr[2][i] - ilf[2][i], m0 = (d0 + d1 + d2) / 3; M[i] = m0; C[i] = Math.hypot(d0 - m0, d1 - m0, d2 - m0); }
  // grayscale guide (0..1) for edge-aware mask refinement; same luma weights as OpenCV BGR2GRAY
  const gray = new Float32Array(n), md = mat.data;
  for (let i = 0; i < n; i++) gray[i] = (0.299 * md[4 * i] + 0.587 * md[4 * i + 1] + 0.114 * md[4 * i + 2]) / 255;
  const seg = { w, h, s: rect.s, x0: rect.x0, y0: rect.y0, M, C, L, A, B, gray, dist: new Float32Array(n), shadow };
  computeDist(seg, shadow);
  return seg;
}
// Distance map for a given shadow-removal strength (0..100 percent).
// darkening is down-weighted (shadows are darker, objects that are pale are not) and the chroma that a shadow of that depth would
// explain (about 0.17 x |m|, measured on real photos: shadows in warm light shift colour as they darken) is subtracted.
export function computeDist(seg, shadow) {
  const { M, C, dist } = seg, n = dist.length, ss = Math.max(0, Math.min(100, shadow)) / 100, wd = Math.max(0.04, 1 - 1.06 * ss), kc = 0.3 * ss;
  for (let i = 0; i < n; i++) { const m = M[i], dk = m < 0 ? -m : 0, c = Math.max(0, C[i] - kc * Math.min(dk, 1.0)), lum = m < 0 ? Math.min(dk, 1.05) * wd + Math.max(0, dk - 1.05) : m; dist[i] = Math.hypot(100 * lum, 450 * c); } // darkening beyond ~ratio 0.35 is too deep for a shadow: counted in full
  seg.shadow = shadow; seg.autoTol = autoTolerance(seg);
}
function autoTolerance(seg) {
  // Default tolerance = the most STABLE threshold: the one where the foreground area changes least when the threshold moves
  // (a plateau: object edge is crisp, shadow penumbra and noise are not). Candidates must keep >= 60 % of the area found at
  // tolerance 16 so a plateau on a tiny leftover (e.g. only a shadow edge) is not chosen.
  const { dist, s } = seg, n = dist.length, hist = new Float64Array(100);
  for (let i = 0; i < n; i++) hist[Math.min(99, dist[i] | 0)]++;
  const A = new Float64Array(101); for (let t = 99; t >= 0; t--) A[t] = A[t + 1] + hist[t]; // A[t] = #pixels with dist >= t
  const minA = 25 * s * s, ref = A[16]; let best = 1e9, thr = 24;
  for (let t = 10; t <= 80; t++) {
    if (A[t] < Math.max(minA, 0.6 * ref)) continue;
    const r = (A[t - 3] - A[t + 3]) / (6 * A[t]) + 0.00002 * t; // relative slope, tiny bias toward lower tolerance on ties
    if (r < best) { best = r; thr = t; }
  }
  thr = Math.max(10, Math.min(80, thr));
  // Low-light recovery. When the whole photo is underexposed the distance field is compressed (p99 well below a normal
  // sheet) and the stable threshold can sit above the object, leaving only a fragment. If a lower cut keeps a much
  // larger blob, drop the auto tolerance so that blob is traced. The gate is tight: on the measured set only the
  // darkened white-part photo fired (p99 19; the next lowest measured case was 32).
  const p99 = distPercentile(dist, 0.99);
  let aAuto = 0, aLow = 0;
  for (let i = 0; i < n; i++) { if (dist[i] > thr) aAuto++; if (dist[i] > 10) aLow++; }
  if (aLow > 0.04 * n && aAuto < 0.55 * aLow && p99 < 28) thr = Math.min(thr, 12);
  return thr;
}
function distPercentile(dist, q) {
  const hist = new Uint32Array(512); for (let i = 0; i < dist.length; i++) hist[Math.min(511, dist[i] | 0)]++;
  const need = Math.ceil(dist.length * q); let c = 0;
  for (let t = 0; t < 512; t++) { c += hist[t]; if (c >= need) return t; }
  return 511;
}
// Guided filter (He et al.): edge-preserving transfer of the photo's luma edges onto a binary mask.
// Radius 4 px (~1 mm at 4 px/mm), eps 1e-4. Uses only box filters, about 20 ms on the rectified sheet.
function boxF(cv, src, k) {
  const o = new cv.Mat();
  cv.boxFilter(src, o, cv.CV_32F, new cv.Size(k, k));
  return o;
}
// Fill holes before the guided filter. A threshold mask of a pale or dark photo often has holes where the object is
// close to the paper colour; refining that mask lets the filter eat inward from those holes. External contours filled
// solid leave only the outer edge for the filter to snap. Smaller blobs stay, so a later tap can still pick them.
function fillExternal(cv, m) {
  const tmp = m.clone(), contours = new cv.MatVector(), hier = new cv.Mat();
  cv.findContours(tmp, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE); tmp.delete();
  m.setTo(new cv.Scalar(0));
  if (contours.size()) cv.drawContours(m, contours, -1, new cv.Scalar(255), -1);
  contours.delete(); hier.delete();
}
function refineMask(cv, seg, m) {
  if (!seg.gray) return;
  const { w, h } = seg, k = 9, eps = 1e-4, mats = [], keep = (x) => (mats.push(x), x);
  const backup = m.clone();
  try {
    const I = keep(cv.matFromArray(h, w, cv.CV_32F, seg.gray));
    const p = keep(new cv.Mat()); m.convertTo(p, cv.CV_32F, 1 / 255);
    const meanI = keep(boxF(cv, I, k)), meanP = keep(boxF(cv, p, k));
    const II = keep(new cv.Mat()); cv.multiply(I, I, II);
    const Ip = keep(new cv.Mat()); cv.multiply(I, p, Ip);
    const corrI = keep(boxF(cv, II, k)), corrIp = keep(boxF(cv, Ip, k));
    const meanII = keep(new cv.Mat()); cv.multiply(meanI, meanI, meanII);
    const meanIp = keep(new cv.Mat()); cv.multiply(meanI, meanP, meanIp);
    const varI = keep(new cv.Mat()); cv.subtract(corrI, meanII, varI);
    const cov = keep(new cv.Mat()); cv.subtract(corrIp, meanIp, cov);
    const epsM = keep(new cv.Mat(h, w, cv.CV_32F, new cv.Scalar(eps)));
    const den = keep(new cv.Mat()); cv.add(varI, epsM, den);
    const a = keep(new cv.Mat()); cv.divide(cov, den, a);
    const aI = keep(new cv.Mat()); cv.multiply(a, meanI, aI);
    const b = keep(new cv.Mat()); cv.subtract(meanP, aI, b);
    const meanA = keep(boxF(cv, a, k)), meanB = keep(boxF(cv, b, k));
    const q = keep(new cv.Mat()); cv.multiply(meanA, I, q); cv.add(q, meanB, q);
    const d = m.data, qd = q.data32F; let fg = 0;
    for (let i = 0; i < w * h; i++) { const v = qd[i] > 0.5 ? 255 : 0; d[i] = v; fg += v; }
    if (!fg) backup.copyTo(m);
  } catch (e) {
    backup.copyTo(m);
  } finally {
    backup.delete(); for (const x of mats) x.delete();
  }
}

function flood(seg, sx, sy, tol) { // pixels connected to seed with Lab distance to seed <= tol
  const { w, h, L, A, B } = seg, out = new Uint8Array(w * h), si = sy * w + sx, l0 = L[si], a0 = A[si], b0 = B[si], st = [si]; out[si] = 1;
  while (st.length) { const i = st.pop(), x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const j = ny * w + nx; if (out[j]) continue;
      if (Math.hypot(0.8 * (L[j] - l0), A[j] - a0, B[j] - b0) <= tol) { out[j] = 1; st.push(j); } } }
  return out;
}
// tol: distance threshold; edits: [{type:'add'|'remove', x, y}] in rectified px; pick: {x,y}|null
// smoothS: 0..100 contour smoothing (Gaussian sigma = 0.04 mm per unit along the outline, corners pinned; 0 = only the minimal 0.5 mm filter)
export const SMOOTH_DEFAULT = 40;
export function segment(cv, seg, tol, edits = [], pick = null, smoothS = SMOOTH_DEFAULT) {
  const { w, h, s, x0, y0, dist } = seg, n = w * h, m = new cv.Mat(h, w, cv.CV_8U), d = m.data, inset = Math.round(1.5 * s);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = (seg.smart ? seg.smart[y * w + x] : (dist[y * w + x] > tol)) ? 255 : 0;
  const k3 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)), k5 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
  cv.morphologyEx(m, m, cv.MORPH_OPEN, k3); cv.morphologyEx(m, m, cv.MORPH_CLOSE, k5); k3.delete(); k5.delete();
  // Snap the classical mask to the photo edges. Smart select already returns its own mask, so leave that alone.
  if (!seg.smart) { fillExternal(cv, m); refineMask(cv, seg, m); }
  for (const e of edits) { const fl = flood(seg, Math.round(e.x), Math.round(e.y), Math.max(10, tol)); for (let i = 0; i < n; i++) if (fl[i]) d[i] = e.type === 'add' ? 255 : 0; }
  const contours = new cv.MatVector(), hier = new cv.Mat(), tmp = m.clone();
  cv.findContours(tmp, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE); tmp.delete();
  let bi = -1, ba = 25 * s * s; // min 25 mm^2
  for (let i = 0; i < contours.size(); i++) { const c = contours.get(i); let a = cv.contourArea(c);
    if (pick) { const inside = cv.pointPolygonTest(c, new cv.Point(pick.x, pick.y), false) >= 0; if (inside) a += 1e12; }
    if (a > ba) { ba = a; bi = i; } c.delete(); }
  const res = { ok: false, tol, mask: null, outline: null, touchesEdge: false };
  if (bi >= 0) {
    const c = contours.get(bi); let pts = []; for (let i = 0; i < c.rows; i++) pts.push([c.data32S[2 * i], c.data32S[2 * i + 1]]);
    res.touchesEdge = pts.some(([x, y]) => x <= inset * 0 + 1 || y <= 1 || x >= w - 2 || y >= h - 2);
    const fill = cv.Mat.zeros(h, w, cv.CV_8U), mv = new cv.MatVector(); mv.push_back(c); cv.drawContours(fill, mv, 0, new cv.Scalar(255), -1); mv.delete();
    res.mask = fill; c.delete();
    let mm = pts.map(([x, y]) => [x0 + x / s, y0 + y / s]); mm = ensureCCW(mm);
    mm = resample(mm, 0.25); mm = smoothS <= 12 ? smooth(mm, 2) : smoothKeepCorners(mm, 0.04 * smoothS, 0.25); mm = offsetOutward(mm, 0.0 / s); mm = rdp(mm, 0.06 + 0.0015 * smoothS);
    const bb = bbox(mm); res.outline = mm; res.ok = true; res.areaMM2 = Math.abs(area(mm)); res.bbox = bb;
  }
  m.delete(); contours.delete(); hier.delete();
  return res;
}

// Stretches of an outline the photo does not clearly prove: little contrast across the edge, or a soft transition (shadow penumbra, blur, a
// mask that missed the real edge). Sampled every 1 mm. -> { pts (sheet mm), weak (per point), frac (weak share of the perimeter) }
export function weakEdges(rect, outline, { lowContrast = 30, soft = 0.45, minRun = 4 } = {}) {
  const { w, h, s, x0, y0 } = rect, d = rect.mat.data, pts = resample(outline, 1), n = pts.length;
  const col = (x, y) => {
    const xi = Math.round(x), yi = Math.round(y); let r = 0, g = 0, b = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = xi + dx, Y = yi + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const i = 4 * (Y * w + X); r += d[i]; g += d[i + 1]; b += d[i + 2]; c++;
    }
    return c ? [r / c, g / c, b / c] : null;
  };
  const diff = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0);
  const raw = pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l, ny = (b[0] - a[0]) / l;
    const at = (mm) => col((p[0] + nx * mm - x0) * s, (p[1] + ny * mm - y0) * s), far = diff(at(2.5), at(-2.5)), near = diff(at(0.8), at(-0.8));
    return far < lowContrast || near < soft * far ? 1 : 0;
  });
  // majority over +-2 mm, then only runs of at least minRun mm count
  const weak = raw.map((_, i) => { let c = 0; for (let k = -2; k <= 2; k++) c += raw[(i + k + n) % n]; return c >= 3; });
  if (weak.every(Boolean)) return { pts, weak, frac: 1 };
  const start = weak.findIndex((v) => !v);
  for (let k = 0, run = []; k <= n; k++) {
    const i = (start + k) % n;
    if (k < n && weak[i]) { run.push(i); continue; }
    if (run.length && run.length < minRun) for (const j of run) weak[j] = false;
    run = [];
  }
  return { pts, weak, frac: weak.filter(Boolean).length / n };
}
