// Messages to the background worker, from our extension pages (popup, inline menu) and, for one
// read-only question, from the autofill content script. Web pages never talk to the background.

import type { CardRef, FoundLogin, LoginRef, OneTimeCodeRef, PasskeyRef } from "./accounts/registry.ts";
import type { StrongboxSetup } from "./accounts/strongbox/link.ts";
import type { AccountSettings, AccountView, Card, Credential } from "./accounts/types.ts";
import type { FieldKind } from "./autofill/fields.ts";
import type { Scheme } from "./autofill/page-scheme.ts";
import type {
  CompanionState,
  CompanionUpdate,
  StrongboxLinkState,
  UnlockKeysState,
  UnlockKeysView,
} from "./companion.ts";
import type {
  PasskeyAnswer,
  PasskeyCardAnswer,
  PasskeyCardDetails,
  PasskeyReply,
  PasskeyRequestMessage,
} from "./passkeys/types.ts";
import type { FieldRules, PasswordStyle, Strength, Suggestion } from "./passwords/generate.ts";
import type { SiteAnswer, SiteReport } from "./report/sent.ts";
import type { AfterFill, HiddenReason, MenuResult, Problem, ReportDetails, ReportedFrame } from "./report/types.ts";
import type { SaveSubject } from "./saving/offer-save.ts";
import type { SaveView } from "./saving/save-cards.ts";
import type { UserCheck } from "./user-check.ts";

/** The port the popup holds while it's on screen, so the background knows whether it's closed. */
export const POPUP_PORT = "popup";

/** Bitwarden's cloud ("us", "eu"), or a self-hosted server by its address. */
export type BitwardenServer = "us" | "eu" | { url: string };

/** What the save card shows: the item, and the plan it asks about or how it ended (see SaveCards). */
export interface SaveCardDetails {
  hostname: string;
  subject: SaveSubject;
  view: SaveView;
  /** It offers Save Another Way (see SaveFlow.elsewhere). */
  elsewhere?: true;
  /**
   * The password the page sent, to copy: the account it's saved in can't change it from here
   * (Destination.updates), so the user pastes it in the provider's app.
   */
  copy?: string;
}

/** What the page's content script posts into the save card's frame: fetch what it shows again. */
export const SAVE_CARD_REFRESH = "save-card-refresh";

/** Save, to one of the accounts the card offers (unlocking it first, if locked). */
/** "elsewhere": Save Another Way, where the card offers it (see SaveFlow.elsewhere). */
export type SaveCardAnswer =
  | { choice: "save"; account: string }
  /** On the card for all accounts (see AllView): save to each of them, or leave the locked ones out. */
  | { choice: "save-all" }
  | { choice: "save-unlocked" }
  /** One of its accounts: unlock it, or try it again after it failed. */
  | { choice: "unlock"; account: string }
  | { choice: "retry"; account: string }
  | { choice: "not-now" }
  | { choice: "never" }
  | { choice: "elsewhere" };

export interface BitwardenSignIn {
  server: BitwardenServer;
  email: string;
  password: string;
  twoFactor?: { provider: number; code: string; remember?: boolean };
  newDeviceCode?: string;
}

/** What a Bitwarden sign-in needs next: nothing (signed in, as `account`), or a code. */
export type BitwardenSignInStep =
  | { status: "signed-in"; account: string }
  | { status: "two-factor"; providers: number[]; email?: string }
  | { status: "new-device" };

/**
 * Whose password one of our own forms asks for (see docs/sign-in-fill.md): where it signs in,
 * `site`, as the form has it (the server picked for a new Bitwarden account); else `account`'s own
 * (Account.signInSite). `account` is never offered its own logins.
 */
export interface SignInFor {
  site?: string;
  account?: string;
}

/** An account items come from, for its badge. */
export type ItemSource = Pick<AccountView, "id" | "provider" | "label">;

/** What other accounts keep for signing in where a form of ours asks (see SignInFor). */
export interface SignInLogins {
  /** Undefined when there's no site to look at (a self-hosted address not typed in full yet). */
  hostname?: string;
  logins: LoginRef[];
  sources: ItemSource[];
}

export interface SignInCodes {
  codes: OneTimeCodeRef[];
}

