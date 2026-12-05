// Unit tests for the height correction (node --test tests/unit). Synthetic cameras: tests/unit/synthcam.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readExif, f35ToPx, pxToF35, focalFromExif, focalFromH, focalFromSheet, poseFromH, cameraData, resolveCamera, footPoint, correctOutline, correctionInfo, hullIntersect, lowCamera, F35_DEFAULT, tagScale, dFromTag, zFromTag, oddAspect } from '../../dist/js/camera.js';
import { homography, minRect, area, perimeter, nearestOnPolygon, inv3, applyH } from '../../dist/js/geom.js';
import { initManifold, polyIntersect, getM } from '../../dist/js/bin.js';
import { TAG, tagCorners } from '../../dist/js/sheetdef.js';
import { makeCamera, markerObs, rectifiedSilhouette, boxPoints, rect, cylinderPoints, mulberry32 } from './synthcam.mjs';

const W = 1500, Hh = 2000, F = 0.85 * Hh; // decoded portrait phone photo, focal length as in tools/synth.py
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
// symmetric Hausdorff distance between two polygons (vertex to boundary, both ways)
const hausdorff = (A, B) => Math.max(...A.map((p) => nearestOnPolygon(B, p).d), ...B.map((p) => nearestOnPolygon(A, p).d));
// how far polygon A reaches outside polygon B (0 if A is inside B)
const outside = (A, B) => { let m = 0; for (const p of A) if (!inside(B, p)) m = Math.max(m, nearestOnPolygon(B, p).d); return m; };
function inside(poly, [x, y]) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }

// ---------- EXIF ----------
function tiffBytes(le, { f35 = 26, fmm = [57, 10], orient = 6, make = 'Apple', model = 'iPhone 13', px = 4032, py = 3024, zoom = null } = {}) {
  const ifd0 = [[0x010f, 2, make + '\0'], [0x0110, 2, model + '\0'], [0x0112, 3, orient], [0x8769, 4, 0]];
  const exif = [[0x920a, 5, fmm], [0xa002, 4, px], [0xa003, 4, py], ...(f35 ? [[0xa405, 3, f35]] : []), ...(zoom ? [[0xa404, 5, zoom]] : [])];
  const buf = new Uint8Array(512), dv = new DataView(buf.buffer); let extra = 300;
  buf.set(le ? [0x49, 0x49] : [0x4d, 0x4d]); dv.setUint16(2, 42, le); dv.setUint32(4, 8, le);
  const write = (off, entries) => { dv.setUint16(off, entries.length, le); entries.forEach(([tag, type, v], i) => { const e = off + 2 + 12 * i; dv.setUint16(e, tag, le); dv.setUint16(e + 2, type, le);
    if (type === 2) { dv.setUint32(e + 4, v.length, le); if (v.length <= 4) [...v].forEach((c, k) => (buf[e + 8 + k] = c.charCodeAt(0))); else { dv.setUint32(e + 8, extra, le); [...v].forEach((c, k) => (buf[extra + k] = c.charCodeAt(0))); extra += v.length + 1; } }
    else if (type === 5) { dv.setUint32(e + 4, 1, le); dv.setUint32(e + 8, extra, le); dv.setUint32(extra, v[0], le); dv.setUint32(extra + 4, v[1], le); extra += 8; }
    else { dv.setUint32(e + 4, 1, le); type === 3 ? dv.setUint16(e + 8, v, le) : dv.setUint32(e + 8, v, le); } }); dv.setUint32(off + 2 + 12 * entries.length, 0, le); };
  const exifOff = 8 + 2 + 12 * ifd0.length + 4; ifd0[3][2] = exifOff; write(8, ifd0); write(exifOff, exif);
  return buf.subarray(0, extra);
}
const jpegWith = (tiff) => { const app1 = new Uint8Array([0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]); const len = app1.length - 2; app1[2] = len >> 8; app1[3] = len & 255;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, ...app1, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]); };

