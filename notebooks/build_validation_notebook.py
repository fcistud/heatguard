"""Write notebooks/heatguard_validation.ipynb from source cells.

Run:  python notebooks/build_validation_notebook.py
      python notebooks/build_validation_notebook.py --output /tmp/out.ipynb

To fill in the outputs, run the notebook afterwards (``jupyter nbconvert --execute --inplace``).
"""
from __future__ import annotations

import argparse
from pathlib import Path

import nbformat as nbf

HERE = Path(__file__).resolve().parent


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--output",
        type=Path,
        default=HERE / "heatguard_validation.ipynb",
        help="Where to write the notebook",
    )
    return p.parse_args(argv)


_ARGS = _parse_args()
OUT = _ARGS.output

nb = nbf.v4.new_notebook()
cells: list = []


def md(text: str) -> None:
    cells.append(nbf.v4.new_markdown_cell(text.strip("\n"), id=f"cell-{len(cells):02d}"))


def code(src: str) -> None:
    cells.append(nbf.v4.new_code_cell(src.strip("\n"), id=f"cell-{len(cells):02d}"))


md(r"""
# How HeatGuard gets its numbers

This notebook goes from one hour of weather to a whole shift, then to a summer in seven cities, on
recorded Gulf weather that comes with the repository. It needs no network.

It shows that the software does what we say. It does not show that a shift planned this way works on a
site. Nobody has tested that yet. See [what we claim](../docs/ROI_AND_CLAIMS.md).
""")

code(r"""
import json
import logging
import os
import sys
from datetime import date
from pathlib import Path

ROOT = next(p for p in [Path.cwd(), *Path.cwd().parents] if (p / "pyproject.toml").exists())
sys.path.insert(0, str(ROOT / "src"))
os.environ["HEATGUARD_LIVE_WEATHER"] = "0"
logging.disable(logging.CRITICAL)

import matplotlib.pyplot as plt

from heatguard import planning, service

USUAL, MOVED, BAN, INK, GRID = "#64748b", "#2563eb", "#e2e8f0", "#0f172a", "#e2e8f0"
plt.rcParams.update({
    "figure.dpi": 110, "font.size": 10, "text.color": INK, "axes.edgecolor": GRID,
    "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
    "axes.titleweight": "bold", "axes.titlelocation": "left",
})

def clock(minute):
    return f"{minute // 60:02d}:{minute % 60:02d}"
""")

md(r"""
## 1. One hour

Seven in the morning, 33 °C and humid, for someone used to the heat and for someone on their first day. The advice
is the strictest of three limits: the ACGIH table, the build-up for new arrivals and the ISO 7933 body
model.
""")

code(r"""
for who, new in [("Used to the heat", False), ("First day", True)]:
    r = service.decide_one("riyadh", tdb=33, rh=40, solar=300, hour=7, intensity="heavy",
                           days_on_job=0 if new else 120, acclimatized=not new)
    a = r["advisory"]
    print(f"{who}: {a['cycle']['work_min_per_hour']} min work, {a['cycle']['rest_min_per_hour']} min rest "
          f"at {a['wbgt_c']:.1f} °C WBGT")
    print("  ", a["rationale"])
""")

md(r"""
## 2. One day, hour by hour

Heavy work in Dubai on two days in 2025. In May there is no midday ban. In July there is, but the limits
stop heavy work well before it starts.
""")

code(r"""
days = {"16 May 2025": date(2025, 5, 16), "15 July 2025": date(2025, 7, 15)}
fig, axes = plt.subplots(1, 2, figsize=(11, 3.4), sharey=True)
for ax, (title, day) in zip(axes, days.items()):
    rows = service.timeline_for_day("dubai", day, intensity="heavy")["rows"]
    work = [r["veteran"]["cycle"]["work_min_per_hour"] for r in rows]
    if any(r["banned"] for r in rows):
        ax.axvspan(12.5, 15, color=BAN, zorder=0)
        ax.text(13.75, 57, "Midday\nban", ha="center", va="top", fontsize=9)
    ax.bar([r["hour"] + 0.5 for r in rows], work, width=0.86, color=USUAL)
    ax.set_title(title)
    ax.set_xticks(range(6, 21, 2), [f"{h:02d}:00" for h in range(6, 21, 2)])
    ax.set_yticks([0, 15, 30, 45, 60])
    ax.grid(axis="y", color=GRID, lw=0.8)
    ax.set_axisbelow(True)
    ax.tick_params(length=0)
axes[0].set_ylabel("Minutes of heavy work an hour")
fig.suptitle("Heavy work that fits inside the limits, Dubai", x=0.01, ha="left", fontsize=12, fontweight="bold")
plt.tight_layout()
plt.show()
""")

md(r"""
## 3. One shift

The planner takes the site's usual shift, how far it can move and the jobs. It finds the start, break and
job order that fit the most work, and never uses banned hours. Here is 15 July 2025.
""")

