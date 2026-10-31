/**
 * Top bar — the Civ title plate, real-date turn indicator, live clock and the
 * shell buttons (re-center, sources, settings, panel toggles).
 */

import type { AppState, TopBarComponent, TopBarOptions } from '../core/types.ts';
import { el, formatSastDate, formatSastTime, turnLabel } from './components.ts';

interface TopBarAction {
  node: HTMLButtonElement;
}

function actionButton(
  glyph: string,
  label: string,
  ariaLabel: string,
  onClick: (() => void) | undefined,
  pressed?: boolean,
): TopBarAction {
  const node = el('button', {
    className: 'civ-btn ui-topbar__action',
    attrs: {
      type: 'button',
      'aria-label': ariaLabel,
      title: ariaLabel,
      'aria-pressed': pressed === undefined ? undefined : String(pressed),
    },
  });
  node.append(
    el('span', { className: 'ui-topbar__glyph', text: glyph, attrs: { 'aria-hidden': 'true' } }),
    el('span', { className: 'ui-topbar__label', text: label }),
  );
  node.addEventListener('click', () => onClick?.());
  if (!onClick) node.disabled = true;
  return { node };
}

export function createTopBar(options: TopBarOptions): TopBarComponent {
  const narrowQuery = window.matchMedia('(max-width: 900px)');
  let leftOpen = !narrowQuery.matches;
  let rightOpen = !narrowQuery.matches;

  const root = el('div', { className: 'ui-topbar', attrs: { role: 'banner' } });

  /* --- Title plate ------------------------------------------------------ */
  const plate = el('div', { className: 'ui-topbar__plate' });
  plate.append(
    el('div', {
      className: 'ui-topbar__crest',
      text: '⬡',
      attrs: { 'aria-hidden': 'true' },
    }),
    el('div', { className: 'ui-topbar__titles' }, [
      el('h1', { className: 'ui-topbar__title', text: 'PARK RYNIE' }),
      el('p', {
        className: 'ui-topbar__subtitle',
        text: 'uMdoni · KwaZulu-Natal · South Africa',
      }),
    ]),
  );

  /* --- Real date / turn / clock ---------------------------------------- */
  const turnValue = el('span', { className: 'ui-turn__value' });
  const turnDate = el('span', { className: 'ui-turn__date' });
  const clockValue = el('time', {
    className: 'ui-turn__clock',
    attrs: { 'aria-label': 'Current local time in Park Rynie (SAST)' },
  });
  const turn = el('div', { className: 'ui-topbar__turn' }, [turnValue, turnDate, clockValue]);

  const renderTurn = (date: Date = new Date()): void => {
    turnValue.textContent = turnLabel(date);
    turnDate.textContent = formatSastDate(date);
    clockValue.textContent = `${formatSastTime(date.toISOString())} SAST`;
    clockValue.setAttribute('datetime', date.toISOString());
  };
  renderTurn();

  const clockTimer = window.setInterval(() => renderTurn(), 1000);

  /* --- Actions ---------------------------------------------------------- */
  const recenter = actionButton('⌖', 'Recenter', 'Re-center the map on Park Rynie', options.onRecenter);
  const sources = actionButton('◈', 'Sources', 'Open live data sources', options.onOpenSources);
  const settings = actionButton('⚙', 'Settings', 'Open settings and credits', options.onOpenSettings);

  const leftToggle = actionButton(
    '☰',
    'Layers',
    'Toggle the layers, legend and town panel',
    () => {
      leftOpen = !leftOpen;
      leftToggle.node.setAttribute('aria-pressed', String(leftOpen));
      options.onTogglePanel?.('left');
    },
    leftOpen,
  );
  const rightToggle = actionButton(
    '⌕',
    'Tile',
    'Toggle the selected-tile inspector',
    () => {
      rightOpen = !rightOpen;
      rightToggle.node.setAttribute('aria-pressed', String(rightOpen));
      options.onTogglePanel?.('right');
    },
    rightOpen,
  );

  const actions = el('div', {
    className: 'ui-topbar__actions',
    attrs: { role: 'toolbar', 'aria-label': 'Map and panel controls' },
  });
  actions.append(
    recenter.node,
    sources.node,
    settings.node,
    el('span', { className: 'ui-topbar__sep', attrs: { 'aria-hidden': 'true' } }),
    leftToggle.node,
    rightToggle.node,
  );

  root.append(plate, turn, actions);

  const component: TopBarComponent = {
    el: root,
    update(_state: AppState): void {
      renderTurn();
    },
    destroy(): void {
      window.clearInterval(clockTimer);
    },
  };
  return component;
}
