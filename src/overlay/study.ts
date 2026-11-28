/**
 * What changes when the same facts are binned onto a finer hex grid.
 * Counts use the same centre-sample rule as the painter. City collisions
 * are measured at every size, including sizes too fine to paint.
 */

import type { Facts, PlaceFact } from '../facts/types.ts';
import { airportVisible, placeGetsBanner, plantVisible } from './rules.ts';
import { hexOf, placeHexDistance, surveyHexes, translate, type GameWorld } from './translate.ts';
import { hexKey } from '../core/hex.ts';

export const STUDY_SIZES_KM = [25, 10, 5, 2, 1] as const;

/** Above this, the painter is not asked to allocate a tile object per hex. */
export const PAINT_MAX_LAND = 80_000;

export interface SharedHex {
  names: string[];
}

export interface PairReading {
  a: string;
  b: string;
  km: number;
  hexes: number;
  sameHex: boolean;
}

export interface ResolutionReport {
  spacingKm: number;
  painted: boolean;
  landHexes: number;
  foreignHexes: number;
  waterSkirt: number;
  buildMs: number;
  /** Rough retained size of a painted tile array. Not a heap measurement. */
  bytesEstimate: number;
  bannerCities: number;
  sharedCityHexes: number;
  sharedExamples: string[];
  airports: number;
  plants: number;
  mines: number;
  parks: number;
  /** Elevation samples across one hex. Below ~2, within-hex relief collapses. */
  samplesAcross: number;
  pairs: PairReading[];
  notes: string[];
}

const PAIR_NAMES: Array<[string, string]> = [
  ['Johannesburg', 'Soweto'],
  ['Johannesburg', 'Pretoria'],
  ['Cape Town', 'Stellenbosch'],
  ['Durban', 'Pietermaritzburg'],
  ['Park Rynie', 'Scottburgh'],
  ['Kimberley', 'Bloemfontein'],
];

function findPlace(facts: Facts, name: string): PlaceFact | undefined {
  const want = name.toLowerCase();
  return facts.places.find((p) => p.name.toLowerCase() === want);
}

function kmBetween(a: PlaceFact, b: PlaceFact): number {
  const lat = ((a.lat + b.lat) / 2) * (Math.PI / 180);
  const dx = (a.lon - b.lon) * 111.32 * Math.cos(lat);
  const dy = (a.lat - b.lat) * 110.57;
  return Math.hypot(dx, dy);
}

export function sharedBanners(facts: Facts, spacingKm: number): SharedHex[] {
  const buckets = new Map<string, string[]>();
  for (const place of facts.places) {
    if (!placeGetsBanner(place.role, place.geonamesPop, spacingKm)) continue;
    const h = hexOf(facts, place.lat, place.lon, spacingKm);
    const key = hexKey(h.col, h.row);
    const list = buckets.get(key);
    if (list) list.push(place.name);
    else buckets.set(key, [place.name]);
  }
  const shared: SharedHex[] = [];
  for (const names of buckets.values()) {
    if (names.length > 1) shared.push({ names });
  }
  shared.sort((a, b) => b.names.length - a.names.length);
  return shared;
}

export function reportResolution(facts: Facts, spacingKm: number, painted?: GameWorld): ResolutionReport {
  const paintedOk = painted != null && painted.landTiles <= PAINT_MAX_LAND;
  const surveyed = paintedOk ? null : surveyHexes(facts, spacingKm);
  const land = paintedOk ? painted.landTiles : surveyed!.land;
  const foreign = paintedOk ? painted.foreignTiles : surveyed!.foreign;
  const water = paintedOk ? painted.waterTiles : surveyed!.waterSkirt;
  const ms = paintedOk ? painted.buildMs : surveyed!.ms;
  const cellKm = facts.grid.stepDeg * 110.57;
  const samplesAcross = spacingKm / cellKm;
  const shared = sharedBanners(facts, spacingKm);
  const pairs: PairReading[] = [];
  for (const [aName, bName] of PAIR_NAMES) {
    const a = findPlace(facts, aName);
    const b = findPlace(facts, bName);
    if (!a || !b) continue;
    const hexes = placeHexDistance(facts, a, b, spacingKm);
    pairs.push({ a: a.name, b: b.name, km: kmBetween(a, b), hexes, sameHex: hexes === 0 });
  }
  const notes: string[] = [];
  if (samplesAcross >= 8) {
    notes.push(`A hex spans about ${samplesAcross.toFixed(0)} elevation samples. Hills are a real within-hex relief measurement.`);
  } else if (samplesAcross >= 2.5) {
    notes.push(`A hex spans about ${samplesAcross.toFixed(1)} elevation samples. Relief is weak; mountains still show where the ground itself is high.`);
  } else {
    notes.push(`A hex spans about ${samplesAcross.toFixed(1)} elevation samples. Within-hex relief has collapsed. Finer hexes no longer add hill detail — the fact grain is ${facts.grid.stepDeg}°.`);
  }
  if (facts.climate) {
    const rainKm = facts.climate.stepDeg * 110.57;
    if (spacingKm < rainKm) {
      notes.push(`Rainfall facts are ${facts.climate.stepDeg}° (~${Math.round(rainKm)} km). Biome class will not get sharper than that.`);
    }
  }
  notes.push('Metro population is a single census total. Hexes inside a metro only split that total evenly — 10 km does not reveal Soweto’s population separately from Johannesburg’s.');
  notes.push('Provincial GDP is one number. Finer hexes spread the same rand over more tiles; they do not add economic detail.');
  if (!paintedOk) {
    notes.push(`Not painted. ${land.toLocaleString('en-ZA')} land hexes is past the ${PAINT_MAX_LAND.toLocaleString('en-ZA')} tile object cap. Counts above are centre-samples, not a drawn map.`);
  }
  const bannerCities = facts.places.filter((p) => placeGetsBanner(p.role, p.geonamesPop, spacingKm)).length;
  return {
    spacingKm,
    painted: paintedOk,
    landHexes: land,
    foreignHexes: foreign,
    waterSkirt: water,
    buildMs: ms,
    bytesEstimate: (land + foreign + water) * 420,
    bannerCities,
    sharedCityHexes: shared.length,
    sharedExamples: shared.slice(0, 6).map((s) => s.names.join(' · ')),
    airports: facts.airports.filter((a) => airportVisible(a.type, spacingKm)).length,
    plants: facts.plants.filter((p) => plantVisible(p.capacityMw, spacingKm)).length,
    mines: facts.mines.length,
    parks: facts.parks.length,
    samplesAcross,
    pairs,
    notes,
  };
}

export function studyAll(facts: Facts): ResolutionReport[] {
  return STUDY_SIZES_KM.map((size) => {
    if (size >= 5) {
      const world = translate(facts, size);
      if (world.landTiles <= PAINT_MAX_LAND) return reportResolution(facts, size, world);
    }
    return reportResolution(facts, size);
  });
}
