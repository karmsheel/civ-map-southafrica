/**
 * South Africa as a strategy-game map.
 * Facts are loaded as-is. Hex size and yields are applied here, afterwards.
 */

import './sa.css';
import type { Facts } from '../facts/types.ts';
import { ensureFullFacts, isFullGrid, loadFacts } from '../facts/load.ts';
import { RULE_NOTES, TERRAIN } from '../overlay/rules.ts';
import {
  PAINT_MAX_LAND,
  STUDY_SIZES_KM,
  reportResolution,
  type ResolutionReport,
} from '../overlay/study.ts';
import { formatPop, formatZar, translate, type GameCity, type GameTile, type GameWorld } from '../overlay/translate.ts';
import { LENSES, MapView } from './render.ts';

const SIZES = [25, 10, 5] as const;

export async function boot(root: HTMLElement): Promise<void> {
  root.innerHTML = '';
  root.append(shell());
  const bootEl = root.querySelector<HTMLElement>('#boot')!;
  const status = root.querySelector<HTMLElement>('#boot-status')!;
  try {
    const initial = sizeFromHash();
    status.textContent = 'Loading the fact store…';
    const facts = await loadFacts(undefined, { detail: initial === 25 ? 'coarse' : 'full' });
    status.textContent = `Translating onto ${initial} km hexes…`;
    let world = translate(facts, initial);
    if (world.landTiles > PAINT_MAX_LAND) {
      world = translate(facts, 25);
    }
    mount(root, facts, world);
    bootEl.remove();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    bootEl.querySelector('p')!.textContent =
      'The fact store is missing or unreadable. From the repo: python3 scripts/ingest/build_facts.py';
  }
}

function sizeFromHash(): number {
  const n = Number(location.hash.replace('#', ''));
  return SIZES.includes(n as (typeof SIZES)[number]) ? n : 25;
}

function shell(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'shell';
  el.innerHTML = `
    <header class="topbar">
      <div class="brand"><h1>South Africa</h1><span>Civ map</span></div>
      <div class="yields" id="yields"></div>
      <div class="spacer"></div>
      <div class="search">
        <input id="search" type="search" placeholder="Search cities" aria-label="Search cities" />
        <div class="search-results" id="search-results" hidden></div>
      </div>
      <div class="res-switch" id="res" role="group" aria-label="Hex size"></div>
      <div class="top-actions">
        <button class="text" id="fit" type="button">Fit</button>
        <button class="text" id="study-btn" type="button">Resolution</button>
        <button class="text" id="sources-btn" type="button">Sources</button>
      </div>
    </header>
    <div class="map-stage">
      <canvas id="map" aria-label="Hex map of South Africa. Drag to pan, scroll to zoom, click a hex."></canvas>
      <div class="dock" id="lenses" role="toolbar" aria-label="Map lenses"></div>
      <aside class="panel left" id="study" hidden aria-label="Resolution study"></aside>
      <aside class="panel right" id="inspector" hidden aria-label="Selected hex"></aside>
    </div>
    <footer class="status" id="status"></footer>
    <div class="boot" id="boot">
      <div class="boot-card">
        <h1>South Africa</h1>
        <p>Facts first. The game language is applied after.</p>
        <p id="boot-status">Surveying the land…</p>
      </div>
    </div>
  `;
  return el;
}

