// Tracing regression: guided-filter outline on a hard synthetic case, low-light recovery, and manual Select / Add / Remove.
import { chromium } from 'playwright';
import fs from 'fs';

const URL = process.env.URL || 'http://localhost:8123/';
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })).newPage();
await page.addInitScript(() => { localStorage.setItem('gf-intro-done', '1'); localStorage.setItem('gf-more-review', '1'); localStorage.setItem('gf-more-obj', '1'); });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(URL);
await page.waitForFunction(() => window.__gfReady);
let fails = 0;
const ok = (name, cond, extra = '') => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? '  ' + extra : '')); if (!cond) fails++; };

const minRect = (outline) => page.evaluate((o) => {
  // same idea as the review readout: longest/shortest side of the min-area rectangle, via rotating calipers lite
  let best = null;
  for (let i = 0; i < o.length; i++) {
    const a = o[i], b = o[(i + 1) % o.length], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), c = Math.cos(ang), s = Math.sin(ang);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of o) { const x = p[0] * c + p[1] * s, y = -p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const w = x1 - x0, h = y1 - y0, area = w * h;
    if (!best || area < best.area) best = { area, l: Math.max(w, h), w: Math.min(w, h) };
  }
  return best;
}, outline);

async function openPhoto(file) {
  await page.click('#btnAdd');
  await page.waitForSelector('#fLib', { state: 'attached' });
  await page.setInputFiles('#fLib', file);
  await page.waitForFunction(() => document.querySelector('#rCv') || document.querySelector('#mCv') || document.querySelector('.err'), null, { timeout: 90000 });
  await page.waitForTimeout(250);
  return page.evaluate(() => {
    const d = window.__gfDebug.last;
    return { outline: d.outline, tol: d.tol, shadow: d.shadow, area: d.outline ? null : null, timing: d.timing, info: document.querySelector('#rInfo')?.textContent, manual: !!document.querySelector('#mCv'), err: document.querySelector('.err')?.textContent };
  });
}

// Hard pale case: white circle, guided filter should stay close to 40 mm.
{
  const r = await openPhoto('tests/hard_tint/hard01_circle40_white.jpg');
  ok('hard white circle traced', !!r.outline && r.outline.length > 8, JSON.stringify({ n: r.outline && r.outline.length, tol: r.tol, err: r.err, manual: r.manual }));
  if (r.outline) {
    const sz = await minRect(r.outline);
    ok('hard white circle size near 40 mm', Math.abs(sz.l - 40) < 1.2 && Math.abs(sz.w - 40) < 1.2, JSON.stringify(sz));
  }
  ok('segment time stays interactive', r.timing && r.timing.segment < 400, JSON.stringify(r.timing && { segment: Math.round(r.timing.segment), prep: Math.round(r.timing.prep) }));
  await page.click('[data-x]');
}

// Low-light recovery: darkened far white part used to collapse to a ~16 x 49 mm fragment.
{
  const r = await openPhoto('tests/real/lowlight/dark_real-white-part-far-hard-shadow.jpg');
  ok('dark white part traced', !!r.outline && !r.manual, JSON.stringify({ n: r.outline && r.outline.length, tol: r.tol, manual: r.manual, err: r.err }));
  if (r.outline) {
    const sz = await minRect(r.outline);
    ok('dark white part recovered near 40 x 80 mm', sz.l > 70 && sz.w > 34 && sz.l < 90 && sz.w < 48, JSON.stringify({ ...sz, tol: r.tol }));
    const area = await page.evaluate(() => {
      const o = window.__gfDebug.last.outline; let a = 0;
      for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; a += p[0] * q[1] - q[0] * p[1]; }
      return Math.abs(a) / 2;
    });
    ok('dark white part outline covers the part', area > 2200, 'area ' + area.toFixed(1));
    ok('dark white part auto tolerance lowered', r.tol <= 12, 'tol ' + r.tol);
  }
  await page.click('[data-x]');
}

// Manual fixes still work on a normal real photo.
{
  const r = await openPhoto('tests/real/real-floss-blue-hard-shadow.jpg');
  ok('floss traced', !!r.outline, JSON.stringify({ n: r.outline && r.outline.length, info: r.info }));
  const before = r.outline;
  const area0 = await page.evaluate(() => {
    const o = window.__gfDebug.last.outline; let a = 0;
    for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return Math.abs(a) / 2;
  });
  // Select: tap near the outline centroid in image pixels
  const tap = await page.evaluate(() => {
    const d = window.__gfDebug, o = d.last.outline, rect = { s: d.seg.s, x0: d.seg.x0, y0: d.seg.y0 };
    let cx = 0, cy = 0; for (const p of o) { cx += p[0]; cy += p[1]; } cx /= o.length; cy /= o.length;
    return [(cx - rect.x0) * rect.s, (cy - rect.y0) * rect.s];
  });
  await page.click('#rModes [data-m="pick"]');
  await page.evaluate(([x, y]) => {
    const c = document.querySelector('#rCv'), b = c.getBoundingClientRect(), Z = window.__gfZoom;
    const k = b.width / Z.rectW();
    const ev = new MouseEvent('click', { bubbles: true });
    // use the same mapping the UI uses: image px -> client
    const clientX = b.left + x * k * Z.V.z + Z.V.tx, clientY = b.top + y * k * Z.V.z + Z.V.ty;
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX, clientY, pointerId: 1, pointerType: 'mouse' }));
    c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX, clientY, pointerId: 1, pointerType: 'mouse' }));
  }, tap);
  await page.waitForTimeout(200);
  const afterPick = await page.evaluate(() => window.__gfDebug.last.outline && window.__gfDebug.last.outline.length);
  ok('Select keeps an outline', afterPick > 8, 'n ' + afterPick);

  await page.evaluate(() => document.querySelector('#rMore').open = true);
  await page.click('#rModes2 [data-m="remove"]');
  await page.evaluate(([x, y]) => {
    const c = document.querySelector('#rCv'), b = c.getBoundingClientRect(), Z = window.__gfZoom;
    const k = b.width / Z.rectW();
    const clientX = b.left + x * k * Z.V.z + Z.V.tx, clientY = b.top + y * k * Z.V.z + Z.V.ty;
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX, clientY, pointerId: 1, pointerType: 'mouse' }));
    c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX, clientY, pointerId: 1, pointerType: 'mouse' }));
  }, tap);
  await page.waitForTimeout(250);
  const area1 = await page.evaluate(() => {
    const o = window.__gfDebug.last.outline; if (!o) return 0; let a = 0;
    for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return Math.abs(a) / 2;
  });
  ok('Remove area changes the outline', area1 < area0 * 0.85, JSON.stringify({ area0: +area0.toFixed(1), area1: +area1.toFixed(1) }));

  await page.click('#rAuto');
  await page.waitForTimeout(250);
  const area2 = await page.evaluate(() => {
    const o = window.__gfDebug.last.outline; if (!o) return 0; let a = 0;
    for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return Math.abs(a) / 2;
  });
  ok('Reset to auto restores the object', Math.abs(area2 - area0) / area0 < 0.08, JSON.stringify({ area0: +area0.toFixed(1), area2: +area2.toFixed(1) }));
  await page.click('[data-x]');
}

ok('no page errors', errs.length === 0, errs.join(' | '));
await browser.close();
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all passed');
