#!/usr/bin/env python3
"""Collect what ``scripts/instrument_check.py`` works on, into ``data/instruments.npz``.

- Forecasts as they stood on each of 30 days, and the weather that followed: ECMWF's 9 km model from
  Open-Meteo's open data (CC BY 4.0). Past forecasts are deleted after about three months. That is
  why the result is kept in the repo, and why a new run needs a recent ``FIRST_FORECAST``.
- Hourly air readings from weather stations in the Gulf: NOAA GHCNh (public domain).
- Heat-stress meters in Singapore: National Environment Agency (Singapore Open Data Licence).

Downloads about 100 MB and takes about ten minutes, mostly waiting for the meters' service. Pages it
already has are reused, so a stopped run can carry on.

    uv run --extra api --extra ml python scripts/fetch_instruments.py
"""
from __future__ import annotations

import csv
import json
import math
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections.abc import Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

from station_check import ARCHIVE, STATIONS, read_reports  # noqa: E402

from heatguard.sites import get_site  # noqa: E402
from heatguard.weather.opendata import (  # noqa: E402
    VARIABLES,
    as_the_service_gives_it,
    nearest_land,
    read,
    series,
)

OUT = ROOT / "data" / "instruments.npz"
FIRST_FORECAST, FORECASTS, DAYS_AHEAD = date(2026, 9, 20), 30, 3
SAMPLE = [date(2026, month, 1) for month in range(1, 13)]  # for the meters: five days from each
SAMPLE_DAYS = 5

COLUMNS = ("tdb_c", "rh_pct", "wind_ms", "shortwave_wm2", "direct_wm2", "pressure_hpa")

METERS = "https://api-open.data.gov.sg/v2/real-time/api/weather"
PAGES = Path(tempfile.gettempdir()) / "heatguard-meter-pages"
QUARTERS = 96

# --- forecasts -------------------------------------------------------------------------------------


def forecasts(squares: Sequence[int], days: Sequence[date], pool: ThreadPoolExecutor) -> np.ndarray:
    """The forecasts issued at 00:00 UTC on ``days``, by day, variable, square and hour.

    Hours that a run doesn't cover stay blank.
    """
    names = [f"data_run/ecmwf_ifs/{d:%Y/%m/%d}/0000Z/{v}" for d in days for v in VARIABLES]
    steps = 24 * (DAYS_AHEAD + 1)
    out = np.full((len(days), len(VARIABLES), len(squares), steps), np.nan)
    for i, values in enumerate(pool.map(lambda n: read(n, squares), names)):
        day, variable = divmod(i, len(VARIABLES))
        # Sunlight is a mean over the hour before, so it has no value for the starting moment.
        lead = 1 if "radiation" in VARIABLES[variable] else 0
        end = min(steps, lead + values.shape[1])
        out[day, variable, :, lead:end] = values[:, : end - lead]
    return out


# --- instruments -----------------------------------------------------------------------------------


def meter_pages(day: date) -> Iterator[dict]:
    """One day of readings. The service refuses Python's own client, so this uses curl."""
    token = ""
    for number in range(1, 9):
        page = PAGES / f"{day}_{number}.json"
        if not page.exists():
            fields = [f"date={day}", *([f"paginationToken={token}"] if token else [])]
            command = ["curl", "-sSf", "-m", "60", "--retry", "3", "-G", f"{METERS}?api=wbgt"]
            for field in fields:
                command += ["--data-urlencode", field]
            body = subprocess.run(command, check=True, capture_output=True).stdout
            json.loads(body)
            page.write_bytes(body)
            time.sleep(0.4)
        data = json.loads(page.read_text(encoding="utf-8"))["data"]
        yield data
        token = data.get("paginationToken") or ""
        if not token:
            return


