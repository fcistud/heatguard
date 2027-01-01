"""Live weather: caching, honest staleness, call limits, local clocks, and a key that never leaks.

No test here touches the network. Reading the open data is tested in ``test_opendata.py``.
"""
from __future__ import annotations

import logging
import math
import threading
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx
import pytest

from heatguard.sites import get_site, load_sites
from heatguard.slots import build_slots
from heatguard.types import Site, Weather
from heatguard.weather import live, openmeteo
from heatguard.weather.live import LiveWeather, WeatherUnavailable

NOW = datetime(2026, 7, 1, 6, 0, tzinfo=timezone.utc)
SITE = Site("Al Quoz 4", 25.13456, 55.23456, 0, "Asia/Dubai", "AE")
SECRET = "not-a-real-key-123"


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kw) -> None:
        self.now += timedelta(**kw)


class Upstream:
    """Warm, dry weather for any place and day. Counts calls and can be told to fail."""

    def __init__(self) -> None:
        self.calls: list[tuple[Site, str, date, date]] = []
        self.down = False
        self.air_c = 35.0

    def __call__(self, site: Site, kind: str, first: date, last: date) -> tuple[Weather, ...]:
        self.calls.append((site, kind, first, last))
        if self.down:
            raise WeatherUnavailable("weather service replied 503")
        return tuple(Weather(t, self.air_c, 40, 3, 0, 0, 20, 1010) for t in live._clock(site.tz, first, last))


@pytest.fixture
def feed(monkeypatch):
    for name in (live.ENV_API_KEY, live.ENV_FORECAST_URL, live.ENV_ARCHIVE_URL):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(live.ENV_ENABLED, "1")
    clock, upstream = Clock(), Upstream()
    return LiveWeather(fetch=upstream, clock=clock), upstream, clock


def test_live_weather_is_off_unless_asked_for(monkeypatch):
    monkeypatch.delenv(live.ENV_ENABLED, raising=False)
    upstream = Upstream()
    sample = LiveWeather(fetch=upstream).forecast(get_site("dubai"))
    assert upstream.calls == []
    assert sample.source == "sample"
    # The committed forecast covers 20-22 June 2026 and was issued on the 21st.
    assert sample.as_of.date() == date(2026, 6, 21)
    assert sample.samples[0].timestamp.date() == date(2026, 6, 20)


def test_a_forecast_is_reused_for_an_hour_then_refreshed(feed):
    weather, upstream, clock = feed
    assert weather.forecast(SITE).source == "live"
    clock.advance(minutes=59)
    assert weather.forecast(SITE).as_of == NOW
    assert len(upstream.calls) == 1
    clock.advance(minutes=1)
    assert weather.forecast(SITE).as_of == clock.now
    assert len(upstream.calls) == 2


def test_an_old_forecast_is_labelled_and_then_refused(feed):
    weather, upstream, clock = feed
    weather.forecast(SITE)
    upstream.down = True
    clock.advance(hours=5)
    old = weather.forecast(SITE)
    assert (old.source, old.as_of) == ("stale", NOW)
    clock.advance(hours=19)
    with pytest.raises(WeatherUnavailable, match="No forecast is available"):
        weather.forecast(SITE)


def test_a_failing_provider_is_not_hammered(feed):
    weather, upstream, clock = feed
    upstream.down = True
    for _ in range(5):
        with pytest.raises(WeatherUnavailable):
            weather.forecast(SITE)
    assert len(upstream.calls) == 1
    clock.advance(minutes=1)
    upstream.down = False
    assert weather.forecast(SITE).source == "live"


def test_a_burst_of_requests_makes_one_call(monkeypatch):
    monkeypatch.setenv(live.ENV_ENABLED, "1")
    upstream, gate = Upstream(), threading.Event()

    def slow(*question):
        gate.wait(2)
        return upstream(*question)

    weather = LiveWeather(fetch=slow, clock=Clock())
    threads = [threading.Thread(target=weather.forecast, args=(SITE,)) for _ in range(8)]
    [t.start() for t in threads]
    gate.set()
    [t.join(5) for t in threads]
    assert len(upstream.calls) == 1


def test_only_a_rounded_position_leaves_the_process(feed):
    weather, upstream, _ = feed
    weather.forecast(SITE)
    asked_for = upstream.calls[0][0]
    assert (asked_for.lat, asked_for.lon, asked_for.name) == (25.13, 55.23, "")


def test_a_forecast_starts_the_day_before_on_the_sites_own_clock(feed):
    weather, upstream, clock = feed
    clock.now = datetime(2026, 7, 1, 21, 0, tzinfo=timezone.utc)  # already 2 July in Dubai
    got = weather.forecast(SITE)
    assert upstream.calls[0][2:] == (date(2026, 7, 1), date(2026, 7, 6))
    assert got.today == date(2026, 7, 2)
    assert got.samples[0].timestamp.date() == date(2026, 7, 1), "a night shift from yesterday may still be on"


