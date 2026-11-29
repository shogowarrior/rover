/**
 * The pivot stick's family, and the labels on both sticks.
 *
 * The Drive tab has two sticks, as a gamepad does. The left stick always
 * translates, under either scheme. The right stick drives the pivots, which
 * the ADVANCED scheme adds: its quadrant picks the move (moveForStick in
 * mecanum.ts), in the family chosen here, Pivot or Pivot sideways (its
 * segment says Sideways), as the
 * gamepad picks them by holding L1 or R1. The four moves are shown at the
 * stick's corners: what each quadrant sends is not something to learn by
 * driving. Under NORMAL, and while the scheme is unknown, the pivot stick
 * and this selector are shown but off, saying the pivots are ADVANCED's.
 *
 *   new FamilySelector({ choice, group, pad, label, hints, note })
 *     choice   the empty element the two segments are built in;
 *     group    the selector's container;
 *     pad      the pivot stick's area, which gets data-off="yes" and a
 *              title while the pivots are off, for the page's CSS;
 *     label    the translate stick's caption: its name, the move it asks
 *              for while it drives, in the operator's blue
 *              (data-tone="live"), or why a press of it cannot drive
 *              (data-tone="warn");
 *     hints    the empty element over the pivot stick that the corner
 *              labels are built in. The page's CSS lets every touch through
 *              it to the stick;
 *     note     the line under the selector: that the pivots are not
 *              bench-verified, that they need ADVANCED while they are off
 *              (the pad's title says where to choose it), a request for a
 *              fresh press, or why a press of the stick cannot drive. Its
 *              data-tone says which: "caveat", "off" or "warn" (the last
 *              two).
 *
 *   offer(available)    turn the pivots on (ADVANCED) or off. The family
 *                       chosen is kept either way.
 *   wished(words)       while off, what the line says in place of "Needs
 *                       Advanced" while ADVANCED is wished for a rover not
 *                       yet reporting its scheme (one of WISHED), or null
 *                       for none. "Needs Advanced" under a dashed Advanced
 *                       said the opposite of the wish (the reviewers' round
 *                       2).
 *   awaitPress(on)      while on, and the pivots are on, the pivot stick's
 *                       line asks for a fresh press of it, with
 *                       data-tone="warn": the stick was let go of under the
 *                       operator's thumb as the pivots went off (app.ts),
 *                       and a thumb still resting there once they are back
 *                       drives nothing.
 *   ask(stick, pressed, move)
 *                       what a stick asks for (Driver.onAsk). While the
 *                       translate stick is pressed, its caption says the
 *                       move it asks for, the glyph and short name from
 *                       MOTIONS ("↗ Fwd right"), and its name again while
 *                       it is centred or let go. While the pivot stick
 *                       asks for a move, the corner hint that names it
 *                       lights (data-active="yes"). Pressed while the
 *                       pivots are off, the pivot's line turns from "off"
 *                       to "warn", saying the same words, until it lifts.
 *   blocked(why)        a warning for a held stick, or null for none: why
 *                       a press cannot drive the target ("Not connected"),
 *                       or why what it drives cannot be seen ("No data":
 *                       it still sends, but nothing comes back). While a
 *                       stick is pressed, its caption or line says it in
 *                       "warn" in place of the move. A request for a fresh
 *                       press wins over both.
 *   family              the family chosen, FAMILY_PIVOT (the default) or
 *                       FAMILY_PIVOT_SIDEWAYS.
 *   onChange(fn)        fn(family) when the operator chooses the other.
 *
 * Choosing a family is not a drive press, and nothing here sends: the
 * listener hands the family to the Driver, which re-steers a held pivot
 * stick and otherwise does nothing.
 */

import type { StickName } from "./drive.ts";
import { FAMILY_PIVOT, FAMILY_PIVOT_SIDEWAYS, motionFor, moveForStick } from "./mecanum.ts";
import { Listeners, dom, pressSegment, segment } from "./support.ts";

// The families the pivot stick drives in.
export type PivotFamily = typeof FAMILY_PIVOT | typeof FAMILY_PIVOT_SIDEWAYS;

// The page's elements the selector keeps.
export interface FamilySelectorElements {
  choice: HTMLElement;
  group: HTMLElement;
  pad: HTMLElement;
  label: HTMLElement;
  hints: HTMLElement;
  note: HTMLElement;
}

export class FamilySelector {
  static OPTIONS: readonly Readonly<{ family: PivotFamily; label: string; title: string }>[] = Object.freeze([
    Object.freeze({ family: FAMILY_PIVOT, label: "Pivot", title: "Pivot: the right stick turns the rover about the wheels on one side (L1 on the pad)." }),
    Object.freeze({ family: FAMILY_PIVOT_SIDEWAYS, label: "Sideways", title: "Pivot sideways: the right stick swings the front or the rear about the other axle (R1 on the pad)." }),
  ]);

