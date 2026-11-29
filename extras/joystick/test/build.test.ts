// The shipped page as `npm run build` makes it, built here with the real
// vite.config.ts into a folder of its own and read as text. The other page
// tests run the modules against index.html's source (fake-dom.ts), so only
// this file sees what the build does to the page: where it puts the scripts
// and styles, what it would fetch, Blockly's icons beside it, the files
// that make it an app to install (src/pwa.ts), and which names Vite's
// preview server answers when it serves the build to the local network.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { build, preview } from "vite";
import { afterAll, beforeAll, test } from "vitest";
import { RoverBlocks } from "../src/blocks.ts";
import { panelBuild } from "../vite.config.ts";
import { defaultLook } from "./css.ts";
import { PANEL_ROOT } from "./harness.ts";

let out = "";
let html = "";
// Every module the build put in the page, by its path.
let modules: string[] = [];

beforeAll(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "rover-dist-"));
  const recorder = { name: "record-modules", buildEnd(this: { getModuleIds(): IterableIterator<string> }) { modules = [...this.getModuleIds()]; } };
  await build({ root: PANEL_ROOT, configFile: path.join(PANEL_ROOT, "vite.config.ts"), logLevel: "warn", plugins: [recorder], build: { outDir: out, emptyOutDir: true } });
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

// AGENTS.md: every version pinned exactly, in package.json as in the lock,
// the packages the page ships among them (Blockly, nipplejs for the
// sticks), though one comes in through a plugin (vite-plugin-pwa's
// registerSW imports workbox-window); and a package a script runs through
// npx, outside the lock, names its version.
test("every package the built page holds is pinned exactly in package.json, and so is every one an npm script fetches", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PANEL_ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string>; scripts: Record<string, string> };
  const exact = /^\d+\.\d+\.\d+$/;
  const shipped = new Set(modules.flatMap((id) => id.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1] ?? []));
  assert.ok(shipped.has("blockly") && shipped.has("nipplejs") && shipped.has("workbox-window"), `the packages in the page as this test knows them: ${[...shipped].join(", ")}`);
  for (const name of shipped) assert.match(pkg.dependencies[name] ?? "(not a dependency)", exact, name);
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) assert.match(version, exact, name);
  for (const [script, command] of Object.entries(pkg.scripts)) {
    for (const [, fetched] of command.matchAll(/\bnpx\b(?:\s+--?[\w-]+)*\s+(\S+)/g)) assert.match(fetched!, /@\d+\.\d+\.\d+$/, `${script}: ${fetched}`);
  }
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
    if (icon.type === "image/svg+xml") assert.equal(icon.sizes, "any", icon.src);
    else assert.equal(pngSize(file), icon.sizes, icon.src);
  }
  const sizes = app.icons.filter((icon) => icon.purpose === undefined).map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192") && sizes.includes("512x512"), "the two sizes a browser installs from");
  assert.ok(app.icons.some((icon) => icon.purpose === "maskable"), "an icon a launcher may mask");
  for (const file of ["apple-touch-icon-180x180.png", "favicon.ico"]) assert.ok(fs.existsSync(path.join(out, file)), file);
  assert.equal(pngSize(path.join(out, "apple-touch-icon-180x180.png")), "180x180");
});

test("every file of the app's is one something asks for: the manifest, the page's own links, or the browser's favicon", () => {
  const linked = [...fs.readFileSync(path.join(PANEL_ROOT, "src", "pwa.ts"), "utf8").matchAll(/"([\w-]+\.(?:webmanifest|png))"/g)].map((m) => m[1]!);
  const asked = new Set([...manifest().icons.map((icon) => icon.src), ...linked, "favicon.ico"]);
  assert.ok(asked.has("manifest.webmanifest"), "pwa.ts's links as this test reads them");
  assert.deepEqual(fs.readdirSync(path.join(PANEL_ROOT, "public")).filter((file) => !asked.has(file)), []);
});

test("the app starts in the default look's colours, and its icon is drawn in them", () => {
  const look = defaultLook().declared;
  const app = manifest();
  assert.equal(app.background_color, look.get("--case"));
  assert.equal(app.theme_color, look.get("--case"));
  const svg = fs.readFileSync(path.join(PANEL_ROOT, "public", "icon.svg"), "utf8");
  const colours = new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/gi)].map((m) => m[1]!.toLowerCase()));
  assert.deepEqual([...colours].sort(), [look.get("--case"), look.get("--live")].sort());
});

// `npm run serve:lan`: the build served beyond this computer, for an iPad's
// Home Screen (src/pwa.ts). Vite refuses a request for any name but
// localhost or an IP address unless the config allows it, so the Mac's own
// name, my-mac.local, would get "Blocked request" where the iPad opens it.
test("the build served to the local network answers the Mac's .local name, its IP address and localhost, and refuses any other name", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PANEL_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["serve:lan"], "vite preview --host", "serve:lan listens beyond this computer");
  const server = await preview({ root: PANEL_ROOT, configFile: path.join(PANEL_ROOT, "vite.config.ts"), logLevel: "warn", build: { outDir: out }, preview: { host: "127.0.0.1", port: 0, strictPort: false, open: false } });
  try {
    const { port } = server.httpServer.address() as AddressInfo;
    const status = (name: string) => new Promise<number | undefined>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/", headers: { host: `${name}:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject);
    });
    // As a browser asks for it: the name in lowercase, however it is typed
    // (a Mac's is often like Operator-MacBook-Air.local); Vite compares it as sent.
    for (const name of ["my-mac.local", "localhost", "192.168.0.20"]) assert.equal(await status(name), 200, name);
    for (const name of ["example.com", "my-mac.local.example.com"]) assert.equal(await status(name), 403, name);
  } finally {
    await server.close();
  }
});

test("the service worker keeps every file of the build, once each and by its content, so the app opens with nothing serving it and knows a newer build", () => {
  const worker = fs.readFileSync(path.join(out, "sw.js"), "utf8");
  // The precache list, minified or (under the tests' NODE_ENV) not: each
  // file and the hash of its content, by which a newer build is told apart.
  const entries = [...worker.matchAll(/"?url"?\s*:\s*"([^"]+)"\s*,\s*"?revision"?\s*:\s*("[0-9a-f]+"|null)/g)].map((m) => ({ file: m[1]!, revision: m[2]! }));
  const kept = new Set(entries.map((entry) => entry.file));
  assert.deepEqual(entries.filter((entry) => entry.revision === "null").map((entry) => entry.file), [], "kept with no revision, so never updated");
  const byRevision = Map.groupBy(entries, (entry) => entry.revision);
  assert.deepEqual([...byRevision.values()].filter((same) => same.length > 1).map((same) => same.map((entry) => entry.file)), [], "the same file kept under two names");
  const files = fs.readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(out, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    // The worker, and the workbox runtime it loads, are the browser's to keep.
    .filter((file) => file !== "sw.js" && !/^workbox-[\w-]+\.js$/.test(file));
  assert.ok(files.includes("index.html") && files.includes("manifest.webmanifest"), "the page and the manifest among the build's files");
  assert.deepEqual(files.filter((file) => !kept.has(file)), []);
});
