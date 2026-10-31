# Park Rynie — Civilization Style

A website that reimagines the real KwaZulu-Natal coastal town of **Park Rynie**
(lat `-30.3225`, lon `30.7378`) as a **Civilization-style hex map**. The terrain
is real: every hex is rasterised from committed OpenStreetMap geometry. The
Civilization layer — terrain types, yields, resources, improvements, city
banners — is an honest, clearly-labelled *interpretation* of that geography, not
a game save.

Live data feeds sit on top: current weather and sea state for the town, a
clearly-labelled demo property-listing set, and Google Maps / Street View deep
links for the selected tile.

> **Screenshots**: run `npm run screenshots` (see [Visual QA](#visual-qa)) to
> generate `.screenshots/desktop-01-initial.png`, `mobile-01-initial.png` and
> the rest of the interaction set. They are gitignored so the repo stays light;
> the harness regenerates them from the built app on demand.

---

## What is this?

- **A real place, mapped.** The map window covers Park Rynie, Scottburgh,
  Scottburgh South, Kelso, Renishaw, Freeland Park and the Mzimayi Estuary:
  coastline, the N2 motorway, the railway, sugar cane, coastal forest, the
  beach and the sea.
- **Civilization vocabulary.** Tiles have a base terrain (ocean, coast, lake,
  grassland, plains, hills, mountain), optional features (forest, thicket,
  marsh, flood plain, beach), improvements (farm, plantation, town, suburb,
  golf, caravan park, fishing grounds), routes (road, motorway, rail) and
  resources (fish, shellfish, sugar, banana, timber, cattle, stone, clay, crab).
- **Civ yields.** Every tile resolves to food / production / gold with an
  itemised breakdown in the inspector.
- **Live-ish data.** Weather and marine conditions come from Open-Meteo (no API
  key). Property listings are **fictional demo data** with a provider-shaped
  adapter so a real feed can be dropped in.
- **Zero runtime dependencies.** Vanilla TypeScript, Canvas 2D and DOM. Vite is
  only a build tool.

## Quick start

Requirements: **Node 22+** and npm. Network access is only needed for the live
weather/marine cards and for re-fetching OSM data; the map itself ships with a
committed data bundle and works offline.

```bash
npm install          # dev dependencies only (vite, typescript, vitest, playwright-core)
npm run dev          # http://localhost:5173 — hot-reloading dev server
npm run build        # strict typecheck + production build into dist/
npm run preview      # serve the built dist/ (http://localhost:4173)
npm test             # vitest unit suites (hex maths, terrain rules, classifier, sources)
npm run typecheck    # tsc --noEmit under strict mode
npm run screenshots  # build if stale, serve dist on :4175, capture desktop + mobile PNGs
npm run fetch-data   # re-fetch the OSM bundle from the OSM API (needs network)
```

The app is a static site: after `npm run build`, `dist/` can be served by any
static host. `base` is `./` so it also works from a subdirectory.

### Visual QA

`tools/screenshot.mjs` drives the built app in headless Chromium
(`playwright-core` + the cached Playwright Chromium) and captures, at
**1440×900** and **390×844**:

| Step | File | What it proves |
| --- | --- | --- |
| initial load | `{desktop,mobile}-01-initial.png` | map painted, boot veil gone, panels laid out |
| hover | `{…}-02-hover.png` | hover highlight / status readout |
| select | `{…}-03-selected.png` | tile inspector populated |
| sources | `{…}-04-sources.png` | live-data panel opens |
| layers off | `{…}-05-layers-off.png` | every overlay layer hides |
| layers on | `{…}-06-layers-on.png` | overlays restore |

It also writes `.screenshots/audit.json` with console/page errors, load timings,
an approximate pan FPS, a "is the canvas actually drawn?" pixel probe, and cheap
a11y/responsive probes (unlabelled controls, horizontal overflow). Two extra
regressions guard the class of bug that is easiest to miss by eye:

- **Picking** — after Recenter (deterministic fit camera), clicking the canvas
  centre must resolve to a tile within ~350 m of the playable-window centre.
- **Overlay alignment** — no city-territory border colours may appear in the
  deep-ocean strip of the canvas (they once floated kilometres offshore when the
  overlay grid origin diverged from the tile origin).

It exits non-zero on any console error, page error, blank canvas, missing
attribution, picking failure or misplaced overlay, so it doubles as a smoke
gate:

```bash
node tools/screenshot.mjs --base-url http://127.0.0.1:4173  # attach to a running preview
node tools/screenshot.mjs --no-build                        # reuse an existing dist/
```

Performance note: the harness runs headless Chromium on SwiftShader (software
rendering, no GPU). Pan FPS in the audit (~30–40 at 1440×900) is the expected
software-rasterisation ceiling, not a device benchmark; on a normal GPU-backed
browser the map runs at display refresh rate.

## Architecture map

Data flows bottom-up; each layer only knows the contracts in
`src/core/types.ts`.

```
  OSM API  ──scripts/fetch-osm.mjs──▶  public/data/osm-park-rynie.json   (committed, ~700 KB)
                                              │
                        src/data/geo-types.ts │  typed bundle shape
                                              ▼
                        src/data/classify.ts     rasterise OSM geometry onto the hex grid
                                              │  point-in-polygon sampling, coastline flood-fill,
                                              │  landuse → terrain/improvement, routes, resources
                                              ▼
                        src/data/world.ts        loadWorld(): WorldModel
                                              │  grid, cities, meta, synthetic fallback
                                              ▼
   ┌──────────────────────────── src/app.ts ─────────────────────────────┐
   │  Store (src/core/store.ts) — single AppState, microtask notifications │
   │        │                    │                    │                  │
   │        ▼                    ▼                    ▼                  │
   │  src/render/*          src/ui/*            src/data/sources/*       │
   │  canvas map,           top bar, sidebars,  weather, marine,         │
   │  overlays, minimap     sources, settings   listings, map links      │
   └─────────────────────────────────────────────────────────────────────┘
                                              ▲
                        src/core/hex.ts · geo.ts · terrain.ts  (pure rules & maths)
```

| Path | Responsibility |
| --- | --- |
| `public/data/osm-park-rynie.json` | Committed, pruned real OSM extract: ways, nodes, water areas. Geometry is `[lon, lat]`. |
| `scripts/fetch-osm.mjs` | Re-runnable OSM API 0.6 fetch + prune. Reproduces the bundle. |
| `src/data/geo-types.ts` | TypeScript mirror of the bundle schema. |
| `src/data/classify.ts` | Pure classifier: OSM geometry → `TileData[]` + `CityInfo[]`. Honest `origin` (`osm` / `derived` / `fallback`). |
| `src/data/world.ts` | `loadWorld()`: fetches the bundle, builds the hex grid, resolves cities, falls back to a synthetic coastal world if the bundle fails. |
| `src/core/types.ts` | **The API.** All shared contracts: tiles, world, layers, sources, UI component signatures. |
| `src/core/hex.ts` | Pointy-top odd-row hex maths: centres, world↔hex, neighbours, rings, spirals. |
| `src/core/geo.ts` | Local equirectangular projection centred on Park Rynie (metres, +x east, +y south). |
| `src/core/terrain.ts` | Civilization rules: terrain/feature/improvement/route/resource definitions and `resolveYields()` / `toTileView()`. |
| `src/core/store.ts` | Tiny observable store used by the app shell. |
| `src/render/renderer.ts` | `MapRenderer`: canvas terrain painting, camera (pan/zoom/touch), hover/selection, resize, RAF loop. |
| `src/render/patterns.ts` | Terrain texture: ocean gradients, surf, sand grain, forest, cane rows, building blocks. |
| `src/render/layers.ts` | Overlays: hex grid, yields icons, route linework, resources, city banners/borders, labels. |
| `src/render/minimap.ts` | Minimap with viewport rectangle and click-to-focus. |
| `src/ui/*` | DOM panels: top bar, left sidebar (layers/legend/settlements/stats), right sidebar (tile inspector), sources panel, settings, status bar. |
| `src/data/sources/*` | Live data adapters + registry (`index.ts`, `refreshAll`). |
| `src/app.ts` | Application shell: paints the layout, loads the world, mounts renderer/UI, wires the store, refreshes sources. |
| `src/main.ts` | Entry point; boots `src/app.ts`. |
| `src/styles/*` | `base.css` design tokens/reset, `app.css` shell layout, `ui.css` Civ panel styling. |
| `tests/` | Vitest unit suites (Node environment, no network). |
| `tools/screenshot.mjs` | Playwright visual/console/perf QA harness. |

### The hex grid

Pointy-top hexes with **odd-row offset** coordinates (the Civ V/VI layout),
circumradius ≈ **130 m**. World coordinates are local metres with `+x` east and
`+y` south, so the renderer can paint without another transform. `src/core/geo.ts`
converts real lat/lon into that frame; `src/core/hex.ts` owns everything else.

## Data attribution

- **Map data © OpenStreetMap contributors**, licensed under the
  [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  The bundle in `public/data/` is derived from the OSM API and must remain
  attributed; the UI keeps an attribution link visible in the status bar.
- **Weather & marine data:** [Open-Meteo](https://open-meteo.com/), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). No API key.
- **Sample property listings are fictional** and generated for demonstration
  only. They are not real listings, prices or addresses and must not be used for
  any property decision.
- **Google Maps / Street View links** are plain deep links. No Google API key is
  bundled; you can enter your own in Settings for keyed embed URLs.
- Terrain colours and yield rules are inspired by Civilization V/VI but this is
  an unaffiliated fan project — not a Firaxis product and not endorsed by them.

## Adding a live data source

The sources panel renders **whatever is registered**; a new feed is one file plus
one registry line. Adapters are plain objects implementing
`DataSourceAdapter<T>` from `src/core/types.ts`:

```ts
import type { DataSourceAdapter, SourceContext, SourceResult } from '../../core/types.ts';

interface TideData {
  rows: Array<{ label: string; value: string; hint?: string }>;
}

export const tides: DataSourceAdapter<TideData> = {
  id: 'tides',
  name: 'Tide times',
  description: 'High/low tide for Park Rynie from a public tide service.',
  kind: 'live',                  // 'live' | 'sample' | 'link'
  attribution: 'Tide data © Example Provider (CC BY 4.0)',
  requiresKey: 'tideApiKey',     // optional: shows an "add key" affordance in Settings
  async fetch(ctx: SourceContext): Promise<SourceResult<TideData>> {
    const res = await fetch(`https://api.example.com/tides?lat=${ctx.center.lat}&lon=${ctx.center.lon}`);
    if (!res.ok) throw new Error(`tide service returned ${res.status}`);
    const json = await res.json();
    return {
      data: { rows: [{ label: 'Next high', value: json.nextHigh, hint: 'SAST' }] },
      attribution: 'Tide data © Example Provider (CC BY 4.0)',
      fetchedAt: new Date().toISOString(),
      note: 'Times are for the Park Rynie pier.',
    };
  },
};
```

Then register it in `src/data/sources/index.ts`:

```ts
import { tides } from './tides.ts';

export function getAdapters(): DataSourceAdapter[] {
  return [weather, marine, listings, mapsLinks, tides];
}
```

That is all the panel needs. Rules of the road:

1. **Never throw out of the registry.** `refreshAll()` isolates failures and
   produces an `error` snapshot, but adapters should still handle their own
   degradation (return a `note`, not a crash).
2. **Always set `attribution`.** It is rendered on the card and is a licence
   obligation for most upstreams.
3. **Respect the `kind`.** `live` = real network data; `sample` = committed demo
   data (must say so in the name/note); `link` = pure URL construction (used for
   Google Maps/Street View, refreshed when the selection changes).
4. **No secrets in the bundle.** Key-requiring sources declare `requiresKey` and
   read the key from `ctx.settings` (persisted in `localStorage` only).
5. **Cache politely.** `src/app.ts` refreshes all sources every 10 minutes and on
   tab focus; tile-dependent link sources refresh on selection. Do not add your
   own tight polling loop.
6. **Keep it typed.** Add the payload interface next to the adapter and use
   `SourceResult<YourPayload>`.

## Roadmap

- **Real property feeds** — replace the demo listings adapter with a licensed
  South African property portal feed (or a user-supplied endpoint), keeping the
  same `listings` contract.
- **Google Maps / Street View API keys** — keyed Static Maps / Street View
  embeds inside the inspector, using the key already stored in Settings.
- **Tides** — high/low tide and swell windows from a public tide API; combine
  with the marine card.
- **Load-shedding schedule** — Eskom/published schedule for the uMdoni area as
  another one-file adapter.
- **Elevation & bathymetry** — SRTM/DEM sampling for true hills and reef depth
  (the types already carry optional `elevationM`).
- **Population from census** — swap the Civ-style built-up-area estimate for
  Stats SA small-area data.
- **Historical map layers** — pre-1994 aerial imagery or railway-era overlays.
- **Shareable views** — encode camera + selection in the URL hash.
- **Offline PWA** — service worker around the committed bundle.
- **Accessibility** — full keyboard hex navigation, screen-reader tile
  summaries, reduced-motion camera.

## Limitations & honesty notes

- **OSM building coverage is sparse** in this rural stretch. Urban density is
  supplemented by residential landuse and street density; tiles labelled
  *Town*/*Suburb* are an inference, not a survey.
- **Population is a Civ-style estimate**, derived from mapped built-up area —
  it is **not census data** and the UI labels it as an estimate.
- **Yields are game flavour.** Food/production/gold are Civ-inspired rules, not
  an economic model of the town.
- **The demo listings are fictional.** No real prices, addresses or availability.
- **Live feeds depend on third parties.** Weather/marine cards show an error
  state when Open-Meteo is unreachable; the map itself keeps working.
- **One map window.** The playable area is ~9 km × 9 km around Park Rynie;
  outside it the committed extract is pruned.
- **Not affiliated with Firaxis/2K.** Civilization is a trademark of its owners;
  this is a non-commercial fan reimagining of a real place.

## Licence

Code in this repository is provided for the project's own use. Map data remains
© OpenStreetMap contributors under ODbL 1.0; weather/marine data remains under
Open-Meteo's CC BY 4.0 terms. See [Data attribution](#data-attribution).
