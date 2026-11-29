/**
 * The control panel's composition root, like the firmware's src/main.cpp:
 * it builds every part of the panel, wires them together by reference, and
 * does nothing else. main.ts imports it; each module imports what it uses.
 * The modules, the parts each one exports:
 *
 *   support.ts       what the parts share: Listeners, memory, dom, segment,
 *                    pressSegment, labelSegment, clamp, radians, degrees,
 *                    abortableWait, isPrimaryPress, reportFault, fitSteps,
 *                    byId
 *   look.ts          LookPicker, lookToken: the page's looks, the one in
 *                    force, and the Dark | Light toggle and theme tiles
 *                    that pick one
 *   protocol.ts      the firmware's constants: move codes, scheme and mode names,
 *                    speed limits, the port, distances and timing
 *   mecanum.ts       the motions, moveForStick() for the stick families, and
 *                    heldMotion() for a program's
 *   link.ts          Link: the WebSocket, the link state, and the rover's
 *                    frames by their key: telemetry, its log, its metrics,
 *                    its settings, a firmware update's replies
 *   scan.ts          BEARINGS, ScanView: the scan fan, the sonar's aim, and
 *                    a drag on the fan that aims it
 *   readouts.ts      Readouts: mode, move, phase or the check under way, chip
 *                    temperature, motor warning
 *   drive.ts         Driver: the two sticks, rotate buttons, keys and speed, and
 *                    what to send
 *   keys.ts          Keyboard: client/drive.py's keys, driving through the Driver
 *   scheme.ts        SchemeToggle: the control scheme, NORMAL or ADVANCED: the
 *                    rover's, or on the simulator target the simulator's
 *   autotoggle.ts    AutoToggle: the Autonomous toggle, on while the target
 *                    explores
 *   family.ts        FamilySelector: the pivot stick's family, and both
 *                    sticks' labels: what a held stick asks for, or why it
 *                    cannot drive
 *   tabs.ts          Tabs: the Drive and Program tabs
 *   ask.ts           AskDialog: the page's one way to ask the operator something
 *   popover.ts       Popover: a button and the menu or panel it opens
 *   program.ts       ProgramRunner, RoverTarget: running a block program on a
 *                    target
 *   blocks.ts        RoverBlocks, BlockEditor: the rover's blocks, on Blockly
 *   targetswitch.ts  TargetSwitch: the Rover | Simulator switch, what the page
 *                    drives
 *   programtab.ts    ProgramTab: the Program tab's toolbar, File menu, editor and
 *                    console
 *   sim.ts           RoverSim, Room, SimSonar, SimTarget: the simulator, which a
 *                    program previews on and the Drive tab can drive
 *   simview.ts       SimView: the simulator on screen, and its own controls
 *   md5.ts           md5: the MD5 of bytes or text, as the rover writes one
 *                    (@noble/hashes')
 *   firmware.ts      FirmwareUpdate: new firmware sent to the rover over the
 *                    link, from the Options popover
 *   checks.ts        Checks: the rover's checks, asked for and held through
 *                    the Driver, and when they are over
 *   roversettings.ts RoverSettings: the rover's settings in the Options
 *                    popover, and Run checks
 *   heldby.ts        HeldBy: the line that says the pad or the USB console,
 *                    ranked above WiFi, has control, while this panel's
 *                    presses are refused
 *   history.ts       RoverHistory: the rover's log lines and samples, kept in
 *                    memory, and Save's file
 *   graphs.ts        RoverGraphs: the rover's graphs over the last 10 minutes
 *   roverlog.ts      RoverLog: the drawer under the scan that shows the log
 *                    and the graphs
 *   blockly.ts       loadBlockly(): Blockly and its JavaScript generator,
 *                    loaded apart from the rest so driving never waits
 *   pwa.ts           becomeAnApp(): the page as an app to install, where it
 *                    is served from this computer, or for a Home Screen,
 *                    where it is served to the local network
 *   wakelock.ts      ScreenAwake: the screen kept awake while the link is
 *                    made or up, or a program runs
 *   fullscreen.ts    FullScreen: Screen, Full | Window, in the Options
 *                    popover, where the browser offers it
 *   env.d.ts         __PANEL_BUILD__: the commit the build says the page
 *                    was built from (vite.config.ts)
 *
 * Every part's on...(fn) returns a function that unsubscribes fn
 * (Listeners.add, support.ts).
 *
 * Below, each wiring concern is a block of its own. A new part is built and
 * wired in a new block, rather than by growing another. A part the page
 * tests reach by name is exported for them (test/page-entry.ts); nothing
 * else imports this file but main.ts.
 */

import { AskDialog } from "./ask.ts";
import { AutoToggle } from "./autotoggle.ts";
import { BlockEditor, RoverBlocks } from "./blocks.ts";
import { loadBlockly, type BlocklyApi } from "./blockly.ts";
import { Checks } from "./checks.ts";
import { Driver } from "./drive.ts";
import { FamilySelector } from "./family.ts";
import { FirmwareUpdate } from "./firmware.ts";
import { FullScreen } from "./fullscreen.ts";
import { RoverGraphs } from "./graphs.ts";
import { HeldBy } from "./heldby.ts";
import { RoverHistory } from "./history.ts";
import { Keyboard } from "./keys.ts";
import { Link, type LinkState } from "./link.ts";
import { LookPicker } from "./look.ts";
import { Popover } from "./popover.ts";
import { ProgramRunner, RoverTarget, type Target } from "./program.ts";
import { ProgramTab } from "./programtab.ts";
import { becomeAnApp } from "./pwa.ts";
import { MODE_AUTONOMOUS, MOVE_DURATION_MS, SCHEME_ADVANCED, STOP, type Command } from "./protocol.ts";
import { Readouts } from "./readouts.ts";
import { RoverLog } from "./roverlog.ts";
import { RoverSettings } from "./roversettings.ts";
import { BEARINGS, ScanView } from "./scan.ts";
import { SchemeToggle } from "./scheme.ts";
import { SimTarget } from "./sim.ts";
import { SimView } from "./simview.ts";
import { byId, fitSteps, reportFault } from "./support.ts";
import { Tabs } from "./tabs.ts";
import { TargetSwitch } from "./targetswitch.ts";
import { ScreenAwake } from "./wakelock.ts";

/* --- the parts ----------------------------------------------------------- */