test('readExif: JPEG APP1, both byte orders', () => {
  for (const le of [true, false]) {
    const x = readExif(jpegWith(tiffBytes(le)).buffer);
    assert.equal(x.f35, 26); assert.ok(Math.abs(x.fmm - 5.7) < 1e-9); assert.equal(x.orientation, 6); assert.equal(x.make, 'Apple'); assert.equal(x.model, 'iPhone 13'); assert.equal(x.px, 4032); assert.equal(x.py, 3024);
  }
});
test('readExif: no EXIF, stripped EXIF, HEIF-style embedded block, garbage', () => {
  assert.equal(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]).buffer), null);
  const stripped = readExif(jpegWith(tiffBytes(true, { f35: 0, fmm: [0, 1] })).buffer); assert.equal(stripped.f35, undefined);
  const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 6, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiffBytes(false, { f35: 24 })]);
  assert.equal(readExif(heic.buffer).f35, 24);
  const junk = new Uint8Array(4096).map((_, i) => (i * 7919) & 255); assert.doesNotThrow(() => readExif(junk.buffer));
  const truncated = jpegWith(tiffBytes(true)).subarray(0, 40); assert.doesNotThrow(() => readExif(truncated));
});

// ---------- focal length conversions ----------
test('f35ToPx: diagonal equivalence, orientation, crops, downscaling', () => {
  const f = f35ToPx(26, 4032, 3024); assert.ok(Math.abs(f - 26 * 5040 / Math.hypot(36, 24)) < 1e-9); assert.ok(Math.abs(f - 3028) < 1.5); // iPhone main camera: 5.7 mm / 1.9 um = 3000 px
  assert.equal(f35ToPx(26, 3024, 4032), f);                     // portrait
  assert.ok(Math.abs(f35ToPx(26, 4032, 2268) - f) < 1e-9);      // 16:9 crop keeps the full width
  assert.ok(Math.abs(f35ToPx(26, 3024, 3024) - f) < 1e-9);      // 1:1 crop keeps the full height
  assert.ok(Math.abs(f35ToPx(26, 2000, 1500) - f * 2000 / 4032) < 1e-9); // the app decodes at 2000 px
  assert.ok(Math.abs(pxToF35(f, 4032, 3024) - 26) < 1e-12);
  assert.ok(Math.abs(focalFromExif({ fmm: 5.7, fpRes: 1 / 0.0019, px: 4032, py: 3024 }, 2000, 1500).f - 3000 * 2000 / 4032) < 1e-6);
  assert.equal(focalFromExif({ make: 'x' }, 2000, 1500), null);
});

// ---------- focal length from the sheet ----------
test('focalFromH: exact on noise-free tilted views', () => {
  for (const [N, D, roll] of [[[30, 60], 380, 0], [[180, 250], 420, 25], [[-40, 140], 360, -70], [[105, -60], 400, 180]]) {
    const cam = makeCamera({ f: F, w: W, h: Hh, N, D, roll }); assert.ok(cam.tilt > 8, 'test view should be tilted');
    assert.ok(Math.abs(focalFromH(cam.H, W, Hh) / F - 1) < 1e-6, `tilt ${cam.tilt.toFixed(1)}`);
  }
});
test('focalFromSheet: usable when tilted, rejected when straight down', () => {
  const tilted = makeCamera({ f: F, w: W, h: Hh, N: [20, 40], D: 380 }), o1 = markerObs(tilted, 0.4, 3); assert.ok(o1.inView);
  const r1 = focalFromSheet(o1.src, o1.dst, W, Hh, { sigma: 0.4 });
  assert.ok(r1.ok, `tilt ${tilted.tilt.toFixed(1)} rel ${r1.rel}`); assert.ok(Math.abs(r1.f / F - 1) < 3 * r1.rel + 0.01, `f ${r1.f} vs ${F}`);
  const flat = makeCamera({ f: F, w: W, h: Hh, N: [108, 150], D: 400 }), o2 = markerObs(flat, 0.4, 4); assert.ok(flat.tilt < 1.5);
  assert.equal(focalFromSheet(o2.src, o2.dst, W, Hh, { sigma: 0.4 }).ok, false);
});

