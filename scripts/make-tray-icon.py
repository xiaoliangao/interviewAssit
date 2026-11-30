# 生成菜单栏图标（模板图：黑色加透明，macOS 按菜单栏深浅自己着色）：小墨的墨滴轮廓，两只眼睛镂空。
# 用法：python3 -I scripts/make-tray-icon.py cmd/app/tray.png
import sys
from PIL import Image, ImageDraw

S = 16  # 先按 64 单位的原型路径画，放大 S 倍再缩到 32×32（16pt @2x）

def bezier(p0, p1, p2, p3, n=48):
    for i in range(n + 1):
        t = i / n
        a = (1 - t) ** 3; b = 3 * (1 - t) ** 2 * t; c = 3 * (1 - t) * t ** 2; d = t ** 3
        yield (a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1])

import math
# M32 4.5 C38.5 15 52 22.5 52 38.5 a20 20 0 0 1-40 0 C12 22.5 25.5 15 32 4.5Z（DESIGN.md 的小墨）
pts = list(bezier((32, 4.5), (38.5, 15), (52, 22.5), (52, 38.5)))
pts += [(32 + 20 * math.cos(a), 38.5 + 20 * math.sin(a)) for a in [i * math.pi / 64 for i in range(65)]]
pts += list(bezier((12, 38.5), (12, 22.5), (25.5, 15), (32, 4.5)))
pad_x, pad_y = 4, 2  # 64 单位的框里，墨滴占 x 12..52、y 4.5..58.5
img = Image.new("L", (64 * S, 64 * S), 0)
d = ImageDraw.Draw(img)
d.polygon([(x * S, (y - pad_y) * S * 64 / 58) for x, y in pts], fill=255)
for cx in (25, 39):  # 眼睛镂空
    cy = 38 * 64 / 58
    d.ellipse([(cx - 4.2) * S, (cy - 2) * S - 5.5 * S, (cx + 4.2) * S, (cy - 2) * S + 5.5 * S], fill=0)
mask = img.resize((32, 32), Image.LANCZOS)
out = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
out.putalpha(mask)
out.save(sys.argv[1])
