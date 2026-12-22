"""HeatGuard: heat-aware shift planning for outdoor crews in the Gulf.

Keeps the midday work ban as a hard floor and adds what a fixed calendar cannot do:
limits that follow the weather, shifts moved into cooler hours, a tamper-evident
record, and an impact estimate with its assumptions on show.
"""
from __future__ import annotations

import os

# The strain model runs in numba's parallel mode. On a machine without OpenMP, numba
# falls back to a thread pool that aborts the process when two requests call it at the
# same time. One thread is safe on every layer, and our arrays are too small to gain
# from more. Must be set before numba is first imported.
os.environ.setdefault("NUMBA_NUM_THREADS", "1")

from .scheduler import build_conditions, decide, live_signal, schedule
from .types import (
    Advisory,
    Conditions,
    HydrationTarget,
    MetabolicCategory,
    Posture,
    Signal,
    Site,
    Weather,
    Worker,
    WorkRestCycle,
)
from .wbgt import estimate_wbgt, from_measured

__version__ = "0.1.0"

__all__ = [
    "Advisory",
    "Conditions",
    "HydrationTarget",
    "MetabolicCategory",
    "Posture",
    "Signal",
    "Site",
    "Weather",
    "Worker",
    "WorkRestCycle",
    "build_conditions",
    "decide",
    "estimate_wbgt",
    "from_measured",
    "live_signal",
    "schedule",
    "__version__",
]