export type Request =
  | { type: "get-status" }
  // Unlocking an account with a code shown elsewhere (see UnlockMethod). `account`: which one; by
  // default the first account that unlocks this way.
  | { type: "request-code"; fresh?: boolean; account?: string }
  | { type: "verify-code"; code: string; account?: string }
  /**
   * Enters the code Apple shows, after Windows Hello (Windows, with the optional reader). Answers whether
   * that unlocked the account; if not, the user types the code.
   */
  | { type: "enter-shown-code"; account?: string }
  /** Shows a code on the Mac, then lets the companion app enter it after Touch ID. */
  | { type: "unlock-with-touch-id"; account?: string }
  /** Shows the provider app's own unlock window (an account that unlocks "in-app"). */
  | { type: "unlock-in-app"; account: string }
  /** Adds Strongbox: the companion app links it for this browser (see StrongboxLinkState). */
  | { type: "link-strongbox" }
  /** Where adding Strongbox is at, asked of Strongbox now. */
  | { type: "strongbox-setup" }
  /** Opens Strongbox if it isn't (for the setup page). */
  | { type: "open-strongbox" }
  /** Adds the databases the user picked (by account id); the setup page's answer is where it's at. */
  | { type: "add-strongbox-databases"; accounts: string[] }
  /** `tabId` is required from the popup; the inline menu is always bound to its own tab. */
  | { type: "list-logins"; tabId?: number }
  /** `ref`: a login from list-logins. */
  | { type: "fill"; tabId: number; ref: string }
  // Filling on a local http address, allowed one host at a time (docs/local-http.md).
  /** Whether the tab is on a local http page, and whether filling is allowed there (the popup's). */
  | { type: "insecure-page"; tabId: number }
  /** The popup asks the browser for the tab's local host; the background finishes once it's granted. */
  | { type: "allow-insecure-host"; tabId: number }
  /** Stop Filling Here, for the tab's host: `tabId` from the popup; the inline menu is bound to its tab. */
  | { type: "stop-insecure-host"; tabId?: number }
  /** "Report this page": sends a cleaned copy of its forms to the developer (docs/reports.md). */
  /** `frames`: the page's copy, as report-preview gave it and the user saw it; none to keep the page out. */
  | {
      type: "report-page";
      tabId: number;
      problem: Problem;
      note?: string;
      details: ReportDetails;
      frames?: ReportedFrame[];
    }
  /** What a report of the tab's page would hold of it. Nothing is sent. */
  | { type: "report-preview"; tabId: number }
  /** What the popup says about reports, on the tab's page. */
  | { type: "report-news"; tabId?: number }
  | { type: "dismiss-fixed-report"; site: string }
  | { type: "dismiss-report-answer"; site: string }
  /** The menu, after a fill that did nothing: opens the popup to report the page. */
  | { type: "open-report"; nonce: string }
  /** From a page's fields, for a report of it: why one got no menu. `nonce`: of a menu it was given. */
  | { type: "menu-not-opened"; kind: FieldKind; why: MenuResult; nonce?: string }
  /** From the page a fill was in, for a report of it: what became of the values. */
  | { type: "fill-settled"; after: AfterFill }
  /** From the menu, for a report of the page: a click in it that the browser says it wasn't seen for. */
  | { type: "menu-click-ignored"; nonce: string }
  /** Verification codes saved for the tab's site, without digits, and setups its page showed (see OneTimeCodesResult). */
  | { type: "list-one-time-codes"; tabId?: number }
  /** The payment cards saved in the unlocked accounts, without numbers or codes (the inline menu's tab). */
  | { type: "list-cards" }
  /** Fills a card (`ref`, from list-cards) into the payment form the menu was opened on. */
  | { type: "fill-card-from-menu"; nonce: string; ref: string }
  /** Fills a code into the tab's code field (from the popup); macOS asks for Touch ID first. */
  | { type: "fill-one-time-code"; tabId: number; id: string }
  /** The code's digits, for the popup to copy; macOS asks for Touch ID first. */
  | { type: "copy-one-time-code"; tabId: number; id: string }
  // Adding a site's verification code (docs/adding-codes.md), from the menu on its code field (with
  // its `nonce`) or the popup (with `tabId`). `setup`: a CodeSetupView's id; `ref`: the login chosen.
  /**
   * Saves it in the login, or without one in a new login, then fills the digits in. `replace`: the
   * user agreed to lose the code the login has.
   */
  | ({ type: "add-code"; setup: string; account: string; ref?: string; replace?: boolean } & FromMenuOrPopup)
  /** Opens the account's own app to add it, where the user picks the login. */
  | ({ type: "add-code-in-app"; setup: string; account: string; ref?: string } & FromMenuOrPopup)
  /** The user says it was added there: fills the digits in. */
  | ({ type: "fill-added-code"; setup: string } & FromMenuOrPopup)
  /** The setup key, to copy for an app that takes it no other way. */
  | ({ type: "copy-setup-key"; setup: string; account: string } & FromMenuOrPopup)
  /** The popup, as it opens: looks for setups on the tab's page. */
  | { type: "find-code-setups"; tabId: number }
  /** A setup link or key the user pasted in the popup, or the popup read from its picture of the tab. */
  | { type: "give-code-setup"; tabId: number; text: string }
  // The popup's search over every saved login (docs/view-all.md). Never from the inline menu.
  /** Logins `query` finds, whatever site they're for; `tabId`: the tab, whose own logins say `thisSite`. */
  | { type: "search-logins"; query: string; tabId?: number }
  /**
   * Fills a found login into the tab, once the user said so for a login of another site. `hostname`:
   * the page's, as the question named it (nothing is filled if the tab is elsewhere now). The tab's
   * later steps on that site offer it (see LoginsResult.linked).
   */
  | { type: "fill-found"; tabId: number; hostname: string; login: FoundLogin }
  // A bank's sign-in in a service's frame, such as Plaid's (docs/bank-connections.md). Never from the inline menu.
  /** The banks the tab's service frames are signing in to, with the logins saved for them. */
  | { type: "bank-connections"; tabId: number }
  /** Fills a login bank-connections offered into that service's frame. */
  | { type: "fill-bank-connection"; tabId: number; frameId: number; ref: string }
  /** A found login's password, for the popup to copy; the account may ask the user first. */
  | { type: "found-password"; ref: string; tabId?: number }
  /** A username or password was copied (popup, menu, save card): the clipboard is cleared in a while. */
  | { type: "copied" }
  /** Locks one account, or every account. */
  | { type: "lock"; account?: string }
  /** Unlocks an account that takes a password (see UnlockMethod). Never from the inline menu. */
  /**
   * `turnOnTouchId`: once unlocked, Touch ID is turned on (the popup's fingerprint asked for it), or
   * with `macPassword`, unlocking with the Mac's password too.
   */
  | { type: "unlock-with-password"; account: string; password: string; turnOnTouchId?: boolean; macPassword?: boolean }
  /**
   * Signs in to Bitwarden: a new account, or `account` again. Answers with the next step (a code to
   * ask for), or the account signed in. Never from the inline menu.
   */
  | ({ type: "bitwarden-sign-in"; account?: string } & BitwardenSignIn)
  /** The server a Bitwarden account signs in to (null: not known), to sign in there again. */
  | { type: "bitwarden-server"; account: string }
  /** Asks Bitwarden to email a two-step login code. */
  | { type: "bitwarden-send-email-code"; server: BitwardenServer; email: string; password: string }
  /**
   * Our own forms (the setup page, the popup) asking for an account's password or two-step code:
   * the logins and codes other accounts keep for it, and one of them in full.
   */
  | { type: "sign-in-logins"; for: SignInFor }
  | { type: "sign-in-credential"; for: SignInFor; ref: string }
  | { type: "sign-in-codes"; for: SignInFor }
  | { type: "sign-in-code"; for: SignInFor; ref: string }
  /** Removes an account from this browser: it's locked, and signed out if it signs in. */
  | { type: "remove-account"; account: string }
  /** Puts the accounts in the user's order (the ids listed first, as listed): logins and saving follow it. */
  | { type: "order-accounts"; accounts: string[] }
  // the save card (save.html), with the nonce the background gave its tab's content script
  | { type: "save-card"; nonce: string }
  | { type: "save-card-answer"; nonce: string; answer: SaveCardAnswer }
  | { type: "save-card-resize"; nonce: string; height: number }
  // the passkey card (passkey.html), with the nonce the background gave its tab's content script
  | { type: "passkey-card"; nonce: string }
  | { type: "passkey-card-answer"; nonce: string; answer: PasskeyCardAnswer }
  | { type: "passkey-card-resize"; nonce: string; height: number }
  /** Signs in with a passkey the menu offers, on the field of a page asking for one. */
  | { type: "use-passkey-from-menu"; nonce: string; ref: string }
  /**
   * The master password, checked while unlocked, for a site that wants the user verified before a
   * passkey is used (from the popup it opened for that). Never from the inline menu.
   */
  | { type: "confirm-user"; account: string; password: string }
  /** The popup asking for it closed without: the passkey isn't used. */
  | { type: "confirm-user-cancel"; account: string }
  /** Adds an account that needs no sign-in here (Apple Passwords, removed earlier). */
  | { type: "add-account"; provider: string }
  /** The accounts and their states, without connecting any (the inline menu asks on every open). */
  | { type: "list-accounts" }
  /**
   * From the inline menu: unlock an account that takes a password, in the popup (or a small window
   * where the popup can't open), never in the menu on the web page.
   */
  /**
   * `only`: just the unlock, which closes once done (the setup page's, whose own flow carries on);
   * otherwise the popup is its usual self, with the account's unlock open. `typeInstead`: Touch ID
   * was just tried, so the password box, not Touch ID again.
   */
  | { type: "open-unlock"; account: string; only?: boolean; typeInstead?: boolean }
  /** Whether the companion app can unlock Bitwarden with Touch ID now, asked afresh. */
  | { type: "check-unlock-keys" }
  /** Ends the session and restarts the extension, installing the version the browser downloaded. */
  | { type: "install-update" }
  | { type: "get-settings" }
  | { type: "set-settings"; settings: Partial<Settings> }
  | { type: "set-account-settings"; account: string; settings: Partial<AccountSettings> }
  // inline menu → background → content script of the same tab
  | { type: "fill-from-menu"; nonce: string; ref: string }
  | { type: "fill-one-time-code-from-menu"; nonce: string; id: string }
  | { type: "menu-resize"; nonce: string; height: number; busy?: boolean }
  | { type: "menu-close"; nonce: string }
  | { type: "menu-focus-field"; nonce: string }
  /** Fresh passwords for the new-password field the menu was opened on, as strong as its rules allow. */
  | { type: "generate-passwords"; nonce: string }
  /** Fills the chosen password; Apple Passwords is asked to save it when the form is submitted. */
  | { type: "use-generated-password"; nonce: string; style: PasswordStyle }
  /** The generated password already filled into the tab's page, for its field's menu to show and copy. */
  | { type: "filled-password"; nonce: string }
  // Hide My Email, on email fields (the menu is bound to its tab)
  /** `logins`: the site's saved logins too (an email field that may sign in). */
  | { type: "email-suggestions"; nonce: string; logins?: boolean }
  /**
   * The user clicked the hint: turn Hide My Email on. Firefox first needs the user's OK to send data
   * to iCloud, which the menu can't ask for: the popup opens to ask, and the menu hears back (see
   * MenuMessage "hide-my-email-changed").
   */
  | { type: "enable-hide-my-email"; nonce: string }
  /** The popup, as it opens: whether it was opened to ask for Hide My Email's permissions. */
  | { type: "popup-intent" }
  | { type: "dismiss-hide-my-email-hint" }
  | { type: "generate-hide-my-email"; nonce: string }
  /** Fills an address in; a new (generated) one is reserved for the site first. */
  | { type: "use-hide-my-email"; nonce: string; address: string; reserve: boolean }
  /** Has the companion app show Apple's Hide My Email sheet for the site, and fills in what it gives. */
  | { type: "create-hide-my-email"; nonce: string }
  | { type: "open-icloud" }
  /** Whether this browser is signed out of icloud.com, for the popup (false: signed in, or no answer). */
  | { type: "icloud-signed-out" }
  /** From Apple's sign-in form on icloud.com: whether it's in the tab "open-icloud" opened. */
  | { type: "icloud-sign-in-hint" }
  | { type: "open-icloud-plus" }
  /** Fills one of the user's own emails (from their contact card) in. */
  | { type: "fill-email"; nonce: string; email: string }
  | { type: "dismiss-companion-emails-hint" }
  | { type: "open-companion-page" }
  /** Opens the setup page's step that turns the browser's own password manager off. */
  | { type: "open-browser-passwords" }
  /** The browser's own password manager was turned off or on: the background looks which. */
  | { type: "browser-passwords-changed" }
  /** Opens the setup page in a tab (from the inline menu, before this browser is set up). */
  | { type: "open-setup-page" }
  /** The user has seen that setup worked; stop saying so. */
  | { type: "setup-seen" }
  /** Opens the Mac app's window (its setup), through its native host. */
  | { type: "open-companion-app" }
  /** Tries an unavailable account again (Apple's helper, after macOS blocked it in this browser). */
  | { type: "retry-connection"; account?: string }
  /** Generated passwords for the tab's site whose update Apple Passwords couldn't confirm. */
  | { type: "unconfirmed-passwords"; tabId: number }
  /** Asks Apple Passwords again to save one of them (from the popup); macOS shows its prompt. */
  | { type: "save-unconfirmed-password"; tabId: number; id: string }

  /** "Show browser passkey list": the field the menu is on shows the browser's list once (see browser-lists.ts). */
  | { type: "menu-show-passkeys"; nonce: string }

  /** Opens the password manager's app (Apple's Passwords), at the tab's site when there is one. */
  /** Opens an account's app or web vault (`account`; by default the first with one), at the tab's site. */
  /** `plain`: at no site (the search's Open Passwords row, where the user searches there). */
  | { type: "open-passwords-app"; tabId?: number; account?: string; plain?: boolean }
  // content script → background (the only requests content scripts may send)
  /** `unsure`: a password field that may be a sign-up's (see isUnsurePasswordField). */
  /** `signIn`: an email field that may sign in (see maySignIn), which lists the site's logins. */
  /** `setup`: a code field on a page that may show an authenticator setup (see mayHaveSetup). */
  | { type: "autofill-status"; kind: FieldKind; unsure?: boolean; signIn?: boolean; setup?: boolean }
  /**
   * Minimal mode: which of these fields get its icon (those that would get a menu); none with it off.
   * `setup`: as above, for the field the user is in.
   */
  | { type: "menu-icons"; fields: { kind: FieldKind; signIn: boolean; setup?: boolean }[] }
  /** The username next to a password we generated (as it's typed). */
  | { type: "generated-username"; username: string }
  /** The field holding a password we generated went away (a dialog closed, a step moved on). */
  | { type: "generated-form-gone"; username: string }
  /** A form was sent with a password (not a generated one); saved once the page moves on. */
  | { type: "login-sent"; username: string; password: string }
  /** The user changed the password after sending it (the site said it was wrong): forget it. */
  | { type: "login-edited" }
  /** The field of the sent login went away (a dialog closed, a step moved on). */
  | { type: "login-form-gone" }
  /** A payment form was sent with a card typed in; offered for saving once the page moves on. */
  | { type: "card-sent"; card: Card }
  /** The sent card's number field went away. */
  | { type: "card-form-gone" }
  // A passkey request from the page (docs/passkeys.md), from our passkey content script in the top frame
  | ({ type: "passkey-request" } & PasskeyRequestMessage)
  /** The page gave up on it (its signal, a timeout), or the browser's own prompt answered it. */
  | { type: "passkey-done"; id: string }
  /** From a frame inside the page: its menu, shown by the page's content script (see MenuHostOp). */
  | { type: "menu-host"; nonce: string; op: MenuHostOp }
  /** From the page's content script: what happened to a menu it shows for a frame inside it. */
  | { type: "menu-host-event"; nonce: string; event: MenuHostEvent };

