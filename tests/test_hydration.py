from __future__ import annotations

import math
import os
import subprocess
import sys
from dataclasses import replace

import numpy as np
import pytest

from heatguard import hydration
from heatguard.scheduler import build_conditions
from heatguard.types import MetabolicCategory as MC

from conftest import weather


def _cond(site, hour, tdb, rh, sw, cat=MC.HEAVY):
    return build_conditions(weather(hour, tdb, rh, sw=sw, direct=sw * 0.85), site, cat)


def test_met_validity_window():
    assert math.isclose(hydration.PHS_MET_MIN, 100 / 58.15, rel_tol=1e-6)
    assert math.isclose(hydration.PHS_MET_MAX, 450 / 58.15, rel_tol=1e-6)
    assert hydration._clamp_met(1.0) == hydration.PHS_MET_MIN
    assert hydration._clamp_met(9.0) == hydration.PHS_MET_MAX


def test_max_safe_minutes_shorter_when_hotter(riyadh, veteran):
    cool, _ = hydration.max_safe_minutes(_cond(riyadh, 9, 35, 30, 600), veteran)
    hot, _ = hydration.max_safe_minutes(_cond(riyadh, 12, 47, 18, 950), veteran)
    assert hot <= cool


def test_hydration_positive_and_finite(riyadh, veteran):
    c = _cond(riyadh, 12, 44, 20, 920)
    mins, _ = hydration.max_safe_minutes(c, veteran)
    hyd = hydration.hydration_target(c, veteran, work_fraction=0.5, max_exposure_min=mins)
    assert hyd.water_ml_per_h > 0
    assert hyd.cups_250ml_per_h > 0
    assert 0.0 <= hyd.max_exposure_min <= 480.0


def test_light_work_does_not_crash_below_phs_floor(riyadh, veteran):
    # light weighted by high rest -> met below PHS floor; clamp keeps it defined
    c = _cond(riyadh, 9, 33, 25, 400, cat=MC.LIGHT)
    mins, _ = hydration.max_safe_minutes(c, veteran)
    hyd = hydration.hydration_target(c, veteran, work_fraction=0.25, max_exposure_min=mins)
    assert math.isfinite(hyd.water_ml_per_h)
    assert hyd.water_ml_per_h > 0


def test_sweat_rises_with_intensity(riyadh, veteran):
    c_mod = _cond(riyadh, 11, 40, 25, 800, cat=MC.MODERATE)
    c_heavy = _cond(riyadh, 11, 40, 25, 800, cat=MC.HEAVY)
    s_mod = hydration.hydration_target(c_mod, veteran, 1.0, 60).sweat_loss_g_per_h
    s_heavy = hydration.hydration_target(c_heavy, veteran, 1.0, 60).sweat_loss_g_per_h
    assert s_heavy > s_mod


def test_pinned_phs_envelope_clamp_edges(riyadh, veteran):
    """Inputs outside ISO 7933 envelope clamp onto the same PHS surface as the edges."""
    inside = build_conditions(
        weather(12, 50, 10, wind=3.0, sw=1000, direct=850), riyadh, MC.HEAVY
    )
    outside = build_conditions(
        weather(12, 55, 10, wind=5.0, sw=1100, direct=935), riyadh, MC.HEAVY
    )
    mins_in, valid_in = hydration.max_safe_minutes(inside, veteran)
    mins_out, valid_out = hydration.max_safe_minutes(outside, veteran)
    assert valid_in is True and valid_out is True
    assert mins_in == mins_out == 18.0
    hin = hydration.hydration_target(inside, veteran, 0.5, mins_in)
    hout = hydration.hydration_target(outside, veteran, 0.5, mins_out)
    assert round(hin.water_ml_per_h, 6) == round(hout.water_ml_per_h, 6) == 794.192151
    assert hin.phs_valid is True and hout.phs_valid is True

    cool = build_conditions(
        weather(12, 10, 50, wind=0.1, sw=50, direct=20), riyadh, MC.HEAVY
    )
    mins_c, valid_c = hydration.max_safe_minutes(cool, veteran)
    assert valid_c is True and mins_c == 480.0
    hc = hydration.hydration_target(cool, veteran, 0.5, mins_c)
    assert round(hc.water_ml_per_h, 6) == 71.129428
    assert hc.phs_valid is True


