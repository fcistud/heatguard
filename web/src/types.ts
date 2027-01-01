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

// --- POST /meter-check ----------------------------------------------------------

/** Minutes after the site's midnight, and the WBGT in °C. */
export interface LogDay {
  date: string;
  readings: [number, number][];
}

export interface MeterLogQuestion {
  site: ShiftQuestion["site"];
  place: Place;
  /** The reading at which the site stops work. */
  stop_c: number;
  days: LogDay[];
}

export interface LogMatch {
  /** Ours less the meter's. */
  average_c: number;
  typical_c: number;
  within_1c_pct: number;
  within_2c_pct: number;
  /** Rows that begin an hour in which the meter was at the stop line and the board was not, and the reverse. */
  missed: number[];
  sooner: number[];
}

export interface MeterLogResponse {
  site: SitePlace;
  weather: WeatherProvenance;
  place: Place;
  stop_c: number;
  early_c: number;
  marks: { average_c: number; within_1c_pct: number; missed_pct: number; days: number; near_hours: number };
  readings: number;
  days: number;
  hours: number;
  /** Hours within a degree of the stop line, or above it. */
  near_hours: number;
  stop_hours: number;
  /** From the weather alone, and with each reading typed in as it was taken. */
  alone: LogMatch;
  hourly: LogMatch;
  /** "2025-07-14T13:00", the meter, and the board both ways. */
  rows: [string, number, number, number][];
}

// --- POST /plan and POST /site-check -------------------------------------------
// Times are minutes after local midnight; past 1440 is the next morning.

export type Country = "AE" | "SA" | "QA" | "KW" | "OM" | "BH" | "SG" | "ZZ";
/** `sun_calm`: in the sun where little wind gets in. */
export type Place = "sun" | "sun_calm" | "shade" | "indoor";
/** `double`: two layers, such as overalls over work clothes. */
export type Clothing = "normal" | "double";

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
  clothing: Clothing;
}

/** How far the site's meter stood above our figure on some earlier day. */
export interface PastReading {
  at: string;
  above_c: number;
  place: Place;
}

export interface PlanQuestion extends ShiftQuestion {
  past_readings: PastReading[];
  /** Plan the hottest days of last summer instead of the coming days. */
  replay: boolean;
  /** The site reads a heat meter every hour, so the plan needs no margin. */
  meter_on_site: boolean;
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

/** One stretch of the plan, and the readings on the site's heat meter that it can take. */
export interface MeterCheck extends TimeBlock {
  task: string;
  new_arrivals: boolean;
  work_min: number;
  /** The planned work stands up to this WBGT. */
  up_to_c: number;
  /** Above it: work minutes an hour, and up to which reading. Past the last one, stop. */
  less: { work_min: number; up_to_c: number }[];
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
  /** Null when nobody is new. No blocks: they stay out of the heat, unless they work as the crew does. */
  new_arrivals: { task: string; as_crew: boolean; blocks: TimeBlock[] } | null;
  meter: MeterCheck[];
  strain: {
    peak_core_c: number;
    sweat_l: number;
    sweat_limit_l: number;
    sweat_limit_min: number | null;
    water_ml_per_20_min: number;
  };
  reclaimable_h: number;
  strip: StripSlot[];
  /** By language code. */
  notices: Record<string, CrewNotice>;
}

/** One day's plan for the crew, in one language. Times come ready to print. */
export interface CrewNotice {
  title: string;
  site: string;
  date: string;
  work: string;
  times: string[];
  /** In place of the times when nobody should be out. */
  too_hot: string | null;
  ban: string | null;
  rows: { times: string; task: string | null; how: string; work_min: number }[];
  water: string | null;
  new_workers: string | null;
  signs: string;
  emergency: string;
  /** All of it as plain text, to copy or send. */
  text: string;
}

export type LeverId = "start_earlier" | "split_shift" | "night_work" | "shade_tasks" | "meter_on_site";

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
  tz: string;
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
    /** What the law alone stops: in the usual shift, in the one that loses fewest hours to it, and with nights. */
    banned_h: number;
    banned_moved_h: number;
    banned_night_h: number;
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
    /** Hours of an average day whose limits leave no time for this task, and how many of them the law stops. */
    no_work_h: number;
    no_work_banned_h: number;
  };
  /** WBGT in the sun for every hour of the season. Null where there was no weather. */
  field: { date: string; wbgt_c: (number | null)[] }[];
  hot_days: {
    date: string;
    peak_wbgt_c: number;
    over_h: number;
    usual_inside_h: number;
    plan_inside_h: number;
    ban_applied: boolean;
  }[];
}

