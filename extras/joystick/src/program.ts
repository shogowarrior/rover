/**
 * Running a block program: ProgramRunner runs one program at a time on a
 * Target, and RoverTarget is the Target that is the real rover.
 *
 * A program is an async function of one argument, api (see #api below), and
 * that is all it can reach. The Program tab's blocks compile to one
 * (blocks.ts); the tests write them by hand.
 *
 * A Target is what a program drives: the rover, or the simulator a preview
 * runs on (sim.ts). The Target interface below says what each must do.
 *
 * Nothing here touches Blockly or the DOM, and RoverTarget reaches the
 * Driver and the Link only through the two narrow interfaces it declares,
 * so this file also loads in Node. What it runs comes from mecanum.ts,
 * protocol.ts and support.ts alone, none of which needs a page; link.ts
 * gives it only a type, which the build erases.
 */

import { motionFor } from "./mecanum.ts";
import { FAR_CM, MODE_AUTONOMOUS, MOVE_FORWARD, REPEAT_MS, SPEED_MAX, STICK_SEND_MS } from "./protocol.ts";
import { Listeners, abortableWait, clamp } from "./support.ts";
import type { LinkState } from "./link.ts";
import type { Telemetry } from "./protocol.ts";

// Whether a program may start on a target now; brief, where given, says why
// not in a few words, for the Program tab's one-line console on a phone.
export interface TargetReady {
  ok: boolean;
  why: string;
  brief?: string;
}

// The kinds of Target the page registers (app.ts's targets), which the
// target switch and the Program tab name. A Target's kind stays a string:
// a registry may hold another, which the switch and the tab then name by
// its kind alone.
export type TargetKind = "rover" | "simulator";

// What a program drives: the rover, or the simulator. Every on...(fn)
// returns a function that unsubscribes fn.
export interface Target {
  // "rover" or "simulator".
  readonly kind: string;
  // Whether a program may start on it now, and if not, why not, in words
  // for the operator.
  ready(): TargetReady;
  // Drive this motion until it is changed or released: move is a motion
  // code from protocol.ts, speed 0..SPEED_MAX.
  hold(move: number, speed: number): void;
  // Stop what the program is driving, and nothing else.
  release(): void;
  // The "stop" block: stop, even a rover that is exploring.
  stop(): void;
  // The "start exploring" block.
  explore(): void;
  // The latest telemetry, with the rover's own keys (src/Protocol.cpp
  // writes them), or null; fresh is false once the source cannot be
  // trusted.
  telemetry(): { data: Telemetry | null; fresh: boolean };
  // fn(data) on each new frame: every 500 ms of the target's own time.
  onTelemetry(fn: (data: Telemetry) => void): () => void;
  // fn(reason) when the target can no longer be trusted to follow the
  // program.
  onLost(fn: (reason: string) => void): () => void;
  // Resolves after ms of the target's own time, and rejects when signal
  // aborts.
  sleep(ms: number, signal?: AbortSignal | null): Promise<void>;
}

// A program's only way out. Values a program passes may be strings or
// anything else a variable can hold, so they arrive unchecked.
export interface ProgramApi {
  drive(move: number, speedPercent: unknown, seconds: unknown): Promise<void>;
  driveUntil(move: number, speedPercent: unknown, condition: () => unknown): Promise<void>;
  stop(): Promise<void>;
  explore(): Promise<void>;
  wait(seconds: unknown): Promise<void>;
  distance(key: string): Promise<number>;
  clearBeyond(key: string, cm: unknown): Promise<boolean>;
  isExploring(): Promise<boolean>;
  log(text: unknown): Promise<void>;
  step(blockId: string): Promise<void>;
  tick(): Promise<void>;
}

export type Program = (api: ProgramApi) => Promise<unknown>;

export type RunState = "idle" | "running" | "stopping";

export type RunTone = "say" | "info" | "done" | "stopped" | "failed";

// How a run ended.
export interface RunEnd {
  outcome: "done" | "stopped" | "failed" | "refused";
  reason?: string | null;
  own?: boolean;
}

