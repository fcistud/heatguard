#!/usr/bin/env python3
"""Our weather against what weather stations measured, over the same summers.

For each city, takes hourly temperature, humidity and wind from NOAA stations nearby, works out the
heat and the published hours from them, and compares both with our own weather on the same days.
Sunlight still comes from our weather, because these stations don't report it.

Needs the network: it downloads about 120 MB from NOAA's public archive and takes about a minute.
Writes ``data/station_check.json``. Run ``scripts/public_numbers.py`` after it to update the pages.

    uv run --extra api --extra ml python scripts/station_check.py
"""
from __future__ import annotations

import csv
import json
import logging
import math
import sys
import urllib.request
from collections.abc import Iterable, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

from public_numbers import USUAL, measure, question  # noqa: E402

from heatguard import planner, season_check  # noqa: E402
from heatguard.sites import get_site  # noqa: E402
from heatguard.slots import build_slots  # noqa: E402
from heatguard.types import Exposure, Weather  # noqa: E402
from heatguard.weather.live import LiveWeather  # noqa: E402

OUT = ROOT / "data" / "station_check.json"
ARCHIVE = "https://noaa-ghcnh-pds.s3.amazonaws.com/hourly/access/by-year/{year}/psv/GHCNh_{id}_{year}.psv"
# Every station within 45 km of a city that reported hourly all summer.
STATIONS = {
    "dubai": {"AEI0000OMDB": "Dubai Intl", "AEI0000OMSJ": "Sharjah Intl", "AEI0000OMDW": "Al Maktoum Intl"},
    "abu_dhabi": {"AEI0000OMAD": "Al Bateen", "AEI0000OMAA": "Abu Dhabi Intl"},
    "riyadh": {"SAI0000OERK": "King Khalid Intl"},
    "doha": {"QAI0000OTBD": "Doha Intl", "QAI0000OTHH": "Hamad Intl", "QAM00041176": "Umm Said"},
    "kuwait_city": {"KUI0000OKBK": "Kuwait Intl", "KUI0000OKAS": "Ali Al Salem"},
    "muscat": {"MUI0000OOMS": "Muscat Intl"},
    "manama": {"BAI0000OBBI": "Bahrain Intl", "SAI0000OEDR": "Dhahran (King Abdulaziz)"},
}
REFUSED = {"2", "3", "6", "7"}  # NOAA's codes for suspect and erroneous readings
NEAR_THE_HOUR = timedelta(minutes=15)
LONGEST_GAP_H = 2

Reading = tuple[float, float, float]  # air temperature, dew point, wind speed


def read_reports(lines: Iterable[str]) -> dict[datetime, Reading]:
    """The report closest to each hour (UTC), if there is a good one within 15 minutes."""
    best: dict[datetime, tuple[timedelta, Reading]] = {}
    for row in csv.DictReader(lines, delimiter="|"):
        if {row["temperature_Quality_Code"], row["dew_point_temperature_Quality_Code"]} & REFUSED:
            continue
        try:
            air, dew = float(row["temperature"]), float(row["dew_point_temperature"])
        except ValueError:
            continue
        wind = float(row["wind_speed"] or "nan")
        at = datetime.fromisoformat(row["DATE"]).replace(tzinfo=timezone.utc)
        hour = (at + timedelta(minutes=30)).replace(minute=0)
        off = abs(at - hour)
        if off <= NEAR_THE_HOUR and (hour not in best or off < best[hour][0]):
            best[hour] = off, (air, dew, wind)
    return {hour: reading for hour, (_, reading) in best.items()}


def bridge(values: np.ndarray) -> np.ndarray:
    """Join gaps of an hour or two with a straight line and leave longer ones blank."""
    blank = np.isnan(values)
    if not blank.any() or blank.all():
        return values
    at = np.arange(len(values))
    out = np.interp(at, at[~blank], values[~blank], left=np.nan, right=np.nan)
    edges = np.flatnonzero(np.diff(np.r_[0, blank, 0]))
    for start, end in zip(edges[::2], edges[1::2]):
        if end - start > LONGEST_GAP_H:
            out[start:end] = np.nan
    return out


def humidity(air_c: float, dew_c: float) -> float:
    """Relative humidity from the dew point (Magnus formula)."""
    share = math.exp(17.625 * dew_c / (dew_c + 243.04) - 17.625 * air_c / (air_c + 243.04))
    return float(np.minimum(100.0, 100.0 * share))


