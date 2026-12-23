import { Mark } from "./Brand";

/** The line across the top of a printed page. */
export function PrintHead({ title }: { title: string }) {
  return (
    <div className="mb-5 hidden items-center gap-2 border-b-2 border-ink pb-2 text-[15px] font-bold print:flex">
      <Mark size={17} />
      HeatGuard
      <span className="ml-auto font-normal">{title}</span>
    </div>
  );
}
