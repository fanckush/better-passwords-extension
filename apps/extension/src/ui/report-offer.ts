// Where the popup speaks of reports by itself (docs/reports.md): the way to report the page it's on,
// up top right after a fill that did nothing, and the news that a page the user reported is fixed.

import "./report-page.css";
import { language, t } from "../i18n.ts";
import type { ReportNews } from "../messages.ts";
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

/** A page the user reported works now, until they put it away. */
export function fixedReport(site: string, dismiss: () => void): HTMLElement {
  const close = h("button", { class: "report-dismiss", type: "button", ariaLabel: t("done") }, icon(CANCEL));
  const card = h(
    "section",
    { class: "card report-fixed" },
    icon(CHECK),
    h(
      "div",
      {},
      h("h2", { textContent: t("report_fixed_title", { site }) }),
      h("p", { textContent: t("report_fixed") }),
    ),
    close,
  );
  close.addEventListener("click", () => {
    card.remove();
    dismiss();
  });
  return card;
}
