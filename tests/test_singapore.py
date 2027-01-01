"""Singapore's heat rules: what a plan there must never do."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pytest

from heatguard import planner as P
from heatguard import singapore, worktables
from heatguard.types import MetabolicCategory as MC

from test_planner import REQUEST, _grid


def _in_singapore(**weather) -> P.HeatGrid:
    slots = _grid(**weather).slots
    return P.HeatGrid(replace(slots, site=replace(slots.site, country="SG")))


def test_our_limits_never_give_less_rest_than_the_law():
    for wbgt in np.arange(32.0, 40.0, 0.1):
        least = max(rest for from_c, rest in singapore.REST_FROM if wbgt >= from_c)
        for category in (MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY):
            work = 60 * worktables.work_fraction(float(wbgt), category, acclimatized=True)[0]
            assert 60 - work >= least, (wbgt, category)


def test_the_sentence_on_the_page_says_the_same_numbers():
    for from_c, rest in singapore.REST_FROM:
        assert f"{rest} minutes from {from_c:.0f} °C" in singapore.IN_WORDS


def test_new_arrivals_take_a_week_and_miss_the_midday_sun_at_first():
    grid = _in_singapore(tdb=26.0, rh=50.0, days=9)
    days = grid.days()[:9]
    eight_hours = P.ShiftPattern(8 * 60, 17 * 60, 12 * 60, 60)
    request = replace(REQUEST, usual=eight_hours, crew=P.Crew(50, 5, 0))
    plans = P.plan_days(grid, days, request)
    in_heat = [[s for s in p.slots if s.new_arrival_min_per_hour > 0] for p in plans]
    # Our own 20% a day is the lower of the two on the first day, then Singapore's example is.
    assert [len(x) / 2 for x in in_heat] == [1.5, 2, 3, 4, 5, 6, 7, 8, 8]
    assert not any(11 <= s.start.hour < 16 for day in in_heat[:2] for s in day)


def test_singapore_counts_the_hours_of_new_arrivals_on_a_mild_day_too():
    grid = _in_singapore(tdb=26.0, rh=50.0)
    light = [t for t in REQUEST.tasks if t.name == "Snagging"] * len(REQUEST.tasks)
    day = date(2024, 7, 16)
    index = [grid.day_start(day) + s for s in range(16, 32)]
    assert P.cool_enough_for_anyone(grid, index, light[:1] * len(index))
    assert sum(m > 0 for m in P.new_arrival_minutes(grid, index, light[0], 1)) == 4


@pytest.mark.parametrize("days_in", [0, 1])
def test_a_shift_with_only_midday_hours_has_none_for_a_new_worker(days_in):
    grid = _in_singapore(tdb=26.0, rh=50.0)
    midday = replace(
        REQUEST, usual=P.ShiftPattern(11 * 60, 16 * 60), limits=P.Limits(11 * 60, 16 * 60),
        crew=P.Crew(50, 5, days_in),
    )
    plan = P.plan_day(grid, date(2024, 7, 16), midday)
    assert plan.slots and not plan.new_arrival_blocks() and not plan.new_arrivals_as_crew
