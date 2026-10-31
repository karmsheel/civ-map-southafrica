/**
 * Right sidebar — the tile inspector.
 *
 * A selected hex gets the full Civ treatment: a hand-drawn hex preview in the
 * tile's own colours, the Civ title, coordinates and elevation, circular yield
 * badges with a per-source breakdown, the real-world description, the OSM names
 * that actually fall inside the hex, live weather/sea state, nearest DEMO
 * listing commentary, nearby named places, and Maps / Street View deep links.
 *
 * Nothing is fetched here: the panel reads `update(state)` only.
 */

import { distanceM, formatLatLon } from '../core/geo.ts';
import type {
  AppState,
  CityInfo,
  SourceStatus,
  RightSidebarComponent,
  RightSidebarOptions,
  SourceSnapshot,
  TileData,
  TileView,
  WorldModel,
} from '../core/types.ts';
import { linksForTile } from '../data/sources/maps-links.ts';
import { tileInsight } from '../data/sources/index.ts';
import {
  button,
  card,
  decimalCoords,
  distanceLabel,
  el,
  externalLink,
  hexLabel,
  iconButton,
  relativeTime,
  snapshotRowValue,
  statusPill,
  svgEl,
  yieldBadges,
  yieldText,
  type Child,
} from './components.ts';

/* ------------------------------------------------------------------ *
 * Mini hex preview (SVG)
 * ------------------------------------------------------------------ */

function hexPoints(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 90);
    points.push(`${(cx + radius * Math.cos(angle)).toFixed(2)},${(cy + radius * Math.sin(angle)).toFixed(2)}`);
  }
  return points.join(' ');
}

interface PreviewOptions {
  view: TileView;
}

function hexPreview({ view }: PreviewOptions): SVGSVGElement {
  const tile = view.tile;
  const terrain = view.terrain;
  const svg = svgEl('svg', {
    attrs: {
      viewBox: '0 0 120 132',
      class: 'ui-hex-preview',
      role: 'img',
      'aria-label': `Hex preview: ${view.title}, ${terrain.name} terrain`,
    },
  });

  svg.append(
    svgEl('polygon', {
      attrs: {
        points: hexPoints(60, 66, 58),
        fill: terrain.color,
        stroke: terrain.edge,
        'stroke-width': 3,
      },
    }),
    svgEl('polygon', {
      attrs: {
        points: hexPoints(60, 66, 52),
        fill: 'none',
        stroke: 'rgba(255, 255, 255, 0.16)',
        'stroke-width': 1,
      },
    }),
  );

  const deco = svgEl('g', { attrs: { class: 'ui-hex-preview__deco' } });

  if (tile.water) {
    for (let i = 0; i < 3; i++) {
      deco.append(
        svgEl('path', {
          attrs: {
            d: `M 26 ${64 + i * 11} q 9 -7 18 0 t 18 0 t 18 0`,
            fill: 'none',
            stroke: 'rgba(255, 255, 255, 0.42)',
            'stroke-width': 2,
            'stroke-linecap': 'round',
          },
        }),
      );
    }
  } else if (tile.base === 'hills' || tile.base === 'mountain') {
    deco.append(
      svgEl('path', {
        attrs: {
          d: 'M 26 86 L 46 58 L 62 82 L 74 62 L 96 88',
          fill: 'none',
          stroke: 'rgba(30, 26, 16, 0.45)',
          'stroke-width': 2.4,
          'stroke-linejoin': 'round',
        },
      }),
    );
  } else {
    // Ground texture: subtle furrows for worked land, tufts otherwise.
    if (
      tile.improvement === 'farm' ||
      tile.improvement === 'plantation' ||
      tile.improvement === 'golf'
    ) {
      for (let i = 0; i < 4; i++) {
        deco.append(
          svgEl('path', {
            attrs: {
              d: `M 30 ${66 + i * 9} q 30 -5 60 0`,
              fill: 'none',
              stroke: 'rgba(255, 255, 255, 0.24)',
              'stroke-width': 1.6,
            },
          }),
        );
      }
    } else {
      for (let i = 0; i < 5; i++) {
        const x = 32 + i * 14;
        const y = 84 - (i % 3) * 10;
        deco.append(
          svgEl('path', {
            attrs: {
              d: `M ${x} ${y} q 2 -8 1 -11 M ${x + 4} ${y} q -1 -7 2 -10`,
              fill: 'none',
              stroke: 'rgba(28, 48, 22, 0.35)',
              'stroke-width': 1.4,
              'stroke-linecap': 'round',
            },
          }),
        );
      }
    }
  }

  if (tile.feature === 'forest' || tile.feature === 'jungle') {
    for (let i = 0; i < 3; i++) {
      const x = 38 + i * 20;
      const y = 60 + (i % 2) * 10;
      deco.append(
        svgEl('path', {
          attrs: {
            d: `M ${x} ${y + 18} L ${x + 9} ${y} L ${x + 18} ${y + 18} Z`,
            fill: tile.feature === 'jungle' ? 'rgba(18, 52, 28, 0.62)' : 'rgba(26, 64, 34, 0.55)',
            stroke: 'rgba(12, 26, 14, 0.5)',
            'stroke-width': 1,
          },
        }),
      );
    }
  }

  if (tile.river) {
    deco.append(
      svgEl('path', {
        attrs: {
          d: 'M 22 96 q 20 -18 36 -12 t 40 -22',
          fill: 'none',
          stroke: 'rgba(126, 198, 226, 0.85)',
          'stroke-width': 3,
          'stroke-linecap': 'round',
        },
      }),
    );
  }

  if (tile.improvement === 'town' || tile.improvement === 'suburb') {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 2; j++) {
        deco.append(
          svgEl('rect', {
            attrs: {
              x: 44 + i * 11,
              y: 58 + j * 11,
              width: 7,
              height: 7,
              fill: 'rgba(240, 226, 190, 0.55)',
              stroke: 'rgba(40, 34, 22, 0.45)',
              'stroke-width': 0.8,
            },
          }),
        );
      }
    }
  }

  if (tile.improvement === 'fishing') {
    deco.append(
      svgEl('path', {
        attrs: {
          d: 'M 46 72 q 8 -6 16 0 q -8 6 -16 0 M 62 72 l 6 -5 v 10 Z',
          fill: 'rgba(240, 226, 190, 0.7)',
          stroke: 'rgba(20, 30, 20, 0.4)',
          'stroke-width': 0.8,
        },
      }),
    );
  }

  svg.append(deco);
  return svg;
}

