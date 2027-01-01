"""Shift planner: what a plan must never do, and that it really is the best plan."""
from __future__ import annotations

import itertools
import json
import math
from dataclasses import replace
from datetime import date, timedelta

import numpy as np
import pytest
from scipy.optimize import linear_sum_assignment

from heatguard import calendar_ban, hydration, scheduler, worktables
from heatguard import planner as P
from heatguard import slots as S
from heatguard._paths import CACHE_DIR
from heatguard.sites import get_site
from heatguard.types import Exposure, MetabolicCategory as MC, Signal, Worker
from heatguard.weather import openmeteo

from conftest import weather

VETERAN = Worker("v", days_on_job=120, acclimatized=True)
NEW = Worker("n", days_on_job=4, acclimatized=False)
CREW = P.Crew(size=50, new_arrivals=5, new_arrival_day=0)
TASKS = (
    P.Task("Rebar", MC.HEAVY, Exposure.SUN, 4),
    P.Task("Blockwork", MC.MODERATE, Exposure.SUN, 4),
    P.Task("Snagging", MC.LIGHT, Exposure.SUN, 2),
)
DAY_SHIFT = P.ShiftPattern(6 * 60, 17 * 60, 11 * 60, 60)
SPLIT_SHIFT = P.ShiftPattern(6 * 60, 18 * 60, 11 * 60, 240)
REQUEST = P.PlanRequest(DAY_SHIFT, P.Limits(4 * 60, 20 * 60, True), TASKS, CREW)
SITES = ("riyadh", "dubai", "abu_dhabi", "doha", "kuwait_city", "muscat", "manama")


@pytest.fixture(scope="module")
def grids():
    out = {}
    for key in SITES:
        site = get_site(key)
        payload = json.loads(next(CACHE_DIR.glob(f"{key}_20*.json")).read_text())
        samples = openmeteo.parse_samples(payload, site, missing_as_nan=True)
        out[key] = P.HeatGrid(S.build_slots(samples, site))
    return out


def _grid(tdb=24.0, rh=30.0, sun=300.0, days=2, site="riyadh", month=7):
    """A flat, mild (or uniformly hot) stretch of weather outside any special case."""
    samples = []
    for h in range(24 * days + 1):
        w = weather(0, tdb, rh, wind=3.0, month=month)
        hour = h % 24
        sw = sun * math.sin(math.pi * (hour - 5) / 14) if 5 < hour < 19 else 0.0
        samples.append(replace(
            w, timestamp=w.timestamp + timedelta(hours=h), shortwave_wm2=sw, direct_wm2=sw * 0.8
        ))
    return P.HeatGrid(S.build_slots(samples, get_site(site)))


def _minutes_after(start, day) -> int:
    return (start.date() - day).days * 1440 + start.hour * 60 + start.minute


# --- what a plan must never do ------------------------------------------------


@pytest.mark.parametrize("key", SITES)
def test_no_outdoor_work_is_ever_planned_inside_a_ban(grids, key):
    """The one rule that nothing may trade against, in all six countries."""
    grid = grids[key]
    rule = calendar_ban.GCC_BANS[get_site(key).country]
    for day in grid.days()[::9]:
        plan = P.plan_day(grid, day, REQUEST)
        for s in plan.slots:
            if s.work_min_per_hour == 0 and s.new_arrival_min_per_hour == 0:
                continue
            banned = calendar_ban.is_block_banned(grid.slots.site.country, s.start, 30, s.wbgt_c)
            assert not banned, (key, s.start, rule)


@pytest.mark.parametrize("key", ["riyadh", "dubai", "doha"])
def test_every_slot_passes_the_scalar_scheduler(grids, key):
    """Re-check each instruction with the engine the rest of the product uses."""
    grid = grids[key]
    for day in grid.days()[::23]:
        plan = P.plan_day(grid, day, REQUEST)
        for s in plan.slots:
            i = grid.slots.starts.index(s.start)
            conditions = S.conditions_at(
                grid.slots, grid.load(s.task.exposure), i, s.task.category
            )
            advice = scheduler.decide(conditions, VETERAN)
            assert s.work_min_per_hour <= advice.cycle.work_min_per_hour
            if s.work_min_per_hour:
                assert advice.signal is not Signal.STOP
            if s.new_arrival_min_per_hour:
                light = S.conditions_at(
                    grid.slots, grid.load(plan.new_arrival_task.exposure), i,
                    plan.new_arrival_task.category,
                )
                assert s.new_arrival_min_per_hour <= scheduler.decide(light, NEW).cycle.work_min_per_hour


@pytest.mark.parametrize("key", ["riyadh", "dubai", "doha", "kuwait_city"])
def test_core_temperature_stays_within_the_limit_all_shift(grids, key):
    grid = grids[key]
    for day in grid.days()[::11]:
        plan = P.plan_day(grid, day, REQUEST)
        assert plan.peak_core_c <= hydration.CORE_TEMP_LIMIT_C + 1e-9, (key, day)


