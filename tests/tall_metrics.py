"""Metrics for tests/run_tall.mjs: footprint size error of the traced outline and of the height-corrected outline (Straight and Rounded),
and the camera estimate against the render's ground truth. Each tall case has a flat twin (same pose, light and shadow; zero height):
corrected minus twin is the height correction's own error, free of the trace's bias. Usage: python tests/tall_metrics.py [tests/tall_results.json]"""
import json, sys, numpy as np, cv2
res = json.load(open(sys.argv[1] if len(sys.argv) > 1 else 'tests/tall_results.json'))
def dims(p): return np.array(sorted(cv2.minAreaRect(np.array(p, np.float32))[1], reverse=True))
twin = {r['twinOf']: r for r in res if r.get('twinOf')}
rows = []
for r in res:
    if r.get('twinOf'): continue
    t = twin.get(r['file'])
    if r.get('fail') or not r['raw']['o'] or not t or t.get('fail') or not t['raw']['o']: print('FAIL', r['file'], r.get('fail', '')); continue
    g = dims(r['polygon']); flat = dims(t['raw']['o'])
    x = dict(f=r['file'], kind=r['kind'], h=r['height'], tilt=r['tilt'], fs=r['fscale'], mode='tag' if r['tag'] else 'exif' if r['exif'] else 'none',
             raw=dims(r['raw']['o']) - g, flat=flat - g, clip='edge of the measured area' in r['box']['warn'])
    for s in ('box', 'round'): x[s] = dims(r[s]['o']) - g; x[s + '_twin'] = dims(r[s]['o']) - flat
    cam = r['box']['cam']
    x.update(D=cam['D'], Dt=r['camD'], dN=float(np.hypot(cam['N'][0] - r['camN'][0], cam['N'][1] - r['camN'][1])), src=cam['src'], f35=cam['f35'], f35t=r['f35'], sd=cam['sd'], tag=cam.get('tag'))
    rows.append(x)
f = lambda v: '%+5.2f %+5.2f' % tuple(v)
print('%-40s %3s %4s | flat trace  | raw trace     | Straight    | vs flat twin | Rounded     | D est/true  N err | lens' % ('case', 'h', 'lens'))
for x in rows:
    tg = x['tag']; tags = ('tag k=%.3f top=%.1f' % (tg['k'], tg.get('top', 0))) if tg and tg.get('state') == 'ok' else ''
    print('%-40s %3d %4s | %s | %13s | %s | %s  | %s | %4.0f/%4.0f %5.1f | %s %.0f/%.1f %s%s' % (x['f'][:40], x['h'], x['mode'], f(x['flat']), f(x['raw']), f(x['box']), f(x['box_twin']), f(x['round']),
          x['D'], x['Dt'], x['dN'], x['src'], x['f35'], x['f35t'], tags, '  CLIPPED (warned)' if x['clip'] else ''))
ok = [x for x in rows if not x['clip']]
print('\n%d tall cases, %d clipped by the edge of the measured area (the app warns; excluded below).' % (len(rows), len(rows) - len(ok)))
print('Errors in mm, mean over both sides (max |error|). "vs twin" = corrected footprint minus the trace of the same object lying flat in the same photo setup.')
for mode, label in (('exif', 'lens from EXIF'), ('tag', 'no EXIF, height tag'), ('none', 'no EXIF, straight down (lens assumed)')):
    for h in (15, 25, 35):
        s = [x for x in ok if x['mode'] == mode and x['h'] == h]
        if not s: continue
        m = lambda k: (np.mean([x[k].mean() for x in s]), np.max([np.abs(x[k]).max() for x in s]))
        print('%-38s h=%2d n=%2d  raw %+5.2f (%5.2f)  Straight %+5.2f (%4.2f)  vs twin %+5.2f (%4.2f)  Rounded vs twin min %+5.2f  D err %4.1f%%' % (label, h, len(s), *m('raw'), *m('box'), *m('box_twin'),
              np.min([x['round_twin'].min() for x in s]), 100 * np.mean([abs(x['D'] / x['Dt'] - 1) for x in s])))
known = [x for x in ok if x['mode'] != 'none']
print()
print('Lens known (EXIF or tag): Straight vs flat twin within 0.5 mm on every side: %d/%d; mean %+.2f mm, max |error| %.2f mm' % (sum(np.abs(x['box_twin']).max() <= 0.5 for x in known), len(known),
      np.mean([x['box_twin'].mean() for x in known]), np.max([np.abs(x['box_twin']).max() for x in known])))
print('Lens known: Straight vs truth: mean %+.2f mm, max |error| %.2f mm (the flat twins themselves: mean %+.2f, max %.2f)' % (np.mean([x['box'].mean() for x in known]), np.max([np.abs(x['box']).max() for x in known]),
      np.mean([x['flat'].mean() for x in known]), np.max([np.abs(x['flat']).max() for x in known])))
nn = [x for x in ok if x['mode'] == 'none']
if nn: print('Lens unknown: Straight vs flat twin: mean %+.2f mm, min %+.2f mm, max %+.2f mm' % (np.mean([x['box_twin'].mean() for x in nn]), np.min([x['box_twin'].min() for x in nn]), np.max([x['box_twin'].max() for x in nn])))
for fs in sorted({x['fs'] for x in nn}):
    s = [x for x in nn if x['fs'] == fs]
    print('  true lens %.0f mm (26 mm assumed): Straight vs twin mean %+.2f, min %+.2f; Rounded vs twin min %+.2f (n=%d)' % (s[0]['f35t'], np.mean([x['box_twin'].mean() for x in s]), np.min([x['box_twin'].min() for x in s]), np.min([x['round_twin'].min() for x in s]), len(s)))
print('Rounded never smaller than the flat twin by more than 0.3 mm: %d/%d' % (sum(x['round_twin'].min() >= -0.3 for x in ok), len(ok)))
print('Raw trace vs flat twin (what height adds): mean %+.2f mm, max %.2f mm' % (np.mean([(x['raw'] - x['flat']).mean() for x in ok]), np.max([np.abs(x['raw'] - x['flat']).max() for x in ok])))
