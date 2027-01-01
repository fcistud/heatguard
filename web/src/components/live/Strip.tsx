import type { ReactNode } from "react";

/** One black line on the board itself, so that it is there in full screen and on a phone too. */
export function Strip({ children, action, onTap }: {
  children: ReactNode;
  action?: { label: string; onClick: () => void };
  /** The whole line is the button. */
  onTap?: () => void;
}) {
  if (onTap) {
    return (
      <button type="button" className="strip" onClick={onTap}>
        {children}
      </button>
    );
  }
  return (
    <div className="strip" role="status">
      <p>{children}</p>
      {action && (
        <button type="button" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