def test_calls_are_capped_per_hour(feed, monkeypatch):
    weather, upstream, clock = feed
    monkeypatch.setattr(live, "MAX_CALLS_PER_HOUR", 3)
    places = [replace(SITE, lat=25 + i / 10) for i in range(5)]
    outcomes = []
    for place in places:
        try:
            outcomes.append(weather.forecast(place).source)
        except WeatherUnavailable:
            outcomes.append("refused")
    assert outcomes == ["live"] * 3 + ["refused"] * 2
    clock.advance(hours=1)
    assert weather.forecast(places[4]).source == "live"


def test_memory_is_bounded(feed, monkeypatch):
    weather, _, _ = feed
    monkeypatch.setattr(live, "MAX_PLACES", 3)
    for i in range(6):
        weather.forecast(replace(SITE, lat=25 + i / 10))
    assert len(weather._forecasts) == 3


# --- the committed samples ------------------------------------------------------


def test_a_country_can_be_left_on_the_samples(feed, monkeypatch):
    weather, upstream, _ = feed
    monkeypatch.setenv(live.ENV_SAMPLE_IN, "sa, OM")
    riyadh = get_site("riyadh")
    assert weather.forecast(riyadh).source == "sample"
    for summer in (weather.last_summer(riyadh), weather.past(riyadh, date(2026, 6, 1), date(2026, 6, 9))):
        assert summer.samples[0].timestamp.date() == date(2024, 6, 1)
    with pytest.raises(WeatherUnavailable, match="no sample forecast"):
        weather.forecast(replace(SITE, lat=23.6, lon=58.4, country="OM"))
    assert upstream.calls == []
    assert weather.forecast(get_site("dubai")).source == "live"


def test_a_site_named_after_a_city_does_not_get_that_citys_weather(monkeypatch):
    monkeypatch.delenv(live.ENV_ENABLED, raising=False)
    impostor = Site("Dubai", 24.2, 54.0, 0, "Asia/Dubai", "AE")
    for call in (LiveWeather().forecast, LiveWeather().last_summer):
        with pytest.raises(WeatherUnavailable):
            call(impostor)


@pytest.mark.parametrize("name", ["../../etc/passwd", "*", "dubai_2025", "موقع", ""])
def test_a_site_name_never_reaches_the_file_system(monkeypatch, name):
    monkeypatch.delenv(live.ENV_ENABLED, raising=False)
    with pytest.raises(WeatherUnavailable):
        LiveWeather().forecast(replace(SITE, name=name))


def test_every_sample_city_has_a_past_summer_offline(monkeypatch):
    monkeypatch.delenv(live.ENV_ENABLED, raising=False)
    for site in load_sites().values():
        summer = LiveWeather().last_summer(site)
        assert summer.source == "archive"
        assert len(summer.samples) >= 24 * 100
        assert summer.samples[0].timestamp.month in (5, 6)


def test_days_gone_by_are_fetched_in_whole_months_and_kept(feed):
    weather, upstream, _ = feed
    for _ in range(2):
        assert weather.past(SITE, date(2026, 3, 9), date(2026, 4, 2)).source == "archive"
    weather.past(SITE, date(2026, 6, 20), date(2026, 7, 1))  # and never past today
    assert [c[1:] for c in upstream.calls] == [
        ("archive", date(2026, 3, 1), date(2026, 4, 30)), ("archive", date(2026, 6, 1), date(2026, 7, 1)),
    ]
    upstream.down = True
    with pytest.raises(WeatherUnavailable, match="2021-07-01 to 2021-07-09. Our records begin in 2023"):
        weather.past(SITE, date(2021, 7, 1), date(2021, 7, 9))


def test_days_gone_by_come_from_the_committed_summer_when_live_weather_is_off(monkeypatch):
    monkeypatch.delenv(live.ENV_ENABLED, raising=False)
    found = LiveWeather().past(get_site("dubai"), date(2026, 3, 9), date(2026, 4, 2))
    assert found.samples[0].timestamp.date() == date(2025, 5, 1)


def test_last_summer_means_the_last_complete_one():
    assert live.last_summer_window(date(2026, 12, 22)) == (date(2026, 5, 1), date(2026, 9, 30))
    assert live.last_summer_window(date(2026, 7, 1)) == (date(2025, 5, 1), date(2025, 9, 30))
    # Reanalysis arrives about five days late, so 30 September needs a few days.
    assert live.last_summer_window(date(2026, 10, 3))[0].year == 2025
    assert live.last_summer_window(date(2026, 10, 7))[0].year == 2026


