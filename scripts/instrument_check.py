#!/usr/bin/env python3
"""Our heat figure, and plans made from forecasts, against what instruments measured.

1. Is the heat figure right? Compares it with Singapore's government heat-stress meters on five days
   of every month of 2026. Then does so again as a site would see it: readings on the first three of
   those days, the correction that the dashboard asks for, and a check on the other two.
2. Does a plan made from a forecast hold? Takes the forecast as it stood on each of 30 days, plans
   the next three days from it, and scores the plans on what weather stations in the Gulf and the
   meters in Singapore then measured. Each plan uses the forecast for the instrument's own place. It
   does so for a site that reads a meter every hour, and for one without, whose plan acts early.
3. Do a few readings help? Makes the Gulf plans again after correcting our figure by the average
   difference over the last three days, if it is a degree or more, as the dashboard asks a site to do.
4. What does not knowing the weather cost? Plans the same Gulf days from the stations' own records,
   as if the forecast had been perfect.

Works offline on ``data/instruments.npz``, which ``scripts/fetch_instruments.py`` collected, in
about a minute. Writes ``data/instrument_check.json``. Run ``scripts/public_numbers.py`` after it to
update the pages.

    uv run --extra api --extra ml python scripts/instrument_check.py
"""
from __future__ import annotations

import itertools
import json
import logging
import math
import sys
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache, partial
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

from public_numbers import question  # noqa: E402
from station_check import bridge, on_station  # noqa: E402

from heatguard import meter, planner, planning, worktables  # noqa: E402
from heatguard.sites import get_site  # noqa: E402
from heatguard.slots import build_slots  # noqa: E402
from heatguard.types import Exposure, Site, Weather  # noqa: E402

DATA = ROOT / "data" / "instruments.npz"
OUT = ROOT / "data" / "instrument_check.json"
BY_DAY = slice(14, 38)          # 07:00 to 19:00, in half hours
SHIFT_HOURS = slice(8, 40)      # 04:00 to 20:00, as in station_check.py
HOT_C = 32.0                    # where Singapore's own rules start to ask for rest
FEWEST_DAYS = 20                # stations that reported on fewer of the days are left out
READ_AT = (12, 18, 24, 32)      # a site's readings each day: 06:00, 09:00, 12:00 and 16:00
READ_FOR_DAYS = 3
WORTH_CORRECTING_C = 1.0        # below this, three days of readings say more about luck than the site
# An ordinary day shift, 08:00 to 17:00 with an hour for lunch, where work may run from 06:00 to 20:00.
SINGAPORE_DAY = planner.ShiftPattern(480, 1020, 720, 60)
SINGAPORE = {
    f"singapore_{name}": planner.PlanRequest(
        SINGAPORE_DAY, planner.Limits(360, 1200, split_ok), question("dubai").to_request().tasks
    )
    for name, split_ok in (("one_shift", False), ("split_shift", True))
}


@lru_cache(maxsize=1)
def saved() -> dict:
    with np.load(DATA) as file:
        return json.loads(str(file["about"])) | {k: file[k] for k in file.files if k != "about"}


def samples(columns: np.ndarray, hours: Sequence[int], tz: str) -> list[Weather]:
    zone = ZoneInfo(tz)
    return [
        Weather(datetime.fromtimestamp(int(h) * 3600, zone), air, humidity, wind, sun, beam, math.nan, pressure)
        for h, (air, humidity, wind, sun, beam, pressure) in zip(hours, columns.T.tolist())
    ]


def in_singapore(lat: float, lon: float) -> Site:
    return Site("Singapore", lat, lon, 10, "Asia/Singapore", "ZZ")


def half_hours(quarters: np.ndarray) -> np.ndarray:
    """A meter's readings, one each quarter of an hour, as half-hour means with short gaps bridged."""
    pairs = quarters.astype(float).reshape(-1, 2)
    known = np.isfinite(pairs)
    total = np.where(known, pairs, 0.0).sum(axis=1)
    blank = np.full(len(pairs), np.nan)
    return bridge(np.divide(total, known.sum(axis=1), out=blank, where=known.any(axis=1)))


def closeness(gap: np.ndarray) -> dict:
    return {
        "difference_c": round(float(gap.mean()), 1) + 0.0,  # and never -0.0
        "within_1c_pct": round(float((abs(gap) <= 1).mean() * 100)),
        "within_2c_pct": round(float((abs(gap) <= 2).mean() * 100)),
    }


# --- 1. the heat figure ------------------------------------------------------------------------------


