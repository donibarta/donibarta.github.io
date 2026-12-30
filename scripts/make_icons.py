#!/usr/bin/env python3
"""Bikin ikon PWA "Motion Klip" tanpa pustaka luar (cuma stdlib).

Pakai: python3 scripts/make_icons.py <folder_tujuan>

Menghasilkan:
  icon-192.png            ikon biasa (any) 192x192
  icon-512.png            ikon biasa (any) 512x512
  icon-maskable-512.png   ikon maskable (glyph lebih kecil, aman di dalam safe zone)
  icon-maskable-192.png
  apple-touch-icon.png    180x180
  favicon-32.png          32x32

Desain: latar hijau-teal bergradasi, kartu putih membulat dengan segitiga "play" di tengah.
Semua gambar dihitung per piksel lalu ditulis sebagai PNG RGBA (zlib stdlib).
"""
import math
import os
import struct
import sys
import zlib


def clamp01(v):
    return 0.0 if v < 0.0 else 1.0 if v > 1.0 else v


def smoothstep(e0, e1, x):
    if e0 == e1:
        return 0.0 if x < e0 else 1.0
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def sd_round_rect(px, py, hx, hy, r):
    """Jarak bertanda ke kotak membulat berpusat di (0,0), setengah ukuran (hx, hy)."""
    qx = abs(px) - hx + r
    qy = abs(py) - hy + r
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - r


def sd_triangle(px, py, ax, ay, bx, by, cx, cy):
    """Jarak bertanda ke segitiga (negatif = di dalam)."""
    # tepi-tepinya
    d = 1e9
    sign_sum = 0.0
    for (x1, y1, x2, y2) in ((ax, ay, bx, by), (bx, by, cx, cy), (cx, cy, ax, ay)):
        ex = x2 - x1
        ey = y2 - y1
        wx = px - x1
        wy = py - y1
        t = clamp01((wx * ex + wy * ey) / (ex * ex + ey * ey))
        dx = wx - ex * t
        dy = wy - ey * t
        d = min(d, dx * dx + dy * dy)
        # winding (cross product) untuk tahu dalam/luar
        cross = ex * wy - ey * wx
        sign_sum += 1.0 if cross > 0 else -1.0
    dist = math.sqrt(d)
    return -dist if abs(sign_sum) >= 3 else dist


def make_png(size, maskable=False):
    S = float(size)
    aa = 1.0 / S  # lebar anti-alias kira-kira 1 piksel
    # glyph: kartu putih + play
    g = 0.70 if maskable else 0.86
    card_hx = 0.285 * S * g
    card_hy = 0.285 * S * g
    card_r = 0.105 * S * g
    # segitiga play (agak ke kanan biar terasa seimbang)
    t_scale = 0.150 * S * g
    tx = 0.030 * S * g
    ax, ay = tx + (-0.78) * t_scale, -0.95 * t_scale
    bx, by = tx + (-0.78) * t_scale, 0.95 * t_scale
    cx, cy = tx + 1.02 * t_scale, 0.0

    # warna gradasi latar: kiri atas #14a88b -> kanan bawah #0a574c
    c1 = (0x14, 0xA8, 0x8B)
    c2 = (0x0A, 0x57, 0x4C)
    # aksen hangat kecil (titik "rec") di kanan bawah kartu, hanya untuk ikon any
    white = (0xFF, 0xFF, 0xFF)

    rows = []
    for j in range(size):
        y = j + 0.5 - S / 2.0
        row = bytearray()
        row.append(0)  # filter type 0
        for i in range(size):
            x = i + 0.5 - S / 2.0
            # gradasi diagonal 0..1
            t = clamp01((x + y) / (2.0 * S) + 0.5)
            r = c1[0] + (c2[0] - c1[0]) * t
            gg = c1[1] + (c2[1] - c1[1]) * t
            b = c1[2] + (c2[2] - c1[2]) * t
            # cahaya lembut di kiri atas
            dist2 = ((x + 0.30 * S) ** 2 + (y + 0.34 * S) ** 2) / (S * S)
            hl = 0.16 * max(0.0, 1.0 - dist2 * 2.2)
            r += (255 - r) * hl
            gg += (255 - gg) * hl
            b += (255 - b) * hl

            # bayangan lembut kartu
            d_card = sd_round_rect(x, y + 0.016 * S, card_hx, card_hy, card_r)
            shadow = (1.0 - smoothstep(-0.015 * S, 0.02 * S, d_card)) * 0.22 * (1.0 - smoothstep(0.0, 0.05 * S, d_card))
            r *= 1.0 - shadow
            gg *= 1.0 - shadow
            b *= 1.0 - shadow

            # kartu putih
            card_a = 1.0 - smoothstep(-aa, aa, d_card)
            # play = lubang di kartu
            d_tri = sd_triangle(x, y, ax, ay, bx, by, cx, cy)
            tri_a = 1.0 - smoothstep(-aa, aa, d_tri)
            white_a = card_a * (1.0 - tri_a)

            r = r + (white[0] - r) * white_a
            gg = gg + (white[1] - gg) * white_a
            b = b + (white[2] - b) * white_a

            row.append(int(clamp01(r / 255.0) * 255.0 + 0.5))
            row.append(int(clamp01(gg / 255.0) * 255.0 + 0.5))
            row.append(int(clamp01(b / 255.0) * 255.0 + 0.5))
            row.append(255)
        rows.append(bytes(row))

    raw = b"".join(rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        c += struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        return c

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw, 9)
    return sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "dist/icons"
    os.makedirs(out, exist_ok=True)
    jobs = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-192.png", 192, True),
        ("icon-maskable-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
        ("favicon-32.png", 32, False),
    ]
    for name, size, maskable in jobs:
        data = make_png(size, maskable)
        with open(os.path.join(out, name), "wb") as f:
            f.write(data)
        print(f"{name}: {size}x{size}, {len(data)} bytes")


if __name__ == "__main__":
    main()
