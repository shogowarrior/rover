import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { viteSingleFile } from "vite-plugin-singlefile";
import { viteStaticCopy } from "vite-plugin-static-copy";

// The commit the page is built from, and its date, which Options shows
// beside the build the rover runs: dist/ is not in git, so a page built
// before a pull stays as it was, and this is how the operator tells. "with
// changes" where the panel's files differ from that commit. PANEL_BUILD in
// the environment says it instead, for a build made from a copy outside
// git (the try-it artifact's).
export function panelBuild(): string {
  if (process.env.PANEL_BUILD) return process.env.PANEL_BUILD;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8" }).trim();
  try {
    const changed = git("status", "--porcelain", "--", ".") !== "";
    return `${git("log", "-1", "--format=%h, %cs")}${changed ? ", with changes" : ""}`;
  } catch {
    return "not built from git";
  }
}

// Where Blockly finds the icons its zoom controls, trash can and fields draw:
// beside the page, so they load offline and from disk. RoverBlocks.MEDIA
// points Blockly here, and test/build.test.ts checks the two agree.
const BLOCKLY_MEDIA = "blockly-media";

// The panel as an app the operator installs (F11): `npm run serve` serves
// the build on this computer, and the browser offers to install it from
// there. An installed app needs https or localhost, and a page served over
// https may not open the rover's ws:// link, so localhost it is. The service
// worker keeps every file of the build, so the app opens and drives with
// nothing serving it; a newer build, served again, waits until every window
// of the app has closed, and never reloads a page that may be driving.
// The manifest and the icons are public/'s (pwa-assets.config.mjs says how
// the icons are made). The page links the manifest itself, and only where
// it can become an app (src/pwa.ts): this plugin would write the link into
// every page, and a page opened from disk must ask for nothing.
function installableApp() {
  return VitePWA({
    injectRegister: false,
    manifest: false,
    workbox: {
      globPatterns: ["**/*.{html,webmanifest,svg,png,gif,cur,ico}"],
      // Every file kept by its content's hash, so that a newer build is
      // seen as one: the plugin takes the files under the build's assets
      // folder as named by their hash, and this build names that folder
      // nothing, which put every file there, the page among them.
      dontCacheBustURLsMatching: /^(?!)/,
    },
  });
}

// The panel is one page holding all its scripts and styles, so that it opens
// from disk (Chrome refuses a module script fetched from file://, but runs one
// written into the page) and works with no network. Beside it are only
// Blockly's icons, and the app's files, which a page opened from disk never
// asks for.
export default defineConfig({
  base: "./",
  define: { __PANEL_BUILD__: JSON.stringify(panelBuild()) },
  plugins: [
    viteSingleFile({ removeViteModuleLoader: true }),
    installableApp(),
    viteStaticCopy({
      targets: [{ src: "node_modules/blockly/media/*.{svg,cur,gif,png}", dest: BLOCKLY_MEDIA, rename: { stripBase: true } }],
    }),
  ],
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    // No modulepreload links in a page that inlines every module, so none of
    // Vite's polyfill for them, which watched every change to the document.
    modulePreload: false,
  },
  server: { port: 8766, strictPort: true },
  // `npm run serve`, the build as the app installs from: on a port of its
  // own, so that the app's service worker never answers for the dev server.
  // `npm run serve:lan` serves it to the local network too (--host), for a
  // tablet's Home Screen (src/pwa.ts). Vite answers a request by IP address
  // or for localhost, and refuses any other name it is asked for, against DNS
  // rebinding; a Mac's own name on the network ends ".local", as the names
  // the rover lets a page in from may (protocol::originAllowed()).
  preview: { port: 8767, strictPort: true, allowedHosts: [".local"] },
});
