import type { ReactNode } from "react";

export const CONTROL = "control";
export const BUTTON = "btn";

interface FieldProps {
  label: string;
  /** Read out, but not shown: the column above already says it. */
  hideLabel?: boolean;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Field({ label, hideLabel, hint, children, className = "" }: FieldProps) {
  return (
    <label className={`block ${className}`}>
      <span className={hideLabel ? "sr-only" : "mb-1 block text-xs text-mid"}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-mid">{hint}</span>}
    </label>
  );
}

/** A part of a form, under its own heading. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="border-t border-rule py-5 first:border-t-0 first:pt-0 last:pb-0">
      <legend className="float-left mb-3 w-full font-semibold">{title}</legend>
      <div className="clear-both space-y-3">{children}</div>
    </fieldset>
  );
}

export const Pair = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-3">{children}</div>;

export function Check({ checked, onChange, children }: {
  checked: boolean; onChange: (checked: boolean) => void; children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input type="checkbox" className="tick" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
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
      className={`${CONTROL} tabular-nums`}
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
      className={`${CONTROL} tabular-nums`}
      defaultValue={value}
      key={value}
      min={min}
      max={max}
      step={step}
      onBlur={(e) => {
        const n = Number(e.target.value);
        const next = e.target.value === "" || !Number.isFinite(n) ? value : step === 1 ? Math.round(n) : n;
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
    <div role="group" aria-label={label} className="flex border border-ink text-sm font-semibold print:hidden">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-[34px] whitespace-nowrap px-3 ${value === o.value ? "bg-ink text-white" : "hover:bg-wash"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
