"""Shared application service — assembles demo/timeline/decision/impact payloads.

Reused by the CLI, the FastAPI backend, the Streamlit app, and the notebook so the
narrative is computed in exactly one place.
"""
from __future__ import annotations

import math
from dataclasses import asdict
from datetime import date, datetime
from functools import lru_cache

from . import calendar_ban, economics, impact, legal_precedence, scale
from .compliance import ComplianceLog
from .datasets import inventory as dataset_inventory
from .scheduler import schedule
from .sites import get_site, load_sites
from .types import MetabolicCategory, Signal, Weather, Worker
from .weather import daytime, fetch_archive, replay_worker
from .weather.live import ATTRIBUTION, LIVE
from .weather.openmeteo import to_hour_means
from .wbgt import estimate_wbgt

_PROTECTIVE = (Signal.STOP, Signal.REST_IN_SHADE)
WORK_START, WORK_END = 5, 19

# Committed demo datasets / narratives (archive cache + focus-day story).
DEMOS: dict[str, dict] = {
    "dubai": {
        "site": "dubai",
        "focus_day": date(2025, 5, 16),
        "season_start": date(2025, 5, 1),
        "season_end": date(2025, 9, 15),
        "intensity": MetabolicCategory.HEAVY,
        "headline": "Dubai, May 2025 — extreme heat arrived before the calendar ban started.",
    },
    "riyadh": {
        "site": "riyadh",
        "focus_day": date(2024, 7, 15),
        "season_start": date(2024, 6, 1),
        "season_end": date(2024, 9, 15),
        "intensity": MetabolicCategory.HEAVY,
        "headline": "Riyadh, summer — the ban 'protects' 12:00-15:00 but misses the humid morning.",
    },
    "abu_dhabi": {
        "site": "abu_dhabi",
        "focus_day": date(2025, 5, 26),
        "season_start": date(2025, 5, 1),
        "season_end": date(2025, 9, 15),
        "intensity": MetabolicCategory.HEAVY,
        "headline": "Abu Dhabi, May 2025 — coastal humidity drives WBGT up before the UAE ban season starts.",
    },
    "doha": {
        "site": "doha",
        "focus_day": date(2024, 6, 21),
        "season_start": date(2024, 6, 1),
        "season_end": date(2024, 9, 15),
        "intensity": MetabolicCategory.HEAVY,
        "headline": "Doha, summer — Qatar's WBGT law helps at noon but not the humid morning or late shift.",
    },
}


def _veteran() -> Worker:
    return Worker("veteran", days_on_job=120, acclimatized=True)


def _newcomer(days_on_job: int = 0) -> Worker:
    return Worker(f"newcomer-day{days_on_job}", days_on_job=days_on_job, acclimatized=False)


def _intensity(intensity: str | None, cfg: dict) -> MetabolicCategory:
    """Resolve a work-intensity string to a category, defaulting to the demo's."""
    if not intensity:
        return cfg["intensity"]
    return MetabolicCategory(intensity)


def _worker_for(kind: str, newcomer_days: int = 0) -> Worker:
    return _newcomer(newcomer_days) if kind == "newcomer" else _veteran()


def list_sites() -> list[dict]:
    out = []
    for key, s in load_sites().items():
        out.append({
            "key": key, "name": s.name, "lat": s.lat, "lon": s.lon,
            "country": s.country, "ban": calendar_ban.describe(s.country),
            "is_demo": key in DEMOS,
        })
    return out


def load_season(site_key: str):
    cfg = DEMOS[site_key]
    site = get_site(cfg["site"])
    weathers = fetch_archive(site, cfg["season_start"], cfg["season_end"])  # cached
    return cfg, site, weathers


def available_days(site_key: str) -> list[str]:
    _, _, season = load_season(site_key)
    return sorted({str(w.timestamp.date()) for w in season})


