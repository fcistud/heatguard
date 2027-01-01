"""What a heat meter at the site says about our figure there: for the rest of today, and on the days after.

* **A reading replaces our figure** for its own half hour. What it added or took off then fades over a few
  hours, as the weather moves on.
* **A site keeps part of its difference.** A walled yard reads higher than an open field day after day. So we
  add what the readings of the last 30 days showed at about the same time of day. Yesterday counts for more than
  last week, and with only a few days to go by we add less than they showed.
* **The past can only raise the figure.** A site that used to read lower than we say gets no extra work from
  that. Somebody has to measure it today.

The numbers were chosen on the Gulf's summer of 2025 and then tried on 2024, on 2026 and on Singapore's heat
sensors: ``scripts/now_check.py``.
"""
from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta

import numpy as np

from .slots import SlotSeries
from .types import Exposure

FADE_HOURS, OLDEST = 2.0, timedelta(hours=6)     # today's reading
KEEP_DAYS, NEAR_HOURS, HELD_BACK = 30, 4.0, 1.0  # the days before
# One reading that is further off than this is a slip of the finger or a meter in the wrong place.
MOST_C = 4.0


@dataclass(frozen=True, slots=True)
class PastReading:
    """What the meter read above our figure, leaving out all that the site's own meter had added to it."""

    at: datetime  # in the site's own time
    above_c: float
    place: Exposure = Exposure.SUN


def fade(since: timedelta) -> float:
    """How much of a reading still holds this long after it, or held this long before."""
    return math.exp(-abs(since.total_seconds()) / 3600 / FADE_HOURS)


def usually_above(past: Iterable[PastReading], starts: Sequence[datetime]) -> np.ndarray:
    """How far above our figure the site tends to read at each of these times. Never below zero.

    Only days before a time's own day count for it. Readings in the sun and in the shade are kept apart, and
    the larger difference counts for the whole site.
    """
    places: dict[Exposure, list[PastReading]] = defaultdict(list)
    for one in past:
        places[one.place].append(one)
    return np.max([np.zeros(len(starts)), *(_in_one_place(x, starts) for x in places.values())], axis=0)


def _in_one_place(past: Iterable[PastReading], starts: Sequence[datetime]) -> np.ndarray:
    by_day: dict[date, list[tuple[float, float]]] = defaultdict(list)
    for one in past:
        above = max(-MOST_C, min(MOST_C, one.above_c))
        by_day[one.at.date()].append((one.at.hour + one.at.minute / 60, above))
    whole, behind = np.zeros(len(starts)), np.zeros(len(starts))
    hours = np.array([t.hour + t.minute / 60 for t in starts])
    days = np.array([t.date().toordinal() for t in starts])
    for day, readings in by_day.items():
        ago = days - day.toordinal()
        on = (ago >= 1) & (ago <= KEEP_DAYS)
        if not on.any():
            continue
        at, above = np.array(readings).T
        apart = abs(hours[on][:, None] - at)
        near = np.maximum(0.0, 1 - np.minimum(apart, 24 - apart) / NEAR_HOURS)
        share, best = near.sum(1), near.max(1)
        mean = np.divide(near @ above, share, out=np.zeros(len(share)), where=share > 0)
        whole[on] += best / ago[on] * mean
        behind[on] += best / ago[on]
    return whole / (behind + HELD_BACK)


def spread(
    slots: SlotSeries, place: Exposure, figure_c: np.ndarray, measured_c: float, at: datetime, fades=fade
) -> dict[Exposure, np.ndarray] | None:
    """What to add to our figure in every slot once somebody has measured it: all of the difference in that
    half hour, and less the further away in time.

    ``figure_c`` is what we would have shown for the kind of place it was measured in. A reading above it raises
    every place. One below it only counts for the same kind of place: a cloud over the meter cools nobody who was
    in the shade already. None when we have no figure for that half hour.
    """
    here = slot_at(slots, at)
    if here is None or not np.isfinite(figure_c[here]):
        return None
    step = timedelta(minutes=slots.minutes)
    away = [max(start - at, at - start - step, timedelta(0)) for start in slots.starts]
    extra = (measured_c - figure_c[here]) * np.array([fades(x) for x in away])
    return {where: extra if where is place else np.maximum(extra, 0.0) for where in Exposure}


def slot_at(slots: SlotSeries, at: datetime) -> int | None:
    """The slot a moment falls in."""
    step = timedelta(minutes=slots.minutes)
    return next((i for i, start in enumerate(slots.starts) if start <= at < start + step), None)
