#!/usr/bin/env python3
"""How close is the live board's figure for right now, and how much does it help that somebody is measuring?

The board starts from a forecast. It corrects that with the nearest airport's report, with Singapore's heat
sensors, or with a reading from the site's own meter (``heatguard/weather/nearby.py``). This tries the same
functions at places that have an instrument of their own, and compares the answer with that instrument.

1. In the Gulf: weather stations with an airport 3 to 50 km away, May to September 2025. "Measured" is the
   WBGT from a station's own air temperature, humidity and wind. The sunlight is ours, because stations do
   not report it, so a mistake of ours in sunlight does not show here.
2. In Singapore: each of the government's heat sensors, worked out from the others.

Works offline on ``data/now_check.npz``, which ``scripts/fetch_now_check.py`` collected, and on
``data/instruments.npz``, in a few seconds. Writes ``data/now_check.json``. Run ``scripts/public_numbers.py``
after it to update the pages.

    uv run --extra api --extra ml python scripts/now_check.py
"""
from __future__ import annotations

import json
import logging
import math
import sys
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]

import instrument_check as ic  # noqa: E402
from fetch_now_check import AIR_SCALE, OURS_SCALE, unpacked  # noqa: E402
from station_check import on_station  # noqa: E402

from heatguard import planner  # noqa: E402
from heatguard.slots import build_slots, heat_load  # noqa: E402
from heatguard.types import Exposure, Site, Weather  # noqa: E402
from heatguard.weather import nearby  # noqa: E402

DATA = ROOT / "data" / "now_check.npz"
OUT = ROOT / "data" / "now_check.json"
TZ = "Asia/Dubai"
WORKING = range(4, 20)              # hours of the day, as in station_check.py
SAME_INSTRUMENT_KM, FAR_KM = 3, 50  # an airport nearer than 3 km may be the same station under two names
AGES_H = 3                          # how old a report we try

# Our figure minus the instrument's in some half hours, NaN where there is nothing to compare, and
# what the instrument read.
Compared = tuple[np.ndarray, np.ndarray]


# --- the Gulf ------------------------------------------------------------------------------------------


@lru_cache(maxsize=1)
def saved() -> dict:
    with np.load(DATA) as file:
        return json.loads(str(file["about"])) | {
            "hours": file["hours"], "air": unpacked(file["air"], AIR_SCALE),
            "ours": unpacked(file["ours"], OURS_SCALE),
        }


def airport_for(index: int) -> tuple[float, int] | None:
    """The nearest airport that isn't the place itself, with the distance in km."""
    places = saved()["places"]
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


def in_the_gulf(index: int) -> tuple[Compared, list[Compared]]:
    """The forecast alone, and what the board shows in each hour after the airport's reports."""
    logging.disable(logging.CRITICAL)
    e, (km, port) = saved(), airport_for(index)
    here = e["places"][index]
    site = Site(here["name"], here["lat"], here["lon"], here["elevation_m"], TZ, "ZZ")
    ours, at_airport = (ic.samples(e["ours"][i], e["hours"], TZ) for i in (index, port))
    readings = {
        datetime.fromtimestamp(int(h) * 3600, timezone.utc): tuple(r)
        for h, r in zip(e["hours"], e["air"][index].T.tolist())
    }
    starts, forecast = _figures(ours, site)
    _, measured = _figures(on_station(ours, readings), site)
    measured[[start.hour not in WORKING for start in starts]] = np.nan

    # Latest report first, so that build_slots sees a break between one report's hours and the next one's.
    shown = []
    for t in reversed(range(len(ours) - AGES_H)):
        air, dew, wind = e["air"][port][:, t].tolist()
        if math.isfinite(air) and math.isfinite(dew):
            report = nearby.Report(ours[t].timestamp, air, dew, wind if math.isfinite(wind) else None)
            after = ours[t:t + AGES_H + 1]
            shown += nearby.corrected(after, report, at_airport[t:t + 2], km) or after
    begun, corrected = _figures(shown, site)
    where = {start: i for i, start in enumerate(starts)}
    there = measured[[where[start] for start in begun]].reshape(-1, AGES_H, 2)
    gap = corrected.reshape(there.shape) - there
    return (forecast - measured, measured), [(gap[:, age], there[:, age]) for age in range(AGES_H)]


