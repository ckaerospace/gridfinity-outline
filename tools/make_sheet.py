"""Generates the printable A4 calibration sheet (SVG, HTML, PDF) and exposes render_sheet() for synthetic tests.
Geometry must match dist/js/sheetdef.js."""
import numpy as np, cv2, sys, os
W, H, MK, CELL = 210, 297, 20, 4
ORIGINS = [(10, 10), (180, 10), (10, 267), (180, 267)]
CODES = [7, 27, 28, 45]
ROI = (10, 36, 200, 261)
MINOR, MAJOR = 10, 50
MINOR_RGB, MAJOR_RGB = (206, 216, 226), (176, 191, 207)   # legacy white sheet (v1)
# v2 sheet: object area printed in a mid-tone blue-teal so white / pale / grey objects separate from it (chroma + lightness).
TINT_RGB, TINT_MINOR_RGB, TINT_MAJOR_RGB = (150, 192, 210), (128, 172, 192), (100, 146, 168)
V2 = True

# Height check tag (sheetdef.js TAG): 16 mm marker, 5 x 5 cells of 3.2 mm, code 78, centred on a 22 mm paper square. Page 2 of the sheet.
TAG_CODE, TAG_SIZE, TAG_CARD = 78, 16, 22
TAG_CELL = TAG_SIZE / 5
TAG_ORIGINS = [(31 + 45 * c, 58 + 45 * r) for r in range(3) for c in range(4)]   # top-left of each card on page 2

def code_grid(i):
    return [[(CODES[i] >> (3 * r + c)) & 1 for c in range(3)] for r in range(3)]

def tag_rects(ox, oy):
    """black rectangles (x,y,w,h) in mm of a height check tag whose card's top-left corner is (ox, oy)"""
    m = (TAG_CARD - TAG_SIZE) / 2; g = [[(TAG_CODE >> (3 * r + c)) & 1 for c in range(3)] for r in range(3)]; out = []
    for r in range(5):
        for c in range(5):
            if r in (0, 4) or c in (0, 4) or g[r - 1][c - 1] == 1: out.append((ox + m + c * TAG_CELL, oy + m + r * TAG_CELL, TAG_CELL, TAG_CELL))
    return out

def render_tag(ppm=10):
    """BGR raster of one tag card (white square with the marker), TAG_CARD mm wide."""
    n = int(round(TAG_CARD * ppm)); img = np.full((n, n, 3), 255, np.uint8)
    for (x, y, w, h) in tag_rects(0, 0):
        cv2.rectangle(img, (int(round(x * ppm)), int(round(y * ppm))), (int(round((x + w) * ppm)) - 1, int(round((y + h) * ppm)) - 1), (0, 0, 0), -1)
    return img

TAG_TEXT = ['Height check tags', 'For tall objects: cut out one tag along the dashed line and lay it flat on top of the object,',
            'printed side up. Plain paper only, no card backing. Take the photo as usual: the tag\'s size in the photo',
            'tells the app how high it sits, which checks the height correction (or sets it when the photo has no lens data).']

def tags_svg():
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}mm" height="{H}mm" viewBox="0 0 {W} {H}">', f'<rect width="{W}" height="{H}" fill="#fff"/>',
         f'<text x="31" y="30" font-family="Helvetica,Arial,sans-serif" font-size="6" font-weight="bold" fill="#000">{TAG_TEXT[0]}</text>']
    for k, t in enumerate(TAG_TEXT[1:]):
        s.append(f'<text x="31" y="{38 + 4.6 * k}" font-family="Helvetica,Arial,sans-serif" font-size="3.1" fill="#000">{t.replace(chr(39), "&#39;")}</text>')
    for (ox, oy) in TAG_ORIGINS:
        s.append(f'<rect x="{ox}" y="{oy}" width="{TAG_CARD}" height="{TAG_CARD}" fill="none" stroke="#000" stroke-width="0.25" stroke-dasharray="1.5 1.2"/>')
        for (x, y, w, h) in tag_rects(ox, oy): s.append(f'<rect x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}" fill="#000"/>')
    s.append('<text x="105" y="290" font-family="Helvetica,Arial,sans-serif" font-size="3" text-anchor="middle" fill="#000">Gridfinity Outline  |  page 2: height check tags  |  print at 100% (no scaling)</text>')
    s.append('</svg>')
    return '\n'.join(s)

