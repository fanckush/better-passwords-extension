// What passes between the page script (in the page's own world), our passkey content script, the
// background and the passkey card (docs/passkeys.md). The page script only passes requests on:
// what the background answers with is built there, from what the browser says about the frame.

import type { AssertionJSON, RegistrationJSON } from "@app/webauthn";

/** Tags the page script's and the content script's window messages, apart from the page's own. */
export const PASSKEY_CHANNEL = "better-passwords-passkeys";

/** A request the page made, as the page script hands it on: its options in WebAuthn's JSON form. */
export interface PasskeyRequestMessage {
  /** Names it within its frame. */
  id: string;
  kind: "get" | "create";
  /** A sign-in for the passkey list in a username field (`mediation: "conditional"`). */
  conditional: boolean;
  options: unknown;
}

/**
 * How a request ends: a credential for the page; "handoff": the browser's own prompt takes it as
 * if we weren't there; or an error, as the browser would give it.
 */
export type PasskeyReply =
  | { kind: "credential"; credential: AssertionJSON | RegistrationJSON }
  | { kind: "handoff" }
  | { kind: "error"; name: "NotAllowedError" | "InvalidStateError"; message: string };

/** What the background answers a request with: a reply, or later (`pending`), through passkey-reply. */
export type PasskeyAnswer = PasskeyReply | { kind: "pending" };

/** The browser's wording for a request the user didn't allow (or that timed out). */
export const NOT_ALLOWED: PasskeyReply = {
  kind: "error",
  name: "NotAllowedError",
  message:
    "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.",
};

/** The browser's wording for a passkey the site has already, asked to be saved again. */
export const ALREADY_SAVED: PasskeyReply = {
  kind: "error",
  name: "InvalidStateError",
  message:
    "The user attempted to register an authenticator that contains one of the credentials already registered with the relying party.",
};

/** A passkey the card offers. `account`: the account's name as the user knows it. */
export interface PasskeyChoice {
  ref: string;
  username: string;
  account: string;
  provider: string;
}

/** A locked account the card offers to unlock: it has passkeys, maybe one for this site. */
export interface PasskeyUnlock {
  account: string;
  name: string;
  provider: string;
}

/**
 * What the passkey card shows. "choose": the passkeys for the site, and the locked accounts that
 * may have one (`waiting`: the one being unlocked; `using`: the passkey being signed in with,
 * maybe waiting for Touch ID or the master password). "notice": a passkey the site asked to save
 * is saved already.
 */
export type PasskeyCardView =
  | {
      phase: "choose";
      passkeys: PasskeyChoice[];
      unlock: PasskeyUnlock[];
      waiting?: string;
      using?: string;
      error?: string;
    }
  | { phase: "notice"; account: string; provider: string };

export interface PasskeyCardDetails {
  hostname: string;
  view: PasskeyCardView;
}

export type PasskeyCardAnswer =
  | { choice: "passkey"; ref: string }
  | { choice: "unlock"; account: string }
  | { choice: "elsewhere" }
  | { choice: "close" };
