"""GCC midday outdoor-work bans. This is the law: HeatGuard plans around it and never overrides it.

Every Gulf state bans midday outdoor work on a fixed calendar window, whatever the
conditions, the work or the worker. Only Qatar adds a WBGT trigger. The hours past the
limits that fall outside the window are the ones the engine reports as missed.

Specs (from the brief):
  SA  12:00-15:00, 15 Jun - 15 Sep
  AE  12:30-15:00, 15 Jun - 15 Sep   (fine: AED 5,000/worker, up to AED 50,000)
  KW  11:00-16:00, 01 Jun - 31 Aug   (widest window)
  OM  12:30-15:30, 01 Jun - 31 Aug
  BH  12:00-16:00, 15 Jun - 31 Aug
  QA  10:00-15:30, 01 Jun - 15 Sep   + WBGT > 32.1 degC cutoff (only WBGT rule)
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time

# The summer these rules were last checked for. Ministries can change the dates each year:
# Bahrain's season ended on 15 September in 2025 and on 31 August in 2026.
CHECKED_FOR = 2026


@dataclass(frozen=True, slots=True)
class BanRule:
    country: str
    name: str
    season_start: tuple[int, int]   # (month, day)
    season_end: tuple[int, int]
    daily_start: time
    daily_end: time
    wbgt_cutoff_c: float | None = None
    fine_note: str | None = None
    since: int | None = None        # first summer with these dates, if they changed recently


GCC_BANS: dict[str, BanRule] = {
    "SA": BanRule("SA", "Saudi Arabia", (6, 15), (9, 15), time(12, 0), time(15, 0)),
    "AE": BanRule("AE", "UAE", (6, 15), (9, 15), time(12, 30), time(15, 0),
                  fine_note="AED 5,000 per worker, up to AED 50,000"),
    "KW": BanRule("KW", "Kuwait", (6, 1), (8, 31), time(11, 0), time(16, 0)),
    "OM": BanRule("OM", "Oman", (6, 1), (8, 31), time(12, 30), time(15, 30)),
    "BH": BanRule("BH", "Bahrain", (6, 15), (8, 31), time(12, 0), time(16, 0), since=2026),
    "QA": BanRule("QA", "Qatar", (6, 1), (9, 15), time(10, 0), time(15, 30), wbgt_cutoff_c=32.1),
}


def _in_season(rule: BanRule, d: date) -> bool:
    md = (d.month, d.day)
    return rule.season_start <= md <= rule.season_end


def ban_window_today(country: str, d: date) -> tuple[time, time] | None:
    """Return today's banned (start, end) window, or None if out of season."""
    rule = GCC_BANS.get(country)
    if rule is None or not _in_season(rule, d):
        return None
    return rule.daily_start, rule.daily_end


def is_banned(country: str, ts: datetime, wbgt_c: float | None = None) -> bool:
    """Whether the calendar ban prohibits outdoor work at this **instant**.

    Qatar's WBGT cutoff (>32.1 degC) applies as a condition-based override.

    Do not call this with the start of an hourly row to ask about the whole hour:
    the UAE and Oman bans start at 12:30, so 12:00 is lawful while half of the
    12:00-13:00 hour is not. Use :func:`is_block_banned` or :func:`ban_overlap`.
    """
    rule = GCC_BANS.get(country)
    if rule is None:
        return False
    if rule.wbgt_cutoff_c is not None and wbgt_c is not None and wbgt_c > rule.wbgt_cutoff_c:
        return True
    if not _in_season(rule, ts.date()):
        return False
    return rule.daily_start <= ts.time() <= rule.daily_end


def _minute_of_day(t: time) -> int:
    return t.hour * 60 + t.minute


def ban_overlap(
    country: str,
    start: datetime,
    minutes: int = 60,
    wbgt_c: float | None = None,
) -> tuple[int, int] | None:
    """Minutes ``[a, b)`` of the block starting at ``start`` that the ban covers.

    ``None`` when no part of the block is banned. A ban that ends exactly when the
    block starts does not touch it, so 15:00-16:00 is lawful under a 12:30-15:00 ban.
    Qatar's WBGT cutoff bans the whole block.
    """
    rule = GCC_BANS.get(country)
    if rule is None:
        return None
    if rule.wbgt_cutoff_c is not None and wbgt_c is not None and wbgt_c > rule.wbgt_cutoff_c:
        return 0, minutes
    if not _in_season(rule, start.date()):
        return None
    begin = _minute_of_day(start.time())
    a = max(0, _minute_of_day(rule.daily_start) - begin)
    b = min(minutes, _minute_of_day(rule.daily_end) - begin)
    return (a, b) if b > a else None


def is_block_banned(
    country: str,
    start: datetime,
    minutes: int = 60,
    wbgt_c: float | None = None,
) -> bool:
    """Whether any part of the block starting at ``start`` falls inside the ban.

    This is the question every hourly row must ask: an instruction shown for an
    hour has to be lawful for all of it.
    """
    return ban_overlap(country, start, minutes, wbgt_c) is not None


def banned_share(country: str, start: datetime, wbgt_c: float | None = None) -> float:
    """Share (0-1) of the hour starting at ``start`` that the ban covers."""
    span = ban_overlap(country, start, 60, wbgt_c)
    return 0.0 if span is None else (span[1] - span[0]) / 60.0


_MONTHS = (
    "January", "February", "March", "April", "May", "June", "July", "August", "September",
    "October", "November", "December",
)


def in_words(country: str, year: int | None = None) -> str:
    """The rule as a sentence for a site manager, or "" when there is none on record.

    With a ``year``, it also says when the rule on file may not be the one in force then.
    """
    rule = GCC_BANS.get(country)
    if rule is None:
        return ""
    (m1, d1), (m2, d2) = rule.season_start, rule.season_end
    who = "The UAE" if country == "AE" else rule.name
    text = (
        f"{who} bans outdoor work from {rule.daily_start:%H:%M} to {rule.daily_end:%H:%M}, "
        f"{d1} {_MONTHS[m1 - 1]} to {d2} {_MONTHS[m2 - 1]}"
    )
    if rule.wbgt_cutoff_c is not None:
        text += f", and at any time above {rule.wbgt_cutoff_c} °C WBGT"
    text += "."
    if year is not None and year > CHECKED_FOR:
        text += f" That was the rule for {CHECKED_FOR}. Check the dates for {year}."
    elif year is not None and rule.since is not None and year < rule.since:
        text += f" Those dates are from {rule.since}. The rule in {year} was different."
    return text


def describe(country: str) -> str:
    rule = GCC_BANS.get(country)
    if rule is None:
        return f"No calendar ban on record for {country}."
    s, e = rule.season_start, rule.season_end
    months = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    win = f"{rule.daily_start:%H:%M}-{rule.daily_end:%H:%M}"
    season = f"{s[1]} {months[s[0]]} - {e[1]} {months[e[0]]}"
    extra = f"; WBGT cutoff {rule.wbgt_cutoff_c} degC" if rule.wbgt_cutoff_c else ""
    return f"{rule.name}: {win}, {season}{extra}"
