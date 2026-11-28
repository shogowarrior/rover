/**
 * The page's look: the colours it paints in, picked under the gear in the
 * header and remembered between visits.
 *
 * Every colour is a token of css/looks.css, one block of them per look,
 * keyed by data-look, and the look in force is <html>'s. A look is a theme
 * in one of two flavours, Dark or Light, and the two are picked apart: a
 * Dark | Light toggle, and a tile per theme. The remembered look is on
 * <html> before the first paint, put there by index.html's inline script in
 * <head>, which reads LookPicker.STORAGE_KEY's key written out, since it
 * runs before any module (a page test checks the two agree). This file runs
 * with the panel's module, once the page is parsed, and its one top-level
 * call (at its foot) checks that look: a look the memory does not hold, an
 * id no look has any more, or a memory that cannot be read gives the
 * default.
 *
 *   LookPicker.LOOKS   every look, the default first: { id, theme, flavour }.
 *                      Every theme comes in every flavour.
 *   LookPicker.STORAGE_KEY
 *                      where the look is remembered. It is not app.ts's to
 *                      give, as other parts' keys are: index.html reads it
 *                      before any module runs.
 *   LookPicker.restore()
 *                      put the remembered look on <html>, and paint the
 *                      browser's own bar (theme-color) in its case colour.
 *
 *   new LookPicker({ flavours, themes })
 *     flavours  the Options popover's empty .segmented group: a segment per
 *               flavour, the one in force pressed. A press keeps the theme.
 *     themes    its empty radiogroup: a tile per theme, each a radio, a
 *               miniature of the panel in that theme's colours in the flavour
 *               in force (css/panel.css draws it), and its name. A pick keeps
 *               the flavour. The theme in force is checked.
 *   onChange(fn)
 *     fn(id) after the operator picks a theme or a flavour, once the new look
 *     is on <html> and remembered. Picking one sends nothing anywhere.
 *
 *   lookToken(name)
 *     A token of the look in force, or "" when the page cannot read it
 *     (css/looks.css missing). For whatever takes a colour as a plain value
 *     -- joy.js's canvas, Blockly's theme, the browser's theme-color -- and
 *     so must be given it again when the look changes; anything styled with
 *     var() follows by itself.
 */

import { Listeners, dom, memory, pressSegment, segment } from "./support.ts";
// One look: a theme in a flavour, worn as <html data-look>.
export interface Look {
  id: string;
  theme: string;
  flavour: string;
}

export interface LookPickerOptions {
  flavours: HTMLElement;
  themes: HTMLElement;
}

export class LookPicker {
  static STORAGE_KEY = "rover.look";

  // What each theme is for: css/looks.css's header.
  static LOOKS: readonly Readonly<Look>[] = Object.freeze([
    { id: "console-dark", theme: "Console", flavour: "Dark" },
    { id: "console-light", theme: "Console", flavour: "Light" },
    { id: "field-dark", theme: "Field", flavour: "Dark" },
    { id: "field-light", theme: "Field", flavour: "Light" },
    { id: "blueprint-dark", theme: "Blueprint", flavour: "Dark" },
    { id: "blueprint-light", theme: "Blueprint", flavour: "Light" },
  ].map((look) => Object.freeze(look)));

  #look: Readonly<Look>; // the entry of LOOKS in force
  #flavours = new Map<string, HTMLButtonElement>(); // flavour -> its segment
  #swatches = new Map<string, HTMLElement>(); // theme -> its tile's miniature
  #changeListeners = new Listeners<[string]>();

  static restore(): void {
    LookPicker.#wear(LookPicker.#find(memory.recall(LookPicker.STORAGE_KEY)));
  }

