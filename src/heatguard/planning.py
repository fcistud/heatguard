"""Planner service: a site's answers in, a live board, a plan, a crew notice or a season check out.

Joins the pure engine (``planner``, ``board``, ``season_check``, ``crew_card``, ``meter``, ``meter_log``) to
weather and the site list. Nothing a customer types is stored or logged.
"""
from __future__ import annotations

import math
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

import numpy as np
import tzfpy
from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from . import (
    board, borders, calendar_ban, crew_card, meter, meter_log, planner, season_check, singapore, site_meter, worktables,
)
from .sites import get_site
from .slots import SLOT_MINUTES, build_slots
from .types import Exposure, MetabolicCategory, Site
from .weather import nearby
from .weather.live import ATTRIBUTION, LIVE, WeatherFeed, WeatherUnavailable, enabled

PLAN_DAYS = 4
MAX_TASKS = 4  # the task-order search grows with every extra task
MAX_READINGS, MAX_LOG_DAYS = 4000, 366  # a year of readings on the hour, or a summer of half hours

# An estimate can be too low, so the board and the plan act as if it were this much hotter. What that saves and
# what it costs is in docs/ROI_AND_CLAIMS.md. After a reading at the site it starts from nothing and comes back
# over an hour. A plan for a site that reads its meter every hour leaves it out: the meter will catch the heat.
EARLY_C = 0.5

# What clothes add to the heat (ISO 7243:2017, annex F). No such figure makes a sealed suit safe to plan for.
CLOTHING_C = {"normal": 0.0, "double": 3.0}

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


class Busy(RuntimeError):
    """Too many plans and reports are being worked out at once."""


def _on_the_half_hour(value: int) -> int:
    if value % SLOT_MINUTES:
        raise ValueError("times must be on the hour or half hour")
    return value


def _one_line(value: str) -> str:
    """Names go on a printed card, so no line breaks or invisible control characters."""
    return " ".join("".join(c if c.isprintable() else " " for c in value).split())


Minute = Annotated[int, AfterValidator(_on_the_half_hour)]
Line = Annotated[str, AfterValidator(_one_line)]
Place = Literal["sun", "sun_calm", "shade", "indoor"]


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
    place: Place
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
    clothing: Literal["normal", "double", "sealed"] = Field("normal", description=(
        "work clothes or one layer of coveralls, coveralls over other clothes, or a waterproof or chemical suit"
    ))

    @model_validator(mode="after")
    def _has_limits(self) -> "ShiftQuestion":
        if self.clothing not in CLOTHING_C:
            raise ValueError(
                "these limits don't cover waterproof, chemical or other sealed suits. Ask an occupational "
                "hygienist how long the crew can work in them"
            )
        return self

    @model_validator(mode="after")
    def _names_differ(self) -> "ShiftQuestion":
        names = [t.name.strip().casefold() for t in self.tasks]
        if twice := next((t.name for t, name in zip(self.tasks, names) if names.count(name) > 1), None):
            raise ValueError(f"two tasks are called “{twice}”. Give each one a name of its own")
        return self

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


class PastReadingInput(_Input):
    """An earlier reading at the site, as what it added to our figure then: ``above_c`` in its answer."""

    at: AwareDatetime
    above_c: float = Field(..., ge=-45, le=45)
    place: Place = "sun"


class ForecastQuestion(ShiftQuestion):
    """About days still to come, which the site's own readings so far have something to say about."""

    past_readings: list[PastReadingInput] = Field([], max_length=400)

    def learned(self, site: Site) -> tuple[site_meter.PastReading, ...]:
        """What the readings showed beyond the difference that the site says it always has."""
        tz = ZoneInfo(site.tz)
        return tuple(
            site_meter.PastReading(r.at.astimezone(tz), r.above_c - self.meter_offset_c, Exposure(r.place))
            for r in self.past_readings
        )


class PlanQuestion(ForecastQuestion):
    replay_from: date | None = Field(
        None, description="plan past days starting here instead of the coming days"
    )
    replay: bool = Field(False, description="plan the hottest days of last summer")
    meter_on_site: bool = Field(False, description=(
        "the site reads a heat meter every hour and works by it, so the plan does not act early on an estimate"
    ))
    emergency_contact: Line = Field("", max_length=40)


