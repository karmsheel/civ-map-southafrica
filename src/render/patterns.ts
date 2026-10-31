/**
 * Terrain painting — the "Civilization" look of each hex.
 *
 * Everything here is painted into the offscreen terrain cache in *unit hex
 * space*: the context is translated to the tile centre and scaled so that one
 * unit equals the hex circumradius. Glyph coordinates are therefore
 * resolution independent, and `px` (the size of one device pixel in unit
 * space) is only used for stroke widths and detail thresholds.
 *
 * The palette is anchored on `BASE_TERRAIN[*].color` so the canvas always
 * agrees with the legend panel, then enriched with sea depths, surf, sand and
 * vegetation detail that a flat Civ fill never has.
 *
 * Performance note: this function runs for every tile of a cache rebuild
 * (~2 400 tiles), so each painter batches its marks into as few path
 * fills/strokes as possible. No `clip()` and no per-mark gradients in the hot
 * paths — that is the difference between a 700 ms and a ~100 ms rebuild.
 */

import { hexCenter, type HexLayout } from '../core/hex.ts';
import { BASE_TERRAIN } from '../core/terrain.ts';
import type { TileData, WorldModel } from '../core/types.ts';
import {
  SAND_DARK,
  SAND_LIGHT,
  SHALLOW_TURQUOISE,
  mixHex,
  shade,
  withAlpha,
} from './theme.ts';

const TAU = Math.PI * 2;
export const UNIT_HALF_WIDTH = Math.sqrt(3) / 2;

/** Unit-hex corners (pointy top), matching `hexCorners` in core/hex.ts. */
const CORNERS: ReadonlyArray<readonly [number, number]> = [
  [UNIT_HALF_WIDTH, -0.5],
  [UNIT_HALF_WIDTH, 0.5],
  [0, 1],
  [-UNIT_HALF_WIDTH, 0.5],
  [-UNIT_HALF_WIDTH, -0.5],
  [0, -1],
];

/** Axial neighbour directions: E, NE, NW, W, SW, SE. */
const DIR_Q = [1, 1, 0, -1, -1, 0];
const DIR_R = [0, -1, -1, 0, 1, 1];
/**
 * Which hex edge faces each neighbour direction. Edge `e` joins corner `e`
 * and corner `e + 1`, so E = edge 0 (right), NE = edge 5 (top-right), etc.
 */
export const DIR_EDGE = [0, 5, 4, 3, 2, 1];

export interface TerrainPaintOptions {
  world: WorldModel;
  layout: HexLayout;
  /** Device pixels per world metre of the cache being painted. */
  pxPerM: number;
}

/** Neighbouring tile in `dir` (E, NE, NW, W, SW, SE) — allocation free. */
export function neighborAt(
  world: WorldModel,
  col: number,
  row: number,
  dir: number,
): TileData | undefined {
  const q = col - (row >> 1) + DIR_Q[dir];
  const r = row + DIR_R[dir];
  return world.byKey.get(`${q + (r >> 1)},${r}`);
}

/* ------------------------------------------------------------------ *
 * Deterministic pseudo-randomness
 * ------------------------------------------------------------------ */

