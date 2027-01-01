"""Headers on every reply, the size of a question, and what is kept out of public view."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from heatguard.api import app
from heatguard.headers import MOST_BYTES

client = TestClient(app)
FIXTURES = Path(__file__).resolve().parents[1] / "web" / "src" / "test" / "fixtures"


def test_every_reply_says_how_it_may_be_used():
    for reply in (client.get("/sites"), client.get("/nothing-here"), client.get("/")):
        assert reply.headers["x-content-type-options"] == "nosniff"
        assert "frame-ancestors 'none'" in reply.headers["content-security-policy"]
        assert reply.headers["strict-transport-security"] and reply.headers["referrer-policy"]


def test_long_replies_are_sent_compressed():
    assert client.get("/", headers={"accept-encoding": "gzip"}).headers["content-encoding"] == "gzip"


def test_a_question_has_a_limit():
    assert client.post("/live", content=b"x" * (MOST_BYTES + 1)).status_code == 413


@pytest.mark.parametrize("path", [
    "/impact/dubai", "/economics/dubai", "/sensitivity/dubai", "/scale/dubai", "/backtest", "/demos", "/demo/dubai",
    "/timeline/dubai/2025-07-15", "/hour/dubai/2025-07-15/10", "/forecast/dubai", "/compliance/dubai/export",
    "/policy/corpus", "/policy/demo-questions",
])
def test_what_the_product_does_not_use_is_not_served_to_the_public(monkeypatch, path):
    assert client.get(path).status_code == 200
    monkeypatch.setenv("HEATGUARD_ENV", "production")
    assert client.get(path).status_code == 404
    monkeypatch.setenv("HEATGUARD_WORKING_NOTES", "1")
    assert client.get(path).status_code == 200


def test_the_public_server_never_scores_one_persons_risk(monkeypatch):
    """That score would be a health judgement about one worker, in the employer's hands."""
    one_worker = {"tdb": 40, "rh": 40, "age": 55, "has_comorbidity": True}
    assert "personal_risk_score" in client.post("/decide", json=one_worker).json()["advisory"]

    monkeypatch.setenv("HEATGUARD_ENV", "production")
    assert client.post("/decide", json=one_worker).status_code == 404
    for name in ("live", "plan", "site_check"):
        asked = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
        assert asked["question"]["crew"].keys() == {"size", "new_arrivals", "new_arrival_day"}
        answer = client.post(asked["path"], json=asked["question"])
        assert answer.status_code == 200 and "risk" not in answer.text