class TodayInput(_Input):
    """Hours for today only: a crew that starts early, late or at night. The start may be any minute."""

    start_min: int = Field(..., ge=0, le=1439)
    end_min: Minute = Field(..., ge=30, le=1800)
    break_start_min: Minute | None = Field(None, ge=0, le=1800)
    break_min: Minute = Field(0, ge=0, le=900)

    @model_validator(mode="after")
    def _makes_sense(self) -> "TodayInput":
        if self.end_min <= self.start_min:
            raise ValueError("the shift must end after it starts")
        return self

    def pattern(self) -> planner.ShiftPattern:
        return planner.ShiftPattern(
            self.start_min, self.end_min, self.break_start_min, self.break_min
        )


class ReadingInput(_Input):
    """What the site's own meter shows."""

    wbgt_c: float = Field(..., ge=5, le=50)
    at: AwareDatetime
    place: Place = "sun"


class LiveQuestion(ForecastQuestion):
    today: TodayInput | None = Field(None, description="hours for today, when they are not the usual ones")
    reading: ReadingInput | None = None
    new_arrivals_from: int | None = Field(
        None, ge=0, le=1800, description="when new arrivals began their hours today, once they have"
    )
    days_ahead: int = Field(0, ge=0, le=2, description="1 for tomorrow's timetable, 0 for today's")
    replay: bool = Field(False, description="run a day of last summer instead of today")
    replay_on: date | None = Field(None, description="which day. Left out: one with the most to show")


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

_grids_lock = threading.Lock()

# One plan or report is worked out at a time, and the weather for it is fetched before its turn. Python's
# threads can't compute side by side, and six at once took five times as long as one by one.
_TURN = threading.Lock()
# The live board has a turn of its own, so that it never waits for somebody's season report.
_LIVE_TURN = threading.Lock()
# A plan takes a fraction of a second and a report a few seconds. A page that shows nothing for longer than
# this looks broken, so then it says why.
PATIENCE_S = 20.0
# The server answers 40 questions at once. Some of that is kept free for the live board.
_ROOM = threading.BoundedSemaphore(30)


@contextmanager
def _turn():
    """A turn to work out a plan or a report."""
    busy = Busy("HeatGuard is busy with other plans. Try again in a minute.")
    if not _ROOM.acquire(blocking=False):
        raise busy
    try:
        if not _TURN.acquire(timeout=PATIENCE_S):
            raise busy
        try:
            yield
        finally:
            _TURN.release()
    finally:
        _ROOM.release()


def _grid(
    site: Site, feed: WeatherFeed, q: ShiftQuestion, past: tuple[site_meter.PastReading, ...] = (),
    early_c: float = 0.0,
) -> planner.HeatGrid:
    """Heat limits for a site's weather, shared by requests that only differ in the shift.

    ``past`` is what the site's readings showed so far, and ``early_c`` the margin. Both are for days still to
    come: weather that has been recorded needs neither.
    """
    key = (site.lat, site.lon, site.country, feed.source, feed.as_of, q.meter_offset_c, q.clothing, past, early_c)
    with _grids_lock:
        if key in _grids:
            _grids.move_to_end(key)
            return _grids[key]
    slots = build_slots(feed.samples, site)
    offset = q.meter_offset_c
    if past:
        offset = dict.fromkeys(Exposure, offset + site_meter.usually_above(past, slots.starts))
    grid = planner.HeatGrid(
        slots, meter_offset_c=offset, early_c=early_c, clothing_c=CLOTHING_C[q.clothing]
    )
    with _grids_lock:
        _grids[key] = grid
        if len(_grids) > _MAX_GRIDS:
            _grids.popitem(last=False)
    return grid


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


def _levers(
    grid: planner.HeatGrid, by_meter: planner.HeatGrid, days: list[date], request: planner.PlanRequest
) -> list[planner.Lever]:
    """What each change would add, a meter read every hour among them. ``by_meter`` is the heat without the margin."""
    found = planner.levers(grid, days, request)
    if days and by_meter is not grid:
        with_one, without = (
            sum(p.inside_h for p in planner.plan_days(g, days, request)) / len(days) for g in (by_meter, grid)
        )
        if with_one - without >= planner.WORTH_A_CHANGE_H:
            found.append(planner.Lever("meter_on_site", with_one - without, request))
    return sorted(found, key=lambda x: -x.gain_h)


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
    with _turn():
        return _plan(q, site, feed, past)


