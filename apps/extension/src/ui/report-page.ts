// "Report this page" in the popup (docs/reports.md), in three steps: what's wrong, picked from a short
// list, with a note in the user's own words (needed for "Something else"); what to send, the page's
// form or just the note, each drawn as it is; and thanks, with what happens next. Having to unlock too
// often isn't about the page: there's no choice then, only what goes.

import "./modes.css";
import "./report-page.css";
import { t } from "../i18n.ts";
import { MAX_NOTE, type Problem, type ReportedFrame } from "../report/types.ts";
import { h } from "./h.ts";
import { CHECK, CHEVRON_BACK, icon, SHIELD, svgMarkup } from "./icons.ts";
import { reportWantReply } from "./report.ts";
import { drawnFields, formDrawing, noteDrawing } from "./report-form.ts";

const CHOICES: Record<Problem, string> = {
  "no-suggestions": t("report_no_suggestions"),
  "wrong-suggestions": t("report_wrong_suggestions"),
  "wrong-fill": t("report_wrong_fill"),
  "no-fill": t("report_no_fill"),
  covered: t("report_covered"),
  "not-saved": t("report_not_saved"),
  unlock: t("report_unlock"),
  other: t("report_another_problem"),
};

export interface ReportPageOptions {
  /** The page's site, as the popup names it. */
  site: string;
  /** Chosen already, by how the user got here. */
  problem?: Problem | undefined;
  /** The page's copy, as it would be sent. */
  page: Promise<ReportedFrame[]>;
  /** Whether the browser asks before the page goes out. */
  willAsk: Promise<boolean>;
  /** Sends it, with the page's copy or without: false if the user didn't allow it, and fails if it didn't arrive. */
  send(problem: Problem, note: string, page: Promise<ReportedFrame[]> | undefined): Promise<false | SentAnswer>;
  back(): void;
  done(): void;
}

export interface SentAnswer {
  /** The popup can say how it ends. */
  followed: boolean;
}

/** The screen, which goes from step to step by itself. */
export function reportPage({ site, problem, page, willAsk, send, back, done }: ReportPageOptions): HTMLElement {
  const screen = h("div", { class: "report-screen" });
  const go = (step: HTMLElement[], focus: HTMLElement | null | undefined) => {
    screen.replaceChildren(...step);
    // (each screen starts at its top, whatever the last one was scrolled to)
    document.documentElement.scrollTop = 0;
    focus?.focus();
  };
  const what = whatStep(site, problem, back, () => {
    if (what.chosen() === "unlock") go(unlocking.parts, unlocking.submit);
    else go(which.parts(what.note.value), which.first());
  });
  const toWhat = () => go(what.parts, what.first());
  const sent = ({ followed }: SentAnswer) => {
    // (having to unlock isn't the site's to fix)
    const { parts, close } = sentStep(what.chosen() === "unlock" ? undefined : site, followed, done);
    go(parts, close);
  };
  const which = whichStep({
    page,
    willAsk,
    back: toWhat,
    send: (withPage) => send(what.chosen() as Problem, what.note.value, withPage ? page : undefined),
    sent,
  });
  const unlocking = unlockStep({ back: toWhat, send: () => send("unlock", what.note.value, undefined), sent });
  screen.append(...what.parts);
  return screen;
}

function backButton(back: () => void): HTMLButtonElement {
  const button = h("button", { class: "back", type: "button" }, icon(CHEVRON_BACK), t("back"));
  button.addEventListener("click", back);
  return button;
}

