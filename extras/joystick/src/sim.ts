/**
 * The simulator: a preview of what a block program or the Drive tab's
 * controls would make the rover do, worked out here and drawn by SimView,
 * with nothing sent to the rover.
 *
 *   RoverSim    the chassis: its pose, the command it is carrying out, and
 *               how the four wheels move it
 *   Room        walls and boxes, and where a sonar ping meets them
 *   SimSonar    the servo sweep the firmware runs in manual mode, and what
 *               each bearing last read
 *   SimTarget   the program runner's Target over all three, on a simulated
 *               clock of its own (see below), which also takes the Drive
 *               tab's commands
 *
 * It is a preview, not a promise. The wheels follow ideal mecanum kinematics
 * with no slip, inertia or motor lag; the sonar is one ray per ping; contact
 * stops the chassis dead. The numbers that describe this particular rover are
 * estimates, kept together under "calibration" with how to measure each.
 *
 * Frames. The world is in metres, x to the right of the screen and y up it,
 * with headings in radians counter-clockwise from +x. The rover's own frame
 * has x out of its nose and y out of its left side, so a twist (vx, vy, w) is
 * forward speed, leftward speed and counter-clockwise turn rate: MOVE_RIGHT
 * has vy < 0 and ROTATE_CLOCKWISE w < 0.
 *
 * Nothing here touches the DOM, the Link or the Driver: this file also loads
 * in Node, for test/sim.test.ts.
 */

import { heldMotion, motionFor } from "./mecanum.ts";
import { FAR_CM, MODE_AUTONOMOUS, MODE_MANUAL, MOTOR_SPEED_LIMIT, MOVE_BACKWARD, MOVE_DIAGONAL135, MOVE_DIAGONAL225, MOVE_DIAGONAL315, MOVE_DIAGONAL45, MOVE_DURATION_MS, MOVE_FORWARD, MOVE_LEFT, MOVE_RIGHT, PIVOT_LEFT_BACKWARD, PIVOT_LEFT_FORWARD, PIVOT_RIGHT_BACKWARD, PIVOT_RIGHT_FORWARD, PIVOT_SIDEWAYS_BACKWARD_LEFT, PIVOT_SIDEWAYS_BACKWARD_RIGHT, PIVOT_SIDEWAYS_FORWARD_LEFT, PIVOT_SIDEWAYS_FORWARD_RIGHT, REPEAT_MS, RESUME_AUTONOMOUS, ROTATE_CLOCKWISE, ROTATE_COUNTERCLOCKWISE, SCHEME_ADVANCED, SCHEME_NORMAL, SPEED_MAX, STOP, TELEMETRY_MS } from "./protocol.ts";
import type { Mode, Scheme, Telemetry } from "./protocol.ts";
import type { BearingKey } from "./scan.ts";
import { Listeners, abortableWait, clamp, radians, reportFault } from "./support.ts";

// A point in the world, in metres.
export interface Point {
  x: number;
  y: number;
}

// Where the chassis is: its centre, and its heading in radians
// counter-clockwise from +x.
export interface Pose extends Point {
  heading: number;
}

// Forward speed, leftward speed (m/s) and counter-clockwise turn rate
// (rad/s), in the rover's frame.
export interface Twist {
  vx: number;
  vy: number;
  w: number;
}

// What this file reads comes from support.ts, protocol.ts and mecanum.ts, as
// modules, so it loads the same in the page and in Node.

/* --- calibration ---------------------------------------------------------- */

// Every number in this block describes the physical rover and is an estimate
// until the bench measures it. Each says how.

// Wheel surface speed at SPEED_MAX, m/s. A TT gear motor is rated about
// 200 rpm at 6 V, which on a 60 mm wheel is 0.63 m/s. At full duty the shield
// gives it about twice that voltage from the 3S pack (docs/BOM.md), but the
// 0.5 kg chassis loads it and mecanum rollers slip, so this takes the rated
// figure rather than double it. To measure: time MOVE_FORWARD at speed 128
// over 1 m of floor, t seconds; then this is (1 / t) x (SPEED_MAX -
// SIM_DEADBAND_PWM) / (128 - SIM_DEADBAND_PWM), which is 2 / t with no
// deadband.
export const SIM_WHEEL_MAX_MPS = 0.6;

// The duty below which the wheels do not turn at all. To measure: raise the
// speed of MOVE_FORWARD from 0 in steps of 8 with the wheels on the floor, and
// note the first that moves the rover. 0 means speed maps to wheel speed
// linearly from 0.
export const SIM_DEADBAND_PWM = 0;

// How hard a released (FREE) wheel resists turning, 0 to 1. A TT gearbox
// neither spins freely nor locks when the shield lets it go. 0 lets it turn
// as the motion needs; 1 holds it as firmly as a driven wheel holds its
// speed. To judge it: with the motors released, push the rover along the
// floor by hand, and compare the effort with pushing it while the wheels are
// lifted. (No row of today's wheel table needs a released wheel to turn, so
// for now it changes nothing; see RoverSim.twistForWheels.)
export const SIM_RELEASED_DRAG = 0.25;

// The chassis plate (docs/BOM.md: 255 x 160 mm, the kit's own figure), which
// is also the footprint the simulator keeps out of walls, and the wheels set
// in its corners. Where the wheels sit is a guess: the kit's photo
// (images/mechanical/chassis-size.jpeg) shows them under the plate, inboard
// of its ends. So is the sensor's place, at the middle of the front edge.
// Measure the axle-to-axle and wheel-to-wheel distances on the rover.
export const SIM_CHASSIS = Object.freeze({ lengthM: 0.255, widthM: 0.160 });
export const SIM_WHEEL = Object.freeze({
  diameterM: 0.060, // docs/BOM.md, unverified
  widthM: 0.026,
  halfBaseM: 0.0925, // front axle to the centre: 255 / 2 - 30 - 5 mm
  halfTrackM: 0.067, // wheel centre to the centre line: 160 / 2 - 26 / 2 mm
});

// The HC-SR04, from its datasheet: no echo comes back from beyond about 4 m,
// nor from a surface met more than about 60 degrees off its normal (the sound
// glances off it). Either reads as no echo, FAR_CM.
export const SIM_SONAR = Object.freeze({ rangeCm: 400, maxIncidenceDeg: 60 });

/* --- the chassis ---------------------------------------------------------- */

export interface RoverSimOptions {
  pose?: Pose;
  releasedDrag?: number;
}

// A new contact: the obstacle's name, and roughly where it was met.
export interface Bump {
  obstacle: string;
  at: Point;
}

export class RoverSim {
  // The firmware's wheel table: PATTERNS in src/MovePatterns.cpp, copied row
  // for row and in its column order -- front-left, front-right, REAR-RIGHT,
  // rear-left. FWD and BACK are the way a wheel turns; FREE is released.
  // test/sim.test.ts reads that file and fails if a row here drifts from it.
  static WHEELS: Readonly<Record<number, readonly number[]>> = (() => {
    const FWD = 1;
    const BACK = -1;
    const FREE = 0;
    return Object.freeze({
      [STOP]: [FREE, FREE, FREE, FREE],
      [MOVE_FORWARD]: [FWD, FWD, FWD, FWD],
      [MOVE_BACKWARD]: [BACK, BACK, BACK, BACK],
      [MOVE_RIGHT]: [FWD, BACK, FWD, BACK],
      [MOVE_LEFT]: [BACK, FWD, BACK, FWD],
      [MOVE_DIAGONAL45]: [FWD, FREE, FWD, FREE],
      [MOVE_DIAGONAL135]: [FREE, FWD, FREE, FWD],
      [MOVE_DIAGONAL225]: [BACK, FREE, BACK, FREE],
      [MOVE_DIAGONAL315]: [FREE, BACK, FREE, BACK],
      [PIVOT_RIGHT_FORWARD]: [FWD, FREE, FREE, FWD],
      [PIVOT_RIGHT_BACKWARD]: [BACK, FREE, FREE, BACK],
      [PIVOT_LEFT_FORWARD]: [FREE, FWD, FWD, FREE],
      [PIVOT_LEFT_BACKWARD]: [FREE, BACK, BACK, FREE],
      [PIVOT_SIDEWAYS_FORWARD_RIGHT]: [FWD, BACK, FREE, FREE],
      [PIVOT_SIDEWAYS_FORWARD_LEFT]: [BACK, FWD, FREE, FREE],
      [PIVOT_SIDEWAYS_BACKWARD_RIGHT]: [FREE, FREE, FWD, BACK],
      [PIVOT_SIDEWAYS_BACKWARD_LEFT]: [FREE, FREE, BACK, FWD],
      [ROTATE_CLOCKWISE]: [FWD, BACK, BACK, FWD],
      [ROTATE_COUNTERCLOCKWISE]: [BACK, FWD, FWD, BACK],
    });
  })();

