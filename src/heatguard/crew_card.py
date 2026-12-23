"""Crew card: one day's plan as a short message a supervisor can print or send.

No app, no login, no tracking: the plan reaches the crew as text in their language. The
wording lives in ``data/crew_card_phrases.json``. Everything except English is a draft
until a fluent speaker signs it off there, and the product says so wherever it is shown.

The card carries instructions only. Analysis such as reclaimable ban hours never appears
on it.
"""
from __future__ import annotations

import json
import math
from collections.abc import Sequence
from datetime import datetime, timedelta
from functools import lru_cache

from . import calendar_ban
from ._paths import data_file
from .planner import DayPlan, PlannedSlot, Task
from .slots import SLOT_MINUTES

_LTR_START, _LTR_END = "\u2066", "\u2069"  # keep "04:30-09:30" in order inside Arabic text


@lru_cache(maxsize=1)
def phrases() -> dict[str, dict]:
    return json.loads(data_file("crew_card_phrases.json").read_text(encoding="utf-8"))["languages"]


def languages() -> list[dict]:
    """What the product can offer, and which wordings nobody has checked yet."""
    return [
        {"code": code, "name": p["name"], "rtl": p["rtl"], "reviewed": p["review"] == "reviewed"}
        for code, p in phrases().items()
    ]


def _span(start: datetime, end: datetime, rtl: bool) -> str:
    text = f"{start:%H:%M}-{end:%H:%M}"
    return f"{_LTR_START}{text}{_LTR_END}" if rtl else text


def water_ml_per_20_min(slots: Sequence[PlannedSlot]) -> int:
    """The shift's highest hourly need as one simple amount, rounded up to 50 ml.

    Capped at 450 ml because more than about 1.4 L an hour is dangerous in itself.
    """
    per_hour = max((s.drink_l_per_h for s in slots), default=0.0)
    return max(150, min(450, math.ceil(per_hour * 1000 / 3 / 50) * 50))


def render(
    plan: DayPlan, *, site_name: str, country: str, language: str = "en", contact: str = "",
) -> str:
    """The card as plain text, one instruction per line."""
    p = phrases()[language]
    rtl = p["rtl"]
    lines = [f"{p['title']} · {site_name} · {plan.day:%d/%m/%Y}"]

    window = calendar_ban.ban_window_today(country, plan.day)
    ban = None
    if window:
        begin, finish = (datetime.combine(plan.day, t) for t in window)
        ban = p["ban"].format(range=_span(begin, finish, rtl))

    if plan.status == "too_hot" or not plan.slots:
        lines += ["", p["too_hot"]]
    else:
        blocks = ", ".join(_span(a, b, rtl) for a, b in plan.blocks())
        lines += [f"{p['work']}: {blocks}"]
        if ban:
            lines.append(ban)
        lines.append("")
        for run in plan.stretches():
            what = _task(p, run[0].task, run[0].work_min_per_hour)
            lines.append(f"{_times(run, rtl)}  {what}")
        lines += ["", p["water"].format(ml=water_ml_per_20_min(plan.slots))]
        new = [
            (_times(run, rtl), _task(p, plan.new_arrival_task, min(s.new_arrival_min_per_hour for s in run)))
            for run in plan.new_arrival_blocks()
        ]
        if new:
            *earlier, (times, task) = new
            before = "".join(f"{t} ({what}), " for t, what in earlier)
            lines.append(p["new_workers"].format(range=before + times, task=task))
        elif plan.new_arrival_task and not plan.new_arrivals_as_crew:
            lines.append(p["new_workers_none"])
    lines += ["", p["signs"], p["emergency"].format(contact=contact.strip() or p["contact_blank"])]
    if ban and plan.status == "too_hot":
        lines.insert(2, ban)
    return "\n".join(lines)


def _times(run: Sequence[PlannedSlot], rtl: bool) -> str:
    return _span(run[0].start, run[-1].start + timedelta(minutes=SLOT_MINUTES), rtl)


def _task(p: dict, task: Task, work_min: int) -> str:
    if work_min == 0:
        return p["rest_only"]
    how = p["steady"] if work_min >= 60 else p["cycle"].format(work=work_min, rest=60 - work_min)
    return f"{task.name}: {how}"
