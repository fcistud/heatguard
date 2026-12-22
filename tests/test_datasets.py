"""Tests for dataset manifest, policy corpus, and forecast caching."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from heatguard import datasets
from heatguard.service import forecast_timeline
from heatguard.weather.openmeteo import forecast_cache_name_for


@pytest.fixture
def dubai_forecast_cache(dubai, tmp_path, monkeypatch):
    """Copy committed Dubai archive slice into a synthetic forecast cache file."""
    from heatguard._paths import CACHE_DIR, cache_file
    from heatguard.weather.openmeteo import cache_name_for, fetch_archive

    archive_path = cache_file(cache_name_for(dubai, __import__("datetime").date(2025, 5, 1),
                               __import__("datetime").date(2025, 9, 15)))
    if not archive_path.exists():
        pytest.skip("Dubai archive cache not present")

    payload = json.loads(archive_path.read_text())
    # Trim to a short window so the forecast parser still gets valid hourly data.
    h = payload["hourly"]
    n = min(72, len(h["time"]))
    trimmed = {**payload, "hourly": {k: v[:n] for k, v in h.items()}}
    fc_name = forecast_cache_name_for(dubai, 2, 1)
    fc_path = tmp_path / fc_name
    fc_path.write_text(json.dumps(trimmed))
    monkeypatch.setattr(datasets, "CACHE_DIR", tmp_path)
    from heatguard.weather import openmeteo

    monkeypatch.setattr(openmeteo, "CACHE_DIR", tmp_path)

    def _cache_file(name: str) -> Path:
        return tmp_path / name

    monkeypatch.setattr(openmeteo, "cache_file", _cache_file)
    return fc_path


def test_manifest_lists_all_gulf_archives():
    archives = datasets.archive_specs()
    keys = {a.site_key for a in archives}
    assert "dubai" in keys
    assert "riyadh" in keys
    assert "doha" in keys
    assert len(archives) >= 7


def test_policy_corpus_has_real_documents():
    corpus = datasets.load_policy_corpus()
    assert len(corpus) >= 4
    ids = {p["id"] for p in corpus}
    assert "gcc_ban_summary" in ids
    assert "ilo_wrs_excerpt" in ids
    assert all(len(p["text"]) > 100 for p in corpus)


def test_epidemiology_loads():
    epi = datasets.load_epidemiology()
    assert "gulf_outdoor_labour" in epi
    assert epi["gulf_outdoor_labour"]["intervention_aki_reduction"] == 0.94


def test_inventory_reports_policy_and_weather():
    inv = datasets.inventory()
    assert inv["weather"]["archive_total"] >= 7
    assert inv["weather"]["archive_required_cached"] == inv["weather"]["archive_required"]
    assert inv["weather"]["forecast_cached"] == inv["weather"]["forecast_total"]
    assert inv["policy"]["file_count"] >= 4
    assert inv["epidemiology"]["source_count"] >= 1


def test_required_archives_are_cached_not_just_declared():
    """Manifest-only counts must not pass when a required cache file is missing."""
    required = [a for a in datasets.archive_specs() if a.required]
    assert len(required) == 4
    assert all(a.cached for a in required)
    assert all(f.cached for f in datasets.forecast_specs())


def test_forecast_timeline_says_it_is_a_sample(dubai, dubai_forecast_cache):
    tl = forecast_timeline("dubai")
    assert tl["site"]["key"] == "dubai"
    assert tl["source"] == "open-meteo-forecast"
    assert tl["weather"]["source"] == "sample"
    assert tl["weather"]["as_of"].startswith("2026-06-21")
    assert (tl["past_days"], tl["forecast_days"]) == (1, 2)
    assert len(tl["rows"]) == 45


@pytest.mark.parametrize("site_key", ["dubai", "riyadh", "abu_dhabi", "doha"])
def test_forecast_window_is_one_unbroken_lawful_run_on_one_day(site_key):
    """It used to join the first WORK hour of day one to the last WORK hour of day three."""
    tl = forecast_timeline(site_key)
    day = tl["summary"]["plan_date"]
    assert day == "2026-06-21"
    start, end = (tl["summary"][f"recommended_shift_{x}"] for x in ("start", "end"))
    working = [
        r["hour"] for r in tl["rows"]
        if r["date"] == day and r["veteran_effective"]["signal"] == "WORK"
    ]
    if start is None:
        assert working == []
        return
    hours = list(range(int(start[:2]), int(end[:2])))
    assert set(hours) <= set(working)
    assert int(start[:2]) - 1 not in working and int(end[:2]) not in working


def test_longest_run():
    from heatguard.service import _longest_run

    assert _longest_run([]) is None
    assert _longest_run([7]) == (7, 8)
    assert _longest_run([5, 6, 7, 11, 12, 16, 17, 18, 19]) == (16, 20)
    assert _longest_run([5, 6, 16, 17]) == (5, 7)
