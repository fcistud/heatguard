"""The live board: what a crew does this minute, and until when.

The shift plan speaks in half hours and in minutes of work an hour. A crew needs one word: work, drink, rest
or stop. This module turns the first into the second for one day. It uses the plan's own grid, limits and walk
through the shift (``planner.fit_to_strain``). The plan has the crew do its tasks in turn, and the board
gives every task the whole shift, so for the same half hour the two can differ by one step.

* **Law first.** Outdoor work stops for a ban, whatever the heat.
* **Then the limits.** Where they allow no work, or body heat has built up too far, the signal is stop.
* **One stretch of work and one rest in every hour**, counted from the moment work starts.
* **A drink every 20 minutes** in the heat, and once an hour when it is cool.
* **No weather, no work.** A half hour we know nothing about is a stop.

Every task has a lane of its own, as if the crew did nothing else all day. People new to the heat have theirs.
"""
from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import date
from itertools import groupby

from . import calendar_ban, crew_card, planner
from .planner import HORIZON_SLOTS, HeatGrid, ShiftPattern, Task
from .slots import SLOT_MINUTES

WORK, REST, STOP, OFF = "work", "rest", "stop", "off"

HORIZON_MIN = HORIZON_SLOTS * SLOT_MINUTES
HOUR = 60
# Two minutes to drink, ending 20, 40 and 60 minutes into each hour of work. A crew at rest drinks as it rests.
DRINK_MINUTES, DRINK_AT = 2, (18, 38, 58)
COOL_L_PER_H, COOL_DRINK_ML = 0.3, 250  # up to this need, one drink an hour is enough
# Stops that come and go with the weather. A half hour of work squeezed between them helps nobody.
_WEATHER_STOPS = frozenset({"heat", "strain", "ban_heat"})


@dataclass(frozen=True, slots=True)
class Stretch:
    """One signal and why, in minutes after midnight on the board's day.

    Reasons for a rest: ``cycle`` or ``break``. For a stop: ``ban``, ``ban_heat`` (Qatar's law above its heat
    limit), ``heat``, ``strain`` (body heat has built up), ``new`` (new arrivals have done their hours) or
    ``no_weather``.
    """

    start_min: int
    end_min: int
    signal: str
    reason: str


@dataclass(frozen=True, slots=True)
class Lane:
    day: date
    task: Task
    new_arrivals: bool
    stretches: tuple[Stretch, ...]     # from midnight to 06:00 the next morning, with no gaps
    drinks: tuple[int, ...]            # when to drink, for DRINK_MINUTES each time
    drink_ml: int
    pace: tuple[int | None, ...]       # minutes of work an hour in each half hour, None off shift
    wbgt_c: tuple[float | None, ...]   # where this task is done


def lanes(
    grid: HeatGrid, day: date, shift: ShiftPattern, tasks: Sequence[Task],
    *, new_arrival_day: int | None = None, new_arrivals_from: int | None = None,
) -> tuple[Lane, ...]:
    """A lane for every task, then one for new arrivals if they need their own.

    ``new_arrival_day`` is their day in the heat, 0 on the first, and None when nobody is new.
    ``new_arrivals_from`` is the minute their hours began, once they have: a new forecast must not hand
    them a second share later in the day.
    """
    base = grid.day_start(day)
    if base is None:
        raise ValueError(f"no weather for {day}")
    on = [s for s in shift.slot_offsets() if s < HORIZON_SLOTS]
    known = [s for s in on if base + s < len(grid.slots) and grid.slots.valid[base + s]]
    crews = [_crew(grid, base, known, task) for task in tasks]
    out = [_lane(grid, base, shift, task, *crew, new_arrivals=False) for task, crew in zip(tasks, crews)]
    index = [base + s for s in known]
    if new_arrival_day is not None and not all(
        planner.cool_enough_for_anyone(grid, index, [task] * len(index)) for task in tasks
    ):
        task = planner.lightest(tasks)
        pace, why, _ = crews[list(tasks).index(task)]
        theirs = _new_arrivals(grid, base, known, task, new_arrival_day, new_arrivals_from, pace, why)
        out.append(_lane(grid, base, shift, task, *theirs, new_arrivals=True))
    return tuple(out)


# For each half hour of the shift: minutes of work an hour, why there are none, and litres to drink an hour.
Hours = tuple[dict[int, int], dict[int, str], dict[int, float]]


