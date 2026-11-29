/**
 * Driving: turns what the operator holds -- the sticks, the rotate buttons
 * and the drive keys -- and what a program asks for into the one command
 * this panel sends, and keeps re-sending it while it is held.
 *
 * One rule shapes most of this file: any command, STOP included, takes the
 * rover out of autonomous mode. So the panel sends only when the operator does
 * something, or to stop a motion it is itself driving -- never just because
 * the window lost focus or a mouse passed over a button while the rover was
 * exploring on its own.
 *
 *   new Driver({ link, stick, pivotStick, cw, ccw, speed, speedOut })
 *     link      anything with send(obj): a Link, or app.ts's way to the
 *               target the page's switch picks, which on the simulator
 *               sends it there in the Link's place;
 *     stick     the translate stick's box, the left one: it always
 *               translates, under either scheme;
 *     pivotStick
 *               the pivot stick's box, the right one: its quadrant picks a
 *               pivot in the family setFamily() names. It takes no press
 *               until enablePivots(true).
 *               Each box holds a nipplejs stick, built at the box's size:
 *               a box in a hidden tab has none, and gets its stick from
 *               shown(). The page positions and isolates each box
 *               (css/panel.css), since nipplejs places its knob in the box
 *               and over it, and draws the knob and ring at the size it
 *               likes. A press anywhere in the box arms the stick. Any move
 *               of a box on the screen under its held stick lets go of
 *               that stick (one STOP, only if it was driving): at once for
 *               a window resize or a phone turned, and otherwise (the
 *               layout above it changing, the page scrolling) at
 *               nipplejs's next report, before it can drive. A new size
 *               has that stick built again at it;
 *     cw, ccw   the rotate buttons;
 *     speed     the speed slider (0..SPEED_MAX), and speedOut its readout.
 *
 * Which input wins: the rotate button or drive key pressed last, then the
 * stick pressed last, then a program. Each input is tracked separately, so letting go of
 * one hands the rover straight back to the next still held. With nothing
 * held the rover stops -- but only if this panel was driving it. A held
 * input is re-sent every REPEAT_MS, each frame asking for MOVE_DURATION_MS;
 * a new direction goes out at once, a new speed in the same direction at
 * most every STICK_SEND_MS.
 *
 * The sticks are named "move" (the translate stick) and "pivot" where an
 * event says which stick it is about (onAsk, onManualInput).
 *
 * Extension points:
 *
 *   setFamily(family)
 *   family
 *       The pivot stick's family: FAMILY_PIVOT (the default) or
 *       FAMILY_PIVOT_SIDEWAYS, from mecanum.ts; anything else throws a
 *       RangeError. The stick maps through moveForStick(x, yUp, family).
 *       Changing the family while the stick is held re-steers at once: the
 *       new direction goes out immediately, as on the gamepad. That needs the
 *       page to keep the stick where it is as the family changes
 *       (css/panel.css does): a stick moved under the thumb is let go of at
 *       its next report instead (see stick, above).
 *
 *   enablePivots(on)
 *   pivots
 *       Whether the pivot stick takes a press. Nothing here checks the
 *       rover's scheme: offering the pivots only under ADVANCED is the
 *       caller's job. Turned off, a held pivot stick is let go of -- one
 *       STOP, and only if it was what this panel was sending -- and nothing
 *       it reports drives until it is on again and pressed afresh. Returns
 *       true when that let go of a deflected stick.
 *
 *   releaseSticks()
 *       Let go of both sticks behind the operator's back, for the Drive
 *       tab hidden: each drives again only from a fresh primary press,
 *       however long the thumb stays down, and its knob goes back to the
 *       centre under the thumb. What a stick was driving stops -- one
 *       STOP, and only if a stick was what this panel was sending. A held
 *       rotate button, key or program carries on, as when the operator
 *       lets go of a stick.
 *
 *   shown()
 *       The Drive tab is shown again. A stick whose box was resized while
 *       it was hidden, or that has never had a size to be built at, is
 *       built now, before a press can land on it: built a moment later, it
 *       would let go of the press.
 *
 *   holdKey(key, move)
 *   releaseKey(key)
 *   releaseKeys()
 *       A drive key on the keyboard (keys.ts), named by key (a string:
 *       anything else throws a TypeError, or does nothing for a release),
 *       is an input like a rotate button: held from holdKey() to releaseKey(), driving
 *       at the slider's speed and re-sent meanwhile, and the rotate button
 *       or key pressed last wins. move is a motion code (1 to 18; anything
 *       else throws a RangeError). holdKey() of a key already held changes
 *       nothing, and is not a press; otherwise it is one (onManualInput).
 *       releaseKey() of a key not held does nothing. releaseKeys() lets go
 *       of every held key, for a release that may never arrive: one STOP,
 *       and only if a key was what this panel was sending. A key let go of
 *       any way but its own release, a stand-down's included, drives again
 *       only from a fresh holdKey().
 *
 *   program(move, speed)
 *   endProgram()
 *       A third input, for a program runner. move is a motion code (1 to 18;
 *       anything else throws a RangeError, as does a speed that is not a
 *       finite number). speed is absolute, 0..SPEED_MAX, rounded and clamped,
 *       and not scaled by the slider. A held stick, rotate button or key
 *       wins over it; the program drives again once they are let go, unless it has
 *       ended. It is sent and re-sent like any held input. A later program()
 *       replaces the earlier one. endProgram() lets go of it: STOP goes out
 *       only if the program was what this panel was driving. Every stand-down
 *       below ends the program too, so a runner should listen to
 *       onStandDown and not assume its program is still held.
 *
 *   resumeAutonomous({ byProgram })
 *       What the Autonomous toggle does turned on: forget every held input,
 *       stop repeating, and send RESUME_AUTONOMOUS.
 *
 *   runChecks()
 *   endChecks()
 *   checking
 *       What Run checks does (checks.ts), once the operator has said the
 *       rover is on its stand: forget every held input, stop repeating,
 *       and hold the rover's checks, which turn its wheels. They are held
 *       as a move is: RUN_CHECKS goes out at once and again every
 *       REPEAT_MS, within the rover's CHECK_HOLD_MS, and the rover starts
 *       no wheel's step without a fresh one, so a panel that stops sending
 *       stops the wheels within a second. A press, as the Autonomous
 *       toggle's is: both events below are raised, the stand-down's reason
 *       "checks", so a program stops. Every way a held move is let go of
 *       lets go of the checks, sending nothing more: every stand-down and
 *       Stop, Autonomous, a press of any drive control (a stick pressed
 *       but not yet pushed among them), and linkStale(); so does any other
 *       command this Driver sends. endChecks() lets go of them too, sending
 *       nothing, for checks that ended or never started (checks.ts reads
 *       telemetry). checking says whether RUN_CHECKS is being re-sent.
 *
 *   stopRover({ byProgram, reason })
 *       What the Stop button does: forget every held input and send STOP,
 *       whether or not this panel was driving. It is how to stop an
 *       exploring rover. The Autonomous toggle turned off does the same
 *       with reason "autonomous", so its stand-down names the control
 *       that was pressed; reason is "stop" otherwise.
 *
 *       With byProgram true, a program's own "stop" or "start exploring"
 *       block: the same frames go out, but neither event below is raised.
 *       Nobody pressed anything, so nothing that waits for a press may take
 *       one as answered (a stick's "press again" caption went back to its
 *       own words over a stick still let go of), and the program that
 *       asked is not lost to it.
 *
 *   standDown(reason)
 *       The operator's attention or the link has gone: forget every held
 *       input and stop only what this panel is driving.
 *
 *   linkOpened()
 *       A link to the rover has just opened. What was held while none was
 *       open drove nothing (its stick said so), and must not start driving
 *       now: every held input is forgotten and drives again only from a
 *       fresh press, and nothing is sent, a STOP least of all, which would
 *       take control from a rover exploring on its own. No event is raised:
 *       with no link, nothing ran that a stand-down would end.
 *
 *   linkStale()
 *       Telemetry stopped though the socket is open. A held stick, rotate
 *       button or key keeps driving, as it always has: the operator is there and
 *       the lamp turns amber. A program is ended, since nobody is watching it
 *       through a link that has gone quiet.
 *
 *   onManualInput(fn)
 *       fn(stick) on every operator press of a drive control: a primary
 *       press on a stick that takes one (once armed, before nipplejs
 *       reports a deflection), with stick its name; a press of a rotate button or a
 *       drive key (after it has taken effect), and the Stop and Autonomous buttons
 *       (after they have acted), with stick undefined. Never on a hover, a
 *       right-, middle- or ctrl-click, a press on a button already held or
 *       on the pivot stick while it is off, nor on a program's own stop or
 *       start exploring.
 *
 *   onAsk(fn)
 *       fn(stick, pressed, move) each time what a stick asks for changes,
 *       with stick its name: pressed while a primary press holds it, and
 *       move the move code its push asks for, or null while it is centred
 *       or takes no press. A primary press on the pivot stick while it is
 *       off is pressed too, with move null, until that pointer lifts,
 *       though nothing drives from it. Raised for the words by each stick
 *       (family.ts), whatever the target makes of the move.
 *
 *   onStandDown(fn)
 *       fn(reason) after the driver stands down or halts, whether or not
 *       anything was held: "blur", "hidden", "pagehide", "target" and
 *       "tab" (from app.ts), "disconnect" and "linkLost" (the link went down),
 *       "stale" (linkStale), "stop" (stopRover), "autonomous"
 *       (resumeAutonomous, or stopRover from the toggle) and "checks"
 *       (runChecks). Not on an ordinary release of a control, nor on a
 *       program's own stop or start exploring.
 *
 *   driving
 *       A copy of the {move, speed} this panel is sending, or null.
 */