def test_the_whole_shift_check_bites_where_the_hourly_one_does_not(grids):
    """Some slot, somewhere, must be trimmed below its own hourly limit."""
    trimmed = [
        s for key in ("riyadh", "kuwait_city") for day in grids[key].days()[::5]
        for s in P.plan_day(grids[key], day, REQUEST).slots
        if s.work_min_per_hour < s.limit_min_per_hour
    ]
    assert trimmed


@pytest.mark.parametrize("key", ["dubai", "riyadh"])
def test_a_plan_never_lengthens_the_day_or_leaves_the_agreed_window(grids, key):
    grid = grids[key]
    for split in (False, True):
        request = replace(REQUEST, limits=P.Limits(5 * 60, 19 * 60, split))
        for day in grid.days()[::17]:
            plan = P.plan_day(grid, day, request)
            assert plan.on_shift_h <= plan.usual.scheduled_h
            for start, end in plan.blocks():
                assert _minutes_after(start, day) >= 5 * 60
                assert _minutes_after(end, day) <= 19 * 60
                assert end - start <= timedelta(hours=5)
            gaps = [b[0] - a[1] for a, b in itertools.pairwise(plan.blocks())]
            assert all(g >= timedelta(hours=1) for g in gaps)


def test_a_long_unbroken_morning_is_never_copied_into_a_plan(grids):
    """Five hours is the longest stretch without a break, whatever the site does today."""
    six_straight = replace(REQUEST, usual=P.ShiftPattern(6 * 60, 17 * 60, 12 * 60, 60))
    for day in grids["dubai"].days()[::19]:
        plan = P.plan_day(grids["dubai"], day, six_straight)
        assert plan.status == "moved"
        assert all(end - start <= timedelta(hours=5) for start, end in plan.blocks())


def test_task_hours_are_never_exceeded(grids):
    plan = P.plan_day(grids["dubai"], date(2025, 5, 20), REQUEST)
    for task in TASKS:
        assert sum(s.task == task for s in plan.slots) / 2 <= task.hours


def test_no_weather_means_no_plan(grids):
    grid = grids["dubai"]
    assert P.plan_day(grid, date(2031, 1, 1), REQUEST).status == "no_data"
    holed = replace(grid.slots, tdb_c=np.full(len(grid.slots), np.nan))
    plan = P.plan_day(P.HeatGrid(holed), date(2025, 7, 1), REQUEST)
    assert (plan.status, plan.slots, plan.inside_h) == ("no_data", (), 0.0)


def _without_hour(grid, day, hour):
    """The same weather with one hour missing on one day."""
    tdb = grid.slots.tdb_c.copy()
    first = grid.day_start(day) + hour * 2
    tdb[first:first + 2] = np.nan
    return P.HeatGrid(replace(grid.slots, tdb_c=tdb))


@pytest.mark.parametrize("hour, planned", [
    (5, False),   # in the moved shift
    (16, False),  # in the usual shift
    (13, True),   # in the midday break
    (23, True),   # at night
])
def test_a_shift_is_never_planned_across_missing_weather(grids, hour, planned):
    """A blank hour once sent the body model into an endless loop."""
    days = [date(2025, 7, 14), date(2025, 7, 15), date(2025, 7, 16)]
    request = replace(REQUEST, usual=SPLIT_SHIFT)
    whole = P.plan_days(grids["dubai"], days, request)
    assert whole[0].pattern[0] <= 2 * 5 < whole[0].pattern[1]
    holed = P.plan_days(_without_hour(grids["dubai"], days[1], hour), days, request)
    assert [p.status != "no_data" for p in holed] == [True, planned, True]
    assert planned or holed[1].slots == ()


def test_a_missing_row_does_not_shift_the_rest_of_the_day(grids):
    """Without the check, every later half hour of that day would be read an hour early."""
    grid, day = grids["dubai"], date(2025, 7, 15)
    first = grid.day_start(day) + 6
    keep = np.r_[0:first, first + 2:len(grid.slots)]
    slots = grid.slots
    columns = {
        name: getattr(slots, name)[keep] for name in (
            "tdb_c", "rh_pct", "wind_ms", "pressure_hpa", "shortwave_wm2", "direct_wm2", "cossza",
        )
    }
    holed = replace(slots, starts=tuple(slots.starts[i] for i in keep), **columns)
    assert P.plan_day(P.HeatGrid(holed), day, REQUEST).status == "no_data"


