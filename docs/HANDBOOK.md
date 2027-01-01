# Handbook for people who work on the code

How the code fits together, and how to change it without breaking a promise we make to users. For
what the product does and why, read the [README](../README.md), the
[claims page](ROI_AND_CLAIMS.md) and the docs site in [`website/`](../website/index.html).

## Three rules that hold everywhere

1. **The law comes first.** No plan, signal, board or notice may put outdoor work in banned hours. The
   [scope guardrail](SCOPE_GUARDRAIL.md) says how, and tests enforce it.
2. **We only publish what we can support.** Public figures come from `scripts/public_numbers.py`, and
   a test fails when a page and the engine disagree.
3. **The engine doesn't drift.** `tests/golden/` holds its exact output. A change there needs a reason
   and a reviewer. See [Testing](TESTING.md).

## How a plan is made

```text
Open-Meteo ─ weather/live.py ─ slots.py ─ planner.py ─ planning.py ─ api.py ─ web/
             forecast or       heat for     tries every   turns it     POST     the planner
             last summer       each half    shift that    into JSON    /plan    and crew notice
                               hour         is allowed
```

`POST /site-check` takes the same path, with `season_check.py` running the planner over a whole
recorded summer. `POST /meter-check` takes a log of readings instead of a shift, and `meter_log.py` works out what the
live board would have said before each one.

## How the live board works

```text
Open-Meteo ─ weather/live.py ───┐
airports, Singapore's meters ───┼─ planning.py ─ slots.py ─ board.py ─ api.py ─ web/
           ─ weather/nearby.py  │  corrects the   heat for   a timetable  POST     the board, its
the site's own meter ───────────┘  forecast       each half  to the       /live    clock and alarm
                                                  hour       minute
```

`board.py` uses the planner's own limits and its walk through the shift, so the board and the plan can't
disagree. `POST /live` answers with a timetable for the whole day. The browser follows it by its own clock,
asks again every five minutes, and goes on with the last one if it can't get another. A new forecast never
calls a resting crew back early (`web/src/lib/board.ts`).

## The modules

| Module | What it does |
|---|---|
| `types.py` | The shared data types: site, weather, worker, advice |
| `wbgt.py`, `solar.py` | Heat stress (WBGT) from weather and the position of the sun, or from a meter |
| `worktables.py` | The ACGIH tables: how much of an hour each kind of work allows |
| `hydration.py` | The ISO 7933 body model: core temperature, sweat and time to the limit |
| `acclimatization.py` | The five-day build-up for new arrivals |
| `calendar_ban.py` | The midday bans of the six Gulf states |
| `singapore.py` | Singapore's heat rules, which ask for rest and slow starts instead of banning hours |
| `borders.py` | Which country's law covers a pair of coordinates |
| `scheduler.py` | Advice for one worker in one hour: the strictest of the three limits |
| `legal_precedence.py` | Puts the law over that advice |
| `slots.py` | A site's weather in half hours, with the heat for each kind of place |
| `planner.py` | Finds the shift, breaks and job order that fit the most work |
| `season_check.py` | Runs the planner over a past summer |
| `crew_card.py` | The crew notice and the words on the board, in eight languages |
| `board.py` | The live board's timetable: work, drink, rest and stop to the minute, for each task and for new arrivals |
| `meter.py` | The heat-meter reading that each part of a plan can take, and what to do above it |
| `site_meter.py` | What a reading from the site's own meter does to the board, now and on later days |
| `meter_log.py` | Holds a log of readings against what the board would have said |
| `planning.py` | Checks a site's question and answers it for the API |
| `weather/live.py` | Forecasts and last summer for any place, kept in memory, with limits on use |
| `weather/nearby.py` | What is being measured near a site now: airport reports, and Singapore's heat meters |
| `weather/opendata.py` | Reads the few kilobytes for one place out of Open-Meteo's world files |
| `compliance.py` | The chained log of advice |
| `service.py` | The engine view: a day, a season, a forecast |
| `api.py`, `cli.py` | The web API and the command line |

`boundary/`, `identity/` and `observability/` hold access control, user records and monitoring for a
hosted service. [Runbooks](RUNBOOKS.md) covers them.