/** A request the menu on a page's field sends (bound to its tab), or the popup for the tab it's over. */
export interface FromMenuOrPopup {
  nonce?: string;
  tabId?: number;
}

/** A field's box, in its own frame's viewport. */
export interface FieldBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A frame's viewport size. */
export interface ViewSize {
  width: number;
  height: number;
}

/**
 * What a frame inside the page asks the page's content script to do with its menu, which is drawn
 * in the page itself (an iframe can't draw past its own edges; see HostedMenus). The frame keeps
 * its field and fills it; the page only draws the menu over it.
 * - "open": `token` is posted to the page from the frame too, which tells the page which of its
 *   iframes asks (see HostedMenus). `src`: the menu page's address, nonce and all.
 * - "field": the field moved, or the frame's viewport changed.
 * - "size": the menu page's height; 0 hides it. `busy`: it's carrying out a choice (see MenuHost.resize).
 * - "trustworthy": whether the menu has been genuinely visible long enough to act on a click: true, or why not.
 * - "return-focus": focus goes back into the frame (from the menu), before the frame focuses its field.
 * - "field-left": the field is losing focus: the menu stays where it is for a moment.
 * - "frame-blur": focus left the frame: the menu closes, unless focus went into it.
 */
export type MenuHostOp =
  | { op: "open"; src: string; scheme: Scheme; token: string; field: FieldBox; view: ViewSize }
  | { op: "field"; field: FieldBox; view: ViewSize }
  | { op: "size"; height: number; busy?: boolean }
  | { op: "focus" }
  | { op: "close" }
  | { op: "trustworthy" }
  | { op: "return-focus" }
  | { op: "field-left" }
  | { op: "frame-blur" };

