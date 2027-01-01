"""FastAPI backend exposing the HeatGuard engine to the dashboards.

Run with:  uvicorn heatguard.api:app --reload
Thin layer over ``heatguard.service``.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from contextlib import asynccontextmanager
from datetime import date

from collections.abc import Mapping, Sequence
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from . import health as health_probes
from . import planning, service
from .boundary.api_keys import KeyStoreRef, load_key_store
from .boundary.auth_mode import AuthModeRef, load_auth_modes
from .boundary.cors_config import ConfigurationError, CorsSettings, resolve_cors_settings
from .boundary.enforcement import EnforcementMiddleware
from .boundary.quota import QuotaRef, load_quota_runtime
from .boundary.session_tokens import SessionAuthRef, load_session_auth
# OpenAPI-only: responses=model populates required arrays without response_model
# filtering, which would reorder/drop keys and break golden bytes (WO-012).
from .contracts import HourAdvisoryPayload, TimelineResponse
from .headers import HeadersMiddleware
from .observability import CorrelationMiddleware, configure_logging, get_logger
from .sites import get_site
from .types import MetabolicCategory
from .weather.live import WeatherUnavailable

log = get_logger(__name__)
_KEY_STORE_REF = KeyStoreRef()
_SESSION_AUTH_REF = SessionAuthRef()
_AUTH_MODE_REF = AuthModeRef()
_QUOTA_REF = QuotaRef()


def bind_key_store(application: FastAPI | None = None, env: Mapping[str, str] | None = None) -> None:
    """Load HMAC digests once and attach them for EnforcementMiddleware."""
    store = load_key_store(env if env is not None else os.environ)
    _KEY_STORE_REF.store = store
    if application is not None:
        application.state.key_store = store


def bind_session_auth(
    application: FastAPI | None = None, env: Mapping[str, str] | None = None
) -> None:
    """Load HS256 signing material and identity snapshot once for the pass."""
    auth = load_session_auth(env if env is not None else os.environ)
    _SESSION_AUTH_REF.auth = auth
    if application is not None:
        application.state.session_auth = auth


def bind_auth_modes(
    application: FastAPI | None = None, env: Mapping[str, str] | None = None
) -> None:
    """Resolve per-group dual/enforce posture once for EnforcementMiddleware."""
    snapshot = load_auth_modes(env if env is not None else os.environ)
    _AUTH_MODE_REF.snapshot = snapshot
    if application is not None:
        application.state.auth_modes = snapshot


def bind_quota(
    application: FastAPI | None = None,
    env: Mapping[str, str] | None = None,
    *,
    clock: Any = None,
    shared_store: Any = None,
) -> None:
    """Resolve bucket sizing and attach in-process and/or shared quota stores."""
    runtime = load_quota_runtime(
        env if env is not None else os.environ,
        clock=clock,
        shared_store=shared_store,
    )
    _QUOTA_REF.runtime = runtime
    if application is not None:
        application.state.quota = runtime


def _warm_caches() -> None:
    """Pre-load ML model and policy index; optionally pre-compute demo payloads."""
    from .observability.tracing import ATTR_SITE_KEY, span
    from .policy_retrieval import _build_index
    from .risk_model import _load_model

    with span("lifespan.warm_up"):
        with span("lifespan.load_risk_model"):
            _load_model()
        with span("lifespan.build_policy_index"):
            try:
                _build_index()
            except FileNotFoundError:
                log.warning(
                    "policy_corpus_missing",
                    message="Policy corpus missing — skipping policy retrieval warm-up",
                )

        if os.environ.get("HEATGUARD_WARM_DEMOS", "").lower() in ("1", "true", "yes"):
            for site in service.DEMOS:
                log.info("warming_demo", site_key=site)
                with span("lifespan.warm_demo", **{ATTR_SITE_KEY: site}):
                    service.build_demo(site, 100)


def _boot_identity_store() -> None:
    """Materialize the identity snapshot before warm caches. Never raises."""
    from .identity.snapshot import boot_identity_store, last_load_error

    started = time.perf_counter()
    snapshot = boot_identity_store()
    duration = round(time.perf_counter() - started, 3)
    if snapshot is None:
        err = last_load_error()
        log.warning(
            "heatguard.identity.boot_failed",
            reason=(err.reason if err is not None else "unpublished"),
            duration_seconds=duration,
        )
        return
    log.info(
        "heatguard.identity.boot",
        generation=snapshot.generation,
        principal_count=snapshot.principal_count,
        duration_seconds=duration,
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    configure_logging()
    from .observability import metrics as obs_metrics
    from .observability.tracing import configure_tracing

    configure_tracing(app)
    obs_metrics.warn_if_multiprocess_unconfigured()
    obs_metrics.maybe_configure_export()
    bind_key_store(app)
    bind_session_auth(app)
    bind_auth_modes(app)
    bind_quota(app)
    _boot_identity_store()
    v = sys.version_info
    log.info(
        "heatguard.runtime",
        python=f"{v.major}.{v.minor}.{v.micro}",
    )
    loop = asyncio.get_running_loop()
    started = time.perf_counter()
    await loop.run_in_executor(None, _warm_caches)
    obs_metrics.record_process_start_duration(time.perf_counter() - started)
    yield


app = FastAPI(
    title="HeatGuard API",
    version="0.1.0",
    description="Tells an outdoor crew when to work, drink, rest and stop, from the heat at the site now.",
    lifespan=lifespan,
)


@app.exception_handler(RequestValidationError)
async def _refuse_invalid_request(_: Request, exc: RequestValidationError) -> JSONResponse:
    """FastAPI's own reply, except that NaN and infinity are echoed as text.

    The reply quotes the refused value, and JSON has no way to write those two.
    """
    detail = json.loads(json.dumps(jsonable_encoder(exc.errors())), parse_constant=str)
    return JSONResponse({"detail": detail}, status_code=422)


def register_cors_middleware(
    application: FastAPI,
    env: Mapping[str, str] | None = None,
) -> CorsSettings:
    """Attach enumerated CORS middleware from the environment-scoped resolver.

    Raises ``ConfigurationError`` on illegal production wildcards / empty allowlists
    so Cloud Run revisions fail closed rather than serving ``*``.
    """
    settings = resolve_cors_settings(env if env is not None else os.environ)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.origins),
        allow_methods=list(settings.methods),
        allow_headers=list(settings.headers),
        allow_credentials=settings.allow_credentials,
    )
    return settings


# Innermost enforcement chokepoint (added first → closest to the application).
# Starlette runs last-added outermost, so runtime order is:
# Correlation → CORS → Enforcement → app.
# Lifespan re-binds the store; import-time bind covers TestClient without lifespan.
# Route-table coverage (WO-006): tests/fixtures/route_inventory.json must list every
# live method-path pair and static mount; new routes fail CI until classified.
app.add_middleware(
    EnforcementMiddleware,
    key_store_ref=_KEY_STORE_REF,
    session_auth_ref=_SESSION_AUTH_REF,
    auth_mode_ref=_AUTH_MODE_REF,
    quota_ref=_QUOTA_REF,
)
try:
    bind_key_store(app)
    bind_session_auth(app)
    bind_auth_modes(app)
    bind_quota(app)
except ConfigurationError:
    pass
# Environment-scoped allowlist (dev → localhost Vite; production requires explicit origins).
register_cors_middleware(app)
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(HeadersMiddleware)
# Outermost correlation / access log (Starlette runs last-added middleware first).
app.add_middleware(CorrelationMiddleware)

# Private surface — /metrics is mounted, but returns 404 unless explicitly enabled.
_private_router = APIRouter(tags=["private"], include_in_schema=False)


@_private_router.get("/metrics")
def private_metrics():
    """Prometheus exposition (internal only; 404 when metrics disabled)."""
    from .observability import metrics as obs_metrics

    if not obs_metrics.metrics_enabled():
        raise HTTPException(status_code=404, detail="Not Found")
    try:
        body = obs_metrics.render_prometheus()
    except Exception:
        log.exception("metrics.exposition_failed")
        return Response(
            content="metrics exposition failed\n",
            status_code=500,
            media_type="text/plain",
        )
    return Response(content=body, media_type="text/plain; version=0.0.4; charset=utf-8")


def _registered_paths(routes: Sequence[Any]) -> set[str]:
    """Collect paths from ``app.routes``, including ``include_router`` wrappers."""
    paths: set[str] = set()
    for route in routes:
        original = getattr(route, "original_router", None)
        nested = getattr(original, "routes", None) if original is not None else None
        if nested:
            paths |= _registered_paths(nested)
            continue
        path = getattr(route, "path", None)
        if isinstance(path, str) and path:
            paths.add(path)
    return paths


def mount_private_routes(application: FastAPI | None = None) -> bool:
    """Attach private routes once. Exposition itself stays gated by ``HEATGUARD_METRICS_ENABLED``."""
    target = application or app
    if "/metrics" not in _registered_paths(target.routes):
        target.include_router(_private_router)
    return True


# Mount before optional static ``/`` so ``/metrics`` is not swallowed by StaticFiles.
mount_private_routes(app)


def _legacy_health_body() -> dict:
    # Deprecated alias — unconditional 200 for Docker HEALTHCHECK / run_demo.sh.
    # Interpreter observability retained for WO-008 drift / Cloud Run triage.
    v = sys.version_info
    return {
        "status": "ok",
        "python": {
            "major": v.major,
            "minor": v.minor,
            "patch": v.micro,
            "version": f"{v.major}.{v.minor}.{v.micro}",
        },
    }


@app.get(
    "/health/live",
    summary="Liveness probe",
    description="Process liveness only. Never touches disk, caches, or the network.",
)
async def health_live(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return health_probes.liveness()


@app.get(
    "/health/ready",
    summary="Readiness probe",
    description=(
        "Dependency readiness. Returns 200 ready, 200 degraded (optional deps missing), "
        "or 503 not_ready (hard deps missing). Open-Meteo is never probed."
    ),
    responses={503: {"description": "Hard dependency missing"}},
)
def health_ready(response: Response):
    response.headers["Cache-Control"] = "no-store"
    result = health_probes.get_readiness()
    body = result.to_dict()
    if result.status == "not_ready":
        return JSONResponse(body, status_code=503, headers={"Cache-Control": "no-store"})
    return body


@app.get(
    "/health",
    deprecated=True,
    summary="Deprecated health alias",
    description=(
        "Deprecated unconditional 200 alias retained for backwards compatibility. "
        "Prefer GET /health/live (liveness) or GET /health/ready (readiness)."
    ),
)
def health() -> dict:
    return _legacy_health_body()


@app.get(
    "/health/",
    include_in_schema=False,
    deprecated=True,
)
def health_trailing_slash() -> dict:
    """Deprecated unconditional 200 alias (trailing slash)."""
    return _legacy_health_body()


@app.get("/sites")
def sites() -> list[dict]:
    return service.list_sites()


def _working_notes() -> None:
    """The product doesn't use these. Some are estimates we withdrew, and some score one person's risk."""
    if os.environ.get("HEATGUARD_ENV") == "production" and os.environ.get("HEATGUARD_WORKING_NOTES") != "1":
        raise HTTPException(404, "Not Found")


# Kept for the record and for work on the engine, and not public.
_NOT_PUBLIC = {
    "dependencies": [Depends(_working_notes)],
    "include_in_schema": os.environ.get("HEATGUARD_ENV") != "production",
}


@app.get("/demos", **_NOT_PUBLIC)
def demos() -> list[str]:
    return list(service.DEMOS)


@app.get("/demo/{site_key}", **_NOT_PUBLIC)
def demo(site_key: str, crew: int = Query(100, ge=1, le=100000)) -> dict:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'. Try: {', '.join(service.DEMOS)}")
    try:
        return service.build_demo(site_key, crew)
    except FileNotFoundError:
        raise HTTPException(503, "Demo weather not cached. Run `heatguard fetch-demo`.")


_INTENSITIES = {m.value for m in MetabolicCategory}


def _check_intensity(intensity: str | None) -> None:
    if intensity is not None and intensity not in _INTENSITIES:
        raise HTTPException(400, f"intensity must be one of {sorted(_INTENSITIES)}")


@app.get(
    "/timeline/{site_key}/{day}",
    responses={200: {"model": TimelineResponse}},
    **_NOT_PUBLIC,
)
def timeline(
    site_key: str,
    day: str,
    intensity: str | None = Query(None, description="light|moderate|heavy|very_heavy (default: demo's)"),
    newcomer_days: int = Query(0, ge=0, le=14, description="days-on-job for the new-worker lane"),
) -> dict:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    _check_intensity(intensity)
    try:
        return service.timeline_for_day(site_key, date.fromisoformat(day), intensity, newcomer_days)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")


@app.get(
    "/hour/{site_key}/{day}/{hour}",
    responses={200: {"model": HourAdvisoryPayload}},
    **_NOT_PUBLIC,
)
def hour(
    site_key: str,
    day: str,
    hour: int,
    worker: str = Query("veteran", pattern="^(veteran|newcomer)$"),
    newcomer_days: int = Query(0, ge=0, le=14),
    intensity: str | None = Query(None),
    measured_wbgt: float | None = Query(None, ge=0, le=60, description="on-site meter reading degC; overrides the estimate"),
) -> dict:
    """One hour's advisory for a chosen worker/intensity, optionally using a
    measured WBGT instead of the model estimate (returns both for comparison)."""
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    if not 0 <= hour <= 23:
        raise HTTPException(400, "hour must be 0..23")
    _check_intensity(intensity)
    try:
        return service.hour_advisory(
            site_key, date.fromisoformat(day), hour, worker, newcomer_days, intensity, measured_wbgt
        )
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    except KeyError as exc:
        raise HTTPException(404, str(exc).strip('"')) from exc


@app.get("/impact/{site_key}", **_NOT_PUBLIC)
def impact(site_key: str, crew: int = Query(100, ge=1, le=100000)) -> dict:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    return service.season_impact(site_key, crew)


@app.get("/economics/{site_key}", **_NOT_PUBLIC)
def economics(site_key: str, crew: int = Query(100, ge=1, le=100000)) -> dict:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    return service.business_case(site_key, crew)


@app.get("/sensitivity/{site_key}", **_NOT_PUBLIC)
def sensitivity(site_key: str, crew: int = Query(100, ge=1, le=100000)) -> list[dict]:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    return service.impact_sensitivity(site_key, crew)


@app.get("/scale/{site_key}", **_NOT_PUBLIC)
def scale(
    site_key: str,
    workforce: int = Query(5000, ge=1, le=50_000_000, description="workers to project the impact to"),
) -> dict:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    from .scale import SCALE_CONTEXT, WORKFORCE_PRESETS

    return {
        "projection": service.scale_projection(site_key, workforce),
        "presets": WORKFORCE_PRESETS,
        "context": SCALE_CONTEXT,
    }


@app.get("/backtest", **_NOT_PUBLIC)
def backtest() -> dict:
    return service.backtest()


@app.get("/datasets")
def datasets() -> dict:
    return service.list_datasets()


@app.get("/forecast/{site_key}", **_NOT_PUBLIC)
def forecast(site_key: str) -> dict:
    try:
        get_site(site_key)
    except KeyError:
        raise HTTPException(404, f"Unknown site '{site_key}'.")
    try:
        return service.forecast_timeline(site_key)
    except WeatherUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


def _answer(run, question) -> dict:
    """Planner errors become messages a site manager can act on."""
    try:
        return run(question)
    except planning.PlanningError as exc:
        raise HTTPException(422, str(exc)) from exc
    except planning.Busy as exc:
        raise HTTPException(503, str(exc), headers={"Retry-After": "60"}) from exc
    except WeatherUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


@app.post("/live", summary="What a crew should be doing this minute, and for the rest of the shift")
def live_board(question: planning.LiveQuestion) -> dict:
    """Work, drink, rest and stop for today, from the best figure we have for conditions at the site now.

    A reading from the site's own meter counts for more than anything we can work out.
    Nothing sent here is stored.
    """
    return _answer(planning.live, question)


@app.post("/plan", summary="Plan the coming shifts for a site")
def plan_shifts(question: planning.PlanQuestion) -> dict:
    """The shift, breaks and task order that keep the most work inside heat limits.

    Outdoor work is never placed inside a midday ban. Nothing sent here is stored.
    """
    return _answer(planning.plan, question)


@app.post("/site-check", summary="Replay last summer against a site's usual shift")
def site_check(question: planning.ShiftQuestion) -> dict:
    """How often the usual shift passed heat limits, and what moving it would have kept."""
    return _answer(planning.site_check, question)


@app.post("/meter-check", summary="Hold a site's heat-meter log against the live board")
def meter_check(question: planning.MeterLogQuestion) -> dict:
    """What the live board would have shown at each reading, and the stops that it would have missed.

    Nothing sent here is stored.
    """
    return _answer(planning.check_log, question)


@app.get("/policy/corpus", **_NOT_PUBLIC)
def policy_corpus() -> list[dict]:
    from .datasets import load_policy_corpus

    return [
        {"id": p["id"], "title": p["title"], "path": f"data/{p['path']}", "chars": len(p["text"])}
        for p in load_policy_corpus()
    ]


@app.get("/policy/demo-questions", **_NOT_PUBLIC)
def policy_demo_questions() -> list[str]:
    return service.policy_demo_questions()


class PolicyQueryRequest(BaseModel):
    question: str
    top_k: int = 3


@app.post("/policy/query", **_NOT_PUBLIC)
def policy_query(req: PolicyQueryRequest) -> dict:
    if not req.question.strip():
        raise HTTPException(400, "question must not be empty")
    return service.policy_query(req.question.strip(), top_k=req.top_k)


@app.get("/compliance/{site_key}/export", **_NOT_PUBLIC)
def compliance_export(site_key: str, fmt: str = Query("csv", pattern="^(csv|jsonl)$")) -> Response:
    if site_key not in service.DEMOS:
        raise HTTPException(404, f"Unknown demo '{site_key}'.")
    log = service.compliance_for_day(site_key, service.DEMOS[site_key]["focus_day"])
    if fmt == "csv":
        return Response(log.export_csv(), media_type="text/csv",
                        headers={"Content-Disposition": f"attachment; filename={site_key}_compliance.csv"})
    return Response(log.export_jsonl(), media_type="application/x-ndjson")


class DecideRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    site_key: str = "riyadh"
    tdb: float = Field(..., ge=-10, le=60, description="air temperature degC")
    rh: float = Field(..., ge=0, le=100, description="relative humidity %")
    wind: float = Field(2.0, ge=0, le=40, description="wind speed m/s")
    solar: float = Field(800.0, ge=0, le=1400, description="shortwave radiation W/m2")
    hour: int = Field(12, ge=0, le=23)
    intensity: str = "heavy"
    days_on_job: int = Field(120, ge=0, le=3650)
    acclimatized: bool = True
    experienced: bool = False
    measured_wbgt: float | None = Field(None, ge=0, le=60)
    weight_kg: float = Field(75.0, ge=30, le=250)
    height_m: float = Field(1.75, ge=1.2, le=2.4)
    age: int = Field(30, ge=14, le=100)
    has_comorbidity: bool = False


@app.post(
    "/decide",
    responses={200: {"model": HourAdvisoryPayload}},
    **_NOT_PUBLIC,
)
def decide(req: DecideRequest) -> dict:
    if req.intensity not in {m.value for m in MetabolicCategory}:
        raise HTTPException(400, f"intensity must be one of {[m.value for m in MetabolicCategory]}")
    try:
        return service.decide_one(
            req.site_key, req.tdb, req.rh, req.wind, req.solar, req.hour, req.intensity,
            req.days_on_job, req.acclimatized, req.experienced, req.measured_wbgt,
            req.weight_kg, req.height_m, req.age, req.has_comorbidity,
        )
    except KeyError as exc:
        raise HTTPException(404, f"Unknown site '{req.site_key}'") from exc


def _resolve_static_dirs() -> tuple[str | None, str | None]:
    """Landing + dashboard static dirs from env, or repo defaults for local dev."""
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]

    landing = os.environ.get("HEATGUARD_LANDING_DIR")
    if landing:
        landing = landing if Path(landing).is_dir() else None
    else:
        candidate = root / "landing"
        landing = str(candidate) if candidate.is_dir() else None

    static = os.environ.get("HEATGUARD_STATIC_DIR")
    if static:
        static = static if Path(static).is_dir() else None
    else:
        candidate = root / "web" / "dist"
        static = str(candidate) if candidate.is_dir() else None

    return landing, static


def _mount_optional_static() -> None:
    """Serve landing at / and the React dashboard at /dashboard/ (Cloud Run / Docker / dev).

    Landing is committed and always mounted in pytest. ``web/dist`` is gitignored, so
    the dashboard redirect + mount are optional inventory rows (WO-006).
    """
    from pathlib import Path

    from fastapi.staticfiles import StaticFiles

    from .website import Website

    landing_dir, static_dir = _resolve_static_dirs()

    if static_dir and Path(static_dir).is_dir():
        @app.get("/dashboard", include_in_schema=False)
        def _dashboard_redirect() -> RedirectResponse:
            return RedirectResponse(url="/dashboard/", status_code=308)

        app.mount(
            "/dashboard",
            StaticFiles(directory=static_dir, html=True),
            name="dashboard",
        )

    if landing_dir:
        @app.get("/landing", include_in_schema=False)
        @app.get("/landing/", include_in_schema=False)
        def _landing_legacy_redirect() -> RedirectResponse:
            return RedirectResponse(url="/", status_code=308)

        app.mount("/", Website(directory=landing_dir, html=True), name="landing")


_mount_optional_static()
