/**
 * Live data source registry.
 *
 * `getAdapters()` is the single list the shell and the sources panel know
 * about. `refreshAll(ctx)` fetches every adapter independently, converts each
 * payload into a `SourceSnapshot`, falls back to the last good snapshot cached
 * in localStorage when an upstream fails, and never rejects. Adding a feed is
 * one file plus one line in REGISTRY.
 *
 * `tileInsight(tile, ctx)` is the tile-level enrichment hook: honest,
 * terrain-grounded commentary plus the latest weather / sea state / nearest
 * DEMO listing when those payloads are already in memory.
 */

import { formatLatLon } from '../../core/geo.ts';
import { RESOURCES } from '../../core/terrain.ts';
import type {
  DataSourceAdapter,
  SourceContext,
  SourceSnapshot,
  TileView,
} from '../../core/types.ts';
import { listingsAdapter, findNearestListing } from './listings.ts';
import { getLastMarine, marineAdapter } from './marine.ts';
import { mapsLinksAdapter } from './maps-links.ts';
import { tempLabel, waveLabel, windLabel, compassPoint, errorMessage, type PanelAdapter } from './shared.ts';
import { getLastWeather, weatherAdapter } from './weather.ts';

/**
 * The registry. Order is the order the sources panel renders.
 * Every entry implements `PanelAdapter` — a strong `DataSourceAdapter` with a
 * row renderer — but the public API deliberately exposes only the core type.
 */
const REGISTRY: PanelAdapter<unknown>[] = [
  weatherAdapter as PanelAdapter<unknown>,
  marineAdapter as PanelAdapter<unknown>,
  listingsAdapter as PanelAdapter<unknown>,
  mapsLinksAdapter as PanelAdapter<unknown>,
];

/** Copy, so callers cannot mutate the registry. */
export function getAdapters(): DataSourceAdapter[] {
  return REGISTRY.map((adapter) => adapter as DataSourceAdapter);
}

/* ------------------------------------------------------------------ *
 * Snapshot cache (localStorage)
 * ------------------------------------------------------------------ */

const CACHE_PREFIX = 'park-rynie.source.v1:';

interface CachedPayload {
  data: unknown;
  attribution: string;
  fetchedAt: string;
  note?: string;
}

function readCache(id: string): CachedPayload | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + id);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedPayload>;
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) return null;
    if (typeof parsed.fetchedAt !== 'string') return null;
    return {
      data: parsed.data,
      attribution: typeof parsed.attribution === 'string' ? parsed.attribution : '',
      fetchedAt: parsed.fetchedAt,
      note: typeof parsed.note === 'string' ? parsed.note : undefined,
    };
  } catch {
    return null;
  }
}

function writeCache(id: string, payload: CachedPayload): void {
  try {
    localStorage.setItem(CACHE_PREFIX + id, JSON.stringify(payload));
  } catch {
    /* Quota/private mode — caching is best-effort only. */
  }
}

/* ------------------------------------------------------------------ *
 * Refresh
 * ------------------------------------------------------------------ */

function statusFor(adapter: DataSourceAdapter): SourceSnapshot['status'] {
  if (adapter.kind === 'sample') return 'sample';
  if (adapter.kind === 'link') return 'live';
  return 'live';
}

async function refreshOne(
  adapter: PanelAdapter<unknown>,
  ctx: SourceContext,
): Promise<SourceSnapshot> {
  const base = { id: adapter.id, attribution: adapter.attribution };

  if (adapter.kind === 'link') {
    try {
      const result = await adapter.fetch(ctx);
      return {
        ...base,
        status: 'live',
        attribution: result.attribution || adapter.attribution,
        fetchedAt: result.fetchedAt,
        note: result.note,
        rows: adapter.toRows(result.data, ctx),
        href: adapter.hrefFor?.(result.data, ctx),
      };
    } catch (error) {
      return {
        ...base,
        status: 'error',
        error: errorMessage(error),
        note: 'Deep links could not be built for this selection.',
      };
    }
  }

  try {
    const result = await adapter.fetch(ctx);
    const rows = adapter.toRows(result.data, ctx);
    writeCache(adapter.id, {
      data: result.data,
      attribution: result.attribution,
      fetchedAt: result.fetchedAt,
      note: result.note,
    });
    return {
      ...base,
      status: statusFor(adapter),
      attribution: result.attribution || adapter.attribution,
      fetchedAt: result.fetchedAt,
      note: result.note,
      rows,
      href: adapter.hrefFor?.(result.data, ctx),
    };
  } catch (error) {
    const message = errorMessage(error);
    const cached = readCache(adapter.id);
    if (cached) {
      let rows: SourceSnapshot['rows'];
      try {
        rows = adapter.toRows(cached.data, ctx);
      } catch {
        rows = undefined;
      }
      return {
        ...base,
        status: adapter.kind === 'sample' ? 'sample' : 'cached',
        attribution: cached.attribution || base.attribution,
        fetchedAt: cached.fetchedAt,
        note:
          adapter.kind === 'sample'
            ? 'Showing the last loaded DEMO sample. Live refresh failed; the demo dataset is bundled and fictional.'
            : 'Live refresh failed, so this card shows the last good snapshot from this browser cache.',
        error: message,
        rows,
      };
    }
    return {
      ...base,
      status: 'error',
      error: message,
      note:
        adapter.kind === 'sample'
          ? 'The bundled DEMO dataset could not be read.'
          : 'Upstream unreachable on first load — this card will retry on the next refresh.',
    };
  }
}

