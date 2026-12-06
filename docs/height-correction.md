# Height correction

Tall objects trace larger than they are. The sheet's four corner marks give a homography that is exact for the paper plane, so the
straightened photo shows every point of the paper where it really is, but a point above the paper is shown where the camera ray through
it meets the paper. The outline of a tall object is its silhouette as seen by the camera, projected onto the paper: too big, and shifted
away from the point below the camera. Code: `dist/js/camera.js` (pure functions, unit-tested in `tests/unit/camera.test.mjs`).

## Geometry

Camera centre C at height D above the paper; N is the point of the paper straight below C (the nadir). A point P at height z whose
horizontal position is p lies on the ray from C, which meets the paper at

    p' = N + (p - N) * D / (D - z)

(similar triangles: the ray drops D over the horizontal distance |p' - N| and D - z over |p - N|). So a point at horizontal distance r
from N appears at r' = r D / (D - z), radially outward from N. This is a central projection from C onto the paper plane, which is
exactly what the straightened photo is, so it holds for any tilt, roll or focal length: only C matters. Inverse, for a traced point that
sits at height z:

    p = N + (p' - N) * (D - z) / D

Check (unit test `footPoint`): D = 400 mm, h = 30 mm, an edge 100 mm from N traces at 108.1 mm, 8.1 mm too far out. The error grows with
the distance from N and the height and shrinks with D. On a tilted photo N is far outside the sheet, so most of the error is a shift
(harmless for the pocket) plus a stretch along the tilt direction (not harmless).

## Where the camera was

The homography H maps sheet millimetres to image pixels. With intrinsics K (focal length f in pixels, square pixels, principal point at
the image centre), K^-1 H = s [r1 r2 t]: the first two columns of the camera rotation and the translation, up to scale. `poseFromH`
normalises them (polar decomposition gives the nearest true rotation), C = -R^T t, D is C's height above the paper and N its foot.
Everything except f is in the photo already, so the open question is the focal length. Sources, in order of preference:

| source | when | uncertainty of D (1 sigma) |
| --- | --- | --- |
| manual | 35 mm equivalent typed in under Lens (advanced) | 3 % |
| EXIF | `FocalLengthIn35mmFilm`; f_px = f35 x image diagonal / 43.27 mm, using the full frame's diagonal (orientation and downscaling drop out); if the photo is not a camera aspect ratio (cropped) the value no longer fits the frame and counts as weak | 3 % (cropped 20 %) |
| sheet | single-view calibration: the images of two orthogonal, equally long directions of the paper constrain w = 1/f^2 linearly; a Monte Carlo over the corner noise gives its spread; used when 8 % or better, which needs about 5 degrees of tilt | estimate + 1 % |
| height tag | see below; only when the lens is otherwise unknown and the height is entered | from the tag fit, typically 3 to 6 % |
| assumed | phone main camera 26 mm x the zoom the user picks (1x, 2x, 3x, 5x) | 15 % |

EXIF is checked against a confident sheet estimate: if they disagree by more than 15 percent (stale EXIF, digital zoom written or not)
the sheet wins. When EXIF has a digital zoom ratio, whichever of f35 and f35 x zoom fits the sheet is used. Browsers and messengers often
strip EXIF; the app then falls back to the sheet, and on a straight-down photo (no perspective to measure) to the assumption, and asks
which zoom was used.

## Correcting the outline

The user enters the object's height h and picks a shape. Both are stored per object (and in saved projects), so the outline can be
recomputed later from the traced silhouette, the stored camera data and the new height or shape.

**Straight** (vertical sides: box, block, standing cylinder). The silhouette is the union of the object's horizontal sections, each seen at
its own height. Every point of the footprint exists at every height from 0 to h, so the footprint lies inside the silhouette corrected for
each of those heights, and the intersection of those corrections is the tightest outline that still contains it. For a convex prism two
planes (0 and h) give the exact footprint; for concave shapes (inside of an L, a wrench's jaw) planes in between, about 1 mm of shift
apart (at most 12), trim the parts the side walls hid. Intersections use Clipper2 through manifold's CrossSection (`polyIntersect`);
without it, a convex-hull clip keeps a little more (safe side).

**Rounded** (lying cylinder, handle, anything with sloped or curved sides; the default). The widest section is lower than the top, about
h/2 for a lying cylinder. One plane at h/2: the silhouette corrected for that plane contains the widest section, so the result is never
smaller than the object. Using h here would cut into a lying cylinder (unit test `cylinder`: over 1 mm); what Rounded leaves on a lying
cylinder is R (1/cos theta - 1) per side across its axis, where theta is the viewing angle off vertical.

**Which way to err.** Too strong a correction makes the pocket too small and the object will not go in; too weak leaves it a little
loose, which the pocket margin (default 2 mm) absorbs anyway. So:

- the default shape is Rounded, which is safe for any shape and still removes most of the error on prisms;
- the camera is put at the upper end of its height uncertainty, D x (1 + sigma): too high a camera corrects too little;
- objects taller than half the camera height are not corrected (the model is too sensitive there), and the app warns below 4 x the height;
- an outline that touches the edge of the measured area is cut off, and its corrected footprint would come out too small: the warning says
  so;
- entering more than the real height over-corrects: measure it, and when unsure enter less.

The review screen shows the footprint, how much smaller it is than the trace, the camera height, tilt and lens source, the point below
the camera (crosshair; the correction pulls toward it), and draws the traced silhouette under the corrected outline.

## Height check tag (second, independent measurement)

Idea from Pocketry (raised measurement aid), reimplemented. Page 2 of the sheet has 16 mm tags (own marker code) on 22 mm paper squares.
Laid flat on top of the object, a tag at height z appears magnified about N by

    k = D / (D - z)

whatever the lens. A similarity fit from the tag's true corners to where the straightened photo shows them gives k (`tagScale`), and:

- **height known, lens unknown:** D = k z / (k - 1). The focal length is adjusted until the homography's camera sits at that height, which
  also fixes N. This is what makes a stripped-EXIF, straight-down photo usable.
- **lens known:** the tag measures the height of the object's top, z = D (1 - 1/k), and the app compares it with the entered height
  (agreement within 2.5 combined sigma) and offers "Use x mm" if they disagree, or if no height was entered yet.

Precision: a 16 mm tag is about 80 px wide in a typical photo, so its scale is good to about 0.2 percent, which is about 4 percent of D at
z = 15 mm and 2 percent at 35 mm. A tag that is not lying flat is foreshortened along one axis; the fit detects that from about 9 degrees
and ignores the tag. Below that, tipping lowers k: D comes out high and the correction weaker (the safe side), about 5 percent of D at
10 degrees. A tag lying on the sheet instead of the object (k = 1) is reported.

The marker corners matter here: a thresholded contour runs about 1 px inside a blurred edge, harmless for the sheet whose markers are
190 mm apart but 2 percent of a 16 mm tag. All marker corners are now refined to sub-pixel accuracy (each side's edge placed where the
intensity is halfway between the black ring and the white margin, lines fitted through about 30 such points per side, intersected);
the synthetic tag corners land within 0.05 px radially and the sheet fit's residual dropped from about 0.7 px to 0.03 px.

## Lens distortion

Not modelled, because it doesn't show. On the four real phone photos in `tests/real` the homography through the 16 mark corners leaves
0.7 to 1.0 px rms (renders: 0.03 px). That residual is everything a plane-to-plane mapping can't explain (lens distortion, the print,
paper that doesn't lie quite flat) and comes to roughly 0.1 to 0.2 mm on the sheet, below what the traced outline resolves. Phone camera
pipelines correct the main camera's distortion before the photo is saved; the ultra-wide lens is the one with strong distortion, and the
photo guidance asks for the opposite (higher up, 2x zoom). Distortion would reach the height correction only through D, where 1 percent
of D changes an 8 mm correction by 0.08 mm.

## Accuracy

Unit tests (`npm test`) project boxes, a lying cylinder and an L-shaped prism through a pinhole camera: exact geometry gives the exact
footprint (1e-6 mm); with 0.5 px corner noise and the focal length estimated from the sheet on tilted views, within 0.5 mm.

Rendered photos through the real app (`tools/synth.py tall`, `tests/run_tall.mjs`, `tests/tall_metrics.py`): a 50 x 30 box, an L-shape
and a 40 mm cylinder (standing, vertical sides), 15 / 25 / 35 mm tall, straight down and tilted 15 and 30 degrees, at two zooms, with
EXIF, without EXIF, and without EXIF but with a height tag on top. Each case has a flat twin (same pose, light and shadow, zero height):
the corrected footprint minus the twin's trace is the correction's own error, free of the tracing's bias.

Straight minus the flat twin, in mm per side (positive: larger than the object's own trace, the safe side), 69 cases (6 more had the
object reaching the edge of the measured area, which cuts the trace off; the app warns and they are left out):

| lens | cases | height adds to the trace (mean, max) | Straight minus twin (mean, median of abs, worst) | every side within 0.5 mm | camera height error |
| --- | --- | --- | --- | --- | --- |
| EXIF | 39 | +6.2, 25.6 | +0.10, 0.12, +1.25 | 32 / 39 | 0.9 % |
| no EXIF, height tag on top | 12 | +4.1, 10.9 | +0.12, 0.11, +0.91 | 11 / 12 | 0.5 % |
| no EXIF, straight down, 26 mm assumed, true 29 mm | 9 | +4.2, 11.1 | 0.00, 0.08, -0.66 | 8 / 9 | 12 % low |
| same, true 38 mm (1.5x zoom) | 9 | +3.5, 6.4 | -1.04, 1.06, -1.71 | 0 / 9 | 32 % low |

- With the lens known, the corrected footprint matches the flat twin to about a tenth of a millimetre; the largest misses are
  under-corrections (35 mm box at 30 degrees: +1.25). Without the safety margin on D the same cases average -0.07 mm and all stay within
  1 mm, so the margin costs about 0.2 mm of pocket and buys the safe side.
- Compared with the true size instead of the twin, add the tracer's own bias: the flat twins trace +0.13 mm on average (worst 1.43).
- Lens unknown: the 26 mm assumption is right for a main camera at 1x and over-corrects a zoomed photo by about 1 mm with Straight, which
  is why the app asks for the zoom when it has to assume, and why Rounded is the default: Rounded was never smaller than the twin in any
  case (smallest margin +0.36 mm).
- The real photos in `tests/real` have no EXIF and objects of unmeasured height, so they check that nothing changes without a height
  (it doesn't), not the correction itself.

## Limits

- The outline is the camera's silhouette: undercuts, overhangs and transparent parts are not seen.
- One height per object. A tool that is tall at one end and flat at the other is corrected for the height entered everywhere: enter the
  tallest part's height with Rounded (safe) or split the object.
- The camera model is a pinhole with the principal point at the image centre. Photos cropped off-centre are flagged by their aspect ratio
  only when the crop changes it.
