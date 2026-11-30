#!/usr/bin/env python3
"""生成四张等比例首面对照图，并逐页比较预览和定稿的像素。"""

import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageChops

scratch = Path(sys.argv[1])
reference = Path("docs/reference/resume-latex")
output = Path("docs/step1/resume-compare")


def render(source, prefix, *, first_page=False):
    command = ["pdftoppm", "-r", "112", "-png"]
    if first_page:
        command += ["-f", "1", "-l", "1"]
    subprocess.run(command + [str(source), str(prefix)], check=True)
    return sorted(scratch.glob(prefix.name + "-*.png"))


def opened(path):
    with Image.open(path) as image:
        return image.convert("RGB")


output.mkdir(parents=True, exist_ok=True)
for key in ("twocol", "modern", "classic", "timeline"):
    for sample in ("", "-long2"):
        final = render(scratch / f"{key}{sample}.pdf", scratch / f"{key}{sample}-final")
        preview = render(scratch / f"{key}{sample}-preview.pdf", scratch / f"{key}{sample}-preview")
        if len(final) != len(preview):
            raise ValueError(f"{key}{sample} 页数不同")
        for a, b in zip(final, preview):
            left, right = opened(a), opened(b)
            if left.size != right.size or ImageChops.difference(left, right).getbbox():
                raise ValueError(f"{key}{sample} 预览与定稿像素不同：{a.name}")
        if sample:
            continue
        original = render(reference / key / "main.pdf", scratch / f"{key}-original", first_page=True)
        left, right = opened(original[0]), opened(final[0])
        gutter = 18
        paired = Image.new("RGB", (left.width + gutter + right.width, max(left.height, right.height)), "#dfdfdf")
        paired.paste(left, (0, 0))
        paired.paste(right, (left.width + gutter, 0))
        paired.save(output / f"{key}.png", optimize=True)
    print(f"{key} 普通和 long2 预览与定稿逐页像素一致，已写入普通样例对照图")
