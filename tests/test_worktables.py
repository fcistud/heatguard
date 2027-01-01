from __future__ import annotations

import math
import re
from pathlib import Path

import pytest

from heatguard import worktables as wt
from heatguard.types import MetabolicCategory as MC

ACC = True
UNACC = False


def frac(wbgt, cat, acc=ACC):
    return wt.work_fraction(wbgt, cat, acc)[0]


def test_published_tlv_values():
    assert wt.WBGT_TLV[MC.LIGHT] == {"100": 31.0, "75": 31.0, "50": 32.0, "25": 32.5}
    assert wt.WBGT_TLV[MC.MODERATE] == {"100": 28.0, "75": 29.0, "50": 30.0, "25": 31.5}
    assert wt.WBGT_TLV[MC.HEAVY]["100"] is None and wt.WBGT_TLV[MC.HEAVY]["75"] == 27.5
    assert wt.WBGT_TLV[MC.VERY_HEAVY]["100"] is None and wt.WBGT_TLV[MC.VERY_HEAVY]["50"] == 28.0


def test_step_mapping_boundaries_moderate():
    # moderate acclimatized: 100->28, 75->29, 50->30, 25->31.5 (inclusive ceilings)
    assert frac(20.0, MC.MODERATE) == 1.00      # below screening
    assert frac(28.0, MC.MODERATE) == 1.00      # exactly the 100% ceiling
    assert frac(28.1, MC.MODERATE) == 0.75
    assert frac(29.0, MC.MODERATE) == 0.75
    assert frac(30.0, MC.MODERATE) == 0.50
    assert frac(31.5, MC.MODERATE) == 0.25
    assert frac(31.6, MC.MODERATE) == 0.00      # above 25% ceiling -> STOP


def test_heavy_tlv_and_al_step_edges():
    """Heavy TLV/AL adjacent pins — inclusive ceiling semantics."""
    # The table publishes no criterion for continuous heavy work, so 45 min/h is the
    # most it supports until WBGT is under the Action Limit (24.0).
    assert frac(27.49, MC.HEAVY, ACC) == 0.75
    assert frac(24.0, MC.HEAVY, ACC) == 0.75
    assert frac(23.99, MC.HEAVY, ACC) == 1.00
    assert frac(27.5, MC.HEAVY, ACC) == 0.75
    assert frac(27.51, MC.HEAVY, ACC) == 0.50
    assert frac(29.0, MC.HEAVY, ACC) == 0.50
    assert frac(29.01, MC.HEAVY, ACC) == 0.25
    assert frac(30.5, MC.HEAVY, ACC) == 0.25
    assert frac(30.51, MC.HEAVY, ACC) == 0.00
    # Action Limit (unacclimatized) is stricter at the same WBGT
    assert frac(23.99, MC.HEAVY, UNACC) == 1.00
    assert frac(24.0, MC.HEAVY, UNACC) == 0.75
    assert frac(25.5, MC.HEAVY, UNACC) == 0.50
    assert frac(28.0, MC.HEAVY, UNACC) == 0.25
    assert frac(28.01, MC.HEAVY, UNACC) == 0.00


def test_dashed_cells_cap_work_at_the_highest_published_allocation():
    # very-heavy has "--" at 100% and 75%; min listed threshold is 28.0 (50/50)
    assert frac(20.0, MC.VERY_HEAVY) == 1.00    # under the Action Limit: no heat stress
    assert frac(24.49, MC.VERY_HEAVY) == 1.00
    assert frac(24.5, MC.VERY_HEAVY) == 0.50    # "--" is not permission for more
    assert frac(27.9, MC.VERY_HEAVY) == 0.50
    assert frac(28.0, MC.VERY_HEAVY) == 0.50
    assert frac(30.0, MC.VERY_HEAVY) == 0.25
    assert frac(30.1, MC.VERY_HEAVY) == 0.00


@pytest.mark.parametrize("cat", [MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY])
@pytest.mark.parametrize("acclimatized", [ACC, UNACC])
def test_allowed_work_never_rises_with_heat(cat, acclimatized):
    shares = [frac(15 + i / 20, cat, acclimatized) for i in range(500)]
    assert shares[0] == 1.0 and shares[-1] == 0.0
    assert all(b <= a for a, b in zip(shares, shares[1:]))


