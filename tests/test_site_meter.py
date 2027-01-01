"""What a heat meter at the site changes: for the rest of today, and on the days after."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from heatguard import site_meter
from heatguard.site_meter import PastReading, spread, usually_above
from heatguard.sites import get_site
from heatguard.slots import build_slots
from heatguard.types import Exposure, Weather

TZ = ZoneInfo("Asia/Dubai")
TODAY = datetime(2026, 7, 20, tzinfo=TZ)
STARTS = [TODAY + timedelta(minutes=30 * s) for s in range(48)]


@pytest.fixture(scope="module")
def day():
    return build_slots([Weather(TODAY + timedelta(hours=h), 38, 40, 3, 300, 200, 10, 1000) for h in range(32)], get_site("dubai"))


# --- the reading itself ------------------------------------------------------------------


def test_a_reading_replaces_our_figure_then_fades(day):
    ours, at = np.full(len(day), 30.0), day.starts[20] + timedelta(minutes=5)
    extra = spread(day, Exposure.SUN, ours, 32.0, at)[Exposure.SUN]
    assert extra[20] == 2.0, "in its own half hour the board shows what the meter showed"
    assert 1.5 < extra[21] < 1.8 and 0.4 < extra[26] < 0.6
    assert (np.diff(extra[20:]) < 0).all()


def test_a_low_reading_in_the_sun_does_not_cool_the_shade(day):
    ours, at = np.full(len(day), 30.0), day.starts[20]
    low = spread(day, Exposure.SUN, ours, 28.0, at)
    assert low[Exposure.SUN][20] == -2 and not any(low[w].any() for w in Exposure if w is not Exposure.SUN)
    high = spread(day, Exposure.SHADE, ours, 32.0, at)
    assert all(high[where][20] == 2 for where in Exposure)


def test_a_reading_from_another_day_has_nothing_to_say(day):
    assert spread(day, Exposure.SUN, np.full(len(day), 30.0), 32.0, day.starts[0] - timedelta(days=3)) is None


# --- what a site keeps of it -------------------------------------------------------------


def past(*above_c: float, hour: int = 10, place: Exposure = Exposure.SUN) -> list[PastReading]:
    """Readings at the same hour on the days before today, the latest first."""
    return [PastReading(TODAY - timedelta(days=i, hours=-hour), x, place) for i, x in enumerate(above_c, 1)]


def at_ten(readings: list[PastReading]) -> float:
    return float(usually_above(readings, STARTS)[20])


def test_a_site_that_keeps_reading_higher_is_taken_to_be_hotter():
    one, three, ten = (at_ten(past(*[2.0] * n)) for n in (1, 3, 10))
    assert one == pytest.approx(1.0), "one day to go by earns half of what it showed"
    assert one < three < ten < 2.0


def test_the_past_never_gives_work_back():
    assert not usually_above(past(-2, -2, -2, -2), STARTS).any()
    assert at_ten(past(2, -2)) < at_ten(past(2)), "a low day still takes something off a high one"


def test_yesterday_counts_for_more_than_last_week():
    assert at_ten(past(3, 0, 0, 0, 0, 0, 0)) > 2 * at_ten(past(0, 0, 0, 0, 0, 0, 3))


def test_only_readings_from_about_the_same_time_of_day_count():
    learned = usually_above(past(2, 2, 2, hour=10), STARTS)
    assert learned[20] == learned.max() and learned[24] < learned[21] and not learned[29:].any()
    late = usually_above(past(2, 2, 2, hour=23), STARTS)
    assert late[0] > 0, "an hour after midnight is close to an hour before it"


def test_todays_readings_are_left_to_the_last_one_and_old_ones_are_forgotten():
    today = [PastReading(TODAY + timedelta(hours=8), 3.0)]
    assert not usually_above(today, STARTS).any()
    tomorrow = [t + timedelta(days=1) for t in STARTS]
    assert usually_above(today, tomorrow)[16] > 1
    assert not usually_above([PastReading(TODAY - timedelta(days=31, hours=-10), 3.0)], STARTS).any()


def test_a_slip_of_the_finger_can_only_do_so_much():
    assert at_ten(past(40)) == at_ten(past(site_meter.MOST_C))


def test_shade_and_sun_are_kept_apart_and_the_larger_counts():
    sun, shade = past(0.5, 0.5), past(2, 2, place=Exposure.SHADE)
    assert at_ten(sun + shade) == at_ten(shade) > at_ten(sun)
    assert at_ten(shade + [replace(r, above_c=-3, place=Exposure.SUN) for r in sun]) == at_ten(shade)


def test_nothing_measured_changes_nothing():
    assert not usually_above([], STARTS).any()
