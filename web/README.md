# HeatGuard: planner

Vite, React, TypeScript and Tailwind. Two views share one site form:

| View | For | What it shows |
|---|---|---|
| **Shift plan** (`#plan`) | Site managers | When to work in the coming days, on which task, with how much rest. It prints a sheet for the meter readings and a notice for the crew in six languages |
| **Season report** (`#season`) | Discovery calls and safety leads | A two-page report on one real shift over last summer: hours past heat limits, what moving it would keep, and questions to check it against what happened. Prints to PDF, or share it as a link |

A third, `#engine`, is for us and for technical reviewers. It shows the hour-by-hour engine for the sample
cities: signals, WBGT, the log, the withdrawn impact model and policy search. The menu does not link to it.

What someone types stays in their browser. A shared link carries the form after the `#`, which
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

## 2. Run the planner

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

`src/test/fixtures/plan.json` and `site_check.json` are real API answers. After changing the shape
of `/plan` or `/site-check`, refresh them with `scripts/capture_web_fixtures.py` and update
`src/types.ts`. `tests/test_web_contract.py` fails until you do.

## Project layout

```
web/src/
  App.tsx                  # header, views, shared site form
  api.ts, types.ts         # API calls and the shapes they return
  index.css                # the crew notice, the meter sheet and print
  lib/question.ts          # the site form: defaults, checks, storage, share links
  lib/heat.ts              # the heat scale
  lib/plan.ts, time.ts, view.ts, useAnswer.ts, useWidth.ts, print.ts
  components/plan/         # SiteFormPanel, PlanView, Programme, DayChart, ShiftSheet, CrewNotice
  components/season/       # SeasonView, HeatField, SeasonHeatmap
  components/ui/           # Brand, Field, Table, Compare, Notice, WeatherNote, ...
  EngineView.tsx           # the engine view, loaded only when opened
  components/*.tsx         # its panels
```

## Design

The planner, the printed pages, the website (`landing/`) and the documentation site (`website/`) share one
look. It borrows from the programme chart that a contractor already has on the wall: hours across, days
down, black ink on white.

- **Colour means heat.** Everything else is black, white or grey. The scale is in `src/lib/heat.ts`, from
  18 to 37 °C WBGT. Dark red also marks an emergency or an error.
- **A planned shift is solid black.** The usual shift is an outline or a grey bar. The midday ban is a
  white outline on heat, and hatched on white.
- **One typeface**, Archivo, from our own server. Headings are weight 650. Arabic, Hindi, Urdu, Bengali and
  Nepali notices use Noto Sans.
- **Thin rules and square corners.** No cards, shadows, gradients, icons or emoji.
- **Plain words.** Say what the thing is and give the figure. Sentence case, British spelling, no slogans.
- **Print matters as much as the screen.** A notice and a meter sheet fit one A4 page, and the season
  report fits two.
- **Every width from 320 px up**, and text that contrasts at least 4.5 to 1 with what is behind it.

The engine view keeps the four signal colours that its tests pin (`src/lib/signals.ts`): work `#16a34a`,
rest `#f59e0b`, drink `#0ea5e9`, stop `#dc2626`.
