import type { ReactNode } from "react";

interface StatProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  accent?: "default" | "work" | "rest" | "drink" | "stop" | "indigo";
  big?: boolean;
}

export function Stat({ label, value, hint, accent = "default", big }: StatProps) {
  return (
    <div className="border-t border-rule pt-2">
      <div className="text-sm text-mid">{label}</div>
      <div
        className={`mt-1 font-semibold tabular-nums ${accent === "stop" ? "text-alert" : ""} ${big ? "text-3xl" : "text-2xl"}`}
      >
        {value}
      </div>
      {hint && <div className="mt-1 text-xs text-mid">{hint}</div>}
    </div>
  );
}
