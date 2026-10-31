/**
 * World assembly + loader — unit tests.
 *
 * `buildWorld()` is the pure bundle → WorldModel step; `loadWorld()` is the
 * resilient entry point the app calls. Fetch is mocked in every test, so the
 * fallback path and error handling are exercised deterministically offline.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BUNDLE_PATH,
  HEX_RADIUS_M,
  buildFallbackWorld,
  buildWorld,
  bundleUrl,
  loadOsmBundle,
  loadWorld,
} from '../src/data/world.ts';
import { classifyWorld } from '../src/data/classify.ts';
import type { WorldModel } from '../src/core/types.ts';
import { jsonResponse } from './helpers.ts';
import { loadRealBundle } from './real-bundle.ts';

const bundle = loadRealBundle();

function stubFetch(handler: () => unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => handler()));
}

function expectValidWorldShape(world: WorldModel): void {
  expect(world.cols).toBeGreaterThan(0);
  expect(world.rows).toBeGreaterThan(0);
  expect(world.tiles).toHaveLength(world.cols * world.rows);
  expect(world.byKey.size).toBe(world.tiles.length);
  const keys = new Set<string>();
  for (const tile of world.tiles) {
    expect(tile.key).toBe(`${tile.col},${tile.row}`);
    expect(keys.has(tile.key)).toBe(false);
    keys.add(tile.key);
    expect(world.byKey.get(tile.key)).toBe(tile);
    expect(Number.isFinite(tile.lat)).toBe(true);
    expect(Number.isFinite(tile.lon)).toBe(true);
    expect(Number.isFinite(tile.x)).toBe(true);
    expect(Number.isFinite(tile.y)).toBe(true);
    expect(tile.lat).toBeGreaterThan(world.bounds.minLat - 0.003);
    expect(tile.lat).toBeLessThan(world.bounds.maxLat + 0.003);
    expect(tile.lon).toBeGreaterThan(world.bounds.minLon - 0.003);
    expect(tile.lon).toBeLessThan(world.bounds.maxLon + 0.003);
  }
  for (const city of world.cities) {
    expect(city.tileKeys.length).toBeGreaterThan(0);
    expect(city.population).toBeGreaterThanOrEqual(180);
    for (const key of city.tileKeys) expect(world.byKey.has(key), `city ${city.name} key ${key}`).toBe(true);
  }
  expect(world.meta.generatedAt).toBeTypeOf('string');
  expect(Number.isNaN(Date.parse(world.meta.generatedAt))).toBe(false);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('bundle URL + loading', () => {
  it('resolves the committed bundle under the Vite base', () => {
    const url = bundleUrl();
    expect(url.endsWith(BUNDLE_PATH)).toBe(true);
    expect(BUNDLE_PATH).toBe('data/osm-park-rynie.json');
  });

  it('loads and validates the real bundle through fetch', async () => {
    stubFetch(() => jsonResponse(bundle));
    const loaded = await loadOsmBundle();
    expect(loaded.ways.length).toBe(bundle.ways.length);
    expect(loaded.meta.name).toBe('Park Rynie');
  });

  it('throws a descriptive error on a non-2xx bundle response', async () => {
    stubFetch(() => jsonResponse({}, { status: 404, statusText: 'Not Found' }));
    await expect(loadOsmBundle()).rejects.toThrow(/HTTP 404/);
  });

  it('rejects malformed bundles before the classifier sees them', async () => {
    stubFetch(() => jsonResponse({ ways: [], nodes: [], areas: [] })); // no meta
    await expect(loadOsmBundle()).rejects.toThrow(/missing meta/);

    stubFetch(() =>
      jsonResponse({ meta: { center: { lat: -30, lon: 30 }, bounds: { minLat: 'nope' } } }),
    );
    await expect(loadOsmBundle()).rejects.toThrow(/meta\.bounds/);
  });
});

describe('buildWorld (pure)', () => {
  let world: WorldModel;

  beforeAll(() => {
    world = buildWorld(bundle);
  });

  it('wraps the classifier output in a complete WorldModel', () => {
    const classification = classifyWorld(bundle);
    expect(world.name).toBe('Park Rynie');
    expect(world.region).toMatch(/KwaZulu-Natal/i);
    expect(world.country).toBe('South Africa');
    expect(world.center.lat).toBeCloseTo(bundle.meta.center.lat, 9);
    expect(world.center.lon).toBeCloseTo(bundle.meta.center.lon, 9);
    expect(world.bounds).toEqual(bundle.meta.bounds);
    expect(world.hexRadiusM).toBe(HEX_RADIUS_M);
    expect(world.hexRadiusM).toBe(130);
    expect(world.cols).toBe(classification.cols);
    expect(world.rows).toBe(classification.rows);
    expect(world.tiles.length).toBe(classification.tiles.length);
    expect(world.cities.length).toBe(classification.cities.length);
    expect(world.meta.counts).toEqual(classification.counts);
    expect(world.meta.generatedAt).toBe(bundle.meta.generatedAt);
  });

  it('builds a consistent byKey index and valid city territories', () => {
    expectValidWorldShape(world);
  });

  it('carries the licence, fallback and honesty notes into the UI metadata', () => {
    const notes = (world.meta.notes ?? []).join('\n');
    expect(notes).toMatch(/OpenStreetMap contributors/);
    expect(notes).toMatch(/ODbL/);
    expect(notes).toMatch(/not census/i);
    expect(notes).toMatch(/coastline/i);
    expect(notes).toMatch(/elevation/i);
  });

  it('resolves the named towns as Civ-style cities', () => {
    const parkRynie = world.cities.find((city) => city.name === 'Park Rynie');
    const scottburgh = world.cities.find((city) => city.name === 'Scottburgh');
    expect(parkRynie).toBeDefined();
    expect(scottburgh).toBeDefined();
    expect(parkRynie!.kind).toBe('town');
    expect(scottburgh!.kind).toBe('town');
    expect(parkRynie!.tagline.length).toBeGreaterThan(0);
  });

  it('honours a custom hex radius', () => {
    const coarse = buildWorld(bundle, { hexRadiusM: 100 });
    expect(coarse.hexRadiusM).toBe(100);
    expect(coarse.tiles).toHaveLength(coarse.cols * coarse.rows);
    expect(coarse.cols).not.toBe(world.cols);
    expectValidWorldShape(coarse);
  });
});

describe('loadWorld (resilient entry point)', () => {
  it('loads the real world when the bundle is available', async () => {
    stubFetch(() => jsonResponse(bundle));
    const world = await loadWorld();
    expect(world.name).toBe('Park Rynie');
    expect(world.tiles.length).toBeGreaterThan(2_000);
    expect((world.meta.notes ?? []).join(' ')).toMatch(/OpenStreetMap contributors/);
    expect(world.tiles.some((tile) => tile.origin === 'fallback')).toBe(false);
    expectValidWorldShape(world);
  });

  it('falls back to a synthetic coastal world when the bundle cannot be fetched', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubFetch(() => Promise.reject(new TypeError('offline')));
    const world = await loadWorld();

    expect(warn).toHaveBeenCalled();
    expect(world.name).toBe('Park Rynie');
    expect(world.tiles).toHaveLength(world.cols * world.rows);
    expect(world.tiles.every((tile) => tile.origin === 'fallback')).toBe(true);
    expect((world.meta.notes ?? [])[0]).toMatch(/synthetic|placeholder/i);
    expect((world.meta.notes ?? []).join(' ')).toMatch(/offline/);
    expectValidWorldShape(world);

    // Still a playable coastal world: ocean east, land west, roads and a town.
    const ocean = world.tiles.filter((tile) => tile.base === 'ocean');
    const land = world.tiles.filter((tile) => !tile.water);
    expect(ocean.length).toBeGreaterThan(50);
    expect(land.length).toBeGreaterThan(100);
    const meanCol = (tiles: typeof world.tiles) =>
      tiles.reduce((sum, tile) => sum + tile.col, 0) / tiles.length;
    expect(meanCol(ocean)).toBeGreaterThan(meanCol(land));
    expect(world.tiles.some((tile) => tile.routes.includes('motorway'))).toBe(true);
    expect(world.tiles.some((tile) => tile.routes.includes('rail'))).toBe(true);
    expect(world.tiles.some((tile) => tile.labels.includes('N2'))).toBe(true);
    expect(world.tiles.some((tile) => tile.base === 'lake')).toBe(true);
    expect(world.cities.map((city) => city.name)).toEqual(
      expect.arrayContaining(['Park Rynie', 'Scottburgh']),
    );
  });

  it('falls back when the bundle is malformed JSON', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubFetch(() => jsonResponse({ meta: null, ways: 'nope' }));
    const world = await loadWorld();
    expect(world.tiles.every((tile) => tile.origin === 'fallback')).toBe(true);
  });
});

describe('buildFallbackWorld', () => {
  const world = buildFallbackWorld('unit test');

  it('is a small, complete, fallback-labelled world', () => {
    expectValidWorldShape(world);
    expect(world.cols).toBe(26);
    expect(world.rows).toBe(18);
    expect(world.tiles).toHaveLength(26 * 18);
    expect((world.meta.notes ?? []).join(' ')).toMatch(/unit test/);
  });

  it('contains every Civ terrain class the renderer and legend expect', () => {
    const bases = new Set(world.tiles.map((tile) => tile.base));
    expect(bases.has('ocean')).toBe(true);
    expect(bases.has('coast')).toBe(true);
    expect(bases.has('lake')).toBe(true);
    expect(bases.has('grassland')).toBe(true);
    expect(bases.has('plains')).toBe(true);
    expect(bases.has('hills')).toBe(true);
  });

  it('keeps the map legible: ocean east of the beach, town and estuary present', () => {
    const water = world.tiles.filter((tile) => tile.water && tile.base !== 'lake');
    const land = world.tiles.filter((tile) => !tile.water);
    const meanCol = (tiles: typeof world.tiles) =>
      tiles.reduce((sum, tile) => sum + tile.col, 0) / tiles.length;
    expect(meanCol(water)).toBeGreaterThan(meanCol(land));
    expect(world.tiles.some((tile) => tile.feature === 'beach')).toBe(true);
    expect(world.tiles.some((tile) => tile.improvement === 'town')).toBe(true);
    expect(world.tiles.some((tile) => tile.feature === 'marsh')).toBe(true);
  });
});