/** "placed": the menu moved above its field, or back under it. "closed": the page closed it. */
export type MenuHostEvent = { event: "placed"; above: boolean } | { event: "closed" };

/** Options for the whole extension. Those of each account are in AccountSettings. */
export interface Settings {
  /** Suggestions when signing in: saved logins in login fields. */
  inlineMenu: boolean;
  /** Suggestions in verification code fields: the codes saved in the password manager. */
  oneTimeCodes: boolean;
  /** Suggestions in payment forms: the cards saved in password managers that keep them. */
  cards: boolean;
  /** Suggestions when signing up: strong passwords, and the user's emails in email fields. */
  generatePasswords: boolean;
  /** Offer Hide My Email addresses on email fields (opt-in: uses icloud.com's web service). */
  hideMyEmail: boolean;
  /** Advertise Hide My Email in email fields until the user turns it on or dismisses it. */
  hideMyEmailHint: boolean;
  /** Advertise the companion app (for contact-card emails) until it's installed or dismissed. */
  companionEmailsHint: boolean;
  /** With the Mac app: suggest the emails on the user's contact card in email fields. */
  suggestEmails: boolean;
  /** Mention the companion app under the code box (it skips typing the code) until dismissed. */
  companionCodeHint: boolean;
  /** Offer Touch ID next to Bitwarden's master password (it needs the companion app) until dismissed. */
  companionTouchIdHint: boolean;
  /**
   * Chromium: hide the browser's passkey list on login fields, where the inline menu offers to show
   * it (see browser-lists.ts). Takes effect on the next page load.
   */
  hidePasskeyList: boolean;
  /**
   * Chromium: hide the browser's address list on email fields, where an icon in the field shows it
   * (see browser-lists.ts). Takes effect on the next page load.
   */
  hideAddressList: boolean;
  /**
   * Offer to turn the browser's own password manager off when it fills a login form too (see
   * browser-fill.ts). Until it's turned off, from anywhere, or the user follows or dismisses it once.
   */
  browserFillHint: boolean;
  /**
   * The browser's own password manager is turned off (see browser-passwords.ts), so login fields keep
   * its list of saved passwords closed too. Not the user's to set here: the background copies it from
   * the browser, for content scripts, which can't ask.
   */
  browserPasswordsOff: boolean;
  /**
   * Minimal mode: suggestions never open by themselves. An icon at the end of the focused field
   * opens them, or ↓.
   */
  minimalMode: boolean;
  /**
   * The account new logins are saved to (its id); empty: none picked, the first in the user's
   * order that saves them (see defaultAccount). Or SAVE_TO_ALL: every account that saves them.
   */
  saveNewLoginsTo: string;
  /** The same for new payment cards. */
  saveNewCardsTo: string;
  /** The same for new passkeys. */
  saveNewPasskeysTo: string;
}