code(r"""
question = {
    "site": {"key": "dubai", "name": ""},
    "usual": {"start_min": 360, "end_min": 1080, "break_start_min": 660, "break_min": 240},
    "limits": {"earliest_min": 240, "latest_min": 1200, "split_ok": True},
    "tasks": [
        {"name": "Rebar and formwork", "intensity": "heavy", "place": "sun", "hours": 3},
        {"name": "Blockwork", "intensity": "moderate", "place": "sun", "hours": 3},
        {"name": "Snagging", "intensity": "light", "place": "sun", "hours": 2},
    ],
    "crew": {"size": 20, "new_arrivals": 0, "new_arrival_day": 0},
    "replay_from": "2025-07-15",
}
answer = planning.plan(planning.PlanQuestion.model_validate(question))
day = answer["days"][0]
print(answer["legal"]["description"])
print(f"Usual shift: {day['usual']['inside_h']} h of work inside the limits, out of {day['usual']['scheduled_h']:.0f}")
print(f"Plan: {', '.join(clock(b['start_min']) + ' to ' + clock(b['end_min']) for b in day['blocks'])}, "
      f"{day['inside_h']} h of work inside the limits\n")
print(f"{'Start':<7}{'Job':<20}{'Work':>6}{'Rest':>6}{'WBGT':>8}")
for s in day["slots"]:
    print(f"{clock(s['start_min']):<7}{s['task']:<20}{s['work_min']:>6}{s['rest_min']:>6}{s['wbgt_c']:>8}")
print(f"\nHighest core temperature in the model: {day['strain']['peak_core_c']} °C (limit 38)")
""")

md(r"""
## 4. One summer in seven cities

These are the figures we publish. `scripts/public_numbers.py` writes them and
`tests/test_public_numbers.py` checks them against the engine.
""")

code(r"""
cities = json.loads((ROOT / "data" / "public_numbers.json").read_text(encoding="utf-8"))["cities"]
rows = sorted(cities.values(), key=lambda c: c["fits_moved_h_per_day"])
fig, ax = plt.subplots(figsize=(9, 4.4))
for i, c in enumerate(rows):
    for dy, key, colour, label in [(0.19, "fits_moved_h_per_day", MOVED, "Shift moved"),
                                   (-0.19, "fits_today_h_per_day", USUAL, "At today's times")]:
        ax.barh(i + dy, c[key], height=0.34, color=colour, label=label if i == 0 else None)
        ax.text(c[key] + 0.08, i + dy, f"{c[key]} h", va="center", fontsize=9)
ax.set_yticks(range(len(rows)), [f"{c['city']}, {c['summer']}" for c in rows])
ax.set_xlim(0, 8)
ax.set_xticks(range(0, 9, 2), [f"{h} h" for h in range(0, 9, 2)])
ax.grid(axis="x", color=GRID, lw=0.8)
ax.set_axisbelow(True)
ax.tick_params(length=0)
ax.set_title("Hours of work a day that fit inside the limits, out of 8 scheduled")
ax.legend(loc="lower right", frameon=False)
plt.tight_layout()
plt.show()
""")

code(r"""
d = cities["dubai"]
print(f"Dubai, summer {d['summer']}, per person")
print(f"  scheduled                       {d['scheduled_h']:>6,} h")
print(f"  fits at today's times           {d['fits_today_h']:>6,} h")
print(f"  same times, hard jobs first     {d['fits_reordered_h']:>6,} h")
print(f"  shift moved                     {d['fits_moved_h']:>6,} h")
print(f"  past the limits at today's times{d['hours_past_limits']:>6,} h, "
      f"{d['hours_past_limits_before_ban_season']} of them before the ban season")
""")

md(r"""
A site that already stops for the heat gains the difference between the second line and the fourth. A site
that works through it loses hours by keeping to the limits, and loses fewer with the shift moved.

## 5. The same hours from weather stations

Our weather is modelled, so we worked the same days out again with the temperature, humidity and wind that
nearby stations measured. `scripts/station_check.py` repeats it from NOAA's archive.
""")

code(r"""
check = json.loads((ROOT / "data" / "station_check.json").read_text(encoding="utf-8"))
print(f"{'':<39}{'Our weather':>16}{'Station':>16}{'Our heat':>11}")
print(f"{'City':<13}{'Station':<26}{'today  moved':>16}{'today  moved':>16}{'too hot by':>11}")
for s in check["stations"]:
    ours, theirs = s["ours_h_per_day"], s["station_h_per_day"]
    print(f"{s['city']:<13}{s['station']:<26}{ours[0]:>9}{ours[1]:>7}{theirs[0]:>9}{theirs[1]:>7}"
          f"{s['wbgt_difference_c']:>8} °C")
t = check["summary"]
print(f"\nWithin 1 °C of the station {t['within_1c_pct']}% of the time, within 2 °C {t['within_2c_pct']}%")
""")

md(r"""
## 6. What this leaves out

- **The heat is an estimate.** Nobody has compared it with a heat meter on a building site.
- **The limits are for groups** of healthy people. They don't cover someone who is ill or on some medicines.
- **Nothing here is a health or money result.** An earlier version of this notebook reported injuries
  avoided and a return on investment. We have [withdrawn both](../docs/ROI_AND_CLAIMS.md#what-weve-withdrawn).
""")

nb["cells"] = cells
nb["metadata"] = {
    "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
    "language_info": {"name": "python"},
}
OUT.write_text(nbf.writes(nb), encoding="utf-8")
print(f"wrote {OUT}")
