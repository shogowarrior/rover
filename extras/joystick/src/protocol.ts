/**
 * Most values the panel shares with the firmware: the wire protocol's move
 * codes, scheme names and mode names, the speed limits, the port, the
 * telemetry interval, the distances the scan fan is drawn at, the command
 * timing the firmware's deadman depends on, and a firmware update's names
 * and piece size. The rest are elsewhere: the sweep's bearings and their
 * telemetry keys (BEARINGS in scan.ts), the stick mapping and the move names
 * telemetry reports (mecanum.ts), and the simulator's own copies (sim.ts).
 * Last, the shapes of the frames and messages that go over the link.
 *
 * The wire format itself is in src/Protocol.h.
 */

// tools/check_protocol.py compares each `const NAME = <number>;` line in this
// file with its source in src/ and fails CI when one drifts, so keep that
// exact form.

// Move codes: the wire protocol. Source: src/MoveCodes.h. All twenty-one
// are here, the pivots (9 to 16) included, and check_protocol.py fails if
// one is missing.
export const STOP = 0;
export const MOVE_FORWARD = 1;
export const MOVE_BACKWARD = 2;
export const MOVE_RIGHT = 3;
export const MOVE_LEFT = 4;
export const MOVE_DIAGONAL45 = 5;
export const MOVE_DIAGONAL135 = 6;
export const MOVE_DIAGONAL225 = 7;
export const MOVE_DIAGONAL315 = 8;
export const PIVOT_RIGHT_FORWARD = 9;
export const PIVOT_RIGHT_BACKWARD = 10;
export const PIVOT_LEFT_FORWARD = 11;
export const PIVOT_LEFT_BACKWARD = 12;
export const PIVOT_SIDEWAYS_FORWARD_RIGHT = 13;
export const PIVOT_SIDEWAYS_FORWARD_LEFT = 14;
export const PIVOT_SIDEWAYS_BACKWARD_RIGHT = 15;
export const PIVOT_SIDEWAYS_BACKWARD_LEFT = 16;
export const ROTATE_CLOCKWISE = 17;
export const ROTATE_COUNTERCLOCKWISE = 18;
export const RESUME_AUTONOMOUS = 19;
// Runs the rover's checks (SelfTest.h): the sonar at each bearing, then each
// wheel alone and four moves, so the rover belongs on its stand. A command
// like any other: anything sent after it ends the checks. Held as a move
// is: re-sent within CHECK_HOLD_MS (below), or no wheel's step starts.
export const RUN_CHECKS = 20;

// The control schemes, as protocol::schemeName() in src/Protocol.cpp spells
// them. A client changes the rover's scheme by sending {"scheme": <name>}
// with no "move", and telemetry reports it under "scheme". The firmware
// matches the name exactly and ignores one it does not know, so a misspelt
// copy would fail silently; check_protocol.py compares these with
// schemeName().
export const SCHEME_NORMAL = "NORMAL";
export const SCHEME_ADVANCED = "ADVANCED";

// The modes, as writeTelemetry() in src/Protocol.cpp spells Rover::Mode under
// "mode", named as its enumerators are. The readouts, a program's "rover is
// exploring" and the simulator's own telemetry all go by them, and a
// misspelt copy would leave each one quietly wrong; check_protocol.py
// compares these with writeTelemetry().
export const MODE_AUTONOMOUS = "AUTONOMOUS";
export const MODE_MANUAL = "MANUAL";

// The settings (src/Settings.h), which the rover sends as {"settings": {...}}
// to a client that connects and to every client as they change, and takes
// back in that same shape, holding only what a client changes. These are the
// names in it, as src/ spells them; check_protocol.py compares them.
// Where manual mode points the sonar (protocol::sonarName()).
export const SONAR_MODES = ["SWEEP", "FRONT", "AIM"] as const;
// The pad, as telemetry reports it under "pad" (protocol::padName()).
export const PAD_STATES = ["OFF", "WAITING", "CONNECTED"] as const;
// Whose a log line is ("src"), who holds control (telemetry's "control"),
// and the priority's names: the first three are the controllers, which the
// priority ranks (sourceName() in src/Source.h).
export const SOURCES = ["USB", "PAD", "WIFI", "ROVER"] as const;
// tuning::SONAR_AIM_MAX_DEG in src/Tuning.h: the furthest either side of
// straight ahead the sonar aims, in degrees, positive left.
export const AIM_MAX_DEG = 80;
// tuning::CONTROL_HOLD_MS in src/Tuning.h: a controller keeps control this
// long after its last command, against those ranked below it.
export const CONTROL_HOLD_MS = 1000;
// tuning::CHECK_HOLD_MS in src/Tuning.h: the rover starts a wheel's step of
// its checks only with a RUN_CHECKS this recent, and one this soon after the
// last starts no new run. The panel re-sends it every REPEAT_MS while it
// holds the checks (Driver.runChecks()), which must stay well inside this:
// check_protocol.py holds it to half.
export const CHECK_HOLD_MS = 1000;

// kinematics::MOTOR_SPEED_MAX in src/Kinematics.h: the motor driver takes a
// byte, so no command asks for more.
export const SPEED_MAX = 255;

// tuning::MOTOR_SPEED_LIMIT in src/Tuning.h: the most speed Rover::drive()
// lets through, whatever a command asks. Equal to SPEED_MAX today, but the
// operator may lower it (README, Safety). The panel's commands still ask up to
// SPEED_MAX, and the firmware clamps them; the simulator clamps a preview here
// as the firmware would, or the preview would drive faster and farther than
// the rover.
export const MOTOR_SPEED_LIMIT = 255;