export const link = new Link({
  body: document.body,
  host: byId<HTMLInputElement>("host"),
  connect: byId<HTMLButtonElement>("connect"),
  chip: byId("linkChip"),
  linkState: byId("linkState"),
  note: byId("note"),
  proxy: byId<HTMLButtonElement>("connectGo"),
  cardTitle: byId("connectTitle"),
  cardHost: byId("connectHost"),
  storageKey: "rover.host",
});

// The link chip opens the link's popover: the address, Connect and the
// note. It hangs below the top's cells, never over them, from the chip's
// left edge (panel.css, with the chip's place from the top's block,
// below), and is not modal, so Stop stays one press while it is open.
new Popover(byId("linkChip"), byId("linkPanel"));

// The connect card, over the faint scan while the rover target has no
// link: its button is a press of Connect (Link), and Change address opens
// the link's popover, as the chip does, with the focus in the address.
byId("changeAddress").addEventListener("click", () => {
  if (byId("linkPanel").hidden) byId("linkChip").click();
  byId("host").focus();
});
// Its button names the address a press goes to ("Reconnect to" it), and
// where the card is too narrow for that, measured, it says the verb alone
// and a line of the card the address (the reviewers' round 2: "Connect to
// 192.168.0.115" ran into its pill's ends at 480 x 320, and "Reconnect"
// alone went to an address typed since, unseen). Again whenever Link says
// it again, the link's state changes (which shows or hides the card), or
// the scan's card changes size.
const connectCard = document.querySelector<HTMLElement>(".connectCard")!;
function fitConnect(): void {
  const go = byId("connectGo");
  go.textContent = go.dataset.full ?? null;
  connectCard.dataset.fit = "full";
  if (!(go.scrollWidth > go.clientWidth)) return;
  go.textContent = go.dataset.verb ?? null;
  connectCard.dataset.fit = "verb";
}
link.onSay(fitConnect);
link.onState(fitConnect);
if (typeof ResizeObserver === "function") new ResizeObserver(fitConnect).observe(connectCard.parentNode as HTMLElement);
fitConnect();

// The fan is an <svg>, which byId's type does not cover.
export const scanView = new ScanView(byId<SVGSVGElement>("scan"));

const readouts = new Readouts({
  mode: byId("mode"),
  move: byId("move"),
  phaseCell: byId("phaseCell"),
  phaseLabel: byId("phaseLabel"),
  phase: byId("phase"),
  temp: byId("temp"),
  motorsFault: byId("motorsFault"),
});

// Where the Driver's commands go: over the Link to the rover, or, while the
// target switch says Simulator, to the simulator in its place, so that
// nothing the Drive tab does reaches the rover (the target's block, below,
// sets which). The simulator takes each as the rover would (SimTarget).
const driven: { simulator: SimTarget | null; send(frame: Command): void } = {
  simulator: null, // the simulator's Target while it is the one driven
  send(frame: Command): void {
    if (this.simulator) this.simulator.command(frame.move, frame.speed, frame.duration);
    else link.send(frame);
  },
};

// Built while the Drive tab is still showing, before the tabs restore the one
// last chosen: the Driver builds each stick at its box's size, and a box in a
// hidden tab has none.
export const driver = new Driver({
  link: driven,
  stick: byId("stick"),
  pivotStick: byId("pivotStick"),
  cw: byId("cw"),
  ccw: byId("ccw"),
  speed: byId<HTMLInputElement>("speed"),
  speedOut: byId("speedOut"),
});

/* --- telemetry ----------------------------------------------------------- */

link.onTelemetry((data) => {
  scanView.show(data);
  readouts.show(data);
});

// Readings belong to the link they came over. A link that went leaves the
// last scan and mode on screen, dimmed (panel.css), as what the rover last
// reported; a new link starts from nothing. It is up as its socket opens,
// before the rover has sent a frame over it, and the last link's scan was
// drawn as live again until one came: an all-clear that nothing vouched for.
link.onState((state) => {
  if (state === "connecting") {
    scanView.clear();
    readouts.clear();
  }
});

/* --- loss of control stops the rover ------------------------------------- */

// When the link goes down, nothing held may drive again without a fresh
// press, and whatever this panel was driving stops. When the panel closes its
// own socket, the Link runs this first, so the STOP still goes out on it; a
// socket that closed under the panel cannot carry one, and the firmware stops
// the wheels itself when the client driving it disconnects. The motor warning
// belongs to the link it came over, so it goes too. While the Driver drives
// the simulator the link is not its concern: a rover rebooting must not let
// go of what drives the simulated one, and the scheme there is the
// simulator's own (the target's block, below).
//
// A link that opens (from connecting: a quiet link coming back is "up" from
// "stale", and a stick held through that drives on) lets go of whatever was
// held while no link was open, and sends nothing: a press with no link
// drives nothing, and held on through a Connect it drove the moment the
// socket opened, before a frame had shown the operator anything.
let linkWas: LinkState | null = null;
link.onState((state, cause) => {
  if (state === "down") {
    // A link that goes down once it is built always says why (Link).
    if (!driven.simulator) driver.standDown(cause!);
    readouts.linkDown();
  } else if (state === "stale") {
    driver.linkStale();
  } else if (state === "up" && linkWas === "connecting" && !driven.simulator) {
    driver.linkOpened();
  }
  linkWas = state;
});

// Anything that takes the operator's eyes or hands off the page must not
// leave the rover under this panel's power. It stops only what the panel is
// driving: alt-tabbing away while the rover explores must leave it exploring.
window.addEventListener("blur", () => driver.standDown("blur"));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) driver.standDown("hidden");
});
window.addEventListener("pagehide", () => driver.standDown("pagehide"));

/* --- Stop and Autonomous ------------------------------------------------- */

// In the top's cells, outside the tabs, so both are in reach whatever tab
// is showing. Stop always
// sends STOP, driving or not: it is also how to stop an exploring rover. On
// the simulator the Driver's STOP goes there, and Stop sends one to a
// connected rover too, since Stop means everything: first, so that nothing
// the simulator does can keep it from the rover. Autonomous is a toggle,
// on while the target explores: a press turns it the other way, on the
// target alone, so on the simulator it leaves the rover be (the target's
// block binds it there). Both also stop a program, a preview included: see
// the Program tab's block.
byId("stop").addEventListener("click", () => {
  if (driven.simulator) link.send({ move: STOP, speed: 0, duration: MOVE_DURATION_MS });
  driver.stopRover();
});
// With no link on the rover target, a press of Autonomous (or T) sends
// nothing, and says why where the link is made: the link's popover opens,
// its note saying it. A switch that did nothing read as broken (the
// reviewers' round 2), and its title says so too while the link is down
// (titleAuto(), the target's block).
const AUTO_NEEDS_LINK = "Autonomous needs the rover connected: connect, then press it again.";
const autoToggle = new AutoToggle({
  button: byId("auto"),
  driver,
  link,
  unlinked: () => {
    link.note(AUTO_NEEDS_LINK, "bad");
    if (byId("linkPanel").hidden) byId("linkChip").click();
  },
});
link.onTelemetry((data) => autoToggle.show(data));
link.onState((state) => {
  if (state === "connecting") autoToggle.clear();
  else if (state === "down") autoToggle.linkDown();
});

