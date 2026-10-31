/**
 * Shared DOM helpers for every UI panel.
 *
 * No framework, no template strings with untrusted data: everything is built
 * with `createElement`/`createElementNS` so user-visible content (OSM names,
 * upstream values) can never become markup. These are pure helpers — each panel
 * stays in charge of its own structure and `update(state)` behaviour.
 */

import type {
  BaseTerrainId,
  LayerId,
  LayerState,
  SourceSnapshot,
  SourceStatus,
  TileData,
  Yields,
} from '../core/types.ts';

export const SAST = 'Africa/Johannesburg';

/* ------------------------------------------------------------------ *
 * Element construction
 * ------------------------------------------------------------------ */

export type Child = Node | string | null | undefined;
export type ChildInput = Child | Child[];

export interface ElOptions {
  className?: string;
  text?: string;
  id?: string;
  title?: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  children?: ChildInput[];
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElOptions = {},
  ...children: ChildInput[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.id) node.id = options.id;
  if (options.title) node.title = options.title;
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      if (value === undefined || value === null || value === false) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  for (const child of [...(options.children ?? []), ...children].flat()) {
    if (child === null || child === undefined) continue;
    node.append(child);
  }
  return node;
}

export interface SvgOptions {
  attrs?: Record<string, string | number | null | undefined>;
  children?: ChildInput[];
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  options: SvgOptions = {},
  ...children: ChildInput[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      if (value === undefined || value === null) continue;
      node.setAttribute(name, String(value));
    }
  }
  for (const child of [...(options.children ?? []), ...children].flat()) {
    if (child === null || child === undefined) continue;
    node.append(child);
  }
  return node;
}

export interface ButtonOptions {
  className?: string;
  title?: string;
  ariaLabel?: string;
  pressed?: boolean;
  disabled?: boolean;
  glyph?: string;
}

/** A real `<button type="button">` with the shared Civ button styling. */
export function button(label: string, options: ButtonOptions = {}): HTMLButtonElement {
  const className = ['civ-btn', options.className].filter(Boolean).join(' ');
  const node = el('button', {
    className,
    text: options.glyph ? `${options.glyph} ${label}` : label,
    attrs: {
      type: 'button',
      title: options.title ?? options.ariaLabel,
      'aria-label': options.ariaLabel ?? options.title ?? label,
      'aria-pressed': options.pressed === undefined ? undefined : String(options.pressed),
      disabled: options.disabled,
    },
  });
  return node;
}

/** Icon-only button; always needs an accessible name. */
export function iconButton(glyph: string, ariaLabel: string, options: ButtonOptions = {}): HTMLButtonElement {
  const node = button(glyph, { ...options, ariaLabel, glyph: undefined });
  node.classList.add('ui-icon-btn');
  if (options.glyph === undefined) {
    node.textContent = glyph;
  }
  return node;
}

export function card(
  title: string,
  options: { className?: string; aside?: Child; headingLevel?: 'h2' | 'h3' } = {},
): { card: HTMLElement; head: HTMLElement; body: HTMLElement } {
  const root = el('section', {
    className: ['civ-panel', 'ui-card', options.className].filter(Boolean).join(' '),
    attrs: { 'aria-label': title },
  });
  const head = el('div', { className: 'ui-card__head' });
  const heading = el(options.headingLevel ?? 'h2', { className: 'civ-heading', text: title });
  head.append(heading);
  if (options.aside) head.append(options.aside);
  const body = el('div', { className: 'ui-card__body' });
  root.append(head, body);
  return { card: root, head, body };
}

export interface FoldHandle {
  root: HTMLDetailsElement;
  summary: HTMLElement;
  body: HTMLElement;
}

/** Native `<details>` section — keyboard accessible for free. */
export function fold(
  title: string,
  options: { open?: boolean; className?: string; hint?: string } = {},
): FoldHandle {
  const root = el('details', {
    className: ['ui-fold', options.className].filter(Boolean).join(' '),
    attrs: options.open === false ? undefined : { open: true },
  });
  const summary = el('summary', { className: 'ui-fold__summary' });
  summary.append(
    el('span', { className: 'ui-fold__marker', text: '▸', attrs: { 'aria-hidden': 'true' } }),
    el('span', { className: 'ui-fold__title', text: title }),
  );
  if (options.hint) summary.append(el('span', { className: 'ui-fold__hint', text: options.hint }));
  const body = el('div', { className: 'ui-fold__body' });
  root.append(summary, body);
  return { root, summary, body };
}

