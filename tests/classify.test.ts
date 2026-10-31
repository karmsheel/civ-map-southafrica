/**
 * OSM → Civilization tile classifier — unit tests.
 *
 * Two layers:
 *  1. A hand-built synthetic bundle (`classify-fixture.ts`) with known geometry,
 *     so each classification rule can be asserted on an exact tile.
 *  2. The committed real bundle, so the shipped map is checked against actual
 *     geography: ocean east of the real coastline, Park Rynie/Scottburgh on
 *     land, no NaN coordinates, exactly one tile per (col,row).
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  COVERAGE_SAMPLES,
  DEFAULT_HEX_RADIUS_M,
  classifyWorld,
  type ClassifiedWorld,
} from '../src/data/classify.ts';
import { BASE_TERRAIN, FEATURES, IMPROVEMENTS, RESOURCES, ROUTES } from '../src/core/terrain.ts';
import type { BaseTerrainId, FeatureId, ImprovementId, ResourceId, RouteId } from '../src/core/types.ts';
import {
  FIXTURE_COLS,
  FIXTURE_HEX_RADIUS_M,
  FIXTURE_ROWS,
  buildSyntheticBundle,
  tileCentre,
} from './classify-fixture.ts';
import { distanceToCoastlineM, isOceanSide, loadRealBundle } from './real-bundle.ts';

const BASES = new Set<string>(Object.keys(BASE_TERRAIN));
const FEATURE_IDS = new Set<string>(Object.keys(FEATURES));
const IMPROVEMENT_IDS = new Set<string>(Object.keys(IMPROVEMENTS));
const ROUTE_IDS = new Set<string>(Object.keys(ROUTES));
const RESOURCE_IDS = new Set<string>(Object.keys(RESOURCES));
const WATER_BASES = new Set<BaseTerrainId>(['ocean', 'coast', 'lake']);

function tileAt(world: ClassifiedWorld, col: number, row: number) {
  return world.tiles[row * world.cols + col]!;
}

/** Structural invariants every classified world must satisfy, synthetic or real. */
function expectValidWorld(world: ClassifiedWorld, bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number }) {
  expect(world.cols).toBeGreaterThan(0);
  expect(world.rows).toBeGreaterThan(0);
  expect(world.tiles).toHaveLength(world.cols * world.rows);

  const keys = new Set<string>();
  for (let row = 0; row < world.rows; row++) {
    for (let col = 0; col < world.cols; col++) {
      const tile = world.tiles[row * world.cols + col]!;
      expect(tile.col).toBe(col);
      expect(tile.row).toBe(row);
      expect(tile.key).toBe(`${col},${row}`);
      expect(keys.has(tile.key)).toBe(false);
      keys.add(tile.key);

      expect(BASES.has(tile.base), `base ${tile.base}`).toBe(true);
      expect(IMPROVEMENT_IDS.has(tile.improvement), `improvement ${tile.improvement}`).toBe(true);
      if (tile.feature) expect(FEATURE_IDS.has(tile.feature), `feature ${tile.feature}`).toBe(true);
      if (tile.resource) expect(RESOURCE_IDS.has(tile.resource), `resource ${tile.resource}`).toBe(true);
      for (const route of tile.routes) expect(ROUTE_IDS.has(route), `route ${route}`).toBe(true);
      expect(new Set(tile.routes).size).toBe(tile.routes.length);
      expect(['osm', 'derived', 'fallback']).toContain(tile.origin);

      // Water is exactly the water base terrains.
      expect(tile.water).toBe(WATER_BASES.has(tile.base));

      for (const value of [tile.x, tile.y, tile.lat, tile.lon]) {
        expect(Number.isFinite(value)).toBe(true);
      }
      // Centres must lie inside the playable window (half a hex of slack for
      // the edge rows/columns).
      expect(tile.lat).toBeGreaterThan(bounds.minLat - 0.003);
      expect(tile.lat).toBeLessThan(bounds.maxLat + 0.003);
      expect(tile.lon).toBeGreaterThan(bounds.minLon - 0.003);
      expect(tile.lon).toBeLessThan(bounds.maxLon + 0.003);
    }
  }
  expect(keys.size).toBe(world.tiles.length);
}

/* ================================================================== *
 * Synthetic fixture
 * ================================================================== */