// tuning::WEBSOCKET_PORT in src/Tuning.h. The address field also accepts
// "host:port", so the panel can be pointed at a stand-in during development.
export const PORT = 81;

// tuning::TELEMETRY_INTERVAL_MS in src/Tuning.h: the rover sends telemetry
// this often. The simulator's keeps the same pace, and the scheme toggle
// waits three frames for a change it asked for.
export const TELEMETRY_MS = 500;

// tuning::EXPLORE_STOP_CM and tuning::EXPLORE_GO_CM in src/Tuning.h.
// Exploration ends a cruise when something in its path is within STOP_CM and
// starts one only when the way is clear beyond GO_CM. The scan fan is ringed
// and coloured at the same two distances.
export const STOP_CM = 25;
export const GO_CM = 40;

// kinematics::DISTANCE_FAR_CM in src/Kinematics.h: what the rover reports
// when no echo came back. It is the absence of a measurement, not a distance.
export const FAR_CM = 999;

/* --- command timing ------------------------------------------------------ */

// Every command asks for MOVE_DURATION_MS of motion, well inside the 1.5 s
// the firmware allows one (tuning::COMMAND_DURATION_MAX_MS), the deadman for
// every client: if this page dies mid-drive, its last 400 ms move runs out.
export const MOVE_DURATION_MS = 400;
// A held input is re-sent REPEAT_MS after the last send, so each move is
// refreshed well before it expires. The gamepad re-sends as often
// (tuning::GAMEPAD_REFRESH_MS).
export const REPEAT_MS = 200;

// A dragged stick reports every animation frame. A new direction goes out at
// once; the same direction at a new speed no sooner than this after the last
// send, the repeat carrying the latest speed otherwise. Each speed change
// costs the rover a rewrite of all four motors over I2C (~7 ms of its loop),
// so one per frame would be felt. The gamepad's rule is the same
// (tuning::GAMEPAD_SPEED_CHANGE_MS in src/Tuning.h); keep the two equal.
export const STICK_SEND_MS = 100;

/* --- firmware updates ---------------------------------------------------- */

// What a message about a firmware update says under "ota" (firmware.ts), as
// src/Protocol.h names each: the panel's begin, auth and cancel, and the
// rover's auth, next, done and failed. The rover ignores an action it does
// not know, so a misspelt copy would leave an update waiting on nothing;
// check_protocol.py compares these with Protocol.h.
export const OTA_BEGIN = "begin";
export const OTA_AUTH = "auth";
export const OTA_CANCEL = "cancel";
export const OTA_NEXT = "next";
export const OTA_DONE = "done";
export const OTA_FAILED = "failed";

// The most of the image one binary frame carries: at most
// protocol::OTA_CHUNK_MAX_BYTES in src/Protocol.h, which says why. The rover
// fails an update over a bigger piece.
export const OTA_CHUNK_BYTES = 1000;

/* --- what goes over the link --------------------------------------------- */

export type Scheme = typeof SCHEME_NORMAL | typeof SCHEME_ADVANCED;
export type Mode = typeof MODE_AUTONOMOUS | typeof MODE_MANUAL;
export type PadState = (typeof PAD_STATES)[number];
export type Source = (typeof SOURCES)[number];

// A command, every controller's one message that moves the rover
// (protocol::readCommand()).
export interface Command {
  move: number;
  speed: number;
  duration: number;
}

// The frames the rover sends (src/Protocol.cpp): Telemetry, Settings,
// LogFrame and Metrics below are the firmware's wire contract, key for key
// as test/vectors/telemetry.json and stream.json hold them. The firmware's
// test_protocol checks what it writes against those vectors, the panel's
// tests feed the same frames to the page, and tools/check_protocol.py
// checks the names and keys the clients copy against src/. Nothing checks
// them at run time: Link checks only that a frame is an object, and casts
// it. So a field is typed as the firmware writes it, a number, a boolean
// or a list, and a reader still checks a value's type before it uses it,
// which is also how it tells a key that did not come.
// Each key is optional: some come only now and then, and a rover with
// older firmware sends fewer. A name is a string, not the panel's own
// union: a name the panel does not know must read as unknown, never as one
// it does.
export interface Telemetry {
  mode?: string;
  move?: string;
  moving?: boolean;
  temperature?: number;
  motorsReady?: boolean;
  scheme?: string;
  firmware?: string;
  sonar?: string;
  aim?: number;
  aimCm?: number;
  check?: string;
  pad?: string;
  control?: string;
  phase?: string;
  halt?: string;
  distanceLeft?: number;
  distanceFrontLeft?: number;
  distanceFront?: number;
  distanceFrontRight?: number;
  distanceRight?: number;
}

// Every setting, as the rover reports them and takes them back: a client
// sends only those it changes.
export interface Settings {
  scheme?: string;
  sonar?: string;
  aim?: number;
  pad?: string;
  priority?: string[];
  checksAtBoot?: boolean;
}

export interface SettingsFrame {
  settings: Settings;
}

// A line of the rover's EventLog.
export interface LogFrame {
  log: string;
  seq?: number;
  t?: number;
  src?: string;
  warn?: boolean;
}

export interface Metrics {
  upS?: number;
  loopHz?: number;
  loopMaxMs?: number;
  heap?: number;
  heapMin?: number;
  rssi?: number;
  clients?: number;
  pings?: number;
  noEcho?: number;
}

export interface MetricsFrame {
  metrics: Metrics;
}

// The rover's side of a firmware update: auth carries the nonce, next the
// offset to send from, failed the reason.
export interface OtaReply {
  ota: string;
  nonce?: string;
  offset?: number;
  reason?: string;
}
