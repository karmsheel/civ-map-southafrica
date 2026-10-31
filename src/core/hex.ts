/**
 * Hex-grid mathematics.
 *
 * Pointy-top hexes with odd-row offset coordinates (the layout Civilization V
 * and VI use). All sizes are in metres, measured in the local projection from
 * `geo.ts`. World coordinates grow east (+x) and south (+y).
 *
 *   width  = √3 · R          (centre to centre horizontally)
 *   height = 2  · R          (centre to centre vertically is 1.5 · R)
 */

import type { Point } from './geo.ts';

export const SQRT3 = Math.sqrt(3);

export interface HexCoord {
  col: number;
  row: number;
}

export interface AxialCoord {
  q: number;
  r: number;
}

export interface HexLayout {
  /** Circumradius (centre → vertex) in metres. */
  radius: number;
  /** Horizontal distance between neighbouring centres. */
  width: number;
  /** Vertical distance between neighbouring row centres. */
  rowStep: number;
  /** Full bounding-box height of one hex. */
  height: number;
}

export function createLayout(radius: number): HexLayout {
  return {
    radius,
    width: SQRT3 * radius,
    rowStep: 1.5 * radius,
    height: 2 * radius,
  };
}

export function hexKey(col: number, row: number): string {
  return `${col},${row}`;
}

export function parseHexKey(key: string): HexCoord {
  const [col, row] = key.split(',').map(Number);
  return { col, row };
}

/** Centre of an offset hex in world metres. */
export function hexCenter(layout: HexLayout, col: number, row: number): Point {
  return {
    x: layout.width * (col + (row & 1) * 0.5),
    y: layout.rowStep * row,
  };
}

/**
 * World metres → the offset hex containing that point.
 *
 * The inverse of `hexCenter` is expressed in axial coordinates
 * (x = √3·R·(q + r/2), y = 1.5·R·r), then cube-rounded. Rounding offset
 * col/row independently is wrong: it picks the wrong hex in the triangular
 * regions near the top and bottom vertices of each hex.
 */
export function worldToHex(layout: HexLayout, x: number, y: number): HexCoord {
  const r = y / layout.rowStep;
  const q = x / layout.width - r / 2;
  return axialToOffset(axialRound({ q, r }));
}

/**
 * Nearest hex centre to a point. After cube rounding this is the same hex as
 * `worldToHex`, kept as a separate name for call sites that read more clearly.
 */
export function worldToHexRounded(layout: HexLayout, x: number, y: number): HexCoord {
  return worldToHex(layout, x, y);
}

export function offsetToAxial(hex: HexCoord): AxialCoord {
  return {
    q: hex.col - ((hex.row - (hex.row & 1)) / 2),
    r: hex.row,
  };
}

export function axialToOffset(axial: AxialCoord): HexCoord {
  return {
    col: axial.q + (axial.r - (axial.r & 1)) / 2,
    row: axial.r,
  };
}

export function axialRound(axial: AxialCoord): AxialCoord {
  const x = axial.q;
  const z = axial.r;
  const y = -x - z;
  let rx = Math.round(x);
  let ry = Math.round(y);
  let rz = Math.round(z);

  const dx = Math.abs(rx - x);
  const dy = Math.abs(ry - y);
  const dz = Math.abs(rz - z);

  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;

  return { q: rx, r: rz };
}

/** Six neighbours of a hex, in offset coordinates. */
const AXIAL_DIRECTIONS: AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function hexNeighbors(hex: HexCoord): HexCoord[] {
  const axial = offsetToAxial(hex);
  return AXIAL_DIRECTIONS.map((d) =>
    axialToOffset({ q: axial.q + d.q, r: axial.r + d.r }),
  );
}

export function hexDistance(a: HexCoord, b: HexCoord): number {
  const ca = offsetToAxial(a);
  const cb = offsetToAxial(b);
  const dq = ca.q - cb.q;
  const dr = ca.r - cb.r;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

/** The six corner points of a hex, in world metres (pointy-top). */
export function hexCorners(layout: HexLayout, col: number, row: number): Point[] {
  const c = hexCenter(layout, col, row);
  const pts: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push({
      x: c.x + layout.radius * Math.cos(angle),
      y: c.y + layout.radius * Math.sin(angle),
    });
  }
  return pts;
}

/** Hex ring at distance `range` around a centre hex (offset coordinates). */
export function hexRing(center: HexCoord, range: number): HexCoord[] {
  if (range <= 0) return [center];
  const c = offsetToAxial(center);
  const results: HexCoord[] = [];
  const dirs = AXIAL_DIRECTIONS;
  let hex: AxialCoord = { q: c.q + dirs[4].q * range, r: c.r + dirs[4].r * range };
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < range; j++) {
      results.push(axialToOffset(hex));
      hex = { q: hex.q + dirs[i].q, r: hex.r + dirs[i].r };
    }
  }
  return results;
}

/** All hexes within `range` of the centre (inclusive). */
export function hexSpiral(center: HexCoord, range: number): HexCoord[] {
  const out: HexCoord[] = [];
  for (let r = 0; r <= range; r++) out.push(...hexRing(center, r));
  return out;
}