function seedFor(col: number, row: number, salt: number): number {
  let h =
    Math.imul(col + 101, 0x9e3779b1) ^
    Math.imul(row + 211, 0x85ebca6b) ^
    Math.imul(salt + 1, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

type Rng = () => number;

function rng(seed: number): Rng {
  let a = seed || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ *
 * Small geometry helpers
 * ------------------------------------------------------------------ */

function hexPath(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(CORNERS[0][0], CORNERS[0][1]);
  ctx.lineTo(CORNERS[1][0], CORNERS[1][1]);
  ctx.lineTo(CORNERS[2][0], CORNERS[2][1]);
  ctx.lineTo(CORNERS[3][0], CORNERS[3][1]);
  ctx.lineTo(CORNERS[4][0], CORNERS[4][1]);
  ctx.lineTo(CORNERS[5][0], CORNERS[5][1]);
  ctx.closePath();
}

/** A random point inside the hex, biased towards the middle. */
function scatter(rnd: Rng, spread = 0.72): [number, number] {
  const angle = rnd() * TAU;
  const radius = Math.sqrt(rnd()) * spread;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

interface EdgePoint {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  mx: number;
  my: number;
  /** Inward normal (unit vector pointing at the hex centre). */
  nx: number;
  ny: number;
  /** Perpendicular along the edge (unit vector). */
  tx: number;
  ty: number;
}

function edgeOf(dir: number): EdgePoint {
  const edge = DIR_EDGE[dir];
  const a = CORNERS[edge];
  const b = CORNERS[(edge + 1) % 6];
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const len = Math.hypot(mx, my) || 1;
  return {
    ax: a[0],
    ay: a[1],
    bx: b[0],
    by: b[1],
    mx,
    my,
    nx: -mx / len,
    ny: -my / len,
    tx: my / len,
    ty: -mx / len,
  };
}

/* ------------------------------------------------------------------ *
 * Public entry point
 * ------------------------------------------------------------------ */

/**
 * Paint one hex into the terrain cache. The caller sets up the cache
 * transform (device pixels → world metres) before calling.
 */
export function paintTile(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
): void {
  const radius = opts.layout.radius;
  if (!(radius > 0)) return;
  const px = 1 / (opts.pxPerM * radius); // unit-space size of one device pixel
  const tilePx = radius * opts.pxPerM; // device pixels per hex radius
  const def = BASE_TERRAIN[tile.base];
  const base = def.color;
  const water = tile.water;

  ctx.save();
  ctx.translate(tile.x, tile.y);
  ctx.scale(radius, radius);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const rand = rng(seedFor(tile.col, tile.row, 11));

  // Base fill: a soft vertical gradient, brighter to the north like Civ's
  // global light direction.
  const grad = ctx.createLinearGradient(0, -1, 0, 1);
  grad.addColorStop(0, shade(base, water ? 0.055 : 0.09));
  grad.addColorStop(0.55, base);
  grad.addColorStop(1, shade(base, water ? -0.07 : -0.12));
  hexPath(ctx);
  ctx.fillStyle = grad;
  ctx.fill();

  if (!water) paintCategoricalTint(ctx, tile);

  switch (tile.base) {
    case 'ocean':
      paintOcean(ctx, tile, opts, px, tilePx, rand);
      break;
    case 'coast':
      paintCoast(ctx, tile, opts, px, tilePx, rand);
      break;
    case 'lake':
      paintLake(ctx, tile, opts, px, tilePx, rand);
      break;
    case 'grassland':
      paintGrassland(ctx, px, tilePx, rand);
      break;
    case 'plains':
      paintPlains(ctx, px, tilePx, rand);
      break;
    case 'hills':
      paintHills(ctx, px, tilePx, rand);
      break;
    case 'mountain':
      paintMountain(ctx, px, tilePx, rand);
      break;
  }

  if (!water && tile.river) paintRiver(ctx, px, rand);

  if (tile.feature) paintFeature(ctx, tile, opts, px, tilePx, rand);
  if (tile.improvement !== 'none') paintImprovement(ctx, tile, px, tilePx, rand);

  paintBevel(ctx, water, px);
  ctx.restore();
}

/**
 * A flat colour wash per feature / improvement. At fit zoom this is what
 * makes cane fields read pale, towns read warm grey and forests read dark
 * green before the detail glyphs resolve.
 */
function paintCategoricalTint(ctx: CanvasRenderingContext2D, tile: TileData): void {
  let color: string | null = null;
  let alpha = 0;
  switch (tile.feature) {
    case 'forest':
      color = '#1f4a1a';
      alpha = 0.24;
      break;
    case 'jungle':
      color = '#1b3f16';
      alpha = 0.3;
      break;
    case 'marsh':
      color = '#2c6870';
      alpha = 0.24;
      break;
    case 'floodplain':
      color = '#c9b96a';
      alpha = 0.18;
      break;
    default:
      break;
  }
  switch (tile.improvement) {
    case 'plantation':
      color = '#dcc45c';
      alpha = 0.46;
      break;
    case 'farm':
      color = '#cdb163';
      alpha = 0.32;
      break;
    case 'town':
      color = '#ada08a';
      alpha = 0.5;
      break;
    case 'suburb':
      color = '#ada08a';
      alpha = 0.36;
      break;
    case 'golf':
      color = '#6cbf4a';
      alpha = 0.4;
      break;
    case 'camp':
      color = '#cbb98d';
      alpha = 0.34;
      break;
    default:
      break;
  }
  // Biome warmth: slightly greener grass, warmer dry plains.
  if (!color) {
    switch (tile.base) {
      case 'grassland':
        color = '#4f9438';
        alpha = 0.18;
        break;
      case 'plains':
        color = '#bb9847';
        alpha = 0.14;
        break;
      case 'hills':
        color = '#ab8847';
        alpha = 0.08;
        break;
      default:
        break;
    }
  }
  if (!color) return;
  hexPath(ctx);
  ctx.fillStyle = withAlpha(color, alpha);
  ctx.fill();
}

/* ------------------------------------------------------------------ *
 * Water
 * ------------------------------------------------------------------ */

function wavePath(
  ctx: CanvasRenderingContext2D,
  rand: Rng,
  count: number,
  spread: number,
  lift: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const y = -spread + (i * spread * 2) / count + (rand() - 0.5) * 0.18;
    const x = -0.55 + rand() * 0.5;
    const w = 0.3 + rand() * 0.34;
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + w * 0.5, y - lift, x + w, y);
  }
}

function paintOcean(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  // Slight per-tile tone shift so the ocean is not a uniform field of hexes.
  const tone = rand();
  if (tone < 0.4) {
    hexPath(ctx);
    ctx.fillStyle = 'rgba(226,248,255,0.022)';
    ctx.fill();
  } else if (tone > 0.72) {
    hexPath(ctx);
    ctx.fillStyle = 'rgba(2,14,26,0.05)';
    ctx.fill();
  }

  // Long swell crests, hashed per tile: many hexes are calm, a few carry one
  // long crest. Sparse at fit zoom so the ocean reads as water, not polka dots.
  if (tilePx > 5) {
    const roll = rand();
    const threshold = tilePx < 13 ? 0.62 : 0.42;
    if (roll > threshold) {
      const y = -0.5 + rand() * 1.0;
      const x = -0.62 + rand() * 0.28;
      const w = 0.45 + rand() * 0.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + w * 0.5, y - 0.06 - rand() * 0.04, x + w, y);
      ctx.strokeStyle = `rgba(178,224,234,${(0.1 + rand() * 0.07).toFixed(3)})`;
      ctx.lineWidth = px * (1.3 + rand() * 0.8);
      ctx.stroke();
    }
    if (roll > 0.94) {
      // A longer, flatter swell line crossing the tile.
      const y = -0.45 + rand() * 0.9;
      const x = -0.75 + rand() * 0.25;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + 0.7, y - 0.04, x + 1.45, y - 0.02);
      ctx.strokeStyle = 'rgba(196,232,240,0.13)';
      ctx.lineWidth = px * 1.8;
      ctx.stroke();
    }
  }

  if (tilePx > 13 && rand() > 0.8) {
    // Occasional whitecap sparkle.
    ctx.beginPath();
    const [cx, cy] = scatter(rand, 0.62);
    ctx.moveTo(cx + 0.022, cy);
    ctx.arc(cx, cy, 0.022, 0, TAU);
    ctx.fillStyle = 'rgba(236,251,253,0.16)';
    ctx.fill();
  }

  paintWaterEdges(ctx, tile, opts, px, 1, 'ocean', tilePx, rand);
}

function paintCoast(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  // Reef / sandbank blotches — batched into one soft fill.
  if (tilePx > 6) {
    ctx.beginPath();
    const banks = tilePx < 9 ? 2 : 4;
    for (let i = 0; i < banks; i++) {
      const [x, y] = scatter(rand, 0.58);
      const rx = 0.1 + rand() * 0.2;
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, rx * 0.62, rand() * TAU, 0, TAU);
    }
    ctx.fillStyle = 'rgba(112,206,210,0.13)';
    ctx.fill();
  }

  if (tilePx > 5 && rand() > 0.3) {
    wavePath(ctx, rand, tilePx < 9 ? 1 : rand() > 0.5 ? 3 : 2, 0.55, 0.1);
    ctx.strokeStyle = 'rgba(224,248,250,0.2)';
    ctx.lineWidth = px * 1.4;
    ctx.stroke();
  }

  paintWaterEdges(ctx, tile, opts, px, 1.35, 'coast', tilePx, rand);
}

function paintLake(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  wavePath(ctx, rand, tilePx < 9 ? 2 : 3, 0.6, 0.05);
  ctx.strokeStyle = 'rgba(214,246,250,0.2)';
  ctx.lineWidth = px * 1.1;
  ctx.stroke();

  paintWaterEdges(ctx, tile, opts, px, 0.8, 'lake', tilePx, rand);
}

/**
 * Shared shoreline treatment: turquoise shallows and white surf along every
 * edge that faces land. Surf is what makes the KZN coast read instantly.
 * All edges of a tile are batched into a handful of fills/strokes.
 */
