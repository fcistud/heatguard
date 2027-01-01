# HeatGuard datasets

Real and curated data used by the engine, demos, policy retrieval, and personal-risk training.  
**Manifest:** `data/datasets.json`  
**Cache digests:** `data/cache/CHECKSUMS.json` (SHA-256 + row counts; v2 schema)

## Quick start

```bash
conda activate heatguard          # or your venv
heatguard fetch-datasets          # download + cache all listed weather data
heatguard fetch-datasets --refresh  # force re-download
```

All **demo** archives and **forecast** payloads required for offline pytest / dashboard
are **already committed** under `data/cache/`. CI and golden capture never fetch.

`fetch-datasets` uses Open-Meteo's free web service. That is for non-commercial use, so keep it to
refreshing samples by hand. Live weather doesn't use it.

## Samples and live weather

The files below are **samples**. They make tests and demos repeatable, and nothing rewrites them.

| `HEATGUARD_LIVE_WEATHER` | Coming days (`/plan`, `/forecast`) | Last summer (`/site-check`, replay) | Which sites |
|---|---|---|---|
| unset | June 2026 sample | 2024 or 2025 sample | The seven listed cities (sample forecasts for four) |
| `1` | The newest forecast, fetched at most an hour ago | The latest full May to September | Anywhere |

