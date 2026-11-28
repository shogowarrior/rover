// The simulator (src/sim.ts) against the firmware it previews: the wheel table
// against src/MovePatterns.cpp, the sweep against src/Explorer.h, telemetry
// against src/Protocol.cpp; the kinematics against what each verified move
// is named for, and the pivots against what their wheels imply; the sonar,
// collisions, the deadline, simulated time; and that a preview never sends.
//
// Rover frame, as in sim.ts: x out of the nose, y out of the left side, w
// counter-clockwise. World: x right, y up, heading counter-clockwise from +x.
import assert from "node:assert/strict";
// Time-limited: a preview awaits its runner's end, which a regression could
// leave unsettled (vitest.config.ts).
import { test } from "vitest";

import * as protocol from "../src/protocol.ts";
import { MOTIONS, motionNamed } from "../src/mecanum.ts";
import * as sim from "../src/sim.ts";
import { ProgramRunner, type Program, type ProgramApi } from "../src/program.ts";
const { RoverSim, Room, SimSonar, SimTarget, SIM_WHEEL_MAX_MPS, SIM_DEADBAND_PWM, SIM_CHASSIS } = sim;
type SimTarget = sim.SimTarget;
import { RoverBlocks } from "../src/blocks.ts";
// The panel's own BEARINGS: the simulator takes them as they are, and never
// keeps a copy.
import { BEARINGS } from "../src/scan.ts";
import fs from "node:fs";
import path from "node:path";
import { loadPage, all, flush, connectOpen, pageFrames, PANEL_ROOT, type Node_, type PageOptions, found } from "./fake-dom.ts";
import { src, CODES, telemetry } from "./firmware.ts";
import { stylesheet, cssRules, blockRules, outside, type CssRule } from "./css.ts";

// The telemetry a target reports, which it always has: a simulator has no link to lose.
const dataOf = (target: SimTarget): protocol.Telemetry => found(target.telemetry().data, "the target reported no telemetry");
const near = (actual: number, expected: number, tolerance: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);
const sign = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.sign(v));
import { radians, degrees } from "../src/support.ts";

// Advance a target by `realMs` of frames, letting a program's promises settle
// between frames as the page's event loop would.
async function run(target: SimTarget, realMs: number, frameMs = 16) {
  for (let t = 0; t < realMs; t += frameMs) {
    await target.pump(Math.min(frameMs, realMs - t));
    await flush();
  }
}

// A rover in an empty room big enough never to meet a wall.
function openFloor() {
  return new Room({ name: "floor", width: 100, height: 100, start: { x: 50, y: 50, heading: 0 } });
}

// The world displacement after holding a move for `ms` from heading 0.
function drive(move: number, { ms = 1000, speed = protocol.SPEED_MAX, heading = 0, releasedDrag }: { ms?: number; speed?: number; heading?: number; releasedDrag?: number } = {}) {
  const room = openFloor();
  const rover = new RoverSim({ pose: { x: 50, y: 50, heading }, releasedDrag });
  rover.command(move, speed, ms);
  for (let t = 0; t < ms; t += 5) rover.step(5, room);
  const pose = rover.pose;
  return { dx: pose.x - 50, dy: pose.y - 50, turn: pose.heading - heading, rover };
}

/* --- the copy of the firmware ------------------------------------------- */

test("the wheel table is src/MovePatterns.cpp's, row for row", () => {
  const value: Record<string, number> = { FWD: 1, BACK: -1, FREE: 0 };
  const rows = [...src("MovePatterns.cpp").matchAll(/^\s*PATTERN\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/gm)];
  assert.equal(rows.length, 19, "STOP and the eighteen motions");
  for (const [, name, ...wheels] of rows) {
    assert.ok(name in CODES, `${name} is a move code`);
    assert.deepEqual(RoverSim.WHEELS[CODES[name]], wheels.map((w) => value[w]), `${name} (front-left, front-right, rear-right, rear-left)`);
  }
  assert.equal(Object.keys(RoverSim.WHEELS).length, 19, "no row the firmware does not have");
});

// The bearings the sweep visits are the panel's, which check_protocol.py
// checks against Explorer's sweep angles.
test("the sweep timing is ExploreParams' in src/Explorer.h", () => {
  const params = src("Explorer.h");
  const read = (name: string) => Number(found(params.match(new RegExp(`\\b${name}\\s*=\\s*([\\d.]+)f?\\s*;`)), `Explorer.h has no ${name}`)[1]);
  assert.equal(SimSonar.TIMING.servoBaseMs, read("servoBaseMs"));
  assert.equal(SimSonar.TIMING.servoMsPerDeg, read("servoMsPerDeg"));
  assert.equal(SimSonar.TIMING.pingIntervalMs, read("pingIntervalMs"));
});

test("speed is clamped to tuning::MOTOR_SPEED_LIMIT, as Rover::drive() clamps it", () => {
  // protocol.ts's copy, which check_protocol.py checks against Tuning.h.
  assert.equal(RoverSim.SPEED_LIMIT, protocol.MOTOR_SPEED_LIMIT);
  const full = drive(protocol.MOVE_FORWARD, { speed: 255 });
  const saved = RoverSim.SPEED_LIMIT;
  RoverSim.SPEED_LIMIT = 120; // as the README advises for a full 3S pack
  try {
    const asked = drive(protocol.MOVE_FORWARD, { speed: 255 });
    const given = drive(protocol.MOVE_FORWARD, { speed: 120 });
    near(asked.dx, given.dx, 1e-9, "255 asked, 120 given");
    near(asked.dx, (full.dx * (120 - SIM_DEADBAND_PWM)) / (255 - SIM_DEADBAND_PWM), 1e-9, "in proportion");
    const rover = new RoverSim();
    rover.command(protocol.MOVE_FORWARD, 200, 400);
    assert.equal(rover.speed, 120);
  } finally {
    RoverSim.SPEED_LIMIT = saved;
  }
});

test("a command lasts at most tuning::COMMAND_DURATION_MAX_MS, the firmware's deadman", async () => {
  const cap = src("Tuning.h").match(/constexpr\s+int\s+COMMAND_DURATION_MAX_MS\s*=\s*(\d+)\s*;/);
  assert.ok(cap, "Tuning.h names the cap");
  assert.equal(SimTarget.COMMAND_DURATION_MAX_MS, Number(cap[1]));
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  target.command(protocol.ROTATE_CLOCKWISE, 100, 60000);
  await run(target, SimTarget.COMMAND_DURATION_MAX_MS - 50);
  assert.equal(target.state.moving, true, "still turning just inside the cap");
  await run(target, 100);
  assert.equal(target.state.moving, false, "stopped at the cap, not after the minute it asked for");
});

/* --- kinematics ----------------------------------------------------------- */

test("forward drives along the rover's +x, with no turn", () => {
  const ahead = drive(protocol.MOVE_FORWARD);
  near(ahead.dx, SIM_WHEEL_MAX_MPS, 1e-9, "dx in 1 s at full speed");
  near(ahead.dy, 0, 1e-9, "dy");
  near(ahead.turn, 0, 1e-9, "turn");
  // Facing up the screen, forward is up the screen.
  const up = drive(protocol.MOVE_FORWARD, { heading: Math.PI / 2 });
  near(up.dx, 0, 1e-9, "dx facing up");
  near(up.dy, SIM_WHEEL_MAX_MPS, 1e-9, "dy facing up");
  const back = drive(protocol.MOVE_BACKWARD);
  near(back.dx, -SIM_WHEEL_MAX_MPS, 1e-9, "backward");
});

test("MOVE_RIGHT strafes right, with no turn; MOVE_LEFT left", () => {
  const right = drive(protocol.MOVE_RIGHT);
  near(right.dx, 0, 1e-9, "dx");
  near(right.dy, -SIM_WHEEL_MAX_MPS, 1e-9, "dy: right of a rover facing +x is -y");
  near(right.turn, 0, 1e-9, "turn");
  const left = drive(protocol.MOVE_LEFT);
  near(left.dy, SIM_WHEEL_MAX_MPS, 1e-9, "left");
  near(left.turn, 0, 1e-9, "turn");
});

test("ROTATE_CLOCKWISE turns clockwise on the spot; COUNTERCLOCKWISE the other way", () => {
  const cw = drive(protocol.ROTATE_CLOCKWISE, { ms: 100 });
  assert.ok(cw.turn < -0.1, `heading fell: ${cw.turn}`);
  near(Math.hypot(cw.dx, cw.dy), 0, 1e-9, "no travel");
  const ccw = drive(protocol.ROTATE_COUNTERCLOCKWISE, { ms: 100 });
  near(ccw.turn, -cw.turn, 1e-9, "the same rate the other way");
  near(Math.hypot(ccw.dx, ccw.dy), 0, 1e-9, "no travel");
});

test("each diagonal moves at its named angle, measured as the stick's from right", () => {
  for (const [move, angle] of [[protocol.MOVE_DIAGONAL45, 45], [protocol.MOVE_DIAGONAL135, 135],
    [protocol.MOVE_DIAGONAL225, 225], [protocol.MOVE_DIAGONAL315, 315]]) {
    const { vx, vy, w } = RoverSim.unitTwist(move, 0.25);
    // The stick's frame: right is the rover's -y, forward its +x.
    const stickAngle = (degrees(Math.atan2(vx, -vy)) + 360) % 360;
    near(stickAngle, angle, 1e-6, `code ${move}'s heading`);
    assert.equal(w, 0, `code ${move} does not turn`);
    near(Math.hypot(vx, vy), Math.SQRT1_2, 1e-6, `code ${move} moves at 1/sqrt 2 of wheel speed`);
  }
});

test("STOP, a speed of 0 and a duration of 0 do not move the rover", () => {
  for (const [move, speed, ms] of [[protocol.STOP, 255, 1000], [protocol.MOVE_FORWARD, 0, 1000]]) {
    const { dx, dy, turn, rover } = drive(move, { speed, ms });
    assert.deepEqual([dx, dy, turn], [0, 0, 0]);
    assert.equal(rover.moving, false);
  }
  const rover = new RoverSim();
  rover.command(protocol.MOVE_FORWARD, 255, 0);
  assert.equal(rover.moving, false, "duration 0");
  rover.command(protocol.RESUME_AUTONOMOUS, 255, 400);
  assert.equal(rover.moving, false, "a code that is not a motion");
  assert.deepEqual(RoverSim.unitTwist(protocol.STOP), { vx: 0, vy: 0, w: 0 });
});

test("speed maps to wheel speed in proportion above the deadband, up to SIM_WHEEL_MAX_MPS", () => {
  const usable = protocol.SPEED_MAX - SIM_DEADBAND_PWM;
  assert.equal(RoverSim.wheelMps(0), 0);
  near(RoverSim.wheelMps(128), (SIM_WHEEL_MAX_MPS * (128 - SIM_DEADBAND_PWM)) / usable, 1e-12, "speed 128");
  assert.equal(RoverSim.wheelMps(protocol.SPEED_MAX), SIM_WHEEL_MAX_MPS);
  assert.equal(RoverSim.wheelMps(300), SIM_WHEEL_MAX_MPS, "clamped, as Rover::drive() clamps");
  const half = drive(protocol.MOVE_FORWARD, { speed: 128 });
  const full = drive(protocol.MOVE_FORWARD, { speed: protocol.SPEED_MAX });
  near(half.dx / full.dx, (128 - SIM_DEADBAND_PWM) / usable, 1e-9, "1 s at speed 128 against full speed");
});

// What a pivot's wheels imply, worked out from the wheels and not from the
// pivot's name. A side pair drives its side of the chassis along x: the rover
// goes that way and turns away from that side. An axle pair strafes its end of
// the chassis the way it would carry that end in MOVE_RIGHT (verified, code
// 3) or against it: the rover goes that way, the driven end swinging round.
function impliedByWheels(wheels: readonly number[]) {
  const [fl, fr, rr, rl] = wheels;
  const right = RoverSim.WHEELS[CODES.MOVE_RIGHT];
  if (fl && rl && !fr && !rr) return { vx: fl, vy: 0, w: -fl, what: "left side" };
  if (fr && rr && !fl && !rl) return { vx: fr, vy: 0, w: fr, what: "right side" };
  if (fl && fr && !rr && !rl) {
    const toRight = fl === right[0] ? 1 : -1;
    return { vx: 0, vy: -toRight, w: -toRight, what: `front axle ${toRight > 0 ? "right" : "left"}` };
  }
  if (rr && rl && !fl && !fr) {
    const toRight = rr === right[2] ? 1 : -1;
    return { vx: 0, vy: -toRight, w: toRight, what: `rear axle ${toRight > 0 ? "right" : "left"}` };
  }
  return null;
}

test("each pivot moves and turns as its wheels imply, with released wheels free or held", () => {
  const pivots = MOTIONS.filter((m) => m.move >= protocol.PIVOT_RIGHT_FORWARD && m.move <= protocol.PIVOT_SIDEWAYS_BACKWARD_LEFT);
  assert.equal(pivots.length, 8);
  for (const { move, name } of pivots) {
    const implied = impliedByWheels(RoverSim.WHEELS[move]);
    assert.ok(implied, `${name} drives one side or one axle`);
    for (const drag of [0, 1]) {
      const t = RoverSim.unitTwist(move, drag);
      assert.deepEqual([sign(t.vx), sign(t.vy), sign(t.w)], [implied.vx, implied.vy, implied.w],
        `${name} (${implied.what}) at releasedDrag ${drag}: ${JSON.stringify(t)}`);
    }
  }
});