function mount(root: HTMLElement, initialFacts: Facts, initial: GameWorld): void {
  const canvas = root.querySelector<HTMLCanvasElement>('#map')!;
  const yields = root.querySelector<HTMLElement>('#yields')!;
  const status = root.querySelector<HTMLElement>('#status')!;
  const inspector = root.querySelector<HTMLElement>('#inspector')!;
  const study = root.querySelector<HTMLElement>('#study')!;
  const lenses = root.querySelector<HTMLElement>('#lenses')!;
  const res = root.querySelector<HTMLElement>('#res')!;
  let facts = initialFacts;
  let world = initial;
  let reports: ResolutionReport[] = [];
  let studyStarted = false;
  let fullFactsPromise: Promise<Facts> | null = null;
  let switchSeq = 0;

  const requireFullFacts = async (): Promise<Facts> => {
    if (isFullGrid(facts)) return facts;
    if (!fullFactsPromise) {
      status.textContent = 'Loading full 0.01° elevation grid…';
      fullFactsPromise = ensureFullFacts(facts)
        .then((full) => {
          facts = full;
          return full;
        })
        .catch((err) => {
          fullFactsPromise = null;
          throw err;
        });
    }
    return fullFactsPromise;
  };

  const view = new MapView(canvas, world, {
    onHover: (tile) => {
      status.textContent = tile
        ? hoverLine(tile, facts)
        : creditLine(facts);
    },
    onSelect: (tile) => showInspector(inspector, tile, world, facts),
  });

  const paintChrome = () => {
    yields.innerHTML = yieldLine(world);
    status.textContent = creditLine(facts);
    showInspector(inspector, null, world, facts);
    for (const btn of res.querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', btn.dataset.size === String(world.spacingKm) ? 'true' : 'false');
    }
  };

  for (const lens of LENSES) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.type = 'button';
    btn.textContent = lens.name;
    btn.title = lens.hint;
    btn.setAttribute('aria-pressed', lens.id === 'terrain' ? 'true' : 'false');
    btn.addEventListener('click', () => {
      view.setLens(lens.id);
      for (const other of lenses.querySelectorAll('button')) other.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-pressed', 'true');
    });
    lenses.append(btn);
  }

  for (const size of SIZES) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.type = 'button';
    btn.dataset.size = String(size);
    btn.textContent = `${size} km`;
    btn.addEventListener('click', () => {
      if (size === world.spacingKm) return;
      const seq = ++switchSeq;
      void (async () => {
        try {
          const activeFacts = size < 25 ? await requireFullFacts() : facts;
          if (seq !== switchSeq) return;
          status.textContent = `Translating onto ${size} km hexes…`;
          world = translate(activeFacts, size);
          location.hash = String(size);
          view.setWorld(world);
          paintChrome();
          if (reports.length > 0 && isFullGrid(activeFacts)) {
            reports = reports.map((r) => (r.spacingKm === size ? reportResolution(activeFacts, size, world) : r));
            renderStudy(study, reports, activeFacts);
          }
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : String(error);
        }
      })();
    });
    res.append(btn);
  }

  root.querySelector('#fit')!.addEventListener('click', () => {
    view.fit();
    view.resize();
  });
  root.querySelector('#study-btn')!.addEventListener('click', () => {
    study.hidden = !study.hidden;
    study.classList.toggle('open', !study.hidden);
    if (!study.hidden && !studyStarted) {
      studyStarted = true;
      study.innerHTML = '<h2>Resolution</h2><p>Measuring the same facts at 25, 10, 5, 2 and 1 km…</p>';
      const wasFull = isFullGrid(facts);
      void requireFullFacts()
        .then((full) => {
          const painted =
            wasFull
              ? world
              : world.spacingKm === 25
                ? translate(full, 25)
                : world;
          scheduleStudy(full, painted, (next) => {
            reports = next;
            renderStudy(study, reports, full);
          });
        })
        .catch((error) => {
          studyStarted = false;
          study.innerHTML = `<h2>Resolution</h2><p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`;
        });
    }
  });
  root.querySelector('#sources-btn')!.addEventListener('click', () => openSources(root, facts));

  const search = root.querySelector<HTMLInputElement>('#search')!;
  const results = root.querySelector<HTMLElement>('#search-results')!;
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    results.innerHTML = '';
    if (q.length < 2) {
      results.hidden = true;
      return;
    }
    const hits = world.cities.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 8);
    results.hidden = hits.length === 0;
    for (const city of hits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${city.name} · ${formatPop(city.bannerPop)}`;
      btn.addEventListener('click', () => {
        view.selectCity(city);
        search.value = city.name;
        results.hidden = true;
        showInspector(inspector, world.byKey.get(city.hexKey) ?? null, world, facts, city);
      });
      results.append(btn);
    }
  });

  paintChrome();
}

function scheduleStudy(facts: Facts, currentWorld: GameWorld | undefined, onUpdate: (reports: ResolutionReport[]) => void): void {
  const sizes = [...STUDY_SIZES_KM];
  const reports: ResolutionReport[] = [];
  const step = () => {
    const size = sizes.shift();
    if (size == null) {
      onUpdate(reports);
      return;
    }
    const painted = currentWorld && size === currentWorld.spacingKm ? currentWorld : undefined;
    reports.push(reportResolution(facts, size, painted));
    onUpdate(reports);
    setTimeout(step, 16);
  };
  setTimeout(step, 16);
}

function yieldLine(world: GameWorld): string {
  let food = 0;
  let prod = 0;
  let gold = 0;
  for (const tile of world.tiles) {
    food += tile.yields.food;
    prod += tile.yields.production;
    gold += tile.yields.gold;
  }
  return `<span class="food" title="Game points, not tonnes"><b>${food}</b> food</span>
    <span class="prod" title="Game points"><b>${prod}</b> prod</span>
    <span class="gold" title="Game pips. The rand figure is the real provincial total."><b>${gold}</b> gold</span>
    <span title="Sum of Stats SA provincial GDP, 2023">${formatZar(world.gdpZar)}</span>
    <span title="Census 2022, spread across land hexes">${formatPop(world.population)}</span>`;
}

function creditLine(facts: Facts): string {
  return `${facts.country.name} · ${facts.grid.stepDeg}° elevation facts · ${facts.sources.length} sources · map data © OpenStreetMap, Stats SA, geoBoundaries, GeoNames, WRI, OurAirports, Open-Meteo`;
}

function hoverLine(tile: GameTile, facts: Facts): string {
  const province = facts.provinces.find((p) => p.id === tile.provinceId);
  const where = province?.name ?? facts.neighbours.find((n) => n.id === tile.neighbourId)?.name ?? 'Ocean';
  return `${TERRAIN[tile.terrain].name} · ${where} · ${Math.round(tile.lat * 100) / 100}, ${Math.round(tile.lon * 100) / 100} · ${tile.elevM} m`;
}

function showInspector(
  host: HTMLElement,
  tile: GameTile | null,
  world: GameWorld,
  facts: Facts,
  city?: GameCity,
): void {
  if (!tile) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  const found = city ?? world.cities.find((c) => c.hexKey === tile.key);
  const province = facts.provinces.find((p) => p.id === tile.provinceId);
  const district = facts.districts.find((d) => d.id === tile.districtId);
  host.hidden = false;
  host.innerHTML = `
    <h2>${found ? found.name : TERRAIN[tile.terrain].name}</h2>
    <p>${[province?.name, district?.name, found?.district?.name].filter(Boolean).join(' · ') || TERRAIN[tile.terrain].reading}</p>
    ${found?.district ? `<p><strong>${found.district.name}.</strong> ${found.district.why}</p>` : ''}
    ${found && found.alsoHere.length ? `<p class="muted">Same hex: ${found.alsoHere.join(', ')}</p>` : ''}
    <h3>Facts in this hex</h3>
    <div class="line"><span>Elevation</span><span>${tile.elevM} m</span></div>
    <div class="line"><span>Relief inside the hex</span><span>${tile.reliefM} m</span></div>
    <div class="line"><span>Rain</span><span>${tile.rainMm == null ? 'no sample' : `${tile.rainMm} mm/year`}</span></div>
    <div class="line"><span>People</span><span>${formatPop(tile.population)}</span></div>
    <div class="line"><span>Allocated GDP</span><span>${formatZar(tile.gdpZar)}</span></div>
    <p class="muted">${RULE_NOTES.population}</p>
    <h3>Game reading</h3>
    <div class="line"><span>Food / prod / gold</span><span>${tile.yields.food} / ${tile.yields.production} / ${tile.yields.gold}</span></div>
    ${tile.breakdown
      .map(
        (line) =>
          `<div class="line"><span>${escapeHtml(line.label)} +${line.yields.food}/${line.yields.production}/${line.yields.gold}</span></div>
           ${line.note ? `<p class="muted">${escapeHtml(line.note)}</p>` : ''}`,
      )
      .join('')}
    <p class="muted">${RULE_NOTES.food}</p>
    <p class="muted">${world.spacingKm} km hexes. ${TERRAIN[tile.terrain].reading}</p>
  `;
}

function renderStudy(host: HTMLElement, reports: ResolutionReport[], facts: Facts): void {
  const rows = reports
    .map((r) => {
      const split = r.pairs.filter((p) => p.sameHex).map((p) => `${p.a}/${p.b}`);
      return `<tr>
        <td>${r.spacingKm}</td>
        <td>${r.painted ? 'painted' : 'counted'}</td>
        <td>${r.landHexes.toLocaleString('en-ZA')}</td>
        <td>${r.sharedCityHexes}</td>
        <td>${r.airports}</td>
        <td>${r.samplesAcross.toFixed(1)}</td>
        <td>${split.slice(0, 2).join(', ') || '—'}</td>
      </tr>`;
    })
    .join('');
  const notes = (reports.find((r) => r.spacingKm === 25) ?? reports[reports.length - 1])?.notes ?? [];
  const fine = reports.find((r) => r.spacingKm === 1);
  const pairNote = pairNarrative(reports);
  host.innerHTML = `
    <h2>Same facts, finer hexes</h2>
    <p>Ingestion does not know the hex size. These rows are one translation pass each. Painted sizes are 25, 10 and 5 km. 2 km and 1 km are counted, not drawn — a tile object per land hex would pass ${PAINT_MAX_LAND.toLocaleString('en-ZA')}.</p>
    ${pairNote ? `<p>${pairNote}</p>` : ''}
    <table>
      <thead><tr><th>km</th><th></th><th>land</th><th>shared</th><th>airports</th><th>samples</th><th>still together</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${fine ? `<p>At 1 km the same rules produce ${fine.landHexes.toLocaleString('en-ZA')} land hexes. That is counted, not drawn.</p>` : ''}
    ${notes.map((n) => `<p>${n}</p>`).join('')}
    <p class="muted">Elevation grain ${facts.grid.stepDeg}°. Rain grain ${facts.climate?.stepDeg ?? '—'}°. Metro population is one census figure per metro.</p>
  `;
}

function pairNarrative(reports: ResolutionReport[]): string {
  const coarse = reports.find((r) => r.spacingKm === 25);
  const fine = reports.find((r) => r.spacingKm === 10);
  if (!coarse) return '';
  const split = fine
    ? coarse.pairs.filter((p) => p.sameHex && fine.pairs.some((q) => q.a === p.a && q.b === p.b && !q.sameHex))
    : [];
  if (split.length) {
    return `These share a hex at 25 km and split at 10 km: ${split.map((p) => `${p.a} and ${p.b} (${p.km.toFixed(0)} km)`).join('; ')}.`;
  }
  if (coarse.sharedExamples.length) {
    return `At 25 km, ${coarse.sharedCityHexes} hexes hold more than one city. For example: ${coarse.sharedExamples.slice(0, 3).join('; ')}.`;
  }
  return 'No two banner cities share a 25 km hex.';
}

function openSources(root: HTMLElement, facts: Facts): void {
  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.innerHTML = `
    <div class="modal-card" role="dialog" aria-label="Sources">
      <h2>Where the facts come from</h2>
      <p>The ingest step writes these records and stops. Terrain names, yields and districts are a later translation — they are not in the fact store.</p>
      ${facts.sources
        .map(
          (s) => `<div class="source">
            <strong>${escapeHtml(s.title)}</strong>
            <div class="muted">${escapeHtml(s.publisher)} · ${escapeHtml(s.licence)}</div>
            <div><a href="${escapeHtml(s.url)}" target="_blank" rel="noreferrer">${escapeHtml(s.url)}</a></div>
            ${s.note ? `<p>${escapeHtml(s.note)}</p>` : ''}
          </div>`,
        )
        .join('')}
      <p><button class="text" type="button" id="close-sources">Close</button></p>
    </div>
  `;
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) modal.remove();
  });
  modal.querySelector('#close-sources')!.addEventListener('click', () => modal.remove());
  root.append(modal);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
