import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { SeasonView } from "../components/season/SeasonView";
import { DEFAULT_FORM } from "../lib/question";
import { siteCheckAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, siteCheck: vi.fn() } };
});
const siteCheck = vi.mocked(api.siteCheck);
const show = (form = DEFAULT_FORM) => render(<SeasonView form={form} onChange={vi.fn()} />);

describe("SeasonView", () => {
  beforeEach(() => siteCheck.mockReset());

  it("leads with what happened, and names the summer", async () => {
    siteCheck.mockResolvedValue(siteCheckAnswer());
    show();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Your usual shift went past heat limits every day in summer 2025. It began before the midday ban did.",
    );
  });

  it("has nothing alarming to say about a cool summer", async () => {
    const answer = siteCheckAnswer();
    answer.days_over = 0;
    siteCheck.mockResolvedValue(answer);
    show();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("stayed inside heat limits");
  });

  it("leaves the midday ban out where there is none", async () => {
    const answer = siteCheckAnswer();
    Object.assign(answer, { ban_season_start: null, ban_season_end: null, ban_window: null, over_h_before_ban_season: 0 });
    answer.site.country = "SG";
    siteCheck.mockResolvedValue(answer);
    show({ ...DEFAULT_FORM, hourCost: 10 });
    expect(await screen.findByText("Days past limits")).toBeInTheDocument();
    expect(screen.queryByText("Before the ban season")).not.toBeInTheDocument();
    const days = screen.getByRole("table", { name: "The hottest days" });
    expect(within(days).getAllByRole("columnheader").map((h) => h.textContent)).not.toContain("Midday ban");
    expect(screen.getByText(/already rests when it should/).closest("li")).toHaveTextContent("SGD");
  });

  it("points out hours that the law stopped only when there are some", async () => {
    siteCheck.mockResolvedValueOnce(siteCheckAnswer());
    const { unmount } = show();
    expect(await screen.findByText("Days past limits")).toBeInTheDocument();
    unmount();
    expect(screen.queryByText(/stops only when the law says so/)).not.toBeInTheDocument();
    const answer = siteCheckAnswer();
    Object.assign(answer.per_worker, { banned_h: 214, banned_moved_h: 182, banned_night_h: 5 });
    siteCheck.mockResolvedValue(answer);
    show();
    expect(await screen.findByText("Stopped by law")).toBeInTheDocument();
    expect(screen.getByText(/stops only when the law says so/).closest("li")).toHaveTextContent(
      "it lost 214 hours per person. The best shift inside your limits would have lost 182 hours. " +
        "With night work until 04:00, that falls to 5 hours.",
    );
  });

  it("states both what moving gives back and what keeping to limits costs", async () => {
    siteCheck.mockResolvedValue(siteCheckAnswer());
    show({ ...DEFAULT_FORM, hourCost: 10 });
    const { usual_inside_h: usual, plan_inside_h: plan, scheduled_h: all } = siteCheckAnswer().per_worker;
    const aed = (h: number) => `AED ${(h * 50 * 10).toLocaleString("en-GB")}`;
    const rests = (await screen.findByText(/already rests when it should/)).closest("li")!;
    expect(rests).toHaveTextContent(aed(plan - usual));
    const works = screen.getByText(/works through the heat today/).closest("li")!;
    expect(works).toHaveTextContent(aed(all - usual));
    expect(works).toHaveTextContent(aed(all - plan));
  });

  it("puts no price on hours until the site gives one", async () => {
    siteCheck.mockResolvedValue(siteCheckAnswer());
    show();
    const rests = (await screen.findByText(/already rests when it should/)).closest("li")!;
    expect(rests).not.toHaveTextContent("AED");
  });

  it("gives every hour of the heat table a number, not only a colour", async () => {
    siteCheck.mockResolvedValue(siteCheckAnswer());
    show();
    const table = await screen.findByRole("table", { name: /Minutes of Rebar and formwork an hour/ });
    const months = within(table).getAllByRole("row").slice(1);
    expect(months).toHaveLength(5);
    for (const row of months) {
      for (const cell of within(row).getAllByRole("cell")) expect(cell).toHaveTextContent(/^\d+$/);
    }
    expect(within(months[1]).getByTitle(/13:00.*inside the midday ban/)).toBeInTheDocument();
    expect(within(months[0]).queryByTitle(/inside the midday ban/)).not.toBeInTheDocument();
  });

  it("asks the site what really happened", async () => {
    siteCheck.mockResolvedValue(siteCheckAnswer());
    show();
    expect(await screen.findByText(/On which of these days did work slow down/)).toBeInTheDocument();
  });
});
