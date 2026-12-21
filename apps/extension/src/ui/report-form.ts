// The small drawings on the two cards of "What do you want to send?" (report-page.ts). The form's shows
// the fields we recognize on the page, by plain names rather than the page's own, and that what's
// typed in them doesn't go.

import { deepQueryAll } from "../autofill/shadow.ts";
import { t } from "../i18n.ts";
import { openCopy } from "../report/replay.ts";
import type { ReportedField, ReportedFrame } from "../report/types.ts";
import { h } from "./h.ts";

const MAX_DRAWN = 2;
const NAMES = {
  username: t("report_username"),
  password: t("save_password"),
  email: t("bw_email"),
  code: t("verification_code"),
  card: t("card"),
};
type Name = keyof typeof NAMES;

function nameOf({ kind }: ReportedField, isPassword: boolean): Name | undefined {
  if (kind === "login") return isPassword ? "password" : "username";
  if (kind === "new-password") return "password";
  return kind === "one-time-code" ? "code" : kind;
}

/** The fields to draw: of the form the user was in, else the first one. None: the page has no form. */
export function drawnFields(frames: ReportedFrame[]): Name[] {
  const frame =
    frames.find((of) => of.fields.some((field) => field.focused)) ?? frames.find((of) => of.fields.length > 0);
  if (!frame) return [];
  const passwords = new Set(
    deepQueryAll(openCopy(frame.html), "input[type=password][data-field]").map((el) => el.getAttribute("data-field")),
  );
  const names = frame.fields.map((field) => nameOf(field, passwords.has(String(field.n))));
  const known = [...new Set(names.filter((name) => name !== undefined))].slice(0, MAX_DRAWN);
  // a form we recognize nothing in, which may be what's wrong with it: any form, then
  return known.length > 0 ? known : ["username", "password"];
}

/** The page's form, once it's read; until then, its outline. */
export function formDrawing(fields: Name[] | "reading"): HTMLElement {
  if (fields.length === 0) {
    return h("span", { class: "sent-drawing" }, h("span", { class: "sent-nothing", textContent: t("report_no_form") }));
  }
  const reading = fields === "reading";
  const names: Name[] = reading ? ["username", "password"] : fields;
  return h(
    "span",
    { class: reading ? "sent-drawing reading" : "sent-drawing" },
    h(
      "span",
      { class: "sent-form" },
      ...names.flatMap((name) => [
        h("span", { class: "sent-label", textContent: NAMES[name] }),
        h("span", { class: "sent-field", textContent: t("report_value_left_out") }),
      ]),
      h("span", { class: "sent-button", textContent: t(names.includes("username") ? "sign_in" : "continue") }),
    ),
  );
}

/** The user's own note, on a slip of paper; lines in its place while there's none. */
export function noteDrawing(note: string): HTMLElement {
  const text = note.trim();
  const lines = () => [1, 2, 3].map(() => h("span", { class: "sent-line" }));
  return h(
    "span",
    { class: "sent-drawing" },
    h("span", { class: "sent-note" }, ...(text ? [h("span", { dir: "auto", textContent: text })] : lines())),
  );
}
