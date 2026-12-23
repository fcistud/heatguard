"""Open-Meteo client.

Archive (reanalysis) for replaying real days/seasons, and the forecast endpoint
for a near-live signal. Responses are cached under ``HEATGUARD_CACHE_DIR``
(default ``data/cache/``) so the stage demo never touches the network. Wind is
requested in m/s and pressure comes in hPa, matching the engine's ``Weather`` units.

**Time stamps.** Open-Meteo stamps temperature, humidity, wind and pressure as
instantaneous values, but radiation as the mean over the *preceding* hour. Every
consumer in HeatGuard reads the ``07:00`` row as "07:00 to 08:00", so
:func:`_parse` converts provider stamps into means over the hour each row starts
(:func:`to_hour_means`). Reading the stamps literally under-reports morning WBGT
by 1-2 degC, because it pairs the 07:00-08:00 shift with 06:00-07:00 sunlight.

**Licence.** The hosts below are the free tier, which is for non-commercial use.
See :mod:`heatguard.weather.live` for the commercial (keyed) endpoints.
"""
from __future__ import annotations

import json
import threading
import time
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .._paths import CACHE_DIR, cache_file, ensure_cache_writable
from ..observability import WEATHER_FETCH, get_logger
from ..types import Site, Weather

log = get_logger(__name__)

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

# Last ``_parse`` substitution counts (field → n). Empty when none substituted.
_LAST_SUBSTITUTIONS: dict[str, int] = {}
_LAST_SUBSTITUTIONS_LOCK = threading.Lock()

HOURLY_VARS = [
    "temperature_2m",
    "relative_humidity_2m",
    "wind_speed_10m",
    "shortwave_radiation",
    "direct_radiation",
    "dew_point_2m",
    "surface_pressure",
]
_NEEDED_TO_PLAN = {
    "temperature_2m", "relative_humidity_2m", "shortwave_radiation", "direct_radiation",
}


def _slug(site: Site) -> str:
    return site.name.lower().replace(" ", "_")


def cache_name_for(site: Site, start: date, end: date) -> str:
    return f"{_slug(site)}_{start}_{end}.json"


def forecast_cache_name_for(site: Site, forecast_days: int = 2, past_days: int = 1) -> str:
    return f"{_slug(site)}_forecast_{forecast_days}d_past{past_days}d.json"


def _base_params(site: Site) -> dict:
    return {
        "latitude": site.lat,
        "longitude": site.lon,
        "hourly": ",".join(HOURLY_VARS),
        "wind_speed_unit": "ms",
        "timezone": site.tz,
    }


def to_hour_means(samples: list[Weather]) -> list[Weather]:
    """Provider-stamped samples -> mean conditions over the hour each row starts.

    Instantaneous fields take the mean of this stamp and the next. Radiation takes
    the next stamp's value, which is Open-Meteo's mean over exactly this hour. A
    row with no successor one hour later (the end of a payload) keeps its own values.
    """
    out: list[Weather] = []
    hour = timedelta(hours=1)
    for i, cur in enumerate(samples):
        nxt = samples[i + 1] if i + 1 < len(samples) else None
        if nxt is None or nxt.timestamp - cur.timestamp != hour:
            out.append(cur)
            continue
        out.append(
            replace(
                cur,
                tdb_c=(cur.tdb_c + nxt.tdb_c) / 2.0,
                rh_pct=(cur.rh_pct + nxt.rh_pct) / 2.0,
                wind_ms=(cur.wind_ms + nxt.wind_ms) / 2.0,
                dew_point_c=(cur.dew_point_c + nxt.dew_point_c) / 2.0,
                pressure_hpa=(cur.pressure_hpa + nxt.pressure_hpa) / 2.0,
                shortwave_wm2=nxt.shortwave_wm2,
                direct_wm2=nxt.direct_wm2,
            )
        )
    return out


def _parse(payload: dict, site: Site) -> list[Weather]:
    """Parse an Open-Meteo hourly payload into hour-mean ``Weather`` rows."""
    return to_hour_means(parse_samples(payload, site))


