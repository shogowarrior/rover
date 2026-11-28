/**
 * What the rover has said lately, kept in memory for the log and the graphs
 * (roverlog.ts, graphs.ts) and for Save: the lines of its log, its
 * telemetry sampled at most once a SAMPLE_MS, every metrics frame and every
 * settings frame, each with the time it arrived. Nothing is kept anywhere
 * else: a page that closes takes it with it.
 *
 * The log keeps its last LINES lines. The rover sends every line it still
 * holds to a client as it connects, so a link that comes back would show
 * each again: a line whose "seq" has been seen is dropped (the rover
 * numbers its lines from a random start each boot, so two boots' lines do
 * not collide). Clear empties the log but remembers what it held, so the
 * next connection does not bring it back. The samples keep WINDOW_MS:
 * older ones go as new ones come, but for the last settings frame.
 *
 *   new RoverHistory({ clock })
 *     clock  fn() the time now in ms since 1970: Date.now by default.
 *
 *   addLine(frame)       a line of the rover's log (Link.onLog): false when
 *                        it was a line seen already.
 *   addTelemetry(frame)  a telemetry frame (Link.onTelemetry): kept as a
 *                        sample when SAMPLE_MS have passed since the last.
 *   addMetrics(frame)    a metrics frame (Link.onMetrics): always kept.
 *   addSettings(frame)   a settings frame (Link.onSettings): kept for Save.
 *   clearLines()         empty the log.
 *   lines                the log's lines, oldest first: { at, frame }.
 *   telemetry, metrics   the samples, oldest first: { at, frame }.
 *   jsonl()              every line and sample, by when it arrived, one
 *                        {"at": <ms since 1970>, "frame": <as received>}
 *                        a line: what client/recorder.py's import_lines()
 *                        reads, and so ws.py --import.
 *   onLine(fn)           fn({ at, frame }) for each new line.
 *   onSample(fn)         fn(kind, { at, frame }) for each new sample, kind
 *                        "telemetry" or "metrics".
 *   onClear(fn)          fn() as the log is emptied.
 */

import type { LogFrame, MetricsFrame, SettingsFrame, Telemetry } from "./protocol.ts";
import { Listeners } from "./support.ts";

// A frame and when it arrived, in ms since 1970.
export interface Stamped<Frame> {
  at: number;
  frame: Frame;
}

export type SampleKind = "telemetry" | "metrics";

export interface HistoryOptions {
  clock?: () => number;
}

export class RoverHistory {
  static LINES = 500;
  static WINDOW_MS = 10 * 60 * 1000;
  static SAMPLE_MS = 1000;
  // How many lines' seq are remembered, the log's and those cleared from
  // it: more than a boot's worth the rover can hold and resend.
  static SEEN = 4 * RoverHistory.LINES;

  #clock: () => number;
  #lines: Stamped<LogFrame>[] = [];
  #samples: { telemetry: Stamped<Telemetry>[]; metrics: Stamped<MetricsFrame>[]; settings: Stamped<SettingsFrame>[] } = {
    telemetry: [],
    metrics: [],
    settings: [],
  };
  #seen = new Set<number>();
  #lineListeners = new Listeners<[Stamped<LogFrame>]>();
  #sampleListeners = new Listeners<[SampleKind, Stamped<Telemetry | MetricsFrame>]>();
  #clearListeners = new Listeners();

  constructor({ clock = () => Date.now() }: HistoryOptions = {}) {
    this.#clock = clock;
  }

  get lines(): Stamped<LogFrame>[] {
    return [...this.#lines];
  }

  get telemetry(): Stamped<Telemetry>[] {
    return [...this.#samples.telemetry];
  }

  get metrics(): Stamped<MetricsFrame>[] {
    return [...this.#samples.metrics];
  }

  onLine(fn: (line: Stamped<LogFrame>) => void): () => void {
    return this.#lineListeners.add(fn);
  }

  onSample(fn: (kind: SampleKind, sample: Stamped<Telemetry | MetricsFrame>) => void): () => void {
    return this.#sampleListeners.add(fn);
  }

  onClear(fn: () => void): () => void {
    return this.#clearListeners.add(fn);
  }

  addLine(frame: LogFrame): boolean {
    const seq = frame.seq;
    if (typeof seq === "number") {
      if (this.#seen.has(seq)) return false;
      this.#seen.add(seq);
      // A Set iterates in the order its keys went in: the oldest first.
      if (this.#seen.size > RoverHistory.SEEN) {
        const oldest = this.#seen.values().next().value;
        if (oldest !== undefined) this.#seen.delete(oldest);
      }
    }
    const line = { at: this.#clock(), frame };
    this.#lines.push(line);
    if (this.#lines.length > RoverHistory.LINES) this.#lines.shift();
    this.#lineListeners.emit(line);
    return true;
  }

  addTelemetry(frame: Telemetry): boolean {
    const kept = this.#samples.telemetry;
    const now = this.#clock();
    const last = kept[kept.length - 1];
    if (last && now - last.at < RoverHistory.SAMPLE_MS && now >= last.at) return false;
    const sample = { at: now, frame };
    this.#keep(kept, sample, 0);
    this.#sampleListeners.emit("telemetry", sample);
    return true;
  }

  addMetrics(frame: MetricsFrame): void {
    const sample = { at: this.#clock(), frame };
    this.#keep(this.#samples.metrics, sample, 0);
    this.#sampleListeners.emit("metrics", sample);
  }

  // The settings in force are kept whatever their age: the last frame
  // says them.
  addSettings(frame: SettingsFrame): void {
    this.#keep(this.#samples.settings, { at: this.#clock(), frame }, 1);
  }

  clearLines(): void {
    this.#lines = [];
    this.#clearListeners.emit();
  }

  jsonl(): string {
    const all: Stamped<LogFrame | Telemetry | MetricsFrame | SettingsFrame>[] = [...this.#lines, ...this.#samples.telemetry, ...this.#samples.metrics, ...this.#samples.settings];
    all.sort((a, b) => a.at - b.at);
    return all.map(({ at, frame }) => {
      const entry = { at, frame };
      return `${JSON.stringify(entry)}\n`;
    }).join("");
  }

  // Add the sample to its list and drop what has aged out of the window,
  // keeping at least `least` samples.
  #keep<Frame>(kept: Stamped<Frame>[], sample: Stamped<Frame>, least: number): void {
    kept.push(sample);
    const since = sample.at - RoverHistory.WINDOW_MS;
    while (kept.length > least && kept[0].at < since) kept.shift();
  }
}