def test_very_dry_air_keeps_the_physiological_limit(riyadh, veteran):
    """A 46 degC, 4% RH afternoon used to fall outside the PHS envelope and lose its cap."""
    dry = _cond(riyadh, 14, 46, 4, 900)
    edge = _cond(riyadh, 14, 46, 5.1, 900)
    minutes, valid = hydration.max_safe_minutes(dry, veteran)
    assert valid is True
    assert minutes < 480.0
    assert minutes >= hydration.max_safe_minutes(edge, veteran)[0] - 1.0


def test_very_humid_air_keeps_the_physiological_limit(riyadh, veteran):
    humid = _cond(riyadh, 14, 38, 80, 700)
    minutes, valid = hydration.max_safe_minutes(humid, veteran)
    assert valid is True
    assert minutes < 60.0


def test_humidity_inside_the_envelope_is_untouched():
    for tdb, rh in ((45.0, 20.0), (30.0, 60.0), (38.0, 45.0)):
        assert float(hydration._clamp_rh(tdb, rh)) == rh


def test_strain_carries_over_between_hours():
    """A cycle within limits in hour one can pass 38 degC later: the reason to carry state."""
    shade = hydration.ShiftSegment(20, MC.REST.met, 36, 36, 1.0, 45)
    work = hydration.ShiftSegment(40, MC.HEAVY.met, 36, 42, 1.0, 45)
    state, peaks = None, []
    for _ in range(8):
        state = hydration.advance(work, state)
        peaks.append(hydration.core_c(state))
        state = hydration.advance(shade, state)
    assert peaks[0] < hydration.CORE_TEMP_LIMIT_C < peaks[-1]
    assert all(b >= a for a, b in zip(peaks, peaks[1:]))
    assert hydration.sweat_l(state) > hydration.SWEAT_LIMIT_SHARE_OF_BODY_MASS * 75


def test_a_fresh_body_has_resting_values():
    assert hydration.core_c(None) == 36.8
    assert hydration.sweat_l(None) == 0.0


HOT = {"tdb_c": 40.0, "globe_c": 55.0, "wind_ms": 2.0, "rh_pct": 30.0, "met": 3.9}


@pytest.mark.parametrize("blank", list(HOT))
def test_a_blank_reading_is_refused_instead_of_looping_forever(blank):
    with pytest.raises(ValueError, match="usable"):
        hydration.advance(hydration.ShiftSegment(minutes=30, **(HOT | {blank: math.nan})))


def test_a_blank_reading_among_good_ones_is_refused():
    with pytest.raises(ValueError, match="usable rh"):
        hydration.max_safe_minutes_batch(
            np.full(3, 40.0), np.full(3, 55.0), np.full(3, 2.0), np.array([30.0, np.nan, 30.0]),
            MC.HEAVY, acclimatized=True,
        )


@pytest.mark.parametrize("body", [
    {"weight_kg": math.nan}, {"weight_kg": 0.0}, {"height_m": math.nan}, {"height_m": -1.0},
])
def test_an_impossible_body_is_refused(riyadh, veteran, body):
    with pytest.raises(ValueError, match="usable"):
        hydration.max_safe_minutes(_cond(riyadh, 9, 39, 35, 720), replace(veteran, **body))


ASK_TOGETHER = """
import numpy as np, numba
from concurrent.futures import ThreadPoolExecutor
from heatguard.hydration import max_safe_minutes_batch
from heatguard.types import MetabolicCategory

def ask(k):
    air = np.linspace(28, 46, 48) + k / 10
    wind, humidity = np.full(48, 1.0), np.full(48, 45.0)
    return max_safe_minutes_batch(air, air + 8, wind, humidity, MetabolicCategory.HEAVY, acclimatized=k % 2 == 0)

alone = [ask(k) for k in range(8)]
with ThreadPoolExecutor(8) as people:
    together = list(people.map(ask, list(range(8)) * 25))
assert numba.threading_layer() == "workqueue"
print(sum(not np.array_equal(got, alone[k % 8]) for k, got in enumerate(together)), "wrong")
"""


def test_many_people_can_ask_at_once_on_a_computer_without_openmp():
    """numba's own thread pool can't take two questions at once. It used to kill the server."""
    done = subprocess.run(
        [sys.executable, "-c", ASK_TOGETHER], env=os.environ | {"NUMBA_THREADING_LAYER": "workqueue"},
        capture_output=True, text=True, timeout=120,
    )
    assert (done.returncode, done.stdout.strip()) == (0, "0 wrong"), done.stderr[-1000:]
