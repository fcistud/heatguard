"""A site's own heat-meter log, held against what the live board would have shown.

For every reading there are two figures of ours, both for the same half hour and kind of place:

* **from the weather alone**, as on a board that nobody has typed a reading into.
* **with the meter read every hour**: the last thing the board showed before this reading, when the one before it
  was an hour old. By then it has also learned from the readings of earlier days.

The live board also uses the nearest airport's last report, or Singapore's heat meters. Our records of past weather
don't have those, so a log is replayed without them.

:data:`MARKS` were set before we had seen any site's log.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np

from . import site_meter
from .slots import SlotSeries, heat_load
from .types import Exposure

HOUR = timedelta(hours=1)
NEAR_C = 1.0  # an hour this close below the site's stop line, or above it, puts a stop to the test

# What we call close enough, and how much of a log it takes to say so.
MARKS = {"average_c": 0.5, "within_1c_pct": 70, "missed_pct": 5, "days": 20, "near_hours": 60}


@dataclass(frozen=True, slots=True)
class Replay:
    """One row a half hour that has a reading. Several readings in the same half hour are averaged."""

    starts: tuple[datetime, ...]
    meter_c: np.ndarray
    alone_c: np.ndarray
    hourly_c: np.ndarray


def replay(slots: SlotSeries, place: Exposure, readings: Sequence[tuple[datetime, float]]) -> Replay:
    """What the board would have shown at each of these readings. Those we have no weather for are left out."""
    figure = heat_load(slots, place).wbgt_c
    begins = np.array([start.timestamp() for start in slots.starts])
    read: dict[int, list[float]] = defaultdict(list)
    for at, wbgt_c in readings:
        i = int(np.searchsorted(begins, at.timestamp(), side="right")) - 1
        if i >= 0 and at.timestamp() < begins[i] + slots.minutes * 60 and np.isfinite(figure[i]):
            read[i].append(wbgt_c)

    here = sorted(read)
    starts = tuple(slots.starts[i] for i in here)
    meter = np.array([np.mean(read[i]) for i in here])
    alone = figure[here]
    past = [site_meter.PastReading(at, float(above), place) for at, above in zip(starts, meter - alone)]
    usual = alone + site_meter.usually_above(past, starts)
    hourly, last = usual.copy(), 0
    for k, start in enumerate(starts):
        while last < k and starts[last] <= start - HOUR:
            last += 1
        before = last - 1  # the newest reading that is an hour old
        if before >= 0 and start - starts[before] < site_meter.OLDEST:
            hourly[k] += (meter[before] - usual[before]) * site_meter.fade(start - starts[before])
    return Replay(starts, meter, alone, hourly)


def how_close(figure_c: np.ndarray, meter_c: np.ndarray) -> dict:
    """How far our figure was from the meter's. Below zero means that ours was too cool."""
    gap = figure_c - meter_c
    return {
        "average_c": round(float(gap.mean()), 1) + 0.0,
        "typical_c": round(float(np.median(abs(gap))), 1),
        "within_1c_pct": round(float((abs(gap) <= 1).mean() * 100)),
        "within_2c_pct": round(float((abs(gap) <= 2).mean() * 100)),
    }


def stops(starts: Sequence[datetime], figure_c: np.ndarray, meter_c: np.ndarray, line_c: float, early_c: float):
    """By the hour: when the meter was at the site's stop line, when it came near it, and when the board was.

    The board acts ``early_c`` before its figure gets there. Returns, for each hour with a reading, its first half
    hour's place in the log and those three answers.
    """
    hours: dict[datetime, list[int]] = defaultdict(list)
    for k, start in enumerate(starts):
        hours[start.replace(minute=0)].append(k)
    meter, board = np.round(meter_c, 1), np.round(figure_c + early_c, 1)
    return [
        (ks[0], bool((meter[ks] >= line_c).any()), bool((meter[ks] >= line_c - NEAR_C).any()),
         bool((board[ks] >= line_c).any()))
        for _, ks in sorted(hours.items())
    ]
