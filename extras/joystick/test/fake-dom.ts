// A minimal fake DOM, WebSocket and virtual clock: just enough to run the
// panel's real code (nipplejs included) in a Node vm context, as the page
// loads it, and the steps every test takes with such a page.
// Nothing here is a test; the tests drive it.
//
// The page is read from index.html. Its inline classic scripts run first, in
// page order, as a browser runs them before the page is parsed; then the
// panel, which global-setup.ts built once for the run from page-entry.ts,
// as one script whose exports are __panel. The build leaves Blockly out
// (blockly-stub.ts), so the page runs its path without the block editor.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { inject } from "vitest";
import { lookBlocks } from "./css.ts";
import { NAMES, telemetry } from "./firmware.ts";
import { PANEL_ROOT } from "./harness.ts";
import type { RegisterSWOptions } from "vite-plugin-pwa/types";

// The panel, compiled once for every page this process loads.
let panelScript: vm.Script | null = null;
const panel = () => (panelScript ??= new vm.Script(fs.readFileSync(inject("pageBundle"), "utf8"), { filename: "panel.js" }));

/* --- clock ---------------------------------------------------------------- */

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms?: number): number;
  setInterval(fn: () => void, ms?: number): number;
  clear(id: number): void;
  pending(): number;
  advance(ms: number): void;
}

interface Timer {
  at: number;
  fn: () => void;
}

function makeClock(): Clock {
  let now = 1000;
  let nextId = 1;
  const timers = new Map<number, Timer>();
  const clock: Clock = {
    now: () => now,
    setTimeout(fn, ms = 0) { const id = nextId++; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    // Due every ms (1 at the least), under one id, until cleared: each run
    // schedules the next before it calls fn, which may clear it.
    setInterval(fn, ms = 0) {
      const id = nextId++;
      const every = Math.max(1, ms);
      const schedule = () => timers.set(id, { at: now + every, fn: () => { schedule(); fn(); } });
      schedule();
      return id;
    },
    clear(id) { timers.delete(id); },
    pending() { return timers.size; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let best: [number, Timer] | null = null;
        for (const [id, t] of timers) if (t.at <= end && (!best || t.at < best[1].at || (t.at === best[1].at && id < best[0]))) best = [id, t];
        if (!best) break;
        const [id, t] = best;
        now = t.at;
        timers.delete(id);
        t.fn();
      }
      now = end;
    },
  };
  return clock;
}

/* --- elements ------------------------------------------------------------- */

