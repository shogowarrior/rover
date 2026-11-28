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
 *     targets     the registry, {kind: Target} (program.ts): app.ts's holds
 *                 "rover", then "simulator". Read once: app.ts fills it
 *                 before building the switch.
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
 * target left behind, and every held control) is app.ts's to wire.
 */

import type { TargetKind } from "./program.ts";
import { Listeners, labelSegment, memory, pressSegment, segment } from "./support.ts";

// Target is what the page's registry holds for each kind (program.ts's
// Target): this class only chooses among them.
export interface TargetSwitchOptions<Target> {
  group: HTMLElement;
  targets: Record<string, Target>;
  storageKey: string;
  formerKey?: string | null;
}

export class TargetSwitch<Target> {
  // Keyed by the kinds the page registers; a kind these do not name shows
  // its kind as its word.
  static LABELS: Readonly<Partial<Record<string, string>>> = Object.freeze({ rover: "Rover", simulator: "Simulator" } satisfies Record<TargetKind, string>);
  // Where its cell is narrow (panel.css): the word it shows instead.
  static SHORT: Readonly<Partial<Record<string, string>>> = Object.freeze({ simulator: "Sim" } satisfies Partial<Record<TargetKind, string>>);
  static HINTS: Readonly<Partial<Record<string, string>>> = Object.freeze({
    rover: "Rover: the controls drive the rover, and programs run on it.",
    simulator: "Simulator: the controls drive a simulated rover, and programs preview on it. Nothing goes to the rover but Stop.",
  } satisfies Record<TargetKind, string>);

  #targets: Record<string, Target>;
  #storageKey: string;
  #kind: string;
  #segments = new Map<string, HTMLButtonElement>(); // kind -> its button
  #listeners = new Listeners<[string, string]>();

  constructor({ group, targets, storageKey, formerKey = null }: TargetSwitchOptions<Target>) {
    this.#targets = targets;
    this.#storageKey = storageKey;
    const kinds = Object.keys(targets);
    let remembered = memory.recall(storageKey);
    if (remembered === null && formerKey !== null) remembered = memory.recall(formerKey);
    this.#kind = remembered !== null && kinds.includes(remembered) ? remembered : kinds[0];
    for (const kind of kinds) {
      const button = labelSegment(segment(group, () => this.#choose(kind)), {
        word: TargetSwitch.LABELS[kind] ?? kind,
        short: TargetSwitch.SHORT[kind] ?? null,
        hint: TargetSwitch.HINTS[kind] ?? "",
      });
      this.#segments.set(kind, button);
    }
    group.hidden = kinds.length < 2;
    pressSegment(this.#segments, this.#kind);
  }

  get kind(): string {
    return this.#kind;
  }

  get target(): Target {
    return this.#targets[this.#kind];
  }

  get kinds(): string[] {
    return [...this.#segments.keys()];
  }

  onChange(fn: (kind: string, previous: string) => void): () => void {
    return this.#listeners.add(fn);
  }

  #choose(kind: string): void {
    const previous = this.#kind;
    if (kind === previous) return;
    this.#kind = kind;
    memory.remember(this.#storageKey, kind);
    pressSegment(this.#segments, kind);
    this.#listeners.emit(kind, previous);
  }
}
