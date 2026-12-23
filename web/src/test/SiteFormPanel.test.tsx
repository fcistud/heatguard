import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SiteFormPanel } from "../components/plan/SiteFormPanel";
import { DEFAULT_FORM } from "../lib/question";
import type { SiteForm } from "../lib/question";

const changed = vi.fn<(form: SiteForm) => void>();
function Panel({ start }: { start: SiteForm }) {
  const [form, setForm] = useState(start);
  return (
    <SiteFormPanel
      form={form}
      onChange={(next) => {
        changed(next);
        setForm(next);
      }}
    />
  );
}
const show = (start: Partial<SiteForm> = {}) => render(<Panel start={{ ...DEFAULT_FORM, ...start }} />);
const site = () => screen.getByLabelText("Place");

describe("SiteFormPanel", () => {
  beforeEach(() => changed.mockReset());

  it("starts a site in Singapore from an ordinary day there, and mentions the noise limits", async () => {
    show();
    expect(screen.queryByText(/noise limits/)).not.toBeInTheDocument();
    await userEvent.selectOptions(site(), "singapore");
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "singapore", start: 480, end: 1020, earliest: 420, latest: 1140 }),
    );
    expect(screen.getByText(/noise limits are stricter outside 07:00 to 19:00/)).toBeInTheDocument();
    expect(screen.getByText("Usual shift")).toBeInTheDocument();
  });

  it("keeps the country when a site is not one of the listed places", async () => {
    show({ key: "riyadh" });
    await userEvent.selectOptions(site(), "");
    expect(screen.getByLabelText(/^Country/)).toHaveValue("SA");
  });

  it("asks when new arrivals start, and takes the latest day unless told otherwise", async () => {
    show({ newArrivals: 5 });
    const first = screen.getByLabelText(/^Their first day in the heat/);
    expect(first).toHaveDisplayValue("Tomorrow");
    await userEvent.selectOptions(first, "2 days ago");
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ newArrivalDay: 2 }));
    expect([...first.querySelectorAll("option")].at(-1)).toHaveTextContent("13 days ago");
  });

  it("counts people in whole numbers, and hours in halves", async () => {
    show();
    const type = async (label: string, text: string) => {
      const box = screen.getByLabelText(label);
      await userEvent.clear(box);
      await userEvent.type(box, `${text}{Enter}`);
    };
    await type("People", "60.4");
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ crewSize: 60 }));
    await type("Hours, task 1", "2.5");
    expect(changed.mock.lastCall![0].tasks[0].hours).toBe(2.5);
  });
});
