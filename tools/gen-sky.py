#!/usr/bin/env python3
"""Generates the Weather sky backdrops (public/img/sky/<kind>-<day|night>.jpg and -sm.jpg).

Seven conditions (clear, partly, cloudy, rain, snow, storm, fog), each with a day and a night look, drawn procedurally from
gradients, fractal-noise clouds, stars, a moon or sun, rain streaks and snow. Self-contained: numpy + Pillow only, fixed seeds,
no network. Run from the app folder:  python3 tools/gen-sky.py [kind-tod ...]
"""
import sys
import numpy as np
from PIL import Image, ImageDraw

W, H = 1280, 800
OUT = 'public/img/sky'


# ---------------------------------------------------------------- helpers
def smooth(a, lo, hi):
    t = np.clip((a - lo) / (hi - lo + 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


def resize_f(a, w, h, resample=Image.BICUBIC):
    return np.asarray(Image.fromarray(a.astype('float32'), 'F').resize((w, h), resample), dtype='float32')


def blur(a, k):
    h, w = a.shape
    sw, sh = max(2, int(w / k)), max(2, int(h / k))
    return resize_f(resize_f(a, sw, sh, Image.BOX), w, h, Image.BICUBIC)


def fbm(seed, gx, gy, octaves=6, gain=0.52, w=W, h=H):
    rng = np.random.default_rng(seed)
    out = np.zeros((h, w), 'float32')
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        g = rng.random((int(gy * 2 ** o) + 3, int(gx * 2 ** o) + 3)).astype('float32')
        big = resize_f(g, int(w * (int(gx * 2 ** o) + 3) / (gx * 2 ** o)), int(h * (int(gy * 2 ** o) + 3) / (gy * 2 ** o)))
        out += amp * big[:h, :w]
        tot += amp
        amp *= gain
    out /= tot
    lo, hi = np.percentile(out, 2), np.percentile(out, 98)
    return np.clip((out - lo) / (hi - lo), 0, 1)


Y = np.linspace(0, 1, H, dtype='float32')[:, None]
X = np.linspace(0, 1, W, dtype='float32')[None, :]


def hexc(c):
    return np.array(c, 'float32')


def vgrad(stops):
    """stops: [(pos 0..1, (r,g,b))]"""
    pos = [s[0] for s in stops]
    img = np.zeros((H, W, 3), 'float32')
    for ch in range(3):
        col = np.interp(Y[:, 0], pos, [s[1][ch] for s in stops])
        img[:, :, ch] = col[:, None]
    return img


def over(bg, col, alpha):
    a = alpha[..., None] if alpha.ndim == 2 else alpha
    return bg * (1 - a) + np.asarray(col, 'float32') * a


def glow(cx, cy, r, aspect=1.0):
    d = np.sqrt(((X - cx) * W) ** 2 + (((Y - cy) * H) * aspect) ** 2)
    return np.exp(-(d / r) ** 2).astype('float32')


def soft_glow(cx, cy, r):
    d = np.sqrt(((X - cx) * W) ** 2 + ((Y - cy) * H) ** 2)
    return (1.0 / (1.0 + (d / r) ** 2.2)).astype('float32')


def add(bg, col, amount):
    a = amount[..., None] if amount.ndim == 2 else amount
    return bg + np.asarray(col, 'float32') * a


def shift(a, dx, dy):
    """Shift with edge clamping (no wrap-around)."""
    p = int(max(abs(dx), abs(dy))) + 1
    ap = np.pad(a, p, mode='edge')
    return ap[p - dy:p - dy + a.shape[0], p - dx:p - dx + a.shape[1]]


# ---------------------------------------------------------------- elements
def clouds(bg, seed, cover, ymin, ymax, scale=(5, 2.4), lit=(255, 255, 255), shade=(120, 140, 170), light=(0.6, 0.15),
           soften=0.18, strength=1.0, floor=0.0, rim=1.0, tone=None, thick=3.0):
    """Soft volumetric clouds between ymin..ymax (fraction of height). cover 0..1 (higher = more sky covered).
    Opacity follows a Beer-Lambert falloff of the cloud thickness; shading marches the thickness toward the light."""
    n = fbm(seed, scale[0], scale[1], octaves=6, gain=0.52)
    n2 = fbm(seed + 17, scale[0] * 2.6, scale[1] * 2.6, octaves=4, gain=0.5)
    n = 0.80 * n + 0.20 * n2
    prof = smooth(Y, ymin - 0.12, ymin + 0.12) * (1 - smooth(Y, ymax - 0.12, ymax + 0.12))
    n = n * (0.30 + 0.70 * prof)
    thr = 1.0 - cover
    dens = smooth(n, thr - soften, thr + soften + 0.18) * strength
    dens = np.clip(dens + floor * prof * (0.5 + 0.5 * n), 0, 1.6)
    dens = blur(dens, 2.2)
    alpha = 1 - np.exp(-thick * dens)
    lx, ly = light
    soft = blur(dens, 7)
    acc = np.zeros_like(dens)
    for i in range(1, 8):
        acc += shift(soft, int(-lx * i * 11), int(-ly * i * 11))
    trans = np.exp(-0.42 * acc * (0.6 + 0.4 * rim))
    # silver lining: thin edges glow a little more
    edge = np.clip(alpha * (1 - alpha) * 4.0, 0, 1)
    amt = np.clip(0.10 + 0.90 * trans + 0.22 * edge * rim, 0, 1)
    amt = blur(amt, 3)
    col = np.zeros((H, W, 3), 'float32')
    for ch in range(3):
        col[:, :, ch] = shade[ch] * (1 - amt) + lit[ch] * amt
    return over(bg, col, alpha * 0.96), alpha


def stars(bg, seed, count, mask=None, ymax=0.7, bright=1.0):
    rng = np.random.default_rng(seed)
    layer = np.zeros((H, W), 'float32')
    for _ in range(count):
        x = rng.random() * W
        y = (rng.random() ** 1.25) * H * ymax
        m = rng.random() ** 3.2
        r = 0.55 + m * 1.1
        xi, yi = int(x), int(y)
        for dy in range(-3, 4):
            for dx in range(-3, 4):
                px, py = xi + dx, yi + dy
                if 0 <= px < W and 0 <= py < H:
                    dd = ((px + 0.5 - x) ** 2 + (py + 0.5 - y) ** 2) / (r * r)
                    layer[py, px] += (0.18 + 0.82 * m) * np.exp(-dd)
    if mask is not None:
        layer *= (1 - mask)
    layer = np.clip(layer, 0, 1) * bright
    return add(bg, (235, 240, 255), layer * 1.0)


def moon(bg, cx, cy, r, phase=0.18, glow_r=300, glow_amt=0.34, tint=(180, 200, 255), disc=True, disc_amt=1.0, seed=3):
    g = soft_glow(cx, cy, glow_r)
    bg = add(bg, tint, g * glow_amt * 0.55)
    bg = add(bg, (230, 238, 255), glow(cx, cy, r * 2.6) * glow_amt * 0.55)
    if not disc:
        return bg
    dx = (X - cx) * W
    dy = (Y - cy) * H
    dist = np.sqrt(dx * dx + dy * dy)
    edge = 1 - smooth(dist, r - 1.2, r + 1.2)
    surf = fbm(seed, 14, 14, octaves=5, w=W, h=H)
    shade = 0.88 + 0.12 * surf
    # a fat waxing gibbous: the dark side is a second disc offset to the upper right
    ox, oy = r * (0.42 + phase), -r * 0.18
    d2 = np.sqrt((dx - ox) ** 2 + (dy - oy) ** 2)
    lit = 1 - smooth(d2, r * 0.97, r * 1.03 + 2)
    lit = 1 - lit * 0 if False else smooth(d2, r * 0.97 - 1, r * 0.97 + 3)
    colr = np.array([248, 246, 236], 'float32')
    out = bg.copy()
    for ch in range(3):
        out[:, :, ch] = bg[:, :, ch] * (1 - edge * lit * disc_amt) + (colr[ch] * shade) * edge * lit * disc_amt
    # the unlit rim is only a hint
    out = add(out, (40, 52, 90), edge * (1 - lit) * 0.10 * disc_amt)
    return out


def sun(bg, cx, cy, r, core=(255, 250, 235), bloom=(255, 224, 160), amt=1.0, bloom_r=420):
    bg = add(bg, bloom, soft_glow(cx, cy, bloom_r) * 0.55 * amt)
    bg = add(bg, (255, 240, 200), glow(cx, cy, r * 3.2) * 0.55 * amt)
    dist = np.sqrt(((X - cx) * W) ** 2 + ((Y - cy) * H) ** 2)
    edge = 1 - smooth(dist, r - 1.5, r + 2.5)
    return over(bg, core, edge * amt)


def rain(bg, seed, density=900, length=(34, 92), angle=11, alpha=(0.05, 0.22), color=(200, 215, 240), wind=0.0):
    rng = np.random.default_rng(seed)
    S = 2
    im = Image.new('L', (W * S, H * S), 0)
    dr = ImageDraw.Draw(im)
    ang = np.deg2rad(angle)
    for _ in range(density):
        x = rng.random() * (W + 200) - 100
        y = rng.random() * (H + 100) - 50
        ln = rng.uniform(*length) * (0.6 + 0.8 * (y / H))
        a = rng.uniform(*alpha) * (0.6 + 0.6 * (y / H))
        x2, y2 = x + np.sin(ang) * ln, y + np.cos(ang) * ln
        dr.line([(x * S, y * S), (x2 * S, y2 * S)], fill=int(255 * min(1, a)), width=S)
    a = np.asarray(im.resize((W, H), Image.LANCZOS), dtype='float32') / 255.0
    a = np.clip(a * 1.0, 0, 1)
    return over(bg, color, a), a


def snow(bg, seed, count=300, color=(240, 246, 255), big=26):
    rng = np.random.default_rng(seed)
    layer = np.zeros((H, W), 'float32')
    S = 2
    im = Image.new('L', (W * S, H * S), 0)
    dr = ImageDraw.Draw(im)
    for _ in range(count):
        x = rng.random() * W
        y = rng.random() * H
        depth = rng.random() ** 2.0
        r = 0.8 + depth * 2.6
        a = 0.22 + 0.50 * depth
        dr.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill=int(255 * min(1, a)))
    sharp = np.asarray(im.resize((W, H), Image.LANCZOS), dtype='float32') / 255.0
    soft = blur(sharp, 1.9)
    layer = np.clip(0.50 * sharp + 0.9 * soft, 0, 1)
    # out-of-focus bokeh flakes in front
    im2 = Image.new('L', (W * S, H * S), 0)
    d2 = ImageDraw.Draw(im2)
    for _ in range(big):
        x = rng.random() * W
        y = rng.random() * H
        r = rng.uniform(5, 11)
        d2.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill=int(255 * rng.uniform(0.10, 0.22)))
    bok = blur(np.asarray(im2.resize((W, H), Image.LANCZOS), dtype='float32') / 255.0, 4.5)
    layer = np.clip(layer + bok, 0, 1)
    return over(bg, color, layer * 0.85)


