// The keyboard (src/keys.ts): client/drive.py's keys on the panel, through
// the real page against fake-dom.ts's DOM, WebSocket and clock.
//
// Each test makes many small checks and reports every one that failed, not
// only the first, so one run shows the whole of a regression.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { loadPage, all, connectOpen, found, connected, names, count, stickTouch, toSimulator, type Page, type Node_ } from "./fake-dom.ts";
import { CODES, NAMES, telemetry } from "./firmware.ts";
import { REPO, checked } from "./harness.ts";

const { check, test } = checked("keys.test.ts");

/* --- helpers ------------------------------------------------------------- */

// A key going down, or up, at what has the focus (the body unless a test
// focuses something), as a browser fires it. Returns the event, to read
// whether the page cancelled it.
type KeyExtra = { target?: Node_; [property: string]: unknown };
function down(page: Page, key: string, extra: KeyExtra = {}) {
  return page.fire(extra.target || page.doc.activeElement, "keydown", { key, repeat: false, ...extra });
}
function up(page: Page, key: string, extra: KeyExtra = {}) {
  return page.fire(extra.target || page.doc.activeElement, "keyup", { key, ...extra });
}
const tap = (page: Page, key: string, extra?: KeyExtra) => { down(page, key, extra); up(page, key, extra); };

// Focus an element as a browser would, and make it the target of keys.
function focus(page: Page, element: Node_) {
  element.focus();
  return page.doc.activeElement === element;
}
// The address and Connect live in the link chip's popover, so a press on the
// chip comes first, as it does for the operator.
function openLink(page: Page) {
  if (page.$("linkPanel").hidden) page.fire(page.$("linkChip"), "click");
  return !page.$("linkPanel").hidden;
}

const toProgram = (page: Page) => page.fire(page.$("tabProgram"), "click");
const toDrive = (page: Page) => page.fire(page.$("tabDrive"), "click");

