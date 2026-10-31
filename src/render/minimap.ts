/**
 * Minimap — the "Realm" panel in the Civ corner.
 *
 * Paints a tiny, readable version of the whole hex map: terrain colour blocks,
 * motorway and railway, city dots, and a gold rectangle showing the main
 * camera's current viewport. Clicking or dragging moves the map camera via the
 * `onFocus` callback (the app wires it to `renderer.focusTile`).
 */

import { createLayout, hexCenter, hexKey, worldToHex, type HexLayout } from '../core/hex.ts';
import { projectBounds } from '../core/geo.ts';
import type { AppState, MinimapOptions, TileData } from '../core/types.ts';
import { getActiveViewport } from './renderer.ts';
import { neighborAt, terrainColor } from './patterns.ts';
import { OCEAN_DEEP, withAlpha } from './theme.ts';

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
}

export interface MinimapComponent {
  el: HTMLCanvasElement;
  /** Called from the store subscriber with the whole app state. */
  update(state: AppState): void;
  resize(): void;
  destroy(): void;
}

const PADDING = 4;
const TAU = Math.PI * 2;

export function createMinimap(opts: MinimapOptions): MinimapComponent {
  const canvas = opts.canvas;
  const rawContext = canvas.getContext('2d');
  if (!rawContext) throw new Error('createMinimap: could not acquire a 2D canvas context');
  const ctx: CanvasRenderingContext2D = rawContext;

  const world = opts.world;
  const layout: HexLayout = createLayout(world.hexRadiusM || 130);
  const bounds = measureBounds(world.tiles, layout, world);
  const firstTile = world.tiles[0];
  const origin = firstTile
    ? {
        x: firstTile.x - hexCenter(layout, firstTile.col, firstTile.row).x,
        y: firstTile.y - hexCenter(layout, firstTile.col, firstTile.row).y,
      }
    : { x: 0, y: 0 };
  const routePath = buildRoutePath(world);

  let cssW = canvas.clientWidth || canvas.width || 194;
  let cssH = canvas.clientHeight || canvas.height || 132;
  let dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
  let mmScale = 1;
  let ox = 0;
  let oy = 0;

  let lastZoom = -1;
  let lastCenterX = Number.NaN;
  let lastCenterY = Number.NaN;

  let dragging = false;
  let focusElement: number | null = null;
  let pendingFocus: { x: number; y: number } | null = null;

  function measureBounds(
    tiles: TileData[],
    hexLayout: HexLayout,
    model: MinimapOptions['world'],
  ): Bounds {
    if (tiles.length === 0) {
      const projected = projectBounds(model.bounds);
      return {
        minX: projected.minX,
        maxX: projected.maxX,
        minY: projected.minY,
        maxY: projected.maxY,
        width: Math.max(1, projected.widthM),
        height: Math.max(1, projected.heightM),
      };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const tile of tiles) {
      if (tile.x < minX) minX = tile.x;
      if (tile.x > maxX) maxX = tile.x;
      if (tile.y < minY) minY = tile.y;
      if (tile.y > maxY) maxY = tile.y;
    }
    const x0 = minX - hexLayout.width / 2;
    const x1 = maxX + hexLayout.width / 2;
    const y0 = minY - hexLayout.radius;
    const y1 = maxY + hexLayout.radius;
    return { minX: x0, maxX: x1, minY: y0, maxY: y1, width: x1 - x0, height: y1 - y0 };
  }

  /** Motorway + railway linework baked once in world metres. */
  function buildRoutePath(model: MinimapOptions['world']): Path2D {
    const path = new Path2D();
    for (const tile of model.tiles) {
      for (let dir = 0; dir < 6; dir++) {
        const other = neighborAt(model, tile.col, tile.row, dir);
        if (!other) continue;
        if (other.row < tile.row || (other.row === tile.row && other.col <= tile.col)) continue;
        const common = tile.routes.filter((r) => other.routes.includes(r));
        if (common.length === 0) continue;
        if (common.includes('motorway') || common.includes('rail')) {
          path.moveTo(tile.x, tile.y);
          path.lineTo(other.x, other.y);
        }
      }
    }
    return path;
  }

  function resize(): void {
    const w = canvas.clientWidth || cssW || 194;
    const h = canvas.clientHeight || cssH || 132;
    dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
    const changed = w !== cssW || h !== cssH || canvas.width !== Math.round(w * dpr);
    cssW = Math.max(1, w);
    cssH = Math.max(1, h);
    if (changed) {
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      const fitW = Math.max(8, cssW - PADDING * 2);
      const fitH = Math.max(8, cssH - PADDING * 2);
      mmScale = Math.min(fitW / bounds.width, fitH / bounds.height);
      ox = (cssW - bounds.width * mmScale) / 2 - bounds.minX * mmScale;
      oy = (cssH - bounds.height * mmScale) / 2 - bounds.minY * mmScale;
    }
    render(true);
  }

  function render(force = false): void {
    // Called from update() and resize(); cheap early-out when nothing moved.
    if (!force) {
      const viewport = getActiveViewport();
      const camera = viewport.valid
        ? { zoom: viewport.zoom, centerX: viewport.centerX, centerY: viewport.centerY }
        : null;
      if (camera) {
        if (
          Math.abs(camera.zoom - lastZoom) < 1e-4 &&
          Math.abs(camera.centerX - lastCenterX) < 0.5 &&
          Math.abs(camera.centerY - lastCenterY) < 0.5
        ) {
          return;
        }
        lastZoom = camera.zoom;
        lastCenterX = camera.centerX;
        lastCenterY = camera.centerY;
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#07131b';
    ctx.fillRect(0, 0, cssW, cssH);

    // Soft sea backdrop behind the map rectangle.
    const mapX = ox + bounds.minX * mmScale;
    const mapY = oy + bounds.minY * mmScale;
    const mapW = bounds.width * mmScale;
    const mapH = bounds.height * mmScale;
    const seaGrad = ctx.createLinearGradient(mapX, mapY, mapX, mapY + mapH);
    seaGrad.addColorStop(0, '#0d3550');
    seaGrad.addColorStop(1, OCEAN_DEEP);
    ctx.fillStyle = seaGrad;
    ctx.fillRect(mapX, mapY, mapW, mapH);

    // Terrain blocks: one rounded rect per hex, small enough to read as a
    // stippled ancient map at this size.
    const cellW = layout.width * mmScale;
    const cellH = layout.rowStep * mmScale;
    const blockW = Math.max(1.2, cellW + 0.5);
    const blockH = Math.max(1.2, cellH + 0.5);
    for (const tile of world.tiles) {
      const x = ox + tile.x * mmScale;
      const y = oy + tile.y * mmScale;
      ctx.fillStyle = terrainColor(tile);
      ctx.fillRect(x - blockW / 2, y - blockH / 2, blockW, blockH);
    }

    // Route ghosting: the N2 and the railway are the two lines that make this
    // coast recognisable even at 200 px.
    ctx.save();
    ctx.setTransform(
      dpr * mmScale,
      0,
      0,
      dpr * mmScale,
      dpr * ox,
      dpr * oy,
    );
    ctx.strokeStyle = 'rgba(20,16,10,0.55)';
    ctx.lineWidth = 2.2 / mmScale;
    ctx.stroke(routePath);
    ctx.strokeStyle = 'rgba(201,166,107,0.85)';
    ctx.lineWidth = 1.1 / mmScale;
    ctx.stroke(routePath);
    ctx.restore();

    // City dots.
    for (const city of world.cities) {
      const tile = world.byKey.get(city.tileKeys[0] ?? '');
      const wx = tile ? tile.x : 0;
      const wy = tile ? tile.y : 0;
      const x = ox + wx * mmScale;
      const y = oy + wy * mmScale;
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, TAU);
      ctx.fillStyle = '#1c160c';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, TAU);
      ctx.fillStyle = '#f4dc95';
      ctx.fill();
    }

    // Viewport rectangle — from the live renderer snapshot when available.
    const viewport = getActiveViewport();
    let viewLeft: number;
    let viewTop: number;
    let viewW: number;
    let viewH: number;
    if (viewport.valid) {
      viewLeft = viewport.centerX - viewport.anchorX / viewport.scale;
      viewTop = viewport.centerY - viewport.anchorY / viewport.scale;
      viewW = viewport.width / viewport.scale;
      viewH = viewport.height / viewport.scale;
    } else {
      // Pre-render fallback: assume a 16:10 viewport at the current zoom.
      const zoom = Math.max(0.6, lastZoom > 0 ? lastZoom : 1);
      viewW = bounds.width / zoom;
      viewH = bounds.height / zoom;
      viewLeft = (lastCenterX || 0) - viewW / 2;
      viewTop = (lastCenterY || 0) - viewH / 2;
    }

    const rx = ox + viewLeft * mmScale;
    const ry = oy + viewTop * mmScale;
    const rw = Math.max(4, viewW * mmScale);
    const rh = Math.max(3, viewH * mmScale);
    ctx.save();
    ctx.beginPath();
    ctx.rect(mapX, mapY, mapW, mapH);
    ctx.clip();
    ctx.strokeStyle = 'rgba(10,8,4,0.8)';
    ctx.lineWidth = 3;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#f4dc95';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.fillStyle = withAlpha('#f4dc95', 0.06);
    ctx.fillRect(rx, ry, rw, rh);
    ctx.restore();

    // Frame.
    ctx.strokeStyle = 'rgba(200,163,74,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
  }

  function worldFromClient(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    return { x: (x - ox) / mmScale, y: (y - oy) / mmScale };
  }

  function flushFocus(): void {
    focusElement = null;
    const target = pendingFocus;
    pendingFocus = null;
    if (!target) return;
    const tile = tileFromWorld(target.x, target.y);
    if (tile) opts.onFocus?.(tile);
  }

  function tileFromWorld(x: number, y: number): TileData | null {
    const hex = worldToHex(layout, x - origin.x, y - origin.y);
    const exact = world.byKey.get(hexKey(hex.col, hex.row));
    if (exact) return exact;
    // Drag just outside the map rectangle: fall back to the nearest tile.
    let best: TileData | null = null;
    let bestDistance = Infinity;
    for (const tile of world.tiles) {
      const dx = tile.x - x;
      const dy = tile.y - y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = tile;
      }
    }
    return best;
  }

  function queueFocus(clientX: number, clientY: number): void {
    pendingFocus = worldFromClient(clientX, clientY);
    if (focusElement !== null) return;
    focusElement = requestAnimationFrame(() => flushFocus());
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* pointer already gone */
    }
    queueFocus(event.clientX, event.clientY);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    queueFocus(event.clientX, event.clientY);
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    try {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* already released */
    }
    queueFocus(event.clientX, event.clientY);
  };

  const onWindowResize = (): void => resize();

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('resize', onWindowResize);
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => resize());
    observer.observe(canvas);
  }

  resize();

  return {
    el: canvas,
    update(state: AppState): void {
      if (!state.layers.minimap) return;
      // The live viewport snapshot is read inside render(); force a repaint
      // whenever the store's debounced camera (or a layer change) arrives.
      render(true);
    },
    resize,
    destroy(): void {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('resize', onWindowResize);
      observer?.disconnect();
      observer = null;
      if (focusElement !== null) cancelAnimationFrame(focusElement);
      focusElement = null;
    },
  };
}
