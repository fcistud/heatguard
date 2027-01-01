"""POST /plan and POST /site-check: what a site manager types in, and what comes back."""
from __future__ import annotations

import copy
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from heatguard import calendar_ban, planning
from heatguard.api import app
from heatguard.weather.live import WeatherUnavailable

client = TestClient(app)

QUESTION = {
    "site": {"key": "dubai", "name": "Al Quoz 4"},
    "usual": {"start_min": 360, "end_min": 1080, "break_start_min": 660, "break_min": 240},
    "limits": {"earliest_min": 240, "latest_min": 1200, "split_ok": True},
    "tasks": [
        {"name": "Rebar", "intensity": "heavy", "place": "sun", "hours": 3},
        {"name": "Blockwork", "intensity": "moderate", "place": "sun", "hours": 3},
        {"name": "Snagging", "intensity": "light", "place": "shade", "hours": 2},
    ],
    "crew": {"size": 40, "new_arrivals": 6, "new_arrival_day": 1},
}


def ask(path="/plan", **changes):
    body = copy.deepcopy(QUESTION)
    if path == "/site-check":
        body.pop("replay", None)
    return client.post(path, json=body | changes)


def message(response) -> str:
    detail = response.json()["detail"]
    return detail if isinstance(detail, str) else " ".join(d["msg"] for d in detail)


# --- plan -----------------------------------------------------------------------


def test_plan_for_the_coming_days_says_where_the_weather_came_from():
    response = ask()
    assert response.status_code == 200
    body = response.json()
    assert body["weather"]["source"] == "sample"  # tests never touch the network
    assert body["weather"]["attribution"].startswith("Weather data by Open-Meteo.com")
    assert body["local_time"] == "2026-06-21T00:00"
    assert [d["date"] for d in body["days"]] == ["2026-06-21", "2026-06-22"]
    assert body["site"]["name"] == "Al Quoz 4" and body["site"]["country_name"] == "United Arab Emirates"


def test_replaying_last_summer_starts_at_its_hottest_days():
    body = ask(replay=True).json()
    assert body["weather"]["source"] == "archive" and body["local_time"] is None
    assert len(body["days"]) == planning.PLAN_DAYS
    peaks = [max(s["wbgt_c"] for s in d["strip"]) for d in body["days"]]
    assert max(peaks) > 34


def test_nothing_the_page_shows_as_work_is_inside_the_ban():
    for day in ask(replay=True).json()["days"]:
        assert day["ban"] == {"start_min": 750, "end_min": 900}
        for block in day["blocks"]:
            assert block["end_min"] <= 750 or block["start_min"] >= 900
        for slot in day["slots"]:
            assert slot["work_min"] + slot["rest_min"] == 60


def test_the_page_gets_numbers_that_agree_with_each_other():
    body = ask(replay=True).json()
    for day in body["days"]:
        assert sum(s["work_min"] for s in day["slots"]) / 120 == pytest.approx(day["inside_h"], abs=0.06)
        assert sum(t["plan_h"] for t in day["tasks"]) == pytest.approx(day["inside_h"], abs=0.16)
        assert day["recovered_h"] == pytest.approx(day["inside_h"] - day["usual"]["inside_h"], abs=0.11)
        assert set(day["notices"]) == {"en", "ar", "hi", "ur", "bn", "ne", "ta", "zh"}
        assert "Al Quoz 4" in day["notices"]["en"]["text"]


def test_every_stretch_comes_with_the_meter_reading_it_can_take():
    body = ask(replay=True, crew={"size": 40, "new_arrivals": 6, "new_arrival_day": 4}).json()
    for day in body["days"]:
        crew = [m for m in day["meter"] if not m["new_arrivals"]]
        worked = sum(m["end_min"] - m["start_min"] for m in crew)
        assert worked == 30 * sum(s["work_min"] > 0 for s in day["slots"])
        new = [{k: m[k] for k in ("start_min", "end_min")} for m in day["meter"] if m["new_arrivals"]]
        assert new == (day["new_arrivals"] or {"blocks": []})["blocks"]
        for m in day["meter"]:
            ladder = [m["up_to_c"], *(step["up_to_c"] for step in m["less"])]
            assert ladder == sorted(set(ladder))


def test_each_lever_can_be_applied_as_it_is_offered():
    body = ask(replay=True, limits={"earliest_min": 360, "latest_min": 1080, "split_ok": False}).json()
    lever = next(x for x in body["levers"] if x["id"] == "start_earlier")
    assert lever["limits"] == {"earliest_min": 300, "latest_min": 1080, "split_ok": False}
    after = ask(replay=True, limits=lever["limits"]).json()
    average = lambda b: sum(d["inside_h"] for d in b["days"]) / len(b["days"])  # noqa: E731
    assert average(after) - average(body) == pytest.approx(lever["gain_h"], abs=0.11)


