"""The website shows an address to write to when the deployment gives one."""
from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from heatguard.api import app
from heatguard.website import ENV_CONTACT

LANDING = Path(__file__).resolve().parents[1] / "landing"
PAGES = {"/": "index.html", "/trial.html": "trial.html"}


@pytest.fixture
def web():
    return TestClient(app)


@pytest.mark.parametrize("url, name", PAGES.items())
def test_without_an_address_the_pages_are_the_files(web, monkeypatch, url, name):
    monkeypatch.delenv(ENV_CONTACT, raising=False)
    assert web.get(url).content == (LANDING / name).read_bytes()


@pytest.mark.parametrize("url, name", PAGES.items())
def test_the_address_goes_into_every_page(web, monkeypatch, url, name):
    monkeypatch.delenv(ENV_CONTACT, raising=False)
    before = web.get(url)
    monkeypatch.setenv(ENV_CONTACT, ' hello@example.com"><script> ')
    page = web.get(url, headers={"If-None-Match": before.headers["etag"]})  # a browser that was here before
    assert page.status_code == 200 and page.headers["content-type"] == "text/html; charset=utf-8"
    line = '<meta name="contact" content="hello@example.com&quot;&gt;&lt;script&gt;" />'
    assert page.text == (LANDING / name).read_text(encoding="utf-8").replace('<meta name="contact" content="" />', line)
    assert line in page.text


def test_other_files_stay_as_they_are(web, monkeypatch):
    monkeypatch.setenv(ENV_CONTACT, "hello@example.com")
    assert web.get("/favicon.svg").content == (LANDING / "favicon.svg").read_bytes()
    assert web.get("/nothing.html").status_code == 404
