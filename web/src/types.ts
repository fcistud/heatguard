// TypeScript types mirroring the HeatGuard FastAPI JSON shapes.

export type Signal = "WORK" | "REST_IN_SHADE" | "DRINK_NOW" | "STOP";
export type WbgtSource = "liljegren" | "fallback" | "measured";
export type ModelSource = "ml" | "heuristic";
export type Intensity = "light" | "moderate" | "heavy" | "very_heavy";

export interface SiteSummary {
  key: string;
  name: string;
  lat: number;
  lon: number;
  country: string;
  ban: string;
  is_demo: boolean;
}

export interface WorkRestCycle {
  work_fraction: number;
  work_min_per_hour: number;
  rest_min_per_hour: number;
  threshold_wbgt_c: number | null;
  table: "TLV" | "AL";
  capped_by_acclimatization: boolean;
}

export interface HydrationTarget {
  sweat_loss_g_per_h: number;
  water_ml_per_h: number;
  cups_250ml_per_h: number;
  max_exposure_min: number;
  core_temp_c: number;
  phs_valid: boolean;
}

export interface Advisory {
  timestamp: string;
  site_name: string;
  worker_id: string;
  wbgt_c: number;
  wbgt_source: WbgtSource;
  signal: Signal;
  cycle: WorkRestCycle;
  hydration: HydrationTarget;
  acclim_fraction: number;
  rationale: string;
  risk_score: number; // 0..1
  personal_risk_score?: number;
  elevated_risk?: boolean;
  personal_risk_note?: string;
}

export interface LegalStatus {
  banned: boolean;
  description: string;
  precedence_applied: boolean;
  scientific_vs_legal_conflict: boolean;
}

/** Row shape shared by timeline and forecast payloads. */
export interface AdvisoryLaneRow {
  veteran: Advisory;
  newcomer: Advisory;
  veteran_effective?: Advisory;
  newcomer_effective?: Advisory;
  legal?: LegalStatus;
  banned: boolean;
}

export interface TimelineRow extends AdvisoryLaneRow {
  hour: number;
  time: string; // "09:00"
  tdb_c: number;
  rh_pct: number;
  wbgt_c: number;
  wbgt_source: WbgtSource;
  gap: boolean;
}

export interface Timeline {
  site: string;
  country: string;
  date: string;
  gap_hours: number;
  rows: TimelineRow[];
  intensity?: string;
  newcomer_days?: number;
}

/** Response of GET /hour/{site}/{day}/{hour} — a single recomputed hour. */
export interface HourAdvisory {
  /** Operational advisory (after legal precedence). */
  advisory: Advisory;
  scientific_advisory?: Advisory;
  effective_advisory?: Advisory;
  legal?: LegalStatus;
  /** Personal-risk overlay provenance: trained model vs heuristic fallback. */
  model_source: ModelSource;
  estimated_wbgt_c: number;
  estimated_source: string;
  measured: boolean;
  banned: boolean;
  ban_description?: string;
  live: Signal[]; // 60 operational minute-by-minute signals
  scientific_live?: Signal[];
}

export interface ComplianceRecord {
  seq: number;
  timestamp: string;
  kind: string;
  payload: {
    signal?: Signal;
    wbgt_c?: number;
    wbgt_source?: WbgtSource;
    cycle?: WorkRestCycle;
    hydration?: HydrationTarget;
    water_available?: boolean;
    [k: string]: unknown;
  };
  prev_hash: string;
  record_hash: string;
}

export interface ComplianceSummary {
  site: string;
  records: number;
  head_hash: string;
  verified: boolean;
  signal_counts: Partial<Record<Signal, number>>;
  purpose?: string;
  privacy?: {
    records: string;
    does_not_record: string;
    identifier: string;
  };
}

export interface Compliance {
  summary: ComplianceSummary;
  records: ComplianceRecord[];
  csv: string;
}