// The arc in advance() for a twist that strafes and turns at once, as only
// the four sideways pivots do: every other row has vy = 0 or w = 0, and a
// sign flipped in either vy term of the arc carried the driven axle the
// wrong way in every preview of codes 13 to 16 without a test failing. A
// constant twist turns the rover about one point that stays where it is, so
// after any time that point must be where it began.
test("advance() leaves the point a strafing turn turns about where it was", () => {
  const start = { x: 1, y: 2, heading: 0.3 };
  for (const name of ["PIVOT_SIDEWAYS_FORWARD_RIGHT", "PIVOT_SIDEWAYS_FORWARD_LEFT",
    "PIVOT_SIDEWAYS_BACKWARD_RIGHT", "PIVOT_SIDEWAYS_BACKWARD_LEFT"]) {
    const unit = RoverSim.unitTwist((protocol as Record<string, unknown>)[name] as number);
    const twist = { vx: unit.vx * SIM_WHEEL_MAX_MPS, vy: unit.vy * SIM_WHEEL_MAX_MPS, w: unit.w * SIM_WHEEL_MAX_MPS };
    assert.ok(twist.vy !== 0 && twist.w !== 0, `${name} strafes and turns: ${JSON.stringify(twist)}`);
    // Where the body's velocity, (vx - w y, vy + w x), is zero: in the
    // rover's frame, and so carried along with it.
    const still = { x: -twist.vy / twist.w, y: twist.vx / twist.w };
    const before = RoverSim.toWorld(start, still);
    const after = RoverSim.toWorld(RoverSim.advance(start, twist, 0.7), still);
    near(Math.hypot(after.x - before.x, after.y - before.y), 0, 1e-9, `${name}: how far its still point moved`);
  }
});

test("no row of the table needs a released wheel to turn, so releasedDrag leaves it as it is", () => {
  for (const { move, name } of MOTIONS) {
    const free = RoverSim.unitTwist(move, 0);
    const held = RoverSim.unitTwist(move, 1);
    for (const k of ["vx", "vy", "w"] as const) near(held[k], free[k], 1e-5, `${name} ${k}`);
  }
});

test("releasedDrag slows a row whose released wheels would have to turn", () => {
  // A diagonal pair driven against itself, as code 15 once was: no net push,
  // only a turning couple, which needs both released wheels to turn.
  const fighting = [1, 0, -1, 0];
  const free = RoverSim.twistForWheels(fighting, 0);
  const held = RoverSim.twistForWheels(fighting, 1);
  near(Math.hypot(free.vx, free.vy), 0, 1e-6, "no travel");
  assert.ok(free.w !== 0, "it spins");
  assert.ok(Math.abs(held.w) < Math.abs(free.w) * 0.75, `drag slows the spin: ${held.w} against ${free.w}`);
  assert.equal(sign(held.w), sign(free.w), "the same way");
});

/* --- the sonar ------------------------------------------------------------ */

test("a ray meets the nearest surface, at the angle off its normal", () => {
  const room = Room.preset("box"); // 2 x 2 m
  const straight = found(room.rayCast({ x: 1, y: 1 }, 0), "a ray that meets the wall");
  near(straight.distance, 1, 1e-9, "to the right-hand wall");
  near(straight.incidence, 0, 1e-9, "square on");
  assert.equal(straight.obstacle, "the wall");
  const slanted = found(room.rayCast({ x: 1, y: 1 }, Math.PI / 6), "a slanted ray that meets the wall");
  near(slanted.distance, 1 / Math.cos(Math.PI / 6), 1e-9, "at 30 degrees");
  near(degrees(slanted.incidence), 30, 1e-9, "30 degrees off the normal");
  assert.equal(room.rayCast({ x: -1, y: 1 }, Math.PI), null, "a ray that meets nothing");

  const course = Room.preset("course");
  const box = found(course.rayCast({ x: 3.0, y: 1.0 }, 0), "a ray that meets the box"); // at the box turned 45 degrees
  assert.equal(box.obstacle, "the angled box");
  near(degrees(box.incidence), 45, 1e-9, "its face is at 45 degrees");
  near(box.distance, 3.8 - 0.25 * Math.SQRT2 - 3.0, 1e-9, "to its near corner's faces");
});

test("no echo beyond 400 cm or off a surface met more than 60 degrees off its normal", () => {
  const corridor = Room.preset("corridor"); // 6 m long
  const far = SimSonar.measure(corridor, { x: 0.4, y: 0.6, heading: 0 }, 0);
  assert.equal(far, protocol.FAR_CM, "the end wall, 5.5 m away");
  const near_ = SimSonar.measure(corridor, { x: 2.5, y: 0.6, heading: 0 }, 0);
  near(near_, (6 - 2.5 - SIM_CHASSIS.lengthM / 2) * 100, 0.06, "the same wall from 3.4 m, to the 0.1 cm");

  const box = Room.preset("box");
  // Facing nearly along the bottom wall: square-on readings echo, glancing
  // ones do not.
  const along = { x: 1, y: 0.3, heading: radians(-20) };
  assert.equal(SimSonar.measure(box, along, 0), protocol.FAR_CM, "70 degrees off the normal");
  const steep = SimSonar.measure(box, along, -35); // 55 degrees off
  assert.ok(steep < protocol.FAR_CM && steep > 0, `55 degrees off echoes: ${steep}`);
  const square = SimSonar.measure(box, { x: 1, y: 1, heading: 0 }, 0);
  near(square, (1 - SIM_CHASSIS.lengthM / 2) * 100, 0.06, "square on, from the front of the chassis");
});

// The pings a target's sweep makes in the next `ms`, a 5 ms step at a time,
// in order: [bearing, simulated ms].
async function pingsDuring(target: SimTarget, ms: number) {
  const last = new Map(target.state.readings.map(({ bearing, reading }) => [bearing, reading]));
  const pings: number[][] = [];
  for (let t = 0; t < ms; t += 5) {
    await target.pump(5);
    for (const { bearing, reading } of target.state.readings) {
      if (reading !== last.get(bearing)) pings.push([bearing, found(reading, "a ping with no reading").at]);
      last.set(bearing, reading);
    }
  }
  return pings;
}

test("the sweep visits the bearings in turn, at Explorer's pace", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  // Put down as if it had been sweeping: a whole sweep, left to right, that
  // ended as the preview began, 60 + 87 ms a step.
  assert.deepEqual(target.state.readings.map((r) => [r.bearing, found(r.reading, "a bearing with no reading").at]),
    [[70, -588], [35, -441], [0, -294], [-35, -147], [-70, 0]]);
  const frames: protocol.Telemetry[] = [];
  target.onTelemetry((frame) => frames.push(frame));
  const pings = await pingsDuring(target, 1500);
  // The next sweep comes back the other way, starting with the bearing just
  // read: 70 ms (the ping interval) to ping it again, then 60 + 87 ms for each
  // 35-degree step. Each ping comes on the first 5 ms step at or after it is
  // due, as the firmware's comes on the first loop pass after: 147 ms apart
  // becomes 150.
  assert.deepEqual(pings.slice(0, 11), [
    [-70, 70], [-35, 220], [0, 370], [35, 520], [70, 670],
    [70, 740], [35, 890], [0, 1040], [-35, 1190], [-70, 1340],
    [-70, 1410],
  ]);
  // Every frame carries all five distances, as the rover's do once it has
  // measured each bearing.
  assert.ok(frames.length >= 3);
  for (const frame of frames) for (const b of BEARINGS) assert.equal(typeof frame[b.key], "number", b.key);
});

// Rover::setMode() calls Explorer::startSweep(): every change of mode turns
// the sweep round at once, from the end it now faces, and keeps what each
// bearing last read.
test("a change of mode starts a fresh sweep, the other way, keeping the readings", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  assert.deepEqual(await pingsDuring(target, 400), [[-70, 70], [-35, 220], [0, 370]], "right to left, 35 next");
  const kept = target.state.readings.map((r) => r.reading);

  // RESUME_AUTONOMOUS: from the left end, the servo swinging from 35, where
  // it was headed, to 70 (60 + 87 ms).
  target.explore();
  assert.deepEqual(target.state.readings.map((r) => r.reading), kept, "the readings are kept");
  assert.deepEqual(await pingsDuring(target, 250), [[70, 550]], "turned round, to the left end");

  // A drive command takes it back to manual: round again, from the right
  // end, the servo swinging the 105 degrees from 35, where it was headed,
  // to -70 (60 + 262 ms).
  target.hold(protocol.MOVE_FORWARD, 64);
  assert.deepEqual(await pingsDuring(target, 330), [[-70, 975]], "turned round, to the right end");
});

test("a reading is as old as its ping, not the rover's position now", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  await run(target, 1200, 5); // a whole scan, facing the top wall from the middle
  target.hold(protocol.MOVE_BACKWARD, 128);
  await run(target, 600, 5);
  const { pose, readings } = target.state;
  const front = found(found(readings.find((r) => r.bearing === 0), "no front bearing").reading, "the front has no reading");
  const nowCm = SimSonar.measure(target.room, pose, 0);
  near(front.cm, SimSonar.measure(target.room, front.from, 0), 0.06, "the reading is where it was taken");
  assert.ok(nowCm - front.cm > 2, `the rover has backed away since: ${front.cm} then, ${nowCm} now`);
});

test("telemetry carries each bearing's last ping, never a fresh measurement", async () => {
  // What a program sees: the rover's telemetry reports what each bearing
  // read when the sweep last passed it, so a preview must not give a program
  // fresher readings than that.
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  await run(target, 1200, 5);
  target.hold(protocol.MOVE_BACKWARD, 128);
  const frames: { frame: protocol.Telemetry; pinged: number[]; now: number }[] = [];
  target.onTelemetry((frame) => {
    const { pose, readings } = target.state;
    frames.push({ frame, pinged: readings.map((r) => found(r.reading, "a bearing with no reading").cm), now: SimSonar.measure(target.room, pose, 0) });
  });
  await run(target, 2500, 5);
  assert.ok(frames.length >= 4, `${frames.length} frames`);
  let behind = 0;
  for (const { frame, pinged, now } of frames) {
    BEARINGS.forEach((b, i) => assert.equal(frame[b.key], pinged[i], `${b.key}: its own last ping`));
    if (now - frame.distanceFront! > 2) behind++;
  }
  assert.ok(behind > 0, `some frame's front reading lags the rover backing away: ${JSON.stringify(frames.map((f) => [f.frame.distanceFront, f.now]))}`);
});

/* --- collisions ----------------------------------------------------------- */

test("the chassis stops at a wall, and says what it bumped into", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  target.place({ x: 1, y: 1, heading: 0 });
  const said: sim.SimLogLine[] = [];
  target.onLog((entry) => said.push(entry));
  target.hold(protocol.MOVE_FORWARD, 255);
  await run(target, 3000);
  const { pose, bumps, twist, stalled } = target.state;
  near(pose.x + SIM_CHASSIS.lengthM / 2, 2, 0.002, "the nose at the wall");
  near(pose.y, 1, 1e-9, "no slide");
  assert.equal(stalled, true, "pushing against it");
  assert.deepEqual(twist, { vx: 0, vy: 0, w: 0 }, "and not moving");
  // Its tone says it was a bump, whatever the words: the console and the
  // view's caption read that, not the text.
  assert.deepEqual(said, [{ text: "bumped into the wall", tone: "bump" }], "once, however long it pushes");
  assert.equal(found(target.state.log.at(-1), "an empty log").tone, "bump", "and the view's log says so too");
  assert.equal(bumps.length, 1);
  near(bumps[0]!.x, 2, 0.002, "the mark is on the wall");
  // The firmware cannot tell: it still reports the move.
  assert.equal(dataOf(target).move, "MOVE_FORWARD");
  // Another move takes it away again.
  target.hold(protocol.MOVE_BACKWARD, 255);
  await run(target, 300);
  assert.ok(target.state.pose.x < pose.x - 0.05, "it backs off the wall");
});

test("rotating beside a wall swings a corner into it", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "corridor" });
  assert.ok(target.place({ x: 1, y: 0.09, heading: 0 }), "against the bottom wall, square");
  target.hold(protocol.ROTATE_CLOCKWISE, 128);
  await run(target, 500);
  assert.equal(target.state.stalled, true);
  assert.deepEqual(target.state.log.map((l) => l.text), ["bumped into the wall"]);
  // Trying again and again at the same spot is one mark and one line.
  for (let i = 0; i < 5; i++) {
    target.release();
    target.hold(protocol.ROTATE_CLOCKWISE, 128);
    await run(target, 200);
  }
  assert.equal(target.state.bumps.length, 1);
  assert.equal(target.state.bumps[0].times, 6);
  assert.equal(target.state.log.length, 1);
});

