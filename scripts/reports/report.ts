// Reads the reports the site's Worker files (apps/site/reports.js) back from their issues, and sorts
// out, without any AI, which are worth a look: docs/reports.md. Everything in a report was written by
// a stranger.

import type { Answer } from "../../apps/extension/src/report/sent.ts";
import type {
  FieldReading,
  PageReport,
  ReportedField,
  ReportedFrame,
  SessionEnd,
  TabEvent,
} from "../../apps/extension/src/report/types.ts";

export type { FieldReading, PageReport, ReportedField, ReportedFrame };

/** An issue and its comments: a site, and each report of it, the oldest first. */
export interface Site {
  number: number;
  title: string;
  labels: string[];
  reports: PageReport[];
}

/**
 * The report in an issue's or comment's text, if there is one: only what the text ends with. A block
 * further up may be part of the reporter's note, made to look like a report.
 */
export function parseReport(text: string): PageReport | undefined {
  const json = /(?:^|\n)```json\n([^\n]*)\n```$/.exec(text.replaceAll("\r", "").trimEnd())?.[1];
  if (!json) return undefined;
  try {
    const report = JSON.parse(json) as PageReport;
    return report.format === 1 && Array.isArray(report.frames) ? report : undefined;
  } catch {
    return undefined;
  }
}

/** What we take each field of a frame's copy for, by its number. */
export type Read = (html: string) => Map<number, FieldReading>;

/** What the reporter's version made of the copy of a field: the page's own reading, unless the copy lost something. */
export const readThen = (field: ReportedField): FieldReading => field.copy ?? field;

export const sameReading = (a: FieldReading, b: FieldReading) =>
  a.kind === b.kind && a.part === b.part && a.unsure === b.unsure && a.signIn === b.signIn;

/** Whether today's detection reads any field of the report otherwise than the reporter's version did. */
export function readsDifferently(report: PageReport, read: Read): boolean {
  return report.frames.some((frame) => {
    if (!frame.html) return false;
    const now = read(frame.html);
    return frame.fields.some((field) => !sameReading(readThen(field), now.get(field.n) ?? {}));
  });
}

export type Verdict =
  /**
   * Nothing to do: the issue can be closed. `fixed`: an earlier change fixed it, which its reporters can
   * be told. `answer`: what else they can be told.
   */
  | { verdict: "close"; why: string; fixed?: true; answer?: Answer }
  /** A person has to look. */
  | { verdict: "needs you"; why: string }
  /** Detection may be at fault: these reports show it, one per form. */
  | { verdict: "try"; reports: PageReport[] };

/** Problems the copy of a form can't show: the browser's list in the way, no offer to save, a fill that did nothing, having to unlock, and whatever the user's note says. */
const BEYOND_MARKUP: ReadonlySet<PageReport["problem"]> = new Set([
  "covered",
  "not-saved",
  "no-fill",
  "unlock",
  "other",
]);

/** What became of the menu of the field the user was in, the last time they got to one of its kind. */
function menuThen(report: PageReport): TabEvent | undefined {
  const field = report.frames.flatMap((frame) => frame.fields).find((of) => of.focused);
  return (report.events ?? []).findLast(
    (event) => event.what === "menu" && event.result !== "moved-on" && (!field || event.kind === field.kind),
  );
}

/** The user's own setting keeps suggestions away, not the page. */
const turnedOff = (report: PageReport) =>
  report.problem === "no-suggestions" && (report.suggestions === "off" || menuThen(report)?.result === "setting-off");

/** Whether how the form is read may be what's wrong: not when nothing came up in a field we knew for what it is. */
const mayBeDetection = (report: PageReport) =>
  !BEYOND_MARKUP.has(report.problem) && !(report.problem === "no-suggestions" && menuThen(report));

/** At most this many different forms of a site go to Claude. */
const MAX_FORMS = 3;

/**
 * What to do about a site's reports. `changedSince`: whether detection has changed since that version
 * of the extension; only then can a different reading mean that the form was fixed.
 */
export function triage(reports: PageReport[], changedSince: (version: string) => boolean, read: Read): Verdict {
  if (reports.length === 0) return { verdict: "close", why: "no report in it" };
  const open = reports.filter((report) => !turnedOff(report));
  if (open.length === 0) {
    return { verdict: "close", why: "suggestions were turned off", answer: { end: "not-ours", cause: "setting" } };
  }
  if (open.every((report) => report.problem === "unlock")) {
    return { verdict: "needs you", why: "about unlocking, not a page" };
  }
  const still = open.filter(
    (report) => !(report.version && changedSince(report.version) && readsDifferently(report, read)),
  );
  if (still.length === 0) return { verdict: "close", why: "detection reads the form differently by now", fixed: true };

  const readable = still.filter((report) => report.frames.some((frame) => frame.html && frame.fields.length > 0));
  if (readable.length === 0) {
    const kept = still.every((report) => report.withoutPage);
    return { verdict: "needs you", why: kept ? "sent without the page" : "no fields were found on the page" };
  }
  // what a form's markup can't show: a fill that went nowhere, or something only the note says
  const detection = readable.filter(mayBeDetection);
  if (detection.length === 0) {
    const event = readable
      .filter((report) => report.problem === "no-suggestions")
      .map(menuThen)
      .findLast(Boolean);
    if (event) return { verdict: "needs you", why: `the field was read as it should be; ${eventText(event)}` };
    return { verdict: "needs you", why: `reported as "${readable[0]?.problem}", which a form's markup doesn't show` };
  }
  const forms = new Map<string, PageReport>();
  // the newest of each
  for (const report of detection.toReversed()) {
    const form = report.frames.map((frame) => frame.html).join("\n");
    if (!forms.has(form)) forms.set(form, report);
  }
  return { verdict: "try", reports: [...forms.values()].slice(0, MAX_FORMS) };
}

