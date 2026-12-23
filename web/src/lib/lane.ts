import type { LiveLane, SignalReason } from "../types";
import type { Signal } from "./board";

/** How a lane, a signal and its reason are written on the live board. */
const HOW = {
  light: "light work", moderate: "moderate work", heavy: "heavy work", very_heavy: "very heavy work",
  sun: "in the sun", shade: "in shade", indoor: "indoors",
};
export const howHard = (lane: LiveLane) => `${HOW[lane.intensity]} ${HOW[lane.place]}`;
export const laneName = (lane: LiveLane) => (lane.new_arrivals ? `New arrivals: ${lane.task}` : lane.task);
/** Two lanes can share a task: the crew's and the new arrivals'. */
export const laneKey = (lane: LiveLane) => `${lane.task} ${lane.new_arrivals}`;

export const SIGNAL_NAME: Record<Signal, string> = {
  work: "Work", drink: "Drink", rest: "Rest", stop: "Stop", off: "Off shift",
};

export const REASON: Record<SignalReason | "end", string> = {
  "": "", cycle: "", end: "End of shift", break: "Break", ban: "Midday ban", ban_heat: "Too hot by law", heat: "Too hot",
  strain: "Too much heat in the body", new: "Hours done", no_weather: "No weather",
};