/* ------------------------------------------------------------------ *
 * Yield presentation
 * ------------------------------------------------------------------ */

const YIELD_PARTS: Array<{ key: keyof Yields; icon: string; label: string; modifier: string }> = [
  { key: 'food', icon: '🌾', label: 'food', modifier: 'food' },
  { key: 'production', icon: '⚙', label: 'production', modifier: 'production' },
  { key: 'gold', icon: '💰', label: 'gold', modifier: 'gold' },
];

/** Circular Civ yield badges (food / production / gold). */
export function yieldBadges(yields: Yields, compact = false): HTMLElement {
  const wrap = el('div', {
    className: compact ? 'ui-yields ui-yields--compact' : 'ui-yields',
    attrs: { role: 'group', 'aria-label': `Yields: ${yieldText(yields)}` },
  });
  for (const part of YIELD_PARTS) {
    const value = yields[part.key];
    const badge = el('span', {
      className: `ui-yield civ-yield civ-yield--${part.modifier}`,
      title: `${value} ${part.label} per turn`,
      attrs: { 'aria-label': `${value} ${part.label}` },
    });
    badge.append(
      el('span', { className: 'ui-yield__icon', text: part.icon, attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'ui-yield__value', text: String(value) }),
    );
    wrap.append(badge);
  }
  return wrap;
}

/** Compact inline yield string, e.g. "2🌾 1⚙ 1💰". */
export function yieldText(yields: Yields): string {
  const parts: string[] = [];
  if (yields.food) parts.push(`${yields.food}🌾`);
  if (yields.production) parts.push(`${yields.production}⚙`);
  if (yields.gold) parts.push(`${yields.gold}💰`);
  return parts.join(' ') || '—';
}

/** Screen-reader-friendly yield sentence. */
export function yieldSentence(yields: Yields): string {
  return YIELD_PARTS.map((part) => `${yields[part.key]} ${part.label}`).join(', ');
}

/* ------------------------------------------------------------------ *
 * Status pills + snapshots
 * ------------------------------------------------------------------ */

const STATUS_LABELS: Record<SourceStatus, string> = {
  live: 'Live',
  sample: 'DEMO',
  loading: 'Loading',
  cached: 'Cached',
  error: 'Error',
  planned: 'Planned',
};

export function statusPill(status: SourceStatus): HTMLElement {
  return el('span', {
    className: `civ-pill ui-status is-${status}`,
    text: STATUS_LABELS[status],
    attrs: { 'data-status': status },
  });
}

