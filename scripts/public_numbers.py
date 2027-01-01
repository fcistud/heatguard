#!/usr/bin/env python3
"""The figures we quote in public, worked out by the engine and nobody else.

One ordinary shift per city (the one the dashboard starts from) against a recorded summer.
Writes ``data/public_numbers.json``, the tables in the README, the claims page, the landing page and
the docs site, and every ``data-figure`` in those pages. The table of midday bans comes from
``calendar_ban``, and the day on the landing page's board from ``planning.live``. The figures that compare
us with instruments come from ``scripts/station_check.py``, ``scripts/instrument_check.py`` and
``scripts/now_check.py`` and ``scripts/meter_check.py``, so run those first. ``tests/test_public_numbers.py`` fails when any of them is
stale.

    uv run --extra api --extra ml python scripts/public_numbers.py
"""
from __future__ import annotations

import json
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from heatguard import calendar_ban, planning  # noqa: E402
from heatguard.types import MetabolicCategory  # noqa: E402
from heatguard.worktables import WBGT_TLV  # noqa: E402

OUT = ROOT / "data" / "public_numbers.json"
STATION_CHECK = ROOT / "data" / "station_check.json"
INSTRUMENT_CHECK = ROOT / "data" / "instrument_check.json"
NOW_CHECK = ROOT / "data" / "now_check.json"
METER_CHECK = ROOT / "data" / "meter_check.json"
TABLE_PAGES = (ROOT / "README.md", ROOT / "docs" / "ROI_AND_CLAIMS.md")
LANDING = ROOT / "landing" / "index.html"
SITE_CLAIMS = ROOT / "website" / "roi.html"
HTML_PAGES = tuple(page for site in ("landing", "website") for page in sorted((ROOT / site).glob("*.html")))
START, END = "<!-- public-numbers:start -->", "<!-- public-numbers:end -->"
STATIONS_START, STATIONS_END = "<!-- stations:start -->", "<!-- stations:end -->"
FORECASTS_START, FORECASTS_END = "<!-- forecasts:start -->", "<!-- forecasts:end -->"
NOW_START, NOW_END = "<!-- now:start -->", "<!-- now:end -->"
MARGIN_START, MARGIN_END = "<!-- margin:start -->", "<!-- margin:end -->"
LOGS_START, LOGS_END = "<!-- logs:start -->", "<!-- logs:end -->"
DATA_START, DATA_END = '<script type="application/json" id="cities">', "</script>"
DAY_START, DAY_END = '<script type="application/json" id="day">', "</script>"
ROWS_START, ROWS_END = '<tbody id="city-rows">', "</tbody>"
RULES_START, RULES_END = '<tbody id="rule-rows">', "</tbody>"
FIGURE = re.compile(r'(data-figure="(\w+)\.(\w+)">)([^<]*)(?=<)')

TASKS = [
    {"name": "Heavy work", "intensity": "heavy", "place": "sun", "hours": 3},
    {"name": "Moderate work", "intensity": "moderate", "place": "sun", "hours": 3},
    {"name": "Light work", "intensity": "light", "place": "sun", "hours": 2},
]
# Eight hours: five in the morning and three after the ban ends, as in web/src/lib/question.ts.
USUAL = {
    "dubai": (360, 660, 900, 1080),
    "abu_dhabi": (360, 660, 900, 1080),
    "riyadh": (360, 660, 900, 1080),
    "doha": (300, 600, 930, 1110),
    "kuwait_city": (360, 660, 960, 1140),
    "muscat": (360, 660, 930, 1110),
    "manama": (360, 660, 960, 1140),
}

# The day on the landing page's board: four weeks before the midday ban began, with every signal in it.
BOARD_DAY = "2025-05-17"
BOARD_TASK = {"name": "Rebar and formwork", "intensity": "heavy", "place": "sun", "hours": 8}


def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _packed(field: list[dict]) -> str:
    """Each hour's WBGT as two hex digits, in tenths of a degree above 15 °C. 00: no weather."""
    def two(x: float | None) -> str:
        return "00" if x is None else f"{min(255, max(1, round((x - 15) * 10))):02x}"
    return "".join(two(x) for day in field for x in day["wbgt_c"])