def fog(bg, seed, color, bands=5, amt=0.5, ymin=0.25):
    out = bg
    for i in range(bands):
        n = fbm(seed + i * 11, 3 + i, 1.2, octaves=4, gain=0.5)
        cy = ymin + (1 - ymin) * (i + 0.5) / bands
        band = np.exp(-((Y - cy) / 0.16) ** 2) * (0.35 + 0.65 * n)
        out = over(out, color, np.clip(band * amt, 0, 1))
    return out


def vignette(bg, amt=0.28):
    d = np.sqrt(((X - 0.5) * 1.15) ** 2 + ((Y - 0.5) * 1.0) ** 2)
    v = 1 - amt * smooth(d, 0.45, 0.95)
    return bg * v[..., None]


def finish(bg, noise=1.4, seed=99):
    rng = np.random.default_rng(seed)
    n = rng.normal(0, noise, (H, W, 1)).astype('float32')
    return np.clip(bg + n, 0, 255).astype('uint8')


# ---------------------------------------------------------------- the fourteen looks
MOON_POS = (0.50, 0.19)
SUN_POS = (0.50, 0.17)


def clear_day():
    bg = vgrad([(0, (22, 70, 150)), (0.45, (52, 124, 206)), (0.80, (128, 186, 232)), (1, (176, 214, 240))])
    bg = sun(bg, *SUN_POS, 30, bloom_r=520)
    bg, _ = clouds(bg, 11, 0.20, 0.55, 0.98, scale=(4, 2), lit=(255, 255, 255), shade=(205, 224, 245), light=(0, -1),
                   strength=0.55, soften=0.30, rim=0.6)
    return bg


