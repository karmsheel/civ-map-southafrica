#!/usr/bin/env node
/**
 * Park Rynie — visual QA harness
 * ==============================
 *
 * Drives the built app in headless Chromium with playwright-core and captures a
 * repeatable set of screenshots for desktop (1440×900) and mobile (390×844):
 *
 *   01-initial        first painted map, boot veil gone
 *   02-hover          pointer resting on a hex (hover state / cursor readout)
 *   03-selected       a hex clicked, tile inspector populated
 *   04-sources        live-data Sources panel open
 *   05-layers-off     every layer unchecked
 *   06-layers-on      every layer restored
 *
 * It also records console errors, page errors, failed requests, load timings,
 * an approximate pan FPS, a canvas-content check (not a blank canvas) and a
 * couple of cheap responsive/overflow probes into `.screenshots/audit.json`.
 *
 * The process exits non-zero if the app fails to boot, the canvas is blank or
 * any console/page error is observed — so it can be used as a smoke gate.
 *
 * Usage:
 *   node tools/screenshot.mjs                  # build if stale, serve dist, capture
 *   node tools/screenshot.mjs --base-url http://127.0.0.1:4173
 *   node tools/screenshot.mjs --no-build       # reuse existing dist/
 *   node tools/screenshot.mjs --port 4175      # static-server port (default 4175)
 *   node tools/screenshot.mjs --headed         # show the browser (debugging)
 *
 * Output: `.screenshots/*.png` and `.screenshots/audit.json` (gitignored).
 * No server is left running and no browser process survives the run.
 */

import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');
const OUT_DIR = resolve(ROOT, '.screenshots');
const DEFAULT_PORT = 4175;
const DEFAULT_CHROME = '/root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome';
const BASE_URL_TIMEOUT_MS = 60_000;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const baseUrlOpt = opt('base-url', null);
const port = Number(opt('port', DEFAULT_PORT));
const chromePath = opt('chrome', DEFAULT_CHROME);
const headed = flag('headed');
const shouldBuild = !flag('no-build') && !baseUrlOpt;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/* ------------------------------------------------------------------ *
 * Build
 * ------------------------------------------------------------------ */

async function newestMtime(dir) {
  let newest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, await newestMtime(p));
    else newest = Math.max(newest, (await stat(p)).mtimeMs);
  }
  return newest;
}

async function needsBuild() {
  const index = join(DIST, 'index.html');
  if (!existsSync(index)) return true;
  const builtAt = (await stat(index)).mtimeMs;
  const sources = [join(ROOT, 'index.html'), join(ROOT, 'vite.config.ts')];
  const newestSrc = await newestMtime(join(ROOT, 'src'));
  const newestPublic = existsSync(join(ROOT, 'public')) ? await newestMtime(join(ROOT, 'public')) : 0;
  const newestInput = Math.max(
    newestSrc,
    newestPublic,
    ...(await Promise.all(
      sources.filter((p) => existsSync(p)).map(async (p) => (await stat(p)).mtimeMs),
    )),
  );
  return newestInput > builtAt;
}

function runBuild() {
  return new Promise((resolvePromise, reject) => {
    console.log('[qa] building app (npx vite build)…');
    const child = spawn('npx', ['vite', 'build'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`vite build failed with exit code ${code}`));
    });
  });
}

/* ------------------------------------------------------------------ *
 * Static server (in-process, closed in finally)
 * ------------------------------------------------------------------ */