def _plan(q: PlanQuestion, site: Site, feed: WeatherFeed, past: bool) -> dict:
    learned = () if past else q.learned(site)
    by_meter = _grid(site, feed, q, learned)
    grid = by_meter if past or q.meter_on_site else _grid(site, feed, q, learned, EARLY_C)
    request = q.to_request()
    if past and q.crew.new_arrival_day < 0:  # "from tomorrow" means nothing for days gone by
        request = replace(request, crew=replace(request.crew, new_arrival_day=0))
    days = _days_to_plan(q, grid, feed)
    name = q.site.name or site.name
    plans = planner.plan_days(grid, days, request)
    return {
        "site": _site_payload(site, q.site),
        "weather": _weather_payload(feed),
        "tz": site.tz,
        # Site-local time of asking, so the page can open on the next shift to be planned.
        "local_time": None if past else feed.asked_at.astimezone(
            feed.samples[0].timestamp.tzinfo
        ).strftime("%Y-%m-%dT%H:%M"),
        "legal": _legal_payload(site.country, (days or [feed.today])[-1].year),
        "pattern": next((_pattern_blocks(p.pattern) for p in plans if p.pattern), []),
        "days": [_day_payload(grid, p, request, name, q.emergency_contact) for p in plans],
        "levers": [_lever_payload(x) for x in _levers(grid, by_meter, days, request)],
        "languages": crew_card.languages(),
    }


# --- a log of the site's own meter ----------------------------------------------


class LogDayInput(_Input):
    date: date
    readings: list[tuple[
        Annotated[int, Field(ge=0, le=1439)], Annotated[float, Field(ge=0, le=60)],
    ]] = Field(..., min_length=1, max_length=1440, description="[minutes after midnight, WBGT in degC]")


class MeterLogQuestion(_Input):
    """What a heat meter read at the site, by the site's own clock."""

    site: SiteInput
    place: Place = "sun"
    stop_c: float = Field(32.1, ge=20, le=45, description="the reading at which the site stops work, degC")
    days: list[LogDayInput] = Field(..., min_length=1, max_length=MAX_LOG_DAYS)

    @model_validator(mode="after")
    def _fits(self) -> "MeterLogQuestion":
        if sum(len(d.readings) for d in self.days) > MAX_READINGS:
            raise ValueError(f"send at most {MAX_READINGS:,} readings at a time")
        if (max(d.date for d in self.days) - min(d.date for d in self.days)).days >= MAX_LOG_DAYS:
            raise ValueError(f"send at most {MAX_LOG_DAYS} days at a time")
        return self


def check_log(q: MeterLogQuestion) -> dict:
    """What the live board would have shown at each of these readings."""
    site = resolve_site(q.site)
    zone = ZoneInfo(site.tz)
    first, last = min(d.date for d in q.days), max(d.date for d in q.days)
    if first > datetime.now(zone).date():
        raise PlanningError("These readings are in the future. Check whether the day or the month comes first.")
    feed = LIVE.past(site, first, last)
    with _turn():
        return _check_log(q, site, feed, zone)


