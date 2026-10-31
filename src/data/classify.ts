/**
 * OSM → Civilization tile classifier.
 *
 * Pure and testable: this module never touches the network or the DOM. It takes
 * the committed OSM bundle (`OsmBundle`) and rasterises it onto the pointy-top
 * odd-row hex grid from `src/core/hex.ts`, producing `TileData[]` and
 * `CityInfo[]` for `loadWorld()`.
 *
 * Pipeline, in order:
 *   1. Project every OSM vertex once into the local metre projection.
 *   2. Reconstruct the shoreline from the `natural=coastline` polylines on a
 *      ~15 m raster and flood-fill the ocean in from the east edge of the map.
 *      That gives per-cell land/sea plus a distance-to-waterline field, which
 *      is what separates ocean / coast / beach honestly instead of guessing.
 *   3. Rasterise roads, rails and rivers onto the hex grid (segment-tile
 *      intersection by fixed-step sampling) — needed for urban density and
 *      tile routes.
 *   4. For each hex, sample a 19-point lattice and accumulate polygon coverage
 *      (landuse / leisure / natural / building / water) via a bucketed
 *      spatial index. Coverage fractions then drive terrain, features,
 *      improvements, resources and labels.
 *   5. Resolve cities from the `place` nodes, with ring-based territory keys.
 *
 * Honesty rules: `origin` is `'osm'` when OSM geometry selected the tile's
 * classification, `'derived'` when a heuristic (beach band, inland ridge,
 * street density) did, and `'fallback'` only for the synthetic world built by
 * `world.ts` when the bundle cannot be loaded. Elevation is not in the bundle,
 * so `elevationM` is left undefined and hills come from an inland-distance
 * heuristic — documented in `ClassifiedWorld.notes`.
 */

import type {
  BaseTerrainId,
  CityInfo,
  FeatureId,
  ImprovementId,
  ResourceId,
  RouteId,
  TileData,
  TileSourceRef,
} from '../core/types.ts';
import type { LonLat, OsmBundle, OsmTags, OsmWay } from './geo-types.ts';
import {
  createProjection,
  project,
  unproject,
  type Point,
  type Projection,
} from '../core/geo.ts';
import {
  createLayout,
  hexCenter,
  hexSpiral,
  worldToHexRounded,
  type HexLayout,
} from '../core/hex.ts';

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

/** Default hex circumradius (centre → vertex) in metres. */
export const DEFAULT_HEX_RADIUS_M = 130;

/** Number of coverage samples per hex. 13 = centre + 12 (evenly spread lattice). */
export const COVERAGE_SAMPLES = 13;

export interface ClassifyOptions {
  /** Hex circumradius in metres (centre → vertex). Defaults to 130 m. */
  hexRadiusM?: number;
}

export interface ClassifiedWorld {
  /** Hex circumradius used for this grid, in metres. */
  hexRadiusM: number;
  cols: number;
  rows: number;
  /** Row-major tiles: index = row * cols + col. */
  tiles: TileData[];
  cities: CityInfo[];
  /** Terrain/feature/improvement/route counts for the status bar & legend. */
  counts: Record<string, number>;
  /** Caveats about how the data was classified (surfaced in `WorldMeta.notes`). */
  notes: string[];
}

/* ------------------------------------------------------------------ *
 * Internal geometry model
 * ------------------------------------------------------------------ */

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Polygon categories the classifier accumulates coverage for. */
type PolyCategory =
  | 'water'
  | 'farmland'
  | 'orchard'
  | 'forest'
  | 'wood'
  | 'residential'
  | 'retail'
  | 'industrial'
  | 'golf'
  | 'quarry'
  | 'farmyard'
  | 'wetland'
  | 'camp'
  | 'resort'
  | 'pitch'
  | 'airfield'
  | 'landfill'
  | 'parking'
  | 'building'
  | 'other';

const POLY_CATEGORIES: PolyCategory[] = [
  'water',
  'farmland',
  'orchard',
  'forest',
  'wood',
  'residential',
  'retail',
  'industrial',
  'golf',
  'quarry',
  'farmyard',
  'wetland',
  'camp',
  'resort',
  'pitch',
  'airfield',
  'landfill',
  'parking',
  'building',
  'other',
];

const CATEGORY_BIT = new Map<PolyCategory, number>(
  POLY_CATEGORIES.map((category, index) => [category, 1 << index]),
);
const CATEGORY_INDEX = new Map<PolyCategory, number>(
  POLY_CATEGORIES.map((category, index) => [category, index]),
);

interface MetricPoly {
  id: number;
  refType: 'way' | 'relation';
  tags: OsmTags;
  category: PolyCategory;
  bit: number;
  outer: Point[];
  inner: Point[][];
  bbox: BBox;
  isWater: boolean;
  named: boolean;
}

/** Line kinds that matter to the map. */
type LineKind = 'coastline' | 'motorway' | 'road' | 'rail' | 'river';

interface MetricLine {
  id: number;
  kind: LineKind;
  tags: OsmTags;
  points: Point[];
  bbox: BBox;
  named: boolean;
}

interface MetricPoi {
  id: number;
  tags: OsmTags;
  point: Point;
  name: string;
  lat: number;
  lon: number;
}

/* ------------------------------------------------------------------ *
 * Small numeric helpers
 * ------------------------------------------------------------------ */

