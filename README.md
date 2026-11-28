# South Africa — Civilization map

A hex map of South Africa in the style of a 4X strategy game. The geography is real. The game language is a labelled translation of that geography, applied afterwards.

## Two steps, on purpose

**Ingest** (`scripts/ingest/build_facts.py`) downloads public data and writes a fact store. It does not know what a hex is, and it does not assign terrain, yields, districts or wonders.

**Translate** (`src/overlay/`) bins those facts onto a hex grid of a size you choose, then applies the game rules in `src/overlay/rules.ts`. Change the hex size without re-downloading anything.

```
public data → public/data/sa/facts.json + elev.bin + mask.bin
                              ↓
                    translate(facts, spacingKm)
                              ↓
                    canvas map, lenses, inspector
```

The fact store is a 0.01° elevation grid (~1.1 km), province and metro polygons, Census 2022 population, Stats SA provincial GDP for 2023, GeoNames places, airports, power plants, and OpenStreetMap parks, ports, universities and named mines. Rainfall is a 0.5° grid (2018–2020).

## Run

```bash
npm install
npm run dev          # http://127.0.0.1:5173
npm test
npm run typecheck
```

Rebuild the fact store (needs network, several minutes):

```bash
npm run ingest
```

The map opens at 25 km. The switcher also paints 10 km and 5 km. The Resolution panel measures 2 km and 1 km without drawing them.

## What a finer hex actually buys

Finer hexes only help where the facts are finer than the hex.

- Elevation is ~1.1 km, so hills (relief *inside* a hex) are real at 25 km and mostly gone at 1 km.
- Rain is ~55 km, so biome class does not get sharper below that.
- A metro population is one census figure. Splitting Johannesburg into 10 km hexes spreads that figure evenly. It does not reveal Soweto’s population.
- Provincial GDP is one number. Finer hexes spread the same rand over more tiles.

City points, mines, plants and airports do split onto their own hexes as the grid shrinks. The Resolution panel measures which pairs separate, from the coordinates, at each size.

## Honesty

Gold pips are an allocation of provincial GDP, not a survey of the hex. Food and production are game points. A national park is a Wonder because OpenStreetMap names it, not because we have visitor numbers. GeoNames populations are not census counts; the eight metro banners use Census 2022. OSM mine coverage is incomplete — a missing gold mine is a missing fact, not a zero.

## Sources

Listed in the app under Sources. The main ones:

- geoBoundaries (CC BY 3.0 IGO), from the Municipal Demarcation Board
- Terrarium elevation tiles (AWS open data)
- Statistics South Africa Census 2022 and P0441.2 provincial GDP, 2023
- GeoNames (CC BY 4.0)
- OurAirports (CC0)
- Global Power Plant Database, WRI (CC BY 4.0)
- Open-Meteo archive precipitation (CC BY 4.0)
- OpenStreetMap (ODbL)

Not affiliated with Firaxis. Civilization is their trademark.

The town-scale Park Rynie experiment is still in `src/data` and `src/render`. It is not what the site boots.
