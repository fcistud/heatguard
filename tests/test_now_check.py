"""scripts/now_check.py and the data it works on, without the network."""
from __future__ import annotations

import json
import math
import sys
from datetime import timedelta
from pathlib import Path

import numpy as np
import pytest

from heatguard.weather import nearby

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import now_check as nc  # noqa: E402

REPORT = json.loads((ROOT / "data" / "now_check.json").read_text(encoding="utf-8"))


# --- the published result is what the board's own code still says --------------------------------------


@pytest.mark.parametrize("place", ["Doha Intl", "Samail"])
def test_the_published_check_in_the_gulf_is_current(place):
    index = [p["name"] for p in nc.saved()["places"]].index(place)
    published = next(row for row in REPORT["gulf"]["by_place"] if row["place"] == place)
    forecast, airport = nc.in_the_gulf(index)
    assert nc.closeness([forecast]) == published["forecast"]
    assert nc.closeness([airport[0]]) == published["with_airport"]


@pytest.mark.parametrize("index", [0, 17])
def test_the_published_check_in_singapore_is_current(index):
    published = REPORT["singapore"]["by_sensor"][index]
    forecast, others, _ = nc.in_singapore(index)
    assert nc.ic.saved()["meters"][index]["name"] == published["sensor"]
    assert nc.closeness([forecast]) == published["forecast"]
    assert nc.closeness([others]) == published["highest_of_three"]


def test_every_place_is_compared_with_somebody_elses_instrument():
    codes = {a.code for a in nearby.airports()}
    near = {i: found for i in range(len(nc.saved()["places"])) if (found := nc.airport_for(i))}
    assert len(near) == REPORT["gulf"]["places"] == len(REPORT["gulf"]["by_place"])
    for index, (km, airport) in near.items():
        assert airport != index and nc.SAME_INSTRUMENT_KM <= km <= nc.FAR_KM
        assert nc.saved()["places"][airport]["id"][7:] in codes


def test_somebody_measuring_nearby_helps_and_a_meter_on_the_spot_helps_most():
    """What we tell people to do rests on this order."""
    gulf, city = REPORT["gulf"], REPORT["singapore"]
    ages = [age["within_1c_pct"] for age in gulf["airport"]]
    assert ages == sorted(ages, reverse=True) and ages[-1] > gulf["forecast"]["within_1c_pct"]
    for part in (lambda r: r, lambda r: r["hot"]):
        shares = [part(city[k])["within_1c_pct"] for k in ("forecast", "highest_of_three", "own_meter")]
        assert shares == sorted(shares) and len(set(shares)) == 3


# --- the sums -------------------------------------------------------------------------------------------


def test_a_reading_carries_over_to_the_next_half_hours_and_fades():
    ours, measured = np.full((1, 5), 30.0), np.array([[32.0, 32.0, math.nan, 31.0, 31.0]])
    one, two = (nc._after_a_reading(ours, measured, n)[0] for n in (1, 2))
    left = [nearby.fade(timedelta(minutes=m)) for m in (30, 60)]
    assert one == pytest.approx([math.nan, 30 + 2 * left[0], 30 + 2 * left[0], math.nan, 30 + left[0]], nan_ok=True)
    assert two == pytest.approx([math.nan, math.nan, 30 + 2 * left[1], 30 + 2 * left[1], math.nan], nan_ok=True)


def test_singapore_is_worked_out_from_the_three_nearest_others_as_they_read_a_quarter_of_an_hour_ago(monkeypatch):
    def sensor(name, km_north):
        return {"name": name, "lat": 1.30 + km_north / 111.2, "lon": 103.8}

    meters = [sensor("Here", 0), sensor("A", 2), sensor("B", 3), sensor("C", 4), sensor("Far", 9)]
    quarters = np.full((5, 1, 96), 28.0)
    quarters[0], quarters[4] = 40.0, 40.0  # never itself, and never the fourth nearest
    quarters[2, 0, 19] = 31.0              # the reading at 04:45, which the half hour from 05:00 can use
    monkeypatch.setattr(nc.ic, "saved", lambda: {"meters": meters, "meter_c": quarters})
    shown = nc._from_the_others(0, "2026-10-01", 0)
    assert math.isnan(shown[0])
    assert shown[10] == pytest.approx(31.0)
    assert np.delete(shown, [0, 10]) == pytest.approx(np.full(46, 28.0))


def test_the_hottest_half_hours_are_counted_apart():
    gap = np.array([0.4, -1.6, -2.4, math.nan])
    result = nc.closeness([(gap, np.array([28.0, 31.9, 33.0, 35.0]))])
    assert (result["typical_c"], result["difference_c"], result["half_hours"]) == (1.5, -1.2, 3)
    assert (result["within_1c_pct"], result["within_2c_pct"]) == (33, 67)
    assert result["hot"] == {"typical_c": 2.4, "difference_c": -2.4, "within_1c_pct": 0, "within_2c_pct": 0}
    assert nc.closeness([(gap[:1], np.array([28.0]))])["hot"] is None