def _crew(grid: HeatGrid, base: int, known: list[int], task: Task) -> Hours:
    allowed = {s: int(grid.lawful(task)[base + s]) for s in known}
    # Where no work is allowed the crew rests in the shade. An equal task that is not the same one makes
    # the walk count its hours afresh from there.
    pause = replace(task)
    walk = planner.fit_to_strain(
        grid, [base + s for s in known], [task if allowed[s] else pause for s in known]
    )
    pace: dict[int, int] = {}
    why: dict[int, str] = {}
    need: dict[int, float] = {}
    for s, minutes, sweat in zip(known, walk.minutes, walk.sweat_l):
        pace[s] = minutes
        need[s] = planner.drink_l_per_h(min(allowed[s], minutes), sweat)
        if not minutes:
            why[s] = "strain" if allowed[s] else _why_not(grid, base + s, task)
    for run in _runs([s for s in known if pace[s]]):
        if len(run) == 1 and {why.get(run[0] - 1), why.get(run[0] + 1)} & _WEATHER_STOPS:
            pace[run[0]], why[run[0]] = 0, "heat"
    return pace, why, need


def _new_arrivals(
    grid: HeatGrid, base: int, known: list[int], task: Task, days_in: int, from_min: int | None,
    crew: dict[int, int], crew_why: dict[int, str],
) -> Hours:
    """``crew`` is the pace of people used to the heat on the same task. Nobody new to it works faster."""
    begun = None if from_min is None else base + from_min // SLOT_MINUTES
    minutes = planner.new_arrival_minutes(
        grid, [base + s for s in known], task, days_in, begun, [crew[s] for s in known]
    )
    pace = dict(zip(known, minutes))
    worked = [s for s in known if pace[s]]

    def reason(s: int) -> str:
        if not grid.lawful(task, new_arrival=True)[base + s]:
            return _why_not(grid, base + s, task)
        return crew_why.get(s, "new") if worked and worked[0] < s < worked[-1] else "new"

    why = {s: reason(s) for s in known if not pace[s]}
    return pace, why, {s: planner.drink_l_per_h(min(m, 59), 0.0) for s, m in pace.items()}


def _why_not(grid: HeatGrid, i: int, task: Task) -> str:
    """Why no work is allowed in a half hour."""
    if not grid.stopped(task.exposure)[i]:
        return "heat"
    slots = grid.slots
    by_calendar = calendar_ban.is_block_banned(slots.site.country, slots.starts[i], slots.minutes)
    return "ban" if by_calendar else "ban_heat"


def _runs(slots: Sequence[int]) -> list[list[int]]:
    """Half hours grouped into unbroken runs."""
    return [[s for _, s in run] for _, run in groupby(enumerate(slots), key=lambda js: js[1] - js[0])]


def _lane(
    grid: HeatGrid, base: int, shift: ShiftPattern, task: Task,
    pace: dict[int, int], why: dict[int, str], need: dict[int, float], *, new_arrivals: bool,
) -> Lane:
    """Write the signals out minute by minute, then join the minutes that are alike."""
    begin, end = shift.start_min, min(shift.end_min, HORIZON_MIN)
    on = set(shift.slot_offsets())
    minute: list[tuple[str, str]] = [(OFF, "")] * HORIZON_MIN
    for m in range(begin, end):
        s = m // SLOT_MINUTES
        if s in why:
            minute[m] = STOP, why[s]
        elif s in on:
            minute[m] = STOP, "no_weather"  # replaced below wherever work is allowed
        elif base + s < len(grid.slots) and grid.stopped(task.exposure)[base + s]:
            minute[m] = STOP, _why_not(grid, base + s, task)
        else:
            minute[m] = REST, "break"

    drinks: list[int] = []
    for run in _runs(sorted(s for s, minutes in pace.items() if minutes)):
        start, finish = max(begin, run[0] * SLOT_MINUTES), min(end, (run[-1] + 1) * SLOT_MINUTES)
        for hour in range(start, finish, HOUR):
            least, resting = HOUR, False
            for m in range(hour, min(hour + HOUR, finish)):
                least = min(least, pace[m // SLOT_MINUTES])
                resting = resting or m - hour >= least
                minute[m] = (REST, "cycle") if resting else (WORK, "")
            drinks += [
                hour + at for at in DRINK_AT
                if hour + at + DRINK_MINUTES <= finish and minute[hour + at][0] == WORK
                and (at == DRINK_AT[-1] or need[(hour + at) // SLOT_MINUTES] > COOL_L_PER_H)
            ]
    stretches, m = [], 0
    for (signal, reason), run in groupby(minute):
        length = sum(1 for _ in run)
        stretches.append(Stretch(m, m + length, signal, reason))
        m += length

    most = max((need[s] for s, minutes in pace.items() if minutes), default=0.0)
    heat = grid.load(task.exposure).wbgt_c[base:base + HORIZON_SLOTS]
    return Lane(
        day=grid.slots.starts[base].date(),
        task=task,
        new_arrivals=new_arrivals,
        stretches=tuple(stretches),
        drinks=tuple(drinks),
        drink_ml=crew_card.drink_ml(most) if most > COOL_L_PER_H else COOL_DRINK_ML,
        pace=tuple(pace.get(s) for s in range(HORIZON_SLOTS)),
        wbgt_c=tuple(float(x) if math.isfinite(x) else None for x in heat),
    )
