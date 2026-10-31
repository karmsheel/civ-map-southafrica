/**
 * Sources panel — the extension point, made visible.
 *
 * One card per registered `DataSourceAdapter`, rendered entirely from
 * `SourceSnapshot`s in the store: status pill (live / DEMO / cached / error),
 * fetch time, label/value rows, caveats, attribution and refresh. Adding a feed
 * to `src/data/sources/index.ts` is all it takes for it to appear here.
 */

import type {
  AppState,
  DataSourceAdapter,
  SourceSnapshot,
  SourcesPanelComponent,
  SourcesPanelOptions,
} from '../core/types.ts';
import {
  attributionNode,
  button,
  el,
  externalLink,
  formatSastTime,
  iconButton,
  relativeTime,
  statusPill,
  trapFocus,
} from './components.ts';

const KIND_LABELS: Record<DataSourceAdapter['kind'], string> = {
  live: 'Live API',
  sample: 'DEMO dataset',
  link: 'Deep link',
};

function kindChip(adapter: DataSourceAdapter): HTMLElement {
  return el('span', {
    className: `ui-chip ui-chip--kind-${adapter.kind}`,
    text: KIND_LABELS[adapter.kind],
  });
}

function sourceCard(
  adapter: DataSourceAdapter,
  snapshot: SourceSnapshot | undefined,
  actions: { onRefresh(): void; onOpenSettings(): void; close(): void },
): HTMLElement {
  const card = el('article', {
    className: 'civ-panel ui-source',
    attrs: { 'data-source': adapter.id, 'aria-label': `${adapter.name} source` },
  });

  const status = snapshot?.status ?? 'loading';
  const head = el('div', { className: 'ui-source__head' });
  head.append(
    el('h3', { className: 'ui-source__name', text: adapter.name }),
    statusPill(status),
    kindChip(adapter),
  );

  if (adapter.requiresKey) {
    const keyRow = el('div', { className: 'ui-source__key' });
    keyRow.append(
      el('span', { className: 'ui-source__key-text', text: adapter.requiresKey }),
    );
    const keyButton = button('Add key', {
      className: 'civ-btn ui-source__key-btn',
      ariaLabel: `Open settings to add the ${adapter.name} key`,
    });
    keyButton.addEventListener('click', () => {
      actions.close();
      actions.onOpenSettings();
    });
    keyRow.append(keyButton);
    head.append(keyRow);
  }

  const meta = el('p', { className: 'ui-source__meta' });
  if (snapshot?.fetchedAt) {
    meta.textContent =
      `Fetched ${formatSastTime(snapshot.fetchedAt)} SAST · ${relativeTime(snapshot.fetchedAt)}` +
      (status === 'cached' ? ' · from browser cache' : '');
  } else if (status === 'loading') {
    meta.textContent = 'Contacting upstream…';
  } else if (status === 'error') {
    meta.textContent = 'No successful fetch yet';
  } else {
    meta.textContent = 'Awaiting first fetch';
  }

  const body = el('div', { className: 'ui-source__body' });
  body.append(el('p', { className: 'ui-source__description', text: adapter.description }));

  if (snapshot?.error) {
    body.append(
      el('p', {
        className: 'ui-source__error',
        text: `Last error: ${snapshot.error}`,
      }),
    );
  }

  if (snapshot?.rows && snapshot.rows.length > 0) {
    const list = el('dl', { className: 'ui-source__rows' });
    for (const row of snapshot.rows) {
      if (row.value === '' && row.hint) {
        list.append(
          el('div', { className: 'ui-source__rows-caption' }, [
            el('span', { text: row.label }),
            el('span', { className: 'ui-source__rows-caption-hint', text: row.hint }),
          ]),
        );
        continue;
      }
      const item = el('div', { className: 'ui-source__row' });
      item.append(
        el('dt', { className: 'ui-source__label', text: row.label }),
        el('dd', { className: 'ui-source__value', text: row.value }),
      );
      if (row.hint) item.append(el('dd', { className: 'ui-source__hint', text: row.hint }));
      list.append(item);
    }
    body.append(list);
  } else if (status === 'loading') {
    body.append(
      el('div', { className: 'ui-source__loading', attrs: { 'aria-busy': 'true' } }, [
        el('span', { className: 'ui-source__loading-line' }),
        el('span', { className: 'ui-source__loading-line ui-source__loading-line--short' }),
      ]),
    );
  } else if (status === 'error') {
    body.append(
      el('p', {
        className: 'ui-source__empty',
        text: 'No rows available. The upstream feed is unavailable; the map carries on without it.',
      }),
    );
  }

  if (snapshot?.note) {
    body.append(el('p', { className: 'ui-source__note', text: snapshot.note }));
  }

  const foot = el('div', { className: 'ui-source__foot' });
  foot.append(el('p', { className: 'ui-source__attribution' }, [attributionNode(adapter.attribution)]));
  if (snapshot?.href) {
    foot.append(
      externalLink(snapshot.href, 'Open link ↗', {
        className: 'ui-source__link',
        ariaLabel: `Open the ${adapter.name} link`,
      }),
    );
  }
  if (adapter.kind !== 'link') {
    const retry = button('Refresh', {
      className: 'civ-btn ui-source__retry',
      ariaLabel: `Refresh ${adapter.name}`,
    });
    retry.addEventListener('click', () => actions.onRefresh());
    foot.append(retry);
  }

  card.append(head, meta, body, foot);
  return card;
}

