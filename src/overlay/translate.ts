/**
 * Translate a fact store onto a hex grid of a chosen size.
 *
 * Hex size is an argument, not a property of the facts. The same facts
 * produce a 25 km map, a 10 km map, or a count-only survey at 1 km.
 */

import type { Yields } from '../core/types.ts';
import {
  createLayout,
  hexCenter,
  hexDistance,
  hexKey,
  hexRing,
  worldToHex,
  type HexCoord,
  type HexLayout,
} from '../core/hex.ts';
import { createProjection, M_PER_DEG_LAT, M_PER_DEG_LON, project, unproject, type Projection } from '../core/geo.ts';
import type { AirportFact, Facts, NamedPoint, PlaceFact, PlantFact } from '../facts/types.ts';
import {
  COMMODITY_NAME,
  GDP_POP_SHARE,
  RULE_NOTES,
  TERRAIN,
  airportVisible,
  classifyTerrain,
  commodityFrom,
  placeGetsBanner,
  plantVisible,
  radiusM,
  type CommodityId,
  type TerrainId,
} from './rules.ts';

export interface YieldLine {
  label: string;
  yields: Yields;
  note?: string;
}

export interface GameTile {
  key: string;
  col: number;
  row: number;
  x: number;
  y: number;
  lat: number;
  lon: number;
  kind: 'land' | 'water' | 'foreign';
  provinceId?: string;
  districtId?: string;
  neighbourId?: string;
  elevM: number;
  reliefM: number;
  rainMm: number | null;
  terrain: TerrainId;
  population: number;
  gdpZar: number;
  yields: Yields;
  breakdown: YieldLine[];
  commodity?: CommodityId;
  commodityFromTag?: boolean;
  mineName?: string;
  mineCount: number;
  plantName?: string;
  plantMw?: number;
  airportName?: string;
  portName?: string;
  campusName?: string;
  wonderName?: string;
  fish: boolean;
  notes: string[];
}

export interface GameCity {
  id: string;
  name: string;
  lat: number;
  lon: number;
  hexKey: string;
  role: PlaceFact['role'];
  /** Figure shown on the banner. */
  bannerPop: number;
  bannerSource: 'census-metro' | 'geonames';
  district?: { name: string; why: string };
  /** Other banner-worthy places that fell in the same hex. */
  alsoHere: string[];
}

export interface GameWorld {
  spacingKm: number;
  radiusM: number;
  layout: HexLayout;
  projection: Projection;
  tiles: GameTile[];
  byKey: Map<string, GameTile>;
  cities: GameCity[];
  buildMs: number;
  landTiles: number;
  foreignTiles: number;
  waterTiles: number;
  /** Sum of allocated GDP. Should match the provincial total, within a rand. */
  gdpZar: number;
  population: number;
}

const ZERO: Yields = { food: 0, production: 0, gold: 0 };

const HEX_RING_COS = Array.from({ length: 6 }, (_, i) => Math.cos((Math.PI / 180) * (60 * i - 30)));
const HEX_RING_SIN = Array.from({ length: 6 }, (_, i) => Math.sin((Math.PI / 180) * (60 * i - 30)));

const SKIRT_EVEN = [...hexRing({ col: 0, row: 0 }, 1), ...hexRing({ col: 0, row: 0 }, 2)];
const SKIRT_ODD = [...hexRing({ col: 0, row: 1 }, 1), ...hexRing({ col: 0, row: 1 }, 2)].map((h) => ({
  col: h.col,
  row: h.row - 1,
}));
const SKIRT_EVEN_DC = Int8Array.from(SKIRT_EVEN, (h) => h.col);
const SKIRT_EVEN_DR = Int8Array.from(SKIRT_EVEN, (h) => h.row);
const SKIRT_ODD_DC = Int8Array.from(SKIRT_ODD, (h) => h.col);
const SKIRT_ODD_DR = Int8Array.from(SKIRT_ODD, (h) => h.row);

function add(a: Yields, b: Partial<Yields>): Yields {
  return {
    food: a.food + (b.food ?? 0),
    production: a.production + (b.production ?? 0),
    gold: a.gold + (b.gold ?? 0),
  };
}