export interface RunStateDetail extends Partial<RunEnd> {
  kind: string;
}

export interface RunLogLine {
  text: string;
  tone: RunTone;
}

interface LastCommand {
  kind: "hold" | "stop" | "explore";
  next: Promise<void>;
  again: Promise<void> | null;
}

interface Run {
  target: Target;
  controller: AbortController;
  reason: string | null;
  own?: boolean;
  unsubscribe: (() => void) | null;
  frames: number;
  modeFrom: number;
  lastCommand: LastCommand | null;
}

/**
 * Runs one program at a time on a Target.
 *
 *   run(program, target)
 *       Runs program(api) on target. Returns a Promise of how it ended:
 *       {outcome: "done"}, {outcome: "stopped", reason} (aborted),
 *       {outcome: "failed", reason} (the program threw), or
 *       {outcome: "refused", reason} -- a program is already running, or the
 *       target is not ready -- in which case nothing ran.
 *   abort(reason, {own})
 *       Stops the running program: its pending wait ends at once, what it was
 *       driving is released, and every api call it makes from then on throws.
 *       Returns false when there was nothing to stop. own: the operator
 *       ended their own program (the Program tab's Stop program), which is
 *       logged as a plain "Stopped." ("info"), and how it ended carries own:
 *       true; any other stop is logged with its reason, as a warning.
 *   state        "idle", "running" or "stopping" (aborted, still unwinding).
 *   target       the Target a program is running on, or null.
 *   onState(fn)      fn(state, {kind, outcome, reason, own}) on each change.
 *   onLog(fn)        fn({text, tone}): tone "say" for the program's own
 *                    output, "info", "done", "stopped" or "failed".
 *   onHighlight(fn)  fn(blockId) as each statement starts; fn(null) when
 *                    nothing runs.
 *
 * Every wait goes through target.sleep(), never setTimeout: a preview then
 * keeps the simulator's time, at its playback speed, and pauses with it.
 *
 * A program's commands are paced (COMMAND_GAP_MS): one that comes too soon
 * after the last waits its turn, so no loop can flood the rover.
 */
export class ProgramRunner {
  // Bounds on what a program may ask for. The firmware caps each command at
  // 1.5 s whatever it asks; these keep a typo (a drive of 600 s, a speed of
  // 1000 %) from turning into something the operator did not mean. The
  // blocks' tooltips quote them (blocks.ts).
  static DRIVE_SECONDS_MAX = 60;
  static WAIT_SECONDS_MAX = 600;
  // "drive ... until" gives up after this much of the target's time, so a
  // condition that never comes true cannot drive forever. Its block's tooltip
  // says so.
  static UNTIL_MAX_MS = 30000;
  // How long a reading may take to arrive the first time. The rover reports
  // no distances until it has measured every bearing once after booting,
  // about 1.1 s, and then only in its next telemetry frame.
  static FIRST_READING_MS = 3000;
  // A command -- a drive starting, a stop, a start exploring -- starts at
  // least COMMAND_GAP_MS of the target's time after the one before it, and
  // the same stop or start exploring again at least REPEAT_GAP_MS after it:
  // no faster than the panel's own controls send (protocol.ts). Without this
  // a loop of stops put about 200 STOPs a second on the wire -- each one, on
  // the rover, a change of mode and a write of all four motors over I2C,
  // with nothing in the firmware to slow it -- and a loop of very short
  // drives a move and a STOP as often. One that comes sooner waits for its
  // turn rather than being dropped, so a preview keeps the rover's pace.
  // Releasing is never made to wait: it is how a drive stops.
  static COMMAND_GAP_MS = STICK_SEND_MS;
  static REPEAT_GAP_MS = REPEAT_MS;
  // After a command, a mode is read from this many frames on. The frame in
  // hand says the mode from before the command, and so may the next: on the
  // rover it can cross the command on its way. Without this, "start
  // exploring" then "rover is exploring" read false.
  static MODE_FRAMES = 2;

