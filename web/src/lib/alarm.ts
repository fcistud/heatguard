/**
 * The board's alarm: a pattern of its own for every signal, made in the browser, so there is no sound file to load.
 *
 * All of it stays between 500 and 1500 Hz, where a horn carries over plant and most people still hear well, and
 * none of it is the three-pulse pattern of a fire alarm.
 */
import type { Signal } from "./board";

export type Cue = Exclude<Signal, "off"> | "soon" | "arrivals";

/** Pitch in Hz, when it starts and how long it lasts, in seconds. */
type Note = [pitch: number, at: number, length: number];

const twice = (notes: Note[], after: number): Note[] => [
  ...notes, ...notes.map(([pitch, at, length]): Note => [pitch, at + after, length]),
];

const TUNES: Record<Cue, { notes: Note[]; wave: OscillatorType; loudness: number; buzz: number[] }> = {
  // Two rising notes: off you go.
  work: { notes: twice([[660, 0, 0.18], [990, 0.2, 0.4]], 0.85), wave: "triangle", loudness: 0.9, buzz: [200, 100, 400] },
  // Quick, light taps.
  drink: {
    notes: twice([[1320, 0, 0.09], [1320, 0.16, 0.09], [1320, 0.32, 0.09], [1320, 0.48, 0.09]], 1),
    wave: "triangle", loudness: 0.9, buzz: [80, 80, 80, 80, 80],
  },
  // Two long falling notes: down tools.
  rest: { notes: twice([[880, 0, 0.45], [587, 0.5, 0.8]], 1.6), wave: "triangle", loudness: 1, buzz: [600, 200, 600] },
  // High, low, high, low.
  stop: {
    notes: Array.from({ length: 12 }, (_, i): Note => [i % 2 ? 750 : 1000, i * 0.5, 0.48]),
    wave: "square", loudness: 0.8, buzz: [500, 100, 500, 100, 500, 100, 500],
  },
  // One long and two short: new arrivals rest or stop, and the rest of the crew goes on.
  arrivals: {
    notes: twice([[784, 0, 0.5], [988, 0.56, 0.16], [988, 0.82, 0.16]], 1.5), wave: "triangle", loudness: 1,
    buzz: [500, 100, 150, 100, 150],
  },
  // Five minutes to a stop.
  soon: { notes: [[587, 0, 0.35], [587, 0.6, 0.35]], wave: "triangle", loudness: 0.6, buzz: [200, 200, 200] },
};

export class Alarm {
  private context: AudioContext | null = null;
  private out: AudioNode | null = null;
  private playing: OscillatorNode[] = [];
  /** When it will be over, by the page's own clock: a sound card's can stand still. */
  private until = 0;
  private insisting = false;

  /** Must be called from a tap: browsers keep a page silent until someone touches it. */
  async wake(): Promise<boolean> {
    const Context =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return false;
    if (!this.context) {
      // An iPhone on silent would otherwise swallow the alarm.
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
      this.context = new Context();
      const limiter = this.context.createDynamicsCompressor();
      limiter.connect(this.context.destination);
      this.out = limiter;
    }
    if (this.context.state !== "running") {
      // Without a tap, or during a phone call, a browser may never answer.
      const resumed = this.context.resume().catch(() => undefined);
      await Promise.race([resumed, new Promise((done) => window.setTimeout(done, 1000))]);
    }
    return this.awake;
  }

  /** Cuts off whatever was sounding. Two cues sound one after the other. */
  play(...cues: Cue[]): void {
    this.hush();
    if (!cues.length) return;
    navigator.vibrate?.(TUNES[cues[0]].buzz);
    if (!this.context) return;
    let begin = this.context.currentTime + 0.03;
    for (const cue of cues) {
      this.playing.push(...this.sound(cue, begin));
      begin += Math.max(...TUNES[cue].notes.map(([, at, length]) => at + length)) + 0.6;
    }
    this.until = performance.now() + (begin - this.context.currentTime) * 1000;
  }

  /** A stop that nobody has answered, once more. It lets any other signal finish first. False while one sounds. */
  insist(cue: Cue): boolean {
    if (this.busy && !this.insisting) return false;
    this.play(cue);
    this.insisting = true;
    return true;
  }

  /** Every stop is answered or over. A new signal goes on sounding. */
  relent(): void {
    if (this.insisting) this.hush();
  }

  private sound(cue: Cue, begin: number): OscillatorNode[] {
    const { context, out } = this;
    const { notes, wave, loudness } = TUNES[cue];
    if (!context || !out) return [];
    return notes.map(([pitch, at, length]) => {
      const tone = context.createOscillator();
      const volume = context.createGain();
      tone.type = wave;
      tone.frequency.value = pitch;
      // A few milliseconds in and out, or every note clicks.
      volume.gain.setValueAtTime(0, begin + at);
      volume.gain.linearRampToValueAtTime(loudness, begin + at + 0.012);
      volume.gain.setValueAtTime(loudness, begin + at + length - 0.03);
      volume.gain.linearRampToValueAtTime(0, begin + at + length);
      tone.connect(volume).connect(out);
      tone.start(begin + at);
      tone.stop(begin + at + length + 0.01);
      return tone;
    });
  }

  hush(): void {
    for (const tone of this.playing) {
      try {
        tone.stop();
      } catch {
        /* already over */
      }
    }
    this.playing = [];
    this.until = 0;
    this.insisting = false;
    navigator.vibrate?.(0);
  }

  get busy(): boolean {
    return this.awake && performance.now() < this.until;
  }

  /** A phone call or a locked screen can put the sound to sleep. */
  get awake(): boolean {
    return this.context?.state === "running";
  }

  close(): void {
    this.hush();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.out = null;
  }
}

/** Must be called from a tap. Only a computer lets a page show notices over other windows. */
export function askForNotices(): void {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  if (window.matchMedia("(pointer: fine)").matches) void Notification.requestPermission().catch(() => undefined);
}

/** Puts a signal over whatever else is on a computer's screen, while the board itself is out of sight. */
export function notice(title: string, about: string, stays: boolean): void {
  if (!document.hidden || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const shown = new Notification(title, { body: about, tag: "heatguard", requireInteraction: stays });
    shown.onclick = () => {
      window.focus();
      shown.close();
    };
  } catch {
    /* a phone may say yes and still not show one */
  }
}
