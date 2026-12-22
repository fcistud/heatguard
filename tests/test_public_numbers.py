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
    # "about two thirds more"
    assert PUBLISHED["dubai"]["fits_moved_h"] / PUBLISHED["dubai"]["fits_today_h"] == pytest.approx(5 / 3, abs=0.05)


@pytest.mark.parametrize("page", [public_numbers.LANDING, public_numbers.SITE_CLAIMS], ids=lambda p: p.parent.name)
def test_the_city_tables_on_the_web_are_the_published_ones(page):
    shown = _between(page.read_text(encoding="utf-8"), public_numbers.ROWS_START, public_numbers.ROWS_END)
    assert shown == public_numbers.html_rows(PUBLISHED)


def test_every_marked_figure_on_the_web_is_the_published_one():
    marked = {p: p.read_text(encoding="utf-8") for p in public_numbers.HTML_PAGES}
    marked = {p: text for p, text in marked.items() if "data-figure=" in text}
    assert {p.name for p in marked} >= {"index.html", "problem.html", "roi.html"}
    for path, text in marked.items():
        assert len(public_numbers.FIGURE.findall(text)) == text.count("data-figure="), path
        assert public_numbers.with_figures(text, PUBLISHED) == text, path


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