def test_indoor_work_may_continue_during_a_ban_but_shade_may_not():
    grid = _grid(tdb=22.0, sun=200.0)
    midday = P.ShiftPattern(12 * 60, 15 * 60)
    fixed = P.Limits(12 * 60, 15 * 60)
    for exposure, expected in ((Exposure.INDOOR, 3.0), (Exposure.SHADE, 0.0), (Exposure.SUN, 0.0)):
        task = (P.Task("t", MC.LIGHT, exposure, 3),)
        plan = P.plan_day(grid, date(2024, 7, 15), P.PlanRequest(midday, fixed, task))
        assert plan.inside_h == expected, exposure


# --- that it really is the best plan --------------------------------------------


def _small_problem(rng):
    """Random days, tasks and candidate patterns, small enough to try every one."""
    n, kinds = int(rng.integers(8, 13)), int(rng.integers(1, 4))
    quota = list(rng.multinomial(n - kinds, [1 / kinds] * kinds) + 1)
    value = rng.choice([0, 7.5, 15, 22.5, 30], size=(int(rng.integers(1, 4)), P.HORIZON_SLOTS, kinds))
    shapes = P._shift_shapes(n, 10, 4)
    shapes = shapes[(shapes[:, 0] >= 8) & (shapes[:, 3] <= 28)]
    return n, quota, value, shapes


def _exact(value, quota, shape):
    table = value[P._slots_of(shape)][:, np.repeat(np.arange(len(quota)), quota)]
    r, k = linear_sum_assignment(table, maximize=True)
    return table[r, k].sum()


def test_search_equals_brute_force():
    """The early stop must return the same score as trying every pattern on every day."""
    rng = np.random.default_rng(11)
    for trial in range(8):
        n, quota, value, shapes = _small_problem(rng)
        cost = P._preference_cost(shapes, (12, 12 + n, 12 + n, 12 + n))
        scores = [sum(_exact(v, quota, s) for v in value) - len(value) * c
                  for s, c in zip(shapes, cost)]
        best = P._best_shape(value, quota, shapes, cost)
        found = scores[int(np.flatnonzero((shapes == np.array(best)).all(axis=1))[0])]
        assert found == pytest.approx(max(scores)), trial


def test_the_search_bound_is_never_below_a_real_assignment():
    """If this failed, the search could stop before reaching the best pattern."""
    rng = np.random.default_rng(3)
    for _ in range(6):
        _, quota, value, shapes = _small_problem(rng)
        for price in (np.zeros(len(quota)), rng.uniform(0, 30, len(quota)),
                      P._task_prices(value[0][10:22], np.array(quota))):
            bound = P._upper_bound(value[0], np.array(quota), price, shapes)
            for i in rng.integers(0, len(shapes), 25):
                assert bound[i] >= _exact(value[0], quota, shapes[i]) - 1e-9


def _day_score(order, minutes, quota, tasks, heat, new_block, new_law):
    """What a task order is worth, written out rule by rule. -inf if it breaks one."""
    n, kinds = minutes.shape
    limited = sorted(range(kinds), key=lambda k: (minutes[:, k].mean(), -tasks[k].category.met))
    edges = [t for t in range(n) if t == 0 or new_block[t] or new_law[t]] + [n]
    rising = [not heat[b - 1] < heat[a] for a, b in itertools.pairwise(edges) for _ in range(a, b)]
    opens = [t for t in range(n) if t == 0 or new_block[t]] + [n]
    total, used = 0.0, [0] * kinds
    for a, b in itertools.pairwise(opens):
        there = [t for t in range(a, b) if order[t] != P._AWAY]
        if not there:
            continue
        if there != list(range(there[0], there[-1] + 1)):
            return -math.inf                                        # left and came back
        if len(there) < min(P.MIN_BLOCK_SLOTS, b - a):
            return -math.inf                                        # not worth the journey
        runs = [list(r) for _, r in itertools.groupby(there, key=lambda t: order[t])]
        total -= sum(P.COST_OF_HALF_HOUR_TASK for r in runs if len(r) == 1)
        for before, after in itertools.pairwise(runs):
            total -= P.COST_PER_TASK_CHANGE
            t, harder = after[0], limited.index(order[after[0]]) < limited.index(order[before[0]])
            if not new_law[t] and harder == rising[t]:
                return -math.inf                                    # hard work not in the cool
        for t in there:
            k = order[t]
            if used[k] >= quota[k]:
                return -math.inf
            half = P.FIRST_HALF_WEIGHT if used[k] < quota[k] / 2 else P.SECOND_HALF_WEIGHT
            critical = P.CRITICAL_WEIGHT if tasks[k].critical else 1.0
            total += minutes[t, k] * half * critical - P.COST_PER_SLOT_ON_SITE
            used[k] += 1
    return total


