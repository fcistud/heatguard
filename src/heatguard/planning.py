"""Planner service: a site's answers in, a plan, a crew card or a season check out.

Joins the pure engine (``planner``, ``season_check``, ``crew_card``, ``meter``) to weather and
the site list. Nothing a customer types is stored or logged.
"""
from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from typing import Annotated, Literal

import numpy as np
import tzfpy
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from . import borders, calendar_ban, crew_card, meter, planner, season_check, singapore
from .sites import get_site
from .slots import SLOT_MINUTES, build_slots
from .types import Exposure, MetabolicCategory, Site
from .weather.live import ATTRIBUTION, LIVE, WeatherFeed

PLAN_DAYS = 4
MAX_TASKS = 4  # the task-order search grows with every extra task

COUNTRIES: dict[str, tuple[str, str | None]] = {  # name, time zone (None: look it up)
    "AE": ("United Arab Emirates", "Asia/Dubai"),
    "SA": ("Saudi Arabia", "Asia/Riyadh"),
    "QA": ("Qatar", "Asia/Qatar"),
    "KW": ("Kuwait", "Asia/Kuwait"),
    "OM": ("Oman", "Asia/Muscat"),
    "BH": ("Bahrain", "Asia/Bahrain"),
    "SG": ("Singapore", "Asia/Singapore"),
    "ZZ": ("Another country", None),
}
BORDER_TOWN_KM = 5     # our borders are rough, and towns like Al Ain and Buraimi touch
OFFSHORE_KM = 150      # platforms and islands lie well outside any border
NEAR_A_BAN_KM = 25     # "another country" this close to a Gulf state is probably a slip


class PlanningError(ValueError):
    """The request cannot be planned as asked. The message is written for the user."""


def _on_the_half_hour(value: int) -> int:
    if value % SLOT_MINUTES:
        raise ValueError("times must be on the hour or half hour")
    return value


def _one_line(value: str) -> str:
    """Names go on a printed card, so no line breaks or invisible control characters."""
    return " ".join("".join(c if c.isprintable() else " " for c in value).split())


Minute = Annotated[int, AfterValidator(_on_the_half_hour)]
Line = Annotated[str, AfterValidator(_one_line)]


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class SiteInput(_Input):
    """One of the listed cities (``key``), or any point with its country."""

    key: str | None = Field(None, max_length=40)
    name: Line = Field("", max_length=60)
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    country: Literal["AE", "SA", "QA", "KW", "OM", "BH", "SG", "ZZ"] | None = None


class UsualShiftInput(_Input):
    """Minutes after midnight. An end past 1440 is the next morning."""

    start_min: Minute = Field(..., ge=0, le=1410)
    end_min: Minute = Field(..., ge=60, le=1800)
    break_start_min: Minute | None = Field(None, ge=0, le=1800)
    break_min: Minute = Field(0, ge=0, le=480)

    @model_validator(mode="after")
    def _makes_sense(self) -> "UsualShiftInput":
        if self.end_min <= self.start_min:
            raise ValueError("the shift must end after it starts")
        hours = len(self.pattern().slot_offsets()) / planner.SLOTS_PER_HOUR
        if not 2 <= hours <= 12:
            raise ValueError("a shift must have between 2 and 12 working hours")
        return self

    def pattern(self) -> planner.ShiftPattern:
        return planner.ShiftPattern(
            self.start_min, self.end_min, self.break_start_min, self.break_min
        )


class LimitsInput(_Input):
    earliest_min: Minute = Field(240, ge=0, le=1410)
    latest_min: Minute = Field(1200, ge=60, le=1800)
    split_ok: bool = True

    @model_validator(mode="after")
    def _makes_sense(self) -> "LimitsInput":
        if self.latest_min - self.earliest_min < 120:
            raise ValueError("leave at least two hours between the earliest start and latest finish")
        return self


class TaskInput(_Input):
    name: Line = Field(..., min_length=1, max_length=40)
    intensity: Literal["light", "moderate", "heavy", "very_heavy"]
    place: Literal["sun", "shade", "indoor"]
    hours: float = Field(..., gt=0, le=12)
    critical: bool = Field(False, description="the programme waits for it: gets the best hours")