/* ------------------------------------------------------------------ *
 * Small building blocks
 * ------------------------------------------------------------------ */

function linkButton(href: string, label: string, ariaLabel?: string): HTMLAnchorElement {
  const anchor = externalLink(href, label, {
    className: 'civ-btn ui-link-btn',
    ariaLabel: ariaLabel ?? label,
  });
  anchor.append(el('span', { className: 'ui-link-btn__arrow', text: '↗', attrs: { 'aria-hidden': 'true' } }));
  return anchor;
}

function statusLabel(snapshot: SourceSnapshot | undefined): SourceStatus {
  if (!snapshot) return 'loading';
  return snapshot.status;
}

function tileForCity(world: WorldModel, city: CityInfo): TileData | null {
  for (const key of city.tileKeys) {
    const tile = world.byKey.get(key);
    if (tile) return tile;
  }
  let best: TileData | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tile of world.tiles) {
    const distance = distanceM(tile, city);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = tile;
    }
  }
  return best;
}

function originLabel(origin: TileData['origin']): string {
  if (origin === 'osm') return 'Directly OSM-derived';
  if (origin === 'derived') return 'Derived from OSM geometry';
  return 'Fallback terrain (no OSM coverage)';
}

/** Interesting OSM tag for a feature ref, for the "OSM names" list. */
function osmTagSummary(tags: Record<string, string>): string {
  const keys = [
    'amenity',
    'shop',
    'tourism',
    'leisure',
    'highway',
    'railway',
    'landuse',
    'natural',
    'building',
    'place',
    'waterway',
    'barrier',
  ];
  for (const key of keys) {
    const value = tags[key];
    if (value) return `${key.replace('_', ' ')}: ${value.replace(/_/g, ' ')}`;
  }
  return 'mapped OSM feature';
}

