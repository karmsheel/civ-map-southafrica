#!/usr/bin/env python3
"""Ingest public South African geography into hex-agnostic facts.

This script does not know about Civilization. It does not assign terrain
classes, yields, districts or wonders. Those are a later translation of the
files this script writes.

Outputs (all under public/data/sa/):
  facts.json   metadata, admin units, points, climate, source records
  elev.bin     int16 little-endian elevation, metres, row-major from the north
  mask.bin     uint8 land class, same shape as the elevation grid

Rerun:  python3 scripts/ingest/build_facts.py
Network is required the first time. Raw downloads are cached in /tmp/sa-raw.
"""

from __future__ import annotations

import csv
import json
import math
import os
import struct
import sys
import time
import urllib.parse
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "public", "data", "sa")
RAW = os.environ.get("SA_RAW", "/tmp/sa-raw")
UA = "sa-civ-facts/1 (local research ingest; contact: local)"

# Mainland window. Prince Edward Islands sit far south of this and are omitted
# on purpose — they are not on the playable sheet.
MIN_LON, MAX_LON = 16.25, 33.05
MIN_LAT, MAX_LAT = -34.95, -21.95
STEP = 0.01  # ~1.1 km. Finer than a 2 km hex, so the resolution study can see the grain.
Z_ELEV = 7

# Stats SA P0441.2 Table 1, GDP at current prices, 2023, Rand million.
# https://www.statssa.gov.za/publications/P04412/P044122023.pdf
GDP_MILLION_2023 = {
    "WC": 984_653,
    "EC": 537_352,
    "NC": 158_236,
    "FS": 342_064,
    "KZ": 1_137_671,
    "NW": 449_149,
    "GT": 2_329_820,
    "MP": 549_466,
    "LI": 535_582,
}
GDP_TOTAL_MILLION_2023 = 7_023_994

# Stats SA Census 2022 provincial population.
# Media release 10 Oct 2023 (national 62 million, Gauteng 15 million, Northern
# Cape 1.3 million) and the provincial table disseminated from that census.
POP_2022 = {
    "GT": 15_099_422,
    "KZ": 12_423_907,
    "WC": 7_433_019,
    "EC": 7_230_204,
    "LI": 6_572_720,
    "MP": 5_143_324,
    "NW": 3_804_548,
    "FS": 2_964_412,
    "NC": 1_355_946,
}
POP_NATIONAL_2022 = 62_027_503

# Largest industry in the province, Stats SA P0441.2 Figure 2, 2023.
INDUSTRY_2023 = {
    "GT": ("finance, real estate and business services", 27),
    "WC": ("finance, real estate and business services", 26),
    "FS": ("finance, real estate and business services", 18),
    "EC": ("personal services", 23),
    "LI": ("personal services", 21),
    "KZ": ("personal services", 19),
    "NW": ("mining and quarrying", 25),
    "MP": ("mining and quarrying", 18),
    "NC": ("mining and quarrying", 17),
}

# Census 2022 metropolitan populations. Read from the census table compiled at
# https://en.wikipedia.org/wiki/Metropolitan_municipality_(South_Africa)
# which cites the Stats SA census dissemination. National magnitude matches
# the 10 Oct 2023 Stats SA media release.
METRO_POP_2022 = {
    "City of Johannesburg": 4_803_262,
    "City of Cape Town": 4_772_864,
    "eThekwini": 4_239_901,
    "Ekurhuleni": 4_066_691,
    "City of Tshwane": 4_040_315,
    "Nelson Mandela Bay": 1_190_496,
    "Buffalo City": 975_255,
    "Mangaung": 811_431,
}
METRO_SEAT_NAMES = {
    "City of Johannesburg": ("Johannesburg",),
    "City of Cape Town": ("Cape Town",),
    "City of Tshwane": ("Pretoria",),
    "Ekurhuleni": ("Germiston",),
    "eThekwini": ("Durban",),
    "Nelson Mandela Bay": ("Gqeberha", "Port Elizabeth"),
    "Buffalo City": ("East London",),
    "Mangaung": ("Bloemfontein",),
}

GEONAMES_ADMIN = {
    "ZA.05": "EC",
    "ZA.03": "FS",
    "ZA.06": "GT",
    "ZA.02": "KZ",
    "ZA.09": "LI",
    "ZA.07": "MP",
    "ZA.10": "NW",
    "ZA.08": "NC",
    "ZA.11": "WC",
}

NAME_FIX = {"Nothern Cape": "Northern Cape"}


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch(url: str, dest: str, timeout: int = 90) -> str:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.exists(dest) and os.path.getsize(dest) > 50:
        return dest
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
    with open(dest, "wb") as fh:
        fh.write(data)
    return dest


