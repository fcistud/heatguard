#!/usr/bin/env python3
"""How close is the live board's figure for right now, and what does that do to the work it gives?

The board starts from a forecast. It corrects that with the nearest airport's report, with Singapore's heat
sensors (``heatguard/weather/nearby.py``) and with the site's own meter (``heatguard/site_meter.py``). This
tries the same functions at places that have an instrument of their own, and compares the answer with that
instrument.

1. In the Gulf: weather stations with an airport 3 to 50 km away, May to September of three summers. "Measured"
   is the WBGT from a station's own air temperature, humidity and wind. The sunlight is ours, because stations
   do not report it, so a mistake of ours in sunlight does not show here.
2. In Singapore: each of the government's heat sensors, worked out from the others.

Our numbers were chosen on the Gulf's summer of 2025. 2024, 2026 and Singapore only tested them.

Works offline on ``data/now_check_<summer>.npz``, which ``scripts/fetch_now_check.py`` collected, and on
``data/instruments.npz``, in about a minute. Writes ``data/now_check.json``. Run ``scripts/public_numbers.py``
after it to update the pages.

    uv run --extra api --extra ml python scripts/now_check.py
"""
from __future__ import annotations

import json
import logging
import math
import sys
from collections.abc import Collection, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

import instrument_check as ic  # noqa: E402
from fetch_now_check import AIR_SCALE, OURS_SCALE, unpacked  # noqa: E402
from station_check import on_station  # noqa: E402

from heatguard import planner, planning, site_meter, worktables  # noqa: E402
from heatguard.slots import build_slots, heat_load  # noqa: E402
from heatguard.types import Exposure, MetabolicCategory, Site, Weather  # noqa: E402
from heatguard.weather import nearby  # noqa: E402

DATA = {summer: ROOT / "data" / f"now_check_{summer}.npz" for summer in (2024, 2025, 2026)}
OUT = ROOT / "data" / "now_check.json"
TZ = "Asia/Dubai"
WORKING = range(4, 20)              # hours of the day, as in station_check.py
SAME_INSTRUMENT_KM, FAR_KM = 3, 50  # an airport nearer than 3 km may be the same station under two names
AGES_H = 3                          # how old a report we try
# At which full hours a site reads its meter.
HABITS = {"every_hour": range(6, 19), "every_three_hours": range(6, 19, 3), "at_noon": (12,)}
MARGINS = (0.0, 0.5, 1.0)           # how early the board could act, in C
WORK = (MetabolicCategory.LIGHT, MetabolicCategory.MODERATE, MetabolicCategory.HEAVY)

# Our figure, and what the instrument read, in the same half hours. NaN where there is nothing to compare.
Compared = tuple[np.ndarray, np.ndarray]


# --- a meter at the site -------------------------------------------------------------------------------


def with_a_meter(
    board: np.ndarray, reads: np.ndarray, starts: Sequence[datetime], hours: Collection[int], *, learn: bool = True
) -> tuple[np.ndarray, np.ndarray]:
    """What the board shows where the meter is read at these full hours, and the margin it then keeps.

    ``board`` is its figure before any reading and ``reads`` what the meter reads, both by half hour. ``learn``
    adds what the readings of earlier days showed. The half hours of the readings are blank: there the board only
    repeats the meter.
    """
    taken = [
        i for i, start in enumerate(starts)
        if start.minute == 0 and start.hour in hours and np.isfinite(reads[i]) and np.isfinite(board[i])
    ]
    past = [site_meter.PastReading(starts[i], float(reads[i] - board[i])) for i in taken]
    shown = board + (site_meter.usually_above(past, starts) if learn else 0.0)
    usual, early = shown.copy(), np.full(len(starts), planning.EARLY_C)
    for i, until in zip(taken, [*taken[1:], len(starts)]):
        for s in range(i, until):
            since = starts[s] - starts[i]
            if since > site_meter.OLDEST:
                break
            shown[s] = usual[s] + (reads[i] - usual[i]) * site_meter.fade(since)
            early[s] = planning.EARLY_C * min(1.0, since / timedelta(hours=1))
    shown[taken] = np.nan
    return shown, early


# --- the Gulf ------------------------------------------------------------------------------------------


