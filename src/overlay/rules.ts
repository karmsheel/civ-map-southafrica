/**
 * Translation rules: facts → Civilization language.
 *
 * Every number this layer invents is named here, with the fact it reads and
 * the caveat the inspector must show. The ingest script is not allowed to
 * know these words.
 */

import type { Yields } from '../core/types.ts';

export type TerrainId =
  | 'ocean'
  | 'coast'
  | 'desert'
  | 'plains'
  | 'grassland'
  | 'savanna'
  | 'hills'
  | 'mountain'
  | 'snow'
  | 'foreign';

export type CommodityId =
  | 'gold'
  | 'platinum'
  | 'diamond'
  | 'coal'
  | 'iron'
  | 'chrome'
  | 'manganese'
  | 'copper'
  | 'uranium'
  | 'nickel'
  | 'ore';

export interface TerrainRule {
  id: TerrainId;
  name: string;
  /** What a player should believe this colour means. */
  reading: string;
  color: string;
  edge: string;
  yields: Yields;
}

export const TERRAIN: Record<TerrainId, TerrainRule> = {
  ocean: {
    id: 'ocean',
    name: 'Ocean',
    reading: 'Water cell more than one hex off the land mask.',
    color: '#16384c',
    edge: '#0e2836',
    yields: { food: 1, production: 0, gold: 0 },
  },
  coast: {
    id: 'coast',
    name: 'Coast',
    reading: 'Water cell touching the land mask. The fish marker, where drawn, is a game convention — not a stock survey.',
    color: '#2c7f9e',
    edge: '#1d5c74',
    yields: { food: 1, production: 0, gold: 1 },
  },
  desert: {
    id: 'desert',
    name: 'Desert',
    reading: 'Land under 250 mm of rain a year (Open-Meteo 2018–2020). Without a rain sample, this class is not used.',
    color: '#c6a36c',
    edge: '#9a7c4c',
    yields: { food: 0, production: 0, gold: 0 },
  },
  plains: {
    id: 'plains',
    name: 'Plains',
    reading: 'Dry open country — Karoo and similar — rain under 480 mm, or no rain sample and elevation under 1 200 m.',
    color: '#c2a15c',
    edge: '#967a40',
    yields: { food: 1, production: 1, gold: 0 },
  },
  grassland: {
    id: 'grassland',
    name: 'Grassland',
    reading: 'Wetter high country, the Highveld reading: rain at least 480 mm and elevation at least 1 100 m.',
    color: '#7d9a48',
    edge: '#5d7634',
    yields: { food: 2, production: 0, gold: 0 },
  },
  savanna: {
    id: 'savanna',
    name: 'Savanna',
    reading: 'Low, wet country — Lowveld and bushveld reading: rain at least 520 mm and elevation under 1 000 m.',
    color: '#a4a64a',
    edge: '#7d8034',
    yields: { food: 1, production: 1, gold: 0 },
  },
  hills: {
    id: 'hills',
    name: 'Hills',
    reading: 'Within-hex relief of at least 280 m, or elevation at least 1 500 m. Relief needs several elevation samples inside the hex, so it fades as hexes shrink toward the 1.1 km fact grain.',
    color: '#8d7349',
    edge: '#6b5634',
    yields: { food: 1, production: 2, gold: 0 },
  },
  mountain: {
    id: 'mountain',
    name: 'Mountain',
    reading: 'Elevation at least 2 000 m, or 1 700 m with relief of at least 500 m.',
    color: '#7e7a74',
    edge: '#5c5954',
    yields: { food: 0, production: 1, gold: 0 },
  },
  snow: {
    id: 'snow',
    name: 'Snow',
    reading: 'Elevation at least 2 800 m. Treated as impassable high peaks, not a measured snow line.',
    color: '#d5d8dc',
    edge: '#9aa0a6',
    yields: { food: 0, production: 0, gold: 0 },
  },
  foreign: {
    id: 'foreign',
    name: 'Foreign land',
    reading: 'Lesotho or Eswatini. Drawn so the map has a hole in the right place. Not scored.',
    color: '#6d675e',
    edge: '#4e4942',
    yields: { food: 0, production: 0, gold: 0 },
  },
};

/** Horizontal centre-to-centre distance, in km. That is what "a 25 km hex" means here. */
export function radiusM(spacingKm: number): number {
  return (spacingKm * 1000) / Math.sqrt(3);
}

