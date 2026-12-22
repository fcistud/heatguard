"""Live weather: caching, honest staleness, call limits, and a key that never leaks.

No test here touches the network. The upstream is a stand-in that returns a real
committed payload, so parsing is exercised for real.
"""
from __future__ import annotations

import json
import logging
import math
import threading
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest

from heatguard._paths import CACHE_DIR
from heatguard.sites import get_site, load_sites
from heatguard.types import Site
from heatguard.weather import live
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
    """Counts calls and can be told to fail."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.down = False
        self.payload = json.loads((CACHE_DIR / "dubai_forecast_2d_past1d.json").read_text())

    def __call__(self, url: str, params: dict) -> dict:
        self.calls.append((url, params))
        if self.down:
            raise WeatherUnavailable("weather service replied 503")
        return self.payload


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

    def slow(url, params):
        gate.wait(2)
        return upstream(url, params)

    weather = LiveWeather(fetch=slow, clock=Clock())
    threads = [threading.Thread(target=weather.forecast, args=(SITE,)) for _ in range(8)]
    [t.start() for t in threads]
    gate.set()
    [t.join(5) for t in threads]
    assert len(upstream.calls) == 1


def test_only_a_rounded_position_leaves_the_process(feed):
    weather, upstream, _ = feed
    weather.forecast(SITE)
    _, params = upstream.calls[0]
    assert (params["latitude"], params["longitude"]) == (25.13, 55.23)
    assert "Al Quoz" not in json.dumps(params)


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
    assert len(upstream.calls) == 1
    assert upstream.calls[0][1]["start_date"] == "2025-05-01"
    upstream.down = True
    assert weather.last_summer(get_site("riyadh")).samples[0].timestamp.year == 2024
    with pytest.raises(WeatherUnavailable, match="Past weather is not available"):
        weather.last_summer(replace(SITE, lat=22.0))


def test_missing_values_are_never_read_as_cool_weather(feed):
    weather, upstream, _ = feed
    upstream.payload["hourly"]["temperature_2m"][5] = None
    assert math.isnan(weather.forecast(SITE).samples[5].tdb_c)


@pytest.mark.parametrize("payload", [{}, {"hourly": {}}, {"hourly": {"time": []}}, {"error": True}])
def test_an_unreadable_reply_is_an_outage_not_a_crash(feed, payload):
    weather, upstream, _ = feed
    upstream.payload = payload
    with pytest.raises(WeatherUnavailable):
        weather.forecast(SITE)


# --- the commercial key ----------------------------------------------------------


def test_a_key_moves_calls_to_the_customer_hosts(feed, monkeypatch):
    weather, upstream, clock = feed
    weather.forecast(SITE)
    assert upstream.calls[0][0] == "https://api.open-meteo.com/v1/forecast"
    assert "apikey" not in upstream.calls[0][1]
    monkeypatch.setenv(live.ENV_API_KEY, SECRET)
    clock.advance(hours=1)
    weather.forecast(SITE)
    weather.last_summer(SITE)
    (url, params), (archive_url, _) = upstream.calls[1:]
    assert url == "https://customer-api.open-meteo.com/v1/forecast"
    assert archive_url == "https://customer-archive-api.open-meteo.com/v1/archive"
    assert params["apikey"] == SECRET


def test_hosts_can_be_overridden(feed, monkeypatch):
    weather, upstream, _ = feed
    monkeypatch.setenv(live.ENV_FORECAST_URL, "https://weather.internal/v1/forecast")
    weather.forecast(SITE)
    assert upstream.calls[0][0] == "https://weather.internal/v1/forecast"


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


def test_free_tier_reminder(monkeypatch, capsys):
    from heatguard.observability import configure_logging

    configure_logging()
    monkeypatch.setenv(live.ENV_ENABLED, "1")
    monkeypatch.delenv(live.ENV_API_KEY, raising=False)
    live.log_licence_reminder()
    assert "non-commercial" in capsys.readouterr().err
    monkeypatch.setenv(live.ENV_API_KEY, SECRET)
    live.log_licence_reminder()
    out = capsys.readouterr()
    assert "non-commercial" not in out.err + out.out and SECRET not in out.err + out.out
