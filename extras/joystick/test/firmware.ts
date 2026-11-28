// What the firmware says, for the panel's tests: files in the firmware's
// src/, the move codes in its src/MoveCodes.h, and the shared cases in
// test/vectors/, which the firmware's own tests check too, telemetry frames
// among them. Not a test itself: Vitest runs only *.test.ts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Telemetry } from "../src/protocol.ts";

// The repository's root, three folders above this one.
export const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// A file in src/, as text.
export const src = (file: string): string => fs.readFileSync(path.join(REPO, "src", file), "utf8");

// A file of cases in test/vectors/, parsed: JSON in the file's own shape,
// which each test reads as it knows it, as JSON.parse gives it.
export const vectors = (name: string): any => JSON.parse(fs.readFileSync(path.join(REPO, "test", "vectors", name), "utf8"));

// Move codes by name, from the enum in src/MoveCodes.h itself rather than
// through protocol.ts: protocol.ts is the panel's copy of those codes, which
// tools/check_protocol.py checks on its own. mecanum.test.ts checks that this
// reads all twenty-one.
export const CODES: Record<string, number> = {};
for (const [, name = "", value] of src("MoveCodes.h").matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(\d+)\s*,/gm)) CODES[name] = Number(value);

// Move names by code.
export const NAMES: Record<number, string> = Object.fromEntries(Object.entries(CODES).map(([name, code]) => [code, name]));

// Telemetry frames by name, each one key for key what src/Protocol.cpp
// writes for its state: test/test_protocol checks writeTelemetry() against
// every one.
export const FRAMES: Readonly<Record<string, Readonly<Telemetry>>> = Object.freeze(Object.fromEntries(
  Object.entries<Telemetry>(vectors("telemetry.json").frames).map(([name, frame]) => [name, Object.freeze(frame)])));

// A telemetry frame as the firmware writes it: FRAMES.sweeping with extra
// over it. A MANUAL frame carries no phase or halt unless extra gives one, as
// the firmware's never does. A key set to undefined is left out of what the
// fake socket sends (JSON.stringify drops it): firmware from before that key.
export function telemetry(extra: Record<string, unknown> = {}): Telemetry & Record<string, unknown> {
  const frame: Telemetry & Record<string, unknown> = { ...FRAMES.sweeping, ...extra };
  if (frame.mode === "MANUAL") for (const key of ["phase", "halt"] as const) if (!(key in extra)) delete frame[key];
  return frame;
}

