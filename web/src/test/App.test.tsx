import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import App from "../App";
import type { Kept } from "../lib/kept";
import { DEFAULT_FORM, saveForm } from "../lib/question";
import { shareLink } from "../lib/view";
import { liveAnswer, planAnswer, replayAnswer, siteCheckAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, live: vi.fn(), plan: vi.fn(), siteCheck: vi.fn() } };
});

describe("App", () => {
  beforeEach(() => {
    localStorage.clear();
    window.location.hash = "";
    vi.mocked(api.live).mockReset().mockResolvedValue(replayAnswer());
    vi.mocked(api.plan).mockReset().mockResolvedValue(planAnswer());
    vi.mocked(api.siteCheck).mockReset().mockResolvedValue(siteCheckAnswer());
  });

  it("opens on the live board, for today", async () => {
    render(<App />);
    expect(screen.getByRole("button", { name: "Live board" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(vi.mocked(api.live).mock.lastCall?.[0].replay).toBe(false));
  });

  it("opens the live board on a hot day from a link", async () => {
    window.location.hash = "#live?day=hot";
    render(<App />);
    expect(await screen.findByText(/^Replay of 17 May 2025\./)).toBeInTheDocument();
    expect(vi.mocked(api.live).mock.lastCall?.[0]).toMatchObject({ replay: true, replay_on: null });
    await userEvent.click(screen.getByRole("button", { name: "Back to today" }));
    await waitFor(() => expect(window.location.hash).toBe("#live"));
    await waitFor(() => expect(vi.mocked(api.live).mock.lastCall?.[0].replay).toBe(false));
  });

  it("hands a day's hours from the plan to the live board", async () => {
    window.location.hash = "#plan";
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Run these hours on the live board" }));
    expect(screen.getByText(/^The live board will run 04:00–08:30 on Sunday 21 June\./)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("heatguard-boards") ?? "")[0].hours).toEqual({
      date: "2026-06-21", tz: "Asia/Dubai", today: { start_min: 240, end_min: 510, break_start_min: null, break_min: 0 },
    });
  });

  it("keeps the live board above the other pages while its alarm is on", async () => {
    vi.mocked(api.live).mockResolvedValue(liveAnswer("06:10:00"));
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Shift plan" }));
    await screen.findByText("Notice for the crew");
    expect(screen.queryByRole("button", { name: /Open the live board$/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Live board" }));
    await userEvent.click(await screen.findByRole("button", { name: "Turn on the alarm" }));
    await userEvent.click(screen.getByRole("button", { name: "Shift plan" }));
    await screen.findByText("Notice for the crew");
    await userEvent.type(screen.getByLabelText(/Site name/), "Yard 9"); // another form does not move the board
    await userEvent.click(screen.getByRole("button", { name: /^Dubai.*Open the live board$/ }));
    expect(screen.getByRole("button", { name: "Live board" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("button", { name: /^Alarm on|^Turn on the alarm/ })).toBeInTheDocument();
  });

  it("opens a shared link on its report, with the sender's site filled in", async () => {
    window.location.hash = new URL(shareLink("season", { ...DEFAULT_FORM, name: "Tower 4", crewSize: 120 })).hash;
    render(<App />);
    expect(await screen.findByText("The hottest days", { selector: "h2" })).toBeInTheDocument();
    const [asked] = vi.mocked(api.siteCheck).mock.lastCall!;
    expect(asked.site).toEqual({ key: "dubai", name: "Tower 4" });
    expect(asked.crew.size).toBe(120);
    await waitFor(() => expect(window.location.hash).toBe("#season"));
    expect(screen.queryByText(/^The link opened/)).not.toBeInTheDocument(); // there was nothing to leave
  });

  it("keeps the sites of this device beside one from a link, and goes back to them", async () => {
    saveForm({ ...DEFAULT_FORM, id: "mine", name: "Yard 9" });
    window.location.hash = new URL(shareLink("live", { ...DEFAULT_FORM, id: "theirs", name: "Tower 4" })).hash;
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Tower 4, Dubai" })).toBeInTheDocument();
    expect(screen.getByText(/^The link opened Tower 4, Dubai\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Go back to Yard 9, Dubai" }));
    expect(screen.getByRole("heading", { level: 1, name: "Yard 9, Dubai" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Change site, hours or tasks" }));
    await userEvent.selectOptions(screen.getByLabelText("Sites on this device"), "Tower 4, Dubai");
    expect(screen.getByLabelText(/Site name/)).toHaveValue("Tower 4");
    await userEvent.click(screen.getByRole("button", { name: "Remove this site" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove it from this device?" }));
    expect(screen.getByLabelText(/Site name/)).toHaveValue("Yard 9");
    expect(screen.queryByLabelText("Sites on this device")).not.toBeInTheDocument();
  });

  describe("with another window open", () => {
    const [yard, tower] = [["yard", "Yard 9"], ["tower", "Tower 4"]].map(([id, name]) => ({ ...DEFAULT_FORM, id, name }));
    const elsewhere = (key: string, saved: unknown) => {
      localStorage.setItem(key, JSON.stringify(saved));
      act(() => void window.dispatchEvent(new StorageEvent("storage", { key })));
    };
    const pick = (site: string) => userEvent.selectOptions(screen.getByLabelText("Sites on this device"), site);
    /** The hours of the last question about Yard 9 today. */
    const asked = () => vi.mocked(api.live).mock.calls.map(([q]) => q).filter((q) => q.site.name === "Yard 9" && !q.days_ahead)
      .at(-1)?.usual.end_min;
    beforeEach(() => {
      vi.mocked(api.live).mockResolvedValue(liveAnswer("06:10:00"));
      saveForm(tower);
      saveForm(yard);
    });

    it("opens a site as that one has left it", async () => {
      window.location.hash = "#plan";
      render(<App />);
      await pick("Tower 4, Dubai");
      elsewhere("heatguard-sites", [{ ...yard, end: 1020 }, tower]);
      expect(screen.getByLabelText(/Site name/)).toHaveValue("Tower 4");
      expect(screen.getByLabelText("Sites on this device")).toHaveDisplayValue("Tower 4, Dubai");
      await pick("Yard 9, Dubai");
      expect(screen.getByLabelText("Finish")).toHaveValue("1020");
      expect(JSON.parse(localStorage.getItem("heatguard-sites")!)).toMatchObject([{ id: "yard", end: 1020 }, { id: "tower" }]);
    });

    it("keeps the site it has open when that one removes it", async () => {
      window.location.hash = "#plan";
      render(<App />);
      elsewhere("heatguard-sites", [tower]);
      expect(screen.getByLabelText(/Site name/)).toHaveValue("Yard 9");
      expect(screen.getByLabelText("Sites on this device")).toHaveDisplayValue("Yard 9, Dubai");
    });

    it("plans with the hours that were changed in that one", async () => {
      window.location.hash = "#plan";
      render(<App />);
      await screen.findByText("Notice for the crew");
      elsewhere("heatguard-sites", [{ ...yard, end: 1020 }, tower]);
      await userEvent.type(screen.getByLabelText(/Site name/), "b");
      expect(JSON.parse(localStorage.getItem("heatguard-sites")!)[0]).toMatchObject({ name: "Yard 9b", end: 1020 });
    });

    it("gives new hours to the board behind a page, and leaves the page on its own site", async () => {
      vi.setSystemTime(new Date("2025-05-17T06:10:00+04:00"));
      render(<App />);
      await userEvent.click(await screen.findByRole("button", { name: "Turn on the alarm" }));
      await userEvent.click(screen.getByRole("button", { name: "Shift plan" }));
      await pick("Tower 4, Dubai");
      const [kept] = JSON.parse(localStorage.getItem("heatguard-timetables")!) as Kept[];
      expect(kept.question).toMatchObject({ site: { name: "Yard 9" }, usual: { end_min: 1080 } });
      elsewhere("heatguard-sites", [{ ...yard, end: 1020 }, tower]);
      elsewhere("heatguard-timetables", [
        { ...kept, at: Date.now(), question: { ...kept.question, usual: { ...kept.question.usual, end_min: 1020 } } },
      ]);
      expect(screen.getByLabelText(/Site name/)).toHaveValue("Tower 4");
      await waitFor(() => expect(asked()).toBe(1020));
      await userEvent.click(screen.getByRole("button", { name: /^Yard 9, Dubai.*Open the live board$/ }));
      expect(screen.getByRole("heading", { level: 1, name: "Yard 9, Dubai" })).toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem("heatguard-sites")!)[0]).toMatchObject({ id: "yard", end: 1020 });
      vi.useRealTimers();
    });
  });

  it("starts each view at its top", async () => {
    // Some browsers return a promise from scrollTo.
    window.location.hash = "#plan";
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation((() => Promise.resolve()) as typeof window.scrollTo);
    render(<App />);
    await screen.findByText("Notice for the crew");
    scrollTo.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Season report" }));
    expect(await screen.findByText("The hottest days", { selector: "h2" })).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockRestore();
  });

  it("keeps the site when the view changes", async () => {
    window.location.hash = "#plan";
    render(<App />);
    await screen.findByText("Notice for the crew");
    await userEvent.type(screen.getByLabelText(/Site name/), "Yard 9");
    await userEvent.click(screen.getByRole("button", { name: "Season report" }));
    await waitFor(() => expect(vi.mocked(api.siteCheck).mock.lastCall?.[0].site).toEqual({ key: "dubai", name: "Yard 9" }));
  });
});