/** What's wrong, and the user's note. */
function whatStep(site: string, problem: Problem | undefined, back: () => void, next: () => void) {
  const submit = h("button", { class: "primary", type: "submit", textContent: t("continue") });
  const title = h("h1", { class: "report-title", textContent: t("report_page_title", { site }) });
  const choices = h(
    "fieldset",
    { class: "card report-choices", attrs: { "aria-label": title.textContent ?? "" } },
    ...Object.entries(CHOICES).map(([value, text]) =>
      h("label", {}, h("input", { type: "radio", name: "problem", value, checked: value === problem }), text),
    ),
  );
  const note = h("textarea", { class: "report-note", name: "note", rows: 3, maxLength: MAX_NOTE });
  const form = h("form", { class: "report-step" }, choices, note, h("div", { class: "actions end" }, submit));
  const chosen = () => choices.querySelector<HTMLInputElement>("input:checked")?.value as Problem | undefined;
  // "Something else" says nothing by itself: the note is what's wrong then
  const ready = () => {
    const other = chosen() === "other";
    const words = other ? t("report_note_required") : t("report_note_optional");
    note.placeholder = words;
    note.setAttribute("aria-label", words);
    note.required = other;
    submit.disabled = chosen() === undefined || (other && note.value.trim() === "");
  };
  ready();
  choices.addEventListener("change", ready);
  note.addEventListener("input", ready);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!submit.disabled) next();
  });
  return {
    parts: [backButton(back), title, form, reportWantReply()] as HTMLElement[],
    note,
    chosen,
    first: () => choices.querySelector<HTMLInputElement>("input:checked") ?? choices.querySelector("input"),
  };
}

/** What to send: the page's form with the note, or the note alone. */
function whichStep(options: {
  page: Promise<ReportedFrame[]>;
  willAsk: Promise<boolean>;
  back(): void;
  send(withPage: boolean): Promise<false | SentAnswer>;
  sent(answer: SentAnswer): void;
}) {
  const card = (value: "page" | "note", name: string, detail: string, drawing: HTMLElement) =>
    h(
      "label",
      { class: "mode-card" },
      h("input", { type: "radio", name: "send", value, checked: value === "page" }),
      drawing,
      h("span", { class: "mode-check" }, icon(CHECK)),
      value === "page" ? h("span", { class: "sent-recommended", textContent: t("recommended") }) : null,
      h(
        "span",
        { class: "mode-text" },
        h("span", { class: "mode-name", textContent: name }),
        h("span", { class: "mode-detail", textContent: detail }),
      ),
    );
  const title = h("h1", { textContent: t("report_send_title") });
  const pageCard = card("page", t("report_with_page"), t("report_with_page_detail"), formDrawing("reading"));
  const noteCard = card("note", t("report_without_page"), t("report_without_page_detail"), noteDrawing(""));
  const cards = h(
    "fieldset",
    { class: "mode-choice report-send", attrs: { "aria-label": title.textContent ?? "" } },
    pageCard,
    noteCard,
  );
  void options.page
    .then(drawnFields)
    .catch(() => [])
    .then((fields) => pageCard.querySelector(".sent-drawing")?.replaceWith(formDrawing(fields)));

  // (asked of the note's card: in any doubt, the page stays out)
  const alone = noteCard.querySelector("input") as HTMLInputElement;
  const withPage = () => !alone.checked;
  // the browser's own prompt says little, so it's announced
  const asks = h("p", { class: "hint report-asks", textContent: t("report_browser_asks"), hidden: true });
  let willAsk = false;
  const announce = () => {
    asks.hidden = !(willAsk && withPage());
  };
  void options.willAsk.then((ask) => {
    willAsk = ask;
    announce();
  });
  cards.addEventListener("change", announce);

  const { goBack, form } = sendForm({
    above: [cards, promise(t("report_never_sent")), hint(t("report_may_ask")), asks],
    lock: (on) => {
      cards.disabled = on;
    },
    back: options.back,
    send: () => options.send(withPage()),
    sent: options.sent,
  });
  return {
    parts(note: string): HTMLElement[] {
      noteCard.querySelector(".sent-drawing")?.replaceWith(noteDrawing(note));
      return [goBack, title, form];
    },
    first: () => cards.querySelector<HTMLInputElement>("input:checked"),
  };
}

