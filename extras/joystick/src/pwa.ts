/**
 * The panel as an app to install (F11, vite.config.ts). Where the page is a
 * build served from this computer (`npm run serve`), it registers the
 * service worker that keeps every file of the build, so the app opens and
 * drives with nothing serving it, then links the app's manifest and icon,
 * which the browser offers to install from. Where the build is served to the
 * local network (`npm run serve:lan`, from another computer: an iPad's
 * Safari, from the Mac), it links the manifest and icon at once, so that the
 * page goes on a Home Screen as the app, but registers no worker: a page
 * served over the network is no secure context, where a browser has none.
 * So that app opens only while the computer serves it, and says so
 * (onNetwork). Anywhere else it does nothing: a page opened from disk asks
 * for nothing, and a page served over https may not open the rover's ws://
 * link. On Vite's dev server the plugin's registerSW does nothing, so
 * nothing is linked there from this computer either.
 *
 *   becomeAnApp({ onNewer, onFault, onNetwork })
 *     onNewer   fn() a newer build was served, and runs once every window of
 *               the panel has closed. Never a reload, which would drop the
 *               link and whatever the panel was driving.
 *     onFault   fn(error) the service worker could not be registered.
 *     onNetwork fn() the page is served over the local network: it keeps no
 *               copy, and opens only while that computer serves it.
 *
 *   servedHere(location)       whether a page at location is served from
 *                              this computer, the one place it may become
 *                              the app that opens with nothing serving it.
 *   servedOnNetwork(location)  whether it is served over http from another
 *                              host the rover lets in.
 */
import { registerSW } from "virtual:pwa-register";

const HOSTS = ["localhost", "127.0.0.1", "[::1]"];

type Where = Pick<Location, "protocol" | "hostname">;

interface AppOptions {
  onNewer: () => void;
  onFault: (error: unknown) => void;
  onNetwork: () => void;
}

export function servedHere(at: Where): boolean {
  return at.protocol === "http:" && HOSTS.includes(at.hostname);
}

// The hosts the rover lets a page in from besides this computer's, as
// protocol::originAllowed() in src/Protocol.cpp has them: a name with no
// dot, a name ending ".local", or a private IPv4 address (127, 10,
// 172.16-31, 192.168, 169.254), the host under 64 characters, an IPv6
// literal only as [::1]. test/vectors/origins.json holds the cases both are
// checked against. A page from any other host could not drive the rover,
// so it never becomes the app.
function roverLetsIn(host: string): boolean {
  if (host === "" || host.length >= 64 || host.startsWith("[")) return false;
  if (!host.includes(".")) return true;
  if (host.length > ".local".length && host.endsWith(".local")) return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
  if (octets === undefined || octets.some((octet) => octet > 255)) return false;
  const [a, b] = octets as [number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function servedOnNetwork(at: Where): boolean {
  return at.protocol === "http:" && !servedHere(at) && roverLetsIn(at.hostname);
}

// The manifest the browser installs from, and the icon Safari's Add to Dock
// and Add to Home Screen take.
function linkTheApp(): void {
  for (const [rel, href] of [["manifest", "manifest.webmanifest"], ["apple-touch-icon", "apple-touch-icon-180x180.png"]]) {
    const link = document.createElement("link");
    link.rel = rel;
    link.href = href;
    document.head.appendChild(link);
  }
}

export function becomeAnApp({ onNewer, onFault, onNetwork }: AppOptions): void {
  if (servedOnNetwork(location)) {
    linkTheApp();
    onNetwork();
    return;
  }
  if (!servedHere(location)) return;
  registerSW({
    immediate: true,
    onRegisteredSW: linkTheApp,
    onNeedRefresh: onNewer,
    // Where a newer worker takes over this page anyway (one skipped its
    // wait from the browser's tools), the plugin would reload it.
    onNeedReload: onNewer,
    onRegisterError: onFault,
  });
}