function paintWaterEdges(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  strength: number,
  kind: 'ocean' | 'coast' | 'lake',
  tilePx: number,
  rand: Rng,
): void {
  let shallowPath: Path2D | null = null;
  let foamStrongPath: Path2D | null = null;
  let foamSoftPath: Path2D | null = null;
  let lipPath: Path2D | null = null;

  for (let dir = 0; dir < 6; dir++) {
    const n = neighborAt(opts.world, tile.col, tile.row, dir);
    if (!n || n.water) continue;
    const e = edgeOf(dir);

    shallowPath ??= new Path2D();
    shallowPath.moveTo(e.ax, e.ay);
    shallowPath.lineTo(e.bx, e.by);
    shallowPath.lineTo(e.bx * 0.55, e.by * 0.55);
    shallowPath.lineTo(e.ax * 0.55, e.ay * 0.55);
    shallowPath.closePath();

    const bands = tilePx < 9 ? 1 : 3;
    for (let band = 0; band < bands; band++) {
      const off = 0.025 + band * 0.085;
      const wiggle = (rand() - 0.5) * 0.24;
      const cxp = e.mx + e.nx * off + e.tx * wiggle;
      const cyp = e.my + e.ny * off + e.ty * wiggle;
      if (band === 0) {
        foamStrongPath ??= new Path2D();
        foamStrongPath.moveTo(e.ax + e.nx * off, e.ay + e.ny * off);
        foamStrongPath.quadraticCurveTo(cxp, cyp, e.bx + e.nx * off, e.by + e.ny * off);
      } else {
        foamSoftPath ??= new Path2D();
        foamSoftPath.moveTo(e.ax + e.nx * off, e.ay + e.ny * off);
        foamSoftPath.quadraticCurveTo(cxp, cyp, e.bx + e.nx * off, e.by + e.ny * off);
      }
    }

    if (kind === 'coast') {
      lipPath ??= new Path2D();
      lipPath.moveTo(e.ax, e.ay);
      lipPath.lineTo(e.bx, e.by);
    }
  }

  if (!shallowPath) return;

  const shallowAlpha = kind === 'ocean' ? 0.28 : kind === 'coast' ? 0.34 : 0.18;
  ctx.fillStyle = withAlpha(SHALLOW_TURQUOISE, shallowAlpha * strength);
  ctx.fill(shallowPath);

  if (foamStrongPath) {
    ctx.strokeStyle = `rgba(243,251,253,${(0.55 * strength).toFixed(3)})`;
    ctx.lineWidth = px * 2.5;
    ctx.stroke(foamStrongPath);
  }
  if (foamSoftPath) {
    ctx.strokeStyle = `rgba(243,251,253,${(0.22 * strength).toFixed(3)})`;
    ctx.lineWidth = px * 1.8;
    ctx.stroke(foamSoftPath);
  }
  if (lipPath) {
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = px * 1.1;
    ctx.stroke(lipPath);
  }
}

/* ------------------------------------------------------------------ *
 * Land base terrain
 * ------------------------------------------------------------------ */

function paintGrassland(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const base = BASE_TERRAIN.grassland.color;
  if (tilePx < 5) return;

  // Mottling: two soft washes, one path each.
  const blobs = tilePx < 11 ? 5 : 10;
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < blobs; i += 2) {
      const [x, y] = scatter(rand, 0.82);
      const rx = 0.1 + rand() * 0.22;
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, rx * (0.5 + rand() * 0.4), rand() * TAU, 0, TAU);
    }
    ctx.fillStyle = withAlpha(shade(base, group === 0 ? 0.16 : -0.14), 0.2);
    ctx.fill();
  }

  // Dry-grass tufts: batched into a dark and a light stroke.
  const tufts = tilePx < 10 ? 7 : 14;
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < tufts; i += 2) {
      const [x, y] = scatter(rand, 0.68);
      const h = 0.05 + rand() * 0.07;
      ctx.moveTo(x, y + h);
      ctx.lineTo(x - h * 0.5, y - h * 0.4);
      ctx.moveTo(x, y + h);
      ctx.lineTo(x, y - h * 0.75);
      ctx.moveTo(x, y + h);
      ctx.lineTo(x + h * 0.55, y - h * 0.35);
    }
    ctx.strokeStyle = withAlpha(group === 0 ? '#41592a' : '#a8c06a', 0.55);
    ctx.lineWidth = px;
    ctx.stroke();
  }

  // A few pale wildflowers.
  if (tilePx > 13) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const [x, y] = scatter(rand, 0.62);
      ctx.moveTo(x + 0.022, y);
      ctx.arc(x, y, 0.022, 0, TAU);
    }
    ctx.fillStyle = 'rgba(242,235,168,0.5)';
    ctx.fill();
  }
}

function paintPlains(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const base = BASE_TERRAIN.plains.color;
  if (tilePx < 5) return;

  const patches = tilePx < 11 ? 4 : 8;
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < patches; i += 2) {
      const [x, y] = scatter(rand, 0.8);
      const rx = 0.12 + rand() * 0.2;
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, rx * 0.6, rand() * TAU, 0, TAU);
    }
    ctx.fillStyle = withAlpha(shade(base, group === 0 ? 0.14 : -0.1), 0.22);
    ctx.fill();
  }

  const dashes = tilePx < 10 ? 9 : 18;
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < dashes; i += 2) {
      const [x, y] = scatter(rand, 0.72);
      const len = 0.05 + rand() * 0.08;
      const lean = 0.3 + rand() * 0.4;
      ctx.moveTo(x, y);
      ctx.lineTo(x + len * lean, y - len);
    }
    ctx.strokeStyle = withAlpha(group === 0 ? '#7e6f3c' : '#d3c383', 0.55);
    ctx.lineWidth = px;
    ctx.stroke();
  }

  if (tilePx > 12) {
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const [x, y] = scatter(rand, 0.66);
      const r = 0.026 + rand() * 0.02;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fillStyle = 'rgba(80,72,50,0.32)';
    ctx.fill();
  }
}

function paintHills(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const base = BASE_TERRAIN.hills.color;

  // Rolling mounds with a warm light from the north-west.
  const mounds = tilePx < 9 ? 2 : 3;
  const moundData: Array<[number, number, number, number]> = [];

  ctx.beginPath();
  for (let i = 0; i < mounds; i++) {
    const cx = -0.42 + i * 0.42 + (rand() - 0.5) * 0.12;
    const cy = 0.2 - i * 0.15 + (rand() - 0.5) * 0.12;
    const rx = 0.3 + rand() * 0.12;
    const ry = 0.24 + rand() * 0.09;
    moundData.push([cx, cy, rx, ry]);
    ctx.moveTo(cx + rx + 0.05, cy + 0.11);
    ctx.ellipse(cx + 0.05, cy + 0.11, rx, ry * 0.82, 0, 0, TAU);
  }
  ctx.fillStyle = 'rgba(44,38,18,0.2)';
  ctx.fill();

  for (const [cx, cy, rx, ry] of moundData) {
    const g = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx * 0.4, cy + ry);
    g.addColorStop(0, shade(base, 0.22));
    g.addColorStop(0.55, shade(base, 0.02));
    g.addColorStop(1, shade(base, -0.22));
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    ctx.fillStyle = g;
    ctx.fill();
  }

  ctx.beginPath();
  for (const [cx, cy, rx, ry] of moundData) {
    ctx.ellipse(cx, cy, rx, ry, 0, Math.PI * 0.95, Math.PI * 1.85);
  }
  ctx.strokeStyle = 'rgba(250,244,214,0.28)';
  ctx.lineWidth = px * 1.2;
  ctx.stroke();

  if (tilePx > 11) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const [x, y] = scatter(rand, 0.72);
      ctx.moveTo(x + 0.018, y);
      ctx.arc(x, y, 0.018, 0, TAU);
    }
    ctx.fillStyle = 'rgba(60,50,24,0.28)';
    ctx.fill();
  }
}

