"""How far a point is from each Gulf state.

The country a site picks decides which midday ban binds it, so a wrong pick must be caught
before a plan is made. Rough borders are enough for that.
"""
from __future__ import annotations

import json
from functools import lru_cache

import numpy as np

from ._paths import data_file

_KM_PER_DEGREE = 111.2


@lru_cache(maxsize=1)
def _rings() -> dict[str, tuple[np.ndarray, ...]]:
    doc = json.loads(data_file("gcc_borders.json").read_text(encoding="utf-8"))
    return {
        country: tuple(np.array(ring, dtype=float) for ring in rings)
        for country, rings in doc["countries"].items()
    }


def _ring_distance_km(ring: np.ndarray, lat: float, lon: float) -> float:
    """Zero inside the ring, else the distance to its nearest edge, on a local flat map."""
    x = (ring[:, 1] - lon) * np.cos(np.radians(lat)) * _KM_PER_DEGREE
    y = (ring[:, 0] - lat) * _KM_PER_DEGREE
    x2, y2 = np.roll(x, -1), np.roll(y, -1)
    dx, dy = x2 - x, y2 - y
    straddles = (y > 0) != (y2 > 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        crossing = x - y * dx / dy
    if np.count_nonzero(straddles & (crossing > 0)) % 2:
        return 0.0
    along = np.clip(-(x * dx + y * dy) / np.maximum(dx * dx + dy * dy, 1e-12), 0.0, 1.0)
    return float(np.hypot(x + along * dx, y + along * dy).min())


def distances_km(lat: float, lon: float) -> dict[str, float]:
    """Kilometres from a point to each Gulf state; zero for the one it is in."""
    return {
        country: min(_ring_distance_km(r, lat, lon) for r in rings)
        for country, rings in _rings().items()
    }
