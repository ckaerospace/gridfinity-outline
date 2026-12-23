# v11: more reliable object tracing (sw cache v11)
- Outline tracing fills holes in the classical mask, then snaps it to the photo's luma edges with a guided filter (radius 4 px, about 1 mm). Measured through the app on 39 synthetic cases (15 standard + 24 hard pale / shadow / glossy): mean IoU 0.9743 -> 0.9834, min IoU 0.9111 -> 0.9460, mean boundary deviation 0.202 -> 0.133 mm, mean size error 0.457 -> 0.323 mm, 0 failures. Standard set alone: IoU 0.9685 -> 0.9792, size error 0.539 -> 0.376 mm. Hard set: IoU 0.9798 -> 0.9860, size error 0.373 -> 0.289 mm.
- Same photos, candidate check before implementation (native OpenCV, then the app's contour smoothing): guided filter was the only method that both raised accuracy and stayed cheap (~23 ms). GrabCut mean IoU 0.9753 at ~520 ms. Guided filter on the distance map was worse (IoU 0.9706). MobileSAM mean IoU 0.9525 with 4 of 39 below 0.9, plus the existing iPhone memory risk. Active contours collapsed on 28 of 39 cases.
- Low-light recovery: if the distance field is compressed (99th percentile below 28) and the auto mask is less than 55 percent of the area at tolerance 10, auto tolerance drops to at most 12. On the darkened far white-part photo the old trace was a 16.0 x 48.7 mm fragment (299 mm²); the recovered outline is 78.6 x 41.0 mm (2288 mm²), close to the bright photo's 79.9 x 39.7 mm. The left edge of that dark photo is still uneven. The gate did not fire on any other measured photo.
- Real photos, min-area rectangle: floss box 53.1 x 44.7 -> 52.8 x 44.9 mm (true 52.5 x 43); far white part 80.3 x 40.0 -> 79.9 x 39.7 mm, with a smoother left edge; close white part 85.3 x 41.3 -> 85.0 x 41.6 mm.
- Select / Add / Remove area and Smart select are unchanged. Smart masks skip the guided filter. Height correction still runs on the traced outline.
- Test: `node tests/trace_test.mjs`. Not yet measured on a real iPhone; the extra work is box filters on the 760 x 900 sheet, no extra model download. Headless Chromium segment time stayed under 80 ms.
- AI-generated tracing photos at four difficulties: `tests/ai_photos` (12 sheet photos from generated tool cutouts, ground truth silhouettes). Through the app, 9 of 12 had IoU at least 0.91. The thin hex key was 0.894. Scissors IoU was 0.701 because one finger hole stayed open while the ground truth fills holes; the outline still followed the tool. The underexposed white clip leaked into the dark sheet (IoU 0.188).

# v10: height correction, height check tag, redesign (sw cache v10)
- Height correction per object (off until a height is entered; height and shape saved with the project, editable later in the object panel): camera height and foot point from the homography and a focal length taken from, in order, the Lens field, EXIF FocalLengthIn35mmFilm, the sheet's perspective (tilted photos) or an assumed 26 mm x the zoom picked. Rounded (default, half height) or Straight (intersection over all heights, exact for prisms). The camera is taken one standard deviation high so uncertainty means less correction. Replaces the old Object height slider (focal length guessed, about 30 percent). Pure functions in `dist/js/camera.js`, unit tests `npm test`, math in `docs/height-correction.md`.
- Height check tag (page 2 of the sheet): a 16 mm tag on top of the object gives its magnification, lens-independent: camera height when the lens is unknown, the top's height as a cross-check when it is known.
- Rendered tests through the app, each tall case with a flat twin: with the lens known the corrected footprint is within 0.5 mm of the flat trace on every side in 43 of 51 cases (median 0.11 mm, worst 1.25 mm, too large rather than too small); Rounded never smaller in 69 of 69. Test: `tools/synth.py tall`, `tests/run_tall.mjs`, `tests/tall_metrics.py`, `tests/height_ui.mjs`.
- Marker corners refined to sub-pixel accuracy: homography residual on real photos 0.84 to 1.24 px before, 0.66 to 1.04 px after; synthetic set mean IoU 0.963 to 0.965, mean size error 0.30 to 0.28 mm.
- Fit test STL (Export): a 1.2 mm frame of every pocket as laid out, to check the fit before printing the bin.
- Pocket depth defaults to two thirds of the object's height when one is entered.
- Uncertain outline segments (low contrast or soft edge across the outline) are drawn dashed.
- Redesign: monochrome with one accent, Inter Variable (SIL OFL, self-hosted), hairlines, numbered steps, detection strip (marks, camera height, tilt, lens source), photo guidance, settings behind disclosures, larger touch targets, dark and light. Same flow and features. Screenshots: `tests/shots.mjs`.

# v9: stacking lip, magnets, measure, projects, UX overhaul (sw cache v9)
- Optional standard stacking lip (pockets keep 2.6 mm to the outside, Auto arrange respects it) and optional 6 x 2 mm magnet holes (6.5 x 2.4 mm, 4 per cell). Pocket floor stays >= 0.8 mm above feet and magnets. Test: tests/lip_magnet_test.mjs (all combos watertight, checked with trimesh).
- Measure: tap two points on the straightened photo to get a distance in mm.
- Projects saved locally in IndexedDB (outlines, photo thumbnails, depths, notches, settings), project list with open/new/rename/duplicate/delete.
- UX: step bar Photo > Outline > Bin > Export, one primary bottom button per screen, advanced controls under More, live size + rough print time/filament on the preview, plain-language hints (sheet corners not found, shadows, nothing traced), undo/redo, long-press to rename/delete/change depth, skippable 3-screen intro. Test: tests/ux_flow.mjs (dark + light), screenshots/v9, screenshots/v9-light.
- Existing UI tests updated for the new layout (intro skipped, More panels opened).

# Auto arrange + Save material (sw cache v8)
- Auto arrange: true-polygon nesting of pockets (outline + margin + notch discs) into the smallest bin, raster + distance-transform walls, rotations, restarts, exact verification, undo, lock per object, wall slider (default 3 mm). See README. Tests: tests/arrange_test.mjs (synthetic 5 to 12 shapes + real outlines, manifold-verified), tests/arrange_ui.mjs.
- Save material (optional): sealed hexagonal voids, saving percent, 3D cutaway. Tests: tests/save_material_test.py, tests/save_ui.mjs.

## Fix: pocket floor cut through the feet (depth 10 'black cross')
- Root cause: floor 2 mm gave bin height 14 mm / floor z = 4 mm, below the foot height (4.75 mm), so the pocket cut opened slots along the 42 mm cell boundaries (the foot grooves). Real geometry bug, also at depth 30 (floor z = 5). Floor is now at least 5.55 mm above the base. Regression: tests/depth_notch_test.py. sw cache v7.

# Smart select "RangeError: Out of memory" on iPhone (sw cache v6, smart cache v2)
CK's iPhone showed: "no available backend found. ERR: [wasm] RangeError: Out of memory". Most likely cause (not reproducible on desktop WebKit/Chromium): the onnxruntime-web wasm build creates a *shared* WebAssembly.Memory with maximum 65536 pages (4 GB); iOS Safari fails to reserve that. vendor/ort/ort-wasm-simd-threaded.mjs is patched to maximum 8192 pages (512 MB; peak actually used is about 350 MB). Also: models are fetched and created one after the other and their buffers dropped, graph optimisation off, memory arena and pattern off, the encoder session is released after the image is analysed (the embedding is copied out), tap coordinates are clamped to the image, and any failure shows a clear message with a "Details:" line, disables the Smart buttons on memory errors and leaves the classic method untouched. Tests: `PWB=webkit node tests/smart_selftest.mjs` (3 real photos, taps at 1x/4x/8x zoom and at corners, simulated OOM), `tests/mem_probe.mjs` (peak wasm heap). A real iPhone could not be tested.

# Review-screen zoom (sw cache v5)
Pinch / two-finger pan / double-tap / wheel / +,-,Fit up to 8x on the select screen. The canvas backing store is CSS size x devicePixelRatio and is redrawn from the full straightened image; the outline is drawn as vector lines so it stays crisp. Taps are accepted on release (short, little movement) and mapped through the inverse view transform; a drag pans instead of selecting. Touch taps wait 260 ms to tell them apart from a double-tap. Test: `node tests/zoom_test.mjs`.

# What the test loop found and fixed
1. STL not watertight: hull-built feet produced sliver triangles that collapsed under float32 rounding. Fixed: lofted rings for the foot, vertex coordinates snapped to float32-exact values, welded export. Now watertight, winding consistent, zero degenerate faces.
2. Notch sphere tangent to the pocket floor created degenerate geometry: sphere now sits 0.2 mm lower.
3. Sheet detection failed on 5 of 15 synthetic photos: markers merged with the grid top line (2 mm gap) and test framing cropped markers. Grid now starts 6 mm below the markers (object area y 36..261); synthetic framing fixed. Now 15/15 find 4 markers.
4. Outlines 1 to 3 mm oversize because the cast shadow was included (mean IoU 0.93). Default tolerance now picks the strongest-gradient iso-level: mean IoU 0.98.
5. Removed a 0.5 px outward contour offset that over-compensated (dims then within 0.3 mm).
6. UI: `[hidden]` was overridden by flex display (invisible dialog intercepting taps); margin or rotation changes now auto-nudge overlaps; per-object controls compacted.

# Round 2: shadows and white objects (CK's phone test)
Real photos: a cream part with a hard shadow (old code traced only the shadow strip: 7.7 x 83.8 mm), a blue floss box with hard shadow (old outline included the shadow, 68.6 x 59.4 mm).
Fix: log-RGB paper model, lightness vs chroma split with shadow-explained chroma removed, 'Remove shadow' slider, stable-threshold default tolerance, new tinted sheet (v2). Now part 43.7 x 85.4 mm hugging the part, floss 62.9 x 59.0 mm without shadow.
Synthetic hard set (24 cases: white / light-grey / cream / steel / dark / blue, hard and soft shadows 0.15-0.6, glossy highlights, tilt 0-40 deg), mean IoU / mean size error:
- old code, old white sheet: 0.316 / 20.7 mm (19 of 24 below 0.9)
- new code, old white sheet: 0.672 / 11.3 mm (pale objects 0.108 -> 0.583; others unchanged 0.940)
- old code, new tinted sheet: 0.511 / 14.1 mm
- new code, new tinted sheet: 0.979 / 0.40 mm (0 of 24 below 0.9; pale objects 0.981)
Regression sets: standard 15 synthetic cases on the tinted sheet 0.969 (old code on same photos 0.839); 12 standard cases on the white sheet 0.970 vs 0.976 old (old code lost 1 of 12, new finds all). Manual mode unchanged (0.947). UI flow, STL checks unaffected. 12 MP photo: prep about 0.4 s, total under 1 s in headless Chromium.

# Round 3: size check on a real floss box (CK: 52.5 x 43 mm)
- Root cause of "62.9 x 59.0 mm": that was the **axis-aligned bounding box** of a box lying rotated about 30 degrees, not its size. The minimum-area rectangle of the same outline is 53.3 x 44.9 mm, i.e. +0.8 / +1.9 mm (1.5 / 4.4 percent) over the true 52.5 x 43. The review screen now shows the minimum rectangle (long x short) first.
- Calibration is fine: in the straightened photo the A4 paper measures 209.0-209.5 x 297.8 mm (nominal 210 x 297), 50 mm grid lines are 49.8 mm apart. No halo: the outline hugs the box edge in an overlay; the pipeline adds no dilation/margin.
- Remaining excess is consistent with parallax of the box height (camera about 240 mm above the sheet by the homography with a guessed focal length; 36 mm sideways from the box). Camera pose estimate and **Object height** correction added (off by default = 0): footprint = silhouette shrunk by (z-h)/z about the point under the camera, clipped by the silhouette hull. Synthetic tall boxes (tools/synth.py tall, tests/run_tall.mjs): mean size error 25 mm tall +8.2 -> +0.1 mm, 35 mm tall +11.4 -> -0.4 mm (focal length guess 8 percent off); 30 degree tilt cases still a few mm off.
- Dimensions shown in the review screen, the plan view and the object panel (object and pocket, minimum rectangle).
- Contour smoothing slider (0-100, default 40; Gaussian along the outline, corners pinned): synthetic mean IoU 0.9641 -> 0.9629 (standard set) and 0.979 -> 0.979 (hard set), real photos' total turning roughly halved.
- Exposure normalisation (1-99 percentile stretch) before marker detection; capture tips added.

# Round 4: Smart select (MobileSAM), real photos, one tap each (tests/run_smart.mjs)
| photo | classic min-rect | smart min-rect | IoU classic vs smart |
|---|---|---|---|
| floss box (true 52.5 x 43) | 53.1 x 44.8 | 52.7 x 43.2 | 0.962 |
| white part, close | 85.1 x 41.6 | 83.5 x 42.4 (a thin shadow strip on the left is included) | 0.911 |
| white part, far, shaded | 80.5 x 39.7 | 83.3 x 39.8 | 0.921 |
Smart outlines are visibly smoother and, on the far white part, hug the part where the classic trace has bumps. First tap on a recessed panel of the close white part with the single-mask decoder picked only the panel (26.8 x 7.2 mm); the multi-mask rule above fixes this on these photos, other objects are untested.
Also: exposure normalisation before marker detection (a darkened low-contrast floss photo now calibrates and measures 52.9 x 44.5; a darkened far white part still fails to segment: limit).