  // While one runs: {target, controller, reason, unsubscribe, frames (telemetry
  // frames seen), modeFrom (the frame a mode may be read from), lastCommand}.
  #run: Run | null = null;
  #state: RunState = "idle";
  #stateListeners = new Listeners<[state: RunState, detail: RunStateDetail]>();
  #logListeners = new Listeners<[line: RunLogLine]>();
  #highlightListeners = new Listeners<[blockId: string | null]>();

  get state(): RunState {
    return this.#state;
  }

  get target(): Target | null {
    return this.#run ? this.#run.target : null;
  }

  onState(fn: (state: RunState, detail: RunStateDetail) => void): () => void {
    return this.#stateListeners.add(fn);
  }

  onLog(fn: (line: RunLogLine) => void): () => void {
    return this.#logListeners.add(fn);
  }

  onHighlight(fn: (blockId: string | null) => void): () => void {
    return this.#highlightListeners.add(fn);
  }

  run(program: Program, target: Target): Promise<RunEnd> {
    if (typeof program !== "function") throw new TypeError("run() takes the program as an async function");
    if (this.#run) return Promise.resolve({ outcome: "refused", reason: "A program is already running." });
    // A rover that is not connected would take a program's moves the moment a
    // link opened, long after the operator pressed Run.
    const { ok, why } = target.ready();
    if (!ok) return Promise.resolve({ outcome: "refused", reason: why });

    const run: Run = { target, controller: new AbortController(), reason: null, unsubscribe: null, frames: 0, modeFrom: 0, lastCommand: null };
    this.#run = run;
    const listening = [
      target.onLost((reason) => this.#stop(run, reason)),
      // First, so a frame is counted before anything waiting on it looks.
      target.onTelemetry(() => {
        run.frames++;
      }),
    ];
    run.unsubscribe = () => listening.forEach((stop) => stop());
    this.#setState("running", { kind: target.kind });
    this.#log(`Started on the ${target.kind}.`, "info");
    return this.#execute(run, program);
  }

  abort(reason = "Stopped.", { own = false }: { own?: boolean } = {}): boolean {
    return this.#run ? this.#stop(this.#run, reason, own) : false;
  }

  /* --- one run --------------------------------------------------------- */

  async #execute(run: Run, program: Program): Promise<RunEnd> {
    const { signal } = run.controller;
    let end: RunEnd;
    try {
      await program(this.#api(run));
      // A program can finish in the same turn as an abort, its last statement
      // already run; it still counts as stopped.
      end = signal.aborted ? ProgramRunner.#stoppedEnd(run) : { outcome: "done" };
    } catch (err) {
      end = signal.aborted
        ? ProgramRunner.#stoppedEnd(run)
        : { outcome: "failed", reason: ProgramRunner.#describe(err) };
    }

    run.unsubscribe!();
    // Nothing should still be waiting, but if something is, it ends now.
    if (!signal.aborted) run.controller.abort(ProgramRunner.#stopped("The program has ended."));
    run.target.release();
    this.#highlight(null);
    this.#run = null;
    if (end.outcome === "done") this.#log("Done.", "done");
    else if (end.own) this.#log("Stopped.", "info");
    else if (end.outcome === "stopped") this.#log(`Stopped: ${end.reason}`, "stopped");
    else this.#log(`Error: ${end.reason}`, "failed");
    this.#setState("idle", { kind: run.target.kind, ...end });
    return end;
  }

  // How a stopped run ended: own only when the operator ended it.
  static #stoppedEnd(run: Run): RunEnd {
    return run.own ? { outcome: "stopped", reason: run.reason, own: true } : { outcome: "stopped", reason: run.reason };
  }

  #stop(run: Run, reason: string, own = false): boolean {
    if (run !== this.#run || run.controller.signal.aborted) return false;
    run.reason = reason;
    run.own = own;
    // The pending wait rejects, and so does every api call from here on...
    run.controller.abort(ProgramRunner.#stopped(reason));
    // ...and what the program drives stops now, not when it has unwound.
    run.target.release();
    this.#highlight(null);
    this.#setState("stopping", { kind: run.target.kind, reason });
    return true;
  }

  /* --- what a program can do ------------------------------------------- */

  // The program's only way out. Each call checks first that the run has not
  // been stopped, so a stopped program cannot drive again on its way out.
  #api(run: Run): Readonly<ProgramApi> {
    const { target } = run;
    const { signal } = run.controller;
    const live = () => {
      if (signal.aborted) throw signal.reason;
    };

    const api: ProgramApi = {
      // Drive a motion for a time, then stop: "drive X for N s" means move,
      // then stop, so a stack of drives stops between them.
      drive: async (move, speedPercent, seconds) => {
        live();
        ProgramRunner.#checkMotion(move);
        const speed = ProgramRunner.#speed(speedPercent);
        const ms = ProgramRunner.#seconds(seconds, ProgramRunner.DRIVE_SECONDS_MAX, "drive") * 1000;
        if (ms === 0) return;
        await this.#takeTurn(run, "hold");
        target.hold(move, speed);
        try {
          await this.#sleep(run, ms);
        } finally {
          target.release();
        }
      },

      // Drive until condition() comes true, checking it on each new reading,
      // for UNTIL_MAX_MS of the target's time at most. A condition already
      // true does not move at all.
      driveUntil: async (move, speedPercent, condition) => {
        live();
        ProgramRunner.#checkMotion(move);
        const speed = ProgramRunner.#speed(speedPercent);
        if (typeof condition !== "function") throw new TypeError("drive until needs a condition");
        if (await condition()) return;
        await this.#takeTurn(run, "hold");
        target.hold(move, speed);
        try {
          const met = await this.#until(run, condition, ProgramRunner.UNTIL_MAX_MS);
          if (!met) {
            this.#log(`Gave up after ${ProgramRunner.UNTIL_MAX_MS / 1000} s: the condition never came true.`, "info");
          }
        } finally {
          target.release();
        }
      },

      // The author asked the rover to stop, so it does, even one exploring
      // after "start exploring". The program carries on.
      stop: async () => {
        live();
        await this.#takeTurn(run, "stop");
        target.stop();
      },

      explore: async () => {
        live();
        await this.#takeTurn(run, "explore");
        target.explore();
      },

      wait: async (seconds) => {
        live();
        await this.#sleep(run, ProgramRunner.#seconds(seconds, ProgramRunner.WAIT_SECONDS_MAX, "wait") * 1000);
      },

      // A distance in cm, as telemetry reports it: FAR_CM (999) means no echo.
      distance: async (key) => {
        live();
        if (typeof key !== "string" || !/^distance[A-Z]\w*$/.test(key)) {
          throw new RangeError(`there is no distance called ${key}`);
        }
        return this.#reading(run, `a ${key} reading`, (data) => {
          const cm = (data as Record<string, unknown>)[key];
          return typeof cm === "number" && Number.isFinite(cm) ? cm : undefined;
        });
      },

      // A measured echo farther than cm. No echo is not clear: a dead or
      // unplugged sensor reads the same as open space, and an absent echo
      // alone must never justify motion (AGENTS.md, "Sensor sentinels").
      clearBeyond: async (key, cm) => {
        const limit = ProgramRunner.#number(cm, "clear beyond");
        const reading = await api.distance(key);
        return reading < FAR_CM && reading > limit;
      },

      // The mode as the target has reported it since the program's last
      // command (MODE_FRAMES), which on the rover takes up to a second.
      isExploring: async () => {
        live();
        const mode = await this.#reading(run, "its mode", (data) =>
          typeof data.mode === "string" ? data.mode : undefined, run.modeFrom);
        return mode === MODE_AUTONOMOUS;
      },

      log: async (text) => {
        live();
        this.#log(ProgramRunner.#text(text), "say");
      },

      // Before each statement (STATEMENT_PREFIX in blocks.ts).
      step: async (blockId) => {
        live();
        this.#highlight(blockId);
      },

      // Every loop iteration (INFINITE_LOOP_TRAP in blocks.ts) yields a
      // macrotask, so a loop with no wait in it can neither freeze the page
      // nor outlive Stop.
      tick: async () => {
        live();
        await this.#sleep(run, 0);
      },
    };
    return Object.freeze(api);
  }