def clear_night():
    bg = vgrad([(0, (3, 8, 30)), (0.40, (9, 20, 62)), (0.78, (22, 42, 98)), (1, (44, 66, 128))])
    bg = stars(bg, 5, 360, ymax=0.78)
    bg = moon(bg, *MOON_POS, 30, phase=0.12, glow_r=360, glow_amt=0.55)
    bg, _ = clouds(bg, 21, 0.15, 0.62, 0.99, scale=(4, 1.8), lit=(120, 146, 205), shade=(14, 24, 58), light=(-0.2, -1),
                   strength=0.55, soften=0.30, rim=0.8)
    return bg


def partly_day():
    bg = vgrad([(0, (24, 74, 156)), (0.45, (56, 128, 208)), (0.85, (130, 188, 232)), (1, (180, 216, 240))])
    bg = sun(bg, *SUN_POS, 30, bloom_r=480, amt=0.9)
    bg, _ = clouds(bg, 31, 0.55, 0.30, 0.95, scale=(4.2, 2.6), lit=(255, 255, 255), shade=(150, 176, 212), light=(-0.2, -1),
                   strength=0.96, soften=0.16, rim=1.0)
    return bg


def partly_night():
    bg = vgrad([(0, (3, 8, 30)), (0.40, (9, 20, 62)), (0.78, (22, 42, 96)), (1, (42, 62, 120))])
    bg = stars(bg, 7, 260, ymax=0.7)
    bg = moon(bg, *MOON_POS, 30, phase=0.12, glow_r=360, glow_amt=0.55)
    bg, c = clouds(bg, 33, 0.52, 0.30, 0.95, scale=(4.2, 2.6), lit=(128, 154, 214), shade=(15, 26, 62), light=(-0.1, -1),
                   strength=0.96, soften=0.16, rim=1.0)
    return bg


