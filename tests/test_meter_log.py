"""A site's heat-meter log against the live board: the replay, the count of stops, and POST /meter-check."""
from __future__ import annotations

import math
from datetime import datetime, timedelta
from functools import lru_cache

import numpy as np
import pytest
from fastapi.testclient import TestClient

from heatguard import meter_log, planning, site_meter
from heatguard.api import app
from heatguard.sites import get_site
from heatguard.slots import build_slots, heat_load
from heatguard.types import Exposure
from heatguard.weather.live import LIVE

client = TestClient(app)
SITE = {"key": "dubai", "name": "Al Quoz 4"}


@lru_cache
def dubai():
    """Last summer's half hours in Dubai, and our figure for each."""
    slots = build_slots(LIVE.last_summer(get_site("dubai")).samples, get_site("dubai"))
    return slots, heat_load(slots, Exposure.SUN).wbgt_c


def read(at: str, above: float = 0.0) -> tuple[datetime, float]:
    """A reading this far above our figure for the time."""
    slots, figure = dubai()
    when = datetime.fromisoformat(at).replace(tzinfo=slots.starts[0].tzinfo)
    return when, float(figure[site_meter.slot_at(slots, when)]) + above


def replay(*readings) -> meter_log.Replay:
    return meter_log.replay(dubai()[0], Exposure.SUN, readings)


def test_the_board_knows_the_reading_an_hour_before_as_it_does_on_the_day():
    found = replay(read("2025-07-01T10:00", 2.0), read("2025-07-01T11:00", 0.0))
    slots, figure = dubai()
    when, wbgt_c = read("2025-07-01T10:00", 2.0)
    added = site_meter.spread(slots, Exposure.SUN, figure, wbgt_c, when)[Exposure.SUN]
    an_hour_on = site_meter.slot_at(slots, when + timedelta(hours=1))
    assert found.alone_c == pytest.approx([figure[an_hour_on - 2], figure[an_hour_on]])
    assert found.hourly_c[0] == found.alone_c[0]
    # The board counts a reading from its half hour's end, and a log from its start, which is the harder test.
    assert found.hourly_c[1] - found.alone_c[1] == pytest.approx(2 * math.exp(-0.5))
    assert 0 < found.hourly_c[1] - found.alone_c[1] < added[an_hour_on]


def test_a_reading_is_never_used_before_the_board_would_have_had_it():
    day = [read(f"2025-07-0{d}T{h:02d}:00", above) for d, above in ((1, 1.0), (2, 1.5)) for h in range(6, 19)]
    before = replay(*day)
    for k in (5, 20):
        when, wbgt_c = day[k]
        after = replay(*day[:k], (when, wbgt_c + 3), *day[k + 1:])
        assert after.hourly_c[:k + 1] == pytest.approx(before.hourly_c[:k + 1])
        assert after.hourly_c[k + 1] > before.hourly_c[k + 1]


def test_the_second_day_starts_from_what_the_first_one_showed():
    found = replay(read("2025-07-01T10:00", 2.0), read("2025-07-02T10:00", 2.0), read("2025-07-03T10:00", -2.0))
    assert (found.hourly_c - found.alone_c).tolist() == pytest.approx([0, 1.0, 2 * 1.5 / 2.5])
    lower = replay(read("2025-07-01T10:00", -2.0), read("2025-07-02T10:00"))
    assert lower.hourly_c[1] == lower.alone_c[1]


def test_readings_in_one_half_hour_count_once_and_wait_an_hour_to_be_used():
    found = replay(
        read("2025-07-01T10:02", 1.0), read("2025-07-01T10:20", 2.0), read("2025-07-01T10:40"), read("2025-07-01T11:10"),
    )
    assert [f"{at:%H:%M}" for at in found.starts] == ["10:00", "10:30", "11:00"]
    assert found.meter_c[0] - found.alone_c[0] == pytest.approx(1.5)
    assert (found.hourly_c - found.alone_c).tolist() == pytest.approx([0, 0, 1.5 * math.exp(-0.5)])


def test_a_reading_without_weather_is_left_out_and_an_old_one_has_faded():
    when, wbgt_c = read("2025-07-01T06:00", 3.0)
    found = replay((when - timedelta(days=365), wbgt_c), (when, wbgt_c), read("2025-07-01T12:00"))
    assert [f"{at:%Y %H:%M}" for at in found.starts] == ["2025 06:00", "2025 12:00"]
    assert found.hourly_c[1] == found.alone_c[1]