/* --- the keyboard -------------------------------------------------------- */

// drive.py's keys: the drive keys are held as a rotate button is, through
// the Driver, so every stand-down above lets go of them too; Space and T
// press Stop and Autonomous, and do all that those do. Options lists them.
new Keyboard({
  driver,
  speed: byId<HTMLInputElement>("speed"),
  stop: byId("stop"),
  auto: byId("auto"),
  driveTab: byId("driveTab"),
  dialog: byId<HTMLDialogElement>("ask"),
  legend: byId("keyList"),
});

/* --- control scheme ------------------------------------------------------ */

// The rover holds one control scheme for every controller, and any of them
// may change it: this toggle, another panel, the gamepad's SELECT. The toggle
// shows what telemetry reports; its message is configuration, sent straight
// over the link, and never a command, so it neither takes control nor stops
// an exploring rover. On the simulator target it is the simulator's scheme
// instead (the target's block, below).
export const schemeToggle = new SchemeToggle({
  link,
  group: byId("scheme"),
  choice: byId("schemeChoice"),
  notes: [byId("linkWish"), byId("connectWish")],
});

// The pivot stick's family, on under ADVANCED only.
export const familySelector = new FamilySelector({
  choice: byId("familyChoice"),
  group: byId("family"),
  pad: byId("pivotPad"),
  label: byId("stickLabel"),
  hints: byId("stickHints"),
  note: byId("pivotNote"),
});

link.onTelemetry((data) => schemeToggle.show(data));
link.onState((state) => {
  if (state === "down") schemeToggle.linkDown();
  else if (state === "stale") schemeToggle.linkStale();
});
// While Advanced is wished, the pivot stick's line says when it comes,
// where "Needs Advanced" under the dashed Advanced said the opposite (the
// reviewers' round 2).
schemeToggle.onWish((wish, heard) => {
  familySelector.wished(wish === SCHEME_ADVANCED ? FamilySelector.WISHED[heard ? "heard" : "waiting"] : null);
});

// The operator's own choice re-steers a held pivot stick at once, as
// pressing L1 or R1 does on the gamepad: the thumb is theirs, and so is the
// change.
familySelector.onChange((family) => driver.setFamily(family));

// The pivots are ADVANCED's: under NORMAL, or while the scheme is unknown,
// the pivot stick is shown but off. A change of scheme, from anyone, never
// redirects a held stick. Away from ADVANCED a held pivot stick lets go
// (Driver.enablePivots: one STOP, only if it was driving), and it drives
// again only from a fresh press once ADVANCED is back, which its line asks
// for then (FamilySelector.awaitPress); a link that goes takes the request
// with it. The translate stick sends the same moves under either scheme, so
// it drives on.
schemeToggle.onChange((scheme) => {
  const advanced = scheme === SCHEME_ADVANCED;
  const letGo = driver.enablePivots(advanced);
  familySelector.offer(advanced);
  if (scheme === null) familySelector.awaitPress(false);
  else if (letGo) familySelector.awaitPress(true);
});
// A press answers the request: a press of the pivot stick, or of anything
// but the translate stick, since the operator has taken the rover in hand
// again; a thumb resting on the pivot stick drives nothing meanwhile.
driver.onManualInput((stick) => {
  if (stick !== "move") familySelector.awaitPress(false);
});

// Each stick says, where the thumb is, what it asks for, or a warning in
// its place on the rover target: "Not connected" while no link is open
// (connecting, lost or never reached, which the chip tells apart), for a
// press that drives nothing, and "No data" on a link gone quiet, which
// still sends but shows nothing back. The simulator takes every press.
// Again as the target changes (driveTarget, below).
driver.onAsk((stick, pressed, move) => familySelector.ask(stick, pressed, move));
function sayBlocked(): void {
  const state = link.state;
  familySelector.blocked(driven.simulator || state === "up" ? null : Link.LABEL[state === "stale" ? "stale" : "down"]);
}
link.onState(sayBlocked);
sayBlocked();

/* --- tabs ---------------------------------------------------------------- */

// Choosing a tab is not driving: the Tabs reach neither the Driver nor the
// Link. Only leaving the Drive tab under a held stick sends anything (see the
// Program tab's block, below).
export const tabs = new Tabs([byId("tabDrive"), byId("tabProgram")], { storageKey: "rover.tab" });

/* --- program targets ----------------------------------------------------- */

// What a program can run on, by kind; the Target interface is described in
// program.ts. The rover first, then the simulator, drawn in the simulator's
// block, next; the target switch, after that, offers both. Programs run one
// at a time, through the runner.
export const targets = { rover: new RoverTarget(driver, link), simulator: new SimTarget({ bearings: BEARINGS }) };
export const runner = new ProgramRunner();

/* --- the simulator ------------------------------------------------------- */

// A simulated rover, drawn in #simSlot, in the view pane beside both tabs:
// a program previews on it, and the Drive tab's controls can drive it (the
// target's block, next). The
// simulator holds no Link and no Driver, so nothing done to it reaches the
// rover whatever the link is doing, and its telemetry reaches only a program
// and its view, never the scan fan or the readouts. Only the rover's scheme
// crosses over, the other way: while the rover is the target the simulator
// takes it, so a switch to the simulator starts from the rover's scheme.
// From there the toggle shows and sets the simulator's own, so what it
// passes on here is that (the target's block, next).
export const simView = new SimView(byId("simSlot"), targets.simulator, { layout: document.querySelector<HTMLElement>(".shell") });
schemeToggle.onChange((scheme) => {
  if (scheme !== null) targets.simulator.setScheme(scheme);
});

/* --- the target: the rover or the simulator ------------------------------ */

