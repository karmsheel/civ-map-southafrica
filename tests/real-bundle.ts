/**
 * Helpers for tests that use the committed real-OSM bundle.
 *
 * These tests intentionally read the same file the app ships, so they catch a
 * stale/corrupt data bundle and geographic regressions (ocean on the wrong side
 * of the coastline, listings outside the map, etc.).
 */

import { readFileSync } from 'node:fs';
import type { LonLat, OsmArea, OsmBundle, OsmNode, OsmWay } from '../src/data/geo-types.ts';
import { createProjection, project } from '../src/core/geo.ts';

export const BUNDLE_PATH = new URL('../public/data/osm-park-rynie.json', import.meta.url);

let cached: OsmBundle | null = null;

export function loadRealBundle(): OsmBundle {
  if (!cached) {
    cached = JSON.parse(readFileSync(BUNDLE_PATH, 'utf8')) as OsmBundle;
  }
  return cached;
}

export const coastlineWays = (bundle: OsmBundle): OsmWay[] =>
  bundle.ways.filter((way) => way.tags.natural === 'coastline');

/**
 * Even-odd ray casting against the coastline polylines: a point is on the
 * ocean side when a horizontal ray cast west crosses the coastline an odd
 * number of times. This is how the classifier's flood-fill defines the sea,
 * and it handles the Scottburgh bay without assuming a straight shoreline.
 */
export function isOceanSide(bundle: OsmBundle, lat: number, lon: number): boolean {
  let crossings = 0;
  for (const way of coastlineWays(bundle)) {
    const geometry = way.geometry;
    for (let i = 0; i < geometry.length - 1; i++) {
      const [lon1, lat1] = geometry[i]!;
      const [lon2, lat2] = geometry[i + 1]!;
      // Does this segment straddle the ray's latitude?
      if (lat1 > lat === lat2 > lat) continue;
      if (lat1 === lat2) continue;
      const lonAtLat = lon1 + ((lat - lat1) / (lat2 - lat1)) * (lon2 - lon1);
      if (lonAtLat < lon) crossings++;
    }
  }
  return crossings % 2 === 1;
}

/** Longitude of the coastline at a given latitude (mean of all crossings). */
export function coastlineLonAt(bundle: OsmBundle, lat: number): number | null {
  const crossings: number[] = [];
  for (const way of coastlineWays(bundle)) {
    const geometry = way.geometry;
    for (let i = 0; i < geometry.length - 1; i++) {
      const [lon1, lat1] = geometry[i]!;
      const [lon2, lat2] = geometry[i + 1]!;
      if (lat1 > lat === lat2 > lat) continue;
      if (lat1 === lat2) continue;
      crossings.push(lon1 + ((lat - lat1) / (lat2 - lat1)) * (lon2 - lon1));
    }
  }
  if (crossings.length === 0) return null;
  return crossings.reduce((a, b) => a + b, 0) / crossings.length;
}

export function allCoordinates(bundle: OsmBundle): LonLat[] {
  const out: LonLat[] = [];
  for (const way of bundle.ways) out.push(...way.geometry);
  for (const area of bundle.areas) {
    for (const ring of area.outer) out.push(...ring);
    for (const ring of area.inner) out.push(...ring);
  }
  return out;
}

export function findNodes(bundle: OsmBundle, predicate: (node: OsmNode) => boolean): OsmNode[] {
  return bundle.nodes.filter(predicate);
}

export function areaWithTag(bundle: OsmBundle, key: string, value: string): OsmArea[] {
  return bundle.areas.filter((area) => area.tags[key] === value);
}

/**
 * Distance in metres from a point to the nearest natural=coastline segment.
 * Used to prove the classifier's ocean/coast/beach bands are geographically
 * sane (coast closer to the shore than open ocean, beach landward of it).
 */
export function distanceToCoastlineM(bundle: OsmBundle, lat: number, lon: number): number {
  const projection = createProjection(bundle.meta.center);
  const point = project(projection, lat, lon);
  let best = Infinity;
  for (const way of coastlineWays(bundle)) {
    const geometry = way.geometry;
    for (let i = 0; i < geometry.length - 1; i++) {
      const [lon1, lat1] = geometry[i]!;
      const [lon2, lat2] = geometry[i + 1]!;
      const a = project(projection, lat1, lon1);
      const b = project(projection, lat2, lon2);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lengthSq = dx * dx + dy * dy;
      let t = lengthSq === 0 ? 0 : ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq;
      t = Math.max(0, Math.min(1, t));
      const distance = Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
      if (distance < best) best = distance;
    }
  }
  return best;
}
