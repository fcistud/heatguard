"""The public website: plain files, and the address that visitors can write to.

The address is given at deployment (``HEATGUARD_CONTACT``), so that it stands in no public file. Without one the pages
don't show their contact button.
"""
from __future__ import annotations

import os
from html import escape
from pathlib import Path

from starlette.responses import HTMLResponse, Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

ENV_CONTACT = "HEATGUARD_CONTACT"
_NOBODY = '<meta name="contact" content="" />'


class Website(StaticFiles):
    def file_response(
        self, full_path: str | os.PathLike[str], stat_result: os.stat_result, scope: Scope, status_code: int = 200
    ) -> Response:
        contact = os.environ.get(ENV_CONTACT, "").strip()
        if not contact or Path(full_path).suffix != ".html":
            return super().file_response(full_path, stat_result, scope, status_code)
        # Always sent whole: a browser that kept the page from before would otherwise never see the address.
        page = Path(full_path).read_text(encoding="utf-8")
        return HTMLResponse(page.replace(_NOBODY, f'<meta name="contact" content="{escape(contact)}" />'), status_code)
