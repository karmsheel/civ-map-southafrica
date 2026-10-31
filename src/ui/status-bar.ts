/**
 * Status bar — the thin Civ strip along the bottom of the shell.
 *
 * Shows the hovered (or selected) hex as "C14 · R22 · Grassland · lat,lon",
 * the camera zoom, live-feed freshness and the required OSM attribution link.
 */

import type { AppState, StatusBarComponent, StatusBarOptions } from '../core/types.ts';
import {
  decimalCoords,
  el,
  externalLink,
  hexLabel,
  relativeTime,
} from './components.ts';

export function createStatusBar(options: StatusBarOptions): StatusBarComponent {
  const coords = el('span', { className: 'ui-statusbar__coords', text: '—' });
  const terrain = el('span', { className: 'ui-statusbar__terrain', text: 'Hover a hex' });
  const latlon = el('span', { className: 'ui-statusbar__latlon' });

  const left = el('div', { className: 'ui-statusbar__left' });
  left.append(
    coords,
    el('span', { className: 'ui-statusbar__sep', text: '·', attrs: { 'aria-hidden': 'true' } }),
    terrain,
    el('span', { className: 'ui-statusbar__sep', text: '·', attrs: { 'aria-hidden': 'true' } }),
    latlon,
  );

  const zoom = el('span', { className: 'ui-statusbar__zoom', text: 'Zoom 100%' });
  const freshness = el('span', { className: 'ui-statusbar__freshness', text: 'Feeds —' });
  const attribution = externalLink(
    'https://www.openstreetmap.org/copyright',
    '© OpenStreetMap contributors',
    { className: 'ui-statusbar__link', title: 'OpenStreetMap attribution (ODbL)' },
  );

  const right = el('div', { className: 'ui-statusbar__right' });
  right.append(zoom, freshness, attribution);

  const root = el('div', {
    className: 'ui-statusbar',
    attrs: { role: 'status', 'aria-live': 'off' },
  });
  root.append(left, right);

  function update(state: AppState): void {
    const view = state.hovered ?? state.selected;
    if (view) {
      coords.textContent = hexLabel(view.tile);
      terrain.textContent = view.title;
      latlon.textContent = decimalCoords(view.tile.lat, view.tile.lon);
    } else {
      coords.textContent = '—';
      terrain.textContent = `Hover a hex · ${options.world.name}`;
      latlon.textContent = decimalCoords(options.world.center.lat, options.world.center.lon);
    }

    const zoomPercent = Math.round(state.camera.zoom * 100);
    zoom.textContent = `Zoom ${Number.isFinite(zoomPercent) ? zoomPercent : 100}%`;

    const stamps = Object.values(state.sources)
      .filter((snapshot) => Boolean(snapshot.fetchedAt) && snapshot.status !== 'loading')
      .map((snapshot) => snapshot.fetchedAt as string)
      .sort();
    const latest = stamps[stamps.length - 1];
    freshness.textContent = latest ? `Feeds ${relativeTime(latest)}` : 'Feeds —';
    freshness.title = latest
      ? `Most recent live-data snapshot: ${new Date(latest).toLocaleString('en-ZA')}`
      : 'Live feeds load with the map';
  }

  return { el: root, update };
}