function emptyBBox(): BBox {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function growBBox(box: BBox, x: number, y: number): void {
  if (x < box.minX) box.minX = x;
  if (x > box.maxX) box.maxX = x;
  if (y < box.minY) box.minY = y;
  if (y > box.maxY) box.maxY = y;
}

function bboxOfPoints(points: Point[]): BBox {
  const box = emptyBBox();
  for (const p of points) growBBox(box, p.x, p.y);
  return box;
}

function bboxIntersects(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** Ray-casting point-in-ring test. */
function ringContains(ring: Point[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function polyContains(poly: MetricPoly, x: number, y: number): boolean {
  if (x < poly.bbox.minX || x > poly.bbox.maxX || y < poly.bbox.minY || y > poly.bbox.maxY) {
    return false;
  }
  if (!ringContains(poly.outer, x, y)) return false;
  for (const inner of poly.inner) {
    if (ringContains(inner, x, y)) return false;
  }
  return true;
}

/** Shortest distance from a point to a segment, in metres. */
function segmentDistance(x: number, y: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(x - a.x, y - a.y);
  let t = ((x - a.x) * dx + (y - a.y) * dy) / lengthSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

function distanceToRing(x: number, y: number, ring: Point[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const d = segmentDistance(x, y, ring[j], ring[i]);
    if (d < best) best = d;
  }
  return best;
}

/** Deterministic [0, 1) hash used for sparse resources / thicket patches. */
function hash01(col: number, row: number, salt = 0): number {
  let h = (col * 374761393 + row * 668265263 + salt * 2654435761) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

/* ------------------------------------------------------------------ *
 * Bucketed spatial index
 * ------------------------------------------------------------------ */

class BucketIndex {
  private readonly buckets = new Map<number, number[]>();
  private readonly visited: Int32Array;
  private readonly cellM: number;
  private stamp = 0;

  constructor(itemCount: number, cellM: number) {
    this.visited = new Int32Array(itemCount);
    this.cellM = cellM;
  }

  private key(bx: number, by: number): number {
    return (bx + 4096) * 100003 + (by + 4096);
  }

  insert(index: number, box: BBox): void {
    const cell = this.cellM;
    const bx0 = Math.floor(box.minX / cell);
    const bx1 = Math.floor(box.maxX / cell);
    const by0 = Math.floor(box.minY / cell);
    const by1 = Math.floor(box.maxY / cell);
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const key = this.key(bx, by);
        const list = this.buckets.get(key);
        if (list) list.push(index);
        else this.buckets.set(key, [index]);
      }
    }
  }

  /** Collect candidate indices whose insertion bbox touches `box`, deduplicated. */
  query(box: BBox, out: number[]): number[] {
    out.length = 0;
    const cell = this.cellM;
    const stamp = ++this.stamp;
    const bx0 = Math.floor(box.minX / cell);
    const bx1 = Math.floor(box.maxX / cell);
    const by0 = Math.floor(box.minY / cell);
    const by1 = Math.floor(box.maxY / cell);
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const list = this.buckets.get(this.key(bx, by));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const index = list[i];
          if (this.visited[index] === stamp) continue;
          this.visited[index] = stamp;
          out.push(index);
        }
      }
    }
    return out;
  }
}

/* ------------------------------------------------------------------ *
 * Geometry preparation
 * ------------------------------------------------------------------ */

const AREAD_TAG_KEYS = ['landuse', 'leisure', 'natural', 'building', 'aeroway', 'tourism'];

/** Map OSM tags to a coverage category, or null when the feature is not used. */
function polygonCategory(tags: OsmTags): PolyCategory | null {
  if (tags.boundary) return null; // protected areas / administrative boundaries
  if (tags.natural === 'water' || tags.waterway === 'riverbank' || tags.landuse === 'reservoir') {
    return 'water';
  }
  if (tags.building) return 'building';
  if (tags.aeroway === 'runway' || tags.aeroway === 'apron' || tags.aeroway === 'taxiway') {
    return 'airfield';
  }
  if (tags.tourism === 'camp_site' || tags.tourism === 'caravan_site') return 'camp';
  if (tags.leisure === 'golf_course') return 'golf';
  if (tags.leisure === 'resort') return 'resort';
  if (tags.leisure === 'pitch') return 'pitch';
  if (tags.leisure === 'swimming_pool') return 'water';
  if (tags.leisure === 'park' || tags.leisure === 'playground') return 'parking';
  if (tags.amenity === 'parking') return 'parking';
  switch (tags.landuse) {
    case 'farmland':
      return 'farmland';
    case 'orchard':
    case 'vineyard':
      return 'orchard';
    case 'forest':
      return 'forest';
    case 'residential':
      return 'residential';
    case 'retail':
    case 'commercial':
      return 'retail';
    case 'industrial':
      return 'industrial';
    case 'quarry':
      return 'quarry';
    case 'farmyard':
      return 'farmyard';
    case 'landfill':
      return 'landfill';
    case 'meadow':
    case 'grass':
    case 'village_green':
      return 'other';
    default:
      break;
  }
  switch (tags.natural) {
    case 'wood':
    case 'scrub':
      return 'wood';
    case 'wetland':
      return 'wetland';
    case 'beach':
    case 'sand':
      return 'other';
    default:
      break;
  }
  return null;
}

function isAreaWay(way: OsmWay): boolean {
  const tags = way.tags;
  if (!AREAD_TAG_KEYS.some((key) => key in tags)) return false;
  return way.closed || way.geometry.length > 3;
}

function projectRing(projection: Projection, ring: LonLat[]): Point[] {
  const points: Point[] = [];
  for (const [lon, lat] of ring) points.push(project(projection, lat, lon));
  return points;
}

function makePoly(
  id: number,
  refType: 'way' | 'relation',
  tags: OsmTags,
  rings: LonLat[][],
  projection: Projection,
): MetricPoly | null {
  const category = polygonCategory(tags);
  if (!category) return null;
  if (rings.length === 0) return null;
  const outer = projectRing(projection, rings[0]);
  if (outer.length < 3) return null;
  const inner: Point[][] = [];
  for (let i = 1; i < rings.length; i++) {
    const ring = projectRing(projection, rings[i]);
    if (ring.length >= 3) inner.push(ring);
  }
  const bbox = bboxOfPoints(outer);
  return {
    id,
    refType,
    tags,
    category,
    bit: CATEGORY_BIT.get(category) ?? 0,
    outer,
    inner,
    bbox,
    isWater: category === 'water',
    named: typeof tags.name === 'string' && tags.name.length > 0,
  };
}

/** Turn the bundle into projected polygons, lines and POIs once. */
function prepareGeometry(
  bundle: OsmBundle,
  projection: Projection,
): { polys: MetricPoly[]; lines: MetricLine[]; pois: MetricPoi[] } {
  const polys: MetricPoly[] = [];
  const lines: MetricLine[] = [];
  const pois: MetricPoi[] = [];

  for (const way of bundle.ways) {
    const tags = way.tags;

    // --- Polygon features -------------------------------------------------
    if (isAreaWay(way) && way.geometry.length >= 3) {
      const first = way.geometry[0];
      const last = way.geometry[way.geometry.length - 1];
      const closed = way.closed || (first[0] === last[0] && first[1] === last[1]);
      if (closed) {
        const poly = makePoly(way.id, 'way', tags, [way.geometry], projection);
        if (poly) polys.push(poly);
      }
    }

    // --- Line features ----------------------------------------------------
    const kind = lineKind(tags);
    if (kind) {
      const points = way.geometry.map(([lon, lat]) => project(projection, lat, lon));
      if (points.length >= 2) {
        lines.push({
          id: way.id,
          kind,
          tags,
          points,
          bbox: bboxOfPoints(points),
          named: typeof tags.name === 'string' && tags.name.length > 0,
        });
      }
    }

    // --- Named highways/rails are POI-like labels too ---------------------
  }

  for (const area of bundle.areas) {
    if (area.outer.length === 0) continue;
    const poly = makePoly(area.id, 'relation', area.tags, [...area.outer, ...area.inner], projection);
    if (poly) polys.push(poly);
  }

  for (const node of bundle.nodes) {
    const name = node.tags.name;
    if (!name) continue;
    pois.push({
      id: node.id,
      tags: node.tags,
      point: project(projection, node.lat, node.lon),
      name,
      lat: node.lat,
      lon: node.lon,
    });
  }

  return { polys, lines, pois };
}

function lineKind(tags: OsmTags): LineKind | null {
  if (tags.natural === 'coastline') return 'coastline';
  if (tags.railway === 'rail' || tags.railway === 'narrow_gauge') return 'rail';
  if (tags.waterway === 'river' || tags.waterway === 'stream') return 'river';
  switch (tags.highway) {
    case 'motorway':
    case 'trunk':
    case 'motorway_link':
    case 'trunk_link':
      return 'motorway';
    case 'primary':
    case 'primary_link':
    case 'secondary':
    case 'secondary_link':
    case 'tertiary':
    case 'tertiary_link':
    case 'unclassified':
    case 'residential':
    case 'living_street':
    case 'service':
      return 'road';
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ *
 * Coast raster: ocean flood-fill + distance-to-waterline
 * ------------------------------------------------------------------ */

const RASTER_CELL_M = 25;
/** How far beyond the playable map the coast raster reaches (so the fill is closed). */
const RASTER_MARGIN_M = 600;

interface CoastRaster {
  cols: number;
  rows: number;
  minX: number;
  minY: number;
  cell: number;
  sea: Uint8Array;
  /** Cells inside a natural=water polygon (estuary, ponds, reservoirs). */
  lake: Uint8Array;
  distance: Float32Array;
  coastWayId: Int32Array;
}

/** Mark a world-space segment into the raster with Bresenham. */
function markSegment(
  raster: { cols: number; rows: number; minX: number; minY: number; cell: number },
  a: Point,
  b: Point,
  onCell: (index: number) => void,
): void {
  const fx0 = (a.x - raster.minX) / raster.cell;
  const fy0 = (a.y - raster.minY) / raster.cell;
  const fx1 = (b.x - raster.minX) / raster.cell;
  const fy1 = (b.y - raster.minY) / raster.cell;
  let x0 = Math.round(fx0);
  let y0 = Math.round(fy0);
  const x1 = Math.round(fx1);
  const y1 = Math.round(fy1);
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    if (x0 >= 0 && x0 < raster.cols && y0 >= 0 && y0 < raster.rows) {
      onCell(y0 * raster.cols + x0);
    }
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

function buildCoastRaster(
  coastlines: MetricLine[],
  waterPolys: MetricPoly[],
  mapBounds: BBox,
): CoastRaster {
  const cell = RASTER_CELL_M;
  const minX = mapBounds.minX - RASTER_MARGIN_M;
  const maxX = mapBounds.maxX + RASTER_MARGIN_M;
  const minY = mapBounds.minY - RASTER_MARGIN_M;
  const maxY = mapBounds.maxY + RASTER_MARGIN_M;
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell));
  const rows = Math.max(1, Math.ceil((maxY - minY) / cell));
  const size = cols * rows;

  const barrier = new Uint8Array(size);
  const lake = new Uint8Array(size);
  const coastWayId = new Int32Array(size).fill(-1);
  const rasterInfo = { cols, rows, minX, minY, cell };

  // Rasterise inland water polygons at cell resolution. The hex grid's sample
  // lattice can straddle a narrow estuary (the Mzimayi is ~130 m wide) and
  // miss it entirely, so water coverage is measured on this fine mask instead.
  for (const poly of waterPolys) {
    const bx0 = Math.max(0, Math.floor((poly.bbox.minX - minX) / cell));
    const bx1 = Math.min(cols - 1, Math.ceil((poly.bbox.maxX - minX) / cell));
    const by0 = Math.max(0, Math.floor((poly.bbox.minY - minY) / cell));
    const by1 = Math.min(rows - 1, Math.ceil((poly.bbox.maxY - minY) / cell));
    for (let iy = by0; iy <= by1; iy++) {
      const y = minY + (iy + 0.5) * cell;
      for (let ix = bx0; ix <= bx1; ix++) {
        const x = minX + (ix + 0.5) * cell;
        if (polyContains(poly, x, y)) lake[iy * cols + ix] = 1;
      }
    }
  }

  for (const line of coastlines) {
    // Widen long, sparse coastline segments onto the raster one by one. The
    // fetch deliberately includes a wider window so these lines run past the
    // raster edges and the flood-fill below cannot leak around an open end.
    for (let i = 1; i < line.points.length; i++) {
      markSegment(rasterInfo, line.points[i - 1], line.points[i], (index) => {
        barrier[index] = 1;
        coastWayId[index] = line.id;
      });
    }
  }

  // Flood the ocean in from the east edge. 4-connectivity + an 8-connected
  // waterline means a diagonal coast cannot leak.
  const sea = new Uint8Array(size);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < rows; y++) {
    const index = y * cols + (cols - 1);
    if (!barrier[index]) {
      sea[index] = 1;
      queue[tail++] = index;
    }
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % cols;
    const y = (index / cols) | 0;
    if (x > 0) {
      const other = index - 1;
      if (!barrier[other] && !sea[other]) {
        sea[other] = 1;
        queue[tail++] = other;
      }
    }
    if (x < cols - 1) {
      const other = index + 1;
      if (!barrier[other] && !sea[other]) {
        sea[other] = 1;
        queue[tail++] = other;
      }
    }
    if (y > 0) {
      const other = index - cols;
      if (!barrier[other] && !sea[other]) {
        sea[other] = 1;
        queue[tail++] = other;
      }
    }
    if (y < rows - 1) {
      const other = index + cols;
      if (!barrier[other] && !sea[other]) {
        sea[other] = 1;
        queue[tail++] = other;
      }
    }
  }

  // The waterline cells themselves are water, so tiles whose centre lands on
  // the coast read as water rather than land.
  for (let index = 0; index < size; index++) {
    if (!barrier[index] || sea[index]) continue;
    const x = index % cols;
    const y = (index / cols) | 0;
    if (
      (x > 0 && sea[index - 1]) ||
      (x < cols - 1 && sea[index + 1]) ||
      (y > 0 && sea[index - cols]) ||
      (y < rows - 1 && sea[index + cols])
    ) {
      sea[index] = 1;
    }
  }

  // Distance transform (two-pass chamfer, 15 m cells) seeded on the shoreline.
  const distance = new Float32Array(size).fill(1e9);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const index = y * cols + x;
      const isSea = sea[index] === 1;
      let touchesOpposite = false;
      if (x > 0 && sea[index - 1] !== (isSea ? 1 : 0)) touchesOpposite = true;
      else if (x < cols - 1 && sea[index + 1] !== (isSea ? 1 : 0)) touchesOpposite = true;
      else if (y > 0 && sea[index - cols] !== (isSea ? 1 : 0)) touchesOpposite = true;
      else if (y < rows - 1 && sea[index + cols] !== (isSea ? 1 : 0)) touchesOpposite = true;
      if (touchesOpposite) distance[index] = 0;
    }
  }

  const straight = cell;
  const diagonal = cell * Math.SQRT2;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const index = y * cols + x;
      let best = distance[index];
      if (x > 0) {
        const value = distance[index - 1] + straight;
        if (value < best) best = value;
      }
      if (y > 0) {
        const value = distance[index - cols] + straight;
        if (value < best) best = value;
        if (x > 0) {
          const value2 = distance[index - cols - 1] + diagonal;
          if (value2 < best) best = value2;
        }
        if (x < cols - 1) {
          const value2 = distance[index - cols + 1] + diagonal;
          if (value2 < best) best = value2;
        }
      }
      distance[index] = best;
    }
  }
  for (let y = rows - 1; y >= 0; y--) {
    for (let x = cols - 1; x >= 0; x--) {
      const index = y * cols + x;
      let best = distance[index];
      if (x < cols - 1) {
        const value = distance[index + 1] + straight;
        if (value < best) best = value;
      }
      if (y < rows - 1) {
        const value = distance[index + cols] + straight;
        if (value < best) best = value;
        if (x < cols - 1) {
          const value2 = distance[index + cols + 1] + diagonal;
          if (value2 < best) best = value2;
        }
        if (x > 0) {
          const value2 = distance[index + cols - 1] + diagonal;
          if (value2 < best) best = value2;
        }
      }
      distance[index] = best;
    }
  }

  return { cols, rows, minX, minY, cell, sea, lake, distance, coastWayId };
}