  // The look with this id, or the default if none has it.
  static #find(id: string | null): Readonly<Look> {
    return LookPicker.LOOKS.find((look) => look.id === id) || LookPicker.LOOKS[0];
  }

  // The look of this theme in this flavour.
  static #of(theme: string, flavour: string): Readonly<Look> {
    // Every theme comes in every flavour (LOOKS).
    return LookPicker.LOOKS.find((look) => look.theme === theme && look.flavour === flavour)!;
  }

  // Each value of a look's field, once, in LOOKS's order.
  static #each(field: "theme" | "flavour"): string[] {
    return [...new Set(LookPicker.LOOKS.map((look) => look[field]))];
  }

  // Put the look on <html>, and the browser's bar in its case colour, which
  // the bar takes as a plain value. A look the page cannot read leaves the
  // bar as it is.
  static #wear(look: Readonly<Look>): void {
    document.documentElement.setAttribute("data-look", look.id);
    const bar = document.querySelector('meta[name="theme-color"]');
    const colour = lookToken("--case");
    if (bar && colour) bar.setAttribute("content", colour);
  }

  constructor({ flavours, themes }: LookPickerOptions) {
    this.#look = LookPicker.#find(document.documentElement.getAttribute("data-look"));
    for (const flavour of LookPicker.#each("flavour")) {
      const button = segment(flavours, () => this.#pick(LookPicker.#of(this.#look.theme, flavour)));
      button.textContent = flavour;
      button.title = `${flavour}: the page in the theme's ${flavour.toLowerCase()} colours.`;
      this.#flavours.set(flavour, button);
    }
    for (const theme of LookPicker.#each("theme")) {
      const tile = dom.html("label", { class: "lookTile" }, themes);
      const radio = dom.html("input", { type: "radio", name: "look", value: theme.toLowerCase() }, tile);
      radio.checked = theme === this.#look.theme;
      radio.addEventListener("change", () => this.#pick(LookPicker.#of(theme, this.#look.flavour)));
      this.#swatches.set(theme, LookPicker.#preview(tile));
      dom.html("span", { class: "lookName" }, tile, theme);
    }
    this.#show();
  }

  onChange(fn: (id: string) => void): () => void {
    return this.#changeListeners.add(fn);
  }

  // A press on the flavour already in force changes nothing.
  #pick(look: Readonly<Look>): void {
    if (look === this.#look) return;
    this.#look = look;
    LookPicker.#wear(look);
    memory.remember(LookPicker.STORAGE_KEY, look.id);
    this.#show();
    this.#changeListeners.emit(look.id);
  }

  // The flavour in force pressed, and each tile previewed in it.
  #show(): void {
    pressSegment(this.#flavours, this.#look.flavour);
    for (const [theme, swatch] of this.#swatches) swatch.setAttribute("data-look", LookPicker.#of(theme, this.#look.flavour).id);
  }

  // The panel in miniature, which css/panel.css paints in the tokens of the
  // look its data-look names (#show sets it): a card on the case, with two
  // lines of text and a status pill; under it, a button in the controls'
  // blue, and Stop. The frame round it is the page's, and shows which tile
  // is checked and which has the focus. Returns the miniature.
  static #preview(tile: HTMLElement): HTMLElement {
    const frame = dom.html("span", { class: "lookPreview", "aria-hidden": "true" }, tile);
    const swatch = dom.html("span", { class: "lookSwatch" }, frame);
    const card = dom.html("span", { class: "lookCard" }, swatch);
    dom.html("i", { class: "lookText" }, card);
    dom.html("i", { class: "lookText dim" }, card);
    const pill = dom.html("span", { class: "lookLamps" }, card);
    dom.html("i", { class: "lookLamp ok" }, pill);
    dom.html("i", { class: "lookLamp warn" }, pill);
    const foot = dom.html("span", { class: "lookFoot" }, swatch);
    dom.html("i", { class: "lookGo" }, foot);
    dom.html("i", { class: "lookStop" }, foot);
    return swatch;
  }
}

export function lookToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// As the module starts: the look index.html put on, checked. In Node, where
// a test reads LOOKS, there is no page.
if (typeof document !== "undefined") LookPicker.restore();
