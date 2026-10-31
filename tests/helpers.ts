/**
 * Shared test fixtures: a small hand-built WorldModel / TileData / SourceContext.
 *
 * Deliberately not the real bundle — unit tests that need real geography read
 * `public/data/osm-park-rynie.json` directly (see classify.test.ts). These
 * fixtures keep the rules and adapter suites fast and deterministic.
 */

import { toTileView } from '../src/core/terrain.ts';
import type {
  AppState,
  CityInfo,
  Settings,
  SourceContext,
  TileData,
  TileView,
  WorldModel,
} from '../src/core/types.ts';

export const CENTER = { lat: -30.3225, lon: 30.7377778 };

export const TEST_BOUNDS = {
  minLat: -30.375,
  minLon: 30.695,
  maxLat: -30.275,
  maxLon: 30.795,
};

export function makeTile(patch: Partial<TileData> = {}): TileData {
  const col = patch.col ?? 0;
  const row = patch.row ?? 0;
  return {
    key: `${col},${row}`,
    col,
    row,
    x: 225.17 * col,
    y: 195 * row,
    lat: CENTER.lat,
    lon: CENTER.lon,
    base: 'grassland',
    improvement: 'none',
    routes: [],
    water: false,
    sources: [],
    labels: [],
    origin: 'derived',
    ...patch,
  };
}

export function makeView(tile: TileData = makeTile()): TileView {
  return toTileView(tile);
}

export function makeWorld(patch: Partial<WorldModel> = {}): WorldModel {
  const tiles: TileData[] = [
    makeTile({ col: 0, row: 0, base: 'grassland', lat: -30.31, lon: 30.73 }),
    makeTile({ col: 1, row: 0, base: 'coast', water: true, feature: 'beach', lat: -30.31, lon: 30.745 }),
    makeTile({ col: 0, row: 1, base: 'ocean', water: true, lat: -30.33, lon: 30.73 }),
    makeTile({ col: 1, row: 1, base: 'hills', feature: 'forest', improvement: 'suburb', lat: -30.33, lon: 30.745 }),
  ];
  const byKey = new Map(tiles.map((tile) => [tile.key, tile]));
  const cities: CityInfo[] = [
    {
      name: 'Park Rynie',
      lat: -30.3225,
      lon: 30.7378,
      population: 4200,
      tileKeys: ['0,0', '1,0'],
      kind: 'town',
      tagline: 'The town that gave the map its name.',
    },
    {
      name: 'Scottburgh',
      lat: -30.2886,
      lon: 30.7528,
      population: 3800,
      tileKeys: ['1,1'],
      kind: 'suburb',
      tagline: 'Neighbouring resort town.',
    },
  ];
  return {
    name: 'Park Rynie',
    region: 'uMdoni Local Municipality, Ugu District, KwaZulu-Natal',
    country: 'South Africa',
    center: CENTER,
    bounds: TEST_BOUNDS,
    hexRadiusM: 130,
    cols: 2,
    rows: 2,
    tiles,
    byKey,
    cities,
    meta: {
      generatedAt: '2026-10-31T00:00:00.000Z',
      counts: { ways: 939 },
      notes: ['test fixture'],
    },
    ...patch,
  };
}

export const TEST_SETTINGS: Settings = { units: 'metric' };

export function makeContext(patch: Partial<SourceContext> = {}): SourceContext {
  const world = patch.world ?? makeWorld();
  return {
    center: world.center,
    selected: patch.selected ?? null,
    world,
    settings: patch.settings ?? TEST_SETTINGS,
    ...patch,
  };
}

export function makeAppState(patch: Partial<AppState> = {}): AppState {
  const world = patch.world ?? makeWorld();
  return {
    world,
    selected: null,
    hovered: null,
    layers: {
      terrain: true,
      grid: true,
      yields: false,
      routes: true,
      labels: true,
      resources: true,
      cityBorders: true,
      minimap: true,
    },
    camera: { zoom: 1, centerX: 0, centerY: 0 },
    sources: {},
    settings: TEST_SETTINGS,
    ...patch,
  };
}

/** Minimal Response-like object for `fetch` stubs (fetchJson only reads these). */
export function jsonResponse(data: unknown, init: { status?: number; statusText?: string } = {}) {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? 'OK',
    json: async () => data,
  };
}