def test_unacclimatized_never_gets_more_than_acclimatized():
    for cat in (MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY):
        for i in range(500):
            wbgt = 15 + i / 20
            assert frac(wbgt, cat, UNACC) <= frac(wbgt, cat, ACC), (cat, wbgt)


def test_action_limit_is_stricter_than_tlv_everywhere():
    for cat in (MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY):
        for key in ("100", "75", "50", "25"):
            tlv = wt.WBGT_TLV[cat][key]
            al = wt.WBGT_AL[cat][key]
            if tlv is not None and al is not None:
                assert al < tlv, f"AL not stricter for {cat} {key}: AL={al} TLV={tlv}"


def test_unacclimatized_more_conservative_at_same_wbgt():
    # at WBGT 27, moderate: acclimatized allows full, unacclimatized restricts
    assert frac(27.0, MC.MODERATE, ACC) == 1.00
    assert frac(27.0, MC.MODERATE, UNACC) <= 0.50


def test_work_rest_cycle_minutes():
    cyc = wt.work_rest_cycle(30.0, MC.MODERATE, ACC)  # 50% work
    assert cyc.work_fraction == 0.50
    assert cyc.work_min_per_hour == 30 and cyc.rest_min_per_hour == 30
    assert cyc.table == "TLV"
    stop = wt.work_rest_cycle(40.0, MC.MODERATE, ACC)
    assert stop.work_fraction == 0.0 and stop.work_min_per_hour == 0


def test_risk_score_monotonic_and_bounded():
    lo = wt.risk_score(20.0, MC.MODERATE, ACC)
    mid = wt.risk_score(29.5, MC.MODERATE, ACC)
    hi = wt.risk_score(40.0, MC.MODERATE, ACC)
    assert lo == 0.0 and hi == 1.0
    assert 0.0 < mid < 1.0
    assert lo <= mid <= hi


def test_met_units_in_phs_valid_window_for_work_categories():
    # moderate/heavy/very-heavy must be inside PHS validity [1.72, 7.74]
    for cat in (MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY):
        assert 1.72 <= wt.met_for_category(cat) <= 7.74


@pytest.mark.parametrize("acclimatized", [ACC, UNACC])
@pytest.mark.parametrize("cat", [MC.LIGHT, MC.MODERATE, MC.HEAVY, MC.VERY_HEAVY])
def test_the_highest_reading_is_the_table_read_backwards(cat, acclimatized):
    """For any meter reading, "up to" says yes exactly when the table does."""
    for work_min in (15, 20, 30, 40, 45, 50, 60):
        up_to = wt.highest_wbgt(work_min, cat, acclimatized)
        for tenths in range(200, 360):
            reading = tenths / 10
            assert (reading <= up_to) == (60 * frac(reading, cat, acclimatized) >= work_min), (work_min, reading)


# NIOSH 2016-106 (US public domain) gives the same limits as a formula of the work rate, in watts.
WATTS = {MC.LIGHT: 180, MC.MODERATE: 300, MC.HEAVY: 415, MC.VERY_HEAVY: 520}


def niosh(share: float, cat: MC, used_to_heat: bool) -> float:
    watts = math.log10(share * WATTS[cat] + (1 - share) * 115)
    return 56.7 - 11.5 * watts if used_to_heat else 59.9 - 14.1 * watts


@pytest.mark.parametrize(("table", "used_to_heat"), [(wt.WBGT_TLV, True), (wt.WBGT_AL, False)])
def test_every_limit_is_close_to_the_public_formula(table, used_to_heat):
    gaps = [abs(limit - niosh(int(share) / 100, cat, used_to_heat))
            for cat, row in table.items() for share, limit in row.items() if limit is not None]
    assert len(gaps) == 13 and max(gaps) < 0.25


def test_the_website_prints_the_public_formula_and_not_the_copyrighted_table():
    page = (Path(__file__).parents[1] / "website/science.html").read_text()
    rows = re.findall(r"<tr><th scope=\"row\">Work (?:all hour|(\d+) min)</th>(.*?)</tr>", page.split('id="niosh"')[1])
    assert len(rows) == 4
    for minutes, cells in rows:
        share = int(minutes or 60) / 60
        shown = re.findall(r">([\d.]+|–)</td>", cells)
        for cat, cell in zip(WATTS, shown, strict=True):
            listed = wt.WBGT_TLV[cat][str(round(share * 100))]
            assert cell == ("–" if listed is None else f"{niosh(share, cat, True):.1f}")
