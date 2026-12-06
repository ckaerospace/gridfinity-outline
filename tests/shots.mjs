// Main-screen screenshots at phone size (390 x 844 CSS px, 2x) for before/after comparisons.
// Uses only stable element ids, so the same script runs against older builds too.
//   URL=http://localhost:8123/ OUT=screenshots/after SCHEME=dark node tests/shots.mjs
import { chromium } from 'playwright';
import fs from 'fs';
const URL = process.env.URL || 'http://localhost:8123/', OUT = process.env.OUT || 'screenshots/shots', SCHEME = process.env.SCHEME || 'dark';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: SCHEME, serviceWorkers: 'block' });
const page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const shot = async (n) => { await page.waitForTimeout(450); await page.screenshot({ path: `${OUT}/${n}.png` }); console.log('shot', n); };
const ev = (f, a) => page.evaluate(f, a);
const has = (sel) => page.locator(sel).count().then((n) => n > 0);
await page.goto(URL); await ev(() => { localStorage.clear(); indexedDB.deleteDatabase('gf-outline'); }); await page.reload(); await page.waitForFunction(() => window.__gfReady);
await page.waitForSelector('#intro:not([hidden])'); await shot('01-intro');
await page.click('#inSkip'); await shot('02-home');
await page.click('#btnAdd'); await page.waitForSelector('#fLib', { state: 'attached' }); await shot('03-photo');
await page.setInputFiles('#fLib', 'tests/real/real-floss-blue-hard-shadow.jpg'); await page.waitForSelector('#rCv', { timeout: 90000 }); await shot('04-outline');
await page.click('#rUse'); await page.waitForTimeout(500);
// height correction on a rendered 50 x 30 x 25 mm box (15 degree tilt, EXIF, height tag on top): new UI (#hcH, Straight) or the old slider (#rHN, inside More)
await page.click('#btnAdd'); await page.setInputFiles('#fLib', 'tests/synth/tall_box_h25_t15_exif_tag.jpg'); await page.waitForSelector('#rCv', { timeout: 90000 });
const ctl = (await has('#hcH')) ? '#hcBox' : '#rHN';
if (ctl === '#hcBox') { await page.fill('#hcH', '25'); await page.dispatchEvent('#hcH', 'change'); await page.click('#hcShape [data-shape="box"]'); }
else { await ev(() => { const d = document.querySelector('#rMore'); if (d) d.open = true; }); await page.fill('#rHN', '25'); await page.dispatchEvent('#rHN', 'change'); }
await page.waitForTimeout(300); await ev(() => document.querySelector('#rCv').scrollIntoView({ block: 'end' })); await ev(() => { const b = document.querySelector('.ov-body'); if (b) b.scrollTop = 0; });
await shot('05-outline-height');
await ev((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), ctl);
await shot('05b-height-controls');
await page.click('#rUse'); await page.waitForTimeout(500);
const add = async (f) => { await page.click('#btnAdd'); await page.setInputFiles('#fLib', f); await page.waitForSelector('#rCv', { timeout: 90000 }); await page.waitForTimeout(200); await page.click('#rUse'); await page.waitForTimeout(500); };
await add('tests/synth/circle40_dark_t15_s104.jpg'); await add('tests/synth/wrench_steel_t20_s107.jpg');
await page.waitForFunction(() => /min/.test(document.querySelector('#estT')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});
await shot('06-bin');
await page.click('#btnBin'); await shot('07-bin-settings');
await page.mouse.click(195, 40); await page.waitForTimeout(300);
await page.click('#viewSeg [data-view="3d"]'); await page.waitForFunction(() => window.__gf3dRendered > 0, null, { timeout: 30000 }).catch(() => {}); await page.waitForTimeout(900); await shot('08-3d');
await page.click('#viewSeg [data-view="plan"]');
await page.click('#btnExport'); await shot('09-export');
await page.mouse.click(195, 40); await page.waitForTimeout(300);
await ev(() => window.__gf.persist()); await page.click('#btnProjects'); await page.waitForSelector('.projlist li', { timeout: 5000 }).catch(() => {}); await shot('10-projects');
console.log('errors', JSON.stringify(errs)); await browser.close();