function detailRow(label: string, value: string, hint?: string): HTMLElement {
  const row = el('div', { className: 'ui-detail__row' });
  row.append(
    el('dt', { className: 'ui-detail__label', text: label }),
    el('dd', { className: 'ui-detail__value', text: value }),
  );
  if (hint) row.append(el('dd', { className: 'ui-detail__hint', text: hint }));
  return row;
}

/* ------------------------------------------------------------------ *
 * Sections
 * ------------------------------------------------------------------ */

function emptyState(): HTMLElement {
  const root = el('section', {
    className: 'civ-panel ui-inspector ui-inspector--empty',
    attrs: { 'aria-label': 'Tile inspector — nothing selected' },
  });
  const icon = svgEl('svg', {
    attrs: {
      viewBox: '0 0 100 112',
      class: 'ui-empty__hex',
      'aria-hidden': 'true',
    },
  });
  icon.append(
    svgEl('polygon', {
      attrs: {
        points: hexPoints(50, 56, 44),
        fill: 'rgba(200, 163, 74, 0.07)',
        stroke: 'var(--civ-gold-dim)',
        'stroke-width': 2,
        'stroke-dasharray': '5 5',
      },
    }),
    svgEl('text', {
      attrs: {
        x: 50,
        y: 63,
        'text-anchor': 'middle',
        'font-size': 24,
        fill: 'var(--civ-gold)',
      },
    }),
  );
  const textGlyph = icon.querySelector('text');
  if (textGlyph) textGlyph.textContent = '⬡';

  root.append(
    icon,
    el('h2', { className: 'civ-subheading ui-empty__title', text: 'Select a hex' }),
    el('p', {
      className: 'ui-empty__text',
      text: 'Click or tap any hex on the map to inspect its Civ terrain, yields and the real places inside it.',
    }),
    el('ul', { className: 'ui-empty__tips' }, [
      el('li', { text: 'Drag to pan · scroll or pinch to zoom' }),
      el('li', { text: 'Hover to read coordinates in the status bar' }),
      el('li', { text: 'Weather and sea state refresh every 10 minutes' }),
    ]),
  );
  return root;
}

function buildInspector(view: TileView): HTMLElement {
  const tile = view.tile;
  const root = el('section', {
    className: 'civ-panel ui-inspector',
    attrs: { 'aria-label': `Selected hex: ${view.title}` },
  });

  /* Head ---------------------------------------------------------------- */
  const head = el('div', { className: 'ui-inspector__head' }, [
    el('h2', { className: 'civ-heading', text: 'Tile Inspector' }),
    el('span', { className: 'ui-inspector__coord', text: hexLabel(tile) }),
  ]);

  /* Hero ---------------------------------------------------------------- */
  const hero = el('div', { className: 'ui-inspector__hero' });
  hero.append(hexPreview({ view }));
  hero.append(
    el('h3', { className: 'ui-hex-title', text: view.title }),
    el('p', {
      className: 'ui-inspector__latlon',
      text: `${formatLatLon(tile.lat, tile.lon)} · ${decimalCoords(tile.lat, tile.lon)}`,
    }),
    el('p', {
      className: 'ui-inspector__elevation',
      text:
        tile.elevationM === undefined || !Number.isFinite(tile.elevationM)
          ? 'Elevation unavailable for this hex'
          : `${Math.round(tile.elevationM)} m above sea level`,
    }),
  );

  /* Yields --------------------------------------------------------------- */
  const yieldsBlock = el('div', { className: 'ui-inspector__yields' });
  yieldsBlock.append(
    el('span', { className: 'ui-stat__label', text: 'Yields per turn' }),
    yieldBadges(view.yields),
  );

  const breakdown = el('ul', { className: 'ui-breakdown' });
  for (const entry of view.breakdown) {
    const row = el('li', { className: 'ui-breakdown__row' });
    row.append(
      el('span', { className: 'ui-breakdown__label', text: entry.label }),
      el('span', {
        className: 'ui-breakdown__value',
        text: yieldText(entry.yields),
        title: `${entry.yields.food} food, ${entry.yields.production} production, ${entry.yields.gold} gold`,
      }),
    );
    breakdown.append(row);
  }
  const totalRow = el('li', { className: 'ui-breakdown__row ui-breakdown__row--total' });
  totalRow.append(
    el('span', { className: 'ui-breakdown__label', text: 'Total' }),
    el('span', { className: 'ui-breakdown__value', text: yieldText(view.yields) }),
  );
  breakdown.append(totalRow);

  const description = el('div', { className: 'ui-inspector__description' });
  description.append(el('p', { text: view.terrain.description }));
  if (view.feature) description.append(el('p', { text: view.feature.description }));
  if (view.improvement.id !== 'none') description.append(el('p', { text: view.improvement.description }));

  root.append(head, hero, el('hr', { className: 'civ-divider' }), yieldsBlock, breakdown, description);
  return root;
}