def render_tags_page(ppm=12):
    img = np.full((H * ppm, W * ppm, 3), 255, np.uint8); P = lambda v: int(round(v * ppm))
    for (ox, oy) in TAG_ORIGINS:
        for k in range(0, int(4 * TAG_CARD / 2.7) + 1):   # dashed cut line
            d = k * 2.7; seg = []
            for (a, b) in [((ox + d, oy), (ox + d + 1.5, oy)), ((ox + TAG_CARD, oy + d), (ox + TAG_CARD, oy + d + 1.5)), ((ox + TAG_CARD - d, oy + TAG_CARD), (ox + TAG_CARD - d - 1.5, oy + TAG_CARD)), ((ox, oy + TAG_CARD - d), (ox, oy + TAG_CARD - d - 1.5))]:
                if d < TAG_CARD: cv2.line(img, (P(min(max(a[0], ox), ox + TAG_CARD)), P(min(max(a[1], oy), oy + TAG_CARD))), (P(min(max(b[0], ox), ox + TAG_CARD)), P(min(max(b[1], oy), oy + TAG_CARD))), (0, 0, 0), 2)
        for (x, y, w, h) in tag_rects(ox, oy): cv2.rectangle(img, (P(x), P(y)), (P(x + w) - 1, P(y + h) - 1), (0, 0, 0), -1)
    return img

def marker_rects(i):
    """list of black rectangles (x,y,w,h) in mm for marker i"""
    ox, oy = ORIGINS[i]; g = code_grid(i); out = []
    for r in range(5):
        for c in range(5):
            black = r in (0, 4) or c in (0, 4) or g[r - 1][c - 1] == 1
            if black: out.append((ox + c * CELL, oy + r * CELL, CELL, CELL))
    return out

def svg():
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}mm" height="{H}mm" viewBox="0 0 {W} {H}">',
         f'<rect width="{W}" height="{H}" fill="#fff"/>']
    x0, y0, x1, y1 = ROI
    MINOR_RGB, MAJOR_RGB = (TINT_MINOR_RGB, TINT_MAJOR_RGB) if V2 else (globals()['MINOR_RGB'], globals()['MAJOR_RGB'])
    if V2: s.append(f'<rect x="{x0}" y="{y0}" width="{x1-x0}" height="{y1-y0}" fill="rgb{TINT_RGB}"/>')
    for x in range(x0, x1 + 1, MINOR):
        major = (x - x0) % MAJOR == 0
        s.append(f'<line x1="{x}" y1="{y0}" x2="{x}" y2="{y1}" stroke="rgb{MAJOR_RGB if major else MINOR_RGB}" stroke-width="{0.35 if major else 0.2}"/>')
    for y in range(y0, y1 + 1, MINOR):
        major = (y - y0) % MAJOR == 0
        s.append(f'<line x1="{x0}" y1="{y}" x2="{x1}" y2="{y}" stroke="rgb{MAJOR_RGB if major else MINOR_RGB}" stroke-width="{0.35 if major else 0.2}"/>')
    # 100 mm scale bar + label (outside the object area)
    s.append('<path d="M55 283H155M55 280V286M155 280V286" stroke="#000" stroke-width="0.4" fill="none"/>')
    s.append('<text x="105" y="278" font-family="Helvetica,Arial,sans-serif" font-size="3.2" text-anchor="middle" fill="#000">Gridfinity Outline sheet  |  A4  |  print at 100% (no scaling)</text>')
    s.append('<text x="105" y="290" font-family="Helvetica,Arial,sans-serif" font-size="3" text-anchor="middle" fill="#000">scale bar = 100 mm  |  keep all four corner markers visible  |  place object inside the grid</text>')
    for i in range(4):
        for (x, y, w, h) in marker_rects(i):
            s.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#000"/>')
    s.append('</svg>')
    return '\n'.join(s)

