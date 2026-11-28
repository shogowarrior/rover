// blockly.ts as the page tests load it (global-setup.ts puts this in its
// place): the fake DOM cannot run Blockly. By default it is still loading,
// as over a slow link, and a test that needs an editor attaches a stand-in.
// A page loaded with { blockly: "fails" } (fake-dom.ts) takes the path it
// takes wherever Blockly fails to load, and one with { blockly: "broken" }
// the one it takes where Blockly loads but is not the Blockly the panel
// knows: an empty namespace, which nothing in the panel can start.
import type { BlocklyApi } from "../src/blockly.ts";

export function loadBlockly(): Promise<BlocklyApi> {
  const blockly = (globalThis as { __blockly?: string }).__blockly;
  if (blockly === "fails") return Promise.reject(new Error("The fake DOM has no Blockly."));
  if (blockly === "broken") return Promise.resolve({ Blockly: {}, generator: {}, Order: {} } as BlocklyApi);
  return new Promise(() => {});
}
