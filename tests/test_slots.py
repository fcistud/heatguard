"""The half-hour slot engine must agree with the scalar scheduler, exactly."""
from __future__ import annotations

import json
import math
from dataclasses import replace
from datetime import datetime, timedelta

import numpy as np
import pytest

from heatguard import calendar_ban, scheduler
from heatguard import slots as S
from heatguard._paths import CACHE_DIR
from heatguard.sites import get_site
from heatguard.types import Exposure, MetabolicCategory as MC, Worker
from heatguard.weather import openmeteo

from conftest import TZ3, weather

WORKERS = {
    "veteran": Worker("v", days_on_job=120, acclimatized=True),
    "first_day": Worker("n0", days_on_job=0, acclimatized=False),
    "fourth_day": Worker("n3", days_on_job=3, acclimatized=False),
}


def _season(key: str) -> dict:
    return json.loads(next(CACHE_DIR.glob(f"{key}_20*.json")).read_text())


def _samples(hours: int = 25, **over) -> list:
    """A plain sunny day, stamped the way Open-Meteo stamps it."""
    base = {"tdb": 38.0, "rh": 30.0, "wind": 3.0}
    base.update(over)
    out = []
    for h in range(hours):
        sun = max(0.0, 900.0 * math.sin(math.pi * (h - 5) / 14)) if 5 < h < 19 else 0.0
        w = weather(0, base["tdb"], base["rh"], wind=base["wind"], sw=sun, direct=sun * 0.8)
        out.append(replace(w, timestamp=w.timestamp + timedelta(hours=h)))
    return out


@pytest.mark.parametrize("key", ["riyadh", "dubai", "doha"])
def test_array_limits_equal_the_scalar_scheduler(key):
    """Every intensity and worker, on real weather: same minutes, same WBGT."""
    site = get_site(key)
    rows = openmeteo._parse(_season(key), site)[: 24 * 80]
    hours = S.slots_from_hours(rows, site)
    load = S.heat_load(hours, Exposure.SUN)
    picks = [i for i in range(len(rows)) if i % 24 in (5, 9, 12, 15, 18)][::7]
    for cat in (MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY):
        for name, worker in WORKERS.items():
            minutes = S.work_minutes_per_hour(load, cat, worker)
            for i in picks:
                c = scheduler.build_conditions(rows[i], site, cat)
                assert load.wbgt_c[i] == pytest.approx(c.wbgt_c, abs=1e-9)
                expected = scheduler.decide(c, worker).cycle.work_min_per_hour
                assert minutes[i] == expected, (key, rows[i].timestamp, cat, name)


def test_conditions_at_round_trips_through_the_scheduler():
    site = get_site("riyadh")
    series = S.build_slots(_samples(), site)
    for exposure in Exposure:
        load = S.heat_load(series, exposure)
        minutes = S.work_minutes_per_hour(load, MC.MODERATE, WORKERS["veteran"])
        for i in (10, 20, 30):
            c = S.conditions_at(series, load, i, MC.MODERATE)
            assert scheduler.decide(c, WORKERS["veteran"]).cycle.work_min_per_hour == minutes[i]


def test_half_hours_keep_the_hourly_radiation_total():
    """Splitting an hour must move sunshine inside it, never add or lose any."""
    site = get_site("dubai")
    samples = openmeteo.parse_samples(_season("dubai"), site)[: 24 * 5]
    series = S.build_slots(samples, site)
    halves = series.shortwave_wm2.reshape(-1, 2)
    hourly = np.array([w.shortwave_wm2 for w in samples[1:]])
    assert np.allclose(halves.mean(axis=1), hourly)
    morning = [i for i, t in enumerate(series.starts[::2]) if t.hour == 8]
    evening = [i for i, t in enumerate(series.starts[::2]) if t.hour == 16]
    assert (halves[morning, 0] < halves[morning, 1]).all()
    assert (halves[evening, 0] > halves[evening, 1]).all()


def test_slots_cover_each_day_without_gaps():
    series = S.build_slots(_samples(49), get_site("riyadh"))
    assert len(series) == 96
    steps = {b - a for a, b in zip(series.starts, series.starts[1:])}
    assert steps == {timedelta(minutes=30)}


def test_missing_weather_allows_no_work():
    """A null temperature must never look like a cool hour."""
    site = get_site("riyadh")
    samples = _samples(25, tdb=20.0)
    samples[10] = replace(samples[10], tdb_c=float("nan"))
    series = S.build_slots(samples, site)
    minutes = S.work_minutes_per_hour(
        S.heat_load(series, Exposure.SUN), MC.LIGHT, WORKERS["veteran"]
    )
    touched = [i for i, t in enumerate(series.starts) if t.hour in (9, 10)]
    assert not series.valid[touched].any()
    assert (minutes[touched] == 0).all()
    assert (np.delete(minutes, touched) == 60).all()