// One switch, in the header, for the whole page: what the Drive tab's
// controls drive and what a program runs on. On the simulator the Driver's
// commands go to it in the Link's place (driven, above). A switch is a new
// way to lose control, so it lets go of everything first, on the target
// left behind: a running program stops, and the held controls are let go,
// with one STOP if this panel was driving. The switch was the Program
// tab's once, and its choice is read from the key it had then.
export const targetSwitch = new TargetSwitch<Target>({
  group: byId("target"),
  targets,
  storageKey: "rover.target",
  formerKey: "rover.programTarget",
});
const autoButton = byId("auto");
// index.html titles every button (the page's tests check it).
const autoTitle = autoButton.getAttribute("title")!;
// On the simulator target the toggles are the simulator's, and the link
// chip in the top's first cell still speaks for the rover: "Rover:" before
// its word, or the rover's glyph where the cell is narrow, on that target
// alone (on the rover's, the target says whose it is). After the link's
// word, each in a slot of its own, amber, it says what needs the operator
// about the rover while nothing on screen says it already: a motor shield
// that did not answer, while the view shows no scan (the simulator target,
// or the view folded on the Program tab), whose fault line says it there;
// and on the simulator target a rover that explores, since one sent
// exploring before the switch must not move unseen (on the rover target
// the Autonomous toggle says so). Both at once where both are so, and the
// link's word always (the critics' round 3: one alert in the word's place
// hid the other, and hid "No data"). A rover last seen exploring stays so,
// dashed, after its link goes stale or is lost, or a new one is tried:
// nothing says it stopped until a frame says MANUAL. Not a Stop, even one
// sent over an open link: a stale link may be half-open, and a STOP sent
// down it proves nothing (the reviewers' round 2: a Stop over a silent
// link cleared the one warning left once it dropped). Its popover says
// each in words, and so does the chip's title, before the link's own.
const chip = byId("linkChip");
const chipFor = byId("chipFor");
const linkAlert = byId("linkAlert");
const roverAway = byId("roverAway");
// The view's line over the simulator, while the rover explores: the
// chip's glyph alone said it on a phone (the reviewers' round 2).
const ROVER_AWAY = Object.freeze({
  now: "The rover is exploring on its own. Stop stops it.",
  last: "Last seen exploring on its own. Reconnect, then Stop.",
});
const programTabPanel = byId("programTab");
const programConnect = byId("programConnect");
// Each alert by its word in the chip's data-alert.
type AlertKey = "motors" | "exploring";
interface ChipAlert {
  element: HTMLElement;
  why: (live: boolean) => string;
}
const ALERTS: Readonly<Record<AlertKey, ChipAlert>> = Object.freeze({
  motors: {
    element: byId("alertMotors"),
    why: () => "No motors: the rover's motor shield did not answer when it booted, so the wheels cannot move. Check its wiring and power, then reset the rover with its wheels off the ground.",
  },
  exploring: {
    element: byId("alertExploring"),
    why: (live) => (live
      ? "Rover exploring: the rover reports that it is driving itself. The simulator target leaves it be; Stop stops it."
      : "Rover exploring, as last reported: the link to it has gone or gone quiet, so it may still be driving itself. Stop stops it once the link is back."),
  },
});
let roverExploring = false; // the rover's mode as last reported, kept when its link goes
let modeHeard = false; // whether this link, up now, has reported it
link.onTelemetry((data) => {
  if (typeof data.mode !== "string") return;
  roverExploring = data.mode === MODE_AUTONOMOUS;
  modeHeard = true;
});
link.onState((state) => {
  if (state !== "up") modeHeard = false;
});
function viewShowsScan(): boolean {
  if (driven.simulator) return false;
  return programTabPanel.hidden || programTabPanel.dataset.view !== "hidden";
}
function markAlert(): void {
  const reporting = link.state === "up" || link.state === "stale";
  const live = link.state === "up" && modeHeard;
  const on = (Object.keys(ALERTS) as AlertKey[]).filter((key) => (key === "motors"
    ? reporting && readouts.motorsReady === false && !viewShowsScan()
    : Boolean(driven.simulator) && roverExploring));
  const whys = on.map((key) => ALERTS[key].why(live));
  for (const [key, alert] of Object.entries(ALERTS) as [AlertKey, ChipAlert][]) {
    alert.element.hidden = !on.includes(key);
    alert.element.title = on.includes(key) ? ALERTS[key].why(live) : "";
  }
  ALERTS.exploring.element.dataset.known = live ? "now" : "last";
  roverAway.hidden = !on.includes("exploring");
  roverAway.dataset.known = live ? "now" : "last";
  roverAway.textContent = ROVER_AWAY[live ? "now" : "last"];
  roverAway.title = ALERTS.exploring.why(live);
  chip.dataset.alert = on.join(" ");
  chip.title = [...whys, link.title].join(" ");
  linkAlert.textContent = whys.join(" ");
  linkAlert.hidden = on.length === 0;
  offerConnect();
  // An alert takes room from the chip's word at the top's last step.
  sayChipWord();
}
// With no link on the rover target, the Program tab's console says why Run
// is off, and beside it a press of Connect does the next thing, while the
// view, and the connect card over its scan, is folded away: on a phone it
// starts folded on that tab, and the link chip was the only way to connect
// (the critic's round 2). Not while the card is there too: two Connect
// buttons asked which to press (round 1). Hidden by its attribute, so no
// style follows the target or the link (the view test). Again whenever the
// alert is marked, which is as the link, the target, the tab or the view
// changes.
function offerConnect(): void {
  programConnect.hidden = Boolean(driven.simulator) || link.state !== "down" || viewShowsScan();
}
link.onTelemetry(markAlert);
link.onState(markAlert);
// Whenever Link says the chip again, its word or its address, with the
// state or without (an address typed with no link, or one that cannot be
// opened at all): its title is Link's alone then, and the alerts go back
// before it.
link.onSay(markAlert);
// Again as the tab or the View toggle changes what the view shows (below),
// and as anything else does (a switch of target folding the view).
if (typeof MutationObserver === "function") {
  new MutationObserver(markAlert).observe(programTabPanel, { attributes: true, attributeFilter: ["hidden", "data-view"] });
}
// The scheme toggle shows and sets the target's scheme: the simulator's is
// its own, so Normal | Advanced work with no rover, and the Drive tab's
// family follows it as it follows the rover's. The Autonomous toggle shows
// the target's mode.
function driveTarget(kind: string): void {
  driven.simulator = kind === "simulator" ? targets.simulator : null;
  schemeToggle.bind(driven.simulator);
  autoToggle.bind(driven.simulator);
  document.body.dataset.target = kind;
  chipFor.hidden = !driven.simulator;
  // The view pane shows the target: the simulated room on the simulator,
  // the rover's scan otherwise (panel.css). Hidden, not only undrawn, so
  // the view knows it is out of sight and an idle one draws nothing.
  byId("simSlot").hidden = !driven.simulator;
  markAlert();
  titleAuto();
  sayBlocked();
}
// Autonomous says what it does on the target, and on the rover target
// with no link that it needs one: a press then only opens the link's
// popover (AutoToggle).
function titleAuto(): void {
  const unlinked = link.state === "down" || link.state === "connecting";
  autoButton.setAttribute("title", driven.simulator
    ? "Autonomous (T), on the simulator: on, the simulated rover takes the mode, but exploring is not simulated, so it stands still; off, it stops. The rover is left alone."
    : unlinked
      ? `${autoTitle} Needs a link to the rover: with none, a press opens the link's popover to connect.`
      : autoTitle);
}
link.onState(titleAuto);
driveTarget(targetSwitch.kind);
targetSwitch.onChange((kind) => {
  runner.abort(`the target was switched to the ${kind}.`);
  driver.standDown("target");
  driveTarget(kind);
});