function buildDetails(view: TileView): HTMLElement {
  const tile = view.tile;
  const { card: section, body } = card('Hex Details', { className: 'ui-card--compact' });
  const list = el('dl', { className: 'ui-detail' });
  list.append(
    detailRow('Civ name', view.title),
    detailRow('Coordinates', formatLatLon(tile.lat, tile.lon), decimalCoords(tile.lat, tile.lon, 5)),
    detailRow(
      'Elevation',
      tile.elevationM === undefined || !Number.isFinite(tile.elevationM)
        ? 'Not available'
        : `${Math.round(tile.elevationM)} m a.s.l.`,
    ),
    detailRow('Classification', originLabel(tile.origin)),
    detailRow('Improvement', view.improvement.name),
    detailRow('Feature', view.feature?.name ?? 'None'),
    detailRow(
      'Resource',
      view.resource ? `${view.resource.name} · ${view.resource.kind}` : 'None',
    ),
    detailRow(
      'Routes',
      view.routes.length > 0 ? view.routes.map((route) => route.name).join(' · ') : 'None mapped',
    ),
    detailRow('River', tile.river ? 'Yes — crosses this hex' : 'No'),
    detailRow(
      'OSM references',
      `${tile.sources.length} contributing feature${tile.sources.length === 1 ? '' : 's'}`,
    ),
  );
  body.append(list);
  return section;
}

function buildPlaces(view: TileView): HTMLElement | null {
  const tile = view.tile;
  const { card: section, body } = card('Named Places');
  const labels = el('div', { className: 'ui-chips' });
  if (tile.labels.length === 0) {
    labels.append(el('span', { className: 'ui-empty-note', text: 'No named OSM places inside this hex.' }));
  }
  for (const label of tile.labels) {
    labels.append(el('span', { className: 'ui-chip', text: label }));
  }
  body.append(labels);

  if (tile.sources.length > 0) {
    body.append(el('p', { className: 'ui-stat__label ui-osm__caption', text: 'Contributing OSM features' }));

    // A river can contribute many ways with the same name; show each distinct
    // feature once rather than a wall of identical rows.
    const seen = new Set<string>();
    const unique: typeof tile.sources = [];
    for (const source of tile.sources) {
      const name = source.tags.name ?? source.tags['name:en'] ?? '';
      const key = `${name}|${osmTagSummary(source.tags)}|${source.type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(source);
    }

    const list = el('ul', { className: 'ui-osm-list' });
    for (const source of unique.slice(0, 6)) {
      const item = el('li', { className: 'ui-osm' });
      const name = source.tags.name ?? source.tags['name:en'];
      const tags = osmTagSummary(source.tags);
      item.append(
        el('span', {
          className: 'ui-osm__name',
          text: name ?? tags,
        }),
        el('span', { className: 'ui-osm__tag', text: name ? tags : '' }),
        externalLink(
          `https://www.openstreetmap.org/${source.type}/${source.id}`,
          'OSM ↗',
          { className: 'ui-osm__link', ariaLabel: `Open OpenStreetMap ${source.type} ${source.id}` },
        ),
      );
      list.append(item);
    }
    body.append(list);
    if (unique.length > 6) {
      body.append(
        el('p', {
          className: 'ui-caveat',
          text: `+ ${unique.length - 6} more distinct OSM features in this hex.`,
        }),
      );
    }
  }
  return section;
}