// ---------- pose ----------
test('poseFromH: recovers nadir point and camera height', () => {
  for (const [N, D, roll] of [[[105, 148], 400, 0], [[40, 90], 300, 15], [[190, 260], 520, -40], [[-30, 200], 350, 90]]) {
    const cam = makeCamera({ f: F, w: W, h: Hh, N, D, roll }), p = poseFromH(cam.H, F, W, Hh);
    assert.ok(Math.abs(p.D - D) < 1e-6 && dist(p.N, N) < 1e-6, JSON.stringify(p.N) + ' ' + p.D);
    assert.ok(Math.abs(p.tilt - cam.tilt) < 1e-6);
    const o = markerObs(cam, 0.5, 9), q = poseFromH(homography(o.src, o.dst), F, W, Hh); // realistic corner noise
    assert.ok(Math.abs(q.D / D - 1) < 0.01 && dist(q.N, N) < 3, `noisy: D ${q.D.toFixed(1)} vs ${D}, N off ${dist(q.N, N).toFixed(2)} mm`);
  }
});

// ---------- the brief's example ----------
test('footPoint: D = 400, h = 30, edge 100 mm from N traces 8.1 mm too far out', () => {
  const cam = { N: [0, 0], D: 400 }, seen = [100 * 400 / 370, 0];
  assert.ok(Math.abs(seen[0] - 100 - 8.108) < 1e-3);
  assert.ok(dist(footPoint(seen, cam, 30), [100, 0]) < 1e-12);
});

// ---------- box of known height at a known pose ----------
function boxCase({ N, D, roll = 0, h, foot, sigma = 0, seed = 1, lens = {} }) {
  const cam = makeCamera({ f: F, w: W, h: Hh, N, D, roll }), o = markerObs(cam, sigma, seed), Hfit = homography(o.src, o.dst);
  const raw = rectifiedSilhouette(cam, boxPoints(foot, h), Hfit);
  const cd = cameraData({ H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: sigma * 1.2 }), est = resolveCamera(cd, lens);
  return { cam, raw, est, inView: o.inView };
}
test('box: corrected footprint matches the truth; uncorrected error is r*h/(D-h)', async () => {
  await initManifold();
  const foot = rect(95, 160, 60, 40, 25), h = 30;
  // exact pose (camera known): every vertex back on the footprint
  const c0 = boxCase({ N: [140, 120], D: 400, h, foot, lens: { f35: pxToF35(F, W, Hh) } });
  const corr0 = correctOutline(c0.raw, { ...c0.est, sd: 0 }, h, 'box', polyIntersect);
  assert.ok(hausdorff(corr0, foot) < 1e-6, 'exact: ' + hausdorff(corr0, foot));
  // as used: camera height at the upper end of its uncertainty (3 % for a known lens) leaves a little on every side, never less than the footprint
  const corrS = correctOutline(c0.raw, c0.est, h, 'box', polyIntersect), ms = minRect(corrS), mt = minRect(foot);
  assert.ok(outside(foot, corrS) < 1e-6 && ms.l - mt.l < 0.5 && ms.w - mt.w < 0.5, `with margin ${ms.l.toFixed(2)} x ${ms.w.toFixed(2)}`);
  // uncorrected: the farthest corner traces at r * D / (D - h) from N
  const far = foot.reduce((a, p) => (dist(p, c0.cam.N) > dist(a, c0.cam.N) ? p : a)), r = dist(far, c0.cam.N), seen = c0.raw.reduce((a, p) => (dist(p, c0.cam.N) > dist(a, c0.cam.N) ? p : a));
  assert.ok(Math.abs(dist(seen, c0.cam.N) - r * 400 / 370) < 1e-6);
  const before = minRect(c0.raw), truth = minRect(foot);
  assert.ok(before.l - truth.l > 2 && before.w - truth.w > 2, `uncorrected ${before.l.toFixed(2)} x ${before.w.toFixed(2)}`);
});
test('box, realistic: tilted camera, 0.5 px corner noise, focal length estimated from the sheet: within 0.5 mm', async () => {
  await initManifold();
  const rows = [];
  for (const [N, D, roll, h, seed] of [[[20, 40], 380, 0, 30, 1], [[200, 260], 420, 20, 25, 2], [[-20, 230], 360, -30, 35, 3], [[160, 20], 450, 60, 40, 4]]) {
    const foot = rect(100, 150, 55, 38, 10 + 20 * seed), c = boxCase({ N, D, roll, h, foot, sigma: 0.5, seed });
    assert.ok(c.inView); assert.equal(c.est.src, 'sheet', 'focal length should come from the sheet for a tilted view');
    const corr = correctOutline(c.raw, c.est, h, 'box', polyIntersect), t = minRect(foot), a = minRect(c.raw), b = minRect(corr);
    rows.push({ tilt: +c.cam.tilt.toFixed(1), D, h, f35err: +(c.est.f35 / pxToF35(F, W, Hh) - 1).toFixed(3), raw: [+(a.l - t.l).toFixed(2), +(a.w - t.w).toFixed(2)], corrected: [+(b.l - t.l).toFixed(2), +(b.w - t.w).toFixed(2)], hausdorff: +hausdorff(corr, foot).toFixed(2) });
    assert.ok(Math.abs(b.l - t.l) < 0.5 && Math.abs(b.w - t.w) < 0.5, JSON.stringify(rows.at(-1)));
    assert.ok(hausdorff(corr, foot) < 0.6, JSON.stringify(rows.at(-1)));
  }
  console.log(rows);
});
test('box, straight down: EXIF focal length gives a near-exact correction; the assumed 26 mm, used cautiously, is safe for main cameras only', async () => {
  await initManifold();
  const foot = rect(70, 120, 50, 30, 30), h = 25, t = minRect(foot), rows = [];
  for (const f35 of [23, 26, 29.4, 38, 52]) { // phone main cameras 23 to 28 mm; 38: 1.5x zoom; 52: 2x zoom
    const f = f35ToPx(f35, W, Hh), cam = makeCamera({ f, w: W, h: Hh, N: [110, 150], D: 400 }), o = markerObs(cam, 0.3, 5), Hfit = homography(o.src, o.dst);
    const raw = rectifiedSilhouette(cam, boxPoints(foot, h), Hfit);
    const exif = resolveCamera(cameraData({ H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.35, exif: { f35 } }));
    assert.equal(exif.src, 'exif'); assert.ok(Math.abs(exif.D / 400 - 1) < 0.01);
    const ce = minRect(correctOutline(raw, exif, h, 'box', polyIntersect));
    assert.ok(ce.l - t.l > -0.05 && ce.l - t.l < 0.3 && ce.w - t.w > -0.05 && ce.w - t.w < 0.3, `exif ${f35}: ${ce.l.toFixed(2)} x ${ce.w.toFixed(2)}`);
    const def = resolveCamera(cameraData({ H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.35 }));
    assert.equal(def.src, 'default'); assert.ok(Math.abs(def.f35 - F35_DEFAULT) < 1e-9);
    const cd = minRect(correctOutline(raw, def, h, 'box', polyIntersect)), zoomed = f35 > 30;
    rows.push({ f35, exif: [+(ce.l - t.l).toFixed(2), +(ce.w - t.w).toFixed(2)], assumed26: [+(cd.l - t.l).toFixed(2), +(cd.w - t.w).toFixed(2)] });
    // main camera: D comes out 13 % low at worst (29.4 mm), the one-sigma margin (15 %) covers it; a zoomed shot needs the zoom answer in the UI
    if (!zoomed) assert.ok(cd.l - t.l > -0.05 && cd.w - t.w > -0.05, JSON.stringify(rows.at(-1)));
    else assert.ok(cd.l - t.l < 0, 'zoomed shot with the lens assumed over-corrects: ' + JSON.stringify(rows.at(-1)));
  }
  console.log(rows);
});