class CrewInput(_Input):
    size: int = Field(50, ge=1, le=100_000)
    new_arrivals: int = Field(0, ge=0, le=100_000)
    new_arrival_day: int = Field(0, ge=-1, le=13, description=(
        "their day in the heat on the first day planned: 0 = the first, -1 = they start the day after"
    ))

    @model_validator(mode="after")
    def _makes_sense(self) -> "CrewInput":
        if self.new_arrivals > self.size:
            raise ValueError("new arrivals cannot outnumber the crew")
        return self


class ShiftQuestion(_Input):
    """What both the planner and the season check need to know."""

    site: SiteInput
    usual: UsualShiftInput
    limits: LimitsInput = LimitsInput()
    tasks: list[TaskInput] = Field(..., min_length=1, max_length=MAX_TASKS)
    crew: CrewInput = CrewInput()
    meter_offset_c: float = Field(
        0.0, ge=-5, le=8, description="site WBGT meter reading minus our estimate, degC"
    )

    def to_request(self) -> planner.PlanRequest:
        return planner.PlanRequest(
            usual=self.usual.pattern(),
            limits=planner.Limits(
                self.limits.earliest_min, self.limits.latest_min, self.limits.split_ok
            ),
            tasks=tuple(
                planner.Task(
                    t.name, MetabolicCategory(t.intensity), Exposure(t.place), t.hours, t.critical
                )
                for t in self.tasks
            ),
            crew=planner.Crew(self.crew.size, self.crew.new_arrivals, self.crew.new_arrival_day),
        )


class PlanQuestion(ShiftQuestion):
    replay_from: date | None = Field(
        None, description="plan past days starting here instead of the coming days"
    )
    replay: bool = Field(False, description="plan the hottest days of last summer")
    emergency_contact: Line = Field("", max_length=40)


def resolve_site(spec: SiteInput) -> Site:
    """A listed city, or a point checked against the country whose law will apply."""
    if spec.key:
        try:
            return get_site(spec.key)
        except KeyError:
            raise PlanningError(f"Unknown city '{spec.key}'.") from None
    if spec.lat is None or spec.lon is None or spec.country is None:
        raise PlanningError("Give a listed city, or a latitude, a longitude and a country.")
    name, tz = COUNTRIES[spec.country]
    # The time zone map follows the border with Malaysia, which our own rough borders leave out.
    in_singapore = tzfpy.get_tz(spec.lon, spec.lat) == COUNTRIES["SG"][1]
    away = borders.distances_km(spec.lat, spec.lon)
    nearest = min(away, key=away.get)
    place = f"{'in' if away[nearest] == 0 else 'near'} {COUNTRIES[nearest][0]}"
    if spec.country == "SG":
        if not in_singapore:
            raise PlanningError("That point is not in Singapore. Check the country and the coordinates.")
    elif spec.country == "ZZ":
        if in_singapore:
            raise PlanningError(
                "That point is in Singapore. Choose Singapore as the country, so its heat rules apply."
            )
        if away[nearest] <= NEAR_A_BAN_KM:
            raise PlanningError(
                f"That point is {place}, which has a midday ban. Choose the country so the "
                "ban is applied."
            )
    elif away[spec.country] > (BORDER_TOWN_KM if away[nearest] == 0 else OFFSHORE_KM):
        where = f"{place}, not {name}" if away[nearest] <= OFFSHORE_KM else f"not in {name}"
        raise PlanningError(
            f"That point is {where}. Check the country and the coordinates: they decide which "
            "midday ban applies."
        )
    tz = tz or tzfpy.get_tz(spec.lon, spec.lat)
    return Site(spec.name or "Your site", spec.lat, spec.lon, 0, tz, spec.country)


# --- heat grids -----------------------------------------------------------------

_MAX_GRIDS = 16
_grids: OrderedDict[tuple, planner.HeatGrid] = OrderedDict()

# One answer is worked out at a time, and the weather for it is fetched before its turn. Python's
# threads can't compute side by side, and six at once took five times as long as one by one.
_TURN = threading.Lock()


def _grid(site: Site, feed: WeatherFeed, meter_offset_c: float) -> planner.HeatGrid:
    """Heat limits for a site's weather, shared by requests that only differ in the shift."""
    key = (site.lat, site.lon, site.country, feed.source, feed.as_of, meter_offset_c)
    if key not in _grids:
        _grids[key] = planner.HeatGrid(build_slots(feed.samples, site), meter_offset_c=meter_offset_c)
        if len(_grids) > _MAX_GRIDS:
            _grids.popitem(last=False)
    _grids.move_to_end(key)
    return _grids[key]


