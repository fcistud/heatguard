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
from .types import Exposure

_LTR_START, _END = "\u2066", "\u2069"  # keep "04:30-09:30" in order inside Arabic text
_OWN_START = "\u2068"  # the same for typed text, which may itself be Arabic


@lru_cache(maxsize=1)
def phrases() -> dict[str, dict]:
    return json.loads(data_file("crew_card_phrases.json").read_text(encoding="utf-8"))["languages"]


def languages() -> list[dict]:
    """What the product can offer, and which wordings nobody has checked yet."""
    return [
        {"code": code, "name": p["name"], "rtl": p["rtl"], "reviewed": p["review"] == "reviewed"}
        for code, p in phrases().items()
    ]


def board_words() -> list[dict]:
    """What the live board says to the crew, in every language."""
    return [
        language | {signal: phrases()[language["code"]][f"board_{signal}"]
                    for signal in ("work", "rest", "drink", "stop")}
        for language in languages()
    ]


def _span(start: datetime, end: datetime, rtl: bool) -> str:
    text = f"{start:%H:%M}-{end:%H:%M}"
    return f"{_LTR_START}{text}{_END}" if rtl else text


def _contact(typed: str, rtl: bool) -> str:
    """Without the marks, "+971 50 000 0000" reads "0000 000 50 971+" in Arabic and Urdu."""
    return f"{_OWN_START}{typed}{_END}" if rtl and typed else typed


def water_ml_per_20_min(slots: Sequence[PlannedSlot]) -> int:
    """The shift's highest hourly need as one simple amount."""
    return drink_ml(max((s.drink_l_per_h for s in slots), default=0.0))


def drink_ml(l_per_h: float) -> int:
    """An hour's need shared between a drink every 20 minutes, rounded up to 50 ml.

    Capped at 450 ml because more than about 1.4 L an hour is dangerous in itself.
    """
    return max(150, min(450, math.ceil(l_per_h * 1000 / 3 / 50) * 50))


def notice(
    plan: DayPlan, *, site_name: str, country: str, language: str = "en", contact: str = "",
) -> dict:
    """The card in its parts, in the order they are read. ``text`` is the same thing to send."""
    p = phrases()[language]
    rtl = p["rtl"]
    stay_out = not plan.slots
    indoors = any(t.task.exposure is Exposure.INDOOR for t in plan.by_task)
    parts: dict = {
        "title": p["title"],
        "site": site_name,
        "date": f"{plan.day:%d/%m/%Y}",
        "work": p["work"],
        "times": [] if stay_out else [_span(a, b, rtl) for a, b in plan.blocks()],
        "too_hot": p["too_hot_indoors" if indoors else "too_hot"] if stay_out else None,
        "ban": None,
        "rows": [],
        "water": None,
        "new_workers": None,
        "signs": p["signs"],
        "emergency": p["emergency"].format(contact=_contact(contact.strip(), rtl) or p["contact_blank"]),
    }
    window = calendar_ban.ban_window_today(country, plan.day)
    if window:
        begin, finish = (datetime.combine(plan.day, t) for t in window)
        parts["ban"] = p["ban"].format(range=_span(begin, finish, rtl))
    if not stay_out:
        for run in plan.stretches():
            work = run[0].work_min_per_hour
            parts["rows"].append({
                "times": _times(run, rtl), "task": run[0].task.name if work else None,
                "how": _how(p, work), "work_min": work,
            })
        parts["water"] = p["water"].format(ml=water_ml_per_20_min(plan.slots))
        parts["new_workers"] = _new_workers(plan, p)
    return parts | {"text": _as_text(parts)}


def render(plan: DayPlan, **who: str) -> str:
    """The card as plain text, one instruction per line."""
    return notice(plan, **who)["text"]


def _as_text(n: dict) -> str:
    lines = [f"{n['title']} · {n['site']} · {n['date']}"]
    if n["too_hot"]:
        lines += ["", *filter(None, [n["ban"], n["too_hot"]])]
    else:
        lines += [f"{n['work']}: {', '.join(n['times'])}", *filter(None, [n["ban"]]), ""]
        lines += [f"{r['times']}  {r['task']}: {r['how']}" if r["task"] else f"{r['times']}  {r['how']}"
                  for r in n["rows"]]
        lines += ["", n["water"], *filter(None, [n["new_workers"]])]
    return "\n".join([*lines, "", n["signs"], n["emergency"]])


def _new_workers(plan: DayPlan, p: dict) -> str | None:
    """Their own hours, or that they have none. Nothing when nobody is new, or they work as the crew does."""
    new = [
        (_times(run, p["rtl"]), _task(p, plan.new_arrival_task, min(s.new_arrival_min_per_hour for s in run)))
        for run in plan.new_arrival_blocks()
    ]
    if new:
        *earlier, (times, task) = new
        before = "".join(f"{t} ({what}), " for t, what in earlier)
        return p["new_workers"].format(range=before + times, task=task)
    return p["new_workers_none"] if plan.new_arrival_task and not plan.new_arrivals_as_crew else None


def _times(run: Sequence[PlannedSlot], rtl: bool) -> str:
    return _span(run[0].start, run[-1].start + timedelta(minutes=SLOT_MINUTES), rtl)


def _how(p: dict, work_min: int) -> str:
    if work_min == 0:
        return p["rest_only"]
    return p["steady"] if work_min >= 60 else p["cycle"].format(work=work_min, rest=60 - work_min)


def _task(p: dict, task: Task, work_min: int) -> str:
    return f"{task.name}: {_how(p, work_min)}" if work_min else _how(p, work_min)