def beside_meter(index: int, correct: bool = False) -> np.ndarray:
    """Our figure and one meter's, side by side, by day on the sample days.

    ``correct`` takes the first days of each month as a site's own readings, and compares the days after.
    """
    e = saved()
    place = e["meters"][index]
    grid = planner.HeatGrid(build_slots(
        samples(e["actual"][place["square"]], e["hours"], "Asia/Singapore"),
        in_singapore(place["lat"], place["lon"]),
    ))
    pairs = []
    for _, month in itertools.groupby(e["sample_days"], key=lambda day: day[:7]):
        days = [
            (_of_day(grid, date.fromisoformat(day)), half_hours(e["meter_c"][index, e["meter_days"].index(day)]))
            for day in month
        ]
        if correct:
            read = [theirs[t] - ours[t] for ours, theirs in days[:READ_FOR_DAYS] for t in READ_AT]
            offset = worth_entering(read)
            days = [(ours + offset, theirs) for ours, theirs in days[READ_FOR_DAYS:]]
        pairs += [(ours[BY_DAY], theirs[BY_DAY]) for ours, theirs in days]
    ours, theirs = np.concatenate(pairs, axis=1)
    return np.array([ours, theirs])[:, np.isfinite(theirs)]


def worth_entering(gaps: Sequence[float]) -> float:
    """What a site puts on the form after some readings: the average gap, if it is a degree or more."""
    known = [g for g in gaps if math.isfinite(g)]
    average = round(float(np.mean(known)), 1) if known else 0.0
    return average if abs(average) >= WORTH_CORRECTING_C else 0.0


def heat_figure(beside: Sequence[np.ndarray]) -> dict:
    ours, theirs = np.concatenate(beside, axis=1)
    hot = theirs >= HOT_C
    return {
        "half_hours": len(ours), **closeness(ours - theirs),
        "hot_half_hours": int(hot.sum()), "hot": closeness((ours - theirs)[hot]),
    }


# --- 2. plans made from forecasts ----------------------------------------------------------------------


@dataclass(frozen=True)
class Reading:
    """What one instrument measured, by half hour, and the work each task was then allowed."""

    name: str
    midnight: dict[date, int]
    wbgt_c: np.ndarray
    minutes: dict[planner.Task, np.ndarray]
    grid: planner.HeatGrid | None = None  # the station's record, where a plan can be made from it


def station_reading(index: int, site: Site, square: int, tasks: Sequence[planner.Task]) -> Reading:
    e = saved()
    window = e["hours"] >= _issued(0).timestamp() // 3600
    hours = e["hours"][window]
    air = e["station_air"][index][:, window].T.astype(float).tolist()
    reports = {
        datetime.fromtimestamp(int(h) * 3600, timezone.utc): tuple(r) for h, r in zip(hours, air)
    }
    ours = samples(e["actual"][square][:, window], hours, site.tz)
    grid = planner.HeatGrid(build_slots(on_station(ours, reports), site))
    return Reading(
        e["stations"][index]["name"], {d: grid.day_start(d) for d in grid.days()},
        grid.load(Exposure.SUN).wbgt_c, {t: grid.lawful(t) for t in tasks}, grid,
    )


def meter_reading(index: int, tasks: Sequence[planner.Task]) -> Reading:
    """The table's limit at the reading: what a safety officer holding the meter would allow."""
    e = saved()
    wbgt = np.concatenate([half_hours(day) for day in e["meter_c"][index]])
    return Reading(
        e["meters"][index]["name"],
        {date.fromisoformat(d): 48 * i for i, d in enumerate(e["meter_days"])}, wbgt,
        {t: np.array([60 * worktables.work_fraction(w, t.category, True)[0] for w in wbgt.tolist()])
         for t in tasks},
    )


def _issued(run: int) -> datetime:
    first = date.fromisoformat(saved()["first_forecast"])
    return datetime(first.year, first.month, first.day, tzinfo=timezone.utc) + timedelta(days=run)