def question(key: str) -> planning.ShiftQuestion:
    start, rest, back, end = USUAL[key]
    return planning.ShiftQuestion.model_validate({
        "site": {"key": key, "name": ""},
        "usual": {"start_min": start, "end_min": end, "break_start_min": rest, "break_min": back - rest},
        "limits": {"earliest_min": 240, "latest_min": 1200, "split_ok": True},
        "tasks": TASKS,
        "crew": {"size": 1, "new_arrivals": 0, "new_arrival_day": 0},
    })


def measure(key: str) -> dict:
    start, rest, back, end = USUAL[key]
    check = planning.site_check(question(key))
    days, person = check["period"]["days"], check["per_worker"]
    ban = check["ban_window"]["start_min"], check["ban_window"]["end_min"]
    return {
        "city": check["site"]["name"],
        "summer": int(check["period"]["start"][:4]),
        "from": check["period"]["start"],
        "to": check["period"]["end"],
        "days": days,
        "days_past_limits": check["days_over"],
        "usual_shift": f"{_clock(start)}–{_clock(rest)}, {_clock(back)}–{_clock(end)}",
        "usual_blocks": [[start, rest], [back, end]],
        "scheduled_h": person["scheduled_h"],
        "fits_today_h": person["usual_inside_h"],
        "fits_reordered_h": person["reordered_h"],
        "fits_moved_h": person["plan_inside_h"],
        "hours_past_limits": person["over_h"],
        "hours_past_limits_before_ban_season": check["over_h_before_ban_season"],
        "stopped_by_law_h": person["banned_h"],
        "stopped_by_law_moved_h": person["banned_moved_h"],
        "stopped_by_law_with_nights_h": person["banned_night_h"],
        "fits_today_h_per_day": round(person["usual_inside_h"] / days, 1),
        "fits_moved_h_per_day": round(person["plan_inside_h"] / days, 1),
        "no_heavy_work_h_per_day": check["heatmap"]["no_work_h"],
        "ban": list(ban),
        "ban_h_per_day": (ban[1] - ban[0]) / 60,
        "ban_from": check["ban_season_start"],
        "ban_to": check["ban_season_end"],
        "moved_shift": {
            m["month"]: [[b["start_min"], b["end_min"]] for b in m["blocks"]] for m in check["months"]
        },
        "heat": _packed(check["field"]),
    }


def table(cities: list[dict]) -> str:
    rows = [
        "| City, summer | Usual shift | Fits at today's times | Fits with the shift moved |",
        "|---|---|---:|---:|",
    ]
    rows += [
        f"| {c['city']}, {c['summer']} | {c['usual_shift']} | {c['fits_today_h_per_day']} h "
        f"| {c['fits_moved_h_per_day']} h |"
        for c in cities
    ]
    return "\n".join(rows)


def station_table(stations: list[dict]) -> str:
    def hours(pair: list[float]) -> str:
        return f"{pair[0]} → {pair[1]} h"

    rows = [
        "| City | Station | Our weather | Station readings | Our heat minus theirs |",
        "|---|---|---:|---:|---:|",
    ]
    rows += [
        f"| {s['city']} | {s['station']} | {hours(s['ours_h_per_day'])} "
        f"| {hours(s['station_h_per_day'])} | {_signed(s['wbgt_difference_c'])} °C |"
        for s in stations
    ]
    return "\n".join(rows)


def forecast_table(places: list[dict]) -> str:
    rows = [
        "| Station | Forecast heat minus theirs | Planned work past the limits, if nobody reads a meter "
        "| Today's times | Our plan | Weather known in advance |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    rows += [
        f"| {p['place']} | {_signed(p['difference_c'])} °C | {p['planned_past_pct']}% "
        f"| {p['usual_h']} h | {p['inside_h']} h | {p['known_h']} h |"
        for p in places
    ]
    return "\n".join(rows)


