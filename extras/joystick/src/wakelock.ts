/**
 * The screen kept awake while the operator may need it. A phone locks its
 * screen after 30 s untouched and an iPad after 2 minutes, and a locked
 * screen hides the page: that stands down what the panel drives, ends a
 * program and the checks, and on iOS takes the link with the suspended
 * page, so Stop is out of reach until the operator unlocks and connects
 * again (the UI scout, PR 3). So the page holds a screen wake lock while
 * any reason wants one, and lets go of it once none does. It shows
 * nothing: no control, no word.
 *
 *   new ScreenAwake({ wakeLock, doc })
 *     wakeLock  navigator.wakeLock, or undefined where the browser has
 *               none (a page served over the network is no secure
 *               context, which has none): then nothing is ever asked.
 *     doc       the document: whether it is hidden, and its
 *               visibilitychange.
 *
 *   want(reason, on)  whether reason, any word, wants the screen awake.
 *
 * The browser lets go of the lock as the page hides, and refuses one to a
 * hidden page, so it is asked for again as the page shows while it is
 * still wanted. A refusal is no fault, and is not reported: headless
 * Chromium refuses a page opened from disk, and the screen then sleeps as
 * it always did.
 */

export interface ScreenAwakeOptions {
  wakeLock: WakeLock | undefined;
  doc: Document;
}

export class ScreenAwake {
  #wakeLock: WakeLock | undefined;
  #doc: Document;
  #reasons = new Set<string>();
  #lock: WakeLockSentinel | null = null;
  // A request not yet answered: one at a time, so that two reasons, or a
  // page shown twice, never hold two locks.
  #asking = false;

  constructor({ wakeLock, doc }: ScreenAwakeOptions) {
    this.#wakeLock = wakeLock;
    this.#doc = doc;
    doc.addEventListener("visibilitychange", () => this.#settle());
  }

  want(reason: string, on: boolean): void {
    if (on) this.#reasons.add(reason);
    else this.#reasons.delete(reason);
    this.#settle();
  }

  // Ask for a lock while one is wanted, the page shows and none is held or
  // asked for; let go of the one held once none is wanted.
  #settle(): void {
    const wanted = this.#reasons.size > 0;
    if (wanted && !this.#lock && !this.#asking && this.#wakeLock && !this.#doc.hidden) {
      void this.#ask(this.#wakeLock);
    } else if (!wanted && this.#lock) {
      const lock = this.#lock;
      this.#lock = null;
      lock.release().catch(() => {});
    }
  }

  async #ask(wakeLock: WakeLock): Promise<void> {
    this.#asking = true;
    let lock: WakeLockSentinel;
    try {
      lock = await wakeLock.request("screen");
    } catch {
      return;
    } finally {
      this.#asking = false;
    }
    lock.addEventListener("release", () => {
      if (this.#lock === lock) this.#lock = null;
    });
    this.#lock = lock;
    // No longer wanted while it was asked for: let go of it now.
    this.#settle();
  }
}
