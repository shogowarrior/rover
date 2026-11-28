/**
 * Blockly and its JavaScript generator, for the Program tab's block editor
 * (blocks.ts). Imported on its own, after the rest of the panel, so that
 * driving never waits for it: the built page holds it but runs it only
 * then (under npm run dev it is fetched as a module of its own), and
 * wherever it fails to load or start the tab says so and driving goes on.
 *
 *   loadBlockly()   Blockly with its blocks and English words, the
 *                   generator that turns a workspace into JavaScript, and
 *                   the generator's precedences (Order).
 */
import type * as BlocklyModule from "blockly";
import type * as LibraryBlocks from "blockly/blocks";
import type { javascriptGenerator, Order } from "blockly/javascript";

export interface BlocklyApi {
  // Blockly's namespace with its library blocks, as its own script build
  // gives them (Blockly.libraryBlocks).
  Blockly: typeof BlocklyModule & { libraryBlocks: typeof LibraryBlocks };
  generator: typeof javascriptGenerator;
  Order: typeof Order;
}

export async function loadBlockly(): Promise<BlocklyApi> {
  const [Blockly, libraryBlocks, { javascriptGenerator: generator, Order }] = await Promise.all([
    import("blockly"),
    import("blockly/blocks"),
    import("blockly/javascript"),
  ]);
  return { Blockly: { ...Blockly, libraryBlocks }, generator, Order };
}
