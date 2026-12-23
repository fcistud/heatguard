import type { ReactNode } from "react";
import { BUTTON } from "./Field";

interface Props {
  tone?: "plain" | "warn";
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}

export function Notice({ tone = "plain", children, action }: Props) {
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border px-4 py-3 text-base ${
        tone === "warn" ? "border-alert" : "border-rule bg-wash"
      }`}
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
