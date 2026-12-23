"""Hydration target & max-safe-exposure from the ISO 7933 PHS model.

Wraps ``pythermalcomfort.models.phs`` (Predicted Heat Strain, ISO 7933:2023).

* ``max_safe_minutes`` runs PHS at the *full working* metabolic rate over a long
  horizon (480 min) to read the true minutes-to-limit ``d_lim_t_re`` /
  ``d_lim_loss_95`` (they cap at ``duration``, so a long horizon is required).
  This is "how long can they work continuously before a mandatory break" — the
  scheduler turns it into a work-fraction cap, not a hard STOP.
* ``hydration_target`` runs PHS at the *weighted* metabolic rate of the called
  cycle over 60 min -> per-hour sweat loss (the drink target) and end-of-hour
  core temperature.

PHS is only valid for M in [100, 450] W/m^2 (met in [1.72, 7.74]), and for air
vapour pressure in [0.5, 4.5] kPa. Every input is clamped into that window. An
unclamped vapour pressure makes PHS return NaN, which used to switch the
physiological limit *off* in the driest desert afternoons.

``max_safe_minutes_batch`` (many conditions) and ``advance`` (one body carried through
a shift) are the forms used by the planner. They call the same PHS code with the same
clamps, so they agree with the scalar path exactly (``tests/test_slots.py``).
"""
from __future__ import annotations

import math
import threading
import warnings
from dataclasses import dataclass

import numpy as np
from pythermalcomfort.models import phs

from .types import Conditions, HydrationTarget, MetabolicCategory, Worker

PHS_MET_MIN = 100.0 / 58.15  # 1.7197 met
PHS_MET_MAX = 450.0 / 58.15  # 7.7386 met
_REST_MET = MetabolicCategory.REST.met
_CLO_GULF_CONSTRUCTION = 0.6  # long-sleeve cotton coveralls + hard hat
# ISO 7933:2023 vapour-pressure envelope [kPa], pulled in a hair so rounding in the
# RH <-> pressure conversion never lands outside it.
_PA_MIN, _PA_MAX = 0.5005, 4.4995

CORE_TEMP_LIMIT_C = 38.0  # ISO 7933 rectal-temperature limit
# ISO 7933 maximum sweat loss protecting 95% of workers who can drink freely.
SWEAT_LIMIT_SHARE_OF_BODY_MASS = 0.05

# Where OpenMP isn't installed, which is usual on a Mac, the library's thread pool can't take two
# questions at once: the program is killed or, inside a container, answers nonsense.
_ONE_AT_A_TIME = threading.Lock()


def _clamp_met(met: float) -> float:
    return max(PHS_MET_MIN, min(PHS_MET_MAX, met))


def _p_sat_kpa(tdb_c):
    """Saturation vapour pressure exactly as pythermalcomfort's 2023 PHS computes it."""
    return 0.6105 * np.exp(17.27 * tdb_c / (tdb_c + 237.3))


def _clamp_rh(tdb_c, rh_pct):
    """Relative humidity whose vapour pressure sits inside the PHS envelope."""
    p_sat = _p_sat_kpa(tdb_c)
    pa = p_sat * rh_pct / 100.0
    inside = (pa >= _PA_MIN) & (pa <= _PA_MAX)
    return np.where(inside, rh_pct, 100.0 * np.clip(pa, _PA_MIN, _PA_MAX) / p_sat)


def _check_numbers(weight: float, height: float, **inputs) -> None:
    """Refuse what the library's solver cannot finish: given a NaN, it loops forever."""
    bad = [name for name, value in inputs.items() if not np.all(np.isfinite(value))]
    bad += [
        name for name, value in (("weight", weight), ("height", height))
        if not (math.isfinite(value) and value > 0)
    ]
    if bad:
        raise ValueError(f"cannot model body heat without a usable {' or '.join(bad)}")


def _run_phs(c: Conditions, worker: Worker, met: float, duration_min: int):
    # Clamp inputs to the ISO 7933 Annex A applicability envelope so the model
    # stays solvable in Gulf extremes (tr<=60 desert globe, tdb<=50, v<=3, vapour
    # pressure 0.5-4.5 kPa). The clamped values still represent a severe load, and
    # any remaining NaN is reported honestly via phs_valid.
    from .observability.tracing import ATTR_WBGT_SOURCE, span

    with span("engine.phs", **{ATTR_WBGT_SOURCE: c.wbgt_source}):
        return _run_phs_impl(c, worker, met, duration_min)


