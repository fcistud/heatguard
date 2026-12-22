"""Outdoor WBGT estimation from ordinary weather.

``pythermalcomfort.wbgt`` needs wet-bulb + globe temperatures as inputs, so the
outdoor estimate comes from the **Liljegren et al. (2008)** model via
``thermofeel`` for daytime, with a Stull-natural-wet-bulb fallback for night or
non-convergence. Every value carries its provenance (``source``) into the
compliance log and UI so the approximation is never hidden.

thermofeel quirks pinned against v2.2.0: pressure must be in **hPa** (Pa -> NaN),
the Liljegren solve returns **Kelvin**, and it returns **NaN when the sun is
below the horizon** (cos solar zenith <= 0) — hence the explicit night branch.
Its ``fdir`` argument is the direct-beam **fraction** of shortwave (0-1), not
W/m^2: it is clamped to 0.9, so passing W/m^2 silently means "90% direct sun" for
every daylight hour.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta
from typing import NamedTuple

from .solar import cos_solar_zenith_angle
from .types import Site, Weather

# Outdoor WBGT weighting (with solar load): WBGT = 0.7*Tnwb + 0.2*Tg + 0.1*Tdb.
# Indoor / no-sun weighting: WBGT = 0.7*Tnwb + 0.3*Tdb (globe ~ air).


class WbgtEstimate(NamedTuple):
    wbgt_c: float
    source: str       # "liljegren" | "fallback" | "measured"
    globe_c: float    # black-globe temperature used as the radiant load (tr in PHS)


def stull_wet_bulb(tdb_c: float, rh_pct: float) -> float:
    """Thermodynamic wet-bulb temperature (Stull 2011 empirical fit).

    Valid roughly for RH 5-99% and T -20..50 degC; a good proxy for the natural
    wet-bulb term of WBGT.
    """
    rh = max(1.0, min(100.0, rh_pct))
    t = tdb_c
    return (
        t * math.atan(0.151977 * math.sqrt(rh + 8.313659))
        + math.atan(t + rh)
        - math.atan(rh - 1.676331)
        + 0.00391838 * rh ** 1.5 * math.atan(0.023101 * rh)
        - 4.686035
    )


def _globe_from_wbgt(wbgt_c: float, tdb_c: float, rh_pct: float) -> float:
    """Recover a globe temperature consistent with an outdoor WBGT value."""
    tnwb = stull_wet_bulb(tdb_c, rh_pct)
    tg = (wbgt_c - 0.7 * tnwb - 0.1 * tdb_c) / 0.2
    return max(tg, tdb_c)


def wbgt_fallback(tdb_c: float, rh_pct: float, solar_wm2: float, wind_ms: float) -> tuple[float, float]:
    """Return ``(wbgt_c, globe_c)`` without the Liljegren solver.

    Used at night and whenever the solver fails. Adds a bounded solar globe bump
    that grows with radiation and shrinks with wind.
    """
    tnwb = stull_wet_bulb(tdb_c, rh_pct)
    if solar_wm2 <= 5.0:  # effectively no sun
        return 0.7 * tnwb + 0.3 * tdb_c, tdb_c
    bump = max(0.0, solar_wm2) / 1000.0 * 12.0 / (1.0 + 0.5 * max(wind_ms, 0.0))
    tg = tdb_c + bump
    return 0.7 * tnwb + 0.2 * tg + 0.1 * tdb_c, tg


def beam_fraction(shortwave_wm2: float, direct_wm2: float) -> float:
    """Direct-beam share of global horizontal shortwave, clamped to [0, 1]."""
    if shortwave_wm2 <= 0.0:
        return 0.0
    return max(0.0, min(1.0, direct_wm2 / shortwave_wm2))


def wbgt_liljegren(w: Weather, site: Site, cossza: float) -> float:
    """WBGT (degC) from the Liljegren model via thermofeel. May return NaN."""
    import numpy as np
    import thermofeel as tf

    out = tf.calculate_wbgt_liljegren(
        np.array([w.tdb_c + 273.15]),     # t2_k
        np.array([max(1.0, min(100.0, w.rh_pct))]),
        np.array([w.pressure_hpa]),        # hPa (NOT Pa)
        np.array([max(w.wind_ms, 0.3)]),
        np.array([max(w.shortwave_wm2, 0.0)]),
        np.array([beam_fraction(w.shortwave_wm2, w.direct_wm2)]),  # fraction, NOT W/m^2
        np.array([cossza]),
    )
    return float(out[0]) - 273.15


def _plausible(val, tdb_c):
    """Solver output outside this band is treated as non-convergence."""
    return (tdb_c - 40.0 < val) & (val < tdb_c + 8.0)


def estimate_wbgt_arrays(
    tdb_c, rh_pct, pressure_hpa, wind_ms, shortwave_wm2, direct_wm2, cossza,
):
    """Array form of :func:`estimate_wbgt`: ``(wbgt_c, globe_c, solved)``.

    ``solved`` is True where the Liljegren solution was used, False for the fallback.
    Same formulas, same branch conditions, same result as the scalar path.
    """
    import numpy as np
    import thermofeel as tf

    tdb = np.asarray(tdb_c, dtype=float)
    rh = np.clip(np.asarray(rh_pct, dtype=float), 1.0, 100.0)
    sw = np.asarray(shortwave_wm2, dtype=float)
    direct = np.asarray(direct_wm2, dtype=float)
    wind = np.asarray(wind_ms, dtype=float)
    cz = np.asarray(cossza, dtype=float)

    tnwb = np.array([stull_wet_bulb(t, h) for t, h in zip(tdb, rh)], dtype=float)
    sunny = sw > 5.0
    bump = np.maximum(0.0, sw) / 1000.0 * 12.0 / (1.0 + 0.5 * np.maximum(wind, 0.0))
    globe = np.where(sunny, tdb + bump, tdb)
    wbgt = np.where(sunny, 0.7 * tnwb + 0.2 * globe + 0.1 * tdb, 0.7 * tnwb + 0.3 * tdb)

    solved = np.zeros(tdb.shape, dtype=bool)
    day = (cz > 0.02) & sunny
    if day.any():
        fraction = np.clip(np.divide(direct, sw, out=np.zeros_like(sw), where=sw > 0), 0.0, 1.0)
        val = tf.calculate_wbgt_liljegren(
            tdb[day] + 273.15, rh[day], np.asarray(pressure_hpa, dtype=float)[day],
            np.maximum(wind[day], 0.3), sw[day], fraction[day], cz[day],
        ) - 273.15
        good = np.isfinite(val) & _plausible(val, tdb[day])
        idx = np.flatnonzero(day)[good]
        solved[idx] = True
        wbgt[idx] = val[good]
        globe[idx] = np.maximum((val[good] - 0.7 * tnwb[idx] - 0.1 * tdb[idx]) / 0.2, tdb[idx])
    return wbgt, globe, solved


def estimate_wbgt(w: Weather, site: Site, when: datetime | None = None) -> WbgtEstimate:
    """Best-effort outdoor WBGT with provenance and a consistent globe temp.

    ``when`` is the instant used for the sun's position. It defaults to the middle
    of the hour that ``w`` describes, matching its hour-mean radiation.
    """
    from .observability.tracing import ATTR_WBGT_SOURCE, set_attrs, span

    with span("engine.estimate_wbgt") as sp:
        est = _estimate_wbgt_impl(w, site, when)
        set_attrs(sp, **{ATTR_WBGT_SOURCE: est.source})
        return est


def _estimate_wbgt_impl(
    w: Weather, site: Site, when: datetime | None = None
) -> WbgtEstimate:
    ts = when or w.timestamp + timedelta(minutes=30)
    cossza = cos_solar_zenith_angle(ts, site.lat, site.lon)

    if cossza > 0.02 and w.shortwave_wm2 > 5.0:
        try:
            val = wbgt_liljegren(w, site, cossza)
            if math.isfinite(val) and _plausible(val, w.tdb_c):
                _report_wbgt_path("liljegren")
                return WbgtEstimate(val, "liljegren", _globe_from_wbgt(val, w.tdb_c, w.rh_pct))
            _report_wbgt_path("fallback_invalid", latch_degraded=True)
        except Exception as exc:
            _report_wbgt_path(
                "fallback_exception",
                exception_type=type(exc).__name__,
                latch_degraded=True,
            )
            val, tg = wbgt_fallback(w.tdb_c, w.rh_pct, w.shortwave_wm2, w.wind_ms)
            return WbgtEstimate(val, "fallback", tg)
    else:
        _report_wbgt_path("fallback_night")

    val, tg = wbgt_fallback(w.tdb_c, w.rh_pct, w.shortwave_wm2, w.wind_ms)
    return WbgtEstimate(val, "fallback", tg)


def _report_wbgt_path(
    path: str,
    *,
    exception_type: str | None = None,
    latch_degraded: bool = False,
) -> None:
    """Emit path metric always; log + readiness latch are deduplicated."""
    from .observability import degradation as deg
    from .observability.metrics import observe_degraded_condition, observe_wbgt_path

    observe_wbgt_path(path=path)
    fields = {"path": path, "exception_type": exception_type}
    if latch_degraded:
        deg.report_degraded(
            deg.WBGT_FALLBACK_ACTIVE,
            detail=exception_type or path,
            once_key=f"wbgt:{path}:{exception_type or ''}",
            log_event=deg.WBGT_PATH_SELECTED,
            log_fields=fields,
            increment_metric=lambda: observe_degraded_condition(
                reason_code=deg.WBGT_FALLBACK_ACTIVE
            ),
        )
    else:
        deg.emit_once(
            f"wbgt.path_selected:{path}",
            deg.WBGT_PATH_SELECTED,
            **fields,
        )


def from_measured(wbgt_c: float, tdb_c: float, rh_pct: float) -> WbgtEstimate:
    """Wrap a supervisor's on-site WBGT-meter reading (bypasses estimation)."""
    _report_wbgt_path("measured")
    return WbgtEstimate(wbgt_c, "measured", _globe_from_wbgt(wbgt_c, tdb_c, rh_pct))