import { create } from "nipplejs";
import type { Family } from "./mecanum.ts";
import { FAMILY_PIVOT, FAMILY_PIVOT_SIDEWAYS, FAMILY_TRANSLATE, heldMotion, motionFor, moveForStick } from "./mecanum.ts";
import type { Command } from "./protocol.ts";
import { MOVE_DURATION_MS, REPEAT_MS, RESUME_AUTONOMOUS, ROTATE_CLOCKWISE, ROTATE_COUNTERCLOCKWISE, RUN_CHECKS, STICK_SEND_MS, STOP } from "./protocol.ts";
import { Listeners, isPrimaryPress } from "./support.ts";
import type { Timer } from "./support.ts";

// A nipplejs stick: the package names its type only as what create() makes.
type Nipple = ReturnType<typeof create>;


// The two sticks' names, where an event says which stick it is about.
export type StickName = "move" | "pivot";

// Where the Driver's commands go.
export interface DriverLink {
  send(command: Command): unknown;
}

// What a Driver is built from: where it sends, and the controls it reads.
export interface DriverOptions {
  link: DriverLink;
  stick: HTMLElement;
  pivotStick: HTMLElement;
  cw: HTMLElement;
  ccw: HTMLElement;
  speed: HTMLInputElement;
  speedOut: HTMLElement;
}

