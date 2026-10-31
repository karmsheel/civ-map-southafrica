/**
 * Map overlays: hex grid, Civ-style territory borders, routes (road / N2 /
 * railway), yield pips, resources, labels, city banners, hover and selection.
 *
 * Static linework (grid, routes, territory borders) is baked into `Path2D`
 * objects in world metres once per world and then stroked through the camera
 * transform — one draw call per layer regardless of tile count. Yield and
 * resource glyphs are pre-rendered into tiny sprite canvases so a fully
 * zoomed-out map with 2 000 tiles still costs only `drawImage` calls.
 */

import { createProjection, project, type Projection } from '../core/geo.ts';
import type { HexLayout } from '../core/hex.ts';
import {
  BASE_TERRAIN,
  FEATURES,
  IMPROVEMENTS,
  RESOURCES,
  ROUTES,
} from '../core/terrain.ts';
import type { CityInfo, LayerState, ResourceId, TileData, WorldModel } from '../core/types.ts';
import { DIR_EDGE, deriveGridOrigin, hexCornersAt, neighborAt } from './patterns.ts';
import {
  CITY_COLORS,
  FONT_DISPLAY,
  FONT_UI,
  INK,
  YIELD_FOOD,
  YIELD_FOOD_DARK,
  YIELD_GOLD,
  YIELD_GOLD_DARK,
  YIELD_GLYPH,
  YIELD_PRODUCTION,
  YIELD_PRODUCTION_DARK,
  hexToRgb,
  withAlpha,
} from './theme.ts';

/** The camera, in the units the canvas overlay code needs. */
export interface ViewTransform {
  /** CSS pixels per world metre. */
  scale: number;
  /** Screen position (CSS px) of the camera centre. */
  anchorX: number;
  anchorY: number;
  /** Camera centre in world metres. */
  centerX: number;
  centerY: number;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
}

type YieldKind = 'food' | 'production' | 'gold';

interface CityVisual {
  city: CityInfo;
  color: string;
  anchorX: number;
  anchorY: number;
  tint: Path2D;
  boundary: Path2D;
}

interface LabelEntry {
  text: string;
  x: number;
  y: number;
  priority: number;
}

interface RoutePaths {
  motorway: Path2D;
  road: Path2D;
  rail: Path2D;
  sleepers: Path2D;
}

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ *
 * Small sprite cache for yield pips
 * ------------------------------------------------------------------ */

interface Sprite {
  canvas: HTMLCanvasElement;
  size: number;
}

class SpriteCache {
  private readonly map = new Map<string, Sprite>();

  get(kind: YieldKind, cssSize: number, dpr: number): Sprite {
    const size = Math.max(8, Math.round(cssSize * 2) / 2);
    const density = Math.round(dpr * 2) / 2;
    const key = `${kind}:${size}:${density}`;
    const hit = this.map.get(key);
    if (hit) return hit;
    const sprite = renderYieldSprite(kind, size, density);
    this.map.set(key, sprite);
    return sprite;
  }
}

/**
 * Resource badges are pre-rendered once per (resource, size, DPR) and blitted;
 * drawing the vector glyphs directly for every visible tile was the single
 * most expensive part of a pan frame.
 */
class ResourceSpriteCache {
  private readonly map = new Map<string, Sprite>();

  get(id: ResourceId, cssSize: number, dpr: number): Sprite {
    const size = Math.max(9, Math.round(cssSize * 2) / 2);
    const density = Math.round(dpr * 2) / 2;
    const key = `${id}:${size}:${density}`;
    const hit = this.map.get(key);
    if (hit) return hit;
    const sprite = renderResourceSprite(id, size, density);
    this.map.set(key, sprite);
    return sprite;
  }
}

