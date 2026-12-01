# Xy（助手形象，11-30 换；12-01 改名，原叫朵朵）：一朵八瓣的白云，两只黑眼睛。轮廓在 64 单位的框里：
# 中心 (32, 31.5)，八个瓣是半径 9 的圆，圆心离中心 15，从正上方起每 45° 一个；外缘是相邻两瓣交点之间的圆弧。
# 用法：python3 -I scripts/make-mascot.py path                      打印网页 SVG 用的轮廓路径
#       python3 -I scripts/make-mascot.py icon resources/icon.png    App 图标（1024，墨色圆角方底上一朵白云）
#       python3 -I scripts/make-mascot.py tray cmd/app/tray.png [light|dark]   菜单栏图标（模板图；带朱红点的两种）
import math
import sys

CX, CY, D, R, N = 32.0, 31.5, 15.0, 9.0, 8
EYES = [(28.3, 27.5), (36.7, 27.5)]  # 眼睛中心，竖着的椭圆
EYE_RX, EYE_RY = 2.0, 2.9


def lobes():
    return [(CX + D * math.cos(math.radians(-90 + k * 360 / N)), CY + D * math.sin(math.radians(-90 + k * 360 / N))) for k in range(N)]


def notch(k):
    """第 k 瓣和第 k+1 瓣外侧的交点"""
    half = math.pi / N
    a = math.radians(-90 + k * 360 / N) + half
    dist = D * math.cos(half) + math.sqrt(R * R - (D * math.sin(half)) ** 2)
    return CX + dist * math.cos(a), CY + dist * math.sin(a)


def path():
    p = [notch(N - 1)]
    d = "M%.2f %.2f" % p[0]
    for k in range(N):
        x, y = notch(k)
        d += "A%g %g 0 0 1 %.2f %.2f" % (R, R, x, y)
    return d + "Z"


def mask(size, scale, ox, oy):
    """白云的形状（L 模式），scale 是每单位多少像素，(ox, oy) 是 64 框左上角的位置"""
    from PIL import Image, ImageDraw
    m = Image.new("L", (size, size), 0)
    g = ImageDraw.Draw(m)
    inner = D * math.cos(math.pi / N) + 0.5
    g.ellipse([ox + (CX - inner) * scale, oy + (CY - inner) * scale, ox + (CX + inner) * scale, oy + (CY + inner) * scale], fill=255)
    for x, y in lobes():
        g.ellipse([ox + (x - R) * scale, oy + (y - R) * scale, ox + (x + R) * scale, oy + (y + R) * scale], fill=255)
    return m


def eyes(draw, scale, ox, oy, fill, grow=0.0):
    for x, y in EYES:
        draw.ellipse([ox + (x - EYE_RX - grow) * scale, oy + (y - EYE_RY - grow) * scale,
                      ox + (x + EYE_RX + grow) * scale, oy + (y + EYE_RY + grow) * scale], fill=fill)


def icon(out):
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter
    S = 4096  # 四倍画，最后缩到 1024
    k = S / 1024
    # 底：macOS 图标网格里 824 见方、圆角 185 的方块，墨色从上到下略加深，带一层浅投影
    shadow = Image.new("L", (S, S), 0)
    ImageDraw.Draw(shadow).rounded_rectangle([100 * k, 112 * k, 924 * k, 936 * k], radius=185 * k, fill=90)
    shadow = shadow.filter(ImageFilter.GaussianBlur(14 * k))
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.putalpha(shadow)
    tile = Image.new("L", (S, S), 0)
    ImageDraw.Draw(tile).rounded_rectangle([100 * k, 100 * k, 924 * k, 924 * k], radius=185 * k, fill=255)
    ys = np.linspace(0, 1, S)[:, None]
    top, bottom = np.array([44, 44, 46]), np.array([18, 18, 20])
    bg = (top + (bottom - top) * ys[..., None]).repeat(S, axis=1)
    bg_img = Image.fromarray(bg.astype(np.uint8), "RGB").convert("RGBA")
    bg_img.putalpha(tile)
    canvas = Image.alpha_composite(canvas, bg_img)
    # 白云：占方块的六成多，略偏下；左上亮、右下渐灰（同网页里的径向渐变）
    scale = 540 * k / (2 * (D + R))
    ox = 512 * k - CX * scale
    oy = 528 * k - CY * scale
    cloud = mask(S, scale, ox, oy)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    hx, hy = ox + (CX - 7) * scale, oy + (CY - 9) * scale
    dist = np.hypot(xx - hx, yy - hy) / ((D + R + 9) * scale)
    t = np.clip((dist - 0.42) / 0.58, 0, 1)
    t = t * t * (3 - 2 * t)
    lo = np.array([206, 208, 220])
    col = 255 + (lo - 255) * t[..., None]
    cloud_img = Image.fromarray(col.astype(np.uint8), "RGB").convert("RGBA")
    cloud_img.putalpha(cloud)
    canvas = Image.alpha_composite(canvas, cloud_img)
    eyes(ImageDraw.Draw(canvas), scale, ox, oy, (20, 20, 22, 255))
    canvas.resize((1024, 1024), Image.LANCZOS).save(out)


def tray(out, variant):
    # 模板图：黑色加透明，macOS 按菜单栏深浅着色；眼睛镂空。32×32（16pt @2x），云占满 30 像素
    from PIL import Image, ImageChops, ImageDraw
    big = 16
    scale = 30 * big / (2 * (D + R))
    ox, oy = 16 * big - CX * scale, 16 * big - CY * scale
    m = mask(32 * big, scale, ox, oy)
    eyes(ImageDraw.Draw(m), scale, ox, oy, 0, grow=0.35)
    m = m.resize((32, 32), Image.LANCZOS)
    if not variant:
        img = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
        img.putalpha(m)
        img.save(out)
        return
    # 朱红点：右上角直径 10（5pt），外圈挖空 2 像素和云分开；颜色用 DESIGN.md 的 seal（浅色 #c23b22、深色 #ef6a52）
    ink = (0, 0, 0) if variant == "light" else (255, 255, 255)
    seal = (0xC2, 0x3B, 0x22) if variant == "light" else (0xEF, 0x6A, 0x52)
    cut = Image.new("L", (32 * big, 32 * big), 0)
    ImageDraw.Draw(cut).ellipse([19 * big, 0, 33 * big, 14 * big], fill=255)
    cut = cut.resize((32, 32), Image.LANCZOS)
    dot = Image.new("L", (32 * big, 32 * big), 0)
    ImageDraw.Draw(dot).ellipse([21 * big, 2 * big, 31 * big, 12 * big], fill=255)
    dot = dot.resize((32, 32), Image.LANCZOS)
    body = ImageChops.subtract(m, cut)
    img = Image.new("RGBA", (32, 32), ink + (0,))
    img.putalpha(body)
    red = Image.new("RGBA", (32, 32), seal + (0,))
    red.putalpha(dot)
    Image.alpha_composite(img, red).save(out)


if __name__ == "__main__":
    what = sys.argv[1]
    if what == "path":
        print(path())
    elif what == "icon":
        icon(sys.argv[2])
    elif what == "tray":
        tray(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
