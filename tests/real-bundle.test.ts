/**
 * Real OSM bundle invariants.
 *
 * The app's terrain comes from `public/data/osm-park-rynie.json`; these tests
 * validate that committed artefact directly (no browser, no network) so a bad
 * re-fetch cannot silently ship. Geographic truth is checked with an even-odd
 * ray cast against the real coastline: the Indian Ocean is east of the shore.
 */

import { describe, expect, it } from 'vitest';
import {
  allCoordinates,
  areaWithTag,
  coastlineLonAt,
  coastlineWays,
  findNodes,
  isOceanSide,
  loadRealBundle,
} from './real-bundle.ts';

const bundle = loadRealBundle();
const meta = bundle.meta;

describe('bundle metadata', () => {
  it('describes Park Rynie in KwaZulu-Natal with attribution and ODbL licence', () => {
    expect(meta.name).toBe('Park Rynie');
    expect(meta.region).toMatch(/KwaZulu-Natal/i);
    expect(meta.country).toBe('South Africa');
    expect(meta.attribution).toMatch(/OpenStreetMap contributors/i);
    expect(meta.license).toMatch(/ODbL/i);
    expect(meta.source).toMatch(/OpenStreetMap/i);
    expect(Number.isNaN(Date.parse(meta.generatedAt))).toBe(false);
  });

  it('is centred on Park Rynie and its playable bounds contain the centre', () => {
    expect(meta.center.lat).toBeCloseTo(-30.3225, 3);
    expect(meta.center.lon).toBeCloseTo(30.7378, 3);
    const { bounds } = meta;
    expect(bounds.minLat).toBeLessThan(meta.center.lat);
    expect(bounds.maxLat).toBeGreaterThan(meta.center.lat);
    expect(bounds.minLon).toBeLessThan(meta.center.lon);
    expect(bounds.maxLon).toBeGreaterThan(meta.center.lon);
    // The playable window is the documented ~9 km × 9 km box.
    expect(bounds.maxLat - bounds.minLat).toBeCloseTo(0.1, 6);
    expect(bounds.maxLon - bounds.minLon).toBeCloseTo(0.1, 6);
  });

  it('fetched a wider window than the playable map so the coastline runs past every edge', () => {
    const { fetchBounds } = meta;
    expect(fetchBounds.minLat).toBeLessThan(meta.bounds.minLat);
    expect(fetchBounds.maxLat).toBeGreaterThan(meta.bounds.maxLat);
    expect(fetchBounds.minLon).toBeLessThan(meta.bounds.minLon);
    expect(fetchBounds.maxLon).toBeGreaterThan(meta.bounds.maxLon);
  });

  it('quotes counts that match the elements actually committed', () => {
    expect(meta.counts.ways).toBe(bundle.ways.length);
    expect(meta.counts.nodes).toBe(bundle.nodes.length);
    expect(meta.counts.areas).toBe(bundle.areas.length);
    const count = (predicate: (tags: Record<string, string>) => boolean) =>
      bundle.ways.filter((way) => predicate(way.tags)).length;
    expect(meta.counts.coastline).toBe(count((tags) => tags.natural === 'coastline'));
    expect(meta.counts.highways).toBe(count((tags) => !!tags.highway));
    expect(meta.counts.railways).toBe(count((tags) => !!tags.railway));
    expect(meta.counts.waterways).toBe(count((tags) => !!tags.waterway));
    expect(meta.counts.buildings).toBe(count((tags) => !!tags.building));
    expect(meta.counts.landuse).toBe(count((tags) => !!tags.landuse));
  });
});

