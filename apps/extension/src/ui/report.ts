// A way to report a problem from inside the extension, for people who found it in a store and
// never saw the repository: email first, since GitHub's bug form asks most of them to sign in.
// Both are pre-filled with versions only; nothing is sent until the user sends it. The report itself
// is in English, for the developer; only the line offering it is in the user's language.

import { DISPLAY_NAME, REPO_URL, SUPPORT_EMAIL } from "../config.ts";
import { t, tNodes } from "../i18n.ts";
import type { ReportDetails } from "../report/types.ts";
import { h } from "./h.ts";

const WARNING = "Please never include passwords, pairing codes or screenshots showing them.";

/** The pre-filled bug form and email. The query keys are the field ids in .github/ISSUE_TEMPLATE/bug.yml. */
export function reportLinks(details: ReportDetails): { github: string; email: string } {
  const form = new URLSearchParams({ template: "bug.yml" });
  for (const [key, value] of Object.entries(details)) if (value) form.set(key, value);

  const lines = [
    ["Extension version", details.version],
    ["Browser", details.browser],
    ["System", details.os],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`);
  const body = ["What happened, and what did you expect?", "", "", "---", ...lines, "", WARNING].join("\n");
  // URLSearchParams encodes spaces as "+", which mail apps show as is
  const mail = `subject=${encodeURIComponent(`${DISPLAY_NAME}: problem report`)}&body=${encodeURIComponent(body)}`;

  return { github: `${REPO_URL}/issues/new?${form}`, email: `mailto:${SUPPORT_EMAIL}?${mail}` };
}

/** Chromium's User-Agent Client Hints; the user-agent string itself always says macOS 10.15.7. */
interface UADataValues {
  platform?: string;
  platformVersion?: string;
  fullVersionList?: { brand: string; version: string }[];
}
type UAData = { getHighEntropyValues(hints: string[]): Promise<UADataValues> };

/** Reads the details this browser exposes; whatever it can't read is left out. */
export async function reportDetails(): Promise<ReportDetails> {
  const details: ReportDetails = {};
  try {
    details.version = browser.runtime.getManifest().version;
  } catch {
    // left for the user to fill in
  }
  if (import.meta.env.FIREFOX) {
    try {
      const runtime = browser.runtime as unknown as { getBrowserInfo(): Promise<{ name: string; version: string }> };
      const { name, version } = await runtime.getBrowserInfo();
      details.browser = `${name} ${version}`;
    } catch {
      // left for the user to fill in
    }
    return details;
  }
  try {
    const uaData = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
    const values = await uaData?.getHighEntropyValues(["fullVersionList", "platformVersion"]);
    // the browser's own brand, not Chromium or the made-up "Not A Brand" entries
    const brands = values?.fullVersionList ?? [];
    const brand =
      brands.find((b) => !/not.a.brand|^chromium$/i.test(b.brand)) ?? brands.find((b) => b.brand === "Chromium");
    if (brand) details.browser = `${brand.brand} ${brand.version}`;
    if (values?.platform === "macOS" && values.platformVersion) details.os = `macOS ${values.platformVersion}`;
    // Windows reports 13 and up for Windows 11, and 1 to 10 for Windows 10
    if (values?.platform === "Windows" && values.platformVersion) {
      details.os = Number.parseInt(values.platformVersion, 10) >= 13 ? "Windows 11" : "Windows 10";
    }
  } catch {
    // left for the user to fill in
  }
  return details;
}

/** This browser's own name ("Ardia", "Google Chrome"), without its version; undefined if it doesn't say. */
export async function browserName(): Promise<string | undefined> {
  const browser = (await reportDetails()).browser;
  return browser?.replace(/\s+[\d.]+$/, "") || undefined;
}

function links(emailText: string): { github: HTMLAnchorElement; email: HTMLAnchorElement } {
  const plain = reportLinks({});
  const github = h("a", { href: plain.github, target: "_blank", rel: "noopener", textContent: t("report_github") });
  // the address on hover, for anyone without a mail app to open
  const email = h("a", { href: plain.email, title: SUPPORT_EMAIL, textContent: emailText });
  // the links work right away; they gain the details as soon as those are read
  void reportDetails().then((details) => {
    const full = reportLinks(details);
    github.href = full.github;
    email.href = full.email;
  });
  return { github, email };
}

/** "Something wrong? Email the developer or report it on GitHub." */
export function reportProblem(): HTMLElement {
  return h("p", { class: "report" }, ...tNodes("report_problem", links(t("report_email"))));
}

/** The same under "Report this page", for what isn't about the page. */
export function reportSomethingElse(): HTMLElement {
  return h("p", { class: "report" }, ...tNodes("report_something_else", links(t("report_email"))));
}

/** On a website: "Something wrong? Report this page or email the developer." */
export function reportProblemOnPage(reportPage: () => void): HTMLElement {
  const page = h("button", { class: "link", type: "button", textContent: t("report_page") });
  page.addEventListener("click", reportPage);
  const { email } = links(t("report_email_developer"));
  return h("p", { class: "report" }, ...tNodes("report_problem_page", { page, email }));
}
