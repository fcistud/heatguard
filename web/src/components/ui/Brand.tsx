/** An H: the two halves of the working day, with the hot hours between them. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 2h6v20H2zM16 2h6v20h-6z" fill="#17181b" />
      <path d="M8 9.5h8v5H8z" fill="#ce4425" />
    </svg>
  );
}

export function Brand() {
  return (
    <a
      href={`${import.meta.env.BASE_URL}../`}
      className="flex items-center gap-2.5 text-[18px] font-bold no-underline"
    >
      <Mark />
      <span className="max-sm:sr-only">HeatGuard</span>
    </a>
  );
}
