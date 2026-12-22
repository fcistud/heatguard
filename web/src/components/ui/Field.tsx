import type { ReactNode } from "react";

export const CONTROL =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 shadow-sm " +
  "focus:border-heat-orange focus:outline-none focus:ring-1 focus:ring-heat-orange " +
  "dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100";

export const BUTTON =
  "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition " +
  "hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-heat-orange " +
  "disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700";

interface FieldProps {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Field({ label, hint, children, className = "" }: FieldProps) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{hint}</span>
      )}
    </label>
  );
}

interface TimeSelectProps {
  value: number;
  onChange: (min: number) => void;
  options: { value: number; label: string }[];
  disabled?: boolean;
}

export function TimeSelect({ value, onChange, options, disabled }: TimeSelectProps) {
  return (
    <select
      className={CONTROL}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

interface NumberInputProps {
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  step?: number;
}

/** Keeps the number inside its range, and lets the field be empty while typing. */
export function NumberInput({ value, onChange, min, max, step = 1 }: NumberInputProps) {
  return (
    <input
      type="number"
      className={CONTROL}
      defaultValue={value}
      key={value}
      min={min}
      max={max}
      step={step}
      onBlur={(e) => {
        const n = Number(e.target.value);
        const next = e.target.value === "" || !Number.isFinite(n) ? value : n;
        const clamped = Math.min(max, Math.max(min, next));
        e.target.value = String(clamped);
        if (clamped !== value) onChange(clamped);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-semibold dark:border-slate-700 dark:bg-slate-800"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-3 py-1 transition ${
            value === o.value
              ? "bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900"
              : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
