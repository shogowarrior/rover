// The screen, on the real page against fake-dom.ts's DOM, WebSocket and
// clock: kept awake while the operator may need it (src/wakelock.ts), and
// full screen from Options (src/fullscreen.ts).
//
// Each test makes many small checks and reports every one that failed, not
// only the first, so one run shows the whole of a regression.
import { loadPage, all, flush, connectOpen, toSimulator, title, type Page, type Node_ } from "./fake-dom.ts";
import { telemetry } from "./firmware.ts";
import { checked } from "./harness.ts";
import { bodyOf, cssRules, stylesheet } from "./css.ts";

const { check, test } = checked("screen.test.ts");

/* --- the screen kept awake ------------------------------------------------ */

// What the page asked of navigator.wakeLock: requests, releases, held now.
const locks = (page: Page) => `${page.wakeLock.requests} ${page.wakeLock.releases} ${page.wakeLock.held}`;
// The page hidden, or shown again, as a browser does it: a hidden page's
// locks are let go of by the browser, each saying "release".
function hide(page: Page) {
  page.doc.hidden = true;
  page.wakeLock.drop();
  page.fire(page.doc, "visibilitychange", { bubbles: false });
}
function show(page: Page) {
  page.doc.hidden = false;
  page.fire(page.doc, "visibilitychange", { bubbles: false });
}

