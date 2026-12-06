// Tall-object tests: renders in tests/tall (tools/synth.py tall tests/tall). Runs the real app; enters the true height, records the traced outline,
// the corrected outline for both shapes, the camera estimate and the height tag result.
import { chromium } from 'playwright'; import fs from 'fs';
const URL = process.env.URL || 'http://localhost:8123/', dir = process.env.DIR || 'tests/tall', gt = JSON.parse(fs.readFileSync(dir + '/gt.json'));
const browser = await chromium.launch(); const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })).newPage();
await page.addInitScript(() => { localStorage.setItem('gf-intro-done', '1'); });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(URL); await page.waitForFunction(() => window.__gfReady); const out = [];
const snap = () => page.evaluate(() => { const d = window.__gfDebug.last; return { o: d.outlineCorr, cam: d.cam, corr: d.corr, note: document.querySelector('#rInfo').textContent, msg: document.querySelector('#hcMsg').textContent, warn: document.querySelector('#rWarn').textContent }; });
for (const c of gt) {
  await page.click('#btnAdd'); await page.setInputFiles('#fLib', `${dir}/${c.file}`);
  await page.waitForFunction(() => document.querySelector('#rCv') || document.querySelector('#mCv'), null, { timeout: 90000 });
  if (!(await page.$('#rCv'))) { out.push({ ...c, fail: 'sheet' }); await page.click('[data-x]'); continue; }
  const raw = await page.evaluate(() => ({ o: window.__gfDebug.last.outline, cam: window.__gfDebug.last.cam, tilt: window.__gfDebug.last.cal.tilt, exif: window.__gfDebug.last.exif }));
  const r = { ...c, raw };
  if (c.height > 0 && !c.twinOf) {
    await page.fill('#hcH', String(c.height)); await page.dispatchEvent('#hcH', 'change');
    await page.click('#hcShape [data-shape="box"]'); r.box = await snap();
    await page.click('#hcShape [data-shape="round"]'); r.round = await snap();
  }
  out.push(r); await page.click('[data-x]');
}
fs.writeFileSync(process.env.OUT || 'tests/tall_results.json', JSON.stringify(out, (k, v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v))); await browser.close();
console.log(out.length, 'cases');