function startStaticServer(rootDir, wantedPort) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        let pathname = decodeURIComponent(url.pathname);
        if (pathname.endsWith('/')) pathname += 'index.html';
        const filePath = normalize(join(rootDir, pathname));
        // Prevent path traversal outside dist/.
        if (!filePath.startsWith(rootDir + sep) && filePath !== rootDir) {
          res.writeHead(403).end('forbidden');
          return;
        }
        let target = filePath;
        if (!existsSync(target)) {
          // SPA fallback for client-side routes.
          target = join(rootDir, 'index.html');
          if (!existsSync(target)) {
            res.writeHead(404).end('not found');
            return;
          }
        }
        const info = await stat(target);
        if (info.isDirectory()) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, {
          'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        });
        createReadStream(target).pipe(res);
      } catch (error) {
        res.writeHead(500).end(String(error));
      }
    });
    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `port ${wantedPort} is already in use — is a preview server running? ` +
              `Pass --port <n> or --base-url <url>.`,
          ),
        );
      } else {
        reject(error);
      }
    });
    server.listen(wantedPort, '127.0.0.1', () => {
      const { port: actualPort } = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${actualPort}/`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/* ------------------------------------------------------------------ *
 * Page helpers
 * ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForBoot(page) {
  // The shell paints a boot veil and only hides it after the first terrain
  // frame; a fatal boot error leaves the veil up with .is-error.
  await page.waitForFunction(
    () => {
      const boot = document.querySelector('#boot-screen');
      if (!boot) return true; // different shell — do not block
      if (boot.classList.contains('is-error')) return 'error';
      return boot.classList.contains('is-hidden');
    },
    undefined,
    { timeout: BASE_URL_TIMEOUT_MS, polling: 100 },
  );
  const failed = await page.evaluate(() => {
    const boot = document.querySelector('#boot-screen');
    if (!boot) return null;
    if (!boot.classList.contains('is-error')) return null;
    return boot.textContent?.trim() ?? 'unknown boot error';
  });
  if (failed) throw new Error(`app boot failed: ${failed}`);
}

async function canvasStats(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#map-canvas');
    if (!canvas) return { found: false };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { found: true, drawn: false, reason: 'no 2d context' };
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return { found: true, drawn: false, reason: 'zero-sized canvas' };
    // Sample a grid of pixels and count distinct colours — a blank/failed
    // render is one or two colours.
    const colours = new Set();
    const step = Math.max(1, Math.floor(Math.min(w, h) / 40));
    let sampled = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        try {
          const d = ctx.getImageData(x, y, 1, 1).data;
          colours.add(`${d[0]},${d[1]},${d[2]},${d[3]}`);
          sampled++;
        } catch {
          return { found: true, drawn: true, tainted: true, w, h };
        }
      }
    }
    return { found: true, drawn: colours.size > 8, distinctColours: colours.size, sampled, w, h };
  });
}

/** Count rAF frames for `ms` to approximate paint FPS. */
async function measureFps(page, ms = 1000) {
  return page.evaluate(
    (duration) =>
      new Promise((resolvePromise) => {
        let frames = 0;
        const start = performance.now();
        const tick = () => {
          frames++;
          if (performance.now() - start < duration) requestAnimationFrame(tick);
          else resolvePromise(Math.round((frames * 1000) / (performance.now() - start)));
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

async function pageTiming(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint');
    const fcp = paints.find((p) => p.name === 'first-contentful-paint');
    return {
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      loadMs: nav ? Math.round(nav.loadEventEnd || nav.loadEventStart) : null,
      firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : null,
      nowMs: Math.round(performance.now()),
    };
  });
}

/** Cheap responsive/a11y probes that do not need axe. */
async function domAudit(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const body = document.body;
    const unlabelledButtons = [...document.querySelectorAll('button')]
      .filter((b) => {
        const name = (b.getAttribute('aria-label') || b.textContent || '').trim();
        const title = (b.getAttribute('title') || '').trim();
        return !name && !title;
      })
      .map((b) => b.outerHTML.slice(0, 120));
    const unlabelledInputs = [...document.querySelectorAll('input, select')]
      .filter((el) => {
        if (el.type === 'hidden') return false;
        const id = el.getAttribute('id');
        const hasLabel = id ? !!document.querySelector(`label[for="${CSS.escape(id)}"]`) : false;
        return !hasLabel && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby');
      })
      .map((el) => el.outerHTML.slice(0, 120));
    const horizontalOverflow = body.scrollWidth > vw + 2;
    // Elements parked off-canvas inside a closed drawer/modal are intentional.
    const inClosedPanel = (el) => {
      const panel = el.closest(
        '#sidebar-left, #sidebar-right, #modal-root, [role="dialog"], .sources-panel, .settings-dialog',
      );
      if (!panel) return false;
      const r = panel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      return (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        r.right <= 1 ||
        r.left >= vw - 1 ||
        r.bottom <= 1
      );
    };
    const offscreen = [...document.querySelectorAll('body *')]
      .filter((el) => {
        if (inClosedPanel(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.right > vw + 4 || r.left < -4);
      })
      .slice(0, 12)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className || '').split(' ')[0]} right=${Math.round(el.getBoundingClientRect().right)}`);
    return {
      viewport: { width: vw, height: vh },
      title: document.title,
      lang: document.documentElement.lang,
      horizontalOverflow,
      bodyScrollWidth: body.scrollWidth,
      unlabelledButtons,
      unlabelledInputs,
      offscreen,
      interactiveCount: document.querySelectorAll('button, a, input, select, [tabindex]').length,
      panels: {
        left: !!document.querySelector('#sidebar-left'),
        right: !!document.querySelector('#sidebar-right'),
        sourcesOpen: [...document.querySelectorAll('dialog[open], [role="dialog"]')].some(
          (el) => (el.textContent || '').toLowerCase().includes('source'),
        ),
      },
    };
  });
}