test("a rover wedged in a corner marks each place once, however long it pushes", async () => {
  // Pushing into one wall and then the other: when a contact was compared
  // only with the last mark, every push was a new mark and a new line.
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  target.playback = 4;
  const said: string[] = [];
  target.onLog(({ text }) => said.push(text));
  const runner = new ProgramRunner();
  runner.run(async (api) => {
    for (;;) {
      await api.tick();
      await api.drive(protocol.MOVE_FORWARD, 100, 3);
      await api.drive(protocol.MOVE_LEFT, 100, 2);
    }
  }, target);
  while (target.state.now < 60000) {
    await target.pump(16);
    await flush();
  }
  runner.abort("done");
  const { bumps } = target.state;
  const pushes = bumps.reduce((sum, b) => sum + b.times, 0);
  assert.ok(pushes >= 20, `pushed again and again: ${pushes}`);
  assert.ok(bumps.length <= 3, `${bumps.length} marks for ${pushes} pushes`);
  assert.deepEqual(said, bumps.map((b) => `bumped into ${b.obstacle}`), "each place said once");
});

test("pushing again at an old mark is pushing against that mark's obstacle", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" }); // facing the sofa
  target.hold(protocol.MOVE_FORWARD, 255);
  await run(target, 3000);
  target.hold(protocol.MOVE_LEFT, 255); // along the sofa, into the armrest
  await run(target, 1500);
  const left = target.state.pose.x;
  target.hold(protocol.MOVE_RIGHT, 255); // back to where it met the sofa...
  await run(target, Math.round(((target.room.start.x - left) / SIM_WHEEL_MAX_MPS) * 1000));
  target.hold(protocol.MOVE_FORWARD, 255); // ...and into it again
  await run(target, 500);
  const { bumps, contact, stalled } = target.state;
  assert.deepEqual(bumps.map((b) => [b.obstacle, b.times]), [["the sofa", 2], ["the armrest", 1]]);
  assert.equal(stalled, true);
  assert.equal(contact, "the sofa", "not the newest mark's obstacle");
});

test("bump marks are capped, the oldest going first", async () => {
  const cap = SimTarget.BUMP_MARKS;
  SimTarget.BUMP_MARKS = 2;
  try {
    const target = new SimTarget({ bearings: BEARINGS, room: "box" });
    assert.ok(target.place({ x: 0.5, y: 1, heading: Math.PI / 2 }), "facing the top wall");
    // Into the top wall at three places along it, 24 cm apart.
    for (let i = 0; i < 3; i++) {
      target.hold(protocol.MOVE_FORWARD, 255);
      await run(target, 2000);
      target.hold(protocol.MOVE_BACKWARD, 255);
      await run(target, 300);
      target.hold(protocol.MOVE_RIGHT, 255);
      await run(target, 400);
    }
    const { bumps, log } = target.state;
    assert.equal(log.length, 3, "three places, each said");
    assert.equal(bumps.length, 2, "only the latest two kept");
    assert.ok(bumps[0].x > 0.6 && bumps[1].x > bumps[0].x, `the first one went: ${bumps.map((b) => b.x.toFixed(2))}`);
  } finally {
    SimTarget.BUMP_MARKS = cap;
  }
});

test("the start pose can be set only where the chassis fits", () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  assert.equal(target.place({ x: 0.05, y: 1, heading: 0 }), false, "through the wall");
  assert.equal(target.place({ x: 3, y: 1, heading: 0 }), false, "outside the room");
  assert.equal(target.place({ x: 1, y: 1.5, heading: 1 }), true);
  target.reset();
  near(target.state.pose.y, 1.5, 1e-9, "a reset goes back to the placed start");
  const living = new SimTarget({ bearings: BEARINGS, room: "living" });
  assert.equal(living.place({ x: 1.35, y: 2.6, heading: 0 }), false, "on the sofa");
});

/* --- the Target ----------------------------------------------------------- */

test("telemetry carries the keys src/Protocol.cpp writes, bar the chip, exploring, the image and the keys sent now and then", async () => {
  // writeTelemetry's body only: writeOtaReply sets keys of its own.
  const body = found(src("Protocol.cpp").match(/\bwriteTelemetry\([^)]*\)\s*\{([\s\S]*?)\n\}/), "Protocol.cpp has no writeTelemetry")[1]!;
  const written = new Set([...body.matchAll(/\bdoc\[\s*"(\w+)"\s*\]\s*=/g)].map((m) => m[1]!));
  // No chip to measure, no exploring to report on, and no firmware image: the
  // simulator takes no updates. Nor the keys the firmware sends only now and
  // then: no aim (its sonar only sweeps), no checks, no pad, and nobody
  // else to hold control.
  const notSimulated = new Set(["temperature", "phase", "halt", "firmware", "aim", "aimCm", "check", "pad", "control"]);
  for (const key of notSimulated) assert.ok(written.has(key), `${key} is still one the firmware writes`);
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  await run(target, 1500);
  const { data: reported, fresh } = target.telemetry();
  const data = found(reported, "the target reported no telemetry");
  assert.equal(fresh, true);
  assert.deepEqual(Object.keys(data).sort(), [...written].filter((k) => !notSimulated.has(k)).sort());
  assert.deepEqual([data.mode, data.move, data.moving, data.motorsReady, data.scheme, data.sonar],
    ["MANUAL", "STOP", false, true, protocol.SCHEME_NORMAL, "SWEEP"]);
  assert.ok((protocol.SONAR_MODES as readonly (string | undefined)[]).includes(data.sonar), `a sonar mode the firmware names: ${data.sonar}`);
  for (const b of BEARINGS) assert.equal(typeof data[b.key], "number", b.key);
  target.explore();
  await run(target, 600);
  assert.equal(dataOf(target).mode, "AUTONOMOUS");
  assert.ok(!("phase" in dataOf(target)), "no phase: exploring is not simulated");
  target.setScheme(protocol.SCHEME_ADVANCED);
  target.setScheme("EXPERT"); // ignored, as the rover ignores it
  await run(target, 600);
  assert.equal(dataOf(target).scheme, protocol.SCHEME_ADVANCED);
});

test("telemetry comes every 500 ms of simulated time, at any playback", async () => {
  for (const playback of [1, 2, 4]) {
    const target = new SimTarget({ bearings: BEARINGS, room: "box" });
    target.playback = playback;
    const at: number[] = [];
    target.onTelemetry(() => at.push(target.state.now));
    await run(target, 2000 / playback);
    // The first as the preview starts, then one every 500 ms.
    assert.deepEqual(at.slice(0, 5), [5, 500, 1000, 1500, 2000], `${playback}x: ${at}`);
  }
});

test("an un-refreshed command stops after MOVE_DURATION_MS", () => {
  const room = openFloor();
  const rover = new RoverSim({ pose: { x: 50, y: 50, heading: 0 } });
  rover.command(protocol.MOVE_FORWARD, 255, protocol.MOVE_DURATION_MS);
  let stoppedAt = null;
  for (let t = 5; t <= 1000; t += 5) {
    rover.step(5, room);
    if (!rover.moving && stoppedAt === null) stoppedAt = t;
  }
  assert.equal(stoppedAt, protocol.MOVE_DURATION_MS);
  near(rover.pose.x - 50, (SIM_WHEEL_MAX_MPS * protocol.MOVE_DURATION_MS) / 1000, 1e-9, "it went no further");
});

test("a held move is re-commanded every REPEAT_MS, and a stalled page lets it run out", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "corridor" });
  target.hold(protocol.MOVE_FORWARD, 64);
  await run(target, 2000);
  assert.equal(target.state.moving, true, "held for 2 s by re-commanding");
  // Two frames 250 ms late: half a second with no re-command, as a page that
  // stalled that long. The move runs out within it.
  const x0 = target.state.pose.x;
  await target.pump(250);
  await target.pump(250);
  assert.equal(target.state.moving, false, "stopped by its own deadline");
  // It went at most one command's worth, and at least what was left of one.
  const went = target.state.pose.x - x0;
  const mps = RoverSim.wheelMps(64);
  assert.ok(went <= (mps * protocol.MOVE_DURATION_MS) / 1000 + 1e-9, `went ${went} m`);
  assert.ok(went >= (mps * (protocol.MOVE_DURATION_MS - protocol.REPEAT_MS)) / 1000 - 1e-9, `went ${went} m`);
  // The next frame re-commands it, as the next repeat would.
  await target.pump(16);
  assert.equal(target.state.moving, true);
});

test("a hitch at 4x stalls the page for its real length, not four times it", async () => {
  // Forward at half speed for 2 s, in 16 ms frames, with and without one
  // 120 ms frame among them. On the real page a 120 ms hitch only delays the
  // Driver's next repeat, well inside the 400 ms each command lasts; scaled
  // to 480 ms of simulated stall, it ran the command out.
  const preview = async (frames: number[]) => {
    const target = new SimTarget({ bearings: BEARINGS, room: "corridor" });
    target.playback = 4;
    const program = (async () => {
      target.hold(protocol.MOVE_FORWARD, 128);
      await target.sleep(2000);
      target.release();
    })();
    for (const ms of frames) {
      await target.pump(ms);
      await flush();
    }
    await program;
    return target.state.pose.x - target.room.start.x;
  };
  const smooth = await preview(Array(40).fill(16));
  const hitched = await preview([...Array(10).fill(16), 120, ...Array(30).fill(16)]);
  near(smooth, RoverSim.wheelMps(128) * 2, 1e-6, "2 s of driving");
  near(hitched, smooth, 1e-9, "the hitch changes nothing");
});

test("the preview is idle only with nothing to run, and says when that ends", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  let wakes = 0;
  target.onWake(() => wakes++);
  assert.equal(target.idle, true);
  const unsubscribe = target.onTelemetry(() => {});
  assert.deepEqual([target.idle, wakes], [false, 1], "someone listening to telemetry, as a running program is");
  unsubscribe();
  unsubscribe();
  assert.equal(target.idle, true, "unsubscribed, and counted once");
  const slept = target.sleep(100);
  assert.deepEqual([target.idle, wakes], [false, 2], "a sleep waiting");
  await run(target, 150);
  await slept;
  assert.equal(target.idle, true, "the sleep is over");
  target.hold(protocol.MOVE_FORWARD, 100);
  assert.deepEqual([target.idle, wakes], [false, 3], "a held motion");
  target.release();
  assert.equal(target.idle, true);
});

test("sleep follows the playback speed and stops while paused", async () => {
  for (const playback of [1, 2, 4]) {
    const target = new SimTarget({ bearings: BEARINGS, room: "box" });
    target.playback = playback;
    let done = false;
    target.sleep(1000).then(() => { done = true; });
    await run(target, 1000 / playback - 40);
    assert.equal(done, false, `${playback}x: not yet`);
    await run(target, 60);
    assert.equal(done, true, `${playback}x: after ${1000 / playback} ms of frames`);
  }
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  let done = false;
  target.sleep(100).then(() => { done = true; });
  target.paused = true;
  await run(target, 1000);
  assert.equal(done, false, "nothing passes while paused");
  target.paused = false;
  await run(target, 120);
  assert.equal(done, true);
});

test("sleep rejects when its signal aborts, and a sleep resolves where it was due", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  const controller = new AbortController();
  const slept = target.sleep(500, controller.signal);
  await run(target, 100);
  controller.abort();
  await assert.rejects(slept, (err: Error) => err.name === "AbortError");
  await assert.rejects(target.sleep(10, controller.signal), (err: Error) => err.name === "AbortError", "already aborted");
  // Its timer went with it: one left pending would keep the view from ever
  // resting.
  assert.equal(target.idle, true, "nothing left waiting");

  // A program that drives for 1 s stops at 1 s of simulated time, not a
  // frame later.
  const timed = new SimTarget({ bearings: BEARINGS, room: "corridor" });
  timed.playback = 4;
  const program = (async () => {
    timed.hold(protocol.MOVE_FORWARD, 255);
    await timed.sleep(1000);
    timed.release();
  })();
  await run(timed, 400);
  await program;
  near(timed.state.pose.x - timed.room.start.x, SIM_WHEEL_MAX_MPS, SIM_WHEEL_MAX_MPS * 0.006, "1 s of driving at 4x");
});

test("release() stops only what the program drives; stop() always stops", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  target.release();
  assert.equal(target.state.mode, "MANUAL");
  target.explore();
  target.release(); // nothing held: an exploring rover is left exploring
  assert.equal(target.state.mode, "AUTONOMOUS");
  target.hold(protocol.MOVE_LEFT, 100);
  assert.equal(target.state.mode, "MANUAL", "any motion takes the rover out of exploring");
  target.release();
  assert.equal(target.state.moving, false);
  assert.equal(target.state.held, null);
  const pose = target.state.pose;
  await run(target, 1000);
  assert.deepEqual(target.state.pose, pose, "a released hold is never re-commanded");
  target.explore();
  target.stop();
  assert.equal(target.state.mode, "MANUAL", "stop() stops even an exploring rover");
  assert.throws(() => target.hold(protocol.STOP, 100), RangeError);
  assert.throws(() => target.hold(protocol.RESUME_AUTONOMOUS, 100), RangeError);
  assert.throws(() => target.hold(protocol.MOVE_FORWARD, NaN), RangeError);
});

