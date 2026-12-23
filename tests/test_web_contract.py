"""The dashboard renders saved answers in its own tests; the API must still answer that way.

Shapes are compared, not figures, so a change to the engine does not churn the fixtures.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from heatguard.api import app

FIXTURES = Path(__file__).resolve().parents[1] / "web" / "src" / "test" / "fixtures"
client = TestClient(app)


def _shape(value, at="", out=None) -> dict[str, set[str]]:
    """Every path in a payload with the kinds of value found there. List items share a path."""
    out = {} if out is None else out
    kind = "number" if isinstance(value, (int, float)) and not isinstance(value, bool) else type(value).__name__
    out.setdefault(at, set()).add(kind)
    items = value.items() if isinstance(value, dict) else [("[]", v) for v in value] if isinstance(value, list) else []
    for key, child in items:
        _shape(child, f"{at}.{key}", out)
    return out


@pytest.mark.parametrize("name", ["plan", "site_check", "live"])
def test_the_api_still_answers_in_the_shape_the_dashboard_renders(name):
    saved = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    answer = client.post(saved["path"], json=saved["question"])
    assert answer.status_code == 200, answer.text
    assert _shape(answer.json()) == _shape(saved["answer"]), (
        "run scripts/capture_web_fixtures.py and update web/src/types.ts"
    )
