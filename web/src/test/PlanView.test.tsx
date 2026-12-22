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

  it("says so when the usual shift runs into the midday ban", async () => {
    const answer = planAnswer();
    for (const d of answer.days) d.usual.banned_h = 1.5;
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/1.5 hours a day of your usual shift falls inside the midday ban/)).toBeInTheDocument();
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