// What a deflected stick holds, out of 100 for x and yUp, and strength 0..1.
interface StickHeld {
  x: number;
  yUp: number;
  move: number;
  strength: number;
}

interface StickState {
  name: StickName;
  box: HTMLElement;
  family: Family;
  nipple: Nipple | null;
  built: number;
  pressedOn: string | null;
  armed: boolean;
  pointer: number | null;
  pressed: number;
  held: StickHeld | null;
  refused: number | null;
  told: { pressed: boolean; move: number | null };
}

interface HeldButton {
  button?: HTMLElement;
  pointerId?: number;
  key?: string;
  move: number;
}

interface DriveState {
  move: number;
  speed: number;
}

export class Driver {
  // Stick deflection, out of 100, below which the stick counts as centred.
  static DEADZONE = 12;
  // How long a stick's box keeps one size before its stick is rebuilt at
  // it: a window being dragged, or a phone turning, has settled by then.
  static REFIT_MS = 200;
  // The knob, in the page's blue shading toward the look's rim with a rim
  // of it, and the ring the knob travels in. nipplejs takes each as a CSS
  // background, which names the look's colours, so a new look repaints
  // them where they stand, building nothing and letting go of nothing.
  // css/panel.css sizes them.
  static KNOB = "radial-gradient(closest-side, transparent calc(100% - 2px), var(--stick-rim) 0), radial-gradient(circle 200px, var(--live) 5px, var(--stick-rim))";
  static RING = "radial-gradient(closest-side, transparent calc(100% - 2px), var(--stick-ring) 0)";

