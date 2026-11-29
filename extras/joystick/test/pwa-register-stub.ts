// virtual:pwa-register as the page tests load it (global-setup.ts puts this
// in its place), which only the PWA plugin's build has: it keeps the options
// of each registerSW call, so that a test plays the service worker's part,
// calling them as the plugin's would (page.registered, fake-dom.ts), and
// counts the calls of the function it returns, which in the plugin's would
// end a newer worker's wait and reload the page (page.updatesForced).
import type { RegisterSWOptions } from "vite-plugin-pwa/types";

const kept = globalThis as { __registered?: RegisterSWOptions[]; __updatesForced?: number };

export function registerSW(options: RegisterSWOptions = {}): () => Promise<void> {
  (kept.__registered ??= []).push(options);
  return async () => {
    kept.__updatesForced = (kept.__updatesForced ?? 0) + 1;
  };
}
