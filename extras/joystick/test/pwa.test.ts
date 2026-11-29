// The page as an app to install (src/pwa.ts): where it registers the
// service worker and links the manifest, where it links the manifest alone
// (served to the local network), and what it does when the worker says a
// newer build waits. The plugin's registerSW is the tests' own
// (pwa-register-stub.ts), whose options a test calls as the plugin would.
import assert from "node:assert/strict";
import { test } from "vitest";
import { loadPage, type Page } from "./fake-dom.ts";
import { vectors } from "./firmware.ts";

const SERVED = "http://localhost:8767/";
// The Mac's own name on the network, as an iPad's Safari opens the panel
// from it (npm run serve:lan).
const ON_NETWORK = "http://my-mac.local:8767/";
type Where = Pick<Location, "protocol" | "hostname">;
// The links in <head> but the stylesheets, which index.html's source has
// and the build inlines: as markup, or as the page made them.
const links = (page: Page) => page.doc.head.children
  .filter((c) => c.tagName === "LINK")
  .map((link) => `${link.rel ?? link.getAttribute("rel")} ${link.href ?? link.getAttribute("href")}`)
  .filter((link) => !link.startsWith("stylesheet "));
const registration = (page: Page) => {
  assert.equal(page.registered.length, 1, "one registration");
  return page.registered[0]!;
};

// The page's own servedHere: pwa.ts imports the plugin's registerSW, which
// only a build can resolve.
test("servedHere: a page served over http from this computer, and nowhere else", () => {
  const servedHere: (at: URL) => boolean = loadPage().evalIn("servedHere");
  // Every 127 address is this computer's, and a secure context.
  for (const at of ["http://localhost:8767/", "http://127.0.0.1:8767/", "http://127.0.0.2:8767/", "http://[::1]:8767/"]) assert.ok(servedHere(new URL(at)), at);
  for (const at of ["file:///home/operator/rover/extras/joystick/dist/index.html", "https://claude.ai/artifact/x", "http://192.168.0.20:8767/", "https://localhost:8767/", "http://rover.local:8767/"]) {
    assert.ok(!servedHere(new URL(at)), at);
  }
});

test("servedOnNetwork: a page served over http from another host on the local network, and nowhere else", () => {
  const servedOnNetwork: (at: URL) => boolean = loadPage().evalIn("servedOnNetwork");
  for (const at of [ON_NETWORK, "http://My-Mac.Local:8767/", "http://192.168.0.20:8767/", "http://10.0.0.5/", "http://172.20.1.2/", "http://169.254.3.4/", "http://macbook:8767/"]) {
    assert.ok(servedOnNetwork(new URL(at)), at);
  }
  for (const at of ["http://localhost:8767/", "http://127.0.0.1:8767/", "http://127.0.0.2/", "http://[::1]:8767/", "https://my-mac.local:8767/", "https://192.168.0.20/", "file:///home/operator/rover/extras/joystick/dist/index.html", "https://claude.ai/artifact/x", "http://example.com/", "http://8.8.8.8/", "http://[fe80::1]/"]) {
    assert.ok(!servedOnNetwork(new URL(at)), at);
  }
});

// The panel links the app's manifest only where the page could drive the
// rover: over http, from a host the rover lets a page in from. The host is
// read from each origin as protocol::originAllowed() reads it, so that the
// cases a browser would never hand the page (it writes every address in
// full) are held to the firmware's answer too.
test("servedHere or servedOnNetwork holds only where the rover lets the page in: the origins the firmware's tests check", () => {
  const page = loadPage();
  const servedHere: (at: Where) => boolean = page.evalIn("servedHere");
  const servedOnNetwork: (at: Where) => boolean = page.evalIn("servedOnNetwork");
  const whereOf = (origin: string): Where | null => {
    const scheme = origin.indexOf("://");
    if (scheme < 0) return null;
    const rest = origin.slice(scheme + 3);
    const end = rest.startsWith("[") ? rest.indexOf("]") + 1 : rest.search(/[:/]|$/);
    return { protocol: `${origin.slice(0, scheme)}:`, hostname: rest.slice(0, end).toLowerCase() };
  };
  const { allowed, refused } = vectors("origins.json") as { allowed: string[]; refused: string[] };
  assert.ok(allowed.length > 0 && refused.length > 0, "origins.json as this test reads it");
  let http = 0;
  for (const [origins, letIn] of [[allowed, true], [refused, false]] as const) {
    for (const origin of origins) {
      const at = whereOf(origin);
      const linked = at !== null && (servedHere(at) || servedOnNetwork(at));
      if (at?.protocol === "http:") http++;
      assert.equal(linked, letIn && at?.protocol === "http:", origin);
    }
  }
  assert.ok(http >= 20, `${http} origins over http`);
});

