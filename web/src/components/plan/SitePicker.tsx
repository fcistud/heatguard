import type { SiteForm } from "../../lib/question";
import { siteName } from "../../lib/question";
import { CONTROL } from "../ui/Field";
import { Twice } from "../ui/Twice";

const nameOf = (form: SiteForm) => siteName(form) || `Site at ${form.lat}, ${form.lon}`;

/** The sites kept on this device, for somebody who looks after more than one. */
export function SitePicker({ sites, onOpen, onAdd, onForget }: {
  /** The open one first. */
  sites: SiteForm[];
  onOpen: (site: SiteForm) => void;
  onAdd: () => void;
  onForget: () => void;
}) {
  const [open] = sites;
  const byName = [...sites].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  return (
    <div className="mb-6 space-y-2">
      {sites.length > 1 && (
        <label className="block text-sm font-semibold">
          Sites on this device
          <select
            className={`${CONTROL} mt-1.5 w-full font-normal`} value={open.id}
            onChange={(e) => {
              const site = sites.find((s) => s.id === e.target.value);
              if (site) onOpen(site);
            }}
          >
            {byName.map((s) => (
              <option key={s.id} value={s.id}>
                {nameOf(s)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <button type="button" className="link" onClick={onAdd}>
          Add another site
        </button>
        {sites.length > 1 && <Twice label="Remove this site" sure="Remove it from this device?" className="link" onYes={onForget} />}
      </p>
    </div>
  );
}