// A press of a drive control takes the simulated rover over from a preview,
// as a press takes the rover over from a program (RoverTarget). One
// microtask later, as there, so that Stop's and Autonomous's own reasons,
// given as they act, are the ones the console shows.
driver.onManualInput(() => {
  if (driven.simulator) Promise.resolve().then(() => runner.abort("the simulated rover was driven by hand."));
});

// The one view of the simulator, in the view pane beside both tabs. While
// the Drive tab's controls drive it, it runs at 1x: the Driver re-sends a
// held move every 200 ms of real time, each lasting 400 ms of the
// simulator's (SimView.holdPlayback). On the Program tab it plays at the
// operator's speed. Out of sight (the rover target, or the view hidden on
// the Program tab) an idle view draws nothing (SimView).
const driveTab = byId("driveTab");
function holdSimPlayback(): void {
  const driving = !driveTab.hidden && targetSwitch.kind === "simulator";
  simView.holdPlayback(driving
    ? "Held at 1× on the Drive tab: driven from there, the simulator runs in real time, and 2× and 4× are for previews on the Program tab."
    : null);
}

/* --- a Stop that reaches nothing ------------------------------------------ */

// Stop (or Space) on the rover target with no open link stands down as
// ever, but nothing reaches the rover, and a press that changed nothing on
// screen read as one that worked (the UI scout, PR 3: the rover exploring,
// its link lost, Stop, and the page looked the same). So the link's note
// says it sent nothing, and the connect card too, in amber, until a press
// of Connect (Cancel too), a link that opens, or a switch of target, which
// puts back the note it replaced. Never with an open link, stale or not:
// the STOP went out on it. Stop is not changed: it sends nothing more, now
// or once a link opens.
const STOP_UNSENT = "Stop sent nothing: no link to the rover.";
const stopUnsent = byId("connectStop");
const linkNote = byId("note");
let noteBeforeStop: { text: string; tone: string } | null = null;
// The note kept is the one this Stop replaces: the Link may have written
// another since the last Stop (a socket that never opened), and a switch
// put back the older one over it.
function sayStopUnsent(): void {
  if (linkNote.textContent !== STOP_UNSENT) noteBeforeStop = { text: linkNote.textContent ?? "", tone: linkNote.dataset.tone ?? "" };
  stopUnsent.textContent = STOP_UNSENT;
  stopUnsent.hidden = false;
  link.note(STOP_UNSENT, "bad");
}
function forgetStopUnsent(): void {
  if (stopUnsent.hidden) return;
  stopUnsent.hidden = true;
  if (noteBeforeStop && linkNote.textContent === STOP_UNSENT) link.note(noteBeforeStop.text, noteBeforeStop.tone);
  noteBeforeStop = null;
}
byId("stop").addEventListener("click", () => {
  if (!driven.simulator && (link.state === "down" || link.state === "connecting")) sayStopUnsent();
});
byId("connect").addEventListener("click", forgetStopUnsent);
link.onState((state) => {
  if (state === "connecting" || state === "up") forgetStopUnsent();
});
targetSwitch.onChange(forgetStopUnsent);

/* --- the Program tab ----------------------------------------------------- */

// Programs run on the target the switch picks. A program reaches the rover
// only through its Target, which drives it through the Driver like any held
// control. Every question the tab asks is the page's one AskDialog.
export const ask = new AskDialog({
  dialog: byId<HTMLDialogElement>("ask"),
  text: byId("askText"),
  yes: byId<HTMLButtonElement>("askYes"),
  no: byId<HTMLButtonElement>("askNo"),
});
// The view pane shows with the editor at first where the screen has room
// for both: wide enough to put them side by side (panel.css), or a tablet
// upright, tall enough for its band over the editor. On a phone it starts
// folded on either target (it squeezed the editor to a strip); the tab's
// View toggle shows or hides it.
const roomForView = typeof matchMedia === "function" && matchMedia("(min-width: 960px) and (min-height: 521px), (min-width: 720px) and (min-height: 900px)").matches;
export const programTab = new ProgramTab({
  runner,
  targetSwitch,
  examples: RoverBlocks.EXAMPLES,
  ask,
  showView: roomForView,
  ui: {
    run: byId<HTMLButtonElement>("programRun"),
    runLabel: byId("programRunLabel"),
    runShort: byId("programRunShort"),
    stop: byId<HTMLButtonElement>("programStop"),
    menu: byId<HTMLButtonElement>("programMenu"),
    menuList: byId("programMenuList"),
    examples: byId("programExamples"),
    exportButton: byId<HTMLButtonElement>("programExport"),
    importButton: byId<HTMLButtonElement>("programImport"),
    importFile: byId<HTMLInputElement>("programFile"),
    clear: byId<HTMLButtonElement>("programClear"),
    tab: byId("programTab"),
    workspace: byId("programWorkspace"),
    hint: byId("programHint"),
    offline: byId("programOffline"),
    viewToggle: byId<HTMLButtonElement>("viewToggle"),
    state: byId("programState"),
    log: byId("programLog"),
    logToggle: byId<HTMLButtonElement>("programLogToggle"),
    logCount: byId("programLogCount"),
  },
});

// The console's Connect (offerConnect(), above) is a press of the
// popover's, whatever that does now; its view starts as ProgramTab left it.
programConnect.addEventListener("click", () => byId("connect").click());
offerConnect();