function paintMountain(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const base = BASE_TERRAIN.mountain.color;
  const peaks = tilePx < 9 ? 1 : 2;
  for (let i = 0; i < peaks; i++) {
    const cx = -0.18 + i * 0.4 + (rand() - 0.5) * 0.15;
    const cy = 0.16 + (rand() - 0.5) * 0.1;
    const h = 0.62 + rand() * 0.16;
    const w = 0.34 + rand() * 0.14;
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx - w, cy + h * 0.55);
    ctx.lineTo(cx + w * 0.1, cy + h * 0.35);
    ctx.closePath();
    ctx.fillStyle = shade(base, 0.28);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + w, cy + h * 0.55);
    ctx.lineTo(cx + w * 0.1, cy + h * 0.35);
    ctx.closePath();
    ctx.fillStyle = shade(base, -0.3);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx - w * 0.3, cy - h * 0.58);
    ctx.lineTo(cx + w * 0.26, cy - h * 0.62);
    ctx.closePath();
    ctx.fillStyle = 'rgba(244,246,240,0.75)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + w * 0.1, cy + h * 0.35);
    ctx.strokeStyle = 'rgba(30,30,26,0.5)';
    ctx.lineWidth = px * 1.2;
    ctx.stroke();
  }
}

function paintRiver(ctx: CanvasRenderingContext2D, px: number, rand: Rng): void {
  const entry = Math.floor(rand() * 6);
  const exit = (entry + 3) % 6;
  const a = CORNERS[entry];
  const b = CORNERS[exit];
  const bend = (rand() - 0.5) * 0.5;

  const path = new Path2D();
  path.moveTo(a[0], a[1]);
  path.quadraticCurveTo(bend, -bend * 0.7, b[0], b[1]);

  ctx.strokeStyle = 'rgba(24,74,86,0.5)';
  ctx.lineWidth = px * 9;
  ctx.stroke(path);
  ctx.strokeStyle = '#4f9db0';
  ctx.lineWidth = px * 6;
  ctx.stroke(path);
  ctx.strokeStyle = 'rgba(190,240,246,0.4)';
  ctx.lineWidth = px * 2;
  ctx.stroke(path);
}

/* ------------------------------------------------------------------ *
 * Natural features
 * ------------------------------------------------------------------ */

function paintFeature(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  switch (tile.feature) {
    case 'forest':
      paintForest(ctx, px, tilePx, rand, false);
      break;
    case 'jungle':
      paintForest(ctx, px, tilePx, rand, true);
      break;
    case 'marsh':
      paintMarsh(ctx, px, tilePx, rand);
      break;
    case 'floodplain':
      paintFloodplain(ctx, px, tilePx, rand);
      break;
    case 'beach':
      paintBeach(ctx, tile, opts, px, tilePx, rand);
      break;
    default:
      break;
  }
}

function paintForest(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
  thicket: boolean,
): void {
  if (tilePx < 5) return;
  const canopyDark = thicket ? '#1c3f18' : '#24501f';
  const canopyMid = thicket ? '#2d6425' : '#326c27';
  const canopyLight = thicket ? '#3f7a30' : '#4f9438';
  const trees = tilePx < 9 ? 4 : 6 + Math.floor(rand() * 3);
  const tx: number[] = [];
  const ty: number[] = [];
  const ts: number[] = [];
  for (let i = 0; i < trees; i++) {
    const [x, y] = scatter(rand, thicket ? 0.62 : 0.55);
    tx.push(x);
    ty.push(y);
    ts.push((thicket ? 0.2 : 0.17) + rand() * 0.09);
  }

  // Ground shadows.
  ctx.beginPath();
  for (let i = 0; i < trees; i++) {
    const s = ts[i];
    ctx.moveTo(tx[i] + s * 0.2 + s * 1.05, ty[i] + s * 0.55);
    ctx.ellipse(tx[i] + s * 0.2, ty[i] + s * 0.55, s * 1.05, s * 0.5, 0, 0, TAU);
  }
  ctx.fillStyle = 'rgba(18,30,14,0.26)';
  ctx.fill();

  // Trunks.
  ctx.beginPath();
  for (let i = 0; i < trees; i++) {
    ctx.moveTo(tx[i], ty[i] + ts[i] * 0.55);
    ctx.lineTo(tx[i], ty[i] + ts[i] * 0.05);
  }
  ctx.strokeStyle = '#43301d';
  ctx.lineWidth = px * 1.4;
  ctx.stroke();

  // Three flat canopy layers.
  ctx.beginPath();
  for (let i = 0; i < trees; i++) {
    const s = ts[i];
    ctx.moveTo(tx[i] + s * 0.95, ty[i] - s * 0.1);
    ctx.arc(tx[i], ty[i] - s * 0.1, s * 0.95, 0, TAU);
  }
  ctx.fillStyle = canopyDark;
  ctx.fill();
  ctx.beginPath();
  for (let i = 0; i < trees; i++) {
    const s = ts[i];
    ctx.moveTo(tx[i] - s * 0.2 + s * 0.68, ty[i] - s * 0.32);
    ctx.arc(tx[i] - s * 0.2, ty[i] - s * 0.32, s * 0.68, 0, TAU);
  }
  ctx.fillStyle = canopyMid;
  ctx.fill();
  ctx.beginPath();
  for (let i = 0; i < trees; i++) {
    const s = ts[i];
    ctx.moveTo(tx[i] - s * 0.32 + s * 0.38, ty[i] - s * 0.48);
    ctx.arc(tx[i] - s * 0.32, ty[i] - s * 0.48, s * 0.38, 0, TAU);
  }
  ctx.fillStyle = canopyLight;
  ctx.fill();

  if (thicket && tilePx > 11) {
    ctx.beginPath();
    for (let i = 0; i < trees; i++) {
      const s = ts[i];
      ctx.moveTo(tx[i] - s, ty[i] + s * 0.3);
      ctx.quadraticCurveTo(tx[i], ty[i] - s * 0.6, tx[i] + s * 0.8, ty[i] + s * 0.2);
    }
    ctx.strokeStyle = 'rgba(150,180,96,0.32)';
    ctx.lineWidth = px * 0.9;
    ctx.stroke();
  }
}