function buildLive(view: TileView, state: AppState, options: RightSidebarOptions): HTMLElement {
  const { card: section, body } = card('Live Conditions', {
    aside: el('span', { className: 'ui-card__hint', text: 'real feeds' }),
  });

  const feeds: Array<{ id: string; label: string; queries: string[] }> = [
    { id: 'weather', label: 'Weather', queries: ['Conditions', 'Temperature'] },
    { id: 'marine', label: 'Sea state', queries: ['Wave height', 'Sea temperature'] },
  ];
  const live = el('div', { className: 'ui-live' });

  for (const feed of feeds) {
    const snapshot = state.sources[feed.id];
    const status = statusLabel(snapshot);
    const conditions = snapshotRowValue(snapshot, [feed.queries[0] ?? '']);
    const measure = snapshotRowValue(snapshot, [feed.queries[1] ?? '']);
    const value = [conditions, measure].filter(Boolean).join(' · ') || 'Waiting for upstream…';
    const row = el('button', {
      className: 'ui-live__row',
      attrs: {
        type: 'button',
        'aria-label': `Open live data sources. ${feed.label}: ${value}`,
        title: `Open live data sources`,
      },
    });
    row.append(
      el('span', { className: 'ui-live__label', text: feed.label }),
      el('span', { className: 'ui-live__value', text: value }),
      statusPill(status),
    );
    row.addEventListener('click', () => options.onOpenSource(feed.id));
    live.append(row);
  }

  const insight = tileInsight(view, {
    center: state.world.center,
    selected: state.selected?.tile ?? null,
    world: state.world,
    settings: state.settings,
  });
  const notes = el('ul', { className: 'ui-insights' });
  for (const line of insight) notes.append(el('li', { text: line }));
  body.append(live);
  if (view.tile.water) {
    body.append(
      el('p', {
        className: 'ui-caveat',
        text: 'Sea state is modelled for the nearest marine grid point offshore — not a buoy reading.',
      }),
    );
  }
  body.append(notes);

  const fetched = [state.sources.weather?.fetchedAt, state.sources.marine?.fetchedAt]
    .filter((value): value is string => Boolean(value))
    .sort()
    .pop();
  body.append(
    el('p', {
      className: 'ui-caveat',
      text: fetched
        ? `Live feeds last refreshed ${relativeTime(fetched)} · Open-Meteo (CC BY 4.0).`
        : 'Live feeds load with the map and refresh every 10 minutes.',
    }),
  );

  return section;
}

function buildNearby(
  view: TileView,
  state: AppState,
  options: RightSidebarOptions,
): HTMLElement | null {
  const world = state.world;
  const from: TileData = view.tile;

  const nearbyCities = world.cities
    .map((city) => ({ city, distance: distanceM(from, city) }))
    .filter((entry) => entry.distance <= 12_000)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3);

  const seenLabels = new Set<string>();
  const nearbyPlaces = world.tiles
    .filter((tile) => {
      if (tile.key === from.key || tile.labels.length === 0) return false;
      if (distanceM(from, tile) > 1800) return false;
      const label = tile.labels[0] ?? '';
      if (seenLabels.has(label)) return false;
      seenLabels.add(label);
      return true;
    })
    .sort((a, b) => distanceM(from, a) - distanceM(from, b))
    .slice(0, 6);

  if (nearbyCities.length === 0 && nearbyPlaces.length === 0) return null;

  const { card: section, body } = card('Nearby Places');
  if (nearbyCities.length > 0) {
    const list = el('ul', { className: 'ui-nearby' });
    for (const { city, distance } of nearbyCities) {
      const target = tileForCity(world, city);
      const row = el('li', { className: 'ui-nearby__row' });
      const focus = button('View', {
        className: 'civ-btn ui-nearby__btn',
        ariaLabel: `Focus the map on ${city.name}`,
        disabled: !target,
      });
      if (target) focus.addEventListener('click', () => options.onFocusTile(target));
      row.append(
        el('span', { className: 'ui-nearby__name', text: city.name }),
        el('span', { className: 'ui-nearby__dist', text: distanceLabel(distance) }),
        focus,
      );
      list.append(row);
    }
    body.append(el('p', { className: 'ui-stat__label', text: 'Settlements' }), list);
  }

  if (nearbyPlaces.length > 0) {
    const list = el('ul', { className: 'ui-nearby' });
    for (const place of nearbyPlaces) {
      const row = el('li', { className: 'ui-nearby__row' });
      const focus = button('Focus', {
        className: 'civ-btn ui-nearby__btn',
        ariaLabel: `Focus the map on ${place.labels[0] ?? 'this place'}`,
      });
      focus.addEventListener('click', () => options.onFocusTile(place));
      const label = place.labels[0] ?? 'Unnamed place';
      row.append(
        el('span', { className: 'ui-nearby__name', text: label }),
        el('span', { className: 'ui-nearby__dist', text: distanceLabel(distanceM(from, place)) }),
        focus,
      );
      list.append(row);
    }
    body.append(el('p', { className: 'ui-stat__label', text: 'Named tiles' }), list);
  }

  return section;
}

