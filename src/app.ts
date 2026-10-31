/**
 * Park Rynie — Civilization Style
 * Application shell and wiring.
 *
 * Responsibilities, in order:
 *   1. Paint the shell (map canvas, title bar, panels, minimap, status bar).
 *   2. Load the WorldModel (real OSM-derived terrain, built by src/data/world.ts).
 *   3. Mount the canvas renderer and the UI panels, then bind them together
 *      through a single store.
 *   4. Keep the live data sources fresh without hammering upstream APIs.
 *
 * Everything else is delegated: rendering to src/render, panels to src/ui,
 * geography to src/data, game rules to src/core.
 */

import './styles/ui.css';

import type {
  CameraInfo,
  CityInfo,
  LayerState,
  Settings,
  SourceContext,
  SourceSnapshot,
  TileData,
  TileView,
  WorldModel,
} from './core/types.ts';
import { Store } from './core/store.ts';
import { toTileView } from './core/terrain.ts';
import { loadWorld } from './data/world.ts';
import { getAdapters, refreshAll } from './data/sources/index.ts';
import { MapRenderer } from './render/renderer.ts';
import { createMinimap } from './render/minimap.ts';
import { createTopBar } from './ui/top-bar.ts';
import { createLeftSidebar } from './ui/left-sidebar.ts';
import { createRightSidebar } from './ui/right-sidebar.ts';
import { createStatusBar } from './ui/status-bar.ts';
import { createSourcesPanel } from './ui/sources-panel.ts';
import { createSettingsDialog } from './ui/settings.ts';

const SETTINGS_KEY = 'park-rynie.settings.v1';
const LAYERS_KEY = 'park-rynie.layers.v1';

const DEFAULT_LAYERS: LayerState = {
  terrain: true,
  grid: true,
  yields: false,
  routes: true,
  labels: true,
  resources: true,
  cityBorders: true,
  minimap: true,
};

const DEFAULT_SETTINGS: Settings = {
  units: 'metric',
};

const SHELL = /* html */ `
  <div class="app-shell">
    <div class="map-stage">
      <canvas
        id="map-canvas"
        class="map-canvas"
        tabindex="0"
        role="application"
        aria-label="Civilization-style hex map of Park Rynie, KwaZulu-Natal. Drag to pan, scroll to zoom, click a hex for details."
      ></canvas>
      <div class="map-vignette" aria-hidden="true"></div>
    </div>

    <header id="top-bar-slot" class="top-bar-slot"></header>

    <aside id="sidebar-left" class="sidebar sidebar-left civ-scroll" aria-label="Layers, legend and town information"></aside>
    <aside id="sidebar-right" class="sidebar sidebar-right civ-scroll" aria-label="Selected tile and live data"></aside>

    <div id="panel-backdrop" class="panel-backdrop" aria-hidden="true"></div>

    <section id="minimap-panel" class="minimap-panel civ-panel" aria-label="Minimap">
      <h2>Realm</h2>
      <canvas id="minimap-canvas" class="minimap-canvas" width="194" height="132"></canvas>
      <p class="minimap-caption" id="minimap-caption">Park Rynie · uMdoni</p>
    </section>

    <div class="map-controls" role="group" aria-label="Map zoom">
      <button class="civ-btn" id="zoom-in" type="button" aria-label="Zoom in" title="Zoom in">+</button>
      <button class="civ-btn" id="zoom-out" type="button" aria-label="Zoom out" title="Zoom out">−</button>
      <button class="civ-btn" id="zoom-fit" type="button" aria-label="Zoom to fit the whole map" title="Fit map">⤢</button>
    </div>

    <footer id="status-bar" role="status" aria-live="polite"></footer>
    <div id="modal-root"></div>

    <div id="boot-screen" class="boot-screen">
      <div class="boot-hex" aria-hidden="true"></div>
      <h1>Park Rynie</h1>
      <p class="boot-sub">uMdoni · KwaZulu-Natal · South Africa</p>
      <p class="boot-status" id="boot-status">Surveying the land…</p>
    </div>
  </div>
`;

/** Closest map tile to a geographic point — used for camera home and settlement focus. */
function nearestTileTo(world: WorldModel, lat: number, lon: number): TileData | null {
  let best: TileData | null = null;
  let bestDistance = Infinity;
  for (const tile of world.tiles) {
    const dLat = tile.lat - lat;
    const dLon = (tile.lon - lon) * Math.cos((lat * Math.PI) / 180);
    const distance = dLat * dLat + dLon * dLon;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = tile;
    }
  }
  return best;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