export function sampleMask(facts: Facts, lat: number, lon: number): number {
  const { stepDeg, originLon, originLat, cols, rows } = facts.grid;
  const c = Math.floor((lon - originLon) / stepDeg);
  const r = Math.floor((originLat - lat) / stepDeg);
  if (c < 0 || r < 0 || c >= cols || r >= rows) return 0;
  return facts.mask[r * cols + c] ?? 0;
}

export function sampleElev(facts: Facts, lat: number, lon: number): number {
  const { stepDeg, originLon, originLat, cols, rows } = facts.grid;
  const c = Math.floor((lon - originLon) / stepDeg);
  const r = Math.floor((originLat - lat) / stepDeg);
  if (c < 0 || r < 0 || c >= cols || r >= rows) return 0;
  return facts.elevation[r * cols + c] ?? 0;
}

export function sampleRain(facts: Facts, lat: number, lon: number): number | null {
  const cl = facts.climate;
  if (!cl || cl.cols < 1 || cl.rows < 1) return null;
  const x = (lon - cl.originLon) / cl.stepDeg;
  const y = (cl.originLat - lat) / cl.stepDeg;
  const c0 = Math.round(x);
  const r0 = Math.round(y);
  const v = (c: number, r: number) => {
    if (c < 0 || r < 0 || c >= cl.cols || r >= cl.rows) return null;
    const n = cl.rainMm[r * cl.cols + c];
    return n == null || n < 0 ? null : n;
  };
  return v(c0, r0);
}

function maskClass(
  facts: Facts,
  value: number,
): { kind: 'land' | 'water' | 'foreign'; provinceId?: string; districtId?: string; neighbourId?: string } {
  if (value <= 0) return { kind: 'water' };
  if (value >= 100) {
    return { kind: 'foreign', neighbourId: facts.neighbours[value - 100]?.id };
  }
  if (value >= 60 && value < 70) {
    return { kind: 'land', provinceId: facts.provinces[value - 60]?.id };
  }
  const district = facts.districts[value - 1];
  return { kind: 'land', provinceId: district?.provinceId, districtId: district?.id };
}

function hexRange(facts: Facts, layout: HexLayout, projection: Projection): { minC: number; maxC: number; minR: number; maxR: number } {
  const { originLon, originLat, cols, rows, stepDeg } = facts.grid;
  const corners = [
    [originLat, originLon],
    [originLat, originLon + cols * stepDeg],
    [originLat - rows * stepDeg, originLon],
    [originLat - rows * stepDeg, originLon + cols * stepDeg],
  ];
  let minC = Infinity;
  let maxC = -Infinity;
  let minR = Infinity;
  let maxR = -Infinity;
  for (const [lat, lon] of corners) {
    const p = project(projection, lat, lon);
    const h = worldToHex(layout, p.x, p.y);
    minC = Math.min(minC, h.col);
    maxC = Math.max(maxC, h.col);
    minR = Math.min(minR, h.row);
    maxR = Math.max(maxR, h.row);
  }
  return { minC: minC - 3, maxC: maxC + 3, minR: minR - 3, maxR: maxR + 3 };
}

function reliefOf(facts: Facts, projection: Projection, lat: number, lon: number, radius: number): { elev: number; relief: number } {
  const centreX = (lon - projection.center.lon) * M_PER_DEG_LON * projection.lonScale;
  const centreY = -(lat - projection.center.lat) * M_PER_DEG_LAT;
  const invLonScale = 1 / (M_PER_DEG_LON * projection.lonScale);
  const invLatScale = 1 / M_PER_DEG_LAT;
  const probeR = radius * 0.62;
  let count = 0;
  let first = 0;
  let min = Infinity;
  let max = -Infinity;
  const take = (la: number, lo: number) => {
    if (sampleMask(facts, la, lo) === 0) return;
    const e = sampleElev(facts, la, lo);
    if (count === 0) first = e;
    count++;
    if (e < min) min = e;
    if (e > max) max = e;
  };
  take(lat, lon);
  for (let i = 0; i < 6; i++) {
    const px = centreX + HEX_RING_COS[i] * probeR;
    const py = centreY + HEX_RING_SIN[i] * probeR;
    take(projection.center.lat - py * invLatScale, projection.center.lon + px * invLonScale);
  }
  if (count === 0) return { elev: sampleElev(facts, lat, lon), relief: 0 };
  return { elev: first, relief: max - min };
}

