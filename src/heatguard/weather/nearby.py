"""What is being measured near a site right now, and how much of it to believe there.

A forecast covers a 9 km square and can be a degree or two out by midday. Somebody nearby is often
measuring. Gulf airports report air temperature, dew point and wind every half hour or hour. Singapore's
government reads the WBGT itself at about 30 places, every 15 minutes.

* **An airport corrects the forecast and never replaces it.** We take what it measured minus what we had
  forecast for the airport itself. Up to 60% of that difference counts next door, less with every kilometre,
  and nothing from 60 km. It fades over about three hours. ``scripts/now_check.py`` has the test behind
  these numbers: a whole summer at places with a weather station of their own.
* **Singapore's sensors replace our figure**, because they measure WBGT. We take the highest of the nearest
  three, so that a cooler spot can't hide a hotter one.
* **Nobody learns which site is asking.** One request fetches every airport, and one every sensor.
* **Nothing here is essential.** If a service does not answer, the forecast stands alone and the board says so.

Airport reports are raw METARs, an international format, from the US Aviation Weather Center (public domain).
Singapore's readings are the National Environment Agency's, under the Singapore Open Data Licence.
"""
from __future__ import annotations

import json
import math
import re
import threading
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Generic, TypeVar

import httpx

from .._paths import data_file
from ..observability import get_logger
from ..observability.metrics import observe_weather_fetch
from ..types import Site, Weather

log = get_logger(__name__)

METAR_URL = "https://aviationweather.gov/api/data/metar"
SENSOR_URL = "https://api-open.data.gov.sg/v2/real-time/api/weather"
METAR_ATTRIBUTION = "Airport reports from the US Aviation Weather Center (aviationweather.gov)"
SENSOR_ATTRIBUTION = "Heat readings by Singapore’s National Environment Agency (data.gov.sg)"

FULL_WEIGHT, REACH_KM = 0.6, 60.0
FADE_HOURS = 3.0
OLDEST_REPORT = timedelta(hours=3)
OLDEST_READING = timedelta(hours=1)
SENSORS_USED, SENSOR_REACH_KM = 3, 10.0
# A difference this large is a broken instrument or a misread report, not weather.
MOST_AIR_C, MOST_DEW_POINT_C = 10.0, 25.0

FRESH_FOR, RETRY_AFTER = timedelta(minutes=5), timedelta(minutes=2)
TIMEOUT_S = 5.0
_KNOT_MS = 0.514444
T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class Airport:
    code: str
    name: str
    country: str
    lat: float
    lon: float
    elevation_m: float


@dataclass(frozen=True, slots=True)
class Report:
    """What an airport measured."""

    at: datetime
    tdb_c: float
    dew_point_c: float
    wind_ms: float | None


@dataclass(frozen=True, slots=True)
class Sensor:
    """One of Singapore's heat stress sensors, and its last reading."""

    name: str
    lat: float
    lon: float
    at: datetime
    wbgt_c: float


@dataclass(frozen=True, slots=True)
class Sensed:
    """WBGT at a place, from the sensors around it: which one we took, how far away, and out of how many."""

    wbgt_c: float
    at: datetime
    name: str
    km: float
    count: int


def km_between(lat: float, lon: float, other_lat: float, other_lon: float) -> float:
    a, b = math.radians(lat), math.radians(other_lat)
    h = (math.sin((b - a) / 2) ** 2
         + math.cos(a) * math.cos(b) * math.sin(math.radians(other_lon - lon) / 2) ** 2)
    return 12742 * math.asin(math.sqrt(h))


def weight(km: float) -> float:
    """How much of an airport's difference from our forecast holds at a site this far away."""
    return max(0.0, FULL_WEIGHT * (1 - km / REACH_KM))


def fade(since: timedelta) -> float:
    """How much of a measurement still holds this long after it, or held this long before."""
    return math.exp(-abs(since.total_seconds()) / 3600 / FADE_HOURS)


# --- airports ---------------------------------------------------------------------------------------


@lru_cache(maxsize=1)
def airports() -> tuple[Airport, ...]:
    return tuple(Airport(**row) for row in json.loads(data_file("airports.json").read_text())["airports"])


def airports_near(site: Site) -> list[tuple[float, Airport]]:
    """Airports close enough to say something about a site, nearest first, with the distance in km."""
    away = [(km_between(site.lat, site.lon, a.lat, a.lon), a) for a in airports()]
    return sorted((x for x in away if x[0] < REACH_KM), key=lambda x: x[0])