def _row(w: Weather, site, cat, veteran, newcomer) -> dict:
    av = schedule(w, site, veteran, cat)
    an = schedule(w, site, newcomer, cat)
    banned = calendar_ban.is_block_banned(site.country, w.timestamp, wbgt_c=av.wbgt_c)
    ban_desc = calendar_ban.describe(site.country)
    gap = (av.signal in _PROTECTIVE or an.signal in _PROTECTIVE) and not banned
    av_eff = legal_precedence.effective_advisory(av, banned, ban_desc)
    an_eff = legal_precedence.effective_advisory(an, banned, ban_desc)
    return {
        "hour": w.timestamp.hour,
        "time": w.timestamp.strftime("%H:%M"),
        "tdb_c": round(w.tdb_c, 1),
        "rh_pct": round(w.rh_pct, 0),
        "wbgt_c": round(av.wbgt_c, 1),
        "wbgt_source": av.wbgt_source,
        "veteran": av.to_dict(),
        "newcomer": an.to_dict(),
        "veteran_effective": av_eff.to_dict(),
        "newcomer_effective": an_eff.to_dict(),
        "legal": legal_precedence.legal_status(site.country, w.timestamp, av.wbgt_c, av),
        "banned": banned,
        "gap": gap,
    }


def timeline_for_day(
    site_key: str, day: date, intensity: str | None = None, newcomer_days: int = 0
) -> dict:
    cfg, site, season = load_season(site_key)
    cat = _intensity(intensity, cfg)
    veteran, newcomer = _veteran(), _newcomer(newcomer_days)
    rows = [
        _row(w, site, cat, veteran, newcomer)
        for w in season
        if w.timestamp.date() == day and WORK_START <= w.timestamp.hour <= WORK_END
    ]
    from .observability.metrics import observe_engine_decisions_batch

    observe_engine_decisions_batch(
        (r["veteran"]["signal"], r["wbgt_source"]) for r in rows
    )
    observe_engine_decisions_batch(
        (r["newcomer"]["signal"], r["wbgt_source"]) for r in rows
    )
    return {
        "site": site.name,
        "country": site.country,
        "date": str(day),
        "intensity": cat.value,
        "newcomer_days": newcomer_days,
        "rows": rows,
        "gap_hours": sum(r["gap"] for r in rows),
    }


def hour_advisory(
    site_key: str,
    day: date,
    hour: int,
    worker_kind: str = "veteran",
    newcomer_days: int = 0,
    intensity: str | None = None,
    measured_wbgt: float | None = None,
) -> dict:
    """Recompute one hour's advisory for a specific worker/intensity, optionally
    overriding the estimated WBGT with an on-site meter reading. Returns the
    advisory plus the model ESTIMATE for a sensor-vs-estimate comparison."""
    cfg, site, season = load_season(site_key)
    cat = _intensity(intensity, cfg)
    w = next(
        (x for x in season if x.timestamp.date() == day and x.timestamp.hour == hour),
        None,
    )
    if w is None:
        raise KeyError(f"No weather for {site_key} {day} {hour:02d}:00")
    worker = _worker_for(worker_kind, newcomer_days)
    est = estimate_wbgt(w, site)  # always compute the estimate, for comparison
    adv = schedule(w, site, worker, cat, measured_wbgt_c=measured_wbgt)
    from .observability.metrics import observe_engine_decision

    observe_engine_decision(signal=adv.signal.value, wbgt_source=adv.wbgt_source)
    ban_desc = calendar_ban.describe(site.country)
    payload = legal_precedence.operational_payload(
        adv, country=site.country, ban_description=ban_desc
    )
    payload.update({
        "model_source": adv.personal_risk_model_source,
        "estimated_wbgt_c": round(est.wbgt_c, 1),
        "estimated_source": est.source,
        "measured": measured_wbgt is not None,
        "banned": payload["legal"]["banned"],
        "ban_description": ban_desc,
    })
    return payload