/** Attribution audit: ODbL and CC BY credits must be visible, not just in code. */
async function attributionAudit(page) {
  return page.evaluate(() => {
    const text = document.body.innerText || '';
    const links = [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') || '');
    return {
      // ODbL requires visible attribution wherever the OSM-derived map is shown.
      osmCredit: /openstreetmap contributors/i.test(text),
      osmLink: links.some((href) => /openstreetmap\.org/i.test(href)),
      // Open-Meteo data is CC BY 4.0 — credit it where the data appears.
      openMeteoCredit: /open-meteo/i.test(text),
      googleMapsLink: links.some((href) => /google\.com\/maps/i.test(href)),
      textTail: text.replace(/\s+/g, ' ').trim().slice(-400),
    };
  });
}

/** Click a hex on the canvas in a region not covered by the floating panels. */
async function clickMap(page, fraction = 0.5) {
  const box = await page.locator('#map-canvas').boundingBox();
  if (!box) throw new Error('map canvas has no bounding box');
  const x = box.x + box.width * fraction;
  const y = box.y + box.height * 0.55;
  await page.mouse.move(x, y);
  await sleep(150);
  return { x, y };
}

async function findSourcesButton(page) {
  const candidates = [
    page.getByRole('button', { name: /sources|data sources/i }),
    page.locator('[aria-label*="ource" i]'),
    page.locator('button', { hasText: /sources/i }),
  ];
  for (const locator of candidates) {
    const count = await locator.count().catch(() => 0);
    if (count > 0) return locator.first();
  }
  return null;
}

async function findLayerCheckboxes(page) {
  // Layer toggles are the checkboxes inside the left sidebar's Layers section.
  const scoped = page.locator('#sidebar-left input[type="checkbox"]');
  if ((await scoped.count()) > 0) return scoped;
  return page.locator('input[type="checkbox"]');
}


/** Read the committed bundle's playable-window centre (for the picking probe). */
function readBundleCentre() {
  try {
    const bundle = JSON.parse(
      readFileSync(resolve(ROOT, 'public/data/osm-park-rynie.json'), 'utf8'),
    );
    const b = bundle.meta?.bounds;
    if (!b) return null;
    return {
      lat: (b.minLat + b.maxLat) / 2,
      lon: (b.minLon + b.maxLon) / 2,
    };
  } catch {
    return null;
  }
}

/** Close any mobile drawer/backdrop so the canvas is clickable again. */
async function closePanels(page) {
  const backdrop = page.locator('#panel-backdrop.is-visible');
  if ((await backdrop.count().catch(() => 0)) > 0) {
    await backdrop.click({ force: true }).catch(() => {});
  }
  const close = page
    .locator('#sidebar-right button[aria-label*="close" i], #sidebar-right button[title*="close" i]')
    .first();
  if ((await close.count().catch(() => 0)) > 0) {
    await close.click({ force: true }).catch(() => {});
  }
  await sleep(300);
}

/**
 * Regression for the grid-origin class of bug: with a deterministic camera
 * (Recenter = fit the whole map) the canvas centre must pick the tile nearest
 * the middle of the playable window. The old hexCorners/worldToHex offset bug
 * put the picked tile ~4-5 km away.
 */
async function pickingProbe(page, expected) {
  await closePanels(page);
  const recenter = page
    .getByRole('button', { name: /re-?center|fit (the )?map|zoom to fit/i })
    .first();
  const recenterFound = (await recenter.count().catch(() => 0)) > 0;
  if (recenterFound) {
    await recenter.click({ force: true }).catch(() => {});
  } else {
    await page.keyboard.press('Home').catch(() => {});
  }
  await sleep(900); // let the fit animation settle
  const box = await page.locator('#map-canvas').boundingBox();
  if (!box) return { ok: false, reason: 'no canvas' };
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await sleep(120);
  await page.mouse.click(x, y);
  await page
    .waitForFunction(
      () => {
        const el = document.querySelector('#sidebar-right');
        return !!el && (el.textContent || '').trim().length > 40;
      },
      undefined,
      { timeout: 8_000, polling: 100 },
    )
    .catch(() => {});
  await sleep(350);
  const text = await page
    .locator('#sidebar-right')
    .innerText()
    .then((t) => t.replace(/\s+/g, ' ').trim())
    .catch(() => '');
  const match = /(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/.exec(text);
  if (!match) return { ok: false, reason: `no lat/lon in inspector: ${text.slice(0, 160)}` };
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  const dLat = (lat - expected.lat) * 110_574;
  const dLon = (lon - expected.lon) * 111_320 * Math.cos((expected.lat * Math.PI) / 180);
  const distanceM = Math.round(Math.hypot(dLat, dLon));
  return {
    ok: distanceM <= 350,
    distanceM,
    picked: { lat, lon },
    expected,
    recenterFound,
    clickPoint: { x: Math.round(x), y: Math.round(y) },
    tileKey: /\bC\d+\s*·\s*R\d+\b/.exec(text)?.[0] ?? null,
  };
}

/**
 * Regression for misplaced territory borders: after Recenter (fit camera), the
 * eastern third of the canvas is deep ocean. Territory borders use saturated
 * magenta/pink/salmon strokes that must not appear out there. Sample the canvas
 * pixels directly (DOM panels do not affect the canvas backing store).
 */
async function oceanOverlayProbe(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#map-canvas');
    if (!canvas) return { ok: false, reason: 'no canvas' };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, reason: 'no 2d context' };
    const w = canvas.width;
    const h = canvas.height;
    // Far-east strip only: city worked areas legitimately include *coastal*
    // water hexes, so sample deep ocean well away from any shore.
    const x0 = Math.floor(w * 0.86);
    const x1 = Math.floor(w * 0.98);
    const y0 = Math.floor(h * 0.2);
    const y1 = Math.floor(h * 0.8);
    const width = Math.max(1, x1 - x0);
    const height = Math.max(1, y1 - y0);
    let data;
    try {
      data = ctx.getImageData(x0, y0, width, height).data;
    } catch {
      return { ok: false, reason: 'canvas is not readable' };
    }
    const toHsv = (r, g, b) => {
      const max = Math.max(r, g, b) / 255;
      const min = Math.min(r, g, b) / 255;
      const v = max;
      const d = max - min;
      const sat = max === 0 ? 0 : d / max;
      let hue = 0;
      if (d !== 0) {
        if (max === r / 255) hue = 60 * (((g - b) / 255 / d) % 6);
        else if (max === g / 255) hue = 60 * ((b - r) / 255 / d + 2);
        else hue = 60 * ((r - g) / 255 / d + 4);
      }
      if (hue < 0) hue += 360;
      return { h: hue, s: sat, v };
    };
    // CITY_COLORS magenta/pink/salmon: #d5a6e0 (~288°), #f0b0a0 (~12°),
    // #e59a76 (~18°). Deep-ocean/coast rendering is blue/teal, so these hues
    // only appear if a territory border (or similar overlay) is misplaced.
    const borderHue = (h) => h >= 265 || h <= 28;
    let suspicious = 0;
    const examples = [];
    const step = 2;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const i = (y * width + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const { h: hue, s, v } = toHsv(r, g, b);
        if (s > 0.3 && v > 0.45 && borderHue(hue)) {
          suspicious++;
          if (examples.length < 5) {
            examples.push({ x: x0 + x, y: y0 + y, rgb: [r, g, b], hue: Math.round(hue) });
          }
        }
      }
    }
    return {
      ok: suspicious === 0,
      suspicious,
      examples,
      region: { x0, x1, y0, y1, step },
      sampled: Math.floor(width / step) * Math.floor(height / step),
    };
  });
}