_STAMP = re.compile(r"^(?:METAR |SPECI )?(?:COR )?([A-Z]{4}) (\d\d)(\d\d)(\d\d)Z ")
_WIND = re.compile(r" (?:\d{3}|VRB)(\d{2,3})(?:G\d{2,3})?(KT|MPS) ")
_AIR = re.compile(r" (M?)(\d\d)/(M?)(\d\d)(?=[ =]|$)")


def read_metar(line: str, now: datetime) -> tuple[str, Report] | None:
    """Airport code and report from one raw METAR, or None when it gives no temperature or dew point.

    A METAR has the day of the month but not the month, so the date is the latest one that fits.
    """
    line = " ".join(line.split())
    stamp, air = _STAMP.match(line), _AIR.search(line)
    if not stamp or not air:
        return None
    code, *numbers = stamp.groups()
    day, hour, minute = map(int, numbers)
    latest = now + timedelta(minutes=30)
    for back in range(32):
        date = latest - timedelta(days=back)
        if date.day == day:
            break
    else:
        return None
    try:
        at = date.replace(hour=hour, minute=minute, second=0, microsecond=0)
    except ValueError:
        return None
    if at > latest:
        return None
    wind = _WIND.search(line)
    speed = int(wind[1]) * (_KNOT_MS if wind[2] == "KT" else 1.0) if wind else None
    tdb, dew = (int(value) * (-1 if minus else 1) for minus, value in (air.group(1, 2), air.group(3, 4)))
    return (code, Report(at, float(tdb), float(min(dew, tdb)), speed)) if dew <= tdb + 1 else None


def _metars(now: datetime) -> dict[str, Report]:
    """The latest report of every airport on the list."""
    reply = httpx.get(
        METAR_URL, params={"ids": ",".join(a.code for a in airports()), "format": "raw", "hours": 3},
        timeout=TIMEOUT_S,
    )
    reply.raise_for_status()
    latest: dict[str, Report] = {}
    for found in (read_metar(line, now) for line in reply.text.splitlines()):
        if found and (found[0] not in latest or latest[found[0]].at < found[1].at):
            latest[found[0]] = found[1]
    if not latest:
        raise ValueError("no airport reports in the reply")
    return latest


def dew_point_c(tdb_c: float, rh_pct: float) -> float:
    """The Magnus formula that our weather's humidity comes from, the other way round."""
    g = math.log(max(rh_pct, 1.0) / 100) + 17.625 * tdb_c / (243.04 + tdb_c)
    return 243.04 * g / (17.625 - g)


def _humidity(tdb_c: float, dew_c: float) -> float:
    return min(100.0, 100 * math.exp(17.625 * dew_c / (dew_c + 243.04) - 17.625 * tdb_c / (tdb_c + 243.04)))


def _at(samples: Sequence[Weather], when: datetime) -> tuple[float, float, float] | None:
    """Air temperature, dew point and wind at one moment, from hourly samples."""
    for a, b in zip(samples, samples[1:]):
        if a.timestamp <= when < b.timestamp:
            x = (when - a.timestamp) / (b.timestamp - a.timestamp)
            return tuple(  # type: ignore[return-value]
                p * (1 - x) + q * x for p, q in (
                    (a.tdb_c, b.tdb_c),
                    (dew_point_c(a.tdb_c, a.rh_pct), dew_point_c(b.tdb_c, b.rh_pct)),
                    (a.wind_ms, b.wind_ms),
                )
            )
    return None


def corrected(
    samples: Sequence[Weather], report: Report, at_airport: Sequence[Weather], km: float
) -> tuple[Weather, ...] | None:
    """The forecast for a site with an airport's report worked in, or None when the report makes no sense.

    ``at_airport`` is our forecast for the airport.
    """
    apart = _apart(report, at_airport)
    if apart is None or abs(apart[0]) > MOST_AIR_C or abs(apart[1]) > MOST_DEW_POINT_C:
        return None
    return _moved(samples, report.at, apart, weight(km))


def contradicted(
    samples: Sequence[Weather], report: Report, at_airport: Sequence[Weather]
) -> tuple[tuple[Weather, ...], float] | None:
    """What to go by when an airport is so far from our forecast for it that one of the two must be wrong.

    We can't tell which one it is, so the hotter of them stands. Gives the weather, and how many degrees the
    airport reports above our forecast. None when the two are close enough to be weather.
    """
    apart = _apart(report, at_airport)
    if apart is None or abs(apart[0]) <= MOST_AIR_C:
        return None
    return (_moved(samples, report.at, apart, 1.0) if apart[0] > 0 else tuple(samples)), apart[0]


def _apart(report: Report, at_airport: Sequence[Weather]) -> tuple[float, float, float] | None:
    """Air temperature, dew point and wind: the airport's report, less our forecast for it."""
    had = _at(at_airport, report.at)
    if had is None or not all(map(math.isfinite, had)):
        return None
    wind = 0.0 if report.wind_ms is None else report.wind_ms - had[2]
    return report.tdb_c - had[0], report.dew_point_c - had[1], wind