describe('classifyWorld on a hand-built fixture', () => {
  const bundle = buildSyntheticBundle();
  let world: ClassifiedWorld;

  beforeAll(() => {
    world = classifyWorld(bundle, { hexRadiusM: FIXTURE_HEX_RADIUS_M });
  });

  it('uses the documented constants', () => {
    expect(DEFAULT_HEX_RADIUS_M).toBe(130);
    // The exact sample count is an implementation detail (13 today); it must
    // still be a meaningful lattice rather than a single centre sample.
    expect(Number.isInteger(COVERAGE_SAMPLES)).toBe(true);
    expect(COVERAGE_SAMPLES).toBeGreaterThanOrEqual(9);
  });

  it('builds exactly one tile per grid cell', () => {
    expect(world.cols).toBe(FIXTURE_COLS);
    expect(world.rows).toBe(FIXTURE_ROWS);
    expect(world.hexRadiusM).toBe(FIXTURE_HEX_RADIUS_M);
    expectValidWorld(world, bundle.meta.bounds);
  });

  it('places the fixture tiles on the documented hex centres', () => {
    for (const [col, row] of [
      [0, 0],
      [4, 3],
      [8, 7],
    ]) {
      const tile = tileAt(world, col!, row!);
      const expected = tileCentre(col!, row!);
      expect(tile.x).toBeCloseTo(expected.x, 6);
      expect(tile.y).toBeCloseTo(expected.y, 6);
    }
  });

  it('derives ocean, coast and beach from the coastline in the right order', () => {
    const ocean = tileAt(world, 8, 0);
    const coast = tileAt(world, 7, 0);
    const beach = tileAt(world, 5, 0);

    expect(ocean.base).toBe('ocean');
    expect(ocean.water).toBe(true);
    expect(ocean.origin).toBe('osm');
    expect(coast.base).toBe('coast');
    expect(coast.water).toBe(true);
    expect(beach.base).not.toBe('ocean');
    expect(beach.water).toBe(false);
    expect(beach.feature).toBe('beach');

    // Ocean and shallow coast are east of the coastline; the beach is landward.
    expect(isOceanSide(bundle, ocean.lat, ocean.lon)).toBe(true);
    expect(isOceanSide(bundle, coast.lat, coast.lon)).toBe(true);
    expect(isOceanSide(bundle, beach.lat, beach.lon)).toBe(false);
  });

  it('classifies a farmland polygon as a farm with honest osm origin', () => {
    const tile = tileAt(world, 1, 1);
    expect(tile.base).toBe('grassland');
    expect(tile.improvement).toBe('farm');
    expect(tile.origin).toBe('osm');
    expect(tile.labels).toContain('Cane Flats');
  });

  it('classifies a forest polygon as a forest feature with honest osm origin', () => {
    const tile = tileAt(world, 3, 1);
    expect(tile.feature).toBe('forest');
    expect(tile.origin).toBe('osm');
    expect(tile.labels).toContain('Dune Forest');
  });

  it('classifies a residential polygon + buildings as urban, driven by OSM', () => {
    const tile = tileAt(world, 2, 3);
    expect(['suburb', 'town']).toContain(tile.improvement);
    expect(tile.origin).toBe('osm');
    expect(tile.labels).toContain('Park Rynie suburb');
    expect(tile.sources.some((source) => source.type === 'way' && source.id === 4)).toBe(true);
  });

  it('classifies an orchard polygon as a sugarcane plantation', () => {
    const tile = tileAt(world, 1, 5);
    expect(tile.improvement).toBe('plantation');
    expect(tile.resource).toBe('sugar');
    expect(tile.origin).toBe('osm');
    expect(tile.labels).toContain('Macadamia Orchard');
  });

  it('turns the Mzimayi Estuary water area into a lake and marsh edges', () => {
    const lake = tileAt(world, 3, 5);
    expect(lake.base).toBe('lake');
    expect(lake.water).toBe(true);
    expect(lake.origin).toBe('osm');
    expect(lake.resource).toBe('fish');
    expect(lake.labels).toContain('Mzimayi Estuary');
    // The estuary is inland, i.e. west of the coastline.
    expect(isOceanSide(bundle, lake.lat, lake.lon)).toBe(false);

    // Its landward neighbours are marsh (derived heuristic) with crab.
    for (const [col, row] of [
      [2, 5],
      [4, 5],
    ]) {
      const neighbour = tileAt(world, col!, row!);
      expect(neighbour.feature).toBe('marsh');
      expect(neighbour.resource).toBe('crab');
      expect(neighbour.origin).toBe('derived');
    }
  });

  it('routes the motorway and railway across the hexes they cross', () => {
    for (let col = 0; col < world.cols; col++) {
      expect(tileAt(world, col, 4).routes, `motorway in col ${col}`).toContain('motorway');
      expect(tileAt(world, col, 2).routes, `rail in col ${col}`).toContain('rail');
    }
    expect(world.tiles.filter((tile) => tile.routes.includes('motorway')).length).toBeGreaterThanOrEqual(6);
    expect(world.tiles.filter((tile) => tile.routes.includes('rail')).length).toBeGreaterThanOrEqual(6);
    // Named line labels surface on the tiles.
    expect(world.tiles.some((tile) => tile.labels.includes('N2'))).toBe(true);
    expect(world.tiles.some((tile) => tile.labels.includes('Natal South Coast Line'))).toBe(true);
  });

  it('flags river tiles from the waterway line and never on water', () => {
    const riverTiles = world.tiles.filter((tile) => tile.river === true);
    expect(riverTiles.length).toBeGreaterThan(0);
    for (const tile of riverTiles) {
      expect(tile.water).toBe(false);
      expect(tile.col).toBe(4); // the fixture river is a straight N–S line at x=30 m
    }
    expect(world.counts.river).toBe(riverTiles.length);
  });

  it('assigns fish to sea tiles and leaves untouched land as derived', () => {
    for (const tile of world.tiles) {
      if (tile.base === 'ocean') {
        expect(tile.resource).toBe('fish');
        expect(tile.origin).toBe('osm');
      } else if (tile.base === 'coast') {
        expect(tile.resource).toBe('fish');
        // Coast tiles are OSM-derived; the fishing-grounds heuristic can
        // legitimately upgrade a beach-adjacent coast tile (origin 'derived').
        expect(['osm', 'derived']).toContain(tile.origin);
      }
    }
    const untouched = tileAt(world, 0, 0);
    expect(untouched.improvement).toBe('none');
    expect(untouched.origin).toBe('derived');
    expect(untouched.sources).toHaveLength(0);
    expect(world.tiles.some((tile) => tile.origin === 'fallback')).toBe(false);
  });

  it('resolves the Park Rynie place node into a Civ-style city', () => {
    expect(world.cities).toHaveLength(1);
    const city = world.cities[0]!;
    expect(city.name).toBe('Park Rynie');
    expect(city.kind).toBe('town');
    expect(city.population).toBeGreaterThanOrEqual(180);
    // Civ-style size estimate from built-up tiles: 200 + 300 per built tile,
    // floored at 180 (see resolveCities in src/data/classify.ts).
    expect(city.population).toBeLessThanOrEqual(200 + 300 * city.tileKeys.length);
    expect(city.tileKeys.length).toBeGreaterThan(0);
    expect(city.tileKeys).toContain('4,3');
    for (const key of city.tileKeys) {
      const [col, row] = key.split(',').map(Number);
      expect(tileAt(world, col!, row!).key).toBe(key);
    }
  });

  it('reports counts that agree with the tiles', () => {
    expect(world.counts.tiles).toBe(world.tiles.length);
    expect(world.counts.cities).toBe(world.cities.length);
    expect(world.counts.land + world.counts.water).toBe(world.tiles.length);
    expect(world.counts.water).toBe(world.tiles.filter((tile) => tile.water).length);
    expect(world.counts.land).toBe(world.tiles.filter((tile) => !tile.water).length);
    for (const base of BASES) {
      const actual = world.tiles.filter((tile) => tile.base === base).length;
      expect(world.counts[base] ?? 0, base).toBe(actual);
    }
  });

  it('is deterministic', () => {
    const again = classifyWorld(bundle, { hexRadiusM: FIXTURE_HEX_RADIUS_M });
    const shape = (w: ClassifiedWorld) =>
      w.tiles.map((tile) => ({
        key: tile.key,
        base: tile.base,
        feature: tile.feature,
        improvement: tile.improvement,
        routes: tile.routes,
        resource: tile.resource,
        origin: tile.origin,
        labels: tile.labels,
      }));
    expect(shape(again)).toEqual(shape(world));
  });

  it('honours a custom hex radius', () => {
    const smaller = classifyWorld(bundle, { hexRadiusM: 60 });
    expect(smaller.hexRadiusM).toBe(60);
    expect(smaller.cols).not.toBe(world.cols);
    expectValidWorld(smaller, bundle.meta.bounds);
  });
});

