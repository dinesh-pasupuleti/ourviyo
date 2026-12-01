#!/usr/bin/env python3
"""Generates the original Ourviyo mark PNGs (no dependencies): a ring (the circle of friends) holding a half sun on a
horizon (the 8 AM reveal). Colors come from the First Light palette (src/constants/palette.ts).
  python3 -I scripts/make-brand-assets.py
Writes assets/images/{icon,splash-icon,splash-icon-dark,android-icon-foreground,android-icon-monochrome}.png"""
import math, os, struct, zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "images")
SIZE, SS = 1024, 2  # output size, supersampling per axis


def hexc(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def png(path, w, h, px):
    raw = b"".join(b"\x00" + bytes(px[y * w * 4:(y + 1) * w * 4]) for y in range(h))
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def render(path, bg, ring, sun, scale=1.0, mono=False):
    """bg: RGB or None (transparent). scale shrinks the mark around the center (adaptive-icon safe zone)."""
    px = bytearray(SIZE * SIZE * 4)
    for y in range(SIZE):
        for x in range(SIZE):
            acc = [0.0, 0.0, 0.0, 0.0]
            for sy in range(SS):
                for sx in range(SS):
                    u = ((x + (sx + 0.5) / SS) / SIZE - 0.5) / scale + 0.5
                    v = ((y + (sy + 0.5) / SS) / SIZE - 0.5) / scale + 0.5
                    d = math.hypot(u - 0.5, v - 0.5)
                    col = None
                    if 0.30 <= d <= 0.37:
                        col = ring                                           # ring
                    elif d < 0.30:
                        if 0.60 <= v <= 0.612 and 0.30 <= u <= 0.70:
                            col = ring                                       # horizon line
                        elif v < 0.60 and math.hypot(u - 0.5, v - 0.60) <= 0.15:
                            col = sun                                        # half sun above the horizon
                    if col is None and bg is not None:
                        col = bg
                    if col is not None:
                        a = 1.0
                        acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]; acc[3] += a
            n = SS * SS
            i = (y * SIZE + x) * 4
            if acc[3] > 0:
                px[i] = round(acc[0] / acc[3]); px[i + 1] = round(acc[1] / acc[3]); px[i + 2] = round(acc[2] / acc[3]); px[i + 3] = round(255 * acc[3] / n)
    png(path, SIZE, SIZE, px)


ink = hexc("#000000")
render(os.path.join(OUT, "icon.png"), hexc("#FBF6EF"), hexc("#B4492B"), hexc("#E8A33D"))
render(os.path.join(OUT, "splash-icon.png"), None, hexc("#B4492B"), hexc("#E8A33D"))
render(os.path.join(OUT, "splash-icon-dark.png"), None, hexc("#F08A61"), hexc("#F2B95C"))
render(os.path.join(OUT, "android-icon-foreground.png"), None, hexc("#B4492B"), hexc("#E8A33D"), scale=0.62)
render(os.path.join(OUT, "android-icon-monochrome.png"), None, ink, ink, scale=0.62)
print("ok")
