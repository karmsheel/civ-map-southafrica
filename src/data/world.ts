/**
 * World assembly: OSM bundle → `WorldModel`.
 *
 * `loadWorld()` is the single entry point the app shell calls. It fetches the
 * committed bundle from `public/data/osm-park-rynie.json`, hands it to the pure
 * classifier and wraps the result in the shared `WorldModel` contract, filling
 * the `byKey` map the renderer and minimap rely on.
 *
 * If the bundle cannot be fetched or parsed (offline first load, a 404 on a
 * misconfigured deploy, a corrupted file) the function never rejects: it falls
 * back to a small built-in synthetic coastal world marked `origin: 'fallback'`
 * and explains the substitution in `meta.notes`, so the map still boots.
 */

import type {
  GeoBounds,
  LatLon,
  TileData,
  WorldMeta,
  WorldModel,
} from '../core/types.ts';
import type { OsmBundle } from './geo-types.ts';
import { classifyWorld, DEFAULT_HEX_RADIUS_M } from './classify.ts';
import { createLayout, hexCenter, hexSpiral } from '../core/hex.ts';
import { createProjection, unproject } from '../core/geo.ts';

/** Hex circumradius (centre → vertex) in metres. Configurable via `buildWorld`. */
export const HEX_RADIUS_M = DEFAULT_HEX_RADIUS_M;

/** Path of the committed bundle, relative to the Vite `BASE_URL`. */
export const BUNDLE_PATH = 'data/osm-park-rynie.json';

export interface WorldOptions {
  /** Hex circumradius in metres (default 130). */
  hexRadiusM?: number;
}

/* ------------------------------------------------------------------ *
 * Bundle loading
 * ------------------------------------------------------------------ */

