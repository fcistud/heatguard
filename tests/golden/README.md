# Golden masters (`tests/golden/`)

Byte-stable reference outputs for the four demo sites (`dubai`, `riyadh`,
`abu_dhabi`, `doha`). Capture and compare with:

```bash
uv sync --frozen --extra api --extra ml --extra dev
heatguard golden capture   # opt-in write path — never run casually
heatguard golden check     # regenerate to a temp dir and byte-compare
```

## Canonical serialization

See `docs/TESTING.md`. Floats use shortest round-trip (`.17g`); equality is a
byte comparison of the committed JSON files.

## WO-008 re-baseline (Python 3.12) — reviewer sign-off required

**Date:** 2026-08-01  
**Interpreter:** Python 3.12.13  
**Pins unchanged:** `numpy==1.26.4`, `pythermalcomfort==4.0.1`, `thermofeel==2.2.0`

### Investigation

On 3.12, `heatguard golden check` against the 3.11-captured tree reported:

| Artifact | Sites | Nature |
|----------|-------|--------|
| `MANIFEST.json` | all four | `python_version` `3.11.15` → `3.12.13` only (package pins identical) |
| `impact_economics_sensitivity.json` | dubai, riyadh | Season aggregate `heatguard_work_hours_per_worker` drifted by **+0.1 h** (492.7→492.8 dubai; 795.3→795.4 riyadh) |
| All other artifacts | all four | **Byte-identical** (hourly WBGT/signals, focus day, forecast, compliance chain) |

Root cause: float accumulation / 1-decimal rounding of season work-hour totals under
CPython 3.12 vs 3.11. No ACGIH work-rest table boundary, broadcast signal, PHS
hydration, or compliance hash changed.

### Justification for re-baseline

Engine science is unchanged. Re-capture on 3.12 updates MANIFEST interpreter
metadata and the two season-total fields so the required golden-parity gate can
run on the production interpreter. Pre-migration 3.11 artifacts remain in git
history (`golden-masters` / PR #15).

Regeneration command used:

```bash
uv run --python 3.12 heatguard golden capture
uv run --python 3.12 heatguard golden check   # OK
```

## Heat-input corrections re-baseline — reviewer sign-off required

**Date:** 2026-12-22  
**Interpreter:** Python 3.12.3 (Linux)  
**Pins unchanged:** `numpy==1.26.4`, `pythermalcomfort==4.0.1`, `thermofeel==2.2.0`  
**Weather cache unchanged:** `data/cache/` is byte-identical

Unlike WO-008, this one changes the science. Every file for all four sites moves, because the
heat estimate for every daylight hour moves. Please review it as a safety change.

### What was wrong

| # | Defect | Effect |
|---|--------|--------|
| 1 | Open-Meteo stamps radiation as the mean of the **preceding** hour. The engine read the 07:00 row as 07:00–08:00, so it paired each hour with the previous hour's sun and with the temperature at its start. | WBGT 1–2 °C too low from 07:00 to 10:00 and up to 1.8 °C too high from 16:00 to 19:00. Against half-hour interpolation the hourly error falls from 1.1–1.3 °C to 0.03–0.09 °C RMSE. |
| 2 | `thermofeel` takes the direct beam as a 0–1 **fraction**. It was given W/m², which it clamps to 0.9. | Every daylight hour was treated as 90% direct sun, hazy or not. |
| 3 | Midday bans were tested at the first minute of each hour. | In the UAE and Oman the 12:00 row read as lawful although the ban starts at 12:30. In every country the lawful hour that starts as the ban ends read as banned. |
| 4 | The ISO 7933 strain model returns nothing when vapour pressure is outside 0.5–4.5 kPa. | The core-temperature check was silently off in very dry and very humid hours (110 of 1,605 daytime hours in Riyadh). Vapour pressure is now clamped to that range, like the other inputs. |
| 5 | Heavy and very heavy work were allowed without rest where the published table gives no criterion for it. | Now capped at the highest published share (45 and 30 minutes an hour) until WBGT is under the Action Limit. |
| 6 | The forecast summary joined separate days into one "recommended shift". | Riyadh read "Start at 05:00, finish by 19:00" across a banned midday. It now names one day and its longest lawful stretch. |
| 7 | The season total of HeatGuard work hours included time inside the ban when the conditions were within limits. | Riyadh was credited with 76 hours per worker that nobody may work. Banned time no longer counts. |
| 8 | The cost-benefit headline left out the lawful hours the signals stop. | Three new fields state it: `hours_given_up_value` and `net_if_crew_works_through_lo` / `_hi`. It is larger than the whole claimed benefit in every demo city. |

Tests that fail on the old code: `test_openmeteo_alignment`, `test_wbgt`, `test_calendar_ban`,
`test_hydration`, `test_worktables`, `test_api`, `test_economics`.

### What it changes on the demo day

Signals for an acclimatized worker on heavy work, old → new:

| Site | Hours that move |
|------|-----------------|
| Dubai | 09:00 work → rest; 11:00 and 12:00 rest → **stop**; 16:00 rest → work |
| Riyadh | 11:00 and 12:00 work → rest; 14:00 rest → work |
| Abu Dhabi | 07:00 rest → **stop**; 18:00 stop → rest; 19:00 rest → work |
| Doha | 06:00 rest → **stop**; 16:00, 17:00 and 18:00 stop → rest |

The old engine was too permissive in the morning and too strict in the late afternoon.

### What it changes over the season (100 workers)

| | Dubai | Riyadh | Abu Dhabi | Doha |
|---|---|---|---|---|
| Hours above limits | 1516 → 1577 | 255 → 314 | 1611 → 1640 | 1287 → 1332 |
| … missed by the ban | 1237 → 1298 | 97 → 164 | 1332 → 1361 | 437 → 504 |
| Share covered by the ban | 18.4 → 17.7% | 62.0 → 47.8% | 17.3 → 17.0% | 66.0 → 62.2% |
| Lawful work hours per worker inside limits | 492.8 → 402.7 | 795.4 → 622.3 | 425.9 → 355.2 | 275.8 → 211.8 |
| Hours under the ban alone | 1791 → 1837.5 | 1233 → 1326 | 1791 → 1837.5 | 747 → 792 |

Cost-benefit figures fall with the work hours (Dubai return 3.3–5.3× → 3.0–4.6×, Riyadh 7.3–10.4× →
5.4–7.8×) and should not be quoted. For 100 people in Dubai the hours stopped are worth $538,000 at the
model's own hourly value, against a claimed benefit of $28,000–44,000. `docs/ROI_AND_CLAIMS.md` says
what can be claimed instead.

### Regeneration

```bash
heatguard golden capture
heatguard golden check   # OK
```
