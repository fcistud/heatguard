"""Open-Meteo's open data: the coming days and past summers of any place, read straight from Amazon.

These are the files that Open-Meteo's own service runs on. Each holds three weeks of one variable for
the whole world, and we read the few kilobytes that belong to one place. The model is ECMWF's, on a
9 km grid. It is the one our plans were tested on (``scripts/instrument_check.py``), and the numbers
match the service's own replies.

**Licence.** The data is CC BY 4.0, which allows commercial use: name Open-Meteo wherever it is shown.
``omfiles``, which reads the format, is GPL-2.0. Running it on our own server is fine. Don't put it
inside software that is handed to a customer.
"""
from __future__ import annotations

import math
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, NamedTuple, TypeVar

import httpx
import numpy as np
from opentelemetry.instrumentation.utils import suppress_http_instrumentation

from ..types import Weather

BUCKET = "https://openmeteo.s3.amazonaws.com"
MODEL = "data/ecmwf_ifs"
VARIABLES = (
    "temperature_2m", "dew_point_2m", "wind_u_component_10m", "wind_v_component_10m",
    "shortwave_radiation", "direct_radiation", "pressure_msl",
)
FILE_HOURS = 504  # three weeks, counted from 1 January 1970
SEA = -999.0
WORKERS = 16
TRIES, PAUSE_S = 3, 0.5
REQUEST_LIMIT_S = 5.0
TIME_LIMIT_S = 20.0  # a forecast takes about one second and a whole summer about two
T = TypeVar("T")

# --- the model's grid ------------------------------------------------------------------------------
# 2,560 rings of latitude. The ring next to each pole has 20 points, and each ring towards the
# equator has four more.

HALF = 1280
RING_DEG = 180 / (2 * HALF + 0.5)
POINTS = 4 * HALF * (HALF + 9)


def ring(y: int) -> tuple[float, int, int]:
    """Latitude of ring ``y`` counted from the north, its number of points, and its first index."""
    below = 2 * HALF - y
    count = 20 + 4 * min(y, below - 1)
    first = 2 * y * (y + 9) if y < HALF else POINTS - 2 * below * (below + 9)
    return (HALF - y - 0.5) * RING_DEG, count, first


def squares_near(lat: float, lon: float) -> list[tuple[int, float, float]]:
    """Index, latitude and longitude of the grid points around a place, nearest first."""
    middle, found = round(HALF - 0.5 - lat / RING_DEG), []
    for y in range(max(middle - 2, 0), min(middle + 3, 2 * HALF)):
        ring_lat, count, first = ring(y)
        nearest = round(lon / 360 * count)
        for x in range(nearest - 2, nearest + 3):
            ring_lon = x * 360 / count
            away = math.hypot(ring_lat - lat, (ring_lon - lon) * math.cos(math.radians(lat)))
            found.append((away, first + x % count, ring_lat, ring_lon))
    return [point for _, *point in sorted(found)]


class Square(NamedTuple):
    index: int
    lat: float
    lon: float
    height_m: float


@lru_cache(maxsize=4096)
def nearest_land(lat: float, lon: float) -> Square:
    """The nearest of the nine squares around a place that is on land. Out at sea, the nearest."""
    near = squares_near(lat, lon)[:9]

    def first_on_land(heights: Any) -> Square:
        for index, *at in near:
            height = float(np.asarray(heights[0, index:index + 1])[0])
            if height > SEA:
                return Square(index, *at, height)
        return Square(*near[0], 0.0)

    return _from_file(f"{MODEL}/static/HSURF", first_on_land)


# --- reading ---------------------------------------------------------------------------------------


@lru_cache(maxsize=1)
def _client() -> httpx.Client:
    return httpx.Client(base_url=BUCKET, timeout=REQUEST_LIMIT_S)