def load_geojson(path: str) -> dict:
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def iter_polygons(geom: dict):
    kind = geom.get("type")
    if kind == "Polygon":
        yield geom["coordinates"]
    elif kind == "MultiPolygon":
        yield from geom["coordinates"]
    elif kind == "GeometryCollection":
        for child in geom.get("geometries", []):
            yield from iter_polygons(child)


def rings_of(geom: dict) -> list[list[list[float]]]:
    out = []
    for poly in iter_polygons(geom):
        for ring in poly:
            if len(ring) >= 4:
                out.append(ring)
    return out


def perp_dist(point, start, end) -> float:
    if start == end:
        return math.hypot(point[0] - start[0], point[1] - start[1])
    dx, dy = end[0] - start[0], end[1] - start[1]
    t = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dy))


def douglas_peucker(ring: list[list[float]], tol: float) -> list[list[float]]:
    if len(ring) < 5:
        return ring
    closed = ring[0] == ring[-1]
    pts = ring[:-1] if closed else ring
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        start, end = pts[a], pts[b]
        worst, worst_i = 0.0, None
        for i in range(a + 1, b):
            d = perp_dist(pts[i], start, end)
            if d > worst:
                worst, worst_i = d, i
        if worst_i is not None and worst > tol:
            keep.add(worst_i)
            stack.append((a, worst_i))
            stack.append((worst_i, b))
    simplified = [pts[i] for i in sorted(keep)]
    if closed:
        simplified.append(simplified[0])
    return simplified


def simplify_outers(geom: dict, tol: float) -> list[list[list[float]]]:
    outers = []
    for poly in iter_polygons(geom):
        if not poly:
            continue
        ring = douglas_peucker(poly[0], tol)
        if len(ring) >= 4:
            outers.append([[round(x, 4), round(y, 4)] for x, y in ring])
    return outers


def point_in_rings(lon: float, lat: float, rings: list[list[list[float]]]) -> bool:
    inside = False
    for ring in rings:
        j = len(ring) - 1
        for i in range(len(ring)):
            xi, yi = ring[i][0], ring[i][1]
            xj, yj = ring[j][0], ring[j][1]
            if (yi > lat) != (yj > lat):
                x_cross = (xj - xi) * (lat - yi) / (yj - yi + 1e-18) + xi
                if lon < x_cross:
                    inside = not inside
            j = i
    return inside


def scanline_fill(mask: bytearray, cols: int, rows: int, rings: list, value: int, only_over: set[int] | None) -> int:
    """Even-odd fill. only_over limits writes to those existing mask values."""
    written = 0
    if not rings:
        return 0
    lat_min = min(pt[1] for ring in rings for pt in ring)
    lat_max = max(pt[1] for ring in rings for pt in ring)
    row0 = max(0, int((MAX_LAT - lat_max) / STEP) - 1)
    row1 = min(rows - 1, int((MAX_LAT - lat_min) / STEP) + 1)
    for r in range(row0, row1 + 1):
        lat = MAX_LAT - (r + 0.5) * STEP
        xs: list[float] = []
        for ring in rings:
            n = len(ring)
            for i in range(n - 1):
                x0, y0 = ring[i]
                x1, y1 = ring[i + 1]
                if y0 == y1:
                    continue
                if (y0 <= lat < y1) or (y1 <= lat < y0):
                    t = (lat - y0) / (y1 - y0)
                    xs.append(x0 + t * (x1 - x0))
        if len(xs) < 2:
            continue
        xs.sort()
        row_off = r * cols
        pair = 0
        while pair + 1 < len(xs):
            c0 = max(0, int((xs[pair] - MIN_LON) / STEP))
            c1 = min(cols - 1, int((xs[pair + 1] - MIN_LON) / STEP))
            for c in range(c0, c1 + 1):
                cur = mask[row_off + c]
                if only_over is None or cur in only_over:
                    if cur != value:
                        mask[row_off + c] = value
                        written += 1
            pair += 2
    return written