test("command() takes a command as Rover::command() does", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  let woke = 0;
  target.onWake(() => woke++);
  target.command(protocol.MOVE_FORWARD, 128, protocol.MOVE_DURATION_MS);
  assert.equal(target.state.move, protocol.MOVE_FORWARD);
  assert.ok(target.state.moving && woke > 0, "it moves, and wakes the view to draw it");
  assert.equal(target.state.held, null, "the Driver re-sends it: nothing is held here");
  await run(target, protocol.MOVE_DURATION_MS + 50);
  assert.equal(target.state.moving, false, "un-renewed, it runs out as the rover's would");
  // STOP, a code that is not a motion, a speed of 0 and a duration of 0
  // each release the wheels.
  for (const [move, speed, ms] of [[protocol.STOP, 128, 400], [42, 128, 400], [-1, 128, 400], [protocol.MOVE_LEFT, 0, 400], [protocol.MOVE_LEFT, 128, 0]]) {
    target.command(protocol.MOVE_RIGHT, 128, 400);
    target.command(move, speed, ms);
    assert.equal(target.state.moving, false, `${move} at ${speed} for ${ms} ms releases`);
  }
  // The speed is clamped as the firmware clamps it.
  target.command(protocol.MOVE_FORWARD, 9999, 400);
  assert.equal(target.state.speed, Math.min(protocol.MOTOR_SPEED_LIMIT, protocol.SPEED_MAX));
  // RESUME_AUTONOMOUS hands the rover to its exploring, which says it is
  // not simulated; any other command, STOP included, takes it back.
  const said: string[] = [];
  target.onLog((entry) => said.push(entry.text));
  target.command(protocol.RESUME_AUTONOMOUS, 0, 400);
  assert.equal(target.state.mode, "AUTONOMOUS");
  assert.equal(target.state.moving, false, "a change of mode releases the wheels");
  assert.deepEqual(said, ["exploring is not simulated: the real rover would start exploring here"]);
  target.command(protocol.STOP, 0, 400);
  assert.equal(target.state.mode, "MANUAL", "STOP takes it out of exploring, as on the rover");
  target.command(protocol.RESUME_AUTONOMOUS, 0, 400);
  target.command(42, 128, 400);
  assert.equal(target.state.mode, "MANUAL", "so does a code it cannot read");
});

test("command() takes over from a program's held motion: its release stops nothing", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  target.hold(protocol.MOVE_BACKWARD, 100);
  target.command(protocol.ROTATE_COUNTERCLOCKWISE, 100, protocol.MOVE_DURATION_MS);
  assert.equal(target.state.held, null, "the program's hold is let go");
  target.release();
  assert.equal(target.state.move, protocol.ROTATE_COUNTERCLOCKWISE, "a release after it leaves the command running");
  assert.ok(target.state.moving);
  // The program's motion is no longer re-commanded under it.
  await run(target, protocol.REPEAT_MS * 3);
  assert.equal(target.state.moving, false, "un-renewed, the command ran out; the program's backward never came back");
  assert.equal(target.state.move, protocol.STOP);
});

test("explore() says it is not simulated, reports AUTONOMOUS and stands still", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  const said: sim.SimLogLine[] = [];
  target.onLog((entry) => said.push(entry));
  target.hold(protocol.MOVE_FORWARD, 128);
  await run(target, 300);
  target.explore();
  const pose = target.state.pose;
  await run(target, 2000);
  assert.deepEqual(said, [{ text: "exploring is not simulated: the real rover would start exploring here", tone: "info" }]);
  assert.deepEqual(target.state.pose, pose, "it stands still");
  assert.equal(target.state.held, null);
  assert.equal(dataOf(target).mode, "AUTONOMOUS");
  assert.equal(dataOf(target).move, "STOP");
  // The next motion takes it back to manual and moves.
  target.hold(protocol.MOVE_FORWARD, 128);
  await run(target, 600);
  assert.equal(dataOf(target).mode, "MANUAL");
  assert.notDeepEqual(target.state.pose, pose);
});

test("mode and onMode: the Autonomous toggle's, told each change at once, and never keeping the preview awake", () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  const heard: string[] = [];
  const unsubscribe = target.onMode((mode) => heard.push(mode));
  assert.equal(target.mode, "MANUAL");
  assert.equal(target.idle, true, "a mode listener is not a telemetry listener");
  target.command(protocol.RESUME_AUTONOMOUS, 0, 0);
  assert.equal(target.mode, "AUTONOMOUS");
  target.explore(); // already exploring: no change, nothing said
  target.command(protocol.STOP, 0, 400);
  target.command(protocol.RESUME_AUTONOMOUS, 0, 0);
  target.reset();
  target.reset(); // already manual
  assert.deepEqual(heard, ["AUTONOMOUS", "MANUAL", "AUTONOMOUS", "MANUAL"]);
  unsubscribe();
  target.explore();
  assert.equal(heard.length, 4, "unsubscribed");
});

test("a reset or a change of room is a loss; both leave a clean state", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "living" });
  const lost: string[] = [];
  const unsubscribe = target.onLost((reason) => lost.push(reason));
  target.hold(protocol.MOVE_FORWARD, 200);
  await run(target, 1500);
  target.reset();
  assert.deepEqual(lost, [SimTarget.LOST.reset]);
  const { pose, moving, held, trail, bumps, mode } = target.state;
  assert.deepEqual(pose, target.room.start);
  assert.deepEqual([moving, held, trail.length, bumps.length, mode], [false, null, 1, 0, "MANUAL"]);
  assert.equal(target.telemetry().data, null, "nothing measured yet");
  await run(target, 1000);
  assert.deepEqual(target.state.pose, pose, "the old hold is gone, not re-commanded");
  target.setRoom("corridor");
  assert.deepEqual(lost, [SimTarget.LOST.reset, SimTarget.LOST.room]);
  assert.equal(target.room.name, "Corridor");
  assert.deepEqual(target.state.pose, target.room.start);
  target.place({ x: 1, y: 0.6, heading: 0 });
  assert.deepEqual(lost, [SimTarget.LOST.reset, SimTarget.LOST.room, SimTarget.LOST.placed]);
  unsubscribe();
  target.reset();
  assert.equal(lost.length, 3, "unsubscribed");
  assert.equal(target.ready().ok, true);
  assert.equal(target.kind, "simulator");
});

/* --- with the Program tab's runner ---------------------------------------- */

// The runner (src/program.ts) reacts between frames, once its promises have
// settled; these pin the frame rules that make a preview faithful to it.

test("a program loop with nothing in it does not stop simulated time", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  const runner = new ProgramRunner();
  let loops = 0;
  const ended = runner.run(async (api) => {
    for (;;) {
      await api.tick(); // what every Blockly loop does each time round
      loops++;
    }
  }, target);
  await run(target, 1000);
  assert.ok(target.state.now >= 900, `1 s of frames moved simulated time by ${target.state.now} ms`);
  assert.ok(loops > 30, `${loops} loops`);
  runner.abort("done");
  assert.equal((await ended).outcome, "stopped");
});

test("drive until a reading stops on the very frame that brings it", async () => {
  const target = new SimTarget({ bearings: BEARINGS, room: "box" });
  target.place({ x: 1, y: 0.5, heading: Math.PI / 2 }); // 1.5 m from the top wall, minus the nose
  target.playback = 4;
  let brought = null as number | null;
  target.onTelemetry((frame) => {
    if (brought === null && (frame.distanceFront ?? Infinity) < 60) brought = target.state.now;
  });
  let releasedAt = null as number | null;
  const release = target.release.bind(target);
  target.release = () => {
    if (releasedAt === null && target.state.held) releasedAt = target.state.now;
    release();
  };
  const runner = new ProgramRunner();
  const ended = runner.run(async (api) => {
    await api.driveUntil(protocol.MOVE_FORWARD, 60, async () => (await api.distance("distanceFront")) < 60);
  }, target);
  await run(target, 3000);
  assert.equal((await ended).outcome, "done");
  assert.ok(brought !== null, "a frame brought a reading under 60 cm");
  assert.equal(releasedAt, brought, "released at the frame's own simulated moment, not a frame later");
});

/* --- the Program tab's examples, previewed ----------------------------- */

// An example as the Program tab would run it. Blockly does not load in Node,
// so this walks the example's saved blocks and does what each block's code
// does (blocks.ts, "their code"), a loop yielding each time round as
// INFINITE_LOOP_TRAP makes it. It knows only the blocks the examples use, and
// throws on any other, so that a new example is never previewed half-read.
// A saved block is JSON of the examples' own shape, read as each case knows it.
type Json = any;
function exampleProgram(state: Json): Program {
  const input = (block: Json, name: string) => block.inputs[name] && (block.inputs[name].block || block.inputs[name].shadow);
  const value = async (api: ProgramApi, block: Json): Promise<Json> => {
    switch (block.type) {
      case "math_number": return block.fields.NUM;
      case "rover_clear": return api.clearBeyond(block.fields.BEARING, await value(api, input(block, "LIMIT")));
      case "rover_distance": return api.distance(block.fields.BEARING);
      case "logic_negate": return !(await value(api, input(block, "BOOL")));
      case "logic_operation": {
        const a = await value(api, input(block, "A"));
        if (block.fields.OP === "AND") return a && value(api, input(block, "B"));
        if (block.fields.OP === "OR") return a || value(api, input(block, "B"));
        break;
      }
    }
    throw new Error(`exampleProgram() cannot read a ${block.type} block`);
  };
  const run = async (api: ProgramApi, first: Json): Promise<void> => {
    for (let block = first; block; block = block.next && block.next.block) {
      const move = () => found(motionNamed(block.fields.MOVE), `no motion ${block.fields.MOVE}`).move;
      switch (block.type) {
        case "rover_drive_for":
          await api.drive(move(), await value(api, input(block, "SPEED")), await value(api, input(block, "SECONDS")));
          break;
        case "rover_drive_until":
          await api.driveUntil(move(), await value(api, input(block, "SPEED")), async () => value(api, input(block, "UNTIL")));
          break;
        case "rover_stop": await api.stop(); break;
        case "rover_explore": await api.explore(); break;
        case "rover_wait": await api.wait(await value(api, input(block, "SECONDS"))); break;
        case "rover_forever":
          for (;;) {
            await api.tick();
            await run(api, input(block, "DO"));
          }
        case "controls_repeat_ext":
          for (let i = 0, times = await value(api, input(block, "TIMES")); i < times; i++) {
            await api.tick();
            await run(api, input(block, "DO"));
          }
          break;
        case "controls_if":
          if (block.extraState && block.extraState.elseIfCount) throw new Error("exampleProgram() cannot read else-if");
          if (await value(api, input(block, "IF0"))) await run(api, input(block, "DO0"));
          else if (block.extraState && block.extraState.hasElse) await run(api, input(block, "ELSE"));
          break;
        default:
          throw new Error(`exampleProgram() cannot run a ${block.type} block`);
      }
    }
  };
  return async (api: ProgramApi) => {
    for (const top of state.blocks.blocks) await run(api, top);
  };
}

// The examples that steer by the sonar, and so must be safe on the real
// rover; the others are drives with no eyes, to watch on a stand.
const SENSING = RoverBlocks.EXAMPLES.filter((e) => /"rover_(clear|distance)"/.test(JSON.stringify(e.state)));

// Preview `program` in a room for `ms` of simulated time, at the display's
// frame rate: a frame later than SimTarget.STALL_MS would be a stalled page,
// whose time runs with no program reacting.
async function previewFor(program: Program, room: string, ms: number, { playback = 4, frameMs = 16 }: { playback?: number; frameMs?: number } = {}) {
  const target = new SimTarget({ bearings: BEARINGS, room });
  target.playback = playback;
  const runner = new ProgramRunner();
  const ended = runner.run(program, target);
  while (target.state.now < ms) {
    await target.pump(frameMs);
    await flush();
  }
  runner.abort("the preview is over");
  return { target, end: await ended };
}

test("every example that steers by the sonar previews in every room for a minute without a bump", async () => {
  assert.deepEqual(SENSING.map((e) => e.name), ["Patrol"], "the sensing examples");
  for (const example of SENSING) {
    for (const room of Object.keys(Room.PRESETS)) {
      // 50 ms frames, a normal frame (under STALL_MS) that the next test
      // shows previews exactly as 8 ms ones do, at a sixth of the turns.
      const { target, end } = await previewFor(exampleProgram(example.state), room, 60000, { frameMs: 50 });
      const what = `${example.name} in ${Room.PRESETS[room].label}`;
      assert.deepEqual(end, { outcome: "stopped", reason: "the preview is over" }, `${what}: ran the whole minute`);
      const { trail, bumps } = target.state;
      assert.deepEqual(bumps.map((b) => b.obstacle), [], `${what}: bumped`);
      let travelled = 0;
      for (let i = 1; i < trail.length; i++) travelled += Math.hypot(trail[i]!.x - trail[i - 1]!.x, trail[i]!.y - trail[i - 1]!.y);
      assert.ok(travelled > 1, `${what}: went somewhere, not ${travelled.toFixed(2)} m`);
    }
  }
});

test("a program previews the same at any frame rate and any playback", async () => {
  // The Patrol example: forward while the way is clear, else turn, for long
  // enough to drive, stop at something and turn.
  const SPAN_MS = 10000;
  const patrol = exampleProgram(found(RoverBlocks.EXAMPLES.find((e) => e.id === "patrol"), "no patrol example").state);
  const preview = async (playback: number, frameMs: number) => {
    const { target } = await previewFor(patrol, "course", SPAN_MS, { playback, frameMs });
    // Each stops at the first frame past the span; compare the span.
    const { trail, log } = target.state;
    return {
      path: trail.filter((p) => p.at <= SPAN_MS).map((p) => `${p.at} ${p.x.toFixed(6)} ${p.y.toFixed(6)}`),
      log: log.filter((l) => l.at <= SPAN_MS).map((l) => `${l.at} ${l.text}`),
    };
  };
  const reference = await preview(1, 8);
  assert.ok(reference.path.length > 50, "it went somewhere");
  // 50 ms is the frame the test above previews every room with.
  for (const [playback, frameMs] of [[1, 33], [4, 8], [4, 33], [2, 16], [4, 50]]) {
    const other = await preview(playback, frameMs);
    assert.deepEqual(other.log, reference.log, `${playback}x, ${frameMs} ms frames: what it said`);
    assert.deepEqual(other.path, reference.path, `${playback}x, ${frameMs} ms frames: the path`);
  }
});