def parse_samples(
    payload: dict, site: Site, *, missing_as_nan: bool = False
) -> list[Weather]:
    """Parse an Open-Meteo hourly payload into rows exactly as the provider stamps them.

    Null cells use the same defaults as before (RH 30, pressure 1013 hPa, other
    fields 0). Substitutions are counted and reported without changing numeric
    values. Most callers want :func:`_parse`; the planner uses these raw samples
    to interpolate inside the hour.

    ``missing_as_nan`` keeps null temperature, humidity and sunlight as NaN. The planner
    needs that: a missing temperature read as 0 degC would look like perfect working
    weather, and missing sunlight read as 0 would make noon look like night.
    """
    global _LAST_SUBSTITUTIONS
    # Clear first so a mid-parse failure never leaves a prior call's summary.
    with _LAST_SUBSTITUTIONS_LOCK:
        _LAST_SUBSTITUTIONS = {}

    h = payload["hourly"]
    offset = int(payload.get("utc_offset_seconds", 0))
    tz = timezone(timedelta(seconds=offset))
    times = h["time"]

    def col(key: str) -> list:
        return h.get(key) or [None] * len(times)

    cols = {k: col(k) for k in HOURLY_VARS}
    substitutions: dict[str, int] = {k: 0 for k in HOURLY_VARS}
    out: list[Weather] = []
    for i, t in enumerate(times):
        ts = datetime.fromisoformat(t).replace(tzinfo=tz)

        def g(key: str, default: float = 0.0) -> float:
            v = cols[key][i]
            if v is None:
                substitutions[key] = substitutions.get(key, 0) + 1
                if missing_as_nan and key in _NEEDED_TO_PLAN:
                    return float("nan")
                return default
            return float(v)

        out.append(
            Weather(
                timestamp=ts,
                tdb_c=g("temperature_2m"),
                rh_pct=g("relative_humidity_2m", 30.0),
                wind_ms=g("wind_speed_10m"),
                shortwave_wm2=g("shortwave_radiation"),
                direct_wm2=g("direct_radiation"),
                dew_point_c=g("dew_point_2m"),
                pressure_hpa=g("surface_pressure", 1013.0),
            )
        )
    summary = {k: n for k, n in substitutions.items() if n}
    with _LAST_SUBSTITUTIONS_LOCK:
        _LAST_SUBSTITUTIONS = summary
    _report_substitutions(site, summary)
    return out


def last_parse_substitutions() -> dict[str, int]:
    """Return substitution counts from the most recent ``_parse`` call."""
    with _LAST_SUBSTITUTIONS_LOCK:
        return dict(_LAST_SUBSTITUTIONS)


def _report_substitutions(site: Site, summary: dict[str, int]) -> None:
    if not summary:
        return
    from ..observability import degradation as deg
    from ..observability.metrics import (
        observe_degraded_condition,
        observe_weather_field_substituted,
    )

    site_key = _slug(site)
    total = sum(summary.values())
    for field, count in summary.items():
        observe_weather_field_substituted(field=field, count=float(count))
        deg.emit_once(
            f"weather.sub:{site_key}:{field}",
            deg.WEATHER_FIELD_SUBSTITUTED,
            site_key=site_key,
            field=field,
            count=count,
        )
    deg.report_degraded(
        deg.WEATHER_FIELDS_SUBSTITUTED,
        detail=f"{total} substitutions across {len(summary)} fields",
        increment_metric=lambda: observe_degraded_condition(
            reason_code=deg.WEATHER_FIELDS_SUBSTITUTED
        ),
    )


def _record_weather(
    *,
    site: Site,
    source: str,
    outcome: str,
    started: float,
    cache_hit: bool,
) -> None:
    from ..observability.metrics import observe_weather_fetch

    duration_s = time.perf_counter() - started
    site_key = _slug(site)
    log.info(
        WEATHER_FETCH,
        cache_hit=cache_hit,
        site_key=site_key,
        source=source,
        duration_ms=round(duration_s * 1000.0, 3),
        outcome=outcome,
    )
    observe_weather_fetch(
        site_key=site_key,
        source=source,
        outcome=outcome,
        duration_seconds=duration_s,
    )


def fetch_archive(
    site: Site,
    start: date,
    end: date,
    use_cache: bool = True,
    refresh: bool = False,
) -> list[Weather]:
    """Hourly reanalysis for [start, end]. Cached under ``HEATGUARD_CACHE_DIR`` (default ``data/cache/``)."""
    from ..observability.tracing import ATTR_ROWS, ATTR_SITE_KEY, set_attrs, span

    with span("weather.fetch_archive", **{ATTR_SITE_KEY: _slug(site)}) as sp:
        rows = _fetch_archive_impl(site, start, end, use_cache=use_cache, refresh=refresh)
        # cache_hit inferred from outcome logging is already done; set rows always.
        set_attrs(sp, **{ATTR_ROWS: len(rows)})
        return rows


