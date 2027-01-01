#!/usr/bin/env python3
"""Save real API answers for the dashboard tests to render.

The questions come from the dashboard's own default form (``lib/question.ts``), so the pair
is a contract: ``web/src/test/contract.test.ts`` checks the form still asks these questions,
and ``tests/test_web_contract.py`` checks the API still answers in this shape.

    eval "$(python3 scripts/dev_env.py)"
    uv run --extra api python scripts/capture_web_fixtures.py
"""
from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from heatguard.api import app

HERE = Path(__file__).resolve().parents[1] / "web" / "src" / "test" / "fixtures"

SHIFT = {
    "site": {"key": "dubai", "name": ""},
    "usual": {"start_min": 360, "end_min": 1080, "break_start_min": 660, "break_min": 240},
    "limits": {"earliest_min": 240, "latest_min": 1200, "split_ok": True},
    "tasks": [
        {"name": "Rebar and formwork", "intensity": "heavy", "place": "sun", "hours": 3, "critical": False},
        {"name": "Blockwork", "intensity": "moderate", "place": "sun", "hours": 3, "critical": False},
        {"name": "Snagging", "intensity": "light", "place": "sun", "hours": 2, "critical": False},
    ],
    "crew": {"size": 50, "new_arrivals": 0, "new_arrival_day": -1},
    "meter_offset_c": 0,
    "clothing": "normal",
}
QUESTIONS = {
    "plan": ("/plan", SHIFT | {
        "replay": False, "meter_on_site": False, "emergency_contact": "", "past_readings": [],
    }),
    "site_check": ("/site-check", SHIFT),
    # A day in May, before the midday ban begins, on which the board shows every signal.
    "live": ("/live", SHIFT | {
        "today": None, "reading": None, "past_readings": [], "new_arrivals_from": None, "days_ahead": 0,
        "replay": True, "replay_on": "2025-05-17",
    }),
}


def main() -> None:
    client = TestClient(app)
    for name, (path, question) in QUESTIONS.items():
        answer = client.post(path, json=question)
        answer.raise_for_status()
        out = HERE / f"{name}.json"
        out.write_text(
            json.dumps({"path": path, "question": question, "answer": answer.json()},
                       ensure_ascii=False, separators=(",", ":")) + "\n",
            encoding="utf-8",
        )
        print(f"wrote {out.name}: {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