/* ------------------------------------------------------------------ *
 * Capture run
 * ------------------------------------------------------------------ */

async function captureViewport(browser, baseUrl, label, viewport, files, expectedCentre) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    locale: 'en-ZA',
    timezoneId: 'Africa/Johannesburg',
  });
  const page = await context.newPage();
  // Fail fast on a control that is hidden/covered instead of waiting 30 s each.
  page.setDefaultTimeout(8_000);
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack ?? error)));
  page.on('requestfailed', (request) => {
    // Aborted navigations during teardown are noise; keep real failures.
    const failure = request.failure()?.errorText ?? 'unknown';
    if (!/net::ERR_ABORTED/.test(failure)) {
      failedRequests.push({ url: request.url(), failure });
    }
  });

  const record = { label, viewport, steps: {}, consoleErrors, pageErrors, failedRequests };
  const shot = async (name) => {
    const file = `${label}-${name}.png`;
    await page.screenshot({ path: join(OUT_DIR, file), fullPage: false });
    files.push(file);
    record.steps[name] = file;
  };

  const t0 = Date.now();
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: BASE_URL_TIMEOUT_MS });
  await waitForBoot(page);
  record.bootMs = Date.now() - t0;
  record.timing = await pageTiming(page);
  // Let the terrain cache warm AND the boot veil's fade-out finish (Lead saw
  // ghosted boot text on mobile when capturing too early).
  await sleep(2_600);
  record.canvas = await canvasStats(page);
  if (!record.canvas.found) throw new Error(`${label}: #map-canvas not found`);
  if (!record.canvas.drawn) {
    throw new Error(`${label}: map canvas looks blank (${JSON.stringify(record.canvas)})`);
  }
  record.initialAudit = await domAudit(page);
  record.initialAttribution = await attributionAudit(page);
  await shot('01-initial');

  // --- hover -----------------------------------------------------------
  const hoverPoint = await clickMap(page, 0.5);
  record.hoverPoint = hoverPoint;
  await sleep(250);
  await shot('02-hover');

  // --- select ----------------------------------------------------------
  await page.mouse.click(hoverPoint.x, hoverPoint.y);
  await page
    .waitForFunction(
      () => {
        const el = document.querySelector('#sidebar-right');
        return !!el && (el.textContent || '').trim().length > 40;
      },
      undefined,
      { timeout: 10_000, polling: 100 },
    )
    .catch(() => {});
  await sleep(400);
  record.inspectorText = await page
    .locator('#sidebar-right')
    .innerText()
    .then((t) => t.replace(/\s+/g, ' ').trim().slice(0, 600))
    .catch(() => '');
  await shot('03-selected');
  // On mobile the tile inspector is a drawer + backdrop that covers the top
  // bar; close it before reaching for the Sources button.
  if (viewport.width < 900) await closePanels(page);

  // --- sources panel ---------------------------------------------------
  const sourcesButton = await findSourcesButton(page);
  record.sourcesButtonFound = !!sourcesButton;
  if (sourcesButton) {
    if (viewport.width < 900) await closePanels(page);
    await sourcesButton.click({ timeout: 5_000 }).catch(() => {});
    await sleep(700);
    record.sourcesAttribution = await attributionAudit(page);
    record.sourcesPanelText = await page
      .locator('body')
      .innerText()
      .then((t) => t.replace(/\s+/g, ' ').trim().slice(-1200))
      .catch(() => '');
    await shot('04-sources');
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(300);
    if (viewport.width < 900) await closePanels(page);
  } else {
    record.steps['04-sources'] = 'skipped: no sources button found';
  }

  // --- layers off / on -------------------------------------------------
  // Under 900 px the Layers panel is a drawer: open it so the toggles are
  // genuinely user-reachable (not just hidden DOM checkboxes).
  const narrow = viewport.width < 900;
  let drawerOpened = false;
  if (narrow) {
    await closePanels(page);
    const candidates = page.getByRole('button', { name: /layers|toggle layers/i });
    const count = await candidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const candidate = candidates.nth(i);
      if (!(await candidate.isVisible().catch(() => false))) continue;
      await candidate.click({ timeout: 5_000 }).catch(() => {});
      break;
    }
    // Confirm the drawer actually opened before trying to interact with it.
    drawerOpened = await page
      .waitForFunction(
        () => !!document.querySelector('#sidebar-left.is-open'),
        undefined,
        { timeout: 3_000, polling: 100 },
      )
      .then(() => true)
      .catch(() => false);
    record.layersDrawerOpened = drawerOpened;
    await sleep(400);
  }
  const checkboxes = await findLayerCheckboxes(page);
  const layerCount = await checkboxes.count();
  record.layerCheckboxCount = layerCount;
  // The real <input> is visually hidden (opacity 0, pointer-events none) and the
  // styled label is the user target; click the label so the toggle works at any
  // viewport. Fall back to a forced click on the input when no label is found.
  const layerLabels = page.locator('#sidebar-left .ui-layer');
  const labelCount = await layerLabels.count().catch(() => 0);
  const toggleLayer = async (index) => {
    if (index < labelCount) {
      await layerLabels.nth(index).click({ force: true, timeout: 4_000 }).catch(() => {});
    } else {
      await checkboxes.nth(index).click({ force: true, timeout: 4_000 }).catch(() => {});
    }
  };
  if (layerCount > 0) {
    const toggled = [];
    for (let i = 0; i < layerCount; i++) {
      const checked = await checkboxes.nth(i).isChecked().catch(() => false);
      if (checked) {
        await toggleLayer(i);
        toggled.push(i);
      }
    }
    await sleep(600);
    // The mobile drawer covers the map — close it so the screenshot shows the
    // actual "layers off" map state.
    if (narrow) await closePanels(page);
    await sleep(350);
    record.layersOff = { toggled, canvas: await canvasStats(page) };
    await shot('05-layers-off');
    if (narrow) {
      // Reopen the drawer to restore the toggles.
      const reopen = page.getByRole('button', { name: /layers|toggle layers/i });
      const reopenCount = await reopen.count().catch(() => 0);
      for (let i = 0; i < reopenCount; i++) {
        if (!(await reopen.nth(i).isVisible().catch(() => false))) continue;
        await reopen.nth(i).click({ timeout: 5_000 }).catch(() => {});
        break;
      }
      await sleep(450);
    }
    for (const i of toggled) await toggleLayer(i);
    await sleep(600);
    if (narrow) await closePanels(page);
    await sleep(350);
    record.layersOn = { canvas: await canvasStats(page) };
    await shot('06-layers-on');
  } else {
    record.steps['05-layers-off'] = 'skipped: no layer checkboxes found';
    record.steps['06-layers-on'] = 'skipped: no layer checkboxes found';
  }

  // --- deterministic-camera regressions --------------------------------
  // Recenter to the fit camera so the probes below are reproducible, then:
  //  • picking: canvas centre must resolve near the middle of the map window
  //  • overlays: no territory-border colours may appear in the deep ocean
  record.oceanOverlay = await oceanOverlayProbe(page);
  if (expectedCentre) {
    record.picking = await pickingProbe(page, expectedCentre);
  }

  // --- pan performance -------------------------------------------------
  try {
    const box = await page.locator('#map-canvas').boundingBox();
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      const fpsPromise = measureFps(page, 1000);
      for (let i = 0; i < 20; i++) {
        await page.mouse.move(cx + Math.sin(i / 3) * 120, cy + Math.cos(i / 3) * 60);
        await sleep(40);
      }
      record.panFps = await fpsPromise;
      await page.mouse.up();
    }
  } catch (error) {
    record.panFps = `unavailable: ${error.message}`;
  }

  record.finalAudit = await domAudit(page);
  record.finalTiming = await pageTiming(page);
  await context.close();
  return record;
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  let server = null;
  let browser = null;
  const files = [];
  const audit = {
    startedAt: new Date().toISOString(),
    baseUrl: null,
    build: 'reused',
    viewports: [],
    ok: false,
    errors: [],
  };

  try {
    if (shouldBuild && (await needsBuild())) {
      await runBuild();
      audit.build = 'rebuilt';
    } else if (shouldBuild) {
      audit.build = 'up-to-date';
    }

    let baseUrl = baseUrlOpt;
    if (!baseUrl) {
      if (!existsSync(join(DIST, 'index.html'))) {
        throw new Error('dist/index.html is missing — run `npx vite build` first');
      }
      server = await startStaticServer(DIST, port);
      baseUrl = server.url;
    }
    audit.baseUrl = baseUrl;
    console.log(`[qa] serving ${baseUrl}`);

    const executablePath = existsSync(chromePath) ? chromePath : undefined;
    if (!executablePath) {
      console.warn(`[qa] cached Chromium not found at ${chromePath}; using Playwright default`);
    }
    browser = await chromium.launch({
      headless: !headed,
      executablePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    });

    const bundleCentre = readBundleCentre();
    const viewports = [
      { label: 'desktop', viewport: { width: 1440, height: 900 } },
      { label: 'mobile', viewport: { width: 390, height: 844 } },
    ];
    for (const { label, viewport } of viewports) {
      console.log(`[qa] capturing ${label} ${viewport.width}×${viewport.height}…`);
      try {
        audit.viewports.push(await captureViewport(browser, baseUrl, label, viewport, files, bundleCentre));
      } catch (error) {
        audit.errors.push(`${label}: ${error.message}`);
        audit.viewports.push({ label, viewport, fatal: error.message });
      }
    }

    // A blank canvas or a boot failure anywhere is a hard failure.
    for (const vp of audit.viewports) {
      if (vp.fatal) audit.errors.push(`${vp.label}: ${vp.fatal}`);
      if (vp.canvas && !vp.canvas.drawn) audit.errors.push(`${vp.label}: blank canvas`);
      for (const text of vp.consoleErrors ?? []) audit.errors.push(`${vp.label} console: ${text}`);
      for (const text of vp.pageErrors ?? []) audit.errors.push(`${vp.label} pageerror: ${text}`);
      for (const req of vp.failedRequests ?? []) {
        audit.errors.push(`${vp.label} requestfailed: ${req.failure} ${req.url}`);
      }
      if (vp.initialAudit?.horizontalOverflow) {
        audit.errors.push(`${vp.label}: horizontal page overflow (${vp.initialAudit.bodyScrollWidth}px > viewport)`);
      }
      // ODbL / CC BY attribution is a licence requirement, not a nice-to-have.
      if (vp.initialAttribution && !vp.initialAttribution.osmCredit) {
        audit.errors.push(
          `${vp.label}: missing visible "© OpenStreetMap contributors" credit on initial load`,
        );
      }
      if (vp.sourcesAttribution && !vp.sourcesAttribution.openMeteoCredit) {
        audit.errors.push(
          `${vp.label}: sources panel does not credit Open-Meteo (CC BY 4.0)`,
        );
      }
      // Picking regression: canvas centre must resolve near the map centre.
      if (vp.picking && !vp.picking.ok) {
        audit.errors.push(
          `${vp.label}: picking regression — ${vp.picking.reason ?? `inspector tile ${vp.picking.distanceM} m from map centre (${JSON.stringify(vp.picking.picked)} vs ${JSON.stringify(vp.picking.expected)})`}`,
        );
      }
      // Overlay regression: no territory-border hues in the deep ocean.
      if (vp.oceanOverlay && !vp.oceanOverlay.ok) {
        audit.errors.push(
          `${vp.label}: ${vp.oceanOverlay.reason ?? `${vp.oceanOverlay.suspicious} territory-border-coloured pixels in the deep ocean (e.g. ${JSON.stringify(vp.oceanOverlay.examples)})`}`,
        );
      }
    }
    audit.ok = audit.errors.length === 0;
  } catch (error) {
    audit.errors.push(String(error?.stack ?? error));
    audit.ok = false;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await writeFile(join(OUT_DIR, 'audit.json'), `${JSON.stringify(audit, null, 2)}\n`, 'utf8');
  }

  console.log(`\n[qa] screenshots → ${OUT_DIR}`);
  for (const file of files) console.log(`  ✓ ${file}`);
  if (audit.errors.length > 0) {
    console.error(`\n[qa] FAIL — ${audit.errors.length} error(s):`);
    for (const error of audit.errors) console.error(`  ✗ ${error}`);
    process.exitCode = 1;
  } else {
    console.log('\n[qa] PASS — no console/page errors, canvas rendered, no overflow.');
  }
}

process.on('SIGINT', () => {
  // The finally block in main() closes browser/server; re-raise for a clean exit.
  process.exitCode = 130;
  process.exit(130);
});

main().catch((error) => {
  console.error('[qa] harness crashed:', error);
  process.exitCode = 1;
});
