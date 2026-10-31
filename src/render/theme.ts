/**
 * Renderer palette and colour helpers.
 *
 * The terrain base colours themselves come from `src/core/terrain.ts` so the
 * canvas and the legend panel can never drift apart. This module only holds
 * the *extra* pigment the renderer needs: sea depths, surf, sand tones, yield
 * badge colours and the canvas font stacks.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Deep water used beyond the last tile and as the terrain-cache backdrop. */
export const OCEAN_DEEP = '#082337';
export const OCEAN_MID = '#0d3450';
export const OCEAN_TEAL = '#14536f';

/** Foam, surf and shallow reef water. */
export const SURF_WHITE = '#f3fbfd';
export const SHALLOW_TURQUOISE = '#58c2cf';

/** Beach / dry sand tones. */
export const SAND_LIGHT = '#eee0b5';
export const SAND_MID = '#dcc78f';
export const SAND_DARK = '#b9a06a';

/** Civ yield colours (kept in sync with the CSS custom properties). */
export const YIELD_FOOD = '#7cb342';
export const YIELD_FOOD_DARK = '#4a7a22';
export const YIELD_PRODUCTION = '#c98b3c';
export const YIELD_PRODUCTION_DARK = '#7d4f1b';
export const YIELD_GOLD = '#e8c34a';
export const YIELD_GOLD_DARK = '#8a6a18';
export const YIELD_GLYPH = '#fff9e9';

/** Territory border colours, handed out to cities in order. */
export const CITY_COLORS: readonly string[] = [
  '#f0d27a',
  '#7ecbd6',
  '#e59a76',
  '#b9d98b',
  '#d5a6e0',
  '#f0b0a0',
];

/** Font stacks — Palatino-ish for Civ chrome, system UI for small numerals. */
export const FONT_DISPLAY =
  '"Palatino Linotype", "Book Antiqua", Palatino, "Iowan Old Style", Georgia, "Times New Roman", serif';
export const FONT_UI =
  '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';

const HEX_CACHE = new Map<string, Rgb>();

export function hexToRgb(hex: string): Rgb {
  const cached = HEX_CACHE.get(hex);
  if (cached) return cached;
  let value = hex.trim();
  if (value.startsWith('#')) value = value.slice(1);
  if (value.length === 3) {
    value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
  }
  const parsed = Number.parseInt(value, 16);
  const rgb: Rgb = Number.isFinite(parsed)
    ? { r: (parsed >> 16) & 0xff, g: (parsed >> 8) & 0xff, b: parsed & 0xff }
    : { r: 0, g: 0, b: 0 };
  HEX_CACHE.set(hex, rgb);
  return rgb;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

function css(r: number, g: number, b: number): string {
  return `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
}

/** Darken (amount < 0) or lighten (amount > 0) a hex colour. */
export function shade(hex: string, amount: number): string {
  const { r, g, b } = hexToRgb(hex);
  const target = amount >= 0 ? 255 : 0;
  const t = Math.min(1, Math.abs(amount));
  return css(r + (target - r) * t, g + (target - g) * t, b + (target - b) * t);
}

/** Linear blend between two hex colours. */
export function mixHex(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return css(ca.r + (cb.r - ca.r) * t, ca.g + (cb.g - ca.g) * t, ca.b + (cb.b - ca.b) * t);
}

/** Hex colour → `rgba()` string with the given alpha. */
export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Grey-ish ink used for outlines, shadows and halos. */
export const INK = '#141008';
export const INK_SOFT = 'rgba(16,12,6,0.55)';