  /* --- waiting --------------------------------------------------------- */

  // ms of the target's time. It rejects the moment the run is stopped, even
  // if the target's own sleep were slow to notice the signal.
  #sleep(run: Run, ms: number): Promise<void> {
    const { signal } = run.controller;
    if (signal.aborted) return Promise.reject(signal.reason);
    return this.#unlessStopped(run, run.target.sleep(ms, signal));
  }

  // promise, unless the run is stopped first: then it rejects at once, with
  // the reason.
  #unlessStopped<T>(run: Run, promise: Promise<T>): Promise<T> {
    const { signal } = run.controller;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      const settle = <V>(finish: (value: V) => void, value: V) => {
        signal.removeEventListener("abort", onAbort);
        finish(value);
      };
      promise.then((value) => settle(resolve, value), (err) => settle(reject, signal.aborted ? signal.reason : err));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  // Wait for a command's turn (COMMAND_GAP_MS), then take it. kind is "hold"
  // (a drive starting), "stop" or "explore".
  async #takeTurn(run: Run, kind: LastCommand["kind"]): Promise<void> {
    const last = run.lastCommand;
    if (last) await this.#unlessStopped(run, kind !== "hold" && kind === last.kind ? last.again! : last.next);
    const { signal } = run.controller;
    if (signal.aborted) throw signal.reason;
    // Each resolves once its time has passed, or early when the run stops.
    const after = (ms: number) => run.target.sleep(ms, signal).catch(() => {});
    run.lastCommand = {
      kind,
      next: after(ProgramRunner.COMMAND_GAP_MS),
      again: kind === "hold" ? null : after(ProgramRunner.REPEAT_GAP_MS),
    };
    // Every command can change the mode the target reports, a drive included:
    // any command takes the rover out of exploring.
    run.modeFrom = run.frames + ProgramRunner.MODE_FRAMES;
  }

  // Resolves true once condition() comes true, checked on each telemetry
  // frame, or false after maxMs of the target's time; rejects if the run is
  // stopped or the condition throws. One check at a time: a frame that
  // arrives while one is still running is skipped.
  #until(run: Run, condition: () => unknown, maxMs: number): Promise<boolean> {
    const { target } = run;
    const { signal } = run.controller;
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<boolean>((resolve, reject) => {
      const cap = new AbortController(); // ends the cap's sleep when done early
      let unsubscribe = () => {};
      let checking = false;
      let settled = false;
      const settle = <V>(finish: (value: V) => void, value: V) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        cap.abort();
        signal.removeEventListener("abort", onAbort);
        finish(value);
      };
      const onAbort = () => settle(reject, signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });

      unsubscribe = target.onTelemetry(() => {
        if (checking || settled) return;
        checking = true;
        Promise.resolve().then(condition).then(
          (met) => {
            checking = false;
            if (met) settle(resolve, true);
          },
          (err) => {
            checking = false;
            settle(reject, signal.aborted ? signal.reason : err);
          },
        );
      });
      target.sleep(maxMs, cap.signal).then(() => settle(resolve, false), () => {});
    });
  }

  // A value read from the target's latest telemetry by read(data), which
  // returns undefined when a frame does not carry it. A program never acts
  // on stale readings: if the target says its telemetry can no longer be
  // trusted, the program is stopped, with the reason. A reading not reported
  // yet -- or not since frame fromFrame of this run -- is waited for, frame by
  // frame, for FIRST_READING_MS at most.
  async #reading<T>(run: Run, what: string, read: (data: Telemetry) => T | undefined, fromFrame = 0): Promise<T> {
    const latest = () => {
      const { data, fresh } = run.target.telemetry();
      if (!fresh) {
        this.#stop(run, `the ${run.target.kind}'s readings are out of date, and a program never acts on old readings.`);
        throw run.controller.signal.reason;
      }
      return data && run.frames >= fromFrame ? read(data) : undefined;
    };
    let value = latest();
    if (value !== undefined) return value;
    const arrived = await this.#until(run, () => (value = latest()) !== undefined, ProgramRunner.FIRST_READING_MS);
    if (!arrived) throw new Error(`the ${run.target.kind} has not sent ${what} yet.`);
    return value as T;
  }

  /* --- events ---------------------------------------------------------- */

  #setState(state: RunState, detail: RunStateDetail): void {
    this.#state = state;
    this.#stateListeners.emit(state, detail);
  }

  #log(text: string, tone: RunTone): void {
    this.#logListeners.emit({ text, tone });
  }

  #highlight(blockId: string | null): void {
    this.#highlightListeners.emit(blockId);
  }

  /* --- checking what a program passes ---------------------------------- */

  // A number, or a string that is one (a variable may hold either). Anything
  // else stops the program with a message, rather than driving at NaN.
  static #number(value: unknown, what: string): number {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (typeof n !== "number" || !Number.isFinite(n)) {
      throw new TypeError(`${what} needs a number, not ${ProgramRunner.#text(value) || "nothing"}`);
    }
    return n;
  }

  // 0..100 % of SPEED_MAX. The firmware clamps further, to its own limit.
  static #speed(percent: unknown): number {
    const n = clamp(ProgramRunner.#number(percent, "speed"), 0, 100);
    return Math.round((n * SPEED_MAX) / 100);
  }

  static #seconds(seconds: unknown, max: number, what: string): number {
    return clamp(ProgramRunner.#number(seconds, what), 0, max);
  }

  static #checkMotion(move: number): void {
    if (!motionFor(move)) throw new RangeError(`${ProgramRunner.#text(move)} is not a motion`);
  }

  static #text(value: unknown): string {
    const text = typeof value === "number" && !Number.isInteger(value) ? String(Math.round(value * 1000) / 1000) : String(value);
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  }

  static #describe(err: unknown): string {
    const message = err ? (err as { message?: unknown }).message : undefined;
    return typeof message === "string" ? message : String(err);
  }

  static #stopped(reason: string): Error {
    const err = new Error(reason);
    err.name = "ProgramStopped";
    return err;
  }
}