def test_a_meter_read_every_hour_takes_the_margin_out_of_the_plan():
    def levers(body):
        return {x["id"]: x["gain_h"] for x in body["levers"]}

    tasks = [task | {"place": "sun"} for task in QUESTION["tasks"]]
    without, with_one = ask(tasks=tasks).json(), ask(tasks=tasks, meter_on_site=True).json()
    average = lambda b: sum(d["inside_h"] for d in b["days"]) / len(b["days"])  # noqa: E731
    gain = levers(without)["meter_on_site"]
    assert gain >= 0.25 and gain == pytest.approx(average(with_one) - average(without), abs=0.11)
    assert list(levers(without).values()) == sorted(levers(without).values(), reverse=True)
    assert "meter_on_site" not in levers(with_one)
    heat = [[[s["wbgt_c"] for s in d["strip"]] for d in body["days"]] for body in (without, with_one)]
    assert heat[0] == heat[1]  # the margin is never shown as heat

    past = ask(tasks=tasks, replay=True).json()
    assert "meter_on_site" not in levers(past)  # recorded weather is no estimate
    assert past["days"] == ask(tasks=tasks, replay=True, meter_on_site=True).json()["days"]


def test_a_site_meter_reading_moves_the_plan():
    """A site hotter than the forecast must get fewer hours, never more."""
    base = ask(replay=True).json()["days"]
    hotter = ask(replay=True, meter_offset_c=2.0).json()["days"]
    assert sum(d["inside_h"] for d in hotter) < sum(d["inside_h"] for d in base)


def test_replay_can_start_on_a_chosen_date():
    body = ask(replay_from="2025-06-10").json()
    assert [d["date"] for d in body["days"]] == [f"2025-06-{d}" for d in (10, 11, 12, 13)]
    outside = ask(replay_from="2025-12-01")
    assert outside.status_code == 422 and "covers 2025-05-01 to 2025-09-14" in message(outside)


# --- season check ---------------------------------------------------------------


def test_site_check_adds_up_and_names_its_period():
    body = ask("/site-check").json()
    assert body["period"] == {
        "start": "2025-05-01", "end": "2025-09-14", "days": 137, "days_without_data": 0,
    }
    worker = body["per_worker"]
    assert worker["usual_inside_h"] <= worker["reordered_h"] <= worker["plan_inside_h"]
    assert worker["scheduled_h"] == 8 * 137
    assert worker["recovered_h"] == worker["plan_inside_h"] - worker["usual_inside_h"]
    assert sum(m["days"] for m in body["months"]) == 137
    assert all(m["blocks"] for m in body["months"])
    assert body["ban_season_start"] == "2025-06-15" and body["over_h_before_ban_season"] > 0
    assert [f["date"] for f in body["field"]][::136] == ["2025-05-01", "2025-09-14"]
    assert max(max(f["wbgt_c"]) for f in body["field"]) <= max(d["peak_wbgt_c"] for d in body["hot_days"]) + 1
    heat = body["heatmap"]
    assert 0 < heat["no_work_banned_h"] < heat["no_work_h"] < 24


# --- the right law for the right place -------------------------------------------


@pytest.mark.parametrize(("lat", "lon", "picked", "says"), [
    (25.20, 55.27, "SA", "in United Arab Emirates, not Saudi Arabia"),
    (25.29, 51.53, "SA", "in Qatar, not Saudi Arabia"),
    (26.22, 50.58, "SA", "in Bahrain, not Saudi Arabia"),
    (55.27, 25.20, "AE", "not in United Arab Emirates"),       # swapped coordinates
    (25.20, 55.27, "ZZ", "has a midday ban"),
    (29.37, 47.98, "ZZ", "has a midday ban"),
    (1.29, 103.64, "ZZ", "Choose Singapore as the country"),
    (1.49, 103.74, "SG", "not in Singapore"),                  # Johor Bahru, across the strait
])
def test_a_wrong_country_is_refused_before_the_wrong_ban_is_applied(lat, lon, picked, says):
    response = ask(site={"name": "x", "lat": lat, "lon": lon, "country": picked})
    assert response.status_code == 422
    assert says in message(response)


