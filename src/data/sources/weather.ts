/**
 * Weather — real current conditions for Park Rynie from Open-Meteo.
 *
 * Open-Meteo is keyless, CORS-enabled and publishes under CC BY 4.0. The API
 * interpolates a ~4 km model grid, so these are modelled conditions for the
 * uMdoni coast rather than a reading from a local weather station; the panel
 * says so. Raw values are stored in metric and converted at render time so a
 * units change never requires a re-fetch of the numbers themselves.
 */

import type { SourceContext, SourceResult } from '../../core/types.ts';
import {
  compassPoint,
  fetchJson,
  rainLabel,
  tempLabel,
  windLabel,
  type PanelAdapter,
  type SnapshotRow,
  type Units,
} from './shared.ts';

export const WEATHER_ENDPOINT =
  'https://api.open-meteo.com/v1/forecast?latitude=-30.3225&longitude=30.7378' +
  '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,' +
  'weather_code,wind_speed_10m,wind_direction_10m' +
  '&hourly=temperature_2m,precipitation_probability&timezone=Africa%2FJohannesburg&forecast_days=2';

/** WMO 4677 weather codes → short, human labels. */
const WMO_CONDITIONS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Light rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Freezing rain',
  67: 'Heavy freezing rain',
  71: 'Light snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Light showers',
  81: 'Moderate showers',
  82: 'Violent showers',
  85: 'Light snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail',
  99: 'Severe thunderstorm with hail',
};

export function weatherCondition(code: number): string {
  return WMO_CONDITIONS[code] ?? (Number.isFinite(code) ? `WMO code ${code}` : 'Unknown');
}

interface OpenMeteoCurrent {
  time?: string;
  temperature_2m?: number;
  apparent_temperature?: number;
  relative_humidity_2m?: number;
  precipitation?: number;
  weather_code?: number;
  wind_speed_10m?: number;
  wind_direction_10m?: number;
}

interface OpenMeteoForecast {
  timezone?: string;
  current?: OpenMeteoCurrent;
  hourly?: {
    time?: string[];
    temperature_2m?: Array<number | null>;
    precipitation_probability?: Array<number | null>;
  };
}

export interface WeatherHour {
  /** ISO-ish local time from Open-Meteo, e.g. "2026-10-31T09:00". */
  time: string;
  tempC: number;
  precipProbability: number | null;
}

export interface WeatherData {
  observedAt: string;
  timezone: string;
  /** Raw metric values — render through the formatters with the chosen units. */
  tempC: number;
  feelsC: number;
  humidityPct: number;
  precipitationMm: number;
  weatherCode: number;
  condition: string;
  windKmh: number;
  windDirectionDeg: number;
  hours: WeatherHour[];
  modelNote: string;
}

function hourLabel(isoTime: string): string {
  const match = /T(\d{2}:\d{2})/.exec(isoTime);
  return match?.[1] ?? isoTime;
}

export function weatherToRows(data: WeatherData, ctx: SourceContext): SnapshotRow[] {
  const units: Units = ctx.settings.units;
  const rows: SnapshotRow[] = [
    {
      label: 'Conditions',
      value: data.condition,
      hint: `WMO code ${data.weatherCode} · observed ${hourLabel(data.observedAt)} SAST`,
    },
    {
      label: 'Temperature',
      value: tempLabel(data.tempC, units),
      hint: `feels like ${tempLabel(data.feelsC, units)}`,
    },
    {
      label: 'Wind',
      value: `${windLabel(data.windKmh, units)} ${compassPoint(data.windDirectionDeg)}`,
      hint: `blowing from ${Math.round(data.windDirectionDeg)}°`,
    },
    { label: 'Rain (last 15 min)', value: rainLabel(data.precipitationMm, units) },
    { label: 'Humidity', value: `${Math.round(data.humidityPct)} %` },
  ];

  if (data.hours.length > 0) {
    rows.push({
      label: `Next ${Math.min(data.hours.length, 12)} hours`,
      value: '',
      hint: 'temperature · chance of rain, SAST',
    });
    for (const hour of data.hours.slice(0, 12)) {
      const chance =
        hour.precipProbability == null ? '—' : `${Math.round(hour.precipProbability)}%`;
      rows.push({
        label: hourLabel(hour.time),
        value: `${tempLabel(hour.tempC, units)} · ${chance} rain`,
      });
    }
  }

  return rows;
}

