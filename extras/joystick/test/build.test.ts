// The shipped page as `npm run build` makes it, built here with the real
// vite.config.ts into a folder of its own and read as text. The other page
// tests run the modules against index.html's source (fake-dom.ts), so only
// this file sees what the build does to the page: where it puts the scripts
// and styles, what it would fetch, Blockly's icons beside it, and the
// files that make it an app to install (src/pwa.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, test } from "vitest";
import { RoverBlocks } from "../src/blocks.ts";
import { panelBuild } from "../vite.config.ts";
import { lookBlocks } from "./css.ts";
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

/* --- the app to install (vite.config.ts, src/pwa.ts) -------------------- */

interface Manifest {
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
}
const manifest = (): Manifest => JSON.parse(fs.readFileSync(path.join(out, "manifest.webmanifest"), "utf8"));
// A PNG's width and height, from its IHDR chunk.
const pngSize = (file: string): string => {
  const bytes = fs.readFileSync(file);
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
};
const consoleDark = () => {
  const look = lookBlocks().find((l) => l.id === "console-dark");
  assert.ok(look, "Console Dark, the default look");
  return look.declared;
};

test("the built page asks for no manifest or icon itself: a page opened from disk must fetch nothing", () => {
  assert.doesNotMatch(markup(), /<link\b[^>]*\brel="?(manifest|apple-touch-icon|icon)\b/);
});

test("the app's manifest opens the panel on its own, and names icons beside it of the sizes it says", () => {
  const app = manifest();
  assert.equal(app.start_url, "./");
  assert.equal(app.scope, "./");
  assert.equal(app.display, "standalone");
  for (const icon of app.icons) {
    const file = path.join(out, icon.src);
    assert.ok(fs.existsSync(file), `${icon.src}, which the manifest names`);
    assert.equal(pngSize(file), icon.sizes, icon.src);
  }
  const sizes = app.icons.filter((icon) => icon.purpose === undefined).map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192") && sizes.includes("512x512"), "the two sizes a browser installs from");
  assert.ok(app.icons.some((icon) => icon.purpose === "maskable"), "an icon a launcher may mask");
  for (const file of ["apple-touch-icon-180x180.png", "favicon.ico"]) assert.ok(fs.existsSync(path.join(out, file)), file);
  assert.equal(pngSize(path.join(out, "apple-touch-icon-180x180.png")), "180x180");
});

test("the app starts in the default look's colours, and its icon is drawn in them", () => {
  const look = consoleDark();
  const app = manifest();
  assert.equal(app.background_color, look.get("--case"));
  assert.equal(app.theme_color, look.get("--case"));
  const svg = fs.readFileSync(path.join(PANEL_ROOT, "public", "icon.svg"), "utf8");
  const colours = new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/gi)].map((m) => m[1]!.toLowerCase()));
  assert.deepEqual([...colours].sort(), [look.get("--case"), look.get("--live")].sort());
});

test("the service worker keeps every file of the build, so the app opens with nothing serving it", () => {
  const worker = fs.readFileSync(path.join(out, "sw.js"), "utf8");
  // The precache list, minified or (under the tests' NODE_ENV) not: each
  // file and the hash of its content, by which a newer build is told apart.
  const entries = [...worker.matchAll(/"?url"?\s*:\s*"([^"]+)"\s*,\s*"?revision"?\s*:\s*("[0-9a-f]+"|null)/g)].map((m) => ({ file: m[1]!, revision: m[2]! }));
  const kept = new Set(entries.map((entry) => entry.file));
  assert.deepEqual(entries.filter((entry) => entry.revision === "null").map((entry) => entry.file), [], "kept with no revision, so never updated");
  const files = fs.readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(out, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    // The worker, and the workbox runtime it loads, are the browser's to keep.
    .filter((file) => file !== "sw.js" && !/^workbox-[\w-]+\.js$/.test(file));
  assert.ok(files.includes("index.html") && files.includes("manifest.webmanifest"), "the page and the manifest among the build's files");
  assert.deepEqual(files.filter((file) => !kept.has(file)), []);
});
