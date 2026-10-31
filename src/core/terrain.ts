/**
 * Civilization-style terrain definitions and yield rules.
 *
 * This is the "game rules" layer: base terrain, natural features,
 * improvements, routes and resources, plus the function that turns a raw tile
 * into the resolved `TileView` the renderer and inspector use.
 *
 * The vocabulary is Civilization's, but every definition is tied to this
 * stretch of the KwaZulu-Natal south coast. Yields are Civ-inspired and
 * deliberately simple: food, production and gold.
 */

import type {
  BaseTerrainId,
  FeatureDef,
  FeatureId,
  ImprovementDef,
  ImprovementId,
  ResourceDef,
  ResourceId,
  RouteDef,
  RouteId,
  TerrainDef,
  TileData,
  TileView,
  YieldBreakdown,
  Yields,
} from './types.ts';

export const ZERO_YIELDS: Yields = { food: 0, production: 0, gold: 0 };

export function addYields(a: Yields, b: Partial<Yields>): Yields {
  return {
    food: a.food + (b.food ?? 0),
    production: a.production + (b.production ?? 0),
    gold: a.gold + (b.gold ?? 0),
  };
}

export function yieldsEqual(a: Yields, b: Yields): boolean {
  return a.food === b.food && a.production === b.production && a.gold === b.gold;
}

export const BASE_TERRAIN: Record<BaseTerrainId, TerrainDef> = {
  ocean: {
    id: 'ocean',
    name: 'Ocean',
    description: 'Deep Indian Ocean water beyond the backline. Calm, cold and full of fish.',
    color: '#1b4a66',
    edge: '#123447',
    yields: { food: 1, production: 0, gold: 1 },
    moveCost: 1,
  },
  coast: {
    id: 'coast',
    name: 'Coast',
    description:
      'Shallow, reef-fringed water where the surf breaks — good fishing and good tourism.',
    color: '#2f7f9e',
    edge: '#23607a',
    yields: { food: 1, production: 0, gold: 2 },
    moveCost: 1,
  },
  lake: {
    id: 'lake',
    name: 'Lake',
    description: 'Inland water — dams, ponds and the still water of the Mzimayi Estuary.',
    color: '#3d8ba6',
    edge: '#2d6b81',
    yields: { food: 2, production: 0, gold: 0 },
    moveCost: 1,
  },
  grassland: {
    id: 'grassland',
    name: 'Grassland',
    description: 'Coastal grassland and open veld: easy ground to work and live on.',
    color: '#7d9e4f',
    edge: '#5f7c3a',
    yields: { food: 2, production: 0, gold: 0 },
    moveCost: 1,
  },
  plains: {
    id: 'plains',
    name: 'Plains',
    description: 'Scrubby, drier ground set back from the sea — grazing and grazing only.',
    color: '#ab9a56',
    edge: '#8a7c40',
    yields: { food: 1, production: 1, gold: 0 },
    moveCost: 1,
  },
  hills: {
    id: 'hills',
    name: 'Hills',
    description: 'Rolling ridge country above the shoreline. Hard going, good stone.',
    color: '#a0915e',
    edge: '#7d7145',
    yields: { food: 1, production: 2, gold: 0 },
    moveCost: 2,
  },
  mountain: {
    id: 'mountain',
    name: 'Mountain',
    description: 'Steep, uncrossable ground. There is none in Park Rynie — but the sea cliff comes close.',
    color: '#7c7c78',
    edge: '#565655',
    yields: { food: 0, production: 0, gold: 0 },
    moveCost: 99,
  },
};

export const FEATURES: Record<FeatureId, FeatureDef> = {
  forest: {
    id: 'forest',
    name: 'Coastal Forest',
    description:
      'Dune forest and coastal bush — the last of the subtropical KZN coastal forest belt.',
    yields: { production: 1, gold: 1 },
  },
  jungle: {
    id: 'jungle',
    name: 'Thicket',
    description: 'Dense coastal thicket, liana-tangled and hot. Slow to clear, rich in birds.',
    yields: { food: 1, production: 1 },
  },
  marsh: {
    id: 'marsh',
    name: 'Marsh',
    description: 'Wetland and vlei. Mangrove-edge mud, fiddler crabs and reed birds.',
    yields: { food: 1 },
  },
  floodplain: {
    id: 'floodplain',
    name: 'Flood Plain',
    description: 'Silt laid down by the Mzimayi and Amahlongwa rivers. Rich, workable soil.',
    yields: { food: 2 },
  },
  beach: {
    id: 'beach',
    name: 'Beach',
    description: 'Sand between the grass and the surf — Park Rynie’s main natural amenity.',
    yields: { gold: 1 },
  },
};