def cloudy_day():
    bg = vgrad([(0, (76, 98, 128)), (0.5, (112, 134, 160)), (1, (162, 180, 198))])
    bg = add(bg, (255, 250, 240), soft_glow(0.52, 0.16, 360) * 0.25)
    bg, _ = clouds(bg, 41, 0.78, 0.0, 1.0, scale=(3.4, 2.2), lit=(214, 224, 236), shade=(110, 128, 152), light=(0.1, -1),
                   strength=1.0, soften=0.22, floor=0.35, rim=0.8)
    bg, _ = clouds(bg, 43, 0.50, 0.40, 1.0, scale=(5, 3), lit=(228, 236, 246), shade=(128, 146, 170), light=(0.1, -1),
                   strength=0.7, soften=0.2, rim=0.7)
    return bg


def cloudy_night():
    bg = vgrad([(0, (4, 8, 26)), (0.5, (14, 24, 54)), (1, (34, 48, 86))])
    bg = moon(bg, *MOON_POS, 30, glow_r=380, glow_amt=0.50, disc=False)
    bg, _ = clouds(bg, 51, 0.78, 0.0, 1.0, scale=(3.4, 2.2), lit=(86, 104, 150), shade=(11, 18, 42), light=(0.0, -1),
                   strength=1.0, soften=0.22, floor=0.40, rim=0.9)
    bg = add(bg, (170, 188, 235), soft_glow(0.50, 0.19, 260) * 0.32)
    bg, _ = clouds(bg, 53, 0.46, 0.40, 1.0, scale=(5, 3), lit=(70, 88, 134), shade=(12, 20, 48), light=(0.0, -1),
                   strength=0.75, soften=0.2, rim=0.8)
    return bg


