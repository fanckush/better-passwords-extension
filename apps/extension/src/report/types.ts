// A report of a page whose forms we get wrong ("Report this page" in the popup, docs/reports.md):
// what the extension sends, the site's Worker files (apps/site/reports.js checks the same shape),
// and scripts/reports/ reads back.

import type { CardPart } from "../autofill/card-fields.ts";
import type { FieldKind } from "../autofill/fields.ts";

/**
 * What the user says is wrong. "unlock": has to unlock too often, which has nothing to do with the
 * page they're on. "other": something else, which their note says.
 */
export const PROBLEMS = [
  "no-suggestions",
  "wrong-suggestions",
  "wrong-fill",
  "no-fill",
  "covered",
  "not-saved",
  "unlock",
  "other",
] as const;
export type Problem = (typeof PROBLEMS)[number];

/** A note's most characters: the user's own words about what's wrong. */
export const MAX_NOTE = 1_000;

/** What was filled last in the tab (see last-fill.ts). */
export const FILLED = ["login", "password", "email", "code", "card"] as const;
/** How it ended: as the fill answered, "error" if it failed, "other" for an answer not listed here. */
export const FILL_RESULTS = [
  "filled",
  "menu-hidden",
  "no-fields",
  "origin-mismatch",
  "needs-password",
  "error",
  "other",
] as const;

/**
 * Why a menu wasn't trusted with a fill ("menu-hidden"): it had closed or moved to another field, the
 * page's style hides it, it's too small, out of the window, below another top-layer element, or under
 * something, or it had only just appeared or moved.
 */
export const HIDDEN_REASONS = ["menu-gone", "style", "size", "off-screen", "top-layer", "covered", "too-soon"] as const;
export type HiddenReason = (typeof HIDDEN_REASONS)[number];

/** What became of the values a second after a fill: still there, emptied, changed, or their fields gone. */
export const AFTER_FILL = ["kept", "cleared", "changed", "gone"] as const;
export type AfterFill = (typeof AFTER_FILL)[number];

/** The last fill in the tab, on the page's site: what the user tried just before reporting it. */
export interface LastFill {
  what: (typeof FILLED)[number];
  from: "menu" | "popup";
  result: (typeof FILL_RESULTS)[number];
  /** Why, of a "menu-hidden". */
  why?: HiddenReason;
  /** Of a "filled" from the menu, unless the page went on before that could be seen. */
  after?: AfterFill;
  /** Seconds before the report. */
  ago: number;
}

/**
 * What became of a field's menu once the user got to the field (docs/reports.md says what each means).
 * "click-ignored": a click in an open menu that the browser didn't show for long enough.
 */
export const MENU_RESULTS = [
  "opened",
  "empty",
  "nothing-saved",
  "never-drew",
  "setting-off",
  "has-text",
  "dismissed",
  "browser-list",
  "no-codes",
  "no-cards",
  "no-account",
  "insecure",
  "moved-on",
  "click-ignored",
] as const;
export type MenuResult = (typeof MENU_RESULTS)[number];

/** What an open menu offered. */
export const MENU_OFFERS = ["logins", "generate", "email", "codes", "cards", "locked", "setup"] as const;

/** What became of a page's passkey request (docs/reports.md says what each means). */
export const PASSKEY_RESULTS = [
  "in-menu",
  "asked",
  "used",
  "saved",
  "dismissed",
  "user-elsewhere",
  "none",
  "not-ours",
  "ended-by-page",
  "error",
] as const;
export type PasskeyResult = (typeof PASSKEY_RESULTS)[number];

/** Something we did, or didn't do, on the page before the report: only words from the lists above. */
export type TabEvent = { ago: number } & (
  | { what: "menu"; kind: FieldKind; result: MenuResult; offered?: (typeof MENU_OFFERS)[number] }
  | { what: "passkey"; result: PasskeyResult }
);
export const MAX_EVENTS = 12;

/** Why a password manager that was unlocked no longer is (docs/reports.md says what each means). */
export const SESSION_ENDS = [
  "user",
  "screen-lock",
  "update",
  "itself",
  "helper-quit",
  "helper-locked",
  "browser-restart",
  "worker-stopped",
] as const;
export type SessionEndReason = (typeof SESSION_ENDS)[number];
export const PROVIDERS = ["apple", "bitwarden", "strongbox"] as const;
export const LASTED = ["minutes", "hours", "days"] as const;
export const MAX_SESSIONS = 20;

export interface SessionEnd {
  provider: (typeof PROVIDERS)[number];
  why: SessionEndReason;
  /** How long it had been unlocked: under an hour, under a day, or longer. */
  lasted: (typeof LASTED)[number];
  /** Hours before the report, in whole. Only in a report about unlocking. */
  ago?: number;
}

/** What we take a field for. Nothing at all: a field that gets no suggestions. */
export interface FieldReading {
  kind?: FieldKind;
  part?: CardPart;
  /** A password field that may be a sign-up's (see isUnsurePasswordField). */
  unsure?: true;
  /** An email field that may sign in (see maySignIn). */
  signIn?: true;
}

export interface ReportedField extends FieldReading {
  /** Its `data-field` in the frame's HTML. */
  n: number;
  /** The field the user was in. */
  focused?: true;
  /** What the cleaned copy makes of it, where that isn't what the page does: the copy lost something. */
  copy?: FieldReading;
}

export interface ReportedFrame {
  /** Without its query; empty for a local or private address. */
  url: string;
  /** The page itself, not a frame in it. */
  top?: true;
  width: number;
  height: number;
  /** We don't run here: a frame of another site (see frameOriginToFill). */
  inactive?: true;
  /** The cleaned copy of its forms (see clean.ts). */
  html: string;
  /** The copy was too long, and something was left out. */
  cut?: true;
  fields: ReportedField[];
}

/** What a report says besides the page: versions, and whether suggestions could show at all. */
export interface ReportDetails {
  version?: string;
  browser?: string;
  /** The operating system and its version, as in "macOS 26.1.0" or "Windows 11". */
  os?: string;
}

export interface PageReport extends ReportDetails {
  format: 1;
  problem: Problem;
  /** The page's address, as in ReportedFrame. */
  url: string;
  /** Suggestions open by themselves, only from the icon in the field, or are turned off. */
  suggestions?: "on" | "icon" | "off";
  /** At least one password manager was unlocked. */
  unlocked?: boolean;
  /** None: the page couldn't be read, or the user kept it out (`withoutPage`). */
  frames: ReportedFrame[];
  /** The user chose to send no copy of the page. */
  withoutPage?: true;
  /** What the user wrote, with email addresses and numbers replaced (see Mask). */
  note?: string;
  lastFill?: LastFill;
  /** What we did on the site in this tab, the newest last. */
  events?: TabEvent[];
  /** How the last sessions ended, the newest last: for "unlock", and without their times for "other". */
  sessions?: SessionEnd[];
  /** The sender has seen how an earlier report of the site ended. */
  again?: true;
  /** The screen it was sent from said we may ask about the problem in public, naming the site. */
  askable?: true;
  /** Given by the site's Worker, not the extension: names the report once it's fixed (see sent.ts). */
  id?: string;
}
