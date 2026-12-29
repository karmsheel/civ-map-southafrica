/**
 * Load the committed fact store. No game vocabulary crosses this boundary.
 *
 * Uses compressed binary packs (`grid-coarse.pack` for instant 25 km boot,
 * `grid.pack` for the full 0.01° lossless grid) and falls back to raw
 * `elev.bin` + `mask.bin` if DecompressionStream is unavailable.
 */

import type { Facts, FactsMeta } from './types.ts';

export type GridDetail = 'coarse' | 'full';

export interface UnpackedGrid {
  stride: number;
  cols: number;
  rows: number;
  mask: Uint8Array;
  elevation: Int16Array;
}

interface LoadedMeta {
  meta: FactsMeta;
  root: string;
  detail: GridDetail;
}

const PACK_MAGIC = 0x52474153; // "SAGR" little-endian
const loadedState = new WeakMap<Facts, LoadedMeta>();

async function gunzipIfNeeded(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream unavailable');
    }
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }
  return buf;
}

export async function unpackGridPack(buf: ArrayBuffer): Promise<UnpackedGrid> {
  const raw = await gunzipIfNeeded(buf);
  if (raw.byteLength < 12) throw new Error('grid pack truncated');
  const view = new DataView(raw);
  if (view.getUint32(0, true) !== PACK_MAGIC) {
    throw new Error('unexpected grid pack magic');
  }
  const version = view.getUint8(4);
  if (version !== 1) throw new Error(`unsupported grid pack version ${version}`);
  const stride = view.getUint8(5);
  const cols = view.getUint16(6, true);
  const rows = view.getUint16(8, true);
  const n = cols * rows;
  if (raw.byteLength !== 12 + n * 3) {
    throw new Error(`grid pack payload is ${raw.byteLength} bytes, expected ${12 + n * 3}`);
  }
  const bytes = new Uint8Array(raw);
  const mask = bytes.slice(12, 12 + n);
  const loOff = 12 + n;
  const hiOff = 12 + n * 2;
  const elevation = new Int16Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const delta = bytes[loOff + i] | (bytes[hiOff + i] << 8);
    prev = ((prev + delta) << 16) >> 16;
    elevation[i] = prev;
  }
  return { stride, cols, rows, mask, elevation };
}

async function fetchPack(root: string, detail: GridDetail): Promise<UnpackedGrid | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  const name = detail === 'coarse' ? 'grid-coarse.pack' : 'grid.pack';
  try {
    const res = await fetch(`${root}data/sa/${name}`);
    if (!res.ok) return null;
    return await unpackGridPack(await res.arrayBuffer());
  } catch {
    return null;
  }
}

async function fetchRawGrid(root: string, meta: FactsMeta): Promise<UnpackedGrid> {
  const [elevRes, maskRes] = await Promise.all([
    fetch(`${root}data/sa/elev.bin`),
    fetch(`${root}data/sa/mask.bin`),
  ]);
  if (!elevRes.ok) throw new Error(`elev.bin HTTP ${elevRes.status}`);
  if (!maskRes.ok) throw new Error(`mask.bin HTTP ${maskRes.status}`);
  const [elevBuf, maskBuf] = await Promise.all([elevRes.arrayBuffer(), maskRes.arrayBuffer()]);
  const expected = meta.grid.cols * meta.grid.rows;
  if (elevBuf.byteLength !== expected * 2) {
    throw new Error(`elev.bin is ${elevBuf.byteLength} bytes, expected ${expected * 2}`);
  }
  if (maskBuf.byteLength !== expected) {
    throw new Error(`mask.bin is ${maskBuf.byteLength} bytes, expected ${expected}`);
  }
  return {
    stride: 1,
    cols: meta.grid.cols,
    rows: meta.grid.rows,
    elevation: new Int16Array(elevBuf),
    mask: new Uint8Array(maskBuf),
  };
}

function buildFacts(meta: FactsMeta, grid: UnpackedGrid, root: string): Facts {
  const detail: GridDetail = grid.stride === 1 ? 'full' : 'coarse';
  const facts: Facts = {
    ...meta,
    grid: {
      ...meta.grid,
      stepDeg: Number((meta.grid.stepDeg * grid.stride).toFixed(6)),
      cols: grid.cols,
      rows: grid.rows,
    },
    elevation: grid.elevation,
    mask: grid.mask,
  };
  loadedState.set(facts, { meta, root, detail });
  return facts;
}

export function isFullGrid(facts: Facts): boolean {
  return loadedState.get(facts)?.detail !== 'coarse';
}

export async function loadFacts(
  base = import.meta.env.BASE_URL || './',
  options?: { detail?: GridDetail },
): Promise<Facts> {
  const root = base.endsWith('/') ? base : `${base}/`;
  const want: GridDetail = options?.detail ?? 'full';
  const [metaRes, packed] = await Promise.all([
    fetch(`${root}data/sa/facts.json`),
    fetchPack(root, want),
  ]);
  if (!metaRes.ok) throw new Error(`facts.json HTTP ${metaRes.status}`);
  const meta = (await metaRes.json()) as FactsMeta;
  if (meta.schema !== 'sa-civ-facts/1') {
    throw new Error(`unexpected facts schema ${meta.schema}`);
  }
  const grid = packed ?? (await fetchRawGrid(root, meta));
  return buildFacts(meta, grid, root);
}

/** Upgrade a coarse-booted fact store to the full 0.01° lossless grid. */
export async function ensureFullFacts(facts: Facts): Promise<Facts> {
  const state = loadedState.get(facts);
  if (!state || state.detail === 'full') return facts;
  const grid = (await fetchPack(state.root, 'full')) ?? (await fetchRawGrid(state.root, state.meta));
  return buildFacts(state.meta, grid, state.root);
}