// ---------- lying cylinder: why "round" exists ----------
test('cylinder: round shape never cuts into the footprint, box shape does', async () => {
  await initManifold();
  for (const [N, D, cx, cy, deg] of [[[150, 60], 360, 80, 170, 20], [[30, 250], 420, 120, 120, 75]]) {
    const R = 10, L = 90, cam = makeCamera({ f: F, w: W, h: Hh, N, D }), Hfit = cam.H, raw = rectifiedSilhouette(cam, cylinderPoints(cx, cy, R, L, deg), Hfit);
    const est = resolveCamera(cameraData({ H: Hfit, w: W, h: Hh }), { f35: pxToF35(F, W, Hh) }), foot = rect(cx, cy, L, 2 * R, deg);
    const round = correctOutline(raw, est, 2 * R, 'round', polyIntersect), box = correctOutline(raw, est, 2 * R, 'box', polyIntersect);
    assert.ok(outside(foot, round) < 0.05, 'round must contain the footprint: ' + outside(foot, round));
    assert.ok(outside(foot, box) > 1, 'box over-corrects a cylinder: ' + outside(foot, box));
    // what round leaves: R (1/cos(theta) - 1) per side across the axis; along it, the end caps' top rim (2R high) is corrected for R only
    const rmax = Math.max(...foot.map((p) => dist(p, N))), th = Math.atan(rmax / (D - 2 * R)), mr = minRect(round);
    assert.ok(mr.w - 2 * R < 2 * R * (1 / Math.cos(th) - 1) + 0.1, `round excess across ${(mr.w - 2 * R).toFixed(2)}`);
    assert.ok(mr.l - L < 2 * rmax * R / (D - 2 * R) + 0.1, `round excess along ${(mr.l - L).toFixed(2)}`);
  }
});