def test_a_day_is_filled_as_well_as_the_rules_allow():
    """The day search against every possible order of tasks, on random small days."""
    rng = np.random.default_rng(5)
    kinds_of_work = (MC.HEAVY, MC.MODERATE, MC.LIGHT)
    for trial in range(90):
        kinds = int(rng.integers(1, 4))
        n = int(rng.integers(3, 10 if kinds < 3 else 8))
        quota = [int(q) for q in rng.integers(1, n + 1, kinds)]
        minutes = rng.choice([0, 7.5, 15, 22.5, 30], size=(n, kinds))
        tasks = [P.Task(str(k), kinds_of_work[k], Exposure.SUN, 1, bool(rng.random() < 0.2))
                 for k in range(kinds)]
        day = (minutes, quota, tasks, rng.normal(30, 2, n),
               [t > 0 and bool(rng.random() < 0.15) for t in range(n)],
               [t > 0 and bool(rng.random() < 0.15) for t in range(n)])
        best = max(_day_score(o, *day) for o in itertools.product(range(-1, kinds), repeat=n))
        assert _day_score(P._order_tasks(*day), *day) == pytest.approx(best), trial


def test_moving_the_shift_keeps_more_work_than_resting_at_the_usual_times(grids):
    """The product's central claim, on a full season of real weather at two sites."""
    for key in ("dubai", "riyadh"):
        plans = [P.plan_day(grids[key], d, REQUEST) for d in grids[key].days()[::6]]
        planned = sum(p.inside_h for p in plans)
        usual = sum(p.usual.inside_h for p in plans)
        assert planned > 1.3 * usual, key
        assert all(p.recovered_h > -0.5 for p in plans)


@pytest.mark.parametrize("key", [s for s in SITES if s != "manama"])
def test_heavy_work_is_not_traded_away_for_easy_hours(grids, key):
    """Light work is allowed more minutes in every hour, so counting minutes alone leaves the
    rebar undone. (Manama's summer dawns are too humid for heavy work at any hour.)"""
    grid = grids[key]
    plans = P.plan_days(grid, grid.days()[::4], replace(REQUEST, usual=SPLIT_SHIFT))
    usual, planned = (
        [sum(getattr(p.by_task[k], h) for p in plans) for k in range(len(TASKS))]
        for h in ("usual_h", "plan_h")
    )
    asked = [sum(p.by_task[k].asked_h for p in plans) for k in range(len(TASKS))]
    assert planned[0] > usual[0]                                    # heavy work gains
    assert sum(planned) > sum(usual)
    assert all(after > 0.8 * before for before, after in zip(usual, planned))
    # The task furthest from done is closer to done than it was.
    assert min(p / a for p, a in zip(planned, asked)) > min(u / a for u, a in zip(usual, asked))


@pytest.mark.parametrize("key", ["dubai", "riyadh", "doha", "kuwait_city"])
def test_a_plan_is_one_a_foreman_could_run(grids, key):
    """Hardest work in the coolest hours, one cycle for at least an hour, and nobody called in
    to stand in the shade."""
    grid = grids[key]
    days = [d for d in grid.days() if d.month in (6, 7)]
    heat = grid.load(Exposure.SUN).wbgt_c
    short = told = 0
    for plan in P.plan_days(grid, days, replace(REQUEST, usual=SPLIT_SHIFT)):
        base, (a, b, c, d) = grid.day_start(plan.day), plan.pattern
        for start, end in plan.blocks():
            block = [s for s in plan.slots if start <= s.start < end]
            assert end - start >= timedelta(hours=2)
            assert min(block[0].work_min_per_hour, block[-1].work_min_per_hour) >= 20
            first, last = (a, b) if _minutes_after(start, plan.day) < b * 30 else (c, d)
            warming = heat[base + last - 1] >= heat[base + first]
            effort = [s.task.category.met for s in block]
            assert effort == sorted(effort, reverse=warming), plan.day
            assert {s.work_min_per_hour for s in block} <= set(P.CYCLES)
            assert all(s.work_min_per_hour <= s.limit_min_per_hour for s in block)
            lines = [len(list(g)) for _, g in itertools.groupby(
                block, key=lambda s: (s.task, s.work_min_per_hour))]
            told, short = told + len(lines), short + lines.count(1)
    assert short <= 0.01 * told
    assert told <= 6 * len(days)  # the card stays short enough to read out


def test_a_critical_task_gets_the_best_hours(grids):
    days = [d for d in grids["dubai"].days() if d.month == 7]
    urgent = replace(TASKS[0], critical=True)
    before = P.plan_days(grids["dubai"], days, REQUEST)
    after = P.plan_days(grids["dubai"], days, replace(REQUEST, tasks=(urgent, *TASKS[1:])))
    assert sum(p.by_task[0].plan_h for p in after) > 1.3 * sum(p.by_task[0].plan_h for p in before)


def test_a_crew_goes_home_rather_than_stand_idle(grids):
    """1 September 2025 in Abu Dhabi: too humid for all but light work, and only at dawn."""
    tasks = tuple(replace(t, hours=h) for t, h in zip(TASKS, (3, 3, 2)))
    request = replace(REQUEST, usual=SPLIT_SHIFT, tasks=tasks)
    plan = P.plan_day(grids["abu_dhabi"], date(2025, 9, 1), request)
    assert {s.task.name for s in plan.slots} == {"Snagging"}
    assert plan.on_shift_h == plan.inside_h == 2.0


