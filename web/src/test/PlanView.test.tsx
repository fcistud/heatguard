import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../api";
import { PlanView } from "../components/plan/PlanView";
import { DEFAULT_FORM, planQuestion } from "../lib/question";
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

const newArrivals = () => screen.getByText("New arrivals:").closest("p");

describe("PlanView", () => {
  beforeEach(() => {
    localStorage.clear();
    plan.mockReset();
  });

  it("leads with the shift, the law and what it is worth", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Work 04:00–08:30",
    );
    expect(screen.getByText(/The UAE bans outdoor work from 12:30 to 15:00/)).toBeInTheDocument();
    expect(screen.getByText(/3.6 hours of a person’s day stay inside heat limits, against 2 at your usual times/)).toBeInTheDocument();
    const choices = screen.getByRole("table", { name: "Hours inside heat limits under each choice" });
    expect(within(choices).getByText(/^This plan, 04:00–08:30/).closest("tr")).toHaveTextContent("3.6 h");
    expect(within(choices).getByText(/^Usual shift, 06:00–11:00/).closest("tr")).toHaveTextContent("2.0 h");
  });

  it("puts every day on one clock, and opens the one that is picked", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    const days = within(await screen.findByRole("group", { name: "Day" })).getAllByRole("button");
    expect(days).toHaveLength(planAnswer().days.length);
    expect(days[1]).toHaveTextContent(/Mon 22 Jun.*04:00–08:30/);
    expect(days[1]).toHaveTextContent("3.4 h");
    await userEvent.click(days[1]);
    expect(days[1]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: /^Monday 22 June/ })).toBeInTheDocument();
  });

  it("says when hotter days finish before the shift in the title does", async () => {
    const answer = planAnswer();
    plan.mockResolvedValueOnce(answer);
    const { unmount } = show();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText(/Hotter days finish sooner/)).not.toBeInTheDocument();
    unmount();
    answer.days[1].blocks[0].end_min -= 30;
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/Hotter days finish sooner/)).toBeInTheDocument();
  });

  it("points to last summer's hottest days when the coming ones are mild", async () => {
    const answer = planAnswer();
    for (const d of answer.days) d.status = "as_usual";
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Keep your usual hours");
    await userEvent.click(screen.getByRole("button", { name: "See last summer’s hottest days" }));
    await waitFor(() => expect(plan.mock.lastCall?.[0].replay).toBe(true));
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
    const table = await screen.findByRole("table", { name: "Shift sheet" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("04:00–05:00");
    expect(rows[0]).toHaveTextContent("45 min work, 15 min rest");
    expect(rows[rows.length - 1]).toHaveTextContent("08:30");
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
    const table = await screen.findByRole("table", { name: "Shift sheet" });
    const rows = within(table).getAllByRole("row").slice(1);
    const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);
    expect(cells(rows[0]).slice(4)).toEqual([
      "27.5\u00a0°C", "30 min work an hour up to 29.0, 15 min up to 30.5, then stop",
    ]);
    const last = cells(rows[rows.length - 1]);
    expect(last[1]).toMatch(/^Snagging, new arrivals/);
    expect(last.slice(4)).toEqual(["30.0\u00a0°C", "stop"]);
    expect(newArrivals()).toHaveTextContent("Snagging only, 04:00–05:00 and 16:00–16:30");
  });

  it.each([
    [false, "no work in the heat on this day. It is too hot for them", "no work in the heat on this day."],
    [true, "the same plan as the crew. It is cool enough", "as the crew. If the meter reads over 2 °C more"],
  ])("never goes quiet about new arrivals who have no hours of their own", async (as_crew, onScreen, onSheet) => {
    const answer = planAnswer();
    answer.days[0].new_arrivals = { task: "Snagging", as_crew, blocks: [] };
    plan.mockResolvedValue(answer);
    show();
    await screen.findByRole("table", { name: "Shift sheet" });
    expect(newArrivals()).toHaveTextContent(onScreen);
    expect(screen.getByText(/^New arrivals: /, { selector: ".print-meter p" })).toHaveTextContent(onSheet);
  });

  it("tells a site that has already entered a difference to adjust it, not to replace it", async () => {
    plan.mockResolvedValue(planAnswer());
    show({ ...DEFAULT_FORM, meterOffset: 2 });
    expect(await screen.findByText(/These figures include the 2\s°C from your form/)).toHaveTextContent(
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
    // 04:00–05:00, 05:00–06:00, 06:00–06:30 and 06:30–08:30
    expect(lines.map((x) => x?.slice(0, 5))).toEqual(["04:00", "05:00", "06:00", "06:30", "07:30"]);
  });

  it("says so when the usual shift runs into the midday ban", async () => {
    const answer = planAnswer();
    for (const d of answer.days) d.usual.banned_h = 1.5;
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(/It stops 1.5 hours a day of your usual shift/)).toBeInTheDocument();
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
    const shade = (await screen.findByText("This plan with shade over the tasks now in the sun")).closest("tr")!;
    await userEvent.click(within(shade).getByRole("button", { name: "Try it" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as typeof DEFAULT_FORM;
    expect(next.tasks.map((t) => t.place)).toEqual(["shade", "shade", "shade"]);
  });

  it("says what a heat meter on site would add, and takes the site at its word", async () => {
    const answer = planAnswer();
    expect(answer.levers.map((l) => l.id)).toContain("meter_on_site");
    plan.mockResolvedValue(answer);
    const { onChange } = show();
    const meter = (await screen.findByText("This plan with a heat meter on site, read every hour")).closest("tr")!;
    expect(screen.getByText(/Without a meter on site, the plan acts half a degree early/)).toBeInTheDocument();
    await userEvent.click(within(meter).getByRole("button", { name: "Try it" }));
    const next = onChange.mock.calls[0][0] as typeof DEFAULT_FORM;
    expect(next).toEqual({ ...DEFAULT_FORM, hourlyMeter: true });
    expect(planQuestion(next, false).meter_on_site).toBe(true);
  });

  it("marks a translation nobody has checked as a draft", async () => {
    plan.mockResolvedValue(planAnswer());
    show();
    await userEvent.selectOptions(await screen.findByLabelText("Notice language"), "ur");
    expect(screen.getByText(/Have a fluent speaker check it/)).toBeInTheDocument();
    const notices = document.querySelectorAll('.notice[lang="ur"]');
    expect(notices).toHaveLength(2); // on screen, and on paper
    for (const n of notices) expect(n).toHaveAttribute("dir", "rtl");
  });

  it("puts the same words on the notice as in the text to send", async () => {
    const answer = planAnswer();
    plan.mockResolvedValue(answer);
    show();
    await screen.findByText("Notice for the crew");
    const bare = (s: string | null | undefined) => (s ?? "").replace(/[\s·:,–\-\u2066\u2069]/g, "").toLowerCase();
    const { text } = answer.days[0].notices.en;
    const notice = document.querySelector(".notice")!.cloneNode(true) as HTMLElement;
    notice.querySelector(".notice-mark")!.remove();
    expect(bare(notice.textContent)).toBe(bare(text));
  });

  it("says on every sheet and message when it is not ready for a crew", async () => {
    const marks = () => [...document.querySelectorAll(".notice-mark")].map((e) => e.textContent);
    const message = () => decodeURIComponent(screen.getByRole("link", { name: "Send by WhatsApp" }).getAttribute("href")!);
    const sample = "Sample forecast, for trying the planner. Not for use on site.";
    const draft = "Draft translation. A fluent speaker has not checked it yet.";
    plan.mockResolvedValue(planAnswer());
    const view = show();
    await screen.findByText("Notice for the crew");
    expect(marks()).toEqual([sample, sample]);
    expect(document.querySelector(".print-meter")).toHaveTextContent(sample);
    expect(message()).toContain(`[${sample}]`);
    await userEvent.selectOptions(screen.getByLabelText("Notice language"), "ur");
    expect(marks()).toEqual([`${sample} ${draft}`, `${sample} ${draft}`]);
    view.unmount();

    const live = planAnswer();
    live.weather.source = "live";
    plan.mockResolvedValue(live);
    show();
    await screen.findByText("Notice for the crew");
    expect(marks()).toEqual([draft, draft]);
    await userEvent.selectOptions(screen.getByLabelText("Notice language"), "en");
    expect(marks()).toEqual([]);
    expect(document.querySelector(".print-meter")).not.toHaveTextContent("Not for use");
    expect(message()).not.toContain("[");
  });

  it("tells the crew plainly when nobody should be out", async () => {
    const answer = planAnswer();
    for (const day of answer.days) {
      Object.assign(day, { status: "too_hot", blocks: [], slots: [], meter: [], inside_h: 0 });
      Object.assign(day.notices.en, { times: [], rows: [], water: null, too_hot: "No outdoor work today. It is too hot." });
    }
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(
      /^Too little of \w+ 2\d Jun fits inside heat limits to be worth a shift\. Move this work indoors with cooling,/,
    )).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("No worthwhile shift fits");
    expect(document.querySelector(".notice")).toHaveTextContent("No outdoor work today. It is too hot.");
    expect(document.querySelector(".notice-time")).toBeNull();
  });

  it("says how little a very hot day leaves, and still shows its hours", async () => {
    const answer = planAnswer();
    for (const day of answer.days) Object.assign(day, { status: "too_hot", inside_h: 1.5 });
    plan.mockResolvedValue(answer);
    show();
    expect(await screen.findByText(
      /^Only 1\.5 hours of \w+ 2\d Jun fit inside heat limits, less than a quarter of your usual day\. Move this work indoors/,
    )).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Work \d\d:\d\d/);
    expect(document.querySelectorAll(".notice-time").length).toBeGreaterThan(0);
  });

  it("does not call every legal stop the midday ban", async () => {
    const answer = planAnswer();
    for (const day of answer.days) {
      day.ban = { start_min: 720, end_min: 900 };
      for (const s of day.strip) s.banned = s.min >= 540 && s.min < 930; // Qatar's law also stops work by heat
    }
    plan.mockResolvedValue(answer);
    show();
    const chart = await screen.findByRole("img", { name: /^Heat through the day against the plan/ });
    chart.focus();
    const said: Record<string, string> = {};
    for (let i = 0; i < 48; i++) {
      await userEvent.keyboard("{ArrowRight}");
      const [time, what] = chart.parentElement!.textContent!.match(/(\d\d:\d\d) [^·]*WBGT · (midday ban|stopped by law)/)?.slice(1) ?? [];
      if (time) said[time] = what;
    }
    expect(said).toMatchObject({
      "09:00": "stopped by law", "11:30": "stopped by law", "12:00": "midday ban", "14:30": "midday ban", "15:00": "stopped by law",
    });
  });

  it("takes the old plan down when the next one fails", async () => {
    plan.mockResolvedValueOnce(planAnswer());
    const { rerender } = show();
    await screen.findByText("Notice for the crew");
    plan.mockRejectedValue(new ApiError("Too many requests. Try again in a minute.", 429));
    rerender(<PlanView form={{ ...DEFAULT_FORM, crewSize: 70 }} onChange={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in a minute");
    expect(screen.queryByText("Notice for the crew")).not.toBeInTheDocument();

    plan.mockResolvedValue(planAnswer());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Notice for the crew")).toBeInTheDocument();
  });

  it("asks for nothing until the form makes sense", async () => {
    show({ ...DEFAULT_FORM, tasks: [] });
    expect(await screen.findByText("Finish the form to see a plan.")).toBeInTheDocument();
    await waitFor(() => expect(plan).not.toHaveBeenCalled());
  });
});
