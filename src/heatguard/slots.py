"""Half-hour slot engine: the scheduler's limits for a whole day or season at once.

``scheduler.decide`` answers one question at a time: this worker, this hour. The
planner has to compare thousands of possible shifts, so it needs the same answer for
every half hour of every day. This module produces it as arrays, from the same tables,
the same PHS code and the same acclimatization ramp. ``tests/test_slots.py`` holds it to
exact agreement with ``scheduler.decide``.

Half-hour slots also matter legally: the UAE and Oman bans start at 12:30 and the Oman
and Qatar bans end at 15:30, so an hourly grid cannot place work around them exactly.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

import numpy as np

from . import acclimatization, calendar_ban, hydration, worktables
from .solar import cos_solar_zenith_angle
from .types import Conditions, Exposure, MetabolicCategory, Site, Weather, Worker
from .wbgt import estimate_wbgt_arrays, stull_wet_bulb

SLOT_MINUTES = 30
_INDOOR_AIR_SPEED_MS = 0.3  # still air inside a building shell


@dataclass(frozen=True, slots=True)
class SlotSeries:
    """Mean weather per slot. Slots without a usable temperature or humidity are NaN."""

    site: Site
    minutes: int
    starts: tuple[datetime, ...]
    tdb_c: np.ndarray
    rh_pct: np.ndarray
    wind_ms: np.ndarray
    pressure_hpa: np.ndarray
    shortwave_wm2: np.ndarray
    direct_wm2: np.ndarray
    cossza: np.ndarray

    def __len__(self) -> int:
        return len(self.starts)

    @property
    def valid(self) -> np.ndarray:
        return np.isfinite(self.tdb_c) & np.isfinite(self.rh_pct)


@dataclass(frozen=True, slots=True)
class HeatLoad:
    """Heat stress per slot for one kind of place (sun, shade or indoors)."""

    exposure: Exposure
    wbgt_c: np.ndarray
    globe_c: np.ndarray
    wind_ms: np.ndarray
    tdb_c: np.ndarray
    rh_pct: np.ndarray
    valid: np.ndarray


def build_slots(samples: Sequence[Weather], site: Site, minutes: int = SLOT_MINUTES) -> SlotSeries:
    """Split provider-stamped hourly samples into slots.

    Temperature, humidity, wind and pressure are interpolated to the middle of the slot.
    Each hour's mean radiation is spread over its slots in proportion to the sun's
    height, which keeps the hourly total and gives early slots less sun than late ones.
    """
    if 60 % minutes:
        raise ValueError("slot length must divide an hour")
    per_hour = 60 // minutes
    starts: list[datetime] = []
    rows: list[tuple[float, ...]] = []
    for cur, nxt in zip(samples, samples[1:]):
        if nxt.timestamp - cur.timestamp != timedelta(hours=1):
            continue
        begin = [cur.timestamp + timedelta(minutes=minutes * j) for j in range(per_hour)]
        cz = [
            cos_solar_zenith_angle(b + timedelta(minutes=minutes / 2), site.lat, site.lon)
            for b in begin
        ]
        height = [max(c, 0.0) for c in cz]
        mean_height = sum(height) / per_hour
        for j in range(per_hour):
            a = (j + 0.5) / per_hour
            sun = height[j] / mean_height if mean_height > 1e-3 else 1.0
            starts.append(begin[j])
            rows.append((
                cur.tdb_c * (1 - a) + nxt.tdb_c * a,
                cur.rh_pct * (1 - a) + nxt.rh_pct * a,
                cur.wind_ms * (1 - a) + nxt.wind_ms * a,
                cur.pressure_hpa * (1 - a) + nxt.pressure_hpa * a,
                nxt.shortwave_wm2 * sun,
                nxt.direct_wm2 * sun,
                cz[j],
            ))
    return _series(site, minutes, starts, rows)


def slots_from_hours(rows: Sequence[Weather], site: Site) -> SlotSeries:
    """One slot per hour-mean ``Weather`` row (what ``scheduler.schedule`` consumes)."""
    return _series(
        site, 60, [w.timestamp for w in rows],
        [
            (
                w.tdb_c, w.rh_pct, w.wind_ms, w.pressure_hpa, w.shortwave_wm2, w.direct_wm2,
                cos_solar_zenith_angle(w.timestamp + timedelta(minutes=30), site.lat, site.lon),
            )
            for w in rows
        ],
    )


def _series(site: Site, minutes: int, starts: list[datetime], rows: list[tuple]) -> SlotSeries:
    cols = np.array(rows, dtype=float).reshape(-1, 7).T
    return SlotSeries(site, minutes, tuple(starts), *(c.copy() for c in cols))


def heat_load(slots: SlotSeries, exposure: Exposure, *, meter_offset_c: float = 0.0) -> HeatLoad:
    """WBGT and radiant load per slot for work in the sun, in shade, or indoors.

    Shade removes the direct beam and keeps diffuse light, so it is a cautious estimate
    for a proper canopy. ``meter_offset_c`` shifts WBGT by what the site's own meter reads
    above (or below) this estimate.
    """
    valid = slots.valid
    wind = slots.wind_ms
    shortwave, direct = slots.shortwave_wm2, slots.direct_wm2
    if exposure is Exposure.SHADE:
        shortwave, direct = np.maximum(shortwave - direct, 0.0), np.zeros_like(direct)
    elif exposure is Exposure.INDOOR:
        shortwave, direct = np.zeros_like(shortwave), np.zeros_like(direct)
        wind = np.full_like(wind, _INDOOR_AIR_SPEED_MS)

    wbgt = np.full(len(slots), np.nan)
    globe = np.full(len(slots), np.nan)
    if valid.any():
        w, g, _ = estimate_wbgt_arrays(
            slots.tdb_c[valid], slots.rh_pct[valid], slots.pressure_hpa[valid], wind[valid],
            shortwave[valid], direct[valid], slots.cossza[valid],
        )
        if meter_offset_c:
            w = w + meter_offset_c
            tdb = slots.tdb_c[valid]
            tnwb = np.array([stull_wet_bulb(t, h) for t, h in zip(tdb, slots.rh_pct[valid])])
            g = np.maximum((w - 0.7 * tnwb - 0.1 * tdb) / 0.2, tdb)
        wbgt[valid], globe[valid] = w, g
    return HeatLoad(exposure, wbgt, globe, wind, slots.tdb_c, slots.rh_pct, valid)


def work_minutes_per_hour(load: HeatLoad, cat: MetabolicCategory, worker: Worker) -> np.ndarray:
    """Work minutes per hour each slot allows (0-60 in fives), as ``scheduler.decide`` calls it.

    Slots without weather allow nothing: no data is never permission to work.
    """
    acclimatized = not acclimatization.use_unacclimatized_thresholds(worker)
    n = load.wbgt_c.size
    table = np.zeros(n)
    for i in np.flatnonzero(load.valid):
        table[i] = worktables.work_fraction(float(load.wbgt_c[i]), cat, acclimatized)[0]

    strain = np.ones(n)
    ask = np.flatnonzero(table > 0.0)
    if ask.size:
        minutes, ok = hydration.max_safe_minutes_batch(
            load.tdb_c[ask], load.globe_c[ask], load.wind_ms[ask], load.rh_pct[ask], cat,
            acclimatized=acclimatized, horizon_min=60,  # only the share of an hour matters
        )
        strain[ask] = np.where(ok, np.clip(minutes / 60.0, 0.0, 1.0), 1.0)

    heat_stress = (table < 1.0) | (strain < 1.0)
    ramp = np.where(heat_stress, acclimatization.allowed_fraction(worker), 1.0)
    fraction = np.minimum(np.minimum(table, ramp), strain)
    minutes = np.rint(fraction * 60 / 5) * 5
    return np.where((minutes < 5) | ~load.valid, 0, minutes).astype(int)


def banned_mask(slots: SlotSeries, sun: HeatLoad) -> np.ndarray:
    """Slots in which the calendar or WBGT rule prohibits outdoor work.

    Qatar's cutoff is a statement about conditions at the site, so it is judged on
    full-sun WBGT whichever task is being placed.
    """
    country = slots.site.country
    return np.array(
        [
            calendar_ban.is_block_banned(
                country, start, slots.minutes, float(wbgt) if np.isfinite(wbgt) else None
            )
            for start, wbgt in zip(slots.starts, sun.wbgt_c)
        ],
        dtype=bool,
    )


def conditions_at(slots: SlotSeries, load: HeatLoad, i: int, cat: MetabolicCategory) -> Conditions:
    """The scalar engine's input for one slot, so a finished plan can be re-checked with it."""
    weather = Weather(
        timestamp=slots.starts[i],
        tdb_c=float(slots.tdb_c[i]),
        rh_pct=float(slots.rh_pct[i]),
        wind_ms=float(load.wind_ms[i]),
        shortwave_wm2=float(slots.shortwave_wm2[i]),
        direct_wm2=float(slots.direct_wm2[i]),
        dew_point_c=float("nan"),
        pressure_hpa=float(slots.pressure_hpa[i]),
    )
    return Conditions(
        site=slots.site, weather=weather, wbgt_c=float(load.wbgt_c[i]), wbgt_source="liljegren",
        globe_c=float(load.globe_c[i]), met_category=cat,
    )


def day_slice(slots: SlotSeries, load: HeatLoad, keep: np.ndarray) -> tuple[SlotSeries, HeatLoad]:
    """Restrict a series and its load to the slots in ``keep``."""
    idx = np.flatnonzero(keep)
    fields = ("tdb_c", "rh_pct", "wind_ms", "pressure_hpa", "shortwave_wm2", "direct_wm2", "cossza")
    sub = replace(
        slots,
        starts=tuple(slots.starts[i] for i in idx),
        **{f: getattr(slots, f)[idx] for f in fields},
    )
    cut = replace(
        load,
        **{f: getattr(load, f)[idx] for f in ("wbgt_c", "globe_c", "wind_ms", "tdb_c", "rh_pct", "valid")},
    )
    return sub, cut
