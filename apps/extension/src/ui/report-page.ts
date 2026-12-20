// "Report this page" in the popup (docs/reports.md): what's wrong, picked from a short list, and Send.

import "./report-page.css";
import { t } from "../i18n.ts";
import type { Problem } from "../report/types.ts";
import { h } from "./h.ts";
import { CHECK, CHEVRON_BACK, icon } from "./icons.ts";
import { reportSomethingElse } from "./report.ts";

const CHOICES: Record<Problem, string> = {
  "no-suggestions": t("report_no_suggestions"),
  "wrong-suggestions": t("report_wrong_suggestions"),
  "wrong-fill": t("report_wrong_fill"),
  covered: t("report_covered"),
  "not-saved": t("report_not_saved"),
};

export interface ReportPageOptions {
  /** The page's site, as the popup names it. */
  site: string;
  /** Sends it: false if the user didn't allow it (Firefox asks), and fails if it didn't arrive. */
  send(problem: Problem): Promise<boolean>;
  back(): void;
  done(): void;
}

/** The screen's parts, top to bottom. */
export function reportPage({ site, send, back, done }: ReportPageOptions): HTMLElement[] {
  const goBack = h("button", { class: "back", type: "button" }, icon(CHEVRON_BACK), t("back"));
  goBack.addEventListener("click", back);
  const submit = h("button", { class: "primary", type: "submit", textContent: t("send"), disabled: true });
  const failed = h("p", { class: "error", attrs: { role: "alert" }, hidden: true, textContent: t("report_failed") });
  const title = h("h1", { class: "report-title", textContent: t("report_page_title", { site }) });
  const choices = h(
    "fieldset",
    { class: "card report-choices", attrs: { "aria-label": title.textContent ?? "" } },
    ...Object.entries(CHOICES).map(([value, text]) =>
      h("label", {}, h("input", { type: "radio", name: "problem", value }), text),
    ),
  );
  choices.addEventListener("change", () => {
    submit.disabled = false;
  });
  const form = h(
    "form",
    { class: "padded" },
    choices,
    h("p", { class: "hint", textContent: t("report_page_note") }),
    failed,
    h("div", { class: "actions end" }, submit),
  );
  form.style.padding = "0";

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const problem = new FormData(form).get("problem") as Problem | null;
    if (!problem || submit.disabled) return;
    failed.hidden = true;
    submit.disabled = true;
    choices.disabled = true;
    const again = () => {
      submit.disabled = false;
      choices.disabled = false;
    };
    // (called right in the click: Firefox asks for its permission only while handling one)
    send(problem).then(
      (sent) => (sent ? showSent() : again()),
      () => {
        again();
        failed.hidden = false;
        submit.textContent = t("try_again");
      },
    );
  });

  const other = reportSomethingElse();
  const showSent = () => {
    const close = h("button", { class: "primary", type: "button", textContent: t("done") });
    close.addEventListener("click", done);
    goBack.remove();
    title.remove();
    other.remove();
    form.replaceWith(
      h("p", { class: "card padded all-set", attrs: { role: "status" } }, icon(CHECK), t("report_sent")),
      h("div", { class: "actions end" }, close),
    );
    close.focus();
  };
  return [goBack, title, form, other];
}
