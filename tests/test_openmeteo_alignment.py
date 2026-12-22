"""Open-Meteo stamps instants for temperature but preceding-hour means for radiation."""
from __future__ import annotations

import json

from heatguard._paths import CACHE_DIR
from heatguard.sites import get_site
from heatguard.weather import openmeteo


def _payload(times, sw, tdb):
    n = len(times)
    return {
        "utc_offset_seconds": 14400,
        "hourly": {
            "time": times,
            "temperature_2m": tdb,
            "relative_humidity_2m": [40.0] * n,
            "wind_speed_10m": [2.0] * n,
            "shortwave_radiation": sw,
            "direct_radiation": [x * 0.8 for x in sw],
            "dew_point_2m": [20.0] * n,
            "surface_pressure": [1000.0] * n,
        },
    }


def test_a_row_describes_the_hour_that_starts_at_its_stamp():
    payload = _payload(
        ["2025-07-01T06:00", "2025-07-01T07:00", "2025-07-01T08:00"],
        [50.0, 250.0, 450.0],
        [30.0, 32.0, 36.0],
    )
    rows = openmeteo._parse(payload, get_site("dubai"))
    assert [r.timestamp.hour for r in rows] == [6, 7, 8]
    # 06:00-07:00 sunshine is what the provider stamps 07:00
    assert [r.shortwave_wm2 for r in rows[:2]] == [250.0, 450.0]
    assert [r.tdb_c for r in rows[:2]] == [31.0, 34.0]
    # nothing follows the last row, so it keeps the provider's own values
    assert (rows[2].shortwave_wm2, rows[2].tdb_c) == (450.0, 36.0)


def test_rows_are_not_averaged_across_a_gap():
    payload = _payload(["2025-07-01T06:00", "2025-07-01T09:00"], [50.0, 650.0], [30.0, 38.0])
    rows = openmeteo._parse(payload, get_site("dubai"))
    assert [r.shortwave_wm2 for r in rows] == [50.0, 650.0]
    assert [r.tdb_c for r in rows] == [30.0, 38.0]


def test_alignment_conserves_the_days_sunshine():
    site = get_site("riyadh")
    payload = json.loads(next(CACHE_DIR.glob("riyadh_20*.json")).read_text())
    raw = openmeteo.parse_samples(payload, site)
    rows = openmeteo._parse(payload, site)
    assert len(raw) == len(rows)
    day = slice(24, 48)
    assert sum(w.shortwave_wm2 for w in rows[day]) == sum(w.shortwave_wm2 for w in raw[25:49])
    # sunrise is close to 05:05: the provider's 06:00 stamp is the first with real sun
    assert rows[24 + 5].shortwave_wm2 == raw[24 + 6].shortwave_wm2 > 20
