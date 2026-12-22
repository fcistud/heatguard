#!/usr/bin/env python3
"""The figures we quote in public, worked out by the engine and nobody else.

One ordinary shift per city (the one the dashboard starts from) against a recorded summer.
Writes ``data/public_numbers.json``, the tables in the README, the claims page, the landing page
and the docs site, and every ``data-figure`` in those pages. ``tests/test_public_numbers.py``
fails when any of them is stale.

    uv run --extra api --extra ml python scripts/public_numbers.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from heatguard import planning  # noqa: E402

OUT = ROOT / "data" / "public_numbers.json"
TABLE_PAGES = (ROOT / "README.md", ROOT / "docs" / "ROI_AND_CLAIMS.md")
LANDING = ROOT / "landing" / "index.html"
SITE_CLAIMS = ROOT / "website" / "roi.html"
HTML_PAGES = (LANDING, *sorted((ROOT / "website").glob("*.html")))
START, END = "<!-- public-numbers:start -->", "<!-- public-numbers:end -->"
DATA_START, DATA_END = '<script type="application/json" id="cities">', "</script>"
ROWS_START, ROWS_END = '<tbody id="city-rows">', "</tbody>"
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


def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _july(check: dict) -> dict:
    """One month hour by hour: the picture on the landing page."""
    month = next(m for m in check["months"] if m["month"].endswith("-07"))
    heat = next(r for r in check["heatmap"]["rows"] if r["month"] == month["month"])
    return {
        "heavy_work_min_by_hour": heat["work_min"],
        "moved_shift": [[b["start_min"], b["end_min"]] for b in month["blocks"]],
        "ban": [check["ban_window"]["start_min"], check["ban_window"]["end_min"]],
        "fits_today_h": month["usual_inside_h"],
        "fits_moved_h": month["plan_inside_h"],
    }


def measure(key: str) -> dict:
    start, rest, back, end = USUAL[key]
    check = planning.site_check(planning.ShiftQuestion.model_validate({
        "site": {"key": key, "name": ""},
        "usual": {"start_min": start, "end_min": end, "break_start_min": rest, "break_min": back - rest},
        "limits": {"earliest_min": 240, "latest_min": 1200, "split_ok": True},
        "tasks": TASKS,
        "crew": {"size": 1, "new_arrivals": 0, "new_arrival_day": 0},
    }))
    days, person = check["period"]["days"], check["per_worker"]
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
        "fits_today_h_per_day": round(person["usual_inside_h"] / days, 1),
        "fits_moved_h_per_day": round(person["plan_inside_h"] / days, 1),
        "july": _july(check),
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


def landing_data(cities: dict[str, dict]) -> str:
    return json.dumps(cities, ensure_ascii=False, separators=(",", ":"))


def html_rows(cities: dict[str, dict]) -> str:
    return "".join(
        f'<tr><td>{c["city"]}, {c["summer"]}</td><td class="shift-col">{c["usual_shift"]}</td>'
        f'<td class="n">{c["fits_today_h_per_day"]} h</td><td class="n">{c["fits_moved_h_per_day"]} h</td></tr>'
        for c in cities.values()
    )


def with_figures(page: str, cities: dict[str, dict]) -> str:
    """``<span data-figure="dubai.fits_moved_h">629</span>``, filled in from the engine."""
    return FIGURE.sub(lambda m: f"{m[1]}{cities[m[2]][m[3]]:,}", page)


def _between(text: str, start: str, end: str, body: str) -> str:
    head, rest = text.split(start)
    return head + start + body + end + rest.split(end, 1)[1]


def main() -> None:
    cities = {key: measure(key) for key in USUAL}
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
        (LANDING, DATA_START, DATA_END, landing_data(cities)),
        (LANDING, ROWS_START, ROWS_END, html_rows(cities)),
        (SITE_CLAIMS, ROWS_START, ROWS_END, html_rows(cities)),
    ):
        page.write_text(_between(page.read_text(encoding="utf-8"), start, end, body), encoding="utf-8")
    for page in HTML_PAGES:
        page.write_text(with_figures(page.read_text(encoding="utf-8"), cities), encoding="utf-8")
    print(rows)


if __name__ == "__main__":
    main()