// An element's inline style: a script sets plain properties directly
// (el.style.width) and custom ones through setProperty, as in a browser.
class Style_ {
  // The plain properties a script sets (el.style.width).
  [property: string]: unknown;
  #custom: Record<string, string> = {};
  setProperty(name: string, value: unknown): void { this.#custom[name] = String(value); }
  getPropertyValue(name: string): string { return this.#custom[name] || ""; }
}

// What is fired: the event's type and whatever the page or a test put on
// it (key, code, button, clientX...), as a browser's carry.
export interface FakeEventInit {
  type: string;
  bubbles?: boolean;
  target?: Node_;
  defaultPrevented?: boolean;
  preventDefault?(): void;
  [property: string]: unknown;
}

// What a listener is handed: the event as fired, with the
// stopPropagation() and stopImmediatePropagation() dispatch() gives every
// event.
export interface FakeEvent extends FakeEventInit {
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

// A file a test hands a file <input>, as the browser's picker would: its
// name and size, and its contents the way the page reads them.
export interface FakeFile {
  name: string;
  size: number;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

type Listener = (this: Node_, e: FakeEvent) => void;
type ListenerOptions = boolean | { capture?: boolean; once?: boolean; passive?: boolean } | undefined;

// One node of the page: an element, the document (Document_) or the window.
// The page's modules see it through the DOM's types, as each expects an
// element of its kind, and set on it what a browser's element of that kind
// holds (value, onclick, a style's width...), of the type the DOM gives
// it; at run time a node takes any of them. Its type declares those a test
// reads or sets, so a property a test misspells fails the type check.
export class Node_ {
  tagName: string;
  ownerDocument: Document_ | null;
  attributes: Record<string, string> = {};
  children: Node_[] = [];
  parentNode: Node_ | null = null;
  listeners: Record<string, Listener[]> = {};
  captureListeners: Record<string, Listener[]> = {};
  dataset: Record<string, string | undefined> = {};
  style = new Style_();
  _text = "";
  hidden = false;
  offsetLeft = 0;
  offsetTop = 0;
  _clientWidth = 0;
  _clientHeight = 0;
  // What the page sets that a test reads back, or sets itself. Each is
  // absent until one of them sets it, where a browser would say "" or false,
  // so a test that reads one allows for that (title() and attribute() fail
  // on one the page never set).
  declare title?: string;
  declare disabled?: boolean;
  declare checked?: boolean;
  // A <link>'s relation and address.
  declare rel?: string;
  declare href?: string;
  // An <input>'s text, or a <progress>'s value and its max.
  declare value?: string | number;
  declare max?: string | number;
  declare files?: FakeFile[];
  declare scrollTop?: number;
  declare scrollHeight?: number;
  // Blockly's text fields, or any element a test marks editable.
  declare isContentEditable?: boolean;
  // Set by a test on an SVG element whose coordinates the page maps a
  // pointer into.
  declare getScreenCTM?: () => { inverse(): unknown } | null;
  // Present (null) on <html> on a touch screen: the page asks whether
  // "ontouchstart" is in it.
  declare ontouchstart?: null;
  // A <dialog>'s state, as showModal() and close() keep it; set as one is made.
  declare open?: boolean;
  declare returnValue?: string;
  declare previouslyFocused?: Node_;
  // What the fake counts for a test where a browser would act: a
  // ResizeObserver watching the node, a file picker opened, and a scroll
  // into view and its options.
  declare resizeObserved?: boolean;
  declare pickerOpened?: number;
  declare scrolledIntoView?: number;
  declare scrollOptions?: ScrollIntoViewOptions;
  constructor(tag: string, doc: Document_ | null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    if (this.tagName === "DIALOG") { this.open = false; this.returnValue = ""; }
  }
  get id(): string { return this.attributes.id || ""; }
  set id(v: string) { this.attributes.id = v; }
  get className(): string { return this.attributes.class || ""; }
  set className(v: string) { this.attributes.class = v; }
  // The parent if it is an element: <html>'s is the document, which is none.
  get parentElement(): Node_ | null { return this.parentNode && this.parentNode.tagName !== "#DOCUMENT" ? this.parentNode : null; }
  get offsetParent(): Node_ | null { return this.parentNode; }
  get textContent(): string { return this._text; }
  set textContent(v: unknown) { this._text = String(v); }
  // As in a browser, an element inside a hidden (display: none) ancestor has
  // no layout box and measures 0: a stick's box in a hidden tab among them.
  get rendered(): boolean { for (let n: Node_ | null = this; n && n.tagName !== "#DOCUMENT"; n = n.parentNode) if (n.hidden) return false; return true; }
  get clientWidth(): number { return this.rendered ? this._clientWidth : 0; }
  set clientWidth(v: number) { this._clientWidth = v; }
  get clientHeight(): number { return this.rendered ? this._clientHeight : 0; }
  set clientHeight(v: number) { this._clientHeight = v; }
  setAttribute(n: string, v: unknown): void { this.attributes[n] = String(v); }
  getAttribute(n: string): string | null { return n in this.attributes ? this.attributes[n]! : null; }
  hasAttribute(n: string): boolean { return n in this.attributes; }
  removeAttribute(n: string): void { delete this.attributes[n]; }
  // A node already in the page moves, as in a browser: it leaves its old parent.
  appendChild(c: Node_): Node_ { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
  remove(): void { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
  // As in a browser, only a child can be removed.
  removeChild(c: Node_): Node_ { if (c.parentNode !== this) throw new Error("removeChild() of a node that is not a child"); c.remove(); return c; }
  // A listener for the capture phase (a third argument of true, or
  // {capture: true}) runs on the way down to the target, before any on the
  // way back up.
  addEventListener(t: string, f: Listener, options?: ListenerOptions): void {
    const list = options === true || (typeof options === "object" && options.capture) ? this.captureListeners : this.listeners;
    (list[t] = list[t] || []).push(f);
  }
  removeEventListener(t: string, f: Listener, options?: ListenerOptions): void {
    const list = options === true || (typeof options === "object" && options.capture) ? this.captureListeners : this.listeners;
    list[t] = (list[t] || []).filter((g) => g !== f);
  }
  dispatchEvent(e: FakeEventInit): boolean { dispatch(this, e); return true; }
  // As in a browser, focus() does nothing on an element with no layout box
  // or a disabled one, and, while a modal <dialog> is open, on anything
  // outside it: the rest of the page is inert.
  focus(): void {
    const doc = this.ownerDocument;
    if (!doc || !this.rendered || this.disabled || (doc.__modal && !doc.__modal.contains(this))) return;
    doc.activeElement = this;
  }
  // A <dialog>, as a browser's: showModal() opens it, makes the rest of the
  // page inert, and focuses its autofocus control, remembering what had the
  // focus; close(value) shuts an open one, setting returnValue when given
  // one, and gives the focus back to what had it, or to the body if that
  // has no layout box now (a menu item hidden meanwhile). "close" follows as
  // a task of its own. Escape is a close() with no value, which leaves
  // returnValue as it was.
  showModal(): void {
    if (this.tagName !== "DIALOG" || this.open) throw new Error("showModal() on a closed <dialog> only");
    const doc = this.ownerDocument!;
    this.open = true;
    this.previouslyFocused = doc.activeElement;
    doc.__modal = this;
    (all(this).find((n) => n.hasAttribute("autofocus")) || this).focus();
  }
  close(value?: unknown): void {
    if (!this.open) return;
    const doc = this.ownerDocument!;
    this.open = false;
    if (value !== undefined) this.returnValue = String(value);
    doc.__modal = null;
    const back = this.previouslyFocused;
    doc.activeElement = back && back.rendered && doc.contains(back) ? back : doc.body;
    setImmediate(() => dispatch(this, { type: "close", bubbles: false }));
  }
  // As in a browser, blur() hands the focus back to the body, if it had it.
  blur(): void {
    const doc = this.ownerDocument;
    if (doc && doc.activeElement === this) doc.activeElement = doc.body;
  }
  // As in a browser, click() fires a click that bubbles. A file <input>'s
  // picker is the browser's: here a test counts the clicks (pickerOpened)
  // and fires "change" itself.
  click(): void {
    if (this.tagName === "INPUT" && this.getAttribute("type") === "file") this.pickerOpened = (this.pickerOpened || 0) + 1;
    dispatch(this, { type: "click", bubbles: true, preventDefault() {} });
  }
  // As in a browser, an element with no layout box scrolls nowhere.
  scrollIntoView(options?: ScrollIntoViewOptions): void {
    if (!this.rendered) return;
    this.scrolledIntoView = (this.scrolledIntoView || 0) + 1;
    this.scrollOptions = options;
  }
  contains(other: Node_ | null): boolean { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  closest(selector: string): Node_ | null { const test = parseSelector(selector); for (let n: Node_ | null = this; n && n.tagName !== "#DOCUMENT"; n = n.parentNode) if (test(n)) return n; return null; }
  querySelectorAll(selector: string): Node_[] { const test = parseSelector(selector); return all(this).slice(1).filter(test); }
  querySelector(selector: string): Node_ | null { return this.querySelectorAll(selector)[0] || null; }
  // As in a browser, an element with no layout box has no rects, and an
  // empty bounding rect. Laid out, it sits at the sum of its own and its
  // ancestors' offsets: a test moves one by changing offsetLeft/offsetTop.
  // One a script positions absolutely (style.position) sits where its
  // inline left and top (px, or % of its parent's size) and margins put it
  // in its parent, which the page positions for it: no transform moves it.
  getClientRects(): object[] { return this.rendered ? [{}] : []; }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    const style = this.style;
    if (this.rendered && style.position === "absolute" && this.parentNode) {
      const parent = this.parentNode.getBoundingClientRect();
      return {
        left: parent.left + length(style.left, parent.width) + length(style.marginLeft, parent.width),
        top: parent.top + length(style.top, parent.height) + length(style.marginTop, parent.width),
        width: this.clientWidth,
        height: this.clientHeight,
      };
    }
    let left = 0;
    let top = 0;
    if (this.rendered) for (let n: Node_ | null = this; n; n = n.offsetParent) { left += n.offsetLeft; top += n.offsetTop; }
    return { left, top, width: this.clientWidth, height: this.clientHeight };
  }
}

// The document: the page's root, the element with the focus, the open
// modal <dialog>, and what went wrong while the page ran.
export class Document_ extends Node_ {
  readonly documentElement: Node_;
  readonly head: Node_;
  readonly body: Node_;
  activeElement: Node_;
  // The <dialog> showModal() opened, outside which the page is inert.
  __modal: Node_ | null = null;
  // What a listener threw or the page reported: page.errors.
  readonly __errors: unknown[] = [];
  constructor() {
    super("#document", null);
    this.documentElement = new Node_("html", this);
    this.documentElement.parentNode = this; // bubble html -> document
    this.head = new Node_("head", this);
    this.body = new Node_("body", this);
    this.activeElement = this.body;
  }
  getElementById(id: string | null): Node_ | null { return all(this.documentElement).find((n) => n.id === id) || null; }
  createElement(tag: string): Node_ { return new Node_(tag, this); }
  createElementNS(_ns: string, tag: string): Node_ { return new Node_(tag, this); }
  override querySelector(selector: string): Node_ | null { return this.documentElement.querySelector(selector); }
}

// An inline length a script set: px, or % of the size given (a margin's
// percentages are of the width, as in CSS); none is 0.
function length(value: unknown, of: number): number {
  if (value === undefined || value === "" || value === "0") return 0;
  const m = String(value).match(/^(-?[\d.]+)(px|%)$/);
  if (!m) throw new Error(`fake-dom: unsupported length "${value}"`);
  return m[2] === "%" ? (Number(m[1]) / 100) * of : Number(m[1]);
}

// A test for one compound selector -- a tag, #id, .class, [attr] or
// [attr="value"], in any combination -- which is all the panel asks of
// closest() and querySelectorAll(). Anything more (a combinator,
// a list, a pseudo-class) throws, rather than match the wrong elements.
function parseSelector(selector: string): (n: Node_) => boolean {
  const parts: Array<(n: Node_) => boolean> = [];
  const re = /^(?:([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\])/;
  let rest = selector.trim();
  while (rest) {
    const m = rest.match(re);
    if (!m) throw new Error(`fake-dom: unsupported selector "${selector}"`);
    const [, tag, id, cls, attr, value] = m;
    if (tag) parts.push((n) => n.tagName === tag.toUpperCase());
    else if (id) parts.push((n) => n.id === id);
    else if (cls) parts.push((n) => (n.getAttribute("class") || "").split(/\s+/).includes(cls));
    else if (attr) parts.push((n) => (value === undefined ? n.hasAttribute(attr) : n.getAttribute(attr) === value));
    rest = rest.slice(m[0].length);
  }
  return (n) => typeof n.getAttribute === "function" && parts.every((test) => test(n));
}

// Listener exceptions are reported, not propagated, as in a browser. An event
// travels the target's ancestors as they are when it fires, so one on a node
// taken out of the page (a stick's knob rebuilt under a thumb) never reaches
// the document, as in a browser: down from the top through the capture
// listeners, then at the target, then back up through the others if it
// bubbles. stopPropagation() ends the trip after the node it was called on,
// as Blockly's workspace does to every press; stopImmediatePropagation()
// ends it at once, so no other listener of that node runs either, its
// listeners for the other phase at the target among them. Its target is
// the node it was fired at, unless the test gave it another; a real Event
// the page dispatches keeps its own (null: nothing here sets it).
function dispatch(target: Node_, init: FakeEventInit): FakeEvent {
  if (init.target === undefined) init.target = target;
  let stopped = false;
  let halted = false;
  const e: FakeEvent = Object.assign(init, {
    stopPropagation: () => { stopped = true; },
    stopImmediatePropagation: () => { stopped = halted = true; },
  });
  const path: Node_[] = [];
  for (let n: Node_ | null = target; n; n = n.parentNode) path.push(n);
  const run = (node: Node_, listeners: Record<string, Listener[]>) => {
    for (const f of (listeners[e.type] || []).slice()) {
      if (halted) return;
      try { f.call(node, e); } catch (err) { (target instanceof Document_ ? target : found(target.ownerDocument, `${target.tagName}'s document`)).__errors.push(err); }
    }
  };
  for (let i = path.length - 1; i > 0 && !stopped; i--) run(path[i]!, path[i]!.captureListeners);
  if (!stopped) {
    run(target, target.captureListeners);
    run(target, target.listeners);
  }
  const bubbles = e.bubbles !== false;
  for (let i = 1; i < path.length && bubbles && !stopped; i++) run(path[i]!, path[i]!.listeners);
  return e;
}

/* --- HTML ----------------------------------------------------------------- */

const VOID = new Set(["meta", "input", "br", "img", "link", "hr"]);

// Returns the inline classic scripts, in page order; the module script is
// the panel, which loadPage() runs from its build.
function parseHtml(html: string, doc: Document_): string[] {
  // Drop comments and the contents of <style>/<script>; the scripts are run separately.
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");
  html = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/g, "<$1></$1>");
  const root = doc.documentElement;
  let cur: Node_ = root;
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) { if (cur !== root && m[4].trim()) cur._text += m[4].trim(); continue; }
    const [, close, tagRaw = "", rest = ""] = m;
    const tag = tagRaw.toLowerCase();
    if (tag === "html" || tag === "!doctype") continue;
    if (close) { if (tag !== "html") cur = cur.parentNode || root; continue; }
    const el = tag === "body" ? doc.body : tag === "head" ? doc.head : new Node_(tag, doc);
    for (const a of rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
      const [, name = "", value = ""] = a;
      el.attributes[name] = value;
      if (name.startsWith("data-")) el.dataset[name.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = value;
      if (name === "hidden") el.hidden = true;
      if (name === "value") el.value = value;
    }
    if (el !== doc.body && el !== doc.head) cur.appendChild(el);
    else if (!el.parentNode) root.appendChild(el);
    const selfClosing = /\/\s*$/.test(rest);
    if (!VOID.has(tag) && !selfClosing) cur = el;
  }
  return scripts;
}

export function all(node: Node_, out: Node_[] = []): Node_[] { out.push(node); node.children.forEach((c) => all(c, out)); return out; }

/* --- the look's tokens -------------------------------------------------------- */

// css/looks.css, and then `extra` (CSS in the same shape), as a map from a
// look's id to the tokens its block declares; the default block's are under
// ":root" too. Custom properties only: all a script reads of a look.
type Tokens = Record<string, string>;

function readLooks(extra: string): Map<string, Tokens> {
  const looks = new Map<string, Tokens>();
  for (const { selector, id, declared } of lookBlocks(extra)) {
    const tokens = Object.fromEntries([...declared].filter(([name]) => name.startsWith("--")));
    const keys = selector.split(",").some((each) => each.trim() === ":root") ? [":root", id] : [id];
    for (const key of keys) looks.set(key, { ...looks.get(key), ...tokens });
  }
  return looks;
}

// getComputedStyle(element), as far as the look's tokens go. A custom
// property inherits, so a token's value is the one declared by the nearest
// data-look at or above element that has a block, else :root's (<html> is
// :root), with each var() in it taken where it was declared. An unknown
// token, or an element out of the page, gives "", as in a browser.
function lookStyle(looks: Map<string, Tokens>, element: Node_): { getPropertyValue(name: string): string } {
  const value = (name: string, from: Node_ | null): string => {
    for (let n = from; n && n.tagName !== "#DOCUMENT"; n = n.parentNode) {
      const look = looks.get(n.getAttribute("data-look") ?? "");
      let declared = look && look[name];
      if (declared === undefined && n.tagName === "HTML") declared = looks.get(":root")?.[name];
      const at = n;
      if (declared !== undefined) return declared.replace(/var\((--[\w-]+)\)/g, (_, ref: string) => value(ref, at));
    }
    return "";
  };
  return { getPropertyValue: (name) => value(name, element) };
}

/* --- WebSocket -------------------------------------------------------------- */

type SocketListener = (e: { type: string; [property: string]: unknown }) => void;

// The page's socket, and the server's side of it for a test.
export class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  url: string;
  readyState = 0;
  // Text frames, as the panel's JSON, and when each went.
  sent: string[] = [];
  sentAt: number[] = [];
  // Binary frames: a firmware update's pieces.
  binary: Uint8Array[] = [];
  closeCalls = 0;
  listeners: Record<string, SocketListener[]> = {};
  readonly #clock: Clock;
  constructor(url: string, clock: Clock) {
    this.url = url;
    this.#clock = clock;
  }
  addEventListener(t: string, f: SocketListener): void { (this.listeners[t] = this.listeners[t] || []).push(f); }
  emit(t: string, e: Record<string, unknown> = {}): void { (this.listeners[t] || []).forEach((f) => f({ type: t, ...e })); }
  // Text frames in sent, as the panel's JSON; binary ones (a firmware
  // update's pieces) apart in binary, each a copy of the bytes the view
  // covered, so moves() reads JSON only.
  send(d: string | ArrayLike<number>): void {
    if (this.readyState !== 1) throw new Error("send on non-open socket");
    if (typeof d === "string") { this.sent.push(d); this.sentAt.push(this.#clock.now()); } else this.binary.push(Uint8Array.from(d));
  }
  // Like a browser: close() is asynchronous; 'close' arrives later.
  close(): void {
    this.closeCalls++;
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.#clock.setTimeout(() => { this.readyState = 3; this.emit("error"); this.emit("close"); }, 50);
  }
  // test helpers (the "server side")
  serverOpen(): void { this.readyState = 1; this.emit("open"); }
  serverMsg(o: unknown): void { this.emit("message", { data: typeof o === "string" ? o : JSON.stringify(o) }); }
  serverDrop(): void { this.readyState = 3; this.emit("error"); this.emit("close"); }
  // Every text frame sent, parsed: JSON the test reads as it knows it.
  moves(): any[] { return this.sent.map((s) => JSON.parse(s)); }
}

// The page's WebSocket: each one it opens runs on the page's clock and
// joins the page's sockets, newest last.
function makeWebSocketClass(clock: Clock, sockets: FakeSocket[]) {
  return class WebSocket extends FakeSocket {
    constructor(url: string) {
      super(url, clock);
      sockets.push(this);
    }
  };
}

/* --- the screen kept awake ------------------------------------------------- */

// navigator.wakeLock, as a browser gives it, and what the page asked of it:
// how many locks it requested and how many were released (by the page, or
// by the browser as the page hid), and how many it holds now. "ok" grants
// each request, as a page from this computer is granted one; "rejects"
// refuses each, as headless Chromium refuses a page opened from disk. A
// hidden page's request is refused, as a browser refuses it, and drop()
// lets go of every lock, as a browser does when the page is hidden: each
// says "release" to its listeners.
type WakeLockMode = "ok" | "rejects" | "none";
class FakeSentinel {
  readonly type = "screen";
  released = false;
  readonly #listeners: Array<() => void> = [];
  readonly #lock: FakeWakeLock;
  constructor(lock: FakeWakeLock) { this.#lock = lock; }
  addEventListener(type: string, fn: () => void): void { if (type === "release") this.#listeners.push(fn); }
  release(): Promise<void> {
    if (!this.released) {
      this.released = true;
      this.#lock.releases++;
      this.#listeners.forEach((fn) => fn());
    }
    return Promise.resolve();
  }
}
export class FakeWakeLock {
  requests = 0;
  releases = 0;
  readonly #granted: FakeSentinel[] = [];
  readonly #mode: WakeLockMode;
  readonly #doc: Document_;
  constructor(mode: WakeLockMode, doc: Document_) {
    this.#mode = mode;
    this.#doc = doc;
  }
  get held(): number { return this.#granted.filter((s) => !s.released).length; }
  request(type: string): Promise<FakeSentinel> {
    this.requests++;
    if (this.#mode === "rejects" || this.#doc.hidden || type !== "screen") {
      return Promise.reject(Object.assign(new Error("Wake Lock permission request denied"), { name: "NotAllowedError" }));
    }
    const sentinel = new FakeSentinel(this);
    this.#granted.push(sentinel);
    return Promise.resolve(sentinel);
  }
  drop(): void { this.#granted.forEach((s) => void s.release()); }
}

/* --- full screen ------------------------------------------------------------ */

// The Fullscreen API, as a browser gives it on the document and its root,
// and what the page asked of it. "ok" grants each request and each exit;
// "rejects" refuses each request, as a browser refuses one that no press
// started, or a frame that may not; "none" has no fullscreenEnabled, as
// iPhone Safari has none. A grant or an exit sets fullscreenElement, then
// fires fullscreenchange on the document, before its promise settles.
// leave() is the browser's own way out (Escape).
type FullscreenMode = "ok" | "rejects" | "none";
export class FakeFullscreen {
  requests = 0;
  exits = 0;
  readonly #doc: Document_ & { fullscreenElement?: Node_ | null };
  readonly #mode: FullscreenMode;
  constructor(mode: FullscreenMode, doc: Document_) {
    this.#mode = mode;
    this.#doc = doc;
    if (mode === "none") return;
    Object.assign(doc, { fullscreenEnabled: true, fullscreenElement: null, exitFullscreen: () => this.#exit() });
    Object.assign(doc.documentElement, { requestFullscreen: () => this.#request() });
  }
  get full(): boolean { return Boolean(this.#doc.fullscreenElement); }
  leave(): void { this.#set(null); }
  #request(): Promise<void> {
    this.requests++;
    if (this.#mode === "rejects") return Promise.reject(new TypeError("Permissions check failed"));
    this.#set(this.#doc.documentElement);
    return Promise.resolve();
  }
  #exit(): Promise<void> {
    this.exits++;
    if (!this.full) return Promise.reject(new TypeError("Not in fullscreen mode"));
    this.#set(null);
    return Promise.resolve();
  }
  #set(element: Node_ | null): void {
    if ((this.#doc.fullscreenElement ?? null) === element) return;
    this.#doc.fullscreenElement = element;
    dispatch(this.#doc, { type: "fullscreenchange", bubbles: false });
  }
}

/* --- page ------------------------------------------------------------------- */

// What a test fires bubbles, as most of a browser's events do, but for
// these, which a browser fires at each element the pointer enters or
// leaves and no further: a mouse passing over a button tells the document
// nothing.
const STAYS = new Set(["pointerenter", "pointerleave", "mouseenter", "mouseleave"]);

// storage: "ok" (a working localStorage, `store` holds its contents), "null"
// (the global is null) or "throws" (reading the global throws, as with site
// data blocked). stored: what "ok" storage holds before the page loads.
// frames: give the page requestAnimationFrame, a frame every frameMs (16) ms
// of the clock, and a ResizeObserver whose callbacks page.resized() runs
// (nothing here lays the page out to notice a change); what it observes is
// marked resizeObserved. Off by default, so
// that no other test's clock runs the simulator's view. A large frameMs is a
// throttled display: a pane out of view, where timers still run on time.
// looks: CSS in css/looks.css's shape, read after it, for a test that needs
// looks of its own: colours it can tell apart whatever the file holds.
// blockly: "loading" (the block editor never comes, as over a slow link),
// "fails" (it failed to load) or "broken" (it loaded, but nothing the panel
// calls on it is there), the last two learnt once the page's promises
// settle: await flush(). served: the page's address, by default a file on
// disk, as the operator opens the built page. wakeLock: navigator.wakeLock
// "ok" or "rejects" (FakeWakeLock), or "none", as a browser without it.
// fullscreen: the Fullscreen API "ok" or "rejects" (FakeFullscreen), or
// "none", as a browser without it.
export interface PageOptions {
  touch?: boolean;
  storage?: "ok" | "null" | "throws";
  stored?: Record<string, string>;
  stickSize?: number;
  frames?: boolean;
  frameMs?: number;
  looks?: string;
  blockly?: "loading" | "fails" | "broken";
  served?: string;
  wakeLock?: WakeLockMode;
  fullscreen?: FullscreenMode;
}

// A page, and what a test drives it by.
export interface Page {
  doc: Document_;
  win: Node_;
  clock: Clock;
  sockets: FakeSocket[];
  store: Record<string, string>;
  // The page's element of that id; a test that names one the page lacks
  // fails there, saying which.
  $(id: string | null): Node_;
  firstPaintThemeColor: string | null;
  // Code run in the page: whatever it evaluates to, of the page's own types,
  // which the test reads as it knows them.
  evalIn(code: string): any;
  fire(target: Node_, type: string, props?: Record<string, unknown>): FakeEvent;
  errors: unknown[];
  resized(): void;
  // The options of each registerSW call the page made, and how often the
  // page called the function it returned (pwa-register-stub.ts).
  readonly registered: RegisterSWOptions[];
  readonly updatesForced: number;
  // navigator.wakeLock, and what the page asked of it (with "none" it
  // counts nothing, the page having no way to ask).
  readonly wakeLock: FakeWakeLock;
  // The Fullscreen API, and what the page asked of it.
  readonly fullscreen: FakeFullscreen;
}

export function loadPage({ touch = true, storage = "ok", stored = {}, stickSize = 230, frames = false, frameMs = 16, looks = "", blockly = "loading", served = "file:///home/operator/rover/extras/joystick/dist/index.html", wakeLock = "none", fullscreen = "none" }: PageOptions = {}): Page {
  const clock = makeClock();
  const sockets: FakeSocket[] = [];

  const doc = new Document_();
  if (touch) doc.documentElement.ontouchstart = null;

  const html = fs.readFileSync(path.join(PANEL_ROOT, "index.html"), "utf8");
  const scripts = parseHtml(html, doc);

  // The two sticks' boxes, laid out at one size.
  const stick = found(doc.getElementById("stick"), "index.html's #stick");
  const pivotStick = found(doc.getElementById("pivotStick"), "index.html's #pivotStick");
  for (const box of [stick, pivotStick]) { box.clientWidth = stickSize; box.clientHeight = stickSize; }

  // The window: a browser's with Pointer Events, never scrolled, and its
  // own timers, on the page's clock.
  const win = Object.assign(new Node_("#window", doc), {
    PointerEvent: class PointerEvent {},
    scrollX: 0,
    scrollY: 0,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clear,
    setInterval: clock.setInterval,
    clearInterval: clock.clear,
  });

  const store: Record<string, string> = { ...stored };
  let localStorage: { getItem(k: string): string | null; setItem(k: string, v: unknown): void } | null = null;
  if (storage === "ok") localStorage = { getItem: (k) => (k in store ? store[k]! : null), setItem: (k, v) => { store[k] = String(v); } };

  const WebSocket = makeWebSocketClass(clock, sockets);
  const lookBlocks = readLooks(looks);
  const ctx: Record<string, unknown> = {
    document: doc, window: win, WebSocket, Event,
    // A warning or an error on the console is the page's: what went wrong
    // in a library that says so only there.
    console: {
      log: console.log, info: console.info, debug: console.debug,
      warn: (...said: unknown[]) => doc.__errors.push(new Error(`console.warn: ${said.join(" ")}`)),
      error: (...said: unknown[]) => doc.__errors.push(new Error(`console.error: ${said.join(" ")}`)),
    },
    location: new URL(served),
    // A program run's waits are aborted through one (src/program.ts).
    AbortController,
    // No global setInterval: the panel's own code repeats on none (the
    // Driver sets a timeout per send), and a script that started to would
    // fail here. nipplejs polls on the window's (above), and clears its
    // timer with the global clearInterval.
    setTimeout: clock.setTimeout, clearTimeout: clock.clear, clearInterval: clock.clear,
    performance: { now: clock.now },
    // As in a browser: report an error without throwing it. Collected, so a
    // test that expects no errors sees one a listener raised.
    reportError: (err: unknown) => doc.__errors.push(err),
    getComputedStyle: (element: Node_) => lookStyle(lookBlocks, element),
    // A firmware update hashes the password's UTF-8, and draws its nonce.
    TextEncoder,
    crypto: { getRandomValues: <T extends ArrayBufferView | null>(array: T) => webcrypto.getRandomValues(array as never) as T },
  };
  if (storage !== "throws") ctx.localStorage = localStorage;
  const fakeWakeLock = new FakeWakeLock(wakeLock, doc);
  ctx.navigator = wakeLock === "none" ? {} : { wakeLock: fakeWakeLock };
  const fakeFullscreen = new FakeFullscreen(fullscreen, doc);
  const resizeCallbacks: Array<(entries: unknown[]) => void> = [];
  // nipplejs's one frame, by the name the tests' build gives it
  // (global-setup.ts): on every page, where requestAnimationFrame is only on
  // one with frames.
  ctx.__nippleFrame = (fn: (now: number) => void) => clock.setTimeout(() => fn(clock.now()), frameMs);
  if (frames) {
    ctx.requestAnimationFrame = (fn: (now: number) => void) => clock.setTimeout(() => fn(clock.now()), frameMs);
    ctx.cancelAnimationFrame = clock.clear;
    ctx.ResizeObserver = class {
      constructor(fn: (entries: unknown[]) => void) { resizeCallbacks.push(fn); }
      observe(target: Node_) { target.resizeObserved = true; }
      unobserve() {}
      disconnect() {}
    };
  }
  ctx.__blockly = blockly;
  vm.createContext(ctx);
  if (storage === "throws") {
    // As Chrome/Firefox with site data blocked: merely reading the global throws.
    vm.runInContext(`Object.defineProperty(globalThis, "localStorage", { configurable: true,
      get() { const e = new Error("The operation is insecure."); e.name = "SecurityError"; throw e; } });`, ctx);
  }

  scripts.forEach((code, i) => vm.runInContext(code, ctx, { filename: `index.html, inline script ${i + 1}` }));
  // The browser's bar as index.html's inline scripts leave it, before the
  // panel's module runs: the first paint's.
  const firstPaintThemeColor = doc.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null;
  panel().runInContext(ctx);

  const $ = (id: string | null): Node_ => {
    const element = doc.getElementById(id);
    if (!element) throw new Error(`index.html has no #${id}`);
    return element;
  };
  const page: Page = {
    doc, win, clock, sockets, store, $, firstPaintThemeColor,
    // Code run in the page's global scope inside with (__panel), so that
    // every module's exports (page-entry.ts) are in reach by their bare
    // names, as a test names them, while a global the code sets
    // (globalThis.__end = ...) stays for the next evalIn() to read.
    evalIn: (code) => vm.runInContext(`with (__panel) {\n${code}\n}`, ctx),
    fire(target, type, props = {}) {
      return dispatch(target, { type, bubbles: !STAYS.has(type), defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props });
    },
    errors: doc.__errors,
    resized: () => resizeCallbacks.forEach((fn) => fn([])),
    get registered() { return (ctx.__registered as RegisterSWOptions[] | undefined) ?? []; },
    get updatesForced() { return (ctx.__updatesForced as number | undefined) ?? 0; },
    wakeLock: fakeWakeLock,
    fullscreen: fakeFullscreen,
  };
  return page;
}

/* --- driving a page --------------------------------------------------------- */

// What a test has just established is there (an element, a match, a
// table's row), or a failure saying what was missing.
export function found<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`not found: ${what}`);
  return value;
}

// The title the page gave an element, or a failure naming the element where
// it gave none: a check that a title says something, or does not, never
// passes on one the page forgot.
export const title = (el: Node_): string => found(el.title, `a title on ${el.id || el.tagName}`);
// The same for an attribute the page set (an SVG element's title among them).
export const attribute = (el: Node_, name: string): string => found(el.getAttribute(name), `${name} on ${el.id || el.tagName}`);

// One turn of Node's event loop: every promise that can settle, settles.
export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// Type a host, press Connect and open the socket from the server's side;
// returns the fake socket.
export function connectOpen(page: Page, host = "10.0.0.7"): FakeSocket {
  page.$("host").value = host;
  page.fire(page.$("connect"), "click");
  const ws = found(page.sockets[page.sockets.length - 1], "the socket Connect opened");
  ws.serverOpen();
  return ws;
}

// A page whose link is up and has had its first telemetry frame: unless
// told otherwise, a rover's at rest in manual mode.
export function connected(frame: Record<string, unknown> = telemetry({ mode: "MANUAL" }), options?: PageOptions): { page: Page; ws: FakeSocket } {
  const page = loadPage(options);
  const ws = connectOpen(page);
  ws.serverMsg(frame);
  return { page, ws };
}

// The moves the page sent, by name, from its from'th text frame on; and how
// many text frames it has sent.
export const names = (ws: FakeSocket, from = 0): string[] => ws.moves().slice(from).map((m) => NAMES[m.move]);
export const count = (ws: FakeSocket): number => ws.sent.length;

/* --- the sticks ------------------------------------------------------------- */

const classes = (node: Node_): string[] => (node.getAttribute("class") || "").split(/\s+/);

// What nipplejs built in a stick's box (the translate stick's unless
// another is given) to draw the stick in, the newest last: a rebuild puts
// a new one in the old one's place.
export function sticksBuilt(box: Node_): Node_[] {
  return box.children.filter((n) => classes(n).includes("joystick"));
}
export function stickBuilt(page: Page, box: Node_ = page.$("stick")): Node_ {
  return found(sticksBuilt(box).at(-1), `the stick built in #${box.id}`);
}

// The stick's knob ("front") or the ring it travels in ("back").
function stickPart(page: Page, box: Node_, part: "front" | "back"): Node_ {
  return found(stickBuilt(page, box).children.find((n) => classes(n).includes(part)), `the stick's .${part} in #${box.id}`);
}

// How far a push reaches full deflection from the stick's centre, in px:
// the travel the stick was built with, half the size nipplejs was given,
// which it writes as its ring's width.
export function reach(page: Page, box: Node_ = page.$("stick")): number {
  const width = String(stickPart(page, box, "back").style.width);
  return Number(found(width.match(/^([\d.]+)px$/), `a size in px: '${width}'`)[1]) / 2;
}

// Where the knob is drawn, from the stick's centre, in px: 0, 0 at rest.
export function knob(page: Page, box: Node_ = page.$("stick")): { x: number; y: number } {
  const transform = String(stickPart(page, box, "front").style.transform);
  const [, x, y] = found(transform.match(/^translate\((\S+)px,\s*(\S+)px\)$/), `a translate: '${transform}'`);
  return { x: Number(x), y: Number(y) };
}

// What the knob and its ring are painted in, as CSS backgrounds.
export function stickPaint(page: Page, box: Node_ = page.$("stick")): { knob: string; ring: string } {
  return { knob: String(stickPart(page, box, "front").style.background), ring: String(stickPart(page, box, "back").style.background) };
}

// The stick's centre on the page now.
function centreOf(box: Node_): { x: number; y: number } {
  const { left, top, width, height } = box.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

// A thumb on a stick, the translate stick's unless another box is given,
// as Pointer Events report a touch: the pointer id given, each event at the
// box, which bubbles to the document. (dx, dy) is from the stick's centre
// where it was when the thumb pressed, so a thumb resting on a stick that
// has moved since stays where it was on the screen.
export function stickTouch(page: Page, id = 0, box: Node_ = page.$("stick")) {
  let at: { x: number; y: number } | null = null;
  let last = { dx: 0, dy: 0 };
  const pointer = (type: string, dx: number, dy: number, extra: Record<string, unknown>) => {
    at ??= centreOf(box);
    last = { dx, dy };
    page.fire(box, type, { pointerId: id, pointerType: "touch", pageX: at.x + dx, pageY: at.y + dy, ...extra });
  };
  return {
    box,
    start(dx = 0, dy = 0) {
      at = null;
      pointer("pointerdown", dx, dy, { button: 0, buttons: 1 });
    },
    move(dx: number, dy: number) { pointer("pointermove", dx, dy, { button: -1, buttons: 1 }); },
    end() { pointer("pointerup", last.dx, last.dy, { button: 0, buttons: 0 }); },
    cancel() { pointer("pointercancel", last.dx, last.dy, { button: 0, buttons: 0 }); },
  };
}
export type StickTouch = ReturnType<typeof stickTouch>;

// A mouse on a stick, the translate stick's unless another box is given,
// as Pointer Events report one: pointer 1, pressed on the box, and moved
// and let go of on the document, as a drag that leaves the box is. (dx, dy)
// is from the stick's centre where it was as the button went down.
export function mouseStick(page: Page, box: Node_ = page.$("stick")) {
  let at: { x: number; y: number } | null = null;
  const point = (dx: number, dy: number) => {
    at ??= centreOf(box);
    return { pointerId: 1, pointerType: "mouse", pageX: at.x + dx, pageY: at.y + dy };
  };
  return {
    down(extra: Record<string, unknown> = {}) {
      at = null;
      page.fire(box, "pointerdown", { button: 0, buttons: 1, ...point(0, 0), ...extra });
    },
    move(dx: number, dy: number) { page.fire(page.doc, "pointermove", { button: -1, buttons: 1, ...point(dx, dy) }); },
    up() { page.fire(page.doc, "pointerup", { button: 0, buttons: 0, ...point(0, 0) }); },
  };
}

// A pointer, by its id, going down on an element (the main button unless
// extra says otherwise), and coming up off it (or the type given instead,
// pointercancel say).
export const press = (page: Page, el: Node_, pointerId: number, extra: Record<string, unknown> = {}): FakeEvent => page.fire(el, "pointerdown", { pointerId, button: 0, ...extra });
export const lift = (page: Page, el: Node_, pointerId: number, type = "pointerup"): FakeEvent => page.fire(el, type, { pointerId, button: 0 });

// A press of Rover | Simulator's segment for the simulator, or the rover.
export const toSimulator = (page: Page): FakeEvent => page.fire(page.$("target").children[1], "click");
export const toRover = (page: Page): FakeEvent => page.fire(page.$("target").children[0], "click");

// An answer to the question the page's dialog (#ask) asks: "yes" presses
// the button that names the action, "cancel" the other, and "escape"
// closes it with no answer at all. Its listeners run in the turn after.
export type Answer = "yes" | "cancel" | "escape";
export async function answer(page: Page, how: Answer): Promise<void> {
  if (how === "escape") page.$("ask").close();
  else page.fire(page.$(how === "yes" ? "askYes" : "askNo"), "click");
  await flush();
}

// ms of the page's clock in 16 ms frames, with the event loop's turns between
// them. sim, if given, is pumped a frame first, where the page has no
// requestAnimationFrame to do it.
export async function pageFrames(page: Page, ms: number, sim: { pump(ms: number): void } | null = null): Promise<void> {
  for (let t = 0; t < ms; t += 16) {
    if (sim) sim.pump(16);
    page.clock.advance(16);
    await flush();
  }
}
