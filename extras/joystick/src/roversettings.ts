/**
 * The rover's settings (src/Settings.h), in the Options popover's Rover
 * section: where manual mode points the sonar (Sweep, Front or Aim, and
 * the aim's angle), whether the pad drives, the controllers' priority,
 * and whether every boot runs the checks that turn no wheel; and Run
 * checks (checks.ts), whose wheels do turn.
 *
 * It shows what the rover reports in its settings frame and nothing else,
 * as the scheme toggle shows telemetry's scheme (scheme.ts): a press sends
 * the change and marks it pending (data-pending) until a frame reports it,
 * or CONFIRM_MS passes (the rover ignores a value it does not know, and
 * then sends no frame). A press on what the rover reports already sends
 * nothing. A change is configuration, never a command: it goes straight
 * over the Link, takes no control and stops nothing, so it may go while
 * the rover explores, or while another controller drives.
 *
 * The priority is the one exception: while a change of it is pending, its
 * rows show the order asked for, dashed, because its arrows move a row
 * from the order a second press goes on from. Rows that showed the
 * reported order meanwhile named one controller and moved another, or
 * undid the first press.
 *
 * Nothing is sent, and the section is off, saying why in its status line
 * and in each control's title, with no live link, before the rover's
 * first settings frame over it (firmware from before settings reads one as
 * a STOP that takes control, and sends none), and on the simulator target,
 * where nothing but Stop goes to the rover. The settings belong to the
 * link they came over: a link that goes takes them with it.
 *
 * The aim goes out as the slider or the scan fan (scan.ts) moves, at most
 * every AIM_SEND_MS, the latest always last, each time with the sonar set
 * to Aim: aiming is asking it to aim. The slider runs from the rover's
 * left at its left end to its right at its right end: its value is the
 * aim's negative, since the aim is positive to the left. While an aim
 * waits for its send, the slider stays where the thumb put it and its
 * words say that aim, marked pending: the rover's reply to an earlier
 * send, written back into it, snapped it back under the thumb about every
 * AIM_SEND_MS.
 *
 *   new RoverSettings({ link, checks, ui })
 *     link    the Link: its state, and send(obj);
 *     checks  the Checks, for Run checks;
 *     ui      the section's elements, by name: section, sonar, aimRow,
 *             aim (a range input), aimOut, pad, padState, priority (an
 *             empty <ol>), bootChecks, runChecks and status. sonar, pad
 *             and bootChecks are empty segmented controls, built here.
 *
 *   show(frame)       a settings frame (Link.onSettings).
 *   telemetry(data)   a telemetry frame: the pad's state.
 *   linkState(state)  the link's state, on every change.
 *   target(kind)      the page's target: "rover" or "simulator".
 *   aimAt(deg)        aim the sonar there, deg positive left, rounded and
 *                     clamped to AIM_MAX_DEG either side: true when it
 *                     goes, now or with the next send.
 *   whyOff()          why the section is off now, or "".
 *   settings          what the rover last reported, or null.
 *   onChange(fn)      fn() whenever whyOff() may have changed.
 */

import type { Checks } from "./checks.ts";
import type { Link, LinkState } from "./link.ts";
import { AIM_MAX_DEG, SONAR_MODES, TELEMETRY_MS } from "./protocol.ts";
import type { PadState, SettingsFrame, Source, Telemetry } from "./protocol.ts";
import { Listeners, clamp, dom, labelSegment, pressSegment, reportFault, segment } from "./support.ts";
import type { Timer } from "./support.ts";

// The controllers the priority ranks (the sources that can drive).
export type Controller = Exclude<Source, "ROVER">;

// Every setting the section shows, as the rover reports them.
export interface ShownSettings {
  sonar: string;
  aim: number;
  pad: string;
  priority: Controller[];
  checksAtBoot: boolean;
}

// The page's elements the section keeps (the header says each).
export interface RoverSettingsElements {
  section: HTMLElement;
  sonar: HTMLElement;
  aimRow: HTMLElement;
  aim: HTMLInputElement;
  aimOut: HTMLElement;
  pad: HTMLElement;
  padState: HTMLElement;
  priority: HTMLElement;
  bootChecks: HTMLElement;
  runChecks: HTMLButtonElement;
  status: HTMLElement;
}

export interface RoverSettingsOptions {
  link: Link;
  checks: Checks;
  ui: RoverSettingsElements;
}

// One choice of a segmented control.
interface SegmentOption<V> {
  readonly value: V;
  readonly word: string;
  readonly hint: string;
}

type Field = keyof ShownSettings;
type SegmentField = "sonar" | "pad" | "checksAtBoot";

