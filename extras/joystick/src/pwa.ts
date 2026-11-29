/**
 * The panel as an app to install (F11, vite.config.ts). Where the page is a
 * build served from this computer (`npm run serve`), it registers the
 * service worker that keeps every file of the build, so the app opens and
 * drives with nothing serving it, then links the app's manifest and icon,
 * which the browser offers to install from. Anywhere else it does nothing:
 * a page opened from disk asks for nothing, a service worker needs https or
 * localhost, and a page served over https may not open the rover's ws://
 * link. On Vite's dev server the plugin's registerSW does nothing, so
 * nothing is linked there either.
 *
 *   becomeAnApp({ onNewer, onFault })
 *     onNewer  fn() a newer build was served, and runs once every window of
 *              the panel has closed. Never a reload, which would drop the
 *              link and whatever the panel was driving.
 *     onFault  fn(error) the service worker could not be registered.
 *
 *   servedHere(location)  whether a page at location is served from this
 *                         computer, the one place it may become the app.
 */
import { registerSW } from "virtual:pwa-register";

const HOSTS = ["localhost", "127.0.0.1", "[::1]"];

interface AppOptions {
  onNewer: () => void;
  onFault: (error: unknown) => void;
}

export function servedHere(at: Pick<Location, "protocol" | "hostname">): boolean {
  return at.protocol === "http:" && HOSTS.includes(at.hostname);
}

export function becomeAnApp({ onNewer, onFault }: AppOptions): void {
  if (!servedHere(location)) return;
  registerSW({
    immediate: true,
    onRegisteredSW: () => {
      for (const [rel, href] of [["manifest", "manifest.webmanifest"], ["apple-touch-icon", "apple-touch-icon-180x180.png"]]) {
        const link = document.createElement("link");
        link.rel = rel;
        link.href = href;
        document.head.appendChild(link);
      }
    },
    onNeedRefresh: onNewer,
    // Where a newer worker takes over this page anyway (one skipped its
    // wait from the browser's tools), the plugin would reload it.
    onNeedReload: onNewer,
    onRegisterError: onFault,
  });
}
