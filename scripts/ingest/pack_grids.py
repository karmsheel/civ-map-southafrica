#!/usr/bin/env python3
"""Pack elev.bin + mask.bin into compressed binary packs for fast web delivery.

Produces two hex-agnostic fact packs under public/data/sa/:
  grid.pack         Full 0.01° grid (lossless mask + delta-shuffled int16 elev, gzipped)
  grid-coarse.pack  5× downsampled 0.05° grid for instant initial boot at 25 km

Binary format (inside gzip stream):
  4 bytes  magic: b"SAGR"
  1 byte   version: 1
  1 byte   stride: 1 (full) or 5 (coarse)
  2 bytes  uint16 LE cols
  2 bytes  uint16 LE rows
  2 bytes  reserved (0)
  N bytes  mask (uint8[cols * rows])
  N bytes  delta-encoded elevation low bytes
  N bytes  delta-encoded elevation high bytes

Named .pack (not .gz) so static CDNs never double-compress or transparently
strip gzip headers inconsistently; the browser decompresses via DecompressionStream.
"""

from __future__ import annotations

import gzip
import json
import os
import struct

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "public", "data", "sa")
MAGIC = b"SAGR"
VERSION = 1


def encode_pack(cols: int, rows: int, stride: int, mask: bytes, elev: tuple[int, ...]) -> bytes:
    n = cols * rows
    if len(mask) != n or len(elev) != n:
        raise ValueError(f"size mismatch: expected {n}, got mask={len(mask)} elev={len(elev)}")
    lo = bytearray(n)
    hi = bytearray(n)
    prev = 0
    for i, v in enumerate(elev):
        d = (v - prev) & 0xFFFF
        prev = v
        lo[i] = d & 0xFF
        hi[i] = (d >> 8) & 0xFF
    header = struct.pack("<4sBBHHH", MAGIC, VERSION, stride, cols, rows, 0)
    raw = header + mask + bytes(lo) + bytes(hi)
    return gzip.compress(raw, compresslevel=9, mtime=0)


def downsample(
    cols: int, rows: int, mask: bytes, elev: tuple[int, ...], stride: int
) -> tuple[int, int, bytes, tuple[int, ...]]:
    sc = cols // stride
    sr = rows // stride
    half = stride // 2
    sub_mask = bytearray(sc * sr)
    sub_elev = [0] * (sc * sr)
    idx = 0
    for r in range(sr):
        src_row = (r * stride + half) * cols
        for c in range(sc):
            src = src_row + c * stride + half
            sub_mask[idx] = mask[src]
            sub_elev[idx] = elev[src]
            idx += 1
    return sc, sr, bytes(sub_mask), tuple(sub_elev)


def pack_all(out_dir: str = OUT_DIR) -> None:
    meta = json.load(open(os.path.join(out_dir, "facts.json"), encoding="utf-8"))
    cols = int(meta["grid"]["cols"])
    rows = int(meta["grid"]["rows"])
    mask = open(os.path.join(out_dir, "mask.bin"), "rb").read()
    elev_raw = open(os.path.join(out_dir, "elev.bin"), "rb").read()
    elev = struct.unpack(f"<{cols * rows}h", elev_raw)

    full_pack = encode_pack(cols, rows, 1, mask, elev)
    full_path = os.path.join(out_dir, "grid.pack")
    with open(full_path, "wb") as fh:
        fh.write(full_pack)

    sc, sr, sub_mask, sub_elev = downsample(cols, rows, mask, elev, 5)
    coarse_pack = encode_pack(sc, sr, 5, sub_mask, sub_elev)
    coarse_path = os.path.join(out_dir, "grid-coarse.pack")
    with open(coarse_path, "wb") as fh:
        fh.write(coarse_pack)

    raw_total = len(mask) + len(elev_raw)
    print(
        f"packed {out_dir}: raw={raw_total/1024:.1f} KB -> "
        f"grid.pack={len(full_pack)/1024:.1f} KB, "
        f"grid-coarse.pack={len(coarse_pack)/1024:.1f} KB"
    )


if __name__ == "__main__":
    pack_all()
