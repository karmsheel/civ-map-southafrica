/**
 * Canvas painter for a translated world.
 * Terrain is cached for the country view; zooming in draws the visible hexes
 * live so they stay crisp.
 */

import { axialToOffset, hexKey, offsetToAxial, worldToHex } from '../core/hex.ts';
import type { Point } from '../core/geo.ts';
import { PROVINCE_COLOR, TERRAIN, type CommodityId } from '../overlay/rules.ts';
import type { GameCity, GameTile, GameWorld } from '../overlay/translate.ts';

export type LensId = 'terrain' | 'population' | 'economy' | 'elevation' | 'rain' | 'provinces';

export const LENSES: Array<{ id: LensId; name: string; hint: string }> = [
  { id: 'terrain', name: 'Terrain', hint: 'Game reading of elevation and rain' },
  { id: 'population', name: 'People', hint: 'Census totals, spread across hexes' },
  { id: 'economy', name: 'Gold', hint: 'Provincial GDP, allocated not measured' },
  { id: 'elevation', name: 'Height', hint: 'Metres, from the elevation grid' },
  { id: 'rain', name: 'Rain', hint: 'mm/year, 2018–2020' },
  { id: 'provinces', name: 'Provinces', hint: 'Nine provinces' },
];

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface MapHooks {
  onHover(tile: GameTile | null): void;
  onSelect(tile: GameTile | null): void;
}

const GLYPH: Record<CommodityId, string> = {
  gold: 'Au',
  platinum: 'Pt',
  diamond: 'Di',
  coal: 'C',
  iron: 'Fe',
  chrome: 'Cr',
  manganese: 'Mn',
  copper: 'Cu',
  uranium: 'U',
  nickel: 'Ni',
  ore: '•',
};

function mix(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const t = amount < 0 ? 0 : 255;
  const k = Math.abs(amount);
  const rr = Math.round(r + (t - r) * k);
  const gg = Math.round(g + (t - g) * k);
  const bb = Math.round(b + (t - b) * k);
  return `rgb(${rr},${gg},${bb})`;
}