def on_station(samples: Sequence[Weather], reports: dict[datetime, Reading]) -> list[Weather]:
    """Our samples with the station's temperature, humidity and wind in place of ours."""
    blank = (math.nan, math.nan, math.nan)
    read = np.array([reports.get(s.timestamp.astimezone(timezone.utc), blank) for s in samples], float)
    air, dew, wind = (bridge(column) for column in read.T)
    return [
        replace(
            s, tdb_c=float(a), dew_point_c=float(d), rh_pct=humidity(a, d),
            wind_ms=float(w) if math.isfinite(w) else s.wind_ms,
        )
        for s, a, d, w in zip(samples, air, dew, wind)
    ]


def _season(samples: Sequence[Weather], city: str) -> tuple[planner.HeatGrid, dict]:
    grid = planner.HeatGrid(build_slots(samples, get_site(city)))
    c = season_check.check_season(grid, question(city).to_request())
    return grid, {
        "days": c.days,
        # At today's times, then with the shift moved.
        "h_per_day": [round(round(h) / c.days, 1) for h in (c.usual_inside_h, c.plan_inside_h)],
        "past_limits_h": round(c.over_h),
    }


def _published(city: str) -> list[float]:
    logging.disable(logging.CRITICAL)
    figures = measure(city)
    return [figures["fits_today_h_per_day"], figures["fits_moved_h_per_day"]]


def check(job: tuple[str, str, str]) -> dict:
    city, station, name = job
    logging.disable(logging.CRITICAL)
    site = get_site(city)
    ours = LiveWeather().last_summer(site).samples
    url = ARCHIVE.format(id=station, year=ours[0].timestamp.year)
    with urllib.request.urlopen(url, timeout=120) as reply:
        reports = read_reports(line.decode() for line in reply)
    theirs = on_station(ours, reports)
    # Compare like with like: drop from ours every hour the station has nothing for.
    ours = [replace(o, tdb_c=o.tdb_c if math.isfinite(t.tdb_c) else math.nan) for o, t in zip(ours, theirs)]
    our_grid, our_season = _season(ours, city)
    their_grid, their_season = _season(theirs, city)

    ours_c, theirs_c = (grid.load(Exposure.SUN).wbgt_c for grid in (our_grid, their_grid))
    hour = np.array([t.hour for t in our_grid.slots.starts])
    gap = np.where((hour >= 4) & (hour < 20), ours_c - theirs_c, np.nan)
    seen = np.isfinite(gap)
    return {
        "city": site.name, "key": city, "station": name, "id": station, "days": our_season["days"],
        "ours_h_per_day": our_season["h_per_day"], "station_h_per_day": their_season["h_per_day"],
        "our_past_limits_h": our_season["past_limits_h"],
        "station_past_limits_h": their_season["past_limits_h"],
        "wbgt_difference_c": round(float(gap[seen].mean()), 1),
        "wbgt_difference_before_9am_c": round(float(gap[seen & (hour < 9)].mean()), 1),
        "within_1c_pct": round(float((abs(gap[seen]) <= 1).mean() * 100)),
        "within_2c_pct": round(float((abs(gap[seen]) <= 2).mean() * 100)),
    }


def summary(rows: Sequence[dict]) -> dict:
    """What we quote: the spread across stations, never the best one."""
    gain = {
        who: [round(moved - usual, 1) for usual, moved in (r[f"{who}_h_per_day"] for r in rows)]
        for who in ("ours", "station")
    }
    return {
        "count": len(rows),
        "gain_low": min(gain["station"]), "gain_high": max(gain["station"]),
        "our_gain_low": min(gain["ours"]), "our_gain_high": max(gain["ours"]),
        "within_1c_pct": round(float(np.mean([r["within_1c_pct"] for r in rows]))),
        "within_2c_pct": round(float(np.mean([r["within_2c_pct"] for r in rows]))),
    }


def main() -> None:
    jobs = [(city, *station) for city in USUAL for station in STATIONS[city].items()]
    with ProcessPoolExecutor(3) as pool:
        published = pool.map(_published, USUAL)
        rows = list(pool.map(check, jobs))
    OUT.write_text(json.dumps({
        "about": "Our weather against NOAA hourly stations (GHCNh) on the same days, 04:00 to 20:00. "
                 "Hours are per person per day, at today's times and with the shift moved. Differences "
                 "are ours minus the station's. Written by scripts/station_check.py.",
        "checked_against": dict(zip(USUAL, published)),
        "summary": summary(rows),
        "stations": rows,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(summary(rows), indent=1))


if __name__ == "__main__":
    main()