export interface ImpactReport {
  crew_size: number;
  season_days: number;
  worker_days: number;
  total_hours: number;
  total_danger_hours: number;
  danger_hours_in_ban: number;
  danger_hours_caught_vs_ban: number; // headline
  ban_coverage_pct: number;
  ban_only_safe_hours: number;
  aki_cases_baseline: number;
  aki_cases_averted_heatguard: number;
  aki_cases_averted_vs_ban: number;
  heatguard_work_hours_per_worker: number;
  calendar_work_hours_per_worker: number;
  productivity_gain_lo: number;
  productivity_gain_hi: number;
  productivity_worker_hours_lo: number;
  productivity_worker_hours_hi: number;
  capital_cost_usd: number;
  recurring_cost_usd: number;
  cost_per_worker_usd: number;
  assumptions: Record<string, unknown>;
}

export interface BusinessCase {
  crew_size: number;
  season_days: number;
  // benefit items (USD, crew + season)
  productivity_value_lo: number;
  productivity_value_hi: number;
  recovered_safe_work_value: number;
  aki_value: number;
  fines_avoided_value: number;
  death_averted_value: number;
  turnover_value: number;
  // roll-ups
  headline_benefit_lo: number;
  headline_benefit_hi: number;
  total_benefit_lo: number;
  total_benefit_hi: number;
  program_cost_usd: number;
  net_benefit_lo: number;
  net_benefit_hi: number;
  roi_multiple_lo: number;
  roi_multiple_hi: number;
  payback_days: number;
  assumptions: {
    daily_value_per_worker_usd: number;
    aki_case_cost_usd: number;
    fine_per_worker_usd: number;
    fine_probability_per_season: number;
    deaths_averted_estimate: number;
    headline_excludes: string[];
    note: string;
  };
}

export interface SensitivityRow {
  baseline_aki_incidence: number;
  aki_cases_baseline: number;
  aki_cases_averted_vs_ban: number;
  aki_cases_averted_heatguard: number;
}

export interface ScaleProjection {
  workforce: number;
  season_days: number;
  danger_hours_protected: number; // worker-hours of danger the ban missed
  aki_cases_averted: number;
  lives_saved: number; // illustrative (AKI averted x severity ratio)
  productivity_worker_hours_lo: number;
  productivity_worker_hours_hi: number;
  value_usd_lo: number;
  value_usd_hi: number;
  program_cost_usd: number;
  cost_per_worker_usd: number;
  assumptions: {
    basis: string;
    lives_saved_model: string;
    value: string;
    note: string;
  };
}

export interface ScaleResponse {
  projection: ScaleProjection;
  presets: {
    contractor: number;
    megaproject: number;
    gulf_outdoor: number;
  };
  context: {
    arab_states_migrant_workers: number;
    migrant_share_pct: number;
    gulf_summer_peak_c: number;
    migrant_deaths_per_year: number;
    deaths_caveat: string;
    ban_blind_spots: string;
    gulf_studies_note: string;
  };
}

export interface DemoPayload {
  site: { key: string; name: string; country: string; lat: number; lon: number };
  headline: string;
  intensity: Intensity;
  ban: { country: string; description: string };
  focus_day: string;
  available_days: string[];
  peak: { tdb_c: number; when: string };
  timeline: Timeline;
  compliance: Compliance;
  impact: ImpactReport;
  economics?: BusinessCase;
  sensitivity?: SensitivityRow[];
}

export interface Backtest {
  crew_reference: unknown;
  aki_cases_baseline: number;
  aki_cases_averted: number;
  reproduced_aki_reduction: number; // 0..1
  expected_aki_reduction: number;
  productivity_band: [number, number];
  expected_productivity_band: [number, number];
  passed: boolean;
}

export interface DecideRequest {
  site_key: string;
  tdb: number;
  rh: number;
  wind: number;
  solar: number;
  hour: number;
  intensity: Intensity;
  days_on_job: number;
  acclimatized: boolean;
  experienced: boolean;
  measured_wbgt: number | null;
  weight_kg?: number;
  height_m?: number;
  age?: number;
  has_comorbidity?: boolean;
}