const INTERFACE_SNIPPET = `interface DataSourceAdapter<T> {
  id: string;
  name: string;
  kind: 'live' | 'sample' | 'link';
  attribution: string;
  requiresKey?: string;
  fetch(ctx: SourceContext): Promise<SourceResult<T>>;
}`;

export function createSourcesPanel(options: SourcesPanelOptions): SourcesPanelComponent {
  const root = el('div', { className: 'ui-modal-layer', attrs: { hidden: true } });
  const scrim = el('button', {
    className: 'ui-modal__scrim',
    attrs: { type: 'button', 'aria-label': 'Close the live data sources panel' },
  });

  const dialog = el('section', {
    className: 'civ-panel ui-modal ui-modal--sources',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'sources-modal-title',
    },
  });

  const closeButton = iconButton('×', 'Close live data sources', {
    className: 'ui-modal__close',
  });
  const head = el('header', { className: 'ui-modal__head' });
  head.append(
    el('div', { className: 'ui-modal__titles' }, [
      el('h2', {
        className: 'civ-heading ui-modal__title',
        id: 'sources-modal-title',
        text: 'Live Data Sources',
      }),
      el('p', {
        className: 'ui-modal__subtitle',
        text: 'Every feed is a DataSourceAdapter — one interface, one file to add another.',
      }),
    ]),
    closeButton,
  );

  const refreshButton = button('Refresh all', {
    className: 'civ-btn ui-modal__refresh',
    ariaLabel: 'Refresh every live data source',
  });
  const updatedLabel = el('span', { className: 'ui-modal__updated', text: 'Waiting for first fetch…' });
  const toolbar = el('div', { className: 'ui-modal__toolbar' });
  toolbar.append(refreshButton, updatedLabel);

  const body = el('div', { className: 'ui-modal__body civ-scroll' });

  dialog.append(head, toolbar, body);
  root.append(scrim, dialog);

  let open = false;
  let lastState: AppState | null = null;
  let lastSourcesRef: Record<string, SourceSnapshot> | null = null;
  let previousFocus: HTMLElement | null = null;
  let releaseTrap: (() => void) | null = null;

  refreshButton.addEventListener('click', () => options.onRefresh());
  closeButton.addEventListener('click', () => close());
  scrim.addEventListener('click', () => close());

  function render(state: AppState): void {
    const sources = Object.keys(state.sources).length > 0 ? state.sources : options.snapshots;
    body.replaceChildren();

    const adapters = options.adapters;
    for (const adapter of adapters) {
      body.append(
        sourceCard(adapter, sources[adapter.id], {
          onRefresh: options.onRefresh,
          onOpenSettings: options.onOpenSettings,
          close: () => close(),
        }),
      );
    }

    const extension = el('section', {
      className: 'civ-panel ui-source ui-source--extension',
      attrs: { 'aria-label': 'How to add a new live data source' },
    });
    extension.append(
      el('h3', { className: 'ui-source__name', text: 'This is the extension point' }),
      el('p', {
        className: 'ui-source__description',
        text:
          'Live feeds are deliberately pluggable. Each source implements one interface, registers in one array, and the panel, caching, error handling and attribution all come for free.',
      }),
      el('pre', { className: 'ui-source__snippet' }, [
        el('code', { text: INTERFACE_SNIPPET }),
      ]),
      el('ul', { className: 'ui-source__ideas' }, [
        el('li', { text: 'Tide tables and swell forecasts — a second Open-Meteo endpoint.' }),
        el('li', { text: 'Load-shedding schedules — public EskomSePush API, key required.' }),
        el('li', { text: 'Real property listings — replace the DEMO dataset body with a portal API.' }),
        el('li', { text: 'River and estuary levels — municipal or SAWS gauges when available.' }),
      ]),
      el('p', {
        className: 'ui-source__note',
        text: 'No paid APIs ship in this prototype. Weather and sea state are the two genuinely live feeds; property data is fictional and clearly labelled DEMO.',
      }),
    );
    body.append(extension);

    const loading = Object.values(sources).some((snapshot) => snapshot.status === 'loading');
    refreshButton.disabled = loading;
    refreshButton.textContent = loading ? 'Refreshing…' : 'Refresh all';

    const stamps = Object.values(sources)
      .filter((snapshot) => snapshot.fetchedAt)
      .map((snapshot) => snapshot.fetchedAt as string)
      .sort();
    const latest = stamps[stamps.length - 1];
    updatedLabel.textContent = latest
      ? `Last fetch ${formatSastTime(latest)} SAST · ${relativeTime(latest)}`
      : 'Waiting for first fetch…';

    lastSourcesRef = state.sources;
  }

  function openPanel(): void {
    if (open) return;
    open = true;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.hidden = false;
    if (lastState) render(lastState);
    releaseTrap = trapFocus(dialog);
    closeButton.focus();
  }

  function close(): void {
    if (!open) return;
    open = false;
    root.hidden = true;
    releaseTrap?.();
    releaseTrap = null;
    previousFocus?.focus();
    previousFocus = null;
  }

  function update(state: AppState): void {
    lastState = state;
    if (!open) return;
    if (state.sources !== lastSourcesRef) render(state);
  }

  return {
    el: root,
    update,
    open: openPanel,
    close,
    isOpen: () => open,
  };
}
