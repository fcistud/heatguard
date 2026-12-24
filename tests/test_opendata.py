"""Reading Open-Meteo's open data, without the network.

A stand-in for the bucket serves small files in the real format, so everything but the line is real.
"""
from __future__ import annotations

import json
import math
import sys
import time
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np
import pytest
from omfiles import OmFileWriter

from heatguard.types import Site
from heatguard.weather import live, opendata
from heatguard.weather.live import WeatherUnavailable

NOW = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
FIRST_FILE = int(NOW.timestamp()) // 3600 // opendata.FILE_HOURS
SITE = Site("Yard", 1.29, 103.64, 0, "Asia/Singapore", "ZZ")
ORDINARY = {
    "temperature_2m": 30.0, "dew_point_2m": 24.0, "wind_u_component_10m": 3.0, "wind_v_component_10m": -4.0,
    "shortwave_radiation": 500.0, "direct_radiation": 300.0, "pressure_msl": 101_000.0,
}


class Bucket:
    """Files by path, with a version each, in place of Amazon."""

    def __init__(self, tmp_path) -> None:
        self.folder, self.files, self.versions, self.log = tmp_path, {}, {}, []
        self.before_get = lambda path: None  # a chance to replace a file, fail or dawdle
        self.put(f"/{opendata.MODEL}/static/meta.json", json.dumps(
            {"last_run_initialisation_time": int((NOW - timedelta(hours=8)).timestamp())}
        ).encode())
        self.heights([5.0] * 9)
        for number in (-1, 0, 1):  # today in Singapore can begin in the file before
            name = FIRST_FILE + number
            hour = np.arange(opendata.FILE_HOURS) + number * opendata.FILE_HOURS
            for variable, value in ORDINARY.items():
                series = np.full(opendata.FILE_HOURS, value)
                if variable == "temperature_2m":
                    series = hour / 10 - 40  # so that every hour can be told from the others
                self.values(variable, name, series)

    def put(self, path: str, body: bytes) -> None:
        self.files[path], self.versions[path] = body, self.versions.get(path, 0) + 1

    def _om(self, path: str, data: np.ndarray, chunks: list[int]) -> None:
        file = self.folder / "one.om"
        writer = OmFileWriter(str(file))
        writer.close(writer.write_array(data.astype(np.float32), chunks=chunks, scale_factor=100))
        self.put(path, file.read_bytes())

    def heights(self, metres: list[float]) -> None:
        self._om(f"/{opendata.MODEL}/static/HSURF.om", np.array([metres]), [1, 9])

    def values(self, variable: str, name: int, series: np.ndarray) -> None:
        """One variable for nine squares: the same series, a degree or so higher in each next square."""
        data = series[None, None, :] + np.arange(9)[None, :, None]
        self._om(f"/{opendata.MODEL}/{variable}/chunk_{name}.om", data, [1, 3, 168])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.log.append((request.method, path))
        if request.method == "GET":
            self.before_get(path)
        if path not in self.files:
            return httpx.Response(404)
        body, version = self.files[path], f'"{self.versions[path]}"'
        if request.method == "HEAD":
            return httpx.Response(200, headers={"Content-Length": str(len(body)), "ETag": version})
        if request.headers.get("If-Match", version) != version:
            return httpx.Response(412)
        if "Range" in request.headers:
            start, end = map(int, request.headers["Range"].removeprefix("bytes=").split("-"))
            body = body[start:end + 1]
        return httpx.Response(200, content=body)


@pytest.fixture
def bucket(tmp_path, monkeypatch):
    for name in (live.ENV_API_KEY, live.ENV_FORECAST_URL, live.ENV_ARCHIVE_URL):
        monkeypatch.delenv(name, raising=False)
    fake = Bucket(tmp_path)
    client = httpx.Client(base_url=opendata.BUCKET, transport=httpx.MockTransport(fake))
    monkeypatch.setattr(opendata, "_client", lambda: client)
    monkeypatch.setattr(opendata, "squares_near", lambda lat, lon: [[i, lat + i / 10, lon] for i in range(9)])
    monkeypatch.setattr(opendata, "PAUSE_S", 0)
    opendata.nearest_land.cache_clear()
    yield fake
    opendata.nearest_land.cache_clear()


def _hours(count: int, first: int = 0) -> list[int]:
    return [FIRST_FILE * opendata.FILE_HOURS + first + i for i in range(count)]


# --- where ------------------------------------------------------------------------------------------


def test_the_grid_is_numbered_as_in_the_files():
    at = 0
    for y in range(2 * opendata.HALF):
        _, count, first = opendata.ring(y)
        assert first == at
        at += count
    assert at == opendata.POINTS == 6_599_680


@pytest.mark.parametrize("lat, lon", [(90, 0), (-90, 0), (0, 180), (0, -180), (1.29, 103.64), (-54.8, -68.3)])
def test_every_place_on_earth_has_squares_around_it(lat, lon):
    index, at_lat, at_lon = opendata.squares_near(lat, lon)[0]
    assert 0 <= index < opendata.POINTS
    assert abs(at_lat - lat) < 0.08 and (abs(lat) == 90 or abs(at_lon - lon) < 0.15)


def test_a_site_on_the_coast_gets_the_nearest_land(bucket):
    bucket.heights([opendata.SEA, opendata.SEA, 12.0, 5.0, 5, 5, 5, 5, 5])
    assert opendata.nearest_land(1.29, 103.64) == (2, 1.49, 103.64, 12.0)