/* --- nothing is ever sent ------------------------------------------------- */

test("a preview never sends: a spy link, socket and driver see nothing", async () => {
  // Whatever the simulator might reach for by name, in the page's one global
  // scope, records instead of sending.
  const sent: unknown[] = [];
  const spy = { send: (frame: unknown) => sent.push(frame) };
  // The page's globals by name, which this test replaces and puts back.
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { link: g.link, driver: g.driver, WebSocket: g.WebSocket };
  g.link = spy;
  g.driver = new Proxy({}, { get: (_: object, name: string | symbol) => (...args: unknown[]) => sent.push({ driver: name, args }) });
  g.WebSocket = class { constructor(url: string) { sent.push({ socket: url }); } send(d: unknown) { sent.push(d); } };
  try {
    const target = new SimTarget({ bearings: BEARINGS, room: "course" });
    target.hold(protocol.MOVE_FORWARD, 255);
    await run(target, 500);
    for (const { move } of MOTIONS) target.hold(move, 90);
    await run(target, 300);
    target.release();
    target.hold(protocol.ROTATE_CLOCKWISE, 255);
    const slept = target.sleep(50);
    await run(target, 100);
    await slept;
    target.stop();
    target.explore();
    // Driven from the Drive tab, as the Driver drives it.
    for (const move of [protocol.STOP, ...MOTIONS.map((m) => m.move), protocol.RESUME_AUTONOMOUS, 42]) {
      target.command(move, 200, protocol.MOVE_DURATION_MS);
      await run(target, 50);
    }
    target.reset();
    target.setRoom("corridor");
    await run(target, 2000);
  } finally {
    Object.assign(globalThis, saved);
  }
  assert.deepEqual(sent, []);
});

test("in the page, a preview sends nothing over the real, open Link", async () => {
  const page = loadPage();
  const ws = connectOpen(page);
  const rover = telemetry();
  ws.serverMsg(rover);
  assert.equal(page.evalIn("link.state"), "up");
  assert.equal(page.evalIn("typeof targets === 'object' && targets.simulator.kind"), "simulator");
  page.evalIn(`
    globalThis.__simulator = targets.simulator;
    __simulator.hold(MOVE_FORWARD, 200);
    __simulator.pump(100);
    __simulator.hold(PIVOT_RIGHT_FORWARD, 120);
    __simulator.pump(100);
    __simulator.release();
    __simulator.stop();
    __simulator.explore();
    __simulator.command(MOVE_FORWARD, 200, MOVE_DURATION_MS);
    __simulator.pump(100);
    __simulator.command(STOP, 0, MOVE_DURATION_MS);
    __simulator.command(RESUME_AUTONOMOUS, 0, MOVE_DURATION_MS);
    __simulator.reset();
  `);
  let frames = 0;
  page.evalIn("__simulator").onTelemetry(() => frames++);
  // The page's own clock is the harness's, so the preview's turns of the
  // event loop come as it advances.
  await pageFrames(page, 1600, page.evalIn("__simulator"));
  assert.ok(frames > 0, "the preview published telemetry of its own");
  assert.deepEqual(ws.sent, [], "not one frame");
  assert.deepEqual(page.errors, []);
  // Its telemetry never reaches the readouts or the scan fan, which show the
  // rover's frame.
  assert.equal(page.$("mode").textContent, rover.mode, "the rover's mode, not the preview's MANUAL");
  const readings = all(page.$("scan")).filter((n) => n.getAttribute("class") === "reading").map((n) => n.textContent);
  assert.deepEqual(readings, BEARINGS.map((b) => `${rover[b.key]}cm`), "the rover's distances on the fan");
});

// The view's own loop, in a page whose display is throttled to two frames a
// second while its timers run on time: the Claude desktop browser pane out
// of view does exactly this. The Driver re-commands the real rover on
// timers, so the real rover drives on; pumped from animation frames, the
// preview took each half-second frame for a stalled page, let every command
// run out, and stood still.
test("in the page, a throttled display does not stall the preview", async () => {
  const page = loadPage({ frames: true, frameMs: 500 });
  const sim = page.evalIn("targets.simulator");
  page.evalIn("targets.simulator.setRoom('corridor')");
  const from = { ...sim.state.pose };
  sim.hold(protocol.MOVE_FORWARD, 128);
  await pageFrames(page, 3000);
  const moved = Math.hypot(sim.state.pose.x - from.x, sim.state.pose.y - from.y);
  // One command lasts MOVE_DURATION_MS: a preview that let it run out
  // covers about that much ground, not three seconds' worth.
  const oneCommand = (SIM_WHEEL_MAX_MPS * 128) / protocol.SPEED_MAX * (protocol.MOVE_DURATION_MS / 1000);
  assert.ok(sim.state.moving, "still driving after 3 s of held move");
  assert.ok(moved > 3 * oneCommand, `drove ${moved.toFixed(2)} m, more than three commands' worth (${(3 * oneCommand).toFixed(2)} m)`);
  assert.deepEqual(page.errors, []);
});

/* --- the view, in the page ------------------------------------------------ */

// The page, with the map given a screen transform, since nothing here lays it
// out: a pixel is a centimetre, y down the screen as on a screen. A world
// point (x, y) m is under the pointer at (100 x, -100 y). On the Program tab
// and the simulator target, where the view pane shows the view at the
// operator's speed, unless stored says otherwise.
function pageWithView(options: PageOptions = {}) {
  const page = loadPage({ ...options, stored: { "rover.target": "simulator", "rover.tab": "tabProgram", ...options.stored } });
  page.evalIn(`globalThis.DOMPoint = class {
    constructor(x, y) { this.x = x; this.y = y; }
    matrixTransform() { return { x: this.x, y: this.y }; }
  };`);
  const nodes = () => all(page.$("simSlot"));
  const byClass = (name: string): Node_[] => nodes().filter((n) => (n.getAttribute("class") || "").split(" ").includes(name));
  const one = (name: string): Node_ => found(byClass(name)[0], `the view has no ${name}`);
  const button = (text: string): Node_ => found(nodes().find((n) => n.tagName === "BUTTON" && n.textContent === text), `the view has no ${text} button`);
  one("sim-map").getScreenCTM = () => ({ inverse: () => ({}) });
  // The playback speed's one list, at every width: a choice from it.
  const play = (rate: number) => {
    const list = one("sim-speed-pick");
    list.value = String(rate);
    page.fire(list, "change");
  };
  return { page, sim: page.evalIn("targets.simulator"), byClass, one, button, play };
}

test("the view: a tap on the rover leaves a preview running; a drag places it", async () => {
  const { page, sim, byClass, one } = pageWithView();
  assert.equal(one("sim-map").getAttribute("role"), "group", "a group, so the rover in it is still a button");
  const rover = one("sim-rover");
  assert.equal(rover.getAttribute("role"), "button");
  const lost: string[] = [];
  sim.onLost((reason: string) => lost.push(reason));
  sim.hold(protocol.MOVE_FORWARD, 128);
  await pageFrames(page, 600, sim);
  const trail = sim.state.trail.length;
  assert.ok(trail > 5 && sim.state.moving, "a preview under way");

  const pose = sim.state.pose;
  const at = (dx: number, dy: number) => ({ clientX: pose.x * 100 + dx, clientY: -pose.y * 100 + dy });
  const press = { button: 0, ctrlKey: false, pointerId: 3, target: one("sim-plate") };
  // A tap jitters a pixel or two: no placement, so no reset.
  page.fire(rover, "pointerdown", { ...press, ...at(0, 0) });
  page.fire(rover, "pointermove", { ...press, ...at(2, 1) });
  page.fire(rover, "pointermove", { ...press, ...at(-1, 2) });
  page.fire(rover, "pointerup", { ...press, ...at(2, 1) });
  assert.deepEqual(lost, [], "a tap is not a placement");
  assert.equal(sim.state.trail.length, trail, "the trail is kept");
  assert.equal(sim.state.moving, true, "the preview runs on");

  // Only a primary press drags, as on the drive controls: a right or a
  // ctrl drag well past the slop places nothing.
  for (const other of [{ button: 2 }, { ctrlKey: true }]) {
    page.fire(rover, "pointerdown", { ...press, ...other, ...at(0, 0) });
    page.fire(rover, "pointermove", { ...press, ...other, ...at(30, 0) });
    page.fire(rover, "pointerup", { ...press, ...other, ...at(30, 0) });
  }
  assert.deepEqual(lost, [], "a right or ctrl drag is not a placement");
  assert.equal(sim.state.moving, true, "the preview runs on");

  // A drag past the slop places the rover where it is dropped: a reset.
  page.fire(rover, "pointerdown", { ...press, ...at(0, 0) });
  page.fire(rover, "pointermove", { ...press, ...at(30, 0) });
  page.fire(rover, "pointermove", { ...press, ...at(30, 0) }); // nowhere new: no second reset
  page.fire(rover, "pointerup", { ...press, ...at(30, 0) });
  assert.deepEqual(lost, [SimTarget.LOST.placed]);
  near(sim.state.pose.x, pose.x + 0.3, 1e-9, "dropped 30 cm to the right");
  assert.equal(sim.state.moving, false);
  assert.deepEqual(page.errors, []);
});

test("the view: the turn handle turns the rover where it stands, and a turned rover is not at its start", async () => {
  const { page, sim, byClass, one } = pageWithView();
  sim.setRoom("box");
  assert.ok(sim.place({ x: 1, y: 1, heading: 0 }));
  const lost: string[] = [];
  sim.onLost((reason: string) => lost.push(reason));

  // The handle, ahead of the nose, dragged round to straight up the screen.
  // Its grip is the one set ahead of the centre; the body has one too.
  const handle = byClass("sim-grip").find((n) => Number(n.getAttribute("cx")) > 0);
  const press = { button: 0, ctrlKey: false, pointerId: 4, target: handle };
  const rover = one("sim-rover");
  page.fire(rover, "pointerdown", { ...press, clientX: 130, clientY: -100 });
  page.fire(rover, "pointermove", { ...press, clientX: 100, clientY: -150 });
  page.fire(rover, "pointerup", { ...press, clientX: 100, clientY: -150 });
  assert.deepEqual(lost, [SimTarget.LOST.placed], "a turn is a placement");
  const { pose } = sim.state;
  near(pose.heading, Math.PI / 2, 1e-9, "facing up");
  near(Math.hypot(pose.x - 1, pose.y - 1), 0, 1e-9, "where it stood");
  assert.equal(sim.state.atStart, true, "placed there, so that is its start");

  // Turned on the spot by a preview, it stands where it started, facing
  // elsewhere: the next preview goes on from here.
  sim.hold(protocol.ROTATE_CLOCKWISE, 128);
  await pageFrames(page, 300, sim);
  sim.release();
  await pageFrames(page, 600, sim);
  const turned = sim.state;
  assert.ok(!turned.moving && Math.abs(RoverSim.wrap(turned.pose.heading - Math.PI / 2)) > 0.1, `turned ${turned.pose.heading}`);
  near(Math.hypot(turned.pose.x - 1, turned.pose.y - 1), 0, 1e-6, "on the spot");
  assert.equal(turned.atStart, false, "facing elsewhere is not at the start");
  sim.reset();
  assert.equal(sim.state.atStart, true, "reset");
  assert.deepEqual(page.errors, []);
});

test("the view: a bearing to the rover's left reads, and is drawn, on its left", async () => {
  const { page, sim, byClass, play, one } = pageWithView();
  // Facing along the top wall of the 2 x 2 m box, 30 cm from it: near on
  // the left, far on the right.
  sim.setRoom("box");
  assert.ok(sim.place({ x: 1, y: 1.7, heading: 0 }));
  await pageFrames(page, 20, sim);
  const frame = sim.telemetry().data;
  const readings = BEARINGS.map((b) => frame[b.key]);
  assert.deepEqual([...readings].sort((a, b) => a - b), readings, `nearest on the left, left to right: ${readings}`);
  near(frame.distanceLeft, (0.3 / Math.sin(radians(70))) * 100, 0.1, "distanceLeft: the top wall, 70 degrees left");

  play(1); // anything that draws
  const rays = all(one("sim-rays")).filter((n) => n.tagName === "LINE");
  const end = (ray: Node_) => ["x1", "y1", "x2", "y2"].map((name) => Number(ray.getAttribute(name)));
  const [, leftFromY, , leftToY] = end(rays[0]);
  const [, rightFromY, , rightToY] = end(rays[rays.length - 1]);
  near(leftToY, 200, 0.1, "the left ray ends on the top wall, the rover's left");
  assert.ok(leftToY > leftFromY && rightToY < rightFromY, `left ray up the map, right ray down: ${end(rays[0])} ${end(rays[rays.length - 1])}`);
  // Each ray names its zone as the scan's wedge does, and a near one is
  // drawn heavy, its key too: green and amber share a lightness.
  const zone = (cm: number) => (cm >= protocol.FAR_CM ? "none" : cm <= protocol.STOP_CM ? "stop" : cm <= protocol.GO_CM ? "warn" : "clear");
  assert.deepEqual(rays.map((ray) => ray.getAttribute("data-zone")), readings.map(zone), `zones for ${readings}`);
  assert.equal(rays[0].getAttribute("data-zone"), "warn", "the top wall, 32 cm away, is closing in");
  const css = stylesheet("sim.css");
  const heavy = (selector: string) => (cssRules(css).find((r) => r.selector === selector) ?? { body: "" }).body;
  assert.match(heavy('.sim-rays line:is([data-zone="warn"], [data-zone="stop"])'), /stroke-width:\s*3;/, "a near ray heavier than the 1.5 of a clear one");
  assert.match(heavy(".sim-swatch.ray:is(.stop, .warn)"), /border-top-width:\s*4px;/, "its key heavier than the 2 px of a clear one");
  // A clear ray fades as it ages, in --ok-body (a yellower green where the
  // floor is blue, or the faded green is teal: looks.test.ts), its key too.
  const clear = rays.filter((ray) => ray.getAttribute("data-zone") === "clear");
  assert.ok(clear.length > 0, "a clear ray drawn");
  assert.ok(clear.every((ray) => ray.getAttribute("stroke") === "var(--ok-body)"), `clear rays in --ok-body: ${clear.map((ray) => ray.getAttribute("stroke"))}`);
  assert.match(heavy(".sim-swatch.ray.clear"), /border-color:\s*var\(--ok-body\)/, "its key in --ok-body");
  assert.deepEqual(page.errors, []);
});

