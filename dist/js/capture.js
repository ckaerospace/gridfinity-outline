// Capture flow: pick photo -> detect sheet (or manual 4 corners) -> rectify -> segment -> review (outline, height correction) -> outline
import { loadCV, decodePhoto, detectSheet, manualCalibration, rectify, prepareSeg, computeDist, segment, weakEdges, SHADOW_DEFAULT, SMOOTH_DEFAULT } from './vision.js';
import { bbox, minRect, applyH } from './geom.js';
import { readExif, cameraData, resolveCamera, correctOutline, correctionInfo, lowCamera, tagScale, hullIntersect, MAX_H_FRAC } from './camera.js';
import { getM, polyIntersect } from './bin.js';

export const debug = { last: null };
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const SRC = { manual: 'set by you', exif: 'photo data', sheet: 'from sheet', tag: 'height tag', zoom: 'your zoom', default: 'assumed' };
const isect = () => (getM() ? polyIntersect : hullIntersect);
const SHOOT_ART = `<svg viewBox="0 0 240 112" aria-hidden="true"><path class="cone" d="M120 17 L42 99 M120 17 L198 99"/><line class="paper" x1="34" y1="100" x2="206" y2="100"/>
  <rect class="obj" x="98" y="85" width="44" height="15" rx="2"/><rect class="phone" x="102" y="10" width="36" height="6" rx="2"/>
  <path class="dim" d="M222 13 V100 M217 13 H227 M217 100 H227"/><text class="lbl" x="214" y="61" text-anchor="end">40 cm</text><text class="lbl acc" x="145" y="16">2×</text></svg>`;

