"""The live board's signals, checked against the law, the limits and the plan they come from."""
from __future__ import annotations

import math
from dataclasses import replace
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from heatguard import board, calendar_ban, hydration, planner
from heatguard.board import OFF, REST, STOP, WORK
from heatguard.planner import HeatGrid, ShiftPattern, Task
from heatguard.sites import get_site
from heatguard.slots import build_slots
from heatguard.types import Exposure, MetabolicCategory, Weather
from heatguard.weather.live import LIVE

HEAVY = Task("Rebar", MetabolicCategory.HEAVY, Exposure.SUN, 3)
MODERATE = Task("Blockwork", MetabolicCategory.MODERATE, Exposure.SUN, 3)
LIGHT = Task("Snagging", MetabolicCategory.LIGHT, Exposure.SUN, 2)
INSIDE = Task("Fit-out", MetabolicCategory.LIGHT, Exposure.INDOOR, 2)
TASKS = (HEAVY, MODERATE, LIGHT)

STRAIGHT = ShiftPattern(6 * 60, 17 * 60, 12 * 60, 60)
SPLIT = ShiftPattern(6 * 60, 18 * 60, 11 * 60, 4 * 60)
NIGHT = ShiftPattern(20 * 60, 29 * 60, 24 * 60, 60)
SHIFTS = (STRAIGHT, SPLIT, NIGHT)
CITIES = ("riyadh", "dubai", "abu_dhabi", "doha", "kuwait_city", "muscat", "manama")


def at(hour: int, minute: int = 0) -> int:
    return hour * 60 + minute


@pytest.fixture(scope="module")
def grids():
    held = {}

    def grid(key: str) -> HeatGrid:
        if key not in held:
            site = get_site(key)
            held[key] = HeatGrid(build_slots(LIVE.last_summer(site).samples, site))
        return held[key]

    return grid


def made(tdb=24.0, rh=30.0, sun=300.0, site="riyadh", month=7, wind=3.0, day=6, missing=()) -> HeatGrid:
    """A day and a half of the same weather, hour after hour."""
    place = get_site(site)
    start = datetime(2026, month, day, tzinfo=ZoneInfo(place.tz))
    rows = [
        Weather(start + timedelta(hours=h), math.nan if h in missing else tdb, rh, wind,
                sun if 6 <= h % 24 <= 18 else 0, sun * 0.7 if 6 <= h % 24 <= 18 else 0, 10, 1000)
        for h in range(32)
    ]
    return HeatGrid(build_slots(rows, place))


def minutes(lane: board.Lane) -> list[tuple[str, str]]:
    """Every minute of the day as (signal, reason)."""
    out = []
    for x in lane.stretches:
        assert x.start_min == len(out) and x.end_min > x.start_min, "no gaps and no overlaps"
        out += [(x.signal, x.reason)] * (x.end_min - x.start_min)
    assert len(out) == board.HORIZON_MIN
    return out


def one(grid: HeatGrid, task: Task, shift=STRAIGHT, **new) -> board.Lane:
    return board.lanes(grid, grid.slots.starts[0].date(), shift, [task], **new)[-1]


@pytest.fixture(scope="module")
def boards(grids):
    """Every tenth day of last summer in a city, for three kinds of shift: (grid, day, lanes)."""
    held = {}

    def of(key: str):
        if key not in held:
            grid = grids(key)
            held[key] = [
                (grid, day, board.lanes(grid, day, shift, TASKS, new_arrival_day=1))
                for day in grid.days(30 * 60)[::10] for shift in SHIFTS
            ]
        return held[key]

    return of


# --- the law ----------------------------------------------------------------------


