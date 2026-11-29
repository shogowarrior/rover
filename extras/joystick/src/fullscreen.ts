/**
 * Full screen, from Options: Screen, Full | Window, the page's segmented
 * control. On a phone on its side and on a tablet the browser's own bars
 * take height that the sticks and the view could have, and the owner keeps
 * asking for room (the UI scout, PR 3). Never in the top: nothing new goes
 * there.
 *
 *   new FullScreen({ row, choice, doc })
 *     row     the Options row, hidden as the page has it unless the browser
 *             offers full screen (document.fullscreenEnabled): iPhone
 *             Safari offers none, and a frame may be refused it.
 *     choice  the row's empty .segmented group: Full and Window, the one in
 *             force pressed.
 *     doc     the document: fullscreenEnabled, fullscreenElement,
 *             exitFullscreen(), its root's requestFullscreen(), and
 *             fullscreenchange.
 *
 * The pressed segment follows the browser (fullscreenchange), which also
 * leaves full screen its own way (Escape). A press shows at once, and a
 * request the browser refuses goes back to what is so, with no fault: full
 * screen is a convenience, and the page works as it did without it. Going
 * in or out resizes the window, which lets go of a held stick (the
 * Driver's rule), and the top keeps its cells.
 */

import { labelSegment, pressSegment, segment } from "./support.ts";

export interface FullScreenOptions {
  row: HTMLElement;
  choice: HTMLElement;
  doc: Document;
}

type Screen = "full" | "window";

export class FullScreen {
  #doc: Document;
  #segments = new Map<Screen, HTMLButtonElement>();

  constructor({ row, choice, doc }: FullScreenOptions) {
    this.#doc = doc;
    row.hidden = doc.fullscreenEnabled !== true;
    if (row.hidden) return;
    const choices: Array<[Screen, string, string]> = [
      ["full", "Full", "Fill the screen with the panel; Escape leaves full screen"],
      ["window", "Window", "Show the panel in the browser's window, with its bars"],
    ];
    for (const [screen, word, hint] of choices) {
      this.#segments.set(screen, labelSegment(segment(choice, () => void this.#pick(screen)), { word, hint }));
    }
    doc.addEventListener("fullscreenchange", () => this.#show(this.#now()));
    this.#show(this.#now());
  }

  // Full while anything on the page fills the screen.
  #now(): Screen {
    return this.#doc.fullscreenElement ? "full" : "window";
  }

  #show(screen: Screen): void {
    pressSegment(this.#segments, screen);
  }

  // A grant says so through fullscreenchange; a refusal leaves what is so.
  async #pick(screen: Screen): Promise<void> {
    if (screen === this.#now()) return;
    this.#show(screen);
    try {
      if (screen === "full") await this.#doc.documentElement.requestFullscreen();
      else await this.#doc.exitFullscreen();
    } catch {
      this.#show(this.#now());
    }
  }
}