def test_one_steady_pace_rather_than_a_sprint_and_a_long_rest(grids):
    """13 June 2024 in Kuwait: the limits allow an hour of heavy work without rest, after which
    a crew would have to stop for an hour. Fifty minutes in every hour keeps more work."""
    plans = P.plan_days(
        grids["kuwait_city"], grids["kuwait_city"].days()[::4], replace(REQUEST, usual=SPLIT_SHIFT)
    )
    for plan in plans:
        rebar = [s.work_min_per_hour for s in plan.slots if s.task.name == "Rebar"]
        assert 0 not in rebar, plan.day
    [day] = [p for p in plans if p.day == date(2024, 6, 13)]
    rebar = [s for s in day.slots if s.task.name == "Rebar"]
    assert rebar[0].limit_min_per_hour == 60 and rebar[0].work_min_per_hour == 50
    assert rebar[0].eased


def test_mild_weather_changes_nothing():
    grid = _grid(tdb=20.0, sun=250.0)
    before_season = replace(REQUEST, tasks=(P.Task("Snagging", MC.LIGHT, Exposure.INDOOR, 10),))
    plan = P.plan_day(grid, date(2024, 7, 15), before_season)
    assert plan.status == "as_usual"
    assert [(a.hour, b.hour) for a, b in plan.blocks()] == [(6, 11), (12, 17)]
    assert plan.inside_h == plan.usual.scheduled_h == 10.0


@pytest.mark.parametrize("own", [
    P.ShiftPattern(6 * 60, 14 * 60 + 30, 10 * 60, 30),  # half an hour for lunch
    P.ShiftPattern(6 * 60, 14 * 60),                    # straight through
])
def test_outside_the_gulf_a_shift_that_works_stays_as_it_is(own):
    riyadh, elsewhere, day = _grid(tdb=15.0, sun=250.0), _grid(tdb=15.0, sun=250.0), date(2024, 7, 15)
    elsewhere.slots = replace(elsewhere.slots, site=replace(elsewhere.slots.site, country="ZZ"))
    ask = replace(REQUEST, usual=own, tasks=TASKS[1:])
    # In the Gulf, five hours is the longest without an hour's break.
    assert max(end - start for start, end in P.plan_day(riyadh, day, ask).blocks()) <= timedelta(hours=5)
    plan = P.plan_day(elsewhere, day, ask)
    assert plan.status == "as_usual"
    assert [s.start.hour * 60 + s.start.minute for s in plan.slots] == [30 * s for s in own.slot_offsets()]


@pytest.mark.parametrize("own", [
    P.ShiftPattern(6 * 60, 10 * 60 + 30, 8 * 60, 30),  # half a day with half an hour's break
    P.ShiftPattern(5 * 60, 18 * 60, 11 * 60, 60),      # twelve hours in two halves of six
    P.ShiftPattern(6 * 60, 13 * 60, 7 * 60, 60),       # an hour's work before the break
])
def test_a_shift_with_enough_break_stays_as_it_is_in_the_gulf_too(own):
    before_ban = _grid(tdb=15.0, sun=250.0, month=3)
    plan = P.plan_day(before_ban, date(2024, 3, 15), replace(REQUEST, usual=own, tasks=TASKS[1:]))
    assert plan.status == "as_usual"
    assert [s.start.hour * 60 + s.start.minute for s in plan.slots] == [30 * s for s in own.slot_offsets()]


def test_impossible_heat_is_reported_as_too_hot():
    plan = P.plan_day(_grid(tdb=49.0, rh=35.0, sun=1000.0), date(2024, 7, 15), REQUEST)
    assert plan.status == "too_hot"
    assert plan.inside_h == 0.0
    assert plan.slots == ()


# --- the usual shift, new arrivals, rest between shifts --------------------------


def test_usual_shift_hours_add_up(grids):
    for day in grids["dubai"].days()[::13]:
        usual = P.plan_day(grids["dubai"], day, REQUEST).usual
        assert usual.scheduled_h == 10.0
        assert usual.banned_h + usual.inside_h + usual.over_h == pytest.approx(10.0)
        assert usual.inside_h <= usual.reordered_h <= 10.0