export const DEFAULT_SETTINGS: Settings = {
  inlineMenu: true,
  oneTimeCodes: true,
  cards: true,
  generatePasswords: true,
  hideMyEmail: false,
  hideMyEmailHint: true,
  companionEmailsHint: true,
  suggestEmails: true,
  companionCodeHint: true,
  companionTouchIdHint: true,
  hidePasskeyList: true,
  hideAddressList: true,
  browserFillHint: true,
  browserPasswordsOff: false,
  minimalMode: false,
  saveNewLoginsTo: "",
  saveNewCardsTo: "",
  saveNewPasskeysTo: "",
};

/** Settings keys kept per account now, which older versions kept in Settings (see AccountsStore.legacy). */
export const LEGACY_ACCOUNT_SETTINGS = [
  "lockOnScreenLock",
  "touchId",
] as const satisfies readonly (keyof AccountSettings)[];

export interface Status {
  /** The accounts filled from, in order. Today one: Apple Passwords. */
  accounts: AccountView[];
  /** The companion app, checked only while locked (unlocked sessions don't need it). */
  companion?: CompanionState;
  /** How this Mac checks it's the user now, when the companion app says. */
  userCheck?: UserCheck;
  /** Whether the companion app can unlock Bitwarden; asked only with a Bitwarden account. */
  companionUnlockKeys?: UnlockKeysState;
  /** A newer companion app is out. */
  companionUpdate?: CompanionUpdate;
  /** A newer version of the extension, downloaded and waiting for the session to end. */
  extensionUpdate?: string;
  /** This browser was just set up and hasn't been unlocked yet: say it worked, once. */
  justConnected?: boolean;
  /** Strongbox's databases with AutoFill on that aren't added here, while it's linked and answers. */
  strongboxNotAdded?: number;
}

/**
 * The account Apple's setup flow is about: the one set up on the computer, which unlocks with a code
 * it shows (whatever was added before it). None (removed, or no answer) reads as "not set up".
 */
export function appleAccount(status: Status | undefined): AccountView | { state: "needs-setup"; error?: string } {
  return status?.accounts.find((a) => a.unlock.kind === "pairing-code") ?? { state: "needs-setup" };
}

export interface LoginsResult {
  /** Undefined when the tab is not a page we fill (e.g. chrome:// or plain http). */
  hostname?: string;
  logins: LoginRef[];
  /** The ref of the login chosen on this sign-in's previous step (a username-only one); listed first. */
  chosen?: string;
  /** The ref of a login of another site linked to this tab by the popup's search; listed first. */
  linked?: string;
  /** The ref of the login last filled on this site, when there's one; listed first after those above. */
  lastUsed?: string;
  /** A local http page the user allowed filling on: it isn't secure (docs/local-http.md). */
  insecure?: true;
  /** The page asks for a passkey on its username field: the ones saved for it (docs/passkeys.md). */
  passkeys?: PasskeyRef[];
}

/** A local http page, which the user may allow filling on (docs/local-http.md). */
export interface InsecurePage {
  host: string;
  allowed: boolean;
}

/** A bank whose sign-in a service's frame shows (docs/bank-connections.md). */
export interface BankConnectionView {
  /** "Plaid". */
  service: string;
  /** As the service names it: "PayPal". */
  bank: string;
  /** The bank's website, when the service showed it. */
  website?: string;
  /** The service's frame, to fill. */
  frameId: number;
  /** The logins saved for the bank's sites, each with the site it's saved for. */
  logins: FoundLogin[];
}

export interface SearchResult {
  /** Undefined when the tab is not a page we fill: results can be copied, not filled. */
  hostname?: string;
  logins: FoundLogin[];
}

/** A verification code as pages of the extension see it: never its digits, which need Touch ID. */
export interface OneTimeCodeView {
  /** Names the code (and its account) in requests to fill or copy it; the background looks it up again then. */
  id: string;
  username: string;
  domain: string;
}

