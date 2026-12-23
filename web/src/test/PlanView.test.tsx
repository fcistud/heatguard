import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../api";
import { PlanView } from "../components/plan/PlanView";
import { DEFAULT_FORM } from "../lib/question";
import { planAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, plan: vi.fn() } };
});
const plan = vi.mocked(api.plan);
const show = (form = DEFAULT_FORM, onChange = vi.fn()) => {
  const view = render(<PlanView form={form} onChange={onChange} />);
  return { ...view, onChange };
};

describe("PlanView", () => {
  beforeEach(() => {
    localStorage.clear();
    plan.mockReset();
  });

  it("leads with the shift, the law and what it is worth", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Work 04:00–08:00 and 16:00–18:00.",
    );
    expect(screen.getByText(/The UAE bans outdoor work from 12:30 to 15:00/)).toBeInTheDocument();
    expect(screen.getByText("This plan").closest("div")).toHaveTextContent("4.4 h");
  });

  it("says what time it is at a site outside the Gulf, so that a wrong clock stands out", async () => {
    const answer = planAnswer();
    answer.site.country = "ZZ";
    answer.local_time = "2026-06-21T17:45";
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/it was 17:45 at the site when we made this plan/)).toBeInTheDocument();
  });

  it("does not let sample weather pass for a forecast", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    expect(await screen.findByText(/Do not run a shift on it/)).toBeInTheDocument();
  });

  it("lists every stretch of the day with its work and rest", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    const table = await screen.findByRole("table", { name: "Timetable" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("04:00–05:30");
    expect(rows[0]).toHaveTextContent("45 min work, 15 min rest");
    expect(rows[rows.length - 1]).toHaveTextContent("18:00");
  });

  it("says which meter reading each stretch can take, and what to do above it", async () => {
    const answer = planAnswer();
    const [day] = answer.days;
    day.new_arrivals = {
      task: "Snagging", as_crew: false, blocks: [{ start_min: 240, end_min: 300 }, { start_min: 960, end_min: 990 }],
    };
    day.meter.push({
      start_min: 960, end_min: 990, task: "Snagging", new_arrivals: true, work_min: 15, up_to_c: 30, less: [],
    });
    plan.mockResolvedValue(answer);
    show();
    const table = await screen.findByRole("table", { name: "Meter readings" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("04:00–05:30");
    expect(rows[0]).toHaveTextContent("Up to 27.5 °C: as planned");
    expect(rows[0]).toHaveTextContent("Above that: 30 min work an hour up to 29.0, 15 min up to 30.5, then stop");
    expect(rows[rows.length - 1]).toHaveTextContent("Snagging, new arrivalsUp to 30.0 °C: as plannedAbove that: stop");
    expect(screen.getByText(/New arrivals: Snagging only, 04:00–05:00 and 16:00–16:30/)).toBeInTheDocument();
  });

  it.each([
    [false, "no work in the heat on this day. It is too hot for them", "no work in the heat on this day."],
    [true, "the same plan as the crew. It is cool enough", "as the crew. If the meter reads over 2 °C more"],
  ])("never goes quiet about new arrivals who have no hours of their own", async (as_crew, onScreen, onSheet) => {
    const answer = planAnswer();
    answer.days[0].new_arrivals = { task: "Snagging", as_crew, blocks: [] };
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/^New arrivals: /, { selector: "li" })).toHaveTextContent(onScreen);
    expect(screen.getByText(/^New arrivals: /, { selector: ".print-meter p" })).toHaveTextContent(onSheet);
    const column = within(screen.getByRole("table", { name: "Timetable" })).queryByText("New arrivals");
    if (as_crew) expect(column).not.toBeInTheDocument();
    else expect(column).toBeInTheDocument();
  });

  it("tells a site that has already entered a difference to adjust it, not to replace it", async () => {
    plan.mockResolvedValue(planAnswer());
    show({ ...DEFAULT_FORM, meterOffset: 2 });
    expect(await screen.findByText(/already include the 2\s°C from your form/)).toHaveTextContent(
      "adjust that number by the difference",
    );
    expect(screen.queryByText(/enter the difference on the form/)).not.toBeInTheDocument();
  });

  it("prints the meter sheet on its own, with a line to fill in for every hour", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    const button = await screen.findByRole("button", { name: "Print a sheet for the readings" });
    let printed;
    const print = vi.spyOn(window, "print").mockImplementation(() => {
      printed = document.body.dataset.print;
    });
    await userEvent.click(button);
    print.mockRestore();
    expect(printed).toBe("meter");
    expect(document.body.dataset.print).toBeUndefined();
    const lines = [...document.querySelectorAll(".print-meter tbody tr")].map((tr) => tr.textContent);
    // 04:00–05:30, 05:30–06:30, 06:30–08:00, 16:00–17:00 and 17:00–18:00
    expect(lines.map((x) => x?.slice(0, 5))).toEqual(["04:00", "05:00", "05:30", "06:30", "07:30", "16:00", "17:00"]);
  });

  it("says so when the usual shift runs into the midday ban", async () => {
    const answer = planAnswer();
    for (const d of answer.days) d.usual.banned_h = 1.5;
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/The law stops outdoor work for 1.5 hours a day of your usual shift/)).toBeInTheDocument();
  });

  it("names the tasks that lose out", async () => {
    const answer = planAnswer();
    answer.days[0].tasks[0].plan_h = 0;
    answer.days[0].tasks[2].usual_h = 2;
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/No room inside limits for Rebar and formwork/)).toBeInTheDocument();
    expect(screen.getByText(/Snagging gets less time than/)).toBeInTheDocument();
  });

  it("applies a lever to the form rather than to the plan", async () => {
    plan.mockResolvedValue(planAnswer());
    const { onChange } = show();
    const shade = (await screen.findByText("Put shade over the tasks now in the sun")).closest("li")!;
    await userEvent.click(within(shade).getByRole("button", { name: "Try it" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as typeof DEFAULT_FORM;
    expect(next.tasks.map((t) => t.place)).toEqual(["shade", "shade", "shade"]);
  });

  it("marks a translation nobody has checked as a draft", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    await userEvent.selectOptions(await screen.findByLabelText("Card language"), "ur");
    expect(screen.getByText(/Have a fluent speaker check it/)).toBeInTheDocument();
    const [card] = document.querySelectorAll('p[lang="ur"]');
    expect(card).toHaveAttribute("dir", "rtl");
  });

  it("takes the old plan down when the next one fails", async () => {
    plan.mockResolvedValueOnce(planAnswer());
    const { rerender } = show();
    await screen.findByText("Card for the crew");
    plan.mockRejectedValue(new ApiError("Too many requests. Try again in a minute.", 429));
    rerender(<PlanView form={{ ...DEFAULT_FORM, crewSize: 70 }} onChange={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in a minute");
    expect(screen.queryByText("Card for the crew")).not.toBeInTheDocument();

    plan.mockResolvedValue(planAnswer());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Card for the crew")).toBeInTheDocument();
  });

  it("asks for nothing until the form makes sense", async () => {
    show({ ...DEFAULT_FORM, tasks: [] });
    expect(await screen.findByText("Finish the form to see a plan.")).toBeInTheDocument();
    await waitFor(() => expect(plan).not.toHaveBeenCalled());
  });
});