// A change asked of the rover and not yet reported.
interface Pending<V> {
  value: V;
  timer: Timer;
}

type SegmentButtons = Map<string | boolean, HTMLButtonElement>;

export class RoverSettings {
  static CONFIRM_MS = 3 * TELEMETRY_MS;
  static AIM_SEND_MS = 100;

  static SONAR: readonly SegmentOption<string>[] = Object.freeze([
    Object.freeze({ value: SONAR_MODES[0], word: "Sweep", hint: "Sweep: in manual mode the sonar keeps sweeping its five bearings." }),
    Object.freeze({ value: SONAR_MODES[1], word: "Front", hint: "Front: in manual mode the sonar looks straight ahead, and reads it more often." }),
    Object.freeze({ value: SONAR_MODES[2], word: "Aim", hint: "Aim: in manual mode the sonar holds the angle you set, here or by dragging on the scan." }),
  ]);
  static PAD: readonly SegmentOption<string>[] = Object.freeze([
    Object.freeze({ value: "ON", word: "On", hint: "Pad on: the PS3 pad drives the rover, by the priority below." }),
    Object.freeze({ value: "OFF", word: "Off", hint: "Pad off: the pad does not drive; its Cross still stops the rover." }),
  ]);
  static BOOT_CHECKS: readonly SegmentOption<boolean>[] = Object.freeze([
    Object.freeze({ value: true, word: "On", hint: "Checks at boot on: every boot checks the motor shield and the sonar. No wheel turns." }),
    Object.freeze({ value: false, word: "Off", hint: "Checks at boot off: the rover boots without them." }),
  ]);
  // The controllers as the section names them.
  static NAMES: Readonly<Record<Controller, string>> = Object.freeze({ USB: "USB", PAD: "Pad", WIFI: "WiFi" });
  static ABOUT: Readonly<Record<Controller, string>> = Object.freeze({
    USB: "the serial console, over USB",
    PAD: "the PS3 pad",
    WIFI: "this panel, and any other WiFi client",
  });
  // The pad, as telemetry reports it under "pad", which may name a state
  // these do not: that says nothing.
  static PAD_SAYS: Readonly<Partial<Record<string, string>>> = Object.freeze({
    CONNECTED: "Connected.",
    WAITING: "Waiting for the pad to connect.",
    OFF: "Off: it does not drive; Cross still stops.",
  } satisfies Record<PadState, string>);
  // A build without a pad, whose telemetry has no "pad".
  static PAD_ABSENT = "This build has no pad.";

  static WHY_OFF = Object.freeze({
    simulator: "The simulator is the target: these are the rover's settings. Switch to Rover to change them.",
    down: "Connect to the rover to see and change its settings.",
    connecting: "Waiting for the rover to answer.",
    stale: "The rover has stopped sending telemetry.",
    unreported: "Waiting for the rover's settings.",
    tooOld: "This rover's firmware has no settings to change from here: flash it over USB once.",
  });

  static CHECKS_TITLE = "Run checks: the sonar at five bearings, each wheel alone, then four short moves. On the stand: it asks first.";

  #link: Link;
  #checks: Checks;
  #ui: RoverSettingsElements;
  #segments: Record<SegmentField, SegmentButtons>; // field -> Map of value -> its segment
  #rows: Array<{ li: HTMLLIElement; name: HTMLSpanElement; up: HTMLButtonElement; down: HTMLButtonElement }> = []; // the priority's three rows
  #reported: ShownSettings | null = null; // the settings frame's settings, or null
  #heard = false; // telemetry has come over this link
  #pad: string | null | undefined = null; // telemetry's "pad", or undefined when a frame had none
  #target = "rover";
  #state: LinkState | null = null; // the link's
  #pending: { [F in Field]?: Pending<ShownSettings[F]> } = {}; // field -> { value, timer }
  #aimWanted: number | null = null; // the aim to send next, or null
  #aimTimer: Timer | undefined = undefined;
  #aimSentAt = -Infinity;
  #listeners = new Listeners();

  constructor({ link, checks, ui }: RoverSettingsOptions) {
    this.#link = link;
    this.#checks = checks;
    this.#ui = ui;
    this.#state = link.state;

    this.#segments = {
      sonar: this.#build(ui.sonar, RoverSettings.SONAR, (mode) => this.#setSonar(mode)),
      pad: this.#build(ui.pad, RoverSettings.PAD, (on) => this.#setPad(on)),
      checksAtBoot: this.#build(ui.bootChecks, RoverSettings.BOOT_CHECKS, (on) => this.#setChecksAtBoot(on)),
    };