def now_table(checked: dict) -> str:
    """How close the live board's figure for right now came to an instrument on the spot."""
    gulf, city = checked["gulf"], checked["singapore"]
    rows = [
        "| Place, and where the figure came from | Within 1 °C | Within 2 °C | Average error "
        "| Within 1 °C when it was 32 °C or more |",
        "|---|---:|---:|---:|---:|",
    ]
    rows += [
        f"| {name} | {c['within_1c_pct']}% | {c['within_2c_pct']}% | {c['typical_c']} °C "
        f"| {c['hot']['within_1c_pct']}% |"
        for name, c in (
            ("Gulf: the forecast alone", gulf["forecast"]),
            ("Gulf: with the nearest airport's last report", gulf["airport"][0]),
            ("Gulf: with a meter on the spot, read every hour", gulf["own_meter"]["every_hour"]),
            ("Singapore: the forecast alone", city["forecast"]),
            ("Singapore: the highest of the three nearest meters", city["highest_of_three"]),
            ("Singapore: with a meter on the spot, read every hour", city["own_meter"]),
        )
    ]
    return "\n".join(rows)


def margin_table(checked: dict) -> str:
    """How often the board gives too much or too little work, for each way it could act on an estimate."""
    work = checked["gulf"]["work"]

    def shares(row: dict, which: str) -> str:
        return " / ".join(f"{kind[which]}%" for kind in row.values())

    return "\n".join([
        "| The board | More work than the limits allow | Less work than they allow |",
        "|---|---:|---:|",
        *(
            f"| {name} | {shares(work[key], 'too_much_pct')} | {shares(work[key], 'too_little_pct')} |"
            for name, key in (
                ("On its estimate as it stands", "0.0"),
                (f"**Acting {work['early_c']} °C early, as it does**", f"{work['early_c']:.1f}"),
                ("Acting 1 °C early", "1.0"),
                ("**As it does, with a meter on the spot read every hour**", "own_meter"),
            )
        ),
    ])


def log_table(checked: dict) -> str:
    """How close the board comes to a meter's log, from the weather alone and with its readings typed in."""
    gulf, city = checked["gulf"], checked["singapore"]

    def row(name: str, share) -> str:
        return f"| {name} | " + " | ".join(
            str(share(where[way])) for where in (gulf, city) for way in ("alone", "hourly")
        ) + " |"

    return "\n".join([
        f"| | {gulf['logs']} summers at Gulf weather stations, weather alone | The same, readings typed in | "
        f"{city['logs']} heat meters in Singapore, weather alone | The same, readings typed in |",
        "|---|---:|---:|---:|---:|",
        row("Average difference", lambda w: f"{_signed(w['average_c'])} °C"),
        row("Readings within 1 °C", lambda w: f"{w['within_1c_pct']}%"),
        row("Stop hours missed", lambda w: f"{w['missed_pct']}%"),
        row("Stop hours missed by more than 1 °C", lambda w: f"{w['missed_by_1c_pct']}%"),
        row("Hours that the board stopped and the meter did not", lambda w: f"{w['sooner_pct']}%"),
        "| **Logs that pass all three marks** | " + " | ".join(
            f"**{where[way]['fair_logs_that_pass']} of {where['fair_logs']}**"
            for where in (gulf, city) for way in ("alone", "hourly")
        ) + " |",
    ])


def _signed(value: float) -> str:
    return f"{value:+.1f}".replace("-", "−") if value else "0.0"


def landing_data(cities: dict[str, dict]) -> str:
    """What the landing page draws its pictures from."""
    drawn = ("from", "usual_blocks", "ban", "ban_from", "ban_to", "moved_shift", "heat")
    return json.dumps(
        {key: {name: c[name] for name in drawn} for key, c in cities.items()},
        ensure_ascii=False, separators=(",", ":"),
    )


