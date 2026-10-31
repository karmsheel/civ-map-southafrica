/**
 * Live data-source adapters — unit tests.
 *
 * Network is always mocked: `fetch` is stubbed per test, so these tests are
 * deterministic and offline-safe. They pin the registry contract (attribution,
 * ids, kinds), payload parsing, error handling, the demo-listings maths and the
 * tile-insight commentary.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAdapters,
  refreshAll,
  tileInsight,
} from '../src/data/sources/index.ts';
import { listingsAdapter, summariseListings, type Listing } from '../src/data/sources/listings.ts';
import { marineAdapter } from '../src/data/sources/marine.ts';
import {
  buildMapsLinks,
  googleMapsUrl,
  linksForTile,
  mapsLinksAdapter,
  streetViewUrl,
} from '../src/data/sources/maps-links.ts';
import {
  SourceFetchError,
  compassPoint,
  fetchJson,
  randLabel,
  randPerM2Label,
  tempLabel,
  waveLabel,
  windLabel,
} from '../src/data/sources/shared.ts';
import { weatherAdapter, weatherCondition } from '../src/data/sources/weather.ts';
import { makeContext, makeTile, makeView, jsonResponse } from './helpers.ts';

const SAMPLE_LISTINGS = JSON.parse(
  readFileSync(new URL('../public/data/sample-listings.json', import.meta.url), 'utf8'),
) as { meta: Record<string, unknown>; listings: Listing[] };

function stubFetch(handler: (url: string) => unknown) {
  const mock = vi.fn(async (input: unknown) => handler(String(input)));
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('registry contract', () => {
  it('exposes four uniquely-identified adapters with required metadata', () => {
    const adapters = getAdapters();
    expect(adapters.length).toBeGreaterThanOrEqual(4);
    const ids = adapters.map((adapter) => adapter.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const adapter of adapters) {
      expect(adapter.name.length).toBeGreaterThan(0);
      expect(adapter.description.length).toBeGreaterThan(20);
      expect(adapter.attribution.length).toBeGreaterThan(0);
      expect(['live', 'sample', 'link']).toContain(adapter.kind);
      expect(typeof adapter.fetch).toBe('function');
    }
    expect(ids).toEqual(expect.arrayContaining(['weather', 'marine', 'listings', 'maps-links']));
  });

  it('credits Open-Meteo (CC BY 4.0) on the weather and marine adapters', () => {
    const adapters = getAdapters();
    const weather = adapters.find((a) => a.id === 'weather');
    const marine = adapters.find((a) => a.id === 'marine');
    for (const adapter of [weather, marine]) {
      expect(adapter).toBeDefined();
      expect(adapter!.attribution).toMatch(/Open-Meteo/i);
      expect(adapter!.attribution).toMatch(/CC BY 4\.0/i);
    }
  });

  it('labels the property source as a fictional DEMO dataset', () => {
    const listings = getAdapters().find((a) => a.id === 'listings');
    expect(listings).toBeDefined();
    expect(listings!.kind).toBe('sample');
    expect(`${listings!.name} ${listings!.attribution}`).toMatch(/demo|fictional/i);
  });

  it('marks the Google Maps adapter as a key-optional link source', () => {
    const maps = getAdapters().find((a) => a.id === 'maps-links');
    expect(maps).toBeDefined();
    expect(maps!.kind).toBe('link');
    expect(maps!.requiresKey).toBeTruthy();
    expect(maps!.attribution).toMatch(/Google Maps/i);
  });
});

describe('fetchJson', () => {
  it('returns parsed JSON on a 200 response', async () => {
    stubFetch(() => jsonResponse({ hello: 'world' }));
    await expect(fetchJson<{ hello: string }>('https://example.test/x')).resolves.toEqual({
      hello: 'world',
    });
  });

  it('rejects with SourceFetchError carrying the HTTP status', async () => {
    stubFetch(() => jsonResponse({}, { status: 503, statusText: 'Service Unavailable' }));
    await expect(fetchJson('https://example.test/x')).rejects.toBeInstanceOf(SourceFetchError);
    await expect(fetchJson('https://example.test/x')).rejects.toThrow(/503/);
  });

  it('wraps network failures in SourceFetchError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(fetchJson('https://example.test/x')).rejects.toBeInstanceOf(SourceFetchError);
    await expect(fetchJson('https://example.test/x')).rejects.toThrow(/Failed to fetch/);
  });
});

describe('weather adapter', () => {
  const payload = {
    timezone: 'Africa/Johannesburg',
    current: {
      time: '2026-10-31T09:00',
      temperature_2m: 23.4,
      apparent_temperature: 24.1,
      relative_humidity_2m: 71,
      precipitation: 0.2,
      weather_code: 2,
      wind_speed_10m: 18,
      wind_direction_10m: 135,
    },
    hourly: {
      time: Array.from({ length: 24 }, (_, i) => `2026-10-31T${String(i).padStart(2, '0')}:00`),
      temperature_2m: Array.from({ length: 24 }, (_, i) => 20 + i / 10),
      precipitation_probability: Array.from({ length: 24 }, (_, i) => i),
    },
  };

  it('parses the Open-Meteo current block into WeatherData', async () => {
    stubFetch(() => jsonResponse(payload));
    const result = await weatherAdapter.fetch(makeContext());
    expect(result.data.tempC).toBe(23.4);
    expect(result.data.feelsC).toBe(24.1);
    expect(result.data.humidityPct).toBe(71);
    expect(result.data.condition).toBe('Partly cloudy');
    expect(result.data.weatherCode).toBe(2);
    expect(result.data.windKmh).toBe(18);
    expect(result.data.windDirectionDeg).toBe(135);
    expect(result.data.hours.length).toBeGreaterThan(0);
    expect(result.data.hours.length).toBeLessThanOrEqual(12);
    expect(result.attribution).toMatch(/Open-Meteo/);
    expect(result.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('rejects a payload with no current block', async () => {
    stubFetch(() => jsonResponse({ timezone: 'Africa/Johannesburg' }));
    await expect(weatherAdapter.fetch(makeContext())).rejects.toThrow(/no current weather/i);
  });

  it('maps WMO codes to human labels and keeps unknown codes honest', () => {
    expect(weatherCondition(0)).toBe('Clear sky');
    expect(weatherCondition(95)).toBe('Thunderstorm');
    expect(weatherCondition(42)).toBe('WMO code 42');
  });

  it('formats rows in the requested units', async () => {
    stubFetch(() => jsonResponse(payload));
    const metric = await weatherAdapter.fetch(makeContext());
    const metricRows = weatherAdapter.toRows(metric.data, makeContext());
    const imperialRows = weatherAdapter.toRows(
      metric.data,
      makeContext({ settings: { units: 'imperial' } }),
    );
    const value = (rows: typeof metricRows, label: string) =>
      rows.find((row) => row.label.toLowerCase().includes(label))?.value ?? '';
    expect(value(metricRows, 'conditions')).toBe('Partly cloudy');
    expect(value(metricRows, 'temperature')).toMatch(/°C/);
    expect(value(imperialRows, 'temperature')).toMatch(/°F/);
  });
});

describe('marine adapter', () => {
  const payload = {
    timezone: 'Africa/Johannesburg',
    current: {
      time: '2026-10-31T09:00',
      wave_height: 1.4,
      wave_period: 11.2,
      wave_direction: 200,
      sea_surface_temperature: 22.5,
    },
  };

  it('parses the sea-state block and derives an honest surf read', async () => {
    stubFetch(() => jsonResponse(payload));
    const result = await marineAdapter.fetch(makeContext());
    expect(result.data.waveHeightM).toBe(1.4);
    expect(result.data.wavePeriodS).toBe(11.2);
    expect(result.data.seaTempC).toBe(22.5);
    expect(result.data.surfRead).toBe('Solid — wind decides the quality');
    expect(result.attribution).toMatch(/Open-Meteo Marine/);
  });

  it('rejects a payload with no sea-state block', async () => {
    stubFetch(() => jsonResponse({ current: {} }));
    await expect(marineAdapter.fetch(makeContext())).rejects.toThrow(/no current sea-state/i);
  });
});

describe('listings adapter (DEMO)', () => {
  it('bundled sample is explicitly fictional and geographically plausible', () => {
    expect(String(SAMPLE_LISTINGS.meta.dataset)).toMatch(/demo/i);
    expect(String(SAMPLE_LISTINGS.meta.license)).toMatch(/fictional/i);
    expect(SAMPLE_LISTINGS.listings.length).toBeGreaterThan(5);
    for (const listing of SAMPLE_LISTINGS.listings) {
      expect(listing.source).toBe('DEMO');
      expect(listing.priceZar).toBeGreaterThan(0);
      expect(listing.sizeM2).toBeGreaterThan(0);
      // Every demo listing sits inside the playable Park Rynie map window.
      expect(listing.lat).toBeGreaterThan(-30.375);
      expect(listing.lat).toBeLessThan(-30.275);
      expect(listing.lon).toBeGreaterThan(30.695);
      expect(listing.lon).toBeLessThan(30.795);
    }
  });

  it('summarises prices and R/m² with median maths, excluding unbuilt land', () => {
    const summary = summariseListings(SAMPLE_LISTINGS.listings);
    const prices = SAMPLE_LISTINGS.listings.map((l) => l.priceZar).sort((a, b) => a - b);
    const expectedMedian =
      prices.length % 2 === 0
        ? ((prices[prices.length / 2 - 1] ?? 0) + (prices[prices.length / 2] ?? 0)) / 2
        : (prices[Math.floor(prices.length / 2)] ?? 0);
    expect(summary.count).toBe(SAMPLE_LISTINGS.listings.length);
    expect(summary.medianPriceZar).toBeCloseTo(expectedMedian, 6);
    expect(summary.minPriceZar).toBe(Math.min(...prices));
    expect(summary.maxPriceZar).toBe(Math.max(...prices));
    const built = SAMPLE_LISTINGS.listings.filter(
      (l) => l.type !== 'vacant-land' && l.type !== 'farm' && l.sizeM2 > 0,
    );
    expect(summary.builtCount).toBe(built.length);
    expect(summary.medianRatePerM2).toBeGreaterThan(0);
    expect(summary.suburbs).toContain('Park Rynie');
    expect(summary.suburbs).toEqual([...summary.suburbs].sort());
  });

  it('handles an empty dataset without NaN totals leaking', () => {
    const summary = summariseListings([]);
    expect(summary.count).toBe(0);
    expect(Number.isNaN(summary.medianPriceZar)).toBe(true);
    expect(summary.suburbs).toEqual([]);
  });

  it('fetches the committed sample and renders a DEMO-labelled row', async () => {
    stubFetch(() => jsonResponse(SAMPLE_LISTINGS));
    const result = await listingsAdapter.fetch(makeContext());
    expect(result.data.demo).toBe(true);
    expect(result.data.listings.length).toBe(SAMPLE_LISTINGS.listings.length);
    expect(result.attribution).toMatch(/demo|fictional/i);
    const rows = listingsAdapter.toRows(result.data, makeContext());
    expect(rows.some((row) => /demo/i.test(`${row.label} ${row.value}`))).toBe(true);
    expect(rows.some((row) => /median asking price/i.test(row.label))).toBe(true);
  });

  it('rejects a malformed or empty listing file', async () => {
    stubFetch(() => jsonResponse({ listings: [{ id: 'broken' }] }));
    await expect(listingsAdapter.fetch(makeContext())).rejects.toThrow(/empty or malformed/i);
  });
});

describe('maps-links adapter', () => {
  it('builds stable Google Maps and keyless Street View URLs', () => {
    expect(googleMapsUrl(-30.3225, 30.7378)).toBe(
      'https://www.google.com/maps?q=-30.322500,30.737800&z=17',
    );
    const keyless = streetViewUrl(-30.3225, 30.7378);
    expect(keyless).toContain('layer=c');
    expect(keyless).toContain('cbll=-30.322500,30.737800');
    const keyed = streetViewUrl(-30.3225, 30.7378, 'abc 123');
    expect(keyed).toContain('api_key=abc%20123');
    expect(keyed).toContain('map_action=pano');
  });

  it('flags keyless mode correctly in buildMapsLinks / linksForTile', () => {
    expect(buildMapsLinks(-30.3, 30.7, 'test').keyless).toBe(true);
    expect(buildMapsLinks(-30.3, 30.7, 'test', '  ').keyless).toBe(true);
    expect(buildMapsLinks(-30.3, 30.7, 'test', 'KEY').keyless).toBe(false);
    expect(linksForTile(-30.3, 30.7).keyless).toBe(true);
    expect(linksForTile(-30.3, 30.7, 'KEY').keyless).toBe(false);
  });

  it('targets the selected tile when one exists, else the town centre', async () => {
    const tile = makeTile({ col: 3, row: 4, lat: -30.31, lon: 30.75 });
    const withSelection = await mapsLinksAdapter.fetch(makeContext({ selected: tile }));
    expect(withSelection.data.lat).toBe(-30.31);
    expect(withSelection.data.lon).toBe(30.75);
    expect(withSelection.data.href).toContain('cbll=-30.310000,30.750000');
    expect(withSelection.data.label).toContain('C4');
    expect(withSelection.data.label).toContain('R5');

    const withoutSelection = await mapsLinksAdapter.fetch(makeContext());
    expect(withoutSelection.data.label).toMatch(/town centre/i);
    expect(withoutSelection.data.lat).toBeCloseTo(-30.3225, 6);
  });
});

describe('refreshAll', () => {
  function routeFetch(overrides: Record<string, () => unknown>) {
    return stubFetch((url) => {
      if (url.includes('marine-api')) return overrides.marine ? overrides.marine() : jsonResponse({});
      if (url.includes('api.open-meteo.com')) {
        return overrides.weather ? overrides.weather() : jsonResponse({});
      }
      if (url.includes('sample-listings')) return overrides.listings ? overrides.listings() : jsonResponse({});
      throw new Error(`unexpected fetch: ${url}`);
    });
  }

  const goodWeather = () =>
    jsonResponse({
      current: {
        time: '2026-10-31T09:00',
        temperature_2m: 22,
        weather_code: 1,
        wind_speed_10m: 10,
        wind_direction_10m: 90,
      },
    });
  const goodMarine = () =>
    jsonResponse({
      current: {
        time: '2026-10-31T09:00',
        wave_height: 1.1,
        wave_period: 10,
        wave_direction: 180,
        sea_surface_temperature: 21,
      },
    });

  it('returns a snapshot for every adapter and never rejects', async () => {
    routeFetch({ weather: goodWeather, marine: goodMarine, listings: () => jsonResponse(SAMPLE_LISTINGS) });
    const snapshots = await refreshAll(makeContext());
    expect(Object.keys(snapshots).sort()).toEqual(
      getAdapters()
        .map((adapter) => adapter.id)
        .sort(),
    );
    for (const snapshot of Object.values(snapshots)) {
      expect(snapshot.attribution.length).toBeGreaterThan(0);
      expect(['live', 'sample', 'cached', 'error']).toContain(snapshot.status);
    }
    expect(snapshots.weather!.status).toBe('live');
    expect(snapshots.marine!.status).toBe('live');
    expect(snapshots.listings!.status).toBe('sample');
    expect(snapshots['maps-links']!.status).toBe('live');
    expect(snapshots.weather!.rows?.length).toBeGreaterThan(0);
  });

  it('turns upstream failures into error snapshots instead of throwing', async () => {
    routeFetch({
      weather: () => Promise.reject(new TypeError('offline')),
      marine: () => Promise.reject(new TypeError('offline')),
      listings: () => jsonResponse(SAMPLE_LISTINGS),
    });
    const snapshots = await refreshAll(makeContext());
    expect(snapshots.weather!.status).toBe('error');
    expect(snapshots.weather!.error).toMatch(/offline/i);
    expect(snapshots.marine!.status).toBe('error');
    // The demo dataset still loads even when the network is down.
    expect(snapshots.listings!.status).toBe('sample');
    // The link source needs no network at all.
    expect(snapshots['maps-links']!.status).toBe('live');
  });
});

describe('tileInsight', () => {
  it('describes a land tile honestly and omits unavailable sea state', () => {
    const view = makeView(makeTile({ base: 'grassland', feature: 'forest', improvement: 'farm' }));
    const lines = tileInsight(view, makeContext());
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toContain('Grassland');
    expect(lines.join(' ')).toMatch(/30\.3225°S, 30\.7378°E/);
    expect(lines.join(' ')).not.toMatch(/Sea state off Park Rynie/);
  });

  it('adds live sea state for water tiles once marine data is loaded', async () => {
    stubFetch(() =>
      jsonResponse({
        current: {
          time: '2026-10-31T09:00',
          wave_height: 1.4,
          wave_period: 11,
          wave_direction: 200,
          sea_surface_temperature: 22,
        },
      }),
    );
    await marineAdapter.fetch(makeContext());
    const lines = tileInsight(
      makeView(makeTile({ base: 'coast', water: true, feature: 'beach' })),
      makeContext(),
    );
    const text = lines.join(' ');
    expect(text).toMatch(/Sea state off Park Rynie/);
    expect(text).toMatch(/Open-Meteo Marine/);
  });

  it('quotes the nearest DEMO listing only after the sample has loaded', async () => {
    stubFetch(() => jsonResponse(SAMPLE_LISTINGS));
    await listingsAdapter.fetch(makeContext());
    const first = SAMPLE_LISTINGS.listings[0]!;
    const lines = tileInsight(
      makeView(makeTile({ base: 'grassland', lat: first.lat, lon: first.lon })),
      makeContext(),
    );
    expect(lines.join(' ')).toMatch(/Nearest DEMO listing/);
    expect(lines.join(' ')).toMatch(/fictional sample data/);
  });
});

describe('shared formatting helpers', () => {
  it('converts units without changing the stored metric values', () => {
    expect(tempLabel(20, 'metric')).toBe('20.0 °C');
    expect(tempLabel(20, 'imperial')).toBe('68 °F');
    expect(windLabel(10, 'metric')).toBe('10 km/h');
    expect(windLabel(10, 'imperial')).toBe('6 mph');
    expect(waveLabel(1.5, 'metric')).toBe('1.5 m');
    expect(waveLabel(1.5, 'imperial')).toBe('4.9 ft');
    expect(tempLabel(Number.NaN, 'metric')).toBe('—');
  });

  it('renders compass bearings in 16 points and wraps negatives', () => {
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(90)).toBe('E');
    expect(compassPoint(180)).toBe('S');
    expect(compassPoint(270)).toBe('W');
    expect(compassPoint(-90)).toBe('W');
    expect(compassPoint(360)).toBe('N');
    expect(compassPoint(Number.NaN)).toBe('—');
  });

  it('formats rand compactly for millions and thousands', () => {
    expect(randLabel(895_000)).toMatch(/^R895[\s,.]?000$/);
    expect(randLabel(2_150_000)).toBe('R2.15 m');
    expect(randLabel(15_000_000)).toBe('R15.0 m');
    expect(randPerM2Label(13_030.3)).toMatch(/^R13[\s,.]?030\/m²$/);
    expect(randLabel(Number.NaN)).toBe('—');
  });
});
