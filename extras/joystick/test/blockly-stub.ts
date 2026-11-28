// blockly.ts as the page tests load it (global-setup.ts puts this in its
// place): the fake DOM cannot run Blockly. By default it is still loading,
// as over a slow link, and a test that needs an editor attaches a stand-in;
// a page loaded with { blockly: "fails" } (fake-dom.ts) takes the path it
// takes wherever Blockly fails to load.
import type { BlocklyApi } from "../src/blockly.ts";

export function loadBlockly(): Promise<BlocklyApi> {
  if ((globalThis as { __blocklyFails?: boolean }).__blocklyFails) return Promise.reject(new Error("The fake DOM has no Blockly."));
  return new Promise(() => {});
}