@pytest.mark.parametrize(("lat", "lon", "country", "tz"), [
    (24.21, 55.74, "AE", "Asia/Dubai"),     # Al Ain
    (24.25, 55.79, "OM", "Asia/Muscat"),    # Buraimi, across the fence
    (25.15, 52.87, "AE", "Asia/Dubai"),     # Das Island, offshore
    (1.29, 103.64, "SG", "Asia/Singapore"),  # Tuas
    (1.44, 103.79, "SG", "Asia/Singapore"),  # Woodlands, a kilometre from Malaysia
    (36.74, -119.78, "ZZ", "America/Los_Angeles"),  # Fresno
    (57.50, 1.50, "ZZ", "Etc/GMT"),         # the North Sea
])
def test_real_sites_near_borders_and_offshore_are_accepted(lat, lon, country, tz):
    site = planning.resolve_site(planning.SiteInput(name="x", lat=lat, lon=lon, country=country))
    assert (site.country, site.tz) == (country, tz)


def test_every_country_offered_has_its_rules_on_file():
    assert set(planning.COUNTRIES) - {"SG", "ZZ"} == set(calendar_ban.GCC_BANS)
    singapore = planning._legal_payload("SG", calendar_ban.CHECKED_FOR)
    assert singapore["known"] and singapore["description"].startswith("Singapore bans no hours.")


def test_new_arrivals_who_start_tomorrow_are_kept_out_today_but_not_in_a_replay():
    crew = {"size": 40, "new_arrivals": 6, "new_arrival_day": -1}
    ahead = [d["new_arrivals"] for d in ask(crew=crew).json()["days"]]
    assert ahead[0]["blocks"] == [] and not ahead[0]["as_crew"] and ahead[1]["blocks"]
    past = [ask(replay=True, crew=crew | {"new_arrival_day": n}).json()["days"] for n in (-1, 0)]
    assert past[0] == past[1] and past[0][0]["new_arrivals"]["blocks"]
    assert ask(crew=crew | {"new_arrival_day": -2}).status_code == 422


def test_elsewhere_is_told_that_no_law_is_built_in():
    assert planning._legal_payload("ZZ", calendar_ban.CHECKED_FOR + 1) == {
        "known": False,
        "description": "HeatGuard has no heat rules on file for this country. Check local law first.",
    }


# --- bad input and outages -------------------------------------------------------


@pytest.mark.parametrize(("changes", "says"), [
    ({"site": {}}, "Give a listed city"),
    ({"site": {"key": "atlantis"}}, "Unknown city"),
    ({"usual": {"start_min": 365, "end_min": 1080}}, "on the hour or half hour"),
    ({"usual": {"start_min": 600, "end_min": 540}}, "end after it starts"),
    ({"usual": {"start_min": 0, "end_min": 1800}}, "between 2 and 12 working hours"),
    ({"limits": {"earliest_min": 1140, "latest_min": 1200}}, "at least two hours"),
    ({"crew": {"size": 5, "new_arrivals": 6}}, "cannot outnumber"),
    ({"tasks": []}, "at least 1 item"),
    ({"tasks": QUESTION["tasks"] * 2}, "at most 4 items"),
    ({"tasks": [QUESTION["tasks"][0], QUESTION["tasks"][0] | {"name": f" {QUESTION['tasks'][0]['name'].upper()} "}]},
     "Give each one a name of its own"),
    ({"surprise": 1}, "Extra inputs are not permitted"),
])
def test_bad_input_is_explained(changes, says):
    response = ask(**changes)
    assert response.status_code == 422
    assert says in message(response)


def test_no_lawful_hours_is_an_answer_not_a_crash():
    """A site that can only offer the banned hours gets a plan with no shift in it."""
    usual = {"start_min": 720, "end_min": 900, "break_start_min": None, "break_min": 0}
    only_the_ban = {"earliest_min": 750, "latest_min": 900, "split_ok": True}
    check = ask("/site-check", usual=usual, limits=only_the_ban)
    assert check.status_code == 200
    july = next(m for m in check.json()["months"] if m["month"].endswith("-07"))
    assert july["blocks"] == [] and july["plan_inside_h"] == 0
    plan = ask(usual=usual, limits=only_the_ban).json()
    assert plan["pattern"] == [] and all(d["blocks"] == [] for d in plan["days"])


def test_no_weather_is_an_honest_503():
    response = ask(site={"key": "kuwait_city"})  # no sample forecast is committed for Kuwait
    assert response.status_code == 503
    assert "no sample forecast" in message(response)


def test_a_provider_outage_never_turns_into_a_plan(monkeypatch):
    def down(_site):
        raise WeatherUnavailable("weather service timed out")

    monkeypatch.setattr(planning.LIVE, "forecast", down)
    monkeypatch.setattr(planning.LIVE, "last_summer", down)
    assert ask().status_code == ask("/site-check").status_code == 503


