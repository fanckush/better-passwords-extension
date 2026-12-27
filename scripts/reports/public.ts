// The public issue about a report we can't solve alone (docs/reports.md). Nothing of the report is
// published: Claude writes the issue from a brief, made here of a few words of ours, and gets neither
// the report, nor its note, nor the page, nor this project. What it writes is checked, and only opened
// once you've read it.

import type { AskedWhy } from "../../apps/extension/src/report/sent.ts";
import type { PageReport } from "./report.ts";
import { printable } from "./report.ts";

export interface Draft {
  title: string;
  body: string;
}

const PROBLEMS: Record<PageReport["problem"], string> = {
  "no-suggestions": "no suggestions appear in the form's fields",
  "wrong-suggestions": "the suggestions are wrong for the field",
  "wrong-fill": "choosing a suggestion fills the wrong fields",
  "no-fill": "choosing a suggestion fills nothing",
  covered: "the browser's own suggestions are in the way of ours",
  "not-saved": "the extension doesn't offer to save the password",
  unlock: "the password manager has to be unlocked again too often",
  other: "something else, which the developer's own words below say",
};
const FIELDS: Record<string, string> = {
  login: "username and password",
  "new-password": "new password",
  email: "email address",
  "one-time-code": "verification code",
  card: "card",
};
const SAW: Record<string, string> = {
  "never-drew": "our menu didn't load",
  "menu-hidden": "our menu refused to fill, as it looked hidden or had only just appeared",
  cleared: "the page emptied the fields after we filled them",
  changed: "the page changed the fields after we filled them",
  gone: "the page replaced the fields after we filled them",
  "helper-quit": "the connection to Apple's password helper closed",
  "helper-locked": "Apple's password helper asked to be unlocked again",
  itself: "the password manager locked itself",
  "worker-stopped": "the browser stopped the extension in the background",
};

const unique = (values: (string | undefined | false)[]) => [...new Set(values.filter((value) => !!value))] as string[];
/** "Google Chrome 158.0.1" as "Google Chrome": the exact version says more about one person than about the problem. */
const nameOnly = (value: string | undefined) => /^[A-Za-z][A-Za-z ]{1,30}(?= [\d.]+$|$)/.exec(value ?? "")?.[0];

/** The reports a public issue may come from: their senders were told there may be one. */
export const askable = (reports: PageReport[]) => reports.filter((report) => report.askable === true);

/** The site to name, or "" for a problem that has none. Undefined if there's no saying where it is. */
export function siteToName(reports: PageReport[]): string | undefined {
  if (reports.every((report) => report.problem === "unlock")) return "";
  const url = reports.find((report) => report.url)?.url;
  return url && URL.canParse(url) ? new URL(url).hostname : undefined;
}

/** Why no public issue can be made of `reports`, or undefined if one can. */
export function refusal(reports: PageReport[], why: AskedWhy, words: string): string | undefined {
  const usable = askable(reports);
  if (usable.length === 0) return "its senders weren't told that we may ask in public";
  if (siteToName(usable) === undefined) return "it's about a private address";
  if (why !== "unclear" && words === "") return `say in your own words what the ${why} is`;
  if (words === "" && usable.every((report) => report.problem === "other")) {
    return "only their note says what's wrong, and that isn't published: say it in your own words";
  }
  return undefined;
}

/** All that the writer is told. Every value is one of ours, but the site's name and your words. */
export function brief(reports: PageReport[], why: AskedWhy, words: string): string {
  const usable = askable(reports);
  const site = siteToName(usable);
  const events = usable.flatMap((report) => [
    ...(report.events ?? []).map((event) => event.result as string),
    report.lastFill?.result,
    report.lastFill?.after,
    ...(report.sessions ?? []).map((session) => session.why as string),
  ]);
  const kinds = usable.flatMap((report) => report.frames.flatMap((frame) => frame.fields.map((field) => field.kind)));
  const lines: [string, string[]][] = [
    ["Site", site ? [site] : []],
    ["What's wrong", unique(usable.map((report) => PROBLEMS[report.problem]))],
    ["Fields on the form", unique(kinds.map((kind) => kind && FIELDS[kind]))],
    ["What the extension noticed", unique(events.map((event) => event && Object.hasOwn(SAW, event) && SAW[event]))],
    ["Browsers", unique(usable.map((report) => nameOnly(report.browser)))],
    ["Systems", unique(usable.map((report) => nameOnly(report.os)))],
    [
      "Why we ask",
      [{ unclear: "we couldn't reproduce it", question: "we have a question", help: "we need help" }[why]],
    ],
    ["The developer's own words", words ? [words] : []],
  ];
  return lines
    .filter(([, values]) => values.length > 0)
    .map(([name, values]) => `${name}: ${values.join("; ")}`)
    .join("\n");
}

export const WRITER = `You write one public GitHub issue for Better Passwords, a browser extension that fills logins from Apple Passwords, Bitwarden and Strongbox on websites. Someone had a problem with it, and the developer can't solve it alone. People who have the same problem should recognize it and tell us more.

You get a brief: it's all that's known. Use nothing else, and don't guess at causes, people or steps.
- title: at most 80 characters, starting with the site's name if there is one, then the problem.
- body: two or three short sentences in plain words: what goes wrong, and that we ask because of what the brief says. Then a short list of at most four questions whose answers would help with exactly this problem.
- Write as "we". Friendly and plain, no headings, no jargon, no thanks, no apologies.
- Never write about who reported it, when, or how. Never write a link, an address other than the site's name, a mention, or HTML.`;

export const DRAFT = {
  type: "object",
  properties: { title: { type: "string" }, body: { type: "string" } },
  required: ["title", "body"],
  additionalProperties: false,
};

const FOOTER = "Please never post passwords, verification codes, or screenshots that show them.";

/** What's wrong with a draft, or undefined. `notes`: what the senders wrote, none of which may be in it. */
export function wrongWith({ title, body }: Draft, site: string, notes: string[] = []): string | undefined {
  const text = `${title}\n${body}`;
  if (title.trim() === "" || /\n/.test(title) || title.length > 90) return "its title is empty or too long";
  if (body.trim() === "" || body.length > 1_500) return "its text is empty or too long";
  if (printable(text) !== text) return "it has characters that don't show";
  const rest = site ? text.replaceAll(site, "") : text;
  if (/[a-z]+:\/\/|\]\(|\]\[|<[a-z!/]/i.test(rest)) return "it has a link or HTML";
  if (/@/.test(rest)) return "it mentions someone";
  const named = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i.exec(rest)?.[0];
  if (named) return `it names ${named}`;
  const said = plain(text);
  const copied = notes.flatMap(runs).find((run) => said.includes(run));
  if (copied) return `it repeats the reporter's own words: "${copied.trim()}"`;
  return undefined;
}

const RUN = 5;
const plain = (text: string) => ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
/** Every five words in a row. */
function runs(note: string): string[] {
  const words = plain(note).trim().split(" ");
  return words.slice(RUN - 1).map((_, i) => ` ${words.slice(i, i + RUN).join(" ")} `);
}

/** The issue as it's opened. */
export const withFooter = ({ title, body }: Draft): Draft => ({
  title: title.trim(),
  body: `${body.trim()}\n\n${FOOTER}`,
});
