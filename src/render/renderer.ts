/**
 * MapRenderer — the canvas map for Park Rynie.
 *
 * Public API (kept stable for `src/app.ts`):
 *
 *   const renderer = new MapRenderer({ canvas, world, layers, onHover, onSelect, onCameraChange });
 *   renderer.start(); renderer.recenter(); renderer.resize();
 *   renderer.setLayers(next); renderer.setSelected(tile); renderer.setHovered(tile);
 *   renderer.focusTile(tile, { animate: true, zoom: 1.6 });
 *   renderer.zoomBy(1.25); renderer.getCamera(); renderer.stop();
 *
 * Rendering strategy:
 *   • Static terrain is painted into a detached ("offscreen") canvas that
 *     covers the viewport plus a margin, keyed by zoom bucket + world version.
 *     Panning inside the margin and every overlay frame therefore cost only a
 *     `drawImage` plus the vector overlays.
 *   • Grid, routes and territory borders are `Path2D` objects in world metres,
 *     stroked once through the camera transform.
 *   • Yield pips / resource icons are sprite canvases, drawn with `drawImage`.
 *   • The rAF loop is demand-driven: it stops scheduling frames when nothing
 *     is dirty and no camera animation is running.
 */

import { clamp, createProjection, project, projectBounds, type Projection } from '../core/geo.ts';
import { createLayout, hexKey, worldToHex, type HexLayout } from '../core/hex.ts';
import type {
  CameraInfo,
  LayerState,
  RendererOptions,
  TileData,
  WorldModel,
} from '../core/types.ts';
import { OverlayRenderer, type ViewTransform } from './layers.ts';
import { deriveGridOrigin, paintTile } from './patterns.ts';
import { OCEAN_DEEP } from './theme.ts';

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 6;
const FIT_PADDING = 0.985;
/** Cache resolution buckets: each step is a 35 % change in device scale. */
const CACHE_STEP = 1.35;
/**
 * How much extra world the terrain cache covers around the viewport. A large
 * margin at low zoom makes the cache world-sized, so ordinary panning never
 * triggers a repaint; high zoom needs less because a rebuild is cheap there.
 */
function cacheMargin(zoom: number): number {
  if (zoom <= 2.8) return 0.5;
  if (zoom <= 4.5) return 0.34;
  return 0.24;
}
const CACHE_MAX_DIM = 4096;
const CACHE_MAX_PIXELS = 12_000_000;
const CAMERA_DEBOUNCE_MS = 110;
const HOVER_DEBOUNCE_MS = 40;

interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface TerrainCache {
  canvas: HTMLCanvasElement;
  scale: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  widthPx: number;
  heightPx: number;
  bucket: number;
  worldVersion: number;
  dpr: number;
}

interface CameraAnimation {
  fromX: number;
  fromY: number;
  fromZoom: number;
  toX: number;
  toY: number;
  toZoom: number;
  start: number;
  duration: number;
}

interface PointerPoint {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  startCenterX: number;
  startCenterY: number;
  moved: boolean;
}

interface PinchState {
  startDist: number;
  startZoom: number;
  startCenterX: number;
  startCenterY: number;
}

/**
 * Live view of the map camera, shared with the minimap so its viewport
 * rectangle matches the real canvas. Mutated in place — never allocate.
 */
export interface MapViewportSnapshot {
  scale: number;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  zoom: number;
  valid: boolean;
}

const viewportSnapshot: MapViewportSnapshot = {
  scale: 1,
  anchorX: 0,
  anchorY: 0,
  width: 0,
  height: 0,
  centerX: 0,
  centerY: 0,
  zoom: 1,
  valid: false,
};

/** Read-only access for the minimap (same module instance as the renderer). */
export function getActiveViewport(): MapViewportSnapshot {
  return viewportSnapshot;
}

