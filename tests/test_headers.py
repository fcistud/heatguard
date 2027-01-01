"""Headers on every reply, the size of a question, and what is kept out of public view."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from heatguard.api import app
from heatguard.headers import MOST_BYTES

client = TestClient(app)


def test_every_reply_says_how_it_may_be_used():
    for reply in (client.get("/sites"), client.get("/nothing-here"), client.get("/")):
        assert reply.headers["x-content-type-options"] == "nosniff"
        assert "frame-ancestors 'none'" in reply.headers["content-security-policy"]
        assert reply.headers["strict-transport-security"] and reply.headers["referrer-policy"]


def test_long_replies_are_sent_compressed():
    assert client.get("/", headers={"accept-encoding": "gzip"}).headers["content-encoding"] == "gzip"


def test_a_question_has_a_limit():
    assert client.post("/live", content=b"x" * (MOST_BYTES + 1)).status_code == 413


@pytest.mark.parametrize("path", ["/impact/dubai", "/economics/dubai", "/sensitivity/dubai", "/scale/dubai"])
def test_withdrawn_estimates_are_not_served_to_the_public(monkeypatch, path):
    assert client.get(path).status_code == 200
    monkeypatch.setenv("HEATGUARD_ENV", "production")
    assert client.get(path).status_code == 404
    monkeypatch.setenv("HEATGUARD_WORKING_NOTES", "1")
    assert client.get(path).status_code == 200
