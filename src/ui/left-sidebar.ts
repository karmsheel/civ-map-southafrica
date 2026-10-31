/**
 * Left sidebar — layers, legend, settlements and Civ-style town statistics.
 *
 * Everything is derived from the WorldModel the shell hands in; nothing here
 * fetches or mutates global state. Layer checkboxes call `onLayersChange` with a
 * complete new LayerState, exactly as the contract says.
 */

import { hexNeighbors } from '../core/hex.ts';
import { BASE_TERRAIN, FEATURES, IMPROVEMENTS, TERRAIN_LEGEND, resolveYields } from '../core/terrain.ts';
import type {
  AppState,
  CityInfo,
  LayerId,
  LayerState,
  LeftSidebarComponent,
  LeftSidebarOptions,
  TileData,
  WorldModel,
  Yields,
} from '../core/types.ts';
import {
  LAYER_DEFINITIONS,
  button,
  card,
  el,
  fold,
  withLayer,
  yieldBadges,
} from './components.ts';

interface TownStats {
  tileCount: number;
  workedTiles: number;
  totals: Yields;
  population: number;
  coastlineM: number;
  terrainMix: Array<{ name: string; color: string; count: number; pct: number }>;
}

/** Derived once per WorldModel — pure, cheap enough to memoise. */
function computeTownStats(world: WorldModel): TownStats {
  const workedKeys = new Set<string>();
  for (const city of world.cities) {
    for (const key of city.tileKeys) workedKeys.add(key);
  }
  const workedTiles: TileData[] =
    workedKeys.size > 0
      ? Array.from(workedKeys)
          .map((key) => world.byKey.get(key))
          .filter((tile): tile is TileData => tile !== undefined)
      : world.tiles;

  const totals: Yields = { food: 0, production: 0, gold: 0 };
  const terrainCounts = new Map<string, number>();
  for (const tile of world.tiles) {
    terrainCounts.set(tile.base, (terrainCounts.get(tile.base) ?? 0) + 1);
  }
  for (const tile of workedTiles) {
    const { yields } = resolveYields(tile);
    totals.food += yields.food;
    totals.production += yields.production;
    totals.gold += yields.gold;
  }

  // Each land/water adjacency counts once: iterate land tiles only.
  let coastlineEdges = 0;
  for (const tile of world.tiles) {
    if (tile.water) continue;
    for (const neighbour of hexNeighbors({ col: tile.col, row: tile.row })) {
      const other = world.byKey.get(`${neighbour.col},${neighbour.row}`);
      if (other?.water) coastlineEdges += 1;
    }
  }

  const terrainMix = TERRAIN_LEGEND.map((entry) => {
    const count = terrainCounts.get(entry.id) ?? 0;
    return {
      name: entry.label,
      color: entry.color,
      count,
      pct: world.tiles.length ? (count / world.tiles.length) * 100 : 0,
    };
  }).filter((entry) => entry.count > 0);

  return {
    tileCount: world.tiles.length,
    workedTiles: workedTiles.length,
    totals,
    population: world.cities.reduce((sum, city) => sum + city.population, 0),
    coastlineM: coastlineEdges * world.hexRadiusM,
    terrainMix,
  };
}

function formatCount(value: number): string {
  return new Intl.NumberFormat('en-ZA').format(Math.round(value));
}

function settlementRow(
  city: CityInfo,
  onSelectCity: ((city: CityInfo) => void) | undefined,
): HTMLElement {
  const row = el('li', { className: 'ui-settlement', attrs: { 'data-city': city.name } });
  const focus = button('Focus', {
    className: 'civ-btn ui-settlement__focus',
    ariaLabel: `Focus the map on ${city.name}`,
    disabled: !onSelectCity,
  });
  focus.addEventListener('click', () => onSelectCity?.(city));

  const head = el('div', { className: 'ui-settlement__head' }, [
    el('span', { className: 'ui-settlement__name', text: city.name }),
    el('span', {
      className: `ui-chip ui-chip--${city.kind}`,
      text: city.kind === 'town' ? 'Town' : 'Suburb',
    }),
    focus,
  ]);
  row.append(
    head,
    el('p', { className: 'ui-settlement__meta' }, [
      el('span', { text: `Pop. ${formatCount(city.population)}` }),
      el('span', { text: 'Civ-style estimate', className: 'ui-settlement__caveat' }),
    ]),
    el('p', { className: 'ui-settlement__tagline', text: city.tagline }),
  );
  return row;
}

