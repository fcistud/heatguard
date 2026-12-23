import type { ReactNode } from "react";

interface CardProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

/** A titled part of the engine view. */
export function Card({ title, subtitle, right, children, className = "", bodyClassName = "" }: CardProps) {
  return (
    <section className={`border-t border-ink pt-4 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-lg">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-sm text-mid">{subtitle}</p>}
          </div>
          {right && <div className="sm:shrink-0">{right}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}