// Every other way a program stops: the Target reports its own losses
// (program.ts). Stop and Autonomous stop a program on any target, a preview
// included: an operator reaching for Stop means everything. The tab's own
// Stop program is the operator ending their program, which the console
// says plainly; every other stop says why, in amber.
byId("programStop").addEventListener("click", () => runner.abort("Stop was pressed on the Program tab.", { own: true }));
byId("stop").addEventListener("click", () => runner.abort("Stop was pressed."));
byId("auto").addEventListener("click", () => runner.abort("Autonomous was pressed."));

// Run on the rover needs a live link, and asks before it drives a pivot
// unless the rover reports ADVANCED; under NORMAL, the target's, the editor
// marks each pivot before Run is pressed.
link.onState(() => programTab.refresh());
programTab.setScheme(schemeToggle.scheme);
schemeToggle.onChange((scheme) => programTab.setScheme(scheme));

// A program driving the rover from the Program tab goes on while the Drive
// tab shows, and nothing there said so: the tab itself is marked while one
// runs, and says so on hover. A preview on the simulator marks it too, in
// another shape (program.css): the simulated rover drove itself under the
// Drive tab with nothing to say why (the review's laptops 6). A press of
// any drive control takes over, as ever. Its own title, what the tab is,
// comes back after.
const programTabButton = byId("tabProgram");
const programTabTitle = programTabButton.getAttribute("title")!; // as autoTitle's
runner.onState((state, { kind }) => {
  if (state !== "idle" && kind === "rover") {
    programTabButton.dataset.running = "yes";
    programTabButton.setAttribute("title", "A program is driving the rover. Any drive press, Stop or Autonomous takes over.");
  } else if (state !== "idle") {
    programTabButton.dataset.running = "preview";
    programTabButton.setAttribute("title", "A preview is running on the simulator. Any drive press takes over.");
  } else {
    delete programTabButton.dataset.running;
    programTabButton.setAttribute("title", programTabTitle);
  }
});

// Leaving the Drive tab lets go of the held sticks (one STOP, only if one
// was driving): hidden, a stick can no longer be steered or centred, and
// the last move went on repeating until the thumb lifted. On the rover a
// held rotate button carries on, as it has nothing to steer and its release
// still arrives; a program or an exploring rover is left alone. On the simulator
// it goes too: off the Drive tab the view plays at the operator's speed,
// and at 4x each re-sent move ran out before the next (holdSimPlayback).
//
// Blockly sizes its workspace from its container, and a hidden tab has no
// size: fit it again whenever the tab is shown. So with the sticks, whose
// size may have changed while they were hidden (Driver.shown). The
// simulator's playback is held at 1x on the Drive tab alone.
tabs.onChange((tab) => {
  if (tab.id === "tabDrive") driver.shown();
  else if (driven.simulator) driver.standDown("tab");
  else driver.releaseSticks();
  holdSimPlayback();
  if (tab.id === "tabProgram") programTab.shown();
  markAlert();
});
// The View toggle folds the scan away on the Program tab, and with it the
// fault line: the chip says it instead (after ProgramTab's own listener).
byId("viewToggle").addEventListener("click", markAlert);
targetSwitch.onChange(holdSimPlayback);
holdSimPlayback();

// Blockly starts apart from the rest (src/blockly.ts), so driving never
// waits for it: the block editor is built once it is in. Without it the tab says
// so in the editor's place, and driving goes on as ever.
async function startBlockEditor(): Promise<void> {
  let blockly: BlocklyApi;
  try {
    blockly = await loadBlockly();
  } catch {
    programTab.editorUnavailable("The block editor could not load.");
    return;
  }
  try {
    askBlocklyQuestionsHere(blockly.Blockly);
    programTab.attachEditor(new BlockEditor(byId("programWorkspace"), { ...blockly, storageKey: "rover.program" }));
  } catch (err) {
    reportFault(err);
    programTab.editorUnavailable(`The block editor failed to start: ${(err as Error).message}`);
  }
}

// Blockly's own questions (deleting every block, or a variable still in
// use) are asked as the panel's are: in the page's one dialog, Cancel
// focused, rather than in Blockly's, where OK has the focus and a reflexive
// Enter deletes.
export function askBlocklyQuestionsHere(Blockly: BlocklyApi["Blockly"]): void {
  Blockly.dialog.setConfirm((message, callback) => {
    ask.ask({ title: "Delete blocks?", text: message, yes: "Delete" }).then(callback);
  });
}
startBlockEditor().catch(reportFault);

/* --- the simulator's word, in the Program console ------------------------ */

// What the preview has to say -- a bump, or that the real rover would start
// exploring here -- goes to the console beside the runner's own lines while
// a preview runs; otherwise the console said "Done." after a preview that
// bumped into the wall. A preview carries on from where the last one left the
// simulated rover, as SimView shows; the console says so as one starts away
// from the start, since Reset is in the simulator's bar, not here.
{
  const simulator = targets.simulator;
  let stopListening: (() => void) | null = null;
  runner.onState((state, { kind }) => {
    if (state === "running" && kind === "simulator" && !stopListening) {
      if (!simulator.state.atStart) {
        programTab.note("The preview goes on from where the last one left the simulated rover: Reset, in the simulator's bar, starts it over.");
      }
      stopListening = simulator.onLog(({ text, tone }) => programTab.note(`Simulator: ${text}`, tone));
    } else if (state === "idle" && stopListening) {
      stopListening();
      stopListening = null;
    }
  });
}

/* --- the look ------------------------------------------------------------ */

// The page's colours, picked under the gear (index.html has already put the
// remembered look on <html>), in a popover that is not modal (see
// index.html).
export const lookPicker = new LookPicker({ flavours: byId("flavourChoice"), themes: byId("lookChoice") });
new Popover(byId("options"), byId("optionsPanel"));

/* --- full screen ----------------------------------------------------------- */

// Under the themes in Options, never in the top.
new FullScreen({ row: byId("screenRow"), choice: byId("screenChoice"), doc: document });

// Whatever took the look's colours as plain values when it was built takes
// the new look's: the block editor's Blockly theme (look.ts paints the
// browser's own bar). Anything styled with var() follows by itself, the
// sticks among them, so a new look lets go of nothing and sends nothing.
lookPicker.onChange(() => programTab.restyle());

/* --- firmware updates ---------------------------------------------------- */

