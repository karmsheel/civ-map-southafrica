#!/usr/bin/env node
/**
 * Smoke test for the geo-data layer (run with Node 22's built-in TS support):
 *
 *   node scripts/smoke-world.mjs
 *
 * Loads the committed OSM bundle, runs the classifier through `buildWorld`,
 * then prints timing, terrain counts, the city list and a coarse ASCII map
 * (north at the top) so the geography can be eyeballed without a browser.
 *
 * This script is a development aid only; it is not imported by the app.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bundlePath = resolve(here, '../public/data/osm-park-rynie.json');

const { buildWorld } = await import('../src/data/world.ts');

const bundle = JSON.parse(await readFile(bundlePath, 'utf8'));

const started = performance.now();
const world = buildWorld(bundle);
const elapsed = performance.now() - started;

const pad = (value, width) => String(value).padStart(width);
const padEnd = (value, width) => String(value).padEnd(width);

console.log('Park Rynie — world smoke test');
console.log('=============================');
console.log(`bundle:        ${bundle.meta.counts.ways} ways, ${bundle.meta.counts.nodes} nodes, ${bundle.meta.counts.areas} areas`);
console.log(`grid:          ${world.cols} x ${world.rows} = ${world.tiles.length} tiles @ R=${world.hexRadiusM} m`);
console.log(`build time:    ${elapsed.toFixed(1)} ms`);
console.log(`bounds:        ${world.bounds.minLat.toFixed(4)}..${world.bounds.maxLat.toFixed(4)} lat, ${world.bounds.minLon.toFixed(4)}..${world.bounds.maxLon.toFixed(4)} lon`);

const terrainOrder = ['ocean', 'coast', 'lake', 'grassland', 'plains', 'hills', 'mountain'];
const featureOrder = ['beach', 'forest', 'jungle', 'marsh', 'floodplain'];
const improvementOrder = ['town', 'suburb', 'farm', 'plantation', 'golf', 'camp', 'fishing', 'quarry', 'mine'];
const routeOrder = ['motorway', 'road', 'rail'];

const counts = world.meta.counts;
console.log('\nTerrain:');
for (const id of terrainOrder) {
  if (counts[id]) console.log(`  ${padEnd(id, 12)} ${pad(counts[id], 5)}`);
}
console.log('Features:');
for (const id of featureOrder) {
  if (counts[id]) console.log(`  ${padEnd(id, 12)} ${pad(counts[id], 5)}`);
}
console.log('Improvements:');
for (const id of improvementOrder) {
  if (counts[id]) console.log(`  ${padEnd(id, 12)} ${pad(counts[id], 5)}`);
}
console.log('Routes:');
for (const id of routeOrder) {
  if (counts[id]) console.log(`  ${padEnd(id, 12)} ${pad(counts[id], 5)}`);
}
console.log(`  river tiles  ${pad(counts.river ?? 0, 5)}`);
console.log(`  water tiles  ${pad(counts.water ?? 0, 5)}`);
console.log(`  land tiles   ${pad(counts.land ?? 0, 5)}`);

console.log('\nCities:');
for (const city of world.cities) {
  let townTiles = 0;
  let suburbTiles = 0;
  for (const key of city.tileKeys) {
    const tile = world.byKey.get(key);
    if (!tile) continue;
    if (tile.improvement === 'town') townTiles++;
    else if (tile.improvement === 'suburb') suburbTiles++;
  }
  console.log(
    `  ${padEnd(city.name, 26)} ${city.kind.padEnd(7)} pop ~${pad(city.population, 5)}  tiles ${pad(city.tileKeys.length, 3)} (town ${pad(townTiles, 2)}/suburb ${pad(suburbTiles, 2)})  (${city.lat.toFixed(3)}, ${city.lon.toFixed(3)})  ${city.tagline}`,
  );
}

// --- ASCII map --------------------------------------------------------
const terrainGlyph = {
  ocean: ' ',
  coast: '~',
  lake: '=',
  grassland: '.',
  plains: ',',
  hills: '^',
  mountain: 'M',
};
const featureGlyph = { beach: 'b', forest: 'F', jungle: 'J', marsh: 'm', floodplain: 'f' };

const byKey = world.byKey;
const lines = [];
for (let row = 0; row < world.rows; row++) {
  let line = '';
  for (let col = 0; col < world.cols; col++) {
    const tile = byKey.get(`${col},${row}`);
    if (!tile) {
      line += '?';
      continue;
    }
    if (tile.feature && featureGlyph[tile.feature] && !tile.water) {
      line += featureGlyph[tile.feature];
    } else if (tile.improvement === 'town' && !tile.water) {
      line += '#';
    } else {
      line += terrainGlyph[tile.base] ?? '?';
    }
  }
  lines.push(`r${pad(row, 2)} |${line}|`);
}

console.log('\nASCII map (north at top; ocean east):');
console.log(`     +${'-'.repeat(world.cols)}+`);
for (const line of lines) console.log(line);
console.log(`     +${'-'.repeat(world.cols)}+`);
console.log('legend: (space)=ocean  ~=coast  ==lake  .=grassland  ,=plains  ^=hills  b=beach  F=forest  J=jungle  m=marsh  f=floodplain  #=town');

// --- Sanity checks ----------------------------------------------------
const centreCol = (world.cols - 1) / 2;
let oceanEast = 0;
let oceanWest = 0;
let oceanEastOfCoast = true;
for (let row = 0; row < world.rows; row++) {
  for (let col = 0; col < world.cols; col++) {
    const tile = byKey.get(`${col},${row}`);
    if (tile.base !== 'ocean') continue;
    if (col >= centreCol) oceanEast++;
    else oceanWest++;
  }
}
for (let row = 0; row < world.rows; row++) {
  let seenLand = false;
  for (let col = 0; col < world.cols; col++) {
    const tile = byKey.get(`${col},${row}`);
    if (!tile.water) seenLand = true;
    if (tile.base === 'ocean' && !seenLand && col < world.cols - 3) oceanEastOfCoast = false;
  }
}
console.log('\nSanity:');
// Structural integrity (renderer/minimap depend on all of this).
let finiteTiles = 0;
let badTiles = 0;
const keys = new Set();
let originCounts = { osm: 0, derived: 0, fallback: 0 };
for (const tile of world.tiles) {
  const finite =
    Number.isFinite(tile.x) &&
    Number.isFinite(tile.y) &&
    Number.isFinite(tile.lat) &&
    Number.isFinite(tile.lon);
  if (finite) finiteTiles++;
  else badTiles++;
  if (tile.key !== `${tile.col},${tile.row}`) badTiles++;
  if (!Array.isArray(tile.routes) || !Array.isArray(tile.labels) || !Array.isArray(tile.sources)) badTiles++;
  if (typeof tile.water !== 'boolean') badTiles++;
  if (tile.water !== ['ocean', 'coast', 'lake'].includes(tile.base)) badTiles++;
  keys.add(tile.key);
  originCounts[tile.origin] = (originCounts[tile.origin] ?? 0) + 1;
}
const citiesResolved = world.cities.every(
  (city) => city.tileKeys.length > 0 && city.tileKeys.every((key) => world.byKey.has(key)),
);
console.log(`  finite tiles: ${finiteTiles}/${world.tiles.length}, structural problems: ${badTiles}`);
console.log(`  unique keys: ${keys.size}, byKey size: ${world.byKey.size}`);
console.log(`  origins: ${JSON.stringify(originCounts)}`);
console.log(`  city tileKeys resolvable: ${citiesResolved ? 'yes' : 'NO'}`);
console.log(`  generateAt: ${world.meta.generatedAt}, notes: ${world.meta.notes.length}`);

console.log('\nSanity:');
console.log(`  ocean tiles east of centre: ${oceanEast}, west: ${oceanWest}`);
console.log(`  ocean only east of coastal land: ${oceanEastOfCoast ? 'yes' : 'NO — inspect the map'}`);
console.log(`  N2 motorway tiles: ${counts.motorway ?? 0}, rail tiles: ${counts.rail ?? 0}`);
console.log(`  estuary/lake tiles: ${counts.lake ?? 0}`);
for (const tile of world.tiles.filter((t) => t.base === 'lake')) {
  console.log(`    lake ${tile.key} ${tile.lat.toFixed(5)},${tile.lon.toFixed(5)} labels=${JSON.stringify(tile.labels)} river=${tile.river === true}`);
}
const parkRynie = world.cities.find((c) => c.name === 'Park Rynie');
const scottburgh = world.cities.find((c) => c.name === 'Scottburgh');
console.log(`  Park Rynie centre: ${parkRynie ? `${parkRynie.lat.toFixed(4)}, ${parkRynie.lon.toFixed(4)}` : 'MISSING'}`);
console.log(`  Scottburgh centre: ${scottburgh ? `${scottburgh.lat.toFixed(4)}, ${scottburgh.lon.toFixed(4)}` : 'MISSING'}`);
