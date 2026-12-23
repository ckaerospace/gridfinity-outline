# AI-generated tracing photos

Object cutouts were generated on a flat green background, then placed on the rendered calibration sheet with `tools/make_ai_photos.py`. Ground truth is the outer silhouette in sheet millimetres, holes filled.

| file | difficulty | what it stresses |
|---|---|---|
| easy_blue_latch.jpg | easy | dark plastic, soft shadow, small tilt |
| easy_dark_rubber.jpg | easy | dark rubber, soft shadow |
| medium_grey_cover.jpg | medium | pale grey cover, moderate tilt |
| medium_scissors.jpg | medium | thin blades and finger loops |
| medium_hexkey.jpg | medium | thin L hex key |
| hard_pale_clip.jpg | hard | white plastic and a hard shadow |
| hard_frosted_clip.jpg | hard | frosted plastic, low contrast |
| hard_glossy_wrench.jpg | hard | chrome reflections and a hard shadow |
| severe_pale_dark.jpg | severe | white clip, underexposed |
| severe_frosted_blur.jpg | severe | frosted clip, blur and steep tilt |
| severe_grey_lowlight.jpg | severe | pale cover, very dark photo |
| severe_wrench_gloss_tilt.jpg | severe | chrome wrench, hard shadow, steep tilt |

Run through the app:

```
DIR=tests/ai_photos OUT=/tmp/ai_photos_results.json node tests/run_synth.mjs
.venv/bin/python tests/metrics.py /tmp/ai_photos_results.json
```