def test_the_gain_is_split_into_task_order_and_moved_hours(grids):
    """Reordering tasks is free. It must not be credited to moving the shift."""
    plans = [P.plan_day(grids["dubai"], d, REQUEST) for d in grids["dubai"].days()[::12]]
    usual, reordered, planned = (
        sum(pick(p) for p in plans)
        for pick in (lambda p: p.usual.inside_h, lambda p: p.usual.reordered_h, lambda p: p.inside_h)
    )
    assert usual < reordered < planned
    same_hours = P.plan_day(
        _grid(tdb=20.0), date(2024, 7, 15),
        replace(REQUEST, tasks=(P.Task("Snagging", MC.LIGHT, Exposure.INDOOR, 10),)),
    )
    assert same_hours.pattern == P._shape_of(DAY_SHIFT.slot_offsets())
    assert same_hours.usual.reordered_h == same_hours.inside_h


def test_hours_are_reported_task_by_task(grids):
    """A plan that gained hours by dropping the hard work has to show it."""
    for day in grids["dubai"].days()[::23]:
        plan = P.plan_day(grids["dubai"], day, REQUEST)
        assert [t.task for t in plan.by_task] == list(TASKS)
        assert sum(t.asked_h for t in plan.by_task) == pytest.approx(plan.usual.scheduled_h)
        assert sum(t.usual_h for t in plan.by_task) == pytest.approx(plan.usual.inside_h)
        assert sum(t.plan_h for t in plan.by_task) == pytest.approx(plan.inside_h)


def test_every_kind_of_work_gains_over_a_season(grids):
    """The gain is not light work replacing heavy work."""
    plans = P.plan_days(grids["dubai"], grids["dubai"].days()[:45], REQUEST)
    for k, task in enumerate(TASKS):
        usual, planned = (sum(getattr(p.by_task[k], x) for p in plans) for x in ("usual_h", "plan_h"))
        assert planned > 1.2 * usual, task.name


def test_reclaimable_hours_are_analysis_and_stay_out_of_the_plan(grids):
    """Riyadh in June: science would allow some banned hours. The plan still must not."""
    grid = grids["riyadh"]
    plans = [P.plan_day(grid, d, REQUEST) for d in grid.days() if d.month == 9]
    assert any(p.reclaimable_h > 0 for p in plans)
    for plan in plans:
        for s in plan.slots:
            assert not calendar_ban.is_block_banned("SA", s.start, 30)


def _warm(days=2) -> P.HeatGrid:
    """A full hour of light work for everybody, and close enough to the limit of new arrivals to count as heat."""
    return _grid(tdb=32.0, rh=55.0, sun=0.0, days=days)


@pytest.mark.parametrize(("day_number", "share"), [(0, 0.2), (1, 0.4), (2, 0.6), (3, 0.8), (4, 1.0)])
def test_new_arrivals_follow_the_niosh_ramp(day_number, share):
    grid = _warm()
    crew = P.Crew(50, 5, day_number)
    plan = P.plan_day(grid, date(2024, 7, 16), replace(REQUEST, crew=crew))
    exposed = sum(s.new_arrival_min_per_hour > 0 for s in plan.slots)
    assert exposed <= share * len(plan.slots) + 1e-9
    assert exposed >= share * len(plan.slots) - 1


def _hours_in_heat(plans) -> list[float]:
    return [sum(s.new_arrival_min_per_hour > 0 for s in p.slots) / 2 for p in plans]


def test_new_arrivals_move_up_a_step_on_every_day_of_the_plan():
    grid = _warm(days=6)
    # Ten hours a day: 20% is two.
    for starts, hours in ((-1, [0, 2, 4, 6, 8]), (0, [2, 4, 6, 8, 10]), (3, [8, 10, 10, 10, 10])):
        request = replace(REQUEST, crew=P.Crew(50, 5, starts))
        assert _hours_in_heat(P.plan_days(grid, grid.days()[:5], request)) == hours


def test_a_gap_in_the_weather_does_not_stop_the_count():
    grid = _warm(days=6)
    days = grid.days()
    assert _hours_in_heat(P.plan_days(grid, [days[0], days[2]], REQUEST)) == [2, 6]


def test_a_cool_day_needs_no_limits_for_new_arrivals():
    """Only heat calls for a ramp. A forecast close to their limit still counts as heat."""
    limit = worktables.highest_wbgt(60, MC.HEAVY, acclimatized=False)
    for tdb, cool in ((24.0, True), (28.0, False)):
        grid = _grid(tdb=tdb, rh=50.0, sun=100.0)
        plan = P.plan_day(grid, date(2024, 7, 16), REQUEST)
        hottest = max(s.wbgt_c for s in plan.slots if s.task.category is MC.HEAVY)
        assert cool == (hottest <= limit - P.CLEARLY_COOL_C) and hottest < limit
        assert plan.new_arrivals_as_crew is cool
        assert bool(plan.new_arrival_blocks()) is not cool