interface RasterSample {
  inBounds: boolean;
  sea: boolean;
  distance: number;
  coastWayId: number;
}

const EMPTY_RASTER_SAMPLE: RasterSample = {
  inBounds: false,
  sea: false,
  distance: 0,
  coastWayId: -1,
};

function sampleRaster(raster: CoastRaster, x: number, y: number): RasterSample {
  const ix = Math.floor((x - raster.minX) / raster.cell);
  const iy = Math.floor((y - raster.minY) / raster.cell);
  if (ix < 0 || iy < 0 || ix >= raster.cols || iy >= raster.rows) return EMPTY_RASTER_SAMPLE;
  const index = iy * raster.cols + ix;
  return {
    inBounds: true,
    sea: raster.sea[index] === 1,
    distance: raster.distance[index],
    coastWayId: raster.coastWayId[index],
  };
}

/* ------------------------------------------------------------------ *
 * Coverage sampling
 * ------------------------------------------------------------------ */

/** Sample points expressed as fractions of the hex circumradius. */
const SAMPLE_OFFSETS: Point[] = (() => {
  const offsets: Point[] = [{ x: 0, y: 0 }];
  for (let i = 0; i < 12; i++) {
    const angle = (i * 30 * Math.PI) / 180;
    offsets.push({ x: 0.84 * Math.cos(angle), y: 0.84 * Math.sin(angle) });
  }
  return offsets.slice(0, COVERAGE_SAMPLES);
})();