test("a page opened from disk, or served from a host the rover refuses or over https, registers no service worker, links no manifest and says nothing", () => {
  for (const served of [undefined, "http://example.com/", "https://192.168.0.20/", "https://my-mac.local:8767/"]) {
    const page = loadPage(served === undefined ? {} : { served });
    assert.deepEqual(page.registered, [], served);
    assert.deepEqual(links(page), [], served);
    assert.equal(page.$("panelServed").hidden, true, served);
  }
});

test("a page served to the local network links the manifest and icon at once, registers no service worker, and says it opens only while served", () => {
  for (const served of [ON_NETWORK, "http://192.168.0.20:8767/"]) {
    const page = loadPage({ served });
    assert.deepEqual(page.registered, [], `${served}: no secure context, so no worker`);
    assert.deepEqual(links(page), ["manifest manifest.webmanifest", "apple-touch-icon apple-touch-icon-180x180.png"], served);
    const note = page.$("panelServed");
    assert.equal(note.hidden, false, served);
    assert.match(note.textContent, /opens only while that computer serves it \(npm run serve:lan\)/);
    // Beside the firmware's password field, which a page served in this
    // one's place could take.
    assert.match(note.textContent, /Update the rover's firmware from that computer, not here/);
    assert.equal(page.$("panelNewer").hidden, true, served);
    assert.deepEqual(page.errors, [], served);
  }
});

test("a page served from this computer registers the service worker at once, and links the manifest and icon once it is registered", () => {
  for (const served of [SERVED, "http://127.0.0.2:8767/"]) {
    const page = loadPage({ served });
    const options = registration(page);
    assert.equal(options.immediate, true, served);
    assert.deepEqual(links(page), [], `${served}: nothing linked before the worker is in`);
    options.onRegisteredSW?.("sw.js", undefined);
    assert.deepEqual(links(page), ["manifest manifest.webmanifest", "apple-touch-icon apple-touch-icon-180x180.png"], served);
    assert.equal(page.$("panelServed").hidden, true, `${served}: it keeps its copy, so nothing is said of the network`);
  }
});

// The plugin says a first install is ready to work offline: no newer build
// waits then, so Options says nothing.
test("a worker registered, or installed for the first time, says nothing of a newer build", () => {
  const page = loadPage({ served: SERVED });
  const options = registration(page);
  options.onRegisteredSW?.("sw.js", undefined);
  options.onOfflineReady?.();
  assert.equal(page.$("panelNewer").hidden, true);
});

test("a newer build served to the app is said under This panel, and never reloads the page", () => {
  for (const event of ["onNeedRefresh", "onNeedReload"] as const) {
    const page = loadPage({ served: SERVED });
    const newer = page.$("panelNewer");
    assert.equal(newer.hidden, true, "nothing to say yet");
    registration(page)[event]?.();
    assert.equal(newer.hidden, false, event);
    assert.match(newer.textContent, /close every window of this panel, then open it again/);
    // registerSW's updater would end the newer worker's wait, and reload.
    assert.equal(page.updatesForced, 0, `${event}: the newer worker told to take over`);
    assert.deepEqual(page.errors, []);
  }
});

test("a service worker that cannot be registered is reported, and the panel goes on", () => {
  const page = loadPage({ served: SERVED });
  const fault = new Error("The worker's script could not be fetched.");
  registration(page).onRegisterError?.(fault);
  assert.deepEqual(page.errors, [fault]);
  assert.deepEqual(links(page), []);
});
