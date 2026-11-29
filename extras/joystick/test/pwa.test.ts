// The page as an app to install (src/pwa.ts): where it registers the
// service worker and links the manifest, and what it does when the worker
// says a newer build waits. The plugin's registerSW is the tests' own
// (pwa-register-stub.ts), whose options a test calls as the plugin would.
import assert from "node:assert/strict";
import { test } from "vitest";
import { loadPage, type Page } from "./fake-dom.ts";

const SERVED = "http://localhost:8767/";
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
  for (const at of ["http://localhost:8767/", "http://127.0.0.1:8767/", "http://[::1]:8767/"]) assert.ok(servedHere(new URL(at)), at);
  for (const at of ["file:///home/operator/rover/extras/joystick/dist/index.html", "https://claude.ai/artifact/x", "http://192.168.0.20:8767/", "https://localhost:8767/", "http://rover.local:8767/"]) {
    assert.ok(!servedHere(new URL(at)), at);
  }
});

test("a page opened from disk registers no service worker and links no manifest", () => {
  const page = loadPage();
  assert.deepEqual(page.registered, []);
  assert.deepEqual(links(page), []);
});

test("a page served from this computer registers the service worker at once, and links the manifest and icon once it is registered", () => {
  const page = loadPage({ served: SERVED });
  const options = registration(page);
  assert.equal(options.immediate, true);
  assert.deepEqual(links(page), [], "nothing linked before the worker is in");
  options.onRegisteredSW?.("sw.js", undefined);
  assert.deepEqual(links(page), ["manifest manifest.webmanifest", "apple-touch-icon apple-touch-icon-180x180.png"]);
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
