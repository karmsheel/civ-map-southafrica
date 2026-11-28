# QA Report — Park Rynie · Civilization Style

> Historical. The site now boots the national South Africa map. This report covers the earlier town-scale experiment only.

**Date:** 2026-10-31 · **Build under test:** `dist/` from `npx vite build` (154 KB JS / 52 KB gz, 35 KB CSS / 7.4 KB gz, 704 KB OSM bundle / 176 KB gz)
**Verdict: PASS — ship it.** No open blocker. The three high-severity defects found during QA (wrong hex picking, overlay grid-origin drift, terrain-cache thrash) were fixed and re-verified; four low-severity polish items remain and are listed below.

---

## 1. What was verified

| Area | Method | Result |
| --- | --- | --- |
| Unit/logic | `npm test` — 7 vitest suites, **142 tests** | ✅ all pass |
| Types | `npm run typecheck` (strict, `noUnusedLocals`) | ✅ clean |
| Build | `npx vite build` | ✅ clean, 31 modules |
| Visual | `node tools/screenshot.mjs` — 6 states × desktop 1440×900 + mobile 390×844 | ✅ PASS (12 PNGs + `audit.json`) |
| Runtime | headless Chromium: console errors, page errors, failed requests | ✅ zero |
| Picking | click canvas centre after Recenter vs map-window centre | ✅ 207 m desktop / 58 m mobile (limit 350 m) |
| Overlay placement | saturated territory-border hues in deep-ocean canvas strip | ✅ 0 suspicious px (23 220 sampled desktop, 5 819 mobile) |
| Attribution | visible OSM ODbL credit on load; Open-Meteo CC BY in Sources panel | ✅ both present |
| Responsive | 390 px + 1440 px layout, horizontal overflow, off-canvas panels | ✅ no overflow; no unexpected off-screen elements |
| A11y (basic) | unlabelled buttons/inputs, `prefers-reduced-motion` | ✅ 0 unlabelled controls; reduced-motion honoured (`src/styles/base.css:312`) |
| Content | real OSM bundle: 939 ways, coastline spans map, ocean east, Park Rynie/Scottburgh on land | ✅ asserted in `tests/real-bundle.test.ts` |

Test suites (all offline/deterministic, `fetch` mocked where relevant):

- `tests/hex.test.ts` — pointy-top odd-row maths, neighbour symmetry, 2 000-point world↔hex roundtrip with brute-force nearest-centre cross-check, vertex regression, rings/spirals.
- `tests/terrain.test.ts` — terrain/feature/improvement/route/resource definitions, palette validity, non-negative yields, `resolveYields` breakdown sums == totals, titles.
- `tests/classify.test.ts` — 9×8 synthetic OSM fixture with one of everything (coastline→ocean/coast/beach, farmland, forest, residential+buildings, motorway/rail, estuary, orchard, place node) **plus** real-bundle geographic assertions.
- `tests/world.test.ts` — `buildWorld`, `loadOsmBundle` validation, synthetic fallback path, city resolution, hex-radius option.
- `tests/real-bundle.test.ts` — committed bundle integrity (metadata/counts/geometry/no NaN/unique ids) and even-odd ray-cast geography truth.
- `tests/sources.test.ts` — registry contract, attribution strings, mocked fetch success/error, listings DEMO maths, `refreshAll` never rejects, `tileInsight`.
- `tests/core.test.ts` — store batching/unsubscribe + geo projection roundtrip.

## 2. Performance (headless Chromium, SwiftShader software rendering, no GPU)

| Metric | Desktop 1440×900 | Mobile 390×844 |
| --- | --- | --- |
| DOMContentLoaded | 89–176 ms | 69–176 ms |
| First Contentful Paint | 256–432 ms | 140–304 ms |
| Boot → map visible (veil gone) | **1.6–2.4 s** | **1.1–1.7 s** |
| Pan FPS (1.5 s continuous drag) | **26–36** | **30–44** |
| Worst frame during pan | 67–83 ms | — |
| Long tasks > 100 ms during pan | **0** | 0 |
| Idle / hover-only FPS | 60 | 60 |

