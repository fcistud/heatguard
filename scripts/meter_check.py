#!/usr/bin/env python3
"""The meter check, tried on logs that we have: 31 heat meters in Singapore and 21 weather stations in the Gulf.

Each is read once an hour on the hour, as a site would read its own meter, and compared as the page compares a
log that someone pastes. A weather station has no heat meter. Its WBGT is worked out from its air, humidity and
wind with the sunshine of our own weather model, which makes it the easier test.

Writes ``data/meter_check.json``, and the two examples on the page in ``web/src/examples/``. Nothing is fetched.
"""
from __future__ import annotations

import json
import logging
import sys
from collections.abc import Iterable, Sequence
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

REPO = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "src"), str(REPO / "scripts")]

import instrument_check as ic  # noqa: E402
import now_check as nc  # noqa: E402

from heatguard import meter_log, planning  # noqa: E402
from heatguard.slots import build_slots, heat_load  # noqa: E402
from heatguard.types import Exposure, Site  # noqa: E402
from heatguard.weather.live import WeatherFeed  # noqa: E402

OUT = REPO / "data" / "meter_check.json"
EXAMPLES = REPO / "web" / "src" / "examples"
SINGAPORE, GULF = "Asia/Singapore", nc.TZ
LINES = {"singapore": 32.0, "gulf": 32.1}  # where Singapore's rules ask for hourly rest, and where Qatar's stop work
SHIFT = range(6, 19)                       # readings on the hour; Singapore's meters are on file from 07:00
EXAMPLE = (2026, "Doha Intl", 6)           # the station in the middle of Qatar's, through June

Reading = tuple[datetime, float]


def meter(index: int) -> tuple[Site, WeatherFeed, list[Reading]]:
    """One of Singapore's heat meters, on the sample days: the quarter of an hour that ends on the hour."""
    e = ic.saved()
    here, zone = e["meters"][index], ZoneInfo(SINGAPORE)
    site = ic.in_singapore(here["lat"], here["lon"])
    readings = []
    for day in e["sample_days"]:
        quarters = e["meter_c"][index, e["meter_days"].index(day)]
        for hour in SHIFT[1:]:
            if np.isfinite(quarters[4 * hour - 1]):
                at = datetime.fromisoformat(day).replace(tzinfo=zone) + timedelta(hours=hour)
                readings.append((at, round(float(quarters[4 * hour - 1]), 1)))
    return site, _feed(ic.samples(e["actual"][here["square"]], e["hours"], SINGAPORE)), readings


def station(summer: int, index: int, tz: str = GULF) -> tuple[Site, WeatherFeed, list[Reading]]:
    """One of the Gulf's weather stations through a summer, as if its figure had been read on the hour."""
    e = nc.saved(summer)
    here = e["places"][index]
    site = Site(here["name"], here["lat"], here["lon"], here["elevation_m"], tz, "ZZ")
    ours = ic.samples(e["ours"][index], e["hours"], tz)
    measured = build_slots(nc.on_station(ours, {
        datetime.fromtimestamp(int(h) * 3600, timezone.utc): tuple(r)
        for h, r in zip(e["hours"], e["air"][index].T.tolist())
    }), site)
    return site, _feed(ours), [
        (at, round(float(c), 1))
        for at, c in zip(measured.starts, heat_load(measured, Exposure.SUN).wbgt_c)
        if at.minute == 0 and at.hour in SHIFT and np.isfinite(c)
    ]


def _feed(samples: Sequence) -> WeatherFeed:
    last = samples[-1].timestamp
    return WeatherFeed(tuple(samples), "archive", last, last)


def compare(job: tuple) -> tuple[meter_log.Replay, float]:
    logging.disable(logging.CRITICAL)
    (site, feed, readings), line = (
        (meter(*job), LINES["singapore"]) if len(job) == 1 else (station(*job), LINES["gulf"])
    )
    return meter_log.replay(build_slots(feed.samples, site), Exposure.SUN, readings), line


def summary(found: Iterable[tuple[meter_log.Replay, float]]) -> dict:
    """All the logs together, and how many of them meet our marks by themselves."""
    found = list(found)
    out: dict = {
        "logs": len(found), "line_c": found[0][1], "hours": sum(len(log.starts) for log, _ in found),
    }
    for name in ("alone", "hourly"):
        each = [_marks(log.starts, getattr(log, f"{name}_c"), log.meter_c, line) for log, line in found]
        ours, theirs = (np.concatenate([getattr(log, f"{key}_c") for log, _ in found]) for key in (name, "meter"))
        stops, missed, far = (sum(one[key] for one in each) for key in ("stops", "missed", "far"))
        fair = [one for one in each if one["near"] >= meter_log.MARKS["near_hours"]]
        out |= {"stop_hours": stops, "fair_logs": len(fair)}
        out[name] = meter_log.how_close(ours, theirs) | {
            "missed_pct": round(100 * missed / stops),
            "missed_by_1c_pct": round(100 * far / stops),
            "sooner_pct": round(100 * sum(one["sooner"] for one in each) / sum(one["hours"] for one in each)),
            "fair_logs_that_pass": sum(one["pass"] for one in fair),
        }
    return out