export function hexOf(facts: Facts, lat: number, lon: number, spacingKm: number): HexCoord {
  const projection = createProjection(facts.anchor);
  const layout = createLayout(radiusM(spacingKm));
  const p = project(projection, lat, lon);
  return worldToHex(layout, p.x, p.y);
}

function industryDistrict(industry: string): string {
  if (/mining/i.test(industry)) return 'Mining';
  if (/finance/i.test(industry)) return 'Finance';
  if (/personal/i.test(industry)) return 'Services';
  return industry.split(',')[0] ?? industry;
}

function pushPoint<T extends { lat: number; lon: number }>(
  map: Map<string, T[]>,
  projection: Projection,
  layout: HexLayout,
  item: T,
): void {
  const p = project(projection, item.lat, item.lon);
  const h = worldToHex(layout, p.x, p.y);
  const key = hexKey(h.col, h.row);
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

/**
 * Count land / foreign / skirt hexes without allocating tile objects.
 * Same centre-sample rule as `translate`, so the counts match a painted world.
 */
export function surveyHexes(facts: Facts, spacingKm: number): {
  land: number;
  foreign: number;
  waterSkirt: number;
  candidateHexes: number;
  ms: number;
} {
  const t0 = performance.now();
  const projection = createProjection(facts.anchor);
  const layout = createLayout(radiusM(spacingKm));
  const range = hexRange(facts, layout, projection);

  const pad = 2;
  const c0 = range.minC - pad;
  const r0 = range.minR - pad;
  const spanC = range.maxC - range.minC + 1;
  const spanR = range.maxR - range.minR + 1;
  const W = spanC + pad * 2;
  const H = spanR + pad * 2;
  // 0 empty, 1 land, 2 foreign, 3 skirt
  const cells = new Uint8Array(W * H);

  const { stepDeg, originLon, originLat, cols, rows } = facts.grid;
  const maskArr = facts.mask;
  const invStep = 1 / stepDeg;
  const invLonScale = 1 / (M_PER_DEG_LON * projection.lonScale);
  const invLatScale = 1 / M_PER_DEG_LAT;
  const centerLat = projection.center.lat;
  const centerLon = projection.center.lon;
  const width = layout.width;
  const rowStep = layout.rowStep;

  let land = 0;
  let foreign = 0;
  const candidates = spanC * spanR;

  for (let row = range.minR; row <= range.maxR; row++) {
    const lat = centerLat - rowStep * row * invLatScale;
    const gr = Math.floor((originLat - lat) * invStep);
    if (gr < 0 || gr >= rows) continue;
    const gridRowOff = gr * cols;
    const rowShift = (row & 1) * 0.5;
    const cellRowOff = (row - r0) * W - c0;
    for (let col = range.minC; col <= range.maxC; col++) {
      const lon = centerLon + width * (col + rowShift) * invLonScale;
      const gc = Math.floor((lon - originLon) * invStep);
      if (gc < 0 || gc >= cols) continue;
      const value = maskArr[gridRowOff + gc];
      if (value <= 0) continue;
      if (value >= 100) {
        cells[cellRowOff + col] = 2;
        foreign++;
      } else {
        cells[cellRowOff + col] = 1;
        land++;
      }
    }
  }

  let waterSkirt = 0;
  for (let row = range.minR; row <= range.maxR; row++) {
    const gr = row - r0;
    const rowOff = gr * W;
    const dcArr = (row & 1) === 0 ? SKIRT_EVEN_DC : SKIRT_ODD_DC;
    const drArr = (row & 1) === 0 ? SKIRT_EVEN_DR : SKIRT_ODD_DR;
    for (let col = range.minC; col <= range.maxC; col++) {
      const gc = col - c0;
      if (cells[rowOff + gc] !== 1) continue;
      for (let k = 0; k < 18; k++) {
        const idx = (gr + drArr[k]) * W + (gc + dcArr[k]);
        if (cells[idx] === 0) {
          cells[idx] = 3;
          waterSkirt++;
        }
      }
    }
  }

  return {
    land,
    foreign,
    waterSkirt,
    candidateHexes: candidates,
    ms: performance.now() - t0,
  };
}

export function translate(facts: Facts, spacingKm: number): GameWorld {
  const t0 = performance.now();
  const projection = createProjection(facts.anchor);
  const radius = radiusM(spacingKm);
  const layout = createLayout(radius);
  const range = hexRange(facts, layout, projection);

  const tiles: GameTile[] = [];
  const byKey = new Map<string, GameTile>();

  const make = (
    col: number,
    row: number,
    waterSkirt: boolean,
    precomputed?: { x: number; y: number; lat: number; lon: number; mask: number },
  ): GameTile | null => {
    let x: number;
    let y: number;
    let lat: number;
    let lon: number;
    let mask: number;
    if (precomputed) {
      ({ x, y, lat, lon, mask } = precomputed);
    } else {
      const centre = hexCenter(layout, col, row);
      const geo = unproject(projection, centre.x, centre.y);
      x = centre.x;
      y = centre.y;
      lat = geo.lat;
      lon = geo.lon;
      mask = waterSkirt ? 0 : sampleMask(facts, lat, lon);
      if (!waterSkirt && mask <= 0) return null;
    }
    const cls = maskClass(facts, mask);
    const kind = waterSkirt ? 'water' : cls.kind;
    const measured = kind === 'water' ? { elev: 0, relief: 0 } : reliefOf(facts, projection, lat, lon, radius);
    const rainMm = kind === 'land' ? sampleRain(facts, lat, lon) : null;
    const terrain = classifyTerrain({
      water: kind === 'water',
      coast: false,
      foreign: kind === 'foreign',
      elevM: measured.elev,
      reliefM: measured.relief,
      rainMm,
    });
    // Ring 2 of the skirt is ocean, ring 1 is coast. `waterSkirt` is both;
    // the caller sets terrain after it knows the ring. Placeholder here.
    const tile: GameTile = {
      key: hexKey(col, row),
      col,
      row,
      x,
      y,
      lat,
      lon,
      kind,
      provinceId: cls.provinceId,
      districtId: cls.districtId,
      neighbourId: cls.neighbourId,
      elevM: measured.elev,
      reliefM: measured.relief,
      rainMm,
      terrain: terrain.terrain,
      population: 0,
      gdpZar: 0,
      yields: { ...ZERO },
      breakdown: [],
      mineCount: 0,
      fish: false,
      notes: terrain.notes,
    };
    return tile;
  };

  for (let row = range.minR; row <= range.maxR; row++) {
    for (let col = range.minC; col <= range.maxC; col++) {
      const centre = hexCenter(layout, col, row);
      const geo = unproject(projection, centre.x, centre.y);
      const mask = sampleMask(facts, geo.lat, geo.lon);
      if (mask <= 0) continue;
      const tile = make(col, row, false, { x: centre.x, y: centre.y, lat: geo.lat, lon: geo.lon, mask });
      if (!tile) continue;
      tiles.push(tile);
      byKey.set(tile.key, tile);
    }
  }

  // Ring 1 first, so a hex that is also someone's ring 2 stays coast.
  const landForSkirt = tiles.filter((t) => t.kind === 'land');
  for (const ring of [1, 2]) {
    for (const tile of landForSkirt) {
      for (const n of hexRing(tile, ring)) {
        const nk = hexKey(n.col, n.row);
        if (byKey.has(nk)) continue;
        const water = make(n.col, n.row, true);
        if (!water) continue;
        water.terrain = ring === 1 ? 'coast' : 'ocean';
        water.notes = [];
        tiles.push(water);
        byKey.set(nk, water);
      }
    }
  }

  // A coast tile that was created as ring-1 may also be a real water centre
  // inside the grid. Already handled. Mark fish on a sparse set of coast tiles.
  for (const tile of tiles) {
    if (tile.terrain === 'coast' && (tile.col + tile.row) % 3 === 0) tile.fish = true;
  }

  allocatePeopleAndGdp(facts, tiles);

  const places = new Map<string, PlaceFact[]>();
  const airports = new Map<string, AirportFact[]>();
  const plants = new Map<string, PlantFact[]>();
  const mines = new Map<string, NamedPoint[]>();
  const ports = new Map<string, NamedPoint[]>();
  const parks = new Map<string, NamedPoint[]>();
  const campuses = new Map<string, NamedPoint[]>();
  for (const p of facts.places) pushPoint(places, projection, layout, p);
  for (const p of facts.airports) if (airportVisible(p.type, spacingKm)) pushPoint(airports, projection, layout, p);
  for (const p of facts.plants) if (plantVisible(p.capacityMw, spacingKm)) pushPoint(plants, projection, layout, p);
  for (const p of facts.mines) pushPoint(mines, projection, layout, p);
  for (const p of facts.ports) pushPoint(ports, projection, layout, p);
  for (const p of facts.parks) pushPoint(parks, projection, layout, p);
  for (const p of facts.universities) pushPoint(campuses, projection, layout, p);

  for (const tile of tiles) {
    const mineList = mines.get(tile.key);
    if (mineList?.length) {
      const tagged = mineList.find((m) => m.resource);
      const picked = tagged ?? mineList[0];
      const commodity = commodityFrom(picked.resource, picked.name);
      tile.commodity = commodity.id;
      tile.commodityFromTag = commodity.fromTag;
      tile.mineName = picked.name;
      tile.mineCount = mineList.length;
    }
    const plant = plants.get(tile.key)?.slice().sort((a, b) => b.capacityMw - a.capacityMw)[0];
    if (plant) {
      tile.plantName = plant.name;
      tile.plantMw = plant.capacityMw;
      if (!tile.commodity && /coal/i.test(plant.fuel)) {
        tile.commodity = 'coal';
        tile.commodityFromTag = true;
      }
    }
    const airport = airports.get(tile.key)?.[0];
    if (airport) tile.airportName = airport.name;
    const port = ports.get(tile.key)?.[0];
    if (port) tile.portName = port.name;
    const campus = campuses.get(tile.key)?.[0];
    if (campus) tile.campusName = campus.name;
    const park = parks.get(tile.key)?.[0];
    if (park) tile.wonderName = park.name;
    scoreTile(tile);
  }

  const gdpValues = tiles.filter((t) => t.kind === 'land' && t.gdpZar > 0).map((t) => t.gdpZar).sort((a, b) => a - b);
  const median = gdpValues[Math.floor(gdpValues.length / 2)] || 1;
  for (const tile of tiles) {
    if (tile.kind !== 'land' || tile.gdpZar <= 0) continue;
    const pips = Math.max(0, Math.min(8, Math.round((tile.gdpZar / median) * 2)));
    if (pips === 0) continue;
    tile.yields = add(tile.yields, { gold: pips });
    tile.breakdown.push({
      label: 'Allocated GDP',
      yields: { food: 0, production: 0, gold: pips },
      note: `${formatZar(tile.gdpZar)} of the provincial total. ${RULE_NOTES.gdp}`,
    });
  }

  const cities = buildCities(facts, spacingKm, places, byKey);
  let gdpZar = 0;
  let population = 0;
  let landTiles = 0;
  let foreignTiles = 0;
  let waterTiles = 0;
  for (const tile of tiles) {
    if (tile.kind === 'land') {
      landTiles++;
      gdpZar += tile.gdpZar;
      population += tile.population;
    } else if (tile.kind === 'foreign') foreignTiles++;
    else waterTiles++;
  }

  return {
    spacingKm,
    radiusM: radius,
    layout,
    projection,
    tiles,
    byKey,
    cities,
    buildMs: performance.now() - t0,
    landTiles,
    foreignTiles,
    waterTiles,
    gdpZar,
    population,
  };
}

function allocatePeopleAndGdp(facts: Facts, tiles: GameTile[]): void {
  const byProvince = new Map<string, GameTile[]>();
  const byDistrict = new Map<string, GameTile[]>();
  for (const tile of tiles) {
    if (tile.kind !== 'land' || !tile.provinceId) continue;
    const list = byProvince.get(tile.provinceId);
    if (list) list.push(tile);
    else byProvince.set(tile.provinceId, [tile]);
    if (tile.districtId) {
      const dlist = byDistrict.get(tile.districtId);
      if (dlist) dlist.push(tile);
      else byDistrict.set(tile.districtId, [tile]);
    }
  }
  for (const province of facts.provinces) {
    const hexes = byProvince.get(province.id) ?? [];
    if (hexes.length === 0) continue;
    const claimed = new Set<string>();
    let metroPop = 0;
    for (const district of facts.districts) {
      if (district.provinceId !== province.id || !district.metro || !district.population) continue;
      const owned = byDistrict.get(district.id) ?? [];
      if (owned.length === 0) continue;
      metroPop += district.population;
      const each = district.population / owned.length;
      for (const tile of owned) {
        tile.population += each;
        claimed.add(tile.key);
      }
    }
    const rest = hexes.filter((t) => !claimed.has(t.key));
    const remainder = Math.max(0, province.population - metroPop);
    if (rest.length > 0) {
      const each = remainder / rest.length;
      for (const tile of rest) tile.population += each;
    } else if (remainder > 0 && hexes.length > 0) {
      const each = remainder / hexes.length;
      for (const tile of hexes) tile.population += each;
    }
    const popSum = hexes.reduce((s, t) => s + t.population, 0);
    for (const tile of hexes) {
      const popShare = popSum > 0 ? tile.population / popSum : 1 / hexes.length;
      const even = 1 / hexes.length;
      tile.gdpZar = province.gdpZarMillion * 1_000_000 * (GDP_POP_SHARE * popShare + (1 - GDP_POP_SHARE) * even);
    }
  }
}

function scoreTile(tile: GameTile): void {
  const base = TERRAIN[tile.terrain];
  const lines: YieldLine[] = [{ label: base.name, yields: { ...base.yields }, note: base.reading }];
  let yields = { ...base.yields };
  if (tile.rainMm != null && tile.rainMm >= 700 && (tile.terrain === 'grassland' || tile.terrain === 'savanna')) {
    yields = add(yields, { food: 1 });
    lines.push({
      label: 'Rain',
      yields: { food: 1, production: 0, gold: 0 },
      note: `${tile.rainMm} mm/year, Open-Meteo 2018–2020. +1 food above 700 mm is a game rule.`,
    });
  }
  if (tile.mineName) {
    const bonus = tile.commodity && tile.commodity !== 'ore' ? 2 : 1;
    yields = add(yields, { production: bonus });
    const how = tile.commodityFromTag ? 'OSM resource tag' : 'guessed from the mine name — labelled as a guess';
    lines.push({
      label: tile.mineName,
      yields: { food: 0, production: bonus, gold: 0 },
      note: `${tile.mineCount} mine fact${tile.mineCount === 1 ? '' : 's'} in this hex. Commodity ${COMMODITY_NAME[tile.commodity ?? 'ore']} (${how}).`,
    });
  }
  if (tile.plantName && tile.plantMw != null) {
    const bonus = Math.max(1, Math.min(3, Math.round(tile.plantMw / 400)));
    yields = add(yields, { production: bonus });
    lines.push({
      label: tile.plantName,
      yields: { food: 0, production: bonus, gold: 0 },
      note: `${tile.plantMw} MW in the Global Power Plant Database. +1 production per 400 MW, capped at 3.`,
    });
  }
  if (tile.portName) {
    yields = add(yields, { food: 1, gold: 2 });
    lines.push({
      label: tile.portName,
      yields: { food: 1, production: 0, gold: 2 },
      note: 'Port fact in this hex. Food and gold are a harbor reading, not cargo tonnage.',
    });
  }
  if (tile.airportName) {
    yields = add(yields, { gold: 1 });
    lines.push({
      label: tile.airportName,
      yields: { food: 0, production: 0, gold: 1 },
      note: 'Airport fact. +1 gold is a trade reading, not passenger numbers.',
    });
  }
  if (tile.campusName) {
    yields = add(yields, { gold: 1 });
    lines.push({
      label: tile.campusName,
      yields: { food: 0, production: 0, gold: 1 },
      note: 'University fact. +1 gold stands in for a campus; there is no R&D survey in the fact store.',
    });
  }
  if (tile.wonderName) {
    yields = add(yields, { gold: 2 });
    lines.push({
      label: tile.wonderName,
      yields: { food: 0, production: 0, gold: 2 },
      note: RULE_NOTES.wonder,
    });
  }
  tile.yields = yields;
  tile.breakdown = lines;
}

function buildCities(
  facts: Facts,
  spacingKm: number,
  byHex: Map<string, PlaceFact[]>,
  tiles: Map<string, GameTile>,
): GameCity[] {
  const cities: GameCity[] = [];
  const provinceById = new Map(facts.provinces.map((p) => [p.id, p]));
  const districtById = new Map(facts.districts.map((d) => [d.id, d]));
  for (const [key, group] of byHex) {
    const tile = tiles.get(key);
    if (!tile || tile.kind === 'water') continue;
    const banners = group.filter((p) => placeGetsBanner(p.role, p.geonamesPop, spacingKm));
    if (banners.length === 0) continue;
    banners.sort((a, b) => b.geonamesPop - a.geonamesPop);
    const head = banners[0];
    const district = head.districtId ? districtById.get(head.districtId) : undefined;
    const census = head.role === 'metro-seat' && district?.population ? district.population : null;
    const province = provinceById.get(head.provinceId);
    let districtReading: GameCity['district'];
    if (tile.portName) {
      districtReading = { name: 'Harbor', why: `Port fact in this hex: ${tile.portName}.` };
    } else if (tile.campusName) {
      districtReading = { name: 'Campus', why: `University fact in this hex: ${tile.campusName}.` };
    } else if (tile.plantMw != null && tile.plantMw >= 500) {
      districtReading = { name: 'Industrial', why: `Power plant in this hex: ${tile.plantName} (${tile.plantMw} MW).` };
    } else if (tile.commodity && tile.commodity !== 'ore') {
      districtReading = {
        name: COMMODITY_NAME[tile.commodity],
        why: tile.commodityFromTag
          ? `Mine resource tag in this hex (${tile.mineName}).`
          : `Mine name in this hex suggests ${COMMODITY_NAME[tile.commodity]} (${tile.mineName}). Treated as a guess.`,
      };
    } else if (head.role === 'capital') {
      districtReading = { name: 'Capital', why: 'GeoNames marks this place PPLC, the national capital.' };
    } else if ((head.role === 'provincial-capital' || head.role === 'metro-seat') && province) {
      districtReading = {
        name: industryDistrict(province.largestIndustry),
        why: `${province.name}'s largest industry is ${province.largestIndustry} (${province.largestIndustrySharePct}%, Stats SA P0441.2, 2023). Placed on the provincial seat because that is the only hex the provincial fact can hang on — not a firm survey.`,
      };
    }
    cities.push({
      id: head.id,
      name: head.name,
      lat: head.lat,
      lon: head.lon,
      hexKey: key,
      role: head.role,
      bannerPop: census ?? head.geonamesPop,
      bannerSource: census != null ? 'census-metro' : 'geonames',
      district: districtReading,
      alsoHere: banners.slice(1).map((p) => p.name),
    });
  }
  cities.sort((a, b) => b.bannerPop - a.bannerPop);
  return cities;
}

export function formatZar(zar: number): string {
  if (zar >= 1e12) return `R ${(zar / 1e12).toFixed(2)} trillion`;
  if (zar >= 1e9) return `R ${(zar / 1e9).toFixed(1)} billion`;
  if (zar >= 1e6) return `R ${(zar / 1e6).toFixed(0)} million`;
  return `R ${Math.round(zar).toLocaleString('en-ZA')}`;
}

export function formatPop(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} million`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  return Math.round(n).toLocaleString('en-ZA');
}

export function placeHexDistance(facts: Facts, a: PlaceFact, b: PlaceFact, spacingKm: number): number {
  return hexDistance(hexOf(facts, a.lat, a.lon, spacingKm), hexOf(facts, b.lat, b.lon, spacingKm));
}