export interface DecideResponse {
  advisory: Advisory;
  scientific_advisory?: Advisory;
  effective_advisory?: Advisory;
  legal?: LegalStatus;
  /** Personal-risk overlay provenance: trained model vs heuristic fallback. */
  model_source: ModelSource;
  banned: boolean;
  ban_description: string;
  live: Signal[]; // 60 operational signals
  scientific_live?: Signal[];
}

export interface PolicySource {
  doc_id: string;
  title: string;
  path: string;
  excerpt: string;
  score: number;
  chunk_index: number;
}

export interface PolicyAnswer {
  question: string;
  answer: string;
  method: string;
  sources: PolicySource[];
  /** Always present; true when the policy index is unavailable. */
  degraded: boolean;
  /** Stable public reason when degraded, otherwise null. */
  degraded_reason: string | null;
}

/** GET /forecast/{site} — near-live Open-Meteo forecast with engine signals. */
export interface ForecastRow extends AdvisoryLaneRow {
  hour: number;
  time: string;
  date: string;
  tdb_c: number;
  rh_pct: number;
  wbgt_c: number;
  wbgt_source: WbgtSource;
}

export interface ForecastSummary {
  total_work_hours: number;
  danger_hours: number;
  work_hours_permitted: number;
  /** The one day the recommended window belongs to. */
  plan_date: string;
  recommended_shift_start: string | null;
  /** Exclusive: work ends at this time. */
  recommended_shift_end: string | null;
  headline: string;
}

/** Where the weather came from and how old it is. "sample" is demo data. */
export interface WeatherProvenance {
  source: "live" | "stale" | "sample" | "archive";
  as_of: string;
  attribution: string;
}

export interface ForecastTimeline {
  site: { key: string; name: string; country: string };
  intensity: Intensity;
  source: string;
  weather: WeatherProvenance;
  forecast_days: number;
  past_days: number;
  rows: ForecastRow[];
  summary: ForecastSummary;
}

/** GET /datasets — committed data manifest and cache status. */
export interface DatasetArchiveRow {
  site_key: string;
  start: string;
  end: string;
  note: string | null;
  cache_file: string;
  cached: boolean;
}

export interface DatasetForecastRow {
  site_key: string;
  forecast_days: number;
  past_days: number;
  cache_file: string;
  cached: boolean;
}

export interface DatasetInventory {
  manifest_version: number;
  sites_registered: number;
  weather: {
    source: string;
    source_url: string;
    archive: DatasetArchiveRow[];
    archive_cached: number;
    archive_total: number;
    forecast: DatasetForecastRow[];
    forecast_cached: number;
    forecast_total: number;
  };
  policy: {
    files: { id: string; title: string; path: string }[];
    file_count: number;
  };
  epidemiology: { path: string; source_count: number };
  intervention: { path: string };
  economics: { path: string; type: string };
}

// --- POST /plan and POST /site-check -------------------------------------------
// Times are minutes after local midnight; past 1440 is the next morning.

export type Country = "AE" | "SA" | "QA" | "KW" | "OM" | "BH" | "ZZ";
export type Place = "sun" | "shade" | "indoor";

export interface ShiftLimits {
  earliest_min: number;
  latest_min: number;
  split_ok: boolean;
}

export interface TaskInput {
  name: string;
  intensity: Intensity;
  place: Place;
  hours: number;
  /** The programme waits for it, so it gets the best hours. */
  critical: boolean;
}

export interface ShiftQuestion {
  site: { key: string; name: string } | { name: string; lat: number; lon: number; country: Country };
  usual: {
    start_min: number;
    end_min: number;
    break_start_min: number | null;
    break_min: number;
  };
  limits: ShiftLimits;
  tasks: TaskInput[];
  crew: { size: number; new_arrivals: number; new_arrival_day: number };
  meter_offset_c: number;
}

