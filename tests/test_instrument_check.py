"""scripts/instrument_check.py and the data it works on, without the network."""
from __future__ import annotations

import json
import math
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from heatguard._paths import cache_file
from heatguard.types import Exposure, MetabolicCategory
from heatguard.weather.opendata import squares_near

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import instrument_check as ic  # noqa: E402

REPORT = json.loads((ROOT / "data" / "instrument_check.json").read_text(encoding="utf-8"))
DAY = date(2026, 10, 1)
REBAR = ic.planner.Task("Rebar", MetabolicCategory.HEAVY, Exposure.SUN, 4)


def _reading(wbgt_c, days=(DAY,)):
    """An instrument that read ``wbgt_c`` all day, where the table then allows 15 minutes of heavy work."""
    n = 48 * len(days)
    return ic.Reading("Meter", {d: 48 * i for i, d in enumerate(days)}, np.full(n, wbgt_c), {REBAR: np.full(n, 15)})


# --- the published result is what the engine still says ---------------------------------------------


def test_the_published_check_of_the_heat_figure_is_current():
    published = REPORT["heat_figure"]["by_meter"]
    for index in (0, 15):
        plain, corrected = (ic.closeness(np.subtract(*ic.beside_meter(index, c))) for c in (False, True))
        name = ic.saved()["meters"][index]["name"]
        assert {"meter": name, **plain, "corrected": corrected} == published[index]


def test_the_published_check_of_the_plans_is_current():
    station = next(s for s in ic.saved()["stations"] if s["name"] == "Muscat Intl")
    published = [r for r in REPORT["plans"]["gulf"]["by_place"] if r["place"] == station["name"]]
    assert ic.report(ic.score_square(("gulf", station["square"])))["by_place"] == published


# --- the sums ---------------------------------------------------------------------------------------


def test_a_meters_quarter_hours_become_half_hours():
    x, quarters = math.nan, np.full(96, math.nan)
    quarters[:12] = [30, 31, x, 32, x, x, 33, 34, x, x, x, x]
    got = ic.half_hours(quarters)
    assert got[:4] == pytest.approx([30.5, 32.0, 32.75, 33.5])  # one reading will do, and a short gap is joined
    assert np.isnan(got[4:]).all()


@pytest.mark.parametrize("reading, past, inside", [
    (27.0, 1.0, 0.5),  # the sheet lets the plan stand, so only what the table allows counts
    (30.0, 1.0, 0.5),  # above it: 15 minutes an hour, as the sheet says
    (31.0, 1.0, 0.0),  # past the last step: nobody works
])
def test_a_plan_is_scored_on_what_was_measured(monkeypatch, reading, past, inside):
    start = datetime(2026, 10, 1, 5)
    slots = [
        SimpleNamespace(start=start + timedelta(minutes=30 * i), task=REBAR, work_min_per_hour=45)
        for i in range(4)
    ]
    plan = SimpleNamespace(day=DAY, status="moved", slots=slots, inside_h=1.5)
    sheet = ic.meter.MeterCheck(start, start + timedelta(hours=2), REBAR, False, 45, 27.5, ((30, 29.0), (15, 30.5)))
    monkeypatch.setattr(ic.meter, "checks", lambda grid, plan: [sheet])
    request = ic.planner.PlanRequest(
        ic.planner.ShiftPattern(480, 720), ic.planner.Limits(240, 1200), (REBAR,),
    )
    assert ic.score(None, plan, request, _reading(reading)) == {
        "scheduled_h": 4.0, "usual_h": 1.0, "planned_h": 1.5, "past_h": past, "inside_h": inside,
    }


def test_a_day_with_a_gap_in_the_readings_is_not_scored():
    there = _reading(27.0)
    there.wbgt_c[20] = math.nan
    plan = SimpleNamespace(day=DAY, status="moved", slots=[], inside_h=0.0)
    request = ic.planner.PlanRequest(
        ic.planner.ShiftPattern(480, 720), ic.planner.Limits(240, 1200), (REBAR,),
    )
    assert ic.score(None, plan, request, there) is None


@pytest.mark.parametrize("gaps, put_on_the_form", [
    ((9.0, 1.0, 2.0, 3.0, 9.0), 2.0),  # the average of the last three days, and nothing later
    ((9.0, -1.5, -1.0, -0.5, 9.0), -1.0),
    ((9.0, 0.5, 1.0, 1.2, 9.0), 0.0),  # under a degree isn't worth correcting
])
def test_the_correction_is_what_the_dashboard_asks_a_site_to_enter(gaps, put_on_the_form):
    days = [DAY + timedelta(days=i) for i in range(5)]
    there = _reading(30.0, days)
    said = {d: np.full(48, 30.0 - gap) for d, gap in zip(days, gaps)}
    assert ic.correction(there, said, today=days[3]) == put_on_the_form
    assert ic.correction(there, {}, today=days[3]) == 0.0


@pytest.mark.parametrize("read, left", [
    (2.0, -1.0),  # three days at 2 above ours go on the form, so 3 above leaves 1
    (0.5, -3.0),  # under a degree doesn't, so 3 above stays 3
])
def test_a_meter_corrects_us_for_three_days_and_scores_the_next_two(monkeypatch, read, left):
    e = ic.saved()
    days = np.array([[np.full(96, 30 + (read if day[-2:] <= "03" else 3.0)) for day in e["meter_days"]]])
    monkeypatch.setattr(ic, "saved", lambda: e | {"meter_c": days})
    monkeypatch.setattr(ic, "_of_day", lambda grid, day: np.full(48, 30.0))
    ours, theirs = ic.beside_meter(0, correct=True)
    assert set(ours - theirs) == {left}
    assert len(ours) == 12 * 2 * 24  # two days in each month, from 07:00 to 19:00


# --- the stored data --------------------------------------------------------------------------------


@pytest.mark.parametrize("city", ic.saved()["cities"], ids=lambda c: c["id"])
def test_we_pick_the_square_that_the_planner_gets_its_weather_from(city):
    saved = json.loads(next(cache_file("").glob(f"{city['id']}_20*.json")).read_text(encoding="utf-8"))
    assert city["square_at"] == pytest.approx([saved["latitude"], saved["longitude"]], abs=1e-4)


def test_every_instrument_is_compared_with_the_weather_for_its_own_place():
    for place in (*ic.saved()["stations"], *ic.saved()["meters"]):
        near = [[round(lat, 6), round(lon, 6)] for _, lat, lon in squares_near(place["lat"], place["lon"])]
        assert place["square_at"] in near[:9], place["name"]  # on the coast, the nearest can be sea