/**
 * The real rover as a Target, over the panel's Driver and Link.
 *
 *   new RoverTarget(driver, link)
 *
 * hold() and release() are driver.program() and driver.endProgram(): a held
 * motion is re-sent every REPEAT_MS, each frame asking MOVE_DURATION_MS, like
 * any held control, so the firmware's 1.5 s cap is still the deadman if this
 * page dies. endProgram() sends STOP only if the program was what the panel
 * was driving, so an exploring rover is left alone.
 *
 * The rover is lost to a program on every stand-down of the Driver (blur, a
 * hidden page, pagehide, the link lost, stale or disconnected, Stop,
 * Autonomous) and on any manual drive press: the operator's hands win, and
 * the program does not take the rover back after them.
 */
// What RoverTarget needs of the panel's Driver and Link, and no more.
export interface RoverTargetDriver {
  program(move: number, speed: number): void;
  endProgram(): void;
  stopRover(options: { byProgram?: boolean }): void;
  resumeAutonomous(options: { byProgram?: boolean }): void;
  onStandDown(fn: (reason: string) => void): unknown;
  onManualInput(fn: () => void): unknown;
}

export interface RoverTargetLink {
  readonly state: LinkState | null;
  onTelemetry(fn: (data: Telemetry) => void): unknown;
  onState(fn: (state: LinkState) => void): unknown;
}