def _marks(starts: Sequence[datetime], figure: np.ndarray, measured: np.ndarray, line: float) -> dict:
    hours = meter_log.stops(starts, figure, measured, line, planning.EARLY_C)
    close, marks = meter_log.how_close(figure, measured), meter_log.MARKS
    stops = sum(stop for _, stop, _, _ in hours)
    gone = [k for k, stop, _, ours in hours if stop and not ours]
    return {
        "within_1c_pct": close["within_1c_pct"], "hours": len(hours), "stops": stops,
        "near": sum(near for _, _, near, _ in hours), "missed": len(gone),
        "far": sum(bool(figure[k] + planning.EARLY_C < line - 1) for k in gone),
        "sooner": sum(ours and not stop for _, stop, _, ours in hours),
        "pass": abs(close["average_c"]) <= marks["average_c"] and close["within_1c_pct"] >= marks["within_1c_pct"]
        and 100 * len(gone) <= marks["missed_pct"] * stops,
    }


def in_the_middle() -> int:
    """Of Singapore's meters with enough heat for a fair test, the middle one by how often we come within 1 C."""
    by_closeness = []
    for index in range(len(ic.saved()["meters"])):
        log, line = compare((index,))
        one = _marks(log.starts, log.hourly_c, log.meter_c, line)
        if one["near"] >= meter_log.MARKS["near_hours"] and one["stops"] >= 10:
            by_closeness.append((one["within_1c_pct"], index))
    return sorted(by_closeness)[len(by_closeness) // 2][1]


def example(log: tuple[Site, WeatherFeed, list[Reading]], name: str, country: str, line: float) -> dict:
    """What the server answers when this log is pasted."""
    found, feed, readings = log
    days: dict[str, list] = {}
    for at, wbgt_c in readings:
        days.setdefault(f"{at:%Y-%m-%d}", []).append([at.hour * 60 + at.minute, wbgt_c])
    question = planning.MeterLogQuestion.model_validate({
        "site": {"name": name, "lat": found.lat, "lon": found.lon, "country": country}, "stop_c": line,
        "days": [{"date": day, "readings": of} for day, of in days.items()],
    })
    site = planning.resolve_site(question.site)
    return planning._check_log(question, site, feed, ZoneInfo(site.tz))


def examples() -> dict[str, dict]:
    summer, name, month = EXAMPLE
    where = next(i for i, p in enumerate(nc.saved(summer)["places"]) if p["name"] == name)
    site, feed, readings = station(summer, where, "Asia/Qatar")
    return {
        "doha": example(
            (site, feed, [r for r in readings if r[0].month == month]), "Doha’s airport weather station", "QA",
            LINES["gulf"],
        ),
        "singapore": example(
            meter(middle := in_the_middle()), f"{ic.saved()['meters'][middle]['name']}, Singapore", "SG",
            LINES["singapore"],
        ),
    }


def main() -> None:
    gulf = [
        (summer, i) for summer in nc.DATA for i in range(len(nc.saved(summer)["places"])) if nc.airport_for(summer, i)
    ]
    with ProcessPoolExecutor(4) as pool:
        city = list(pool.map(compare, [(i,) for i in range(len(ic.saved()["meters"]))]))
        stations = list(pool.map(compare, gulf))
    OUT.write_text(json.dumps({
        "about": "Written by scripts/meter_check.py. One reading an hour, on the hour, from 06:00 to 18:00. alone is "
                 "our figure from the weather. hourly is the board's with the reading of an hour before, and those "
                 "of earlier days. An hour is missed when the meter was at line_c and the board, which acts half a "
                 "degree early, was not. fair_logs had at least 60 hours within a degree of line_c or above it.",
        "singapore": {"days": len(ic.saved()["sample_days"]), **summary(city)},
        "gulf": {"summers": sorted({summer for summer, _ in gulf}), **summary(stations)},
    }, indent=1, ensure_ascii=False) + "\n")
    EXAMPLES.mkdir(exist_ok=True)
    for name, answer in examples().items():
        text = json.dumps(answer, ensure_ascii=False, separators=(",", ":"))
        (EXAMPLES / f"meter-{name}.json").write_text(text + "\n")
    print(OUT.read_text())


if __name__ == "__main__":
    main()