/* ------------------------------------------------------------------ *
 * Classification thresholds (documented in the notes)
 * ------------------------------------------------------------------ */

/** Land within this distance of the waterline can carry the `beach` feature. */
const BEACH_BAND_M = 60;
/** Water within this distance of the waterline is shallow `coast`, beyond is `ocean`. */
const COAST_BAND_M = 300;
/** Land within this distance of a lake/estuary polygon is marsh. */
const MARSH_BAND_M = 170;
/** A hex this much inside a lake/estuary polygon becomes water (a 130 m hex is coarse). */
const LAKE_COVERAGE = 0.1;
/** Land within this distance of a river line is floodplain. */
const FLOODPLAIN_BAND_M = 110;
/** Urban density thresholds, in metres of street per hex (hex area ≈ 43 900 m²). */
const TOWN_STREET_DENSITY = 520;
const SUBURB_STREET_DENSITY = 150;
/** Derived urban density only applies this close to a mapped settlement. */
const URBAN_REACH_M = 2600;
/** Town cores are the compact commercial/civic part of a settlement. */
const TOWN_CORE_REACH_M = 1100;
/** Inland distance at which terrain starts reading as plains / hills (no elevation data). */
const PLAINS_BAND_M = 2400;
const HILLS_BAND_M = 3400;

const TOWN_NAMES = new Set(['Park Rynie', 'Scottburgh']);

const CITY_TAGLINES: Record<string, string> = {
  'Park Rynie': 'Beach town at the Mzimayi mouth',
  Scottburgh: 'South-coast hub beside the golf links',
  'Scottburgh South': 'Railway suburb south of Scottburgh',
  Renishaw: 'Cane belt and smallholdings along the N2',
  Kelso: 'Railway halt among the cane fields',
  'Freeland Park': 'Dune suburb north of Scottburgh',
  Pennington: 'Coastal settlement south of the estuary',
  Pendale: 'Inland settlement on the cane belt',
  'Lakeview Lifestyle Village': 'Retirement village above the coast',
};

/* ------------------------------------------------------------------ *
 * Main entry point
 * ------------------------------------------------------------------ */

/**
 * Classify the whole OSM bundle onto a hex grid.
 *
 * Pure: no network, no DOM, no globals. Deterministic for a given bundle.
 * Typical runtime for the Park Rynie bundle (~2 400 tiles) is well under the
 * 150 ms budget.
 */