@pytest.mark.parametrize("field", ["rh_pct", "shortwave_wm2", "direct_wm2"])
def test_a_slot_needs_humidity_and_sunlight_too(field):
    """Missing sunlight read as zero would make noon look like night."""
    samples = _samples(25, tdb=20.0)
    samples[12] = replace(samples[12], **{field: float("nan")})
    series = S.build_slots(samples, get_site("riyadh"))
    assert not series.valid.all()
    minutes = S.work_minutes_per_hour(
        S.heat_load(series, Exposure.SUN), MC.LIGHT, WORKERS["veteran"]
    )
    assert (minutes[~series.valid] == 0).all()


def test_null_cells_become_nan_only_when_asked():
    payload = {
        "utc_offset_seconds": 10800,
        "hourly": {
            "time": ["2024-07-15T09:00", "2024-07-15T10:00"],
            "temperature_2m": [None, 40.0],
            "relative_humidity_2m": [20, None],
            "wind_speed_10m": [2, 2],
            "shortwave_radiation": [None, 600],
            "direct_radiation": [400, None],
            "dew_point_2m": [10, 10],
            "surface_pressure": [940, 940],
        },
    }
    site = get_site("riyadh")
    strict = openmeteo.parse_samples(payload, site, missing_as_nan=True)
    assert math.isnan(strict[0].tdb_c) and math.isnan(strict[1].rh_pct)
    assert math.isnan(strict[0].shortwave_wm2) and math.isnan(strict[1].direct_wm2)
    lenient = openmeteo.parse_samples(payload, site)
    assert lenient[0].tdb_c == 0.0 and lenient[1].rh_pct == 30.0


def test_shade_is_cooler_than_sun_and_never_warmer():
    series = S.build_slots(_samples(), get_site("riyadh"))
    sun, shade = (S.heat_load(series, e) for e in (Exposure.SUN, Exposure.SHADE))
    day = series.shortwave_wm2 > 100
    assert (shade.wbgt_c[day] < sun.wbgt_c[day]).all()
    assert (shade.wbgt_c <= sun.wbgt_c + 1e-9).all()


def test_indoor_air_is_treated_as_still():
    series = S.build_slots(_samples(wind=6.0), get_site("riyadh"))
    indoor = S.heat_load(series, Exposure.INDOOR)
    assert set(indoor.wind_ms) == {0.3}
    assert (indoor.globe_c == indoor.tdb_c).all()


def test_site_meter_offset_moves_wbgt_and_radiant_load_together():
    series = S.build_slots(_samples(), get_site("riyadh"))
    plain = S.heat_load(series, Exposure.SUN)
    hotter = S.heat_load(series, Exposure.SUN, meter_offset_c=1.5)
    assert np.allclose(hotter.wbgt_c - plain.wbgt_c, 1.5)
    assert (hotter.globe_c >= plain.globe_c).all()
    limit = S.work_minutes_per_hour(plain, MC.HEAVY, WORKERS["veteran"])
    tighter = S.work_minutes_per_hour(hotter, MC.HEAVY, WORKERS["veteran"])
    assert (tighter <= limit).all() and (tighter < limit).any()


@pytest.mark.parametrize(
    ("key", "first", "last"),
    [
        ("riyadh", "12:00", "14:30"),
        ("dubai", "12:30", "14:30"),       # an hourly grid cannot express 12:30
        ("muscat", "12:30", "15:00"),
        ("kuwait_city", "11:00", "15:30"),
        ("doha", "10:00", "15:00"),
    ],
)
def test_ban_mask_follows_the_law_to_the_half_hour(key, first, last):
    site = get_site(key)
    samples = [replace(w, tdb_c=25.0) for w in _samples()]
    series = S.build_slots(samples, site)
    mask = S.banned_mask(series, S.heat_load(series, Exposure.SUN).wbgt_c)
    banned = [t.strftime("%H:%M") for t, b in zip(series.starts, mask) if b]
    assert (banned[0], banned[-1]) == (first, last)
    assert len(banned) == int(mask.sum()) and mask.any()


def test_qatar_cutoff_bans_hot_slots_outside_the_window():
    site = get_site("doha")
    series = S.build_slots(_samples(tdb=43.0, rh=45.0), site)
    sun = S.heat_load(series, Exposure.SUN).wbgt_c
    mask = S.banned_mask(series, sun)
    hot = sun > calendar_ban.GCC_BANS["QA"].wbgt_cutoff_c
    early = np.array([t.hour < 10 for t in series.starts])
    assert (hot & early).any()
    assert mask[hot].all()


def test_slot_length_must_divide_the_hour():
    with pytest.raises(ValueError):
        S.build_slots(_samples(3), get_site("riyadh"), minutes=25)


def test_a_gap_in_the_feed_is_not_bridged():
    samples = _samples(6)
    del samples[3]
    series = S.build_slots(samples, get_site("riyadh"))
    first = datetime(2024, 7, 15, tzinfo=TZ3)
    assert [int((t - first).total_seconds() // 1800) for t in series.starts] == [0, 1, 2, 3, 8, 9]
