#!/usr/bin/env node
/**
 * Park Rynie — OSM fetch & prune
 * ==============================
 *
 * Builds `public/data/osm-park-rynie.json`: a small, committed, offline bundle
 * of real OpenStreetMap geometry for the Park Rynie / Scottburgh stretch of the
 * KwaZulu-Natal south coast. The app never talks to OSM at runtime — it loads
 * this file — so the map works offline and the data is reviewable in git.
 *
 * Usage:
 *   node scripts/fetch-osm.mjs            # fetch (network) and write bundle
 *   node scripts/fetch-osm.mjs --from-file /tmp/pr-big.osm   # convert a local XML
 *
 * Data source: OSM API 0.6 `/map?bbox=` (full ways, relations and nodes, no
 * Overpass queueing). A larger bbox than the playable map is fetched on purpose
 * so the coastline runs past every edge of the map and the ocean flood-fill in
 * src/data/classify.ts has no open ends.
 *
 * Licence: © OpenStreetMap contributors, ODbL 1.0.
 *
 * Bundle schema (see src/data/geo-types.ts for the TS mirror):
 *   {
 *     meta:  { name, region, country, center, bounds, fetchBounds, generatedAt,
 *              source, attribution, license, counts, notes },
 *     ways:  [{ id, tags, closed, geometry: [lon, lat][] }],
 *     nodes: [{ id, lat, lon, tags }],
 *     areas: [{ id, tags, outer: [lon,lat][][], inner: [lon,lat][][] }]
 *   }
 * Coordinates are [longitude, latitude] (GeoJSON order), rounded to 6 dp.
 */

import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_FILE = resolve(ROOT, 'public/data/osm-park-rynie.json');

/** The playable map window. */
const MAP_BOUNDS = {
  minLat: -30.375,
  minLon: 30.695,
  maxLat: -30.275,
  maxLon: 30.795,
};

/**
 * A wider window actually fetched from OSM: gives complete coastline ways that
 * run past the map edges (needed for the ocean flood-fill) plus a margin for
 * features that straddle the boundary (sugar cane fields, the N2, the estuary).
 */
const FETCH_BOUNDS = {
  minLat: -30.4,
  minLon: 30.675,
  maxLat: -30.25,
  maxLon: 30.815,
};

const CENTER = { lat: -30.3225, lon: 30.7377778 };

const OSM_API = 'https://api.openstreetmap.org/api/0.6/map';

/** Tag keys worth keeping. Everything else (power, addr:*, FIXME, …) is dropped. */
const KEEP_TAGS = new Set([
  'name',
  'name:en',
  'natural',
  'landuse',
  'leisure',
  'building',
  'highway',
  'railway',
  'waterway',
  'amenity',
  'shop',
  'place',
  'tourism',
  'man_made',
  'aeroway',
  'surface',
  'sport',
  'ref',
  'operator',
  'wikipedia',
  'wikidata',
  'ele',
  'bridge',
  'tunnel',
  'layer',
  'oneway',
  'service',
  'usage',
  'designation',
  'wetland',
  'boundary',
  'protection_title',
  'population',
  'lanes',
  'maxspeed',
  'gauge',
  'electrified',
  'description',
  'opening_hours',
  'website',
  'phone',
  'showground',
]);

/** Way tag keys that make a way worth keeping at all. */
const KEEP_WAY_KEYS = [
  'natural',
  'landuse',
  'leisure',
  'building',
  'highway',
  'railway',
  'waterway',
  'amenity',
  'man_made',
  'aeroway',
  'boundary',
  'tourism',
  'place',
  'sport',
];

/** Node tag keys that make a node worth keeping as a point of interest. */
const KEEP_NODE_KEYS = [
  'place',
  'natural',
  'amenity',
  'shop',
  'tourism',
  'railway',
  'man_made',
  'aeroway',
  'leisure',
  'historic',
  'highway',
  'building',
];

const MULTIPOLYGON_KEYS = ['natural', 'landuse', 'leisure', 'building', 'amenity', 'boundary'];

