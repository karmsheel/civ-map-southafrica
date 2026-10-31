/**
 * Marine — real sea state off Park Rynie from the Open-Meteo Marine API.
 *
 * Keyless and CORS-enabled. The model grid point sits offshore of the town, so
 * the panel describes the swell approaching the coast rather than a reading
 * from a buoy. If the marine API is unavailable the registry falls back to the
 * last good snapshot; nothing here ever throws past the registry.
 */

import type { SourceContext, SourceResult } from '../../core/types.ts';
import {
  compassPoint,
  fetchJson,
  tempLabel,
  waveLabel,
  type PanelAdapter,
  type SnapshotRow,
  type Units,
} from './shared.ts';

export const MARINE_ENDPOINT =
  'https://marine-api.open-meteo.com/v1/marine?latitude=-30.3225&longitude=30.7378' +
  '&current=wave_height,wave_period,wave_direction,sea_surface_temperature' +
  '&timezone=Africa%2FJohannesburg';

interface OpenMeteoMarine {
  timezone?: string;
  current?: {
    time?: string;
    wave_height?: number;
    wave_period?: number;
    wave_direction?: number;
    sea_surface_temperature?: number;
  };
}

export interface MarineData {
  observedAt: string;
  timezone: string;
  /** Raw metric values; formatted at render time. */
  waveHeightM: number;
  wavePeriodS: number;
  waveDirectionDeg: number;
  seaTempC: number;
  /** Honest qualitative read derived only from significant wave height. */
  surfRead: string;
  modelNote: string;
}

function surfRead(waveHeightM: number): string {
  if (!Number.isFinite(waveHeightM)) return 'No model reading';
  if (waveHeightM < 0.3) return 'Nearly flat';
  if (waveHeightM < 0.7) return 'Small and workable';
  if (waveHeightM < 1.2) return 'Chest-high, workable';
  if (waveHeightM < 2) return 'Solid — wind decides the quality';
  if (waveHeightM < 3) return 'Rough and heavy';
  return 'Very big — stay out of the water';
}

export function marineToRows(data: MarineData, ctx: SourceContext): SnapshotRow[] {
  const units: Units = ctx.settings.units;
  return [
    {
      label: 'Wave height',
      value: waveLabel(data.waveHeightM, units),
      hint: 'significant wave height',
    },
    {
      label: 'Wave period',
      value: `${data.wavePeriodS.toFixed(1)} s`,
      hint: 'time between swell crests',
    },
    {
      label: 'Swell direction',
      value: compassPoint(data.waveDirectionDeg),
      hint: `arriving from ${Math.round(data.waveDirectionDeg)}°`,
    },
    {
      label: 'Sea temperature',
      value: tempLabel(data.seaTempC, units),
      hint: 'modelled sea-surface temperature',
    },
    { label: 'Surf read', value: data.surfRead, hint: 'derived from wave height only' },
    { label: 'Observed', value: new Date(data.observedAt).toLocaleTimeString('en-ZA', {
      timeZone: 'Africa/Johannesburg',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' SAST' },
  ];
}

async function fetchMarine(): Promise<SourceResult<MarineData>> {
  const payload = await fetchJson<OpenMeteoMarine>(MARINE_ENDPOINT);
  const current = payload.current;
  if (!current || typeof current.wave_height !== 'number') {
    throw new Error('Open-Meteo Marine returned no current sea-state block');
  }
  const data: MarineData = {
    observedAt: current.time ?? new Date().toISOString(),
    timezone: payload.timezone ?? 'Africa/Johannesburg',
    waveHeightM: current.wave_height,
    wavePeriodS: typeof current.wave_period === 'number' ? current.wave_period : Number.NaN,
    waveDirectionDeg:
      typeof current.wave_direction === 'number' ? current.wave_direction : Number.NaN,
    seaTempC:
      typeof current.sea_surface_temperature === 'number'
        ? current.sea_surface_temperature
        : Number.NaN,
    surfRead: surfRead(current.wave_height),
    modelNote:
      'Modelled sea state for the Open-Meteo Marine grid point offshore of Park Rynie.',
  };

  return {
    data,
    attribution: 'Sea state: Open-Meteo Marine — CC BY 4.0 (https://open-meteo.com/en/docs/marine-weather-api)',
    fetchedAt: new Date().toISOString(),
    note: `${data.modelNote} Not a buoy or lifeguard reading. Surf read is a rule of thumb, not safety advice.`,
  };
}

let lastMarine: MarineData | null = null;

export const marineAdapter: PanelAdapter<MarineData> = {
  id: 'marine',
  name: 'Sea state — Park Rynie backline',
  description:
    'Wave height, period, direction and sea-surface temperature for the coast, plus a plain-language surf read. Real Open-Meteo Marine data, no key required.',
  kind: 'live',
  attribution: 'Sea state: Open-Meteo Marine — CC BY 4.0 (https://open-meteo.com/)',
  async fetch(_ctx: SourceContext): Promise<SourceResult<MarineData>> {
    const result = await fetchMarine();
    lastMarine = result.data;
    return result;
  },
  toRows: marineToRows,
};

/** Most recent successful payload, for the tile inspector's commentary. */
export function getLastMarine(): MarineData | null {
  return lastMarine;
}
