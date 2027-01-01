import type { LiveLane, Place, SignalReason } from "../types";
import type { Signal } from "./board";

export const WHERE: Record<Place, string> = {
  sun: "in the sun", sun_calm: "in the sun, with little wind", shade: "in the shade", indoor: "indoors",
};

/** How a lane, a signal and its reason are written on the live board. */
const HOW = {
  light: "light work", moderate: "moderate work", heavy: "heavy work", very_heavy: "very heavy work",
  sun: "in the sun", sun_calm: "in the sun, little wind", shade: "in shade", indoor: "indoors",
};
export const howHard = (lane: LiveLane) => `${HOW[lane.intensity]} ${HOW[lane.place]}`;
/** "day 2 in the heat", for a new arrivals' lane. */
export const arrivals = ({ new_arrival_day: day }: LiveLane) => {
  if (day === null) return "";
  return day < 0 ? "they start tomorrow" : `day ${day + 1} in the heat`;
};
export const laneName = (lane: LiveLane) => (lane.new_arrivals ? `New arrivals: ${lane.task}` : lane.task);
/** Two lanes can share a task: the crew's and the new arrivals'. */
export const laneKey = (lane: LiveLane) => `${lane.task} ${lane.new_arrivals}`;
export const isArrivals = (key: string) => key.endsWith(" true");
/** The crew on the same task. */
export const crewKey = (key: string) => key.replace(/ true$/, " false");
export const taskOf = (key: string) => key.replace(/ (true|false)$/, "");
/** "All tasks", or "Blockwork, Snagging" when others do something else. */
export const laneNames = (lanes: LiveLane[], all: LiveLane[]) =>
  lanes.length > 1 && lanes.length === all.length ? "All tasks" : lanes.map(laneName).join(", ");

export const SIGNAL_NAME: Record<Signal, string> = {
  work: "Work", drink: "Drink", rest: "Rest", stop: "Stop", off: "Off shift",
};

export const REASON: Record<SignalReason | "end", string> = {
  "": "", cycle: "", end: "End of shift", break: "Break", ban: "Midday ban", ban_heat: "Too hot by law", heat: "Too hot",
  strain: "Too much heat in the body", short: "Too short to start", later: "Start later", new: "No more hours",
  no_weather: "No weather",
};
