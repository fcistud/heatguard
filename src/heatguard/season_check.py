"""Site Heat Check: a past summer replayed against a site's own shift.

It answers the questions a site manager can check against memory, before anyone is asked
to change anything: how often did the usual shift go past heat limits, how much of that
did the midday ban cover, and how much work could have been kept by starting earlier or
splitting the shift.

Every figure is per worker unless it says otherwise.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from itertools import groupby

import numpy as np

from . import calendar_ban
from .planner import (
    DAY_SLOTS,
    SLOTS_PER_HOUR,
    DayPlan,
    HeatGrid,
    PlanRequest,
    Shape,
    Task,
    TaskHours,
    least_stopped_hours,
    plan_days,
    with_nights,
)
from .types import Exposure


@dataclass(frozen=True, slots=True)
class MonthCheck:
    month: str           # "2025-07"
    days: int
    usual_inside_h: float  # average per day, resting when limits say so
    plan_inside_h: float
    over_h: float          # average per day past limits if nobody rests
    banned_h: float
    pattern: Shape | None  # the one shift that would have suited the whole month, if any


@dataclass(frozen=True, slots=True)
class HotDay:
    day: date
    peak_wbgt_c: float
    over_h: float
    usual_inside_h: float
    plan_inside_h: float
    ban_applied: bool


@dataclass(frozen=True, slots=True)
class SeasonCheck:
    start: date
    end: date
    days: int
    days_without_data: int
    scheduled_h: float
    banned_h: float
    banned_moved_h: float                # the same, in the shift that loses fewest hours to the law
    banned_night_h: float                # and if the site could also work until 04:00
    usual_inside_h: float
    over_h: float
    reordered_h: float                   # usual times, best task order
    plan_inside_h: float
    reclaimable_h: float
    by_task: tuple[TaskHours, ...]
    days_over: int                       # days with at least an hour past limits
    over_h_before_ban_season: float
    first_day_over: date | None
    ban_season_start: date | None
    ban_season_end: date | None          # last ban day inside the period
    months: tuple[MonthCheck, ...]
    hot_days: tuple[HotDay, ...]
    main_task: Task
    no_work_h: float         # hours of an average day in which the limits leave the main task no time
    no_work_banned_h: float  # and how many of those the law already stops
    heatmap: tuple[tuple[str, tuple[int, ...]], ...]  # month, average work min/h by hour
    field: tuple[tuple[date, tuple[float | None, ...]], ...]  # WBGT in the sun, each day by hour


def _main_task(request: PlanRequest) -> Task:
    """The task most of the shift is spent on; the harder one if two are equal."""
    return max(request.tasks, key=lambda t: (t.hours, t.category.met))


def _heatmap(grid: HeatGrid, days: Sequence[date], task: Task) -> list[tuple[str, tuple[int, ...]]]:
    """Average work minutes per hour inside heat limits, by month and hour of day.

    This is the science on its own. The law is drawn on top of it, so a reader can see
    which dangerous hours a fixed midday window leaves out.
    """
    limit = grid.limit(task).astype(float)
    limit[~grid.slots.valid] = np.nan
    out = []
    for month in sorted({d.strftime("%Y-%m") for d in days}):
        rows = [
            limit[(i := grid.day_start(d)): i + DAY_SLOTS]
            for d in days if d.strftime("%Y-%m") == month
        ]
        by_hour = np.nanmean(np.array(rows).reshape(len(rows), 24, SLOTS_PER_HOUR), axis=(0, 2))
        out.append((month, tuple(int(round(x)) for x in by_hour)))
    return out


def _field(grid: HeatGrid, days: Sequence[date]) -> list[tuple[date, tuple[float | None, ...]]]:
    """The heat itself: every hour of every day, None where there is no weather."""
    sun = grid.load(Exposure.SUN).wbgt_c
    out = []
    for d in days:
        by_hour = sun[(i := grid.day_start(d)): i + DAY_SLOTS].reshape(24, SLOTS_PER_HOUR).mean(axis=1)
        out.append((d, tuple(float(x) if np.isfinite(x) else None for x in by_hour)))
    return out


def _no_work(grid: HeatGrid, days: Sequence[date], task: Task) -> tuple[float, float]:
    """Hours of an average day with no time for ``task``, and how many of them are banned."""
    stopped = grid.limit(task) == 0
    slots = np.concatenate([np.arange(i := grid.day_start(d), i + DAY_SLOTS) for d in days])
    slots = slots[grid.slots.valid[slots]]
    per_day = SLOTS_PER_HOUR * len(days)
    by_law = stopped & grid.stopped(task.exposure)
    return float(stopped[slots].sum() / per_day), float(by_law[slots].sum() / per_day)


def check_season(grid: HeatGrid, request: PlanRequest, *, worst: int = 5) -> SeasonCheck:
    """Replay every day in ``grid`` against the usual shift and the best lawful one.

    The better shift is fixed for each calendar month, the way sites set summer hours, so
    the result does not rest on guessing each day's weather in advance.
    """
    everyday = grid.days()
    by_month = groupby(everyday, key=lambda d: d.strftime("%Y-%m"))
    plans = [p for _, days in by_month for p in plan_days(grid, list(days), request)]
    good = [p for p in plans if p.status != "no_data"]
    if not good:
        raise ValueError("no usable days in this season")
    country = grid.slots.site.country
    sun = grid.load(Exposure.SUN).wbgt_c
    ban_days = {p.day for p in good if calendar_ban.ban_window_today(country, p.day)}
    ban_start = min(ban_days, default=None)

    def mean(rows: Sequence[DayPlan], pick) -> float:
        return sum(pick(p) for p in rows) / len(rows)

    months, banned_moved, banned_night = [], 0.0, 0.0
    for month in sorted({p.day.strftime("%Y-%m") for p in good}):
        rows = [p for p in good if p.day.strftime("%Y-%m") == month]
        banned_moved += least_stopped_hours(grid, [p.day for p in rows], request)
        banned_night += least_stopped_hours(grid, [p.day for p in rows], with_nights(request))
        months.append(MonthCheck(
            month=month,
            days=len(rows),
            usual_inside_h=mean(rows, lambda p: p.usual.inside_h),
            plan_inside_h=mean(rows, lambda p: p.inside_h),
            over_h=mean(rows, lambda p: p.usual.over_h),
            banned_h=mean(rows, lambda p: p.usual.banned_h),
            pattern=rows[0].pattern,
        ))

    def peak(p: DayPlan) -> float:
        i = grid.day_start(p.day)
        return float(np.nanmax(sun[i:i + DAY_SLOTS]))

    hottest = sorted(good, key=lambda p: (-round(p.usual.over_h, 1), -peak(p)))[:worst]
    main = _main_task(request)
    no_work, no_work_banned = _no_work(grid, [p.day for p in good], main)
    over = [p for p in good if p.usual.over_h >= 1.0]
    return SeasonCheck(
        start=good[0].day,
        end=good[-1].day,
        days=len(good),
        days_without_data=len(plans) - len(good),
        scheduled_h=sum(p.usual.scheduled_h for p in good),
        banned_h=sum(p.usual.banned_h for p in good),
        banned_moved_h=banned_moved,
        banned_night_h=banned_night,
        usual_inside_h=sum(p.usual.inside_h for p in good),
        over_h=sum(p.usual.over_h for p in good),
        reordered_h=sum(p.usual.reordered_h for p in good),
        plan_inside_h=sum(p.inside_h for p in good),
        reclaimable_h=sum(p.reclaimable_h for p in good),
        by_task=tuple(
            TaskHours(
                task,
                asked_h=sum(p.by_task[k].asked_h for p in good),
                usual_h=sum(p.by_task[k].usual_h for p in good),
                plan_h=sum(p.by_task[k].plan_h for p in good),
            )
            for k, task in enumerate(request.tasks)
        ),
        days_over=len(over),
        over_h_before_ban_season=sum(
            p.usual.over_h for p in good if ban_start is not None and p.day < ban_start
        ),
        first_day_over=over[0].day if over else None,
        ban_season_start=ban_start,
        ban_season_end=max(ban_days, default=None),
        months=tuple(months),
        hot_days=tuple(
            HotDay(p.day, peak(p), p.usual.over_h, p.usual.inside_h, p.inside_h, p.day in ban_days)
            for p in hottest
        ),
        main_task=main,
        no_work_h=no_work,
        no_work_banned_h=no_work_banned,
        heatmap=tuple(_heatmap(grid, [p.day for p in good], main)),
        field=tuple(_field(grid, everyday)),
    )
