"""Every figure we publish about hours comes from the engine, and is still true."""
from __future__ import annotations

import importlib.util
import json
import re
from datetime import date
from pathlib import Path

import pytest

from heatguard import calendar_ban, meter_log

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("public_numbers", ROOT / "scripts" / "public_numbers.py")
public_numbers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(public_numbers)

PUBLISHED = json.loads((ROOT / "data" / "public_numbers.json").read_text(encoding="utf-8"))["cities"]
STATIONS = json.loads((ROOT / "data" / "station_check.json").read_text(encoding="utf-8"))
INSTRUMENTS = json.loads((ROOT / "data" / "instrument_check.json").read_text(encoding="utf-8"))
METERS, FORECASTS = INSTRUMENTS["heat_figure"], INSTRUMENTS["plans"]["gulf"]
AT = {p["place"]: p for p in FORECASTS["by_place"]}
LOGS = json.loads(public_numbers.METER_CHECK.read_text(encoding="utf-8"))
NOW = json.loads((ROOT / "data" / "now_check.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("key", sorted(PUBLISHED))
def test_the_published_figures_are_what_the_engine_says(key, monkeypatch):
    monkeypatch.setenv("HEATGUARD_LIVE_WEATHER", "0")
    assert public_numbers.measure(key) == PUBLISHED[key]


def _between(text: str, start: str, end: str) -> str:
    return text.split(start)[1].split(end)[0].strip()


@pytest.mark.parametrize("page", public_numbers.TABLE_PAGES, ids=lambda p: p.name)
def test_the_tables_are_the_published_ones(page):
    shown = _between(page.read_text(encoding="utf-8"), public_numbers.START, public_numbers.END)
    assert shown == public_numbers.table(list(PUBLISHED.values()))


def test_the_landing_page_draws_the_published_summers():
    page = public_numbers.LANDING.read_text(encoding="utf-8")
    assert _between(page, public_numbers.DATA_START, public_numbers.DATA_END) == public_numbers.landing_data(PUBLISHED)
    d = PUBLISHED["dubai"]
    first, last = date.fromisoformat(d["from"]), date.fromisoformat(d["to"])
    assert f"every hour from {first.day} {first:%B} to {last.day} {last:%B} {last.year}." in page


def test_the_landing_page_lists_the_bans_the_planner_keeps_to():
    page = public_numbers.LANDING.read_text(encoding="utf-8")
    shown = _between(page, public_numbers.RULES_START, public_numbers.RULES_END)
    assert shown == public_numbers.rule_rows().strip()
    assert shown.count("<tr>") == len(calendar_ban.GCC_BANS) == 6


# --- the board that opens the landing page -------------------------------------------------------------


@pytest.fixture(scope="module")
def board():
    """What the page's board plays: the text of the page, and the day in it."""
    page = public_numbers.LANDING.read_text(encoding="utf-8")
    return page, json.loads(_between(page, public_numbers.DAY_START, public_numbers.DAY_END))


def _signal(day: dict, minute: int) -> str:
    if any(d <= minute < d + day["drink_minutes"] for d in day["drinks"]):
        return "drink"
    return next(signal for start, end, signal, _ in day["stretches"] if start <= minute < end)


def test_the_board_on_the_landing_page_plays_the_day_the_engine_worked_out(board, monkeypatch):
    monkeypatch.setenv("HEATGUARD_LIVE_WEATHER", "0")
    assert board[1] == public_numbers.board_day()


def test_the_words_around_that_board_are_true_of_that_day(board):
    page, day = board
    buttons = re.findall(r'class="signal signal-(\w+)" data-at="(\d+)">.*?<small>([\d:]+)</small>', page)
    assert [name for name, _, _ in buttons] == ["work", "drink", "rest", "stop"]
    for name, minute, shown in buttons:
        assert _signal(day, int(minute)) == name
        assert shown == public_numbers._clock(int(minute))

    on, [stop] = date.fromisoformat(day["date"]), [s for s in day["stretches"] if s[2] == "stop"]
    starts = date(on.year, *calendar_ban.GCC_BANS["AE"].season_start)
    caption = _flat_text(_between(_between(page, 'id="demo">', "</figure>"), "<figcaption", "</figcaption>"))
    assert f"Heavy work in Dubai on {on.day} {on:%B} {on.year}, from recorded weather." in caption
    assert f"Published limits stopped it at {public_numbers._clock(stop[0])}" in caption and stop[3] == "heat"
    assert (starts - on).days // 7 == 4 and "the midday ban was still four weeks away" in caption

    # What the page says before its script runs is what the script then shows.
    first = int(buttons[0][1])
    half_hour = (first - day["shift"][0]) // 30
    rest = next(start for start, _, signal, _ in day["stretches"] if signal == "rest" and start > first)
    shown = _flat_text(_between(page, '<div class="board signal signal-work">', '<div class="day"'))
    for text in (
        day["task"], public_numbers._clock(first), f"{rest - first} min", f"Rest at {public_numbers._clock(rest)}",
        f"{day['work_min'][half_hour]} minutes of work, then {60 - day['work_min'][half_hour]} of rest, "
        f"each hour at {day['wbgt_c'][half_hour]:.1f} °C WBGT.",
    ):
        assert text in shown, text


def test_that_board_looks_and_sounds_like_the_real_one(board):
    """The page has its own small copy of the board, so it can't fall behind web/src unnoticed."""
    page, web = board[0], ROOT / "web" / "src"
    colours = re.compile(r"\.signal-(work|drink|rest|stop) \{ --field: (#\w+); --on: (#\w+); \}")
    assert len(colours.findall(page)) == 4
    assert set(colours.findall(page)) <= set(colours.findall((web / "index.css").read_text(encoding="utf-8")))
    signs = (web / "lib" / "sign.ts").read_text(encoding="utf-8")
    for name, shape in re.findall(r'class="signal signal-(\w+)" data-at=.*?<path d="([^"]+)"', page):
        assert f'{name}: "{shape}"' in signs
    alarm = (web / "lib" / "alarm.ts").read_text(encoding="utf-8")
    for tune in (
        "twice([[660, 0, 0.18], [990, 0.2, 0.4]], 0.85)",
        "twice([[1320, 0, 0.09], [1320, 0.16, 0.09], [1320, 0.32, 0.09], [1320, 0.48, 0.09]], 1)",
        "twice([[880, 0, 0.45], [587, 0.5, 0.8]], 1.6)",
        "[i % 2 ? 750 : 1000, i * 0.5, 0.48]",
    ):
        assert tune in alarm and tune in page, tune


def test_moving_a_dubai_shift_fits_as_much_more_work_as_the_claims_page_says():
    """Two thirds more on our weather, half more on the airports' readings, a third more on forecasts."""
    assert PUBLISHED["dubai"]["fits_moved_h"] / PUBLISHED["dubai"]["fits_today_h"] == pytest.approx(5 / 3, abs=0.05)
    airports = [s["station_h_per_day"] for s in STATIONS["stations"] if s["key"] == "dubai"]
    assert len(airports) == 3
    for usual, moved in airports:
        assert moved / usual == pytest.approx(1.5, abs=0.1)
    for name in (s["station"] for s in STATIONS["stations"] if s["key"] == "dubai"):
        assert AT[name]["inside_h"] / AT[name]["usual_h"] == pytest.approx(4 / 3, abs=0.05)


@pytest.mark.parametrize("page, rows", [
    (public_numbers.LANDING, public_numbers.landing_rows),
    (public_numbers.SITE_CLAIMS, public_numbers.html_rows),
], ids=["landing", "website"])
def test_the_city_tables_on_the_web_are_the_published_ones(page, rows):
    shown = _between(page.read_text(encoding="utf-8"), public_numbers.ROWS_START, public_numbers.ROWS_END)
    assert shown == rows(PUBLISHED).strip()


def test_every_marked_figure_on_the_web_is_the_published_one():
    marked = {p: p.read_text(encoding="utf-8") for p in public_numbers.HTML_PAGES}
    marked = {p: text for p, text in marked.items() if "data-figure=" in text}
    assert {p.name for p in marked} >= {"index.html", "problem.html", "roi.html", "science.html", "faq.html"}
    figures = public_numbers.web_figures(PUBLISHED)
    for path, text in marked.items():
        assert len(public_numbers.FIGURE.findall(text)) == text.count("data-figure="), path
        assert public_numbers.with_figures(text, figures) == text, path


def test_the_claims_page_quotes_the_published_figures():
    text = (ROOT / "docs" / "ROI_AND_CLAIMS.md").read_text(encoding="utf-8")
    text = re.sub(r"\s+", " ", text)
    d = PUBLISHED["dubai"]
    for sentence in (
        f"{d['hours_past_limits']} of {d['scheduled_h']:,} scheduled hours",
        f"{d['fits_moved_h_per_day']} hours a day inside the limits instead of {d['fits_today_h_per_day']}",
        f"fits {d['fits_moved_h_per_day']} of 8 hours",
        f"{d['fits_moved_h'] - d['fits_today_h']} per person over the summer ({d['fits_today_h']} to {d['fits_moved_h']})",
        f"at today's times costs {d['hours_past_limits']} hours per person. With the shift moved it costs "
        f"{d['scheduled_h'] - d['fits_moved_h']}",
    ):
        assert sentence in text, sentence


def test_only_qatars_law_stops_an_ordinary_shift_and_the_claims_page_says_by_how_much():
    for key, city in PUBLISHED.items():
        assert (city["stopped_by_law_h"] > 0) == (key == "doha"), key
    text, d = _flat(ROOT / "docs" / "ROI_AND_CLAIMS.md"), PUBLISHED["doha"]
    lost = f"{d['stopped_by_law_h']} of its {d['scheduled_h']} hours"
    assert f"{lost} to that rule, or two hours a day" in text
    assert d["stopped_by_law_h"] / d["days"] == pytest.approx(2, abs=0.1)
    assert lost.replace("its", "the") in text  # in the table of claims
    assert f"would have lost {d['stopped_by_law_moved_h']}. Moving the day helps little" in text
    assert f"With night work until 04:00, the best shift would have lost {d['stopped_by_law_with_nights_h']}." in text


def _flat(path: Path) -> str:
    return re.sub(r"\s+", " ", path.read_text(encoding="utf-8").replace("**", ""))


def _flat_text(html: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.replace("&nbsp;", " "))).strip()


@pytest.mark.parametrize("name", ["README.md", "docs/ROI_AND_CLAIMS.md"])
def test_the_station_check_is_quoted_as_it_came_out(name):
    s, text = STATIONS["summary"], _flat(ROOT / name)
    assert f"{s['count']} weather stations" in text
    assert f"{s['gain_low']} to {s['gain_high']} hours" in text
    assert f"within 2 °C {s['within_2c_pct']}% of the time" in text


def test_the_claims_page_shows_every_station():
    path = ROOT / "docs" / "ROI_AND_CLAIMS.md"
    shown = _between(
        path.read_text(encoding="utf-8"), public_numbers.STATIONS_START, public_numbers.STATIONS_END
    )
    assert shown == public_numbers.station_table(STATIONS["stations"])
    text, s = _flat(path), STATIONS["summary"]
    dubai = [r for r in STATIONS["stations"] if r["key"] == "dubai"]
    past = sorted(r["station_past_limits_h"] for r in dubai)
    assert f"for {past[0]} to {past[-1]} hours on the three airports' readings" in text
    assert f"On our own weather it is {s['our_gain_low']} to {s['our_gain_high']}" in text
    assert f"within 1 °C of the station {s['within_1c_pct']}% of the time" in text
    # "It reads too cool at the Doha, Muscat and Bahrain airports ... Our hours are too generous there."
    for r in STATIONS["stations"]:
        if r["station"] in ("Doha Intl", "Hamad Intl", "Muscat Intl", "Bahrain Intl"):
            assert r["wbgt_difference_before_9am_c"] <= r["wbgt_difference_c"] < -0.3, r["station"]
            assert r["station_h_per_day"][1] < r["ours_h_per_day"][1], r["station"]


def test_the_claims_page_quotes_the_heat_meters_and_the_forecasts_as_they_came_out():
    path = ROOT / "docs" / "ROI_AND_CLAIMS.md"
    shown = _between(
        path.read_text(encoding="utf-8"), public_numbers.FORECASTS_START, public_numbers.FORECASTS_END
    )
    assert shown == public_numbers.forecast_table(FORECASTS["by_place"])

    text, f, muscat = _flat(path), FORECASTS, AT["Muscat Intl"]
    gains = [round(p["inside_h"] - p["usual_h"], 1) for p in f["by_place"]]
    split, single = (INSTRUMENTS["plans"][f"singapore_{k}"] for k in ("split_shift", "one_shift"))
    ahead = {n["days_ahead"]: n["within_2c_pct"] for n in f["forecast"]}
    for sentence in (
        f"Against {METERS['meters']} government heat meters in Singapore, our heat estimate was within 2 °C "
        f"{METERS['within_2c_pct']}% of the time",
        f"it read {-METERS['hot']['difference_c']} °C too cool when it was hottest",
        f"On average ours was {METERS['difference_c']} °C too hot. It was within 1 °C of the meter "
        f"{METERS['within_1c_pct']}% of the time, and within 2 °C {METERS['within_2c_pct']}% of the time",
        f"When a meter read {METERS['hot_from_c']:.0f} °C or more, ours was {-METERS['hot']['difference_c']} °C lower",
        f"within 2 °C of the meter on the next two days {METERS['corrected']['within_2c_pct']}% of the time. When "
        f"the meter read {METERS['hot_from_c']:.0f} °C or more, ours was still "
        f"{-METERS['corrected']['hot']['difference_c']} °C lower",
        f"our shift times and a heat meter fitted {f['inside_h']} hours a day inside the limits. A meter at "
        f"today's times fitted {f['usual_h']}",
        f"on each of {INSTRUMENTS['plans']['forecasts']} days from 20 September 2026",
        f"where {f['instruments']} Gulf weather stations stand",
        f"| Today's times | {f['usual_h']} h |",
        f"| Our plan, made from the forecast | {f['inside_h']} h |",
        f"| Our plan, had the weather been known in advance | {f['known_h']} h |",
        f"kept {f['gain_kept_pct']}% of the gain",
        f"Every station gained, by {min(gains)} to {max(gains)} hours a day",
        f"{f['planned_past_pct']}% of the planned work falls past the limits, or {f['planned_past_h']} hours a day",
        f"past them for {f['straight_through_past_h']} hours",
        f"It was {-muscat['difference_c']} °C too cool, and {muscat['planned_past_pct']}% of the planned work",
        f"past the limits from {muscat['corrected']['instead_of']['planned_past_pct']}% to "
        f"{muscat['corrected']['planned_past_pct']}%, and the plan promised {muscat['corrected']['planned_h']} hours "
        f"instead of {muscat['corrected']['instead_of']['planned_h']}, much closer to the "
        f"{muscat['corrected']['inside_h']} the crew could keep",
        f"within 2 °C of the station {ahead[1]}% of the time a day ahead, and {ahead[3]}% of the time three days",
        f"scored the same plans on {single['instruments']} of the meters",
        f"Today's times fit {single['usual_h']} hours. One shift a day does no better, at {single['inside_h']}. "
        f"A shift split by a long break fits {split['inside_h']}",
    ):
        assert sentence in text, sentence


def test_the_documentation_shows_the_same_picture_of_the_board_as_the_website():
    first, second = (ROOT / site / "img" / "board-tablet.webp" for site in ("landing", "website"))
    assert first.read_bytes() == second.read_bytes()


def test_the_claims_page_and_the_readme_say_how_close_the_board_came():
    path, gulf, city = ROOT / "docs" / "ROI_AND_CLAIMS.md", NOW["gulf"], NOW["singapore"]
    shown = _between(path.read_text(encoding="utf-8"), public_numbers.NOW_START, public_numbers.NOW_END)
    assert shown == public_numbers.now_table(NOW)
    shown = _between(path.read_text(encoding="utf-8"), public_numbers.MARGIN_START, public_numbers.MARGIN_END)
    assert shown == public_numbers.margin_table(NOW)
    alone, airport = gulf["forecast"]["within_1c_pct"], gulf["airport"][0]["within_1c_pct"]
    guess, others, own = (city[k]["within_1c_pct"] for k in ("forecast", "highest_of_three", "own_meter"))
    habit = gulf["own_meter"]
    gulf_own = habit["every_hour"]["within_1c_pct"]
    claims, readme = _flat(path), _flat(ROOT / "README.md")
    for sentence in (
        f"heat figure was within 1 °C {airport}% of the time at {gulf['places']} Gulf weather stations, and "
        f"{others}% of the time at {city['sensors']} government heat meters in Singapore. From the forecast "
        f"alone it was {alone}% and {guess}%. With a meter on the spot, read every hour, it was {gulf_own}% and {own}%",
        f"In the Gulf that was {gulf['places']} weather stations between 3 and 50 km from an airport, from May to "
        f"September of {gulf['summers'][0]}, {gulf['summers'][1]} and {gulf['summers'][2]}",
        f"the {city['sensors']} government heat meters on {city['days']} days of 2026",
        f"by {-gulf['airport'][0]['hot']['difference_c']} °C in the Gulf with the airport's report, and by "
        f"{-city['own_meter']['hot']['difference_c']} °C in Singapore, even with a meter read every hour",
        f"it was {gulf['when_it_shows_heat']['difference_c']} °C off on average in the Gulf",
        f"Read every three hours, the board was within 1 °C {habit['every_three_hours']['within_1c_pct']}% of the time "
        f"in the Gulf. Read once, at noon, it was {habit['at_noon']['within_1c_pct']}%",
        f"{gulf_own}% would have been {habit['nothing_learned']['within_1c_pct']}%",
        f"act as if it were {gulf['work']['early_c']} °C hotter",
    ):
        assert sentence in claims, sentence
    for row in (
        f"| {gulf['places']} Gulf weather stations, summers of {gulf['summers'][0]} to {gulf['summers'][-1]} "
        f"| {alone}% | {airport}% | {gulf_own}% |",
        f"| {city['sensors']} government heat meters in Singapore, {city['days']} days of 2026 | {guess}% | {others}% "
        f"| {own}% |",
    ):
        assert row in readme, row


def test_the_claims_page_says_how_the_board_does_against_a_log():
    path, gulf, city = ROOT / "docs" / "ROI_AND_CLAIMS.md", LOGS["gulf"], LOGS["singapore"]
    shown = _between(path.read_text(encoding="utf-8"), public_numbers.LOGS_START, public_numbers.LOGS_END)
    assert shown == public_numbers.log_table(LOGS)
    alone, typed = (gulf[way]["fair_logs_that_pass"] for way in ("alone", "hourly"))
    assert city["alone"]["fair_logs_that_pass"] == city["hourly"]["fair_logs_that_pass"] == 0
    assert round(100 / gulf["alone"]["missed_pct"]) == 8 and 45 <= city["hourly"]["missed_pct"] <= 55
    claims = _flat(path)
    for sentence in (
        f"in {typed} of {gulf['logs']} summers at Gulf weather stations when each hour's reading is typed in, and in "
        f"{alone} from the weather alone. At {city['fair_logs']} heat meters in Singapore it passes in none",
        "the board misses about one stop hour in eight",
        "the board misses about half of the stop hours, even with the readings typed in",
    ):
        assert sentence in claims, sentence
    assert "it misses about half of them even with hourly readings" in _flat(ROOT / "README.md")


def test_every_page_gives_the_same_marks():
    marks = meter_log.MARKS
    for name, sentences in {
        "docs/ROI_AND_CLAIMS.md": (
            "the average difference is within {average_c} °C", "at least {within_1c_pct}% of the readings are within 1 °C",
            "the board missed no more than {missed_pct}%", "A fair test needs {days} days, and {near_hours} hours",
        ),
        "landing/trial.html": (
            "the average difference is within {average_c} °C, at least {within_1c_pct}% of readings are within 1 °C",
            "missed no more than {missed_pct}% of your stop hours. A fair test needs {days} days, with {near_hours} hours",
        ),
    }.items():
        for sentence in sentences:
            assert sentence.format(**marks) in _flat(ROOT / name), sentence


@pytest.mark.parametrize("name, sentences", [
    ("README.md", (
        "and {meters}% of the time against {count} government heat meters",
        "fitted {inside} hours a day inside the limits. A meter at today's times fitted {usual}",
    )),
    ("docs/HANDBOOK.md", (
        "of {count} government heat meters in Singapore {meters}% of the time",
        "{past}% of the planned work would have been past the limits with nobody reading a meter. In "
        "Muscat it was {muscat}%",
    )),
    ("docs/DASHBOARD_WALKTHROUGH.md", (
        "{meters}% of the time against {count} heat meters in Singapore",
        "a meter at today's times fitted {usual} hours a day inside the limits. Our plan and a meter fitted {inside}",
    )),
    ("website/roi.html", ("where the forecast was too cool, it was {muscat}%",)),
    ("website/science.html", ("When a meter read 32 °C or more, ours was {too_cool} °C too cool",)),
    ("web/src/components/season/SeasonView.tsx", ("about {roughly}% as much in our test on past forecasts",)),
])
def test_other_pages_quote_them_as_they_came_out(name, sentences):
    text = _flat(ROOT / name)
    for sentence in sentences:
        assert sentence.format(
            meters=METERS["within_2c_pct"], count=METERS["meters"], too_cool=-METERS["hot"]["difference_c"],
            inside=FORECASTS["inside_h"], usual=FORECASTS["usual_h"], past=FORECASTS["planned_past_pct"],
            muscat=AT["Muscat Intl"]["planned_past_pct"], roughly=round(FORECASTS["gain_kept_pct"], -1),
        ) in text, sentence
