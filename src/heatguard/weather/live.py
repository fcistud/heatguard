"""Live weather for any site: fetched on demand, kept in memory, honest about its age.

The committed files under ``data/cache/`` are samples: they make tests and demos
repeatable, and they never change. A plan for tomorrow needs tomorrow's forecast, so this
module fetches one when ``HEATGUARD_LIVE_WEATHER`` is on.

* **Where from.** Open-Meteo's open data (:mod:`heatguard.weather.opendata`), which needs no key
  and may be used commercially. With ``HEATGUARD_OPENMETEO_API_KEY`` set, Open-Meteo's paid
  service is asked first, for the same forecast. Their free web service is never used: it is for
  non-commercial use, and it counts requests by internet address, which cloud servers share.
* A forecast is reused for an hour. If a refresh fails, the last one is used for up to a
  day and labelled ``stale`` with the time it was fetched. After that there is no plan:
  an old forecast must not pass for a new one.
* With live weather off, only the sample cities work, and the result is labelled
  ``sample``.
* Nothing is written to disk. Coordinates are rounded to about a kilometre before they
  leave this process, which is finer than the weather model and vaguer than a site.

The paid service wants its key in the URL. So these requests are kept out of traces, and error
messages carry a status, never an address.
"""
from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal
from zoneinfo import ZoneInfo

from .._paths import CACHE_DIR
from ..observability import get_logger
from ..observability.metrics import observe_weather_fetch
from ..types import Site, Weather
from . import opendata, openmeteo

log = get_logger(__name__)

ENV_ENABLED = "HEATGUARD_LIVE_WEATHER"
ENV_SAMPLE_IN = "HEATGUARD_SAMPLE_WEATHER_IN"
ENV_API_KEY = "HEATGUARD_OPENMETEO_API_KEY"
ENV_FORECAST_URL = "HEATGUARD_OPENMETEO_FORECAST_URL"
ENV_ARCHIVE_URL = "HEATGUARD_OPENMETEO_ARCHIVE_URL"

ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)"

# Yesterday for a night shift that is still on, today, three days to plan ahead, and the night after them.
FORECAST_DAYS = 6
FRESH_FOR = timedelta(hours=1)
USABLE_FOR = timedelta(hours=24)
RETRY_AFTER = timedelta(minutes=1)
OLDEST_RUN = timedelta(hours=24)  # a new forecast is started every 6 hours and out about 6 hours later
MAX_CALLS_PER_HOUR = 1000
MAX_PLACES = 256
MAX_SEASONS = 24
TIMEOUT_S = 12.0
_PAST_DAYS = 1  # every forecast starts the day before, the committed ones too
_SAME_PLACE_DEG = 0.25  # weather-model grid spacing

Source = Literal["live", "stale", "sample", "archive"]
Kind = Literal["forecast", "archive"]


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


def enabled(site: Site) -> bool:
    """Whether we fetch real weather for this site.

    Some countries may want a licence for that. Sites in those that ``HEATGUARD_SAMPLE_WEATHER_IN`` lists
    get the samples.
    """
    on = os.environ.get(ENV_ENABLED, "").strip().lower() in ("1", "true", "yes", "on")
    return on and site.country not in os.environ.get(ENV_SAMPLE_IN, "").upper().replace(",", " ").split()


def fetch(site: Site, kind: Kind, first: date, last: date) -> tuple[Weather, ...]:
    """Every hour of these days at a site, on the site's own clock.

    From the paid service if there is one, else from the open data.
    """
    stamps = _clock(site.tz, first, last)
    hours = [round(stamp.timestamp() / 3600) for stamp in stamps]
    rows, service = None, _service(kind)
    if service:
        try:
            rows = _from_service(*service, site, hours)
        except WeatherUnavailable as exc:
            log.warning("weather.service_failed", reason=str(exc))
    if rows is None:
        rows = _from_open_data(site, kind, hours)
    return tuple(replace(row, timestamp=stamp) for row, stamp in zip(rows, stamps))


def _clock(tz: str, first: date, last: date) -> list[datetime]:
    """Every hour of these days by a local clock: always 24 a day, which the planner counts on.

    When the clocks go forward in the night, the hour they skip gets the weather of the next one. When
    they go back, the hour that comes round twice is counted once. Where the clock is half an hour off,
    as in India, the hours start at half past, from 23:30 the night before. In Nepal that is a quarter
    of an hour out.
    """
    start = datetime(first.year, first.month, first.day, tzinfo=ZoneInfo(tz))
    hours = 24 * ((last - first).days + 1)
    if start.utcoffset() % timedelta(hours=1):
        start, hours = start - timedelta(minutes=30), hours + 1
    return [start + timedelta(hours=i) for i in range(hours)]


def _service(kind: Kind) -> tuple[str, str | None] | None:
    """Address and key of Open-Meteo's paid service, or of our own copy of it, if one is set up."""
    key = os.environ.get(ENV_API_KEY, "").strip() or None
    own = os.environ.get(ENV_FORECAST_URL if kind == "forecast" else ENV_ARCHIVE_URL, "").strip()
    if own or not key:
        return (own, key) if own else None
    free = openmeteo.FORECAST_URL if kind == "forecast" else openmeteo.ARCHIVE_URL
    return free.replace("https://", "https://customer-"), key