test("the view: paused, Pause is pressed and no playback speed is", () => {
  const { page, sim, byClass, play, one } = pageWithView();
  const pause = one("sim-pause");
  const list = one("sim-speed-pick");
  assert.equal(list.tagName, "SELECT");
  assert.deepEqual(list.children.map((o) => o.getAttribute("value")), SimTarget.PLAYBACKS.map(String));
  play(2);
  assert.equal(sim.playback, 2);
  assert.equal(list.value, "2");
  assert.equal(pause.getAttribute("aria-pressed"), "false");
  page.fire(pause, "click");
  assert.equal(sim.paused, true);
  // Paused, it shows no speed: any choice is a change, and plays, the
  // speed it was at included.
  assert.equal(list.value, "", "no speed shown while paused");
  assert.equal(pause.getAttribute("aria-pressed"), "true");
  play(2);
  assert.equal(sim.paused, false, "the speed it was at plays again");
  page.fire(pause, "click");
  play(4);
  assert.equal(sim.paused, false, "a speed plays");
  assert.equal(sim.playback, 4);
  assert.equal(list.value, "4");
  assert.equal(pause.getAttribute("aria-pressed"), "false");
  assert.deepEqual(page.errors, []);
});

// One row on every layout, never two, and the same row on both tabs: the
// playback speed as one list at every width (buttons on a wide view and a
// list on a narrow one were two looks for one choice), pause, reset, what
// the rover is doing, and the settings at the far end. The room's list is
// in the settings, on every width: on the bar it was the first control
// beside the Drive tab and gone beside the Program tab's narrower pane, so
// a tab switch changed the bar (the critic's round 3). The owner asked for
// the room to be bigger: no row of the bar ever wraps into it. Each list
// wears the panel's caret, not the browser's arrow.
test("the view: one row of controls, the same on both tabs, one speed list, and the room's list in the settings", () => {
  const { page, sim, byClass, one } = pageWithView();
  const bar = one("sim-bar");
  const kinds = bar.children.map((n) => (n.getAttribute("class") || "").split(" ").filter((c) => c !== "sim-tool")[0]);
  assert.deepEqual(kinds, ["sim-pick", "sim-pause", "sim-reset", "sim-status", "sim-settings"], "the bar, in order");
  assert.equal(bar.children[0].children[0].getAttribute("class"), "sim-speed-pick", "the speed's list first");
  assert.equal(byClass("sim-speed").length, 0, "no buttons for the speed");
  const rooms = byClass("sim-room");
  assert.equal(rooms.length, 1, "one room list");
  assert.ok(all(page.$("simMore")).includes(rooms[0]) && !all(bar).includes(rooms[0]), "in the settings, not on the bar");
  rooms[0].value = "corridor";
  page.fire(rooms[0], "change");
  assert.equal(sim.roomKey, "corridor", "it picks the room");
  page.fire(found(byClass("sim-tool").find((b) => (b.getAttribute("title") || "").startsWith("Reset")), "no Reset tool"), "click");
  assert.equal(rooms[0].value, "corridor", "and shows it");
  for (const list of [rooms[0], one("sim-speed-pick")]) {
    const wrap = found(list.parentNode, "a list with no wrap");
    assert.equal(wrap.getAttribute("class"), "sim-pick", "each list in a wrap");
    assert.ok(wrap.children.some((n) => n.getAttribute("class") === "sim-caret" && n.getAttribute("aria-hidden") === "true"), "with the panel's caret");
  }

  const css = stylesheet("sim.css");
  const rule = (rules: CssRule[], selector: string) => (rules.find((r) => r.selector === selector) ?? { body: "" }).body;
  assert.ok(!/flex-wrap:\s*wrap/.test(rule(cssRules(css), ".sim-bar")), "the bar never wraps");
  assert.match(rule(cssRules(css), ".sim-room,\n.sim-speed-pick"), /appearance:\s*none/, "no browser arrow");
  assert.match(rule(cssRules(css), ".sim-caret"), /pointer-events:\s*none/, "a press on the caret opens the list");
  // Nothing on the bar but the speed's list (and the clock and the times
  // of the preview's words, which a held playback has no use for) comes
  // or goes with the tab: what hides at a width hides on both tabs.
  const byTab = cssRules(css).filter((r) => /data-held/.test(r.selector) && /display:\s*none/.test(r.body)).map((r) => r.selector);
  assert.deepEqual(byTab, ['.sim[data-held="yes"] .sim-bar .sim-pick', '.sim[data-held="yes"] :is(.sim-clock, .sim-log-at)'], `what the Drive tab leaves out: ${byTab}`);
  assert.ok(!/\.sim-(room|pick|pause|reset|settings)\b/.test((outside(css, "@media").match(/@container sim \(max-width[\s\S]*?\n\}/g) || []).join("")), "no width hides a control");
  // The tools the panel's one control height, the top's, on every layout,
  // each reaching over the bar's edges to a full touch target's height.
  const tools = cssRules(css).filter((r) => /--sim-tool:/.test(r.body)).map((r) => found(r.body.match(/--sim-tool:\s*([^;]+);/), "no --sim-tool")[1]);
  assert.deepEqual(tools, ["var(--ctl)"], "the tools one height everywhere");
  const reach = rule(cssRules(css), ".sim-tool::before");
  assert.match(reach, /position:\s*absolute/, "a touch target over the tool");
  assert.match(reach, /inset:\s*calc\(\(var\(--sim-tool\) - var\(--tap\)\) \/ 2\) 0;/, "as tall as a full touch target");
  assert.match(rule(cssRules(css), ".sim-tool"), /position:\s*relative/, "hung from its tool");
  const settings = found(cssRules(css).find((r) => r.selector === ".sim-more" && /position:\s*absolute/.test(r.body)), "no .sim-more rule");
  assert.match(settings.body, /top:\s*calc\([^;]*var\(--sim-tool\)/, "the settings open below the bar's one row");
  // Held at 1x (the Drive tab), the list leaves the bar, and the settings
  // say why: a list of one speed is no choice, and greyed-out speeds read
  // as broken.
  assert.match(rule(cssRules(css), '.sim[data-held="yes"] .sim-bar .sim-pick'), /display:\s*none/, "held: no list on the bar");
  page.evalIn('simView.holdPlayback("Driven from the Drive tab, the simulator runs in real time.")');
  const why = one("sim-held");
  assert.equal(one("sim").dataset.held, "yes");
  assert.ok(!why.hidden && /real time/.test(why.textContent), `the settings say why: ${why.textContent}`);
  page.evalIn("simView.holdPlayback(null)");
  assert.ok(why.hidden && one("sim").dataset.held === "no", "let go: the list back, the line gone");
  // The page's own reason says it in a line that fits a 340 px popover,
  // the rest in its title: "Driven from the Drive tab, the simulator runs
  // in real ti…" (the reviews' laptops 4, tablets 5).
  const held = (fs.readFileSync(path.join(PANEL_ROOT, "src", "app.ts"), "utf8").match(/simView\.holdPlayback\(driving\s*\?\s*"([^"]+)"/) || [])[1] || "";
  assert.ok(held.split(":")[0] === "Held at 1× on the Drive tab" && /real time/.test(held), `the line short, the reason in the title: ${held}`);
  assert.deepEqual(page.errors, []);
});

// What the view says is in the bar's one row, beside the controls: the
// wheels, the move and how fast, the latest word and, on the Program tab,
// the clock, titled Sim time. Never over the floor, and never in rows of
// their own that take the room's height: the owner asked twice for the
// room to be bigger, and a line above the floor and another below it,
// with the bar, took half the pane at 568 x 320 (the critic's rounds 1
// and 2). A metre is drawn in the floor's corner, under the rover; in
// the bar it read as a divider (round 3). The key to the colours, and
// that the preview is idealised, are in the settings alone, a line each,
// what they mean in their titles.
test("the view: the motion and the clock in the bar's one row, a metre in the room's corner, and the key in the settings", () => {
  const { page, byClass, one } = pageWithView();
  const is = (node: unknown, other: unknown, what: string) => assert.ok(node === other, what);
  const bar = one("sim-bar");
  const status = one("sim-status");
  is(status && status.parentNode, bar, "what the rover is doing, in the bar");
  for (const name of ["sim-inset", "sim-move", "sim-twist", "sim-log", "sim-clock"]) {
    is(byClass(name)[0].parentNode, status, `${name} on the bar's one line`);
  }
  assert.deepEqual(one("sim-twist").children.map((n) => n.getAttribute("class")), ["sim-word", "sim-turn", "sim-pace", "sim-pct"], "how fast, in parts, the share of full speed the first to go");
  assert.equal(byClass("sim-badge").length, 0, "no tag on the bar");
  assert.match(one("sim-clock").getAttribute("title") ?? "", /^Sim time/, "the clock says what it counts");
  assert.equal(one("sim").children.length, 3, "the view: the bar, the stage, the settings");
  const stage = one("sim-stage");
  assert.deepEqual(stage.children.map((n) => n.getAttribute("class")), ["sim-map"], "the stage holds the room and nothing over it");
  // The metre: in the room's own drawing, over the floor, under the rover.
  const scale = one("sim-scale");
  const world = found(scale.parentNode, "the metre is in no drawing");
  assert.ok(all(one("sim-map")).includes(scale), "the metre in the room's drawing");
  const order = world.children.map((n) => n.getAttribute("class"));
  assert.ok(order.indexOf("sim-scale") === 1 && order.indexOf("sim-rover") > 1, `over the floor, under the rover: ${order}`);
  assert.equal(scale.getAttribute("aria-hidden"), "true");
  const line = found(scale.children.find((n) => n.tagName === "PATH"), "the metre has no line");
  const across = (line.getAttribute("d") ?? "").match(/^M([\d.]+) .* H([\d.]+)/);
  assert.ok(across && Math.abs(Number(across[2]) - Number(across[1]) - 100) < 0.2, `a metre long, in cm: ${line.getAttribute("d")}`);
  assert.equal(found(scale.children.find((n) => n.tagName === "TEXT"), "the metre has no text").textContent, "1 m");
  const keys = byClass("sim-key");
  assert.equal(keys.length, 1, "one key");
  assert.ok(all(page.$("simMore")).includes(keys[0]), "in the settings");
  const panel = page.$("simMore");
  const about = all(panel).filter((n) => (n.getAttribute("class") || "").split(" ").includes("sim-about"));
  assert.ok(about.some((n) => /^Idealised preview/.test(n.textContent) && /never slip/.test(n.getAttribute("title") ?? "")), "idealised: a line, the detail in its title");
  assert.ok(about.every((n) => n.textContent.length <= 120), `no paragraphs: ${about.map((n) => n.textContent.length)}`);
  // No wheel drag: no row of the wheel table needs a released wheel, so
  // its slider changed nothing, said so in its title, and stayed (the
  // reviews' laptops 4, tablets 5). The calibration is sim.ts's.
  assert.ok(!all(panel).some((n) => n.tagName === "INPUT" && n.getAttribute("type") === "range"), "no slider that changes nothing");
  assert.ok(!/drag/i.test(all(panel).map((n) => n.textContent || "").join(" ")) && !/drag/.test(one("sim-settings").getAttribute("title") ?? ""), "nor a word of it");
  assert.equal(typeof page.evalIn("targets.simulator.releasedDrag"), "number", "the calibration kept in the simulator");
  const css = stylesheet("sim.css");
  const rule = (selector: string) => cssRules(outside(css, "@container")).filter((r) => r.selector === selector).map((r) => r.body).join("");
  assert.match(rule(".sim-about"), /white-space:\s*nowrap/, "the settings' words a line each");
  assert.match(rule(".sim-key-row"), /white-space:\s*nowrap/, "the key's rows a line each");
  assert.match(rule(".sim-status"), /white-space:\s*nowrap/, "one line");
  assert.match(rule(".sim-status"), /min-width:\s*0/, "giving way in the bar, never pushing the settings off it");
  for (const selector of [".sim-status", ".sim-twist", ".sim-move", ".sim-clock"]) {
    assert.doesNotMatch(rule(selector), /position:\s*absolute/, `${selector} in the row, not over the room`);
  }
  // How fast gives way a whole part at a time, the share of full speed
  // first, then the travel, the turn last (simview.ts): never cut to
  // "0...".
  const twist = rule(".sim-twist");
  assert.match(twist, /flex-wrap:\s*wrap/, "a part that does not fit wraps out of sight");
  assert.match(twist, /overflow:\s*hidden/);
  assert.match(twist, /height:\s*16px/, "one line tall");
  assert.match(twist, /flex:\s*0 1000 auto/, "giving way before the move");
  const unfit = cssRules(css).filter((r) => /\.sim-twist\[data-fit="no"\]/.test(r.selector));
  assert.ok(unfit.some((r) => /display:\s*none/.test(r.body)), "where even its first part would be cut, none of it shows");
  // As the bar narrows its line keeps the move, whole: no width hides it,
  // and it is never cut short, "Strafe rig…" or a lone "B" (the review's
  // phones 2): where it does not fit, how fast and the clock go first, and
  // then it goes with how fast (data-fit, simview.ts).
  const hidesMove = cssRules(css).filter((r) => /\.sim-move\b/.test(r.selector) && /display:\s*none/.test(r.body));
  assert.deepEqual(hidesMove.map((r) => r.selector), ['.sim-move[data-fit="no"],\n.sim-clock[data-fit="no"]', ".sim-status > .sim-move,\n  .sim-status > .sim-twist"], "the move hidden only where measured not to fit, or with no room for any");
  assert.match(css, /@container simstatus \(max-width: 69\.98px\) \{\s*\.sim-status > \.sim-move,\s*\.sim-status > \.sim-twist \{ display: none; \}/, "under 70 px of room, none");
  assert.doesNotMatch(rule(".sim-move"), /ellipsis/, "never cut short");
  // The clock with its caption, or not at all: a bare "4.8 s" after "50%"
  // read as how long the move lasts (the reviews' laptops 3, tablets 4).
  assert.ok(!cssRules(css).some((r) => /\.sim-clock \.label/.test(r.selector) && /display:\s*none/.test(r.body)), "no width takes the clock's caption alone");
  const { PAD }: { PAD: Record<string, number> } = page.evalIn("({ PAD: SimView.PAD })");
  assert.ok(Object.values(PAD).every((pad) => pad >= 2 && pad <= 4), `the room's margin its walls' stroke and no more: ${JSON.stringify(PAD)}`);
  assert.deepEqual(page.errors, []);
});

// The view fills its slot, the view pane, on every layout and beside either
// tab: the pane's size is the shell grid's (panel.css). Beside the Drive
// tab that is never the room's, so a room picked moves no stick; beside the
// Program tab, where no stick is, the shell takes the room's shape
// (--room-aspect, from SimView's layout) so the pane is as tall as the room
// needs at its width, not a band that letterboxes it (the critic's round
// 2). The room is fitted inside the stage it is given, SimView.PAD kept
// clear around it.
test("the view: it fills its slot on every layout, and each room fits whatever stage it is given", () => {
  const { page, byClass, one } = pageWithView();
  const slot = page.$("simSlot");
  const shell = found(found(slot.parentNode, "the slot has no parent").parentNode, "the slot has no grandparent");
  for (const name of ["--room-aspect", "--room-pad-x", "--room-pad-y"]) {
    assert.equal(slot.style.getPropertyValue(name), "", `${name} not on the slot`);
  }
  assert.equal(shell.getAttribute("class"), "shell", "the slot's view in the shell");
  const shape = () => page.evalIn("(targets.simulator.room.width / targets.simulator.room.height).toFixed(4)");
  assert.equal(shell.style.getPropertyValue("--room-aspect"), shape(), "the room's shape on the shell, the layout");
  for (const name of ["--room-pad-x", "--room-pad-y"]) assert.equal(shell.style.getPropertyValue(name), "", `${name} set on nothing`);
  const css = stylesheet("sim.css");
  assert.ok(!/--room-/.test(css + stylesheet("program.css")), "read by neither sim.css nor program.css");
  const panelRules = cssRules(stylesheet("panel.css")).filter((r) => /--room-/.test(r.body));
  assert.deepEqual(panelRules.map((r) => `${r.selector} { ${r.body.trim()} }`), ['body[data-target="simulator"] .shell { --va: var(--room-aspect, 1.3333);\n  --vcw: 24px;\n  --vch: 55px; }'], "panel.css reads it once, as the view's aspect on the simulator target");
  // What the card adds round the room: its edge (2), the view's padding
  // (16) and the walls' margin (SimView.PAD) across; and down, the view's
  // padding over the bar (3, its controls 4 px under the card's edge as
  // the Program tab's toolbar's beside it are) and under the room (8), the
  // bar's one row (32) and the gap under it (4).
  const { PAD: pad } = page.evalIn("({ PAD: SimView.PAD })");
  assert.equal(2 + 16 + pad.left + pad.right, 24, "--vcw: what the card adds across");
  assert.equal(2 + 3 + 8 + 32 + 4 + pad.top + pad.bottom, 55, "--vch: what it adds down");
  assert.match(cssRules(outside(stylesheet("sim.css"), "@media")).filter((r) => r.selector === ".sim").map((r) => r.body).join(""), /padding:\s*3px var\(--s-2\) var\(--s-2\);/, "the view's padding: 3 px over the bar, 8 round the room");
  assert.equal(blockRules(css, "@media (min-width: 960px) and (min-height: 521px) {"), null, "no layout of its own: one view on every layout");
  const rule = (selector: string) => cssRules(outside(css, "@media")).filter((r) => r.selector === selector).map((r) => r.body).join("");
  const view = rule(".sim");
  assert.match(view, /container:\s*sim \/ size/, "a size container, so its height queries apply wherever the pane is short");
  assert.match(view, /width:\s*100%/, "the slot's width");
  assert.match(view, /height:\s*100%/, "and its height");
  assert.match(view, /position:\s*relative/, "the settings' containing block");
  assert.match(rule(".sim-stage"), /flex:\s*1 1 auto/, "the stage takes what the bar and the status leave");

  const stage = one("sim-stage");
  const map = one("sim-map");
  const room = one("sim-room");
  const { PAD, CM } = page.evalIn("({ PAD: SimView.PAD, CM: SimView.CM })");
  for (const [w, h] of [[400, 300], [720, 260], [300, 520]]) {
    stage._clientWidth = w;
    stage._clientHeight = h;
    for (const key of Object.keys(page.evalIn("Room.PRESETS"))) {
      room.value = key;
      page.fire(room, "change");
      page.resized();
      const [left = 0, top = 0, vw = 1] = found(map.getAttribute("viewBox"), "the map has no viewBox").split(" ").map(Number);
      const { width, height } = page.evalIn("targets.simulator.room");
      // The floor spans 0 to width across and -height to 0 down, in cm.
      const px = w / vw;
      const edges: Record<string, number> = { left: -left * px, right: w - (width * CM - left) * px, top: (-height * CM - top) * px, bottom: h - -top * px };
      const at = `${key} in ${w} x ${h}: ${JSON.stringify(edges)}`;
      for (const side of ["left", "right", "top", "bottom"]) assert.ok(edges[side]! >= PAD[side]! - 0.5, `${at}: PAD clear on the ${side}`);
      const tight = (a: string, b: string) => Math.abs(edges[a]! - PAD[a]!) < 1 && Math.abs(edges[b]! - PAD[b]!) < 1;
      assert.ok(tight("left", "right") || tight("top", "bottom"), `${at}: as large as fits`);
      assert.equal(shell.style.getPropertyValue("--room-aspect"), shape(), `${key}: its shape on the shell`);
    }
  }
  assert.deepEqual(page.errors, []);
});

test("the view: its settings open from their button, and Escape or a press outside folds them away", () => {
  // On its tab: hidden, nothing can take the focus.
  const { page, byClass, one } = pageWithView({ stored: { "rover.tab": "tabProgram" } });
  const more = byClass("sim-tool").find((b) => b.getAttribute("aria-controls") === "simMore");
  const panel = page.$("simMore");
  const press = (target: Node_) => {
    page.fire(target, "pointerdown");
    page.fire(target, "click");
  };
  assert.ok(more, "the settings button names its panel");
  assert.ok(panel.hidden && more.getAttribute("aria-expanded") === "false", "folded at first");
  assert.equal(more.getAttribute("aria-haspopup"), null, "settings, not a menu");
  press(more);
  assert.ok(!panel.hidden && more.getAttribute("aria-expanded") === "true", "open");
  assert.notEqual(page.doc.activeElement, panel.querySelectorAll("button")[0], "not a menu: the focus stays put");
  page.fire(panel.querySelectorAll("button")[0], "pointerdown");
  assert.ok(!panel.hidden, "a press inside: still open");
  // Not a menu: its keys are its controls' own. The room's list moves
  // with the arrows, Home and End, and Tab moves on inside it.
  const [list] = panel.querySelectorAll("select");
  for (const key of ["ArrowUp", "ArrowDown", "Home", "End", "Tab"]) {
    assert.equal(page.fire(list, "keydown", { key }).defaultPrevented, false, `${key} is the list's`);
  }
  assert.ok(!panel.hidden, "and none of them folds it");
  page.fire(panel, "keydown", { key: "Escape" });
  assert.ok(panel.hidden && page.doc.activeElement === more, "Escape folds them, back on the button");
  press(more);
  page.fire(more, "keydown", { key: "Escape" });
  assert.ok(panel.hidden, "Escape on the button too");
  press(more);
  press(more);
  assert.ok(panel.hidden, "its button folds them again");
  press(more);
  page.fire(page.$("programRun"), "pointerdown");
  assert.ok(panel.hidden && more.getAttribute("aria-expanded") === "false", "a press outside folds them");
  // A press on the block editor too, which Blockly keeps from going any
  // further.
  press(more);
  page.$("programWorkspace").addEventListener("pointerdown", (event) => event.stopPropagation!());
  page.fire(page.$("programWorkspace"), "pointerdown");
  assert.ok(panel.hidden, "a press Blockly stops still folds them");
  assert.deepEqual(page.errors, []);
});

test("the view: one mark per bump, gone with the trail; and where the next preview starts", async () => {
  const { page, sim, byClass, button, play, one } = pageWithView();
  const twist = () => one("sim-twist").children.map((n) => n.textContent).filter(Boolean).join(" · ");
  // Where the next preview starts, in the move's title (the bar had no
  // room for it: the review's phones 2).
  const goesOn = () => /next preview begins/.test(one("sim-move").getAttribute("title") ?? "");
  sim.hold(protocol.MOVE_BACKWARD, 255); // into the wall behind the start
  await pageFrames(page, 2000, sim);
  sim.release();
  play(1); // anything that draws
  assert.equal(sim.state.bumps.length, 1);
  assert.equal(byClass("sim-bump").length, 1, "one mark drawn");
  const caption = one("sim-log");
  assert.equal(caption.dataset.tone, "bump", "the caption is in the bump's colour");
  assert.ok(goesOn() && twist() === "", "stopped away from its start");
  const listening = sim.onTelemetry(() => {}); // as a running program is
  play(1);
  assert.ok(!goesOn(), "mid-run, a wait is only a stop");
  assert.equal(one("sim-move").textContent, "Stopped");
  listening();
  play(1);
  assert.ok(goesOn());
  page.fire(button("Clear trail"), "click");
  assert.equal(byClass("sim-bump").length, 0, "removed, not hidden");
  page.fire(found(byClass("sim-tool").find((b) => (b.getAttribute("title") || "").startsWith("Reset")), "no Reset tool"), "click");
  play(1);
  assert.ok(!goesOn() && twist() === "", "back at its start");
  sim.explore(); // said, but not a bump
  play(1);
  assert.equal(caption.dataset.tone, "", `in plain colour: ${one("sim-log-text").textContent}`);
  assert.deepEqual(page.errors, []);
});

test("the view's frames: none while hidden or idle out of sight, and no jump after", async () => {
  const { page, sim } = pageWithView({ frames: true, stored: { "rover.target": "rover", "rover.tab": "tabDrive" } });
  const pumps: number[] = [];
  const pump = sim.pump.bind(sim);
  sim.pump = (ms: number) => {
    pumps.push(ms);
    return pump(ms);
  };
  // The rover the target, so the view pane shows its scan, and nothing on
  // the simulator: after one frame to look, the view rests.
  await pageFrames(page, 1000);
  assert.deepEqual(pumps, [], "idle and out of sight");

  // A program holding a motion wakes it, timing afresh, and it runs on
  // undrawn.
  sim.hold(protocol.MOVE_FORWARD, 100);
  await pageFrames(page, 480);
  assert.ok(pumps.length >= 25, `${pumps.length} frames`);
  assert.ok(pumps.every((ms) => ms === 16), `no jump: ${pumps}`);
  const before = sim.state.now;
  assert.ok(before >= 300, `${before} ms simulated`);

  // A hidden page asks for no frames, and simulated time waits.
  page.doc.hidden = true;
  page.fire(page.doc, "visibilitychange");
  const hiddenAt = pumps.length;
  await pageFrames(page, 2000);
  assert.equal(pumps.length, hiddenAt, "no frames while hidden");
  assert.equal(sim.state.now, before, "simulated time waits");
  // Shown again, the first frame only times: none makes up the 2 s.
  page.doc.hidden = false;
  page.fire(page.doc, "visibilitychange");
  await pageFrames(page, 160);
  assert.ok(pumps.length > hiddenAt);
  assert.ok(pumps.slice(hiddenAt).every((ms) => ms === 16), `no jump: ${pumps.slice(hiddenAt)}`);

  // Let go, out of sight, it rests again...
  sim.release();
  await pageFrames(page, 100);
  const restedAt = pumps.length;
  await pageFrames(page, 1000);
  assert.equal(pumps.length, restedAt, "resting");
  // ...until the view is shown, the simulator the target, idle or not...
  page.fire(page.$("target").children[1], "click");
  page.resized();
  await pageFrames(page, 320);
  assert.ok(pumps.length >= restedAt + 15, "drawn while shown");
  // ...or a sleep is waiting on it.
  page.fire(page.$("target").children[0], "click");
  page.resized();
  await pageFrames(page, 100);
  const hiddenTab = pumps.length;
  await pageFrames(page, 500);
  assert.equal(pumps.length, hiddenTab, "out of sight and idle: resting");
  let slept = false;
  sim.sleep(300).then(() => {
    slept = true;
  });
  await pageFrames(page, 600);
  assert.equal(slept, true, "a sleep wakes it");
  assert.deepEqual(page.errors, []);
});

// A view too short for the room (a short phone's band over the editor)
// hides the room and shows the wheels and the motion: shown is the view's,
// not the room's, or a drive there drew nothing.
test("the view's frames: with the room hidden, the view still draws the motion", async () => {
  const { page, sim, byClass, one } = pageWithView({ frames: true });
  assert.ok(one("sim").resizeObserved, "the view's own box is watched, as well as the room's");
  page.fire(page.$("tabProgram"), "click");
  one("sim-map").hidden = true;
  one("sim-stage").hidden = true;
  page.resized();
  await pageFrames(page, 100);
  assert.equal(one("sim-move").textContent, "Stopped");
  sim.command(protocol.ROTATE_CLOCKWISE, 128, 400);
  await pageFrames(page, 160);
  assert.equal(one("sim-move").textContent, "Rotate clockwise", "drawn");
  assert.deepEqual(page.errors, []);
});

// The move by the name the Program tab's blocks give it, not the
// firmware's (MOVE_BACKWARD), and how fast in the parts that say
// something: a rotation's turn and no "0.00 m/s", a translation's travel
// and no "0°/s", a pivot's both. The turn first: where the bar is short
// the share of full speed goes first, then the travel (the critic's round
// 3: the turn, the one number that matters while rotating, was cut).
test("the view: the move by its name, and how fast in the parts that say something", async () => {
  const { page, sim, byClass, play, one } = pageWithView();
  const parts = () => one("sim-twist").children.map((n): [string | null, string] => [n.getAttribute("class"), n.textContent]).filter(([, text]) => text);
  const move = () => one("sim-move").textContent;
  const drive = async (code: number) => {
    sim.command(code, 128, 400);
    await pageFrames(page, 160, sim);
    play(1);
  };
  await drive(protocol.MOVE_FORWARD);
  assert.equal(move(), "Forward");
  assert.deepEqual(parts().map(([c]) => c), ["sim-pace", "sim-pct"], `forward: ${parts()}`);
  assert.match(parts()[0]![1], /^\d\.\d\d m\/s$/);
  await drive(protocol.ROTATE_CLOCKWISE);
  assert.equal(move(), "Rotate clockwise");
  assert.deepEqual(parts().map(([c]) => c), ["sim-turn", "sim-pct"], `a rotation: ${parts()}`);
  assert.match(parts()[0]![1], /^\d+°\/s$/, "its turn, unsigned: the name says which way");
  await drive(protocol.PIVOT_RIGHT_FORWARD);
  assert.equal(move(), "Pivot right, forward");
  assert.deepEqual(parts().map(([c]) => c), ["sim-turn", "sim-pace", "sim-pct"], `a pivot: ${parts()}`);
  assert.equal(one("sim-twist").dataset.fit, "yes", "a page that cannot measure shows it all");
  sim.command(protocol.STOP, 0, 400);
  await pageFrames(page, 600, sim);
  play(1);
  assert.equal(move(), "Stopped");
  sim.explore();
  play(1);
  assert.equal(move(), "Exploring");
  assert.deepEqual(parts(), [["sim-word", "not simulated"]]);
  const names: string[] = page.evalIn("MOTIONS.map((m) => m.label)");
  assert.ok(names.every((n) => !/_/.test(n)), "every name the blocks' words");
  assert.deepEqual(page.errors, []);
});

// The display sim.css gives el, as a browser's cascade would where each
// container named in sizes is that wide or tall: the rules outside every
// at-rule and those of each @container block whose one query holds, the
// most specific winning, and of those the last. As much selector as the
// bar's rules need: compounds of classes and attributes (a data-*
// attribute read from dataset, as the fake DOM keeps it), under
// descendant and child combinators. A selector with anything else
// (:empty, a sibling) is passed over, and so is every @media block.
function displayIn(css: string, el: Node_, sizes: Record<string, Record<string, number> | undefined>): string {
  const attr = (node: Node_, name: string) => (name.startsWith("data-") ? node.dataset[name.slice(5).replace(/-(\w)/g, (_: string, c: string) => c.toUpperCase())] : node.getAttribute(name) === null ? undefined : node.getAttribute(name));
  // The compound's specificity where node matches it, false where it does
  // not, null where it is more than this reads.
  const compound = (text: string, node: Node_ | null): number | false | null => {
    if (!/^(?:\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])+$/.test(text)) return null;
    if (!node || typeof node.getAttribute !== "function") return false;
    const classes = (node.getAttribute("class") || "").split(" ");
    let count = 0;
    for (const [, cls, name, value] of text.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      count++;
      if (cls && !classes.includes(cls)) return false;
      if (name && (value === undefined ? attr(node, name) === undefined : attr(node, name) !== value)) return false;
    }
    return count;
  };
  const specificity = (selector: string): number | false | null => {
    const parts = selector.split(/\s*(>)\s*|\s+/).filter(Boolean);
    let node: Node_ | null = el;
    let total = compound(parts.pop() ?? "", node);
    while (total && parts.length) {
      const child = parts[parts.length - 1] === ">" && parts.pop();
      const text = parts.pop() ?? "";
      let found: number | false | null = false;
      for (node = node ? node.parentNode : null; node && typeof node.getAttribute === "function" && found === false; node = child ? null : node.parentNode) {
        found = compound(text, node);
        if (found === null) return null;
        if (found !== false) break;
      }
      if (!found) return found === null ? null : false;
      total += found;
    }
    return total || null;
  };
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const holds: boolean[] = [];
  let best: { spec: number; value: string } | null = null;
  for (const m of text.matchAll(/@container\s+([\w-]+)\s+\((min|max)-(width|height):\s*([\d.]+)px\)\s*\{|@[^{]+\{|([^{}@]+)\{([^{}]*)\}|\}/g)) {
    if (m[1]) {
      const size = (sizes[m[1]] ?? {})[m[3]!];
      holds.push(size !== undefined && (m[2] === "max" ? size <= Number(m[4]) : size >= Number(m[4])));
    } else if (m[0].startsWith("@")) holds.push(false);
    else if (m[0] === "}") holds.pop();
    else if (holds.every(Boolean)) {
      const display = /(?:^|;)\s*display:\s*([^;]+);/.exec(m[6] ?? "");
      for (const selector of display ? (m[5] ?? "").split(",") : []) {
        const spec = specificity(selector.trim());
        if (spec && (!best || spec >= best.spec)) best = { spec, value: display![1]!.trim() };
      }
    }
  }
  return best ? best.value : "inline";
}

// Under about 70 px of status, neither the move nor how fast, whatever was
// measured: the container query hid the move, but .sim-twist's display:
// flex, as specific and later, won over it, and #fitTwist measured the
// hidden move as fitting, so through a preview at 640 x 360 (a 65 px
// status) the bar read "0.30 m/s" alone (the reviewers' round 3).
test("the view: at a 65 px status neither the move nor how fast shows, by the stylesheet and by #fitTwist", async () => {
  const { page, sim, byClass, play, one } = pageWithView();
  const css = stylesheet("sim.css");
  const [move, twist] = ["sim-move", "sim-twist"].map((name) => byClass(name)[0]);
  for (const n of [move, twist]) n.dataset.fit = "yes";
  const at = (width: number) => [move, twist].map((n) => displayIn(css, n, { simstatus: { width }, sim: { width: 300, height: 200 } }));
  assert.deepEqual(at(65), ["none", "none"], "at 65 px: neither");
  assert.deepEqual(at(69.98), ["none", "none"], "nor at the query's edge");
  assert.deepEqual(at(70), ["inline", "flex"], "from 70 px, both, as measured");
  twist.dataset.fit = "no";
  assert.deepEqual(at(200), ["inline", "none"], "how fast measured not to fit: gone");
  // #fitTwist: a move the stylesheet hides takes how fast with it, though
  // it measures as fitting.
  Object.defineProperty(move, "scrollWidth", { configurable: true, get: () => 0 });
  Object.defineProperty(move, "clientWidth", { configurable: true, get: () => 0 });
  page.evalIn(`globalThis.__style = getComputedStyle;
    globalThis.getComputedStyle = (el) => { const style = __style(el); return (el.getAttribute("class") || "").split(" ").includes("sim-move") ? Object.assign({}, style, { display: "none", getPropertyValue: style.getPropertyValue }) : style; };`);
  sim.command(protocol.MOVE_RIGHT, 128, 400);
  await pageFrames(page, 160, sim);
  play(1);
  assert.deepEqual([move.dataset.fit, twist.dataset.fit], ["yes", "no"], "the move hidden by the stylesheet: how fast hidden too");
  page.evalIn("globalThis.getComputedStyle = __style;");
  Object.defineProperty(move, "scrollWidth", { configurable: true, get: () => 72 });
  Object.defineProperty(move, "clientWidth", { configurable: true, get: () => 72 });
  sim.command(protocol.MOVE_FORWARD, 128, 400);
  await pageFrames(page, 160, sim);
  play(1);
  assert.deepEqual([move.dataset.fit, twist.dataset.fit], ["yes", "yes"], "room again: both");
  assert.deepEqual(page.errors, []);
});

// The move whole or not at all: where the bar cannot hold it, the clock
// goes first, then the move with how fast, never "Strafe rig…" or a lone
// "B" (the review's phones 2). Stopped where the next preview begins, the
// move's title says so: on the bar an 11 px note was cut to "a preview …".
test("the view: the move whole or not at all, and where a preview goes on in its title", async () => {
  const { page, sim, byClass, play, one } = pageWithView();
  const [move, twist, clock] = ["sim-move", "sim-twist", "sim-clock"].map((name) => byClass(name)[0]);
  let room = 200;
  Object.defineProperty(move, "scrollWidth", { configurable: true, get: () => 72 });
  Object.defineProperty(move, "clientWidth", { configurable: true, get: () => Math.min(72, room) });
  const drive = async (code: number) => {
    sim.command(code, 128, 400);
    await pageFrames(page, 160, sim);
    play(1);
  };
  await drive(protocol.MOVE_FORWARD);
  assert.deepEqual([move, twist, clock].map((n) => n.dataset.fit), ["yes", "yes", "yes"], "room for it all");
  room = 40;
  await drive(protocol.MOVE_BACKWARD);
  assert.deepEqual([move, twist, clock].map((n) => n.dataset.fit), ["no", "no", "no"], "no room: the move goes, with how fast and the clock");
  room = 200;
  await drive(protocol.MOVE_FORWARD);
  assert.equal(move.dataset.fit, "yes", "and comes back whole");
  sim.command(protocol.STOP, 0, 400);
  await pageFrames(page, 600, sim);
  play(1);
  assert.ok(!sim.state.atStart && /next preview begins/.test(move.getAttribute("title") ?? ""), `stopped away from its start: ${move.getAttribute("title")}`);
  assert.ok(!one("sim-word").textContent, "nothing more on the bar");
  sim.reset();
  play(1);
  assert.doesNotMatch(move.getAttribute("title") ?? "", /next preview/, "reset: back at its start");
  assert.deepEqual(page.errors, []);
});

// On the simulator target its scheme is its own, set by the toggle
// (panel.test.ts, "target: ..."); while the rover is the target it takes the
// rover's, so a switch to the simulator starts from it.
test("on the rover target the preview reports the rover's scheme, and sends the rover nothing", async () => {
  const { page, sim } = pageWithView({ stored: { "rover.target": "rover" } });
  const ws = connectOpen(page);
  assert.equal(sim.scheme, protocol.SCHEME_NORMAL, "NORMAL until the rover says");
  ws.serverMsg(telemetry({ mode: "MANUAL", scheme: protocol.SCHEME_ADVANCED }));
  assert.equal(sim.scheme, protocol.SCHEME_ADVANCED);
  await pageFrames(page, 600, sim);
  assert.equal(sim.telemetry().data.scheme, protocol.SCHEME_ADVANCED);
  assert.deepEqual(ws.sent, [], "not one frame");
  assert.deepEqual(page.errors, []);
});