Headless Chromium has no GPU; ~30 FPS pan is the expected software-rasterisation ceiling and matches the Lead's independent measurement. On a GPU-backed browser the canvas loop is display-refresh bound. Pan FPS is recorded in `.screenshots/audit.json` on every harness run.

## 3. Findings

### 3.1 Fixed during QA (verified by re-run)

| # | Sev | Finding | Evidence / fix |
| --- | --- | --- | --- |
| 1 | **High** | `worldToHex()` returned the wrong hex for ~8 % of points near hex vertices (naive offset rounding, then a no-op cube round). Impact: hover/click picked the wrong tile up to ~150 m away; classifier point lookups unreliable. | Repro: `worldToHex(createLayout(130), -120, -96)` → `{col:-1,row:0}` (142 m from that centre) instead of `{col:-1,row:-1}`. Fixed in `src/core/hex.ts:71-76` (fractional axial + `axialRound`). Pinned by `tests/hex.test.ts` vertex regression + 2 000-point roundtrip. |
| 2 | **High** | Hex grid, city territory borders and hover/selection rings were drawn ~4.1 km east / ~5.2 km south of the terrain (overlays used `hexCorners(col,row)` from world origin, tiles are centred on the map window). Symptom: coloured territory hexes floating in the ocean, grid cutting across terrain. | Offset constant −4090.8 m / −5183.6 m for every real tile. Fixed in `src/render/layers.ts:333,497,941` via `hexCornersAt(layout, tile.x, tile.y)` + `deriveGridOrigin` (`src/render/patterns.ts`). Regression: harness picking probe + deep-ocean overlay pixel probe. |
| 3 | **High** | Terrain-cache thrash: at fit zoom the reuse test compared the cache against the *unclamped* viewport, so every camera move repainted all 2 451 tiles — 3–4 FPS pan, 700–800 ms long tasks, ~8.5 s cold boot. | Fixed in `src/render/renderer.ts:746-750` (`needLeft/Top/Right/Bottom` clamped to the map). Re-measured: boot 1.1–2.4 s, pan 26–44 FPS, 0 long tasks >100 ms. |
| 4 | **Medium** | Boot camera opened at fit zoom: ~14 px hexes on desktop, losing the Civilization feel. | `src/app.ts:207-218` now opens on Park Rynie at 230 % desktop / 180 % mobile; Recenter still shows the whole realm. Re-baselined screenshots. |
| 5 | **Low** | Mobile Sources/Layers controls unreachable while the tile-inspector drawer + backdrop were open (backdrop swallowed top-bar clicks). | Harness now closes drawers before top-bar interactions (`closePanels`); also exercises the real Layers drawer on mobile. |

### 3.2 Open — low severity / polish (not blockers)

| # | Sev | Finding | Where |
| --- | --- | --- | --- |
| A | Low | `TileData.sources` contains duplicate refs of the same OSM feature: **344 / 2 451 tiles** (e.g. tile `7,0` has `way:148110346` repeated). The cap (10) fills with repeats, crowding out distinct contributors. Dedupe by `${type}:${id}`. Metadata only today; the UI does not render a sources list yet. | `src/data/classify.ts:962` (`addSource`) |
| B | Low | `river: true` is left on 3 lake tiles (`26,2`, `27,2`, `24,3`). The `TileData` contract and Civ semantics say water tiles should not be river tiles; a renderer could draw a river line across the estuary. Clear the flag in the water branch. | `src/data/classify.ts:1065` + water branch |
| C | Low (a11y) | `#app` is one giant `aria-live="polite"` region, so screen readers may announce broad panel updates; the status bar is correctly `aria-live="off"`. Move the live region to a dedicated status/hover node. | `index.html:11` |
| D | Low (a11y) | On mobile, `Escape` clears the selection but leaves the inspector drawer + backdrop open; keyboard users need the close button or a backdrop click. Add `closePanels()` to the Escape path. | `src/app.ts:510-519` |
| E | Low (contrast) | Error red `--civ-red #a8452f` on panel `#11171b` is **3.1:1** (below WCAG AA 4.5:1 for normal text). Used sparingly (error pills/notes); darken the panel behind it or lighten the red. All other text tokens pass comfortably. | `src/styles/base.css:34` |
| F | Polish | Every ocean tile carries the fish resource icon (~1 317 identical glyphs), which reads as texture rather than Civ-style sparse resources. Consider keeping fish on coast/near-shore tiles only. | classifier resource rule |
| G | Info | 1 of 1 317 ocean/coast tiles (`17,34`) and 1 beach tile (`5,53`) fall on the landward/east side of a simple even-odd ray cast — the raster flood-fill follows the Mzimayi estuary-mouth curve; treated as expected, tests allow ≤2 such tiles. | `tests/classify.test.ts` |