// A phone locks its screen after 30 s untouched and an iPad after 2
// minutes, and a locked screen hides the page: that stands down what the
// panel drives, ends a program and the checks, and on iOS takes the link
// with the suspended page, so Stop is out of reach until the operator
// unlocks and connects again (the UI scout, PR 3).
test("the screen: kept awake from Connect, while the link is made, up or stale, and let go once it is down", async () => {
  const page = loadPage({ wakeLock: "ok" });
  await flush();
  check(locks(page) === "0 0 0", `nothing asked at load: ${locks(page)}`);

  page.$("host").value = "10.0.0.7";
  page.fire(page.$("connect"), "click");
  await flush();
  check(locks(page) === "1 0 1", `asked for as the link is made: ${locks(page)}`);
  const ws = page.sockets[page.sockets.length - 1]!;
  ws.serverOpen();
  ws.serverMsg(telemetry({ mode: "MANUAL" }));
  await flush();
  check(locks(page) === "1 0 1", `held, once, while up: ${locks(page)}`);
  page.clock.advance(page.evalIn("Link.STALE_MS") + 100);
  await flush();
  check(page.doc.body.dataset.link === "stale" && locks(page) === "1 0 1", `held while stale: ${page.doc.body.dataset.link} ${locks(page)}`);

  page.fire(page.$("connect"), "click"); // Disconnect
  await flush();
  check(locks(page) === "1 1 0", `let go on Disconnect: ${locks(page)}`);

  const again = connectOpen(page);
  await flush();
  check(locks(page) === "2 1 1", `asked again on the next Connect: ${locks(page)}`);
  again.serverDrop();
  await flush();
  check(locks(page) === "2 2 0", `let go once the link is lost: ${locks(page)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// The browser lets go of the lock as the page hides, and refuses one to a
// hidden page: shown again, the page asks again while it still wants one.
test("the screen: hidden and shown again, asked for again while still wanted, and not after", async () => {
  const page = loadPage({ wakeLock: "ok" });
  const ws = connectOpen(page);
  await flush();
  check(locks(page) === "1 0 1", `linked: ${locks(page)}`);
  hide(page);
  await flush();
  check(locks(page) === "1 1 0", `the browser let go as the page hid: ${locks(page)}`);
  show(page);
  await flush();
  check(locks(page) === "2 1 1", `asked again as it shows: ${locks(page)}`);

  // Wanted while hidden: nothing asked until the page shows.
  hide(page);
  ws.serverDrop();
  connectOpen(page);
  await flush();
  check(locks(page) === "2 2 0", `nothing asked while hidden: ${locks(page)}`);
  show(page);
  await flush();
  check(locks(page) === "3 2 1", `asked as it shows: ${locks(page)}`);

  // No longer wanted: shown again, nothing is asked.
  page.fire(page.$("connect"), "click");
  hide(page);
  show(page);
  await flush();
  check(locks(page) === "3 3 0", `not wanted, not asked: ${locks(page)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// A preview on the simulator needs no link, and the operator watches it.
test("the screen: kept awake through a preview with no link, and let go once it ends", async () => {
  const page = loadPage({ wakeLock: "ok" });
  toSimulator(page);
  await flush();
  check(locks(page) === "0 0 0", `the simulator alone wants nothing: ${locks(page)}`);
  page.evalIn("globalThis.__end = runner.run(async (api) => { await api.wait(60); }, targets.simulator)");
  await flush();
  check(page.evalIn("runner.state") === "running" && locks(page) === "1 0 1", `held while it runs: ${locks(page)}`);
  page.evalIn("runner.abort('Stopped.')");
  await page.evalIn("__end");
  await flush();
  check(page.evalIn("runner.state") === "idle" && locks(page) === "1 1 0", `let go once it ends: ${page.evalIn("runner.state")} ${locks(page)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// Wanted again before a request is answered, or no longer wanted: one
// request, and a lock granted after it was no longer wanted is let go.
test("the screen: a lock granted once no longer wanted is let go at once", async () => {
  const page = loadPage({ wakeLock: "ok" });
  page.$("host").value = "10.0.0.7";
  page.fire(page.$("connect"), "click");
  page.fire(page.$("connect"), "click"); // Cancel, before the request is answered
  await flush();
  check(locks(page) === "1 1 0", `asked once, let go once granted: ${locks(page)}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// A refusal is no fault: headless Chromium refuses a page opened from disk,
// and the screen then sleeps as it always did. A browser without the API (a page
// served over the network is no secure context) is asked nothing.
test("the screen: a refusal, or no API at all, is no fault", async () => {
  const refused = loadPage({ wakeLock: "rejects" });
  connectOpen(refused);
  await flush();
  check(refused.wakeLock.requests === 1 && refused.wakeLock.held === 0, `asked and refused: ${locks(refused)}`);
  check(refused.errors.length === 0, `no fault reported: ${refused.errors}`);
  hide(refused);
  show(refused);
  await flush();
  check(refused.wakeLock.requests === 2 && refused.errors.length === 0, `asked again as it shows, and refused quietly: ${locks(refused)} ${refused.errors}`);

  const none = loadPage({ wakeLock: "none" });
  const ws = connectOpen(none);
  ws.serverMsg(telemetry({ mode: "MANUAL" }));
  hide(none);
  show(none);
  await flush();
  check(locks(none) === "0 0 0" && none.errors.length === 0, `nothing asked, nothing reported: ${locks(none)} ${none.errors}`);
});

/* --- full screen ------------------------------------------------------------ */

// Screen's segments, each segment's word, and which is pressed.
const screenSegments = (page: Page) => page.$("screenChoice").children;
const word = (b: Node_) => all(b).filter((n) => n.getAttribute && n.getAttribute("class") === "segWord").map((n) => n.textContent).join("");
const screenPressed = (page: Page) => screenSegments(page).filter((b) => b.getAttribute("aria-pressed") === "true").map(word).join();
const isInside = (node: Node_, ancestor: Node_) => {
  for (let n: Node_ | null = node; n; n = n.parentNode) if (n === ancestor) return true;
  return false;
};

// On a phone on its side and a tablet the browser's bars take height the
// sticks and the view could have (the UI scout, PR 3). In Options (which
// hangs from the gear, in the top's markup), as the same segmented control
// as every other switch.
test("full screen: Screen, Full | Window, in Options, following the browser", async () => {
  const page = loadPage({ fullscreen: "ok" });
  const row = page.$("screenRow");
  check(!row.hidden && isInside(row, page.$("optionsPanel")), `shown, in Options: hidden ${row.hidden}`);
  check(page.$("screenChoice").getAttribute("class") === "segmented", "the page's segmented control");
  check(screenSegments(page).map(word).join() === "Full,Window", `the segments: ${screenSegments(page).map(word)}`);
  check(screenSegments(page).every((b) => b.tagName === "BUTTON" && /\w/.test(title(b))), "each a button, titled with what it does");
  check(screenPressed(page) === "Window", `Window at load: ${screenPressed(page)}`);

  page.fire(screenSegments(page)[0]!, "click");
  await flush();
  check(page.fullscreen.full && screenPressed(page) === "Full" && page.fullscreen.requests === 1, `Full: ${page.fullscreen.full} ${screenPressed(page)} ${page.fullscreen.requests}`);
  page.fire(screenSegments(page)[0]!, "click");
  await flush();
  check(page.fullscreen.requests === 1 && screenPressed(page) === "Full", `Full again asks nothing: ${page.fullscreen.requests}`);

  // The browser's own way out (Escape).
  page.fullscreen.leave();
  check(screenPressed(page) === "Window", `left by the browser: ${screenPressed(page)}`);

  page.fire(screenSegments(page)[0]!, "click");
  await flush();
  page.fire(screenSegments(page)[1]!, "click");
  await flush();
  check(!page.fullscreen.full && screenPressed(page) === "Window" && page.fullscreen.exits === 1, `Window: ${page.fullscreen.full} ${screenPressed(page)} ${page.fullscreen.exits}`);
  page.fire(screenSegments(page)[1]!, "click");
  await flush();
  check(page.fullscreen.exits === 1 && screenPressed(page) === "Window", `Window again asks nothing: ${page.fullscreen.exits}`);
  check(page.errors.length === 0, `errors ${page.errors}`);
});

// A press shows at once; a request the browser refuses goes back to what is
// so, with no fault: full screen is a convenience.
test("full screen: a refused request goes back to Window, with no fault", async () => {
  const page = loadPage({ fullscreen: "rejects" });
  page.fire(screenSegments(page)[0]!, "click");
  check(screenPressed(page) === "Full", `the press shows at once: ${screenPressed(page)}`);
  await flush();
  check(page.fullscreen.requests === 1 && !page.fullscreen.full && screenPressed(page) === "Window", `refused, back to Window: ${page.fullscreen.requests} ${screenPressed(page)}`);
  check(page.errors.length === 0, `no fault reported: ${page.errors}`);
});

// iPhone Safari has no full screen for a page: no row, rather than a switch
// that does nothing.
test("full screen: no row where the browser offers none", () => {
  const page = loadPage({ fullscreen: "none" });
  check(page.$("screenRow").hidden && screenSegments(page).length === 0, `hidden, empty: ${page.$("screenRow").hidden} ${screenSegments(page).length}`);
  check(/display:\s*none/.test(bodyOf(cssRules(stylesheet("panel.css")), ".options .screenSetting[hidden]")), "hidden for the stylesheet too, which lays the row out as a flex row");
  check(page.errors.length === 0, `errors ${page.errors}`);
});