function renderYieldSprite(kind: YieldKind, cssSize: number, dpr: number): Sprite {
  const canvas = document.createElement('canvas');
  const dev = Math.max(4, Math.ceil(cssSize * dpr));
  canvas.width = dev;
  canvas.height = dev;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { canvas, size: cssSize };

  // Work in unit space: the badge disc is radius 1.
  ctx.setTransform(dev / 2, 0, 0, dev / 2, dev / 2, dev / 2);

  // Slight drop shadow to lift the pip off the terrain.
  ctx.beginPath();
  ctx.arc(0.05, 0.09, 0.95, 0, TAU);
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fill();

  const palette: Record<YieldKind, [string, string, string]> = {
    food: [YIELD_FOOD, YIELD_FOOD_DARK, YIELD_GLYPH],
    production: [YIELD_PRODUCTION, YIELD_PRODUCTION_DARK, YIELD_GLYPH],
    gold: [YIELD_GOLD, YIELD_GOLD_DARK, '#4a3306'],
  };
  const [light, dark, glyph] = palette[kind];

  // Dark rim.
  ctx.beginPath();
  ctx.arc(0, 0, 0.98, 0, TAU);
  ctx.fillStyle = 'rgba(22,17,9,0.9)';
  ctx.fill();

  const g = ctx.createLinearGradient(0, -1, 0, 1);
  g.addColorStop(0, light);
  g.addColorStop(1, dark);
  ctx.beginPath();
  ctx.arc(0, 0, 0.84, 0, TAU);
  ctx.fillStyle = g;
  ctx.fill();

  // Top highlight lip.
  ctx.beginPath();
  ctx.arc(0, 0, 0.84, Math.PI * 1.06, Math.PI * 1.62);
  ctx.strokeStyle = 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 0.1;
  ctx.stroke();

  ctx.fillStyle = glyph;
  ctx.strokeStyle = glyph;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'food') {
    // Wheat sheaf.
    ctx.lineWidth = 0.15;
    ctx.beginPath();
    ctx.moveTo(0, 0.62);
    ctx.lineTo(0, -0.34);
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      const y = 0.2 - i * 0.25;
      const lift = 0.1;
      ctx.beginPath();
      ctx.ellipse(-0.19, y, 0.17, 0.07, -0.5, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0.19, y, 0.17, 0.07, 0.5, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-0.2, y + lift * 0.4);
      ctx.lineTo(0, y + lift);
      ctx.moveTo(0.2, y + lift * 0.4);
      ctx.lineTo(0, y + lift);
      ctx.lineWidth = 0.09;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(0, -0.48, 0.13, 0.22, 0, 0, TAU);
    ctx.fill();
  } else if (kind === 'production') {
    // Hammer.
    ctx.save();
    ctx.rotate(-0.62);
    ctx.fillRect(-0.09, -0.06, 0.18, 0.68);
    ctx.beginPath();
    ctx.roundRect(-0.36, -0.42, 0.72, 0.28, 0.07);
    ctx.fill();
    ctx.restore();
  } else {
    // Stack of coins.
    ctx.beginPath();
    ctx.ellipse(0, 0.2, 0.42, 0.15, 0, 0, TAU);
    ctx.fillStyle = '#f7e7a6';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, 0.05, 0.42, 0.15, 0, 0, TAU);
    ctx.fillStyle = '#fff3c2';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, -0.1, 0.42, 0.15, 0, 0, TAU);
    ctx.fillStyle = '#fff9dc';
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,64,10,0.6)';
    ctx.lineWidth = 0.06;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0.2, -0.1);
    ctx.lineTo(0.2, 0.18);
    ctx.strokeStyle = 'rgba(90,64,10,0.45)';
    ctx.lineWidth = 0.05;
    ctx.stroke();
  }

  return { canvas, size: cssSize };
}

function renderResourceSprite(id: ResourceId, cssSize: number, dpr: number): Sprite {
  const canvas = document.createElement('canvas');
  const dev = Math.max(4, Math.ceil(cssSize * dpr));
  canvas.width = dev;
  canvas.height = dev;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { canvas, size: cssSize };
  ctx.setTransform(dev / 2, 0, 0, dev / 2, dev / 2, dev / 2);

  const def = RESOURCES[id];
  // Civ-style resource tokens: coloured disc (bonus green / luxury gold /
  // strategic copper / aquatic blue) with a thin dark rim and a cream glyph.
  const aquatic = id === 'fish' || id === 'shellfish' || id === 'crab';
  const light = aquatic
    ? '#8fd2e0'
    : def.kind === 'luxury'
      ? '#eccd6a'
      : def.kind === 'strategic'
        ? '#d08a48'
        : '#8ec45a';
  const dark = aquatic
    ? '#2f6e86'
    : def.kind === 'luxury'
      ? '#9c7618'
      : def.kind === 'strategic'
        ? '#7c4a1c'
        : '#43752a';

  ctx.beginPath();
  ctx.arc(0.07, 0.12, 0.97, 0, TAU);
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.fillStyle = 'rgba(18,13,7,0.92)';
  ctx.fill();

  const disc = ctx.createLinearGradient(0, -1, 0, 1);
  disc.addColorStop(0, light);
  disc.addColorStop(1, dark);
  ctx.beginPath();
  ctx.arc(0, 0, 0.84, 0, TAU);
  ctx.fillStyle = disc;
  ctx.fill();
  ctx.strokeStyle = 'rgba(24,18,8,0.6)';
  ctx.lineWidth = 0.08;
  ctx.stroke();

  ctx.fillStyle = '#fff8e2';
  ctx.strokeStyle = '#fff8e2';
  ctx.lineWidth = 0.13;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawResourceGlyph(ctx, id);
  return { canvas, size: cssSize };
}

/* ------------------------------------------------------------------ *
 * Overlay renderer
 * ------------------------------------------------------------------ */

export class OverlayRenderer {
  private world: WorldModel;
  private layout: HexLayout;
  private projection: Projection;
  /** Classifier grid origin (tile coordinates minus canonical hex centres). */
  private origin = { x: 0, y: 0 };
  private gridPath = new Path2D();
  private routes: RoutePaths = {
    motorway: new Path2D(),
    road: new Path2D(),
    rail: new Path2D(),
    sleepers: new Path2D(),
  };
  private cities: CityVisual[] = [];
  private labels: LabelEntry[] = [];
  /** Stars: 3 int8 per tile (food, production, gold). */
  private yields = new Int8Array(0);
  private sprites = new SpriteCache();
  private resourceSprites = new ResourceSpriteCache();