export const IMPROVEMENTS: Record<ImprovementId, ImprovementDef> = {
  none: { id: 'none', name: 'Undeveloped', description: 'No improvement yet.', yields: {} },
  farm: {
    id: 'farm',
    name: 'Farm',
    description: 'Cultivated ground — vegetable plots and smallholder fields.',
    yields: { food: 1 },
  },
  plantation: {
    id: 'plantation',
    name: 'Sugarcane Plantation',
    description:
      'Cane fields, the backbone of the south-coast economy. Also macadamia and banana orchards.',
    yields: { food: 1, gold: 1 },
  },
  mine: {
    id: 'mine',
    name: 'Mine',
    description: 'Extraction site. There is no large mine here — only the old quarry workings.',
    yields: { production: 1 },
  },
  quarry: {
    id: 'quarry',
    name: 'Quarry',
    description: 'Stone and building sand taken from the ridge for local construction.',
    yields: { production: 1 },
  },
  town: {
    id: 'town',
    name: 'Town',
    description: 'Shops, civic buildings and hard standing — the working core of the town.',
    yields: { production: 1, gold: 2 },
  },
  suburb: {
    id: 'suburb',
    name: 'Suburb',
    description: 'Residential streets, gardens and walls — the town’s lived-in fabric.',
    yields: { gold: 1 },
  },
  golf: {
    id: 'golf',
    name: 'Golf Course',
    description: 'Fairways and greens of the Scottburgh golf links — manicured, watered, green.',
    yields: { food: 1, gold: 1 },
  },
  camp: {
    id: 'camp',
    name: 'Caravan Park',
    description: 'Holiday camp and caravan park — Park Rynie’s tourist season in one tile.',
    yields: { food: 1, gold: 2 },
  },
  fishing: {
    id: 'fishing',
    name: 'Fishing Grounds',
    description: 'Boat launch and ski-boat club grounds. Fish, and the odd crayfish.',
    yields: { food: 1, gold: 1 },
  },
};

export const ROUTES: Record<RouteId, RouteDef> = {
  road: { id: 'road', name: 'Road', yields: { gold: 1 } },
  motorway: { id: 'motorway', name: 'N2 Motorway', yields: { gold: 2, production: 1 } },
  rail: { id: 'rail', name: 'Railway', yields: { production: 1 } },
};

export const RESOURCES: Record<ResourceId, ResourceDef> = {
  fish: {
    id: 'fish',
    name: 'Fish',
    kind: 'bonus',
    description: 'Shad, kob and bream worked from the ski-boats.',
    yields: { food: 1 },
  },
  shellfish: {
    id: 'shellfish',
    name: 'Shellfish',
    kind: 'bonus',
    description: 'Mussels and oysters off the rocks at low tide.',
    yields: { food: 1 },
  },
  sugar: {
    id: 'sugar',
    name: 'Sugar',
    kind: 'luxury',
    description: 'Sugarcane: the crop that built the south coast.',
    yields: { gold: 2 },
  },
  banana: {
    id: 'banana',
    name: 'Banana',
    kind: 'luxury',
    description: 'Banana and macadamia smallholdings on the inland slopes.',
    yields: { food: 1 },
  },
  timber: {
    id: 'timber',
    name: 'Timber',
    kind: 'bonus',
    description: 'Coastal and plantation timber. Useful in any era.',
    yields: { production: 1 },
  },
  cattle: {
    id: 'cattle',
    name: 'Cattle',
    kind: 'bonus',
    description: 'Nguni cattle on the grazing beyond the cane fields.',
    yields: { food: 1 },
  },
  stone: {
    id: 'stone',
    name: 'Stone',
    kind: 'bonus',
    description: 'Alebaster and dolerite from the ridge.',
    yields: { production: 1 },
  },
  clay: {
    id: 'clay',
    name: 'Clay',
    kind: 'bonus',
    description: 'River clay, used for brick and pottery.',
    yields: { production: 1 },
  },
  crab: {
    id: 'crab',
    name: 'Crab',
    kind: 'bonus',
    description: 'Fiddler crabs in the estuary mud — a marsh delicacy.',
    yields: { gold: 1 },
  },
};