def rain_day():
    bg = vgrad([(0, (52, 66, 88)), (0.5, (80, 96, 118)), (1, (118, 134, 152))])
    bg, _ = clouds(bg, 61, 0.88, 0.0, 1.0, scale=(3.2, 2.0), lit=(150, 164, 184), shade=(62, 76, 98), light=(0, -1),
                   strength=1.0, soften=0.25, floor=0.5, rim=0.6)
    bg, _ = clouds(bg, 63, 0.55, 0.45, 1.0, scale=(5, 3), lit=(120, 134, 156), shade=(70, 84, 106), light=(0, -1),
                   strength=0.8, soften=0.2, rim=0.5)
    bg, _ = rain(bg, 65, density=1000, alpha=(0.06, 0.24), color=(214, 226, 244))
    bg = fog(bg, 67, (150, 164, 182), bands=3, amt=0.16, ymin=0.6)
    return bg


def rain_night():
    bg = vgrad([(0, (3, 7, 22)), (0.5, (11, 19, 44)), (1, (28, 40, 72))])
    bg, _ = clouds(bg, 71, 0.88, 0.0, 1.0, scale=(3.2, 2.0), lit=(66, 82, 124), shade=(8, 14, 34), light=(0, -1),
                   strength=1.0, soften=0.25, floor=0.5, rim=0.8)
    bg = add(bg, (120, 140, 200), soft_glow(0.50, 0.20, 240) * 0.12)
    bg, _ = clouds(bg, 73, 0.55, 0.45, 1.0, scale=(5, 3), lit=(56, 72, 112), shade=(10, 17, 40), light=(0, -1),
                   strength=0.8, soften=0.2, rim=0.7)
    bg, _ = rain(bg, 75, density=1000, alpha=(0.05, 0.20), color=(150, 175, 225))
    bg = fog(bg, 77, (50, 66, 106), bands=3, amt=0.14, ymin=0.6)
    return bg


def snow_day():
    bg = vgrad([(0, (96, 118, 148)), (0.5, (140, 160, 184)), (1, (200, 212, 226))])
    bg = add(bg, (255, 255, 255), soft_glow(0.5, 0.2, 420) * 0.25)
    bg, _ = clouds(bg, 81, 0.80, 0.0, 1.0, scale=(3.4, 2.2), lit=(222, 230, 241), shade=(132, 150, 176), light=(0, -1),
                   strength=1.0, soften=0.24, floor=0.35, rim=0.6)
    bg = fog(bg, 83, (225, 232, 242), bands=4, amt=0.22, ymin=0.45)
    bg = snow(bg, 85)
    return bg


def snow_night():
    bg = vgrad([(0, (6, 12, 34)), (0.5, (22, 36, 76)), (1, (62, 80, 128))])
    bg = moon(bg, *MOON_POS, 30, glow_r=380, glow_amt=0.45, disc=False)
    bg, _ = clouds(bg, 91, 0.74, 0.0, 1.0, scale=(3.4, 2.2), lit=(100, 120, 170), shade=(14, 24, 56), light=(0, -1),
                   strength=0.95, soften=0.24, floor=0.30, rim=0.8)
    bg = fog(bg, 93, (92, 112, 160), bands=4, amt=0.22, ymin=0.5)
    bg = snow(bg, 95, color=(226, 236, 255))
    return bg


