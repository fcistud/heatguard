# HeatGuard

[![CI](https://github.com/fcistud/heatguard/actions/workflows/ci.yml/badge.svg)](https://github.com/fcistud/heatguard/actions/workflows/ci.yml)

**Plan the shift around the heat.** HeatGuard moves outdoor work to the cooler hours of the day, puts
the hard jobs first and tells the crew when to rest. It keeps to the midday work bans in all six Gulf
states, and to Singapore's heat rules.

![Tomorrow's shift for a Dubai crew: working hours, job order and rest for each hour](docs/img/plan.png)

[Try the demo](https://heatguard-5ysoalxi5q-uc.a.run.app/dashboard/) · [What we claim, and what we don't](docs/ROI_AND_CLAIMS.md) · [Scope guardrail](docs/SCOPE_GUARDRAIL.md)

## What it does

- **Shift plan.** Give it a site, the usual hours and the jobs. It reads the forecast and returns the
  hours to work, which job goes where and how long to rest in each hour. New arrivals get a shorter day
  that builds up over their first five.
- **Meter sheet.** For each part of the plan, the highest reading on a heat meter at which it still
  holds, and how much to cut back above that. The forecast sets the shift. The meter has to check it.
- **Crew card.** The same plan on one page, to print or send. English is ready. Arabic, Hindi, Urdu,
  Bengali and Nepali are drafts that a fluent speaker still has to check.
- **Last summer at your site.** The same question asked of a whole recorded summer: how much of the
  usual shift was past published heat limits, and how much more would have fitted with the shift moved.
- **Hour by hour.** The engine behind it all, with the calculations open to inspection.

It needs no wearables and tracks no one.

## What it finds

Hours of work inside published heat limits, per person per day, from a shift of 8 hours that already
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

This is a prototype, and no site has used it yet. Its heat estimate was within 2 °C 88% of the time
against 14 weather stations, and 79% of the time against 31 government heat meters in Singapore. It was
too cool when it was hottest, so don't run a plan without a meter. Nobody has compared it with one on a
building site. It gives advice. It is not certified safety equipment or legal advice.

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

Open <http://localhost:5173/dashboard/>. The weather is live, for any place in the world. Without a
connection, last summer still works for seven Gulf cities, and `HEATGUARD_LIVE_WEATHER=0` gives four of
them a sample forecast.

```bash
uv run pytest -q
```

## How it works

1. **Weather.** Hourly temperature, humidity, wind and sun for any place, from
   [Open-Meteo's open data](https://github.com/open-meteo/open-data) (ECMWF's 9 km model). Readings from
   a meter on site can correct it.
2. **Heat stress.** Converted to wet-bulb globe temperature (WBGT) with the Liljegren model.
3. **Limits.** Work and rest for each hour from the ACGIH tables, by how hard the job is and whether
   the person is used to the heat. ISO 7933 checks body temperature and water loss over the shift.
4. **Law.** Each country's midday ban is a hard limit. No plan uses banned hours. Singapore bans no hours,
   and its rules on rest and new workers are the least that a plan there gives.
5. **Plan.** A search over start times, breaks and job order for the pattern that fits the most work
   inside those limits.

The plan comes from rules and an exact search. No AI decides when anyone works. The engine is Python
(`src/heatguard`), served by FastAPI, with a React dashboard (`web/`).

## Documents

| | |
|---|---|
| [What we claim](docs/ROI_AND_CLAIMS.md) | Every public figure, what it rests on, and what we have withdrawn |
| [Scope guardrail](docs/SCOPE_GUARDRAIL.md) | Law first: what the product must never say or do |
| [Data](docs/DATA.md) and [datasets.md](datasets.md) | Weather, borders and evidence, with licences |
| [Handbook](docs/HANDBOOK.md) | How the code fits together and how to change it |
| [Testing](docs/TESTING.md) | Test suite, golden files and gates |
| [Deploy](docs/DEPLOY_GCP.md), [runbooks](docs/RUNBOOKS.md), [observability](docs/OBSERVABILITY.md) | Running it on Google Cloud |

Weather data by [Open-Meteo.com](https://open-meteo.com) (CC BY 4.0). Our code is under the MIT licence.
One package that the server uses is GPL-2.0, so read [this note](docs/DATA.md#licences-for-live-weather)
before you hand the server to anyone else.