function paintMarsh(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  if (tilePx < 5) return;
  const pools = tilePx < 10 ? 2 : 3;
  const poolData: Array<[number, number, number]> = [];
  for (let i = 0; i < pools; i++) {
    const [x, y] = scatter(rand, 0.55);
    poolData.push([x, y, 0.12 + rand() * 0.16]);
  }

  ctx.beginPath();
  for (const [x, y, rx] of poolData) {
    ctx.moveTo(x + rx, y);
    ctx.ellipse(x, y, rx, rx * 0.55, 0, 0, TAU);
  }
  ctx.fillStyle = 'rgba(46,104,112,0.8)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,60,68,0.45)';
  ctx.lineWidth = px;
  ctx.stroke();

  ctx.beginPath();
  for (const [x, y, rx] of poolData) {
    ctx.moveTo(x - rx * 0.15 + rx * 0.55, y - rx * 0.12);
    ctx.ellipse(x - rx * 0.15, y - rx * 0.12, rx * 0.55, rx * 0.22, 0, 0, TAU);
  }
  ctx.fillStyle = 'rgba(180,232,236,0.28)';
  ctx.fill();

  // Reeds: two batched strokes + seed heads.
  const reeds = tilePx < 10 ? 5 : 9;
  const reedData: Array<[number, number, number]> = [];
  for (let i = 0; i < reeds; i++) {
    const [x, y] = scatter(rand, 0.7);
    reedData.push([x, y, 0.09 + rand() * 0.1]);
  }
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < reeds; i += 2) {
      const [x, y, h] = reedData[i];
      for (let blade = -1; blade <= 1; blade++) {
        ctx.moveTo(x + blade * 0.02, y + h * 0.4);
        ctx.quadraticCurveTo(x + blade * 0.06, y - h * 0.2, x + blade * 0.11, y - h);
      }
    }
    ctx.strokeStyle = group === 0 ? '#5f7433' : '#93a24f';
    ctx.lineWidth = px * 1.1;
    ctx.stroke();
  }

  ctx.beginPath();
  for (const [x, y, h] of reedData) {
    ctx.moveTo(x + 0.038, y - h);
    ctx.ellipse(x + 0.02, y - h, 0.018, 0.04, 0, 0, TAU);
  }
  ctx.fillStyle = '#6b4a24';
  ctx.fill();
}

function paintFloodplain(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  if (tilePx < 5) return;
  const rills = tilePx < 10 ? 2 : 4;
  ctx.beginPath();
  for (let i = 0; i < rills; i++) {
    const y = -0.4 + i * 0.26 + (rand() - 0.5) * 0.12;
    const x = -0.6 + rand() * 0.25;
    const w = 0.5 + rand() * 0.45;
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + w * 0.4, y + (rand() - 0.5) * 0.3, x + w, y + (rand() - 0.5) * 0.12);
  }
  ctx.strokeStyle = 'rgba(126,186,196,0.55)';
  ctx.lineWidth = px * 2.4;
  ctx.stroke();

  const specks = tilePx < 10 ? 8 : 16;
  for (let group = 0; group < 2; group++) {
    ctx.beginPath();
    for (let i = group; i < specks; i += 2) {
      const [x, y] = scatter(rand, 0.75);
      const r = 0.02 + rand() * 0.018;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fillStyle = withAlpha(group === 0 ? '#6c7a3a' : '#b6a869', 0.5);
    ctx.fill();
  }

  const clumps = tilePx < 10 ? 3 : 5;
  ctx.beginPath();
  for (let i = 0; i < clumps; i++) {
    const [x, y] = scatter(rand, 0.68);
    const h = 0.07 + rand() * 0.06;
    for (let blade = -1; blade <= 1; blade++) {
      ctx.moveTo(x + blade * 0.015, y + h * 0.4);
      ctx.lineTo(x + blade * 0.05, y - h);
    }
  }
  ctx.strokeStyle = 'rgba(96,120,52,0.72)';
  ctx.lineWidth = px;
  ctx.stroke();
}

function paintBeach(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  opts: TerrainPaintOptions,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  let waterEdges = 0;
  const sandPath = new Path2D();
  const wetPath = new Path2D();
  const foamPath = new Path2D();
  const grainPath = new Path2D();
  const far = 0.46;

  for (let dir = 0; dir < 6; dir++) {
    const n = neighborAt(opts.world, tile.col, tile.row, dir);
    if (!n || !n.water) continue;
    waterEdges++;
    const e = edgeOf(dir);

    sandPath.moveTo(e.ax, e.ay);
    sandPath.lineTo(e.bx, e.by);
    sandPath.lineTo(e.bx * (1 - far), e.by * (1 - far));
    sandPath.lineTo(e.ax * (1 - far), e.ay * (1 - far));
    sandPath.closePath();

    wetPath.moveTo(e.ax, e.ay);
    wetPath.lineTo(e.bx, e.by);

    foamPath.moveTo(e.ax + e.nx * 0.03, e.ay + e.ny * 0.03);
    foamPath.lineTo(e.bx + e.nx * 0.03, e.by + e.ny * 0.03);

    const grains = tilePx < 9 ? 5 : 12;
    for (let i = 0; i < grains; i++) {
      const t = rand();
      const gx = (e.ax + (e.bx - e.ax) * t) * (1 - rand() * far);
      const gy = (e.ay + (e.by - e.ay) * t) * (1 - rand() * far);
      const r = 0.012 + rand() * 0.016;
      grainPath.moveTo(gx + r, gy);
      grainPath.arc(gx, gy, r, 0, TAU);
    }
  }

  if (waterEdges === 0) {
    // Inland beach / sand patch fallback.
    ctx.beginPath();
    ctx.ellipse(0, 0.1, 0.6, 0.42, 0, 0, TAU);
    ctx.fillStyle = withAlpha(SAND_LIGHT, 0.9);
    ctx.fill();
    ctx.strokeStyle = withAlpha(SAND_DARK, 0.4);
    ctx.lineWidth = px * 1.2;
    ctx.stroke();
  } else {
    ctx.fillStyle = withAlpha(SAND_LIGHT, 0.9);
    ctx.fill(sandPath);
    ctx.strokeStyle = withAlpha(SAND_DARK, 0.5);
    ctx.lineWidth = px * 2.2;
    ctx.stroke(wetPath);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = px * 1.3;
    ctx.stroke(foamPath);
    ctx.fillStyle = withAlpha(SAND_DARK, 0.45);
    ctx.fill(grainPath);
  }

  if (tilePx > 11) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const [x, y] = scatter(rand, 0.55);
      ctx.moveTo(x, y + 0.04);
      ctx.lineTo(x - 0.05, y - 0.05);
      ctx.moveTo(x, y + 0.04);
      ctx.lineTo(x + 0.02, y - 0.07);
      ctx.moveTo(x, y + 0.04);
      ctx.lineTo(x + 0.06, y - 0.03);
    }
    ctx.strokeStyle = 'rgba(96,122,56,0.78)';
    ctx.lineWidth = px;
    ctx.stroke();
  }
}

