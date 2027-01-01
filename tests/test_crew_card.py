"""Crew card: short, correct, in the crew's language, and never more than instructions."""
from __future__ import annotations

import re
from dataclasses import replace
from datetime import date

import pytest

from heatguard import crew_card
from heatguard import planner as P
from heatguard.types import Exposure, MetabolicCategory as MC

from test_planner import REQUEST, _grid, grids  # noqa: F401  (fixture)

LANGUAGES = ("en", "ar", "hi", "ur", "bn", "ne", "ta", "zh")
DAY = date(2025, 6, 20)  # inside the UAE ban season


@pytest.fixture(scope="module")
def plan(grids):  # noqa: F811
    return P.plan_day(grids["dubai"], DAY, REQUEST)


def _card(plan, language="en", **kw):
    return crew_card.render(plan, site_name="Al Quoz 4", country="AE", language=language, **kw)


def test_every_language_says_the_same_things():
    """A missing line or placeholder in one language would hide a safety instruction."""
    english = crew_card.phrases()["en"]
    assert tuple(crew_card.phrases()) == LANGUAGES
    for code, phrases in crew_card.phrases().items():
        assert phrases.keys() == english.keys(), code
        for key, text in phrases.items():
            if isinstance(text, str):
                assert text.strip(), (code, key)
                assert set(re.findall(r"{\w+}", text)) == set(re.findall(r"{\w+}", str(english[key]))), (code, key)


def test_only_english_is_marked_as_reviewed():
    """Change this only when a fluent speaker has signed the wording off."""
    assert [x["code"] for x in crew_card.languages() if x["reviewed"]] == ["en"]
    assert [x["code"] for x in crew_card.languages() if x["rtl"]] == ["ar", "ur"]


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_card_carries_the_plan_the_ban_and_the_emergency_number(plan, language):
    card = _card(plan, language, contact="+971 50 000 0000")
    for start, end in plan.blocks():
        assert f"{start:%H:%M}-{end:%H:%M}" in card
    assert "12:30-15:00" in card
    assert "+971 50 000 0000" in card
    assert "{" not in card


def test_times_stay_in_order_inside_right_to_left_text(plan):
    for language in ("ar", "ur"):
        for span in re.findall(r".?\d\d:\d\d-\d\d:\d\d.?", _card(plan, language)):
            assert span[0] == "\u2066" and span[-1] == "\u2069", span


@pytest.mark.parametrize("language", ("ar", "ur"))
def test_the_emergency_number_is_not_reversed_inside_right_to_left_text(plan, language):
    """Its groups would otherwise be drawn in the wrong order: "0000 000 50 971+"."""
    assert "\u2068+971 50 000 0000\u2069" in _card(plan, language, contact=" +971 50 000 0000 ")
    assert crew_card.phrases()[language]["contact_blank"] in _card(plan, language, contact=" ")


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_printed_notice_and_the_text_to_send_are_the_same(plan, language):
    n = crew_card.notice(plan, site_name="Al Quoz 4", country="AE", language=language, contact="050 000 0000")
    printed = [n["title"], n["site"], n["date"], n["work"], *n["times"], n["ban"],
               *(part for r in n["rows"] for part in (r["times"], r["task"], r["how"]) if part),
               n["water"], n["new_workers"], n["signs"], n["emergency"]]
    rest = n["text"]
    assert rest == _card(plan, language, contact="050 000 0000")
    for part in printed:  # each once, in this order, and nothing else but punctuation
        before, found, rest = rest.partition(part)
        assert found and not re.search(r"\w", before), (part, before)
    assert not rest.strip()
    assert n["times"] and n["too_hot"] is None
    assert [r["work_min"] for r in n["rows"]] == [run[0].work_min_per_hour for run in plan.stretches()]


def test_no_number_means_a_blank_to_fill_in_never_a_guess(plan):
    card = _card(plan)
    assert "the site emergency number: ____" in card
    assert not re.search(r"\b(999|998|997|112|911)\b", card)


def test_analysis_never_reaches_the_crew(plan):
    text = " ".join(_card(plan, x).lower() for x in LANGUAGES)
    for word in ("reclaim", "recover", "scenario", "wbgt", "productiv"):
        assert word not in text


def test_no_work_line_overlaps_the_ban(plan):
    for start, end in re.findall(r"^(\d\d:\d\d)-(\d\d:\d\d)  ", _card(plan), flags=re.M):
        assert end <= "12:30" or start >= "15:00"


def test_new_workers_get_their_own_hours_and_the_strictest_cycle(plan):
    line = next(x for x in _card(plan).splitlines() if x.startswith("New workers"))
    exposed = [s for s in plan.slots if s.new_arrival_min_per_hour > 0]
    assert f"{exposed[0].start:%H:%M}-" in line and "Snagging" in line
    strictest = min(s.new_arrival_min_per_hour for s in exposed)
    assert ("normal breaks" if strictest == 60 else f"work {strictest} min") in line


