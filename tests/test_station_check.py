"""scripts/station_check.py: reading station reports, without the network."""
from __future__ import annotations

import importlib.util
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from heatguard.types import Weather

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("station_check", ROOT / "scripts" / "station_check.py")
sc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sc)

HEADER = (
    "DATE|temperature|temperature_Quality_Code|dew_point_temperature"
    "|dew_point_temperature_Quality_Code|wind_speed"
)
HOUR = datetime(2025, 7, 15, 6, tzinfo=timezone.utc)
REPORT = json.loads((ROOT / "data" / "station_check.json").read_text(encoding="utf-8"))


def _read(*rows):
    return sc.read_reports([HEADER, *rows])


def _ours(hours, **changes):
    fields = {
        "tdb_c": 40.0, "rh_pct": 30.0, "wind_ms": 3.0, "shortwave_wm2": 700.0,
        "direct_wm2": 550.0, "dew_point_c": 19.0, "pressure_hpa": 1000.0,
    } | changes
    local = timezone(timedelta(hours=4))
    return [
        Weather(timestamp=(HOUR + timedelta(hours=h)).astimezone(local), **fields)
        for h in range(hours)
    ]


def test_the_report_nearest_the_hour_is_used():
    got = _read(
        "2025-07-15T05:50:00|38.0|1|20.0|1|2.0",
        "2025-07-15T06:00:00|39.0|1|21.0|1|3.0",
        "2025-07-15T06:30:00|45.0|1|22.0|1|4.0",
    )
    assert got == {HOUR: (39.0, 21.0, 3.0)}


@pytest.mark.parametrize("row", [
    "2025-07-15T06:00:00|39.0|3|21.0|1|3.0",  # NOAA marks the temperature as wrong
    "2025-07-15T06:00:00|39.0|1|21.0|2|3.0",  # and here the dew point as suspect
    "2025-07-15T06:00:00||1|21.0|1|3.0",
    "2025-07-15T06:20:00|39.0|1|21.0|1|3.0",  # too far from any hour
])
def test_doubtful_reports_are_left_out(row):
    assert _read(row) == {}


def test_short_gaps_are_joined_and_long_ones_stay_blank():
    x = math.nan
    got = sc.bridge(np.array([30.0, x, x, 33.0, x, x, x, 37.0]))
    assert got[:4] == pytest.approx([30, 31, 32, 33])
    assert np.isnan(got[4:7]).all() and got[7] == 37


def test_humidity_from_the_dew_point():
    assert sc.humidity(30.0, 30.0) == 100.0
    assert sc.humidity(40.0, 20.0) == pytest.approx(31.7, abs=0.2)


def test_station_readings_replace_ours_and_sunlight_does_not_change():
    reports = {HOUR: (35.0, 25.0, 1.0), HOUR + timedelta(hours=1): (36.0, 25.0, math.nan)}
    first, second, *_ = sc.on_station(_ours(2), reports)
    assert (first.tdb_c, first.wind_ms, first.shortwave_wm2) == (35.0, 1.0, 700.0)
    assert (second.tdb_c, second.wind_ms) == (36.0, 3.0)  # no wind reported: ours


def test_hours_without_a_station_reading_are_blank():
    rows = sc.on_station(_ours(6), {HOUR: (35.0, 25.0, 1.0), HOUR + timedelta(hours=5): (36.0, 25.0, 1.0)})
    assert [math.isnan(r.tdb_c) for r in rows] == [False, True, True, True, True, False]
    assert math.isnan(rows[2].rh_pct)


def test_the_summary_quotes_the_whole_spread():
    assert REPORT["summary"] == sc.summary(REPORT["stations"])
    assert {(r["key"], r["id"]) for r in REPORT["stations"]} == {
        (city, station) for city, group in sc.STATIONS.items() for station in group
    }


def test_the_check_was_run_on_the_figures_we_publish():
    """When these change, run scripts/station_check.py again."""
    cities = json.loads((ROOT / "data" / "public_numbers.json").read_text(encoding="utf-8"))["cities"]
    assert REPORT["checked_against"] == {
        key: [c["fits_today_h_per_day"], c["fits_moved_h_per_day"]] for key, c in cities.items()
    }