export function classifyWorld(
  bundle: OsmBundle,
  options: ClassifyOptions = {},
): ClassifiedWorld {
  const hexRadiusM = options.hexRadiusM ?? DEFAULT_HEX_RADIUS_M;
  const layout = createLayout(hexRadiusM);
  const projection = createProjection(bundle.meta.center);

  // --- Grid geometry ----------------------------------------------------
  const bounds = bundle.meta.bounds;
  const nw = project(projection, bounds.maxLat, bounds.minLon);
  const se = project(projection, bounds.minLat, bounds.maxLon);
  const mapBounds: BBox = { minX: nw.x, minY: nw.y, maxX: se.x, maxY: se.y };
  const widthM = se.x - nw.x;
  const heightM = se.y - nw.y;
  const cols = Math.max(1, Math.ceil(widthM / layout.width));
  const rows = Math.max(1, Math.ceil(heightM / layout.rowStep));
  const tileCount = cols * rows;
  // Centre the grid on the map window, not on the projection origin: the OSM
  // `place` node for Park Rynie sits west of the bbox centre, so centring on
  // (0,0) would push the western edge outside the fetched coastline raster.
  const mapCenterX = (nw.x + se.x) / 2;
  const mapCenterY = (nw.y + se.y) / 2;
  const x0 = mapCenterX - ((cols - 0.5) * layout.width) / 2;
  const y0 = mapCenterY - ((rows - 1) * layout.rowStep) / 2;

  const tileIndexAt = (x: number, y: number): number => {
    const hex = worldToHexRounded(layout, x - x0, y - y0);
    if (hex.col < 0 || hex.col >= cols || hex.row < 0 || hex.row >= rows) return -1;
    return hex.row * cols + hex.col;
  };

  // --- Geometry ---------------------------------------------------------
  const { polys, lines, pois } = prepareGeometry(bundle, projection);
  const polyIndex = new BucketIndex(polys.length, 120);
  for (let i = 0; i < polys.length; i++) polyIndex.insert(i, polys[i].bbox);

  const coastlineLines = lines.filter((line) => line.kind === 'coastline');
  const waterPolys = polys.filter((poly) => poly.isWater);
  const raster = buildCoastRaster(coastlineLines, waterPolys, mapBounds);
  const coastTagsById = new Map<number, OsmTags>();
  for (const line of coastlineLines) coastTagsById.set(line.id, line.tags);

  const riverLines = lines.filter((line) => line.kind === 'river');

  // --- Exact water/beach coverage, measured on the 15 m raster ---------
  // Counting raster cells per hex is far more reliable than probing the hex
  // lattice for the narrow estuary and for the ~60 m beach band.
  const hexCells = new Int32Array(tileCount);
  const lakeCells = new Int32Array(tileCount);
  const landCells = new Int32Array(tileCount);
  const landDistanceSum = new Float32Array(tileCount);
  const beachCells = new Int32Array(tileCount);
  const gridWidth = layout.width;
  const gridRowStep = layout.rowStep;
  for (let iy = 0; iy < raster.rows; iy++) {
    const y = raster.minY + (iy + 0.5) * raster.cell;
    const relY = y - y0;
    for (let ix = 0; ix < raster.cols; ix++) {
      const x = raster.minX + (ix + 0.5) * raster.cell;
      const row = Math.round(relY / gridRowStep);
      const col = Math.round((x - x0) / gridWidth - (row & 1) * 0.5);
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      const index = row * cols + col;
      const rasterIndex = iy * raster.cols + ix;
      hexCells[index]++;
      if (raster.sea[rasterIndex] !== 1) {
        landCells[index]++;
        landDistanceSum[index] += raster.distance[rasterIndex];
        if (raster.distance[rasterIndex] < BEACH_BAND_M) beachCells[index]++;
      }
      if (raster.lake[rasterIndex] === 1) lakeCells[index]++;
    }
  }

  // --- Ocean side by coastline parity ----------------------------------
  // A hex is "sea" when a horizontal ray cast west from its centre crosses the
  // coastline an odd number of times. Doing this at the hex centre (rather than
  // by area majority) matches how a Civ map reads: one tile, one side, and it
  // keeps the bay/river-mouth boundary unambiguous.
  const oceanSideFlags = new Uint8Array(tileCount);
  for (let row = 0; row < rows; row++) {
    const cy = y0 + layout.rowStep * row;
    const crossings: number[] = [];
    for (const line of coastlineLines) {
      const points = line.points;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (a.y > cy !== b.y > cy && a.y !== b.y) {
          crossings.push(a.x + ((cy - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
      }
    }
    crossings.sort((a, b) => a - b);
    let pointer = 0;
    for (let col = 0; col < cols; col++) {
      const cx = x0 + layout.width * (col + (row & 1) * 0.5);
      while (pointer < crossings.length && crossings[pointer] < cx) pointer++;
      if (pointer % 2 === 1) oceanSideFlags[row * cols + col] = 1;
    }
  }

  // --- Per-tile accumulators -------------------------------------------
  const tileLabels: string[][] = Array.from({ length: tileCount }, () => []);
  const tileSources: TileSourceRef[][] = Array.from({ length: tileCount }, () => []);

  const addLabel = (index: number, label: string): void => {
    const labels = tileLabels[index];
    if (labels.length < 8 && !labels.includes(label)) labels.push(label);
  };
  const addSource = (index: number, ref: TileSourceRef): void => {
    const sources = tileSources[index];
    if (sources.length < 10) sources.push(ref);
  };

  // --- Pass 1: routes, river flags and line labels ----------------------
  const ROUTE_MOTORWAY = 1;
  const ROUTE_ROAD = 2;
  const ROUTE_RAIL = 4;
  const routeFlags = new Uint8Array(tileCount);
  const riverFlags = new Uint8Array(tileCount);
  /** Metres of street per tile — the density signal for town/suburb. */
  const streetMetres = new Float32Array(tileCount);

  const STEP_M = 8;
  for (const line of lines) {
    if (line.kind === 'coastline' || !bboxIntersects(line.bbox, mapBounds)) continue;
    let routeBit = 0;
    if (line.kind === 'motorway') routeBit = ROUTE_MOTORWAY;
    else if (line.kind === 'road') routeBit = ROUTE_ROAD;
    else if (line.kind === 'rail') routeBit = ROUTE_RAIL;

    const label = lineLabel(line);
    const ref: TileSourceRef = { type: 'way', id: line.id, tags: line.tags };

    for (let i = 1; i < line.points.length; i++) {
      const a = line.points[i - 1];
      const b = line.points[i];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length === 0) continue;
      const steps = Math.max(1, Math.ceil(length / STEP_M));
      const stepLength = length / steps;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        const index = tileIndexAt(x, y);
        if (index < 0) continue;
        if (routeBit) routeFlags[index] |= routeBit;
        if (line.kind === 'road' || line.kind === 'motorway') {
          streetMetres[index] += stepLength;
        }
        if (line.kind === 'river') riverFlags[index] = 1;
        if (label) {
          addLabel(index, label);
          addSource(index, ref);
        }
      }
    }
  }

  // --- Pass 2: per-tile coverage & decisions ---------------------------
  const sampleRadius = hexRadiusM;
  const candidates: number[] = [];
  const catCounts = new Int16Array(POLY_CATEGORIES.length);
  const labels = tileLabels;
  const sources = tileSources;

  const placePois = pois.filter((poi) => isPlaceTag(poi.tags.place));
  const townPois = pois.filter((poi) => TOWN_NAMES.has(poi.name));
  const commercialCount = new Uint8Array(tileCount);
  for (const poi of pois) {
    const commercial =
      poi.tags.shop !== undefined ||
      poi.tags.amenity !== undefined ||
      poi.tags.tourism === 'hotel' ||
      poi.tags.tourism === 'guest_house' ||
      poi.tags.tourism === 'attraction';
    if (!commercial) continue;
    const poiIndex = tileIndexAt(poi.point.x, poi.point.y);
    if (poiIndex < 0) continue;
    commercialCount[poiIndex]++;
  }

  const tiles: TileData[] = new Array(tileCount);
  const cover = (category: PolyCategory): number => {
    const index = CATEGORY_INDEX.get(category);
    return index === undefined ? 0 : catCounts[index] / COVERAGE_SAMPLES;
  };

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const index = row * cols + col;
      const center = hexCenter(layout, col, row);
      const cx = center.x + x0;
      const cy = center.y + y0;

      const totalCells = Math.max(1, hexCells[index]);
      const lakeFraction = lakeCells[index] / totalCells;
      const beachFraction = landCells[index] > 0 ? beachCells[index] / landCells[index] : 0;
      const meanLandShoreDistance =
        landCells[index] > 0 ? landDistanceSum[index] / landCells[index] : Infinity;
      const oceanSide = oceanSideFlags[index] === 1;
      const centreRaster = sampleRaster(raster, cx, cy);
      const centreShoreDistance = centreRaster.inBounds ? centreRaster.distance : 0;

      let centreCoastWay = -1;
      let base: BaseTerrainId;
      let feature: FeatureId | undefined;
      let improvement: ImprovementId = 'none';
      let resource: ResourceId | undefined;
      let origin: TileData['origin'] = 'derived';
      let water = false;
      const river = riverFlags[index] === 1;

      if (oceanSide) {
        water = true;
        base = centreShoreDistance < COAST_BAND_M ? 'coast' : 'ocean';
        origin = 'osm';
        resource = 'fish';
      } else if (lakeFraction >= LAKE_COVERAGE) {
        water = true;
        base = 'lake';
        origin = 'osm';
        resource = 'fish';
        // Name the water body on its tile (Mzimayi Estuary, ponds, ...). A
        // narrow estuary polygon may not contain the hex centre, so accept a
        // small distance as well.
        for (const poly of waterPolys) {
          if (!poly.named) continue;
          if (
            cx < poly.bbox.minX - 140 ||
            cx > poly.bbox.maxX + 140 ||
            cy < poly.bbox.minY - 140 ||
            cy > poly.bbox.maxY + 140
          ) {
            continue;
          }
          const near =
            ringContains(poly.outer, cx, cy) || distanceToRing(cx, cy, poly.outer) < 130;
          if (!near) continue;
          const name = poly.tags.name;
          if (name) {
            addLabel(index, name);
            addSource(index, { type: poly.refType, id: poly.id, tags: poly.tags });
          }
        }
      } else {
        // Land tile: sample polygon coverage on a 13-point lattice. Water and
        // beach coverage are already measured exactly on the raster above, so
        // this loop only needs to run for dry land.
        const tileBox: BBox = {
          minX: cx - layout.radius,
          minY: cy - layout.radius,
          maxX: cx + layout.radius,
          maxY: cy + layout.radius,
        };
        polyIndex.query(tileBox, candidates);
        catCounts.fill(0);
        for (let s = 0; s < SAMPLE_OFFSETS.length; s++) {
          const offset = SAMPLE_OFFSETS[s];
          const x = cx + offset.x * sampleRadius;
          const y = cy + offset.y * sampleRadius;
          let hitBits = 0;
          for (let ci = 0; ci < candidates.length; ci++) {
            const poly = polys[candidates[ci]];
            if (
              x < poly.bbox.minX ||
              x > poly.bbox.maxX ||
              y < poly.bbox.minY ||
              y > poly.bbox.maxY
            ) {
              continue;
            }
            if (!ringContains(poly.outer, x, y)) continue;
            let insideInner = false;
            for (let ii = 0; ii < poly.inner.length; ii++) {
              if (ringContains(poly.inner[ii], x, y)) {
                insideInner = true;
                break;
              }
            }
            if (insideInner) continue;
            hitBits |= poly.bit;
            if (poly.named) {
              const name = poly.tags.name;
              if (name) {
                addLabel(index, name);
                addSource(index, { type: poly.refType, id: poly.id, tags: poly.tags });
              }
            }
          }
          if (hitBits === 0) continue;
          for (let categoryIndex = 0; categoryIndex < POLY_CATEGORIES.length; categoryIndex++) {
            if (hitBits & (1 << categoryIndex)) catCounts[categoryIndex]++;
          }
        }

        // ---------------- Land tile -------------------------------------
        const built = cover('building');
        const residential = cover('residential');
        const retail = cover('retail');
        const industrial = cover('industrial');
        const farmland = cover('farmland');
        const orchard = cover('orchard');
        const forest = cover('forest') + cover('wood');
        const golf = cover('golf');
        const quarry = cover('quarry');
        const camp = cover('camp') + cover('resort');
        const wetland = cover('wetland');
        const farmyard = cover('farmyard');
        const airfield = cover('airfield');
        const pitch = cover('pitch');
        const parking = cover('parking');
        const streets = streetMetres[index];

        const inland = Number.isFinite(meanLandShoreDistance) ? meanLandShoreDistance : 0;
        const hasPolyCoverage =
          Math.max(
            residential,
            retail,
            industrial,
            farmland,
            orchard,
            forest,
            golf,
            quarry,
            camp,
            wetland,
            farmyard,
            airfield,
            pitch,
            built,
          ) >= 0.12;

        // Base terrain: coastal plain, inland plains, then the ridge.
        base = 'grassland';
        if (inland >= HILLS_BAND_M) base = 'hills';
        else if (inland >= PLAINS_BAND_M) base = 'plains';
        if (quarry >= 0.15 || (forest >= 0.15 && inland >= HILLS_BAND_M)) base = 'hills';

        // Natural features (one per tile, Civ-style).
        if (beachFraction >= 0.12 && residential < 0.25 && retail < 0.15) {
          feature = 'beach';
        } else if (wetland >= 0.15) {
          feature = 'marsh';
        } else if (forest >= 0.15) {
          feature = 'forest';
        } else if (inland < 280 && built < 0.2 && residential < 0.25 && hash01(col, row, 3) < 0.34) {
          feature = 'jungle';
        } else if (inland >= 280 && inland < 720 && residential < 0.2 && hash01(col, row, 4) < 0.16) {
          feature = 'forest';
        }

        // Improvements: explicit polygons first, then town core, then the
        // broad residential fabric (towns are compact; suburbs are the bulk).
        const nearTownCore = nearestPlaceDistance(townPois, cx, cy) < TOWN_CORE_REACH_M;
        const commercialHere = commercialCount[index] ?? 0;
        const townCore =
          nearTownCore &&
          (retail >= 0.08 ||
            commercialHere >= 2 ||
            (commercialHere >= 1 && streets >= 320) ||
            (built >= 0.2 && streets >= 260) ||
            streets >= 720);

        if (camp >= 0.15) {
          improvement = 'camp';
          origin = 'osm';
        } else if (quarry >= 0.15) {
          improvement = 'quarry';
          resource = 'stone';
          origin = 'osm';
        } else if (golf >= 0.15) {
          improvement = 'golf';
          origin = 'osm';
        } else if (airfield >= 0.2) {
          improvement = 'none';
          origin = 'osm';
        } else if (retail >= 0.12) {
          improvement = 'town';
          origin = 'osm';
        } else if (townCore) {
          improvement = 'town';
          origin = commercialHere > 0 ? 'osm' : 'derived';
        } else if (built >= 0.08 || residential >= 0.12) {
          improvement = 'suburb';
          origin = 'osm';
        } else if (orchard >= 0.2) {
          improvement = 'plantation';
          origin = 'osm';
        } else if (farmland >= 0.25 || farmyard >= 0.2) {
          improvement = 'farm';
          origin = 'osm';
        } else {
          // No polygon drove this tile: use street density for urban fill,
          // but only near a mapped settlement (rural roads are everywhere).
          const urbanScore =
            built * 2.5 +
            residential * 1.6 +
            retail * 4 +
            industrial * 2 +
            pitch * 0.6 +
            parking * 0.5 +
            streets / 300;
          const nearSettlement = nearestPlaceDistance(placePois, cx, cy) < URBAN_REACH_M;
          if (nearTownCore && (urbanScore >= 1.4 || streets >= TOWN_STREET_DENSITY)) {
            improvement = 'town';
            origin = 'derived';
          } else if (nearSettlement && (urbanScore >= 0.5 || streets >= SUBURB_STREET_DENSITY)) {
            improvement = 'suburb';
            origin = 'derived';
          } else if (feature === 'beach') {
            origin = 'derived';
          } else {
            origin = hasPolyCoverage ? 'osm' : 'derived';
          }
        }

        // Marsh / floodplain heuristics near water and rivers.
        if (feature !== 'beach') {
          const lakeDist = nearestWaterDistance(waterPolys, cx, cy, MARSH_BAND_M + 40);
          if (wetland >= 0.15 || lakeDist < MARSH_BAND_M) {
            feature = 'marsh';
            if (!resource) resource = 'crab';
            if (improvement === 'none') origin = 'derived';
          } else if (nearestRiverDistance(riverLines, cx, cy, FLOODPLAIN_BAND_M + 30) < FLOODPLAIN_BAND_M) {
            if (feature !== 'forest' && feature !== 'jungle' && feature !== 'marsh') {
              feature = 'floodplain';
            }
            if (!resource && hash01(col, row, 5) < 0.3) resource = 'clay';
            if (improvement === 'none') origin = 'derived';
          }
        }

        // Resources by terrain/improvement rule.
        if (!resource) {
          if (improvement === 'plantation') {
            const inlandOrchard = orchard >= 0.2 && inland >= HILLS_BAND_M;
            resource = inlandOrchard && hash01(col, row, 7) < 0.45 ? 'banana' : 'sugar';
          } else if (improvement === 'farm') {
            if (base === 'plains' || inland >= PLAINS_BAND_M) {
              if (hash01(col, row, 8) < 0.22) resource = 'cattle';
            } else if (hash01(col, row, 9) < 0.14) {
              resource = 'cattle';
            }
          } else if (feature === 'forest' || feature === 'jungle') {
            if (hash01(col, row, 10) < 0.5) resource = 'timber';
          } else if (feature === 'marsh') {
            resource = 'crab';
          } else if (base === 'hills') {
            if (hash01(col, row, 11) < 0.22) resource = 'stone';
          } else if (feature === 'floodplain') {
            if (hash01(col, row, 12) < 0.3) resource = 'clay';
          } else if (river && hash01(col, row, 13) < 0.18) {
            resource = 'clay';
          }
        }

      }

      // Coastline source reference for shoreline tiles.
      if ((water || feature === 'beach') && centreRaster.coastWayId >= 0) {
        centreCoastWay = centreRaster.coastWayId;
      }
      if ((water || feature === 'beach') && centreCoastWay >= 0) {
        const tags = coastTagsById.get(centreCoastWay);
        if (tags) addSource(index, { type: 'way', id: centreCoastWay, tags });
      }

      const latLon = unproject(projection, cx, cy);
      tiles[index] = {
        key: `${col},${row}`,
        col,
        row,
        x: cx,
        y: cy,
        lat: latLon.lat,
        lon: latLon.lon,
        base,
        ...(feature ? { feature } : {}),
        improvement,
        routes: routesFromFlags(routeFlags[index], ROUTE_MOTORWAY, ROUTE_ROAD, ROUTE_RAIL),
        ...(resource ? { resource } : {}),
        ...(river ? { river: true } : {}),
        water,
        sources: sources[index],
        labels: labels[index],
        origin,
      };
      // `river` marks waterway lines; keep it on the estuary/lake tiles but
      // never on the open sea or the surf zone.
      if (tiles[index].river && (base === 'ocean' || base === 'coast')) {
        delete tiles[index].river;
      }
    }
  }

  // --- Pass 3: place-node labels & sources -----------------------------
  for (const poi of pois) {
    const index = tileIndexAt(poi.point.x, poi.point.y);
    if (index < 0) continue;
    addLabel(index, poi.name);
    addSource(index, { type: 'node', id: poi.id, tags: poi.tags });
  }

  // Camp sites are mapped as nodes, not polygons: stamp them onto their tile.
  for (const poi of pois) {
    const isCamp = poi.tags.tourism === 'camp_site' || poi.tags.tourism === 'caravan_site';
    if (!isCamp) continue;
    const index = tileIndexAt(poi.point.x, poi.point.y);
    if (index < 0) continue;
    const tile = tiles[index];
    if (tile.water) continue;
    tile.improvement = 'camp';
    tile.origin = 'osm';
    addLabel(index, poi.name);
    addSource(index, { type: 'node', id: poi.id, tags: poi.tags });
  }

  // --- Pass 4: bay names on water tiles, fishing grounds ----------------
  const bays = pois.filter((poi) => poi.tags.natural === 'bay');
  for (let index = 0; index < tileCount; index++) {
    const tile = tiles[index];
    if (!tile.water) continue;
    for (const bay of bays) {
      const dx = bay.point.x - tile.x;
      const dy = bay.point.y - tile.y;
      if (dx * dx + dy * dy <= 800 * 800) {
        addLabel(index, bay.name);
        addSource(index, { type: 'node', id: bay.id, tags: bay.tags });
      }
    }
  }

  // Fishing grounds: shallow coast adjacent to a beach, near a town centre.
  const townCentres = pois.filter((poi) => TOWN_NAMES.has(poi.name));
  for (let index = 0; index < tileCount; index++) {
    const tile = tiles[index];
    if (tile.base !== 'coast' || tile.improvement !== 'none') continue;
    let nextToBeach = false;
    for (const offset of NEIGHBOUR_OFFSETS) {
      const n = neighbourTile(tiles, cols, rows, tile.col, tile.row, offset);
      if (n && n.feature === 'beach') {
        nextToBeach = true;
        break;
      }
    }
    if (!nextToBeach) continue;
    let nearTown = false;
    for (const town of townCentres) {
      const dx = town.point.x - tile.x;
      const dy = town.point.y - tile.y;
      if (dx * dx + dy * dy <= 1200 * 1200) {
        nearTown = true;
        break;
      }
    }
    if (nearTown) {
      tile.improvement = 'fishing';
      tile.resource = 'fish';
      tile.origin = 'derived';
    }
  }

  // --- Pass 4b: keep town cores compact --------------------------------
  // Polygon coverage alone can crown a whole mall catchment as 'town'. Cap
  // each settlement to its six most urban tiles; everything else that was
  // crowned becomes the surrounding suburb.
  const townNodes = pois.filter((poi) => isPlaceTag(poi.tags.place) && TOWN_NAMES.has(poi.name));
  if (townNodes.length > 0) {
    const assignments = new Map<number, number[]>();
    for (let index = 0; index < tileCount; index++) {
      const tile = tiles[index];
      if (tile.improvement !== 'town') continue;
      let nearestNode = -1;
      let nearestDist = Infinity;
      for (let n = 0; n < townNodes.length; n++) {
        const dx = tile.x - townNodes[n].point.x;
        const dy = tile.y - townNodes[n].point.y;
        const dist = dx * dx + dy * dy;
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestNode = n;
        }
      }
      const reach = (TOWN_CORE_REACH_M * 1.4) ** 2;
      if (nearestNode < 0 || nearestDist > reach) {
        tile.improvement = 'suburb';
        continue;
      }
      const list = assignments.get(nearestNode);
      if (list) list.push(index);
      else assignments.set(nearestNode, [index]);
    }
    const scored = new Map<number, Array<{ index: number; score: number }>>();
    for (const [node, indices] of assignments) {
      scored.set(
        node,
        indices.map((index) => ({
          index,
          score:
            streetMetres[index] / 200 +
            (commercialCount[index] ?? 0) * 1.6 +
            (tiles[index].origin === 'osm' ? 0.3 : 0),
        })),
      );
    }
    const TOWN_CORE_TILES = 6;
    for (const list of scored.values()) {
      list.sort((a, b) => b.score - a.score);
      for (let i = TOWN_CORE_TILES; i < list.length; i++) {
        tiles[list[i].index].improvement = 'suburb';
      }
    }
  }

  // --- Pass 5: cities ---------------------------------------------------
  const byKey = new Map<string, TileData>();
  for (const tile of tiles) byKey.set(tile.key, tile);
  const cities = resolveCities(pois, layout, x0, y0, cols, rows, byKey);

  // --- Counts -----------------------------------------------------------
  const counts: Record<string, number> = {
    tiles: tiles.length,
    cities: cities.length,
    land: 0,
    water: 0,
    river: 0,
  };
  for (const tile of tiles) {
    counts[tile.base] = (counts[tile.base] ?? 0) + 1;
    if (tile.feature) counts[tile.feature] = (counts[tile.feature] ?? 0) + 1;
    if (tile.improvement !== 'none') {
      counts[tile.improvement] = (counts[tile.improvement] ?? 0) + 1;
    }
    for (const route of tile.routes) counts[route] = (counts[route] ?? 0) + 1;
    if (tile.water) counts.water++;
    else counts.land++;
    if (tile.river) counts.river++;
    if (tile.resource) {
      counts.resource = (counts.resource ?? 0) + 1;
      counts[tile.resource] = (counts[tile.resource] ?? 0) + 1;
    }
  }

  const notes = [
    'Shoreline reconstructed from OSM natural=coastline ways and ocean flood-filled from the east edge; coast is water within ~300 m of the waterline, ocean beyond.',
    'Beach tiles are a ~60 m landward band behind the waterline (heuristic, not an OSM beach polygon).',
    'No elevation source is bundled, so elevationM is undefined and hills/plains are derived from distance inland plus forest cover (ridge band starts ~2.4-3.4 km from the sea).',
    'Building footprints are sparse in this rural stretch; urban density is supplemented by residential landuse and mapped street density.',
    'River tiles come from waterway=river/stream lines; marsh and floodplain are distance heuristics around lakes/estuary and rivers.',
  ];

  return { hexRadiusM, cols, rows, tiles, cities, counts, notes };
}