  constructor(world: WorldModel, layout: HexLayout) {
    this.world = world;
    this.layout = layout;
    this.projection = createProjection(world.center);
    this.rebuild();
  }

  setWorld(world: WorldModel, layout: HexLayout): void {
    if (world === this.world && layout === this.layout) return;
    this.world = world;
    this.layout = layout;
    this.projection = createProjection(world.center);
    this.rebuild();
  }

  private rebuild(): void {
    this.origin = deriveGridOrigin(this.world, this.layout);
    this.buildGrid();
    this.buildRoutes();
    this.buildCities();
    this.buildLabels();
    this.buildYields();
  }

  /* ----------------------------- geometry ---------------------------- */

  private buildGrid(): void {
    const path = new Path2D();
    const { layout } = this;
    for (const tile of this.world.tiles) {
      const corners = hexCornersAt(layout, tile.x, tile.y);
      path.moveTo(corners[0].x, corners[0].y);
      for (let i = 1; i < 6; i++) path.lineTo(corners[i].x, corners[i].y);
      path.closePath();
    }
    this.gridPath = path;
  }

  /** Centres of the settlements in tile coordinates. */
  private cityAnchors(): Array<{ x: number; y: number }> {
    const anchors: Array<{ x: number; y: number }> = [];
    for (const city of this.world.cities) {
      let sumX = 0;
      let sumY = 0;
      let count = 0;
      for (const key of city.tileKeys) {
        const tile = this.world.byKey.get(key);
        if (!tile) continue;
        sumX += tile.x;
        sumY += tile.y;
        count++;
      }
      if (count > 0) {
        anchors.push({ x: sumX / count, y: sumY / count });
      } else {
        const p = project(this.projection, city.lat, city.lon);
        anchors.push({ x: p.x + this.origin.x, y: p.y + this.origin.y });
      }
    }
    return anchors;
  }

