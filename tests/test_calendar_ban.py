from __future__ import annotations

from datetime import datetime, timedelta, timezone

from heatguard import calendar_ban as cb

TZ3 = timezone(timedelta(hours=3))
TZ4 = timezone(timedelta(hours=4))


def test_saudi_window_boundaries_pinned():
    """Inclusive start and end — ``daily_start <= t <= daily_end`` (SA 12:00–15:00)."""
    assert cb.is_banned("SA", datetime(2024, 7, 15, 11, 59, tzinfo=TZ3)) is False
    assert cb.is_banned("SA", datetime(2024, 7, 15, 12, 0, tzinfo=TZ3)) is True
    assert cb.is_banned("SA", datetime(2024, 7, 15, 14, 59, tzinfo=TZ3)) is True
    assert cb.is_banned("SA", datetime(2024, 7, 15, 15, 0, tzinfo=TZ3)) is True
    assert cb.is_banned("SA", datetime(2024, 7, 15, 15, 1, tzinfo=TZ3)) is False


def test_uae_and_kuwait_edges_pinned():
    assert cb.is_banned("AE", datetime(2024, 7, 15, 12, 29, tzinfo=TZ4)) is False
    assert cb.is_banned("AE", datetime(2024, 7, 15, 12, 30, tzinfo=TZ4)) is True
    assert cb.is_banned("AE", datetime(2024, 7, 15, 15, 0, tzinfo=TZ4)) is True
    assert cb.is_banned("AE", datetime(2024, 7, 15, 15, 1, tzinfo=TZ4)) is False
    assert cb.is_banned("KW", datetime(2024, 6, 5, 11, 0, tzinfo=TZ3)) is True
    assert cb.is_banned("KW", datetime(2024, 6, 5, 16, 0, tzinfo=TZ3)) is True
    assert cb.is_banned("KW", datetime(2024, 6, 5, 16, 1, tzinfo=TZ3)) is False


def test_saudi_window():
    assert cb.is_banned("SA", datetime(2024, 7, 15, 13, 0, tzinfo=TZ3)) is True
    assert cb.is_banned("SA", datetime(2024, 7, 15, 9, 0, tzinfo=TZ3)) is False
    assert cb.is_banned("SA", datetime(2024, 7, 15, 11, 59, tzinfo=TZ3)) is False
    assert cb.is_banned("SA", datetime(2024, 7, 15, 12, 0, tzinfo=TZ3)) is True


def test_out_of_season_not_banned():
    # Dubai 51.6C event was in May, before the 15 Jun ban
    assert cb.is_banned("AE", datetime(2025, 5, 15, 13, 0, tzinfo=TZ4)) is False
    assert cb.is_banned("AE", datetime(2025, 6, 20, 13, 0, tzinfo=TZ4)) is True


def test_kuwait_widest_window():
    assert cb.is_banned("KW", datetime(2024, 6, 5, 11, 30, tzinfo=TZ3)) is True
    assert cb.is_banned("KW", datetime(2024, 6, 5, 16, 30, tzinfo=TZ3)) is False


def test_qatar_wbgt_cutoff():
    ts = datetime(2024, 7, 15, 9, 0, tzinfo=TZ3)  # 9am, outside the 10:00 window
    assert cb.is_banned("QA", ts, wbgt_c=33.0) is True   # WBGT cutoff overrides
    assert cb.is_banned("QA", ts, wbgt_c=30.0) is False


def test_unknown_country():
    assert cb.is_banned("US", datetime(2024, 7, 15, 13, 0, tzinfo=TZ3)) is False


def test_ban_window_today():
    assert cb.ban_window_today("SA", datetime(2024, 7, 15).date()) is not None
    assert cb.ban_window_today("SA", datetime(2024, 5, 15).date()) is None


def test_describe():
    assert "Saudi Arabia" in cb.describe("SA")
    assert "WBGT" in cb.describe("QA")


def test_a_later_summer_is_told_to_check_the_dates():
    rule = "The UAE bans outdoor work from 12:30 to 15:00, 15 June to 15 September."
    assert cb.in_words("AE") == cb.in_words("AE", cb.CHECKED_FOR) == cb.in_words("AE", 2024) == rule
    assert cb.in_words("AE", 2027) == f"{rule} That was the rule for 2026. Check the dates for 2027."


def test_an_earlier_summer_is_told_when_the_dates_have_changed():
    assert cb.in_words("BH", 2024).endswith("Those dates are from 2026. The rule in 2024 was different.")


def _at(hour, minute=0, tz=TZ4, month=7, day=15):
    return datetime(2024, month, day, hour, minute, tzinfo=tz)


def test_an_hour_that_starts_before_a_half_hour_ban_is_banned():
    """12:00 is lawful in the UAE, but the 12:00-13:00 hour is not: the ban starts at 12:30.

    Asking about the instant broadcast work instructions for 12:30-13:00 all season.
    """
    assert cb.is_banned("AE", _at(12)) is False
    assert cb.is_block_banned("AE", _at(12)) is True
    assert cb.ban_overlap("AE", _at(12)) == (30, 60)
    assert cb.banned_share("AE", _at(12)) == 0.5
    assert cb.is_block_banned("OM", _at(12)) is True


def test_the_hour_after_a_ban_ends_is_lawful():
    for country, end in (("AE", 15), ("SA", 15), ("KW", 16), ("BH", 16)):
        assert cb.is_block_banned(country, _at(end - 1)) is True, country
        assert cb.is_block_banned(country, _at(end)) is False, country
    # Oman and Qatar end at 15:30, so 15:00-16:00 is half banned.
    for country in ("OM", "QA"):
        assert cb.ban_overlap(country, _at(15)) == (0, 30), country
        assert cb.is_block_banned(country, _at(15, 30), minutes=30) is False, country


def test_block_ban_matches_every_minute_of_the_day():
    """The block answer equals asking about each minute, end instant excluded."""
    from datetime import timedelta as td

    for country, rule in cb.GCC_BANS.items():
        for hour in range(24):
            for minutes in (30, 60):
                start = _at(hour)
                inside = [
                    m for m in range(minutes)
                    if rule.daily_start <= (start + td(minutes=m)).time() < rule.daily_end
                ]
                span = cb.ban_overlap(country, start, minutes)
                assert span == ((inside[0], inside[-1] + 1) if inside else None), (country, hour)


def test_block_ban_out_of_season_and_unknown_country():
    assert cb.is_block_banned("AE", _at(13, month=5)) is False
    assert cb.is_block_banned("US", _at(13)) is False
    assert cb.banned_share("US", _at(13)) == 0.0


def test_qatar_cutoff_bans_the_whole_block_in_any_season():
    assert cb.ban_overlap("QA", _at(7, month=5), 60, wbgt_c=32.2) == (0, 60)
    assert cb.ban_overlap("QA", _at(7, month=5), 60, wbgt_c=32.1) is None
