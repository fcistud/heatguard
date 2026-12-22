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
from itertools import groupby

from . import calendar_ban
from ._paths import data_file
from .planner import DayPlan, PlannedSlot
from .slots import SLOT_MINUTES

_STEP = timedelta(minutes=SLOT_MINUTES)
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


def _stretches(slots: Sequence[PlannedSlot]) -> list[tuple[datetime, datetime, PlannedSlot]]:
    """Merge neighbouring slots that carry the same instruction."""
    out: list[tuple[datetime, datetime, PlannedSlot]] = []
    for s in slots:
        if out:
            start, end, last = out[-1]
            same = (last.task, last.work_min_per_hour) == (s.task, s.work_min_per_hour)
            if end == s.start and same:
                out[-1] = (start, s.start + _STEP, last)
                continue
        out.append((s.start, s.start + _STEP, s))
    return out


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
        for start, end, slot in _stretches(plan.slots):
            if slot.work_min_per_hour == 0:
                how = p["rest_only"]
                lines.append(f"{_span(start, end, rtl)}  {how}")
                continue
            how = _cycle(p, slot.work_min_per_hour)
            lines.append(f"{_span(start, end, rtl)}  {slot.task.name}: {how}")
        lines += ["", p["water"].format(ml=water_ml_per_20_min(plan.slots))]
        new = _new_worker_window(plan)
        if new:
            start, end, minutes = new
            lines.append(p["new_workers"].format(
                range=_span(start, end, rtl),
                task=f"{plan.new_arrival_task.name}: {_cycle(p, minutes)}",
            ))
    lines += ["", p["signs"], p["emergency"].format(contact=contact.strip() or p["contact_blank"])]
    if ban and plan.status == "too_hot":
        lines.insert(2, ban)
    return "\n".join(lines)


def _cycle(p: dict, work_min: int) -> str:
    if work_min >= 60:
        return p["steady"]
    return p["cycle"].format(work=work_min, rest=60 - work_min)


def _new_worker_window(plan: DayPlan) -> tuple[datetime, datetime, int] | None:
    """The unbroken stretch in which new arrivals may work, and its strictest cycle."""
    for on, group in groupby(plan.slots, key=lambda s: s.new_arrival_min_per_hour > 0):
        if on:
            run = list(group)
            strictest = min(s.new_arrival_min_per_hour for s in run)
            return run[0].start, run[-1].start + _STEP, strictest
    return None