/* ------------------------------------------------------------------ *
 * Tiny OSM XML parser
 * ------------------------------------------------------------------ */

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeEntities(value) {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) {
      return String.fromCodePoint(parseInt(entity.slice(1), 10));
    }
    return ENTITIES[entity] ?? match;
  });
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = decodeEntities(m[2]);
  return attrs;
}

/**
 * Parse an OSM XML document into nodes/ways/relations.
 * The /map response is simple, well-formed XML, so a small tokenizer is enough
 * and avoids adding an XML dependency.
 */
function parseOsmXml(xml) {
  const nodes = [];
  const ways = [];
  const relations = [];

  const tagRe = /<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  let current = null;
  let m;

  while ((m = tagRe.exec(xml))) {
    const [, closing, tag, attrRaw, selfClosing] = m;
    if (closing) {
      current = null;
      continue;
    }
    const attrs = parseAttrs(attrRaw);

    if (tag === 'node') {
      const node = {
        id: Number(attrs.id),
        lat: Number(attrs.lat),
        lon: Number(attrs.lon),
        tags: {},
      };
      nodes.push(node);
      current = selfClosing ? null : { kind: 'node', node };
    } else if (tag === 'way') {
      const way = { id: Number(attrs.id), refs: [], tags: {} };
      ways.push(way);
      current = selfClosing ? null : { kind: 'way', way };
    } else if (tag === 'relation') {
      const relation = { id: Number(attrs.id), members: [], tags: {} };
      relations.push(relation);
      current = selfClosing ? null : { kind: 'relation', relation };
    } else if (tag === 'tag' && current) {
      const key = attrs.k;
      const value = attrs.v;
      if (key === undefined || value === undefined) continue;
      if (current.kind === 'node') current.node.tags[key] = value;
      else if (current.kind === 'way') current.way.tags[key] = value;
      else current.relation.tags[key] = value;
    } else if (tag === 'nd' && current?.kind === 'way') {
      current.way.refs.push(Number(attrs.ref));
    } else if (tag === 'member' && current?.kind === 'relation') {
      current.relation.members.push({
        type: attrs.type,
        ref: Number(attrs.ref),
        role: attrs.role ?? '',
      });
    }
  }

  return { nodes, ways, relations };
}

/* ------------------------------------------------------------------ *
 * Filtering / projection helpers
 * ------------------------------------------------------------------ */

const inBounds = (lat, lon, b) =>
  lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;

const round6 = (n) => Math.round(n * 1e6) / 1e6;

function pickTags(tags, keep) {
  const out = {};
  for (const [key, value] of Object.entries(tags)) {
    if (keep.has(key)) out[key] = value;
  }
  return out;
}

function hasAnyKey(tags, keys) {
  return keys.some((key) => key in tags);
}

/** Assemble closed rings from open way fragments (multipolygon outers). */
function assembleRings(ways, nodeCoords) {
  const unused = ways.slice();
  const rings = [];

  while (unused.length > 0) {
    const seed = unused.shift();
    let ring = seed.refs.slice();
    let progress = true;
    while (progress && ring.length > 2 && ring[0] !== ring[ring.length - 1]) {
      progress = false;
      for (let i = 0; i < unused.length; i++) {
        const candidate = unused[i];
        const first = candidate.refs[0];
        const last = candidate.refs[candidate.refs.length - 1];
        const tail = ring[ring.length - 1];
        if (first === tail) {
          ring = ring.concat(candidate.refs.slice(1));
        } else if (last === tail) {
          ring = ring.concat(candidate.refs.slice(0, -1).reverse());
        } else if (last === ring[0]) {
          ring = candidate.refs.slice(0, -1).concat(ring);
        } else if (first === ring[0]) {
          ring = candidate.refs.slice(1).reverse().concat(ring);
        } else {
          continue;
        }
        unused.splice(i, 1);
        progress = true;
        break;
      }
    }
    const coords = ring.map((ref) => nodeCoords.get(ref)).filter(Boolean);
    if (coords.length >= 3) rings.push(coords);
  }
  return rings;
}

/* ------------------------------------------------------------------ *
 * Fetch
 * ------------------------------------------------------------------ */