// --- the live board: POST /live ---

export type SignalName = "work" | "rest" | "stop" | "off";
/** Why the crew rests or stops. Empty for work, and off shift. */
export type SignalReason =
  | "" | "cycle" | "break" | "ban" | "ban_heat" | "heat" | "strain" | "short" | "later" | "new" | "no_weather";

export interface Stretch extends TimeBlock {
  signal: SignalName;
  reason: SignalReason;
  /** Set by the board: the heat has eased, and the crew still has the time it was given. */
  held?: boolean;
}

/** One task's day, as if the crew did nothing else. */
export interface LiveLane {
  task: string;
  intensity: Intensity;
  place: Place;
  new_arrivals: boolean;
  /** Their day in the heat, 0 on the first. Null for the crew. */
  new_arrival_day: number | null;
  /** From midnight to 06:00 the next morning, without gaps. */
  stretches: Stretch[];
  /** When to drink, in minutes after midnight. */
  drinks: number[];
  drink_ml: number;
  /** For every half hour: minutes of work an hour, or null off shift. */
  work_min: (number | null)[];
  /**
   * Why a half hour allows less work than `limits` does: an estimate, the heat already in the body, the hotter half of
   * the same hour, or new arrivals.
   */
  stricter: (null | "early" | "body" | "hour" | "new")[];
  wbgt_c: (number | null)[];
  /** Minutes of work an hour, and the WBGT they are good up to. Past the last one, stop. */
  limits: { work_min: number; up_to_c: number }[];
}

export interface TodayHours {
  start_min: number;
  end_min: number;
  break_start_min: number | null;
  break_min: number;
}

export interface MeterReading {
  wbgt_c: number;
  at: string;
  place: Place;
}

export interface LiveQuestion extends ShiftQuestion {
  past_readings: PastReading[];
  /** Hours for today only. Null: the usual ones. */
  today: TodayHours | null;
  reading: MeterReading | null;
  /** When new arrivals began their hours today, once they have. */
  new_arrivals_from: number | null;
  /** 1 for tomorrow's timetable. */
  days_ahead: number;
  replay: boolean;
  replay_on: string | null;
}

/** What was measured near the site, and used to correct the forecast. */
export interface Nearby {
  kind: "airport" | "sensors";
  name: string;
  km: number;
  at: string;
  count: number;
  tdb_c: number | null;
  dew_point_c: number | null;
  wbgt_c: number | null;
  /** The airport reads this much hotter than the forecast, when the two are too far apart to be mixed. */
  apart_c: number | null;
  attribution: string;
}

export interface LiveSlot {
  min: number;
  wbgt_c: number | null;
  tdb_c: number | null;
  rh_pct: number | null;
  wind_ms: number | null;
  banned: boolean;
  /** How far under each limit the board acts, because the figure is an estimate. */
  early_c: number;
}

/** The four signals in one language. */
export interface BoardWords {
  code: string;
  name: string;
  rtl: boolean;
  reviewed: boolean;
  work: string;
  rest: string;
  drink: string;
  stop: string;
}

export interface LiveResponse {
  site: SitePlace;
  legal: { known: boolean; description: string };
  weather: WeatherProvenance;
  tz: string;
  /** The day the shift began. */
  date: string;
  /** The time at the site, with seconds. Null in a replay. */
  now: string | null;
  replay_days: { first: string; last: string } | null;
  nearby: Nearby | null;
  /**
   * `above_c`: how far it stood above our figure before anything was learned from the site. `offline`: this browser
   * worked it in, without a connection.
   */
  reading: (MeterReading & { ours_c: number; above_c: number; offline?: boolean }) | null;
  /** What the site's own meter has shown on other days. */
  learned: { days: number; adds_c: number } | null;
  shift: TodayHours;
  ban: TimeBlock | null;
  slots: LiveSlot[];
  lanes: LiveLane[];
  new_arrivals_as_crew: boolean;
  drink_minutes: number;
  words: BoardWords[];
}