@lru_cache
def saved(summer: int) -> dict:
    with np.load(DATA[summer]) as file:
        return json.loads(str(file["about"])) | {
            "hours": file["hours"], "air": unpacked(file["air"], AIR_SCALE),
            "ours": unpacked(file["ours"], OURS_SCALE),
        }


def airport_for(summer: int, index: int) -> tuple[float, int] | None:
    """The nearest airport that isn't the place itself, with the distance in km."""
    places = saved(summer)["places"]
    here, codes = places[index], {a.code for a in nearby.airports()}
    near = sorted(
        (km, i) for i, p in enumerate(places)
        if p["id"][7:] in codes
        and SAME_INSTRUMENT_KM <= (km := nearby.km_between(here["lat"], here["lon"], p["lat"], p["lon"])) <= FAR_KM
    )
    return near[0] if near else None


def _figures(samples: Sequence[Weather], site: Site) -> tuple[list[datetime], np.ndarray]:
    slots = build_slots(samples, site)
    return list(slots.starts), heat_load(slots, Exposure.SUN).wbgt_c


def in_the_gulf(job: tuple[int, int]) -> dict[str, np.ndarray]:
    """One place through one summer, by half hour of the working day: what its instrument measured, and what the
    board shows with more and more to go by."""
    logging.disable(logging.CRITICAL)
    summer, index = job
    e, (km, port) = saved(summer), airport_for(summer, index)
    here = e["places"][index]
    site = Site(here["name"], here["lat"], here["lon"], here["elevation_m"], TZ, "ZZ")
    ours, at_airport = (ic.samples(e["ours"][i], e["hours"], TZ) for i in (index, port))
    readings = {
        datetime.fromtimestamp(int(h) * 3600, timezone.utc): tuple(r)
        for h, r in zip(e["hours"], e["air"][index].T.tolist())
    }
    starts, forecast = _figures(ours, site)
    _, measured = _figures(on_station(ours, readings), site)
    where = {start: i for i, start in enumerate(starts)}

    # Latest report first, so that build_slots sees a break between one report's hours and the next one's.
    shown, spot = [], []
    for t in reversed(range(len(ours) - AGES_H)):
        air, dew, wind = e["air"][port][:, t].tolist()
        if math.isfinite(air) and math.isfinite(dew):
            report = nearby.Report(ours[t].timestamp, air, dew, wind if math.isfinite(wind) else None)
            after = ours[t:t + AGES_H + 1]
            shown += nearby.corrected(after, report, at_airport[t:t + 2], km) or after
        # A reading at the full hour has that hour's own report to go by, and nothing of a later one's.
        [now] = on_station([ours[t]], readings)
        if math.isfinite(now.tdb_c) and math.isfinite(now.rh_pct):
            spot += [now, replace(
                ours[t + 1], tdb_c=now.tdb_c, rh_pct=now.rh_pct, dew_point_c=now.dew_point_c, wind_ms=now.wind_ms,
            )]
    begun, corrected = _figures(shown, site)
    at = np.array([where[start] for start in begun]).reshape(-1, AGES_H, 2)
    by_age = np.full((AGES_H, len(starts)), np.nan)
    for age in range(AGES_H):
        by_age[age][at[:, age]] = corrected.reshape(at.shape)[:, age]
    board = forecast.copy()
    for age in reversed(range(AGES_H)):
        board = np.where(np.isfinite(by_age[age]), by_age[age], board)
    begun, read = _figures(spot, site)
    reads = np.full(len(starts), np.nan)
    reads[[where[start] for start in begun]] = read

    out = {"measured": measured, "forecast": forecast, "board": board}
    out |= {f"airport_{age + 1}h": by_age[age] for age in range(AGES_H)}
    for name, hours in HABITS.items():
        out[name], out[f"{name}_early"] = with_a_meter(board, reads, starts, hours)
    out["nothing_learned"], _ = with_a_meter(board, reads, starts, HABITS["every_hour"], learn=False)
    day = [start.hour in WORKING for start in starts]
    return {name: figure[day] for name, figure in out.items()}


# --- Singapore -----------------------------------------------------------------------------------------


