// A report of a page whose forms we get wrong ("Report this page" in the popup, docs/reports.md):
// what the extension sends, the site's Worker files (apps/site/reports.js checks the same shape),
// and scripts/reports/ reads back.

import type { CardPart } from "../autofill/card-fields.ts";
import type { FieldKind } from "../autofill/fields.ts";

/** What the user says is wrong. */
export const PROBLEMS = ["no-suggestions", "wrong-suggestions", "wrong-fill", "covered", "not-saved"] as const;
export type Problem = (typeof PROBLEMS)[number];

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
  suggestions: "on" | "icon" | "off";
  /** At least one password manager was unlocked. */
  unlocked: boolean;
  /** None: the page couldn't be read. */
  frames: ReportedFrame[];
}