// ---------- non-convex prism ----------
test('L-shaped prism: exact with polygon intersection, conservative with the hull fallback', async () => {
  const M = await initManifold();
  const Lp = [[60, 120], [130, 120], [130, 145], [90, 145], [90, 190], [60, 190]], h = 28, cam = makeCamera({ f: F, w: W, h: Hh, N: [170, 60], D: 380 });
  // image silhouette of a non-convex prism = union of base, top and side quads
  const base = Lp.map(([x, y]) => cam.project([x, y, 0])), top = Lp.map(([x, y]) => cam.project([x, y, -h])), quads = Lp.map((_, i) => { const j = (i + 1) % Lp.length; return [base[i], base[j], top[j], top[i]]; });
  const csOf = (p) => M.CrossSection.ofPolygons([area(p) > 0 ? p : [...p].reverse()], 'Positive');
  let u = csOf(base); for (const q of [top, ...quads]) u = u.add(csOf(q));
  const img = u.toPolygons().reduce((a, p) => (Math.abs(area(p)) > Math.abs(area(a)) ? p : a)), Hi = inv3(cam.H), raw = img.map(([x, y]) => applyH(Hi, x, y));
  const est = { ...resolveCamera(cameraData({ H: cam.H, w: W, h: Hh }), { f35: pxToF35(F, W, Hh) }), sd: 0 };
  const exact = correctOutline(raw, est, h, 'box', polyIntersect), hull = correctOutline(raw, est, h, 'box', hullIntersect);
  const t = minRect(Lp), e = minRect(exact), excess = (Math.abs(area(exact)) - Math.abs(area(Lp))) / perimeter(Lp);
  console.log({ raw: +((Math.abs(area(raw)) - Math.abs(area(Lp))) / perimeter(Lp)).toFixed(2), exact: +excess.toFixed(3), hull: +((Math.abs(area(hull)) - Math.abs(area(Lp))) / perimeter(Lp)).toFixed(2), hausdorff: +hausdorff(exact, Lp).toFixed(2) });
  assert.ok(outside(Lp, exact) < 0.02, 'exact intersection keeps the footprint');
  assert.ok(Math.abs(e.l - t.l) < 0.05 && Math.abs(e.w - t.w) < 0.05 && excess < 0.1, `exact: mean excess ${excess.toFixed(3)} mm`);
  assert.ok(outside(Lp, hull) < 0.02 && Math.abs(area(hull)) >= Math.abs(area(exact)) - 1e-6, 'hull fallback keeps the footprint');
  assert.ok(getM());
});