def _run_phs_impl(c: Conditions, worker: Worker, met: float, duration_min: int):
    tdb = max(15.0, min(50.0, c.weather.tdb_c))
    tr = max(0.0, min(60.0, c.globe_c))
    v = max(0.3, min(3.0, c.weather.wind_ms))
    rh = float(_clamp_rh(tdb, c.weather.rh_pct))
    _check_numbers(worker.weight_kg, worker.height_m, tdb=tdb, tr=tr, v=v, rh=rh, met=met)
    with _ONE_AT_A_TIME, warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        result = phs(
            tdb=tdb,
            tr=tr,                        # radiant load from the globe temperature (never just tdb under sun)
            v=v,
            rh=rh,
            met=_clamp_met(met),
            clo=_CLO_GULF_CONSTRUCTION,
            posture=c.posture.value,
            duration=duration_min,
            acclimatized=100 if worker.acclimatized else 0,
            weight=worker.weight_kg,
            height=worker.height_m,
            drink=1,                      # free drinking — the whole point of the intervention
            round_output=False,
            limit_inputs=False,           # already clamped above; the library's check is 7x the model
        )
    for w in caught:
        _emit_phs_warning(w)
    return result


def _emit_phs_warning(w: warnings.WarningMessage) -> None:
    from .observability import degradation as deg

    category = getattr(w.category, "__name__", str(w.category))
    message = str(w.message)
    # Key by category only — message text must not enter the process-global
    # dedupe set (unbounded growth / permanent suppression of later messages).
    deg.emit_once(
        f"engine.phs_warning:{category}",
        deg.ENGINE_PHS_WARNING,
        category=category,
        message=message[:200],
    )


def max_safe_minutes(c: Conditions, worker: Worker) -> tuple[float, bool]:
    """Max minutes of *continuous* full-intensity work before a mandatory break.

    Returns ``(minutes, phs_valid)``; ``minutes`` is clamped to [0, 480].
    """
    r = _run_phs(c, worker, c.met_category.met, 480)
    candidates = [
        x for x in (r.d_lim_t_re, r.d_lim_loss_95)
        if x is not None and math.isfinite(x)
    ]
    if not candidates:
        return 480.0, False
    return float(max(0.0, min(float(min(candidates)), 480.0))), True


def _column(value, n: int) -> np.ndarray:
    """A fresh contiguous float column. One array layout means one JIT compile."""
    out = np.empty(n)
    out[:] = value
    return out


_CARRY = (
    "t_sk", "t_cr", "t_re", "t_cr_eq", "t_sk_t_cr_wg", "sweat_rate_watt", "evap_load_wm2_min",
)
_START = {
    "t_sk": 34.1, "t_cr": 36.8, "t_re": 36.8, "t_cr_eq": 36.8, "t_sk_t_cr_wg": 0.3,
    "sweat_rate_watt": 0.0, "evap_load_wm2_min": 0.0,
}


def _run_phs_arrays(
    tdb_c, globe_c, wind_ms, rh_pct, met,
    duration_min: int,
    *,
    acclimatized: bool,
    weight_kg: float = 75.0,
    height_m: float = 1.75,
    carry=None,
):
    """PHS for many conditions at once, optionally continuing from ``carry``."""
    n = int(np.size(tdb_c))
    tdb = np.clip(_column(tdb_c, n), 15.0, 50.0)
    state = {
        key: _column(_START[key] if carry is None else getattr(carry, key), n) for key in _CARRY
    }
    inputs = {
        "tdb": tdb,
        "tr": np.clip(_column(globe_c, n), 0.0, 60.0),
        "v": np.clip(_column(wind_ms, n), 0.3, 3.0),
        "rh": _column(_clamp_rh(tdb, _column(rh_pct, n)), n),
        "met": np.clip(_column(met, n), PHS_MET_MIN, PHS_MET_MAX),
        **state,
    }
    _check_numbers(weight_kg, height_m, **inputs)
    with _ONE_AT_A_TIME:
        return phs(
            **inputs,
            clo=_column(_CLO_GULF_CONSTRUCTION, n),
            wme=_column(0.0, n),
            posture=["standing"] * n,
            duration=int(duration_min),
            acclimatized=100 if acclimatized else 0,
            weight=weight_kg,
            height=height_m,
            drink=1,
            round_output=False,
            limit_inputs=False,  # already clamped above
        )