/* ------------------------------------------------------------------ *
 * Helpers used by the classifier
 * ------------------------------------------------------------------ */

function routesFromFlags(
  flags: number,
  motorwayBit: number,
  roadBit: number,
  railBit: number,
): RouteId[] {
  const routes: RouteId[] = [];
  if (flags & motorwayBit) routes.push('motorway');
  if (flags & roadBit) routes.push('road');
  if (flags & railBit) routes.push('rail');
  return routes;
}

function lineLabel(line: MetricLine): string | undefined {
  if (line.tags.name) return line.tags.name;
  if (line.kind === 'motorway' && line.tags.ref) return line.tags.ref;
  if (line.kind === 'road' && line.tags.ref) return line.tags.ref;
  return undefined;
}

function isPlaceTag(value: string | undefined): boolean {
  return (
    value === 'town' ||
    value === 'suburb' ||
    value === 'village' ||
    value === 'hamlet' ||
    value === 'neighbourhood'
  );
}

function nearestPlaceDistance(places: MetricPoi[], x: number, y: number): number {
  let best = Infinity;
  for (const place of places) {
    const dx = place.point.x - x;
    const dy = place.point.y - y;
    const distance = Math.hypot(dx, dy);
    if (distance < best) best = distance;
  }
  return best;
}

