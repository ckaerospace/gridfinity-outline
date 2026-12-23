"""Place AI-generated object cutouts on the calibration sheet and photograph them at several difficulties.

The cutouts are generated on a flat green background. Their outer silhouette is the ground truth, in sheet millimetres,
with holes filled the same way the app fills a traced contour. usage:
  .venv/bin/python tools/make_ai_photos.py
"""
import json, math, os, sys
import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from make_sheet import render_sheet, ROI, W as SW, H as SH

PPM = 6
SRC = os.path.join(os.path.dirname(__file__), '..', 'tests', 'ai_photos', 'src')
OUT = os.path.join(os.path.dirname(__file__), '..', 'tests', 'ai_photos')

# difficulty: easy / medium / hard / severe
CASES = [
    dict(name='easy_blue_latch', src='obj_easy_blue_latch.jpg', long_mm=62, tilt=6, shadow=dict(dir=40, dist=2.2, blur=1.6, strength=0.22), difficulty='easy', note='dark plastic, soft shadow, small tilt'),
    dict(name='easy_dark_rubber', src='obj_dark_rubber.jpg', long_mm=48, tilt=4, shadow=dict(dir=200, dist=1.8, blur=1.8, strength=0.20), difficulty='easy', note='dark rubber ring, soft shadow'),
    dict(name='medium_grey_cover', src='obj_lightgrey_cover.jpg', long_mm=70, tilt=18, shadow=dict(dir=70, dist=3.0, blur=1.4, strength=0.32), difficulty='medium', note='pale grey cover, moderate tilt'),
    dict(name='medium_scissors', src='obj_scissors.jpg', long_mm=78, tilt=14, shadow=dict(dir=120, dist=3.4, blur=0.7, strength=0.40), difficulty='medium', note='thin blades and finger loops, harder shadow'),
    dict(name='medium_hexkey', src='obj_thin_hexkey.jpg', long_mm=72, tilt=10, shadow=dict(dir=30, dist=2.4, blur=1.2, strength=0.30), difficulty='medium', note='thin L hex key'),
    dict(name='hard_pale_clip', src='obj_pale_plastic.jpg', long_mm=68, tilt=24, shadow=dict(dir=50, dist=4.5, blur=0.45, strength=0.52), difficulty='hard', note='white plastic, hard shadow, steeper tilt'),
    dict(name='hard_frosted_clip', src='obj_frosted_clip.jpg', long_mm=58, tilt=16, shadow=dict(dir=160, dist=3.2, blur=1.0, strength=0.36), difficulty='hard', note='frosted translucent plastic, low contrast'),
    dict(name='hard_glossy_wrench', src='obj_glossy_wrench.jpg', long_mm=84, tilt=20, shadow=dict(dir=80, dist=4.0, blur=0.5, strength=0.48), difficulty='hard', note='chrome reflections and a hard shadow'),
    dict(name='severe_pale_dark', src='obj_pale_plastic.jpg', long_mm=68, tilt=12, shadow=dict(dir=50, dist=3.5, blur=0.6, strength=0.45), difficulty='severe', note='same white clip, underexposed', exposure=0.22, blur=0.6),
    dict(name='severe_frosted_blur', src='obj_frosted_clip.jpg', long_mm=58, tilt=28, shadow=dict(dir=10, dist=3.8, blur=1.1, strength=0.34), difficulty='severe', note='frosted clip, blur and steep tilt', blur=2.2),
    dict(name='severe_grey_lowlight', src='obj_lightgrey_cover.jpg', long_mm=70, tilt=8, shadow=dict(dir=90, dist=2.6, blur=1.5, strength=0.28), difficulty='severe', note='pale cover, very dark photo', exposure=0.18),
    dict(name='severe_wrench_gloss_tilt', src='obj_glossy_wrench.jpg', long_mm=84, tilt=34, shadow=dict(dir=140, dist=5.0, blur=0.4, strength=0.55), difficulty='severe', note='chrome wrench, hard shadow, steep tilt'),
]


def cutout(path):
    im = cv2.imread(path)
    if im is None:
        raise FileNotFoundError(path)
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    h, s, v = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    green = (h > 35) & (h < 90) & (s > 70) & (v > 70)
    fg = (~green).astype(np.uint8) * 255
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n <= 1:
        raise RuntimeError('no object in ' + path)
    i = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    fg = np.where(lab == i, 255, 0).astype(np.uint8)
    # keep interior holes (green showing through) but drop specks
    return im, fg