export interface OneTimeCodesResult {
  /** Undefined when the tab is not a page we fill (e.g. chrome:// or plain http). */
  hostname?: string;
  codes: OneTimeCodeView[];
  /** The account just signed in with in this tab, if known; its code is listed first. */
  signedInAs?: string;
  /** The authenticator setups the page showed, to add (docs/adding-codes.md). */
  setups?: CodeSetupView[];
  /** This account has a new code for the site, not among `codes` until it's unlocked again. */
  unlockAgain?: string;
}

/** An authenticator setup a page showed, without its key. The names are the page's own words. */
export interface CodeSetupView {
  id: string;
  issuer: string;
  username: string;
  targets: CodeTarget[];
}

/**
 * What can be done with a setup in one account, or one of its logins (`ref`).
 * - "add": the login has no code yet. "replace": it has another one, which the user may give up.
 * - "added": it's in there already. "has-code": another one is, and only its app can remove it.
 * - "reprompt": the login asks for the master password again: in the account's own app.
 * - "new": no login for the site yet: a new one, which holds only the code.
 * - "hand-over": the account's app takes it, whatever the login (none saved, or locked).
 * - "handed-over": the app (or the clipboard) has it: only the user knows whether it was added.
 * - "unlock": the account must be unlocked first. "copy": it takes a code only by hand.
 */
export type CodeTarget =
  | {
      kind: "add" | "replace" | "added" | "has-code" | "reprompt";
      account: string;
      ref: string;
      username: string;
      /** The site the login is saved for, when it isn't the page's. */
      site?: string;
    }
  | { kind: "new" | "hand-over" | "handed-over" | "unlock" | "copy"; account: string };

/** What the popup opens to when it's opened for a report. */
export interface ReportOpening {
  tabId: number;
  /** Chosen already: what the user was doing says it. */
  problem?: Problem;
  /** How a report ended whose popup closed under it (Firefox's prompt does that). */
  outcome?: "sent" | "failed";
  followed?: boolean;
}

export interface ReportNews {
  /** The sites whose reports this version fixes. */
  fixed: SiteReport[];
  /** How reports of the tab's site ended otherwise, and those about unlocking (whose site is ""). */
  answers?: SiteAnswer[];
  /** When the tab's site was reported, if that has no answer yet. */
  waiting?: number;
  /** The last fill in the tab, moments ago, put nothing in. */
  failedFill: boolean;
}

export interface AutofillStatus {
  /**
   * "logins": saved logins exist for this site; "generate": suggest a new password;
   * "codes": a verification code field; "cards": a payment form, with cards saved; "locked":
   * unlocking needed; "setup": this browser can't reach the password manager yet; "none": stay out
   * of the way.
   */
  show: "logins" | "generate" | "email" | "codes" | "cards" | "locked" | "setup" | "none";
  /** For a menu to show: its nonce, which the background accepts from this tab's menu only. */
  nonce?: string;
  /** A field that may be a sign-up's: with no saved logins, suggest a strong password instead. */
  orGenerate?: boolean;
}

export interface GeneratedPasswords {
  strong: Suggestion;
  /** Left out when the site's rules need a special character, or the strong one has none anyway. */
  alphanumeric?: Suggestion;
  /**
   * The account they'd be saved for when the form has no username (a password reset): the login
   * just chosen on this site, or its only one. macOS's save prompt has the final say.
   */
  account?: string;
}

/**
 * Hide My Email for an email field. "hint": not turned on yet, offer it; "ready": on, with
 * the addresses made for this site before, newest first; "signed-out": no icloud.com sign-in in this browser
 * (`keepTip`: suggest "Keep me signed in", which the last sign-in wasn't made with); "error": iCloud
 * didn't answer. In both, `sheet`: the companion app can create an address without it, in Apple's
 * own sheet; `addresses`: those made so for this site since the browser started.
 */
export type HideMyEmailState =
  | { state: "off" }
  | { state: "hint" }
  | { state: "signed-out"; keepTip?: true; sheet?: true; addresses?: string[] }
  /** The account has no Hide My Email; it has just been turned off. */
  | { state: "needs-icloud-plus" }
  | { state: "ready"; addresses?: string[] }
  | { state: "error"; sheet?: true; addresses?: string[] };

/**
 * The user's own emails, from their contact card through the companion app. "hint": no app yet,
 * suggest getting it; "needs-contacts": the app may not read Contacts.
 */
export type ContactEmailsState =
  | { state: "off" }
  | { state: "hint" }
  | { state: "needs-contacts" }
  | { state: "ready"; emails: string[] };

export interface EmailSuggestions {
  hideMyEmail: HideMyEmailState;
  contacts: ContactEmailsState;
  /**
   * The logins saved for the site, when unlocked: an email field nothing marks as a sign-in's may
   * still be one (a sign-in by emailed code, or one page for signing in and up), so like Safari
   * they're listed first (none saved: the menu says so, as on a login field). "locked": none can be
   * listed until unlocked, so the menu offers that first.
   */
  logins?: { state: "ready"; hostname: string; logins: LoginRef[]; lastUsed?: string } | { state: "locked" };
}

export type NewPasswordResult = "filled" | "menu-hidden" | "no-fields" | "origin-mismatch";