function nearestWaterDistance(
  waterPolys: MetricPoly[],
  x: number,
  y: number,
  maxDistance: number,
): number {
  let best = Infinity;
  for (const poly of waterPolys) {
    if (
      poly.bbox.minX - maxDistance > x ||
      poly.bbox.maxX + maxDistance < x ||
      poly.bbox.minY - maxDistance > y ||
      poly.bbox.maxY + maxDistance < y
    ) {
      continue;
    }
    if (ringContains(poly.outer, x, y)) return 0;
    const distance = distanceToRing(x, y, poly.outer);
    if (distance < best) best = distance;
  }
  return best;
}

function nearestRiverDistance(
  riverLines: MetricLine[],
  x: number,
  y: number,
  maxDistance: number,
): number {
  let best = Infinity;
  for (const line of riverLines) {
    if (
      line.bbox.minX - maxDistance > x ||
      line.bbox.maxX + maxDistance < x ||
      line.bbox.minY - maxDistance > y ||
      line.bbox.maxY + maxDistance < y
    ) {
      continue;
    }
    for (let i = 1; i < line.points.length; i++) {
      const distance = segmentDistance(x, y, line.points[i - 1], line.points[i]);
      if (distance < best) best = distance;
      if (best === 0) return 0;
    }
  }
  return best;
}