export function createLeftSidebar(options: LeftSidebarOptions): LeftSidebarComponent {
  const world = options.world;
  let layers: LayerState = { ...options.layers };
  const root = el('div', { className: 'ui-left-panel' });

  /* ------------------------------------------------------------------ *
   * Layers
   * ------------------------------------------------------------------ */
  const layersCard = card('Map Layers', {
    aside: el('span', { className: 'ui-card__hint', text: 'toggle overlays' }),
  });
  const layerList = el('ul', { className: 'ui-layer-list' });
  const layerInputs = new Map<LayerId, HTMLInputElement>();

  for (const definition of LAYER_DEFINITIONS) {
    const inputId = `layer-${definition.id}`;
    const input = el('input', {
      className: 'ui-layer__input',
      attrs: { type: 'checkbox', id: inputId, checked: layers[definition.id] },
    });
    layerInputs.set(definition.id, input);
    input.addEventListener('change', () => {
      layers = withLayer(layers, definition.id, input.checked);
      options.onLayersChange(layers);
    });

    const label = el('label', {
      className: 'ui-layer',
      attrs: { for: inputId },
    });
    label.append(
      input,
      el('span', { className: 'ui-layer__box', attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'ui-layer__glyph', text: definition.glyph, attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'ui-layer__text' }, [
        el('span', { className: 'ui-layer__label', text: definition.label }),
        el('span', { className: 'ui-layer__hint', text: definition.hint }),
      ]),
    );
    layerList.append(el('li', {}, label));
  }
  layersCard.body.append(layerList);

  /* ------------------------------------------------------------------ *
   * Legend
   * ------------------------------------------------------------------ */
  const legendCard = card('Legend');
  const terrainLegend = el('ul', { className: 'ui-legend' });
  for (const entry of TERRAIN_LEGEND) {
    const yields = BASE_TERRAIN[entry.id].yields;
    const row = el('li', { className: 'ui-legend__row' });
    const swatch = el('span', {
      className: 'ui-legend__swatch',
      attrs: { 'aria-hidden': 'true' },
    });
    swatch.style.background = entry.color;
    swatch.style.borderColor = entry.edge;
    row.append(
      swatch,
      el('span', { className: 'ui-legend__label', text: entry.label }),
      el('span', {
        className: 'ui-legend__yields',
        text: `${yields.food}🌾 ${yields.production}⚙ ${yields.gold}💰`,
        title: `${entry.label} base yields`,
      }),
    );
    terrainLegend.append(row);
  }
  legendCard.body.append(terrainLegend);

  const featureKey = fold('Features', { open: false, className: 'ui-legend__fold' });
  const featureChips = el('div', { className: 'ui-chips' });
  for (const feature of Object.values(FEATURES)) {
    featureChips.append(
      el('span', { className: 'ui-chip', text: feature.name, title: feature.description }),
    );
  }
  featureKey.body.append(featureChips);

  const improvementKey = fold('Improvements & routes', { open: false, className: 'ui-legend__fold' });
  const improvementChips = el('div', { className: 'ui-chips' });
  for (const improvement of Object.values(IMPROVEMENTS)) {
    if (improvement.id === 'none') continue;
    improvementChips.append(
      el('span', {
        className: 'ui-chip',
        text: improvement.name,
        title: improvement.description,
      }),
    );
  }
  for (const route of ['Road', 'N2 Motorway', 'Railway']) {
    improvementChips.append(el('span', { className: 'ui-chip ui-chip--route', text: route }));
  }
  improvementKey.body.append(improvementChips);
  legendCard.body.append(featureKey.root, improvementKey.root);

  /* ------------------------------------------------------------------ *
   * Settlements
   * ------------------------------------------------------------------ */
  const settlementsCard = card('Settlements');
  const settlementsList = el('ul', { className: 'ui-settlements' });
  const cities = [...world.cities].sort((a, b) => b.population - a.population);
  for (const city of cities) {
    settlementsList.append(settlementRow(city, options.onSelectCity));
  }
  if (cities.length === 0) {
    settlementsList.append(
      el('li', { className: 'ui-empty-note', text: 'No settlements were classified in this extract.' }),
    );
  }
  settlementsCard.body.append(
    settlementsList,
    el('p', {
      className: 'ui-caveat',
      text: 'Population is a Civ-style estimate derived from mapped built-up area — not a census figure.',
    }),
  );

  /* ------------------------------------------------------------------ *
   * Town stats
   * ------------------------------------------------------------------ */
  const stats = computeTownStats(world);
  const statsCard = card('Town Statistics', {
    aside: el('span', { className: 'ui-card__hint', text: 'Civ estimates' }),
  });

  const statsGrid = el('div', { className: 'ui-stats' });
  const stat = (label: string, value: string, hint?: string): HTMLElement => {
    const node = el('div', { className: 'ui-stat' });
    node.append(
      el('span', { className: 'ui-stat__label', text: label }),
      el('span', { className: 'ui-stat__value', text: value }),
    );
    if (hint) node.append(el('span', { className: 'ui-stat__hint', text: hint }));
    return node;
  };
  statsGrid.append(
    stat('Hexes charted', formatCount(stats.tileCount)),
    stat('Worked tiles', formatCount(stats.workedTiles), 'settlement areas'),
    stat('Population', formatCount(stats.population), 'Civ-style estimate'),
    stat(
      'Coastline',
      stats.coastlineM >= 1000 ? `${(stats.coastlineM / 1000).toFixed(1)} km` : `${Math.round(stats.coastlineM)} m`,
      'sum of land–water hex edges',
    ),
  );

  const totals = el('div', { className: 'ui-town-yields' });
  totals.append(
    el('span', { className: 'ui-town-yields__label', text: 'Worked-area yields' }),
    yieldBadges(stats.totals),
    el('span', { className: 'ui-town-yields__hint', text: 'food · production · gold per turn' }),
  );

  const mixBar = el('div', { className: 'ui-mixbar', attrs: { 'aria-hidden': 'true' } });
  for (const entry of stats.terrainMix) {
    const segment = el('span', { className: 'ui-mixbar__segment' });
    segment.style.width = `${entry.pct}%`;
    segment.style.background = entry.color;
    segment.title = `${entry.name}: ${formatCount(entry.count)} hexes (${entry.pct.toFixed(1)}%)`;
    mixBar.append(segment);
  }
  const mixTrack = el('div', { className: 'ui-mixbar-wrap' }, [
    el('span', { className: 'ui-stat__label', text: 'Terrain mix' }),
    mixBar,
  ]);

  statsCard.body.append(
    statsGrid,
    el('hr', { className: 'civ-divider' }),
    totals,
    mixTrack,
    el('p', {
      className: 'ui-caveat',
      text: 'Civ-style estimates computed from the OSM-derived hex grid — flavour, not official statistics.',
    }),
  );

  root.append(layersCard.card, legendCard.card, settlementsCard.card, statsCard.card);

  /* ------------------------------------------------------------------ *
   * update()
   * ------------------------------------------------------------------ */
  function update(state: AppState): void {
    layers = state.layers;
    for (const [id, input] of layerInputs) {
      const next = state.layers[id];
      if (input.checked !== next) input.checked = next;
    }

    // Highlight the settlement whose worked area contains the selected tile.
    const selectedKey = state.selected?.tile.key;
    for (const row of settlementsList.querySelectorAll<HTMLElement>('.ui-settlement')) {
      const city = state.world.cities.find((candidate) => candidate.name === row.dataset.city);
      const active = Boolean(
        city && selectedKey && city.tileKeys.includes(selectedKey),
      );
      row.classList.toggle('is-active', active);
    }
  }


  return { el: root, update };
}