@pytest.mark.parametrize("key", CITIES)
def test_no_minute_of_outdoor_work_is_ever_inside_a_ban(boards, key):
    country, banned, seen = get_site(key).country, {}, 0
    for grid, day, lanes in boards(key):
        if day not in banned:
            midnight = datetime.combine(day, datetime.min.time())
            heat = grid.load(Exposure.SUN).wbgt_c[grid.day_start(day):]
            banned[day] = [
                m for m in range(board.HORIZON_MIN)
                if calendar_ban.ban_overlap(country, midnight + timedelta(minutes=m), 1, float(heat[m // 30]))
            ]
        for lane in lanes:
            signals = minutes(lane)
            during = [signals[m][0] for m in banned[day]]
            assert set(during) <= {STOP, OFF}, (key, day)
            seen += during.count(STOP)
    assert seen


@pytest.mark.parametrize("site, month, first, last", [
    ("dubai", 7, at(12, 30), at(15)), ("riyadh", 7, at(12), at(15)), ("muscat", 7, at(12, 30), at(15, 30)),
    ("kuwait_city", 7, at(11), at(16)), ("manama", 7, at(12), at(16)), ("doha", 7, at(10), at(15, 30)),
])
def test_in_mild_weather_work_stops_for_the_ban_to_the_minute(site, month, first, last):
    shift = ShiftPattern(at(6), at(18))
    day = minutes(one(made(tdb=22, sun=100, site=site, month=month), LIGHT, shift))
    assert day[first - 1][0] == WORK and day[last][0] == WORK
    assert set(day[first:last]) == {(STOP, "ban")}


def test_the_ban_shows_even_while_the_crew_is_on_its_break():
    day = minutes(one(made(tdb=22, sun=100, site="dubai"), LIGHT, SPLIT))
    assert day[at(12)] == (REST, "break") and day[at(13)] == (STOP, "ban") and day[at(15)][0] == WORK


def test_indoor_work_goes_on_during_a_ban():
    day = minutes(one(made(tdb=22, site="dubai"), INSIDE, ShiftPattern(at(6), at(18))))
    assert day[at(13)][0] == WORK


def test_qatars_heat_limit_stops_work_outside_the_banned_hours():
    """32.1 degC WBGT is the law at any time of day, and in any month."""
    grid = made(tdb=36, rh=70, site="doha", month=5)
    assert grid.load(Exposure.SUN).wbgt_c[16] > 32.1
    day = minutes(one(grid, LIGHT, ShiftPattern(at(6), at(18))))
    assert day[at(8)] == (STOP, "ban_heat")


def test_qatars_heat_limit_is_judged_where_the_crew_works():
    """A walled yard can be above 32.1 degC while open sun is still below it."""
    base = made(tdb=34, rh=55, site="doha", month=5)
    open_sun, yard = (base.load(place).wbgt_c for place in (Exposure.SUN, Exposure.SUN_CALM))
    assert yard[16] > open_sun[16]
    grid = HeatGrid(base.slots, meter_offset_c=32.1 - (open_sun + yard) / 2)
    shift = ShiftPattern(at(7), at(17))
    assert minutes(one(grid, replace(LIGHT, exposure=Exposure.SUN_CALM), shift))[at(8)] == (STOP, "ban_heat")
    assert minutes(one(grid, LIGHT, shift))[at(8)][0] == WORK


def test_a_reading_above_qatars_limit_stops_outdoor_work_at_that_moment():
    """Wherever outdoors it was read, and whatever we say about open sun."""
    shift, read = ShiftPattern(at(6), at(18)), np.full(64, np.nan)
    read[16] = 32.2
    for site, signal in (("doha", (STOP, "ban_heat")), ("dubai", (WORK, ""))):
        slots = made(tdb=28, rh=40, site=site, month=5).slots
        grid = HeatGrid(slots, read_c=read[:len(slots)])
        day = minutes(one(grid, LIGHT, shift))
        assert day[at(8)] == signal and day[at(7)][0] == day[at(9)][0] == WORK
        assert minutes(one(grid, INSIDE, shift))[at(8)][0] == WORK


# --- the limits ----------------------------------------------------------------------


@pytest.mark.parametrize("key", CITIES)
def test_the_board_never_gives_an_hour_more_work_than_the_plans_engine_allows(boards, key):
    for grid, day, lanes in boards(key):
        base = grid.day_start(day)
        for lane in lanes:
            worked = [signal == WORK for signal, _ in minutes(lane)]
            allowed = grid.lawful(lane.task, new_arrival=lane.new_arrivals)
            for s, pace in enumerate(lane.pace):
                done = sum(worked[s * 30:s * 30 + 30])
                if pace is None:
                    assert done == 0
                else:
                    assert done <= pace <= allowed[base + s]


def test_an_hour_is_one_stretch_of_work_and_one_rest():
    grid = made(tdb=33, rh=35, sun=700)
    lane = one(grid, HEAVY, ShiftPattern(at(6), at(12)))
    day = minutes(lane)
    for hour in range(7, 12):
        pace = lane.pace[hour * 2]
        assert 0 < pace < 60
        assert [s for s, _ in day[at(hour):at(hour) + 60]] == [WORK] * pace + [REST] * (60 - pace)


def more_than_allowed(lane: board.Lane, start: int, end: int) -> list[int]:
    """Where an hour of the shift holds more work than any limit in it."""
    work = np.array([signal == WORK for signal, _ in minutes(lane)])
    done = np.concatenate([[0], np.cumsum(work)])
    most = np.array([lane.pace[m // 30] or 0 for m in range(board.HORIZON_MIN)])
    return [m for m in range(start, end - 59) if done[m + 60] - done[m] > most[m:m + 60].max()]


@pytest.mark.parametrize("key", CITIES)
def test_no_hour_holds_more_work_than_its_limits_wherever_it_is_counted_from(boards, key):
    """Also across a break, a ban or a stop, where a fresh hour would let the crew work again too soon."""
    for _, day, lanes in boards(key):
        for lane in lanes:
            on = [x for x in lane.stretches if x.signal != OFF]
            assert not more_than_allowed(lane, on[0].start_min, on[-1].end_min), (key, day, lane.task.name)


def test_an_hour_goes_on_through_a_break_and_a_stop():
    """45 minutes an hour. The hour that began at 07:25 is over at 08:25, whatever came in between."""
    grid = made(tdb=30, rh=35, sun=500)
    lane = one(grid, HEAVY, ShiftPattern(at(7, 25), at(11), at(7, 30), 30))
    assert {lane.pace[s] for s in range(16, 22)} == {45}
    wanted = [(at(7, 25), WORK), (at(7, 30), REST), (at(8), WORK), (at(8, 10), REST), (at(8, 25), WORK), (at(9, 10), REST)]
    assert [(x.start_min, x.signal) for x in lane.stretches[1:7]] == wanted
    heat = np.zeros(len(grid.slots))
    heat[15] = 12  # the same with half an hour that is far too hot, in the hour from 07:20
    lane = one(HeatGrid(grid.slots, meter_offset_c=heat), HEAVY, ShiftPattern(at(6, 20), at(11)))
    wanted = [(at(7, 20), WORK), (at(7, 30), STOP), (at(8), WORK), (at(8, 5), REST), (at(8, 20), WORK), (at(9, 5), REST)]
    assert [(x.start_min, x.signal) for x in lane.stretches[3:9]] == wanted


def test_half_an_hour_between_two_stops_is_too_short_to_start():
    grid = made(tdb=33, rh=35, sun=700, month=5)
    heat = np.zeros(len(grid.slots))
    heat[16:18] = heat[19:22] = 12  # 08:00 to 09:00 and 09:30 to 11:00 are far too hot
    lane = one(HeatGrid(grid.slots, meter_offset_c=heat), HEAVY, ShiftPattern(at(6), at(12)))
    day = minutes(lane)
    assert set(day[at(8):at(9)]) == set(day[at(9, 30):at(11)]) == {(STOP, "heat")}
    assert set(day[at(9):at(9, 30)]) == {(STOP, "short")} and day[at(11)][0] == WORK


def test_work_begins_again_when_a_ban_ends_with_a_full_stretch():
    grid = made(tdb=33, rh=35, sun=700, site="muscat")
    day = minutes(one(grid, HEAVY, ShiftPattern(at(6), at(18))))
    start = at(15, 30)
    pace = one(grid, HEAVY, ShiftPattern(at(6), at(18))).pace[start // 30]
    assert day[start - 1] == (STOP, "ban") and [s for s, _ in day[start:start + 60]].count(WORK) == pace
    assert day[start][0] == WORK


def test_too_hot_is_a_stop_and_says_so():
    day = minutes(one(made(tdb=46, rh=45, sun=900, month=5), HEAVY))
    assert set(day[at(9):at(12)]) == {(STOP, "heat")}


@pytest.mark.parametrize("key", CITIES)
def test_nobody_is_called_out_for_half_an_hour_between_two_stops(boards, key):
    for _, day, lanes in boards(key):
        for lane in lanes[:-1]:
            alone = [
                (a, b, c) for a, b, c in zip(lane.stretches, lane.stretches[1:], lane.stretches[2:])
                if a.signal == c.signal == STOP and b.signal == WORK and b.end_min - b.start_min <= 30
                and "heat" in (a.reason, c.reason)
            ]
            assert not alone, (key, day)


def test_no_weather_is_never_permission_to_work():
    lane = one(made(missing=(8, 9)), LIGHT, ShiftPattern(at(6), at(12)))
    day = minutes(lane)
    assert day[at(8, 30)] == (STOP, "no_weather") and day[at(6, 30)][0] == WORK and day[at(11)][0] == WORK
    nothing = one(made(missing=range(32)), LIGHT, new_arrival_day=0)
    assert {x for x in minutes(nothing)} <= {(STOP, "no_weather"), (OFF, ""), (REST, "break"), (STOP, "ban")}


def test_the_board_and_the_plan_agree_on_a_day_of_one_task(grids):
    """The same shift and the same work: the board may stop for a lone half hour, never work for longer."""
    grid = grids("riyadh")
    for day in grid.days(30 * 60)[::10]:
        lane = board.lanes(grid, day, SPLIT, [HEAVY])[0]
        request = planner.PlanRequest(SPLIT, planner.Limits(SPLIT.start_min, SPLIT.end_min, True), (HEAVY,))
        plan = planner.plan_days(grid, [day], request)[0]
        for slot in plan.slots:
            s = (slot.start.replace(tzinfo=None) - datetime.combine(day, datetime.min.time())) // timedelta(minutes=30)
            if lane.pace[s]:
                assert abs(lane.pace[s] - slot.work_min_per_hour) <= 15


# --- drinking -----------------------------------------------------------------------------


def test_in_the_heat_there_is_a_drink_every_twenty_minutes_of_work():
    lane = one(made(tdb=30, rh=35, sun=500), HEAVY, ShiftPattern(at(6), at(12)))
    day = minutes(lane)
    drinks = [m for m in lane.drinks if m >= at(7)]
    assert drinks == [m for m in range(at(7) + 18, at(12), 20) if day[m][0] == WORK]
    assert len(drinks) >= 5 and any(day[m][0] == REST for m in range(at(7) + 18, at(12), 20))
    assert 200 <= lane.drink_ml <= 450


def test_in_cool_weather_one_drink_an_hour_is_enough():
    lane = one(made(tdb=18, sun=50, month=1), LIGHT, ShiftPattern(at(6), at(12)))
    assert lane.drinks == tuple(at(h, 58) for h in range(6, 12)) and lane.drink_ml == 250


@pytest.mark.parametrize("key", CITIES)
def test_a_drink_is_never_called_during_a_stop_a_break_or_off_shift(boards, key):
    for _, _, lanes in boards(key):
        for lane in lanes:
            signals = minutes(lane)
            for m in lane.drinks:
                assert set(signals[m:m + board.DRINK_MINUTES]) <= {(WORK, ""), (REST, "cycle")}
            assert all(b - a >= 20 for a, b in zip(lane.drinks, lane.drinks[1:]))


# --- hours ---------------------------------------------------------------------------------


def test_a_shift_that_starts_late_counts_its_hours_from_then():
    grid = made(tdb=33, rh=35, sun=700)
    lane = one(grid, MODERATE, ShiftPattern(at(7, 7), at(12)))
    day, pace = minutes(lane), lane.pace[15]
    assert day[at(7, 6)] == (OFF, "") and day[at(7, 7)][0] == WORK
    assert day[at(7, 7) + pace - 1][0] == WORK and day[at(7, 7) + pace] == (REST, "cycle")
    assert day[at(8, 7)][0] == WORK
    assert lane.drinks[0] == at(7, 25)


def test_a_night_shift_runs_past_midnight():
    lane = one(made(tdb=24, sun=0), LIGHT, NIGHT)
    day = minutes(lane)
    assert day[at(23, 30)][0] == WORK and day[at(24, 30)] == (REST, "break")
    assert day[at(25)][0] == WORK and day[at(29)] == (OFF, "")


# --- new arrivals -----------------------------------------------------------------------------

def warm() -> HeatGrid:
    """Steady work for people used to the heat, and for new ones no more than their hours allow."""
    return made(tdb=32, rh=60, sun=0, month=5)


@pytest.mark.parametrize("day_number, hours", [(0, 2), (1, 4), (2, 6), (3, 8), (4, 10)])
def test_new_arrivals_get_a_fifth_more_each_day(day_number, hours):
    lane = one(warm(), LIGHT, ShiftPattern(at(6), at(16)), new_arrival_day=day_number)
    assert lane.new_arrivals
    assert sum(1 for p in lane.pace if p) == hours * 2
    if day_number < 4:
        assert (STOP, "new") in minutes(lane)


@pytest.mark.parametrize("key", ("riyadh", "dubai", "doha"))
def test_nobody_new_to_the_heat_works_more_than_the_crew_on_the_same_task(grids, key):
    """Heavy work builds up body heat, and the crew then rests for longer than the table asks."""
    grid, seen = grids(key), 0
    for day in grid.days(30 * 60)[::10]:
        crew, new = board.lanes(grid, day, ShiftPattern(at(5), at(14)), [HEAVY], new_arrival_day=3)
        for theirs, most in zip(new.pace, crew.pace):
            if theirs:
                assert theirs <= most, day
                seen += 1
    assert seen


def test_new_arrivals_keep_the_hours_they_started_whatever_the_forecast_says_later():
    grid = warm()
    day = grid.slots.starts[0].date()
    later = board.lanes(grid, day, STRAIGHT, [LIGHT], new_arrival_day=0, new_arrivals_from=at(9))[-1]
    assert [i * 30 for i, p in enumerate(later.pace) if p][0] == at(9)


def test_the_hours_new_arrivals_have_begun_run_out_even_when_the_shift_is_moved():
    """Three fifths of the shift on their third day, counted from 09:00 when they began."""
    grid = warm()
    day = grid.slots.starts[0].date()
    for start, until in ((at(6), at(15, 30)), (at(10), at(13)), (at(13), at(13))):
        lane = board.lanes(
            grid, day, ShiftPattern(start, at(17)), [LIGHT], new_arrival_day=2, new_arrivals_from=at(9),
        )[-1]
        signals = minutes(lane)
        assert {signal for signal, _ in signals[max(start, at(9)):until]} <= {WORK}
        assert set(signals[until:at(17)]) == {(STOP, "new")}


def test_new_arrivals_who_have_yet_to_begin_are_told_to_start_later():
    grid = warm()
    heat = np.zeros(len(grid.slots))
    heat[:18] = 2  # the best hours of the shift come after 09:00
    day = minutes(one(HeatGrid(grid.slots, meter_offset_c=heat), LIGHT, ShiftPattern(at(6), at(14)), new_arrival_day=0))
    assert set(day[at(6):at(9)]) == {(STOP, "later")}
    assert set(day[at(9):at(10, 30)]) == {(WORK, "")}
    assert set(day[at(10, 30):at(14)]) == {(STOP, "new")}


@pytest.mark.parametrize("key", CITIES)
def test_new_arrivals_rest_and_stop_whenever_the_crew_on_their_task_does(grids, key):
    grid = grids(key)
    for day in grid.days(30 * 60)[::14]:
        for shift, since in ((STRAIGHT, None), (ShiftPattern(at(5, 10), at(14, 20)), at(7, 25))):
            crew, *new = board.lanes(grid, day, shift, [MODERATE], new_arrival_day=2, new_arrivals_from=since)
            for lane in new:
                theirs, rest = minutes(crew), minutes(lane)
                assert all(theirs[m][0] == WORK for m, (signal, _) in enumerate(rest) if signal == WORK), (key, day)
                begun = next((m for m, (signal, _) in enumerate(rest) if signal == WORK), None)
                assert all(signal != REST or reason == "break" for signal, reason in rest[:begun])


def test_new_arrivals_who_join_halfway_through_an_hour_keep_to_the_crews_limits_in_it():
    """The crew's hour from 08:12 began in heat that allows 30 minutes of it. By 09:00 it is cooler."""
    grid = warm()
    heat = np.zeros(len(grid.slots))
    heat[16:18] = 3.5
    grid = HeatGrid(grid.slots, meter_offset_c=heat)
    crew, new = board.lanes(
        grid, grid.slots.starts[0].date(), ShiftPattern(at(6, 12), at(14)), [LIGHT],
        new_arrival_day=1, new_arrivals_from=at(9),
    )
    assert crew.pace[16:19] == (30, 30, 60) and new.pace[16:19] == (0, 0, 60)
    assert set(minutes(crew)[at(8, 42):at(9, 12)]) == {(REST, "cycle")}
    assert set(minutes(new)[at(9):at(9, 12)]) == {(STOP, "later")}
    assert minutes(crew)[at(9, 12)] == minutes(new)[at(9, 12)] == (WORK, "")


def test_a_crew_that_asks_again_a_minute_later_gets_the_same_hours():
    """Among hours that are as good as each other, new arrivals get those that begin with work."""
    grid = made(tdb=33, rh=35, sun=700, month=5)
    day = grid.slots.starts[0].date()
    shift = ShiftPattern(at(6, 10), at(14))
    first = board.lanes(grid, day, shift, [MODERATE], new_arrival_day=1)[-1]
    began = next(x.start_min for x in first.stretches if x.signal == WORK)
    again = board.lanes(grid, day, shift, [MODERATE], new_arrival_day=1, new_arrivals_from=began)[-1]
    assert again == first


def test_new_arrivals_who_start_tomorrow_are_kept_out_today():
    lane = one(warm(), LIGHT, new_arrival_day=-1)
    assert lane.new_arrivals and not any(lane.pace)


def test_on_a_cool_day_new_arrivals_need_no_lane_of_their_own():
    grid = made(tdb=15, sun=50, month=1)
    assert [x.new_arrivals for x in board.lanes(grid, grid.slots.starts[0].date(), STRAIGHT, [LIGHT], new_arrival_day=0)] == [False]


def test_new_arrivals_work_all_day_on_a_light_task_that_is_cool_for_them():
    """The crew's heavy work needs rest. The lane is there because of it, and because a warmer hour may come."""
    slots = made(tdb=28, rh=50, sun=100, month=3).slots
    day = slots.starts[0].date()
    for grid, all_day in ((HeatGrid(slots), True), (HeatGrid(slots, meter_offset_c=4.0), False)):
        lane = board.lanes(grid, day, STRAIGHT, [HEAVY, LIGHT], new_arrival_day=0, new_arrivals_from=at(6))[-1]
        assert lane.new_arrivals and lane.task is LIGHT
        seen = set(minutes(lane)[at(6):at(17)]) - {(REST, "break")}
        assert seen == {(WORK, "")} if all_day else (STOP, "new") in seen


def test_a_day_without_a_midnight_is_refused(grids):
    with pytest.raises(ValueError, match="no weather"):
        board.lanes(grids("dubai"), date(2020, 1, 1), STRAIGHT, [LIGHT])


@pytest.mark.parametrize("key", CITIES)
def test_body_heat_stays_close_to_its_limit_on_the_minutes_the_board_shows(grids, key):
    """The walk spreads an hour's work evenly. The board has it done in one go, which is a little hotter."""
    grid = grids(key)
    for day in sorted(grid.days(at(18)), key=lambda d: -np.nanmax(
        grid.load(Exposure.SUN).wbgt_c[(i := grid.day_start(d)):i + 48]
    ))[::30]:
        base, state, highest = grid.day_start(day), None, 0.0
        lane = board.lanes(grid, day, ShiftPattern(at(5), at(18), at(11), 240), [HEAVY])[0]
        shade, sun = grid.load(Exposure.SHADE), grid.load(Exposure.SUN)
        for x in lane.stretches:
            if x.signal == OFF:
                continue
            for begin in range(x.start_min, x.end_min, 15):
                i, work = base + begin // 30, x.signal == WORK
                load = sun if work else shade
                air = planner._BREAK_ROOM if x.reason == "break" else {
                    "tdb_c": float(load.tdb_c[i]), "globe_c": float(load.globe_c[i]),
                    "wind_ms": float(load.wind_ms[i]), "rh_pct": float(load.rh_pct[i]),
                }
                effort = HEAVY.category if work else MetabolicCategory.REST
                state = hydration.advance(
                    hydration.ShiftSegment(min(15, x.end_min - begin), effort.met, **air), state
                )
                if work or x.reason == "cycle":
                    highest = max(highest, hydration.core_c(state))
        assert highest <= hydration.CORE_TEMP_LIMIT_C + 0.25, (key, day, highest)