/** The current hour plus the following eleven, for an honest 12-hour strip. */
function nextTwelveHours(
  hourly: OpenMeteoForecast['hourly'],
  currentTime: string | undefined,
): WeatherHour[] {
  const times = hourly?.time;
  const temps = hourly?.temperature_2m;
  const probs = hourly?.precipitation_probability;
  if (!Array.isArray(times) || !Array.isArray(temps)) return [];

  let start = 0;
  if (currentTime) {
    const currentHour = currentTime.slice(0, 13);
    const found = times.findIndex((time) => time.slice(0, 13) >= currentHour);
    if (found >= 0) start = found;
  }

  const hours: WeatherHour[] = [];
  for (let i = start; i < times.length && hours.length < 12; i++) {
    const temperature = temps[i];
    if (typeof temperature !== 'number') continue;
    hours.push({
      time: times[i] ?? '',
      tempC: temperature,
      precipProbability: typeof probs?.[i] === 'number' ? (probs[i] as number) : null,
    });
  }
  return hours;
}

async function fetchWeather(): Promise<SourceResult<WeatherData>> {
  const payload = await fetchJson<OpenMeteoForecast>(WEATHER_ENDPOINT);
  const current = payload.current;
  if (!current || typeof current.temperature_2m !== 'number') {
    throw new Error('Open-Meteo returned no current weather block');
  }
  const weatherCode = typeof current.weather_code === 'number' ? current.weather_code : -1;
  const data: WeatherData = {
    observedAt: current.time ?? new Date().toISOString(),
    timezone: payload.timezone ?? 'Africa/Johannesburg',
    tempC: current.temperature_2m,
    feelsC:
      typeof current.apparent_temperature === 'number'
        ? current.apparent_temperature
        : current.temperature_2m,
    humidityPct:
      typeof current.relative_humidity_2m === 'number' ? current.relative_humidity_2m : Number.NaN,
    precipitationMm: typeof current.precipitation === 'number' ? current.precipitation : 0,
    weatherCode,
    condition: weatherCondition(weatherCode),
    windKmh: typeof current.wind_speed_10m === 'number' ? current.wind_speed_10m : Number.NaN,
    windDirectionDeg:
      typeof current.wind_direction_10m === 'number' ? current.wind_direction_10m : Number.NaN,
    hours: nextTwelveHours(payload.hourly, current.time),
    modelNote: 'Modelled conditions from the Open-Meteo grid nearest Park Rynie (~4 km cells).',
  };

  return {
    data,
    attribution: 'Weather: Open-Meteo.com — CC BY 4.0 (https://open-meteo.com/)',
    fetchedAt: new Date().toISOString(),
    note: `${data.modelNote} Not a local weather-station reading. Raw values in °C; converted to your chosen units.`,
  };
}

let lastWeather: WeatherData | null = null;

export const weatherAdapter: PanelAdapter<WeatherData> = {
  id: 'weather',
  name: 'Weather — uMdoni coast',
  description:
    'Current temperature, wind, rain and a 12-hour outlook for Park Rynie, refreshed from Open-Meteo every 10 minutes while the tab is open.',
  kind: 'live',
  attribution: 'Weather: Open-Meteo.com — CC BY 4.0 (https://open-meteo.com/)',
  async fetch(_ctx: SourceContext): Promise<SourceResult<WeatherData>> {
    const result = await fetchWeather();
    lastWeather = result.data;
    return result;
  },
  toRows: weatherToRows,
};

/** Most recent successful payload, for the tile inspector's commentary. */
export function getLastWeather(): WeatherData | null {
  return lastWeather;
}