export interface PlanQuestion extends ShiftQuestion {
  /** Plan the hottest days of last summer instead of the coming days. */
  replay: boolean;
  emergency_contact: string;
}

export interface TimeBlock {
  start_min: number;
  end_min: number;
}

export interface TaskHours {
  name: string;
  asked_h: number;
  usual_h: number;
  plan_h: number;
}

export interface PlanSlot {
  start_min: number;
  task: string;
  intensity: Intensity;
  place: Place;
  wbgt_c: number;
  work_min: number;
  rest_min: number;
  held_back: boolean;
  new_arrival_min: number;
  dark: boolean;
}

/** One half hour of the day, whether or not anyone is on site. */
export interface StripSlot {
  min: number;
  wbgt_c: number | null;
  banned: boolean;
  /** Work minutes per hour inside limits, or null when the usual shift is not on. */
  usual_work_min: number | null;
}

export type PlanStatus = "as_usual" | "moved" | "cycles_only" | "too_hot" | "no_data";

export interface PlanDay {
  date: string;
  status: PlanStatus;
  ban: TimeBlock | null;
  blocks: TimeBlock[];
  inside_h: number;
  recovered_h: number;
  on_shift_h: number;
  usual: {
    scheduled_h: number;
    banned_h: number;
    inside_h: number;
    over_h: number;
    reordered_h: number;
  };
  tasks: TaskHours[];
  slots: PlanSlot[];
  new_arrivals: ({ task: string } & TimeBlock) | null;
  strain: {
    peak_core_c: number;
    sweat_l: number;
    sweat_limit_l: number;
    sweat_limit_min: number | null;
    water_ml_per_20_min: number;
  };
  reclaimable_h: number;
  strip: StripSlot[];
  /** Ready-to-send text by language code. */
  cards: Record<string, string>;
}

export type LeverId = "start_earlier" | "split_shift" | "night_work" | "shade_tasks";

export interface CardLanguage {
  code: string;
  name: string;
  rtl: boolean;
  reviewed: boolean;
}

export interface SitePlace {
  key: string | null;
  name: string;
  country: Country;
  country_name: string;
  lat: number;
  lon: number;
}

export interface PlanResponse {
  site: SitePlace;
  weather: WeatherProvenance;
  /** Site-local time of asking; null when replaying past days. */
  local_time: string | null;
  legal: { known: boolean; description: string };
  pattern: TimeBlock[];
  days: PlanDay[];
  levers: { id: LeverId; gain_h: number; limits: ShiftLimits }[];
  languages: CardLanguage[];
}

export interface SiteCheckResponse {
  site: SitePlace;
  weather: WeatherProvenance;
  legal: { known: boolean; description: string };
  period: { start: string; end: string; days: number; days_without_data: number };
  crew_size: number;
  per_worker: {
    scheduled_h: number;
    banned_h: number;
    usual_inside_h: number;
    over_h: number;
    reordered_h: number;
    plan_inside_h: number;
    recovered_h: number;
    reclaimable_h: number;
  };
  tasks: TaskHours[];
  days_over: number;
  over_h_before_ban_season: number;
  first_day_over: string | null;
  ban_season_start: string | null;
  ban_season_end: string | null;
  ban_window: TimeBlock | null;
  months: {
    month: string;
    days: number;
    usual_inside_h: number;
    plan_inside_h: number;
    over_h: number;
    banned_h: number;
    blocks: TimeBlock[];
  }[];
  heatmap: {
    task: string;
    intensity: Intensity;
    place: Place;
    rows: { month: string; work_min: number[] }[];
  };
  hot_days: {
    date: string;
    peak_wbgt_c: number;
    over_h: number;
    usual_inside_h: number;
    plan_inside_h: number;
    ban_applied: boolean;
  }[];
}
