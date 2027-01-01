"""Shift planner: keep the hours, move the heat.

A site tells us when it usually works, what the crew does, and how far the shift can
move. The planner finds the start, break, finish and task order that keep the most work
inside heat limits, and never places outdoor work inside a legal ban.

Crews, buses and kitchens need the same hours every day, so one shift pattern is chosen for
the whole period. Task order and rest breaks inside it follow each day's weather.

Order of authority (``docs/SCOPE_GUARDRAIL.md``):

1. Law. A slot touched by a ban has zero value for any outdoor task.
2. Heat limits. A slot is worth only the work minutes ``scheduler.decide`` would allow,
   and the finished shift is then simulated end to end so strain that builds up over the
   day cannot pass 38 degC core temperature.
3. Preferences. Staying near the usual hours, avoiding split and night shifts. These only
   choose between plans that already satisfy 1 and 2.

Hours inside a ban that science alone would allow are reported separately as analysis.
They never enter a plan.
"""
from __future__ import annotations

import functools
import itertools
import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

from . import acclimatization, calendar_ban, hydration, singapore, worktables
from .slots import (
    SLOT_MINUTES,
    HeatLoad,
    SlotSeries,
    banned_mask,
    heat_load,
    work_minutes_per_hour,
)
from .types import Exposure, MetabolicCategory, Worker

_STEP = timedelta(minutes=SLOT_MINUTES)
SLOTS_PER_HOUR = 60 // SLOT_MINUTES
DAY_SLOTS = 24 * SLOTS_PER_HOUR
# A planning day runs to 06:00 the next morning so a night shift fits in one piece.
HORIZON_SLOTS = 30 * SLOTS_PER_HOUR

MIN_BLOCK_SLOTS = 2 * SLOTS_PER_HOUR   # nobody travels to site for less than two hours
# UAE Labour Law art. 18 allows five consecutive hours, then at least an hour's break. Shifts we
# suggest keep to that. A site's own shift may stand without it, but not in the Gulf.
MAX_BLOCK_SLOTS = 5 * SLOTS_PER_HOUR
MIN_BREAK_SLOTS = 1 * SLOTS_PER_HOUR
NORMAL_BREAK_SLOTS = 3                 # up to 1.5 h is a meal break, longer is a split shift
MAX_SPLIT_SLOTS = 9 * SLOTS_PER_HOUR
MIN_OVERNIGHT_REST_SLOTS = 10 * SLOTS_PER_HOUR
# A break this long is time to eat and rehydrate, so the sweat count starts again.
REHYDRATION_BREAK_SLOTS = 2 * SLOTS_PER_HOUR

# Preferences, in minutes of productive work per worker that a plan must gain to justify
# them. They are judgement calls about disruption, not safety limits.
COST_PER_SLOT_ON_SITE = 6.0             # a half hour with less work than this is not worth it
COST_PER_SLOT_FROM_USUAL_START = 1.0
COST_PER_SLOT_FROM_USUAL_BREAK = 0.25
COST_OF_SPLIT_SHIFT = 15.0
COST_PER_EXTRA_BREAK_SLOT = 1.0
COST_PER_NIGHT_SLOT = 3.0              # 22:00-04:00: fatigue, lighting, transport
COST_PER_TASK_CHANGE = 4.0
COST_OF_HALF_HOUR_TASK = 20.0           # too short to set up, work and clear away
MIN_EDGE_WORK_MIN_PER_HOUR = 20         # a block does not start or end on mostly rest
# Limits allow far fewer minutes of heavy work than of light work in the same hour, so a
# search for minutes alone would leave the heavy work undone. The first half of every task
# therefore counts for more than the second, and a critical task for more than the others.
FIRST_HALF_WEIGHT, SECOND_HALF_WEIGHT = 1.25, 0.75
CRITICAL_WEIGHT = 2.0
# Work minutes per hour a crew can be told. Limits give 60, 45, 30 and 15; the rest are steps
# down when strain builds up over the shift.
CYCLES = (60, 50, 45, 40, 30, 20, 15, 0)

# Heat this far below the limit for people who aren't used to it needs no rules of its own. Our figure
# is within 2 degC of a heat meter about eight times in ten.
CLEARLY_COOL_C = 2.0

_REST_MET = MetabolicCategory.REST.met
_BREAK_ROOM = {"tdb_c": 26.0, "globe_c": 26.0, "wind_ms": 0.3, "rh_pct": 50.0}
# NIOSH: a 240 ml cup every 15-20 minutes in the heat, and never more than about 1.4 L/h
# (hyponatremia).
MIN_DRINK_IN_HEAT_L_PER_H, MIN_DRINK_L_PER_H = 0.7, 0.25
MAX_DRINK_L_PER_H = 1.4
_CIVIL_TWILIGHT_COS = -0.1045  # sun 6 degrees below the horizon

_VETERAN = Worker("crew", days_on_job=120, acclimatized=True)
# Screens against the Action Limit with no per-hour cap: the planner applies the NIOSH
# ramp the way NIOSH states it, as a share of the shift spent in the heat.
_NEW_ARRIVAL = Worker("new", days_on_job=4, acclimatized=False)


@dataclass(frozen=True, slots=True)
class Task:
    name: str
    category: MetabolicCategory
    exposure: Exposure
    hours: float
    critical: bool = False  # the programme waits for this one, so it gets the best hours


