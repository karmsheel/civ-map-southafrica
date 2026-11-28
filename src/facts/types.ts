/**
 * Hex-agnostic facts. Produced by scripts/ingest/build_facts.py.
 * Nothing in this file is a game concept — no yields, terrain classes or districts.
 */

export interface SourceRecord {
  id: string;
  title: string;
  publisher: string;
  url: string;
  licence: string;
  note?: string;
}

export interface ProvinceFact {
  id: string;
  name: string;
  sourceName: string;
  population: number;
  populationYear: number;
  /** Stats SA P0441.2, Rand million, current prices. */
  gdpZarMillion: number;
  gdpYear: number;
  largestIndustry: string;
  largestIndustrySharePct: number;
  /** Simplified [lon, lat] rings, for drawing only. */
  rings: number[][][];
}

export interface DistrictFact {
  id: string;
  name: string;
  provinceId: string;
  metro: boolean;
  population?: number;
  populationYear?: number;
  seatPlaceId?: string;
  rings: number[][][];
}

export interface NeighbourFact {
  id: string;
  name: string;
  iso: string;
  rings: number[][][];
}

export interface PlaceFact {
  id: string;
  name: string;
  lat: number;
  lon: number;
  feature: string;
  provinceId: string;
  /** GeoNames figure. Not a census count. */
  geonamesPop: number;
  role: 'capital' | 'metro-seat' | 'provincial-capital' | 'town' | 'place';
  districtId?: string;
}

export interface AirportFact {
  id: string;
  name: string;
  lat: number;
  lon: number;
  type: 'large_airport' | 'medium_airport' | 'small_airport' | string;
  iata?: string;
  scheduled: boolean;
}

export interface PlantFact {
  id: string;
  name: string;
  lat: number;
  lon: number;
  fuel: string;
  capacityMw: number;
  owner?: string;
}

export interface NamedPoint {
  id: string;
  name: string;
  lat: number;
  lon: number;
  kind: string;
  resource?: string;
  operator?: string;
}

export interface ClimateGrid {
  stepDeg: number;
  /** Centre of the north-west cell, not the cell corner. */
  originLon: number;
  originLat: number;
  cols: number;
  rows: number;
  unit: 'mm/year';
  years: string;
  model: string;
  /** -1 where the sample failed. */
  rainMm: number[];
}

export interface GridHeader {
  stepDeg: number;
  /** West edge of column 0. Cell centres sit half a step in. */
  originLon: number;
  /** North edge of row 0. */
  originLat: number;
  cols: number;
  rows: number;
  elevUnit: 'm';
  nodata: number;
}

export interface FactsMeta {
  schema: 'sa-civ-facts/1';
  generatedAt: string;
  grid: GridHeader;
  anchor: { lat: number; lon: number };
  country: { name: string; iso: string; rings: number[][][] };
  provinces: ProvinceFact[];
  districts: DistrictFact[];
  neighbours: NeighbourFact[];
  places: PlaceFact[];
  airports: AirportFact[];
  plants: PlantFact[];
  parks: NamedPoint[];
  mines: NamedPoint[];
  ports: NamedPoint[];
  universities: NamedPoint[];
  climate?: ClimateGrid;
  sources: SourceRecord[];
  notes: string[];
}

export interface Facts extends FactsMeta {
  /** Metres. Same shape as the mask. 0 means unsampled (deep ocean), not "sea level". */
  elevation: Int16Array;
  /**
   * 0 ocean
   * 1..districts.length district index + 1
   * 60.. province-only land (60 + province index)
   * 100.. neighbour index + 100
   */
  mask: Uint8Array;
}