async function fetchOverpass() {
  const b = FETCH_BOUNDS;
  const bbox = `${b.minLat},${b.minLon},${b.maxLat},${b.maxLon}`;
  const query = `[out:json][timeout:120];(` +
    [
      'natural',
      'landuse',
      'leisure',
      'building',
      'highway',
      'railway',
      'waterway',
      'amenity',
      'shop',
      'place',
      'tourism',
      'man_made',
      'aeroway',
    ]
      .map((key) => `way["${key}"](${bbox});`)
      .join('') +
    `node["place"](${bbox});node["amenity"](${bbox});node["shop"](${bbox});node["tourism"](${bbox});` +
    `node["natural"](${bbox});node["railway"](${bbox});` +
    `);out geom;`;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];

  let lastError = new Error('no Overpass endpoint tried');
  for (const endpoint of endpoints) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'park-rynie-map/0.1 (personal hex-map project)',
          },
          body: new URLSearchParams({ data: query }).toString(),
          signal: AbortSignal.timeout(150_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} from ${endpoint}`);
        const json = await response.json();
        return osmJsonToXmlish(json);
      } catch (error) {
        lastError = error;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

/**
 * Overpass `out geom;` returns geometry inline. Convert it to the same shape the
 * XML parser produces so downstream code has one path.
 */
function osmJsonToXmlish(json) {
  const nodes = [];
  const ways = [];
  for (const element of json.elements ?? []) {
    if (element.type === 'node') {
      nodes.push({ id: element.id, lat: element.lat, lon: element.lon, tags: { ...element.tags } });
    } else if (element.type === 'way' && Array.isArray(element.geometry)) {
      const refs = [];
      element.geometry.forEach((point, index) => {
        if (!point) return;
        const id = `geom-${element.id}-${index}`;
        nodes.push({ id, lat: point.lat, lon: point.lon, tags: {} });
        refs.push(id);
      });
      ways.push({ id: element.id, refs, tags: { ...element.tags } });
    }
  }
  return { nodes, ways, relations: [] };
}

async function fetchOsmApi() {
  const b = FETCH_BOUNDS;
  const url = `${OSM_API}?bbox=${b.minLon},${b.minLat},${b.maxLon},${b.maxLat}`;
  const response = await fetch(url, {
    headers: { 'User-Agent': 'park-rynie-map/0.1 (personal hex-map project)' },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`OSM API HTTP ${response.status}`);
  return response.text();
}

/* ------------------------------------------------------------------ *
 * Build bundle
 * ------------------------------------------------------------------ */

function buildBundle({ nodes, ways, relations }) {
  const nodeCoords = new Map();
  for (const node of nodes) nodeCoords.set(node.id, [node.lon, node.lat]);

  // Keep ways that describe land, water, roads, rail or buildings, and that
  // actually pass through the playable window.
  const keptWays = [];
  const usedNodeIds = new Set();
  for (const way of ways) {
    if (!hasAnyKey(way.tags, KEEP_WAY_KEYS)) continue;
    const coords = way.refs.map((ref) => nodeCoords.get(ref)).filter(Boolean);
    if (coords.length < 2) continue;
    const touches = coords.some(([lon, lat]) => inBounds(lat, lon, FETCH_BOUNDS));
    if (!touches) continue;

    keptWays.push({
      id: way.id,
      tags: pickTags(way.tags, KEEP_TAGS),
      closed: way.refs.length > 2 && way.refs[0] === way.refs[way.refs.length - 1],
      geometry: coords.map(([lon, lat]) => [round6(lon), round6(lat)]),
    });
    for (const ref of way.refs) usedNodeIds.add(ref);
  }

  // Points of interest: tagged nodes inside the (slightly padded) map window.
  const keptNodes = [];
  for (const node of nodes) {
    if (!hasAnyKey(node.tags, KEEP_NODE_KEYS)) continue;
    if (!inBounds(node.lat, node.lon, FETCH_BOUNDS)) continue;
    keptNodes.push({
      id: node.id,
      lat: round6(node.lat),
      lon: round6(node.lon),
      tags: pickTags(node.tags, KEEP_TAGS),
    });
  }

  // Multipolygon relations: flatten outer/inner rings into explicit areas.
  const wayById = new Map(ways.map((way) => [way.id, way]));
  const areas = [];
  for (const relation of relations) {
    if (relation.tags.type !== 'multipolygon') continue;
    if (!hasAnyKey(relation.tags, MULTIPOLYGON_KEYS)) continue;
    const outerWays = [];
    const innerWays = [];
    for (const member of relation.members) {
      if (member.type !== 'way') continue;
      const memberWay = wayById.get(member.ref);
      if (!memberWay) continue;
      if (member.role === 'inner') innerWays.push(memberWay);
      else outerWays.push(memberWay);
    }
    const outer = assembleRings(outerWays, nodeCoords);
    const inner = assembleRings(innerWays, nodeCoords);
    if (outer.length === 0) continue;
    areas.push({
      id: relation.id,
      tags: pickTags(relation.tags, KEEP_TAGS),
      outer: outer.map((ring) => ring.map(([lon, lat]) => [round6(lon), round6(lat)])),
      inner: inner.map((ring) => ring.map(([lon, lat]) => [round6(lon), round6(lat)])),
    });
  }

  const counts = {
    ways: keptWays.length,
    nodes: keptNodes.length,
    areas: areas.length,
    buildings: keptWays.filter((w) => w.tags.building).length,
    highways: keptWays.filter((w) => w.tags.highway).length,
    railways: keptWays.filter((w) => w.tags.railway).length,
    waterways: keptWays.filter((w) => w.tags.waterway).length,
    coastline: keptWays.filter((w) => w.tags.natural === 'coastline').length,
    landuse: keptWays.filter((w) => w.tags.landuse).length,
  };

  return {
    meta: {
      name: 'Park Rynie',
      region: 'uMdoni Local Municipality, Ugu District, KwaZulu-Natal',
      country: 'South Africa',
      center: CENTER,
      bounds: MAP_BOUNDS,
      fetchBounds: FETCH_BOUNDS,
      generatedAt: new Date().toISOString(),
      source: 'OpenStreetMap',
      sourceUrl: 'https://www.openstreetmap.org',
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0 — https://opendatacommons.org/licenses/odbl/1-0/',
      counts,
      notes: [
        'Geometry is [longitude, latitude] in EPSG:4326, rounded to 6 decimal places.',
        'The fetched window is larger than the playable map so coastline ways run past every edge.',
        'Building footprints are sparse in this rural stretch; urban density is supplemented by residential landuse and street density.',
      ],
    },
    ways: keptWays,
    nodes: keptNodes,
    areas,
  };
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

async function main() {
  const fromFileArg = process.argv.indexOf('--from-file');
  let parsed;

  if (fromFileArg !== -1) {
    const file = process.argv[fromFileArg + 1];
    if (!file || !existsSync(file)) throw new Error(`--from-file not found: ${file}`);
    console.log(`Parsing local OSM XML: ${file}`);
    parsed = parseOsmXml(await readFile(file, 'utf8'));
  } else {
    let xml = null;
    try {
      console.log('Fetching OSM extract via Overpass…');
      parsed = await fetchOverpass();
    } catch (error) {
      console.warn(`Overpass unavailable (${error.message}); falling back to the OSM API.`);
      try {
        xml = await fetchOsmApi();
        parsed = parseOsmXml(xml);
      } catch (apiError) {
        throw new Error(
          `Could not fetch OSM data. Overpass: ${error.message}. OSM API: ${apiError.message}`,
        );
      }
    }
  }

  console.log(
    `Parsed: ${parsed.ways.length} ways, ${parsed.nodes.length} nodes, ${parsed.relations.length} relations`,
  );

  const bundle = buildBundle(parsed);
  await mkdir(dirname(OUT_FILE), { recursive: true });
  const json = JSON.stringify(bundle);
  await writeFile(OUT_FILE, json, 'utf8');

  const mb = (Buffer.byteLength(json) / 1024 / 1024).toFixed(2);
  console.log(`Wrote ${OUT_FILE} (${mb} MB)`);
  console.log('Counts:', bundle.meta.counts);
}

main().catch((error) => {
  console.error('\nOSM fetch failed:', error.message);
  if (existsSync(OUT_FILE)) {
    console.error('Existing bundle left untouched.');
  }
  process.exitCode = 1;
});