/** What each request answers with. Requests not listed answer with the session status. */
interface Responses {
  "get-status": Status;
  "list-logins": LoginsResult;
  fill: { result: string };
  "insecure-page": InsecurePage | null;
  "allow-insecure-host": "allowed" | "pending";
  "stop-insecure-host": null;
  /** `followed`: the popup can say when it's fixed (see src/report/sent.ts). */
  "report-page": { followed: boolean };
  "report-preview": ReportedFrame[];
  "report-news": ReportNews;
  "dismiss-fixed-report": null;
  "dismiss-report-answer": null;
  "open-report": null;
  "fill-from-menu": { result: string };
  "list-one-time-codes": OneTimeCodesResult;
  "fill-one-time-code": { result: string };
  "copy-one-time-code": { code: string };
  /** `result`: how filling the digits went; the code is saved whatever it says. */
  "add-code": { result: string };
  "add-code-in-app": null;
  "fill-added-code": { result: string };
  "copy-setup-key": { key: string };
  /** `unreadable`: the page has an image that may be a QR code, which only a picture of the tab can show. */
  "find-code-setups": { unreadable: boolean };
  /** Whether it's a setup. */
  "give-code-setup": boolean;
  "search-logins": SearchResult;
  "fill-found": { result: string };
  "bank-connections": BankConnectionView[];
  "fill-bank-connection": { result: string };
  "found-password": { password: string };
  "enter-shown-code": boolean;
  copied: null;
  "fill-one-time-code-from-menu": { result: string };
  "list-cards": CardRef[];
  "fill-card-from-menu": { result: string };
  "get-settings": Settings;
  "set-settings": Settings;
  "set-account-settings": AccountSettings;
  "autofill-status": AutofillStatus;
  "menu-icons": boolean[];
  /** "open": whether the page shows it; "trustworthy": the answer; anything else: null. */
  "menu-host": boolean | HiddenReason | null;
  "menu-host-event": null;
  "menu-not-opened": null;
  "menu-click-ignored": null;
  "fill-settled": null;
  /** `unavailable`: why the site's rules leave nothing worth suggesting. */
  "generate-passwords": GeneratedPasswords | { unavailable: string };
  "use-generated-password": { result: NewPasswordResult };
  /** `password`: undefined once it's forgotten (an account locked, the background restarted). */
  "filled-password": { password?: string };
  /** Without the passwords: the popup only shows who they're for. */
  "unconfirmed-passwords": { id: string; username: string }[];
  /** `saved`: the account confirmed it has it now; else its provider is asking the user. */
  /** `onPage`: the card for all accounts asks on the page (see AllPlan), under the popup. */
  "save-unconfirmed-password": { saved: boolean; account: string; onPage?: true };
  "email-suggestions": EmailSuggestions;
  /** `asking`: the popup (or, if it can't open, a small window) asks for Firefox's permission. */
  "enable-hide-my-email": EmailSuggestions | { asking: true };
  /**
   * `unlock`: the account the inline menu (or the setup page) asked to unlock, which the popup
   * opens to; `only`: showing nothing else, and closing once unlocked.
   */
  "popup-intent": {
    hideMyEmailConsent: boolean;
    /** Opened to report a tab's page: by the menu after a failed fill, or from a field's context menu. */
    report?: ReportOpening;
    /** Opened to check it's the user before a passkey is used: the account, whose master password is asked. */
    confirm?: string;
    unlock?: string;
    only?: boolean;
    typeInstead?: boolean;
    closeAfter?: boolean;
  };
  "bitwarden-sign-in": BitwardenSignInStep;
  "bitwarden-server": BitwardenServer | null;
  "bitwarden-send-email-code": null;
  "sign-in-logins": SignInLogins;
  "sign-in-credential": Credential;
  "sign-in-codes": SignInCodes;
  "sign-in-code": { code: string };
  "add-account": Status;
  "link-strongbox": { state: StrongboxLinkState; setup?: StrongboxSetup };
  "strongbox-setup": StrongboxSetup;
  "open-strongbox": StrongboxSetup;
  "add-strongbox-databases": StrongboxSetup;
  "list-accounts": AccountView[];
  "open-unlock": null;
  "save-card": SaveCardDetails;
  "save-card-answer": SaveCardDetails;
  "passkey-request": PasskeyAnswer;
  "passkey-done": null;
  "passkey-card": PasskeyCardDetails;
  "passkey-card-answer": PasskeyCardDetails;
  "passkey-card-resize": null;
  "use-passkey-from-menu": null;
  "confirm-user": null;
  "confirm-user-cancel": null;
  "save-card-resize": null;
  "dismiss-hide-my-email-hint": null;
  "generate-hide-my-email": { address: string };
  "use-hide-my-email": { result: string };
  "create-hide-my-email": { result: string; address: string };
  "open-icloud": null;
  "icloud-signed-out": boolean;
  "icloud-sign-in-hint": boolean;
  "open-icloud-plus": null;
  "fill-email": { result: string };
  "dismiss-companion-emails-hint": null;
  "open-companion-page": null;
  "open-browser-passwords": null;
  "browser-passwords-changed": null;
  "open-companion-app": null;
  "check-unlock-keys": UnlockKeysView;
  "open-setup-page": null;
  "setup-seen": null;
  "menu-resize": null;
  "menu-close": null;
  "menu-focus-field": null;
  "menu-show-passkeys": null;
  "open-passwords-app": null;
  "generated-username": null;
  "generated-form-gone": null;
  "login-sent": null;
  "login-edited": null;
  "login-form-gone": null;
  "card-sent": null;
  "card-form-gone": null;
}

export type Response<R extends Request> = R["type"] extends keyof Responses ? Responses[R["type"]] : Status;

/** What the background asks a service's frame (see bank-connections.content.ts): its BankReport, or null. */
export const BANK_CONNECTION_NOW = "bank-connection-now";