@lru_cache(maxsize=8)
def _season_hourly(site_key: str):
    """One representative-worker season replay -> (hourly[(advisory, banned)], season_days).

    Cached per site — season replay is expensive (PHS + scheduler on every work hour).
    Engine per-hour spans are suppressed; this span carries ``heatguard.site_key``
    and ``heatguard.rows``.
    """
    from .observability.tracing import (
        ATTR_ROWS,
        ATTR_SITE_KEY,
        set_attrs,
        span,
        suppress_engine_spans,
    )

    with span("service.season_replay", **{ATTR_SITE_KEY: site_key}) as sp:
        with suppress_engine_spans():
            cfg, site, season = load_season(site_key)
            # WORK_END is inclusive for the timeline/compliance views; daytime() is
            # half-open, so +1 keeps the impact window identical (hours 5..19).
            work = daytime(season, WORK_START, WORK_END + 1)
            advs = replay_worker(work, site, _veteran(), cfg["intensity"])
            from .observability.metrics import observe_engine_decisions_batch

            observe_engine_decisions_batch((a.signal.value, a.wbgt_source) for a in advs)
            hourly = impact.pair_with_ban(advs, site.country)
            season_days = len({w.timestamp.date() for w in work})
            set_attrs(sp, **{ATTR_ROWS: len(work)})
            return hourly, season_days


def season_impact_report(site_key: str, crew: int = 100):
    hourly, days = _season_hourly(site_key)
    return impact.estimate_impact(hourly, crew_size=crew, season_days=days)


def season_impact(site_key: str, crew: int = 100) -> dict:
    return season_impact_report(site_key, crew).to_dict()


def business_case(site_key: str, crew: int = 100) -> dict:
    return economics.business_case(season_impact_report(site_key, crew)).to_dict()


def impact_sensitivity(site_key: str, crew: int = 100) -> list[dict]:
    hourly, days = _season_hourly(site_key)
    return impact.sensitivity(hourly, crew, days)


def scale_projection(site_key: str, workforce: int = 5000, crew: int = 100) -> dict:
    """The June 2026 workforce projection, kept for the record. Not for quoting: see ``scale``."""
    report = season_impact_report(site_key, crew)
    return scale.project(report, workforce).to_dict()


def compliance_for_day(site_key: str, day: date) -> ComplianceLog:
    from .observability import COMPLIANCE_APPEND, get_logger
    from .observability import logging as obs_logging

    cfg, site, season = load_season(site_key)
    cat = cfg["intensity"]
    clog = ComplianceLog(f"{site.name} demo site", site_key=site_key)
    token = obs_logging.compliance_bulk_mode(True)
    ban_desc = calendar_ban.describe(site.country)
    try:
        for w in season:
            if w.timestamp.date() == day and WORK_START <= w.timestamp.hour <= WORK_END:
                scientific = schedule(w, site, _veteran(), cat)
                banned = calendar_ban.is_block_banned(
                    site.country, w.timestamp, wbgt_c=scientific.wbgt_c
                )
                # Compliance exports are operational records — never log unauthorized WORK.
                clog.append(
                    legal_precedence.effective_advisory(scientific, banned, ban_desc),
                    water_available=True,
                )
    finally:
        obs_logging.compliance_bulk_reset(token)
    # One summary event for the season-day replay (volume ceiling).
    if clog.records:
        get_logger(__name__).info(
            COMPLIANCE_APPEND,
            site_key=site_key,
            seq=clog.records[-1].seq,
            kind="season_day_summary",
            record_count=len(clog.records),
        )
    return clog


def build_demo(site_key: str, crew: int = 100) -> dict:
    from .observability.tracing import ATTR_SITE_KEY, span

    with span("service.build_demo", **{ATTR_SITE_KEY: site_key}):
        return _build_demo_impl(site_key, crew)


