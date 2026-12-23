"""Every figure we publish about hours comes from the engine, and is still true."""
from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("public_numbers", ROOT / "scripts" / "public_numbers.py")
public_numbers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(public_numbers)

PUBLISHED = json.loads((ROOT / "data" / "public_numbers.json").read_text(encoding="utf-8"))["cities"]
STATIONS = json.loads((ROOT / "data" / "station_check.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("key", sorted(PUBLISHED))
def test_the_published_figures_are_what_the_engine_says(key, monkeypatch):
    monkeypatch.setenv("HEATGUARD_LIVE_WEATHER", "0")
    assert public_numbers.measure(key) == PUBLISHED[key]


def _between(text: str, start: str, end: str) -> str:
    return text.split(start)[1].split(end)[0].strip()


@pytest.mark.parametrize("page", public_numbers.TABLE_PAGES, ids=lambda p: p.name)
def test_the_tables_are_the_published_ones(page):
    shown = _between(page.read_text(encoding="utf-8"), public_numbers.START, public_numbers.END)
    assert shown == public_numbers.table(list(PUBLISHED.values()))


def test_the_landing_page_carries_the_published_figures():
    page = public_numbers.LANDING.read_text(encoding="utf-8")
    assert _between(page, public_numbers.DATA_START, public_numbers.DATA_END) == public_numbers.landing_data(PUBLISHED)


def test_moving_a_dubai_shift_fits_half_to_two_thirds_more_work():
    """The landing page says so: two thirds on our weather, about half on each airport's readings."""
    assert PUBLISHED["dubai"]["fits_moved_h"] / PUBLISHED["dubai"]["fits_today_h"] == pytest.approx(5 / 3, abs=0.05)
    airports = [s["station_h_per_day"] for s in STATIONS["stations"] if s["key"] == "dubai"]
    assert len(airports) == 3
    for usual, moved in airports:
        assert moved / usual == pytest.approx(1.5, abs=0.1)


@pytest.mark.parametrize("page", [public_numbers.LANDING, public_numbers.SITE_CLAIMS], ids=lambda p: p.parent.name)
def test_the_city_tables_on_the_web_are_the_published_ones(page):
    shown = _between(page.read_text(encoding="utf-8"), public_numbers.ROWS_START, public_numbers.ROWS_END)
    assert shown == public_numbers.html_rows(PUBLISHED)


def test_every_marked_figure_on_the_web_is_the_published_one():
    marked = {p: p.read_text(encoding="utf-8") for p in public_numbers.HTML_PAGES}
    marked = {p: text for p, text in marked.items() if "data-figure=" in text}
    assert {p.name for p in marked} >= {"index.html", "problem.html", "roi.html", "science.html", "faq.html"}
    figures = PUBLISHED | {"stations": STATIONS["summary"]}
    for path, text in marked.items():
        assert len(public_numbers.FIGURE.findall(text)) == text.count("data-figure="), path
        assert public_numbers.with_figures(text, figures) == text, path


def test_the_claims_page_quotes_the_published_figures():
    text = (ROOT / "docs" / "ROI_AND_CLAIMS.md").read_text(encoding="utf-8")
    text = re.sub(r"\s+", " ", text)
    d = PUBLISHED["dubai"]
    for sentence in (
        f"{d['hours_past_limits']} of {d['scheduled_h']:,} scheduled hours",
        f"{d['fits_moved_h_per_day']} hours a day inside the limits instead of {d['fits_today_h_per_day']}",
        f"fits {d['fits_moved_h_per_day']} of 8 hours",
        f"{d['fits_moved_h'] - d['fits_today_h']} per person over the summer ({d['fits_today_h']} to {d['fits_moved_h']})",
        f"at today's times costs {d['hours_past_limits']} hours per person. With the shift moved it costs "
        f"{d['scheduled_h'] - d['fits_moved_h']}",
    ):
        assert sentence in text, sentence


def _flat(path: Path) -> str:
    return re.sub(r"[\s*]+", " ", path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", ["README.md", "docs/ROI_AND_CLAIMS.md"])
def test_the_station_check_is_quoted_as_it_came_out(name):
    s, text = STATIONS["summary"], _flat(ROOT / name)
    assert f"{s['count']} weather stations" in text
    assert f"{s['gain_low']} to {s['gain_high']} hours" in text
    assert f"within 2 °C {s['within_2c_pct']}% of the time" in text


def test_the_claims_page_shows_every_station():
    path = ROOT / "docs" / "ROI_AND_CLAIMS.md"
    shown = _between(
        path.read_text(encoding="utf-8"), public_numbers.STATIONS_START, public_numbers.STATIONS_END
    )
    assert shown == public_numbers.station_table(STATIONS["stations"])
    text, s = _flat(path), STATIONS["summary"]
    dubai = [r for r in STATIONS["stations"] if r["key"] == "dubai"]
    past = sorted(r["station_past_limits_h"] for r in dubai)
    assert f"for {past[0]} to {past[-1]} hours on the three airports' readings" in text
    assert f"On our own weather it is {s['our_gain_low']} to {s['our_gain_high']}" in text
    assert f"within 1 °C of the station {s['within_1c_pct']}% of the time" in text
    # "It reads too cool at the Doha, Muscat and Bahrain airports ... Our hours are too generous there."
    for r in STATIONS["stations"]:
        if r["station"] in ("Doha Intl", "Hamad Intl", "Muscat Intl", "Bahrain Intl"):
            assert r["wbgt_difference_before_9am_c"] <= r["wbgt_difference_c"] < -0.3, r["station"]
            assert r["station_h_per_day"][1] < r["ours_h_per_day"][1], r["station"]