/** Terrain summary used by the legend panel. */
export const TERRAIN_LEGEND: Array<{ id: BaseTerrainId; label: string; color: string; edge: string }> = [
  { id: 'ocean', label: 'Ocean', color: BASE_TERRAIN.ocean.color, edge: BASE_TERRAIN.ocean.edge },
  { id: 'coast', label: 'Coast', color: BASE_TERRAIN.coast.color, edge: BASE_TERRAIN.coast.edge },
  { id: 'lake', label: 'Lake / Estuary', color: BASE_TERRAIN.lake.color, edge: BASE_TERRAIN.lake.edge },
  {
    id: 'grassland',
    label: 'Grassland',
    color: BASE_TERRAIN.grassland.color,
    edge: BASE_TERRAIN.grassland.edge,
  },
  { id: 'plains', label: 'Plains', color: BASE_TERRAIN.plains.color, edge: BASE_TERRAIN.plains.edge },
  { id: 'hills', label: 'Hills', color: BASE_TERRAIN.hills.color, edge: BASE_TERRAIN.hills.edge },
];

/** Resolve a tile's total yields plus the ordered breakdown for the inspector. */
export function resolveYields(tile: TileData): { yields: Yields; breakdown: YieldBreakdown[] } {
  const breakdown: YieldBreakdown[] = [];
  const base = BASE_TERRAIN[tile.base];
  let total = { ...ZERO_YIELDS };

  breakdown.push({ label: base.name, yields: { ...base.yields } });
  total = addYields(total, base.yields);

  if (tile.feature) {
    const feature = FEATURES[tile.feature];
    breakdown.push({ label: feature.name, yields: { ...feature.yields } as Yields });
    total = addYields(total, feature.yields);
  }

  const improvement = IMPROVEMENTS[tile.improvement];
  if (improvement.id !== 'none') {
    breakdown.push({ label: improvement.name, yields: { ...improvement.yields } as Yields });
    total = addYields(total, improvement.yields);
  }

  for (const route of tile.routes) {
    breakdown.push({ label: ROUTES[route].name, yields: { ...ROUTES[route].yields } as Yields });
    total = addYields(total, ROUTES[route].yields);
  }

  if (tile.resource) {
    const resource = RESOURCES[tile.resource];
    breakdown.push({ label: `${resource.name} resource`, yields: { ...resource.yields } as Yields });
    total = addYields(total, resource.yields);
  }

  if (tile.river) {
    const riverYields: Yields = { food: 0, production: 0, gold: 1 };
    breakdown.push({ label: 'River', yields: riverYields });
    total = addYields(total, riverYields);
  }

  return { yields: total, breakdown };
}

export function tileTitle(tile: TileData): string {
  const parts = [BASE_TERRAIN[tile.base].name];
  if (tile.feature && tile.feature !== 'beach') parts.push(FEATURES[tile.feature].name);
  const improvement = IMPROVEMENTS[tile.improvement];
  if (improvement.id !== 'none') parts.push(improvement.name);
  return parts.join(' · ');
}

/** Build the resolved view used by the inspector and the yields overlay. */
export function toTileView(tile: TileData): TileView {
  const terrain = BASE_TERRAIN[tile.base];
  const feature = tile.feature ? FEATURES[tile.feature] : undefined;
  const improvement = IMPROVEMENTS[tile.improvement];
  const resource = tile.resource ? RESOURCES[tile.resource] : undefined;
  const routes = tile.routes.map((r) => ROUTES[r]);
  const { yields, breakdown } = resolveYields(tile);
  return {
    tile,
    terrain,
    feature,
    improvement,
    resource,
    routes,
    yields,
    breakdown,
    title: tileTitle(tile),
  };
}