def in_singapore(index: int) -> dict[str, np.ndarray]:
    """One sensor on the sample days, from 07:00 to 19:00: what it read, the forecast alone, the other sensors,
    and the sensor itself read like a site's own meter."""
    logging.disable(logging.CRITICAL)
    e = ic.saved()
    here = e["meters"][index]
    grid = planner.HeatGrid(build_slots(
        ic.samples(e["actual"][here["square"]], e["hours"], "Asia/Singapore"),
        ic.in_singapore(here["lat"], here["lon"]),
    ))
    days = [(day, e["meter_days"].index(day)) for day in e["sample_days"]]
    ours = np.array([ic._of_day(grid, date.fromisoformat(day)) for day, _ in days])
    measured = np.array([ic.half_hours(e["meter_c"][index, column]) for _, column in days])
    others = np.array([_from_the_others(index, day, column) for day, column in days])
    board = np.where(np.isfinite(others), others, ours)
    # Read at the full hour: the quarter of an hour before it.
    reads = np.full(ours.shape, np.nan)
    reads[:, 1:] = np.array([e["meter_c"][index, column][1:-1:2] for _, column in days])
    starts = [
        datetime.fromisoformat(day) + timedelta(minutes=30 * s) for day, _ in days for s in range(48)
    ]
    own, _ = with_a_meter(board.ravel(), reads.ravel(), starts, HABITS["every_hour"])
    return {
        name: figure.reshape(ours.shape)[:, ic.BY_DAY].ravel()
        for name, figure in (
            ("measured", measured), ("forecast", ours), ("highest_of_three", board), ("every_hour", own),
        )
    }


def _from_the_others(index: int, day: str, column: int) -> np.ndarray:
    """One place's heat through a day, from the readings that are out when each half hour begins."""
    e = ic.saved()
    here = e["meters"][index]
    site = ic.in_singapore(here["lat"], here["lon"])
    midnight = datetime.fromisoformat(day).replace(tzinfo=timezone.utc)
    read = e["meter_c"][:, column].tolist()
    out = np.full(48, np.nan)
    for s in range(1, 48):
        now = midnight + timedelta(minutes=30 * s)
        found = nearby.sensed(site, [
            nearby.Sensor(m["name"], m["lat"], m["lon"], now - timedelta(minutes=15), read[i][2 * s - 1])
            for i, m in enumerate(e["meters"]) if i != index
        ], now)
        out[s] = found.wbgt_c if found else np.nan
    return out


# --- the report ----------------------------------------------------------------------------------------


def closeness(of: Sequence[Compared]) -> dict:
    """How close we were, over the working day and in its hottest half hours."""
    figure, measured = (np.concatenate([np.ravel(one[i]) for one in of]) for i in (0, 1))
    gap = figure - measured
    known = np.isfinite(gap)

    def sums(chosen: np.ndarray) -> dict:
        return {"typical_c": round(float(abs(gap[chosen]).mean()), 1), **ic.closeness(gap[chosen])}

    hot = known & (measured >= ic.HOT_C)
    return sums(known) | {"half_hours": int(known.sum()), "hot": sums(hot) if hot.any() else None}


def when_it_shows_heat(of: Sequence[Compared]) -> dict:
    """How close we were in the half hours that the board itself put at 32 C or more."""
    figure, measured = (np.concatenate([np.ravel(one[i]) for one in of]) for i in (0, 1))
    chosen = np.isfinite(measured) & (figure >= ic.HOT_C)
    return {"half_hours": int(chosen.sum()), **ic.closeness((figure - measured)[chosen])}


def work_given(of: Sequence[Compared]) -> dict:
    """How often the board gives more minutes of work an hour than it would at the instrument's reading, and how
    often fewer, in percent of the half hours."""
    figure, measured = (np.concatenate([np.ravel(one[i]) for one in of]) for i in (0, 1))
    known = np.isfinite(figure) & np.isfinite(measured)
    out = {}
    for kind in WORK:
        ours, theirs = (_minutes(x[known], kind) for x in (figure, measured))
        out[kind.value] = {
            "too_much_pct": round(float((ours > theirs).mean() * 100)),
            "too_little_pct": round(float((ours < theirs).mean() * 100)),
        }
    return out


def _minutes(wbgt_c: np.ndarray, kind: MetabolicCategory) -> np.ndarray:
    """Minutes of work an hour at each figure, read to a tenth of a degree as the board does."""
    shown, where = np.unique(np.round(wbgt_c, 1), return_inverse=True)
    return np.array([worktables.work_rest_cycle(float(c), kind, True).work_min_per_hour for c in shown])[where]