- Live weather comes from [Open-Meteo's open data](https://github.com/open-meteo/open-data): ECMWF's
  9 km model, updated every six hours. It needs no key. For the seven sample cities it matches the files
  below value for value, and it is the model that [our plans were tested on](ROI_AND_CLAIMS.md#checked-against-heat-meters-and-past-forecasts).
- `HEATGUARD_SAMPLE_WEATHER_IN="SA OM"` keeps the sites in those countries on the samples. It goes by the country
  chosen in the form.
- With `HEATGUARD_OPENMETEO_API_KEY` set, Open-Meteo's paid service is asked first. If it fails, the
  open data steps in.
- Every answer carries `weather.source` and `weather.as_of`. A forecast that could not be
  refreshed is labelled `stale` and dropped after a day: then there is no plan.
- `/meter-check` asks for the months that a log covers: any since January 2023 with live weather, and only the summers
  below without it. It keeps the weather and forgets the log.
- Live weather stays in memory. Coordinates are rounded to about a kilometre before they are sent.
- Open-Meteo stamps radiation with the **end** of its hour and temperature, humidity and wind with
  the moment itself. `wbgt.py` and `slots.py` account for that; keep it in mind if you add a source.

### Readings nearby, for the live board

With `HEATGUARD_LIVE_WEATHER=1` the board also asks what is being measured near the site.

| What | From | How it counts |
|---|---|---|
| Air temperature, dew point and wind at 44 Gulf airports, every half hour or hour | [US Aviation Weather Center](https://aviationweather.gov/data/api/). Free, no key, public domain | Corrects the forecast at a site within 60 km. The nearer the airport and the newer its report, the more it counts. Left out after three hours |
| WBGT at Singapore's heat meters, every 15 minutes | [NEA, through data.gov.sg](https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view), [Singapore Open Data Licence](https://data.gov.sg/open-data-licence) | The highest of the nearest three within 10 km takes the place of our figure. Left out after an hour |
| A reading typed in on the board | The site's own meter | Overrides both, and fades over the next six hours. Part of what it adds comes back on later days |

- One request fetches every airport, and one every meter, so neither service learns where a site is. Each is
  asked at most every five minutes.
- If a service doesn't answer, the board goes on with the forecast. It always says where its figure comes from.
- `weather/nearby.py` has the rules, and
  [the claims page](ROI_AND_CLAIMS.md#how-close-the-boards-figure-for-right-now-is) how well they do.

### Licences for live weather

- **The data** is CC BY 4.0, so a business may use it. Show the credit wherever the weather is used, as
  the dashboard does. Open-Meteo has [the details](https://open-meteo.com/en/licence). The model is by
  ECMWF (© European Centre for Medium-Range Weather Forecasts), reworked by Open-Meteo and by us.
- **`omfiles`**, the package that reads the files, is GPL-2.0. Running it on our own server is fine. If
  you ever give the server to a customer to run, leave this package out and use a paid Open-Meteo key.
  Everything else works without it.
- **Time zones** for sites outside the Gulf come from `tzfpy`. Its map is made from
  [OpenStreetMap](https://www.openstreetmap.org/copyright) by
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) (ODbL). It also
  tells us whether a point is in Singapore.

## Committed weather caches

Checksums and hourly row counts live in `data/cache/CHECKSUMS.json`.

### Demo archives (required offline)

| File | Site | Season | Role |
|---|---|---|---|
| `dubai_2025-05-01_2025-09-15.json` | Dubai | 2025-05-01 → 2025-09-15 | Primary demo (pre-ban May) |
| `riyadh_2024-06-01_2024-09-15.json` | Riyadh | 2024-06-01 → 2024-09-15 | Primary demo (in-season) |
| `abu_dhabi_2025-05-01_2025-09-15.json` | Abu Dhabi | 2025-05-01 → 2025-09-15 | UAE capital demo |
| `doha_2024-06-01_2024-09-15.json` | Doha | 2024-06-01 → 2024-09-15 | Qatar WBGT-cutoff demo |

### Forecast caches (required offline)

| File | Site |
|---|---|
| `dubai_forecast_2d_past1d.json` | Dubai |
| `riyadh_forecast_2d_past1d.json` | Riyadh |
| `abu_dhabi_forecast_2d_past1d.json` | Abu Dhabi |
| `doha_forecast_2d_past1d.json` | Doha |

### Optional gulf-season archives (committed, not required for goldens)

| File | Site |
|---|---|
| `kuwait_city_2024-06-01_2024-09-15.json` | Kuwait City |
| `muscat_2024-06-01_2024-09-15.json` | Muscat |
| `manama_2024-06-01_2024-09-15.json` | Manama |

After changing any cache file, regenerate digests:

```bash
python -c "from heatguard.cache_integrity import write_checksums_manifest; write_checksums_manifest()"
# or: heatguard golden capture  (also refreshes CHECKSUMS)
```

## Inventory

| Dataset | Type | Location | Wired to |
|---|---|---|---|
| Gulf site coordinates | Real | `data/locales.json` | `sites.py` |
| Hourly weather (archive) | Real (ECMWF's 9 km model, through Open-Meteo) | `data/cache/{site}_{start}_{end}.json` | `fetch_archive()` → engine |
| Hourly weather (forecast) | Real (Open-Meteo forecast) | `data/cache/{site}_forecast_2d_past1d.json` | `fetch_forecast()` → `/forecast/{site}` |
| WRS intervention effects | Real (published) | `data/nicaragua_baseline.json` | `impact.py`, `/backtest` |
| GCC ban summaries | Real (curated from regulations) | `data/policy/*.md` | `/policy/query` retrieval + `/policy/corpus` |
| Gulf epidemiology constants | Published aggregates | `data/epidemiology/gulf_heat.json` | future risk model |
| Gulf country borders | Real (Natural Earth 1:10m, public domain) | `data/gcc_borders.json` | `borders.py`: which country's law covers a pair of coordinates |
| Crew card phrases | Written for this project | `data/crew_card_phrases.json` | `crew_card.py`. English is reviewed; Arabic, Hindi, Urdu, Bengali, Nepali, Tamil and Chinese are drafts until a fluent speaker checks them and `review` is set to `reviewed` |
| Gulf airports | Real (NOAA station lists, public domain) | `data/airports.json` | `weather/nearby.py`: whose reports can correct a site's forecast |
| Gulf weather stations, May to September of 2024, 2025 and 2026, with our weather for the same places | Real (NOAA, Open-Meteo) | `data/now_check_2024.npz`, `_2025`, `_2026` | `scripts/now_check.py`, which writes `data/now_check.json` |
| The meter check on logs that we have | Worked out from the row above and the row below | `data/meter_check.json`, `web/src/examples/meter-*.json` | `scripts/meter_check.py`. The two examples are on the page |
| Past forecasts, weather stations and heat meters, 2026 | Real (Open-Meteo, NOAA, Singapore's NEA) | `data/instruments.npz` | `scripts/instrument_check.py`, which writes `data/instrument_check.json` |
| ML personal risk model | PHS-labelled, real weather inputs | `data/models/risk_model.joblib` | `risk_model.assess()` on each `Advisory` |

Retrain after changing demo weather archives:

```bash
python scripts/train_risk_model.py
```

Check what's cached:

```bash
curl http://localhost:8000/datasets
# or: python -c "from heatguard.datasets import inventory; import json; print(json.dumps(inventory(), indent=2))"
```

## Forecast

Sample forecasts: `dubai`, `riyadh`, `doha`, `abu_dhabi` (2 forecast days + 1 past day, issued
21 June 2026), committed under `data/cache/*_forecast_2d_past1d.json`.

```bash
curl http://localhost:8000/forecast/dubai
```

In production this address and `/policy` answer 404, because the product doesn't use them.

Returns hourly signals and the longest lawful run of full-work hours on one day, for workers used
to the heat. For a shift you could run, with rest breaks and task order, use `POST /plan`.

## Policy corpus

Markdown summaries in `data/policy/` — queried via local TF-IDF retrieval (extractive cited excerpts, no LLM):

```bash
heatguard policy-query "When does the UAE ban start?"
curl -X POST http://localhost:8000/policy/query -H 'Content-Type: application/json' \
  -d '{"question":"How is Qatar WBGT different?"}'
```

Not a substitute for legal advice.

## Adding a new site season

1. Add the site to `data/locales.json` (if missing).
2. Add an entry under `weather.archive` in `data/datasets.json`.
3. Run `heatguard fetch-datasets`.
4. Commit the new `data/cache/*.json` file and refresh `CHECKSUMS.json`.

## Heat meters and past forecasts

`data/instruments.npz` holds what `scripts/instrument_check.py` compares us with. To collect it again,
run `scripts/fetch_instruments.py`. Open-Meteo keeps old forecasts for about three months, so a new run
can only cover recent weeks.

| What | From | Licence |
|---|---|---|
| ECMWF forecasts issued on 30 days from 20 September 2026, and the weather that followed | [Open-Meteo's open data](https://github.com/open-meteo/open-data) | CC BY 4.0 |
| Hourly readings at 14 Gulf weather stations on those days | [NOAA GHCNh](https://www.ncei.noaa.gov/products/global-historical-climatology-network-hourly) | Public domain |
| Readings from 31 heat meters in Singapore, every 15 minutes | [NEA, through data.gov.sg](https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view) | [Singapore Open Data Licence](https://data.gov.sg/open-data-licence) |

Contains information from the National Environment Agency's
[WBGT dataset](https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view), accessed on
23 December 2026 from data.gov.sg, which is made available under the terms of the
[Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence).

## Weather stations, for the live board's figure

`data/now_check_2024.npz`, `data/now_check_2025.npz` and `data/now_check_2026.npz` hold what `scripts/now_check.py`
compares the board with in the Gulf: hourly readings at up to 23 weather stations and airports from May to
September, and our weather for the same places and hours. To collect one again, run
`scripts/fetch_now_check.py 2025`.

| What | From | Licence |
|---|---|---|
| Air temperature, dew point and wind | [NOAA GHCNh](https://www.ncei.noaa.gov/products/global-historical-climatology-network-hourly) | Public domain |
| Our weather | [Open-Meteo's open data](https://github.com/open-meteo/open-data) | CC BY 4.0 |

## What we do not ship

- Individual worker health records (not publicly available)
- WBGT readings from a building site, because we have none. A site types its own difference into the plan,
  and `/decide` takes a reading as `measured_wbgt`
- The station readings behind `data/station_check.json`. `scripts/station_check.py` downloads them from
  [NOAA's GHCNh archive](https://www.ncei.noaa.gov/products/global-historical-climatology-network-hourly)
  and keeps only the results
- UK/NHS datasets (see [hackathon data page](https://healthinclimate.ai/hackathons/london/data) — not used in this Gulf MVP)
