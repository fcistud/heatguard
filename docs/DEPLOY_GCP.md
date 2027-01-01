# Put HeatGuard online (Google Cloud Run)

One Cloud Run service serves everything:

| Path | What it is |
|------|------------|
| `/` | The website |
| `/dashboard/` | The planner |
| `/health/live`, `/health/ready` | Health checks |
| `/plan`, `/site-check` and the rest | The API that the planner uses |

You need a [Google Cloud](https://cloud.google.com/) project with billing turned on, and the
[gcloud command](https://cloud.google.com/sdk/docs/install).

## The demo

```bash
gcloud auth login
```

```bash
scripts/deploy-gcp.sh --project YOUR_PROJECT_ID
```

This does three things:

1. It turns on the Google services that the demo needs, and makes a place to keep its images.
2. The first time, it makes four random secrets named `heatguard-demo-…`. The server won't start
   without them. Nobody holds them, and the one key and one account in them are switched off.
3. It builds the image and puts it on Cloud Run. The service keeps its name, so a redeploy keeps
   its address.

Add `--contact YOUR_ADDRESS` to put a “Contact us” button on the website. The address stays out of the
code, so give it again at every deploy, or set `GCP_CONTACT`.

Nobody signs in to the demo, and it stores nothing that a visitor types. It needs no database, no
bucket and no private network.

The demo shuts down when nobody is using it, and the next visitor waits while it starts. Before a
meeting, keep one copy awake:

```bash
gcloud run services update heatguard --region=us-central1 --min-instances=1
```

Set it back to `0` afterwards, because an idle copy is billed. The next deploy does that too.

`--region` and `--service` change where it goes and what it is called. `GCP_PROJECT`, `GCP_REGION`
and `GCP_SERVICE` do the same from the environment.

## With customer accounts

Accounts need more around the server. Set these up first:

- `infra/identity`: the bucket for the accounts file.
- `infra/terraform`: the four secrets, the shared quota store and the private connector to it. Its
  [README](../infra/terraform/README.md) has the order, and how to add the secret values.

```bash
GCP_QUOTA_REDIS_HOST=10.x.x.x \
GCP_RUNTIME_SERVICE_ACCOUNT=heatguard-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com \
  scripts/deploy-gcp.sh --project YOUR_PROJECT_ID --with-accounts
```

`GCP_BOUNDARY_ENV` chooses the environment (`prod` unless you say otherwise). This route makes no
secrets of its own.

## How it fits together

`scripts/deploy-gcp.sh` starts a Cloud Build. `cloudbuild.yaml` builds the image. Its last step runs
`scripts/cloud-run-release.sh`, which holds the Cloud Run settings. That part is a script because
Cloud Build refuses a file that mentions a shell variable such as `$URL`.

`tests/test_deploy.py` runs both scripts with a stand-in for `gcloud`. It then starts the server on
exactly the settings that they would have given it. Neither route has been run on a real project
since December 2026, when the old one was found to be broken. Delete this sentence once one has.

### On every push to `main`

A [Cloud Build trigger](https://cloud.google.com/build/docs/automating-builds/create-manage-triggers)
can run `cloudbuild.yaml` for you. Run the script once first, because it makes the secrets. Then give
the trigger the demo's two settings:

| Substitution | Value |
|--------------|-------|
| `_BOUNDARY_ENV` | `demo` |
| `_IDENTITY_OBJECT_URI` | `file:///app/data/identity/no-accounts.db` |

---

## Local Docker smoke test

```bash
docker build -t heatguard .
# Synthetic integrator keys (local/CI only — never production Secret Manager).
python - <<'PY' > /tmp/hg-api-key.env
import json
from pathlib import Path
payload = json.loads(Path("tests/fixtures/api_key_digests.json").read_text())
print(f"HEATGUARD_API_KEY_PEPPER={payload['pepper']}")
print("HEATGUARD_API_KEY_DIGESTS=" + json.dumps(payload["bundle"], separators=(",", ":")))
session = json.loads(Path("tests/fixtures/session_tokens.json").read_text())
print(f"HEATGUARD_SESSION_SIGNING_SECRET={session['signing_secret']}")
print(f"HEATGUARD_SESSION_KID={session['kid']}")
print("HEATGUARD_IDENTITY_SNAPSHOT=" + json.dumps(session["principals"], separators=(",", ":")))
PY
# Hardened local run (matches CI): read-only root + writable cache tmpfs
docker run --rm -p 8080:8080 --read-only \
  --tmpfs /tmp:rw,mode=1777 \
  --tmpfs /var/cache/heatguard:rw,mode=1777,uid=10001,gid=10001 \
  -e HEATGUARD_CACHE_DIR=/var/cache/heatguard \
  -e HEATGUARD_IDENTITY_OBJECT_URI=file:///app/data/identity/no-accounts.db \
  -e PORT=8080 \
  --env-file /tmp/hg-api-key.env \
  heatguard
```

Open http://localhost:8080/ (website) and http://localhost:8080/dashboard/ (planner). Add
`-e HEATGUARD_LIVE_WEATHER=1` for real forecasts; without it the planner shows saved samples.

The image runs as UID/GID **10001**. Cloud Build deploys by **immutable image digest** (not `:latest`) and attaches an in-memory volume at `/var/cache/heatguard`.

### Updating base image digests

Dockerfile `FROM` lines are pinned with `@sha256:…`. When applying security patches:

1. `docker pull python:3.12-slim-bookworm` and `docker pull node:24-bookworm-slim`
2. Read digests: `docker image inspect … --format '{{index .RepoDigests 0}}'`
3. Update both `FROM` lines in `Dockerfile`
4. Confirm `python scripts/check_dockerfile_digests.py` and CI container-smoke pass
5. Owner: whoever merges the digest bump PR (same as other infra changes)

### What it writes

The server runs with a read-only root. When it starts, it copies the saved weather to
`HEATGUARD_CACHE_DIR` and the compiled model to `NUMBA_CACHE_DIR`, and downloads the accounts file to
`/tmp`. Live weather stays in memory. Training the risk model and capturing golden files write to
`HEATGUARD_DATA_DIR`, and only a developer runs those.

### What takes time

Compiling the body-heat model took about six seconds, so the Dockerfile does it once for every
processor. In our test on one processor the server was ready 3 seconds after its container started.
A first plan took 3 seconds more, forecast included. Cloud Run adds its own time for starting a
container.

Plans and season reports are worked out one at a time. When 20 people asked at once, on one processor, every
plan came within 5 seconds and every live board within 1. A report takes longer: 12 of 20 came within 20
seconds, and the other 8 were told that the server is busy.

The product uses `/live`, `/plan`, `/site-check`, `/meter-check` and `/sites`. In production the server answers 404 at the
older engine addresses, such as `/demo`, `/decide` and `/policy`, unless `HEATGUARD_WORKING_NOTES=1`. With
that set, `GET /demo/{city}` replays a whole summer the first time, which takes about ten seconds. Set
`HEATGUARD_WARM_DEMOS=1` to do that for every city before the server says that it is ready.

---

## Environment variables

| Variable | Default (container) | Purpose |
|----------|---------------------|---------|
| `PORT` | `8080` | Cloud Run injects this |
| `HEATGUARD_DATA_DIR` | `/app/data` | Baked models, policy, offline weather baseline |
| `HEATGUARD_CACHE_DIR` | `/var/cache/heatguard` | Writable weather cache (tmpfs / in-memory volume) |
| `NUMBA_CACHE_DIR` | `/tmp/numba_cache` | Where the compiled body-heat model is used from. The entrypoint copies it there. Needs a writable `/tmp` under a read-only root. |
| `NUMBA_CPU_NAME` | `generic` | The model is compiled for any processor. Another value makes every new copy of the server compile it again. |
| `HEATGUARD_WORKING_NOTES` | unset | `1` opens the older engine addresses in production. They include estimates we withdrew and a risk score for one person. |
| `HEATGUARD_WARM_DEMOS` | unset | `1` replays each city's summer before the server is ready. |
| `HEATGUARD_LIVE_WEATHER` | `1` on Cloud Run, unset elsewhere | `1` fetches real forecasts and past summers for any site, from Open-Meteo's open data on Amazon S3, and what airports and Singapore's heat meters report now for the live board. No key needed. Unset serves the committed samples, labelled as samples, so CI and offline demos repeat exactly. |
| `HEATGUARD_CONTACT` | unset | The address behind the website's “Contact us” button. Without one there is no button. Set it with `scripts/deploy-gcp.sh --contact`. |
| `HEATGUARD_SAMPLE_WEATHER_IN` | unset | Country codes, such as `SA OM`. Sites that were set up in these countries get the labelled samples instead of real weather, in case a country wants a licence for it. Set it with `GCP_SAMPLE_WEATHER_IN="SA OM" scripts/deploy-gcp.sh`. |
| `HEATGUARD_OPENMETEO_API_KEY` | unset | Optional. With a key, Open-Meteo's paid service is asked first and the open data is the fallback. Past summers need a plan that includes the historical API. Inject from Secret Manager. |
| `HEATGUARD_OPENMETEO_FORECAST_URL`, `HEATGUARD_OPENMETEO_ARCHIVE_URL` | unset | Ask a self-hosted Open-Meteo first instead. It must hold the `ecmwf_ifs` model. |
| `HEATGUARD_READINESS_TTL_SECONDS` | `5` | Memoisation window for `/health/ready` dependency checks |
| `HEATGUARD_STATIC_DIR` | `/app/static` | Built React app (mounted at `/dashboard/`) |
| `HEATGUARD_LANDING_DIR` | `/app/landing` | Marketing page (mounted at `/`) |
| `HEATGUARD_ENV` | `production` (Cloud Run) | Runtime environment; `staging`/`production` refuse empty or wildcard CORS without opt-in |
| `HEATGUARD_CORS_ORIGINS` | _(required in production)_ | Comma-separated browser origins (no `*`). Set to the Cloud Run URL and any custom domains |
| `HEATGUARD_CORS_ALLOW_WILDCARD` | unset | Must be the literal `true` to allow `*` in staging/production (temporary exception only) |
| `HEATGUARD_API_KEY_PEPPER` | _(required)_ | HMAC pepper for integrator API keys. Inject from Secret Manager — never commit the production value. |
| `HEATGUARD_API_KEY_DIGESTS` | _(required)_ | JSON object of integrator id → `{digest, key_class, active}`. `digest` is hex HMAC-SHA-256 of the presented secret keyed by the pepper. `key_class` is `demo`, `partner`, or `internal`. Empty or malformed JSON fails boot (never allow-all). |
| `HEATGUARD_SESSION_SIGNING_SECRET` | _(required)_ | HS256 HMAC key for dashboard session JWTs. Minimum 32 bytes. Inject from Secret Manager — never commit the production value. |
| `HEATGUARD_SESSION_KID` | unset | If set, the JWT `kid` header must match; missing or mismatched `kid` is refused. |
| `HEATGUARD_IDENTITY_SNAPSHOT` | _(required)_ | JSON object of principal id → `{roles, sites, token_version, active}`. Sign-in is checked against it. Empty or malformed JSON fails boot. Wildcard `sites: ["*"]` is inspector-only. |
| `HEATGUARD_IDENTITY_OBJECT_URI` | _(required for `/health/ready`)_ | The accounts file: `gs://…` or `file://…`. The demo uses the empty one in the image, `/app/data/identity/no-accounts.db`. |
| `HEATGUARD_IDENTITY_REFRESH_SECONDS` | `300` | How often that file is read again. |
| `HEATGUARD_SESSION_CLOCK_SKEW_SECONDS` | `30` | Expiry/iat clock-skew tolerance (0–120). Documented default is 30 seconds. |
| `HEATGUARD_AUTH_MODE` | `dual` | Baseline enforcement mode (`dual` or `enforce`). Per-group overrides: `HEATGUARD_AUTH_MODE_<GROUP>`. |
| `HEATGUARD_QUOTA_CAPACITY` | `10000` | Default token-bucket capacity. |
| `HEATGUARD_QUOTA_REFILL_PER_SEC` | `1000` | Default refill rate. |
| `HEATGUARD_QUOTA_REDIS_URL` | unset | Memorystore URL (`redis://HOST:PORT/0`). Empty keeps in-process buckets (degraded). |
| `HEATGUARD_QUOTA_REDIS_CONNECT_TIMEOUT` | `0.05` | Shared-store connect timeout (seconds). |
| `HEATGUARD_QUOTA_REDIS_COMMAND_TIMEOUT` | `0.05` | Shared-store command timeout (seconds). |

> **gcloud comma footgun:** `--set-env-vars` / `--update-env-vars` split on commas by default.
> When `HEATGUARD_CORS_ORIGINS` lists multiple origins, use the caret delimiter form:
> `--update-env-vars='^@^HEATGUARD_CORS_ORIGINS=https://a.example,https://b.example'`.
> `scripts/cloud-run-release.sh` already uses `^@^`.
>
> **Integrator API keys:** mount `HEATGUARD_API_KEY_PEPPER` and `HEATGUARD_API_KEY_DIGESTS` as Cloud Run secret references. The digest bundle is a JSON object, not comma-separated — still use `^@^` if you combine it with other `--update-env-vars` / `--update-secrets` flags. Local/offline tests use `tests/fixtures/api_key_digests.json` (synthetic only); regenerate with `python scripts/generate_api_key_digests.py`.
>
> **Session JWTs:** mount `HEATGUARD_SESSION_SIGNING_SECRET` and `HEATGUARD_IDENTITY_SNAPSHOT` as Cloud Run secret references. Local/offline tests use `tests/fixtures/session_tokens.json` (synthetic only); regenerate with `python scripts/generate_session_token_fixture.py`. Clock-skew default is 30 seconds.
>
> **Boundary Terraform:** apply `infra/terraform` before you deploy with accounts. Secret versions are added out of band (`python scripts/generate_boundary_secret_payloads.py` for staging). Memorystore is reached through the VPC connector with `--vpc-egress=private-ranges-only` so Open-Meteo and the identity object stay on public HTTPS.

---

## Resource sizing

`scripts/cloud-run-release.sh` sets these:

- **Memory:** 1 GiB. Our tests with live weather peaked at 272 MB.
- **CPU:** 1, with extra while it starts.
- **Copies:** 0 when idle, 3 at most.

---

## Custom domain (optional)

1. [Map a domain to Cloud Run](https://cloud.google.com/run/docs/mapping-custom-domains)
2. Set CORS to the Cloud Run URL **and** every custom-domain origin. Use `^@^` so commas inside the allowlist are not parsed as extra env keys:

```bash
# Replace YOUR_SERVICE_URL with: gcloud run services describe heatguard --format='value(status.url)'
gcloud run services update heatguard --region="${REGION}" \
  --update-env-vars="^@^HEATGUARD_ENV=production@HEATGUARD_CORS_ORIGINS=https://YOUR_SERVICE_URL,https://heatguard.example.com"
```

The deploy always allows the service's own address. To add others on every deploy, put them in
`_CORS_ORIGINS` in `cloudbuild.yaml`, separated by commas:

```yaml
substitutions:
  _CORS_ORIGINS: "https://heatguard.example.com,https://app.example.com"
```

Same-origin hosting (dashboard and API on one Cloud Run URL) still needs
`HEATGUARD_CORS_ORIGINS` set to that URL whenever any cross-origin client may
appear; never rely on a wildcard default. A temporary `*` requires
`HEATGUARD_CORS_ALLOW_WILDCARD=true`.

---

## Troubleshooting

| What you see | What to do |
|--------------|------------|
| `503`, or a long wait, on the first visit | It was asleep. Wait, or set `--min-instances=1`. |
| The deploy says that the container failed to start | Read the log it links to. A missing secret is named there. |
| The planner loads but gives errors | Open `/health/ready`. It names what is wrong. |
| The last build step says that permission is denied | Once per project, give the account that Cloud Build runs as the roles **Cloud Run Admin** and **Service Account User**. |
| "Permission denied on secret" | Run the script again. It lets the service's account read the demo's secrets. |
| The build fails on `npm ci` | Commit `web/package-lock.json`. |
| Out of memory | Change `--memory` in `scripts/cloud-run-release.sh`. |

---

## Cost note

The demo is billed while someone is using it, plus pennies for its images and secrets. A copy kept
awake with `--min-instances=1` is billed all the time.

Accounts add the shared quota store: always-on Memorystore BASIC 1 GiB plus a Serverless VPC Access
connector (e2-micro, min 2). See `infra/terraform/README.md`. Per-instance-only quota was rejected:
it is cheaper but under-counts by up to 3× at max-instances=3.

The server calls out to Open-Meteo's open data on Amazon S3, to its paid service if you set a key,
and to Cloud Storage for the accounts file. Memorystore is reached over the private connector, so it
is not another public address.
