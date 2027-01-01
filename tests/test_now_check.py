"""scripts/now_check.py and the data it works on, without the network."""
from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from heatguard import planning, site_meter
from heatguard.types import Exposure
from heatguard.weather import nearby

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import now_check as nc  # noqa: E402

REPORT = json.loads((ROOT / "data" / "now_check.json").read_text(encoding="utf-8"))


# --- the published result is what the board's own code still says --------------------------------------


def _published(summer: int, place: str) -> dict:
    return next(r for r in REPORT["gulf"]["by_place"] if (r["summer"], r["place"]) == (summer, place))


@pytest.mark.parametrize("summer, place", [(2024, "Doha Intl"), (2025, "Samail"), (2026, "Ali Al Salem")])
def test_the_published_check_in_the_gulf_is_current(summer, place):
    index = [p["name"] for p in nc.saved(summer)["places"]].index(place)
    found, published = nc.in_the_gulf((summer, index)), _published(summer, place)
    for name, key in nc.BY_PLACE:
        assert nc.closeness([(found[key], found["measured"])]) == published[name]


@pytest.mark.parametrize("index", [0, 17])
def test_the_published_check_in_singapore_is_current(index):
    published, found = REPORT["singapore"]["by_sensor"][index], nc.in_singapore(index)
    assert nc.ic.saved()["meters"][index]["name"] == published["sensor"]
    for name, key in nc.BY_SENSOR:
        assert nc.closeness([(found[key], found["measured"])]) == published[name]


def test_every_place_is_compared_with_somebody_elses_instrument():
    codes, rows = {a.code for a in nearby.airports()}, 0
    for summer in nc.DATA:
        places = nc.saved(summer)["places"]
        near = {i: found for i in range(len(places)) if (found := nc.airport_for(summer, i))}
        rows += len(near)
        assert len(near) == next(y["places"] for y in REPORT["gulf"]["by_summer"] if y["summer"] == summer)
        for index, (km, airport) in near.items():
            assert airport != index and nc.SAME_INSTRUMENT_KM <= km <= nc.FAR_KM
            assert places[airport]["id"][7:] in codes
    assert rows == len(REPORT["gulf"]["by_place"])


def test_somebody_measuring_nearby_helps_and_a_meter_on_the_spot_helps_most():
    """What we tell people to do rests on this order."""
    gulf, city = REPORT["gulf"], REPORT["singapore"]
    ages = [age["within_1c_pct"] for age in gulf["airport"]]
    assert ages == sorted(ages, reverse=True) and ages[-1] > gulf["forecast"]["within_1c_pct"]
    for part in (lambda r: r, lambda r: r["hot"]):
        shares = [part(city[k])["within_1c_pct"] for k in ("forecast", "highest_of_three", "own_meter")]
        assert shares == sorted(shares) and len(set(shares)) == 3
        for summer in gulf["by_summer"]:
            shares = [part(summer[k])["within_1c_pct"] for k in ("forecast", "airport", "own_meter")]
            assert shares == sorted(shares) and len(set(shares)) == 3
    often = [gulf["own_meter"][habit]["within_1c_pct"] for habit in nc.HABITS]
    assert often == sorted(often, reverse=True) and len(set(often)) == 3
    assert gulf["own_meter"]["nothing_learned"]["within_1c_pct"] < often[0]


def test_acting_early_trades_too_much_work_for_too_little_and_a_meter_cuts_both():
    work = REPORT["gulf"]["work"]
    assert work["early_c"] == planning.EARLY_C and f"{planning.EARLY_C:.1f}" in work
    for kind in ("light", "moderate", "heavy"):
        none, as_it_is, more, meter = (work[key][kind] for key in ("0.0", "0.5", "1.0", "own_meter"))
        assert none["too_much_pct"] > as_it_is["too_much_pct"] > more["too_much_pct"]
        assert none["too_little_pct"] < as_it_is["too_little_pct"] < more["too_little_pct"]
        assert all(meter[k] < as_it_is[k] for k in meter)


# --- the sums -------------------------------------------------------------------------------------------


