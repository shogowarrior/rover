// virtual:pwa-register as the page tests load it (global-setup.ts puts this
// in its place), which only the PWA plugin's build has: it keeps the options
// of each registerSW call, so that a test plays the service worker's part,
// calling them as the plugin's would (page.registered, fake-dom.ts).
import type { RegisterSWOptions } from "vite-plugin-pwa/types";

export function registerSW(options: RegisterSWOptions = {}): () => Promise<void> {
  ((globalThis as { __registered?: RegisterSWOptions[] }).__registered ??= []).push(options);
  return async () => {};
}