# --- plan -----------------------------------------------------------------------


def _hours(value: float) -> float:
    return round(value, 1) + 0.0  # no "-0.0"


def _site_payload(site: Site, spec: SiteInput) -> dict:
    return {
        "key": spec.key,
        "name": spec.name or site.name,
        "country": site.country,
        "country_name": COUNTRIES[site.country][0],
        "lat": round(site.lat, 2),
        "lon": round(site.lon, 2),
    }


def _legal_payload(country: str, year: int) -> dict:
    if country == "SG":
        return {"known": True, "description": singapore.IN_WORDS}
    known = country in calendar_ban.GCC_BANS
    return {
        "known": known,
        "description": calendar_ban.in_words(country, year) if known else (
            "HeatGuard has no heat rules on file for this country. Check local law first."
        ),
    }


def _weather_payload(feed: WeatherFeed) -> dict:
    return {
        "source": feed.source,
        "as_of": feed.as_of.isoformat(),
        "attribution": ATTRIBUTION,
    }


def _strip(grid: planner.HeatGrid, day: date, request: planner.PlanRequest) -> list[dict]:
    """The day in half hours for a chart: heat, the ban, and what the usual shift allows."""
    base = grid.day_start(day)
    worked = set(request.usual.slot_offsets())
    total = sum(t.hours for t in request.tasks)
    wbgt = grid.load(Exposure.SUN).wbgt_c
    out = []
    for s in range(min(planner.HORIZON_SLOTS, len(grid.slots) - base)):
        i = base + s
        allowed = sum(t.hours * float(grid.lawful(t)[i]) for t in request.tasks) / total
        out.append({
            "min": s * SLOT_MINUTES,
            "wbgt_c": round(float(wbgt[i]), 1) if math.isfinite(wbgt[i]) else None,
            "banned": bool(grid.banned[i]),
            "usual_work_min": round(allowed) if s in worked else None,
        })
    return out


