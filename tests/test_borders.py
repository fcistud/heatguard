"""The country decides the law, so a wrong pick has to be caught."""
from __future__ import annotations

import pytest

from heatguard import borders
from heatguard.sites import get_site


@pytest.mark.parametrize(
    "key", ["riyadh", "dubai", "abu_dhabi", "doha", "kuwait_city", "muscat", "manama"]
)
def test_every_listed_city_is_inside_its_own_country_only(key):
    site = get_site(key)
    away = borders.distances_km(site.lat, site.lon)
    assert [c for c, km in away.items() if km == 0.0] == [site.country]


@pytest.mark.parametrize(("name", "lat", "lon", "country", "km"), [
    ("Palm Jumeirah, reclaimed land", 25.112, 55.139, "AE", (0, 5)),
    ("Das Island", 25.15, 52.87, "AE", (50, 120)),
    ("Khobar to Bahrain", 26.28, 50.21, "BH", (15, 35)),
    ("Singapore to Oman", 1.29, 103.64, "OM", (4000, 7000)),
])
def test_distances_are_about_right(name, lat, lon, country, km):
    assert km[0] <= borders.distances_km(lat, lon)[country] <= km[1], name