def test_a_day_that_is_cool_for_their_own_task_has_no_share_to_count():
    """Too warm for the crew's heavy work without rest, and well under the limit for light work by people new to the heat."""
    slots = _grid(tdb=28.0, rh=50.0, sun=100.0).slots
    day = date(2024, 7, 16)
    for over_c, all_shift in ((0.0, True), (2.0, True), (4.0, False)):
        for grid in (P.HeatGrid(slots, clothing_c=over_c), P.HeatGrid(slots, meter_offset_c=over_c)):
            plan = P.plan_day(grid, day, REQUEST)
            theirs = [s.new_arrival_min_per_hour for s in plan.slots]
            assert not plan.new_arrivals_as_crew and plan.new_arrival_task.name == "Snagging"
            # Warmer, they could still work whole hours, but it is time in the heat.
            assert sum(m == 60 for m in theirs) == (len(theirs) if all_shift else 0.2 * len(theirs)), over_c
    tomorrow = P.plan_day(P.HeatGrid(slots), day, replace(REQUEST, crew=P.Crew(50, 5, -1)))
    assert not tomorrow.new_arrival_blocks()


def test_a_cool_day_in_coveralls_is_not_cool():
    """Two layers add 3 degC to what the body has to deal with, for people who are new to the heat as well."""
    slots = _grid(tdb=24.0, rh=50.0, sun=100.0).slots
    for clothing_c, cool in ((0.0, True), (3.0, False)):
        plan = P.plan_day(P.HeatGrid(slots, clothing_c=clothing_c), date(2024, 7, 16), REQUEST)
        assert plan.new_arrivals_as_crew is cool


def test_new_arrivals_get_the_lightest_outdoor_task_and_no_hidden_extra(grids):
    plan = P.plan_day(grids["dubai"], date(2025, 5, 20), REQUEST)
    assert plan.new_arrival_task.name == "Snagging"
    nobody = P.plan_day(grids["dubai"], date(2025, 5, 20), replace(REQUEST, crew=P.Crew(50)))
    assert nobody.new_arrival_task is None
    assert not any(s.new_arrival_min_per_hour for s in nobody.slots)


@pytest.mark.parametrize("key", ("riyadh", "dubai"))
def test_nobody_new_to_the_heat_is_planned_more_work_than_the_crew_on_the_same_task(grids, key):
    heavy = replace(REQUEST, tasks=TASKS[:1], crew=P.Crew(50, 10, 3))
    for day in grids[key].days(30 * 60)[::12]:
        slots = P.plan_day(grids[key], day, heavy).slots
        assert all(s.new_arrival_min_per_hour <= s.work_min_per_hour for s in slots), day


def test_first_day_share_never_rounds_up_on_a_short_shift():
    slots = list(range(8))  # a four-hour shift: 20% is 48 minutes, so one half hour
    minutes = P.new_arrival_minutes(_warm(), slots, TASKS[2], 0)
    assert sum(m > 0 for m in minutes) == 1


@pytest.mark.parametrize("key", ["dubai", "riyadh"])
def test_every_day_of_a_period_keeps_the_same_hours(grids, key):
    """Crews and buses need one routine. Only breaks and task order follow the weather."""
    grid = grids[key]
    days = [d for d in grid.days() if d.month == 7][:7]
    plans = P.plan_days(grid, days, REQUEST)
    assert len({p.pattern for p in plans}) == 1
    a, b, c, d = plans[0].pattern
    for plan in plans:
        for start, end in plan.blocks():
            first, last = _minutes_after(start, plan.day) // 30, _minutes_after(end, plan.day) // 30
            assert (a <= first < last <= b) or (c <= first < last <= d)


