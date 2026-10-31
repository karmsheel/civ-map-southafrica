/**
 * Listings — a deliberately labelled DEMO property dataset.
 *
 * There is no free, keyless public property API for South Africa, so this
 * adapter reads a small committed dataset of *fictional* Park Rynie /
 * Scottburgh listings and summarises it. The interesting part is the shape:
 * `fetch()` returns a plain array of records, so dropping in a real provider
 * later means replacing one function body and keeping the summary logic.
 *
 * The data is fictional. Every label the UI shows for this source says DEMO.
 */

import { distanceM } from '../../core/geo.ts';
import type { SourceContext, SourceResult } from '../../core/types.ts';
import {
  fetchJson,
  randLabel,
  randPerM2Label,
  type PanelAdapter,
  type SnapshotRow,
} from './shared.ts';

export type ListingType = 'house' | 'apartment' | 'townhouse' | 'vacant-land' | 'farm';

export interface Listing {
  id: string;
  title: string;
  suburb: string;
  type: ListingType;
  beds: number;
  baths: number;
  sizeM2: number;
  priceZar: number;
  lat: number;
  lon: number;
  source: 'DEMO';
  listedDaysAgo?: number;
}

interface ListingsFile {
  meta?: {
    dataset?: string;
    note?: string;
    generatedAt?: string;
    license?: string;
  };
  listings?: unknown[];
}

export interface ListingsData {
  listings: Listing[];
  /** True for every dataset bundled with this prototype. */
  demo: boolean;
  metaNote: string;
  generatedAt: string | null;
}

const LISTING_TYPES = new Set<ListingType>([
  'house',
  'apartment',
  'townhouse',
  'vacant-land',
  'farm',
]);

function isListing(value: unknown): value is Listing {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.title === 'string' &&
    typeof record.suburb === 'string' &&
    typeof record.priceZar === 'number' &&
    Number.isFinite(record.priceZar) &&
    typeof record.sizeM2 === 'number' &&
    Number.isFinite(record.sizeM2) &&
    typeof record.lat === 'number' &&
    typeof record.lon === 'number' &&
    typeof record.type === 'string' &&
    LISTING_TYPES.has(record.type as ListingType)
  );
}

export function listingsEndpoint(): string {
  const base = import.meta.env.BASE_URL || './';
  return `${base}data/sample-listings.json`;
}

/* ------------------------------------------------------------------ *
 * Summary maths
 * ------------------------------------------------------------------ */

export interface ListingsSummary {
  count: number;
  medianPriceZar: number;
  medianRatePerM2: number;
  minPriceZar: number;
  maxPriceZar: number;
  suburbs: string[];
  /** Median R/m² across built properties only (houses/apartments/townhouses). */
  builtCount: number;
}

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  }
  return sorted[mid] ?? Number.NaN;
}

export function summariseListings(listings: Listing[]): ListingsSummary {
  const prices = listings.map((listing) => listing.priceZar).filter(Number.isFinite);
  const built = listings.filter(
    (listing) => listing.type !== 'vacant-land' && listing.type !== 'farm' && listing.sizeM2 > 0,
  );
  const rates = built.map((listing) => listing.priceZar / listing.sizeM2).filter(Number.isFinite);
  const suburbs = Array.from(new Set(listings.map((listing) => listing.suburb))).sort();
  return {
    count: listings.length,
    medianPriceZar: median(prices),
    medianRatePerM2: median(rates),
    minPriceZar: prices.length ? Math.min(...prices) : Number.NaN,
    maxPriceZar: prices.length ? Math.max(...prices) : Number.NaN,
    suburbs,
    builtCount: built.length,
  };
}

/** Nearest fictional listing to a tile, used for honest "nearest DEMO" hints. */
export function findNearestListing(
  lat: number,
  lon: number,
  maxDistanceM = 2500,
): { listing: Listing; distanceM: number } | null {
  let best: { listing: Listing; distanceM: number } | null = null;
  for (const listing of lastListings?.listings ?? []) {
    const distance = distanceM({ lat, lon }, { lat: listing.lat, lon: listing.lon });
    if (distance <= maxDistanceM && (!best || distance < best.distanceM)) {
      best = { listing, distanceM: distance };
    }
  }
  return best;
}

/* ------------------------------------------------------------------ *
 * Rows + adapter
 * ------------------------------------------------------------------ */

export function listingsToRows(data: ListingsData, _ctx: SourceContext): SnapshotRow[] {
  const summary = summariseListings(data.listings);
  const typeCounts = new Map<string, number>();
  for (const listing of data.listings) {
    typeCounts.set(listing.type, (typeCounts.get(listing.type) ?? 0) + 1);
  }
  const typeSummary = Array.from(typeCounts.entries())
    .map(([type, count]) => `${count} ${type.replace('-', ' ')}`)
    .join(' · ');

  return [
    {
      label: 'Listings in sample',
      value: `${summary.count}`,
      hint: 'fictional Park Rynie / Scottburgh properties',
    },
    {
      label: 'Median asking price',
      value: randLabel(summary.medianPriceZar),
      hint: 'all sample listing types',
    },
    {
      label: 'Median R/m²',
      value: randPerM2Label(summary.medianRatePerM2),
      hint: `built properties only (${summary.builtCount})`,
    },
    {
      label: 'Asking range',
      value: `${randLabel(summary.minPriceZar)} – ${randLabel(summary.maxPriceZar)}`,
      hint: 'invented prices for this demo',
    },
    { label: 'Mix', value: typeSummary },
    { label: 'Suburbs', value: summary.suburbs.join(' · ') || '—' },
    {
      label: 'Dataset',
      value: 'DEMO — fictional',
      hint: 'not real property data and not financial advice',
    },
  ];
}

async function fetchListings(): Promise<SourceResult<ListingsData>> {
  const payload = await fetchJson<ListingsFile>(listingsEndpoint(), 8000);
  const raw = Array.isArray(payload.listings) ? payload.listings : [];
  const listings = raw.filter(isListing);
  if (listings.length === 0) {
    throw new Error('Sample listings dataset is empty or malformed');
  }
  const data: ListingsData = {
    listings,
    demo: true,
    metaNote:
      payload.meta?.note ??
      'Fictional demo listings written for this prototype — not real property data.',
    generatedAt: payload.meta?.generatedAt ?? null,
  };
  return {
    data,
    attribution:
      'DEMO property sample: fictional listings bundled with this prototype. No real property data, no paid portal, no financial advice.',
    fetchedAt: new Date().toISOString(),
    note: data.metaNote,
  };
}

let lastListings: ListingsData | null = null;

export const listingsAdapter: PanelAdapter<ListingsData> = {
  id: 'listings',
  name: 'Property — DEMO sample',
  description:
    'A small, clearly fictional set of Park Rynie and Scottburgh listings with a R/m² summary. Stands in for a real property feed: swap the fetch body, keep the rows.',
  kind: 'sample',
  attribution:
    'DEMO dataset — fictional listings written for this prototype. No real property data; not financial advice.',
  async fetch(_ctx: SourceContext): Promise<SourceResult<ListingsData>> {
    const result = await fetchListings();
    lastListings = result.data;
    return result;
  },
  toRows: listingsToRows,
};

export function getLastListings(): ListingsData | null {
  return lastListings;
}