// New firmware for the rover, sent over the link from the Options popover.
// The rover stands itself down for an update, and ends one that anything
// drives it during: a program left running would only end the update, so
// starting one ends the program.
export const firmwareUpdate = new FirmwareUpdate({
  link,
  ui: {
    build: byId("firmwareBuild"),
    choose: byId<HTMLButtonElement>("firmwareChoose"),
    file: byId<HTMLInputElement>("firmwareFile"),
    chosen: byId("firmwareChosen"),
    password: byId<HTMLInputElement>("firmwarePassword"),
    start: byId<HTMLButtonElement>("firmwareStart"),
    cancel: byId<HTMLButtonElement>("firmwareCancel"),
    progress: byId<HTMLProgressElement>("firmwareProgress"),
    status: byId("firmwareStatus"),
  },
});
link.onTelemetry((data) => firmwareUpdate.show(data));
link.onState((state) => firmwareUpdate.linkState(state));
// Beside it, the commit this page was built from (vite.config.ts): a page
// built before the last pull is told apart only by this.
byId("panelBuild").textContent = __PANEL_BUILD__;
// Served from this computer, the page becomes an app to install (pwa.ts),
// and says under it when a newer build waits for its windows to close;
// served to the local network, one for a Home Screen that opens only while
// that computer serves it, which it says there.
becomeAnApp({
  onNewer: () => { byId("panelNewer").hidden = false; },
  onFault: reportFault,
  onNetwork: () => { byId("panelServed").hidden = false; },
});
link.onOta((message) => firmwareUpdate.reply(message));
firmwareUpdate.onStart(() => {
  if (runner.target === targets.rover) runner.abort("the rover's firmware is being updated.");
});
// So would the rover's checks, held (Driver.runChecks()): every RUN_CHECKS
// is a command. The rover's stand-down as the update begins ends them.
firmwareUpdate.onStart(() => driver.endChecks());

/* --- the rover's settings and checks -------------------------------------- */

// The rover's settings, in the Options popover's Rover section, as its
// settings frame reports them: each change is configuration, sent straight
// over the link, never a command, so it neither takes control nor stops an
// exploring rover. Nothing is offered on the simulator target, with no
// live link, or before the rover has reported its settings over this one
// (firmware from before reads a settings message as a STOP that takes
// control). Run checks is there too: the checks turn every wheel and drive
// the rover forward and sideways, so the panel asks first, in the page's
// one dialog, and the Driver holds them as it holds a move
// (Driver.runChecks()), so that every way a held move is let go of lets go
// of them; the rover ends them within a second of the last RUN_CHECKS.
// They need what the settings need (firmware with the one has the other).
// The checks are built first: until the settings are, they are off as with
// no link.
let settingsBuilt: RoverSettings | null = null;
const checks = new Checks({ driver, ask, whyOff: () => (settingsBuilt ? settingsBuilt.whyOff() : RoverSettings.WHY_OFF.down) });
const roverSettings = (settingsBuilt = new RoverSettings({
  link,
  checks,
  ui: {
    section: byId("roverSettings"),
    sonar: byId("sonarChoice"),
    aimRow: byId("aimRow"),
    aim: byId<HTMLInputElement>("aim"),
    aimOut: byId("aimOut"),
    pad: byId("padChoice"),
    padState: byId("padState"),
    priority: byId("priorityList"),
    bootChecks: byId("bootChecksChoice"),
    runChecks: byId<HTMLButtonElement>("runChecks"),
    status: byId("roverStatus"),
  },
}));
link.onSettings((frame) => roverSettings.show(frame));
link.onTelemetry((data) => {
  roverSettings.telemetry(data);
  checks.show(data);
});
link.onState((state) => roverSettings.linkState(state));
// After the target's own listener, above, which lets go of the checks.
targetSwitch.onChange((kind) => roverSettings.target(kind));
roverSettings.target(targetSwitch.kind);

// A drag on the scan's fan aims the sonar there, as the Aim slider does:
// a setting, never a command, and only while the settings can be changed.
scanView.onAim((deg) => roverSettings.aimAt(deg));
const aimable = () => scanView.aimable(roverSettings.whyOff() === "");
roverSettings.onChange(aimable);
aimable();

/* --- who has control ------------------------------------------------------ */

// While the pad or the USB console holds control, ranked above WiFi in the
// priority the rover reports, and this panel presses a drive control, the
// rover refuses the panel's moves (Stop aside), and a line at the view's
// top says why nothing moves.
const heldBy = new HeldBy({
  element: byId("heldBy"),
  who: byId("heldByWho"),
  driver,
  priority: () => {
    const reported = roverSettings.settings;
    return reported && reported.priority;
  },
});
link.onTelemetry((data) => heldBy.show(data));
link.onState((state) => heldBy.linkState(state));
targetSwitch.onChange((kind) => heldBy.target(kind));
heldBy.target(targetSwitch.kind);

/* --- the screen kept awake ------------------------------------------------ */

// While the rover's link is being made, up or stale, and while a program or
// a preview runs: a screen that locks hides the page, which stands down
// what it drives, and on iOS takes the link with it (ScreenAwake). The
// checks and a firmware update need the link, so its reason covers them.
const screenAwake = new ScreenAwake({ wakeLock: "wakeLock" in navigator ? navigator.wakeLock : undefined, doc: document });
link.onState((state) => screenAwake.want("link", state !== "down"));
runner.onState((state) => screenAwake.want("program", state !== "idle"));

/* --- the rover's log and graphs ------------------------------------------- */

// What the rover says besides telemetry, and telemetry sampled once a
// second, kept for the last 10 minutes (its log, its last 500 lines), in
// a drawer under the scan that Log opens: the lines, filtered by whose they
// are, and graphs of how the rover runs; Save downloads all of it.
export const roverHistory = new RoverHistory();
link.onLog((frame) => roverHistory.addLine(frame));
link.onTelemetry((data) => roverHistory.addTelemetry(data));
link.onMetrics((frame) => roverHistory.addMetrics(frame));
link.onSettings((frame) => roverHistory.addSettings(frame));
const roverGraphs = new RoverGraphs({ history: roverHistory, box: byId("graphs") });
new RoverLog({
  history: roverHistory,
  graphs: roverGraphs,
  ui: {
    toggle: byId("logToggle"),
    badge: byId("logBadge"),
    drawer: byId("roverLog"),
    pane: byId("logPane"),
    filter: byId("logFilter"),
    warnings: byId("logWarnings"),
    clear: byId<HTMLButtonElement>("logClear"),
    save: byId<HTMLButtonElement>("logSave"),
    lines: byId<HTMLOListElement>("logLines"),
    empty: byId("logEmpty"),
    graphs: byId("graphs"),
  },
});