function cssPx(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export class MapRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly overlay: OverlayRenderer;
  private readonly onHover: RendererOptions['onHover'];
  private readonly onSelect: RendererOptions['onSelect'];
  private readonly onCameraChange: RendererOptions['onCameraChange'];

  private world: WorldModel;
  private layers: LayerState;
  private layout: HexLayout;
  private projection: Projection;
  /** Classifier grid origin: tile.x/y are shifted by this from hex centres. */
  private origin = { x: 0, y: 0 };
  private bounds: WorldBounds;
  private insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };

  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private fitScale = 1;
  private anchorX = 0;
  private anchorY = 0;

  private camera = { zoom: 1, centerX: 0, centerY: 0 };
  private selected: TileData | null = null;
  private hovered: TileData | null = null;

  private readonly view: ViewTransform = {
    scale: 1,
    anchorX: 0,
    anchorY: 0,
    centerX: 0,
    centerY: 0,
    width: 1,
    height: 1,
  };

  private started = false;
  private attached = false;
  private rafId = 0;
  private dirty = true;
  private needsMeasure = true;
  private settleFrames = 0;
  private worldVersion = 0;
  private cache: TerrainCache | null = null;
  private animation: CameraAnimation | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;

  private hoverTimer: number | null = null;
  private cameraTimer: number | null = null;

  private readonly pointers = new Map<number, PointerPoint>();
  private drag: DragState | null = null;
  private pinch: PinchState | null = null;

  constructor(opts: RendererOptions) {
    this.canvas = opts.canvas;
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('MapRenderer: could not acquire a 2D canvas context');
    this.ctx = ctx;
    this.world = opts.world;
    this.layers = { ...opts.layers };
    this.onHover = opts.onHover;
    this.onSelect = opts.onSelect;
    this.onCameraChange = opts.onCameraChange;

    this.layout = createLayout(this.world.hexRadiusM || 130);
    this.projection = createProjection(this.world.center);
    this.origin = deriveGridOrigin(this.world, this.layout);
    this.bounds = this.measureWorldBounds();
    this.camera.centerX = this.bounds.centerX;
    this.camera.centerY = this.bounds.centerY;
    this.overlay = new OverlayRenderer(this.world, this.layout);

    this.measure();
    this.clampCenter();
  }

  /* ------------------------------------------------------------------ *
   * Public API
   * ------------------------------------------------------------------ */

  start(): void {
    if (this.started) return;
    this.started = true;
    this.attach();
    this.needsMeasure = true;
    this.settleFrames = 3;
    this.scheduleCameraChange();
    this.requestRender();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.detach();
  }

  destroy(): void {
    this.stop();
    this.clearHoverTimer();
    if (this.cameraTimer !== null) {
      window.clearTimeout(this.cameraTimer);
      this.cameraTimer = null;
    }
  }

  setWorld(world: WorldModel): void {
    if (world === this.world) return;
    this.world = world;
    this.layout = createLayout(world.hexRadiusM || 130);
    this.projection = createProjection(world.center);
    this.origin = deriveGridOrigin(world, this.layout);
    this.bounds = this.measureWorldBounds();
    this.worldVersion++;
    this.overlay.setWorld(world, this.layout);
    this.cache = null;
    this.selected = null;
    this.hovered = null;
    this.camera.zoom = 1;
    this.camera.centerX = this.bounds.centerX;
    this.camera.centerY = this.bounds.centerY;
    this.insets = this.measureInsets();
    this.recomputeFit();
    this.clampCenter();
    this.scheduleCameraChange();
    this.requestRender();
  }

  setLayers(layers: LayerState): void {
    this.layers = { ...layers };
    this.requestRender();
  }

  setSelected(tile: TileData | null): void {
    if (tile === this.selected) return;
    this.selected = tile;
    this.requestRender();
  }

  setHovered(tile: TileData | null): void {
    if (tile === this.hovered) return;
    this.hovered = tile;
    this.requestRender();
  }

  focusTile(tile: TileData, opts?: { animate?: boolean; zoom?: number }): void {
    const pos = this.tilePosition(tile);
    if (!pos) return;
    const zoom = clamp(opts?.zoom ?? Math.max(this.camera.zoom, 2.2), MIN_ZOOM, MAX_ZOOM);
    const target = this.clampCenterFor(pos.x, pos.y, zoom);
    this.animateTo(target.x, target.y, zoom, opts?.animate === false ? 0 : 520);
  }

  zoomBy(factor: number, anchorScreen?: { x: number; y: number }): void {
    this.animation = null;
    this.zoomAt(
      this.camera.zoom * factor,
      anchorScreen ? anchorScreen.x : this.anchorX,
      anchorScreen ? anchorScreen.y : this.anchorY,
    );
  }

  zoomTo(zoom: number, anchorScreen?: { x: number; y: number }): void {
    this.animation = null;
    this.zoomAt(
      zoom,
      anchorScreen ? anchorScreen.x : this.anchorX,
      anchorScreen ? anchorScreen.y : this.anchorY,
    );
  }

  recenter(): void {
    const target = this.clampCenterFor(this.bounds.centerX, this.bounds.centerY, 1);
    if (
      Math.abs(this.camera.zoom - 1) < 1e-3 &&
      Math.abs(this.camera.centerX - target.x) < 0.5 &&
      Math.abs(this.camera.centerY - target.y) < 0.5
    ) {
      this.camera.zoom = 1;
      this.camera.centerX = target.x;
      this.camera.centerY = target.y;
      this.scheduleCameraChange();
      this.requestRender();
      return;
    }
    this.animateTo(target.x, target.y, 1, 420);
  }

  resize(): void {
    this.measure();
    this.insets = this.measureInsets();
    this.recomputeFit();
    this.clampCenter();
    this.cache = null;
    this.requestRender();
  }

  getCamera(): CameraInfo {
    return {
      zoom: this.camera.zoom,
      centerX: this.camera.centerX,
      centerY: this.camera.centerY,
    };
  }

  /* ------------------------------------------------------------------ *
   * Sizing, fit and camera maths
   * ------------------------------------------------------------------ */

  private measure(): void {
    const rect = this.canvas.getBoundingClientRect();
    let cssW = Math.round(rect.width);
    let cssH = Math.round(rect.height);
    if (!(cssW > 0)) cssW = this.canvas.clientWidth || 1;
    if (!(cssH > 0)) cssH = this.canvas.clientHeight || 1;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));

    const sizeChanged = cssW !== this.cssW || cssH !== this.cssH || dpr !== this.dpr;
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;

    if (sizeChanged) {
      const deviceW = Math.max(1, Math.round(this.cssW * dpr));
      const deviceH = Math.max(1, Math.round(this.cssH * dpr));
      if (this.canvas.width !== deviceW || this.canvas.height !== deviceH) {
        this.canvas.width = deviceW;
        this.canvas.height = deviceH;
      }
      this.insets = this.measureInsets();
      this.recomputeFit();
      this.cache = null;
    }
  }

  /**
   * The floating side panels cover part of the canvas. Fit the map into the
   * clear area between them (Civ keeps the map out from under its chrome),
   * while still allowing the camera to pan beneath the panels when zoomed in.
   */
  private measureInsets(): Insets {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches) {
      return { left: 0, right: 0, top: 0, bottom: 0 };
    }
    const styles = getComputedStyle(document.documentElement);
    const gutter = cssPx(styles.getPropertyValue('--gutter'), 14);
    const topBar = cssPx(styles.getPropertyValue('--topbar-h'), 66);
    const statusBar = cssPx(styles.getPropertyValue('--statusbar-h'), 30);
    const sidebarLeft = cssPx(styles.getPropertyValue('--sidebar-w'), 312);
    const sidebarRight = cssPx(styles.getPropertyValue('--sidebar-right-w'), 358);

    const leftEl = document.getElementById('sidebar-left');
    const rightEl = document.getElementById('sidebar-right');
    const leftOpen = !leftEl || !leftEl.classList.contains('is-collapsed');
    const rightOpen = !rightEl || !rightEl.classList.contains('is-collapsed');

    const maxSide = this.cssW * 0.24;
    let left = leftOpen ? Math.min(sidebarLeft + gutter * 2, maxSide) : 0;
    let right = rightOpen ? Math.min(sidebarRight + gutter * 2, maxSide) : 0;
    // Always leave a useful strip of map in the middle.
    const minClear = Math.min(this.cssW * 0.5, 420);
    if (this.cssW - left - right < minClear) {
      const trim = (minClear - (this.cssW - left - right)) / 2;
      left = Math.max(0, left - trim);
      right = Math.max(0, right - trim);
    }
    return {
      left,
      right,
      top: Math.min(topBar + gutter * 0.5, this.cssH * 0.12),
      bottom: Math.min(statusBar + gutter * 0.5, this.cssH * 0.08),
    };
  }

  private recomputeFit(): void {
    const safeW = Math.max(80, this.cssW - this.insets.left - this.insets.right);
    const safeH = Math.max(80, this.cssH - this.insets.top - this.insets.bottom);
    this.anchorX = this.insets.left + safeW / 2;
    this.anchorY = this.insets.top + safeH / 2;
    const b = this.bounds;
    const fit = Math.min(safeW / Math.max(1, b.width), safeH / Math.max(1, b.height)) * FIT_PADDING;
    this.fitScale = fit > 0 ? fit : 1;
  }

  /** Zoom level 1 = fit the whole map in the clear area. */
  private currentScale(): number {
    return this.fitScale * this.camera.zoom;
  }

  private clampCenterFor(centerX: number, centerY: number, zoom: number): { x: number; y: number } {
    const scale = this.fitScale * zoom;
    const b = this.bounds;
    const leftW = this.anchorX / scale;
    const rightW = (this.cssW - this.anchorX) / scale;
    const topW = this.anchorY / scale;
    const bottomW = (this.cssH - this.anchorY) / scale;

    const minX = b.minX + leftW;
    const maxX = b.maxX - rightW;
    const minY = b.minY + topW;
    const maxY = b.maxY - bottomW;
    return {
      x: minX <= maxX ? clamp(centerX, minX, maxX) : b.centerX,
      y: minY <= maxY ? clamp(centerY, minY, maxY) : b.centerY,
    };
  }

  private clampCenter(): void {
    const next = this.clampCenterFor(this.camera.centerX, this.camera.centerY, this.camera.zoom);
    this.camera.centerX = next.x;
    this.camera.centerY = next.y;
  }

  private measureWorldBounds(): WorldBounds {
    const tiles = this.world.tiles;
    if (tiles.length === 0) {
      const projected = projectBounds(this.world.bounds);
      return {
        minX: projected.minX,
        maxX: projected.maxX,
        minY: projected.minY,
        maxY: projected.maxY,
        width: Math.max(1, projected.widthM),
        height: Math.max(1, projected.heightM),
        centerX: (projected.minX + projected.maxX) / 2,
        centerY: (projected.minY + projected.maxY) / 2,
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
    const halfW = this.layout.width / 2;
    const halfH = this.layout.radius;
    const x0 = minX - halfW;
    const x1 = maxX + halfW;
    const y0 = minY - halfH;
    const y1 = maxY + halfH;
    return {
      minX: x0,
      maxX: x1,
      minY: y0,
      maxY: y1,
      width: Math.max(1, x1 - x0),
      height: Math.max(1, y1 - y0),
      centerX: (x0 + x1) / 2,
      centerY: (y0 + y1) / 2,
    };
  }

  /** Resolve a tile to world metres, tolerating synthetic city tiles. */
  private tilePosition(tile: TileData): { x: number; y: number } | null {
    if (tile.key) {
      const known = this.world.byKey.get(tile.key);
      if (known) return { x: known.x, y: known.y };
    }
    if (Number.isFinite(tile.x) && Number.isFinite(tile.y) && (tile.x !== 0 || tile.y !== 0)) {
      return { x: tile.x, y: tile.y };
    }
    if (Number.isFinite(tile.lat) && Number.isFinite(tile.lon)) {
      // Synthetic city tiles carry lat/lon only: project, then re-apply the
      // classifier's grid origin so the camera lands on the drawn tile grid.
      const p = project(this.projection, tile.lat, tile.lon);
      return { x: p.x + this.origin.x, y: p.y + this.origin.y };
    }
    return null;
  }

  private syncView(): ViewTransform {
    const v = this.view;
    v.scale = this.currentScale();
    v.anchorX = this.anchorX;
    v.anchorY = this.anchorY;
    v.centerX = this.camera.centerX;
    v.centerY = this.camera.centerY;
    v.width = this.cssW;
    v.height = this.cssH;
    return v;
  }

  private updateViewportSnapshot(): void {
    const v = this.view;
    viewportSnapshot.scale = v.scale;
    viewportSnapshot.anchorX = v.anchorX;
    viewportSnapshot.anchorY = v.anchorY;
    viewportSnapshot.width = v.width;
    viewportSnapshot.height = v.height;
    viewportSnapshot.centerX = v.centerX;
    viewportSnapshot.centerY = v.centerY;
    viewportSnapshot.zoom = this.camera.zoom;
    viewportSnapshot.valid = true;
  }

  /* ------------------------------------------------------------------ *
   * Camera animation & zoom
   * ------------------------------------------------------------------ */

  private animateTo(centerX: number, centerY: number, zoom: number, duration: number): void {
    const targetZoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const target = this.clampCenterFor(centerX, centerY, targetZoom);
    this.animation = null;
    if (!this.started || duration <= 0 || document.hidden) {
      this.camera.zoom = targetZoom;
      this.camera.centerX = target.x;
      this.camera.centerY = target.y;
      this.scheduleCameraChange();
      this.requestRender();
      return;
    }
    this.animation = {
      fromX: this.camera.centerX,
      fromY: this.camera.centerY,
      fromZoom: this.camera.zoom,
      toX: target.x,
      toY: target.y,
      toZoom: targetZoom,
      start: performance.now(),
      duration,
    };
    this.requestRender();
  }

  private stepAnimation(now: number): boolean {
    const anim = this.animation;
    if (!anim) return false;
    const t = clamp((now - anim.start) / Math.max(1, anim.duration), 0, 1);
    const ease = easeOutCubic(t);
    this.camera.zoom = anim.fromZoom * Math.pow(anim.toZoom / anim.fromZoom, ease);
    this.camera.centerX = anim.fromX + (anim.toX - anim.fromX) * ease;
    this.camera.centerY = anim.fromY + (anim.toY - anim.fromY) * ease;
    this.clampCenter();
    this.scheduleCameraChange();
    if (t >= 1) {
      this.animation = null;
      this.camera.centerX = anim.toX;
      this.camera.centerY = anim.toY;
      this.camera.zoom = anim.toZoom;
      this.clampCenter();
      this.scheduleCameraChange();
    }
    return true;
  }

  /** Cursor-anchored zoom: the world point under `anchor` stays put. */
  private zoomAt(targetZoom: number, anchorX: number, anchorY: number): void {
    const zoom = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(zoom - this.camera.zoom) < 1e-4) return;
    const oldScale = this.currentScale();
    const worldX = this.camera.centerX + (anchorX - this.anchorX) / oldScale;
    const worldY = this.camera.centerY + (anchorY - this.anchorY) / oldScale;
    this.camera.zoom = zoom;
    const newScale = this.currentScale();
    this.camera.centerX = worldX - (anchorX - this.anchorX) / newScale;
    this.camera.centerY = worldY - (anchorY - this.anchorY) / newScale;
    this.clampCenter();
    this.scheduleCameraChange();
    this.requestRender();
  }

  private panByScreen(dx: number, dy: number): void {
    const scale = this.currentScale();
    this.animation = null;
    this.camera.centerX += dx / scale;
    this.camera.centerY += dy / scale;
    this.clampCenter();
    this.scheduleCameraChange();
    this.requestRender();
  }

  /* ------------------------------------------------------------------ *
   * Frame loop
   * ------------------------------------------------------------------ */

  private requestRender(): void {
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (!this.started || this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.rafId = 0;
    const animating = this.stepAnimation(now);
    if (this.needsMeasure || this.dirty || animating || this.settleFrames > 0) {
      if (this.needsMeasure) {
        this.measure();
        this.needsMeasure = false;
      }
      if (this.settleFrames > 0) this.settleFrames--;
      this.renderFrame();
      this.dirty = false;
    }
    if (animating || this.settleFrames > 0) this.schedule();
  };

  private renderFrame(): void {
    const ctx = this.ctx;
    const view = this.syncView();

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = OCEAN_DEEP;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    if (this.layers.terrain) {
      this.ensureTerrainCache();
      this.blitTerrain();
    }

    this.overlay.draw(ctx, view, this.layers, this.selected, this.hovered, this.dpr);
    this.updateViewportSnapshot();
  }

  /* ------------------------------------------------------------------ *
   * Terrain cache
   * ------------------------------------------------------------------ */

  private ensureTerrainCache(): void {
    if (!this.layers.terrain) {
      this.cache = null;
      return;
    }
    const scale = this.currentScale();
    const desired = this.dpr * scale;
    if (!(desired > 0) || !Number.isFinite(desired)) return;

    const bucket = Math.ceil(Math.log(desired * 1.02) / Math.log(CACHE_STEP));
    const bucketScale = Math.pow(CACHE_STEP, bucket);

    const viewWorldW = this.cssW / scale;
    const viewWorldH = this.cssH / scale;
    const left = this.camera.centerX - this.anchorX / scale;
    const top = this.camera.centerY - this.anchorY / scale;
    const right = left + viewWorldW;
    const bottom = top + viewWorldH;

    const b = this.bounds;
    const fringe = this.layout.radius * 2;
    const worldW = b.width + fringe * 2;
    const worldH = b.height + fringe * 2;
    const overscan = cacheMargin(this.camera.zoom);
    const marginX = viewWorldW * overscan;
    const marginY = viewWorldH * overscan;

    const x0 = viewWorldW + marginX * 2 >= worldW ? b.minX - fringe : Math.max(b.minX - fringe, left - marginX);
    const x1 = viewWorldW + marginX * 2 >= worldW ? b.maxX + fringe : Math.min(b.maxX + fringe, right + marginX);
    const y0 = viewWorldH + marginY * 2 >= worldH ? b.minY - fringe : Math.max(b.minY - fringe, top - marginY);
    const y1 = viewWorldH + marginY * 2 >= worldH ? b.maxY + fringe : Math.min(b.maxY + fringe, bottom + marginY);
    if (!(x1 > x0) || !(y1 > y0)) return;

    let cacheScale = bucketScale;
    let widthPx = Math.ceil((x1 - x0) * cacheScale);
    let heightPx = Math.ceil((y1 - y0) * cacheScale);
    const dimLimit = CACHE_MAX_DIM / Math.max(widthPx, heightPx);
    const areaLimit = Math.sqrt(CACHE_MAX_PIXELS / Math.max(1, widthPx * heightPx));
    const reduce = Math.min(1, dimLimit, areaLimit);
    if (reduce < 1) {
      cacheScale *= reduce;
      widthPx = Math.ceil((x1 - x0) * cacheScale);
      heightPx = Math.ceil((y1 - y0) * cacheScale);
    }
    if (widthPx < 2 || heightPx < 2) return;

    // The cache is clamped to the map, so a viewport that is wider than the
    // map can never be "covered" in absolute terms. Compare against the part
    // of the viewport that actually lies over the map (+ fringe) instead.
    const needLeft = Math.max(left, b.minX - fringe);
    const needTop = Math.max(top, b.minY - fringe);
    const needRight = Math.min(right, b.maxX + fringe);
    const needBottom = Math.min(bottom, b.maxY + fringe);

    const existing = this.cache;
    if (
      existing &&
      existing.worldVersion === this.worldVersion &&
      existing.bucket === bucket &&
      existing.dpr === this.dpr &&
      Math.abs(existing.scale - cacheScale) < 1e-6 &&
      existing.x0 <= needLeft &&
      existing.y0 <= needTop &&
      existing.x1 >= needRight &&
      existing.y1 >= needBottom
    ) {
      return;
    }

    const canvas = existing ? existing.canvas : document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const cacheCtx = canvas.getContext('2d');
    if (!cacheCtx) return;

    // World metres → cache device pixels.
    cacheCtx.setTransform(cacheScale, 0, 0, cacheScale, -x0 * cacheScale, -y0 * cacheScale);
    cacheCtx.fillStyle = OCEAN_DEEP;
    cacheCtx.fillRect(x0, y0, x1 - x0, y1 - y0);

    const margin = this.layout.radius * 1.2;
    const paintOpts = { world: this.world, layout: this.layout, pxPerM: cacheScale };
    for (const tile of this.world.tiles) {
      if (tile.x + margin < x0 || tile.x - margin > x1) continue;
      if (tile.y + margin < y0 || tile.y - margin > y1) continue;
      paintTile(cacheCtx, tile, paintOpts);
    }

    this.cache = {
      canvas,
      scale: cacheScale,
      x0,
      y0,
      x1: x0 + widthPx / cacheScale,
      y1: y0 + heightPx / cacheScale,
      widthPx,
      heightPx,
      bucket,
      worldVersion: this.worldVersion,
      dpr: this.dpr,
    };
  }

  private blitTerrain(): void {
    const cache = this.cache;
    if (!cache) return;
    const scale = this.currentScale();
    const dx = this.anchorX + (cache.x0 - this.camera.centerX) * scale;
    const dy = this.anchorY + (cache.y0 - this.camera.centerY) * scale;
    const dw = (cache.widthPx / cache.scale) * scale;
    const dh = (cache.heightPx / cache.scale) * scale;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'medium';
    this.ctx.drawImage(cache.canvas, 0, 0, cache.widthPx, cache.heightPx, dx, dy, dw, dh);
  }

  /* ------------------------------------------------------------------ *
   * Input — pointer, wheel, touch, keyboard
   * ------------------------------------------------------------------ */

  private attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('resize', this.onWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.onWindowResize);
      this.resizeObserver.observe(this.canvas);
    }
    // Refit when the side panels collapse/expand, so the map is always
    // centred in the unobstructed part of the stage.
    if (typeof MutationObserver !== 'undefined') {
      const left = document.getElementById('sidebar-left');
      const right = document.getElementById('sidebar-right');
      if (left && right) {
        this.mutationObserver = new MutationObserver(this.onChromeChange);
        this.mutationObserver.observe(left, { attributes: true, attributeFilter: ['class'] });
        this.mutationObserver.observe(right, { attributes: true, attributeFilter: ['class'] });
      }
    }
  }

  private detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.onWindowResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.pointers.clear();
    this.drag = null;
    this.pinch = null;
  }

  private setPanning(on: boolean): void {
    this.canvas.classList.toggle('is-panning', on);
  }

  private pointerPos(event: PointerEvent): PointerPoint {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.canvas.focus({ preventScroll: true });
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture can fail if the pointer is already gone */
    }
    const point = this.pointerPos(event);
    this.pointers.set(event.pointerId, point);
    this.animation = null;

    if (this.pointers.size === 1) {
      this.drag = {
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        startCenterX: this.camera.centerX,
        startCenterY: this.camera.centerY,
        moved: false,
      };
      this.pinch = null;
      this.setPanning(true);
    } else if (this.pointers.size === 2) {
      this.beginPinch();
      this.drag = null;
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const tracked = this.pointers.get(event.pointerId);
    if (!tracked) {
      if (event.pointerType === 'mouse') this.updateHoverFromPointer(event);
      return;
    }
    const point = this.pointerPos(event);
    tracked.x = point.x;
    tracked.y = point.y;

    if (this.pinch && this.pointers.size >= 2) {
      this.updatePinch();
      return;
    }
    if (this.drag && this.drag.pointerId === event.pointerId) {
      this.updateDrag(point);
      return;
    }
    if (event.pointerType === 'mouse') this.updateHoverFromPointer(event);
  };

  private updateDrag(point: PointerPoint): void {
    const drag = this.drag;
    if (!drag) return;
    if (!drag.moved && Math.hypot(point.x - drag.startX, point.y - drag.startY) > 4) {
      drag.moved = true;
      this.changeHovered(null);
    }
    if (!drag.moved) return;
    const scale = this.currentScale();
    this.camera.centerX = drag.startCenterX - (point.x - drag.startX) / scale;
    this.camera.centerY = drag.startCenterY - (point.y - drag.startY) / scale;
    this.clampCenter();
    this.scheduleCameraChange();
    this.requestRender();
  }

  private beginPinch(): void {
    const pair = this.firstTwoPointers();
    if (!pair) return;
    const dx = pair.a.x - pair.b.x;
    const dy = pair.a.y - pair.b.y;
    this.pinch = {
      startDist: Math.max(1, Math.hypot(dx, dy)),
      startZoom: this.camera.zoom,
      startCenterX: this.camera.centerX,
      startCenterY: this.camera.centerY,
    };
    this.changeHovered(null);
  }

  private updatePinch(): void {
    const pinch = this.pinch;
    const pair = this.firstTwoPointers();
    if (!pinch || !pair) return;
    const dx = pair.a.x - pair.b.x;
    const dy = pair.a.y - pair.b.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const midX = (pair.a.x + pair.b.x) / 2;
    const midY = (pair.a.y + pair.b.y) / 2;
    const zoom = clamp(pinch.startZoom * (dist / pinch.startDist), MIN_ZOOM, MAX_ZOOM);
    const oldScale = this.fitScale * pinch.startZoom;
    const newScale = this.fitScale * zoom;
    const worldX = pinch.startCenterX + (midX - this.anchorX) / oldScale;
    const worldY = pinch.startCenterY + (midY - this.anchorY) / oldScale;
    this.camera.zoom = zoom;
    this.camera.centerX = worldX - (midX - this.anchorX) / newScale;
    this.camera.centerY = worldY - (midY - this.anchorY) / newScale;
    this.clampCenter();
    this.scheduleCameraChange();
    this.requestRender();
  }

  private firstTwoPointers(): { a: PointerPoint; b: PointerPoint } | null {
    let a: PointerPoint | null = null;
    let b: PointerPoint | null = null;
    for (const point of this.pointers.values()) {
      if (!a) a = point;
      else {
        b = point;
        break;
      }
    }
    return a && b ? { a, b } : null;
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    const wasTracked = this.pointers.delete(event.pointerId);
    try {
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* already released */
    }
    const wasPinching = this.pinch !== null;
    const drag = this.drag;

    if (this.pointers.size === 0) {
      this.drag = null;
      this.pinch = null;
      this.setPanning(false);
      if (wasTracked && !wasPinching && drag && !drag.moved) {
        const tile = this.tileAtClient(event.clientX, event.clientY);
        this.selected = tile;
        this.dirty = true;
        this.schedule();
        this.onSelect?.(tile);
      }
      return;
    }

    if (this.pointers.size === 1) {
      this.pinch = null;
      // Continue panning with the finger that is still down.
      const remaining = this.firstTwoPointers();
      const point = remaining ? remaining.a : null;
      if (point) {
        const entry = this.pointers.entries().next();
        const id = entry.done ? -1 : entry.value[0];
        this.drag = {
          pointerId: id,
          startX: point.x,
          startY: point.y,
          startCenterX: this.camera.centerX,
          startCenterY: this.camera.centerY,
          moved: true,
        };
      }
    }
  };

  private readonly onPointerLeave = (): void => {
    if (this.pointers.size === 0) this.changeHovered(null);
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const normalizer = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.cssH : 1;
    const delta = event.deltaY * normalizer;
    if (delta === 0) return;
    this.animation = null;
    const factor = Math.exp(-delta * 0.0015);
    this.zoomAt(this.camera.zoom * factor, x, y);
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const targetZoom = clamp(this.camera.zoom * 1.7, MIN_ZOOM, MAX_ZOOM);
    const oldScale = this.currentScale();
    const worldX = this.camera.centerX + (x - this.anchorX) / oldScale;
    const worldY = this.camera.centerY + (y - this.anchorY) / oldScale;
    const newScale = this.fitScale * targetZoom;
    this.animateTo(
      worldX - (x - this.anchorX) / newScale,
      worldY - (y - this.anchorY) / newScale,
      targetZoom,
      260,
    );
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement) {
      if (target.isContentEditable) return;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    }
    const step = event.shiftKey ? 260 : 90;
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft':
        this.panByScreen(-step, 0);
        break;
      case 'ArrowRight':
        this.panByScreen(step, 0);
        break;
      case 'ArrowUp':
        this.panByScreen(0, -step);
        break;
      case 'ArrowDown':
        this.panByScreen(0, step);
        break;
      case '+':
      case '=':
        this.zoomBy(1.2);
        break;
      case '-':
      case '_':
        this.zoomBy(1 / 1.2);
        break;
      case '0':
      case 'Home':
        this.recenter();
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  };

  private readonly onWindowResize = (): void => {
    this.needsMeasure = true;
    this.dirty = true;
    this.schedule();
  };

  private readonly onChromeChange = (): void => {
    const next = this.measureInsets();
    const current = this.insets;
    if (
      Math.abs(next.left - current.left) < 0.5 &&
      Math.abs(next.right - current.right) < 0.5 &&
      Math.abs(next.top - current.top) < 0.5 &&
      Math.abs(next.bottom - current.bottom) < 0.5
    ) {
      return;
    }
    this.insets = next;
    this.recomputeFit();
    this.clampCenter();
    this.cache = null;
    this.scheduleCameraChange();
    this.requestRender();
  };

  /* ------------------------------------------------------------------ *
   * Hover
   * ------------------------------------------------------------------ */

  private tileAtClient(clientX: number, clientY: number): TileData | null {
    const rect = this.canvas.getBoundingClientRect();
    return this.tileAt(rect.left, rect.top, clientX, clientY);
  }

  private tileAt(rectLeft: number, rectTop: number, clientX: number, clientY: number): TileData | null {
    const scale = this.currentScale();
    const sx = clientX - rectLeft;
    const sy = clientY - rectTop;
    const worldX = this.camera.centerX + (sx - this.anchorX) / scale;
    const worldY = this.camera.centerY + (sy - this.anchorY) / scale;
    const hex = worldToHex(
      this.layout,
      worldX - this.origin.x,
      worldY - this.origin.y,
    );
    return this.world.byKey.get(hexKey(hex.col, hex.row)) ?? null;
  }

  private updateHoverFromPointer(event: PointerEvent): void {
    this.changeHovered(this.tileAtClient(event.clientX, event.clientY));
  }

  private changeHovered(tile: TileData | null): void {
    if (tile === this.hovered) return;
    this.hovered = tile;
    this.requestRender();
    if (!this.onHover) return;
    this.clearHoverTimer();
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = null;
      this.onHover?.(this.hovered);
    }, HOVER_DEBOUNCE_MS);
  }

  private clearHoverTimer(): void {
    if (this.hoverTimer !== null) {
      window.clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Camera-change debounce
   * ------------------------------------------------------------------ */

  private scheduleCameraChange(): void {
    if (!this.onCameraChange) return;
    // Trailing debounce: during a drag the heavy panel/minimap updates wait
    // until the camera settles, so pan frames stay cheap.
    if (this.cameraTimer !== null) window.clearTimeout(this.cameraTimer);
    this.cameraTimer = window.setTimeout(() => {
      this.cameraTimer = null;
      this.onCameraChange?.(this.getCamera());
    }, CAMERA_DEBOUNCE_MS);
  }
}
