/**
 * Hex-grid mathematics — unit tests.
 *
 * These tests pin the geometric contract the renderer, classifier and camera
 * all rely on: pointy-top odd-row offset hexes, world coordinates in metres
 * (+x east, +y south), circumradius = centre → vertex.
 */

import { describe, expect, it } from 'vitest';
import {
  SQRT3,
  axialRound,
  axialToOffset,
  createLayout,
  hexCenter,
  hexCorners,
  hexDistance,
  hexKey,
  hexNeighbors,
  hexRing,
  hexSpiral,
  offsetToAxial,
  parseHexKey,
  worldToHex,
  worldToHexRounded,
} from '../src/core/hex.ts';
import type { HexCoord } from '../src/core/hex.ts';

const R = 130;
const layout = createLayout(R);

/** Deterministic PRNG so failures are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(0xc1c1);

describe('layout', () => {
  it('uses the pointy-top proportions', () => {
    expect(layout.radius).toBe(R);
    expect(layout.width).toBeCloseTo(SQRT3 * R, 9);
    expect(layout.rowStep).toBeCloseTo(1.5 * R, 9);
    expect(layout.height).toBeCloseTo(2 * R, 9);
  });

  it('rejects a zero/negative radius by producing a degenerate layout rather than NaN', () => {
    const degenerate = createLayout(0);
    expect(degenerate.width).toBe(0);
    expect(Number.isNaN(degenerate.width)).toBe(false);
  });
});

describe('hex keys', () => {
  it('round-trips col,row through the string key', () => {
    for (const hex of [
      { col: 0, row: 0 },
      { col: 3, row: 7 },
      { col: -2, row: 5 },
      { col: 41, row: -3 },
    ]) {
      expect(parseHexKey(hexKey(hex.col, hex.row))).toEqual(hex);
    }
  });
});

describe('offset ↔ axial conversion', () => {
  it('round-trips every hex in a large window', () => {
    for (let row = -8; row <= 8; row++) {
      for (let col = -8; col <= 8; col++) {
        expect(axialToOffset(offsetToAxial({ col, row }))).toEqual({ col, row });
      }
    }
  });

  it('satisfies the odd-row offset invariant (col = q + (r - (r & 1)) / 2)', () => {
    for (let row = -5; row <= 5; row++) {
      for (let col = -5; col <= 5; col++) {
        const { q, r } = offsetToAxial({ col, row });
        expect(r).toBe(row);
        expect(q).toBe(col - (row - (row & 1)) / 2);
      }
    }
  });

  it('keeps every neighbour at axial distance 1', () => {
    const centre: HexCoord = { col: 6, row: 4 };
    for (const n of hexNeighbors(centre)) {
      expect(hexDistance(centre, n)).toBe(1);
    }
  });
});

describe('axialRound', () => {
  it('rounds a fractional axial coordinate to its nearest legal hex', () => {
    const cubeDist = (a: { q: number; r: number }, b: { q: number; r: number }): number => {
      const dq = a.q - b.q;
      const dr = a.r - b.r;
      return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
    };
    for (let i = 0; i < 200; i++) {
      const axial = { q: rand() * 20 - 10, r: rand() * 20 - 10 };
      const rounded = axialRound(axial);
      expect(Number.isInteger(rounded.q)).toBe(true);
      expect(Number.isInteger(rounded.r)).toBe(true);
      // Brute-force the nearest integer axial hex among the four candidates and
      // require the rounding helper to agree with it.
      let best: { q: number; r: number } | null = null;
      let bestDist = Infinity;
      for (const q of [Math.floor(axial.q), Math.ceil(axial.q)]) {
        for (const r of [Math.floor(axial.r), Math.ceil(axial.r)]) {
          const d = cubeDist({ q, r }, axial);
          if (d < bestDist) {
            bestDist = d;
            best = { q, r };
          }
        }
      }
      expect(rounded.q + 0).toBe(best!.q + 0);
      expect(rounded.r + 0).toBe(best!.r + 0);
    }
  });
});

describe('world ↔ hex', () => {
  it('returns the original hex for its centre', () => {
    for (let row = 0; row < 30; row++) {
      for (let col = 0; col < 30; col++) {
        const c = hexCenter(layout, col, row);
        expect(worldToHex(layout, c.x, c.y)).toEqual({ col, row });
        expect(worldToHexRounded(layout, c.x, c.y)).toEqual({ col, row });
      }
    }
  });

  it('round-trips random points in world space back to the hex containing them', () => {
    // High N on purpose: the naive offset-rounding implementation that used to
    // live in worldToHex was only wrong for ~8% of points, near hex vertices.
    for (let i = 0; i < 2_000; i++) {
      const x = rand() * 8000 - 4000;
      const y = rand() * 8000 - 4000;
      const hex = worldToHex(layout, x, y);
      const c = hexCenter(layout, hex.col, hex.row);
      // Every point inside a hex is at most the circumradius from its centre.
      expect(Math.hypot(c.x - x, c.y - y)).toBeLessThanOrEqual(R + 1e-6);
      // The point must be in the Voronoi cell of that centre: brute-force the
      // nearest centre over the 5×5 neighbourhood and require it to agree.
      let nearest = hex;
      let nearestDist = Infinity;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const candidate = { col: hex.col + dc, row: hex.row + dr };
          const cc = hexCenter(layout, candidate.col, candidate.row);
          const d = Math.hypot(cc.x - x, cc.y - y);
          if (d < nearestDist - 1e-9) {
            nearestDist = d;
            nearest = candidate;
          }
        }
      }
      expect(hex.col + 0).toBe(nearest.col + 0);
      expect(hex.row + 0).toBe(nearest.row + 0);
      // `worldToHexRounded` is the same lookup under another name.
      expect(worldToHexRounded(layout, x, y)).toEqual(hex);
    }
  });

  it('never returns NaN for finite input', () => {
    for (const [x, y] of [
      [0, 0],
      [-12_345.67, 8_910.11],
      [1e-9, -1e-9],
      [999_999, -999_999],
    ]) {
      const hex = worldToHex(layout, x, y);
      expect(Number.isFinite(hex.col)).toBe(true);
      expect(Number.isFinite(hex.row)).toBe(true);
    }
  });

  it('maps points near a shared hex edge to one of the two adjacent hexes', () => {
    // Midpoint between two horizontally adjacent hex centres is on an edge.
    const a = hexCenter(layout, 4, 4);
    const b = hexCenter(layout, 5, 4);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const got = worldToHex(layout, mid.x, mid.y);
    const key = hexKey(got.col, got.row);
    expect([hexKey(4, 4), hexKey(5, 4)]).toContain(key);
  });
});

describe('hexCenter', () => {
  it('stagger offsets odd rows east by half a width', () => {
    const even = hexCenter(layout, 3, 4);
    const odd = hexCenter(layout, 3, 5);
    expect(odd.x - even.x).toBeCloseTo(layout.width / 2, 9);
    expect(odd.y - even.y).toBeCloseTo(layout.rowStep, 9);
  });
});

describe('hexNeighbors', () => {
  it('returns six unique neighbours, each of which lists the origin', () => {
    const centre: HexCoord = { col: 10, row: 10 };
    const neighbours = hexNeighbors(centre);
    expect(neighbours).toHaveLength(6);
    const keys = new Set(neighbours.map((n) => hexKey(n.col, n.row)));
    expect(keys.size).toBe(6);
    for (const n of neighbours) {
      expect(n).not.toEqual(centre);
      const back = hexNeighbors(n).map((m) => hexKey(m.col, m.row));
      expect(back).toContain(hexKey(centre.col, centre.row));
      // Neighbour symmetry also holds through the distance metric.
      expect(hexDistance(n, centre)).toBe(1);
    }
  });

  it('is symmetric for every hex in a window', () => {
    for (let row = -3; row <= 3; row++) {
      for (let col = -3; col <= 3; col++) {
        for (const n of hexNeighbors({ col, row })) {
          const back = hexNeighbors(n).map((m) => hexKey(m.col, m.row));
          expect(back).toContain(hexKey(col, row));
        }
      }
    }
  });
});

describe('hexDistance', () => {
  it('is zero only for the same hex, and symmetric', () => {
    for (let i = 0; i < 100; i++) {
      const a = { col: Math.floor(rand() * 20), row: Math.floor(rand() * 20) };
      const b = { col: Math.floor(rand() * 20), row: Math.floor(rand() * 20) };
      expect(hexDistance(a, a)).toBe(0);
      expect(hexDistance(a, b)).toBe(hexDistance(b, a));
      if (a.col !== b.col || a.row !== b.row) expect(hexDistance(a, b)).toBeGreaterThan(0);
    }
  });

  it('satisfies the triangle inequality', () => {
    for (let i = 0; i < 100; i++) {
      const a = { col: Math.floor(rand() * 20), row: Math.floor(rand() * 20) };
      const b = { col: Math.floor(rand() * 20), row: Math.floor(rand() * 20) };
      const c = { col: Math.floor(rand() * 20), row: Math.floor(rand() * 20) };
      expect(hexDistance(a, c)).toBeLessThanOrEqual(hexDistance(a, b) + hexDistance(b, c));
    }
  });

  it('agrees with the cube formula max(|dq|, |dr|, |dq+dr|)', () => {
    for (let i = 0; i < 100; i++) {
      const a = { col: Math.floor(rand() * 20) - 10, row: Math.floor(rand() * 20) - 10 };
      const b = { col: Math.floor(rand() * 20) - 10, row: Math.floor(rand() * 20) - 10 };
      const ca = offsetToAxial(a);
      const cb = offsetToAxial(b);
      const dq = ca.q - cb.q;
      const dr = ca.r - cb.r;
      const cube = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
      expect(hexDistance(a, b)).toBe(cube);
    }
  });
});

describe('hexRing', () => {
  it('returns the centre for range 0', () => {
    expect(hexRing({ col: 4, row: 9 }, 0)).toEqual([{ col: 4, row: 9 }]);
  });

  it('returns 6·range unique hexes all exactly `range` away', () => {
    const centre = { col: 7, row: 8 };
    for (const range of [1, 2, 3, 5]) {
      const ring = hexRing(centre, range);
      expect(ring).toHaveLength(6 * range);
      const keys = new Set(ring.map((h) => hexKey(h.col, h.row)));
      expect(keys.size).toBe(ring.length);
      for (const hex of ring) {
        expect(hexDistance(centre, hex)).toBe(range);
      }
    }
  });
});

describe('hexSpiral', () => {
  it('contains 1 + 3·range·(range+1) unique hexes within the range', () => {
    const centre = { col: 5, row: 5 };
    for (const range of [0, 1, 2, 4]) {
      const spiral = hexSpiral(centre, range);
      expect(spiral).toHaveLength(1 + 3 * range * (range + 1));
      const keys = new Set(spiral.map((h) => hexKey(h.col, h.row)));
      expect(keys.size).toBe(spiral.length);
      for (const hex of spiral) {
        expect(hexDistance(centre, hex)).toBeLessThanOrEqual(range);
      }
    }
  });

  it('is exactly the union of the rings', () => {
    const centre = { col: 2, row: 6 };
    const spiralKeys = hexSpiral(centre, 3).map((h) => hexKey(h.col, h.row));
    const ringKeys = [0, 1, 2, 3].flatMap((r) => hexRing(centre, r).map((h) => hexKey(h.col, h.row)));
    expect(new Set(spiralKeys)).toEqual(new Set(ringKeys));
  });
});

describe('hexCorners', () => {
  it('returns six points at the circumradius, ordered consistently', () => {
    const centre = hexCenter(layout, 3, 3);
    const corners = hexCorners(layout, 3, 3);
    expect(corners).toHaveLength(6);
    for (const p of corners) {
      expect(Math.hypot(p.x - centre.x, p.y - centre.y)).toBeCloseTo(R, 6);
    }
    // Pointy-top: the first vertex sits at 30° (east-south-east) and the
    // polygon alternates by 60°; a regular hexagon's side equals its
    // circumradius, so successive vertices must be R apart.
    const side = R;
    for (let i = 0; i < 6; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 6];
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(side, 6);
    }
  });
});