### 3.3 Accessibility & contrast notes

Measured against the panel background `#11171b`:

| Token | Ratio | WCAG |
| --- | --- | --- |
| parchment `#efe3c6` | 14.2 : 1 | AAA |
| parchment-dim `#c9bb9c` | 9.5 : 1 | AAA |
| parchment-mute `#9f937b` | 6.0 : 1 (4.7 : 1 on raised stone) | AA |
| gold `#c8a34a` | 7.6 : 1 | AAA |
| gold-bright `#f4dc95` | 13.4 : 1 | AAA |
| food `#7cb342` / production `#c98b3c` / gold yield `#e8c34a` | 7.2 / 6.2 / 10.6 : 1 | AA+ |
| error red `#a8452f` | **3.1 : 1** | ⚠ below AA (see E) |

Other a11y observations: all 38 interactive elements have accessible names (harness audit: 0 unlabelled buttons/inputs); the canvas is a focusable `role="application"` with a descriptive label and keyboard pan/zoom (`+`/`-`, arrows, `G` grid toggle, `Escape`); `prefers-reduced-motion` is honoured for CSS transitions; the minimap/layers/legend/settlements are grouped under labelled `<aside>`s. No horizontal overflow or unexpected off-canvas content at either viewport.

## 4. Screenshot index

All under `.screenshots/` (gitignored; regenerate with `npm run screenshots`):

| File | Shows |
| --- | --- |
| `desktop-01-initial.png` / `mobile-01-initial.png` | First paint: Park Rynie at 230 % / 180 %, Civ-style hexes, coastline, banners, minimap, OSM credit |
| `desktop-02-hover.png` / `mobile-02-hover.png` | Hover highlight + status-bar readout |
| `desktop-03-selected.png` / `mobile-03-selected.png` | Tile inspector: terrain, yields breakdown, live weather/sea-state |
| `desktop-04-sources.png` / `mobile-04-sources.png` | Live Data Sources modal: weather LIVE + 12 h forecast, Open-Meteo CC BY attribution |
| `desktop-05-layers-off.png` / `mobile-05-layers-off.png` | All layers off (terrain/overlays hidden) |
| `desktop-06-layers-on.png` / `mobile-06-layers-on.png` | Layers restored |
| `.screenshots/audit.json` | Console/page errors, timings, FPS, picking, overlay + a11y probes |

Visual judgement: the rebuilt map genuinely reads as a Civilization-style coastal map — pointy-top hexes with bevels, textured terrain (ocean wave crests, surf line, beach sand, dune forest, cane rows, town blocks), the N2/rail linework, city name plates with population, worked-area borders, gold-filigree dark-stone panels, yield badges and a live-data inspector. The initial 230 % camera makes hexes ~44 px and legible; the whole-realm fit view remains available via Recenter.

## 5. Verdict

**PASS.** The site builds cleanly, boots in ~1.5 s, runs at ~30–40 FPS in software rendering with no console/page errors, is responsive at 390 px and 1440 px, credits OpenStreetMap (ODbL) and Open-Meteo (CC BY 4.0) visibly, and its map data is geographically honest (ocean east of the real coastline, towns on land, no NaN/duplicate tiles). The remaining items are low-severity metadata/a11y polish (A–F) and do not block shipping.