describe('bundle geometry', () => {
  it('has at least 900 real ways and a handful of named places', () => {
    expect(bundle.ways.length).toBeGreaterThan(900);
    expect(bundle.nodes.length).toBeGreaterThan(20);
    expect(findNodes(bundle, (node) => !!node.tags.place).length).toBeGreaterThan(5);
  });

  it('has unique way ids and non-empty tag objects', () => {
    const ids = bundle.ways.map((way) => way.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const way of bundle.ways) {
      expect(way.geometry.length).toBeGreaterThan(0);
      expect(way.tags).toBeTypeOf('object');
    }
  });

  it('has finite coordinates near the fetch window (no NaN, no swapped lon/lat)', () => {
    // The OSM API returns full ways that *cross* the bbox, so long features
    // (the coastline, the N2, the railway) legitimately run a few km past the
    // fetch window. Allow a generous ~11 km margin; the point of this test is
    // to catch NaN, swapped lon/lat and gross corruption.
    const { fetchBounds } = meta;
    const margin = 0.1;
    for (const [lon, lat] of allCoordinates(bundle)) {
      expect(Number.isFinite(lon), `lon ${lon}`).toBe(true);
      expect(Number.isFinite(lat), `lat ${lat}`).toBe(true);
      // Park Rynie is ~30°E, ~30°S: a swapped pair would be obvious.
      expect(lon).toBeGreaterThan(fetchBounds.minLon - margin);
      expect(lon).toBeLessThan(fetchBounds.maxLon + margin);
      expect(lat).toBeGreaterThan(fetchBounds.minLat - margin);
      expect(lat).toBeLessThan(fetchBounds.maxLat + margin);
    }
  });

  it('rounds coordinates to at most 6 decimal places', () => {
    for (const [lon, lat] of allCoordinates(bundle)) {
      expect(Math.abs(lon * 1e6 - Math.round(lon * 1e6))).toBeLessThan(1e-3);
      expect(Math.abs(lat * 1e6 - Math.round(lat * 1e6))).toBeLessThan(1e-3);
    }
  });

  it('keeps the pruned tag vocabulary (no address/power noise)', () => {
    const allowed = new Set([
      'name', 'name:en', 'natural', 'landuse', 'leisure', 'building', 'highway',
      'railway', 'waterway', 'amenity', 'shop', 'place', 'tourism', 'man_made',
      'sport', 'surface', 'maxspeed', 'lanes', 'oneway', 'bridge', 'tunnel',
      'layer', 'ref', 'electrified', 'gauge', 'usage', 'service', 'website',
      'wikidata', 'wikipedia', 'boundary', 'protection_title', 'aeroway',
      'opening_hours', 'operator',
    ]);
    for (const way of bundle.ways) {
      for (const key of Object.keys(way.tags)) {
        expect(allowed.has(key), `unexpected tag ${key}`).toBe(true);
      }
    }
  });

  it('contains the N2 motorway, the railway and the Mzimayi estuary water', () => {
    const motorway = bundle.ways.some((way) =>
      ['motorway', 'trunk', 'primary'].includes(way.tags.highway ?? ''),
    );
    const rail = bundle.ways.some((way) => way.tags.railway === 'rail');
    const waterAreas = areaWithTag(bundle, 'natural', 'water');
    const waterwayLines = bundle.ways.filter((way) => !!way.tags.waterway);
    expect(motorway).toBe(true);
    expect(rail).toBe(true);
    expect(waterAreas.length).toBeGreaterThanOrEqual(2);
    expect(waterwayLines.length).toBeGreaterThan(0);
  });
});

describe('geographic truth: the sea is east of the coastline', () => {
  const coastline = coastlineWays(bundle);

  it('has a coastline that spans the whole playable map north–south', () => {
    expect(coastline.length).toBeGreaterThan(5);
    const lats = coastline.flatMap((way) => way.geometry.map(([, lat]) => lat));
    const lons = coastline.flatMap((way) => way.geometry.map(([lon]) => lon));
    expect(Math.min(...lats)).toBeLessThan(meta.bounds.minLat);
    expect(Math.max(...lats)).toBeGreaterThan(meta.bounds.maxLat);
    expect(Math.min(...lons)).toBeGreaterThan(meta.fetchBounds.minLon);
    expect(Math.max(...lons)).toBeLessThan(meta.fetchBounds.maxLon);
  });

  it('classifies the known ocean sample points as ocean-side and land points as land-side', () => {
    // Park Rynie town centre sits ~1 km inland of the shore.
    expect(isOceanSide(bundle, -30.3225, 30.7378)).toBe(false);
    // Scottburgh town centre.
    expect(isOceanSide(bundle, -30.286041, 30.754365)).toBe(false);
    // Open water: ~2 km east of the town, well past the surf line.
    expect(isOceanSide(bundle, -30.3225, 30.76)).toBe(true);
    expect(isOceanSide(bundle, -30.31, 30.77)).toBe(true);
    // Inland cane fields, ~2.5 km west of the centre.
    expect(isOceanSide(bundle, -30.3225, 30.712)).toBe(false);
  });

  it('places the coastline west of every sampled sea point and east of every land point', () => {
    for (const [lat, lon] of [
      [-30.36, 30.755],
      [-30.34, 30.75],
      [-30.30, 30.76],
      [-30.27, 30.77],
    ]) {
      const coastLon = coastlineLonAt(bundle, lat);
      expect(coastLon, `coastline at ${lat}`).not.toBeNull();
      expect(isOceanSide(bundle, lat, lon)).toBe(lon > coastLon!);
    }
  });

  it('is mostly ocean to the east of the playable window and mostly land to the west', () => {
    let ocean = 0;
    let land = 0;
    for (let i = 0; i < 40; i++) {
      const lat = -30.37 + (i / 39) * 0.09;
      const eastLon = meta.bounds.maxLon - 0.005;
      const westLon = meta.bounds.minLon + 0.005;
      if (isOceanSide(bundle, lat, eastLon)) ocean++;
      if (!isOceanSide(bundle, lat, westLon)) land++;
    }
    expect(ocean).toBeGreaterThanOrEqual(38);
    expect(land).toBeGreaterThanOrEqual(38);
  });
});
