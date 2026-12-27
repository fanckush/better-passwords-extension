// Where the popup speaks of reports by itself (docs/reports.md): the way to report the page it's on,
// up top right after a fill that did nothing, and how the user's reports ended.

import "./report-page.css";
import { REPO_URL } from "../config.ts";
import { language, t } from "../i18n.ts";
import type { ReportNews } from "../messages.ts";
import type { Answer, SiteAnswer } from "../report/sent.ts";
import { h } from "./h.ts";
import { CANCEL, CHECK, CHEVRON_FORWARD, FLAG, icon } from "./icons.ts";

const day = (at: number) => new Intl.DateTimeFormat(language(), { day: "numeric", month: "long" }).format(at);

function offer(lead: string, className: string, report: () => void): HTMLButtonElement {
  const chevron = icon(CHEVRON_FORWARD);
  chevron.classList.add("chevron");
  const button = h(
    "button",
    {
      class: `card report-offer ${className}`,
      type: "button",
      attrs: { "aria-label": t("report_page"), "aria-description": lead },
    },
    icon(FLAG),
    h(
      "span",
      { class: "report-offer-text" },
      h("span", { class: "report-offer-lead", textContent: lead }),
      h("span", { class: "report-offer-action", textContent: t("report_page") }),
    ),
    chevron,
  );
  button.addEventListener("click", report);
  return button;
}

/**
 * The way to report the page. `top`: for the top of the popup, right after a fill that did nothing;
 * else `row`, further down, which also says when the page was reported already.
 */
export function reportOffer(
  news: Pick<ReportNews, "waiting" | "failedFill">,
  report: () => void,
): { top?: HTMLElement; row?: HTMLElement } {
  if (news.failedFill) return { top: offer(t("report_fill_failed"), "failed", report) };
  const lead = news.waiting ? t("report_waiting", { date: day(news.waiting) }) : t("report_offer");
  return { row: offer(lead, "", report) };
}

/** What a report was about: its site, or having to unlock ("", see SentReport). */
const about = (site: string) => site || t("report_about_unlocking");

/** How a report ended, until the user puts it away. */
function outcome(className: string, mark: string, heading: string, text: string, dismiss: () => void) {
  const close = h("button", { class: "report-dismiss", type: "button", ariaLabel: t("done") }, icon(CANCEL));
  const words = h("div", {}, h("h2", { textContent: heading }), h("p", { textContent: text }));
  const card = h("section", { class: `card report-outcome ${className}` }, icon(mark), words, close);
  close.addEventListener("click", () => {
    card.remove();
    dismiss();
  });
  return { card, words };
}

/** What the user reported works now. */
export function fixedReport(site: string, dismiss: () => void): HTMLElement {
  const title = t("report_fixed_title", { site: about(site) });
  return outcome("fixed", CHECK, title, t("report_fixed"), dismiss).card;
}

function answerText(answer: Answer): string {
  if (answer.end === "unclear") return t("report_answer_unclear");
  if (answer.end === "not-ours") {
    return answer.cause === "apple" ? t("report_answer_apple") : t("report_answer_setting");
  }
  if (answer.why === "question") return t("report_answer_question");
  return answer.why === "help" ? t("report_answer_help") : t("report_answer_asked");
}

/**
 * What the user reported ended otherwise: we couldn't reproduce it, ask about it in public, or can't
 * change it. `again` reports it another time, where that can be done from here.
 */
export function answeredReport(
  { site, answer }: SiteAnswer,
  { again, dismiss }: { again?: (() => void) | undefined; dismiss: () => void },
): HTMLElement {
  const { card, words } = outcome("answered", FLAG, about(site), answerText(answer), dismiss);
  const actions: HTMLElement[] = [];
  if (answer.end === "asked") {
    const href = `${REPO_URL}/issues/${answer.issue}`;
    actions.push(h("a", { href, target: "_blank", rel: "noopener", textContent: t("report_open_github") }));
  }
  const unclear = answer.end === "unclear" || (answer.end === "asked" && answer.why === "unclear");
  if (unclear && again) {
    const button = h("button", { class: "link", type: "button", textContent: t("report_again") });
    button.addEventListener("click", again);
    actions.push(button);
  }
  if (actions.length > 0) words.append(h("div", { class: "report-outcome-actions" }, ...actions));
  return card;
}