def the_gulf(near: Sequence[tuple[int, int, float, int]], found: Sequence[dict[str, np.ndarray]]) -> dict:
    """The Gulf's part of the report. ``near`` has the summer, the place, and how far off which airport is."""
    summers = sorted({summer for summer, *_ in near})

    def by(name: str, early: str | float = 0.0, summer: int | None = None) -> list[Compared]:
        return [
            (one[name] + (one[early] if isinstance(early, str) else early), one["measured"])
            for (year, *_), one in zip(near, found) if summer in (None, year)
        ]

    def name_of(summer: int, index: int) -> str:
        return saved(summer)["places"][index]["name"]

    return {
        "places": len({name_of(summer, i) for summer, i, *_ in near}), "summers": summers,
        "forecast": closeness(by("forecast")),
        "airport": [{"up_to_h": age, **closeness(by(f"airport_{age}h"))} for age in range(1, AGES_H + 1)],
        "when_it_shows_heat": when_it_shows_heat(by("airport_1h")),
        "own_meter": {name: closeness(by(name)) for name in (*HABITS, "nothing_learned")},
        "work": {
            "early_c": planning.EARLY_C,
            **{f"{early:.1f}": work_given(by("board", early=early)) for early in MARGINS},
            "own_meter": work_given(by("every_hour", early="every_hour_early")),
        },
        "by_summer": [
            {
                "summer": summer, "places": sum(year == summer for year, *_ in near),
                "forecast": closeness(by("forecast", summer=summer)),
                "airport": closeness(by("airport_1h", summer=summer)),
                "own_meter": closeness(by("every_hour", summer=summer)),
            }
            for summer in summers
        ],
        "by_place": [
            {
                "summer": summer, "place": name_of(summer, i), "airport": name_of(summer, port), "km": round(km),
                **{name: closeness([(one[key], one["measured"])]) for name, key in BY_PLACE},
            }
            for (summer, i, km, port), one in zip(near, found)
        ],
    }


BY_PLACE = (("forecast", "forecast"), ("with_airport", "airport_1h"), ("own_meter", "every_hour"))


def main() -> None:
    near = [
        (summer, i, *found) for summer in DATA for i in range(len(saved(summer)["places"]))
        if (found := airport_for(summer, i))
    ]
    with ProcessPoolExecutor(4) as pool:
        city = list(pool.map(in_singapore, range(len(ic.saved()["meters"]))))
        gulf = list(pool.map(in_the_gulf, [(summer, i) for summer, i, _, _ in near]))
    OUT.write_text(json.dumps({
        "about": "Written by scripts/now_check.py. Differences are ours minus the instrument's, in C of WBGT, "
                 "by half hour of the working day, and in the hot ones: those that the instrument put at "
                 f"{ic.HOT_C:.0f} C or more. typical_c is the average size of the difference. up_to_h is the age "
                 "of the airport's report. own_meter reads the instrument itself at full hours, as a site would, and "
                 "leaves out the half hours of those readings. "
                 "when_it_shows_heat is about the half hours that the board put at that heat. "
                 "work is how often the board gives more or less work than it would at the instrument's "
                 "reading: acting early by so many C, and as it is with a meter read every hour. The instrument is a heat sensor "
                 "in Singapore. In the Gulf it is a weather station, whose WBGT is worked out from its air, "
                 "humidity and wind.",
        "gulf": the_gulf(near, gulf),
        "singapore": {
            "sensors": len(city), "days": len(ic.saved()["sample_days"]),
            **{
                name: closeness([(one[key], one["measured"]) for one in city])
                for name, key in (*BY_SENSOR, ("own_meter", "every_hour"))
            },
            "by_sensor": [
                {"sensor": m["name"], **{name: closeness([(one[key], one["measured"])]) for name, key in BY_SENSOR}}
                for m, one in zip(ic.saved()["meters"], city)
            ],
        },
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    result = json.loads(OUT.read_text(encoding="utf-8"))
    for name in ("gulf", "singapore"):
        print(name, json.dumps({k: v for k, v in result[name].items() if k not in ("by_place", "by_sensor")}))


BY_SENSOR = (("forecast", "forecast"), ("highest_of_three", "highest_of_three"))


if __name__ == "__main__":
    main()
