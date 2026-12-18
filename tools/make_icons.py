#!/usr/bin/env python3
"""Generates launcher icons for the Attendance app (legacy + adaptive)."""
import os
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app", "src", "main", "res")
C1 = (31, 107, 87)    # forest green
C2 = (31, 107, 87)    # flat, not a glossy gradient
CREAM = (247, 242, 228, 255)
S = 1024


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = lerp(C1, C2, t)
    return img


def draw_check(img, scale=1.0, color=CREAM):
    size = img.size[0]
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    pts = [(0.292, 0.525), (0.432, 0.663), (0.712, 0.368)]
    pts = [(x * size, y * size) for x, y in pts]
    w = max(2, int(size * 0.098 * scale))
    d.line(pts, fill=color, width=w, joint="curve")
    r = w // 2
    for (x, y) in (pts[0], pts[-1]):
        d.ellipse([x - r, y - r, x + r, y + r], fill=color)
    img.alpha_composite(layer)


def rounded_mask(size, radius_ratio=0.225):
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    return mask


def circle_mask(size):
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.ellipse([0, 0, size - 1, size - 1], fill=255)
    return mask


def save(img, folder, name):
    path = os.path.join(ROOT, folder)
    os.makedirs(path, exist_ok=True)
    img.save(os.path.join(path, name), "PNG", optimize=True)


def main():
    art = gradient(S).convert("RGBA")
    draw_check(art)

    # Legacy icons: rounded square.
    legacy = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    legacy.paste(art, (0, 0), rounded_mask(S))

    # Round icons (some launchers request these).
    round_icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    round_icon.paste(art, (0, 0), circle_mask(S))

    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for folder, size in densities.items():
        save(legacy.resize((size, size), Image.LANCZOS), "mipmap-" + folder, "ic_launcher.png")
        save(round_icon.resize((size, size), Image.LANCZOS), "mipmap-" + folder, "ic_launcher_round.png")

    # Adaptive foreground: transparent canvas with the check centered and inside the safe zone.
    for folder, size in {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}.items():
        fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        inner = Image.new("RGBA", (int(S * 0.52), int(S * 0.52)), (0, 0, 0, 0))
        draw_check(inner, scale=1.15)
        fg.alpha_composite(inner, ((S - inner.size[0]) // 2, (S - inner.size[1]) // 2))
        save(fg.resize((size, size), Image.LANCZOS), "mipmap-" + folder, "ic_launcher_foreground.png")


if __name__ == "__main__":
    main()
    print("icons generated")