def render_sheet(ppm=10, v2=None):
    """BGR raster of the sheet at ppm pixels per mm (no text). v2=False renders the legacy white sheet."""
    v2 = V2 if v2 is None else v2
    MINOR_RGB, MAJOR_RGB = (TINT_MINOR_RGB, TINT_MAJOR_RGB) if v2 else (globals()['MINOR_RGB'], globals()['MAJOR_RGB'])
    img = np.full((H * ppm, W * ppm, 3), 255, np.uint8)
    x0, y0, x1, y1 = ROI
    P = lambda v: int(round(v * ppm))
    if v2: img[P(y0):P(y1), P(x0):P(x1)] = TINT_RGB[::-1]
    for x in range(x0, x1 + 1, MINOR):
        major = (x - x0) % MAJOR == 0; c = (MAJOR_RGB if major else MINOR_RGB)[::-1]
        cv2.line(img, (P(x), P(y0)), (P(x), P(y1)), c, max(1, P(0.35 if major else 0.2)), cv2.LINE_AA)
    for y in range(y0, y1 + 1, MINOR):
        major = (y - y0) % MAJOR == 0; c = (MAJOR_RGB if major else MINOR_RGB)[::-1]
        cv2.line(img, (P(x0), P(y)), (P(x1), P(y)), c, max(1, P(0.35 if major else 0.2)), cv2.LINE_AA)
    cv2.line(img, (P(55), P(283)), (P(155), P(283)), (0, 0, 0), max(1, P(0.4)))
    for i in range(4):
        for (x, y, w, h) in marker_rects(i):
            cv2.rectangle(img, (P(x), P(y)), (P(x + w) - 1, P(y + h) - 1), (0, 0, 0), -1)
    return img

if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else 'dist'
    s = svg(); open(f'{out}/sheet.svg', 'w').write(s)
    t = tags_svg()
    html = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<meta name="theme-color" content="#000000"><title>Calibration sheet (A4)</title><style>'
            '@font-face{font-family:Inter;font-weight:100 900;font-display:swap;src:url(fonts/inter-latin-wght.woff2) format("woff2")}'
            '@page{size:A4;margin:0}html,body{margin:0;background:#fff}'
            '.page{display:block;width:210mm;height:297mm;max-width:100vw;height:auto;margin:0 auto}.page+.page{margin-top:16px}'
            '.bar{position:sticky;top:0;z-index:1;font:500 14px/1.4 Inter,system-ui,sans-serif;letter-spacing:-.006em;padding:12px 16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#000;color:#f4f4f5}'
            '.bar a,.bar button{font:inherit;font-weight:600;min-height:44px;padding:0 16px;border-radius:4px;border:1px solid #3a3a3f;background:none;color:#f4f4f5;text-decoration:none;display:inline-flex;align-items:center;cursor:pointer}'
            '.bar .p{background:#f4f4f5;color:#000;border-color:#f4f4f5}.bar span{flex-basis:100%;font-size:12.5px;color:#b9b9bf}'
            'body{background:#ededef}@media print{body{background:#fff}.bar{display:none}.page{width:210mm;height:297mm;margin:0;break-after:page}.page+.page{margin:0}}</style></head><body>'
            '<div class="bar"><a href="./">Back</a><button class="p" onclick="print()">Print</button><a href="sheet.pdf" download>PDF</a>'
            '<span>A4, 100 percent, no scaling. Page 1: calibration sheet. Page 2: height check tags for tall objects.</span></div>'
            + s.replace('<svg ', '<svg class="page" ', 1) + t.replace('<svg ', '<svg class="page" id="tags" ', 1) + '</body></html>')
    open(f'{out}/sheet.html', 'w').write(html)
    from PIL import Image
    im = cv2.cvtColor(render_sheet(12), cv2.COLOR_BGR2RGB)
    # text via cv2 (raster PDF at 304.8 dpi)
    cv2.putText(im, 'Gridfinity Outline sheet | A4 | print at 100% (no scaling)', (12*42, 12*278), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0,0,0), 2, cv2.LINE_AA)
    cv2.putText(im, 'scale bar = 100 mm | keep all four markers visible', (12*50, 12*290), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0,0,0), 2, cv2.LINE_AA)
    p2 = cv2.cvtColor(render_tags_page(12), cv2.COLOR_BGR2RGB)
    cv2.putText(p2, TAG_TEXT[0], (12 * 31, 12 * 30), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (0, 0, 0), 3, cv2.LINE_AA)
    for k, line in enumerate(TAG_TEXT[1:]): cv2.putText(p2, line, (12 * 31, int(12 * (38 + 4.6 * k))), cv2.FONT_HERSHEY_SIMPLEX, 0.82, (0, 0, 0), 2, cv2.LINE_AA)
    cv2.putText(p2, 'Gridfinity Outline | page 2: height check tags | print at 100% (no scaling)', (12 * 38, 12 * 290), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 0), 2, cv2.LINE_AA)
    Image.fromarray(im).save(f'{out}/sheet.pdf', resolution=12 * 25.4, save_all=True, append_images=[Image.fromarray(p2)])
    print('sheet written')
