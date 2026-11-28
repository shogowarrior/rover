/**
 * The panel's tabs: a WAI-ARIA tablist whose tabs each show one tabpanel.
 *
 *   new Tabs(tabs, { storageKey })
 *     tabs        the role="tab" elements, in order. Each names its panel
 *                 with aria-controls.
 *     storageKey  where the last tab chosen is remembered.
 *
 *   select(tab, { focus })  show tab's panel and hide the others.
 *   onChange(fn)           fn(tab, panel) after the operator (or select())
 *                           shows another tab.
 *
 * A click selects a tab; with focus on the tablist, the arrow keys move to the
 * previous or next tab (wrapping round), Home and End to the first and last,
 * and selecting follows focus. Only the selected tab is in the Tab order.
 *
 * Switching tabs is not driving: Tabs sends nothing and changes nothing
 * held. What a switch does to a held control is its listener's call: app.ts
 * lets go of a held stick as the Drive tab hides, since a hidden stick
 * cannot be steered or centred. A held rotate button stays held until it is
 * let go, and its release still arrives: a touch keeps delivering to the
 * element it started on.
 */

import { Listeners, byId, memory } from "./support.ts";

interface TabsOptions {
  storageKey: string;
}

export class Tabs {
  #tabs: readonly HTMLElement[];
  #storageKey: string;
  #selected: HTMLElement | null = null;
  #listeners = new Listeners<[HTMLElement, HTMLElement]>();

  constructor(tabs: readonly HTMLElement[], { storageKey }: TabsOptions) {
    this.#tabs = tabs;
    this.#storageKey = storageKey;

    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => this.select(tab));
      tab.addEventListener("keydown", (event) => {
        const last = tabs.length - 1;
        const targets: Partial<Record<string, number>> = {
          ArrowRight: i === last ? 0 : i + 1,
          ArrowLeft: i === 0 ? last : i - 1,
          Home: 0,
          End: last,
        };
        const to = targets[event.key];
        if (to === undefined) return;
        event.preventDefault(); // Home and End would scroll the page
        this.select(tabs[to], { focus: true });
      });
    });

    const remembered = tabs.find((tab) => tab.id === memory.recall(storageKey));
    const marked = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    this.#show(remembered || marked || tabs[0]);
  }

  onChange(fn: (tab: HTMLElement, panel: HTMLElement) => void): () => void {
    return this.#listeners.add(fn);
  }

  select(tab: HTMLElement, { focus = false }: { focus?: boolean } = {}): void {
    if (!this.#tabs.includes(tab)) throw new RangeError("not one of these tabs");
    if (focus) tab.focus();
    if (tab === this.#selected) return;
    this.#show(tab);
    memory.remember(this.#storageKey, tab.id);
    this.#listeners.emit(tab, Tabs.#panelOf(tab));
  }

  #show(selected: HTMLElement): void {
    this.#selected = selected;
    for (const tab of this.#tabs) {
      const on = tab === selected;
      tab.setAttribute("aria-selected", String(on));
      tab.setAttribute("tabindex", on ? "0" : "-1");
      Tabs.#panelOf(tab).hidden = !on;
    }
  }

  static #panelOf(tab: HTMLElement): HTMLElement {
    const id = tab.getAttribute("aria-controls");
    if (id === null) throw new Error(`tab #${tab.id} names no panel (aria-controls)`);
    return byId(id);
  }
}