// ---------- camera choice ----------
test('resolveCamera: manual > EXIF > sheet > zoom / default; stale EXIF overruled by a confident sheet estimate', () => {
  const cam = makeCamera({ f: F, w: W, h: Hh, N: [20, 40], D: 380 }), o = markerObs(cam, 0.3, 11), Hfit = homography(o.src, o.dst), f35 = pxToF35(F, W, Hh);
  const base = { H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.4 };
  assert.equal(resolveCamera(cameraData({ ...base, exif: { f35: 26 } }), { f35: 50 }).src, 'manual');
  assert.equal(resolveCamera(cameraData({ ...base, exif: { f35: Math.round(f35) } })).src, 'exif');
  const stale = resolveCamera(cameraData({ ...base, exif: { f35: 52 } })); assert.equal(stale.src, 'sheet'); assert.equal(stale.note, 'exif-mismatch');
  assert.equal(resolveCamera(cameraData(base)).src, 'sheet');
  const flatCam = makeCamera({ f: F, w: W, h: Hh, N: [105, 150], D: 400 }), o2 = markerObs(flatCam, 0.3, 12), flat = cameraData({ H: homography(o2.src, o2.dst), w: W, h: Hh, src: o2.src, dst: o2.dst, rms: 0.4 });
  assert.equal(resolveCamera(flat).src, 'default'); const z2 = resolveCamera(flat, { zoom: 2 }); assert.equal(z2.src, 'zoom'); assert.ok(Math.abs(z2.f35 - 52) < 1e-9);
  assert.ok(Math.abs(z2.D / resolveCamera(flat).D - 2) < 0.02, 'camera height scales with the focal length');
  const local = resolveCamera({ ...flat, o: [100, 150] }); assert.ok(dist(local.N, [resolveCamera(flat).N[0] - 100, resolveCamera(flat).N[1] - 150]) < 1e-9);
});
// ---------- height check tag ----------
// Tag (16 mm square, TAG.thick of paper) lying on top of an object of height h, centre c, turned by deg; optionally tipped by `tip` degrees about its x axis.
function tagSeen(cam, Hfit, { c, h, deg = 0, tip = 0, sigma = 0, seed = 3 }) {
  const rnd = mulberry32(seed), g = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const local = tagCorners(), s = TAG.size, a = deg * Math.PI / 180, ct = Math.cos(tip * Math.PI / 180), st = Math.sin(tip * Math.PI / 180), Hi = inv3(Hfit);
  const seen = local.map(([x, y]) => {
    const lx = x - s / 2, ly = (y - s / 2) * ct, lz = (y - s / 2) * st, X = c[0] + lx * Math.cos(a) - ly * Math.sin(a), Y = c[1] + lx * Math.sin(a) + ly * Math.cos(a);
    const q = cam.project([X, Y, -(h + TAG.thick) - lz]);
    return applyH(Hi, q[0] + sigma * g(), q[1] + sigma * g());
  });
  return tagScale(local, seen);
}
test('tagScale: magnification of a flat tag is D / (D - z) for any pose; camera height and tag height follow without a focal length', () => {
  for (const [N, D, roll, h] of [[[105, 150], 400, 0, 20], [[30, 250], 360, 35, 35], [[190, 20], 450, -60, 12]]) {
    const cam = makeCamera({ f: F, w: W, h: Hh, N, D, roll }), t = tagSeen(cam, cam.H, { c: [80, 170], h, deg: 30 }), z = h + TAG.thick;
    assert.ok(t.ok && t.rms < 1e-9 && t.aniso < 1e-6, JSON.stringify(t));
    assert.ok(Math.abs(t.k - D / (D - z)) < 1e-12, `k ${t.k} vs ${D / (D - z)}`);
    assert.ok(Math.abs(dFromTag(t.k, z) - D) < 1e-6 && Math.abs(zFromTag(t.k, D) - z) < 1e-9);
  }
});
test('tag, lens unknown: camera height from the tag, corrected footprint within 0.5 mm', async () => {
  await initManifold();
  const rows = [];
  for (const [N, D, h, seed] of [[[110, 150], 400, 25, 21], [[100, 145], 330, 30, 22], [[108, 152], 470, 40, 23]]) {
    const cam = makeCamera({ f: F, w: W, h: Hh, N, D }), o = markerObs(cam, 0.3, seed), Hfit = homography(o.src, o.dst), foot = rect(95, 150, 60, 36, 15);
    const tag = tagSeen(cam, Hfit, { c: [95, 150], h, deg: 70, sigma: 0.3, seed }), raw = rectifiedSilhouette(cam, boxPoints(foot, h), Hfit);
    const cd = cameraData({ H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.35, tag });
    assert.equal(resolveCamera(cd).src, 'default', 'straight down without EXIF: no focal length');
    const est = resolveCamera(cd, {}, h);
    assert.equal(est.src, 'tag');
    const t = minRect(foot), b = minRect(correctOutline(raw, est, h, 'box', polyIntersect)), d = minRect(correctOutline(raw, resolveCamera(cd), h, 'box', polyIntersect));
    rows.push({ D, h, Dtag: +est.D.toFixed(1), sd: +est.sd.toFixed(3), corrected: [+(b.l - t.l).toFixed(2), +(b.w - t.w).toFixed(2)], default26: [+(d.l - t.l).toFixed(2), +(d.w - t.w).toFixed(2)] });
    assert.ok(Math.abs(est.D / D - 1) < 3 * est.sd + 0.01, JSON.stringify(rows.at(-1)));
    assert.ok(Math.abs(b.l - t.l) < 0.5 && Math.abs(b.w - t.w) < 0.5, JSON.stringify(rows.at(-1)));
  }
  console.log(rows);
});
test('tag, lens known: measures the object height and cross-checks the entered one', () => {
  const D = 400, h = 30, cam = makeCamera({ f: F, w: W, h: Hh, N: [100, 140], D }), o = markerObs(cam, 0.3, 31), Hfit = homography(o.src, o.dst);
  const tag = tagSeen(cam, Hfit, { c: [90, 160], h, deg: 10, sigma: 0.3, seed: 31 }), cd = cameraData({ H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.35, exif: { f35: pxToF35(F, W, Hh) }, tag });
  const none = resolveCamera(cd);
  assert.equal(none.src, 'exif'); assert.equal(none.tag.state, 'ok');
  assert.ok(Math.abs(none.tag.top - h) < 2.5 * none.tag.sdTop && none.tag.sdTop < 2, `top ${none.tag.top.toFixed(2)} ± ${none.tag.sdTop.toFixed(2)}`);
  assert.equal(resolveCamera(cd, {}, h).tag.agree, true);
  assert.equal(resolveCamera(cd, {}, 2 * h).tag.agree, false, 'a wrong height must be flagged');
  assert.equal(resolveCamera(cd, {}, h).src, 'exif', 'EXIF stays the camera source; the tag only checks it');
});
test('tag: tipped or lying on the sheet is reported, not used', () => {
  const cam = makeCamera({ f: F, w: W, h: Hh, N: [100, 140], D: 400 }), o = markerObs(cam, 0.3, 41), Hfit = homography(o.src, o.dst), base = { H: Hfit, w: W, h: Hh, src: o.src, dst: o.dst, rms: 0.35 };
  const tipped = tagSeen(cam, Hfit, { c: [90, 160], h: 25, tip: 20, sigma: 0.3, seed: 41 });
  assert.equal(tipped.ok, false, `aniso ${tipped.aniso}`);
  const r1 = resolveCamera(cameraData({ ...base, tag: tipped }), {}, 25); assert.equal(r1.tag.state, 'tilted'); assert.equal(r1.src, 'default');
  const onSheet = tagSeen(cam, Hfit, { c: [90, 160], h: 0, sigma: 0.3, seed: 42 });
  assert.equal(resolveCamera(cameraData({ ...base, tag: onSheet }), {}, 25).tag.state, 'sheet');
});
test('oddAspect: camera aspect ratios pass, free crops are flagged', () => {
  for (const [w, h] of [[4032, 3024], [3024, 4032], [2000, 1500], [4000, 2250], [2400, 1080], [3000, 3000], [6000, 4000]]) assert.equal(oddAspect(w, h), false, `${w}x${h}`);
  for (const [w, h] of [[2000, 1700], [1234, 2000], [3024, 2500]]) assert.equal(oddAspect(w, h), true, `${w}x${h}`);
  const cam = makeCamera({ f: F, w: W, h: Hh, N: [100, 140], D: 400 }), o = markerObs(cam, 0.3, 51);
  const r = resolveCamera(cameraData({ H: homography(o.src, o.dst), w: 1500, h: 1800, src: o.src, dst: o.dst, rms: 0.35, exif: { f35: 26 } }));
  assert.equal(r.note, 'exif-cropped'); assert.ok(r.sd > 0.1, 'cropped EXIF counts as weak');
});
test('correctOutline: off without height, without camera, or for objects taller than half the camera height', () => {
  const raw = rect(0, 0, 40, 20, 0), cam = { N: [100, 0], D: 300 };
  assert.equal(correctOutline(raw, cam, 0, 'box'), raw); assert.equal(correctOutline(raw, null, 20, 'box'), raw); assert.equal(correctOutline(raw, cam, 160, 'box'), raw);
  const c = correctOutline(raw, cam, 20, 'round'), info = correctionInfo(raw, c);
  assert.ok(info.after[0] < info.before[0] && info.shift > 0); assert.ok(lowCamera(cam, 80) && !lowCamera(cam, 60));
});
