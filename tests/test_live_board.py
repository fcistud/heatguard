"""POST /live: which weather the board stands on, what a reading changes, and which day it is."""
from __future__ import annotations

import copy
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from heatguard import planning
from heatguard.api import app
from heatguard.types import Site, Weather
from heatguard.weather import live, nearby
from heatguard.weather.live import LiveWeather, WeatherUnavailable
from heatguard.weather.nearby import Nearby, Report, Sensor, dew_point_c

client = TestClient(app)

QUESTION = {
    "site": {"key": "dubai", "name": "Al Quoz 4"},
    "usual": {"start_min": 360, "end_min": 1080, "break_start_min": 660, "break_min": 240},
    "tasks": [
        {"name": "Rebar", "intensity": "heavy", "place": "sun", "hours": 3},
        {"name": "Snagging", "intensity": "light", "place": "shade", "hours": 2},
    ],
    "crew": {"size": 40, "new_arrivals": 6, "new_arrival_day": 1},
}
SINGAPORE = {"name": "Jurong", "lat": 1.33, "lon": 103.72, "country": "SG"}
NOW = datetime(2026, 5, 20, 6, 10, tzinfo=timezone.utc)  # 10:10 in Dubai, 14:10 in Singapore


def ask(**changes) -> dict:
    response = client.post("/live", json=copy.deepcopy(QUESTION) | changes)
    assert response.status_code == 200, response.text
    return response.json()


def refused(**changes) -> str:
    response = client.post("/live", json=copy.deepcopy(QUESTION) | changes)
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    return detail if isinstance(detail, str) else " ".join(d["msg"] for d in detail)


def signal_at(lane: dict, minute: int) -> tuple[str, str]:
    return next((s["signal"], s["reason"]) for s in lane["stretches"] if s["start_min"] <= minute < s["end_min"])