function ramp(stops: string[], t: number): string {
  const u = Math.max(0, Math.min(0.999, t));
  const x = u * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  const a = parseInt(stops[i].slice(1), 16);
  const b = parseInt(stops[i + 1].slice(1), 16);
  const ch = (shift: number) => {
    const av = (a >> shift) & 255;
    const bv = (b >> shift) & 255;
    return Math.round(av + (bv - av) * f);
  };
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

const HEX_COS = Array.from({ length: 6 }, (_, i) => Math.cos((Math.PI / 180) * (60 * i - 30)));
const HEX_SIN = Array.from({ length: 6 }, (_, i) => Math.sin((Math.PI / 180) * (60 * i - 30)));
// Axial neighbor across edge e (corner e -> corner (e + 1) % 6) for pointy-top hexes (+x east, +y south).
const EDGE_AXIAL_DQ = [1, 0, -1, -1, 0, 1];
const EDGE_AXIAL_DR = [0, 1, 1, 0, -1, -1];

export class MapView {
  private camera: Camera = { x: 0, y: 0, zoom: 1 };
  private lens: LensId = 'terrain';
  private hovered: GameTile | null = null;
  private selected: GameTile | null = null;
  private cache: HTMLCanvasElement | null = null;
  private cacheMeta: { minX: number; minY: number; ppm: number } | null = null;
  private coastEdges: Float32Array = new Float32Array(0);
  private provinceEdges: Float32Array = new Float32Array(0);
  private markedTiles: GameTile[] = [];
  private dpr = 1;
  private cssWidth = 1;
  private bodyFont = 'sans-serif';
  private rafId: number | null = null;
  private dragging = false;
  private dragX = 0;
  private dragY = 0;
  private dragCamX = 0;
  private dragCamY = 0;
  private popMax = 1;
  private gdpMax = 1;
  private elevMax = 1;
  private rainMax = 1;

  constructor(
    private canvas: HTMLCanvasElement,
    private world: GameWorld,
    private hooks: MapHooks,
  ) {
    this.bodyFont = getComputedStyle(document.body).fontFamily || 'sans-serif';
    this.bind();
    this.prepareWorld();
    this.fit();
    this.draw();
  }

  setWorld(world: GameWorld): void {
    this.world = world;
    this.hovered = null;
    this.selected = null;
    this.cache = null;
    this.prepareWorld();
    this.fit();
    this.draw();
  }

  setLens(lens: LensId): void {
    if (lens === this.lens) return;
    this.lens = lens;
    this.cache = null;
    this.draw();
  }

  getLens(): LensId {
    return this.lens;
  }

  focus(x: number, y: number, hexPx = 42): void {
    this.camera.x = x;
    this.camera.y = y;
    this.camera.zoom = hexPx / this.world.layout.width;
    this.draw();
  }

  fit(): void {
    const land = this.world.tiles.filter((t) => t.kind !== 'water');
    if (land.length === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const t of land) {
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.y > maxY) maxY = t.y;
    }
    const pad = this.world.layout.width * 1.4;
    minX -= pad;
    maxX += pad;
    minY -= pad;
    maxY += pad;
    const { width, height } = this.canvas;
    const zx = width / Math.max(1, maxX - minX);
    const zy = height / Math.max(1, maxY - minY);
    this.camera = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom: Math.min(zx, zy) };
  }

  selectCity(city: GameCity): void {
    const tile = this.world.byKey.get(city.hexKey);
    if (!tile) return;
    this.selected = tile;
    this.focus(tile.x, tile.y, 48);
    this.hooks.onSelect(tile);
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.cssWidth = Math.max(1, rect.width);
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.dpr = this.canvas.width / this.cssWidth;
    this.draw();
  }

  private scheduleDraw(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.draw();
    });
  }

  private prepareWorld(): void {
    this.measure();
    this.buildBorders();
    this.markedTiles = this.world.tiles.filter(
      (t) => t.kind === 'land' && (t.wonderName || t.commodity || t.airportName || t.portName),
    );
  }

  private buildBorders(): void {
    const coast: number[] = [];
    const province: number[] = [];
    const r = this.world.layout.radius;
    const byKey = this.world.byKey;
    for (const tile of this.world.tiles) {
      if (tile.kind === 'water') continue;
      const axial = offsetToAxial(tile);
      for (let e = 0; e < 6; e++) {
        const nb = axialToOffset({ q: axial.q + EDGE_AXIAL_DQ[e], r: axial.r + EDGE_AXIAL_DR[e] });
        const other = byKey.get(hexKey(nb.col, nb.row));
        let kind: 'coast' | 'province' | null = null;
        if (!other || other.kind === 'water') {
          kind = 'coast';
        } else if (other.provinceId !== tile.provinceId) {
          if (tile.key < other.key) kind = 'province';
        }
        if (!kind) continue;
        const eNext = (e + 1) % 6;
        const ax = tile.x + r * HEX_COS[e];
        const ay = tile.y + r * HEX_SIN[e];
        const bx = tile.x + r * HEX_COS[eNext];
        const by = tile.y + r * HEX_SIN[eNext];
        const target = kind === 'coast' ? coast : province;
        target.push(ax, ay, bx, by);
      }
    }
    this.coastEdges = Float32Array.from(coast);
    this.provinceEdges = Float32Array.from(province);
  }

  private measure(): void {
    let popMax = 1;
    let gdpMax = 1;
    let elevMax = 1;
    let rainMax = 1;
    for (const t of this.world.tiles) {
      if (t.population > popMax) popMax = t.population;
      if (t.gdpZar > gdpMax) gdpMax = t.gdpZar;
      if (t.elevM > elevMax) elevMax = t.elevM;
      if (t.rainMm != null && t.rainMm > rainMax) rainMax = t.rainMm;
    }
    this.popMax = popMax;
    this.gdpMax = gdpMax;
    this.elevMax = elevMax;
    this.rainMax = rainMax;
  }

  private bind(): void {
    this.canvas.addEventListener('pointerdown', (ev) => {
      this.dragging = true;
      this.dragX = ev.clientX;
      this.dragY = ev.clientY;
      this.dragCamX = this.camera.x;
      this.dragCamY = this.camera.y;
      this.canvas.setPointerCapture(ev.pointerId);
    });
    this.canvas.addEventListener('pointermove', (ev) => {
      if (this.dragging) {
        this.camera.x = this.dragCamX - ((ev.clientX - this.dragX) * this.dpr) / this.camera.zoom;
        this.camera.y = this.dragCamY - ((ev.clientY - this.dragY) * this.dpr) / this.camera.zoom;
        this.scheduleDraw();
        return;
      }
      const tile = this.pick(ev.clientX, ev.clientY);
      if (tile?.key !== this.hovered?.key) {
        this.hovered = tile;
        this.hooks.onHover(tile);
        this.scheduleDraw();
      }
    });
    this.canvas.addEventListener('pointerup', (ev) => {
      const moved = Math.hypot(ev.clientX - this.dragX, ev.clientY - this.dragY);
      this.dragging = false;
      if (moved < 5) {
        this.selected = this.pick(ev.clientX, ev.clientY);
        this.hooks.onSelect(this.selected);
        this.draw();
      }
    });
    this.canvas.addEventListener('pointerleave', () => {
      if (this.hovered) {
        this.hovered = null;
        this.hooks.onHover(null);
        this.draw();
      }
    });
    this.canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const before = this.eventToWorld(ev.clientX, ev.clientY);
        const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
        const hexPx = this.world.layout.width * this.camera.zoom * factor;
        if (hexPx < 1.2 || hexPx > 220) return;
        this.camera.zoom *= factor;
        const after = this.eventToWorld(ev.clientX, ev.clientY);
        this.camera.x += before.x - after.x;
        this.camera.y += before.y - after.y;
        this.scheduleDraw();
      },
      { passive: false },
    );
    window.addEventListener('keydown', (ev) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      const step = this.world.layout.width * 1.5;
      if (ev.key === 'ArrowLeft') this.camera.x -= step;
      else if (ev.key === 'ArrowRight') this.camera.x += step;
      else if (ev.key === 'ArrowUp') this.camera.y -= step;
      else if (ev.key === 'ArrowDown') this.camera.y += step;
      else if (ev.key === '+' || ev.key === '=') this.camera.zoom *= 1.15;
      else if (ev.key === '-' || ev.key === '_') this.camera.zoom /= 1.15;
      else if (ev.key === 'Escape') {
        this.selected = null;
        this.hooks.onSelect(null);
      } else return;
      ev.preventDefault();
      this.draw();
    });
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  private eventToWorld(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const sx = (clientX - rect.left) * dpr;
    const sy = (clientY - rect.top) * dpr;
    return {
      x: (sx - this.canvas.width / 2) / this.camera.zoom + this.camera.x,
      y: (sy - this.canvas.height / 2) / this.camera.zoom + this.camera.y,
    };
  }

  private pick(clientX: number, clientY: number): GameTile | null {
    const p = this.eventToWorld(clientX, clientY);
    const hex = worldToHex(this.world.layout, p.x, p.y);
    return this.world.byKey.get(hexKey(hex.col, hex.row)) ?? null;
  }

  private colorOf(tile: GameTile): string {
    if (tile.kind === 'water') return TERRAIN[tile.terrain].color;
    if (tile.kind === 'foreign') return TERRAIN.foreign.color;
    let base = TERRAIN[tile.terrain].color;
    if (this.lens === 'population') {
      base = ramp(['#1c2a22', '#3d6b3a', '#c6a24a', '#f4dc95'], Math.log1p(tile.population) / Math.log1p(this.popMax));
    } else if (this.lens === 'economy') {
      base = ramp(['#241c12', '#7a5a28', '#e0b44a', '#fff1c2'], Math.log1p(tile.gdpZar) / Math.log1p(this.gdpMax));
    } else if (this.lens === 'elevation') {
      const t = Math.max(0, tile.elevM) / this.elevMax;
      base = ramp(['#1d4e3a', '#7d9a48', '#c2a15c', '#8a8078', '#f2f4f6'], t);
    } else if (this.lens === 'rain') {
      const t = tile.rainMm == null ? 0 : tile.rainMm / this.rainMax;
      base = ramp(['#c4a36a', '#8a9a48', '#2f6f8f', '#16324a'], t);
    } else if (this.lens === 'provinces' && tile.provinceId) {
      base = PROVINCE_COLOR[tile.provinceId] ?? base;
    }
    if (tile.kind === 'land' && this.lens === 'terrain') {
      const east = this.world.byKey.get(hexKey(tile.col + 1, tile.row));
      const west = this.world.byKey.get(hexKey(tile.col - 1, tile.row));
      const dz = (east && east.kind === 'land' ? east.elevM : tile.elevM) - (west && west.kind === 'land' ? west.elevM : tile.elevM);
      const k = Math.max(-0.22, Math.min(0.18, -dz / 900));
      base = mix(base, k);
    }
    return base;
  }

  private hexPx(): number {
    return (this.world.layout.width * this.camera.zoom) / this.dpr;
  }

  private draw(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = this.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0c1c28';
    ctx.fillRect(0, 0, width, height);
    const live = this.hexPx() >= 16;
    if (!live) this.blitCache(ctx);
    else this.drawVisible(ctx);
    this.drawBorders(ctx, live);
    this.drawMarks(ctx);
    this.drawBanners(ctx);
    this.drawRing(ctx, this.hovered, 'rgba(244,220,149,0.85)');
    this.drawRing(ctx, this.selected, '#f4dc95');
  }

  private worldSpan(): { minX: number; maxX: number; minY: number; maxY: number } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const t of this.world.tiles) {
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.y < minY) minY = t.y;
      if (t.y > maxY) maxY = t.y;
    }
    const pad = this.world.layout.radius;
    return { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad };
  }

  private ensureCache(): void {
    if (this.cache && this.cacheMeta) return;
    const span = this.worldSpan();
    const target = 1600;
    const ppm = target / Math.max(1, span.maxX - span.minX);
    const w = Math.max(2, Math.ceil((span.maxX - span.minX) * ppm));
    const h = Math.max(2, Math.ceil((span.maxY - span.minY) * ppm));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0c1c28';
    ctx.fillRect(0, 0, w, h);
    const radius = this.world.layout.radius * ppm;
    for (const tile of this.world.tiles) {
      const cx = (tile.x - span.minX) * ppm;
      const cy = (tile.y - span.minY) * ppm;
      this.pathHex(ctx, cx, cy, radius);
      ctx.fillStyle = this.colorOf(tile);
      ctx.fill();
    }
    this.cache = canvas;
    this.cacheMeta = { minX: span.minX, minY: span.minY, ppm };
  }

  private blitCache(ctx: CanvasRenderingContext2D): void {
    this.ensureCache();
    if (!this.cache || !this.cacheMeta) return;
    const { minX, minY, ppm } = this.cacheMeta;
    const scale = this.camera.zoom / ppm;
    const dx = this.canvas.width / 2 - (this.camera.x - minX) * this.camera.zoom;
    const dy = this.canvas.height / 2 - (this.camera.y - minY) * this.camera.zoom;
    ctx.imageSmoothingEnabled = scale < 1.4;
    ctx.drawImage(this.cache, dx, dy, this.cache.width * scale, this.cache.height * scale);
  }

  private drawVisible(ctx: CanvasRenderingContext2D): void {
    const corners = [
      this.eventFromPixel(0, 0),
      this.eventFromPixel(this.canvas.width, 0),
      this.eventFromPixel(0, this.canvas.height),
      this.eventFromPixel(this.canvas.width, this.canvas.height),
    ];
    let minC = Infinity;
    let maxC = -Infinity;
    let minR = Infinity;
    let maxR = -Infinity;
    for (const p of corners) {
      const h = worldToHex(this.world.layout, p.x, p.y);
      minC = Math.min(minC, h.col);
      maxC = Math.max(maxC, h.col);
      minR = Math.min(minR, h.row);
      maxR = Math.max(maxR, h.row);
    }
    const radius = this.world.layout.radius * this.camera.zoom;
    for (let row = minR - 1; row <= maxR + 1; row++) {
      for (let col = minC - 1; col <= maxC + 1; col++) {
        const tile = this.world.byKey.get(hexKey(col, row));
        if (!tile) continue;
        const sx = (tile.x - this.camera.x) * this.camera.zoom + this.canvas.width / 2;
        const sy = (tile.y - this.camera.y) * this.camera.zoom + this.canvas.height / 2;
        this.pathHex(ctx, sx, sy, radius);
        ctx.fillStyle = this.colorOf(tile);
        ctx.fill();
        if (radius > 11) {
          ctx.strokeStyle = 'rgba(8,12,16,0.35)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
  }

  private eventFromPixel(px: number, py: number): Point {
    return {
      x: (px - this.canvas.width / 2) / this.camera.zoom + this.camera.x,
      y: (py - this.canvas.height / 2) / this.camera.zoom + this.camera.y,
    };
  }

  private pathHex(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
    ctx.beginPath();
    ctx.moveTo(cx + radius * HEX_COS[0], cy + radius * HEX_SIN[0]);
    for (let i = 1; i < 6; i++) {
      ctx.lineTo(cx + radius * HEX_COS[i], cy + radius * HEX_SIN[i]);
    }
    ctx.closePath();
  }

  private toScreen(x: number, y: number): Point {
    return {
      x: (x - this.camera.x) * this.camera.zoom + this.canvas.width / 2,
      y: (y - this.camera.y) * this.camera.zoom + this.canvas.height / 2,
    };
  }

  private strokeEdgeBuffer(ctx: CanvasRenderingContext2D, edges: Float32Array, style: string): void {
    if (edges.length === 0) return;
    const zoom = this.camera.zoom;
    const camX = this.camera.x;
    const camY = this.camera.y;
    const halfW = this.canvas.width / 2;
    const halfH = this.canvas.height / 2;
    const maxW = this.canvas.width + 20;
    const maxH = this.canvas.height + 20;
    ctx.strokeStyle = style;
    ctx.beginPath();
    for (let i = 0; i < edges.length; i += 4) {
      const sax = (edges[i] - camX) * zoom + halfW;
      const say = (edges[i + 1] - camY) * zoom + halfH;
      const sbx = (edges[i + 2] - camX) * zoom + halfW;
      const sby = (edges[i + 3] - camY) * zoom + halfH;
      if ((sax < -20 && sbx < -20) || (sax > maxW && sbx > maxW)) continue;
      if ((say < -20 && sby < -20) || (say > maxH && sby > maxH)) continue;
      ctx.moveTo(sax, say);
      ctx.lineTo(sbx, sby);
    }
    ctx.stroke();
  }

  private drawBorders(ctx: CanvasRenderingContext2D, live: boolean): void {
    if (!live && this.hexPx() < 3) return;
    ctx.save();
    ctx.lineWidth = Math.max(1.2, this.hexPx() * 0.08);
    ctx.lineJoin = 'round';
    this.strokeEdgeBuffer(ctx, this.coastEdges, 'rgba(232,214,170,0.55)');
    this.strokeEdgeBuffer(ctx, this.provinceEdges, 'rgba(200,163,74,0.7)');
    ctx.restore();
  }

  private drawMarks(ctx: CanvasRenderingContext2D): void {
    const px = this.hexPx();
    if (px < 8) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${Math.max(9, px * 0.28)}px ${this.bodyFont}`;
    for (const tile of this.markedTiles) {
      const s = this.toScreen(tile.x, tile.y);
      if (s.x < -20 || s.y < -20 || s.x > this.canvas.width + 20 || s.y > this.canvas.height + 20) continue;
      if (tile.wonderName && px >= 8) {
        ctx.fillStyle = '#f4dc95';
        ctx.beginPath();
        ctx.arc(s.x, s.y - px * 0.22, Math.max(2.2, px * 0.09), 0, Math.PI * 2);
        ctx.fill();
      }
      if (px < 14) continue;
      const label = tile.commodity ? GLYPH[tile.commodity] : tile.airportName ? 'Ap' : tile.portName ? 'Po' : '';
      if (!label) continue;
      ctx.fillStyle = 'rgba(12,16,18,0.72)';
      ctx.fillRect(s.x - px * 0.22, s.y + px * 0.02, px * 0.44, px * 0.28);
      ctx.fillStyle = '#f4dc95';
      ctx.fillText(label, s.x, s.y + px * 0.16);
    }
    ctx.restore();
  }

  private drawBanners(ctx: CanvasRenderingContext2D): void {
    const px = this.hexPx();
    const limit = px >= 28 ? 80 : px >= 14 ? 24 : 12;
    const cities = this.world.cities.slice(0, limit);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const placed: Array<{ x: number; y: number }> = [];
    const font = "'Palatino Linotype', Palatino, Georgia, serif";
    for (const city of cities) {
      if (px < 22 && city.bannerPop < 900_000) continue;
      const tile = this.world.byKey.get(city.hexKey);
      if (!tile) continue;
      const s = this.toScreen(tile.x, tile.y - this.world.layout.radius * 0.15);
      if (s.x < -80 || s.y < -40 || s.x > this.canvas.width + 80 || s.y > this.canvas.height + 40) continue;
      if (placed.some((p) => Math.hypot(p.x - s.x, p.y - s.y) < Math.max(88, px * 2.6))) continue;
      placed.push(s);
      const name = city.name;
      ctx.font = `600 ${Math.max(11, Math.min(16, px * 0.42))}px ${font}`;
      const w = Math.max(54, ctx.measureText(name).width + 16);
      const h = px >= 18 ? 28 : 18;
      const x = s.x - w / 2;
      const y = s.y - this.world.layout.radius * this.camera.zoom - h - 4;
      ctx.fillStyle = 'rgba(16,20,24,0.88)';
      ctx.strokeStyle = 'rgba(200,163,74,0.85)';
      ctx.lineWidth = 1;
      roundRect(ctx, x, y, w, h, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#efe3c6';
      ctx.fillText(name, s.x, y + (px >= 18 ? 11 : h / 2));
      if (px >= 18) {
        ctx.font = `11px ${font}`;
        ctx.fillStyle = '#c8a34a';
        ctx.fillText(formatBannerPop(city.bannerPop), s.x, y + 22);
      }
    }
    ctx.restore();
  }

  private drawRing(ctx: CanvasRenderingContext2D, tile: GameTile | null, color: string): void {
    if (!tile) return;
    const s = this.toScreen(tile.x, tile.y);
    const radius = this.world.layout.radius * this.camera.zoom;
    this.pathHex(ctx, s.x, s.y, radius * 0.92);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, radius * 0.08);
    ctx.stroke();
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function formatBannerPop(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}
