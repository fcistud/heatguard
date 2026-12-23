"""Measurements near a site: reading them, how far each one counts, and what happens when there are none."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np
import pytest

from heatguard.sites import get_site
from heatguard.types import Site, Weather
from heatguard.weather import nearby
from heatguard.weather.nearby import Nearby, Report, Sensor

NOW = datetime(2026, 7, 2, 7, 10, tzinfo=timezone.utc)
DUBAI = get_site("dubai")
JURONG = Site("", 1.33, 103.72, 0, "Asia/Singapore", "SG")


@pytest.mark.parametrize("line, code, at, air, dew, wind_kt", [
    ("METAR OMDB 020700Z 33012KT CAVOK 41/22 Q0998 NOSIG", "OMDB", (2, 7, 0), 41, 22, 12),
    ("OERK 020700Z 01008G22KT 340V050 9999 44/M02 Q1004 NOSIG=", "OERK", (2, 7, 0), 44, -2, 8),
    ("SPECI OTHH 020645Z VRB02KT 3000 BR 33/31 Q0999", "OTHH", (2, 6, 45), 33, 31, 2),
    ("METAR COR OEAB 012300Z 00000KT 9999 M01/M04 Q1030", "OEAB", (1, 23, 0), -1, -4, 0),
    ("METAR OOMS 020650Z /////KT 9999 38/25 Q0997", "OOMS", (2, 6, 50), 38, 25, None),
])
def test_an_airport_report_is_read_as_it_is_written(line, code, at, air, dew, wind_kt):
    got_code, report = nearby.read_metar(line, NOW)
    assert got_code == code
    assert (report.at.day, report.at.hour, report.at.minute) == at
    assert (report.tdb_c, report.dew_point_c) == (air, dew)
    assert report.wind_ms == (None if wind_kt is None else pytest.approx(wind_kt * 0.514, abs=0.01))


def test_wind_in_metres_a_second_is_not_taken_for_knots():
    assert nearby.read_metar("METAR OKBK 020700Z 30006MPS CAVOK 45/08 Q0996", NOW)[1].wind_ms == 6


@pytest.mark.parametrize("line", [
    "", "No data", "METAR OBBI 020700Z NIL", "METAR OBBI 020700Z AUTO /////KT //// // ///// ///// Q////",
    "METAR OMDB 020700Z 33012KT CAVOK 22/41 Q0998",   # the wrong way round
    "METAR OMDB 022300Z 33012KT CAVOK 41/22 Q0998",   # later today: not a report yet
    "METAR OMDB 029900Z 33012KT CAVOK 41/22 Q0998",
])
def test_a_report_that_makes_no_sense_is_left_out(line):
    assert nearby.read_metar(line, NOW) is None


def test_a_report_from_the_last_day_of_the_month_is_dated_last_month():
    now = datetime(2026, 7, 1, 0, 20, tzinfo=timezone.utc)
    assert nearby.read_metar("OMDB 302300Z 33012KT CAVOK 34/27 Q0998", now)[1].at.month == 6


def test_every_airport_is_where_its_country_is():
    from heatguard import borders

    codes = [a.code for a in nearby.airports()]
    assert len(codes) == len(set(codes)) >= 40
    for a in nearby.airports():
        assert borders.distances_km(a.lat, a.lon)[a.country] <= 25, a


def test_every_listed_gulf_city_has_an_airport_close_enough_to_help():
    from heatguard.sites import load_sites

    for key, site in load_sites().items():
        if site.country != "SG":
            assert nearby.airports_near(site)[0][0] < 30, key


# --- how much a report counts ---------------------------------------------------


def _samples(tdb=38.0, rh=40.0, wind=4.0, hours=24) -> list[Weather]:
    start = NOW.replace(hour=0, minute=0)
    return [
        Weather(start + timedelta(hours=h), tdb, rh, wind, 0, 0, nearby.dew_point_c(tdb, rh), 1000)
        for h in range(hours)
    ]


def _report(air=0.0, dew=0.0, wind=0.0, at=NOW) -> Report:
    return Report(at, 38.0 + air, nearby.dew_point_c(38.0, 40.0) + dew, 4.0 + wind)


def test_a_report_counts_less_with_distance_and_with_time():
    ours = _samples()
    change = {}
    for km in (0, 15, 30, 59, 60):
        after = nearby.corrected(ours, _report(air=2.0), ours, km)
        change[km] = [b.tdb_c - a.tdb_c for a, b in zip(ours, after)]
    assert change[0][7] == pytest.approx(2 * 0.6, rel=0.06)  # ten minutes old
    assert change[0][7] > change[15][7] > change[30][7] > change[59][7] > change[60][7] == 0
    assert change[0][11] == pytest.approx(change[0][8] * np.exp(-1)), "three hours later"
    assert max(change[0]) <= 1.2, "never the whole difference"


def test_a_report_corrects_the_air_the_damp_and_the_wind():
    ours = _samples()
    damp = nearby.corrected(ours, _report(dew=3.0), ours, 10)[7]
    assert damp.tdb_c == ours[7].tdb_c and damp.rh_pct > ours[7].rh_pct
    calm = nearby.corrected(ours, _report(wind=-4.0), ours, 10)[7]
    assert 0 <= calm.wind_ms < ours[7].wind_ms
    silent = nearby.corrected(ours, replace(_report(air=1.0), wind_ms=None), ours, 10)[7]
    assert silent.wind_ms == ours[7].wind_ms and silent.tdb_c > ours[7].tdb_c


def test_what_counts_is_the_difference_at_the_airport_not_its_reading():
    """An airport by the sea may be five degrees cooler than the site, and forecast to be."""
    ours, theirs = _samples(tdb=43.0, rh=20.0), _samples()
    assert nearby.corrected(ours, _report(), theirs, 10)[7].tdb_c == pytest.approx(43.0)


@pytest.mark.parametrize("report", [
    _report(air=11), _report(air=-11), _report(dew=-26), _report(at=NOW + timedelta(days=9)),
])
def test_a_report_no_weather_could_explain_is_ignored(report):
    assert nearby.corrected(_samples(), report, _samples(), 10) is None


def test_humidity_stays_possible():
    ours = _samples(tdb=30.0, rh=97.0)
    report = Report(NOW, 29.0, 29.0, 1.0)
    for w in nearby.corrected(ours, report, ours, 0):
        assert w.rh_pct <= 100 and w.dew_point_c <= w.tdb_c


# --- Singapore's sensors ----------------------------------------------------------


def _sensor(km_north: float, wbgt: float, minutes_old: float = 10) -> Sensor:
    return Sensor(f"{km_north} km", JURONG.lat + km_north / 111.2, JURONG.lon,
                  NOW - timedelta(minutes=minutes_old), wbgt)


def test_the_three_nearest_sensors_count_and_the_closest_counts_most():
    got = nearby.sensed(JURONG, [_sensor(1, 30.0), _sensor(2, 33.0), _sensor(4, 33.0), _sensor(6, 20.0)], NOW)
    assert (got.count, got.nearest, round(got.nearest_km, 1)) == (3, "1 km", 1.0)
    assert got.wbgt_c == pytest.approx((30 * 1 + 33 * 0.5 + 33 * 0.25) / 1.75, abs=0.01)


def test_old_far_or_impossible_readings_are_left_out():
    bad = [_sensor(1, 30.0, minutes_old=70), _sensor(1, 30.0, minutes_old=-40), _sensor(11, 30.0), _sensor(1, 0.0)]
    assert nearby.sensed(JURONG, bad, NOW) is None
    assert nearby.sensed(JURONG, [*bad, _sensor(3, 31.0)], NOW).wbgt_c == pytest.approx(31.0)


SINGAPORE_REPLY = {"code": 0, "data": {"records": [{
    "datetime": "2026-07-02T15:00:00+08:00", "updatedTimestamp": "2026-07-02T15:10:04+08:00",
    "item": {"type": "observation", "isStationData": True, "readings": [
        {"station": {"id": "S124", "name": "Upper Changi Road North", "townCenter": "Changi Meteorological Station"},
         "location": {"latitude": "1.36777", "longitude": "103.982262"}, "wbgt": "31.6", "heatStress": "Moderate"},
        {"station": {"id": "S125", "name": "Woodlands Street 13", "townCenter": "Woodlands Stadium"},
         "location": {"latitude": "1.433789", "longitude": "103.780731"}, "wbgt": "NA", "heatStress": "NA"},
    ]},
}]}, "errorMsg": ""}


def _reply(monkeypatch, *, json=None, text=None, status=200, error=None):
    asked = []

    def get(url, params=None, **_):
        asked.append((url, params))
        if error:
            raise error
        return httpx.Response(status, json=json, text=text, request=httpx.Request("GET", url)) \
            if json is not None else httpx.Response(status, text=text or "", request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx, "get", get)
    return asked


def test_singapores_reply_is_read_and_a_broken_sensor_skipped(monkeypatch):
    _reply(monkeypatch, json=SINGAPORE_REPLY)
    [sensor] = nearby._sensors(NOW)
    assert (sensor.name, sensor.wbgt_c) == ("Upper Changi Road North", 31.6)
    assert sensor.at == NOW - timedelta(minutes=10)


# --- asking for them ---------------------------------------------------------------

METARS = """METAR OMDB 020600Z 33010KT CAVOK 40/22 Q0998 NOSIG
METAR OMDB 020700Z 33012KT CAVOK 41/22 Q0998 NOSIG
METAR OMSJ 020700Z 32011KT 9999 42/20 Q0998
METAR OMDW 020100Z 32011KT 9999 35/27 Q0998
"""


class Clock:
    now = NOW

    def __call__(self) -> datetime:
        return self.now


def test_one_request_serves_every_site_and_says_nothing_about_which(monkeypatch):
    asked, clock = _reply(monkeypatch, text=METARS), Clock()
    source = Nearby(clock=clock)
    airport, report, km = source.report(DUBAI)
    assert (airport.code, report.tdb_c, report.at.hour) == ("OMDB", 41, 7) and km < 15
    source.report(get_site("riyadh"))
    [(url, params)] = asked
    assert url == nearby.METAR_URL and params["ids"].count(",") >= 40
    assert not {"lat", "lon"} & params.keys()
    clock.now += timedelta(minutes=5)
    source.report(DUBAI)
    assert len(asked) == 2


def test_the_next_airport_steps_in_when_the_nearest_is_silent(monkeypatch):
    _reply(monkeypatch, text="\n".join(METARS.splitlines()[2:]))
    airport, _, km = Nearby(clock=Clock()).report(DUBAI)
    assert airport.code == "OMSJ" and 20 < km < 40


def test_a_report_three_hours_old_says_nothing_about_now(monkeypatch):
    _reply(monkeypatch, text=METARS)
    clock = Clock()
    source = Nearby(clock=clock)
    assert source.report(DUBAI)
    _reply(monkeypatch, error=httpx.ConnectError("down"))
    clock.now += timedelta(hours=2)
    assert source.report(DUBAI), "the last good answer is kept while the service is down"
    clock.now += timedelta(hours=1, minutes=1)
    assert source.report(DUBAI) is None


@pytest.mark.parametrize("trouble", [
    {"error": httpx.ConnectTimeout("slow")}, {"error": httpx.ConnectError("refused")},
    {"text": "", "status": 503}, {"text": "<html>maintenance</html>"}, {"text": ""},
])
def test_no_answer_means_no_correction_and_no_hammering(monkeypatch, trouble):
    asked = _reply(monkeypatch, **trouble)
    source = Nearby(clock=Clock())
    assert [source.report(DUBAI) for _ in range(4)] == [None] * 4
    assert len(asked) == 1


def test_far_from_any_airport_or_sensor_nothing_is_asked(monkeypatch):
    asked = _reply(monkeypatch, text=METARS)
    source = Nearby(clock=Clock())
    assert source.report(Site("", 20.0, 50.5, 0, "Asia/Riyadh", "SA")) is None
    assert source.heat(DUBAI) is None
    assert asked == []
