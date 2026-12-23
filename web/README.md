# HeatGuard: dashboard

Vite, React, TypeScript and Tailwind. Three views share one site form:

| Tab | For | What it shows |
|---|---|---|
| **Shift plan** (`#plan`) | Site managers | When to work in the coming days, on which task, with how much rest, and a card for the crew in six languages |
| **Last summer** (`#season`) | Discovery calls and safety leads | A two-page report on one real shift: hours past heat limits, what moving it would keep, and questions to check it against what happened. Prints to PDF, or share it as a link |
| **Engine detail** (`#engine`) | Us, and technical reviewers | The hour-by-hour engine for the demo cities: signals, WBGT, compliance log, impact and policy search |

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

## 2. Run the dashboard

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
  App.tsx                  # tabs, shared site form, theme, print
  api.ts, types.ts         # API calls and the shapes they return
  lib/question.ts          # the site form: defaults, checks, storage, share links
  lib/plan.ts, time.ts, heat.ts, view.ts, useAnswer.ts
  components/plan/         # SiteFormPanel, PlanView, DayChart, CrewCard
  components/season/       # SeasonView, SeasonHeatmap
  components/ui/           # Field, Ladder, Table, Stat, Notice, WeatherNote, ...
  EngineView.tsx           # the engine tab, loaded only when opened
  components/*.tsx         # its panels
```

## Signal colors

WORK `#16a34a` · REST_IN_SHADE `#f59e0b` · DRINK_NOW `#0ea5e9` · STOP `#dc2626`.
