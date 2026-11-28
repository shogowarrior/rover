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
