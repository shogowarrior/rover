// joy.js as the page tests load it (global-setup.ts puts this in its place):
// each JoyStick the panel builds, and the parameters it was built with,
// kept by its box's id, the newest last, for page.joy and page.joyParameters
// (fake-dom.ts) to read its knob and its colours.
import RealJoyStick from "../src/vendor/joy.js";
import type { JoyStickParameters, StickStatus } from "../src/vendor/joy.js";

const spied = globalThis as unknown as { __joys?: Record<string, unknown>; __joyParameters?: Record<string, unknown> };

export default function JoyStick(container: string, parameters?: JoyStickParameters, callback?: (status: StickStatus) => void) {
  const joy = new RealJoyStick(container, parameters, callback);
  (spied.__joys ??= {})[container] = joy;
  (spied.__joyParameters ??= {})[container] = parameters;
  return joy;
}
