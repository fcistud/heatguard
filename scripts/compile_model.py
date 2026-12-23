"""Ask one question of each kind, so that the body-heat model is compiled into NUMBA_CACHE_DIR.

The Dockerfile runs this. A new copy of the server then has nothing to compile, which saves the
first visitor about six seconds.
"""
from datetime import date

from heatguard import planning, service

QUESTION = {
    "site": {"key": "dubai"},
    "usual": {"start_min": 360, "end_min": 1080, "break_start_min": 660, "break_min": 240},
    "tasks": [{"name": "Work", "intensity": "heavy", "place": "sun", "hours": 8}],
}

planning.site_check(planning.ShiftQuestion(**QUESTION))
planning.plan(planning.PlanQuestion(**QUESTION, replay=True))
service.hour_advisory("dubai", date.fromisoformat(service.available_days("dubai")[0]), 12, "veteran", 0, None, None)