`.importlinter` sets which layer may import which, and `scripts/check_layering.py` checks it.

### Kept for the record

- `impact.py`, `economics.py`, `scale.py`: the June 2026 model of injuries and money. The figures are
  [withdrawn](ROI_AND_CLAIMS.md#what-weve-withdrawn). Don't build on them.
- `risk_model.py`: a personal risk score learned from the ISO 7933 model's own output. It adds no
  evidence, the planner doesn't use it, and it never changes a signal. The public server doesn't return it.
- `streamlit_app.py`: the first demo.

## Common changes

### Check the ban rules for a new summer

Ministries can change the dates each year. Every spring:

1. Look up each country's current rule. The ministry's own text is best.
2. Correct `GCC_BANS` in `calendar_ban.py`. If the dates changed, set `since` to the first summer they
   apply to.
3. Set `CHECKED_FOR` to the new year. Until you do, every plan for that year tells the user to check
   the dates.
4. Update `data/policy/` and the tables in `website/problem.html` and `website/data.html`. Run
   `scripts/public_numbers.py` for the table on the website.
5. Read [Singapore's rules](https://www.mom.gov.sg/heat-stress-measures-for-outdoor-work) too, and correct
   `singapore.py`. We wrote it from search results, so the first reading matters most.

### Add a city that works offline

Add it to `data/locales.json`, list its weather under `weather.archive` in `data/datasets.json`, run
`heatguard fetch-datasets` and commit the new file. [Data](DATA.md) has the details.

### Add a country's rules

Add a `BanRule` to `calendar_ban.py`, its border to `data/gcc_borders.json` and its name to `COUNTRIES`
in `planning.py`. `BanRule` can hold hours, a season and one WBGT limit. A country with other duties,
such as fixed breaks or slower first days, needs a module of its own. `singapore.py` is the example.

### Approve a translation of the crew notice and the board

A fluent speaker who knows building sites checks every phrase in `data/crew_card_phrases.json`. The four words
on the live board are there too, as `board_work`, `board_drink`, `board_rest` and `board_stop`. Then set that
language's `review` to `reviewed`. Until then the notice says that it is a draft. If a word on the board
changes, run `scripts/public_numbers.py` for the board on the website.

### Add an airport

Add it to `data/airports.json` with its four-letter code. `tests/test_nearby.py` checks the list. The next
request asks for it.

### Change how something looks

[`web/README.md`](../web/README.md#design) has the rules for colour, type and wording. The planner, the
printed pages, the website and the documentation site all follow them.

### Change a limit or the planner

Expect these to move: the golden files, `data/public_numbers.json`, `data/station_check.json`,
`data/instrument_check.json`, `data/now_check.json`, `data/meter_check.json` and the pages that quote them. Run
`heatguard golden check` first to see what changed. Then, in this order:

```bash
heatguard golden capture
```

```bash
python scripts/station_check.py
```

```bash
python scripts/instrument_check.py
```

```bash
python scripts/now_check.py
```

```bash
python scripts/meter_check.py
```

```bash
python scripts/public_numbers.py
```

Read the difference before you commit it. Say in the pull request why the new figures are right.

## What it can't do

- **The heat is an estimate.** It was within 2 °C of 14 weather stations 88% of the time, and of 31
  government heat meters in Singapore 79% of the time. It was too cool when it was hottest, and nobody
  has compared it with a meter on a building site. So the board and the plan need a meter on the day.
- **The board can only sound on an open page.** A locked phone or a closed tab is silent. It is as loud as the
  device it runs on.
- **A forecast can be wrong.** On 30 past forecasts, 9% of the planned work would have been past the
  limits with nobody reading a meter. In Muscat it was 36%.
- **The limits are for groups.** They protect most healthy people who are used to the heat. Someone who
  is ill, older or on some medicines can be in danger well inside them.
- **It doesn't see the crew.** It knows what it advised, not what happened.
- **The bans are our reading of them.** We worked from law-firm notes and press reports. It is not legal
  advice.
- **It covers rest, timing and water.** It doesn't check shade, toilets, training or first aid, and some
  countries require those too.