def landing_rows(cities: dict[str, dict]) -> str:
    """The city table of the landing page. The ``<small>`` labels stand in for the headings on a phone."""
    def shift(blocks: list[list[int]]) -> str:
        return "<br>".join(f"{_clock(a)}–{_clock(b)}" for a, b in blocks)

    return "".join(
        f'\n        <tr><th scope="row">{c["city"]} <small>{c["summer"]}</small></th>'
        f'<td class="heat" data-city="{key}"></td>'
        f'<td class="usual"><small>Usual shift</small>{shift(c["usual_blocks"])}</td>'
        f'<td class="fit">{c["fits_today_h_per_day"]} h <small>inside limits</small></td>'
        f'<td class="moved"><small>Moved shift, July</small>{shift(c["moved_shift"][f"{c['summer']}-07"])}</td>'
        f'<td class="fit">{c["fits_moved_h_per_day"]} h <small>inside limits</small></td></tr>'
        for key, c in cities.items()
    ) + "\n      "


def board_day() -> dict:
    """A recorded day in Dubai as the live board shows it, from the start of the shift to its end."""
    answer = planning.live(planning.LiveQuestion.model_validate(
        question("dubai").model_dump(mode="json") | {
            "tasks": [BOARD_TASK], "replay": True, "replay_on": BOARD_DAY,
        }
    ))
    [lane], shift = answer["lanes"], answer["shift"]
    start, end = shift["start_min"], shift["end_min"]
    during = slice(start // 30, end // 30)
    return {
        "date": answer["date"], "task": lane["task"], "shift": [start, end],
        "stretches": [
            [s["start_min"], s["end_min"], s["signal"], s["reason"]]
            for s in lane["stretches"] if s["signal"] != "off"
        ],
        "drinks": lane["drinks"], "drink_minutes": answer["drink_minutes"], "drink_ml": lane["drink_ml"],
        "wbgt_c": lane["wbgt_c"][during], "work_min": lane["work_min"][during],
        "limit_c": lane["limits"][-1]["up_to_c"],
        "words": {
            w["code"]: [w["work"], w["drink"], w["rest"], w["stop"]] for w in answer["words"] if w["code"] != "en"
        },
    }


def rule_rows() -> str:
    """The midday bans that the planner keeps to."""
    def day(month_day: tuple[int, int]) -> str:
        return f"{month_day[1]} {date(2000, month_day[0], 1):%B}"

    def also(rule: calendar_ban.BanRule) -> str:
        if rule.wbgt_cutoff_c is not None:
            return f"Work also stops above {rule.wbgt_cutoff_c}&nbsp;°C WBGT, at any hour"
        return f"Fine: {rule.fine_note}" if rule.fine_note else ""

    return "".join(
        f'\n        <tr><th scope="row">{planning.COUNTRIES[code][0]}</th>'
        f"<td>{rule.daily_start:%H:%M}–{rule.daily_end:%H:%M}</td>"
        f"<td>{day(rule.season_start)} to {day(rule.season_end)}</td><td>{also(rule)}</td></tr>"
        for code, rule in calendar_ban.GCC_BANS.items()
    ) + "\n      "


def html_rows(cities: dict[str, dict]) -> str:
    return "".join(
        f'<tr><td>{c["city"]}, {c["summer"]}</td><td class="shift-col">{c["usual_shift"]}</td>'
        f'<td class="n">{c["fits_today_h_per_day"]} h</td><td class="n">{c["fits_moved_h_per_day"]} h</td></tr>'
        for c in cities.values()
    )


def web_figures(cities: dict[str, dict]) -> dict[str, dict]:
    """Everything that a ``data-figure`` on the web can name."""
    checked, now = (json.loads(path.read_text(encoding="utf-8")) for path in (INSTRUMENT_CHECK, NOW_CHECK))
    hot, gulf, city = checked["heat_figure"]["hot"], now["gulf"], now["singapore"]
    logs = json.loads(METER_CHECK.read_text(encoding="utf-8"))
    return cities | {
        "stations": json.loads(STATION_CHECK.read_text(encoding="utf-8"))["summary"],
        "meters": checked["heat_figure"],
        "hottest": hot | {"too_cool_c": -hot["difference_c"]},
        "corrected": checked["heat_figure"]["corrected"],
        "limits": {"no_heavy_work_above_c": WBGT_TLV[MetabolicCategory.HEAVY]["25"]},
        "forecasts": checked["plans"]["gulf"] | {"count": checked["plans"]["forecasts"]},
        # The figure for right now: from the forecast alone, then with somebody nearby measuring.
        "gulf_now": gulf["forecast"] | {"places": gulf["places"]},
        "airport_now": gulf["airport"][0],
        "gulf_meter_now": gulf["own_meter"]["every_hour"],
        "singapore_now": city["forecast"] | {"sensors": city["sensors"], "days": city["days"]},
        "sensors_now": city["highest_of_three"],
        "meter_now": city["own_meter"],
        "gulf_logs": logs["gulf"]["hourly"] | {
            "count": logs["gulf"]["logs"], "pass_alone": logs["gulf"]["alone"]["fair_logs_that_pass"],
        },
        "city_logs": logs["singapore"]["hourly"] | {
            "count": logs["singapore"]["fair_logs"], "line_c": round(logs["singapore"]["line_c"]),
        },
    }


def with_figures(page: str, figures: dict[str, dict]) -> str:
    """``<span data-figure="dubai.fits_moved_h">629</span>``, filled in from the engine."""
    return FIGURE.sub(lambda m: f"{m[1]}{figures[m[2]][m[3]]:,}", page)


def _between(text: str, start: str, end: str, body: str) -> str:
    head, rest = text.split(start)
    return head + start + body + end + rest.split(end, 1)[1]


def main() -> None:
    with ProcessPoolExecutor() as pool:
        cities = dict(zip(USUAL, pool.map(measure, USUAL)))
    stations = json.loads(STATION_CHECK.read_text(encoding="utf-8"))["stations"]
    places = json.loads(INSTRUMENT_CHECK.read_text(encoding="utf-8"))["plans"]["gulf"]["by_place"]
    now = json.loads(NOW_CHECK.read_text(encoding="utf-8"))
    rows = table(list(cities.values()))
    OUT.write_text(json.dumps({
        "about": "Per person. Limits are published hourly work and rest times for people used to the "
                 "heat (ACGIH TLV, checked with ISO 7933). Written by scripts/public_numbers.py.",
        "work": "3 h heavy, 3 h moderate and 2 h light work in the sun. The shift may move between "
                "04:00 and 20:00, and keeps to the midday ban.",
        "cities": cities,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    for page, start, end, body in (
        *((page, START, END, f"\n{rows}\n") for page in TABLE_PAGES),
        (TABLE_PAGES[1], STATIONS_START, STATIONS_END, f"\n{station_table(stations)}\n"),
        (TABLE_PAGES[1], FORECASTS_START, FORECASTS_END, f"\n{forecast_table(places)}\n"),
        (TABLE_PAGES[1], NOW_START, NOW_END, f"\n{now_table(now)}\n"),
        (TABLE_PAGES[1], MARGIN_START, MARGIN_END, f"\n{margin_table(now)}\n"),
        (TABLE_PAGES[1], LOGS_START, LOGS_END, f"\n{log_table(json.loads(METER_CHECK.read_text(encoding='utf-8')))}\n"),
        (LANDING, DATA_START, DATA_END, landing_data(cities)),
        (LANDING, DAY_START, DAY_END, json.dumps(board_day(), ensure_ascii=False, separators=(",", ":"))),
        (LANDING, ROWS_START, ROWS_END, landing_rows(cities)),
        (LANDING, RULES_START, RULES_END, rule_rows()),
        (SITE_CLAIMS, ROWS_START, ROWS_END, html_rows(cities)),
    ):
        page.write_text(_between(page.read_text(encoding="utf-8"), start, end, body), encoding="utf-8")
    figures = web_figures(cities)
    for page in HTML_PAGES:
        page.write_text(with_figures(page.read_text(encoding="utf-8"), figures), encoding="utf-8")
    print(rows)


if __name__ == "__main__":
    main()