  // Each family's icon, as an SVG path in a 16-unit box, drawn for the
  // stick pushed up and to the right; a corner mirrors it into its own
  // quadrant, as the moves mirror. The family's segment is its word alone,
  // as every segment at the top is (F8): Pivot | Sideways. Drawn
  // rather than typed: no one font has every arrow these need, and the
  // fallbacks drew a family's four corners in two different weights. They
  // match the arrows MOTIONS gives the pivots for text (↱ ↰ ↳ ↲ and ↷ ↶),
  // except that the backward sideways pivots are the forward ones' arcs
  // turned under: the rear swings where the front would.
  static ICONS: Readonly<Record<PivotFamily, string>> = Object.freeze({
    // Forward about the right wheels, the nose turning right.
    [FAMILY_PIVOT]: "M4.5 14V5h8M10 2.5 12.5 5 10 7.5",
    // The front swinging right about the rear axle.
    [FAMILY_PIVOT_SIDEWAYS]: "M1.5 10.5a5.5 5.5 0 0 1 11 0M10 8.5l2.5 2.5L15 8.5",
  });

  static TRANSLATE = "Translate";

  // The pivot stick's line's request, while a press is awaited. Short
  // enough to keep to one line wherever the line's own words do: a longer
  // request wrapped on a narrow phone, and the stick below it moved under
  // the thumb as it came and went (drive.ts).
  static PRESS_AGAIN = "Press again";

  // The pivot stick's line: the caveat while it is on, and what it waits
  // for while it is off. One line, as is PRESS_AGAIN, so no change of
  // words moves the stick under it, and the same words on every layout
  // (the critic's round 1: "Needs Advanced" on a phone on its side and
  // "Pivots need Advanced (at the top)" elsewhere). Each fits the line's
  // narrowest place at the dock's 13 px, the pivot stick's column at its
  // floor (112 px, on its side under about 600 px wide, and the 12 px gap
  // beside it; 120 px in a short laptop's stacked column), with its dot:
  // the caveat 118 px in DejaVu Sans, the widest fallback, measured
  // headless. Off, the line says what the stick is waiting for, with no
  // dot: "Advanced: top bar" read as a label and its value, as if Advanced
  // were on, and named a bar the top no longer has (the review's phones 5,
  // tablets 3, laptops 5). "Pivots need Advanced (at the top)" is 209 px;
  // this is 109 in DejaVu Sans, 106 in Inter. Under Pivot | Sideways, its
  // subject is the family over it, and Advanced is the one word of that
  // name on the page, in the top's second cell on every layout. Off, the
  // pad's title says where; on, it has none, to hang over a stick in use.
  static CAVEAT = "Untried: go slow";
  static OFF = "Needs Advanced";
  // While ADVANCED is wished for a rover that has not reported its scheme
  // (scheme.ts): it comes on the link, or waits for a rover that is
  // connected to report one. One wording each, as the line's others, at
  // most "Needs Advanced"'s 118 px: "Advanced once connected" was 177,
  // past the pivot stick's column on a phone on its side.
  static WISHED: Readonly<{ waiting: string; heard: string }> = Object.freeze({
    waiting: "Advanced on link",
    heard: "Advanced waits",
  });
  static OFF_TITLE = "Pivots need Advanced: choose Advanced in Normal | Advanced, at the top. Under Normal the pivots are off, on the sticks and on the pad.";

  // The stick's corners, as deflections moveForStick() reads; on screen, up
  // is forward. Each is labelled with the move its quadrant sends.
  static CORNERS: readonly Readonly<{ corner: string; x: -1 | 1; yUp: -1 | 1 }>[] = Object.freeze([
    Object.freeze({ corner: "upLeft", x: -1, yUp: 1 }),
    Object.freeze({ corner: "upRight", x: 1, yUp: 1 }),
    Object.freeze({ corner: "downLeft", x: -1, yUp: -1 }),
    Object.freeze({ corner: "downRight", x: 1, yUp: -1 }),
  ]);