def _ask(method: str, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    with suppress_http_instrumentation():  # a plan takes about 70 small requests
        return _client().request(method, path, headers=headers).raise_for_status()


class _Remote:
    """The two calls that ``omfiles`` needs to pick a few kilobytes out of a very large file."""

    def __init__(self) -> None:
        self.version = ""

    def size(self, path: str) -> int:
        reply = _ask("HEAD", path)
        self.version = reply.headers["ETag"]
        return int(reply.headers["Content-Length"])

    def cat_file(self, path: str, start: int, end: int) -> bytes:
        # The newest files are replaced four times a day. Never mix two versions of one.
        only = {"Range": f"bytes={start}-{end - 1}", "If-Match": self.version}
        return _ask("GET", path, only).content


def _from_file(path: str, pick: Callable[[Any], T]) -> T:
    """What ``pick`` takes from one file. Tried again if the line drops or the file was just replaced."""
    from omfiles import OmFileReader

    tries = 0
    while True:
        try:
            file = OmFileReader.from_fsspec(_Remote(), f"/{path}.om")
            try:
                return pick(file)
            finally:
                file.close()
        except (httpx.HTTPError, RuntimeError):  # omfiles reports some dropped lines in its own words
            tries += 1
            if tries == TRIES:
                raise
            time.sleep(PAUSE_S)


def read(path: str, squares: Sequence[int]) -> np.ndarray:
    """Every time step of one file, a row per square."""
    return _from_file(path, lambda file: np.array([np.asarray(file[0, s, :], float) for s in squares]))


def series(
    squares: Sequence[int], hours: Sequence[int], pool: ThreadPoolExecutor, timeout: float | None = None
) -> np.ndarray:
    """``VARIABLES`` by square and hour. Hours are counted from 1 January 1970, and may lie ahead."""
    file, step = np.divmod(np.asarray(hours), FILE_HOURS)
    files, at = np.unique(file, return_inverse=True)
    names = [f"{MODEL}/{v}/chunk_{f}" for v in VARIABLES for f in files]
    parts = np.array(list(pool.map(lambda name: read(name, squares), names, timeout=timeout)))
    parts = parts.reshape(len(VARIABLES), len(files), len(squares), FILE_HOURS)
    return np.moveaxis(parts[:, at, :, step], 0, -1)


def as_the_service_gives_it(raw: np.ndarray, height_m: float) -> np.ndarray:
    """Air temperature, humidity, wind, sunlight, direct sunlight and pressure from ``VARIABLES``.

    Worked out and rounded as Open-Meteo's service does it.
    """
    air, dew, u, v, sun, beam, sea_level_pa = raw
    share = np.exp(17.625 * dew / (dew + 243.04) - 17.625 * air / (air + 243.04))
    drop = 0.0065 * height_m
    pressure = sea_level_pa / 100 * (1 - drop / (air + drop + 273.15)) ** 5.257
    columns = (air, np.minimum(100 * share, 100), np.hypot(u, v), sun, beam, pressure)
    return np.array([np.round(c, d) for c, d in zip(columns, (1, 0, 2, 0, 0, 1))])


def last_run() -> datetime:
    """When the newest forecast in the files was started. It is published about six hours later."""
    about = _ask("GET", f"/{MODEL}/static/meta.json").json()
    return datetime.fromtimestamp(about["last_run_initialisation_time"], timezone.utc)


def hourly(lat: float, lon: float, hours: Sequence[int]) -> list[Weather]:
    """The weather at a place, stamped in UTC as Open-Meteo stamps it.

    Values that are missing stay blank (NaN), except wind and pressure, which a plan can do without.
    """
    square = nearest_land(lat, lon)
    pool = ThreadPoolExecutor(WORKERS)
    try:
        raw = series([square.index], hours, pool, TIME_LIMIT_S)[:, 0]
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    air, humidity, wind, sun, beam, pressure = as_the_service_gives_it(raw, square.height_m)
    columns = (
        air, humidity, np.nan_to_num(wind, nan=0.0), sun, beam, np.nan_to_num(raw[1], nan=0.0),
        np.nan_to_num(pressure, nan=1013.0),
    )
    return [
        Weather(datetime.fromtimestamp(hour * 3600, timezone.utc), *values)
        for hour, *values in zip(hours, *(c.tolist() for c in columns))
    ]
