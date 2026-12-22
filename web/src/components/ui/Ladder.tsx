interface Rung {
  label: string;
  note?: string;
  value: number;
  accent?: boolean;
}

interface Props {
  rungs: Rung[];
  /** Full width of every bar: the hours the crew is scheduled for. */
  whole: number;
  unit: string;
}

/** Hours inside limits as one bar per option, each against the scheduled shift. */
export function Ladder({ rungs, whole, unit }: Props) {
  return (
    <dl className="viz space-y-3">
      {rungs.map((r) => (
        <div key={r.label} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1">
          <dt className="text-sm text-slate-700 dark:text-slate-200">
            {r.label}
            {r.note && (
              <span className="text-slate-500 dark:text-slate-400"> {r.note}</span>
            )}
          </dt>
          <dd className="text-right text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
            {r.value.toLocaleString("en-GB")} {unit}
          </dd>
          <div
            aria-hidden="true"
            className="col-span-2 h-2.5 overflow-hidden rounded-r"
            style={{ background: r.accent ? "var(--viz-plan-track)" : "var(--viz-usual-track)" }}
          >
            <div
              className="h-full rounded-r"
              style={{
                width: `${whole > 0 ? Math.min(100, (r.value / whole) * 100) : 0}%`,
                background: r.accent ? "var(--viz-plan)" : "var(--viz-usual)",
              }}
            />
          </div>
        </div>
      ))}
    </dl>
  );
}
