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

  it("points out hours inside the ban only when there are some", async () => {
    siteCheck.mockResolvedValueOnce(siteCheckAnswer());
    const { unmount } = show();
    expect(await screen.findByText("Days past limits")).toBeInTheDocument();
    unmount();
    const answer = siteCheckAnswer();
    answer.per_worker.banned_h = 140;
    siteCheck.mockResolvedValue(answer);
    show();
    expect(await screen.findByText("Inside the midday ban")).toBeInTheDocument();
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
