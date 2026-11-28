import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { viteStaticCopy } from "vite-plugin-static-copy";

// joy.js is vendored unmodified (AGENTS.md): a classic script whose one
// top-level name is JoyStick. As a module, it says so.
export function vendoredJoy(): Plugin {
  return {
    name: "rover-vendored-joy",
    transform(code, id) {
      if (!id.split("?")[0]!.endsWith("/src/vendor/joy.js")) return undefined;
      return { code: `${code}\nexport default JoyStick;\n`, map: null };
    },
  };
}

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

// The panel is one page holding all its scripts and styles, so that it opens
// from disk (Chrome refuses a module script fetched from file://, but runs one
// written into the page) and works with no network. Only Blockly's icons sit
// beside it.
export default defineConfig({
  base: "./",
  define: { __PANEL_BUILD__: JSON.stringify(panelBuild()) },
  plugins: [
    vendoredJoy(),
    viteSingleFile({ removeViteModuleLoader: true }),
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
  preview: { port: 8766, strictPort: true },
});
