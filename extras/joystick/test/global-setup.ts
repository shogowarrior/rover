// Builds the panel once for the page tests (fake-dom.ts): page-entry.ts as
// one classic script, every module's exports in __panel, with joy.js and
// blockly.ts swapped for the tests' own (joy-spy.ts, blockly-stub.ts). The
// path of the result goes to the tests as inject("pageBundle").
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Rolldown } from "vite";
import type { TestProject } from "vitest/node";
import { vendoredJoy } from "../vite.config.ts";

declare module "vitest" {
  export interface ProvidedContext {
    pageBundle: string;
  }
}

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default async function setup(project: TestProject) {
  const output = await build({
    root: here(".."),
    configFile: false,
    logLevel: "warn",
    plugins: [vendoredJoy()],
    resolve: {
      alias: [
        { find: /^\.\/vendor\/joy\.js$/, replacement: here("./joy-spy.ts") },
        { find: /^\.\/blockly\.ts$/, replacement: here("./blockly-stub.ts") },
      ],
    },
    build: {
      write: false,
      minify: false,
      target: "es2022",
      lib: { entry: here("./page-entry.ts"), formats: ["iife"], name: "__panel", fileName: "panel" },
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