/* ------------------------------------------------------------------ *
 * Improvements
 * ------------------------------------------------------------------ */

function paintImprovement(
  ctx: CanvasRenderingContext2D,
  tile: TileData,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  switch (tile.improvement) {
    case 'farm':
      paintFarm(ctx, px, rand);
      break;
    case 'plantation':
      paintPlantation(ctx, px, tilePx, rand);
      break;
    case 'mine':
    case 'quarry':
      paintQuarry(ctx, px, tilePx, rand);
      break;
    case 'town':
      paintTown(ctx, px, tilePx, rand, true);
      break;
    case 'suburb':
      paintTown(ctx, px, tilePx, rand, false);
      break;
    case 'golf':
      paintGolf(ctx, px, tilePx, rand);
      break;
    case 'camp':
      paintCamp(ctx, px, tilePx, rand);
      break;
    case 'fishing':
      paintFishing(ctx, px, tilePx, rand, tile.water);
      break;
    default:
      break;
  }
}

function paintFarm(ctx: CanvasRenderingContext2D, px: number, rand: Rng): void {
  const w = 0.5 + rand() * 0.22;
  const h = 0.34 + rand() * 0.14;
  ctx.save();
  ctx.rotate((rand() - 0.5) * 0.9);

  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 0.06);
  ctx.fillStyle = '#c8b160';
  ctx.fill();
  ctx.strokeStyle = 'rgba(74,62,30,0.55)';
  ctx.lineWidth = px * 1.4;
  ctx.stroke();

  // Furrows batched into one stroke; crop dots into one fill.
  const rows = 4 + Math.floor(rand() * 3);
  ctx.beginPath();
  const cropPath = new Path2D();
  for (let row = 0; row < rows; row++) {
    const y = -h / 2 + ((row + 0.5) * h) / rows;
    ctx.moveTo(-w / 2 + 0.06, y);
    ctx.quadraticCurveTo(0, y - 0.012, w / 2 - 0.06, y);
    if (row % 2 === 0) {
      for (let c = 0; c < 5; c++) {
        const x = -w / 2 + 0.1 + (c * (w - 0.2)) / 4;
        cropPath.moveTo(x + 0.025, y - 0.015);
        cropPath.arc(x, y - 0.015, 0.025, 0, TAU);
      }
    }
  }
  ctx.strokeStyle = '#96a03a';
  ctx.lineWidth = px * 1.8;
  ctx.stroke();
  ctx.fillStyle = 'rgba(210,224,104,0.92)';
  ctx.fill(cropPath);
  ctx.restore();
}

function paintPlantation(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const w = 0.52 + rand() * 0.2;
  const h = 0.4 + rand() * 0.16;
  ctx.save();
  ctx.rotate((rand() - 0.5) * 1.1);

  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 0.05);
  ctx.fillStyle = rand() < 0.5 ? '#d4c565' : '#cbbd5c';
  ctx.fill();
  ctx.strokeStyle = 'rgba(96,84,38,0.45)';
  ctx.lineWidth = px * 1.2;
  ctx.stroke();

  const rows = tilePx < 9 ? 3 : 4 + Math.floor(rand() * 2);
  const stalks = tilePx < 9 ? 3 : 5;
  ctx.beginPath();
  for (let row = 0; row < rows; row++) {
    const x = -w / 2 + ((row + 0.5) * w) / rows;
    ctx.moveTo(x, -h / 2 + 0.05);
    ctx.lineTo(x, h / 2 - 0.05);
  }
  ctx.strokeStyle = 'rgba(122,98,40,0.45)';
  ctx.lineWidth = px * 1.4;
  ctx.stroke();

  ctx.beginPath();
  const headPath = new Path2D();
  for (let row = 0; row < rows; row++) {
    const x = -w / 2 + ((row + 0.5) * w) / rows;
    for (let s = 0; s < stalks; s++) {
      const y = -h / 2 + 0.08 + (s * (h - 0.16)) / (stalks - 1);
      const lean = (rand() - 0.5) * 0.1;
      ctx.moveTo(x + 0.02, y);
      ctx.lineTo(x + 0.02 + lean, y - 0.12);
      headPath.moveTo(x + 0.02 + lean + 0.016, y - 0.13);
      headPath.arc(x + 0.02 + lean, y - 0.13, 0.016, 0, TAU);
    }
  }
  ctx.strokeStyle = '#d8cc72';
  ctx.lineWidth = px * 1.5;
  ctx.stroke();
  ctx.fillStyle = '#a08f30';
  ctx.fill(headPath);
  ctx.restore();
}

function paintQuarry(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  ctx.beginPath();
  ctx.ellipse(0, 0.06, 0.5, 0.36, (rand() - 0.5) * 0.3, 0, TAU);
  ctx.fillStyle = '#8b8175';
  ctx.fill();
  ctx.strokeStyle = 'rgba(46,42,36,0.65)';
  ctx.lineWidth = px * 1.6;
  ctx.stroke();

  const terraces = tilePx < 9 ? 2 : 3;
  ctx.beginPath();
  for (let i = 0; i < terraces; i++) {
    const f = 0.72 - i * 0.2;
    ctx.moveTo(0.5 * f, 0.08 + i * 0.035);
    ctx.ellipse(0, 0.08 + i * 0.035, 0.5 * f, 0.36 * f, 0, 0, TAU);
  }
  ctx.strokeStyle = 'rgba(58,52,44,0.5)';
  ctx.lineWidth = px * 1.3;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0, 0.12, 0.18, 0.12, 0, 0, TAU);
  ctx.fillStyle = 'rgba(44,40,34,0.55)';
  ctx.fill();

  for (let i = 0; i < 6; i++) {
    const [x, y] = scatter(rand, 0.55);
    const s = 0.05 + rand() * 0.05;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rand() * TAU);
    ctx.fillStyle = i % 2 === 0 ? '#cfc7b8' : '#a79d8d';
    ctx.fillRect(-s, -s * 0.6, s * 2, s * 1.2);
    ctx.restore();
  }
}