/* ================================================================== *
 * Real committed bundle
 * ================================================================== */

describe('classifyWorld on the real Park Rynie bundle', () => {
  const bundle = loadRealBundle();
  let world: ClassifiedWorld;

  beforeAll(() => {
    world = classifyWorld(bundle);
  });

  it('produces a complete, finite grid over the playable window', () => {
    expectValidWorld(world, bundle.meta.bounds);
    expect(world.tiles.length).toBeGreaterThan(2_000);
    expect(world.hexRadiusM).toBe(DEFAULT_HEX_RADIUS_M);
    // The grid must actually cover the window (within one hex).
    expect(world.cols * world.hexRadiusM * Math.sqrt(3)).toBeGreaterThan(8_000);
    expect(world.rows * 1.5 * world.hexRadiusM).toBeGreaterThan(9_000);
  });

  it('puts every ocean and coast tile east of the real coastline', () => {
    const ocean = world.tiles.filter((tile) => tile.base === 'ocean');
    const coast = world.tiles.filter((tile) => tile.base === 'coast');
    expect(ocean.length).toBeGreaterThan(500);
    expect(coast.length).toBeGreaterThan(50);
    for (const tile of ocean) {
      expect(
        isOceanSide(bundle, tile.lat, tile.lon),
        `ocean tile ${tile.key} at ${tile.lat.toFixed(4)},${tile.lon.toFixed(4)} is west of the coastline`,
      ).toBe(true);
    }
    // A handful of coast tiles can legitimately sit inside the estuary-mouth
    // curve where a straight ray cast and the raster flood-fill disagree.
    const westCoast = coast.filter((tile) => !isOceanSide(bundle, tile.lat, tile.lon));
    expect(westCoast.length).toBeLessThanOrEqual(2);
  });

  it('puts land tiles west of the real coastline (allowing a couple of bay-edge tiles)', () => {
    const land = world.tiles.filter((tile) => !tile.water);
    expect(land.length).toBeGreaterThan(500);
    const eastOfCoast = land.filter((tile) => isOceanSide(bundle, tile.lat, tile.lon));
    // Allow a couple of bay/edge artefacts; no systematic error.
    expect(eastOfCoast.length).toBeLessThanOrEqual(2);
  });

  it('keeps the shallow coast band close to the shore and open ocean further out', () => {
    const meanDistance = (tiles: typeof world.tiles): number =>
      tiles.reduce((sum, tile) => sum + distanceToCoastlineM(bundle, tile.lat, tile.lon), 0) /
      Math.max(1, tiles.length);
    const coast = world.tiles.filter((tile) => tile.base === 'coast');
    const ocean = world.tiles.filter((tile) => tile.base === 'ocean');
    const beach = world.tiles.filter((tile) => tile.feature === 'beach');
    expect(coast.length).toBeGreaterThan(10);
    expect(ocean.length).toBeGreaterThan(100);
    expect(meanDistance(coast)).toBeLessThan(meanDistance(ocean));
    for (const tile of coast) {
      expect(distanceToCoastlineM(bundle, tile.lat, tile.lon)).toBeLessThan(400);
    }
    expect(beach.length).toBeGreaterThan(5);
    for (const tile of beach) {
      expect(tile.water).toBe(false);
      expect(distanceToCoastlineM(bundle, tile.lat, tile.lon)).toBeLessThan(250);
    }
  });

  it('puts Park Rynie and Scottburgh on land', () => {
    for (const name of ['Park Rynie', 'Scottburgh']) {
      const city = world.cities.find((candidate) => candidate.name === name);
      expect(city, `${name} city missing`).toBeDefined();
      expect(city!.kind).toBe('town');
      // Nearest tile centre to the real place node must be land.
      let nearest = world.tiles[0]!;
      let nearestDistance = Infinity;
      for (const tile of world.tiles) {
        const dx = (tile.lon - city!.lon) * 111_320 * Math.cos((city!.lat * Math.PI) / 180);
        const dy = (tile.lat - city!.lat) * 110_574;
        const distance = Math.hypot(dx, dy);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = tile;
        }
      }
      expect(nearest.water, `${name} resolves to a water tile ${nearest.key}`).toBe(false);
      expect(nearestDistance).toBeLessThan(200);
    }
  });

  it('finds the real terrain, routes, resources and improvements in the data', () => {
    const bases = new Set(world.tiles.map((tile) => tile.base));
    for (const expected of ['ocean', 'coast', 'lake', 'grassland', 'plains', 'hills']) {
      expect(bases.has(expected as BaseTerrainId), `missing base ${expected}`).toBe(true);
    }
    // There is no mountain in Park Rynie.
    expect(bases.has('mountain')).toBe(false);

    const features = new Set(world.tiles.map((tile) => tile.feature).filter(Boolean));
    expect(features.has('beach' as FeatureId)).toBe(true);
    expect(features.has('forest' as FeatureId)).toBe(true);

    const improvements = new Set(world.tiles.map((tile) => tile.improvement));
    for (const expected of ['farm', 'plantation', 'town', 'suburb'] as ImprovementId[]) {
      expect(improvements.has(expected), `missing improvement ${expected}`).toBe(true);
    }

    const routes = new Set<RouteId>(world.tiles.flatMap((tile) => tile.routes));
    for (const expected of ['motorway', 'rail', 'road'] as RouteId[]) {
      expect(routes.has(expected), `missing route ${expected}`).toBe(true);
    }
    // The N2 and the railway are labelled.
    expect(world.tiles.some((tile) => tile.labels.includes('N2'))).toBe(true);
    expect(world.tiles.some((tile) => tile.labels.some((label) => /Natal South Coast Line|railway/i.test(label)))).toBe(true);

    const resources = new Set(world.tiles.map((tile) => tile.resource).filter(Boolean));
    expect(resources.has('fish' as ResourceId)).toBe(true);
    expect(resources.has('sugar' as ResourceId)).toBe(true);
    expect(resources.has('timber' as ResourceId)).toBe(true);

    // The Mzimayi Estuary reads as an inland lake (not ocean).
    const lake = world.tiles.find((tile) => tile.base === 'lake');
    expect(lake, 'no lake/estuary tile').toBeDefined();
    expect(lake!.water).toBe(true);
    expect(isOceanSide(bundle, lake!.lat, lake!.lon)).toBe(false);
  });

  it('is honest about origin: OSM where geometry drove it, derived for heuristics, never fallback', () => {
    const origins = { osm: 0, derived: 0, fallback: 0 };
    for (const tile of world.tiles) origins[tile.origin]++;
    expect(origins.fallback).toBe(0);
    expect(origins.osm).toBeGreaterThan(origins.derived);
    expect(origins.osm).toBeGreaterThan(500);
    // Tiles with polygon sources should not claim fallback; tiles with labels
    // should carry the OSM sources that produced them.
    for (const tile of world.tiles) {
      if (tile.labels.length > 0) expect(tile.origin).not.toBe('fallback');
    }
  });

  it('reports consistent counts and a populated city list', () => {
    expect(world.counts.tiles).toBe(world.tiles.length);
    expect(world.counts.land + world.counts.water).toBe(world.tiles.length);
    expect(world.counts.cities).toBe(world.cities.length);
    expect(world.cities.length).toBeGreaterThanOrEqual(4);
    expect(world.cities.some((city) => city.name === 'Park Rynie')).toBe(true);
    expect(world.cities.some((city) => city.name === 'Scottburgh')).toBe(true);
    for (const city of world.cities) {
      expect(city.population).toBeGreaterThanOrEqual(180);
      expect(city.tileKeys.length).toBeGreaterThan(0);
      expect(city.tagline.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic for the real bundle', () => {
    const again = classifyWorld(bundle);
    expect(again.tiles.length).toBe(world.tiles.length);
    for (let i = 0; i < world.tiles.length; i += 97) {
      expect(again.tiles[i]).toEqual(world.tiles[i]);
    }
  });
});