// init: { height, shape, lens } carried over when an object is retaken
export function openCapture(root, { title = 'Add object', onStep = () => {}, init = null } = {}) {
  return new Promise((resolve) => {
    let cv = null, photo = null, cal = null, rect = null, seg = null, res = null, edits = [], pick = null, tol = 24, shadow = 85, mode = 'pick', closed = false;
    let smoothV = SMOOTH_DEFAULT, smartSess = null, smartPts = [], smartBusy = false, ruler = [], shadowFallback = false;
    let exif = null, cd = null, weak = null, cur = null, objH = init?.height > 0 ? init.height : 0, shape = init?.shape === 'box' ? 'box' : 'round', lens = { ...(init?.lens || {}) };
    const done = (v) => { if (closed) return; closed = true; onStep(null); if (rect) rect.mat.delete(); root.hidden = true; root.innerHTML = ''; resolve(v); };
    root.hidden = false;
    let curStep = 'photo'; const setStep = (st) => { curStep = st; onStep(st); };
    const ORDER = ['photo', 'outline', 'bin', 'export'];
    const stepsNav = () => `<nav class="steps">${[['photo', 'Photo'], ['outline', 'Outline'], ['bin', 'Bin'], ['export', 'Export']].map(([k, l], i) => `<button data-cstep="${k}" class="${k === curStep ? 'on' : ''}${i < ORDER.indexOf(curStep) ? ' done' : ''}"><i>0${i + 1}</i>${l}</button>`).join('')}</nav>`;
    const head = (t) => `<div class="ov-head"><button class="ghost" data-x>Cancel</button><h2>${t}</h2><span class="sp"></span></div>` + stepsNav();
    const bindX = () => { root.querySelector('[data-x]').onclick = () => done(null);
      root.querySelectorAll('[data-cstep]').forEach((b) => b.onclick = () => { const k = b.dataset.cstep; if (k === 'photo' && curStep !== 'photo') stepPick(); else if (k === 'bin' || k === 'export') done(null); }); };

    function stepPick(msg) {
      setStep('photo');
      root.innerHTML = head(title) + `<div class="ov-body shoot">
        ${msg ? `<div class="err">${msg}</div>` : ''}
        <figure class="shootart">${SHOOT_ART}</figure>
        <input id="fCam" type="file" accept="image/*" capture="environment" hidden>
        <input id="fLib" type="file" accept="image/*" hidden>
        <div class="stack"><button class="primary xl" id="bCam">Take photo</button><button class="secondary xl" id="bLib">Choose from library</button></div>
        <ol class="guide">
          <li><b>All four corner marks in view.</b> The object lies flat inside the tinted area.</li>
          <li><b>Hold the phone high and zoom in.</b> About 40 cm up at 2×. The higher the camera, the smaller the error from object height.</li>
          <li><b>Soft, even light.</b> Shade beats sun or a lamp: hard shadows trace as part of the object.</li>
          <li><b>Tall object?</b> Lay a height tag from page 2 of the sheet on top. It checks the height correction.</li>
        </ol>
        <p class="fine">Photos are processed on this device and never uploaded. <a class="link inl" href="sheet.html">Print the sheet</a></p></div>`;
      bindX();
      const go = (f) => f && process(f);
      root.querySelector('#fCam').onchange = (e) => go(e.target.files[0]); root.querySelector('#fLib').onchange = (e) => go(e.target.files[0]);
      root.querySelector('#bCam').onclick = () => root.querySelector('#fCam').click(); root.querySelector('#bLib').onclick = () => root.querySelector('#fLib').click();
    }
    const busy = (t) => { root.innerHTML = head(title) + `<div class="ov-body busy"><div class="spinner" role="progressbar" aria-label="${t}"></div><p class="micro">${t}</p></div>`; bindX(); };

    async function process(file) {
      const t0 = performance.now(); const T = {};
      busy('Reading photo');
      try {
        // EXIF focal length for the camera model; browsers and messengers often strip it, then the sheet or a default is used
        exif = null; try { exif = readExif(new Uint8Array(await file.arrayBuffer())); } catch (_) {}
        photo = await decodePhoto(file); T.decode = performance.now() - t0;
        if (!cv) { busy('Preparing engine, first time only'); cv = await loadCV(); }
        T.engine = performance.now() - t0 - T.decode;
        busy('Finding the sheet'); await new Promise((r) => setTimeout(r, 20));
        const t1 = performance.now(); cal = detectSheet(cv, photo.imageData); T.detect = performance.now() - t1;
        debug.last = { cal: { ...cal, markers: undefined }, photo: { w: photo.w, h: photo.h, origW: photo.origW, origH: photo.origH }, exif };
        if (!cal.ok) { debug.last.timing = T; return stepManual(cal.found); }
        await finish(T, t0);
      } catch (e) { console.error(e); stepPick('Could not process this photo: ' + (e.message || e)); }
    }
    async function finish(T, t0) {
      busy('Tracing outline'); await new Promise((r) => setTimeout(r, 20));
      const t2 = performance.now(); if (rect) rect.mat.delete();
      const tag = cal.tag ? tagScale(cal.tag.local, cal.tag.px.map(([u, v]) => applyH(cal.Himg2mm, u, v))) : null;
      cd = cameraData({ H: cal.Hmm2img, w: photo.w, h: photo.h, src: cal.src, dst: cal.dst, rms: cal.rms, exif, origLong: Math.max(photo.origW || 0, photo.origH || 0), manual: !!cal.manual, tag });
      smartSess = null; smartPts = [];
      rect = rectify(cv, photo.imageData, cal); T.rectify = performance.now() - t2;
      const t3 = performance.now(); shadow = SHADOW_DEFAULT; seg = prepareSeg(cv, rect, shadow); T.prep = performance.now() - t3;
      tol = Math.round(seg.autoTol); edits = []; pick = null; mode = 'pick';
      const t4 = performance.now(); runSeg();
      shadowFallback = false; ruler = [];
      for (const alt of [40, 0]) { if (res.ok) break; shadowFallback = true; shadow = alt; computeDist(seg, shadow); tol = Math.round(seg.autoTol); runSeg(); }
      /* nothing found: shadow removal may have erased a dark object */
      T.segment = performance.now() - t4; T.total = performance.now() - t0;
      Object.assign(debug.last, { timing: T, tol, shadow, outline: res.outline, rectSize: [rect.w, rect.h], cd });
      debug.rectMat = rect.mat; debug.seg = seg;
      stepReview();
    }
    function runSeg() {
      if (res && res.mask) res.mask.delete();
      res = segment(cv, seg, tol, edits, pick, smoothV);
      weak = res.ok ? weakEdges(rect, res.outline) : null;
      if (debug.last) debug.last.outline = res.outline;
    }

    // ---------- manual calibration ----------
    function stepManual(found) {
      setStep('outline');
      const pts = [], names = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
      root.innerHTML = head('Find the sheet') + `<div class="ov-body">
        <div class="hintbox"><b>Couldn't find the sheet corners${found != null ? ` (saw ${found} of 4)` : ''}.</b> Usually one is cut off, covered or washed out by glare. Step back so all four corner marks are visible and <a class="link inl" href="#" id="aRetry">retake the photo</a>.<br><span class="muted">Or tap four corners of a rectangle whose size you know, in order, and enter its size.</span></div>
        <p class="micro" id="mNext"></p>
        <div class="canvaswrap" id="mWrap"><canvas id="mCv"></canvas></div>
        <div class="pair"><label class="fl">Width, top edge<span class="numin"><input id="mW" type="number" inputmode="decimal" min="1" step="any" placeholder="required"><span>mm</span></span></label>
        <label class="fl">Height, optional<span class="numin"><input id="mH" type="number" inputmode="decimal" min="1" step="any" placeholder="estimate"><span>mm</span></span></label></div>
        <div class="actions"><button id="mUndo" class="secondary">Undo</button><button id="mGo" class="primary" disabled>Continue</button></div></div>`;
      bindX(); const cvEl = root.querySelector('#mCv'), ctx = cvEl.getContext('2d'); cvEl.width = photo.w; cvEl.height = photo.h;
      const AC = getComputedStyle(document.documentElement).getPropertyValue('--ac').trim() || '#ff5a1f';
      root.querySelector('#aRetry').onclick = (e) => { e.preventDefault(); stepPick(); };
      const redraw = () => { ctx.putImageData(photo.imageData, 0, 0); const r = Math.max(10, photo.w / 90); ctx.lineWidth = r / 3; ctx.strokeStyle = AC; ctx.fillStyle = AC;
        ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); if (pts.length === 4) ctx.closePath(); ctx.stroke();
        pts.forEach((p, i) => { ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fill(); ctx.fillStyle = '#fff'; ctx.font = `600 ${r * 1.6}px Inter, system-ui, sans-serif`; ctx.fillText(i + 1, p[0] + r * 1.3, p[1] - r * 1.3); ctx.fillStyle = AC; });
        root.querySelector('#mNext').textContent = pts.length < 4 ? `Tap the ${names[pts.length]} corner · ${pts.length + 1} of 4` : 'Enter the width, and the height if known';
        upd(); };
      const upd = () => { root.querySelector('#mGo').disabled = !(pts.length === 4 && +root.querySelector('#mW').value > 0); };
      cvEl.addEventListener('pointerdown', (e) => { if (pts.length >= 4) return; const b = cvEl.getBoundingClientRect(); pts.push([(e.clientX - b.left) / b.width * photo.w, (e.clientY - b.top) / b.height * photo.h]); redraw(); });
      root.querySelector('#mUndo').onclick = () => { pts.pop(); redraw(); }; root.querySelector('#mW').oninput = upd;
      root.querySelector('#mGo').onclick = async () => {
        const w = +root.querySelector('#mW').value, h = +root.querySelector('#mH').value || 0;
        cal = manualCalibration(photo.imageData, pts, w, h); debug.last = { ...(debug.last || {}), cal: { ...cal }, manual: true };
        const T = debug.last.timing || {}; await finish(T, performance.now());
      };
      redraw();
    }

    // ---------- height correction ----------
    // -> { cam, out (outline to use), on (corrected), info, tooTall }
    function correction() {
      const cam = cd ? resolveCamera(cd, lens, objH) : null;
      if (!res || !res.ok) return { cam, out: null, on: false };
      if (!(objH > 0) || !cam) return { cam, out: res.outline, on: false };
      if (objH >= cam.D * MAX_H_FRAC) return { cam, out: res.outline, on: false, tooTall: true };
      const out = correctOutline(res.outline, cam, objH, shape, isect());
      return { cam, out, on: true, info: correctionInfo(res.outline, out) };
    }
    const weakLens = (cam) => cam && (cam.src === 'default' || cam.src === 'zoom');

    // ---------- review ----------
    function warnings() {
      const w = [], t = cal.tilt;
      if (!cal.manual && cal.found < 4) w.push(`Only ${cal.found} of 4 corner marks found. Accuracy may be lower.`);
      if (cal.rms > 2.5) w.push(`Loose fit to the corner marks (${cal.rms.toFixed(1)} px). The sheet may be bent or not flat.`);
      if (t > 50) w.push(`Very steep angle, about ${t.toFixed(0)}°. Shoot from higher and more straight down.`);
      else if (t > 30) w.push(`Angle about ${t.toFixed(0)}°. Closer to straight down is more accurate.`);
      if (cal.manual && cal.heightEstimated) w.push(`Height ${cal.heightMM.toFixed(1)} mm was estimated from perspective. Enter it for best accuracy.`);
      if (res && res.touchesEdge) w.push(cur && cur.on ? 'The object reaches the edge of the measured area, so part of it is cut off and the corrected footprint comes out too small. Move it toward the middle and retake.' : 'The object touches the edge of the measured area and may be cut off.');
      return w;
    }
    const rulerMM = () => ruler.length === 2 ? Math.hypot(ruler[1][0] - ruler[0][0], ruler[1][1] - ruler[0][1]) / rect.s : 0;
    function detectHTML(cam) {
      const it = [cal.manual ? ['Corners', 'manual', ''] : ['Marks', `${cal.found}/4`, '']];
      if (cam) {
        const approx = weakLens(cam) || cam.note === 'exif-cropped' ? '≈' : '';
        it.push(['Camera', `${approx}${Math.round(cam.D / 10)}<i>cm</i>`, cam.src === 'tag' ? 'height tag' : '']);
        it.push(['Tilt', `${Math.round(cam.tilt)}°`, '']);
        it.push(['Lens', `${Math.round(cam.f35)}<i>mm</i>`, SRC[cam.src]]);
      }
      return it.map(([l, v, s]) => `<div><span class="micro">${l}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`).join('');
    }
    function readout(c) {
      if (mode === 'measure') return `<p class="note">${ruler.length === 2 ? `Distance <b class="num">${f1(rulerMM())} mm</b>. Tap again to measure something else.` : ruler.length ? 'Tap the second point.' : 'Tap two points to measure the distance between them.'}</p>`;
      if (!res.ok) return '<p class="note">No object found.</p>';
      const r = minRect(c.out);
      if (c.on) { const [bl, bw] = c.info.before;
        return `<div class="big"><b>${f1(r.l)} × ${f1(r.w)}</b><span>mm</span></div><p class="note">Footprint at ${f1(objH)} mm height: ${f1(Math.max(0, bl - r.l))} × ${f1(Math.max(0, bw - r.w))} mm smaller than the trace (${f1(bl)} × ${f1(bw)}). Before margin.</p>`; }
      return `<div class="big"><b>${f1(r.l)} × ${f1(r.w)}</b><span>mm</span></div><p class="note">Traced outline, ${Math.round(res.areaMM2)} mm². Before margin.</p>`;
    }
    function heightMsgs(c) {
      const cam = c.cam, out = [], t = cam && cam.tag;
      const btn = (h) => `<button class="link inl" data-useh="${h}">Use ${f1(h)} mm</button>`;
      if (c.tooTall) out.push(['warn', `Too tall for this photo: the camera was only ${Math.round(cam.D / 10)} cm above the sheet. Shoot from higher and zoom in.`]);
      else if (c.on && lowCamera(cam, objH)) out.push(['warn', `The camera was only ${Math.round(cam.D / 10)} cm up, less than 4× the object height. Small errors grow: shoot from higher and zoom in.`]);
      if (t && t.state === 'ok') {
        const top = Math.max(0, Math.round(t.top * 2) / 2), pm = Math.max(0.5, Math.round(t.sdTop * 2) / 2);
        if (objH > 0 && cam.src === 'tag') out.push(['ok', `Lens unknown: camera height taken from the height tag (${Math.round(cam.D / 10)} cm).`]);
        else if (objH > 0 && t.agree === true) out.push(['ok', `Height tag agrees: it puts the top at ${f1(top)} ± ${f1(pm)} mm.`]);
        else if (objH > 0 && t.agree === false) out.push(['warn', `Height tag disagrees: it puts the top at ${f1(top)} ± ${f1(pm)} mm. Check the height, and that the tag lies flat on top. ${btn(top)}`]);
        else if (!(objH > 0)) out.push(['ok', `Height tag found: top at ${weakLens(cam) ? 'about ' : ''}${f1(top)} ± ${f1(pm)} mm. ${btn(top)}`]);
      } else if (t && t.state === 'tilted') out.push(['warn', 'Height tag found, but it is not lying flat. Ignored.']);
      else if (t && t.state === 'sheet') out.push(['warn', 'Height tag found on the sheet. Lay it on top of the object.']);
      if (objH > 0 && weakLens(cam) && !c.tooTall) out.push(['ask', `No lens data in this photo, so the camera height is a cautious guess (${Math.round(cam.f35)} mm lens). Which zoom did you use? <span class="seg mini" id="hcZoom">${[1, 2, 3, 5].map((z) => `<button data-z="${z}" class="${(lens.zoom || 1) === z ? 'on' : ''}">${z}×</button>`).join('')}</span> A photo tilted 10 to 20° lets the sheet measure the lens; a height tag on top measures the camera height.`]);
      if (objH > 0 && cam && cam.note === 'exif-cropped') out.push(['warn', 'The photo looks cropped, so its lens data may not fit. Uncropped photos measure better.']);
      return out.map(([k, t]) => `<p class="msg ${k}">${t}</p>`).join('');
    }
    function stepReview() {
      setStep('outline'); const moreOpen = localStorage.getItem('gf-more-review') === '1';
      root.innerHTML = head('Check outline') + `<div class="ov-body review">
        <div id="rWarn"></div>
        <div class="detect" id="rDet"></div>
        <div class="canvaswrap" id="rWrap"><canvas id="rCv"></canvas><div class="zoomctl"><button id="zIn" aria-label="Zoom in">+</button><button id="zOut" aria-label="Zoom out">−</button><button id="zFit">Fit</button><span id="zLbl">1×</span></div></div>
        <div class="seg modes" id="rModes"><button data-m="pick">Select</button><button data-m="smart">Smart</button><button data-m="measure">Measure</button></div>
        <div class="readout" id="rInfo"></div>
        <div class="note" id="rHint"></div>
        <section class="hc" id="hcBox">
          <div class="hc-head"><label class="micro" for="hcH">Object height</label><span class="state" id="hcState"></span></div>
          <div class="hc-row"><span class="numin"><input id="hcH" type="number" inputmode="decimal" min="0" max="200" step="0.5" placeholder="0"><span>mm</span></span>
            <div class="seg" id="hcShape" role="group" aria-label="Shape"><button data-shape="round">Rounded</button><button data-shape="box">Straight</button></div></div>
          <p class="note" id="hcNote"></p>
          <div id="hcMsg"></div>
          <details class="more" id="hcAdv"><summary>Lens</summary>
            <label class="fl">35 mm equivalent focal length<span class="numin"><input id="hcF35" type="number" inputmode="decimal" min="10" max="300" step="1"><span>mm</span></span></label>
            <p class="note" id="hcLensNote"></p></details>
        </section>
        <details class="more" id="rMore" ${moreOpen ? 'open' : ''}><summary>Outline settings</summary>
        <div class="row"><label>Tolerance</label><input id="rTol" type="range" min="4" max="80" step="1"><div class="num"><input id="rTolN" type="number" min="4" max="80" step="1"></div></div>
        <div class="row"><label>Remove shadow</label><input id="rSh" type="range" min="0" max="100" step="1"><div class="num"><input id="rShN" type="number" min="0" max="100" step="1"></div></div>
        <div class="row"><label>Smoothing</label><input id="rSm" type="range" min="0" max="100" step="1"><div class="num"><input id="rSmN" type="number" min="0" max="100" step="1"></div></div>
        <div class="actions" id="rModes2"><button data-m="add">Add area</button><button data-m="remove">Remove area</button><button data-m="smartneg">Smart: exclude</button><button id="rAuto">Reset to auto</button></div>
        <p class="note">Select: tap the object. Smart: on-device AI, about 45 MB the first time; tap the object, then use Smart: exclude on anything wrongly included. Measure: tap two points. Zoom with pinch, double-tap or + and −.</p>
        </details></div>
        <div class="ov-foot"><button id="rRetake" class="secondary">Retake</button><button id="rUse" class="primary">Use outline</button></div>`;
      root.querySelector('#rMore').ontoggle = (e) => localStorage.setItem('gf-more-review', e.target.open ? '1' : '0');
      bindX(); const c = root.querySelector('#rCv'); const wrap = root.querySelector('#rWrap');
      c.style.aspectRatio = rect.w + ' / ' + rect.h;
      // ---- zoom / pan view: screen(css px) = img(px) * k * z + t ; canvas backing store is CSS size x devicePixelRatio, drawn from the full straightened image ----
      const V = { z: 1, tx: 0, ty: 0 }, MAXZ = 8; let base = document.createElement('canvas'); base.width = rect.w; base.height = rect.h;
      const kf = () => (c.clientWidth || 360) / rect.w;
      const clampV = () => { const k = kf(), W = rect.w * k, H = rect.h * k; V.z = Math.max(1, Math.min(MAXZ, V.z)); V.tx = Math.min(0, Math.max(W - W * V.z, V.tx)); V.ty = Math.min(0, Math.max(H - H * V.z, V.ty)); };
      const zoomAt = (cx, cy, nz) => { const o = V.z; nz = Math.max(1, Math.min(MAXZ, nz)); const r = nz / o; V.tx = cx - (cx - V.tx) * r; V.ty = cy - (cy - V.ty) * r; V.z = nz; clampV(); draw(); };
      const toImg = (clientX, clientY) => { const b = c.getBoundingClientRect(), k = b.width / rect.w; return [(clientX - b.left - V.tx) / (k * V.z), (clientY - b.top - V.ty) / (k * V.z)]; };
      const scr = ([x, y], k) => [((x - rect.x0) * rect.s) * k * V.z + V.tx, ((y - rect.y0) * rect.s) * k * V.z + V.ty];
      const tracePath = (ctx, o, k) => { ctx.beginPath(); o.forEach((p, i) => { const [px, py] = scr(p, k); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }); ctx.closePath(); };
      const draw = () => {
        const dpr = window.devicePixelRatio || 1, cw = c.clientWidth || 360, ch = cw * rect.h / rect.w, k = cw / rect.w; clampV();
        const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr); if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
        const ctx = c.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, bw, bh); ctx.imageSmoothingEnabled = k * V.z * dpr < 2; ctx.imageSmoothingQuality = 'high';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.drawImage(base, V.tx, V.ty, rect.w * k * V.z, rect.h * k * V.z);
        const AC = getComputedStyle(document.documentElement).getPropertyValue('--ac').trim() || '#ff5a1f';
        ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
        if (res.ok) {
          const on = cur && cur.on;
          // traced silhouette: the outline used as is, or a thin white reference line under the height-corrected one
          tracePath(ctx, res.outline, k); ctx.lineWidth = on ? 1.25 : 2; ctx.strokeStyle = on ? 'rgba(255,255,255,.8)' : AC; ctx.stroke();
          // edges the photo does not clearly show: dashed
          if (weak && weak.frac > 0) {
            ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = on ? 1.5 : 2.4; ctx.beginPath();
            const n = weak.pts.length;
            for (let i = 0; i < n; i++) { const j = (i + 1) % n; if (!(weak.weak[i] && weak.weak[j])) continue; const a = scr(weak.pts[i], k), b = scr(weak.pts[j], k); ctx.moveTo(...a); ctx.lineTo(...b); }
            ctx.stroke(); ctx.setLineDash([]);
          }
          if (on) {
            tracePath(ctx, cur.out, k); ctx.lineWidth = 2; ctx.strokeStyle = AC; ctx.stroke();
            const [nx, ny] = scr(cur.cam.N, k); // point straight below the camera: the correction pulls toward it
            if (nx > -10 && ny > -10 && nx < cw + 10 && ny < ch + 10) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(nx - 7, ny); ctx.lineTo(nx + 7, ny); ctx.moveTo(nx, ny - 7); ctx.lineTo(nx, ny + 7); ctx.stroke(); ctx.beginPath(); ctx.arc(nx, ny, 3.5, 0, 7); ctx.stroke(); }
          }
        }
        if (ruler.length) { const sp = ruler.map(([x, y]) => [x * k * V.z + V.tx, y * k * V.z + V.ty]); ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5;
          if (sp.length === 2) { ctx.beginPath(); ctx.moveTo(...sp[0]); ctx.lineTo(...sp[1]); ctx.stroke(); }
          sp.forEach((p) => { ctx.beginPath(); ctx.arc(p[0], p[1], 4.5, 0, 7); ctx.fill(); });
          if (sp.length === 2) { const t = f1(rulerMM()) + ' mm', mx = (sp[0][0] + sp[1][0]) / 2, my = (sp[0][1] + sp[1][1]) / 2; ctx.font = '600 13px Inter, system-ui, sans-serif'; const w = ctx.measureText(t).width + 16;
            ctx.fillStyle = 'rgba(0,0,0,.82)'; ctx.beginPath(); ctx.roundRect(mx - w / 2, my - 26, w, 22, 3); ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillText(t, mx - w / 2 + 8, my - 10); } }
        const l = root.querySelector('#zLbl'); if (l) l.textContent = (Math.round(V.z * 10) / 10) + '×';
        debug.view = { z: V.z, tx: V.tx, ty: V.ty, k };
      };
      window.__gfZoom = { V, toImg, zoomAt, draw, rectW: () => rect.w, rectH: () => rect.h, lastTap: null };
      root.querySelector('#zIn').onclick = () => zoomAt(c.clientWidth / 2, c.clientHeight / 2, V.z * 1.6);
      root.querySelector('#zOut').onclick = () => zoomAt(c.clientWidth / 2, c.clientHeight / 2, V.z / 1.6);
      root.querySelector('#zFit').onclick = () => { V.z = 1; V.tx = V.ty = 0; draw(); };
      new ResizeObserver(() => draw()).observe(wrap);
      const q = (s) => root.querySelector(s);
      const tolR = q('#rTol'), tolN = q('#rTolN'), shR = q('#rSh'), shN = q('#rShN'), smR = q('#rSm'), smN = q('#rSmN'), hN = q('#hcH'), fN = q('#hcF35');
      hN.value = objH > 0 ? objH : '';
      const paintHeight = () => {
        const cam = cur.cam;
        q('#hcState').textContent = cur.on ? 'Correction on' : 'Off';
        q('#hcState').classList.toggle('on', !!cur.on);
        q('#hcBox').classList.toggle('active', !!cur.on);
        q('#hcShape').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.shape === shape));
        q('#hcNote').innerHTML = !(objH > 0) ? 'Tall objects trace larger than they are: their top is closer to the camera. Enter the height to get the footprint.'
          : shape === 'round' ? '<b>Rounded</b>: handles, lying cylinders, tools with sloped sides. Safe for any shape.' : '<b>Straight</b>: vertical sides, like a box or block. Full correction; too much for rounded objects.';
        q('#hcMsg').innerHTML = heightMsgs(cur);
        if (cam) { fN.placeholder = String(Math.round(cam.f35)); q('#hcLensNote').textContent = `Used: ${Math.round(cam.f35)} mm, ${SRC[cam.src]}. Phone main cameras are about 24 to 28 mm; 2× zoom doubles it. Leave empty for automatic.`; }
        fN.value = lens.f35 > 0 ? lens.f35 : '';
        root.querySelectorAll('[data-useh]').forEach((b) => b.onclick = () => { objH = +b.dataset.useh; hN.value = objH; paint(); });
        root.querySelectorAll('#hcZoom [data-z]').forEach((b) => b.onclick = () => { lens.zoom = +b.dataset.z === 1 ? 0 : +b.dataset.z; paint(); });
      };
      const paint = () => {
        cur = correction();
        const id = new ImageData(new Uint8ClampedArray(rect.mat.data), rect.w, rect.h);
        if (res.ok && res.mask) { const m = res.mask.data, d = id.data; for (let i = 0; i < m.length; i++) if (!m[i]) { d[4 * i] *= 0.45; d[4 * i + 1] *= 0.45; d[4 * i + 2] *= 0.45; } }
        base.getContext('2d').putImageData(id, 0, 0);
        tolR.value = tolN.value = tol; shR.value = shN.value = shadow; smR.value = smN.value = smoothV;
        draw();
        if (debug.last) Object.assign(debug.last, { outlineCorr: res.ok ? cur.out : null, cam: cur.cam && { ...cur.cam, x: cur.cam.N[0], y: cur.cam.N[1], z: cur.cam.D }, corr: cur.info || null, weak: weak ? weak.frac : null, objH, shape });
        q('#rDet').innerHTML = detectHTML(cur.cam);
        q('#rInfo').innerHTML = readout(cur);
        debug.ruler = ruler.length === 2 ? rulerMM() : null;
        q('#rHint').innerHTML = !res.ok ? '<div class="hintbox"><b>Nothing traced.</b> Tap the object, try <b>Smart</b>, or raise <b>Tolerance</b> under Outline settings.</div>'
          : shadowFallback ? '<div class="hintbox"><b>Dark object or strong shadow.</b> Shadow removal was turned down to keep the object whole. If the outline includes the shadow, try <b>Smart</b> or raise <b>Remove shadow</b>.</div>'
          : weak && weak.frac > 0.04 ? '<span class="muted"><b>Dashed</b>: the photo does not show this edge clearly (low contrast or a shadow). Check it, or try <b>Smart</b>.</span>'
          : '<span class="muted">Outline too big? It may include a shadow: try <b>Smart</b>.</span>';
        q('#rUse').disabled = !res.ok;
        { const w = warnings(); q('#rWarn').innerHTML = !w.length ? '' : w.length === 1 ? `<div class="warn">${w[0]}</div>` : `<details class="warn wd"><summary>${w[0]} <u>+${w.length - 1} more</u></summary>${w.slice(1).map((t) => `<p>${t}</p>`).join('')}</details>`; }
        root.querySelectorAll('#rModes [data-m], #rModes2 [data-m]').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
        paintHeight();
      };
      let timer = 0; const rerun = (fast) => { clearTimeout(timer); timer = setTimeout(() => { runSeg(); paint(); }, fast ? 0 : 60); };
      tolR.oninput = () => { tol = +tolR.value; tolN.value = tol; rerun(); }; tolN.onchange = () => { tol = Math.max(4, Math.min(80, +tolN.value || tol)); rerun(true); };
      const setShadow = (v, auto) => { shadow = Math.max(0, Math.min(100, Math.round(v))); computeDist(seg, shadow); if (auto) tol = Math.round(seg.autoTol); rerun(true); };
      shR.oninput = () => { shN.value = shR.value; shadow = +shR.value; computeDist(seg, shadow); rerun(); }; shN.onchange = () => setShadow(+shN.value || 0, false);
      smR.oninput = () => { smoothV = +smR.value; smN.value = smoothV; rerun(); }; smN.onchange = () => { smoothV = Math.max(0, Math.min(100, Math.round(+smN.value || 0))); rerun(true); };
      const setH = () => { const v = +hN.value; objH = v > 0 ? Math.min(200, v) : 0; paint(); };
      hN.oninput = setH; hN.onchange = setH;
      q('#hcShape').querySelectorAll('button').forEach((b) => b.onclick = () => { shape = b.dataset.shape; paint(); });
      fN.onchange = () => { const v = +fN.value; lens.f35 = v >= 10 && v <= 300 ? v : 0; paint(); };
      q('#rAuto').onclick = () => { if (shadow !== SHADOW_DEFAULT) { shadow = SHADOW_DEFAULT; computeDist(seg, shadow); } tol = Math.round(seg.autoTol); edits = []; pick = null; smartPts = []; seg.smart = null; rerun(true); };
      root.querySelectorAll('#rModes [data-m], #rModes2 [data-m]').forEach((b) => b.onclick = () => { mode = b.dataset.m; if (mode !== 'measure') ruler = []; paint(); });
      const act = (x, y) => { window.__gfZoom.lastTap = [x, y];
        if (mode === 'measure') { if (ruler.length >= 2) ruler = []; ruler.push([x, y]); paint(); return; }
        if (mode === 'smart' || mode === 'smartneg') { doSmart(x, y, mode === 'smart' ? 1 : 0); return; }
        if (mode === 'pick') pick = { x, y }; else edits.push({ type: mode, x, y }); runSeg(); paint(); };
      // gestures: taps (small movement, short) select; 1-pointer drag pans when zoomed; 2 pointers pinch + pan; wheel zooms; double tap toggles zoom
      const P = new Map(); let g = null, tapTimer = 0, lastTapAt = 0, lastTapXY = null;
      const cl = (e) => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); const [x, y] = cl(e); P.set(e.pointerId, { x, y, t0: performance.now(), x0: x, y0: y, mouse: e.pointerType === 'mouse', moved: false });
        if (P.size === 2) { const [a, b] = [...P.values()]; g = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: V.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, multi: true }; P.forEach((p) => (p.moved = true)); clearTimeout(tapTimer); } });
      c.addEventListener('pointermove', (e) => { const p = P.get(e.pointerId); if (!p) return; const [x, y] = cl(e), dx = x - p.x, dy = y - p.y; p.x = x; p.y = y;
        if (P.size >= 2 && g) { const [a, b] = [...P.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          V.tx += mx - g.mx; V.ty += my - g.my; g.mx = mx; g.my = my; zoomAt(mx, my, g.z * d / g.d); return; }
        if (!p.moved && Math.hypot(x - p.x0, y - p.y0) > (p.mouse ? 4 : 8)) p.moved = true;
        if (p.moved && V.z > 1) { V.tx += dx; V.ty += dy; draw(); } });
      const up = (e) => { const p = P.get(e.pointerId); if (!p) return; P.delete(e.pointerId); if (P.size < 2) g = null;
        if (e.type === 'pointercancel' || p.moved || performance.now() - p.t0 > 600) return;
        const [x, y] = cl(e), now = performance.now();
        if (!p.mouse && lastTapXY && now - lastTapAt < 320 && Math.hypot(x - lastTapXY[0], y - lastTapXY[1]) < 30) { clearTimeout(tapTimer); lastTapAt = 0; lastTapXY = null; if (V.z > 1.05) { V.z = 1; V.tx = V.ty = 0; draw(); } else zoomAt(x, y, 3); return; }
        const [ix, iy] = toImg(e.clientX, e.clientY);
        if (p.mouse) { act(ix, iy); return; }
        lastTapAt = now; lastTapXY = [x, y]; clearTimeout(tapTimer); tapTimer = setTimeout(() => { lastTapXY = null; act(ix, iy); }, 260); };
      c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
      c.addEventListener('wheel', (e) => { e.preventDefault(); const [x, y] = cl(e); zoomAt(x, y, V.z * Math.exp(-e.deltaY * 0.0018)); }, { passive: false });
      async function doSmart(x, y, label) {
        if (smartBusy) return; const info = q('#rInfo');
        if (!(isFinite(x) && isFinite(y))) return; x = Math.min(rect.w - 1, Math.max(0, x)); y = Math.min(rect.h - 1, Math.max(0, y)); smartBusy = true;
        try {
          if (!smartSess) { const cvs = document.createElement('canvas'); cvs.width = rect.w; cvs.height = rect.h; cvs.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rect.mat.data), rect.w, rect.h), 0, 0);
            const { smartPrepare } = await import('./smart.js'); smartSess = await smartPrepare(cvs, (t) => { info.textContent = t + '...'; }); cvs.width = cvs.height = 0; debug.smartEncMs = smartSess.tEnc; }
          smartPts.push({ x, y, label }); info.textContent = 'Smart select...'; seg.smart = await smartSess.decode(smartPts); debug.smartDecMs = smartSess.tDec; debug.smartIou = smartSess.iou; runSeg(); paint();
        } catch (e0) { console.error(e0); smartPts.pop(); smartSess = null;
          let e = e0; try { const m = await import('./smart.js'); e = m.describeSmartError(e0); } catch (_) {}
          debug.smartErr = String((e0 && e0.message) || e0); debug.smartErrDetails = e.details;
          if (e.memory) { root.querySelectorAll('[data-m="smart"], [data-m="smartneg"]').forEach((b) => { b.disabled = true; b.title = 'Not available on this device'; }); if (mode === 'smart' || mode === 'smartneg') mode = 'pick'; }
          paint(); info.innerHTML = ''; const t = document.createElement('span'); t.textContent = e.message || String(e); const d = document.createElement('small'); d.style.cssText = 'display:block;opacity:.7;word-break:break-word'; d.textContent = 'Details: ' + (e.details || e0); info.append(t, d); }
        smartBusy = false;
      }
      q('#rRetake').onclick = () => stepPick();
      q('#rUse').onclick = () => {
        // local frame: centred on the traced outline, so a later change of height or shape keeps the object in place
        const bb0 = bbox(res.outline), cx = (bb0.x0 + bb0.x1) / 2, cy = (bb0.y0 + bb0.y1) / 2, loc = (P) => P.map(([x, y]) => [+(x - cx).toFixed(3), +(y - cy).toFixed(3)]);
        const outl = cur.out, bb = bbox(outl);
        let photo = null; try { const sc = Math.min(1, 560 / Math.max(rect.w, rect.h)), t = document.createElement('canvas'), f = document.createElement('canvas'); f.width = rect.w; f.height = rect.h;
          f.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rect.mat.data), rect.w, rect.h), 0, 0); t.width = Math.round(rect.w * sc); t.height = Math.round(rect.h * sc);
          t.getContext('2d').drawImage(f, 0, 0, t.width, t.height); photo = t.toDataURL('image/jpeg', 0.72); f.width = f.height = 0; } catch (_) {}
        done({ outline: loc(outl), raw: loc(res.outline), cam: { ...cd, o: [+cx.toFixed(3), +cy.toFixed(3)] }, lens: { ...lens }, height: objH, shape, tilt: cal.tilt, areaMM2: res.areaMM2, size: [bb.w, bb.h], photo });
      };
      paint();
    }
    // test hook: feed a File directly
    root.__process = process;
    stepPick();
  });
}
window.__gfDebug = debug;