function paintTown(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
  major: boolean,
): void {
  // A little hard-standing plaza.
  ctx.beginPath();
  ctx.ellipse(0, 0.08, 0.52, 0.4, 0, 0, TAU);
  ctx.fillStyle = 'rgba(160,150,130,0.32)';
  ctx.fill();

  const count = tilePx < 9 ? 3 : major ? 7 : 4;
  const shadows = new Path2D();
  const walls = new Path2D();
  const roofsWarm = new Path2D();
  const roofsGrey = new Path2D();
  const outlines = new Path2D();
  const windows = new Path2D();

  for (let i = 0; i < count; i++) {
    const [bx, by] = scatter(rand, major ? 0.56 : 0.5);
    const w = (major ? 0.18 : 0.15) + rand() * 0.1;
    const h = (major ? 0.15 : 0.12) + rand() * 0.08;
    const rotate = rand() < 0.4;
    const cos = rotate ? 0 : 1;
    const sin = rotate ? 1 : 0;
    const corner = (lx: number, ly: number): [number, number] => [
      bx + lx * cos - ly * sin,
      by + lx * sin + ly * cos,
    ];
    const a = corner(-w / 2, -h / 2);
    const b = corner(w / 2, -h / 2);
    const c = corner(w / 2, h / 2);
    const d = corner(-w / 2, h / 2);

    const rectPath = (path: Path2D, ox: number, oy: number): void => {
      path.moveTo(a[0] + ox, a[1] + oy);
      path.lineTo(b[0] + ox, b[1] + oy);
      path.lineTo(c[0] + ox, c[1] + oy);
      path.lineTo(d[0] + ox, d[1] + oy);
      path.closePath();
    };

    rectPath(shadows, 0.03, 0.035);
    rectPath(walls, 0, 0);
    const ry = -h / 2 + h * 0.72;
    const roofA = corner(-w / 2, -h / 2);
    const roofB = corner(w / 2, -h / 2);
    const roofC = corner(w / 2, ry);
    const roofD = corner(-w / 2, ry);
    const roofPath = i % 2 === 0 ? roofsWarm : roofsGrey;
    roofPath.moveTo(roofA[0], roofA[1]);
    roofPath.lineTo(roofB[0], roofB[1]);
    roofPath.lineTo(roofC[0], roofC[1]);
    roofPath.lineTo(roofD[0], roofD[1]);
    roofPath.closePath();
    rectPath(outlines, 0, 0);
    if (tilePx > 13) {
      const wa = corner(-w * 0.25, -h * 0.1);
      const wb = corner(w * 0.25, -h * 0.1);
      const wc = corner(w * 0.25, h * 0.08);
      const wd = corner(-w * 0.25, h * 0.08);
      windows.moveTo(wa[0], wa[1]);
      windows.lineTo(wb[0], wb[1]);
      windows.lineTo(wc[0], wc[1]);
      windows.lineTo(wd[0], wd[1]);
      windows.closePath();
    }
  }

  ctx.fillStyle = 'rgba(18,14,8,0.26)';
  ctx.fill(shadows);
  ctx.fillStyle = '#e0d5ba';
  ctx.fill(walls);
  ctx.fillStyle = '#b4654a';
  ctx.fill(roofsWarm);
  ctx.fillStyle = '#9c8f7c';
  ctx.fill(roofsGrey);
  ctx.strokeStyle = 'rgba(38,28,16,0.6)';
  ctx.lineWidth = px;
  ctx.stroke(outlines);
  if (tilePx > 13) {
    ctx.fillStyle = 'rgba(60,50,30,0.5)';
    ctx.fill(windows);
  }

  // A road through the blocks.
  ctx.beginPath();
  ctx.moveTo(-0.62, 0.34);
  ctx.quadraticCurveTo(0, 0.16, 0.64, 0.34);
  ctx.strokeStyle = 'rgba(210,200,175,0.5)';
  ctx.lineWidth = px * 2;
  ctx.stroke();

  if (major && tilePx > 11) {
    ctx.beginPath();
    ctx.moveTo(0.28, -0.34);
    ctx.lineTo(0.36, -0.12);
    ctx.lineTo(0.2, -0.12);
    ctx.closePath();
    ctx.fillStyle = '#d8cbb0';
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,30,18,0.6)';
    ctx.lineWidth = px;
    ctx.stroke();
  }
}

function paintGolf(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  ctx.beginPath();
  ctx.ellipse(0, 0.05, 0.62, 0.5, (rand() - 0.5) * 0.2, 0, TAU);
  ctx.fillStyle = '#74b653';
  ctx.fill();
  ctx.strokeStyle = 'rgba(52,96,38,0.45)';
  ctx.lineWidth = px * 1.4;
  ctx.stroke();

  // Mown stripes, clipped to the fairway.
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 0.05, 0.62, 0.5, 0, 0, TAU);
  ctx.clip();
  ctx.beginPath();
  for (let i = 0; i < 5; i += 2) {
    ctx.rect(-0.7, -0.5 + i * 0.22, 1.4, 0.11);
  }
  ctx.fillStyle = 'rgba(190,230,150,0.2)';
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.ellipse(0.18, -0.12, 0.19, 0.14, 0, 0, TAU);
  ctx.fillStyle = '#a4d97a';
  ctx.fill();
  ctx.strokeStyle = 'rgba(70,130,48,0.45)';
  ctx.lineWidth = px * 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(-0.3, 0.2, 0.13, 0.08, 0.4, 0, TAU);
  ctx.fillStyle = '#e8dcae';
  ctx.fill();

  const fx = 0.24;
  const fy = -0.16;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(fx, fy - 0.3);
  ctx.strokeStyle = '#f4efe2';
  ctx.lineWidth = px * 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(fx, fy - 0.3);
  ctx.lineTo(fx + 0.16, fy - 0.25);
  ctx.lineTo(fx, fy - 0.19);
  ctx.closePath();
  ctx.fillStyle = '#c0392b';
  ctx.fill();
  if (tilePx > 11) {
    ctx.beginPath();
    ctx.moveTo(fx + 0.022, fy - 0.005);
    ctx.arc(fx, fy - 0.005, 0.022, 0, TAU);
    ctx.fillStyle = 'rgba(20,20,16,0.7)';
    ctx.fill();
  }
}