def meters(days: Sequence[date]) -> tuple[list[dict], np.ndarray]:
    """Every meter, and its reading each quarter of an hour by day (local time)."""
    PAGES.mkdir(exist_ok=True)
    found: dict[str, dict] = {}
    readings: dict[tuple[str, int, int], float] = {}
    with ThreadPoolExecutor(2) as pool:
        by_day = list(pool.map(lambda d: list(meter_pages(d)), days))
    for i, pages in enumerate(by_day):
        for record in (r for page in pages for r in page["records"]):
            at = datetime.fromisoformat(record["datetime"])
            for one in record["item"]["readings"]:
                station, place = one["station"], one["location"]
                found.setdefault(station["id"], {
                    "id": station["id"], "name": station["name"],
                    "lat": float(place["latitude"]), "lon": float(place["longitude"]),
                })
                try:
                    value = float(one["wbgt"])
                except (TypeError, ValueError):
                    continue
                if 10 < value < 45 and at.date() == days[i]:
                    readings[station["id"], i, at.hour * 4 + at.minute // 15] = value
    order = sorted(found)
    out = np.full((len(order), len(days), QUARTERS), np.nan)
    for (station, i, quarter), value in readings.items():
        out[order.index(station), i, quarter] = value
    return [found[s] for s in order], out


def station(city: str, sid: str, name: str, hours: np.ndarray) -> tuple[dict, np.ndarray]:
    """A weather station, and its air temperature, dew point and wind for ``hours``."""
    url = ARCHIVE.format(id=sid, year=FIRST_FORECAST.year)
    with urllib.request.urlopen(url, timeout=120) as reply:
        lines = [line.decode() for line in reply]
    row = next(csv.DictReader(lines, delimiter="|"))
    place = {"id": sid, "name": name, "city": city, "lat": float(row["LATITUDE"]),
             "lon": float(row["LONGITUDE"]), "elevation_m": float(row["ELEVATION"])}
    reports, blank = read_reports(lines), (math.nan,) * 3
    at = (datetime.fromtimestamp(int(h) * 3600, timezone.utc) for h in hours)
    return place, np.array([reports.get(t, blank) for t in at], float).T


def _hours(day: date, days: int) -> np.ndarray:
    start = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp()) // 3600
    return np.arange(start, start + 24 * days)


def main() -> None:
    window = [FIRST_FORECAST + timedelta(days=i) for i in range(FORECASTS + DAYS_AHEAD + 1)]
    sample = [first + timedelta(days=i) for first in SAMPLE for i in range(SAMPLE_DAYS)]
    meter_days = sorted({*window, *sample})
    # A day in Singapore starts at 16:00 UTC the day before.
    hours = np.unique(np.concatenate([
        _hours(FIRST_FORECAST, len(window)),
        *(_hours(first - timedelta(days=1), SAMPLE_DAYS + 1) for first in SAMPLE),
    ]))
    found, readings = meters(meter_days)
    meters_at = [{**m, "elevation_m": 10} for m in found]  # close enough: they are all near sea level
    wanted = [(city, sid, name) for city, of in STATIONS.items() for sid, name in of.items()]
    with ThreadPoolExecutor(5) as pool:
        stations_at, air = zip(*pool.map(lambda w: station(*w, hours), wanted))

    # Every instrument is compared with the weather for its own place, as a site would ask for it.
    places = [*stations_at, *meters_at]
    points = [nearest_land(p["lat"], p["lon"]) for p in places]
    squares = sorted({p.index for p in points})
    for place, at in zip(places, points):
        place["square"], place["square_at"] = squares.index(at.index), [round(x, 6) for x in at[1:3]]
    elevation = [next(p["elevation_m"] for p in places if p["square"] == s) for s in range(len(squares))]
    cities = [
        {"id": key, "square_at": [round(x, 6) for x in nearest_land(site.lat, site.lon)[1:3]]}
        for key, site in ((key, get_site(key)) for key in STATIONS)
    ]

    def columns(raw: np.ndarray) -> np.ndarray:
        by_square = [as_the_service_gives_it(raw[:, s], elevation[s]) for s in range(len(squares))]
        return np.array(by_square, np.float32)

    with ThreadPoolExecutor(16) as pool:
        actual = columns(series(squares, hours, pool))
        runs = np.array([columns(raw) for raw in forecasts(squares, window[:FORECASTS], pool)])

    np.savez_compressed(
        OUT,
        about=json.dumps({
            "columns": COLUMNS, "first_forecast": str(FIRST_FORECAST), "days_ahead": DAYS_AHEAD,
            "cities": cities, "stations": stations_at, "meters": meters_at,
            "meter_days": [str(d) for d in meter_days], "sample_days": [str(d) for d in sample],
        }, ensure_ascii=False),
        hours=hours, actual=actual, forecasts=runs.astype(np.float32),
        meter_c=readings.astype(np.float32), station_air=np.array(air, np.float32),
    )
    print(f"{OUT.relative_to(ROOT)}: {OUT.stat().st_size / 1e6:.1f} MB, {len(squares)} squares, "
          f"{len(meters_at)} meters, {len(stations_at)} stations, {len(runs)} forecasts")


if __name__ == "__main__":
    main()
