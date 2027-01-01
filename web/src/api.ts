// Thin fetch layer for the HeatGuard FastAPI backend.
import type {
  DecideRequest,
  DecideResponse,
  DemoPayload,
  DatasetInventory,
  ForecastTimeline,
  HourAdvisory,
  ImpactReport,
  LiveQuestion,
  LiveResponse,
  PlanQuestion,
  PlanResponse,
  PolicyAnswer,
  ShiftQuestion,
  MeterLogQuestion,
  MeterLogResponse,
  SiteCheckResponse,
  SiteSummary,
  Timeline,
} from "./types";
import { setClock } from "./lib/clock";

type WorkerKey = "veteran" | "newcomer";

/** Build a query string from defined params only (omits undefined/null). */
function qs(params: Record<string, string | number | undefined>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) usp.set(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

export const API_BASE: string =
  (import.meta.env.VITE_API_BASE as string | undefined) ?? "http://localhost:8000";

export type ApiErrorKind = "http" | "network" | "parse_error";

export class ApiError extends Error {
  status: number;
  kind: ApiErrorKind;
  constructor(message: string, status: number, kind?: ApiErrorKind) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    // status 0 is the conventional network-unreachable sentinel used by callers
    // that omit kind (e.g. ForecastPanel tests).
    this.kind = kind ?? (status === 0 ? "network" : "http");
  }
}

/** FastAPI sends one message, or a list with one entry per invalid field. */
export function errorDetail(body: unknown): string | null {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail || null;
  if (!Array.isArray(detail)) return null;
  const messages = detail
    .map((d) => (d as { msg?: unknown })?.msg)
    .filter((m): m is string => typeof m === "string")
    .map((m) => m.replace(/^Value error, /, ""))
    .map((m) => m.charAt(0).toUpperCase() + m.slice(1));
  return messages.length ? `${[...new Set(messages)].join(". ")}.` : null;
}

function post(body: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  };
}

async function getJSON<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError("HeatGuard could not be reached. Check the connection and try again.", 0, "network");
  }
  // No cache ever answers a POST, so its time is the time now.
  if (init?.method === "POST") setClock(res.headers.get("Date"));
  if (!res.ok) {
    let detail = `HeatGuard could not answer that (error ${res.status}). Try again in a minute.`;
    try {
      detail = errorDetail(await res.json()) ?? detail;
    } catch {
      /* not every error says why */
    }
    throw new ApiError(detail, res.status, "http");
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError("Failed to parse API response as JSON", res.status, "parse_error");
  }
}

export const api = {
  sites: () => getJSON<SiteSummary[]>("/sites"),
  demos: () => getJSON<string[]>("/demos"),
  demo: (siteKey: string, crew = 100) =>
    getJSON<DemoPayload>(`/demo/${siteKey}?crew=${crew}`),
  timeline: (
    siteKey: string,
    day: string,
    opts: { intensity?: string; newcomerDays?: number } = {},
  ) =>
    getJSON<Timeline>(
      `/timeline/${siteKey}/${day}${qs({
        intensity: opts.intensity,
        newcomer_days: opts.newcomerDays,
      })}`,
    ),
  hour: (
    siteKey: string,
    day: string,
    hour: number,
    opts: {
      worker: WorkerKey;
      measuredWbgt?: number;
      intensity?: string;
      newcomerDays?: number;
    },
  ) =>
    getJSON<HourAdvisory>(
      `/hour/${siteKey}/${day}/${hour}${qs({
        worker: opts.worker,
        measured_wbgt: opts.measuredWbgt,
        intensity: opts.intensity,
        newcomer_days: opts.newcomerDays,
      })}`,
    ),
  impact: (siteKey: string, crew = 100) =>
    getJSON<ImpactReport>(`/impact/${siteKey}?crew=${crew}`),
  forecast: (siteKey: string) => getJSON<ForecastTimeline>(`/forecast/${siteKey}`),
  plan: (question: PlanQuestion) => getJSON<PlanResponse>("/plan", post(question)),
  live: (question: LiveQuestion, signal?: AbortSignal) => getJSON<LiveResponse>("/live", post(question, signal)),
  siteCheck: (question: ShiftQuestion) =>
    getJSON<SiteCheckResponse>("/site-check", post(question)),
  meterCheck: (question: MeterLogQuestion) => getJSON<MeterLogResponse>("/meter-check", post(question)),
  datasets: () => getJSON<DatasetInventory>("/datasets"),
  decide: (req: DecideRequest) =>
    getJSON<DecideResponse>("/decide", post(req)),
  complianceExportUrl: (siteKey: string, fmt: "csv" | "jsonl" = "csv") =>
    `${API_BASE}/compliance/${siteKey}/export?fmt=${fmt}`,
  policyDemoQuestions: () => getJSON<string[]>("/policy/demo-questions"),
  policyQuery: (question: string, top_k = 3) =>
    getJSON<PolicyAnswer>("/policy/query", post({ question, top_k })),
};