@pytest.mark.parametrize("arrived", [0, 3, 6])
def test_new_workers_are_never_given_hours_when_nobody_is_on_site(grids, arrived):  # noqa: F811
    """From day four their share of the shift can reach past the midday break."""
    crew = P.Crew(size=50, new_arrivals=5, new_arrival_day=arrived)
    crossed = 0
    for day in grids["dubai"].days()[:20]:
        plan = P.plan_day(grids["dubai"], day, replace(REQUEST, crew=crew))
        line = next((x for x in _card(plan).splitlines() if x.startswith("New workers")), "")
        times = re.findall(r"(\d\d:\d\d)-(\d\d:\d\d)", line)
        on_site = [(f"{a:%H:%M}", f"{b:%H:%M}") for a, b in plan.blocks()]
        assert all(any(a <= start and end <= b for a, b in on_site) for start, end in times), line
        crossed += len(times) > 1
    assert crossed or arrived < 3


def test_the_card_never_goes_quiet_about_new_workers(grids):  # noqa: F811
    """On some days the crew can work and no hour is cool enough for them. Silence would send them out too."""
    eight_hours = replace(
        REQUEST, usual=P.ShiftPattern(5 * 60, 18 * 60 + 30, 10 * 60, 330),
        tasks=tuple(replace(t, hours=h) for t, h in zip(REQUEST.tasks, (3, 3, 2))),
    )
    plan = P.plan_day(grids["doha"], date(2024, 8, 26), eight_hours)
    assert plan.status == "moved" and not plan.new_arrival_blocks()
    assert "\nNew workers: no work in the heat today.\n" in _card(plan)
    for language in LANGUAGES:
        assert crew_card.phrases()[language]["new_workers_none"] in _card(plan, language)


def test_a_cool_day_asks_nothing_special_of_new_workers():
    plan = P.plan_day(_grid(tdb=14.0, sun=100.0), date(2024, 7, 15), REQUEST)
    assert plan.new_arrivals_as_crew
    assert "New workers" not in _card(plan)


def test_a_crew_with_nobody_new_has_no_new_worker_line(grids):  # noqa: F811
    plan = P.plan_day(grids["dubai"], DAY, replace(REQUEST, crew=P.Crew(50)))
    assert "New workers" not in _card(plan)


def test_a_day_too_hot_to_work_says_so_and_still_states_the_law():
    grid = _grid(tdb=49.0, rh=35.0, sun=1000.0)
    plan = P.plan_day(grid, date(2024, 7, 15), REQUEST)
    card = crew_card.render(plan, site_name="Site", country="SA")
    assert "No outdoor work today. It is too hot." in card
    assert "No outdoor work 12:00-15:00. This is the law." in card
    assert "Work:" not in card
    n = crew_card.notice(plan, site_name="Site", country="SA")
    assert (n["times"], n["rows"], n["water"], n["new_workers"]) == ([], [], None, None)
    assert n["too_hot"] in card and n["ban"] in card


def test_a_very_hot_day_with_a_few_good_hours_still_shows_them():
    """The shift sheet has those hours. A notice that says nobody works today would contradict it."""
    grid = _grid(tdb=39.0, rh=35.0, sun=900.0)
    plan = P.plan_day(grid, date(2024, 7, 15), REQUEST)
    assert plan.status == "too_hot" and plan.slots
    n = crew_card.notice(plan, site_name="Site", country="SA")
    assert n["too_hot"] is None and n["rows"] and n["water"]
    assert n["times"] == [f"{a:%H:%M}-{b:%H:%M}" for a, b in plan.blocks()]


@pytest.mark.parametrize("language", LANGUAGES)
def test_a_day_too_hot_indoors_too_does_not_speak_of_outdoor_work_only(language):
    p = crew_card.phrases()[language]
    assert p["too_hot_indoors"] != p["too_hot"]
    inside = P.Task("Fit-out", MC.MODERATE, Exposure.INDOOR, 3)
    for tasks, said in ((REQUEST.tasks, "too_hot"), ((*REQUEST.tasks, inside), "too_hot_indoors")):
        plan = P.plan_day(_grid(tdb=49.0, rh=35.0, sun=1000.0), date(2024, 7, 15), replace(REQUEST, tasks=tasks))
        assert not plan.slots
        assert crew_card.notice(plan, site_name="Site", country="SA", language=language)["too_hot"] == p[said]


def test_water_covers_the_need_without_passing_the_safe_maximum(plan):
    amount = crew_card.water_ml_per_20_min(plan.slots)
    need = max(s.drink_l_per_h for s in plan.slots) * 1000 / 3
    assert need <= amount <= 450  # NIOSH: never more than about 1.4 L an hour
    assert crew_card.water_ml_per_20_min(()) == 150


def test_mild_day_reads_as_a_normal_day():
    request = replace(REQUEST, tasks=(P.Task("Snagging", MC.LIGHT, Exposure.INDOOR, 10),))
    plan = P.plan_day(_grid(tdb=20.0), date(2024, 7, 15), request)
    assert "06:00-11:00  Snagging: normal breaks" in crew_card.render(
        plan, site_name="Site", country="ZZ"
    )
