# HeatGuard: live board and planner

Vite, React, TypeScript and Tailwind. Four views share one site form:

| View | For | What it shows |
|---|---|---|
| **Live board** (`#live`, where it opens) | The crew, and whoever runs the shift | One signal at a time, work, drink, rest or stop, with a countdown and an alarm, from the heat at the site now. It takes meter readings, keeps a record of the day and fills in a daily heat sheet. `#live?day=hot` replays a hot day from last summer |
| **Shift plan** (`#plan`) | Site managers | When to work in the coming days, on which task, with how much rest. It prints a sheet for the meter readings and a notice for the crew in eight languages |
| **Season report** (`#season`) | Discovery calls and safety leads | A two-page report on one real shift over last summer: hours past heat limits, what moving it would keep, and questions to check it against what happened. Prints to PDF, or share it as a link |
| **Meter check** (`#meter`) | A site that logs its heat meter | How close the live board would have come to each reading, and every hour that the meter called a stop and the board did not. Two examples need no server |

A fifth, `#engine`, is for us, and only `npm run dev` has it. It shows the hour-by-hour engine for the sample
cities: signals, WBGT, the log, the withdrawn impact model and policy search.

What someone types stays in their browser, and so do the board's readings and its record. A shared link carries the form after the `#`, which
browsers do not send to a server, and leaves out the phone number.

## Prerequisites

- Node 24 / npm 11.8 (enforced via `engines` + `packageManager` in `package.json`)
- The HeatGuard FastAPI backend running.

## 1. Start the API first (from the repo root)

```bash
uv sync --extra api --extra ml
eval "$(python3 scripts/dev_env.py)"      # made-up keys: the API will not start without any
uv run uvicorn heatguard.api:app
```

That turns on real forecasts. For the labelled samples instead, `export HEATGUARD_LIVE_WEATHER=0`.

This serves on `http://localhost:8000` with CORS limited to the Vite origins
`http://localhost:5173` and `http://127.0.0.1:5173` by default. Override with
`HEATGUARD_CORS_ORIGINS` (comma-separated). Production/staging refuse wildcards
unless `HEATGUARD_CORS_ALLOW_WILDCARD=true`.

## 2. Run the app

```bash
cd web
npm install
npm run dev
```

Then open http://localhost:5173/dashboard/ (Vite dev server; API default http://localhost:8000).

## Configuration

The frontend reads the backend base URL from `VITE_API_BASE`, defaulting to
`http://localhost:8000`. To point at a different host, copy `.env.example` to
`.env` and edit it:

```bash
cp .env.example .env
# VITE_API_BASE=http://my-host:8000
```

## Build

```bash
npm run build      # type-checks (tsc -b) then bundles to dist/
npm run preview    # serve the production build locally
```

## Tests

```bash
npm test           # vitest
npm run lint
```

`src/test/fixtures/live.json`, `plan.json` and `site_check.json` are real API answers. After changing the
shape of `/live`, `/plan` or `/site-check`, refresh them with `scripts/capture_web_fixtures.py` and update
`src/types.ts`. The meter check's examples in `src/examples` come from `scripts/meter_check.py`. `tests/test_web_contract.py` fails until you do.

## Project layout

```
web/src/
  App.tsx                  # header, views, shared site form
  api.ts, types.ts         # API calls and the shapes they return
  index.css                # the live board, the crew notice, the meter sheet and print
  lib/question.ts          # the site form: defaults, checks, storage, share links
  lib/heat.ts              # the heat scale
  lib/board.ts             # what the board says at any minute, from the day's timetable
  lib/useLive.ts           # asks for the board again every five minutes, and goes on without an answer
  lib/hour.ts              # a crew's hour of work and rest goes on when a new answer comes in
  lib/withReading.ts       # a meter reading taken without a connection: it can only make the board stricter
  lib/ticking.ts           # the board's clock, on time in a background tab too
  lib/clock.ts             # the real time from the server, for a device whose own clock is wrong
  lib/alarm.ts, useAlarm.ts, sign.ts   # the sounds, when they play, and the four shapes
  lib/boardMemory.ts, kept.ts, record.ts   # what this browser keeps: sites, readings, today's hours, the record
  lib/scoped.ts, useCalls.ts           # the same for each board apart, and which stops still need an answer
  lib/useOthers.ts         # hears of a change in another window: all windows on a site show one board
  lib/heatSheet.ts, useSheet.ts        # the daily heat sheet
  lib/meterLog.ts, meterCells.ts       # reads a pasted log, and says what it read or why it can't
  lib/meterMatch.ts                    # counts what the board missed
  lib/plan.ts, time.ts, view.ts, useAnswer.ts, useWidth.ts, print.ts
  components/live/         # LiveView, Panel (the signal), Tiles, Conditions, DayLanes, HeatSheet, Record, Ill
  components/meter/        # MeterView, LogInput, HourGrid, Scatter
  components/plan/         # SiteFormPanel, SiteFields, PlanView, Programme, DayChart, ShiftSheet, CrewNotice
  components/season/       # SeasonView, HeatField, SeasonHeatmap
  components/ui/           # Brand, Field, Table, Compare, Notice, WeatherNote, ...
  EngineView.tsx           # the engine view, left out of the built product
  components/*.tsx         # its panels
```

## Design

The board, the planner, the printed pages, the website (`landing/`) and the documentation site (`website/`) share one
look. It borrows from the programme chart that a contractor already has on the wall: hours across, days
down, black ink on white.

- **Colour means the signal or the heat.** Everything else is black, white or grey.
  - **The signal** is what a crew does now: work `#007b5f`, drink `#005eb8`, rest `#ffb81c`, stop `#c4122f`,
    and black off shift. They are in `src/index.css`. Use them for nothing else. They are the green, blue,
    amber and red of safety signs, moved far enough apart for colour-blind eyes. A word and a shape always say
    the same, and a red and white band marks a stop.
  - **The heat** scale is in `src/lib/heat.ts`, from 18 to 37 °C WBGT. It belongs to charts. Never put it in
    one picture with the signals. Dark red also marks an emergency or an error.
- **The board is read from afar.** The signal fills it, and its word and its countdown are the largest things
  on it. Nothing else on it moves. We say that the word can be read from as far off as its capitals cover a
  sixth of a degree, twice the smallest that normal eyesight can read. With three tasks on a full screen they
  are 19 mm tall on an 11 inch tablet, good for about 7 metres, and 69 mm on a 43 inch screen, good for about
  24. Measure again if you change their size in `src/index.css`. Nobody has tried it in full sun.
- **A planned shift is solid black.** The usual shift is an outline or a grey bar. The midday ban is a
  white outline on heat, and hatched on white.
- **One typeface**, Archivo, from our own server. Headings are weight 650. Notices in other languages
  use Noto Sans.
- **Thin rules and square corners.** No cards, shadows, gradients or emoji. The four signs are the only icons.
- **Plain words.** Say what the thing is and give the figure. Sentence case, British spelling, no slogans.
- **Print matters as much as the screen.** A notice and a meter sheet fit one A4 page, and the season
  report fits two.
- **Every width from 320 px up**, and text that contrasts at least 4.5 to 1 with what is behind it.

The engine view keeps the four signal colours that its tests pin (`src/lib/signals.ts`): work `#16a34a`,
rest `#f59e0b`, drink `#0ea5e9`, stop `#dc2626`.