/** Messages the background relays to the autofill content script. */
export type ContentMessage =
  /** `password` null: fill a username-only step, or answer "needs-password" (see fillCredentials). */
  | { type: "menu-fill"; nonce: string; origin: string; username: string; password: string | null }
  | { type: "menu-resize"; nonce: string; height: number; busy?: boolean }
  | { type: "menu-close"; nonce: string }
  /** Moves focus back to the field, keeping the menu open. */
  | { type: "menu-focus-field"; nonce: string }
  /** What the background needs before saving: the field's rules, the username, and whether the menu is visible. */
  | { type: "menu-new-password-context"; nonce: string }
  /** Fills a password that Apple Passwords has saved. */
  | { type: "menu-fill-new-password"; nonce: string; origin: string; password: string; strength: Strength }
  /** Fills an email address into the field the menu was opened on. */
  | { type: "menu-fill-email"; nonce: string; origin: string; email: string }
  /** Whether the menu is (still) visible: asked before Touch ID, so a hidden menu never prompts. */
  | { type: "menu-visible"; nonce: string }
  /** Fills a verification code into the field the menu was opened on. */
  | { type: "menu-fill-one-time-code"; nonce: string; origin: string; code: string }
  /** Fills a card into the payment form the menu was opened on. */
  | { type: "menu-fill-card"; nonce: string; origin: string; card: Card }
  /** Fills a verification code chosen in the popup into the page's code field. */
  | { type: "fill-one-time-code"; origin: string; code: string }
  /** Apple Passwords has the generated password filled into this page. */
  | { type: "generated-password-saved"; password: string }
  /**
   * The username next to the generated password `password`, as the form has it now: asked as the
   * page moves on, so a username changed just before isn't missed. Answered with it, or undefined
   * when that password isn't this page's.
   */
  | { type: "generated-username-now"; password: string }
  /** Shows the browser's passkey list once on the field the menu is on (see browser-lists.ts). */
  | { type: "menu-show-passkeys"; nonce: string }
  /** Whether the sign-in with the login sent in this tab went through. Answered with a SignInState. */
  | { type: "sign-in-state" }
  /** Shows the card asking to save a login (top frame only; see SaveCardHost). */
  | { type: "show-save-card"; nonce: string }
  /** To our passkey content script: how the page's request `id` ends (see PasskeyReply). */
  | { type: "passkey-reply"; id: string; reply: PasskeyReply }
  | { type: "show-passkey-card"; nonce: string }
  | { type: "passkey-card-resize"; nonce: string; height: number }
  | { type: "passkey-card-close"; nonce: string }
  | { type: "passkey-card-refresh"; nonce: string }
  | { type: "save-card-resize"; nonce: string; height: number }
  | { type: "save-card-close"; nonce: string }
  /** What the save card shows changed: its page fetches it again. */
  | { type: "save-card-refresh"; nonce: string }
  /** To the top frame: what to do with a menu it shows for a frame inside it (see MenuHostOp). */
  | { type: "menu-host"; nonce: string; op: MenuHostOp }
  /** To the frame whose menu the top frame shows: what happened to it there. */
  | { type: "menu-host-event"; nonce: string; event: MenuHostEvent };

/**
 * "moved-on": the sign-in went through; "watching": the login's field is still shown, so the page
 * hasn't moved on yet; "failed": the page asks for a password again.
 */
export type SignInState = "moved-on" | "watching" | "failed";

/** Messages the inline menu receives without asking for them. */
export type MenuMessage =
  /**
   * Sent by the content script straight to the menu (the background ignores it): what the user
   * typed into the username (or email) field, so the menu lists only the logins (or
   * addresses) it starts. Only the text goes this way; usernames never reach the content script.
   * `asked`: the user clicked the field (or its label) or pressed ↓, so the menu shows even with
   * nothing saved (see the `quiet` menu option).
   */
  | { type: "menu-filter"; nonce: string; query: string; asked?: boolean }
  /**
   * Also from the content script: the user is typing a password of their own into the sign-in's
   * password field (or emptied it again). Only whether it's empty goes this way, never the text.
   */
  | { type: "menu-typing"; nonce: string; typing: boolean }
  /** Also from the content script: the menu sits above its field, so it lists its items bottom-up. */
  | { type: "menu-placement"; nonce: string; above: boolean }
  /**
   * Also from the content script: the browser's passkey list was hidden on the menu's field after
   * the menu opened (the page tagged it later, as GitHub does), so the menu offers to show it now.
   */
  | { type: "menu-passkeys"; nonce: string }
  /**
   * Also from the content script: the browser's own password manager filled the menu's form after
   * the menu opened (the user picked one of its passwords), so the menu offers to turn it off.
   */
  | { type: "menu-browser-filled"; nonce: string }
  /**
   * Sent by the background to every extension page when an account unlocks or locks (say, from the
   * popup). `unlocked`: whether any account is unlocked now.
   */
  | { type: "accounts-changed"; unlocked: boolean }
  /** Sent by the background when an account has a new verification code: list them again. */
  | { type: "one-time-codes-changed" }
  /** An account's logins changed by themselves (synced from elsewhere): list them again. */
  | { type: "logins-changed" }
  /** An account's cards changed by themselves (synced from elsewhere): list them again. */
  | { type: "cards-changed" }
  /** Sent by the background to the menu that asked to turn Hide My Email on: it was, or the user said no. */
  | { type: "hide-my-email-changed" };

export interface NewPasswordContext {
  rules: FieldRules;
  username: string;
  /** Whether the form has a username or email field, even an empty one (a sign-up does, a reset doesn't). */
  asksForUsername: boolean;
  visible: boolean;
  /** Why it isn't. */
  why?: HiddenReason;
}

/** Wire envelope, so errors cross the message boundary as data instead of being lost. */
export type Envelope<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };

// The inline menu's nonce, sent with every request it makes (see bindToMenu).
let menuNonce: string | undefined;

/**
 * Called by the inline menu: its requests carry the nonce from its URL, which the background
 * accepts only if it issued that nonce to the content script of the same tab. A copy of menu.html
 * that a page frames itself has no such nonce, so the background refuses everything it asks.
 */
export function bindToMenu(nonce: string): void {
  menuNonce = nonce;
}

export async function send<R extends Request>(request: R): Promise<Response<R>> {
  const message = menuNonce === undefined ? request : { ...request, menuNonce };
  const reply = (await browser.runtime.sendMessage(message)) as Envelope<Response<R>> | undefined;
  if (!reply) throw new Error("no reply from the background worker");
  if (!reply.ok) throw Object.assign(new Error(reply.error), { code: reply.code });
  return reply.value;
}