  #link: DriverLink;
  #speed: HTMLInputElement;
  // Per stick: its box, the nipplejs stick in it now and the size it was
  // built at, its family, and what it holds. Tracked apart, so that
  // lifting one thumb never cancels what the other is still holding.
  #sticks: StickState[] = [];
  #pivot: StickState; // the pivot stick, one of #sticks
  #pivots = false; // the pivot stick takes a press
  #presses = 0; // primary presses on the sticks so far, to tell which was last

  // What else is held. #steer() combines it with the sticks into the one
  // command to send.
  #held: { buttons: HeldButton[]; program: DriveState | null } = {
    // Rotate buttons and drive keys held, oldest first: {button, pointerId,
    // move} for a button, {key, move} for a key.
    buttons: [],
    program: null, // {move, speed} a program is holding
  };

  #driving: DriveState | null = null; // {move, speed} this panel is sending, or null
  #lastSentAt = 0; // performance.now() of the last drive command sent
  #repeatTimer: Timer | undefined = undefined;
  #checksTimer: Timer | undefined = undefined; // re-sends RUN_CHECKS while the checks are held

  #manualInputListeners = new Listeners<[stick?: StickName]>();
  #askListeners = new Listeners<[stick: StickName, pressed: boolean, move: number | null]>();
  #standDownListeners = new Listeners<[reason: string]>();

  constructor({ link, stick, pivotStick, cw, ccw, speed, speedOut }: DriverOptions) {
    this.#link = link;
    this.#speed = speed;

    this.#wireStick("move", stick, FAMILY_TRANSLATE);
    this.#pivot = this.#wireStick("pivot", pivotStick, FAMILY_PIVOT);
    this.#followLayout();
    this.#wireRotateButton(cw, ROTATE_CLOCKWISE);
    this.#wireRotateButton(ccw, ROTATE_COUNTERCLOCKWISE);

    speed.addEventListener("input", () => {
      speedOut.textContent = speed.value;
      this.#steer(); // a held input picks up the new limit
    });
  }

  get family(): Family {
    return this.#pivot.family;
  }

  get pivots(): boolean {
    return this.#pivots;
  }

  get driving(): DriveState | null {
    return this.#driving && { ...this.#driving };
  }

  get checking(): boolean {
    return this.#checksTimer !== undefined;
  }

  onManualInput(fn: (stick?: StickName) => void): () => void {
    return this.#manualInputListeners.add(fn);
  }

  onAsk(fn: (stick: StickName, pressed: boolean, move: number | null) => void): () => void {
    return this.#askListeners.add(fn);
  }

  onStandDown(fn: (reason: string) => void): () => void {
    return this.#standDownListeners.add(fn);
  }

  setFamily(family: Family): void {
    if (family !== FAMILY_PIVOT && family !== FAMILY_PIVOT_SIDEWAYS) throw new RangeError(`Not a pivot family: ${family}`);
    const stick = this.#pivot;
    stick.family = family;
    if (stick.held) stick.held.move = moveForStick(stick.held.x, stick.held.yUp, family);
    this.#tell(stick);
    this.#steer();
  }

  enablePivots(on: boolean): boolean {
    this.#pivots = Boolean(on);
    if (this.#pivots) return false;
    const deflected = this.#letGo(this.#pivot);
    this.#steer();
    return deflected;
  }

  // Disarming is what makes the release last (see #wireStick).
  releaseSticks(): void {
    for (const stick of this.#sticks) this.#letGo(stick);
    this.#steer();
  }

  shown(): void {
    this.#refit();
  }

  holdKey(key: string, move: number): void {
    if (typeof key !== "string") throw new TypeError(`holdKey() takes a key's name, not ${key}`);
    if (!motionFor(move)) throw new RangeError(`holdKey() takes a motion code, 1 to 18, not ${move}`);
    const held = this.#held;
    if (held.buttons.some((h) => h.key === key)) return;
    this.#letGoChecks();
    held.buttons.push({ key, move });
    this.#steer();
    this.#manualInputListeners.emit();
  }

  releaseKey(key: string): void {
    if (typeof key !== "string") return; // a rotate button's entry has no key
    const held = this.#held;
    const i = held.buttons.findIndex((h) => h.key === key);
    if (i < 0) return;
    held.buttons.splice(i, 1);
    this.#steer();
  }

  releaseKeys(): void {
    const held = this.#held;
    held.buttons = held.buttons.filter((h) => h.key === undefined);
    this.#steer();
  }

  program(move: number, speed: number): void {
    this.#held.program = heldMotion("program()", move, speed);
    this.#steer();
  }

  endProgram(): void {
    if (!this.#held.program) return;
    this.#held.program = null;
    this.#steer();
  }

  resumeAutonomous({ byProgram = false }: { byProgram?: boolean } = {}): void {
    // Stop repeating first: the next repeated move would take control straight
    // back. RESUME_AUTONOMOUS releases the motors itself.
    this.#releaseInputs();
    this.#stopRepeating();
    this.#send(RESUME_AUTONOMOUS, 0);
    if (byProgram) return;
    this.#manualInputListeners.emit();
    this.#standDownListeners.emit("autonomous");
  }

  // As resumeAutonomous(): any other command ends the checks, so nothing
  // held may repeat beside them.
  runChecks(): void {
    this.#releaseInputs();
    this.#stopRepeating();
    this.#holdChecks();
    this.#manualInputListeners.emit();
    this.#standDownListeners.emit("checks");
  }

  endChecks(): void {
    this.#letGoChecks();
  }

  stopRover({ byProgram = false, reason = "stop" }: { byProgram?: boolean; reason?: string } = {}): void {
    this.#releaseInputs();
    this.#halt();
    if (byProgram) return;
    this.#manualInputListeners.emit();
    this.#standDownListeners.emit(reason);
  }

  standDown(reason: string): void {
    this.#releaseInputs();
    if (this.#driving) this.#halt();
    this.#standDownListeners.emit(reason);
  }

  linkOpened(): void {
    this.#releaseInputs();
    this.#stopRepeating();
  }

  linkStale(): void {
    this.#letGoChecks();
    this.endProgram();
    this.#standDownListeners.emit("stale");
  }

  /* --- arbitration ------------------------------------------------------- */

  // The command the held inputs call for, or null: see "Which input wins"
  // above.
  #wanted(): DriveState | null {
    const held = this.#held;
    const limit = Number(this.#speed.value);
    const button = held.buttons[held.buttons.length - 1];
    if (button) return { move: button.move, speed: limit };
    let last: StickState | null = null;
    for (const stick of this.#sticks) {
      if (stick.held && (!last || stick.pressed > last.pressed)) last = stick;
    }
    if (last) {
      const { move, strength } = last.held!;
      return { move, speed: Math.round(strength * limit) };
    }
    if (held.program) return { move: held.program.move, speed: held.program.speed };
    return null;
  }

  // The one place that decides what to send, called whenever an input changes.
  #steer(): void {
    const next = this.#wanted();
    const driving = this.#driving;
    if (!next) {
      if (driving) this.#halt();
      return;
    }

    const changed = !driving || next.move !== driving.move || next.speed !== driving.speed;
    const turned = !driving || next.move !== driving.move;
    this.#driving = next;
    if (turned || (changed && performance.now() - this.#lastSentAt >= STICK_SEND_MS)) this.#transmit();
  }

  // Send what is being driven and schedule its repeat. The repeat counts from
  // this send, whatever caused it. A fixed-phase interval could tick a few
  // milliseconds after a stick send and put a second speed on the wire -- two
  // motor rewrites a frame apart, which is what STICK_SEND_MS exists to prevent.
  #transmit(): void {
    if (!this.#driving) return;
    this.#send(this.#driving.move, this.#driving.speed);
    this.#lastSentAt = performance.now();
    clearTimeout(this.#repeatTimer);
    this.#repeatTimer = setTimeout(() => this.#transmit(), REPEAT_MS);
  }

  // Any other command ends the rover's checks, so the re-sends stop with it.
  #send(move: number, speed: number): void {
    if (move !== RUN_CHECKS) this.#letGoChecks();
    this.#link.send({ move, speed, duration: MOVE_DURATION_MS });
  }

  // RUN_CHECKS now and every REPEAT_MS, the repeat counting from this send.
  #holdChecks(): void {
    this.#send(RUN_CHECKS, 0);
    this.#checksTimer = setTimeout(() => this.#holdChecks(), REPEAT_MS);
  }

  // Nothing is sent: the rover ends the checks itself once the re-sends stop.
  #letGoChecks(): void {
    clearTimeout(this.#checksTimer);
    this.#checksTimer = undefined;
  }

  #stopRepeating(): void {
    this.#driving = null;
    clearTimeout(this.#repeatTimer);
    this.#repeatTimer = undefined;
  }

  // Always sends STOP, which ends autonomous mode too: only Stop and the end of
  // a motion this panel drove may call it.
  #halt(): void {
    this.#stopRepeating();
    this.#send(STOP, 0);
  }

  // Forget a stick's press, and what it held: true when it was deflected.
  // Disarmed, it drives again only from a fresh press (see #wireStick), and
  // nipplejs ends the press it was following: its knob goes back to the
  // centre, and nothing more that pointer does reaches it. Forgotten
  // first, because nipplejs reports that end at once (#onEnd), which must
  // find nothing left to let go of: otherwise a let-go of both sticks
  // steered between the two, and sent the other stick's move before the
  // STOP. The caller steers.
  #letGo(stick: StickState): boolean {
    const deflected = stick.held !== null;
    const pressed = stick.armed || deflected;
    stick.held = null;
    stick.armed = false;
    stick.refused = null;
    if (pressed) stick.nipple?.getJoystickByUid()?.end();
    this.#tell(stick);
    return deflected;
  }

  // Tell the onAsk listeners what a stick asks for, if that has changed.
  #tell(stick: StickState): void {
    const pressed = stick.armed || stick.refused !== null;
    const move = stick.held ? stick.held.move : null;
    if (pressed === stick.told.pressed && move === stick.told.move) return;
    stick.told = { pressed, move };
    this.#askListeners.emit(stick.name, pressed, move);
  }

  // Forget every held input. The sticks are disarmed too (see #wireStick),
  // and a program's input goes, or the next #steer() would hand the rover to
  // it.
  #releaseInputs(): void {
    this.#letGoChecks();
    const held = this.#held;
    for (const stick of this.#sticks) this.#letGo(stick);
    for (const { button } of held.buttons) if (button) delete button.dataset.held;
    held.buttons = [];
    held.program = null;
  }

  /* --- the controls ------------------------------------------------------ */

  // Holding a control is not asking for its menu, and a menu that did open
  // would swallow the release. On touch screens a long press, which is how
  // these controls are held, raises contextmenu too.
  static #suppressMenu(control: EventTarget): void {
    control.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  // Every listener here is on the stick's box, not on what nipplejs builds
  // in it, so each goes on working for a stick built again (#refit).
  #wireStick(name: StickName, box: HTMLElement, family: Family): StickState {
    const stick: StickState = {
      name, box, family,
      nipple: null, // the nipplejs stick in the box now
      built: 0, // the box's size it was built at, px; 0 for none yet
      pressedOn: null, // the box on screen at its last primary press (#boxOf)
      armed: false, // a primary press on it that nothing has cancelled
      pointer: null, // the pointer of its last press
      pressed: 0, // which press that was, of #presses
      held: null, // {x, yUp, move, strength 0..1} while it is deflected
      refused: null, // the pointer of a primary press the stick took while off
      told: { pressed: false, move: null }, // what onAsk last said of it
    };
    this.#sticks.push(stick);

    Driver.#suppressMenu(box);

    // nipplejs starts on a press of any button, and a press on a stick that
    // is off. So the panel arms the stick itself, only on a primary press
    // on a stick that takes one, and keeps any other press from nipplejs
    // altogether, in the capture phase, before nipplejs's own listener on
    // the box. A right-click whose release a context menu took, or a
    // ctrl-click, left a stick driving with no button held. Arming is what
    // a let-go undoes (#letGo): without it, a stick let go of behind the
    // operator's back -- Stop, Autonomous, blur or link loss under a
    // resting thumb or a held mouse button -- drove again at its next move,
    // knocking the rover out of autonomous mode if it was exploring.
    // The box is recorded after the listeners have run: what they redraw
    // for the press (the pivot stick's "Press again" going back to its own
    // words) is part of the layout the thumb pressed into. nipplejs then
    // measures the stick there too: it would measure the press against
    // where the stick was when it last looked, and a stick moved since by a
    // row above it coming or going drove at full speed the wrong way.
    // A primary press on the pivot stick while it is off drives nothing,
    // but is told (onAsk) until it lifts, so its line can say why.
    // A second finger on a stick already pressed is no press at all:
    // taken as one, it measured the held stick afresh where it had moved,
    // so the first thumb's next report drove the other way where it should
    // have let go, and it took the stick pressed last from the other one.
    box.addEventListener("pointerdown", (event) => {
      if ((stick.armed || stick.refused !== null) && event.pointerId !== stick.pointer) {
        event.stopImmediatePropagation();
        return;
      }
      stick.pointer = event.pointerId;
      const off = stick === this.#pivot && !this.#pivots;
      if (!isPrimaryPress(event) || off) {
        event.stopImmediatePropagation();
        if (off && isPrimaryPress(event)) {
          stick.refused = event.pointerId;
          this.#tell(stick);
        }
        return;
      }
      this.#letGoChecks();
      stick.armed = true;
      stick.pressed = ++this.#presses;
      this.#manualInputListeners.emit(name);
      stick.pressedOn = Driver.#boxOf(stick);
      stick.nipple?.reposition();
      this.#tell(stick);
    }, true);
    const lifted = (event: PointerEvent) => {
      if (stick.refused !== event.pointerId) return;
      stick.refused = null;
      this.#tell(stick);
    };
    document.addEventListener("pointerup", lifted);
    document.addEventListener("pointercancel", lifted);

    // A touch the system takes away -- an edge-swipe gesture, a
    // notification shade, an alert -- ends in a cancel, and without this
    // the last move went on repeating every 200 ms with no finger on the
    // screen. nipplejs ends its press on one too, but stopping never
    // depends on it.
    const cancel = () => {
      this.#letGo(stick);
      this.#steer();
    };
    box.addEventListener("pointercancel", cancel);
    box.addEventListener("touchcancel", cancel);

    this.#build(stick);
    return stick;
  }

  // A stick in its box, at the box's size, and none in a box with no size
  // (a hidden tab's). Its travel is half the size nipplejs is given, so a
  // full push is a quarter of the box from the centre, as it always was.
  #build(stick: StickState): void {
    const size = Math.min(stick.box.clientWidth, stick.box.clientHeight);
    if (size === 0) return;
    const nipple = create({
      zone: stick.box,
      mode: "static",
      position: { left: "50%", top: "50%" },
      size: Math.round(size / 2),
      color: { front: Driver.KNOB, back: Driver.RING },
      restOpacity: 1,
    });
    nipple.on("move", (event) => this.#onStick(stick, event.data.vector));
    nipple.on("end", () => this.#onEnd(stick));
    stick.nipple = nipple;
    stick.built = size;
  }

  // A window resized or a phone turned can move a stick's box, resize it
  // (--stick), or both.
  //
  // Moved or resized under a held stick, the thumb or mouse resting where it
  // was on the screen rests elsewhere on the stick, and nipplejs's next
  // report would turn one motion into another: a 375 x 812 phone turned on
  // its side moves the box and keeps its size (54vw upright is 54vmin on
  // its side), and a thumb that held it forward drove the rover backward,
  // with no STOP between. So the stick is let go at once, as the pivots
  // turned off let go of the pivot stick. A resize that leaves the box
  // where it was lets go of nothing. A move that no resize reports is
  // caught at the stick's next report (#onStick).
  //
  // Resized, a box also needs a stick of its new size: one left at the old
  // size reached past the box, or short of its edge. Once the size has held
  // for REFIT_MS, the stick is built again.
  #followLayout(): void {
    window.addEventListener("resize", () => {
      const moved = this.#sticks.filter((stick) => (stick.held || stick.armed) && Driver.#boxOf(stick) !== stick.pressedOn);
      if (moved.length === 0) return;
      for (const stick of moved) this.#letGo(stick);
      this.#steer();
    });
    if (typeof ResizeObserver !== "function") return;
    let settle: Timer | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(settle);
      settle = setTimeout(() => this.#refit(), Driver.REFIT_MS);
    });
    for (const stick of this.#sticks) observer.observe(stick.box);
  }

  // Where a stick's box is on the screen, and its size: what a thumb or a
  // mouse resting on it is measured against.
  static #boxOf(stick: StickState): string {
    const { left, top, width, height } = stick.box.getBoundingClientRect();
    return `${left},${top},${width},${height}`;
  }

  // A new stick in each box whose size has changed since its stick was
  // built. A hidden tab's box has no size, and nipplejs cannot build at
  // none; shown again (shown()), a stick needs building only if its size
  // changed meanwhile, or it has never had one.
  //
  // A stick built again under a press is let go of first, as the pivots
  // turned off let go of the pivot stick: one STOP if it was driving, and
  // nothing more until a fresh press. The other stick is left as it is.
  // Ended before it goes: nipplejs forgets a press only as it ends, and a
  // stick destroyed under one kept it, and reported every later move of
  // that pointer as an error.
  #refit(): void {
    let letGo = false;
    for (const stick of this.#sticks) {
      const size = Math.min(stick.box.clientWidth, stick.box.clientHeight);
      if (size === 0 || size === stick.built) continue;
      letGo = this.#letGo(stick) || letGo;
      stick.nipple?.destroy();
      stick.nipple = null;
      this.#build(stick);
    }
    if (letGo) this.#steer();
  }

  // nipplejs reports a push as a vector out of 1 for each axis, up
  // positive, and the knob clamped to its travel: rounded here to whole
  // hundredths, since an axis push comes back off the axis by a hair
  // (nipplejs works through an angle), and moveForStick() reads the signs:
  // a pivot stick pushed straight up turned into the quadrant beside.
  //
  // nipplejs measures the thumb against where the stick was when the press
  // began. A box that has moved on the screen since, by anything a window
  // resize does not report (a row above it coming or going, the page
  // scrolling), turns the resting thumb's next report into another
  // motion: so that report lets go of the stick instead (one STOP, only if
  // it was driving).
  #onStick(stick: StickState, vector: { x: number; y: number }): void {
    if (stick.armed && Driver.#boxOf(stick) !== stick.pressedOn) {
      this.#letGo(stick);
      this.#steer();
      return;
    }
    const x = Math.round(vector.x * 100);
    const yUp = Math.round(vector.y * 100);
    const magnitude = Math.min(100, Math.hypot(x, yUp));

    // An unarmed stick counts as centred, whatever nipplejs reports.
    if (!stick.armed || magnitude < Driver.DEADZONE) {
      stick.held = null;
    } else {
      stick.held = { x, yUp, move: moveForStick(x, yUp, stick.family), strength: magnitude / 100 };
    }
    this.#tell(stick);
    this.#steer();
  }

  // nipplejs ended a press itself: the pointer lifted, or was cancelled. A
  // stick the panel had let go of already has nothing to forget (#letGo).
  #onEnd(stick: StickState): void {
    if (!stick.armed && stick.held === null) return;
    stick.held = null;
    stick.armed = false;
    this.#tell(stick);
    this.#steer();
  }

  // A button holds only for the pointer that pressed it. Pointer Events fire
  // pointerleave for a mouse merely passing over, so without the pointerId
  // check a hover sent STOP -- and knocked an exploring rover into manual.
  #wireRotateButton(button: HTMLElement, move: number): void {
    Driver.#suppressMenu(button);

    button.addEventListener("pointerdown", (event) => {
      // Touch and pen presses arrive as button 0 too.
      if (!isPrimaryPress(event)) return;
      event.preventDefault();
      const held = this.#held;
      if (held.buttons.some((h) => h.button === button)) return;
      this.#letGoChecks();
      button.dataset.held = "yes";
      held.buttons.push({ button, pointerId: event.pointerId, move });
      this.#steer();
      this.#manualInputListeners.emit();
    });

    const release = (event: PointerEvent) => {
      const held = this.#held;
      const i = held.buttons.findIndex((h) => h.button === button && h.pointerId === event.pointerId);
      if (i < 0) return;
      held.buttons.splice(i, 1);
      delete button.dataset.held;
      this.#steer();
    };
    button.addEventListener("pointerup", release);
    button.addEventListener("pointerleave", release);
    button.addEventListener("pointercancel", release);
  }
}