function paintCamp(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
): void {
  const vans = tilePx < 9 ? 1 : 2;
  for (let i = 0; i < vans; i++) {
    const bx = -0.34 + i * 0.42;
    const by = 0.1 + (rand() - 0.5) * 0.2;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate((rand() - 0.5) * 0.18);
    ctx.fillStyle = 'rgba(20,16,10,0.25)';
    ctx.fillRect(-0.17, -0.05, 0.36, 0.2);
    ctx.beginPath();
    ctx.roundRect(-0.18, -0.09, 0.34, 0.19, 0.04);
    ctx.fillStyle = '#eae3d2';
    ctx.fill();
    ctx.strokeStyle = 'rgba(50,42,28,0.6)';
    ctx.lineWidth = px;
    ctx.stroke();
    ctx.fillStyle = '#c95b3f';
    ctx.fillRect(-0.18, -0.02, 0.34, 0.035);
    ctx.fillStyle = '#7fb4c4';
    ctx.fillRect(-0.05, -0.06, 0.1, 0.05);
    ctx.beginPath();
    ctx.arc(-0.09, 0.11, 0.028, 0, TAU);
    ctx.moveTo(0.128, 0.11);
    ctx.arc(0.1, 0.11, 0.028, 0, TAU);
    ctx.fillStyle = '#322a20';
    ctx.fill();
    ctx.restore();
  }

  const tx = 0.26;
  const ty = 0.34;
  ctx.beginPath();
  ctx.moveTo(tx - 0.13, ty + 0.09);
  ctx.lineTo(tx, ty - 0.12);
  ctx.lineTo(tx + 0.13, ty + 0.09);
  ctx.closePath();
  ctx.fillStyle = '#d8c9a0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(60,48,30,0.65)';
  ctx.lineWidth = px;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-0.6, -0.34);
  ctx.quadraticCurveTo(0, -0.14, 0.6, -0.36);
  ctx.strokeStyle = 'rgba(200,190,165,0.5)';
  ctx.lineWidth = px * 2.2;
  ctx.stroke();
  if (tilePx > 11) {
    ctx.beginPath();
    ctx.moveTo(0.44, 0.16);
    ctx.quadraticCurveTo(0.48, -0.02, 0.42, -0.12);
    ctx.strokeStyle = '#6b5330';
    ctx.lineWidth = px * 1.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0.42, -0.14, 0.055, 0, TAU);
    ctx.fillStyle = '#3f7a33';
    ctx.fill();
  }
}

function paintFishing(
  ctx: CanvasRenderingContext2D,
  px: number,
  tilePx: number,
  rand: Rng,
  onWater: boolean,
): void {
  const bx = 0;
  const by = onWater ? 0.08 : 0.22;

  if (onWater) {
    ctx.beginPath();
    ctx.ellipse(bx, by + 0.07, 0.34, 0.13, 0, 0, TAU);
    ctx.fillStyle = 'rgba(236,250,252,0.22)';
    ctx.fill();
  }

  ctx.beginPath();
  ctx.moveTo(bx - 0.3, by);
  ctx.quadraticCurveTo(bx, by + 0.2, bx + 0.3, by);
  ctx.quadraticCurveTo(bx, by - 0.1, bx - 0.3, by);
  ctx.closePath();
  ctx.fillStyle = '#f0ead6';
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,34,22,0.65)';
  ctx.lineWidth = px * 1.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(bx - 0.26, by + 0.005);
  ctx.quadraticCurveTo(bx, by + 0.1, bx + 0.26, by + 0.005);
  ctx.strokeStyle = '#3f6d8a';
  ctx.lineWidth = px * 2;
  ctx.stroke();

  ctx.fillStyle = '#d9cfb6';
  ctx.fillRect(bx - 0.06, by - 0.1, 0.14, 0.08);
  ctx.strokeStyle = 'rgba(40,34,22,0.55)';
  ctx.lineWidth = px;
  ctx.strokeRect(bx - 0.06, by - 0.1, 0.14, 0.08);

  ctx.beginPath();
  ctx.moveTo(bx + 0.02, by - 0.1);
  ctx.lineTo(bx + 0.02, by - 0.36);
  ctx.strokeStyle = '#5a4630';
  ctx.lineWidth = px * 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(bx + 0.02, by - 0.36);
  ctx.lineTo(bx - 0.18, by - 0.02);
  ctx.moveTo(bx + 0.02, by - 0.36);
  ctx.lineTo(bx + 0.22, by - 0.04);
  ctx.strokeStyle = 'rgba(240,235,215,0.5)';
  ctx.lineWidth = px * 0.8;
  ctx.stroke();

  if (tilePx > 11) {
    ctx.beginPath();
    for (let i = 0; i < 2; i++) {
      const fx = (rand() - 0.5) * 0.9;
      const fy = (rand() - 0.5) * 0.5;
      ctx.moveTo(fx + 0.028, fy);
      ctx.arc(fx, fy, 0.028, 0, TAU);
    }
    ctx.fillStyle = '#e0a24a';
    ctx.fill();
  }
}

/* ------------------------------------------------------------------ *
 * Hex bevel
 * ------------------------------------------------------------------ */

function paintBevel(ctx: CanvasRenderingContext2D, water: boolean, px: number): void {
  // Edge keyline plus a short highlight along the north-west top edges. This
  // is cheap (two paths) but makes adjacent hexes read as separate tiles even
  // when the grid overlay is off.
  hexPath(ctx);
  ctx.lineWidth = px * 0.9;
  ctx.strokeStyle = water ? 'rgba(4,16,26,0.18)' : 'rgba(24,28,12,0.2)';
  ctx.stroke();

  if (water) return;
  ctx.beginPath();
  ctx.moveTo(CORNERS[5][0], CORNERS[5][1]);
  ctx.lineTo(CORNERS[4][0], CORNERS[4][1]);
  ctx.lineTo(CORNERS[3][0], CORNERS[3][1]);
  ctx.strokeStyle = 'rgba(255,250,228,0.16)';
  ctx.lineWidth = px * 1.6;
  ctx.stroke();
}

/**
 * The classifier lays the hex grid out with a constant translation from the
 * canonical `hexCenter(col, row)` origin (it centres the grid on the map
 * window). Derive that translation once per world so overlays can go back and
 * forth between tile world coordinates and canonical hex coordinates.
 */
export function deriveGridOrigin(
  world: WorldModel,
  layout: HexLayout,
): { x: number; y: number } {
  const tile = world.tiles[0];
  if (!tile) return { x: 0, y: 0 };
  const center = hexCenter(layout, tile.col, tile.row);
  return { x: tile.x - center.x, y: tile.y - center.y };
}

/** Corners of a pointy-top hex centred at an explicit world position. */
export function hexCornersAt(
  layout: HexLayout,
  cx: number,
  cy: number,
): Array<{ x: number; y: number }> {
  const corners: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    corners.push({
      x: cx + layout.radius * Math.cos(angle),
      y: cy + layout.radius * Math.sin(angle),
    });
  }
  return corners;
}

/** Utility for other render modules: is a tile land? */
export function isLand(tile: TileData | undefined): boolean {
  return !!tile && !tile.water;
}

/** Pure base colour used by the minimap and UI previews. */
export function terrainColor(tile: TileData): string {
  const base = BASE_TERRAIN[tile.base].color;
  if (tile.feature === 'forest') return mixHex(base, '#2c5528', 0.55);
  if (tile.feature === 'jungle') return mixHex(base, '#23461f', 0.62);
  if (tile.feature === 'marsh') return mixHex(base, '#3b737a', 0.45);
  if (tile.improvement === 'plantation') return mixHex(base, '#c6c078', 0.5);
  if (tile.improvement === 'town' || tile.improvement === 'suburb') {
    return mixHex(base, '#b9a88c', 0.55);
  }
  if (tile.improvement === 'golf') return mixHex(base, '#74b653', 0.6);
  return base;
}