// drive.py's KEYS, as {key: move name}, read from the file itself.
function drivePyKeys() {
  const text = fs.readFileSync(path.join(REPO, "client", "drive.py"), "utf8");
  const table = text.match(/^KEYS = \{\n([\s\S]*?)^\}/m);
  assert.ok(table, "client/drive.py has a KEYS table");
  return Object.fromEntries([...table[1].matchAll(/^\s*"(.)": \((\w+),/gm)].map(([, key, move]) => [key, move]));
}

/* --- the keys ------------------------------------------------------------ */

test("keys: the panel's keys are drive.py's, and Options lists every one", () => {
  const page = loadPage();
  const drive = page.evalIn("Keyboard.DRIVE");
  const py = drivePyKeys();
  for (const [key, move] of Object.entries(py)) {
    if (key === " ") check(move === "STOP", `drive.py's space is ${move}`);
    else if (key === "t") check(move === "RESUME_AUTONOMOUS", `drive.py's t is ${move}`);
    else check(NAMES[drive[key]] === move, `${key}: the panel's ${NAMES[drive[key]]}, drive.py's ${move}`);
  }
  check(Object.keys(drive).every((key) => key in py), `a drive key drive.py lacks: ${Object.keys(drive)}`);
  const text = fs.readFileSync(path.join(REPO, "client", "drive.py"), "utf8");
  const step = text.match(/speed = max\(0, speed - (\d+)\)/);
  check(step && Number(step[1]) === page.evalIn("Keyboard.SPEED_STEP"), `drive.py steps its speed by ${step && step[1]}`);
  check(page.evalIn("Keyboard.SLOWER").join() === "-,_" && page.evalIn("Keyboard.FASTER").join() === "+,=",
    "- and + step the speed, and _ and = too, as in drive.py");

  // Options' list: a row per entry, its keys as caps, and every key the
  // panel takes among them.
  const rows = page.$("keyList").children;
  const legend = page.evalIn("Keyboard.LEGEND");
  check(rows.length === legend.length, `${rows.length} rows for ${legend.length} entries`);
  const caps = all(page.$("keyList")).filter((n) => n.tagName === "KBD").map((n) => n.textContent);
  for (const key of Object.keys(drive)) check(caps.includes(key.toUpperCase()), `Options lists ${key.toUpperCase()}: ${caps}`);
  for (const key of ["Space", "T", "−", "+"]) check(caps.includes(key), `Options lists ${key}: ${caps}`);
  check(rows.every((row) => row.children.map((n) => n.tagName).join() === "DT,DD"), "each row is a key and what it does");
  check(page.$("optionsPanel").getAttribute("data-keys") === "own", "Options keeps its keys while it has the focus");

  // The buttons the keys stand for say so to assistive technology.
  check(page.$("stop").getAttribute("aria-keyshortcuts") === "Space" && page.$("auto").getAttribute("aria-keyshortcuts") === "T"
    && page.$("ccw").getAttribute("aria-keyshortcuts") === "Q" && page.$("cw").getAttribute("aria-keyshortcuts") === "E",
    "Stop, Autonomous and the rotate buttons name their keys");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: each drive key drives while it is held, re-sent, and its release sends one STOP", () => {
  const { page, ws } = connected();
  const speed = Number(page.$("speed").value);
  for (const [key, move] of Object.entries(page.evalIn("Keyboard.DRIVE"))) {
    const from = count(ws);
    down(page, key);
    page.clock.advance(450);
    const sent = ws.moves().slice(from);
    check(sent.length === 3 && sent.every((m) => m.move === move && m.speed === speed && m.duration === page.evalIn("MOVE_DURATION_MS")),
      `${key}: held, ${JSON.stringify(sent)}`);
    up(page, key);
    page.clock.advance(1000);
    check(names(ws, from + 3).join() === "STOP", `${key}: let go, ${names(ws, from + 3)}`);
  }
  // A capital, Shift or Caps Lock, is the same key, and so is its release.
  const from = count(ws);
  down(page, "W");
  up(page, "w");
  down(page, "w");
  up(page, "W");
  check(names(ws, from).join() === "MOVE_FORWARD,STOP,MOVE_FORWARD,STOP", `W and w: ${names(ws, from)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: auto-repeat is not a press, and a key let go of drives again only from a fresh press", () => {
  const { page, ws } = connected();
  down(page, "w", { repeat: true });
  page.clock.advance(500);
  check(count(ws) === 0, `a repeat with nothing held: ${names(ws)}`);

  down(page, "w");
  down(page, "w", { repeat: true });
  down(page, "w", { repeat: true });
  page.clock.advance(150);
  check(names(ws).join() === "MOVE_FORWARD", `repeats change nothing: ${names(ws)}`);

  // Stop lets go of the key under the finger: its repeats do not take the
  // rover back, its keyup sends nothing, and a fresh press drives.
  page.fire(page.$("stop"), "click");
  const stopped = count(ws);
  down(page, "w", { repeat: true });
  page.clock.advance(500);
  up(page, "w");
  page.clock.advance(500);
  check(count(ws) === stopped, `after Stop: ${names(ws, stopped)}`);
  down(page, "w");
  check(names(ws, stopped).join() === "MOVE_FORWARD", `a fresh press: ${names(ws, stopped)}`);
  up(page, "w");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: the rotate button or key pressed last wins, and letting go hands back to the one still held", () => {
  const { page, ws } = connected();
  down(page, "w");
  down(page, "d");
  check(names(ws).join() === "MOVE_FORWARD,MOVE_RIGHT", `W then D strafes, one move at a time: ${names(ws)}`);
  up(page, "d");
  check(names(ws).slice(-1)[0] === "MOVE_FORWARD", `D let go: forward again, ${names(ws)}`);

  page.fire(page.$("ccw"), "pointerdown", { pointerId: 1, button: 0 });
  check(names(ws).slice(-1)[0] === "ROTATE_COUNTERCLOCKWISE", `a rotate button over a key: ${names(ws)}`);
  down(page, "e");
  check(names(ws).slice(-1)[0] === "ROTATE_CLOCKWISE", `a key over a rotate button: ${names(ws)}`);
  up(page, "e");
  check(names(ws).slice(-1)[0] === "ROTATE_COUNTERCLOCKWISE", `back to the button: ${names(ws)}`);
  page.fire(page.$("ccw"), "pointerup", { pointerId: 1, button: 0 });
  check(names(ws).slice(-1)[0] === "MOVE_FORWARD", `back to W: ${names(ws)}`);
  const from = count(ws);
  up(page, "w");
  page.clock.advance(1000);
  check(names(ws, from).join() === "STOP", `all let go: ${names(ws, from)}`);

  // A key wins over a held stick, which drives again when the key is let go.
  const stick = stickTouch(page);
  stick.start();
  stick.move(0, -80);
  down(page, "s");
  check(names(ws).slice(-2).join() === "MOVE_FORWARD,MOVE_BACKWARD", `the stick, then S over it: ${names(ws)}`);
  up(page, "s");
  check(names(ws).slice(-1)[0] === "MOVE_FORWARD", `S let go: the stick again, ${names(ws)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: Space stops and T toggles Autonomous, on either tab, as the buttons do", () => {
  // An exploring rover, nothing held: Space is still a STOP, as Stop is.
  const { page, ws } = connected(telemetry());
  const space = down(page, " ");
  check(space.defaultPrevented, "Space's keydown is cancelled: the page does not scroll");
  check(names(ws).join() === "STOP", `Space: ${names(ws)}`);
  down(page, " ", { repeat: true });
  check(names(ws).join() === "STOP", `a held Space stops once: ${names(ws)}`);
  check(up(page, " ").defaultPrevented, "and its keyup");
  // T presses the toggle: off while the rover still reports exploring.
  tap(page, "t");
  check(names(ws).join() === "STOP,STOP", `T on an exploring rover: ${names(ws)}`);
  ws.serverMsg(telemetry({ mode: "MANUAL" }));
  tap(page, "t");
  check(names(ws).join() === "STOP,STOP,RESUME_AUTONOMOUS", `T on a rover in manual: ${names(ws)}`);
  down(page, "t", { repeat: true });
  check(count(ws) === 3, `a held T asks once: ${names(ws)}`);

  // On the Program tab too, where Stop and Autonomous are as well.
  toProgram(page);
  tap(page, " ");
  tap(page, "T");
  check(names(ws, 3).join() === "STOP,RESUME_AUTONOMOUS", `on the Program tab: ${names(ws, 3)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: with Autonomous, Run or Connect focused, Space sends one STOP and clicks nothing", () => {
  const { page, ws } = connected(telemetry());
  check(openLink(page), "the link chip opened its popover");
  for (const id of ["auto", "connect"]) {
    const from = count(ws);
    check(focus(page, page.$(id)), `${id} took the focus`);
    const keydown = down(page, " ");
    const keyup = up(page, " ");
    check(keydown.defaultPrevented && keyup.defaultPrevented, `${id}: Space's keydown and keyup are cancelled, so the browser clicks nothing`);
    check(names(ws, from).join() === "STOP", `${id}: ${names(ws, from)}`);
  }
  toProgram(page);
  const run = page.$("programRun");
  run.disabled = false; // as with a program in the editor
  const from = count(ws);
  check(focus(page, run), "Run took the focus");
  check(down(page, " ").defaultPrevented && up(page, " ").defaultPrevented, "Run: Space is cancelled both ways");
  check(names(ws, from).join() === "STOP", `Run: ${names(ws, from)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: the drive and speed keys act on the Drive tab alone", () => {
  const { page, ws } = connected();
  toProgram(page);
  for (const key of ["w", "a", "s", "d", "q", "e"]) tap(page, key);
  tap(page, "+");
  page.clock.advance(500);
  check(count(ws) === 0, `off the Drive tab: ${names(ws)}`);
  check(page.$("speed").value === "64", `the speed: ${page.$("speed").value}`);
  toDrive(page);
  down(page, "w");
  check(names(ws).join() === "MOVE_FORWARD", `back on the Drive tab: ${names(ws)}`);
  up(page, "w");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: - and + step the speed as drive.py does, and a held key follows", () => {
  const { page, ws } = connected();
  const speed = page.$("speed");
  const out = page.$("speedOut");
  tap(page, "+");
  check(speed.value === "80" && out.textContent === "80", `+: ${speed.value}, shown ${out.textContent}`);
  tap(page, "=");
  check(speed.value === "96", `=: ${speed.value}`);
  tap(page, "-");
  tap(page, "_");
  check(speed.value === "64" && out.textContent === "64", `- and _: ${speed.value}, shown ${out.textContent}`);
  check(count(ws) === 0, `a change of speed alone sends nothing: ${names(ws)}`);

  down(page, "w");
  page.clock.advance(150);
  down(page, "+", { repeat: false });
  page.clock.advance(100);
  check(ws.moves().slice(-1)[0].speed === 80, `a held key takes the new speed: ${JSON.stringify(ws.moves())}`);
  up(page, "w");

  // At either end it stays there.
  for (let i = 0; i < 40; i++) tap(page, "-");
  check(speed.value === "0", `down to ${speed.value}`);
  for (let i = 0; i < 40; i++) down(page, "+", { repeat: i > 0 });
  check(Number(speed.value) === Number(speed.getAttribute("max")), `up to ${speed.value}: held, + repeats`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a keydown is not the panel's where the focus has keys of its own", () => {
  const { page, ws } = connected(telemetry());
  const tryAll = (what: string) => {
    const from = count(ws);
    const speed = page.$("speed").value;
    const events = ["w", " ", "t", "+"].map((key) => [down(page, key), up(page, key)]);
    page.clock.advance(500);
    check(count(ws) === from, `${what}: sent ${names(ws, from)}`);
    check(page.$("speed").value === speed, `${what}: the speed went to ${page.$("speed").value}`);
    check(!events[1][0].defaultPrevented && !events[1][1].defaultPrevented, `${what}: Space is left alone`);
  };

  check(openLink(page), "the link chip opened its popover");
  check(focus(page, page.$("host")), "the address took the focus");
  tryAll("the address");

  // The simulator's room and speed are selects, and its settings take Space.
  toSimulator(page);
  const room = page.doc.documentElement.querySelector("select");
  check(room && focus(page, room), "a select took the focus");
  tryAll("a select");
  const more = page.$("simMore");
  check(more && more.getAttribute("data-keys") === "own", "the simulator's settings keep their keys");
  page.fire(found(page.doc.documentElement.querySelector(".sim-settings"), ".sim-settings"), "click");
  const toggle = more.querySelector("button")!;
  check(focus(page, toggle), "a setting took the focus");
  tryAll("the simulator's settings");
  page.fire(found(page.doc.documentElement.querySelector(".sim-settings"), ".sim-settings"), "click");
  page.fire(page.$("target").children[0], "click");

  // Options and the File menu, open.
  page.fire(page.$("options"), "click");
  // Dark | Light: the Rover section's controls before it are off with no
  // link, and a disabled control takes no focus.
  const look = all(page.$("flavourChoice")).find((n) => n.tagName === "BUTTON");
  check(look && focus(page, look), "a look took the focus");
  tryAll("Options");
  page.fire(page.$("options"), "click");

  toProgram(page);
  const menu = page.$("programMenu");
  menu.disabled = false;
  page.fire(menu, "click");
  const item = page.$("programExport");
  item.disabled = false;
  check(focus(page, item), "a File menu item took the focus");
  tryAll("the File menu");
  page.fire(menu, "click");

  // The block editor, and the pop-ups Blockly adds to the page outside it.
  const workspace = page.$("programWorkspace");
  const inEditor = page.doc.createElement("div");
  inEditor.setAttribute("tabindex", "0");
  workspace.appendChild(inEditor);
  check(focus(page, inEditor), "the editor took the focus");
  tryAll("the block editor");
  for (const cls of ["blocklyWidgetDiv", "blocklyDropDownDiv"]) {
    const popup = page.doc.createElement("div");
    popup.setAttribute("class", cls);
    const inside = page.doc.createElement("div");
    popup.appendChild(inside);
    page.doc.body.appendChild(popup);
    check(focus(page, inside), `${cls} took the focus`);
    tryAll(cls);
  }
  toDrive(page);

  // Blockly's alert, and its prompt for a variable's name: a <dialog> of its
  // own, added to the page.
  const blocklyDialog = page.doc.createElement("dialog");
  blocklyDialog.setAttribute("class", "blocklyDialog");
  const ok = page.doc.createElement("button");
  blocklyDialog.appendChild(ok);
  page.doc.body.appendChild(blocklyDialog);
  blocklyDialog.showModal();
  check(focus(page, ok), "Blockly's dialog took the focus");
  tryAll("Blockly's dialog");
  blocklyDialog.close();

  // The page's dialog, open: every key is its.
  page.doc.body.focus();
  page.evalIn("ask.ask({ title: 'Test', text: 'A question', yes: 'Go' })");
  check(page.$("ask").open && page.doc.activeElement === page.$("askNo"), "the dialog is open, Cancel focused");
  tryAll("the dialog");
  page.doc.activeElement = page.doc.body; // the page behind it is inert, but a key can still land there
  tryAll("the page behind the dialog");
  page.$("ask").close("no");

  // Typing in a field Blockly or anything else marks editable.
  const editable = page.doc.createElement("div");
  editable.isContentEditable = true;
  page.doc.body.appendChild(editable);
  check(focus(page, editable), "an editable took the focus");
  tryAll("an editable element");

  // Mid-composition (an input method), and a key the page has already acted on.
  page.doc.activeElement = page.doc.body;
  const from = count(ws);
  down(page, "w", { isComposing: true });
  down(page, "w", { defaultPrevented: true });
  check(count(ws) === from, `composing, or already acted on: ${names(ws, from)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: the slider, the tabs and the simulator's rover leave the drive keys working", () => {
  const { page, ws } = connected();
  check(focus(page, page.$("speed")), "the slider took the focus");
  down(page, "w");
  check(names(ws).join() === "MOVE_FORWARD", `the slider focused: ${names(ws)}`);
  up(page, "w");
  check(focus(page, page.$("tabDrive")), "a tab took the focus");
  down(page, "a");
  check(names(ws).slice(-1)[0] === "MOVE_LEFT", `a tab focused: ${names(ws)}`);
  up(page, "a");

  // Q and E turn the focused simulator rover, and drive nothing; W drives
  // the simulator, which the Drive tab drives here.
  toSimulator(page);
  page.evalIn("globalThis.__took = []; { const s = targets.simulator, c = s.command.bind(s); s.command = (m, sp, d) => { __took.push(m); c(m, sp, d); }; }");
  const rover = page.doc.documentElement.querySelector(".sim-rover");
  check(rover && focus(page, rover), "the simulator's rover took the focus");
  const heading = page.evalIn("targets.simulator.state.pose.heading");
  const q = down(page, "q");
  up(page, "q");
  check(q.defaultPrevented && page.evalIn("targets.simulator.state.pose.heading") !== heading, "Q turned the simulator's rover");
  check(page.evalIn("__took").length === 0, `Q drove: ${page.evalIn("__took").map((m: number) => NAMES[m])}`);
  down(page, "w");
  up(page, "w");
  check(page.evalIn("__took").map((m: number) => NAMES[m]).join() === "MOVE_FORWARD,STOP", `W drove the simulator: ${page.evalIn("__took").map((m: number) => NAMES[m])}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a key is let go by where it is on the keyboard, whatever its keyup types", () => {
  const { page, ws } = connected();
  // AltGr on Linux sets neither Ctrl nor Alt, and turns E into "€".
  down(page, "e", { code: "KeyE" });
  down(page, "AltGraph", { code: "AltRight" });
  page.clock.advance(450);
  up(page, "€", { code: "KeyE" });
  page.clock.advance(1000);
  check(names(ws).join() === "ROTATE_CLOCKWISE,ROTATE_CLOCKWISE,ROTATE_CLOCKWISE,STOP", `E, let go as "€": ${names(ws)}`);
  up(page, "AltGraph", { code: "AltRight" });
  // A layout switched mid-hold, by Caps Lock: W down, "ц" up.
  const from = count(ws);
  down(page, "w", { code: "KeyW" });
  up(page, "ц", { code: "KeyW" });
  page.clock.advance(1000);
  check(names(ws, from).join() === "MOVE_FORWARD,STOP", `W, let go as "ц": ${names(ws, from)}`);
  // And the other way: a key that types no drive key holds nothing.
  down(page, "ц", { code: "KeyW" });
  page.clock.advance(500);
  check(count(ws) === from + 2, `"ц" drove: ${names(ws, from)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a keyup counts wherever the focus has gone", () => {
  const { page, ws } = connected();
  down(page, "w");
  openLink(page);
  focus(page, page.$("host"));
  up(page, "w");
  page.clock.advance(1000);
  check(names(ws).join() === "MOVE_FORWARD,STOP", `let go in the address: ${names(ws)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a context menu lets go of every held key, but not the sticks' and rotate buttons' own", () => {
  const { page, ws } = connected();
  down(page, "w");
  // The rotate button's menu is suppressed (Driver): the key drives on.
  page.fire(page.$("cw"), "contextmenu");
  page.clock.advance(450);
  check(names(ws).join() === "MOVE_FORWARD,MOVE_FORWARD,MOVE_FORWARD", `a suppressed menu: ${names(ws)}`);
  // Anywhere else the browser's menu opens, and takes the keyup with it.
  page.fire(page.doc.body, "contextmenu");
  page.clock.advance(1000);
  up(page, "w");
  check(names(ws).join() === "MOVE_FORWARD,MOVE_FORWARD,MOVE_FORWARD,STOP", `a menu opened: ${names(ws)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: Enter connects and leaves the address, so Space then stops an exploring rover", () => {
  const page = loadPage();
  check(openLink(page), "the link chip opened its popover");
  check(focus(page, page.$("host")), "the address took the focus");
  page.$("host").value = "10.0.0.7";
  page.fire(page.$("host"), "keydown", { key: "Enter" });
  const ws = page.sockets[page.sockets.length - 1];
  ws.serverOpen();
  ws.serverMsg(telemetry());
  check(page.doc.activeElement !== page.$("host"), "the focus left the address");
  check(down(page, " ").defaultPrevented && names(ws).join() === "STOP", `Space: ${names(ws)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a held key carries on off the Drive tab on the rover, and is let go on the simulator", () => {
  const { page, ws } = connected();
  down(page, "q");
  toProgram(page);
  page.clock.advance(450);
  check(names(ws).join() === "ROTATE_COUNTERCLOCKWISE,ROTATE_COUNTERCLOCKWISE,ROTATE_COUNTERCLOCKWISE",
    `on the rover, as a rotate button: ${names(ws)}`);
  up(page, "q");
  check(names(ws).slice(-1)[0] === "STOP", `its release still stops it: ${names(ws)}`);
  toDrive(page);

  toSimulator(page);
  const state = () => page.evalIn("targets.simulator.state");
  down(page, "q");
  check(state().moving, "the simulated rover turns");
  toProgram(page);
  check(!state().moving, "off the Drive tab it is let go: the view plays at the operator's speed there");
  up(page, "q");
  toDrive(page);
  down(page, "q", { repeat: true });
  page.clock.advance(500);
  check(!state().moving, "and its repeats take nothing back");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: Ctrl, Alt or Cmd let go of every held key, and take no key of their own", () => {
  const { page, ws } = connected(telemetry());
  for (const modifier of ["metaKey", "ctrlKey", "altKey"]) {
    const from = count(ws);
    down(page, "w");
    down(page, "a");
    // Cmd going down: macOS sends no keyup for a key let go while it is held.
    down(page, modifier === "metaKey" ? "Meta" : modifier === "ctrlKey" ? "Control" : "Alt", { [modifier]: true });
    page.clock.advance(1000);
    check(names(ws, from).join() === "MOVE_FORWARD,MOVE_LEFT,STOP", `${modifier}: ${names(ws, from)}`);
    // The keys' own repeats, once it is let go, take nothing back.
    down(page, "w", { repeat: true });
    page.clock.advance(500);
    check(count(ws) === from + 3, `${modifier}, then a repeat: ${names(ws, from)}`);
    up(page, "w");
    up(page, "a");
    // A shortcut is not a key of the panel's: Cmd+W, Ctrl+T, Alt+Space.
    down(page, "w", { [modifier]: true });
    down(page, "t", { [modifier]: true });
    const space = down(page, " ", { [modifier]: true });
    page.clock.advance(500);
    check(count(ws) === from + 3 && !space.defaultPrevented, `${modifier} shortcuts: ${names(ws, from)}`);
  }
  // With nothing held, a modifier sends nothing: an exploring rover explores on.
  const from = count(ws);
  down(page, "Meta", { metaKey: true });
  check(count(ws) === from, `a modifier with nothing held: ${names(ws, from)}`);
  // It lets go of keys alone: a rotate button held under the mouse rotates on.
  page.fire(page.$("ccw"), "pointerdown", { pointerId: 1, button: 0 });
  down(page, "w");
  down(page, "Control", { ctrlKey: true });
  check(names(ws, from).join() === "ROTATE_COUNTERCLOCKWISE,MOVE_FORWARD,ROTATE_COUNTERCLOCKWISE", `a rotate button held: ${names(ws, from)}`);
  page.fire(page.$("ccw"), "pointerup", { pointerId: 1, button: 0 });
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: blur and a hidden page let go of a held key, which drives again only from a fresh press", () => {
  for (const loss of ["blur", "hidden", "pagehide"]) {
    const { page, ws } = connected();
    down(page, "w");
    if (loss === "blur") page.fire(page.win, "blur", { bubbles: false });
    else if (loss === "pagehide") page.fire(page.win, "pagehide", { bubbles: false });
    else {
      page.doc.hidden = true;
      page.fire(page.doc, "visibilitychange", { bubbles: false });
      page.doc.hidden = false;
    }
    page.clock.advance(1000);
    check(names(ws).join() === "MOVE_FORWARD,STOP", `${loss}: ${names(ws)}`);
    down(page, "w", { repeat: true });
    up(page, "w");
    page.clock.advance(500);
    check(count(ws) === 2, `${loss}, then the key's repeat and release: ${names(ws)}`);
    check(page.errors.length === 0, `errors ${page.errors}`);
  }
});

test("keys: on the simulator target they drive the simulator, and Space stops the rover too", () => {
  const { page, ws } = connected(telemetry());
  toSimulator(page);
  const state = () => page.evalIn("targets.simulator.state");
  down(page, "e");
  page.clock.advance(450);
  check(state().move === CODES.ROTATE_CLOCKWISE && state().moving, `E turns the simulated rover: ${state().move}`);
  up(page, "e");
  check(!state().moving, "let go, it stops");
  check(count(ws) === 0, `nothing reached the rover: ${names(ws)}`);
  tap(page, " ");
  check(names(ws).join() === "STOP", `Space stops a connected rover too, as Stop does: ${names(ws)}`);
  tap(page, "t");
  check(state().mode === "AUTONOMOUS" && count(ws) === 1, "T takes the simulated rover's mode and leaves the rover alone");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// Space is Stop, so with no link on the rover target it says what Stop
// says there: that it sent nothing (panel.test.ts has the rest).
test("keys: Space with no link says, as Stop does, that it sent nothing", () => {
  const page = loadPage();
  const said = () => !page.$("connectStop").hidden && page.$("note").textContent === "Stop sent nothing: no link to the rover.";
  check(!said(), "unsaid at first");
  check(down(page, " ").defaultPrevented, "Space is the panel's");
  up(page, " ");
  check(said(), `Space with no link: ${page.$("note").textContent}`);
  const ws = connectOpen(page);
  check(!said(), "a link clears it");
  ws.serverMsg(telemetry({ mode: "MANUAL" }));
  tap(page, " ");
  check(names(ws).join() === "STOP" && !said(), `with a link, a STOP and nothing new: ${names(ws)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// As a stick held through a Connect (panel.test.ts): the key's own repeats
// are no press, so it drives again only from a fresh keydown.
test("keys: a drive key held while no link was open drives nothing once one opens", () => {
  const { page, ws } = connected(telemetry({ mode: "AUTONOMOUS" }));
  ws.serverDrop();
  down(page, "w", { code: "KeyW" });
  page.evalIn("link.connect()");
  const ws2 = page.sockets[1];
  ws2.serverOpen();
  down(page, "w", { code: "KeyW", repeat: true });
  page.clock.advance(1000);
  check(names(ws2).length === 0, `the link that opened carried ${names(ws2)}`);
  up(page, "w", { code: "KeyW" });
  down(page, "w", { code: "KeyW" });
  check(names(ws2).join() === "MOVE_FORWARD", `a fresh keydown drives: ${names(ws2)}`);
  up(page, "w", { code: "KeyW" });
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: a drive key is a press, and answers the pivot stick's request for one", () => {
  const { page } = connected(telemetry({ scheme: "ADVANCED" }));
  page.evalIn("globalThis.__presses = []; driver.onManualInput((stick) => __presses.push(String(stick)))");
  page.evalIn("familySelector.awaitPress(true)");
  check(page.$("pivotNote").textContent === page.evalIn("FamilySelector.PRESS_AGAIN"), "the line asks for a press");
  down(page, "w");
  down(page, "w", { repeat: true });
  check(page.evalIn("__presses").join() === "undefined", `one press, the repeat none: ${page.evalIn("__presses")}`);
  check(page.$("pivotNote").textContent === page.evalIn("FamilySelector.CAVEAT"), "a key press answers it, as any drive press does");
  up(page, "w");
  check(page.evalIn("__presses").length === 1, "a release is not a press");
  check(page.errors.length === 0, `errors ${page.errors}`);
});

test("keys: holdKey() takes a key's name and a motion code, and a key held twice is held once", () => {
  const page = loadPage();
  const ws = connectOpen(page);
  page.evalIn("globalThis.__presses = 0; driver.onManualInput(() => __presses++)");
  page.evalIn("driver.holdKey('w', MOVE_FORWARD); driver.holdKey('w', MOVE_FORWARD)");
  check(page.evalIn("__presses") === 1, `${page.evalIn("__presses")} presses`);
  page.evalIn("driver.releaseKey('w')");
  page.clock.advance(1000);
  check(names(ws).join() === "MOVE_FORWARD,STOP", `one release lets go: ${names(ws)}`);
  let threw: Error | null = null;
  try { page.evalIn("driver.holdKey(undefined, MOVE_FORWARD)"); } catch (err) { threw = err as Error; }
  check(threw && threw.name === "TypeError", `holdKey with no name: ${threw}`);
  // A release with no name lets go of no rotate button.
  page.fire(page.$("cw"), "pointerdown", { pointerId: 1, button: 0 });
  page.evalIn("driver.releaseKey(undefined)");
  check(page.$("cw").dataset.held === "yes" && names(ws).slice(-1)[0] === "ROTATE_CLOCKWISE", `the rotate button: ${names(ws)}`);
  page.fire(page.$("cw"), "pointerup", { pointerId: 1, button: 0 });
  for (const move of [0, 19, 20, "1", null]) {
    let threw: Error | null = null;
    try { page.evalIn(`driver.holdKey("w", ${JSON.stringify(move)})`); } catch (err) { threw = err as Error; }
    check(threw && threw.name === "RangeError", `holdKey with ${JSON.stringify(move)}: ${threw}`);
  }
});