/** The ids of `reports`, for the extension to tell their senders they're fixed (its src/report/fixed.json). */
export const idsOf = (reports: PageReport[]) =>
  reports.flatMap((report) => (typeof report.id === "string" && /^[0-9a-f]{16}$/.test(report.id) ? [report.id] : []));

/** The reports of a site that a change to detection fixes: about how a form is read, and showing it. */
export const aboutDetection = (reports: PageReport[]) =>
  reports.filter((report) => mayBeDetection(report) && report.frames.some((frame) => frame.fields.length > 0));

const DETECTION = "apps/extension/src/autofill";
const TESTS = "apps/extension/test/unit";
/** All that a fix may change: field detection, how fields are filled, and the tests of both. */
const FIXABLE = [
  new RegExp(`^${DETECTION}/(fields|card-fields|autofill-blockers|shadow)\\.ts$`),
  new RegExp(`^${DETECTION}/lexicon/[a-z]{2,5}\\.ts$`),
  /^apps\/extension\/src\/fill\.ts$/,
];
const TESTABLE = new RegExp(`^${TESTS}/(fields|card-fields|languages|lexicon|shadow|fill)\\.test\\.ts$`);

/** Sorts what a fix changed; `refused`: what it may not touch. */
export function sortChanges(paths: string[]): { source: string[]; tests: string[]; refused: string[] } {
  const source = paths.filter((path) => FIXABLE.some((allowed) => allowed.test(path)));
  const tests = paths.filter((path) => TESTABLE.test(path));
  return { source, tests, refused: paths.filter((path) => !source.includes(path) && !tests.includes(path)) };
}

/** Text from a report, safe to print: nothing in it that could drive the terminal, or turn its text around. */
export const printable = (text: string) => text.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, "");

/** `text` as one word of a shell command, so nothing in it runs when it's pasted. */
export const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

export const says = (reading: FieldReading) =>
  [reading.kind ?? "nothing", reading.part, reading.unsure && "unsure", reading.signIn && "may sign in"]
    .filter(Boolean)
    .join(", ");

const eventText = (event: TabEvent) =>
  event.what === "passkey"
    ? `passkey: ${event.result}`
    : `${event.kind} menu: ${event.result}${event.offered ? ` (${event.offered})` : ""}`;
const sessionText = ({ provider, why, lasted, ago }: SessionEnd) =>
  `${provider}: ${why}, unlocked for ${lasted}${ago === undefined ? "" : `, ${ago} h before`}`;

/** A report for a person: what's wrong, and each field, as it was read then and is now. */
export function describe(report: PageReport, read: Read): string {
  const versions = [report.version && `extension ${report.version}`, report.browser, report.os].filter(Boolean);
  const fill = report.lastFill;
  // (a report without the page may say none of these: see `bare` in the extension's send.ts)
  const suggestions =
    report.suggestions && `suggestions ${report.suggestions}${report.unlocked === false ? ", locked" : ""}`;
  const state = [versions.join(", "), suggestions].filter(Boolean);
  const lines = [
    [report.problem, report.url || (report.problem !== "unlock" && "(private address)"), report.again && "(again)"]
      .filter(Boolean)
      .join("  "),
    ...(state.length > 0 ? [state.join("; ")] : []),
    ...(report.withoutPage ? ["sent without the page"] : []),
    ...(fill
      ? [
          `last fill: ${fill.what} from the ${fill.from}, ${[fill.result, fill.why ?? fill.after].filter(Boolean).join(", ")}, ${fill.ago} s before`,
        ]
      : []),
    ...(report.events ?? []).map((event) => `  ${eventText(event)}, ${event.ago} s before`),
    ...(report.sessions ?? []).map((session) => `  ${sessionText(session)}`),
    // the reporter's own words, set apart so they can't pass for ours
    ...(report.note ? ["their note:", ...report.note.split("\n").map((line) => `  │ ${line}`)] : []),
  ];
  for (const frame of report.frames) {
    const notes = [`${frame.width}x${frame.height}`, frame.inactive && "another site's", frame.cut && "cut short"];
    lines.push(`  ${frame.top ? "page" : "frame"} ${frame.url} (${notes.filter(Boolean).join(", ")})`);
    const now = frame.html ? read(frame.html) : undefined;
    for (const field of frame.fields) {
      const today = now?.get(field.n);
      const change = today && !sameReading(readThen(field), today) ? `  now: ${says(today)}` : "";
      const lost = field.copy ? `  (the copy: ${says(field.copy)})` : "";
      lines.push(`  ${field.focused ? "→" : " "} ${field.n}. ${says(field)}${lost}${change}`);
    }
  }
  return printable(lines.join("\n"));
}