def _build_demo_impl(site_key: str, crew: int = 100) -> dict:
    cfg, site, season = load_season(site_key)
    focus = cfg["focus_day"]
    tl = timeline_for_day(site_key, focus)
    log = compliance_for_day(site_key, focus)
    peak = max(season, key=lambda w: w.tdb_c)

    # one season replay feeds impact + economics + sensitivity
    hourly, days = _season_hourly(site_key)
    report = impact.estimate_impact(hourly, crew_size=crew, season_days=days)
    return {
        "site": {"key": site_key, "name": site.name, "country": site.country, "lat": site.lat, "lon": site.lon},
        "headline": cfg["headline"],
        "intensity": cfg["intensity"].value,
        "ban": {"country": site.country, "description": calendar_ban.describe(site.country)},
        "focus_day": str(focus),
        "available_days": sorted({str(w.timestamp.date()) for w in season}),
        "peak": {"tdb_c": round(peak.tdb_c, 1), "when": peak.timestamp.strftime("%Y-%m-%d %H:%M")},
        "timeline": tl,
        "compliance": {
            "summary": log.summary(),
            "records": [asdict(r) for r in log.records],
            "csv": log.export_csv(),
        },
        "impact": report.to_dict(),
        "economics": economics.business_case(report).to_dict(),
        "sensitivity": impact.sensitivity(hourly, crew, days),
    }


def decide_one(
    site_key: str,
    tdb: float,
    rh: float,
    wind: float = 2.0,
    solar: float = 800.0,
    hour: int = 12,
    intensity: str = "heavy",
    days_on_job: int = 120,
    acclimatized: bool = True,
    experienced: bool = False,
    measured_wbgt: float | None = None,
    weight_kg: float = 75.0,
    height_m: float = 1.75,
    age: int = 30,
    has_comorbidity: bool = False,
) -> dict:
    from .observability import ENGINE_DECIDE, get_logger

    site = get_site(site_key)
    ts = datetime.now().astimezone().replace(hour=hour, minute=0, second=0, microsecond=0)
    w = Weather(ts, tdb, rh, wind, solar, solar * 0.85, tdb - 15, 1013.0)
    worker = Worker(
        "api",
        days_on_job=days_on_job,
        acclimatized=acclimatized,
        experienced_elsewhere=experienced,
        weight_kg=weight_kg,
        height_m=height_m,
        age=age,
        has_comorbidity=has_comorbidity,
    )
    av = schedule(w, site, worker, MetabolicCategory(intensity), measured_wbgt_c=measured_wbgt)
    from .observability.metrics import observe_engine_decision

    observe_engine_decision(signal=av.signal.value, wbgt_source=av.wbgt_source)
    get_logger(__name__).info(
        ENGINE_DECIDE,
        site_key=site_key,
        wbgt_c=round(av.wbgt_c, 2),
        wbgt_source=av.wbgt_source,
        signal=av.signal.value,
    )
    ban_desc = calendar_ban.describe(site.country)
    payload = legal_precedence.operational_payload(
        av, country=site.country, ban_description=ban_desc
    )
    payload["model_source"] = av.personal_risk_model_source
    payload["banned"] = payload["legal"]["banned"]
    payload["ban_description"] = ban_desc
    return payload


def backtest() -> dict:
    return impact.backtest_nicaragua()


def list_datasets() -> dict:
    return dataset_inventory()


def policy_query(question: str, top_k: int = 3) -> dict:
    from .policy_retrieval import query_policy

    return query_policy(question, top_k=top_k).to_dict()


def policy_demo_questions() -> list[str]:
    from .policy_retrieval import list_demo_questions

    return list_demo_questions()


def _default_intensity(site_key: str) -> MetabolicCategory:
    if site_key in DEMOS:
        return DEMOS[site_key]["intensity"]
    return MetabolicCategory.HEAVY


def _longest_run(hours: list[int]) -> tuple[int, int] | None:
    """``(start, end)`` of the longest stretch of consecutive hours; ``end`` is exclusive."""
    best: tuple[int, int] | None = None
    start = previous = None
    for h in hours:
        if previous is None or h != previous + 1:
            start = h
        previous = h
        if best is None or h + 1 - start > best[1] - best[0]:
            best = (start, h + 1)
    return best