def _moved(
    samples: Sequence[Weather], at: datetime, apart: tuple[float, float, float], share: float
) -> tuple[Weather, ...]:
    """The forecast with this share of a difference added, less and less of it away from ``at``."""
    air, dew, wind = apart
    out = []
    for w in samples:
        k = share * fade(w.timestamp - at)
        tdb = w.tdb_c + k * air
        damp = min(tdb, dew_point_c(w.tdb_c, w.rh_pct) + k * dew)
        out.append(replace(
            w, tdb_c=tdb, dew_point_c=damp, rh_pct=_humidity(tdb, damp), wind_ms=max(0.0, w.wind_ms + k * wind)
        ))
    return tuple(out)


# --- Singapore --------------------------------------------------------------------------------------


def _sensors(now: datetime) -> tuple[Sensor, ...]:
    reply = httpx.get(SENSOR_URL, params={"api": "wbgt"}, timeout=TIMEOUT_S)
    reply.raise_for_status()
    found = []
    for record in reply.json()["data"]["records"]:
        at = datetime.fromisoformat(record["datetime"])
        for r in record["item"]["readings"]:
            try:
                value = float(r["wbgt"])
            except (TypeError, ValueError):  # a sensor that is out of order reads "NA"
                continue
            place = r["location"]
            found.append(Sensor(
                r["station"]["name"], float(place["latitude"]), float(place["longitude"]), at, value
            ))
    if not found:
        raise ValueError("no heat readings in the reply")
    return tuple(found)


def sensed(site: Site, sensors: Iterable[Sensor], now: datetime) -> Sensed | None:
    """WBGT at a site: the highest of the nearest fresh sensors."""
    near = sorted(
        ((km, s) for s in sensors
         if 10 <= s.wbgt_c <= 45 and timedelta(minutes=-30) <= now - s.at <= OLDEST_READING
         and (km := km_between(site.lat, site.lon, s.lat, s.lon)) <= SENSOR_REACH_KM),
        key=lambda x: x[0],
    )[:SENSORS_USED]
    if not near:
        return None
    km, hottest = max(near, key=lambda x: x[1].wbgt_c)
    return Sensed(hottest.wbgt_c, hottest.at, hottest.name, km, len(near))


# --- keeping the last answer ------------------------------------------------------------------------


class _Kept(Generic[T]):
    """The last good answer of one service, asked again when it is five minutes old."""

    def __init__(self, source: str, ask: Callable[[datetime], T], clock: Callable[[], datetime]) -> None:
        self._source, self._ask, self._clock = source, ask, clock
        self._lock = threading.Lock()
        self._answer: T | None = None
        self._ask_again: datetime | None = None

    def get(self) -> T | None:
        with self._lock:
            now = self._clock()
            if self._ask_again is None or now >= self._ask_again:
                started, outcome = time.perf_counter(), "network_ok"
                try:
                    self._answer = self._ask(now)
                except httpx.TimeoutException:
                    outcome = "timeout"
                except httpx.HTTPError:
                    outcome = "http_error"
                except (KeyError, TypeError, ValueError):
                    outcome = "parse_error"
                if outcome != "network_ok":
                    log.warning("weather.nearby_failed", source=self._source, reason=outcome)
                self._ask_again = now + (FRESH_FOR if outcome == "network_ok" else RETRY_AFTER)
                observe_weather_fetch(
                    site_key="live", source=self._source, outcome=outcome,
                    duration_seconds=time.perf_counter() - started,
                )
            return self._answer


class Nearby:
    """Reports and readings, shared by every site. One instance per process."""

    def __init__(
        self,
        *,
        metars: Callable[[datetime], dict[str, Report]] = _metars,
        sensors: Callable[[datetime], tuple[Sensor, ...]] = _sensors,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._clock = clock
        self._metars = _Kept("airports", metars, clock)
        self._sensors = _Kept("sensors", sensors, clock)

    def report(self, site: Site) -> tuple[Airport, Report, float] | None:
        """The nearest airport with a recent report, and how far away it is in km."""
        near = airports_near(site)
        held = self._metars.get() if near else None
        for km, airport in near:
            report = (held or {}).get(airport.code)
            if report and self._clock() - report.at <= OLDEST_REPORT:
                return airport, report, km
        return None

    def heat(self, site: Site) -> Sensed | None:
        """WBGT measured around a site. Only Singapore publishes any."""
        return sensed(site, self._sensors.get() or (), self._clock()) if site.country == "SG" else None


NEARBY = Nearby()