def _check_log(q: MeterLogQuestion, site: Site, feed: WeatherFeed, zone: ZoneInfo) -> dict:
    readings = [
        (datetime.combine(d.date, time(minute // 60, minute % 60), zone), wbgt_c)
        for d in q.days for minute, wbgt_c in d.readings
    ]
    found = meter_log.replay(build_slots(feed.samples, site), Exposure(q.place), readings)
    if not found.starts:
        held = sorted({w.timestamp.date() for w in feed.samples})
        raise PlanningError(f"Our weather for this site covers {held[0]} to {held[-1]}. The log has no reading then.")
    figures = {"alone": found.alone_c, "hourly": found.hourly_c}
    hours = {
        name: meter_log.stops(found.starts, figure, found.meter_c, q.stop_c, EARLY_C)
        for name, figure in figures.items()
    }
    rows = np.round(np.column_stack([found.meter_c, found.alone_c, found.hourly_c]), 1).tolist()
    return {
        "site": _site_payload(site, q.site),
        "weather": _weather_payload(feed),
        "place": q.place,
        "stop_c": q.stop_c,
        "early_c": EARLY_C,
        "marks": meter_log.MARKS,
        "readings": len(readings),
        "days": len({at.date() for at in found.starts}),
        "hours": len(hours["alone"]),
        "near_hours": sum(near for _, _, near, _ in hours["alone"]),
        "stop_hours": sum(stop for _, stop, _, _ in hours["alone"]),
        **{
            name: meter_log.how_close(figure, found.meter_c) | {
                "missed": [k for k, stop, _, ours in hours[name] if stop and not ours],
                "sooner": [k for k, stop, _, ours in hours[name] if ours and not stop],
            }
            for name, figure in figures.items()
        },
        "rows": [[at.strftime("%Y-%m-%dT%H:%M"), *row] for at, row in zip(found.starts, rows)],
    }


# --- season check ---------------------------------------------------------------


def site_check(q: ShiftQuestion) -> dict:
    """Replay last summer against the site's usual shift."""
    site = resolve_site(q.site)
    feed = LIVE.last_summer(site)
    with _turn():
        return _site_check(q, site, feed)


def _site_check(q: ShiftQuestion, site: Site, feed: WeatherFeed) -> dict:
    grid = _grid(site, feed, q)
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


# --- live board -----------------------------------------------------------------

# A reading this far below our figure is more likely to be the wrong number off the meter.
_READING_TOO_LOW_C = 5.0


def _airport_near(site: Site):
    """The nearest airport's report, with what we had forecast for that airport."""
    found = nearby.NEARBY.report(site)
    if found is None:
        return None
    airport, report, km = found
    there = Site("", airport.lat, airport.lon, airport.elevation_m, site.tz, site.country)
    try:
        return airport, report, km, LIVE.forecast(there).samples
    except WeatherUnavailable:
        return None


def live(q: LiveQuestion) -> dict:
    """What the crew should be doing this minute, and for the rest of the shift."""
    site = resolve_site(q.site)
    airport = heat = None
    if q.replay:
        feed = LIVE.last_summer(site)
    elif not enabled(site):
        feed = LIVE.forecast(site)
    else:
        with ThreadPoolExecutor(2) as pool:
            asked = pool.submit(_airport_near, site), pool.submit(nearby.NEARBY.heat, site)
            feed = LIVE.forecast(site)
            airport, heat = (a.result() for a in asked)
    with _LIVE_TURN:
        return _live(q, site, feed, airport, heat)


def _live(q: LiveQuestion, site: Site, feed: WeatherFeed, airport, heat: nearby.Sensed | None) -> dict:
    shift = (q.today or q.usual).pattern()
    request = q.to_request()
    now, measured = None, {"nearby": None, "reading": None, "learned": None}
    if q.replay:
        grid = _grid(site, feed, q)
        day = _day_to_replay(q, grid, shift, request.tasks)
    else:
        now = _local_now(site, feed)
        # After midnight, a night shift still belongs to the day it began.
        late = shift.end_min > 1440 and now.hour * 60 + now.minute < shift.end_min - 1440
        day = now.date() + timedelta(days=q.days_ahead - late)
        grid, measured = _grid_now(q, site, feed, day, now, airport, heat)
        if grid.day_start(day) is None:
            raise WeatherUnavailable("No forecast covers this shift yet. Try again in a few minutes.")

    crew = request.crew
    arrival_day = None
    if crew.new_arrivals:
        # Asked for today. A night shift that began yesterday still counts as yesterday, and tomorrow is a day more.
        arrival_day = max(crew.new_arrival_day, 0) if q.replay else crew.new_arrival_day + (day - now.date()).days
    lanes = board.lanes(
        grid, day, shift, request.tasks,
        new_arrival_day=arrival_day, new_arrivals_from=q.new_arrivals_from,
    )
    days = grid.days(shift.end_min) if q.replay else []
    window = calendar_ban.ban_window_today(site.country, day)
    return {
        "site": _site_payload(site, q.site),
        "legal": _legal_payload(site.country, day.year),
        "weather": _weather_payload(feed),
        "tz": site.tz,
        "date": day.isoformat(),
        "now": now.isoformat(timespec="seconds") if now else None,
        "replay_days": {"first": days[0].isoformat(), "last": days[-1].isoformat()} if days else None,
        **measured,
        "shift": {
            "start_min": shift.start_min, "end_min": min(shift.end_min, board.HORIZON_MIN),
            "break_start_min": shift.break_start_min if shift.break_min else None,
            "break_min": shift.break_min,
        },
        "ban": {"start_min": _minutes(window[0]), "end_min": _minutes(window[1])} if window else None,
        "slots": _conditions(grid, day),
        "lanes": [
            _lane_payload(grid, lane) | {"new_arrival_day": arrival_day if lane.new_arrivals else None}
            for lane in lanes
        ],
        # Without a lane of their own, new arrivals work as the crew does.
        "new_arrivals_as_crew": bool(crew.new_arrivals) and not lanes[-1].new_arrivals,
        "drink_minutes": board.DRINK_MINUTES,
        "words": crew_card.board_words(),
    }


def _local_now(site: Site, feed: WeatherFeed) -> datetime:
    """The time at the site. Sample weather keeps its own date and borrows the time of day."""
    if feed.source == "sample":
        now = datetime.now(ZoneInfo(site.tz))
        return datetime.combine(feed.today, now.time(), now.tzinfo)
    return feed.asked_at.astimezone(ZoneInfo(site.tz))


def _day_to_replay(
    q: LiveQuestion, grid: planner.HeatGrid, shift: planner.ShiftPattern, tasks: tuple[planner.Task, ...]
) -> date:
    """The day asked for, or the one on which the hardest task has the most rests, with a stop in it."""
    days = grid.days(shift.end_min)
    if q.replay_on is not None:
        if q.replay_on not in days:
            raise PlanningError(f"Past weather for this site covers {days[0]} to {days[-1]}.")
        return q.replay_on
    allowed = grid.lawful(max(tasks, key=lambda t: t.category.met))
    on = np.array(shift.slot_offsets(), dtype=int)  # none at all when the break covers the whole shift

    def to_see(day: date) -> tuple[bool, int]:
        minutes = allowed[grid.day_start(day) + on]
        return bool((minutes == 0).any()), int(((minutes > 0) & (minutes < 60)).sum())

    return max(days, key=to_see)


def _grid_now(
    q: LiveQuestion, site: Site, feed: WeatherFeed, day: date, now: datetime, airport,
    heat: nearby.Sensed | None,
) -> tuple[planner.HeatGrid, dict]:
    """Heat limits from midnight to 06:00 the next day, and what has been measured that they stand on."""
    samples, near = feed.samples, None
    if airport:
        samples, near = _with_airport(samples, now, *airport)
    midnight = datetime.combine(day, time())
    # Where clocks are half an hour off, the sample for midnight begins the day before.
    slots = build_slots([
        w for w in samples if timedelta(hours=-1) < w.timestamp.replace(tzinfo=None) - midnight < timedelta(hours=32)
    ], site)
    ours, none = planner.HeatGrid(slots), np.zeros(len(slots))
    offset, early = dict.fromkeys(Exposure, none), np.full(len(slots), EARLY_C)
    outdoors = np.full(len(slots), math.nan)

    if heat:
        sensed = site_meter.spread(
            slots, Exposure.SUN, ours.load(Exposure.SUN).wbgt_c, heat.wbgt_c, heat.at, nearby.fade
        )
        if sensed:
            offset, near = sensed, {
                "kind": "sensors", "name": heat.name, "km": round(heat.km),
                "at": heat.at.astimezone(now.tzinfo).isoformat(timespec="minutes"),
                "count": heat.count, "tdb_c": None, "dew_point_c": None, "wbgt_c": round(heat.wbgt_c, 1),
                "apart_c": None, "attribution": nearby.SENSOR_ATTRIBUTION,
            }

    past = q.learned(site)
    learned = site_meter.usually_above(past, slots.starts)
    standing = q.meter_offset_c + learned
    reading, used = None, q.reading
    at = min(used.at, now) if used else now
    here = site_meter.slot_at(slots, at)
    if used and here is not None and now - used.at < site_meter.OLDEST:
        place = Exposure(used.place)
        before = ours.load(place).wbgt_c + offset[place] + standing
        extra = site_meter.spread(slots, place, before, used.wbgt_c, at)
        if extra:
            if used.wbgt_c < before[here] - _READING_TOO_LOW_C:
                raise PlanningError(
                    f"{used.wbgt_c:.1f} °C is far below our figure of {before[here]:.1f} °C. Check that the "
                    "meter is showing WBGT and has had 15 minutes to settle."
                )
            offset = {where: offset[where] + extra[where] for where in Exposure}
            away = [abs((start - at).total_seconds()) / 3600 for start in slots.starts]
            early = EARLY_C * np.minimum(1.0, np.where(np.arange(len(slots)) == here, 0.0, away))
            outdoors[here] = used.wbgt_c if place.outdoor else math.nan
            reading = {
                "wbgt_c": used.wbgt_c, "at": at.astimezone(now.tzinfo).isoformat(timespec="minutes"),
                "place": used.place, "ours_c": round(float(before[here]), 1),
                "above_c": round(float(used.wbgt_c - before[here] + standing[here]), 2),
            }
    first = now.date() - timedelta(days=site_meter.KEEP_DAYS)
    days = {r.at.date() for r in past if first <= r.at.date() < day}
    soon = site_meter.slot_at(slots, now)
    grid = planner.HeatGrid(
        slots, meter_offset_c={where: x + standing for where, x in offset.items()}, early_c=early,
        clothing_c=CLOTHING_C[q.clothing], read_c=outdoors,
    )
    return grid, {
        "nearby": near,
        "reading": reading,
        "learned": {
            "days": len(days), "adds_c": round(float(learned.max() if soon is None else learned[soon]), 1),
        } if days else None,
    }


def _with_airport(samples, now: datetime, port, report: nearby.Report, km: float, at_airport):
    """The forecast with the nearest airport's report worked in, and what the board says about it."""
    better, apart = nearby.corrected(samples, report, at_airport, km), None
    if better is None:
        odd = nearby.contradicted(samples, report, at_airport)
        if odd is None:
            return samples, None
        better, apart = odd
    return better, {
        "kind": "airport", "name": port.name, "km": round(km),
        "at": report.at.astimezone(now.tzinfo).isoformat(timespec="minutes"),
        "count": 1, "tdb_c": report.tdb_c, "dew_point_c": report.dew_point_c, "wbgt_c": None,
        "apart_c": None if apart is None else round(apart, 1), "attribution": nearby.METAR_ATTRIBUTION,
    }


def _conditions(grid: planner.HeatGrid, day: date) -> list[dict]:
    """The weather behind the board, in half hours from midnight."""
    base = grid.day_start(day)
    slots, wbgt = grid.slots, grid.load(Exposure.SUN).wbgt_c
    early = np.broadcast_to(grid.early_c, len(slots))

    def figure(column: np.ndarray, i: int, digits: int) -> float | None:
        value = float(column[i])
        return round(value, digits) + 0.0 if math.isfinite(value) else None

    return [
        {
            "min": s * SLOT_MINUTES,
            "wbgt_c": figure(wbgt, base + s, 1),
            "tdb_c": figure(slots.tdb_c, base + s, 1),
            "rh_pct": figure(slots.rh_pct, base + s, 0),
            "wind_ms": figure(slots.wind_ms, base + s, 1),
            "banned": bool(grid.banned[base + s]),
            "early_c": round(float(early[base + s]), 2),
        }
        for s in range(min(planner.HORIZON_SLOTS, len(slots) - base))
    ]


def _stricter(grid: planner.HeatGrid, lane: board.Lane) -> list[str | None]:
    """Why a half hour allows less work than the table does at the figure shown.

    ``early``: we act early on an estimate. ``body``: heat that has built up in the body asks for more rest.
    ``hour``: a whole hour goes by its hotter half. ``new``: new arrivals have a share of the day.
    """
    base = np.broadcast_to(grid.early_c, len(grid.slots))
    start, stopped = grid.day_start(lane.day), grid.stopped(lane.task.exposure)

    def table(wbgt_c: float) -> float:
        return 60 * worktables.work_fraction(wbgt_c + grid.clothing_c, lane.task.category, not lane.new_arrivals)[0]

    out: list[str | None] = []
    for s, (pace, wbgt) in enumerate(zip(lane.pace, lane.wbgt_c)):
        if pace is None or wbgt is None or pace >= table(wbgt) or stopped[start + s]:
            out.append(None)
        elif lane.new_arrivals:
            out.append("new")
        elif pace >= table(wbgt + base[start + s]):
            out.append("early")
        else:
            out.append("body" if s in lane.strained else "hour")
    return out


def _lane_payload(grid: planner.HeatGrid, lane: board.Lane) -> dict:
    task = lane.task
    limits: list[dict] = []
    for work in (60, *meter.STEPS):
        up_to = meter.highest(grid, task, work, lane.new_arrivals)
        if not limits or up_to > limits[-1]["up_to_c"]:
            limits.append({"work_min": work, "up_to_c": up_to})
    return {
        "task": task.name,
        "intensity": task.category.value,
        "place": task.exposure.value,
        "new_arrivals": lane.new_arrivals,
        "stretches": [
            {"start_min": x.start_min, "end_min": x.end_min, "signal": x.signal, "reason": x.reason}
            for x in lane.stretches
        ],
        "drinks": list(lane.drinks),
        "drink_ml": lane.drink_ml,
        "work_min": list(lane.pace),
        "stricter": _stricter(grid, lane),
        "wbgt_c": [None if x is None else round(x, 1) for x in lane.wbgt_c],
        "limits": limits,
    }