# --- Singapore -----------------------------------------------------------------------------------------


def in_singapore(index: int) -> tuple[Compared, Compared, Compared]:
    """The forecast alone, the other sensors, and a meter on the spot that is read every hour."""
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
    # The half hours that begin 30 and 60 minutes after a reading. In its own, the board just repeats it.
    after = np.array([_after_a_reading(ours, measured, n) for n in (1, 2)])
    return tuple(
        ((figure - measured)[..., ic.BY_DAY], np.broadcast_to(measured, figure.shape)[..., ic.BY_DAY])
        for figure in (ours, np.where(np.isfinite(others), others, ours), after)
    )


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


def _after_a_reading(ours: np.ndarray, measured: np.ndarray, half_hours: int) -> np.ndarray:
    """What the board shows this long after a reading, by day and half hour (``board.offsets``)."""
    shown = np.full(ours.shape, np.nan)
    extra = (measured - ours)[:, :-half_hours] * nearby.fade(timedelta(minutes=30 * half_hours))
    shown[:, half_hours:] = ours[:, half_hours:] + extra
    return shown


# --- the report ----------------------------------------------------------------------------------------


def closeness(of: Sequence[Compared]) -> dict:
    """How close we were, over the working day and in its hottest half hours."""
    gap, measured = (np.concatenate([np.ravel(one[i]) for one in of]) for i in (0, 1))
    known = np.isfinite(gap)

    def sums(chosen: np.ndarray) -> dict:
        return {"typical_c": round(float(abs(gap[chosen]).mean()), 1), **ic.closeness(gap[chosen])}

    hot = known & (measured >= ic.HOT_C)
    return sums(known) | {"half_hours": int(known.sum()), "hot": sums(hot) if hot.any() else None}


def main() -> None:
    near = [(i, *found) for i in range(len(saved()["places"])) if (found := airport_for(i))]
    with ProcessPoolExecutor(4) as pool:
        gulf = list(pool.map(in_the_gulf, [i for i, _, _ in near]))
        city = list(pool.map(in_singapore, range(len(ic.saved()["meters"]))))
    names = [p["name"] for p in saved()["places"]]
    summer = datetime.fromtimestamp(int(saved()["hours"][0]) * 3600, timezone.utc).year
    OUT.write_text(json.dumps({
        "about": "Written by scripts/now_check.py. Differences are ours minus the instrument's, in C of WBGT, "
                 "by half hour of the working day, and in the hot ones: those that the instrument put at "
                 f"{ic.HOT_C:.0f} C or more. typical_c is the average size of the difference. up_to_h is the age "
                 "of the airport's report. The instrument is a heat sensor in Singapore. In the Gulf it is a "
                 "weather station, whose WBGT is worked out from its air, humidity and wind.",
        "gulf": {
            "places": len(near), "summer": summer,
            "forecast": closeness([forecast for forecast, _ in gulf]),
            "airport": [
                {"up_to_h": age + 1, **closeness([airport[age] for _, airport in gulf])} for age in range(AGES_H)
            ],
            "by_place": [
                {
                    "place": names[i], "airport": names[port], "km": round(km),
                    "forecast": closeness([forecast]), "with_airport": closeness([airport[0]]),
                }
                for (i, km, port), (forecast, airport) in zip(near, gulf)
            ],
        },
        "singapore": {
            "sensors": len(city), "days": len(ic.saved()["sample_days"]),
            **{
                name: closeness([one[i] for one in city])
                for i, name in enumerate(("forecast", "highest_of_three", "own_meter"))
            },
            "by_sensor": [
                {"sensor": m["name"], "forecast": closeness([one[0]]), "highest_of_three": closeness([one[1]])}
                for m, one in zip(ic.saved()["meters"], city)
            ],
        },
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    result = json.loads(OUT.read_text(encoding="utf-8"))
    for name in ("gulf", "singapore"):
        print(name, json.dumps({k: v for k, v in result[name].items() if not k.startswith("by_")}))


if __name__ == "__main__":
    main()
