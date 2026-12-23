#!/usr/bin/env python3
"""Collect what ``scripts/instrument_check.py`` works on, into ``data/instruments.npz``.

- Forecasts as they stood on each of 30 days, and the weather that followed: ECMWF's 9 km model from
  Open-Meteo's open data (CC BY 4.0). Past forecasts are deleted after about three months. That is
  why the result is kept in the repo, and why a new run needs a recent ``FIRST_FORECAST``.
- Hourly air readings from weather stations in the Gulf: NOAA GHCNh (public domain).
- Heat-stress meters in Singapore: National Environment Agency (Singapore Open Data Licence).

Downloads about 100 MB and takes about ten minutes, mostly waiting for the meters' service. Pages it
already has are reused, so a stopped run can carry on.

    uv run --extra api --extra ml --with omfiles python scripts/fetch_instruments.py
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

import httpx
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

from station_check import ARCHIVE, STATIONS, read_reports  # noqa: E402

from heatguard.sites import get_site  # noqa: E402

OUT = ROOT / "data" / "instruments.npz"
FIRST_FORECAST, FORECASTS, DAYS_AHEAD = date(2026, 9, 20), 30, 3
SAMPLE = [date(2026, month, 1) for month in range(1, 13)]  # for the meters: five days from each
SAMPLE_DAYS = 5

VARIABLES = (
    "temperature_2m", "dew_point_2m", "wind_u_component_10m", "wind_v_component_10m",
    "shortwave_radiation", "direct_radiation", "pressure_msl",
)
COLUMNS = ("tdb_c", "rh_pct", "wind_ms", "shortwave_wm2", "direct_wm2", "pressure_hpa")
ARCHIVE_FILE_H = 504
SEA = -999.0

METERS = "https://api-open.data.gov.sg/v2/real-time/api/weather"
PAGES = Path(tempfile.gettempdir()) / "heatguard-meter-pages"
QUARTERS = 96

# --- the forecast model's grid -----------------------------------------------------------------
# 2,560 rings of latitude. The ring next to each pole has 20 points, and each ring towards the
# equator has four more.

HALF = 1280
RING_DEG = 180 / (2 * HALF + 0.5)
POINTS = 4 * HALF * (HALF + 9)


def ring(y: int) -> tuple[float, int, int]:
    """Latitude of ring ``y`` counted from the north, its number of points, and its first index."""
    below = 2 * HALF - y
    count = 20 + 4 * min(y, below - 1)
    first = 2 * y * (y + 9) if y < HALF else POINTS - 2 * below * (below + 9)
    return (HALF - y - 0.5) * RING_DEG, count, first


def squares_near(lat: float, lon: float) -> list[tuple[int, float, float]]:
    """Index, latitude and longitude of the grid points around a place, nearest first."""
    middle, found = round(HALF - 0.5 - lat / RING_DEG), []
    for y in range(middle - 2, middle + 3):
        ring_lat, count, first = ring(y)
        nearest = round(lon / 360 * count)
        for x in range(nearest - 2, nearest + 3):
            ring_lon = x * 360 / count
            away = math.hypot(ring_lat - lat, (ring_lon - lon) * math.cos(math.radians(lat)))
            found.append((away, first + x % count, ring_lat, ring_lon))
    return [point for _, *point in sorted(found)]


# --- Open-Meteo's files --------------------------------------------------------------------------


class Remote:
    """The two calls OmFileReader needs to read a few kilobytes out of a very large file."""

    client = httpx.Client(base_url="https://openmeteo.s3.amazonaws.com", timeout=60)

    def size(self, path: str) -> int:
        reply = self.client.head(path).raise_for_status()
        return int(reply.headers["Content-Length"])

    def cat_file(self, path: str, start: int, end: int) -> bytes:
        reply = self.client.get(path, headers={"Range": f"bytes={start}-{end - 1}"})
        return reply.raise_for_status().content


def read(path: str, squares: Sequence[int], tries: int = 4) -> np.ndarray:
    """Every time step of one variable, a row per square."""
    from omfiles import OmFileReader

    try:
        file = OmFileReader.from_fsspec(Remote(), f"/{path}.om")
        try:
            return np.array([np.asarray(file[0, s, :], float) for s in squares])
        finally:
            file.close()
    except (httpx.TransportError, RuntimeError):  # a dropped connection, sometimes in the reader's words
        if tries == 1:
            raise
        time.sleep(2)
        return read(path, squares, tries - 1)


def nearest_land(lat: float, lon: float) -> tuple[int, float, float]:
    """The nearest square on land. It is the one Open-Meteo's own service uses for all seven cities."""
    from omfiles import OmFileReader

    heights = OmFileReader.from_fsspec(Remote(), "/data/ecmwf_ifs/static/HSURF.om")
    try:
        return next(p for p in squares_near(lat, lon) if float(heights[0, p[0]:p[0] + 1][0]) > SEA)
    finally:
        heights.close()


def as_the_planner_gets_it(raw: np.ndarray, elevation_m: float) -> np.ndarray:
    """``COLUMNS`` from the model's own ``VARIABLES``, worked out and rounded as the service does."""
    air, dew, u, v, sun, beam, sea_level_pa = raw
    share = np.exp(17.625 * dew / (dew + 243.04) - 17.625 * air / (air + 243.04))
    drop = 0.0065 * elevation_m
    pressure = sea_level_pa / 100 * (1 - drop / (air + drop + 273.15)) ** 5.257
    columns = (air, np.minimum(100 * share, 100), np.hypot(u, v), sun, beam, pressure)
    return np.array([np.round(c, d) for c, d in zip(columns, (1, 0, 2, 0, 0, 1))])


def weather(squares: Sequence[int], hours: np.ndarray, pool: ThreadPoolExecutor) -> np.ndarray:
    """What the weather did, by variable, square and hour."""
    files = sorted({int(h) // ARCHIVE_FILE_H for h in hours})
    names = [f"data/ecmwf_ifs/{v}/chunk_{f}" for v in VARIABLES for f in files]
    parts = np.array(list(pool.map(lambda n: read(n, squares), names)))
    parts = parts.reshape(len(VARIABLES), len(files), len(squares), ARCHIVE_FILE_H)
    at = [files.index(int(h) // ARCHIVE_FILE_H) for h in hours]
    return np.moveaxis(parts[:, at, :, hours % ARCHIVE_FILE_H], 0, -1)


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
    points = [tuple(nearest_land(p["lat"], p["lon"])) for p in places]
    squares = sorted({p[0] for p in points})
    for place, (square, lat, lon) in zip(places, points):
        place["square"], place["square_at"] = squares.index(square), [round(lat, 6), round(lon, 6)]
    elevation = [next(p["elevation_m"] for p in places if p["square"] == s) for s in range(len(squares))]
    cities = [
        {"id": key, "square_at": [round(x, 6) for x in nearest_land(site.lat, site.lon)[1:]]}
        for key, site in ((key, get_site(key)) for key in STATIONS)
    ]

    def columns(raw: np.ndarray) -> np.ndarray:
        by_square = [as_the_planner_gets_it(raw[:, s], elevation[s]) for s in range(len(squares))]
        return np.array(by_square, np.float32)

    with ThreadPoolExecutor(16) as pool:
        actual = columns(weather(squares, hours, pool))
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