export class RoverTarget implements Target {
  // The Driver's stand-down reasons, as the console says them. A reason
  // reaches RoverTarget as a string (RoverTargetDriver), and one not named
  // here ("target" and "tab", which never meet a program running on the
  // rover) is said in words of its own.
  static LOST: Readonly<Partial<Record<string, string>>> = Object.freeze({
    blur: "the panel's window lost focus.",
    hidden: "the page was hidden.",
    pagehide: "the page was closed.",
    disconnect: "the panel disconnected from the rover.",
    linkLost: "the link to the rover was lost.",
    stale: "telemetry stopped arriving.",
    stop: "Stop was pressed.",
    autonomous: "Autonomous was pressed.",
    checks: "the rover's checks were started.",
  });

  static NOT_READY: Readonly<Record<Exclude<LinkState, "up">, string>> = Object.freeze({
    down: "Connect to the rover to run a program on it.",
    connecting: "Waiting for the rover to answer.",
    stale: "The rover has stopped sending telemetry.",
  });

  // The same in a few words, for the console's one line: whole, a phone
  // cut "Connect to the rover..." to "Connect t..." beside its Connect
  // button (the review's phones 0). Run's title keeps the whole reason.
  static NOT_READY_BRIEF: Readonly<Record<Exclude<LinkState, "up">, string>> = Object.freeze({
    down: "Not connected.",
    connecting: "Connecting…",
    stale: "No telemetry.",
  });