  #ui: Pick<FamilySelectorElements, "group" | "pad" | "label" | "note">;
  #buttons = new Map<PivotFamily, HTMLButtonElement>(); // family -> its segment
  #corners: Array<{ x: number; yUp: number; hint: HTMLSpanElement; path: SVGPathElement; text: HTMLSpanElement }> = []; // per corner
  #family: PivotFamily = FAMILY_PIVOT;
  #offered = false;
  #awaiting = false; // a fresh press of the pivot stick is asked for
  #wish: string | null = null; // what the line says while ADVANCED is wished (WISHED), or null
  // What each stick asks for (ask()), and why a press cannot drive (blocked()).
  #asks: Record<StickName, { pressed: boolean; move: number | null }> = {
    move: { pressed: false, move: null },
    pivot: { pressed: false, move: null },
  };
  #blocked: string | null = null;
  #listeners = new Listeners<[PivotFamily]>();

  constructor({ choice, group, pad, label, hints, note }: FamilySelectorElements) {
    this.#ui = { group, pad, label, note };

    for (const { family, label: name } of FamilySelector.OPTIONS) {
      const button = segment(choice, () => this.#choose(family));
      button.dataset.family = family;
      dom.html("span", { class: "name" }, button, name);
      this.#buttons.set(family, button);
    }

    for (const { corner, x, yUp } of FamilySelector.CORNERS) {
      const hint = dom.html("span", { class: "hint" }, hints);
      hint.dataset.corner = corner;
      const { svg, path } = FamilySelector.#icon(x, yUp);
      hint.appendChild(svg);
      const text = dom.html("span", { class: "name" }, hint, "");
      this.#corners.push({ x, yUp, hint, path, text });
    }

    this.#render();
  }

  get family(): PivotFamily {
    return this.#family;
  }

  onChange(fn: (family: PivotFamily) => void): () => void {
    return this.#listeners.add(fn);
  }

  offer(available: boolean): void {
    this.#offered = Boolean(available);
    this.#render();
  }

  wished(words: string | null): void {
    this.#wish = words || null;
    this.#render();
  }

  awaitPress(on: boolean): void {
    this.#awaiting = on;
    this.#render();
  }

  ask(stick: StickName, pressed: boolean, move: number | null): void {
    this.#asks[stick] = { pressed, move };
    this.#render();
  }

  blocked(why: string | null): void {
    this.#blocked = why || null;
    this.#render();
  }

  // A disabled segment cannot be clicked in a browser; this keeps it so
  // even for a click that arrives some other way.
  #choose(family: PivotFamily): void {
    if (!this.#offered || family === this.#family) return;
    this.#family = family;
    this.#render();
    this.#listeners.emit(family);
  }

  #render(): void {
    const { group, pad, label, note } = this.#ui;
    const offered = this.#offered;
    pressSegment(this.#buttons, this.#family);
    // Each segment says what its family does, and while the pivots are off
    // why it cannot be chosen (F3f: disabled, with a title that says why).
    for (const { family, title } of FamilySelector.OPTIONS) {
      const button = this.#buttons.get(family)!;
      button.disabled = !offered;
      button.title = offered ? title : `${title} ${FamilySelector.OFF_TITLE}`;
    }
    group.dataset.off = offered ? "no" : "yes";
    pad.dataset.off = offered ? "no" : "yes";
    pad.title = offered ? "" : FamilySelector.OFF_TITLE;

    // Said where the thumb is, at once: the move a stick asks for, or why
    // it cannot drive. The readout of what the rover does comes from
    // telemetry, up to half a second later, and with no link a stick
    // drove nothing while its knob moved as if it did.
    const blocked = this.#blocked;
    const move = this.#asks.move;
    const asked = move.move === null ? undefined : motionFor(move.move);
    if (move.pressed && blocked) FamilySelector.#say(label, blocked, "warn");
    else if (move.pressed && asked) FamilySelector.#say(label, `${asked.glyph} ${asked.short}`, "live");
    else FamilySelector.#say(label, FamilySelector.TRANSLATE, null);

    // A request for a press is for a stick that can take one, and wins.
    const pivot = this.#asks.pivot;
    const pressPivot = offered && this.#awaiting;
    const wish = !offered && this.#wish;
    const why = offered && pivot.pressed && blocked;
    const tone = pressPivot || why || (!offered && pivot.pressed) ? "warn" : offered ? "caveat" : "off";
    const words = pressPivot ? FamilySelector.PRESS_AGAIN : why || (offered ? FamilySelector.CAVEAT : wish || FamilySelector.OFF);
    FamilySelector.#say(note, words, tone);

    // The corner labels come from moveForStick() itself, so they cannot
    // disagree with what the stick sends. They stay while the stick is off,
    // dimmed with it: what it would send is worth knowing before choosing
    // ADVANCED.
    for (const { x, yUp, hint, path, text } of this.#corners) {
      const motion = motionFor(moveForStick(x, yUp, this.#family))!;
      path.setAttribute("d", FamilySelector.ICONS[this.#family]);
      text.textContent = motion.short;
      hint.dataset.move = motion.name;
      if (offered && pivot.pressed && pivot.move === motion.move) hint.dataset.active = "yes";
      else delete hint.dataset.active;
    }
  }

  static #say(element: HTMLElement, text: string, tone: string | null): void {
    element.textContent = text;
    if (tone) element.dataset.tone = tone;
    else delete element.dataset.tone;
  }

  // An icon for the quadrant (x, yUp) points into, the family's drawing
  // mirrored there: { svg, path }, the path to draw a family in. A push
  // exactly on an axis counts as right and forward, as it does in
  // moveForStick(). Hidden from assistive technology: the words beside it
  // say it.
  static #icon(x: number, yUp: number): { svg: SVGSVGElement; path: SVGPathElement } {
    const sx = x < 0 ? -1 : 1;
    const sy = yUp < 0 ? -1 : 1;
    const svg = dom.svg("svg", { class: "glyph", viewBox: "0 0 16 16", "aria-hidden": "true" });
    const path = dom.svg("path", {
      transform: `matrix(${sx} 0 0 ${sy} ${sx < 0 ? 16 : 0} ${sy < 0 ? 16 : 0})`,
      d: "",
    }, svg);
    return { svg, path };
  }
}