function buildActions(view: TileView, state: AppState, options: RightSidebarOptions): HTMLElement {
  const { card: section, body } = card('Open This Hex', { className: 'ui-card--actions' });
  const links = linksForTile(view.tile.lat, view.tile.lon, state.settings.googleMapsApiKey);

  const maps = linkButton(links.googleMaps, 'Google Maps', 'Open this hex in Google Maps');
  const street = linkButton(
    links.streetView,
    'Street View',
    'Open Street View at this hex',
  );

  const actions = el('div', { className: 'ui-actions' });
  actions.append(maps, street);

  const openData = button('Live data', {
    className: 'civ-btn',
    ariaLabel: 'Open the live data sources panel',
  });
  openData.addEventListener('click', () => options.onOpenSource('maps-links'));
  const settings = button('Units & key', {
    className: 'civ-btn',
    ariaLabel: 'Open settings for units and the optional Google Maps API key',
  });
  settings.addEventListener('click', () => options.onOpenSettings());
  const secondary = el('div', { className: 'ui-actions ui-actions--secondary' });
  secondary.append(openData, settings);

  body.append(
    actions,
    secondary,
    el('p', {
      className: 'ui-caveat',
      text: links.keyless
        ? 'Street View uses a keyless coordinate link and opens the nearest panorama. Add an optional Google Maps API key in Settings for a precise pano.'
        : 'Street View links include the Google Maps API key saved in Settings.',
    }),
  );
  return section;
}

/* ------------------------------------------------------------------ *
 * Factory
 * ------------------------------------------------------------------ */

export function createRightSidebar(options: RightSidebarOptions): RightSidebarComponent {
  const root = el('div', { className: 'ui-right-panel' });
  let lastSelectedKey: string | null | undefined;
  let lastSourcesRef: Record<string, SourceSnapshot> | null = null;
  let lastSettingsRef: AppState['settings'] | null = null;
  let rendered = false;

  function render(state: AppState): void {
    const view = state.selected;
    const children: Child[] = [];

    // A persistent header keeps the close affordance reachable even in the
    // empty state.
    const header = el('div', { className: 'ui-right-panel__head' }, [
      el('span', { className: 'ui-right-panel__eyebrow', text: 'Park Rynie · Inspector' }),
      iconButton('×', 'Close the tile inspector', { className: 'ui-inspector__close' }),
    ]);
    const headerClose = header.querySelector<HTMLButtonElement>('button');
    headerClose?.addEventListener('click', () => options.onClose());

    if (!view) {
      root.replaceChildren(header, emptyState());
      return;
    }

    children.push(
      buildInspector(view),
      buildLive(view, state, options),
      buildDetails(view),
      buildPlaces(view),
      buildNearby(view, state, options),
      buildActions(view, state, options),
    );
    root.replaceChildren(header, ...children.filter((child): child is HTMLElement => child !== null));
  }

  render({
    world: options.world,
    selected: null,
    hovered: null,
    layers: {
      terrain: true,
      grid: true,
      yields: false,
      routes: true,
      labels: true,
      resources: true,
      cityBorders: true,
      minimap: true,
    },
    camera: { zoom: 1, centerX: 0, centerY: 0 },
    sources: {},
    settings: { units: 'metric' },
  });
  rendered = true;

  function update(state: AppState): void {
    const selectedKey = state.selected?.tile.key ?? null;
    const dirty =
      !rendered ||
      selectedKey !== lastSelectedKey ||
      state.sources !== lastSourcesRef ||
      state.settings !== lastSettingsRef;

    lastSelectedKey = selectedKey;
    lastSourcesRef = state.sources;
    lastSettingsRef = state.settings;
    if (!dirty) return;
    rendered = true;
    render(state);
  }

  return { el: root, update };
}
