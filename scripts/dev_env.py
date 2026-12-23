#!/usr/bin/env python3
"""Print the settings the API needs to boot locally, as shell ``export`` lines.

The API refuses to start without its boundary secrets. For local use these are the synthetic
values the tests use: anyone can read them in this repository, so never deploy with them.
Anything already set in your shell wins.

    source <(python3 scripts/dev_env.py)
"""
from __future__ import annotations

import json
import os
import shlex
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures"


def dev_settings() -> dict[str, str]:
    keys = json.loads((FIXTURES / "api_key_digests.json").read_text(encoding="utf-8"))
    session = json.loads((FIXTURES / "session_tokens.json").read_text(encoding="utf-8"))
    compact = {"separators": (",", ":")}
    return {
        "HEATGUARD_API_KEY_PEPPER": keys["pepper"],
        "HEATGUARD_API_KEY_DIGESTS": json.dumps(keys["bundle"], **compact),
        "HEATGUARD_SESSION_SIGNING_SECRET": session["signing_secret"],
        "HEATGUARD_SESSION_KID": session["kid"],
        "HEATGUARD_IDENTITY_SNAPSHOT": json.dumps(session["principals"], **compact),
        "HEATGUARD_IDENTITY_OBJECT_URI": (
            FIXTURES / "identity" / "heatguard-identity-test.db"
        ).as_uri(),
        # Real weather for any place. Set it to 0 to work offline with the committed samples.
        "HEATGUARD_LIVE_WEATHER": "1",
    }


def main() -> None:
    for name, value in dev_settings().items():
        if name not in os.environ:
            print(f"export {name}={shlex.quote(value)}")


if __name__ == "__main__":
    main()