def forecast_timeline(site_key: str) -> dict:
    """Hour-by-hour signals over the forecast, for one worker of each kind.

    The recommended window is the longest unbroken run of lawful WORK hours on one day,
    today. :mod:`heatguard.planner` builds whole shifts.
    """
    from .observability.tracing import (
        ATTR_HORIZON_HOURS,
        ATTR_ROWS,
        ATTR_SITE_KEY,
        set_attrs,
        span,
    )

    with span("service.forecast_timeline", **{ATTR_SITE_KEY: site_key}) as sp:
        site = get_site(site_key)
        cat = _default_intensity(site_key)
        veteran, newcomer = _veteran(), _newcomer()
        feed = LIVE.forecast(site)
        rows = to_hour_means(list(feed.samples))
        issued = feed.today
        work_rows = [
            w for w in rows
            if WORK_START <= w.timestamp.hour <= WORK_END
            and math.isfinite(w.tdb_c) and math.isfinite(w.rh_pct)
            and (feed.source == "sample" or w.timestamp.date() >= issued)
        ]
        timeline_rows: list[dict] = []
        danger_hours = work_hours = 0
        lawful_today: list[int] = []

        decision_pairs: list[tuple[str, str]] = []
        for w in work_rows:
            av = schedule(w, site, veteran, cat)
            an = schedule(w, site, newcomer, cat)
            decision_pairs.append((av.signal.value, av.wbgt_source))
            decision_pairs.append((an.signal.value, an.wbgt_source))
            banned = calendar_ban.is_block_banned(site.country, w.timestamp, wbgt_c=av.wbgt_c)
            ban_desc = calendar_ban.describe(site.country)
            av_eff = legal_precedence.effective_advisory(av, banned, ban_desc)
            an_eff = legal_precedence.effective_advisory(an, banned, ban_desc)
            if av.signal in _PROTECTIVE:
                danger_hours += 1
            if av_eff.signal is Signal.WORK:
                work_hours += 1
                if w.timestamp.date() == issued:
                    lawful_today.append(w.timestamp.hour)
            timeline_rows.append({
                "hour": w.timestamp.hour,
                "time": w.timestamp.strftime("%H:%M"),
                "date": str(w.timestamp.date()),
                "tdb_c": round(w.tdb_c, 1),
                "rh_pct": round(w.rh_pct, 0),
                "wbgt_c": round(av.wbgt_c, 1),
                "wbgt_source": av.wbgt_source,
                "veteran": av.to_dict(),
                "newcomer": an.to_dict(),
                "veteran_effective": av_eff.to_dict(),
                "newcomer_effective": an_eff.to_dict(),
                "legal": legal_precedence.legal_status(site.country, w.timestamp, av.wbgt_c, av),
                "banned": banned,
            })

        from .observability.metrics import observe_engine_decisions_batch

        observe_engine_decisions_batch(decision_pairs)

        window = _longest_run(lawful_today)
        start, end = (f"{h:02d}:00" for h in window) if window else (None, None)
        dates = sorted({w.timestamp.date() for w in rows})
        set_attrs(sp, **{ATTR_ROWS: len(timeline_rows), ATTR_HORIZON_HOURS: len(rows)})

        return {
            "site": {"key": site_key, "name": site.name, "country": site.country},
            "intensity": cat.value,
            "source": "open-meteo-forecast",
            "weather": {
                "source": feed.source,
                "as_of": feed.as_of.isoformat(),
                "attribution": ATTRIBUTION,
            },
            "forecast_days": sum(d >= issued for d in dates),
            "past_days": sum(d < issued for d in dates),
            "rows": timeline_rows,
            "summary": {
                "total_work_hours": len(work_rows),
                "danger_hours": danger_hours,
                "work_hours_permitted": work_hours,
                "plan_date": str(issued),
                "recommended_shift_start": start,
                "recommended_shift_end": end,
                "headline": (
                    f"{issued:%A}: the longest lawful stretch inside heat limits is {start} to {end}."
                    if window
                    else f"{issued:%A}: no hour allows mostly working. Plan rest and shade blocks."
                ),
            },
        }