def heat_at(answer: dict, minute: int) -> float:
    return answer["slots"][minute // 30]["wbgt_c"]


class World:
    """The weather services as this test wants them."""

    now = NOW
    air_c, rh_pct = 34.0, 30.0
    airport_warmer_c = 0.0
    sensors: tuple[Sensor, ...] = ()
    down = False
    asked: list[Site]

    def clock(self) -> datetime:
        return self.now

    def fetch(self, site: Site, kind, first: date, last: date) -> tuple[Weather, ...]:
        self.asked.append(site)
        if self.down:
            raise WeatherUnavailable("weather service replied 503")
        return tuple(
            Weather(t, self.air_c, self.rh_pct, 3, 500 if 6 <= t.hour < 18 else 0,
                    350 if 6 <= t.hour < 18 else 0, 15, 1005)
            for t in live._clock(site.tz, first, last)
        )

    def metars(self, now: datetime) -> dict[str, Report]:
        report = Report(self.now - timedelta(minutes=10), self.air_c + self.airport_warmer_c,
                        dew_point_c(self.air_c, self.rh_pct), 3.0)
        return {"OMDB": report}


@pytest.fixture
def world(monkeypatch):
    w = World()
    w.asked = []
    monkeypatch.setenv(live.ENV_ENABLED, "1")
    monkeypatch.setattr(planning, "LIVE", LiveWeather(fetch=w.fetch, clock=w.clock))
    monkeypatch.setattr(
        nearby, "NEARBY", Nearby(metars=w.metars, sensors=lambda now: w.sensors, clock=w.clock)
    )
    return w


# --- which weather --------------------------------------------------------------------


def test_the_board_runs_on_the_sites_own_clock(world):
    answer = ask()
    assert (answer["date"], answer["now"], answer["tz"]) == ("2026-05-20", "2026-05-20T10:10:00+04:00", "Asia/Dubai")
    assert answer["weather"]["source"] == "live" and answer["replay_days"] is None
    assert len(answer["slots"]) == 60 and [s["min"] for s in answer["slots"][:2]] == [0, 30]
    assert [lane["task"] for lane in answer["lanes"]] == ["Rebar", "Snagging", "Snagging"]
    assert [lane["new_arrivals"] for lane in answer["lanes"]] == [False, False, True]
    assert [lane["new_arrival_day"] for lane in answer["lanes"]] == [None, None, 1]


def test_the_nearest_airports_report_corrects_the_forecast(world):
    plain = heat_at(ask(), 610)
    world.airport_warmer_c = 3.0
    world.now += timedelta(minutes=6)
    answer = ask()
    near = answer["nearby"]
    assert (near["kind"], near["name"], near["km"]) == ("airport", "Dubai International Airport", 11)
    assert near["at"].startswith("2026-05-20T10:06") and near["tdb_c"] == 37.0
    assert "Aviation Weather Center" in near["attribution"]
    assert 0.3 < heat_at(answer, 610) - plain < 1.5
    assert heat_at(answer, 610) - plain > heat_at(answer, 1020) - plain, "it fades"


def test_the_airport_forecast_is_asked_for_with_a_rounded_place_and_no_name(world):
    ask()
    assert {(s.lat, s.lon, s.name) for s in world.asked} == {(25.2, 55.27, ""), (25.25, 55.36, "")}


def test_without_a_report_the_forecast_stands_alone(world, monkeypatch):
    monkeypatch.setattr(nearby, "NEARBY", Nearby(metars=lambda now: {}, clock=world.clock))
    assert ask()["nearby"] is None


def test_in_singapore_the_sensors_are_the_figure(world):
    at = world.now - timedelta(minutes=10)
    world.sensors = tuple(
        Sensor(n, 1.33 + d, 103.72, at, wbgt) for n, d, wbgt in (("A", 0.01, 30.1), ("B", 0.02, 31.2), ("C", 0.03, 29.0))
    )
    answer = ask(site=SINGAPORE)
    assert heat_at(answer, 14 * 60) == 31.2
    near = answer["nearby"]
    assert (near["kind"], near["name"], near["count"]) == ("sensors", "B", 3)
    assert "National Environment Agency" in near["attribution"]


def test_a_site_that_always_reads_higher_is_not_cooled_by_its_neighbours(world):
    without = heat_at(ask(site=SINGAPORE), 14 * 60)
    world.sensors = (Sensor("A", 1.34, 103.72, world.now, without - 1),)
    world.now += timedelta(minutes=6)
    assert heat_at(ask(site=SINGAPORE), 14 * 60) == pytest.approx(without - 1, abs=0.1)
    assert heat_at(ask(site=SINGAPORE, meter_offset_c=2), 14 * 60) == pytest.approx(without + 2, abs=0.1)


def test_no_weather_is_an_honest_503(world):
    world.down = True
    response = client.post("/live", json=QUESTION)
    assert response.status_code == 503 and "No forecast is available" in response.json()["detail"]


# --- the site's own meter ------------------------------------------------------------------


def reading(value: float, at: datetime = NOW, place: str = "sun") -> dict:
    return {"wbgt_c": value, "at": at.isoformat(), "place": place}


def test_a_reading_is_the_figure_for_its_own_half_hour_and_fades(world):
    plain = ask()
    before = heat_at(plain, 610)
    answer = ask(reading=reading(before + 2))
    assert heat_at(answer, 610) == pytest.approx(before + 2, abs=0.05)
    assert answer["reading"] == {
        "wbgt_c": pytest.approx(before + 2), "at": "2026-05-20T10:10+04:00", "place": "sun", "ours_c": before,
    }
    gone = [heat_at(answer, m) - heat_at(plain, m) for m in (690, 780, 900)]
    assert 2 > gone[0] > gone[1] > gone[2] > 0


def test_a_high_reading_stops_the_work_at_once(world):
    assert signal_at(ask()["lanes"][0], 610)[0] != "stop"
    assert signal_at(ask(reading=reading(33))["lanes"][0], 610) == ("stop", "heat")


def test_a_reading_replaces_the_sensors(world):
    world.sensors = (Sensor("A", 1.34, 103.72, world.now, 30.0),)
    answer = ask(site=SINGAPORE, reading=reading(27.5))
    assert heat_at(answer, 14 * 60) == 27.5 and answer["nearby"] is None


def test_a_reading_older_than_three_hours_no_longer_counts(world):
    old = ask(reading=reading(33, NOW - timedelta(hours=3, minutes=1)))
    assert old["reading"] is None and heat_at(old, 610) == heat_at(ask(), 610)


def test_a_reading_from_a_fast_clock_counts_from_now(world):
    assert ask(reading=reading(33, NOW + timedelta(minutes=50)))["reading"]["at"] == "2026-05-20T10:10+04:00"


def test_the_wrong_number_off_the_meter_is_questioned_when_it_is_far_too_low(world):
    assert "WBGT" in refused(reading=reading(15))
    assert ask(reading=reading(44))["reading"]["wbgt_c"] == 44, "a high one is taken at its word: it only adds rest"


@pytest.mark.parametrize("bad", [
    {"wbgt_c": 80, "at": NOW.isoformat()}, {"wbgt_c": "hot", "at": NOW.isoformat()},
    {"wbgt_c": 30, "at": "2026-05-20T10:10:00"}, {"wbgt_c": 30}, {"wbgt_c": 30, "at": NOW.isoformat(), "place": "roof"},
])
def test_a_reading_must_make_sense(world, bad):
    assert refused(reading=bad)


# --- which hours -----------------------------------------------------------------------------


def test_after_midnight_a_night_shift_belongs_to_the_day_it_began(world):
    night = {"start_min": 1200, "end_min": 1740, "break_start_min": 1440, "break_min": 60}
    world.now = datetime(2026, 5, 20, 22, 30, tzinfo=timezone.utc)  # 02:30 on the 21st in Dubai
    answer = ask(usual=night)
    assert answer["date"] == "2026-05-20" and answer["now"].startswith("2026-05-21T02:30")
    assert signal_at(answer["lanes"][0], 26 * 60 + 30)[0] in ("work", "rest")
    assert answer["lanes"][-1]["new_arrival_day"] == 0  # their second day by the calendar, their first night at work
    world.now += timedelta(hours=3)  # 05:30: that shift is over, the next begins tonight
    assert ask(usual=night)["date"] == "2026-05-21"


def test_a_crew_can_start_now_whatever_the_usual_hours_are(world):
    late = ask(today={"start_min": 613, "end_min": 1200})
    assert signal_at(late["lanes"][0], 612) == ("off", "") and signal_at(late["lanes"][0], 613)[0] == "work"
    assert late["shift"]["start_min"] == 613
    assert "must end after" in refused(today={"start_min": 700, "end_min": 600})


# --- a past day ---------------------------------------------------------------------------------


def test_a_replay_is_dated_and_never_passes_for_today():
    answer = ask(replay=True)
    assert answer["now"] is None and answer["weather"]["source"] == "archive" and answer["nearby"] is None
    assert answer["replay_days"]["first"] <= answer["date"] <= answer["replay_days"]["last"]


def test_the_day_we_pick_for_a_replay_shows_every_signal():
    for city in ("dubai", "riyadh", "doha"):
        lane = ask(site={"key": city}, replay=True)["lanes"][0]
        assert {s["signal"] for s in lane["stretches"]} == {"off", "work", "rest", "stop"} and lane["drinks"]


def test_a_replay_can_be_of_a_chosen_day():
    answer = ask(replay=True, replay_on="2025-07-20")
    assert answer["date"] == "2025-07-20" and answer["ban"] == {"start_min": 750, "end_min": 900}
    assert "covers 2025-" in refused(replay=True, replay_on="2019-07-20")


def test_new_arrivals_who_start_tomorrow_still_show_in_a_replay():
    crew = {"size": 40, "new_arrivals": 6, "new_arrival_day": -1}
    assert any(ask(replay=True, crew=crew)["lanes"][-1]["work_min"])


# --- the answer ------------------------------------------------------------------------------------


def test_sample_weather_keeps_its_date_and_says_what_it_is():
    answer = ask()
    assert answer["weather"]["source"] == "sample" and answer["date"] == "2026-06-21"
    assert answer["now"].startswith("2026-06-21T")


def test_each_lane_carries_the_readings_its_limits_change_at():
    heavy = ask(replay=True)["lanes"][0]
    assert heavy["limits"] == [
        {"work_min": 60, "up_to_c": 23.9}, {"work_min": 45, "up_to_c": 27.5},
        {"work_min": 30, "up_to_c": 29.0}, {"work_min": 15, "up_to_c": 30.5},
    ]


def test_the_signal_is_spelled_out_in_every_language_of_the_notice():
    words = ask(replay=True)["words"]
    assert [w["code"] for w in words] == ["en", "ar", "hi", "ur", "bn", "ne"]
    assert all(w[s] for w in words for s in ("work", "rest", "drink", "stop"))
    assert [w["code"] for w in words if w["reviewed"]] == ["en"]
