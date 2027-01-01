"""Singapore's heat rules for outdoor work. They ask for readings and rests, and ban no hours.

Source: the heat stress measures of the Ministry of Manpower (MOM), and the checklist of the Workplace
Safety and Health (WSH) Council. **We know them from search results of 23 December 2026, not from the
pages themselves.** Read https://www.mom.gov.sg/heat-stress-measures-for-outdoor-work before you quote
them, and once a year after that.

* The site reads the WBGT every hour. Larger building sites need a meter of their own.
* Heavy work gets 10 minutes of rest an hour from 32 degC WBGT, and 15 from 33 degC. The rest is one
  unbroken stretch, and paid. Our limits stop heavy work before that, so a plan needs nothing added.
* From 33 degC, outdoor work moves to a cooler part of the day where it can.
* People who are new, or back from more than a week away, get at least seven days to get used to the heat.
* Since 1 December 2026: training about heat, cool drinking water near the work, cold water or ice at hand for
  somebody who is taken ill, and suitable clothing (MOM's release of 28 August 2026, also from search results).
"""
from __future__ import annotations

from datetime import datetime

IN_WORDS = (
    "Singapore bans no hours. Its rules ask for a heat meter reading every hour, and for one unbroken "
    "rest from heavy work each hour: 10 minutes from 32 °C WBGT, 15 minutes from 33 °C. Our limits ask "
    "for more rest than that. Since 1 December 2026 they also ask for heat training, cool water near the "
    "work, cold water or ice for first aid, and suitable clothing. We last checked in December 2026."
)

# Least rest for heavy work: from this WBGT, minutes in every hour.
REST_FROM = ((32.0, 10), (33.0, 15))

# The WSH Council's example for people who are new to the heat: hours in the sun on each day.
_NEW_ARRIVAL_HOURS = (2, 2, 3, 4, 5, 6, 7)


def hours_for_new_arrivals(days_in: int) -> int:
    """Most hours a new worker spends in the heat. ``days_in`` is 0 on the first day."""
    return _NEW_ARRIVAL_HOURS[days_in] if days_in < len(_NEW_ARRIVAL_HOURS) else 24


def too_soon_for_midday_sun(days_in: int, start: datetime) -> bool:
    """For their first two days, the same example keeps them out of the sun from 11:00 to 16:00."""
    return days_in < 2 and 11 <= start.hour < 16
