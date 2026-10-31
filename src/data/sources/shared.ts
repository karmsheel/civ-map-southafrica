/**
 * Shared plumbing for the live-data adapters.
 *
 * Every adapter in this folder is a pure description of one feed: where it
 * comes from, how to fetch it, how to turn the payload into the label/value
 * rows the sources panel and inspector render. The registry in `index.ts`
 * handles loading, caching, failure and attribution so each adapter stays
 * small — which is the whole point: adding a feed should be a one-file job.
 */

import type { DataSourceAdapter, SourceContext } from '../../core/types.ts';

export interface SnapshotRow {
  label: string;
  value: string;
  hint?: string;
}

/**
 * A `DataSourceAdapter` plus the bit only this app needs: a renderer for the
 * payload. `getAdapters()` widens these back to the core interface so the
 * shell never has to know about panel formatting.
 */
export interface PanelAdapter<T = unknown> extends DataSourceAdapter<T> {
  /** Turn a fetched payload into rows for the sources panel. */
  toRows(data: T, ctx: SourceContext): SnapshotRow[];
  /** Optional single deep link the panel should surface for this snapshot. */
  hrefFor?(data: T, ctx: SourceContext): string | undefined;
}

/** Thrown for non-2xx responses so the registry can show a tidy message. */
export class SourceFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceFetchError';
  }
}

/** Fetch JSON with an AbortController timeout. Never leaves a dangling timer. */
export async function fetchJson<T>(url: string, timeoutMs = 12_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new SourceFetchError(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof SourceFetchError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new SourceFetchError('Upstream timed out');
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SourceFetchError(message);
  } finally {
    clearTimeout(timer);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return typeof error === 'string' && error ? error : 'Unknown upstream error';
}

/* ------------------------------------------------------------------ *
 * Formatting helpers (shared by adapters)
 * ------------------------------------------------------------------ */

export type Units = 'metric' | 'imperial';

/** °C (stored raw) → display string in the requested units. */
export function tempLabel(celsius: number, units: Units): string {
  if (!Number.isFinite(celsius)) return '—';
  if (units === 'imperial') return `${Math.round((celsius * 9) / 5 + 32)} °F`;
  return `${celsius.toFixed(1)} °C`;
}

/** km/h (stored raw) → display string. */
export function windLabel(kmh: number, units: Units): string {
  if (!Number.isFinite(kmh)) return '—';
  if (units === 'imperial') return `${Math.round(kmh * 0.621371)} mph`;
  return `${Math.round(kmh)} km/h`;
}

/** metres (stored raw) → display string. */
export function waveLabel(metres: number, units: Units): string {
  if (!Number.isFinite(metres)) return '—';
  if (units === 'imperial') return `${(metres * 3.28084).toFixed(1)} ft`;
  return `${metres.toFixed(1)} m`;
}

/** millimetres (stored raw) → display string. */
export function rainLabel(mm: number, units: Units): string {
  if (!Number.isFinite(mm)) return '—';
  if (units === 'imperial') return `${(mm / 25.4).toFixed(2)} in`;
  return `${mm.toFixed(1)} mm`;
}

/** 16-point compass label for a bearing in degrees. */
export function compassPoint(degrees: number): string {
  if (!Number.isFinite(degrees)) return '—';
  const points = [
    'N',
    'NNE',
    'NE',
    'ENE',
    'E',
    'ESE',
    'SE',
    'SSE',
    'S',
    'SSW',
    'SW',
    'WSW',
    'W',
    'WNW',
    'NW',
    'NNW',
  ];
  const index = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
  return points[index] ?? '—';
}

/** South African rand, compact-ish (R2.15 m / R895 000). */
export function randLabel(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  if (amount >= 1_000_000) {
    const millions = amount / 1_000_000;
    return `R${millions >= 10 ? millions.toFixed(1) : millions.toFixed(2)} m`;
  }
  return `R${Math.round(amount).toLocaleString('en-ZA')}`;
}

/** R/m², rounded to the nearest rand. */
export function randPerM2Label(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  return `R${Math.round(amount).toLocaleString('en-ZA')}/m²`;
}

/** Drop null/undefined/empty values while keeping strong typing. */
export function compact<T>(values: Array<T | null | undefined>): T[] {
  return values.filter((value): value is T => value != null);
}