@dataclass(frozen=True, slots=True)
class ShiftPattern:
    """The shift the site runs today, in minutes after midnight (may pass 1440)."""

    start_min: int
    end_min: int
    break_start_min: int | None = None
    break_min: int = 0

    def slot_offsets(self) -> list[int]:
        """Slots worked, counted from midnight, with the break removed."""
        out = []
        for s in range(self.start_min // SLOT_MINUTES, self.end_min // SLOT_MINUTES):
            minute = s * SLOT_MINUTES
            in_break = (
                self.break_start_min is not None
                and self.break_start_min <= minute < self.break_start_min + self.break_min
            )
            if not in_break:
                out.append(s)
        return out


@dataclass(frozen=True, slots=True)
class Limits:
    """How far the site is able to move."""

    earliest_min: int
    latest_min: int
    split_ok: bool = False


@dataclass(frozen=True, slots=True)
class Crew:
    size: int = 50
    new_arrivals: int = 0
    # Their day in the heat on the first day planned: 0 is their first, -1 means they start the day after.
    new_arrival_day: int = 0


@dataclass(frozen=True, slots=True)
class PlanRequest:
    usual: ShiftPattern
    limits: Limits
    tasks: tuple[Task, ...]
    crew: Crew = Crew()


@dataclass(frozen=True, slots=True)
class PlannedSlot:
    start: datetime
    task: Task
    wbgt_c: float
    work_min_per_hour: int
    limit_min_per_hour: int      # what the hour-by-hour limits alone would allow
    eased: bool                  # more rest than they ask for, because strain had built up
    core_c: float                # highest modelled core temperature in the slot
    drink_l_per_h: float
    new_arrival_min_per_hour: int  # 0 = out of the heat, unless the day is cool enough for anyone
    dark: bool                   # before dawn or after dusk: the site needs lighting

    @property
    def rest_min_per_hour(self) -> int:
        return 60 - self.work_min_per_hour


Shape = tuple[int, int, int, int]  # start, break start, break end, finish, in slots


@dataclass(frozen=True, slots=True)
class UsualOutcome:
    """What the usual shift looks like against the same limits, per worker."""

    scheduled_h: float
    banned_h: float     # outdoor hours the law stops
    inside_h: float     # work possible if every required rest is taken at the usual times
    over_h: float       # lawful hours beyond heat limits if the crew works straight through
    reordered_h: float  # as inside_h, with the same tasks in the best order: a free change


@dataclass(frozen=True, slots=True)
class TaskHours:
    """One task's hours, so nobody mistakes swapping heavy work for light work as a gain."""

    task: Task
    asked_h: float
    usual_h: float  # inside limits at the usual times
    plan_h: float


@dataclass(frozen=True, slots=True)
class DayPlan:
    day: date
    status: str       # as_usual | moved | cycles_only | too_hot | no_data
    slots: tuple[PlannedSlot, ...]
    usual: UsualOutcome
    inside_h: float
    peak_core_c: float
    sweat_l: float                     # per worker over the shift: what to replace
    sweat_limit_l: float               # ISO 7933 limit between long breaks
    sweat_limit_at: datetime | None    # when a crew drinking at will would pass it
    reclaimable_h: float
    new_arrival_task: Task | None      # None when nobody in the crew is new
    new_arrivals_as_crew: bool = False  # cool enough that they need no limits of their own
    by_task: tuple[TaskHours, ...] = ()
    pattern: Shape | None = None       # shared by every day planned together

    @property
    def on_shift_h(self) -> float:
        return len(self.slots) / SLOTS_PER_HOUR

    @property
    def recovered_h(self) -> float:
        """Work kept by moving the shift, compared with resting at the usual times."""
        return self.inside_h - self.usual.inside_h

    def blocks(self) -> list[tuple[datetime, datetime]]:
        """Continuous stretches on site."""
        return [(run[0].start, run[-1].start + _STEP) for run in _unbroken(self.slots)]

    def stretches(self) -> list[tuple[PlannedSlot, ...]]:
        """Neighbouring slots with the same task and the same rest."""
        return _unbroken(self.slots, lambda s: (s.task, s.work_min_per_hour))

    def new_arrival_blocks(self) -> list[tuple[PlannedSlot, ...]]:
        """When new arrivals may work in the heat."""
        return _unbroken([s for s in self.slots if s.new_arrival_min_per_hour > 0])


def _unbroken(
    slots: Sequence[PlannedSlot], same: Callable[[PlannedSlot], object] = lambda _: None,
) -> list[tuple[PlannedSlot, ...]]:
    """Slots that follow on from each other, for as long as ``same`` doesn't change."""
    runs = itertools.groupby(enumerate(slots), key=lambda js: (js[1].start - js[0] * _STEP, same(js[1])))
    return [tuple(s for _, s in run) for _, run in runs]


class HeatGrid:
    """Allowed work minutes for every slot, place, intensity and group, computed once."""

    def __init__(
        self, slots: SlotSeries, *,
        meter_offset_c: float | Mapping[Exposure, np.ndarray] = 0.0,
        early_c: float | np.ndarray = 0.0,
        clothing_c: float = 0.0,
        read_c: float | np.ndarray = math.nan,
    ) -> None:
        """``meter_offset_c`` is what a meter reads above our WBGT: one figure, or one a slot for each place.

        Two more are added before the heat is held against a limit, and never shown as the heat itself.
        ``early_c`` is there because an estimate can be too low: one figure, or one a slot. ``clothing_c`` is
        what the crew's clothes add, and the law takes no notice of it. ``read_c`` is what a meter outdoors has
        read, one a slot, for a law that names a heat.
        """
        self.slots = slots
        self.meter_offset_c = meter_offset_c
        self.early_c, self.clothing_c, self.read_c = early_c, clothing_c, read_c
        self._loads: dict[tuple[Exposure, str], HeatLoad] = {}
        self._minutes: dict[tuple[Exposure, MetabolicCategory, bool], np.ndarray] = {}
        self._stopped: dict[Exposure, np.ndarray] = {}
        self._first: dict[date, int] = {}
        for i, start in enumerate(slots.starts):
            self._first.setdefault(start.date(), i)

    def load(self, exposure: Exposure) -> HeatLoad:
        """The heat where this work is done, as we show it."""
        return self._load(exposure, "shown", 0.0)

    def judged(self, exposure: Exposure) -> HeatLoad:
        """The heat that is held against the limits."""
        return self._load(exposure, "judged", self.early_c + self.clothing_c)

    def _load(self, exposure: Exposure, use: str, extra_c: float | np.ndarray) -> HeatLoad:
        key = (exposure, use if np.any(extra_c) else "shown")
        if key not in self._loads:
            offset = self.meter_offset_c
            if isinstance(offset, Mapping):
                offset = offset[exposure]
            self._loads[key] = heat_load(self.slots, exposure, meter_offset_c=offset + extra_c)
        return self._loads[key]

    def stopped(self, place: Exposure) -> np.ndarray:
        """Slots in which the law stops work in this place.

        Qatar's law names a heat. It is held against open sun, the place itself and any reading taken outdoors,
        whichever is highest: an inspector can stand at any of them.
        """
        if place not in self._stopped:
            heat = [self._load(where, "legal", self.early_c).wbgt_c for where in (Exposure.SUN, place)]
            self._stopped[place] = (
                banned_mask(self.slots, np.fmax.reduce([*heat, np.broadcast_to(self.read_c, len(self.slots))]))
                if place.outdoor else np.zeros(len(self.slots), dtype=bool)
            )
        return self._stopped[place]

    @property
    def banned(self) -> np.ndarray:
        """The same for the site as a whole, as a chart shows it: in open sun."""
        return self.stopped(Exposure.SUN)

    def limit(self, task: Task, *, new_arrival: bool = False) -> np.ndarray:
        """Heat-limit minutes per hour for ``task``, ignoring the law."""
        key = (task.exposure, task.category, new_arrival)
        if key not in self._minutes:
            self._minutes[key] = work_minutes_per_hour(
                self.judged(task.exposure), task.category, _NEW_ARRIVAL if new_arrival else _VETERAN
            )
        return self._minutes[key]

    def lawful(self, task: Task, *, new_arrival: bool = False) -> np.ndarray:
        """Minutes per hour that satisfy both the law and the heat limits."""
        return np.where(self.stopped(task.exposure), 0, self.limit(task, new_arrival=new_arrival))

    def day_start(self, day: date) -> int | None:
        """Index of 00:00 on ``day``, or None when the series does not cover it."""
        i = self._first.get(day)
        if i is None or self.slots.starts[i].hour or self.slots.starts[i].minute:
            return None
        return i

    def days(self, until_min: int = 24 * 60) -> list[date]:
        """Days with slots from midnight to at least ``until_min``."""
        n = len(self.slots)
        return [
            d for d in sorted(self._first)
            if (i := self.day_start(d)) is not None and i + until_min // SLOT_MINUTES <= n
        ]


def task_slots(tasks: Sequence[Task], n: int) -> list[int]:
    """Share ``n`` slots between tasks in proportion to their hours (largest remainder)."""
    total = sum(t.hours for t in tasks)
    if total <= 0:
        raise ValueError("tasks need a positive number of hours")
    exact = [t.hours / total * n for t in tasks]
    quota = [int(x) for x in exact]
    by_remainder = sorted(range(len(tasks)), key=lambda k: exact[k] - quota[k], reverse=True)
    for k in by_remainder[: n - sum(quota)]:
        quota[k] += 1
    return quota


@functools.lru_cache(maxsize=128)
def _shift_shapes(n: int, max_block: int, max_break: int) -> np.ndarray:
    """Every (start, break start, break end, finish) with up to ``n`` worked slots."""
    rows = []
    for first in range(MIN_BLOCK_SLOTS, min(n, max_block) + 1):
        rows += [(a, a + first, a + first, a + first) for a in range(HORIZON_SLOTS - first + 1)]
        for second in range(MIN_BLOCK_SLOTS, min(n - first, max_block) + 1):
            for gap in range(MIN_BREAK_SLOTS, max_break + 1):
                away, total = first + gap, first + gap + second
                rows += [(a, a + first, a + away, a + total)
                         for a in range(HORIZON_SLOTS - total + 1)]
    return np.array(rows, dtype=int).reshape(-1, 4)


def _halves(
    minutes: np.ndarray, quota: Sequence[int], tasks: Sequence[Task]
) -> tuple[np.ndarray, list[int]]:
    """Each task as two: its first half, worth more, and its second half."""
    first = [-(-q // 2) for q in quota]
    critical = np.array([CRITICAL_WEIGHT if t.critical else 1.0 for t in tasks])
    value = np.concatenate(
        [minutes * critical * FIRST_HALF_WEIGHT, minutes * critical * SECOND_HALF_WEIGHT], axis=-1
    )
    return value, first + [q - f for q, f in zip(quota, first)]


def _shape_of(offsets: Sequence[int]) -> Shape:
    a, d = offsets[0], offsets[-1] + 1
    gap = next((i for i in range(1, len(offsets)) if offsets[i] != offsets[i - 1] + 1), None)
    if gap is None:
        return a, d, d, d
    return a, offsets[gap - 1] + 1, offsets[gap], d


def _preference_cost(shapes: np.ndarray, usual: Shape, legal_break: int = 0) -> np.ndarray:
    """Disruption of each pattern per day. A break the law imposes anyway costs nothing."""
    a, b, c, d = shapes.T
    ua, ub, uc, _ = usual
    gap, usual_gap = c - b, uc - ub
    accepted = max(NORMAL_BREAK_SLOTS, usual_gap, legal_break)
    is_night = np.array(
        [((s % DAY_SLOTS) >= 22 * SLOTS_PER_HOUR) or ((s % DAY_SLOTS) < 4 * SLOTS_PER_HOUR)
         for s in range(HORIZON_SLOTS)], dtype=float,
    )
    night = np.concatenate([[0.0], np.cumsum(is_night)])
    longer = np.maximum(gap - accepted, 0)
    newly_split = (longer > 0) & (accepted == NORMAL_BREAK_SLOTS)
    return (
        COST_PER_SLOT_ON_SITE * (b - a + d - c)
        + COST_PER_SLOT_FROM_USUAL_START * np.abs(a - ua)
        + COST_PER_SLOT_FROM_USUAL_BREAK * (np.abs(b - ub) + np.abs(gap - usual_gap))
        + COST_OF_SPLIT_SHIFT * newly_split
        + COST_PER_EXTRA_BREAK_SLOT * longer
        + COST_PER_NIGHT_SLOT * (night[b] - night[a] + night[d] - night[c])
    )


def _slots_of(shape: Sequence[int]) -> np.ndarray:
    a, b, c, d = shape
    return np.r_[a:b, c:d]


def _upper_bound(value: np.ndarray, quota: np.ndarray, price: np.ndarray, shapes: np.ndarray):
    """No assignment on ``shapes`` can beat this, whatever non-negative ``price`` is used.

    Lagrangian relaxation of the task quotas: each slot takes the task worth most after
    paying its price, and unused quota is refunded.
    """
    best = np.concatenate([[0.0], np.cumsum((value - price).max(axis=1))])
    a, b, c, d = shapes.T
    return float(price @ quota) + best[b] - best[a] + best[d] - best[c]


def _task_prices(value: np.ndarray, quota: np.ndarray) -> np.ndarray:
    """Prices at which the slots in ``value`` ask for about as much of each task as there is."""
    price = np.zeros(len(quota))
    for step in range(40):
        wanted = np.bincount((value - price).argmax(axis=1), minlength=len(quota))
        price = np.maximum(0.0, price + 3.0 / (1 + step / 4) * (wanted - quota))
    return price


def _best_shape(
    value: np.ndarray, quota: Sequence[int], shapes: np.ndarray, cost: np.ndarray
) -> Shape | None:
    """The pattern with the most work done over all days, net of preferences.

    ``value[day, slot, task]`` is weighted minutes of work and ``cost`` is per day. Each day is
    scored by its own best assignment of tasks to slots. Patterns are tried in order of an
    upper bound, so the search stops early and still returns the true best.
    """
    if not len(shapes) or not len(value):
        return None
    limit = np.array(quota)
    by_day = np.stack([_upper_bound(v, limit, np.zeros(len(limit)), shapes) for v in value])
    for _ in range(2):  # tighten the bound around the front runner
        leader = _slots_of(shapes[np.argmax(by_day.sum(axis=0) - len(value) * cost)])
        for row, v in enumerate(value):
            price = _task_prices(v[leader], limit)
            by_day[row] = np.minimum(by_day[row], _upper_bound(v, limit, price, shapes))
    bound = by_day.sum(axis=0) - len(value) * cost

    unit_task = np.repeat(np.arange(len(limit)), limit)
    best_score, best = -np.inf, None
    for i in np.argsort(-bound, kind="stable"):
        if bound[i] <= best_score:
            break
        slots = _slots_of(shapes[i])
        score = float(bound[i])
        for row, v in enumerate(value):
            table = v[slots][:, unit_task]
            r, k = linear_sum_assignment(table, maximize=True)
            score -= float(by_day[row, i]) - float(table[r, k].sum())
            if score <= best_score:
                break
        else:
            best_score, best = score, tuple(int(x) for x in shapes[i])
    return best


_AWAY = -1  # in a day's task order: nobody is on site in this slot


def _order_tasks(
    minutes: np.ndarray, quota: Sequence[int], tasks: Sequence[Task], heat: np.ndarray,
    new_block: Sequence[bool], new_law: Sequence[bool],
) -> list[int]:
    """Task for each slot (or ``_AWAY``), most limited work in the coolest part of a block.

    Within a block tasks run in one direction, most limited first when the heat is rising and
    last when it is falling. ``new_law`` marks where a ban starts or ends, which may break the
    order: indoor work can carry on while outdoor work stops. On a bad day the crew may come
    late, leave early or stay away, but nobody travels for less than two hours.

    Exact dynamic programme. A state is who worked last (a task, nobody yet, or everyone gone
    home), whether that task has had its first hour, how many more slots the visit has to
    last, and the slots each task has used so far.
    """
    n, kinds = minutes.shape[0], len(quota)
    if not n:
        return []
    met = np.array([t.category.met for t in tasks])
    rank = np.empty(kinds, dtype=int)
    rank[np.lexsort((-met, minutes.mean(axis=0)))] = np.arange(kinds)
    turns = [t for t in range(n) if t == 0 or new_block[t] or new_law[t]] + [n]
    rising = np.zeros(n, dtype=bool)
    for a, b in itertools.pairwise(turns):
        rising[a:b] = not heat[b - 1] < heat[a]
    opens = [t for t in range(n) if t == 0 or new_block[t]] + [n]
    stay = np.zeros(n, dtype=int)  # on arrival, how many more slots the visit must last
    for a, b in itertools.pairwise(opens):
        stay[a:b] = min(MIN_BLOCK_SLOTS, b - a) - 1

    use = []  # per task: the slices before and after one more slot, and what each slot earns
    for k, q in enumerate(quota):
        before, after = [slice(None)] * kinds, [slice(None)] * kinds
        before[k], after[k] = slice(0, q), slice(1, q + 1)
        weight = np.where(2 * np.arange(q) < q, FIRST_HALF_WEIGHT, SECOND_HALF_WEIGHT)
        weight *= CRITICAL_WEIGHT if tasks[k].critical else 1.0
        use.append(((..., *before), (..., *after), weight.reshape([-1 if j == k else 1
                                                                 for j in range(kinds)])))

    waiting, gone = kinds, kinds + 1
    dims = tuple(q + 1 for q in quota)
    score = np.full((kinds + 2, 2, MIN_BLOCK_SLOTS, *dims), -np.inf)
    score[(waiting, 1, 0, *[0] * kinds)] = 0.0
    stopping = np.zeros((kinds + 2, 2, *[1] * kinds))
    stopping[:kinds, 0] = COST_OF_HALF_HOUR_TASK

    # The way back: which (who, had an hour) each state came from, numbered 2 * who + hour.
    came_from = np.zeros((n, *score.shape), dtype=np.int8)
    had_one_to_stay = np.zeros((n, kinds + 2, 2, *dims), dtype=bool)
    reopened: dict[int, np.ndarray] = {}
    for t in range(n):
        if new_block[t]:
            closed = (score[:, :, 0] - stopping).reshape(-1, *dims)
            reopened[t] = closed.argmax(axis=0)
            score = np.full_like(score, -np.inf)
            score[waiting, 1, 0] = closed.max(axis=0)
        new = np.full_like(score, -np.inf)
        new[waiting, 1, 0], came_from[t, waiting] = score[waiting, 1, 0], 2 * waiting + 1
        leave = score[:, :, 0] - stopping
        leave[waiting] = -np.inf  # nobody leaves before arriving
        leave = leave.reshape(-1, *dims)
        new[gone, 1, 0], came_from[t, gone, 1, 0] = leave.max(axis=0), leave.argmax(axis=0)

        # The same states with one slot less to stay, and each task as if it stopped here.
        # Pairs are compared by hand: argmax over a short axis is several times slower.
        had_one_to_stay[t] = score[:, :, 1] > score[:, :, 0]
        later = np.concatenate([
            np.maximum(score[:kinds, :, :1], score[:kinds, :, 1:2]), score[:kinds, :, 2:],
            np.full_like(score[:kinds, :, :1], -np.inf),
        ], axis=2)
        cut_short, whole = later[:, 0] - COST_OF_HALF_HOUR_TASK, later[:, 1]
        done = np.maximum(cut_short, whole) - COST_PER_TASK_CHANGE
        done_from = (whole > cut_short).astype(np.int8)
        for k, (before, after, weight) in enumerate(use):
            gain = minutes[t, k] * weight - COST_PER_SLOT_ON_SITE
            first, more = later[k, 0][before], later[k, 1][before]
            new[k, 1][after] = np.maximum(first, more) + gain
            came_from[t, k, 1][after] = 2 * k + (more > first)
            best = np.full_like(first, -np.inf)
            best[stay[t]] = score[waiting, 1, 0][before]
            origin = np.full(best.shape, 2 * waiting + 1, dtype=np.int8)
            for j in range(kinds):
                if j != k and (new_law[t] or (rank[k] > rank[j]) == rising[t]):
                    better = done[j][before] > best
                    np.copyto(best, done[j][before], where=better)
                    np.copyto(origin, 2 * j + done_from[j][before], where=better)
            new[k, 0][after] = best + gain
            came_from[t, k, 0][after] = origin
        score = new

    end = (score[:, :, 0] - stopping).reshape(-1, *dims)
    state, *used = (int(x) for x in np.unravel_index(int(end.argmax()), end.shape))
    left, order = 0, []
    for t in range(n - 1, -1, -1):
        who, hour = divmod(state, 2)
        order.append(who if who < kinds else _AWAY)
        state = int(came_from[(t, who, hour, left, *used)])
        if who < kinds:
            used[who] -= 1
            left = left + 1 if left else int(had_one_to_stay[(t, *divmod(state, 2), *used)])
        if state >= 2 * kinds:
            left = 0
        if new_block[t]:
            state, left = int(reopened[t][tuple(used)]), 0
    return order[::-1]


def _stretches(slots: Sequence[int], tasks: Sequence[Task]) -> list[list[int]]:
    """Positions grouped into unbroken runs of one task."""
    out: list[list[int]] = []
    for j, (i, task) in enumerate(zip(slots, tasks)):
        if out and slots[out[-1][-1]] == i - 1 and tasks[out[-1][-1]] is task:
            out[-1].append(j)
        else:
            out.append([j])
    return out


def _steady_parts(allowed: Sequence[int], stretch: Sequence[int]) -> list[tuple[list[int], int]]:
    """Split a stretch into parts of at least an hour, each with one cycle throughout.

    "45 minutes on, 15 off" means nothing over half an hour, and a crew cannot follow a cycle
    that keeps changing. Each part takes its lowest limit, so steadying never adds work. It also
    means that an hour can gain work when the half hour that held it back becomes too hot for any.
    """
    hours = [list(stretch[a:a + SLOTS_PER_HOUR]) for a in range(0, len(stretch), SLOTS_PER_HOUR)]
    if len(hours) > 1 and len(hours[-1]) < SLOTS_PER_HOUR:
        hours[-2:] = [hours[-2] + hours[-1]]
    parts: list[tuple[list[int], int]] = []
    for hour in hours:
        lowest = min(allowed[j] for j in hour)
        cycle = next(c for c in CYCLES if c <= lowest)
        if parts and parts[-1][1] == cycle:
            parts[-1][0].extend(hour)
        else:
            parts.append((hour, cycle))
    return parts


def _segment(minutes: int, met: float, load: HeatLoad, i: int) -> hydration.ShiftSegment:
    return hydration.ShiftSegment(
        minutes, met, float(load.tdb_c[i]), float(load.globe_c[i]), float(load.wind_ms[i]),
        float(load.rh_pct[i]),
    )


@dataclass(frozen=True, slots=True)
class Strain:
    minutes: list[int]    # work minutes per hour, one cycle per part of the shift
    core_c: list[float]   # highest core temperature in each slot
    sweat_l: list[float]  # sweat lost during each slot
    eased: list[bool]     # more rest than the limits ask for, because strain had built up

    def only(self, keep: Sequence[int]) -> "Strain":
        return Strain(*([column[j] for j in keep] for column in (
            self.minutes, self.core_c, self.sweat_l, self.eased,
        )))


def fit_to_strain(grid: HeatGrid, slots: Sequence[int], tasks: Sequence[Task]) -> Strain:
    """Walk the shift once, easing any task during which strain would build up too far.

    The work of an hour is spread evenly over it here. The crew does it in one go and then rests, so within an
    hour the body can be about 0.2 degC warmer than this shows (``tests/test_board.py``). A task is eased to one
    slower pace for its whole length unless easing only its later hours keeps more work. Rest is taken in shade;
    time off site is taken in an air-conditioned room. Core temperature is checked after the rest as well as after
    the work, because it keeps rising for a few minutes once work stops.
    """
    shade = grid.judged(Exposure.SHADE)
    limit = [int(grid.lawful(t)[i]) for i, t in zip(slots, tasks)]
    Row = tuple[int, float, float]  # work minutes per hour, core temperature, sweat

    def run(seg: hydration.ShiftSegment, state):
        return hydration.advance(seg, state) if seg.minutes > 0 else state

    def walk(parts, state) -> tuple[list[Row], object] | None:
        """Work each part at its cycle, or None if core temperature passes the limit."""
        rows: list[Row] = []
        for part, cycle in parts:
            owed = 0.0
            for j in part:
                i, load, before = slots[j], grid.judged(tasks[j].exposure), hydration.sweat_l(state)
                exact = cycle * SLOT_MINUTES / 60 + owed
                work = int(exact)
                owed = exact - work
                worked = run(_segment(work, tasks[j].category.met, load, i), state)
                state = run(_segment(SLOT_MINUTES - work, _REST_MET, shade, i), worked)
                core = max(hydration.core_c(worked), hydration.core_c(state))
                if core > hydration.CORE_TEMP_LIMIT_C and cycle:
                    return None
                rows.append((cycle, core, hydration.sweat_l(state) - before))
        return rows, state

    def slower(parts, state):
        """The fastest single pace the crew can hold for all of ``parts``."""
        return next(
            found for pace in CYCLES
            if (found := walk([(part, min(cycle, pace)) for part, cycle in parts], state))
        )

    rows: list[Row] = []
    allowed: list[int] = []
    state = None
    for stretch in _stretches(slots, tasks):
        first = stretch[0]
        if first and slots[first] != slots[first - 1] + 1:
            off = (slots[first] - slots[first - 1] - 1) * SLOT_MINUTES
            state = run(hydration.ShiftSegment(off, _REST_MET, **_BREAK_ROOM), state)
        parts = _steady_parts(limit, stretch)
        allowed += [cycle for part, cycle in parts for _ in part]
        even = slower(parts, state)
        if [r[0] for r in even[0]] != allowed[first:]:
            stepped, then = [], state
            for part in parts:
                more, then = slower([part], then)
                stepped += more
            if sum(r[0] for r in stepped) > sum(r[0] for r in even[0]):
                even = stepped, then
        rows += even[0]
        state = even[1]
    minutes, core, sweat = (list(c) for c in zip(*rows)) if rows else ([], [], [])
    return Strain(minutes, core, sweat, [m < a for m, a in zip(minutes, allowed)])


def drink_l_per_h(work_min_per_hour: int, sweat_l: float) -> float:
    """What to drink to replace the sweat of one slot. In heat that calls for rest, never less than NIOSH says."""
    floor = MIN_DRINK_IN_HEAT_L_PER_H if work_min_per_hour < 60 else MIN_DRINK_L_PER_H
    return min(MAX_DRINK_L_PER_H, max(floor, sweat_l * SLOTS_PER_HOUR))


def _worth_keeping(slots: Sequence[int], minutes: Sequence[int], visit: int) -> list[int]:
    """Positions to keep once strain is counted.

    No block starts or ends mostly at rest, or lasts less than ``visit`` slots.
    """
    keep: list[int] = []
    block: list[int] = []
    for j in range(len(slots) + 1):
        if j == len(slots) or (block and slots[j] != slots[j - 1] + 1):
            working = [x for x in block if minutes[x] >= MIN_EDGE_WORK_MIN_PER_HOUR]
            if working and working[-1] - working[0] + 1 >= visit:
                keep += range(working[0], working[-1] + 1)
            block = []
        if j < len(slots):
            block.append(j)
    return keep


def _sweat_limit_time(
    grid: HeatGrid, slots: Sequence[int], sweat: Sequence[float], limit_l: float
) -> datetime | None:
    """When sweat since the last long break passes the ISO 7933 limit, if it does."""
    since_break = 0.0
    for j, i in enumerate(slots):
        if j and i - slots[j - 1] - 1 >= REHYDRATION_BREAK_SLOTS:
            since_break = 0.0
        since_break += sweat[j]
        if since_break > limit_l:
            return grid.slots.starts[i]
    return None


def _usual_by_task(grid: HeatGrid, base: int, request: PlanRequest) -> list[float]:
    """Hours inside limits for each task when tasks are spread evenly over the usual shift."""
    idx = [base + s for s in request.usual.slot_offsets()]
    total = sum(t.hours for t in request.tasks)
    return [
        t.hours / total * float(grid.lawful(t)[idx].sum()) / 60 / SLOTS_PER_HOUR
        for t in request.tasks
    ]


def _usual_outcome(
    grid: HeatGrid, base: int, request: PlanRequest, reordered_h: float
) -> UsualOutcome:
    """The usual shift against the same limits.

    Strain that builds up over the shift is taken off the plan and off ``reordered_h`` but
    not off ``inside_h``, so the gain from a plan is understated rather than overstated.
    """
    idx = [base + s for s in request.usual.slot_offsets()]
    scheduled = len(idx) / SLOTS_PER_HOUR
    banned = float(_stopped_share(grid, request)[idx].sum()) / SLOTS_PER_HOUR
    inside = sum(_usual_by_task(grid, base, request))
    return UsualOutcome(
        scheduled, banned, inside, max(0.0, scheduled - banned - inside), max(inside, reordered_h)
    )


def _stopped_share(grid: HeatGrid, request: PlanRequest) -> np.ndarray:
    """The part of the work that the law stops in every slot, with the tasks spread evenly."""
    total = sum(t.hours for t in request.tasks)
    return sum(t.hours / total * grid.stopped(t.exposure) for t in request.tasks)


def least_stopped_hours(grid: HeatGrid, days: Sequence[date], request: PlanRequest) -> float:
    """Hours the law alone would stop over ``days`` in the shift that loses fewest of them.

    One shift for all the days, as long as today's and within the site's own limits. It answers a
    site that stops only when the law says so: in Qatar, that can be at any hour.
    """
    usual, country = request.usual.slot_offsets(), grid.slots.site.country
    share, stopped = _stopped_share(grid, request), np.zeros(HORIZON_SLOTS + 1)
    for day in days:
        row = share[(base := grid.day_start(day)): base + HORIZON_SLOTS]
        stopped[1:len(row) + 1] += row
    upto = np.cumsum(stopped)
    a, b, c, d = _candidates(
        request, usual, _ban_slots(country, days), strict_breaks=country in calendar_ban.GCC_BANS
    )[0].T
    lost = (upto[b] - upto[a] + upto[d] - upto[c])[b - a + d - c == len(usual)]
    today = stopped[np.asarray(usual) + 1].sum()
    return float(min(today, lost.min(initial=np.inf))) / SLOTS_PER_HOUR


def reclaimable_hours(grid: HeatGrid, base: int, request: PlanRequest) -> float:
    """Hours in the usual shift that the ban stops and heat limits alone would allow.

    Scenario analysis only. This number never reaches a plan or a crew card.
    """
    idx = [base + s for s in request.usual.slot_offsets()]
    total = sum(t.hours for t in request.tasks)
    return sum(
        t.hours / total * float(grid.limit(t)[idx][grid.stopped(t.exposure)[idx]].sum()) / 60 / SLOTS_PER_HOUR
        for t in request.tasks
    )


def lightest(tasks: Sequence[Task]) -> Task:
    """The least demanding task, preferring outdoor work: the body has to meet the heat."""
    return min(tasks, key=lambda t: (not t.exposure.outdoor, t.category.met))


def new_arrival_minutes(
    grid: HeatGrid, slots: Sequence[int], task: Task, days_in: int, *, begun: int | None = None,
    crew: Sequence[int] = (), worth: Callable[[Sequence[int]], Any] = sum,
) -> list[int]:
    """Which slots new arrivals work in the heat, and for how long. ``days_in`` is 0 on their first day.

    ``begun`` is the slot they started in, if they have: their hours stay where they are, and count as used from
    then on, also when the shift is moved. ``crew`` is how long people used to the heat work on the same task, and
    nobody new to it works longer. ``worth`` says how much work a choice of slots comes to.

    NIOSH limits a new worker to 20% of the usual time in the heat on day one, rising by
    20% a day. We spend that allowance on the lightest task, in the coolest unbroken
    stretch of the shift, under the stricter Action Limit table. A shift that stays cool enough for
    that task is no time in the heat, and has no allowance to spend. Singapore's own steps are
    slower, and count on every day.
    """
    if not slots or days_in < 0:
        return [0] * len(slots)
    allowed = [int(grid.lawful(task, new_arrival=True)[i]) for i in slots]
    if crew:
        allowed = [min(m, most) for m, most in zip(allowed, crew)]
    if grid.slots.site.country != "SG" and cool_enough_for_anyone(grid, slots, [task] * len(slots)):
        return allowed
    ramp = acclimatization.allowed_fraction(Worker("new", days_on_job=days_in, acclimatized=False))
    take = min(len(slots), max(1, int(ramp * len(slots) + 1e-9)))  # round down: never over
    if grid.slots.site.country == "SG":
        take = min(take, singapore.hours_for_new_arrivals(days_in) * SLOTS_PER_HOUR)
        if task.exposure.sunny:
            allowed = [
                0 if singapore.too_soon_for_midday_sun(days_in, grid.slots.starts[i]) else m
                for i, m in zip(slots, allowed)
            ]

    def only(first: int, count: int) -> list[int]:
        return [m if first <= j < first + count else 0 for j, m in enumerate(allowed)]

    if begun is not None:
        first = next((j for j, i in enumerate(slots) if i >= begun), len(slots))
        used = slots[first] - begun if first < len(slots) else take
        return only(first, take - used)
    return max((only(s, take) for s in range(len(slots) - take + 1)), key=worth)


def cool_enough_for_anyone(grid: HeatGrid, slots: Sequence[int], tasks: Sequence[Task]) -> bool:
    """Whether people who aren't used to the heat could do these tasks without extra rest."""
    return bool(slots) and all(
        grid.load(task.exposure).wbgt_c[i] + grid.clothing_c + CLEARLY_COOL_C
        <= worktables.highest_wbgt(60, task.category, acclimatized=False)
        for i, task in zip(slots, tasks)
    )


def plan_day(grid: HeatGrid, day: date, request: PlanRequest) -> DayPlan:
    """The best lawful shift for one day on its own."""
    return plan_days(grid, [day], request)[0]


def plan_days(grid: HeatGrid, days: Sequence[date], request: PlanRequest) -> list[DayPlan]:
    """One shift pattern for all ``days``, with each day's own task order and rest."""
    usual = request.usual.slot_offsets()
    if not usual:
        raise ValueError("the usual shift has no working time")
    quota = task_slots(request.tasks, len(usual))
    tasks = [t for t, q in zip(request.tasks, quota) if q]
    quota = [q for q in quota if q]

    usable = [d for d in days if _covered(grid, d, usual)]
    minutes = np.zeros((len(usable), HORIZON_SLOTS, len(tasks)))
    for row, day in enumerate(usable):
        base = grid.day_start(day)
        span = min(HORIZON_SLOTS, len(grid.slots) - base)
        for k, task in enumerate(tasks):
            minutes[row, :span, k] = grid.lawful(task)[base:base + span] * SLOT_MINUTES / 60
    ban = _ban_slots(grid.slots.site.country, usable)
    in_gulf = grid.slots.site.country in calendar_ban.GCC_BANS
    pattern = _best_shape(
        *_halves(minutes, quota, tasks), *_candidates(request, usual, ban, strict_breaks=in_gulf)
    )

    plans = {
        day: _fill_day(grid, day, request, tasks, quota, pattern, minutes[row], (day - days[0]).days)
        for row, day in enumerate(usable)
        if pattern is None or _covered(grid, day, _slots_of(pattern))
    }
    worked = _hours_used(pattern, plans.values()) if pattern else None
    return [
        replace(plans[day], pattern=worked) if day in plans else _no_data(day, request)
        for day in days
    ]


def _hours_used(pattern: Shape, plans: Iterable[DayPlan]) -> Shape | None:
    """``pattern`` without the edges nobody works on any day: the hours to announce."""
    used = sorted({
        (s.start.replace(tzinfo=None) - datetime.combine(p.day, time())) // timedelta(minutes=SLOT_MINUTES)
        for p in plans for s in p.slots
    })
    visits = [
        (part[0], part[-1] + 1)
        for part in ([i for i in used if i < pattern[1]], [i for i in used if i >= pattern[1]])
        if part
    ]
    if not visits:
        return None
    (start, first_end), (second_start, finish) = visits[0], visits[-1]
    if len(visits) == 1:
        second_start = finish
    return start, first_end, second_start, finish


def _covered(grid: HeatGrid, day: date, offsets: Sequence[int]) -> bool:
    """Whether we have weather for every one of these half hours. We never plan across a gap."""
    base, last = grid.day_start(day), int(offsets[-1])
    if base is None or base + last >= len(grid.slots):
        return False
    elapsed = grid.slots.starts[base + last] - grid.slots.starts[base]
    return elapsed == last * timedelta(minutes=SLOT_MINUTES) and bool(
        grid.slots.valid[base + np.asarray(offsets)].all()
    )


def _no_data(day: date, request: PlanRequest) -> DayPlan:
    scheduled = len(request.usual.slot_offsets()) / SLOTS_PER_HOUR
    nothing = UsualOutcome(scheduled, 0.0, 0.0, 0.0, 0.0)
    return DayPlan(day, "no_data", (), nothing, 0.0, 36.8, 0.0, 0.0, None, 0.0, None)


def _ban_slots(country: str, days: Sequence[date]) -> tuple[int, int] | None:
    """Slots touched by a calendar ban in force on any of ``days``."""
    windows = [w for day in days if (w := calendar_ban.ban_window_today(country, day))]
    if not windows:
        return None
    start = min(t.hour * 60 + t.minute for t, _ in windows)
    end = max(t.hour * 60 + t.minute for _, t in windows)
    return start // SLOT_MINUTES, -(-end // SLOT_MINUTES)


def _candidates(
    request: PlanRequest, usual: Sequence[int], ban: tuple[int, int] | None, *, strict_breaks: bool
) -> tuple[np.ndarray, np.ndarray]:
    """Every pattern the site could run, and what each would cost in disruption.

    With ``strict_breaks`` the usual shift only counts if no stretch in it is too long.
    """
    n, today = len(usual), _shape_of(usual)
    legal_break = ban[1] - ban[0] if ban else 0
    longest_block = max(MAX_BLOCK_SLOTS, -(-n // 2))  # over ten hours, blocks must be longer
    longest_break = max(
        MAX_SPLIT_SLOTS if request.limits.split_ok else NORMAL_BREAK_SLOTS,
        today[2] - today[1],
        legal_break,
    )
    shapes = _shift_shapes(n, longest_block, longest_break)
    a, b, c, d = today
    stretch = d - a if c - b < MIN_BREAK_SLOTS else max(b - a, d - c)
    if not (shapes == np.array(today)).all(axis=1).any() and (
        stretch <= longest_block or not strict_breaks
    ):
        shapes = np.vstack([shapes, today])
    a, b, c, d = shapes.T
    fits = (
        (a >= request.limits.earliest_min / SLOT_MINUTES)
        & (d <= request.limits.latest_min / SLOT_MINUTES)
        & (d - a <= DAY_SLOTS - MIN_OVERNIGHT_REST_SLOTS)
    )
    # The usual shift is always a candidate: keeping it must be a choice, not an accident.
    fits |= (shapes == np.array(today)).all(axis=1)
    if ban and all(t.exposure.outdoor for t in request.tasks):
        # Law first: an outdoor crew is never called in for hours it may not work.
        fits &= ((b <= ban[0]) | (a >= ban[1])) & ((c == d) | (d <= ban[0]) | (c >= ban[1]))
    return shapes[fits], _preference_cost(shapes[fits], today, legal_break)


def _fill_day(
    grid: HeatGrid, day: date, request: PlanRequest, tasks: Sequence[Task],
    quota: Sequence[int], pattern: Shape | None, minutes: np.ndarray, days_ahead: int,
) -> DayPlan:
    """Put tasks and rest into the pattern for one day's weather, ``days_ahead`` of the first one.

    No pattern means no lawful shift fits the site's limits: the day has no work in it.
    """
    base = grid.day_start(day)

    def fill(shape: Shape) -> tuple[list[int], list[Task], Strain]:
        a, b, c, d = shape
        offsets = _slots_of(shape)
        every = base + offsets
        banned = grid.banned[every]
        shortest = min(MIN_BLOCK_SLOTS, b - a, d - c or b - a)
        worth = minutes[offsets]
        while True:
            order = _order_tasks(
                worth, quota, tasks, grid.load(Exposure.SUN).wbgt_c[every],
                new_block=(offsets == c) & (c > b),
                new_law=np.diff(banned, prepend=banned[:1]),
            )
            index = [int(i) for i, k in zip(every, order) if k != _AWAY]
            assigned = [tasks[k] for k in order if k != _AWAY]
            strain = fit_to_strain(grid, index, assigned)
            keep = _worth_keeping(index, strain.minutes, shortest)
            index, assigned = [index[j] for j in keep], [assigned[j] for j in keep]
            # Strain can leave too little work to justify a visit. Then nobody makes it, and
            # its tasks go to the other half of the day.
            visits = [every < base + b, every >= base + c]
            lost = [v for v in visits if (np.array(order)[v] != _AWAY).any()
                    and not np.isin(every[v], index).any()]
            if not lost:
                return index, assigned, strain.only(keep)
            worth = np.where(np.any(lost, axis=0)[:, None], 0.0, worth)

    usual_shape = _shape_of(request.usual.slot_offsets())
    index, assigned, strain = fill(pattern or (0, 0, 0, 0))
    at_usual_times = strain if pattern == usual_shape else fill(usual_shape)[2]
    outcome = _usual_outcome(
        grid, base, request, sum(at_usual_times.minutes) / 60 / SLOTS_PER_HOUR
    )
    unchanged = pattern == usual_shape and len(index) == len(_slots_of(usual_shape))
    worked, core, sweat = strain.minutes, strain.core_c, strain.sweat_l
    crew = request.crew
    newcomer_task = lightest(tasks) if crew.new_arrivals > 0 else None
    as_crew = newcomer_task is not None and cool_enough_for_anyone(grid, index, assigned)
    newcomers = (
        new_arrival_minutes(
            grid, index, newcomer_task, crew.new_arrival_day + days_ahead,
            crew=[m if t is newcomer_task else 60 for m, t in zip(worked, assigned)],
        )
        if newcomer_task and not as_crew else [0] * len(index)
    )

    slots = []
    for j, (i, task) in enumerate(zip(index, assigned)):
        limit = int(grid.lawful(task)[i])
        slots.append(PlannedSlot(
            start=grid.slots.starts[i],
            task=task,
            wbgt_c=float(grid.load(task.exposure).wbgt_c[i]),
            work_min_per_hour=worked[j],
            limit_min_per_hour=limit,
            eased=strain.eased[j],
            core_c=core[j],
            drink_l_per_h=drink_l_per_h(min(limit, worked[j]), sweat[j]),
            new_arrival_min_per_hour=newcomers[j],
            dark=bool(grid.slots.cossza[i] < _CIVIL_TWILIGHT_COS),
        ))
    inside = sum(worked) / 60 / SLOTS_PER_HOUR
    total = sum(t.hours for t in request.tasks)
    by_task = tuple(
        TaskHours(
            task=task,
            asked_h=task.hours / total * outcome.scheduled_h,
            usual_h=usual_h,
            plan_h=sum(m for m, t in zip(worked, assigned) if t is task) / 60 / SLOTS_PER_HOUR,
        )
        for task, usual_h in zip(request.tasks, _usual_by_task(grid, base, request))
    )
    sweat_limit = hydration.SWEAT_LIMIT_SHARE_OF_BODY_MASS * _VETERAN.weight_kg
    return DayPlan(
        day=day,
        status=_status(unchanged, inside, outcome),
        slots=tuple(slots),
        usual=outcome,
        inside_h=inside,
        peak_core_c=max(core, default=36.8),
        sweat_l=sum(sweat),
        sweat_limit_l=sweat_limit,
        sweat_limit_at=_sweat_limit_time(grid, index, sweat, sweat_limit),
        reclaimable_h=reclaimable_hours(grid, base, request),
        new_arrival_task=newcomer_task,
        new_arrivals_as_crew=as_crew,
        by_task=by_task,
        pattern=pattern,
    )


def _status(same_times: bool, inside_h: float, usual: UsualOutcome) -> str:
    if inside_h >= usual.scheduled_h - 1e-9 and same_times:
        return "as_usual"
    if inside_h < 0.25 * usual.scheduled_h:
        return "too_hot"
    return "cycles_only" if same_times else "moved"


@dataclass(frozen=True, slots=True)
class Lever:
    """One change the site could agree to, and what it would be worth per worker."""

    id: str
    gain_h: float
    request: PlanRequest  # the same question with the change made


def with_nights(request: PlanRequest) -> PlanRequest:
    """The same question for a site that may also work until 04:00."""
    latest = max(request.limits.latest_min, 28 * 60)
    return replace(request, limits=replace(request.limits, split_ok=True, latest_min=latest))


# A change that adds less than this to a person's day is not worth asking a site for.
WORTH_A_CHANGE_H = 0.25


def levers(grid: HeatGrid, days: Sequence[date], request: PlanRequest) -> list[Lever]:
    """What each concession would add, averaged over ``days``, largest first."""
    limits = request.limits
    options: dict[str, PlanRequest] = {
        "start_earlier": replace(
            request, limits=replace(limits, earliest_min=max(0, limits.earliest_min - 60))
        ),
        "split_shift": replace(
            request,
            limits=replace(limits, split_ok=True, latest_min=max(limits.latest_min, 22 * 60)),
        ),
        "night_work": with_nights(request),
        "shade_tasks": replace(
            request,
            tasks=tuple(
                replace(t, exposure=Exposure.SHADE) if t.exposure.sunny else t
                for t in request.tasks
            ),
        ),
    }
    if not days:
        return []
    now = sum(p.inside_h for p in plan_days(grid, days, request)) / len(days)
    found = []
    for key, option in options.items():
        if option == request:
            continue
        gain = sum(p.inside_h for p in plan_days(grid, days, option)) / len(days) - now
        if gain >= WORTH_A_CHANGE_H:
            found.append(Lever(key, gain, option))
    return sorted(found, key=lambda x: -x.gain_h)
