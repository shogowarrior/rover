// The panel as the page tests load it (fake-dom.ts): every module's exports
// in one namespace, __panel, which page.evalIn() runs a test's code inside
// (with (__panel)), so that the code names any export bare, as the module
// that exports it does.
// global-setup.ts builds it, with joy-spy.ts in joy.js's place,
// blockly-stub.ts in blockly.ts's and pwa-register-stub.ts in the PWA
// plugin's registerSW's. app.ts, the composition root, builds the
// page as it is imported, as main.ts has it do in the browser.
export * from "../src/app.ts";
export * from "../src/ask.ts";
export * from "../src/autotoggle.ts";
export * from "../src/blocks.ts";
export * from "../src/checks.ts";
export * from "../src/drive.ts";
export * from "../src/family.ts";
export * from "../src/firmware.ts";
export * from "../src/graphs.ts";
export * from "../src/heldby.ts";
export * from "../src/history.ts";
export * from "../src/keys.ts";
export * from "../src/link.ts";
export * from "../src/look.ts";
export * from "../src/md5.ts";
export * from "../src/mecanum.ts";
export * from "../src/popover.ts";
export * from "../src/program.ts";
export * from "../src/programtab.ts";
export * from "../src/protocol.ts";
export * from "../src/pwa.ts";
export * from "../src/readouts.ts";
export * from "../src/roverlog.ts";
export * from "../src/roversettings.ts";
export * from "../src/scan.ts";
export * from "../src/scheme.ts";
export * from "../src/sim.ts";
export * from "../src/simview.ts";
export * from "../src/support.ts";
export * from "../src/tabs.ts";
export * from "../src/targetswitch.ts";
export * from "../src/wakelock.ts";
export * from "../src/fullscreen.ts";
