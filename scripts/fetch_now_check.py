#!/usr/bin/env python3
"""Collect the Gulf half of what ``scripts/now_check.py`` works on, into ``data/now_check_<summer>.npz``.

- Hourly air temperature, dew point and wind from May to September at weather stations that have an airport
  3 to 50 km away, and at those airports: NOAA GHCNh (public domain). Closer than 3 km, the two can be the same
  instrument under two names. A station with no file for a summer is left out of it.
- Our own weather for each one's place in the same hours: Open-Meteo's open data (CC BY 4.0).

Downloads about 250 MB for a summer and takes a few minutes.

    uv run --extra api --extra ml python scripts/fetch_now_check.py 2025
"""
from __future__ import annotations

import csv
import json
import math
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

from station_check import ARCHIVE, read_reports  # noqa: E402

from heatguard.weather.opendata import as_the_service_gives_it, nearest_land, series  # noqa: E402

# The code of an airport ends its id. The last two are here for their reports alone.
STATIONS = {
    "AEI0000OMAA": "Abu Dhabi Intl", "AEI0000OMAD": "Al Bateen", "AEI0000OMDB": "Dubai Intl",
    "AEI0000OMDW": "Al Maktoum Intl", "AEI0000OMSJ": "Sharjah Intl", "AEU041244-1": "Buraimi",
    "BAI0000OBBI": "Bahrain Intl", "KUI0000OKAS": "Ali Al Salem", "KUI0000OKBK": "Kuwait Intl",
    "MUM00041258": "Mina Sultan Qaboos", "MUM00041280": "Al Amerat", "MUU041257-1": "Samail",
    "QAI0000OTBD": "Doha Intl", "QAI0000OTHH": "Hamad Intl", "QAM00041161": "Al Khor",
    "QAM00041168": "Doha Port", "QAM00041171": "Qatar University", "QAM00041173": "Al Wakrah",
    "QAM00041176": "Umm Said", "SAI0000OEDF": "King Fahd Intl", "SAI0000OEDR": "Dhahran (King Abdulaziz)",
    "AEI0000OMAL": "Al Ain Intl", "MUI0000OOMS": "Muscat Intl",
}
# Kept as whole numbers, which takes a quarter of the room: tenths of a degree and of a metre per second
# for the stations, and for our weather air, humidity, wind, sunlight, direct sunlight and pressure.
AIR_SCALE, OURS_SCALE = (10, 10, 10), (10, 1, 100, 1, 1, 10)
BLANK = -32768


def packed(values: np.ndarray, scale: tuple[int, ...]) -> np.ndarray:
    whole = np.round(values * np.array(scale)[None, :, None])
    return np.where(np.isfinite(whole), whole, BLANK).astype(np.int16)


def unpacked(whole: np.ndarray, scale: tuple[int, ...]) -> np.ndarray:
    return np.where(whole == BLANK, np.nan, whole / np.array(scale)[None, :, None])


def station(job: tuple[str, str, np.ndarray]) -> tuple[dict, np.ndarray] | None:
    """A station, and its air temperature, dew point and wind for ``hours``. None if that year has no file."""
    sid, name, hours = job
    year = datetime.fromtimestamp(int(hours[0]) * 3600, timezone.utc).year
    try:
        with urllib.request.urlopen(ARCHIVE.format(id=sid, year=year), timeout=300) as reply:
            lines = [line.decode() for line in reply]
    except urllib.error.HTTPError as missing:
        if missing.code in (403, 404):
            return None
        raise
    row = next(csv.DictReader(lines, delimiter="|"))
    place = {
        "id": sid, "name": name, "lat": float(row["LATITUDE"]), "lon": float(row["LONGITUDE"]),
        "elevation_m": float(row["ELEVATION"]),
    }
    reports, blank = read_reports(lines), (math.nan,) * 3
    at = (datetime.fromtimestamp(int(h) * 3600, timezone.utc) for h in hours)
    return place, np.array([reports.get(t, blank) for t in at], float).T


def main(summer: int) -> None:
    first, last = (int(datetime(summer, month, 1, tzinfo=timezone.utc).timestamp()) // 3600 for month in (5, 10))
    hours, out = np.arange(first, last), ROOT / "data" / f"now_check_{summer}.npz"
    with ThreadPoolExecutor(6) as pool:
        found = pool.map(station, [(sid, name, hours) for sid, name in STATIONS.items()])
        places, air = zip(*filter(None, found))
    points = [nearest_land(p["lat"], p["lon"]) for p in places]
    squares = sorted({p.index for p in points})
    with ThreadPoolExecutor(16) as pool:
        raw = series(squares, hours, pool)
    ours = np.array([
        as_the_service_gives_it(raw[:, squares.index(at.index)], place["elevation_m"])
        for place, at in zip(places, points)
    ])
    np.savez_compressed(
        out, about=json.dumps({"places": places}, ensure_ascii=False), hours=hours,
        air=packed(np.array(air), AIR_SCALE), ours=packed(ours, OURS_SCALE),
    )
    print(f"{out.relative_to(ROOT)}: {out.stat().st_size / 1e6:.1f} MB, {len(places)} stations")


if __name__ == "__main__":
    for year in sys.argv[1:] or ["2025"]:
        main(int(year))
