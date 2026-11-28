/**
 * What the panel's parts share:
 *
 *   Listeners       the listeners for one event
 *   reportFault     report an error without throwing it
 *   memory          best-effort storage for what the panel remembers
 *   Timer           a timer's handle
 *   clamp           a value kept within bounds
 *   radians, degrees
 *                   an angle in degrees as radians, and back
 *   abortableWait   a wait an AbortSignal ends at once
 *   dom             HTML and SVG elements, built from attribute tables
 *   segment, pressSegment, labelSegment
 *                   a segmented control's buttons, which one is pressed,
 *                   and a segment's word, its short form and its hint
 *   isPrimaryPress  whether a press is the primary button alone
 *   fitSteps        a row of controls fitted to its box, by the steps of
 *                   its data-fit
 *   byId            the page's element of that id, of the type the caller
 *                   names, or an error saying which is missing
 */

// Reported as an uncaught error would be, where the page has reportError,
// and on the console otherwise (Node).
export function reportFault(err: unknown): void {
  if (typeof reportError === "function") reportError(err);
  else console.error(err);
}

// The listeners for one event. Each runs in turn, and one that throws is
// reported without stopping the rest, or the part that raised the event: a
// broken listener for "the link is going down" must not keep the panel from
// stopping the rover and closing the socket.
export class Listeners<Args extends unknown[] = []> {
  #listeners: Array<(...args: Args) => void> = [];

  // Returns a function that removes the listener again, for a listener that
  // lives only as long as something else (a running program, one wait).
  add(listener: (...args: Args) => void): () => void {
    if (typeof listener !== "function") throw new TypeError("a listener must be a function");
    this.#listeners.push(listener);
    return () => {
      const i = this.#listeners.indexOf(listener);
      if (i >= 0) this.#listeners.splice(i, 1);
    };
  }

  emit(...args: Args): void {
    // A copy: a listener may remove itself, or another, as it runs.
    for (const listener of [...this.#listeners]) {
      try {
        listener(...args);
      } catch (err) {
        // Reported, and the rest still run.
        reportFault(err);
      }
    }
  }
}

// Remembering the address and the last tab is a convenience. Where storage is
// blocked (file:// with site data disabled, a hardened profile) even reading
// `localStorage` throws, and that must not stop the panel loading or
// connecting.
export const memory = Object.freeze({
  recall(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },

  remember(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Not remembered; nothing else depends on it.
    }
  },
});

// A timer's handle, as setTimeout gives it: a number in a browser, an
// object under Node's types, which the tests compile the modules with.
export type Timer = ReturnType<typeof setTimeout>;

// value kept within lo..hi: the panel's kinematics::clampInt. NaN stays NaN.
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// An angle in degrees as radians, and radians as degrees: the panel's
// radians() in src/Explorer.cpp. Written out at each use, the two look alike
// at a glance, and nothing said which way a line meant to go.
export function radians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function degrees(rad: number): number {
  return (rad * 180) / Math.PI;
}

// A wait that start(done) begins and that ends when start calls done(). If
// the signal aborts first, it rejects with the signal's reason and undoes the
// wait with cancel(handle): how a Stop ends a program's sleep at once.
export function abortableWait<Handle>(
  signal: AbortSignal | null | undefined,
  start: (done: () => void) => Handle,
  cancel: (handle: Handle) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      cancel(handle);
      reject(signal?.reason);
    };
    const handle = start(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// An element's attributes, each set with setAttribute as a string.
export type Attributes = Record<string, string | number | boolean>;

// Elements built from an attribute table: each value set with setAttribute,
// text (if given) as textContent, appended to parent (if given).
export const dom = (() => {
  const fill = <E extends Element>(element: E, attributes: Attributes, parent: Node | null, text?: string): E => {
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    if (text !== undefined) element.textContent = text;
    if (parent) parent.appendChild(element);
    return element;
  };
  return Object.freeze({
    html: <K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, parent: Node | null = null, text?: string) =>
      fill(document.createElement(tag), attributes, parent, text),
    svg: <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Attributes = {}, parent: Node | null = null, text?: string) =>
      fill(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, parent, text),
  });
})();

// A segment of a segmented control (the page's .segmented): a button in
// group that calls onPick when clicked. The caller gives it its content.
export function segment(group: Element, onPick: (event: MouseEvent) => void): HTMLButtonElement {
  const button = dom.html("button", { type: "button" }, group);
  button.addEventListener("click", onPick);
  return button;
}

// Mark the segment keyed `pressed` as pressed, and every other as not.
export function pressSegment<K>(buttons: Iterable<readonly [K, Element]>, pressed: K | null): void {
  for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === pressed));
}

export interface SegmentLabel {
  word: string;
  short?: string | null;
  hint: string;
}

// A segment's content: its word, which names it, and the hint, its title,
// which says on hover what it does. No icon: the cells at the top are words
// (F8). A segment with a short form (`short`, "Sim" for "Simulator") shows
// it where its cell is narrow (panel.css); the button is then named by its
// word alone (aria-label), whichever of the two shows.
export function labelSegment<B extends HTMLElement>(button: B, { word, short = null, hint }: SegmentLabel): B {
  dom.html("span", { class: "segWord" }, button, word);
  if (short) {
    dom.html("span", { class: "segShort", "aria-hidden": "true" }, button, short);
    button.setAttribute("aria-label", word);
  }
  button.title = hint;
  return button;
}

// A press is the primary button alone. Right-click, middle-click and a Mac's
// ctrl-click (which arrives as button 0 with ctrlKey set) are not: each can
// open a context menu, which takes the release with it and leaves the input
// held with nobody holding it.
export function isPrimaryPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey;
}

// Fit a row of controls to its box in steps, each a value of the box's
// data-fit that its stylesheet keys on, from the most the row says to the
// least: the first step at which the row fits the box stands, and the last
// one if none does. Measured, so it follows what the row holds now and the
// fonts the device has, where a width threshold has to assume the worst.
// Run it again whenever the box or what it holds changes. A page that
// cannot measure (no layout) keeps the first step. overflows(box) says
// whether the row does not fit: by default, whether it runs past the box;
// a row whose parts shrink to fit (cut short with an ellipsis) says so
// by its parts instead.
export function fitSteps<Step extends string>(
  box: HTMLElement,
  steps: readonly [Step, ...Step[]],
  overflows: (box: HTMLElement) => boolean = (b) => b.scrollWidth > b.clientWidth,
): Step {
  for (const step of steps) {
    box.dataset.fit = step;
    if (!overflows(box)) return step;
  }
  return steps[steps.length - 1]!;
}

// A missing element is a page that no longer matches its modules. Say which,
// at load, rather than fail on the first press. The type is the caller's
// word for it (byId<HTMLInputElement>("host")), as index.html has it.
export function byId<E extends Element = HTMLElement>(id: string): NoInfer<E> {
  // Element, not getElementById's HTMLElement: an <svg> is not one.
  const element: Element | null = document.getElementById(id);
  if (!element) throw new Error(`index.html has no #${id}`);
  return element as E;
}