  // Standard X-configuration mecanum inverse kinematics, in the table's
  // column order. Row i gives wheel i's surface speed from (vx, vy, k*w), where
  // k is half the wheelbase plus half the track:
  //   FL = vx - vy - k*w    FR = vx + vy + k*w
  //   RR = vx - vy + k*w    RL = vx + vy - k*w
  // It is the arrangement in which the table's MOVE_RIGHT strafes right and
  // ROTATE_CLOCKWISE turns clockwise, as docs/mecanum.md says they do.
  static ROWS: ReadonlyArray<readonly number[]> = Object.freeze([[1, -1, -1], [1, 1, 1], [1, -1, 1], [1, 1, -1]].map((row) => Object.freeze(row)));
  static K = SIM_WHEEL.halfBaseM + SIM_WHEEL.halfTrackM;

  // Where each wheel sits in the rover frame, in the same order.
  static WHEEL_AT = Object.freeze([[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([x, y]) =>
    Object.freeze({ x: x * SIM_WHEEL.halfBaseM, y: y * SIM_WHEEL.halfTrackM })));

  // The sonar, at the middle of the chassis' front edge.
  static SENSOR_AT = Object.freeze({ x: SIM_CHASSIS.lengthM / 2, y: 0 });

  // The most speed a command gets: Rover::drive() clamps every command to
  // tuning::MOTOR_SPEED_LIMIT (protocol.ts), and so does the preview. Once the
  // operator lowers the limit, as the README advises, a preview at the raw
  // speed drove half as far again as the rover would. A static, so that the
  // tests can try a lower limit than today's.
  static SPEED_LIMIT = MOTOR_SPEED_LIMIT;

  // So small that with no drag the solution is the driven wheels' own
  // minimum-norm one, and the solve never meets a singular matrix.
  static #TIKHONOV = 1e-9;

  // The twist one unit of wheel surface speed gives a move, as {vx, vy, w}
  // per m/s (w in rad/s), or all zero for STOP and anything that is not a
  // motion.
  static unitTwist(move: number, releasedDrag: number = SIM_RELEASED_DRAG): Twist {
    if (!motionFor(move)) return { vx: 0, vy: 0, w: 0 };
    return RoverSim.twistForWheels(RoverSim.WHEELS[move], releasedDrag);
  }

  // The same for any four wheel directions, in the table's column order.
  //
  // Each driven wheel is a constraint "this wheel's speed is +-1", with weight
  // 1; each released wheel is a constraint "this wheel's speed is 0", with
  // weight releasedDrag (on its squared error). The weighted least-squares
  // solution for (vx, vy, k*w) is the motion that best satisfies them all.
  // With releasedDrag 0 the released wheels are ignored, and the motion is the
  // smallest that turns the driven wheels as commanded.
  //
  // Every two-wheel row in the firmware's table turns out to need no turn at
  // all from its released wheels, so for those rows releasedDrag changes
  // nothing. It matters for a row that would make a released wheel turn: one
  // driving a diagonal pair against itself, as code 15 once did, only spins
  // the rover, and drag slows that spin.
  static twistForWheels(wheels: readonly number[], releasedDrag: number = SIM_RELEASED_DRAG): Twist {
    const drag = clamp(releasedDrag, 0, 1);
    // Normal equations: (sum weight * r r^T + tiny I) u = sum weight * s * r.
    const m: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const b: number[] = [0, 0, 0];
    wheels.forEach((direction, i) => {
      const weight = direction === 0 ? drag : 1;
      const r = RoverSim.ROWS[i];
      for (let row = 0; row < 3; row++) {
        b[row] += weight * direction * r[row];
        for (let col = 0; col < 3; col++) m[row][col] += weight * r[row] * r[col];
      }
    });
    for (let d = 0; d < 3; d++) m[d][d] += RoverSim.#TIKHONOV;
    const [vx, vy, kw] = RoverSim.#solve3(m, b);
    return { vx: RoverSim.#clean(vx), vy: RoverSim.#clean(vy), w: RoverSim.#clean(kw / RoverSim.K) };
  }

  // Wheel surface speed, m/s, for a speed byte.
  static wheelMps(speed: number): number {
    const usable = SPEED_MAX - SIM_DEADBAND_PWM;
    return (SIM_WHEEL_MAX_MPS * Math.max(0, Math.min(SPEED_MAX, speed) - SIM_DEADBAND_PWM)) / usable;
  }

  // The chassis' corners in the world, for a pose: front-left, front-right,
  // rear-right, rear-left.
  static footprint(pose: Pose): Point[] {
    const hl = SIM_CHASSIS.lengthM / 2;
    const hw = SIM_CHASSIS.widthM / 2;
    return [[hl, hw], [hl, -hw], [-hl, -hw], [-hl, hw]].map(([x, y]) => RoverSim.toWorld(pose, { x, y }));
  }

  // A point in the rover's frame, in the world.
  static toWorld(pose: Pose, { x, y }: Point): Point {
    const c = Math.cos(pose.heading);
    const s = Math.sin(pose.heading);
    return { x: pose.x + c * x - s * y, y: pose.y + s * x + c * y };
  }

  // An angle in radians, wrapped into -pi..pi.
  static wrap(angle: number): number {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  // Whether two poses are the same within eps (metres, and radians of heading).
  static samePose(a: Pose, b: Pose, eps: number): boolean {
    return Math.hypot(a.x - b.x, a.y - b.y) < eps && Math.abs(RoverSim.wrap(a.heading - b.heading)) < eps;
  }

  // The pose after holding a twist for `seconds`, integrated exactly (the
  // twist is constant over a step, so the path is an arc or a line).
  static advance(pose: Pose, { vx, vy, w }: Twist, seconds: number): Pose {
    const turn = w * seconds;
    let dx: number;
    let dy: number;
    if (Math.abs(turn) < 1e-12) {
      dx = vx * seconds;
      dy = vy * seconds;
    } else {
      const sin = Math.sin(turn);
      const cos = Math.cos(turn);
      dx = (vx * sin + vy * (cos - 1)) / w;
      dy = (vx * (1 - cos) + vy * sin) / w;
    }
    const moved = RoverSim.toWorld(pose, { x: dx, y: dy });
    return { x: moved.x, y: moved.y, heading: RoverSim.wrap(pose.heading + turn) };
  }

  #pose: Pose;
  #releasedDrag: number;
  #move = STOP;
  #speed = 0;
  #remainingMs = 0;
  #stalled = false; // against something since the command began
  #twist: Twist = { vx: 0, vy: 0, w: 0 }; // of the command, at its speed

  constructor({ pose = { x: 0, y: 0, heading: 0 }, releasedDrag = SIM_RELEASED_DRAG }: RoverSimOptions = {}) {
    this.#pose = { ...pose };
    this.#releasedDrag = releasedDrag;
  }

  get pose(): Pose {
    return { ...this.#pose };
  }

  set pose(pose: Pose) {
    this.#pose = { x: pose.x, y: pose.y, heading: RoverSim.wrap(pose.heading) };
  }

  get releasedDrag(): number {
    return this.#releasedDrag;
  }

  set releasedDrag(drag: number) {
    this.#releasedDrag = clamp(Number(drag) || 0, 0, 1);
    this.#twist = this.#twistOf(this.#move, this.#speed);
  }

  // What the firmware's telemetry would say: the move while one is running,
  // STOP once it has ended.
  get move(): number {
    return this.#move;
  }

  get speed(): number {
    return this.#speed;
  }

  get moving(): boolean {
    return this.#move !== STOP;
  }

  // Up against an obstacle: the wheels are driven and the chassis does not
  // move. The firmware cannot tell; it still reports the move.
  get stalled(): boolean {
    return this.#stalled;
  }

  // The motion the chassis is making now, {vx, vy, w} in m/s and rad/s.
  get twist(): Twist {
    return this.moving && !this.#stalled ? { ...this.#twist } : { vx: 0, vy: 0, w: 0 };
  }

  // Each wheel's direction now, in the table's order: +1, -1 or 0 (FREE).
  get wheels(): number[] {
    return [...RoverSim.WHEELS[this.#move]];
  }

  // Rover::drive(): a command runs for its duration and then the wheels are
  // released, unless another arrives first. Its speed is clamped to
  // SPEED_LIMIT. STOP, a speed of 0, a duration of 0 or a code that is not a
  // motion releases them now. A repeat of the command already running only
  // extends it; anything else starts afresh, away from whatever it was
  // stalled against.
  command(move: number, speed: number, durationMs: number): void {
    const clamped = clamp(Math.round(Number(speed) || 0), 0, Math.min(RoverSim.SPEED_LIMIT, SPEED_MAX));
    if (!motionFor(move) || clamped === 0 || !(durationMs > 0)) {
      this.release();
      return;
    }
    if (move !== this.#move || clamped !== this.#speed) this.#stalled = false;
    this.#move = move;
    this.#speed = clamped;
    this.#twist = this.#twistOf(move, clamped);
    this.#remainingMs = durationMs;
  }

  release(): void {
    this.#move = STOP;
    this.#speed = 0;
    this.#remainingMs = 0;
    this.#stalled = false;
    this.#twist = { vx: 0, vy: 0, w: 0 };
  }

  // Advance by dtMs. The chassis moves only until its command runs out, and
  // never into an obstacle: on contact it stops where it touched and stays
  // stalled there until a different command. Returns {obstacle, at} for a new
  // contact, or null.
  step(dtMs: number, room: Room): Bump | null {
    if (!this.moving) return null;
    const ms = Math.min(dtMs, this.#remainingMs);
    let bump: Bump | null = null;
    if (!this.#stalled && ms > 0) {
      const twist = this.#twist;
      const pose = this.#pose;
      const after = (fraction: number) => RoverSim.advance(pose, twist, (fraction * ms) / 1000);
      const blocked = room.blocks(RoverSim.footprint(after(1)));
      if (!blocked) {
        this.#pose = after(1);
      } else {
        // Find the moment of contact: the last fraction of the step that is
        // still clear, to a 256th of it.
        let clear = 0;
        let hit = 1;
        for (let i = 0; i < 8; i++) {
          const mid = (clear + hit) / 2;
          if (room.blocks(RoverSim.footprint(after(mid)))) hit = mid;
          else clear = mid;
        }
        this.#pose = after(clear);
        this.#stalled = true;
        const touching = after(hit);
        const obstacle = room.blocks(RoverSim.footprint(touching)) || blocked;
        bump = { obstacle: obstacle.name, at: room.contactPoint(RoverSim.footprint(touching), obstacle) };
      }
    }
    this.#remainingMs -= dtMs;
    if (this.#remainingMs <= 0) this.release();
    return bump;
  }

  #twistOf(move: number, speed: number): Twist {
    const unit = RoverSim.unitTwist(move, this.#releasedDrag);
    const mps = RoverSim.wheelMps(speed);
    return { vx: unit.vx * mps, vy: unit.vy * mps, w: unit.w * mps };
  }

  // Gaussian elimination with partial pivoting, for the 3x3 normal equations.
  static #solve3(m: number[][], b: number[]): number[] {
    const a = m.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < 3; col++) {
      let pivot = col;
      for (let row = col + 1; row < 3; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
      [a[col], a[pivot]] = [a[pivot], a[col]];
      for (let row = col + 1; row < 3; row++) {
        const f = a[row][col] / a[col][col];
        for (let k = col; k < 4; k++) a[row][k] -= f * a[col][k];
      }
    }
    const u = [0, 0, 0];
    for (let row = 2; row >= 0; row--) {
      let sum = a[row][3];
      for (let k = row + 1; k < 3; k++) sum -= a[row][k] * u[k];
      u[row] = sum / a[row][row];
    }
    return u;
  }

  // The regularisation leaves a few parts in a billion behind; round them off
  // so that a zero reads as zero.
  static #clean(value: number): number {
    const rounded = Math.round(value * 1e6) / 1e6;
    return rounded === 0 ? 0 : rounded;
  }
}

/* --- the room ------------------------------------------------------------- */

// Walls and boxes, in metres from the room's lower-left corner. Every
// obstacle is a chain of segments: a wall is one, a box is a closed loop of
// four. Each has a name for "bumped into ...", with its article.
export interface Obstacle {
  name: string;
  points: readonly Point[];
  closed: boolean;
  label?: string;
}

// Drawn but not an obstacle.
export interface Outline {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoomOptions {
  name: string;
  width: number;
  height: number;
  obstacles?: readonly Obstacle[];
  outlines?: readonly Outline[];
  start: Pose;
}

// A box's centre and size in metres, and its turn in degrees.
export interface BoxShape {
  x: number;
  y: number;
  w: number;
  h: number;
  deg?: number;
}

export interface RoomPreset {
  label: string;
  build: () => Room;
}

// Where a ray first meets a surface.
export interface RayHit {
  distance: number;
  incidence: number;
  obstacle: string;
  point: Point;
}

type Segment = readonly [Point, Point];

export class Room {
  // The rooms the view offers, by key. Each is a function so that every
  // preview gets a fresh Room.
  static PRESETS: Readonly<Record<string, RoomPreset>> = Object.freeze({
    living: Object.freeze({ label: "Living room", build: () => Room.#livingRoom() }),
    corridor: Object.freeze({ label: "Corridor", build: () => Room.#corridor() }),
    box: Object.freeze({ label: "Box", build: () => Room.#box() }),
    course: Object.freeze({ label: "Obstacle course", build: () => Room.#course() }),
  });

  static preset(key: string): Room {
    const preset = Room.PRESETS[key];
    if (!preset) throw new RangeError(`No room called ${key}`);
    return preset.build();
  }

  // A box as an obstacle: centre, size and an optional turn in degrees;
  // extra may give it a label to draw on it.
  static box(name: string, { x, y, w, h, deg = 0 }: BoxShape, extra: { label?: string } = {}): Obstacle {
    const c = Math.cos(radians(deg));
    const s = Math.sin(radians(deg));
    const points = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
      .map(([px, py]) => ({ x: x + c * px - s * py, y: y + s * px + c * py }));
    return Object.freeze({ name, points, closed: true, ...extra });
  }

  static wall(name: string, from: Point, to: Point): Obstacle {
    return Object.freeze({ name, points: [from, to], closed: false });
  }

  // Drawn but not an obstacle: a table top the rover passes under.
  static outline(name: string, { x, y, w, h }: BoxShape): Outline {
    return Object.freeze({ name, x, y, w, h });
  }

  #name: string;
  #width: number;
  #height: number;
  #obstacles: readonly Obstacle[];
  #outlines: readonly Outline[];
  #start: Readonly<Pose>;

  constructor({ name, width, height, obstacles = [], outlines = [], start }: RoomOptions) {
    this.#name = name;
    this.#width = width;
    this.#height = height;
    const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
    const perimeter = corners.map((from, i) => Room.wall("the wall", from, corners[(i + 1) % 4]));
    this.#obstacles = Object.freeze([...perimeter, ...obstacles]);
    this.#outlines = Object.freeze([...outlines]);
    this.#start = Object.freeze({ ...start });
  }

  get name(): string {
    return this.#name;
  }

  get width(): number {
    return this.#width;
  }

  get height(): number {
    return this.#height;
  }

  get obstacles(): readonly Obstacle[] {
    return this.#obstacles;
  }

  get outlines(): readonly Outline[] {
    return this.#outlines;
  }

  get start(): Pose {
    return { ...this.#start };
  }

  // Where a ray from `origin` at `angle` (radians, world frame) first meets a
  // surface: {distance (m), incidence (radians off the surface's normal, 0
  // to pi/2), obstacle, point}, or null if it meets none.
  rayCast(origin: Point, angle: number): RayHit | null {
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let best: RayHit | null = null;
    for (const obstacle of this.#obstacles) {
      for (const [p, q] of Room.#segments(obstacle)) {
        const ex = q.x - p.x;
        const ey = q.y - p.y;
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) < 1e-12) continue; // parallel: it cannot be met
        const t = ((p.x - origin.x) * ey - (p.y - origin.y) * ex) / denom;
        const u = ((p.x - origin.x) * dy - (p.y - origin.y) * dx) / denom;
        if (t <= 1e-9 || u < 0 || u > 1 || (best && t >= best.distance)) continue;
        const length = Math.hypot(ex, ey);
        const cosine = Math.abs(dx * -ey + dy * ex) / length; // ray against the normal
        best = {
          distance: t,
          incidence: Math.acos(Math.min(1, cosine)),
          obstacle: obstacle.name,
          point: { x: origin.x + dx * t, y: origin.y + dy * t },
        };
      }
    }
    return best;
  }

  // The first obstacle a closed polygon (the chassis' footprint) overlaps, or
  // null when it is clear of all of them.
  blocks(polygon: readonly Point[]): Obstacle | null {
    for (const obstacle of this.#obstacles) {
      if (Room.#overlaps(polygon, obstacle)) return obstacle;
    }
    return null;
  }

  // Whether a footprint could stand here: inside the room and clear of
  // everything in it.
  fits(polygon: readonly Point[]): boolean {
    const inside = polygon.every((p) => p.x > 0 && p.x < this.#width && p.y > 0 && p.y < this.#height);
    return inside && !this.blocks(polygon);
  }

  // Roughly where a polygon touches an obstacle: the middle of the points
  // where their outlines cross, or of whichever corners lie inside the other.
  contactPoint(polygon: readonly Point[], obstacle: Obstacle): Point {
    const points: Point[] = [];
    const edges = Room.#loop(polygon);
    for (const [p, q] of Room.#segments(obstacle)) {
      for (const [a, b] of edges) {
        const hit = Room.#crossing(p, q, a, b);
        if (hit) points.push(hit);
      }
      if (Room.#inside(p, polygon)) points.push(p);
    }
    if (obstacle.closed) for (const corner of polygon) if (Room.#inside(corner, obstacle.points)) points.push(corner);
    if (!points.length) points.push(...polygon);
    const n = points.length;
    return { x: points.reduce((sum, p) => sum + p.x, 0) / n, y: points.reduce((sum, p) => sum + p.y, 0) / n };
  }

  static #overlaps(polygon: readonly Point[], obstacle: Obstacle): boolean {
    const edges = Room.#loop(polygon);
    for (const [p, q] of Room.#segments(obstacle)) {
      if (Room.#inside(p, polygon)) return true;
      for (const [a, b] of edges) if (Room.#crossing(p, q, a, b)) return true;
    }
    return obstacle.closed && polygon.some((corner) => Room.#inside(corner, obstacle.points));
  }

  static #segments(obstacle: Obstacle): Segment[] {
    const points = obstacle.points;
    if (!obstacle.closed) return [[points[0], points[1]]];
    return Room.#loop(points);
  }

  static #loop(points: readonly Point[]): Segment[] {
    return points.map((p, i) => [p, points[(i + 1) % points.length]]);
  }

  // Where segments pq and ab cross, touching included, or null.
  static #crossing(p: Point, q: Point, a: Point, b: Point): Point | null {
    const rx = q.x - p.x;
    const ry = q.y - p.y;
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) < 1e-15) return null;
    const t = ((a.x - p.x) * sy - (a.y - p.y) * sx) / denom;
    const u = ((a.x - p.x) * ry - (a.y - p.y) * rx) / denom;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return { x: p.x + rx * t, y: p.y + ry * t };
  }

  // Even-odd point in polygon.
  static #inside(point: Point, polygon: readonly Point[]): boolean {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i];
      const b = polygon[j];
      if ((a.y > point.y) !== (b.y > point.y) &&
          point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  /* --- the presets --- */

  // About 4 x 3 m: a sofa against the back wall, and a dining table whose top
  // the rover passes under, so only its four legs are obstacles -- thin ones
  // the sonar mostly misses.
  static #livingRoom(): Room {
    const table = { x: 3.0, y: 1.05, w: 1.0, h: 0.7 };
    const leg = (sx: number, sy: number) => Room.box("a table leg", {
      x: table.x + sx * (table.w / 2 - 0.05), y: table.y + sy * (table.h / 2 - 0.05), w: 0.045, h: 0.045,
    });
    return new Room({
      name: "Living room",
      width: 4.0,
      height: 3.0,
      obstacles: [
        Room.box("the sofa", { x: 1.35, y: 2.6, w: 1.9, h: 0.8 }, { label: "Sofa" }),
        Room.box("the armrest", { x: 0.3, y: 2.25, w: 0.2, h: 0.5 }),
        leg(-1, -1), leg(1, -1), leg(1, 1), leg(-1, 1),
        Room.box("the plant pot", { x: 3.75, y: 2.75, w: 0.3, h: 0.3 }, { label: "Plant" }),
      ],
      outlines: [Room.outline("Table", table)],
      start: { x: 0.9, y: 0.55, heading: Math.PI / 2 },
    });
  }

  // 6 x 1.2 m, with a doorway partway: a frame narrowing it to 0.7 m.
  static #corridor(): Room {
    return new Room({
      name: "Corridor",
      width: 6.0,
      height: 1.2,
      obstacles: [
        Room.box("the door frame", { x: 3.6, y: 0.125, w: 0.12, h: 0.25 }),
        Room.box("the door frame", { x: 3.6, y: 1.075, w: 0.12, h: 0.25 }, { label: "Door" }),
        Room.box("a box", { x: 5.2, y: 0.95, w: 0.4, h: 0.4 }, { label: "Box" }),
      ],
      start: { x: 0.4, y: 0.6, heading: 0 },
    });
  }

  // 2 x 2 m, empty.
  static #box(): Room {
    return new Room({ name: "Box", width: 2.0, height: 2.0, start: { x: 1.0, y: 1.0, heading: Math.PI / 2 } });
  }

  // 5 x 3 m of staggered walls, a box set at an angle (whose faces glance a
  // ping away) and a narrow pillar.
  static #course(): Room {
    return new Room({
      name: "Obstacle course",
      width: 5.0,
      height: 3.0,
      obstacles: [
        Room.box("a wall", { x: 1.3, y: 0.8, w: 0.1, h: 1.6 }),
        Room.box("a wall", { x: 2.6, y: 2.2, w: 0.1, h: 1.6 }),
        Room.box("the angled box", { x: 3.8, y: 1.0, w: 0.5, h: 0.5, deg: 45 }, { label: "Box" }),
        Room.box("the pillar", { x: 3.9, y: 2.3, w: 0.12, h: 0.12 }, { label: "Pillar" }),
      ],
      start: { x: 0.5, y: 0.5, heading: Math.PI / 2 },
    });
  }
}

/* --- the sonar ------------------------------------------------------------ */

// The sweep the firmware runs while it is not exploring (Explorer::survey in
// src/Explorer.cpp): the servo visits the five bearings in turn, left to
// right and back, and each bearing's reading dates from its own ping. A
// program sees them through telemetry, every 500 ms, so a front reading can
// be over a second old when it acts on it -- 35 cm of travel at half speed --
// as on the rover. A program that works in the preview does not depend on
// fresher readings than the rover gives.
//
// The timing follows Explorer::aim() and readyToPing(). After each ping the
// servo moves to the next bearing and settles for servoBaseMs plus
// servoMsPerDeg per degree of travel, cut to whole milliseconds -- 60 + 87 =
// 147 ms for the 35 degrees between bearings -- and no ping follows another
// within pingIntervalMs. At each end the sweep turns round and pings the same
// bearing again 70 ms later. A ping comes on the first simulated step (5 ms)
// at or after it is due, as the firmware's comes on the first loop pass
// after, so 147 ms becomes 150. One sweep is then 4 x 150 + 70 = 670 ms; an
// end bearing waits up to 1.27 s for its next reading, the centre one 670 ms.
//
// A preview starts with a rover that has been standing where it was put,
// sweeping: every bearing already has a reading, each as old as the last
// sweep left it, and the servo is at the end of that sweep. (A rover just
// powered on has none for 1.1 s, and telemetry carries no distances until it
// has all five; a program on the rover meets that only right after a boot.)
// So settle() comes before anything else: SimTarget settles its sonar as it
// builds it (#resetWorld), and there is no first aim from nowhere to time.
// One of the scan's bearings: the telemetry key its distance goes under, and
// where it points in degrees, positive to the rover's left.
export interface SimBearing {
  key: BearingKey;
  bearing: number;
}

// A bearing's last reading: in cm, when it was taken, and from where.
export interface SonarReading {
  cm: number;
  at: number;
  from: Pose;
}

// A bearing with its last reading, or null, for drawing.
export interface BearingReading extends SimBearing {
  reading: SonarReading | null;
}

export class SimSonar {
  // ExploreParams in src/Explorer.h. test/sim.test.ts checks them.
  static TIMING = Object.freeze({ servoBaseMs: 60, servoMsPerDeg: 2.5, pingIntervalMs: 70 });

  // One HC-SR04 ping from the front of a chassis at `pose`, at a bearing in
  // degrees (positive to the rover's left), in cm as the firmware reports it:
  // FAR_CM when no echo would come back. One ray stands for the sensor's
  // cone, so a thin leg the cone would catch at an angle can slip past it.
  static measure(room: Room, pose: Pose, bearingDeg: number): number {
    const { origin, angle } = SimSonar.ray(pose, bearingDeg);
    const hit = room.rayCast(origin, angle);
    if (!hit) return FAR_CM;
    const cm = hit.distance * 100;
    if (cm > SIM_SONAR.rangeCm || hit.incidence > radians(SIM_SONAR.maxIncidenceDeg)) return FAR_CM;
    return Math.round(cm * 10) / 10;
  }

  // The ray a ping at bearingDeg follows from a chassis at pose: from the
  // sensor, along the bearing. SimView draws this same ray, so what it draws
  // is what was measured.
  static ray(pose: Pose, bearingDeg: number): { origin: Point; angle: number } {
    return { origin: RoverSim.toWorld(pose, RoverSim.SENSOR_AT), angle: pose.heading + radians(bearingDeg) };
  }

  #bearings: readonly SimBearing[]; // the panel's BEARINGS, left to right
  #readings: Array<SonarReading | null>; // per bearing
  #leftToRight = false;
  #step = 0;
  #servoDeg!: number; // where the servo points; settle() sets it first
  #readyAt = 0;
  #lastPingAt!: number; // when the last ping was; settle() sets it first

  // Array.isArray alone narrows a readonly list to any[].
  static #enough(bearings: readonly SimBearing[] | undefined): bearings is readonly SimBearing[] {
    return Array.isArray(bearings) && bearings.length >= 2;
  }

  constructor(bearings: readonly SimBearing[] | undefined) {
    if (!SimSonar.#enough(bearings)) {
      throw new TypeError("SimSonar needs the scan bearings (BEARINGS in scan.js)");
    }
    this.#bearings = bearings;
    this.#readings = bearings.map(() => null);
  }

  // Put the rover down here, as if it had been standing and sweeping: a
  // whole sweep, left to right, that ended `now`, each bearing measured from
  // where the rover stands, and the next sweep starting back the other way.
  settle(now: number, measure: (bearingDeg: number) => number, pose: () => Pose): void {
    const { pingIntervalMs } = SimSonar.TIMING;
    const servo = this.#bearings.map((b) => SimSonar.#servo(b.bearing));
    const last = this.#bearings.length - 1;
    this.#leftToRight = true;
    let at = now;
    for (let step = last; step >= 0; step--) {
      this.#readings[step] = { cm: measure(this.#bearings[step].bearing), at, from: pose() };
      if (step > 0) at -= Math.max(pingIntervalMs, SimSonar.#settleMs(servo[step - 1], servo[step]));
    }
    this.#servoDeg = servo[last];
    this.#lastPingAt = now;
    this.restart(now);
  }

  // Explorer::startSweep(): every mode change starts a fresh sweep, the other
  // way from the last. Readings are kept.
  restart(now: number): void {
    this.#leftToRight = !this.#leftToRight;
    this.#step = 0;
    this.#aim(now);
  }

  // Ping if one is due by `now`. measure(bearingDeg) returns the reading in
  // cm at that bearing from where the rover is now, and pose() the pose
  // it is taken from (kept for drawing). Returns the bearing pinged, or null.
  update(now: number, measure: (bearingDeg: number) => number, pose: () => Pose): number | null {
    const ready = now >= this.#readyAt && now - this.#lastPingAt >= SimSonar.TIMING.pingIntervalMs;
    if (!ready) return null;
    const index = this.#bearingAt(this.#step);
    const bearing = this.#bearings[index].bearing;
    this.#readings[index] = { cm: measure(bearing), at: now, from: pose() };
    this.#lastPingAt = now;
    if (++this.#step < this.#bearings.length) this.#aim(now);
    else this.restart(now);
    return bearing;
  }

  // Telemetry's distances, keyed as the firmware keys them, once every
  // bearing has been read; null until then.
  distances(): Pick<Telemetry, BearingKey> | null {
    if (this.#readings.some((reading) => reading === null)) return null;
    const out: Pick<Telemetry, BearingKey> = {};
    this.#bearings.forEach((b, i) => {
      out[b.key] = this.#readings[i]!.cm;
    });
    return out;
  }

  // For drawing: each bearing with its last reading (or null), and the
  // bearing the servo points at now.
  get readings(): BearingReading[] {
    return this.#bearings.map((b, i) => ({ key: b.key, bearing: b.bearing, reading: this.#readings[i] }));
  }

  get aimedBearing(): number {
    return this.#bearings[this.#bearingAt(this.#step)].bearing;
  }

  #bearingAt(step: number): number {
    return this.#leftToRight ? step : this.#bearings.length - 1 - step;
  }

  // Explorer::aim(): the servo settles for longer the further it swings.
  #aim(now: number): void {
    const target = SimSonar.#servo(this.#bearings[this.#bearingAt(this.#step)].bearing);
    this.#readyAt = now + SimSonar.#settleMs(this.#servoDeg, target);
    this.#servoDeg = target;
  }

  // How long the servo takes to settle at `to` from `from` (servo degrees),
  // cut to whole milliseconds as the firmware does.
  static #settleMs(from: number, to: number): number {
    const { servoBaseMs, servoMsPerDeg } = SimSonar.TIMING;
    return servoBaseMs + Math.trunc(servoMsPerDeg * Math.abs(to - from));
  }

  // The servo's angle for a bearing: 90 minus it, within the servo's travel.
  // (The firmware's sign depends on how the servo is mounted; the time a swing
  // takes does not.)
  static #servo(bearing: number): number {
    return clamp(90 - bearing, 0, 180);
  }
}

/* --- the Target ----------------------------------------------------------- */

/**
 * The program runner's Target, over the simulator: the same calls as the
 * rover's (src/program.ts describes the Target), carried out on screen.
 * Nothing here can reach the socket: it holds no Link and no Driver.
 *
 *   new SimTarget({ bearings, room, releasedDrag, scheme })
 *     bearings      the scan bearings: the panel's BEARINGS (scan.ts);
 *     room          a key of Room.PRESETS (default "living");
 *     releasedDrag  see SIM_RELEASED_DRAG;
 *     scheme        what telemetry's "scheme" reports (default NORMAL).
 *
 * The Target, in short: hold() carries out a motion and re-commands it every
 * REPEAT_MS, each command lasting MOVE_DURATION_MS, as the Driver does;
 * release() stops only what a program holds, stop() always stops, and
 * explore() only changes the mode (exploring is not simulated); telemetry
 * comes every 500 ms of simulated time with the keys the rover sends, and is
 * always fresh; sleep() waits simulated time; onLost fires, with a reason from
 * SimTarget.LOST, on a reset, a change of room or the rover moved by hand.
 *
 * Beyond the Target, for the Drive tab:
 *   command(move, speed, durationMs)
 *                      one command as the rover takes it over the Link, for
 *                      the Driver to drive the simulator with (app.ts); see
 *                      below
 *
 * And for SimView:
 *   pump(realMs)       advance by a frame of real time (see below)
 *   playback, paused   the speed of simulated time, 1, 2 or 4; and a pause
 *   reset()            put the rover back where it starts
 *   setRoom(key)       change room, and reset
 *   place(pose)        start from pose instead, and reset; false where the
 *                      chassis would not fit
 *   releasedDrag       see SIM_RELEASED_DRAG
 *   setScheme(name)    as the rover takes {"scheme": name}; app.ts and
 *                      SchemeToggle call it, not SimView
 *   mode, onMode(fn)   the simulated rover's mode, MODE_MANUAL or
 *                      MODE_AUTONOMOUS, and fn(mode) as it changes: for
 *                      the Autonomous toggle (AutoToggle.bind). Not
 *                      counted as a listener, so it never keeps the
 *                      preview awake (idle)
 *   clearTrail()       forget the path and the bump marks
 *   onLog(fn)          fn({text, tone}), as ProgramRunner's, when the preview
 *                      has something to say: a bump (tone "bump"), or that
 *                      exploring is not simulated ("info")
 *   idle, onWake(fn)   whether the preview needs no time to pass, and fn()
 *                      when something starts that does
 *   state              a snapshot for drawing
 */
export interface SimTargetOptions {
  bearings: readonly SimBearing[];
  room?: string;
  releasedDrag?: number;
  scheme?: Scheme;
}

// The motion a program holds.
interface HeldMove {
  move: number;
  speed: number;
}

// A mark where the rover bumped into something, and how often since.
export interface BumpMark {
  x: number;
  y: number;
  obstacle: string;
  at: number;
  times: number;
}

export interface TrailPoint {
  x: number;
  y: number;
  at: number;
}

// What the preview has to say: "bump" or "info" in tone.
export interface SimLogLine {
  text: string;
  tone: string;
}

export interface SimLogEntry extends SimLogLine {
  at: number;
}

// A snapshot of the simulator for drawing (SimTarget.state).
export interface SimState {
  now: number;
  pose: Pose;
  atStart: boolean;
  move: number;
  speed: number;
  moving: boolean;
  stalled: boolean;
  wheels: number[];
  twist: Twist;
  mode: Mode;
  held: HeldMove | null;
  readings: BearingReading[];
  aimedBearing: number;
  trail: TrailPoint[];
  bumps: BumpMark[];
  contact: string | null;
  log: SimLogEntry[];
}

export class SimTarget {
  // The world advances in fixed steps of simulated time, whatever the frame
  // rate, so a preview is the same every time it is run.
  static STEP_MS = 5;
  // A frame this late comes from a page that stalled: its time runs in one
  // piece, with no re-command and no program reacting inside it. (A hidden
  // page is not stalled; it is not pumped at all.)
  static STALL_MS = 100;
  // A longer gap between frames counts as this much real time.
  static MAX_FRAME_MS = 250;
  // How long one frame may spend letting a program react, in real time,
  // before it leaves the rest of its simulated time to the next frame.
  static FRAME_WORK_MS = 8;
  static PLAYBACKS = Object.freeze([1, 2, 4]);
  static TRAIL_POINTS = 3000;
  static TRAIL_SPACING_M = 0.01;
  static LOG_LINES = 50;
  // A contact this close to a mark already on the same obstacle counts
  // against that mark; and no more marks than this are kept, the oldest
  // going first, as the trail's oldest points do.
  static BUMP_SAME_M = 0.03;
  static BUMP_MARKS = 100;
  // tuning::COMMAND_DURATION_MAX_MS in src/Tuning.h, the firmware's deadman:
  // no command drives for longer, whatever it asks. sim.test.ts checks the
  // copy.
  static COMMAND_DURATION_MAX_MS = 1500;

  // Simulated time, and timers on it. Only #step() moves it on.
  static #Clock = class {
    #now = 0;
    #timers = new Map<number, { at: number; fn: () => void }>(); // id -> {at, fn}
    #nextId = 1;

    get now(): number {
      return this.#now;
    }

    set(ms: number, fn: () => void): number {
      const id = this.#nextId++;
      this.#timers.set(id, { at: this.#now + Math.max(0, ms), fn });
      return id;
    }

    clear(id: number): void {
      this.#timers.delete(id);
    }

    advance(ms: number): void {
      this.#now += ms;
    }

    // How many timers are waiting.
    get pending(): number {
      return this.#timers.size;
    }

    // Run every timer due by now, earliest first. Returns how many ran.
    fireDue(): number {
      const due = [...this.#timers].filter(([, t]) => t.at <= this.#now).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      for (const [id, timer] of due) {
        this.#timers.delete(id);
        timer.fn();
      }
      return due.length;
    }
  };

  kind = "simulator";

  #clock = new SimTarget.#Clock();
  #sim: RoverSim;
  // What the sonar pings with: a reading at a bearing from where the rover
  // stands now, and that pose.
  #ping = (bearing: number) => SimSonar.measure(this.#room, this.#sim.pose, bearing);
  #poseNow = () => this.#sim.pose;
  #sonar: SimSonar;
  #room!: Room; // #useRoom() sets it, first thing
  #roomKey!: string;
  #start!: Pose; // where reset() puts the rover; the room's own start until placed
  #mode: Mode = MODE_MANUAL;
  #scheme: Scheme;
  #held: HeldMove | null = null; // what the program holds
  #lastCommandAt = 0;
  #nextTelemetryAt = 0;
  #latest: Telemetry | null = null;
  #playback = 1;
  #paused = false;
  #budget = 0; // simulated ms the frames so far have asked for and not yet had
  #draining: Promise<void> | null = null; // the frame still running
  #published = false; // telemetry went out since the program last reacted
  #trail: TrailPoint[] = [];
  #bumps: BumpMark[] = [];
  #contact: string | null = null; // what the rover last bumped into, which it is against while stalled
  #log: SimLogEntry[] = [];
  #listening = 0; // telemetry listeners: a running program is always one

  #telemetryListeners = new Listeners<[Telemetry]>();
  #lostListeners = new Listeners<[string]>();
  #logListeners = new Listeners<[SimLogLine]>();
  #wakeListeners = new Listeners();
  #modeListeners = new Listeners<[Mode]>();

  // Built with no options it fails in SimSonar, which says what it needs.
  constructor(options: SimTargetOptions);
  constructor({ bearings, room = "living", releasedDrag = SIM_RELEASED_DRAG, scheme = SCHEME_NORMAL }: Partial<SimTargetOptions> = {}) {
    this.#sonar = new SimSonar(bearings);
    this.#sim = new RoverSim({ releasedDrag });
    this.#scheme = scheme;
    this.#useRoom(room);
    this.#resetWorld();
  }

  /* --- the Target --- */

  ready(): { ok: boolean; why: string } {
    return { ok: true, why: "" };
  }

  hold(move: number, speed: number): void {
    this.#held = heldMotion("hold()", move, speed);
    this.#commandRover(this.#held.move, this.#held.speed);
    this.#wakeListeners.emit();
  }

  // Stops only what the program was driving, as the Driver's endProgram().
  release(): void {
    if (!this.#held) return;
    this.#held = null;
    this.#commandRover(STOP, 0);
  }

  stop(): void {
    this.#held = null;
    this.#commandRover(STOP, 0);
  }

  // The rover's exploring is C++ in the firmware, and is not simulated: the
  // preview shows the mode change and stands still until the next motion.
  explore(): void {
    this.#held = null;
    this.#commandRover(RESUME_AUTONOMOUS, 0);
    this.#say("exploring is not simulated: the real rover would start exploring here");
  }

  telemetry(): { data: Telemetry | null; fresh: boolean } {
    return { data: this.#latest && { ...this.#latest }, fresh: true };
  }

  /* --- the Drive tab --- */

  // A command as the rover takes one over the Link: the Drive tab's, while
  // the page drives the simulator (app.ts hands the Driver this in the
  // Link's place). It does what Rover::command() does: RESUME_AUTONOMOUS
  // hands the rover to its exploring, which is not simulated; any other code
  // takes it out of autonomous mode; STOP, a code that is not a motion and a
  // speed of 0 release the wheels; and the speed and the duration are
  // clamped as the firmware clamps them. It is the operator's hands, so it
  // takes over from a program's held motion, as a drive press takes over
  // from a program on the rover: a release() after it stops nothing it
  // started.
  command(move: number, speed: number, durationMs: number): void {
    if (move === RESUME_AUTONOMOUS) {
      this.explore();
      return;
    }
    this.#held = null;
    const duration = clamp(Number(durationMs) || 0, 0, SimTarget.COMMAND_DURATION_MAX_MS);
    this.#commandRover(move, speed, duration);
    this.#wakeListeners.emit();
  }

  // Counted, so that the preview knows a program is waiting on it (idle).
  onTelemetry(fn: (data: Telemetry) => void): () => void {
    const remove = this.#telemetryListeners.add(fn);
    this.#listening++;
    this.#wakeListeners.emit();
    let listening = true;
    return () => {
      if (listening) this.#listening--;
      listening = false;
      remove();
    };
  }

  onLost(fn: (reason: string) => void): () => void {
    return this.#lostListeners.add(fn);
  }

  onLog(fn: (line: SimLogLine) => void): () => void {
    return this.#logListeners.add(fn);
  }

  // Resolves after `ms` of simulated time: faster at a higher playback,
  // never while paused or while the page is hidden (nothing pumps then). At
  // least one step passes, as even a zero-delay timer takes a few
  // milliseconds on a page: a program loop that only yields still lets time
  // run.
  sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
    const wait = abortableWait<number>(signal,
      (done) => this.#clock.set(Math.max(SimTarget.STEP_MS, Number(ms) || 0), done),
      (id) => this.#clock.clear(id));
    if (!(signal && signal.aborted)) this.#wakeListeners.emit();
    return wait;
  }

  /* --- the simulator's own controls --- */

  get playback(): number {
    return this.#playback;
  }

  set playback(speed: number) {
    if (!SimTarget.PLAYBACKS.includes(speed)) throw new RangeError(`playback is one of ${SimTarget.PLAYBACKS}`);
    this.#playback = speed;
  }

  get paused(): boolean {
    return this.#paused;
  }

  set paused(paused: boolean) {
    this.#paused = Boolean(paused);
  }

  get releasedDrag(): number {
    return this.#sim.releasedDrag;
  }

  set releasedDrag(drag: number) {
    this.#sim.releasedDrag = drag;
  }

  get mode(): Mode {
    return this.#mode;
  }

  onMode(fn: (mode: Mode) => void): () => void {
    return this.#modeListeners.add(fn);
  }

  get scheme(): Scheme {
    return this.#scheme;
  }

  // As the rover takes {"scheme": name}: a name it does not know is ignored.
  setScheme(name: string): void {
    if (name === SCHEME_NORMAL || name === SCHEME_ADVANCED) this.#scheme = name;
  }

  get roomKey(): string {
    return this.#roomKey;
  }

  get room(): Room {
    return this.#room;
  }

  // Advance by one frame of real time, times the playback. Returns a Promise
  // that settles once the frame has run.
  //
  // A program reacts to the simulator only once its promises have settled,
  // which takes a turn of the page's event loop. So whenever something it may
  // be waiting for happens -- a sleep coming due, a telemetry frame -- the
  // world waits one such turn before it moves on: the program acts at the
  // simulated moment it asked for, whatever the display's frame rate, and the
  // same program in the same room previews the same on any machine. A frame
  // that has spent FRAME_WORK_MS of real time doing so leaves the rest of its
  // simulated time to the next.
  //
  // The re-command of a held move runs inside that loop, as the Driver's
  // repeat timer runs whenever the page is alive; the command's deadline runs
  // inside the simulated rover. A frame later than STALL_MS comes from a page
  // that stalled, which ran no timers at all: as long a stretch of simulated
  // time as the page was stalled for runs in one piece, with no re-command
  // and no program reacting, so a held move can run out and the rover stop,
  // as the firmware's deadman would stop the real one under a page stalled
  // as long. The stall is real time, so it is not scaled by the playback: at
  // 4x, a 120 ms hitch is 120 ms without a re-command and 360 ms as usual.
  // Scaled, it was 480 ms, and ran out a 400 ms command that the Driver,
  // late by 120 ms, would have renewed in time.
  pump(realMs: number): Promise<void> {
    if (this.#paused || !(realMs > 0)) return this.#draining || Promise.resolve();
    const frameMs = Math.min(realMs, SimTarget.MAX_FRAME_MS);
    let simMs = frameMs * this.#playback;
    if (realMs > SimTarget.STALL_MS) simMs -= this.#stall(frameMs);
    if (simMs <= 0) return this.#draining || Promise.resolve();
    const most = SimTarget.MAX_FRAME_MS * SimTarget.PLAYBACKS[SimTarget.PLAYBACKS.length - 1];
    this.#budget = Math.min(this.#budget + simMs, most);
    // A frame still running takes this one's time on as well.
    if (!this.#draining) {
      // A fault here is the simulator's own: report it once, and let the next
      // frame carry on.
      this.#draining = this.#drain().catch(reportFault).finally(() => { this.#draining = null; });
    }
    return this.#draining;
  }

  // Whether the preview needs no time to pass: nothing held or still
  // running out, no sleep waiting, and nobody listening to telemetry, as a
  // running program always is. SimView stops asking for frames while the
  // preview is idle and out of sight. (A frame still draining finishes on
  // its own; it only moves the sweep on.)
  get idle(): boolean {
    return !this.#held && !this.#sim.moving && this.#clock.pending === 0 && this.#listening === 0;
  }

  // fn() when something starts that needs simulated time to pass: a held
  // motion, a sleep, or a listener to telemetry.
  onWake(fn: () => void): () => void {
    return this.#wakeListeners.add(fn);
  }

  // Each of these is a loss to a program running on the simulator, which
  // the runner reports with the reason given here.
  static LOST = Object.freeze({
    reset: "the preview was reset.",
    room: "the room was changed.",
    placed: "the rover was moved by hand.",
  });

  reset(): void {
    this.#resetWorld();
    this.#lostListeners.emit(SimTarget.LOST.reset);
  }

  setRoom(key: string): void {
    this.#useRoom(key);
    this.#resetWorld();
    this.#lostListeners.emit(SimTarget.LOST.room);
  }

  // Set where the rover starts, and put it there: dragging the rover in the
  // view. Refused, returning false, where it would not fit.
  place(pose: Pose): boolean {
    if (!this.#room.fits(RoverSim.footprint(pose))) return false;
    this.#start = { x: pose.x, y: pose.y, heading: pose.heading };
    this.#resetWorld();
    this.#lostListeners.emit(SimTarget.LOST.placed);
    return true;
  }

  clearTrail(): void {
    this.#trail = [this.#trailPoint()];
    this.#bumps = [];
  }

  // A snapshot for drawing. Arrays are the target's own: read, do not change.
  // atStart: the rover stands where reset() would put it. contact: what it
  // last bumped into, and so is against while stalled; not always the
  // newest mark, since pushing again at an old one adds none.
  get state(): SimState {
    const sim = this.#sim;
    const pose = sim.pose;
    const start = this.#start;
    return {
      now: this.#clock.now,
      pose,
      atStart: RoverSim.samePose(pose, start, 0.002),
      move: sim.move,
      speed: sim.speed,
      moving: sim.moving,
      stalled: sim.stalled,
      wheels: sim.wheels,
      twist: sim.twist,
      mode: this.#mode,
      held: this.#held && { ...this.#held },
      readings: this.#sonar.readings,
      aimedBearing: this.#sonar.aimedBearing,
      trail: this.#trail,
      bumps: this.#bumps,
      contact: this.#contact,
      log: this.#log,
    };
  }

  /* --- inside --- */

  // Spend the frames' budget a step at a time, stopping for the program to
  // react whenever there is something it may react to.
  async #drain(): Promise<void> {
    const began = performance.now();
    while (!this.#paused) {
      const happened = this.#clock.fireDue() > 0 || this.#published;
      this.#published = false;
      if (happened) {
        await SimTarget.#yieldToPage();
        if (performance.now() - began > SimTarget.FRAME_WORK_MS) return;
        continue; // look again: reacting may have made something else due
      }
      if (this.#budget < SimTarget.STEP_MS) return;
      this.#budget -= SimTarget.STEP_MS;
      if (this.#held && this.#clock.now - this.#lastCommandAt >= REPEAT_MS) {
        this.#commandRover(this.#held.move, this.#held.speed);
      }
      this.#step();
    }
  }

  // A stalled page's frame: the world moves on, and nothing else does. A
  // sleep that came due meanwhile resolves after it, late, as a stalled
  // page's timers fire late. Returns the simulated ms it ran, in whole steps.
  #stall(ms: number): number {
    const steps = Math.floor(ms / SimTarget.STEP_MS);
    for (let i = 0; i < steps; i++) this.#step();
    return steps * SimTarget.STEP_MS;
  }

  // One turn of the page's event loop, so that every promise a program has
  // waiting settles first: a message on a fresh channel, which a browser
  // delivers at once, where a zero-delay timer may wait 4 ms.
  static #yieldToPage(): Promise<void> {
    if (typeof MessageChannel !== "function") return new Promise<void>((resolve) => setTimeout(resolve, 0));
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }

  // The firmware's Rover::command(), as far as a preview needs it. Every
  // command but RESUME_AUTONOMOUS takes the rover out of autonomous mode.
  #commandRover(move: number, speed: number, durationMs: number = MOVE_DURATION_MS): void {
    const now = this.#clock.now;
    this.#lastCommandAt = now;
    if (move === RESUME_AUTONOMOUS) {
      this.#enterMode(MODE_AUTONOMOUS, now);
      return;
    }
    this.#enterMode(MODE_MANUAL, now);
    this.#sim.command(move, speed, durationMs);
  }

  // Rover::setMode(): a change of mode releases the wheels and starts a
  // fresh sweep.
  #enterMode(mode: Mode, now: number): void {
    if (this.#mode === mode) return;
    this.#mode = mode;
    this.#sim.release();
    this.#sonar.restart(now);
    this.#modeListeners.emit(mode);
  }

  // One fixed step of the world.
  #step(): void {
    const bump = this.#sim.step(SimTarget.STEP_MS, this.#room);
    this.#clock.advance(SimTarget.STEP_MS);
    const now = this.#clock.now;
    if (bump) this.#bumped(bump, now);
    this.#sonar.update(now, this.#ping, this.#poseNow);
    this.#extendTrail();
    if (now < this.#nextTelemetryAt) return;
    this.#nextTelemetryAt += TELEMETRY_MS;
    this.#publish();
    this.#published = true;
  }

  // A new contact is marked and said once. Pushing again where any mark on
  // the same obstacle already is only counts against that mark: a program
  // wedged in a corner pushes into one wall and then the other, and when
  // only the last mark was compared, each push added a mark, a log line and
  // a spoken announcement, without end.
  #bumped({ obstacle, at }: Bump, now: number): void {
    this.#contact = obstacle;
    const same = this.#bumps.find((b) => b.obstacle === obstacle && Math.hypot(b.x - at.x, b.y - at.y) < SimTarget.BUMP_SAME_M);
    if (same) {
      same.times++;
      return;
    }
    this.#bumps.push({ x: at.x, y: at.y, obstacle, at: now, times: 1 });
    if (this.#bumps.length > SimTarget.BUMP_MARKS) this.#bumps.splice(0, this.#bumps.length - SimTarget.BUMP_MARKS);
    this.#say(`bumped into ${obstacle}`, "bump");
  }

  // The keys src/Protocol.cpp writes, with these exceptions: no
  // "temperature", since there is no chip to measure, no "phase" or
  // "halt", since exploring is not simulated, and none of the keys the
  // firmware sends only now and then: no "aim" or "aimCm" (the simulated
  // sonar only sweeps, so "sonar" is always SWEEP), no "check" (it runs no
  // checks), no "pad" (it has none) and no "control" (the page is its one
  // controller). "scheme" is whatever
  // setScheme() last took: the rover's, passed on by app.ts while the rover
  // is the target, or the header toggle's choice while the simulator is
  // (SchemeToggle.bind).
  // The distances are the sonar's last reading at each bearing, never a
  // fresh measurement: a program sees them as old as the rover's would be.
  #publish(): void {
    const sim = this.#sim;
    const frame: Telemetry = {
      mode: this.#mode,
      move: sim.moving ? motionFor(sim.move)!.name : "STOP",
      moving: sim.moving,
      motorsReady: true,
      scheme: this.#scheme,
      sonar: "SWEEP",
    };
    const distances = this.#sonar.distances();
    if (distances) Object.assign(frame, distances);
    this.#latest = frame;
    this.#telemetryListeners.emit({ ...frame });
  }

  #extendTrail(): void {
    const last = this.#trail[this.#trail.length - 1];
    const pose = this.#sim.pose;
    if (last && Math.hypot(pose.x - last.x, pose.y - last.y) < SimTarget.TRAIL_SPACING_M) return;
    this.#trail.push(this.#trailPoint());
    if (this.#trail.length > SimTarget.TRAIL_POINTS) this.#trail.splice(0, this.#trail.length - SimTarget.TRAIL_POINTS);
  }

  #trailPoint(): TrailPoint {
    const { x, y } = this.#sim.pose;
    return { x, y, at: this.#clock.now };
  }

  #useRoom(key: string): void {
    this.#room = Room.preset(key);
    this.#roomKey = key;
    this.#start = this.#room.start;
  }

  // Back to the start: stopped, in manual mode, as a rover put down there and
  // left sweeping. Simulated time runs on, so a sleep in progress is neither
  // lost nor cut short.
  #resetWorld(): void {
    const now = this.#clock.now;
    const wasMode = this.#mode;
    this.#held = null;
    this.#mode = MODE_MANUAL;
    this.#sim.release();
    this.#sim.pose = this.#start;
    this.#sonar.settle(now, this.#ping, this.#poseNow);
    this.#latest = null;
    this.#nextTelemetryAt = now;
    this.#trail = [this.#trailPoint()];
    this.#bumps = [];
    this.#contact = null;
    if (wasMode !== MODE_MANUAL) this.#modeListeners.emit(MODE_MANUAL);
  }

  // The tone travels with the words, so no reader has to tell a bump by how
  // it is worded.
  #say(text: string, tone: string = "info"): void {
    this.#log.push({ text, tone, at: this.#clock.now });
    if (this.#log.length > SimTarget.LOG_LINES) this.#log.shift();
    this.#logListeners.emit({ text, tone });
  }
}
