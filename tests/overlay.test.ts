import { describe, expect, it } from 'vitest';
import type { Facts } from '../src/facts/types.ts';
import { commodityFrom, airportVisible, classifyTerrain } from '../src/overlay/rules.ts';
import { translate, placeHexDistance } from '../src/overlay/translate.ts';
import { sharedBanners } from '../src/overlay/study.ts';

function fixture(): Facts {
  const cols = 30;
  const rows = 30;
  const mask = new Uint8Array(cols * rows);
  const elevation = new Int16Array(cols * rows);
  for (let r = 8; r < 22; r++) {
    for (let c = 8; c < 22; c++) {
      mask[r * cols + c] = 1;
      elevation[r * cols + c] = 1400;
    }
  }
  elevation[15 * cols + 15] = 2100;
  return {
    schema: 'sa-civ-facts/1',
    generatedAt: '2026-01-01T00:00:00Z',
    grid: { stepDeg: 0.05, originLon: 27.2, originLat: -25.4, cols, rows, elevUnit: 'm', nodata: 0 },
    anchor: { lat: -26.15, lon: 27.95 },
    country: { name: 'Fixture', iso: 'ZA', rings: [] },
    provinces: [
      {
        id: 'GT',
        name: 'Gauteng',
        sourceName: 'Gauteng',
        population: 100_000,
        populationYear: 2022,
        gdpZarMillion: 1_000,
        gdpYear: 2023,
        largestIndustry: 'finance, real estate and business services',
        largestIndustrySharePct: 27,
        rings: [],
      },
    ],
    districts: [{ id: 'd00', name: 'Test', provinceId: 'GT', metro: false, rings: [] }],
    neighbours: [],
    places: [
      {
        id: 'a',
        name: 'Alpha',
        lat: -26.15,
        lon: 27.95,
        feature: 'PPLA',
        provinceId: 'GT',
        geonamesPop: 80_000,
        role: 'provincial-capital',
      },
      {
        id: 'b',
        name: 'Beta',
        lat: -26.15,
        lon: 27.95 + 8 / (111.32 * Math.cos((26.15 * Math.PI) / 180)),
        feature: 'PPL',
        provinceId: 'GT',
        geonamesPop: 60_000,
        role: 'town',
      },
    ],
    airports: [],
    plants: [],
    parks: [],
    mines: [{ id: 'm', name: 'Test Gold Mine', lat: -26.15, lon: 27.95, kind: 'mine', resource: 'gold' }],
    ports: [],
    universities: [],
    sources: [],
    notes: [],
    elevation,
    mask,
  };
}

describe('translation is separate from facts', () => {
  it('classifies terrain from elevation and rain, not from a stored class', () => {
    expect(classifyTerrain({ water: false, coast: false, foreign: false, elevM: 2100, reliefM: 100, rainMm: 600 }).terrain).toBe(
      'mountain',
    );
    expect(classifyTerrain({ water: true, coast: true, foreign: false, elevM: 0, reliefM: 0, rainMm: null }).terrain).toBe('coast');
    expect(classifyTerrain({ water: false, coast: false, foreign: false, elevM: 900, reliefM: 20, rainMm: 180 }).terrain).toBe(
      'desert',
    );
  });

  it('reads a commodity from a tag, and labels a name-only guess', () => {
    expect(commodityFrom('platinum', 'Something').fromTag).toBe(true);
    expect(commodityFrom('', 'Rustenburg Platinum').fromTag).toBe(false);
    expect(commodityFrom('', 'Rustenburg Platinum').id).toBe('platinum');
  });

  it('hides medium airports at 25 km and shows them at 10 km', () => {
    expect(airportVisible('medium_airport', 25)).toBe(false);
    expect(airportVisible('medium_airport', 10)).toBe(true);
    expect(airportVisible('large_airport', 25)).toBe(true);
  });

  it('allocates the whole provincial GDP and population onto land hexes', () => {
    const world = translate(fixture(), 25);
    expect(world.landTiles).toBeGreaterThan(0);
    expect(world.gdpZar).toBeCloseTo(1_000_000_000, -2);
    expect(world.population).toBeCloseTo(100_000, 0);
    const mine = world.tiles.find((t) => t.mineName);
    expect(mine?.commodity).toBe('gold');
    expect(mine?.commodityFromTag).toBe(true);
    expect(mine?.breakdown.some((line) => line.label === 'Test Gold Mine')).toBe(true);
  });

  it('puts two towns 8 km apart in one 25 km hex and in two 10 km hexes', () => {
    const facts = fixture();
    const [a, b] = facts.places;
    expect(placeHexDistance(facts, a, b, 25)).toBe(0);
    expect(placeHexDistance(facts, a, b, 10)).toBeGreaterThan(0);
    expect(sharedBanners(facts, 25)).toHaveLength(1);
    expect(sharedBanners(facts, 10)).toHaveLength(0);
  });
});
