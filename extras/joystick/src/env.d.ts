// The Vite PWA plugin's registerSW (pwa.ts).
/// <reference types="vite-plugin-pwa/vanillajs" />

// What the build writes into the page (vite.config.ts's define): the commit
// it was built from and its date, as Options shows them.
declare const __PANEL_BUILD__: string;