@pytest.mark.parametrize("key", SITES)
def test_the_hours_announced_are_hours_someone_works(grids, key):
    """A shift "to 08:30" is wrong when the crew is sent home at 08:00 every day."""
    grid = grids[key]
    for month in (5, 6, 7, 8, 9):
        days = [d for d in grid.days() if d.month == month][:4]
        plans = P.plan_days(grid, days, REQUEST) if days else []
        used = {_minutes_after(s.start, p.day) // 30 for p in plans for s in p.slots}
        if not used:
            assert all(p.pattern is None for p in plans)
            continue
        a, b, c, d = plans[0].pattern
        assert {a, b - 1, d - 1} <= used and (c == d or c in used)


def test_nobody_is_kept_on_site_for_hours_with_no_work(grids):
    """In a Dubai July the afternoon is worth nothing, so the shift is a morning only."""
    grid = grids["dubai"]
    plans = P.plan_days(grid, [d for d in grid.days() if d.month == 7], REQUEST)
    a, b, c, d = plans[0].pattern
    assert b == c == d and (a, d) == (8, 18)  # 04:00 to 09:00
    assert (b - a) / 2 < plans[0].usual.scheduled_h


@pytest.mark.parametrize("key", SITES)
@pytest.mark.parametrize("split_ok", [True, False])
def test_the_crew_is_not_called_in_during_the_ban(grids, key, split_ok):
    """The hours on site must respect the ban, not only the work inside them."""
    grid, rule = grids[key], calendar_ban.GCC_BANS[get_site(key).country]
    opens, closes = (t.hour * 2 + t.minute // 30 for t in (rule.daily_start, rule.daily_end))
    request = replace(REQUEST, limits=P.Limits(5 * 60, 19 * 60, split_ok))
    days = [d for d in grid.days() if d.month == 7][:5]
    a, b, c, d = P.plan_days(grid, days, request)[0].pattern
    assert b <= opens or a >= closes
    assert c == d or c >= closes or d <= opens


def test_a_ban_starting_mid_period_shapes_the_whole_period(grids):
    """One routine for 13-16 June has to be lawful on the 15th as well."""
    days = [date(2025, 6, d) for d in (13, 14, 15, 16)]
    a, b, c, d = P.plan_days(grids["dubai"], days, REQUEST)[0].pattern
    assert b <= 25 and (c == d or c >= 30)


def test_no_lawful_hours_within_the_limits_means_no_shift(grids):
    only_the_ban = replace(REQUEST, limits=P.Limits(12 * 60 + 30, 15 * 60))
    noon_to_three = replace(only_the_ban, usual=P.ShiftPattern(12 * 60, 15 * 60))
    plan = P.plan_day(grids["dubai"], date(2025, 7, 10), noon_to_three)
    assert (plan.status, plan.slots, plan.pattern) == ("too_hot", (), None)
    assert plan.usual.banned_h == 2.5


def test_shifts_are_at_least_ten_hours_apart(grids):
    grid = grids["dubai"]
    night = replace(REQUEST, limits=P.Limits(4 * 60, 28 * 60, True))
    plans = P.plan_days(grid, [date(2025, 7, 10) + timedelta(days=i) for i in range(6)], night)
    for before, after in itertools.pairwise(plans):
        if before.slots and after.slots:
            finish = before.slots[-1].start + timedelta(minutes=30)
            assert after.slots[0].start - finish >= timedelta(hours=10)


def test_sweat_limit_restarts_after_a_long_break():
    grid = _grid()
    per_slot = [0.5] * 8
    together = list(range(20, 28))
    apart = list(range(20, 24)) + list(range(28, 32))   # two hours off in the middle
    assert P._sweat_limit_time(grid, together, per_slot, 3.0) == grid.slots.starts[26]
    assert P._sweat_limit_time(grid, apart, per_slot, 3.0) is None


# --- levers and small helpers --------------------------------------------------


def test_levers_only_offer_real_gains(grids):
    grid = grids["dubai"]
    days = [date(2025, 7, 10), date(2025, 7, 11)]
    fixed = replace(REQUEST, limits=P.Limits(6 * 60, 17 * 60))
    found = P.levers(grid, days, fixed)
    assert found and [x.gain_h for x in found] == sorted((x.gain_h for x in found), reverse=True)
    assert all(x.gain_h >= 0.25 for x in found)
    assert {"start_earlier", "night_work"} & {x.id for x in found}
    assert P.levers(grid, [], fixed) == []

    def average(request):
        return sum(p.inside_h for p in P.plan_days(grid, days, request)) / len(days)

    for lever in found:  # applying what the lever says must give what it promised
        assert average(lever.request) - average(fixed) == pytest.approx(lever.gain_h)


def test_slots_are_shared_out_in_proportion():
    assert P.task_slots(TASKS, 20) == [8, 8, 4]
    assert sum(P.task_slots(TASKS, 7)) == 7
    with pytest.raises(ValueError):
        P.task_slots([P.Task("x", MC.LIGHT, Exposure.SUN, 0)], 4)


def test_idle_edges_and_short_calls_are_dropped_but_idle_middles_are_kept():
    slots = [10, 11, 12, 13, 14, 20, 21, 22]
    assert P._worth_keeping(slots, [15, 30, 0, 15, 30, 60, 45, 60], 4) == [1, 2, 3, 4]
    assert P._worth_keeping(slots, [15, 30, 0, 15, 30, 60, 45, 60], 3) == [1, 2, 3, 4, 5, 6, 7]
    assert P._worth_keeping(slots, [0] * 8, 4) == []


def test_each_part_of_a_stretch_keeps_one_cycle_for_an_hour():
    def told(*allowed):
        return [(len(part), cycle) for part, cycle in P._steady_parts(allowed, range(len(allowed)))]

    assert told(45, 45, 45, 45) == [(4, 45)]
    assert told(60, 45, 45, 30) == [(2, 45), (2, 30)]
    assert told(60, 60, 60, 45, 45) == [(2, 60), (3, 45)]
    assert told(30) == [(1, 30)]
    assert told(55, 35) == [(2, 30)]  # only cycles a crew can be told


def test_shift_shape_reads_the_break():
    assert P._shape_of(DAY_SHIFT.slot_offsets()) == (12, 22, 24, 34)
    assert P._shape_of([4, 5, 6]) == (4, 7, 7, 7)
