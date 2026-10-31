/**
 * Settings dialog — units, the optional Google Maps API key, layer reset and
 * the credits / attribution list.
 *
 * The dialog is a controlled component: it reads settings from `update(state)`
 * and reports edits through `onChange(next)`. The shell owns persistence (it
 * writes `park-rynie.settings.v1` to localStorage on every change); the API key
 * therefore survives reloads and never leaves this browser except when it is
 * placed in a Google Maps link the user explicitly clicks.
 */

import type {
  AppState,
  Settings,
  SettingsComponent,
  SettingsOptions,
} from '../core/types.ts';
import {
  attributionNode,
  button,
  el,
  iconButton,
  trapFocus,
} from './components.ts';

const SETTINGS_STORAGE_KEY = 'park-rynie.settings.v1';

function storageNote(): HTMLElement {
  return el('ul', { className: 'ui-settings__storage' }, [
    el('li', {}, [
      el('code', { text: SETTINGS_STORAGE_KEY }),
      el('span', { text: ' — units and optional API key (this browser only).' }),
    ]),
    el('li', {}, [
      el('code', { text: 'park-rynie.layers.v1' }),
      el('span', { text: ' — which map layers are switched on.' }),
    ]),
    el('li', {}, [
      el('code', { text: 'park-rynie.source.v1:<id>' }),
      el('span', { text: ' — the last good snapshot of each live feed, used as an offline fallback.' }),
    ]),
  ]);
}