def _from_service(url: str, key: str | None, site: Site, hours: list[int]) -> list[Weather]:
    first, last = (datetime.fromtimestamp(h * 3600, timezone.utc).date() for h in (hours[0], hours[-1]))
    params = {
        "latitude": site.lat,
        "longitude": site.lon,
        "hourly": ",".join(openmeteo.HOURLY_VARS),
        "models": "ecmwf_ifs",  # what our plans were tested on, and what the open data holds
        "wind_speed_unit": "ms",
        "timezone": "GMT",
        "start_date": str(first),
        "end_date": str(last),
    }
    if key:
        params["apikey"] = key
    rows = {round(w.timestamp.timestamp() / 3600): w for w in _parse(_http_get(url, params), site)}
    if not rows.keys() >= set(hours):
        raise WeatherUnavailable("weather service left out some hours", "parse_error")
    return [rows[h] for h in hours]


def _from_open_data(site: Site, kind: Kind, hours: list[int]) -> list[Weather]:
    import httpx

    try:
        started = opendata.last_run() if kind == "forecast" else None
        rows = opendata.hourly(site.lat, site.lon, hours)
    except (httpx.TimeoutException, TimeoutError):
        raise WeatherUnavailable("open data timed out", "timeout") from None
    except httpx.HTTPStatusError as exc:
        reply = f"open data replied {exc.response.status_code}"
        raise WeatherUnavailable(reply, "http_error") from None
    except (KeyError, TypeError, ValueError):
        raise WeatherUnavailable("open data was unreadable", "parse_error") from None
    except (httpx.HTTPError, ImportError, RuntimeError) as exc:
        reason = f"open data could not be read ({type(exc).__name__})"
        raise WeatherUnavailable(reason, "http_error") from None
    if started and datetime.now(timezone.utc) - started > OLDEST_RUN:
        raise WeatherUnavailable("the open data has no recent forecast")
    return rows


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
    """In-memory cache in front of :func:`fetch`. One instance per process."""

    def __init__(
        self,
        *,
        fetch: Callable[[Site, Kind, date, date], tuple[Weather, ...]] = fetch,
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
        """Yesterday and the next few days, from the provider, from memory, or from the samples."""
        if not enabled(site):
            return self._sample(site)
        key = _place(site)
        with self._lock_for(key):
            held = self._forecasts.get(key)
            now = self._clock()
            if held and now - held.as_of < FRESH_FOR:
                return replace(held, asked_at=now)
            failed = self._failed_at.get(key)
            if failed is None or now - failed >= RETRY_AFTER:
                today = now.astimezone(ZoneInfo(site.tz)).date()
                try:
                    feed = self._load(
                        site, "forecast", today - timedelta(days=_PAST_DAYS),
                        today + timedelta(days=FORECAST_DAYS - _PAST_DAYS - 1),
                    )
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
        if enabled(site):
            try:
                return self._archive(site, *last_summer_window(self._clock().date()))
            except WeatherUnavailable as exc:
                log.warning("weather.archive_failed", reason=str(exc))
        return self._committed_summer(site)

    def past(self, site: Site, first: date, last: date) -> WeatherFeed:
        """These days gone by, and the rest of their months. Sample cities only have their one summer."""
        if not enabled(site):
            return self._committed_summer(site)
        today = self._clock().astimezone(ZoneInfo(site.tz)).date()
        until = (last.replace(day=1) + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        try:
            return self._archive(site, first.replace(day=1), max(first, min(until, today)))
        except WeatherUnavailable as exc:
            log.warning("weather.archive_failed", reason=str(exc))
            raise WeatherUnavailable(
                f"We could not get the weather for {first} to {last}. Our records begin in 2023. "
                "Try again in a minute, or try later days.", exc.outcome,
            ) from None

    def _archive(self, site: Site, first: date, last: date) -> WeatherFeed:
        key = (*_place(site), first, last)
        with self._lock_for(key):
            held = self._seasons.get(key)
            if held:
                return held
            feed = self._load(site, "archive", first, last)
            self._remember(self._seasons, key, feed, MAX_SEASONS)
            return feed

    def _committed_summer(self, site: Site) -> WeatherFeed:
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

    def _load(self, site: Site, kind: Kind, first: date, last: date) -> WeatherFeed:
        self._spend_call()
        lat, lon, _ = _place(site)
        started, outcome = time.perf_counter(), "network_ok"
        try:
            samples = self._fetch(replace(site, name="", lat=lat, lon=lon), kind, first, last)
            if not any(math.isfinite(w.tdb_c) for w in samples):
                raise WeatherUnavailable("the weather came back blank", "parse_error")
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
        issued = samples[0].timestamp + timedelta(days=_PAST_DAYS)
        return WeatherFeed(samples, "sample", issued, issued)


def last_summer_window(today: date) -> tuple[date, date]:
    """1 May to 30 September of the last full summer. The paid service needs a few days to have it."""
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