def test_a_platform_at_sea_gets_the_nearest_square(bucket):
    bucket.heights([opendata.SEA] * 9)
    assert opendata.nearest_land(57.5, 1.5) == (0, 57.5, 1.5, 0.0)


# --- what -------------------------------------------------------------------------------------------


def test_every_hour_is_read_from_its_own_place_in_the_files(bucket):
    hours = _hours(48, first=opendata.FILE_HOURS - 24)  # the last day of one file, the first of the next
    got = opendata.hourly(1.29, 103.64, hours)
    assert [w.timestamp.timestamp() / 3600 for w in got] == hours
    assert [w.tdb_c for w in got] == pytest.approx([(480 + i) / 10 - 40 for i in range(48)])


def test_weather_is_worked_out_and_rounded_as_the_service_does_it():
    raw = np.array([[40.04], [20.0], [3.0], [-4.0], [700.4], [500.6], [100_500.0]])
    assert opendata.as_the_service_gives_it(raw, 0.0)[:, 0] == pytest.approx([40.0, 32, 5.0, 700, 501, 1005.0])
    assert opendata.as_the_service_gives_it(raw, 100.0)[-1, 0] == pytest.approx(994.1, abs=0.1)


def test_blank_values_stay_blank_where_a_plan_needs_them(bucket):
    for variable in ORDINARY:
        bucket.values(variable, FIRST_FILE, np.where(np.arange(504) == 3, np.nan, ORDINARY[variable]))
    before, blank = opendata.hourly(1.29, 103.64, _hours(4))[2:]
    assert all(math.isnan(x) for x in (blank.tdb_c, blank.rh_pct, blank.shortwave_wm2, blank.direct_wm2))
    assert (blank.wind_ms, blank.pressure_hpa) == (0.0, 1013.0)
    assert (before.tdb_c, before.wind_ms) == (30.0, 5.0)


# --- when things go wrong ---------------------------------------------------------------------------


def test_a_file_replaced_while_we_read_it_is_read_again(bucket):
    path = f"/{opendata.MODEL}/temperature_2m/chunk_{FIRST_FILE}.om"
    reads = []

    def replace_it(asked):
        if asked == path:
            reads.append(asked)
            if len(reads) == 2:
                bucket.values("temperature_2m", FIRST_FILE, np.full(504, 41.0))

    bucket.before_get = replace_it
    assert {w.tdb_c for w in opendata.hourly(1.29, 103.64, _hours(24))} == {41.0}  # all of it from the new one


def _outage():
    with pytest.raises(WeatherUnavailable) as caught:
        live.fetch(SITE, "forecast", NOW.date(), NOW.date())
    return caught.value


def test_a_missing_file_is_an_outage(bucket):
    del bucket.files[f"/{opendata.MODEL}/direct_radiation/chunk_{FIRST_FILE}.om"]
    for name in (FIRST_FILE - 1, FIRST_FILE + 1):
        bucket.files.pop(f"/{opendata.MODEL}/direct_radiation/chunk_{name}.om", None)
    assert (str(_outage()), _outage().outcome) == ("open data replied 404", "http_error")


def test_a_dropped_line_is_tried_again_and_then_an_outage(bucket):
    failures = []

    def drop(path):
        if "dew_point" in path and len(failures) < bucket.drops:
            failures.append(path)
            raise httpx.ReadError("connection reset")

    bucket.before_get, bucket.drops = drop, 2
    assert len(live.fetch(SITE, "forecast", NOW.date(), NOW.date())) == 24
    failures.clear()
    bucket.drops = 99
    assert _outage().outcome == "http_error"


def test_a_file_we_cannot_make_sense_of_is_an_outage(bucket):
    for name in (FIRST_FILE - 1, FIRST_FILE, FIRST_FILE + 1):
        bucket.put(f"/{opendata.MODEL}/temperature_2m/chunk_{name}.om", b"not a weather file" * 20)
    assert "open data" in str(_outage())
    bucket.put(f"/{opendata.MODEL}/static/meta.json", b"{}")
    assert _outage().outcome == "parse_error"


def test_a_plan_does_not_wait_for_ever(bucket, monkeypatch):
    monkeypatch.setattr(opendata, "TIME_LIMIT_S", 0.2)
    bucket.before_get = lambda path: time.sleep(1) if "pressure" in path else None
    start = time.monotonic()
    assert _outage().outcome == "timeout"
    assert time.monotonic() - start < 0.9


def test_a_forecast_that_stopped_being_updated_is_not_used(bucket):
    old = int((NOW - timedelta(hours=25)).timestamp())
    bucket.put(f"/{opendata.MODEL}/static/meta.json", json.dumps({"last_run_initialisation_time": old}).encode())
    assert str(_outage()) == "the open data has no recent forecast"
    # Past summers don't depend on it.
    assert len(live.fetch(SITE, "archive", NOW.date(), NOW.date())) == 24


def test_a_server_without_the_reader_reports_an_outage(bucket, monkeypatch):
    monkeypatch.setitem(sys.modules, "omfiles", None)
    assert "ModuleNotFoundError" in str(_outage())


def test_a_plan_leaves_no_trace_of_which_square_was_read(bucket):
    """Requests carry a byte range and nothing else about the site."""
    opendata.hourly(1.29, 103.64, _hours(24))
    assert {path for _, path in bucket.log} == {
        f"/{opendata.MODEL}/static/HSURF.om",
        *(f"/{opendata.MODEL}/{v}/chunk_{FIRST_FILE}.om" for v in ORDINARY),
    }
