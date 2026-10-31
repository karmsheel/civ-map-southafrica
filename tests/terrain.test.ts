/**
 * Civilization terrain rules — unit tests.
 *
 * Covers the definitions in `src/core/terrain.ts`: palette validity, non-negative
 * yields, the resolveYields breakdown contract (breakdown always sums exactly to
 * the total), Civ-style titles and land/water yield sanity.
 */

import { describe, expect, it } from 'vitest';
import {
  BASE_TERRAIN,
  FEATURES,
  IMPROVEMENTS,
  RESOURCES,
  ROUTES,
  TERRAIN_LEGEND,
  ZERO_YIELDS,
  addYields,
  resolveYields,
  tileTitle,
  toTileView,
  yieldsEqual,
} from '../src/core/terrain.ts';
import type {
  BaseTerrainId,
  FeatureId,
  ImprovementId,
  ResourceId,
  RouteId,
  TileData,
  Yields,
} from '../src/core/types.ts';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function sumYields(list: Array<Partial<Yields>>): Yields {
  return list.reduce<Yields>((acc, y) => addYields(acc, y), { ...ZERO_YIELDS });
}

function makeTile(patch: Partial<TileData> = {}): TileData {
  return {
    key: '0,0',
    col: 0,
    row: 0,
    x: 0,
    y: 0,
    lat: -30.3225,
    lon: 30.7378,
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

describe('BASE_TERRAIN definitions', () => {
  const ids = Object.keys(BASE_TERRAIN) as BaseTerrainId[];

  it('defines every BaseTerrainId exactly once with a matching id', () => {
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(BASE_TERRAIN[id].id).toBe(id);
    }
  });

  it('has valid hex colours and darker edges', () => {
    for (const id of ids) {
      const def = BASE_TERRAIN[id];
      expect(def.color, `${id}.color`).toMatch(HEX_COLOR);
      expect(def.edge, `${id}.edge`).toMatch(HEX_COLOR);
      expect(def.edge).not.toBe(def.color);
      // The bevel edge must be darker than the fill.
      const luma = (hex: string): number => {
        const n = parseInt(hex.slice(1), 16);
        return 0.2126 * ((n >> 16) & 0xff) + 0.7152 * ((n >> 8) & 0xff) + 0.0722 * (n & 0xff);
      };
      expect(luma(def.edge)).toBeLessThan(luma(def.color));
    }
  });

  it('has non-negative integer yields', () => {
    for (const id of ids) {
      const { yields } = BASE_TERRAIN[id];
      for (const key of ['food', 'production', 'gold'] as const) {
        expect(Number.isInteger(yields[key]), `${id}.${key}`).toBe(true);
        expect(yields[key], `${id}.${key}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('has a non-empty name, description and positive move cost', () => {
    for (const id of ids) {
      const def = BASE_TERRAIN[id];
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(10);
      expect(def.moveCost).toBeGreaterThanOrEqual(1);
    }
  });

  it('keeps water and land yields sane', () => {
    for (const id of ids) {
      const { yields } = BASE_TERRAIN[id];
      const total = yields.food + yields.production + yields.gold;
      if (id === 'ocean' || id === 'coast' || id === 'lake') {
        // Water is workable: at least one food, and no production (Civ rule).
        expect(yields.food, id).toBeGreaterThanOrEqual(1);
        expect(yields.production, id).toBe(0);
      } else if (id === 'mountain') {
        // Unworkable terrain: all-zero yields and prohibitive movement.
        expect(yieldsEqual(yields, ZERO_YIELDS)).toBe(true);
        expect(BASE_TERRAIN.mountain.moveCost).toBeGreaterThan(2);
      } else {
        // Every workable land tile produces something.
        expect(total, id).toBeGreaterThan(0);
        expect(yields.food, id).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('gives coast more gold than open ocean (the beach economy)', () => {
    expect(BASE_TERRAIN.coast.yields.gold).toBeGreaterThan(BASE_TERRAIN.ocean.yields.gold);
  });

  it('makes hills richer in production than plains', () => {
    expect(BASE_TERRAIN.hills.yields.production).toBeGreaterThan(
      BASE_TERRAIN.plains.yields.production,
    );
  });
});

describe('feature / improvement / route / resource definitions', () => {
  function expectValidDefs<T extends { id: string; name: string; description?: string; yields: Partial<Yields> }>(
    record: Record<string, T>,
    label: string,
  ): void {
    for (const [key, def] of Object.entries(record)) {
      expect(def.id, `${label}.${key}.id`).toBe(key);
      expect(def.name.length, `${label}.${key}.name`).toBeGreaterThan(0);
      if (def.description !== undefined) {
        expect(def.description.length, `${label}.${key}.description`).toBeGreaterThan(0);
      }
      for (const y of Object.values(def.yields)) {
        expect(Number.isInteger(y)).toBe(true);
        expect(y).toBeGreaterThanOrEqual(0);
      }
    }
  }

  it('defines all features with matching ids and non-negative modifiers', () => {
    expectValidDefs(FEATURES as Record<FeatureId, (typeof FEATURES)[FeatureId]>, 'FEATURES');
    expect(Object.keys(FEATURES).sort()).toEqual(
      ['beach', 'floodplain', 'forest', 'jungle', 'marsh'].sort(),
    );
  });

  it('defines all improvements, including the "none" sentinel with zero yields', () => {
    expectValidDefs(IMPROVEMENTS as Record<ImprovementId, (typeof IMPROVEMENTS)[ImprovementId]>, 'IMPROVEMENTS');
    expect(IMPROVEMENTS.none.yields).toEqual({});
    expect(IMPROVEMENTS.town.yields.gold).toBeGreaterThan(0);
  });

  it('defines all routes with matching ids', () => {
    expectValidDefs(ROUTES as Record<RouteId, (typeof ROUTES)[RouteId]>, 'ROUTES');
    expect(Object.keys(ROUTES).sort()).toEqual(['motorway', 'rail', 'road']);
  });

  it('defines all resources with a valid Civ resource kind', () => {
    expectValidDefs(RESOURCES as Record<ResourceId, (typeof RESOURCES)[ResourceId]>, 'RESOURCES');
    const kinds = new Set(['bonus', 'luxury', 'strategic']);
    for (const def of Object.values(RESOURCES)) {
      expect(kinds.has(def.kind)).toBe(true);
    }
  });

  it('keeps the terrain legend consistent with BASE_TERRAIN', () => {
    expect(TERRAIN_LEGEND.length).toBeGreaterThan(0);
    for (const entry of TERRAIN_LEGEND) {
      const def = BASE_TERRAIN[entry.id];
      expect(def, entry.id).toBeDefined();
      expect(entry.color).toBe(def.color);
      expect(entry.edge).toBe(def.edge);
      expect(entry.label.length).toBeGreaterThan(0);
    }
  });
});

describe('addYields / yieldsEqual', () => {
  it('adds partial yields onto a base and leaves inputs untouched', () => {
    const base: Yields = { food: 2, production: 0, gold: 0 };
    const out = addYields(base, { production: 1, gold: 2 });
    expect(out).toEqual({ food: 2, production: 1, gold: 2 });
    expect(base).toEqual({ food: 2, production: 0, gold: 0 });
  });

  it('treats undefined keys as zero', () => {
    expect(addYields({ food: 0, production: 0, gold: 0 }, {})).toEqual(ZERO_YIELDS);
    expect(yieldsEqual({ food: 1, production: 2, gold: 3 }, { food: 1, production: 2, gold: 3 })).toBe(true);
    expect(yieldsEqual({ food: 1, production: 2, gold: 3 }, { food: 1, production: 2, gold: 4 })).toBe(false);
  });
});

describe('resolveYields', () => {
  it('always returns a breakdown that sums exactly to the reported total', () => {
    const cases: TileData[] = [
      makeTile(),
      makeTile({ base: 'ocean', water: true }),
      makeTile({ base: 'coast', water: true, feature: 'beach' }),
      makeTile({ base: 'lake', water: true, river: true }),
      makeTile({ base: 'hills', feature: 'forest', improvement: 'quarry', resource: 'stone' }),
      makeTile({
        base: 'grassland',
        feature: 'jungle',
        improvement: 'town',
        routes: ['road', 'motorway', 'rail'],
        resource: 'sugar',
      }),
      makeTile({ base: 'plains', feature: 'marsh', improvement: 'farm', resource: 'crab' }),
      makeTile({ base: 'grassland', feature: 'floodplain', improvement: 'plantation', resource: 'timber', river: true }),
      makeTile({ base: 'mountain' }),
    ];

    for (const tile of cases) {
      const { yields, breakdown } = resolveYields(tile);
      expect(breakdown.length).toBeGreaterThan(0);
      const summed = sumYields(breakdown.map((b) => b.yields));
      expect(yields, `${tile.base}/${tile.feature ?? '-'}/${tile.improvement}`).toEqual(summed);
      // The total is never negative.
      expect(yields.food).toBeGreaterThanOrEqual(0);
      expect(yields.production).toBeGreaterThanOrEqual(0);
      expect(yields.gold).toBeGreaterThanOrEqual(0);
    }
  });

  it('starts the breakdown with the base terrain and skips the "none" improvement', () => {
    const { breakdown } = resolveYields(makeTile({ base: 'plains', improvement: 'none' }));
    expect(breakdown).toHaveLength(1);
    expect(breakdown[0].label).toBe(BASE_TERRAIN.plains.name);
    expect(breakdown[0].yields).toEqual(BASE_TERRAIN.plains.yields);
  });

  it('includes each contributing route once, in order', () => {
    const { breakdown } = resolveYields(makeTile({ routes: ['road', 'rail'] }));
    const labels = breakdown.map((b) => b.label);
    expect(labels).toContain(ROUTES.road.name);
    expect(labels).toContain(ROUTES.rail.name);
    expect(labels.indexOf(ROUTES.road.name)).toBeLessThan(labels.indexOf(ROUTES.rail.name));
  });

  it('adds a River line only when the tile is a river tile', () => {
    const dry = resolveYields(makeTile());
    const wet = resolveYields(makeTile({ river: true }));
    expect(dry.breakdown.some((b) => b.label === 'River')).toBe(false);
    expect(wet.breakdown.some((b) => b.label === 'River')).toBe(true);
    expect(wet.yields.gold).toBe(dry.yields.gold + 1);
  });

  it('labels resources with the "resource" suffix', () => {
    const { breakdown } = resolveYields(makeTile({ resource: 'fish' }));
    expect(breakdown.some((b) => b.label === `${RESOURCES.fish.name} resource`)).toBe(true);
  });

  it('gives a town on grassland more gold than bare grassland', () => {
    const bare = resolveYields(makeTile()).yields;
    const town = resolveYields(makeTile({ improvement: 'town' })).yields;
    expect(town.gold).toBeGreaterThan(bare.gold);
  });
});

describe('tileTitle', () => {
  it('joins base terrain, feature and improvement with " · "', () => {
    expect(tileTitle(makeTile({ base: 'grassland', feature: 'forest', improvement: 'farm' }))).toBe(
      'Grassland · Coastal Forest · Farm',
    );
  });

  it('omits the "none" improvement', () => {
    expect(tileTitle(makeTile({ base: 'ocean', improvement: 'none' }))).toBe('Ocean');
  });

  it('omits the beach feature from the title (it is the coastline, not a landmark)', () => {
    expect(tileTitle(makeTile({ base: 'coast', feature: 'beach' }))).toBe('Coast');
  });
});

describe('toTileView', () => {
  it('resolves every definition reference on the tile', () => {
    const tile = makeTile({
      base: 'hills',
      feature: 'forest',
      improvement: 'plantation',
      routes: ['motorway', 'rail'],
      resource: 'timber',
    });
    const view = toTileView(tile);
    expect(view.tile).toBe(tile);
    expect(view.terrain).toBe(BASE_TERRAIN.hills);
    expect(view.feature).toBe(FEATURES.forest);
    expect(view.improvement).toBe(IMPROVEMENTS.plantation);
    expect(view.resource).toBe(RESOURCES.timber);
    expect(view.routes).toEqual([ROUTES.motorway, ROUTES.rail]);
    expect(view.yields).toEqual(sumYields(view.breakdown.map((b) => b.yields)));
    expect(view.title).toBe(tileTitle(tile));
  });

  it('leaves optional refs undefined when the tile has none', () => {
    const view = toTileView(makeTile());
    expect(view.feature).toBeUndefined();
    expect(view.resource).toBeUndefined();
    expect(view.routes).toEqual([]);
  });

  it('does not cache or mutate the input tile', () => {
    const tile = makeTile({ base: 'coast', water: true, feature: 'beach' });
    const snapshot = structuredClone(tile);
    toTileView(tile);
    expect(tile).toEqual(snapshot);
  });
});