def storm_day():
    bg = vgrad([(0, (34, 40, 62)), (0.5, (62, 68, 92)), (1, (96, 102, 124))])
    bg, _ = clouds(bg, 101, 0.92, 0.0, 1.0, scale=(3.0, 2.0), lit=(130, 132, 160), shade=(34, 38, 60), light=(0, -1),
                   strength=1.0, soften=0.26, floor=0.6, rim=0.7)
    bg = add(bg, (190, 180, 230), soft_glow(0.62, 0.36, 210) * 0.22)
    bg, _ = clouds(bg, 103, 0.58, 0.40, 1.0, scale=(5, 3), lit=(112, 114, 142), shade=(40, 44, 68), light=(0, -1),
                   strength=0.8, soften=0.2, rim=0.6)
    bg, _ = rain(bg, 105, density=820, alpha=(0.05, 0.20), color=(200, 208, 236))
    return bg


def storm_night():
    bg = vgrad([(0, (6, 6, 24)), (0.5, (20, 18, 48)), (1, (40, 36, 78))])
    bg, _ = clouds(bg, 111, 0.92, 0.0, 1.0, scale=(3.0, 2.0), lit=(88, 78, 138), shade=(9, 9, 28), light=(0, -1),
                   strength=1.0, soften=0.26, floor=0.6, rim=0.8)
    bg = add(bg, (170, 150, 235), soft_glow(0.62, 0.34, 200) * 0.30)
    bg, _ = clouds(bg, 113, 0.58, 0.40, 1.0, scale=(5, 3), lit=(76, 68, 118), shade=(10, 10, 30), light=(0, -1),
                   strength=0.8, soften=0.2, rim=0.7)
    bg, _ = rain(bg, 115, density=820, alpha=(0.04, 0.17), color=(160, 164, 226))
    return bg


def fog_day():
    bg = vgrad([(0, (118, 132, 148)), (0.5, (158, 170, 182)), (1, (200, 208, 214))])
    bg = add(bg, (255, 252, 244), soft_glow(0.5, 0.22, 420) * 0.30)
    bg, _ = clouds(bg, 121, 0.55, 0.0, 0.7, scale=(3, 1.6), lit=(220, 226, 232), shade=(150, 162, 176), light=(0, -1),
                   strength=0.7, soften=0.3, floor=0.3, rim=0.3)
    bg = fog(bg, 123, (226, 230, 234), bands=6, amt=0.42, ymin=0.15)
    return bg


def fog_night():
    bg = vgrad([(0, (8, 14, 34)), (0.5, (26, 38, 70)), (1, (62, 78, 112))])
    bg = moon(bg, *MOON_POS, 30, glow_r=380, glow_amt=0.45, disc=False)
    bg, _ = clouds(bg, 131, 0.55, 0.0, 0.7, scale=(3, 1.6), lit=(70, 86, 128), shade=(20, 30, 62), light=(0, -1),
                   strength=0.7, soften=0.3, floor=0.3, rim=0.3)
    bg = fog(bg, 133, (82, 100, 142), bands=6, amt=0.40, ymin=0.15)
    return bg


LOOKS = {
    'clear-day': clear_day, 'clear-night': clear_night, 'partly-day': partly_day, 'partly-night': partly_night,
    'cloudy-day': cloudy_day, 'cloudy-night': cloudy_night, 'rain-day': rain_day, 'rain-night': rain_night,
    'snow-day': snow_day, 'snow-night': snow_night, 'storm-day': storm_day, 'storm-night': storm_night,
    'fog-day': fog_day, 'fog-night': fog_night,
}


def main(names):
    import os
    os.makedirs(OUT, exist_ok=True)
    for name in names or LOOKS:
        bg = LOOKS[name]()
        v = 0.22 if name.endswith('night') else 0.16
        img = finish(vignette(bg, v))
        im = Image.fromarray(img, 'RGB')
        im.save(f'{OUT}/{name}.jpg', quality=82, optimize=True, progressive=True, subsampling=0)
        im.resize((480, 300), Image.LANCZOS).save(f'{OUT}/{name}-sm.jpg', quality=84, optimize=True, subsampling=0)
        print('wrote', name)


if __name__ == '__main__':
    main(sys.argv[1:])
