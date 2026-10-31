/**
 * Types for the committed OpenStreetMap bundle (`public/data/osm-park-rynie.json`).
 *
 * The bundle is produced by `scripts/fetch-osm.mjs` and is the app's only data
 * source at runtime: it is pruned to the tags the classifier needs and its
 * coordinates are rounded, so it stays small enough to review and commit.
 *
 * Geometry convention: every coordinate pair is `[longitude, latitude]` in
 * EPSG:4326 (GeoJSON order), rounded to 6 decimal places (~0.1 m).
 */

import type { GeoBounds, LatLon } from '../core/types.ts';

/** `[longitude, latitude]` pair as stored in the bundle. */
export type LonLat = [number, number];

/** OSM tags, pruned to the keys the app may display or classify on. */
export type OsmTags = Record<string, string>;

export interface OsmBundleMeta {
  /** Short place name, e.g. "Park Rynie". */
  name: string;
  /** Administrative region string for the title bar / status bar. */
  region: string;
  country: string;
  /** Map centre, in degrees. */
  center: LatLon;
  /** The playable map window the hex grid is built over. */
  bounds: GeoBounds;
  /** The wider window the fetch actually asked OSM for (coastline runs past the map). */
  fetchBounds: GeoBounds;
  /** ISO timestamp of when the bundle was generated. */
  generatedAt: string;
  source: string;
  sourceUrl?: string;
  attribution: string;
  license: string;
  /** Raw element counts quoted from the fetcher, for the sources panel. */
  counts: Record<string, number>;
  /** Human-readable caveats about the extract. */
  notes: string[];
}

export interface OsmWay {
  id: number;
  tags: OsmTags;
  /** True when the way's own node list closes back on itself (a polygon). */
  closed: boolean;
  /** Ordered `[lon, lat]` vertices. */
  geometry: LonLat[];
}

export interface OsmNode {
  id: number;
  lat: number;
  lon: number;
  tags: OsmTags;
}

/**
 * A multipolygon relation flattened into explicit rings. `outer` and `inner`
 * are lists of rings; each ring is a closed list of `[lon, lat]` vertices.
 */
export interface OsmArea {
  id: number;
  tags: OsmTags;
  outer: LonLat[][];
  inner: LonLat[][];
}

/** Root shape of `public/data/osm-park-rynie.json`. */
export interface OsmBundle {
  meta: OsmBundleMeta;
  ways: OsmWay[];
  nodes: OsmNode[];
  areas: OsmArea[];
}