/**
 * Fetch every registered adapter. Never rejects: a failed source becomes an
 * `error` snapshot (or a `cached`/`sample` snapshot when a last-good payload
 * exists in localStorage). The shell paints `loading` snapshots around this
 * call, so the panel never flashes empty cards.
 */
export async function refreshAll(ctx: SourceContext): Promise<Record<string, SourceSnapshot>> {
  const entries = await Promise.all(
    REGISTRY.map(async (adapter): Promise<[string, SourceSnapshot]> => {
      const snapshot = await refreshOne(adapter, ctx);
      return [adapter.id, snapshot];
    }),
  );
  const snapshots: Record<string, SourceSnapshot> = {};
  for (const [id, snapshot] of entries) snapshots[id] = snapshot;
  return snapshots;
}

/* ------------------------------------------------------------------ *
 * Tile-level enrichment
 * ------------------------------------------------------------------ */

function yieldWords(tile: TileView): string {
  const parts: string[] = [];
  if (tile.yields.food) parts.push(`${tile.yields.food} food`);
  if (tile.yields.production) parts.push(`${tile.yields.production} production`);
  if (tile.yields.gold) parts.push(`${tile.yields.gold} gold`);
  return parts.length ? parts.join(', ') : 'no yields';
}

/**
 * Honest, terrain-grounded commentary for the inspector.
 *
 * Everything here comes from the tile itself or from payloads that are already
 * in memory (weather, marine, the DEMO listing sample). Nothing is invented: if
 * a feed is not loaded yet the line is simply omitted.
 */
export function tileInsight(tile: TileView, ctx: SourceContext): string[] {
  const data = tile.tile;
  const lines: string[] = [];
  const units = ctx.settings.units;

  lines.push(
    `${tile.title} · ${formatLatLon(data.lat, data.lon)} — Civ yield: ${yieldWords(tile)}.`,
  );
  lines.push(tile.terrain.description);

  if (tile.feature) lines.push(`Natural feature — ${tile.feature.description}`);
  if (tile.improvement.id !== 'none') lines.push(`Worked as — ${tile.improvement.description}`);

  const weather = getLastWeather();
  if (weather) {
    lines.push(
      `Right now over uMdoni: ${weather.condition.toLowerCase()}, ${tempLabel(weather.tempC, units)}, wind ${windLabel(weather.windKmh, units)} ${compassPoint(weather.windDirectionDeg)} (Open-Meteo, modelled).`,
    );
  }

  const marine = getLastMarine();
  if (marine && (data.water || data.base === 'coast' || data.feature === 'beach')) {
    lines.push(
      `Sea state off Park Rynie: ${waveLabel(marine.waveHeightM, units)} waves, ${marine.wavePeriodS.toFixed(1)} s period, water ${tempLabel(marine.seaTempC, units)} (Open-Meteo Marine, modelled).`,
    );
  }

  if (data.river) lines.push('A river or stream crosses this hex — Civ treats river tiles as extra gold.');
  if (data.resource) {
    const resource = RESOURCES[data.resource];
    lines.push(`Resource here: ${resource.name} (${resource.kind}).`);
  }
  if (data.labels.length > 0) {
    lines.push(`Named OSM features in this hex: ${data.labels.slice(0, 4).join(', ')}.`);
  }

  const nearest = findNearestListing(data.lat, data.lon, 2500);
  if (nearest) {
    const distance =
      nearest.distanceM < 1000
        ? `${Math.round(nearest.distanceM)} m`
        : `${(nearest.distanceM / 1000).toFixed(1)} km`;
    lines.push(
      `Nearest DEMO listing: “${nearest.listing.title}” (${nearest.listing.suburb}), ${distance} away — fictional sample data, not a real listing.`,
    );
  }

  return lines.slice(0, 6);
}