def score(
    grid: planner.HeatGrid, plan: planner.DayPlan, request: planner.PlanRequest, there: Reading,
) -> dict | None:
    """One day's plan by the instrument's reading, in hours per person. None without a full record."""
    midnight = there.midnight.get(plan.day)
    if midnight is None or plan.status == "no_data":
        return None
    today = [midnight + s for s in request.usual.slot_offsets()]
    moved = [midnight + s.start.hour * 2 + s.start.minute // 30 for s in plan.slots]
    if not np.isfinite(there.wbgt_c[today + moved]).all():
        return None
    checks, past, inside = meter.checks(grid, plan), 0.0, 0.0
    for slot, i in zip(plan.slots, moved):
        allowed = there.minutes[slot.task][i]
        past += max(0, slot.work_min_per_hour - allowed)
        told = next((c for c in checks if c.start <= slot.start < c.end), None)
        inside += min(allowed, told.work_min_at(there.wbgt_c[i])) if told else 0
    asked = sum(t.hours for t in request.tasks)
    usual = sum(t.hours / asked * there.minutes[t][today].sum() for t in request.tasks)
    per_hour = 60 * planner.SLOTS_PER_HOUR
    return {
        "scheduled_h": len(today) / planner.SLOTS_PER_HOUR,
        "usual_h": usual / per_hour,    # resting by the reading at today's times
        "planned_h": plan.inside_h,
        "past_h": past / per_hour,      # if the crew works to the plan and nobody reads a meter
        "inside_h": inside / per_hour,  # if the crew follows the meter sheet
    }


def correction(there: Reading, said: dict[date, np.ndarray], today: date) -> float:
    """How far the instrument has read above our figure lately, if that is far enough to put on the form."""
    recent = [today - timedelta(days=k) for k in range(READ_FOR_DAYS)]
    return worth_entering([
        there.wbgt_c[there.midnight[day] + t] - said[day][t]
        for day in recent if day in said and day in there.midnight for t in READ_AT
    ])


def _in_square(group: str, square: int) -> tuple[Site, planner.PlanRequest, list[Reading]]:
    kind = "stations" if group == "gulf" else "meters"
    near = [i for i, place in enumerate(saved()[kind]) if place["square"] == square]
    first = saved()[kind][near[0]]
    lat, lon = first["square_at"]
    if group == "gulf":  # the nearest city's working day, at the station's own place
        site = replace(get_site(first["city"]), lat=lat, lon=lon)
        request = question(first["city"]).to_request()
        return site, request, [station_reading(i, site, square, request.tasks) for i in near]
    site, request = in_singapore(lat, lon), SINGAPORE[group]
    return site, request, [meter_reading(i, request.tasks) for i in near]


def score_square(job: tuple[str, int]) -> list[dict]:
    """Every plan for one square of the forecast's map, by every instrument in it."""
    group, square = job
    logging.disable(logging.CRITICAL)
    e = saved()
    site, request, readings = _in_square(group, square)
    said: dict[date, np.ndarray] = {}  # our figure for each day, as forecast the day before
    rows = []
    for run, columns in enumerate(e["forecasts"][:, square]):
        first = int(_issued(run).timestamp()) // 3600
        slots = build_slots(samples(columns, range(first, first + columns.shape[1]), site.tz), site)
        grid, today = planner.HeatGrid(slots), _issued(run).date()
        days = [today + timedelta(days=i + 1) for i in range(e["days_ahead"])]
        said |= {days[0]: _of_day(grid, days[0])}
        # A site that reads a meter plans on the forecast itself. One without plans half a degree early.
        early = planner.HeatGrid(slots, early_c=planning.EARLY_C)
        plans, unread = (planner.plan_days(g, days, request) for g in (grid, early))
        for there in readings:
            better, again, perfect = grid, plans, plans
            if there.grid:
                better = planner.HeatGrid(slots, meter_offset_c=correction(there, said, today))
                again = planner.plan_days(better, days, request)
                perfect = planner.plan_days(there.grid, days, request)
            for ahead, (plan, alone, corrected, known) in enumerate(zip(plans, unread, again, perfect), 1):
                read, not_read, with_offset = scores = [
                    score(g, p, request, there) for g, p in ((grid, plan), (early, alone), (better, corrected))
                ]
                if all(scores) and known.status != "no_data":
                    midnight = there.midnight[plan.day]
                    gap = (_of_day(grid, plan.day) - there.wbgt_c[midnight:midnight + 48])[SHIFT_HOURS]
                    rows.append({
                        "place": there.name, "ahead": ahead, "gap": gap[np.isfinite(gap)],
                        "hours": read | {k: not_read[k] for k in ("planned_h", "past_h")}
                        | ({"known_h": known.inside_h} if there.grid else {}),
                        "read": read, "corrected": with_offset,
                    })
    return rows


def _of_day(grid: planner.HeatGrid, day: date) -> np.ndarray:
    start = grid.day_start(day)
    return grid.load(Exposure.SUN).wbgt_c[start:start + 48]


def totals(hours: Sequence[dict]) -> dict:
    """Averages per person per day."""
    mean = {k: float(np.mean([h[k] for h in hours])) for k in hours[0]}
    out = {
        "usual_h": round(mean["usual_h"], 1),
        "straight_through_past_h": round(mean["scheduled_h"] - mean["usual_h"], 1),
        "planned_h": round(mean["planned_h"], 1),
        "planned_past_h": round(mean["past_h"], 1),
        "planned_past_pct": round(100 * mean["past_h"] / mean["planned_h"]),
        "inside_h": round(mean["inside_h"], 1),
    }
    if "known_h" in mean:
        best = mean["known_h"] - mean["usual_h"]
        out["known_h"] = round(mean["known_h"], 1)
        out["gain_kept_pct"] = round(100 * (mean["inside_h"] - mean["usual_h"]) / best)
    return out


def report(rows: Sequence[dict]) -> dict:
    places: dict[str, list[dict]] = {}
    for row in rows:
        places.setdefault(row["place"], []).append(row)
    fewest = FEWEST_DAYS * saved()["days_ahead"]  # each day is planned three times
    listed = [p["name"] for kind in ("stations", "meters") for p in saved()[kind]]
    places = {p: places[p] for p in listed if len(places.get(p, ())) >= fewest}
    kept = [r for of in places.values() for r in of]

    def hours(of: Sequence[dict]) -> dict:
        first, before, again = (totals([r[k] for r in of]) for k in ("hours", "read", "corrected"))
        corrected = {k: again[k] for k in ("planned_h", "planned_past_pct", "inside_h")}
        if corrected.items() <= before.items():
            return first
        instead_of = {k: before[k] for k in ("planned_h", "planned_past_pct")}
        return first | {"corrected": corrected | {"instead_of": instead_of}}

    return {
        "instruments": len(places), "plans": len(kept), **hours(kept),
        "forecast": [
            {"days_ahead": n, **closeness(np.concatenate([r["gap"] for r in kept if r["ahead"] == n]))}
            for n in sorted({r["ahead"] for r in kept})
        ],
        "by_place": [
            {"place": p, "plans": len(of), **closeness(np.concatenate([r["gap"] for r in of])), **hours(of)}
            for p, of in places.items()
        ],
    }


def main() -> None:
    e = saved()
    in_gulf, in_city = (sorted({p["square"] for p in e[kind]}) for kind in ("stations", "meters"))
    jobs = [("gulf", s) for s in in_gulf] + [(group, s) for group in SINGAPORE for s in in_city]
    with ProcessPoolExecutor(4) as pool:
        beside = list(pool.map(beside_meter, range(len(e["meters"]))))
        after = list(pool.map(partial(beside_meter, correct=True), range(len(e["meters"]))))
        scored = list(pool.map(score_square, jobs))
    result = {
        "about": "Written by scripts/instrument_check.py. Differences are ours minus the instrument's, "
                 "in C of WBGT. Hours are per person per day out of eight: usual_h and inside_h when the "
                 "crew rests by the reading. planned_h and planned_past_h are for a site without a meter, "
                 "whose plan acts early. 'Corrected' plans, for a site with one, use "
                 "the average difference over the three days before, where it was 1 C or more, and are "
                 "left out where that changed nothing; instead_of is the plan without it. The 'corrected' "
                 "heat figure does the same with the first three of each month's days, on the other two. known_h is the best plan had "
                 "the weather been known in advance, and gain_kept_pct how much of its gain over "
                 "usual_h the forecast and a meter kept.",
        "heat_figure": {
            "meters": len(beside), "days": len(e["sample_days"]), "hot_from_c": HOT_C,
            **heat_figure(beside), "corrected": heat_figure(after),
            "by_meter": [
                {"meter": m["name"], **closeness(mine - its), "corrected": closeness(again - later)}
                for m, (mine, its), (again, later) in zip(e["meters"], beside, after)
            ],
        },
        "plans": {
            "first_forecast": e["first_forecast"], "forecasts": len(e["forecasts"]),
            **{
                group: report([r for (g, _), rows in zip(jobs, scored) if g == group for r in rows])
                for group in ("gulf", *SINGAPORE)
            },
        },
    }
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    brief = {k: v for k, v in result["heat_figure"].items() if k != "by_meter"}
    print(json.dumps(brief))
    for group in ("gulf", *SINGAPORE):
        print(group, json.dumps({k: v for k, v in result["plans"][group].items() if k != "by_place"}))


if __name__ == "__main__":
    main()