def _fetch_archive_impl(
    site: Site,
    start: date,
    end: date,
    use_cache: bool = True,
    refresh: bool = False,
) -> list[Weather]:
    import httpx

    path = cache_file(cache_name_for(site, start, end))
    started = time.perf_counter()
    cache_hit = bool(use_cache and not refresh and path.exists())
    from ..observability.tracing import ATTR_CACHE_HIT, set_attrs
    from opentelemetry import trace as otel_trace

    cur = otel_trace.get_current_span()
    set_attrs(cur if cur.is_recording() else None, **{ATTR_CACHE_HIT: cache_hit})
    if cache_hit:
        try:
            payload = json.loads(path.read_text())
            rows = _parse(payload, site)
        except (json.JSONDecodeError, ValueError, KeyError, TypeError, OSError):
            _record_weather(
                site=site, source="archive", outcome="parse_error",
                started=started, cache_hit=True,
            )
            raise
        _record_weather(
            site=site, source="archive", outcome="cache_hit",
            started=started, cache_hit=True,
        )
        return rows

    params = _base_params(site) | {"start_date": str(start), "end_date": str(end)}
    try:
        resp = httpx.get(ARCHIVE_URL, params=params, timeout=90)
        resp.raise_for_status()
        payload = resp.json()
    except httpx.TimeoutException:
        _record_weather(
            site=site, source="archive", outcome="timeout",
            started=started, cache_hit=False,
        )
        raise
    except httpx.HTTPStatusError:
        _record_weather(
            site=site, source="archive", outcome="http_error",
            started=started, cache_hit=False,
        )
        raise
    except (json.JSONDecodeError, ValueError):
        _record_weather(
            site=site, source="archive", outcome="parse_error",
            started=started, cache_hit=False,
        )
        raise
    ensure_cache_writable(CACHE_DIR)
    path.write_text(json.dumps(payload))
    try:
        rows = _parse(payload, site)
    except (KeyError, TypeError, ValueError):
        _record_weather(
            site=site, source="archive", outcome="parse_error",
            started=started, cache_hit=False,
        )
        raise
    _record_weather(
        site=site, source="archive", outcome="network_ok",
        started=started, cache_hit=False,
    )
    return rows


def fetch_forecast(
    site: Site,
    forecast_days: int = 2,
    past_days: int = 1,
    use_cache: bool = True,
    refresh: bool = False,
) -> list[Weather]:
    """Near-live hourly forecast. Cached under ``HEATGUARD_CACHE_DIR`` (default ``data/cache/``)."""
    from ..observability.tracing import ATTR_ROWS, ATTR_SITE_KEY, set_attrs, span

    with span("weather.fetch_forecast", **{ATTR_SITE_KEY: _slug(site)}) as sp:
        rows = _fetch_forecast_impl(
            site, forecast_days, past_days, use_cache=use_cache, refresh=refresh
        )
        set_attrs(sp, **{ATTR_ROWS: len(rows)})
        return rows


def _fetch_forecast_impl(
    site: Site,
    forecast_days: int = 2,
    past_days: int = 1,
    use_cache: bool = True,
    refresh: bool = False,
) -> list[Weather]:
    import httpx

    path = cache_file(forecast_cache_name_for(site, forecast_days, past_days))
    started = time.perf_counter()
    cache_hit = bool(use_cache and not refresh and path.exists())
    from ..observability.tracing import ATTR_CACHE_HIT, set_attrs
    from opentelemetry import trace as otel_trace

    cur = otel_trace.get_current_span()
    set_attrs(cur if cur.is_recording() else None, **{ATTR_CACHE_HIT: cache_hit})
    if cache_hit:
        try:
            payload = json.loads(path.read_text())
            rows = _parse(payload, site)
        except (json.JSONDecodeError, ValueError, KeyError, TypeError, OSError):
            _record_weather(
                site=site, source="forecast", outcome="parse_error",
                started=started, cache_hit=True,
            )
            raise
        _record_weather(
            site=site, source="forecast", outcome="cache_hit",
            started=started, cache_hit=True,
        )
        return rows

    params = _base_params(site) | {"forecast_days": forecast_days, "past_days": past_days}
    try:
        resp = httpx.get(FORECAST_URL, params=params, timeout=60)
        resp.raise_for_status()
        payload = resp.json()
    except httpx.TimeoutException:
        _record_weather(
            site=site, source="forecast", outcome="timeout",
            started=started, cache_hit=False,
        )
        raise
    except httpx.HTTPStatusError:
        _record_weather(
            site=site, source="forecast", outcome="http_error",
            started=started, cache_hit=False,
        )
        raise
    except (json.JSONDecodeError, ValueError):
        _record_weather(
            site=site, source="forecast", outcome="parse_error",
            started=started, cache_hit=False,
        )
        raise
    ensure_cache_writable(CACHE_DIR)
    path.write_text(json.dumps(payload))
    try:
        rows = _parse(payload, site)
    except (KeyError, TypeError, ValueError):
        _record_weather(
            site=site, source="forecast", outcome="parse_error",
            started=started, cache_hit=False,
        )
        raise
    _record_weather(
        site=site, source="forecast", outcome="network_ok",
        started=started, cache_hit=False,
    )
    return rows


def load_cached_payload(path: Path, site: Site) -> list[Weather]:
    return _parse(json.loads(Path(path).read_text()), site)