/* --- the top's words, where they fit -------------------------------------- */

// Each of the top's cells says as much as its width allows: fitSteps tries
// its steps of data-fit (panel.css) from the most words to the fewest,
// measured, so it follows the fonts the device has. Each control in a cell
// is a slot as wide whatever it says, so the step follows the cell's width
// alone, never the link, the target or the rover's state, and nothing in
// either cell moves as they change (the critic's round 2: a badge or a
// switch to the simulator moved Autonomous 58 px). What comes and goes in
// the chip, the rover's name on the simulator target and the two alerts,
// is measured shown, all three (data-fitting, panel.css), so it always has
// its room; out of it, it takes none. Where the cells share a row the
// second cell's controls keep to its far end (panel.css), so the room the
// first takes as the chip says more comes out of the second's empty start,
// and nothing there moves either. Again whenever a cell changes size.
// Where the cells share a row, the first as wide as what it holds and the
// second the rest, either can run over, so both count, and the row. The
// address wherever the first cell has room for it, measured as the rest
// (the reviewers' round 2: an iPad upright has, where a 1280 px screen was
// asked). Neither cell's height can change: a cell is one line whatever it
// says. The alerts' words go after every other word but the link's, Sim
// and Auto and the rover's glyph for "Rover:" first. The second cell's
// steps: every word ("words"); its segments closer together and closer
// still ("tight", "snug"), keeping its 13 px words and Advanced whole down
// to a 375 px phone; 12 px words ("small"); and Adv for Advanced only on a
// 320 px phone ("short"), where Advanced whole is 15 px short. At 12 px
// on a 375 px phone and on a phone on its side, its words were a size
// under the first cell's (the critic's round 1).
const cellsRow = document.querySelector<HTMLElement>(".cells")!;
const firstCell = document.querySelector<HTMLElement>(".hcell.drives")!;
const secondCell = document.querySelector<HTMLElement>(".hcell.hands")!;
// Whether a box holds what it holds: nothing past its content box, the
// last control laid out included. scrollWidth alone missed a chip that ran
// into the cell's padding and touched its outline (the reviewers' round
// 2), and the popovers it hangs are out of the flow, so not counted.
export function runsPast(box: HTMLElement): boolean {
  if (box.scrollWidth > box.clientWidth) return true;
  const style = getComputedStyle(box);
  const end = box.getBoundingClientRect().left + box.clientWidth + (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.paddingRight) || 0);
  const inFlow = [...box.children].filter((child) => child.getBoundingClientRect().width > 0 && getComputedStyle(child).position !== "absolute");
  const last = inFlow[inFlow.length - 1];
  if (!last) return false;
  const rect = last.getBoundingClientRect();
  return rect.left + rect.width > end + 0.5;
}
const runsOver = () => runsPast(firstCell) || runsPast(secondCell) || cellsRow.scrollWidth > cellsRow.clientWidth;
// The second cell first: where the two share a row, the first takes what
// the second leaves.
function fitTheTop(): void {
  cellsRow.dataset.fitting = "yes";
  firstCell.dataset.fit = "lamp";
  fitSteps(secondCell, ["words", "tight", "snug", "small", "short"], runsOver);
  fitSteps(firstCell, ["host", "words", "short", "snug", "rover", "glyphs", "icons", "small", "lamp"], runsOver);
  delete cellsRow.dataset.fitting;
  sayChipWord();
  placeLinkPanel();
}
// At the last step the chip's word has the room the cell leaves it after
// the lamp, the rover's glyph, the alerts' glyphs and the caret, a slot
// whose width no word changes: the word is said there where it fits whole,
// and otherwise left to the chip's title and the link's popover (data-word
// "cut", panel.css), never cut short. Again as the chip says another word
// and as an alert comes or goes. Before the last step every word fits its
// slot, which is as wide as the longest.
// Its own lookups, not the consts above: markAlert() calls it, earlier.
function sayChipWord(): void {
  const word = byId("linkState");
  const cut = (chip.parentNode as HTMLElement).dataset.fit === "lamp" && word.getBoundingClientRect().width > (word.parentNode as HTMLElement).getBoundingClientRect().width + 0.5;
  if (cut) chip.dataset.word = "cut";
  else delete chip.dataset.word;
}
link.onSay(sayChipWord);
// The link's popover hangs from the chip's left edge (the critics' round
// 3: from the cells' left, it read as the first control's), below the
// cells: the chip's place in them, which only the fit above moves, since
// nothing before it changes width.
function placeLinkPanel(): void {
  const x = chip.getBoundingClientRect().left - cellsRow.getBoundingClientRect().left;
  byId("linkPanel").style.setProperty("--chip-x", `${Math.max(0, Math.round(x))}px`);
}
if (typeof ResizeObserver === "function") new ResizeObserver(fitTheTop).observe(cellsRow);
// The address, which the chip names at the first step, is no state: it
// changes only as the operator connects somewhere else, or edits it with no
// link (Link sets the chip's data-host).
if (typeof MutationObserver === "function") new MutationObserver(fitTheTop).observe(byId("linkChip"), { attributes: true, attributeFilter: ["data-host"] });
fitTheTop();

// The readouts' line the same way: the chip's temperature goes first, the
// least needed, then the values take the smaller type, and only then do
// the captions go, the phase's before the move's (each cell titled with its
// own), before a value is cut short, as each frame changes what it says: without its caption, a bare
// "STOP" read like a button (the critic's round 3). One line, one height,
// whatever it holds.
const readoutsLine = document.querySelector<HTMLElement>(".readouts")!;
// Its values shrink to fit, cut short: the line overflows where one is. A
// cell put out of sight (the chip's, past the first step) is 1 px wide, its
// value not cut short but not shown: counted as cut, every line that let
// the chip go let the captions go too.
const cutShort = (line: HTMLElement): boolean => [...line.querySelectorAll("output")].some((value) => (value.parentNode as HTMLElement).getBoundingClientRect().width > 1 && value.scrollWidth > value.clientWidth);
export const fitReadouts = () => fitSteps(readoutsLine, ["words", "nochip", "small", "nophase", "bare"], cutShort);
if (typeof ResizeObserver === "function") new ResizeObserver(fitReadouts).observe(readoutsLine);
if (typeof MutationObserver === "function") {
  new MutationObserver(fitReadouts).observe(readoutsLine, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
}
fitReadouts();
