// What the panel's tests share besides the page: where they read the panel
// and the firmware from, and the checks a test makes. Not a test itself:
// Vitest runs only *.test.ts.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, test as vitestTest } from "vitest";

// The panel's own directory, extras/joystick/, and the repository's root,
// two folders above it.
export const PANEL_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = path.join(PANEL_ROOT, "..", "..");

// The commit and date the page tests' build says it was built from, in
// place of the real build's from git (vite.config.ts, panelBuild()).
export const PANEL_BUILD_FOR_TESTS = "1a2b3c4, 2026-11-28";

// A test file's check() and test(). Each test makes many small checks and
// reports every one that failed, not only the first, so one run shows the
// whole of a regression; the file logs how many passed once its tests are
// done. A check made outside a test throws, rather than count for no test.
export function checked(file: string): {
  check(cond: unknown, what: string): void;
  test(name: string, fn: () => void | Promise<void>): void;
} {
  let failed: string[] | null = null; // the running test's failed checks
  let passes = 0;
  afterAll(() => console.log(`${file}: ${passes} checks passed`));
  return {
    check(cond, what) {
      if (!failed) throw new Error(`a check outside a test: ${what}`);
      if (cond) passes++;
      else failed.push(what);
    },
    // Under Vitest's time limit (vitest.config.ts), so a test that never
    // ends fails by name rather than hanging the run. Vitest runs a file's
    // tests one after another, so they can share `failed`.
    test(name, fn) {
      vitestTest(name, async () => {
        const mine: string[] = [];
        failed = mine;
        await fn();
        assert.deepEqual(mine, [], `${mine.length} check(s) failed:\n  ${mine.join("\n  ")}`);
      });
    },
  };
}
