/**
 * Hand-built synthetic OSM bundle for classifier unit tests.
 *
 * A tiny 9×8 hex grid at R=80 m with one of everything the classifier cares
 * about, placed at known hex coordinates so tests can assert exact tiles:
 *
 *   east (col 8)          open ocean
 *   col 7                 shallow coast
 *   col 5                 beach band on the landward side
 *   (1,1)                 farmland polygon          → farm
 *   (3,1)                 forest polygon            → forest feature
 *   (2,3)                 residential polygon + 2 building footprints → suburb/town
 *   (1,5)                 orchard polygon           → plantation, sugar
 *   (3,5)                 Mzimayi Estuary water area→ lake (+ marsh neighbours)
 *   row 4                 N2 motorway line crossing every hex
 *   row 2                 railway line crossing every hex
 *   x = 30 m              river line (Mzimayi) north–south
 *   (4,3)                 Park Rynie place node    → city
 *
 * Geometry is [lon, lat] like the real bundle. The coastline runs far beyond
 * the coast raster's 600 m margin so the ocean flood-fill cannot leak around
 * its ends (the real fetch does the same by fetching a wider window).
 */

import { createLayout, hexCenter } from '../src/core/hex.ts';
import { createProjection, unproject } from '../src/core/geo.ts';
import type { GeoBounds, LatLon } from '../src/core/types.ts';
import type { LonLat, OsmArea, OsmBundle, OsmNode, OsmWay } from '../src/data/geo-types.ts';

export const FIXTURE_HEX_RADIUS_M = 80;
export const FIXTURE_CENTER: LatLon = { lat: -30, lon: 30 };
export const FIXTURE_BOUNDS: GeoBounds = {
  minLat: -30.004,
  minLon: 29.994,
  maxLat: -29.996,
  maxLon: 30.006,
};

const layout = createLayout(FIXTURE_HEX_RADIUS_M);
const projection = createProjection(FIXTURE_CENTER);

/** World metres → [lon, lat]. */
function ll(x: number, y: number): LonLat {
  const point = unproject(projection, x, y);
  return [point.lon, point.lat];
}

/** Closed regular polygon ring around a world point. */
function ring(x: number, y: number, halfSize: number, segments = 10): LonLat[] {
  const ringPoints: LonLat[] = [];
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    ringPoints.push(ll(x + halfSize * Math.cos(angle), y + halfSize * Math.sin(angle)));
  }
  return ringPoints;
}

/**
 * Tile centre in world metres, matching the classifier's own grid origin.
 * Exported so tests can describe geometry in terms of named tiles.
 */
export function tileCentre(col: number, row: number): { x: number; y: number } {
  const centre = hexCenter(layout, col, row);
  return {
    x: centre.x - ((9 - 0.5) * layout.width) / 2,
    y: centre.y - ((8 - 1) * layout.rowStep) / 2,
  };
}

/** Coastline sits at x = 200 m: ocean east of it, land west. */
const COAST_X = 200;

export function buildSyntheticBundle(): OsmBundle {
  const ways: OsmWay[] = [];
  const addWay = (
    id: number,
    tags: Record<string, string>,
    closed: boolean,
    geometry: LonLat[],
  ): void => {
    ways.push({ id, tags, closed, geometry });
  };

  // 1. Coastline, running well past the coast raster margin (600 m).
  addWay(1, { natural: 'coastline' }, false, [ll(COAST_X, -3000), ll(COAST_X, 3000)]);

  // 2. Farmland polygon covering tile (1,1).
  const farm = tileCentre(1, 1);
  addWay(2, { landuse: 'farmland', name: 'Cane Flats' }, true, ring(farm.x, farm.y, 70));

  // 3. Forest polygon covering tile (3,1).
  const forest = tileCentre(3, 1);
  addWay(3, { natural: 'wood', name: 'Dune Forest' }, true, ring(forest.x, forest.y, 70));

  // 4. Residential polygon + two building footprints covering tile (2,3).
  const residential = tileCentre(2, 3);
  addWay(4, { landuse: 'residential', name: 'Park Rynie suburb' }, true, ring(residential.x, residential.y, 70));
  addWay(5, { building: 'yes' }, true, ring(residential.x - 12, residential.y - 12, 8, 4));
  addWay(6, { building: 'yes' }, true, ring(residential.x + 14, residential.y + 10, 9, 4));

  // 5. Motorway along row 4, railway along row 2.
  addWay(7, { highway: 'motorway', ref: 'N2' }, false, [ll(-3000, tileCentre(0, 4).y), ll(3000, tileCentre(0, 4).y)]);
  addWay(8, { railway: 'rail', name: 'Natal South Coast Line' }, false, [ll(-3000, tileCentre(0, 2).y), ll(3000, tileCentre(0, 2).y)]);

  // 6. Orchard polygon covering tile (1,5) → sugarcane plantation.
  const orchard = tileCentre(1, 5);
  addWay(9, { landuse: 'orchard', name: 'Macadamia Orchard' }, true, ring(orchard.x, orchard.y, 70));

  // 7. River line (north–south) through the middle of the map.
  addWay(10, { waterway: 'river', name: 'Mzimayi' }, false, [ll(30, -3000), ll(30, 3000)]);

  // 8. Mzimayi Estuary water area covering tile (3,5).
  const estuary = tileCentre(3, 5);
  const areas: OsmArea[] = [
    {
      id: 100,
      tags: { natural: 'water', name: 'Mzimayi Estuary' },
      outer: [ring(estuary.x, estuary.y, 75, 12)],
      inner: [],
    },
  ];

  // 9. Park Rynie place node at tile (4,3).
  const city = tileCentre(4, 3);
  const cityLatLon = unproject(projection, city.x, city.y);
  const nodes: OsmNode[] = [
    {
      id: 200,
      lat: cityLatLon.lat,
      lon: cityLatLon.lon,
      tags: { place: 'town', name: 'Park Rynie' },
    },
  ];

  return {
    meta: {
      name: 'Park Rynie',
      region: 'uMdoni Local Municipality, KwaZulu-Natal',
      country: 'South Africa',
      center: FIXTURE_CENTER,
      bounds: FIXTURE_BOUNDS,
      fetchBounds: FIXTURE_BOUNDS,
      generatedAt: '2026-01-01T00:00:00.000Z',
      source: 'synthetic test fixture',
      sourceUrl: 'https://www.openstreetmap.org',
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      counts: {},
      notes: [],
    },
    ways,
    nodes,
    areas,
  };
}

/** Expected grid size for the fixture at R=80. */
export const FIXTURE_COLS = 9;
export const FIXTURE_ROWS = 8;