def test_a_reading_counts_as_it_does_on_the_board(monkeypatch):
    """One reading at ten in the morning, against the function that the board uses."""
    first = datetime(2026, 7, 1, tzinfo=timezone(timedelta(hours=4)))
    starts = [first + timedelta(minutes=30 * i) for i in range(48)]
    board, reads = np.linspace(26, 33, 48), np.full(48, np.nan)
    reads[20], reads[22] = board[20] + 1.5, board[22] + 9  # and one at eleven, which this site doesn't take
    shown, early = nc.with_a_meter(board, reads, starts, (10,))

    slots = SimpleNamespace(starts=starts, minutes=30)
    added = site_meter.spread(slots, Exposure.SUN, board, float(reads[20]), starts[20])[Exposure.SUN]
    assert np.isnan(shown[20]) and shown[:20] == pytest.approx(board[:20])
    assert shown[21:33] == pytest.approx((board + added)[21:33])
    assert shown[33:] == pytest.approx(board[33:])
    assert early[19:24].tolist() == [0.5, 0, 0.25, 0.5, 0.5]


def test_the_next_day_starts_from_what_the_meter_showed_and_never_from_less():
    first = datetime(2026, 7, 1, tzinfo=timezone(timedelta(hours=4)))
    starts = [first + timedelta(minutes=30 * i) for i in range(96)]
    for gap in (2.0, -2.0):
        board = np.full(96, 30.0)
        reads = np.full(96, np.nan)
        reads[20] = 30.0 + gap
        past = [site_meter.PastReading(starts[20], gap)]
        shown, _ = nc.with_a_meter(board, reads, starts, (10,))
        assert shown[48:] == pytest.approx(30 + site_meter.usually_above(past, starts)[48:])
        assert shown[68] == pytest.approx(30 + max(gap, 0) / 2)
        forgetful, _ = nc.with_a_meter(board, reads, starts, (10,), learn=False)
        assert forgetful[48:] == pytest.approx(np.full(48, 30.0))


def test_a_reading_knows_nothing_of_a_later_report(monkeypatch):
    """A station that reports every three hours has no reading in between, whatever a straight line would say."""
    summer = 2025
    index = [p["name"] for p in nc.saved(summer)["places"]].index("Samail")
    kept, taken = nc.saved(summer), []
    thin = kept | {"air": kept["air"].copy()}
    thin["air"][index][:, [h for h in range(len(kept["hours"])) if kept["hours"][h] % 3]] = np.nan
    monkeypatch.setattr(nc, "saved", lambda _: thin)
    real = nc.with_a_meter

    def watched(board, reads, starts, hours, **how):
        taken.extend(start.hour for start, read in zip(starts, reads) if np.isfinite(read))
        return real(board, reads, starts, hours, **how)

    monkeypatch.setattr(nc, "with_a_meter", watched)
    nc.in_the_gulf((summer, index))
    assert taken and {(hour - 4) % 3 for hour in taken} == {0}


def test_work_is_compared_by_the_minutes_that_the_limits_give():
    figure, measured = np.array([27.0, 27.0, 31.0, 31.0, math.nan]), np.array([27.0, 31.0, 27.0, 31.0, 30.0])
    assert nc.work_given([(figure, measured)])["heavy"] == {"too_much_pct": 25, "too_little_pct": 25}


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
    gap, measured = np.array([0.4, -1.6, -2.4, math.nan]), np.array([28.0, 31.9, 33.0, 35.0])
    result = nc.closeness([(measured + gap, measured)])
    assert (result["typical_c"], result["difference_c"], result["half_hours"]) == (1.5, -1.2, 3)
    assert (result["within_1c_pct"], result["within_2c_pct"]) == (33, 67)
    assert result["hot"] == {"typical_c": 2.4, "difference_c": -2.4, "within_1c_pct": 0, "within_2c_pct": 0}
    assert nc.closeness([(np.array([28.4]), np.array([28.0]))])["hot"] is None
    assert nc.when_it_shows_heat([(np.array([32.0, 31.9]), np.array([30.5, 35.0]))]) == {
        "half_hours": 1, "difference_c": 1.5, "within_1c_pct": 0, "within_2c_pct": 100,
    }
