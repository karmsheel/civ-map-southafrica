import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Facts, FactsMeta } from '../src/facts/types.ts';
import { translate } from '../src/overlay/translate.ts';
import { reportResolution } from '../src/overlay/study.ts';

function loadFacts(): Facts {
  const meta = JSON.parse(readFileSync('public/data/sa/facts.json', 'utf8')) as FactsMeta;
  const elev = readFileSync('public/data/sa/elev.bin');
  const mask = readFileSync('public/data/sa/mask.bin');
  return {
    ...meta,
    elevation: new Int16Array(elev.buffer, elev.byteOffset, elev.byteLength / 2),
    mask: new Uint8Array(mask.buffer, mask.byteOffset, mask.byteLength),
  };
}

describe('committed South Africa facts', () => {
  const facts = loadFacts();

  it('keeps the fact store free of game fields', () => {
    expect(facts.schema).toBe('sa-civ-facts/1');
    expect(facts.provinces).toHaveLength(9);
    expect(facts.districts.filter((d) => d.metro)).toHaveLength(8);
    expect(facts.provinces[0]).not.toHaveProperty('yields');
    expect(facts.notes.some((n) => n.includes('Hex size is chosen later'))).toBe(true);
  });

  it('translates 25 km hexes without inventing a second GDP', () => {
    const world = translate(facts, 25);
    const expected = facts.provinces.reduce((sum, p) => sum + p.gdpZarMillion, 0) * 1_000_000;
    expect(world.landTiles).toBeGreaterThan(1500);
    expect(world.landTiles).toBeLessThan(4000);
    expect(world.gdpZar).toBeCloseTo(expected, -6);
    expect(world.population).toBeGreaterThan(60_000_000);
    expect(world.cities.some((c) => c.name === 'Johannesburg' && c.bannerSource === 'census-metro')).toBe(true);
    const jhb = world.cities.find((c) => c.name === 'Johannesburg');
    expect(jhb?.bannerPop).toBe(4_803_262);
  });

  it('splits Johannesburg and Soweto once the hex is 10 km', () => {
    const at25 = reportResolution(facts, 25);
    const at10 = reportResolution(facts, 10);
    const pair = (r: typeof at25) => r.pairs.find((p) => p.a === 'Johannesburg' && p.b === 'Soweto');
    const coarse = pair(at25);
    const fine = pair(at10);
    expect(coarse?.km).toBeGreaterThan(8);
    expect(coarse?.km).toBeLessThan(25);
    expect(fine!.hexes).toBeGreaterThanOrEqual(coarse!.hexes);
    expect(at10.landHexes).toBeGreaterThan(at25.landHexes * 4);
  });
});
