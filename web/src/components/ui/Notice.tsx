import type { ReactNode } from "react";
import { BUTTON } from "./Field";

interface Props {
  tone?: "plain" | "warn";
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}

export function Notice({ tone = "plain", children, action }: Props) {
  const look =
    tone === "warn"
      ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-heat-orange/40 dark:bg-orange-950/40 dark:text-amber-100"
      : "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200";
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${look}`}
    >
      <p className="min-w-0 flex-1">{children}</p>
      {action && (
        <button type="button" className={BUTTON} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