function persist(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable (private mode) — non-fatal */
  }
}

export function boot(root: HTMLElement): Promise<void> {
  root.innerHTML = SHELL;

  const qs = <T extends HTMLElement>(sel: string): T => {
    const el = root.querySelector<T>(sel);
    if (!el) throw new Error(`Shell element missing: ${sel}`);
    return el;
  };

  const bootScreen = qs<HTMLDivElement>('#boot-screen');
  const bootStatus = qs<HTMLParagraphElement>('#boot-status');
  const canvas = qs<HTMLCanvasElement>('#map-canvas');
  const minimapCanvas = qs<HTMLCanvasElement>('#minimap-canvas');
  const minimapPanel = qs<HTMLElement>('#minimap-panel');
  const leftSidebarEl = qs<HTMLElement>('#sidebar-left');
  const rightSidebarEl = qs<HTMLElement>('#sidebar-right');
  const backdrop = qs<HTMLDivElement>('#panel-backdrop');
  const modalRoot = qs<HTMLDivElement>('#modal-root');
  const topBarSlot = qs<HTMLElement>('#top-bar-slot');
  const statusBarEl = qs<HTMLElement>('#status-bar');

  const showFatal = (message: string): void => {
    bootScreen.classList.remove('is-hidden');
    bootScreen.classList.add('is-error');
    bootStatus.textContent = message;
    let retry = bootScreen.querySelector<HTMLButtonElement>('.boot-retry');
    if (!retry) {
      retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'civ-btn boot-retry';
      retry.textContent = 'Try again';
      retry.addEventListener('click', () => window.location.reload());
      bootScreen.append(retry);
    }
  };

  return loadWorld()
    .then((world) => {
      bootStatus.textContent = 'Charting the coastline…';

      const layers = readJson<LayerState>(LAYERS_KEY, DEFAULT_LAYERS);
      const settings = readJson<Settings>(SETTINGS_KEY, DEFAULT_SETTINGS);

      const initialCamera: CameraInfo = { zoom: 1, centerX: 0, centerY: 0 };
      const store = new Store({
        world,
        selected: null,
        hovered: null,
        layers,
        camera: initialCamera,
        sources: {},
        settings,
      });

      /* ---------------------------------------------------------------- *
       * Map
       * ---------------------------------------------------------------- */

      const renderer = new MapRenderer({
        canvas,
        world,
        layers,
        onHover: (tile) => setHovered(tile),
        onSelect: (tile) => setSelected(tile),
        onCameraChange: (camera) => scheduleCamera(camera),
      });
      renderer.start();

      /*
       * Open on Park Rynie itself at a Civ-like tile scale rather than the
       * whole 43×57 grid: at fit zoom a hex is only ~14 px, which loses the
       * Civilisation feel. The "fit" control still shows the whole realm.
       */
      const homeCity = world.cities.find((city) => city.name === 'Park Rynie') ?? world.cities[0];
      const homeTile = homeCity ? nearestTileTo(world, homeCity.lat, homeCity.lon) : null;
      if (homeTile) {
        const openingZoom = window.matchMedia('(max-width: 900px)').matches ? 1.8 : 2.3;
        renderer.focusTile(homeTile, { animate: false, zoom: openingZoom });
      } else {
        renderer.recenter();
      }

      let minimap: ReturnType<typeof createMinimap> | null = null;
      try {
        minimap = createMinimap({
          canvas: minimapCanvas,
          world,
          onFocus: (tile) => renderer.focusTile(tile, { animate: true }),
        });
      } catch (error) {
        console.warn('Minimap failed to mount', error);
        minimapPanel.classList.add('is-collapsed');
      }

      /* ---------------------------------------------------------------- *
       * State plumbing
       * ---------------------------------------------------------------- */

      const viewCache = new Map<string, TileView>();
      const viewFor = (tile: TileData | null): TileView | null => {
        if (!tile) return null;
        let view = viewCache.get(tile.key);
        if (!view) {
          view = toTileView(tile);
          viewCache.set(tile.key, view);
        }
        return view;
      };

      let lastHoverKey: string | null = null;
      function setHovered(tile: TileData | null): void {
        const key = tile?.key ?? null;
        if (key === lastHoverKey) return;
        lastHoverKey = key;
        pendingHover = viewFor(tile);
        scheduleHoverFlush();
      }

      function setSelected(tile: TileData | null): void {
        const view = viewFor(tile);
        renderer.setSelected(tile);
        store.set({ selected: view });
        if (view) {
          openRightPanel();
          requestRefresh();
        }
      }

      let pendingHover: TileView | null = null;
      let hoverTimer: number | null = null;
      function scheduleHoverFlush(): void {
        if (hoverTimer !== null) return;
        hoverTimer = window.setTimeout(() => {
          hoverTimer = null;
          store.set({ hovered: pendingHover });
        }, 50);
      }

      let pendingCamera: CameraInfo = initialCamera;
      let cameraTimer: number | null = null;

      /** Nudge the shell's zoom readout after programmatic camera moves. */
      function syncCameraNow(): void {
        window.setTimeout(() => scheduleCamera(renderer.getCamera()), 380);
      }

      function scheduleCamera(camera: CameraInfo): void {
        pendingCamera = camera;
        if (cameraTimer !== null) return;
        cameraTimer = window.setTimeout(() => {
          cameraTimer = null;
          store.set({ camera: pendingCamera });
        }, 120);
      }

      /* ---------------------------------------------------------------- *
       * Lamp: UI components
       * ---------------------------------------------------------------- */

      const adapters = getAdapters();

      const topBar = createTopBar({
        world,
        onRecenter: () => {
          renderer.recenter();
          syncCameraNow();
        },
        onTogglePanel: (panel) => togglePanel(panel),
        onOpenSettings: () => settingsDialog.open(),
        onOpenSources: () => sourcesPanel.open(),
      });
      topBarSlot.append(topBar.el);

      const leftSidebar = createLeftSidebar({
        world,
        layers,
        onLayersChange: (next) => {
          persist(LAYERS_KEY, next);
          store.set({ layers: next });
          renderer.setLayers(next);
        },
        onSelectCity: (city: CityInfo) => focusCity(city),
      });
      leftSidebarEl.append(leftSidebar.el);

      const rightSidebar = createRightSidebar({
        world,
        onClose: () => {
          setSelected(null);
          store.set({ selected: null });
          if (isNarrow()) closePanels();
        },
        onFocusTile: (tile) => renderer.focusTile(tile, { animate: true }),
        onOpenSource: () => sourcesPanel.open(),
        onOpenSettings: () => settingsDialog.open(),
      });
      rightSidebarEl.append(rightSidebar.el);

      const statusBar = createStatusBar({ world });
      statusBarEl.append(statusBar.el);

      const sourcesPanel = createSourcesPanel({
        world,
        adapters,
        snapshots: store.get().sources,
        onRefresh: () => void refreshSources(true),
        onOpenSettings: () => settingsDialog.open(),
      });
      modalRoot.append(sourcesPanel.el);

      const settingsDialog = createSettingsDialog({
        settings,
        onChange: (next) => {
          persist(SETTINGS_KEY, next);
          store.set({ settings: next });
          void refreshSources(true);
        },
        onResetLayers: () => {
          const reset = { ...DEFAULT_LAYERS };
          persist(LAYERS_KEY, reset);
          store.set({ layers: reset });
          renderer.setLayers(reset);
        },
      });
      modalRoot.append(settingsDialog.el);

      /* ---------------------------------------------------------------- *
       * Live sources
       * ---------------------------------------------------------------- */

      function sourceContext(): SourceContext {
        const current = store.get();
        return {
          center: world.center,
          selected: current.selected?.tile ?? null,
          world,
          settings: current.settings,
        };
      }

      async function refreshSources(force = false): Promise<void> {
        if (refreshInFlight) {
          refreshQueued = true;
          return refreshInFlight;
        }
        const ctx = sourceContext();
        const loading: Record<string, SourceSnapshot> = {};
        for (const adapter of adapters) {
          loading[adapter.id] = {
            id: adapter.id,
            status: 'loading',
            attribution: adapter.attribution,
          };
        }
        store.set({ sources: { ...store.get().sources, ...loading } });
        refreshInFlight = (async () => {
          try {
            const snapshots = await refreshAll(ctx);
            store.set({ sources: { ...store.get().sources, ...snapshots } });
          } catch (error) {
            console.warn('Data sources refresh failed', error);
          } finally {
            refreshInFlight = null;
            if (refreshQueued) {
              refreshQueued = false;
              void refreshSources();
            }
          }
        })();
        void force;
        return refreshInFlight;
      }

      /**
       * Selecting a hex changes the Maps/Street View deep link and the
       * tile-level insight, so the feeds are re-read on selection. Debounced and
       * serialised so a burst of clicks cannot stack requests against Open-Meteo.
       */
      function requestRefresh(): void {
        if (refreshTimer !== null) window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          refreshTimer = null;
          void refreshSources();
        }, 1200);
      }

      let refreshInFlight: Promise<void> | null = null;
      let refreshQueued = false;
      let refreshTimer: number | null = null;

      void refreshSources();
      window.setInterval(() => void refreshSources(), 10 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void refreshSources();
      });

      /* ---------------------------------------------------------------- *
       * Panels
       * ---------------------------------------------------------------- */

      const isNarrow = (): boolean => window.matchMedia('(max-width: 900px)').matches;

      function togglePanel(panel: 'left' | 'right'): void {
        const el = panel === 'left' ? leftSidebarEl : rightSidebarEl;
        if (isNarrow()) {
          const willOpen = !el.classList.contains('is-open');
          closePanels();
          if (willOpen) {
            el.classList.add('is-open');
            el.classList.remove('is-collapsed');
            backdrop.classList.add('is-visible');
          }
          return;
        }
        const collapsed = el.classList.toggle('is-collapsed');
        el.setAttribute('aria-hidden', String(collapsed));
      }

      function openRightPanel(): void {
        if (isNarrow()) {
          closePanels();
          rightSidebarEl.classList.add('is-open');
          rightSidebarEl.classList.remove('is-collapsed');
          backdrop.classList.add('is-visible');
        } else {
          rightSidebarEl.classList.remove('is-collapsed');
          rightSidebarEl.setAttribute('aria-hidden', 'false');
        }
      }

      function closePanels(): void {
        leftSidebarEl.classList.remove('is-open');
        rightSidebarEl.classList.remove('is-open');
        backdrop.classList.remove('is-visible');
      }

      backdrop.addEventListener('click', closePanels);

      function focusCity(city: CityInfo): void {
        const target = nearestTileTo(world, city.lat, city.lon);
        if (target) {
          renderer.focusTile(target, { animate: true, zoom: 1.6 });
          setSelected(target);
        }
        if (isNarrow()) closePanels();
      }

      /* ---------------------------------------------------------------- *
       * Controls & keyboard
       * ---------------------------------------------------------------- */

      qs<HTMLButtonElement>('#zoom-in').addEventListener('click', () => {
        renderer.zoomBy(1.25);
        syncCameraNow();
      });
      qs<HTMLButtonElement>('#zoom-out').addEventListener('click', () => {
        renderer.zoomBy(0.8);
        syncCameraNow();
      });
      qs<HTMLButtonElement>('#zoom-fit').addEventListener('click', () => {
        renderer.recenter();
        syncCameraNow();
      });

      document.addEventListener('keydown', (event) => {
        const target = event.target;
        const typing =
          target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT');
        if (event.key === 'Escape') {
          if (sourcesPanel.isOpen()) {
            sourcesPanel.close();
          } else if (settingsDialog.isOpen()) {
            settingsDialog.close();
          } else {
            setSelected(null);
            store.set({ selected: null });
            closePanels();
          }
        }
        if (event.key === 'g' && !typing && !event.metaKey && !event.ctrlKey) {
          const next = { ...store.get().layers, grid: !store.get().layers.grid };
          store.set({ layers: next });
          renderer.setLayers(next);
          persist(LAYERS_KEY, next);
        }
      });

      /* ---------------------------------------------------------------- *
       * Render loop for UI
       * ---------------------------------------------------------------- */

      store.subscribe((next) => {
        topBar.update(next);
        leftSidebar.update(next);
        rightSidebar.update(next);
        statusBar.update(next);
        sourcesPanel.update(next);
        settingsDialog.update?.(next);
        if (minimap) minimap.update(next);
        minimapPanel.classList.toggle('is-collapsed', !next.layers.minimap);
      });

      /* Prime every panel once, then reveal the map. */
      const primed = store.get();
      topBar.update(primed);
      leftSidebar.update(primed);
      rightSidebar.update(primed);
      statusBar.update(primed);
      sourcesPanel.update(primed);
      if (minimap) minimap.update(primed);

      renderer.resize();

      // Let the first terrain frame paint before the veil lifts.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          bootScreen.classList.add('is-hidden');
        });
      });
    })
    .catch((error: unknown) => {
      console.error('Failed to boot Park Rynie', error);
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Could not load the map data.';
      showFatal(`The survey could not be completed — ${message}`);
      throw error;
    });
}
