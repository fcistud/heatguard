"""Live weather for any site: fetched on demand, kept in memory, honest about its age.

The committed files under ``data/cache/`` are samples: they make tests and demos
repeatable, and they never change. A plan for tomorrow needs tomorrow's forecast, so this
module asks Open-Meteo when ``HEATGUARD_LIVE_WEATHER`` is on.

* A forecast is reused for an hour. If a refresh fails, the last one is used for up to a
  day and labelled ``stale`` with the time it was fetched. After that there is no plan:
  an old forecast must not pass for a new one.
* With live weather off, only the sample cities work, and the result is labelled
  ``sample``.
* Nothing is written to disk. Coordinates are rounded to about a kilometre before they
  leave this process, which is finer than the weather model and vaguer than a site.

**Licence.** Open-Meteo's free endpoints are for non-commercial use. Set
``HEATGUARD_OPENMETEO_API_KEY`` before charging for a service built on this: calls then go
to the ``customer-`` hosts. The key travels in the URL, so these requests are kept out of
traces and error messages carry a status, never an address.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal

from .._paths import CACHE_DIR
from ..observability import get_logger
from ..observability.metrics import observe_weather_fetch
from ..types import Site, Weather
from . import openmeteo

log = get_logger(__name__)

ENV_ENABLED = "HEATGUARD_LIVE_WEATHER"
ENV_API_KEY = "HEATGUARD_OPENMETEO_API_KEY"
ENV_FORECAST_URL = "HEATGUARD_OPENMETEO_FORECAST_URL"
ENV_ARCHIVE_URL = "HEATGUARD_OPENMETEO_ARCHIVE_URL"

ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)"

FORECAST_DAYS = 5  # today, three days to plan ahead, and the night after the last of them
FRESH_FOR = timedelta(hours=1)
USABLE_FOR = timedelta(hours=24)
RETRY_AFTER = timedelta(minutes=1)
MAX_CALLS_PER_HOUR = 1000  # Open-Meteo's free tier allows 5,000
MAX_PLACES = 256
MAX_SEASONS = 24
TIMEOUT_S = 12.0
_SAMPLE_PAST_DAYS = 1  # the committed forecasts start the day before they were issued
_SAME_PLACE_DEG = 0.25  # weather-model grid spacing

Source = Literal["live", "stale", "sample", "archive"]


class WeatherUnavailable(RuntimeError):
    """No weather we are willing to plan on. The message is safe to show a user.

    ``outcome`` uses the vocabulary of ``heatguard_weather_fetch_total``, which the
    weather-ingest alert watches.
    """

    def __init__(self, message: str, outcome: str = "unavailable") -> None:
        super().__init__(message)
        self.outcome = outcome


@dataclass(frozen=True, slots=True)
class WeatherFeed:
    """Provider-stamped hourly samples with their origin and age.

    ``asked_at`` decides which day counts as today. It is the clock for live weather and
    the moment of issue for a sample, so a demo never plans for a date it has no data on.
    """

    samples: tuple[Weather, ...]
    source: Source
    as_of: datetime
    asked_at: datetime

    @property
    def today(self) -> date:
        return self.asked_at.astimezone(self.samples[0].timestamp.tzinfo).date()


def enabled() -> bool:
    return os.environ.get(ENV_ENABLED, "").strip().lower() in ("1", "true", "yes", "on")


def _endpoint(kind: Literal["forecast", "archive"]) -> tuple[str, str | None]:
    """URL and API key for a call. A key moves the default host to ``customer-``."""
    key = os.environ.get(ENV_API_KEY, "").strip() or None
    free = openmeteo.FORECAST_URL if kind == "forecast" else openmeteo.ARCHIVE_URL
    override = os.environ.get(ENV_FORECAST_URL if kind == "forecast" else ENV_ARCHIVE_URL, "")
    if override.strip():
        return override.strip(), key
    return (free.replace("https://", "https://customer-") if key else free), key


def log_licence_reminder() -> None:
    """Say once, at start-up, which licence terms apply."""
    if enabled() and not os.environ.get(ENV_API_KEY, "").strip():
        log.warning(
            "weather.free_tier",
            message=(
                "Live weather is using Open-Meteo's free endpoints, which are for "
                f"non-commercial use. Set {ENV_API_KEY} before charging customers."
            ),
        )


def _http_get(url: str, params: dict[str, Any]) -> dict:
    """One JSON request. Raises :class:`WeatherUnavailable` without the URL or key."""
    import httpx
    from opentelemetry.instrumentation.utils import suppress_http_instrumentation

    try:
        with suppress_http_instrumentation():
            response = httpx.get(url, params=params, timeout=TIMEOUT_S)
        status = response.status_code
        payload = response.json() if status == 200 else None
    except httpx.TimeoutException:
        raise WeatherUnavailable("weather service timed out", "timeout") from None
    except httpx.HTTPError as exc:
        raise WeatherUnavailable(
            f"weather service unreachable ({type(exc).__name__})", "http_error"
        ) from None
    except ValueError:
        raise WeatherUnavailable("weather service sent an unreadable reply", "parse_error") from None
    if payload is None:
        raise WeatherUnavailable(f"weather service replied {status}", "http_error")
    return payload


class LiveWeather:
    """In-memory cache in front of Open-Meteo. One instance per process."""

    def __init__(
        self,
        *,
        fetch: Callable[[str, dict[str, Any]], dict] = _http_get,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._fetch = fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._place_locks: dict[tuple, threading.Lock] = {}
        self._forecasts: OrderedDict[tuple, WeatherFeed] = OrderedDict()
        self._seasons: OrderedDict[tuple, WeatherFeed] = OrderedDict()
        self._failed_at: dict[tuple, datetime] = {}
        self._calls: deque[datetime] = deque()

    # -- public ---------------------------------------------------------------

    def forecast(self, site: Site) -> WeatherFeed:
        """The next few days, from the provider, from memory, or from the samples."""
        if not enabled():
            return self._sample(site)
        key = _place(site)
        with self._lock_for(key):
            held = self._forecasts.get(key)
            now = self._clock()
            if held and now - held.as_of < FRESH_FOR:
                return replace(held, asked_at=now)
            failed = self._failed_at.get(key)
            if failed is None or now - failed >= RETRY_AFTER:
                try:
                    feed = self._load(site, "forecast", {"forecast_days": FORECAST_DAYS})
                except WeatherUnavailable as exc:
                    self._failed_at[key] = now
                    log.warning("weather.live_failed", reason=str(exc), has_fallback=held is not None)
                else:
                    self._failed_at.pop(key, None)
                    self._remember(self._forecasts, key, feed, MAX_PLACES)
                    return feed
            if held and now - held.as_of < USABLE_FOR:
                return replace(held, source="stale", asked_at=now)
        raise WeatherUnavailable(
            "No forecast is available for this site right now. Try again in a few minutes."
        )

    def last_summer(self, site: Site) -> WeatherFeed:
        """The most recent complete summer we can get for a site.

        Past weather never changes, so it is kept until space runs out. Sample cities
        fall back to the summer committed with the code, which may be an older one.
        """
        if enabled():
            start, end = last_summer_window(self._clock().date())
            key = (*_place(site), start.year)
            with self._lock_for(key):
                held = self._seasons.get(key)
                if held:
                    return held
                try:
                    feed = self._load(
                        site, "archive", {"start_date": str(start), "end_date": str(end)}
                    )
                except WeatherUnavailable as exc:
                    log.warning("weather.archive_failed", reason=str(exc))
                else:
                    self._remember(self._seasons, key, feed, MAX_SEASONS)
                    return feed
        committed = _committed(site, "20*.json")
        if committed is None:
            raise WeatherUnavailable(
                "Past weather is not available for this site right now. "
                "Try one of the listed cities, or try again later."
            )
        samples = _parse(committed, site)
        return WeatherFeed(samples, "archive", samples[-1].timestamp, samples[-1].timestamp)

    # -- internals ------------------------------------------------------------

    def _lock_for(self, key: tuple) -> threading.Lock:
        """One lock per place, so a burst of requests makes one upstream call."""
        with self._lock:
            if len(self._place_locks) > 4 * MAX_PLACES:
                self._place_locks = {k: v for k, v in self._place_locks.items() if v.locked()}
            return self._place_locks.setdefault(key, threading.Lock())

    def _remember(self, store: OrderedDict, key: tuple, feed: WeatherFeed, limit: int) -> None:
        with self._lock:
            store[key] = feed
            store.move_to_end(key)
            while len(store) > limit:
                store.popitem(last=False)

    def _spend_call(self) -> None:
        """Cap upstream calls so one caller cannot run up the bill or get us blocked."""
        now = self._clock()
        with self._lock:
            while self._calls and now - self._calls[0] >= timedelta(hours=1):
                self._calls.popleft()
            if len(self._calls) >= MAX_CALLS_PER_HOUR:
                raise WeatherUnavailable("hourly weather call limit reached")
            self._calls.append(now)

    def _load(self, site: Site, kind: Literal["forecast", "archive"], window: dict) -> WeatherFeed:
        self._spend_call()
        url, key = _endpoint(kind)
        lat, lon, tz = _place(site)
        params = {
            "latitude": lat,
            "longitude": lon,
            "hourly": ",".join(openmeteo.HOURLY_VARS),
            "wind_speed_unit": "ms",
            "timezone": tz,
        } | window
        if key:
            params["apikey"] = key
        started, outcome = time.perf_counter(), "network_ok"
        try:
            samples = _parse(self._fetch(url, params), site)
        except WeatherUnavailable as exc:
            outcome = exc.outcome
            raise
        finally:
            # One label for every live call: customers' sites do not belong in metrics.
            observe_weather_fetch(
                site_key="live", source=kind, outcome=outcome,
                duration_seconds=time.perf_counter() - started,
            )
        source: Source = "live" if kind == "forecast" else "archive"
        now = self._clock()
        return WeatherFeed(samples, source, now, now)

    def _sample(self, site: Site) -> WeatherFeed:
        payload = _committed(site, "forecast_*.json")
        if payload is None:
            raise WeatherUnavailable(
                "Live weather is switched off, and there is no sample forecast for this site."
            )
        samples = _parse(payload, site)
        issued = samples[0].timestamp + timedelta(days=_SAMPLE_PAST_DAYS)
        return WeatherFeed(samples, "sample", issued, issued)


def last_summer_window(today: date) -> tuple[date, date]:
    """1 May to 30 September of the last summer that reanalysis already covers."""
    year = today.year if today >= date(today.year, 10, 7) else today.year - 1
    return date(year, 5, 1), date(year, 9, 30)


def _parse(payload: dict, site: Site) -> tuple[Weather, ...]:
    try:
        samples = openmeteo.parse_samples(payload, site, missing_as_nan=True)
    except (KeyError, TypeError, ValueError):
        raise WeatherUnavailable("weather service sent an unreadable reply", "parse_error") from None
    if not samples:
        raise WeatherUnavailable("weather service sent no data", "parse_error")
    return tuple(samples)


def _committed(site: Site, pattern: str) -> dict | None:
    """A payload shipped with the code, if there is one for this exact place.

    Files are found by city name, but a customer may call any site "Dubai", so the
    coordinates inside the file have to match too.
    """
    slug = openmeteo._slug(site)
    if not re.fullmatch(r"[a-z_]+", slug):
        return None
    for path in sorted(CACHE_DIR.glob(f"{slug}_{pattern}"), reverse=True):
        payload = json.loads(path.read_text())
        if (
            abs(payload["latitude"] - site.lat) <= _SAME_PLACE_DEG
            and abs(payload["longitude"] - site.lon) <= _SAME_PLACE_DEG
        ):
            return payload
    return None


def _place(site: Site) -> tuple[float, float, str]:
    """What we send upstream: about a kilometre, never the exact site."""
    return round(site.lat, 2), round(site.lon, 2), site.tz


LIVE = LiveWeather()
