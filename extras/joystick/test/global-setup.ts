// Builds the panel once for the page tests (fake-dom.ts): page-entry.ts as
// one classic script, every module's exports in __panel, with blockly.ts
// and the PWA plugin's registerSW swapped for the tests' own
// (blockly-stub.ts, pwa-register-stub.ts), and nipplejs's one frame asked
// for by another name (nippleFrames()). The path of the result goes to the
// tests as inject("pageBundle").
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build, type Plugin, type Rolldown } from "vite";
import type { TestProject } from "vitest/node";
import { PANEL_BUILD_FOR_TESTS, PANEL_ROOT } from "./harness.ts";

declare module "vitest" {
  export interface ProvidedContext {
    pageBundle: string;
  }
}

// A file of the tests' own, beside this one.
const ours = (file: string) => path.join(PANEL_ROOT, "test", file);

// nipplejs fades its knob in on a requestAnimationFrame at every press. The
// fake page has one only with frames, since a page that has one runs the
// simulator's view in every test; so in nipplejs alone it asks for
// __nippleFrame, which every fake page has. Nothing else of nipplejs
// changes.
function nippleFrames(): Plugin {
  return {
    name: "rover-test-nipple-frames",
    transform(code, id) {
      if (!id.split("?")[0]!.includes("/node_modules/nipplejs/")) return undefined;
      const renamed = code.replace(/\brequestAnimationFrame\b/g, "__nippleFrame");
      if (renamed === code) throw new Error(`nipplejs no longer asks for a frame where the tests expect it: ${id}`);
      return { code: renamed, map: null };
    },
  };
}

export default async function setup(project: TestProject) {
  const output = await build({
    root: PANEL_ROOT,
    configFile: false,
    logLevel: "warn",
    plugins: [nippleFrames()],
    // What the real build writes from git (panelBuild()), fixed here so a
    // test can look for it.
    define: { __PANEL_BUILD__: JSON.stringify(PANEL_BUILD_FOR_TESTS) },
    resolve: {
      alias: [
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