def _day_payload(
    grid: planner.HeatGrid, plan: planner.DayPlan, request: planner.PlanRequest,
    site_name: str, contact: str,
) -> dict:
    country = grid.slots.site.country
    window = calendar_ban.ban_window_today(country, plan.day)
    step = timedelta(minutes=SLOT_MINUTES)
    midnight = datetime.combine(plan.day, datetime.min.time())

    def minute(t: datetime) -> int:
        return int((t.replace(tzinfo=None) - midnight).total_seconds() // 60)

    return {
        "date": plan.day.isoformat(),
        "status": plan.status,
        "ban": {"start_min": _minutes(window[0]), "end_min": _minutes(window[1])} if window else None,
        "blocks": [{"start_min": minute(a), "end_min": minute(b)} for a, b in plan.blocks()],
        "inside_h": _hours(plan.inside_h),
        "recovered_h": _hours(plan.recovered_h),
        "on_shift_h": _hours(plan.on_shift_h),
        "usual": {
            "scheduled_h": _hours(plan.usual.scheduled_h),
            "banned_h": _hours(plan.usual.banned_h),
            "inside_h": _hours(plan.usual.inside_h),
            "over_h": _hours(plan.usual.over_h),
            "reordered_h": _hours(plan.usual.reordered_h),
        },
        "tasks": [
            {
                "name": t.task.name,
                "asked_h": _hours(t.asked_h),
                "usual_h": _hours(t.usual_h),
                "plan_h": _hours(t.plan_h),
            }
            for t in plan.by_task
        ],
        "slots": [
            {
                "start_min": minute(s.start),
                "task": s.task.name,
                "intensity": s.task.category.value,
                "place": s.task.exposure.value,
                "wbgt_c": round(s.wbgt_c, 1),
                "work_min": s.work_min_per_hour,
                "rest_min": s.rest_min_per_hour,
                "held_back": s.eased,
                "new_arrival_min": s.new_arrival_min_per_hour,
                "dark": s.dark,
            }
            for s in plan.slots
        ],
        # No blocks means that new arrivals stay out of the heat that day, unless they work as the crew does.
        "new_arrivals": {
            "task": plan.new_arrival_task.name,
            "as_crew": plan.new_arrivals_as_crew,
            "blocks": [
                {"start_min": minute(run[0].start), "end_min": minute(run[-1].start + step)}
                for run in plan.new_arrival_blocks()
            ],
        } if plan.new_arrival_task else None,
        "meter": [
            {
                "start_min": minute(c.start),
                "end_min": minute(c.end),
                "task": c.task.name,
                "new_arrivals": c.new_arrivals,
                "work_min": c.work_min_per_hour,
                "up_to_c": c.up_to_c,
                "less": [{"work_min": work, "up_to_c": up_to} for work, up_to in c.less],
            }
            for c in meter.checks(grid, plan)
        ],
        "strain": {
            "peak_core_c": round(plan.peak_core_c, 1),
            "sweat_l": _hours(plan.sweat_l),
            "sweat_limit_l": _hours(plan.sweat_limit_l),
            "sweat_limit_min": minute(plan.sweat_limit_at) if plan.sweat_limit_at else None,
            "water_ml_per_20_min": crew_card.water_ml_per_20_min(plan.slots),
        },
        "reclaimable_h": _hours(plan.reclaimable_h),
        "strip": _strip(grid, plan.day, request) if plan.status != "no_data" else [],
        "notices": {
            lang["code"]: crew_card.notice(
                plan, site_name=site_name, country=country, language=lang["code"], contact=contact,
            )
            for lang in crew_card.languages()
        } if plan.status != "no_data" else {},
    }


def _minutes(t: time) -> int:
    return t.hour * 60 + t.minute


def _pattern_blocks(pattern: planner.Shape | None) -> list[dict]:
    """The hours on site shared by every day of a period. None when no shift is worthwhile."""
    if pattern is None:
        return []
    start, break_start, break_end, finish = (x * SLOT_MINUTES for x in pattern)
    blocks = [{"start_min": start, "end_min": break_start}]
    if finish > break_end:
        blocks.append({"start_min": break_end, "end_min": finish})
    return blocks


def _lever_payload(lever: planner.Lever) -> dict:
    """The gain, and the exact settings that earn it so the page can apply them."""
    limits = lever.request.limits
    return {
        "id": lever.id,
        "gain_h": _hours(lever.gain_h),
        "limits": {
            "earliest_min": limits.earliest_min,
            "latest_min": limits.latest_min,
            "split_ok": limits.split_ok,
        },
    }


def _days_to_plan(q: PlanQuestion, grid: planner.HeatGrid, feed: WeatherFeed) -> list[date]:
    if not (q.replay or q.replay_from):
        # A forecast stops at 23:00 on its last day, which is late enough for most shifts.
        until = min(24 * 60, max(q.usual.end_min, q.limits.latest_min))
        return [d for d in grid.days(until) if d >= feed.today][:PLAN_DAYS]
    days = grid.days()
    first = q.replay_from
    if first is None:
        wbgt = grid.load(Exposure.SUN).wbgt_c
        hottest = max(days, key=lambda d: float(np.nan_to_num(
            wbgt[(i := grid.day_start(d)): i + planner.DAY_SLOTS], nan=-99.0
        ).max()))
        first = min(hottest - timedelta(days=1), days[-1] - timedelta(days=PLAN_DAYS - 1))
    chosen = [d for d in days if d >= first][:PLAN_DAYS]
    if not chosen or chosen[0] - first > timedelta(days=1):
        raise PlanningError(f"Past weather for this site covers {days[0]} to {days[-1]}.")
    return chosen


def plan(q: PlanQuestion) -> dict:
    """Plan the coming days, or past ones, for a site."""
    site = resolve_site(q.site)
    past = q.replay or q.replay_from is not None
    feed = LIVE.last_summer(site) if past else LIVE.forecast(site)
    with _TURN:
        return _plan(q, site, feed, past)


def _plan(q: PlanQuestion, site: Site, feed: WeatherFeed, past: bool) -> dict:
    grid = _grid(site, feed, q.meter_offset_c)
    request = q.to_request()
    if past and q.crew.new_arrival_day < 0:  # "from tomorrow" means nothing for days gone by
        request = replace(request, crew=replace(request.crew, new_arrival_day=0))
    days = _days_to_plan(q, grid, feed)
    name = q.site.name or site.name
    plans = planner.plan_days(grid, days, request)
    return {
        "site": _site_payload(site, q.site),
        "weather": _weather_payload(feed),
        # Site-local time of asking, so the page can open on the next shift to be planned.
        "local_time": None if past else feed.asked_at.astimezone(
            feed.samples[0].timestamp.tzinfo
        ).strftime("%Y-%m-%dT%H:%M"),
        "legal": _legal_payload(site.country, (days or [feed.today])[-1].year),
        "pattern": next((_pattern_blocks(p.pattern) for p in plans if p.pattern), []),
        "days": [_day_payload(grid, p, request, name, q.emergency_contact) for p in plans],
        "levers": [_lever_payload(x) for x in planner.levers(grid, days, request)],
        "languages": crew_card.languages(),
    }


# --- season check ---------------------------------------------------------------


def site_check(q: ShiftQuestion) -> dict:
    """Replay last summer against the site's usual shift."""
    site = resolve_site(q.site)
    feed = LIVE.last_summer(site)
    with _TURN:
        return _site_check(q, site, feed)


def _site_check(q: ShiftQuestion, site: Site, feed: WeatherFeed) -> dict:
    grid = _grid(site, feed, q.meter_offset_c)
    c = season_check.check_season(grid, q.to_request())
    rule = calendar_ban.GCC_BANS.get(site.country)
    return {
        "site": _site_payload(site, q.site),
        "weather": _weather_payload(feed),
        "legal": _legal_payload(site.country, c.start.year),
        "period": {
            "start": c.start.isoformat(),
            "end": c.end.isoformat(),
            "days": c.days,
            "days_without_data": c.days_without_data,
        },
        "crew_size": q.crew.size,
        "per_worker": {
            "scheduled_h": round(c.scheduled_h),
            "banned_h": round(c.banned_h),
            "banned_moved_h": round(c.banned_moved_h),
            "banned_night_h": round(c.banned_night_h),
            "usual_inside_h": round(c.usual_inside_h),
            "over_h": round(c.over_h),
            "reordered_h": round(c.reordered_h),
            "plan_inside_h": round(c.plan_inside_h),
            "recovered_h": round(c.plan_inside_h) - round(c.usual_inside_h),
            "reclaimable_h": round(c.reclaimable_h),
        },
        "tasks": [
            {
                "name": t.task.name,
                "asked_h": round(t.asked_h),
                "usual_h": round(t.usual_h),
                "plan_h": round(t.plan_h),
            }
            for t in c.by_task
        ],
        "days_over": c.days_over,
        "over_h_before_ban_season": round(c.over_h_before_ban_season),
        "first_day_over": c.first_day_over.isoformat() if c.first_day_over else None,
        "ban_season_start": c.ban_season_start.isoformat() if c.ban_season_start else None,
        "ban_season_end": c.ban_season_end.isoformat() if c.ban_season_end else None,
        "ban_window": {
            "start_min": _minutes(rule.daily_start), "end_min": _minutes(rule.daily_end),
        } if rule else None,
        "months": [
            {
                "month": m.month, "days": m.days,
                "usual_inside_h": _hours(m.usual_inside_h), "plan_inside_h": _hours(m.plan_inside_h),
                "over_h": _hours(m.over_h), "banned_h": _hours(m.banned_h),
                "blocks": _pattern_blocks(m.pattern),
            }
            for m in c.months
        ],
        "heatmap": {
            "task": c.main_task.name,
            "intensity": c.main_task.category.value,
            "place": c.main_task.exposure.value,
            "no_work_h": _hours(c.no_work_h),
            "no_work_banned_h": _hours(c.no_work_banned_h),
            "rows": [{"month": month, "work_min": list(minutes)} for month, minutes in c.heatmap],
        },
        "field": [
            {"date": day.isoformat(), "wbgt_c": [None if x is None else round(x, 1) for x in hours]}
            for day, hours in c.field
        ],
        "hot_days": [
            {
                "date": d.day.isoformat(), "peak_wbgt_c": round(d.peak_wbgt_c, 1),
                "over_h": _hours(d.over_h), "usual_inside_h": _hours(d.usual_inside_h),
                "plan_inside_h": _hours(d.plan_inside_h), "ban_applied": d.ban_applied,
            }
            for d in c.hot_days
        ],
    }