def test_names_cannot_break_the_printed_card():
    body = ask(
        replay=True, site={"key": "dubai", "name": "  Tower\n\u202e 9 "}, emergency_contact="1\n2",
    ).json()
    card = body["days"][0]["notices"]["en"]["text"]
    assert card.splitlines()[0].startswith("Heat plan · Tower 9 · ")
    assert "call 1 2." in card


def test_nothing_a_customer_types_is_logged(capfd):
    secret = "Zebra-Tower-77"
    assert ask(site={"key": "dubai", "name": secret}, emergency_contact="0501234567").status_code == 200
    out, err = capfd.readouterr()
    assert secret not in out + err and "0501234567" not in out + err


def test_repeat_questions_reuse_the_heat_grid():
    planning._grids.clear()
    for hours in (3, 4, 5):
        tasks = [QUESTION["tasks"][0] | {"hours": hours}]
        assert ask(replay=True, tasks=tasks).status_code == 200
    assert len(planning._grids) == 1


def test_answers_are_worked_out_one_at_a_time_and_the_weather_is_fetched_before(monkeypatch):
    everyone_is_fetching = threading.Barrier(5)
    working, most = [], []

    def work(*_):
        working.append(1)
        most.append(len(working))
        time.sleep(0.01)
        working.pop()
        return {}

    for name in ("_plan", "_site_check"):
        monkeypatch.setattr(planning, name, work)
    for name in ("forecast", "last_summer"):
        monkeypatch.setattr(planning.LIVE, name, lambda site: everyone_is_fetching.wait(timeout=10))
    asked = [
        (planning.plan, planning.PlanQuestion.model_validate(QUESTION)),
        (planning.site_check, planning.ShiftQuestion.model_validate(QUESTION)),
    ] * 3
    with ThreadPoolExecutor(5) as people:
        assert list(people.map(lambda a: a[0](a[1]), asked[:5])) == [{}] * 5
    assert max(most) == 1


def test_the_live_board_never_waits_for_a_report_and_a_long_line_is_turned_away(monkeypatch):
    done, started = threading.Event(), threading.Event()

    def long_report(*_):
        started.set()
        assert done.wait(timeout=20)
        return {}

    monkeypatch.setattr(planning, "_site_check", long_report)
    monkeypatch.setattr(planning, "_ROOM", threading.BoundedSemaphore(5))
    ask = planning.ShiftQuestion.model_validate(QUESTION)
    with ThreadPoolExecutor(5) as people:
        waiting = [people.submit(planning.site_check, ask) for _ in range(5)]
        try:
            assert started.wait(timeout=20)
            while planning._ROOM._value:
                time.sleep(0.01)
            busy = client.post("/plan", json=QUESTION)
            assert busy.status_code == 503 and busy.headers["retry-after"] == "60" and "busy" in busy.json()["detail"]
            live = client.post("/live", json={k: v for k, v in QUESTION.items() if k != "replay_from"})
            assert live.status_code == 200
        finally:
            done.set()
        assert [x.result(timeout=20) for x in waiting] == [{}] * 5


def test_a_meeting_can_open_the_plan_together(monkeypatch):
    everyone = threading.Barrier(25)

    def ask(_):
        everyone.wait(timeout=20)
        return client.post("/plan", json=QUESTION).status_code

    with ThreadPoolExecutor(25) as people:
        assert list(people.map(ask, range(25))) == [200] * 25


def test_nobody_waits_for_long(monkeypatch):
    monkeypatch.setattr(planning, "PATIENCE_S", 0.05)
    with planning._turn():
        busy = client.post("/plan", json=QUESTION)
    assert busy.status_code == 503 and "busy" in busy.json()["detail"]
    assert client.post("/plan", json=QUESTION).status_code == 200


@pytest.mark.parametrize("path", ["/plan", "/site-check"])
@pytest.mark.parametrize("old, new", [
    ('"meter_offset_c": 0.5', '"meter_offset_c": NaN'),
    ('"hours": 3', '"hours": NaN'),
    ('"hours": 3', '"hours": Infinity'),
])
def test_a_number_that_is_not_a_number_is_refused(path, old, new):
    question = copy.deepcopy(QUESTION) | {"meter_offset_c": 0.5}
    if path == "/site-check":
        question.pop("replay_from", None)
    body = json.dumps(question)
    assert old in body
    response = client.post(
        path, content=body.replace(old, new, 1), headers={"content-type": "application/json"}
    )
    assert response.status_code == 422, response.text