def test_past_weather_is_fetched_once_and_falls_back_to_the_committed_summer(feed):
    weather, upstream, _ = feed
    weather.last_summer(SITE)
    weather.last_summer(SITE)
    assert [c[1:] for c in upstream.calls] == [("archive", date(2025, 5, 1), date(2025, 9, 30))]
    upstream.down = True
    assert weather.last_summer(get_site("riyadh")).samples[0].timestamp.year == 2024
    with pytest.raises(WeatherUnavailable, match="Past weather is not available"):
        weather.last_summer(replace(SITE, lat=22.0))


def test_a_blank_forecast_is_an_outage(feed):
    weather, upstream, clock = feed
    weather.forecast(SITE)
    upstream.air_c = math.nan
    clock.advance(hours=2)
    assert weather.forecast(SITE).source == "stale"


# --- the site's own clock ---------------------------------------------------------


@pytest.mark.parametrize("tz, first, hours, what", [
    ("Asia/Dubai", date(2026, 7, 1), 72, "nothing odd"),
    ("America/Los_Angeles", date(2027, 3, 13), 72, "clocks go forward on the 14th"),
    ("America/Los_Angeles", date(2026, 10, 31), 72, "clocks go back on the 1st"),
    ("Africa/Cairo", date(2027, 4, 29), 72, "clocks go forward at midnight"),
    ("Asia/Kolkata", date(2026, 7, 1), 73, "half an hour off"),
    ("Asia/Kathmandu", date(2026, 7, 1), 73, "a quarter of an hour off"),
])
def test_every_day_has_48_half_hours_whatever_the_clocks_do(tz, first, hours, what):
    stamps = live._clock(tz, first, first + timedelta(days=2))
    assert len(stamps) == hours, what
    rows = [Weather(t, 30, 40, 3, 0, 0, 20, 1010) for t in stamps]
    starts = build_slots(rows, Site("", 30.0, 31.0, 0, tz, "ZZ")).starts
    for day in (first, first + timedelta(days=1)):
        assert [(s.hour, s.minute) for s in starts if s.date() == day] == [
            (i // 2, 30 * (i % 2)) for i in range(48)
        ]


def test_the_weather_follows_the_sun_when_the_clocks_change(monkeypatch):
    """Noon by the clock is an hour earlier in the day after the clocks go forward."""
    monkeypatch.setattr(live, "_service", lambda kind: None)
    monkeypatch.setattr(live, "_from_open_data", lambda site, kind, hours: [
        Weather(datetime.fromtimestamp(h * 3600, timezone.utc), h % 24, 40, 3, 0, 0, 20, 1010) for h in hours
    ])
    fresno = Site("", 36.7, -119.8, 0, "America/Los_Angeles", "ZZ")
    rows = live.fetch(fresno, "forecast", date(2027, 3, 13), date(2027, 3, 14))
    at_noon = [w.tdb_c for w in rows if w.timestamp.hour == 12]  # the hour of the day in UTC
    assert at_noon == [20, 19]
    assert rows[0].timestamp.tzinfo == ZoneInfo("America/Los_Angeles")


# --- the paid service, if there is one --------------------------------------------


def _reply(first: str, last: str) -> dict:
    """What Open-Meteo sends for these days, with the hour of the day as the temperature."""
    days = (date.fromisoformat(last) - date.fromisoformat(first)).days + 1
    start = datetime.fromisoformat(first)
    times = [f"{start + timedelta(hours=i):%Y-%m-%dT%H:%M}" for i in range(24 * days)]
    hourly = {name: [i % 24 for i in range(24 * days)] for name in openmeteo.HOURLY_VARS}
    return {"utc_offset_seconds": 0, "hourly": {"time": times, **hourly}}


@pytest.fixture
def service(feed, monkeypatch):
    """Calls to the paid service, and whether the open data was used after all."""
    asked: list[tuple[str, dict]] = []

    def http_get(url, params):
        asked.append((url, params))
        if isinstance(service.reply, Exception):
            raise service.reply
        return service.reply or _reply(params["start_date"], params["end_date"])

    service.reply = None
    monkeypatch.setattr(live, "_http_get", http_get)
    monkeypatch.setattr(live, "_from_open_data", lambda site, kind, hours: [
        Weather(datetime.fromtimestamp(h * 3600, timezone.utc), 99, 40, 3, 0, 0, 20, 1010) for h in hours
    ])
    monkeypatch.setenv(live.ENV_API_KEY, SECRET)
    return service, asked


DAY = date(2026, 7, 1)


def test_without_a_key_only_the_open_data_is_used(service, monkeypatch):
    _, asked = service
    monkeypatch.delenv(live.ENV_API_KEY)
    assert live.fetch(SITE, "forecast", DAY, DAY)[0].tdb_c == 99
    assert asked == []


def test_with_a_key_the_paid_service_is_asked_first(service):
    _, asked = service
    rows = live.fetch(SITE, "forecast", DAY, DAY)
    live.fetch(SITE, "archive", DAY, DAY)
    assert [url for url, _ in asked] == [
        "https://customer-api.open-meteo.com/v1/forecast",
        "https://customer-archive-api.open-meteo.com/v1/archive",
    ]
    params = asked[0][1]
    assert (params["apikey"], params["models"]) == (SECRET, "ecmwf_ifs")
    assert (params["start_date"], params["end_date"]) == ("2026-06-30", "2026-07-01")
    # Midnight in Dubai is 20:00 UTC the day before.
    assert (rows[0].timestamp.isoformat(), rows[0].tdb_c) == ("2026-07-01T00:00:00+04:00", 20)
    assert len(rows) == 24


@pytest.mark.parametrize("reply", [
    WeatherUnavailable("weather service replied 503"), {"error": True}, {"hourly": {}},
    {"hourly": {"time": []}}, _reply("2026-06-30", "2026-06-30"),
], ids=["down", "error", "empty", "no hours", "half the hours"])
def test_when_the_paid_service_fails_the_open_data_steps_in(service, reply):
    fake, asked = service
    fake.reply = reply
    assert live.fetch(SITE, "forecast", DAY, DAY)[0].tdb_c == 99
    assert len(asked) == 1


def test_missing_values_are_never_read_as_cool_weather(service):
    fake, _ = service
    fake.reply = _reply("2026-06-30", "2026-07-01")
    fake.reply["hourly"]["temperature_2m"][25] = None
    assert math.isnan(live.fetch(SITE, "forecast", DAY, DAY)[5].tdb_c)


def test_our_own_copy_of_the_service_needs_no_key(service, monkeypatch):
    _, asked = service
    monkeypatch.delenv(live.ENV_API_KEY)
    monkeypatch.setenv(live.ENV_FORECAST_URL, "https://weather.internal/v1/forecast")
    live.fetch(SITE, "forecast", DAY, DAY)
    assert asked[0][0] == "https://weather.internal/v1/forecast" and "apikey" not in asked[0][1]


@pytest.mark.parametrize("failure", ["status", "timeout", "not_json"])
def test_the_key_never_reaches_an_error_a_log_or_a_trace(monkeypatch, caplog, capsys, failure):
    """The provider wants the key in the URL, which HTTP clients love to print."""
    from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["apikey"] == SECRET
        if failure == "timeout":
            raise httpx.ConnectTimeout("timed out", request=request)
        if failure == "not_json":
            return httpx.Response(200, text="<html>")
        return httpx.Response(401, json={"reason": "bad key"})

    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    client = httpx.Client(transport=httpx.MockTransport(handler))
    HTTPXClientInstrumentor.instrument_client(client, tracer_provider=provider)
    monkeypatch.setattr(httpx, "get", lambda url, **kw: client.get(url, **kw))
    monkeypatch.setenv(live.ENV_ENABLED, "1")
    monkeypatch.setenv(live.ENV_API_KEY, SECRET)

    def no_open_data(site, kind, hours):
        raise WeatherUnavailable("open data replied 503")

    monkeypatch.setattr(live, "_from_open_data", no_open_data)
    with caplog.at_level(logging.DEBUG), pytest.raises(WeatherUnavailable) as caught:
        LiveWeather(clock=Clock()).forecast(SITE)

    chain, seen = caught.value, ""
    while chain is not None:
        seen += repr(chain)
        chain = chain.__cause__ or (None if chain.__suppress_context__ else chain.__context__)
    captured = capsys.readouterr()
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("heatguard")]
    everything = seen + captured.out + captured.err + repr(ours)
    everything += repr([dict(s.attributes) for s in exporter.get_finished_spans()])
    assert SECRET not in everything
    assert "customer-api" not in everything


def test_the_http_client_does_not_log_addresses():
    """httpx logs every URL at INFO. Our logging set-up must keep that off."""
    from heatguard.observability import configure_logging

    configure_logging()
    client_log = logging.getLogger("httpx")
    assert not client_log.isEnabledFor(logging.INFO) and not client_log.propagate


def test_live_calls_are_counted_without_naming_the_site(feed):
    from heatguard.observability.metrics import render_prometheus

    weather, upstream, clock = feed
    weather.forecast(SITE)
    upstream.down = True
    clock.advance(hours=2)
    weather.forecast(SITE)
    text = render_prometheus()
    text = text.decode() if isinstance(text, bytes) else text
    lines = [x for x in text.splitlines() if x.startswith("heatguard_weather_fetch_total{")]
    live_lines = [x for x in lines if 'site_key="live"' in x]
    assert any('outcome="network_ok"' in x for x in live_lines)
    assert not any("quoz" in x.lower() for x in lines)
