# HeatGuard

[![CI](https://github.com/fcistud/heatguard/actions/workflows/ci.yml/badge.svg)](https://github.com/fcistud/heatguard/actions/workflows/ci.yml)

A live board for crews who work in extreme heat. It works out the heat at the site now, checks it against
published limits for the job and the local midday ban, and shows one signal: work, drink, rest or stop. An
alarm sounds when the signal changes. A shift planner stands behind it, and moves the work to the hours when
those limits allow more of it.

![The live board on a tablet. Three tasks, one under the other: Rebar and formwork says REST on amber with 42 minutes left, Blockwork DRINK on blue with 2, Snagging WORK on green with 2 hours 12. Each also says it in Hindi and Urdu.](landing/img/board-tablet.webp)

[Demo](https://heatguard-5ysoalxi5q-uc.a.run.app/dashboard/) · [What we claim](docs/ROI_AND_CLAIMS.md) · [Scope guardrail](docs/SCOPE_GUARDRAIL.md)

## What it does

- **Live board.** What the crew should be doing this minute, in a colour, a shape and a word, with the time
  left. Filling a tablet, the word can be read from about 7 metres, and on a 43-inch screen from about 24. Each
  change has its own sound and makes the board blink. The last work before a stop has a warning, five minutes
  before it ends. The stop sounds until someone answers it or it is over, and if not everyone has stopped, it asks
  again after five minutes. It runs in a browser, on a phone, a tablet or a screen at the gate.
- **Daily heat sheet.** One page a day for the site's safety file, filled in by the board: the heat hour by hour, the
  work allowed, every stop and when everyone had stopped. It stays on the device and prints. The full record
  downloads as a spreadsheet.
- **Shift plan.** The hours to work on each of the next four days, which job goes where, and the minutes of
  rest in each hour. New arrivals get a shorter day that builds up over their first five. One press puts the
  hours on the board.
- **Shift sheet.** For each part of the day, the highest heat-meter reading at which the plan still holds,
  and how much to cut back above it. It prints with a line to fill in for every hour.
- **Crew notice.** The plan on one page, with the four signs, for the site board or a phone.
- **Season report.** A whole recorded summer at the site, against its usual shift: how much of it was past
  published heat limits, and how much more would have fitted with the shift moved.
- **Meter check.** Paste the log of the site's heat meter, and see how close the live board would have come and
  every stop that it would have missed.

It needs no wearables, and no names or health records. The alarm works only while the page is open and the
screen is on. After a reload, it needs one tap on the page. English is ready. Arabic, Hindi, Urdu, Bengali,
Nepali, Tamil and Chinese are drafts that a fluent speaker still has to check.

![A shift plan for four August days in Dubai. Each day is a row on a 24-hour clock, coloured by its heat, with the planned shift on the cool early hours and the midday ban marked.](landing/img/planner.webp)

## How close the board's heat figure is

The board starts from the newest forecast and corrects it with whatever is measured nearby: the last report
from the nearest airport or, in Singapore, government heat meters. A reading from the site's own meter
overrides them all.

We tried the same corrections at places that have an instrument of their own. This is how often the board's
figure would have been within 1 °C of it, in working hours:

| Where | From the forecast alone | With what is measured nearby | With a meter on the spot, read every hour |
|---|---:|---:|---:|
| 21 Gulf weather stations, summers of 2024 to 2026 | 64% | 69% | 84% |
| 31 government heat meters in Singapore, 60 days of 2026 | 51% | 64% | 74% |

It was still too cool when it was hottest, so a site needs a heat meter. Held against the hottest hours of single
meters in Singapore, it misses about half of them even with hourly readings.
[How we tested it](docs/ROI_AND_CLAIMS.md#how-close-the-boards-figure-for-right-now-is).

## How much work fits inside the limits

Hours of work inside published heat limits, per person per day, from a shift of eight hours that already
avoids the midday ban:

<!-- public-numbers:start -->
| City, summer | Usual shift | Fits at today's times | Fits with the shift moved |
|---|---|---:|---:|
| Dubai, 2025 | 06:00–11:00, 15:00–18:00 | 2.7 h | 4.6 h |
| Abu Dhabi, 2025 | 06:00–11:00, 15:00–18:00 | 2.5 h | 4.0 h |
| Riyadh, 2024 | 06:00–11:00, 15:00–18:00 | 5.9 h | 6.8 h |
| Doha, 2024 | 05:00–10:00, 15:30–18:30 | 3.0 h | 3.8 h |
| Kuwait City, 2024 | 06:00–11:00, 16:00–19:00 | 4.8 h | 5.5 h |
| Muscat, 2024 | 06:00–11:00, 15:30–18:30 | 2.8 h | 4.2 h |
| Manama, 2024 | 06:00–11:00, 16:00–19:00 | 2.2 h | 3.1 h |
<!-- public-numbers:end -->

These are calculations on recorded weather, not results from a crew. With readings from 14 weather
stations instead, moving the shift added 0.6 to 1.8 hours a day.
[How they are worked out](docs/ROI_AND_CLAIMS.md#hours-of-work-that-fit-inside-the-limits).

A real plan starts from a forecast, so it gains less. On 30 past forecasts for the Gulf, our plan and a
heat meter fitted 4.8 hours a day inside the limits. A meter at today's times fitted 3.7.
[How we tested it](docs/ROI_AND_CLAIMS.md#checked-against-heat-meters-and-past-forecasts).

## Where it stands

HeatGuard is a prototype, and no site has used it yet. Its heat estimate was within 2 °C 88% of the time
against 14 weather stations, and 79% of the time against 31 government heat meters in Singapore. It was
too cool when it was hottest, so the board and the plan both need a heat meter on site. Nobody has compared
it with one on a building site. It gives advice. It is not certified safety equipment or legal advice.

## Run it

You need Python 3.12 with [uv](https://docs.astral.sh/uv/) and Node 24.

```bash
uv sync --frozen --extra api --extra ml --extra dev
```

```bash
npm ci --prefix web
```

```bash
uv run scripts/run_demo.sh
```

Open <http://localhost:5173/dashboard/>. It opens on the live board, with live weather for any place in the
world. **Replay a hot day** plays one from last summer, which is the quickest way to see every signal.
Without a connection, last summer still works for seven Gulf cities, and `HEATGUARD_LIVE_WEATHER=0` gives
four of them a sample forecast.

```bash
uv run pytest -q
```

## How it works

1. **Weather.** Hourly temperature, humidity, wind and sun for any place, from
   [Open-Meteo's open data](https://github.com/open-meteo/open-data) (ECMWF's 9 km model).
2. **Right now.** For the board, the nearest airport's report or Singapore's heat meters correct the
   forecast. A reading typed in from the site's own meter overrides them, and fades over six hours.
3. **Heat.** Converted to wet-bulb globe temperature (WBGT) with the Liljegren model.
4. **Limits.** Work and rest for each hour from the ACGIH tables, by how hard the job is and whether
   the person is used to the heat. ISO 7933 checks body temperature and water loss over the shift.
5. **Law.** Each country's midday ban is a hard limit. No plan or signal puts work in banned hours. The dates are
   those of summer 2026 (`src/heatguard/calendar_ban.py`), so check them each year.
   Singapore bans no hours, and its rules on rest and new workers are the least that a plan there gives.
6. **Signals.** The limits and the law become a timetable for each task, to the minute. The board follows
   it, and works it out again every five minutes from the newest weather.
7. **Plan.** A search over start times, breaks and job order for the pattern that fits the most work
   inside those limits.

The signals and the plan come from rules and an exact search, not from an AI model. The engine is Python
(`src/heatguard`), served by FastAPI, with a React app for the board and the planner (`web/`), a website
(`landing/`) and a documentation site (`website/`).

## Documents

| | |
|---|---|
| [What we claim](docs/ROI_AND_CLAIMS.md) | Every public figure, what it rests on, and what we have withdrawn |
| [Scope guardrail](docs/SCOPE_GUARDRAIL.md) | Law first: what the product must never say or do |
| [Showing it to someone](docs/DASHBOARD_WALKTHROUGH.md) | A ten-minute demonstration, and the questions to expect |
| [Data](docs/DATA.md) and [datasets.md](datasets.md) | Weather, borders and evidence, with licences |
| [Handbook](docs/HANDBOOK.md) | How the code fits together and how to change it |
| [Testing](docs/TESTING.md) | Test suite, golden files and gates |
| [Deploy](docs/DEPLOY_GCP.md), [runbooks](docs/RUNBOOKS.md), [observability](docs/OBSERVABILITY.md) | Running it on Google Cloud |

Weather data by [Open-Meteo.com](https://open-meteo.com) (CC BY 4.0). Airport reports from the
[US Aviation Weather Center](https://aviationweather.gov). Heat readings by Singapore's
[National Environment Agency](https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view)
([Open Data Licence](https://data.gov.sg/open-data-licence)). Our code is under the MIT licence.
One package that the server uses is GPL-2.0, so read [this note](docs/DATA.md#licences-for-live-weather)
before you hand the server to anyone else.
