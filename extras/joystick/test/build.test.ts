// The shipped page as `npm run build` makes it, built here with the real
// vite.config.ts into a folder of its own and read as text. The other page
// tests run the modules against index.html's source (fake-dom.ts), so only
// this file sees what the build does to the page: where it puts the scripts
// and styles, what it would fetch, and Blockly's icons beside it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, test } from "vitest";
import { RoverBlocks } from "../src/blocks.ts";
import { panelBuild } from "../vite.config.ts";
import { PANEL_ROOT } from "./harness.ts";

let out = "";
let html = "";

beforeAll(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "rover-dist-"));
  await build({ root: PANEL_ROOT, configFile: path.join(PANEL_ROOT, "vite.config.ts"), logLevel: "warn", build: { outDir: out, emptyOutDir: true } });
  html = fs.readFileSync(path.join(out, "index.html"), "utf8");
});
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

// The page's markup with every script's and style's body emptied, so that
// a tag written inside the inlined code is not taken for one of the page's.
const markup = () => html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/g, "$1$3");

// Each inline classic script (no src, no type) with where it starts.
const classicScripts = () => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => ({ at: m.index, code: m[1] ?? "" }));

test("the built page holds every script and style it runs, so that it opens from disk", () => {
  const tags = markup();
  assert.doesNotMatch(tags, /<script\b[^>]*\bsrc=/, "a script the page would fetch");
  assert.doesNotMatch(tags, /<link\b[^>]*\brel="?(stylesheet|modulepreload)/, "a stylesheet or module the page would fetch");
  assert.match(tags, /<script type="module"/, "the panel's module, inlined");
  assert.match(tags, /<style\b/, "the panel's styles, inlined");
});

test("the built page fetches nothing from the network", () => {
  assert.doesNotMatch(markup(), /\b(src|href)="?(https?:)?\/\//i);
});

test("the built page puts on the remembered look and colours the browser's bar before the first paint", () => {
  const scripts = classicScripts();
  const look = scripts.find((s) => s.code.includes("data-look"));
  assert.ok(look && look.at < html.indexOf("<body"), "the remembered look goes on <html> from <head>");
  // The bar's colour is the look's --case, which getComputedStyle reads as
  // empty until the stylesheet that sets it has been parsed.
  const bar = scripts.find((s) => s.code.includes("--case"));
  assert.ok(bar, "a script colours the browser's bar before the module runs");
  const lastStyle = html.lastIndexOf("<style");
  assert.ok(lastStyle < bar.at, `the bar's script at ${bar.at} runs after the last stylesheet at ${lastStyle}`);
});

test("the built page leaves out Vite's module preload polyfill, which a page with no module links never needs", () => {
  assert.ok(!html.includes('link[rel="modulepreload"]'), "the polyfill's watch for modulepreload links");
});

test("Blockly's icons sit beside the built page, where RoverBlocks.MEDIA points Blockly", () => {
  const wanted = fs.readdirSync(path.join(PANEL_ROOT, "node_modules", "blockly", "media")).filter((name) => /\.(svg|cur|gif|png)$/.test(name));
  assert.ok(wanted.includes("sprites.svg"), "Blockly's media folder as this test knows it");
  assert.deepEqual(fs.readdirSync(path.join(out, RoverBlocks.MEDIA)).sort(), wanted.sort());
});

test("the built page says the commit it was built from, for Options to show", () => {
  assert.ok(html.includes(panelBuild()), `the build's stamp, ${panelBuild()}`);
});