/** First snapshot row whose label starts with / contains one of the queries. */
export function snapshotRowValue(
  snapshot: SourceSnapshot | undefined,
  queries: string[],
): string | null {
  if (!snapshot?.rows) return null;
  for (const query of queries) {
    const needle = query.toLowerCase();
    const row = snapshot.rows.find((candidate) => candidate.label.toLowerCase().includes(needle));
    if (row && row.value) return row.value;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Dates, seasons, labels
 * ------------------------------------------------------------------ */

/** Southern-hemisphere season for a JS month index (0 = January). */
export function seasonForMonth(monthIndex: number): 'Summer' | 'Autumn' | 'Winter' | 'Spring' {
  if (monthIndex === 11 || monthIndex <= 1) return 'Summer';
  if (monthIndex <= 4) return 'Autumn';
  if (monthIndex <= 7) return 'Winter';
  return 'Spring';
}

/** Civ-style turn indicator tied to the real date, e.g. "Turn 2026 · Spring". */
export function turnLabel(date: Date = new Date()): string {
  return `Turn ${date.getFullYear()} · ${seasonForMonth(date.getMonth())}`;
}

export function formatSastTime(iso: string | undefined, options: { seconds?: boolean } = {}): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-ZA', {
      timeZone: SAST,
      hour: '2-digit',
      minute: '2-digit',
      second: options.seconds ? '2-digit' : undefined,
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function formatSastDate(date: Date = new Date(), long = true): string {
  try {
    return new Intl.DateTimeFormat('en-ZA', {
      timeZone: SAST,
      weekday: long ? 'long' : undefined,
      day: 'numeric',
      month: long ? 'long' : 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** "just now", "4 min ago", "2 h ago", "3 days ago". */
export function relativeTime(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return 'never';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return 'unknown';
  const seconds = Math.round((now.getTime() - then) / 1000);
  if (seconds < 0) {
    const ahead = Math.abs(seconds);
    if (ahead < 60) return 'in a moment';
    if (ahead < 3600) return `in ${Math.round(ahead / 60)} min`;
    return `in ${Math.round(ahead / 3600)} h`;
  }
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} days ago`;
}

/** "C14 · R22" — 1-based Civ coordinates for a tile. */
export function hexLabel(tile: Pick<TileData, 'col' | 'row'>): string {
  return `C${tile.col + 1} · R${tile.row + 1}`;
}

export function decimalCoords(lat: number, lon: number, digits = 4): string {
  return `${lat.toFixed(digits)}, ${lon.toFixed(digits)}`;
}

export function distanceLabel(metres: number): string {
  if (!Number.isFinite(metres)) return '—';
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

export function elevationLabel(elevationM: number | undefined): string {
  return elevationM === undefined || !Number.isFinite(elevationM)
    ? 'Not available'
    : `${Math.round(elevationM)} m a.s.l.`;
}

/** Small glyph per base terrain, used in legends and inspector headers. */
export const TERRAIN_GLYPH: Record<BaseTerrainId, string> = {
  ocean: '🌊',
  coast: '🏖',
  lake: '💧',
  grassland: '🌿',
  plains: '🌾',
  hills: '⛰',
  mountain: '🏔',
};

/* ------------------------------------------------------------------ *
 * Layer definitions (labels + glyphs for the checkboxes)
 * ------------------------------------------------------------------ */

export interface LayerDefinition {
  id: LayerId;
  label: string;
  glyph: string;
  hint: string;
}

export const LAYER_DEFINITIONS: LayerDefinition[] = [
  { id: 'terrain', label: 'Terrain', glyph: '⬡', hint: 'Base terrain colours' },
  { id: 'grid', label: 'Hex Grid', glyph: '⊞', hint: 'Tile outlines' },
  { id: 'yields', label: 'Yields', glyph: '🌾', hint: 'Food / production / gold overlay' },
  { id: 'routes', label: 'Routes', glyph: '🛣', hint: 'Roads, motorway and rail' },
  { id: 'labels', label: 'Place Labels', glyph: '🏷', hint: 'OSM place names' },
  { id: 'resources', label: 'Resources', glyph: '💎', hint: 'Bonus, luxury and strategic resources' },
  { id: 'cityBorders', label: 'City Borders', glyph: '⬢', hint: 'Worked areas around settlements' },
  { id: 'minimap', label: 'Minimap', glyph: '🗺', hint: 'Show the realm minimap' },
];

/** Full LayerState with only the listed layer flipped. */
export function withLayer(layers: LayerState, id: LayerId, value: boolean): LayerState {
  return { ...layers, [id]: value };
}

/* ------------------------------------------------------------------ *
 * Links / misc
 * ------------------------------------------------------------------ */

export function externalLink(
  href: string,
  label: string,
  options: { className?: string; ariaLabel?: string; title?: string } = {},
): HTMLAnchorElement {
  return el('a', {
    className: options.className ?? 'ui-link',
    text: label,
    title: options.title,
    attrs: {
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      'aria-label': options.ariaLabel,
    },
  });
}

/** Turn plain attribution text into text + clickable http(s) links. */
export function attributionNode(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const pattern = /(https?:\/\/[^\s)]+)/g;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const url = match[0];
    const index = match.index ?? 0;
    if (index > lastIndex) fragment.append(text.slice(lastIndex, index));
    fragment.append(
      el('a', {
        text: url.replace(/^https?:\/\//, '').replace(/\/$/, ''),
        attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' },
      }),
    );
    lastIndex = index + url.length;
  }
  if (lastIndex < text.length) fragment.append(text.slice(lastIndex));
  return fragment;
}

/** Trap Tab focus inside an overlay while it is open; returns a cleanup fn. */
export function trapFocus(container: HTMLElement): () => void {
  const handler = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      container.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((node) => node.offsetParent !== null || node === document.activeElement);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  container.addEventListener('keydown', handler);
  return () => container.removeEventListener('keydown', handler);
}