export function classifyTerrain(input: {
  water: boolean;
  coast: boolean;
  foreign: boolean;
  elevM: number;
  reliefM: number;
  rainMm: number | null;
}): { terrain: TerrainId; notes: string[] } {
  const notes: string[] = [];
  if (input.foreign) return { terrain: 'foreign', notes };
  if (input.water) return { terrain: input.coast ? 'coast' : 'ocean', notes };
  if (input.elevM >= 2800) {
    notes.push('Snow class is an elevation cut at 2 800 m, not a measured snow line.');
    return { terrain: 'snow', notes };
  }
  if (input.elevM >= 2000 || (input.elevM >= 1700 && input.reliefM >= 500)) {
    return { terrain: 'mountain', notes };
  }
  if (input.reliefM >= 280 || input.elevM >= 1500) {
    if (input.reliefM < 40) {
      notes.push('Hills from absolute elevation. This hex is too small to measure relief inside it.');
    }
    return { terrain: 'hills', notes };
  }
  const rain = input.rainMm;
  if (rain == null) {
    notes.push('No rainfall sample. Terrain is elevation only.');
    return { terrain: input.elevM >= 1200 ? 'grassland' : 'plains', notes };
  }
  if (rain < 250) return { terrain: 'desert', notes };
  if (rain >= 520 && input.elevM < 1000) return { terrain: 'savanna', notes };
  if (rain >= 480 && input.elevM >= 1100) return { terrain: 'grassland', notes };
  if (rain < 480) return { terrain: 'plains', notes };
  return { terrain: 'grassland', notes };
}

const COMMODITY_WORDS: Array<[CommodityId, RegExp]> = [
  ['platinum', /platinum|pgm/i],
  ['diamond', /diamond/i],
  ['uranium', /uranium/i],
  ['chrome', /chrom/i],
  ['manganese', /manganese/i],
  ['copper', /copper/i],
  ['nickel', /nickel/i],
  ['coal', /coal/i],
  ['iron', /iron/i],
  ['gold', /\bgold\b/i],
];

/** OSM resource tag, else a labelled guess from the mine name. */
export function commodityFrom(resource: string | undefined, name: string): {
  id: CommodityId;
  fromTag: boolean;
} {
  const tag = (resource || '').trim();
  if (tag) {
    for (const [id, re] of COMMODITY_WORDS) {
      if (re.test(tag)) return { id, fromTag: true };
    }
    return { id: 'ore', fromTag: true };
  }
  for (const [id, re] of COMMODITY_WORDS) {
    if (re.test(name)) return { id, fromTag: false };
  }
  return { id: 'ore', fromTag: false };
}

export const COMMODITY_NAME: Record<CommodityId, string> = {
  gold: 'Gold',
  platinum: 'Platinum',
  diamond: 'Diamonds',
  coal: 'Coal',
  iron: 'Iron',
  chrome: 'Chrome',
  manganese: 'Manganese',
  copper: 'Copper',
  uranium: 'Uranium',
  nickel: 'Nickel',
  ore: 'Ore',
};

/**
 * Which point facts are allowed to paint an icon at this hex size.
 * Finer hexes reveal smaller facilities. That is a translation choice,
 * recorded so the resolution study can count what each size shows.
 */
export function airportVisible(type: string, spacingKm: number): boolean {
  if (type === 'large_airport') return true;
  if (type === 'medium_airport') return spacingKm <= 15;
  return spacingKm <= 5;
}

export function plantVisible(capacityMw: number, spacingKm: number): boolean {
  if (capacityMw >= 100) return true;
  if (capacityMw >= 20) return spacingKm <= 15;
  return spacingKm <= 5;
}

/** Banner threshold. Smaller hexes are allowed to name smaller towns. */
export function placeGetsBanner(role: string, geonamesPop: number, spacingKm: number): boolean {
  if (role === 'capital' || role === 'metro-seat' || role === 'provincial-capital') return true;
  if (geonamesPop >= 50_000) return true;
  if (spacingKm <= 10 && geonamesPop >= 20_000) return true;
  if (spacingKm <= 5 && geonamesPop >= 8_000) return true;
  return false;
}

export const PROVINCE_COLOR: Record<string, string> = {
  WC: '#3d7ea6',
  EC: '#c47b3a',
  NC: '#c4a15a',
  FS: '#d08a4a',
  KZ: '#3f8f6b',
  NW: '#b85a4a',
  GT: '#d4b15a',
  MP: '#6a8f3f',
  LI: '#4f8f7a',
};

/** Share of provincial GDP given to hexes in proportion to allocated population. The rest is spread evenly. */
export const GDP_POP_SHARE = 0.55;

export const RULE_NOTES = {
  gdp: 'Gold from GDP is an allocation of the provincial total (Stats SA P0441.2, 2023), not a measurement of this hex. 55% follows the hex population share, 45% is spread evenly across the province’s land hexes.',
  population:
    'Hex population is the census total spread across land hexes. Inside a metro it is the Census 2022 metro total, spread evenly — there is no sub-metro population grid in the fact store. Elsewhere it is the provincial remainder after metros are removed, spread evenly. GeoNames populations are not used as counts.',
  food: 'Food and production are game points from the terrain and facility rules. They are not tonnes of maize or megawatt-hours.',
  wonder:
    'A national park is drawn as a Wonder because it is a named protected area in OpenStreetMap. Visitor numbers are not in the fact store, so wonders are not ranked.',
  district:
    'A district name is attached only when a point fact sits in the hex (port, university, mine, plant) or the place is a capital in GeoNames. A province’s largest industry is mentioned, not turned into a district, unless the place is that province’s seat and nothing more local won.',
};