/** Axial neighbour offsets expressed as (dq, dr) pairs for hexSpiral-free walks. */
const NEIGHBOUR_OFFSETS: Array<{ dq: number; dr: number }> = [
  { dq: 1, dr: 0 },
  { dq: 1, dr: -1 },
  { dq: 0, dr: -1 },
  { dq: -1, dr: 0 },
  { dq: -1, dr: 1 },
  { dq: 0, dr: 1 },
];

function neighbourTile(
  tiles: TileData[],
  cols: number,
  rows: number,
  col: number,
  row: number,
  offset: { dq: number; dr: number },
): TileData | null {
  // Convert odd-row offset → axial, step, convert back.
  const q = col - (row - (row & 1)) / 2;
  const r = row;
  const nq = q + offset.dq;
  const nr = r + offset.dr;
  const ncol = nq + (nr - (nr & 1)) / 2;
  if (ncol < 0 || nr < 0 || ncol >= cols || nr >= rows) return null;
  return tiles[nr * cols + ncol] ?? null;
}

/* ------------------------------------------------------------------ *
 * Cities
 * ------------------------------------------------------------------ */

function resolveCities(
  pois: MetricPoi[],
  layout: HexLayout,
  x0: number,
  y0: number,
  cols: number,
  rows: number,
  byKey: Map<string, TileData>,
): CityInfo[] {
  const placePois = pois.filter((poi) => isPlaceTag(poi.tags.place));

  // First pass: locate every place node on the grid and give it a centre.
  const centres: Array<{
    poi: MetricPoi;
    hex: { col: number; row: number };
    x: number;
    y: number;
  }> = [];
  for (const poi of placePois) {
    const hex = worldToHexRounded(layout, poi.point.x - x0, poi.point.y - y0);
    if (hex.col < 0 || hex.col >= cols || hex.row < 0 || hex.row >= rows) continue;
    const center = hexCenter(layout, hex.col, hex.row);
    centres.push({ poi, hex, x: center.x + x0, y: center.y + y0 });
  }

  const cities: CityInfo[] = [];
  for (const centre of centres) {
    const tileKeys: string[] = [];
    let builtUp = 0;
    for (const ringHex of hexSpiral(centre.hex, 3)) {
      if (ringHex.col < 0 || ringHex.row < 0 || ringHex.col >= cols || ringHex.row >= rows) {
        continue;
      }
      const key = `${ringHex.col},${ringHex.row}`;
      tileKeys.push(key);
      const tile = byKey.get(key);
      if (!tile || (tile.improvement !== 'town' && tile.improvement !== 'suburb')) continue;
      // Voronoi split: a built-up tile counts towards the nearest settlement,
      // so Scottburgh and Scottburgh South do not report the same cluster.
      let nearest = true;
      for (const other of centres) {
        if (other === centre) continue;
        const dxOther = tile.x - other.x;
        const dyOther = tile.y - other.y;
        const dxSelf = tile.x - centre.x;
        const dySelf = tile.y - centre.y;
        if (dxOther * dxOther + dyOther * dyOther < dxSelf * dxSelf + dySelf * dySelf) {
          nearest = false;
          break;
        }
      }
      if (nearest) builtUp++;
    }
    if (tileKeys.length === 0) continue;

    const kind: CityInfo['kind'] = TOWN_NAMES.has(centre.poi.name) ? 'town' : 'suburb';
    // Civ-style size estimate from mapped built-up tiles (not a census figure).
    // Suburbs scale slightly below towns so the hierarchy reads correctly.
    const scale = kind === 'town' ? 1 : 0.75;
    const population = Math.max(150, Math.round((200 + builtUp * 300) * scale));

    cities.push({
      name: centre.poi.name,
      lat: centre.poi.lat,
      lon: centre.poi.lon,
      population,
      tileKeys,
      kind,
      tagline:
        CITY_TAGLINES[centre.poi.name] ??
        (kind === 'town' ? 'Town on the uMdoni coast' : 'Suburb of the uMdoni coast'),
    });
  }

  // Towns first, then larger populations, so the sidebar reads naturally.
  cities.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'town' ? -1 : 1;
    return b.population - a.population;
  });
  return cities;
}
