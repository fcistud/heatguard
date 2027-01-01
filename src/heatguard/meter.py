"""The plan on the day, against the site's own heat meter.

The forecast picks the hours, and it can be 2 degC out. So the rest in a plan is the least a
crew should get, and a WBGT meter where they work decides whether they need more. For every
stretch this gives the highest reading at which the planned work stands, and what is left when
the meter reads above it.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, time, timedelta

from . import calendar_ban, worktables
from .planner import DayPlan, HeatGrid, PlannedSlot, Task
from .slots import SLOT_MINUTES

STEPS = (45, 30, 15)  # minutes of work an hour in the published table, below a full hour


@dataclass(frozen=True, slots=True)
class MeterCheck:
    """One stretch of the plan, and the readings it can take."""

    start: datetime
    end: datetime
    task: Task
    new_arrivals: bool
    work_min_per_hour: int
    up_to_c: float                       # the highest reading at which the planned work stands
    less: tuple[tuple[int, float], ...]  # above that: work minutes an hour, and up to which reading

    def work_min_at(self, reading_c: float) -> int:
        """Minutes of work an hour at this reading. Never more than planned, whatever it says."""
        if reading_c <= self.up_to_c:
            return self.work_min_per_hour
        return next((work for work, up_to in self.less if reading_c <= up_to), 0)


def checks(grid: HeatGrid, plan: DayPlan) -> list[MeterCheck]:
    """Every working stretch of the day, then the new arrivals' own hours."""
    crew = [
        _check(grid, plan, run, run[0].task, run[0].work_min_per_hour)
        for run in plan.stretches() if run[0].work_min_per_hour
    ]
    new = [
        _check(grid, plan, run, plan.new_arrival_task,
               min(s.new_arrival_min_per_hour for s in run), new_arrivals=True)
        for run in plan.new_arrival_blocks()
    ]
    return crew + new


def _check(
    grid: HeatGrid, plan: DayPlan, run: Sequence[PlannedSlot], task: Task, work: int,
    *, new_arrivals: bool = False,
) -> MeterCheck:
    slot = timedelta(minutes=SLOT_MINUTES)
    since_midnight = run[0].start.replace(tzinfo=None) - datetime.combine(plan.day, time())
    at = grid.day_start(plan.day) + since_midnight // slot
    hottest = float(grid.load(task.exposure).wbgt_c[at:at + len(run)].max())

    up_to = highest(grid, task, work, new_arrivals)
    if work < 60 * worktables.work_fraction(hottest + grid.clothing_c, task.category, not new_arrivals)[0]:
        # The table would allow more. Body heat set this pace, and we only checked it at the heat
        # we expect.
        up_to = min(up_to, round(hottest, 1))
    less = []
    for step in STEPS:
        limit = highest(grid, task, step, new_arrivals)
        if step < work and limit > (less[-1][1] if less else up_to):
            less.append((step, limit))
    return MeterCheck(run[0].start, run[-1].start + slot, task, new_arrivals, work, up_to, tuple(less))


def highest(grid: HeatGrid, task: Task, work_min: int, new_arrivals: bool) -> float:
    """The highest reading that allows this much work, by the published table and by law."""
    limit = worktables.highest_wbgt(work_min, task.category, acclimatized=not new_arrivals) - grid.clothing_c
    rule = calendar_ban.GCC_BANS.get(grid.slots.site.country)
    if task.exposure.outdoor and rule and rule.wbgt_cutoff_c is not None:
        return min(limit, rule.wbgt_cutoff_c)
    return limit