def test_stops_are_counted_by_the_hour_and_the_board_acts_early():
    at = [datetime(2025, 7, 1, h, m) for h, m in ((9, 0), (10, 0), (10, 30), (11, 0), (12, 0))]
    meter, ours = np.array([31.0, 31.5, 32.1, 32.1, 32.06]), np.array([31.6, 31.0, 31.4, 31.6, 31.54])
    assert meter_log.stops(at, ours, meter, 32.1, 0.5) == [
        (0, False, False, True),  # the board stopped, and the meter was more than a degree away
        (1, True, True, False),   # missed
        (3, True, True, True),
        (4, True, True, False),   # both are read to a tenth, as on the board: 32.1 and 32.0
    ]


def test_how_close_says_which_way_it_was_out():
    assert meter_log.how_close(np.array([30.0, 31.0, 33.0]), np.array([31.5, 31.0, 31.5])) == {
        "average_c": 0.0, "typical_c": 1.5, "within_1c_pct": 33, "within_2c_pct": 100,
    }


# --- POST /meter-check ----------------------------------------------------------------------------------


def log(above: float, days: int = 21, line: float = 32.1, place: str = "sun") -> dict:
    """A log that reads this far above our figure every hour from 06:00 to 18:00."""
    asked = [{
        "date": f"2025-07-{day:02d}",
        "readings": [[60 * h, round(read(f"2025-07-{day:02d}T{h:02d}:00", above)[1], 2)] for h in range(6, 19)],
    } for day in range(1, days + 1)]
    answer = client.post("/meter-check", json={"site": SITE, "place": place, "stop_c": line, "days": asked})
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_a_meter_that_agrees_with_us_misses_nothing():
    body = log(0.0)
    assert body["weather"]["source"] == "archive" and body["site"]["name"] == "Al Quoz 4"
    assert (body["readings"], body["days"], body["hours"]) == (273, 21, 273)
    assert body["near_hours"] > body["stop_hours"] > 20
    for name in ("alone", "hourly"):
        assert body[name]["within_1c_pct"] == 100 and body[name]["missed"] == [] and body[name]["average_c"] == 0
        assert body[name]["sooner"] > 0  # half a degree early
    assert body["rows"][0][0] == "2025-07-01T06:00" and {len(row) for row in body["rows"]} == {4}


def test_a_site_hotter_than_our_figure_needs_its_meter():
    body = log(2.0)
    alone, hourly = body["alone"], body["hourly"]
    assert alone["average_c"] == -2.0 and alone["within_1c_pct"] == 0
    assert len(alone["missed"]) > 5 * len(hourly["missed"])
    assert hourly["within_1c_pct"] > 90
    for k in alone["missed"]:
        _, meter, ours, _ = body["rows"][k]
        assert meter >= body["stop_c"] > round(ours + body["early_c"], 1)


def test_shade_is_compared_with_shade():
    assert log(0.0, days=2, place="shade")["alone"]["average_c"] < -1


@pytest.mark.parametrize("change, says", [
    ({"days": [{"date": "2031-07-01", "readings": [[600, 31.0]]}]}, "in the future"),
    ({"days": [{"date": "2024-07-01", "readings": [[600, 31.0]]}]}, "covers 2025-05-01 to 2025-09-15"),
    ({"days": []}, "at least 1 item"),
    ({"days": [{"date": "2025-07-01", "readings": [[1440, 31.0]]}]}, "1439"),
    ({"days": [{"date": "2025-07-01", "readings": [[600, 88.0]]}]}, "60"),
    ({"days": [{"date": d, "readings": [[600, 31.0]]} for d in ("2025-01-01", "2025-09-01")]}, "214 days"),
    ({"days": [{"date": f"2025-07-0{d}", "readings": [[m, 31] for m in range(1000)]} for d in range(1, 6)]}, "4,000"),
])
def test_a_log_that_cannot_be_compared_says_why(change, says):
    answer = client.post("/meter-check", json={"site": SITE} | change)
    assert answer.status_code == 422 and says in str(answer.json()["detail"])


def test_the_longest_log_fits_in_a_question():
    from heatguard.headers import MOST_BYTES

    first = datetime(2025, 5, 1)
    days = [{
        "date": f"{first + timedelta(days=d):%Y-%m-%d}", "readings": [[60 * h, 31.5] for h in range(24)],
    } for d in range(153)]
    answer = client.post("/meter-check", json={"site": SITE, "days": days})
    assert answer.status_code == 200 and len(answer.request.content) < MOST_BYTES
    assert answer.json()["hours"] > 3000


def test_nothing_in_a_log_is_written_down(capfd):
    log(0.0, days=1)
    out, err = capfd.readouterr()
    assert "Al Quoz" not in out + err and "2025-07-01" not in out + err


def test_what_we_call_close_enough_is_on_the_answer():
    assert log(0.0, days=1)["marks"] == meter_log.MARKS == {
        "average_c": 0.5, "within_1c_pct": 70, "missed_pct": 5, "days": 20, "near_hours": 60,
    }
    assert planning.EARLY_C == 0.5
