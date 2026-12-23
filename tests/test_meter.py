"""The meter sheet: what a supervisor is told to do at any reading must keep to the table and the law."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pytest

from heatguard import calendar_ban, meter
from heatguard import planner as P
from heatguard import worktables as wt
from heatguard.types import Exposure, MetabolicCategory as MC

from test_planner import REQUEST, SITES, _grid, grids  # noqa: F401  (fixture)

READINGS = [float(r) for r in np.arange(200, 360) / 10]


def _checks(grids, key, request=REQUEST, every=17):  # noqa: F811
    for day in grids[key].days()[::every]:
        plan = P.plan_day(grids[key], day, request)
        yield plan, meter.checks(grids[key], plan)


@pytest.mark.parametrize("key", SITES)
def test_no_reading_is_ever_told_more_work_than_the_plan_the_table_or_the_law_allows(grids, key):  # noqa: F811
    country = grids[key].slots.site.country
    for _, checks in _checks(grids, key):
        for c in checks:
            told = [c.work_min_at(r) for r in READINGS]
            assert told == sorted(told, reverse=True), "a hotter reading must never mean more work"
            for reading, work in zip(READINGS, told):
                table = 60 * wt.work_fraction(reading, c.task.category, not c.new_arrivals)[0]
                assert work <= min(c.work_min_per_hour, table), (key, c, reading)
                if work and c.task.exposure.outdoor:
                    out_of_season = c.start.replace(month=1)  # so only a limit on the reading can apply
                    assert not calendar_ban.is_banned(country, out_of_season, reading)


@pytest.mark.parametrize("key", SITES)
def test_every_working_stretch_is_covered_and_expected_to_hold(grids, key):  # noqa: F811
    for plan, checks in _checks(grids, key):
        crew = [c for c in checks if not c.new_arrivals]
        for s in plan.slots:
            covering = [c for c in crew if c.start <= s.start < c.end]
            assert len(covering) == (s.work_min_per_hour > 0)
            for c in covering:
                assert (c.task, c.work_min_per_hour) == (s.task, s.work_min_per_hour)
                assert s.wbgt_c <= c.up_to_c + 0.05, "the forecast itself must pass, to the tenth shown"


def test_a_pace_set_by_body_heat_only_stands_at_the_heat_we_checked(grids):  # noqa: F811
    """Riyadh is dry: strain runs out long before the table does, so its limit would be a false comfort."""
    seen = 0
    for plan, checks in _checks(grids, "riyadh"):
        for c in (c for c in checks if not c.new_arrivals):
            hottest = max(s.wbgt_c for s in plan.slots if c.start <= s.start < c.end)
            table = 60 * wt.work_fraction(hottest, c.task.category, True)[0]
            if c.work_min_per_hour < table:
                seen += 1
                assert c.up_to_c == pytest.approx(hottest, abs=0.051)
                assert c.up_to_c < wt.highest_wbgt(c.work_min_per_hour, c.task.category, True)
            else:
                assert c.up_to_c == wt.highest_wbgt(c.work_min_per_hour, c.task.category, True)
    assert seen > 3


def test_steps_down_follow_the_published_table():
    grid = _grid(tdb=33.0, rh=50.0, sun=0.0)
    request = replace(REQUEST, tasks=(P.Task("Rebar", MC.HEAVY, Exposure.SHADE, 8),), crew=P.Crew(5))
    first = meter.checks(grid, P.plan_day(grid, date(2024, 7, 15), request))[0]
    ladder = {45: 27.5, 30: 29.0, 15: 30.5}
    assert first.up_to_c == ladder[first.work_min_per_hour]
    assert first.less == tuple((m, c) for m, c in ladder.items() if m < first.work_min_per_hour)
    assert first.work_min_at(30.6) == 0


def test_qatar_stops_all_outdoor_work_above_its_legal_limit():
    """32.1 °C is the law there, below the 32.5 °C the table gives for light work."""
    light = (P.Task("Snagging", MC.LIGHT, Exposure.SUN, 8),)
    for site, highest in (("doha", 32.1), ("riyadh", 32.5)):
        grid = _grid(tdb=20.0, site=site)
        plan = P.plan_day(grid, date(2024, 7, 15), replace(REQUEST, tasks=light, crew=P.Crew(5)))
        assert meter.checks(grid, plan)[0].less[-1] == (15, highest)


def test_new_arrivals_get_the_stricter_table(grids):  # noqa: F811
    plan, checks = next(_checks(grids, "dubai"))
    new = [c for c in checks if c.new_arrivals]
    assert [(c.start, c.end) for c in new] == [
        (run[0].start, run[-1].start + P._STEP) for run in plan.new_arrival_blocks()
    ]
    for c in new:
        assert c.task is plan.new_arrival_task
        assert c.up_to_c <= wt.highest_wbgt(c.work_min_per_hour, c.task.category, False)


def test_a_day_without_work_has_nothing_to_check():
    grid = _grid(tdb=49.0, rh=35.0, sun=1000.0)
    assert meter.checks(grid, P.plan_day(grid, date(2024, 7, 15), REQUEST)) == []
