/**
 * The Rover | Simulator switch: what the page drives, the Drive tab's
 * controls and a program alike, first in the top's first cell, as the
 * owner asked (F8). A segmented control with one segment per target the
 * registry holds, each its word ("Sim" where the cell is narrow); with only
 * the rover there is nothing to switch, and it is hidden. The choice is
 * remembered.
 *
 *   new TargetSwitch({ group, targets, storageKey, formerKey })
 *     group       the empty .segmented element it fills.
 *     targets     the registry, {kind: Target} (program.js): "rover" always,
 *                 "simulator" when the simulator's scripts loaded. Read once:
 *                 app.js fills it before building the switch.
 *     storageKey  where the choice is remembered.
 *     formerKey   where it was remembered before, read only while
 *                 storageKey holds nothing: the switch was the Program
 *                 tab's once, under a key of its own.
 *
 *   kind          the chosen kind.
 *   target        the chosen Target.
 *   kinds         every kind it offers, in the registry's order.
 *   onChange(fn)  fn(kind, previous) once the operator has switched.
 *
 * Choosing is all it does. What a switch must stop (a program running on the
 * target left behind, and every held control) is app.js's to wire.
 */

import { Listeners, labelSegment, memory, pressSegment, segment } from "./support.ts";
export class TargetSwitch {
  static LABELS = Object.freeze({ rover: "Rover", simulator: "Simulator" });
  // Where its cell is narrow (panel.css): the word it shows instead.
  static SHORT = Object.freeze({ simulator: "Sim" });
  static HINTS = Object.freeze({
    rover: "Rover: the controls drive the rover, and programs run on it.",
    simulator: "Simulator: the controls drive a simulated rover, and programs preview on it. Nothing goes to the rover but Stop.",
  });

  #targets;
  #storageKey;
  #kind;
  #segments = new Map(); // kind -> its button
  #listeners = new Listeners();

  constructor({ group, targets, storageKey, formerKey = null }) {
    this.#targets = targets;
    this.#storageKey = storageKey;
    const kinds = Object.keys(targets);
    let remembered = memory.recall(storageKey);
    if (remembered === null && formerKey !== null) remembered = memory.recall(formerKey);
    this.#kind = kinds.includes(remembered) ? remembered : kinds[0];
    for (const kind of kinds) {
      const button = labelSegment(segment(group, () => this.#choose(kind)), {
        word: TargetSwitch.LABELS[kind] || kind,
        short: TargetSwitch.SHORT[kind] || null,
        hint: TargetSwitch.HINTS[kind] || "",
      });
      this.#segments.set(kind, button);
    }
    group.hidden = kinds.length < 2;
    pressSegment(this.#segments, this.#kind);
  }

  get kind() {
    return this.#kind;
  }

  get target() {
    return this.#targets[this.#kind];
  }

  get kinds() {
    return [...this.#segments.keys()];
  }

  onChange(fn) {
    return this.#listeners.add(fn);
  }

  #choose(kind) {
    const previous = this.#kind;
    if (kind === previous) return;
    this.#kind = kind;
    memory.remember(this.#storageKey, kind);
    pressSegment(this.#segments, kind);
    this.#listeners.emit(kind, previous);
  }
}