def place(sheet, obj, mask, long_mm, rng):
    ys, xs = np.where(mask > 0)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    crop = obj[y0:y1 + 1, x0:x1 + 1]
    cm = mask[y0:y1 + 1, x0:x1 + 1]
    ch, cw = cm.shape
    scale = (long_mm * PPM) / max(ch, cw)
    nw, nh = max(2, int(round(cw * scale))), max(2, int(round(ch * scale)))
    crop = cv2.resize(crop, (nw, nh), interpolation=cv2.INTER_AREA)
    cm = cv2.resize(cm, (nw, nh), interpolation=cv2.INTER_AREA)
    ang = float(rng.uniform(0, 180))
    M = cv2.getRotationMatrix2D((nw / 2, nh / 2), ang, 1.0)
    cos, sin = abs(M[0, 0]), abs(M[0, 1])
    rw, rh = int(nh * sin + nw * cos) + 2, int(nh * cos + nw * sin) + 2
    M[0, 2] += rw / 2 - nw / 2
    M[1, 2] += rh / 2 - nh / 2
    crop = cv2.warpAffine(crop, M, (rw, rh), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0))
    cm = cv2.warpAffine(cm, M, (rw, rh), flags=cv2.INTER_LINEAR, borderValue=0)
    # fit inside the object area with a margin
    margin = 8 * PPM
    max_x = int(ROI[2] * PPM - margin - rw)
    max_y = int(ROI[3] * PPM - margin - rh)
    min_x = int(ROI[0] * PPM + margin)
    min_y = int(ROI[1] * PPM + margin)
    if max_x <= min_x or max_y <= min_y:
        raise RuntimeError('object too large for the sheet')
    px = int(rng.integers(min_x, max_x))
    py = int(rng.integers(min_y, max_y))
    alpha = (cm.astype(np.float32) / 255.0)[..., None]
    roi = sheet[py:py + rh, px:px + rw]
    sheet[py:py + rh, px:px + rw] = roi * (1 - alpha) + crop.astype(np.float32) * alpha
    hard = (cm > 127).astype(np.uint8) * 255
    full = np.zeros(sheet.shape[:2], np.uint8)
    full[py:py + rh, px:px + rw] = hard
    cnts, _ = cv2.findContours(full, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cnts, key=cv2.contourArea)
    poly = (c[:, 0, :].astype(np.float32) / PPM).tolist()
    return full, poly


def add_shadow(sheet, mask, shadow):
    dx = shadow['dist'] * math.cos(math.radians(shadow['dir']))
    dy = shadow['dist'] * math.sin(math.radians(shadow['dir']))
    M = np.float32([[1, 0, dx * PPM], [0, 1, dy * PPM]])
    sh = cv2.warpAffine(mask, M, (mask.shape[1], mask.shape[0])).astype(np.float32) / 255
    sh = cv2.GaussianBlur(sh, (0, 0), max(0.3, shadow['blur']) * PPM)
    # do not darken the object itself
    sh = sh * (1 - mask.astype(np.float32) / 255)
    sheet *= (1 - shadow['strength'] * sh)[..., None]
    sheet *= (1 - 0.05 * sh)[..., None] * np.array([1.0, 0.985, 0.96], np.float32)[None, None] ** sh[..., None]
    return sheet


def photograph(sheet, tilt, seed, exposure=1.0, blur=0.9, W=2400, H=1800):
    rng = np.random.default_rng(seed)
    f = 0.85 * max(W, H)
    yaw = float(rng.uniform(-12, 12))
    def Rx(a):
        a = math.radians(a)
        return np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    def Rz(a):
        a = math.radians(a)
        return np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])
    Rm = Rx(tilt) @ Rz(yaw) @ Rz(90)
    fit = 0.74 * min(H / SW, W / SH)
    d = f / fit
    K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]])
    t = np.array([rng.uniform(-6, 6), rng.uniform(-6, 6), d])
    Hs = K @ np.c_[Rm[:, 0], Rm[:, 1], t] @ np.array([[1 / PPM, 0, -SW / 2], [0, 1 / PPM, -SH / 2], [0, 0, 1]])
    bg = np.full((H, W, 3), (70, 95, 120), np.float32)
    img = cv2.warpPerspective(sheet, Hs, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    cover = cv2.warpPerspective(np.ones(sheet.shape[:2], np.float32), Hs, (W, H), flags=cv2.INTER_LINEAR)[..., None]
    img = img * cover + bg * (1 - cover)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    g = float(rng.uniform(0.12, 0.28))
    a = float(rng.uniform(0, 2 * np.pi))
    grad = 1 + g * ((xx - W / 2) * math.cos(a) + (yy - H / 2) * math.sin(a)) / max(W, H) * 2
    vig = 1 - 0.16 * (((xx - W / 2) / W) ** 2 + ((yy - H / 2) / H) ** 2) * 4
    img *= (grad * vig)[..., None]
    img *= exposure
    if blur > 0:
        img = cv2.GaussianBlur(img, (0, 0), blur)
    img = img + rng.normal(0, 2.4 if exposure > 0.5 else 1.2, img.shape)
    return np.clip(img, 0, 255).astype(np.uint8)


def main():
    os.makedirs(OUT, exist_ok=True)
    sheet0 = render_sheet(PPM, v2=True).astype(np.float32)
    cases = []
    for i, spec in enumerate(CASES):
        rng = np.random.default_rng(4000 + i)
        obj, mask = cutout(os.path.join(SRC, spec['src']))
        sheet = sheet0.copy()
        placed, poly = place(sheet, obj, mask, spec['long_mm'], rng)
        sheet = add_shadow(sheet, placed, spec['shadow'])
        img = photograph(sheet, spec['tilt'], 5000 + i, exposure=spec.get('exposure', 1.0), blur=spec.get('blur', 0.9))
        path = os.path.join(OUT, spec['name'] + '.jpg')
        cv2.imwrite(path, img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        cases.append({
            'file': spec['name'] + '.jpg',
            'polygon': poly,
            'difficulty': spec['difficulty'],
            'note': spec['note'],
            'kind': spec['name'],
            'color': spec['difficulty'],
            'tilt': spec['tilt'],
            'long_mm': spec['long_mm'],
            'src': spec['src'],
        })
        print(spec['name'], 'pts', len(poly), 'area_mm2', round(abs(cv2.contourArea(np.array(poly, np.float32))), 1))
    json.dump(cases, open(os.path.join(OUT, 'gt.json'), 'w'))
    print(len(cases), 'photos ->', OUT)


if __name__ == '__main__':
    main()
