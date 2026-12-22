from __future__ import annotations

import math

from heatguard import wbgt as W
from heatguard.wbgt import estimate_wbgt, from_measured, stull_wet_bulb

from conftest import weather


def test_wet_bulb_below_dry_bulb():
    assert stull_wet_bulb(45.0, 20.0) < 45.0
    assert stull_wet_bulb(30.0, 90.0) < 30.0


def test_wet_bulb_rises_with_humidity():
    assert stull_wet_bulb(40.0, 60.0) > stull_wet_bulb(40.0, 20.0)


def test_pinned_liljegren_daytime_vector(riyadh):
    """Boundary-hot heavy-work hour — Liljegren branch with exact rounded WBGT.

    Re-pinned when the direct beam became a fraction and the sun moved to mid-hour.
    """
    w = weather(12, 45, 18, wind=2.0, sw=940, direct=820)
    est = estimate_wbgt(w, riyadh)
    assert est.source == "liljegren"
    assert round(est.wbgt_c, 6) == 34.920745
    assert round(est.globe_c, 6) == 63.641160


def test_pinned_fallback_night_vector(riyadh):
    """Night / low-solar branch — Stull fallback with exact rounded WBGT."""
    w = weather(2, 33, 40, wind=1.5, sw=0, direct=0)
    est = estimate_wbgt(w, riyadh)
    assert est.source == "fallback"
    assert round(est.wbgt_c, 6) == 25.921732


def test_pinned_stull_wet_bulb():
    assert round(stull_wet_bulb(40.0, 60.0), 10) == 32.9810009690


def test_daytime_uses_liljegren(riyadh):
    w = weather(12, 45, 18, wind=2.0, sw=940, direct=820)
    est = estimate_wbgt(w, riyadh)
    assert est.source == "liljegren"
    assert math.isfinite(est.wbgt_c)
    # dry desert: WBGT well below air temperature
    assert est.wbgt_c < w.tdb_c
    # globe hotter than air under sun
    assert est.globe_c >= w.tdb_c


def test_night_uses_fallback(riyadh):
    w = weather(2, 33, 40, wind=1.5, sw=0, direct=0)
    est = estimate_wbgt(w, riyadh)
    assert est.source == "fallback"
    assert est.wbgt_c < w.tdb_c


def test_humidity_raises_wbgt(riyadh):
    dry = estimate_wbgt(weather(12, 42, 15, sw=900, direct=780), riyadh).wbgt_c
    humid = estimate_wbgt(weather(12, 42, 55, sw=900, direct=780), riyadh).wbgt_c
    assert humid > dry


def test_direct_beam_reaches_the_solver_as_a_fraction(riyadh, monkeypatch):
    """thermofeel clamps ``fdir`` to 0.9, so W/m^2 would mean 90% beam at every hour."""
    import thermofeel

    seen = []
    real = thermofeel.calculate_wbgt_liljegren

    def spy(*args):
        seen.append(float(args[5][0]))
        return real(*args)

    monkeypatch.setattr(thermofeel, "calculate_wbgt_liljegren", spy)
    estimate_wbgt(weather(12, 45, 18, sw=800, direct=600), riyadh)
    estimate_wbgt(weather(12, 45, 18, sw=800, direct=0), riyadh)
    assert seen == [0.75, 0.0]


def test_beam_fraction_is_bounded():
    assert W.beam_fraction(0.0, 0.0) == 0.0
    assert W.beam_fraction(-1.0, 5.0) == 0.0
    assert W.beam_fraction(500.0, 600.0) == 1.0
    assert W.beam_fraction(500.0, 250.0) == 0.5


def test_sun_position_is_taken_at_the_middle_of_the_hour(riyadh):
    """A row describes the hour that starts at its stamp, so the sun is read at :30."""
    from datetime import timedelta

    w = weather(7, 34, 30, wind=2.0, sw=350, direct=250)
    middle = estimate_wbgt(w, riyadh, when=w.timestamp + timedelta(minutes=30))
    start = estimate_wbgt(w, riyadh, when=w.timestamp)
    assert estimate_wbgt(w, riyadh) == middle
    assert middle.wbgt_c != start.wbgt_c


def test_measured_passthrough():
    est = from_measured(31.5, tdb_c=44.0, rh_pct=20.0)
    assert est.source == "measured"
    assert est.wbgt_c == 31.5