export function createSettingsDialog(options: SettingsOptions): SettingsComponent {
  let current: Settings = { ...options.settings };
  let lastState: AppState | null = null;
  let lastWorldRef: AppState['world'] | null = null;
  let open = false;
  let previousFocus: HTMLElement | null = null;
  let releaseTrap: (() => void) | null = null;

  const root = el('div', { className: 'ui-modal-layer', attrs: { hidden: true } });
  const scrim = el('button', {
    className: 'ui-modal__scrim',
    attrs: { type: 'button', 'aria-label': 'Close settings' },
  });

  const dialog = el('section', {
    className: 'civ-panel ui-modal ui-modal--settings',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'settings-modal-title',
    },
  });

  const closeButton = iconButton('×', 'Close settings', { className: 'ui-modal__close' });
  const head = el('header', { className: 'ui-modal__head' });
  head.append(
    el('div', { className: 'ui-modal__titles' }, [
      el('h2', {
        className: 'civ-heading ui-modal__title',
        id: 'settings-modal-title',
        text: 'Settings & Credits',
      }),
      el('p', {
        className: 'ui-modal__subtitle',
        text: 'Presentation options, the optional Maps key, and the sources behind the map.',
      }),
    ]),
    closeButton,
  );

  const body = el('div', { className: 'ui-modal__body civ-scroll' });

  /* --- Units ------------------------------------------------------------ */
  const unitsFieldset = el('fieldset', { className: 'ui-settings__fieldset' });
  const unitsLegend = el('legend', { className: 'civ-heading', text: 'Units' });
  const unitRadios = new Map<'metric' | 'imperial', HTMLInputElement>();
  const unitsRow = el('div', { className: 'ui-settings__radio-row' });
  for (const [value, label, hint] of [
    ['metric', 'Metric (°C, km/h, m)', 'South African default'],
    ['imperial', 'Imperial (°F, mph, ft)', 'For visitors'],
  ] as const) {
    const id = `settings-units-${value}`;
    const input = el('input', {
      attrs: { type: 'radio', name: 'settings-units', id, value },
    });
    input.checked = current.units === value;
    unitRadios.set(value, input);
    input.addEventListener('change', () => {
      if (!input.checked) return;
      current = { ...current, units: value };
      options.onChange(current);
      flash(`Units set to ${value}. Weather and sea-state cards refresh.`);
    });
    const labelEl = el('label', { className: 'ui-settings__radio', attrs: { for: id } }, [
      input,
      el('span', { className: 'ui-settings__radio-body' }, [
        el('span', { className: 'ui-settings__radio-label', text: label }),
        el('span', { className: 'ui-settings__radio-hint', text: hint }),
      ]),
    ]);
    unitsRow.append(labelEl);
  }
  unitsFieldset.append(unitsLegend, unitsRow);

  /* --- API key ---------------------------------------------------------- */
  const keyFieldset = el('fieldset', { className: 'ui-settings__fieldset' });
  const keyLegend = el('legend', { className: 'civ-heading', text: 'Google Maps API key (optional)' });
  const keyInput = el('input', {
    className: 'ui-settings__input',
    id: 'settings-google-key',
    attrs: {
      type: 'password',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'Paste a Google Maps JavaScript API key',
      'aria-describedby': 'settings-key-hint',
    },
  });
  const keyLabel = el('label', {
    className: 'ui-settings__label',
    text: 'Street View deep links become precise when a key is present.',
    attrs: { for: 'settings-google-key' },
  });
  const keyHint = el('p', {
    className: 'ui-settings__hint',
    id: 'settings-key-hint',
    text:
      'Stored only in this browser (localStorage) and never sent anywhere by this app. Without a key, Street View opens via a keyless coordinate link at the nearest panorama.',
  });
  const saveKey = button('Save key', { className: 'civ-btn' });
  const clearKey = button('Clear', { className: 'civ-btn' });
  const keyActions = el('div', { className: 'ui-settings__actions' }, [saveKey, clearKey]);
  saveKey.addEventListener('click', () => {
    const value = keyInput.value.trim();
    current = { ...current, googleMapsApiKey: value || undefined };
    options.onChange(current);
    flash(value ? 'Key saved in this browser — Street View links will use it.' : 'Key cleared — links fall back to keyless coordinates.');
  });
  clearKey.addEventListener('click', () => {
    keyInput.value = '';
    current = { ...current, googleMapsApiKey: undefined };
    options.onChange(current);
    flash('Key cleared — links fall back to keyless coordinates.');
  });
  keyFieldset.append(keyLegend, keyLabel, keyInput, keyActions, keyHint);

  /* --- Reset ------------------------------------------------------------ */
  const mapFieldset = el('fieldset', { className: 'ui-settings__fieldset' });
  const mapLegend = el('legend', { className: 'civ-heading', text: 'Map behaviour' });
  const resetButton = button('Reset layers', {
    className: 'civ-btn',
    ariaLabel: 'Reset all map layer toggles to their defaults',
  });
  resetButton.addEventListener('click', () => {
    options.onResetLayers();
    flash('Layers reset to defaults.');
  });
  mapFieldset.append(
    mapLegend,
    el('p', {
      className: 'ui-settings__hint',
      text: 'Restore the terrain, grid, routes, labels and resource overlays to their default state.',
    }),
    el('div', { className: 'ui-settings__actions' }, [resetButton]),
  );

  /* --- Feedback --------------------------------------------------------- */
  const feedback = el('p', {
    className: 'ui-settings__feedback',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  let feedbackTimer: number | null = null;
  function flash(message: string): void {
    feedback.textContent = message;
    if (feedbackTimer !== null) window.clearTimeout(feedbackTimer);
    feedbackTimer = window.setTimeout(() => {
      feedback.textContent = '';
      feedbackTimer = null;
    }, 4000);
  }

  /* --- Credits ---------------------------------------------------------- */
  const creditsSection = el('section', {
    className: 'ui-settings__credits',
    attrs: { 'aria-label': 'Credits and attributions' },
  });
  const creditsHeading = el('h3', { className: 'civ-heading', text: 'Credits & Attributions' });
  const creditsList = el('ul', { className: 'ui-settings__credit-list' });
  const storageHeading = el('h3', { className: 'civ-heading', text: 'Data & privacy' });
  const privacy = el('p', {
    className: 'ui-settings__hint',
    text:
      'No accounts, no analytics, no server of our own. Weather and sea state are fetched directly from Open-Meteo in your browser; the map data is bundled from OpenStreetMap. Everything the app stores lives in this browser.',
  });
  const disclaimer = el('p', {
    className: 'ui-settings__disclaimer',
    text:
      'Unofficial fan project. Civilization is a trademark of Take-Two Interactive; this project is not affiliated with or endorsed by Firaxis or Take-Two. Yields, populations and town statistics are Civ-inspired estimates, not official figures.',
  });

  creditsSection.append(creditsHeading, creditsList, el('hr', { className: 'civ-divider' }), storageHeading, privacy, storageNote(), el('hr', { className: 'civ-divider' }), disclaimer);

  body.append(unitsFieldset, keyFieldset, mapFieldset, feedback, creditsSection);
  dialog.append(head, body);
  root.append(scrim, dialog);

  function creditRow(html: string): HTMLElement {
    const item = el('li', { className: 'ui-settings__credit' });
    item.append(attributionNode(html));
    return item;
  }

  function renderCredits(): void {
    creditsList.replaceChildren();
    const world = lastState?.world;
    creditsList.append(
      creditRow(
        `Map data © OpenStreetMap contributors — ODbL 1.0 (https://www.openstreetmap.org/copyright). ${
          world?.meta.osmTimestamp ? `OSM extract timestamp ${world.meta.osmTimestamp}.` : ''
        }`,
      ),
      creditRow('Weather and sea state: Open-Meteo — CC BY 4.0 (https://open-meteo.com/).'),
      creditRow('Deep links: Google Maps (https://maps.google.com/). Links only; no Google data is fetched.'),
      creditRow('Property listings: fictional DEMO dataset bundled with this prototype — not real property data.'),
    );
    if (world?.meta.elevationSource) {
      creditsList.append(creditRow(`Elevation: ${world.meta.elevationSource}.`));
    }
    if (world?.meta.generatedAt) {
      creditsList.append(
        creditRow(`World model generated ${world.meta.generatedAt} from the bundled OSM extract.`),
      );
    }
  }

  function syncFromState(state: AppState): void {
    current = state.settings;
    for (const [value, input] of unitRadios) {
      input.checked = current.units === value;
    }
    if (document.activeElement !== keyInput) {
      keyInput.value = current.googleMapsApiKey ?? '';
    }
    if (state.world !== lastWorldRef) {
      lastWorldRef = state.world;
      renderCredits();
    }
  }

  function openDialog(): void {
    if (open) return;
    open = true;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.hidden = false;
    if (lastState) syncFromState(lastState);
    releaseTrap = trapFocus(dialog);
    const firstRadio = unitRadios.get(current.units === 'imperial' ? 'imperial' : 'metric');
    (firstRadio ?? keyInput).focus();
  }

  function close(): void {
    if (!open) return;
    open = false;
    root.hidden = true;
    releaseTrap?.();
    releaseTrap = null;
    if (feedbackTimer !== null) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    feedback.textContent = '';
    previousFocus?.focus();
    previousFocus = null;
  }

  closeButton.addEventListener('click', () => close());
  scrim.addEventListener('click', () => close());
  keyInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveKey.click();
    }
  });

  renderCredits();

  return {
    el: root,
    update(state: AppState): void {
      lastState = state;
      syncFromState(state);
    },
    open: openDialog,
    close,
    isOpen: () => open,
  };
}
