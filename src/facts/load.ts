/**
 * Load the committed fact store. No game vocabulary crosses this boundary.
 */

import type { Facts, FactsMeta } from './types.ts';

export async function loadFacts(base = import.meta.env.BASE_URL || './'): Promise<Facts> {
  const root = base.endsWith('/') ? base : `${base}/`;
  const [metaRes, elevRes, maskRes] = await Promise.all([
    fetch(`${root}data/sa/facts.json`),
    fetch(`${root}data/sa/elev.bin`),
    fetch(`${root}data/sa/mask.bin`),
  ]);
  if (!metaRes.ok) throw new Error(`facts.json HTTP ${metaRes.status}`);
  if (!elevRes.ok) throw new Error(`elev.bin HTTP ${elevRes.status}`);
  if (!maskRes.ok) throw new Error(`mask.bin HTTP ${maskRes.status}`);
  const meta = (await metaRes.json()) as FactsMeta;
  if (meta.schema !== 'sa-civ-facts/1') {
    throw new Error(`unexpected facts schema ${meta.schema}`);
  }
  const elevBuf = await elevRes.arrayBuffer();
  const maskBuf = await maskRes.arrayBuffer();
  const expected = meta.grid.cols * meta.grid.rows;
  if (elevBuf.byteLength !== expected * 2) {
    throw new Error(`elev.bin is ${elevBuf.byteLength} bytes, expected ${expected * 2}`);
  }
  if (maskBuf.byteLength !== expected) {
    throw new Error(`mask.bin is ${maskBuf.byteLength} bytes, expected ${expected}`);
  }
  return {
    ...meta,
    elevation: new Int16Array(elevBuf),
    mask: new Uint8Array(maskBuf),
  };
}
