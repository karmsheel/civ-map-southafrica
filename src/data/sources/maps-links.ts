/**
 * Maps links — Google Maps and Street View deep links for the selected hex.
 *
 * This adapter is a "link" source: it fetches nothing, it just builds the URLs
 * the inspector and sources panel offer. Both URLs work without an API key.
 * When the user has saved a Google Maps API key in Settings we use Google's
 * official pano endpoint for Street View; otherwise we fall back to the
 * long-standing keyless `cbll`/`cbp` coordinate URL, which opens Street View at
 * the nearest panorama. No Google data is fetched by this app either way.
 */

import { formatLatLon } from '../../core/geo.ts';
import type { SourceContext, SourceResult } from '../../core/types.ts';
import type { PanelAdapter, SnapshotRow } from './shared.ts';

export interface MapsLinksData {
  rows: SnapshotRow[];
  /** Single link the sources panel surfaces (Street View, else Maps). */
  href: string;
  googleMapsUrl: string;
  streetViewUrl: string;
  /** True when Street View is using the coordinate deep link, not a pano API key. */
  keyless: boolean;
  lat: number;
  lon: number;
  label: string;
}

export function googleMapsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lon.toFixed(6)}&z=17`;
}

export function streetViewUrl(lat: number, lon: number, apiKey?: string): string {
  const key = apiKey?.trim();
  if (key) {
    return (
      'https://www.google.com/maps/@?api_key=' +
      encodeURIComponent(key) +
      `&map_action=pano&viewpoint=${lat.toFixed(6)},${lon.toFixed(6)}`
    );
  }
  // Legacy keyless coordinate deep link — opens Street View at the nearest pano.
  return `https://www.google.com/maps?layer=c&cbll=${lat.toFixed(6)},${lon.toFixed(6)}&cbp=12,0,0,0,0`;
}

export function buildMapsLinks(
  lat: number,
  lon: number,
  label: string,
  apiKey?: string,
): MapsLinksData {
  const keyless = !apiKey?.trim();
  const google = googleMapsUrl(lat, lon);
  const street = streetViewUrl(lat, lon, apiKey);
  const rows: SnapshotRow[] = [
    {
      label: 'Google Maps',
      value: 'Open this hex ↗',
      hint: lat.toFixed(5) + ', ' + lon.toFixed(5),
    },
    {
      label: 'Street View',
      value: keyless ? 'Open nearest panorama ↗' : 'Open panorama ↗',
      hint: keyless
        ? 'keyless coordinate link — opens at the nearest panorama'
        : 'using the API key saved in Settings',
    },
    { label: 'Target', value: label },
    { label: 'Coordinates', value: `${lat.toFixed(5)}, ${lon.toFixed(5)}` },
    {
      label: 'Also',
      value: 'OpenStreetMap ↗',
      hint: 'https://www.openstreetmap.org/?mlat=' + lat.toFixed(5) + '&mlon=' + lon.toFixed(5),
    },
  ];
  return {
    rows,
    href: street,
    googleMapsUrl: google,
    streetViewUrl: street,
    keyless,
    lat,
    lon,
    label,
  };
}

async function fetchMapsLinks(ctx: SourceContext): Promise<SourceResult<MapsLinksData>> {
  const selected = ctx.selected;
  const lat = selected ? selected.lat : ctx.center.lat;
  const lon = selected ? selected.lon : ctx.center.lon;
  let label: string;
  if (selected) {
    label = `${formatLatLon(selected.lat, selected.lon)} · C${selected.col + 1} · R${selected.row + 1}`;
  } else {
    label = 'Park Rynie town centre (no hex selected)';
  }
  const data = buildMapsLinks(lat, lon, label, ctx.settings.googleMapsApiKey);
  return {
    data,
    attribution:
      'Google Maps deep links — maps.google.com. This app sends only coordinates in a link and fetches no Google data.',
    fetchedAt: new Date().toISOString(),
    note: data.keyless
      ? 'Street View opens via a keyless coordinate deep link. Add an optional Google Maps API key in Settings for a precise panorama.'
      : 'Street View links include the Google Maps API key saved in Settings.',
  };
}

export const mapsLinksAdapter: PanelAdapter<MapsLinksData> = {
  id: 'maps-links',
  name: 'Maps & Street View',
  description:
    'Deep links from the selected hex to Google Maps and Street View. Keyless by default; an optional API key makes Street View precise. This is a link source — no Google data is fetched.',
  kind: 'link',
  attribution:
    'Google Maps deep links — maps.google.com. Coordinate links only; no Google data is fetched by this app.',
  requiresKey: 'Google Maps API key (optional — improves Street View precision)',
  async fetch(ctx: SourceContext): Promise<SourceResult<MapsLinksData>> {
    return fetchMapsLinks(ctx);
  },
  toRows(data: MapsLinksData): SnapshotRow[] {
    return data.rows;
  },
  hrefFor(data: MapsLinksData): string {
    return data.href;
  },
};

/** Convenience for the inspector: both links for a tile, honouring settings. */
export function linksForTile(
  lat: number,
  lon: number,
  apiKey?: string,
): { googleMaps: string; streetView: string; keyless: boolean } {
  return {
    googleMaps: googleMapsUrl(lat, lon),
    streetView: streetViewUrl(lat, lon, apiKey),
    keyless: !apiKey?.trim(),
  };
}