    for (let rank = 0; rank < 3; rank++) {
      const li = dom.html("li", {}, ui.priority);
      dom.html("span", { class: "rank", "aria-hidden": "true" }, li, String(rank + 1));
      const name = dom.html("span", { class: "who" }, li, "—");
      const up = RoverSettings.#arrow(li, "up", "M4 10l4-4 4 4");
      const down = RoverSettings.#arrow(li, "down", "M4 6l4 4 4-4");
      up.addEventListener("click", () => this.#move(rank, -1));
      down.addEventListener("click", () => this.#move(rank, 1));
      this.#rows.push({ li, name, up, down });
    }

    ui.aim.setAttribute("min", String(-AIM_MAX_DEG));
    ui.aim.setAttribute("max", String(AIM_MAX_DEG));
    ui.aim.addEventListener("input", () => this.aimAt(-Number(ui.aim.value)));
    ui.runChecks.addEventListener("click", () => this.#checks.run().catch(reportFault));
    checks.onChange(() => this.#render());
    this.#render();
  }

  get settings(): ShownSettings | null {
    return this.#reported && { ...this.#reported, priority: [...this.#reported.priority] };
  }

  onChange(fn: () => void): () => void {
    return this.#listeners.add(fn);
  }

  whyOff(): string {
    const why = RoverSettings.WHY_OFF;
    if (this.#target === "simulator") return why.simulator;
    if (this.#state !== "up") return why[this.#state ?? "down"] || why.down;
    if (this.#reported === null) return this.#heard ? why.tooOld : why.unreported;
    return "";
  }

  // Only a frame that holds every setting the section shows is taken: a
  // part of one would leave the rest showing nothing.
  show(frame: SettingsFrame): void {
    const values = frame.settings;
    const order = Array.isArray(values.priority) ? values.priority.filter((name): name is Controller => name in RoverSettings.NAMES) : [];
    if (typeof values.sonar !== "string" || typeof values.aim !== "number" || typeof values.pad !== "string" ||
        typeof values.checksAtBoot !== "boolean" || new Set(order).size !== 3) return;
    const before = this.whyOff();
    this.#reported = { sonar: values.sonar, aim: values.aim, pad: values.pad, priority: order, checksAtBoot: values.checksAtBoot };
    for (const field of Object.keys(this.#pending) as Field[]) {
      const pending = this.#pending[field];
      if (pending && RoverSettings.#same(pending.value, this.#reported[field])) this.#settle(field);
    }
    this.#render();
    if (this.whyOff() !== before) this.#listeners.emit();
  }

  telemetry(data: Telemetry): void {
    const before = this.whyOff();
    this.#heard = true;
    const pad = typeof data.pad === "string" ? data.pad : undefined;
    if (pad === this.#pad && this.whyOff() === before) return;
    this.#pad = pad;
    this.#render();
    if (this.whyOff() !== before) this.#listeners.emit();
  }

  // A link that goes, or a new one, takes the settings with it; a stale
  // one keeps them shown, but nothing is offered: no frame would come to
  // settle a press.
  linkState(state: LinkState): void {
    this.#state = state;
    if (state !== "up") this.#settleAll();
    if (state === "down" || state === "connecting") {
      this.#reported = null;
      this.#heard = false;
      this.#pad = null;
    }
    this.#render();
    this.#listeners.emit();
  }

  target(kind: string): void {
    this.#target = kind;
    if (kind !== "rover") this.#settleAll();
    this.#render();
    this.#listeners.emit();
  }

  aimAt(deg: number): boolean {
    if (this.whyOff() || !Number.isFinite(deg)) return false;
    this.#aimWanted = Math.round(clamp(deg, -AIM_MAX_DEG, AIM_MAX_DEG));
    if (this.#aimTimer === undefined) {
      const wait = RoverSettings.AIM_SEND_MS - (performance.now() - this.#aimSentAt);
      if (wait <= 0) {
        this.#sendAim();
        return true;
      }
      this.#aimTimer = setTimeout(() => this.#sendAim(), wait);
    }
    // The next send takes the latest; meanwhile the aim's words say it.
    this.#render();
    return true;
  }

  /* --- the changes ------------------------------------------------------- */

  // Each sends what it changes and nothing else, in a settings message of
  // its own (tools/check_protocol.py checks each one's fields).
  #setSonar(mode: string): void {
    if (!this.#offers("sonar", mode)) return;
    if (this.#link.send({ settings: { sonar: mode } })) this.#asked("sonar", mode);
  }

  #setPad(on: string): void {
    if (!this.#offers("pad", on)) return;
    if (this.#link.send({ settings: { pad: on } })) this.#asked("pad", on);
  }

  #setChecksAtBoot(on: boolean): void {
    if (!this.#offers("checksAtBoot", on)) return;
    if (this.#link.send({ settings: { checksAtBoot: on } })) this.#asked("checksAtBoot", on);
  }

  // The whole list, the row at `rank` moved by `step`: from the order last
  // asked for while one is pending, as a second press of the scheme goes
  // on from the first, and as the rows show it then (#render).
  #move(rank: number, step: number): void {
    const from = this.#pending.priority ? this.#pending.priority.value : this.#reported && this.#reported.priority;
    if (this.whyOff() || !from || rank + step < 0 || rank + step >= from.length) return;
    const priority = [...from];
    [priority[rank], priority[rank + step]] = [priority[rank + step], priority[rank]];
    if (this.#link.send({ settings: { priority } })) this.#asked("priority", priority);
  }

  // It renders whether it sends or not: the slider, left alone while the
  // aim waited, then shows the aim now pending, or the rover's.
  #sendAim(): void {
    this.#aimTimer = undefined;
    const aim = this.#aimWanted;
    this.#aimWanted = null;
    if (aim === null || this.whyOff()) return;
    const reported = this.#reported!;
    const asks = this.#pending.aim || this.#pending.sonar || reported.sonar !== "AIM" || reported.aim !== aim;
    if (!asks || !this.#link.send({ settings: { sonar: "AIM", aim } })) {
      this.#render();
      return;
    }
    this.#aimSentAt = performance.now();
    // The aim first: each renders, and with no aim pending yet the slider
    // took the rover's aim, under the thumb.
    this.#asked("aim", aim);
    this.#asked("sonar", "AIM");
  }

  // Whether a press of `value` asks for anything: not while the section is
  // off, nor for what is pending already or, with nothing pending, what
  // the rover reports.
  #offers<F extends Field>(field: F, value: ShownSettings[F]): boolean {
    if (this.whyOff()) return false;
    const pending = this.#pending[field];
    return !RoverSettings.#same(value, pending ? pending.value : this.#reported![field]);
  }

  #asked<F extends Field>(field: F, value: ShownSettings[F]): void {
    const pending = this.#pending[field];
    if (pending) clearTimeout(pending.timer);
    // Assigned through Object.assign: TypeScript cannot match a generic
    // field to its own value type in a plain indexed write.
    Object.assign(this.#pending, {
      [field]: {
        value,
        timer: setTimeout(() => {
          this.#settle(field);
          this.#render();
        }, RoverSettings.CONFIRM_MS),
      },
    });
    this.#render();
  }

  #settle(field: Field): void {
    const pending = this.#pending[field];
    if (!pending) return;
    clearTimeout(pending.timer);
    delete this.#pending[field];
  }

  #settleAll(): void {
    for (const field of Object.keys(this.#pending) as Field[]) this.#settle(field);
    clearTimeout(this.#aimTimer);
    this.#aimTimer = undefined;
    this.#aimWanted = null;
  }

  static #same(a: unknown, b: unknown): boolean {
    return Array.isArray(a) ? Array.isArray(b) && a.join() === b.join() : a === b;
  }

  /* --- what the section shows ------------------------------------------- */

  #build<V extends string | boolean>(container: HTMLElement, options: readonly SegmentOption<V>[], pick: (value: V) => void): Map<V, HTMLButtonElement> {
    const buttons = new Map<V, HTMLButtonElement>();
    for (const option of options) {
      const button = labelSegment(segment(container, () => pick(option.value)), { word: option.word, hint: option.hint });
      button.dataset.value = String(option.value);
      buttons.set(option.value, button);
    }
    return buttons;
  }

  static #arrow(li: HTMLElement, which: "up" | "down", path: string): HTMLButtonElement {
    const button = dom.html("button", { type: "button", class: which }, li);
    const icon = dom.svg("svg", { class: "icon", viewBox: "0 0 16 16", "aria-hidden": "true" }, button);
    dom.svg("path", { d: path }, icon);
    return button;
  }

  #render(): void {
    const ui = this.#ui;
    const why = this.whyOff();
    const off = why !== "";
    const reported = this.#reported;
    const shown = this.#state === "stale" && this.#target === "rover" ? reported : off ? null : reported;
    ui.section.dataset.state = off ? (shown ? "stale" : "off") : "on";

    for (const [field, buttons] of Object.entries(this.#segments) as [SegmentField, SegmentButtons][]) {
      const pending = this.#pending[field];
      pressSegment(buttons, shown ? shown[field] : null);
      for (const [value, button] of buttons) {
        button.disabled = off;
        const options: readonly SegmentOption<string | boolean>[] =
          field === "sonar" ? RoverSettings.SONAR : field === "pad" ? RoverSettings.PAD : RoverSettings.BOOT_CHECKS;
        const hint = options.find((option) => option.value === value)!.hint;
        const asked = pending && RoverSettings.#same(pending.value, value) ? " Asked of the rover: shown once it reports it." : "";
        button.title = off ? `${hint} ${why}` : `${hint}${asked}`;
        if (asked) button.dataset.pending = "yes";
        else delete button.dataset.pending;
      }
    }

    // The aim, while the sonar aims or is asked to: the slider where the
    // rover reports it, or where it was asked to go while that is pending,
    // marked so. While an aim waits to go, the slider is left where the
    // thumb has it, and its words say that aim.
    const aimPending = this.#pending.aim;
    const waiting = this.#aimWanted !== null || this.#aimTimer !== undefined;
    const aiming = shown !== null && (shown.sonar === "AIM" || (this.#pending.sonar && this.#pending.sonar.value === "AIM"));
    ui.aimRow.hidden = !aiming;
    const aim = this.#aimWanted !== null ? this.#aimWanted : aimPending ? aimPending.value : shown ? shown.aim : 0;
    if (!aimPending && !waiting) ui.aim.value = String(-aim);
    ui.aim.disabled = off;
    ui.aim.setAttribute("aria-valuetext", RoverSettings.aimWords(aim));
    ui.aim.title = off ? `The sonar's aim. ${why}` : "The sonar's aim in manual mode: left to right. Dragging on the scan aims it too.";
    ui.aimOut.textContent = RoverSettings.aimWords(aim);
    if (aimPending || waiting) ui.aimRow.dataset.pending = "yes";
    else delete ui.aimRow.dataset.pending;

    ui.padState.textContent = this.#pad === undefined
      ? RoverSettings.PAD_ABSENT
      : this.#pad === null ? "" : RoverSettings.PAD_SAYS[this.#pad] ?? "";

    // The order asked for while it is pending, dashed: an arrow moves a row
    // from that order (#move), so it names what it moves.
    const asked = this.#pending.priority;
    const order = asked ? asked.value : shown ? shown.priority : [];
    this.#rows.forEach(({ li, name, up, down }, rank) => {
      const who = order[rank];
      name.textContent = who ? RoverSettings.NAMES[who] : "—";
      li.title = who ? `${rank + 1}: ${RoverSettings.NAMES[who]}, ${RoverSettings.ABOUT[who]}` : "";
      up.disabled = off || !who || rank === 0;
      down.disabled = off || !who || rank === order.length - 1;
      const named = who ? RoverSettings.NAMES[who] : "this controller";
      up.setAttribute("aria-label", `Move ${named} up`);
      down.setAttribute("aria-label", `Move ${named} down`);
      up.title = off ? `Move up. ${why}` : rank === 0 ? `${named} is first already.` : `Move ${named} up: it takes control over ${RoverSettings.NAMES[order[rank - 1]]} while both drive.`;
      down.title = off ? `Move down. ${why}` : rank === order.length - 1 ? `${named} is last already.` : `Move ${named} down: ${RoverSettings.NAMES[order[rank + 1]]} takes control over it while both drive.`;
    });
    if (asked) {
      ui.priority.dataset.pending = "yes";
      ui.priority.title = `Asked of the rover: ${asked.value.map((who) => RoverSettings.NAMES[who]).join(", ")}. Dashed until it reports it.`;
    } else {
      delete ui.priority.dataset.pending;
      ui.priority.title = "Who drives when two controllers drive at once: the higher takes control, the lower is refused until the higher has been quiet for a second. Stop from anyone always stops.";
    }

    const checksWhy = this.#checks.whyNot();
    ui.runChecks.disabled = checksWhy !== "";
    ui.runChecks.title = checksWhy ? `Run checks. ${checksWhy}` : RoverSettings.CHECKS_TITLE;

    // Why the section is off; else what the checks are doing.
    const running = this.#checks.running;
    ui.status.textContent = why || (running !== null
      ? `Check under way: ${running}. ${this.#checks.held ? "This panel holds the checks: they stop if it closes or goes behind another window." : "Stop ends them."}`
      : "");
  }

  // The aim in words: "30° left", "Ahead" or "30° right".
  static aimWords(deg: number): string {
    if (deg === 0) return "Ahead";
    return `${Math.abs(deg)}° ${deg > 0 ? "left" : "right"}`;
  }
}
