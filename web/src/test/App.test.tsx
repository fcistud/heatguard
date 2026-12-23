import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import App from "../App";
import { DEFAULT_FORM } from "../lib/question";
import { shareLink } from "../lib/view";
import { planAnswer, siteCheckAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, plan: vi.fn(), siteCheck: vi.fn() } };
});

describe("App", () => {
  beforeEach(() => {
    localStorage.clear();
    window.location.hash = "";
    vi.mocked(api.plan).mockReset().mockResolvedValue(planAnswer());
    vi.mocked(api.siteCheck).mockReset().mockResolvedValue(siteCheckAnswer());
  });

  it("opens on the shift plan", async () => {
    render(<App />);
    expect(await screen.findByText("Notice for the crew")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Shift plan" })).toHaveAttribute("aria-current", "page");
  });

  it("opens a shared link on its report, with the sender's site filled in", async () => {
    window.location.hash = new URL(shareLink("season", { ...DEFAULT_FORM, name: "Tower 4", crewSize: 120 })).hash;
    render(<App />);
    expect(await screen.findByText("The hottest days", { selector: "h2" })).toBeInTheDocument();
    const [asked] = vi.mocked(api.siteCheck).mock.lastCall!;
    expect(asked.site).toEqual({ key: "dubai", name: "Tower 4" });
    expect(asked.crew.size).toBe(120);
    await waitFor(() => expect(window.location.hash).toBe("#season"));
  });

  it("starts each view at its top", async () => {
    // Some browsers return a promise from scrollTo.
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
    render(<App />);
    await screen.findByText("Notice for the crew");
    await userEvent.type(screen.getByLabelText(/Site name/), "Yard 9");
    await userEvent.click(screen.getByRole("button", { name: "Season report" }));
    await waitFor(() => expect(vi.mocked(api.siteCheck).mock.lastCall?.[0].site).toEqual({ key: "dubai", name: "Yard 9" }));
  });
});