/** Having to unlock too often: says what goes, as there's nothing to choose. */
function unlockStep(options: { back(): void; send(): Promise<false | SentAnswer>; sent(answer: SentAnswer): void }) {
  // (Firefox would ask for how the sessions ended, as it does for a page: there, only the note goes)
  const sends = import.meta.env.FIREFOX ? [] : [promise(t("report_unlock_sends"))];
  const { goBack, form, submit } = sendForm({
    ...options,
    above: [...sends, hint(t("report_may_ask_unlock"))],
    lock: () => {},
  });
  return { parts: [goBack, h("h1", { textContent: CHOICES.unlock }), form] as HTMLElement[], submit };
}

const promise = (text: string) =>
  h("p", { class: "hint report-never" }, icon(SHIELD), h("span", { textContent: text }));
const hint = (text: string) => h("p", { class: "hint", textContent: text });

/** The form that sends, whatever is `above` its button. `lock` holds what's chosen there while it does. */
function sendForm(options: {
  above: HTMLElement[];
  lock(on: boolean): void;
  back(): void;
  send(): Promise<false | SentAnswer>;
  sent(answer: SentAnswer): void;
}) {
  const submit = h("button", { class: "primary", type: "submit", textContent: t("send") });
  const failed = h("p", { class: "error", attrs: { role: "alert" }, hidden: true, textContent: t("report_failed") });
  const goBack = backButton(options.back);
  const actions = h("div", { class: "actions end" }, submit);
  const form = h("form", { class: "report-step" }, ...options.above, failed, actions);
  const busy = (on: boolean) => {
    submit.disabled = on;
    goBack.disabled = on;
    options.lock(on);
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    failed.hidden = true;
    // (called right in the click: Firefox asks for its permission only while handling one)
    const sending = options.send();
    busy(true);
    sending.then(
      (answer) => (answer ? options.sent(answer) : busy(false)),
      () => {
        busy(false);
        failed.hidden = false;
        submit.textContent = t("try_again");
      },
    );
  });
  return { goBack, form, submit };
}

/** A ring that closes round a check. */
function ring(): SVGSVGElement {
  const circle = (name: string) =>
    `<circle class="${name}" cx="60" cy="60" r="42" pathLength="360" transform="rotate(-90 60 60)"/>`;
  const sparks = Array.from(
    { length: 12 },
    (_, i) => `<line class="spark" x1="60" y1="8" x2="60" y2="3" transform="rotate(${i * 30} 60 60)"/>`,
  );
  const el = svgMarkup(
    "0 0 120 120",
    [
      circle("ring-track"),
      circle("ring-arc"),
      ...sparks,
      '<path class="ring-check" pathLength="1" d="M44 61.5 55.5 73 77 49.5"/>',
    ].join(""),
  );
  el.classList.add("sent-ring");
  return el;
}

/**
 * Sent: thanks, and what happens next. `site`: whose page it was about, if it was. `followed`: the
 * popup can say how it ends.
 */
export function sentStep(site: string | undefined, followed: boolean, done: () => void) {
  const close = h("button", { class: "primary", type: "button", textContent: t("done") });
  close.addEventListener("click", done);
  const step = (state: string, name: string, when = "") =>
    h(
      "li",
      { class: state },
      h("span", { class: "step-dot" }),
      h("span", { class: "step-name", textContent: name }),
      when ? h("span", { class: "step-when", textContent: when }) : null,
    );
  const parts: HTMLElement[] = [
    h(
      "div",
      { class: "report-sent", attrs: { role: "status" } },
      ring(),
      h("h1", { textContent: t("report_thanks_title") }),
      site === undefined ? null : h("p", { textContent: t("report_thanks", { site }) }),
    ),
    h(
      "ol",
      { class: "card report-steps" },
      step("is-done", t("report_step_sent"), t("report_step_sent_when")),
      step("is-next", t("report_step_checked")),
      followed ? step("", t("report_will_tell")) : null,
    ),
    h("div", { class: "actions end" }, close),
  ];
  return { parts, close };
}