def decode_png_rgb(data: bytes) -> tuple[int, int, bytes]:
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a png")
    pos = 8
    width = height = None
    color = None
    idat = bytearray()
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit, color, comp, filt, inter = struct.unpack(">IIBBBBB", chunk[:13])
            if bit != 8 or color not in (2, 6) or inter != 0:
                raise ValueError(f"unsupported png {width}x{height} bit={bit} color={color} inter={inter}")
        elif ctype == b"IDAT":
            idat += chunk
        elif ctype == b"IEND":
            break
    if width is None or height is None or color is None:
        raise ValueError("png missing header")
    raw = zlib.decompress(bytes(idat))
    channels = 3 if color == 2 else 4
    stride = width * channels
    rows = bytearray(height * width * 3)
    i = 0
    prev = bytearray(stride)

    def paeth(a: int, b: int, c: int) -> int:
        p = a + b - c
        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
        if pa <= pb and pa <= pc:
            return a
        if pb <= pc:
            return b
        return c

    for y in range(height):
        filt = raw[i]
        i += 1
        row = bytearray(raw[i : i + stride])
        i += stride
        if filt == 1:
            for x in range(stride):
                left = row[x - channels] if x >= channels else 0
                row[x] = (row[x] + left) & 255
        elif filt == 2:
            for x in range(stride):
                row[x] = (row[x] + prev[x]) & 255
        elif filt == 3:
            for x in range(stride):
                left = row[x - channels] if x >= channels else 0
                row[x] = (row[x] + ((left + prev[x]) // 2)) & 255
        elif filt == 4:
            for x in range(stride):
                a = row[x - channels] if x >= channels else 0
                b = prev[x]
                c = prev[x - channels] if x >= channels else 0
                row[x] = (row[x] + paeth(a, b, c)) & 255
        elif filt != 0:
            raise ValueError(f"png filter {filt}")
        prev = row
        base = y * width * 3
        if channels == 3:
            rows[base : base + stride] = row
        else:
            for x in range(width):
                rows[base + x * 3] = row[x * 4]
                rows[base + x * 3 + 1] = row[x * 4 + 1]
                rows[base + x * 3 + 2] = row[x * 4 + 2]
    return width, height, bytes(rows)


def lonlat_to_tile(lon: float, lat: float, z: int) -> tuple[int, int]:
    n = 2**z
    x = int((lon + 180) / 360 * n)
    lat_r = math.radians(max(-85.0, min(85.0, lat)))
    y = int((1 - math.log(math.tan(lat_r) + 1 / math.cos(lat_r)) / math.pi) / 2 * n)
    return x, y


def download_elevation_tiles() -> dict[tuple[int, int], bytes]:
    nw = lonlat_to_tile(MIN_LON, MAX_LAT, Z_ELEV)
    se = lonlat_to_tile(MAX_LON, MIN_LAT, Z_ELEV)
    tiles = [(x, y) for x in range(nw[0], se[0] + 1) for y in range(nw[1], se[1] + 1)]
    log(f"elevation tiles z={Z_ELEV}: {len(tiles)} ({nw} → {se})")
    os.makedirs(os.path.join(RAW, "tiles"), exist_ok=True)

    def one(xy: tuple[int, int]) -> tuple[tuple[int, int], bytes | None]:
        x, y = xy
        dest = os.path.join(RAW, "tiles", f"{Z_ELEV}_{x}_{y}.png")
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z_ELEV}/{x}/{y}.png"
        try:
            fetch(url, dest, timeout=40)
            return xy, open(dest, "rb").read()
        except Exception as exc:
            log(f"  tile {x},{y} failed: {exc}")
            return xy, None

    decoded: dict[tuple[int, int], bytes] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for xy, blob in pool.map(one, tiles):
            if not blob:
                continue
            try:
                _w, _h, rgb = decode_png_rgb(blob)
            except Exception as exc:
                log(f"  decode {xy} failed: {exc}")
                continue
            decoded[xy] = rgb
    log(f"decoded {len(decoded)} / {len(tiles)} elevation tiles")
    return decoded


def sample_elevation(tiles: dict[tuple[int, int], bytes], lon: float, lat: float) -> int:
    n = 2**Z_ELEV
    xf = (lon + 180) / 360 * n
    lat_r = math.radians(max(-85.0, min(85.0, lat)))
    yf = (1 - math.log(math.tan(lat_r) + 1 / math.cos(lat_r)) / math.pi) / 2 * n
    tx, ty = int(xf), int(yf)
    rgb = tiles.get((tx, ty))
    if rgb is None:
        return 0
    px = min(255, max(0, int((xf - tx) * 256)))
    py = min(255, max(0, int((yf - ty) * 256)))
    i = (py * 256 + px) * 3
    red, green, blue = rgb[i], rgb[i + 1], rgb[i + 2]
    return int(round((red * 256 + green + blue / 256.0) - 32768))


def post_json(url: str, body: bytes, timeout: int = 180) -> dict:
    req = urllib.request.Request(
        url,
        data=body,
        headers={"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_overpass() -> list[dict]:
    cache = os.path.join(RAW, "overpass.json")
    if os.path.exists(cache) and os.path.getsize(cache) > 1000:
        log(f"overpass cache {cache}")
        return json.load(open(cache, encoding="utf-8")).get("elements", [])
    query = """
[out:json][timeout:180];
(
  nwr["boundary"="national_park"](-35,16.2,-21.8,33.2);
  nwr["boundary"="protected_area"]["protect_class"="2"](-35,16.2,-21.8,33.2);
  nwr["amenity"="university"]["name"](-35,16.2,-21.8,33.2);
  nwr["amenity"="ferry_terminal"]["name"](-35,16.2,-21.8,33.2);
  nwr["harbour"="yes"](-35,16.2,-21.8,33.2);
  nwr["industrial"="port"]["name"](-35,16.2,-21.8,33.2);
  nwr["landuse"="port"]["name"](-35,16.2,-21.8,33.2);
  nwr["man_made"="mine"]["name"](-35,16.2,-21.8,33.2);
  nwr["resource"~"gold|platinum|diamond|coal|iron|chrom|manganese|copper|uranium|nickel",i](-35,16.2,-21.8,33.2);
);
out center tags;
""".strip()
    endpoints = (
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
    )
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last = None
    for url in endpoints:
        try:
            log(f"overpass {url}")
            data = post_json(url, payload, timeout=200)
            with open(cache, "w", encoding="utf-8") as fh:
                json.dump(data, fh)
            return data.get("elements", [])
        except Exception as exc:
            last = exc
            log(f"  overpass failed: {exc}")
    log(f"overpass unavailable ({last}); parks/mines/ports/universities will be empty")
    return []


def element_point(el: dict) -> tuple[float, float] | None:
    if "lat" in el and "lon" in el:
        return float(el["lat"]), float(el["lon"])
    center = el.get("center") or {}
    if "lat" in center and "lon" in center:
        return float(center["lat"]), float(center["lon"])
    return None


def classify_overpass(elements: list[dict]) -> dict[str, list[dict]]:
    parks, mines, ports, universities = [], [], [], []
    seen: set[tuple[str, str]] = set()
    for el in elements:
        tags = el.get("tags") or {}
        name = (tags.get("name") or "").strip()
        point = element_point(el)
        if point is None:
            continue
        lat, lon = point
        if not (MIN_LAT <= lat <= MAX_LAT and MIN_LON <= lon <= MAX_LON):
            continue
        kind = None
        if tags.get("boundary") == "national_park" or (
            tags.get("boundary") == "protected_area" and tags.get("protect_class") == "2"
        ):
            kind = "park"
        elif tags.get("amenity") == "university":
            kind = "university"
        elif tags.get("harbour") == "yes" or tags.get("industrial") == "port" or tags.get("landuse") == "port":
            kind = "port"
        elif tags.get("man_made") == "mine" or tags.get("resource"):
            kind = "mine"
        if kind is None or not name:
            continue
        key = (kind, name.casefold())
        if key in seen:
            continue
        seen.add(key)
        row = {
            "id": f"osm-{el.get('type', 'n')}-{el.get('id')}",
            "name": name,
            "lat": round(lat, 5),
            "lon": round(lon, 5),
            "kind": kind,
        }
        if kind == "mine":
            resource = tags.get("resource") or tags.get("commodity") or ""
            row["resource"] = resource
            row["operator"] = tags.get("operator") or ""
            mines.append(row)
        elif kind == "park":
            parks.append(row)
        elif kind == "port":
            ports.append(row)
        else:
            universities.append(row)
    mines.sort(key=lambda r: (0 if r.get("resource") else 1, r["name"]))
    return {
        "parks": parks[:80],
        "mines": mines[:350],
        "ports": ports[:40],
        "universities": universities[:80],
    }


def fetch_climate() -> dict:
    """Annual precipitation on a 0.5° grid, mean of 2018–2020. Hex-agnostic."""
    cache = os.path.join(RAW, "climate.json")
    if os.path.exists(cache) and os.path.getsize(cache) > 100:
        log("climate cache")
        return json.load(open(cache, encoding="utf-8"))
    step = 0.5
    lats = []
    lat = MAX_LAT - step / 2
    while lat > MIN_LAT:
        lats.append(round(lat, 4))
        lat -= step
    lons = []
    lon = MIN_LON + step / 2
    while lon < MAX_LON:
        lons.append(round(lon, 4))
        lon += step
    points = [(la, lo) for la in lats for lo in lons]
    log(f"climate samples {len(points)} at {step}°")
    rain = [-1] * len(points)
    batch = 20
    for start in range(0, len(points), batch):
        chunk = points[start : start + batch]
        qs = urllib.parse.urlencode(
            {
                "latitude": ",".join(str(p[0]) for p in chunk),
                "longitude": ",".join(str(p[1]) for p in chunk),
                "start_date": "2018-01-01",
                "end_date": "2020-12-31",
                "daily": "precipitation_sum",
            }
        )
        url = "https://archive-api.open-meteo.com/v1/archive?" + qs
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            log(f"  climate batch {start} failed: {exc}")
            time.sleep(0.4)
            continue
        rows = payload if isinstance(payload, list) else [payload]
        for i, row in enumerate(rows):
            daily = (row.get("daily") or {}).get("precipitation_sum") or []
            vals = [v for v in daily if isinstance(v, (int, float))]
            if len(vals) < 300:
                continue
            # three calendar years; Open-Meteo includes 2020-02-29 so the span is 1096 days
            years = max(1.0, len(vals) / 365.25)
            rain[start + i] = int(round(sum(vals) / years))
        log(f"  climate {min(start + batch, len(points))}/{len(points)}")
        time.sleep(0.25)
    filled = sum(1 for v in rain if v >= 0)
    result = {
        "stepDeg": step,
        "originLon": lons[0],
        "originLat": lats[0],
        "cols": len(lons),
        "rows": len(lats),
        "unit": "mm/year",
        "years": "2018-2020",
        "model": "Open-Meteo archive API (ERA5), mean annual precipitation",
        "rainMm": rain,
        "filled": filled,
    }
    with open(cache, "w", encoding="utf-8") as fh:
        json.dump(result, fh)
    log(f"climate filled {filled}/{len(points)}")
    return result


def load_places() -> list[dict]:
    zpath = os.path.join(RAW, "ZA.zip")
    places = []
    with zipfile.ZipFile(zpath) as zf:
        with zf.open("ZA.txt") as fh:
            for raw in fh:
                parts = raw.decode("utf-8").rstrip("\n").split("\t")
                if len(parts) < 15 or parts[6] != "P":
                    continue
                feature = parts[7]
                pop = int(parts[14] or 0)
                if pop < 5000 and feature not in ("PPLC", "PPLA", "PPLA2", "PPLA3"):
                    continue
                admin = GEONAMES_ADMIN.get("ZA." + parts[10])
                if not admin:
                    continue
                places.append(
                    {
                        "id": "gn-" + parts[0],
                        "name": parts[1],
                        "lat": round(float(parts[4]), 5),
                        "lon": round(float(parts[5]), 5),
                        "feature": feature,
                        "provinceId": admin,
                        "geonamesPop": pop,
                    }
                )
    places.sort(key=lambda p: -p["geonamesPop"])
    return places


def attach_metro_seats(places: list[dict], districts: list[dict]) -> None:
    by_name: dict[str, list[dict]] = {}
    for place in places:
        by_name.setdefault(place["name"].casefold(), []).append(place)
    for district in districts:
        names = METRO_SEAT_NAMES.get(district["name"])
        if not names:
            continue
        chosen = None
        for name in names:
            hits = by_name.get(name.casefold()) or []
            if hits:
                chosen = max(hits, key=lambda p: p["geonamesPop"])
                break
        if chosen is None:
            log(f"  no GeoNames seat for {district['name']}")
            continue
        chosen["districtId"] = district["id"]
        chosen["role"] = "metro-seat"
        district["seatPlaceId"] = chosen["id"]


def load_airports() -> list[dict]:
    out = []
    with open(os.path.join(RAW, "airports.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row.get("iso_country") != "ZA":
                continue
            kind = row.get("type") or ""
            if kind not in ("large_airport", "medium_airport", "small_airport"):
                continue
            try:
                lat, lon = float(row["latitude_deg"]), float(row["longitude_deg"])
            except (TypeError, ValueError):
                continue
            if not (MIN_LAT <= lat <= MAX_LAT and MIN_LON <= lon <= MAX_LON):
                continue
            out.append(
                {
                    "id": "apt-" + (row.get("ident") or row.get("id") or str(len(out))),
                    "name": row.get("name") or row.get("ident") or "Airport",
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                    "type": kind,
                    "iata": row.get("iata_code") or "",
                    "scheduled": row.get("scheduled_service") == "yes",
                }
            )
    return out


def load_plants() -> list[dict]:
    out = []
    with open(os.path.join(RAW, "gppd.csv"), newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row.get("country_long") != "South Africa" and row.get("country") not in ("ZAF", "South Africa"):
                continue
            try:
                lat, lon = float(row["latitude"]), float(row["longitude"])
                mw = float(row["capacity_mw"] or 0)
            except (TypeError, ValueError):
                continue
            out.append(
                {
                    "id": "gppd-" + (row.get("gppd_idnr") or str(len(out))),
                    "name": row.get("name") or "Power plant",
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                    "fuel": row.get("primary_fuel") or "",
                    "capacityMw": round(mw, 1),
                    "owner": row.get("owner") or "",
                }
            )
    out.sort(key=lambda p: -p["capacityMw"])
    return out


def sanity(mask: bytearray, cols: int, elev: bytearray, districts: list[dict]) -> None:
    def at(lat: float, lon: float) -> tuple[int, int]:
        r = int((MAX_LAT - lat) / STEP)
        c = int((lon - MIN_LON) / STEP)
        r = max(0, min(cols and (len(mask) // cols) - 1, r))
        c = max(0, min(cols - 1, c))
        i = r * cols + c
        elev_m = struct.unpack_from("<h", elev, i * 2)[0]
        return mask[i], elev_m

    land = sum(1 for v in mask if 0 < v < 100)
    foreign = sum(1 for v in mask if v >= 100)
    log(f"mask land cells {land:,}  foreign cells {foreign:,}")
    if not (800_000 <= land <= 1_600_000):
        raise SystemExit(f"land-cell count {land} is outside the expected band for a 0.01° grid")
    jhb_m, jhb_e = at(-26.2041, 28.0473)
    sea_m, sea_e = at(-34.2, 18.2)
    maseru_m, _maseru_e = at(-29.31, 27.48)
    log(f"Johannesburg mask={jhb_m} elev={jhb_e}m   deep water mask={sea_m} elev={sea_e}m   Maseru mask={maseru_m}")
    if jhb_m == 0 or jhb_e < 1000:
        raise SystemExit("Johannesburg did not land on the Highveld — elevation or mask is wrong")
    if sea_m != 0:
        raise SystemExit("a point in the South Atlantic was classified as land")
    if maseru_m < 100:
        raise SystemExit("Maseru was not marked as a neighbouring country")
    metro_names = {d["name"] for d in districts if d.get("metro")}
    missing = [name for name in METRO_POP_2022 if name not in metro_names]
    if missing:
        raise SystemExit(f"metro districts missing from boundaries: {missing}")


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(RAW, exist_ok=True)
    # P0441.2 and the census table each round to the nearest unit, so the
    # published national total can disagree with the sum of provinces by 1.
    if abs(sum(GDP_MILLION_2023.values()) - GDP_TOTAL_MILLION_2023) > 1:
        raise SystemExit("provincial GDP does not sum to the national total in P0441.2")
    if abs(sum(POP_2022.values()) - POP_NATIONAL_2022) > 1:
        raise SystemExit(f"provincial population sums to {sum(POP_2022.values())}, expected {POP_NATIONAL_2022}")

    log("loading boundaries")
    country = load_geojson(os.path.join(RAW, "zaf0.geojson"))["features"][0]
    provinces_gj = load_geojson(os.path.join(RAW, "zaf1.geojson"))["features"]
    districts_gj = load_geojson(os.path.join(RAW, "zaf2.geojson"))["features"]
    lesotho = load_geojson(os.path.join(RAW, "lso.geojson"))["features"][0]
    eswatini = load_geojson(os.path.join(RAW, "swz.geojson"))["features"][0]

    provinces = []
    province_rings: dict[str, list] = {}
    for feat in provinces_gj:
        props = feat["properties"]
        iso = props["shapeISO"]
        source_name = props["shapeName"]
        industry, share = INDUSTRY_2023[iso]
        provinces.append(
            {
                "id": iso,
                "name": NAME_FIX.get(source_name, source_name),
                "sourceName": source_name,
                "population": POP_2022[iso],
                "populationYear": 2022,
                "gdpZarMillion": GDP_MILLION_2023[iso],
                "gdpYear": 2023,
                "largestIndustry": industry,
                "largestIndustrySharePct": share,
                "rings": simplify_outers(feat["geometry"], 0.02),
            }
        )
        province_rings[iso] = rings_of(feat["geometry"])

    districts = []
    for index, feat in enumerate(districts_gj):
        name = feat["properties"]["shapeName"]
        rings = rings_of(feat["geometry"])
        # Centroid of the outer ring's bbox is enough to pick a province.
        outer = rings[0]
        clon = sum(p[0] for p in outer) / len(outer)
        clat = sum(p[1] for p in outer) / len(outer)
        province_id = None
        for iso, prings in province_rings.items():
            if point_in_rings(clon, clat, prings):
                province_id = iso
                break
        if province_id is None:
            # Coastal centroids can fall just outside a simplified province ring.
            best, best_d = None, 1e9
            for iso, prings in province_rings.items():
                # coarse: distance to any vertex of the first ring
                for ring in prings[:1]:
                    for pt in ring[::8]:
                        d = (pt[0] - clon) ** 2 + (pt[1] - clat) ** 2
                        if d < best_d:
                            best, best_d = iso, d
            province_id = best
        row = {
            "id": f"d{index:02d}",
            "name": name,
            "provinceId": province_id,
            "metro": name in METRO_POP_2022,
            "rings": simplify_outers(feat["geometry"], 0.035),
        }
        if name in METRO_POP_2022:
            row["population"] = METRO_POP_2022[name]
            row["populationYear"] = 2022
        districts.append(row)
        feat["_rings"] = rings
        feat["_id"] = row["id"]

    cols = int(round((MAX_LON - MIN_LON) / STEP))
    rows = int(round((MAX_LAT - MIN_LAT) / STEP))
    log(f"grid {cols}×{rows} at {STEP}°")
    mask = bytearray(cols * rows)

    log("rasterising country")
    country_rings = rings_of(country["geometry"])
    scanline_fill(mask, cols, rows, country_rings, 255, None)

    log("rasterising districts")
    district_index = {d["id"]: i + 1 for i, d in enumerate(districts)}
    for feat, district in zip(districts_gj, districts):
        scanline_fill(mask, cols, rows, feat["_rings"], district_index[district["id"]], {255, district_index[district["id"]]})

    # Cells the country ring covered but no district claimed: paint the province code at 60+.
    province_index = {p["id"]: 60 + i for i, p in enumerate(provinces)}
    unassigned = sum(1 for v in mask if v == 255)
    if unassigned:
        log(f"  {unassigned:,} country cells missed by districts; filling from provinces")
        for feat, province in zip(provinces_gj, provinces):
            scanline_fill(
                mask,
                cols,
                rows,
                rings_of(feat["geometry"]),
                province_index[province["id"]],
                {255},
            )

    neighbours = [
        {"id": "LSO", "name": "Lesotho", "iso": "LSO", "rings": simplify_outers(lesotho["geometry"], 0.02), "_geom": lesotho["geometry"]},
        {"id": "SWZ", "name": "Eswatini", "iso": "SWZ", "rings": simplify_outers(eswatini["geometry"], 0.02), "_geom": eswatini["geometry"]},
    ]
    log("stamping Lesotho and Eswatini")
    for i, neighbour in enumerate(neighbours):
        scanline_fill(mask, cols, rows, rings_of(neighbour["_geom"]), 100 + i, None)

    log("sampling elevation")
    tiles = download_elevation_tiles()
    elev = bytearray(cols * rows * 2)
    # Only sample cells we might draw: land, foreign, and a 3-cell ocean skirt.
    want = bytearray(mask)
    for r in range(rows):
        for c in range(cols):
            if mask[r * cols + c] == 0:
                continue
            for rr in range(max(0, r - 3), min(rows, r + 4)):
                base = rr * cols
                for cc in range(max(0, c - 3), min(cols, c + 4)):
                    want[base + cc] = 1 if want[base + cc] == 0 else want[base + cc]
    sampled = 0
    for r in range(rows):
        lat = MAX_LAT - (r + 0.5) * STEP
        row_off = r * cols
        for c in range(cols):
            if want[row_off + c] == 0:
                continue
            lon = MIN_LON + (c + 0.5) * STEP
            value = sample_elevation(tiles, lon, lat)
            struct.pack_into("<h", elev, (row_off + c) * 2, max(-500, min(9000, value)))
            sampled += 1
        if r % 200 == 0:
            log(f"  elevation row {r}/{rows}")
    log(f"sampled {sampled:,} elevation cells")

    sanity(mask, cols, elev, districts)

    log("points")
    places = load_places()
    attach_metro_seats(places, districts)
    for place in places:
        if place.get("role"):
            continue
        if place["feature"] == "PPLC":
            place["role"] = "capital"
        elif place["feature"] == "PPLA":
            place["role"] = "provincial-capital"
        elif place["geonamesPop"] >= 15_000 or place["feature"] in ("PPLA2", "PPLA3"):
            place["role"] = "town"
        else:
            place["role"] = "place"
    airports = load_airports()
    plants = load_plants()
    overpass = classify_overpass(fetch_overpass())
    climate = fetch_climate()

    for neighbour in neighbours:
        neighbour.pop("_geom", None)

    sources = [
        {
            "id": "geoboundaries",
            "title": "geoBoundaries ADM0/ADM1/ADM2, South Africa, plus Lesotho and Eswatini ADM0",
            "publisher": "geoBoundaries / OCHA ROSEA, Municipal Demarcation Board",
            "url": "https://www.geoboundaries.org/api/current/gbOpen/ZAF/ADM0/",
            "licence": "CC BY 3.0 IGO",
            "note": "Simplified geometries. geoBoundaries spells Northern Cape as 'Nothern Cape'; the display name is corrected, sourceName keeps the original.",
        },
        {
            "id": "terrarium",
            "title": "Terrarium elevation tiles, zoom 7",
            "publisher": "Mapzen / AWS elevation-tiles-prod (SRTM and other sources composited)",
            "url": "https://registry.opendata.aws/terrain-tiles/",
            "licence": "Tile set is a composite; SRTM is public domain (NASA). See the AWS registry entry.",
            "note": f"Sampled onto a {STEP}° grid (~1.1 km). Ocean cells outside a 3-cell skirt are stored as 0 and were not sampled.",
        },
        {
            "id": "geonames",
            "title": "GeoNames ZA dump, populated places",
            "publisher": "GeoNames",
            "url": "https://download.geonames.org/export/dump/ZA.zip",
            "licence": "CC BY 4.0",
            "note": "Coordinates and feature codes are used as locations. geonamesPop is the GeoNames figure and is often not a Census 2022 count — Johannesburg's GeoNames population is larger than the census metro. Banners for the eight metros use the census figure instead.",
        },
        {
            "id": "census-2022",
            "title": "Census 2022 population, provinces and metropolitan municipalities",
            "publisher": "Statistics South Africa",
            "url": "https://www.statssa.gov.za/?p=16716",
            "licence": "Stats SA copyright; attribution required",
            "note": "Provincial totals from the census table (national 62,027,503). Metro totals read from the census dissemination table compiled at https://en.wikipedia.org/wiki/Metropolitan_municipality_(South_Africa). The 10 Oct 2023 media release confirms the national total and the Gauteng / Northern Cape magnitudes.",
        },
        {
            "id": "p0441-2",
            "title": "Provincial gross domestic product, 2023 (P0441.2 Table 1 and Figure 2)",
            "publisher": "Statistics South Africa",
            "url": "https://www.statssa.gov.za/publications/P04412/P044122023.pdf",
            "licence": "Stats SA copyright; attribution required",
            "note": "GDP at current prices, Rand million, 2023. Largest-industry shares are the 2023 contribution of that industry inside the province, not a national share.",
        },
        {
            "id": "ourairports",
            "title": "OurAirports world airport database, filtered to ZA",
            "publisher": "OurAirports / David Megginson",
            "url": "https://ourairports.com/data/",
            "licence": "Public domain (CC0)",
        },
        {
            "id": "gppd",
            "title": "Global Power Plant Database v1.3, South Africa rows",
            "publisher": "World Resources Institute",
            "url": "https://github.com/wri/global-power-plant-database",
            "licence": "CC BY 4.0",
            "note": "Capacity and fuel are as published. The database's last update is 2021; newer plants are missing.",
        },
        {
            "id": "open-meteo-rain",
            "title": "Open-Meteo archive precipitation, 2018–2020 mean",
            "publisher": "Open-Meteo (ERA5)",
            "url": "https://open-meteo.com/",
            "licence": "CC BY 4.0",
            "note": "0.5° annual precipitation. Coarser than the elevation grid. Missing samples are -1.",
        },
        {
            "id": "osm",
            "title": "OpenStreetMap via Overpass: national parks, universities, ports, named mines",
            "publisher": "OpenStreetMap contributors",
            "url": "https://www.openstreetmap.org/copyright",
            "licence": "ODbL 1.0",
            "note": "Point is the element centroid. Coverage of mines and small ports is incomplete. Resource tags are copied, not inferred, except an empty string when OSM had no resource tag.",
        },
    ]

    facts = {
        "schema": "sa-civ-facts/1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "grid": {
            "stepDeg": STEP,
            "originLon": MIN_LON,
            "originLat": MAX_LAT,
            "cols": cols,
            "rows": rows,
            "elevUnit": "m",
            "nodata": 0,
            "maskLegend": {
                "0": "ocean",
                "1-52": "district index + 1, see districts[]",
                "60-68": "province-only land (60 + province index) where a district ring missed",
                "100-101": "neighbour index + 100 (Lesotho, Eswatini)",
            },
        },
        "anchor": {"lat": (MIN_LAT + MAX_LAT) / 2, "lon": (MIN_LON + MAX_LON) / 2},
        "country": {
            "name": "South Africa",
            "iso": "ZAF",
            "rings": simplify_outers(country["geometry"], 0.015),
        },
        "provinces": provinces,
        "districts": districts,
        "neighbours": neighbours,
        "places": places,
        "airports": airports,
        "plants": plants,
        "parks": overpass["parks"],
        "mines": overpass["mines"],
        "ports": overpass["ports"],
        "universities": overpass["universities"],
        "climate": {k: v for k, v in climate.items() if k != "filled"},
        "sources": sources,
        "notes": [
            "This file is a fact store. It has no terrain classes, yields, districts or wonders.",
            "Hex size is chosen later, by the translation step, and can change without re-ingesting.",
            f"Elevation grain is {STEP}° (~1.1 km). Rainfall grain is 0.5°.",
            "GeoNames populations are not census counts. Census figures are the population and populationYear fields on provinces and metros.",
        ],
    }

    json_path = os.path.join(OUT_DIR, "facts.json")
    with open(json_path, "w", encoding="utf-8") as fh:
        json.dump(facts, fh, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "elev.bin"), "wb") as fh:
        fh.write(elev)
    with open(os.path.join(OUT_DIR, "mask.bin"), "wb") as fh:
        fh.write(mask)
    from pack_grids import pack_all

    pack_all(OUT_DIR)
    log(
        "wrote "
        + json_path
        + f" ({os.path.getsize(json_path)/1e6:.1f} MB) elev {len(elev)/1e6:.1f} MB"
    )
    log(
        f"places {len(places)} airports {len(airports)} plants {len(plants)} "
        f"parks {len(overpass['parks'])} mines {len(overpass['mines'])} "
        f"ports {len(overpass['ports'])} universities {len(overpass['universities'])}"
    )


if __name__ == "__main__":
    main()
