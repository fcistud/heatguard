"""Site Heat Check: the numbers a site manager would be shown about last summer."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pytest

from heatguard import calendar_ban
from heatguard import planner as P
from heatguard import season_check
from heatguard.types import Exposure
from heatguard.types import MetabolicCategory as MC

from test_planner import REQUEST, TASKS, _grid, grids  # noqa: F401  (fixture)


@pytest.fixture(scope="module")
def dubai(grids):  # noqa: F811
    return season_check.check_season(grids["dubai"], REQUEST)


def test_totals_are_the_sum_of_the_days(grids, dubai):  # noqa: F811
    grid = grids["dubai"]
    june = [d for d in grid.days() if d.month == 6]
    plans = P.plan_days(grid, june, REQUEST)
    month = next(m for m in dubai.months if m.month == "2025-06")
    assert month.days == 30
    assert month.pattern == plans[0].pattern
    assert month.plan_inside_h * 30 == pytest.approx(sum(p.inside_h for p in plans))
    assert month.over_h * 30 == pytest.approx(sum(p.usual.over_h for p in plans))
    assert dubai.days == sum(m.days for m in dubai.months) == len(grid.days())
    assert dubai.plan_inside_h == pytest.approx(sum(m.plan_inside_h * m.days for m in dubai.months))
    assert dubai.scheduled_h == pytest.approx(dubai.banned_h + dubai.usual_inside_h + dubai.over_h)
    assert sum(t.plan_h for t in dubai.by_task) == pytest.approx(dubai.plan_inside_h)


def test_heat_before_the_ban_season_is_counted(dubai):
    """The gap the team saw: May is dangerous and no ban covers it."""
    assert (dubai.ban_season_start, dubai.ban_season_end) == (date(2025, 6, 15), date(2025, 9, 14))
    assert dubai.first_day_over == date(2025, 5, 1)
    before = [m for m in dubai.months if m.month == "2025-05"]
    assert before[0].banned_h == 0.0
    assert dubai.over_h_before_ban_season >= before[0].over_h * before[0].days


def test_hottest_days_come_first(dubai):
    over = [round(d.over_h, 1) for d in dubai.hot_days]
    assert over == sorted(over, reverse=True) and len(over) == 5
    assert all(d.ban_applied == (d.day >= date(2025, 6, 15)) for d in dubai.hot_days)


def test_heatmap_is_the_average_limit_for_the_main_task(grids, dubai):  # noqa: F811
    grid = grids["dubai"]
    # Rebar and blockwork take equal time, so the harder one is shown.
    assert dubai.main_task == TASKS[0]
    rows = dict(dubai.heatmap)
    assert list(rows) == ["2025-05", "2025-06", "2025-07", "2025-08", "2025-09"]
    assert all(len(r) == 24 and min(r) >= 0 and max(r) <= 60 for r in rows.values())
    limit = grid.limit(dubai.main_task)
    six_am = [limit[grid.day_start(d) + s] for d in grid.days() if d.month == 7 for s in (12, 13)]
    assert rows["2025-07"][6] == round(float(np.mean(six_am)))


def test_the_field_is_the_heat_in_the_sun_for_every_hour_of_every_day(grids, dubai):  # noqa: F811
    grid = grids["dubai"]
    assert [d for d, _ in dubai.field] == list(grid.days())
    assert all(len(hours) == 24 for _, hours in dubai.field)
    day, hours = dubai.field[70]
    sun = grid.load(Exposure.SUN).wbgt_c[grid.day_start(day):]
    assert hours[13] == pytest.approx((sun[26] + sun[27]) / 2)


def test_hours_with_no_time_for_the_main_task_and_how_many_the_ban_covers(grids, dubai):  # noqa: F811
    grid = grids["dubai"]
    stopped = grid.limit(dubai.main_task) == 0
    per_day = [sum(stopped[grid.day_start(d) + s] for s in range(48)) / 2 for d in grid.days()]
    assert dubai.no_work_h == pytest.approx(np.mean(per_day))
    assert 0 < dubai.no_work_banned_h <= 2.5 < dubai.no_work_h  # the ban is two and a half hours long
    cool = season_check.check_season(_grid(tdb=18.0, sun=100.0, days=3), REQUEST)
    assert cool.no_work_h == cool.no_work_banned_h == 0.0


def test_a_day_without_weather_is_a_gap_in_the_field_not_a_cool_day():
    slots = _grid(tdb=38.0, days=3).slots
    tdb = slots.tdb_c.copy()
    tdb[48:96] = np.nan
    check = season_check.check_season(P.HeatGrid(replace(slots, tdb_c=tdb)), REQUEST)
    assert [set(map(type, hours)) for _, hours in check.field] == [{float}, {type(None)}, {float}]


def test_what_the_law_alone_stops_and_what_moving_saves(grids):  # noqa: F811
    """Qatar stops outdoor work above 32.1 °C WBGT at any hour, so there the ban follows the shift."""
    split = replace(REQUEST, usual=P.ShiftPattern(5 * 60, 18 * 60 + 30, 10 * 60, 330))
    doha = season_check.check_season(grids["doha"], split)
    assert doha.banned_h > doha.banned_moved_h > 100 > 10 > doha.banned_night_h
    # A fixed window can be stepped around, and then the law stops nothing.
    straight = replace(REQUEST, usual=P.ShiftPattern(7 * 60, 16 * 60, 12 * 60, 60))
    riyadh = season_check.check_season(grids["riyadh"], straight)
    assert riyadh.banned_h > 100 and riyadh.banned_moved_h == riyadh.banned_night_h == 0


def test_least_stopped_hours_is_the_best_of_every_shift(grids):  # noqa: F811
    grid, days = grids["doha"], [date(2024, 8, d) for d in range(1, 8)]
    eight_hours = replace(REQUEST, usual=P.ShiftPattern(5 * 60, 18 * 60 + 30, 10 * 60, 330))
    usual = eight_hours.usual.slot_offsets()
    shapes, _ = P._candidates(eight_hours, usual, P._ban_slots("QA", days), strict_breaks=True)
    lost = [
        sum(grid.banned[grid.day_start(d) + P._slots_of(s)].sum() for d in days) / P.SLOTS_PER_HOUR
        for s in shapes if len(P._slots_of(s)) == len(usual)
    ]
    assert P.least_stopped_hours(grid, days, eight_hours) == pytest.approx(min(lost))
    # Work indoors goes on, whatever the law says about outdoors.
    inside = replace(eight_hours, tasks=(replace(TASKS[0], exposure=Exposure.INDOOR), *TASKS[1:]))
    assert P.least_stopped_hours(grid, days, inside) <= 0.6 * min(lost) + 1e-9


def test_a_country_without_a_calendar_ban_still_gets_a_check():
    grid = _grid(tdb=38.0, rh=40.0, sun=700.0, days=3)
    site = replace(grid.slots.site, country="ZZ")
    grid = P.HeatGrid(replace(grid.slots, site=site))
    assert "ZZ" not in calendar_ban.GCC_BANS
    check = season_check.check_season(grid, REQUEST)
    assert check.ban_season_start is None
    assert check.over_h_before_ban_season == 0.0
    assert check.banned_h == check.reclaimable_h == 0.0
    assert check.over_h > 0


def test_a_season_with_no_usable_day_is_refused():
    slots = _grid(days=2).slots
    grid = P.HeatGrid(replace(slots, tdb_c=np.full(len(slots), np.nan)))
    with pytest.raises(ValueError, match="no usable days"):
        season_check.check_season(grid, REQUEST)


def test_light_indoor_work_in_mild_weather_needs_nothing():
    check = season_check.check_season(
        _grid(tdb=18.0, sun=100.0, days=3),
        replace(REQUEST, tasks=(replace(TASKS[2], category=MC.LIGHT),)),
    )
    assert check.days_over == 0 and check.first_day_over is None
