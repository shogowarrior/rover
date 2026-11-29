// Builds the panel once for the page tests (fake-dom.ts): page-entry.ts as
// one classic script, every module's exports in __panel, with joy.js,
// blockly.ts and the PWA plugin's registerSW swapped for the tests' own
// (joy-spy.ts, blockly-stub.ts, pwa-register-stub.ts). The
// path of the result goes to the tests as inject("pageBundle").
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build, type Rolldown } from "vite";
import type { TestProject } from "vitest/node";
import { vendoredJoy } from "../vite.config.ts";
import { PANEL_BUILD_FOR_TESTS, PANEL_ROOT } from "./harness.ts";

declare module "vitest" {
  export interface ProvidedContext {
    pageBundle: string;
  }
}

// A file of the tests' own, beside this one.
const ours = (file: string) => path.join(PANEL_ROOT, "test", file);

export default async function setup(project: TestProject) {
  const output = await build({
    root: PANEL_ROOT,
    configFile: false,
    logLevel: "warn",
    plugins: [vendoredJoy()],
    // What the real build writes from git (panelBuild()), fixed here so a
    // test can look for it.
    define: { __PANEL_BUILD__: JSON.stringify(PANEL_BUILD_FOR_TESTS) },
    resolve: {
      alias: [
        { find: /^\.\/vendor\/joy\.js$/, replacement: ours("joy-spy.ts") },
        { find: /^\.\/blockly\.ts$/, replacement: ours("blockly-stub.ts") },
        { find: /^virtual:pwa-register$/, replacement: ours("pwa-register-stub.ts") },
      ],
    },
    build: {
      write: false,
      minify: false,
      target: "es2022",
      lib: { entry: ours("page-entry.ts"), formats: ["iife"], name: "__panel", fileName: "panel" },
    },
  });
  const chunk = [output].flat().flatMap((o) => (o as Rolldown.RolldownOutput).output).find((o) => o.type === "chunk");
  if (!chunk) throw new Error("the panel's build has no script");
  const dir = mkdtempSync(path.join(tmpdir(), "rover-panel-"));
  const file = path.join(dir, "panel.js");
  writeFileSync(file, chunk.code);
  project.provide("pageBundle", file);
  return () => rmSync(dir, { recursive: true, force: true });
}