  #driver: RoverTargetDriver;
  #link: RoverTargetLink;
  #latest: Telemetry | null = null; // the last telemetry object, while its link lasts
  #telemetryListeners = new Listeners<[data: Telemetry]>();
  #lostListeners = new Listeners<[reason: string]>();

  constructor(driver: RoverTargetDriver, link: RoverTargetLink) {
    this.#driver = driver;
    this.#link = link;

    link.onTelemetry((data) => {
      this.#latest = data;
      this.#telemetryListeners.emit(data);
    });
    // Readings belong to the link they came over.
    link.onState((state) => {
      if (state === "down") this.#latest = null;
    });

    driver.onStandDown((reason) => {
      this.#lostListeners.emit(RoverTarget.LOST[reason] ?? `the panel stood down (${reason}).`);
    });
    // Stop and Autonomous raise this just before their own stand-down, whose
    // reason says more. Waiting one microtask lets that reason be the one the
    // console shows; the Driver has already given the operator's input the
    // rover either way.
    driver.onManualInput(() => {
      Promise.resolve().then(() => this.#lostListeners.emit("the rover was driven by hand."));
    });
  }

  get kind(): "rover" {
    return "rover";
  }

  ready(): TargetReady {
    const state = this.#link.state;
    if (state === "up") return { ok: true, why: "" };
    // A Link that has not yet said a state (null) is not connected either.
    if (state === null) return { ok: false, why: "The rover is not connected.", brief: "Not connected." };
    return { ok: false, why: RoverTarget.NOT_READY[state], brief: RoverTarget.NOT_READY_BRIEF[state] };
  }

  hold(move: number, speed: number): void {
    this.#driver.program(move, speed);
  }

  release(): void {
    this.#driver.endProgram();
  }

  // The program's own stop and explore are not the operator taking over: the
  // Driver raises no event for them, so they neither stop the program that
  // asked for them nor answer anything waiting for a press.
  stop(): void {
    this.#driver.stopRover({ byProgram: true });
  }

  explore(): void {
    this.#driver.resumeAutonomous({ byProgram: true });
  }

  telemetry(): { data: Telemetry | null; fresh: boolean } {
    return { data: this.#latest, fresh: this.#link.state === "up" };
  }

  onTelemetry(fn: (data: Telemetry) => void): () => void {
    return this.#telemetryListeners.add(fn);
  }

  onLost(fn: (reason: string) => void): () => void {
    return this.#lostListeners.add(fn);
  }

  // Real time.
  sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
    return abortableWait(signal, (done) => setTimeout(done, ms), (timer) => clearTimeout(timer));
  }
}
