"""The meter check on logs that we have: what the docs say about it, and the two examples on the page."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import meter_check as mc  # noqa: E402
import now_check as nc  # noqa: E402

from heatguard import meter_log  # noqa: E402

SAVED = json.loads(mc.OUT.read_text())


@pytest.mark.parametrize("name", ["doha", "singapore"])
def test_the_examples_are_what_the_server_would_answer(name):
    assert json.loads((mc.EXAMPLES / f"meter-{name}.json").read_text()) == json.loads(json.dumps(mc.examples()[name]))


def test_singapores_part_of_the_report_follows_from_the_saved_readings():
    again = mc.summary(mc.compare((i,)) for i in range(31))
    assert {k: v for k, v in SAVED["singapore"].items() if k != "days"} == again
    assert again["fair_logs"] == 17  # said on the page


def test_a_gulf_stations_log_counts_as_it_does_in_the_report():
    where = next(i for i, p in enumerate(nc.saved(2026)["places"]) if p["name"] == "Doha Intl")
    one = mc.summary([mc.compare((2026, where))])
    assert one["fair_logs"] == 1 and one["hours"] > 1800
    assert one["hourly"]["within_1c_pct"] == pytest.approx(SAVED["gulf"]["hourly"]["within_1c_pct"], abs=4)
    assert one["hourly"]["missed_pct"] < one["alone"]["missed_pct"] < 15
    assert SAVED["gulf"]["logs"] == 58 and SAVED["gulf"]["summers"] == [2024, 2025, 2026]


def test_a_log_passes_only_when_it_meets_every_mark():
    log, line = mc.compare((2026, 0))
    marks = mc._marks(log.starts, log.meter_c, log.meter_c, line)
    assert marks["pass"] and marks["missed"] == 0
    assert not mc._marks(log.starts, log.meter_c - 0.7, log.meter_c, line)["pass"]
    assert meter_log.MARKS["within_1c_pct"] == 70