def max_safe_minutes_batch(
    tdb_c, globe_c, wind_ms, rh_pct, cat: MetabolicCategory, *, acclimatized: bool,
    horizon_min: int = 480,
) -> tuple[np.ndarray, np.ndarray]:
    """Array form of :func:`max_safe_minutes`: ``(minutes, valid)`` per condition.

    Conditions that stay within limits for the whole ``horizon_min`` report that many
    minutes. A caller that only needs a share of an hour can ask for 60.
    """
    if np.size(tdb_c) == 0:
        return np.zeros(0), np.zeros(0, dtype=bool)
    r = _run_phs_arrays(
        tdb_c, globe_c, wind_ms, rh_pct, cat.met, horizon_min, acclimatized=acclimatized,
    )
    limits = np.stack([np.asarray(r.d_lim_t_re, float), np.asarray(r.d_lim_loss_95, float)])
    limits = np.where(np.isfinite(limits), limits, np.inf)
    tightest = limits.min(axis=0)
    valid = np.isfinite(tightest)
    longest = float(horizon_min)
    return np.where(valid, np.clip(tightest, 0.0, longest), longest), valid


@dataclass(frozen=True, slots=True)
class ShiftSegment:
    """One stretch of constant work, rest or time off inside a shift."""

    minutes: int
    met: float
    tdb_c: float
    globe_c: float
    wind_ms: float
    rh_pct: float


def advance(seg: ShiftSegment, carry=None, *, acclimatized: bool = True):
    """Run one segment, continuing from the body state ``carry`` left by the last one.

    Checking each hour on its own misses what builds up: a 40/20 cycle that is within
    limits in hour one can be over the 38 degC core limit by hour five.
    """
    return _run_phs_arrays(
        [seg.tdb_c], [seg.globe_c], [seg.wind_ms], [seg.rh_pct], [seg.met], seg.minutes,
        acclimatized=acclimatized, carry=carry,
    )


def core_c(state) -> float:
    """Core (rectal) temperature in a state returned by :func:`advance`."""
    return 36.8 if state is None else float(np.asarray(state.t_re)[0])


def sweat_l(state) -> float:
    """Sweat lost since the shift began, in litres, in a state from :func:`advance`."""
    return 0.0 if state is None else float(np.asarray(state.sweat_loss_g)[0]) / 1000.0


def _fallback_sweat_ml(wbgt_c: float, met: float) -> float:
    """Rough sweat estimate when PHS is undefined (kept conservative)."""
    base = 200.0 + max(0.0, wbgt_c - 20.0) * 45.0
    return max(200.0, min(1600.0, base * (met / MetabolicCategory.MODERATE.met)))


def hydration_target(
    c: Conditions,
    worker: Worker,
    work_fraction: float,
    max_exposure_min: float,
    duration_min: int = 60,
) -> HydrationTarget:
    cat = c.met_category
    met_eff = work_fraction * cat.met + (1.0 - work_fraction) * _REST_MET
    r = _run_phs(c, worker, met_eff, duration_min)

    sweat = r.sweat_loss_g
    core = r.t_cr
    phs_valid = sweat is not None and math.isfinite(sweat)
    if not phs_valid:
        sweat = _fallback_sweat_ml(c.wbgt_c, met_eff)
        core = float("nan")

    water = float(sweat)  # 1 g sweat ~ 1 mL water to replace
    return HydrationTarget(
        sweat_loss_g_per_h=float(sweat),
        water_ml_per_h=water,
        cups_250ml_per_h=water / 250.0,
        max_exposure_min=float(max_exposure_min),
        core_temp_c=float(core),
        phs_valid=phs_valid,
    )
