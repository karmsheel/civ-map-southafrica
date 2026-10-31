/**
 * Geographic helpers: a small local metric projection centred on Park Rynie.
 *
 * Hex size, camera maths and OSM rasterisation all work in metres, so every
 * lat/lon in the app is projected through here first. At this scale an
 * equirectangular projection is accurate to a fraction of a percent, which is
 * far below the ~150 m hex size.
 */

import type { GeoBounds, LatLon } from './types.ts';

/** Metres per degree of latitude (WGS84 mean). */
export const M_PER_DEG_LAT = 110_574;
/** Metres per degree of longitude at the equator. */
export const M_PER_DEG_LON = 111_320;

export interface Projection {
  center: LatLon;
  /** cos(latitude) scale factor for longitude. */
  lonScale: number;
}

export function createProjection(center: LatLon): Projection {
  return { center, lonScale: Math.cos((center.lat * Math.PI) / 180) };
}

export interface Point {
  x: number;
  y: number;
}

/** Geographic → local metres. +x east, +y south (screen orientation). */
export function project(p: Projection, lat: number, lon: number): Point {
  return {
    x: (lon - p.center.lon) * M_PER_DEG_LON * p.lonScale,
    y: -(lat - p.center.lat) * M_PER_DEG_LAT,
  };
}

/** Local metres → geographic. */
export function unproject(p: Projection, x: number, y: number): LatLon {
  return {
    lat: p.center.lat - y / M_PER_DEG_LAT,
    lon: p.center.lon + x / (M_PER_DEG_LON * p.lonScale),
  };
}

/** Convert a geographic bounding box into local metric bounds. */
export function projectBounds(bounds: GeoBounds): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  center: LatLon;
  widthM: number;
  heightM: number;
} {
  const center: LatLon = {
    lat: (bounds.minLat + bounds.maxLat) / 2,
    lon: (bounds.minLon + bounds.maxLon) / 2,
  };
  const p = createProjection(center);
  const nw = project(p, bounds.maxLat, bounds.minLon);
  const se = project(p, bounds.minLat, bounds.maxLon);
  return {
    minX: nw.x,
    maxX: se.x,
    minY: nw.y,
    maxY: se.y,
    center,
    widthM: se.x - nw.x,
    heightM: se.y - nw.y,
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Great-circle-ish distance in metres between two points (equirectangular). */
export function distanceM(a: LatLon, b: LatLon): number {
  const p = createProjection(a);
  const pa = project(p, a.lat, a.lon);
  const pb = project(p, b.lat, b.lon);
  return Math.hypot(pb.x - pa.x, pb.y - pa.y);
}

export function formatLatLon(lat: number, lon: number, digits = 4): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(digits)}°${ns}, ${Math.abs(lon).toFixed(digits)}°${ew}`;
}
