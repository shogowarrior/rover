/**
 * The page's one way to ask the operator something: a question in its
 * <dialog>, answered with the dialog's own buttons.
 *
 *   new AskDialog({ dialog, text, yes, no })
 *     dialog  the <dialog>, outside the tabs, so no hidden tab can hide it
 *             while it is open.
 *     text    where the question goes.
 *     yes     the button that agrees: each question names its action on it,
 *             and its title says what it answers.
 *     no      Cancel, which has the focus as the dialog opens, so a
 *             reflexive Enter does nothing. Titled NO_TITLE.
 *
 *   ask({ title, text, yes })
 *            show the question: title is the dialog's accessible name, text
 *            the question, yes the agreeing button's label, which its title
 *            (yesTitle) repeats with the question it answers. A promise of
 *            true when that button is pressed; Cancel, Escape, or anything
 *            else that closes the dialog, is false. While a question is
 *            waiting, another is false at once: one question at a time.
 *   open     whether a question is waiting for its answer.
 *
 * Never window.confirm(): desktop Chrome gives its own dialog the focus and
 * sends the window a blur once it has closed, and the blur stands the
 * Driver down (app.ts), so a run the operator had just confirmed stopped at
 * once; and the desktop app's browser pane dismisses native dialogs unseen,
 * so a question asked there was answered no before anyone read it.
 */
export interface AskDialogOptions {
  dialog: HTMLDialogElement;
  text: HTMLElement;
  yes: HTMLButtonElement;
  no: HTMLButtonElement;
}

export interface AskQuestion {
  title: string;
  text: string;
  yes: string;
}

export class AskDialog {
  // Every button on the page says on hover what it does (F8, the owner's
  // ask): these two answered in words alone, untitled (the reviewer's
  // round 1).
  static NO_TITLE = "Cancel (Escape): answer no, and nothing changes.";
  static yesTitle = (yes: string, title: string): string => `${yes}: answer yes to “${title}”`;
  // Before the first question, which names it.
  static YES_TITLE = "Answer yes to the question.";

  #dialog: HTMLDialogElement;
  #text: HTMLElement;
  #yes: HTMLButtonElement;

  constructor({ dialog, text, yes, no }: AskDialogOptions) {
    this.#dialog = dialog;
    this.#text = text;
    this.#yes = yes;
    no.title = AskDialog.NO_TITLE;
    yes.title = AskDialog.YES_TITLE;
    yes.addEventListener("click", () => dialog.close("yes"));
    no.addEventListener("click", () => dialog.close("no"));
  }

  get open(): boolean {
    return this.#dialog.open;
  }

  // Escape closes the dialog with no value, which would leave the last
  // answer standing, so that is cleared first.
  ask({ title, text, yes }: AskQuestion): Promise<boolean> {
    const dialog = this.#dialog;
    if (dialog.open) return Promise.resolve(false);
    dialog.setAttribute("aria-label", title);
    this.#text.textContent = text;
    this.#yes.textContent = yes;
    this.#yes.title = AskDialog.yesTitle(yes, title);
    dialog.returnValue = "";
    return new Promise<boolean>((resolve) => {
      const answered = () => {
        dialog.removeEventListener("close", answered);
        resolve(dialog.returnValue === "yes");
      };
      dialog.addEventListener("close", answered);
      dialog.showModal();
    });
  }
}
