#!/usr/bin/env python3
"""Fill climate cells the first ingest left at -1. Does not touch the hex translation."""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request

FACTS = "public/data/sa/facts.json"
UA = "sa-civ-facts/1 (climate refill)"


def annual(lats: list[float], lons: list[float]) -> list[int]:
    qs = urllib.parse.urlencode(
        {
            "latitude": ",".join(str(v) for v in lats),
            "longitude": ",".join(str(v) for v in lons),
            "start_date": "2018-01-01",
            "end_date": "2020-12-31",
            "daily": "precipitation_sum",
        }
    )
    url = "https://archive-api.open-meteo.com/v1/archive?" + qs
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    rows = payload if isinstance(payload, list) else [payload]
    out = [-1] * len(lats)
    for i, row in enumerate(rows[: len(lats)]):
        daily = (row.get("daily") or {}).get("precipitation_sum") or []
        vals = [v for v in daily if isinstance(v, (int, float))]
        if len(vals) < 300:
            continue
        out[i] = int(round(sum(vals) / (len(vals) / 365.25)))
    return out


def main() -> None:
    facts = json.load(open(FACTS, encoding="utf-8"))
    climate = facts["climate"]
    rain = climate["rainMm"]
    missing = [i for i, v in enumerate(rain) if v < 0]
    print(f"missing {len(missing)} / {len(rain)}", flush=True)
    batch = 6
    filled = 0
    for start in range(0, len(missing), batch):
        idxs = missing[start : start + batch]
        lats, lons = [], []
        for i in idxs:
            r, c = divmod(i, climate["cols"])
            lats.append(round(climate["originLat"] - r * climate["stepDeg"], 4))
            lons.append(round(climate["originLon"] + c * climate["stepDeg"], 4))
        values = None
        for attempt in range(3):
            try:
                values = annual(lats, lons)
                break
            except Exception as exc:
                print(f"  retry {start} {exc}", flush=True)
                time.sleep(1.5 * (attempt + 1))
        if not values:
            continue
        for i, v in zip(idxs, values):
            if v >= 0:
                rain[i] = v
                filled += 1
        print(f"  {min(start + batch, len(missing))}/{len(missing)} filled {filled}", flush=True)
        time.sleep(0.35)
    still = sum(1 for v in rain if v < 0)
    print(f"done filled {filled}, still missing {still}", flush=True)
    json.dump(facts, open(FACTS, "w", encoding="utf-8"), separators=(",", ":"))


if __name__ == "__main__":
    main()