/** Resolve the bundle URL against the current Vite base ('./' in this project). */
export function bundleUrl(): string {
  const meta = import.meta as ImportMeta & { env?: { BASE_URL?: string } };
  const base = meta.env?.BASE_URL ?? '/';
  return `${base.endsWith('/') ? base : `${base}/`}${BUNDLE_PATH}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate just enough of the bundle that the classifier cannot explode on it. */
function assertBundle(value: unknown): asserts value is OsmBundle {
  if (!isRecord(value)) throw new Error('OSM bundle is not an object');
  const meta = value.meta;
  if (!isRecord(meta)) throw new Error('OSM bundle is missing meta');
  const bounds = meta.bounds;
  if (!isRecord(bounds)) throw new Error('OSM bundle is missing meta.bounds');
  for (const key of ['minLat', 'minLon', 'maxLat', 'maxLon'] as const) {
    if (typeof bounds[key] !== 'number' || !Number.isFinite(bounds[key] as number)) {
      throw new Error(`OSM bundle has an invalid meta.bounds.${key}`);
    }
  }
  const center = meta.center;
  if (!isRecord(center) || typeof center.lat !== 'number' || typeof center.lon !== 'number') {
    throw new Error('OSM bundle has an invalid meta.center');
  }
  for (const key of ['ways', 'nodes', 'areas'] as const) {
    if (!Array.isArray(value[key])) throw new Error(`OSM bundle is missing ${key}`);
  }
}

/** Fetch and validate the committed OSM bundle. */
export async function loadOsmBundle(fetchImpl: typeof fetch = fetch): Promise<OsmBundle> {
  const url = bundleUrl();
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`OSM bundle request failed: HTTP ${response.status} for ${url}`);
  }
  const json: unknown = await response.json();
  assertBundle(json);
  return json;
}

/* ------------------------------------------------------------------ *
 * World assembly
 * ------------------------------------------------------------------ */

/** Build a `WorldModel` from a validated OSM bundle. Pure; used by tests too. */
export function buildWorld(bundle: OsmBundle, options: WorldOptions = {}): WorldModel {
  const hexRadiusM = options.hexRadiusM ?? HEX_RADIUS_M;
  const classification = classifyWorld(bundle, { hexRadiusM });

  const byKey = new Map<string, TileData>();
  for (const tile of classification.tiles) byKey.set(tile.key, tile);

  const notes = [
    ...bundle.meta.notes,
    ...classification.notes,
    'OSM data © OpenStreetMap contributors, ODbL 1.0. See https://www.openstreetmap.org/copyright.',
    'City populations are Civilization-style estimates derived from mapped built-up tiles — they are not census figures.',
  ];

  const meta: WorldMeta = {
    generatedAt: bundle.meta.generatedAt,
    counts: classification.counts,
    notes,
  };

  let region = bundle.meta.region;
  let country = bundle.meta.country;
  if (typeof region !== 'string' || region.length === 0) region = 'KwaZulu-Natal, South Africa';
  if (typeof country !== 'string' || country.length === 0) country = 'South Africa';

  return {
    name: bundle.meta.name || 'Park Rynie',
    region,
    country,
    center: { ...bundle.meta.center },
    bounds: { ...bundle.meta.bounds },
    hexRadiusM: classification.hexRadiusM,
    cols: classification.cols,
    rows: classification.rows,
    tiles: classification.tiles,
    byKey,
    cities: classification.cities,
    meta,
  };
}

/**
 * Load the real Park Rynie world.
 *
 * Falls back to a small synthetic coastal world if the bundle cannot be
 * fetched/parsed, so a misconfigured deploy still renders a playable map.
 */
export async function loadWorld(): Promise<WorldModel> {
  try {
    const bundle = await loadOsmBundle();
    return buildWorld(bundle);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn('[park-rynie] OSM bundle unavailable, using synthetic fallback world:', reason);
    return buildFallbackWorld(reason);
  }
}

/* ------------------------------------------------------------------ *
 * Fallback world (bundle unavailable)
 * ------------------------------------------------------------------ */

const FALLBACK_CENTER: LatLon = { lat: -30.3225, lon: 30.7378 };
const FALLBACK_BOUNDS: GeoBounds = {
  minLat: -30.375,
  minLon: 30.695,
  maxLat: -30.275,
  maxLon: 30.795,
};

/**
 * A deliberately tiny, hand-built coastal world with the same shape as the real
 * map (ocean east, beach, cane belt inland, N2 + rail running N–S) used only
 * when the committed OSM bundle cannot be loaded.
 */
export function buildFallbackWorld(reason = 'unknown error'): WorldModel {
  const hexRadiusM = HEX_RADIUS_M;
  const layout = createLayout(hexRadiusM);
  const cols = 26;
  const rows = 18;
  const x0 = -((cols - 0.5) * layout.width) / 2;
  const y0 = -((rows - 1) * layout.rowStep) / 2;
  const projection = createProjection(FALLBACK_CENTER);

  const tiles: TileData[] = [];
  const byKey = new Map<string, TileData>();

  for (let row = 0; row < rows; row++) {
    // Bays and headlands: the waterline wobbles around column 17-19.
    const shoreCol = 17 + Math.round(1.4 * Math.sin(row * 0.62) + 0.7 * Math.sin(row * 0.21));
    for (let col = 0; col < cols; col++) {
      const center = hexCenter(layout, col, row);
      const x = center.x + x0;
      const y = center.y + y0;
      const latLon = unproject(projection, x, y);

      let base: TileData['base'] = 'grassland';
      let feature: TileData['feature'];
      let improvement: TileData['improvement'] = 'none';
      let resource: TileData['resource'];
      let water = false;
      let origin: TileData['origin'] = 'fallback';
      const routes: TileData['routes'] = [];
      const labels: string[] = [];

      if (col > shoreCol) {
        base = 'ocean';
        water = true;
        resource = 'fish';
      } else if (col === shoreCol) {
        base = 'coast';
        water = true;
        resource = col % 3 === 0 ? 'shellfish' : 'fish';
      } else if (col === shoreCol - 1) {
        feature = 'beach';
        base = 'grassland';
      } else if (col === shoreCol - 2) {
        base = 'grassland';
        if (row % 5 === 0) feature = 'jungle';
      } else if (col <= 4) {
        base = 'hills';
        if (row % 3 === 0) resource = 'stone';
      } else if (col <= 6) {
        base = 'plains';
        improvement = 'farm';
        if (row % 4 === 0) resource = 'cattle';
      } else if (col <= 11) {
        base = 'grassland';
        improvement = 'plantation';
        if (row % 2 === 0) resource = 'sugar';
      } else {
        base = 'grassland';
      }

      // The N2 inland, the railway nearer the coast, and a beach road.
      if (col === 7 && row > 1 && row < rows - 2) routes.push('motorway');
      if (col === 10 && row > 1 && row < rows - 2) routes.push('rail');
      if (col === shoreCol - 2 && row > 2) routes.push('road');
      if (col >= 12 && row > 5 && row < 12) {
        improvement = row > 7 && row < 11 ? 'town' : 'suburb';
        routes.push('road');
      }

      // Mzimayi-style estuary in the south-west of the town.
      if (row >= 13 && row <= 14 && col >= 15 && col <= 17 && !water) {
        base = 'lake';
        water = true;
        feature = undefined;
        improvement = 'none';
        resource = 'fish';
        labels.push('Mzimayi Estuary');
      }
      if (row === 12 && col >= 14 && col <= 15) feature = 'marsh';

      // Road/rail labels.
      if (routes.includes('motorway')) labels.push('N2');
      if (routes.includes('rail')) labels.push('Natal South Coast Line');

      const key = `${col},${row}`;
      const tile: TileData = {
        key,
        col,
        row,
        x,
        y,
        lat: latLon.lat,
        lon: latLon.lon,
        base,
        ...(feature ? { feature } : {}),
        improvement,
        routes,
        ...(resource ? { resource } : {}),
        water,
        sources: [],
        labels,
        origin,
      };
      tiles.push(tile);
      byKey.set(key, tile);
    }
  }

  const cities = buildFallbackCities(cols, rows, byKey);
  const counts: Record<string, number> = {
    tiles: tiles.length,
    land: 0,
    water: 0,
    cities: cities.length,
  };
  for (const tile of tiles) {
    counts[tile.base] = (counts[tile.base] ?? 0) + 1;
    if (tile.feature) counts[tile.feature] = (counts[tile.feature] ?? 0) + 1;
    if (tile.improvement !== 'none') {
      counts[tile.improvement] = (counts[tile.improvement] ?? 0) + 1;
    }
    for (const route of tile.routes) counts[route] = (counts[route] ?? 0) + 1;
    if (tile.water) counts.water++;
    else counts.land++;
  }

  return {
    name: 'Park Rynie',
    region: 'uMdoni Local Municipality, Ugu District, KwaZulu-Natal',
    country: 'South Africa',
    center: FALLBACK_CENTER,
    bounds: FALLBACK_BOUNDS,
    hexRadiusM,
    cols,
    rows,
    tiles,
    byKey,
    cities,
    meta: {
      generatedAt: new Date().toISOString(),
      counts,
      notes: [
        `The OpenStreetMap bundle could not be loaded (${reason}), so this is a synthetic coastal placeholder world, not real geography.`,
        'Placeholder world: ocean east, beach and coastal thicket, cane belt and N2 inland, with a small estuary. Serve public/data/osm-park-rynie.json to see the real map.',
        'Everything on this map has origin "fallback".',
      ],
    },
  };
}

function buildFallbackCities(
  cols: number,
  rows: number,
  byKey: Map<string, TileData>,
): WorldModel['cities'] {
  const layout = createLayout(HEX_RADIUS_M);
  const projection = createProjection(FALLBACK_CENTER);
  const centre = (col: number, row: number): LatLon => {
    const c = hexCenter(layout, col, row);
    const x = c.x - ((cols - 0.5) * layout.width) / 2;
    const y = c.y - ((rows - 1) * layout.rowStep) / 2;
    return unproject(projection, x, y);
  };

  const definitions: Array<{
    name: string;
    col: number;
    row: number;
    kind: 'town' | 'suburb';
    tagline: string;
  }> = [
    { name: 'Park Rynie', col: 13, row: 9, kind: 'town', tagline: 'Beach town at the Mzimayi mouth' },
    { name: 'Scottburgh', col: 14, row: 4, kind: 'town', tagline: 'South-coast hub beside the golf links' },
  ];

  return definitions.map((definition) => {
    const latLon = centre(definition.col, definition.row);
    const tileKeys: string[] = [];
    let builtUp = 0;
    for (const ringHex of hexSpiral({ col: definition.col, row: definition.row }, 3)) {
      if (ringHex.col < 0 || ringHex.row < 0 || ringHex.col >= cols || ringHex.row >= rows) continue;
      const key = `${ringHex.col},${ringHex.row}`;
      tileKeys.push(key);
      const tile = byKey.get(key);
      if (tile && (tile.improvement === 'town' || tile.improvement === 'suburb')) builtUp++;
    }
    return {
      name: definition.name,
      lat: latLon.lat,
      lon: latLon.lon,
      population: Math.max(180, Math.round(260 + builtUp * 260)),
      tileKeys,
      kind: definition.kind,
      tagline: definition.tagline,
    };
  });
}