  private buildRoutes(): void {
    const motorway = new Path2D();
    const road = new Path2D();
    const rail = new Path2D();
    const sleepers = new Path2D();
    const radius = this.layout.radius;

    const addSegment = (path: Path2D, a: TileData, b: TileData): void => {
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
    };

    const addSleepers = (a: TileData, b: TileData): void => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const spacing = radius * 0.3;
      const half = radius * 0.08;
      const count = Math.max(1, Math.floor(len / spacing));
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const cx = a.x + dx * t;
        const cy = a.y + dy * t;
        sleepers.moveTo(cx - uy * half, cy + ux * half);
        sleepers.lineTo(cx + uy * half, cy - ux * half);
      }
    };

    // Motorway and railway are linear corridors: connecting every adjacent
    // pair keeps them continuous across the map.
    for (const tile of this.world.tiles) {
      for (let dir = 0; dir < 6; dir++) {
        const other = neighborAt(this.world, tile.col, tile.row, dir);
        if (!other) continue;
        if (other.row < tile.row || (other.row === tile.row && other.col <= tile.col)) {
          continue;
        }
        const common = tile.routes.filter((r) => other.routes.includes(r));
        if (common.includes('motorway')) addSegment(motorway, tile, other);
        else if (common.includes('rail')) {
          addSegment(rail, tile, other);
          addSleepers(tile, other);
        }
      }
    }

    /*
     * Minor roads: connecting every adjacent pair with a `road` flag produces
     * a triangulated lattice over the cane fields. Instead each road tile
     * links to the single neighbour that moves it closer to the nearest
     * settlement (ties broken by tile order), producing a dendritic street
     * network that drains into Park Rynie / Scottburgh like Civ roads do.
     */
    const anchors = this.cityAnchors();
    const cityDistance = new Map<string, number>();
    const distanceToCity = (tile: TileData): number => {
      const cached = cityDistance.get(tile.key);
      if (cached !== undefined) return cached;
      let best = Infinity;
      for (const anchor of anchors) {
        const dx = tile.x - anchor.x;
        const dy = tile.y - anchor.y;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      if (!Number.isFinite(best)) best = 0;
      cityDistance.set(tile.key, best);
      return best;
    };

    const roadSegments = new Set<string>();
    const addRoad = (a: TileData, b: TileData): void => {
      const first = a.row < b.row || (a.row === b.row && a.col < b.col) ? a : b;
      const second = first === a ? b : a;
      const key = `${first.key}|${second.key}`;
      if (roadSegments.has(key)) return;
      roadSegments.add(key);
      addSegment(road, first, second);
    };

    const tieBreak = (tile: TileData): number => tile.row * 10000 + tile.col;
    for (const tile of this.world.tiles) {
      if (!tile.routes.includes('road')) continue;
      const own = distanceToCity(tile);
      const ownTie = tieBreak(tile);
      let parent: TileData | null = null;
      let parentDistance = Infinity;
      let nearest: TileData | null = null;
      let nearestDistance = Infinity;
      for (let dir = 0; dir < 6; dir++) {
        const other = neighborAt(this.world, tile.col, tile.row, dir);
        if (!other || !other.routes.includes('road')) continue;
        const d = distanceToCity(other);
        if (d < nearestDistance) {
          nearestDistance = d;
          nearest = other;
        }
        // Only link "downhill" towards a settlement; on a tie break by tile
        // order so the graph can never cycle.
        if (d < own - 1e-6 || (Math.abs(d - own) <= 1e-6 && tieBreak(other) < ownTie)) {
          if (d < parentDistance) {
            parentDistance = d;
            parent = other;
          }
        }
      }
      if (parent) addRoad(tile, parent);
      else if (nearest && nearest !== tile) addRoad(tile, nearest);
    }

    this.routes = { motorway, road, rail, sleepers };
  }

  private buildCities(): void {
    const visuals: CityVisual[] = [];
    const colors = CITY_COLORS;
    this.world.cities.forEach((city, index) => {
      const tileSet = new Set(city.tileKeys);
      const tint = new Path2D();
      const boundary = new Path2D();
      let sumX = 0;
      let sumY = 0;
      let count = 0;

      for (const key of city.tileKeys) {
        const tile = this.world.byKey.get(key);
        if (!tile) continue;
        sumX += tile.x;
        sumY += tile.y;
        count++;
        const corners = hexCornersAt(this.layout, tile.x, tile.y);
        tint.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 6; i++) tint.lineTo(corners[i].x, corners[i].y);
        tint.closePath();

        for (let dir = 0; dir < 6; dir++) {
          const other = neighborAt(this.world, tile.col, tile.row, dir);
          if (other && tileSet.has(other.key)) continue;
          const edge = DIR_EDGE[dir];
          const a = corners[edge];
          const b = corners[(edge + 1) % 6];
          boundary.moveTo(a.x, a.y);
          boundary.lineTo(b.x, b.y);
        }
      }

      let anchorX: number;
      let anchorY: number;
      if (count > 0) {
        anchorX = sumX / count;
        anchorY = sumY / count;
      } else {
        const p = project(this.projection, city.lat, city.lon);
        anchorX = p.x + this.origin.x;
        anchorY = p.y + this.origin.y;
      }

      visuals.push({
        city,
        color: colors[index % colors.length],
        anchorX,
        anchorY,
        tint,
        boundary,
      });
    });
    this.cities = visuals;
  }

  private buildLabels(): void {
    const entries: LabelEntry[] = [];
    const seen = new Set<string>();
    for (const tile of this.world.tiles) {
      if (tile.labels.length === 0) continue;
      const raw = tile.labels[0].trim();
      if (!raw || raw.length > 26 || seen.has(raw)) continue;
      seen.add(raw);
      const priority =
        tile.improvement === 'town' ? 3 : tile.improvement === 'suburb' ? 2 : 1;
      entries.push({ text: raw, x: tile.x, y: tile.y, priority });
    }
    entries.sort((a, b) => b.priority - a.priority);
    this.labels = entries.slice(0, 180);
  }

  private buildYields(): void {
    const tiles = this.world.tiles;
    const data = new Int8Array(tiles.length * 3);
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const base = BASE_TERRAIN[tile.base].yields;
      let food = base.food;
      let production = base.production;
      let gold = base.gold;
      if (tile.feature) {
        const f = FEATURES[tile.feature].yields;
        food += f.food ?? 0;
        production += f.production ?? 0;
        gold += f.gold ?? 0;
      }
      const improvement = IMPROVEMENTS[tile.improvement];
      if (improvement.id !== 'none') {
        food += improvement.yields.food ?? 0;
        production += improvement.yields.production ?? 0;
        gold += improvement.yields.gold ?? 0;
      }
      for (const route of tile.routes) {
        const r = ROUTES[route].yields;
        food += r.food ?? 0;
        production += r.production ?? 0;
        gold += r.gold ?? 0;
      }
      if (tile.resource) {
        const r = RESOURCES[tile.resource].yields;
        food += r.food ?? 0;
        production += r.production ?? 0;
        gold += r.gold ?? 0;
      }
      if (tile.river) gold += 1;
      data[i * 3] = Math.min(127, food);
      data[i * 3 + 1] = Math.min(127, production);
      data[i * 3 + 2] = Math.min(127, gold);
    }
    this.yields = data;
  }

  /* ----------------------------- drawing ----------------------------- */

  draw(
    ctx: CanvasRenderingContext2D,
    view: ViewTransform,
    layers: LayerState,
    selected: TileData | null,
    hovered: TileData | null,
    dpr: number,
  ): void {
    if (layers.cityBorders) this.drawTerritories(ctx, view, dpr);
    if (layers.routes) this.drawRoutes(ctx, view, dpr);
    if (layers.grid) this.drawGrid(ctx, view, dpr);

    if (layers.resources) this.drawResources(ctx, view, dpr);
    if (layers.yields) this.drawYields(ctx, view, dpr);
    if (layers.labels) this.drawLabels(ctx, view);

    this.drawCityBanners(ctx, view);

    if (hovered && (!selected || hovered.key !== selected.key)) {
      this.drawTileRing(ctx, view, hovered, 'hover');
    }
    if (selected) this.drawTileRing(ctx, view, selected, 'selected');
  }

  private setWorldTransform(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    ctx.setTransform(
      dpr * view.scale,
      0,
      0,
      dpr * view.scale,
      dpr * (view.anchorX - view.centerX * view.scale),
      dpr * (view.anchorY - view.centerY * view.scale),
    );
  }

  private drawGrid(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    ctx.save();
    this.setWorldTransform(ctx, view, dpr);
    const zoomBoost = Math.min(1.4, Math.max(1, view.scale * 6));
    ctx.lineWidth = (0.75 * zoomBoost) / view.scale;
    ctx.strokeStyle = 'rgba(8,16,20,0.24)';
    ctx.lineJoin = 'round';
    ctx.stroke(this.gridPath);
    ctx.restore();
  }

  private drawRoutes(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    ctx.save();
    this.setWorldTransform(ctx, view, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const w = (cssPx: number): number => cssPx / view.scale;
    const { motorway, road, rail, sleepers } = this.routes;
    const radiusCss = this.layout.radius * view.scale;

    // N2 motorway: dark casing, tarmac core, dashed centre line. Slightly
    // slimmer at overview zoom so it does not out-shout the terrain.
    const motorwayScale = radiusCss < 13 ? 0.78 : 1;
    ctx.strokeStyle = 'rgba(22,19,14,0.85)';
    ctx.lineWidth = w(8.4 * motorwayScale);
    ctx.stroke(motorway);
    ctx.strokeStyle = '#6a6356';
    ctx.lineWidth = w(6.2 * motorwayScale);
    ctx.stroke(motorway);
    ctx.setLineDash([w(7), w(7)]);
    ctx.strokeStyle = 'rgba(241,228,181,0.85)';
    ctx.lineWidth = w(1.4);
    ctx.stroke(motorway);
    ctx.setLineDash([]);

    // Railway: sleepers first (only once they can resolve), then the rails.
    if (radiusCss >= 11) {
      ctx.strokeStyle = 'rgba(226,216,192,0.42)';
      ctx.lineWidth = w(1.2);
      ctx.stroke(sleepers);
    }
    ctx.strokeStyle = '#2c271f';
    ctx.lineWidth = w(radiusCss < 13 ? 1.9 : 2.5);
    ctx.stroke(rail);
    ctx.strokeStyle = 'rgba(168,158,136,0.55)';
    ctx.lineWidth = w(0.9);
    ctx.stroke(rail);

    // Minor streets are a fit-zoom distraction; they appear as you zoom in.
    if (radiusCss >= 9.5) {
      ctx.strokeStyle = 'rgba(40,30,16,0.34)';
      ctx.lineWidth = w(3);
      ctx.stroke(road);
      ctx.strokeStyle = 'rgba(216,186,130,0.6)';
      ctx.lineWidth = w(1.7);
      ctx.stroke(road);
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  private drawTerritories(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    ctx.save();
    this.setWorldTransform(ctx, view, dpr);
    for (const visual of this.cities) {
      ctx.fillStyle = withAlpha(visual.color, 0.055);
      ctx.fill(visual.tint);
    }
    for (const visual of this.cities) {
      ctx.strokeStyle = withAlpha(visual.color, 0.16);
      ctx.lineWidth = 7 / view.scale;
      ctx.stroke(visual.boundary);
      ctx.strokeStyle = withAlpha(visual.color, 0.92);
      ctx.lineWidth = 2.1 / view.scale;
      ctx.stroke(visual.boundary);
    }
    ctx.restore();
  }

  private drawYields(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    const radiusCss = this.layout.radius * view.scale;
    if (radiusCss < 7) return;
    const compact = radiusCss < 12;
    const pip = Math.max(9, Math.min(15, radiusCss * 0.34));
    const gap = pip * 0.9;
    const tiles = this.world.tiles;
    const data = this.yields;
    const left = view.centerX - view.anchorX / view.scale;
    const top = view.centerY - view.anchorY / view.scale;
    const right = left + view.width / view.scale;
    const bottom = top + view.height / view.scale;
    const margin = this.layout.radius * 1.4;

    for (let i = 0; i < tiles.length; i++) {
      const food = data[i * 3];
      const production = data[i * 3 + 1];
      const gold = data[i * 3 + 2];
      const total = food + production + gold;
      if (total === 0) continue;
      const tile = tiles[i];
      if (
        tile.x < left - margin ||
        tile.x > right + margin ||
        tile.y < top - margin ||
        tile.y > bottom + margin
      ) {
        continue;
      }
      const sx = view.anchorX + (tile.x - view.centerX) * view.scale;
      const sy = view.anchorY + (tile.y - view.centerY) * view.scale;

      if (compact) {
        // Overview zoom: one colour dot per yield type present.
        const kinds: YieldKind[] = [];
        if (food > 0) kinds.push('food');
        if (production > 0) kinds.push('production');
        if (gold > 0) kinds.push('gold');
        const dot = 5.5;
        const step = dot * 1.35;
        const startX = sx - ((kinds.length - 1) * step) / 2;
        const y = sy + radiusCss * 0.34;
        for (let k = 0; k < kinds.length; k++) {
          ctx.beginPath();
          ctx.arc(startX + k * step, y, dot / 2 + 0.6, 0, TAU);
          ctx.fillStyle = 'rgba(18,14,8,0.65)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(startX + k * step, y, dot / 2, 0, TAU);
          ctx.fillStyle =
            kinds[k] === 'food' ? YIELD_FOOD : kinds[k] === 'production' ? YIELD_PRODUCTION : YIELD_GOLD;
          ctx.fill();
        }
        continue;
      }

      // Detail zoom: Civ-style pips, up to 3 per row, max 9 per tile.
      const kinds: YieldKind[] = [];
      const perType = Math.min(4, Math.max(food, production, gold));
      if (food > 0) for (let k = 0; k < Math.min(food, perType); k++) kinds.push('food');
      if (production > 0)
        for (let k = 0; k < Math.min(production, perType); k++) kinds.push('production');
      if (gold > 0) for (let k = 0; k < Math.min(gold, perType); k++) kinds.push('gold');
      const count = Math.min(kinds.length, 9);
      if (count === 0) continue;

      const rows = Math.ceil(count / 3);
      const blockCenterY = sy + radiusCss * 0.3;
      for (let r = 0; r < rows; r++) {
        const inRow = Math.min(3, count - r * 3);
        const rowY = blockCenterY - (rows - 1 - r) * gap * 0.84;
        const rowWidth = (inRow - 1) * gap;
        for (let c = 0; c < inRow; c++) {
          const kind = kinds[r * 3 + c];
          const px = sx - rowWidth / 2 + c * gap;
          const sprite = this.sprites.get(kind, pip, dpr);
          ctx.drawImage(sprite.canvas, px - pip / 2, rowY - pip / 2, pip, pip);
        }
      }
    }
  }

  private drawResources(ctx: CanvasRenderingContext2D, view: ViewTransform, dpr: number): void {
    const radiusCss = this.layout.radius * view.scale;
    if (radiusCss < 10) return;
    const icon = Math.max(9, Math.min(15, radiusCss * 0.36));
    const left = view.centerX - view.anchorX / view.scale;
    const top = view.centerY - view.anchorY / view.scale;
    const right = left + view.width / view.scale;
    const bottom = top + view.height / view.scale;

    for (const tile of this.world.tiles) {
      const resource = tile.resource;
      if (!resource) continue;
      // The classifier tags most water tiles with fish; showing an icon on
      // every one of them turns the ocean into speckle. Water tokens only
      // appear when zoomed in far enough to inspect individual hexes.
      if (tile.water && radiusCss < 26) continue;
      if (tile.x < left || tile.x > right || tile.y < top || tile.y > bottom) continue;
      const sx = view.anchorX + (tile.x - view.centerX) * view.scale;
      const sy = view.anchorY + (tile.y - view.centerY) * view.scale;
      const sprite = this.resourceSprites.get(resource, icon, dpr);
      const dw = (sprite.size ?? icon);
      ctx.drawImage(
        sprite.canvas,
        sx + radiusCss * 0.42 - dw / 2,
        sy - radiusCss * 0.44 - dw / 2,
        dw,
        dw,
      );
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, view: ViewTransform): void {
    const radiusCss = this.layout.radius * view.scale;
    if (radiusCss < 18) return;
    const size = Math.max(8, Math.min(12, radiusCss * 0.13));
    ctx.save();
    ctx.font = `${size}px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const sizeFactor = Math.min(1, (radiusCss - 18) / 18);
    // At overview zoom only settlements get labels; street/shop names would
    // turn the cane fields into a wall of eight-pixel text.
    const onlySettlements = radiusCss < 26;
    let drawn = 0;
    const maxLabels = onlySettlements ? 26 : 70;
    for (const entry of this.labels) {
      if (onlySettlements && entry.priority < 2) continue;
      if (drawn >= maxLabels) break;
      const sx = view.anchorX + (entry.x - view.centerX) * view.scale;
      const sy = view.anchorY + (entry.y - view.centerY) * view.scale + radiusCss * 0.15;
      if (sx < -120 || sx > view.width + 120 || sy < -40 || sy > view.height + 40) continue;
      drawn++;
      ctx.globalAlpha = 0.3 + 0.6 * sizeFactor;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(10,12,8,0.72)';
      ctx.strokeText(entry.text, sx, sy);
      ctx.fillStyle = '#f2e9d2';
      ctx.fillText(entry.text, sx, sy);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  private drawCityBanners(ctx: CanvasRenderingContext2D, view: ViewTransform): void {
    for (const visual of this.cities) {
      const sx = view.anchorX + (visual.anchorX - view.centerX) * view.scale;
      const sy = view.anchorY + (visual.anchorY - view.centerY) * view.scale;
      if (sx < -180 || sx > view.width + 180 || sy < -80 || sy > view.height + 80) continue;

      const name = visual.city.name;
      const pop = String(visual.city.population);
      const height = 24;
      const popRadius = 10;
      ctx.save();
      ctx.font = `600 13px ${FONT_DISPLAY}`;
      const nameWidth = ctx.measureText(name).width;
      const plateWidth = popRadius * 2 + 9 + nameWidth + 22;
      const placeBelow = sy - 30 - height < 8;
      const plateBottom = placeBelow ? sy + 30 : sy - 16;
      const plateTop = plateBottom - height;
      const plateLeft = sx - plateWidth / 2;

      // City anchor marker.
      ctx.beginPath();
      ctx.arc(sx, sy, 4.6, 0, TAU);
      ctx.fillStyle = 'rgba(20,15,8,0.9)';
      ctx.fill();
      ctx.strokeStyle = visual.color;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Pointer from plate to the anchor.
      ctx.beginPath();
      if (placeBelow) {
        ctx.moveTo(sx - 6, plateTop + 1);
        ctx.lineTo(sx + 6, plateTop + 1);
        ctx.lineTo(sx, plateTop - 7);
      } else {
        ctx.moveTo(sx - 6, plateBottom - 1);
        ctx.lineTo(sx + 6, plateBottom - 1);
        ctx.lineTo(sx, plateBottom + 7);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(20,16,10,0.93)';
      ctx.fill();
      ctx.strokeStyle = withAlpha(visual.color, 0.9);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Plate.
      ctx.beginPath();
      ctx.roundRect(plateLeft, plateTop, plateWidth, height, 4);
      const plateGrad = ctx.createLinearGradient(0, plateTop, 0, plateTop + height);
      plateGrad.addColorStop(0, 'rgba(36,30,20,0.96)');
      plateGrad.addColorStop(1, 'rgba(16,13,8,0.96)');
      ctx.fillStyle = plateGrad;
      ctx.fill();
      ctx.strokeStyle = withAlpha(visual.color, 0.9);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(plateLeft + 1.5, plateTop + 1.5, plateWidth - 3, height - 3, 3);
      ctx.strokeStyle = 'rgba(255,246,214,0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Population disc.
      const popX = plateLeft + 6 + popRadius;
      const popY = plateTop + height / 2;
      const popGrad = ctx.createLinearGradient(popX, popY - popRadius, popX, popY + popRadius);
      popGrad.addColorStop(0, '#f7f0d4');
      popGrad.addColorStop(1, visual.color);
      ctx.beginPath();
      ctx.arc(popX, popY, popRadius, 0, TAU);
      ctx.fillStyle = popGrad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,15,8,0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = '#211a0c';
      ctx.font = `700 11px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pop, popX, popY + 0.5);

      // Name.
      ctx.fillStyle = '#f6edd4';
      ctx.font = `600 13px ${FONT_DISPLAY}`;
      ctx.textAlign = 'left';
      ctx.fillText(name, plateLeft + popRadius * 2 + 12, plateTop + height / 2 + 0.5);
      ctx.restore();
    }
  }

  private drawTileRing(
    ctx: CanvasRenderingContext2D,
    view: ViewTransform,
    tile: TileData,
    kind: 'hover' | 'selected',
  ): void {
    const corners = hexCornersAt(this.layout, tile.x, tile.y);
    const path = new Path2D();
    for (let i = 0; i < 6; i++) {
      const sx = view.anchorX + (corners[i].x - view.centerX) * view.scale;
      const sy = view.anchorY + (corners[i].y - view.centerY) * view.scale;
      if (i === 0) path.moveTo(sx, sy);
      else path.lineTo(sx, sy);
    }
    path.closePath();

    ctx.save();
    if (kind === 'hover') {
      ctx.fillStyle = 'rgba(255,250,225,0.07)';
      ctx.fill(path);
      ctx.strokeStyle = 'rgba(255,250,232,0.88)';
      ctx.lineWidth = 1.6;
      ctx.stroke(path);
    } else {
      // Selection: gold ring with a soft outer glow and a dark inner keyline.
      ctx.fillStyle = 'rgba(244,220,149,0.08)';
      ctx.fill(path);
      ctx.strokeStyle = 'rgba(244,220,149,0.22)';
      ctx.lineWidth = 7;
      ctx.stroke(path);
      ctx.strokeStyle = '#f4dc95';
      ctx.lineWidth = 2.6;
      ctx.stroke(path);
      ctx.strokeStyle = 'rgba(24,18,8,0.75)';
      ctx.lineWidth = 1;
      ctx.stroke(path);
    }
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ *
 * Resource glyphs (drawn in unit space, radius 1)
 * ------------------------------------------------------------------ */

function drawResourceGlyph(ctx: CanvasRenderingContext2D, id: string): void {
  switch (id) {
    case 'fish':
      ctx.beginPath();
      ctx.ellipse(-0.15, 0, 0.55, 0.3, 0, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0.34, 0);
      ctx.lineTo(0.72, -0.32);
      ctx.lineTo(0.72, 0.32);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-0.42, -0.06, 0.065, 0, TAU);
      ctx.fillStyle = '#1c1408';
      ctx.fill();
      break;
    case 'shellfish':
      ctx.beginPath();
      ctx.arc(0, 0.22, 0.55, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0.22, 0.36, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-0.55, 0.22);
      ctx.lineTo(-0.15, -0.45);
      ctx.moveTo(0, 0.22);
      ctx.lineTo(0, -0.55);
      ctx.moveTo(0.55, 0.22);
      ctx.lineTo(0.15, -0.45);
      ctx.stroke();
      break;
    case 'sugar':
      ctx.beginPath();
      ctx.moveTo(-0.16, 0.62);
      ctx.lineTo(0.02, -0.55);
      ctx.moveTo(0.06, 0.6);
      ctx.lineTo(0.12, -0.6);
      ctx.moveTo(0.26, 0.52);
      ctx.lineTo(0.2, -0.4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0.02, -0.1);
      ctx.quadraticCurveTo(-0.5, -0.3, -0.6, -0.62);
      ctx.quadraticCurveTo(-0.2, -0.5, 0.02, -0.1);
      ctx.fill();
      break;
    case 'banana':
      ctx.beginPath();
      ctx.arc(0, -0.15, 0.55, 0.25, Math.PI - 0.15);
      ctx.arc(0, -0.42, 0.58, Math.PI - 0.15, 0.25, true);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-0.5, 0.1);
      ctx.lineTo(-0.56, 0.32);
      ctx.stroke();
      break;
    case 'timber':
      ctx.beginPath();
      ctx.roundRect(-0.55, -0.22, 1.05, 0.44, 0.15);
      ctx.fill();
      ctx.strokeStyle = '#241b0d';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.arc(-0.36, 0, 0.16, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-0.36, 0, 0.07, 0, TAU);
      ctx.stroke();
      break;
    case 'cattle':
      ctx.beginPath();
      ctx.ellipse(0, 0.06, 0.3, 0.34, 0, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-0.26, -0.2);
      ctx.quadraticCurveTo(-0.62, -0.34, -0.58, -0.62);
      ctx.quadraticCurveTo(-0.34, -0.4, -0.12, -0.34);
      ctx.moveTo(0.26, -0.2);
      ctx.quadraticCurveTo(0.62, -0.34, 0.58, -0.62);
      ctx.quadraticCurveTo(0.34, -0.4, 0.12, -0.34);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-0.1, 0.0, 0.055, 0, TAU);
      ctx.arc(0.1, 0.0, 0.055, 0, TAU);
      ctx.fillStyle = '#1c1408';
      ctx.fill();
      break;
    case 'stone':
      ctx.beginPath();
      ctx.moveTo(-0.55, 0.3);
      ctx.lineTo(-0.3, -0.4);
      ctx.lineTo(0.12, -0.55);
      ctx.lineTo(0.5, -0.1);
      ctx.lineTo(0.4, 0.4);
      ctx.lineTo(-0.2, 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#241b0d';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.moveTo(-0.3, -0.4);
      ctx.lineTo(0.05, 0.05);
      ctx.lineTo(0.5, -0.1);
      ctx.moveTo(0.05, 0.05);
      ctx.lineTo(-0.2, 0.5);
      ctx.stroke();
      break;
    case 'clay':
      ctx.beginPath();
      ctx.moveTo(-0.26, -0.58);
      ctx.lineTo(0.26, -0.58);
      ctx.lineTo(0.34, -0.3);
      ctx.quadraticCurveTo(0.6, 0.15, 0.3, 0.5);
      ctx.lineTo(-0.3, 0.5);
      ctx.quadraticCurveTo(-0.6, 0.15, -0.34, -0.3);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#241b0d';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.moveTo(-0.4, -0.05);
      ctx.lineTo(0.4, -0.05);
      ctx.stroke();
      break;
    case 'crab':
      ctx.beginPath();
      ctx.ellipse(0, 0.12, 0.4, 0.28, 0, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-0.3, -0.1);
      ctx.quadraticCurveTo(-0.55, -0.4, -0.66, -0.28);
      ctx.moveTo(0.3, -0.1);
      ctx.quadraticCurveTo(0.55, -0.4, 0.66, -0.28);
      ctx.stroke();
      for (let i = -1; i <= 1; i += 2) {
        for (let leg = 0; leg < 3; leg++) {
          ctx.beginPath();
          ctx.moveTo(i * 0.3, 0.16 + leg * 0.12);
          ctx.lineTo(i * (0.58 + leg * 0.04), 0.3 + leg * 0.14);
          ctx.stroke();
        }
      }
      break;
    default:
      ctx.beginPath();
      ctx.arc(0, 0, 0.4, 0, TAU);
      ctx.fill();
      break;
  }
}

/** Exposed for tests / the UI previews: convert a colour to rgb channels. */
export function cityColor(index: number): { r: number; g: number; b: number } {
  return hexToRgb(CITY_COLORS[index % CITY_COLORS.length]);
}

/** Re-exported so the renderer can share the ink tone with hit-test outlines. */
export const OVERLAY_INK = INK;
